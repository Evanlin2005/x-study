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
        await check("U4 80 筆長佇列預設 50 筆預覽、展開全部與收合正常", async () => {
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
          assert.strictEqual(qErrors.length, 0, "長佇列操作觸發 JS 錯誤: " + qErrors.join(" | "));
        });
      } finally {
        releaseQAi();
        await qCtx.close();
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
