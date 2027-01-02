"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

function getAppHash(rootDir) {
  const buf = fs.readFileSync(path.join(rootDir || ROOT, "app.js"));
  return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 12);
}

function loadCheckpoint(filePath, expectedHash) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (expectedHash && parsed && parsed.appHash !== expectedHash) {
      return { appHash: expectedHash, passed: {}, failed: {} };
    }
    return {
      appHash: (parsed && parsed.appHash) || expectedHash || "",
      passed: parsed && typeof parsed.passed === "object" ? parsed.passed : {},
      failed: parsed && typeof parsed.failed === "object" ? parsed.failed : {},
    };
  } catch (_) {
    return { appHash: expectedHash || "", passed: {}, failed: {} };
  }
}

function saveCheckpoint(filePath, cp) {
  fs.writeFileSync(filePath, JSON.stringify(cp, null, 2) + "\n", "utf8");
}

function startStaticServer(opts) {
  const o = opts || {};
  const rootDir = o.rootDir || ROOT;
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanPath = (req.url || "/").split("?")[0];
      if (o.withEmptyPage && cleanPath === "/__test_empty__") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<!doctype html><html><body></body></html>");
        return;
      }
      const rel = cleanPath === "/" ? "index.html" : cleanPath.replace(/^\/+/, "");
      const filePath = path.resolve(rootDir, rel);
      if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      const headers = { "Content-Type": MIME[ext] || "application/octet-stream" };
      if (o.noStore) headers["Cache-Control"] = "no-store";
      res.writeHead(200, headers);
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, url: "http://127.0.0.1:" + server.address().port });
    });
  });
}

async function pollUntil(fn, timeoutMs, desc, intervalMs) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  const step = intervalMs || 75;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, step));
  }
  throw new Error("等待逾時: " + desc + (lastErr ? " | " + lastErr.message : ""));
}

async function readIdb(page) {
  return page.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const req = indexedDB.open("XStudyPersistentDB_v6", 6);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const out = await new Promise((res, rej) => {
      const tx = db.transaction(["kv", "chapters"], "readonly");
      const kv = tx.objectStore("kv");
      const chs = tx.objectStore("chapters");
      const rBooks = kv.get("books_v3");
      const rFolders = kv.get("folders_v5");
      const rProf = kv.get("profile_v3");
      const rKeys = chs.getAllKeys();
      const rVals = chs.getAll();
      tx.oncomplete = () => {
        const chMap = {};
        const keys = rKeys.result || [];
        const vals = rVals.result || [];
        for (let i = 0; i < keys.length; i++) chMap[String(keys[i])] = vals[i];
        res({
          books: Array.isArray(rBooks.result) ? rBooks.result : [],
          folders: rFolders.result !== undefined ? rFolders.result : null,
          profile: rProf.result || null,
          chapterKeys: keys.map(String),
          chapters: chMap,
        });
      };
      tx.onerror = () => rej(tx.error);
    });
    db.close();
    return out;
  });
}

async function closeModalIfOpen(page, modalId) {
  const modal = page.locator("#" + modalId + ":not(.hidden)");
  if ((await modal.count()) > 0) {
    const btn = page.locator("#" + modalId + ' button[data-action="close-modal"]');
    if ((await btn.count()) > 0) {
      await btn.first().click();
      await page.waitForSelector("#" + modalId + ".hidden", { state: "attached", timeout: 5000 });
    }
  }
}

