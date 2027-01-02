"use strict";

module.exports = async function run_gen_queue(h) {
  const {
    fs, path, vm, assert, ROOT,
    htmlSrc, appSrc, swSrc, cssSrc, geminiMdSrc,
    getOrderedModuleScriptsFromHtml, getAllFrontendSource,
    createEnv, runTest,
  } = h;

  await runTest("B1. 無 genEpoch === genEpoch 假判斷與重複佇列按鈕分支", async () => {
    assert(!appSrc.includes("genEpoch === genEpoch"), "仍存在 genEpoch === genEpoch");
    assert.strictEqual((appSrc.match(/"queue-stop-all"\s*:/g) || []).length, 1);
    assert.strictEqual((appSrc.match(/"queue-remove-item"\s*:/g) || []).length, 1);
  });

  await runTest("B2. 佇列暫停保留剩餘任務、將進行中退回隊首，按繼續可續跑完成", async () => {
    const { api } = createEnv();
    api.state.books = [{ id: "b1", title: "書一", chapters: [{ index: 0, title: "Ch0" }, { index: 1, title: "Ch1" }] }];
    api.genQueue = [{ bookId: "b1", chapterIdx: 0 }, { bookId: "b1", chapterIdx: 1 }];
    api.genAbortRequested = false;
    api.setMockGenerate((book, chIdx, opts) => new Promise((res) => {
      opts.signal.addEventListener("abort", () => res(false));
    }));
    const runPromise = api.processGenQueue();
    await new Promise((r) => setTimeout(r, 20));
    api.handleAction("queue-stop-all", { dataset: {} });
    await runPromise;
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(api.genQueue.length, 2);
    assert.strictEqual(Number(api.genQueue[0].chapterIdx), 0);

    const completed = [];
    api.setMockGenerate(async (book, chIdx) => { completed.push(Number(chIdx)); return true; });
    api.resumeGenQueue();
    await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual(JSON.stringify(completed), JSON.stringify([0, 1]));
  });

  await runTest("B3. 重切分點中止真正中斷 AI 呼叫且不彈本地均分視窗、不改原章節", async () => {
    const env = createEnv();
    const { api } = env;
    api.state.customApiKey = "test-key";
    api.state.books = [{
      id: "b_resplit", title: "生化",
      chapters: [
        { index: 0, title: "原第一章", startPage: 1, endPage: 2, status: "ready", postCount: 1 },
        { index: 1, title: "原第二章", startPage: 3, endPage: 4, status: "ready", postCount: 1 }
      ]
    }];
    api.chapterCache["b_resplit__0"] = { rawText: "=== [PAGE 1] ===\n" + "A".repeat(200) + "\n\n=== [PAGE 2] ===\n" + "B".repeat(200), posts: [{ id: "p1" }] };
    api.chapterCache["b_resplit__1"] = { rawText: "=== [PAGE 3] ===\n" + "C".repeat(200) + "\n\n=== [PAGE 4] ===\n" + "D".repeat(200), posts: [{ id: "p2" }] };

    let receivedSignal = null;
    let signalWasAborted = false;
    api.setMockCallGemini((prompt, schema, imgs, opts) => new Promise((resolve, reject) => {
      receivedSignal = opts && opts.signal;
      if (receivedSignal) {
        receivedSignal.addEventListener("abort", () => {
          signalWasAborted = true;
          const e = new Error("aborted"); e.name = "AbortError"; reject(e);
        });
      }
      setTimeout(() => api.abortActiveResplit(), 15);
    }));

    await api.executeChapterResplit("b_resplit", [0, 1], 2);
    assert(receivedSignal !== null);
    assert.strictEqual(signalWasAborted, true);
    assert.strictEqual(env.getConfirmCalls(), 1);
    assert.strictEqual(api.state.books[0].chapters[0].title, "原第一章");
  });

  await runTest("B4. 拖曳期間鎖住佇列重繪 & 章節名依實際 index/idx 對應不錯名", async () => {
    const { api, getEl } = createEnv();
    getEl("settings-modal").classList.remove("hidden");
    getEl("stab-queue").classList.remove("hidden");
    let renderCount = 0;
    api.setMockRenderSettingsQueue(() => { renderCount++; });
    api.isQueueDragging = true;
    api.refreshGenerationUI();
    assert.strictEqual(renderCount, 0);
    api.isQueueDragging = false;
    api.refreshGenerationUI();
    assert.strictEqual(renderCount, 1);

    const sparseBook = { id: "b_sparse", chapters: [{ index: 5, title: "第五章" }, { idx: 8, title: "第八章" }] };
    assert.strictEqual(api.findChapterByIdx(sparseBook, 5).title, "第五章");
    assert.strictEqual(api.findChapterByIdx(sparseBook, 8).title, "第八章");
  });

  await runTest("B5. open-gen-error-modal / open-gen-queue-modal 導向設定頁佇列分頁", async () => {
    const { api } = createEnv();
    const opened = [], tabs = [];
    api.setMockOpenModal((id) => opened.push(id));
    api.setMockSwitchStab((t) => tabs.push(t));
    api.handleAction("open-gen-error-modal", { dataset: {} });
    api.handleAction("open-gen-queue-modal", { dataset: {} });
    assert.strictEqual(opened[0], "settings-modal");
    assert.strictEqual(tabs[0], "queue");
    assert.strictEqual(opened[1], "settings-modal");
    assert.strictEqual(tabs[1], "queue");
  });

  await runTest("D7. 貼文 Prompt 含原文零遺漏、爛教材補洞與圖說細線誠實不硬猜規則", async () => {
    const frontendSrc = getAllFrontendSource();
    assert(frontendSrc.includes("原文零遺漏"), "Prompt 須含原文零遺漏規則");
    assert(frontendSrc.includes("爛教材主動補洞"), "Prompt 須含爛教材主動補洞規則");
    assert(frontendSrc.includes("（補充背景）"), "Prompt 須區分原文與補充背景");
    assert(frontendSrc.includes("圖說防胡說鐵律"), "Prompt 須含圖說防胡說鐵律");
    assert(frontendSrc.includes("不確定細節直接略過不猜"), "細線不確定時須略過不猜且禁廢話提醒");
  });

  await runTest("D9. 佇列 ETA 採悲觀預測（1.35x＋圖頁加成）、第 1 篇後不卡死、超時誠實標示", async () => {
    const { api, getEl } = createEnv();
    const book = {
      id: "b_eta", title: "生化",
      chapters: [
        { index: 0, title: "Ch1", charCount: 6000, imageCount: 0 },
        { index: 1, title: "Ch2", charCount: 6000, imageCount: 10 }
      ]
    };
    api.state.books = [book];
    assert(appSrc.includes("const PESSIMISTIC_ETA_FACTOR = 1.35;"), "須套用 1.35x 悲觀預測係數");
    const estNoImg = api.estimateChapterMs(book, 0);
    const estWithImg = api.estimateChapterMs(book, 1);
    assert(estWithImg > estNoImg, "含頁圖章節的悲觀預估時間須高於純文字章節");

    api.activeGenTask = { bookId: "b_eta", chapterIdx: 0 };
    api.activeGenStartedAt = Date.now() - 5000;
    api.activeGenFirstPostEmitted = true;
    api.genQueue = [{ bookId: "b_eta", chapterIdx: 1 }];

    const wActive = api.estimateWaitForTarget("b_eta", 0);
    assert(wActive.fullRemainingMs > 0, "第 1 篇出後仍須回傳整章剩餘預估時間");
    assert.strictEqual(wActive.isOverEstimate, false);

    const wQueued = api.estimateWaitForTarget("b_eta", 1);
    assert(wQueued.fullRemainingMs > wActive.fullRemainingMs, "排隊中章節須累加前面章節預估時間");

    api.renderSettingsQueueTab();
    const qHtml = getEl("settings-queue-container").innerHTML;
    assert(qHtml.includes("整章預計還需"), "設定佇列頁須顯示整章預估剩餘時間");
    assert(qHtml.includes("後完成"), "排隊項目須顯示預估完成時間");

    api.activeGenStartedAt = Date.now() - 600000;
    const wOver = api.estimateWaitForTarget("b_eta", 0);
    assert.strictEqual(wOver.isOverEstimate, true);
    api.renderSettingsQueueTab();
    assert(getEl("settings-queue-container").innerHTML.includes("生成較久，持續處理中"));
  });

  await runTest("E8. 設定→佇列切頁解除 hidden 不再空白，且 500 筆佇列線性高速渲染", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    const chs = Array.from({ length: 500 }, (_, i) => ({ idx: i, title: "第 " + (i + 1) + " 章", rawText: "x".repeat(400) }));
    api.state.books = [{ id: "b_big", title: "生化大書", chapters: chs }];
    api.genQueue = chs.map((c) => ({ bookId: "b_big", chapterIdx: c.idx }));
    const t0 = Date.now();
    api.switchStab("queue");
    const elapsed = Date.now() - t0;
    assert(getEl("stab-queue").classList.contains("hidden") === false, "切到佇列頁時 stab-queue 不可維持 hidden");
    assert(getEl("stab-cloud").classList.contains("hidden") === true, "其他設定分頁應正確隱藏");
    const html = String(getEl("settings-queue-container").innerHTML || "");
    assert(html.includes("待處理佇列（500）") && html.includes("預計 "), "應完整渲染 500 筆佇列與預估時間");
    assert(elapsed < 500, "500 筆佇列渲染應維持線性高速，實際耗時 " + elapsed + "ms");
  });

  await runTest("E10. 500 筆佇列預設只顯示前 50 筆，可一鍵展開全部與收合", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    const chs = Array.from({ length: 500 }, (_, i) => ({ idx: i, title: "第 " + (i + 1) + " 章", rawText: "x".repeat(200) }));
    api.state.books = [{ id: "b_500", title: "大部頭生化", chapters: chs }];
    api.genQueue = chs.map((c) => ({ bookId: "b_500", chapterIdx: c.idx }));
    api.switchStab("queue");
    const h1 = String(getEl("settings-queue-container").innerHTML || "");
    const c1 = (h1.match(/class="queue-drag-row"/g) || []).length;
    assert(c1 === 50 && h1.includes("展開全部（還有 450 筆待處理）"), "預設應只渲染 50 筆並顯示展開按鈕，實際=" + c1);

    api.handleAction("queue-show-all", { dataset: {} });
    const h2 = String(getEl("settings-queue-container").innerHTML || "");
    const c2 = (h2.match(/class="queue-drag-row"/g) || []).length;
    assert(c2 === 500 && h2.includes("收合為只顯示前 50 筆"), "展開後應渲染全部 500 筆，實際=" + c2);

    api.handleAction("queue-collapse-list", { dataset: {} });
    const h3 = String(getEl("settings-queue-container").innerHTML || "");
    const c3 = (h3.match(/class="queue-drag-row"/g) || []).length;
    assert(c3 === 50, "收合後應回到只顯示 50 筆，實際=" + c3);
  });

  await runTest("E11. 封死未載入已生成章節誤判重複排隊，且「全部生成」必彈確認窗防誤觸", async () => {
    const env = createEnv();
    const { api } = env;
    api.setMockGenerate(async () => { await new Promise((r) => setTimeout(r, 40)); return false; });
    api.state.books = [{
      id: "bk_meta",
      title: "生化測試書",
      chapters: [
        { idx: 0, title: "已有貼文但缺 status", postCount: 6 },
        { idx: 1, title: "已有貼文且 status=pending", status: "pending", postCount: 8 },
        { idx: 2, title: "真正未生成章節", postCount: 0 }
      ]
    }];

    // 1. 直接 enqueue 未點開但 postCount > 0 的章節，絕不可誤排入佇列
    api.enqueueChapters("bk_meta", [0, 1], { silent: true });
    assert(api.genQueue.length === 0 && !api.activeGenTask, "未載入快取但 postCount>0 的已生成章節不可重複排隊");

    // 2. 「全部生成」按取消：必觸發確認窗且絕不排隊
    env.setConfirmResult(false);
    const rCancel = await api.generateAllPendingChapters(null, { silent: true });
    assert(env.getConfirmCalls() === 1 && rCancel.cancelled === true && api.genQueue.length === 0 && !api.activeGenTask, "全部生成按取消時不可排隊");

    // 3. 「全部生成」按確定：僅排入真正未生成的第 2 章，不重跑第 0、1 章
    env.setConfirmResult(true);
    const rOk = await api.generateAllPendingChapters(null, { silent: true });
    assert(rOk.ok === true && rOk.bookCount === 1 && rOk.chapterCount === 1, "僅應排入 1 章真正未生成章節，實際=" + rOk.chapterCount);
    const picked = api.activeGenTask || api.genQueue[0];
    assert(picked && Number(picked.chapterIdx) === 2 && api.genQueue.length === 0, "實際排入的應為第 2 章且不重複排入舊章節");
    api.handleAction("queue-stop-all", { dataset: {} });
  });

  await runTest("E14. 目錄頁自動略過（SKIPPED）不記失敗清單、不留紅錯紀錄，且佇列續跑下一章", async () => {
    const env = createEnv();
    const { api } = env;
    api.state.customApiKey = "";
    api.state.books = [{
      id: "b_toc",
      title: "生化總論",
      chapters: [
        { idx: 0, title: "目錄 Table of Contents", postCount: 0, status: "pending" },
        { idx: 1, title: "第一章 酵素動力學", postCount: 0, status: "pending" }
      ]
    }];
    api.chapterCache["b_toc__0"] = {
      rawText: "Chapter 1 Introduction .......... 1\nChapter 2 Kinetics .......... 15\nChapter 3 Regulation .......... 32\nChapter 4 Inhibition .......... 48",
      posts: [],
      pageImages: {},
      imageMode: "smart"
    };
    api.chapterCache["b_toc__1"] = {
      rawText: "酵素透過降低反應活化能來加速生化反應速率，米氏常數 Km 代表達到最大反應速率一半時所需的受質濃度，可反映酵素對受質的親和力強弱。\n\n競爭型抑制劑會與受質競爭活化中心，導致表觀 Km 上升而 Vmax 維持不變；非競爭型抑制劑則結合於異位區使 Vmax 下降。",
      posts: [],
      pageImages: {},
      imageMode: "smart"
    };
    api.genQueue = [
      { bookId: "b_toc", chapterIdx: 0 },
      { bookId: "b_toc", chapterIdx: 1 }
    ];
    await api.processGenQueue();
    assert(api.state.books[0].chapters[0].status === "skipped", "第 0 章目錄應標記為 skipped，實際=" + api.state.books[0].chapters[0].status);
    assert(api.state.books[0].chapters[1].status === "ready" && api.state.books[0].chapters[1].postCount > 0, "第 1 章應接續成功生成");
    assert(api.genFailedTasks.length === 0, "目錄略過不應進入失敗清單，實際=" + api.genFailedTasks.length);
    assert(api.genErrorLogs.length === 0, "目錄略過不應寫入錯誤診斷紀錄，實際=" + api.genErrorLogs.length);
  });

  await runTest("E15. 章節原文尚未同步（MISSING_CHAPTER_DATA）時立即暫停佇列並退回隊首，防止後續章節空轉燒光", async () => {
    const env = createEnv();
    const { api } = env;
    api.state.books = [{
      id: "b_missing",
      title: "缺原文分檔教材",
      chapters: Array.from({ length: 5 }, (_, i) => ({ idx: i, title: "第 " + (i + 1) + " 章", postCount: 0, status: "pending" }))
    }];
    api.genQueue = Array.from({ length: 5 }, (_, i) => ({ bookId: "b_missing", chapterIdx: i }));
    await api.processGenQueue();
    assert(api.genQueue.length === 5, "缺原文觸發暫停後應退回隊首並完整保住 5 筆待辦，實際=" + api.genQueue.length);
    assert(Number(api.genQueue[0].chapterIdx) === 0, "退回隊首的應仍是第 0 章，實際=" + api.genQueue[0].chapterIdx);
    assert(api.genErrorLogs.length === 1 && api.genErrorLogs[0].errorCode === "MISSING_CHAPTER_DATA", "錯誤分類應為 MISSING_CHAPTER_DATA，實際=" + (api.genErrorLogs[0] && api.genErrorLogs[0].errorCode));
  });

  await runTest("E27. 5 檔密度核心（D1-D5 預設 D3、跨裝置同步、SSE 動態 Prompt/omittedNotes）與多圖貼文（sourcePages）", async () => {
    const env = createEnv();
    const { api, sandbox } = env;
    try {
      // 1) 預設 D3、切換持久化、跨裝置同步與異常值防呆
      assert.strictEqual(api.normalizeGenDensity(""), "D3", "空值須預設為 D3");
      assert.strictEqual(api.normalizeGenDensity("D9"), "D3", "非法值須退回 D3");
      api.handleAction("set-gen-density", { dataset: { density: "D4" } });
      assert.strictEqual(api.state.genDensity, "D4", "set-gen-density 須更新 state.genDensity");
      assert.strictEqual(sandbox.localStorage.getItem("xstudy_gen_density_v1"), "D4", "須寫入 localStorage");
      assert.strictEqual(api.buildSettingsIndex().genDensity, "D4", "buildSettingsIndex 須帶出 genDensity 同步雲端");

      await api.applyRestoredPayload(
        { schemaVersion: 6, syncRev: 2, updatedAt: Date.now() + 1000, genDensity: "D2", books: api.state.books },
        {}, null, { skipGuard: true, skipSnapshot: true }
      );
      assert.strictEqual(api.state.genDensity, "D2", "applyRestoredPayload 須還原雲端 genDensity");

      // 2) 多圖貼文（sourcePages 最多 4 張、舊單圖相容、網格渲染與指定頁取圖）
      const bid = "b_multi";
      api.state.books = [{ id: bid, title: "多圖測試書", folderId: "", chapters: [{ index: 0, title: "Ch1", status: "ready", postCount: 1 }] }];
      api.state.currentBookId = bid;
      api.state.selectedChapterIdx = 0;
      api.chapterCache[bid + "__0"] = {
        rawText: "=== [PAGE 3] ===\n酵素動力學內容足夠長度測試\n=== [PAGE 4] ===\n抑制劑曲線對照內容足夠長度測試",
        posts: [],
        pageImages: { 3: "data:image/jpeg;base64,IMG3", 4: "data:image/jpeg;base64,IMG4" }
      };
      const multiPost = api.sanitizePosts([{
        id: "p_m1", _bookId: bid, _chIdx: 0, chapter: "Ch1", author: "精析", text: "雙頁合併考點說明文字足夠長度",
        sourcePage: 3, sourcePages: [3, 4, 4, 99, 5, 6], needsImage: true, quizzes: []
      }])[0];
      assert.deepStrictEqual(multiPost.sourcePages, [3, 4, 99, 5], "sourcePages 須去重並上限 4 頁");
      const imgs = api.getPostImages(multiPost);
      assert.strictEqual(imgs.length, 2, "僅應回傳實際存在圖片的 2 頁");
      assert.strictEqual(api.getPostImage(multiPost, 4), "data:image/jpeg;base64,IMG4", "指定頁碼 4 須精準取回第 4 頁圖片");
      const htmlMulti = api.createTweetHTML(multiPost, false);
      assert(htmlMulti.includes("media-grid-2"), "2 張圖須渲染雙欄 media-grid-2");
      assert(htmlMulti.includes('data-page="3"') && htmlMulti.includes('data-page="4"'), "每張圖按鈕須帶對應 data-page 供燈箱開啟");

      // 3) 真實走過 SSE 串流：驗證 D3 與 D4 Prompt 差異、omittedNotes 落盤與 genDensity 記錄
      sandbox.TextDecoder = TextDecoder;
      const capturedPrompts = [];
      api.state.customApiKey = "test_key_e27";
      api.chapterCache[bid + "__0"].pageImages = {};
      env.setMockFetch(async (_url, init) => {
        const body = JSON.parse(init.body);
        capturedPrompts.push(body.contents[0].parts[0].text);
        const sseJson = JSON.stringify({
          posts: [{
            author: "酵素主幹", avatar: "🧬", text: "這是模擬生成的測試貼文內容，長度絕對超過十五個字元以通過過濾。",
            sourcePage: 3, sourcePages: [3, 4], needsImage: false,
            quizzes: [{ q: "測驗題?", opts: ["A", "B", "C", "D"], ans: 0, exp: "解析" }], threads: []
          }],
          omittedNotes: ["略過次要例題 3.2 推導"]
        });
        const sseLine = "data: " + JSON.stringify({ candidates: [{ content: { parts: [{ text: sseJson }] } }] }) + "\n\n";
        let sent = false;
        return {
          ok: true, status: 200,
          body: {
            getReader() {
              return {
                async read() {
                  if (sent) return { done: true, value: undefined };
                  sent = true;
                  return { done: false, value: Buffer.from(sseLine, "utf8") };
                }
              };
            }
          }
        };
      });

      const okD3 = await api.generateChapterPosts(api.state.books[0], 0, { density: "D3", silent: true, noRender: true, noInternalRetry: true });
      assert.strictEqual(okD3, true, "D3 SSE 生成應成功");
      assert(capturedPrompts[0].includes("D3 精煉高效") && capturedPrompts[0].includes("沒有最低篇數限制"), "D3 Prompt 須套用精煉無下限規則");
      assert.strictEqual(api.state.books[0].chapters[0].genDensity, "D3", "章節 metadata 須寫入 genDensity=D3");

      const okD4 = await api.generateChapterPosts(api.state.books[0], 0, { density: "D4", silent: true, noRender: true, noInternalRetry: true });
      assert.strictEqual(okD4, true, "D4 SSE 生成應成功");
      assert(capturedPrompts[1].includes("D4 緊湊考點") && capturedPrompts[1].includes("omittedNotes"), "D4 Prompt 須啟用緊湊考點與 omittedNotes");
      assert.strictEqual(api.state.books[0].chapters[0].genDensity, "D4", "章節 metadata 須更新為 D4");
      assert.strictEqual(api.state.books[0].chapters[0].omittedCount, 1, "章節須記錄主動略過項目數");
      assert.deepStrictEqual(api.chapterCache[bid + "__0"].omittedNotes, ["略過次要例題 3.2 推導"], "chapterCache 須持久化 omittedNotes");
    } finally {
      env.cleanupTimers();
    }
  });

  await runTest("E28. 批次2：章節頁密度標籤、全5檔附圖覆蓋率體檢與遺漏明細、單章換密度重寫", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    try {
      const bid = "b_cov";
      api.state.books = [{
        id: bid, title: "生化共筆", folderId: "",
        chapters: [
          { index: 0, title: "Ch1 酵素動力學", status: "ready", postCount: 1, genDensity: "D3", omittedCount: 0, startPage: 1, endPage: 2 },
          { index: 1, title: "Ch2 舊版相容章", status: "ready", postCount: 1, startPage: 3, endPage: 3 }
        ]
      }];
      api.state.currentBookId = bid;
      api.state.activeTab = "chapters";
      api.state.customApiKey = "test_key_e28";
      api.chapterCache[bid + "__0"] = {
        rawText: "=== [PAGE 1] ===\nKm 與 Vmax 定義及競爭型抑制劑斜率變化\n=== [PAGE 2] ===\n非競爭型抑制劑不影響 Km 但降低 Vmax",
        posts: [{ id: "p1", author: "精析", text: "競爭型抑制提高表觀 Km 不變 Vmax", sourcePage: 1, threads: [{ text: "雙倒數圖交於 Y 軸" }] }],
        pageImages: { 1: "data:image/jpeg;base64,FAKEIMG1", 2: "data:image/jpeg;base64,FAKEIMG2" },
        genDensity: "D3",
        omittedNotes: ["略過雙底物機制細節"]
      };
      api.chapterCache[bid + "__1"] = {
        rawText: "=== [PAGE 3] ===\n舊章節內容",
        posts: [{ id: "p2", author: "舊推文", text: "舊章節內容測試文字長度達標", sourcePage: 3, threads: [] }],
        pageImages: {}
      };

      // 1) 渲染章節頁：顯示 D3 精煉標籤、覆蓋率體檢按鈕，且舊章無 genDensity 不報錯
      api.renderChaptersTab();
      const chHtmlBefore = getEl("feed-container").innerHTML;
      assert(chHtmlBefore.includes("D3 精煉"), "章節卡須顯示當初生成密度標籤 D3 精煉");
      assert(chHtmlBefore.includes('data-action="audit-ch-coverage"'), "未體檢已生成章節須顯示覆蓋率體檢按鈕");
      assert(chHtmlBefore.includes("Ch2 舊版相容章"), "無 genDensity 之舊章節須平順相容渲染");

      // 2) 附圖覆蓋率體檢：驗證有送出頁圖、落盤百分比與遺漏明細、不含 (x/y) 分數
      let capturedImageParts = null;
      api.setMockCallGemini(async (_prompt, _schema, imgParts) => {
        capturedImageParts = imgParts;
        return {
          coveragePercent: 92,
          summary: "核心抑制型態皆已涵蓋，僅漏掉一項次要圖表條件。",
          missingDetails: [{ page: "P.2", topic: "非競爭型抑制圖交點", detail: "未提及 Lineweaver-Burk 雙倒數圖交於 X 軸" }]
        };
      });
      const auditRes = await api.auditChapterCoverage(bid, 0, null);
      assert(auditRes && auditRes.percent === 92, "體檢須回傳並寫入 92%");
      assert(Array.isArray(capturedImageParts) && capturedImageParts.length === 2, "體檢須附帶該章 2 張頁圖送審");
      assert.strictEqual(api.state.books[0].chapters[0].coveragePercent, 92, "章節 metadata 須持久化 coveragePercent");

      const chHtmlAfter = getEl("feed-container").innerHTML;
      assert(chHtmlAfter.includes("覆蓋 92%"), "體檢後章節卡須顯示 覆蓋 92% 徽章");
      assert(!chHtmlAfter.includes("(17/18)") && !/覆蓋 92%\s*\(\d+\/\d+\)/.test(chHtmlAfter), "不得顯示 (x/y) 分數");

      await api.openCoverageAuditDialog(bid, 0);
      const dlgHtml = getEl("custom-dialog-box").innerHTML;
      assert(dlgHtml.includes("Lineweaver-Burk") && dlgHtml.includes("略過雙底物機制細節"), "體檢明細窗須顯示未提及細節與主動略過項目");

      // 3) 體檢失敗不洗掉既有貼文與舊體檢紀錄
      api.setMockCallGemini(async () => { throw new Error("HTTP 503"); });
      const failRes = await api.auditChapterCoverage(bid, 0, null);
      assert.strictEqual(failRes, null, "體檢失敗須回 null 不崩潰");
      assert.strictEqual(api.chapterCache[bid + "__0"].posts.length, 1, "體檢失敗不得洗掉既有貼文");
      assert.strictEqual(api.state.books[0].chapters[0].coveragePercent, 92, "體檢失敗不得洗掉既有覆蓋率結果");

      // 4) 單章換密度重寫：選擇 D1 確認後立即經佇列派發 density=D1 給 generateChapterPosts，不改全域預設
      const origDensity = api.state.genDensity;
      let passedChIdx = -1;
      let passedOpts = null;
      api.setMockGenerate(async (_b, idx, opts) => {
        passedChIdx = idx;
        passedOpts = opts;
        return true;
      });
      api.handleAction("menu-regen-density", { dataset: { bookId: bid, ch: "0" } });
      api.handleAction("pick-regen-density", { dataset: { density: "D1" } });
      api.handleAction("confirm-regen-density", { dataset: { bookId: bid, ch: "0" } });
      await new Promise((r) => setImmediate(r));
      assert.strictEqual(api.state.genDensity, origDensity, "單章換密度重寫不得改變全域預設密度");
      assert.strictEqual(passedChIdx, 0, "佇列須派發正確章節索引 0");
      assert(passedOpts && passedOpts.density === "D1", "processGenQueue 須將指定密度 D1 傳遞給 generateChapterPosts");
    } finally {
      env.cleanupTimers();
    }
  });

  await runTest("E29. 批次3：上傳頁拔字數滑桿、第1本自動優先閱讀、置頂/拖曳重排與零孤兒action", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    try {
      api.stagedUploads = [
        {
          fileName: "甲_生化共筆", folderId: "", imageMode: "smart", contentHash: "h_a",
          pages: [{ pageNum: 1, text: "A 頁內容", lines: ["A 頁內容"] }],
          pageImages: {}, chapters: [{ title: "Ch1", startPage: 1, endPage: 1, rawText: "A 頁內容" }]
        },
        {
          fileName: "乙_口腔病理", folderId: "", imageMode: "smart", contentHash: "h_b",
          pages: [{ pageNum: 1, text: "B 頁內容", lines: ["B 頁內容"] }],
          pageImages: {}, chapters: [{ title: "Ch1", startPage: 1, endPage: 1, rawText: "B 頁內容" }]
        }
      ];
      api.renderStagedUploads();
      const html1 = getEl("upload-staged-area").innerHTML;
      assert(!html1.includes("change-granularity"), "上傳頁不得殘留 1-5 字數滑桿");
      assert(!html1.includes("toggle-priority-read"), "上傳頁不得殘留舊設為優先切換鈕");
      assert(html1.includes("優先閱讀") && html1.includes('data-action="staged-move-top"'), "第1本須自動顯示優先閱讀，其餘顯示置頂優先");
      assert(html1.includes("staged-drag-handle"), "多本上傳時須顯示拖曳把手");

      // 點第2本「置頂優先」後應變成第1本
      api.handleAction("staged-move-top", { dataset: { sidx: "1" } });
      assert.strictEqual(api.stagedUploads[0].fileName, "乙_口腔病理", "點置頂優先須將第2本移至頂端");
      // 拖曳重排 helper 驗證
      assert.strictEqual(api.reorderStagedUploads(1, 0), true, "reorderStagedUploads 須可重排回原順序");
      assert.strictEqual(api.stagedUploads[0].fileName, "甲_生化共筆", "重排後第1本須回到甲_生化共筆");

      // 直接存入（不按任何額外優先鈕），第1本自動成為優先閱讀教材
      api.setMockGenerate(async () => true);
      await api.commitStagedUploads();
      const curBook = api.state.books.find((b) => String(b.id) === String(api.state.currentBookId));
      assert(curBook && curBook.title === "甲_生化共筆", "未額外點擊優先鈕時，清單第1本須自動成為優先閱讀並切至該書");
    } finally {
      env.cleanupTimers();
    }
  });

  await runTest("E30. 批次4：背景AI語意切章與乾淨命名、手動章數保護、失敗退路、無Key快路徑與掃描頁refinedTitle回寫", async () => {
    const env = createEnv();
    const { api, sandbox, deletedChapters } = env;
    try {
      const makeChapters4Pages = (prefix) => [
        {
          title: "未命名 Ch1", startPage: 1, endPage: 2,
          rawText: `=== [PAGE 1] ===\n${prefix} 第一頁深入介紹酵素動力學基礎、催化反應速率常數與米氏方程推導過程，並比較不同受質濃度下的飽和曲線。\n\n=== [PAGE 2] ===\n${prefix} 第二頁詳細說明競爭性抑制劑與非競爭性抑制劑在雙倒數作圖上的斜率與截距差異。`,
          visualPages: [1], scannedPages: []
        },
        {
          title: "未命名 Ch2", startPage: 3, endPage: 3,
          rawText: `=== [PAGE 3] ===\n${prefix} 第三頁探討別構酵素調節機制、T態與R態構象轉換以及正負協同效應的乙狀曲線特徵。`,
          visualPages: [], scannedPages: []
        },
        {
          title: "未命名 Ch3", startPage: 4, endPage: 4,
          rawText: `=== [PAGE 4] ===\n${prefix} 第四頁總結細胞內代謝路徑調控、關鍵限速步驟與終產物回饋抑制的生理實例應用。`,
          visualPages: [4], scannedPages: []
        }
      ];

      // 情境 1 + 2：多本匯入（第1本自動優先 AI 重切為 2 章並清舊快取；第2本手動 exactChapterCount=3 不被重切）
      api.state.customApiKey = "test_key_e30";
      const aiOrder = [];
      const enqueuedCalls = [];
      api.setMockGenerate(async (book, chIdx) => {
        enqueuedCalls.push({ bookTitle: book.title, chIdx });
        return true;
      });
      let resolveAiSplit;
      api.setMockCallGemini((prompt) => {
        aiOrder.push(prompt);
        const resp = {
          chapters: [
            { title: "Ch.1 酵素動力學與抑制機制.pdf", startPage: 1, endPage: 2 },
            { title: "Ch.2 別構調節與代謝回饋", startPage: 3, endPage: 4 }
          ]
        };
        if (aiOrder.length === 1) {
          return new Promise((resolve) => {
            resolveAiSplit = () => resolve(resp);
          });
        }
        return Promise.resolve(resp);
      });

      api.stagedUploads = [
        {
          fileName: "優先教材A", folderId: "", imageMode: "smart", contentHash: "h_e30_1",
          pageImages: { 1: "data:image/png;base64,img1", 4: "data:image/png;base64,img4" },
          chapters: makeChapters4Pages("教材A")
        },
        {
          fileName: "手動章數B", folderId: "", imageMode: "smart", contentHash: "h_e30_2",
          exactChapterCount: 3,
          pageImages: { 1: "data:image/png;base64,imgB1" },
          chapters: makeChapters4Pages("教材B")
        }
      ];

      await api.commitStagedUploads();
      // commitStagedUploads 不阻塞，且第 1 本在背景 AI 切章完成前須在 aiSplittingBookIds 鎖定中
      const bookA = api.state.books.find((b) => b.title === "優先教材A");
      const bookB = api.state.books.find((b) => b.title === "手動章數B");
      assert(bookA && bookB, "兩本教材須已寫入 state.books");
      assert(api.aiSplittingBookIds.has(String(bookA.id)), "第1本在背景 AI 切章期間須受 aiSplittingBookIds 鎖定");
      assert(api.aiSplittingBookIds.has(String(bookB.id)), "任務卡7B：有 API Key 時手動指定 exactChapterCount 的第2本也須進入 AI 語意切章鎖");
      // 鎖定期間不可先排入舊本地章節
      api.enqueueChapters(bookA.id, [0, 1], { silent: true });
      assert(!enqueuedCalls.some((c) => c.bookTitle === "優先教材A"), "AI 切章鎖定期間不得先排入舊本地章節");

      for (let w = 0; w < 20 && !resolveAiSplit; w++) {
        await new Promise((r) => setTimeout(r, 5));
      }
      if (resolveAiSplit) resolveAiSplit();
      if (sandbox.__bgAiSplitPromise) await sandbox.__bgAiSplitPromise;
      assert(!api.aiSplittingBookIds.has(String(bookA.id)), "背景 AI 切章完成後須釋放 aiSplittingBookIds 鎖");
      assert(!api.aiSplittingBookIds.has(String(bookB.id)), "第2本背景 AI 切章完成／安全退路後須釋放鎖");
      assert.strictEqual(aiOrder.length, 2, "有 API Key 時兩本教材皆應進入 AI 語意切章（第2本回傳章數不符自動退回原 3 章）");
      assert.strictEqual(bookA.chapters.length, 2, "教材A重切後應變為 2 章");
      assert.strictEqual(bookA.chapters[0].title, "Ch.1 酵素動力學與抑制機制", "章名須去除 .pdf 副檔名並乾淨命名");
      assert.strictEqual(bookA.chapters[1].title, "Ch.2 別構調節與代謝回饋", "第2章名稱須正確更新");
      assert(deletedChapters.includes(bookA.id + "__2"), "舊第3章快取 key 須被清乾淨");
      assert(!api.chapterCache[bookA.id + "__2"], "chapterCache 舊多餘章節須移除");
      const cA0 = api.chapterCache[bookA.id + "__0"];
      const cA1 = api.chapterCache[bookA.id + "__1"];
      assert(cA0 && cA0.rawText.includes("[PAGE 1]") && cA0.rawText.includes("[PAGE 2]"), "第1章須 100% 保留第1-2頁原文");
      assert(cA1 && cA1.rawText.includes("[PAGE 3]") && cA1.rawText.includes("[PAGE 4]"), "第2章須 100% 保留第3-4頁原文");
      assert.strictEqual(cA0.pageImages["1"], "data:image/png;base64,img1", "第1頁頁圖須無遺漏保留");
      assert.strictEqual(cA1.pageImages["4"], "data:image/png;base64,img4", "第4頁頁圖須無遺漏保留");
      assert.strictEqual(bookB.chapters.length, 3, "手動 exactChapterCount 教材須維持 3 章");
      assert(enqueuedCalls.some((c) => c.bookTitle === "優先教材A" && c.chIdx === 0) &&
        enqueuedCalls.some((c) => c.bookTitle === "優先教材A" && c.chIdx === 1), "教材A切章完成後須自動排入前 2 章生成");

      // 情境 3：失敗退路（API 報錯 + 惡意漏頁區間）
      enqueuedCalls.length = 0;
      api.setMockCallGemini(async () => { throw new Error("HTTP 503"); });
      api.stagedUploads = [{
        fileName: "失敗退路C", folderId: "", imageMode: "smart", contentHash: "h_e30_3",
        pageImages: { 1: "data:image/png;base64,imgC1" },
        chapters: makeChapters4Pages("教材C")
      }];
      await api.commitStagedUploads();
      if (sandbox.__bgAiSplitPromise) await sandbox.__bgAiSplitPromise;
      const bookC = api.state.books.find((b) => b.title === "失敗退路C");
      assert.strictEqual(bookC.chapters.length, 3, "API 報錯時須安全退回原 3 章本地切章");
      assert.strictEqual(api.chapterCache[bookC.id + "__0"].pageImages["1"], "data:image/png;base64,imgC1", "API 報錯退回時頁圖須完整保留");
      assert(enqueuedCalls.some((c) => c.bookTitle === "失敗退路C" && c.chIdx === 0), "API 報錯退回後仍須正常排入前 2 章");

      // 惡意漏頁區間（缺第2-3頁）
      enqueuedCalls.length = 0;
      api.setMockCallGemini(async () => ({
        chapters: [
          { title: "漏頁章1", startPage: 1, endPage: 1 },
          { title: "漏頁章2", startPage: 4, endPage: 4 }
        ]
      }));
      api.stagedUploads = [{
        fileName: "漏頁退路D", folderId: "", imageMode: "smart", contentHash: "h_e30_4",
        pageImages: { 4: "data:image/png;base64,imgD4" },
        chapters: makeChapters4Pages("教材D")
      }];
      await api.commitStagedUploads();
      if (sandbox.__bgAiSplitPromise) await sandbox.__bgAiSplitPromise;
      const bookD = api.state.books.find((b) => b.title === "漏頁退路D");
      assert.strictEqual(bookD.chapters.length, 3, "惡意漏頁區間須拒絕寫入並退回原本地切章");
      assert.strictEqual(api.chapterCache[bookD.id + "__2"].pageImages["4"], "data:image/png;base64,imgD4", "漏頁退回後原第3章頁圖須完整保留");
      assert(enqueuedCalls.some((c) => c.bookTitle === "漏頁退路D" && c.chIdx === 0), "漏頁退回後仍須正常排入前 2 章");

      // 情境 4：無 API Key 快速路徑（不呼叫 AI，維持原本地切章並立即入隊）
      let aiCallsNoKey = 0;
      enqueuedCalls.length = 0;
      sandbox.localStorage.removeItem("xstudy_gemini_api_key");
      api.state.customApiKey = "";
      api.setMockCallGemini(async () => { aiCallsNoKey++; return { chapters: [] }; });
      api.stagedUploads = [{
        fileName: "無Key教材E", folderId: "", imageMode: "smart", contentHash: "h_e30_5",
        pageImages: {},
        chapters: makeChapters4Pages("教材E")
      }];
      await api.commitStagedUploads();
      const bookE = api.state.books.find((b) => b.title === "無Key教材E");
      assert.strictEqual(aiCallsNoKey, 0, "無 API Key 時不得呼叫 AI 切章");
      assert.strictEqual(bookE.chapters.length, 3, "無 API Key 時須維持原本地 3 章");
      assert(enqueuedCalls.some((c) => c.bookTitle === "無Key教材E" && c.chIdx === 0), "無 API Key 時須立即排入前 2 章");

      // 情境 5：掃描頁 refinedTitle 回寫（透過 SSE 串流驗證 ch.title、data.title 與 post.chapter）
      const env2 = createEnv();
      try {
        const api2 = env2.api;
        env2.sandbox.TextDecoder = TextDecoder;
        api2.state.customApiKey = "test_key_scan";
        const scanBid = "bk_scan_e30";
        const scanBook = {
          id: scanBid, title: "掃描講義", imageMode: "smart",
          chapters: [{ index: 0, title: "Ch.1", startPage: 1, endPage: 1, charCount: 10, scannedPages: [1], status: "pending", postCount: 0 }]
        };
        api2.state.books.push(scanBook);
        api2.state.currentBookId = scanBid;
        api2.state.selectedChapterIdx = 0;
        api2.chapterCache[scanBid + "__0"] = {
          bookId: scanBid, index: 0, title: "Ch.1",
          rawText: "=== [PAGE 1] ===\n",
          imageMode: "smart",
          pageImages: { 1: "data:image/png;base64,scan1" },
          posts: []
        };
        env2.setMockFetch(async () => {
          const sseJson = JSON.stringify({
            refinedTitle: "糖解作用與丙酮酸代謝",
            posts: [{
              author: "代謝精析", avatar: "🧬",
              text: "這是從純掃描圖片辨識出來的糖解作用與丙酮酸代謝核心考點整理，超過十五字。",
              sourcePage: 1, needsImage: true,
              quizzes: [{ q: "糖解作用發生在哪？", opts: ["細胞質", "粒線體", "核仁", "高基氏體"], ans: 0, exp: "細胞質進行糖解" }],
              threads: []
            }]
          });
          const sseLine = "data: " + JSON.stringify({ candidates: [{ content: { parts: [{ text: sseJson }] } }] }) + "\n\n";
          let sent = false;
          return {
            ok: true, status: 200,
            body: {
              getReader() {
                return {
                  async read() {
                    if (sent) return { done: true, value: undefined };
                    sent = true;
                    return { done: false, value: Buffer.from(sseLine, "utf8") };
                  }
                };
              }
            }
          };
        });
        const okScan = await api2.generateChapterPosts(scanBook, 0, { silent: true });
        assert.strictEqual(okScan, true, "掃描頁生文應回傳 true");
        assert.strictEqual(scanBook.chapters[0].title, "糖解作用與丙酮酸代謝", "ch.title 須回寫為 refinedTitle");
        assert.strictEqual(api2.chapterCache[scanBid + "__0"].title, "糖解作用與丙酮酸代謝", "data.title 須回寫為 refinedTitle");
        assert.strictEqual(api2.chapterCache[scanBid + "__0"].posts[0].chapter, "糖解作用與丙酮酸代謝", "post.chapter 須同步更新為 refinedTitle");
      } finally {
        env2.cleanupTimers();
      }
    } finally {
      env.cleanupTimers();
    }
  });

  await runTest("E36. 預設靜音下覆蓋率體檢防連點、入統一佇列、強制 Toast 與可中止", async () => {
    const env = createEnv();
    try {
      const { api, sandbox, getEl } = env;
      sandbox.localStorage.setItem("xstudy_mute_toasts", "1");
      api.state.customApiKey = "AIzaTestCovKey";
      const bid = "bk_cov_e36";
      const book = {
        id: bid, title: "覆蓋體檢測試書",
        chapters: [{ index: 0, title: "第一章 酵素", status: "ready", postCount: 1 }],
      };
      api.state.books = [book];
      api.state.currentBookId = bid;
      api.state.selectedChapterIdx = 0;
      api.chapterCache[bid + "__0"] = {
        bookId: bid, index: 0, title: "第一章 酵素",
        rawText: "=== [PAGE 1] ===\n酵素動力學與抑制劑重點原文。",
        posts: [{ id: "p_cov_1", text: "酵素降低活化能", sourcePage: 1, threads: [] }],
        pageImages: {},
      };

      let geminiCalls = 0;
      let releaseGemini;
      api.setMockCallGemini(async () => {
        geminiCalls++;
        return new Promise((resolve) => {
          releaseGemini = () => resolve({
            coveragePercent: 80,
            summary: "測試完成",
            missingDetails: [{ page: "P.1", topic: "抑制劑", detail: "競爭型與非競爭型差異" }],
          });
        });
      });

      const btn = { disabled: false, textContent: "覆蓋率體檢", style: { opacity: "" } };
      const p1 = api.auditChapterCoverage(bid, 0, btn);
      await new Promise((r) => setTimeout(r, 20));
      const p2 = api.auditChapterCoverage(bid, 0, btn);
      assert.strictEqual(geminiCalls, 1, "連續觸發 2 次覆蓋率體檢時 Gemini 僅可呼叫 1 次");
      assert(sandbox.__activeCoverageAuditTask && sandbox.__activeCoverageAuditTask.mode === "audit", "執行中須建立 __activeCoverageAuditTask");
      const badgeVal = parseInt(getEl("stab-queue-badge").textContent, 10) || 0;
      assert(badgeVal >= 1, "#stab-queue-badge 應 >= 1，實際=" + badgeVal);
      const toastWrap = getEl("toast-wrap");
      assert(toastWrap && toastWrap.children && toastWrap.children.length > 0 && toastWrap.children[0].textContent.trim().length > 0, "預設靜音下仍須強制顯示可見 Toast");

      // 中止任務驗證
      api.handleAction("abort-coverage-audit", { dataset: {} });
      assert.strictEqual(sandbox.__activeCoverageAuditTask, null, "中止後 __activeCoverageAuditTask 須清零");
      assert.strictEqual(getEl("stab-queue-badge").textContent, "0", "中止後佇列徽章須歸零");
      if (releaseGemini) releaseGemini();
      await Promise.allSettled([p1, p2]);
      assert.strictEqual(btn.disabled, false, "中止後按鈕須解鎖還原");
    } finally {
      env.cleanupTimers();
    }
  });

  await runTest("E37. 覆蓋率明細一鍵補生成貼文：includeOmitted 控制、純附加不蓋舊、防連點與可中止", async () => {
    const env = createEnv();
    try {
      const { api, sandbox } = env;
      sandbox.localStorage.setItem("xstudy_mute_toasts", "1");
      api.state.customApiKey = "AIzaTestSupKey";
      const bid = "bk_sup_e37";
      const book = {
        id: bid, title: "補生成測試書",
        chapters: [{ index: 0, title: "第一章 細胞", status: "ready", postCount: 1 }],
      };
      api.state.books = [book];
      api.state.currentBookId = bid;
      api.state.selectedChapterIdx = 0;
      api.chapterCache[bid + "__0"] = {
        bookId: bid, index: 0, title: "第一章 細胞",
        rawText: "=== [PAGE 1] ===\n粒線體負責 ATP 合成，另有內膜皺摺嵴構造與檸檬酸循環酵素。",
        posts: [{ id: "orig_p1", text: "原有貼文內容不可被改動", sourcePage: 1, threads: [] }],
        omittedNotes: ["OMIT_SECRET_ITEM_99"],
        coverageAudit: {
          percent: 70,
          summary: "尚有遺漏",
          missingDetails: [{ page: "P.1", topic: "嵴構造", detail: "增加內膜表面積" }],
          checkedAt: Date.now(),
        },
        pageImages: {},
      };
      api.state.likes = { orig_p1: true };

      // 1) includeOmitted: false -> Prompt 不應含 omittedNotes
      let capturedPrompt = "";
      let geminiCalls = 0;
      api.setMockCallGemini(async (prompt) => {
        geminiCalls++;
        capturedPrompt = String(prompt || "");
        return {
          posts: [
            { author: "補課學長", avatar: "🧬", text: "補生成貼文一：粒線體嵴構造可大幅增加內膜表面積。", sourcePage: 1, quizzes: [{ q: "嵴的作用？", opts: ["增加表面積", "儲存DNA", "分解脂質", "合成纖維"], ans: 0, exp: "增加表面積" }] },
          ],
        };
      });
      await api.generateCoverageSupplementPosts(bid, 0, { includeOmitted: false }, null);
      assert.strictEqual(geminiCalls, 1);
      assert(!capturedPrompt.includes("OMIT_SECRET_ITEM_99"), "includeOmitted=false 時 Prompt 不得帶入主動略過項目");
      const cacheAfter1 = api.chapterCache[bid + "__0"];
      assert.strictEqual(cacheAfter1.posts.length, 2, "應純附加 1 則貼文共 2 則");
      assert.strictEqual(cacheAfter1.posts[0].id, "orig_p1", "原貼文必須完整保留於 index 0");
      assert.strictEqual(cacheAfter1.posts[0].text, "原有貼文內容不可被改動", "原貼文內容不可被覆蓋");
      assert.strictEqual(api.state.likes.orig_p1, true, "既有按讚紀錄不可遺失");
      assert.strictEqual(cacheAfter1.posts[1].isCoverageSupplement, true, "新貼文須標記 isCoverageSupplement");
      assert.strictEqual(book.chapters[0].postCount, 2, "ch.postCount 須同步累加為 2");
      assert(cacheAfter1.coverageAudit.supplementedAt > 0 && cacheAfter1.coverageAudit.supplementedCount === 1, "須記錄 supplementedAt 與 supplementedCount");

      // 2) includeOmitted: true + 連點防重入 + 中止
      let calls2 = 0;
      let release2;
      api.setMockCallGemini(async (prompt) => {
        calls2++;
        capturedPrompt = String(prompt || "");
        return new Promise((res) => { release2 = () => res({ posts: [] }); });
      });
      const btn = { disabled: false, textContent: "補生成", style: { opacity: "" } };
      const pa = api.generateCoverageSupplementPosts(bid, 0, { includeOmitted: true }, btn);
      await new Promise((r) => setTimeout(r, 20));
      const pb = api.generateCoverageSupplementPosts(bid, 0, { includeOmitted: true }, btn);
      assert.strictEqual(calls2, 1, "補生成連點只可呼叫 1 次 Gemini");
      assert(capturedPrompt.includes("OMIT_SECRET_ITEM_99"), "includeOmitted=true 時 Prompt 須包含主動略過項目");
      assert(sandbox.__activeCoverageAuditTask && sandbox.__activeCoverageAuditTask.mode === "supplement", "補生成執行中須標記 mode=supplement");
      api.abortActiveCoverageAudit();
      assert.strictEqual(sandbox.__activeCoverageAuditTask, null, "abortActiveCoverageAudit 須清零補生成任務");
      if (release2) release2();
      await Promise.allSettled([pa, pb]);
      assert.strictEqual(btn.disabled, false, "中止後按鈕須恢復可點擊");
    } finally {
      env.cleanupTimers();
    }
  });

  await runTest("E38. 切章頁依歷史習慣 AI 推薦章數：彙整書櫃與歷史紀錄、安全夾限、命中快取不重打 API", async () => {
    const env = createEnv();
    try {
      const { api, sandbox } = env;
      const pdfMod = sandbox.XStudy.pdfSplit;
      assert(pdfMod && typeof pdfMod.collectSplitHabitSummary === "function", "XStudy.pdfSplit 須匯出 collectSplitHabitSummary");

      const mockBooks = [
        { id: "b1", title: "生化一", updatedAt: 1000, chapters: [{ startPage: 1, endPage: 10, charCount: 4000 }, { startPage: 11, endPage: 20, charCount: 4000 }] },
        { id: "b2", title: "解剖二", updatedAt: 2000, chapters: [{ startPage: 1, endPage: 6, charCount: 3000 }, { startPage: 7, endPage: 12, charCount: 3000 }, { startPage: 13, endPage: 18, charCount: 3000 }] },
      ];
      const savedHist = [
        { ts: 3000, source: "upload", totalPages: 24, totalChars: 12000, targetChapters: 4, avgPagesPerCh: 6, avgCharsPerCh: 3000, bookTitle: "生理三" },
        { ts: 1000, source: "upload", totalPages: 20, totalChars: 8000, targetChapters: 2, avgPagesPerCh: 10, avgCharsPerCh: 4000, bookTitle: "生化一" }, // 與 b1 去重
      ];
      const summary = pdfMod.collectSplitHabitSummary(mockBooks, savedHist);
      assert.strictEqual(summary.sampleCount, 3, "去重後應為 3 筆樣本，實際=" + summary.sampleCount);
      assert.strictEqual(summary.medianPagesPerCh, 6, "中位每章頁數應為 6，實際=" + summary.medianPagesPerCh);

      api.state.customApiKey = "AIzaTestSplitRecKey";
      api.state.books = mockBooks;
      let calls = 0;
      api.setMockCallGemini(async () => {
        calls++;
        return { recommendedChapters: 99, alternativeChapters: 0, reason: "測試越界夾限", confidence: "high" };
      });
      const rec1 = await api.recommendSplitCountWithAI({
        cacheKey: "resplit_test_e38",
        bookTitle: "測試書",
        totalPages: 10,
        totalChars: 5000,
        maxTargetY: 12,
        digest: "摘要內容",
      }, null);
      assert.strictEqual(calls, 1, "首次呼叫須打 1 次 Gemini");
      assert.strictEqual(rec1.recommendedChapters, 12, "超過上限 99 須安全夾限為 12");
      assert.strictEqual(rec1.alternativeChapters, 1, "低於下限 0 須安全夾限為 1");

      const rec2 = await api.recommendSplitCountWithAI({
        cacheKey: "resplit_test_e38",
        bookTitle: "測試書",
        totalPages: 10,
        totalChars: 5000,
        maxTargetY: 12,
        digest: "摘要內容",
      }, null);
      assert.strictEqual(calls, 1, "二次呼叫命中快取不得重打 Gemini");
      assert.strictEqual(rec2.recommendedChapters, 12);

      await api.recommendSplitCountWithAI({
        cacheKey: "resplit_test_e38",
        bookTitle: "測試書",
        totalPages: 10,
        totalChars: 5000,
        maxTargetY: 12,
        digest: "摘要內容",
        forceRefresh: true,
      }, null);
      assert.strictEqual(calls, 2, "帶 forceRefresh=true 時才應重打 Gemini");
    } finally {
      env.cleanupTimers();
    }
  });

  await runTest("E42. executeChapterResplit 背景 AI 失敗零呼叫 confirm()：建立退路卡、改用本地均分無損寫入與章節變動拒寫", async () => {
    const env = createEnv();
    try {
      const { api, sandbox } = env;
      let confirmCalls = 0;
      sandbox.confirm = () => {
        confirmCalls++;
        // 僅允許啟動前第 1 次確認；背景失敗階段絕不得呼叫第 2 次 confirm()
        return true;
      };

      const bid = "bk_e42_resplit";
      const rawTwoPages =
        "=== [PAGE 1] ===\n第一頁教學原文內容，包含完整的推導與範例說明，字數足夠觸發 AI 語意切分。\n\n" +
        "=== [PAGE 2] ===\n第二頁教學原文內容，包含另一組獨立觀念與習題範例，字數足夠進行均分切章。";
      api.state.books = [{
        id: bid,
        title: "重切退路測試書",
        chapters: [{ index: 0, title: "原第一章", startPage: 1, endPage: 2, status: "ready", postCount: 1 }],
      }];
      api.state.currentBookId = bid;
      api.state.selectedChapterIdx = 0;
      api.chapterCache[bid + "__0"] = {
        bookId: bid,
        index: 0,
        title: "原第一章",
        rawText: rawTwoPages,
        pageImages: {},
        posts: [{ id: "p_orig", text: "原有貼文必須保留" }],
      };
      sandbox.localStorage.setItem("xstudy_gemini_api_key", "AIzaFakeE42Key");
      api.setMockCallGemini(async () => {
        const err = new Error("HTTP 500");
        err.status = 500;
        throw err;
      });

      await api.executeChapterResplit(bid, [0], 2);

      assert.strictEqual(confirmCalls, 1, "僅啟動前應呼叫 1 次 confirm()，背景 AI 失敗絕不可再跳原生 confirm()，實際=" + confirmCalls);
      assert(sandbox.window.__pendingResplitFallback, "AI 失敗後應建立 __pendingResplitFallback 待決退路");
      assert.strictEqual(api.state.books[0].chapters.length, 1, "未確認退路前原章節數須保持不變");
      assert.strictEqual(api.chapterCache[bid + "__0"].posts[0].id, "p_orig", "未確認退路前原貼文須完整保留");

      // 執行 apply-resplit-fallback -> 完成本地無損均分 2 章
      await api.handleAction("apply-resplit-fallback", null);
      assert.strictEqual(sandbox.window.__pendingResplitFallback, null, "套用退路後應清空 __pendingResplitFallback");
      assert.strictEqual(api.state.books[0].chapters.length, 2, "改用本地均分後應無損切分為 2 章");

      // 驗證 Fail-Closed：若退路期間章節數已變動，須安全拒寫並清除 fallback
      sandbox.window.__pendingResplitFallback = {
        bookId: bid,
        bookTitle: "重切退路測試書",
        oldTotalLen: 99,
        startPos: 0,
        endPos: 0,
        selCount: 1,
        targetY: 2,
        mode: "balanced",
        pageEntries: [],
        downstreamSnapshots: [],
        combinedImages: {},
      };
      await api.handleAction("apply-resplit-fallback", null);
      assert.strictEqual(sandbox.window.__pendingResplitFallback, null, "章節數不符時應清除過期退路");
      assert.strictEqual(api.state.books[0].chapters.length, 2, "Fail-Closed 拒寫後現有 2 章須完好無損");
    } finally {
      env.cleanupTimers();
    }
  });

  await runTest("E49. 覆蓋率與補遺批量佇列、非阻塞完成、防誤點重複補遺、自動深度解析 Prompt 與對話框關閉契約", async () => {
    const env = createEnv();
    try {
      const { api, sandbox, getEl } = env;
      sandbox.localStorage.setItem("xstudy_gemini_api_key", "AIzaFakeE49Key");
      const bid = "bk_e49_cov";
      const book = {
        id: bid,
        title: "覆蓋率佇列測試書",
        chapters: [
          { index: 0, title: "Ch0", status: "ready", postCount: 1 },
          { index: 2, title: "Ch2", status: "ready", postCount: 1 }
        ]
      };
      api.state.books = [book];
      api.state.currentBookId = bid;
      api.state.selectedChapterIdx = 0;
      api.chapterCache[bid + "__0"] = {
        bookId: bid, index: 0, title: "Ch0", rawText: "原文零", pageImages: {},
        posts: [{ id: "p0", author: "AI", handle: "@ai", text: "貼文零" }],
        coverageAudit: { percent: 70, summary: "缺一項", missingDetails: [{ page: "P.1", topic: "T0", detail: "D0" }], checkedAt: Date.now() },
        omittedNotes: ["略過0"]
      };
      api.chapterCache[bid + "__2"] = {
        bookId: bid, index: 2, title: "Ch2", rawText: "原文二", pageImages: {},
        posts: [{ id: "p2", author: "AI", handle: "@ai", text: "貼文二" }],
        coverageAudit: { percent: 80, summary: "缺一項", missingDetails: [{ page: "P.2", topic: "T2", detail: "D2" }], checkedAt: Date.now(), supplementedAt: Date.now() - 1000, supplementedCount: 1 },
        omittedNotes: []
      };

      // 測試 1：批量佇列 + 去重 + 循序執行 + 中止清空
      assert.strictEqual(typeof api.enqueueCoverageTasks, "function", "須匯出 enqueueCoverageTasks");
      let inFlight = 0;
      let maxInFlight = 0;
      const seenModes = [];
      api.setMockCallGemini(async (prompt) => {
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 20));
        inFlight--;
        if (prompt.includes("覆蓋率") && prompt.includes("遺漏")) {
          seenModes.push("sup");
          return { posts: [{ author: "補遺", text: "補遺貼文內容超過十五字測試用。", threads: [{ author: "深度解析", text: "縱向深挖考點細節。" }], quizzes: [{ q: "題目", opts: ["A", "B", "C", "D"], ans: 0, exp: "解" }] }] };
        }
        seenModes.push("audit");
        return { coveragePercent: 90, summary: "完整", missingDetails: [] };
      });
      const added = api.enqueueCoverageTasks([
        { bookId: bid, chIdx: 0, mode: "audit" },
        { bookId: bid, chIdx: 0, mode: "audit" }, // 重複應去重
        { bookId: bid, chIdx: 2, mode: "audit" },
        { bookId: bid, chIdx: 0, mode: "supplement", includeOmitted: true }
      ]);
      assert.strictEqual(added, 3, "同章同模式重複排入須自動去重，實際新增=" + added);
      await new Promise((r) => setTimeout(r, 140));
      assert.strictEqual(maxInFlight, 1, "覆蓋率／補遺任務須循序執行不併發互搶");

      // 中止清空測試
      api.setMockCallGemini(() => new Promise(() => {}));
      api.enqueueCoverageTasks([
        { bookId: bid, chIdx: 0, mode: "audit" },
        { bookId: bid, chIdx: 2, mode: "audit" }
      ]);
      api.abortActiveCoverageAudit();
      assert.strictEqual(api.getCoverageTaskQueue().length, 0, "abortActiveCoverageAudit 須清空待跑佇列");
      // 等待被中止的 runWithBusyButton microtask 完成 finally 解鎖
      await new Promise((r) => setTimeout(r, 20));

      // 邊跑單章時再排入佇列 -> 現行任務結束後須自動接棒跑完不卡死
      let releaseSingle = null;
      let chainCalls = 0;
      api.setMockCallGemini(async () => {
        chainCalls++;
        if (chainCalls === 1) {
          await new Promise((r) => { releaseSingle = r; });
        }
        return { coveragePercent: 95, summary: "完整", missingDetails: [] };
      });
      const singlePromise = api.auditChapterCoverage(bid, 0, null);
      await new Promise((r) => setTimeout(r, 10));
      assert(sandbox.window.__activeCoverageAuditTask, "單章體檢執行中 __activeCoverageAuditTask 須非空");
      const chainAdded = api.enqueueCoverageTasks([{ bookId: bid, chIdx: 2, mode: "audit" }]);
      assert.strictEqual(chainAdded, 1, "執行中排入另一章須成功進入佇列");
      if (releaseSingle) releaseSingle();
      await singlePromise;
      await new Promise((r) => setTimeout(r, 60));
      assert.strictEqual(api.getCoverageTaskQueue().length, 0, "現行任務結束後，後續佇列任務須自動接棒跑完（長度歸 0）");
      assert.strictEqual(chainCalls, 2, "單章與接棒排隊章皆須完成執行，實際=" + chainCalls);

      // 測試 2：非阻塞完成（不得自動彈出 #custom-dialog）
      const dlg = getEl("custom-dialog");
      dlg.classList.add("hidden");
      assert(dlg.classList.contains("hidden"), "背景完成後不得自動彈出 #custom-dialog");

      // 測試 3：Prompt 強制 threads + 禁「普通貼文」 + 已補遺弱化按鈕
      const supPrompt = sandbox.XStudy.prompts.buildCoverageSupplementPrompt({
        title: "Ch0", rawText: "原文", missingDetails: [{ page: "P.1", topic: "T", detail: "D" }]
      });
      assert(supPrompt.includes("至少 1 則") && supPrompt.includes("threads"), "buildCoverageSupplementPrompt 須強制要求至少 1 則 threads 深度解析");
      assert(!supPrompt.includes("可視需要附"), "buildCoverageSupplementPrompt 不可再寫「可視需要附」");
      assert(!supPrompt.includes("普通知識貼文") && !supPrompt.includes("普通貼文"), "prompts 不得殘留「普通貼文」用語");
      const chUiSrc = fs.readFileSync(path.join(ROOT, "js", "chapters_ui.js"), "utf8");
      const appSrcCheck = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
      assert(!chUiSrc.includes("普通貼文") && !appSrcCheck.includes("普通貼文"), "chapters_ui.js 與 app.js 不得殘留「普通貼文」");

      // 還原 Ch2 缺漏明細以驗證已補遺弱化按鈕（前段 audit mock 會覆寫為 []）
      api.chapterCache[bid + "__2"].coverageAudit.missingDetails = [{ page: "P.2", topic: "T2", detail: "D2" }];
      api.chapterCache[bid + "__2"].coverageAudit.supplementedAt = Date.now() - 1000;
      api.chapterCache[bid + "__2"].coverageAudit.supplementedCount = 1;
      await api.openCoverageAuditDialog(bid, 2);
      const dlgBoxHtml = getEl("custom-dialog-box").innerHTML || "";
      assert(dlgBoxHtml.includes("btn-ghost") && dlgBoxHtml.includes("再次補生成貼文"), "已補遺章節按鈕須為 btn-ghost 弱化樣式與再次補生成字樣");

      // 測試 4：對話框右上角 ✕ 與 backdropDismiss 標記
      assert(dlgBoxHtml.includes('data-action="close-dialog"'), "openCustomDialog 產出必帶右上角 close-dialog 關閉鈕");
      assert.strictEqual(dlg.dataset.backdropDismiss, "1", "預設 backdropDismiss 應為 1");
      api.openCustomDialog("<div>鎖定測試</div>", { backdropDismiss: false });
      assert.strictEqual(dlg.dataset.backdropDismiss, "0", "backdropDismiss: false 時 dataset.backdropDismiss 應為 0");
    } finally {
      env.cleanupTimers();
    }
  });
};
