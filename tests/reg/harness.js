"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const ROOT = path.resolve(__dirname, "..", "..");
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
const refArchPath = path.join(ROOT, "REF_ARCH.md");
const refArchMdSrc = fs.existsSync(refArchPath) ? fs.readFileSync(refArchPath, "utf8") : "";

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
              const tx = {
                objectStore() {
                  return {
                    put(v, k) {
                      const key = k !== undefined ? k : (v && v.bookId !== undefined ? String(v.bookId) : undefined);
                      idbMap.set(key, v && v.blob ? v : JSON.parse(JSON.stringify(v)));
                      const r = {}; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r;
                    },
                    get(k) {
                      const val = idbMap.has(k) ? idbMap.get(k) : null;
                      const r = { result: val && val.blob ? val : (val ? JSON.parse(JSON.stringify(val)) : null) };
                      setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r;
                    },
                    delete(k) { idbMap.delete(k); deletedChapters.push(k); const r = {}; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; },
                    getAllKeys() { const r = { result: Array.from(idbMap.keys()) }; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; },
                    clear() { idbMap.clear(); const r = {}; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; },
                    openCursor() {
                      const r = { result: null, onsuccess: null, onerror: null };
                      setTimeout(() => r.onsuccess && r.onsuccess(), 0);
                      return r;
                    },
                  };
                }
              };
              setTimeout(() => { if (typeof tx.oncomplete === "function") tx.oncomplete(); }, 0);
              return tx;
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
      DriveSync, handleGDriveUnauthorized, fetchGDrive, touchBookLastRead, ensureBookFigureIndex, readGDriveJson, ensureGDriveFolder, writeGDriveFile, deleteGDriveFile, detectSyncRegression, chapterCache, PersistentDB, persistIndexOnly, getChapterIdx, findChapterPosByIdx, findChapterByIdx, getNextChapterInfo, renderGenRecoveryCard, syncHeaderChapterUI, buildQuickChapterBarHTML, buildRoundDividerHTML, collectPendingChaptersForBook, handleHeaderScroll, stepScrollCollapseProgress, get stagedUploads() { return stagedUploads; }, set stagedUploads(v) { stagedUploads = v; }, openProgressModal, renderStagedUploads, commitStagedUploads,
      processGenQueue, resumeGenQueue, handleAction, refreshGenerationUI,
      switchStab, renderSettingsQueueTab, enqueueChapters, generateAllPendingChapters, executeChapterResplit, abortActiveResplit,
      deleteBookCompletely, deleteFolderById, confirmResetAll, loadReadingState, saveReadingState, syncSettingsQueueTicker,
      getSettingsQueueTickerActive() { return !!(XS_QUEUE_UI && XS_QUEUE_UI.isSettingsQueueTickerActive && XS_QUEUE_UI.isSettingsQueueTickerActive()); },
      applyRestoredPayload, mergeToggleMapWithTs, detectSyncRegression, saveTimeMachineSnapshot,
      loadTimeMachineSnapshots, restoreTimeMachineSnapshot, renderTimeMachineUI,
      buildSettingsIndex, getSyncAppVerNum, updateHeader, renderFeed, renderLibraryView, checkForAppUpdate, setGenDensity, normalizeGenDensity, getPostImages, getPostImage, createTweetHTML, sanitizePosts, ensureChapter, generateChapterPosts, auditChapterCoverage, generateCoverageSupplementPosts, abortActiveCoverageAudit, enqueueCoverageTasks, getCoverageTaskQueue: () => coverageTaskQueue, openCustomDialog, closeCustomDialog, recommendSplitCountWithAI, openCoverageAuditDialog, openRegenDensityDialog, renderChaptersTab, reorderStagedUploads, showAppUpdateBanner, dismissAppUpdateBanner, applyAppUpdate, estimateChapterMs, estimateWaitForTarget, buildDriveReadmeText, syncDriveReadmeFile, runDriveFolderHealthCheck, runDriveQuickCleanup, switchActiveDriveFolder, trashDuplicateDriveFolder, mergeAndTrashDuplicateDriveFolder, pickBestDuplicateFile, get activeGenStartedAt() { return activeGenStartedAt; }, set activeGenStartedAt(v) { activeGenStartedAt = v; }, get activeGenFirstPostEmitted() { return activeGenFirstPostEmitted; }, set activeGenFirstPostEmitted(v) { activeGenFirstPostEmitted = v; },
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

module.exports = {
  fs,
  path,
  vm,
  assert,
  ROOT,
  htmlSrc,
  appSrc,
  swSrc,
  cssSrc,
  geminiMdSrc,
  refArchMdSrc,
  getOrderedModuleScriptsFromHtml,
  getAllFrontendSource,
  createEnv,
  runTest,
  getStats: () => ({ passed, failed }),
};
