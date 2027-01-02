"use strict";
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
  assertPageHealthy,
} = require("./pw_helpers");

const CHECKPOINT_FILE = path.join(__dirname, ".ui_quirks_passed.json");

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

async function openLibrary(page, tab) {
  await closeModalIfOpen(page, "settings-modal");
  if ((await page.locator("#library-modal:not(.hidden)").count()) === 0) {
    await page.locator('.nav-item[data-action="open-library"]').click();
    await page.waitForSelector("#library-modal:not(.hidden)", { state: "visible", timeout: 5000 });
  }
  if (tab) {
    const pill = page.locator(`#lib-folder-bar [data-fid="${tab}"]`);
    if (await pill.count()) {
      await pill.click();
      await page.waitForTimeout(80);
    }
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
            if (!el.checked) el.click(); // allow-dom-click: Q1 批次切換三顆隱藏樣式 checkbox 設定開關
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
        await openLibrary(page, "all");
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
        await openLibrary(page, "all");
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
          if (lk) { lk.click(); lk.click(); lk.click(); } // allow-dom-click: Q4 模擬同一 tick 同步 3 連點愛心競態
          bm.click(); bm.click(); bm.click(); // allow-dom-click: Q4 模擬同一 tick 同步 3 連點書籤競態
          return !!lk;
        });
        await page.waitForTimeout(500);
        const snap1 = await readIdb(page);
        if (hasLikeBtn) assert.strictEqual(!!(snap1.profile.likes && snap1.profile.likes["p_q4_a_0_0"]), true, "愛心連點 3 次後應為開啟狀態");
        assert.strictEqual(!!(snap1.profile.bookmarks && snap1.profile.bookmarks["p_q4_a_0_0"]), true, "書籤連點 3 次後應為開啟狀態");

        // (b) 刪書確認鈕同步連點 3 次
        await openLibrary(page, "all");
        await page.locator('#library-list [data-action="open-book-menu"][data-book-id="q4_b"]').click();
        await page.locator('button[data-action="menu-delete-book"][data-book-id="q4_b"]').click();
        await page.waitForSelector('button[data-action="confirm-delete-book"][data-book-id="q4_b"]');
        await page.evaluate(() => {
          const b = document.querySelector('button[data-action="confirm-delete-book"][data-book-id="q4_b"]');
          b.click(); b.click(); b.click(); // allow-dom-click: Q4 模擬同一 tick 同步 3 連點確認刪書競態
        });
        await page.waitForTimeout(500);
        const snap2 = await readIdb(page);
        assert.deepStrictEqual(snap2.books.map((x) => x.id), ["q4_a"], "連點刪書後應只剩 q4_a");

        // (c) 上載鈕同步連點 3 次 -> 只能寫入 index.json 1 次
        await openSettings(page, "cloud");
        await page.waitForSelector('#stab-cloud button[data-action="drive-push"]');
        await page.evaluate(() => {
          const b = document.querySelector('#stab-cloud button[data-action="drive-push"]');
          b.click(); b.click(); b.click(); // allow-dom-click: Q4 模擬同一 tick 同步 3 連點雲端上載防重入競態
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
        await page.waitForSelector("#ch-popover-menu", { state: "visible", timeout: 6000 });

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
        await page.waitForSelector("#ch-popover-menu", { state: "visible", timeout: 6000 });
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
        await openLibrary(page, "all");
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
        await page.locator('button[data-action="menu-regen-density"][data-ch="0"]').click();
        // 若跳確認彈窗就點確認
        await page.waitForTimeout(250);
        const dlgBtn = page.locator('#custom-dialog:not(.hidden) button[data-action="confirm-regen-density"], #custom-dialog:not(.hidden) button.btn-primary, #custom-dialog:not(.hidden) button.btn-danger');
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
            if (row && row !== menuBtn) row.click(); // allow-dom-click: Q9 書卡備援點擊退路（避開 open-book-menu）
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
            if (card) card.click(); // allow-dom-click: Q9 60ms 極短間隔連切 B->A 書本競態測試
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
    name: "異常狀態誠實顯示：離線編輯、Token 401、雲端高版本鎖 v165 不得亮已同步綠燈",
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
          await openLibrary(page, "all");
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
      // (c) 高版本鎖 v165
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
            j.lastWriterAppVerNum = 165;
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
          // 再次上載會讀到被改寫為 v165 的雲端 index.json -> 應阻擋
          await page.locator('#stab-cloud button[data-action="drive-push"]').click();
          await page.waitForTimeout(800);
          assert.strictEqual(blockedWrites, 0, "(c) 遇雲端 v165 版本鎖仍發出寫入請求!");
          const badge = (await page.locator("#cloud-status-badge").innerText()).trim();
          const diag = (await page.locator("#drive-diag-box").innerText()).trim();
          assert(!/全量上載完成/.test(diag) && !/已同步/.test(badge), "(c) 被 v165 鎖擋下後不應仍顯示已同步/完成: badge=" + badge + " diag=" + diag);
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

        const allTab12 = page.locator('#lib-folder-bar .folder-pill[data-fid="all"]');
        if ((await page.locator('#library-list [data-action="open-book-menu"][data-book-id="q12_a"]').count()) === 0 && (await allTab12.count()) > 0) {
          await allTab12.click();
        }
        await page.locator('#library-list [data-action="open-book-menu"][data-book-id="q12_a"]').click();
        await page.locator('button[data-action="menu-move-book"][data-book-id="q12_a"]').click();
        await page.locator('button[data-action="confirm-move-book"][data-book-id="q12_a"]', { hasText: "解剖學" }).click();
        await page.waitForTimeout(250);

        const anatPill = page.locator('#lib-folder-bar .folder-pill[data-action="lib-filter-folder"]', { hasText: "解剖學" });
        const ab = await anatPill.boundingBox();
        await page.mouse.move(ab.x + ab.width / 2, ab.y + ab.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(580);
        await page.mouse.up();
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
  {
    id: "Q13",
    name: "預設靜音下覆蓋率體檢防連點、入佇列且略過清單高度寬敞無細縫裁切",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        let geminiCalls = 0;
        let releaseGate;
        const gatePromise = new Promise((res) => { releaseGate = res; });
        await page.route("**/generativelanguage.googleapis.com/**", async (route) => {
          geminiCalls++;
          await gatePromise;
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              candidates: [{
                content: {
                  parts: [{
                    text: JSON.stringify({
                      coveragePercent: 78,
                      summary: "已涵蓋主軸，但有 2 項數值細節未寫到。",
                      missingDetails: [
                        { page: "P.1", topic: "Km 意義", detail: "Km 越小代表親和力越高。" },
                        { page: "P.2", topic: "Vmax 上限", detail: "飽和時受限於總酵素濃度。" },
                      ],
                    }),
                  }],
                },
              }],
            }),
          });
        });

        const omitted12 = Array.from({ length: 12 }, (_, i) => `略過項目第 ${i + 1} 條：次要推導與補充說明`);
        const b = makeBook("q13_b", "覆蓋體檢E2E書", [0]);
        const chs = makeChapters([b]);
        chs["q13_b__0"].rawText = "=== [PAGE 1] ===\n酵素動力學內容足夠長度測試。";
        chs["q13_b__0"].omittedNotes = omitted12;
        b.chapters[0].omittedCount = 12;

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "1", xstudy_gemini_api_key: "AIzaFakeQ13Key" },
          profile: { currentBookId: "q13_b", selectedChapterIdx: 0, activeTab: "chapters" },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.tab-btn[data-action="switch-tab"][data-tab="chapters"]', { timeout: 5000 });
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();
        await page.waitForSelector('button[data-action="audit-ch-coverage"][data-book-id="q13_b"][data-ch="0"]', { timeout: 5000 });

        const auditBtn = page.locator('button[data-action="audit-ch-coverage"][data-book-id="q13_b"][data-ch="0"]');
        await auditBtn.click();
        // 快速連點第 2 次（若未禁用則強制觸發，驗證雙鎖）
        await page.waitForTimeout(80);
        const isDisabled = await auditBtn.isDisabled();
        assert.strictEqual(isDisabled, true, "點擊覆蓋率體檢後按鈕應立即 disabled");

        const toastTxt = (await page.locator("#toast-wrap").textContent()) || "";
        assert(toastTxt.trim().length > 0, "預設靜音下仍須顯示可見 Toast");

        const qBarTxt = (await page.locator("#queue-bar").textContent()) || "";
        assert(qBarTxt.includes("覆蓋率體檢中"), "#queue-bar 須顯示「覆蓋率體檢中」，實際=" + qBarTxt);

        await page.waitForTimeout(100);
        releaseGate();

        // 新行為：背景體檢完成不再強制彈出 #custom-dialog 擋住閱讀，改跳非阻塞可點擊 Toast
        await page.waitForFunction(() => {
          const w = document.getElementById("toast-wrap");
          return !!(w && w.textContent && w.textContent.includes("覆蓋率體檢完成"));
        }, null, { timeout: 5000 });
        assert.strictEqual(await page.locator("#custom-dialog:not(.hidden)").count(), 0, "體檢完成不得強制彈出 #custom-dialog");
        assert.strictEqual(geminiCalls, 1, "僅應送出 1 次 Gemini 請求，實際=" + geminiCalls);

        // 點擊 Toast（或「檢視覆蓋率明細」）開啟彈窗驗證略過清單高度
        await page.locator('button[data-action="view-ch-coverage"][data-book-id="q13_b"][data-ch="0"]').click();
        await page.waitForSelector('#custom-dialog:not(.hidden)', { state: "visible", timeout: 5000 });

        const omittedBoxHeight = await page.evaluate(() => {
          const dlg = document.getElementById("custom-dialog");
          if (!dlg) return 0;
          const items = Array.from(dlg.querySelectorAll("div")).filter((d) =>
            d.textContent && d.textContent.includes("略過項目第 1 條") && d.textContent.includes("略過項目第 12 條")
          );
          if (!items.length) return 0;
          // 取最內層包住所有 12 筆略過項目的容器
          const inner = items[items.length - 1];
          return Math.round(inner.getBoundingClientRect().height);
        });
        assert(omittedBoxHeight >= 220, "略過清單實際渲染高度應 >= 220px（不可被 20vh 壓扁），實際=" + omittedBoxHeight + "px");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q14",
    name: "state.customApiKey 為空僅 localStorage 有 Key 時，重新切分仍走 AI 並保留原文",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        let geminiCalls = 0;
        let releaseGate;
        const gatePromise = new Promise((res) => { releaseGate = res; });
        await page.route("**/generativelanguage.googleapis.com/**", async (route) => {
          geminiCalls++;
          await gatePromise;
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              candidates: [{
                content: {
                  parts: [{
                    text: JSON.stringify({
                      chapters: [
                        { title: "第一部分 基礎概念", startPage: 1, endPage: 1 },
                        { title: "第二部分 進階機制", startPage: 2, endPage: 2 },
                      ],
                    }),
                  }],
                },
              }],
            }),
          });
        });

        const b = makeBook("q14_b", "重切分E2E書", [0]);
        const chs = makeChapters([b]);
        chs["q14_b__0"].rawText = "=== [PAGE 1] ===\n這是第一頁足夠長度的基礎概念原文內容，包含重要定義、基本假設、核心觀念與詳細公式推導說明，確保總字數超過八十字以正常觸發 AI 語意切章。\n\n=== [PAGE 2] ===\n這是第二頁足夠長度的進階機制原文內容，包含反應步驟、調控機制、例外條件與臨床應用分析，確保兩頁內容都完整且具有足夠長度供測試驗證。";
        b.chapters[0].startPage = 1;
        b.chapters[0].endPage = 2;

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_gemini_api_key: "AIzaFakeQ14Key", xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q14_b", selectedChapterIdx: 0, activeTab: "chapters", customApiKey: "" },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.tab-btn[data-action="switch-tab"][data-tab="chapters"]', { timeout: 5000 });
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();
        await page.waitForSelector('button[data-action="open-chapter-resplit"]', { timeout: 5000 });

        await page.locator('button[data-action="open-chapter-resplit"]').click();
        await page.waitForSelector('#chapter-adjust-modal:not(.hidden)', { state: "visible", timeout: 5000 });
        await page.locator("#ch-resplit-target-input").fill("2");
        await page.locator('button[data-action="confirm-chapter-resplit"]').click();

        await page.waitForTimeout(150);
        const qBarTxt = (await page.locator("#queue-bar").textContent()) || "";
        assert(qBarTxt.includes("重切分中"), "#queue-bar 須顯示重切分狀態，實際=" + qBarTxt);

        releaseGate();
        await pollUntil(async () => {
          const snap = await readIdb(page);
          const bk = (snap.books || []).find((x) => x.id === "q14_b");
          return bk && Array.isArray(bk.chapters) && bk.chapters.length === 2;
        }, 6000, "等待重切分完成");

        assert.strictEqual(geminiCalls, 1, "僅 localStorage 有 Key 時仍須正常呼叫 AI 重切分");
        const snap = await readIdb(page);
        const bk = snap.books.find((x) => x.id === "q14_b");
        assert.strictEqual(bk.chapters[0].title, "第一部分 基礎概念");
        assert.strictEqual(bk.chapters[1].title, "第二部分 進階機制");
        const c0 = snap.chapters["q14_b__0"];
        const c1 = snap.chapters["q14_b__1"];
        assert(c0 && c0.rawText.includes("第一頁足夠長度"), "重切分後第 0 章原文須完整保留");
        assert(c1 && c1.rawText.includes("第二頁足夠長度"), "重切分後第 1 章原文須完整保留");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q15",
    name: "覆蓋率彈窗一鍵補生成貼文：略過核取預設未勾、鎖鈕入佇列、靜音顯示 Toast 且純附加保留原貼文",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        let geminiCalls = 0;
        let releaseGate;
        const gatePromise = new Promise((res) => { releaseGate = res; });
        await page.route("**/generativelanguage.googleapis.com/**", async (route) => {
          geminiCalls++;
          await gatePromise;
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              candidates: [{
                content: {
                  parts: [{
                    text: JSON.stringify({
                      posts: [
                        { author: "補課學長", avatar: "🧬", text: "補生成貼文 A：補充競爭型抑制劑會增加表觀 Km。", sourcePage: 1, quizzes: [{ q: "Km 如何變化？", opts: ["上升", "下降", "不變", "歸零"], ans: 0, exp: "Km 上升" }] },
                        { author: "補課學姐", avatar: "🔬", text: "補生成貼文 B：非競爭型抑制劑會降低 Vmax。", sourcePage: 1, quizzes: [{ q: "Vmax 如何變化？", opts: ["上升", "下降", "不變", "歸零"], ans: 1, exp: "Vmax 下降" }] },
                      ],
                    }),
                  }],
                },
              }],
            }),
          });
        });

        const b = makeBook("q15_b", "補生成E2E書", [0]);
        const chs = makeChapters([b]);
        chs["q15_b__0"].rawText = "=== [PAGE 1] ===\n酵素抑制劑完整原文說明。";
        chs["q15_b__0"].omittedNotes = ["次要實驗步驟"];
        chs["q15_b__0"].coverageAudit = {
          percent: 72,
          summary: "有 1 項遺漏",
          missingDetails: [{ page: "P.1", topic: "抑制劑類型", detail: "競爭型與非競爭型差異" }],
          checkedAt: Date.now(),
        };
        b.chapters[0].coveragePercent = 72;
        b.chapters[0].omittedCount = 1;

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "1", xstudy_gemini_api_key: "AIzaFakeQ15Key" },
          profile: { currentBookId: "q15_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.tab-btn[data-action="switch-tab"][data-tab="chapters"]', { timeout: 5000 });
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();
        await page.waitForSelector('button[data-action="view-ch-coverage"][data-book-id="q15_b"][data-ch="0"]', { timeout: 5000 });
        await page.locator('button[data-action="view-ch-coverage"][data-book-id="q15_b"][data-ch="0"]').click();

        await page.waitForSelector('#custom-dialog:not(.hidden)', { state: "visible", timeout: 5000 });
        const cbChecked = await page.locator("#cov-include-omitted").isChecked();
        assert.strictEqual(cbChecked, false, "#cov-include-omitted 預設必須未勾選");

        const supBtn = page.locator('button[data-action="gen-cov-supplement"]');
        await supBtn.click();
        await page.waitForTimeout(80);
        assert.strictEqual(await supBtn.isDisabled(), true, "點擊補生成後按鈕應立即 disabled");
        const qBarTxt = (await page.locator("#queue-bar").textContent()) || "";
        assert(qBarTxt.includes("遺漏補生成中"), "#queue-bar 須顯示「遺漏補生成中」，實際=" + qBarTxt);
        const toastTxt = (await page.locator("#toast-wrap").textContent()) || "";
        assert(toastTxt.trim().length > 0, "預設靜音下須顯示可見 Toast");

        releaseGate();
        await pollUntil(async () => {
          const snap = await readIdb(page);
          const ch0 = snap.chapters && snap.chapters["q15_b__0"];
          return ch0 && Array.isArray(ch0.posts) && ch0.posts.length === 3;
        }, 6000, "等待補生成貼文寫入完成");

        assert.strictEqual(geminiCalls, 1, "僅應呼叫 1 次 Gemini");
        const snap = await readIdb(page);
        const ch0 = snap.chapters["q15_b__0"];
        assert.strictEqual(ch0.posts[0].id, "p_q15_b_0_0", "原有貼文必須完整保留於 index 0");
        assert.strictEqual(ch0.posts[1].isCoverageSupplement, true, "新附加貼文須標記 isCoverageSupplement");
        assert.strictEqual(ch0.posts[2].isCoverageSupplement, true, "新附加貼文須標記 isCoverageSupplement");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q16",
    name: "重新切分彈窗 AI 推薦章數：鎖鈕、顯示理由、套用 4 章且重開命中快取不重打 API",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        let geminiCalls = 0;
        let releaseGate;
        const gatePromise = new Promise((res) => { releaseGate = res; });
        await page.route("**/generativelanguage.googleapis.com/**", async (route) => {
          geminiCalls++;
          await gatePromise;
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              candidates: [{
                content: {
                  parts: [{
                    text: JSON.stringify({
                      recommendedChapters: 4,
                      alternativeChapters: 3,
                      reason: "依你過去每章約 5 頁的習慣與本書結構，建議切為 4 章最易讀。",
                      confidence: "medium",
                    }),
                  }],
                },
              }],
            }),
          });
        });

        const b = makeBook("q16_b", "AI推薦切章書", [0]);
        b.chapters[0].startPage = 1;
        b.chapters[0].endPage = 20;
        const chs = makeChapters([b]);
        chs["q16_b__0"].rawText = "=== [PAGE 1] ===\n測試教材原文第一段，包含足夠長度內容。";

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_gemini_api_key: "AIzaFakeQ16Key", xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q16_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.tab-btn[data-action="switch-tab"][data-tab="chapters"]', { timeout: 5000 });
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();
        await page.waitForSelector('button[data-action="open-chapter-resplit"]', { timeout: 5000 });
        await page.locator('button[data-action="open-chapter-resplit"]').click();
        await page.waitForSelector('#chapter-adjust-modal:not(.hidden)', { state: "visible", timeout: 5000 });

        const recBtn = page.locator('button[data-action="recommend-resplit-count"]');
        await recBtn.click();
        await page.waitForTimeout(80);
        assert.strictEqual(await recBtn.isDisabled(), true, "點擊 AI 推薦章數後按鈕應立即 disabled");

        releaseGate();
        await page.waitForSelector("#ch-resplit-rec-card", { state: "visible", timeout: 5000 });
        const cardTxt = (await page.locator("#ch-resplit-rec-card").textContent()) || "";
        assert(cardTxt.includes("建議切為 4 章"), "推薦卡片須顯示 AI 理由，實際=" + cardTxt);
        assert.strictEqual(geminiCalls, 1, "首次推薦應呼叫 1 次 Gemini");

        await page.locator('button[data-action="apply-resplit-rec"][data-count="4"]').click();
        const inputVal = await page.locator("#ch-resplit-target-input").inputValue();
        assert.strictEqual(inputVal, "4", "點擊「套用 4 章」後輸入框須變為 4");

        // 關閉再重開彈窗，驗證直接顯示快取、未多打第 2 次 Gemini API
        await closeModalIfOpen(page, "chapter-adjust-modal");
        await page.locator('button[data-action="open-chapter-resplit"]').click();
        await page.waitForSelector("#ch-resplit-rec-card", { state: "visible", timeout: 5000 });
        assert.strictEqual(geminiCalls, 1, "重開彈窗應命中快取，不可多打第 2 次 Gemini API");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q17",
    name: "上傳頁待匯入清單 AI 推薦章數：連點防重入、靜音 Toast、套用 5 章與快取命中",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        let geminiCalls = 0;
        await page.route("**/generativelanguage.googleapis.com/**", async (route) => {
          geminiCalls++;
          await new Promise((res) => setTimeout(res, 300));
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              candidates: [{
                content: {
                  parts: [{
                    text: JSON.stringify({
                      recommendedChapters: 5,
                      alternativeChapters: 4,
                      reason: "依你習慣每章約 2 頁與本書結構，建議切為 5 章最均衡。",
                      confidence: "medium",
                    }),
                  }],
                },
              }],
            }),
          });
        });

        await seedDevice(page, url, {
          books: [],
          chapters: {},
          localStorage: { xstudy_gemini_api_key: "AIzaFakeQ17Key", xstudy_mute_toasts: "1" },
          profile: {},
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-action="open-upload"]', { timeout: 5000 });
        await page.locator('[data-action="open-upload"]').first().click();
        await page.waitForSelector("#upload-modal:not(.hidden)", { state: "visible", timeout: 5000 });

        // 建立含 10 個獨立章節頁的多頁純文字教材（每章 >8 行且含「第 N 章」標題以觸發偽分頁），經由真實檔案輸入路徑解析進入待匯入清單
        const txtPages = Array.from({ length: 10 }, (_, i) => {
          const lines = [`第${i + 1}章 核心概念說明`];
          for (let l = 1; l <= 10; l++) {
            lines.push(`這是第 ${i + 1} 章第 ${l} 行的模擬教材教學內容與推導範例，確保字數與頁數足夠提供 AI 推薦章數分析。`);
          }
          return lines.join("\n");
        }).join("\n\n");
        const sampleFile = {
          name: "q17_sample_book.txt",
          mimeType: "text/plain",
          buffer: Buffer.from(txtPages, "utf8"),
        };
        const pickUploadFile = async (fileObj) => {
          const [fc] = await Promise.all([
            page.waitForEvent("filechooser", { timeout: 5000 }),
            page.locator("#upload-dropzone").click(),
          ]);
          await fc.setFiles(fileObj);
        };
        await pickUploadFile(sampleFile);
        await page.waitForSelector('button[data-action="recommend-staged-split-count"][data-sidx="0"]', { state: "visible", timeout: 8000 });

        // 快速連點 2 次「依習慣 AI 推薦章數」
        const recBtn0 = page.locator('button[data-action="recommend-staged-split-count"][data-sidx="0"]');
        await recBtn0.click();
        await page.waitForTimeout(40);
        const disabledAfterClick = await recBtn0.isDisabled();
        assert.strictEqual(disabledAfterClick, true, "點擊 AI 推薦章數後按鈕應立即 disabled");
        // 第二次嘗試點擊（用 force 模擬連點觸發事件，仍須被防重入鎖攔截）
        await recBtn0.click({ force: true }).catch(() => {});

        // 靜音模式下仍須有可見 Toast
        const toastTxt = await page.waitForFunction(() => {
          const wrap = document.getElementById("toast-wrap");
          if (!wrap) return "";
          const els = Array.from(wrap.children);
          for (const el of els) {
            const t = (el.textContent || "").trim();
            if (t && getComputedStyle(el).display !== "none" && getComputedStyle(el).opacity !== "0") return t;
          }
          return "";
        }, null, { timeout: 3000 }).then((h) => h.jsonValue());
        assert(toastTxt.length > 0, "靜音模式下點擊推薦仍須顯示可見 Toast");

        // 等待推薦卡片出現
        await page.waitForSelector('button[data-action="apply-staged-split-rec"][data-sidx="0"][data-count="5"]', { state: "visible", timeout: 5000 });
        assert.strictEqual(geminiCalls, 1, "快速連點 2 次應僅發出 1 次 Gemini API 請求，實際=" + geminiCalls);

        const cardText = (await page.locator('[data-staged-card="0"]').textContent()) || "";
        assert(cardText.includes("建議切為 5 章"), "卡片須顯示 AI 推薦理由，實際=" + cardText.slice(0, 200));

        // 點擊「套用 5 章」
        await page.locator('button[data-action="apply-staged-split-rec"][data-sidx="0"][data-count="5"]').click();
        await page.waitForSelector('[data-staged-exact-badge="0"]', { state: "visible", timeout: 3000 });
        const badgeText = ((await page.locator('[data-staged-exact-badge="0"]').textContent()) || "").trim();
        assert.strictEqual(badgeText, "已套用 5 章", "套用後應明確顯示「已套用 5 章」標記，實際=" + badgeText);
        const inputVal = await page.locator('input[data-action="change-staged-chapter-count"][data-sidx="0"]').inputValue();
        assert.strictEqual(inputVal, "5", "套用後目標章數輸入框須變為 5，實際=" + inputVal);

        // 驗證快取命中：再匯入同一份檔案（同 contentHash、未按重新分析），觸發推薦不重打 Gemini
        await pickUploadFile(sampleFile);
        // 多筆時預設收合，先等待第 2 筆卡片標題出現並展開
        await page.waitForSelector('[data-action="toggle-staged-expand"][data-sidx="1"]', { state: "visible", timeout: 8000 });
        await page.locator('[data-action="toggle-staged-expand"][data-sidx="1"]').click();
        await page.waitForSelector('button[data-action="recommend-staged-split-count"][data-sidx="1"]', { state: "visible", timeout: 3000 });
        await page.locator('button[data-action="recommend-staged-split-count"][data-sidx="1"]').click();
        await page.waitForSelector('button[data-action="apply-staged-split-rec"][data-sidx="1"][data-count="5"]', { state: "visible", timeout: 3000 });
        assert.strictEqual(geminiCalls, 1, "再次觸發同內容推薦應命中快取，Gemini 總呼叫次數仍須為 1，實際=" + geminiCalls);

        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q18",
    name: "本機時光機建立／刪書後還原復原＋JSON 輕量匯出結構驗證",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        await page.addInitScript(() => {
          window.__q18Blobs = [];
          const origCreate = URL.createObjectURL.bind(URL);
          URL.createObjectURL = (blob) => {
            if (blob && typeof blob.text === "function") {
              blob.text().then((t) => window.__q18Blobs.push(t)).catch(() => {});
            }
            return origCreate(blob);
          };
        });
        const b1 = makeBook("q18_b1", "時光機第一本書", [0]);
        const b2 = makeBook("q18_b2", "時光機第二本書", [0]);
        await seedDevice(page, url, {
          books: [b1, b2],
          chapters: makeChapters([b1, b2]),
          localStorage: {
            xstudy_mute_toasts: "1",
            xstudy_split_habits_v1: JSON.stringify([{ ts: 123456, totalPages: 12, totalChars: 3000, targetChapters: 3, bookTitle: "時光機第一本書" }]),
          },
          profile: {
            currentBookId: "q18_b1",
            selectedChapterIdx: 0,
            quizResults: { q18_p1: { answered: 2, correct: 1, passed: false, answers: {} } },
          },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-action="open-settings"]', { timeout: 5000 });
        await page.locator('[data-action="open-settings"]').first().click();
        await page.waitForSelector('[data-action="switch-stab"][data-stab="cloud"]', { timeout: 5000 });
        await page.locator('[data-action="switch-stab"][data-stab="cloud"]').click();
        await page.waitForSelector('[data-action="create-tm-snapshot"]', { state: "visible", timeout: 5000 });
        await page.locator('[data-action="create-tm-snapshot"]').click();

        // 等待時光機列表出現還原點與可見 Toast
        await page.waitForSelector('#time-machine-list [data-action="restore-tm-snapshot"]', { state: "visible", timeout: 5000 });
        const toastOk = await page.waitForFunction(() => {
          const w = document.getElementById("toast-wrap");
          return !!(w && w.textContent && w.textContent.trim().length > 0);
        }, null, { timeout: 3000 }).then(() => true).catch(() => false);
        assert.strictEqual(toastOk, true, "建立時光機還原點後靜音下仍須顯示 Toast");

        // 驗證 JSON 輕量匯出結構包含 schemaVersion: 6、books 與 splitHabits
        await page.evaluate(() => {
          const btn = document.querySelector('[data-action="export-json-lite"]');
          if (btn) btn.click(); // allow-dom-click: Q18 觸發輕量 JSON 匯出以攔截 Blob 結構
        });
        await page.waitForFunction(() => window.__q18Blobs && window.__q18Blobs.length > 0, null, { timeout: 5000 });
        const blobJson = JSON.parse(await page.evaluate(() => window.__q18Blobs[window.__q18Blobs.length - 1]));
        assert.strictEqual(blobJson.schemaVersion, 6, "匯出 JSON schemaVersion 須為 6");
        assert(blobJson.index && Array.isArray(blobJson.index.books) && blobJson.index.books.length === 2, "匯出 JSON 須包含 2 本書");
        assert(Array.isArray(blobJson.index.splitHabits) && blobJson.index.splitHabits.length === 1, "匯出 JSON 須包含 splitHabits");

        // 關設定 -> 進書櫃刪除第 2 本書
        await closeModalIfOpen(page, "settings-modal");
        await openLibrary(page, "all");
        const card2 = page.locator('.book-card[data-book-id="q18_b2"]');
        await card2.locator('[data-action="open-book-menu"]').click();
        await page.waitForSelector('[data-action="menu-delete-book"][data-book-id="q18_b2"]', { state: "visible", timeout: 4000 });
        await page.locator('[data-action="menu-delete-book"][data-book-id="q18_b2"]').click();
        await page.waitForSelector('[data-action="confirm-delete-book"]', { state: "visible", timeout: 4000 });
        await page.locator('[data-action="confirm-delete-book"]').click();
        await page.waitForFunction(() => !document.querySelector('.book-card[data-book-id="q18_b2"]'), null, { timeout: 5000 });
        await closeModalIfOpen(page, "library-modal");

        // 回到時光機真實點擊「還原」（createPageCtx 已掛載預設 accept confirm）
        await page.locator('[data-action="open-settings"]').first().click();
        await page.locator('[data-action="switch-stab"][data-stab="cloud"]').click();
        await page.waitForSelector('#time-machine-list [data-action="restore-tm-snapshot"]', { state: "visible", timeout: 5000 });
        await page.locator('#time-machine-list [data-action="restore-tm-snapshot"]').first().click();
        await page.waitForTimeout(500);
        await closeModalIfOpen(page, "settings-modal");

        await openLibrary(page, "all");
        assert.strictEqual(await page.locator('.book-card[data-book-id="q18_b2"]').count(), 1, "時光機還原後第 2 本書須完整復原");
        assert.strictEqual(await page.locator('.book-card[data-book-id="q18_b1"]').count(), 1, "時光機還原後第 1 本書須保留");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q19",
    name: "清空重置 confirm-reset-all：清光 gasAutoSync/gasClientId/xstudy_* 與教材且重整不復活",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const b = makeBook("q19_b", "待清空教材", [0]);
        await seedDevice(page, url, {
          books: [b],
          chapters: makeChapters([b]),
          localStorage: {
            xstudy_mute_toasts: "1",
            gasAutoSync: "1",
            gasClientId: "fake_cid_q19",
            gasFolder: "folder_q19",
            xstudy_split_habits_v1: JSON.stringify([{ ts: 1, totalPages: 10, targetChapters: 2 }]),
          },
          profile: { currentBookId: "q19_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-action="open-settings"]', { timeout: 5000 });
        await page.locator('[data-action="open-settings"]').first().click();
        await page.waitForSelector('[data-action="open-reset-dialog"]', { state: "visible", timeout: 5000 });
        await page.locator('[data-action="open-reset-dialog"]').first().click();
        await page.waitForSelector('[data-action="confirm-reset-all"]', { state: "visible", timeout: 5000 });

        // 確認點擊清空後會觸發 reload，並等待頁面重新載入穩定
        const [navRes] = await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 10000 }).catch(() => null),
          page.locator('[data-action="confirm-reset-all"]').click(),
        ]);
        await page.waitForTimeout(800);
        void navRes;

        const lsKeys = await page.evaluate(() => {
          const out = {};
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k) out[k] = localStorage.getItem(k);
          }
          return out;
        });
        assert.strictEqual(lsKeys.gasAutoSync, undefined, "gasAutoSync 須已清除");
        assert.strictEqual(lsKeys.gasClientId, undefined, "gasClientId 須已清除");
        assert.strictEqual(lsKeys.gasFolder, undefined, "gasFolder 須已清除");
        assert.strictEqual(lsKeys.xstudy_split_habits_v1, undefined, "xstudy_split_habits_v1 須已清除");

        // 重整確認舊書不會復活
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-action="open-library"]', { timeout: 5000 });
        await openLibrary(page);
        assert.strictEqual(await page.locator('.book-card[data-book-id="q19_b"]').count(), 0, "清空重置重整後不可復活舊書 q19_b");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q20",
    name: "佇列控制全生命週期：中止進行中生成、暫停全部排隊、中止覆蓋率體檢",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        await page.route("**/generativelanguage.googleapis.com/**", async (route) => {
          await new Promise((res) => setTimeout(res, 2500));
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ candidates: [{ content: { parts: [{ text: "[]" }] } }] }),
          }).catch(() => {});
        });

        const b = makeBook("q20_b", "佇列控制書", [0, 1]);
        b.chapters[0].status = "ready";
        b.chapters[0].postCount = 1;
        b.chapters[1].status = "pending";
        b.chapters[1].postCount = 0;
        const chs = makeChapters([b]);
        chs["q20_b__0"].rawText = "第一章測試原文內容，包含足夠長的教學說明與推導步驟，確保覆蓋率體檢與中止測試能進入真實非同步請求階段。".repeat(3);
        chs["q20_b__0"].posts = [{ id: "q20_p0", text: "第一章已生成貼文內容，涵蓋核心概念與範例。", author: "AI 助教", handle: "@ai" }];
        chs["q20_b__1"].rawText = "第二章待生成測試原文內容，包含足夠長的教學說明與推導步驟，確保生成流程進入真實非同步 Gemini 請求階段。".repeat(3);
        chs["q20_b__1"].posts = [];

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_gemini_api_key: "AIzaFakeQ20Key", xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q20_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.tab-btn[data-action="switch-tab"][data-tab="chapters"]', { timeout: 5000 });
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();

        // (a) 觸發第 2 章生成 -> 進設定佇列頁真實點擊「中止本章」
        await page.waitForSelector('[data-action="gen-ch"][data-ch="1"]', { timeout: 5000 });
        await page.locator('[data-action="gen-ch"][data-ch="1"]').click();
        await page.locator('[data-action="open-settings"]').first().click();
        await page.locator('[data-action="switch-stab"][data-stab="queue"]').click();
        await page.waitForSelector('[data-action="queue-abort-active"]', { state: "visible", timeout: 5000 });
        await page.locator('[data-action="queue-abort-active"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-action="queue-abort-active"]'), null, { timeout: 5000 });
        // 若仍有佇列暫停按鈕則點一下驗證全部停止歸零
        if (await page.locator('[data-action="queue-stop-all"]').count() > 0) {
          await page.locator('[data-action="queue-stop-all"]').first().click();
        }
        await closeModalIfOpen(page, "settings-modal");

        // (b) 觸發覆蓋率體檢 -> 立刻進佇列頁點擊「中止」
        await page.waitForSelector('[data-action="audit-ch-coverage"][data-ch="0"]', { state: "visible", timeout: 5000 });
        await page.locator('[data-action="audit-ch-coverage"][data-ch="0"]').click();
        await page.locator('[data-action="open-settings"]').first().click();
        await page.locator('[data-action="switch-stab"][data-stab="queue"]').click();
        await page.waitForSelector('[data-action="abort-coverage-audit"]', { state: "visible", timeout: 5000 });
        await page.locator('[data-action="abort-coverage-audit"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-action="abort-coverage-audit"]'), null, { timeout: 5000 });
        await closeModalIfOpen(page, "settings-modal");

        const covBtn = page.locator('[data-action="audit-ch-coverage"][data-ch="0"]');
        assert.strictEqual(await covBtn.isDisabled(), false, "中止覆蓋率體檢後按鈕須恢復可點擊");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q21",
    name: "略過清單彈窗、換密度重寫不改全域預設密度、Reels 刷題作答活路徑",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        await page.route("**/generativelanguage.googleapis.com/**", async (route) => {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              candidates: [{ content: { parts: [{ text: JSON.stringify([{ text: "D5 重寫測試貼文", topic: "概念" }]) }] } }],
            }),
          });
        });

        const b = makeBook("q21_b", "密度與Reels測試書", [0]);
        b.chapters[0].status = "ready";
        b.chapters[0].postCount = 1;
        b.chapters[0].omittedCount = 1;
        b.chapters[0].omittedNotes = ["省略範例推導步驟 A"];
        const chs = makeChapters([b]);
        chs["q21_b__0"].rawText = "第一章原文測試內容。";
        chs["q21_b__0"].omittedNotes = ["省略範例推導步驟 A"];
        chs["q21_b__0"].posts = [
          {
            id: "q21_p1",
            type: "quiz",
            chapter: "第一章",
            author: "AI 助教",
            handle: "@ai_tutor",
            text: "下列何者正確？",
            quizzes: [{
              q: "1 + 1 = ?",
              opts: ["1", "2", "3", "4"],
              ans: 1,
              exp: "1 + 1 等於 2。",
            }],
          },
        ];

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: {
            xstudy_gemini_api_key: "AIzaFakeQ21Key",
            xstudy_mute_toasts: "1",
            xstudy_gen_density_v1: "D3",
          },
          profile: { currentBookId: "q21_b", selectedChapterIdx: 0, genDensity: "D3", pushMode: "inline", pushFreq: 1 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.tab-btn[data-action="switch-tab"][data-tab="chapters"]', { timeout: 5000 });
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();

        // (a) 點擊「略過 X 項」彈窗
        await page.waitForSelector('[data-action="view-ch-omitted"]', { state: "visible", timeout: 5000 });
        await page.locator('[data-action="view-ch-omitted"]').first().click();
        await page.waitForSelector("#custom-dialog:not(.hidden)", { state: "visible", timeout: 4000 });
        const dialogTxt = (await page.locator("#custom-dialog").textContent()) || "";
        assert(dialogTxt.includes("省略範例推導步驟 A"), "略過清單彈窗須顯示略過項目內容，實際=" + dialogTxt);
        await page.keyboard.press("Escape");
        await page.waitForSelector("#custom-dialog", { state: "hidden", timeout: 3000 });

        // (b) 開啟 Reels 推題設定彈窗驗證正常，並回資訊流對內嵌 Reels 測驗卡真實作答 1 題
        await page.evaluate(() => {
          const btn = document.querySelector('[data-action="open-reels"]');
          if (btn) btn.click(); // allow-dom-click: Q20 歷史開啟 Reels 彈窗入口測試
        });
        await page.waitForSelector("#reels-modal:not(.hidden)", { state: "visible", timeout: 4000 });
        await closeModalIfOpen(page, "reels-modal");
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="recommend"]').first().click();
        await page.waitForSelector('[data-action="reels-answer"]', { state: "visible", timeout: 5000 });
        await page.locator('[data-action="reels-answer"]').nth(1).click();
        await page.waitForTimeout(200);
        const reelsAnswered = await page.locator('[data-action="reels-answer"].correct, [data-action="reels-answer"].wrong, [data-action="reels-answer"].is-correct, [data-action="reels-answer"].is-wrong').count();
        assert(reelsAnswered >= 1, "Reels 作答後應顯示答題對錯狀態樣式");
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();

        // (c) 換密度重寫 D5 且不得修改全域預設密度 D3
        await page.locator('[data-action="open-ch-menu"]').first().click();
        await page.waitForSelector('[data-action="menu-regen-density"]', { state: "visible", timeout: 4000 });
        await page.locator('[data-action="menu-regen-density"]').click();
        await page.waitForSelector('[data-action="pick-regen-density"][data-density="D5"]', { state: "visible", timeout: 4000 });
        await page.locator('[data-action="pick-regen-density"][data-density="D5"]').click();
        await page.locator('[data-action="confirm-regen-density"]').click();
        await page.waitForTimeout(300);
        const globalDensity = await page.evaluate(() => localStorage.getItem("xstudy_gen_density_v1"));
        assert.strictEqual(globalDensity, "D3", "單章換密度重寫 D5 不得改動全域預設密度 D3，實際=" + globalDensity);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q22",
    name: "背景 AI 重切分失敗不彈第 2 次原生 confirm：改由佇列卡片一鍵完成本地均分",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        let dialogCount = 0;
        page.removeAllListeners("dialog");
        page.on("dialog", async (d) => {
          dialogCount++;
          await d.accept();
        });

        await page.route("**/generativelanguage.googleapis.com/**", async (route) => {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: { message: "Simulated AI 500 failure" } }),
          });
        });

        const b = makeBook("q22_b", "非阻塞重切測試書", [0]);
        b.chapters[0].startPage = 1;
        b.chapters[0].endPage = 2;
        const chs = makeChapters([b]);
        chs["q22_b__0"].rawText =
          "=== [PAGE 1] ===\n" + "第一頁教學原文內容，包含完整的推導步驟與說明。".repeat(8) + "\n\n" +
          "=== [PAGE 2] ===\n" + "第二頁教學原文內容，包含另一組觀念與範例。".repeat(8);

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_gemini_api_key: "AIzaFakeQ22Key", xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q22_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.tab-btn[data-action="switch-tab"][data-tab="chapters"]', { timeout: 5000 });
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();
        await page.waitForSelector('button[data-action="open-chapter-resplit"]', { state: "visible", timeout: 5000 });
        await page.locator('button[data-action="open-chapter-resplit"]').click();
        await page.waitForSelector('#ch-resplit-target-input', { state: "visible", timeout: 5000 });
        await page.locator('#ch-resplit-target-input').fill("2");
        await page.locator('button[data-action="confirm-chapter-resplit"]').click();

        // 等待背景 AI 500 失敗後，確認僅彈過啟動前那 1 次 confirm
        await page.waitForFunction(() => !!window.__pendingResplitFallback, null, { timeout: 6000 });
        assert.strictEqual(dialogCount, 1, "背景 AI 重切分失敗期間絕不可再彈出第 2 次原生 confirm，實際=" + dialogCount);

        // 打開佇列頁驗證顯示非阻塞退路卡片並點擊「改用本地均分完成」
        await page.locator('[data-action="open-settings"]').first().click();
        await page.locator('[data-action="switch-stab"][data-stab="queue"]').click();
        await page.waitForSelector('[data-resplit-fallback-card="1"]', { state: "visible", timeout: 5000 });
        await page.locator('button[data-action="apply-resplit-fallback"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-resplit-fallback-card="1"]'), null, { timeout: 5000 });
        await closeModalIfOpen(page, "settings-modal");

        // 回到章節頁驗證原教材已無損切分為 2 章
        await page.waitForSelector('[data-chapter-row="true"]', { state: "visible", timeout: 5000 });
        assert.strictEqual(await page.locator('[data-chapter-row="true"]').count(), 2, "點擊改用本地均分完成後應無損切分為 2 章");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q23",
    name: "覆蓋率彈窗「前往閱讀本章」真實點擊必關彈窗並看到新補貼文",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const b = makeBook("q23_b", "覆蓋率跳轉書", [0]);
        b.chapters[0].status = "ready";
        b.chapters[0].postCount = 2;
        b.chapters[0].coveragePercent = 88;
        const chs = makeChapters([b]);
        chs["q23_b__0"].rawText = "第一章原文測試內容。";
        chs["q23_b__0"].coverageAudit = {
          percent: 88,
          summary: "大致完整，已補齊 1 則遺漏細節。",
          missingDetails: [],
          supplementedAt: Date.now() - 5000,
          supplementedCount: 1,
        };
        chs["q23_b__0"].posts = [
          { id: "q23_orig", author: "AI 助教", handle: "@ai", text: "原有知識貼文內容。" },
          { id: "q23_sup", author: "AI 助教", handle: "@ai", text: "這是覆蓋率補生成的全新細節貼文 XYZ987。", isCoverageSupplement: true },
        ];

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q23_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.tab-btn[data-action="switch-tab"][data-tab="chapters"]', { timeout: 5000 });
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();
        await page.waitForSelector('[data-action="view-ch-coverage"]', { state: "visible", timeout: 5000 });
        await page.locator('[data-action="view-ch-coverage"]').first().click();
        await page.waitForSelector('#custom-dialog:not(.hidden) [data-action="open-ch"]', { state: "visible", timeout: 4000 });
        await page.locator('#custom-dialog [data-action="open-ch"]').click();

        // 斷言：彈窗必須關閉（hidden），且主動態流顯示新補貼文
        await page.waitForSelector("#custom-dialog", { state: "hidden", timeout: 2500 });
        await page.waitForSelector('[data-cov-supplement="1"]', { state: "visible", timeout: 3000 });
        const feedTxt = (await page.locator("#feed-container").textContent()) || "";
        assert(feedTxt.includes("XYZ987"), "主動態流須顯示覆蓋率補生成貼文 XYZ987");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q24",
    name: "教材頁點入教材：防長按鎖殘留吃點擊、冷快取不卡死書櫃且不誤傷章節列",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const b1 = makeBook("q24_b1", "第一本教材", [0]);
        const b2 = makeBook("q24_b2", "第二本多章教材", [0, 1, 2, 3, 4, 5]);
        const chs = makeChapters([b1]);
        chs["q24_b2__0"] = {
          bookId: "q24_b2",
          index: 0,
          title: "第二本第0章",
          rawText: "ch0 raw",
          pageImages: {},
          posts: [{ id: "q24_b2_p0", author: "AI 助教", handle: "@ai", text: "第二本第零章內容標記 Q24CH0" }],
        };
        chs["q24_b2__1"] = {
          bookId: "q24_b2",
          index: 1,
          title: "第二本第1章",
          rawText: "ch1 raw",
          pageImages: {},
          posts: [{ id: "q24_b2_p1", author: "AI 助教", handle: "@ai", text: "第二本第一章內容標記 Q24CH1" }],
        };

        await seedDevice(page, url, {
          books: [b1, b2],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q24_b1", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-action="open-library"]', { timeout: 5000 });
        await openLibrary(page, "all");

        // 真實點擊第 2 本書卡非按鈕區，並要求 800ms 內立即關閉書櫃
        const t0 = Date.now();
        await page.locator('#library-list .book-card[data-book-id="q24_b2"] > div').first().click();
        await page.waitForSelector("#library-modal", { state: "hidden", timeout: 800 });
        assert(Date.now() - t0 <= 850, "書櫃須在 800ms 內立即關閉");
        await page.waitForFunction(() => (document.getElementById("feed-container")?.textContent || "").includes("Q24CH0"), null, { timeout: 3000 });

        // 切到章節分頁，點擊第 2 章（index=1）章節列非按鈕區（標題區塊），不得被 capture 監聽誤切回 index=0
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();
        await page.waitForSelector('[data-chapter-row="true"][data-ch="1"]', { state: "visible", timeout: 4000 });
        await page.locator('[data-chapter-row="true"][data-ch="1"] [data-action="open-ch"]').click();
        await page.waitForFunction(() => (document.getElementById("feed-container")?.textContent || "").includes("Q24CH1"), null, { timeout: 3000 });
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q25",
    name: "燈箱圖說肉眼可見：無 Emoji 舊貼文自動救回、有 imageCaption 顯示與重開恢復可見",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const img1 = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#1d9bf0"/></svg>');
        const img2 = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#10b981"/></svg>');
        const b = makeBook("q25_b", "燈箱圖說測試書", [0]);
        const chs = makeChapters([b]);
        chs["q25_b__0"].pageImages = { "1": img1, "2": img2 };
        chs["q25_b__0"].posts = [
          {
            id: "q25_pA",
            author: "AI 助教",
            handle: "@ai",
            sourcePage: 1,
            needsImage: true,
            text: "核心重點說明\n\n這張原文怎麼看：左上方箭頭代表正回饋調控。",
          },
          {
            id: "q25_pB",
            author: "AI 助教",
            handle: "@ai",
            sourcePage: 2,
            needsImage: true,
            imageCaption: "圖 3-2 糖解作用限速步驟",
            text: "能量代謝重點\n\n🖼️ 這張原文怎麼看：重點在 PFK-1。",
          },
        ];

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q25_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-action="open-lightbox"][data-id="q25_pA"]', { state: "visible", timeout: 5000 });

        // 貼文 A：無 Emoji 舊格式，無 imageCaption
        await page.locator('[data-action="open-lightbox"][data-id="q25_pA"]').click();
        await page.waitForSelector("#lightbox-modal:not(.hidden)", { state: "visible", timeout: 4000 });
        const stateA = await page.evaluate(() => {
          const panel = document.getElementById("lightbox-guide-panel");
          const guide = document.getElementById("lightbox-img-guide");
          const top = document.querySelector(".lightbox-top");
          return {
            panelDisplay: panel ? getComputedStyle(panel).display : "missing",
            guideText: guide ? guide.textContent || "" : "",
            guideH: guide ? guide.getBoundingClientRect().height : 0,
            topDisplay: top ? getComputedStyle(top).display : "missing",
            topText: top ? top.textContent || "" : "",
          };
        });
        assert.notStrictEqual(stateA.panelDisplay, "none", "貼文 A #lightbox-guide-panel 須可見");
        assert(stateA.guideText.includes("左上方箭頭代表正回饋調控"), "貼文 A 圖說須包含「左上方箭頭代表正回饋調控」，實際=" + stateA.guideText);
        assert(stateA.guideH > 10, "貼文 A 圖說可視高度須 > 10px，實際=" + stateA.guideH);
        assert.strictEqual(stateA.topDisplay, "none", "貼文 A 單圖且無 imageCaption 時 .lightbox-top 須自動隱藏（不再顯示系統 P.X）");
        assert(!stateA.topText.includes("P."), "貼文 A .lightbox-top 不得再顯示系統頁碼 P.，實際=" + stateA.topText);
        await page.keyboard.press("Escape");
        await page.waitForSelector("#lightbox-modal", { state: "hidden", timeout: 3000 });

        // 貼文 B：有 imageCaption 與 🖼️ 圖說
        await page.locator('[data-action="open-lightbox"][data-id="q25_pB"]').click();
        await page.waitForSelector("#lightbox-modal:not(.hidden)", { state: "visible", timeout: 4000 });
        const capB = (await page.locator("#lb-caption").textContent()) || "";
        const guideB = (await page.locator("#lightbox-img-guide").textContent()) || "";
        assert(capB.includes("糖解作用限速步驟"), "貼文 B #lb-caption 須顯示糖解作用限速步驟，實際=" + capB);
        assert(guideB.includes("PFK-1"), "貼文 B #lightbox-img-guide 須顯示 PFK-1，實際=" + guideB);

        // 模擬隱藏 guideEl 後關閉再重開，斷言重開仍恢復可見
        await page.evaluate(() => {
          const g = document.getElementById("lightbox-img-guide");
          if (g) g.style.display = "none";
        });
        await page.keyboard.press("Escape");
        await page.waitForSelector("#lightbox-modal", { state: "hidden", timeout: 3000 });
        await page.locator('[data-action="open-lightbox"][data-id="q25_pB"]').click();
        await page.waitForSelector("#lightbox-modal:not(.hidden)", { state: "visible", timeout: 4000 });
        const guideDisplayAfterReopen = await page.evaluate(() => getComputedStyle(document.getElementById("lightbox-img-guide")).display);
        assert.notStrictEqual(guideDisplayAfterReopen, "none", "重開燈箱後 #lightbox-img-guide 須恢復可見");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q26",
    name: "燈箱多圖 100% 縮放左右平滑切圖、鍵盤切換與放大拖曳不誤切",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const mkSvg = (color, label) =>
          "data:image/svg+xml;utf8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="${color}"/><text x="50%" y="50%" fill="#fff" font-size="36" text-anchor="middle">${label}</text></svg>`);
        const img1 = mkSvg("#1d9bf0", "IMG1");
        const img2 = mkSvg("#10b981", "IMG2");
        const img3 = mkSvg("#f59e0b", "IMG3");

        const b = makeBook("q26_b", "多圖燈箱測試書", [0]);
        const chs = makeChapters([b]);
        chs["q26_b__0"].pageImages = { "1": img1, "2": img2, "3": img3 };
        chs["q26_b__0"].posts = [
          {
            id: "q26_multi",
            author: "AI 助教",
            handle: "@ai",
            sourcePage: 1,
            sourcePages: [1, 2, 3],
            needsImage: true,
            text: "三張圖對照說明貼文。",
          },
        ];

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q26_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-action="open-lightbox"][data-id="q26_multi"][data-page="1"]', { state: "visible", timeout: 5000 });
        await page.locator('[data-action="open-lightbox"][data-id="q26_multi"][data-page="1"]').click();
        await page.waitForSelector("#lightbox-modal:not(.hidden)", { state: "visible", timeout: 4000 });

        const getLbInfo = () => page.evaluate(() => ({
          open: !document.getElementById("lightbox-modal")?.classList.contains("hidden"),
          top: (document.querySelector(".lightbox-top")?.textContent || "").trim(),
          src: document.getElementById("lb-img")?.getAttribute("src") || "",
        }));

        const swipeStage = (dx, dy = 0) => page.evaluate(({ dx, dy }) => {
          const st = document.querySelector(".lightbox-stage");
          if (!st) return;
          const makeTouch = (x, y) => new Touch({ identifier: 1, target: st, clientX: x, clientY: y, pageX: x, pageY: y });
          st.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [makeTouch(200, 300)], changedTouches: [makeTouch(200, 300)] }));
          st.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, cancelable: true, touches: [makeTouch(200 + dx, 300 + dy)], changedTouches: [makeTouch(200 + dx, 300 + dy)] }));
          st.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], changedTouches: [makeTouch(200 + dx, 300 + dy)] }));
        }, { dx, dy });

        const i0 = await getLbInfo();
        assert(i0.top.includes("1 / 3"), "開啟多圖燈箱頂部須顯示 1 / 3，實際=" + i0.top);
        assert(i0.src.includes("IMG1"), "初始應顯示 IMG1");

        // 左滑切換第 2 張（不關閉燈箱）
        await swipeStage(-120);
        await page.waitForTimeout(260);
        const i1 = await getLbInfo();
        assert.strictEqual(i1.open, true, "多圖左滑不可關閉燈箱");
        assert(i1.top.includes("2 / 3"), "左滑後頁碼應變為 2 / 3，實際=" + i1.top);
        assert(i1.src.includes("IMG2"), "左滑後應顯示 IMG2");

        // 右滑切回第 1 張
        await swipeStage(120);
        await page.waitForTimeout(260);
        const i2 = await getLbInfo();
        assert(i2.top.includes("1 / 3"), "右滑後應切回 1 / 3，實際=" + i2.top);

        // 第 1 張繼續右滑不可誤關閉、停在 1 / 3
        await swipeStage(120);
        await page.waitForTimeout(260);
        const i3 = await getLbInfo();
        assert.strictEqual(i3.open, true, "首張繼續右滑不可誤關燈箱");
        assert(i3.top.includes("1 / 3"), "首張繼續右滑應停在 1 / 3");

        // 鍵盤 ArrowRight 切到 2 / 3
        await page.keyboard.press("ArrowRight");
        await page.waitForTimeout(150);
        const i4 = await getLbInfo();
        assert(i4.top.includes("2 / 3"), "ArrowRight 應切到 2 / 3，實際=" + i4.top);

        // 滾輪放大後水平拖曳只平移、不誤切頁
        await page.evaluate(() => {
          const st = document.querySelector(".lightbox-stage");
          for (let i = 0; i < 4; i++) {
            st.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -120 }));
          }
        });
        await swipeStage(-140);
        await page.waitForTimeout(200);
        const i5 = await getLbInfo();
        assert(i5.top.includes("2 / 3"), "放大拖曳不可誤切頁，仍須為 2 / 3，實際=" + i5.top);

        // Escape 正常關閉
        await page.keyboard.press("Escape");
        await page.waitForSelector("#lightbox-modal", { state: "hidden", timeout: 3000 });
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q27",
    name: "單篇「深入解析」真實點擊防連點、靜音 Toast、終點渲染可見且冷重整保留",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        let geminiCalls = 0;
        await page.route("**/generativelanguage.googleapis.com/**", async (route) => {
          geminiCalls++;
          await new Promise((res) => setTimeout(res, 300));
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              candidates: [{
                content: {
                  parts: [{
                    text: JSON.stringify({
                      author: "AI 助教",
                      avatar: "🦊",
                      text: "深度解析核心推導結論 Q27DEEP：此反應為限速步驟並受異位調控。",
                    }),
                  }],
                },
              }],
            }),
          });
        });

        const b = makeBook("q27_b", "深入解析測試書", [0]);
        const chs = makeChapters([b]);
        chs["q27_b__0"].rawText = "第一章原文測試內容。";
        chs["q27_b__0"].posts = [
          {
            id: "q27_p1",
            author: "AI 助教",
            handle: "@ai",
            text: "這是測試深入解析的主貼文內容。",
            threads: [],
          },
        ];

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_gemini_api_key: "AIzaFakeQ27Key", xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q27_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-action="deep"][data-id="q27_p1"]', { state: "visible", timeout: 5000 });

        const deepBtn = page.locator('[data-action="deep"][data-id="q27_p1"]');
        await deepBtn.click();
        await page.waitForTimeout(40);
        assert.strictEqual(await deepBtn.isDisabled(), true, "點擊深入解析後按鈕應立即 disabled");
        await deepBtn.click({ force: true }).catch(() => {});

        // 靜音模式下仍須出現可見 Toast
        const hasToast = await page.waitForFunction(() => {
          const w = document.getElementById("toast-wrap");
          return !!(w && w.textContent && w.textContent.trim().length > 0);
        }, null, { timeout: 3000 }).then(() => true).catch(() => false);
        assert.strictEqual(hasToast, true, "靜音模式下點擊深入解析仍須顯示可見 Toast");

        // 等待深度解析結果實際渲染於該貼文留言區
        await page.waitForFunction(() => (document.getElementById("feed-container")?.textContent || "").includes("Q27DEEP"), null, { timeout: 5000 });
        assert.strictEqual(geminiCalls, 1, "快速連點 2 次僅能發出 1 次 Gemini 請求，實際=" + geminiCalls);

        // 冷重整後仍保留深入解析
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => (document.getElementById("feed-container")?.textContent || "").includes("Q27DEEP"), null, { timeout: 5000 });
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q28",
    name: "有效 JSON 備份檔匯入還原＋複製／貼上連線包驗證",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        const bInit = makeBook("q28_init", "既有教材", [0]);
        await seedDevice(page, url, {
          books: [bInit],
          chapters: makeChapters([bInit]),
          localStorage: { xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q28_init", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-action="open-settings"]', { timeout: 5000 });
        await page.locator('[data-action="open-settings"]').first().click();

        // (a) 先透過 #lib-import-input 匯入損毀／無效 JSON 備份檔：預設靜音下仍跳出明確錯誤 Toast 且既有書 q28_init 未被破壞
        await page.setInputFiles("#lib-import-input", {
          name: "q28_corrupt.json",
          mimeType: "application/json",
          buffer: Buffer.from("{not-valid-json", "utf8"),
        });
        await page.waitForFunction(() => {
          const w = document.getElementById("toast-wrap");
          return !!(w && w.textContent && /格式|錯誤|失敗|無效|損毀/.test(w.textContent));
        }, null, { timeout: 5000 });
        const afterCorrupt = await readIdb(page);
        assert(afterCorrupt.books.some((b) => b.id === "q28_init"), "匯入損毀 JSON 後既有書 q28_init 不得被破壞");

        // (b) 再匯入合法 schemaVersion: 6 JSON 備份檔（含新教材與 splitHabits），驗證成功 Toast、書櫃可見 q28_imp 並真實點擊開啟
        const backupObj = {
          schemaVersion: 6,
          exportedAt: Date.now(),
          index: {
            schemaVersion: 6,
            books: [
              { id: "q28_imp", title: "匯入成功新教材Q28", folderId: "", chapterCount: 1, chapters: [{ index: 0, title: "Ch0", status: "ready", postCount: 1 }] },
            ],
            folders: [],
            splitHabits: [{ ts: 999999, totalPages: 16, totalChars: 4000, targetChapters: 4, bookTitle: "匯入習慣書" }],
          },
          books: {
            q28_imp: {
              meta: { id: "q28_imp", title: "匯入成功新教材Q28", folderId: "", chapterCount: 1, chapters: [{ index: 0, title: "Ch0", status: "ready", postCount: 1 }] },
              chaptersData: {
                "0": { bookId: "q28_imp", index: 0, title: "Ch0", rawText: "原文", pageImages: {}, posts: [{ id: "q28_p0", author: "AI", handle: "@ai", text: "匯入教材貼文內容 Q28POST" }] },
              },
            },
          },
        };
        await page.setInputFiles("#lib-import-input", {
          name: "q28_backup.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(backupObj), "utf8"),
        });
        await page.waitForFunction(() => {
          const w = document.getElementById("toast-wrap");
          return !!(w && w.textContent && (w.textContent.includes("還原") || w.textContent.includes("匯入")));
        }, null, { timeout: 5000 });
        await closeModalIfOpen(page, "settings-modal");

        // 確認匯入的新教材出現在書櫃且可真實點擊開啟閱讀
        await openLibrary(page, "all");
        await page.waitForSelector('.book-card[data-book-id="q28_imp"]', { state: "visible", timeout: 5000 });
        await page.locator('#library-list .book-card[data-book-id="q28_imp"] > div').first().click();
        await page.waitForFunction(() => (document.getElementById("feed-container")?.textContent || "").includes("Q28POST"), null, { timeout: 5000 });
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q29",
    name: "雲端健檢 drive-health-check 真實點擊防連點與 #drive-health-report 報告渲染",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser);
      try {
        await page.route("**/www.googleapis.com/**", async (route) => {
          const reqUrl = route.request().url();
          await new Promise((res) => setTimeout(res, 180));
          if (reqUrl.includes("drive/v3/files") && route.request().method() === "GET") {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ files: [] }),
            });
          }
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ id: "fake_folder_q29", name: "X-Study_推學教材庫" }),
          });
        });

        const b = makeBook("q29_b", "健檢測試書", [0]);
        await seedDevice(page, url, {
          books: [b],
          chapters: makeChapters([b]),
          localStorage: {
            xstudy_mute_toasts: "1",
            xstudy_gdrive_token: JSON.stringify({ accessToken: "tok_q29", expiresAt: Date.now() + 3600000 }),
          },
          profile: { currentBookId: "q29_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-action="open-settings"]', { timeout: 5000 });
        await page.locator('[data-action="open-settings"]').first().click();
        await page.locator('[data-action="switch-stab"][data-stab="cloud"]').click();
        await page.waitForSelector('[data-action="drive-health-check"]', { state: "visible", timeout: 4000 });

        const healthBtn = page.locator('[data-action="drive-health-check"]');
        await healthBtn.click();
        await page.waitForTimeout(30);
        // 等待健檢真正完成（不再處於「正在執行雲端健檢」且按鈕還原可點）
        await page.waitForFunction(() => {
          const rep = document.getElementById("drive-health-report");
          const btn = document.querySelector('[data-action="drive-health-check"]');
          const txt = rep ? (rep.textContent || "").trim() : "";
          return txt.length > 0 && !txt.includes("尚未執行健檢") && !txt.includes("正在執行雲端健檢") && btn && !btn.disabled;
        }, null, { timeout: 8000 });
        assert.strictEqual(await healthBtn.isDisabled(), false, "健檢完成後按鈕須還原可點");
        const reportTxt = (await page.locator("#drive-health-report").textContent()) || "";
        assert(reportTxt.length > 4, "#drive-health-report 須包含健檢結果文字，實際=" + reportTxt);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q30",
    name: "LaTeX 根號 SVG 防 <br>、髒公式還原與行內無灰色捲軸（assertPageHealthy 實測）",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
        await page.addInitScript(() => {
          window.katex = {
            renderToString(expr, opts) {
              const display = !!(opts && opts.displayMode);
              const safe = String(expr).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
              const inner = safe.includes("\\sqrt")
                ? '<span class="katex"><span class="katex-html"><svg viewBox="0 0 400 80" width="24" height="16" style="display:inline-block;vertical-align:middle;"><path d="M95,702\nc-2.7,0,-7.17,-2.7,-13.5,-8"/></svg><span>' + safe + '</span></span></span>'
                : '<span class="katex"><span class="katex-html">' + safe + '</span></span>';
              return display ? '<span class="katex-display">' + inner + '</span>' : inner;
            },
          };
        });
        const b30 = makeBook("q30_math", "量子力學公式Q30", [0]);
        const dirtyText = [
          "動量與動能關係：",
          "$$p = \\sqrt{2mK}$$",
          "只要 $U_b\ne 0$，則 $k\ne k_b, R$ 就絕對不可能為零！",
          "看到機率密度是水平直線 $|\n\\psi(x)|^2 = A^2$，很多同學會誤判，靜止能量為 $m_e c^2$。"
        ].join("\n");
        const ch0 = makeChapters([b30]);
        ch0["q30_math__0"].posts = [
          {
            id: "q30_p0",
            author: "AI",
            handle: "@ai",
            text: dirtyText,
            deepDive: "深讀補充：$$\\sqrt{\\frac{8\\pi^2 m(U_b - E)}{h^2}}$$ 且只要 $U_b\ne 0$ 與 $|\n\\psi(x)|^2 = A^2$ 皆應正確顯示 $m_e c^2$。",
          },
        ];
        await seedDevice(page, url, {
          books: [b30],
          chapters: ch0,
          profile: { currentBookId: "q30_math", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="q30_p0"] .katex svg path', { state: "attached", timeout: 8000 });

        // 真實點擊展開深讀
        const deepBtn = page.locator('article.tweet-card[data-post-id="q30_p0"] button[data-action="toggle-deep"]').first();
        if ((await deepBtn.count()) > 0) {
          await deepBtn.click();
          await page.waitForTimeout(250);
        }

        const health = await assertPageHealthy(page);
        assert(health.svgPathCount >= 1 && health.maxPathLen > 0, "須至少有 1 條有效根號 SVG path，實際=" + JSON.stringify(health));
        assert(health.inlineCount >= 3, "須渲染多組行內 .katex 公式，實際=" + health.inlineCount);

        const displayScrollHidden = await page.evaluate(() => {
          const el = document.querySelector(".katex-display");
          if (!el) return { found: false };
          const cs = getComputedStyle(el);
          return { found: true, scrollbarWidth: cs.scrollbarWidth, overflowX: cs.overflowX, overflowY: cs.overflowY };
        });
        assert.strictEqual(displayScrollHidden.found, true, "畫面須包含 .katex-display 區塊公式");
        assert.strictEqual(displayScrollHidden.scrollbarWidth, "none", ".katex-display 須隱藏捲軸，實際=" + JSON.stringify(displayScrollHidden));
        assert.strictEqual(displayScrollHidden.overflowX, "auto", ".katex-display 須保留水平滑動 overflow-x: auto");
        assert.strictEqual(displayScrollHidden.overflowY, "hidden", ".katex-display 須設定 overflow-y: hidden");
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q31",
    name: "主頁閱讀流 4 項修復：消除假生成其餘、非首章上滑載入上一章、章節同步與 65px 上滑回彈",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
        const b31 = makeBook("q31_flow", "閱讀流測試書Q31", [0, 1, 2]);
        // Ch2 刻意設 status: "pending" 但已有有效貼文，模擬同步落差
        b31.chapters[2].status = "pending";
        b31.chapters[2].postCount = 4;
        const chMap = makeChapters([b31]);
        const makePosts = (chIdx, label) =>
          Array.from({ length: 4 }, (_, i) => ({
            id: `q31_c${chIdx}_p${i}`,
            author: "AI",
            handle: "@ai",
            text: `${label} 第 ${i + 1} 則貼文：這是一段用來製造足夠捲動高度的教學說明內容，確保手機視窗能穩定上下滑動並測試章節選單同步更新與頂部列自動隱藏／回彈功能。`,
          }));
        chMap["q31_flow__0"].posts = makePosts(0, "CH0_MARK");
        chMap["q31_flow__1"].posts = makePosts(1, "CH1_MARK");
        chMap["q31_flow__2"].posts = makePosts(2, "CH2_MARK");

        await seedDevice(page, url, {
          books: [b31],
          chapters: chMap,
          localStorage: { xstudy_auto_next_ch: "1" },
          profile: { currentBookId: "q31_flow", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="q31_c0_p0"]', { state: "visible", timeout: 8000 });

        // 1) autoOn=1 且全章皆有有效貼文（含 Ch2 status=pending 但有貼文）-> 不得出現 .round-divider
        assert.strictEqual(await page.locator(".round-divider").count(), 0, "全章有效且開啟自動接續時不得出現 .round-divider");

        // 2) 從章節選單直接跳進 Ch2（非首章）-> 頂端須出現 #prev-ch-trigger 且僅顯示 CH2
        await page.locator(".quick-ch-select").first().selectOption("2");
        await page.waitForSelector('article.tweet-card[data-post-id="q31_c2_p0"]', { state: "visible", timeout: 5000 });
        await page.waitForSelector("#prev-ch-trigger", { state: "visible", timeout: 5000 });
        const feedTxtBefore = (await page.locator("#feed-container").textContent()) || "";
        assert(!feedTxtBefore.includes("CH0_MARK") && !feedTxtBefore.includes("CH1_MARK"), "跳進 Ch2 時不得錯誤混入 CH0/CH1");

        // 2B) 彈窗開啟時觸發頂端 wheel（deltaY: -60），確認不會偷偷載入上一章 q31_c1_p0
        await page.locator('[data-action="open-settings"]').first().click();
        await page.waitForSelector("#settings-modal:not(.hidden)", { state: "visible", timeout: 4000 });
        await page.evaluate(() => {
          window.scrollTo(0, 0);
          window.dispatchEvent(new WheelEvent("wheel", { deltaY: -60, bubbles: true }));
        });
        await page.waitForTimeout(200);
        assert.strictEqual(await page.locator('article.tweet-card[data-post-id="q31_c1_p0"]').count(), 0, "設定彈窗開啟時向上滾輪不得偷偷載入上一章 q31_c1_p0");
        await closeModalIfOpen(page, "settings-modal");

        // 3) 真實點擊 #prev-ch-trigger 載入上一章 Ch1 -> Ch1 出現在 Ch2 上方且 scrollY > 0（沒有彈回 Ch1 最頂）
        await page.locator("#prev-ch-trigger").click();
        await page.waitForSelector('article.tweet-card[data-post-id="q31_c1_p0"]', { state: "visible", timeout: 5000 });
        const afterPrepend = await page.evaluate(() => {
          const c1 = document.querySelector('article.tweet-card[data-post-id="q31_c1_p0"]');
          const c2 = document.querySelector('article.tweet-card[data-post-id="q31_c2_p0"]');
          return {
            scrollY: window.scrollY,
            c1BeforeC2: !!(c1 && c2 && (c1.compareDocumentPosition(c2) & Node.DOCUMENT_POSITION_FOLLOWING)),
          };
        });
        assert.strictEqual(afterPrepend.c1BeforeC2, true, "Ch1 貼文須插在 Ch2 上方");
        assert(afterPrepend.scrollY > 0, "載入上一章後不應彈回 Ch1 最頂，實際 scrollY=" + afterPrepend.scrollY);

        // 往上滑進 Ch1 區域 -> .quick-ch-select 同步為 1
        await page.evaluate(() => window.scrollTo(0, 120));
        await page.waitForFunction(() => {
          const sel = document.querySelector(".quick-ch-select");
          return !!(sel && sel.value === "1");
        }, null, { timeout: 5000 });

        // 再往下滑回 Ch2 區域 -> .quick-ch-select 同步切回 2
        await page.evaluate(() => {
          const div = document.querySelector('.chapter-transition-divider[data-chapter-idx="2"]');
          if (div) window.scrollTo(0, Math.max(0, div.offsetTop - 20));
        });
        await page.waitForFunction(() => {
          const sel = document.querySelector(".quick-ch-select");
          return !!(sel && sel.value === "2");
        }, null, { timeout: 5000 });

        // 4) 下滑隱藏頂部列後，往上滑 65px 須立即移除 header-hidden
        await page.evaluate(() => {
          window.scrollTo(0, 100);
          window.dispatchEvent(new Event("scroll"));
        });
        await page.waitForTimeout(80);
        await page.evaluate(() => {
          window.scrollTo(0, 260);
          window.dispatchEvent(new Event("scroll"));
        });
        await page.waitForFunction(() => document.body.classList.contains("header-hidden"), null, { timeout: 3000 });
        await page.evaluate(() => {
          window.scrollTo(0, 195); // 上滑 65px (< -55)
          window.dispatchEvent(new Event("scroll"));
        });
        await page.waitForFunction(() => !document.body.classList.contains("header-hidden"), null, { timeout: 3000 });

        // 5) 畫面健康體檢
        await assertPageHealthy(page);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q32",
    name: "章節管理雙分頁（原地展開／防重補／批量補遺佇列非阻塞完成／threads）＋對話框 ✕ 與灰區關閉",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
        let supCalls = 0;
        page.removeAllListeners("dialog");
        page.on("dialog", (d) => d.accept().catch(() => {}));
        await page.route("**/generativelanguage.googleapis.com/**", async (route) => {
          supCalls++;
          await new Promise((r) => setTimeout(r, 120));
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              candidates: [{
                content: {
                  parts: [{
                    text: JSON.stringify({
                      posts: [{
                        author: "考點補遺",
                        avatar: "📌",
                        text: "這是補遺貼文第 " + supCalls + " 批內容，清楚補足遺漏考點與原理說明。",
                        threads: [{ author: "深度解析", text: "這是強制附帶的縱向深度解析 threads 第 " + supCalls + " 則。" }],
                        quizzes: [{ q: "補遺單選題？", opts: ["A", "B", "C", "D"], ans: 0, exp: "解析" }],
                      }],
                    }),
                  }],
                },
              }],
            }),
          });
        });

        const b32 = makeBook("q32_mgr", "章節管理測試書Q32", [0, 1]);
        b32.chapters[0].coveragePercent = 70;
        b32.chapters[0].coverageMissingCount = 1;
        b32.chapters[0].omittedCount = 2;
        b32.chapters[1].coveragePercent = 82;
        b32.chapters[1].coverageMissingCount = 1;
        const chs = makeChapters([b32]);
        chs["q32_mgr__0"].posts = [{ id: "q32_p0", author: "AI", handle: "@ai", text: "第 0 章原有貼文" }];
        chs["q32_mgr__0"].coverageAudit = {
          percent: 70, summary: "缺一項", checkedAt: Date.now(),
          missingDetails: [{ page: "P.1", topic: "缺漏考點0", detail: "Ch0 遺漏細節內容" }],
        };
        chs["q32_mgr__0"].omittedNotes = ["Ch0 主動略過項目A", "Ch0 主動略過項目B"];
        chs["q32_mgr__1"].posts = [{ id: "q32_p1", author: "AI", handle: "@ai", text: "第 1 章原有貼文" }];
        chs["q32_mgr__1"].coverageAudit = {
          percent: 82, summary: "缺一項", checkedAt: Date.now(),
          supplementedAt: Date.now() - 5000, supplementedCount: 1,
          missingDetails: [{ page: "P.2", topic: "缺漏考點1", detail: "Ch1 遺漏細節內容" }],
        };
        chs["q32_mgr__1"].omittedNotes = [];

        await seedDevice(page, url, {
          books: [b32],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "1", xstudy_gemini_api_key: "AIzaFakeQ32Key" },
          profile: { currentBookId: "q32_mgr", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.tab-btn[data-action="switch-tab"][data-tab="chapters"]', { state: "visible", timeout: 8000 });
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();

        // 1) 點擊「章節管理」開啟彈窗並切至「覆蓋率與補遺」分頁
        await page.waitForSelector('button[data-action="open-chapter-resplit"]', { state: "visible", timeout: 5000 });
        await page.locator('button[data-action="open-chapter-resplit"]').click();
        await page.waitForSelector('#chapter-adjust-modal:not(.hidden)', { state: "visible", timeout: 5000 });
        await page.locator('button[data-action="ch-mgr-tab"][data-tab="coverage"]').click();

        // 2) 原地展開 Ch0，確認肉眼可見 2 項「主動略過」文字且仍在同彈窗內
        await page.locator('button[data-action="cov-mgr-expand"][data-ch="0"]').click();
        const detailTxt = (await page.locator('[data-cov-detail="0"]').textContent()) || "";
        assert(detailTxt.includes("Ch0 主動略過項目A") && detailTxt.includes("Ch0 主動略過項目B"), "原地展開須顯示 2 項主動略過內容，實際=" + detailTxt);
        assert.strictEqual(await page.locator("#chapter-adjust-modal:not(.hidden)").count(), 1, "展開明細不得離開章節管理彈窗");

        // 3) 驗證 Ch0 預設已勾選補遺、Ch1（已補遺過）預設未勾選且顯示「已補遺」標記
        assert.strictEqual(await page.locator('input[data-action="cov-mgr-sup-check"][data-ch="0"]').isChecked(), true, "Ch0 未補遺且有缺漏預設應勾選");
        assert.strictEqual(await page.locator('input[data-action="cov-mgr-sup-check"][data-ch="1"]').isChecked(), false, "Ch1 已補遺預設不得勾選");
        assert(((await page.locator('[data-cov-row="1"]').textContent()) || "").includes("已補遺"), "Ch1 須顯示「已補遺」徽章");

        // 4) 勾選 Ch0「含略過」與 Ch1 補遺 -> 排入補遺佇列 -> 立刻關閉彈窗回主頁
        await page.locator('input[data-action="cov-mgr-omit-check"][data-ch="0"]').check();
        await page.locator('input[data-action="cov-mgr-sup-check"][data-ch="1"]').check();
        await page.locator('button[data-action="cov-mgr-enqueue-sup"]').click();
        await closeModalIfOpen(page, "chapter-adjust-modal");
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="recommend"]').first().click();

        // 等待兩章背景循序補遺完成，驗證全程未自動彈出 #custom-dialog 且補出的貼文含 threads
        await pollUntil(async () => {
          const snap = await readIdb(page);
          const c0 = snap.chapters && snap.chapters["q32_mgr__0"];
          const c1 = snap.chapters && snap.chapters["q32_mgr__1"];
          return c0 && c1 && c0.posts.length >= 2 && c1.posts.length >= 2;
        }, 8000, "等待兩章背景補遺完成");
        assert.strictEqual(await page.locator("#custom-dialog:not(.hidden)").count(), 0, "背景補遺完成後不得在主頁自動彈出 #custom-dialog");
        assert.strictEqual(supCalls, 2, "兩章補遺須各呼叫 1 次 Gemini，實際=" + supCalls);
        const snapDone = await readIdb(page);
        const supPost0 = snapDone.chapters["q32_mgr__0"].posts.find((p) => p.isCoverageSupplement);
        assert(supPost0 && Array.isArray(supPost0.threads) && supPost0.threads.length >= 1, "補出貼文須帶至少 1 則深度解析 threads");

        // 5) 開啟單章覆蓋率明細對話框：驗證右上角 ✕、已補遺 btn-ghost、點灰區自動關閉
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();
        await page.waitForSelector('button[data-action="view-ch-coverage"][data-book-id="q32_mgr"][data-ch="1"]', { state: "visible", timeout: 5000 });
        await page.locator('button[data-action="view-ch-coverage"][data-book-id="q32_mgr"][data-ch="1"]').click();
        await page.waitForSelector('#custom-dialog:not(.hidden)', { state: "visible", timeout: 5000 });
        await page.waitForSelector('#custom-dialog .dialog-close-x[data-action="close-dialog"]', { state: "visible", timeout: 3000 });
        const supBtnClass = (await page.locator('#custom-dialog button[data-action="gen-cov-supplement"]').getAttribute("class")) || "";
        assert(supBtnClass.includes("btn-ghost"), "已補遺章節按鈕須為 btn-ghost 弱化樣式，實際=" + supBtnClass);

        // 點擊 #custom-dialog 外部灰區左上角 (8, 8) 自動關閉
        await page.mouse.click(8, 8);
        await page.waitForSelector("#custom-dialog", { state: "hidden", timeout: 3000 });

        // 6) 畫面健康體檢
        await assertPageHealthy(page);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q33",
    name: "燈箱多圖並排滑動軌道、獨立圖說、過濾放大核對廢話與移除系統 P.X 膠囊",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
        const mkSvg = (color, label) =>
          "data:image/svg+xml;utf8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="${color}"/><text x="50%" y="50%" fill="#fff" font-size="36" text-anchor="middle">${label}</text></svg>`);
        const img10 = mkSvg("#1d9bf0", "IMG10");
        const img11 = mkSvg("#10b981", "IMG11");

        const b = makeBook("q33_b", "並排燈箱測試書", [0]);
        const chs = makeChapters([b]);
        chs["q33_b__0"].pageImages = { "10": img10, "11": img11 };
        chs["q33_b__0"].posts = [
          {
            id: "q33_multi",
            author: "AI 助教",
            handle: "@ai",
            sourcePage: 10,
            sourcePages: [10, 11],
            needsImage: true,
            imageCaption: "總覽標題",
            imageGuides: [
              { page: 10, caption: "甲圖專屬標題", guide: "圖說甲：專屬第一張解析。圖中細部箭頭請點開大圖核對。" },
              { page: 11, caption: "乙圖專屬標題", guide: "圖說乙：專屬第二張解析。" },
            ],
            text: "雙圖對照說明貼文。",
          },
        ];

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q33_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-action="open-lightbox"][data-id="q33_multi"][data-page="10"]', { state: "visible", timeout: 8000 });

        // 1) 主頁預覽卡片上不得存在 .media-page-badge
        assert.strictEqual(await page.locator(".media-page-badge").count(), 0, "主頁多圖預覽不得存在 .media-page-badge 黑色頁碼膠囊");

        // 2) 開啟燈箱驗證頂部列去 P.10、第 1 張獨立圖說與廢話過濾
        await page.locator('[data-action="open-lightbox"][data-id="q33_multi"][data-page="10"]').click();
        await page.waitForSelector("#lightbox-modal:not(.hidden)", { state: "visible", timeout: 5000 });

        const top0 = (await page.locator(".lightbox-top").textContent()) || "";
        assert(top0.includes("1 / 2") && top0.includes("甲圖專屬標題"), "頂部列須顯示 1 / 2 與甲圖專屬標題，實際=" + top0);
        assert(!top0.includes("P.10"), "頂部列不得顯示系統頁碼 P.10，實際=" + top0);

        const guide0 = (await page.locator("#lightbox-img-guide").textContent()) || "";
        assert(guide0.includes("圖說甲：專屬第一張解析"), "第 1 張圖說區須顯示圖說甲，實際=" + guide0);
        assert(!guide0.includes("請點開大圖核對"), "第 1 張圖說區不得殘留「請點開大圖核對」廢話，實際=" + guide0);
        assert(!guide0.includes("圖說乙：專屬第二張解析"), "第 1 張面板內不得混入第 2 張圖說");

        // 3) 驗證 .lb-carousel-track 內 2 張 .lb-slide 真正並排存在
        const layout = await page.evaluate(() => {
          const slides = Array.from(document.querySelectorAll(".lb-carousel-track .lb-slide"));
          if (slides.length < 2) return { count: slides.length };
          const r0 = slides[0].getBoundingClientRect();
          const r1 = slides[1].getBoundingClientRect();
          return { count: slides.length, dx: Math.round(r1.x - r0.x), width: Math.round(r0.width) };
        });
        assert.strictEqual(layout.count, 2, "軌道內須有 2 張並排 .lb-slide");
        assert(Math.abs(layout.dx - layout.width) <= 4, "第 2 張 slide 須緊貼於第 1 張右側，實際=" + JSON.stringify(layout));

        // 4) 左滑手勢跟手位移並切至第 2 張
        const midTransform = await page.evaluate(() => {
          const st = document.querySelector(".lightbox-stage");
          const tr = document.getElementById("lb-carousel-track");
          if (!st || !tr) return "";
          const mkT = (x, y) => new Touch({ identifier: 1, target: st, clientX: x, clientY: y, pageX: x, pageY: y });
          st.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [mkT(260, 300)], changedTouches: [mkT(260, 300)] }));
          st.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, cancelable: true, touches: [mkT(160, 300)], changedTouches: [mkT(160, 300)] }));
          const tDuring = tr.style.transform;
          st.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], changedTouches: [mkT(160, 300)] }));
          return tDuring;
        });
        assert(midTransform.includes("-100px") || midTransform.includes("calc("), "左滑過程軌道須跟手位移，實際=" + midTransform);

        await page.waitForTimeout(320);
        const top1 = (await page.locator(".lightbox-top").textContent()) || "";
        assert(top1.includes("2 / 2") && top1.includes("乙圖專屬標題"), "切至第 2 張頂部須顯示 2 / 2 與乙圖專屬標題，實際=" + top1);
        assert(!top1.includes("P.11"), "頂部列不得顯示系統頁碼 P.11，實際=" + top1);
        const guide1 = (await page.locator("#lightbox-img-guide").textContent()) || "";
        assert(guide1.includes("圖說乙：專屬第二張解析"), "第 2 張圖說須正確切換，實際=" + guide1);

        // 5) 縮放後左右滑不得誤切圖
        await page.evaluate(() => {
          const st = document.querySelector(".lightbox-stage");
          if (!st) return;
          st.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true }));
          st.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true }));
          const mkT = (x, y) => new Touch({ identifier: 1, target: st, clientX: x, clientY: y, pageX: x, pageY: y });
          st.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [mkT(100, 300)], changedTouches: [mkT(100, 300)] }));
          st.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, cancelable: true, touches: [mkT(280, 300)], changedTouches: [mkT(280, 300)] }));
          st.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], changedTouches: [mkT(280, 300)] }));
        });
        await page.waitForTimeout(150);
        const topAfterZoomPan = (await page.locator(".lightbox-top").textContent()) || "";
        assert(topAfterZoomPan.includes("2 / 2"), "縮放狀態平移不得誤切圖，實際=" + topAfterZoomPan);

        // 5B) 關閉燈箱後重開多圖貼文，真實點擊頂部「下一張」按鈕驗證無舊閉包並平滑切到 2 / 2
        await page.keyboard.press("Escape");
        await page.waitForSelector("#lightbox-modal", { state: "hidden", timeout: 3000 });
        await page.locator('[data-action="open-lightbox"][data-id="q33_multi"][data-page="10"]').click();
        await page.waitForSelector("#lightbox-modal:not(.hidden)", { state: "visible", timeout: 5000 });
        await page.locator('[data-lb-nav="next"]').click();
        await page.waitForTimeout(320);
        const topAfterBtn = (await page.locator(".lightbox-top").textContent()) || "";
        assert(topAfterBtn.includes("2 / 2") && topAfterBtn.includes("乙圖專屬標題"), "重開後點下一張鈕須切至 2 / 2 與乙圖專屬標題，實際=" + topAfterBtn);
        const guideAfterBtn = (await page.locator("#lightbox-img-guide").textContent()) || "";
        assert(guideAfterBtn.includes("圖說乙：專屬第二張解析"), "重開後點下一張鈕須顯示第 2 張獨立圖說，實際=" + guideAfterBtn);

        // 6) 畫面健康體檢
        await assertPageHealthy(page);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q34",
    name: "同圖多用獨立圖說＋書本編輯頁碼手動偏移（持久化與章節頁／燈箱顯示 p.102）",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
        const mkSvg = (color, label) =>
          "data:image/svg+xml;utf8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="${color}"/><text x="50%" y="50%" fill="#fff" font-size="36" text-anchor="middle">${label}</text></svg>`);
        const sharedImg = mkSvg("#1d9bf0", "PAGE2");

        const b = makeBook("q34_b", "編輯頁碼測試書", [0, 1]);
        b.chapters[0].startPage = 1;
        b.chapters[0].endPage = 3;
        b.chapters[1].startPage = 4;
        b.chapters[1].endPage = 6;
        const chs = makeChapters([b]);
        chs["q34_b__0"].pageImages = { "2": sharedImg };
        chs["q34_b__0"].posts = [
          {
            id: "q34_pA",
            author: "AI 甲",
            handle: "@ai",
            sourcePage: 2,
            sourcePages: [2],
            needsImage: true,
            imageCaption: "甲圖標題",
            imageGuides: [{ page: 2, caption: "甲圖標題", guide: "共用第 2 頁但聚焦甲考點" }],
            text: "第一則引用第 2 頁綜合圖。",
          },
          {
            id: "q34_pB",
            author: "AI 乙",
            handle: "@ai",
            sourcePage: 2,
            sourcePages: [2],
            needsImage: true,
            imageCaption: "乙圖標題",
            imageGuides: [{ page: 2, caption: "乙圖標題", guide: "共用第 2 頁但聚焦乙考點" }],
            text: "第二則引用同一張第 2 頁綜合圖。",
          },
        ];
        chs["q34_b__1"].posts = [{ id: "q34_pC", author: "AI", handle: "@ai", text: "第二章內容" }];

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q34_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-action="open-lightbox"][data-id="q34_pA"]', { state: "visible", timeout: 8000 });

        // 1) 未設定編輯頁碼：兩則共用第 2 頁圖的貼文皆可開啟燈箱、顯示各自圖說，且不出現 P.2 / p.2
        await page.locator('[data-action="open-lightbox"][data-id="q34_pA"]').click();
        await page.waitForSelector("#lightbox-modal:not(.hidden)", { state: "visible", timeout: 4000 });
        const topA0 = (await page.locator(".lightbox-top").textContent()) || "";
        const guideA0 = (await page.locator("#lightbox-img-guide").textContent()) || "";
        assert(!topA0.includes("P.2") && !topA0.includes("p.2"), "未設編輯頁碼時頂部不得出現 P.2/p.2，實際=" + topA0);
        assert(guideA0.includes("聚焦甲考點"), "貼文甲須顯示專屬圖說，實際=" + guideA0);
        await page.keyboard.press("Escape");
        await page.waitForSelector("#lightbox-modal", { state: "hidden", timeout: 3000 });

        await page.locator('[data-action="open-lightbox"][data-id="q34_pB"]').click();
        await page.waitForSelector("#lightbox-modal:not(.hidden)", { state: "visible", timeout: 4000 });
        const guideB0 = (await page.locator("#lightbox-img-guide").textContent()) || "";
        assert(guideB0.includes("聚焦乙考點"), "貼文乙須顯示專屬圖說（同圖多用），實際=" + guideB0);
        await page.keyboard.press("Escape");
        await page.waitForSelector("#lightbox-modal", { state: "hidden", timeout: 3000 });

        // 2) 前往章節頁 -> 章節管理 -> 設定 PDF 第 1 頁 = 書本第 101 頁 -> 套用
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(120);
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();
        await page.waitForSelector('button[data-action="open-chapter-resplit"]', { state: "visible", timeout: 5000 });
        await page.locator('button[data-action="open-chapter-resplit"]').click();
        await page.waitForSelector("#book-page-offset-pdf-x", { state: "visible", timeout: 5000 });
        await page.locator("#book-page-offset-pdf-x").fill("1");
        await page.locator("#book-page-offset-book-y").fill("101");
        await page.locator('button[data-action="apply-book-page-offset"]').click();
        await page.waitForFunction(() => {
          const w = document.getElementById("toast-wrap");
          return !!(w && w.textContent && w.textContent.includes("p.101"));
        }, null, { timeout: 4000 });
        await closeModalIfOpen(page, "chapter-adjust-modal");

        const chListTxt = (await page.locator("#feed-container").textContent()) || "";
        assert(chListTxt.includes("p.101-103") && chListTxt.includes("p.104-106"), "章節列表須更新為 p.101-103 與 p.104-106，實際=" + chListTxt);

        // 重整頁面驗證持久化保留
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector('.tab-btn[data-action="switch-tab"][data-tab="chapters"]', { state: "visible", timeout: 8000 });
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="chapters"]').first().click();
        await page.waitForTimeout(200);
        const chListReloaded = (await page.locator("#feed-container").textContent()) || "";
        assert(chListReloaded.includes("p.101-103") && chListReloaded.includes("p.104-106"), "重整後仍須持久保留 p.101-103 / p.104-106");

        // 3) 回主頁開第 2 頁附圖燈箱 -> 頂部列須顯示 p.102
        await page.locator('.tab-btn[data-action="switch-tab"][data-tab="recommend"]').first().click();
        await page.waitForSelector('[data-action="open-lightbox"][data-id="q34_pA"]', { state: "visible", timeout: 5000 });
        await page.locator('[data-action="open-lightbox"][data-id="q34_pA"]').click();
        await page.waitForSelector("#lightbox-modal:not(.hidden)", { state: "visible", timeout: 4000 });
        const topA1 = (await page.locator(".lightbox-top").textContent()) || "";
        assert(topA1.includes("p.102"), "設定偏移後第 2 頁燈箱頂部須顯示 p.102，實際=" + topA1);

        // 4) 畫面健康體檢
        await assertPageHealthy(page);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q35",
    name: "教材庫精簡＋最近閱讀相對時間與移出＋閱讀中不黏字＋Toast去重與通知紀錄＋除錯報告匯流",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
        const now = Date.now();
        const bA = makeBook("q35_a", "教材A最近十分鐘", [0, 1]);
        const bB = makeBook("q35_b", "教材B最近三小時", [0, 1]);
        bA.lastReadAt = now - 10 * 60 * 1000;
        bB.lastReadAt = now - 3 * 3600 * 1000;
        bA.chapters[1].status = "pending";
        bB.chapters[1].status = "pending";
        const chs = makeChapters([bA, bB]);
        chs["q35_a__0"].posts = [{ id: "q35_p0", author: "AI", handle: "@ai", text: "A 貼文" }];
        chs["q35_b__0"].posts = [{ id: "q35_p1", author: "AI", handle: "@ai", text: "B 貼文" }];

        await seedDevice(page, url, {
          books: [bA, bB],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "0", xstudy_gemini_api_key: "AIzaSecretQ35Key99999999" },
          profile: { currentBookId: "q35_a", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.nav-item[data-action="open-library"]', { state: "visible", timeout: 8000 });

        // 1) 開啟書櫃：驗證預設停在最近閱讀分頁、移除兩類生成鈕、「閱讀中」間距、排序與清除
        await openLibrary(page);
        await page.waitForSelector('#lib-folder-bar .folder-pill.active[data-fid="__recent__"]', { state: "visible", timeout: 5000 });
        assert.strictEqual(await page.locator('#library-modal [data-action="lib-gen-all"]').count(), 0, "書櫃不得存在 lib-gen-all 按鈕");
        assert.strictEqual(await page.locator('#library-list .book-card [data-action="lib-gen"]').count(), 0, "書卡不得存在 lib-gen 按鈕");

        const badgeMargin = await page.evaluate(() => {
          const badge = document.querySelector(".x-list-cur");
          return badge ? parseFloat(getComputedStyle(badge).marginLeft) : 0;
        });
        assert(badgeMargin >= 4, "「閱讀中」標籤 margin-left 須 >= 4px 不黏字，實際=" + badgeMargin);

        const recentOrder = await page.evaluate(() => {
          return Array.from(document.querySelectorAll("#library-list .book-card")).map((el) => el.textContent || "");
        });
        assert.strictEqual(recentOrder.length, 2, "最近閱讀須顯示 2 本書");
        assert(recentOrder[0].includes("教材A") && recentOrder[0].includes("10 分鐘前"), "第 1 筆須為教材A 10 分鐘前，實際=" + recentOrder[0]);
        assert(recentOrder[1].includes("教材B") && recentOrder[1].includes("3 小時前"), "第 2 筆須為教材B 3 小時前，實際=" + recentOrder[1]);

        // 一鍵清除最近閱讀 -> 清空最近閱讀分頁，但全部教材仍完整保留
        await page.locator('button[data-action="clear-recent-reads"]').click();
        await page.waitForSelector("#custom-dialog:not(.hidden)", { timeout: 4000 });
        await page.locator('#custom-dialog button[data-action="confirm-clear-recent-reads"]').click();
        await page.waitForSelector("#custom-dialog", { state: "hidden", timeout: 4000 });
        assert.strictEqual(await page.locator("#library-list .book-card").count(), 0, "清除後最近閱讀應清空");
        await page.locator('#lib-folder-bar .folder-pill[data-fid="all"]').click();
        assert.strictEqual(await page.locator('#library-list .book-card[data-book-id="q35_b"]').count(), 1, "清除最近閱讀不得刪除全部教材內的教材B");
        await closeModalIfOpen(page, "library-modal");

        // 2) 同文連噴錯誤 Toast 不重複堆疊 + 通知紀錄與除錯報告驗證
        const toastStats = await page.evaluate(() => {
          const uk = window.XStudy && window.XStudy.uiKit;
          uk.showToast("雲端連線錯誤測試Q35", { force: true });
          uk.showToast("雲端連線錯誤測試Q35", { force: true });
          uk.showToast("雲端連線錯誤測試Q35", { force: true });
          return {
            domCount: document.querySelectorAll("#toast-wrap .toast-item").length,
            report: typeof window.buildDebugReportText === "function" ? window.buildDebugReportText() : "",
          };
        });
        assert.strictEqual(toastStats.domCount, 1, "同文連噴不得堆疊重複 .toast-item DOM，實際=" + toastStats.domCount);
        assert(toastStats.report.includes("雲端連線錯誤測試Q35"), "除錯報告須包含業務錯誤 Toast");
        assert(toastStats.report.includes("Recent Toast History"), "除錯報告須包含 Recent Toast History");
        assert(!toastStats.report.includes("AIzaSecretQ35Key99999999"), "除錯報告不得洩露完整 API Key");

        // 開啟「設定 -> 佇列」確認近期通知紀錄可見時間戳與該錯誤訊息
        await openSettings(page, "queue");
        const qPanelTxt = (await page.locator("#stab-queue").textContent()) || "";
        assert(qPanelTxt.includes("近期通知紀錄") && qPanelTxt.includes("雲端連線錯誤測試Q35"), "設定->佇列須肉眼可見近期通知紀錄與錯誤訊息");
        await closeModalIfOpen(page, "settings-modal");

        // 3) 任務卡 10A：上傳預覽卡精簡 + 長按書名 >550ms 改名（防折疊、攔截 contextmenu、含點書名 Bio.Ch1）
        await page.locator('[data-action="open-upload"]').first().click();
        await page.waitForSelector("#upload-modal:not(.hidden)", { timeout: 5000 });
        const [fcQ35] = await Promise.all([
          page.waitForEvent("filechooser"),
          page.locator("#upload-dropzone").click(),
        ]);
        await fcQ35.setFiles([{
          name: "q35_staged_raw.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("第1章 基礎概念說明\n" + "這是模擬教材教學內容與推導範例。".repeat(25) + "\n\n第2章 進階概念說明\n" + "這是第二章的詳細分析與例題。".repeat(25), "utf8"),
        }]);
        await page.waitForSelector('#upload-staged-area .step-card[data-staged-card="0"]', { state: "visible", timeout: 10000 });
        assert.strictEqual(await page.locator("#upload-staged-area .ch-preview-item").count(), 0, "上傳預覽卡不應顯示 .ch-preview-item");
        await page.locator('#upload-staged-area input[data-action="change-staged-chapter-count"][data-sidx="0"]').waitFor({ state: "visible", timeout: 4000 });

        // 驗證 contextmenu 被攔截
        const ctxPrevented = await page.evaluate(() => {
          const el = document.querySelector('[data-staged-title-idx="0"]');
          if (!el) return false;
          const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
          el.dispatchEvent(ev);
          return ev.defaultPrevented;
        });
        assert.strictEqual(ctxPrevented, true, "長按書名區域須攔截 contextmenu");

        // 真實指標長按 >550ms
        const titleEl = page.locator('[data-staged-title-idx="0"]');
        const tBox = await titleEl.boundingBox();
        assert(tBox && tBox.width > 0 && tBox.height > 0, "書名元素須有可視面積");
        await page.mouse.move(tBox.x + tBox.width / 2, tBox.y + tBox.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(580);
        await page.mouse.up();
        await page.waitForSelector("#custom-dialog:not(.hidden)", { timeout: 4000 });
        assert(await page.locator('#upload-staged-area input[data-action="change-staged-chapter-count"][data-sidx="0"]').isVisible(), "長按改名鬆手後卡片須維持展開不誤折疊");

        // 輸入含點書名 Bio.Ch1 並確認
        await page.locator("#dlg-book-title").fill("Bio.Ch1");
        await page.locator('#custom-dialog button[data-action="confirm-rename-staged"]').click();
        await page.waitForSelector("#custom-dialog", { state: "hidden", timeout: 4000 });
        const renamedTitle = ((await page.locator('[data-staged-title-idx="0"]').textContent()) || "").trim();
        assert.strictEqual(renamedTitle, "Bio.Ch1", "確認改名後卡片書名須即時變為 Bio.Ch1，實際=" + renamedTitle);
        await closeModalIfOpen(page, "upload-modal");
        await closeModalIfOpen(page, "library-modal");

        // 4) 任務卡 10A：書內切換章節更新 lastReadAt 且最近閱讀列可見該書
        const beforeSwitchSnap = await readIdb(page);
        const beforeTs = (beforeSwitchSnap.books.find((x) => x.id === "q35_a") || {}).lastReadAt || 0;
        await page.waitForSelector('.quick-ch-select[data-action="jump-chapter-select"]', { state: "visible", timeout: 5000 });
        await page.waitForTimeout(50);
        await page.locator('.quick-ch-select[data-action="jump-chapter-select"]').selectOption("1");
        await page.waitForTimeout(250);
        const afterSwitchSnap = await readIdb(page);
        const afterTs = (afterSwitchSnap.books.find((x) => x.id === "q35_a") || {}).lastReadAt || 0;
        assert(afterTs > beforeTs, "切換章節後目標書 lastReadAt 須遞增: before=" + beforeTs + " after=" + afterTs);

        await openLibrary(page);
        await page.waitForSelector('#lib-folder-bar .folder-pill.active[data-fid="__recent__"]', { state: "visible", timeout: 5000 });
        const recentTxtAfter = (await page.locator("#library-list").textContent()) || "";
        assert(recentTxtAfter.includes("教材A最近十分鐘"), "教材庫最近閱讀分頁須可見教材A");
        await closeModalIfOpen(page, "library-modal");

        // 5) 畫面健康體檢
        await assertPageHealthy(page);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q36",
    name: "跨章參照取圖冷啟動預熱、零重複拷貝與編輯頁碼燈箱 p.102 顯示",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
        const mkSvg = (color, label) =>
          "data:image/svg+xml;utf8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="${color}"/><text x="50%" y="50%" fill="#fff" font-size="36" text-anchor="middle">${label}</text></svg>`);
        const ch0Img2 = mkSvg("#1d9bf0", "CH0_P2");

        const b = makeBook("q36_b", "跨章參照測試書", [0, 1, 2]);
        b.pageOffset = 100;
        b.chapters[0].startPage = 1; b.chapters[0].endPage = 3;
        b.chapters[1].startPage = 4; b.chapters[1].endPage = 9;
        b.chapters[2].startPage = 10; b.chapters[2].endPage = 12;
        const chs = makeChapters([b]);
        chs["q36_b__0"].pageImages = { "2": ch0Img2 };
        chs["q36_b__0"].posts = [{ id: "q36_p0", author: "AI", handle: "@ai", text: "第 0 章內容" }];
        chs["q36_b__1"].posts = [{ id: "q36_p1", author: "AI", handle: "@ai", text: "第 1 章內容" }];
        chs["q36_b__2"].pageImages = {};
        chs["q36_b__2"].posts = [
          {
            id: "q36_p2",
            author: "AI",
            handle: "@ai",
            sourcePage: 2,
            sourcePages: [2],
            needsImage: true,
            imageCaption: "前章機制總圖",
            imageGuides: [{ page: 2, caption: "前章機制總圖", guide: "此為跨章參照之 P.2 反應路徑。" }],
            text: "本節延續前章反應路徑，請對照前章機制總圖。",
          },
        ];

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "1" },
          profile: { currentBookId: "q36_b", selectedChapterIdx: 2 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="q36_p2"] img.media-img', { state: "visible", timeout: 8000 });

        const imgInfo = await page.evaluate(() => {
          const img = document.querySelector('article.tweet-card[data-post-id="q36_p2"] img.media-img');
          return {
            ok: !!(img && img.complete && img.naturalWidth > 0),
            w: img ? img.naturalWidth : 0,
          };
        });
        assert.strictEqual(imgInfo.ok, true, "冷啟動直開 Ch2 須直接渲染跨章 P.2 附圖且 naturalWidth > 0，實際=" + JSON.stringify(imgInfo));

        // 確認 Ch2 IndexedDB 未重複拷貝塞入 P.2 圖片
        const snap = await readIdb(page);
        const ch2Imgs = (snap.chapters["q36_b__2"] && snap.chapters["q36_b__2"].pageImages) || {};
        assert.strictEqual(ch2Imgs["2"], undefined, "Ch2 本身不得重複拷貝儲存跨章 P.2 圖片");

        // 點擊跨章附圖開燈箱，驗證頂部顯示 p.102 — 前章機制總圖 與圖說
        await page.locator('article.tweet-card[data-post-id="q36_p2"] [data-action="open-lightbox"]').click();
        await page.waitForSelector("#lightbox-modal:not(.hidden)", { state: "visible", timeout: 5000 });
        const topTxt = (await page.locator(".lightbox-top").textContent()) || "";
        const guideTxt = (await page.locator("#lightbox-img-guide").textContent()) || "";
        assert(topTxt.includes("p.102") && topTxt.includes("前章機制總圖"), "燈箱頂部須顯示 p.102 — 前章機制總圖，實際=" + topTxt);
        assert(guideTxt.includes("此為跨章參照之 P.2 反應路徑"), "燈箱圖說須顯示跨章圖說，實際=" + guideTxt);

        await assertPageHealthy(page);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },
  {
    id: "Q37",
    name: "本機 PDF 金庫（補綁／快取清理）與燈箱視口局部向量重繪活路徑",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
        const mockPdfJsStub = `
          (function () {
            window.pdfjsLib = {
              GlobalWorkerOptions: {},
              OPS: {},
              getDocument: function (cfg) {
                return {
                  promise: Promise.resolve({
                    numPages: 2,
                    destroy: function () {},
                    getPage: async function (p) {
                      return {
                        getViewport: function (opts) {
                          const s = (opts && opts.scale) || 1;
                          return { width: 600 * s, height: 400 * s, scale: s };
                        },
                        render: function (params) {
                          const ctx = params && params.canvasContext;
                          if (ctx && ctx.fillRect) {
                            ctx.fillStyle = "#1d9bf0";
                            ctx.fillRect(0, 0, 20, 20);
                          }
                          return {
                            cancel: function () {},
                            promise: Promise.resolve(),
                          };
                        },
                      };
                    },
                  }),
                };
              },
            };
          })();
        `;
        await page.route("**/*pdf.min.js*", (route) =>
          route.fulfill({ status: 200, contentType: "application/javascript", body: mockPdfJsStub })
        );
        await page.addInitScript(mockPdfJsStub);

        const svgImg =
          "data:image/svg+xml;utf8," +
          encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#111"/><text x="50%" y="50%" fill="#fff" font-size="36" text-anchor="middle">VECTOR_TEST</text></svg>');
        const b = makeBook("q37_b", "向量高清專書", [0]);
        b.chapters[0].startPage = 1;
        b.chapters[0].endPage = 2;
        b.chapters[0].visualPages = [1];
        b.chapters[0].scannedPages = [];
        const chs = makeChapters([b]);
        chs["q37_b__0"].pageImages = { "1": svgImg };
        chs["q37_b__0"].posts = [{
          id: "q37_p0",
          author: "AI",
          handle: "@ai",
          sourcePage: 1,
          sourcePages: [1],
          needsImage: true,
          imageCaption: "向量機制圖",
          imageGuides: [{ page: 1, caption: "向量機制圖", guide: "測試放大向量高清疊層。" }],
          text: "點擊放大超過 1.6x 應顯示向量高清。",
        }];

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "0" },
          profile: { currentBookId: "q37_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="q37_p0"]', { state: "visible", timeout: 8000 });

        // 1) 進章節管理補綁原 PDF
        await page.locator('.tab-btn[data-tab="chapters"]').click();
        await page.locator('button[data-action="open-chapter-resplit"]').first().waitFor({ state: "visible", timeout: 5000 });
        await page.locator('button[data-action="open-chapter-resplit"]').first().click();
        await page.waitForSelector("#chapter-adjust-modal:not(.hidden)", { timeout: 5000 });
        await page.locator('#ch-mgr-pdf-btn').waitFor({ state: "visible", timeout: 4000 });
        const [fcPdf] = await Promise.all([
          page.waitForEvent("filechooser"),
          page.locator("#ch-mgr-pdf-btn").click(),
        ]);
        await fcPdf.setFiles([{
          name: "q37_vector.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from("%PDF-1.4\n%TITLE:Q37Vec\n%%EOF"),
        }]);
        await page.waitForFunction(() => {
          const el = document.getElementById("ch-mgr-pdf-status");
          return el && el.textContent && el.textContent.includes("向量高清已就緒");
        }, null, { timeout: 6000 });
        assert.strictEqual(((await page.locator("#ch-mgr-pdf-btn").textContent()) || "").trim(), "更換原 PDF");
        await closeModalIfOpen(page, "chapter-adjust-modal");

        // 2) 回首頁開燈箱，以 wheel 放大至 >= 2.0x 驗證向量疊層與狀態膠囊
        await page.locator('.tab-btn[data-tab="recommend"]').click();
        await page.waitForSelector('article.tweet-card[data-post-id="q37_p0"] [data-action="open-lightbox"]', { state: "visible", timeout: 5000 });
        await page.locator('article.tweet-card[data-post-id="q37_p0"] [data-action="open-lightbox"]').first().click();
        await page.waitForSelector("#lightbox-modal:not(.hidden)", { timeout: 5000 });

        const stageBox = await page.locator(".lightbox-stage").boundingBox();
        assert(stageBox && stageBox.width > 0, "lightbox-stage 須有可視區域");
        await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2);
        for (let i = 0; i < 6; i++) {
          await page.mouse.wheel(0, -120);
        }
        await page.waitForFunction(() => {
          const cv = document.querySelector(".lb-slide .lb-vector-overlay");
          const st = document.getElementById("lb-vector-status");
          return cv && getComputedStyle(cv).opacity === "1" && cv.width > 0 && cv.height > 0 && st && st.textContent.includes("向量高清");
        }, null, { timeout: 4000 });

        const vecMetrics = await page.evaluate(() => {
          const cv = document.querySelector(".lb-slide .lb-vector-overlay");
          return { w: cv ? cv.width : 0, h: cv ? cv.height : 0, op: cv ? getComputedStyle(cv).opacity : "" };
        });
        assert(vecMetrics.w <= 4096 && vecMetrics.h <= 4096 && vecMetrics.w * vecMetrics.h <= 6000000, "canvas 須嚴守安全上限: " + JSON.stringify(vecMetrics));

        // 縮小回 1x 驗證疊層立即隱藏
        for (let i = 0; i < 10; i++) {
          await page.mouse.wheel(0, 120);
        }
        await page.waitForFunction(() => {
          const cv = document.querySelector(".lb-slide .lb-vector-overlay");
          return cv && getComputedStyle(cv).opacity === "0";
        }, null, { timeout: 2000 });
        await page.keyboard.press("Escape");
        await page.waitForSelector("#lightbox-modal", { state: "hidden", timeout: 4000 });

        // 3) 進設定 -> 雲端與備份 (#stab-cloud) 驗證 #pdf-vault-card 可見且顯示「1 本」-> 清除並確認 -> 歸零且教材完好
        await openSettings(page, "cloud");
        await page.locator("#pdf-vault-card").waitFor({ state: "visible", timeout: 4000 });
        assert.strictEqual(await page.locator("#pdf-vault-card").isVisible(), true, "#pdf-vault-card 須真實可見");
        await page.waitForFunction(() => {
          const el = document.getElementById("pdf-vault-stats");
          return el && el.textContent && el.textContent.includes("1 本");
        }, null, { timeout: 4000 });
        await page.locator('#stab-cloud button[data-action="clear-pdf-vault"]').click();
        await page.waitForSelector("#custom-dialog:not(.hidden)", { timeout: 4000 });
        await page.locator('#custom-dialog button[data-action="confirm-clear-pdf-vault"]').click();
        await page.waitForSelector("#custom-dialog", { state: "hidden", timeout: 4000 });
        await page.waitForFunction(() => {
          const el = document.getElementById("pdf-vault-stats");
          return el && el.textContent && el.textContent.includes("0 本");
        }, null, { timeout: 4000 });
        await closeModalIfOpen(page, "settings-modal");

        const snapAfter = await readIdb(page);
        assert.strictEqual(snapAfter.books.some((x) => x.id === "q37_b"), true, "清除 PDF 快取不得影響既有教材");
        assert.strictEqual((snapAfter.chapters.q37_b__0.posts || []).length, 1, "清除 PDF 快取不得影響既有貼文");

        await assertPageHealthy(page);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },

  {
    id: "Q38",
    name: "章節管理頂部分頁零裁切、重繪維持捲動位置與貼文無裸露 Markdown 符號",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
        const books = [{
          id: "q38_b",
          title: "章節管理捲動測試書",
          folderId: "",
          imageMode: "none",
          totalPages: 40,
          chapters: Array.from({ length: 16 }, (_, i) => ({
            index: i,
            title: "第 " + (i + 1) + " 章：測試單元 " + (i + 1),
            startPage: i * 2 + 1,
            endPage: i * 2 + 2,
            status: "ready",
            postCount: 1,
            coveragePercent: 80,
            coverageMissingCount: 1,
          })),
        }];
        const chs = {};
        for (let i = 0; i < 16; i++) {
          chs["q38_b__" + i] = {
            bookId: "q38_b",
            index: i,
            title: "第 " + (i + 1) + " 章：測試單元 " + (i + 1),
            rawText: "測試原文第 " + (i + 1) + " 章",
            posts: [{
              id: "q38_p" + i,
              author: "推學助教",
              handle: "@xstudy",
              avatar: "🎓",
              chapter: "單元 " + (i + 1),
              text: i === 0
                ? "### 一、第一段：疾病易感期\n* **第一級**：高風險族群預防\n* 第二級：早期篩檢\n公式 $2 * 3 = 6$ 保留"
                : "第 " + (i + 1) + " 章測試貼文內容",
              threads: [],
              quizzes: [],
            }],
            coverageAudit: {
              percent: 80,
              missingDetails: [{ page: "P." + (i * 2 + 1), topic: "遺漏細節 " + (i + 1), detail: "須補充說明" }],
              omittedNotes: [],
            },
          };
        }
        await seedDevice(page, url, {
          books,
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "0" },
          profile: { currentBookId: "q38_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="q38_p0"]', { state: "visible", timeout: 8000 });

        // a) 既有貼文肉眼可見文字不含裸露 ### 或行首 * 
        const postText = await page.locator('article.tweet-card[data-post-id="q38_p0"] .tweet-text').innerText();
        assert(!postText.includes("###"), "主頁貼文可見文字不得殘留 ###，實際=" + postText);
        assert(!/(?:^|\n)[ \t]*\*[ \t]+/m.test(postText), "主頁貼文可見文字不得殘留行首 * ，實際=" + postText);
        assert(postText.includes("第一級") && postText.includes("高風險族群預防") && postText.includes("第二級"), "貼文內容須完整顯示");

        // b) 打開章節管理，檢查 .sub-tabs 與每顆 .sub-tab 完整可視零裁切
        await page.locator('.tab-btn[data-tab="chapters"]').click();
        await page.locator('button[data-action="open-chapter-resplit"]').first().waitFor({ state: "visible", timeout: 5000 });
        await page.locator('button[data-action="open-chapter-resplit"]').first().click();
        await page.waitForSelector("#chapter-adjust-modal:not(.hidden)", { timeout: 5000 });

        const checkTabsVisible = async (phase) => {
          const info = await page.evaluate(() => {
            const modal = document.querySelector("#chapter-adjust-modal .modal-box");
            const header = document.querySelector("#chapter-adjust-modal .modal-header");
            const tabsWrap = document.querySelector("#chapter-adjust-modal .sub-tabs");
            const btns = Array.from(document.querySelectorAll("#chapter-adjust-modal .sub-tab"));
            return {
              modal: modal ? modal.getBoundingClientRect().toJSON() : null,
              header: header ? header.getBoundingClientRect().toJSON() : null,
              tabsWrap: tabsWrap ? tabsWrap.getBoundingClientRect().toJSON() : null,
              btns: btns.map((b) => ({ text: b.textContent.trim(), rect: b.getBoundingClientRect().toJSON() })),
            };
          });
          assert(info.tabsWrap && info.btns.length >= 2, phase + " 須有至少 2 顆 .sub-tab");
          assert(info.tabsWrap.height >= 28, phase + " .sub-tabs 高度不得被壓扁: " + JSON.stringify(info.tabsWrap));
          for (const b of info.btns) {
            assert(b.rect.height >= 28, phase + " 按鈕「" + b.text + "」高度不足: " + JSON.stringify(b.rect));
            assert(b.rect.top >= info.header.bottom - 1, phase + " 按鈕「" + b.text + "」被 header 蓋住: " + JSON.stringify({ btnTop: b.rect.top, headerBottom: info.header.bottom }));
            assert(b.rect.bottom <= info.modal.bottom, phase + " 按鈕「" + b.text + "」超出彈窗底緣: " + JSON.stringify({ btnBottom: b.rect.bottom, modalBottom: info.modal.bottom }));
          }
        };
        await checkTabsVisible("調整切分分頁");

        // 切換到「覆蓋率與補遺」並再驗分頁列零裁切
        await page.locator('#chapter-adjust-modal .sub-tab[data-tab="coverage"]').click();
        await page.waitForSelector('#chapter-adjust-modal-body[data-active-tab="coverage"]', { timeout: 4000 });
        await checkTabsVisible("覆蓋率與補遺分頁");

        // c) 覆蓋率清單向下捲動 > 120px，點擊勾選框觸發重繪後 scrollTop 保持原位（誤差 <= 16px）
        const scrolled = await page.evaluate(() => {
          const body = document.getElementById("chapter-adjust-modal-body");
          const covList = Array.from(body.querySelectorAll("div")).find((d) => {
            const st = getComputedStyle(d);
            return (st.overflowY === "auto" || st.overflowY === "scroll") && d.scrollHeight > d.clientHeight + 80;
          });
          if (covList) {
            covList.scrollTop = 260;
            return { kind: "inner", before: covList.scrollTop };
          }
          body.scrollTop = 260;
          return { kind: "body", before: body.scrollTop };
        });
        assert(scrolled.before > 120, "測試前置：須能向下捲動超過 120px，實際=" + JSON.stringify(scrolled));

        // 真實點擊可視勾選框觸發重繪
        const targetCheckbox = page.locator('#chapter-adjust-modal-body input[data-action="cov-mgr-sup-check"][data-ch="5"]');
        await targetCheckbox.scrollIntoViewIfNeeded();
        const beforeClickTop = await page.evaluate((kind) => {
          const body = document.getElementById("chapter-adjust-modal-body");
          if (kind === "inner") {
            const covList = Array.from(body.querySelectorAll("div")).find((d) => {
              const st = getComputedStyle(d);
              return (st.overflowY === "auto" || st.overflowY === "scroll") && d.scrollHeight > d.clientHeight + 80;
            });
            return covList ? covList.scrollTop : 0;
          }
          return body.scrollTop;
        }, scrolled.kind);
        assert(beforeClickTop > 120, "點擊前捲動位置須 > 120px，實際=" + beforeClickTop);

        await targetCheckbox.click();
        await page.waitForTimeout(80);
        const afterClickTop = await page.evaluate((kind) => {
          const body = document.getElementById("chapter-adjust-modal-body");
          if (kind === "inner") {
            const covList = Array.from(body.querySelectorAll("div")).find((d) => {
              const st = getComputedStyle(d);
              return (st.overflowY === "auto" || st.overflowY === "scroll") && d.scrollHeight > d.clientHeight + 80;
            });
            return covList ? covList.scrollTop : 0;
          }
          return body.scrollTop;
        }, scrolled.kind);
        assert(Math.abs(afterClickTop - beforeClickTop) <= 16, "重繪後 scrollTop 須保持原位（誤差 <= 16px）: before=" + beforeClickTop + ", after=" + afterClickTop);

        // 負例：切換到另一分頁後，scrollTop 須歸零回到頂部
        await page.locator('#chapter-adjust-modal .sub-tab[data-tab="resplit"]').click();
        await page.waitForSelector('#chapter-adjust-modal-body[data-active-tab="resplit"]', { timeout: 4000 });
        const afterTabSwitchTop = await page.evaluate(() => {
          const body = document.getElementById("chapter-adjust-modal-body");
          return body ? body.scrollTop : -1;
        });
        assert.strictEqual(afterTabSwitchTop, 0, "切換分頁後外層 scrollTop 須歸零，實際=" + afterTabSwitchTop);

        await closeModalIfOpen(page, "chapter-adjust-modal");
        await assertPageHealthy(page);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },

  {
    id: "Q39",
    name: "主頁全區跟速收放同步 ＋ 燈箱放大 PDF 向量模式上下邊界可完整拖看",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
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
                          return { width: 600 * s, height: 1000 * s, scale: s };
                        },
                        render: function (params) {
                          const c = params && params.canvasContext;
                          if (c && c.fillRect) {
                            c.fillStyle = "#1d9bf0";
                            c.fillRect(0, 0, 20, 20);
                          }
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
        await page.addInitScript(mockPdfJsStub);
        const tallSvg = "data:image/svg+xml;charset=utf-8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1000"><rect width="600" height="1000" fill="#f8f9fa"/><text x="30" y="50" font-size="32">TOP</text><text x="30" y="970" font-size="32">BOTTOM</text></svg>');
        const b = makeBook("q39_b", "Q39測試書", [0]);
        b.chapters[0].startPage = 1;
        b.chapters[0].endPage = 2;
        b.chapters[0].visualPages = [1];
        b.chapters[0].scannedPages = [];
        const chs = makeChapters([b]);
        chs["q39_b__0"].pageImages = { "1": tallSvg };
        chs["q39_b__0"].posts = Array.from({ length: 12 }, (_, i) => ({
          id: "q39_p" + i,
          author: "AI",
          handle: "@ai",
          sourcePage: i === 0 ? 1 : null,
          sourcePages: i === 0 ? [1] : [],
          needsImage: i === 0,
          imageCaption: i === 0 ? "直向長頁機制圖" : "",
          imageGuides: i === 0 ? [{ page: 1, caption: "直向長頁機制圖", guide: "這是一段佔空間的獨立圖說，用來測試放大拖曳時底部面板不會擋死圖片最下緣。" }] : [],
          text: "Q39 測試貼文 " + i + " — 內容足夠撐高閱讀流以便測試主頁連續跟速收放與回頂展開。",
        }));
        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_mute_toasts: "0" },
          profile: { currentBookId: "q39_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="q39_p0"]', { state: "visible", timeout: 8000 });

        // a) 主頁小步慢滑 vs 大步快滑，驗證 --hdr-collapse 連續隨距離變化且回頂歸零
        const hdrMetrics = await page.evaluate(() => {
          const readVar = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--hdr-collapse")) || 0;
          window.scrollTo(0, 0);
          window.handleHeaderScroll({ target: document });
          const c0 = readVar();
          window.scrollTo(0, 45); // 小步進剛離頂
          window.handleHeaderScroll({ target: document });
          const cMid = readVar();
          window.scrollTo(0, 57); // +12px 慢滑
          window.handleHeaderScroll({ target: document });
          const cSlow = readVar();
          window.scrollTo(0, 120); // +63px 快滑
          window.handleHeaderScroll({ target: document });
          const cFast = readVar();
          window.scrollTo(0, 0);
          window.handleHeaderScroll({ target: document });
          const cTop = readVar();
          return { c0, cMid, cSlow, cFast, cTop, rawProp: document.documentElement.style.getPropertyValue("--hdr-collapse") };
        });
        assert(hdrMetrics.rawProp !== "", "主頁捲動必須即時更新 --hdr-collapse CSS 變數，實際=" + JSON.stringify(hdrMetrics));
        assert(hdrMetrics.cSlow > hdrMetrics.cMid && hdrMetrics.cFast > hdrMetrics.cSlow, "--hdr-collapse 須隨滑動距離遞增: " + JSON.stringify(hdrMetrics));
        assert.strictEqual(hdrMetrics.cTop, 0, "回頂部時 --hdr-collapse 須歸零: " + JSON.stringify(hdrMetrics));

        // b) 補綁原 PDF 並於燈箱放大至 >= 2.5x，驗證上下極限拖曳皆能完整露出頂端與底端
        await page.locator('.tab-btn[data-tab="chapters"]').click();
        await page.locator('button[data-action="open-chapter-resplit"]').first().waitFor({ state: "visible", timeout: 5000 });
        await page.locator('button[data-action="open-chapter-resplit"]').first().click();
        await page.waitForSelector("#chapter-adjust-modal:not(.hidden)", { timeout: 5000 });
        const [fcPdf] = await Promise.all([
          page.waitForEvent("filechooser"),
          page.locator("#ch-mgr-pdf-btn").click(),
        ]);
        await fcPdf.setFiles([{ name: "q39_tall.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%TITLE:Q39\n%%EOF") }]);
        await page.waitForFunction(() => {
          const el = document.getElementById("ch-mgr-pdf-status");
          return el && el.textContent && el.textContent.includes("向量高清已就緒");
        }, null, { timeout: 6000 });
        await closeModalIfOpen(page, "chapter-adjust-modal");

        await page.locator('.tab-btn[data-tab="recommend"]').click();
        await page.waitForSelector('article.tweet-card[data-post-id="q39_p0"] [data-action="open-lightbox"]', { state: "visible", timeout: 5000 });
        await page.locator('article.tweet-card[data-post-id="q39_p0"] [data-action="open-lightbox"]').first().click();
        await page.waitForSelector("#lightbox-modal:not(.hidden)", { timeout: 5000 });

        const stageBox = await page.locator(".lb-slide-stage").first().boundingBox();
        const cx = stageBox.x + stageBox.width / 2;
        const cy = stageBox.y + stageBox.height / 2;
        await page.mouse.move(cx, cy);
        for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -140);
        await page.waitForFunction(() => {
          const st = document.querySelector(".lightbox-stage");
          const lb = st && st._lb;
          const ov = document.querySelector(".lb-slide .lb-vector-overlay");
          return lb && lb.scale >= 2.5 && ov && getComputedStyle(ov).opacity === "1";
        }, null, { timeout: 5000 });

        // 向下拖曳到底（看圖片頂端）
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx, cy + 900, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(250);
        const topCheck = await page.evaluate(() => {
          const topBar = document.querySelector(".lightbox-top");
          const slideStage = document.querySelector(".lb-slide-stage");
          const img = document.getElementById("lb-img");
          const topR = topBar ? topBar.getBoundingClientRect() : { bottom: 0 };
          const sR = slideStage.getBoundingClientRect();
          const iR = img.getBoundingClientRect();
          return { imgTop: iR.top, topBarBottom: topR.bottom, stageTop: sR.top };
        });
        assert(topCheck.imgTop >= topCheck.topBarBottom - 2, "放大向下拖曳到底後，圖片頂端須完整露出於頂部工具列之下: " + JSON.stringify(topCheck));

        // 向上拖曳到底（看圖片底端）
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx, cy - 1800, { steps: 10 });
        await page.mouse.up();
        await page.waitForTimeout(250);
        const botCheck = await page.evaluate(() => {
          const slideStage = document.querySelector(".lb-slide-stage");
          const img = document.getElementById("lb-img");
          const sR = slideStage.getBoundingClientRect();
          const iR = img.getBoundingClientRect();
          return { imgBottom: iR.bottom, stageBottom: sR.bottom };
        });
        assert(botCheck.imgBottom <= botCheck.stageBottom + 2, "放大向上拖曳到底後，圖片底端須完整露出於底部面板之上: " + JSON.stringify(botCheck));

        await page.keyboard.press("Escape");
        await page.waitForSelector("#lightbox-modal", { state: "hidden", timeout: 4000 });
        await assertPageHealthy(page);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },

  {
    id: "Q40",
    name: "頁碼偏移 X=Y＋5張非連續實圖抽樣 ＋ 上傳自動 AI 一次讀取（章數直入／書名點擊套用／統一 AI 改名視窗）",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
        await page.addInitScript(() => {
          try { Object.defineProperty(navigator, "onLine", { get: () => true, configurable: true }); } catch (e) {}
        });
        // 攔截 Gemini API 回傳離線 mock JSON
        await page.route(/generativelanguage\.googleapis\.com/, async (route) => {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              candidates: [{
                content: {
                  parts: [{
                    text: JSON.stringify({
                      suggestedTitle: "牙周病學精華整理",
                      suggestedChapters: 4,
                      reason: "依四大主題切分",
                    }),
                  }],
                },
              }],
            }),
          });
        });

        const makePageSvg = (n) => "data:image/svg+xml;charset=utf-8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="#fff"/><text x="40" y="200" font-size="36">PDF ' + n + '</text></svg>');
        const b = makeBook("q40_b", "頁碼偏移測試書", [0]);
        b.chapters[0].startPage = 1;
        b.chapters[0].endPage = 20;
        const chs = makeChapters([b]);
        const imgs = {};
        for (let p = 1; p <= 20; p++) imgs[String(p)] = makePageSvg(p);
        chs["q40_b__0"].pageImages = imgs;
        chs["q40_b__0"].posts = [{ id: "q40_p0", author: "AI", handle: "@ai", text: "Q40 貼文" }];

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: { xstudy_gemini_api_key: "AIzaMockKeyQ40Test12345678", xstudy_mute_toasts: "0" },
          profile: { currentBookId: "q40_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card[data-post-id="q40_p0"]', { state: "visible", timeout: 8000 });

        // a) 打開上傳視窗並上傳多頁 txt，驗證背景自動 AI 讀取：章數直接變 4、原書名未改、建議書名按鈕可點套用
        await page.locator('[data-action="open-upload"]').first().click();
        await page.waitForSelector("#upload-modal:not(.hidden)", { timeout: 5000 });
        const longTxt = Array.from({ length: 12 }, (_, i) => "Chapter " + (i + 1) + "\n這是第 " + (i + 1) + " 段的牙周病學詳細內容說明。".repeat(25)).join("\n\n");
        const [fcTxt] = await Promise.all([
          page.waitForEvent("filechooser"),
          page.locator("#upload-dropzone").click(),
        ]);
        await fcTxt.setFiles([{ name: "raw_perio.txt", mimeType: "text/plain", buffer: Buffer.from(longTxt) }]);

        await page.waitForSelector('[data-action="apply-staged-ai-title"]', { state: "visible", timeout: 8000 });
        const aiBtnTxt = ((await page.locator('[data-action="apply-staged-ai-title"]').first().textContent()) || "").trim();
        assert(aiBtnTxt.includes("牙周病學精華整理"), "須顯示 AI 建議書名按鈕: " + aiBtnTxt);
        const beforeTitle = ((await page.locator('[data-staged-title-idx="0"]').textContent()) || "").trim();
        assert.strictEqual(beforeTitle, "raw_perio", "AI 不得未經點擊直接覆蓋原書名，實際=" + beforeTitle);
        const chCountVal = await page.locator('input[data-action="change-staged-chapter-count"][data-sidx="0"]').inputValue();
        assert.strictEqual(chCountVal, "4", "未手動改過章數時須自動代入 AI 推薦 4 章，實際=" + chCountVal);

        // 點擊建議書名按鈕套用
        await page.locator('[data-action="apply-staged-ai-title"]').first().click();
        const afterTitle = ((await page.locator('[data-staged-title-idx="0"]').textContent()) || "").trim();
        assert.strictEqual(afterTitle, "牙周病學精華整理", "點擊建議按鈕後書名須更新");

        // b) 長按待匯入書名 >550ms -> 開啟統一改名對話框（含 AI 命名鈕）
        const tBox = await page.locator('[data-staged-title-idx="0"]').boundingBox();
        await page.mouse.move(tBox.x + tBox.width / 2, tBox.y + tBox.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(580);
        await page.mouse.up();
        await page.waitForSelector("#custom-dialog:not(.hidden)", { timeout: 4000 });
        assert(await page.locator('#custom-dialog button[data-action="ai-staged-title"]').isVisible(), "統一改名視窗須含 AI 命名按鈕");
        await page.locator("#custom-dialog #dlg-book-title").fill("Bio.Ch1");
        await page.locator('#custom-dialog button[data-action="confirm-rename-staged"]').click();
        await page.waitForSelector("#custom-dialog", { state: "hidden", timeout: 4000 });
        assert.strictEqual(((await page.locator('[data-staged-title-idx="0"]').textContent()) || "").trim(), "Bio.Ch1", "改名須保留含點書名 Bio.Ch1");
        await closeModalIfOpen(page, "upload-modal");

        // c) 進章節管理「頁碼偏移」區驗證 X=Y 雙欄與 5 張非連續實圖縮圖
        await page.locator('.tab-btn[data-tab="chapters"]').click();
        await page.locator('button[data-action="open-chapter-resplit"]').first().waitFor({ state: "visible", timeout: 5000 });
        await page.locator('button[data-action="open-chapter-resplit"]').first().click();
        await page.waitForSelector("#chapter-adjust-modal:not(.hidden)", { timeout: 5000 });
        await page.waitForSelector("#book-page-offset-pdf-x", { state: "visible", timeout: 4000 });
        await page.waitForSelector("#book-page-offset-book-y", { state: "visible", timeout: 4000 });
        const samplePages = await page.evaluate(() => {
          return Array.from(document.querySelectorAll("[data-offset-sample-page]")).map((el) => parseInt(el.getAttribute("data-offset-sample-page"), 10));
        });
        assert.strictEqual(samplePages.length, 5, "須顯示 5 張抽樣縮圖，實際=" + JSON.stringify(samplePages));
        for (let i = 1; i < samplePages.length; i++) {
          assert(samplePages[i] - samplePages[i - 1] >= 2, "5 張縮圖頁碼必須互不連續: " + JSON.stringify(samplePages));
        }
        await page.locator("#book-page-offset-pdf-x").fill("12");
        await page.locator("#book-page-offset-book-y").fill("2");
        await page.locator('button[data-action="apply-book-page-offset"]').click();
        await page.waitForTimeout(100);
        const snap = await readIdb(page);
        const savedB = snap.books.find((x) => x.id === "q40_b");
        assert.strictEqual(savedB && savedB.pageOffset, -10, "X=12, Y=2 儲存後 pageOffset 須為 -10，實際=" + (savedB && savedB.pageOffset));

        await closeModalIfOpen(page, "chapter-adjust-modal");
        await assertPageHealthy(page);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },

  {
    id: "Q41",
    name: "教材庫大瘦身活路徑（四角圓角、預設最近閱讀＋一鍵清除、長按自訂資料夾改名與刪除）",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
        const now = Date.now();
        const b1 = makeBook("q41_a", "牙周病學", [0]);
        b1.folderId = "f_q41";
        b1.lastReadAt = now - 5000;
        const b2 = makeBook("q41_b", "口腔解剖", [0]);
        b2.folderId = "";
        b2.lastReadAt = now - 1000;
        const chs = makeChapters([b1, b2]);
        await seedDevice(page, url, {
          books: [b1, b2],
          chapters: chs,
          folders: [{ id: "f_q41", name: "臨床科", icon: "📁" }],
          localStorage: { xstudy_mute_toasts: "0" },
          profile: { currentBookId: "q41_b", selectedChapterIdx: 0 },
        });
        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card', { state: "visible", timeout: 8000 });

        await openLibrary(page);
        // a) 四角圓角與移除冗餘元素
        const modalCheck = await page.evaluate(() => {
          const box = document.querySelector("#library-modal .modal-box");
          const cs = box ? getComputedStyle(box) : null;
          return {
            bl: cs ? parseFloat(cs.borderBottomLeftRadius) : 0,
            br: cs ? parseFloat(cs.borderBottomRightRadius) : 0,
            hasSearch: !!document.querySelector("#library-modal #lib-search"),
            hasUpload: !!document.querySelector('#library-modal [data-action="open-upload"]'),
            hasDelX: !!document.querySelector('#lib-folder-bar [data-action="delete-folder"]'),
          };
        });
        assert(modalCheck.bl >= 12 && modalCheck.br >= 12, "教材庫下半部左右兩角須為圓角 >= 12px: " + JSON.stringify(modalCheck));
        assert(!modalCheck.hasSearch && !modalCheck.hasUpload && !modalCheck.hasDelX, "須移除搜尋框、上傳鈕與叉叉 ×: " + JSON.stringify(modalCheck));

        // b) 預設停在最近閱讀標籤＋一鍵清除不刪書
        const activeFid = await page.evaluate(() => {
          const el = document.querySelector("#lib-folder-bar .folder-pill.active");
          return el ? el.getAttribute("data-fid") : "";
        });
        assert.strictEqual(activeFid, "__recent__", "打開教材庫須預設停在最近閱讀標籤，實際=" + activeFid);
        await page.locator('button[data-action="clear-recent-reads"]').click();
        await page.waitForSelector("#custom-dialog:not(.hidden)", { timeout: 4000 });
        await page.locator('#custom-dialog button[data-action="confirm-clear-recent-reads"]').click();
        await page.waitForSelector("#custom-dialog", { state: "hidden", timeout: 4000 });
        const recentAfter = await page.locator("#library-list .book-card").count();
        assert.strictEqual(recentAfter, 0, "清除最近閱讀後列表應清空，實際=" + recentAfter);

        // 切回全部教材確認兩本書完好
        await page.locator('#lib-folder-bar .folder-pill[data-fid="all"]').click();
        await page.waitForTimeout(80);
        const allCount = await page.locator("#library-list .book-card").count();
        assert.strictEqual(allCount, 2, "清除最近閱讀絕不得刪除書本，實際=" + allCount);

        // c) 長按自訂資料夾標籤 >550ms 改名與刪除
        const fPill = page.locator('#lib-folder-bar .folder-pill[data-fid="f_q41"]');
        const fb = await fPill.boundingBox();
        await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(580);
        await page.mouse.up();
        await page.waitForSelector("#custom-dialog:not(.hidden)", { timeout: 4000 });
        await page.locator("#custom-dialog #dlg-rn-name").fill("牙科臨床");
        await page.locator('#custom-dialog button[data-action="confirm-rename-folder"]').click();
        await page.waitForSelector("#custom-dialog", { state: "hidden", timeout: 4000 });
        const renamedTxt = ((await page.locator('#lib-folder-bar .folder-pill[data-fid="f_q41"]').textContent()) || "").trim();
        assert(renamedTxt.includes("牙科臨床"), "改名後標籤須更新為牙科臨床，實際=" + renamedTxt);

        // 再次長按並刪除資料夾
        const fb2 = await page.locator('#lib-folder-bar .folder-pill[data-fid="f_q41"]').boundingBox();
        await page.mouse.move(fb2.x + fb2.width / 2, fb2.y + fb2.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(580);
        await page.mouse.up();
        await page.waitForSelector("#custom-dialog:not(.hidden)", { timeout: 4000 });
        await page.locator('#custom-dialog button[data-action="open-delete-folder"]').click();
        await page.locator('#custom-dialog button[data-action="confirm-delete-folder"]').click();
        await page.waitForSelector("#custom-dialog", { state: "hidden", timeout: 4000 });
        assert.strictEqual(await page.locator('#lib-folder-bar .folder-pill[data-fid="f_q41"]').count(), 0, "刪除後自訂資料夾標籤須消失");
        assert.strictEqual(await page.locator("#library-list .book-card").count(), 2, "刪除資料夾後書本須保留不丟失");

        await closeModalIfOpen(page, "library-modal");
        await assertPageHealthy(page);
        assert.strictEqual(errors.length, 0, "JS 錯誤: " + errors.join(" | "));
      } finally {
        await ctx.close();
      }
    },
  },

  {
    id: "Q42",
    name: "換密度重寫後主頁只顯示新密度貼文並回頂部 ＋ 佇列長名稱完整顯示不截斷",
    async run(browser, url) {
      const { ctx, page, errors } = await createPageCtx(browser, { width: 390, height: 844 });
      try {
        await page.addInitScript(() => {
          try { Object.defineProperty(navigator, "onLine", { get: () => true, configurable: true }); } catch (e) {}
        });
        const longBookTitle = "牙體復形學與臨床咬合重建超長書名完整顯示測試教材2027版";
        const longChTitle = "第一章 牙本質黏著系統與樹脂聚合收縮應力機制超長章節標題完整換行測試";
        const b = makeBook("q42_b", longBookTitle, [0]);
        b.chapters[0].title = longChTitle;
        b.chapters[0].rawText = "這是一段足夠長的教材原文，用來觸發換密度重寫流程並產生全新的精簡貼文內容。".repeat(8);
        const chs = makeChapters([b]);
        chs["q42_b__0"].posts = Array.from({ length: 8 }, (_, i) => ({
          id: "q42_old_" + i,
          author: "舊密度導師",
          handle: "@old_density",
          text: "OLD_DENSITY_POST_MARKER 第 " + (i + 1) + " 則舊密度貼文。" + "補充說明文字讓頁面足夠長可以向下捲動。".repeat(8),
        }));

        await page.route(/generativelanguage\.googleapis\.com/, async (route) => {
          await new Promise((r) => setTimeout(r, 800));
          const mockPosts = [
            {
              author: "D1 精簡導師",
              avatar: "🎯",
              handle: "@new_d1",
              text: "NEW_D1_POST_MARKER 這是換成 D1 後的全新精簡貼文，用來確認舊貼文完全被清除且回到頂端。",
              tags: ["#D1重寫"],
              sourcePage: 1,
              quizzes: [],
            },
          ];
          const geminiPayload = {
            candidates: [{
              content: {
                parts: [{ text: JSON.stringify({ posts: mockPosts }) }],
              },
            }],
          };
          if (route.request().url().includes("streamGenerateContent")) {
            await route.fulfill({
              status: 200,
              contentType: "text/event-stream; charset=utf-8",
              body: "data: " + JSON.stringify(geminiPayload) + "\n\ndata: [DONE]\n\n",
            });
          } else {
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(geminiPayload),
            });
          }
        });

        await seedDevice(page, url, {
          books: [b],
          chapters: chs,
          localStorage: {
            xstudy_gemini_api_key: "AIzaMockKeyQ42Test12345678",
            xstudy_mute_toasts: "0",
            xstudy_reading_state_v1: JSON.stringify({
              updatedAt: Date.now(),
              activeBookId: "q42_b",
              activeChapterIdx: 0,
              chapters: {
                "q42_b::0": { postId: "q42_old_6", offsetY: -40, completed: false, updatedAt: Date.now() },
              },
            }),
          },
          profile: { currentBookId: "q42_b", selectedChapterIdx: 0 },
        });

        await page.goto(url + "/", { waitUntil: "domcontentloaded" });
        await page.waitForSelector('article.tweet-card', { state: "visible", timeout: 8000 });
        await page.evaluate(() => window.scrollTo({ top: 900, behavior: "instant" }));
        await page.waitForTimeout(100);

        // 切換到「章節」分頁，從選單觸發「換密度重寫（D1–D5）」→ 選 D1 → 確認重寫
        await page.locator('.tab-btn[data-tab="chapters"]').click();
        await page.waitForSelector('[data-action="open-ch-menu"]', { state: "visible", timeout: 5000 });
        await page.locator('[data-action="open-ch-menu"]').first().click();
        await page.waitForSelector('#ch-popover-menu [data-action="menu-regen-density"]', { state: "visible", timeout: 4000 });
        await page.locator('#ch-popover-menu [data-action="menu-regen-density"]').click();
        await page.waitForSelector('#custom-dialog [data-action="pick-regen-density"][data-density="D1"]', { state: "visible", timeout: 4000 });
        await page.locator('#custom-dialog [data-action="pick-regen-density"][data-density="D1"]').click();
        await page.locator('#custom-dialog [data-action="confirm-regen-density"]').click();
        await page.waitForSelector("#custom-dialog", { state: "hidden", timeout: 4000 });

        // 生成進行中檢查頂部 #queue-bar（#queue-status-text）長名稱完整顯示不截斷
        await page.waitForSelector("#queue-bar:not(.hidden)", { timeout: 4000 });
        const qBarCheck = await page.evaluate(() => {
          const el = document.getElementById("queue-status-text");
          if (!el) return null;
          const cs = getComputedStyle(el);
          return {
            text: el.textContent || "",
            whiteSpace: cs.whiteSpace,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
          };
        });
        assert(qBarCheck && qBarCheck.text.includes(longBookTitle), "頂部 #queue-status-text 須包含完整長書名: " + JSON.stringify(qBarCheck));
        assert(qBarCheck.whiteSpace !== "nowrap", "頂部 #queue-status-text 不得為 nowrap 截斷，實際=" + qBarCheck.whiteSpace);
        assert(qBarCheck.scrollWidth <= qBarCheck.clientWidth + 2, "頂部 #queue-status-text 不得水平溢出截斷: " + JSON.stringify(qBarCheck));

        // 打開「設定 → 生成佇列」檢查進行中項目長書名與長章節名不截斷
        await page.locator('[data-action="open-settings"]').first().click();
        await page.waitForSelector("#settings-modal:not(.hidden)", { timeout: 4000 });
        await page.locator('#settings-modal .sub-tab[data-stab="queue"]').click();
        await page.waitForSelector("#stab-queue:not(.hidden)", { timeout: 4000 });
        const qTabCheck = await page.evaluate(({ lBook, lCh }) => {
          const container = document.getElementById("settings-queue-container");
          if (!container) return { found: [] };
          const nodes = Array.from(container.querySelectorAll("div")).filter((d) => {
            const t = (d.textContent || "").trim();
            return d.children.length === 0 && (t.includes(lBook) || t.includes(lCh));
          });
          return {
            found: nodes.map((el) => {
              const cs = getComputedStyle(el);
              return {
                text: (el.textContent || "").trim(),
                whiteSpace: cs.whiteSpace,
                scrollWidth: el.scrollWidth,
                clientWidth: el.clientWidth,
              };
            }),
          };
        }, { lBook: longBookTitle, lCh: longChTitle });
        assert(qTabCheck.found.length >= 2, "設定 → 生成佇列須顯示完整長書名與長章節名項目: " + JSON.stringify(qTabCheck));
        for (const item of qTabCheck.found) {
          assert(item.whiteSpace !== "nowrap", "佇列項目不得為 nowrap 截斷: " + JSON.stringify(item));
          assert(item.scrollWidth <= item.clientWidth + 2, "佇列項目不得水平溢出截斷: " + JSON.stringify(item));
        }

        // 等待生成完成，關閉設定，切回主頁（「推薦／閱讀流」分頁）
        await page.waitForSelector("#queue-bar", { state: "hidden", timeout: 10000 });
        await closeModalIfOpen(page, "settings-modal");
        await page.locator('.tab-btn[data-tab="recommend"]').click();
        await page.waitForSelector("#feed-container article.tweet-card", { state: "visible", timeout: 6000 });
        await page.waitForTimeout(250);

        const feedCheck = await page.evaluate(() => {
          const feed = document.getElementById("feed-container");
          return {
            text: feed ? feed.innerText || "" : "",
            scrollY: window.scrollY || 0,
          };
        });
        assert(feedCheck.text.includes("NEW_D1_POST_MARKER"), "切回主頁須可見新密度貼文 NEW_D1_POST_MARKER");
        assert(!feedCheck.text.includes("OLD_DENSITY_POST_MARKER"), "切回主頁不得殘留舊密度貼文 OLD_DENSITY_POST_MARKER");
        assert(feedCheck.scrollY <= 24, "換密度重寫完成切回主頁須停在頂部 (scrollY <= 24)，實際=" + feedCheck.scrollY);

        await assertPageHealthy(page);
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
  const cp = loadCheckpoint(CHECKPOINT_FILE, appHash);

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

  const { server: srv, url } = await startStaticServer({ withEmptyPage: true });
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
        saveCheckpoint(CHECKPOINT_FILE, cp);
        passCount++;
        console.log(`  PASS ${c.id} (${ms}ms) ${c.name}`);
      } catch (err) {
        const msg = (err && err.message) || String(err);
        cp.failed[c.id] = { name: c.name, error: msg, at: new Date().toISOString(), appHash };
        delete cp.passed[c.id];
        saveCheckpoint(CHECKPOINT_FILE, cp);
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
