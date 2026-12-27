"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const assert = require("assert");
const { chromium } = require("playwright");
const { createFakeGoogleDrive } = require("./fake_gdrive");

const ROOT = path.resolve(__dirname, "..");
const CHECKPOINT_FILE = path.join(__dirname, ".ui_quirks_passed.json");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

function getAppHash() {
  const buf = fs.readFileSync(path.join(ROOT, "app.js"));
  return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 12);
}

function loadCheckpoint(curHash) {
  try {
    const raw = JSON.parse(fs.readFileSync(CHECKPOINT_FILE, "utf8"));
    if (raw && raw.appHash === curHash) return raw;
  } catch (e) {}
  return { appHash: curHash, passed: {}, failed: {} };
}

function saveCheckpoint(cp) {
  fs.writeFileSync(CHECKPOINT_FILE, JSON.stringify(cp, null, 2), "utf8");
}

function startStaticServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const p = (req.url || "/").split("?")[0];
      if (p === "/__test_empty__") {
        res.writeHead(200, { "Content-Type": MIME[".html"] });
        return res.end("<!doctype html><html><body></body></html>");
      }
      const fp = path.join(ROOT, p === "/" ? "index.html" : p.slice(1));
      if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { "Content-Type": MIME[path.extname(fp)] || "application/octet-stream" });
      fs.createReadStream(fp).pipe(res);
    });
    srv.listen(0, "127.0.0.1", () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}` }));
  });
}

async function pollUntil(fn, timeoutMs, desc) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error("等待逾時: " + desc + (lastErr ? " | " + lastErr.message : ""));
}

function makeBook(id, title, chIndices, opts) {
  const now = Date.now();
  const o = opts || {};
  return {
    id,
    title,
    folderId: o.folderId || "",
    contentHash: o.contentHash || `hash_${id}`,
    createdAt: o.createdAt || now - 10000,
    updatedAt: o.updatedAt || now - 5000,
    bookRev: o.bookRev || 1,
    chapters: chIndices.map((idx) => ({
      index: idx,
      title: (o.chTitles && o.chTitles[idx]) || `Ch.${idx} 單元`,
      status: "ready",
      postCount: o.postsPerCh || 1,
      imageCount: 0,
    })),
  };
}

function makeChapters(books, opts) {
  const o = opts || {};
  const map = {};
  for (const b of books) {
    for (const ch of b.chapters) {
      const cnt = o.postsPerCh || 1;
      const posts = [];
      for (let i = 0; i < cnt; i++) {
        const pid = `p_${b.id}_${ch.index}_${i}`;
        const post = {
          id: pid,
          _bookId: b.id,
          _chIdx: ch.index,
          text: o.textFn ? o.textFn(b, ch.index, i) : `${b.title} 第 ${ch.index} 章 知識點 ${i} 關鍵詞【重要概念】`,
          quizzes: o.withQuiz && i === 0 ? [
            {
              id: `qz_${pid}`,
              q: `${b.title} 第 ${ch.index} 章測驗題`,
              options: ["選項A", "選項B", "選項C", "選項D"],
              answer: 0,
              explain: "詳解內容",
            },
          ] : [],
        };
        posts.push(post);
      }
      map[`${b.id}__${ch.index}`] = {
        bookId: b.id,
        index: ch.index,
        rawText: `raw ${b.id} ${ch.index}`,
        posts,
        pageImages: {},
      };
    }
  }
  return map;
}

async function seedDevice(page, url, cfg) {
  await page.goto(url + "/__test_empty__", { waitUntil: "domcontentloaded" });
  await page.evaluate(async (c) => {
    localStorage.clear();
    sessionStorage.clear();
    if (c.localStorage) {
      for (const [k, v] of Object.entries(c.localStorage)) {
        localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
      }
    }
    await new Promise((res, rej) => {
      const del = indexedDB.deleteDatabase("XStudyPersistentDB_v6");
      del.onsuccess = res;
      del.onerror = rej;
      del.onblocked = res;
    });
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open("XStudyPersistentDB_v6", 6);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains("kv")) r.result.createObjectStore("kv");
        if (!r.result.objectStoreNames.contains("chapters")) r.result.createObjectStore("chapters");
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise((res, rej) => {
      const tx = db.transaction(["kv", "chapters"], "readwrite");
      const kv = tx.objectStore("kv");
      const chs = tx.objectStore("chapters");
      if (c.books) kv.put(c.books, "books_v3");
      if (c.folders) kv.put(c.folders, "folders_v5");
      if (c.profile !== false) {
        kv.put(
          Object.assign(
            {
              books: c.books || [],
              folders: c.folders || [],
              currentBookId: (c.books && c.books[0] && c.books[0].id) || "",
              selectedChapterIdx: (c.books && c.books[0] && c.books[0].chapters && c.books[0].chapters[0] && c.books[0].chapters[0].index) ?? 0,
            },
            c.profile || {}
          ),
          "profile_v3"
        );
      }
      if (c.driveConfig) kv.put(c.driveConfig, "drive_config");
      if (c.chapters) {
        for (const [k, v] of Object.entries(c.chapters)) chs.put(v, k);
      }
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  }, cfg);
}

async function readIdb(page) {
  return await page.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open("XStudyPersistentDB_v6", 6);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const out = { books: null, folders: null, profile: null, chapters: {} };
    await new Promise((res, rej) => {
      const tx = db.transaction(["kv", "chapters"], "readonly");
      const kv = tx.objectStore("kv");
      const chs = tx.objectStore("chapters");
      const r1 = kv.get("books_v3");
      const r2 = kv.get("folders_v5");
      const r3 = kv.get("profile_v3");
      const r4 = chs.openCursor();
      r1.onsuccess = () => { out.books = r1.result; };
      r2.onsuccess = () => { out.folders = r2.result; };
      r3.onsuccess = () => { out.profile = r3.result; };
      r4.onsuccess = () => {
        const cur = r4.result;
        if (cur) { out.chapters[cur.key] = cur.value; cur.continue(); }
      };
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    db.close();
    return out;
  });
}

async function createPageCtx(browser, opts) {
  const o = opts || {};
  const ctx = await browser.newContext({ viewport: o.viewport || { width: 1280, height: 800 } });
  const errors = [];
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => {
    if (m.type() === "error") {
      const txt = m.text();
      if (!/favicon|Failed to load resource/.test(txt)) errors.push("console.error: " + txt);
    }
  });
  page.on("dialog", (d) => d.accept());
  return { ctx, page, errors };
}

async function closeModalIfOpen(page, modalId) {
  const m = page.locator("#" + modalId + ":not(.hidden)");
  if ((await m.count()) > 0) {
    const btn = page.locator(`#${modalId} button[data-action="close-modal"]`);
    if ((await btn.count()) > 0) {
      await btn.first().click();
      await page.waitForSelector("#" + modalId + ".hidden", { state: "attached", timeout: 4000 });
    }
  }
}

