"use strict";

module.exports = async function run_core_render(h) {
  const {
    fs, path, vm, assert, ROOT,
    htmlSrc, appSrc, swSrc, cssSrc, geminiMdSrc,
    getOrderedModuleScriptsFromHtml, getAllFrontendSource,
    createEnv, runTest,
  } = h;

  await runTest("C1. 徹底拔除北歐神話概論，且刪光所有教材後不復活、空書櫃渲染不當機", async () => {
    assert(!appSrc.includes("norse_myth_sample"), "不得殘留 norse_myth_sample");
    assert(!appSrc.includes("北歐神話"), "不得殘留北歐神話文案");
    const { api } = createEnv();
    api.state.books = [{ id: "only_one", title: "唯一教材", chapters: [{ index: 0, title: "Ch1" }] }];
    api.state.currentBookId = "only_one";
    await api.deleteBookCompletely("only_one");
    assert.strictEqual(api.state.books.length, 0, "刪光教材後不得自動復活範例書");
    assert.strictEqual(api.state.currentBookId, "");
    api.updateHeader();
    api.renderFeed(true);
    api.renderLibraryView();
  });

  await runTest("C2. showToast 裝飾性 Emoji 歸零 & index.html 僅保留個人頭像 Emoji", async () => {
    const appLines = appSrc.split("\n");
    const badToastLines = appLines.filter((l) => /showToast\s*\(/.test(l) && /\p{Extended_Pictographic}/u.test(l));
    assert.strictEqual(badToastLines.length, 0, "showToast 不得殘留裝飾性 Emoji: " + badToastLines.join(" | "));
    const htmlEmojiLines = htmlSrc.split("\n").filter((l) => /\p{Extended_Pictographic}/u.test(l));
    htmlEmojiLines.forEach((l) => {
      assert(/avatar/.test(l), "index.html 非頭像區域不得含 Emoji: " + l.trim());
    });
  });

  await runTest("D1. PWA 新版偵測顯示通知條，且背景忙碌時不靜默強制重整", async () => {
    const env = createEnv();
    const { api, getEl, sandbox } = env;
    const banner = getEl("update-banner");
    const bannerText = getEl("update-banner-text");

    // 遠端版號與本機相同 -> 不顯示
    env.setMockFetch(async () => ({ ok: true, text: async () => "// sw-v" + api.getSyncAppVerNum() }));
    const sameRes = await api.checkForAppUpdate({ force: true });
    assert.strictEqual(sameRes.hasUpdate, false);
    assert.strictEqual(banner.classList.contains("hidden"), true);

    // 遠端版號較新 -> 顯示通知條
    const nextVer = api.getSyncAppVerNum() + 1;
    env.setMockFetch(async () => ({ ok: true, text: async () => "// sw-v" + nextVer + "\n" }));
    const newRes = await api.checkForAppUpdate({ force: true });
    assert.strictEqual(newRes.hasUpdate, true);
    assert.strictEqual(banner.classList.contains("hidden"), false, "偵測到新版須顯示 #update-banner");
    assert(bannerText.textContent.includes("v" + nextVer), "通知條應顯示新版號");

    // 點「稍後」可收起，同版不重複打擾
    api.handleAction("dismiss-app-update", { dataset: {} });
    assert.strictEqual(banner.classList.contains("hidden"), true);
    await api.checkForAppUpdate({ force: true });
    assert.strictEqual(banner.classList.contains("hidden"), true, "同版已點稍後不應重複彈出");

    // 背景生成進行中點「立即更新」-> 取消時不可強制重整；確定時才觸發重整
    let reloadCount = 0;
    sandbox.__onAppUpdateReload = () => { reloadCount++; };
    api.activeGenTask = { bookId: "b1", chapterIdx: 0 };
    env.setConfirmResult(false);
    const rNo = api.applyAppUpdate();
    assert.strictEqual(rNo, false);
    assert.strictEqual(reloadCount, 0, "背景生成中取消確認不可強制重整");

    env.setConfirmResult(true);
    const rYes = api.applyAppUpdate();
    assert.strictEqual(rYes, true);
    assert.strictEqual(reloadCount, 1, "使用者確認後應觸發更新重整");
  });

  await runTest("D2. 介面結構自動守門員（1A 無紫色系、彈窗防裁切滾動、縮放封頂）", async () => {
    assert(cssSrc.includes("align-items: flex-start !important;"), "彈窗須維持頂部對齊防裁切");
    assert(cssSrc.includes("overflow-y: auto !important;"), "彈窗遮罩須維持可捲動");
    assert(cssSrc.includes("margin: auto !important;"), "彈窗內框須維持 margin: auto");
    assert(cssSrc.includes("--ui-chrome-zoom"), "須保留工具介面縮放封頂變數");
    assert(cssSrc.includes(".update-banner {"), "styles.css 須含 #update-banner 樣式");
    const purpleHexRx = /#(?:7c3aed|8b5cf6|9333ea|a855f7|6d28d9|5b21b6|c084fc|d8b4fe)/i;
    assert(!purpleHexRx.test(cssSrc), "styles.css 嚴禁紫色系色碼");
  });

  await runTest("D3. index.html 含 #update-banner 與 SW updatefound 監聽（無強制 controllerchange 重整）", async () => {
    assert(htmlSrc.includes('id="update-banner"'));
    assert(htmlSrc.includes('data-action="apply-app-update"'));
    assert(htmlSrc.includes('addEventListener("updatefound"'));
    assert(!htmlSrc.includes("controllerchange"), "不得綁定無條件 controllerchange 強制重整");
  });

  await runTest("D5. 匯入存圖 2400px/0.90 含畫布安全上限 & 燈箱雙指與滾輪上限達 10 倍", async () => {
    const lbSrc = fs.readFileSync(path.join(ROOT, "js/lightbox_gestures.js"), "utf8");
    assert(appSrc.includes("const targetWidth = 2400;"), "存圖寬度須為 2400px");
    assert(appSrc.includes('canvas.toDataURL("image/jpeg", 0.9)'), "存圖 JPEG 品質須為 0.9");
    assert(appSrc.includes("const maxArea = 10000000;"), "須含行動端畫布安全面積上限");
    assert(lbSrc.includes("Math.min(10, startScale * (dist / startDist))"), "雙指縮放上限須達 10 倍");
    assert(lbSrc.includes("Math.min(10, oldScale * factor)"), "滾輪縮放上限須達 10 倍");
  });

  await runTest("D6. 送給 AI 的圖表解析度提升至 1440–1600px / 0.85（掃描頁 0.88）", async () => {
    assert(appSrc.includes("const baseMaxW = cnt <= 8 ? 1600 : (cnt <= 16 ? 1500 : 1440);"), "送 AI 寬度須達 1440–1600px");
    assert(appSrc.includes("const baseQual = 0.85;"), "送 AI 品質須達 0.85");
    assert(appSrc.includes("isSc ? 0.88 : baseQual"), "掃描頁品質須達 0.88");
  });

  await runTest("E12. 見微知著通則：index.html 全部設定頁籤切換後皆必顯示對應面板且不可空白", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    const htmlSrc = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    const tabs = [];
    const re = /data-action="switch-stab"[^>]*data-stab="([^"]+)"/g;
    let m;
    while ((m = re.exec(htmlSrc)) !== null) tabs.push(m[1]);
    assert(tabs.length >= 4, "應解析到所有設定分頁頁籤，實際=" + tabs.length);
    tabs.forEach((tab) => {
      assert(htmlSrc.includes(`id="stab-${tab}"`), "index.html 缺少對應面板 #stab-" + tab);
      api.switchStab(tab);
      assert(getEl("stab-" + tab).classList.contains("hidden") === false, "切到分頁 " + tab + " 時 #stab-" + tab + " 不可維持 hidden");
      tabs.forEach((other) => {
        if (other !== tab) {
          assert(getEl("stab-" + other).classList.contains("hidden") === true, "切到 " + tab + " 時其他分頁 #stab-" + other + " 應隱藏");
        }
      });
    });
  });

  await runTest("E18. v155 指定章數純函式、共用資料夾移動與高頻防連點／長按拖曳守門", async () => {
    const env = createEnv();
    const { api } = env;
    const topics = ["糖解作用關鍵限速酵素", "檸檬酸循環與調節位點", "氧化磷酸化電子傳遞鏈", "脂肪酸貝他氧化路徑", "胺基酸脫胺與尿素循環", "核酸合成與調控機轉"];
    const samplePages = topics.map((topic, i) => {
      const lns = [
        topic,
        "本頁詳述" + topic + "在細胞內的核心反應步驟與能量轉換機制。",
        "關鍵輔酶與調控因子包含 NAD+、FAD 與異位調節分子（段落 " + (i + 1) + "）。",
      ];
      return {
        pageNum: i + 1,
        text: lns.join("\n"),
        lines: lns,
        hasVisual: i === 1 || i === 4,
        isScanned: i === 5,
      };
    });
    const exact3 = api.splitPagesIntoExactChapters(samplePages, 3);
    assert.strictEqual(exact3.length, 3, "指定 3 章應精準輸出 3 章");
    assert(exact3[0].rawText.includes("=== [PAGE 1] ==="), "指定章數切分須保留頁碼標記");
    const allVisual = exact3.reduce((acc, c) => acc.concat(c.visualPages || []), []);
    const allScanned = exact3.reduce((acc, c) => acc.concat(c.scannedPages || []), []);
    assert.deepStrictEqual(allVisual, [2, 5], "指定章數切分須保留圖表頁碼陣列");
    assert.deepStrictEqual(allScanned, [6], "指定章數切分須保留掃描頁碼陣列");
    assert.strictEqual(api.splitPagesIntoExactChapters(samplePages, 0).length, 1, "輸入 0 應自動夾回 1 章");
    assert.strictEqual(api.splitPagesIntoExactChapters(samplePages, 99).length, 6, "超過總頁數應自動夾回總頁數");

    api.state.folders = [{ id: "f_bio", name: "生化", icon: "🧬" }];
    api.state.books = [{ id: "b1", title: "酵素學", folderId: "", updatedAt: 1, chapters: [] }];
    assert.strictEqual(api.moveBookToFolder("b1", "f_bio"), true, "移入自訂資料夾應成功");
    assert.strictEqual(api.state.books[0].folderId, "f_bio", "書本 folderId 應更新為目標資料夾");
    assert(api.state.books[0].updatedAt > 1, "移動資料夾須更新 updatedAt");
    assert.strictEqual(api.moveBookToFolder("b1", "uncategorized"), true, "移回未分類應成功");
    assert.strictEqual(api.state.books[0].folderId, "", "移回未分類應正規化為空字串");

    const allFrontendSrc = h.getAllFrontendSource();
    assert(allFrontendSrc.includes('data-name-id="dlg-rn-name"'), "重命名資料夾對話框須具備 AI 選 Emoji 按鈕");
    assert(allFrontendSrc.includes('"ai-folder-emoji"') && allFrontendSrc.includes('"ai-book-title"') && allFrontendSrc.includes('"ai-ch-title"'), "三支 AI 命名須納入 runWithBusyButton");
    assert(allFrontendSrc.includes('closeModal("chapter-adjust-modal")'), "重切分確認送出後須自動關閉彈窗");
    assert(allFrontendSrc.includes("bindLibraryDragToFolder"), "書櫃須具備長按拖曳進資料夾引擎");
  });

  await runTest("E21. v156 批次5通則：非連續章節共用索引、佇列實移數、跳號換章/進度條與跨裝置章節清空防呆", async () => {
    const env = createEnv();
    const { api, sandbox, getEl } = env;
    sandbox.localStorage.setItem("xstudy_mute_toasts", "0");

    // 1) 共用章節工具：非連續章節與空字串/越界不得退回 chapters[0] 誤配
    const gapBook = {
      id: "b_gap",
      title: "跳號測試教材",
      folderId: "f1",
      updatedAt: 2000,
      chapters: [
        { index: 2, title: "第三單元微積分", status: "ready", postCount: 3 },
        { index: 5, title: "第六單元線性代數", status: "pending", postCount: 0 }
      ]
    };
    assert.strictEqual(api.findChapterByIdx(gapBook, 2).title, "第三單元微積分");
    assert.strictEqual(api.findChapterByIdx(gapBook, 5).title, "第六單元線性代數");
    assert.strictEqual(api.findChapterByIdx(gapBook, 0), null, "查不存在的 0 不得誤配回 chapters[0]");
    assert.strictEqual(api.findChapterByIdx(gapBook, ""), null, "空字串不得轉 0 誤配");
    assert.strictEqual(api.findChapterByIdx(gapBook, null), null);
    assert.strictEqual(api.findChapterByIdx(gapBook, -1), null);
    assert.strictEqual(api.getChapterIdx({ index: "", idx: "7" }, 1), 7, "index 為空字串時應退回有效 idx");
    assert.strictEqual(api.getChapterIdx({ index: "", idx: "" }, 4), 4, "index 與 idx 皆空字串時應退回 fallbackIdx");

    const nextFrom2 = api.getNextChapterInfo(gapBook, 2, false);
    assert(nextFrom2 && nextFrom2.chIdx === 5 && nextFrom2.pos === 1, "index 2 的下一章應為 index 5");
    assert.strictEqual(api.getNextChapterInfo(gapBook, 5, false), null, "非循環模式下末章後應回 null");
    const wrapFrom5 = api.getNextChapterInfo(gapBook, 5, true);
    assert(wrapFrom5 && wrapFrom5.chIdx === 2 && wrapFrom5.pos === 0, "循環模式下末章後應折返 index 2");

    // 2) 中斷復原卡、頂部進度條、輪末分隔卡與下一章按鈕在跳號教材正確運作
    api.state.books = [gapBook];
    api.state.currentBookId = "b_gap";
    api.state.selectedChapterIdx = 2;
    api.state.customApiKey = "";

    api.renderGenRecoveryCard("b_gap", 5, { label: "測試逾時", nextStep: "請重試" });
    assert(getEl("scroll-sentinel").innerHTML.includes("第六單元線性代數"), "中斷復原卡須透過 findChapterByIdx 顯示跳號章節真實標題");

    api.syncHeaderChapterUI(2);
    assert.strictEqual(getEl("header-progress-fill").style.width, "50%", "跳號第 1/2 章頂部進度條應為 50% 而非 150%");
    api.syncHeaderChapterUI(5);
    assert.strictEqual(getEl("header-progress-fill").style.width, "100%", "跳號第 2/2 章頂部進度條應為 100% 而非 300%");

    api.state.selectedChapterIdx = 2;
    const divHtml2 = api.buildRoundDividerHTML(1, gapBook);
    assert(divHtml2.includes('data-action="next-chapter"'), "停在跳號章節 index 2 時應顯示下一章按鈕");
    api.state.selectedChapterIdx = 5;
    const divHtml5 = api.buildRoundDividerHTML(1, gapBook);
    assert(!divHtml5.includes('data-action="next-chapter"'), "停在末章 index 5 時不應顯示下一章按鈕");

    api.state.selectedChapterIdx = 2;
    await api.handleAction("next-chapter", { dataset: {} });
    assert.strictEqual(api.state.selectedChapterIdx, 5, "點下一章應從跳號 index 2 精準切至 index 5");

    // 3) queue-remove-item：現行真實入口，合法 qidx 精準移除 1 項，越界/空值不誤刪不拋錯
    api.genQueue = [
      { bookId: "b_gap", chapterIdx: 2 },
      { bookId: "b_gap", chapterIdx: 5 }
    ];
    await api.handleAction("queue-remove-item", { dataset: { qidx: "0" } });
    assert.strictEqual(api.genQueue.length, 1, "僅應移除 qidx=0 的 1 項");
    assert.strictEqual(api.genQueue[0].chapterIdx, 5, "剩餘項目應為跳號章節 index 5");

    await api.handleAction("queue-remove-item", { dataset: { qidx: "99" } });
    await api.handleAction("queue-remove-item", { dataset: { qidx: "" } });
    assert.strictEqual(api.genQueue.length, 1, "越界或空 qidx 不應誤刪佇列項目");
    assert.strictEqual(api.genQueue[0].chapterIdx, 5, "越界移除後仍應保留 index 5");

    // 4) 跨裝置同步防呆：雲端章節被異常清空為 []（即使 updatedAt 較新）仍必觸發防倒退熔斷
    api.DriveSync.localBaseRev = 5;
    const wipedReasons = api.detectSyncRegression({
      syncRev: 6,
      books: [{ id: "b_gap", title: "跳號測試教材", folderId: "f1", updatedAt: 9999, chapters: [] }]
    });
    assert(wipedReasons.some((r) => r.includes("章節清單將被清空")), "雲端章節異常清空為 [] 時必須攔截，實際：" + JSON.stringify(wipedReasons));

    const mismatchReasons = api.detectSyncRegression({
      syncRev: 4,
      books: [{ id: "b_gap", title: "跳號測試教材", folderId: "f1", updatedAt: 1000, chapters: [{ index: 0 }] }]
    });
    assert(mismatchReasons.some((r) => r.includes("章節數與本機較新版本不符")), "本機較新且章節數不符時必須攔截");

    // 5) 靜態通則：核心函式不得回退為裸 book.chapters[chIdx] 或危險後備
    const sliceFn = (sig) => {
      const s = appSrc.indexOf(sig);
      assert(s >= 0, "找不到函式：" + sig);
      const next = appSrc.slice(s + sig.length).match(/\n  (?:async )?function /);
      return appSrc.slice(s, next ? s + sig.length + next.index : appSrc.length);
    };
    assert(!sliceFn("function findChapterByIdx(").includes("book.chapters[target]"), "findChapterByIdx 不得保留危險下標後備");
    assert(sliceFn("function recordGenErrorLog(").includes("findChapterByIdx("), "recordGenErrorLog 須走 findChapterByIdx");
    assert(sliceFn("function abortActiveGenTask(").includes("findChapterByIdx("), "abortActiveGenTask 須走 findChapterByIdx");
    assert(sliceFn("function renderGenRecoveryCard(").includes("findChapterByIdx("), "renderGenRecoveryCard 須走 findChapterByIdx");
    assert(sliceFn("function buildRoundDividerHTML(").includes("getNextChapterInfo("), "buildRoundDividerHTML 須走 getNextChapterInfo");
    assert(sliceFn("async function prefetchNextChapterIfNeeded(").includes("getNextChapterInfo("), "prefetchNextChapterIfNeeded 須走 getNextChapterInfo");
    assert(sliceFn("function syncHeaderChapterUI(").includes("findChapterPosByIdx("), "syncHeaderChapterUI 須走 findChapterPosByIdx");
  });

  await runTest("E22. v156 批次7通則：進度彈窗跳號、跨書data-book-id、無hash防誤蓋、覆蓋舊書停任務清殘留與暫存列表線性化", async () => {
    const env = createEnv();
    const { api, sandbox, getEl, deletedChapters, setConfirmResult, getConfirmCalls } = env;
    sandbox.localStorage.setItem("xstudy_mute_toasts", "0");

    // 1) openProgressModal + jump-progress-chapter + open-ch + gen-ch 跨書與跳號防呆
    const gapBook = {
      id: "b_gap",
      title: "跳號進度教材",
      folderId: "",
      chapters: [
        { index: 2, title: "單元甲", status: "ready", postCount: 1 },
        { index: 5, title: "單元乙", status: "pending", postCount: 0 }
      ]
    };
    const otherBook = {
      id: "b_other",
      title: "他書教材",
      folderId: "",
      chapters: [
        { index: 2, title: "他書單元甲", status: "pending", postCount: 0 }
      ]
    };
    api.state.books = [gapBook, otherBook];
    api.state.currentBookId = "b_gap";
    api.state.selectedChapterIdx = 5;
    api.openProgressModal();
    const pmHtml = getEl("progress-modal-body").innerHTML;
    assert(pmHtml.includes("第 2 / 2 章"), "跳號末章進度文字應為第 2 / 2 章而非第 6 / 2 章");
    assert(pmHtml.includes("width:100%"), "跳號末章進度條寬度應封頂為 100% 而非 300%");
    assert(pmHtml.includes('data-book-id="b_gap" data-ch="2"'), "進度彈窗項目須帶真實 data-book-id 與非連續 data-ch");
    assert(pmHtml.includes('active-progress" data-action="jump-progress-chapter" data-book-id="b_gap" data-ch="5"'), "目前跳號章節須正確標記 active-progress");

    await api.handleAction("jump-progress-chapter", { dataset: { bookId: "b_gap", ch: "2" } });
    assert.strictEqual(api.state.selectedChapterIdx, 2, "jump-progress-chapter 須成功切到跳號章節 2");
    const rsAfterJump = api.loadReadingState();
    assert.strictEqual(rsAfterJump.activeBookId, "b_gap");
    assert.strictEqual(rsAfterJump.activeChapterIdx, 2, "jump-progress-chapter 須同步更新閱讀進度錨點");

    await api.handleAction("jump-progress-chapter", { dataset: { bookId: "b_other", ch: "2" } });
    assert.strictEqual(api.state.currentBookId, "b_other", "帶 data-book-id 跳轉須切至目標書");

    await api.handleAction("open-ch", { dataset: { bookId: "b_missing", ch: "2" } });
    assert.strictEqual(api.state.currentBookId, "b_other", "open-ch 查無指定書時不得靜默切書");

    await api.handleAction("open-ch", { dataset: { bookId: "b_gap", ch: "99" } });
    assert.strictEqual(api.state.currentBookId, "b_gap");
    assert.strictEqual(api.state.selectedChapterIdx, 2, "open-ch 遇失效章節號應安全退回首章真實 index 2");

    api.genQueue = [];
    await api.handleAction("gen-ch", { dataset: { bookId: "b_missing", ch: "2" } });
    assert.strictEqual(api.genQueue.length, 0, "gen-ch 查無指定書時不得誤排隊到目前書");

    // 2) 精簡上傳預覽已移除 .ch-preview-item／merge-staged-ch，且手動指定章數重切（含越界保護與清除殘留 idx）正常
    api.stagedUploads = [{
      fileName: "重切測試.pdf",
      contentHash: "",
      imageMode: "none",
      pageImages: {},
      pages: [
        { pageNum: 1, text: "第一頁內容" },
        { pageNum: 2, text: "第二頁內容" },
        { pageNum: 3, text: "第三頁內容" },
      ],
      chapters: [
        { index: 0, idx: 99, title: "A", startPage: 1, endPage: 1, rawText: "aaa" },
        { index: 2, idx: 88, title: "B", startPage: 2, endPage: 2, rawText: "bbb" },
        { index: 5, idx: 77, title: "C", startPage: 3, endPage: 3, rawText: "ccc" },
      ],
      _expanded: true,
    }];
    api.renderStagedUploads();
    const resplitStagedHtml = getEl("upload-staged-area").innerHTML;
    assert(!resplitStagedHtml.includes("ch-preview-item"), "上傳預覽不應再渲染 .ch-preview-item");
    assert(!resplitStagedHtml.includes("merge-staged-ch"), "上傳預覽不應再渲染 merge-staged-ch");
    assert.strictEqual(typeof api.splitPagesIntoExactChapters, "function", "須匯出 splitPagesIntoExactChapters");
    const exactChs = api.splitPagesIntoExactChapters(api.stagedUploads[0].pages, 2);
    assert.strictEqual(exactChs.length, 2, "指定 2 章重切後應為 2 章");
    exactChs.forEach((chItem) => {
      assert.strictEqual(chItem.idx, undefined, "重切章節不應殘留舊 idx");
      assert(chItem.startPage >= 1 && chItem.endPage >= chItem.startPage, "重切章節須有有效起訖頁碼");
    });

    // 3) 無 contentHash 不得誤判重複覆蓋；renderStagedUploads 須去除裝飾 Emoji
    const noHashBook = {
      id: "b_nohash",
      title: "無Hash舊教材",
      contentHash: "",
      folderId: "",
      chapters: [{ index: 0, title: "舊章", status: "ready", postCount: 1 }]
    };
    api.state.books = [noHashBook];
    api.stagedUploads = [{
      fileName: "無Hash新教材.pdf",
      contentHash: "",
      imageMode: "none",
      pageImages: undefined,
      chapters: [{ index: 0, title: "新章", startPage: 1, endPage: 1, rawText: "hello" }]
    }];
    api.renderStagedUploads();
    const stagedHtmlNoHash = getEl("upload-staged-area").innerHTML;
    assert(!stagedHtmlNoHash.includes("書庫已存在相同內容的教材"), "空 contentHash 不得顯示重複教材警告");
    assert(!stagedHtmlNoHash.includes("🖼️"), "renderStagedUploads UI 文案不得殘留裝飾性 Emoji");

    let releaseBgGen = null;
    api.setMockGenerate(() => new Promise((resolve) => { releaseBgGen = resolve; }));
    setConfirmResult(true);
    const confirmsBeforeNoHash = getConfirmCalls();
    await api.commitStagedUploads();
    assert.strictEqual(getConfirmCalls(), confirmsBeforeNoHash, "雙方無 contentHash 時 commitStagedUploads 不得彈出覆蓋確認窗");
    assert.strictEqual(api.state.books.length, 2, "無 contentHash 匯入應另存新教材而非抹掉既有教材");
    assert(api.state.books.some((b) => b.id === "b_nohash"), "既有無 hash 教材須完整保留");
    api.activeGenTask = null;
    api.genQueue = [];
    if (releaseBgGen) releaseBgGen({ skipped: true, reason: "SKIPPED" });

    // 4) 同 contentHash 覆蓋舊書：必先停任務、清舊章節快取/IDB/統計/閱讀錨點（嚴格 __ 與 :: 前綴防誤傷相似書）
    const oldDupBook = {
      id: "book_dup",
      title: "舊版重複書",
      contentHash: "hash_same_7b",
      folderId: "",
      chapters: [
        { index: 0, title: "舊0", status: "ready", postCount: 1 },
        { index: 1, title: "舊1", status: "ready", postCount: 1 },
        { index: 2, title: "舊2", status: "ready", postCount: 1 }
      ]
    };
    const siblingBook = {
      id: "book_dup_2",
      title: "相似前綴書",
      contentHash: "hash_other_7b",
      folderId: "",
      chapters: [{ index: 0, title: "鄰0", status: "ready", postCount: 1 }]
    };
    api.state.books = [oldDupBook, siblingBook];
    api.state.currentBookId = "book_dup";
    api.state.selectedChapterIdx = 2;
    api.chapterCache["book_dup__2"] = { rawText: "old2", posts: [{ id: "p_old2" }] };
    api.chapterCache["book_dup__99"] = { rawText: "ghost99", posts: [] };
    api.chapterCache["book_dup_2__0"] = { rawText: "sib0", posts: [{ id: "p_sib" }] };
    await api.PersistentDB.setChapter("book_dup__2", { rawText: "old2", posts: [] });
    await api.PersistentDB.setChapter("book_dup__99", { rawText: "ghost99", posts: [] });
    await api.PersistentDB.setChapter("book_dup_2__0", { rawText: "sib0", posts: [] });
    api.state.chapterStats = {
      "book_dup__2": { rounds: 3, answered: 5, correct: 4 },
      "book_dup_2__0": { rounds: 2, answered: 1, correct: 1 }
    };
    api.saveReadingState({
      updatedAt: 500,
      activeBookId: "book_dup",
      activeChapterIdx: 2,
      chapters: {
        "book_dup::2": { postId: "p_old2", chIdx: 2 },
        "book_dup_2::0": { postId: "p_sib", chIdx: 0 }
      }
    });
    api.genFailedTasks = [
      { bookId: "book_dup", chapterIdx: 1 },
      { bookId: "book_dup_2", chapterIdx: 0 }
    ];
    let aborted = false;
    api.activeGenTask = { bookId: "book_dup", chapterIdx: 0 };
    api.activeGenAbortCtrl = { abort() { aborted = true; } };
    api.genQueue = [
      { bookId: "book_dup", chapterIdx: 1 },
      { bookId: "book_dup_2", chapterIdx: 0 }
    ];
    deletedChapters.length = 0;

    api.stagedUploads = [{
      fileName: "新版覆蓋書.pdf",
      contentHash: "hash_same_7b",
      imageMode: "none",
      pageImages: null,
      chapters: [{ index: 0, title: "新0", startPage: 1, endPage: 2, rawText: "new text" }]
    }];
    api.renderStagedUploads();
    assert(getEl("upload-staged-area").innerHTML.includes("書庫已存在相同內容的教材"), "相同非空 contentHash 須顯示重複教材警告");

    setConfirmResult(true);
    await api.commitStagedUploads();
    assert.strictEqual(aborted, true, "覆蓋舊書前必須中止該書進行中的生成任務");
    assert.strictEqual(api.chapterCache["book_dup__2"], undefined, "覆蓋後須清除舊書多餘章節快取");
    assert.strictEqual(api.chapterCache["book_dup__99"], undefined, "覆蓋後須清除舊書殘留幽靈快取鍵");
    assert(api.chapterCache["book_dup_2__0"] !== undefined, "覆蓋 book_dup 不得誤傷相似前綴 book_dup_2 快取");
    assert(deletedChapters.includes("book_dup__2") && deletedChapters.includes("book_dup__99"), "覆蓋後須同步刪除 IndexedDB 舊章節");
    assert(!deletedChapters.includes("book_dup_2__0"), "覆蓋 book_dup 不得誤刪 IndexedDB 中 book_dup_2 章節");
    assert.strictEqual(api.state.chapterStats["book_dup__2"], undefined, "覆蓋後須清除舊書章節統計");
    assert(api.state.chapterStats["book_dup_2__0"] !== undefined, "覆蓋後不得誤傷相似前綴書統計");
    const rsAfterOverwrite = api.loadReadingState();
    assert.strictEqual(rsAfterOverwrite.chapters["book_dup::2"], undefined, "覆蓋後須清除舊書閱讀進度錨點");
    assert(rsAfterOverwrite.chapters["book_dup_2::0"] !== undefined, "覆蓋後不得誤傷相似前綴書閱讀錨點");
    assert(api.genFailedTasks.length === 1 && api.genFailedTasks[0].bookId === "book_dup_2", "覆蓋後須清掉舊書失敗清單但保留他書");
    assert.strictEqual(api.state.selectedChapterIdx, 0, "覆蓋後若原閱讀章節號失效應回退至新書首章 index 0");

    api.activeGenTask = null;
    api.genQueue = [];
    if (releaseBgGen) releaseBgGen({ skipped: true, reason: "SKIPPED" });

    // 5) 靜態通則：renderStagedUploads 線性 Map、章節列補齊 data-book-id、各動作收斂共用查找工具
    const sliceFn = (sig) => {
      const s = appSrc.indexOf(sig);
      assert(s >= 0, "找不到函式：" + sig);
      const next = appSrc.slice(s + sig.length).match(/\n  (?:async )?function /);
      return appSrc.slice(s, next ? s + sig.length + next.index : appSrc.length);
    };
    const usSrc = fs.readFileSync(path.join(ROOT, "js/upload_staged.js"), "utf8");
    const rsuStart = usSrc.indexOf("function renderStagedUploads(");
    const rsuNext = usSrc.slice(rsuStart + 30).match(/\n  (?:async )?function /);
    const rsuBody = usSrc.slice(rsuStart, rsuNext ? rsuStart + 30 + rsuNext.index : usSrc.length);
    assert(rsuBody.includes("new Map()") && !rsuBody.includes("state.books.find("), "renderStagedUploads 須使用 Map 線性比對 contentHash");
    assert(!rsuBody.includes("🖼️"), "renderStagedUploads 不得含裝飾性 Emoji");
    const allFrontendSrc = h.getAllFrontendSource();
    assert(allFrontendSrc.includes('data-action="gen-ch" data-book-id="'), "章節列 gen-ch 按鈕須帶 data-book-id");
    assert(allFrontendSrc.includes('data-action="open-ch" data-book-id="'), "章節列 open-ch 按鈕須帶 data-book-id");

    const sliceAction = (name) => {
      const marker = '"' + name + '": ';
      const s = appSrc.indexOf(marker);
      assert(s >= 0, "找不到 action：" + name);
      const next = appSrc.slice(s + marker.length).match(/\n\s{4}"[a-z0-9-]+": /);
      return appSrc.slice(s, next ? s + marker.length + next.index : s + 1200);
    };
    assert(sliceAction("jump-progress-chapter").includes("findChapterPosByIdx("), "jump-progress-chapter 須走 findChapterPosByIdx");
    assert(sliceAction("gen-ch").includes("findChapterByIdx("), "gen-ch 須走 findChapterByIdx");
    assert(sliceAction("reset-ch-rounds").includes("findChapterByIdx("), "reset-ch-rounds 須走 findChapterByIdx");
    assert(sliceAction("ai-ch-title").includes("findChapterByIdx("), "ai-ch-title 須走 findChapterByIdx");
    assert(sliceAction("confirm-rename-ch").includes("findChapterByIdx("), "confirm-rename-ch 須走 findChapterByIdx");
  });

  await runTest("E23. 10fe37b 防線：跳號開機還原、快速章節列與 renderStagedUploads 重入／清殘留保護", async () => {
    // 1) buildQuickChapterBarHTML 跳號教材：option value / selected / chapterStats key / next-chapter disabled
    {
      const { api, cleanupTimers } = createEnv();
      try {
        const gapBook = {
          id: "book_gap_e23",
          title: "跳號導覽書",
          chapters: [
            { index: 2, title: "跳號第二章", startPage: 1, endPage: 2 },
            { index: 5, title: "跳號第五章", startPage: 3, endPage: 4 }
          ]
        };
        api.state.books = [gapBook];
        api.state.currentBookId = gapBook.id;
        api.state.chapterStats = {
          "book_gap_e23__5": { rounds: 3 }
        };

        // 1A) 停在首章 index: 2 -> value="2" selected、第五章顯示已滑3輪、next-chapter 可點
        api.state.selectedChapterIdx = 2;
        const htmlAt2 = api.buildQuickChapterBarHTML(gapBook);
        assert(htmlAt2.includes('<option value="2" selected>'), "停在跳號章 2 時 option value 須為 2 且 selected");
        assert(htmlAt2.includes('<option value="5">2. 跳號第五章 (已滑3輪)</option>'), "章節統計須以真實 cIdx=5 查 chapterStats");
        assert(!htmlAt2.includes('<option value="0"') && !htmlAt2.includes('<option value="1"'), "跳號書快速導覽列不得混用陣列位置 0/1");
        assert(!htmlAt2.includes('data-action="next-chapter" disabled'), "跳號首章(index 2) 仍有下一章(index 5)，不可 disabled");

        // 1B) 停在末章 index: 5 -> value="5" selected、next-chapter 必須 disabled
        api.state.selectedChapterIdx = 5;
        const htmlAt5 = api.buildQuickChapterBarHTML(gapBook);
        assert(htmlAt5.includes('<option value="5" selected>'), "停在跳號末章 5 時 option value 須為 5 且 selected");
        assert(htmlAt5.includes('data-action="next-chapter" disabled'), "跳號末章(index 5) 無下一章，必須 disabled");

        // 1C) 停在全部章節 -1 -> option value="-1" selected、next-chapter 不可 disabled
        api.state.selectedChapterIdx = -1;
        const htmlAtAll = api.buildQuickChapterBarHTML(gapBook);
        assert(htmlAtAll.includes('<option value="-1" selected>'), "全部章節模式須選中 -1");
        assert(!htmlAtAll.includes('data-action="next-chapter" disabled'), "全部章節模式且有章節時 next-chapter 不可 disabled");
      } finally {
        cleanupTimers();
      }
    }

    // 2) renderStagedUploads 重入防護、安全 blur()、迴圈上限與 commitStagedUploads 清空殘留 DOM
    {
      const { api, getEl, sandbox, cleanupTimers } = createEnv();
      try {
        const area = getEl("upload-staged-area");
        const btns = getEl("upload-action-btns");
        let innerWrites = 0;
        let _areaHtml = "";
        Object.defineProperty(area, "innerHTML", {
          configurable: true,
          get() { return _areaHtml; },
          set(v) { innerWrites++; _areaHtml = String(v); }
        });

        api.stagedUploads = [{
          fileName: "重入測試A",
          contentHash: "hash_e23_a",
          imageMode: "none",
          pageImages: {},
          pages: [{ pageNum: 1, text: "page 1" }],
          chapters: [{ index: 0, title: "Ch1", startPage: 1, endPage: 1, rawText: "page 1" }]
        }];

        // 2A) 模擬 blur() 同步修改資料並重入呼叫 renderStagedUploads()
        let blurCalls = 0;
        let writesDuringReentry = -1;
        const fakeInput = {
          blur() {
            blurCalls++;
            sandbox.document.activeElement = null;
            api.stagedUploads[0].fileName = "重入更新B";
            api.renderStagedUploads();
            writesDuringReentry = innerWrites;
          }
        };
        sandbox.document.activeElement = fakeInput;
        area.contains = (el) => el === fakeInput;

        api.renderStagedUploads();
        assert.strictEqual(blurCalls, 1, "area 包含焦點元素時須先執行安全 blur()");
        assert.strictEqual(writesDuringReentry, 0, "重入呼叫 renderStagedUploads 須排隊不可在 blur 當下搶寫 innerHTML");
        assert(area.innerHTML.includes("重入更新B"), "排隊補繪後最終 DOM 須呈現更新後的檔名");
        assert(!area.classList.contains("hidden") && !btns.classList.contains("hidden"), "有暫存檔時暫存區與按鈕列須顯示");

        // 2B) 惡意不失焦持續重入：須受 _rsuLoop < 4 上限安全中止且 finally 釋放鎖
        let stormCalls = 0;
        const stormInput = {
          blur() {
            stormCalls++;
            api.renderStagedUploads();
          }
        };
        sandbox.document.activeElement = stormInput;
        area.contains = (el) => el === stormInput;
        api.renderStagedUploads();
        assert(stormCalls > 1 && stormCalls <= 5, "持續重入須由迴圈上限安全終止，實際: " + stormCalls);

        // 驗證鎖已於 finally 釋放：清空 activeElement 後再次呼叫可正常更新
        sandbox.document.activeElement = null;
        api.stagedUploads[0].fileName = "解鎖驗證C";
        api.renderStagedUploads();
        assert(area.innerHTML.includes("解鎖驗證C"), "迴圈中止後 finally 須釋放重入鎖，後續渲染正常");

        // 2C) 空暫存清單須清空 area.innerHTML 並加上 hidden
        api.stagedUploads = [];
        api.renderStagedUploads();
        assert.strictEqual(area.innerHTML, "", "stagedUploads 為空時須清空 upload-staged-area innerHTML");
        assert(area.classList.contains("hidden") && btns.classList.contains("hidden"), "stagedUploads 為空時須隱藏暫存區與按鈕列");

        // 2D) commitStagedUploads 完成後須同步呼叫 renderStagedUploads() 清除殘留 DOM
        api.setMockGenerate(() => new Promise(() => {}));
        api.stagedUploads = [{
          fileName: "送出清空驗證",
          contentHash: "hash_e23_commit",
          imageMode: "none",
          pageImages: {},
          pages: [{ pageNum: 1, text: "commit text" }],
          chapters: [{ index: 0, title: "新章", startPage: 1, endPage: 1, rawText: "commit text" }]
        }];
        api.renderStagedUploads();
        assert(area.innerHTML.includes("送出清空驗證"), "送出前暫存卡片須存在");
        await api.commitStagedUploads();
        assert.strictEqual(api.stagedUploads.length, 0, "commitStagedUploads 完成後 stagedUploads 須清空");
        assert.strictEqual(area.innerHTML, "", "commitStagedUploads 完成後不得殘留舊卡片 DOM");
        assert(area.classList.contains("hidden"), "commitStagedUploads 完成後暫存區須隱藏");
        api.activeGenTask = null;
        api.genQueue = [];
      } finally {
        cleanupTimers();
      }
    }

    // 3) 開機還原（動態觸發 DOMContentLoaded）：驗證跳號 profile_v3、readingState 與失效號回退
    const makeBootGapBook = () => ({
      id: "book_gap_boot",
      title: "開機跳號教材",
      chapters: [
        { index: 2, title: "Ch2", startPage: 1, endPage: 2 },
        { index: 5, title: "Ch5", startPage: 3, endPage: 4 }
      ]
    });

    // 3A) profile_v3 帶合法跳號 selectedChapterIdx: 5（無 readingState）
    {
      const { api, idbMap, triggerWindowEvent, cleanupTimers } = createEnv();
      try {
        idbMap.set("profile_v3", {
          currentBookId: "book_gap_boot",
          selectedChapterIdx: 5,
          books: [makeBootGapBook()]
        });
        await triggerWindowEvent("DOMContentLoaded");
        assert.strictEqual(api.state.currentBookId, "book_gap_boot", "3A 開機須還原跳號書 currentBookId");
        assert.strictEqual(api.state.selectedChapterIdx, 5, "3A 開機須還原 profile_v3 的合法跳號 selectedChapterIdx=5");
      } finally {
        cleanupTimers();
      }
    }

    // 3B) readingState 帶合法跳號 activeChapterIdx: 5（突破舊版 < chapters.length 誤殺）
    {
      const { api, idbMap, triggerWindowEvent, cleanupTimers } = createEnv();
      try {
        idbMap.set("profile_v3", {
          currentBookId: "book_gap_boot",
          selectedChapterIdx: 2,
          books: [makeBootGapBook()]
        });
        api.saveReadingState({
          activeBookId: "book_gap_boot",
          activeChapterIdx: 5,
          chapters: {}
        });
        await triggerWindowEvent("DOMContentLoaded");
        assert.strictEqual(api.state.currentBookId, "book_gap_boot", "3B 開機須選中 readingState 的跳號書");
        assert.strictEqual(api.state.selectedChapterIdx, 5, "3B 開機須還原 readingState 的合法跳號 activeChapterIdx=5");
      } finally {
        cleanupTimers();
      }
    }

    // 3C) profile_v3 與 readingState 皆帶不存在的章節號（99 / 0）-> 須回退至首章真實編號 2
    {
      const { api, idbMap, triggerWindowEvent, cleanupTimers } = createEnv();
      try {
        idbMap.set("profile_v3", {
          currentBookId: "book_gap_boot",
          selectedChapterIdx: 99,
          books: [makeBootGapBook()]
        });
        api.saveReadingState({
          activeBookId: "book_gap_boot",
          activeChapterIdx: 0,
          chapters: {}
        });
        await triggerWindowEvent("DOMContentLoaded");
        assert.strictEqual(api.state.currentBookId, "book_gap_boot", "3C 開機須選中跳號書");
        assert.strictEqual(api.state.selectedChapterIdx, 2, "3C 失效章節號(99/0) 開機須自動回退至首章真實編號 2");
      } finally {
        cleanupTimers();
      }
    }
  });

  await runTest("E40. showToast 靜音反轉契約：預設全顯，僅明確 passive:true 且靜音開啟時抑制", async () => {
    const { sandbox, getEl, cleanupTimers } = createEnv();
    try {
      const uiKit = sandbox.XStudy && sandbox.XStudy.uiKit;
      assert(uiKit && typeof uiKit.showToast === "function", "xs.uiKit.showToast 須已匯出");
      const wrap = getEl("toast-wrap");
      wrap.children = [];
      sandbox.localStorage.setItem("xstudy_mute_toasts", "1");

      // 無 Emoji 的普通警告與操作回饋，預設靜音下仍須顯示
      uiKit.showToast("雲端為較新版本，已鎖定上傳");
      uiKit.showToast("已刪除教材");
      assert.strictEqual(wrap.children.length, 2, "無 Emoji 的警告與操作提示在靜音開啟時仍須顯示，實際=" + wrap.children.length);

      // 明確標記 passive: true 者於靜音開啟時須被抑制
      uiKit.showToast("已從雲端同步最新進度", { passive: true });
      assert.strictEqual(wrap.children.length, 2, "靜音開啟時 passive:true 提示須被抑制");

      // force: true 可強制覆蓋 passive
      uiKit.showToast("強制通知", { passive: true, force: true });
      assert.strictEqual(wrap.children.length, 3, "force:true 即使同時標記 passive 也須顯示");

      // 關閉靜音後，passive: true 提示亦須正常顯示
      sandbox.localStorage.setItem("xstudy_mute_toasts", "0");
      uiKit.showToast("已同步至雲端最新閱讀位置", { passive: true });
      assert.strictEqual(wrap.children.length, 4, "關閉靜音後 passive:true 提示須正常顯示");
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E43. splitImgGuide 向後相容：支援 🖼️ 與無 Emoji 前綴且不誤切一般含「圖表」正文", async () => {
    const { sandbox, cleanupTimers } = createEnv();
    try {
      const pr = sandbox.XStudy && sandbox.XStudy.postRender;
      assert(pr && typeof pr.splitImgGuide === "function", "xs.postRender.splitImgGuide 須已匯出");

      const r1 = pr.splitImgGuide("重點說明\n\n🖼️ 這張原文怎麼看：上方箭頭表示催化。");
      assert.strictEqual(r1.body, "重點說明");
      assert(r1.guide.includes("上方箭頭表示催化"));

      const r2 = pr.splitImgGuide("重點說明\n\n這張原文怎麼看：左上方箭頭代表正回饋。");
      assert.strictEqual(r2.body, "重點說明");
      assert(r2.guide.includes("正回饋"));

      const r3 = pr.splitImgGuide("重點說明\n\n**這張原文怎麼看：**重點在 PFK-1。");
      assert.strictEqual(r3.body, "重點說明");
      assert(r3.guide.includes("PFK-1"));

      const r4 = pr.splitImgGuide("重點說明\n\n圖表導讀：橫軸為時間，縱軸為濃度。");
      assert.strictEqual(r4.body, "重點說明");
      assert(r4.guide.includes("橫軸為時間"));

      const rNoCut = pr.splitImgGuide("這段討論圖表的重要性。\n\n圖表在科學研究中非常常見。");
      assert.strictEqual(rNoCut.guide, "", "一般含「圖表」二字的正文段落絕不可誤切為圖說");
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E47. LaTeX 根號 SVG 防 <br> 破壞、JSON 斷行轉義還原與跨行行內公式守門", async () => {
    const { sandbox, cleanupTimers } = createEnv();
    const prevKatex = sandbox.katex;
    const calls = [];
    try {
      const pr = sandbox.XStudy && sandbox.XStudy.postRender;
      assert(pr && typeof pr.renderHighlightText === "function", "xs.postRender.renderHighlightText 須已匯出");
      sandbox.katex = {
        renderToString(expr, opts) {
          calls.push({ expr, displayMode: !!(opts && opts.displayMode) });
          if (expr.includes("\\sqrt")) {
            return '<span class="katex"><svg><path d="M95,702\nc-2.7,0,-7.17,-2.7,-13.5,-8"/></svg></span>';
          }
          return '<span class="katex-mock" data-rendered="1">[MATH]</span>';
        }
      };

      // 測試 1：根號 SVG 保護 + 外部換行仍轉為 <br>
      calls.length = 0;
      const t1 = pr.renderHighlightText("前段文字\n$$p = \\sqrt{2mK}$$\n後段文字");
      const pathMatch = t1.match(/<path d="([^"]*)"/);
      assert(pathMatch, "測試 1 須包含 <path d=...>");
      assert(!pathMatch[1].includes("<br>"), "測試 1 <path d=...> 絕不可含 <br>，實際=" + pathMatch[1]);
      assert(t1.includes("前段文字<br>") && t1.includes("<br>後段文字"), "測試 1 外部正常換行仍須轉為 <br>");

      // 測試 2：截圖真實髒公式還原 + 負向保護
      calls.length = 0;
      const t2a = pr.renderHighlightText("只要 $U_b\ne 0$，則 $k\ne k_b, R$ 就絕對不可能為零！");
      assert(!t2a.includes("$"), "測試 2a 不應殘留裸 $，實際=" + t2a);
      assert(calls.some((c) => c.expr.includes("\\ne")), "測試 2a 須還原 \\ne，實際=" + JSON.stringify(calls));

      calls.length = 0;
      const t2b = pr.renderHighlightText("$A \neq B$、$x \notin S$、$\nabla f$、$\nu = 5$、$\neg P$");
      assert(!t2b.includes("$"), "測試 2b 不應殘留裸 $，實際=" + t2b);
      const exprs2b = calls.map((c) => c.expr);
      assert(exprs2b.some((e) => e.includes("\\neq") && !e.includes("\\neeq")), "須精準還原 \\neq（禁 \\neeq）: " + JSON.stringify(exprs2b));
      assert(exprs2b.some((e) => e.includes("\\notin") && !e.includes(" \\otin")), "須精準還原 \\notin: " + JSON.stringify(exprs2b));
      assert(exprs2b.some((e) => e.includes("\\nabla")), "須精準還原 \\nabla: " + JSON.stringify(exprs2b));
      assert(exprs2b.some((e) => e.includes("\\nu")), "須精準還原 \\nu: " + JSON.stringify(exprs2b));
      assert(exprs2b.some((e) => e.includes("\\neg")), "須精準還原 \\neg: " + JSON.stringify(exprs2b));

      calls.length = 0;
      const t2Neg = pr.renderHighlightText("第一行\nI think\nE is energy\nU is potential");
      assert(!/\\n[ieu]/i.test(t2Neg), "負向保護：一般英文換行開頭 I/E/U 絕不可被誤改成 \\ni/\\ne/\\nu，實際=" + t2Neg);

      // 測試 3：跨行行內公式 + 美金負向保護
      calls.length = 0;
      const t3a = pr.renderHighlightText("看到機率密度是水平直線 $|\n\\psi(x)|^2 = A^2$，很多同學");
      assert(!t3a.includes("$") && !t3a.includes("\\psi"), "測試 3a 跨行行內公式須成功送入 KaTeX 不殘留裸 $ 或 \\psi，實際=" + t3a);
      assert(calls.length === 1 && calls[0].expr.includes("\\psi(x)"), "測試 3a 須正確解析跨行公式: " + JSON.stringify(calls));

      calls.length = 0;
      const t3Neg = pr.renderHighlightText("價格 $10\n明天變 $20");
      assert.strictEqual(calls.length, 0, "負向保護：價格 $10\\n明天變 $20 絕不可誤合併成公式，實際=" + JSON.stringify(calls));

      // 測試 4：同類 JSON 跳脫字元橫向補齊
      calls.length = 0;
      pr.renderHighlightText("$\x09an x + \x09ilde{a}$、$\x0corall x$、$\x08oxed{1}$、$\x08ullet$、$\x0dangle$");
      const exprs4 = calls.map((c) => c.expr).join(" | ");
      for (const expected of ["\\tan", "\\tilde", "\\forall", "\\boxed", "\\bullet", "\\rangle"]) {
        assert(exprs4.includes(expected), "測試 4 須還原 " + expected + "，實際=" + exprs4);
      }
    } finally {
      sandbox.katex = prevKatex;
      cleanupTimers();
    }
  });

  await runTest("E48. 內插欄單一真相來源與自動接續精簡規則、上滑回彈閾值與非連續上一章索引守門", async () => {
    const { api, sandbox, cleanupTimers } = createEnv();
    try {
      // 測試 1：消除假「生成其餘」（有有效貼文但 status 仍為 pending + skipped 章節 0 貼文）
      const book1 = {
        id: "bk_e48_sync",
        title: "同步落差測試書",
        chapters: [
          { index: 0, title: "Ch0", status: "pending", postCount: 1 },
          { index: 2, title: "Ch2", status: "pending", postCount: 1 },
          { index: 5, title: "Ch5", status: "skipped", postCount: 0 }
        ]
      };
      api.chapterCache["bk_e48_sync__0"] = { posts: [{ id: "p0", author: "AI", handle: "@ai", text: "有效貼文內容 0" }] };
      api.chapterCache["bk_e48_sync__2"] = { posts: [{ id: "p2", author: "AI", handle: "@ai", text: "有效貼文內容 2" }] };
      api.chapterCache["bk_e48_sync__5"] = { posts: [] };
      api.state.books = [book1];
      api.state.currentBookId = book1.id;
      api.state.selectedChapterIdx = 0;

      const pending1 = api.collectPendingChaptersForBook(book1);
      assert.deepStrictEqual(Array.from(pending1), [], "測試 1：全章有效或 skipped 時 collectPendingChaptersForBook 須回傳 []，實際=" + JSON.stringify(pending1));
      sandbox.localStorage.setItem("xstudy_auto_next_ch", "0");
      const html1 = api.buildRoundDividerHTML(1, book1);
      assert(!html1.includes("生成其餘"), "測試 1：buildRoundDividerHTML 不得出現假「生成其餘」，實際=" + html1);

      // 測試 2：自動接續精簡規則
      // 2A) autoOn=1 且全章已生成 -> 回傳空字串 ""
      sandbox.localStorage.setItem("xstudy_auto_next_ch", "1");
      const html2a = api.buildRoundDividerHTML(1, book1);
      assert.strictEqual(html2a, "", "測試 2A：autoOn=1 且全章已生成時須回傳空字串，實際=" + html2a);

      // 2B) autoOn=1 且仍有待生成章節 -> 只放 data-action="lib-gen"（「生成其餘」）
      const book2 = {
        id: "bk_e48_pending",
        title: "待生成測試書",
        chapters: [
          { index: 0, title: "Ch0", status: "ready", postCount: 1 },
          { index: 3, title: "Ch3", status: "pending", postCount: 0 }
        ]
      };
      api.chapterCache["bk_e48_pending__0"] = { posts: [{ id: "pa", author: "AI", handle: "@ai", text: "有效貼文 A" }] };
      api.state.books = [book2];
      api.state.currentBookId = book2.id;
      api.state.selectedChapterIdx = 0;
      const html2b = api.buildRoundDividerHTML(1, book2);
      assert(html2b.includes('data-action="lib-gen"') && html2b.includes("生成其餘"), "測試 2B：autoOn=1 有待生成章時須包含 lib-gen「生成其餘」，實際=" + html2b);
      assert(!html2b.includes("輪結束"), "測試 2B：不得包含「輪結束」");
      assert(!html2b.includes('data-action="next-chapter"'), "測試 2B：不得包含 next-chapter");
      assert(!html2b.includes('data-action="switch-tab"'), "測試 2B：不得包含 switch-tab");
      assert(!html2b.includes('data-action="toggle-auto-next-ch"'), "測試 2B：不得包含 toggle-auto-next-ch");

      // 2C) autoOn=0 -> 維持完整內插欄
      sandbox.localStorage.setItem("xstudy_auto_next_ch", "0");
      const html2c = api.buildRoundDividerHTML(1, book2);
      assert(html2c.includes("輪結束") && html2c.includes('data-action="toggle-auto-next-ch"') && html2c.includes('data-action="next-chapter"') && html2c.includes("生成其餘"), "測試 2C：autoOn=0 須維持完整內插欄");

      // 測試 3：上滑回彈靈敏度（accum = -60 立即回彈，accum = -20 不誤觸）
      const bodyCls = sandbox.document.body.classList;
      bodyCls.remove("header-hidden");
      sandbox.window.scrollY = 120;
      api.handleHeaderScroll({});
      sandbox.window.scrollY = 160; // accum = +40 > 18 且 currentY > 80 -> 隱藏
      api.handleHeaderScroll({});
      assert(bodyCls.contains("header-hidden"), "測試 3 前置：下滑後 header 應隱藏");
      sandbox.window.scrollY = 140; // 上滑 20px（accum = -20）-> 不得誤觸回彈
      api.handleHeaderScroll({});
      assert(bodyCls.contains("header-hidden"), "測試 3：微幅上滑 20px 不得誤觸回彈顯示頂部列");
      sandbox.window.scrollY = 100; // 再上滑 40px（累計 accum = -60 < -55）-> 立即回彈
      api.handleHeaderScroll({});
      assert(!bodyCls.contains("header-hidden"), "測試 3：上滑 60px 須立即回彈顯示頂部列");
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E50. 多圖獨立圖說 imageGuides、移除系統 P.X 膠囊與過濾放大核對廢話守門", async () => {
    const { api, sandbox, cleanupTimers } = createEnv();
    try {
      const pr = sandbox.XStudy && sandbox.XStudy.postRender;
      const prompts = sandbox.XStudy && sandbox.XStudy.prompts;
      assert(pr && prompts, "postRender 與 prompts 須已載入");

      // 測試 1：Prompt 契約（含 imageGuides 規範，且明文禁止輸出放大核對廢話）
      const chPrompt = prompts.buildGenPostsPrompt({ title: "測試章", rawText: "原文" });
      const supPrompt = prompts.buildCoverageSupplementPrompt({
        title: "測試章", rawText: "原文", missingDetails: [{ page: "P.1", topic: "T", detail: "D" }]
      });
      assert(chPrompt.includes("imageGuides") && supPrompt.includes("imageGuides"), "buildGenPostsPrompt 與 buildCoverageSupplementPrompt 皆須包含 imageGuides 規範");
      assert(!chPrompt.includes("請點開大圖核對") && !supPrompt.includes("請點開大圖核對") || (chPrompt.includes("嚴禁") && supPrompt.includes("嚴禁")), "Prompt 須禁止輸出點開大圖核對廢話");
      assert(!/老實寫明「[^」]*點開大圖核對|老實註明點開大圖核對/.test(chPrompt + supPrompt), "Prompt 嚴禁再要求 AI 輸出「請點開大圖核對」");

      // 測試 2：sanitizePosts 正規化 imageGuides + cleanImgGuideBoilerplate 濾除廢話句
      assert.strictEqual(typeof pr.cleanImgGuideBoilerplate, "function", "須匯出 cleanImgGuideBoilerplate");
      const cleaned = pr.cleanImgGuideBoilerplate("左上角顯示反應曲線上升。圖中細部箭頭／微小標註請點開大圖核對。右側為抑制劑對照。");
      assert(!cleaned.includes("請點開大圖核對"), "須濾掉「請點開大圖核對」廢話句，實際=" + cleaned);
      assert(cleaned.includes("反應曲線上升") && cleaned.includes("抑制劑對照"), "濾淨後須保留正常圖表解說，實際=" + cleaned);

      const sanitized = pr.sanitizePosts([
        {
          id: "p_ig_1", author: "AI", avatar: "🧬", text: "多圖貼文",
          sourcePage: 10, sourcePages: [10, 11], needsImage: true,
          imageGuides: [
            { page: "10", caption: "圖說甲標題", guide: "圖說甲解析" },
            { page: 11, caption: "圖說乙標題", guide: "圖說乙解析" },
            { page: 0, caption: "無效頁", guide: "應被過濾" }
          ]
        },
        {
          id: "p_ig_old", author: "AI", avatar: "🧬", text: "舊貼文無 imageGuides",
          sourcePage: 12, needsImage: true, imageCaption: "舊標題"
        }
      ]);
      assert(Array.isArray(sanitized[0].imageGuides) && sanitized[0].imageGuides.length === 2, "sanitizePosts 須保留有效 imageGuides 並過濾無效頁碼");
      assert.strictEqual(sanitized[0].imageGuides[0].page, 10, "page 須轉為數字");
      assert.strictEqual(sanitized[0].imageGuides[0].caption, "圖說甲標題", "caption 須保留");
      assert.strictEqual(sanitized[1].imageCaption, "舊標題", "舊貼文不得被破壞");

      // 測試 3：createTweetHTML 不得包含 .media-page-badge
      const bid = "bk_e50_img";
      api.state.books = [{ id: bid, title: "E50書", chapters: [{ index: 0, title: "Ch0", status: "ready", postCount: 2 }] }];
      api.state.currentBookId = bid;
      api.state.selectedChapterIdx = 0;
      api.chapterCache[bid + "__0"] = {
        bookId: bid, index: 0, title: "Ch0",
        pageImages: { 10: "data:image/png;base64,AAA", 11: "data:image/png;base64,BBB" },
        posts: sanitized
      };
      const multiPost = Object.assign({}, sanitized[0], { _bookId: bid, _chIdx: 0 });
      const html = api.createTweetHTML(multiPost, false);
      assert(!html.includes("media-page-badge"), "createTweetHTML 不得再輸出 .media-page-badge 黑色頁碼膠囊");

      // 測試 4：getPostImages 獨立圖說解析 + 舊文退路
      const imgs = api.getPostImages(multiPost);
      assert.strictEqual(imgs.length, 2, "應取得 2 張圖片");
      assert.strictEqual(imgs[0].caption, "圖說甲標題");
      assert.strictEqual(imgs[0].guide, "圖說甲解析");
      assert.strictEqual(imgs[1].caption, "圖說乙標題");
      assert.strictEqual(imgs[1].guide, "圖說乙解析");

      const oldPost = Object.assign({}, sanitized[1], { _bookId: bid, _chIdx: 0, sourcePage: 10, sourcePages: [10], text: "舊文\n\n🖼️ 這張原文怎麼看：共享圖說內容。" });
      const oldImgs = api.getPostImages(oldPost);
      assert.strictEqual(oldImgs[0].caption, "舊標題", "舊貼文無 imageGuides 須退回 imageCaption");
      assert(oldImgs[0].guide.includes("共享圖說內容"), "舊貼文無 imageGuides 須退回共享 guide");
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E51. 半頁跨章切分、AI 交界頁共用、同圖多用與書本編輯頁碼偵測／偏移守門", async () => {
    const { api, sandbox, cleanupTimers } = createEnv();
    try {
      const pdfSplit = sandbox.XStudy && sandbox.XStudy.pdfSplit;
      const prompts = sandbox.XStudy && sandbox.XStudy.prompts;
      assert(pdfSplit && prompts, "pdfSplit 與 prompts 須已載入");

      // 測試 1：半頁跨章切分 + 普通條列不誤切
      assert.strictEqual(typeof pdfSplit.splitPageAtMidHeadings, "function", "須匯出 splitPageAtMidHeadings");
      const topHalf = "上半部是糖解作用與丙酮酸代謝的基礎原理說明，".repeat(12); // >200 字
      const botHalf = "下半部進入氧化磷酸化與電子傳遞鏈的質子梯度機制，".repeat(12); // >200 字
      const midHeadingPage = {
        pageNum: 5,
        hasVisual: true,
        isScanned: false,
        text: topHalf + "\n1.2 Oxidative Phosphorylation\n" + botHalf,
        lines: [topHalf, "1.2 Oxidative Phosphorylation", botHalf],
      };
      const chapters1 = pdfSplit.detectChaptersFromPages([
        { pageNum: 4, hasVisual: false, isScanned: false, text: "Chapter 1 Glycolysis\n" + "前章導論內容說明。".repeat(25), lines: ["Chapter 1 Glycolysis", "前章導論內容說明。".repeat(25)] },
        midHeadingPage,
        { pageNum: 6, hasVisual: false, isScanned: false, text: "後續頁補充 ATP 合成酶的旋轉催化細節。".repeat(25), lines: ["後續頁補充 ATP 合成酶的旋轉催化細節。".repeat(25)] },
      ], [], 2);
      assert(chapters1.length >= 2, "半頁出現明確小節標題時須切出至少 2 章，實際=" + chapters1.length);
      assert(chapters1[0].rawText.includes("上半部") && !chapters1[0].rawText.includes("下半部進入氧化磷酸化"), "前章 rawText 須僅含上半部不含下半部");
      assert(chapters1[1].rawText.includes("下半部進入氧化磷酸化") && !chapters1[1].rawText.includes("上半部是糖解作用"), "後章 rawText 須僅含下半部不含上半部");
      assert(chapters1[0].endPage >= 5 && chapters1[1].startPage <= 5, "前後兩章皆須包含交界頁 pageNum: 5");

      const bulletPage = {
        pageNum: 7, hasVisual: false, isScanned: false,
        text: topHalf + "\n1. 條件甲\n2. 條件乙\n" + botHalf,
        lines: [topHalf, "1. 條件甲", "2. 條件乙", botHalf],
      };
      assert.strictEqual(pdfSplit.splitPageAtMidHeadings(bulletPage).length, 1, "普通短條列 1. 條件甲 / 2. 條件乙 不得誤切");

      const multiHeadingPage = {
        pageNum: 8, hasVisual: false, isScanned: false,
        text: topHalf + "\n2.1 First Sub\n短段說明僅二十字\n2.2 Second Sub\n" + botHalf,
        lines: [topHalf, "2.1 First Sub", "短段說明僅二十字", "2.2 Second Sub", botHalf],
      };
      const multiSegs = pdfSplit.splitPageAtMidHeadings(multiHeadingPage);
      assert.strictEqual(multiSegs.length, 2, "同頁多標題時，距前一切點不足 120 字者不得切出碎段，實際=" + multiSegs.length);
      assert(multiSegs[1].text.includes("2.1 First Sub") && multiSegs[1].text.includes("2.2 Second Sub"), "過短中段須與後段保持合併");

      // 測試 2：AI 切章合法共用交界頁（Ch1: 1-5, Ch2: 5-9 合法；Ch1: 1-6, Ch2: 5-9 擋下）
      const pages9 = Array.from({ length: 9 }, (_, i) => ({
        pageNum: i + 1, text: "第 " + (i + 1) + " 頁內容。", hasVisual: false, isScanned: false,
      }));
      const aiOk = pdfSplit.validateAndBuildAiSplitChapters([
        { title: "第一章", startPage: 1, endPage: 5 },
        { title: "第二章", startPage: 5, endPage: 9 },
      ], pages9);
      assert.strictEqual(aiOk.length, 2, "相鄰兩章共用單一交界頁 5 須合法放行");
      assert.strictEqual(aiOk[0].endPage, 5);
      assert.strictEqual(aiOk[1].startPage, 5);

      let threwOverlap = false;
      try {
        pdfSplit.validateAndBuildAiSplitChapters([
          { title: "第一章", startPage: 1, endPage: 6 },
          { title: "第二章", startPage: 5, endPage: 9 },
        ], pages9);
      } catch (e) {
        threwOverlap = true;
      }
      assert.strictEqual(threwOverlap, true, "真正倒退重疊 (1-6 vs 5-9) 必須拋錯擋下");

      // 測試 3：同圖多用契約
      const chP = prompts.buildGenPostsPrompt({ title: "測試", rawText: "原文" });
      const supP = prompts.buildCoverageSupplementPrompt({ title: "測試", rawText: "原文", missingDetails: [{ topic: "T", detail: "D" }] });
      assert(chP.includes("允許同圖多用") && supP.includes("允許同圖多用"), "兩支 Prompt 皆須包含允許同圖多用規範");
      const bid = "bk_e51_share";
      api.state.books = [{ id: bid, title: "共用圖書", chapters: [{ index: 0, title: "Ch0", status: "ready", postCount: 2 }] }];
      api.state.currentBookId = bid;
      api.state.selectedChapterIdx = 0;
      api.chapterCache[bid + "__0"] = {
        bookId: bid, index: 0, title: "Ch0",
        pageImages: { 5: "data:image/png;base64,SHARED5" },
        posts: []
      };
      const imA = api.getPostImages({ _bookId: bid, _chIdx: 0, needsImage: true, sourcePage: 5, sourcePages: [5], imageGuides: [{ page: 5, caption: "A圖", guide: "解A" }] });
      const imB = api.getPostImages({ _bookId: bid, _chIdx: 0, needsImage: true, sourcePage: 5, sourcePages: [5], imageGuides: [{ page: 5, caption: "B圖", guide: "解B" }] });
      assert(imA.length === 1 && imB.length === 1 && imA[0].url === imB[0].url, "同章 2 則貼文共用 sourcePage: 5 皆須完整取回頁圖");
      assert.strictEqual(imA[0].guide, "解A");
      assert.strictEqual(imB[0].guide, "解B");

      // 測試 4：書本編輯頁碼自動偵測 + pdfPageLabels + 手動偏移 + 靜默退路
      assert.strictEqual(typeof pdfSplit.detectEditorialPageLabels, "function", "須匯出 detectEditorialPageLabels");
      const offsetPages = [1, 2, 3, 4, 5].map((p) => ({
        pageNum: p, text: "內文\n" + (100 + p), lines: ["內文", String(100 + p)],
      }));
      const detOffset = pdfSplit.detectEditorialPageLabels(offsetPages, null);
      assert(detOffset && detOffset.source === "printed-offset" && detOffset.offset === 100, "連續印刷頁碼 101-105 須偵測出 offset=100，實際=" + JSON.stringify(detOffset));
      const bookOff = { detectedPageOffset: detOffset.offset };
      assert.strictEqual(pdfSplit.formatBookPage(bookOff, 1), "p.101");
      assert.strictEqual(pdfSplit.formatBookPageRange(bookOff, 1, 3), "p.101-103");

      const detPdfLabels = pdfSplit.detectEditorialPageLabels(offsetPages.slice(0, 4), ["i", "ii", "1", "2"]);
      assert(detPdfLabels && detPdfLabels.source === "pdf-labels", "非平凡 pdfPageLabels 須優先採用");
      const bookLbl = { pageLabels: detPdfLabels.labels };
      assert.strictEqual(pdfSplit.formatBookPage(bookLbl, 1), "p.i");
      assert.strictEqual(pdfSplit.formatBookPage(bookLbl, 3), "p.1");

      const noisyPages = [1, 2, 3, 4].map((p) => ({ pageNum: p, text: "純文字無頁碼", lines: ["純文字無頁碼"] }));
      assert.strictEqual(pdfSplit.detectEditorialPageLabels(noisyPages, ["1", "2", "3", "4"]), null, "無規律或預設 1..N 頁碼須回傳 null");

      const bookManual = { pageLabels: { "1": "i" }, detectedPageOffset: 50, pageOffset: 100 };
      assert.strictEqual(pdfSplit.formatBookPage(bookManual, 1), "p.101", "手動 pageOffset 須優先覆蓋偵測結果");
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E52. 雲端401防閃爍、Toast延長去重與歷史紀錄、除錯報告全匯流與最近閱讀時間守門", async () => {
    const { api, sandbox, getEl, cleanupTimers } = createEnv();
    try {
      const uiKit = sandbox.XStudy && sandbox.XStudy.uiKit;
      const libUi = sandbox.XStudy && sandbox.XStudy.libraryUi;
      assert(uiKit && libUi, "uiKit 與 libraryUi 須已載入");

      // 測試 1：401 防狂閃 + 空 token 攔截
      assert.strictEqual(typeof api.handleGDriveUnauthorized, "function", "須匯出 handleGDriveUnauthorized");
      const wrap = getEl("toast-wrap");
      wrap.children = [];
      if (typeof uiKit.clearToastHistory === "function") uiKit.clearToastHistory();
      sandbox.localStorage.setItem("xstudy_mute_toasts", "0");
      for (let i = 0; i < 10; i++) {
        api.handleGDriveUnauthorized();
      }
      const hist401 = typeof uiKit.getToastHistory === "function" ? uiKit.getToastHistory() : [];
      const expiredCount = hist401.filter((h) => h.message.includes("雲端登入已過期")).length;
      assert.strictEqual(expiredCount, 1, "連續呼叫 10 次 handleGDriveUnauthorized 只得產生 1 則 Toast，實際=" + expiredCount);

      // 測試 2：Toast 歷史紀錄 + 去重 + error 寫入 _xstudyLogs
      assert.strictEqual(typeof uiKit.getToastHistory, "function", "uiKit 須匯出 getToastHistory");
      const uiKitSrc = fs.readFileSync(path.join(ROOT, "js", "ui_kit.js"), "utf8");
      assert(uiKitSrc.includes("6500") && uiKitSrc.includes("4500"), "ui_kit.js 停留時間須為錯誤 6500ms / 一般 4500ms");
      wrap.children = [];
      sandbox.window._xstudyLogs = [];
      uiKit.showToast("測試業務錯誤訊息XYZ", { force: true });
      uiKit.showToast("測試業務錯誤訊息XYZ", { force: true });
      assert.strictEqual(wrap.children.length, 1, "同文連噴不得產生重複 .toast-item DOM");
      const hAfter = uiKit.getToastHistory();
      const errRec = hAfter.find((x) => x.message.includes("測試業務錯誤訊息XYZ"));
      assert(errRec && /^\d{2}:\d{2}:\d{2}$/.test(errRec.timeStr) && errRec.type === "err", "歷史紀錄須含 HH:MM:SS timeStr 與 type=err");
      assert((sandbox.window._xstudyLogs || []).some((l) => l.type === "toast.error" && l.message.includes("測試業務錯誤訊息XYZ")), "錯誤類 Toast 須自動寫入 _xstudyLogs (toast.error)");

      // opts.level === "error" 與「損毀／找不到」關鍵字皆進 _xstudyLogs，且同文連噴 3 次只記 1 筆
      sandbox.window._xstudyLogs = [];
      uiKit.showToast("PDF 結構異常損毀", { level: "error" });
      uiKit.showToast("PDF 結構異常損毀", { level: "error" });
      uiKit.showToast("PDF 結構異常損毀", { level: "error" });
      const dupErrLogs = (sandbox.window._xstudyLogs || []).filter((l) => l.type === "toast.error" && l.message.includes("PDF 結構異常損毀"));
      assert.strictEqual(dupErrLogs.length, 1, "同文錯誤連噴 3 次只得在 _xstudyLogs 記 1 筆，實際=" + dupErrLogs.length);
      uiKit.showToast("找不到指定教材資源");
      assert((sandbox.window._xstudyLogs || []).some((l) => l.type === "toast.error" && l.message.includes("找不到指定教材資源")), "含「找不到」關鍵字須自動歸類為 toast.error");

      // 測試 3：除錯報告全匯流 + 防洩露完整 API Key
      assert.strictEqual(typeof sandbox.window.buildDebugReportText, "function", "須匯出 window.buildDebugReportText");
      api.state.customApiKey = "AIzaSecretTestKey1234567890";
      api.genErrorLogs.push({ bookTitle: "測試書", message: "模擬生成失敗429" });
      const reportTxt = sandbox.window.buildDebugReportText();
      assert(reportTxt.includes("Generation Error Logs") && reportTxt.includes("模擬生成失敗429"), "除錯報告須包含 Generation Error Logs");
      assert(reportTxt.includes("System & Business Error Logs") && reportTxt.includes("測試業務錯誤訊息XYZ"), "除錯報告須包含 System & Business Error Logs");
      assert(reportTxt.includes("Recent Toast History"), "除錯報告須包含 Recent Toast History");
      assert(!reportTxt.includes("AIzaSecretTestKey1234567890"), "除錯報告絕不得洩露完整 API Key");

      // 測試 4：最近閱讀相對時間與移出邏輯
      assert.strictEqual(typeof libUi.formatRelativeReadTime, "function", "須匯出 formatRelativeReadTime");
      const now = 1_700_000_000_000;
      assert.strictEqual(libUi.formatRelativeReadTime(now - 10 * 1000, now), "剛剛");
      assert.strictEqual(libUi.formatRelativeReadTime(now - 10 * 60 * 1000, now), "10 分鐘前");
      assert.strictEqual(libUi.formatRelativeReadTime(now - 3 * 3600 * 1000, now), "3 小時前");
      assert.strictEqual(libUi.formatRelativeReadTime(now - 2 * 86400 * 1000, now), "2 天前");

      // 測試 5：教材庫已移除兩類生成鈕
      assert(!htmlSrc.includes('data-action="lib-gen-all"'), "index.html 不得再含 data-action=lib-gen-all");
      const libUiSrc = fs.readFileSync(path.join(ROOT, "js", "library_ui.js"), "utf8");
      assert(!libUiSrc.includes('data-action="lib-gen"'), "js/library_ui.js 不得再含書卡 data-action=lib-gen");

      // 測試 6（任務卡 10A）：主動切章／跳轉／優先匯入更新 lastReadAt（不誤改他書）
      const lrNow = Date.now() - 60000;
      const lrBookA = {
        id: "lr_a", title: "最近閱讀A", folderId: "", imageMode: "none", lastReadAt: lrNow,
        chapters: [
          { index: 0, title: "Ch0", status: "ready", postCount: 1 },
          { index: 1, title: "Ch1", status: "ready", postCount: 1 },
          { index: 2, title: "Ch2", status: "ready", postCount: 1 },
        ],
      };
      const lrBookB = {
        id: "lr_b", title: "最近閱讀B", folderId: "", imageMode: "none", lastReadAt: lrNow,
        chapters: [{ index: 0, title: "B-Ch0", status: "ready", postCount: 1 }],
      };
      api.state.books = [lrBookA, lrBookB];
      api.state.currentBookId = "lr_a";
      api.state.selectedChapterIdx = 0;

      // 6a) next-chapter
      lrBookA.lastReadAt = lrNow;
      await api.handleAction("next-chapter", { dataset: {} });
      assert(lrBookA.lastReadAt > lrNow, "next-chapter 須推進目標書 lastReadAt");
      assert.strictEqual(lrBookB.lastReadAt, lrNow, "next-chapter 不得誤改他書 lastReadAt");

      // 6b) open-ch
      lrBookA.lastReadAt = lrNow;
      await api.handleAction("open-ch", { dataset: { bookId: "lr_a", ch: "2" } });
      assert(lrBookA.lastReadAt > lrNow, "open-ch 須推進目標書 lastReadAt");
      assert.strictEqual(lrBookB.lastReadAt, lrNow, "open-ch 不得誤改他書 lastReadAt");

      // 6c) jump-progress-chapter
      lrBookA.lastReadAt = lrNow;
      await api.handleAction("jump-progress-chapter", { dataset: { bookId: "lr_a", ch: "1" } });
      assert(lrBookA.lastReadAt > lrNow, "jump-progress-chapter 須推進目標書 lastReadAt");
      assert.strictEqual(lrBookB.lastReadAt, lrNow, "jump-progress-chapter 不得誤改他書 lastReadAt");

      // 6d) jumpToBookChapter
      lrBookA.lastReadAt = lrNow;
      await sandbox.window.jumpToBookChapter("lr_a", 0);
      assert(lrBookA.lastReadAt > lrNow, "jumpToBookChapter 須推進目標書 lastReadAt");
      assert.strictEqual(lrBookB.lastReadAt, lrNow, "jumpToBookChapter 不得誤改他書 lastReadAt");

      // 6e) jump-chapter-select (via source check of handler)
      const appSrc10A = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
      const jcsBlock = appSrc10A.slice(appSrc10A.indexOf('=== "jump-chapter-select"'), appSrc10A.indexOf('=== "jump-chapter-select"') + 500);
      assert(jcsBlock.includes("touchBookLastRead"), "jump-chapter-select 須呼叫 touchBookLastRead");

      // 測試 7（任務卡 10A）：renderStagedUploads 移除初切章節列與併入前章，保留書名長按改名與指定章數
      api.stagedUploads = [{
        fileName: "raw_lecture.pdf",
        title: "Bio.Ch1",
        contentHash: "hash_10a_dot",
        imageMode: "none",
        pageImages: {},
        pages: [{ pageNum: 1, text: "A" }, { pageNum: 2, text: "B" }],
        chapters: [
          { index: 0, title: "Ch0", startPage: 1, endPage: 1, rawText: "A" },
          { index: 1, title: "Ch1", startPage: 2, endPage: 2, rawText: "B" },
        ],
        _expanded: true,
      }];
      api.renderStagedUploads();
      const stagedHtml = getEl("upload-staged-area").innerHTML;
      assert(!stagedHtml.includes("ch-preview-item"), "renderStagedUploads 不得再含 .ch-preview-item");
      assert(!stagedHtml.includes("edit-staged-ch"), "renderStagedUploads 不得再含 edit-staged-ch");
      assert(!stagedHtml.includes("merge-staged-ch"), "renderStagedUploads 不得再含 merge-staged-ch");
      assert(stagedHtml.includes('data-staged-title-idx="0"'), "renderStagedUploads 須保留 data-staged-title-idx");
      assert(stagedHtml.includes('data-action="change-staged-chapter-count"'), "renderStagedUploads 須保留 change-staged-chapter-count");
      assert(stagedHtml.includes("Bio.Ch1"), "renderStagedUploads 須顯示含點書名 Bio.Ch1");

      // 測試 8（任務卡 10A）：commitStagedUploads 優先匯入保留含點書名且寫入 lastReadAt
      const beforeCommit = Date.now() - 1;
      await api.commitStagedUploads();
      const importedBook = api.state.books.find((b) => b.contentHash === "hash_10a_dot");
      assert(importedBook, "commitStagedUploads 須建立新教材");
      assert.strictEqual(importedBook.title, "Bio.Ch1", "含點書名 Bio.Ch1 匯入後不得被剝除 .Ch1");
      assert(importedBook.lastReadAt && importedBook.lastReadAt >= beforeCommit, "優先匯入新書須立即寫入 lastReadAt");
      assert.strictEqual(lrBookB.lastReadAt, lrNow, "優先匯入不得誤改他書 lastReadAt");
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E53. 跨章圖表索引防誤判、跨章參照取圖防遞迴與指定章數走 AI 語意切章守門", async () => {
    const { api, sandbox, cleanupTimers } = createEnv();
    try {
      const pdfSplit = sandbox.XStudy && sandbox.XStudy.pdfSplit;
      const prompts = sandbox.XStudy && sandbox.XStudy.prompts;
      assert(pdfSplit && prompts, "pdfSplit 與 prompts 須已載入");

      // 測試 1：圖表索引不誤抓引用句
      assert.strictEqual(typeof pdfSplit.buildBookFigureIndex, "function", "須匯出 buildBookFigureIndex");
      const figPages = [
        { pageNum: 1, text: "Figure 3.2: Glycolysis pathway", lines: ["Figure 3.2: Glycolysis pathway"], hasVisual: true },
        { pageNum: 2, text: "表 2-1 抑制劑比較", lines: ["表 2-1 抑制劑比較"], hasVisual: true },
        { pageNum: 3, text: "As shown in Fig. 3.2 and 見表 2-1, the rate drops.", lines: ["As shown in Fig. 3.2 and 見表 2-1, the rate drops."], hasVisual: true },
      ];
      const figImgs = { 1: "data:image/png;base64,A", 2: "data:image/png;base64,B", 3: "data:image/png;base64,C" };
      const figIdx = pdfSplit.buildBookFigureIndex(figPages, figImgs);
      assert.strictEqual(figIdx["fig:3.2"], 1, "fig:3.2 須精準指向定義頁 1（不得被 P.3 引用句覆寫）");
      assert.strictEqual(figIdx["table:2-1"], 2, "table:2-1 須精準指向定義頁 2（不得被 P.3 引用句覆寫）");

      // 測試 2：跨章參照抽取含圖號與書本頁碼
      assert.strictEqual(typeof pdfSplit.extractCrossChapterRefPages, "function", "須匯出 extractCrossChapterRefPages");
      const bookRef = { figureIndex: { "fig:3.2": 1 }, pageOffset: 100 };
      const refs = pdfSplit.extractCrossChapterRefPages("詳見 Fig. 3.2 與 p.102，以及本章 p.110。", new Set([10, 11, 12]), bookRef);
      assert.deepStrictEqual(Array.from(refs), [1, 2], "須精準回傳跨章頁碼 [1, 2] 且排除本章自有頁碼 10，實際=" + JSON.stringify(refs));

      // 測試 3：跨章取圖不重複拷貝 + 雙向不無窮遞迴
      const bid = "bk_e53_xref";
      api.state.books = [{
        id: bid, title: "跨章圖書",
        chapters: [
          { index: 0, title: "Ch0", startPage: 1, endPage: 3, status: "ready", postCount: 1 },
          { index: 2, title: "Ch2", startPage: 10, endPage: 12, status: "ready", postCount: 1 },
        ],
      }];
      api.state.currentBookId = bid;
      api.state.selectedChapterIdx = 2;
      const ch0Obj = {
        bookId: bid, index: 0, title: "Ch0", rawText: "前章",
        pageImages: { 1: "data:image/png;base64,CH0_P1" },
        posts: [{ id: "p0_rev", author: "AI", handle: "@ai", sourcePage: 1, sourcePages: [1, 10], needsImage: true, text: "反指 Ch2 P.10" }],
      };
      const ch2Obj = {
        bookId: bid, index: 2, title: "Ch2", rawText: "後章",
        pageImages: { 10: "data:image/png;base64,CH2_P10" },
        posts: [{ id: "p2_fwd", author: "AI", handle: "@ai", sourcePage: 10, sourcePages: [10, 1], needsImage: true, text: "引用 Ch0 P.1" }],
      };
      await api.PersistentDB.setChapter(bid + "__0", ch0Obj);
      await api.PersistentDB.setChapter(bid + "__2", ch2Obj);
      delete api.chapterCache[bid + "__0"];
      delete api.chapterCache[bid + "__2"];

      const loadedCh2 = await api.ensureChapter(bid, 2);
      const imgs2 = api.getPostImages(Object.assign({}, loadedCh2.posts[0], { _bookId: bid, _chIdx: 2 }));
      assert.strictEqual(imgs2.length, 2, "冷快取載入 Ch2 後須同時取回 P.10 與跨章 P.1 兩張圖，實際=" + imgs2.length);
      assert.strictEqual(loadedCh2.pageImages["1"], undefined, "Ch2 pageImages 不得被重複複製塞入 P.1");
      assert.strictEqual(loadedCh2.pageImages[1], undefined, "Ch2 pageImages 不得被重複複製塞入 1");

      // 舊書無 figureIndex 且 Ch0 僅存於 PersistentDB（不在 chapterCache）-> 仍須建出 fig:3.2 索引，不得寫死空 {}
      const oldBid = "bk_e53_cold_idx";
      const oldBook = {
        id: oldBid, title: "舊書冷快取",
        chapters: [
          { index: 0, title: "Ch0", startPage: 1, endPage: 2, status: "ready", postCount: 1 },
          { index: 1, title: "Ch1", startPage: 3, endPage: 4, status: "pending", postCount: 0 },
        ],
      };
      await api.PersistentDB.setChapter(oldBid + "__0", {
        bookId: oldBid, index: 0, title: "Ch0",
        rawText: "=== [PAGE 1] ===\nFigure 3.2: Allosteric regulation diagram",
        pageImages: { 1: "data:image/png;base64,OLD_P1" },
        posts: [],
      });
      delete api.chapterCache[oldBid + "__0"];
      delete api.chapterCache[oldBid + "__1"];
      await api.ensureBookFigureIndex(oldBook);
      assert(oldBook.figureIndex && oldBook.figureIndex["fig:3.2"] === 1, "冷快取舊書須自 PersistentDB 建出 fig:3.2 -> 1，實際=" + JSON.stringify(oldBook.figureIndex));
      assert.strictEqual(api.chapterCache[oldBid + "__0"], undefined, "唯讀掃描不得覆寫寫入 chapterCache");

      // 若本機皆無資料（冷雲端未下載），不得寫死空 {}
      const emptyBook = { id: "bk_e53_empty", title: "冷雲端書", chapters: [{ index: 0, title: "Ch0", startPage: 1, endPage: 2 }] };
      await api.ensureBookFigureIndex(emptyBook);
      assert.strictEqual(emptyBook.figureIndex, undefined, "冷雲端章節皆未下載且索引為空時不得寫死空 {}");

      // 測試 4：指定章數仍走 AI 語意切章
      const splitPrompt = prompts.buildAiSplitPrompt({ title: "測試書", firstP: 1, lastP: 10, pageCount: 10, digest: "d", targetCount: 4 });
      assert(splitPrompt.includes("剛好回傳 4 個") || splitPrompt.includes("4 個連續章節"), "buildAiSplitPrompt 帶 targetCount:4 須要求剛好切為 4 章");
      assert(splitPrompt.includes("共用該交界頁"), "buildAiSplitPrompt 須允許共用交界頁");
      assert(!appSrc.includes("hasApiKey && !isManualExact && totalBodyChars"), "commitStagedUploads 不得再以 !isManualExact 跳過有 Key 時的 bgAiTasks");
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E56. 本機獨立 PDF 金庫（PdfVault）與燈箱視口局部向量重繪契約", async () => {
    const { sandbox, cleanupTimers } = createEnv();
    try {
      const pdfVault = sandbox.XStudy && sandbox.XStudy.pdfVault;
      assert(pdfVault, "globalThis.XStudy.pdfVault 須存在");
      assert.strictEqual(typeof pdfVault.computeContainImageRect, "function", "須匯出 computeContainImageRect");
      assert.strictEqual(typeof pdfVault.computeViewportRenderPlan, "function", "須匯出 computeViewportRenderPlan");
      assert.strictEqual(typeof pdfVault.selectLruEvictions, "function", "須匯出 selectLruEvictions");

      // 1) computeContainImageRect：直向圖放寬螢幕（左右留白）
      const rPortrait = pdfVault.computeContainImageRect({ left: 0, top: 0, width: 800, height: 600 }, 500, 1000);
      assert(Math.abs(rPortrait.width - 300) <= 0.5, "直向圖放寬螢幕 width 應為 300，實際=" + rPortrait.width);
      assert(Math.abs(rPortrait.height - 600) <= 0.5, "直向圖放寬螢幕 height 應為 600，實際=" + rPortrait.height);
      assert(Math.abs(rPortrait.left - 250) <= 0.5, "直向圖放寬螢幕 left 應為 250，實際=" + rPortrait.left);
      assert(Math.abs(rPortrait.top - 0) <= 0.5, "直向圖放寬螢幕 top 應為 0，實際=" + rPortrait.top);

      // 2) computeContainImageRect：橫向圖放窄螢幕（上下留白）
      const rLandscape = pdfVault.computeContainImageRect({ left: 10, top: 20, width: 400, height: 800 }, 1000, 500);
      assert(Math.abs(rLandscape.width - 400) <= 0.5, "橫向圖放窄螢幕 width 應為 400，實際=" + rLandscape.width);
      assert(Math.abs(rLandscape.height - 200) <= 0.5, "橫向圖放窄螢幕 height 應為 200，實際=" + rLandscape.height);
      assert(Math.abs(rLandscape.left - 10) <= 0.5, "橫向圖放窄螢幕 left 應為 10，實際=" + rLandscape.left);
      assert(Math.abs(rLandscape.top - 320) <= 0.5, "橫向圖放窄螢幕 top 應為 320，實際=" + rLandscape.top);

      // 3) computeViewportRenderPlan：5x 與 10x 極端放大嚴守硬體安全上限
      for (const mult of [5, 10]) {
        const plan = pdfVault.computeViewportRenderPlan({
          imgRect: { left: -400, top: -600, width: 600 * mult, height: 800 * mult },
          stageRect: { left: 0, top: 0, width: 390, height: 700 },
          pageWidth: 600,
          pageHeight: 800,
          dpr: 3,
          maxCanvasDim: 4096,
          maxCanvasPixels: 6000000,
        });
        assert(plan, mult + "x 可視交集不應為 null");
        assert(plan.canvasW > 0 && plan.canvasW <= 4096, mult + "x canvasW 超限: " + plan.canvasW);
        assert(plan.canvasH > 0 && plan.canvasH <= 4096, mult + "x canvasH 超限: " + plan.canvasH);
        assert(plan.canvasW * plan.canvasH <= 6000000, mult + "x canvas 面積超限: " + (plan.canvasW * plan.canvasH));
        assert(Array.isArray(plan.transform) && plan.transform.length === 6, "transform 須為 6 元素矩陣");
        assert(plan.cssWidth > 0 && plan.cssHeight > 0, "css 尺寸須大於 0");
      }

      // 移出視口回傳 null
      const planOut = pdfVault.computeViewportRenderPlan({
        imgRect: { left: 1000, top: 1000, width: 300, height: 400 },
        stageRect: { left: 0, top: 0, width: 390, height: 700 },
        pageWidth: 600,
        pageHeight: 800,
        dpr: 2,
      });
      assert.strictEqual(planOut, null, "圖片完全移出視口時須回傳 null");

      // 4) selectLruEvictions：300MB LRU 淘汰最舊且保護 protectBookId
      const MB = 1024 * 1024;
      const evictIds = pdfVault.selectLruEvictions([
        { bookId: "b_old_protected", size: 120 * MB, lastAccessAt: 100 },
        { bookId: "b_oldest", size: 100 * MB, lastAccessAt: 200 },
        { bookId: "b_mid", size: 100 * MB, lastAccessAt: 300 },
        { bookId: "b_new", size: 100 * MB, lastAccessAt: 400 },
      ], 300 * MB, "b_old_protected");
      assert(!evictIds.includes("b_old_protected"), "絕不得淘汰 protectBookId");
      assert(evictIds.includes("b_oldest"), "須優先淘汰最舊未受保護的 b_oldest");
      assert(evictIds.includes("b_mid"), "總量 420MB 淘汰 b_oldest(100) 後仍為 320MB，須續汰 b_mid");

      // 5) 靜態與連動契約檢查
      assert(htmlSrc.includes("js/pdf_vault.js?v=164"), "index.html 須載入 js/pdf_vault.js?v=164");
      assert(swSrc.includes("./js/pdf_vault.js"), "sw.js PRECACHE_ASSETS 須包含 ./js/pdf_vault.js");
      const appCode = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
      assert(appCode.includes("pdfVault.delete(") || appCode.includes("pvDel.delete("), "deleteBookCompletely 須連動呼叫 pdfVault.delete");
      assert(appCode.includes("pdfVault.clearAll("), "confirmResetAll 須連動呼叫 pdfVault.clearAll");
      assert(appCode.includes("_pdfBlob"), "上傳流程須保留原始 PDF Blob（_pdfBlob）");
      const openBookIdx = appCode.indexOf("async function openBookById(");
      const openBookBlock = openBookIdx >= 0 ? appCode.slice(openBookIdx, openBookIdx + 2000) : "";
      assert(openBookBlock.includes("prewarmLocalPdfForBook("), "openBookById 須背景呼叫 prewarmLocalPdfForBook");
      const prewarmIdx = appCode.indexOf("async function prewarmLocalPdfForBook(");
      const prewarmBlock = prewarmIdx >= 0 ? appCode.slice(prewarmIdx, prewarmIdx + 1200) : "";
      assert(prewarmBlock.includes("vault.has(") && prewarmBlock.indexOf("vault.has(") < prewarmBlock.indexOf("vault.acquireDoc("), "prewarmLocalPdfForBook 須先查 vault.has() 才呼叫 acquireDoc()");

      // 6) 審核補丁斷言：雙表 meta 分離、get() 不對 pdfs 寫入、白底防重影、acquireDoc 同書併發去重
      assert.strictEqual(pdfVault.META_STORE, "meta", "pdfVault 須拆出獨立 META_STORE='meta'");
      const pvSrc = fs.readFileSync(path.join(ROOT, "js", "pdf_vault.js"), "utf8");
      const getFnStart = pvSrc.indexOf("async function get(bookId)");
      const getFnBlock = getFnStart >= 0 ? pvSrc.slice(getFnStart, getFnStart + 900) : "";
      assert(getFnBlock.includes('transaction([STORE_NAME], "readonly")'), "get() 須以 readonly 讀取 pdfs store");
      assert(!getFnBlock.includes("store.put("), "get() 絕不得對 pdfs store 執行 put() 重寫大 Blob");

      const lbSrc = fs.readFileSync(path.join(ROOT, "js", "lightbox_gestures.js"), "utf8");
      assert(lbSrc.includes('fillStyle = "#ffffff"') && lbSrc.includes("fillRect(0, 0, plan.canvasW, plan.canvasH)"), "lightbox 向量疊層 render 前須鋪設 #ffffff 白底防重影");

      // 模擬同書併發呼叫 acquireDoc 兩次，僅得觸發 1 次 getDocument
      let getDocCalls = 0;
      const fakeBlob = { size: 16, arrayBuffer: async () => new ArrayBuffer(16) };
      const fakeDb = {
        transaction: () => {
          const storeObj = {
            get: () => {
              const r = { result: { bookId: "dedupe_b", blob: fakeBlob }, onsuccess: null, onerror: null };
              setTimeout(() => r.onsuccess && r.onsuccess(), 5);
              return r;
            },
            put: () => {},
          };
          return { objectStore: () => storeObj };
        },
      };
      sandbox.indexedDB = {
        open: () => {
          const r = { result: fakeDb, onupgradeneeded: null, onsuccess: null, onerror: null };
          setTimeout(() => r.onsuccess && r.onsuccess(), 0);
          return r;
        },
      };
      const fakeEnsurePdfJs = async () => ({
        getDocument: () => {
          getDocCalls++;
          return {
            promise: new Promise((res) => setTimeout(() => res({ numPages: 1, destroy: () => {} }), 25)),
          };
        },
      });
      const [doc1, doc2] = await Promise.all([
        pdfVault.acquireDoc("dedupe_b", fakeEnsurePdfJs),
        pdfVault.acquireDoc("dedupe_b", fakeEnsurePdfJs),
      ]);
      assert.strictEqual(getDocCalls, 1, "acquireDoc 同書併發兩次只得觸發 1 次 getDocument，實際=" + getDocCalls);
      assert(doc1 && doc1 === doc2, "同書併發呼叫須共用同一份 PDFDocumentProxy");
      assert.strictEqual(pdfVault.getActiveBookId(), "dedupe_b", "getActiveBookId 須回傳目前活躍書 ID");
      pdfVault.releaseDoc(true);
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E58. 貼文 Markdown 符號（### / * ）安全渲染與數學公式防誤傷契約", async () => {
    const { sandbox, cleanupTimers } = createEnv();
    try {
      const pr = sandbox.XStudy && sandbox.XStudy.postRender;
      assert(pr && typeof pr.renderHighlightText === "function", "xs.postRender.renderHighlightText 須已匯出");

      // 正例：### / ## / * / - 皆轉為乾淨結構化標題與清單項，保留粗體與文字
      const mdInput = [
        "### 一、第一段：疾病易感期",
        "## 關鍵機制",
        "* **第一級**：內容說明",
        "* 第二級：項目內容",
        "- 補充條列：細節",
      ].join("\n");
      const outPos = pr.renderHighlightText(mdInput);
      const plainPos = outPos.replace(/<[^>]+>/g, "\n").replace(/\n+/g, "\n");
      assert(!outPos.includes("###"), "輸出 HTML 不得殘留裸露 ###，實際=" + outPos);
      assert(!outPos.includes("## "), "輸出 HTML 不得殘留裸露 ## ，實際=" + outPos);
      assert(!/(?:^|\n)[ \t]*\*[ \t]+/m.test(plainPos), "輸出純文字不得殘留行首 * ，實際=" + plainPos);
      assert(outPos.includes("post-md-h"), "標題行須轉為 .post-md-h 樣式元素，實際=" + outPos);
      assert(outPos.includes("<strong>第一級</strong>"), "清單內的 **第一級** 粗體須完好保留，實際=" + outPos);
      assert(outPos.includes("一、第一段：疾病易感期") && outPos.includes("關鍵機制") && outPos.includes("第二級：項目內容") && outPos.includes("補充條列：細節"), "所有標題與項目文字須完整保留");

      // 正例（12E 全類擴充）：行內反引號、圍欄程式碼、行首引用、刪除線、底線粗體、獨立分隔線
      const mdExtInput = [
        "核心概念是 `field axioms (域公理)`，一定要分清楚。",
        "```text",
        "步驟一：先確認封閉性",
        "```",
        "> 關鍵提醒：乘法單位元素不可為 0",
        "修正 ~~舊觀念~~ 並記住 __核心重點__。",
        "---",
        "收尾段落。",
      ].join("\n");
      const outExt = pr.renderHighlightText(mdExtInput);
      const plainExt = outExt.replace(/<[^>]+>/g, "\n");
      assert(!outExt.includes("`"), "輸出 HTML 不得殘留裸露反引號，實際=" + outExt);
      assert(!outExt.includes("~~"), "輸出 HTML 不得殘留裸露 ~~，實際=" + outExt);
      assert(!outExt.includes("__"), "輸出 HTML 不得殘留裸露 __，實際=" + outExt);
      assert(!/(?:^|\n)[ \t]*&gt;[ \t]+/m.test(outExt), "輸出 HTML 不得殘留行首引用 >，實際=" + outExt);
      assert(!/(?:^|\n)[ \t]*---+[ \t]*(?:\n|$)/m.test(plainExt), "輸出純文字不得殘留獨立 ---，實際=" + plainExt);
      assert(outExt.includes("post-md-term") && outExt.includes("field axioms (域公理)"), "行內反引號須轉為 .post-md-term 且保留文字，實際=" + outExt);
      assert(outExt.includes("post-md-code") && outExt.includes("步驟一：先確認封閉性"), "圍欄區塊須轉為 .post-md-code 且保留文字，實際=" + outExt);
      assert(outExt.includes("post-md-quote") && outExt.includes("關鍵提醒：乘法單位元素不可為 0"), "引用行須轉為 .post-md-quote 且保留文字，實際=" + outExt);
      assert(outExt.includes("<del>舊觀念</del>"), "刪除線須轉為 <del>，實際=" + outExt);
      assert(outExt.includes("<strong>核心重點</strong>"), "底線粗體須轉為 <strong>，實際=" + outExt);
      assert(outExt.includes("post-md-hr"), "獨立分隔線須轉為 .post-md-hr，實際=" + outExt);

      // 負例：數學公式內的 * / _ 原封不動保留不被誤轉，正常英文撇號 don't 不受損
      const prevKatex = sandbox.katex;
      const mathCalls = [];
      try {
        sandbox.katex = {
          renderToString(expr) {
            mathCalls.push(expr);
            return '<span class="katex-mock">' + expr + "</span>";
          },
        };
        const mathInput = "行內公式 $2 * 3 = 6$、$x_1 + y_2$、$a * b$ 與獨立公式\n$$x_i + x_j$$\n$$x * y$$\n以及 *斜體*、**粗體** 與 don't 寫錯。";
        const outNeg = pr.renderHighlightText(mathInput);
        assert(mathCalls.some((e) => e.includes("2 * 3 = 6")), "行內公式 $2 * 3 = 6$ 內的 * 須原封不動保留: " + JSON.stringify(mathCalls));
        assert(mathCalls.some((e) => e.includes("x_1 + y_2")), "行內公式 $x_1 + y_2$ 內的下標須原封不動保留: " + JSON.stringify(mathCalls));
        assert(mathCalls.some((e) => e.includes("a * b")), "行內公式 $a * b$ 內的 * 須原封不動保留: " + JSON.stringify(mathCalls));
        assert(mathCalls.some((e) => e.includes("x_i + x_j")), "獨立公式 $$x_i + x_j$$ 內的下標須原封不動保留: " + JSON.stringify(mathCalls));
        assert(mathCalls.some((e) => e.includes("x * y")), "獨立公式 $$x * y$$ 內的 * 須原封不動保留: " + JSON.stringify(mathCalls));
        assert(outNeg.includes("<em>斜體</em>"), "行內 *斜體* 須維持正常渲染，實際=" + outNeg);
        assert(outNeg.includes("<strong>粗體</strong>"), "行內 **粗體** 須維持正常渲染，實際=" + outNeg);
        assert(outNeg.includes("don&#39;t") || outNeg.includes("don't"), "正常英文撇號 don't 不得被誤傷，實際=" + outNeg);
      } finally {
        sandbox.katex = prevKatex;
      }
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E59. 燈箱放大上下拖曳邊界夾限與主頁跟速收合進度純函式契約", async () => {
    const { api, sandbox, cleanupTimers } = createEnv();
    try {
      const lb = sandbox.XStudy && sandbox.XStudy.lightbox;
      assert(lb && typeof lb.computePanLimits === "function", "xs.lightbox.computePanLimits 須已匯出");

      // 正例：放大 2x / 3x / 5x（直向長頁 + 橫向頁 + 安全留白）
      for (const s of [2, 3, 5]) {
        const limP = lb.computePanLimits({ imgW: 360, imgH: 600, viewW: 360, viewH: 520, scale: s, padX: 16, padY: 12 });
        const expectedMinY = (600 * s - 520) / 2;
        assert(limP.maxY >= expectedMinY, "直向頁 scale=" + s + " maxY 須足以露出頂底: " + limP.maxY + " < " + expectedMinY);
        const limL = lb.computePanLimits({ imgW: 360, imgH: 180, viewW: 360, viewH: 520, scale: s, padX: 16, padY: 12 });
        if (180 * s > 520) {
          assert(limL.maxY >= (180 * s - 520) / 2, "橫向頁 scale=" + s + " maxY 須足以露出頂底");
        }
      }

      // 負例：scale <= 1 平移上限歸零；超大拖曳值被 clamp 回合法範圍
      const lim1 = lb.computePanLimits({ imgW: 360, imgH: 600, viewW: 360, viewH: 520, scale: 1, padX: 16, padY: 12 });
      assert.strictEqual(lim1.maxX, 0, "scale=1 時 maxX 須歸零");
      assert.strictEqual(lim1.maxY, 0, "scale=1 時 maxY 須歸零");
      assert.strictEqual(lb.clampPanValue(9999, lim1.maxY), 0, "scale=1 時超大拖曳須 clamp 回 0");
      const lim3 = lb.computePanLimits({ imgW: 360, imgH: 600, viewW: 360, viewH: 520, scale: 3, padX: 16, padY: 12 });
      assert.strictEqual(lb.clampPanValue(99999, lim3.maxY), lim3.maxY, "超大向下拖曳須 clamp 在 +maxY");
      assert.strictEqual(lb.clampPanValue(-99999, lim3.maxY), -lim3.maxY, "超大向上拖曳須 clamp 在 -maxY");

      // 主頁跟速收合純函式契約
      assert.strictEqual(typeof api.stepScrollCollapseProgress, "function", "須匯出 stepScrollCollapseProgress");
      const slow = api.stepScrollCollapseProgress(0, 12, 120);
      const fast = api.stepScrollCollapseProgress(0, 60, 160);
      assert(slow > 0 && slow < fast && fast <= 1, "下滑增量越大收合進度應越大 (慢滑慢收/快滑快收): slow=" + slow + ", fast=" + fast);
      const back = api.stepScrollCollapseProgress(fast, -24, 136);
      assert(back < fast && back >= 0, "上滑應即時依比例回彈: fast=" + fast + ", back=" + back);
      const atTop = api.stepScrollCollapseProgress(0.9, -10, 20);
      assert.strictEqual(atTop, 0, "靠近頂部 (scrollY<=40) 必歸零完全展開");
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E60. 頁碼偏移 X=Y 雙欄換算、隨機 5 張非連續抽樣與上傳自動 AI 建議防覆蓋契約", async () => {
    const { sandbox, cleanupTimers } = createEnv();
    try {
      const pdfSplit = sandbox.XStudy && sandbox.XStudy.pdfSplit;
      const uploadStaged = sandbox.XStudy && sandbox.XStudy.uploadStaged;
      assert(pdfSplit && typeof pdfSplit.pickNonConsecutiveSamplePages === "function", "xs.pdfSplit.pickNonConsecutiveSamplePages 須已匯出");
      assert(pdfSplit && typeof pdfSplit.computePageOffsetFromPair === "function", "xs.pdfSplit.computePageOffsetFromPair 須已匯出");
      assert(uploadStaged && typeof uploadStaged.applyStagedAiAnalysisResult === "function", "xs.uploadStaged.applyStagedAiAnalysisResult 須已匯出");

      // 1) 非連續抽樣：30 頁抽 5 張 -> 嚴格遞增不重複、任兩張間隔 >= 2
      const s30 = pdfSplit.pickNonConsecutiveSamplePages(30, 5);
      assert.strictEqual(s30.length, 5, "30 頁應抽出恰好 5 張，實際=" + JSON.stringify(s30));
      for (let i = 0; i < s30.length; i++) {
        assert(s30[i] >= 1 && s30[i] <= 30, "頁碼須在合法範圍 1..30: " + s30[i]);
        if (i > 0) {
          assert(s30[i] - s30[i - 1] >= 2, "抽樣頁碼必須互不連續 (間隔>=2): " + JSON.stringify(s30));
        }
      }
      // 少頁數優雅退化不死迴圈
      const s4 = pdfSplit.pickNonConsecutiveSamplePages(4, 5);
      assert(s4.length >= 1 && s4.length <= 4, "總頁數 4 應優雅回傳可用頁數，實際=" + JSON.stringify(s4));

      // 2) 雙欄 X=Y 公式：PDF 第 15 頁 = 書本第 3 頁 -> offset = -12
      const offNeg = pdfSplit.computePageOffsetFromPair(15, 3);
      assert.strictEqual(offNeg, -12, "PDF 15 = 書本 3 的 offset 應為 -12，實際=" + offNeg);
      assert.strictEqual(pdfSplit.resolveBookPageLabel({ pageOffset: offNeg }, 15), "3");
      assert.strictEqual(pdfSplit.resolveBookPageLabel({ pageOffset: offNeg }, 13), "1");
      const offPos = pdfSplit.computePageOffsetFromPair(1, 101);
      assert.strictEqual(offPos, 100, "PDF 1 = 書本 101 的 offset 應為 100，實際=" + offPos);
      assert.strictEqual(pdfSplit.resolveBookPageLabel({ pageOffset: offPos }, 1), "101");

      // 3) 上傳 AI 建議正例：未手動改章數 -> 自動代入建議章數，但保留原書名只存建議
      const pages = [1, 2, 3, 4, 5, 6].map((n) => ({ pageNum: n, text: "P" + n }));
      const itemAuto = {
        fileName: "raw_file",
        title: "raw_file",
        pages: pages,
        chapters: [{ index: 0, title: "Ch1" }, { index: 1, title: "Ch2" }],
        _manualChapterCountEdited: false,
      };
      const appliedAuto = uploadStaged.applyStagedAiAnalysisResult(itemAuto, {
        suggestedTitle: "牙周病學精華整理",
        suggestedChapters: 4,
        reason: "依四大主題切分",
      }, { splitFn: (ps, cnt) => Array.from({ length: cnt }, (_, i) => ({ index: i, title: "Ch" + (i + 1) })) });
      assert.strictEqual(appliedAuto.chaptersApplied, true, "未手動修改章數時應自動套用 AI 推薦章數");
      assert.strictEqual(itemAuto.chapters.length, 4, "章數應變為 4");
      assert.strictEqual(itemAuto.title, "raw_file", "書名不得被 AI 自動覆蓋");
      assert.strictEqual(itemAuto._aiSuggestedTitle, "牙周病學精華整理", "AI 建議書名須保留供點擊套用");

      // 4) 負例：已手動改章數 -> 絕不覆蓋手動章數，仍保留書名建議
      const itemManual = {
        fileName: "manual_file",
        title: "manual_file",
        pages: pages,
        chapters: [{ index: 0, title: "Ch1" }, { index: 1, title: "Ch2" }, { index: 2, title: "Ch3" }],
        exactChapterCount: 3,
        _manualChapterCountEdited: true,
      };
      const appliedManual = uploadStaged.applyStagedAiAnalysisResult(itemManual, {
        suggestedTitle: "組織學重點",
        suggestedChapters: 5,
        reason: "建議切 5 章",
      }, { splitFn: (ps, cnt) => Array.from({ length: cnt }, (_, i) => ({ index: i, title: "Ch" + (i + 1) })) });
      assert.strictEqual(appliedManual.chaptersApplied, false, "手動改過章數後絕不得覆蓋");
      assert.strictEqual(itemManual.chapters.length, 3, "手動章數 3 須完整保留");
      assert.strictEqual(itemManual._aiSuggestedTitle, "組織學重點", "書名建議仍須安全保留");
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E61. 教材庫預設最近閱讀分頁、一鍵清除不刪書與精簡 DOM 契約", async () => {
    const { api, sandbox, getEl, cleanupTimers } = createEnv();
    try {
      const libUi = sandbox.XStudy && sandbox.XStudy.libraryUi;
      assert(libUi && typeof libUi.renderLibraryView === "function", "xs.libraryUi.renderLibraryView 須存在");

      const now = Date.now();
      api.state.books = [
        { id: "e61_a", title: "解剖學", folderId: "", lastReadAt: now - 5000, chapters: [{ index: 0, title: "Ch1", status: "ready", postCount: 1 }] },
        { id: "e61_b", title: "生理學", folderId: "f_custom", lastReadAt: now - 1000, chapters: [{ index: 0, title: "Ch1", status: "ready", postCount: 1 }] },
      ];
      api.state.folders = [{ id: "f_custom", name: "基礎醫學", icon: "📁" }];
      api.state.libFolderFilter = "__recent__";

      const deps = {
        getState: () => api.state,
        escapeHtml: (s) => String(s || ""),
        getChapterCache: () => api.chapterCache,
        chKey: (b, c) => b + "__" + c,
        getGenQueue: () => [],
        getActiveGenTask: () => null,
        getFolderById: (id) => (api.state.folders || []).find((f) => f.id === id) || null,
        getFolderDisplay: (id) => id ? "基礎醫學" : "未分類",
        persistIndexOnly: () => {},
        enqueueIndexSync: () => {},
        renderLibraryView: () => {},
        openCustomDialog: () => {},
        showToast: () => {},
      };
      libUi.renderLibraryView(deps);

      const folderBarHtml = getEl("lib-folder-bar").innerHTML;
      const listHtml = getEl("library-list").innerHTML;
      assert(folderBarHtml.includes('data-fid="__recent__"') && folderBarHtml.includes("最近閱讀"), "須包含最近閱讀預設分頁");
      assert(folderBarHtml.includes('data-fid="all"') && folderBarHtml.includes("全部教材"), "須包含全部教材分頁");
      assert(folderBarHtml.includes('data-action="open-new-folder"'), "須包含尾端新建資料夾 ＋ 按鈕");
      assert(!folderBarHtml.includes('data-action="delete-folder"'), "資料夾標籤上不得再有叉叉 × 按鈕");
      assert(!listHtml.includes('id="lib-recent-books"'), "不得再有舊獨立最近閱讀橫條");
      assert(listHtml.includes('data-action="clear-recent-reads"'), "最近閱讀分頁下須顯示一鍵清除最近閱讀按鈕");

      // 靜態檢查 index.html #library-modal 已移除搜尋框、上傳鈕與冗餘資料夾管理區
      const libStart = htmlSrc.indexOf('id="library-modal"');
      const libEnd = htmlSrc.indexOf("<!-- ===", libStart + 10);
      const libSection = htmlSrc.slice(libStart, libEnd > libStart ? libEnd : libStart + 1500);
      assert(!libSection.includes('id="lib-search"'), "#library-modal 不得再包含搜尋框 #lib-search");
      assert(!libSection.includes('data-action="open-upload"'), "#library-modal 不得再包含上傳按鈕");
      assert(!libSection.includes('id="lib-folder-actions"'), "#library-modal 不得再包含冗餘資料夾管理區");

      // 正例：一鍵清除最近閱讀推進 recentDismissedAt 且不刪書
      assert.strictEqual(typeof libUi.clearAllRecentReads, "function", "須匯出 libUi.clearAllRecentReads");
      const cleared = libUi.clearAllRecentReads(deps);
      assert.strictEqual(cleared, 2, "應清除 2 本最近閱讀紀錄");
      assert.strictEqual(api.state.books.length, 2, "清除最近閱讀絕不得刪除任何書本");
      api.state.books.forEach((b) => {
        assert((Number(b.recentDismissedAt) || 0) >= Number(b.lastReadAt), "recentDismissedAt 須 >= lastReadAt");
      });

      // 負例：系統預設標籤不得視為可管理自訂資料夾
      assert.strictEqual(typeof libUi.isCustomFolderId, "function", "須匯出 libUi.isCustomFolderId");
      assert.strictEqual(libUi.isCustomFolderId("__recent__", api.state.folders), false);
      assert.strictEqual(libUi.isCustomFolderId("all", api.state.folders), false);
      assert.strictEqual(libUi.isCustomFolderId("uncategorized", api.state.folders), false);
      assert.strictEqual(libUi.isCustomFolderId("f_custom", api.state.folders), true);
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E62. 全站 AI 出題四選項均質化、反最長選項偏誤與禁反引號 Prompt 契約", async () => {
    const { sandbox, cleanupTimers } = createEnv();
    try {
      const prompts = sandbox.XStudy && sandbox.XStudy.prompts;
      assert(prompts, "XStudy.prompts 須存在");
      assert.strictEqual(typeof prompts.buildGenPostsPrompt, "function", "buildGenPostsPrompt 須存在");
      assert.strictEqual(typeof prompts.buildCoverageSupplementPrompt, "function", "buildCoverageSupplementPrompt 須存在");
      assert.strictEqual(typeof prompts.auditQuizOptionBalance, "function", "auditQuizOptionBalance 須匯出");

      const quizPromptEntries = [
        {
          name: "buildGenPostsPrompt",
          text: prompts.buildGenPostsPrompt({ title: "測試章節", rawText: "原文內容", startPage: 1, endPage: 2 }),
        },
        {
          name: "buildCoverageSupplementPrompt",
          text: prompts.buildCoverageSupplementPrompt({ title: "測試補遺", rawText: "原文內容", missingDetails: [{ page: "P.1", topic: "T", detail: "D" }] }),
        },
      ];

      quizPromptEntries.forEach((entry) => {
        const t = entry.text || "";
        assert(/長度|複雜度/.test(t) && /相當|對等|接近|相近/.test(t), entry.name + " 須要求四選項長度與複雜度大致相當");
        assert(/最長/.test(t) && /禁止|嚴禁/.test(t), entry.name + " 須禁止固定讓最長選項為正確答案");
        assert(/誘答|干擾項/.test(t) && /迷惑|張冠李戴|顛倒|秒刪/.test(t), entry.name + " 須要求錯誤誘答具真實學理迷惑性");
        assert(/反引號/.test(t) && /禁止|嚴禁/.test(t), entry.name + " 須明禁 AI 用反引號包裹專有名詞");
      });

      // 正例：正確項 60 字、三錯誤項各 10–15 字 → 必檢出最長即正確且長度偏斜
      const biased = prompts.auditQuizOptionBalance(
        [
          "這是錯誤選項一二三四五六",
          "這是非常非常詳細而且刻意寫得特別長的正確答案選項內容，裡面塞滿了各種限定條件與補充說明文字，總共有六十個字左右呢。",
          "錯誤選項二一二三四五六七八",
          "錯誤選項三一二三四五六七",
        ],
        1
      );
      assert.strictEqual(biased.isLongestCorrect, true, "正例 isLongestCorrect 須為 true，實際=" + JSON.stringify(biased));
      assert.strictEqual(biased.isLengthBiased, true, "正例 isLengthBiased 須為 true，實際=" + JSON.stringify(biased));

      // 負例：四選項皆約 28–34 字且正確項非最長 → 不應誤判偏斜
      const balanced = prompts.auditQuizOptionBalance(
        [
          "透過抑制酵素的活化位點來降低反應速率，並使表觀米氏常數隨濃度上升。",
          "經由與酵素和受質複合體結合來改變構形，導致最大反應速率與米氏常數同降。",
          "直接結合至酵素的別構調節區域並促進解離，使反應曲線維持原本的最大速率。",
          "在低受質濃度下會優先阻斷產物釋放的步驟，並於高濃度環境中完全解除抑制。",
        ],
        0
      );
      assert.strictEqual(balanced.isLengthBiased, false, "負例 isLengthBiased 須為 false，實際=" + JSON.stringify(balanced));
    } finally {
      cleanupTimers();
    }
  });

  await runTest("E63. 換密度重寫清除舊貼文與閱讀錨點、防閱讀流追加舊帖契約", async () => {
    const { api, idbMap, cleanupTimers } = createEnv();
    try {
      const bid = "e63_b";
      const book = {
        id: bid,
        title: "E63 換密度測試書",
        imageMode: "none",
        chapters: [
          { index: 0, title: "Ch0 保留章", startPage: 1, endPage: 1, status: "ready", postCount: 1, rawText: "ch0 raw" },
          { index: 1, title: "Ch1 重寫章", startPage: 2, endPage: 2, status: "ready", postCount: 2, rawText: "ch1 raw" },
        ],
      };
      api.state.books = [book];
      api.state.currentBookId = bid;
      api.state.selectedChapterIdx = 1;
      api.state.activeTab = "recommend";

      api.chapterCache[bid + "__0"] = {
        bookId: bid, index: 0, rawText: "ch0 raw",
        posts: [{ id: "e63_p0", author: "AI", handle: "@ai", text: "KEEP_CH0_POST" }],
      };
      api.chapterCache[bid + "__1"] = {
        bookId: bid, index: 1, rawText: "ch1 raw",
        posts: [
          { id: "e63_old_1", author: "AI", handle: "@ai", text: "OLD_DENSITY_POST_1" },
          { id: "e63_old_2", author: "AI", handle: "@ai", text: "OLD_DENSITY_POST_2" },
        ],
      };
      idbMap.set(bid + "__1", {
        bookId: bid, index: 1, rawText: "ch1 raw",
        posts: api.chapterCache[bid + "__1"].posts.slice(),
      });
      api.saveReadingState({
        updatedAt: Date.now(),
        activeBookId: bid,
        activeChapterIdx: 1,
        chapters: {
          [bid + "::0"]: { postId: "e63_p0", offsetY: -10, completed: false, updatedAt: Date.now() },
          [bid + "::1"]: { postId: "e63_old_2", offsetY: -120, completed: false, updatedAt: Date.now() },
        },
      });

      // 正例 A：重寫 Ch1 時清空記憶體與持久化舊貼文、清除 Ch1 閱讀錨點，且 processGenQueue 傳入 force:true + density:"D1"
      let capturedOpts = null;
      api.setMockGenerate(async (_b, idx, opts) => {
        if (idx === 1) capturedOpts = opts;
        return true;
      });
      api.handleAction("menu-regen-density", { dataset: { bookId: bid, ch: "1" } });
      api.handleAction("pick-regen-density", { dataset: { density: "D1" } });
      api.handleAction("confirm-regen-density", { dataset: { bookId: bid, ch: "1" } });

      assert.strictEqual(api.chapterCache[bid + "__1"].posts.length, 0, "正例：confirm-regen-density 須立即清空目標章記憶體 posts");
      assert.strictEqual(api.chapterCache[bid + "__1"].genDensity, "D1", "正例：confirm-regen-density 須將 genDensity 更新為 chosen");

      const rsAfter = api.loadReadingState();
      assert(!rsAfter || !rsAfter.chapters || !rsAfter.chapters[bid + "::1"], "正例：confirm-regen-density 須清除目標章節閱讀進度錨點");

      // 負例：同書 Ch0 的 posts 與閱讀進度錨點必須完好保留不被誤清
      assert.strictEqual(api.chapterCache[bid + "__0"].posts.length, 1, "負例：不得誤清同書 Ch0 的 posts");
      assert.strictEqual(api.chapterCache[bid + "__0"].posts[0].text, "KEEP_CH0_POST", "負例：Ch0 貼文內容須完好");
      assert(rsAfter && rsAfter.chapters && rsAfter.chapters[bid + "::0"] && rsAfter.chapters[bid + "::0"].postId === "e63_p0", "負例：不得誤清同書 Ch0 的閱讀錨點");

      await new Promise((r) => setTimeout(r, 40));
      const persistedCh1 = idbMap.get(bid + "__1");
      assert(persistedCh1 && Array.isArray(persistedCh1.posts) && persistedCh1.posts.length === 0, "正例：持久化儲存中的目標章舊貼文須同步清空，實際=" + JSON.stringify(persistedCh1));
      assert(capturedOpts && capturedOpts.density === "D1", "正例：佇列須傳遞 density=D1 給 generateChapterPosts");
      assert(capturedOpts && capturedOpts.force === true, "正例：佇列須傳遞 force=true 給 generateChapterPosts，以強制走完整替換而非 beforeend 追加");

      // 正例 B：目標章節正在背景生成舊密度時再次換密度重寫 → 須中止舊任務（遞增 genEpoch）並以新密度重新排隊
      const prevEpoch = api.genEpoch;
      let aborted = false;
      api.activeGenTask = { bookId: bid, chapterIdx: 1, density: "D3", retries: 0 };
      api.activeGenAbortCtrl = { abort() { aborted = true; } };
      api.genQueue = [];
      api.setMockGenerate(async () => new Promise(() => {}));
      api.handleAction("menu-regen-density", { dataset: { bookId: bid, ch: "1" } });
      api.handleAction("pick-regen-density", { dataset: { density: "D5" } });
      api.handleAction("confirm-regen-density", { dataset: { bookId: bid, ch: "1" } });
      assert(api.genEpoch > prevEpoch, "正例 B：重寫進行中章節須遞增 genEpoch 中止舊任務");
      assert.strictEqual(aborted, true, "正例 B：重寫進行中章節須呼叫 activeGenAbortCtrl.abort()");
      const pendingNew = (api.activeGenTask && api.activeGenTask.density === "D5")
        || api.genQueue.some((t) => String(t.bookId) === bid && Number(t.chapterIdx) === 1 && t.density === "D5");
      assert.strictEqual(pendingNew, true, "正例 B：中止舊任務後須以新密度 D5 重新排入佇列／執行");
    } finally {
      cleanupTimers();
    }
  });
};
