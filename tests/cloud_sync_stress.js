"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { chromium } = require("playwright");
const { createFakeGoogleDrive } = require("./fake_gdrive");
const {
  getAppHash,
  loadCheckpoint,
  saveCheckpoint,
  startStaticServer,
  pollUntil,
  readIdb,
  closeModalIfOpen,
  deleteBookViaUI,
} = require("./pw_helpers");

const CHECKPOINT_FILE = path.join(__dirname, ".cloud_sync_passed.json");
const FOLDER_NAME = "X-Study_推學教材庫";
const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function makeBook(id, title, chIndices, opts) {
  const o = opts || {};
  const ts = typeof o.updatedAt === "number" ? o.updatedAt : Date.now() - 10000;
  const indices = Array.isArray(chIndices) ? chIndices : [0];
  return {
    id,
    title,
    folderId: "",
    contentHash: o.contentHash || `hash_${id}`,
    createdAt: o.createdAt || ts,
    updatedAt: ts,
    bookRev: typeof o.bookRev === "number" ? o.bookRev : 1,
    chapters: indices.map((idx) => ({
      index: idx,
      title: `Ch.${idx + 1} ${title}單元`,
      status: "ready",
      postCount: 1,
      imageCount: o.pageImagesByIdx && o.pageImagesByIdx[idx] ? Object.keys(o.pageImagesByIdx[idx]).length : 0,
    })),
  };
}

function makeChaptersMap(book, textPrefix, pageImagesByIdx) {
  const map = {};
  for (const ch of book.chapters) {
    const idx = ch.index;
    map[idx] = {
      bookId: book.id,
      index: idx,
      rawText: `${textPrefix}_${idx}_`.repeat(15),
      posts: [
        {
          id: `p_${book.id}_${idx}`,
          _bookId: book.id,
          _chIdx: idx,
          author: "同步講師",
          handle: `@${book.id}`,
          avatar: "📘",
          chapter: ch.title,
          text: `${textPrefix}（書 ${book.id} 第 ${idx} 章）`,
          quizzes: [],
        },
      ],
      pageImages: (pageImagesByIdx && pageImagesByIdx[idx]) || {},
    };
  }
  return map;
}

function seedCloud(fakeDrive, cfg) {
  const folder = fakeDrive.seedFolder(FOLDER_NAME);
  const books = cfg.books || [];
  const chsByBook = cfg.chaptersByBook || {};
  const imgsByBook = cfg.imagesByBook || {};
  const indexObj = Object.assign(
    {
      schemaVersion: 6,
      syncRev: 1,
      lastWriterAppVer: "v156",
      lastWriterAppVerNum: 156,
      updatedAt: Date.now() - 5000,
      folders: [],
      books: books.map((b) => Object.assign({}, b)),
      currentBookId: books[0] ? books[0].id : "",
      selectedChapterIdx: books[0] && books[0].chapters[0] ? books[0].chapters[0].index : 0,
      bookmarks: {},
      quizResults: {},
      readingState: null,
      profile: { updatedAt: 1000 },
    },
    cfg.indexOverrides || {}
  );
  if (cfg.includeIndex !== false) {
    fakeDrive.seedFile(folder.id, "index.json", indexObj);
  }
  for (const b of books) {
    const chData = chsByBook[b.id] || makeChaptersMap(b, `雲端${b.id}`);
    const stripped = {};
    for (const k of Object.keys(chData)) {
      stripped[k] = Object.assign({}, chData[k], { pageImages: {} });
    }
    fakeDrive.seedFile(folder.id, `book_${b.id}.json`, { meta: b, chaptersData: stripped });
    if (imgsByBook[b.id]) {
      fakeDrive.seedFile(folder.id, `book_${b.id}_imgs.json`, { chaptersData: imgsByBook[b.id] });
    }
  }
  return { folder, indexObj };
}

function readCloudIndex(fakeDrive) {
  const raw = fakeDrive.getFileContent("index.json");
  return raw ? JSON.parse(raw) : null;
}

