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
    name: "異常狀態誠實顯示：離線編輯、Token 401、雲端高版本鎖 v161 不得亮已同步綠燈",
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
      // (c) 高版本鎖 v161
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
            j.lastWriterAppVerNum = 161;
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
          // 再次上載會讀到被改寫為 v161 的雲端 index.json -> 應阻擋
          await page.locator('#stab-cloud button[data-action="drive-push"]').click();
          await page.waitForTimeout(800);
          assert.strictEqual(blockedWrites, 0, "(c) 遇雲端 v161 版本鎖仍發出寫入請求!");
          const badge = (await page.locator("#cloud-status-badge").innerText()).trim();
          const diag = (await page.locator("#drive-diag-box").innerText()).trim();
          assert(!/全量上載完成/.test(diag) && !/已同步/.test(badge), "(c) 被 v161 鎖擋下後不應仍顯示已同步/完成: badge=" + badge + " diag=" + diag);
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

        await page.waitForSelector('#custom-dialog:not(.hidden)', { state: "visible", timeout: 5000 });
        assert.strictEqual(geminiCalls, 1, "僅應送出 1 次 Gemini 請求，實際=" + geminiCalls);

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