async function openLibrary(page) {
  await closeModalIfOpen(page, "settings-modal");
  if ((await page.locator("#library-modal:not(.hidden)").count()) === 0) {
    await page.locator('.nav-item[data-action="open-library"]').click();
    await page.waitForSelector("#library-modal:not(.hidden)", { state: "visible", timeout: 5000 });
  }
}

async function openSettings(page, stab) {
  await closeModalIfOpen(page, "library-modal");
  if ((await page.locator("#settings-modal:not(.hidden)").count()) === 0) {
    await page.locator('.nav-item[data-action="open-settings"]').click();
    await page.waitForSelector("#settings-modal:not(.hidden)", { state: "visible", timeout: 5000 });
  }
  if (stab) {
    await page.locator(`#settings-sub-tabs button[data-action="switch-stab"][data-stab="${stab}"]`).click();
  }
}

async function deleteBookViaUI(page, bookId) {
  await openLibrary(page);
  await page.waitForSelector(`#library-list [data-action="open-book-menu"][data-book-id="${bookId}"]`, { state: "visible", timeout: 5000 });
  await page.locator(`#library-list [data-action="open-book-menu"][data-book-id="${bookId}"]`).click();
  await page.waitForSelector(`button[data-action="menu-delete-book"][data-book-id="${bookId}"]`, { state: "visible", timeout: 5000 });
  await page.locator(`button[data-action="menu-delete-book"][data-book-id="${bookId}"]`).click();
  await page.waitForSelector(`button[data-action="confirm-delete-book"][data-book-id="${bookId}"]`, { state: "visible", timeout: 5000 });
  await page.locator(`button[data-action="confirm-delete-book"][data-book-id="${bookId}"]`).click();
  await pollUntil(
    async () => (await page.locator(`#library-list [data-action="open-book-menu"][data-book-id="${bookId}"]`).count()) === 0,
    5000,
    `移除書 ${bookId}`
  );
}

