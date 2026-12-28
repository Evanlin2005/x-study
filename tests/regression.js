"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const ROOT = path.resolve(__dirname, "..");
const htmlSrc = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const appSrc = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
const swSrc = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");

function getOrderedModuleScriptsFromHtml() {
  const out = [];
  for (const m of htmlSrc.matchAll(/<script\s+[^>]*src="([^"]+)"[^>]*><\/script>/gi)) {
    const clean = m[1].split("?")[0].replace(/^\.\//, "");
    if (/^js\/[^/]+\.js$/.test(clean)) out.push(clean);
  }
  return out;
}

function getAllFrontendSource() {
  const mods = getOrderedModuleScriptsFromHtml();
  return mods.map((f) => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\n") + "\n" + appSrc;
}
const cssSrc = fs.readFileSync(path.join(ROOT, "styles.css"), "utf8");
const geminiMdSrc = fs.readFileSync(path.join(ROOT, "GEMINI.md"), "utf8");

const VERBOSE = process.argv.includes("--verbose");
let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    if (VERBOSE) console.log("  [PASS]", name);
  } catch (err) {
    failed++;
    console.error("  [FAIL]", name, "->", err && err.stack ? err.stack : err);
  }
}

function createEnv() {
  const lsMap = new Map();
  const idbMap = new Map();
  const deletedChapters = [];
  const winListeners = {};
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  let confirmCalls = 0;
  let confirmResult = true;
  let mockFetch = null;

  const makeEl = (id) => ({
    id: id || "",
    tagName: "DIV",
    textContent: "",
    innerHTML: "",
    value: "",
    style: {},
    dataset: {},
    disabled: false,
    children: [],
    childNodes: [],
    parentNode: null,
    get firstElementChild() { return this.children[0] || null; },
    classList: {
      _s: new Set(["hidden"]),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      contains(c) { return this._s.has(c); },
      toggle(c, f) { f ? this._s.add(c) : this._s.delete(c); }
    },
    appendChild(child) {
      if (child) { child.parentNode = this; this.children.push(child); this.childNodes.push(child); }
      return child;
    },
    removeChild(child) {
      this.children = this.children.filter((c) => c !== child);
      this.childNodes = this.childNodes.filter((c) => c !== child);
      if (child) child.parentNode = null;
      return child;
    },
    remove() { if (this.parentNode && this.parentNode.removeChild) this.parentNode.removeChild(this); },
    insertBefore(n) { return this.appendChild(n); },
    contains() { return false; },
    setAttribute() {},
    getAttribute() { return null; },
    removeAttribute() {},
    addEventListener(ev, fn) { this._listeners = this._listeners || {}; (this._listeners[ev] = this._listeners[ev] || []).push(fn); },
    removeEventListener() {},
    querySelectorAll() { return []; },
    querySelector() { return null; },
    closest() { return null; },
    replaceWith() {},
    scrollIntoView() {},
    focus() {},
    blur() {},
    getBoundingClientRect() { return { top: 0, bottom: 40, left: 0, right: 100, width: 100, height: 40 }; }
  });

  const domMap = new Map();
  const getEl = (id) => {
    if (!domMap.has(id)) domMap.set(id, makeEl(id));
    return domMap.get(id);
  };

  const trackedSetTimeout = (fn, ms, ...args) => {
    const id = setTimeout(() => {
      activeTimeouts.delete(id);
      if (typeof fn === "function") fn(...args);
    }, ms);
    activeTimeouts.add(id);
    return id;
  };
  const trackedClearTimeout = (id) => { activeTimeouts.delete(id); clearTimeout(id); };
  const trackedSetInterval = (fn, ms, ...args) => {
    const id = setInterval(fn, ms, ...args);
    if (id && typeof id.unref === "function") id.unref();
    activeIntervals.add(id);
    return id;
  };
  const trackedClearInterval = (id) => { activeIntervals.delete(id); clearInterval(id); };

  const sandbox = {
    console, setTimeout: trackedSetTimeout, clearTimeout: trackedClearTimeout, setInterval: trackedSetInterval, clearInterval: trackedClearInterval, AbortController,
    Date, Math, JSON, Map, Set, Array, Object, Promise, Error, Number, String, Boolean, RegExp,
    parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent,
    requestAnimationFrame: (cb) => trackedSetTimeout(cb, 0),
    confirm: () => { confirmCalls++; return confirmResult; },
    alert: () => {},
    scrollTo: () => {},
    innerHeight: 800,
    innerWidth: 400,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ zoom: "1" }),
    addEventListener(ev, fn) { (winListeners[ev] = winListeners[ev] || []).push(fn); },
    removeEventListener(ev, fn) { if (winListeners[ev]) winListeners[ev] = winListeners[ev].filter((f) => f !== fn); },
    history: { replaceState() {}, pushState() {} },
    navigator: { onLine: true, userAgent: "node-regression", serviceWorker: { register: () => Promise.resolve() } },
    location: { href: "https://example.test/", origin: "https://example.test", search: "", hash: "", reload() {} },
    localStorage: {
      get length() { return lsMap.size; },
      key(i) { return Array.from(lsMap.keys())[i] || null; },
      getItem(k) { return lsMap.has(k) ? lsMap.get(k) : null; },
      setItem(k, v) { lsMap.set(k, String(v)); },
      removeItem(k) { lsMap.delete(k); }
    },
    indexedDB: {
      open() {
        const req = {};
        setTimeout(() => {
          req.result = {
            objectStoreNames: { contains: () => true },
            transaction() {
              return {
                objectStore() {
                  return {
                    put(v, k) { idbMap.set(k, JSON.parse(JSON.stringify(v))); const r = {}; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; },
                    get(k) { const r = { result: idbMap.has(k) ? JSON.parse(JSON.stringify(idbMap.get(k))) : null }; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; },
                    delete(k) { idbMap.delete(k); deletedChapters.push(k); const r = {}; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; },
                    getAllKeys() { const r = { result: Array.from(idbMap.keys()) }; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; },
                    clear() { idbMap.clear(); const r = {}; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; }
                  };
                }
              };
            }
          };
          if (req.onsuccess) req.onsuccess();
        }, 0);
        return req;
      }
    },
    document: {
      documentElement: Object.assign(makeEl("html"), { style: { setProperty() {} } }),
      body: makeEl("body"),
      getElementById: getEl,
      querySelector: (sel) => { if (sel && sel.includes("drive-health-check")) { const b = getEl("__btn_health"); if (!b.style) b.style = {}; if (!b.textContent) b.textContent = "開始健檢"; return b; } if (sel && sel.includes("drive-cleanup-all")) { const b = getEl("__btn_cleanup"); if (!b.style) b.style = {}; if (!b.textContent) b.textContent = "一鍵清理 1 個異常檔"; return b; } return null; },
      querySelectorAll: () => [],
      createElement: (tag) => Object.assign(makeEl("tmp"), { tagName: String(tag || "DIV").toUpperCase() }),
      createDocumentFragment: () => makeEl("frag"),
      addEventListener() {},
      removeEventListener() {}
    },
    fetch: (...args) => (mockFetch ? mockFetch(...args) : Promise.reject(new Error("unexpected fetch")))
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const hook = `
    window.__TEST_API__ = {
      get state() { return state; },
      get genQueue() { return genQueue; },
      set genQueue(v) { genQueue = v; },
      get activeGenTask() { return activeGenTask; },
      set activeGenTask(v) { activeGenTask = v; },
      get activeGenAbortCtrl() { return activeGenAbortCtrl; },
      set activeGenAbortCtrl(v) { activeGenAbortCtrl = v; },
      get genAbortRequested() { return genAbortRequested; },
      set genAbortRequested(v) { genAbortRequested = v; },
      get genEpoch() { return genEpoch; },
      set genEpoch(v) { genEpoch = v; },
      get isQueueDragging() { return isQueueDragging; },
      set isQueueDragging(v) { isQueueDragging = v; },
      get chapterCache() { return chapterCache; },
      get genFailedTasks() { return genFailedTasks; },
      set genFailedTasks(v) { genFailedTasks = v; },
      get genErrorLogs() { return genErrorLogs; },
      get aiSplittingBookIds() { return aiSplittingBookIds; },
      chapterCache, classifyGenError, runWithBusyButton, handleDrivePush, splitPagesIntoExactChapters, moveBookToFolder, handleDrivePull,
      DriveSync, readGDriveJson, ensureGDriveFolder, writeGDriveFile, deleteGDriveFile, detectSyncRegression, handleConfirmRestorePackage, chapterCache, PersistentDB, persistIndexOnly, getChapterIdx, findChapterPosByIdx, findChapterByIdx, getNextChapterInfo, removeSelectedQueueItems, renderGenRecoveryCard, syncHeaderChapterUI, buildQuickChapterBarHTML, buildRoundDividerHTML, get queueSelectedKeys() { return queueSelectedKeys; }, get stagedUploads() { return stagedUploads; }, set stagedUploads(v) { stagedUploads = v; }, openProgressModal, renderStagedUploads, commitStagedUploads,
      processGenQueue, resumeGenQueue, handleAction, refreshGenerationUI,
      switchStab, renderSettingsQueueTab, enqueueChapters, generateAllPendingChapters, executeChapterResplit, abortActiveResplit,
      deleteBookCompletely, deleteFolderById, confirmResetAll, loadReadingState, saveReadingState, syncSettingsQueueTicker,
      getSettingsQueueTickerActive() { return !!(XS_QUEUE_UI && XS_QUEUE_UI.isSettingsQueueTickerActive && XS_QUEUE_UI.isSettingsQueueTickerActive()); },
      applyRestoredPayload, detectSyncRegression, saveTimeMachineSnapshot,
      loadTimeMachineSnapshots, restoreTimeMachineSnapshot, renderTimeMachineUI,
      buildSettingsIndex, getSyncAppVerNum, updateHeader, renderFeed, renderLibraryView, checkForAppUpdate, setGenDensity, normalizeGenDensity, getPostImages, getPostImage, createTweetHTML, sanitizePosts, generateChapterPosts, auditChapterCoverage, openCoverageAuditDialog, openRegenDensityDialog, renderChaptersTab, reorderStagedUploads, showAppUpdateBanner, dismissAppUpdateBanner, applyAppUpdate, estimateChapterMs, estimateWaitForTarget, buildDriveReadmeText, syncDriveReadmeFile, runDriveFolderHealthCheck, runDriveQuickCleanup, switchActiveDriveFolder, trashDuplicateDriveFolder, mergeAndTrashDuplicateDriveFolder, pickBestDuplicateFile, get activeGenStartedAt() { return activeGenStartedAt; }, set activeGenStartedAt(v) { activeGenStartedAt = v; }, get activeGenFirstPostEmitted() { return activeGenFirstPostEmitted; }, set activeGenFirstPostEmitted(v) { activeGenFirstPostEmitted = v; },
      setGDriveLoggedIn(ok) {
        gdriveAccessToken = ok ? "tok_test" : "";
        gdriveTokenExpiresAt = ok ? Date.now() + 3600000 : 0;
      },
      setMockGenerate(fn) { generateChapterPosts = fn; },
      setMockCallGemini(fn) { callGeminiJSON = fn; },
      setMockOpenModal(fn) { openModal = fn; },
      setMockSwitchStab(fn) { switchStab = fn; },
      setMockRenderSettingsQueue(fn) { renderSettingsQueueTab = fn; }
    };
  `;
  const moduleScripts = getOrderedModuleScriptsFromHtml();
  for (const modPath of moduleScripts) {
    const modSrc = fs.readFileSync(path.join(ROOT, modPath), "utf8");
    vm.runInNewContext(modSrc, sandbox);
  }
  const lastClose = appSrc.lastIndexOf("})();");
  assert(lastClose !== -1, "無法定位 app.js IIFE 結尾");
  vm.runInNewContext(appSrc.slice(0, lastClose) + "\n" + hook + "\n" + appSrc.slice(lastClose), sandbox);

  return {
    api: sandbox.__TEST_API__,
    lsMap,
    idbMap,
    deletedChapters,
    getEl,
    setConfirmResult: (val) => { confirmResult = !!val; },
    setMockFetch: (fn) => { mockFetch = fn; },
    sandbox,
    getConfirmCalls: () => confirmCalls,
    triggerWindowEvent: async (ev) => {
      const fns = (winListeners[ev] || []).slice();
      for (const fn of fns) { await fn(); }
    },
    cleanupTimers: () => {
      activeTimeouts.forEach((id) => clearTimeout(id));
      activeTimeouts.clear();
      activeIntervals.forEach((id) => clearInterval(id));
      activeIntervals.clear();
    }
  };
}