async function deleteBookViaUI(page, bookId, pollDesc) {
  const dlg = page.locator("#custom-dialog:not(.hidden)");
  if ((await dlg.count()) > 0) {
    await page.keyboard.press("Escape");
    await page.waitForSelector("#custom-dialog.hidden", { state: "attached", timeout: 3000 }).catch(() => {});
  }
  await closeModalIfOpen(page, "settings-modal");
  if ((await page.locator("#library-modal:not(.hidden)").count()) === 0) {
    await page.locator('.nav-item[data-action="open-library"]').click();
    await page.waitForSelector("#library-modal:not(.hidden)", { state: "visible", timeout: 5000 });
  }
  const allTab = page.locator('#lib-folder-bar .folder-pill[data-fid="all"]');
  if ((await allTab.count()) > 0 && (await page.locator(`#library-list [data-action="open-book-menu"][data-book-id="${bookId}"]`).count()) === 0) {
    await allTab.click();
  }
  await page.waitForSelector(`#library-list [data-action="open-book-menu"][data-book-id="${bookId}"]`, { state: "visible", timeout: 5000 });
  await page.locator(`#library-list [data-action="open-book-menu"][data-book-id="${bookId}"]`).click();
  await page.waitForSelector(`button[data-action="menu-delete-book"][data-book-id="${bookId}"]`, { state: "visible", timeout: 5000 });
  await page.locator(`button[data-action="menu-delete-book"][data-book-id="${bookId}"]`).click();
  await page.waitForSelector(`button[data-action="confirm-delete-book"][data-book-id="${bookId}"]`, { state: "visible", timeout: 5000 });
  await page.locator(`button[data-action="confirm-delete-book"][data-book-id="${bookId}"]`).click();
  await pollUntil(
    async () => (await page.locator(`#library-list [data-action="open-book-menu"][data-book-id="${bookId}"]`).count()) === 0,
    5000,
    pollDesc || `書櫃移除 ${bookId}`
  );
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

async function assertPageHealthy(page, opts) {
  const o = opts || {};
  const result = await page.evaluate((selectors) => {
    const issues = [];
    const targetSel = selectors && selectors.length ? selectors.join(",") : ".tweet-text, .deep-read-body, .deep-comment-text, article.tweet-card";
    const containers = Array.from(document.querySelectorAll(targetSel)).filter((el) => el.offsetParent !== null);
    const bareLatexRe = /(?<!\\)\$[^$\n]*\\[a-zA-Z]+[^$\n]*\$|\\(?:psi|sqrt|frac)\b/;
    for (const el of containers) {
      const clone = el.cloneNode(true);
      clone.querySelectorAll(".katex, .katex-display, script, style").forEach((n) => n.remove());
      const txt = clone.textContent || "";
      const m = txt.match(bareLatexRe);
      if (m) {
        issues.push("殘留未渲染裸 LaTeX: " + m[0].slice(0, 60));
        break;
      }
    }

    const inlineKatex = Array.from(document.querySelectorAll(":not(.katex-display) > .katex")).filter((el) => el.offsetParent !== null);
    for (const el of inlineKatex) {
      const oy = getComputedStyle(el).overflowY;
      if (oy === "auto" || oy === "scroll") {
        issues.push("行內 .katex 出現垂直捲軸: overflowY=" + oy);
        break;
      }
    }

    if (document.documentElement.scrollWidth > window.innerWidth + 1) {
      issues.push("整頁水平溢位: scrollWidth=" + document.documentElement.scrollWidth + " > innerWidth=" + window.innerWidth);
    }

    const paths = Array.from(document.querySelectorAll(".katex svg path")).filter((el) => {
      const svg = el.closest("svg");
      return svg && svg.getBoundingClientRect().width > 0;
    });
    let maxPathLen = 0;
    for (const p of paths) {
      const d = p.getAttribute("d") || "";
      if (d.includes("<br>")) {
        issues.push(".katex svg path d 屬性包含 <br>: " + d.slice(0, 80));
        break;
      }
      const len = typeof p.getTotalLength === "function" ? p.getTotalLength() : 0;
      if (len > maxPathLen) maxPathLen = len;
      if (!(len > 0)) {
        issues.push(".katex svg path getTotalLength() <= 0");
        break;
      }
    }

    return {
      issues,
      inlineCount: inlineKatex.length,
      svgPathCount: paths.length,
      maxPathLen,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  }, o.selectors || null);

  if (result.issues.length > 0) {
    throw new Error("畫面健康體檢失敗: " + result.issues.join(" | "));
  }
  return result;
}

module.exports = {
  ROOT,
  MIME,
  getAppHash,
  loadCheckpoint,
  saveCheckpoint,
  startStaticServer,
  pollUntil,
  readIdb,
  closeModalIfOpen,
  deleteBookViaUI,
  openIsolatedPage,
  assertPageHealthy,
};