async function seedDevice(page, url, cfg) {
  await page.goto(url + "/__test_empty__", { waitUntil: "domcontentloaded" });
  await page.evaluate(async (c) => {
    localStorage.clear();
    if (c.token !== false) {
      localStorage.setItem(
        "xstudy_gdrive_token",
        JSON.stringify({ accessToken: c.token || "tok_sync_test", expiresAt: Date.now() + 3600000 })
      );
    }
    if (c.baseRev !== undefined && c.baseRev !== null) {
      localStorage.setItem("xstudy_sync_base_rev", String(c.baseRev));
    }
    if (c.pendingIndex) localStorage.setItem("xstudy_pending_index_sync", "1");
    if (c.dirtyBooks && Object.keys(c.dirtyBooks).length) {
      localStorage.setItem("xstudy_dirty_books_v1", JSON.stringify(c.dirtyBooks));
    }
    if (c.deletedBooks && Object.keys(c.deletedBooks).length) {
      localStorage.setItem("xstudy_deleted_books_v1", JSON.stringify(c.deletedBooks));
    }
    const db = await new Promise((res, rej) => {
      const req = indexedDB.open("XStudyPersistentDB_v6", 6);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("kv")) req.result.createObjectStore("kv");
        if (!req.result.objectStoreNames.contains("chapters")) req.result.createObjectStore("chapters");
      };
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    await new Promise((res, rej) => {
      const tx = db.transaction(["kv", "chapters"], "readwrite");
      tx.objectStore("kv").clear();
      tx.objectStore("chapters").clear();
      const books = c.books || [];
      if (c.writeProfile !== false) {
        tx.objectStore("kv").put(books, "books_v3");
        tx.objectStore("kv").put(
          {
            books,
            folders: [],
            currentBookId: c.currentBookId !== undefined ? c.currentBookId : (books[0] ? books[0].id : ""),
            selectedChapterIdx: c.selectedChapterIdx !== undefined ? c.selectedChapterIdx : (books[0] && books[0].chapters[0] ? books[0].chapters[0].index : 0),
            bookmarks: c.bookmarks || {},
            likes: c.likes || {},
            retweets: c.retweets || {},
            interactionTs: c.interactionTs || { likes: {}, bookmarks: {}, retweets: {} },
            quizResults: c.quizResults || {},
            updatedAt: c.updatedAt || 0,
            profile: { updatedAt: c.profileUpdatedAt || 1000 },
          },
          "profile_v3"
        );
      }
      if (c.driveConfig !== false) {
        tx.objectStore("kv").put(
          Object.assign({ connected: true, autoSync: true, folderName: "X-Study_推學教材庫" }, c.driveConfig || {}),
          "drive_config"
        );
      }
      const chapters = c.chapters || {};
      for (const key of Object.keys(chapters)) {
        tx.objectStore("chapters").put(chapters[key], key);
      }
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  }, cfg);
}

async function createDevice(browser, fakeDrive, opts) {
  const o = opts || {};
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  const state = {
    offline: false,
    reqCount: 0,
    lastReqAt: 0,
    listWithTokenCount: 0,
    interceptor: null,
  };
  await ctx.route("https://www.googleapis.com/**", async (route) => {
    const req = route.request();
    state.reqCount += 1;
    state.lastReqAt = Date.now();
    if (req.url().includes("pageToken=")) state.listWithTokenCount += 1;
    if (state.offline) {
      await route.abort("internetdisconnected");
      return;
    }
    if (typeof state.interceptor === "function") {
      const handled = await state.interceptor(route, req, fakeDrive);
      if (handled) return;
    }
    const rawPostBuf = typeof req.postDataBuffer === "function" ? req.postDataBuffer() : null;
    const isPdfPut = req.method().toUpperCase() === "PUT" && req.url().includes("/upload/resumable/");
    const resp = await fakeDrive.fetch(req.url(), {
      method: req.method(),
      headers: req.headers(),
      body: isPdfPut && rawPostBuf ? rawPostBuf : (req.postData() || ""),
    });
    if (resp.status === 204) {
      await route.fulfill({ status: 204 });
      return;
    }
    const fulfillHeaders = Object.assign({
      "access-control-expose-headers": "Location",
    }, resp.headers || {});
    if (resp.isBinary && resp.buffer) {
      await route.fulfill({
        status: resp.status,
        contentType: resp.contentType || "application/pdf",
        headers: fulfillHeaders,
        body: resp.buffer,
      });
      return;
    }
    const text = await resp.text();
    await route.fulfill({
      status: resp.status,
      contentType: "application/json; charset=utf-8",
      headers: fulfillHeaders,
      body: text,
    });
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message || String(e)));
  if (o.onDialog) page.on("dialog", o.onDialog);
  return { ctx, page, errors, state };
}

function resetStats(dev) {
  dev.state.reqCount = 0;
  dev.state.lastReqAt = 0;
  dev.state.listWithTokenCount = 0;
}

async function waitIdle(dev, quietMs, timeoutMs) {
  await pollUntil(
    () => dev.state.reqCount > 0 && Date.now() - dev.state.lastReqAt >= (quietMs || 400),
    timeoutMs || 10000,
    "雲端請求靜止"
  );
}

async function openCloudTab(page) {
  const dlg = page.locator("#custom-dialog:not(.hidden)");
  if ((await dlg.count()) > 0) {
    await page.keyboard.press("Escape");
    await page.waitForSelector("#custom-dialog.hidden", { state: "attached", timeout: 3000 }).catch(() => {});
  }
  await closeModalIfOpen(page, "library-modal");
  if ((await page.locator("#settings-modal:not(.hidden)").count()) === 0) {
    await page.locator('.nav-item[data-action="open-settings"]').click();
    await page.waitForSelector("#settings-modal:not(.hidden)", { state: "visible", timeout: 5000 });
  }
  await page.locator('#settings-sub-tabs button[data-action="switch-stab"][data-stab="cloud"]').click();
  await page.waitForSelector('#stab-cloud button[data-action="drive-push"]', { state: "visible", timeout: 5000 });
}

function buildFlatChapters(books, prefix) {
  const out = {};
  for (const b of books) {
    const m = makeChaptersMap(b, prefix || `本機${b.id}`);
    for (const idx of Object.keys(m)) out[`${b.id}__${idx}`] = m[idx];
  }
  return out;
}

const CASES = [
  {
    id: "S0",
    name: "雙機基本同步：上載、部分失敗不升版重試、離線刪書冷重整續傳、衝突取消防覆蓋與防復活",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const A = await createDevice(browser, fakeDrive);
      const B = await createDevice(browser, fakeDrive);
      try {
        const bA = makeBook("u9_a", "雙機教材A", [0]);
        const bB = makeBook("u9_b", "雙機教材B", [0]);
        await seedDevice(A.page, url, { books: [bA, bB], chapters: buildFlatChapters([bA, bB], "裝置A") });
        resetStats(A);
        await A.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await A.page.waitForSelector('article.tweet-card[data-post-id="p_u9_a_0"]', { timeout: 10000 });
        await waitIdle(A, 350, 8000);

        await openCloudTab(A.page);
        await pollUntil(async () => ((await A.page.locator("#cloud-status-badge").textContent()) || "").includes("Google 已登入"), 5000, "A 已登入");
        await A.page.locator('#stab-cloud button[data-action="drive-push"]').click();
        await pollUntil(async () => {
          const t = (await A.page.locator("#drive-diag-box").textContent()) || "";
          return t.includes("全量上載完成") && t.includes("版本 #1");
        }, 10000, "A 上載 rev #1");

        assert.strictEqual(readCloudIndex(fakeDrive).syncRev, 1);
        assert.deepStrictEqual(readCloudIndex(fakeDrive).books.map((b) => b.id).sort(), ["u9_a", "u9_b"]);

        fakeDrive.faults.getFailByName["book_u9_b.json"] = 1;
        await seedDevice(B.page, url, { writeProfile: false });
        await B.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await pollUntil(() => fakeDrive.faults.getFailByName["book_u9_b.json"] === 0 && Date.now() - B.state.lastReqAt > 450, 10000, "B 503 完成");
        const revB1 = await B.page.evaluate(() => localStorage.getItem("xstudy_sync_base_rev"));
        assert(revB1 === null || revB1 === "0", "部分失敗不得升版，實際: " + revB1);

        await openCloudTab(B.page);
        await B.page.locator('#stab-cloud button[data-action="drive-pull"]').click();
        await pollUntil(async () => (await B.page.evaluate(() => localStorage.getItem("xstudy_sync_base_rev"))) === "1", 10000, "B 重試下載 rev #1");
        const snapB = await readIdb(B.page);
        assert.deepStrictEqual(snapB.books.map((b) => b.id).sort(), ["u9_a", "u9_b"]);

        resetStats(A);
        await A.page.reload({ waitUntil: "domcontentloaded" });
        await A.page.waitForSelector('article.tweet-card[data-post-id="p_u9_a_0"]', { timeout: 10000 });
        await waitIdle(A, 350, 8000);

        A.state.offline = true;
        await deleteBookViaUI(A.page, "u9_b");
        await pollUntil(async () => (await readIdb(A.page)).books.every((b) => b.id !== "u9_b"), 5000, "A IDB 移除 u9_b");
        await A.page.reload({ waitUntil: "domcontentloaded" });
        await A.page.waitForSelector('article.tweet-card[data-post-id="p_u9_a_0"]', { timeout: 10000 });
        assert.deepStrictEqual((await readIdb(A.page)).books.map((b) => b.id), ["u9_a"], "離線冷重整後 u9_b 不應復活");

        A.state.offline = false;
        resetStats(A);
        await A.page.reload({ waitUntil: "domcontentloaded" });
        await pollUntil(() => {
          const i = readCloudIndex(fakeDrive);
          return !!(i && i.syncRev >= 2);
        }, 10000, "A 上線自動補傳 rev #2");
        await waitIdle(A, 450, 6000);

        const idx2 = readCloudIndex(fakeDrive);
        assert.strictEqual(idx2.syncRev, 2, "雲端 syncRev 應為 2");
        assert.deepStrictEqual(idx2.books.map((b) => b.id), ["u9_a"], "雲端 rev #2 應只剩 u9_a");
        assert.strictEqual(fakeDrive.getFileContent("book_u9_b.json"), null, "雲端 book_u9_b.json 應已刪除");

        let conflictMsg = "";
        B.page.once("dialog", async (d) => { conflictMsg = d.message(); await d.dismiss(); });
        await B.page.locator('#stab-cloud button[data-action="drive-push"]').click();
        await pollUntil(() => conflictMsg !== "", 6000, "B 衝突彈窗");
        assert(conflictMsg.includes("#2"), "衝突訊息應含 #2: " + conflictMsg);
        assert.strictEqual(readCloudIndex(fakeDrive).syncRev, 2);

        await B.page.locator('#stab-cloud button[data-action="drive-pull"]').click();
        await pollUntil(async () => (await B.page.evaluate(() => localStorage.getItem("xstudy_sync_base_rev"))) === "2", 10000, "B 拉取 rev #2");
        assert.deepStrictEqual((await readIdb(B.page)).books.map((b) => b.id), ["u9_a"]);
        assert.strictEqual(A.errors.length + B.errors.length, 0, A.errors.concat(B.errors).join(" | "));
      } finally {
        await A.ctx.close();
        await B.ctx.close();
      }
    },
  },
  {
    id: "S1",
    name: "跨機刪書 × 離線編輯對撞：A 離線刪 u9_b，B 先推 u9_b 新版 #2，A 上線不可腦裂",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "教材A", [0], { updatedAt: t0, bookRev: 1 });
      const bB = makeBook("u9_b", "教材B", [0], { updatedAt: t0, bookRev: 1 });
      seedCloud(fakeDrive, { books: [bA, bB], indexOverrides: { syncRev: 1, updatedAt: t0 } });
      const A = await createDevice(browser, fakeDrive);
      const B = await createDevice(browser, fakeDrive);
      try {
        await seedDevice(A.page, url, { books: [bA, bB], chapters: buildFlatChapters([bA, bB], "初始"), baseRev: 1, updatedAt: t0 });
        await seedDevice(B.page, url, { books: [bA, bB], chapters: buildFlatChapters([bA, bB], "B編輯"), baseRev: 1, updatedAt: t0 + 1000 });
        await A.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await B.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(A, 350, 8000);
        await waitIdle(B, 350, 8000);

        // A 離線刪除 u9_b
        A.state.offline = true;
        await deleteBookViaUI(A.page, "u9_b");
        await pollUntil(async () => (await readIdb(A.page)).books.every((b) => b.id !== "u9_b"), 5000, "A 移除 u9_b");

        // B 搶先上載 rev #2（含 u9_b 新內容）
        await openCloudTab(B.page);
        await B.page.locator('#stab-cloud button[data-action="drive-push"]').click();
        await pollUntil(() => (readCloudIndex(fakeDrive) || {}).syncRev === 2, 10000, "B 推上 rev #2");

        // A 上線重整
        A.state.offline = false;
        resetStats(A);
        await A.page.reload({ waitUntil: "domcontentloaded" });
        await waitIdle(A, 1800, 12000);

        const cloudIdx = readCloudIndex(fakeDrive);
        const cloudHasB = cloudIdx.books.some((b) => b.id === "u9_b");
        const cloudFileB = fakeDrive.getFileContent("book_u9_b.json");
        const snapA = await readIdb(A.page);
        const localAHasB = snapA.books.some((b) => b.id === "u9_b");
        const delLeft = await A.page.evaluate(() => localStorage.getItem("xstudy_deleted_books_v1"));

        assert.strictEqual(cloudHasB, localAHasB, `對撞後雲端(hasB=${cloudHasB})與裝置A(hasB=${localAHasB})不一致`);
        assert.strictEqual(cloudHasB, cloudFileB !== null, `雲端 index(hasB=${cloudHasB})與實體檔 book_u9_b.json(exists=${cloudFileB !== null})腦裂`);
        assert(!delLeft || !JSON.parse(delLeft).u9_b, `對撞收斂後 xstudy_deleted_books_v1 不應懸空殘留 u9_b: ${delLeft}`);
        assert.strictEqual(A.errors.length + B.errors.length, 0);
      } finally {
        await A.ctx.close();
        await B.ctx.close();
      }
    },
  },
  {
    id: "S2",
    name: "TOCTOU 上傳中途被搶先升版：A 刪 u9_b 並寫 u9_a 中途，B 推上 #2，雲端不得留孤兒檔",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "教材A", [0], { updatedAt: t0, bookRev: 1 });
      const bB = makeBook("u9_b", "教材B", [0], { updatedAt: t0, bookRev: 1 });
      seedCloud(fakeDrive, { books: [bA, bB], indexOverrides: { syncRev: 1, updatedAt: t0 } });
      const A = await createDevice(browser, fakeDrive);
      const B = await createDevice(browser, fakeDrive);
      try {
        await seedDevice(A.page, url, { books: [bA, bB], chapters: buildFlatChapters([bA, bB], "A"), baseRev: 1, updatedAt: t0 });
        await seedDevice(B.page, url, { books: [bA, bB], chapters: buildFlatChapters([bA, bB], "B"), baseRev: 1, updatedAt: t0 });
        await A.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await B.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(A, 350, 8000);
        await waitIdle(B, 350, 8000);

        // A 離線刪 u9_b
        A.state.offline = true;
        await deleteBookViaUI(A.page, "u9_b");
        await pollUntil(async () => (await readIdb(A.page)).books.every((b) => b.id !== "u9_b"), 5000, "A 刪 u9_b");
        await openCloudTab(A.page);
        A.state.offline = false;

        let holdReached;
        const holdPromise = new Promise((r) => { holdReached = r; });
        let releaseA;
        const gateA = new Promise((r) => { releaseA = r; });
        let heldOnce = false;
        A.state.interceptor = async (route, req) => {
          const body = req.postData() || "";
          if (!heldOnce && req.url().includes("/upload/drive/v3/files") && body.includes('"name":"book_u9_a.json"')) {
            heldOnce = true;
            holdReached();
            await gateA;
          }
          return false;
        };

        await A.page.locator('#stab-cloud button[data-action="drive-push"]').click();
        await holdPromise;

        // 空窗期間 B 推上 rev #2（含 u9_a 與 u9_b）
        await openCloudTab(B.page);
        await B.page.locator('#stab-cloud button[data-action="drive-push"]').click();
        await pollUntil(() => (readCloudIndex(fakeDrive) || {}).syncRev === 2, 10000, "B 搶先推上 #2");

        releaseA();
        await waitIdle(A, 500, 10000);

        const idx = readCloudIndex(fakeDrive);
        assert.strictEqual(idx.syncRev, 2, "A 中止後雲端 syncRev 應維持 2");
        assert.deepStrictEqual(idx.books.map((b) => b.id).sort(), ["u9_a", "u9_b"]);
        assert(fakeDrive.getFileContent("book_u9_b.json") !== null, "A 中止覆蓋 index.json 後，雲端 book_u9_b.json 已被提前誤刪成孤兒目錄");
      } finally {
        await A.ctx.close();
        await B.ctx.close();
      }
    },
  },
  {
    id: "S3",
    name: "上傳進行中再刪另一本書：handleDrivePush 結尾不可清空 in-flight 期間新產生的刪書佇列",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "教材A", [0], { updatedAt: t0, bookRev: 1 });
      const bB = makeBook("u9_b", "教材B", [0], { updatedAt: t0, bookRev: 1 });
      const bC = makeBook("u9_c", "教材C", [0], { updatedAt: t0, bookRev: 1 });
      seedCloud(fakeDrive, { books: [bA, bB, bC], indexOverrides: { syncRev: 1, updatedAt: t0 } });
      const A = await createDevice(browser, fakeDrive);
      try {
        await seedDevice(A.page, url, { books: [bA, bB, bC], chapters: buildFlatChapters([bA, bB, bC], "A"), baseRev: 1, updatedAt: t0 });
        await A.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(A, 350, 8000);
        await openCloudTab(A.page);

        let holdReached;
        const holdPromise = new Promise((r) => { holdReached = r; });
        let releaseUpload;
        const gate = new Promise((r) => { releaseUpload = r; });
        let held = false;
        A.state.interceptor = async (route, req) => {
          if (!held && req.url().includes("/upload/drive/v3/files") && (req.postData() || "").includes('"name":"book_u9_a.json"')) {
            held = true;
            holdReached();
            await gate;
          }
          return false;
        };

        await A.page.locator('#stab-cloud button[data-action="drive-push"]').click();
        await holdPromise;

        // 上載卡在 book_u9_a.json 時，使用者去刪掉 u9_c
        await deleteBookViaUI(A.page, "u9_c");
        await pollUntil(async () => (await readIdb(A.page)).books.every((b) => b.id !== "u9_c"), 5000, "A IDB 移除 u9_c");
        releaseUpload();

        await pollUntil(async () => ((await A.page.locator("#drive-diag-box").textContent()) || "").includes("全量上載完成"), 10000, "A 第一輪上載完成");
        await new Promise((r) => setTimeout(r, 2300));
        await waitIdle(A, 400, 8000);

        const idx = readCloudIndex(fakeDrive);
        const delLeft = await A.page.evaluate(() => localStorage.getItem("xstudy_deleted_books_v1"));
        assert(
          !idx.books.some((b) => b.id === "u9_c") && fakeDrive.getFileContent("book_u9_c.json") === null,
          `in-flight 期間刪除的 u9_c 遭 handleDrivePush 清空遺失！雲端 books=${JSON.stringify(idx.books.map((b) => b.id))}, deletedBooks=${delLeft}`
        );
      } finally {
        await A.ctx.close();
      }
    },
  },
  {
    id: "S4",
    name: "清空全部教材（0 本邊界）：刪光最後一本同步到 B，雙機冷重整不得長回範例書",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "最後一本", [0], { updatedAt: t0, bookRev: 1 });
      seedCloud(fakeDrive, { books: [bA], indexOverrides: { syncRev: 1, updatedAt: t0 } });
      const A = await createDevice(browser, fakeDrive);
      const B = await createDevice(browser, fakeDrive);
      try {
        await seedDevice(A.page, url, { books: [bA], chapters: buildFlatChapters([bA], "A"), baseRev: 1, updatedAt: t0 });
        await seedDevice(B.page, url, { books: [bA], chapters: buildFlatChapters([bA], "B"), baseRev: 1, updatedAt: t0 });
        await A.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await B.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(A, 350, 8000);
        await waitIdle(B, 350, 8000);

        await deleteBookViaUI(A.page, "u9_a");
        await pollUntil(() => (readCloudIndex(fakeDrive) || {}).syncRev === 2, 10000, "A 刪光升至 rev #2");
        assert.deepStrictEqual(readCloudIndex(fakeDrive).books, [], "雲端 books 應為 []");
        assert.strictEqual(fakeDrive.getFileContent("book_u9_a.json"), null);

        await openCloudTab(B.page);
        await B.page.locator('#stab-cloud button[data-action="drive-pull"]').click();
        await pollUntil(async () => (await B.page.evaluate(() => localStorage.getItem("xstudy_sync_base_rev"))) === "2", 10000, "B 拉取空書庫");
        assert.deepStrictEqual((await readIdb(B.page)).books, [], "B 拉取後應為 0 本");

        await A.page.reload({ waitUntil: "domcontentloaded" });
        await B.page.reload({ waitUntil: "domcontentloaded" });
        await waitIdle(A, 400, 8000);
        await waitIdle(B, 400, 8000);
        assert.deepStrictEqual((await readIdb(A.page)).books, [], "A 冷重整後不得長回範例書");
        assert.deepStrictEqual((await readIdb(B.page)).books, [], "B 冷重整後不得長回範例書");
        assert.strictEqual(A.errors.length + B.errors.length, 0);
      } finally {
        await A.ctx.close();
        await B.ctx.close();
      }
    },
  },
  {
    id: "S5",
    name: "1.5 秒 Debounce 內秒重整續傳 + 同瀏覽器雙分頁併發防舊分頁復活刪書",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "教材A", [0], { updatedAt: t0, bookRev: 1 });
      const bB = makeBook("u9_b", "教材B", [0], { updatedAt: t0, bookRev: 1 });
      const bC = makeBook("u9_c", "教材C", [0], { updatedAt: t0, bookRev: 1 });
      seedCloud(fakeDrive, { books: [bA, bB, bC], indexOverrides: { syncRev: 1, updatedAt: t0 } });
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const errors = [];
      let reqCount = 0;
      let lastReqAt = 0;
      await ctx.route("https://www.googleapis.com/**", async (route) => {
        reqCount += 1;
        lastReqAt = Date.now();
        const req = route.request();
        const resp = await fakeDrive.fetch(req.url(), { method: req.method(), headers: req.headers(), body: req.postData() || "" });
        if (resp.status === 204) return route.fulfill({ status: 204 });
        return route.fulfill({ status: resp.status, contentType: "application/json; charset=utf-8", body: await resp.text() });
      });
      try {
        const p1 = await ctx.newPage();
        p1.on("pageerror", (e) => errors.push(e.message || String(e)));
        await seedDevice(p1, url, { books: [bA, bB, bC], chapters: buildFlatChapters([bA, bB, bC], "T"), baseRev: 1, updatedAt: t0 });
        await p1.goto(url + "/", { waitUntil: "domcontentloaded" });
        await pollUntil(() => reqCount > 0 && Date.now() - lastReqAt > 350, 8000, "p1 載入完成");

        // 5a: 刪 u9_b 後於 1500ms debounce 觸發前立刻 reload
        const tDel = Date.now();
        await deleteBookViaUI(p1, "u9_b");
        await pollUntil(async () => (await readIdb(p1)).books.every((b) => b.id !== "u9_b"), 1000, "p1 IDB 移除 u9_b");
        assert(Date.now() - tDel < 1500, "測試環境太慢已超過 1500ms debounce");
        await p1.reload({ waitUntil: "domcontentloaded" });
        await pollUntil(() => (readCloudIndex(fakeDrive) || {}).syncRev >= 2, 10000, "秒重整後自動補傳 rev #2");
        await pollUntil(() => Date.now() - lastReqAt > 400, 5000, "5a 請求靜止");
        assert.deepStrictEqual(readCloudIndex(fakeDrive).books.map((b) => b.id).sort(), ["u9_a", "u9_c"], "5a 秒重整後雲端不應殘留 u9_b");

        // 5b: 同 context 開雙分頁，p2 刪 u9_c 上 #3，舊分頁 p1 誤按上載須攔截防復活
        const p2 = await ctx.newPage();
        p2.on("pageerror", (e) => errors.push(e.message || String(e)));
        await p2.goto(url + "/", { waitUntil: "domcontentloaded" });
        await p1.waitForSelector('article.tweet-card[data-post-id="p_u9_a_0"]', { timeout: 8000 });
        await p2.waitForSelector('article.tweet-card[data-post-id="p_u9_a_0"]', { timeout: 8000 });
        await pollUntil(() => Date.now() - lastReqAt > 400, 5000, "雙分頁靜止");

        await deleteBookViaUI(p2, "u9_c");
        await pollUntil(() => (readCloudIndex(fakeDrive) || {}).syncRev >= 3, 10000, "p2 刪 u9_c 升 #3");
        const rev3 = readCloudIndex(fakeDrive).syncRev;

        let dlgMsg = "";
        p1.once("dialog", async (d) => { dlgMsg = d.message(); await d.dismiss(); });
        await openCloudTab(p1);
        await p1.locator('#stab-cloud button[data-action="drive-push"]').click();
        await pollUntil(() => dlgMsg !== "", 6000, "舊分頁 p1 觸發衝突彈窗");
        assert.strictEqual(readCloudIndex(fakeDrive).syncRev, rev3);
        assert.deepStrictEqual(readCloudIndex(fakeDrive).books.map((b) => b.id), ["u9_a"], "舊分頁取消後不應復活 u9_c");
        assert.strictEqual(errors.length, 0, errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "S6",
    name: "書籤單獨異動偵測盲點 + 跨機書籤與測驗結果合併不互蓋",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "教材A", [0], { updatedAt: t0, bookRev: 1 });
      const errs = [];

      // (a) 同 syncRev、同 updatedAt，僅雲端 bookmarks 增加
      seedCloud(fakeDrive, {
        books: [bA],
        indexOverrides: { syncRev: 1, updatedAt: t0, bookmarks: { p_u9_a_0: true }, quizResults: {} },
      });
      const A = await createDevice(browser, fakeDrive);
      try {
        await seedDevice(A.page, url, {
          books: [bA],
          chapters: buildFlatChapters([bA], "A"),
          baseRev: 1,
          updatedAt: t0,
          bookmarks: {},
          quizResults: { p_u9_a_0: { answered: 1, passed: true } },
        });
        await A.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(A, 400, 8000);
        const snapA = await readIdb(A.page);
        if (!(snapA.profile && snapA.profile.bookmarks && snapA.profile.bookmarks.p_u9_a_0)) {
          errs.push("(a) 同 syncRev/updatedAt 僅雲端新增書籤時，開機 autoCheckRemoteOnBoot 漏偵測未拉回");
        }
      } finally {
        await A.ctx.close();
      }

      // (b) 雲端升 rev #2 含書籤，本機有不同測驗 passed -> 合併應兩者皆留
      const fakeDrive2 = createFakeGoogleDrive();
      seedCloud(fakeDrive2, {
        books: [bA],
        indexOverrides: { syncRev: 2, updatedAt: t0 + 5000, bookmarks: { p_u9_a_0: true }, quizResults: {} },
      });
      const A2 = await createDevice(browser, fakeDrive2);
      try {
        await seedDevice(A2.page, url, {
          books: [bA],
          chapters: buildFlatChapters([bA], "A"),
          baseRev: 1,
          updatedAt: t0,
          bookmarks: {},
          quizResults: { p_u9_a_0: { answered: 1, passed: true } },
        });
        await A2.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(A2, 400, 8000);
        const snap2 = await readIdb(A2.page);
        const hasBm = !!(snap2.profile && snap2.profile.bookmarks && snap2.profile.bookmarks.p_u9_a_0);
        const hasQuiz = !!(snap2.profile && snap2.profile.quizResults && snap2.profile.quizResults.p_u9_a_0 && snap2.profile.quizResults.p_u9_a_0.passed);
        if (!hasBm) errs.push("(b) 升版 #2 後未合入雲端 bookmarks");
        if (!hasQuiz) errs.push("(b) 升版 #2 後遺失本機 quizResults passed");
      } finally {
        await A2.ctx.close();
      }
      assert.strictEqual(errs.length, 0, errs.join(" ; "));
    },
  },
  {
    id: "S7",
    name: "增量跳過盲點：本機缺後段章節 ch1 與同章數跳號重切 [0,1]->[2,5]",
    async run(browser, url) {
      const t0 = Date.now() - 20000;
      const errs = [];

      // (a) 本機有 u9_a__0 但遺失 u9_a__1
      const fd1 = createFakeGoogleDrive();
      const b01 = makeBook("u9_a", "兩章書", [0, 1], { updatedAt: t0, bookRev: 1 });
      seedCloud(fd1, { books: [b01], indexOverrides: { syncRev: 1, updatedAt: t0 } });
      const B1 = await createDevice(browser, fd1);
      try {
        const chs = buildFlatChapters([b01], "B");
        delete chs["u9_a__1"];
        await seedDevice(B1.page, url, { books: [b01], chapters: chs, baseRev: 0, updatedAt: t0 });
        await B1.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(B1, 400, 8000);
        const snap1 = await readIdb(B1.page);
        if (!snap1.chapterKeys.includes("u9_a__1")) {
          errs.push("(a) load_all 僅抽查 chList[0] 誤判已齊全，未補回遺失的 u9_a__1");
        }
      } finally {
        await B1.ctx.close();
      }

      // (b) 雲端章節同為 2 章但 index 改為 [2,5]，同 bookRev、同 updatedAt
      const fd2 = createFakeGoogleDrive();
      const b25 = makeBook("u9_a", "兩章書", [2, 5], { updatedAt: t0, bookRev: 1 });
      seedCloud(fd2, { books: [b25], indexOverrides: { syncRev: 1, updatedAt: t0 } });
      const B2 = await createDevice(browser, fd2);
      try {
        await seedDevice(B2.page, url, { books: [b01], chapters: buildFlatChapters([b01], "舊"), baseRev: 0, updatedAt: t0 });
        await B2.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(B2, 400, 8000);
        const snap2 = await readIdb(B2.page);
        if (!snap2.chapterKeys.includes("u9_a__2") || !snap2.chapterKeys.includes("u9_a__5")) {
          errs.push("(b) structDiff 僅比章節數量，未偵測 [0,1]->[2,5] 跳號差異，章節現況: " + JSON.stringify(snap2.chapterKeys));
        }
      } finally {
        await B2.ctx.close();
      }
      assert.strictEqual(errs.length, 0, errs.join(" ; "));
    },
  },
  {
    id: "S8",
    name: "時鐘偏移（Clock Skew）：雲端 syncRev 較高但 updatedAt 慢 5 分鐘仍應更新",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const now = Date.now();
      const rBook = makeBook("u9_a", "時鐘測試", [0], { updatedAt: now - 300000, bookRev: 1 });
      const lBook = makeBook("u9_a", "時鐘測試", [0], { updatedAt: now, bookRev: 1 });
      seedCloud(fakeDrive, {
        books: [rBook],
        chaptersByBook: { u9_a: makeChaptersMap(rBook, "雲端最新文字") },
        indexOverrides: { syncRev: 2, updatedAt: now - 300000 },
      });
      const B = await createDevice(browser, fakeDrive);
      try {
        await seedDevice(B.page, url, {
          books: [lBook],
          chapters: buildFlatChapters([lBook], "本機舊文字"),
          baseRev: 1,
          updatedAt: now,
        });
        await B.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(B, 400, 8000);
        const snap = await readIdb(B.page);
        const txt = snap.chapters["u9_a__0"] && snap.chapters["u9_a__0"].posts[0].text;
        assert(txt && txt.includes("雲端最新文字"), `受時鐘偏移影響漏拉雲端更新，實際內容: ${txt}`);
      } finally {
        await B.ctx.close();
      }
    },
  },
  {
    id: "S9",
    name: "圖片檔單獨失敗 (503) 與 JSON 損毀：不升版、不洗空本機既有圖片、重試後補齊",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "含圖教材", [0], { updatedAt: t0, bookRev: 1, pageImagesByIdx: { 0: { 0: TINY_PNG } } });
      seedCloud(fakeDrive, {
        books: [bA],
        imagesByBook: { u9_a: { 0: { pageImages: { 0: TINY_PNG } } } },
        indexOverrides: { syncRev: 1, updatedAt: t0 },
      });
      fakeDrive.faults.getFailByName["book_u9_a_imgs.json"] = 1;
      const B = await createDevice(browser, fakeDrive);
      try {
        await seedDevice(B.page, url, { writeProfile: false });
        await B.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await pollUntil(() => fakeDrive.faults.getFailByName["book_u9_a_imgs.json"] === 0 && Date.now() - B.state.lastReqAt > 400, 10000, "圖片 503 完成");
        const rev1 = await B.page.evaluate(() => localStorage.getItem("xstudy_sync_base_rev"));
        assert(rev1 === null || rev1 === "0", "圖片 503 時不得升版，實際: " + rev1);

        await openCloudTab(B.page);
        await B.page.locator('#stab-cloud button[data-action="drive-pull"]').click();
        await pollUntil(async () => (await B.page.evaluate(() => localStorage.getItem("xstudy_sync_base_rev"))) === "1", 10000, "圖片重試成功");
        let snap = await readIdb(B.page);
        assert.strictEqual(snap.chapters["u9_a__0"].pageImages["0"], TINY_PNG, "重試後應補回圖片");

        // 升 rev #2 / bookRev #2 並讓圖片檔損毀 -> 不得洗空本機圖片、不得升至 2
        const bA2 = makeBook("u9_a", "含圖教材", [0], { updatedAt: t0 + 10000, bookRev: 2, pageImagesByIdx: { 0: { 0: TINY_PNG } } });
        const listResp = await fakeDrive.fetch("https://www.googleapis.com/drive/v3/files?fields=files(id,name)&pageSize=100", { method: "GET", headers: {} });
        const listJson = await listResp.json();
        const findFid = (nm) => {
          const hit = (listJson.files || []).find((f) => f.name === nm);
          if (!hit) throw new Error("S9 找不到雲端檔案: " + nm);
          return hit.id;
        };
        const patchJson = async (nm, obj) => {
          const fid = findFid(nm);
          const pr = await fakeDrive.fetch(`https://www.googleapis.com/upload/drive/v3/files/${fid}?uploadType=media`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(obj),
          });
          if (!pr.ok) throw new Error("S9 PATCH 失敗 " + nm + " status=" + pr.status);
        };
        const curIdx = readCloudIndex(fakeDrive);
        const curBookResp = await fakeDrive.fetch(`https://www.googleapis.com/drive/v3/files/${findFid("book_u9_a.json")}?alt=media`, { method: "GET", headers: {} });
        const curBook = await curBookResp.json();
        curBook.bookRev = 2;
        curBook.updatedAt = t0 + 10000;
        await patchJson("book_u9_a.json", curBook);
        const nextIdx = Object.assign({}, curIdx, { syncRev: 2, updatedAt: t0 + 10000, books: [bA2] });
        await patchJson("index.json", nextIdx);
        fakeDrive.faults.corruptJsonByName["book_u9_a_imgs.json"] = 1;
        await B.page.locator('#stab-cloud button[data-action="drive-pull"]').click();
        await pollUntil(
          () => fakeDrive.faults.corruptJsonByName["book_u9_a_imgs.json"] === 0 && Date.now() - B.state.lastReqAt > 400,
          10000,
          "圖片損毀下載結束 (faults=" + JSON.stringify(fakeDrive.faults.corruptJsonByName) + ")"
        );
        const rev2 = await B.page.evaluate(() => localStorage.getItem("xstudy_sync_base_rev"));
        assert.strictEqual(rev2, "1", "圖片 JSON 損毀時不得升至 2，實際: " + rev2);
        snap = await readIdb(B.page);
        assert.strictEqual(snap.chapters["u9_a__0"].pageImages["0"], TINY_PNG, "圖片損毀時不得洗空本機既有圖片");
      } finally {
        await B.ctx.close();
      }
    },
  },
  {
    id: "S10",
    name: "上載中途 Token 401 過期：寫 index.json 遇 401 保留待重試狀態，重登入後無損完成 #2",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "教材A", [0], { updatedAt: t0, bookRev: 1 });
      const bB = makeBook("u9_b", "教材B", [0], { updatedAt: t0, bookRev: 1 });
      seedCloud(fakeDrive, { books: [bA, bB], indexOverrides: { syncRev: 1, updatedAt: t0 } });
      const A = await createDevice(browser, fakeDrive);
      try {
        await seedDevice(A.page, url, { books: [bA, bB], chapters: buildFlatChapters([bA, bB], "A"), baseRev: 1, updatedAt: t0 });
        await A.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(A, 350, 8000);

        A.state.offline = true;
        await deleteBookViaUI(A.page, "u9_b");
        await pollUntil(async () => (await readIdb(A.page)).books.every((b) => b.id !== "u9_b"), 5000, "A 刪 u9_b");
        await openCloudTab(A.page);
        A.state.offline = false;

        let threw401 = false;
        A.state.interceptor = async (route, req) => {
          if (!threw401 && req.url().includes("/upload/drive/v3/files") && (req.postData() || "").includes('"name":"index.json"')) {
            threw401 = true;
            await route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: { code: 401, message: "Expired" } }) });
            return true;
          }
          return false;
        };

        await A.page.locator('#stab-cloud button[data-action="drive-push"]').click();
        await pollUntil(() => threw401 && Date.now() - A.state.lastReqAt > 350, 10000, "401 攔截結束");
        const tokAfter = await A.page.evaluate(() => localStorage.getItem("xstudy_gdrive_token"));
        const pendingAfter = await A.page.evaluate(() => localStorage.getItem("xstudy_pending_index_sync"));
        assert.strictEqual(tokAfter, null, "401 後應清除無效 token");
        assert.strictEqual(pendingAfter, "1", "401 後應保留 xstudy_pending_index_sync=1");
        assert.strictEqual(readCloudIndex(fakeDrive).syncRev, 1, "401 後雲端 syncRev 應維持 1");

        // 使用者重新登入取得新 token 後重整
        A.state.interceptor = null;
        await A.page.evaluate(() => {
          localStorage.setItem("xstudy_gdrive_token", JSON.stringify({ accessToken: "tok_renewed", expiresAt: Date.now() + 3600000 }));
        });
        resetStats(A);
        await A.page.reload({ waitUntil: "domcontentloaded" });
        await pollUntil(() => (readCloudIndex(fakeDrive) || {}).syncRev >= 2, 10000, "重登入後補傳 #2");
        await waitIdle(A, 450, 6000);
        assert.deepStrictEqual(readCloudIndex(fakeDrive).books.map((b) => b.id), ["u9_a"], "401 重登入補傳後不應復活 u9_b");
      } finally {
        await A.ctx.close();
      }
    },
  },
  {
    id: "S11",
    name: "清單分頁 (pageSize=2) 翻頁拉齊 3 書含圖 + index.json 損毀不清空本機",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "書A", [0], { updatedAt: t0 });
      const bB = makeBook("u9_b", "書B", [0], { updatedAt: t0 });
      const bC = makeBook("u9_c", "書C", [0], { updatedAt: t0, pageImagesByIdx: { 0: { 0: TINY_PNG } } });
      seedCloud(fakeDrive, {
        books: [bA, bB, bC],
        imagesByBook: { u9_c: { 0: { pageImages: { 0: TINY_PNG } } } },
        indexOverrides: { syncRev: 1, updatedAt: t0 },
      });
      const B = await createDevice(browser, fakeDrive);
      try {
        // 強制把 query 內 pageSize=1000 改寫成 pageSize=2，逼出 nextPageToken 多頁
        B.state.interceptor = async (route, req) => {
          const u = req.url();
          if (req.method() === "GET" && u.includes("/drive/v3/files?") && u.includes("pageSize=")) {
            const rewritten = u.replace(/pageSize=\d+/, "pageSize=2");
            const resp = await fakeDrive.fetch(rewritten, { method: "GET", headers: req.headers() });
            await route.fulfill({ status: resp.status, contentType: "application/json; charset=utf-8", body: await resp.text() });
            return true;
          }
          return false;
        };
        await seedDevice(B.page, url, { writeProfile: false });
        await B.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await pollUntil(async () => (await B.page.evaluate(() => localStorage.getItem("xstudy_sync_base_rev"))) === "1", 10000, "翻頁下載完成");
        assert(B.state.listWithTokenCount >= 2, `應觸發 >=2 次帶 pageToken 翻頁，實際: ${B.state.listWithTokenCount}`);
        const snap = await readIdb(B.page);
        assert.deepStrictEqual(snap.books.map((b) => b.id).sort(), ["u9_a", "u9_b", "u9_c"]);
        assert.strictEqual(snap.chapters["u9_c__0"].pageImages["0"], TINY_PNG, "跨頁後的圖片檔也應拉齊");

        // (b) index.json 損毀 -> 保留本機且報錯
        B.state.interceptor = null;
        fakeDrive.faults.corruptJsonByName["index.json"] = 1;
        await openCloudTab(B.page);
        await B.page.locator('#stab-cloud button[data-action="drive-pull"]').click();
        await pollUntil(async () => {
          const t = (await B.page.locator("#drive-diag-box").textContent()) || "";
          return t.includes("損毀") || t.includes("失敗");
        }, 8000, "index.json 損毀報錯");
        assert.deepStrictEqual((await readIdb(B.page)).books.map((b) => b.id).sort(), ["u9_a", "u9_b", "u9_c"], "index.json 損毀不得清空本機書庫");
      } finally {
        await B.ctx.close();
      }
    },
  },
  {
    id: "S12",
    name: "連續刪多書中途 503：刪 B 成功、刪 C 失敗，重整後應續刪 C 且不遺留 B 殘影",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "保留A", [0], { updatedAt: t0, bookRev: 1 });
      const bB = makeBook("u9_b", "先刪B", [0], { updatedAt: t0, bookRev: 1 });
      const bC = makeBook("u9_c", "後刪C", [0], { updatedAt: t0, bookRev: 1 });
      seedCloud(fakeDrive, { books: [bA, bB, bC], indexOverrides: { syncRev: 1, updatedAt: t0 } });
      const A = await createDevice(browser, fakeDrive);
      try {
        await seedDevice(A.page, url, { books: [bA, bB, bC], chapters: buildFlatChapters([bA, bB, bC], "A"), baseRev: 1, updatedAt: t0 });
        await A.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(A, 350, 8000);

        A.state.offline = true;
        await deleteBookViaUI(A.page, "u9_b");
        await deleteBookViaUI(A.page, "u9_c");
        await pollUntil(async () => (await readIdb(A.page)).books.length === 1, 5000, "A IDB 只剩 u9_a");

        let failCOnce = false;
        A.state.interceptor = async (route, req) => {
          const m = req.method();
          if (!failCOnce && (m === "DELETE" || m === "PATCH")) {
            const hit = fakeDrive.listFiles(true).find((f) => req.url().endsWith("/" + f.id));
            if (hit && hit.name === "book_u9_c.json") {
              failCOnce = true;
              await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: 503, message: "Delete transient fail" } }) });
              return true;
            }
          }
          return false;
        };

        A.state.offline = false;
        resetStats(A);
        await A.page.reload({ waitUntil: "domcontentloaded" });
        await pollUntil(() => failCOnce && Date.now() - A.state.lastReqAt > 450, 10000, "刪 C 遇到 503");

        const delMid = await A.page.evaluate(() => JSON.parse(localStorage.getItem("xstudy_deleted_books_v1") || "{}"));
        const bDeletedNow = fakeDrive.getFileContent("book_u9_b.json") === null;
        assert(delMid.u9_c === true, "刪 C 失敗後 xstudy_deleted_books_v1 應仍含 u9_c");
        assert(!(bDeletedNow && delMid.u9_b === true), "flush 刪完 book_u9_b.json 後未逐筆 persistSyncQueue，導致重整前 u9_b 仍留在待刪佇列");

        // 第二次重整自動續傳
        A.state.interceptor = null;
        resetStats(A);
        await A.page.reload({ waitUntil: "domcontentloaded" });
        await pollUntil(() => (readCloudIndex(fakeDrive) || {}).syncRev >= 2, 10000, "第二次重整補傳 rev #2");
        assert.deepStrictEqual(readCloudIndex(fakeDrive).books.map((b) => b.id), ["u9_a"]);
        assert.strictEqual(fakeDrive.getFileContent("book_u9_b.json"), null);
        assert.strictEqual(fakeDrive.getFileContent("book_u9_c.json"), null);
      } finally {
        await A.ctx.close();
      }
    },
  },
  {
    id: "S13",
    name: "新版寫入版本鎖 (cloudVersionBlocked)：lastWriterAppVerNum=166 與 schemaVersion=7 皆禁寫",
    async run(browser, url) {
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "教材A", [0], { updatedAt: t0, bookRev: 1 });
      const bB = makeBook("u9_b", "教材B", [0], { updatedAt: t0, bookRev: 1 });
      const rounds = [
        { label: "ver166", over: { syncRev: 5, lastWriterAppVerNum: 166, schemaVersion: 6 } },
        { label: "schema7", over: { syncRev: 5, lastWriterAppVerNum: 156, schemaVersion: 7 } },
      ];
      for (const rd of rounds) {
        const fakeDrive = createFakeGoogleDrive();
        seedCloud(fakeDrive, { books: [bA, bB], indexOverrides: Object.assign({ updatedAt: t0 }, rd.over) });
        const A = await createDevice(browser, fakeDrive);
        try {
          await seedDevice(A.page, url, { books: [bA, bB], chapters: buildFlatChapters([bA, bB], "舊版"), baseRev: 1, updatedAt: t0 });
          await A.page.goto(url + "/", { waitUntil: "domcontentloaded" });
          await waitIdle(A, 400, 8000);
          await openCloudTab(A.page);
          await A.page.locator('#stab-cloud button[data-action="drive-push"]').click();
          await deleteBookViaUI(A.page, "u9_b");
          await new Promise((r) => setTimeout(r, 2200));

          const idx = readCloudIndex(fakeDrive);
          assert.strictEqual(idx.syncRev, 5, `${rd.label} 版本鎖失效：雲端 syncRev 被改動`);
          assert.deepStrictEqual(idx.books.map((b) => b.id).sort(), ["u9_a", "u9_b"], `${rd.label} 版本鎖失效：雲端書單被改動`);
          assert(fakeDrive.getFileContent("book_u9_b.json") !== null, `${rd.label} 版本鎖失效：雲端 book_u9_b.json 被刪除`);
          assert.strictEqual(A.errors.length, 0);
        } finally {
          await A.ctx.close();
        }
      }
    },
  },
  {
    id: "S14",
    name: "空白雲端首次綁定雙書 + 雲端少書退版防呆彈窗取消保留本機",
    async run(browser, url) {
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "教材A", [0], { updatedAt: t0, bookRev: 1 });
      const bB = makeBook("u9_b", "教材B", [0], { updatedAt: t0, bookRev: 1 });

      // (a) 空白 Drive（連資料夾都不存在）首次全量上載雙書
      const fdEmpty = createFakeGoogleDrive();
      const A = await createDevice(browser, fdEmpty);
      try {
        await seedDevice(A.page, url, { books: [bA, bB], chapters: buildFlatChapters([bA, bB], "首次"), baseRev: 0, updatedAt: t0 });
        await A.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(A, 400, 8000);
        await openCloudTab(A.page);
        await A.page.locator('#stab-cloud button[data-action="drive-push"]').click();
        await pollUntil(() => (readCloudIndex(fdEmpty) || {}).syncRev === 1, 10000, "首次上載 rev #1");
        assert.deepStrictEqual(readCloudIndex(fdEmpty).books.map((b) => b.id).sort(), ["u9_a", "u9_b"]);
        assert(fdEmpty.getFileContent("book_u9_a.json") && fdEmpty.getFileContent("book_u9_b.json"));
      } finally {
        await A.ctx.close();
      }

      // (b) 本機 2 本對雲端 1 本（syncRev <= localBaseRev）拉取 -> 觸發退版防呆彈窗 -> 取消保留雙書
      const fdReg = createFakeGoogleDrive();
      seedCloud(fdReg, { books: [bA], indexOverrides: { syncRev: 1, updatedAt: t0 } });
      const B = await createDevice(browser, fdReg);
      try {
        await seedDevice(B.page, url, { books: [bA, bB], chapters: buildFlatChapters([bA, bB], "本機"), baseRev: 1, updatedAt: t0 });
        await B.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(B, 400, 8000);
        let regMsg = "";
        B.page.once("dialog", async (d) => { regMsg = d.message(); await d.dismiss(); });
        await openCloudTab(B.page);
        await B.page.locator('#stab-cloud button[data-action="drive-pull"]').click();
        await pollUntil(() => regMsg !== "", 6000, "退版防呆彈窗");
        assert(regMsg.includes("教材總數將由 2 本減少為 1 本"), "退版訊息不符: " + regMsg);
        await pollUntil(async () => ((await B.page.locator("#drive-diag-box").textContent()) || "").includes("已取消套用"), 5000, "顯示已取消套用");
        assert.deepStrictEqual((await readIdb(B.page)).books.map((b) => b.id).sort(), ["u9_a", "u9_b"], "取消後應保留本機雙書");
      } finally {
        await B.ctx.close();
      }
    },
  },
  {
    id: "S15",
    name: "雙機取消讚／書籤防復活：遠端取消同步到另一機＋離線取消不被舊雲端 true 復活",
    async run(browser, url) {
      const t0 = Date.now() - 20000;
      const bA = makeBook("u9_a", "教材A", [0], { updatedAt: t0, bookRev: 1 });
      const errs = [];

      // 情境 A：A 機取消書籤與取消讚並推上雲端（帶較新 interactionTs）；B 機冷重整開機同步
      const fakeDriveA = createFakeGoogleDrive();
      seedCloud(fakeDriveA, {
        books: [bA],
        indexOverrides: {
          syncRev: 1,
          updatedAt: t0,
          bookmarks: { p_u9_a_0: false },
          likes: { p_u9_a_0: false },
          retweets: { p_u9_a_0: false },
          interactionTs: {
            bookmarks: { p_u9_a_0: t0 + 5000 },
            likes: { p_u9_a_0: t0 + 5000 },
            retweets: { p_u9_a_0: t0 + 5000 },
          },
        },
      });
      const devB = await createDevice(browser, fakeDriveA);
      try {
        await seedDevice(devB.page, url, {
          books: [bA],
          chapters: buildFlatChapters([bA], "A"),
          baseRev: 1,
          updatedAt: t0,
          bookmarks: { p_u9_a_0: true },
          likes: { p_u9_a_0: true },
          retweets: { p_u9_a_0: true },
          interactionTs: {
            bookmarks: { p_u9_a_0: t0 },
            likes: { p_u9_a_0: t0 },
            retweets: { p_u9_a_0: t0 },
          },
        });
        await devB.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(devB, 400, 8000);
        const snapB = await readIdb(devB.page);
        if (snapB.profile && snapB.profile.bookmarks && snapB.profile.bookmarks.p_u9_a_0) {
          errs.push("(A) 遠端已取消書籤，但 B 機冷啟動同步後仍保留舊 true");
        }
        if (snapB.profile && snapB.profile.likes && snapB.profile.likes.p_u9_a_0) {
          errs.push("(A) 遠端已取消讚，但 B 機冷啟動同步後仍保留舊 true");
        }
      } finally {
        await devB.ctx.close();
      }

      // 情境 B：B 機離線取消書籤（時間較新），期間雲端對該貼文仍留較舊 true；B 機上線拉取合併不可復活
      const fakeDriveB = createFakeGoogleDrive();
      seedCloud(fakeDriveB, {
        books: [bA],
        indexOverrides: {
          syncRev: 2,
          updatedAt: t0 + 8000,
          bookmarks: { p_u9_a_0: true },
          likes: { p_u9_a_0: true },
          interactionTs: {
            bookmarks: { p_u9_a_0: t0 },
            likes: { p_u9_a_0: t0 },
            retweets: {},
          },
        },
      });
      const devB2 = await createDevice(browser, fakeDriveB);
      try {
        await seedDevice(devB2.page, url, {
          books: [bA],
          chapters: buildFlatChapters([bA], "A"),
          baseRev: 1,
          updatedAt: t0 + 3000,
          bookmarks: { p_u9_a_0: false },
          likes: { p_u9_a_0: false },
          interactionTs: {
            bookmarks: { p_u9_a_0: t0 + 6000 },
            likes: { p_u9_a_0: t0 + 6000 },
            retweets: {},
          },
        });
        await devB2.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(devB2, 400, 8000);
        const snapB2 = await readIdb(devB2.page);
        if (snapB2.profile && snapB2.profile.bookmarks && snapB2.profile.bookmarks.p_u9_a_0) {
          errs.push("(B) 本機離線取消書籤（時間較新），但被雲端舊 true 復活");
        }
        if (snapB2.profile && snapB2.profile.likes && snapB2.profile.likes.p_u9_a_0) {
          errs.push("(B) 本機離線取消讚（時間較新），但被雲端舊 true 復活");
        }
      } finally {
        await devB2.ctx.close();
      }
      assert.strictEqual(errs.length, 0, errs.join(" ; "));
    },
  },
  {
    id: "S16",
    name: "雙機離線分岔（A建新書+生成Ch0 / B生成Ch1+更新lastReadAt）撞版本衝突自動合併與有限重推收斂",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const t0 = Date.now() - 60000;
      const tB = Date.now() - 20000;
      const tA = Date.now() - 10000;

      const makePendingBook = (id, title, updatedAt, extra) => Object.assign({
        id,
        title,
        folderId: "",
        contentHash: `hash_${id}`,
        createdAt: t0,
        updatedAt,
        bookRev: 1,
        chapters: [
          { index: 0, title: "Ch.1 基礎概念", status: "pending", postCount: 0, imageCount: 0 },
          { index: 1, title: "Ch.2 進階應用", status: "pending", postCount: 0, imageCount: 0 },
        ],
      }, extra || {});

      const sharedBase = makePendingBook("book_shared", "共同教材", t0, { lastReadAt: t0 });
      const baseChapters = {
        0: { bookId: "book_shared", index: 0, rawText: "Ch0 原文內容".repeat(12), posts: [], pageImages: {} },
        1: { bookId: "book_shared", index: 1, rawText: "Ch1 原文內容".repeat(12), posts: [], pageImages: {} },
      };
      seedCloud(fakeDrive, {
        books: [sharedBase],
        chaptersByBook: { book_shared: baseChapters },
        indexOverrides: { syncRev: 1, updatedAt: t0 },
      });

      // B 裝置先離線生成 Ch1 + 更新 lastReadAt 並推上雲端（將 syncRev 推進到 2）
      const sharedB = JSON.parse(JSON.stringify(sharedBase));
      sharedB.updatedAt = tB;
      sharedB.lastReadAt = tB;
      sharedB.chapters[1].status = "ready";
      sharedB.chapters[1].postCount = 1;
      const chB = {
        book_shared__0: { bookId: "book_shared", index: 0, rawText: "Ch0 原文內容".repeat(12), posts: [], pageImages: {} },
        book_shared__1: {
          bookId: "book_shared",
          index: 1,
          rawText: "Ch1 原文內容".repeat(12),
          posts: [{ id: "p_s16_b_c1", _bookId: "book_shared", _chIdx: 1, author: "B講師", handle: "@b", avatar: "📘", chapter: "Ch.2 進階應用", text: "B機生成的Ch1貼文", quizzes: [] }],
          pageImages: {},
        },
      };
      const devB = await createDevice(browser, fakeDrive);
      try {
        await seedDevice(devB.page, url, {
          books: [sharedB],
          chapters: chB,
          baseRev: 1,
          updatedAt: tB,
          pendingIndex: true,
          dirtyBooks: { book_shared: true },
        });
        await devB.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await pollUntil(() => (readCloudIndex(fakeDrive) || {}).syncRev >= 2, 10000, "B機先推上雲端 syncRev>=2");
        await waitIdle(devB, 400, 8000);
      } finally {
        await devB.ctx.close();
      }

      // A 裝置在舊 baseRev=1 下離線生成 Ch0 + 新增 book_a_only
      const sharedA = JSON.parse(JSON.stringify(sharedBase));
      sharedA.updatedAt = tA;
      sharedA.chapters[0].status = "ready";
      sharedA.chapters[0].postCount = 1;
      const bookAOnly = makeBook("book_a_only", "A機新書", [0], { updatedAt: tA, bookRev: 1 });
      const chA = {
        book_shared__0: {
          bookId: "book_shared",
          index: 0,
          rawText: "Ch0 原文內容".repeat(12),
          posts: [{ id: "p_s16_a_c0", _bookId: "book_shared", _chIdx: 0, author: "A講師", handle: "@a", avatar: "📘", chapter: "Ch.1 基礎概念", text: "A機生成的Ch0貼文", quizzes: [] }],
          pageImages: {},
        },
        book_shared__1: { bookId: "book_shared", index: 1, rawText: "Ch1 原文內容".repeat(12), posts: [], pageImages: {} },
        book_a_only__0: makeChaptersMap(bookAOnly, "A新書")[0],
      };

      const devA = await createDevice(browser, fakeDrive);
      try {
        await seedDevice(devA.page, url, {
          books: [sharedA, bookAOnly],
          chapters: chA,
          baseRev: 1,
          updatedAt: tA,
          pendingIndex: true,
          dirtyBooks: { book_shared: true, book_a_only: true },
        });
        await devA.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        // A 觸發同步時會撞上 syncRev=2 衝突 -> 自動拉回合併 -> 有限重推至 syncRev>=3
        await pollUntil(() => (readCloudIndex(fakeDrive) || {}).syncRev >= 3, 15000, "A機衝突合併後自動重推 syncRev>=3");
        await waitIdle(devA, 500, 10000);

        const snapA = await readIdb(devA.page);
        const idsA = snapA.books.map((b) => b.id).sort();
        assert.deepStrictEqual(idsA, ["book_a_only", "book_shared"], "A機合併後必須同時保留 book_a_only 與 book_shared");
        const sharedSnapA = snapA.books.find((b) => b.id === "book_shared");
        assert.strictEqual(sharedSnapA.lastReadAt, tB, "A機必須保留 B 機較新的 lastReadAt");
        assert.strictEqual((snapA.chapters.book_shared__0.posts || []).length, 1, "A機 Ch0 貼文不得遺失");
        assert.strictEqual((snapA.chapters.book_shared__1.posts || []).length, 1, "A機必須合併取得 B機 Ch1 貼文");
        assert.strictEqual(snapA.chapters.book_shared__0.posts[0].id, "p_s16_a_c0");
        assert.strictEqual(snapA.chapters.book_shared__1.posts[0].id, "p_s16_b_c1");
        assert.strictEqual(devA.errors.length, 0, "A機不得有 JS 錯誤: " + devA.errors.join("; "));
      } finally {
        await devA.ctx.close();
      }

      // B 機重新打開拉取一次，驗證雙機最終完全收斂
      const devB2 = await createDevice(browser, fakeDrive);
      try {
        await seedDevice(devB2.page, url, {
          books: [sharedB],
          chapters: chB,
          baseRev: 2,
          updatedAt: tB,
        });
        await devB2.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await pollUntil(async () => {
          const s = await readIdb(devB2.page);
          return s.books.some((b) => b.id === "book_a_only") && s.chapters.book_shared__0 && (s.chapters.book_shared__0.posts || []).length === 1;
        }, 12000, "B機拉齊收斂結果");
        await waitIdle(devB2, 400, 8000);

        const snapB2 = await readIdb(devB2.page);
        assert.deepStrictEqual(snapB2.books.map((b) => b.id).sort(), ["book_a_only", "book_shared"], "B機最終須擁有兩本書");
        const sharedSnapB2 = snapB2.books.find((b) => b.id === "book_shared");
        assert.strictEqual(sharedSnapB2.lastReadAt, tB, "B機 lastReadAt 不應倒退");
        assert.strictEqual(snapB2.chapters.book_shared__0.posts[0].id, "p_s16_a_c0", "B機須收到 A機 Ch0");
        assert.strictEqual(snapB2.chapters.book_shared__1.posts[0].id, "p_s16_b_c1", "B機須保留 B機 Ch1");
        assert.strictEqual(devB2.errors.length, 0, "B機不得有 JS 錯誤: " + devB2.errors.join("; "));
      } finally {
        await devB2.ctx.close();
      }
    },
  },
  {
    id: "S17",
    name: "雙機獨立 PDF 雲端分塊同步、切書自動下載即時升級燈箱與刪書進垃圾桶",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const t0 = Date.now() - 20000;
      const svgImg =
        "data:image/svg+xml;utf8," +
        encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#111"/><text x="50%" y="50%" fill="#fff" font-size="36" text-anchor="middle">S17_VEC</text></svg>');
      const bMain = makeBook("s17_b", "雙機向量專書", [0]);
      bMain.chapters[0].startPage = 1;
      bMain.chapters[0].endPage = 2;
      bMain.chapters[0].visualPages = [1];
      bMain.chapters[0].scannedPages = [];
      const bOther = makeBook("s17_other", "另一本教材", [0]);
      const chs = {
        s17_b__0: {
          bookId: "s17_b",
          index: 0,
          rawText: "S17 原文內容",
          pageImages: { "1": svgImg },
          posts: [{
            id: "s17_p0",
            author: "AI",
            handle: "@ai",
            sourcePage: 1,
            sourcePages: [1],
            needsImage: true,
            imageCaption: "S17 向量圖",
            imageGuides: [{ page: 1, caption: "S17 向量圖", guide: "雙機向量同步驗證。" }],
            text: "雙機獨立 PDF 同步測試貼文。",
          }],
        },
        s17_other__0: makeChaptersMap(bOther, "另一本")[0],
      };
      seedCloud(fakeDrive, {
        books: [bMain, bOther],
        chaptersByBook: { s17_b: { 0: chs.s17_b__0 }, s17_other: { 0: chs.s17_other__0 } },
        imagesByBook: { s17_b: { 0: { pageImages: { "1": svgImg } } } },
        indexOverrides: { syncRev: 1, updatedAt: t0 },
      });

      const mockPdfJsStub = `
        (function () {
          window.pdfjsLib = {
            GlobalWorkerOptions: {},
            OPS: {},
            getDocument: function () {
              return {
                promise: Promise.resolve({
                  numPages: 2,
                  destroy: function () {},
                  getPage: async function () {
                    return {
                      getViewport: function (opts) {
                        const s = (opts && opts.scale) || 1;
                        return { width: 600 * s, height: 400 * s, scale: s };
                      },
                      render: function (params) {
                        const ctx = params && params.canvasContext;
                        if (ctx && ctx.fillRect) { ctx.fillStyle = "#1d9bf0"; ctx.fillRect(0, 0, 20, 20); }
                        return { cancel: function () {}, promise: Promise.resolve() };
                      },
                    };
                  },
                }),
              };
            },
          };
        })();
      `;

      // A 機：於章節管理補綁原 PDF -> 自動 resumable 上傳 pdf_s17_b.pdf -> 顯示「本機＋雲端就緒」
      const devA = await createDevice(browser, fakeDrive, { onDialog: (d) => d.accept() });
      try {
        await devA.page.route("**/*pdf.min.js*", (r) => r.fulfill({ status: 200, contentType: "application/javascript", body: mockPdfJsStub }));
        await devA.page.addInitScript(mockPdfJsStub);
        await seedDevice(devA.page, url, {
          books: [bMain, bOther],
          chapters: chs,
          baseRev: 1,
          updatedAt: t0,
          currentBookId: "s17_b",
          selectedChapterIdx: 0,
        });
        await devA.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(devA, 400, 8000);
        await devA.page.locator('.tab-btn[data-tab="chapters"]').click();
        await devA.page.locator('button[data-action="open-chapter-resplit"]').first().click();
        await devA.page.waitForSelector("#chapter-adjust-modal:not(.hidden)", { timeout: 5000 });
        const [fc] = await Promise.all([
          devA.page.waitForEvent("filechooser"),
          devA.page.locator("#ch-mgr-pdf-btn").click(),
        ]);
        await fc.setFiles([{
          name: "s17_source.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from("%PDF-1.4\n%S17_VECTOR_CONTENT\n%%EOF"),
        }]);
        await pollUntil(() => fakeDrive.listFiles(false).some((f) => f.name === "pdf_s17_b.pdf"), 10000, "A機上傳 pdf_s17_b.pdf 至雲端");
        await devA.page.waitForFunction(() => {
          const el = document.getElementById("ch-mgr-pdf-status");
          return el && el.textContent && el.textContent.includes("本機＋雲端就緒");
        }, null, { timeout: 6000 });
        await closeModalIfOpen(devA.page, "chapter-adjust-modal");
        assert.strictEqual(devA.errors.length, 0, "A機不得有 JS 錯誤: " + devA.errors.join("; "));
      } finally {
        await devA.ctx.close();
      }

      // B 機（空本機 PDF 金庫）：切入 s17_b -> 背景自動下載 pdf_s17_b.pdf -> 放大燈箱顯示「向量高清」
      const devB = await createDevice(browser, fakeDrive);
      try {
        await devB.page.route("**/*pdf.min.js*", (r) => r.fulfill({ status: 200, contentType: "application/javascript", body: mockPdfJsStub }));
        await devB.page.addInitScript(mockPdfJsStub);
        await seedDevice(devB.page, url, {
          books: [bMain, bOther],
          chapters: chs,
          baseRev: 1,
          updatedAt: t0,
          currentBookId: "s17_other",
          selectedChapterIdx: 0,
        });
        await devB.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(devB, 400, 8000);
        await devB.page.locator('.nav-item[data-action="open-library"]').click();
        await devB.page.waitForSelector("#library-modal:not(.hidden)", { timeout: 5000 });
        await devB.page.locator('#lib-folder-bar .folder-pill[data-fid="all"]').click();
        await devB.page.locator('#library-list .book-card[data-book-id="s17_b"]').click();
        await devB.page.waitForSelector("#library-modal", { state: "hidden", timeout: 5000 });
        await devB.page.waitForSelector('article.tweet-card[data-post-id="s17_p0"] [data-action="open-lightbox"]', { state: "visible", timeout: 6000 });
        await devB.page.locator('article.tweet-card[data-post-id="s17_p0"] [data-action="open-lightbox"]').first().click();
        await devB.page.waitForSelector("#lightbox-modal:not(.hidden)", { timeout: 5000 });
        const stageBox = await devB.page.locator(".lightbox-stage").boundingBox();
        await devB.page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2);
        for (let i = 0; i < 6; i++) await devB.page.mouse.wheel(0, -120);
        await devB.page.waitForFunction(() => {
          const cv = document.querySelector(".lb-slide .lb-vector-overlay");
          const st = document.getElementById("lb-vector-status");
          return cv && getComputedStyle(cv).opacity === "1" && st && st.textContent.includes("向量高清");
        }, null, { timeout: 8000 });
        assert.strictEqual(devB.errors.length, 0, "B機不得有 JS 錯誤: " + devB.errors.join("; "));
      } finally {
        await devB.ctx.close();
      }

      // A 機刪除 s17_b -> 驗證雲端 pdf_s17_b.pdf 進入垃圾桶（trashed === true，0 次 DELETE）
      const devA2 = await createDevice(browser, fakeDrive, { onDialog: (d) => d.accept() });
      try {
        await seedDevice(devA2.page, url, {
          books: [bMain, bOther],
          chapters: chs,
          baseRev: 1,
          updatedAt: t0,
          currentBookId: "s17_other",
          selectedChapterIdx: 0,
        });
        await devA2.page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await waitIdle(devA2, 400, 8000);
        await deleteBookViaUI(devA2.page, "s17_b");
        await pollUntil(() => {
          const f = fakeDrive.listFiles(true).find((x) => x.name === "pdf_s17_b.pdf");
          return !!(f && f.trashed === true);
        }, 10000, "pdf_s17_b.pdf 應被移至垃圾桶 trashed=true");
        assert.strictEqual(fakeDrive.getDeleteCount(), 0, "嚴禁發出任何永久 DELETE 請求");
        assert.strictEqual(devA2.errors.length, 0, "A2機不得有 JS 錯誤: " + devA2.errors.join("; "));
      } finally {
        await devA2.ctx.close();
      }
    },
  },
];

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--reset") && fs.existsSync(CHECKPOINT_FILE)) {
    fs.unlinkSync(CHECKPOINT_FILE);
    console.log("已清除測試紀錄檔:", CHECKPOINT_FILE);
  }
  const cp = loadCheckpoint(CHECKPOINT_FILE);
  const appHash = getAppHash();

  if (args.includes("--list")) {
    console.log(`[雲端同步測試清單] 目前 app.js hash=${appHash}（紀錄 hash=${cp.appHash || "無"}）`);
    for (const c of CASES) {
      const st = cp.passed[c.id] ? "PASS" : cp.failed[c.id] ? "FAIL" : "PENDING";
      console.log(`  [${st.padEnd(7)}] ${c.id} ${c.name}`);
    }
    return;
  }

  if (cp.appHash && cp.appHash !== appHash && !args.includes("--all")) {
    console.log(`[注意] app.js 已變動（${cp.appHash} -> ${appHash}）；依續跑模式跳過已通過案例，封版前建議跑 --all`);
  }

  const onlyArg = args.find((a) => a.startsWith("--only="));
  let targets;
  if (onlyArg) {
    const wanted = new Set(onlyArg.slice(7).split(",").map((s) => s.trim().toUpperCase()).filter(Boolean));
    targets = CASES.filter((c) => wanted.has(c.id));
    if (!targets.length) throw new Error("找不到指定案例: " + onlyArg);
  } else if (args.includes("--retry-failed")) {
    targets = CASES.filter((c) => Boolean(cp.failed[c.id]));
  } else if (args.includes("--all")) {
    targets = CASES.slice();
  } else {
    targets = CASES.filter((c) => !cp.passed[c.id]);
  }

  if (!targets.length) {
    console.log("[雲端同步測試] 所有目標案例皆已通過，無需重跑。（加 --all 可全套重跑）");
    return;
  }

  console.log(`[雲端同步測試] 本次執行 ${targets.length}/${CASES.length} 條：${targets.map((c) => c.id).join(", ")}`);
  const { server, url } = await startStaticServer({ withEmptyPage: true });
  const browser = await chromium.launch({ headless: true });
  let runPassed = 0;
  let runFailed = 0;

  try {
    for (const c of targets) {
      const t0 = Date.now();
      try {
        await c.run(browser, url);
        const ms = Date.now() - t0;
        cp.passed[c.id] = { name: c.name, at: new Date().toISOString(), ms, appHash };
        delete cp.failed[c.id];
        cp.appHash = appHash;
        saveCheckpoint(CHECKPOINT_FILE, cp);
        runPassed += 1;
        console.log(`  PASS ${c.id} (${ms}ms) ${c.name}`);
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        cp.failed[c.id] = { name: c.name, error: msg, at: new Date().toISOString(), appHash };
        delete cp.passed[c.id];
        cp.appHash = appHash;
        saveCheckpoint(CHECKPOINT_FILE, cp);
        runFailed += 1;
        console.log(`  FAIL ${c.id} ${c.name}\n       -> ${msg}`);
      }
    }
  } finally {
    await browser.close();
    server.close();
  }

  const totalPassed = CASES.filter((c) => cp.passed[c.id]).length;
  console.log(`\n[雲端同步測試總結] 本次 通過 ${runPassed}/${runPassed + runFailed}｜累計已通過 ${totalPassed}/${CASES.length}`);
  if (runFailed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("雲端同步測試崩潰:", err);
  process.exit(1);
});