(async () => {
  console.log("=== X-Study 永久回歸測試 (tests/regression.js) ===");

  // -------------------- Batch A: 雙機同步防呆與時光機 --------------------
  await runTest("A1. 開頁先拉再推鎖：hydrated=false 時禁止自動上傳", async () => {
    const { api } = createEnv();
    let pushed = 0;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.autoSync = true;
    api.setGDriveLoggedIn(true);
    api.DriveSync.hydrated = false;
    api.DriveSync.call = async (act) => {
      if (act === "save_index" || act === "save_book") pushed++;
      return { ok: true };
    };
    api.persistIndexOnly();
    await api.DriveSync.flush();
    assert.strictEqual(pushed, 0, "未拉取前絕不能上傳");
    assert.strictEqual(api.DriveSync.dirtyIndex, true, "變更須留在待同步佇列");
  });

  await runTest("A2. CAS 樂觀鎖：舊平板 (rev 2) 無法覆蓋手機雲端 (rev 5)", async () => {
    const { api } = createEnv();
    let savedIndex = false;
    let pulled = false;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.autoSync = true;
    api.setGDriveLoggedIn(true);
    api.DriveSync.hydrated = true;
    api.DriveSync.cloudVersionBlocked = false;
    api.DriveSync.setLocalBaseRev(2);
    api.DriveSync.dirtyIndex = true;
    api.DriveSync.call = async (act) => {
      if (act === "load_index") return { ok: true, data: { syncRev: 5, lastWriterAppVerNum: 148, schemaVersion: 6 } };
      if (act === "load_all") { pulled = true; return { ok: true, index: { syncRev: 5, folders: [], books: [] }, books: {} }; }
      if (act === "save_index") savedIndex = true;
      return { ok: true };
    };
    await api.DriveSync.flush();
    assert.strictEqual(savedIndex, false, "舊機絕不可覆蓋較新雲端");
    assert.strictEqual(pulled, true, "偵測衝突後須改拉雲端");
  });

  await runTest("A3. 版本落差攔截：舊版分頁遇到新版雲端 (v199) 立刻鎖死上傳", async () => {
    const { api } = createEnv();
    api.DriveSync.cfg.connected = true;
    api.setGDriveLoggedIn(true);
    api.DriveSync.hydrated = false;
    api.DriveSync.cloudVersionBlocked = false;
    api.DriveSync.call = async (act) => {
      if (act === "load_index") return { ok: true, data: { syncRev: 9, lastWriterAppVerNum: 199, schemaVersion: 6 } };
      return { ok: true };
    };
    await api.DriveSync.autoCheckRemoteOnBoot();
    assert.strictEqual(api.DriveSync.cloudVersionBlocked, true);
    assert.strictEqual(api.DriveSync.hydrated, false);
  });

  await runTest("A4. 上傳失敗保留 dirty 標記與 pending 旗標不吞錯", async () => {
    const { api, lsMap } = createEnv();
    api.DriveSync.cfg.connected = true;
    api.setGDriveLoggedIn(true);
    api.DriveSync.cloudVersionBlocked = false;
    api.DriveSync.hydrated = true;
    api.DriveSync.setLocalBaseRev(5);
    api.state.books = [{ id: "bk1", title: "書1", chapters: [] }];
    api.DriveSync.dirtyBooks = { bk1: true };
    api.DriveSync.dirtyIndex = true;
    api.DriveSync.call = async (act) => {
      if (act === "load_index") return { ok: true, data: { syncRev: 5, lastWriterAppVerNum: 148, schemaVersion: 6 } };
      if (act === "save_book") throw new Error("Network 503");
      return { ok: true };
    };
    await api.DriveSync.flush();
    assert.strictEqual(api.DriveSync.dirtyBooks.bk1, true, "失敗後 dirtyBooks 不可被清掉");
    assert.strictEqual(api.DriveSync.dirtyIndex, true, "失敗後 dirtyIndex 不可被清掉");
    assert.strictEqual(lsMap.get("xstudy_pending_index_sync"), "1");
  });

  await runTest("A5. 防倒退熔斷確認 ＋ 本機時光機自動備份與一鍵還原", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    api.DriveSync.setLocalBaseRev(5);
    api.state.folders = [{ id: "f_bio", name: "生化", icon: "🧬" }];
    api.state.books = [{
      id: "bk_bio", title: "生化4到7", folderId: "f_bio", updatedAt: 2000,
      chapters: Array.from({ length: 10 }, (_, i) => ({ index: i, title: "Ch " + (i + 1), status: "ready" }))
    }];
    api.state.quizResults = { p1: { answered: 1, correct: 1, passed: true } };
    const regressedRemote = {
      schemaVersion: 6, syncRev: 5, updatedAt: 1500, folders: [],
      books: [{
        id: "bk_bio", title: "生化4到7", folderId: "", updatedAt: 1000,
        chapters: Array.from({ length: 29 }, (_, i) => ({ index: i, title: "Old " + (i + 1), status: "pending" }))
      }]
    };
    env.setConfirmResult(false);
    const rCancel = await api.applyRestoredPayload(regressedRemote, {}, null, { snapshotReason: "測試取消" });
    assert.strictEqual(rCancel.aborted, true, "使用者取消時應中止覆寫");
    assert.strictEqual(api.state.books[0].chapters.length, 10);
    assert.strictEqual(api.state.books[0].folderId, "f_bio");

    env.setConfirmResult(true);
    await api.applyRestoredPayload(regressedRemote, {}, null, { snapshotReason: "測試前自動備份" });
    assert.strictEqual(api.state.books[0].chapters.length, 29);

    const snaps = await api.loadTimeMachineSnapshots();
    assert(snaps.length >= 1, "須自動建立時光機還原點");
    await api.renderTimeMachineUI();
    const tmHtml = getEl("time-machine-list").innerHTML;
    assert(tmHtml.includes("1 本教材") && tmHtml.includes("還原"), "時光機 UI 應顯示還原點");
    assert(!/[⏳✅⚠️❌🔥✨🗑️☁️]/.test(tmHtml), "時光機介面嚴禁裝飾 Emoji");

    await api.restoreTimeMachineSnapshot(snaps[0].id);
    assert.strictEqual(api.state.books[0].chapters.length, 10, "時光機應還原回 10 章");
    assert.strictEqual(api.state.books[0].folderId, "f_bio", "時光機應還原回生化資料夾");
  });

  await runTest("A6. 拔除背景全量覆寫 handleDrivePush() 且設定頁含時光機容器", async () => {
    const matches = appSrc.match(/setTimeout\(function\s*\(\)\s*\{\s*handleDrivePush\(\);\s*\},\s*500\);/g);
    assert.strictEqual(matches, null, "不應殘留背景自動全量推播");
    assert(htmlSrc.includes('id="time-machine-box"'), "index.html 須包含時光機容器");
  });

  // -------------------- Batch B: 佇列、重切分真中止、儲存與刪書 --------------------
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

  await runTest("B6. PersistentDB.setKV 避開 localStorage 爆倉並清理 v3~v5 舊鍵", async () => {
    const { api, lsMap } = createEnv();
    lsMap.set("xstudy_v3_books", "[1]");
    lsMap.set("xstudy_v4_profile", "{}");
    lsMap.set("xstudy_v5_folders", "[]");
    lsMap.set("xstudy_v6_books_v3", "[huge]");
    lsMap.set("xstudy_gemini_api_key", "keep_me");
    await api.PersistentDB.setKV("books_v3", [{ id: "b1", title: "大教材" }]);
    assert.strictEqual(lsMap.has("xstudy_v6_books_v3"), false);
    assert.strictEqual(lsMap.has("xstudy_v3_books"), false);
    assert.strictEqual(lsMap.has("xstudy_v4_profile"), false);
    assert.strictEqual(lsMap.has("xstudy_v5_folders"), false);
    assert.strictEqual(lsMap.get("xstudy_gemini_api_key"), "keep_me");
  });

  await runTest("B7. 刪書同步停佇列、清殘留統計（不誤傷相似前綴）與閱讀進度", async () => {
    const { api, deletedChapters } = createEnv();
    api.state.books = [
      { id: "b_del", title: "待刪書", chapters: [{ idx: 3, title: "Ch3" }, { index: 4, title: "Ch4" }] },
      { id: "b_keep", title: "保留書", chapters: [{ index: 0, title: "Keep0" }] }
    ];
    api.state.currentBookId = "b_del";
    api.state.chapterStats = { "b_del__3": { rounds: 2 }, "b_del__99": { rounds: 1 }, "b_keep__0": { rounds: 5 }, "b_del_extra__0": { rounds: 7 } };
    api.chapterCache["b_del__3"] = { rawText: "x" };
    api.chapterCache["b_del__4"] = { rawText: "y" };
    api.genQueue = [{ bookId: "b_del", chapterIdx: 3 }, { bookId: "b_keep", chapterIdx: 0 }];
    api.genFailedTasks = [{ bookId: "b_del", chapterIdx: 3 }];
    api.saveReadingState({
      updatedAt: 1, activeBookId: "b_del", activeChapterIdx: 3,
      chapters: { "b_del::3": { postId: "p1" }, "b_keep::0": { postId: "p2" } }
    });
    api.setMockGenerate(() => new Promise(() => {}));
    await api.deleteBookCompletely("b_del");
    assert.strictEqual(api.state.books.length, 1);
    assert(deletedChapters.includes("b_del__3") && deletedChapters.includes("b_del__4"));
    assert.strictEqual(api.state.chapterStats["b_del__3"], undefined);
    assert.strictEqual(api.state.chapterStats["b_del__99"], undefined);
    assert.strictEqual(api.state.chapterStats["b_keep__0"].rounds, 5);
    assert.strictEqual(api.state.chapterStats["b_del_extra__0"].rounds, 7);
    const remaining = (api.activeGenTask ? [api.activeGenTask] : []).concat(api.genQueue);
    assert.strictEqual(remaining.length, 1);
    assert.strictEqual(remaining[0].bookId, "b_keep");
    const rsAfter = api.loadReadingState();
    assert.strictEqual(rsAfter.chapters["b_del::3"], undefined);
    assert.strictEqual(rsAfter.chapters["b_keep::0"].postId, "p2");
  });

  // -------------------- Batch C: 體驗清理、空書櫃與版本護欄 --------------------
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

  await runTest("C3. 三檔版號同步一致（app.js / index.html / sw.js）", async () => {
    const { api, getEl } = createEnv();
    const verNum = api.getSyncAppVerNum();
    assert(appSrc.includes('var APP_VER = "v' + verNum + '"'), "app.js APP_VER 須與 getSyncAppVerNum() 一致");
    assert.strictEqual(getEl("drawer-app-ver").textContent, "X-Study v" + verNum, "選單版號顯示須為 X-Study v" + verNum);
    assert(htmlSrc.includes("styles.css?v=" + verNum), "index.html styles.css 版號須同步");
    assert(htmlSrc.includes("app.js?v=" + verNum), "index.html app.js 版號須同步");
    assert(swSrc.includes("// sw-v" + verNum), "sw.js 版號須同步");
  });

  await runTest("C4. GEMINI.md 已收錄第 6 節同步防呆與封版前雙問體檢護欄", async () => {
    assert(geminiMdSrc.includes("## 6. 雙機同步防呆、永久回歸測試與協作護欄"));
    assert(geminiMdSrc.includes("封版前雙問體檢"));
    assert(geminiMdSrc.includes("tests/regression.js"));
    assert(geminiMdSrc.includes("CONCEPTS.md"));
    assert(fs.existsSync(path.join(ROOT, "CONCEPTS.md")), "須存在 CONCEPTS.md");
  });


  // -------------------- v149 Batch 1: PWA 一鍵更新與介面結構自動守門員 --------------------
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

  await runTest("D4. GEMINI.md 已收錄全面 Pre-Mortem 與複雜任務強制拆單護欄", async () => {
    assert(geminiMdSrc.includes("全面事前壓力測試（Pre-Mortem）"));
    assert(geminiMdSrc.includes("跨超過 2 個模組"));
  });


  // -------------------- v149 Batch 2: 極致高清看圖、10 倍燈箱與 AI 高清讀圖 --------------------
  await runTest("D5. 匯入存圖 2400px/0.90 含畫布安全上限 & 燈箱雙指與滾輪上限達 10 倍", async () => {
    assert(appSrc.includes("const targetWidth = 2400;"), "存圖寬度須為 2400px");
    assert(appSrc.includes('canvas.toDataURL("image/jpeg", 0.9)'), "存圖 JPEG 品質須為 0.9");
    assert(appSrc.includes("const maxArea = 10000000;"), "須含行動端畫布安全面積上限");
    assert(appSrc.includes("Math.min(10, startScale * (dist / startDist))"), "雙指縮放上限須達 10 倍");
    assert(appSrc.includes("Math.min(10, oldScale * factor)"), "滾輪縮放上限須達 10 倍");
  });

  await runTest("D6. 送給 AI 的圖表解析度提升至 1440–1600px / 0.85（掃描頁 0.88）", async () => {
    assert(appSrc.includes("const baseMaxW = cnt <= 8 ? 1600 : (cnt <= 16 ? 1500 : 1440);"), "送 AI 寬度須達 1440–1600px");
    assert(appSrc.includes("const baseQual = 0.85;"), "送 AI 品質須達 0.85");
    assert(appSrc.includes("isSc ? 0.88 : baseQual"), "掃描頁品質須達 0.88");
  });


  // -------------------- v149 Batch 3: 貼文品質與圖說防胡說護欄 --------------------
  await runTest("D7. 貼文 Prompt 含原文零遺漏、爛教材補洞與圖說細線誠實不硬猜規則", async () => {
    const frontendSrc = getAllFrontendSource();
    assert(frontendSrc.includes("原文零遺漏"), "Prompt 須含原文零遺漏規則");
    assert(frontendSrc.includes("爛教材主動補洞"), "Prompt 須含爛教材主動補洞規則");
    assert(frontendSrc.includes("（補充背景）"), "Prompt 須區分原文與補充背景");
    assert(frontendSrc.includes("圖說防胡說鐵律"), "Prompt 須含圖說防胡說鐵律");
    assert(frontendSrc.includes("圖中細部箭頭／微小標註請點開大圖核對"), "細線不確定時須引導點開大圖核對");
  });

  await runTest("D8. GEMINI.md 含誠實與透明溝通底線 & CONCEPTS.md 達 14 條心法", async () => {
    assert(geminiMdSrc.includes("誠實與透明溝通底線"), "GEMINI.md 須含誠實底線");
    const conceptsSrc = fs.readFileSync(path.join(ROOT, "CONCEPTS.md"), "utf8");
    assert(conceptsSrc.includes("13. **") && conceptsSrc.includes("14. **"), "CONCEPTS.md 須已收錄第 13、14 條心法");
  });


  // -------------------- v149 Batch 4: ETA 悲觀整章預測、雲端說明檔與 7 項全面健檢 --------------------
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

  await runTest("D10. 雲端中文導覽檔 00_資料夾說明與教材對照表.txt 正確產出對照書名與資料夾", async () => {
    const { api } = createEnv();
    const txt = api.buildDriveReadmeText({
      syncRev: 12, lastWriterAppVer: "v149",
      folders: [{ id: "f1", name: "口腔病理" }],
      books: [{
        id: "bk_oral", title: "口腔病理 Ch1-3", folderId: "f1",
        chapters: [{ index: 0, status: "ready", imageCount: 4 }, { index: 1, status: "pending", imageCount: 2 }]
      }]
    });
    assert(txt.includes("口腔病理 Ch1-3"), "須列出中文書名");
    assert(txt.includes("資料夾：口腔病理"), "須列出資料夾名稱");
    assert(txt.includes("book_bk_oral.json") && txt.includes("book_bk_oral_imgs.json"), "須對照文字檔與圖片檔名");
    assert(txt.includes("rev 12"), "須含目前同步版次");
  });

  await runTest("D11. 雲端 7 項全面健檢可精準揪出 2 個同名資料夾、重複檔、空檔、缺圖與孤兒檔", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    const mockIndex = {
      syncRev: 5, folders: [],
      books: [{ id: "bk1", title: "生化", chapters: [{ index: 0, imageCount: 3 }] }]
    };
    env.setMockFetch(async (url) => {
      const dec = decodeURIComponent(String(url));
      if (dec.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        return {
          ok: true,
          json: async () => ({
            files: [
              { id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-18T00:00:00Z" },
              { id: "fld_2", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }
            ]
          })
        };
      }
      if (dec.includes("/files/fld_1?fields=id,trashed")) {
        return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      }
      if (dec.includes("'fld_1' in parents")) {
        return {
          ok: true,
          json: async () => ({
            files: [
              { id: "f_idx", name: "settings_index.json", size: "512", mimeType: "application/json" },
              { id: "f_idx_dup", name: "settings_index.json", size: "400", mimeType: "application/json" },
              { id: "f_b1", name: "book_bk1.json", size: "2048", mimeType: "application/json" },
              { id: "f_zero", name: "book_orphan_old.json", size: "0", mimeType: "application/json" }
            ]
          })
        };
      }
      if (dec.includes("'fld_2' in parents")) {
        return { ok: true, json: async () => ({ files: [] }) };
      }
      if (dec.includes("/files/f_idx?alt=media")) {
        return { ok: true, text: async () => JSON.stringify(mockIndex) };
      }
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });
    const rep = await api.runDriveFolderHealthCheck({ silent: true });
    const titles = rep.issues.map((i) => i.title);
    assert(titles.includes("同名推學資料夾檢查"), "須揪出 2 個同名推學資料夾");
    assert(titles.includes("資料夾內同名重複檔"), "須揪出重複 settings_index.json");
    assert(titles.includes("空檔、損毀與容量檢查"), "須揪出 0 位元組空檔");
    assert(titles.includes("文／圖成對與失聯檢查"), "須揪出缺少 book_bk1_imgs.json");
    assert(titles.includes("孤兒殘留檔檢查"), "須揪出 book_orphan_old.json");
    const htmlOut = getEl("drive-health-report").innerHTML;
    assert(htmlOut.includes("發現 2 個同名") && !/[⏳✅⚠️❌🔥✨🗑️☁️]/.test(htmlOut), "健檢報告須清楚呈現異常且無裝飾 Emoji");
  });

  await runTest("D12. GEMINI.md 已收錄封版後主動詢問補寫 .md 護欄 & CONCEPTS.md 達 16 條心法", async () => {
    assert(geminiMdSrc.includes("封版後主動詢問補寫"), "GEMINI.md 須含封版後補寫 .md 護欄");
    const conceptsSrc = fs.readFileSync(path.join(ROOT, "CONCEPTS.md"), "utf8");
    assert(conceptsSrc.includes("15. **") && conceptsSrc.includes("16. **"));
    assert(htmlSrc.includes('id="drive-health-box"'));
  });

  // -------------------- Batch E: 雲端整理工具與同名資料夾收整 --------------------
  await runTest("E1. 一鍵清理只進垃圾桶（禁 DELETE）、留高 rev 總目錄、護本機書並自動存時光機", async () => {
    const env = createEnv();
    const { api } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    api.state.books = [{ id: "bk_local", title: "本機新建書", chapters: [] }];

    let files = [
      { id: "f_idx_new", name: "settings_index.json", size: "500", mimeType: "application/json" },
      { id: "f_idx_old", name: "settings_index.json", size: "600", mimeType: "application/json" },
      { id: "f_b1", name: "book_bk1.json", size: "1000", mimeType: "application/json" },
      { id: "f_zero", name: "book_zero.json", size: "0", mimeType: "application/json" },
      { id: "f_local", name: "book_bk_local.json", size: "800", mimeType: "application/json" },
      { id: "f_orphan", name: "book_old_deleted.json", size: "900", mimeType: "application/json" }
    ];
    const reqLog = [];
    env.setMockFetch(async (url, opt) => {
      const u = decodeURIComponent(String(url));
      const method = (opt && opt.method) || "GET";
      reqLog.push({ method, u, body: opt && opt.body });
      if (method === "PATCH" && u.includes("/drive/v3/files/") && !u.includes("uploadType=multipart")) {
        const fid = u.split("/drive/v3/files/")[1].split("?")[0];
        const parsed = JSON.parse(opt.body || "{}");
        assert(parsed.trashed === true, "整理動作必須送 trashed:true");
        files = files.filter((f) => f.id !== fid);
        return { ok: true, json: async () => ({ id: fid, trashed: true }) };
      }
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        return { ok: true, json: async () => ({ files: [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }] }) };
      }
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("'fld_1' in parents and trashed = false")) return { ok: true, json: async () => ({ files: files.slice() }) };
      if (u.includes("/files/f_idx_new?alt=media")) return { ok: true, text: async () => JSON.stringify({ syncRev: 8, books: [{ id: "bk1", title: "書1", chapters: [] }] }) };
      if (u.includes("/files/f_idx_old?alt=media")) return { ok: true, text: async () => JSON.stringify({ syncRev: 3, books: [] }) };
      return { ok: true, json: async () => ({ id: "ok", files: [] }), text: async () => "{}" };
    });

    await api.runDriveFolderHealthCheck({ silent: true });
    const r1 = await api.runDriveQuickCleanup({ silent: true });
    assert(r1.ok && r1.trashedCount === 2, "首輪應清掉舊總目錄與 0KB 空檔，暫鎖孤兒檔");
    assert(files.some((f) => f.id === "f_idx_new"), "須保留高 rev 總目錄");
    assert(!files.some((f) => f.id === "f_idx_old") && !files.some((f) => f.id === "f_zero"), "舊副本與空檔須進垃圾桶");
    assert(files.some((f) => f.id === "f_orphan"), "總目錄重複期間不得動孤兒檔");

    const r2 = await api.runDriveQuickCleanup({ silent: true });
    assert(r2.ok && r2.trashedCount === 1, "總目錄唯一後應清掉真正孤兒檔");
    assert(!files.some((f) => f.id === "f_orphan"), "孤兒檔須已移至垃圾桶");
    assert(files.some((f) => f.id === "f_local"), "本機書櫃仍存在的書檔絕不可誤清");
    assert(reqLog.every((r) => r.method !== "DELETE"), "雲端整理嚴禁送出永久 DELETE");
    const snaps = await api.loadTimeMachineSnapshots();
    assert(snaps.length >= 1, "整理前須自動建立本機時光機備份");
  });

  await runTest("E2. 總目錄損毀或本機未上載時鎖定孤兒清理，防誤判正常書", async () => {
    const env = createEnv();
    const { api } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    let idxBody = "{broken_json";
    env.setMockFetch(async (url) => {
      const u = decodeURIComponent(String(url));
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        return { ok: true, json: async () => ({ files: [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }] }) };
      }
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("'fld_1' in parents")) {
        return { ok: true, json: async () => ({ files: [
          { id: "f_idx", name: "settings_index.json", size: "120", mimeType: "application/json" },
          { id: "f_b1", name: "book_bk1.json", size: "1200", mimeType: "application/json" }
        ] }) };
      }
      if (u.includes("/files/f_idx?alt=media")) return { ok: true, text: async () => idxBody };
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });

    const rep1 = await api.runDriveFolderHealthCheck({ silent: true });
    assert(rep1.summary.orphanFiles === 0 && rep1.cleanupPlan.orphanSafeToClean === false, "總目錄損毀時不得誤報孤兒檔");

    idxBody = JSON.stringify({ syncRev: 2, books: [] });
    api.DriveSync.dirtyIndex = true;
    const rep2 = await api.runDriveFolderHealthCheck({ silent: true });
    assert(rep2.cleanupPlan.orphanSafeToClean === false && rep2.cleanupPlan.totalSafeTrashCount === 0, "本機未上載時須鎖定孤兒清理");
  });

  await runTest("E3. 同名資料夾合併只補缺不蓋舊；中途失敗絕不移棄來源資料夾", async () => {
    const env = createEnv();
    const { api } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);

    let failBk2Read = true;
    let fld2Trashed = false;
    const writtenFiles = [];
    const idx1 = { syncRev: 5, folders: [], books: [{ id: "bk1", title: "主書1", chapters: [] }] };
    const idx2 = { syncRev: 4, folders: [{ id: "f_bio", name: "生化" }], books: [{ id: "bk1", title: "舊版書1", chapters: [] }, { id: "bk2", title: "缺漏書2", folderId: "f_bio", chapters: [] }] };

    env.setMockFetch(async (url, opt) => {
      const u = decodeURIComponent(String(url));
      const method = (opt && opt.method) || "GET";
      if (method === "PATCH" && u.includes("/drive/v3/files/fld_2") && !u.includes("uploadType=multipart")) {
        assert(JSON.parse(opt.body || "{}").trashed === true, "舊資料夾只可移至垃圾桶");
        fld2Trashed = true;
        return { ok: true, json: async () => ({ id: "fld_2", trashed: true }) };
      }
      if (u.includes("uploadType=multipart")) {
        writtenFiles.push(String(opt && opt.body || ""));
        return { ok: true, json: async () => ({ id: "new_f" }) };
      }
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        const list = [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-18T00:00:00Z" }];
        if (!fld2Trashed) list.push({ id: "fld_2", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" });
        return { ok: true, json: async () => ({ files: list }) };
      }
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("'fld_1' in parents and name =")) return { ok: true, json: async () => ({ files: (u.includes("index.json") || u.includes("settings_index.json")) ? [{ id: "f_idx1" }] : [] }) };
      if (u.includes("'fld_1' in parents")) return { ok: true, json: async () => ({ files: [
        { id: "f_idx1", name: "settings_index.json", size: "300", mimeType: "application/json" },
        { id: "f_b1", name: "book_bk1.json", size: "500", mimeType: "application/json" }
      ] }) };
      if (u.includes("'fld_2' in parents")) return { ok: true, json: async () => ({ files: [
        { id: "f_idx2", name: "settings_index.json", size: "320", mimeType: "application/json" },
        { id: "f_b1_old", name: "book_bk1.json", size: "400", mimeType: "application/json" },
        { id: "f_b2", name: "book_bk2.json", size: "600", mimeType: "application/json" },
        { id: "f_b2_img", name: "book_bk2_imgs.json", size: "800", mimeType: "application/json" }
      ] }) };
      if (u.includes("/files/f_idx1?alt=media")) return { ok: true, text: async () => JSON.stringify(idx1) };
      if (u.includes("/files/f_idx2?alt=media")) return { ok: true, text: async () => JSON.stringify(idx2) };
      if (u.includes("/files/f_b2?alt=media")) return failBk2Read ? { ok: false, status: 500 } : { ok: true, text: async () => JSON.stringify({ id: "bk2", title: "缺漏書2" }) };
      if (u.includes("/files/f_b2_img?alt=media")) return { ok: true, text: async () => JSON.stringify({ pages: [] }) };
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });

    await api.runDriveFolderHealthCheck({ silent: true });
    const failRes = await api.mergeAndTrashDuplicateDriveFolder("fld_2", { silent: true });
    assert(!failRes.ok && failRes.abortedSafely && !fld2Trashed, "中途失敗必中止且不可移棄舊資料夾");

    failBk2Read = false;
    const okRes = await api.mergeAndTrashDuplicateDriveFolder("fld_2", { silent: true });
    assert(okRes.ok && okRes.mergedCount === 1 && fld2Trashed, "成功補搬 1 本缺漏書後才移棄舊資料夾");
    assert(writtenFiles.some((b) => b.includes("book_bk2.json")) && writtenFiles.some((b) => b.includes("book_bk2_imgs.json")), "須補搬缺漏書文字與圖片檔");
    assert(!writtenFiles.some((b) => b.includes('"name":"book_bk1.json"')), "不可覆蓋主資料夾已存在的 book_bk1.json");
    assert(writtenFiles.some((b) => b.includes("index.json") && b.includes("bk2") && b.includes("f_bio")), "總目錄須寫入 index.json 並補齊新書與自訂資料夾");
  });

  await runTest("E4. 禁棄主資料夾、改連資料夾持久化、操作卡符 1A 且補齊 3 條規則", async () => {
    const env = createEnv();
    const { api, lsMap, getEl } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    env.setMockFetch(async (url) => {
      const u = decodeURIComponent(String(url));
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        return { ok: true, json: async () => ({ files: [
          { id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-18T00:00:00Z" },
          { id: "fld_2", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }
        ] }) };
      }
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("/files/fld_2?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_2", trashed: false }) };
      if (u.includes("'fld_1' in parents")) return { ok: true, json: async () => ({ files: [] }) };
      if (u.includes("'fld_2' in parents")) return { ok: true, json: async () => ({ files: [{ id: "f_idx2", name: "settings_index.json", size: "200", mimeType: "application/json" }] }) };
      if (u.includes("/files/f_idx2?alt=media")) return { ok: true, text: async () => JSON.stringify({ syncRev: 9, books: [{ id: "bk9", title: "新書", chapters: [] }] }) };
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });

    await api.runDriveFolderHealthCheck({ silent: true });
    const htmlOut = getEl("drive-health-report").innerHTML;
    assert(htmlOut.includes("drive-folder-merge-trash") && htmlOut.includes("drive-folder-switch"), "須渲染資料夾合併與切換操作卡");
    assert(!/[⏳✅⚠️❌🔥✨🗑️☁️]/.test(htmlOut), "操作卡不可含裝飾 Emoji");

    const denyActive = await api.trashDuplicateDriveFolder("fld_1", { silent: true });
    assert(!denyActive.ok && denyActive.reason === "cannot_trash_active", "不可直接丟棄連線中主資料夾");

    const swRes = await api.switchActiveDriveFolder("fld_2", { silent: true });
    assert(swRes.ok && swRes.activeFolderId === "fld_2", "應可安全改連至目標資料夾");
    assert(String(lsMap.get("xstudy_drive_preferred_folder_id") || "").includes("fld_2"), "偏好資料夾 ID 須持久化防重整跳回");
    assert(geminiMdSrc.includes("每批全綠燈本機小 commit 紀律") && geminiMdSrc.includes("悲觀 ETA 1.35x 體驗原則") && geminiMdSrc.includes("大檔容量防呆規範"), "GEMINI.md 須收錄新補寫 3 條規則");
  });

  await runTest("E5. 健檢優先辨識真實總目錄 index.json，並正確讀出書單與 rev", async () => {
    const env = createEnv();
    const { api } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.DriveSync.localBaseRev = 12;
    api.setGDriveLoggedIn(true);
    env.setMockFetch(async (url) => {
      const u = decodeURIComponent(String(url));
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) return { ok: true, json: async () => ({ files: [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }] }) };
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("'fld_1' in parents")) return { ok: true, json: async () => ({ files: [
        { id: "f_idx", name: "index.json", size: "500", mimeType: "application/json" },
        { id: "f_b1", name: "book_bk1.json", size: "900", mimeType: "application/json" },
        { id: "f_b1_img", name: "book_bk1_imgs.json", size: "1500", mimeType: "application/json" }
      ] }) };
      if (u.includes("/files/f_idx?alt=media")) return { ok: true, text: async () => JSON.stringify({ syncRev: 12, books: [{ id: "bk1", title: "生化原文書", chapters: [{ imageCount: 3 }] }] }) };
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });
    const rep = await api.runDriveFolderHealthCheck({ silent: true });
    assert(rep.summary.indexedBooks === 1, "須從 index.json 讀出 1 本教材");
    assert(rep.checks.find((c) => c.title === "雙機同步與版次狀態").detail.includes("rev 12"), "須讀出 index.json 的 rev 12");
    assert(rep.checks.find((c) => c.title === "孤兒殘留檔檢查").level === "ok", "有 index.json 時不應誤報總目錄缺失");
  });

  await runTest("E6. 總目錄確實缺失時，文圖成對與雙機同步必亮警告不得誤亮正常", async () => {
    const env = createEnv();
    const { api } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    env.setMockFetch(async (url) => {
      const u = decodeURIComponent(String(url));
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) return { ok: true, json: async () => ({ files: [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }] }) };
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("'fld_1' in parents")) return { ok: true, json: async () => ({ files: [{ id: "f_b1", name: "book_bk1.json", size: "900", mimeType: "application/json" }] }) };
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });
    const rep = await api.runDriveFolderHealthCheck({ silent: true });
    assert(rep.checks.find((c) => c.title === "文／圖成對與失聯檢查").level === "warn", "總目錄缺失時 Check 3 必亮警告");
    assert(rep.checks.find((c) => c.title === "雙機同步與版次狀態").level === "warn", "總目錄缺失時 Check 6 必亮警告");
  });

  await runTest("E7. 開始健檢防連點重入、執行中鎖定按鈕顯示進度，結束自動還原", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    let scanCalls = 0;
    env.setMockFetch(async (url) => {
      const u = decodeURIComponent(String(url));
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        if (u.includes("modifiedTime")) scanCalls++;
        await new Promise((r) => setTimeout(r, 35));
        return { ok: true, json: async () => ({ files: [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }] }) };
      }
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });
    const p1 = api.runDriveFolderHealthCheck();
    const btn = getEl("__btn_health");
    assert(btn.disabled === true && btn.textContent === "掃描中...", "掃描中按鈕須鎖定並改字");
    assert(String(getEl("drive-health-report").innerHTML || "").includes("正在執行雲端健檢"), "報告區須即時顯示進行中與步驟");
    const p2 = api.runDriveFolderHealthCheck();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert(scanCalls === 1 && r1 === r2, "連按兩次只可執行一次掃描");
    assert(btn.disabled === false && btn.textContent === "開始健檢", "掃描結束按鈕須自動還原");
    assert(geminiMdSrc.includes("網頁單輪改碼 150 行上限") && geminiMdSrc.includes("分檔架構時間戳盲點"), "GEMINI.md 須補齊 2 條新規則");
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

  await runTest("E9. 一鍵清理執行中鎖定按鈕改字、顯示逐筆進度與防重入，結束自動還原", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    let sawStep2 = false;
    env.setMockFetch(async (url, opt) => {
      const u = decodeURIComponent(String(url));
      if (opt && opt.method === "PATCH" && u.includes("/files/f_b1_old")) {
        sawStep2 = String(getEl("drive-health-report").innerHTML || "").includes("步驟 2/3：移至垃圾桶（1/1）");
        await new Promise((r) => setTimeout(r, 25));
        return { ok: true, json: async () => ({ id: "f_b1_old", trashed: true }) };
      }
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        return { ok: true, json: async () => ({ files: [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }] }) };
      }
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("'fld_1' in parents")) {
        return { ok: true, json: async () => ({ files: [
          { id: "f_idx", name: "index.json", size: "120", modifiedTime: "2026-12-27T10:00:00Z", mimeType: "application/json" },
          { id: "f_b1_new", name: "book_b1.json", size: "1000", modifiedTime: "2026-12-27T10:00:00Z", mimeType: "application/json" },
          { id: "f_b1_old", name: "book_b1.json", size: "900", modifiedTime: "2026-12-26T10:00:00Z", mimeType: "application/json" }
        ] }) };
      }
      if (u.includes("/files/f_idx") && u.includes("alt=media")) {
        return { ok: true, text: async () => JSON.stringify({ syncRev: 2, books: [{ id: "b1", title: "測試書" }], folders: [] }) };
      }
      return { ok: true, json: async () => ({ id: "f_ok", files: [] }), text: async () => "{}" };
    });
    await api.runDriveFolderHealthCheck({ silent: true });
    const p1 = api.runDriveQuickCleanup({ skipConfirm: true });
    const btn = getEl("__btn_cleanup");
    assert(btn.disabled === true && btn.textContent === "清理中...", "清理中按鈕須鎖定改字");
    assert(String(getEl("drive-health-report").innerHTML || "").includes("正在一鍵安全清理雲端異常檔"), "應即時顯示清理進度");
    const busyRes = await api.runDriveQuickCleanup({ skipConfirm: true, silent: true });
    assert(busyRes.busy === true, "清理進行中連點須被防重入鎖擋下");
    const res = await p1;
    assert(res.ok === true && res.trashedCount === 1 && sawStep2, "應成功移至垃圾桶並顯示步驟 2/3 逐筆進度");
    assert(btn.disabled === false && btn.textContent === "一鍵清理 1 個異常檔", "清理結束按鈕須自動還原");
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

  await runTest("E12. 見微知著通則：index.html 全部設定頁籤切換後皆必顯示對應面板且不可空白", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    const htmlSrc = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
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

  await runTest("E13. 見微知著通則：app.js 全檔僅允許單一 visibilitychange 監聽器且定時續期具防重入保護", async () => {
    const appSrc = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
    const matches = appSrc.match(/addEventListener\(\s*["']visibilitychange["']/g) || [];
    assert(matches.length === 1, "app.js 只能有 1 處 visibilitychange 監聽器，實際=" + matches.length);
    assert(appSrc.includes("window._gdriveSilentRenewTimer"), "定時靜默續期應有防重入守衛 _gdriveSilentRenewTimer");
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
      "async function handleConfirmRestorePackage",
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

    const appSrc = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
    assert(appSrc.includes('data-name-id="dlg-rn-name"'), "重命名資料夾對話框須具備 AI 選 Emoji 按鈕");
    assert(appSrc.includes('"ai-folder-emoji"') && appSrc.includes('"ai-book-title"') && appSrc.includes('"ai-ch-title"'), "三支 AI 命名須納入 runWithBusyButton");
    assert(appSrc.includes('closeModal("chapter-adjust-modal")'), "重切分確認送出後須自動關閉彈窗");
    assert(appSrc.includes("bindLibraryDragToFolder"), "書櫃須具備長按拖曳進資料夾引擎");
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
    assert(barHtml.includes("全部教材 (4)"), "全部教材計數應為 4: " + barHtml);
    assert(barHtml.includes("未分類 (2)"), "空值與失效 folderId 皆應歸未分類共 2 本: " + barHtml);
    assert(barHtml.includes("生化 (1)") && barHtml.includes("解剖 (1)"), "自訂資料夾計數應精準為 1: " + barHtml);
    assert(listHtml.includes("生成中"), "佇列中有任務的書卡須顯示生成中");

    // 4) 靜態通則：renderLibraryView 線性 Map 與 index.html data-action 零孤兒
    const libStart = appSrc.indexOf("function renderLibraryView()");
    const nextFnMatch = appSrc.slice(libStart + 30).match(/\n  (?:async )?function /);
    const libEnd = nextFnMatch ? libStart + 30 + nextFnMatch.index : appSrc.length;
    const libBody = appSrc.slice(libStart, libEnd);
    assert(libBody.includes("folderCounts") && libBody.includes("queueCountByBook"), "renderLibraryView 須使用線性計數 Map");
    assert(!libBody.includes("genQueue.filter("), "renderLibraryView 不得在書卡迴圈內線性 filter genQueue");

    const combinedSrc = getAllFrontendSource();
    const htmlActions = [...new Set([...htmlSrc.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]))];
    const orphanActions = htmlActions.filter((a) => !combinedSrc.includes('"' + a + '"') && !combinedSrc.includes("'" + a + "'"));
    assert.deepStrictEqual(orphanActions, [], "index.html 出現未在前端模組或 app.js 處理的孤兒 data-action");
  });

  await runTest("E20. v156 批次3通則：confirmResetAll清IDB與重置鎖、deleteFolderById雙軌正規化、renderSettingsQueueTab線性與50筆上限及1秒跳秒器", async () => {
    const { api, sandbox, getEl, setConfirmResult } = createEnv();

    // 1) deleteFolderById 雙軌入口皆將未分類正規化為 "" 並重置 libFolderFilter
    api.state.folders = [
      { id: "f_bio", name: "生化", icon: "🧬" },
      { id: "f_ana", name: "解剖", icon: "🦴" },
    ];
    api.state.books = [
      { id: "b1", title: "酵素學", folderId: "f_bio", updatedAt: 1, chapters: [] },
      { id: "b2", title: "頭頸解剖", folderId: "f_ana", updatedAt: 1, chapters: [] },
    ];
    api.state.libFolderFilter = "f_bio";
    setConfirmResult(true);
    await api.handleAction("delete-folder", { dataset: { fid: "f_bio", fname: "生化" } });
    assert.strictEqual(api.state.books[0].folderId, "", "delete-folder 刪除後教材 folderId 須正規化為空字串");
    assert.strictEqual(api.state.libFolderFilter, "all", "刪除目前篩選中的資料夾後須切回 all");

    api.state.libFolderFilter = "f_ana";
    await api.handleAction("confirm-delete-folder", { dataset: {} });
    assert.strictEqual(api.state.books[1].folderId, "", "confirm-delete-folder 刪除後教材 folderId 須正規化為空字串");
    assert.strictEqual(api.state.folders.length, 0, "兩個資料夾皆應已移除");

    // 2) renderSettingsQueueTab：65 筆佇列預設 50 筆上限、非連續章節索引正確對應標題、展開/收合與 1 秒跳秒器啟停
    const chapters65 = [];
    const queue65 = [];
    for (let i = 0; i < 65; i++) {
      const realIdx = i * 2 + 10; // 刻意使用非連續章節索引，驗證 findChapterByIdx
      chapters65.push({ index: realIdx, title: "自訂單元_" + realIdx, postCount: 0, status: "pending" });
      queue65.push({ bookId: "b_long", chapterIdx: realIdx });
    }
    api.state.books = [{ id: "b_long", title: "長佇列壓力教材", folderId: "", chapters: chapters65 }];
    api.activeGenTask = null;
    api.genQueue = queue65;
    api.renderSettingsQueueTab();
    const panelHtml50 = getEl("settings-queue-container").innerHTML;
    const rows50 = (panelHtml50.match(/class="queue-drag-row"/g) || []).length;
    assert.strictEqual(rows50, 50, "主佇列面板 65 筆預設應只渲染 50 筆，實際為 " + rows50);
    assert(panelHtml50.includes("自訂單元_10"), "非連續章節索引須透過 findChapterByIdx 顯示正確標題");
    assert(panelHtml50.includes("展開全部（還有 15 筆待處理）"), "須顯示剩餘 15 筆展開按鈕");

    await api.handleAction("queue-show-all", { dataset: {} });
    const panelHtml65 = getEl("settings-queue-container").innerHTML;
    const rows65 = (panelHtml65.match(/class="queue-drag-row"/g) || []).length;
    assert.strictEqual(rows65, 65, "展開全部後主佇列面板應渲染 65 筆，實際為 " + rows65);
    assert(panelHtml65.includes("收合為只顯示前 50 筆"), "展開後須出現收合按鈕");

    await api.handleAction("queue-collapse-list", { dataset: {} });
    const rowsBack = (getEl("settings-queue-container").innerHTML.match(/class="queue-drag-row"/g) || []).length;
    assert.strictEqual(rowsBack, 50, "收合後須回到 50 筆，實際為 " + rowsBack);

    // 2b) 1 秒跳秒器：僅於 #settings-modal 開啟、#stab-queue 顯示且有進行中任務時啟動，離開或結束即停錶
    getEl("settings-modal").classList.remove("hidden");
    getEl("stab-queue").classList.remove("hidden");
    api.activeGenTask = { bookId: "b_long", chapterIdx: 10 };
    api.activeGenStartedAt = Date.now() - 3000;
    api.renderSettingsQueueTab();
    const activeHtml = getEl("settings-queue-container").innerHTML;
    assert(activeHtml.includes("data-queue-live-sec"), "進行中任務須含 data-queue-live-sec 標記");
    assert(activeHtml.includes("data-queue-live-eta"), "進行中任務須含 data-queue-live-eta 標記");
    assert.strictEqual(api.getSettingsQueueTickerActive(), true, "佇列分頁可見且有進行中任務時須啟動 1 秒跳秒器");

    getEl("stab-queue").classList.add("hidden");
    api.syncSettingsQueueTicker();
    assert.strictEqual(api.getSettingsQueueTickerActive(), false, "切換離開佇列分頁須立即停錶");

    getEl("stab-queue").classList.remove("hidden");
    api.activeGenTask = null;
    api.syncSettingsQueueTicker();
    assert.strictEqual(api.getSettingsQueueTickerActive(), false, "無進行中任務時不得啟動跳秒器");
    getEl("settings-modal").classList.add("hidden");

    // 3) confirmResetAll：清空 localStorage 與 IndexedDB 並立起 __xstudyResetting 防重整瞬間寫回
    sandbox.localStorage.setItem("xstudy_test_key", "1");
    await api.PersistentDB.setKV("books_v3", [{ id: "b_old" }]);
    await api.PersistentDB.setChapter("b_old__0", { rawText: "hello", posts: [] });
    await api.confirmResetAll();
    assert.strictEqual(sandbox.__xstudyResetting, true, "confirmResetAll 須立起 __xstudyResetting 鎖阻斷 flushOnLeave");
    assert.strictEqual(sandbox.localStorage.getItem("xstudy_test_key"), null, "confirmResetAll 須清空 xstudy_ localStorage");
    assert.strictEqual(await api.PersistentDB.getKV("books_v3"), null, "confirmResetAll 須清空 IndexedDB kv");
    assert.strictEqual(await api.PersistentDB.getChapter("b_old__0"), null, "confirmResetAll 須清空 IndexedDB chapters");

    // 4) 靜態通則：flushOnLeave 具重置鎖、renderSettingsQueueTab 不含迴圈內 state.books.find
    assert(appSrc.includes("if (window.__xstudyResetting) return;"), "flushOnLeave 須檢查 __xstudyResetting");
    const gpStart = appSrc.indexOf("function renderSettingsQueueTab()");
    const gpNext = appSrc.slice(gpStart + 35).match(/\n  (?:async )?function /);
    const gpBody = appSrc.slice(gpStart, gpNext ? gpStart + 35 + gpNext.index : appSrc.length);
    assert(!gpBody.includes("state.books.find("), "renderSettingsQueueTab 不得在渲染內使用 state.books.find");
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

    // 3) removeSelectedQueueItems：僅回報實際移除數，殘留已消化鍵不虛報
    const toastWrap = getEl("toast-wrap");
    api.genQueue = [
      { bookId: "b_gap", chapterIdx: 2 },
      { bookId: "b_gap", chapterIdx: 5 }
    ];
    api.queueSelectedKeys.clear();
    api.queueSelectedKeys.add("b_gap__2");
    api.queueSelectedKeys.add("b_gap__99");
    api.queueSelectedKeys.add("b_gone__0");
    api.removeSelectedQueueItems();
    assert.strictEqual(api.genQueue.length, 1, "僅應移除存在於佇列的 1 項");
    const toast1 = toastWrap.children[toastWrap.children.length - 1].textContent;
    assert(toast1.includes("1 項"), "Toast 須回報實際移除 1 項而非 3 項，實際：" + toast1);

    api.queueSelectedKeys.clear();
    api.queueSelectedKeys.add("b_already_done__7");
    api.removeSelectedQueueItems();
    const toast0 = toastWrap.children[toastWrap.children.length - 1].textContent;
    assert(toast0.includes("不在排隊清單中"), "實際移除 0 項時應提示已不在排隊清單中，實際：" + toast0);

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

    // 2) merge-staged-ch 越界保護與合併後重編索引（清除殘留 idx）
    api.stagedUploads = [{
      fileName: "合併測試.pdf",
      contentHash: "",
      imageMode: "none",
      pageImages: {},
      pages: [{ pageNum: 1 }, { pageNum: 2 }, { pageNum: 3 }],
      chapters: [
        { index: 0, idx: 99, title: "A", startPage: 1, endPage: 1, rawText: "aaa" },
        { index: 2, idx: 88, title: "B", startPage: 2, endPage: 2, rawText: "bbb" },
        { index: 5, idx: 77, title: "C", startPage: 3, endPage: 3, rawText: "ccc" }
      ]
    }];
    await api.handleAction("merge-staged-ch", { dataset: { sidx: "0", cidx: "9" } });
    assert.strictEqual(api.stagedUploads[0].chapters.length, 3, "merge-staged-ch 越界 cidx 須忽略");
    await api.handleAction("merge-staged-ch", { dataset: { sidx: "0", cidx: "1" } });
    const mergedChs = api.stagedUploads[0].chapters;
    assert.strictEqual(mergedChs.length, 2, "合併後應剩 2 章");
    assert.strictEqual(mergedChs[0].endPage, 2);
    assert.strictEqual(mergedChs[0].rawText, "aaa\n\nbbb");
    assert.strictEqual(mergedChs[0].index, 0);
    assert.strictEqual(mergedChs[1].index, 1);
    assert.strictEqual(mergedChs[0].idx, undefined, "合併重編索引須清除舊 idx 避免讀到過期編號");
    assert.strictEqual(mergedChs[1].idx, undefined);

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
    const rsuBody = sliceFn("function renderStagedUploads(");
    assert(rsuBody.includes("new Map()") && !rsuBody.includes("state.books.find("), "renderStagedUploads 須使用 Map 線性比對 contentHash");
    assert(!rsuBody.includes("🖼️"), "renderStagedUploads 不得含裝飾性 Emoji");
    assert(appSrc.includes('data-action="gen-ch" data-book-id="'), "章節列 gen-ch 按鈕須帶 data-book-id");
    assert(appSrc.includes('data-action="open-ch" data-book-id="'), "章節列 open-ch 按鈕須帶 data-book-id");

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

  await runTest("E24. 同步 S1 防線：readGDriveJson 錯誤區分、統一互斥鎖、衝突不遞迴與索引版號清暫態", async () => {
    const mkRes = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
      json: async () => JSON.parse(body)
    });

    // 1) readGDriveJson 區分查無檔案/404 與 HTTP 非 OK/空內容/損毀 JSON
    {
      const { api, setMockFetch, cleanupTimers } = createEnv();
      try {
        api.setGDriveLoggedIn(true);

        // 1A) 查無檔案 -> null
        setMockFetch(async () => mkRes(200, JSON.stringify({ files: [] })));
        assert.strictEqual(await api.readGDriveJson("fid", "index.json"), null, "查無檔案應回傳 null");

        // 1B) 檔案清單有 ID 但下載 404 -> null
        setMockFetch(async (url) => {
          if (url.includes("?q=")) return mkRes(200, JSON.stringify({ files: [{ id: "file_1" }] }));
          return mkRes(404, "not found");
        });
        assert.strictEqual(await api.readGDriveJson("fid", "index.json"), null, "HTTP 404 應回傳 null");

        // 1C) 下載 HTTP 503 -> 必須拋錯，絕不可回傳 null 擊穿 CAS
        setMockFetch(async (url) => {
          if (url.includes("?q=")) return mkRes(200, JSON.stringify({ files: [{ id: "file_1" }] }));
          return mkRes(503, "Service Unavailable");
        });
        let err503 = null;
        try { await api.readGDriveJson("fid", "index.json"); } catch (e) { err503 = e; }
        assert(err503 && /503/.test(err503.message), "HTTP 503 必須拋錯而非吞成 null");

        // 1D) 空白內容 -> 必須拋錯
        setMockFetch(async (url) => {
          if (url.includes("?q=")) return mkRes(200, JSON.stringify({ files: [{ id: "file_1" }] }));
          return mkRes(200, "   ");
        });
        let errEmpty = null;
        try { await api.readGDriveJson("fid", "index.json"); } catch (e) { errEmpty = e; }
        assert(errEmpty && /空/.test(errEmpty.message), "空白內容必須拋錯而非回傳 null");

        // 1E) JSON 損毀 -> 必須拋錯
        setMockFetch(async (url) => {
          if (url.includes("?q=")) return mkRes(200, JSON.stringify({ files: [{ id: "file_1" }] }));
          return mkRes(200, "{broken_json");
        });
        let errJson = null;
        try { await api.readGDriveJson("fid", "index.json"); } catch (e) { errJson = e; }
        assert(errJson && /JSON/.test(errJson.message), "損毀 JSON 必須拋錯而非回傳 null");

        // 1F) 正常 JSON -> 正確解析
        setMockFetch(async (url) => {
          if (url.includes("?q=")) return mkRes(200, JSON.stringify({ files: [{ id: "file_1" }] }));
          return mkRes(200, JSON.stringify({ syncRev: 8, ok: true }));
        });
        const good = await api.readGDriveJson("fid", "index.json");
        assert.strictEqual(good.syncRev, 8, "正常 JSON 須正確解析");
      } finally {
        cleanupTimers();
      }
    }

    // 2) load_index 拋錯（HTTP 503 / 損毀）時 DriveSync.flush 絕不可寫入雲端
    {
      const { api, lsMap, cleanupTimers } = createEnv();
      try {
        api.DriveSync.cfg.connected = true;
        api.setGDriveLoggedIn(true);
        api.DriveSync.hydrated = true;
        api.DriveSync.cloudVersionBlocked = false;
        api.DriveSync.setLocalBaseRev(3);
        api.DriveSync.dirtyIndex = true;
        let saved = 0;
        api.DriveSync.call = async (act) => {
          if (act === "load_index") throw new Error("讀取雲端檔案 index.json 失敗（HTTP 503）");
          if (act === "save_index" || act === "save_book") saved++;
          return { ok: true };
        };
        await api.DriveSync.flush();
        assert.strictEqual(saved, 0, "load_index 失敗時絕不可跳過 CAS 直接覆蓋雲端");
        assert.strictEqual(api.DriveSync.dirtyIndex, true, "load_index 失敗須保留 dirtyIndex");
        assert.strictEqual(lsMap.get("xstudy_pending_index_sync"), "1", "load_index 失敗須保留 pending 旗標");
        assert.strictEqual(api.DriveSync.inFlight, false, "失敗後須釋放 inFlight");
      } finally {
        cleanupTimers();
      }
    }

    // 3) 衝突改拉雲端：禁止 finally 遞迴重入、禁止搶跑反推、且 cancel 時鎖回 hydrated=false
    {
      const { api, lsMap, cleanupTimers } = createEnv();
      try {
        api.DriveSync.cfg.connected = true;
        api.DriveSync.cfg.autoSync = true;
        api.setGDriveLoggedIn(true);
        api.DriveSync.hydrated = true;
        api.DriveSync.cloudVersionBlocked = false;
        api.DriveSync.setLocalBaseRev(2);
        api.DriveSync.dirtyIndex = true;
        lsMap.set("xstudy_pending_index_sync", "1");

        let loadIndexCalls = 0;
        let loadAllCalls = 0;
        let saveIndexCalls = 0;
        api.DriveSync.call = async (act) => {
          if (act === "load_index") {
            loadIndexCalls++;
            return { ok: true, data: { syncRev: 5, lastWriterAppVerNum: 156, schemaVersion: 6 } };
          }
          if (act === "load_all") {
            loadAllCalls++;
            return {
              ok: true,
              index: { syncRev: 5, lastWriterAppVerNum: 156, schemaVersion: 6, folders: [], books: [] },
              books: {}
            };
          }
          if (act === "save_index") saveIndexCalls++;
          return { ok: true };
        };
        await api.DriveSync.flush();
        assert.strictEqual(loadIndexCalls, 1, "衝突拉取結束後絕不可遞迴重入第二次 load_index");
        assert.strictEqual(loadAllCalls, 1, "衝突時應恰好拉取雲端一次");
        assert.strictEqual(saveIndexCalls, 0, "衝突時不可覆蓋雲端");
        assert.strictEqual(api.DriveSync.localBaseRev, 5, "衝突拉取成功後 localBaseRev 須推進至 5");
        assert.strictEqual(api.DriveSync.debounceTimer, null, "衝突拉取後 applyRestoredPayload 不得排程反推 debounce");
        assert.strictEqual(api.DriveSync.inFlight, false, "衝突拉取結束後 inFlight 須釋放");
      } finally {
        cleanupTimers();
      }
    }

    // 3B) 衝突拉取時使用者取消套用 (aborted) -> 不可遞迴、localBaseRev 不動、hydrated 鎖回 false
    {
      const env = createEnv();
      const { api, cleanupTimers } = env;
      try {
        api.DriveSync.cfg.connected = true;
        api.DriveSync.cfg.autoSync = true;
        api.setGDriveLoggedIn(true);
        api.DriveSync.hydrated = true;
        api.DriveSync.cloudVersionBlocked = false;
        api.DriveSync.setLocalBaseRev(2);
        api.state.folders = [{ id: "f1", name: "F", icon: "📁" }];
        api.state.books = [{ id: "bk1", title: "本地書", folderId: "f1", updatedAt: 5000, chapters: [{ index: 0, title: "C0", status: "ready" }] }];
        api.DriveSync.dirtyIndex = true;
        let loadIndexCalls = 0;
        let saveIndexCalls = 0;
        api.DriveSync.call = async (act) => {
          if (act === "load_index") {
            loadIndexCalls++;
            return { ok: true, data: { syncRev: 6, lastWriterAppVerNum: 156, schemaVersion: 6 } };
          }
          if (act === "load_all") {
            return {
              ok: true,
              index: {
                syncRev: 6, lastWriterAppVerNum: 156, schemaVersion: 6, folders: [],
                books: [{ id: "bk1", title: "本地書", folderId: "", updatedAt: 1000, chapters: [] }]
              },
              books: {}
            };
          }
          if (act === "save_index") saveIndexCalls++;
          return { ok: true };
        };
        env.setConfirmResult(false);
        await api.DriveSync.flush();
        assert.strictEqual(loadIndexCalls, 1, "取消套用後絕不可遞迴觸發第二次 flush");
        assert.strictEqual(saveIndexCalls, 0, "取消套用後不可上傳覆蓋雲端");
        assert.strictEqual(api.DriveSync.localBaseRev, 2, "取消套用時 localBaseRev 不得前進");
        assert.strictEqual(api.DriveSync.hydrated, false, "取消套用時 hydrated 須鎖回 false");
        assert.strictEqual(api.DriveSync.inFlight, false, "取消套用後 inFlight 須釋放");
      } finally {
        cleanupTimers();
      }
    }

    // 4) 統一同步互斥鎖：手動 push / 手動 pull / 背景 flush 任一進行中時，其餘入口必須擋下
    {
      const mkDeferred = () => {
        let resolve;
        const promise = new Promise((r) => { resolve = r; });
        return { promise, resolve };
      };

      // 4A) handleDrivePush 進行中 -> 擋住 flush 與 handleDrivePull
      {
        const { api, cleanupTimers } = createEnv();
        try {
          api.DriveSync.cfg.connected = true;
          api.setGDriveLoggedIn(true);
          api.DriveSync.hydrated = true;
          api.DriveSync.dirtyIndex = true;
          const gate = mkDeferred();
          let calls = [];
          api.DriveSync.call = async (act) => {
            calls.push(act);
            if (act === "load_index") return await gate.promise;
            return { ok: true };
          };
          const pushP = api.handleDrivePush();
          await Promise.resolve();
          await api.DriveSync.flush();
          const pullRes = await api.handleDrivePull({ silent: true });
          assert.strictEqual(pullRes && pullRes.busy, true, "push 進行中時 handleDrivePull 須回傳 busy");
          assert.deepStrictEqual(calls, ["load_index"], "push 進行中時 flush 與 pull 不可再發請求");
          gate.resolve({ ok: true, data: { syncRev: 1, schemaVersion: 7 } });
          await pushP;
          // 同時驗證 5) handleDrivePush 攔截 remoteSchema > 6
          assert.strictEqual(api.DriveSync.cloudVersionBlocked, true, "handleDrivePush 遇 schemaVersion > 6 須鎖定上傳");
        } finally {
          cleanupTimers();
        }
      }

      // 4B) handleDrivePull 進行中 -> 擋住 flush 與 handleDrivePush
      {
        const { api, cleanupTimers } = createEnv();
        try {
          api.DriveSync.cfg.connected = true;
          api.setGDriveLoggedIn(true);
          api.DriveSync.hydrated = true;
          api.DriveSync.dirtyIndex = true;
          const gate = mkDeferred();
          let calls = [];
          api.DriveSync.call = async (act) => {
            calls.push(act);
            if (act === "load_all") return await gate.promise;
            return { ok: true };
          };
          const pullP = api.handleDrivePull({ silent: true });
          await Promise.resolve();
          await api.DriveSync.flush();
          const pushRes = await api.handleDrivePush();
          assert.strictEqual(pushRes && pushRes.busy, true, "pull 進行中時 handleDrivePush 須回傳 busy");
          assert.deepStrictEqual(calls, ["load_all"], "pull 進行中時 flush 與 push 不可再發請求");
          gate.resolve({ ok: true, index: null, books: {} });
          await pullP;
        } finally {
          cleanupTimers();
        }
      }

      // 4C) 背景 DriveSync.flush 進行中 -> 擋住 handleDrivePush 與外部 handleDrivePull
      {
        const { api, cleanupTimers } = createEnv();
        try {
          api.DriveSync.cfg.connected = true;
          api.setGDriveLoggedIn(true);
          api.DriveSync.hydrated = true;
          api.DriveSync.dirtyIndex = true;
          const gate = mkDeferred();
          let calls = [];
          api.DriveSync.call = async (act) => {
            calls.push(act);
            if (act === "load_index") return await gate.promise;
            return { ok: true };
          };
          const flushP = api.DriveSync.flush();
          await Promise.resolve();
          const pushRes = await api.handleDrivePush();
          const pullRes = await api.handleDrivePull({ silent: true });
          assert.strictEqual(pushRes && pushRes.busy, true, "flush 進行中時 handleDrivePush 須回傳 busy");
          assert.strictEqual(pullRes && pullRes.busy, true, "flush 進行中時外部 handleDrivePull 須回傳 busy");
          assert.deepStrictEqual(calls, ["load_index"], "flush 進行中時外部推拉不可再發請求");
          gate.resolve({ ok: true, data: { syncRev: 1, lastWriterAppVerNum: 156, schemaVersion: 6 } });
          await flushP;
        } finally {
          cleanupTimers();
        }
      }
    }

    // 6) buildSettingsIndex 補版號、syncRev、selectedChapterIdx，濾除 _ 暫態欄位且不改動記憶體原物件
    {
      const { api, cleanupTimers } = createEnv();
      try {
        api.DriveSync.setLocalBaseRev(12);
        api.state.selectedChapterIdx = 5;
        const rawBook = {
          id: "bk_clean_e24",
          title: "乾淨索引測試",
          chapters: [{ index: 2, title: "Ch2" }],
          _imgsSynced: true,
          _isPriority: true
        };
        api.state.books = [rawBook];
        const idx = api.buildSettingsIndex();
        assert.strictEqual(idx.lastWriterAppVerNum, api.getSyncAppVerNum(), "索引須帶 lastWriterAppVerNum");
        assert.strictEqual(idx.lastWriterAppVer, "v" + api.getSyncAppVerNum(), "索引須帶 lastWriterAppVer");
        assert.strictEqual(idx.syncRev, 12, "索引須帶目前 syncRev");
        assert.strictEqual(idx.selectedChapterIdx, 5, "索引須帶 selectedChapterIdx");
        assert.strictEqual(idx.books[0]._imgsSynced, undefined, "索引不得包含暫態欄位 _imgsSynced");
        assert.strictEqual(idx.books[0]._isPriority, undefined, "索引不得包含暫態欄位 _isPriority");
        assert.strictEqual(rawBook._imgsSynced, true, "不得破壞記憶體中原書本的 _imgsSynced");
        assert.strictEqual(rawBook.updatedAt, undefined, "buildSettingsIndex 不得副作用改寫原書本 updatedAt");
      } finally {
        cleanupTimers();
      }
    }
  });

  await runTest("E25. 同步 S2 雙機模擬（FakeGoogleDrive）：離線刪書不復活、覆蓋必更圖、分頁與單書失敗不推 rev", async () => {
    const { createFakeGoogleDrive } = require("./fake_gdrive");

    // 1) 離線刪書後冷重整（清空記憶體 deletedBooks，僅留 localStorage）-> handleDrivePush 補刪雲端書檔
    {
      const drive = createFakeGoogleDrive();
      const folder = drive.seedFolder("X-Study_推學教材庫", "fld_s2");
      const bookA = { id: "bk_a", title: "書A", updatedAt: 1000, bookRev: 1, chapters: [{ index: 0, title: "Ch0", status: "ready" }] };
      const bookB = { id: "bk_b", title: "書B", updatedAt: 1000, bookRev: 1, chapters: [{ index: 0, title: "Ch0", status: "ready" }] };
      drive.seedFile(folder.id, "book_bk_a.json", { meta: bookA, chaptersData: {} });
      drive.seedFile(folder.id, "book_bk_b.json", { meta: bookB, chaptersData: {} });
      drive.seedFile(folder.id, "index.json", { schemaVersion: 6, syncRev: 1, lastWriterAppVerNum: 156, books: [bookA, bookB] });

      const phone = createEnv();
      try {
        phone.setMockFetch(drive.fetch);
        phone.api.DriveSync.cfg.connected = true;
        phone.api.setGDriveLoggedIn(true);
        phone.api.DriveSync.setLocalBaseRev(1);
        phone.api.state.books = [bookA, bookB];
        await phone.api.deleteBookCompletely("bk_b");
        assert.strictEqual(phone.lsMap.get("xstudy_deleted_books_v1"), JSON.stringify({ bk_b: true }), "刪書須持久化 deletedBooks");

        // 模擬冷重整：新建獨立沙盒但沿用 phone.lsMap（記憶體 deletedBooks 歸零）
        const phoneReloaded = createEnv();
        try {
          phoneReloaded.lsMap.clear();
          for (const [k, v] of phone.lsMap.entries()) phoneReloaded.lsMap.set(k, v);
          // 重新以同一 lsMap 建環境
        } finally {
          phoneReloaded.cleanupTimers();
        }
        const env2 = createEnv();
        try {
          // 灌入持久化佇列到 lsMap 後重跑 createEnv 邏輯（直接用同 lsMap 實測）
          const sharedLs = phone.lsMap;
          const { api, setMockFetch, cleanupTimers } = (() => {
            const e = createEnv();
            for (const [k, v] of sharedLs.entries()) e.lsMap.set(k, v);
            e.api.DriveSync.deletedBooks = JSON.parse(sharedLs.get("xstudy_deleted_books_v1") || "{}");
            e.api.DriveSync.dirtyIndex = true;
            e.api.DriveSync.hydrated = true;
            e.api.DriveSync.cfg.connected = true;
            e.api.setGDriveLoggedIn(true);
            e.api.DriveSync.setLocalBaseRev(1);
            e.api.state.books = [bookA];
            e.setMockFetch(drive.fetch);
            return e;
          })();
          await api.handleDrivePush();
          const names = drive.listFiles().map((f) => f.name);
          assert(!names.includes("book_bk_b.json"), "handleDrivePush 須補刪雲端已刪除書檔 book_bk_b.json");
          assert(names.includes("book_bk_a.json"), "保留教材 book_bk_a.json 須仍在雲端");
          cleanupTimers();
        } finally {
          env2.cleanupTimers();
        }
      } finally {
        phone.cleanupTimers();
      }
    }

    // 2) 覆蓋舊書（同 ID 新圖）後上傳 -> 雲端 book_*_imgs.json 必須更新為新圖
    {
      const drive = createFakeGoogleDrive();
      const folder = drive.seedFolder("X-Study_推學教材庫", "fld_img");
      drive.seedFile(folder.id, "book_bk_img_imgs.json", { id: "bk_img", chaptersData: { 0: { pageImages: { "1": "OLD_IMG_V1" } } } });
      drive.seedFile(folder.id, "index.json", { schemaVersion: 6, syncRev: 1, lastWriterAppVerNum: 156, books: [] });

      const env = createEnv();
      try {
        env.setMockFetch(drive.fetch);
        env.api.DriveSync.cfg.connected = true;
        env.api.setGDriveLoggedIn(true);
        env.api.DriveSync.setLocalBaseRev(1);
        env.api.state.books = [{
          id: "bk_img", title: "圖書", bookRev: 1, _imgsSynced: true, _imgsSyncedRev: 1,
          chapters: [{ index: 0, title: "Ch0", status: "ready" }]
        }];
        env.api.chapterCache["bk_img__0"] = {
          bookId: "bk_img", index: 0, posts: [], pageImages: { "1": "NEW_IMG_V2" }
        };
        env.api.DriveSync.dirtyBooks = { bk_img: true };
        env.api.DriveSync.dirtyIndex = true;
        env.api.DriveSync.hydrated = true;

        await env.api.DriveSync.flush();
        const rawImgs = drive.getFileContent("book_bk_img_imgs.json", folder.id);
        assert(rawImgs && rawImgs.includes("NEW_IMG_V2") && !rawImgs.includes("OLD_IMG_V1"), "覆蓋上傳後雲端圖片檔須更新為 NEW_IMG_V2");
      } finally {
        env.cleanupTimers();
      }
    }

    // 3) nextPageToken 分頁 + 單書下載 503 失敗 -> 不推進 localBaseRev 且保留 hydrated=false
    {
      const drive = createFakeGoogleDrive({ pageSize: 1 });
      const folder = drive.seedFolder("X-Study_推學教材庫", "fld_page");
      const b1 = { id: "bk_1", title: "第一本", updatedAt: 2000, bookRev: 2, chapters: [{ index: 0, title: "Ch0", status: "ready" }] };
      const b2 = { id: "bk_2", title: "第二本", updatedAt: 2000, bookRev: 2, chapters: [{ index: 0, title: "Ch0", status: "ready" }] };
      drive.seedFile(folder.id, "book_bk_1.json", { meta: b1, chaptersData: { 0: { posts: [], pageImages: {} } } });
      drive.seedFile(folder.id, "book_bk_2.json", { meta: b2, chaptersData: { 0: { posts: [], pageImages: {} } } });
      drive.seedFile(folder.id, "index.json", { schemaVersion: 6, syncRev: 7, lastWriterAppVerNum: 156, books: [b1, b2] });
      drive.faults.getFailByName["book_bk_2.json"] = 1;

      const env = createEnv();
      try {
        env.setMockFetch(drive.fetch);
        env.api.DriveSync.cfg.connected = true;
        env.api.setGDriveLoggedIn(true);
        env.api.DriveSync.setLocalBaseRev(1);

        await env.api.DriveSync.autoCheckRemoteOnBoot();
        assert.strictEqual(env.api.DriveSync.localBaseRev, 1, "單書下載失敗時絕不可推進 localBaseRev 至 7");
        assert.strictEqual(env.api.DriveSync.hydrated, false, "單書下載失敗時須維持 hydrated=false");

        // 第二次重試（分頁仍啟用，但故障已解除）-> 成功拉齊 rev 7
        await env.api.DriveSync.autoCheckRemoteOnBoot();
        assert.strictEqual(env.api.DriveSync.localBaseRev, 7, "分頁重試成功後須推進 localBaseRev 至 7");
        assert.strictEqual(env.api.DriveSync.hydrated, true, "分頁重試成功後須解鎖 hydrated=true");
      } finally {
        env.cleanupTimers();
      }
    }
  });


  await runTest("E26. 同步 S3 雙機模擬：TOCTOU 二次核對、清空書單與未同步防護、跳號跳轉、縮章清幽靈、單引號與垃圾桶刪除", async () => {
    const { createFakeGoogleDrive } = require("./fake_gdrive");

    // 1) TOCTOU：手機寫完書檔、尚未寫 index.json 時平板搶先推進 rev -> 手機中止覆蓋並保留平板書單
    {
      const drive = createFakeGoogleDrive();
      const folder = drive.seedFolder("X-Study_推學教材庫", "fld_toctou");
      const bookPhone = { id: "bk_phone", title: "手機書", updatedAt: 1000, bookRev: 1, chapters: [{ index: 0, title: "Ch0", status: "ready" }] };
      const bookTablet = { id: "bk_tab", title: "平板書", updatedAt: 2000, bookRev: 1, chapters: [{ index: 0, title: "Ch0", status: "ready" }] };
      drive.seedFile(folder.id, "index.json", { schemaVersion: 6, syncRev: 1, lastWriterAppVerNum: 156, books: [bookPhone] });
      drive.seedFile(folder.id, "book_bk_tab.json", { meta: bookTablet, chaptersData: { 0: { posts: [], pageImages: {} } } });

      let injected = false;
      const interceptFetch = async (url, init) => {
        const res = await drive.fetch(url, init);
        if (!injected && init && init.method === "POST" && String(url).includes("uploadType=multipart") && String(init.body || "").includes("book_bk_phone.json")) {
          injected = true;
          const idxFile = drive.listFiles().find((f) => f.name === "index.json");
          const tabRes = await drive.fetch(`https://www.googleapis.com/upload/drive/v3/files/${idxFile.id}?uploadType=multipart`, {
            method: "PATCH",
            headers: { "Content-Type": "multipart/related; boundary=b_tab" },
            body:
              "\r\n--b_tab\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
              JSON.stringify({ name: "index.json", mimeType: "application/json" }) +
              "\r\n--b_tab\r\nContent-Type: application/json\r\n\r\n" +
              JSON.stringify({ schemaVersion: 6, syncRev: 5, lastWriterAppVerNum: 156, books: [bookPhone, bookTablet] }) +
              "\r\n--b_tab--\r\n"
          });
          assert.strictEqual(tabRes.ok, true, "平板搶寫 index.json 須成功");
        }
        return res;
      };

      const env = createEnv();
      try {
        env.setMockFetch(interceptFetch);
        env.api.DriveSync.cfg.connected = true;
        env.api.setGDriveLoggedIn(true);
        env.api.DriveSync.hydrated = true;
        env.api.DriveSync.setLocalBaseRev(1);
        env.api.state.books = [bookPhone];
        env.api.chapterCache["bk_phone__0"] = { bookId: "bk_phone", index: 0, posts: [], pageImages: {} };
        env.api.DriveSync.dirtyBooks = { bk_phone: true };
        env.api.DriveSync.dirtyIndex = true;
        env.setConfirmResult(true);

        await env.api.DriveSync.flush();
        const remoteIdx = JSON.parse(drive.getFileContent("index.json", folder.id));
        assert.strictEqual(injected, true, "測試須成功注入平板搶寫事件");
        assert.strictEqual(remoteIdx.syncRev, 5, "TOCTOU 偵測到搶寫後，手機絕不可覆蓋平板的 rev 5");
        assert(remoteIdx.books.some((b) => b.id === "bk_tab"), "平板剛寫入的 bk_tab 不可被抹掉");
      } finally {
        env.cleanupTimers();
      }
    }

    // 2) 雲端清空書單 (books: []) + detectSyncRegression 未同步新書與部分資料夾盲區
    {
      const env = createEnv();
      try {
        env.api.DriveSync.setLocalBaseRev(5);
        env.api.state.books = [
          { id: "b1", title: "已上傳1", folderId: "f1", updatedAt: 1000, chapters: [{ index: 0 }] },
          { id: "b2", title: "已上傳2", folderId: "f1", updatedAt: 1000, chapters: [{ index: 0 }] },
          { id: "b3", title: "已上傳3", folderId: "f1", updatedAt: 1000, chapters: [{ index: 0 }] },
          { id: "b_local", title: "離線新增", folderId: "", updatedAt: 5000, chapters: [{ index: 0 }] }
        ];
        env.api.DriveSync.dirtyBooks = { b_local: true };
        const reasons = env.api.detectSyncRegression({
          syncRev: 9,
          books: [
            { id: "b1", title: "已上傳1", folderId: "f1", updatedAt: 2000, chapters: [{ index: 0 }] },
            { id: "b2", title: "已上傳2", folderId: "", updatedAt: 2000, chapters: [{ index: 0 }] },
            { id: "b3", title: "已上傳3", folderId: "", updatedAt: 2000, chapters: [{ index: 0 }] }
          ]
        });
        assert(reasons.some((r) => r.includes("未上傳新教材")), "高 rev 雲端缺 dirtyBooks 新書須警告");
        assert(reasons.some((r) => r.includes("退回未分類")), "雲端仍有 1 本分類時，2 本退回未分類也須警告");

        env.api.DriveSync.dirtyBooks = {};
        env.setConfirmResult(true);
        await env.api.applyRestoredPayload({ schemaVersion: 6, syncRev: 10, folders: [], books: [] }, {}, null, { source: "manual-pull" });
        assert.strictEqual(env.api.state.books.length, 0, "雲端空書單 [] 後本機須同步清空");
        assert.strictEqual(env.api.state.currentBookId, "", "清空書單後 currentBookId 須歸空");
      } finally {
        env.cleanupTimers();
      }
    }

    // 3) 跳號教材自動跳轉 + 縮章清除幽靈舊章節
    {
      const env = createEnv();
      try {
        env.api.state.books = [{ id: "bk_jump", title: "跳號書", chapters: [{ index: 2, title: "Ch2" }, { index: 5, title: "Ch5" }, { index: 8, title: "Ch8" }] }];
        env.api.state.currentBookId = "";
        env.api.state.selectedChapterIdx = 0;
        env.api.chapterCache["bk_jump__2"] = { posts: [], pageImages: {} };
        env.api.chapterCache["bk_jump__5"] = { posts: [], pageImages: {} };
        env.api.chapterCache["bk_jump__8"] = { posts: [], pageImages: {} };
        env.setConfirmResult(true);
        await env.api.applyRestoredPayload(
          {
            schemaVersion: 6, syncRev: 11,
            books: [{ id: "bk_jump", title: "跳號書", chapters: [{ index: 2, title: "Ch2" }, { index: 5, title: "Ch5" }] }],
            readingState: { updatedAt: Date.now() + 5000, activeBookId: "bk_jump", activeChapterIdx: 5, chapters: { "bk_jump::5": { postId: "p5" } } }
          },
          { bk_jump: { chaptersData: { 2: { posts: [], pageImages: {} }, 5: { posts: [], pageImages: {} } } } },
          null,
          { source: "manual-pull" }
        );
        assert.strictEqual(env.api.state.selectedChapterIdx, 5, "跳號書遠端停在真實 index 5 須正確跳轉");
        assert.strictEqual(env.api.chapterCache["bk_jump__8"], undefined, "縮章移除 Ch8 後幽靈鍵須清除");
        assert(env.api.chapterCache["bk_jump__5"] !== undefined, "有效章節鍵 bk_jump__5 須保留");
      } finally {
        env.cleanupTimers();
      }
    }

    // 4) 單引號跳脫 & deleteGDriveFile 改移垃圾桶 & handleConfirmRestorePackage 守門
    {
      const drive = createFakeGoogleDrive();
      const env = createEnv();
      try {
        env.setMockFetch(drive.fetch);
        env.api.setGDriveLoggedIn(true);
        const fid = await env.api.ensureGDriveFolder("Evan's Books");
        assert(fid, "含單引號資料夾名須正常建立與查詢");
        await env.api.writeGDriveFile(fid, "book_a'b.json", JSON.stringify({ ok: true }), "application/json");
        const readBack = await env.api.readGDriveJson(fid, "book_a'b.json");
        assert.strictEqual(readBack.ok, true, "含單引號檔名須正常讀寫");

        await env.api.deleteGDriveFile(fid, "book_a'b.json");
        assert.strictEqual(drive.listFiles(false).some((f) => f.name === "book_a'b.json"), false, "刪檔後不得留在非垃圾桶清單");
        assert.strictEqual(drive.listFiles(true).some((f) => f.name === "book_a'b.json" && f.trashed === true), true, "刪檔必須移至垃圾桶而非永久 DELETE");

        env.api.setGDriveLoggedIn(false);
        env.api.DriveSync.cfg.connected = false;
        env.getEl("dlg-sync-pkg-input").value = "https://script.google.com/macros/s/test/exec";
        const authRes = await env.api.handleConfirmRestorePackage();
        assert.strictEqual(authRes && authRes.authRequired, true, "未登入還原連線包須提示登入並中止");
        assert.strictEqual(env.api.DriveSync.cfg.connected, false, "未登入不得先寫死 connected=true");
      } finally {
        env.cleanupTimers();
      }
    }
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
        return new Promise((resolve) => {
          resolveAiSplit = () => resolve({
            chapters: [
              { title: "Ch.1 酵素動力學與抑制機制.pdf", startPage: 1, endPage: 2 },
              { title: "Ch.2 別構調節與代謝回饋", startPage: 3, endPage: 4 }
            ]
          });
        });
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
      assert(!api.aiSplittingBookIds.has(String(bookB.id)), "手動指定 exactChapterCount 的第2本不得進入 AI 切章鎖");
      // 鎖定期間不可先排入舊本地章節
      api.enqueueChapters(bookA.id, [0, 1], { silent: true });
      assert(!enqueuedCalls.some((c) => c.bookTitle === "優先教材A"), "AI 切章鎖定期間不得先排入舊本地章節");

      resolveAiSplit();
      if (sandbox.__bgAiSplitPromise) await sandbox.__bgAiSplitPromise;
      assert(!api.aiSplittingBookIds.has(String(bookA.id)), "背景 AI 切章完成後須釋放 aiSplittingBookIds 鎖");
      assert.strictEqual(aiOrder.length, 1, "僅第1本應呼叫 AI 切章，手動章數第2本不可被 AI 重切");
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
  });

  console.log(`\n=== 回歸驗收結果：${passed}/${passed + failed} 通過 ===`);
  if (failed > 0) process.exit(1);
})();