const CASES = [
  {
    id: "Q1",
    name: "設定切換後冷重整：關鍵字遮罩、深色模式、預生成深讀不可失憶",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const b1 = makeBook("q1_a", "設定測試書", [0]);
        await seedDevice(page, url, { books: [b1], chapters: makeChapters([b1]) });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q1_a_0_0"]');

        await openSettings(page);
        const ids = ["set-mask-toggle", "set-dark-toggle", "toggle-pregen-deep"];
        const before = await page.evaluate((list) => {
          const r = {};
          for (const id of list) {
            const el = document.getElementById(id);
            if (!el) throw new Error("找不到設定開關: " + id);
            if (!el.checked) el.click();
            r[id] = el.checked;
          }
          return r;
        }, ids);
        assert.deepStrictEqual(before, { "set-mask-toggle": true, "set-dark-toggle": true, "toggle-pregen-deep": true }, "點擊後三項開關應皆為 true");
        await page.waitForTimeout(700);

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q1_a_0_0"]');
        await openSettings(page);
        const after = await page.evaluate((list) => {
          const r = {};
          for (const id of list) r[id] = !!document.getElementById(id)?.checked;
          return r;
        }, ids);
        const lost = ids.filter((id) => after[id] !== true);
        assert.strictEqual(lost.length, 0, "冷重整後下列設定失憶歸零: " + lost.join(", ") + " | 實際=" + JSON.stringify(after));
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q2",
    name: "正在讀的書被刪與刪到 0 本（含跳號教材 [2,5]）：順暢切書、不長回範例書、不留死指標",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const bA = makeBook("q2_a", "跳號教材A", [2, 5]);
        const bB = makeBook("q2_b", "普通教材B", [0]);
        await seedDevice(page, url, {
          books: [bA, bB],
          chapters: makeChapters([bA, bB]),
          profile: { currentBookId: "q2_a", selectedChapterIdx: 2 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q2_a_2_0"]');

        await deleteBookViaUI(page, "q2_a");
        await closeModalIfOpen(page, "library-modal");
        await page.waitForSelector('article.tweet-card[data-post-id="p_q2_b_0_0"]', { timeout: 5000 });

        await deleteBookViaUI(page, "q2_b");
        await page.waitForTimeout(400);
        let snap = await readIdb(page);
        assert.strictEqual((snap.books || []).length, 0, "刪光後 books_v3 應為空陣列");
        assert.strictEqual((snap.profile && snap.profile.books ? snap.profile.books.length : 0), 0, "刪光後 profile_v3.books 應為空陣列");

        const staleRS = await page.evaluate(() => {
          const hits = [];
          for (const k of Object.keys(localStorage)) {
            if (!/reading|state/i.test(k)) continue;
            try {
              const v = JSON.parse(localStorage.getItem(k));
              if (v && (v.activeBookId === "q2_a" || v.activeBookId === "q2_b")) hits.push(k + "=" + v.activeBookId);
            } catch (e) {}
          }
          return hits;
        });
        assert.strictEqual(staleRS.length, 0, "刪光後 readingState 不可殘留已刪書死指標: " + staleRS.join(", "));

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForTimeout(800);
        snap = await readIdb(page);
        assert.strictEqual((snap.books || []).length, 0, "刪光冷重整後不得長回範例書: " + JSON.stringify((snap.books || []).map((b) => b.id)));
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q3",
    name: "書名與章節重命名防呆與特殊字元（純空白、XSS/引號、超長 250 字元）",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const bA = makeBook("q3_a", "原始書名", [0]);
        await seedDevice(page, url, { books: [bA], chapters: makeChapters([bA]) });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q3_a_0_0"]');

        // (a) 純空白防呆
        await openLibrary(page);
        await page.locator('#library-list [data-action="open-book-menu"][data-book-id="q3_a"]').click();
        await page.locator('button[data-action="menu-rename-book"][data-book-id="q3_a"]').click();
        await page.locator("#dlg-book-title").fill("   ");
        await page.locator('button[data-action="confirm-rename-book"][data-book-id="q3_a"]').click();
        await page.waitForTimeout(200);
        let snap = await readIdb(page);
        assert.strictEqual(snap.books[0].title, "原始書名", "純空白不得覆寫原書名");

        // (b) 特殊字元與 XSS
        const tricky = '生化 "重點" > <img src=x onerror="window.__xss=1"> A&B';
        await page.locator("#dlg-book-title").fill(tricky);
        await page.locator('button[data-action="confirm-rename-book"][data-book-id="q3_a"]').click();
        await page.waitForTimeout(300);

        // 開刪除彈窗再取消，測試逃脫
        await page.locator('#library-list [data-action="open-book-menu"][data-book-id="q3_a"]').click();
        await page.locator('button[data-action="menu-delete-book"][data-book-id="q3_a"]').click();
        await page.waitForSelector("#custom-dialog:not(.hidden)");
        const xssCheck = await page.evaluate(() => ({
          flag: window.__xss,
          badImgs: document.querySelectorAll('img[src="x"]').length,
        }));
        assert.strictEqual(xssCheck.flag, undefined, "書名觸發 XSS 執行!");
        assert.strictEqual(xssCheck.badImgs, 0, "書名未被 escape，注入了 img 元素!");
        await page.keyboard.press("Escape");
        await closeModalIfOpen(page, "library-modal");

        // 冷重整確認保留原字
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q3_a_0_0"]');
        snap = await readIdb(page);
        assert.strictEqual(snap.books[0].title, tricky, "冷重整後特殊字元書名應完整保留");

        // (c) 超長 250 字元不破版產生水平捲動
        const longName = "超長".repeat(125);
        await openLibrary(page);
        await page.locator('#library-list [data-action="open-book-menu"][data-book-id="q3_a"]').click();
        await page.locator('button[data-action="menu-rename-book"][data-book-id="q3_a"]').click();
        await page.locator("#dlg-book-title").fill(longName);
        await page.locator('button[data-action="confirm-rename-book"][data-book-id="q3_a"]').click();
        await page.waitForTimeout(300);
        const overflow = await page.evaluate(() => {
          const box = document.querySelector("#library-modal .modal-box");
          return {
            pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
            boxOverflow: box ? box.scrollWidth - box.clientWidth : 0,
          };
        });
        assert(overflow.pageOverflow <= 2, "超長書名撐破整頁水平寬度: +" + overflow.pageOverflow + "px");
        assert(overflow.boxOverflow <= 8, "超長書名撐破書櫃 modal 水平寬度: +" + overflow.boxOverflow + "px");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q4",
    name: "連點狂擊防重入：愛心/書籤、確認刪書、雲端上載按鈕（不得雙份寫入 index.json）",
    async run(browser, url) {
      const fakeDrive = createFakeGoogleDrive();
      const { ctx, page, errors } = await createPageCtx(browser);
      let indexWrites = 0;
      await ctx.route("https://www.googleapis.com/**", async (route) => {
        const req = route.request();
        const u = req.url();
        const body = req.postData() || "";
        const isIndexUpload = u.includes("upload/drive/v3/files") && (() => {
          if (body.startsWith("--")) {
            const nameMatch = body.match(/"name"\s*:\s*"([^"]+)"/);
            if (nameMatch) return nameMatch[1] === "index.json";
          }
          const hit = fakeDrive.listFiles(true).find((f) => u.includes("/" + f.id));
          if (hit) return hit.name === "index.json";
          return !body.startsWith("--") && /"syncRev"/.test(body);
        })();
        if (isIndexUpload) {
          indexWrites++;
          await new Promise((r) => setTimeout(r, 600));
        }
        const resp = await fakeDrive.fetch(u, { method: req.method(), headers: req.headers(), body });
        if (resp.status === 204) return route.fulfill({ status: 204 });
        return route.fulfill({ status: resp.status, contentType: "application/json; charset=utf-8", body: await resp.text() });
      });
      try {
        const bA = makeBook("q4_a", "連點A", [0]);
        const bB = makeBook("q4_b", "連點B", [0]);
        await seedDevice(page, url, {
          books: [bA, bB],
          chapters: makeChapters([bA, bB]),
          localStorage: { xstudy_gdrive_token: { accessToken: "t", expiresAt: Date.now() + 3600000 } },
          driveConfig: { connected: true, autoSync: false, folderName: "X-Study_推學教材庫" },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q4_a_0_0"]');

        // (a) 愛心與書籤連點 3 次 -> 應為 true
        const hasLikeBtn = await page.evaluate(() => {
          const lk = document.querySelector('button[data-action="like"][data-id="p_q4_a_0_0"]');
          const bm = document.querySelector('button[data-action="bookmark"][data-id="p_q4_a_0_0"]');
          if (!bm) throw new Error("找不到書籤按鈕");
          if (lk) { lk.click(); lk.click(); lk.click(); }
          bm.click(); bm.click(); bm.click();
          return !!lk;
        });
        await page.waitForTimeout(500);
        const snap1 = await readIdb(page);
        if (hasLikeBtn) assert.strictEqual(!!(snap1.profile.likes && snap1.profile.likes["p_q4_a_0_0"]), true, "愛心連點 3 次後應為開啟狀態");
        assert.strictEqual(!!(snap1.profile.bookmarks && snap1.profile.bookmarks["p_q4_a_0_0"]), true, "書籤連點 3 次後應為開啟狀態");

        // (b) 刪書確認鈕同步連點 3 次
        await openLibrary(page);
        await page.locator('#library-list [data-action="open-book-menu"][data-book-id="q4_b"]').click();
        await page.locator('button[data-action="menu-delete-book"][data-book-id="q4_b"]').click();
        await page.waitForSelector('button[data-action="confirm-delete-book"][data-book-id="q4_b"]');
        await page.evaluate(() => {
          const b = document.querySelector('button[data-action="confirm-delete-book"][data-book-id="q4_b"]');
          b.click(); b.click(); b.click();
        });
        await page.waitForTimeout(500);
        const snap2 = await readIdb(page);
        assert.deepStrictEqual(snap2.books.map((x) => x.id), ["q4_a"], "連點刪書後應只剩 q4_a");

        // (c) 上載鈕同步連點 3 次 -> 只能寫入 index.json 1 次
        await openSettings(page, "cloud");
        await page.waitForSelector('#stab-cloud button[data-action="drive-push"]');
        await page.evaluate(() => {
          const b = document.querySelector('#stab-cloud button[data-action="drive-push"]');
          b.click(); b.click(); b.click();
        });
        await pollUntil(() => indexWrites >= 1, 8000, "首次上載寫入");
        await page.waitForTimeout(1500);
        assert.strictEqual(indexWrites, 1, "連點 drive-push 3 次不應寫入多份 index.json，實際次數: " + indexWrites);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q5",
    name: "手機 390×844 + 最大縮放開章節 ⋯ 選單：不偏移裁切、點外部/Escape 可收起",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { viewport: { width: 390, height: 844 } });
      try {
        const bA = makeBook("q5_a", "手機排版書", [0, 1]);
        await seedDevice(page, url, {
          books: [bA],
          chapters: makeChapters([bA]),
          profile: { chapterStats: { q5_a__0: { rounds: 2, answered: 3, correct: 2 } } },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q5_a_0_0"]');

        await openSettings(page);
        await page.evaluate(() => {
          const sl = document.getElementById("font-size-slider");
          sl.value = "9";
          sl.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await closeModalIfOpen(page, "settings-modal");

        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').click();
        await page.waitForSelector('[data-action="open-ch-menu"]', { timeout: 5000 });
        await page.locator('[data-action="open-ch-menu"]').first().click();
        await page.waitForSelector("#ch-popover-menu", { state: "visible", timeout: 3000 });

        const rect = await page.evaluate(() => {
          const p = document.getElementById("ch-popover-menu");
          const r = p.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight, zoom: getComputedStyle(p).zoom };
        });
        assert(rect.left >= -2 && rect.right <= rect.vw + 2, "章節選單水平超出手機視窗: " + JSON.stringify(rect));
        assert(rect.top >= -2 && rect.bottom <= rect.vh + 2, "章節選單垂直超出手機視窗: " + JSON.stringify(rect));

        // 點空白收起
        await page.mouse.click(10, 400);
        await page.waitForTimeout(150);
        assert.strictEqual(await page.locator("#ch-popover-menu").count(), 0, "點空白處應收起 #ch-popover-menu");

        // 重開按 Escape 收起
        await page.locator('[data-action="open-ch-menu"]').first().click();
        await page.waitForSelector("#ch-popover-menu", { state: "visible", timeout: 3000 });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(150);
        assert.strictEqual(await page.locator("#ch-popover-menu").count(), 0, "按 Escape 應收起 #ch-popover-menu");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q6",
    name: "Modal 疊層與關閉行為（✕、點遮罩、Escape、連續開關不留透明遮罩卡死）",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const bA = makeBook("q6_a", "遮罩測試書", [0]);
        await seedDevice(page, url, { books: [bA], chapters: makeChapters([bA]) });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q6_a_0_0"]');

        // 書櫃用 X 關
        await openLibrary(page);
        await closeModalIfOpen(page, "library-modal");

        // 設定點遮罩關
        await openSettings(page);
        await page.mouse.click(10, 10);
        await page.waitForSelector("#settings-modal.hidden", { state: "attached", timeout: 3000 });

        // 個人資料用 Escape 關
        await page.locator('.header-avatar-btn[data-action="open-drawer"]').click();
        await page.locator('.drawer-item[data-action="open-profile"]').click();
        await page.waitForSelector("#profile-modal:not(.hidden)", { state: "visible", timeout: 3000 });
        await page.keyboard.press("Escape");
        await page.waitForSelector("#profile-modal.hidden", { state: "attached", timeout: 3000 });

        // 疊層：書櫃 -> 書選單 (#custom-dialog) -> Escape 只關最上層
        await openLibrary(page);
        await page.locator('#library-list [data-action="open-book-menu"][data-book-id="q6_a"]').click();
        await page.waitForSelector("#custom-dialog:not(.hidden)", { state: "visible", timeout: 3000 });
        await page.keyboard.press("Escape");
        await page.waitForSelector("#custom-dialog.hidden", { state: "attached", timeout: 3000 });
        assert.strictEqual(await page.locator("#library-modal:not(.hidden)").count(), 1, "按一次 Escape 應只關上層對話框，保留書櫃");
        await page.keyboard.press("Escape");
        await page.waitForSelector("#library-modal.hidden", { state: "attached", timeout: 3000 });

        // 畫面中央不可被透明遮罩攔截
        const blocker = await page.evaluate(() => {
          const el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
          const stuck = document.querySelectorAll(".modal-backdrop:not(.hidden), #custom-dialog:not(.hidden)").length;
          return { stuck, isBackdrop: !!(el && el.classList && el.classList.contains("modal-backdrop")), tag: el ? el.tagName : "" };
        });
        assert.strictEqual(blocker.stuck, 0, "關閉後仍有可見遮罩");
        assert.strictEqual(blocker.isBackdrop, false, "畫面中央被 modal-backdrop 卡死");
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="bookmarks"]').click();
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q7",
    name: "跳號教材 [2,5]：對 index=5 重命名與複習進度歸零不得誤傷 index=2",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const bA = makeBook("q7_a", "跳號進度書", [2, 5]);
        await seedDevice(page, url, {
          books: [bA],
          chapters: makeChapters([bA]),
          profile: {
            chapterStats: {
              q7_a__2: { rounds: 3, answered: 5, correct: 4 },
              q7_a__5: { rounds: 2, answered: 4, correct: 3 },
            },
          },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q7_a_2_0"]');

        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').click();
        const menuBtn5 = page.locator('[data-action="open-ch-menu"][data-ch="5"]').first();
        await menuBtn5.waitFor({ state: "visible", timeout: 5000 });

        // 重命名 index=5
        await menuBtn5.click();
        await page.locator('button[data-action="menu-rename-ch"][data-ch="5"]').click();
        await page.locator("#dlg-ch-title").fill("新第五章標題");
        await page.locator('button[data-action="confirm-rename-ch"]').click();
        await page.waitForTimeout(350);

        // 進度歸零 index=5
        await menuBtn5.click();
        await page.waitForSelector('button[data-action="menu-reset-ch"][data-ch="5"]', { state: "visible", timeout: 3000 });
        await page.locator('button[data-action="menu-reset-ch"][data-ch="5"]').click();
        await page.waitForTimeout(300);
        // 若有二次確認彈窗
        const confirmBtn = page.locator('#custom-dialog:not(.hidden) button.btn-danger, #custom-dialog:not(.hidden) button.btn-primary');
        if ((await confirmBtn.count()) > 0) {
          await confirmBtn.last().click();
          await page.waitForTimeout(300);
        }

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForTimeout(500);
        const snap = await readIdb(page);
        const ch2 = snap.books[0].chapters.find((c) => c.index === 2);
        const ch5 = snap.books[0].chapters.find((c) => c.index === 5);
        assert.strictEqual(ch5.title, "新第五章標題", "index=5 重命名冷重整未保留");
        assert.strictEqual(ch2.title, "Ch.2 單元", "index=2 標題不應被誤改");
        const st2 = snap.profile.chapterStats && snap.profile.chapterStats.q7_a__2;
        const st5 = snap.profile.chapterStats && snap.profile.chapterStats.q7_a__5;
        assert.strictEqual(st2 && st2.rounds, 3, "index=2 的 rounds=3 不應被誤歸零，實際: " + JSON.stringify(st2));
        assert(!st5 || (st5.rounds || 0) === 0, "index=5 的 rounds 應已歸零，實際: " + JSON.stringify(st5));
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q8",
    name: "刪除正在重寫/生成中的教材：晚到的 AI 回應不得讓已刪書復活或拋錯",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      let releaseAi = null;
      let aiStarted = false;
      await ctx.route("https://generativelanguage.googleapis.com/**", async (route) => {
        aiStarted = true;
        await new Promise((r) => { releaseAi = r; });
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify([
                    { text: "晚到的 AI 生成貼文內容，不應該復活 q8_b", tag: "重點", quizzes: [] },
                  ]),
                }],
              },
            }],
          }),
        });
      });
      try {
        const bA = makeBook("q8_a", "保留書A", [0]);
        const bB = makeBook("q8_b", "生成中被刪B", [0]);
        await seedDevice(page, url, {
          books: [bA, bB],
          chapters: makeChapters([bA, bB]),
          localStorage: {
            xstudy_api_key: "AIzaSyFakeKeyForTest000000000000",
            gemini_api_key: "AIzaSyFakeKeyForTest000000000000",
          },
          profile: {
            currentBookId: "q8_b",
            selectedChapterIdx: 0,
            apiKey: "AIzaSyFakeKeyForTest000000000000",
          },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q8_b_0_0"]');

        // 先試從 UI 找到 API Key 欄位補填（若未自動吃到 seed）
        await openSettings(page);
        await page.evaluate(() => {
          const inp = document.querySelector('#settings-modal input[type="password"], #settings-modal input[id*="key" i], #settings-modal input[placeholder*="AIza"]');
          if (inp && !inp.value) {
            inp.value = "AIzaSyFakeKeyForTest000000000000";
            inp.dispatchEvent(new Event("input", { bubbles: true }));
            inp.dispatchEvent(new Event("change", { bubbles: true }));
          }
        });
        await closeModalIfOpen(page, "settings-modal");

        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').click();
        await page.locator('[data-action="open-ch-menu"][data-ch="0"]').first().click();
        await page.locator('button[data-action="menu-gen-ch"][data-ch="0"]').click();
        // 若跳確認彈窗就點確認
        await page.waitForTimeout(250);
        const dlgBtn = page.locator("#custom-dialog:not(.hidden) button.btn-primary, #custom-dialog:not(.hidden) button.btn-danger");
        if ((await dlgBtn.count()) > 0) await dlgBtn.last().click();

        await pollUntil(() => aiStarted, 5000, "等待 Gemini 請求發出（若逾時表示未吃到測試 API Key）");
        await deleteBookViaUI(page, "q8_b");
        releaseAi();
        await page.waitForTimeout(1000);

        const snap = await readIdb(page);
        assert.deepStrictEqual(snap.books.map((b) => b.id), ["q8_a"], "晚到的 AI 回應不得讓 q8_b 復活進 books_v3");
        assert(!snap.chapters["q8_b__0"], "晚到的 AI 回應不得把 q8_b__0 寫回 IndexedDB chapters");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        if (releaseAi) releaseAi();
        await ctx.close();
      }
    },
  },
  {
    id: "Q9",
    name: "快速切書競態（舊 IDB 讀取晚回不得蓋畫面）+ 切章切書不卡隱藏 Header",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      await page.addInitScript(() => {
        const origGet = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function (key) {
          const req = origGet.apply(this, arguments);
          if (key === "q9_b__0" && window.__delayB) {
            const delayMs = 450;
            let handler = null;
            const origDesc = Object.getOwnPropertyDescriptor(IDBRequest.prototype, "onsuccess");
            req.addEventListener("success", function (ev) {
              if (!handler) return;
              ev.stopImmediatePropagation();
              setTimeout(() => handler.call(req, ev), delayMs);
            });
            Object.defineProperty(req, "onsuccess", {
              configurable: true,
              get: () => handler,
              set: (fn) => { handler = fn; if (!fn && origDesc && origDesc.set) origDesc.set.call(req, fn); },
            });
          }
          return req;
        };
      });
      try {
        const bA = makeBook("q9_a", "快書A", [0], { postsPerCh: 10 });
        const bB = makeBook("q9_b", "慢書B", [0], { postsPerCh: 10 });
        await seedDevice(page, url, {
          books: [bA, bB],
          chapters: makeChapters([bA, bB], { postsPerCh: 10 }),
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q9_a_0_0"]');

        // (a) 往下捲收合 Header 後切書，不可卡在隱藏狀態
        for (let y = 200; y <= 1400; y += 200) {
          await page.evaluate((pos) => window.scrollTo(0, pos), y);
          await page.waitForTimeout(80);
        }
        await page.evaluate(async () => {
          for (let i = 0; i < 8 && document.body.classList.contains("header-hidden"); i++) {
            window.scrollBy(0, -160);
            window.dispatchEvent(new Event("scroll"));
            await new Promise((r) => setTimeout(r, 120));
          }
        });
        await openLibrary(page);
        await page.locator('#library-list [data-book-id="q9_b"]').first().click().catch(() => {});
        // Fallback：點擊書卡本身（避開 open-book-menu）
        if ((await page.locator("#library-modal:not(.hidden)").count()) > 0) {
          await page.evaluate(() => {
            const menuBtn = document.querySelector('#library-list [data-action="open-book-menu"][data-book-id="q9_b"]');
            const row = menuBtn && menuBtn.closest("[data-action], .lib-item, .book-card");
            if (row && row !== menuBtn) row.click();
          });
        }
        await page.waitForTimeout(300);
        const hdrHidden = await page.evaluate(() => {
          const hdr = document.querySelector("header, .app-header, #top-header");
          return document.body.classList.contains("header-hidden") || !!(hdr && hdr.classList.contains("is-hidden"));
        });
        assert.strictEqual(hdrHidden, false, "切換書本後 Header 不應卡在隱藏狀態");

        // (b) 開啟 q9_b__0 延遲，連切 B -> A
        await page.evaluate(() => { window.__delayB = true; });
        await page.evaluate(async () => {
          for (let i = 0; i < 8 && document.body.classList.contains("header-hidden"); i++) {
            window.scrollBy(0, -160);
            window.dispatchEvent(new Event("scroll"));
            await new Promise((r) => setTimeout(r, 120));
          }
        });
        await openLibrary(page);
        await page.evaluate(() => {
          const clickBook = (id) => {
            const mb = document.querySelector(`#library-list [data-action="open-book-menu"][data-book-id="${id}"]`);
            const card = mb && (mb.closest('[data-action="select-book"]') || mb.closest(".lib-card, .book-card, .lib-item") || mb.parentElement.parentElement);
            if (card) card.click();
          };
          clickBook("q9_b");
          setTimeout(() => clickBook("q9_a"), 60);
        });
        await page.waitForTimeout(800);
        const shownIds = await page.evaluate(() => [...document.querySelectorAll("article.tweet-card[data-post-id]")].map((e) => e.dataset.postId));
        assert(shownIds.length > 0 && shownIds.every((id) => id.startsWith("p_q9_a_")), "慢回來的 q9_b 不得蓋掉當前選擇的 q9_a，實際貼文: " + shownIds.slice(0, 3).join(","));
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q10",
    name: "刪書後的統計與書籤：不可出現幽靈崩潰卡片或 NaN / Infinity",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const bA = makeBook("q10_a", "留存書A", [0]);
        const bB = makeBook("q10_b", "待刪書B", [0]);
        await seedDevice(page, url, {
          books: [bA, bB],
          chapters: makeChapters([bA, bB], { withQuiz: true }),
          profile: {
            bookmarks: { p_q10_b_0_0: true },
            likes: { p_q10_b_0_0: true },
            quizResults: { qz_p_q10_b_0_0: { selected: 1, correct: false, ts: Date.now() } },
            chapterStats: { q10_b__0: { rounds: 2, answered: 3, correct: 1 } },
            totalAnswered: 3,
            totalCorrect: 1,
          },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q10_a_0_0"]');

        await deleteBookViaUI(page, "q10_b");
        await closeModalIfOpen(page, "library-modal");

        // 切換書籤分頁
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="bookmarks"]').click();
        await page.waitForTimeout(300);
        const ghost = await page.locator('article.tweet-card[data-post-id="p_q10_b_0_0"]').count();
        assert.strictEqual(ghost, 0, "刪書後書籤分頁不得殘留已刪書的幽靈卡片");
        const bmText = await page.locator("body").innerText();
        assert(!/\bNaN\b|\bInfinity\b|\bundefined\b/.test(bmText), "書籤頁出現 NaN/Infinity/undefined");

        // 打開個人資料統計頁
        await page.locator('.header-avatar-btn[data-action="open-drawer"]').click();
        await page.locator('.drawer-item[data-action="open-profile"]').click();
        await page.waitForSelector("#profile-modal:not(.hidden)", { state: "visible", timeout: 3000 });
        const profText = await page.locator("#profile-modal").innerText();
        assert(!/\bNaN\b|\bInfinity\b|\bundefined\b/.test(profText), "個人統計頁出現 NaN/Infinity/undefined: " + profText.slice(0, 120));
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q11",
    name: "異常狀態誠實顯示：離線編輯、Token 401、雲端高版本鎖 v159 不得亮已同步綠燈",
    async run(browser, url) {
      // (a) 離線編輯
      {
        const fakeDrive = createFakeGoogleDrive();
        const { ctx, page } = await createPageCtx(browser);
        await ctx.route("https://www.googleapis.com/**", async (route) => {
          const req = route.request();
          const resp = await fakeDrive.fetch(req.url(), { method: req.method(), headers: req.headers(), body: req.postData() || "" });
          if (resp.status === 204) return route.fulfill({ status: 204 });
          return route.fulfill({ status: resp.status, contentType: "application/json; charset=utf-8", body: await resp.text() });
        });
        try {
          const bA = makeBook("q11_a", "離線書", [0]);
          await seedDevice(page, url, {
            books: [bA],
            chapters: makeChapters([bA]),
            localStorage: { xstudy_gdrive_token: { accessToken: "t", expiresAt: Date.now() + 3600000 } },
            driveConfig: { connected: true, autoSync: true, folderName: "X-Study_推學教材庫" },
          });
          await page.goto(url + "/", { waitUntil: "domcontentloaded" });
          await page.waitForSelector('article.tweet-card[data-post-id="p_q11_a_0_0"]');
          await ctx.setOffline(true);
          await openLibrary(page);
          await page.locator('#library-list [data-action="open-book-menu"][data-book-id="q11_a"]').click();
          await page.locator('button[data-action="menu-rename-book"][data-book-id="q11_a"]').click();
          await page.locator("#dlg-book-title").fill("離線改名");
          await page.locator('button[data-action="confirm-rename-book"][data-book-id="q11_a"]').click();
          await page.waitForTimeout(2200);
          await openSettings(page, "cloud");
          const badge = (await page.locator("#cloud-status-badge").innerText()).trim();
          assert(!/已同步|同步完成/.test(badge), "(a) 離線編輯後不得顯示已同步，實際: " + badge);
        } finally {
          await ctx.close();
        }
      }
      // (b) Token 401
      {
        const { ctx, page } = await createPageCtx(browser);
        await ctx.route("https://www.googleapis.com/**", (route) =>
          route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: { code: 401, message: "Invalid Credentials" } }) })
        );
        try {
          const bA = makeBook("q11_b", "401書", [0]);
          await seedDevice(page, url, {
            books: [bA],
            chapters: makeChapters([bA]),
            localStorage: { xstudy_gdrive_token: { accessToken: "expired", expiresAt: Date.now() + 3600000 } },
            driveConfig: { connected: true, autoSync: true, folderName: "X-Study_推學教材庫" },
          });
          await page.goto(url + "/", { waitUntil: "domcontentloaded" });
          await openSettings(page, "cloud");
          await page.locator('#stab-cloud button[data-action="drive-push"]').click();
          await page.waitForTimeout(1000);
          const badge = (await page.locator("#cloud-status-badge").innerText()).trim();
          const diag = (await page.locator("#drive-diag-box").innerText()).trim();
          assert(!/已同步|全量上載完成/.test(badge + " " + diag), "(b) 401 後不得顯示已同步: badge=" + badge + " diag=" + diag);
        } finally {
          await ctx.close();
        }
      }
      // (c) 高版本鎖 v159
      {
        const fakeDrive = createFakeGoogleDrive();
        const { ctx, page } = await createPageCtx(browser);
        let blockedWrites = 0;
        await ctx.route("https://www.googleapis.com/**", async (route) => {
          const req = route.request();
          const u = req.url();
          if (u.includes("upload/drive/v3/files")) blockedWrites++;
          const resp = await fakeDrive.fetch(u, { method: req.method(), headers: req.headers(), body: req.postData() || "" });
          if (resp.status === 204) return route.fulfill({ status: 204 });
          let text = await resp.text();
          if (u.includes("alt=media") && text.includes('"syncRev"')) {
            const j = JSON.parse(text);
            j.lastWriterAppVerNum = 159;
            j.syncRev = 5;
            text = JSON.stringify(j);
          }
          return route.fulfill({ status: resp.status, contentType: "application/json; charset=utf-8", body: text });
        });
        try {
          const bA = makeBook("q11_c", "版本鎖書", [0]);
          await seedDevice(page, url, {
            books: [bA],
            chapters: makeChapters([bA]),
            localStorage: { xstudy_gdrive_token: { accessToken: "t", expiresAt: Date.now() + 3600000 } },
            driveConfig: { connected: true, autoSync: false, folderName: "X-Study_推學教材庫" },
          });
          await page.goto(url + "/", { waitUntil: "domcontentloaded" });
          await openSettings(page, "cloud");
          // 先正常建立一次雲端檔案
          await page.locator('#stab-cloud button[data-action="drive-push"]').click();
          await page.waitForTimeout(1000);
          blockedWrites = 0;
          // 再次上載會讀到被改寫為 v159 的雲端 index.json -> 應阻擋
          await page.locator('#stab-cloud button[data-action="drive-push"]').click();
          await page.waitForTimeout(800);
          assert.strictEqual(blockedWrites, 0, "(c) 遇雲端 v159 版本鎖仍發出寫入請求!");
          const badge = (await page.locator("#cloud-status-badge").innerText()).trim();
          const diag = (await page.locator("#drive-diag-box").innerText()).trim();
          assert(!/全量上載完成/.test(diag) && !/已同步/.test(badge), "(c) 被 v159 鎖擋下後不應仍顯示已同步/完成: badge=" + badge + " diag=" + diag);
        } finally {
          await ctx.close();
        }
      }
    },
  },
  {
    id: "Q12",
    name: "資料夾刪除不誤刪書 + 匯入損毀/空物件/殘缺 JSON 不得洗空現有書庫",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const bA = makeBook("q12_a", "資料夾內書A", [0]);
        const bB = makeBook("q12_b", "外部書B", [0]);
        await seedDevice(page, url, { books: [bA, bB], chapters: makeChapters([bA, bB]) });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="p_q12_a_0_0"]');

        // (a) 建資料夾 -> 移入 q12_a -> 刪資料夾 -> q12_a 必須還在且 folderId 歸空
        await openLibrary(page);
        await page.locator('#lib-folder-bar button[data-action="open-new-folder"]').click();
        await page.locator("#new-folder-name").fill("解剖學");
        await page.locator('button[data-action="confirm-new-folder"]').click();
        await page.waitForTimeout(250);

        await page.locator('#library-list [data-action="open-book-menu"][data-book-id="q12_a"]').click();
        await page.locator('button[data-action="menu-move-book"][data-book-id="q12_a"]').click();
        await page.locator('button[data-action="confirm-move-book"][data-book-id="q12_a"]', { hasText: "解剖學" }).click();
        await page.waitForTimeout(250);

        await page.locator('#lib-folder-bar .folder-pill[data-action="lib-filter-folder"]', { hasText: "解剖學" }).click();
        await page.waitForSelector('button[data-action="open-delete-folder"]', { state: "visible", timeout: 3000 });
        await page.locator('button[data-action="open-delete-folder"]').click();
        await page.locator('button[data-action="confirm-delete-folder"]').click();
        await page.waitForTimeout(300);

        let snap = await readIdb(page);
        assert.deepStrictEqual(snap.books.map((b) => b.id).sort(), ["q12_a", "q12_b"], "刪除資料夾不可誤刪裡面的書");
        assert.strictEqual(snap.books.find((b) => b.id === "q12_a").folderId || "", "", "刪除資料夾後書的 folderId 應歸空");

        // (b) 連續匯入 3 種異常 JSON
        const badFiles = [
          { name: "corrupt.json", content: "{bad json" },
          { name: "empty.json", content: "{}" },
          { name: "partial.json", content: '{"books":"not-an-array","version":1}' },
        ];
        for (const f of badFiles) {
          await page.locator("#lib-import-input").setInputFiles({
            name: f.name,
            mimeType: "application/json",
            buffer: Buffer.from(f.content, "utf8"),
          });
          await page.waitForTimeout(600);
          snap = await readIdb(page);
          assert.deepStrictEqual(
            (snap.books || []).map((b) => b.id).sort(),
            ["q12_a", "q12_b"],
            `匯入異常檔 ${f.name} 後不得洗空或損毀現有書庫`
          );
        }
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
];

async function main() {
  const args = process.argv.slice(2);
  const appHash = getAppHash();
  const cp = loadCheckpoint(appHash);

  if (args.includes("--list")) {
    for (const c of CASES) {
      const mark = cp.passed[c.id] ? "PASS" : cp.failed[c.id] ? "FAIL" : "TODO";
      console.log(`${mark.padEnd(4)} ${c.id} ${c.name}`);
    }
    return;
  }

  let targets = CASES;
  const onlyArg = args.find((a) => a.startsWith("--only="));
  if (onlyArg) {
    const ids = new Set(onlyArg.slice(7).split(",").map((s) => s.trim().toUpperCase()));
    targets = CASES.filter((c) => ids.has(c.id));
  } else if (args.includes("--retry-failed")) {
    targets = CASES.filter((c) => !!cp.failed[c.id]);
  } else if (!args.includes("--all")) {
    targets = CASES.filter((c) => !cp.passed[c.id]);
  }

  console.log(`[介面邊界測試] 本次執行 ${targets.length}/${CASES.length} 條：${targets.map((c) => c.id).join(", ") || "無"}`);
  if (targets.length === 0) return;

  const { srv, url } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  let passCount = 0;
  try {
    for (const c of targets) {
      const t0 = Date.now();
      try {
        await c.run(browser, url);
        const ms = Date.now() - t0;
        cp.passed[c.id] = { name: c.name, at: new Date().toISOString(), ms, appHash };
        delete cp.failed[c.id];
        saveCheckpoint(cp);
        passCount++;
        console.log(`  PASS ${c.id} (${ms}ms) ${c.name}`);
      } catch (err) {
        const msg = (err && err.message) || String(err);
        cp.failed[c.id] = { name: c.name, error: msg, at: new Date().toISOString(), appHash };
        delete cp.passed[c.id];
        saveCheckpoint(cp);
        console.log(`  FAIL ${c.id} ${c.name}\n       -> ${msg.split("\n")[0]}`);
      }
    }
  } finally {
    await browser.close();
    srv.close();
  }
  console.log(`\n[介面邊界測試總結] 本次 通過 ${passCount}/${targets.length}｜累計已通過 ${Object.keys(cp.passed).length}/${CASES.length}`);
  if (Object.keys(cp.failed).length > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
