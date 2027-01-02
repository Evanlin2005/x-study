"use strict";

module.exports = async function run_arch_guards(h) {
  const {
    fs, path, vm, assert, ROOT,
    htmlSrc, appSrc, swSrc, cssSrc, geminiMdSrc, refArchMdSrc,
    getOrderedModuleScriptsFromHtml, getAllFrontendSource,
    createEnv, runTest,
  } = h;

  await runTest("C3. 三檔版號同步一致（app.js / index.html / sw.js）", async () => {
    const { api, getEl } = createEnv();
    const verNum = api.getSyncAppVerNum();
    assert(appSrc.includes('var APP_VER = "v' + verNum + '"'), "app.js APP_VER 須與 getSyncAppVerNum() 一致");
    assert.strictEqual(getEl("drawer-app-ver").textContent, "X-Study v" + verNum, "選單版號顯示須為 X-Study v" + verNum);
    assert(htmlSrc.includes("styles.css?v=" + verNum), "index.html styles.css 版號須同步");
    assert(htmlSrc.includes("app.js?v=" + verNum), "index.html app.js 版號須同步");
    assert(swSrc.includes("// sw-v" + verNum), "sw.js 版號須同步");
  });

  await runTest("C4. GEMINI.md/REF_ARCH.md 已收錄同步防呆與封版前雙問體檢護欄", async () => {
    const docSrc = geminiMdSrc + "\n" + refArchMdSrc;
    assert(docSrc.includes("雙機同步防呆"));
    assert(docSrc.includes("封版前雙問體檢"));
    assert(docSrc.includes("tests/regression.js"));
    assert(geminiMdSrc.includes("CONCEPTS.md"));
    assert(fs.existsSync(path.join(ROOT, "CONCEPTS.md")), "須存在 CONCEPTS.md");
  });

  await runTest("D4. GEMINI.md/REF_ARCH.md 已收錄全面 Pre-Mortem 與複雜任務強制拆單護欄", async () => {
    const docSrc = geminiMdSrc + "\n" + refArchMdSrc;
    assert(docSrc.includes("全面事前壓力測試（Pre-Mortem）"));
    assert(docSrc.includes("跨超過 2 個模組"));
  });

  await runTest("D8. GEMINI.md/REF_ARCH.md 含誠實與透明溝通底線 & CONCEPTS.md 達 14 條心法", async () => {
    const docSrc = geminiMdSrc + "\n" + refArchMdSrc;
    assert(docSrc.includes("誠實與透明溝通底線"), "文件須含誠實底線");
    const conceptsSrc = fs.readFileSync(path.join(ROOT, "CONCEPTS.md"), "utf8");
    assert(conceptsSrc.includes("13. **") && conceptsSrc.includes("14. **"), "CONCEPTS.md 須已收錄第 13、14 條心法");
  });

  await runTest("D12. GEMINI.md/REF_ARCH.md 已收錄封版後主動詢問補寫 .md 護欄 & CONCEPTS.md 達 16 條心法", async () => {
    const docSrc = geminiMdSrc + "\n" + refArchMdSrc;
    assert(docSrc.includes("封版後主動詢問補寫"), "文件須含封版後補寫 .md 護欄");
    const conceptsSrc = fs.readFileSync(path.join(ROOT, "CONCEPTS.md"), "utf8");
    assert(conceptsSrc.includes("15. **") && conceptsSrc.includes("16. **"));
    assert(htmlSrc.includes('id="drive-health-box"'));
  });

  await runTest("E13. 見微知著通則：app.js 全檔僅允許單一 visibilitychange 監聽器且定時續期具防重入保護", async () => {
    const appSrc = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
    const matches = appSrc.match(/addEventListener\(\s*["']visibilitychange["']/g) || [];
    assert(matches.length === 1, "app.js 只能有 1 處 visibilitychange 監聽器，實際=" + matches.length);
    assert(appSrc.includes("window._gdriveSilentRenewTimer"), "定時靜默續期應有防重入守衛 _gdriveSilentRenewTimer");
  });

  await runTest("E16. 共用按鈕生命週期引擎 runWithBusyButton：防連點、即時禁用改字、失敗必還原與 preserveTextOnFinish", async () => {
    const env = createEnv();
    const { api } = env;
    const btn = { disabled: false, textContent: "立即上載", style: { opacity: "" } };
    let releaseTask;
    const p1 = api.runWithBusyButton("test-lock", { btn, busyLabel: "上載中...", showSeconds: true }, () => new Promise((res, rej) => {
      releaseTask = () => rej(new Error("模擬網路斷線"));
    }));
    assert(btn.disabled === true && btn.style.opacity === "0.6", "執行中按鈕必須立即禁用並降透明度");
    assert(btn.textContent === "上載中... 0s", "執行中按鈕應立即切換為帶秒數狀態字，實際=" + btn.textContent);

    const dup = await api.runWithBusyButton("test-lock", { btn, busyLabel: "上載中..." }, async () => "should-not-run");
    assert(dup && dup.busy === true, "同鎖連點必須被擋下並回傳 busy: true");

    releaseTask();
    let threw = false;
    try { await p1; } catch (e) { threw = true; }
    assert(threw === true, "內部錯誤應正常拋出供呼叫端處理");
    assert(btn.disabled === false && btn.style.opacity === "" && btn.textContent === "立即上載", "即使失敗 finally 也必須 100% 還原按鈕狀態與原字");

    // 驗證 preserveTextOnFinish（例如 drive-connect 登入後由 updateCloudSettingsUI 改字，finally 不得蓋回舊字）
    const connBtn = { disabled: false, textContent: "登入 Google 同步", style: { opacity: "" } };
    await api.runWithBusyButton("test-preserve", { btn: connBtn, busyLabel: "連線登入中...", preserveTextOnFinish: true }, async () => {
      connBtn.textContent = "已連線 Google 雲端";
    });
    assert(connBtn.disabled === false && connBtn.textContent === "已連線 Google 雲端", "preserveTextOnFinish 為真時解鎖不得覆蓋新狀態文字");

    // 驗證真實 handleDrivePush 在上載失敗時仍 100% 解鎖並還原按鈕
    api.setGDriveLoggedIn(true);
    env.setMockFetch(async () => { throw new Error("模擬離線"); });
    const pushBtn = { disabled: false, textContent: "立即上載", style: { opacity: "" } };
    await api.handleDrivePush(pushBtn);
    assert(pushBtn.disabled === false && pushBtn.textContent === "立即上載", "handleDrivePush 失敗後按鈕須自動還原");
  });

  await runTest("E17. 見微知著通則：全站耗時與雲端操作函式皆必具備統一鎖定與 finally 還原防線", async () => {
    const combinedSrc = getAllFrontendSource();
    const lines = combinedSrc.split("\n");
    const requiredProtected = [
      "async function handleDriveConnect",
      "async function handleDrivePush",
      "async function handleDrivePull",
      "async function archiveHtmlToDrive",
      "async function exportJsonFull",
      "async function exportJsonLite",
      "function handleImportJsonFile",
      "async function restoreTimeMachineSnapshot",
      "async function syncDriveReadmeFile",
      "async function runDriveFolderHealthCheck",
      "async function runDriveQuickCleanup",
      "async function switchActiveDriveFolder",
      "async function trashDuplicateDriveFolder",
      "async function mergeAndTrashDuplicateDriveFolder",
      "async function commitStagedUploads",
      "async function auditChapterCoverage"
    ];
    for (const sig of requiredProtected) {
      const start = lines.findIndex((l) => l.includes(sig));
      assert(start !== -1, "找不到必查耗時函式: " + sig);
      let depth = 0, started = false, end = start;
      for (let i = start; i < lines.length; i++) {
        for (const ch of lines[i]) {
          if (ch === "{") { depth++; started = true; }
          else if (ch === "}") depth--;
        }
        end = i;
        if (started && depth === 0) break;
      }
      const body = lines.slice(start, end + 1).join("\n");
      const hasEngine = body.includes("runWithBusyButton(") || body.includes("startDriveOpProgress(");
      const hasManualGuard = body.includes("disabled =") && body.includes("finally");
      assert(hasEngine || hasManualGuard, sig + " 缺少統一耗時按鈕生命週期防線（runWithBusyButton / startDriveOpProgress / disabled+finally）");
    }
  });

  await runTest("E19. v156 斷層A/C/E通則：gen-ch跨書延遲覆蓋防呆、queue-clear-all防誤清、書櫃線性計數與零孤兒action", async () => {
    const { api, getEl, setConfirmResult, getConfirmCalls } = createEnv();

    // 1) gen-ch：跨書 ds.bookId + 延遲載入未進 chapterCache 但 ch.postCount > 0 必彈覆蓋確認
    api.state.books = [
      { id: "b1", title: "目前閱讀書", folderId: "", chapters: [{ index: 0, title: "B1第一章", postCount: 9, status: "ready" }] },
      { id: "b2", title: "他書延遲章", folderId: "", chapters: [{ index: 0, title: "B2第一章", postCount: 5, status: "ready" }] },
    ];
    api.state.currentBookId = "b1";
    const genTriggered = [];
    api.setMockGenerate(async (book, chIdx) => {
      genTriggered.push({ bookId: book.id, chIdx: Number(chIdx) });
      return false;
    });

    setConfirmResult(false);
    const c0 = getConfirmCalls();
    await api.handleAction("gen-ch", { dataset: { bookId: "b2", ch: "0" } });
    assert.strictEqual(getConfirmCalls(), c0 + 1, "未載入章節但 postCount>0 時，gen-ch 須跳覆蓋確認");
    assert.strictEqual(api.state.books[1].chapters[0].postCount, 5, "取消覆蓋後不得清零目標章 postCount");
    assert.strictEqual(api.state.books[1].chapters[0].status, "ready", "取消覆蓋後不得改動目標章 status");
    assert.strictEqual(genTriggered.length + api.genQueue.length, 0, "取消覆蓋後不得入隊或觸發生成");

    setConfirmResult(true);
    await api.handleAction("gen-ch", { dataset: { bookId: "b2", ch: "0" } });
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(getConfirmCalls(), c0 + 2, "確認覆蓋須記錄第二次 confirm");
    assert.strictEqual(api.state.books[1].chapters[0].postCount, 0, "確認覆蓋後目標書 b2 的 postCount 應歸零");
    assert.strictEqual(api.state.books[1].chapters[0].status, "pending", "確認覆蓋後目標書 b2 狀態應重置為 pending");
    assert.strictEqual(api.state.books[0].chapters[0].postCount, 9, "不得誤改目前書 b1 的 postCount");
    const hitB2 = genTriggered.some((x) => x.bookId === "b2" && x.chIdx === 0) || api.genQueue.some((x) => x.bookId === "b2" && x.chapterIdx === 0);
    assert(hitB2, "確認覆蓋後須將 ds.bookId 指定的 b2 第 0 章送入生成佇列");

    // 2) queue-clear-all：取消保留、確認清空、空佇列不彈窗
    api.genQueue = [{ bookId: "b1", chapterIdx: 0 }, { bookId: "b2", chapterIdx: 0 }];
    const qc0 = getConfirmCalls();
    setConfirmResult(false);
    await api.handleAction("queue-clear-all", { dataset: {} });
    assert.strictEqual(getConfirmCalls(), qc0 + 1, "非空佇列清空須跳確認");
    assert.strictEqual(api.genQueue.length, 2, "取消清空時佇列須完整保留");

    setConfirmResult(true);
    await api.handleAction("queue-clear-all", { dataset: {} });
    assert.strictEqual(getConfirmCalls(), qc0 + 2, "同意清空須計入確認");
    assert.strictEqual(api.genQueue.length, 0, "同意清空後佇列須歸零");

    await api.handleAction("queue-clear-all", { dataset: {} });
    assert.strictEqual(getConfirmCalls(), qc0 + 2, "空佇列再點清空不得彈出多餘確認窗");

    // 3) renderLibraryView：失效 folderId 歸未分類、佇列計數精準、且靜態無巢狀全書/全佇列掃描
    api.state.folders = [
      { id: "f1", name: "生化", icon: "🧬" },
      { id: "f2", name: "解剖", icon: "🦴" },
    ];
    api.state.books = [
      { id: "b1", title: "酵素學", folderId: "f1", chapters: [{ index: 0, title: "C1", postCount: 0, status: "pending" }] },
      { id: "b2", title: "未分類一", folderId: "", chapters: [] },
      { id: "b3", title: "失效資料夾書", folderId: "f_deleted_ghost", chapters: [] },
      { id: "b4", title: "頭頸解剖", folderId: "f2", chapters: [] },
    ];
    api.state.libFolderFilter = "all";
    api.state.libStatusFilter = "all";
    api.genQueue = [{ bookId: "b1", chapterIdx: 0 }, { bookId: "b1", chapterIdx: 1 }];
    api.renderLibraryView();
    const barHtml = getEl("lib-folder-bar").innerHTML;
    const listHtml = getEl("library-list").innerHTML;
    assert(barHtml.includes("最近閱讀"), "須包含最近閱讀分頁: " + barHtml);
    assert(barHtml.includes("全部教材 (4)"), "全部教材計數應為 4: " + barHtml);
    assert(barHtml.includes("生化 (1)") && barHtml.includes("解剖 (1)"), "自訂資料夾計數應精準為 1: " + barHtml);
    assert((listHtml.match(/未分類/g) || []).length >= 2, "空值與失效 folderId 皆應在列表顯示為未分類共 2 本: " + listHtml);
    assert(listHtml.includes("生成中"), "佇列中有任務的書卡須顯示生成中");

    // 4) 靜態通則：renderLibraryView 線性 Map 與 index.html data-action 零孤兒
    const libUiSrc = fs.readFileSync(path.join(ROOT, "js", "library_ui.js"), "utf8");
    const libStart = libUiSrc.indexOf("function renderLibraryView(");
    const nextFnMatch = libUiSrc.slice(libStart + 30).match(/\n  (?:async )?function /);
    const libEnd = nextFnMatch ? libStart + 30 + nextFnMatch.index : libUiSrc.length;
    const libBody = libUiSrc.slice(libStart, libEnd);
    assert(libBody.includes("folderCounts") && libBody.includes("queueCountByBook"), "renderLibraryView 須使用線性計數 Map");
    assert(!libBody.includes("genQueue.filter("), "renderLibraryView 不得在書卡迴圈內線性 filter genQueue");

    const combinedSrc = getAllFrontendSource();
    const htmlActions = [...new Set([...htmlSrc.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]))];
    const orphanActions = htmlActions.filter((a) => !combinedSrc.includes('"' + a + '"') && !combinedSrc.includes("'" + a + "'"));
    assert.deepStrictEqual(orphanActions, [], "index.html 出現未在前端模組或 app.js 處理的孤兒 data-action");
  });

  await runTest("E31. 無打包模組同步守門：index.html <script src=\"js/...\"> 須與磁碟檔案、sw.js 預快取及測試沙盒 100% 同步", async () => {
    const htmlMods = getOrderedModuleScriptsFromHtml();
    assert(htmlMods.includes("js/prompts.js"), "index.html 須載入 js/prompts.js");
    const appScriptPos = htmlSrc.indexOf('<script src="app.js');
    for (const mod of htmlMods) {
      assert(fs.existsSync(path.join(ROOT, mod)), "index.html 載入的模組檔案不存在: " + mod);
      const modPos = htmlSrc.indexOf(mod);
      assert(modPos >= 0 && modPos < appScriptPos, mod + " 必須在 app.js 之前載入");
    }

    const swMatch = swSrc.match(/PRECACHE_ASSETS\s*=\s*\[([\s\S]*?)\]/);
    assert(swMatch, "sw.js 須定義 PRECACHE_ASSETS 預快取清單");
    const swAssets = [...swMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1].split("?")[0].replace(/^\.\//, ""));
    for (const mod of htmlMods) {
      assert(swAssets.includes(mod), "sw.js PRECACHE_ASSETS 漏列模組: " + mod);
    }

    const diskMods = fs.existsSync(path.join(ROOT, "js"))
      ? fs.readdirSync(path.join(ROOT, "js")).filter((f) => f.endsWith(".js")).map((f) => "js/" + f)
      : [];
    for (const dm of diskMods) {
      assert(htmlMods.includes(dm), "js/ 目錄存在未於 index.html 載入的孤立模組: " + dm);
    }

    const env = createEnv();
    assert(env.sandbox.XStudy && env.sandbox.XStudy.prompts, "createEnv 沙盒須成功載入 XStudy.prompts");
    assert(env.sandbox.XStudy.pdfSplit, "createEnv 沙盒須成功載入 XStudy.pdfSplit");
    const xp = env.sandbox.XStudy.prompts;
    assert.strictEqual(xp.normalizeGenDensity("d4"), "D4", "XStudy.prompts.normalizeGenDensity 須正常正規化");
    assert.strictEqual(xp.normalizeGenDensity("invalid"), "D3", "XStudy.prompts.normalizeGenDensity 無效值須退回 D3");
    assert(xp.buildGenPostsSchema().required.includes("posts"), "buildGenPostsSchema 須回傳有效 Schema");
    assert(xp.buildGenPostsPrompt({ title: "測試章", rawText: "內容", density: "D4" }).includes("D4"), "buildGenPostsPrompt 須包含密度設定");
    assert(xp.buildAuditCoverageSchema().required.includes("missingDetails"), "buildAuditCoverageSchema 須含 missingDetails");
    assert(xp.buildAiSplitSchema().required.includes("chapters"), "buildAiSplitSchema 須含 chapters");
    assert(!appSrc.includes('shortLabel: "D1 詳解"'), "app.js 不得保留雙份 GEN_DENSITY_PRESETS 定義");

    const xpdf = env.sandbox.XStudy.pdfSplit;
    assert.strictEqual(xpdf.stripTocLines("第一章 .... 12\n正文內容"), "正文內容", "XStudy.pdfSplit.stripTocLines 須過濾目錄點線");
    const mockPages4B = [
      { pageNum: 1, text: "Ch.1 基礎\n第一頁內容足夠長度測試", lines: ["Ch.1 基礎", "第一頁內容足夠長度測試"] },
      { pageNum: 2, text: "第二頁內容接續", lines: ["第二頁內容接續"] },
      { pageNum: 3, text: "Ch.2 進階\n第三頁內容", lines: ["Ch.2 進階", "第三頁內容"] },
    ];
    const det4B = xpdf.detectChaptersFromPages(mockPages4B, [], 2);
    assert(det4B.length >= 1 && det4B[0].rawText.includes("=== [PAGE 1] ==="), "XStudy.pdfSplit.detectChaptersFromPages 須正確切章並保留頁碼");
    const ex4B = xpdf.splitPagesIntoExactChapters(mockPages4B, 2);
    assert.strictEqual(ex4B.length, 2, "XStudy.pdfSplit.splitPagesIntoExactChapters 須精準切出 2 章");
    assert.strictEqual(ex4B[0].startPage, 1, "首章起頁須為 1");
    assert.strictEqual(ex4B[1].endPage, 3, "末章訖頁須為 3");

    assert(env.sandbox.XStudy.postRender, "createEnv 沙盒須成功載入 XStudy.postRender");
    const xpr = env.sandbox.XStudy.postRender;
    assert.strictEqual(xpr.fixMathExpr("sqrt{x} + alpha"), "\\sqrt{x} + \\alpha", "fixMathExpr 須補齊根號與希臘字母反斜線");
    const rendered4C = xpr.renderHighlightText("重點 $能量 E = mc^2$ <script>alert(1)</script> <strong>安全</strong>");
    assert(rendered4C.includes("能量 E = mc^2"), "renderHighlightText 須保留含中文行內公式");
    assert(!rendered4C.includes("<script>"), "renderHighlightText 須跳脫 XSS <script> 標籤");
    assert(rendered4C.includes("<strong>安全</strong>"), "renderHighlightText 須保留白名單 <strong> 標籤");

    const haStart = appSrc.indexOf("async function handleAction(action, btn)");
    const haNext = appSrc.slice(haStart + 40).match(/\n  (?:async )?function /);
    const haBody = appSrc.slice(haStart, haNext ? haStart + 40 + haNext.index : appSrc.length);
    assert(appSrc.includes("ACTION_HANDLERS"), "app.js 須具備 ACTION_HANDLERS 分領域查表");
    assert((haBody.match(/else if/g) || []).length === 0, "handleAction 主體不得再殘留 else if 條件鏈");

    assert(env.sandbox.XStudy.queueUi, "createEnv 沙盒須成功載入 XStudy.queueUi");
    const xq = env.sandbox.XStudy.queueUi;
    assert.strictEqual(xq.formatDurationShort(65000), "約 1 分 5 秒", "formatDurationShort 須正確格式化分秒");
    const est4E = xq.estimateWaitForTarget("b1", 1, {
      books: [{ id: "b1", chapters: [{ index: 0 }, { index: 1 }] }],
      activeGenTask: { bookId: "b1", chapterIdx: 0 },
      genQueue: [{ bookId: "b1", chapterIdx: 1 }],
      activeGenStartedAt: Date.now() - 2000,
      estimateChapterMs: () => 20000,
      getActiveModelId: () => "gemini-3.8-flash",
      getModelDefaultStats: () => ({ firstPostMs: 6000, samples: 0 }),
    });
    assert(est4E.isQueuedTarget === true && est4E.aheadCount === 1 && est4E.fullRemainingMs > 0, "estimateWaitForTarget 須依 deps 正確計算排隊剩餘時間");

    const expectedVer = String(env.api.getSyncAppVerNum());
    const swVerMatch = swSrc.match(/^\/\/\s*sw-v(\d+)/m);
    assert(swVerMatch && swVerMatch[1] === expectedVer, "sw.js sw-vXXX 版號須與 getSyncAppVerNum() 一致，預期 v" + expectedVer);
    const verTargets = ["styles.css", "app.js", ...htmlMods];
    for (const asset of verTargets) {
      const escaped = asset.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const m = htmlSrc.match(new RegExp('(?:href|src)="' + escaped + '(?:\\?v=(\\d+))?"'));
      assert(m, "index.html 找不到資源引用: " + asset);
      assert.strictEqual(m[1], expectedVer, "index.html 資源 " + asset + " 版號須為 ?v=" + expectedVer + "，實際: " + (m[1] ? "?v=" + m[1] : "缺少 ?v="));
    }

    assert(env.sandbox.XStudy.geminiClient, "createEnv 沙盒須成功載入 XStudy.geminiClient");
    const xg = env.sandbox.XStudy.geminiClient;
    assert.strictEqual(xg.redactGenSecret("err key=AIzaSyTest123&x=1"), "err key=***KEY***&x=1", "redactGenSecret 須遮蔽 API Key");
    const timeoutErr = xg.normalizeRequestError(new Error("abort"), true);
    assert.strictEqual(timeoutErr.timedOut, true, "normalizeRequestError 逾時須標記 timedOut=true");
    assert.strictEqual(timeoutErr.status, 504, "normalizeRequestError 逾時狀態碼須為 504");
    assert.strictEqual(xg.classifyGenError(timeoutErr, 504).code, "SERVER_OR_TIMEOUT", "classifyGenError 須正確分類逾時");
    assert.strictEqual(xg.classifyGenError({ code: "MISSING_CHAPTER_DATA" }).pauseQueue, true, "classifyGenError 缺原文須暫停佇列");
    assert.strictEqual(xg.classifyGenError(new Error("HTTP 429"), 429).retryable, true, "classifyGenError 429 須標記可重試");

    assert(env.sandbox.XStudy.lightbox, "createEnv 沙盒須成功載入 XStudy.lightbox");
    const xlb = env.sandbox.XStudy.lightbox;
    assert.strictEqual(xlb.clampPanValue(250, 120), 120, "clampPanValue 須限制正方向平移上限");
    assert.strictEqual(xlb.clampPanValue(-250, 120), -120, "clampPanValue 須限制負方向平移上限");
    assert.strictEqual(xlb.isZoomedScale(1.01), false, "isZoomedScale(1.01) 須視為未放大");
    assert.strictEqual(xlb.isZoomedScale(1.5), true, "isZoomedScale(1.5) 須視為已放大");

    assert(env.sandbox.XStudy.quizReels, "createEnv 沙盒須成功載入 XStudy.quizReels");
    const xqr = env.sandbox.XStudy.quizReels;
    assert.strictEqual(xqr.parseAnswerIndex("B"), 1, "parseAnswerIndex('B') 須回傳 1");
    assert.strictEqual(xqr.parseAnswerIndex("2"), 2, "parseAnswerIndex('2') 須回傳 2");
    assert.strictEqual(xqr.parseAnswerIndex("bad"), 0, "parseAnswerIndex 無效值須回傳 0");
    const reelsHtml = xqr.createReelsInlineHTML(
      { id: "p_t", chapter: "第一章", quizzes: [{ q: "題目", opts: ["甲", "乙"], ans: "B", exp: "詳解" }] },
      0,
      { getState: () => ({ quizResults: {} }), escapeHtml: (s) => s, renderHighlightText: (s) => s }
    );
    assert(reelsHtml.includes('data-action="reels-answer"') && reelsHtml.includes("第一章"), "createReelsInlineHTML 須渲染測驗選項與章節");

    assert(env.sandbox.XStudy.uploadStaged, "createEnv 沙盒須成功載入 XStudy.uploadStaged");
    const xus = env.sandbox.XStudy.uploadStaged;
    const mockStaged = [{ fileName: "A.pdf" }, { fileName: "B.pdf" }, { fileName: "C.pdf" }];
    let toastMsg = "";
    assert.strictEqual(
      xus.reorderStagedUploads(2, 0, { getStagedUploads: () => mockStaged, skipRender: true, showToast: (m) => { toastMsg = m; } }),
      true,
      "reorderStagedUploads 合法搬移須回傳 true"
    );
    assert.strictEqual(mockStaged[0].fileName, "C.pdf", "置頂後第 1 本須為 C.pdf");
    assert(toastMsg.includes("優先閱讀"), "置頂後須提示優先閱讀");
    assert.strictEqual(xus.reorderStagedUploads(0, 0, { getStagedUploads: () => mockStaged, skipRender: true }), false, "同索引搬移須回傳 false");
    assert.strictEqual(xus.reorderStagedUploads(-1, 1, { getStagedUploads: () => mockStaged, skipRender: true }), false, "越界搬移須回傳 false");
  });

  await runTest("E32. 全域暫態集中管理守門：XStudy.runtime 雙向代理、resetOnBookSwitch 不清 bootGuards、resetAllTransient 清暫態保守衛", async () => {
    const htmlMods = getOrderedModuleScriptsFromHtml();
    assert.strictEqual(htmlMods[0], "js/runtime.js", "js/runtime.js 必須排在所有 js/*.js 第一位載入");

    const env = createEnv();
    const rt = env.sandbox.XStudy && env.sandbox.XStudy.runtime;
    assert(rt, "createEnv 沙盒須成功載入 XStudy.runtime");
    assert.strictEqual(rt.BOOT_GUARD_KEYS.length + rt.TRANSIENT_KEYS.length, 41, "runtime 須完整收斂 41 個全域鍵");

    // 雙向同步驗證
    env.sandbox._preserveScrollOnce = true;
    assert.strictEqual(rt.transient._preserveScrollOnce, true, "寫入 window._preserveScrollOnce 須同步至 runtime.transient");
    const mockSet = new Set(["d1"]);
    rt.transient._deepGeneratingIds = mockSet;
    assert.strictEqual(env.sandbox._deepGeneratingIds, mockSet, "寫入 runtime.transient._deepGeneratingIds 須同步回 window");

    // bootGuards 保護驗證
    env.sandbox._hasGlobalAutoScrollListener = true;
    env.sandbox._lastRoundKey = "b1__0";
    env.sandbox._userClickedGoToTop = true;
    rt.resetOnBookSwitch();
    assert.strictEqual(rt.transient._preserveScrollOnce, false, "resetOnBookSwitch 須清除 _preserveScrollOnce");
    assert.strictEqual(rt.transient._lastRoundKey, null, "resetOnBookSwitch 須清除 _lastRoundKey");
    assert.strictEqual(rt.transient._userClickedGoToTop, false, "resetOnBookSwitch 須清除 _userClickedGoToTop");
    assert.strictEqual(env.sandbox._hasGlobalAutoScrollListener, true, "resetOnBookSwitch 絕不可清除 bootGuards._hasGlobalAutoScrollListener");
    assert.strictEqual(env.sandbox._deepGeneratingIds, mockSet, "resetOnBookSwitch 不應誤清背景深讀集合 _deepGeneratingIds");

    // resetAllTransient 驗證
    env.sandbox.__xstudyResetting = true;
    rt.resetAllTransient({ preserveResetting: true });
    assert.strictEqual(env.sandbox.__xstudyResetting, true, "preserveResetting:true 須保留 __xstudyResetting");
    assert.strictEqual(env.sandbox._deepGeneratingIds, undefined, "resetAllTransient 須清空 _deepGeneratingIds");
    assert.strictEqual(env.sandbox._hasGlobalAutoScrollListener, true, "resetAllTransient 絕不可清除 bootGuards");
    rt.resetAllTransient();
    assert.strictEqual(env.sandbox.__xstudyResetting, false, "resetAllTransient 預設須歸零 __xstudyResetting");
  });

  await runTest("6A. XStudy.uiKit 掛載、ICONS 單色線條 SVG 無裝飾 Emoji 與 runWithBusyButton 防重入解鎖", async () => {
    const env = createEnv();
    const uiKit = env.sandbox.XStudy && env.sandbox.XStudy.uiKit;
    assert(uiKit, "createEnv 沙盒須成功載入 XStudy.uiKit");
    assert(typeof uiKit.showToast === "function", "uiKit.showToast 須為函式");
    assert(typeof uiKit.runWithBusyButton === "function", "uiKit.runWithBusyButton 須為函式");
    assert(typeof uiKit.startDriveOpProgress === "function", "uiKit.startDriveOpProgress 須為函式");
    assert(typeof uiKit.positionPopoverMenu === "function", "uiKit.positionPopoverMenu 須為函式");
    assert(typeof uiKit.closePopoverMenu === "function", "uiKit.closePopoverMenu 須為函式");

    const iconKeys = Object.keys(uiKit.ICONS || {});
    assert(iconKeys.length >= 10, "uiKit.ICONS 須至少收錄 10 個共用圖示，實際=" + iconKeys.length);
    for (const k of iconKeys) {
      const svg = uiKit.ICONS[k];
      assert(typeof svg === "string" && svg.startsWith("<svg") && svg.endsWith("</svg>"), "圖示 " + k + " 必須為有效 <svg>...</svg>");
      assert(!/[\p{Extended_Pictographic}\uFE0F\u200D]/u.test(svg), "圖示 " + k + " 不可含裝飾 Emoji");
    }

    const btn = { disabled: false, textContent: "測試執行", style: { opacity: "" } };
    let rejectTask;
    const p1 = uiKit.runWithBusyButton("uikit-lock", { btn, busyLabel: "進行中...", showSeconds: false }, () => new Promise((_, rej) => {
      rejectTask = () => rej(new Error("boom"));
    }));
    assert.strictEqual(btn.disabled, true, "執行中按鈕須立即禁用");
    const dup = await uiKit.runWithBusyButton("uikit-lock", { btn, busyLabel: "進行中..." }, async () => "bad");
    assert.strictEqual(dup && dup.busy, true, "同鎖重入必須被阻擋");
    rejectTask();
    let caught = false;
    try { await p1; } catch (e) { caught = true; }
    assert.strictEqual(caught, true, "任務異常應照常向外拋出");
    assert.strictEqual(btn.disabled, false, "異常後 finally 須強制解除禁用");
    assert.strictEqual(btn.textContent, "測試執行", "異常後 finally 須還原按鈕文字");
  });

  await runTest("6B. XStudy.libraryUi 掛載、computeBookChapterStats 非連續章節線性統計", async () => {
    const env = createEnv();
    const libUi = env.sandbox.XStudy && env.sandbox.XStudy.libraryUi;
    assert(libUi, "createEnv 沙盒須成功載入 XStudy.libraryUi");
    assert(typeof libUi.renderLibraryView === "function", "libraryUi.renderLibraryView 須為函式");
    assert(typeof libUi.bindLibraryDragToFolder === "function", "libraryUi.bindLibraryDragToFolder 須為函式");
    assert(typeof libUi.moveBookToFolder === "function", "libraryUi.moveBookToFolder 須為函式");
    assert(typeof libUi.openNewFolderDialog === "function", "libraryUi.openNewFolderDialog 須為函式");
    assert(typeof libUi.openRenameBookDialog === "function", "libraryUi.openRenameBookDialog 須為函式");
    assert(typeof libUi.openRenameFolderDialog === "function", "libraryUi.openRenameFolderDialog 須為函式");
    assert(typeof libUi.openDeleteFolderDialog === "function", "libraryUi.openDeleteFolderDialog 須為函式");
    assert(typeof libUi.openMoveBookDialog === "function", "libraryUi.openMoveBookDialog 須為函式");

    const sampleBook = {
      id: "b_gap",
      chapters: [
        { index: 2, status: "ready", postCount: 4 },
        { index: 5, status: "pending", postCount: 0 }
      ]
    };
    const cache = { "b_gap__2": { posts: [{}, {}, {}, {}, {}] } };
    const stats = libUi.computeBookChapterStats(sampleBook, cache, (bid, idx) => bid + "__" + idx);
    assert.strictEqual(stats.totalCh, 2, "總章數須為 2");
    assert.strictEqual(stats.readyCount, 1, "已就緒章數須為 1");
    assert.strictEqual(stats.totalTweets, 5, "貼文總數須優先取 cache.posts.length");
  });

  await runTest("6C. XStudy.chaptersUi 掛載與跳號教材 [2,5] 渲染安全（不混用陣列位置與真實 index）", async () => {
    const env = createEnv();
    const chUi = env.sandbox.XStudy && env.sandbox.XStudy.chaptersUi;
    assert(chUi, "createEnv 沙盒須成功載入 XStudy.chaptersUi");
    assert(typeof chUi.renderChaptersTab === "function", "chaptersUi.renderChaptersTab 須為函式");
    assert(typeof chUi.openRenameChapterDialog === "function", "chaptersUi.openRenameChapterDialog 須為函式");
    assert(typeof chUi.openChapterPopoverMenu === "function", "chaptersUi.openChapterPopoverMenu 須為函式");
    assert(typeof chUi.openCoverageAuditDialog === "function", "chaptersUi.openCoverageAuditDialog 須為函式");
    assert(typeof chUi.openChapterOmittedDialog === "function", "chaptersUi.openChapterOmittedDialog 須為函式");
    assert(typeof chUi.openRegenDensityDialog === "function", "chaptersUi.openRegenDensityDialog 須為函式");
    assert(typeof chUi.openChapterResplitModal === "function", "chaptersUi.openChapterResplitModal 須為函式");

    const { api, getEl } = env;
    api.state.books = [{
      id: "b_gap_6c",
      title: "跳號測試書",
      chapters: [
        { index: 2, title: "跳號章二", status: "ready", postCount: 3 },
        { index: 5, title: "跳號章五", status: "ready", postCount: 7 },
      ]
    }];
    api.state.currentBookId = "b_gap_6c";
    api.state.selectedChapterIdx = 5;
    api.renderChaptersTab();
    const html = getEl("feed-container").innerHTML;
    assert(html.includes('data-ch="2"') && html.includes('data-ch="5"'), "章節列表必須保留真實 data-ch=2 與 data-ch=5");
    assert(!html.includes('data-ch="0"') && !html.includes('data-ch="1"'), "嚴禁將陣列位置 0/1 誤寫為 data-ch");
    assert(html.includes("跳號章五") && html.includes("data-active-chapter=\"true\""), "目前閱讀中章節必須標記 data-active-chapter");
  });

  await runTest("E33. 全模組靜態紅線守門（app.js + 全部 js/*.js）：單一 visibilitychange、IIFE、1A 禁用紫色/裝飾 Emoji 與 localStorage 禁寫大型鍵", async () => {
    const modFiles = getOrderedModuleScriptsFromHtml();
    assert(modFiles.length >= 12, "須載入至少 12 支 js/*.js 模組，實際=" + modFiles.length);
    const modContents = modFiles.map((f) => ({ file: f, src: fs.readFileSync(path.join(ROOT, f), "utf8") }));
    const allFiles = [...modContents, { file: "app.js", src: appSrc }];

    // 1) 全站僅允許 1 處 visibilitychange 監聽器註冊
    let visCount = 0;
    const visHits = [];
    for (const f of allFiles) {
      const m = f.src.match(/addEventListener\(\s*["']visibilitychange["']/g) || [];
      if (m.length) { visCount += m.length; visHits.push(f.file + ":" + m.length); }
    }
    assert.strictEqual(visCount, 1, "全站僅允許 1 處 visibilitychange 監聽器，實際=" + visCount + " (" + visHits.join(", ") + ")");

    // 2) 所有 js/*.js 皆須符合 IIFE 封裝、禁頂層裸宣告與 ESM import/export
    for (const f of modContents) {
      const trimmed = f.src.trim();
      assert(/^\(\s*function\s*\(\s*global\s*\)\s*\{/.test(trimmed), f.file + " 必須以 (function (global) { 開頭");
      assert(/\}\s*\)\s*\(\s*globalThis\s*\)\s*;?$/.test(trimmed), f.file + " 必須以 })(globalThis); 結尾");
      const hasBareTopDecl = trimmed.split("\n").some((l) => /^(?:const|let|var|import|export)\s+/.test(l));
      assert(!hasBareTopDecl, f.file + " 嚴禁出現頂層裸 const/let/var/import/export");
      const hasEsm = /\bexport\s+(?:default|const|let|var|function|class|\{)|\bimport\s+[^(\n]+from\s+["']/.test(trimmed);
      assert(!hasEsm, f.file + " 嚴禁使用 ESM import/export 語法");
    }

    // 3) 1A 視覺底線：禁紫色系色碼（涵蓋 app.js + 所有 js/*.js）
    const purpleRe = /#(?:7c3aed|8b5cf6|a855f7|9333ea|6d28d9|5b21b6|c084fc|d8b4fe|a78bfa|7e22ce|6b21a8|581c87)\b/i;
    for (const f of allFiles) {
      assert(!purpleRe.test(f.src), f.file + " 不得新增紫色系色碼（違反 1A 視覺底線）");
    }

    // 4) 1A 視覺底線：UI 模組禁止新增裝飾性 Emoji（保留頭像/資料夾圖示/showToast 正規分類式/indexOf("🖼️") 等白名單）
    const bannedUiEmojiRe = /[⚠️✅⏳📋🔄💡✨🔥⚡📌]/u;
    for (const f of modContents) {
      if (f.file === "js/ui_kit.js") continue; // showToast 內建正規分類式白名單
      if (f.file === "js/prompts.js") continue; // AI prompt 文字規格
      const stripped = f.src
        .replace(/const\s+FALLBACK_EMOJIS\s*=\s*\[[^\]]*\];/g, "")
        .replace(/indexOf\(["']🖼️["']\)/g, "")
        .replace(/\/[^\n]*?\/[gimsuy]*/g, "");
      assert(!bannedUiEmojiRe.test(stripped), f.file + " 不得含 UI 裝飾性 Emoji");
    }

    // 5) 全站禁止任何新模組將 books_v3 / profile_v3 寫入 localStorage
    const badLsWriteRe = /localStorage\.setItem\([^)]*(?:books_v3|profile_v3)/;
    for (const f of allFiles) {
      assert(!badLsWriteRe.test(f.src), f.file + " 嚴禁將 books_v3 / profile_v3 寫入 localStorage");
    }
  });

  await runTest("E34. 全站 AI 互動防連點與 API Key 統一反向守門：全部 callGemini* 呼叫點必受鎖保護且禁散落裸 state.customApiKey 判空", async () => {
    const modFiles = getOrderedModuleScriptsFromHtml();
    const scanFiles = [
      { file: "app.js", src: appSrc },
      ...modFiles
        .filter((f) => f !== "js/gemini_client.js")
        .map((f) => ({ file: f, src: fs.readFileSync(path.join(ROOT, f), "utf8") })),
    ];

    const callRe = /\b(?:callGeminiJSON|callGeminiPostsStream)\s*\(/g;
    let totalCalls = 0;
    const unprotected = [];
    const whitelistSnippets = ["pregenNextChapterDeep", "Pregen Gemini API failed"];

    for (const f of scanFiles) {
      const lines = f.src.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const ln = lines[i];
        if (/^\s*(?:async\s+)?function\s+callGemini/.test(ln)) continue;
        if (ln.includes("globalThis.XStudy.geminiClient.callGemini")) continue;
        if (!callRe.test(ln)) { callRe.lastIndex = 0; continue; }
        callRe.lastIndex = 0;
        totalCalls++;
        const ctxStart = Math.max(0, i - 320);
        const ctxEnd = Math.min(lines.length, i + 40);
        const ctx = lines.slice(ctxStart, ctxEnd).join("\n");
        const isGuarded =
          ctx.includes("runWithBusyButton(") ||
          ctx.includes("resplittingBookIds") ||
          ctx.includes("resplitAbortCtrl") ||
          ctx.includes("aiSplittingBookIds") ||
          ctx.includes("runBackgroundAiSplitForBook") ||
          ctx.includes("activeGenTask") ||
          ctx.includes("__activeCoverageAuditTask") ||
          ctx.includes("processGenQueue") ||
          ctx.includes("generateChapterPosts") ||
          whitelistSnippets.some((w) => ctx.includes(w));
        if (!isGuarded) {
          unprotected.push(f.file + ":" + (i + 1) + " -> " + ln.trim());
        }
      }
    }
    assert(totalCalls >= 5, "應至少掃描到 5 處 callGemini* 呼叫點，實際=" + totalCalls);
    assert.deepStrictEqual(unprotected, [], "發現未受鎖保護的 callGemini* 呼叫點: " + unprotected.join(" | "));

    // 反向掃描散落的裸 state.customApiKey && state.customApiKey.trim() 判空（應一律改走 getEffectiveApiKey()）
    const bareKeyChecks = [];
    const bareKeyRe = /state\.customApiKey\s*&&\s*state\.customApiKey\.trim\(\)|!\s*state\.customApiKey\s*\|\|\s*!\s*state\.customApiKey\.trim\(\)/;
    for (const f of scanFiles) {
      const lines = f.src.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (bareKeyRe.test(lines[i])) {
          bareKeyChecks.push(f.file + ":" + (i + 1) + " -> " + lines[i].trim());
        }
      }
    }
    assert.deepStrictEqual(bareKeyChecks, [], "發現未統一改走 getEffectiveApiKey() 的裸 state.customApiKey 判空: " + bareKeyChecks.join(" | "));
  });

  await runTest("E45. 禁止 Playwright 測試在 page.evaluate 內偷點隱藏／未授權元素守門", async () => {
    const targetFiles = [
      "tests/ui_stress.js",
      "tests/cloud_sync_stress.js",
      "tests/ui_quirks_stress.js"
    ];
    const bannedActions = [
      "copy-sync-package",
      "paste-sync-package",
      "confirm-restore-package"
    ];
    const MAX_ALLOW_DOM_CLICK = 9;
    const ruleAHits = [];
    const ruleBHits = [];
    let allowCount = 0;

    for (const rel of targetFiles) {
      const fullPath = path.join(process.cwd(), rel);
      const lines = fs.readFileSync(fullPath, "utf8").split(/\r?\n/);
      let inEval = false;
      let parenDepth = 0;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const ln = i + 1;

        for (const banned of bannedActions) {
          if (line.includes(banned)) {
            ruleAHits.push(rel + ":" + ln + " (" + banned + ") -> " + line.trim());
          }
        }

        const hasAllow = /\/\/\s*allow-dom-click:\s*\S+/.test(line);
        if (hasAllow) allowCount++;

        const checkLineForClick = () => {
          if (/\.click\s*\(/.test(line) && !hasAllow) {
            ruleBHits.push(rel + ":" + ln + " -> " + line.trim());
          }
        };

        const updateDepth = (text, startIdx) => {
          let inStr = null;
          for (let j = startIdx; j < text.length; j++) {
            const ch = text[j];
            if (inStr) {
              if (ch === "\\") { j++; continue; }
              if (ch === inStr) inStr = null;
              continue;
            }
            if (ch === "/" && text[j + 1] === "/") break;
            if (ch === "'" || ch === '"' || ch === "`") { inStr = ch; continue; }
            if (ch === "(") parenDepth++;
            else if (ch === ")") {
              parenDepth--;
              if (parenDepth <= 0) {
                inEval = false;
                parenDepth = 0;
                break;
              }
            }
          }
        };

        if (!inEval) {
          const m = line.match(/\.evaluate\s*\(/);
          if (m) {
            inEval = true;
            parenDepth = 0;
            checkLineForClick();
            updateDepth(line, m.index + m[0].length - 1);
          }
        } else {
          checkLineForClick();
          updateDepth(line, 0);
        }
      }
    }

    assert.deepStrictEqual(ruleAHits, [], "規則 A 違反（殘留舊連線包 action）: " + ruleAHits.join(" | "));
    assert.deepStrictEqual(ruleBHits, [], "規則 B 違反（page.evaluate 內未標註 allow-dom-click 的 .click()）: " + ruleBHits.join(" | "));
    assert(
      allowCount <= MAX_ALLOW_DOM_CLICK,
      "規則 C 違反（allow-dom-click 棘輪上限鎖超標）：實際=" + allowCount + "，上限=" + MAX_ALLOW_DOM_CLICK
    );
  });

  await runTest("E46. 文件瘦身與行數防膨脹守門", async () => {
    const geminiPath = path.join(ROOT, "GEMINI.md");
    const refArchPath = path.join(ROOT, "REF_ARCH.md");
    const conceptsPath = path.join(ROOT, "CONCEPTS.md");
    const failures = [];

    if (!fs.existsSync(geminiPath)) {
      failures.push("缺少 GEMINI.md");
    } else {
      const gSrc = fs.readFileSync(geminiPath, "utf8");
      const gLines = gSrc.split(/\r?\n/).length;
      if (gLines > 80) {
        failures.push("GEMINI.md 行數超標：" + gLines + " 行（上限 80）");
      }
      for (const anchor of ["Red-First", "REF_ARCH.md", "CONCEPTS.md", "v164", "npm run verify"]) {
        if (!gSrc.includes(anchor)) {
          failures.push("GEMINI.md 缺少關鍵錨點: " + anchor);
        }
      }
    }

    if (!fs.existsSync(refArchPath)) {
      failures.push("缺少 REF_ARCH.md");
    } else {
      const rSrc = fs.readFileSync(refArchPath, "utf8");
      const rLines = rSrc.split(/\r?\n/).length;
      if (rLines < 40) {
        failures.push("REF_ARCH.md 行數過短：" + rLines + " 行（下限 40）");
      }
      for (const anchor of ["renderHighlightText", "autoSync", "baselineY = 80", "120000ms", "10,000,000", "Top 5"]) {
        if (!rSrc.includes(anchor)) {
          failures.push("REF_ARCH.md 缺少關鍵紅線錨點: " + anchor);
        }
      }
    }

    if (!fs.existsSync(conceptsPath)) {
      failures.push("缺少 CONCEPTS.md");
    } else {
      const cSrc = fs.readFileSync(conceptsPath, "utf8");
      const itemCount = cSrc.split(/\r?\n/).filter((l) => /^\d+\.\s+\*\*/.test(l)).length;
      if (itemCount > 18) {
        failures.push("CONCEPTS.md 條目數超標：" + itemCount + " 條（上限 18）");
      }
    }

    assert.deepStrictEqual(failures, [], "E46 文件守門失敗: " + failures.join(" | "));
  });

  await runTest("E55. 高風險連動檢查矩陣自動守門", async () => {
    const appPath = path.join(ROOT, "app.js");
    const appCode = fs.readFileSync(appPath, "utf8");
    const queueUiCode = fs.readFileSync(path.join(ROOT, "js", "queue_ui.js"), "utf8");
    const chaptersUiCode = fs.readFileSync(path.join(ROOT, "js", "chapters_ui.js"), "utf8");
    const failures = [];

    // 1) 背景佇列清理連動守門
    const extractFnBlock = (src, sig) => {
      const start = src.indexOf(sig);
      if (start < 0) return "";
      const nextAsync = src.indexOf("\n  async function ", start + sig.length);
      const nextFn = src.indexOf("\n  function ", start + sig.length);
      const ends = [nextAsync, nextFn].filter((n) => n > start);
      const end = ends.length ? Math.min(...ends) : start + 4000;
      return src.slice(start, Math.min(end, start + 6000));
    };
    const delBookBlock = extractFnBlock(appCode, "async function deleteBookCompletely(");
    const resetAllBlock = extractFnBlock(appCode, "async function confirmResetAll(");
    if (!delBookBlock || (!delBookBlock.includes("genQueue") && !delBookBlock.includes("stopBookGeneration")) || !delBookBlock.includes("coverageTaskQueue")) {
      failures.push("deleteBookCompletely 須同步清理 genQueue（或 stopBookGeneration）與 coverageTaskQueue");
    }
    if (!resetAllBlock || (!resetAllBlock.includes("genQueue") && !resetAllBlock.includes("stopAllGeneration")) || !resetAllBlock.includes("coverageTaskQueue")) {
      failures.push("confirmResetAll 須同步清理 genQueue（或 stopAllGeneration）與 coverageTaskQueue");
    }
    if (!queueUiCode.includes("coverageTaskQueue") && !queueUiCode.includes("getCoverageTaskQueue")) {
      failures.push("js/queue_ui.js 須顯示覆蓋率／補遺佇列");
    }
    if (!queueUiCode.includes("abort-coverage-audit") && !queueUiCode.includes("clear-coverage-queue")) {
      failures.push("js/queue_ui.js 須提供覆蓋率佇列中止／清除動作");
    }

    // 2) 雲端書本／章節選填欄位合併連動守門
    const mergeBookBlock = extractFnBlock(appCode, "function mergeBookMetaForCloud(");
    for (const k of ["lastReadAt", "recentDismissedAt", "pageOffset", "pageLabels", "detectedPageOffset", "figureIndex"]) {
      if (!mergeBookBlock.includes(k)) failures.push("mergeBookMetaForCloud 缺少欄位: " + k);
    }
    const mergeChBlock = extractFnBlock(appCode, "function mergeChapterDataForCloud(");
    for (const k of ["pageImages", "rawText", "posts", "coverageAudit"]) {
      if (!mergeChBlock.includes(k)) failures.push("mergeChapterDataForCloud 缺少欄位: " + k);
    }

    // 3) 對話框統一入口守門（棘輪鎖：禁新增原生 confirm/prompt，歷史存量只准減不准增）
    const openDlgBlock = extractFnBlock(appCode, "function openCustomDialog(");
    if (!openDlgBlock.includes("dialog-close-x") || !openDlgBlock.includes("backdropDismiss")) {
      failures.push("openCustomDialog 須內建 dialog-close-x 與 backdropDismiss");
    }
    const MAX_NATIVE_DIALOG_CALLS = 23;
    const jsDir = path.join(ROOT, "js");
    const scanFiles = [appPath].concat(
      fs.readdirSync(jsDir).filter((f) => f.endsWith(".js")).map((f) => path.join(jsDir, f))
    );
    const nativeHits = [];
    for (const fp of scanFiles) {
      const lines = fs.readFileSync(fp, "utf8").split(/\r?\n/);
      const rel = path.relative(ROOT, fp);
      lines.forEach((ln, idx) => {
        const trimmed = ln.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
        if (/(^|[^a-zA-Z0-9_.$])(window\.)?(confirm|prompt)\s*\(/.test(ln)) {
          nativeHits.push(rel + ":" + (idx + 1));
        }
      });
    }
    if (nativeHits.length > MAX_NATIVE_DIALOG_CALLS) {
      failures.push("新增裸 confirm/prompt 違反棘輪鎖（實際=" + nativeHits.length + "，上限=" + MAX_NATIVE_DIALOG_CALLS + "）: " + nativeHits.join(", "));
    }

    // 4) 高價值業務錯誤收網守門（不得為空白 catch {}）+ 除錯報告金鑰遮罩
    const mustLogPatterns = [
      { label: "initDriveSyncFromStorage drive_config catch", code: extractFnBlock(appCode, "async function initDriveSyncFromStorage("), re: /PersistentDB\.getKV\("drive_config"\)[\s\S]{0,120}catch\s*\([^)]*\)\s*\{\s*\}/ },
      { label: "PDF pageImages render catch", code: appCode, re: /renderPdfPageToHighResJpeg\(page\);[\s\S]{0,80}catch\s*\([^)]*\)\s*\{\s*\}/ },
      { label: "confirmResetAll clearAll catch", code: resetAllBlock, re: /PersistentDB\.clearAll\(\);[\s\S]{0,80}catch\s*\([^)]*\)\s*\{\s*\}/ },
      { label: "compressImageForAI catch (any empty)", code: appCode, re: /compressImageForAI\([\s\S]{0,200}catch\s*\([^)]*\)\s*\{\s*\}/ },
      { label: "loadTimeMachineSnapshots catch", code: extractFnBlock(appCode, "async function loadTimeMachineSnapshots("), re: /catch\s*\([^)]*\)\s*\{\s*\}/ },
      { label: "inspectFolderIndexCandidates catch", code: extractFnBlock(appCode, "async function inspectFolderIndexCandidates("), re: /JSON\.parse\(await iRes\.text\(\)\)[\s\S]{0,140}catch\s*\([^)]*\)\s*\{\s*\}/ },
      { label: "chapters_ui ensureChapter .catch", code: chaptersUiCode, re: /deps\.ensureChapter\(book\.id,\s*cid\)\)\.catch\(function\s*\(\)\s*\{\s*\}\)/ },
    ];
    for (const p of mustLogPatterns) {
      if (p.re.test(p.code)) {
        failures.push("高價值靜默 catch 未收網: " + p.label);
      }
    }
    const reportIdx = appCode.indexOf("window.buildDebugReportText =");
    const reportBlock = reportIdx >= 0 ? appCode.slice(reportIdx, reportIdx + 2500) : "";
    if (!reportBlock.includes("redactGenSecret")) {
      failures.push("buildDebugReportText 須保留 redactGenSecret 遮罩");
    }

    assert.deepStrictEqual(failures, [], "E55 高風險連動檢查矩陣失敗: " + failures.join(" | "));
  });

};
