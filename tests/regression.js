"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const ROOT = path.resolve(__dirname, "..");
const appSrc = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
const htmlSrc = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const swSrc = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
const geminiMdSrc = fs.readFileSync(path.join(ROOT, "GEMINI.md"), "utf8");

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  [PASS]", name);
  } catch (err) {
    failed++;
    console.error("  [FAIL]", name, "->", err && err.stack ? err.stack : err);
  }
}

function createEnv() {
  const lsMap = new Map();
  const idbMap = new Map();
  const deletedChapters = [];
  let confirmCalls = 0;
  let confirmResult = true;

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

  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController,
    Date, Math, JSON, Map, Set, Array, Object, Promise, Error, Number, String, Boolean, RegExp,
    parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent,
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    confirm: () => { confirmCalls++; return confirmResult; },
    alert: () => {},
    scrollTo: () => {},
    innerHeight: 800,
    innerWidth: 400,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ zoom: "1" }),
    addEventListener() {},
    removeEventListener() {},
    history: { replaceState() {}, pushState() {} },
    navigator: { onLine: true, userAgent: "node-regression", serviceWorker: { register: () => Promise.resolve() } },
    location: { href: "https://example.test/", origin: "https://example.test", search: "", hash: "" },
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
                    getAllKeys() { const r = { result: Array.from(idbMap.keys()) }; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; }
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
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => Object.assign(makeEl("tmp"), { tagName: String(tag || "DIV").toUpperCase() }),
      createDocumentFragment: () => makeEl("frag"),
      addEventListener() {},
      removeEventListener() {}
    },
    fetch: () => Promise.reject(new Error("unexpected fetch"))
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
      DriveSync, PersistentDB, persistIndexOnly, findChapterByIdx,
      processGenQueue, resumeGenQueue, handleAction, refreshGenerationUI,
      renderSettingsQueueTab, executeChapterResplit, abortActiveResplit,
      deleteBookCompletely, loadReadingState, saveReadingState,
      applyRestoredPayload, detectSyncRegression, saveTimeMachineSnapshot,
      loadTimeMachineSnapshots, restoreTimeMachineSnapshot, renderTimeMachineUI,
      buildSettingsIndex, getSyncAppVerNum, updateHeader, renderFeed, renderLibraryView,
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
    getConfirmCalls: () => confirmCalls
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
    assert.strictEqual((appSrc.match(/action === "queue-stop-all"/g) || []).length, 1);
    assert.strictEqual((appSrc.match(/action === "queue-remove-item"/g) || []).length, 1);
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

  await runTest("B5. open-gen-error-modal 導向設定頁佇列分頁", async () => {
    const { api } = createEnv();
    const opened = [], tabs = [];
    api.setMockOpenModal((id) => opened.push(id));
    api.setMockSwitchStab((t) => tabs.push(t));
    api.handleAction("open-gen-error-modal", { dataset: {} });
    assert.strictEqual(opened[0], "settings-modal");
    assert.strictEqual(tabs[0], "queue");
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

  console.log(`\n=== 回歸驗收結果：${passed}/${passed + failed} 通過 ===`);
  if (failed > 0) process.exit(1);
})();
