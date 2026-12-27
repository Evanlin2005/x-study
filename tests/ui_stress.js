"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};
const FONT_KEYS = ["sm", "md", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl"];
const VIEWPORTS = [
  { name: "mobile(390x844)", width: 390, height: 844 },
  { name: "tablet(768x1024)", width: 768, height: 1024 },
];

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanPath = (req.url || "/").split("?")[0];
      const rel = cleanPath === "/" ? "index.html" : cleanPath.replace(/^\/+/, "");
      const filePath = path.resolve(ROOT, rel);
      if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "no-store" });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, url: "http://127.0.0.1:" + server.address().port }));
  });
}

async function openIsolatedPage(browser, baseUrl, viewport) {
  const context = await browser.newContext({ viewport, serviceWorkers: "block" });
  const pageErrors = [];
  let releaseHeldAi = () => {};
  const holdAiPromise = new Promise((r) => { releaseHeldAi = r; });
  await context.route("**/*", async (route) => {
    const u = route.request().url();
    if (u.startsWith(baseUrl) || u.startsWith("data:") || u.startsWith("blob:")) return route.continue();
    if (u.includes("generativelanguage.googleapis.com")) {
      await holdAiPromise;
      return route.abort().catch(() => {});
    }
    const ct = u.endsWith(".css") ? "text/css" : "application/javascript";
    return route.fulfill({ status: 200, contentType: ct, body: "" });
  });
  const page = await context.newPage();
  page.on("pageerror", (err) => pageErrors.push(err.message || String(err)));
  await page.goto(baseUrl + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('.nav-item[data-action="open-settings"]', { state: "visible", timeout: 10000 });
  return { context, page, pageErrors, releaseHeldAi };
}

async function runSuite() {
  const { server, url } = await startStaticServer();
  const browser = await chromium.launch();
  let passed = 0;
  let failed = 0;
  async function check(name, fn) {
    try {
      await fn();
      passed++;
      console.log("  PASS", name);
    } catch (err) {
      failed++;
      console.error("  FAIL", name, "->", err.message || err);
    }
  }

  try {
    for (const vp of VIEWPORTS) {
      console.log("\n[Viewport]", vp.name);
      const { context, page, pageErrors, releaseHeldAi } = await openIsolatedPage(browser, url, { width: vp.width, height: vp.height });
      try {
        await check("U1 開機乾淨無報錯且導覽列可見", async () => {
          assert.strictEqual(pageErrors.length, 0, "偵測到頁面未捕捉 JS 錯誤: " + pageErrors.join(" | "));
          const navBox = await page.locator('.nav-item[data-action="open-settings"]').boundingBox();
          assert(navBox && navBox.width > 0 && navBox.height > 0, "設定按鈕不可見");
        });

        await check("U2 設定分頁通則切換防空白", async () => {
          await page.locator('.nav-item[data-action="open-settings"]').click();
          await page.waitForSelector("#settings-modal:not(.hidden)", { timeout: 5000 });
          const visibleTabs = await page.evaluate(() => {
            return Array.from(document.querySelectorAll('#settings-sub-tabs .sub-tab[data-action="switch-stab"]'))
              .filter((el) => getComputedStyle(el).display !== "none")
              .map((el) => el.dataset.stab);
          });
          assert(visibleTabs.length >= 4, "可見設定頁籤少於 4 個: " + visibleTabs.join(","));
          for (const stab of visibleTabs) {
            await page.locator(`#settings-sub-tabs .sub-tab[data-stab="${stab}"]`).click();
            const state = await page.evaluate((target) => {
              const panel = document.getElementById("stab-" + target);
              const openPanels = Array.from(document.querySelectorAll(".stab-panel"))
                .filter((p) => !p.classList.contains("hidden") && getComputedStyle(p).display !== "none")
                .map((p) => p.id);
              const rect = panel ? panel.getBoundingClientRect() : null;
              return { exists: !!panel, hidden: panel ? panel.classList.contains("hidden") : true, h: rect ? rect.height : 0, openPanels };
            }, stab);
            assert(state.exists && !state.hidden, `頁籤 ${stab} 對應面板仍為 hidden`);
            assert(state.h > 20, `頁籤 ${stab} 面板可視高度異常 (${state.h}px)`);
            assert.deepStrictEqual(state.openPanels, ["stab-" + stab], `同時展開多個面板: ${state.openPanels.join(",")}`);
          }
          await page.locator('#settings-sub-tabs .sub-tab[data-stab="general"]').click();
        });

        await check("U3 10 檔字體縮放封頂 1.25x 且最大檔關閉鈕可正常點擊", async () => {
          for (let i = 0; i < FONT_KEYS.length; i++) {
            await page.locator("#font-size-slider").evaluate((el, idx) => {
              el.value = String(idx);
              el.dispatchEvent(new Event("input", { bubbles: true }));
              if (idx === 9) el.dispatchEvent(new Event("change", { bubbles: true }));
            }, i);
            const m = await page.evaluate((vw) => {
              const modal = document.getElementById("settings-modal");
              const box = modal.querySelector(".modal-box");
              const closeBtn = modal.querySelector(".modal-close");
              const chromeZoom = parseFloat(getComputedStyle(modal).getPropertyValue("--ui-chrome-zoom")) || 1;
              return {
                fontSize: document.body.dataset.fontSize,
                chromeZoom,
                boxRect: box.getBoundingClientRect().toJSON(),
                closeRect: closeBtn.getBoundingClientRect().toJSON(),
                vw,
              };
            }, vp.width);
            assert.strictEqual(m.fontSize, FONT_KEYS[i], `第 ${i} 檔 fontSize 不符`);
            assert(m.chromeZoom <= 1.251, `第 ${i} 檔 chromeZoom 超過封頂: ${m.chromeZoom}`);
            assert(m.boxRect.width <= vp.width + 2, `第 ${i} 檔設定框寬度爆版 (${m.boxRect.width} > ${vp.width})`);
            assert(m.closeRect.y >= -1 && m.closeRect.right <= vp.width + 2, `第 ${i} 檔關閉鈕超出螢幕範圍`);
          }
          await page.locator("#settings-modal .modal-close").click({ timeout: 5000 });
          await page.waitForSelector("#settings-modal", { state: "hidden", timeout: 5000 });
          assert.strictEqual(pageErrors.length, 0, "縮放與切換過程觸發 JS 錯誤: " + pageErrors.join(" | "));
        });
      } finally {
        releaseHeldAi();
        await context.close();
      }

      const qCtx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, serviceWorkers: "block" });
      const qErrors = [];
      let releaseQAi = () => {};
      const holdQAi = new Promise((r) => { releaseQAi = r; });
      await qCtx.route("**/*", async (route) => {
        const u = route.request().url();
        if (u.startsWith(url) || u.startsWith("data:") || u.startsWith("blob:")) return route.continue();
        if (u.includes("generativelanguage.googleapis.com")) {
          await holdQAi;
          return route.abort().catch(() => {});
        }
        const ct = u.endsWith(".css") ? "text/css" : "application/javascript";
        return route.fulfill({ status: 200, contentType: ct, body: "" });
      });
      const qPage = await qCtx.newPage();
      qPage.on("pageerror", (err) => qErrors.push(err.message || String(err)));
      try {
        await check("U4 80 筆長佇列預設 50 筆預覽、展開收合與清空確認防呆", async () => {
          await qPage.goto(url + "/manifest.json", { waitUntil: "domcontentloaded" });
          await qPage.evaluate(async () => {
            const total = 81;
            const chapters = [];
            const qSnap = [];
            for (let i = 0; i < total; i++) {
              chapters.push({ index: i, title: "第 " + (i + 1) + " 章 壓力測試單元", postCount: 0, generated: false, rawText: "測試內文段落 " + i });
              qSnap.push({ bookId: "ui_stress_book", chapterIdx: i });
            }
            const book = { id: "ui_stress_book", title: "Playwright 長佇列壓力測試教材", folderId: "default", chapters };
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
              tx.objectStore("kv").put([book], "books_v3");
              tx.objectStore("kv").put({ books: [book], currentBookId: "ui_stress_book" }, "profile_v3");
              const sampleBody = "粒線體電子傳遞鏈位於內膜，透過 NADH 與 FADH2 傳遞電子建立質子梯度並驅動 ATP 合成酶進行氧化磷酸化。".repeat(8);
              tx.objectStore("chapters").put({ rawText: sampleBody, posts: [], pageImages: {}, imageMode: "smart" }, "ui_stress_book__0");
              tx.oncomplete = () => res();
              tx.onerror = () => rej(tx.error);
            });
            db.close();
            localStorage.setItem("xstudy_font_size", "sm");
            localStorage.setItem("xstudy_gemini_api_key", "AIzaSyFakePlaywrightTestKey00000000");
            localStorage.setItem("xstudy_gen_queue_v1", JSON.stringify(qSnap));
          });

          await qPage.goto(url + "/", { waitUntil: "domcontentloaded" });
          await qPage.waitForSelector('.nav-item[data-action="open-settings"]', { state: "visible", timeout: 10000 });

          const toast = qPage.locator("#toast-wrap .toast-item", { hasText: "點此繼續" });
          await toast.waitFor({ state: "visible", timeout: 6000 });
          await toast.click();

          await qPage.locator('.nav-item[data-action="open-settings"]').click();
          await qPage.waitForSelector("#settings-modal:not(.hidden)", { timeout: 5000 });
          await qPage.locator('#settings-sub-tabs .sub-tab[data-stab="queue"]').click();
          await qPage.waitForSelector("#settings-queue-list .queue-drag-row", { timeout: 5000 });

          const initCount = await qPage.locator("#settings-queue-list .queue-drag-row").count();
          assert.strictEqual(initCount, 50, "預設應只渲染 50 筆，實際為 " + initCount);
          const expandBtn = qPage.locator('#stab-queue button[data-action="queue-show-all"]');
          await expandBtn.waitFor({ state: "visible", timeout: 5000 });
          const expandTxt = (await expandBtn.textContent()) || "";
          assert(expandTxt.includes("30"), "展開鈕未顯示剩餘 30 筆: " + expandTxt);

          const overflow = await qPage.evaluate(() => {
            const list = document.getElementById("settings-queue-list");
            return list ? list.scrollWidth - list.clientWidth : 0;
          });
          assert(overflow <= 2, "佇列列表發生橫向爆版: +" + overflow + "px");

          const t0 = Date.now();
          await expandBtn.click();
          const collapseBtn = qPage.locator('#stab-queue button[data-action="queue-collapse-list"]');
          await collapseBtn.waitFor({ state: "visible", timeout: 5000 });
          const expandMs = Date.now() - t0;
          const fullCount = await qPage.locator("#settings-queue-list .queue-drag-row").count();
          assert.strictEqual(fullCount, 80, "展開全部後應為 80 筆，實際為 " + fullCount);
          assert(expandMs < 2000, "展開 80 筆耗時過長: " + expandMs + "ms");

          await collapseBtn.click();
          await expandBtn.waitFor({ state: "visible", timeout: 5000 });
          const collapsedCount = await qPage.locator("#settings-queue-list .queue-drag-row").count();
          assert.strictEqual(collapsedCount, 50, "收合後應回到 50 筆，實際為 " + collapsedCount);

          // 清空佇列防誤清實測：第一次按取消須完整保留，第二次按確定才歸零
          const clearQueueBtn = qPage.locator('#stab-queue button[data-action="queue-clear-all"]');
          await clearQueueBtn.waitFor({ state: "visible", timeout: 5000 });
          let qDlgAction = "dismiss";
          const qDlgMsgs = [];
          qPage.on("dialog", (dlg) => {
            qDlgMsgs.push(dlg.message());
            if (qDlgAction === "accept") dlg.accept().catch(() => {});
            else dlg.dismiss().catch(() => {});
          });

          await clearQueueBtn.click();
          await qPage.waitForTimeout(150);
          assert.strictEqual(qDlgMsgs.length, 1, "點擊清空佇列須跳出確認對話框");
          const afterCancelCount = await qPage.locator("#settings-queue-list .queue-drag-row").count();
          assert.strictEqual(afterCancelCount, 50, "取消清空後 80 筆佇列（50 筆預覽）須原封不動，實際為 " + afterCancelCount);

          qDlgAction = "accept";
          await clearQueueBtn.click();
          await qPage.waitForFunction(() => document.querySelectorAll("#settings-queue-list .queue-drag-row").length === 0, { timeout: 5000 });
          assert.strictEqual(qDlgMsgs.length, 2, "第二次確認清空須觸發確認對話框");
          assert.strictEqual(qErrors.length, 0, "長佇列操作觸發 JS 錯誤: " + qErrors.join(" | "));
        });
      } finally {
        releaseQAi();
        await qCtx.close();
      }

      // ===== 批次 3：連續操作長劇本（U5 ~ U7，同隔離分頁壓縮開頁時間） =====
      const mCtx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        serviceWorkers: "block",
        hasTouch: true,
      });
      const mErrors = [];
      let releaseMainAi = () => {};
      const holdMainAi = new Promise((r) => { releaseMainAi = r; });

      const MOCK_PDFJS_SCRIPT = `
        (function () {
          function makePage(pNum, docTag) {
            const topics = [
              "糖解作用限速酵素與調控機制",
              "檸檬酸循環高畫質圖表與能量產出",
              "電子傳遞鏈質子梯度與氧化磷酸化",
              "脂肪酸氧化與生酮路徑臨床意義"
            ];
            const topic = topics[(pNum - 1) % topics.length];
            const lines = [
              docTag + " 第 " + pNum + " 節 " + topic,
              "本頁系統說明 " + topic + " 的關鍵酵素動力學、異位調控位點與牙科生化臨床關聯（第 " + pNum + " 頁）。",
              "核心分子包含 ATP、NADH、FADH2 與細胞膜電位變化，考試常考限速步驟與抑制劑機轉。"
            ];
            return {
              getTextContent: async function () {
                return {
                  items: lines.map(function (str, i) {
                    return { str: str, transform: [1, 0, 0, 1, 40, 720 - i * 24] };
                  })
                };
              },
              getOperatorList: async function () {
                return { fnArray: pNum === 2 ? [85] : [1] };
              },
              getViewport: function (opts) {
                const s = (opts && opts.scale) || 1;
                return { width: 600 * s, height: 800 * s };
              },
              render: function (opts) {
                if (opts && opts.canvasContext) {
                  const ctx = opts.canvasContext;
                  ctx.fillStyle = "#1d9bf0";
                  ctx.fillRect(40, 40, 220, 120);
                }
                return { promise: Promise.resolve() };
              }
            };
          }
          window.pdfjsLib = {
            GlobalWorkerOptions: {},
            OPS: { paintImageXObject: 85, paintInlineImageXObject: 86, paintImageMaskXObject: 87, paintJpegXObject: 82, constructPath: 13, stroke: 20, fill: 21, eoFill: 22 },
            getDocument: function (cfg) {
              let tag = "PDF教材";
              try {
                const txt = new TextDecoder().decode(new Uint8Array(cfg.data || []));
                const m = txt.match(/TITLE:([A-Za-z0-9_\-]+)/);
                if (m) tag = m[1];
              } catch (_) {}
              return {
                promise: Promise.resolve({
                  numPages: 4,
                  getOutline: async function () { return []; },
                  getPage: async function (p) { return makePage(p, tag); }
                })
              };
            }
          };
        })();
      `;

      await mCtx.route("**/*", async (route) => {
        const req = route.request();
        const u = req.url();
        if (u.startsWith(url) || u.startsWith("data:") || u.startsWith("blob:")) return route.continue();
        if (u.includes("pdf.min.js")) {
          return route.fulfill({ status: 200, contentType: "application/javascript", body: MOCK_PDFJS_SCRIPT });
        }
        if (u.includes("generativelanguage.googleapis.com")) {
          const postData = req.postData() || "";
          if (postData.includes("emojis")) {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({
                candidates: [{ content: { parts: [{ text: JSON.stringify({ emojis: ["🧬", "🦷", "📚", "🔬", "⭐"] }) }] } }]
              })
            });
          }
          await holdMainAi;
          return route.abort().catch(() => {});
        }
        const ct = u.endsWith(".css") ? "text/css" : "application/javascript";
        return route.fulfill({ status: 200, contentType: ct, body: "" });
      });

      const mPage = await mCtx.newPage();
      mPage.on("pageerror", (err) => mErrors.push(err.message || String(err)));
      let mDlgAction = "accept";
      const mDlgMsgs = [];
      mPage.on("dialog", (dlg) => {
        mDlgMsgs.push(dlg.message());
        if (mDlgAction === "dismiss") dlg.dismiss().catch(() => {});
        else dlg.accept().catch(() => {});
      });

      try {
        // 經靜態檔乾淨寫入 2 本已生成教材與 1 個自訂資料夾（避免 beforeunload 競爭）
        await mPage.goto(url + "/manifest.json", { waitUntil: "domcontentloaded" });
        await mPage.evaluate(async () => {
          const c = document.createElement("canvas");
          c.width = 900;
          c.height = 600;
          const ctx = c.getContext("2d");
          ctx.fillStyle = "#111827";
          ctx.fillRect(0, 0, 900, 600);
          ctx.fillStyle = "#1d9bf0";
          ctx.fillRect(60, 60, 780, 480);
          const demoImg = c.toDataURL("image/jpeg", 0.85);

          const folders = [{ id: "f_bio", name: "生物化學", icon: "🧬" }];
          const bookA = {
            id: "book_u5_a",
            title: "生理學導論",
            folderId: "",
            imageMode: "smart",
            chapterCount: 1,
            updatedAt: Date.now() - 2000,
            createdAt: Date.now() - 2000,
            chapters: [{ index: 0, title: "第 1 章 細胞膜電位", startPage: 1, endPage: 2, status: "ready", postCount: 1, charCount: 400 }],
          };
          const bookB = {
            id: "book_u5_b",
            title: "牙科生化精粹",
            folderId: "",
            imageMode: "smart",
            chapterCount: 2,
            updatedAt: Date.now() - 1000,
            createdAt: Date.now() - 1000,
            chapters: [
              { index: 0, title: "第 1 章 酵素動力學", startPage: 1, endPage: 2, status: "ready", postCount: 1, charCount: 500 },
              { index: 1, title: "第 2 章 氧化磷酸化圖解", startPage: 3, endPage: 4, status: "ready", postCount: 1, charCount: 600 },
            ],
          };
          const postA0 = {
            id: "p_a0_1",
            _bookId: "book_u5_a",
            _chIdx: 0,
            author: "生理助教",
            handle: "@physio",
            avatar: "🧪",
            chapter: "細胞膜電位",
            text: "靜止膜電位主要由鉀離子通透性決定。",
            quizzes: [{ q: "何者主導靜止膜電位？", opts: ["鉀離子", "鈣離子", "氯離子", "碳酸氫根"], ans: 0, exp: "靜止狀態下鉀離子通道最開放。" }],
          };
          const postB0 = {
            id: "p_b0_1",
            _bookId: "book_u5_b",
            _chIdx: 0,
            author: "酵素教授",
            handle: "@enzyme",
            avatar: "🧬",
            chapter: "酵素動力學",
            text: "競爭型抑制劑會提高表觀 Km，但不改變 Vmax。",
            quizzes: [{ q: "競爭型抑制劑對 Vmax 的影響？", opts: ["不變", "下降", "歸零", "倍增"], ans: 0, exp: "提高受質濃度即可克服競爭。" }],
          };
          const postB1 = {
            id: "p_b1_1",
            _bookId: "book_u5_b",
            _chIdx: 1,
            author: "代謝專家",
            handle: "@atp",
            avatar: "⚡",
            chapter: "氧化磷酸化圖解",
            sourcePage: 3,
            needsImage: true,
            imageCaption: "粒線體內膜複合體 I–IV 示意圖",
            text: "電子沿複合體 I 至 IV 傳遞並建立質子梯度驅動 ATP 合成酶。",
            threads: [{ author: "深讀補充", avatar: "🔬", text: "氰化物抑制複合體 IV（細胞色素 c 氧化酶），瞬間阻斷電子傳遞。" }],
            quizzes: [
              { q: "氰化物主要抑制哪一個複合體？", opts: ["複合體 I", "複合體 IV", "ATP 合成酶", "複合體 II"], ans: 1, exp: "氰化物結合複合體 IV 的血紅素鐵。" },
              { q: "質子梯度直接驅動哪個酵素合成 ATP？", opts: ["ATP 合成酶", "己糖激酶", "檸檬酸合成酶", "丙酮酸激酶"], ans: 0, exp: "質子回流經 FoF1-ATP synthase 合成 ATP。" },
            ],
          };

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
            tx.objectStore("kv").put([bookA, bookB], "books_v3");
            tx.objectStore("kv").put(folders, "folders_v5");
            tx.objectStore("kv").put({
              books: [bookA, bookB],
              folders: folders,
              currentBookId: "book_u5_a",
              selectedChapterIdx: 0,
              bookmarks: {},
              quizResults: {},
            }, "profile_v3");
            tx.objectStore("chapters").put({ bookId: "book_u5_a", index: 0, rawText: "=== [PAGE 1] ===\n靜止膜電位原文內容。".repeat(12), posts: [postA0], pageImages: {} }, "book_u5_a__0");
            tx.objectStore("chapters").put({ bookId: "book_u5_b", index: 0, rawText: "=== [PAGE 1] ===\n酵素動力學原文內容。".repeat(15), posts: [postB0], pageImages: {} }, "book_u5_b__0");
            tx.objectStore("chapters").put({ bookId: "book_u5_b", index: 1, rawText: "=== [PAGE 3] ===\n氧化磷酸化原文內容。".repeat(15), posts: [postB1], pageImages: { "3": demoImg } }, "book_u5_b__1");
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
          });
          db.close();
          localStorage.setItem("xstudy_font_size", "sm");
          localStorage.setItem("xstudy_gemini_api_key", "AIzaSyFakeBatch3Key");
          localStorage.removeItem("xstudy_gen_queue_v1");
        });

        await mPage.goto(url + "/", { waitUntil: "domcontentloaded" });
        await mPage.waitForSelector('article.tweet-card[data-post-id="p_a0_1"]', { timeout: 8000 });

        await check("U5 書櫃長按拖曳移資料夾、AI選圖示、切書切章與深讀/書籤/回饋", async () => {
          await mPage.locator('.nav-item[data-action="open-library"]').click();
          await mPage.waitForSelector("#library-modal:not(.hidden)", { timeout: 5000 });

          // 1. 長按 340ms 拖曳 book_u5_a 進「生物化學」資料夾
          const cardLoc = mPage.locator('#library-list .book-card[data-book-id="book_u5_a"]');
          const pillLoc = mPage.locator('#lib-folder-bar .folder-pill[data-fid="f_bio"]');
          const cardBox = await cardLoc.boundingBox();
          const pillBox = await pillLoc.boundingBox();
          assert(cardBox && pillBox, "找不到書櫃卡片或目標資料夾標籤");

          const startX = cardBox.x + cardBox.width * 0.35;
          const startY = cardBox.y + cardBox.height * 0.5;
          const endX = pillBox.x + pillBox.width * 0.5;
          const endY = pillBox.y + pillBox.height * 0.5;

          await mPage.mouse.move(startX, startY);
          await mPage.mouse.down();
          await mPage.waitForTimeout(350);
          await mPage.waitForSelector(".lib-drag-ghost", { state: "visible", timeout: 2000 });
          await mPage.mouse.move(endX, endY, { steps: 10 });
          await mPage.waitForTimeout(80);
          const hovered = await pillLoc.evaluate((el) => el.classList.contains("drop-target-hover"));
          assert(hovered, "拖到目標資料夾標籤時未高亮 drop-target-hover");
          await mPage.mouse.up();
          await mPage.waitForTimeout(200);

          // 驗證移動成功且未穿透誤觸切書
          const libStillOpen = await mPage.locator("#library-modal").evaluate((el) => !el.classList.contains("hidden"));
          assert(libStillOpen, "長按拖曳放開後不應穿透觸發切書關閉教材庫");
          const pillText = (await pillLoc.textContent()) || "";
          assert(pillText.includes("(1)"), "拖曳後資料夾計數應變為 (1)，實際: " + pillText);

          // 2. 篩選資料夾並測試「重新命名資料夾」的 AI 選 Emoji 按鈕
          await pillLoc.click();
          await mPage.locator('button[data-action="open-rename-folder"]').click();
          await mPage.waitForSelector("#custom-dialog:not(.hidden)", { timeout: 4000 });
          const aiEmojiBtn = mPage.locator('button[data-action="ai-folder-emoji"][data-name-id="dlg-rn-name"]');
          await aiEmojiBtn.waitFor({ state: "visible", timeout: 3000 });
          await aiEmojiBtn.click();
          await mPage.waitForFunction(() => {
            const b = document.querySelector('button[data-action="ai-folder-emoji"][data-name-id="dlg-rn-name"]');
            return b && !b.disabled && b.textContent.includes("換下一個");
          }, { timeout: 5000 });
          const rnIconVal = await mPage.locator("#dlg-rn-icon").inputValue();
          assert(rnIconVal.length > 0, "AI 選圖示後 #dlg-rn-icon 不應為空");
          await mPage.locator('#custom-dialog button[data-action="close-dialog"]').click();
          await mPage.waitForSelector("#custom-dialog", { state: "hidden", timeout: 4000 });

          // 3. 切回全部教材並點擊切換至 book_u5_b
          await mPage.locator('#lib-folder-bar .folder-pill[data-fid="all"]').click();
          await mPage.locator('#library-list .book-card[data-book-id="book_u5_b"]').click();
          await mPage.waitForSelector("#library-modal", { state: "hidden", timeout: 5000 });
          const headerTxt = (await mPage.locator("#header-title-btn").textContent()) || "";
          assert(headerTxt.includes("牙科生化精粹"), "切書後頂部標題未更新: " + headerTxt);

          // 4. 切章節分頁並進入第 2 章
          await mPage.locator('.tab-btn[data-tab="chapters"]').click();
          const ch2Btn = mPage.locator('[data-action="open-ch"][data-ch="1"]').first();
          await ch2Btn.waitFor({ state: "visible", timeout: 5000 });
          await ch2Btn.click();
          await mPage.waitForSelector('article.tweet-card[data-post-id="p_b1_1"]', { timeout: 5000 });

          // 5. 深讀展開/收合、書籤收藏、問題回報與書籤分頁命中
          const deepBtn = mPage.locator('button[data-action="deep"][data-id="p_b1_1"]');
          await deepBtn.click();
          await mPage.waitForSelector("#threads-p_b1_1:not(.hidden)", { timeout: 4000 });
          await deepBtn.click();
          await mPage.waitForSelector("#threads-p_b1_1", { state: "hidden", timeout: 4000 });

          const bmBtn = mPage.locator('button[data-action="bookmark"][data-id="p_b1_1"]');
          await bmBtn.click();
          await mPage.waitForFunction(() => {
            const b = document.querySelector('button[data-action="bookmark"][data-id="p_b1_1"]');
            return b && b.classList.contains("bookmarked");
          }, { timeout: 4000 });

          await mPage.locator('button[data-action="toggle-fb"][data-id="p_b1_1"]').click();
          await mPage.waitForSelector("#fb-panel-p_b1_1:not(.hidden)", { timeout: 4000 });
          await mPage.locator("#fb-panel-p_b1_1 .fb-tag-btn").first().click();

          await mPage.locator('.tab-btn[data-tab="bookmarks"]').click();
          await mPage.waitForSelector('article.tweet-card[data-post-id="p_b1_1"]', { timeout: 5000 });
          await mPage.locator('.tab-btn[data-tab="recommend"]').click();
          await mPage.waitForSelector('article.tweet-card[data-post-id="p_b1_1"]', { timeout: 5000 });
        });

        await check("U6 燈箱放大/平移/退出、測驗答錯與答對、隨機抽考與冷重整持久化", async () => {
          // 1. 燈箱開啟、滾輪放大、觸控平移與雙擊退出
          await mPage.locator('button[data-action="open-lightbox"][data-id="p_b1_1"]').click();
          await mPage.waitForSelector("#lightbox-modal:not(.hidden)", { timeout: 5000 });
          await mPage.waitForFunction(() => {
            const img = document.getElementById("lb-img");
            return img && img.complete && img.naturalWidth > 0;
          }, { timeout: 5000 });

          const stageBox = await mPage.locator(".lightbox-stage").boundingBox();
          assert(stageBox, "找不到 .lightbox-stage");
          await mPage.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2);
          for (let i = 0; i < 4; i++) {
            await mPage.mouse.wheel(0, -180);
            await mPage.waitForTimeout(30);
          }
          const zoomed = await mPage.evaluate(() => {
            const st = document.querySelector(".lightbox-stage");
            return st && st._lb ? { scale: st._lb.scale, tx: st._lb.tx, ty: st._lb.ty } : null;
          });
          assert(zoomed && zoomed.scale > 1.2, "燈箱放大後 scale 應 > 1.2，實際: " + JSON.stringify(zoomed));

          // 派發觸控平移並驗證受 clampPan 約束不飛出邊界
          const panned = await mPage.evaluate(() => {
            const st = document.querySelector(".lightbox-stage");
            const img = document.getElementById("lb-img");
            const cx = st.clientWidth / 2;
            const cy = st.clientHeight / 2;
            function fireTouch(type, x, y, active) {
              const t = new Touch({ identifier: 1, target: img, clientX: x, clientY: y, pageX: x, pageY: y });
              const ev = new TouchEvent(type, {
                bubbles: true,
                cancelable: true,
                touches: active ? [t] : [],
                targetTouches: active ? [t] : [],
                changedTouches: [t],
              });
              st.dispatchEvent(ev);
            }
            fireTouch("touchstart", cx, cy, true);
            fireTouch("touchmove", cx + 80, cy + 50, true);
            fireTouch("touchend", cx + 80, cy + 50, false);
            const maxX = Math.max(0, (img.offsetWidth * st._lb.scale - st.clientWidth) / 2);
            const maxY = Math.max(0, (img.offsetHeight * st._lb.scale - st.clientHeight) / 2);
            return { tx: st._lb.tx, ty: st._lb.ty, maxX, maxY };
          });
          assert(Math.abs(panned.tx) <= panned.maxX + 1 && Math.abs(panned.ty) <= panned.maxY + 1, "燈箱平移超出 clampPan 邊界: " + JSON.stringify(panned));
          assert(panned.tx > 0 || panned.maxX === 0, "燈箱放大平移未生效: " + JSON.stringify(panned));

          // 滑鼠拖曳平移（等待超過 450ms 避開剛才觸控冷卻，往左上方拖曳並驗證位移、邊界與未誤關）
          await mPage.waitForTimeout(480);
          const mStartX = stageBox.x + stageBox.width / 2;
          const mStartY = stageBox.y + stageBox.height / 2;
          await mPage.mouse.move(mStartX, mStartY);
          await mPage.mouse.down();
          await mPage.mouse.move(mStartX - 110, mStartY - 60, { steps: 6 });
          await mPage.mouse.up();
          const mousePanned = await mPage.evaluate(() => {
            const st = document.querySelector(".lightbox-stage");
            const img = document.getElementById("lb-img");
            const modal = document.getElementById("lightbox-modal");
            const maxX = Math.max(0, (img.offsetWidth * st._lb.scale - st.clientWidth) / 2);
            const maxY = Math.max(0, (img.offsetHeight * st._lb.scale - st.clientHeight) / 2);
            return {
              tx: st._lb.tx,
              ty: st._lb.ty,
              maxX,
              maxY,
              stillOpen: !!(modal && !modal.classList.contains("hidden")),
            };
          });
          assert(mousePanned.stillOpen, "滑鼠拖曳平移放開後不應誤關燈箱");
          assert(Math.abs(mousePanned.tx) <= mousePanned.maxX + 1 && Math.abs(mousePanned.ty) <= mousePanned.maxY + 1, "滑鼠平移超出 clampPan 邊界: " + JSON.stringify(mousePanned));
          assert(mousePanned.tx < panned.tx || mousePanned.maxX === 0, "燈箱放大後滑鼠拖曳平移未生效: before=" + panned.tx + " after=" + mousePanned.tx);

          // 退出 1：雙擊圖片退出
          await mPage.locator("#lb-img").dblclick({ force: true });
          await mPage.waitForSelector("#lightbox-modal", { state: "hidden", timeout: 4000 });

          // 退出 2：再開一次，點黑底背景（避開 lastTouchEndTime 450ms 冷卻）退出
          await mPage.waitForTimeout(480);
          await mPage.locator('button[data-action="open-lightbox"][data-id="p_b1_1"]').click();
          await mPage.waitForSelector("#lightbox-modal:not(.hidden)", { timeout: 4000 });
          await mPage.evaluate(() => {
            const st = document.querySelector(".lightbox-stage");
            st.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
          });
          await mPage.waitForSelector("#lightbox-modal", { state: "hidden", timeout: 4000 });

          // 2. 測驗彈窗：Q1 答錯（紅框＋亮綠正解＋解析）→ Q2 答對
          await mPage.locator('button[data-action="quiz"][data-id="p_b1_1"]').click();
          await mPage.waitForSelector("#quiz-modal:not(.hidden)", { timeout: 4000 });
          const q1Wrong = mPage.locator('#quiz-modal-body button[data-action="quiz-answer"][data-qi="0"][data-oi="0"]');
          await q1Wrong.click();
          const q1Check = await mPage.evaluate(() => {
            const w = document.querySelector('#quiz-modal-body button[data-action="quiz-answer"][data-qi="0"][data-oi="0"]');
            const r = document.querySelector('#quiz-modal-body button[data-action="quiz-answer"][data-qi="0"][data-oi="1"]');
            const exp = document.getElementById("quiz-exp-p_b1_1-0");
            return {
              wrongCls: w && w.classList.contains("wrong") && w.disabled,
              rightCls: r && r.classList.contains("correct") && r.disabled,
              expShown: exp && !exp.classList.contains("hidden"),
            };
          });
          assert(q1Check.wrongCls && q1Check.rightCls && q1Check.expShown, "答錯回饋異常: " + JSON.stringify(q1Check));

          const q2Right = mPage.locator('#quiz-modal-body button[data-action="quiz-answer"][data-qi="1"][data-oi="0"]');
          await q2Right.click();
          await mPage.locator('#quiz-modal button[data-action="close-modal"]').click();
          await mPage.waitForSelector("#quiz-modal", { state: "hidden", timeout: 4000 });

          // 3. 隨機抽考開啟與關閉
          await mPage.locator('.nav-item[data-action="nav-quiz"]').click();
          await mPage.waitForSelector("#quiz-modal:not(.hidden)", { timeout: 4000 });
          await mPage.locator('#quiz-modal button[data-action="close-modal"]').click();
          await mPage.waitForSelector("#quiz-modal", { state: "hidden", timeout: 4000 });

          // 4. 冷重整驗證書籤與作答通過持久化
          await mPage.waitForTimeout(350);
          await mPage.reload({ waitUntil: "domcontentloaded" });
          await mPage.waitForSelector('article.tweet-card[data-post-id="p_b1_1"]', { timeout: 8000 });
          const persisted = await mPage.evaluate(() => {
            const qBtn = document.querySelector('button[data-action="quiz"][data-id="p_b1_1"]');
            const bBtn = document.querySelector('button[data-action="bookmark"][data-id="p_b1_1"]');
            return {
              passed: !!(qBtn && qBtn.classList.contains("passed")),
              bookmarked: !!(bBtn && bBtn.classList.contains("bookmarked")),
            };
          });
          assert(persisted.passed && persisted.bookmarked, "冷重整後作答與書籤未保留: " + JSON.stringify(persisted));
        });

        await check("U7 雙PDF多檔上傳折疊與指定章數、優先閱讀直達、佇列置頂/長按拖曳與重切分轉背景", async () => {
          // 1. 透過真實 filechooser 一次上傳 2 份 .pdf 檔（走真實 ext === "pdf" 流程與 canvas 擷取）
          await mPage.locator('.nav-item[data-action="open-library"]').click();
          await mPage.waitForSelector("#library-modal:not(.hidden)", { timeout: 5000 });
          await mPage.locator('#library-modal button[data-action="open-upload"]').click();
          await mPage.waitForSelector("#upload-modal:not(.hidden)", { timeout: 5000 });

          const [fc] = await Promise.all([
            mPage.waitForEvent("filechooser"),
            mPage.locator("#upload-dropzone").click(),
          ]);
          await fc.setFiles([
            { name: "dental_bio_alpha.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%TITLE:DentalBioAlpha\n%%EOF") },
            { name: "oral_path_beta.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%TITLE:OralPathBeta\n%%EOF") },
          ]);

          // 驗證雙檔解析完成、多檔預設折疊（共 2 張卡片、展開區預設隱藏）
          await mPage.waitForFunction(() => document.querySelectorAll("#upload-staged-area .step-card").length === 2, { timeout: 10000 });
          const collapsedInputCount = await mPage.locator('#upload-staged-area input[data-action="change-staged-chapter-count"]').count();
          assert.strictEqual(collapsedInputCount, 0, "多檔上傳預設應折疊總覽卡片，不應直接展開章數設定");

          // 2. 展開第 1 份 PDF、確認擷取到圖表、指定切成 3 章並設為優先閱讀
          const firstToggle = mPage.locator('#upload-staged-area button[data-action="toggle-staged-expand"][data-sidx="0"]');
          const firstBookTitle = ((await firstToggle.textContent()) || "").replace(/[▾▸（].*$/g, "").trim();
          await firstToggle.click();
          const chCountInput = mPage.locator('#upload-staged-area input[data-action="change-staged-chapter-count"][data-sidx="0"]');
          await chCountInput.waitFor({ state: "visible", timeout: 4000 });
          const card0Text = (await mPage.locator('#upload-staged-area .step-card[data-staged-card="0"]').textContent()) || "";
          assert(card0Text.includes("已擷取高畫質圖表: 1 張"), "PDF 管線應成功透過 canvas 擷取 1 張圖表: " + card0Text);

          await chCountInput.fill("3");
          await chCountInput.dispatchEvent("change");
          await mPage.waitForFunction(() => {
            const card = document.querySelector('#upload-staged-area .step-card[data-staged-card="0"]');
            return card && card.querySelectorAll(".ch-preview-item").length === 3;
          }, { timeout: 4000 });

          await mPage.locator('#upload-staged-area button[data-action="toggle-priority-read"][data-sidx="0"]').click();
          await mPage.locator('#upload-modal button[data-action="upload-commit-save"]').click();

          // 驗證優先閱讀存完直達主頁並自動關閉上傳與書櫃彈窗
          await mPage.waitForSelector("#upload-modal", { state: "hidden", timeout: 8000 });
          await mPage.waitForSelector("#library-modal", { state: "hidden", timeout: 8000 });
          const activeHeader = (await mPage.locator("#header-title-btn").textContent()) || "";
          assert(activeHeader.includes(firstBookTitle.slice(0, 8)), "優先閱讀存入後未自動切換至該書主頁: " + activeHeader);

          // 3. 設定佇列：驗證一鍵置頂與長按整列 340ms 拖曳排序
          await mPage.locator('.nav-item[data-action="open-settings"]').click();
          await mPage.waitForSelector("#settings-modal:not(.hidden)", { timeout: 5000 });
          await mPage.locator('#settings-sub-tabs .sub-tab[data-stab="queue"]').click();
          await mPage.waitForFunction(() => document.querySelectorAll("#settings-queue-list .queue-drag-row").length >= 2, { timeout: 6000 });

          const row1Before = (await mPage.locator("#settings-queue-list .queue-drag-row").nth(1).textContent()) || "";
          await mPage.locator('#settings-queue-list .queue-drag-row button[data-action="queue-move-top"]').first().click();
          await mPage.waitForTimeout(150);
          const row0AfterTop = (await mPage.locator("#settings-queue-list .queue-drag-row").nth(0).textContent()) || "";
          assert(row0AfterTop.slice(0, 12) === row1Before.slice(0, 12), "一鍵置頂未將項目移至隊首");

          // 長按第 2 列整列文字區（非左側把手）340ms 拖回第 1 列
          const qRow0Box = await mPage.locator("#settings-queue-list .queue-drag-row").nth(0).boundingBox();
          const qRow1Box = await mPage.locator("#settings-queue-list .queue-drag-row").nth(1).boundingBox();
          const r1TxtBeforeDrag = (await mPage.locator("#settings-queue-list .queue-drag-row").nth(1).textContent()) || "";
          assert(qRow0Box && qRow1Box, "找不到佇列列座標");
          await mPage.mouse.move(qRow1Box.x + qRow1Box.width * 0.45, qRow1Box.y + qRow1Box.height * 0.5);
          await mPage.mouse.down();
          await mPage.waitForTimeout(350);
          await mPage.mouse.move(qRow0Box.x + qRow0Box.width * 0.45, qRow0Box.y + qRow0Box.height * 0.5, { steps: 8 });
          await mPage.mouse.up();
          await mPage.waitForTimeout(200);
          const r0TxtAfterDrag = (await mPage.locator("#settings-queue-list .queue-drag-row").nth(0).textContent()) || "";
          assert(r0TxtAfterDrag.slice(0, 12) === r1TxtBeforeDrag.slice(0, 12), "長按整列拖曳未成功重排佇列");

          await mPage.locator("#settings-modal .modal-close").click();
          await mPage.waitForSelector("#settings-modal", { state: "hidden", timeout: 4000 });

          // 4. 重切分自動轉背景：送出後彈窗立刻關閉不阻塞主頁閱讀
          await mPage.locator('.tab-btn[data-tab="chapters"]').click();
          const resplitBtn = mPage.locator('button[data-action="open-chapter-resplit"]').first();
          await resplitBtn.waitFor({ state: "visible", timeout: 5000 });
          await resplitBtn.click();
          await mPage.waitForSelector("#chapter-adjust-modal:not(.hidden)", { timeout: 5000 });
          await mPage.locator('#chapter-adjust-modal button[data-action="confirm-chapter-resplit"]').click();
          await mPage.waitForSelector("#chapter-adjust-modal", { state: "hidden", timeout: 4000 });

          // 驗證主頁完全不阻塞，可立刻切回首頁分頁
          await mPage.locator('.tab-btn[data-tab="recommend"]').click();
          await mPage.waitForTimeout(150);
          assert.strictEqual(mErrors.length, 0, "連續操作期間觸發未捕捉 JS 錯誤: " + mErrors.join(" | "));
        });

        await check("U8 上傳同檔覆蓋取消/確認防呆與跳號教材進度彈窗跳章持久化", async () => {
          // 1. 同檔 PDF 重複上傳：驗證重複警告、無裝飾 Emoji、取消另存（+1本）與確認覆蓋（總數不增）
          await mPage.locator('.nav-item[data-action="open-library"]').click();
          await mPage.waitForSelector("#library-modal:not(.hidden)", { timeout: 5000 });
          await mPage.locator('#lib-folder-bar .folder-pill[data-fid="all"]').click();
          const booksBefore = await mPage.locator("#library-list .book-card").count();
          assert(booksBefore >= 4, "U7 完成後書庫應至少有 4 本教材，實際: " + booksBefore);

          const dupPdfFile = {
            name: "oral_path_beta.pdf",
            mimeType: "application/pdf",
            buffer: Buffer.from("%PDF-1.4\n%TITLE:OralPathBeta\n%%EOF")
          };

          // 1A) 第一次重複上傳 -> 取消覆蓋（另存為新教材）
          await mPage.locator('#library-modal button[data-action="open-upload"]').click();
          await mPage.waitForSelector("#upload-modal:not(.hidden)", { timeout: 5000 });
          const [fcDup1] = await Promise.all([
            mPage.waitForEvent("filechooser"),
            mPage.locator("#upload-dropzone").click(),
          ]);
          await fcDup1.setFiles([dupPdfFile]);
          await mPage.waitForFunction(() => document.querySelectorAll("#upload-staged-area .step-card").length === 1, { timeout: 10000 });

          const dupCardText1 = (await mPage.locator('#upload-staged-area .step-card[data-staged-card="0"]').textContent()) || "";
          assert(dupCardText1.includes("書庫已存在相同內容的教材"), "重複內容 PDF 未顯示重複警告: " + dupCardText1);
          assert(!dupCardText1.includes("🖼️"), "暫存上傳卡片不應殘留裝飾性 Emoji: " + dupCardText1);

          mDlgMsgs.length = 0;
          mDlgAction = "dismiss";
          await mPage.locator('#upload-modal button[data-action="upload-commit-save"]').click();
          await mPage.waitForSelector("#upload-modal", { state: "hidden", timeout: 8000 });
          assert(mDlgMsgs.some((m) => m.includes("要覆蓋它嗎")), "重複上傳儲存時未彈出覆蓋確認窗: " + JSON.stringify(mDlgMsgs));

          const booksAfterSaveAs = await mPage.locator("#library-list .book-card").count();
          assert.strictEqual(booksAfterSaveAs, booksBefore + 1, "取消覆蓋應另存為新教材（總數 +1），實際: " + booksAfterSaveAs);

          // 1B) 第二次重複上傳 -> 指定切 2 章並確認覆蓋（書本總數不變）
          await mPage.locator('#library-modal button[data-action="open-upload"]').click();
          await mPage.waitForSelector("#upload-modal:not(.hidden)", { timeout: 5000 });
          const staleCardsCount = await mPage.locator("#upload-staged-area .step-card").count();
          assert.strictEqual(staleCardsCount, 0, "重新開啟上傳視窗不應殘留前次暫存卡片，實際: " + staleCardsCount);
          const [fcDup2] = await Promise.all([
            mPage.waitForEvent("filechooser"),
            mPage.locator("#upload-dropzone").click(),
          ]);
          await fcDup2.setFiles([dupPdfFile]);
          await mPage.waitForFunction(() => document.querySelectorAll("#upload-staged-area .step-card").length === 1, { timeout: 10000 });

          const chCountInput2 = mPage.locator('#upload-staged-area input[data-action="change-staged-chapter-count"][data-sidx="0"]');
          await chCountInput2.waitFor({ state: "visible", timeout: 4000 });
          await chCountInput2.fill("2");
          await chCountInput2.dispatchEvent("change");
          await mPage.waitForFunction(() => {
            const card = document.querySelector('#upload-staged-area .step-card[data-staged-card="0"]');
            return card && card.querySelectorAll(".ch-preview-item").length === 2;
          }, { timeout: 4000 });

          mDlgMsgs.length = 0;
          mDlgAction = "accept";
          await mPage.locator('#upload-modal button[data-action="upload-commit-save"]').click();
          await mPage.waitForSelector("#upload-modal", { state: "hidden", timeout: 8000 });
          assert(mDlgMsgs.some((m) => m.includes("要覆蓋它嗎")), "確認覆蓋前須彈出確認窗: " + JSON.stringify(mDlgMsgs));

          const booksAfterOverwrite = await mPage.locator("#library-list .book-card").count();
          assert.strictEqual(booksAfterOverwrite, booksAfterSaveAs, "確認覆蓋不應新增額外教材，實際: " + booksAfterOverwrite);

          // 2. 非連續跳號教材（index 2 / 5）：驗證進度彈窗顯示、跳章切換與冷重整持久化
          await mPage.goto(url + "/manifest.json", { waitUntil: "domcontentloaded" });
          await mPage.evaluate(async () => {
            const gapBook = {
              id: "book_u8_gap",
              title: "跳號進度專書",
              folderId: "",
              imageMode: "none",
              contentHash: "hash_u8_gap_only",
              chapterCount: 2,
              updatedAt: Date.now(),
              createdAt: Date.now(),
              chapters: [
                { index: 2, title: "第三單元 跳號前章", startPage: 1, endPage: 2, status: "ready", postCount: 1, charCount: 400 },
                { index: 5, title: "第六單元 跳號末章", startPage: 3, endPage: 4, status: "ready", postCount: 1, charCount: 400 },
              ],
            };
            const postGap2 = {
              id: "p_gap_2",
              _bookId: "book_u8_gap",
              _chIdx: 2,
              author: "進度講師",
              handle: "@gap2",
              avatar: "📘",
              chapter: "第三單元 跳號前章",
              text: "這是跳號教材中真實編號為 index 2 的前章內容。",
              quizzes: [],
            };
            const postGap5 = {
              id: "p_gap_5",
              _bookId: "book_u8_gap",
              _chIdx: 5,
              author: "進度講師",
              handle: "@gap5",
              avatar: "📗",
              chapter: "第六單元 跳號末章",
              text: "這是跳號教材中真實編號為 index 5 的末章內容。",
              quizzes: [],
            };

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
              tx.objectStore("kv").put([gapBook], "books_v3");
              tx.objectStore("kv").put({
                books: [gapBook],
                folders: [],
                currentBookId: "book_u8_gap",
                selectedChapterIdx: 5,
                bookmarks: {},
                quizResults: {},
              }, "profile_v3");
              tx.objectStore("chapters").put({ bookId: "book_u8_gap", index: 2, rawText: "跳號前章原文".repeat(20), posts: [postGap2], pageImages: {} }, "book_u8_gap__2");
              tx.objectStore("chapters").put({ bookId: "book_u8_gap", index: 5, rawText: "跳號末章原文".repeat(20), posts: [postGap5], pageImages: {} }, "book_u8_gap__5");
              tx.oncomplete = () => res();
              tx.onerror = () => rej(tx.error);
            });
            db.close();
            Object.keys(localStorage).forEach((k) => {
              if (k.includes("reading_state")) localStorage.removeItem(k);
            });
            localStorage.removeItem("xstudy_gen_queue_v1");
          });

          await mPage.goto(url + "/", { waitUntil: "domcontentloaded" });
          await mPage.waitForSelector('article.tweet-card[data-post-id="p_gap_5"]', { timeout: 8000 });

          // 點擊推文卡章節標籤開啟進度彈窗，驗證跳號末章顯示為 2 / 2 與 100%（不爆框成 300%）
          await mPage.locator('article.tweet-card[data-post-id="p_gap_5"] [data-action="open-progress-modal"]').click();
          await mPage.waitForSelector("#progress-modal:not(.hidden)", { timeout: 5000 });
          const pmInfo1 = await mPage.evaluate(() => {
            const body = document.getElementById("progress-modal-body");
            const txt = body ? body.textContent || "" : "";
            const html = body ? body.innerHTML || "" : "";
            const activeItem = body ? body.querySelector('.progress-item.active-progress') : null;
            return {
              txt,
              html,
              activeCh: activeItem ? activeItem.getAttribute("data-ch") : null,
              activeBook: activeItem ? activeItem.getAttribute("data-book-id") : null,
            };
          });
          assert(pmInfo1.txt.includes("第 2 / 2 章"), "跳號末章進度文字應為第 2 / 2 章: " + pmInfo1.txt);
          assert(pmInfo1.html.includes("width:100%"), "跳號末章進度條應封頂 100% 而非 300%");
          assert.strictEqual(pmInfo1.activeBook, "book_u8_gap", "進度彈窗項目須帶正確 data-book-id");
          assert.strictEqual(pmInfo1.activeCh, "5", "目前章節應標記為跳號 index 5");

          // 點擊跳號前章（data-ch="2"）跳轉，驗證彈窗關閉並切出 p_gap_2
          await mPage.locator('#progress-modal-body .progress-item[data-action="jump-progress-chapter"][data-book-id="book_u8_gap"][data-ch="2"]').click();
          await mPage.waitForSelector("#progress-modal", { state: "hidden", timeout: 4000 });
          await mPage.waitForSelector('article.tweet-card[data-post-id="p_gap_2"]', { timeout: 6000 });

          // 再次打開進度彈窗驗證更新為 1 / 2 與 50%，接著關閉
          await mPage.locator('article.tweet-card[data-post-id="p_gap_2"] [data-action="open-progress-modal"]').click();
          await mPage.waitForSelector("#progress-modal:not(.hidden)", { timeout: 4000 });
          const pmInfo2 = await mPage.evaluate(() => {
            const body = document.getElementById("progress-modal-body");
            return {
              txt: body ? body.textContent || "" : "",
              html: body ? body.innerHTML || "" : "",
            };
          });
          assert(pmInfo2.txt.includes("第 1 / 2 章"), "跳轉前章後進度文字應為第 1 / 2 章: " + pmInfo2.txt);
          assert(pmInfo2.html.includes("width:50%"), "跳轉前章後進度條應為 50%");
          await mPage.locator('#progress-modal button[data-action="close-modal"]').click();
          await mPage.waitForSelector("#progress-modal", { state: "hidden", timeout: 4000 });

          // 冷重整驗證進度彈窗跳章已同步持久化至跳號 index 2
          await mPage.waitForTimeout(300);
          await mPage.reload({ waitUntil: "domcontentloaded" });
          await mPage.waitForSelector('article.tweet-card[data-post-id="p_gap_2"]', { timeout: 8000 });
          assert.strictEqual(mErrors.length, 0, "U8 執行期間觸發未捕捉 JS 錯誤: " + mErrors.join(" | "));
        });

      } finally {
        releaseMainAi();
        await mCtx.close();
      }
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n[Playwright UI 測試總結] 通過 ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

runSuite().catch((err) => {
  console.error("UI 測試執行崩潰:", err);
  process.exit(1);
});
