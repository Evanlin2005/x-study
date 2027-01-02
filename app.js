(function () {
  "use strict";
  const XS_PROMPTS = (globalThis.XStudy && globalThis.XStudy.prompts) || {};
  const XS_PDF_SPLIT = (globalThis.XStudy && globalThis.XStudy.pdfSplit) || {};
  const XS_POST_RENDER = (globalThis.XStudy && globalThis.XStudy.postRender) || {};
  const XS_QUEUE_UI = (globalThis.XStudy && globalThis.XStudy.queueUi) || {};
  function stripTocLines(text) {
    return XS_PDF_SPLIT.stripTocLines(text);
  }
  function isTocChapter(title, rawText, hasVisualOrScanned) {
    return XS_PDF_SPLIT.isTocChapter(title, rawText, hasVisualOrScanned);
  }

  // =========================================================================
  // 1. 常數與開箱即用範例教材（牙體形態學精選章節）
  // =========================================================================
  const APP_VERSION = "v6.0";
  const DENT_SAMPLE_ID = "dent_morph_sample";
  const DEFAULT_GDRIVE_CLIENT_ID = "395004221140-5fck0gp3tt99jh14doc1a7i1mbf182ks.apps.googleusercontent.com";

  function getDriveClientId() {
    const idIn = document.getElementById("drive-client-id-input");
    return (idIn && idIn.value.trim()) ||
           localStorage.getItem("gasClientId") ||
           (DriveSync.cfg && DriveSync.cfg.clientId) ||
           DEFAULT_GDRIVE_CLIENT_ID;
  }

  let gdriveAccessToken = "";
  let gdriveTokenExpiresAt = 0;

  function loadGDriveTokenFromStorage() {
    try {
      const raw = localStorage.getItem("xstudy_gdrive_token");
      if (!raw) return;
      const data = JSON.parse(raw);
      if (data && data.accessToken && data.expiresAt && Date.now() < data.expiresAt) {
        gdriveAccessToken = data.accessToken;
        gdriveTokenExpiresAt = data.expiresAt;
      } else {
        localStorage.removeItem("xstudy_gdrive_token");
      }
    } catch (e) {
      localStorage.removeItem("xstudy_gdrive_token");
    }
  }
  loadGDriveTokenFromStorage();

  function isGDriveLoggedIn() {
    return !!(gdriveAccessToken && Date.now() < gdriveTokenExpiresAt - 60000);
  }

  let _lastUnauthToastAt = 0;

  function handleGDriveUnauthorized() {
    gdriveAccessToken = "";
    gdriveTokenExpiresAt = 0;
    try {
      localStorage.removeItem("xstudy_gdrive_token");
    } catch (e) {}
    if (DriveSync.cfg) DriveSync.cfg.connected = false;
    DriveSync.setStatus("local");
    updateCloudSettingsUI();
    const nowTs = Date.now();
    if (nowTs - _lastUnauthToastAt > 30000) {
      _lastUnauthToastAt = nowTs;
      showToast("雲端登入已過期，點此一鍵續連", function () { handleDriveConnect(); });
    }
  }

  async function fetchGDrive(url, options = {}) {
    if (!gdriveAccessToken) {
      handleGDriveUnauthorized();
      throw new Error("HTTP 401 Unauthorized");
    }
    const opts = Object.assign({}, options);
    opts.headers = Object.assign({}, opts.headers, {
      Authorization: `Bearer ${gdriveAccessToken}`
    });
    const res = await fetch(url, opts);
    if (res.status === 401) {
      handleGDriveUnauthorized();
      throw new Error("HTTP 401 Unauthorized");
    }
    return res;
  }

  function requestGDriveToken(options) {
    const opts = options || {};
    const isSilent = !!opts.silent;
    return new Promise((resolve, reject) => {
      try {
        if (!window.google || !google.accounts || !google.accounts.oauth2) {
          reject(new Error("Google Identity Services SDK 未載入"));
          return;
        }
        let savedHint = "";
        try {
          savedHint = localStorage.getItem("xstudy_gdrive_hint") || "";
        } catch (e) {}

        let settled = false;
        let timer = null;
        const finishResolve = (val) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          resolve(val);
        };
        const finishReject = (err) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          reject(err);
        };

        if (isSilent) {
          timer = setTimeout(() => {
            finishReject(new Error("silent_timeout"));
          }, 7000);
        }

        const clientCfg = {
          client_id: getDriveClientId(),
          scope: "https://www.googleapis.com/auth/drive.file",
          callback: async (response) => {
            try {
              if (!response || response.error || !response.access_token) {
                const errMsg = (response && response.error) ? response.error : "未取得有效 Access Token";
                finishReject(new Error(errMsg));
                return;
              }
              gdriveAccessToken = response.access_token;
              _lastUnauthToastAt = 0;
              window._silentRenewNotified = false;
              const expiresIn = parseInt(response.expires_in, 10) || 3600;
              gdriveTokenExpiresAt = Date.now() + ((expiresIn - 60) * 1000);
              try {
                localStorage.setItem("xstudy_gdrive_token", JSON.stringify({
                  accessToken: gdriveAccessToken,
                  expiresAt: gdriveTokenExpiresAt
                }));
              } catch (e) {}

              try {
                const aboutRes = await fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", {
                  headers: { Authorization: "Bearer " + gdriveAccessToken }
                });
                if (aboutRes.ok) {
                  const aboutData = await aboutRes.json();
                  if (aboutData && aboutData.user && aboutData.user.emailAddress) {
                    localStorage.setItem("xstudy_gdrive_hint", aboutData.user.emailAddress);
                  }
                }
              } catch (e) {}

              finishResolve(gdriveAccessToken);
            } catch (err) {
              console.error("[GIS Callback Error]", err);
              finishReject(err);
            }
          },
          error_callback: (err) => {
            const errInfo = (err && (err.type || err.message)) ? (err.type || err.message) : "授權視窗關閉或出錯";
            finishReject(new Error(errInfo));
          }
        };

        if (savedHint && !opts.forceAccountSelect) {
          clientCfg.hint = savedHint;
        }

        const client = google.accounts.oauth2.initTokenClient(clientCfg);

        let reqOpts = {};
        if (isSilent) {
          reqOpts.prompt = "";
        } else if (savedHint && !opts.forceAccountSelect) {
          reqOpts.prompt = "";
        } else {
          reqOpts.prompt = "select_account";
        }
        client.requestAccessToken(reqOpts);
      } catch (err) {
        reject(err);
      }
    });
  }

  let _silentRenewInFlight = false;
  let _lastSilentRenewFailAt = 0;

  async function trySilentGDriveRenew(opts) {
    if (_silentRenewInFlight) return false;
    if (Date.now() - _lastSilentRenewFailAt < 180000) return false;
    if (gdriveAccessToken && Date.now() < gdriveTokenExpiresAt - 600000) return true;
    const hasConnectedBefore = (DriveSync.cfg && DriveSync.cfg.connected) || localStorage.getItem("xstudy_gdrive_hint") || localStorage.getItem("xstudy_gdrive_token");
    const autoSyncEnabled = !(DriveSync.cfg && DriveSync.cfg.autoSync === false);
    if (!hasConnectedBefore || !autoSyncEnabled) return false;

    if (!window.google || !google.accounts || !google.accounts.oauth2) {
      await new Promise(r => setTimeout(r, 1200));
      if (!window.google || !google.accounts || !google.accounts.oauth2) return false;
    }

    _silentRenewInFlight = true;
    try {
      await requestGDriveToken({ silent: true });
      if (DriveSync.cfg) DriveSync.cfg.connected = true;
      updateCloudSettingsUI();
      if (typeof DriveSync.autoCheckRemoteOnBoot === "function") {
        DriveSync.autoCheckRemoteOnBoot();
      }
      _silentRenewInFlight = false;
      return true;
    } catch (err) {
      _silentRenewInFlight = false;
      _lastSilentRenewFailAt = Date.now();
      const runOpts = opts || {};
      if (runOpts.notifyOnFail && !window._silentRenewNotified) {
        window._silentRenewNotified = true;
        showToast("雲端連線待續期，點此一鍵續連 ", function () { handleDriveConnect(); });
      }
      return false;
    }
  }

  const YGGDRASIL_SVG =
    "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 675">' +
        '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e293b"/></linearGradient></defs>' +
        '<rect width="1200" height="675" fill="url(#bg)"/>' +
        '<text x="600" y="60" fill="#38bdf8" font-size="30" font-weight="bold" text-anchor="middle" font-family="sans-serif">世界樹 Yggdrasil — 九大世界三層結構圖 (HD 高畫質範例附圖)</text>' +
        '<line x1="600" y1="108" x2="600" y2="590" stroke="#92400e" stroke-width="24" stroke-linecap="round"/>' +
        '<ellipse cx="600" cy="175" rx="360" ry="64" fill="rgba(56,189,248,0.16)" stroke="#38bdf8" stroke-width="2.5"/>' +
        '<text x="600" y="168" fill="#f8fafc" font-size="24" font-weight="bold" text-anchor="middle" font-family="sans-serif">上層：阿斯嘉特 (Asgard) · 華納海姆 · 亞爾夫海姆</text>' +
        '<text x="600" y="204" fill="#94a3b8" font-size="18" text-anchor="middle" font-family="sans-serif">阿薩神族 / 華納神族 / 光明精靈居住領域</text>' +
        '<ellipse cx="600" cy="350" rx="420" ry="70" fill="rgba(16,185,129,0.16)" stroke="#10b981" stroke-width="2.5"/>' +
        '<text x="600" y="344" fill="#f8fafc" font-size="24" font-weight="bold" text-anchor="middle" font-family="sans-serif">中層：米德加爾特 (人類) · 約頓海姆 (巨人) · 斯瓦塔爾法海姆 (矮人)</text>' +
        '<text x="600" y="380" fill="#94a3b8" font-size="18" text-anchor="middle" font-family="sans-serif">彩虹橋 Bifröst 連接阿斯嘉特與人類世界，由海姆達爾日夜守衛</text>' +
        '<ellipse cx="600" cy="530" rx="390" ry="68" fill="rgba(244,63,94,0.16)" stroke="#f43f5e" stroke-width="2.5"/>' +
        '<text x="600" y="524" fill="#f8fafc" font-size="24" font-weight="bold" text-anchor="middle" font-family="sans-serif">下層：赫爾海姆 (冥界) · 尼福爾海姆 (霧) · 穆斯貝爾海姆 (火)</text>' +
        '<text x="600" y="560" fill="#fda4af" font-size="18" text-anchor="middle" font-family="sans-serif">樹底毒龍尼德霍格 (Níðhöggr) 不斷啃咬世界樹樹根</text>' +
        "</svg>",
    );

  const SAMPLE_BOOKS_SEED = {
    [DENT_SAMPLE_ID]: {
      0: {
        rawText: "第一章 Dental Anomalies 牙齒發育異常概論",
        imageMode: "none",
        pageImages: {},
        posts: [
          {
            id: "dm_1",
            chapter: "Ch.1 Dental Anomalies",
            avatar: "🦷",
            author: "牙體形態學小達人",
            handle: "@dent_morph_tw",
            text: "講到牙齒異常不要只會看長相！生物體的正常其實是一個很大的範圍，只要超過這個範圍就叫 **Anomaly**。不只是形狀，連 **數目、型態、顏色、質地與排列** 的偏差都算喔！",
            sourcePage: 1,
            needsImage: false,
            quote: {
              avatar: "📘",
              author: "B14共筆長",
              handle: "@b14_notes",
              text: "補充口訣：標準只有一種但變異無限多種，臨床上一切以病人最佳處置方式為主！",
            },
            quizzes: [
              {
                q: "下列關於 Dental Anomaly（牙齒異常）的敘述何者正確？",
                opts: [
                  "生物體正常是一個固定點不能變動",
                  "僅包含牙齒形狀與數目的異常",
                  "涵蓋形狀、數目、型態、顏色、質地與排列的偏差",
                  "只要跟別人不一樣就必須拔除",
                ],
                ans: 2,
                exp: "Anomaly 涵蓋形狀、數目、型態、顏色、質地與排列等各維度的偏差。",
              },
            ],
          },
        ],
      },
      1: {
        rawText: "第二章 Un-Erupted vs. Impacted Teeth 未萌發牙與阻生齒",
        imageMode: "none",
        pageImages: {},
        posts: [
          {
            id: "dm_2",
            chapter: "Ch.2 未萌發牙與阻生齒",
            avatar: "🩺",
            author: "口腔外科學長",
            handle: "@os_senior",
            text: "牙齒長不出來不要只會怪它懶！**Un-Erupted Teeth** 是本身完全缺乏主動萌發力量，拿掉障礙物也沒救；至於 **Impacted Teeth（阻生齒）** 只是被鄰牙或骨頭路障擋住，清除障礙後仍具備萌發潛力！",
            sourcePage: 3,
            needsImage: false,
            quote: {
              avatar: "💡",
              author: "國考必考對比",
              handle: "@nbde_tip",
              text: "考題最愛問兩者最大差異：有沒有「主動萌發力量 (eruptive force)」！",
            },
            quizzes: [
              {
                q: "Un-Erupted Teeth 與 Impacted Teeth 最核心的區別為何？",
                opts: [
                  "Un-Erupted Teeth 缺乏主動萌發力量，移除障礙仍無法自行萌發",
                  "Impacted Teeth 完全沒有牙根",
                  "Un-Erupted Teeth 只發生在乳牙",
                  "兩者定義完全相同",
                ],
                ans: 0,
                exp: "Impacted Teeth 只是受物理阻擋但具萌發力；Un-Erupted Teeth 則本身缺乏萌發力量。",
              },
            ],
          },
        ],
      },
    },
  };

  // =========================================================================
  // 2. 工具函式、嚴格頭像清洗器、內容指紋雜湊
  // =========================================================================
  const FALLBACK_EMOJIS = XS_POST_RENDER.FALLBACK_EMOJIS;
  function sanitizeAvatar(raw, seed) { return XS_POST_RENDER.sanitizeAvatar(raw, seed); }
  function stablePostFallbackId(p, idx) { return XS_POST_RENDER.stablePostFallbackId(p, idx); }
  function sanitizePosts(posts) { return XS_POST_RENDER.sanitizePosts(posts); }
  function computeContentHash(text) { return XS_POST_RENDER.computeContentHash(text); }
  function escapeHtml(str) { return XS_POST_RENDER.escapeHtml(str); }
  function fixMathExpr(expr) { return XS_POST_RENDER.fixMathExpr(expr); }
  function renderHighlightText(text) { return XS_POST_RENDER.renderHighlightText(text); }
  function splitImgGuide(text) { return XS_POST_RENDER.splitImgGuide(text); }

  function copyText(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } catch (e) {}
    ta.remove();
  }

  function getEffectiveApiKey() {
    try {
      return ((typeof state !== "undefined" && state && state.customApiKey) || localStorage.getItem("xstudy_gemini_api_key") || "").trim();
    } catch (e) {
      return ((typeof state !== "undefined" && state && state.customApiKey) || "").trim();
    }
  }

  function showToast(msg, onClickOrOpts, extraOpts) {
    return window.XStudy.uiKit.showToast(msg, onClickOrOpts, extraOpts);
  }

  // =========================================================================
  // 3. Google Apps Script 程式碼產生器 (精準檔名覆寫 Upsert，支援 save_index / save_book / delete_book / load_all / archive_html)
  // =========================================================================
  function buildGasCode(secretKey, folderName) {
    const s = String(secretKey || "xstudy-2026-secret").replace(/"/g, '\\"');
    const f = String(folderName || "X-Study_推學教材庫").replace(/"/g, '\\"');
    return [
      "// X-Study 推學 v6.0 — Google 雲端硬碟輕重分離即時同步橋接腳本",
      'const SECRET_KEY = "' + s + '";',
      'const DEFAULT_FOLDER = "' + f + '";',
      "",
      "function getOrCreateFolder_(parent, name) {",
      "  var it = parent ? parent.getFoldersByName(name) : DriveApp.getFoldersByName(name);",
      "  return it.hasNext() ? it.next() : (parent ? parent.createFolder(name) : DriveApp.createFolder(name));",
      "}",
      "",
      "// Deterministic Upsert：依精準檔名覆寫原檔，杜絕重複副本",
      "function upsertFile_(folder, filename, text, mime) {",
      "  var files = folder.getFilesByName(filename);",
      "  if (files.hasNext()) {",
      "    var first = files.next();",
      "    first.setContent(text);",
      "    while (files.hasNext()) { files.next().setTrashed(true); }",
      "  } else {",
      "    folder.createFile(filename, text, mime || MimeType.PLAIN_TEXT);",
      "  }",
      "}",
      "",
      "function readJson_(folder, filename) {",
      "  var files = folder.getFilesByName(filename);",
      "  if (!files.hasNext()) return null;",
      "  try { return JSON.parse(files.next().getBlob().getDataAsString()); } catch (e) { return null; }",
      "}",
      "",
      "function trashFile_(folder, filename) {",
      "  var files = folder.getFilesByName(filename);",
      "  while (files.hasNext()) { files.next().setTrashed(true); }",
      "}",
      "",
      "function jsonRes_(obj) {",
      "  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);",
      "}",
      "",
      'function doGet() { return jsonRes_({ ok: true, service: "X-Study Drive Sync v6.0" }); }',
      "",
      "function doPost(e) {",
      "  try {",
      '    var body = JSON.parse((e && e.postData && e.postData.contents) || "{}");',
      '    if (body.secret !== SECRET_KEY) return jsonRes_({ ok: false, error: "密鑰錯誤，請確認網頁端與 Code.gs 的 SECRET_KEY 一致" });',
      "    var folder = getOrCreateFolder_(null, body.folderName || DEFAULT_FOLDER);",
      "    var act = body.action;",
      '    if (act === "ping") {',
      "      var count = 0; var it = folder.getFiles(); while (it.hasNext()) { it.next(); count++; }",
      "      return jsonRes_({ ok: true, folderName: folder.getName(), fileCount: count });",
      "    }",
      '    if (act === "save_index" || act === "pushIndex") { upsertFile_(folder, "settings_index.json", JSON.stringify(body.data)); return jsonRes_({ ok: true }); }',
      '    if (act === "load_index" || act === "pullIndex") { return jsonRes_({ ok: true, data: readJson_(folder, "settings_index.json") || readJson_(folder, "library_index.json") || readJson_(folder, "xstudy_manifest.json") }); }',
      '    if (act === "save_book" || act === "pushBook") { upsertFile_(folder, "book_" + body.bookId + ".json", JSON.stringify(body.data)); return jsonRes_({ ok: true }); }',
      '    if (act === "load_book" || act === "pullBook") { return jsonRes_({ ok: true, data: readJson_(folder, "book_" + body.bookId + ".json") }); }',
      '    if (act === "delete_book" || act === "deleteBook") { trashFile_(folder, "book_" + body.bookId + ".json"); return jsonRes_({ ok: true }); }',
      '    if (act === "archive_html" || act === "archiveHtml") {',
      '      var vFolder = getOrCreateFolder_(folder, "Versions");',
      '      var fname = body.fileName || "X-Study_v6.0.html";',
      '      upsertFile_(vFolder, fname, body.htmlContent || "", MimeType.HTML);',
      '      return jsonRes_({ ok: true, fileName: fname, folderName: "Versions" });',
      "    }",
      '    if (act === "load_all" || act === "pull_full") {',
      '      var idxData = readJson_(folder, "settings_index.json") || readJson_(folder, "library_index.json") || readJson_(folder, "xstudy_manifest.json");',
      "      var booksData = {}; var legacyChapters = {}; var it2 = folder.getFiles();",
      "      while (it2.hasNext()) {",
      "        var file = it2.next(); var nm = file.getName();",
      '        if (nm.indexOf("book_") === 0 && nm.slice(-5) === ".json") {',
      "          try { booksData[nm.slice(5, -5)] = JSON.parse(file.getBlob().getDataAsString()); } catch (err) {}",
      '        } else if (nm.indexOf("chapter_") === 0 && nm.slice(-5) === ".json") {',
      "          try { legacyChapters[nm.slice(0, -5)] = JSON.parse(file.getBlob().getDataAsString()); } catch (err) {}",
      "        }",
      "      }",
      "      return jsonRes_({ ok: true, index: idxData, books: booksData, legacyChapters: legacyChapters });",
      "    }",
      '    return jsonRes_({ ok: false, error: "未知動作: " + act });',
      "  } catch (err) { return jsonRes_({ ok: false, error: String(err) }); }",
      "}",
    ].join("\n");
  }

  // =========================================================================
  // 4. 持久化儲存層 (XStudyPersistentDB_v6，自動遷移舊版資料)
  // =========================================================================
  const PersistentDB = (function () {
    let dbPromise = null;
    function open() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise(function (resolve) {
        if (!window.indexedDB) {
          resolve(null);
          return;
        }
        try {
          const req = indexedDB.open("XStudyPersistentDB_v6", 6);
          req.onupgradeneeded = function () {
            const db = req.result;
            if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
            if (!db.objectStoreNames.contains("chapters"))
              db.createObjectStore("chapters");
          };
          req.onsuccess = function () {
            resolve(req.result);
          };
          req.onerror = function () {
            resolve(null);
          };
        } catch (e) {
          resolve(null);
        }
      });
      return dbPromise;
    }
    async function op(store, mode, fn) {
      const db = await open();
      if (!db) return null;
      return new Promise(function (res) {
        try {
          const tx = db.transaction(store, mode);
          const req = fn(tx.objectStore(store));
          req.onsuccess = function () {
            res(req.result !== undefined ? req.result : null);
          };
          req.onerror = function () {
            res(null);
          };
        } catch (e) {
          res(null);
        }
      });
    }
    return {
      cleanupLegacyLocalStorage() {
        try {
          if (typeof localStorage === "undefined") return 0;
          const oldPrefixes = ["xstudy_v5_", "xstudy_v4_", "xstudy_v3_"];
          const heavyV6Keys = ["xstudy_v6_books_v3", "xstudy_v6_profile_v3"];
          const toDelete = [];
          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key) continue;
            if (oldPrefixes.some(function (p) { return key.indexOf(p) === 0; }) || heavyV6Keys.indexOf(key) !== -1) {
              toDelete.push(key);
            }
          }
          toDelete.forEach(function (key) {
            try { localStorage.removeItem(key); } catch (_) {}
          });
          return toDelete.length;
        } catch (e) {
          return 0;
        }
      },
      async setKV(k, v) {
        await op("kv", "readwrite", function (s) {
          return s.put(v, k);
        });
        const heavyKeys = { books_v3: true, profile_v3: true };
        try {
          if (heavyKeys[k]) {
            localStorage.removeItem("xstudy_v6_" + k);
            if (k === "books_v3" && !window.__legacyLsCleaned) {
              window.__legacyLsCleaned = true;
              this.cleanupLegacyLocalStorage();
            }
          } else {
            const serialized = JSON.stringify(v);
            if (serialized && serialized.length <= 65536) {
              localStorage.setItem("xstudy_v6_" + k, serialized);
            } else {
              localStorage.removeItem("xstudy_v6_" + k);
            }
          }
        } catch (e) {}
      },
      async getKV(k) {
        const v = await op("kv", "readonly", function (s) {
          return s.get(k);
        });
        if (v !== null) return v;
        try {
          const prefixes = [
            "xstudy_v6_",
            "xstudy_v5_",
            "xstudy_v4_",
            "xstudy_v3_",
          ];
          for (let i = 0; i < prefixes.length; i++) {
            const raw = localStorage.getItem(prefixes[i] + k);
            if (raw) return JSON.parse(raw);
          }
        } catch (e) {}
        return null;
      },
      setChapter: function (k, v) {
        return op("chapters", "readwrite", function (s) {
          return s.put(v, k);
        });
      },
      getChapter: function (k) {
        return op("chapters", "readonly", function (s) {
          return s.get(k);
        });
      },
      deleteChapter: function (k) {
        return op("chapters", "readwrite", function (s) {
          return s.delete(k);
        });
      },
      async clearAll() {
        await op("kv", "readwrite", function (s) {
          return s.clear();
        });
        await op("chapters", "readwrite", function (s) {
          return s.clear();
        });
      },
    };
  })();

  // =========================================================================
  // 5. 延遲載入 PDF.js & 全 A 輕重分離 1.5 秒合併同步引擎
  // =========================================================================
  let pdfJsLoading = null;
  function ensurePdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (pdfJsLoading) return pdfJsLoading;
    pdfJsLoading = new Promise(function (resolve, reject) {
      const sc = document.createElement("script");
      sc.src =
        "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
      sc.async = true;
      sc.onload = function () {
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
          resolve(window.pdfjsLib);
        } else reject(new Error("PDF.js 載入失敗"));
      };
      sc.onerror = function () {
        reject(new Error("無法載入 PDF.js，請檢查網路或改傳 TXT/MD"));
      };
      document.head.appendChild(sc);
    });
    return pdfJsLoading;
  }

  function validateGasUrl(url) {
    const u = String(url || "").trim();
    if (!u)
      return {
        ok: false,
        reason: "請先貼上 Google Apps Script 部署後的網址。",
      };
    if (!u.startsWith("https://script.google.com/")) {
      return {
        ok: false,
        reason:
          "網址開頭不正確，必須以 <code>https://script.google.com/</code> 開頭。",
      };
    }
    if (u.endsWith("/dev")) {
      return {
        ok: false,
        reason:
          "你貼到的是測試版網址 (<code>/dev</code>)，外部網頁無法存取！請部署正式版並複製結尾為 <code>/exec</code> 的網址。",
      };
    }
    if (!u.endsWith("/exec")) {
      return {
        ok: false,
        reason:
          "網址結尾必須是 <code>/exec</code>（請回到 Apps Script 點「複製」按鈕取得完整網址）。",
      };
    }
    return { ok: true };
  }

  const PREFERRED_DRIVE_FOLDER_KEY = "xstudy_drive_preferred_folder_id";
  let cachedFolderId = null;
  let cachedFolderName = "";
  let gdriveFolderPromise = null;
  let gdriveFolderPromiseName = "";

  function getPreferredDriveFolderId(folderName) {
    try {
      const raw = localStorage.getItem(PREFERRED_DRIVE_FOLDER_KEY);
      if (!raw) return "";
      const parsed = JSON.parse(raw);
      if (parsed && parsed.name === folderName && parsed.id) return String(parsed.id);
    } catch (e) {}
    return "";
  }

  function setPreferredDriveFolderId(folderName, folderId) {
    try {
      if (!folderId) {
        localStorage.removeItem(PREFERRED_DRIVE_FOLDER_KEY);
      } else {
        localStorage.setItem(PREFERRED_DRIVE_FOLDER_KEY, JSON.stringify({ name: String(folderName || ""), id: String(folderId) }));
      }
    } catch (e) {}
  }

  function resetDriveFolderCache() {
    cachedFolderId = null;
    cachedFolderName = "";
  }

  function escapeDriveQueryValue(val) {
    return String(val || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  }

  async function ensureGDriveFolder(folderName) {
    const name = (folderName || "X-Study_推學教材庫").trim();
    if (!cachedFolderId) {
      const prefId = getPreferredDriveFolderId(name);
      if (prefId) {
        try {
          const pRes = await fetchGDrive(`https://www.googleapis.com/drive/v3/files/${prefId}?fields=id,trashed`);
          if (pRes.ok) {
            const pData = await pRes.json();
            if (pData && pData.trashed !== true) {
              cachedFolderId = prefId;
              cachedFolderName = name;
              return cachedFolderId;
            }
          }
        } catch (e) {}
        setPreferredDriveFolderId(name, "");
      }
    }
    if (cachedFolderId && cachedFolderName === name) {
      try {
        const checkRes = await fetchGDrive(`https://www.googleapis.com/drive/v3/files/${cachedFolderId}?fields=id,trashed`);
        if (checkRes.ok) {
          const checkData = await checkRes.json();
          if (checkData && checkData.trashed !== true) {
            return cachedFolderId;
          }
        }
      } catch (e) {}
      cachedFolderId = null;
      cachedFolderName = "";
    }
    if (gdriveFolderPromise && gdriveFolderPromiseName === name) {
      return gdriveFolderPromise;
    }
    gdriveFolderPromiseName = name;
    gdriveFolderPromise = (async () => {
      try {
        const q = encodeURIComponent(`name = '${escapeDriveQueryValue(name)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
        const res = await fetchGDrive(`https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=createdTime&fields=files(id,name,createdTime)`);
        if (!res.ok) throw new Error("查詢雲端資料夾失敗");
        const data = await res.json();
        if (data.files && data.files.length > 0) {
          cachedFolderId = data.files[0].id;
          cachedFolderName = name;
          return cachedFolderId;
        }
        const createRes = await fetchGDrive("https://www.googleapis.com/drive/v3/files", {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            name: name,
            mimeType: "application/vnd.google-apps.folder"
          })
        });
        if (!createRes.ok) throw new Error("建立雲端資料夾失敗");
        const folderData = await createRes.json();
        cachedFolderId = folderData.id;
        cachedFolderName = name;
        return cachedFolderId;
      } finally {
        gdriveFolderPromise = null;
        gdriveFolderPromiseName = "";
      }
    })();
    return gdriveFolderPromise;
  }

  async function findGDriveFile(folderId, fileName) {
    const q = encodeURIComponent(`'${escapeDriveQueryValue(folderId)}' in parents and name = '${escapeDriveQueryValue(fileName)}' and trashed = false`);
    const res = await fetchGDrive(`https://www.googleapis.com/drive/v3/files?q=${q}`);
    if (!res.ok) throw new Error("查詢雲端檔案失敗");
    const data = await res.json();
    if (data.files && data.files.length > 0) {
      return data.files[0].id;
    }
    return null;
  }

  async function readGDriveJson(folderId, fileName) {
    const fileId = await findGDriveFile(folderId, fileName);
    if (!fileId) return null;
    const res = await fetchGDrive(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`);
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error("讀取雲端檔案 " + fileName + " 失敗（HTTP " + res.status + "）");
    }
    const text = await res.text();
    if (!text || !text.trim()) {
      throw new Error("雲端檔案 " + fileName + " 內容為空或讀取不完整");
    }
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error("雲端檔案 " + fileName + " JSON 格式損毀：" + (e && e.message ? e.message : String(e)));
    }
  }

  async function writeGDriveFile(folderId, fileName, contentStr, mimeType) {
    const fileId = await findGDriveFile(folderId, fileName);
    const mType = mimeType || "application/json";
    const boundary = "foo_bar_baz_boundary_" + Date.now();
    const delimiter = "\r\n--" + boundary + "\r\n";
    const closeDelimiter = "\r\n--" + boundary + "--";

    const metadata = {
      name: fileName,
      mimeType: mType
    };
    if (!fileId) {
      metadata.parents = [folderId];
    }

    const baseMetadataStr = JSON.stringify(metadata);
    const multipartBody =
      delimiter +
      "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
      baseMetadataStr +
      delimiter +
      "Content-Type: " + mType + "\r\n\r\n" +
      contentStr +
      closeDelimiter;

    const method = fileId ? "PATCH" : "POST";
    const url = fileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart`
      : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart`;

    const res = await fetchGDrive(url, {
      method: method,
      headers: {
        "Content-Type": `multipart/related; boundary=${boundary}`
      },
      body: multipartBody
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error("寫入雲端檔案失敗: " + errText);
    }
    return await res.json();
  }

  async function deleteGDriveFile(folderId, fileName) {
    const fileId = await findGDriveFile(folderId, fileName);
    if (!fileId) return { ok: true };
    return await trashGDriveFileById(fileId);
  }

  async function trashGDriveFileById(fileId) {
    if (!fileId) return { ok: false, error: "缺少檔案 ID" };
    const res = await fetchGDrive(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true })
    });
    if (!res.ok && res.status !== 404) {
      const errText = await res.text().catch(function () { return ""; });
      throw new Error("移至雲端垃圾桶失敗（HTTP " + res.status + "）" + (errText ? ("：" + errText.slice(0, 120)) : ""));
    }
    return { ok: true, trashed: true, fileId: fileId };
  }

  const DriveSync = {
    cfg: {
      url: "",
      clientId: "",
      secret: "xstudy-2026-secret",
      folderName: "X-Study_推學教材庫",
      autoSync: true,
      connected: false,
    },
    status: "local", // "local" | "syncing" | "synced"
      debounceTimer: null,
      dirtyIndex: false,
      dirtyBooks: (function () { try { const raw = localStorage.getItem("xstudy_dirty_books_v1"); const obj = raw ? JSON.parse(raw) : {}; const out = {}; if (obj && typeof obj === "object") Object.keys(obj).forEach(function (k) { if (obj[k]) out[k] = true; }); return out; } catch (e) { return {}; } })(),
      deletedBooks: (function () { try { const raw = localStorage.getItem("xstudy_deleted_books_v1"); const obj = raw ? JSON.parse(raw) : {}; const out = {}; if (obj && typeof obj === "object") Object.keys(obj).forEach(function (k) { if (obj[k]) out[k] = true; }); return out; } catch (e) { return {}; } })(),
      _dirtySeq: {},
      _delSeq: {},
      persistSyncQueue() {
        try {
          const dKeys = Object.keys(this.dirtyBooks || {});
          const xKeys = Object.keys(this.deletedBooks || {});
          if (dKeys.length) localStorage.setItem("xstudy_dirty_books_v1", JSON.stringify(this.dirtyBooks));
          else localStorage.removeItem("xstudy_dirty_books_v1");
          if (xKeys.length) localStorage.setItem("xstudy_deleted_books_v1", JSON.stringify(this.deletedBooks));
          else localStorage.removeItem("xstudy_deleted_books_v1");
          if (this.dirtyIndex || dKeys.length || xKeys.length) {
            localStorage.setItem("xstudy_pending_index_sync", "1");
          }
        } catch (e) {}
      },
      inFlight: false,
      hydrated: false,
      cloudVersionBlocked: false,
      lastSyncError: "",
      lastErrToastAt: 0,
      localBaseRev: (function () { try { return Number(localStorage.getItem("xstudy_sync_base_rev") || 0) || 0; } catch (e) { return 0; } })(),
      setLocalBaseRev(rev) {
        const n = Number(rev) || 0;
        this.localBaseRev = n;
        try { localStorage.setItem("xstudy_sync_base_rev", String(n)); } catch (e) {}
      },

      setStatus(st) {
      this.status = st;
      updateHeader();
    },

    async call(action, payload) {
      if (!gdriveAccessToken || Date.now() >= gdriveTokenExpiresAt - 60000) {
        throw new Error("請先點擊「一鍵登入 Google 同步」登入 Google 帳號");
      }
      const folderName = (this.cfg.folderName || "X-Study_推學教材庫").trim();
      const folderId = await ensureGDriveFolder(folderName);

      if (action === "ping") {
        return { ok: true };
      }
      if (action === "save_index") {
        await writeGDriveFile(folderId, "index.json", JSON.stringify(payload && payload.data !== undefined ? payload.data : payload), "application/json");
        this.cfg.connected = true;
        await PersistentDB.setKV("drive_config", this.cfg);
        return { ok: true };
      }
      if (action === "load_index") {
        const data = await readGDriveJson(folderId, "index.json") ||
                     await readGDriveJson(folderId, "settings_index.json") ||
                     await readGDriveJson(folderId, "library_index.json") ||
                     await readGDriveJson(folderId, "xstudy_manifest.json");
        this.cfg.connected = true;
        await PersistentDB.setKV("drive_config", this.cfg);
        return { ok: true, data: data };
      }
      if (action === "save_book") {
        const bookId = payload && payload.bookId;
        if (!bookId) throw new Error("缺少 bookId");
        await writeGDriveFile(folderId, `book_${bookId}.json`, JSON.stringify(payload.data), "application/json");
        this.cfg.connected = true;
        await PersistentDB.setKV("drive_config", this.cfg);
        return { ok: true };
      }
      if (action === "save_book_imgs") {
        const bookId = payload && payload.bookId;
        if (!bookId) throw new Error("缺少 bookId");
        await writeGDriveFile(folderId, `book_${bookId}_imgs.json`, JSON.stringify(payload.data), "application/json");
        this.cfg.connected = true;
        await PersistentDB.setKV("drive_config", this.cfg);
        return { ok: true };
      }
      if (action === "load_book") {
        const bookId = payload && payload.bookId;
        if (!bookId) throw new Error("缺少 bookId");
        const data = await readGDriveJson(folderId, `book_${bookId}.json`);
        this.cfg.connected = true;
        await PersistentDB.setKV("drive_config", this.cfg);
        return { ok: true, data: data };
      }
      if (action === "load_book_imgs") {
        const bookId = payload && payload.bookId;
        if (!bookId) throw new Error("缺少 bookId");
        const data = await readGDriveJson(folderId, `book_${bookId}_imgs.json`);
        this.cfg.connected = true;
        await PersistentDB.setKV("drive_config", this.cfg);
        return { ok: true, data: data };
      }
      if (action === "delete_book") {
        const bookId = payload && payload.bookId;
        if (!bookId) throw new Error("缺少 bookId");
        await deleteGDriveFile(folderId, `book_${bookId}.json`);
        await deleteGDriveFile(folderId, `book_${bookId}_imgs.json`);
        this.cfg.connected = true;
        await PersistentDB.setKV("drive_config", this.cfg);
        return { ok: true };
      }
      if (action === "load_all") {
        const idxData = await readGDriveJson(folderId, "index.json") ||
                        await readGDriveJson(folderId, "settings_index.json") ||
                        await readGDriveJson(folderId, "library_index.json") ||
                        await readGDriveJson(folderId, "xstudy_manifest.json");
        let booksData = {};
        let updatedCount = 0;
        let skippedCount = 0;
        const remoteBooksMeta = (idxData && idxData.books) || [];
        const qStr = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
        const files = [];
        let pageToken = "";
        do {
          const ptParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
          const listRes = await fetchGDrive(`https://www.googleapis.com/drive/v3/files?q=${qStr}&pageSize=1000&fields=nextPageToken,files(id,name,size,modifiedTime)${ptParam}`);
          if (!listRes.ok) {
            const errText = await listRes.text();
            throw new Error(`讀取雲端檔案清單失敗 (HTTP ${listRes.status}): ${errText.slice(0, 200)}`);
          }
          const listData = await listRes.json();
          if (Array.isArray(listData.files)) files.push.apply(files, listData.files);
          pageToken = listData.nextPageToken || "";
        } while (pageToken);
        const groupedByName = {};
        files.forEach(function (f) {
          if (!groupedByName[f.name]) groupedByName[f.name] = [];
          groupedByName[f.name].push(f);
        });
        const fileMap = {};
        Object.keys(groupedByName).forEach(function (fname) {
          const arr = groupedByName[fname];
          if (arr.length === 1) { fileMap[fname] = arr[0].id; return; }
          const picked = typeof pickBestDuplicateFile === "function" ? pickBestDuplicateFile(arr, {}) : { keep: arr[arr.length - 1] };
          fileMap[fname] = (picked && picked.keep && picked.keep.id) || arr[arr.length - 1].id;
        });

        const localBooksMap = {};
        (state.books || []).forEach(function (b) { localBooksMap[String(b.id)] = b; });
        let partialFailure = false;
        const failedBookIds = [];

        for (let i = 0; i < remoteBooksMeta.length; i++) {
          const rBook = remoteBooksMeta[i];
          const bid = rBook.id;
          const lBook = localBooksMap[String(bid)];
          const rUpdatedAt = rBook.updatedAt || 0;
          const lUpdatedAt = (lBook && lBook.updatedAt) || 0;

          const _normChIdx = function (ch, pos) {
            return ch && ch.index !== undefined && ch.index !== null
              ? ch.index
              : ch && ch.idx !== undefined && ch.idx !== null
                ? ch.idx
                : pos;
          };
          let hasLocalChapters = false;
          if (lBook) {
            const chList = Array.isArray(lBook.chapters) ? lBook.chapters : [];
            if (chList.length === 0) {
              hasLocalChapters = true;
            } else {
              hasLocalChapters = true;
              for (let ci0 = 0; ci0 < chList.length; ci0++) {
                const chObj = chList[ci0];
                const mustHave = !chObj || !chObj.status || chObj.status === "ready" || (chObj.postCount || 0) > 0;
                if (!mustHave) continue;
                const cKey0 = chKey(bid, _normChIdx(chObj, ci0));
                if (!chapterCache[cKey0]) {
                  const localCh0 = await PersistentDB.getChapter(cKey0);
                  if (localCh0) {
                    chapterCache[cKey0] = localCh0;
                  } else {
                    hasLocalChapters = false;
                    break;
                  }
                }
              }
            }
          }

          const forcePull = !!(payload && payload.force);
          const lChs = (lBook && Array.isArray(lBook.chapters)) ? lBook.chapters : [];
          const rChs = (rBook && Array.isArray(rBook.chapters)) ? rBook.chapters : [];
          let structDiff = !lBook || lChs.length !== rChs.length;
          if (!structDiff) {
            for (let si0 = 0; si0 < rChs.length; si0++) {
              if (String(_normChIdx(lChs[si0], si0)) !== String(_normChIdx(rChs[si0], si0))) {
                structDiff = true;
                break;
              }
            }
          }
          const rBookRev = Number(rBook.bookRev) || 0;
          const lBookRev = Number(lBook && lBook.bookRev) || 0;
          const revDiff = rBookRev > lBookRev;
          const remoteSyncRev = Number((idxData && idxData.syncRev) || 0);
          const clockSkewSuspect =
            remoteSyncRev > Number(this.localBaseRev || 0) &&
            rBookRev === lBookRev &&
            !(this.dirtyBooks && this.dirtyBooks[String(bid)]) &&
            (rUpdatedAt < lUpdatedAt || Number((idxData && idxData.updatedAt) || 0) < Number(state.updatedAt || 0));
          if (!forcePull && !structDiff && !revDiff && !clockSkewSuspect && lBook && hasLocalChapters && lUpdatedAt >= rUpdatedAt) {
            skippedCount++;
            continue;
          }

          const textFileId = fileMap[`book_${bid}.json`];
          if (textFileId) {
            try {
              const tRes = await fetchGDrive(`https://www.googleapis.com/drive/v3/files/${textFileId}?alt=media`);
              if (!tRes.ok) {
                throw new Error(`HTTP ${tRes.status}`);
              }
              const tText = await tRes.text();
              const textBundle = JSON.parse(tText);
              booksData[bid] = textBundle;

              let needCloudImgs = !!(
                fileMap[`book_${bid}_imgs.json`] &&
                (forcePull || structDiff || revDiff || clockSkewSuspect || rUpdatedAt > lUpdatedAt)
              );
              if (textBundle && textBundle.chaptersData) {
                const cKeys = Object.keys(textBundle.chaptersData);
                for (let ci = 0; ci < cKeys.length; ci++) {
                  const cKeyRaw = cKeys[ci];
                  const cIdx = parseInt(cKeyRaw, 10);
                  const chEntry = textBundle.chaptersData[cKeyRaw];
                  if (chEntry && (!chEntry.pageImages || Object.keys(chEntry.pageImages).length === 0)) {
                    const k = chKey(bid, cIdx);
                    let localCh = chapterCache[k];
                    if (!localCh) {
                      localCh = await PersistentDB.getChapter(k);
                      if (localCh) chapterCache[k] = localCh;
                    }
                    if (localCh && localCh.pageImages && Object.keys(localCh.pageImages).length > 0) {
                      chEntry.pageImages = localCh.pageImages;
                    } else {
                      needCloudImgs = true;
                    }
                  }
                }
              }

              if (needCloudImgs) {
                const imgFileId = fileMap[`book_${bid}_imgs.json`];
                if (imgFileId) {
                  try {
                    const iRes = await fetchGDrive(`https://www.googleapis.com/drive/v3/files/${imgFileId}?alt=media`);
                    if (!iRes.ok) throw new Error(`HTTP ${iRes.status}`);
                    const iText = await iRes.text();
                    const imgBundle = JSON.parse(iText);
                    if (imgBundle && imgBundle.chaptersData && textBundle.chaptersData) {
                      const imgKeys = Object.keys(imgBundle.chaptersData);
                      for (let ii = 0; ii < imgKeys.length; ii++) {
                        const icIdx = imgKeys[ii];
                        const cloudImgs = imgBundle.chaptersData[icIdx] && imgBundle.chaptersData[icIdx].pageImages;
                        if (cloudImgs && Object.keys(cloudImgs).length > 0) {
                          const curImgs = textBundle.chaptersData[icIdx] && textBundle.chaptersData[icIdx].pageImages;
                          if (!curImgs || Object.keys(curImgs).length === 0) {
                            if (!textBundle.chaptersData[icIdx]) textBundle.chaptersData[icIdx] = {};
                            textBundle.chaptersData[icIdx].pageImages = cloudImgs;
                          }
                        }
                      }
                    }
                  } catch (e) {
                    partialFailure = true;
                    if (failedBookIds.indexOf(bid) === -1) failedBookIds.push(bid);
                    console.warn("[load_all] 讀取圖片檔失敗:", bid, e);
                  }
                }
              }

              updatedCount++;
            } catch (e) {
              partialFailure = true;
              if (failedBookIds.indexOf(bid) === -1) failedBookIds.push(bid);
              console.warn("[load_all] 教材讀取失敗:", bid, e);
            }
          } else if (rBook && Array.isArray(rBook.chapters) && rBook.chapters.length > 0) {
            partialFailure = true;
            if (failedBookIds.indexOf(bid) === -1) failedBookIds.push(bid);
          }
        }

        this.cfg.connected = true;
        await PersistentDB.setKV("drive_config", this.cfg);
        return { ok: !partialFailure, partialFailure: partialFailure, failedBookIds: failedBookIds, index: idxData, books: booksData, legacyChapters: null, summary: { updated: updatedCount, skipped: skippedCount } };
      }
      if (action === "archive_html") {
        const fileName = (payload && payload.fileName) || "X-Study_v6.0.html";
        const htmlContent = (payload && payload.htmlContent) || "";
        const vFolderRes = await fetchGDrive(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${escapeDriveQueryValue(folderId)}' in parents and name = 'Versions' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`)}`);
        let vFolderId = null;
        if (vFolderRes.ok) {
          const vData = await vFolderRes.json();
          if (vData.files && vData.files.length > 0) {
            vFolderId = vData.files[0].id;
          }
        }
        if (!vFolderId) {
          const cRes = await fetchGDrive("https://www.googleapis.com/drive/v3/files", {
            method: "POST",
            headers: {
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              name: "Versions",
              mimeType: "application/vnd.google-apps.folder",
              parents: [folderId]
            })
          });
          if (cRes.ok) {
            const cData = await cRes.json();
            vFolderId = cData.id;
          }
        }
        const targetFolderId = vFolderId || folderId;
        await writeGDriveFile(targetFolderId, fileName, htmlContent, "text/html");
        this.cfg.connected = true;
        await PersistentDB.setKV("drive_config", this.cfg);
        return { ok: true };
      }
      throw new Error("未知動作: " + action);
    },

    enqueueIndex() {
        if (!this.cfg.connected || !this.cfg.autoSync || !isGDriveLoggedIn()) return;
        this._mutSeq = (this._mutSeq || 0) + 1;
        this.dirtyIndex = true;
        try { localStorage.setItem("xstudy_pending_index_sync", "1"); } catch (e) {}
        if (!this.hydrated || this.cloudVersionBlocked) return;
        this.setStatus("syncing");
        clearTimeout(this.debounceTimer);
        const self = this;
        this.debounceTimer = setTimeout(function () { if (self.cfg.autoSync) self.flush(); }, 1500);
      },

      enqueueBook(bookId) {
        const bid = String(bookId || "");
        if (!bid) return;
        this._mutSeq = (this._mutSeq || 0) + 1;
        this.dirtyBooks[bid] = true; this._dirtySeq[bid] = ((this._dirtySeq && this._dirtySeq[bid]) || 0) + 1;
        delete this.deletedBooks[bid];
        this.dirtyIndex = true;
        this.persistSyncQueue();
        if (!this.cfg.connected || !this.cfg.autoSync || !isGDriveLoggedIn()) return;
        if (!this.hydrated || this.cloudVersionBlocked) return;
        this.setStatus("syncing");
        clearTimeout(this.debounceTimer);
        const self = this;
        this.debounceTimer = setTimeout(function () { if (self.cfg.autoSync) self.flush(); }, 1500);
      },

      enqueueDeleteBook(bookId) {
        const bid = String(bookId || "");
        if (!bid) return;
        this._mutSeq = (this._mutSeq || 0) + 1;
        this.deletedBooks[bid] = true; this._delSeq[bid] = ((this._delSeq && this._delSeq[bid]) || 0) + 1;
        delete this.dirtyBooks[bid];
        this.dirtyIndex = true;
        this.persistSyncQueue();
        if (!this.cfg.connected || !this.cfg.autoSync || !isGDriveLoggedIn()) return;
        if (!this.hydrated || this.cloudVersionBlocked) return;
        this.setStatus("syncing");
        clearTimeout(this.debounceTimer);
        const self = this;
        this.debounceTimer = setTimeout(function () { if (self.cfg.autoSync) self.flush(); }, 1500);
      },

      _conflictRetryCount: 0,

      async flush() {
        if (!this.cfg.connected || !isGDriveLoggedIn() || this.inFlight || drivePushInFlight || drivePullInFlight) return;
        if (!this.hydrated || this.cloudVersionBlocked) return;
        if (!this.dirtyIndex && !Object.keys(this.dirtyBooks).length && !Object.keys(this.deletedBooks).length) {
          this.setStatus("synced");
          return;
        }
        this.inFlight = true;
        this.setStatus("syncing");
        let hadError = false;
        let conflictHandled = false;
        let shouldRetryAfterConflict = false;
        const selfFlush = this;
        try {
          // CAS 樂觀鎖與新舊版本檢查：上傳前必先核對雲端版本號
          const chk = await this.call("load_index");
          const remoteIdx = chk && chk.data;
          const localVerNum = getSyncAppVerNum();
          if (remoteIdx) {
            const remoteVerNum = Number(remoteIdx.lastWriterAppVerNum || 0);
            const remoteSchema = Number(remoteIdx.schemaVersion || 0);
            if ((remoteVerNum && remoteVerNum > localVerNum) || remoteSchema > 6) {
              this.cloudVersionBlocked = true;
              this.setStatus("local");
              showToast("雲端資料由較新版本寫入，已鎖定上傳以防覆蓋，請重新整理網頁更新");
              return;
            }
            const remoteRev = Number(remoteIdx.syncRev || 0);
            if (remoteRev > (this.localBaseRev || 0)) {
              // 雲端已有較新修訂版：中止上傳並維持 inFlight 鎖住外部併發；合併成功且仍有待推變更時有限自動重推
              conflictHandled = true;
              clearTimeout(this.debounceTimer);
              this.debounceTimer = null;
              const pullRes = await handleDrivePull({ silent: true, fromConflict: true, _allowDuringFlush: true });
              const stillPending = this.dirtyIndex || Object.keys(this.dirtyBooks).length > 0 || Object.keys(this.deletedBooks).length > 0;
              if (pullRes && pullRes.ok && !pullRes.aborted && !pullRes.partialFailure && stillPending && this.cfg.autoSync) {
                if ((this._conflictRetryCount || 0) < 2) {
                  this._conflictRetryCount = (this._conflictRetryCount || 0) + 1;
                  shouldRetryAfterConflict = true;
                } else {
                  this.setStatus("local");
                }
              }
              return;
            }
          }

          const startMutSeq = this._mutSeq || 0;
          const delIds = Object.keys(this.deletedBooks);
          for (let i = 0; i < delIds.length; i++) {
            const id = delIds[i];
            const startDelSeq = (this._delSeq && this._delSeq[id]) || 0;
            await this.call("delete_book", { bookId: id });
            if (this.deletedBooks[id] && ((this._delSeq && this._delSeq[id]) || 0) === startDelSeq) {
              delete this.deletedBooks[id];
              this.persistSyncQueue();
            }
          }

          const bookIds = Object.keys(this.dirtyBooks);
          for (let i = 0; i < bookIds.length; i++) {
            const bid = bookIds[i];
            const startDirtySeq = (this._dirtySeq && this._dirtySeq[bid]) || 0;
            const book = state.books.find(function (b) { return String(b.id) === String(bid); });
            if (book) {
              book.updatedAt = Date.now();
              book.bookRev = (Number(book.bookRev) || 0) + 1;
              state.updatedAt = Date.now();
              const textBundle = await buildTextBookBundle(book);
              await this.call("save_book", { bookId: bid, data: textBundle });
              const curImgsRev = Number(book.bookRev) || 1;
              if (!book._imgsSynced || Number(book._imgsSyncedRev || 0) !== curImgsRev) {
                const imgBundle = await buildImageBookBundle(book);
                if (imgBundle) {
                  await this.call("save_book_imgs", { bookId: bid, data: imgBundle });
                }
                book._imgsSynced = true;
                book._imgsSyncedRev = curImgsRev;
              }
            }
            if (book || state.books.length > 0) {
              if (!book) {
                console.warn("[DriveSync.flush] 書庫中找不到待同步教材，已移出 dirtyBooks:", bid);
              }
              if (this.dirtyBooks[bid] && ((this._dirtySeq && this._dirtySeq[bid]) || 0) === startDirtySeq) {
                delete this.dirtyBooks[bid];
                this.persistSyncQueue();
              }
            }
          }

          if (this.dirtyIndex) {
            let remoteRevNow = Number((remoteIdx && remoteIdx.syncRev) || 0);
            if (delIds.length > 0 || bookIds.length > 0) {
              const rechk = await this.call("load_index");
              const latestIdx = rechk && rechk.data;
              if (latestIdx) {
                const latestVerNum = Number(latestIdx.lastWriterAppVerNum || 0);
                const latestSchema = Number(latestIdx.schemaVersion || 0);
                if ((latestVerNum && latestVerNum > localVerNum) || latestSchema > 6) {
                  this.cloudVersionBlocked = true;
                  this.setStatus("local");
                  showToast("雲端資料由較新版本寫入，已鎖定上傳以防覆蓋，請重新整理網頁更新");
                  return;
                }
                const latestRev = Number(latestIdx.syncRev || 0);
                if (latestRev > Math.max(remoteRevNow, this.localBaseRev || 0)) {
                  conflictHandled = true;
                  clearTimeout(this.debounceTimer);
                  this.debounceTimer = null;
                  const pullRes2 = await handleDrivePull({ silent: true, fromConflict: true, _allowDuringFlush: true });
                  const stillPending2 = this.dirtyIndex || Object.keys(this.dirtyBooks).length > 0 || Object.keys(this.deletedBooks).length > 0;
                  if (pullRes2 && pullRes2.ok && !pullRes2.aborted && !pullRes2.partialFailure && stillPending2 && this.cfg.autoSync) {
                    if ((this._conflictRetryCount || 0) < 2) {
                      this._conflictRetryCount = (this._conflictRetryCount || 0) + 1;
                      shouldRetryAfterConflict = true;
                    } else {
                      this.setStatus("local");
                    }
                  }
                  return;
                }
                remoteRevNow = Math.max(remoteRevNow, latestRev);
              }
            }
            const nextRev = Math.max(remoteRevNow, this.localBaseRev || 0) + 1;
            const idxPayload = buildSettingsIndex();
            idxPayload.syncRev = nextRev;
            await this.call("save_index", { data: idxPayload });
            this.setLocalBaseRev(nextRev);
            const _stillDirty = (this._mutSeq || 0) !== startMutSeq || Object.keys(this.dirtyBooks).length > 0 || Object.keys(this.deletedBooks).length > 0;
            this.dirtyIndex = _stillDirty;
            this.persistSyncQueue();
            if (!_stillDirty) try { localStorage.removeItem("xstudy_pending_index_sync"); } catch (e) {}
            if (typeof syncDriveReadmeFile === "function") {
              syncDriveReadmeFile(idxPayload, { silent: true }).catch(function () {});
            }
          }
          this.lastSyncError = "";
          this._conflictRetryCount = 0;
          this.setStatus("synced");
        } catch (err) {
          hadError = true;
          this.lastSyncError = (err && err.message) || String(err);
          try { localStorage.setItem("xstudy_pending_index_sync", "1"); } catch (e) {}
          this.setStatus("local");
          const now = Date.now();
          if (now - (this.lastErrToastAt || 0) > 15000) {
            this.lastErrToastAt = now;
            showToast("雲端同步暫未完成，變更已留在本機待重試");
          }
        } finally {
          this.inFlight = false;
          if (shouldRetryAfterConflict && !this.cloudVersionBlocked && this.hydrated && this.cfg.autoSync) {
            setTimeout(function () {
              if (selfFlush.cfg.autoSync && !selfFlush.inFlight) selfFlush.flush();
            }, 200);
          } else if (!hadError && !conflictHandled && !this.cloudVersionBlocked && this.hydrated && (this.dirtyIndex || Object.keys(this.dirtyBooks).length || Object.keys(this.deletedBooks).length)) {
            if (this.cfg.autoSync) {
              this.flush();
            } else {
              this.setStatus("local");
            }
          }
        }
      },

      async autoCheckRemoteOnBoot() {
        if (!this.cfg.connected || !this.cfg.autoSync || !isGDriveLoggedIn()) return;
        try {
          this.setStatus("syncing");
          const res = await this.call("load_index");
          const remoteIdx = res && res.data;
          const localVerNum = getSyncAppVerNum();
          if (remoteIdx) {
            const remoteVerNum = Number(remoteIdx.lastWriterAppVerNum || 0);
            const remoteSchema = Number(remoteIdx.schemaVersion || 0);
            if ((remoteVerNum && remoteVerNum > localVerNum) || remoteSchema > 6) {
              this.cloudVersionBlocked = true;
              this.setStatus("local");
              showToast("偵測到雲端資料由較新版本（v" + (remoteVerNum || "?") + "）寫入，已鎖定上傳以防覆蓋，請重新整理網頁更新");
              return;
            }
          }

          let needSync = false;
          const remoteRev = Number((remoteIdx && remoteIdx.syncRev) || 0);
          if (remoteIdx) {
            if (remoteRev > (this.localBaseRev || 0)) {
              needSync = true;
            } else if (remoteIdx.updatedAt && remoteIdx.updatedAt > (state.updatedAt || 0) + 1000) {
              needSync = true;
            } else if (remoteIdx.quizResults) {
              const locQuiz = state.quizResults || {};
              for (let pid in remoteIdx.quizResults) {
                const remQr = remoteIdx.quizResults[pid];
                const locQr = locQuiz[pid];
                if (!locQr || (remQr && ((remQr.answered || 0) > (locQr.answered || 0) || (remQr.passed && !locQr.passed)))) {
                  needSync = true;
                  break;
                }
              }
            }
            if (!needSync && (remoteIdx.bookmarks || remoteIdx.likes || remoteIdx.retweets)) {
              const locITs = (state.interactionTs && typeof state.interactionTs === "object") ? state.interactionTs : {};
              const remITs = (remoteIdx.interactionTs && typeof remoteIdx.interactionTs === "object") ? remoteIdx.interactionTs : {};
              const checkToggleField = function (field) {
                const remMap = remoteIdx[field];
                if (!remMap || typeof remMap !== "object") return false;
                const locMap = state[field] || {};
                const lTsMap = (locITs[field] && typeof locITs[field] === "object") ? locITs[field] : {};
                const rTsMap = (remITs[field] && typeof remITs[field] === "object") ? remITs[field] : {};
                for (let pid in remMap) {
                  const rT = Number(rTsMap[pid]) || 0;
                  const lT = Number(lTsMap[pid]) || 0;
                  if (rT > lT && !!remMap[pid] !== !!locMap[pid]) return true;
                  if (rT === 0 && lT === 0 && remMap[pid] && !locMap[pid]) return true;
                }
                return false;
              };
              if (checkToggleField("bookmarks") || checkToggleField("likes") || checkToggleField("retweets")) {
                needSync = true;
              }
            }
            if (!needSync && remoteIdx.chapterStats) {
              const locCs = state.chapterStats || {};
              for (let ck in remoteIdx.chapterStats) {
                const remC = remoteIdx.chapterStats[ck];
                const locC = locCs[ck];
                if (!locC || (remC && ((remC.rounds || 0) > (locC.rounds || 0) || (remC.answered || 0) > (locC.answered || 0)))) {
                  needSync = true;
                  break;
                }
              }
            }
            if (!needSync && remoteIdx.readingState) {
              const localRs = loadReadingState();
              if (remoteIdx.readingState.updatedAt && remoteIdx.readingState.updatedAt > ((localRs && localRs.updatedAt) || 0) + 1000) {
                needSync = true;
              }
            }
          }

          if (needSync) {
            const full = await this.call("load_all", { force: false });
            const applyRes = await applyRestoredPayload(full.index || remoteIdx, full.books, full.legacyChapters, { source: "auto-boot", partialFailure: !!(full && full.partialFailure) });
            if (!(applyRes && applyRes.aborted)) {
              if (full && full.partialFailure) {
                this.hydrated = false;
                this.setStatus("local");
                showToast("部分教材下載未完成，已保留待重試狀態");
              } else {
                if (remoteRev > 0) this.setLocalBaseRev(remoteRev);
                this.hydrated = true;
                const hasPendingAfterMerge =
                  localStorage.getItem("xstudy_pending_index_sync") === "1" ||
                  this.dirtyIndex ||
                  Object.keys(this.dirtyBooks).length > 0 ||
                  Object.keys(this.deletedBooks).length > 0;
                if (hasPendingAfterMerge) {
                  this.dirtyIndex = true;
                  this.persistSyncQueue();
                  if (this.cfg.autoSync) {
                    const selfBoot = this;
                    this.setStatus("syncing");
                    setTimeout(function () {
                      if (selfBoot.cfg.autoSync && !selfBoot.inFlight) selfBoot.flush();
                    }, 200);
                  } else {
                    this.setStatus("local");
                  }
                } else {
                  this.setStatus("synced");
                  showToast("已從雲端同步最新進度", { passive: true });
                }
              }
            } else {
              // 使用者取消覆寫時維持本機並暫鎖自動上傳，避免立刻反推蓋掉雲端
              this.hydrated = false;
              this.setStatus("local");
            }
          } else {
            if (remoteRev > (this.localBaseRev || 0)) this.setLocalBaseRev(remoteRev);
            this.hydrated = true;
            const hasPending =
              localStorage.getItem("xstudy_pending_index_sync") === "1" ||
              this.dirtyIndex ||
              Object.keys(this.dirtyBooks).length ||
              Object.keys(this.deletedBooks).length;
            if (hasPending) {
              this.dirtyIndex = true;
              this.persistSyncQueue();
              if (this.cfg.autoSync) {
                this.setStatus("syncing");
                this.flush();
              } else {
                this.setStatus("local");
              }
            } else {
              this.setStatus("synced");
            }
          }
        } catch (err) {
          // 網路失敗時不解除 hydrated 鎖，避免離線舊資料反推覆蓋
          this.setStatus("local");
        }
      },
  };

  // =========================================================================
  // 6. 全域狀態 (Schema v6，含自訂資料夾 folders 與雙範例教材)
  // =========================================================================
  const chapterCache = {};
  let suppressHeaderUntil = 0;
  const expandedPostIds = new Set();
  window._deepGeneratingIds = window._deepGeneratingIds || new Set();
  const chKey = function (bookId, chIdx) {
    return bookId + "__" + chIdx;
  };

  let state = {
    schemaVersion: 6,
      syncRev: Number((DriveSync && DriveSync.localBaseRev) || 0),
      lastWriterAppVer: "v" + getSyncAppVerNum(),
      lastWriterAppVerNum: getSyncAppVerNum(),
    updatedAt: Date.now(),
    profile: {
      name: "林羿帆",
      handle: "@yifan_dent",
      bio: "把滑推特的時間拿來刷期末共筆 🔥",
      avatar: "🦊",
      dailyGoal: 20,
    },
    folders: [], // [{ id, name, icon }]
    books: [
      {
        id: DENT_SAMPLE_ID,
        title: "牙體形態學精選章節",
        folderId: "",
        contentHash: "sample_dent_v6",
        createdAt: Date.now() - 1000,
        chapters: [
          {
            index: 0,
            title: "Ch.1 Dental Anomalies",
            status: "ready",
            postCount: 1,
            imageCount: 0,
          },
          {
            index: 1,
            title: "Ch.2 未萌發牙與阻生齒",
            status: "ready",
            postCount: 1,
            imageCount: 0,
          },
        ],
      },
    ],
    currentBookId: DENT_SAMPLE_ID,
    activeTab: "recommend",
    selectedChapterIdx: 0,
    libFolderFilter: "__recent__",
    libStatusFilter: "all",
    darkMode: false,
    maskKeywords: false,
    autoPruneUnusedImages: true,
    pushMode: "inline", // "inline" | "gate" | "off"
    pushFreq: 3,
    genDensity: (function () {
      try {
        var v = localStorage.getItem("xstudy_gen_density_v1");
        return /^D[1-5]$/.test(v || "") ? v : "D3";
      } catch (e) { return "D3"; }
    })(),
    customApiKey: "",
    likes: {},
    retweets: {},
    bookmarks: {},
    interactionTs: { likes: {}, bookmarks: {}, retweets: {} },
    quizResults: {},
    combo: 0,
    maxCombo: 0,
    totalAnswered: 0,
    totalCorrect: 0,
  };

  Object.keys(SAMPLE_BOOKS_SEED).forEach(function (bid) {
    const chMap = SAMPLE_BOOKS_SEED[bid];
    Object.keys(chMap).forEach(function (k) {
      const idx = parseInt(k, 10);
      const src = chMap[idx];
      chapterCache[chKey(bid, idx)] = {
        rawText: src.rawText,
        imageMode: src.imageMode,
        pageImages: src.pageImages,
        posts: sanitizePosts(src.posts),
      };
    });
  });

  let pinnedPostId = null;
  let feedHeadChapterIdx = 0;
  let feedTailChapterIdx = 0;
  let _prevChapterLoading = false;
  let _prevChapterEmptyToastTs = 0;
  let feedRenderSeq = 0;
  let renderedRounds = 1;
  let scrollCounterForGate = 0;
  let stagedUploads = [];
  const aiSplittingBookIds = new Set();
  const aiSplitAbortCtrls = Object.create(null);

  function abortAiSplitForBook(bookId) {
    const key = String(bookId || "");
    if (!key) return;
    const ctrl = aiSplitAbortCtrls[key];
    if (ctrl) {
      try { ctrl.abort(); } catch (e) {}
      delete aiSplitAbortCtrls[key];
    }
    aiSplittingBookIds.delete(key);
  }
  let genQueue = [];
  let genFailedTasks = [];
  let genErrorLogs = [];
  try {
    const savedLogs = localStorage.getItem("xstudy_gen_error_logs");
    if (savedLogs) {
      const parsed = JSON.parse(savedLogs);
      if (Array.isArray(parsed)) genErrorLogs = parsed.slice(-15);
    }
  } catch (e) {}

  let activeGenAbortCtrl = null;
  let lastGenStoppedAt = 0;

  function redactGenSecret(str) {
    return globalThis.XStudy.geminiClient.redactGenSecret(str);
  }

  function saveGenQueueSnapshot() {
    try {
      const items = [];
      if (activeGenTask && activeGenTask.bookId && activeGenTask.chapterIdx !== undefined) {
        const aSnap = { bookId: activeGenTask.bookId, chapterIdx: activeGenTask.chapterIdx, retries: activeGenTask.retries || 0 };
        if (activeGenTask.density) aSnap.density = normalizeGenDensity(activeGenTask.density);
        items.push(aSnap);
      }
      genQueue.forEach(function (t) {
        if (t && t.bookId && t.chapterIdx !== undefined) {
          if (!items.some(function (x) { return String(x.bookId) === String(t.bookId) && Number(x.chapterIdx) === Number(t.chapterIdx); })) {
            const qSnap = { bookId: t.bookId, chapterIdx: t.chapterIdx, retries: t.retries || 0 };
            if (t.density) qSnap.density = normalizeGenDensity(t.density);
            items.push(qSnap);
          }
        }
      });
      if (items.length > 0) {
        localStorage.setItem("xstudy_gen_queue_v1", JSON.stringify(items));
      } else {
        localStorage.removeItem("xstudy_gen_queue_v1");
      }
    } catch (e) {}
  }

  function loadReadingState() {
    try {
      const raw = localStorage.getItem("xstudy_reading_state_v1");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.chapters) {
        return parsed;
      }
    } catch (e) {}
    return null;
  }

  function saveReadingState(rs) {
    try {
      localStorage.setItem("xstudy_reading_state_v1", JSON.stringify(rs));
    } catch (e) {}
  }

  // N-2 行為訊號採集層 (xstudy_behavior_signals_v1)
  let behaviorSignalsData = {
    updatedAt: Date.now(),
    posts: {},
    dailyLog: {},
    _todayDate: "",
    _todayReadIds: {}
  };

  function getTodayKey() {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return yyyy + '-' + mm + '-' + dd;
  }

  function loadBehaviorSignals() {
    try {
      const raw = localStorage.getItem("xstudy_behavior_signals_v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          behaviorSignalsData.updatedAt = parsed.updatedAt || Date.now();
          behaviorSignalsData.posts = parsed.posts || {};
          behaviorSignalsData.dailyLog = parsed.dailyLog || {};
        }
      }
    } catch (e) {}
    const todayKey = getTodayKey();
    if (behaviorSignalsData._todayDate !== todayKey) {
      behaviorSignalsData._todayDate = todayKey;
      behaviorSignalsData._todayReadIds = {};
    }
    if (!behaviorSignalsData.dailyLog[todayKey]) {
      behaviorSignalsData.dailyLog[todayKey] = { read: 0, correct: 0 };
    }
  }

  function serializeCleanBehaviorPosts(postsMap) {
    const cleanPosts = {};
    if (!postsMap || typeof postsMap !== "object") return cleanPosts;
    Object.keys(postsMap).forEach(function (pid) {
      const p = postsMap[pid];
      if (!p || typeof p !== "object") return;
      cleanPosts[pid] = {
        dwellSec: Number(p.dwellSec) || 0,
        revisitCount: Number(p.revisitCount) || 0,
        interactCount: Number(p.interactCount) || 0,
        wrongCount: Number(p.wrongCount) || 0,
        readDone: Boolean(p.readDone),
        lastSeenAt: Number(p.lastSeenAt) || 0,
        bookId: p.bookId || "",
        chIdx: p.chIdx !== undefined ? Number(p.chIdx) : 0
      };
    });
    return cleanPosts;
  }

  function saveBehaviorSignals() {
    try {
      behaviorSignalsData.updatedAt = Date.now();
      const clean = {
        updatedAt: behaviorSignalsData.updatedAt,
        posts: serializeCleanBehaviorPosts(behaviorSignalsData.posts),
        dailyLog: behaviorSignalsData.dailyLog
      };
      localStorage.setItem("xstudy_behavior_signals_v1", JSON.stringify(clean));
    } catch (e) {}
  }

  let behaviorSyncDebounceTimer = null;
  function markBehaviorSignalModified(opts) {
    behaviorSignalsData.updatedAt = Date.now();
    saveBehaviorSignals();
    if (opts && opts.localOnly) return;
    if (behaviorSyncDebounceTimer) clearTimeout(behaviorSyncDebounceTimer);
    behaviorSyncDebounceTimer = setTimeout(function () {
      behaviorSyncDebounceTimer = null;
      if (typeof persistIndexOnly === "function") {
        persistIndexOnly();
      }
    }, 4000);
  }

  function flushBehaviorSignals(opts) {
    const hadPending = !!behaviorSyncDebounceTimer;
    if (behaviorSyncDebounceTimer) {
      clearTimeout(behaviorSyncDebounceTimer);
      behaviorSyncDebounceTimer = null;
    }
    if (hadPending) {
      saveBehaviorSignals();
      if (opts && opts.immediate && typeof persistIndexOnly === "function") {
        persistIndexOnly();
      }
    }
  }

  function ensurePostSignal(postId, bookId, chIdx) {
    if (!postId) return null;
    if (!behaviorSignalsData.posts[postId]) {
      behaviorSignalsData.posts[postId] = {
        dwellSec: 0,
        revisitCount: 0,
        interactCount: 0,
        wrongCount: 0,
        readDone: false,
        lastSeenAt: 0,
        bookId: bookId || "",
        chIdx: chIdx !== undefined ? Number(chIdx) : 0,
        _inView: false,
        _lastLeaveAt: 0,
        _lastSeenIndex: 0,
        _continuousDwell: 0,
        _revisitPending: false
      };
    }
    const p = behaviorSignalsData.posts[postId];
    if (bookId && !p.bookId) p.bookId = bookId;
    if (chIdx !== undefined && (p.chIdx === undefined || p.chIdx === 0)) p.chIdx = Number(chIdx);
    return p;
  }

  function getPostIndexInFeed(postId) {
    const cards = document.querySelectorAll("article.tweet-card[data-post-id]");
    for (let i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute("data-post-id") === String(postId)) return i;
    }
    return 0;
  }

  let behaviorObserver = null;
  function initBehaviorObserver() {
    if (typeof IntersectionObserver === "undefined") return;
    if (behaviorObserver) {
      behaviorObserver.disconnect();
    }
    behaviorObserver = new IntersectionObserver(function (entries) {
      const now = Date.now();
      entries.forEach(function (entry) {
        const card = entry.target;
        const pid = card.getAttribute("data-post-id");
        if (!pid) return;
        const bookId = card.getAttribute("data-book-id") || state.currentBookId;
        const chIdx = card.getAttribute("data-ch-idx") !== null ? parseInt(card.getAttribute("data-ch-idx"), 10) : state.selectedChapterIdx;
        const p = ensurePostSignal(pid, bookId, chIdx);
        if (!p) return;

        if (entry.isIntersecting && entry.intersectionRatio >= 0.55) {
          if (!p._inView) {
            p._inView = true;
            p.lastSeenAt = now;
            if (p._lastLeaveAt > 0) {
              const leftDuration = (now - p._lastLeaveAt) / 1000;
              const currentIdx = getPostIndexInFeed(pid);
              const idxDiff = Math.abs(currentIdx - (p._lastSeenIndex || 0));
              if (leftDuration >= 60 || idxDiff >= 2) {
                p._revisitPending = true;
              }
            }
            p._continuousDwell = 0;
          }
        } else {
          if (p._inView) {
            p._inView = false;
            p._lastLeaveAt = now;
            p._lastSeenIndex = getPostIndexInFeed(pid);
            p._continuousDwell = 0;
            p._revisitPending = false;
          }
        }
      });
    }, { threshold: [0.55] });

    const cards = document.querySelectorAll("article.tweet-card[data-post-id]");
    cards.forEach(function (card) {
      behaviorObserver.observe(card);
    });
  }

  let behaviorTimerInterval = null;
  function startBehaviorTimer() {
    if (behaviorTimerInterval) return;
    behaviorTimerInterval = setInterval(function () {
      if (typeof document === "undefined" || document.visibilityState !== "visible") return;
      let updated = false;
      const todayKey = getTodayKey();
      if (behaviorSignalsData._todayDate !== todayKey) {
        behaviorSignalsData._todayDate = todayKey;
        behaviorSignalsData._todayReadIds = {};
        if (!behaviorSignalsData.dailyLog[todayKey]) {
          behaviorSignalsData.dailyLog[todayKey] = { read: 0, correct: 0 };
        }
      }

      Object.keys(behaviorSignalsData.posts).forEach(function (pid) {
        const p = behaviorSignalsData.posts[pid];
        if (p && p._inView) {
          if (p._continuousDwell < 90) {
            p._continuousDwell++;
            p.dwellSec = (p.dwellSec || 0) + 1;
            updated = true;
          }
          if (p._revisitPending && p._continuousDwell >= 3) {
            p.revisitCount = (p.revisitCount || 0) + 1;
            p._revisitPending = false;
            updated = true;
          }
          if (p.dwellSec >= 4 && !p.readDone) {
            p.readDone = true;
            if (!behaviorSignalsData.dailyLog[todayKey]) {
              behaviorSignalsData.dailyLog[todayKey] = { read: 0, correct: 0 };
            }
            if (!behaviorSignalsData._todayReadIds[pid]) {
              behaviorSignalsData._todayReadIds[pid] = true;
              behaviorSignalsData.dailyLog[todayKey].read = (behaviorSignalsData.dailyLog[todayKey].read || 0) + 1;
            }
            updated = true;
          }
        }
      });

      if (updated) {
        markBehaviorSignalModified({ localOnly: true });
      }
    }, 1000);
  }

  window.getStudyStreakStats = function () {
    loadBehaviorSignals();
    const daily = behaviorSignalsData.dailyLog || {};
    const todayKey = getTodayKey();
    const todayData = daily[todayKey] || { read: 0, correct: 0 };
    const todayQualified = (todayData.read >= 8 || todayData.correct >= 5);

    let totalReadPosts = 0;
    if (behaviorSignalsData.posts) {
      Object.values(behaviorSignalsData.posts).forEach(function (p) {
        if (p && p.readDone) totalReadPosts++;
      });
    }

    function getDateKey(dObj) {
      const yyyy = dObj.getFullYear();
      const mm = String(dObj.getMonth() + 1).padStart(2, '0');
      const dd = String(dObj.getDate()).padStart(2, '0');
      return yyyy + '-' + mm + '-' + dd;
    }

    const todayObj = new Date();
    const yesterdayObj = new Date();
    yesterdayObj.setDate(todayObj.getDate() - 1);
    const yesterdayKey = getDateKey(yesterdayObj);
    const yesterdayData = daily[yesterdayKey] || { read: 0, correct: 0 };
    const yesterdayQualified = (yesterdayData.read >= 8 || yesterdayData.correct >= 5);

    let streakDays = 0;
    let iterDate = new Date();

    if (!todayQualified && yesterdayQualified) {
      iterDate.setDate(iterDate.getDate() - 1);
    } else if (!todayQualified && !yesterdayQualified) {
      streakDays = 0;
    }

    if (todayQualified || yesterdayQualified) {
      while (true) {
        const k = getDateKey(iterDate);
        const dayLog = daily[k];
        if (dayLog && (dayLog.read >= 8 || dayLog.correct >= 5)) {
          streakDays++;
          iterDate.setDate(iterDate.getDate() - 1);
        } else {
          break;
        }
      }
    }

    return {
      streakDays: streakDays,
      totalReadPosts: totalReadPosts,
      todayRead: todayData.read,
      todayCorrect: todayData.correct,
      todayQualified: todayQualified
    };
  };

  function syncActiveChapterReadingState(bookId, chIdx) {
    if (!bookId || chIdx < 0) return;
    try {
      const existing = loadReadingState();
      const rs = existing || { updatedAt: Date.now(), activeBookId: "", activeChapterIdx: -1, chapters: {} };
      if (!existing || rs.activeBookId !== bookId || Number(rs.activeChapterIdx) !== Number(chIdx)) {
        rs.updatedAt = Date.now();
        rs.activeBookId = bookId;
        rs.activeChapterIdx = Number(chIdx);
        saveReadingState(rs);
        if (typeof isGDriveLoggedIn === "function" && isGDriveLoggedIn()) {
          if (_readingSyncTimer) clearTimeout(_readingSyncTimer);
          _readingSyncTimer = setTimeout(function () {
            if (typeof persistIndexOnly === "function") persistIndexOnly();
          }, 800);
        }
      }
    } catch (e) {}
  }

  let _isRestoringAnchor = false;
  let _restoringAnchorTimer = null;
  let _restoringAnchorRetryTimer = null;
  let _suppressAnchorUntil = 0;
  let _lastUserGestureTs = 0;
  let _readingSyncTimer = null;
  let _lastReadingSig = "";
  let _lastUserScrollTs = 0;

  function suppressAnchorCapture(ms) {
    if (_readingAnchorScrollTimer) {
      clearTimeout(_readingAnchorScrollTimer);
      _readingAnchorScrollTimer = null;
    }
    _suppressAnchorUntil = Math.max(_suppressAnchorUntil, Date.now() + ms);
  }

  ["wheel", "touchmove", "keydown", "pointerdown"].forEach(function (evtName) {
    window.addEventListener(evtName, function (e) {
      if (evtName === "keydown") {
        const k = e.key;
        if (!["ArrowUp", "ArrowDown", "PageUp", "PageDown", " ", "Home", "End"].includes(k)) return;
      }
      if (evtName === "pointerdown") {
        const target = e.target;
        if (target !== document.documentElement && target !== document.body) return;
      }
      _lastUserGestureTs = Date.now();
      if (_isRestoringAnchor || _restoringAnchorRetryTimer || _restoringAnchorTimer) {
        if (_restoringAnchorRetryTimer) {
          clearTimeout(_restoringAnchorRetryTimer);
          _restoringAnchorRetryTimer = null;
        }
        if (_restoringAnchorTimer) {
          clearTimeout(_restoringAnchorTimer);
          _restoringAnchorTimer = null;
        }
        _isRestoringAnchor = false;
        _suppressAnchorUntil = 0;
      }
    }, { passive: true, capture: true });
  });

  function captureCurrentReadingAnchor(opts) {
    if (!opts?.force && (_isRestoringAnchor || Date.now() < _suppressAnchorUntil)) return;
    if (typeof state === "undefined" || !state || state.activeTab !== "recommend" || state.selectedChapterIdx < 0) return;
    const bookId = state.currentBookId;
    const chIdx = state.selectedChapterIdx;
    if (!bookId) return;

    const cards = document.querySelectorAll('article.tweet-card[data-post-id]');
    if (!cards || cards.length === 0) return;

    const currentBookPosts = getPostsForCurrentBook();
    if (!currentBookPosts || currentBookPosts.length === 0) return;
    const currentPostIds = new Set(currentBookPosts.map(function(p) { return p.id; }));
    let hasMatchingCard = false;
    for (let i = 0; i < cards.length; i++) {
      const pid = cards[i].getAttribute("data-post-id");
      if (currentPostIds.has(pid)) {
        hasMatchingCard = true;
        break;
      }
    }
    if (!hasMatchingCard) return;

    let targetCard = null;
    let targetPostId = "";
    let minDiff = Infinity;
    const baselineY = 80;

    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      const rect = card.getBoundingClientRect();
      const diff = Math.abs(rect.top - baselineY);
      if (rect.bottom > 0 && diff < minDiff) {
        minDiff = diff;
        targetCard = card;
        targetPostId = card.getAttribute("data-post-id");
      }
    }

    if (!targetCard || !targetPostId) return;

    const rect = targetCard.getBoundingClientRect();
    const offsetY = rect.top - baselineY;

    let isCompleted = false;
    const sentinel = document.getElementById("scroll-sentinel");
    const endCard = document.querySelector(".chapter-end-card");
    const checkEl = sentinel || endCard;
    const isLastCard = targetCard === cards[cards.length - 1];
    if (isLastCard && checkEl) {
      const cRect = checkEl.getBoundingClientRect();
      if (cRect.top <= window.innerHeight + 60) {
        isCompleted = true;
      }
    }

    const rs = loadReadingState() || { updatedAt: Date.now(), activeBookId: bookId, activeChapterIdx: chIdx, chapters: {} };
    const key = bookId + "::" + chIdx;
    const existingEntry = rs.chapters[key];
    const isImmediate = opts && opts.immediate;
    if (!isImmediate && existingEntry && existingEntry.postId === targetPostId && existingEntry.completed === isCompleted && Math.abs((existingEntry.offsetY || 0) - offsetY) < 12) {
      return;
    }

    rs.updatedAt = Date.now();
    rs.activeBookId = bookId;
    rs.activeChapterIdx = chIdx;
    rs.chapters[key] = {
      postId: targetPostId,
      offsetY: offsetY,
      completed: isCompleted,
      updatedAt: Date.now()
    };
    saveReadingState(rs);
    _lastUserScrollTs = Date.now();
    const sig = bookId + "::" + chIdx + "::" + targetPostId + "::" + (isCompleted ? 1 : 0);
    if (isImmediate || sig !== _lastReadingSig) {
      if (!isImmediate) _lastReadingSig = sig;
      if (typeof isGDriveLoggedIn === "function" && isGDriveLoggedIn()) {
        clearTimeout(_readingSyncTimer);
        if (isImmediate) {
          if (typeof persistIndexOnly === "function") {
            persistIndexOnly();
          }
        } else {
          _readingSyncTimer = setTimeout(function () {
            if (typeof persistIndexOnly === "function") {
              persistIndexOnly();
            }
          }, 800);
        }
      }
    }
  }

  function restoreChapterReadingAnchor(bookId, chIdx) {
    if (_restoringAnchorRetryTimer) {
      clearTimeout(_restoringAnchorRetryTimer);
      _restoringAnchorRetryTimer = null;
    }
    if (_restoringAnchorTimer) {
      clearTimeout(_restoringAnchorTimer);
      _restoringAnchorTimer = null;
    }
    const rs = loadReadingState();
    if (!rs || !rs.chapters) return false;
    const key = bookId + "::" + chIdx;
    const entry = rs.chapters[key];
    if (!entry || entry.completed) {
      return false;
    }
    const postId = entry.postId;
    if (!postId) return false;

    const card = document.querySelector('article.tweet-card[data-post-id="' + CSS.escape(postId) + '"]');
    if (!card) {
      return false;
    }

    _isRestoringAnchor = true;
    suppressAnchorCapture(1200);
    _lastReadingSig = bookId + "::" + chIdx + "::" + postId + "::0";

    const doScroll = function() {
      const currentCard = document.querySelector('article.tweet-card[data-post-id="' + CSS.escape(postId) + '"]');
      if (!currentCard) return;
      const rect = currentCard.getBoundingClientRect();
      const baselineY = 80;
      const targetY = window.pageYOffset + rect.top - baselineY - (entry.offsetY || 0);
      window.scrollTo({ top: Math.max(0, targetY), behavior: "instant" });
    };

    doScroll();
    _restoringAnchorRetryTimer = setTimeout(function() {
      _restoringAnchorRetryTimer = null;
      doScroll();
      suppressAnchorCapture(700);
      _restoringAnchorTimer = setTimeout(function() {
        _isRestoringAnchor = false;
        _restoringAnchorTimer = null;
      }, 500);
    }, 350);

    return true;
  }
  window.captureCurrentReadingAnchor = captureCurrentReadingAnchor;
  window.restoreChapterReadingAnchor = restoreChapterReadingAnchor;

  let _readingAnchorScrollTimer = null;
  window.addEventListener("scroll", function () {
    if (_isRestoringAnchor || Date.now() < _suppressAnchorUntil) return;
    if (_lastUserGestureTs === 0 || Date.now() - _lastUserGestureTs > 5000) return;
    if (_readingAnchorScrollTimer) clearTimeout(_readingAnchorScrollTimer);
    _readingAnchorScrollTimer = setTimeout(function () {
      captureCurrentReadingAnchor();
    }, 300);
  }, { passive: true });

  function classifyGenError(err, httpStatus) {
    return globalThis.XStudy.geminiClient.classifyGenError(err, httpStatus, {
      genAbortRequested: genAbortRequested,
    });
  }

  function recordGenErrorLog(task, book, info, retries, elapsedMs, rawMsg) {
    try {
      const bookName = book ? (book.title || book.id) : (task ? task.bookId : "未知教材");
      const chIdx = task ? task.chapterIdx : 0;
      const chObj = findChapterByIdx(book, chIdx);
      const chTitle = chObj && chObj.title ? chObj.title : ("第 " + (Number(chIdx) + 1) + " 章");
      const netStatus = (typeof navigator !== "undefined" && navigator.onLine === false) ? "離線" : "線上";
      const model = state.customModel || localStorage.getItem("xstudy_gemini_model") || "gemini-3.8-flash";
      const timeStr = new Date().toISOString();
      const redacted = redactGenSecret(rawMsg || "").slice(0, 260);
      const logEntry = {
        time: timeStr,
        network: netStatus,
        model: model,
        book: bookName,
        chapter: chTitle,
        errorCode: info.code,
        errorLabel: info.label,
        nextStep: info.nextStep || "",
        retries: retries,
        elapsedMs: elapsedMs,
        message: redacted
      };
      genErrorLogs.unshift(logEntry);
      if (genErrorLogs.length > 15) genErrorLogs = genErrorLogs.slice(0, 15);
      localStorage.setItem("xstudy_gen_error_logs", JSON.stringify(genErrorLogs));
    } catch (e) {}
  }

  function getGenErrorReportText() {
    if (!genErrorLogs || genErrorLogs.length === 0) return "無最近生成錯誤紀錄";
    return genErrorLogs.map(function (l, idx) {
      const guidePart = l.nextStep ? ("\n指引: " + l.nextStep) : "";
      return "[" + (idx + 1) + "] " + l.time + " | 網路:" + l.network + " | 模型:" + l.model + " | 教材:" + l.book + " " + l.chapter + " | 分類:" + l.errorLabel + " (" + l.errorCode + ") | 重試:" + l.retries + "次 | 耗時:" + l.elapsedMs + "ms" + guidePart + "\n訊息: " + l.message;
    }).join("\n\n");
  }

  function clearGenErrorLogs() {
    genErrorLogs = [];
    try { localStorage.removeItem("xstudy_gen_error_logs"); } catch (e) {}
    showToast("已清除生成錯誤診斷紀錄");
  }

  function retryFailedGenTasks() {
    if (!genFailedTasks || genFailedTasks.length === 0) {
      showToast("目前沒有失敗的生成任務可重試");
      return;
    }
    const tasksToRetry = genFailedTasks.splice(0, genFailedTasks.length);
    tasksToRetry.forEach(function (t) {
      if (!genQueue.some(function (item) { return String(item.bookId) === String(t.bookId) && Number(item.chapterIdx) === Number(t.chapterIdx); })) {
        genQueue.push({ bookId: t.bookId, chapterIdx: t.chapterIdx });
      }
    });
    refreshGenerationUI();
    saveGenQueueSnapshot();
    processGenQueue();
    showToast("已將 " + tasksToRetry.length + " 項失敗任務重新排入生成佇列");
  }

  function getSavedGenQueueCount() {
    try {
      const saved = localStorage.getItem("xstudy_gen_queue_v1");
      if (!saved) return 0;
      const parsed = JSON.parse(saved);
      if (!Array.isArray(parsed)) return 0;
      let count = 0;
      parsed.forEach(function (item) {
        const b = (state.books || []).find(function (x) { return String(x.id) === String(item.bookId); });
        if (!b || !Array.isArray(b.chapters)) return;
        const ch = findChapterByIdx(b, item.chapterIdx);
        if (!ch) return;
        const k = chKey(b.id, Number(item.chapterIdx));
        const cache = chapterCache[k];
        const hasPosts = (cache && Array.isArray(cache.posts) && cache.posts.length > 0) || (ch.postCount > 0) || (ch.generated === true);
        if (!hasPosts) count++;
      });
      return count;
    } catch (e) {
      return 0;
    }
  }

  function resumeSavedGenQueue() {
    try {
      const saved = localStorage.getItem("xstudy_gen_queue_v1");
      if (!saved) {
        showToast("沒有找到儲存的生成佇列快照");
        return;
      }
      const parsed = JSON.parse(saved);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        showToast("佇列快照為空");
        return;
      }
      let added = 0;
      parsed.forEach(function (item) {
        const b = (state.books || []).find(function (x) { return String(x.id) === String(item.bookId); });
        if (!b || !Array.isArray(b.chapters)) return;
        const ch = findChapterByIdx(b, item.chapterIdx);
        if (!ch) return;
        const k = chKey(b.id, Number(item.chapterIdx));
        const cache = chapterCache[k];
        const hasPosts = (cache && Array.isArray(cache.posts) && cache.posts.length > 0) || (ch.postCount > 0) || (ch.generated === true);
        const isInQueue = genQueue.some(function (t) { return String(t.bookId) === String(b.id) && Number(t.chapterIdx) === Number(item.chapterIdx); });
        const isActive = activeGenTask && String(activeGenTask.bookId) === String(b.id) && Number(activeGenTask.chapterIdx) === Number(item.chapterIdx);
        if (!hasPosts && !isInQueue && !isActive) {
          const qTask = { bookId: b.id, chapterIdx: Number(item.chapterIdx) };
          if (item.density) qTask.density = normalizeGenDensity(item.density);
          genQueue.push(qTask);
          added++;
        }
      });
      if (added > 0) {
        refreshGenerationUI();
        saveGenQueueSnapshot();
        processGenQueue();
        showToast("已恢復執行儲存的生成佇列（共 " + added + " 章）");
      } else {
        showToast("佇列快照中的章節皆已生成完畢或已在佇列中");
      }
    } catch (e) {
      showToast("恢復生成佇列失敗");
    }
  }

  window.getGenErrorReportText = getGenErrorReportText;
  window.clearGenErrorLogs = clearGenErrorLogs;
  window.retryFailedGenTasks = retryFailedGenTasks;
  window.getSavedGenQueueCount = getSavedGenQueueCount;
  window.resumeSavedGenQueue = resumeSavedGenQueue;
  let genEpoch = 0;
  let isQueueDragging = false;
  function getChapterIdx(c, fallbackIdx) {
    const parseChNum = function (v) {
      if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return NaN;
      const n = Number(v);
      return Number.isFinite(n) ? n : NaN;
    };
    if (!c) return fallbackIdx;
    let ci = parseChNum(c.index);
    if (isNaN(ci)) ci = parseChNum(c.idx);
    return isNaN(ci) ? fallbackIdx : ci;
  }
  function findChapterPosByIdx(book, chIdx) {
    if (!book || !Array.isArray(book.chapters)) return -1;
    if (chIdx === undefined || chIdx === null || (typeof chIdx === "string" && chIdx.trim() === "")) return -1;
    const target = Number(chIdx);
    if (!Number.isFinite(target) || target < 0) return -1;
    return book.chapters.findIndex(function (c, i) {
      return !!c && getChapterIdx(c, i) === target;
    });
  }
  function findChapterByIdx(book, chIdx) {
    const pos = findChapterPosByIdx(book, chIdx);
    return pos >= 0 ? book.chapters[pos] : null;
  }
  function getNextChapterInfo(book, curChIdx, wrap) {
    if (!book || !Array.isArray(book.chapters) || book.chapters.length === 0) return null;
    const pos = findChapterPosByIdx(book, curChIdx);
    let nextPos = pos >= 0 ? pos + 1 : -1;
    if (nextPos < 0 || nextPos >= book.chapters.length) {
      if (!wrap) return null;
      nextPos = 0;
    }
    const ch = book.chapters[nextPos];
    if (!ch) return null;
    return { ch: ch, chIdx: getChapterIdx(ch, nextPos), pos: nextPos };
  }
  let activeGenTask = null;
  let genAbortRequested = false;
  let isQueueRunning = false;
  let isQueueBarCollapsed = false;
  let currentLightboxPostId = null;

  let activeGenStartedAt = 0;
  let activeGenCharCount = 0;
  let activeGenFirstPostEmitted = false;
  let pendingReturnTarget = null;
  let waitingAutoAppendTarget = null;
  const _prefetchedChKeys = new Set();

  function abortActiveGenTask() {
    if (!activeGenTask) {
      showToast("目前沒有正在生成的任務");
      return;
    }
    const b = state.books.find(function (x) { return String(x.id) === String(activeGenTask.bookId); });
    const bTitle = b ? (b.title || b.id) : activeGenTask.bookId;
    const ch = findChapterByIdx(b, activeGenTask.chapterIdx);
    const chTitle = ch ? (ch.title || ("第 " + (Number(activeGenTask.chapterIdx) + 1) + " 章")) : ("第 " + (Number(activeGenTask.chapterIdx) + 1) + " 章");
    if (activeGenAbortCtrl) {
      try { activeGenAbortCtrl.abort(); } catch (e) {}
    }
    showToast("已中止「" + bTitle + " - " + chTitle + "」，自動接手後續章節");
  }

  function renderGenRecoveryCard(bookId, chIdx, errInfo) {
    if (window._waitingEtaTimer) {
      clearInterval(window._waitingEtaTimer);
      window._waitingEtaTimer = null;
    }
    waitingAutoAppendTarget = null;
    const tempKey = bookId + "__" + chIdx;
    document.querySelectorAll('[data-stream-temp="' + tempKey + '"]').forEach(function (el) {
      el.remove();
    });
    const sentinel = document.getElementById("scroll-sentinel");
    if (!sentinel) return;
    sentinel.style.display = "";
    sentinel.classList.remove("hidden");
    sentinel.style.cursor = "default";
    sentinel.title = "";

    const b = state.books.find(function (x) { return String(x.id) === String(bookId); });
    const ch = findChapterByIdx(b, chIdx);
    const chTitle = ch ? (ch.title || ("第 " + (Number(chIdx) + 1) + " 章")) : ("第 " + (Number(chIdx) + 1) + " 章");
    const label = (errInfo && errInfo.label) || "生成中斷";
    const nextStep = (errInfo && errInfo.nextStep) || "可點擊重試本章，或開啟診斷欄複製報告排查";

    sentinel.innerHTML = [
      '<div class="waiting-card" style="border-color:var(--rose, #f43f5e);">',
      '  <div class="waiting-card-head">',
      '    <span style="font-size:13.5px; font-weight:700; color:var(--text);">本章生成中斷：' + escapeHtml(label) + '</span>',
      '    <span class="waiting-eta-pill" style="background:rgba(244,63,94,0.12); color:var(--rose, #f43f5e);">' + escapeHtml(chTitle) + '</span>',
      '  </div>',
      '  <div style="font-size:12.5px; color:var(--text-muted); line-height:1.5; margin-bottom:10px;">' + escapeHtml(nextStep) + '</div>',
      '  <div class="waiting-actions">',
      '    <button class="waiting-chip-btn" data-action="retry-wait-ch" data-book-id="' + escapeHtml(bookId) + '" data-ch="' + chIdx + '">重試本章</button>',
      '    <button class="waiting-chip-btn" data-action="open-gen-error-modal">查看診斷</button>',
      '  </div>',
      '</div>'
    ].join("");
    if (sentinel.parentNode) sentinel.parentNode.appendChild(sentinel);
  }

  function retryWaitChapter(bookId, chIdx) {
    const numIdx = parseInt(chIdx, 10);
    const b = (state.books || []).find(function (x) { return String(x.id) === String(bookId); });
    if (b && !isNaN(numIdx)) {
      const tempKey = bookId + "__" + numIdx;
      document.querySelectorAll('[data-stream-temp="' + tempKey + '"]').forEach(function (el) {
        el.remove();
      });
      enqueueChapters(bookId, [numIdx], { priority: true, silent: true });
      waitingAutoAppendTarget = { bookId: bookId, chIdx: numIdx, tab: state.activeTab, renderSeq: feedRenderSeq };
      if (typeof window.renderWaitingSentinelCard === "function") {
        window.renderWaitingSentinelCard(b, numIdx);
      }
      showToast("已重新優先排入本章生成");
    }
  }

  window.renderGenRecoveryCard = renderGenRecoveryCard;
  window.retryWaitChapter = retryWaitChapter;

  function getActiveModelId() {
    return state.customModel || localStorage.getItem("xstudy_gemini_model") || "gemini-3.8-flash";
  }

  function getModelDefaultStats(modelId) {
    if (modelId && modelId.includes("lite")) {
      return { msPerKChar: 5500, baseMs: 6000, firstPostMs: 4500, samples: 0 };
    }
    return { msPerKChar: 9500, baseMs: 9000, firstPostMs: 7000, samples: 0 };
  }

  function estimateChapterChars(book, chIdx) {
    if (!book || !book.chapters) return 2200;
    const ch = book.chapters.find(function (c, idx) {
      const cIdx = c.index !== undefined && c.index !== null ? Number(c.index) : (c.idx !== undefined && c.idx !== null ? Number(c.idx) : idx);
      return cIdx === Number(chIdx) || idx === Number(chIdx);
    });
    const actualIdx = ch ? (ch.index !== undefined && ch.index !== null ? Number(ch.index) : (ch.idx !== undefined && ch.idx !== null ? Number(ch.idx) : book.chapters.indexOf(ch))) : Number(chIdx);
    const k = chKey(book.id, actualIdx);
    const cache = chapterCache[k];
    if (cache && typeof cache.rawText === "string" && cache.rawText.length > 200) {
      return Math.max(600, Math.min(20000, cache.rawText.length));
    }
    if (ch && typeof ch.charCount === "number" && ch.charCount > 0) {
      return Math.max(600, Math.min(20000, ch.charCount));
    }
    return 2200;
  }

  function recordGenTiming(modelId, charCount, genMs) {
    if (!modelId || genMs < 1500 || genMs > 180000) return;
    try {
      const statsMap = JSON.parse(localStorage.getItem("xstudy_eta_stats_v1") || "{}");
      const defaults = getModelDefaultStats(modelId);
      const st = statsMap[modelId] || defaults;
      const kChars = Math.max(0.6, charCount / 1000);
      const obsRate = Math.min(35000, Math.max(1500, (genMs - 4000) / kChars));
      const alpha = (st.samples === 0) ? 0.5 : 0.25;
      st.msPerKChar = st.samples === 0 ? obsRate : Math.round(st.msPerKChar * (1 - alpha) + obsRate * alpha);
      st.samples = (st.samples || 0) + 1;
      statsMap[modelId] = st;
      localStorage.setItem("xstudy_eta_stats_v1", JSON.stringify(statsMap));
    } catch (e) {}
  }

  function recordFirstPostTiming(modelId, firstMs) {
    if (!modelId || firstMs < 800 || firstMs > 90000) return;
    try {
      const statsMap = JSON.parse(localStorage.getItem("xstudy_eta_stats_v1") || "{}");
      const defaults = getModelDefaultStats(modelId);
      const st = statsMap[modelId] || defaults;
      if (st.firstPostMs === undefined) st.firstPostMs = defaults.firstPostMs || 6000;
      const alpha = (st.samples === 0) ? 0.5 : 0.25;
      st.firstPostMs = Math.round(st.firstPostMs * (1 - alpha) + firstMs * alpha);
      statsMap[modelId] = st;
      localStorage.setItem("xstudy_eta_stats_v1", JSON.stringify(statsMap));
    } catch (e) {}
  }

  function estimateChapterMs(book, chIdx) {
    const modelId = getActiveModelId();
    const defaults = getModelDefaultStats(modelId);
    let st = defaults;
    try {
      const statsMap = JSON.parse(localStorage.getItem("xstudy_eta_stats_v1") || "{}");
      if (statsMap[modelId]) st = statsMap[modelId];
    } catch (e) {}
    const chars = estimateChapterChars(book, chIdx);
    const ch = typeof findChapterByIdx === "function" ? findChapterByIdx(book, chIdx) : null;
    const imgCnt = ch
      ? Math.min(24, Number(ch.imageCount) || ((Array.isArray(ch.visualPages) ? ch.visualPages.length : 0) + (Array.isArray(ch.scannedPages) ? ch.scannedPages.length : 0)))
      : 0;
    const PESSIMISTIC_ETA_FACTOR = 1.35;
    const rawEst = st.baseMs + Math.max(0.6, chars / 1000) * st.msPerKChar + imgCnt * 800;
    return Math.ceil(rawEst * PESSIMISTIC_ETA_FACTOR);
  }

  function formatDurationShort(ms) {
    return XS_QUEUE_UI.formatDurationShort(ms);
  }

  function estimateWaitForTarget(bookId, chIdx) {
    return XS_QUEUE_UI.estimateWaitForTarget(bookId, chIdx, {
      books: state.books,
      activeGenTask: activeGenTask,
      genQueue: genQueue,
      activeGenStartedAt: activeGenStartedAt,
      activeGenFirstPostEmitted: activeGenFirstPostEmitted,
      estimateChapterMs: estimateChapterMs,
      getActiveModelId: getActiveModelId,
      getModelDefaultStats: getModelDefaultStats,
    });
  }

  function formatEtaText(waitInfo) {
    const sec = Math.max(1, Math.round(waitInfo.remainingMs / 1000));
    if (waitInfo.samples < 2) {
      const low = Math.max(5, Math.round(sec * 0.8));
      const high = Math.round(sec * 1.25);
      return "約 " + low + "–" + high + " 秒（校準中）";
    }
    if (sec < 60) {
      return "約 " + sec + " 秒";
    }
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return "約 " + m + " 分 " + s + " 秒";
  }

  window.getChapterWaitETA = estimateWaitForTarget;
  window.formatChapterWaitETA = formatEtaText;
  window.getPendingReturnTarget = function () { return pendingReturnTarget; };
  window.setPendingReturnTarget = function (t) { pendingReturnTarget = t; };
  window.jumpToPendingReturnTarget = function () {
    if (!pendingReturnTarget) return;
    const t = pendingReturnTarget;
    pendingReturnTarget = null;
    if (state.currentBookId !== t.bookId) {
      state.currentBookId = t.bookId;
      localStorage.setItem("xstudy_current_book", t.bookId);
    }
    state.selectedChapterIdx = t.chIdx;
    feedTailChapterIdx = t.chIdx;
    feedRenderSeq++;
    window._userClickedGoToTop = true;
    if (state.activeTab === "chapters") {
      if (typeof renderChaptersTab === "function") renderChaptersTab();
    } else {
      if (typeof renderFeed === "function") renderFeed(true);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
    showToast("已跳回「" + t.bookTitle + " - " + t.chTitle + "」");
  };

  function getCurrentBook() {
    return (
      state.books.find(function (b) {
        return b.id === state.currentBookId;
      }) || state.books[0]
    );
  }

  function selectDefaultChapterForCurrentBook() {
    const b = getCurrentBook();
    if (b && Array.isArray(b.chapters) && b.chapters.length > 0) {
      const firstCh = b.chapters[0];
      const chIdx = firstCh.index !== undefined && firstCh.index !== null ? Number(firstCh.index) : (firstCh.idx !== undefined && firstCh.idx !== null ? Number(firstCh.idx) : 0);
      state.selectedChapterIdx = chIdx;
      feedTailChapterIdx = chIdx >= 0 ? chIdx : 0;
    } else {
      state.selectedChapterIdx = -1;
      feedTailChapterIdx = 0;
    }
  }

  function getFolderById(fid) {
    if (!fid) return null;
    return (
      (state.folders || []).find(function (f) {
        return f.id === fid;
      }) || null
    );
  }

  function getFolderDisplay(fid) {
    const f = getFolderById(fid);
    return f ? f.icon + " " + f.name : "未分類";
  }

  function deleteFolderById(fid) {
    if (!fid || fid === "all" || fid === "uncategorized") return false;
    const beforeLen = (state.folders || []).length;
    state.folders = (state.folders || []).filter(function (f) {
      return f.id !== fid;
    });
    if (state.folders.length === beforeLen) return false;
    const now = Date.now();
    (state.books || []).forEach(function (b) {
      if (b.folderId === fid) {
        b.folderId = "";
        b.updatedAt = now;
      }
    });
    if (state.libFolderFilter === fid) {
      state.libFolderFilter = "all";
    }
    persistIndexOnly();
    renderLibraryView();
    showToast("資料夾已刪除，內含教材已移回未分類");
    if (typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected) {
      DriveSync.enqueueIndex();
    }
    return true;
  }

  async function recoverBookImagesFromCloud(bookId, silent) {
    if (!bookId || !DriveSync || !DriveSync.cfg || !DriveSync.cfg.connected || !isGDriveLoggedIn()) return 0;
    window._imgRecoverTried = window._imgRecoverTried || new Set();
    window._imgRecoverInFlight = window._imgRecoverInFlight || new Set();
    const key = String(bookId);
    if (window._imgRecoverTried.has(key) || window._imgRecoverInFlight.has(key)) return 0;
    window._imgRecoverInFlight.add(key);

    let recoveredCount = 0;
    try {
      const res = await DriveSync.call("load_book_imgs", { bookId: bookId });
      window._imgRecoverTried.add(key);
      if (res && res.data && res.data.chaptersData) {
        const cloudChapters = res.data.chaptersData;
        const cKeys = Object.keys(cloudChapters);
        for (let i = 0; i < cKeys.length; i++) {
          const icIdx = cKeys[i];
          const cloudCh = cloudChapters[icIdx];
          const cloudImgs = cloudCh && cloudCh.pageImages;
          if (cloudImgs && Object.keys(cloudImgs).length > 0) {
            const k = chKey(bookId, parseInt(icIdx, 10));
            let localCh = chapterCache[k];
            if (!localCh) {
              localCh = await PersistentDB.getChapter(k);
            }
            if (localCh) {
              const localImgs = localCh.pageImages || {};
              if (Object.keys(localImgs).length === 0 || Object.keys(cloudImgs).some(function(pg) { return !localImgs[pg]; })) {
                localCh.pageImages = Object.assign({}, cloudImgs, localImgs);
                chapterCache[k] = localCh;
                await PersistentDB.setChapter(k, localCh);
                recoveredCount += Object.keys(cloudImgs).filter(function(pg) { return !localImgs[pg]; }).length || Object.keys(cloudImgs).length;
              }
            } else {
              const newCh = {
                bookId: bookId,
                index: parseInt(icIdx, 10),
                pageImages: cloudImgs,
                posts: [],
                rawText: ""
              };
              chapterCache[k] = newCh;
              await PersistentDB.setChapter(k, newCh);
              recoveredCount += Object.keys(cloudImgs).length;
            }
          }
        }

        if (recoveredCount > 0) {
          const book = state.books.find(function (b) { return String(b.id) === String(bookId); });
          if (book && Array.isArray(book.chapters)) {
            let totalImgs = 0;
            book.chapters.forEach(function(ch) {
              const cIdx = (ch.index !== undefined && ch.index !== null) ? ch.index : ch.idx;
              const chCache = chapterCache[chKey(bookId, cIdx)];
              if (chCache && chCache.pageImages) {
                const cnt = Object.keys(chCache.pageImages).length;
                ch.imageCount = cnt;
                totalImgs += cnt;
              }
            });
            book.imageCount = totalImgs;
          }
          if (String(state.currentBookId) === String(bookId)) {
            const _sy = window.scrollY;
            renderFeed(true);
            window.scrollTo(0, _sy);
          }
          if (!silent) {
            showToast("已從雲端自動補回 " + recoveredCount + " 張教材圖表", { passive: true });
          }
        }
      }
    } catch (e) {
      console.warn("[recoverBookImagesFromCloud] 失敗:", bookId, e);
    } finally {
      window._imgRecoverInFlight.delete(key);
    }
    return recoveredCount;
  }

  function findChapterIdxOwningPage(book, pdfPage) {
    const p = parseInt(pdfPage, 10);
    if (!book || !Array.isArray(book.chapters) || isNaN(p) || p <= 0) return -1;
    for (let i = 0; i < book.chapters.length; i++) {
      const ch = book.chapters[i];
      if (!ch) continue;
      const sp = parseInt(ch.startPage, 10);
      const ep = parseInt(ch.endPage, 10);
      if (!isNaN(sp) && !isNaN(ep) && p >= sp && p <= ep) {
        return getChapterIdx(ch, i);
      }
    }
    return -1;
  }

  async function ensureBookFigureIndex(book) {
    if (!book || (book.figureIndex && typeof book.figureIndex === "object" && Object.keys(book.figureIndex).length > 0)) return;
    if (!globalThis.XStudy || !globalThis.XStudy.pdfSplit || typeof globalThis.XStudy.pdfSplit.buildBookFigureIndex !== "function") return;
    const collectedPages = [];
    const collectedImgs = {};
    const chapters = Array.isArray(book.chapters) ? book.chapters : [];
    let hadMissingChapter = false;
    for (let i = 0; i < chapters.length; i++) {
      const ci = getChapterIdx(chapters[i], i);
      const ck = chKey(book.id, ci);
      let cached = chapterCache[ck];
      if (!cached && typeof PersistentDB !== "undefined" && typeof PersistentDB.getChapter === "function") {
        try { cached = await PersistentDB.getChapter(ck); } catch (e) { cached = null; }
      }
      if (!cached) { hadMissingChapter = true; continue; }
      if (cached.pageImages && typeof cached.pageImages === "object") {
        Object.keys(cached.pageImages).forEach(function (pk) {
          collectedImgs[pk] = true;
        });
      }
      const raw = String(cached.rawText || "");
      const markerRe = /^===\s*\[PAGE\s+(\d+)\]\s*===\s*$/gm;
      const ms = [];
      let m;
      while ((m = markerRe.exec(raw)) !== null) {
        ms.push({ pageNum: parseInt(m[1], 10), end: markerRe.lastIndex, start: m.index });
      }
      for (let j = 0; j < ms.length; j++) {
        const nextS = j + 1 < ms.length ? ms[j + 1].start : raw.length;
        const body = raw.slice(ms[j].end, nextS).trim();
        if (body) collectedPages.push({ pageNum: ms[j].pageNum, text: body, lines: body.split(/\r?\n/), hasVisual: !!collectedImgs[ms[j].pageNum] });
      }
    }
    const builtIdx = globalThis.XStudy.pdfSplit.buildBookFigureIndex(collectedPages, collectedImgs);
    if (hadMissingChapter && Object.keys(builtIdx).length === 0) return;
    book.figureIndex = builtIdx;
  }

  async function collectCrossChapterRefImages(book, ch, data, rawText) {
    const out = { pages: [], images: Object.create(null), labels: Object.create(null) };
    if (!book || !ch || !data || !rawText) return out;
    if (!globalThis.XStudy || !globalThis.XStudy.pdfSplit || typeof globalThis.XStudy.pdfSplit.extractCrossChapterRefPages !== "function") return out;
    await ensureBookFigureIndex(book);
    const ownSet = new Set();
    const sp = parseInt(ch.startPage, 10);
    const ep = parseInt(ch.endPage, 10);
    if (!isNaN(sp) && !isNaN(ep)) {
      for (let p = sp; p <= ep; p++) ownSet.add(p);
    }
    Object.keys(data.pageImages || {}).forEach(function (pk) {
      const n = parseInt(pk, 10);
      if (!isNaN(n)) ownSet.add(n);
    });
    const refPages = globalThis.XStudy.pdfSplit.extractCrossChapterRefPages(rawText, ownSet, book);
    for (let i = 0; i < refPages.length && out.pages.length < 4; i++) {
      const pg = refPages[i];
      const ownerIdx = findChapterIdxOwningPage(book, pg);
      if (ownerIdx < 0) continue;
      const ownerData = await ensureChapter(book.id, ownerIdx, { skipCrossRef: true });
      const url = ownerData && ownerData.pageImages && (ownerData.pageImages[pg] || ownerData.pageImages[String(pg)]);
      if (!url) continue;
      const ownerCh = findChapterByIdx(book, ownerIdx);
      const srcChTitle = (ownerCh && ownerCh.title) || ("第 " + (ownerIdx + 1) + " 章");
      const ed = formatBookPage(book, pg);
      out.pages.push(pg);
      out.images[pg] = url;
      out.labels[pg] = "【跨章參照圖 P." + pg + (ed ? ("｜書本" + ed) : "") + "（出自「" + srcChTitle + "」）】";
    }
    return out;
  }

  async function prewarmCrossChapterPostImages(bookId, chIdx, chData) {
    if (!chData || !Array.isArray(chData.posts) || chData.posts.length === 0) return;
    const book = (state.books || []).find(function (b) { return String(b.id) === String(bookId); });
    if (!book) return;
    const ownImgs = chData.pageImages || {};
    const ownersToLoad = new Set();
    chData.posts.forEach(function (p) {
      if (!p || !p.needsImage) return;
      const pgs = Array.isArray(p.sourcePages) && p.sourcePages.length ? p.sourcePages : (p.sourcePage ? [p.sourcePage] : []);
      pgs.forEach(function (rawPg) {
        const pg = parseInt(rawPg, 10);
        if (isNaN(pg) || pg <= 0) return;
        if (ownImgs[pg] || ownImgs[String(pg)]) return;
        const ownerIdx = findChapterIdxOwningPage(book, pg);
        if (ownerIdx >= 0 && Number(ownerIdx) !== Number(chIdx)) {
          ownersToLoad.add(ownerIdx);
        }
      });
    });
    for (const ownerIdx of ownersToLoad) {
      await ensureChapter(bookId, ownerIdx, { skipCrossRef: true });
    }
  }

  async function ensureChapter(bookId, chIdx, opts) {
    const skipCrossRef = !!(opts && opts.skipCrossRef);
    const k = chKey(bookId, chIdx);
    if (chapterCache[k]) {
      if (!skipCrossRef) await prewarmCrossChapterPostImages(bookId, chIdx, chapterCache[k]);
      return chapterCache[k];
    }
    const local = await PersistentDB.getChapter(k);
    if (local) {
      local.posts = sanitizePosts(local.posts || []);
      local.pageImages = local.pageImages || {};
      chapterCache[k] = local;
      if (!skipCrossRef) await prewarmCrossChapterPostImages(bookId, chIdx, local);
      return local;
    }
    if (DriveSync.cfg.connected && isGDriveLoggedIn()) {
      try {
        const dr = await DriveSync.call("load_book", { bookId: bookId });
        if (dr.data && dr.data.chaptersData && typeof dr.data.chaptersData === "object") {
          const allChKeys = Object.keys(dr.data.chaptersData);
          for (let ci = 0; ci < allChKeys.length; ci++) {
            const otherIdx = allChKeys[ci];
            const otherK = chKey(bookId, otherIdx);
            const rawCh = dr.data.chaptersData[otherIdx];
            if (!rawCh) continue;
            if (chapterCache[otherK]) continue;
            const existLocal = await PersistentDB.getChapter(otherK);
            if (existLocal) {
              existLocal.posts = sanitizePosts(existLocal.posts || []);
              existLocal.pageImages = existLocal.pageImages || {};
              chapterCache[otherK] = existLocal;
              continue;
            }
            rawCh.posts = sanitizePosts(rawCh.posts || []);
            rawCh.pageImages = rawCh.pageImages || {};
            chapterCache[otherK] = rawCh;
            await PersistentDB.setChapter(otherK, rawCh);
          }
          if (chapterCache[k]) {
            if (Object.keys(chapterCache[k].pageImages || {}).length === 0) {
              await recoverBookImagesFromCloud(bookId, true);
            }
            if (!skipCrossRef) await prewarmCrossChapterPostImages(bookId, chIdx, chapterCache[k]);
            return chapterCache[k];
          }
        }
      } catch (e) {}
    }
    return { rawText: "", posts: [], pageImages: {}, imageMode: "smart" };
  }

  async function loadBookChapters(book) {
    if (!book || !Array.isArray(book.chapters)) return;
    for (let i = 0; i < book.chapters.length; i++) {
      const ch = book.chapters[i];
      const chIdx =
        ch && ch.index !== undefined && ch.index !== null
          ? ch.index
          : ch && ch.idx !== undefined && ch.idx !== null
            ? ch.idx
            : i;
      await ensureChapter(book.id, chIdx);
    }
    let needsRecovery = false;
    for (let i = 0; i < book.chapters.length; i++) {
      const ch = book.chapters[i];
      const chIdx = (ch.index !== undefined && ch.index !== null) ? ch.index : (ch.idx !== undefined && ch.idx !== null ? ch.idx : i);
      const k = chKey(book.id, chIdx);
      const chData = chapterCache[k];
      const hasImg = chData && chData.pageImages && Object.keys(chData.pageImages).length > 0;
      if (!hasImg) {
        const hasPostsNeedImg = chData && Array.isArray(chData.posts) && chData.posts.some(function(p) { return p.needsImage && p.sourcePage; });
        if (hasPostsNeedImg || (ch.imageCount && ch.imageCount > 0)) {
          needsRecovery = true;
          break;
        }
      }
    }
    if (needsRecovery && DriveSync.cfg.connected && isGDriveLoggedIn()) {
      await recoverBookImagesFromCloud(book.id, false);
    }
  }

  function getPostsForCurrentBook() {
    const book = getCurrentBook();
    if (!book) return [];
    const all = [];
    const cannedSnippet =
      "此題常考鑑別診斷與陷阱題型，請特別留意關鍵詞與例外情況";
    (book.chapters || []).forEach(function (ch, _chMapIdx) {
      const chIndex =
        ch.index !== undefined && ch.index !== null
          ? ch.index
          : ch.idx !== undefined && ch.idx !== null
            ? ch.idx
            : _chMapIdx;
      if (state.selectedChapterIdx >= 0 && chIndex !== state.selectedChapterIdx)
        return;
      const data = chapterCache[chKey(book.id, chIndex)];
      if (isTocChapter(ch.title, data && data.rawText)) return;
      if (data && Array.isArray(data.posts)) {
        data.posts = data.posts.filter(function (p) {
          return (
            p &&
            p.text &&
            !/[\.·…•\-_]{4,}\s*\d+/.test(p.text) &&
            String(p.chapter || "").trim() !== "目錄"
          );
        });
        const beforeLen = data.posts.length;
        data.posts = data.posts.filter(function (p) {
          return (
            p &&
            p.text &&
            p.text.indexOf(
              "此單元著重於基本觀念的掌握與題型判斷，複習時請特別留意專有名詞定義與標準流程！",
            ) === -1
          );
        });
        if (beforeLen > 0 && data.posts.length === 0) {
          ch.status = "pending";
          ch.postCount = 0;
        }
        data.posts.forEach(function (p) {
          if (Array.isArray(p.threads)) {
            p.threads = p.threads.filter(function (t) {
              return t && t.text && t.text.indexOf(cannedSnippet) === -1;
            });
          }
          all.push(Object.assign({}, p, { _bookId: book.id, _chIdx: chIndex }));
        });
      }
    });
    return all;
  }

  const GEN_DENSITY_PRESETS = XS_PROMPTS.GEN_DENSITY_PRESETS;

  function normalizeGenDensity(val) {
    return XS_PROMPTS.normalizeGenDensity(val);
  }

  function syncGenDensityUI() {
    var code = normalizeGenDensity(state.genDensity);
    var cfg = GEN_DENSITY_PRESETS[code];
    var badge = document.getElementById("gen-density-badge");
    if (badge) badge.textContent = cfg.label;
    var desc = document.getElementById("gen-density-desc");
    if (desc) desc.textContent = cfg.desc;
    document.querySelectorAll('[data-action="set-gen-density"]').forEach(function (btn) {
      btn.classList.toggle("active", btn.dataset && btn.dataset.density === code);
    });
  }

  function setGenDensity(val, opts) {
    opts = opts || {};
    var code = normalizeGenDensity(val);
    state.genDensity = code;
    try { localStorage.setItem("xstudy_gen_density_v1", code); } catch (e) {}
    syncGenDensityUI();
    if (!opts.silent) {
      if (typeof persistIndexOnly === "function") persistIndexOnly();
      showToast("已切換預設密度為「" + GEN_DENSITY_PRESETS[code].label + "」（套用於後續新生成／重生成章節）");
    }
  }

  function getPostImages(post) {
    if (!post || !post.needsImage) return [];
    const bid = post._bookId !== undefined && post._bookId !== null ? post._bookId : state.currentBookId;
    const cidx = post._chIdx !== undefined && post._chIdx !== null ? post._chIdx : state.selectedChapterIdx;
    const ch = chapterCache[chKey(bid, cidx)];
    if (!ch || !ch.pageImages) return [];
    const pages = [];
    if (Array.isArray(post.sourcePages) && post.sourcePages.length) {
      post.sourcePages.forEach(function (p) {
        var n = parseInt(p, 10);
        if (!isNaN(n) && n > 0 && pages.indexOf(n) === -1) pages.push(n);
      });
    }
    if (!pages.length && post.sourcePage) {
      var sp = parseInt(post.sourcePage, 10);
      if (!isNaN(sp) && sp > 0) pages.push(sp);
    }
    const cleanGuideFn = (globalThis.XStudy && globalThis.XStudy.postRender && typeof globalThis.XStudy.postRender.cleanImgGuideBoilerplate === "function")
      ? globalThis.XStudy.postRender.cleanImgGuideBoilerplate
      : function (s) { return String(s || ""); };
    const sharedRawGuide = (post.text && typeof splitImgGuide === "function") ? (splitImgGuide(post.text).guide || "") : "";
    const sharedGuide = cleanGuideFn(String(sharedRawGuide || "")
      .replace(/^\s*(?:🖼️\s*)?\*{0,2}(?:這張原文怎麼看|原文圖表導讀|原文圖說|圖表導讀|圖說)\s*[:：]\*{0,2}\s*/, "")
      .trim());
    const guideByPage = Object.create(null);
    if (Array.isArray(post.imageGuides)) {
      post.imageGuides.forEach(function (g) {
        if (!g || typeof g !== "object") return;
        const gp = parseInt(g.page, 10);
        if (!isNaN(gp) && gp > 0) {
          guideByPage[gp] = {
            caption: String(g.caption || "").trim(),
            guide: cleanGuideFn(String(g.guide || "").trim()),
          };
        }
      });
    }
    const fallbackCap = String(post.imageCaption || "").trim();
    const bookForImg = (state.books || []).find(function (b) { return String(b.id) === String(bid); }) || null;
    const out = [];
    for (let i = 0; i < pages.length && out.length < 4; i++) {
      const pg = pages[i];
      let url = ch.pageImages[pg] || ch.pageImages[String(pg)] || null;
      if (!url && bookForImg) {
        const ownerIdx = findChapterIdxOwningPage(bookForImg, pg);
        if (ownerIdx >= 0 && Number(ownerIdx) !== Number(cidx)) {
          const ownerCh = chapterCache[chKey(bid, ownerIdx)];
          if (ownerCh && ownerCh.pageImages) {
            url = ownerCh.pageImages[pg] || ownerCh.pageImages[String(pg)] || null;
          }
        }
      }
      if (url) {
        const entry = guideByPage[pg] || null;
        out.push({
          page: pg,
          url: url,
          caption: (entry && entry.caption) ? entry.caption : fallbackCap,
          guide: (entry && entry.guide !== undefined) ? entry.guide : sharedGuide,
        });
      }
    }
    return out;
  }

  function getPostImage(post, specificPage) {
    if (!post || !post.needsImage) return null;
    if (specificPage !== undefined && specificPage !== null) {
      const bid = post._bookId !== undefined && post._bookId !== null ? post._bookId : state.currentBookId;
      const cidx = post._chIdx !== undefined && post._chIdx !== null ? post._chIdx : state.selectedChapterIdx;
      const ch = chapterCache[chKey(bid, cidx)];
      const pNum = parseInt(specificPage, 10);
      if (ch && ch.pageImages && !isNaN(pNum)) {
        let hit = ch.pageImages[pNum] || ch.pageImages[String(pNum)] || null;
        if (!hit) {
          const bookForImg = (state.books || []).find(function (b) { return String(b.id) === String(bid); }) || null;
          const ownerIdx = bookForImg ? findChapterIdxOwningPage(bookForImg, pNum) : -1;
          if (ownerIdx >= 0 && Number(ownerIdx) !== Number(cidx)) {
            const ownerCh = chapterCache[chKey(bid, ownerIdx)];
            if (ownerCh && ownerCh.pageImages) {
              hit = ownerCh.pageImages[pNum] || ownerCh.pageImages[String(pNum)] || null;
            }
          }
        }
        if (hit) return hit;
      }
    }
    const imgs = getPostImages(post);
    return imgs.length ? imgs[0].url : null;
  }

  function getPostDeepItems(post) {
    if (!post || !post.threads) return [];
    let raw = post.threads;
    if (typeof raw === "string") {
      raw = [raw];
    } else if (!Array.isArray(raw)) {
      raw = [raw];
    }
    const cannedSnippet =
      "此題常考鑑別診斷與陷阱題型，請特別留意關鍵詞與例外情況";
    const result = [];
    raw.forEach(function (t) {
      if (!t) return;
      let txt = "";
      let auth = "AI 深度解析";
      let av = "🔬";
      if (typeof t === "string") {
        txt = t;
      } else if (typeof t === "object") {
        txt = t.text || t.content || t.body || "";
        if (t.author) auth = t.author;
        if (t.avatar) av = t.avatar;
      }
      txt = String(txt).trim();
      if (txt && txt.indexOf(cannedSnippet) === -1) {
        result.push({
          author: auth,
          avatar: av,
          text: txt
        });
      }
    });
    return result;
  }

  function buildSettingsIndex() {
    const _verNum = getSyncAppVerNum();
    const cleanBooks = Array.isArray(state.books)
      ? state.books.map(function (b) {
          if (!b || typeof b !== "object") return b;
          const copy = {};
          Object.keys(b).forEach(function (k) {
            if (k.charAt(0) === "_") return;
            copy[k] = b[k];
          });
          return copy;
        })
      : [];
    return {
      schemaVersion: 6,
      syncRev: Number((DriveSync && DriveSync.localBaseRev) || 0),
      lastWriterAppVer: "v" + _verNum,
      lastWriterAppVerNum: _verNum,
      updatedAt: state.updatedAt || Date.now(),
      folders: state.folders,
      books: cleanBooks,
      currentBookId: state.currentBookId,
      selectedChapterIdx: state.selectedChapterIdx,
      readingState: loadReadingState() || null,
      etaStats: (function () { try { return JSON.parse(localStorage.getItem("xstudy_eta_stats_v1") || "{}"); } catch (e) { return {}; } })(),
      splitHabits: (function () {
        try {
          const pdfMod = globalThis.XStudy && globalThis.XStudy.pdfSplit;
          if (pdfMod && typeof pdfMod.loadSplitHabits === "function") return pdfMod.loadSplitHabits();
          const raw = localStorage.getItem("xstudy_split_habits_v1");
          const arr = raw ? JSON.parse(raw) : [];
          return Array.isArray(arr) ? arr : [];
        } catch (e) { return []; }
      })(),
      customApiKey: getEffectiveApiKey(),
      customModel:
        state.customModel ||
        localStorage.getItem("xstudy_gemini_model") ||
        "gemini-3.8-flash",
      profile: state.profile,
      darkMode: state.darkMode,
      maskKeywords: state.maskKeywords,
      autoPruneUnusedImages: state.autoPruneUnusedImages,
      pushMode: state.pushMode,
      pushFreq: state.pushFreq,
      genDensity: normalizeGenDensity(state.genDensity),
      likes: state.likes,
      retweets: state.retweets,
      bookmarks: state.bookmarks,
      interactionTs: state.interactionTs || { likes: {}, bookmarks: {}, retweets: {} },
      quizResults: state.quizResults,
      chapterStats: state.chapterStats || {},
      combo: state.combo,
      maxCombo: state.maxCombo,
      totalAnswered: state.totalAnswered,
      totalCorrect: state.totalCorrect,
      behaviorSignals: (function () {
        try {
          loadBehaviorSignals();
          return {
            updatedAt: behaviorSignalsData.updatedAt || Date.now(),
            posts: serializeCleanBehaviorPosts(behaviorSignalsData.posts),
            dailyLog: behaviorSignalsData.dailyLog || {}
          };
        } catch (e) { return null; }
      })(),
    };
  }

  function persistIndexOnly() {
    state.updatedAt = Date.now();
    const idx = buildSettingsIndex();
    PersistentDB.setKV("profile_v3", idx);
    PersistentDB.setKV("books_v3", state.books);
    PersistentDB.setKV("folders_v5", state.folders);
    if (state.customApiKey !== undefined) {
      localStorage.setItem("xstudy_gemini_api_key", state.customApiKey);
      PersistentDB.setKV("custom_api_key", state.customApiKey);
    }
    if (state.customModel !== undefined) {
      localStorage.setItem("xstudy_gemini_model", state.customModel);
      PersistentDB.setKV("custom_model", state.customModel);
    }
    if (!DriveSync.cfg.connected || !isGDriveLoggedIn()) {
      try { localStorage.setItem("xstudy_pending_index_sync", "1"); } catch (e) {}
    }
    DriveSync.enqueueIndex();
  }

  async function buildTextBookBundle(book) {
    const chaptersData = {};
    for (let i = 0; i < (book.chapters || []).length; i++) {
      const ch = book.chapters[i];
      const idx =
        ch && ch.index !== undefined && ch.index !== null
          ? ch.index
          : ch && ch.idx !== undefined && ch.idx !== null
            ? ch.idx
            : i;
      const chData = await ensureChapter(book.id, idx);
      chaptersData[idx] = Object.assign({}, chData, { pageImages: {} });
    }
    return { meta: book, chaptersData: chaptersData };
  }

  async function buildImageBookBundle(book) {
    const chaptersData = {};
    let hasImgs = false;
    for (let i = 0; i < (book.chapters || []).length; i++) {
      const ch = book.chapters[i];
      const idx =
        ch && ch.index !== undefined && ch.index !== null
          ? ch.index
          : ch && ch.idx !== undefined && ch.idx !== null
            ? ch.idx
            : i;
      const chData = await ensureChapter(book.id, idx);
      if (chData && chData.pageImages && Object.keys(chData.pageImages).length > 0) {
        chaptersData[idx] = { pageImages: chData.pageImages };
        hasImgs = true;
      }
    }
    return hasImgs ? { id: book.id, chaptersData: chaptersData } : null;
  }

  async function buildBookBundle(book) {
    const chaptersData = {};
    for (let i = 0; i < (book.chapters || []).length; i++) {
      const ch = book.chapters[i];
      const idx =
        ch && ch.index !== undefined && ch.index !== null
          ? ch.index
          : ch && ch.idx !== undefined && ch.idx !== null
            ? ch.idx
            : i;
      chaptersData[idx] = await ensureChapter(book.id, idx);
    }
    return { meta: book, chaptersData: chaptersData };
  }

  async function persistChapterAndBook(book, chIdx) {
    const k = chKey(book.id, chIdx);
    const data = chapterCache[k];
    if (!data) return;
    const chMeta = (book.chapters || []).find(function (c, idx) {
      const cIdx =
        c && c.index !== undefined && c.index !== null
          ? c.index
          : c && c.idx !== undefined && c.idx !== null
            ? c.idx
            : idx;
      return cIdx === chIdx;
    });
    if (chMeta) chMeta.imageCount = Object.keys(data.pageImages || {}).length;
    await PersistentDB.setChapter(k, data);
    book.updatedAt = Date.now();
    state.updatedAt = Date.now();
    const idx = buildSettingsIndex();
    PersistentDB.setKV("profile_v3", idx);
    PersistentDB.setKV("books_v3", state.books);
    DriveSync.enqueueBook(book.id);
  }

  function mergeToggleMapWithTs(localMap, localTs, remoteMap, remoteTs) {
    const lMap = (localMap && typeof localMap === "object") ? localMap : {};
    const rMap = (remoteMap && typeof remoteMap === "object") ? remoteMap : {};
    const lTs = (localTs && typeof localTs === "object") ? localTs : {};
    const rTs = (remoteTs && typeof remoteTs === "object") ? remoteTs : {};
    const outMap = {};
    const outTs = {};
    const keys = new Set(Object.keys(lMap).concat(Object.keys(rMap), Object.keys(lTs), Object.keys(rTs)));
    keys.forEach(function (pid) {
      const hasL = Object.prototype.hasOwnProperty.call(lMap, pid);
      const hasR = Object.prototype.hasOwnProperty.call(rMap, pid);
      const lT = Number(lTs[pid]) || 0;
      const rT = Number(rTs[pid]) || 0;
      if (lT > 0 || rT > 0) {
        if (rT > lT) {
          outMap[pid] = !!rMap[pid];
          outTs[pid] = rT;
        } else if (lT > rT) {
          outMap[pid] = !!lMap[pid];
          outTs[pid] = lT;
        } else {
          outMap[pid] = hasL ? !!lMap[pid] : !!rMap[pid];
          outTs[pid] = lT;
        }
      } else {
        // Legacy fallback when neither side carries a timestamp (keeps S6 compatible)
        if (hasL && hasR) {
          outMap[pid] = !!lMap[pid] || !!rMap[pid];
        } else if (hasR) {
          outMap[pid] = !!rMap[pid];
        } else {
          outMap[pid] = !!lMap[pid];
        }
      }
    });
    return { map: outMap, ts: outTs };
  }

  function recordInteractionTs(field, pid) {
    if (!state.interactionTs || typeof state.interactionTs !== "object") {
      state.interactionTs = { likes: {}, bookmarks: {}, retweets: {} };
    }
    if (!state.interactionTs[field] || typeof state.interactionTs[field] !== "object") {
      state.interactionTs[field] = {};
    }
    const prev = Number(state.interactionTs[field][pid]) || 0;
    const next = Math.max(Date.now(), prev + 1);
    state.interactionTs[field][pid] = next;
    return next;
  }

  function mergeBookMetaForCloud(localB, remoteB) {
    if (!localB) return remoteB;
    const merged = Object.assign({}, remoteB);
    const lRead = Number(localB.lastReadAt) || 0;
    const rRead = Number(remoteB.lastReadAt) || 0;
    const maxRead = Math.max(lRead, rRead);
    if (maxRead > 0) merged.lastReadAt = maxRead;
    const lDis = Number(localB.recentDismissedAt) || 0;
    const rDis = Number(remoteB.recentDismissedAt) || 0;
    const maxDis = Math.max(lDis, rDis);
    if (maxDis > 0) merged.recentDismissedAt = maxDis;

    const lHasOff = typeof localB.pageOffset === "number" && !isNaN(localB.pageOffset);
    const rHasOff = typeof remoteB.pageOffset === "number" && !isNaN(remoteB.pageOffset);
    if (lHasOff && !rHasOff) merged.pageOffset = localB.pageOffset;
    else if (!lHasOff && rHasOff) merged.pageOffset = remoteB.pageOffset;
    else if (lHasOff && rHasOff) {
      merged.pageOffset = (Number(localB.updatedAt) || 0) > (Number(remoteB.updatedAt) || 0) ? localB.pageOffset : remoteB.pageOffset;
    }
    if (!merged.pageLabels && localB.pageLabels && typeof localB.pageLabels === "object") {
      merged.pageLabels = Object.assign({}, localB.pageLabels);
    }
    if ((merged.detectedPageOffset === undefined || merged.detectedPageOffset === null) && typeof localB.detectedPageOffset === "number") {
      merged.detectedPageOffset = localB.detectedPageOffset;
    }
    if ((localB.figureIndex && typeof localB.figureIndex === "object") || (remoteB.figureIndex && typeof remoteB.figureIndex === "object")) {
      merged.figureIndex = Object.assign({}, localB.figureIndex || {}, remoteB.figureIndex || {});
    }
    if (Array.isArray(localB.chapters) && Array.isArray(remoteB.chapters) && localB.chapters.length === remoteB.chapters.length) {
      merged.chapters = remoteB.chapters.map(function (rCh, pos) {
        const lCh = localB.chapters[pos];
        if (!lCh || !rCh) return rCh;
        const lIdx = getChapterIdx(lCh, pos);
        const rIdx = getChapterIdx(rCh, pos);
        if (Number(lIdx) !== Number(rIdx)) return rCh;
        if (lCh.status === "ready" && (Number(lCh.postCount) || 0) > 0 && (rCh.status !== "ready" || (Number(rCh.postCount) || 0) === 0)) {
          return Object.assign({}, rCh, {
            status: lCh.status,
            postCount: lCh.postCount,
            coveragePercent: lCh.coveragePercent !== undefined ? lCh.coveragePercent : rCh.coveragePercent,
            coverageMissingCount: lCh.coverageMissingCount !== undefined ? lCh.coverageMissingCount : rCh.coverageMissingCount,
          });
        }
        return rCh;
      });
    }
    return merged;
  }

  function mergeChapterDataForCloud(localCh, remoteCh, localBookUpdatedAt, remoteBookUpdatedAt) {
    if (!localCh || typeof localCh !== "object") {
      return { data: remoteCh, localHadExtra: false };
    }
    const merged = Object.assign({}, remoteCh);
    let localHadExtra = false;

    const lImgs = (localCh.pageImages && typeof localCh.pageImages === "object") ? localCh.pageImages : {};
    const rImgs = (remoteCh.pageImages && typeof remoteCh.pageImages === "object") ? remoteCh.pageImages : {};
    merged.pageImages = Object.assign({}, lImgs, rImgs);
    if (!String(merged.rawText || "").trim() && String(localCh.rawText || "").trim()) {
      merged.rawText = localCh.rawText;
    }

    const lPosts = Array.isArray(localCh.posts) ? localCh.posts : [];
    const rPosts = Array.isArray(remoteCh.posts) ? remoteCh.posts : [];
    if (lPosts.length > 0 && rPosts.length === 0) {
      merged.posts = lPosts.slice();
      if (Array.isArray(localCh.omittedNotes) && localCh.omittedNotes.length > 0) merged.omittedNotes = localCh.omittedNotes.slice();
      if (localCh.coverageAudit) merged.coverageAudit = localCh.coverageAudit;
      if (localCh.genDensity) merged.genDensity = localCh.genDensity;
      localHadExtra = true;
    } else if (rPosts.length > 0 && lPosts.length === 0) {
      merged.posts = rPosts.slice();
    } else if (lPosts.length > 0 && rPosts.length > 0) {
      const rIdSet = new Set(rPosts.map(function (p) { return p && p.id ? String(p.id) : ""; }).filter(Boolean));
      const lById = Object.create(null);
      let hasOverlap = false;
      lPosts.forEach(function (p) {
        if (p && p.id) {
          const sid = String(p.id);
          lById[sid] = p;
          if (rIdSet.has(sid)) hasOverlap = true;
        }
      });
      if (hasOverlap) {
        const out = rPosts.map(function (rp) {
          const lp = rp && rp.id ? lById[String(rp.id)] : null;
          if (!lp) return rp;
          const rTh = Array.isArray(rp.threads) ? rp.threads : [];
          const lTh = Array.isArray(lp.threads) ? lp.threads : [];
          if (lTh.length > rTh.length) {
            localHadExtra = true;
            return Object.assign({}, rp, { threads: lTh.slice() });
          }
          return rp;
        });
        lPosts.forEach(function (lp) {
          if (lp && lp.id && !rIdSet.has(String(lp.id))) {
            out.push(lp);
            localHadExtra = true;
          }
        });
        merged.posts = out;
      } else {
        // 無共同 ID 代表某台整章重新生成：選較新整批，不混入舊批幽靈貼文
        if ((Number(remoteBookUpdatedAt) || 0) >= (Number(localBookUpdatedAt) || 0)) {
          merged.posts = rPosts.slice();
        } else {
          merged.posts = lPosts.slice();
          localHadExtra = true;
        }
      }
    }

    if (localCh.coverageAudit && remoteCh.coverageAudit) {
      const lTs = Number(localCh.coverageAudit.supplementedAt || localCh.coverageAudit.checkedAt || 0);
      const rTs = Number(remoteCh.coverageAudit.supplementedAt || remoteCh.coverageAudit.checkedAt || 0);
      merged.coverageAudit = lTs > rTs ? localCh.coverageAudit : remoteCh.coverageAudit;
    } else if (localCh.coverageAudit && !remoteCh.coverageAudit) {
      merged.coverageAudit = localCh.coverageAudit;
    }

    return { data: merged, localHadExtra: localHadExtra };
  }

  async function applyRestoredPayload(indexData, booksData, legacyChapters, opts) {
    if (!indexData && !booksData) return { ok: false };
    opts = opts || {};
    const isCloudMerge = opts.source === "auto-boot" || opts.source === "auto-pull" || opts.source === "manual-pull" || !!opts.fromConflict;
    const localBookUpdatedAtMap = Object.create(null);
    (state.books || []).forEach(function (b) {
      if (b && b.id !== undefined) localBookUpdatedAtMap[String(b.id)] = Number(b.updatedAt) || 0;
    });
    if (indexData && !opts.skipGuard) {
      const regReasons = detectSyncRegression(indexData, { isCloudMerge: isCloudMerge });
      if (regReasons.length > 0) {
        const okApply = confirm(
          "偵測到雲端同步將大幅變動本機資料（" + regReasons.join("、") + "）。\n\n按「確定」套用雲端資料（系統已先建立本機時光機還原點）；\n按「取消」保留本機目前資料。"
        );
        if (!okApply) {
          showToast("已取消同步並保留本機資料");
          return { aborted: true };
        }
      }
    }
    if (!opts.skipSnapshot && (state.books && state.books.length > 0)) {
      await saveTimeMachineSnapshot(opts.snapshotReason || "雲端同步前自動備份");
    }
    let remoteIsNewer = false;
    const _prevBookId = state.currentBookId;
    const _prevChIdx = state.selectedChapterIdx;
    const _prevLocalRS = loadReadingState() || { updatedAt: 0, activeBookId: "", activeChapterIdx: -1, chapters: {} };
    const _prevLocalPostId = (_prevLocalRS.chapters && _prevLocalRS.chapters[_prevBookId + "::" + _prevChIdx]) ? _prevLocalRS.chapters[_prevBookId + "::" + _prevChIdx].postId : "";
    if (indexData) {
      if (indexData.profile) {
        const localProfTs = (state.profile && state.profile.updatedAt) || 0;
        const remoteProfTs = (indexData.profile && indexData.profile.updatedAt) || 0;
        let hasPending = false;
        try { hasPending = localStorage.getItem("xstudy_pending_index_sync") === "1"; } catch (e) {}
        const localStateTs = state.updatedAt || 0;
        const remoteStateTs = indexData.updatedAt || 0;
        const shouldOverwrite = remoteProfTs >= localProfTs && !(hasPending && localStateTs > remoteStateTs);
        if (shouldOverwrite) {
          state.profile = Object.assign({}, indexData.profile);
        } else {
          state.profile = Object.assign({}, indexData.profile, state.profile);
        }
      }
      if (Array.isArray(indexData.folders)) {
        let localIdxDirty = false;
        try { localIdxDirty = !!(DriveSync.dirtyIndex || localStorage.getItem("xstudy_pending_index_sync") === "1"); } catch (e) {}
        if (isCloudMerge && localIdxDirty) {
          const fMap = Object.create(null);
          const mergedFolders = [];
          indexData.folders.forEach(function (f) {
            if (f && f.id !== undefined && !fMap[String(f.id)]) { fMap[String(f.id)] = true; mergedFolders.push(f); }
          });
          (state.folders || []).forEach(function (f) {
            if (f && f.id !== undefined && !fMap[String(f.id)]) { fMap[String(f.id)] = true; mergedFolders.push(f); }
          });
          state.folders = mergedFolders;
        } else {
          state.folders = indexData.folders;
        }
      }
      if (Array.isArray(indexData.books)) {
        const remoteBookIds = {};
        indexData.books.forEach(function (b) { if (b && b.id !== undefined) remoteBookIds[String(b.id)] = true; });
        state.books = state.books.filter(function (b) {
          const bid = String(b.id);
          if (remoteBookIds[bid]) return true;
          if (isCloudMerge && DriveSync.dirtyBooks && DriveSync.dirtyBooks[bid]) return true;
          return false;
        });
        let _clearedDel = false;
        let _keptLocalDirty = false;
        indexData.books.forEach(function (rB) {
          if (!rB || rB.id === undefined) return;
          const _rid = String(rB.id);
          if (DriveSync.deletedBooks && DriveSync.deletedBooks[_rid]) {
            if (isCloudMerge) {
              _keptLocalDirty = true;
              return;
            }
            delete DriveSync.deletedBooks[_rid];
            _clearedDel = true;
          }
          const existing = state.books.find(function (b) { return String(b.id) === _rid; });
          if (existing) {
            if (isCloudMerge) {
              Object.assign(existing, mergeBookMetaForCloud(existing, rB));
            } else {
              Object.assign(existing, rB);
            }
          } else {
            state.books.push(rB);
          }
        });
        if (_keptLocalDirty) DriveSync.dirtyIndex = true;
        if (_clearedDel && typeof DriveSync.persistSyncQueue === "function") DriveSync.persistSyncQueue();
        if (state.books.length === 0) {
          state.currentBookId = "";
          state.selectedChapterIdx = 0;
        }
      }
      if (state.currentBookId && !state.books.some(function (b) { return String(b.id) === String(state.currentBookId); })) {
        state.currentBookId = (indexData.currentBookId && state.books.some(function (b) { return String(b.id) === String(indexData.currentBookId); })) ? indexData.currentBookId : (state.books[0] ? state.books[0].id : "");
      } else if (indexData.currentBookId && !state.currentBookId && state.books.some(function (b) { return String(b.id) === String(indexData.currentBookId); })) {
        state.currentBookId = indexData.currentBookId;
      }
      if (indexData.darkMode !== undefined)
        state.darkMode = !!indexData.darkMode;
      if (indexData.maskKeywords !== undefined)
        state.maskKeywords = !!indexData.maskKeywords;
      if (indexData.autoPruneUnusedImages !== undefined)
        state.autoPruneUnusedImages = !!indexData.autoPruneUnusedImages;
      if (indexData.pushMode) state.pushMode = indexData.pushMode;
      if (indexData.pushFreq) state.pushFreq = indexData.pushFreq;
      if (indexData.genDensity) {
        state.genDensity = normalizeGenDensity(indexData.genDensity);
        try { localStorage.setItem("xstudy_gen_density_v1", state.genDensity); } catch (e) {}
        syncGenDensityUI();
      }
      if (indexData.likes || indexData.retweets || indexData.bookmarks || indexData.interactionTs) {
        const lITs = (state.interactionTs && typeof state.interactionTs === "object") ? state.interactionTs : { likes: {}, bookmarks: {}, retweets: {} };
        const rITs = (indexData.interactionTs && typeof indexData.interactionTs === "object") ? indexData.interactionTs : {};
        const nextITs = {
          likes: Object.assign({}, lITs.likes || {}),
          bookmarks: Object.assign({}, lITs.bookmarks || {}),
          retweets: Object.assign({}, lITs.retweets || {}),
        };
        if (indexData.likes || rITs.likes) {
          const m = mergeToggleMapWithTs(state.likes, lITs.likes, indexData.likes, rITs.likes);
          state.likes = m.map;
          nextITs.likes = m.ts;
        }
        if (indexData.retweets || rITs.retweets) {
          const m = mergeToggleMapWithTs(state.retweets, lITs.retweets, indexData.retweets, rITs.retweets);
          state.retweets = m.map;
          nextITs.retweets = m.ts;
        }
        if (indexData.bookmarks || rITs.bookmarks) {
          const m = mergeToggleMapWithTs(state.bookmarks, lITs.bookmarks, indexData.bookmarks, rITs.bookmarks);
          state.bookmarks = m.map;
          nextITs.bookmarks = m.ts;
        }
        state.interactionTs = nextITs;
      }
      if (indexData.quizResults) {
        state.quizResults = state.quizResults || {};
        Object.keys(indexData.quizResults).forEach(function (pid) {
          const rem = indexData.quizResults[pid];
          const loc = state.quizResults[pid];
          if (!loc) {
            state.quizResults[pid] = rem;
          } else {
            state.quizResults[pid] = {
              answered: Math.max(loc.answered || 0, rem.answered || 0),
              correct: Math.max(loc.correct || 0, rem.correct || 0),
              passed: Boolean(loc.passed || rem.passed),
              answers: Object.assign({}, rem.answers || {}, loc.answers || {})
            };
          }
        });
      }
      if (indexData.chapterStats) {
        state.chapterStats = state.chapterStats || {};
        Object.keys(indexData.chapterStats).forEach(function (ck) {
          const rem = indexData.chapterStats[ck];
          const loc = state.chapterStats[ck];
          if (!loc) {
            state.chapterStats[ck] = rem;
          } else {
            state.chapterStats[ck] = {
              rounds: Math.max(loc.rounds || 0, rem.rounds || 0),
              answered: Math.max(loc.answered || 0, rem.answered || 0),
              correct: Math.max(loc.correct || 0, rem.correct || 0)
            };
          }
        });
      }
      if (indexData.readingState && typeof indexData.readingState === "object") {
        clearTimeout(_readingAnchorScrollTimer);
        _readingAnchorScrollTimer = null;
        clearTimeout(_readingSyncTimer);
        _readingSyncTimer = null;
        suppressAnchorCapture(2000);
        const localRS = loadReadingState() || { updatedAt: 0, activeBookId: "", activeChapterIdx: -1, chapters: {} };
        const remoteRS = indexData.readingState;
        remoteIsNewer = (remoteRS.updatedAt || 0) > (localRS.updatedAt || 0) + 1000;
        const mergedChapters = Object.assign({}, localRS.chapters || {});
        if (remoteRS.chapters && typeof remoteRS.chapters === "object") {
          Object.keys(remoteRS.chapters).forEach(function (k) {
            const rCh = remoteRS.chapters[k];
            const lCh = mergedChapters[k];
            if (!lCh || (rCh.updatedAt || 0) >= (lCh.updatedAt || 0)) {
              mergedChapters[k] = rCh;
            }
          });
        }
        const mergedRS = {
          updatedAt: Math.max(localRS.updatedAt || 0, remoteRS.updatedAt || 0),
          activeBookId: remoteIsNewer ? (remoteRS.activeBookId || localRS.activeBookId) : (localRS.activeBookId || remoteRS.activeBookId),
          activeChapterIdx: remoteIsNewer ? (remoteRS.activeChapterIdx !== undefined ? remoteRS.activeChapterIdx : localRS.activeChapterIdx) : (localRS.activeChapterIdx !== undefined ? localRS.activeChapterIdx : remoteRS.activeChapterIdx),
          chapters: mergedChapters
        };
        saveReadingState(mergedRS);
        if (remoteIsNewer && remoteRS.activeBookId && remoteRS.activeChapterIdx !== undefined) {
          const rKey = remoteRS.activeBookId + "::" + remoteRS.activeChapterIdx;
          const rEntry = mergedChapters[rKey];
          if (rEntry && rEntry.postId) {
            _lastReadingSig = remoteRS.activeBookId + "::" + remoteRS.activeChapterIdx + "::" + rEntry.postId + "::" + (rEntry.completed ? 1 : 0);
          }
        }
      }
      if (indexData.etaStats && typeof indexData.etaStats === "object") {
        try {
          const localStats = JSON.parse(localStorage.getItem("xstudy_eta_stats_v1") || "{}");
          Object.keys(indexData.etaStats).forEach(function (mId) {
            const rSt = indexData.etaStats[mId];
            const lSt = localStats[mId];
            if (!lSt || (rSt.samples || 0) >= (lSt.samples || 0)) {
              localStats[mId] = Object.assign({ firstPostMs: mId.includes("lite") ? 4500 : 7000 }, rSt);
            } else if (lSt && !lSt.firstPostMs) {
              lSt.firstPostMs = mId.includes("lite") ? 4500 : 7000;
            }
          });
          localStorage.setItem("xstudy_eta_stats_v1", JSON.stringify(localStats));
        } catch (e) {}
      }
      if (Array.isArray(indexData.splitHabits) && indexData.splitHabits.length > 0) {
        try {
          const pdfMod = globalThis.XStudy && globalThis.XStudy.pdfSplit;
          if (pdfMod && typeof pdfMod.mergeSplitHabits === "function" && typeof pdfMod.saveSplitHabits === "function") {
            const mergedHabits = pdfMod.mergeSplitHabits(pdfMod.loadSplitHabits(), indexData.splitHabits, 40);
            pdfMod.saveSplitHabits(mergedHabits);
          }
        } catch (e) {}
      }
      if (indexData.behaviorSignals && typeof indexData.behaviorSignals === "object") {
        try {
          loadBehaviorSignals();
          const remoteBS = indexData.behaviorSignals;
          if (remoteBS.updatedAt && remoteBS.updatedAt > (behaviorSignalsData.updatedAt || 0)) {
            behaviorSignalsData.updatedAt = remoteBS.updatedAt;
          }
          if (remoteBS.posts && typeof remoteBS.posts === "object") {
            const cleanRemotePosts = serializeCleanBehaviorPosts(remoteBS.posts);
            Object.keys(cleanRemotePosts).forEach(function (pid) {
              const rP = cleanRemotePosts[pid];
              if (!behaviorSignalsData.posts[pid]) {
                behaviorSignalsData.posts[pid] = Object.assign({}, rP);
              } else {
                const lP = behaviorSignalsData.posts[pid];
                lP.dwellSec = Math.max(lP.dwellSec || 0, rP.dwellSec || 0);
                lP.revisitCount = Math.max(lP.revisitCount || 0, rP.revisitCount || 0);
                lP.interactCount = Math.max(lP.interactCount || 0, rP.interactCount || 0);
                lP.wrongCount = Math.max(lP.wrongCount || 0, rP.wrongCount || 0);
                lP.readDone = Boolean(lP.readDone || rP.readDone);
                lP.lastSeenAt = Math.max(lP.lastSeenAt || 0, rP.lastSeenAt || 0);
                if (rP.bookId) lP.bookId = rP.bookId;
                if (rP.chIdx !== undefined) lP.chIdx = rP.chIdx;
              }
            });
          }
          if (remoteBS.dailyLog && typeof remoteBS.dailyLog === "object") {
            Object.keys(remoteBS.dailyLog).forEach(function (dateKey) {
              const rD = remoteBS.dailyLog[dateKey];
              if (!behaviorSignalsData.dailyLog[dateKey]) {
                behaviorSignalsData.dailyLog[dateKey] = { read: Number(rD.read) || 0, correct: Number(rD.correct) || 0 };
              } else {
                const lD = behaviorSignalsData.dailyLog[dateKey];
                lD.read = Math.max(lD.read || 0, Number(rD.read) || 0);
                lD.correct = Math.max(lD.correct || 0, Number(rD.correct) || 0);
              }
            });
          }
          saveBehaviorSignals();
        } catch (e) {}
      }
      if (indexData.combo !== undefined) state.combo = indexData.combo;
      if (indexData.maxCombo !== undefined)
        state.maxCombo = Math.max(state.maxCombo || 0, indexData.maxCombo);
      if (indexData.totalAnswered !== undefined)
        state.totalAnswered = Math.max(state.totalAnswered || 0, indexData.totalAnswered || 0);
      if (indexData.totalCorrect !== undefined)
        state.totalCorrect = Math.max(state.totalCorrect || 0, indexData.totalCorrect || 0);
      if (indexData.updatedAt)
        state.updatedAt = Math.max(state.updatedAt || 0, indexData.updatedAt || 0);
      if (indexData.customApiKey && indexData.customApiKey.trim()) {
        state.customApiKey = indexData.customApiKey.trim();
        localStorage.setItem("xstudy_gemini_api_key", state.customApiKey);
        PersistentDB.setKV("custom_api_key", state.customApiKey);
      }
      if (indexData.customModel) {
        state.customModel = indexData.customModel;
        localStorage.setItem("xstudy_gemini_model", indexData.customModel);
      }
    }
    if (booksData && typeof booksData === "object") {
      const bKeys = Object.keys(booksData);
      for (let bi = 0; bi < bKeys.length; bi++) {
        const bid = bKeys[bi];
        const bundle = booksData[bid];
        if (bundle && bundle.chaptersData) {
          const cKeys = Object.keys(bundle.chaptersData);
          const keepIdxSet = new Set();
          for (let ci = 0; ci < cKeys.length; ci++) {
            const rawKey = cKeys[ci];
            const cIdx = parseInt(rawKey, 10);
            if (isNaN(cIdx)) continue;
            const cData = bundle.chaptersData[rawKey];
            if (!cData || typeof cData !== "object") continue;
            keepIdxSet.add(String(cIdx));
            const k = chKey(bid, cIdx);
            cData.posts = sanitizePosts(cData.posts || []);
            const prevCh = chapterCache[k] || (await PersistentDB.getChapter(k));
            let finalChData = cData;
            if (isCloudMerge && prevCh) {
              const rBookMetaForTs = (indexData && Array.isArray(indexData.books)) ? indexData.books.find(function (b) { return b && String(b.id) === String(bid); }) : null;
              const mergeRes = mergeChapterDataForCloud(
                prevCh,
                cData,
                localBookUpdatedAtMap[String(bid)] || 0,
                (rBookMetaForTs && Number(rBookMetaForTs.updatedAt)) || 0
              );
              finalChData = mergeRes.data;
              if (mergeRes.localHadExtra) {
                const liveB = state.books.find(function (b) { return String(b.id) === String(bid); });
                if (liveB && Array.isArray(liveB.chapters)) {
                  const liveCh = findChapterByIdx(liveB, cIdx);
                  if (liveCh) {
                    liveCh.status = "ready";
                    liveCh.postCount = Array.isArray(finalChData.posts) ? finalChData.posts.length : 0;
                  }
                }
                DriveSync.dirtyBooks[String(bid)] = true;
                DriveSync._dirtySeq[String(bid)] = ((DriveSync._dirtySeq && DriveSync._dirtySeq[String(bid)]) || 0) + 1;
                DriveSync.dirtyIndex = true;
                if (typeof DriveSync.persistSyncQueue === "function") DriveSync.persistSyncQueue();
              }
            } else {
              if (!finalChData.pageImages || Object.keys(finalChData.pageImages).length === 0) {
                if (prevCh && prevCh.pageImages && Object.keys(prevCh.pageImages).length > 0) {
                  finalChData.pageImages = prevCh.pageImages;
                } else {
                  finalChData.pageImages = {};
                }
              }
            }
            chapterCache[k] = finalChData;
            await PersistentDB.setChapter(k, finalChData);
          }
          if (cKeys.length > 0) {
            const rBookMeta = (indexData && Array.isArray(indexData.books)) ? indexData.books.find(function (b) { return b && String(b.id) === String(bid); }) : null;
            if (rBookMeta && Array.isArray(rBookMeta.chapters)) {
              rBookMeta.chapters.forEach(function (ch, pos) { keepIdxSet.add(String(getChapterIdx(ch, pos))); });
            }
            const prefix = String(bid) + "__";
            const cachedKeys = Object.keys(chapterCache);
            for (let ki = 0; ki < cachedKeys.length; ki++) {
              const ck = cachedKeys[ki];
              if (ck.indexOf(prefix) === 0) {
                const suffix = ck.slice(prefix.length);
                if (!keepIdxSet.has(suffix)) {
                  delete chapterCache[ck];
                  await PersistentDB.deleteChapter(ck);
                }
              }
            }
          }
        }
      }
    }
    if (legacyChapters && typeof legacyChapters === "object") {
      const legKeys = Object.keys(legacyChapters);
      for (let li = 0; li < legKeys.length; li++) {
        const lk = legKeys[li];
        const lData = legacyChapters[lk];
        if (lData) {
          lData.posts = sanitizePosts(lData.posts || []);
          if (!lData.pageImages || Object.keys(lData.pageImages).length === 0) {
            const prevCh = chapterCache[lk] || (await PersistentDB.getChapter(lk));
            if (prevCh && prevCh.pageImages && Object.keys(prevCh.pageImages).length > 0) {
              lData.pageImages = prevCh.pageImages;
            } else {
              lData.pageImages = {};
            }
          }
          chapterCache[lk] = lData;
          await PersistentDB.setChapter(lk, lData);
        }
      }
    }
    await PersistentDB.setKV("profile_v3", buildSettingsIndex());
    await PersistentDB.setKV("books_v3", state.books);
    await PersistentDB.setKV("folders_v5", state.folders);

    const _keepY = window.scrollY;
    let didAutoJump = false;
    if (indexData && indexData.readingState && indexData.readingState.activeBookId && remoteIsNewer) {
      const rBookId = indexData.readingState.activeBookId;
      const rChIdx = indexData.readingState.activeChapterIdx;
      const targetBook = state.books.find(function (b) { return String(b.id) === String(rBookId); });
      const nowTs = Date.now();
      const hasValidRemoteCh = !!(targetBook && (Array.isArray(targetBook.chapters) && targetBook.chapters.length > 0 ? findChapterPosByIdx(targetBook, rChIdx) >= 0 : (rChIdx >= 0 && rChIdx < (targetBook.chaptersCount || 9999))));
      if (hasValidRemoteCh && (nowTs - _lastUserScrollTs > 3000)) {
        const key = rBookId + "::" + rChIdx;
        const remotePostId = indexData.readingState.chapters && indexData.readingState.chapters[key] ? indexData.readingState.chapters[key].postId : "";

        if (_prevBookId !== rBookId || _prevChIdx !== rChIdx || (remotePostId && _prevLocalPostId !== remotePostId)) {
          state.currentBookId = rBookId;
          state.selectedChapterIdx = rChIdx;
          state.view = "home";
          state.activeTab = "recommend";
          didAutoJump = true;
          showToast("已同步至雲端最新閱讀位置", { passive: true });
        }
      }
    }

    if (!remoteIsNewer && !didAutoJump && state.currentBookId === _prevBookId && state.selectedChapterIdx === _prevChIdx) {
      window._preserveScrollOnce = _keepY;
    }

    await loadBookChapters(getCurrentBook());
    applyTheme();
    updateHeader();
    updateDrawerInfo();
    syncTabActiveUI();
    renderChapterBar();
    renderFeed(true);
    renderLibraryView();
    updateReelsModalUI();
    updateCloudSettingsUI();

    if (
      !opts.partialFailure &&
      indexData &&
      Number(indexData.syncRev) > 0 &&
      (opts.source === "auto-pull" || opts.source === "manual-pull" || opts.source === "auto-boot")
    ) {
      DriveSync.setLocalBaseRev(Number(indexData.syncRev));
    }
    if (
      !opts.fromConflict &&
      localStorage.getItem("xstudy_pending_index_sync") === "1" &&
      DriveSync.cfg.connected &&
      isGDriveLoggedIn() &&
      !DriveSync.cloudVersionBlocked &&
      DriveSync.hydrated
    ) {
      DriveSync.enqueueIndex();
    }
  }

  function updateCloudSettingsUI() {
    const uIn = document.getElementById("drive-url-input");
    const sIn = document.getElementById("drive-secret-input");
    const fIn = document.getElementById("drive-folder-input");
    const idIn = document.getElementById("drive-client-id-input");
    const tIn = document.getElementById("drive-autosync-toggle");
    const bEl = document.getElementById("cloud-status-badge");
    const wiz = document.getElementById("gas-wizard-details");

    if (uIn && DriveSync.cfg.url) uIn.value = DriveSync.cfg.url;
    if (sIn && DriveSync.cfg.secret) sIn.value = DriveSync.cfg.secret;
    if (fIn && DriveSync.cfg.folderName) fIn.value = DriveSync.cfg.folderName;
    if (idIn) idIn.value = DriveSync.cfg.clientId || localStorage.getItem("gasClientId") || DEFAULT_GDRIVE_CLIENT_ID;
    if (tIn) tIn.checked = DriveSync.cfg.autoSync !== false;

    const isConn = !!(DriveSync.cfg.connected && isGDriveLoggedIn());
    if (bEl) {
      if (DriveSync.cloudVersionBlocked) {
        bEl.textContent = "雲端版本較新（已鎖定寫入）";
        bEl.style.color = "var(--rose, #f4212e)";
      } else if (isConn) {
        bEl.textContent = "Google 已登入";
        bEl.style.color = "var(--emerald)";
      } else {
        bEl.textContent = "尚未連線至 Google 雲端硬碟";
        bEl.style.color = "var(--text-muted)";
      }
    }
    const connectBtn = document.querySelector('button[data-action="drive-connect"]');
    if (connectBtn) {
      if (isConn) {
        connectBtn.textContent = "已登入";
        connectBtn.style.background = "rgba(16, 185, 129, 0.15)";
        connectBtn.style.color = "var(--emerald)";
        connectBtn.style.borderColor = "var(--emerald)";
        connectBtn.style.borderWidth = "1px";
        connectBtn.style.borderStyle = "solid";
      } else {
        connectBtn.textContent = "一鍵登入 Google 同步";
        connectBtn.style.background = "";
        connectBtn.style.color = "";
        connectBtn.style.borderColor = "";
        connectBtn.style.borderWidth = "";
      }
    }
    if (wiz) {
      wiz.open = !isConn;
    }
    updateHeader();
  }

  async function initDriveSyncFromStorage() {
    let cfg = null;
    try {
      cfg = await PersistentDB.getKV("drive_config");
    } catch (e) {
      console.error("[DB] 讀取 drive_config 失敗:", e);
    }
    const gasUrl =
      localStorage.getItem("gasUrl") ||
      localStorage.getItem("xstudy_gas_url") ||
      (cfg && cfg.url) ||
      "";
    const gasSecret =
      localStorage.getItem("gasSecret") ||
      localStorage.getItem("xstudy_gas_secret") ||
      (cfg && cfg.secret) ||
      "xstudy-2026-secret";
    const gasFolder =
      localStorage.getItem("gasFolder") ||
      (cfg && cfg.folderName) ||
      "X-Study_推學教材庫";
    const gasClientId =
      localStorage.getItem("gasClientId") ||
      (cfg && cfg.clientId) ||
      DEFAULT_GDRIVE_CLIENT_ID;

    const savedAutoSync = localStorage.getItem("gasAutoSync");
    if (savedAutoSync !== null) {
      DriveSync.cfg.autoSync = savedAutoSync === "true";
    } else if (cfg && typeof cfg.autoSync === "boolean") {
      DriveSync.cfg.autoSync = cfg.autoSync;
    }
    if (isGDriveLoggedIn()) {
      DriveSync.cfg.connected = true;
    }
    if (gasUrl) {
      DriveSync.cfg.url = gasUrl;
      DriveSync.cfg.secret = gasSecret;
      DriveSync.cfg.folderName = gasFolder;
      DriveSync.cfg.clientId = gasClientId;
      DriveSync.cfg.connected = true;
      if (!DriveSync.status || DriveSync.status === "local") {
        DriveSync.setStatus("synced");
      }
      updateCloudSettingsUI();
      if (isGDriveLoggedIn()) {
        DriveSync.autoCheckRemoteOnBoot();
      } else {
        trySilentGDriveRenew({ notifyOnFail: true });
      }
    } else {
      DriveSync.cfg.clientId = gasClientId;
      if (!isGDriveLoggedIn()) {
        DriveSync.setStatus("local");
        trySilentGDriveRenew({ notifyOnFail: true });
      } else {
        DriveSync.autoCheckRemoteOnBoot();
      }
      updateCloudSettingsUI();
    }

    // 前景切換靜默續期統一收束於單一 visibilitychange 監聽器，僅保留具防重入保護的定時續期
    if (!window._gdriveSilentRenewTimer) {
      window._gdriveSilentRenewTimer = setInterval(function() {
        if (!isGDriveLoggedIn() && document.visibilityState === "visible") {
          trySilentGDriveRenew({ notifyOnFail: false });
        }
      }, 600000);
    }
  }

  // =========================================================================
  // 7. 章節邊界識別演算法（PDF Outline + 頁面結構標題，支援動態精細度與知識含量切分）
  // =========================================================================
  function cleanRepeatedPageArtifacts(pages) {
    return XS_PDF_SPLIT.cleanRepeatedPageArtifacts(pages);
  }
  function detectAlternatingBilingualPages(pages) {
    return XS_PDF_SPLIT.detectAlternatingBilingualPages(pages);
  }
  function detectHeadingOnLines(lines) {
    return XS_PDF_SPLIT.detectHeadingOnLines(lines);
  }
  function detectChaptersFromPages(pages, outlineItems, granularity = 2) {
    return XS_PDF_SPLIT.detectChaptersFromPages(pages, outlineItems, granularity);
  }
  function splitPagesIntoExactChapters(pages, targetCount) {
    return XS_PDF_SPLIT.splitPagesIntoExactChapters(pages, targetCount);
  }

  function selectChapterImagePages(ch, data, rawText) {
    const startP = parseInt(ch && ch.startPage, 10) || 1;
    const endP = parseInt(ch && ch.endPage, 10) || startP;
    const imgs = (data && data.pageImages) || {};
    const allPages = [];
    for (let p = startP; p <= endP; p++) {
      if (imgs[p]) allPages.push(p);
    }
    const MAX_AI_IMAGES = 24;
    if (allPages.length <= MAX_AI_IMAGES) {
      return { selected: allPages, skipped: [], allCount: allPages.length };
    }
    const scannedSet = new Set(Array.isArray(ch && ch.scannedPages) ? ch.scannedPages.map(Number) : []);
    const pageTextMap = {};
    const parts = String(rawText || "").split(/\[第(\d+)頁\]/);
    for (let i = 1; i < parts.length; i += 2) {
      pageTextMap[parseInt(parts[i], 10)] = parts[i + 1] || "";
    }
    const figRe = /(?:Figure|Fig\.?|Table|Mechanism|圖|表|示意圖|結構|機制|反應式)/i;
    const priority1 = allPages.filter(function (p) { return scannedSet.has(p); });
    const priority2 = allPages.filter(function (p) { return !scannedSet.has(p) && figRe.test(pageTextMap[p] || ""); });
    const priority3 = allPages.filter(function (p) { return !scannedSet.has(p) && !figRe.test(pageTextMap[p] || ""); });
    const pickUniform = function (arr, limit) {
      if (arr.length <= limit) return arr.slice();
      const res = [];
      for (let i = 0; i < limit; i++) {
        const idx = Math.min(arr.length - 1, Math.floor((i * arr.length) / limit));
        if (res.indexOf(arr[idx]) === -1) res.push(arr[idx]);
      }
      return res;
    };
    let selected = priority1.slice(0, MAX_AI_IMAGES);
    if (selected.length < MAX_AI_IMAGES) {
      selected = selected.concat(pickUniform(priority2, MAX_AI_IMAGES - selected.length));
    }
    if (selected.length < MAX_AI_IMAGES) {
      selected = selected.concat(pickUniform(priority3, MAX_AI_IMAGES - selected.length));
    }
    selected.sort(function (a, b) { return a - b; });
    const selSet = new Set(selected);
    const skipped = allPages.filter(function (p) { return !selSet.has(p); });
    return { selected: selected, skipped: skipped, allCount: allPages.length };
  }

  function compressImageForAI(dataUrl, maxWidth, quality) {
    maxWidth = maxWidth || 1440;
    quality = quality !== undefined ? quality : 0.85;
    return new Promise(function (resolve) {
      if (!dataUrl) {
        resolve(null);
        return;
      }
      if (typeof Image === "undefined") {
        resolve(dataUrl);
        return;
      }
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.width;
          var h = img.height;
          if (w > maxWidth) {
            h = Math.round((h * maxWidth) / w);
            w = maxWidth;
          }
          var canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          var ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.imageSmoothingEnabled = true;
          if ("imageSmoothingQuality" in ctx) ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, 0, 0, w, h);
          var compressed = canvas.toDataURL("image/jpeg", quality);
          resolve(compressed);
        } catch (e) {
          resolve(null);
        }
      };
      img.onerror = function () {
        resolve(null);
      };
      img.src = dataUrl;
    });
  }

  // =========================================================================
  // 8. Gemini API 呼叫（已抽出至 js/gemini_client.js）
  // =========================================================================
  function getGeminiClientDeps() {
    return {
      getApiKey: function () {
        return getEffectiveApiKey();
      },
      getModel: function () {
        return state.customModel || localStorage.getItem("xstudy_gemini_model") || "gemini-3.8-flash";
      },
    };
  }

  async function callGeminiJSON(parts, schema, imageParts, opts) {
    return globalThis.XStudy.geminiClient.callGeminiJSON(parts, schema, imageParts, opts, getGeminiClientDeps());
  }

  function extractCompletedArrayObjects(rawJson, arrayKey, startIndex) {
    return globalThis.XStudy.geminiClient.extractCompletedArrayObjects(rawJson, arrayKey, startIndex);
  }

  async function callGeminiPostsStream(parts, schema, imageParts, opts) {
    return globalThis.XStudy.geminiClient.callGeminiPostsStream(parts, schema, imageParts, opts, getGeminiClientDeps());
  }

  // =========================================================================
  // 9. UI 控制、對話框、高畫質燈箱與時間軸渲染
  // =========================================================================
  function syncBodyScrollLock() {
    const anyOpen = document.querySelectorAll(
      "#library-modal:not(.hidden), #settings-modal:not(.hidden), #quiz-modal:not(.hidden), #upload-modal:not(.hidden), #lightbox-modal:not(.hidden), #custom-dialog:not(.hidden), #progress-modal:not(.hidden), #profile-modal:not(.hidden), #edit-profile-modal:not(.hidden), #reels-modal:not(.hidden), #chapter-adjust-modal:not(.hidden)"
    ).length > 0;
    if (anyOpen) {
      document.body.classList.add("modal-open");
    } else {
      document.body.classList.remove("modal-open");
    }
  }

  function openModal(id) {
    closeDrawer();
    const el = document.getElementById(id);
    if (el) el.classList.remove("hidden");
    syncBodyScrollLock();
  }
  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add("hidden");
    syncBodyScrollLock();
    if (id === "settings-modal" && typeof syncSettingsQueueTicker === "function") syncSettingsQueueTicker();
    if (id === "lightbox-modal") {
      if (globalThis.XStudy && globalThis.XStudy.lightbox && typeof globalThis.XStudy.lightbox.resetVectorOverlay === "function") {
        globalThis.XStudy.lightbox.resetVectorOverlay();
      }
      if (globalThis.XStudy && globalThis.XStudy.pdfVault && typeof globalThis.XStudy.pdfVault.releaseDoc === "function") {
        globalThis.XStudy.pdfVault.releaseDoc(false);
      }
    }
  }
  function openDrawer() {
    updateDrawerInfo();
    document.getElementById("drawer-backdrop").classList.remove("hidden");
    document.getElementById("left-drawer").classList.remove("hidden");
  }
  function closeDrawer() {
    document.getElementById("drawer-backdrop").classList.add("hidden");
    document.getElementById("left-drawer").classList.add("hidden");
  }

  function openCustomDialog(innerHtml, opts) {
    const o = opts || {};
    const dlg = document.getElementById("custom-dialog");
    const box = document.getElementById("custom-dialog-box");
    if (!dlg || !box) return;
    dlg.dataset.backdropDismiss = o.backdropDismiss === false ? "0" : "1";
    delete dlg.dataset.covBookId;
    delete dlg.dataset.covChIdx;
    if (box.classList && typeof box.classList.add === "function") {
      box.classList.add("dialog-has-close");
    }
    const closeBtnHtml = '<button class="dialog-close-x" data-action="close-dialog" type="button" aria-label="關閉">✕</button>';
    box.innerHTML = closeBtnHtml + innerHtml;
    dlg.classList.remove("hidden");
    if (!window._customDialogBackdropBound && typeof dlg.addEventListener === "function") {
      window._customDialogBackdropBound = true;
      dlg.addEventListener("click", function (e) {
        if (e.target === dlg && dlg.dataset.backdropDismiss !== "0") {
          closeCustomDialog();
        }
      });
    }
    syncBodyScrollLock();
  }
  function closeCustomDialog() {
    _pendingBindPdfFn = null;
    const dlg = document.getElementById("custom-dialog");
    if (dlg) {
      dlg.classList.add("hidden");
      delete dlg.dataset.covBookId;
      delete dlg.dataset.covChIdx;
    }
    syncBodyScrollLock();
  }
  function closeChPopover() {
    window.XStudy.uiKit.closePopoverMenu("ch-popover-menu");
  }

  if (!window._v125EscBound) {
    window._v125EscBound = true;
    document.addEventListener("keydown", function(e) {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        const customDlg = document.getElementById("custom-dialog");
        if (customDlg && !customDlg.classList.contains("hidden")) {
          e.preventDefault();
          closeCustomDialog();
          return;
        }
        const lightboxModal = document.getElementById("lightbox-modal");
        if (lightboxModal && !lightboxModal.classList.contains("hidden")) {
          e.preventDefault();
          closeModal("lightbox-modal");
          return;
        }
        const chPop = document.getElementById("ch-popover-menu");
        if (chPop) {
          e.preventDefault();
          closeChPopover();
          return;
        }
        const modalIds = [
          "quiz-modal",
          "chapter-adjust-modal",
          "edit-profile-modal",
          "progress-modal",
          "reels-modal",
          "upload-modal",
          "settings-modal",
          "library-modal",
          "profile-modal"
        ];
        for (let i = 0; i < modalIds.length; i++) {
          const mEl = document.getElementById(modalIds[i]);
          if (mEl && !mEl.classList.contains("hidden")) {
            e.preventDefault();
            closeModal(modalIds[i]);
            return;
          }
        }
        const leftDrawer = document.getElementById("left-drawer");
        if (leftDrawer && !leftDrawer.classList.contains("hidden")) {
          e.preventDefault();
          closeDrawer();
          return;
        }
      } else if (e.key === "Enter") {
        const customDlg = document.getElementById("custom-dialog");
        if (customDlg && !customDlg.classList.contains("hidden")) {
          const activeEl = document.activeElement;
          if (activeEl && activeEl.tagName === "INPUT" && activeEl.type !== "button" && activeEl.type !== "checkbox" && activeEl.type !== "radio" && customDlg.contains(activeEl)) {
            e.preventDefault();
            const confirmBtn = customDlg.querySelector('button[data-action^="confirm-"]');
            if (confirmBtn) {
              confirmBtn.click();
            }
          }
        }
      }
    });
  }

  function applyTheme() {
    document.documentElement.classList.toggle("dark", !!state.darkMode);
    const dt = document.getElementById("btn-drawer-theme");
    if (dt) dt.textContent = state.darkMode ? "淺色模式" : "深色模式";
    const st = document.getElementById("set-dark-toggle");
    if (st) st.checked = !!state.darkMode;
  }

  const FONT_SCALE_KEYS = ["sm", "md", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl"];
  const FONT_SCALE_NAMES = {
    sm: "標準",
    md: "舒適",
    lg: "偏大",
    xl: "大",
    "2xl": "加大",
    "3xl": "特大",
    "4xl": "超大",
    "5xl": "極大",
    "6xl": "巨幅",
    "7xl": "極致"
  };

  function applyFontSize(size) {
    if (!size || FONT_SCALE_KEYS.indexOf(size) === -1) {
      size = "sm";
    }
    if (document.body) {
      document.body.dataset.fontSize = size;
    }
    try {
      localStorage.setItem("xstudy_font_size", size);
    } catch (e) {}

    const slider = document.getElementById("font-size-slider");
    if (slider) {
      const idx = FONT_SCALE_KEYS.indexOf(size);
      if (idx !== -1) {
        slider.value = String(idx);
      }
    }
    const label = document.getElementById("font-size-label");
    if (label) {
      label.textContent = FONT_SCALE_NAMES[size] || "標準";
    }

    const btns = document.querySelectorAll('[data-action="set-font-size"]');
    btns.forEach(function (btn) {
      const match = btn.dataset.size === size;
      btn.classList.toggle("active", match);
      btn.setAttribute("aria-pressed", match ? "true" : "false");
    });
    if (typeof updateAppShellPadding === "function") {
      requestAnimationFrame(updateAppShellPadding);
    }
  }

  function updateDrawerInfo() {
    const p = state.profile || {};
    const mastered = Object.values(state.quizResults).filter(function (r) {
      return r.passed;
    }).length;
    const setTxt = function (id, v) {
      const el = document.getElementById(id);
      if (el) el.textContent = v;
    };
    setTxt("drawer-avatar", sanitizeAvatar(p.avatar || "🦊", "me"));
    setTxt("drawer-name", p.name || "林羿帆");
    setTxt("drawer-handle", p.handle || "@yifan_dent");
    setTxt("drawer-bio", p.bio || "把滑推特的時間拿來刷期末共筆 🔥");
    setTxt("dm-mastered", mastered);
    setTxt("dm-combo", state.maxCombo || 0);
    setTxt("dm-books", state.books.length);
    if (typeof APP_VER !== "undefined") setTxt("drawer-app-ver", "X-Study " + APP_VER);
  }

  function updateHeader() {
    const book = getCurrentBook();
    const loggedIn = isGDriveLoggedIn();
    const folderTag = book ? getFolderDisplay(book.folderId) : "未分類";
    const reelsLabel =
      state.pushMode === "gate"
        ? "強制推題"
        : state.pushMode === "off"
          ? "僅留言區"
          : "Reels推題";

    let syncBadgeText = "僅本機";
    if (loggedIn) {
      if (DriveSync.status === "syncing") {
        syncBadgeText = "同步中...";
      } else if (DriveSync.status === "synced") {
        syncBadgeText = "雲端已同步";
      } else {
        syncBadgeText = "雲端已連線";
      }
    } else {
      syncBadgeText = "僅本機";
    }

    const titleEl = document.getElementById("header-book-title");
    const avEl = document.getElementById("header-user-avatar");
    const dot = document.getElementById("header-sync-dot");
    const drBtn = document.getElementById("btn-drawer-sync");
    const rp = document.getElementById("header-reels-pill");

    if (titleEl)
      titleEl.textContent = (book ? book.title : "X-Study 推學");
    if (avEl)
      avEl.textContent = sanitizeAvatar(
        (state.profile && state.profile.avatar) || "🦊",
        "me",
      );
    if (dot) {
      dot.classList.remove("synced", "syncing");
      if (loggedIn)
        dot.classList.add(
          DriveSync.status === "syncing" ? "syncing" : "synced",
        );
    }
    if (drBtn) {
      drBtn.classList.toggle("connected-drive", loggedIn);
      drBtn.textContent = syncBadgeText;
    }
    if (rp) rp.textContent = reelsLabel;
    const progressFill = document.getElementById("header-progress-fill");
    const progressTrack = document.getElementById("header-progress-track");
    if (progressFill && progressTrack) {
      if (book && book.chapters && book.chapters.length > 0 && state.activeTab === "recommend" && state.selectedChapterIdx >= 0) {
        progressTrack.style.display = "";
        const pct = ((state.selectedChapterIdx + 1) / book.chapters.length) * 100;
        progressFill.style.width = pct + "%";
      } else {
        progressTrack.style.display = "none";
      }
    }
    updateDrawerInfo();
  }

  function syncTabActiveUI() {
    document.querySelectorAll("#timeline-tabs .tab-btn").forEach(function (b) {
      b.classList.toggle("active", b.dataset.tab === state.activeTab);
    });
  }

  function renderChapterBar() {
    const bar = document.getElementById("chapter-bar");
    if (!bar) return;
    bar.classList.add("hidden");
  }

  function createTweetHTML(post, isPinned) {
    const qRes = state.quizResults[post.id];
    const fbList = getPostFeedbacks();
    const existingFb = fbList.find(function (f) {
      return f && f.postId === post.id;
    });
    const threads = getPostDeepItems(post);
    if (post.threads && Array.isArray(post.threads)) {
      post.threads = threads;
    }
    return XS_POST_RENDER.createTweetHTML(post, isPinned, {
      bmed: !!state.bookmarks[post.id],
      passed: !!(qRes && qRes.passed),
      hasFb: !!(existingFb && ((existingFb.tags && existingFb.tags.length > 0) || (existingFb.note && existingFb.note.trim().length > 0))),
      threads: threads,
      postImgs: getPostImages(post),
      isExpanded: expandedPostIds.has(post.id),
      feedbackPanelHTML: getFeedbackPanelHTML(post),
    });
  }

  function getQuizReelsDeps() {
    return {
      getState: function () { return state; },
      getPostsForCurrentBook: getPostsForCurrentBook,
      getCurrentBook: getCurrentBook,
      getChapterCache: function () { return chapterCache; },
      findPostMeta: findPostMeta,
      chKey: chKey,
      escapeHtml: escapeHtml,
      renderHighlightText: renderHighlightText,
      renderMaskedKeywords: renderMaskedKeywords,
      openModal: openModal,
      showToast: showToast,
      updateHeader: updateHeader,
      persistIndexOnly: persistIndexOnly,
      renderFeed: renderFeed,
      recordQuizAnswer: recordQuizAnswer,
    };
  }

  function createReelsInlineHTML(post, idx) {
    return globalThis.XStudy.quizReels.createReelsInlineHTML(post, idx, getQuizReelsDeps());
  }

  function bumpChapterRound(bookId, chIdx) {
    if (!bookId || chIdx === undefined || chIdx < 0) return;
    const now = Date.now();
    const k = chKey(bookId, chIdx);
    if (window._lastRoundKey === k && now - (window._lastRoundTs || 0) < 2000)
      return;
    window._lastRoundKey = k;
    window._lastRoundTs = now;
    if (!state.chapterStats) state.chapterStats = {};
    const cs = state.chapterStats[k] || { rounds: 0, answered: 0, correct: 0 };
    cs.rounds = (cs.rounds || 0) + 1;
    state.chapterStats[k] = cs;
    persistIndexOnly();
  }
  function getChapterStatsText(book, ch, mapIdx) {
    const cIdx = getChapterIdx(ch, mapIdx);
    const k = chKey(book.id, cIdx);
    const st = (state.chapterStats && state.chapterStats[k]) || {};
    const rounds = st.rounds || 0;
    let ans = st.answered || 0,
      cor = st.correct || 0;
    if (ans === 0) {
      getPostsForCurrentBook().forEach(function (p) {
        if (p._chIdx === cIdx && state.quizResults && state.quizResults[p.id]) {
          const qr = state.quizResults[p.id];
          ans += qr.answered || 0;
          cor += qr.correct !== undefined ? qr.correct : qr.passed ? 1 : 0;
        }
      });
    }
    const pageIcon = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px; opacity:0.7;"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1-2.5-2.5Z"/><path d="M6 6h10"/></svg>';
    const roundIcon = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px; opacity:0.7;"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 21h5v-5"/></svg>';
    const accIcon = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px; opacity:0.7;"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>';

    let parts = [];
    if (ch && ch.startPage) {
      const _edRange = formatBookPageRange(book, ch.startPage, ch.endPage);
      parts.push(pageIcon + " " + (_edRange || ("P." + ch.startPage + "-" + ch.endPage)));
    }
    if (rounds > 0) {
      parts.push(roundIcon + " " + rounds);
    }
    if (ans > 0) {
      parts.push(accIcon + " " + Math.round((cor / ans) * 100) + "%");
    }
    return parts.length > 0 ? " · " + parts.join(" · ") : "";
  }
  function buildQuickChapterBarHTML(book) {
    if (!book || !book.chapters || book.chapters.length <= 1) return "";
    const autoOn = localStorage.getItem("xstudy_auto_next_ch") === "1";
    const opts = [
      '<option value="-1"' +
        (state.selectedChapterIdx < 0 ? " selected" : "") +
        ">全部章節（共 " +
        book.chapters.length +
        " 章）</option>",
    ];
    book.chapters.forEach(function (ch, i) {
      const cIdx = getChapterIdx(ch, i);
      const k = chKey(book.id, cIdx);
      const r =
        (state.chapterStats &&
          state.chapterStats[k] &&
          state.chapterStats[k].rounds) ||
        0;
      const title = (ch.title || "第 " + (i + 1) + " 章").slice(0, 26);
      opts.push(
        '<option value="' +
          cIdx +
          '"' +
          (Number(state.selectedChapterIdx) === cIdx ? " selected" : "") +
          ">" +
          escapeHtml(
            i + 1 + ". " + title + (r > 0 ? " (已滑" + r + "輪)" : ""),
          ) +
          "</option>",
      );
    });
    const hasNext = state.selectedChapterIdx < 0 ? book.chapters.length > 0 : !!getNextChapterInfo(book, state.selectedChapterIdx);
    const rightArrowIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';
    const cycleIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 6 12 11 17 6"/><polyline points="7 13 12 18 17 13"/></svg>';

    return (
      '<div class="quick-ch-bar">' +
      '<select class="quick-ch-select" data-action="jump-chapter-select">' +
      opts.join("") +
      "</select>" +
      '<button class="x-ico-btn" data-action="next-chapter"' +
      (hasNext ? "" : " disabled") +
      ' data-tip="下一章" aria-label="下一章">' + rightArrowIcon + '</button>' +
      '<button class="x-ico-btn' + (autoOn ? " is-on" : "") + '" data-action="toggle-auto-next-ch" data-tip="自動接續下一章：開／關" aria-label="自動換章">' + cycleIcon + '</button>' +
      '<div class="header-progress-track" id="header-progress-track" style="display:none;">' +
      '<div class="header-progress-fill" id="header-progress-fill"></div>' +
      '</div>' +
      "</div>"
    );
  }
  function buildRoundDividerHTML(roundNum, book) {
    const curIdx = state.selectedChapterIdx;
    const nextInfo = getNextChapterInfo(book, curIdx, false);
    const nextCh = nextInfo ? nextInfo.ch : null;
    const autoOn = localStorage.getItem("xstudy_auto_next_ch") === "1";
    const totalCh = book && Array.isArray(book.chapters) ? book.chapters.length : 0;

    const activeForThisBook = book && (activeGenTask && String(activeGenTask.bookId) === String(book.id)) ? 1 : 0;
    const queueForThisBook = book ? genQueue.filter(function (item) { return String(item.bookId) === String(book.id); }).length : 0;
    const activeOrQueuedCount = activeForThisBook + queueForThisBook;
    const pendingCount = book ? collectPendingChaptersForBook(book).length : 0;

    const showGenBtn = book && totalCh > 0 && (pendingCount > 0 || activeOrQueuedCount > 0);

    const cycleIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 6 12 11 17 6"/><polyline points="7 13 12 18 17 13"/></svg>';
    const rightArrowIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';
    const listIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>';
    const flashIcon = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>';
    const stopSquareIcon = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>';

    let genBtnHTML = "";
    if (showGenBtn) {
      if (activeOrQueuedCount > 0) {
        genBtnHTML = '<button class="btn" style="min-height:30px; padding:4px 10px; font-size:12px; font-weight:700; background:var(--xblue-soft); color:var(--xblue); border:1px solid var(--xblue); border-radius:9999px; display:inline-flex; align-items:center; gap:4px;" data-action="gen-status-hint" data-book-id="' + escapeHtml(book.id) + '" type="button">生成中 · 剩 ' + activeOrQueuedCount + '</button>' +
          '<button class="x-ico-btn" style="width:30px; height:30px;" data-action="stop-gen" type="button" data-tip="停止生成">' + stopSquareIcon + '</button>';
      } else {
        genBtnHTML = '<button class="round-btn-secondary" style="font-size:12px; height:30px;" data-action="lib-gen" data-book-id="' + escapeHtml(book.id) + '" type="button" data-tip="生成其餘待處理章節">' + flashIcon + ' 生成其餘 (' + pendingCount + ')</button>';
      }
    }

    if (autoOn) {
      if (!showGenBtn) return "";
      return (
        '<div class="round-divider x-compact-divider is-auto-only">' +
        '<div class="round-divider-actions">' +
        genBtnHTML +
        '</div></div>'
      );
    }

    const nextActionBtn = nextCh
      ? '<button class="round-btn-primary" style="font-size:12px; height:30px; display:inline-flex; align-items:center; gap:4px;" data-action="next-chapter" type="button" data-tip="前往下一章">下一章 ' + rightArrowIcon + '</button>'
      : '<button class="round-btn-secondary" style="font-size:12px; height:30px; display:inline-flex; align-items:center; gap:4px;" data-action="switch-tab" data-tab="chapters" type="button" data-tip="章節列表">' + listIcon + ' 章節列表</button>';

    return (
      '<div class="round-divider x-compact-divider">' +
      '<div class="round-divider-top">' +
      '<span>第 ' + roundNum + ' 輪結束</span>' +
      '<button class="x-ico-btn' + (autoOn ? " is-on" : "") + '" style="width:28px; height:28px;" data-action="toggle-auto-next-ch" data-tip="自動接續下一章：開／關" aria-label="自動換章">' + cycleIcon + '</button>' +
      '</div>' +
      '<div class="round-divider-actions">' +
      genBtnHTML +
      nextActionBtn +
      '</div></div>'
    );
  }

  function buildChapterEndCardHTML(book) {
    return buildRoundDividerHTML(renderedRounds, book);
  }

  function _getChaptersUiDeps() {
    return {
      getState: function () { return state; },
      getCurrentBook: getCurrentBook,
      getChapterCache: function () { return chapterCache; },
      getGenQueue: function () { return genQueue; },
      getActiveGenTask: function () { return activeGenTask; },
      getAiSplittingBookIds: function () { return aiSplittingBookIds; },
      getResplittingBookIds: function () { return resplittingBookIds; },
      getActiveCoverageAuditTask: function () { return window.__activeCoverageAuditTask || null; },
      getCoverageTaskQueue: function () { return coverageTaskQueue; },
      enqueueCoverageTasks: enqueueCoverageTasks,
      abortActiveCoverageAudit: abortActiveCoverageAudit,
      getSplitRecCache: function () { return window.__splitRecCache || {}; },
      recommendSplitCountWithAI: recommendSplitCountWithAI,
      getDensityPresets: function () { return GEN_DENSITY_PRESETS; },
      formatBookPage: formatBookPage,
      formatBookPageRange: formatBookPageRange,
      resolveBookPageLabel: resolveBookPageLabel,
      setBookPageOffset: setBookPageOffset,
      ensurePdfJs: ensurePdfJs,
      getChapterIdx: getChapterIdx,
      findChapterByIdx: findChapterByIdx,
      chKey: chKey,
      escapeHtml: escapeHtml,
      showToast: showToast,
      getChapterStatsText: getChapterStatsText,
      normalizeGenDensity: normalizeGenDensity,
      ensureChapter: ensureChapter,
      openCustomDialog: openCustomDialog,
      openModal: openModal,
      executeChapterResplit: executeChapterResplit,
      resetAiChTitleCache: function (key) {
        aiChTitleCache = [];
        aiChTitleIdx = 0;
        aiChLastKey = key;
      },
    };
  }

  async function recommendSplitCountWithAI(opts, btn) {
    opts = opts || {};
    const cacheKey = String(opts.cacheKey || "default");
    if (!window.__splitRecCache || typeof window.__splitRecCache !== "object") {
      window.__splitRecCache = {};
    }
    if (!opts.forceRefresh && window.__splitRecCache[cacheKey]) {
      return window.__splitRecCache[cacheKey];
    }
    const maxTargetY = Math.max(1, parseInt(opts.maxTargetY, 10) || 30);
    return runWithBusyButton(
      "split-rec-" + cacheKey,
      {
        btn: btn,
        busyLabel: "分析習慣中...",
        startToast: "正在結合歷史習慣與本書結構估算最適章數...",
        busyToast: "推薦章數分析中，請稍候...",
      },
      async function () {
        if (!getEffectiveApiKey()) {
          showToast("請先至設定填入 Gemini API Key 再使用 AI 推薦章數", { force: true });
          return null;
        }
        const pdfMod = (typeof XS_PDF_SPLIT !== "undefined" && XS_PDF_SPLIT) || (globalThis.XStudy && globalThis.XStudy.pdfSplit) || null;
        const habitSummary = pdfMod && typeof pdfMod.collectSplitHabitSummary === "function"
          ? pdfMod.collectSplitHabitSummary(state.books || [])
          : { sampleCount: 0, medianPagesPerCh: 0, avgPagesPerCh: 0, medianCharsPerCh: 0, avgCharsPerCh: 0, recentSamples: [] };
        const schema = XS_PROMPTS.buildSplitRecommendSchema();
        const prompt = XS_PROMPTS.buildSplitRecommendPrompt({
          habitSummary: habitSummary,
          bookTitle: opts.bookTitle || "未命名教材",
          totalPages: opts.totalPages || 1,
          totalChars: opts.totalChars || 0,
          maxTargetY: maxTargetY,
          digest: String(opts.digest || "").slice(0, 12000),
        });
        try {
          const res = await callGeminiJSON(prompt, schema, null, { noInternalRetry: true });
          const rawRec = parseInt(res && res.recommendedChapters, 10);
          const rawAlt = parseInt(res && res.alternativeChapters, 10);
          const recCount = Math.max(1, Math.min(maxTargetY, isNaN(rawRec) ? 1 : rawRec));
          const altCount = Math.max(1, Math.min(maxTargetY, isNaN(rawAlt) ? recCount : rawAlt));
          const out = {
            recommendedChapters: recCount,
            alternativeChapters: altCount,
            reason: String((res && res.reason) || "").trim() || "已依教材頁數與結構估算。",
            confidence: ["high", "medium", "low"].includes(res && res.confidence) ? res.confidence : (habitSummary.sampleCount < 3 ? "low" : "medium"),
            sampleCount: habitSummary.sampleCount,
            ts: Date.now(),
          };
          window.__splitRecCache[cacheKey] = out;
          showToast("已估算最適切章數：推薦 " + recCount + " 章（備選 " + altCount + " 章）", { force: true });
          return out;
        } catch (err) {
          const info = classifyGenError(err, err && err.status);
          showToast("AI 推薦章數失敗：" + info.label, { force: true });
          return null;
        }
      }
    );
  }

  function renderChaptersTab() {
    return window.XStudy.chaptersUi.renderChaptersTab(_getChaptersUiDeps());
  }

  async function prefetchNextChapterIfNeeded(book, curChIdx, triggerGen) {
    if (!book || !Array.isArray(book.chapters) || book.chapters.length <= 1) return;
    const nextInfo = getNextChapterInfo(book, curChIdx, true);
    if (!nextInfo) return;
    const nextIdx = nextInfo.chIdx;
    const nextKey = chKey(book.id, nextIdx);
    const nextCache = chapterCache[nextKey];
    const hasPosts = nextCache && Array.isArray(nextCache.posts) && nextCache.posts.length > 0;
    if (hasPosts) return;

    try {
      if (typeof PersistentDB !== "undefined" && typeof PersistentDB.getChapter === "function") {
        const dbCh = await PersistentDB.getChapter(nextKey);
        if (dbCh && Array.isArray(dbCh.posts) && dbCh.posts.length > 0) {
          chapterCache[nextKey] = dbCh;
          return;
        }
      }
    } catch (e) {}

    if (triggerGen) {
      if (!getEffectiveApiKey()) return;
      if (Date.now() - lastGenStoppedAt < 15000) return;
      if (_prefetchedChKeys.has(nextKey)) return;
      const isActive = activeGenTask && String(activeGenTask.bookId) === String(book.id) && Number(activeGenTask.chapterIdx) === nextIdx;
      const isInQueue = genQueue.some(function (item) { return String(item.bookId) === String(book.id) && Number(item.chapterIdx) === nextIdx; });
      if (!isActive && !isInQueue) {
        _prefetchedChKeys.add(nextKey);
        enqueueChapters(book.id, [nextIdx], { priority: true, silent: true });
      }
    }
  }
  window.prefetchNextChapterIfNeeded = prefetchNextChapterIfNeeded;

  function syncHeaderChapterUI(chIdx) {
    const book = getCurrentBook();
    const chPos = findChapterPosByIdx(book, chIdx);
    if (!book || !Array.isArray(book.chapters) || chPos < 0) return;
    state.selectedChapterIdx = chIdx;
    document.querySelectorAll(".quick-ch-select").forEach(function (sel) {
      if (sel.value !== String(chIdx)) sel.value = String(chIdx);
    });
    const hasNext = !!getNextChapterInfo(book, chIdx, false);
    document.querySelectorAll('button[data-action="next-chapter"]').forEach(function (btn) {
      if (btn.disabled === hasNext) btn.disabled = !hasNext;
    });
    const track = document.getElementById("header-progress-track");
    const fill = document.getElementById("header-progress-fill");
    if (track) track.style.display = "";
    if (fill) fill.style.width = (((chPos + 1) / book.chapters.length) * 100) + "%";
    if (typeof updateDrawerInfo === "function") updateDrawerInfo();
    setTimeout(function () {
      prefetchNextChapterIfNeeded(book, chIdx, false);
      if (typeof pregenNextChapterDeep === "function") {
        pregenNextChapterDeep(state.currentBookId, chIdx);
      }
    }, 800);
  }

  function syncVisibleChapterOnScroll() {
    if (state.activeTab !== "recommend") return;
    const feed = document.getElementById("feed-container");
    if (!feed) return;
    const anchors = feed.querySelectorAll('.chapter-scroll-anchor[data-chapter-idx], .chapter-transition-divider[data-chapter-idx]');
    if (anchors.length <= 1) return;
    const triggerY = Math.min(window.innerHeight * 0.35, 220);
    let activeIdx = -1;
    anchors.forEach(function (el) {
      const rect = el.getBoundingClientRect();
      if (rect.top <= triggerY) {
        const idx = parseInt(el.dataset.chapterIdx, 10);
        if (!isNaN(idx)) activeIdx = idx;
      }
    });
    if (activeIdx < 0 && anchors.length > 0) {
      const firstIdx = parseInt(anchors[0].dataset.chapterIdx, 10);
      if (!isNaN(firstIdx)) activeIdx = firstIdx;
    }
    let selectMismatch = false;
    document.querySelectorAll(".quick-ch-select").forEach(function (sel) {
      if (activeIdx >= 0 && sel.value !== String(activeIdx)) selectMismatch = true;
    });
    if (activeIdx >= 0 && (activeIdx !== state.selectedChapterIdx || selectMismatch)) {
      syncHeaderChapterUI(activeIdx);
    }
  }

  function buildPrevChapterTriggerHTML(book, curIdx) {
    if (!book || !Array.isArray(book.chapters)) return "";
    const curPos = findChapterPosByIdx(book, curIdx);
    if (curPos <= 0) return "";
    const prevCh = book.chapters[curPos - 1];
    const prevIdx = getChapterIdx(prevCh, curPos - 1);
    const prevTitle = (prevCh && prevCh.title) || ("第 " + (Number(prevIdx) + 1) + " 章");
    const upArrowIcon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>';
    return (
      '<button id="prev-ch-trigger" class="prev-ch-trigger" data-action="load-prev-chapter" type="button">' +
      upArrowIcon +
      '<span>上滑載入上一章 · ' + escapeHtml(prevTitle) + '</span>' +
      '</button>'
    );
  }

  async function prependPrevChapterIfNeeded() {
    if (_prevChapterLoading) return false;
    if (state.activeTab !== "recommend") return false;
    const book = getCurrentBook();
    if (!book || !Array.isArray(book.chapters) || book.chapters.length === 0) return false;
    const oldHeadIdx = feedHeadChapterIdx;
    const curPos = findChapterPosByIdx(book, oldHeadIdx);
    if (curPos <= 0) return false;
    const prevPos = curPos - 1;
    const prevCh = book.chapters[prevPos];
    const prevIdx = getChapterIdx(prevCh, prevPos);
    if (prevIdx < 0) return false;

    const snapBookId = state.currentBookId;
    const snapTab = state.activeTab;
    const snapRenderSeq = feedRenderSeq;
    _prevChapterLoading = true;
    try {
      const prevCache = await ensureChapter(book.id, prevIdx);
      if (state.currentBookId !== snapBookId || state.activeTab !== snapTab || feedRenderSeq !== snapRenderSeq) {
        return false;
      }
      if (!prevCache || !Array.isArray(prevCache.posts) || prevCache.posts.length === 0) {
        const nowTs = Date.now();
        if (nowTs - _prevChapterEmptyToastTs > 3000) {
          _prevChapterEmptyToastTs = nowTs;
          showToast("上一章尚未生成內容，可前往章節頁生成");
        }
        return false;
      }
      const feed = document.getElementById("feed-container");
      if (!feed) return false;

      const curCh = book.chapters[curPos];
      const curTitle = (curCh && curCh.title) || ("第 " + (Number(oldHeadIdx) + 1) + " 章");
      const chunks = [];
      chunks.push('<div class="chapter-scroll-anchor" data-chapter-idx="' + prevIdx + '" style="height:0;overflow:hidden;pointer-events:none;"></div>');
      prevCache.posts.forEach(function (p, i) {
        const ep = Object.assign({}, p, { _bookId: book.id, _chIdx: prevIdx });
        chunks.push(createTweetHTML(ep, false));
        if (state.pushMode === "inline" && (i + 1) % state.pushFreq === 0) {
          chunks.push(createReelsInlineHTML(ep, i));
        }
      });
      chunks.push('<div class="chapter-transition-divider" data-chapter-idx="' + oldHeadIdx + '">' + escapeHtml(curTitle) + '</div>');

      const prevScrollY = window.scrollY || document.documentElement.scrollTop || 0;
      const prevScrollH = feed.scrollHeight;
      const triggerEl = document.getElementById("prev-ch-trigger");
      const anchorEl = feed.querySelector('.chapter-scroll-anchor[data-chapter-idx="' + oldHeadIdx + '"]');
      if (anchorEl) {
        anchorEl.insertAdjacentHTML("beforebegin", chunks.join(""));
      } else if (triggerEl) {
        triggerEl.insertAdjacentHTML("afterend", chunks.join(""));
      } else {
        feed.insertAdjacentHTML("afterbegin", chunks.join(""));
      }

      const newTriggerHtml = buildPrevChapterTriggerHTML(book, prevIdx);
      if (triggerEl) {
        if (newTriggerHtml) {
          triggerEl.outerHTML = newTriggerHtml;
        } else {
          triggerEl.remove();
        }
      }

      const addedHeight = feed.scrollHeight - prevScrollH;
      suppressAnchorCapture(400);
      window.scrollTo(0, Math.max(0, prevScrollY + addedHeight - 64));

      feedHeadChapterIdx = prevIdx;
      syncVisibleChapterOnScroll();
      return true;
    } finally {
      _prevChapterLoading = false;
    }
  }

  if (!window._v120ChScrollBound) {
    window._v120ChScrollBound = true;
    let ticking = false;
    window.addEventListener("scroll", function () {
      if (!ticking) {
        window.requestAnimationFrame(function () {
          syncVisibleChapterOnScroll();
          ticking = false;
        });
        ticking = true;
      }
    }, { passive: true });
  }

  function renderFeed(reset) {
    const book = getCurrentBook();
    if (book && state.activeTab === "recommend") {
      prefetchNextChapterIfNeeded(book, state.selectedChapterIdx >= 0 ? state.selectedChapterIdx : 0, false);
    }
    const feed = document.getElementById("feed-container");
    if (!feed) return;
    if (reset && state.activeTab === "recommend") {
      feedRenderSeq++;
      feedHeadChapterIdx = state.selectedChapterIdx >= 0 ? state.selectedChapterIdx : 0;
      feedTailChapterIdx = state.selectedChapterIdx >= 0 ? state.selectedChapterIdx : 0;
    }
    if (state.activeTab === "chapters") {
      renderChaptersTab();
      return;
    }
    let posts = getPostsForCurrentBook();
    if (state.activeTab === "mastered")
      posts = posts.filter(function (p) {
        return (
          state.retweets[p.id] ||
          (state.quizResults[p.id] && state.quizResults[p.id].passed)
        );
      });
    if (state.activeTab === "bookmarks")
      posts = posts.filter(function (p) {
        return state.bookmarks[p.id];
      });

    const sentinel = document.getElementById("scroll-sentinel");
    if (!posts.length) {
      if (sentinel) {
        sentinel.style.display = "none";
        sentinel.classList.add("hidden");
      }
      if (book && state.activeTab === "recommend" && aiSplittingBookIds.has(String(book.id))) {
        feed.innerHTML =
          '<div style="padding:48px 20px; text-align:center; color:var(--text-muted); font-size:14px; font-weight:700;">' +
          '<div style="color:var(--xblue); margin-bottom:8px;">正在背景進行 AI 語意切章與命名…</div>' +
          '<div style="font-size:12.5px; font-weight:500;">完成後將自動開始生成前 2 章，期間可自由切換其他教材或分頁</div>' +
          '</div>';
        return;
      }
      feed.innerHTML =
        '<div style="padding:48px 20px; text-align:center; color:var(--text-muted); font-size:14px; font-weight:700;">目前這個分頁還沒有貼文<br><span style="font-size:12px; font-weight:500;">可切到「按章節」生成推文，或點底部＋上傳 PDF</span></div>';
      return;
    }

    if (sentinel) {
      if (state.activeTab === "recommend" && posts.length > 0) {
        sentinel.style.display = "";
        sentinel.classList.remove("hidden");
        const autoOn = localStorage.getItem("xstudy_auto_next_ch") === "1";
        if (autoOn) {
          sentinel.textContent = "往下滑動自動接續下一遍複習";
          sentinel.title = "點擊手動接續下一章";
        } else {
          sentinel.textContent = "自動換章未開啟，可點擊此處手動載入下一章";
          sentinel.title = "點擊手動載入下一章";
        }
      } else {
        sentinel.style.display = "none";
        sentinel.classList.add("hidden");
      }
    }

    if (pinnedPostId && state.activeTab === "recommend") {
      const idx = posts.findIndex(function (p) {
        return p.id === pinnedPostId;
      });
      if (idx > 0) posts.unshift(posts.splice(idx, 1)[0]);
    }

    const chunks = [];
    if (reset && state.activeTab === "recommend") {
      const _qb = buildQuickChapterBarHTML(getCurrentBook());
      if (_qb) chunks.push(_qb);
      const _prevTrig = buildPrevChapterTriggerHTML(getCurrentBook(), state.selectedChapterIdx);
      if (_prevTrig) chunks.push(_prevTrig);
      chunks.push('<div class="chapter-scroll-anchor" data-chapter-idx="' + state.selectedChapterIdx + '" style="height:0;overflow:hidden;pointer-events:none;"></div>');
    }
    posts.forEach(function (p, i) {
      chunks.push(
        createTweetHTML(p, reset && i === 0 && p.id === pinnedPostId),
      );
      if (state.pushMode === "inline" && (i + 1) % state.pushFreq === 0) {
        chunks.push(createReelsInlineHTML(p, i));
      }
    });

    if (state.activeTab === "recommend" && state.selectedChapterIdx >= 0) {
      const _ec = buildChapterEndCardHTML(getCurrentBook());
      if (_ec) chunks.push(_ec);
    }
    if (reset) feed.innerHTML = chunks.join("");
    else feed.insertAdjacentHTML("beforeend", chunks.join(""));
    updateHeader();

    if (reset && state.activeTab === "recommend" && state.selectedChapterIdx >= 0) {
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          if (typeof window._preserveScrollOnce === "number") {
            const py = window._preserveScrollOnce;
            window._preserveScrollOnce = null;
            suppressAnchorCapture(700);
            window.scrollTo({ top: py, behavior: "instant" });
            return;
          }
          if (!pendingReturnTarget && !window._userClickedGoToTop) {
            const restored = restoreChapterReadingAnchor(state.currentBookId, state.selectedChapterIdx);
            if (!restored) {
              suppressAnchorCapture(700);
              window.scrollTo({ top: 0, behavior: "instant" });
            }
          }
          window._userClickedGoToTop = false;
        });
      });
    }
    if (typeof initBehaviorObserver === "function") initBehaviorObserver();
  }

  function recordQuizAnswer(postId, correct, qi, oi) {
    const pSig = ensurePostSignal(postId);
    if (pSig) {
      if (!correct) {
        pSig.wrongCount = (pSig.wrongCount || 0) + 1;
      }
      markBehaviorSignalModified();
    }
    if (correct) {
      const todayKey = getTodayKey();
      if (!behaviorSignalsData.dailyLog[todayKey]) {
        behaviorSignalsData.dailyLog[todayKey] = { read: 0, correct: 0 };
      }
      behaviorSignalsData.dailyLog[todayKey].correct = (behaviorSignalsData.dailyLog[todayKey].correct || 0) + 1;
      markBehaviorSignalModified();
    }
    state.totalAnswered++;
    if (correct) {
      state.totalCorrect++;
      state.combo++;
      if (state.combo > state.maxCombo) state.maxCombo = state.combo;
    } else {
      state.combo = 0;
    }
    const prev = state.quizResults[postId] || { answered: 0, passed: false };
    const prevAnswers = (prev.answers && typeof prev.answers === "object") ? Object.assign({}, prev.answers) : {};
    if (qi !== undefined && qi !== null && oi !== undefined && oi !== null && !isNaN(Number(oi))) {
      prevAnswers[String(qi)] = Number(oi);
    }
    state.quizResults[postId] = {
      answered: prev.answered + 1,
      passed: prev.passed || correct,
      answers: prevAnswers,
    };
    if (state.quizResults[postId])
      state.quizResults[postId].correct =
        (prev.correct !== undefined ? prev.correct : prev.passed ? 1 : 0) +
        (correct ? 1 : 0);
    if (!state.chapterStats) state.chapterStats = {};
    let _qPost = getPostsForCurrentBook().find(function (x) {
      return x.id === postId;
    });
    let _ck = null;
    if (_qPost && _qPost._bookId !== undefined && _qPost._chIdx !== undefined) {
      _ck = chKey(_qPost._bookId, _qPost._chIdx);
    } else {
      _qPost = findPostMeta(postId);
      if (_qPost && _qPost._bookId !== undefined && _qPost._chIdx !== undefined) {
        _ck = chKey(_qPost._bookId, _qPost._chIdx);
      } else {
        for (let k in chapterCache) {
          const data = chapterCache[k];
          if (data && Array.isArray(data.posts)) {
            const found = data.posts.find(function (x) {
              return x && x.id === postId;
            });
            if (found) {
              _ck = k;
              _qPost = found;
              break;
            }
          }
        }
      }
    }
    if (_ck) {
      const _cs = state.chapterStats[_ck] || {
        rounds: 0,
        answered: 0,
        correct: 0,
      };
      _cs.answered = (_cs.answered || 0) + 1;
      if (correct) _cs.correct = (_cs.correct || 0) + 1;
      state.chapterStats[_ck] = _cs;
    }
    updateHeader();
    persistIndexOnly();
  }

  // =========================================================================
  // 10. 教材庫、自訂資料夾 CRUD、刪除教材、移動資料夾、單本匯出
  // =========================================================================
  function _getLibraryUiDeps() {
    return {
      getState: function () { return state; },
      getChapterCache: function () { return chapterCache; },
      chKey: chKey,
      getGenQueue: function () { return genQueue; },
      getActiveGenTask: function () { return activeGenTask; },
      getFolderById: getFolderById,
      getFolderDisplay: getFolderDisplay,
      escapeHtml: escapeHtml,
      showToast: showToast,
      persistIndexOnly: persistIndexOnly,
      renderLibraryView: renderLibraryView,
      moveBookToFolder: moveBookToFolder,
      openCustomDialog: openCustomDialog,
      enqueueIndexSync: function () {
        if (typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected) {
          DriveSync.enqueueIndex();
        }
      },
      resetAiFolderEmojiCache: function () {
        aiFolderEmojiCache = [];
        aiFolderEmojiIdx = 0;
        aiFolderLastPromptName = "";
      },
      resetAiBookTitleCache: function (bookId) {
        aiBookTitleCache = [];
        aiBookTitleIdx = 0;
        aiBookLastId = bookId;
      },
    };
  }

  function moveBookToFolder(bookId, fid) {
    return window.XStudy.libraryUi.moveBookToFolder(bookId, fid, _getLibraryUiDeps());
  }

  function bindLibraryDragToFolder() {
    return window.XStudy.libraryUi.bindLibraryDragToFolder(_getLibraryUiDeps());
  }

  function renderLibraryView() {
    return window.XStudy.libraryUi.renderLibraryView(_getLibraryUiDeps());
  }

  let aiFolderEmojiCache = [];
  let aiFolderEmojiIdx = 0;
  let aiFolderLastPromptName = "";

  let aiBookTitleCache = [];
  let aiBookTitleIdx = 0;
  let aiBookLastId = "";

  let aiChTitleCache = [];
  let aiChTitleIdx = 0;
  let aiChLastKey = "";

  function openRenameChapterDialog(bookId, chIdx) {
    return window.XStudy.chaptersUi.openRenameChapterDialog(bookId, chIdx, _getChaptersUiDeps());
  }

  function openNewFolderDialog() {
    return window.XStudy.libraryUi.openNewFolderDialog(_getLibraryUiDeps());
  }

  function openRenameBookDialog(bookId) {
    return window.XStudy.libraryUi.openRenameBookDialog(bookId, _getLibraryUiDeps());
  }

  function openRenameFolderDialog() {
    return window.XStudy.libraryUi.openRenameFolderDialog(_getLibraryUiDeps());
  }

  function openDeleteFolderDialog() {
    return window.XStudy.libraryUi.openDeleteFolderDialog(_getLibraryUiDeps());
  }

  function openMoveBookDialog(bookId) {
    return window.XStudy.libraryUi.openMoveBookDialog(bookId, _getLibraryUiDeps());
  }

  function openDeleteBookDialog(bookId) {
    const book = state.books.find(function (b) {
      return b.id === bookId;
    });
    if (!book) return;
    openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800; color:var(--rose);">永久刪除教材？</div>',
        '<div style="font-size:13px; color:var(--text-2);">確定要刪除「<b>' +
          escapeHtml(book.title) +
          "</b>」嗎？這會清除本機所有章節貼文與圖表快取" +
          (DriveSync.cfg.connected
            ? "，並於 1.5 秒後同步刪除 Google 雲端硬碟上的檔案"
            : "") +
          "。</div>",
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-danger" data-action="confirm-delete-book" data-book-id="' +
          escapeHtml(book.id) +
          '" type="button">確認刪除教材</button>',
        "</div>",
      ].join(""),
    );
  }

  async function deleteBookCompletely(bookId) {
    const book = state.books.find(function (b) {
      return String(b.id) === String(bookId);
    });
    if (!book) return;
    if (typeof stopBookGeneration === "function") {
      stopBookGeneration(book.id, { silent: true });
    }
    if (window.__activeResplitTask && String(window.__activeResplitTask.bookId) === String(book.id)) {
      if (typeof abortActiveResplit === "function") abortActiveResplit();
    }
    if (window.__pendingResplitFallback && String(window.__pendingResplitFallback.bookId) === String(book.id)) {
      window.__pendingResplitFallback = null;
    }
    if (Array.isArray(genFailedTasks)) {
      genFailedTasks = genFailedTasks.filter(function (t) { return String(t.bookId) !== String(book.id); });
    }
    if (Array.isArray(coverageTaskQueue) && coverageTaskQueue.length > 0) {
      coverageTaskQueue = coverageTaskQueue.filter(function (t) { return String(t.bookId) !== String(book.id); });
    }
    if (globalThis.XStudy && globalThis.XStudy.pdfVault && typeof globalThis.XStudy.pdfVault.delete === "function") {
      const pvDel = globalThis.XStudy.pdfVault;
      const delBid = book.id;
      if (typeof pvDel.isDownloading === "function" && pvDel.isDownloading(delBid) && typeof pvDel.abortDownload === "function") {
        pvDel.abortDownload();
      }
      const metaPromise = typeof pvDel.getMeta === "function"
        ? pvDel.getMeta(delBid).catch(function () { return null; })
        : Promise.resolve(null);
      metaPromise.then(function (meta) {
        const fid = meta && meta.cloudFileId ? String(meta.cloudFileId) : "";
        pvDel.delete(delBid).catch(function (err) {
          console.error("[PdfVault] 刪書清除原 PDF 失敗:", err);
        });
        if (typeof pvDel.trashCloudPdf === "function") {
          pvDel.trashCloudPdf(delBid, getPdfVaultCloudDeps(), { cloudFileId: fid }).catch(function (err) {
            console.error("[PdfVault] 刪書移雲端 PDF 進垃圾桶失敗:", err);
          });
        }
      });
    }
    const chKeyPrefix = String(book.id) + "__";
    const chaptersArr = Array.isArray(book.chapters) ? book.chapters : [];
    for (let i = 0; i < chaptersArr.length; i++) {
      const ch = chaptersArr[i];
      const chIdx = (ch && ch.index !== undefined && ch.index !== null)
        ? Number(ch.index)
        : ((ch && ch.idx !== undefined && ch.idx !== null) ? Number(ch.idx) : i);
      const k = chKey(book.id, chIdx);
      delete chapterCache[k];
      if (state.chapterStats) delete state.chapterStats[k];
      await PersistentDB.deleteChapter(k);
    }
    Object.keys(chapterCache).forEach(function (ck) {
      if (ck.indexOf(chKeyPrefix) === 0) delete chapterCache[ck];
    });
    if (state.chapterStats) {
      Object.keys(state.chapterStats).forEach(function (sk) {
        if (sk.indexOf(chKeyPrefix) === 0) delete state.chapterStats[sk];
      });
    }
    const rs = loadReadingState();
    if (rs && rs.chapters) {
      let rsChanged = false;
      const rsPrefix = String(book.id) + "::";
      Object.keys(rs.chapters).forEach(function (rk) {
        if (rk.indexOf(rsPrefix) === 0) {
          delete rs.chapters[rk];
          rsChanged = true;
        }
      });
      if (String(rs.activeBookId) === String(book.id)) {
        rs.activeBookId = "";
        rs.activeChapterIdx = -1;
        rsChanged = true;
      }
      if (rsChanged) {
        rs.updatedAt = Date.now();
        saveReadingState(rs);
      }
    }
    state.books = state.books.filter(function (b) {
      return String(b.id) !== String(bookId);
    });
    if (String(state.currentBookId) === String(bookId)) {
      state.currentBookId = state.books.length > 0 ? state.books[0].id : "";
      selectDefaultChapterForCurrentBook();
      const nextBook = getCurrentBook();
      if (nextBook) await loadBookChapters(nextBook);
    }
    DriveSync.enqueueDeleteBook(bookId);
    persistIndexOnly();

    renderLibraryView();
    renderChapterBar();
    renderFeed(true);
    showToast("已刪除教材「" + book.title + "」");
  }

  // =========================================================================
  // 11. 上傳解析、章節合併/改名預覽、1400px 高畫質渲染 (規格 1A)
  // =========================================================================
  function populateUploadFolderSelect() {
    const sel = document.getElementById("upload-folder-select");
    if (!sel) return;
    const defaultFid =
      state.libFolderFilter !== "__recent__" &&
      state.libFolderFilter !== "all" &&
      state.libFolderFilter !== "uncategorized"
        ? state.libFolderFilter
        : "";
    let html = '<option value="">未分類</option>';
    (state.folders || []).forEach(function (f) {
      html +=
        '<option value="' +
        escapeHtml(f.id) +
        '" ' +
        (f.id === defaultFid ? "selected" : "") +
        ">" +
        escapeHtml(f.icon + " " + f.name) +
        "</option>";
    });
    sel.innerHTML = html;
  }

  // 規格 1B（極致高清）：2400px 寬度 / JPEG 0.90 高畫質截圖（含行動端畫布安全上限）
  async function renderPdfPageToHighResJpeg(page) {
    const vp1 = page.getViewport({ scale: 1 });
    const targetWidth = 2400;
    const safeW = Math.max(vp1.width || 1, 1);
    const safeH = Math.max(vp1.height || 1, 1);
    let scale = Math.min(4.5, Math.max(1.5, targetWidth / safeW));
    const maxDim = 3600;
    const maxArea = 10000000;
    if (safeW * scale > maxDim) scale = maxDim / safeW;
    if (safeH * scale > maxDim) scale = maxDim / safeH;
    if ((safeW * scale) * (safeH * scale) > maxArea) {
      scale = Math.sqrt(maxArea / (safeW * safeH));
    }
    const vp = page.getViewport({ scale: scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return canvas.toDataURL("image/jpeg", 0.9);
  }

  async function extractOutlineItems(pdf) {
    try {
      const outline = await pdf.getOutline();
      if (!outline || !outline.length) return [];
      const items = [];
      const walk = async function (nodes) {
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          let pageNum = null;
          try {
            let dest = node.dest;
            if (typeof dest === "string") dest = await pdf.getDestination(dest);
            if (Array.isArray(dest) && dest[0]) {
              const idx = await pdf.getPageIndex(dest[0]);
              pageNum = idx + 1;
            }
          } catch (e) {}
          if (pageNum && node.title)
            items.push({ title: node.title, pageNum: pageNum });
          if (node.items && node.items.length) await walk(node.items);
        }
      };
      await walk(outline);
      return items;
    } catch (e) {
      return [];
    }
  }

  const fileProgressMap = {};

  function renderParseStatus() {
    const stEl = document.getElementById("upload-parse-status");
    if (!stEl) return;
    const keys = Object.keys(fileProgressMap);
    if (!keys.length) {
      stEl.classList.add("hidden");
      stEl.innerHTML = "";
      return;
    }
    stEl.classList.remove("hidden");
    stEl.innerHTML = keys.map(function (k) {
      return '<div style="margin:2px 0;">' + escapeHtml(fileProgressMap[k]) + '</div>';
    }).join("");
  }

  async function parseFilesIntoStaged(files) {
    const imgMode =
      (document.getElementById("upload-image-mode") &&
        document.getElementById("upload-image-mode").value) ||
      "smart";
    const defaultFolderId =
      (document.getElementById("upload-folder-select") &&
        document.getElementById("upload-folder-select").value) ||
      "";

    const fileList = Array.from(files || []);
    const fileKeys = fileList.map(function (file, fi) {
      const fk = file.name + "_" + file.size + "_" + fi;
      fileProgressMap[fk] = file.name + "：排隊準備解析中...";
      return fk;
    });
    renderParseStatus();

    const CONCURRENCY = 2;
    let nextFileIdx = 0;
    async function parseOneFile(fi) {
      const file = fileList[fi];
      const fileKey = fileKeys[fi];
      fileProgressMap[fileKey] = file.name + "：正在解析檔案並自動識別實質章節...";
      renderParseStatus();

      const ext = file.name.split(".").pop().toLowerCase();
      try {
        if (ext === "txt" || ext === "md") {
          const raw = await file.text();
          const rawLines = raw.split(/\r?\n/);
          const pseudoPages = [];
          let buf = [];
          let pNum = 1;
          rawLines.forEach(function (ln) {
            if (detectHeadingOnLines([ln]) && buf.length > 8) {
              pseudoPages.push({
                pageNum: pNum++,
                text: buf.join("\n"),
                lines: buf.slice(),
                hasVisual: false,
                isScanned: false,
              });
              buf = [ln];
            } else {
              buf.push(ln);
              if (buf.length >= 45) {
                pseudoPages.push({
                  pageNum: pNum++,
                  text: buf.join("\n"),
                  lines: buf.slice(),
                  hasVisual: false,
                  isScanned: false,
                });
                buf = [];
              }
            }
          });
          if (buf.length)
            pseudoPages.push({
              pageNum: pNum++,
              text: buf.join("\n"),
              lines: buf.slice(),
              hasVisual: false,
              isScanned: false,
            });
          if (!pseudoPages.length)
            pseudoPages.push({
              pageNum: 1,
              text: raw,
              lines: rawLines,
              hasVisual: false,
              isScanned: false,
            });
          const gran = 2;
          const chs = detectChaptersFromPages(pseudoPages, [], gran);
          fileProgressMap[fileKey] = "" + file.name + "：純文字解析完成（共 " + chs.length + " 章）";
          renderParseStatus();
          const txtItem = {
            id: "stg_" + Date.now() + "_" + fi,
            fileName: file.name.replace(/\.[^.]+$/, ""),
            folderId: defaultFolderId,
            imageMode: "none",
            contentHash: computeContentHash(raw),
            pageImages: {},
            pages: pseudoPages,
            outlineItems: [],
            granularity: 2,
            chapters: chs,
          };
          stagedUploads.push(txtItem);
          enqueueStagedAutoAnalyze(txtItem);
        } else if (ext === "pdf") {
          const pdfjsLib = await ensurePdfJs();
          const OPS = pdfjsLib.OPS || {};
          const buf = await file.arrayBuffer();
          const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
          const total = pdf.numPages;
          let effectiveImgMode = imgMode;
          if (total > 150 && effectiveImgMode !== "none") {
            const useTextOnly = confirm("「" + file.name + "」共 " + total + " 頁，頁數較多。若擷取全書高畫質圖表可能導致瀏覽器記憶體不足或雲端同步失敗。\n\n按「確定」自動改用「純文字極速模式」安全匯入；\n按「取消」仍強制擷取圖表（厚書建議拆為單章 PDF 再上傳）。");
            if (useTextOnly) effectiveImgMode = "none";
          }
          const outlineItems = await extractOutlineItems(pdf);
          const pdfPageLabels = typeof pdf.getPageLabels === "function" ? await pdf.getPageLabels().catch(function () { return null; }) : null;
          let pages = [];
          const pageImages = {};
          let captured = 0;

          for (let p = 1; p <= total; p++) {
            fileProgressMap[fileKey] = file.name + "：掃描第 " + p + "/" + total + " 頁（已擷取 " + captured + " 張高畫質圖表）";
            renderParseStatus();
            const page = await pdf.getPage(p);
            const content = await page.getTextContent();
            const lines = [];
            let curLine = "";
            let lastY = null;
            content.items.forEach(function (it) {
              const y = it.transform ? Math.round(it.transform[5]) : null;
              if (lastY !== null && y !== null && Math.abs(y - lastY) > 6) {
                if (curLine.trim()) lines.push(curLine.trim());
                curLine = it.str;
              } else {
                curLine +=
                  (curLine && !curLine.endsWith(" ") ? " " : "") + it.str;
              }
              lastY = y;
            });
            if (curLine.trim()) lines.push(curLine.trim());
            const pageText = lines.join("\n").trim();
            const isScanned = pageText.replace(/\s+/g, "").length < 60;
            let hasVisual = false;

            if (effectiveImgMode !== "none" && !isScanned) {
              try {
                const opList = await page.getOperatorList();
                let vecOps = 0;
                for (let k = 0; k < opList.fnArray.length; k++) {
                  const fn = opList.fnArray[k];
                  if (
                    fn === OPS.paintImageXObject ||
                    fn === OPS.paintInlineImageXObject ||
                    fn === OPS.paintImageMaskXObject ||
                    fn === OPS.paintJpegXObject
                  ) {
                    hasVisual = true;
                    break;
                  }
                  if (
                    fn === OPS.constructPath ||
                    fn === OPS.stroke ||
                    fn === OPS.fill ||
                    fn === OPS.eoFill
                  )
                    vecOps++;
                }
                if (vecOps > 40) hasVisual = true;
              } catch (e) {
                console.error("[PDF] 向量偵測失敗:", e);
              }
            }

            if (
              effectiveImgMode === "all" ||
              (effectiveImgMode === "smart" && (hasVisual || isScanned))
            ) {
              try {
                pageImages[p] = await renderPdfPageToHighResJpeg(page);
                captured++;
              } catch (e) {
                console.error("[PDF] 高畫質頁圖渲染失敗 (P." + p + "):", e);
              }
            }

            pages.push({
              pageNum: p,
              text: pageText,
              lines: lines,
              hasVisual: hasVisual,
              isScanned: isScanned,
            });
          }

          const biCheck = detectAlternatingBilingualPages(pages);
          if (biCheck.detected) {
            const keepCleanOnly = confirm("偵測到「" + file.name + "」為中英交替雙頁排版（共 " + total + " 頁）。\n\n建議僅保留乾淨的英文原頁（約 " + biCheck.keepCount + " 頁），可避免機翻錯譯污染化學式與重複切章，AI 仍會輸出流暢繁中雙語推文。\n\n按「確定」僅保留乾淨原頁；按「取消」保留全部頁面。");
            if (keepCleanOnly) {
              const keptSet = new Set();
              pages = pages.filter(function (pg, idx) {
                const keep = biCheck.keepOdd ? (idx % 2 === 0) : (idx % 2 === 1);
                if (keep) keptSet.add(pg.pageNum);
                return keep;
              });
              Object.keys(pageImages).forEach(function (kPg) {
                if (!keptSet.has(parseInt(kPg, 10))) delete pageImages[kPg];
              });
              captured = Object.keys(pageImages).length;
            }
          }
          const fullText = pages.map(function (pg) { return pg.text; }).join("\n");
          const gran = 2;
          const chs = detectChaptersFromPages(pages, outlineItems, gran);
          const detectedLabels = (globalThis.XStudy && globalThis.XStudy.pdfSplit && typeof globalThis.XStudy.pdfSplit.detectEditorialPageLabels === "function")
            ? globalThis.XStudy.pdfSplit.detectEditorialPageLabels(pages, pdfPageLabels)
            : null;
          const figureIndex = (globalThis.XStudy && globalThis.XStudy.pdfSplit && typeof globalThis.XStudy.pdfSplit.buildBookFigureIndex === "function")
            ? globalThis.XStudy.pdfSplit.buildBookFigureIndex(pages, pageImages)
            : undefined;
          fileProgressMap[fileKey] = file.name + "：PDF 解析完成（共 " + chs.length + " 章，已擷取 " + captured + " 張圖表）";
          renderParseStatus();
          const pdfItem = {
            id: "stg_" + Date.now() + "_" + fi,
            fileName: file.name.replace(/\.[^.]+$/, ""),
            folderId: defaultFolderId,
            imageMode: effectiveImgMode,
            contentHash: computeContentHash(fullText),
            pageImages: pageImages,
            pages: pages,
            outlineItems: outlineItems,
            pageLabels: detectedLabels && detectedLabels.source === "pdf-labels" ? detectedLabels.labels : undefined,
            detectedPageOffset: detectedLabels && detectedLabels.source === "printed-offset" ? detectedLabels.offset : undefined,
            figureIndex: figureIndex,
            granularity: 2,
            chapters: chs,
            _pdfBlob: file,
          };
          stagedUploads.push(pdfItem);
          enqueueStagedAutoAnalyze(pdfItem);
        } else {
          fileProgressMap[fileKey] = file.name + "：不支援的檔案格式：" + ext;
          renderParseStatus();
          showToast("不支援的檔案格式：" + ext);
        }
      } catch (err) {
        fileProgressMap[fileKey] = file.name + "：解析失敗：" + err.message;
        renderParseStatus();
        showToast("" + file.name + " 解析失敗：" + err.message);
      } finally {
        renderStagedUploads();
      }
    }

    const workers = [];
    const workerCount = Math.min(CONCURRENCY, fileList.length);
    for (let w = 0; w < workerCount; w++) {
      workers.push(
        (async function () {
          while (nextFileIdx < fileList.length) {
            const idx = nextFileIdx++;
            await parseOneFile(idx);
          }
        })(),
      );
    }
    await Promise.all(workers);
    renderStagedUploads();
  }

  function getUploadStagedDeps() {
    return {
      getStagedUploads: function () { return stagedUploads; },
      getState: function () { return state; },
      escapeHtml: escapeHtml,
      getActiveDensityCfg: function () {
        return GEN_DENSITY_PRESETS[normalizeGenDensity(state.genDensity)];
      },
      showToast: showToast,
      openRenameStagedDialog: openRenameStagedDialog,
      hasApiKey: function () { return !!getEffectiveApiKey(); },
    };
  }

  const _stagedAutoQueue = [];
  let _stagedAutoRunning = false;

  function abortStagedAiAnalyze(item) {
    if (!item) return;
    if (item._aiAbortCtrl && typeof item._aiAbortCtrl.abort === "function") {
      try { item._aiAbortCtrl.abort(); } catch (e) {}
    }
    item._aiAbortCtrl = null;
    item._aiAnalyzing = false;
  }

  async function analyzeStagedBookWithAI(item, opts) {
    if (!item) return null;
    opts = opts || {};
    if (!getEffectiveApiKey()) return null;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
    if (!opts.forceRefresh && item._aiSuggestedTitle && item._splitRec) {
      return {
        suggestedTitle: item._aiSuggestedTitle,
        suggestedChapters: item._splitRec.recommendedChapters,
        reason: item._splitRec.reason || "",
      };
    }
    const pages = Array.isArray(item.pages) ? item.pages : [];
    const totalPages = pages.length || (Array.isArray(item.chapters) ? item.chapters.length : 1);
    const totalChars = pages.length
      ? pages.reduce(function (s, p) { return s + String((p && p.text) || "").length; }, 0)
      : (item.chapters || []).reduce(function (s, c) { return s + String((c && c.rawText) || "").length; }, 0);
    const digest = pages.length
      ? pages.slice(0, 40).map(function (p) { return "[P." + (p.pageNum || 1) + "] " + String(p.text || "").replace(/\s+/g, " ").trim().slice(0, 180); }).join("\n")
      : (item.chapters || []).map(function (c) { return "[" + (c.title || "") + "] " + String(c.rawText || "").replace(/\s+/g, " ").trim().slice(0, 220); }).join("\n");
    const pdfMod = (typeof XS_PDF_SPLIT !== "undefined" && XS_PDF_SPLIT) || (globalThis.XStudy && globalThis.XStudy.pdfSplit) || null;
    const habit = pdfMod && typeof pdfMod.collectSplitHabitSummary === "function"
      ? pdfMod.collectSplitHabitSummary(state.books || [])
      : null;
    const habitText = habit && habit.sampleCount > 0
      ? ("樣本數 " + habit.sampleCount + "，平均每章約 " + habit.avgPagesPerCh + " 頁 / " + habit.avgCharsPerCh + " 字")
      : "";
    const schema = XS_PROMPTS.buildStagedAnalyzeSchema();
    const prompt = XS_PROMPTS.buildStagedAnalyzePrompt({
      fileName: item.title || item.fileName || "未命名教材",
      totalPages: totalPages,
      totalChars: totalChars,
      maxTargetY: Math.max(1, totalPages),
      habitText: habitText,
      digest: digest,
    });
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    item._aiAbortCtrl = ctrl;
    item._aiAnalyzing = true;
    renderStagedUploads();
    return runWithBusyButton(
      "staged-analyze-" + String(item.id || item.fileName || "default"),
      { btn: opts.btn || null, busyLabel: opts.btn ? "AI 命名中..." : "" },
      async function () {
        try {
          const res = await callGeminiJSON(prompt, schema, null, {
            noInternalRetry: true,
            signal: ctrl ? ctrl.signal : undefined,
          });
          if (stagedUploads.indexOf(item) < 0) return null;
          if (globalThis.XStudy && globalThis.XStudy.uploadStaged && typeof globalThis.XStudy.uploadStaged.applyStagedAiAnalysisResult === "function") {
            globalThis.XStudy.uploadStaged.applyStagedAiAnalysisResult(item, res, {
              splitFn: splitPagesIntoExactChapters,
            });
          }
          return res;
        } catch (err) {
          if (err && err.name === "AbortError") return null;
          console.error("[UploadAI] 自動分析失敗:", err);
          return null;
        } finally {
          if (item._aiAbortCtrl === ctrl) item._aiAbortCtrl = null;
          item._aiAnalyzing = false;
          renderStagedUploads();
        }
      }
    );
  }

  function enqueueStagedAutoAnalyze(item) {
    if (!item || !getEffectiveApiKey()) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    _stagedAutoQueue.push(item);
    if (_stagedAutoRunning) return;
    _stagedAutoRunning = true;
    (async function () {
      try {
        while (_stagedAutoQueue.length > 0) {
          const next = _stagedAutoQueue.shift();
          if (!next || stagedUploads.indexOf(next) < 0) continue;
          await analyzeStagedBookWithAI(next);
        }
      } finally {
        _stagedAutoRunning = false;
      }
    })();
  }

  function openRenameStagedDialog(sIdx) {
    const item = stagedUploads && stagedUploads[sIdx];
    if (!item) return;
    const curName = item.title || item.fileName || "";
    openCustomDialog([
      '<div style="font-size:16px; font-weight:800;">重新命名教材</div>',
      '<div style="margin:10px 0;">',
      '  <label class="field-label" for="dlg-book-title">教材名稱</label>',
      '  <input id="dlg-book-title" class="input-box" type="text" value="' + escapeHtml(curName) + '" placeholder="請輸入教材名稱" />',
      '</div>',
      '<div style="display:flex; gap:8px; margin-bottom:12px;">',
      '  <button class="btn btn-ghost" style="font-size:12px; padding:4px 8px;" data-action="ai-staged-title" data-sidx="' + sIdx + '" type="button">AI 推薦命名</button>',
      '</div>',
      '<div class="grid-2">',
      '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
      '  <button class="btn btn-primary" data-action="confirm-rename-staged" data-sidx="' + sIdx + '" type="button">確認儲存</button>',
      '</div>',
    ].join(""));
  }

  function renderStagedUploads() {
    return globalThis.XStudy.uploadStaged.renderStagedUploads(getUploadStagedDeps());
  }

  function reorderStagedUploads(fromIdx, toIdx) {
    return globalThis.XStudy.uploadStaged.reorderStagedUploads(fromIdx, toIdx, getUploadStagedDeps());
  }

  function bindStagedDragHandlers(area) {
    return globalThis.XStudy.uploadStaged.bindStagedDragHandlers(area, getUploadStagedDeps());
  }

  /**
   * Check whether a chapter title is a generic placeholder that needs AI refinement.
   */
  function isGenericChapterTitle(t) {
    return XS_PROMPTS.isGenericChapterTitle(t);
  }

  /**
   * Clean AI-generated chapter title: strip extensions/page garbage, cap at 20 chars.
   */
  function cleanAiChapterTitle(rawTitle, rawText, idx) {
    return XS_PROMPTS.cleanAiChapterTitle(
      rawTitle,
      rawText,
      idx,
      typeof deriveFallbackTitle === "function" ? deriveFallbackTitle : null
    );
  }

  /**
   * Build compact per-page table-of-contents digest for background AI splitting.
   */
  function buildPerPageDigestForAiSplit(pageEntries) {
    return XS_PDF_SPLIT.buildPerPageDigestForAiSplit(pageEntries);
  }
  function validateAndBuildAiSplitChapters(aiChapters, pageEntries) {
    return XS_PDF_SPLIT.validateAndBuildAiSplitChapters(aiChapters, pageEntries, cleanAiChapterTitle);
  }

  /**
   * Run background AI semantic chapter splitting & clean naming for a newly imported book.
   */
  async function runBackgroundAiSplitForBook(task) {
    const bookId = task.bookId;
    const bookKey = String(bookId);
    const splitToken = task.splitToken;
    const abortCtrl = new AbortController();
    aiSplitAbortCtrls[bookKey] = abortCtrl;
    let shouldEnqueue = true;

    try {
      const initBook = state.books.find(function (b) {
        return String(b.id) === bookKey && b._aiSplitToken === splitToken;
      });
      if (!initBook || !Array.isArray(initBook.chapters) || !initBook.chapters.length) {
        shouldEnqueue = false;
        return;
      }

      const selectedItems = [];
      for (let pos = 0; pos < initBook.chapters.length; pos++) {
        const chMeta = initBook.chapters[pos];
        const cIdx = getChapterIdx(chMeta, pos);
        const cache = await ensureChapter(bookId, cIdx);
        selectedItems.push({ pos: pos, cIdx: cIdx, chMeta: chMeta, cache: cache });
      }
      if (abortCtrl.signal.aborted) { shouldEnqueue = false; return; }

      const combinedImages = {};
      selectedItems.forEach(function (it) {
        if (it.cache && it.cache.pageImages) {
          Object.keys(it.cache.pageImages).forEach(function (pg) {
            combinedImages[pg] = it.cache.pageImages[pg];
          });
        }
      });

      const pageEntries = parseLosslessPagesFromChapters(selectedItems);
      const totalChars = pageEntries.reduce(function (s, p) { return s + String(p.text || "").replace(/\s+/g, "").length; }, 0);
      if (!pageEntries.length || totalChars < 120) {
        return;
      }

      const firstP = pageEntries[0].pageNum;
      const lastP = pageEntries[pageEntries.length - 1].pageNum;
      const digest = buildPerPageDigestForAiSplit(pageEntries);
      const schema = XS_PROMPTS.buildAiSplitSchema();
      const prompt = XS_PROMPTS.buildAiSplitPrompt({
        title: initBook.title || "",
        firstP: firstP,
        lastP: lastP,
        pageCount: pageEntries.length,
        digest: digest,
        targetCount: task.targetCount || null,
      });

      const res = await callGeminiJSON(prompt, schema, null, {
        signal: abortCtrl.signal,
        noInternalRetry: true,
      });
      if (abortCtrl.signal.aborted) { shouldEnqueue = false; return; }

      const builtChapters = validateAndBuildAiSplitChapters(res && res.chapters, pageEntries);
      if (task.targetCount && task.targetCount > 0 && builtChapters.length !== Number(task.targetCount)) {
        throw new Error("AI 回傳章節數不符指定章數（預期 " + task.targetCount + "，實際 " + builtChapters.length + "）");
      }

      const liveBook = state.books.find(function (b) {
        return String(b.id) === bookKey && b._aiSplitToken === splitToken;
      });
      if (!liveBook) {
        shouldEnqueue = false;
        return;
      }
      const hasFormalPosts = (liveBook.chapters || []).some(function (c, i) {
        const ci = getChapterIdx(c, i);
        const ck = chKey(liveBook.id, ci);
        const cc = chapterCache[ck];
        return (cc && Array.isArray(cc.posts) && cc.posts.length > 0) || Number(c.postCount || 0) > 0;
      });
      if (hasFormalPosts) {
        shouldEnqueue = false;
        return;
      }

      const oldChapters = Array.isArray(liveBook.chapters) ? liveBook.chapters.slice() : [];
      for (let oi = 0; oi < oldChapters.length; oi++) {
        const oldIdx = getChapterIdx(oldChapters[oi], oi);
        const oldK = chKey(liveBook.id, oldIdx);
        delete chapterCache[oldK];
        if (state.chapterStats) delete state.chapterStats[oldK];
        if (typeof PersistentDB !== "undefined" && typeof PersistentDB.deleteChapter === "function") {
          await PersistentDB.deleteChapter(oldK);
        }
      }
      const prefix = bookKey + "__";
      Object.keys(chapterCache).forEach(function (ck) {
        if (ck.indexOf(prefix) === 0) delete chapterCache[ck];
      });

      const newChaptersMeta = [];
      for (let k = 0; k < builtChapters.length; k++) {
        const bc = builtChapters[k];
        const chImages = {};
        let imgCount = 0;
        Object.keys(combinedImages).forEach(function (pgStr) {
          const pn = parseInt(pgStr, 10);
          if (!isNaN(pn) && pn >= bc.startPage && pn <= bc.endPage) {
            chImages[pgStr] = combinedImages[pgStr];
            imgCount++;
          }
        });
        newChaptersMeta.push({
          index: k,
          title: bc.title,
          startPage: bc.startPage,
          endPage: bc.endPage,
          charCount: bc.rawText.length,
          visualPages: bc.visualPages,
          scannedPages: bc.scannedPages,
          status: "pending",
          postCount: 0,
          imageCount: imgCount,
        });
        chapterCache[chKey(liveBook.id, k)] = {
          bookId: liveBook.id,
          index: k,
          title: bc.title,
          rawText: bc.rawText,
          imageMode: liveBook.imageMode || "smart",
          pageImages: chImages,
          posts: [],
        };
      }

      liveBook.chapters = newChaptersMeta;
      liveBook.chapterCount = newChaptersMeta.length;
      liveBook.updatedAt = Date.now();
      delete liveBook._aiSplitToken;

      if (String(state.currentBookId) === bookKey && liveBook.chapters.length > 0) {
        state.selectedChapterIdx = getChapterIdx(liveBook.chapters[0], 0);
        syncActiveChapterReadingState(state.currentBookId, state.selectedChapterIdx);
      }

      for (let k = 0; k < liveBook.chapters.length; k++) {
        await persistChapterAndBook(liveBook, k);
      }
      persistIndexOnly();
    } catch (err) {
      if (abortCtrl.signal.aborted || (err && err.name === "AbortError")) {
        shouldEnqueue = false;
        return;
      }
      console.warn("[bgAiSplit] fallback to local chapters:", err);
      showToast("AI 自動切章未完成，已保留原本本地切章");
    } finally {
      delete aiSplitAbortCtrls[bookKey];
      aiSplittingBookIds.delete(bookKey);

      const finalBook = state.books.find(function (b) { return String(b.id) === bookKey; });
      if (finalBook) {
        delete finalBook._aiSplitToken;
      }
      if (shouldEnqueue && finalBook && Array.isArray(finalBook.chapters) && finalBook.chapters.length > 0) {
        const targetCount = Math.min(2, finalBook.chapters.length);
        const chIndices = [];
        for (let j = 0; j < targetCount; j++) {
          chIndices.push(getChapterIdx(finalBook.chapters[j], j));
        }
        enqueueChapters(finalBook.id, chIndices, task.isPriority ? { priority: true } : undefined);
      }
      renderLibraryView();
      if (String(state.currentBookId) === bookKey) {
        updateHeader();
        renderChapterBar();
        if (state.activeTab === "chapters") renderChaptersTab();
        else if (state.activeTab === "recommend") renderFeed(true);
      }
      refreshGenerationUI();
    }
  }

  /**
   * Sequentially process background AI chapter splitting tasks (priority book first).
   */
  async function processBackgroundAiSplitTasks(tasks) {
    for (let i = 0; i < tasks.length; i++) {
      await runBackgroundAiSplitForBook(tasks[i]);
    }
  }

  // --- Staged Uploads Persistence ---
  async function commitStagedUploads(btn) {
    if (!stagedUploads.length) return;
    stagedUploads.forEach(function (it) { abortStagedAiAnalyze(it); });
    return runWithBusyButton(
      "upload-commit-save",
      {
        btn: btn,
        selector: '[data-action="upload-commit-save"]',
        busyLabel: "存入書庫中...",
        busyToast: "正在存入教材至書庫，請稍候...",
      },
      async function () {
        if (!stagedUploads.length) return { ok: false };
        showToast("正在存入書庫並持久化...");
    const priorityItem = stagedUploads[0] || null;
    const createdBooks = [];
    for (let i = 0; i < stagedUploads.length; i++) {
      const item = stagedUploads[i];
      const bookId =
        "book_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
      const newBook = {
        id: bookId,
        title: item.title || item.fileName,
        folderId: !item.folderId || item.folderId === "uncategorized" ? "" : String(item.folderId),
        imageMode: item.imageMode,
        contentHash: item.contentHash,
        chapterCount: item.chapters.length,
        updatedAt: Date.now(),
        createdAt: Date.now(),
        chapters: [],
      };
      if (item === priorityItem) {
        newBook._isPriority = true;
      }
      if (item.exactChapterCount && item.exactChapterCount > 0) {
        newBook._exactChapterCount = Number(item.exactChapterCount);
      }
      if (item.pageLabels && typeof item.pageLabels === "object") {
        newBook.pageLabels = Object.assign({}, item.pageLabels);
      }
      if (typeof item.detectedPageOffset === "number" && !isNaN(item.detectedPageOffset)) {
        newBook.detectedPageOffset = item.detectedPageOffset;
      }
      if (item.figureIndex && typeof item.figureIndex === "object") {
        newBook.figureIndex = Object.assign({}, item.figureIndex);
      }
      if (globalThis.XStudy && globalThis.XStudy.pdfSplit && typeof globalThis.XStudy.pdfSplit.recordSplitHabit === "function") {
        const stTotalPages = (Array.isArray(item.pages) && item.pages.length) || item.chapters.reduce(function (s, c) { return Math.max(s, (c && c.endPage) || 1); }, 1);
        const stTotalChars = item.chapters.reduce(function (s, c) { return s + ((c && (c.charCount || (c.rawText ? c.rawText.length : 0))) || 0); }, 0);
        globalThis.XStudy.pdfSplit.recordSplitHabit({
          source: "upload",
          totalPages: stTotalPages,
          totalChars: stTotalChars,
          targetChapters: item.chapters.length,
          bookTitle: item.fileName || newBook.title,
        });
      }

      let overwrittenOldBook = null;
      const dupIdx = item.contentHash ? state.books.findIndex(function (b) {
        return !!(b && b.contentHash && b.contentHash === item.contentHash);
      }) : -1;
      if (dupIdx > -1) {
        if (
          confirm(
            "書庫已存在相同內容的教材「" +
              state.books[dupIdx].title +
              "」，要覆蓋它嗎？\n(取消則另存為新教材)",
          )
        ) {
          overwrittenOldBook = state.books[dupIdx];
          newBook.id = overwrittenOldBook.id;
          newBook._imgsSynced = false;
          newBook._imgsSyncedRev = 0;
          if (typeof stopBookGeneration === "function") {
            stopBookGeneration(overwrittenOldBook.id, { silent: true });
          }
          abortAiSplitForBook(overwrittenOldBook.id);
          if (window.__activeResplitTask && String(window.__activeResplitTask.bookId) === String(overwrittenOldBook.id)) {
            if (typeof abortActiveResplit === "function") abortActiveResplit();
          }
          if (Array.isArray(genFailedTasks)) {
            genFailedTasks = genFailedTasks.filter(function (t) { return String(t.bookId) !== String(overwrittenOldBook.id); });
          }
          const oldPrefix = String(overwrittenOldBook.id) + "__";
          const oldChapters = Array.isArray(overwrittenOldBook.chapters) ? overwrittenOldBook.chapters : [];
          const oldDelKeys = new Set();
          for (let oc = 0; oc < oldChapters.length; oc++) {
            oldDelKeys.add(chKey(overwrittenOldBook.id, getChapterIdx(oldChapters[oc], oc)));
          }
          Object.keys(chapterCache).forEach(function (ck) {
            if (ck.indexOf(oldPrefix) === 0) oldDelKeys.add(ck);
          });
          for (const dk of oldDelKeys) {
            delete chapterCache[dk];
            if (typeof PersistentDB !== "undefined" && typeof PersistentDB.deleteChapter === "function") {
              await PersistentDB.deleteChapter(dk);
            }
          }
          if (state.chapterStats) {
            Object.keys(state.chapterStats).forEach(function (sk) {
              if (sk.indexOf(oldPrefix) === 0) delete state.chapterStats[sk];
            });
          }
          const oldRs = loadReadingState();
          if (oldRs && oldRs.chapters) {
            const rsPrefix = String(overwrittenOldBook.id) + "::";
            let rsChanged = false;
            Object.keys(oldRs.chapters).forEach(function (rk) {
              if (rk.indexOf(rsPrefix) === 0) {
                delete oldRs.chapters[rk];
                rsChanged = true;
              }
            });
            if (rsChanged) {
              oldRs.updatedAt = Date.now();
              saveReadingState(oldRs);
            }
          }
          state.books.splice(dupIdx, 1);
        }
      }

      for (let j = 0; j < item.chapters.length; j++) {
        const ch = item.chapters[j];
        const chIdx = getChapterIdx(ch, j);
        const chPosts = Array.isArray(ch.posts) ? sanitizePosts(ch.posts) : [];
        const isReady = chPosts.length > 0;
        const chMeta = {
          index: chIdx,
          title: ch.title,
          startPage: ch.startPage,
          endPage: ch.endPage,
          charCount: ch.charCount || (ch.rawText ? ch.rawText.length : 0),
          visualPages: Array.isArray(ch.visualPages) ? ch.visualPages.slice() : [],
          scannedPages: Array.isArray(ch.scannedPages) ? ch.scannedPages.slice() : [],
          status: isReady ? "ready" : "pending",
          postCount: chPosts.length,
          imageCount: 0,
        };

        const k = chKey(newBook.id, chIdx);
        const chImages = {};
        let imgCount = 0;
        Object.keys(item.pageImages || {}).forEach(function (p) {
          const pn = parseInt(p);
          if (pn >= ch.startPage && pn <= ch.endPage) {
            chImages[p] = item.pageImages[p];
            imgCount++;
          }
        });
        chMeta.imageCount = imgCount;
        newBook.chapters.push(chMeta);

        chapterCache[k] = {
          bookId: newBook.id,
          index: chIdx,
          title: ch.title,
          rawText: ch.rawText || "",
          imageMode: item.imageMode,
          pageImages: chImages,
          posts: chPosts,
        };
      }

      state.books.unshift(newBook);
      if (overwrittenOldBook && String(state.currentBookId) === String(newBook.id) && newBook.chapters.length > 0 && findChapterPosByIdx(newBook, state.selectedChapterIdx) < 0) {
        state.selectedChapterIdx = getChapterIdx(newBook.chapters[0], 0);
      }
      for (let j = 0; j < newBook.chapters.length; j++) {
        const chIdx = getChapterIdx(newBook.chapters[j], j);
        await persistChapterAndBook(newBook, chIdx);
      }
      if (item._pdfBlob && globalThis.XStudy && globalThis.XStudy.pdfVault && typeof globalThis.XStudy.pdfVault.put === "function") {
        const blobToStore = item._pdfBlob;
        item._pdfBlob = null;
        const pdfPageCount = (Array.isArray(item.pages) && item.pages.length) || 0;
        globalThis.XStudy.pdfVault.put(newBook.id, blobToStore, {
          fileName: item.fileName || newBook.title,
          pageCount: pdfPageCount,
          contentHash: item.contentHash || "",
        }).then(function (ok) {
          if (ok && typeof globalThis.XStudy.pdfVault.uploadToCloud === "function") {
            globalThis.XStudy.pdfVault.uploadToCloud(newBook.id, getPdfVaultCloudDeps(), { manual: false }).catch(function (e) {
              console.error("[PdfVault] 新書自動上雲失敗:", e);
            });
          }
        }).catch(function (err) {
          console.error("[PdfVault] 存入新書原 PDF 失敗:", err);
        });
      }
      createdBooks.push(newBook);
    }

    stagedUploads = [];
    Object.keys(fileProgressMap).forEach(function (k) {
      delete fileProgressMap[k];
    });
    renderParseStatus();
    renderStagedUploads();

    persistIndexOnly();
    renderLibraryView();
    closeModal("upload-modal");
    showToast("教材已建立！正在將前 2 章加入生成佇列...");

    const priorityBooks = [];
    const regularBooks = [];
    createdBooks.forEach(function (b) {
      if (b._isPriority) {
        priorityBooks.push(b);
      } else {
        regularBooks.push(b);
      }
    });
    const orderedBooks = priorityBooks.concat(regularBooks);
    const hasApiKey = !!getEffectiveApiKey();
    const bgAiTasks = [];

    for (let i = 0; i < orderedBooks.length; i++) {
      const b = orderedBooks[i];
      const isPriority = !!b._isPriority;
      const exactCount = b._exactChapterCount && b._exactChapterCount > 0 ? Number(b._exactChapterCount) : null;
      delete b._isPriority;
      delete b._exactChapterCount;

      const totalBodyChars = (b.chapters || []).reduce(function (acc, c, idx) {
        const ck = chKey(b.id, getChapterIdx(c, idx));
        const cc = chapterCache[ck];
        const raw = cc && cc.rawText ? String(cc.rawText) : "";
        const cleanLen = raw.replace(/===\s*\[PAGE\s+\d+\]\s*===/g, "").replace(/\s+/g, "").length;
        return acc + cleanLen;
      }, 0);

      if (hasApiKey && totalBodyChars >= 120 && b.chapters.length > 0) {
        const token = "ais_" + Date.now() + "_" + i + "_" + Math.random().toString(36).slice(2, 6);
        b._aiSplitToken = token;
        aiSplittingBookIds.add(String(b.id));
        bgAiTasks.push({ bookId: b.id, isPriority: isPriority, splitToken: token, targetCount: exactCount });
      } else {
        const targetCount = Math.min(2, b.chapters.length);
        const chIndices = [];
        for (let j = 0; j < targetCount; j++) {
          const ch = b.chapters[j];
          const chIdx = getChapterIdx(ch, j);
          chIndices.push(chIdx);
        }
        if (isPriority) {
          enqueueChapters(b.id, chIndices, { priority: true });
        } else {
          enqueueChapters(b.id, chIndices);
        }
      }
    }
    if (bgAiTasks.length > 0) {
      refreshGenerationUI();
      window.__bgAiSplitPromise = processBackgroundAiSplitTasks(bgAiTasks);
    }
    if (priorityBooks.length > 0) {
      const pBook = priorityBooks[0];
      state.currentBookId = pBook.id;
      const firstCh = pBook.chapters && pBook.chapters[0];
      state.selectedChapterIdx = firstCh ? getChapterIdx(firstCh, 0) : 0;
      state.activeTab = "recommend";
      syncActiveChapterReadingState(state.currentBookId, state.selectedChapterIdx);
      touchBookLastRead(pBook.id, { skipPersist: true });
      persistIndexOnly();
      if (typeof closeModal === "function") closeModal("library-modal");
      if (typeof updateHeader === "function") updateHeader();
      if (typeof renderChapterBar === "function") renderChapterBar();
      if (typeof renderFeed === "function") renderFeed(true);
      showToast("已建立教材並切換至優先閱讀「" + pBook.title + "」");
    } else {
      showToast("教材儲存與前 2 章排隊生成完畢！");
    }
    return { ok: true, count: createdBooks.length };
      },
    );
  }

  // --- Global Event Delegation ---
  document.addEventListener("change", function (e) {
    const el = e.target;
    if (el && el.id === "font-size-slider") {
      const idx = parseInt(el.value, 10);
      const nextSize = FONT_SCALE_KEYS[idx] || "sm";
      applyFontSize(nextSize);
      const label = FONT_SCALE_NAMES[nextSize] || nextSize;
      showToast("介面縮放已切換為：" + label);
      return;
    }
    const action = el ? el.getAttribute("data-action") : "";
    if (action === "change-staged-folder") {
      const sIdx = parseInt(el.dataset.sidx, 10);
      if (stagedUploads[sIdx]) {
        stagedUploads[sIdx].folderId = el.value;
      }
    } else if (action === "change-staged-chapter-count") {
      const sIdx = parseInt(el.dataset.sidx, 10);
      const item = stagedUploads[sIdx];
      if (item && Array.isArray(item.pages) && item.pages.length) {
        const maxCh = Math.max(1, item.pages.length);
        const reqVal = parseInt(el.value, 10);
        const clamped = Math.max(1, Math.min(maxCh, isNaN(reqVal) ? item.chapters.length : reqVal));
        item.exactChapterCount = clamped;
        item._manualChapterCountEdited = true;
        item._aiAutoAppliedChapters = false;
        item.chapters = splitPagesIntoExactChapters(item.pages, clamped);
        item._expanded = true;
        renderStagedUploads();
        showToast("已重新切分為 " + item.chapters.length + " 章");
      }
    } else if (
      el &&
      el.getAttribute &&
      el.getAttribute("data-action") === "jump-chapter-select"
    ) {
      captureCurrentReadingAnchor();
      state.selectedChapterIdx = parseInt(el.value, 10);
      state.activeTab = "recommend";
      syncActiveChapterReadingState(state.currentBookId, state.selectedChapterIdx);
      touchBookLastRead(state.currentBookId);
      renderedRounds = 1;
      renderChapterBar();
      renderFeed(true);
      setTimeout(function () {
        const _cb = getCurrentBook();
        if (_cb && typeof pregenNextChapterDeep === "function") pregenNextChapterDeep(_cb.id, state.selectedChapterIdx);
      }, 1500);
    }
  });
  document.addEventListener("click", function (e) {
    const btn = e.target.closest(".quiz-opt-btn") || e.target.closest("[data-action]");
    if (!btn) return;
    const action = btn.getAttribute("data-action") || (btn.classList.contains("quiz-opt-btn") ? "quiz-answer" : "");
    if (!action) return;
    if (action === "stop-gen" || action === "gen-ch" || action === "lib-gen" || action === "reels-answer" || action === "quiz-answer" || action === "reset-ch-rounds" || action === "audit-ch-coverage" || action === "view-ch-coverage" || action === "view-ch-omitted") {
      e.preventDefault();
      e.stopPropagation();
    }
    if (action === "quiz-answer" || action === "reels-answer" || action === "like" || action === "rt" || action === "bm" || action === "bookmark" || action === "deep" || action === "toggle-fb" || action === "toggle-fb-tag" || btn.classList.contains("quiz-opt-btn")) {
      suppressHeaderUntil = Date.now() + 800;
      _lastScrollY = window.scrollY || document.documentElement.scrollTop || window.pageYOffset || 0;
      _anchorY = _lastScrollY;
    }
    handleAction(action, btn);
  });

  document.addEventListener("input", function (e) {
    const el = e.target;
    if (el && el.id === "font-size-slider") {
      const idx = parseInt(el.value, 10);
      const nextSize = FONT_SCALE_KEYS[idx] || "sm";
      applyFontSize(nextSize);
      return;
    }
    const action = el ? el.getAttribute("data-action") : "";
    if (el.classList.contains("fb-note-input")) {
      const pid = el.getAttribute("data-id");
      const panel = document.getElementById("fb-panel-" + pid);
      if (panel) {
        const activeTagBtns = panel.querySelectorAll('[data-action="toggle-fb-tag"].active');
        const tags = [];
        activeTagBtns.forEach(function(b) {
          tags.push(b.getAttribute("data-tag"));
        });
        const note = el.value.trim();
        const meta = findPostMeta(pid);
        savePostFeedback(pid, tags, note, meta);
      }
    }
  });

  // --- Helper Functions for Settings, Lightbox, Quiz & Cloud Sync ---
  function switchStab(target) {
    const map = {
      drive: "cloud",
      cloud: "cloud",
      prefs: "general",
      general: "general",
      archive: "backup",
      backup: "backup",
      guide: "faq",
      queue: "queue",
      faq: "faq",
    };
    const activeTab = map[target] || (target && document.getElementById("stab-" + target) ? target : "general");
    document
      .querySelectorAll("#settings-sub-tabs .sub-tab")
      .forEach(function (btn) {
        btn.classList.toggle(
          "active",
          (map[btn.dataset.stab] || btn.dataset.stab) === activeTab,
        );
      });
    const seenPanels = new Set();
    document.querySelectorAll(".stab-panel").forEach(function (el) {
      if (!el || !el.id) return;
      seenPanels.add(el.id);
      el.classList.toggle("hidden", el.id !== "stab-" + activeTab);
    });
    ["general", "cloud", "queue", "backup", "faq"].forEach(function (p) {
      const pid = "stab-" + p;
      if (seenPanels.has(pid)) return;
      const el = document.getElementById(pid);
      if (el) el.classList.toggle("hidden", p !== activeTab);
    });
    const activeEl = document.getElementById("stab-" + activeTab);
    if (activeEl && !seenPanels.has(activeEl.id)) activeEl.classList.remove("hidden");
    if (activeTab === "queue" && typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
    else if (typeof syncSettingsQueueTicker === "function") syncSettingsQueueTicker();
    if (activeTab === "cloud") {
      if (typeof renderTimeMachineUI === "function") renderTimeMachineUI();
      if (typeof refreshPdfVaultStatsUI === "function") refreshPdfVaultStatsUI();
    }
  }

  let _pendingBindPdfFn = null;

  function refreshChapterMgrPdfStatusUI(bookId) {
    const body = document.getElementById("chapter-adjust-modal-body");
    const stEl = document.getElementById("ch-mgr-pdf-status");
    const btEl = document.getElementById("ch-mgr-pdf-btn");
    const clEl = document.getElementById("ch-mgr-pdf-cloud-btn");
    const vault = globalThis.XStudy && globalThis.XStudy.pdfVault;
    if (!body || !stEl || !vault || typeof vault.getMeta !== "function") return;
    if (String(body.dataset.resplitBookId || "") !== String(bookId)) return;
    vault.getMeta(bookId).then(function (meta) {
      if (String(body.dataset.resplitBookId || "") !== String(bookId)) return;
      if (meta) {
        const mb = (Number(meta.size || 0) / (1024 * 1024)).toFixed(1);
        const cs = meta.cloudStatus || "local_only";
        let label = "原 PDF 向量高清已就緒（" + (meta.pageCount || "?") + " 頁 · " + mb + " MB）";
        if (cs === "synced") label = "本機＋雲端就緒（" + (meta.pageCount || "?") + " 頁 · " + mb + " MB）";
        else if (cs === "uploading") label = "雲端上傳中…（" + mb + " MB）";
        else if (cs === "pending_upload") label = "已存本機（待同步雲端 · " + mb + " MB）";
        else if (cs === "too_large") label = "已存本機（超過 60MB 未自動上雲 · " + mb + " MB）";
        stEl.textContent = label;
        if (btEl) btEl.textContent = "更換原 PDF";
        if (clEl) clEl.classList.toggle("hidden", cs === "synced" || cs === "uploading");
      } else {
        stEl.textContent = "尚未綁定原 PDF（燈箱放大僅顯示點陣圖）";
        if (btEl) btEl.textContent = "補綁原 PDF";
        if (clEl) clEl.classList.add("hidden");
      }
    }).catch(function (err) {
      console.error("[PdfVault] 刷新章節管理 PDF 狀態失敗:", err);
    });
  }

  function getPdfVaultCloudDeps() {
    return {
      folderName: (DriveSync && DriveSync.cfg && DriveSync.cfg.folderName) || "X-Study_推學教材庫",
      fetchGDrive: fetchGDrive,
      ensureGDriveFolder: ensureGDriveFolder,
      isLoggedIn: isGDriveLoggedIn,
      isAutoSyncEnabled: function () {
        return !!(typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected && DriveSync.cfg.autoSync);
      },
      showToast: showToast,
      onStatusChange: function (bid, st) {
        refreshChapterMgrPdfStatusUI(bid);
        if (st === "downloaded" && String(state.currentBookId) === String(bid)) {
          if (globalThis.XStudy && globalThis.XStudy.lightbox && typeof globalThis.XStudy.lightbox.retryVectorRender === "function") {
            globalThis.XStudy.lightbox.retryVectorRender();
          }
        }
      },
    };
  }

  function refreshPdfVaultStatsUI() {
    const el = document.getElementById("pdf-vault-stats");
    const vault = globalThis.XStudy && globalThis.XStudy.pdfVault;
    if (!el || !vault || typeof vault.getStats !== "function") return;
    vault.getStats().then(function (st) {
      const mb = (Number((st && st.totalBytes) || 0) / (1024 * 1024)).toFixed(1);
      const maxMb = Math.round(Number((st && st.maxBytes) || (300 * 1024 * 1024)) / (1024 * 1024));
      el.textContent = "原 PDF 高清快取：" + ((st && st.count) || 0) + " 本（" + mb + " MB / " + maxMb + " MB）";
    }).catch(function (err) {
      console.error("[PdfVault] 更新快取統計失敗:", err);
    });
  }

  function copyGasCode() {
    const s =
      (document.getElementById("drive-secret-input") &&
        document.getElementById("drive-secret-input").value.trim()) ||
      "xstudy-2026-secret";
    const f =
      (document.getElementById("drive-folder-input") &&
        document.getElementById("drive-folder-input").value.trim()) ||
      "X-Study_推學教材庫";
    copyText(buildGasCode(s, f));
    showToast("已複製最新版 Code.gs 橋接程式碼！");
  }

  function toggleGasPreview() {
    const box = document.getElementById("gas-code-box");
    if (!box) return;
    if (box.classList.contains("hidden")) {
      const s =
        (document.getElementById("drive-secret-input") &&
          document.getElementById("drive-secret-input").value.trim()) ||
        "xstudy-2026-secret";
      const f =
        (document.getElementById("drive-folder-input") &&
          document.getElementById("drive-folder-input").value.trim()) ||
        "X-Study_推學教材庫";
      box.textContent = buildGasCode(s, f);
      box.classList.remove("hidden");
    } else {
      box.classList.add("hidden");
    }
  }

  function runWithBusyButton(lockKey, opts, taskFn) {
    return window.XStudy.uiKit.runWithBusyButton(lockKey, opts, taskFn);
  }

  async function handleDriveConnect(btn) {
    if (isGDriveLoggedIn()) {
      if (confirm("目前已登入 Google 雲端，確定要登出嗎？")) {
        gdriveAccessToken = "";
        gdriveTokenExpiresAt = 0;
        try {
          localStorage.removeItem("xstudy_gdrive_token");
          localStorage.removeItem("xstudy_gdrive_hint");
        } catch (e) {}
        if (DriveSync.cfg) DriveSync.cfg.connected = false;
        DriveSync.setStatus("local");
        updateCloudSettingsUI();
        if (typeof updateHeader === "function") updateHeader();
        showToast("已登出 Google 雲端");
      }
      return;
    }

    return runWithBusyButton("drive-connect", {
      btn: btn,
      selector: '[data-action="drive-connect"]',
      busyLabel: "連線登入中...",
      busyToast: "正在連接 Google 帳號，請稍候...",
      preserveTextOnFinish: true
    }, async function () {
    const diag = document.getElementById("drive-diag-box");
    const badge = document.getElementById("cloud-status-badge");
    const idIn = document.getElementById("drive-client-id-input");
    const folderIn = document.getElementById("drive-folder-input");
    const toggleIn = document.getElementById("drive-autosync-toggle");
    const clientId = (idIn && idIn.value.trim()) || DEFAULT_GDRIVE_CLIENT_ID;
    const folderName = (folderIn && folderIn.value.trim()) || "X-Study_推學教材庫";
    const autoSync = toggleIn ? toggleIn.checked : true;

    if (clientId) {
      localStorage.setItem("gasClientId", clientId);
      if (DriveSync.cfg) DriveSync.cfg.clientId = clientId;
    }

    if (DriveSync.cfg) {
      DriveSync.cfg.folderName = folderName;
      DriveSync.cfg.autoSync = autoSync;
    }
    localStorage.setItem("gasFolder", folderName);
    localStorage.setItem("gasAutoSync", autoSync ? "true" : "false");
    await PersistentDB.setKV("drive_config", DriveSync.cfg);

    if (diag) {
      diag.style.background = "var(--surface)";
      diag.style.borderColor = "var(--border-strong)";
      diag.style.color = "var(--text)";
      diag.innerHTML = "正在連接 Google 帳號...";
      diag.classList.remove("hidden");
    }

    try {
      await requestGDriveToken();
      if (DriveSync.cfg) DriveSync.cfg.connected = true;
      DriveSync.setStatus("synced");
      if (diag) {
        diag.classList.add("hidden");
        diag.innerHTML = "";
      }
      updateCloudSettingsUI();
      if (typeof updateHeader === "function") updateHeader();
    } catch (err) {
      if (badge) {
        badge.textContent = "登入失敗";
        badge.style.color = "var(--danger)";
      }
      const errMsg = err.message || String(err);
      if (diag) {
        diag.classList.add("hidden");
        diag.innerHTML = "";
      }
      showToast("登入失敗：" + errMsg);
      updateCloudSettingsUI();
      if (typeof updateHeader === "function") updateHeader();
    }
    });
  }

  let drivePushInFlight = false;
  let drivePullInFlight = false;

  async function handleDrivePush(btn) {
    if (DriveSync.cloudVersionBlocked) {
      DriveSync.setStatus("local");
      const diag0 = document.getElementById("drive-diag-box");
      if (diag0) {
        diag0.classList.remove("hidden");
        diag0.style.background = "var(--rose-soft)";
        diag0.style.borderColor = "rgba(249, 24, 128, 0.35)";
        diag0.style.color = "var(--text)";
        diag0.innerHTML = "已鎖定上傳：雲端資料由較新版本寫入，請重新整理網頁更新";
      }
      showToast("雲端資料由較新版本寫入，請先重新整理網頁更新版本");
      return;
    }
    if (drivePushInFlight || drivePullInFlight || DriveSync.inFlight) {
      showToast(drivePushInFlight ? "正在上載中，請稍候..." : "雲端同步進行中，請稍候...");
      return { ok: false, busy: true };
    }
    return runWithBusyButton("drive-push", {
      btn: btn,
      selector: '[data-action="drive-push"]',
      busyLabel: "上載中...",
      busyToast: "正在上載中，請稍候..."
    }, async function () {
    drivePushInFlight = true;
    const diag = document.getElementById("drive-diag-box");
    if (diag) diag.classList.remove("hidden");
    if (!isGDriveLoggedIn()) {
      drivePushInFlight = false;
      if (diag) {
        diag.style.background = "var(--rose-soft)";
        diag.style.borderColor = "rgba(249, 24, 128, 0.35)";
        diag.style.color = "var(--text)";
        diag.innerHTML = "未偵測到有效 Google 登入憑證";
      }
      showToast("請先點擊「一鍵登入 Google 同步」");
      return;
    }
    try {
      const chk = await DriveSync.call("load_index");
      const remoteIdx = chk && chk.data;
      const localVerNum = getSyncAppVerNum();
      const remoteVerNum = Number((remoteIdx && remoteIdx.lastWriterAppVerNum) || 0);
      const remoteSchema = Number((remoteIdx && remoteIdx.schemaVersion) || 0);
      if ((remoteVerNum && remoteVerNum > localVerNum) || remoteSchema > 6) {
        DriveSync.cloudVersionBlocked = true;
        DriveSync.setStatus("local");
        if (diag) {
          diag.style.background = "var(--rose-soft)";
          diag.style.borderColor = "rgba(249, 24, 128, 0.35)";
          diag.style.color = "var(--text)";
          diag.innerHTML = "已鎖定上傳：雲端資料由較新版本（" + escapeHtml(remoteVerNum ? ("v" + remoteVerNum) : ("schema " + remoteSchema)) + "）寫入，請重新整理網頁更新";
        }
        showToast("雲端資料由較新版本（" + (remoteVerNum ? ("v" + remoteVerNum) : ("schema " + remoteSchema)) + "）寫入，已禁止舊版上傳，請重新整理網頁");
        return;
      }
      const remoteRev = Number((remoteIdx && remoteIdx.syncRev) || 0);
      if (remoteIdx && remoteRev > (DriveSync.localBaseRev || 0)) {
        const forceOverwrite = confirm("雲端已有較新進度（修訂版 #" + remoteRev + "，本機基準 #" + (DriveSync.localBaseRev || 0) + "）。\n\n直接上載將會覆蓋雲端進度！建議按「取消」並改點「立即下載」。\n確定要強制覆蓋雲端嗎？");
        if (!forceOverwrite) {
          showToast("已取消上載，建議改按「立即下載」同步最新進度");
          return;
        }
      }
      if (diag) {
        diag.style.background = "var(--surface)";
        diag.style.borderColor = "var(--border-strong)";
        diag.style.color = "var(--text)";
        diag.innerHTML = "正在上載索引與教材...";
      }
      showToast("正在上載教材與進度至雲端...");
      DriveSync.setStatus("syncing");

      const startMutSeq = DriveSync._mutSeq || 0;
      const startDirtyKeys = Object.keys(DriveSync.dirtyBooks || {});
      const startDirtySeq = {};
      startDirtyKeys.forEach(function (k) { startDirtySeq[k] = (DriveSync._dirtySeq && DriveSync._dirtySeq[k]) || 0; });
      const delIds = Object.keys(DriveSync.deletedBooks || {});
      for (let d = 0; d < delIds.length; d++) {
        const delId = delIds[d];
        const startDelSeq = (DriveSync._delSeq && DriveSync._delSeq[delId]) || 0;
        await DriveSync.call("delete_book", { bookId: delId });
        if (DriveSync.deletedBooks[delId] && ((DriveSync._delSeq && DriveSync._delSeq[delId]) || 0) === startDelSeq) {
          delete DriveSync.deletedBooks[delId];
          DriveSync.persistSyncQueue();
        }
      }
      const booksToUpload = state.books.slice();
      const totalBooks = booksToUpload.length;
      for (let i = 0; i < totalBooks; i++) {
        const b = booksToUpload[i];
        if (!b || (DriveSync.deletedBooks && DriveSync.deletedBooks[String(b.id)]) || !state.books.some(function (x) { return String(x.id) === String(b.id); })) continue;
        if (diag) diag.innerHTML = `正在上載教材 ${i + 1}/${totalBooks}...`;
        if (!b.updatedAt) b.updatedAt = Date.now();
        b.bookRev = (Number(b.bookRev) || 0) + 1;
        const textBundle = await buildTextBookBundle(b);
        await DriveSync.call("save_book", { bookId: b.id, data: textBundle });
        const imgBundle = await buildImageBookBundle(b);
        if (imgBundle) {
          await DriveSync.call("save_book_imgs", { bookId: b.id, data: imgBundle });
        }
        b._imgsSynced = true;
        b._imgsSyncedRev = b.bookRev;
      }
      let remoteRevNow = remoteRev;
      if (delIds.length > 0 || totalBooks > 0) {
        const rechk = await DriveSync.call("load_index");
        const latestIdx = rechk && rechk.data;
        if (latestIdx) {
          const latestVerNum = Number(latestIdx.lastWriterAppVerNum || 0);
          const latestSchema = Number(latestIdx.schemaVersion || 0);
          if ((latestVerNum && latestVerNum > localVerNum) || latestSchema > 6) {
            DriveSync.cloudVersionBlocked = true;
            DriveSync.setStatus("local");
            if (diag) {
              diag.style.background = "var(--rose-soft)";
              diag.style.borderColor = "rgba(249, 24, 128, 0.35)";
              diag.style.color = "var(--text)";
              diag.innerHTML = "已中止覆蓋總目錄：雲端資料由較新版本寫入，請重新整理網頁更新";
            }
            showToast("雲端資料由較新版本寫入，已中止覆蓋總目錄，請重新整理網頁");
            return;
          }
          const latestRev = Number(latestIdx.syncRev || 0);
          if (latestRev > Math.max(remoteRevNow, DriveSync.localBaseRev || 0)) {
            DriveSync.setStatus("local");
            DriveSync.dirtyIndex = true;
            DriveSync.persistSyncQueue();
            showToast("偵測到其他裝置剛寫入較新版本（#" + latestRev + "），已中止覆蓋總目錄，請先下載合併");
            return;
          }
          remoteRevNow = Math.max(remoteRevNow, latestRev);
        }
      }
      state.updatedAt = Date.now();
      const nextRev = Math.max(remoteRevNow, DriveSync.localBaseRev || 0) + 1;
      const idxPayload = buildSettingsIndex();
      idxPayload.syncRev = nextRev;
      await DriveSync.call("save_index", { data: idxPayload });
      DriveSync.setLocalBaseRev(nextRev);
      startDirtyKeys.forEach(function (k) {
        if (DriveSync.dirtyBooks[k] && ((DriveSync._dirtySeq && DriveSync._dirtySeq[k]) || 0) === startDirtySeq[k]) {
          delete DriveSync.dirtyBooks[k];
        }
      });
      const hasMorePending =
        (DriveSync._mutSeq || 0) !== startMutSeq ||
        Object.keys(DriveSync.dirtyBooks || {}).length > 0 ||
        Object.keys(DriveSync.deletedBooks || {}).length > 0;
      DriveSync.hydrated = true;
      DriveSync.dirtyIndex = hasMorePending;
      DriveSync.persistSyncQueue();
      if (!hasMorePending) try { localStorage.removeItem("xstudy_pending_index_sync"); } catch (e) {}
      if (typeof syncDriveReadmeFile === "function") { syncDriveReadmeFile(idxPayload, { silent: true }).catch(function () {}); }
      DriveSync.setStatus(hasMorePending ? "syncing" : "synced");
      if (diag) {
        diag.style.background = "rgba(16, 185, 129, 0.1)";
        diag.style.borderColor = "rgba(16, 185, 129, 0.35)";
        diag.style.color = "var(--text)";
        diag.innerHTML = `全量上載完成（共 ${totalBooks} 本，版本 #${nextRev}）`;
      }
      showToast("已成功上載至 Google 雲端硬碟");
    } catch (err) {
      DriveSync.setStatus("local");
      const errMsg = (err && err.message) || String(err);
      if (diag) {
        diag.style.background = "var(--rose-soft)";
        diag.style.borderColor = "rgba(249, 24, 128, 0.35)";
        diag.style.color = "var(--text)";
        diag.innerHTML = "上載失敗：" + escapeHtml(errMsg);
      }
      showToast("上載失敗：" + errMsg);
    } finally {
      drivePushInFlight = false;
      if (DriveSync.hydrated && !DriveSync.cloudVersionBlocked && (DriveSync.dirtyIndex || Object.keys(DriveSync.dirtyBooks || {}).length || Object.keys(DriveSync.deletedBooks || {}).length)) {
        if (DriveSync.cfg.autoSync) {
          setTimeout(function () { DriveSync.flush(); }, 0);
        } else {
          DriveSync.setStatus("local");
        }
      }
    }
    });
  }

  async function handleDrivePull(opts) {
    const silent = !!(opts && opts.silent);
    if (drivePullInFlight || drivePushInFlight || (DriveSync.inFlight && !(opts && opts._allowDuringFlush))) {
      if (!silent) showToast(drivePullInFlight ? "正在下載中，請稍候..." : "雲端同步進行中，請稍候...");
      return { ok: false, busy: true };
    }
    return runWithBusyButton("drive-pull", {
      btn: opts && opts.btn,
      selector: '[data-action="drive-pull"]',
      busyLabel: "下載中...",
      busyToast: "正在下載中，請稍候...",
      silent: silent
    }, async function () {
    drivePullInFlight = true;
    const diag = document.getElementById("drive-diag-box");
    if (diag && !silent) diag.classList.remove("hidden");
    if (!isGDriveLoggedIn()) {
      drivePullInFlight = false;
      if (diag && !silent) {
        diag.style.background = "var(--rose-soft)";
        diag.style.borderColor = "rgba(249, 24, 128, 0.35)";
        diag.style.color = "var(--text)";
        diag.innerHTML = "未偵測到有效 Google 登入憑證";
      }
      if (!silent) showToast("請先點擊「一鍵登入 Google 同步」");
      return;
    }
    if (diag && !silent) {
      diag.style.background = "var(--surface)";
      diag.style.borderColor = "var(--border-strong)";
      diag.style.color = "var(--text)";
      diag.innerHTML = "正在從雲端下載索引與教材清單...";
    }
    if (!silent) showToast("正在從雲端下載最新教材與進度...");
    DriveSync.setStatus("syncing");
    try {
      const full = await DriveSync.call("load_all", { force: !silent });
      if (full && (full.index || full.books)) {
        const applyRes = await applyRestoredPayload(full.index, full.books, full.legacyChapters, {
          source: silent ? "auto-pull" : "manual-pull",
          snapshotReason: silent ? "背景同步前自動備份" : "手動下載前自動備份",
          fromConflict: !!(opts && opts.fromConflict),
          partialFailure: !!(full && full.partialFailure)
        });
        if (applyRes && applyRes.aborted) {
          DriveSync.hydrated = false;
          DriveSync.setStatus("local");
          if (diag && !silent) diag.innerHTML = "已取消套用，保留本機目前資料";
          return { ok: false, aborted: true };
        }
        const remoteRev = Number((full.index && full.index.syncRev) || 0);
        const sum = full.summary || { updated: Object.keys(full.books || {}).length, skipped: 0 };
        if (full && full.partialFailure) {
          DriveSync.hydrated = false;
          DriveSync.setStatus("local");
          if (diag && !silent) {
            diag.style.background = "var(--rose-soft)";
            diag.style.borderColor = "rgba(249, 24, 128, 0.35)";
            diag.style.color = "var(--text)";
            diag.innerHTML = `部分教材下載失敗（更新 ${sum.updated} 本，略過 ${sum.skipped} 本），已保留待重試狀態`;
          }
          if (!silent) showToast(`部分教材下載失敗，已保留待重試狀態`);
        } else {
          if (remoteRev > 0) DriveSync.setLocalBaseRev(remoteRev);
          DriveSync.hydrated = true;
          DriveSync.setStatus("synced");
          if (diag && !silent) {
            diag.style.background = "rgba(16, 185, 129, 0.1)";
            diag.style.borderColor = "rgba(16, 185, 129, 0.35)";
            diag.style.color = "var(--text)";
            diag.innerHTML = `雲端下載完成：更新 ${sum.updated} 本，略過 ${sum.skipped} 本未變更`;
          }
          if (!silent) showToast(`同步完成：更新 ${sum.updated} 本，略過 ${sum.skipped} 本未變更`);
        }
        renderTimeMachineUI();
        return { ok: true, aborted: false, partialFailure: !!(full && full.partialFailure) };
      } else {
        DriveSync.hydrated = true;
        DriveSync.setStatus("synced");
        if (diag && !silent) {
          diag.style.background = "rgba(16, 185, 129, 0.1)";
          diag.style.borderColor = "rgba(16, 185, 129, 0.35)";
          diag.style.color = "var(--text)";
          diag.innerHTML = "雲端下載完成（雲端尚無儲存的教材記錄）";
        }
        if (!silent) showToast("雲端尚無儲存的教材記錄");
        return { ok: true, aborted: false, partialFailure: false };
      }
    } catch (err) {
      DriveSync.setStatus("local");
      const errMsg = (err && err.message) || String(err);
      if (diag && !silent) {
        diag.style.background = "var(--rose-soft)";
        diag.style.borderColor = "rgba(249, 24, 128, 0.35)";
        diag.style.color = "var(--text)";
        diag.innerHTML = "下載失敗：" + escapeHtml(errMsg);
      }
      if (!silent) showToast("下載失敗：" + errMsg);
      return { ok: false, error: errMsg };
    } finally {
      drivePullInFlight = false;
    }
    });
  }

  let _lastAutoPullTime = 0;

  function touchBookLastRead(bookId, opts) {
    if (!bookId) return;
    const b = (state.books || []).find(function (x) { return String(x.id) === String(bookId); });
    if (!b) return;
    b.lastReadAt = Date.now();
    if (!(opts && opts.skipPersist) && typeof persistIndexOnly === "function") persistIndexOnly();
  }

  async function prewarmLocalPdfForBook(bookId, switchSeq) {
    try {
      const vault = globalThis.XStudy && globalThis.XStudy.pdfVault;
      if (!bookId || !vault || typeof vault.has !== "function" || typeof vault.acquireDoc !== "function") return;
      const exists = await vault.has(bookId);
      if (window.__bookSwitchSeq !== switchSeq || String(state.currentBookId) !== String(bookId)) return;
      if (!exists) {
        if (typeof vault.prefetchFromCloud === "function") {
          const dlRes = await vault.prefetchFromCloud(bookId, getPdfVaultCloudDeps());
          if (!dlRes || !dlRes.ok) return;
          if (window.__bookSwitchSeq !== switchSeq || String(state.currentBookId) !== String(bookId)) return;
          const doc = await vault.acquireDoc(bookId, ensurePdfJs);
          if (doc && Number(doc.numPages) > 0 && typeof vault.getMeta === "function" && typeof vault.updateMeta === "function") {
            const m = await vault.getMeta(bookId);
            if (m && !m.pageCount) {
              await vault.updateMeta(bookId, { pageCount: Number(doc.numPages) });
              refreshChapterMgrPdfStatusUI(bookId);
            }
          }
          if (globalThis.XStudy && globalThis.XStudy.lightbox && typeof globalThis.XStudy.lightbox.retryVectorRender === "function") {
            globalThis.XStudy.lightbox.retryVectorRender();
          }
        }
        return;
      }
      const localDoc = await vault.acquireDoc(bookId, ensurePdfJs);
      if (localDoc && Number(localDoc.numPages) > 0 && typeof vault.getMeta === "function" && typeof vault.updateMeta === "function") {
        const lm = await vault.getMeta(bookId);
        if (lm && !lm.pageCount) {
          await vault.updateMeta(bookId, { pageCount: Number(localDoc.numPages) });
          refreshChapterMgrPdfStatusUI(bookId);
        }
      }
    } catch (e) {
      console.error("[PdfVault] 預熱失敗:", e);
    }
  }

  async function openBookById(bookId) {
    if (!bookId) return;
    const mySeq = (window.__bookSwitchSeq = (Number(window.__bookSwitchSeq) || 0) + 1);
    if (globalThis.XStudy && globalThis.XStudy.runtime) {
      globalThis.XStudy.runtime.resetOnBookSwitch();
    }
    window.__bookSwitchSeq = mySeq;
    const pv = globalThis.XStudy && globalThis.XStudy.pdfVault;
    if (pv) {
      if (typeof pv.abortDownload === "function" && typeof pv.isDownloading === "function" && pv.isDownloading() && !pv.isDownloading(bookId)) {
        pv.abortDownload();
      }
      if (typeof pv.getActiveBookId === "function" && typeof pv.releaseDoc === "function") {
        const prevPdfBookId = pv.getActiveBookId();
        if (prevPdfBookId && prevPdfBookId !== String(bookId)) {
          pv.releaseDoc(true);
        }
      }
    }
    state.currentBookId = bookId;
    selectDefaultChapterForCurrentBook();
    state.activeTab = "recommend";
    syncActiveChapterReadingState(state.currentBookId, state.selectedChapterIdx);
    touchBookLastRead(bookId);
    if (typeof syncTabActiveUI === "function") syncTabActiveUI();
    if (typeof closeCustomDialog === "function") closeCustomDialog();
    closeModal("library-modal");
    renderChapterBar();
    updateHeader();
    if (typeof ensureChapter === "function" && state.selectedChapterIdx >= 0) {
      await ensureChapter(bookId, state.selectedChapterIdx);
    }
    if (window.__bookSwitchSeq !== mySeq || String(state.currentBookId) !== String(bookId)) {
      return;
    }
    renderFeed(true);
    prewarmLocalPdfForBook(bookId, mySeq);
  }

  function resolveBookPageLabel(book, pdfPage) {
    const fn = globalThis.XStudy && globalThis.XStudy.pdfSplit && globalThis.XStudy.pdfSplit.resolveBookPageLabel;
    return typeof fn === "function" ? fn(book, pdfPage) : "";
  }
  function formatBookPage(book, pdfPage) {
    const fn = globalThis.XStudy && globalThis.XStudy.pdfSplit && globalThis.XStudy.pdfSplit.formatBookPage;
    return typeof fn === "function" ? fn(book, pdfPage) : "";
  }
  function formatBookPageRange(book, startP, endP) {
    const fn = globalThis.XStudy && globalThis.XStudy.pdfSplit && globalThis.XStudy.pdfSplit.formatBookPageRange;
    return typeof fn === "function" ? fn(book, startP, endP) : "";
  }
  function setBookPageOffset(bookId, offsetOrNull) {
    const b = (state.books || []).find(function (x) { return String(x.id) === String(bookId); });
    if (!b) return;
    if (offsetOrNull === null || offsetOrNull === undefined || isNaN(Number(offsetOrNull))) {
      delete b.pageOffset;
      showToast("已清除手動書本頁碼偏移", { force: true });
    } else {
      b.pageOffset = Math.round(Number(offsetOrNull));
      showToast("已套用書本頁碼偏移（PDF 第 1 頁 = p." + (1 + b.pageOffset) + "）", { force: true });
    }
    if (typeof persistIndexOnly === "function") persistIndexOnly();
    if (typeof updateHeader === "function") updateHeader();
    if (state.activeTab === "chapters" && typeof renderChaptersTab === "function") renderChaptersTab();
  }

  function openLightbox(postId, imgGuide, fallbackSrc, triggerBtn, pageNum) {
    return globalThis.XStudy.lightbox.openLightbox(postId, imgGuide, fallbackSrc, triggerBtn, pageNum, {
      getPostsForCurrentBook: getPostsForCurrentBook,
      getChapterCache: function () { return chapterCache; },
      getPostImage: getPostImage,
      getPostImages: getPostImages,
      setCurrentLightboxPostId: function (id) { currentLightboxPostId = id; },
      closeModal: closeModal,
      openModal: openModal,
      renderHighlightText: renderHighlightText,
      splitImgGuide: splitImgGuide,
      formatBookPage: function (pg) { return formatBookPage(getCurrentBook(), pg); },
      getCurrentBook: getCurrentBook,
      ensurePdfJs: ensurePdfJs,
      pdfVault: globalThis.XStudy && globalThis.XStudy.pdfVault,
    });
  }

  function toggleLightboxGuide() {
    return globalThis.XStudy.lightbox.toggleLightboxGuide();
  }

  function openQuizModal(postId) {
    return globalThis.XStudy.quizReels.openQuizModal(postId, getQuizReelsDeps());
  }

  function parseAnswerIndex(ansRaw) {
    return globalThis.XStudy.quizReels.parseAnswerIndex(ansRaw);
  }

  function handleQuizAnswer(postId, qi, oi, btn) {
    return globalThis.XStudy.quizReels.handleQuizAnswer(postId, qi, oi, btn, getQuizReelsDeps());
  }

  function renderMaskedKeywords(text) {
    return escapeHtml(text).replace(
      /(\*\*[^*]+\*\*)|(「[^」]+」)|(《[^》]+》)|([A-Za-z0-9_]{3,})/g,
      function (match) {
        return (
          '<span style="background:var(--text); color:transparent; border-radius:4px; padding:0 3px; cursor:pointer;" onclick="this.style.color=\'var(--bg)\'">' +
          match +
          "</span>"
        );
      },
    );
  }

  function toggleMask() {
    state.maskKeywords = !state.maskKeywords;
    persistIndexOnly();
    const toggle = document.getElementById("set-mask-toggle");
    if (toggle) toggle.checked = state.maskKeywords;
    const _sy = window.scrollY;
    renderFeed(true);
    window.scrollTo(0, _sy);
    showToast(
      state.maskKeywords ? "已開啟塗黑關鍵字模式" : "已關閉塗黑遮蔽",
    );
  }

  function toggleTheme() {
    state.darkMode = !state.darkMode;
    applyTheme();
    persistIndexOnly();
  }

  function updateReelsModalUI() {
    return globalThis.XStudy.quizReels.updateReelsModalUI(getQuizReelsDeps());
  }

  function setPushMode(mode) {
    return globalThis.XStudy.quizReels.setPushMode(mode, getQuizReelsDeps());
  }

  function setPushFreq(freq) {
    return globalThis.XStudy.quizReels.setPushFreq(freq, getQuizReelsDeps());
  }

  function handleReelsAnswer(btn) {
    return globalThis.XStudy.quizReels.handleReelsAnswer(btn, getQuizReelsDeps());
  }

  function openProgressModal() {
    const book = getCurrentBook();
    const body = document.getElementById("progress-modal-body");
    if (!book || !body) {
      showToast("目前沒有可用的教材");
      return;
    }
    const totalCh = Array.isArray(book.chapters) ? book.chapters.length : 0;
    const rawCurPos = findChapterPosByIdx(book, state.selectedChapterIdx);
    const curPos = rawCurPos >= 0 ? rawCurPos : 0;
    const pct = totalCh > 0 ? Math.min(100, Math.max(0, ((curPos + 1) / totalCh) * 100)) : 0;

    let listHtml = "";
    if (totalCh > 0) {
      listHtml = book.chapters.map(function (ch, idx) {
        const cIdx = getChapterIdx(ch, idx);
        const isCurrent = state.selectedChapterIdx >= 0 && Number(state.selectedChapterIdx) === cIdx;
        const k = chKey(book.id, cIdx);
        const st = (state.chapterStats && state.chapterStats[k]) || {};
        const rounds = st.rounds || 0;
        const cache = chapterCache[k];
        const isReady = ch.status === "ready" || (cache && cache.posts && cache.posts.length > 0);
        const statText = rounds > 0 ? "已滑 " + rounds + " 輪" : (isReady ? "已生成" : "");
        return [
          '<div class="progress-item ' + (isCurrent ? "active-progress" : "") + '" data-action="jump-progress-chapter" data-book-id="' + escapeHtml(book.id) + '" data-ch="' + cIdx + '" style="display:flex; align-items:center; justify-content:space-between; padding:10px 14px; border-bottom:1px solid var(--border); cursor:pointer; background:' + (isCurrent ? 'var(--xblue-soft)' : 'transparent') + '; border-left:' + (isCurrent ? '4px solid var(--xblue)' : '4px solid transparent') + '; transition:background 0.15s ease;">',
          '  <div style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">',
          '    <span style="font-weight:800; font-size:13px; color:var(--text); white-space:nowrap;">第 ' + (idx + 1) + ' 章</span>',
          '    <span style="font-size:13px; color:var(--text-2); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + escapeHtml(ch.title || '第 ' + (idx + 1) + ' 章') + '</span>',
          '  </div>',
          '  <div style="font-size:12px; font-weight:700; color:var(--text-muted); margin-left:8px; white-space:nowrap;">',
          isReady ? (statText || '可閱讀') : '<span style="color:var(--text-muted); opacity:0.7;">未生成</span>',
          '  </div>',
          '</div>'
        ].join("");
      }).join("");
    }

    body.innerHTML = [
      '<div style="display:flex; flex-direction:column; gap:12px;">',
      '  <div style="display:flex; justify-content:space-between; align-items:center; font-size:13.5px; font-weight:800;">',
      '    <span>閱讀進度</span>',
      '    <span>第 ' + (totalCh > 0 ? (curPos + 1) : 0) + ' / ' + totalCh + ' 章</span>',
      '  </div>',
      '  <div style="width:100%; height:6px; background:var(--surface-2); border-radius:3px; overflow:hidden;">',
      '    <div style="width:' + pct + '%; height:100%; background:var(--xblue); border-radius:3px; transition:width 0.3s ease;"></div>',
      '  </div>',
      '  <div style="max-height:360px; overflow-y:auto; border:1px solid var(--border); border-radius:12px; background:var(--surface);">',
      listHtml || '<div style="padding:20px; text-align:center; color:var(--text-muted);">無章節資料</div>',
      '  </div>',
      '</div>'
    ].join("");
    openModal("progress-modal");

    setTimeout(function () {
      const activeItem = body.querySelector('.active-progress');
      if (activeItem) {
        activeItem.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 100);
  }
  window.openProgressModal = openProgressModal;

  function openProfileModal() {
    const body = document.getElementById("profile-body");
    if (!body) return;
    const p = state.profile || {};
    const accuracy = state.totalAnswered
      ? Math.round((state.totalCorrect / state.totalAnswered) * 100)
      : 0;
    const mastered = Object.keys(state.quizResults || {}).filter(function (k) {
      return state.quizResults[k] && state.quizResults[k].passed;
    }).length;

    body.innerHTML = [
      '<div class="step-card" style="text-align:center; padding:20px;">',
      '  <div class="avatar" style="width:64px; height:64px; font-size:36px; margin:0 auto 10px;">' +
        sanitizeAvatar(p.avatar || "🦊", "me") +
        "</div>",
      '  <div style="font-size:18px; font-weight:800;">' +
        escapeHtml(p.name || "林羿帆") +
        "</div>",
      '  <div style="font-size:13px; color:var(--text-muted);">' +
        escapeHtml(p.handle || "@yifan_dent") +
        "</div>",
      '  <div style="font-size:13px; color:var(--text-2); margin-top:8px;">' +
        escapeHtml(p.bio || "把滑推特的時間拿來刷期末共筆 🔥") +
        "</div>",
      '  <div class="grid-2" style="margin-top:16px;">',
      '    <div style="padding:10px; background:var(--surface); border-radius:12px; border:1px solid var(--border-strong);">',
      '      <div style="font-size:20px; font-weight:800; color:var(--xblue);">' +
        mastered +
        "</div>",
      '      <div style="font-size:11.5px; color:var(--text-muted);">已掌握重點</div>',
      "    </div>",
      '    <div style="padding:10px; background:var(--surface); border-radius:12px; border:1px solid var(--border-strong);">',
      '      <div style="font-size:20px; font-weight:800; color:var(--emerald);">' +
        accuracy +
        "%</div>",
      '      <div style="font-size:11.5px; color:var(--text-muted);">答題正確率</div>',
      "    </div>",
      "  </div>",
      '  <div class="grid-2" style="margin-top:8px;">',
      '    <div style="padding:10px; background:var(--surface); border-radius:12px; border:1px solid var(--border-strong);">',
      '      <div style="font-size:20px; font-weight:800; color:var(--amber);">' +
        (state.maxCombo || 0) +
        "</div>",
      '      <div style="font-size:11.5px; color:var(--text-muted);">最高連續 Combo</div>',
      "    </div>",
      '    <div style="padding:10px; background:var(--surface); border-radius:12px; border:1px solid var(--border-strong);">',
      '      <div style="font-size:20px; font-weight:800; color:var(--xblue);">' +
        state.books.length +
        "</div>",
      '      <div style="font-size:11.5px; color:var(--text-muted);">已加入教材書目</div>',
      "    </div>",
      "  </div>",
      '  <button class="btn btn-primary btn-full" data-action="open-edit-profile" type="button" style="margin-top:14px;">編輯個人資料</button>',
      "</div>",
    ].join("");

    openModal("profile-modal");
  }

  function prefillEditProfile() {
    const p = state.profile || {};
    const av = document.getElementById("ep-avatar");
    const goal = document.getElementById("ep-goal");
    const name = document.getElementById("ep-name");
    const handle = document.getElementById("ep-handle");
    const bio = document.getElementById("ep-bio");
    if (av) av.value = p.avatar || "🦊";
    if (goal) goal.value = String(p.dailyGoal || 20);
    if (name) name.value = p.name || "林羿帆";
    if (handle) handle.value = p.handle || "@yifan_dent";
    if (bio) bio.value = p.bio || "把滑推特的時間拿來刷期末共筆 🔥";
  }

  function saveProfile() {
    const av = document.getElementById("ep-avatar");
    const goal = document.getElementById("ep-goal");
    const name = document.getElementById("ep-name");
    const handle = document.getElementById("ep-handle");
    const bio = document.getElementById("ep-bio");

    state.profile = {
      avatar: (av && av.value.trim()) || "🦊",
      dailyGoal: parseInt((goal && goal.value) || "20", 10),
      name: (name && name.value.trim()) || "林羿帆",
      handle: (handle && handle.value.trim()) || "@yifan_dent",
      bio: (bio && bio.value.trim()) || "把滑推特的時間拿來刷期末共筆 🔥",
      updatedAt: Date.now(),
    };

    persistIndexOnly();
    updateHeader();
    updateDrawerInfo();
    closeModal("edit-profile-modal");
    openProfileModal();
    showToast("個人資料已更新！");
  }

  let selfTestInFlight = false;

  async function runSelfTest(btn) {
    if (selfTestInFlight) return;
    selfTestInFlight = true;
    if (btn) {
      btn.disabled = true;
      btn.dataset.loading = "1";
    }

    const rep = document.getElementById("selftest-report");
    if (!rep) {
      selfTestInFlight = false;
      if (btn) { btn.disabled = false; btn.dataset.loading = ""; }
      return;
    }
    rep.classList.remove("hidden");
    rep.innerHTML = "正在執行系統實戰診斷，請稍候...";

    const logs = [];
    const addResult = function (title, ok, detail) {
      const color = ok ? "var(--emerald)" : "var(--rose)";
      const tag = ok ? "[PASS]" : "[FAIL]";
      logs.push(
        '<div><b style="color:' + color + ';">' + tag + "</b> <b>" +
          escapeHtml(title) +
          "</b>：" +
          escapeHtml(detail) +
          "</div>",
      );
    };

    // ①【版本與本機狀態】
    let lsOk = false;
    try {
      localStorage.setItem("xstudy_test_probe", "1");
      localStorage.removeItem("xstudy_test_probe");
      lsOk = true;
    } catch (e) {
      lsOk = false;
    }
    const ver = typeof APP_VER !== "undefined" ? APP_VER : "unknown";
    const bookCount = (state && Array.isArray(state.books)) ? state.books.length : 0;
    if (lsOk) {
      addResult("① 版本與本機狀態", true, `版本 ${ver}，本機已載入 ${bookCount} 本教材，localStorage 讀寫正常`);
    } else {
      addResult("① 版本與本機狀態", false, `版本 ${ver}，本機已載入 ${bookCount} 本教材，localStorage 讀寫失敗`);
    }

    // ②【Google Drive API v3 連線】
    if (!isGDriveLoggedIn()) {
      addResult("② Google Drive API v3 連線", false, "尚未登入 Google（僅本機模式）");
    } else {
      try {
        const pingRes = await DriveSync.call("ping");
        if (pingRes && pingRes.ok) {
          addResult("② Google Drive API v3 連線", true, "Drive API v3 連線正常");
        } else {
          addResult("② Google Drive API v3 連線", false, "連線回應異常");
        }
      } catch (err) {
        addResult("② Google Drive API v3 連線", false, err.message || String(err));
      }
    }

    // ③【Gemini API Key（零 Token 驗證）】
    const apiKey = getEffectiveApiKey();
    if (!apiKey.trim()) {
      addResult("③ Gemini API Key 驗證", false, "尚未設定 API Key");
    } else {
      try {
        const url = "https://generativelanguage.googleapis.com/v1beta/models?key=" + encodeURIComponent(apiKey.trim());
        const keyRes = await fetch(url);
        if (keyRes.ok) {
          addResult("③ Gemini API Key 驗證", true, "API Key 有效");
        } else {
          const errBody = await keyRes.text();
          addResult("③ Gemini API Key 驗證", false, `HTTP ${keyRes.status}: ${errBody.slice(0, 150)}`);
        }
      } catch (keyErr) {
        addResult("③ Gemini API Key 驗證", false, keyErr.message || String(keyErr));
      }
    }

    // ④【近期錯誤紀錄】
    const sysErrLogs = (window._xstudyLogs || []).filter(function (l) {
      return l.type === "error" || l.type === "unhandledrejection" || l.type === "console.error" || l.type === "toast.error";
    });
    const genErrs = Array.isArray(genErrorLogs) ? genErrorLogs : [];
    const totalErrCount = sysErrLogs.length + genErrs.length;
    if (totalErrCount === 0) {
      addResult("④ 近期錯誤紀錄", true, "無未處理錯誤");
    } else {
      const latestSys = sysErrLogs.length ? sysErrLogs[sysErrLogs.length - 1].message : "";
      const latestGen = genErrs.length ? (genErrs[genErrs.length - 1].message || genErrs[genErrs.length - 1].error || "") : "";
      const sample = (latestSys || latestGen || "").slice(0, 60);
      addResult("④ 近期錯誤紀錄", false, `系統／業務 ${sysErrLogs.length} 筆、生成 ${genErrs.length} 筆（最近：${sample}），建議複製除錯報告`);
    }

    rep.innerHTML = [
      '<div style="font-weight:800; font-size:13px; color:var(--text); margin-bottom:6px;">系統實戰診斷報告（執行完成於 ' +
        new Date().toLocaleTimeString() +
        "）：</div>",
      logs.join(""),
      '<div style="font-size:11.5px; color:var(--text-muted); margin-top:6px;">診斷完畢，請依上述結果調整設定。</div>',
    ].join("");

    selfTestInFlight = false;
    if (btn) {
      btn.disabled = false;
      btn.dataset.loading = "";
    }
  }

  function downloadHtmlFile() {
    const html = "<!DOCTYPE html>\n" + document.documentElement.outerHTML;
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "X-Study_v6.0.html";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showToast("已成功下載獨立單檔 HTML (X-Study_v6.0.html)");
  }

  async function archiveHtmlToDrive(btn) {
    if (!isGDriveLoggedIn()) {
      showToast("請先點擊「一鍵登入 Google 同步」");
      return;
    }
    return runWithBusyButton("archive-html-drive", {
      btn: btn,
      selector: '[data-action="archive-html-drive"]',
      busyLabel: "封存上傳中...",
      busyToast: "正在封存 HTML 至雲端，請稍候..."
    }, async function () {
      showToast("正在將當前版本 HTML 封存至雲端 Versions 資料夾...");
      try {
        const html = "<!DOCTYPE html>\n" + document.documentElement.outerHTML;
        await DriveSync.call("archive_html", {
          fileName: "X-Study_v6.0.html",
          htmlContent: html,
        });
        showToast("已成功封存本版 HTML 至 Google 雲端硬碟 Versions 資料夾！");
        return { ok: true };
      } catch (err) {
        showToast("雲端封存失敗：" + err.message);
        return { ok: false, error: err && err.message };
      }
    });
  }

  async function exportJsonFull(btn) {
    return runWithBusyButton("export-json-full", {
      btn: btn,
      selector: '[data-action="export-json-full"]',
      busyLabel: "打包完整備份中...",
      busyToast: "正在打包完整備份，請稍候..."
    }, async function () {
      showToast("正在打包包含高畫質圖表的完整備份...");
      try {
        const booksData = {};
        for (let i = 0; i < state.books.length; i++) {
          const b = state.books[i];
          booksData[b.id] = await buildBookBundle(b);
        }
        const payload = {
          schemaVersion: 6,
          exportedAt: Date.now(),
          index: buildSettingsIndex(),
          books: booksData,
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], {
          type: "application/json;charset=utf-8",
        });
        const objUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = objUrl;
        a.download =
          "xstudy_full_backup_" + new Date().toISOString().slice(0, 10) + ".json";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        if (typeof URL !== "undefined" && URL.revokeObjectURL) {
          setTimeout(function () { try { URL.revokeObjectURL(objUrl); } catch (e) {} }, 10000);
        }
        showToast("已成功匯出含圖完整備份檔！");
        return { ok: true };
      } catch (err) {
        showToast("匯出完整備份失敗：" + ((err && err.message) || String(err)));
        return { ok: false, error: err && err.message };
      }
    });
  }

  async function exportJsonLite(btn) {
    return runWithBusyButton("export-json-lite", {
      btn: btn,
      selector: '[data-action="export-json-lite"]',
      busyLabel: "打包輕量備份中...",
      busyToast: "正在打包輕量備份，請稍候..."
    }, async function () {
      showToast("正在打包純文字輕量備份...");
      try {
        const booksData = {};
        for (let i = 0; i < state.books.length; i++) {
          const b = state.books[i];
          const bundle = await buildBookBundle(b);
          const cleanChs = {};
          Object.keys(bundle.chaptersData || {}).forEach(function (k) {
            const c = bundle.chaptersData[k];
            cleanChs[k] = Object.assign({}, c, { pageImages: {} });
          });
          booksData[b.id] = { meta: b, chaptersData: cleanChs };
        }
        const payload = {
          schemaVersion: 6,
          exportedAt: Date.now(),
          index: buildSettingsIndex(),
          books: booksData,
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], {
          type: "application/json;charset=utf-8",
        });
        const objUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = objUrl;
        a.download =
          "xstudy_lite_backup_" + new Date().toISOString().slice(0, 10) + ".json";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        if (typeof URL !== "undefined" && URL.revokeObjectURL) {
          setTimeout(function () { try { URL.revokeObjectURL(objUrl); } catch (e) {} }, 10000);
        }
        showToast("已成功匯出純文字輕量備份檔！");
        return { ok: true };
      } catch (err) {
        showToast("匯出輕量備份失敗：" + ((err && err.message) || String(err)));
        return { ok: false, error: err && err.message };
      }
    });
  }

  function handleImportJsonFile(file) {
    if (!file) return;
    return runWithBusyButton("import-json", {
      selector: '[data-action="trigger-import-json"]',
      busyLabel: "匯入還原中...",
      busyToast: "正在匯入備份檔，請稍候..."
    }, function () {
      return new Promise(function (resolve) {
        const reader = new FileReader();
        reader.onload = async function (e) {
          try {
            const data = JSON.parse(e.target.result);
            if (!data) throw new Error("檔案內容為空");
            await applyRestoredPayload(
              data.index || data,
              data.books,
              data.legacyChapters,
            );
            showToast("JSON 備份檔已成功還原！");
            resolve({ ok: true });
          } catch (err) {
            showToast("匯入失敗：" + ((err && err.message) || String(err)));
            resolve({ ok: false, error: err && err.message });
          }
        };
        reader.onerror = function () {
          showToast("讀取備份檔失敗");
          resolve({ ok: false, error: "read_error" });
        };
        reader.readAsText(file);
      });
    });
  }

  function openResetDialog() {
    openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800; color:var(--rose);">重置本機快取確認</div>',
        '<div style="font-size:12.5px; color:var(--text-muted); line-height:1.6;">確定要清除本機瀏覽器中的快取與進度嗎？<br><b>你的 Google 雲端硬碟教材不會受到任何影響</b>，隨時可以重新拉取。</div>',
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-danger" data-action="confirm-reset-all" type="button">確定清除重置</button>',
        "</div>",
      ].join(""),
    );
  }

  async function confirmResetAll() {
    closeCustomDialog();
    window.__xstudyResetting = true;
    try {
      if (globalThis.XStudy && globalThis.XStudy.runtime) {
        globalThis.XStudy.runtime.resetAllTransient({ preserveResetting: true });
      }
      if (typeof stopAllGeneration === "function") stopAllGeneration();
      if (typeof abortActiveResplit === "function") abortActiveResplit();
      if (typeof abortActiveCoverageAudit === "function") abortActiveCoverageAudit();
      coverageTaskQueue = [];
      if (_readingAnchorScrollTimer) { clearTimeout(_readingAnchorScrollTimer); _readingAnchorScrollTimer = null; }
      if (_readingSyncTimer) { clearTimeout(_readingSyncTimer); _readingSyncTimer = null; }
      if (typeof DriveSync !== "undefined" && DriveSync.debounceTimer) {
        clearTimeout(DriveSync.debounceTimer);
        DriveSync.debounceTimer = null;
      }
    } catch (e) {}
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (
          k &&
          (k.startsWith("xstudy_") ||
            k === "gasUrl" ||
            k === "gasSecret" ||
            k === "gasFolder" ||
            k === "gasAutoSync" ||
            k === "gasClientId")
        )
          keys.push(k);
      }
      keys.forEach(function (k) {
        localStorage.removeItem(k);
      });
    } catch (e) {}
    try {
      if (PersistentDB && typeof PersistentDB.clearAll === "function") {
        await PersistentDB.clearAll();
      }
    } catch (e) {
      console.error("[DB] 清空本機資料庫失敗:", e);
    }
    try {
      if (globalThis.XStudy && globalThis.XStudy.pdfVault && typeof globalThis.XStudy.pdfVault.clearAll === "function") {
        await globalThis.XStudy.pdfVault.clearAll();
      }
    } catch (e) {
      console.error("[PdfVault] 重置清空原 PDF 快取失敗:", e);
    }
    showToast("本機快取已清空，正在重整...");
    setTimeout(function () {
      window.location.reload();
    }, 600);
  }

  function startRandomQuiz() {
    return globalThis.XStudy.quizReels.startRandomQuiz(getQuizReelsDeps());
  }

  function startSmartFillerQuiz() {
    return globalThis.XStudy.quizReels.startSmartFillerQuiz(getQuizReelsDeps());
  }
  window.startSmartFillerQuiz = startSmartFillerQuiz;

  function findRecommendedReadyChapters(excludeBookId, excludeChIdx, limit) {
    limit = limit || 2;
    let list = [];
    if (!state.books) return list;

    state.books.forEach(function (b) {
      if (!b.chapters) return;
      const isSameBook = String(b.id) === String(excludeBookId);
      b.chapters.forEach(function (ch, idx) {
        const cIdx = ch.index !== undefined && ch.index !== null ? Number(ch.index) : (ch.idx !== undefined && ch.idx !== null ? Number(ch.idx) : idx);
        if (isSameBook && Number(cIdx) === Number(excludeChIdx)) return;

        const k = chKey(b.id, cIdx);
        const cache = chapterCache[k];
        const isReady = (cache && Array.isArray(cache.posts) && cache.posts.length > 0) || (ch.postCount > 0) || (ch.generated === true);
        if (!isReady) return;

        const rounds = (state.chapterStats && state.chapterStats[k] && state.chapterStats[k].rounds) || 0;
        const chTitle = ch.title || ("第 " + (cIdx + 1) + " 章");
        list.push({
          bookId: b.id,
          chIdx: cIdx,
          bookTitle: b.title || b.id,
          chTitle: chTitle,
          isSameBook: isSameBook,
          rounds: rounds
        });
      });
    });

    list.sort(function (a, b) {
      if (a.isSameBook !== b.isSameBook) {
        return a.isSameBook ? -1 : 1;
      }
      if (a.rounds !== b.rounds) {
        return a.rounds - b.rounds;
      }
      return 0;
    });

    return list.slice(0, limit);
  }
  window.findRecommendedReadyChapters = findRecommendedReadyChapters;

  async function jumpToBookChapter(bookId, chIdx) {
    if (typeof captureCurrentReadingAnchor === "function") {
      captureCurrentReadingAnchor();
    }
    state.currentBookId = bookId;
    state.activeTab = "recommend";
    state.selectedChapterIdx = Number(chIdx);
    syncActiveChapterReadingState(bookId, Number(chIdx));
    touchBookLastRead(bookId, { skipPersist: true });
    if (typeof ensureChapter === "function") {
      await ensureChapter(bookId, Number(chIdx));
    }
    if (typeof persistIndexOnly === "function") {
      persistIndexOnly();
    }
    if (typeof renderChapterBar === "function") {
      renderChapterBar();
    }
    if (typeof renderFeed === "function") {
      renderFeed(true);
    }
    if (typeof updateHeader === "function") {
      updateHeader();
    }
  }
  window.jumpToBookChapter = jumpToBookChapter;

  window.jumpToPendingReturnTarget = async function () {
    if (!pendingReturnTarget) return;
    const t = pendingReturnTarget;
    pendingReturnTarget = null;
    waitingAutoAppendTarget = null;
    if (window._waitingEtaTimer) {
      clearInterval(window._waitingEtaTimer);
      window._waitingEtaTimer = null;
    }
    await jumpToBookChapter(t.bookId, t.chIdx);
    showToast("已手動返回「" + t.bookTitle + " - " + t.chTitle + "」");
  };

  window.renderWaitingSentinelCard = function (book, nextIdx) {
    const sentinel = document.getElementById("scroll-sentinel");
    if (!sentinel) return;
    if (window._waitingEtaTimer) {
      clearInterval(window._waitingEtaTimer);
      window._waitingEtaTimer = null;
    }

    const nextCh = findChapterByIdx(book, nextIdx);
    const chTitle = nextCh ? (nextCh.title || ("第 " + (Number(nextIdx) + 1) + " 章")) : ("第 " + (Number(nextIdx) + 1) + " 章");
    const waitInfo = typeof estimateWaitForTarget === "function" ? estimateWaitForTarget(book.id, nextIdx) : { remainingMs: 30000 };
    const recs = findRecommendedReadyChapters(book.id, nextIdx, 2);

    sentinel.style.display = "";
    sentinel.classList.remove("hidden");
    sentinel.style.cursor = "default";
    sentinel.title = "";

    let btnsHtml = '<button class="waiting-chip-btn" data-action="waiting-smart-quiz">趁空檔刷題</button>';
    recs.forEach(function (r) {
      const btnLabel = r.isSameBook ? ("先看：" + r.chTitle) : ("先看：" + r.bookTitle + " ・ " + r.chTitle);
      btnsHtml += '<button class="waiting-chip-btn" data-action="waiting-goto-filler" data-book-id="' + r.bookId + '" data-ch="' + r.chIdx + '" data-wait-book-id="' + book.id + '" data-wait-ch="' + nextIdx + '" data-book-title="' + escapeHtml(book.title || book.id) + '" data-ch-title="' + escapeHtml(chTitle) + '">' + escapeHtml(btnLabel) + '</button>';
    });

    function buildWaitingEtaLabel(w) {
      if (!w) return "計算預估時間中...";
      if (w.isGeneratingTarget && activeGenFirstPostEmitted) {
        return w.fullRemainingMs > 2000
          ? ("第 1 篇已出，整章預計還需 " + formatDurationShort(w.fullRemainingMs))
          : "第 1 篇已出，持續收尾剩餘貼文...";
      }
      if (w.isGeneratingTarget && w.isOverEstimate) {
        const elSec = Math.max(1, Math.floor((w.elapsedMs || 0) / 1000));
        return "生成較久，持續處理中（已耗時 " + elSec + "s）";
      }
      if (w.isGeneratingTarget && w.fullRemainingMs > 2000) {
        return "整章預計還需 " + formatDurationShort(w.fullRemainingMs);
      }
      return "預計 " + (typeof formatEtaText === "function" ? formatEtaText(w) : "稍後") + " 後可閱讀";
    }
    let initialEta = buildWaitingEtaLabel(waitInfo);

    sentinel.innerHTML = [
      '<div class="waiting-card">',
      '  <div class="waiting-card-head">',
      '    <span style="font-size:13.5px; font-weight:700; color:var(--text);">下一章準備中 ・ ' + escapeHtml(chTitle) + '</span>',
      '    <span id="waiting-eta-text" class="waiting-eta-pill">' + initialEta + '</span>',
      '  </div>',
      '  <div class="waiting-actions">',
      btnsHtml,
      '  </div>',
      '</div>'
    ].join("");

    window._waitingEtaTimer = setInterval(function () {
      const etaEl = document.getElementById("waiting-eta-text");
      if (!etaEl || !document.body.contains(etaEl) || !waitingAutoAppendTarget) {
        clearInterval(window._waitingEtaTimer);
        window._waitingEtaTimer = null;
        return;
      }
      const w = typeof estimateWaitForTarget === "function" ? estimateWaitForTarget(book.id, nextIdx) : { remainingMs: 0 };
      etaEl.textContent = buildWaitingEtaLabel(w);
    }, 1000);
  };

  function extractOfflineThread(post, chData, chTitle) {
    const existing = [
      post.text || "",
      (post.quote && post.quote.text) || "",
    ].concat(
      (post.threads || []).map(function (t) {
        return t.text || "";
      }),
    );

    function alreadyHas(snippet) {
      if (!snippet || snippet.length < 8) return true;
      const needle = snippet.replace(/[^\w\u4e00-\u9fa5]/g, "");
      if (!needle || needle.length < 8) return true;
      for (let i = 0; i < existing.length; i++) {
        const haystack = existing[i].replace(/[^\w\u4e00-\u9fa5]/g, "");
        if (haystack.indexOf(needle) !== -1 || needle.indexOf(haystack) !== -1)
          return true;
      }
      return false;
    }

    // 候選 1：章節原文 rawText 中的具體段落或句群
    const raw = (chData && chData.rawText) || "";
    if (raw) {
      const cleaned = raw.replace(/^===.*===\s*$/gm, "").trim();
      const paras = cleaned
        .split(/\n\s*\n|\n/)
        .map(function (s) {
          return s.trim();
        })
        .filter(function (s) {
          return s.length >= 25 && !/^===/.test(s) && !/^\d+$/.test(s);
        });

      for (let i = 0; i < paras.length; i++) {
        const pText = paras[i];
        if (!alreadyHas(pText)) {
          return {
            author: "教材原文精解",
            avatar: "📖",
            text: "【章節核心原文字句・深度閱讀】\n" + pText,
          };
        }
      }

      const sentences = cleaned.split(/([。！？\n]+)/).filter(function (s) {
        return s.trim().length >= 20;
      });
      for (let j = 0; j < sentences.length; j++) {
        const sText = sentences[j].trim();
        if (!alreadyHas(sText)) {
          return {
            author: "教材關鍵原文字句",
            avatar: "📝",
            text: "【章節原文字句・延伸考點】\n" + sText + "。",
          };
        }
      }
    }

    // 候選 2：本貼文相關測驗中的詳解（若尚未出現在主貼文）
    if (Array.isArray(post.quizzes)) {
      for (let i = 0; i < post.quizzes.length; i++) {
        const q = post.quizzes[i];
        if (q && q.exp && !alreadyHas(q.exp)) {
          return {
            author: "考點機制詳解",
            avatar: "🔍",
            text:
              "【命題陷阱與觀念解析】\n" +
              q.exp +
              (q.q ? "\n\n💡 對應考點：「" + q.q + "」" : ""),
          };
        }
      }
    }

    // 候選 3：本章其他貼文中的精選測驗解析或重要引文
    if (chData && Array.isArray(chData.posts)) {
      for (let i = 0; i < chData.posts.length; i++) {
        const other = chData.posts[i];
        if (other.id === post.id) continue;
        if (Array.isArray(other.quizzes)) {
          for (let j = 0; j < other.quizzes.length; j++) {
            const q = other.quizzes[j];
            if (q && q.exp && !alreadyHas(q.exp)) {
              return {
                author: "同章關聯考點",
                avatar: "⚖️",
                text:
                  "【同章類似考點比較】\n" +
                  q.exp +
                  (q.q ? "\n\n💡 關聯思考：「" + q.q + "」" : ""),
              };
            }
          }
        }
        if (other.quote && other.quote.text && !alreadyHas(other.quote.text)) {
          return {
            author: "同章重點視角",
            avatar: "💡",
            text: "【相關概念補充】\n" + other.quote.text,
          };
        }
      }
    }

    return null;
  }

  function refreshGenerationUI() {
    if (state.activeTab === "chapters") {
      renderChaptersTab();
    }
    const roundDiv = document.querySelector(".round-divider");
    if (roundDiv) {
      const book = getCurrentBook();
      if (book) {
        const nextHtml = buildRoundDividerHTML(renderedRounds, book);
        if (!nextHtml) {
          roundDiv.remove();
        } else {
          const tempDiv = document.createElement("div");
          tempDiv.innerHTML = nextHtml;
          const newDivider = tempDiv.firstElementChild;
          if (newDivider) {
            roundDiv.replaceWith(newDivider);
          }
        }
      }
    }
    renderLibraryView();
    renderChapterBar();
    updateHeader();

    const qBar = document.getElementById("queue-bar");
    const qStatus = document.getElementById("queue-status-text");
    const resplitActive = window.__activeResplitTask || null;
    const resplitFallbackPending = window.__pendingResplitFallback || null;
    const covAuditActive = window.__activeCoverageAuditTask || null;
    const totalInQueue = genQueue.length + (activeGenTask ? 1 : 0) + (resplitActive ? 1 : 0) + (resplitFallbackPending ? 1 : 0) + (covAuditActive ? 1 : 0) + aiSplittingBookIds.size;
    const qTabBadge = document.getElementById("stab-queue-badge");
    if (qTabBadge) {
      qTabBadge.textContent = String(totalInQueue);
      qTabBadge.style.display = totalInQueue > 0 ? "inline-flex" : "none";
    }
    if (qBar) {
      if (totalInQueue > 0) {
        if (!isQueueBarCollapsed) qBar.classList.remove("hidden");
        if (qStatus && (!qStatus.textContent || !qStatus.textContent.includes("秒後第"))) {
          if (covAuditActive) {
            const cSec = Math.max(0, Math.floor((Date.now() - covAuditActive.startedAt) / 1000));
            qStatus.textContent = (covAuditActive.label || "覆蓋率體檢中") + "：" + covAuditActive.bookTitle + " - " + covAuditActive.chTitle + " · " + covAuditActive.stage + "（" + cSec + "s）";
          } else if (resplitActive) {
            const sec = Math.max(0, Math.floor((Date.now() - resplitActive.startedAt) / 1000));
            qStatus.textContent = "重切分中：" + resplitActive.bookTitle + " · " + resplitActive.stage + "（" + sec + "s）";
          } else if (activeGenTask) {
            const b = state.books.find(function (x) { return String(x.id) === String(activeGenTask.bookId); });
            const bTitle = b ? (b.title || b.id) : activeGenTask.bookId;
            const ch = findChapterByIdx(b, activeGenTask.chapterIdx);
            const chTitle = ch ? (ch.title || ("第 " + (Number(activeGenTask.chapterIdx) + 1) + " 章")) : ("第 " + (Number(activeGenTask.chapterIdx) + 1) + " 章");
            const qCountStr = genQueue.length > 0 ? "（排隊剩 " + genQueue.length + " 章）" : "（最後 1 章）";
            qStatus.textContent = "生成中：" + bTitle + " - " + chTitle + " " + qCountStr;
          } else {
            qStatus.textContent = (genAbortRequested ? "已暫停待續跑" : "佇列等待中") + "（剩 " + genQueue.length + " 章）";
          }
        }
      } else {
        isQueueBarCollapsed = false;
        qBar.classList.add("hidden");
      }
    }
    const stModal = document.getElementById("settings-modal");
    const stQueuePanel = document.getElementById("stab-queue");
    if (stModal && !stModal.classList.contains("hidden") && stQueuePanel && !stQueuePanel.classList.contains("hidden")) {
      if (!isQueueDragging && typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
    } else if (typeof syncSettingsQueueTicker === "function") {
      syncSettingsQueueTicker();
    }
  }

  function enqueueChapters(bookId, chapterIndices, opts) {
    opts = opts || {};
    if (!Array.isArray(chapterIndices)) chapterIndices = [chapterIndices];
    const b = state.books.find(function (x) { return String(x.id) === String(bookId); });
    if (!b) {
      console.warn("enqueueChapters: Book not found for bookId:", bookId);
      if (!opts.silent) showToast("找不到對應教材");
      return;
    }
    if (!Array.isArray(b.chapters)) {
      console.warn("enqueueChapters: Book has no chapters array for bookId:", bookId);
      if (!opts.silent) showToast("教材尚無章節資料");
      return;
    }
    if (aiSplittingBookIds.has(String(b.id))) {
      if (!opts.silent) showToast("此教材正在背景進行 AI 語意切章與命名，完成後將自動排入生成");
      return;
    }

    const toAdd = [];
    const prioritized = [];
    chapterIndices.forEach(function (chIdx) {
      const numIdx = Number(chIdx);
      const ch = b.chapters.find(function (c, idx) {
        const cIdx = c.index !== undefined && c.index !== null ? Number(c.index) : (c.idx !== undefined && c.idx !== null ? Number(c.idx) : idx);
        return cIdx === numIdx || idx === numIdx;
      });
      if (!ch) {
        console.warn("enqueueChapters: Chapter index not found:", chIdx, "in book:", bookId);
        return;
      }
      const actualChIdx = ch.index !== undefined && ch.index !== null ? Number(ch.index) : (ch.idx !== undefined && ch.idx !== null ? Number(ch.idx) : b.chapters.indexOf(ch));

      const k = chKey(b.id, actualChIdx);
      const cache = chapterCache[k];
      const _hasKey = !!getEffectiveApiKey();
      const _onlyRawCache = !!(_hasKey && cache && Array.isArray(cache.posts) && cache.posts.length > 0 && cache.posts.every(function (p) { return p && p.handle === "@textbook"; }));
      const cacheHasPosts = !!(cache && Array.isArray(cache.posts) && cache.posts.length > 0 && !_onlyRawCache);
      const metaHasPosts = !cache && Number(ch.postCount || 0) > 0;
      const hasPosts = !opts.force && (cacheHasPosts || metaHasPosts);
      const isActive = activeGenTask && String(activeGenTask.bookId) === String(b.id) && Number(activeGenTask.chapterIdx) === actualChIdx;
      const existIdx = genQueue.findIndex(function (item) { return String(item.bookId) === String(b.id) && Number(item.chapterIdx) === actualChIdx; });

      if (hasPosts) return;
      if (isActive) {
        if (!opts.force) return;
        genEpoch++;
        if (activeGenAbortCtrl) {
          try { activeGenAbortCtrl.abort(); } catch (e) {}
        }
        activeGenTask = null;
        activeGenAbortCtrl = null;
      }

      const taskDensity = opts.density ? normalizeGenDensity(opts.density) : undefined;
      if (existIdx >= 0) {
        if (taskDensity) genQueue[existIdx].density = taskDensity;
        if (opts.force) genQueue[existIdx].force = true;
        if (opts.priority) {
          const item = genQueue.splice(existIdx, 1)[0];
          prioritized.push(item);
        }
      } else {
        const qItem = { bookId: b.id, chapterIdx: actualChIdx };
        if (taskDensity) qItem.density = taskDensity;
        if (opts.force) qItem.force = true;
        toAdd.push(qItem);
      }
    });

    let modified = false;
    if (prioritized.length > 0) {
      genQueue.unshift.apply(genQueue, prioritized);
      modified = true;
    }
    if (toAdd.length > 0) {
      if (opts.priority) {
        genQueue.unshift.apply(genQueue, toAdd);
      } else {
        genQueue.push.apply(genQueue, toAdd);
      }
      modified = true;
    }

    if (modified || prioritized.length > 0 || toAdd.length > 0) {
      isQueueBarCollapsed = false;
      refreshGenerationUI();
      genAbortRequested = false;
      saveGenQueueSnapshot();
      processGenQueue();
    } else {
      if (!opts.silent) {
        showToast("已在排隊生成中或已生成完畢");
      }
    }
  }

  let coverageTaskQueue = [];
  let _coverageQueueRunning = false;

  function refreshOpenCoverageViews(bookId, chIdx) {
    const adjModal = document.getElementById("chapter-adjust-modal");
    const adjBody = document.getElementById("chapter-adjust-modal-body");
    if (
      adjModal && !adjModal.classList.contains("hidden") &&
      adjBody && adjBody.dataset.activeTab === "coverage" &&
      String(adjBody.dataset.resplitBookId) === String(bookId) &&
      typeof window._refreshChapterAdjustModal === "function"
    ) {
      window._refreshChapterAdjustModal();
      return true;
    }
    const dlg = document.getElementById("custom-dialog");
    if (
      dlg && !dlg.classList.contains("hidden") &&
      String(dlg.dataset.covBookId || "") === String(bookId) &&
      Number(dlg.dataset.covChIdx) === Number(chIdx)
    ) {
      openCoverageAuditDialog(bookId, chIdx);
      return true;
    }
    return false;
  }

  function enqueueCoverageTasks(tasks) {
    if (!Array.isArray(tasks) || tasks.length === 0) return 0;
    let added = 0;
    const act = window.__activeCoverageAuditTask || null;
    tasks.forEach(function (raw) {
      if (!raw || raw.bookId === undefined || raw.chIdx === undefined) return;
      const bId = String(raw.bookId);
      const cIdx = Number(raw.chIdx);
      if (isNaN(cIdx)) return;
      const mode = raw.mode === "supplement" ? "supplement" : "audit";
      const dupActive = act && String(act.bookId) === bId && Number(act.chIdx) === cIdx && act.mode === mode;
      const dupQueued = coverageTaskQueue.some(function (t) {
        return String(t.bookId) === bId && Number(t.chIdx) === cIdx && t.mode === mode;
      });
      if (dupActive || dupQueued) return;
      const book = (state.books || []).find(function (b) { return String(b.id) === bId; });
      const ch = book ? findChapterByIdx(book, cIdx) : null;
      coverageTaskQueue.push({
        bookId: bId,
        chIdx: cIdx,
        mode: mode,
        includeOmitted: !!raw.includeOmitted,
        bookTitle: raw.bookTitle || (book ? (book.title || bId) : bId),
        chTitle: raw.chTitle || (ch ? (ch.title || ("第 " + (cIdx + 1) + " 章")) : ("第 " + (cIdx + 1) + " 章")),
      });
      added++;
    });
    if (added > 0) {
      isQueueBarCollapsed = false;
      refreshGenerationUI();
      if (typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
      processCoverageTaskQueue();
    }
    return added;
  }

  async function processCoverageTaskQueue() {
    if (_coverageQueueRunning) return;
    _coverageQueueRunning = true;
    try {
      while (coverageTaskQueue.length > 0) {
        if (window.__activeCoverageAuditTask) break;
        const next = coverageTaskQueue.shift();
        refreshGenerationUI();
        if (typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
        try {
          if (next.mode === "supplement") {
            await generateCoverageSupplementPosts(next.bookId, next.chIdx, { includeOmitted: !!next.includeOmitted }, null);
          } else {
            await auditChapterCoverage(next.bookId, next.chIdx, null);
          }
        } catch (err) {
          // 單章失敗不影響後續排隊章節
        }
      }
    } finally {
      _coverageQueueRunning = false;
      refreshGenerationUI();
      if (typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
    }
  }

  function abortActiveCoverageAudit() {
    const task = window.__activeCoverageAuditTask;
    const hadQueued = coverageTaskQueue.length > 0;
    coverageTaskQueue = [];
    if (!task && !hadQueued) return;
    if (task) {
      try { if (task.abortCtrl) task.abortCtrl.abort(); } catch (_) {}
    }
    const label = task ? (task.mode === "supplement" ? "遺漏補生成" : "覆蓋率體檢") : "覆蓋率／補遺佇列";
    window.__activeCoverageAuditTask = null;
    if (window.__coverageAuditTimerId) { clearInterval(window.__coverageAuditTimerId); window.__coverageAuditTimerId = null; }
    refreshGenerationUI();
    if (typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
    if (state.activeTab === "chapters") renderChaptersTab();
    showToast("已中止" + label + "任務", { force: true });
  }

  async function auditChapterCoverage(bookId, chIdx, btn) {
    const numIdx = Number(chIdx);
    const book = (state.books || []).find(function (b) { return String(b.id) === String(bookId); });
    if (!book || isNaN(numIdx)) return null;
    const ch = findChapterByIdx(book, numIdx);
    if (!ch) return null;
    if (window.__activeCoverageAuditTask) {
      showToast((window.__activeCoverageAuditTask.label || "覆蓋率體檢中") + "進行中，請先等待完成或中止後再操作", { force: true });
      return null;
    }
    return runWithBusyButton(
      "audit-cov-" + book.id + "-" + numIdx,
      {
        btn: btn,
        busyLabel: "體檢中...",
        startToast: "已開始覆蓋率體檢，可在佇列檢視進度",
        busyToast: "本章覆蓋率體檢進行中，請稍候...",
      },
      async function () {
        const apiKey = getEffectiveApiKey();
        if (!apiKey) {
          showToast("請先至設定填入 Gemini API Key 再進行覆蓋率體檢", { force: true });
          return null;
        }
        const title = ch.title || ("第 " + (numIdx + 1) + " 章");
        const auditAbortCtrl = new AbortController();
        const isAborted = function () {
          return !!(auditAbortCtrl.signal.aborted || !window.__activeCoverageAuditTask || window.__activeCoverageAuditTask.abortCtrl !== auditAbortCtrl);
        };
        const setStage = function (stageText) {
          if (window.__activeCoverageAuditTask && window.__activeCoverageAuditTask.abortCtrl === auditAbortCtrl) {
            window.__activeCoverageAuditTask.stage = stageText;
            refreshGenerationUI();
          }
        };
        window.__activeCoverageAuditTask = {
          mode: "audit",
          label: "覆蓋率體檢中",
          bookId: String(book.id),
          chIdx: numIdx,
          bookTitle: book.title || book.id,
          chTitle: title,
          stage: "整理原文與頁圖",
          startedAt: Date.now(),
          abortCtrl: auditAbortCtrl,
        };
        if (window.__coverageAuditTimerId) clearInterval(window.__coverageAuditTimerId);
        window.__coverageAuditTimerId = setInterval(function () {
          if (window.__activeCoverageAuditTask) refreshGenerationUI();
        }, 1000);
        isQueueBarCollapsed = false;
        refreshGenerationUI();
        try {
          await ensureChapter(book.id, numIdx);
          if (isAborted()) return null;
          const k = chKey(book.id, numIdx);
          const data = chapterCache[k];
          if (!data || !Array.isArray(data.posts) || data.posts.length === 0) {
            showToast("本章尚未生成貼文，無法進行覆蓋率體檢", { force: true });
            return null;
          }
          const rawText = stripTocLines(
            String(data.rawText || "").replace(
              /^=== \[PAGE (\d+)\] ===/gm,
              function (_, pStr) {
                const ed = formatBookPage(book, parseInt(pStr, 10));
                return "\n[第" + pStr + "頁" + (ed ? ("｜書本" + ed) : "") + "]\n";
              },
            ),
          );
          const postsDigest = data.posts.map(function (p, pi) {
            const ths = Array.isArray(p.threads) && p.threads.length
              ? "\n  [延伸留言]: " + p.threads.map(function (t) { return String(t.text || ""); }).join(" / ")
              : "";
            return "【貼文 " + (pi + 1) + "（P." + (p.sourcePage || "?") + "）】\n" + String(p.text || "") + ths;
          }).join("\n\n");

          const imgPick = selectChapterImagePages(ch, data, rawText);
          const candidatePages = imgPick.selected || [];
          const scannedSet = new Set(Array.isArray(ch.scannedPages) ? ch.scannedPages.map(Number) : []);
          const imageParts = [];
          if (candidatePages.length > 0 && data.pageImages) {
            const cnt = candidatePages.length;
            const baseMaxW = cnt <= 8 ? 1600 : (cnt <= 16 ? 1500 : 1440);
            const compressed = await Promise.all(candidatePages.map(async function (p) {
              const srcUrl = data.pageImages[p] || data.pageImages[String(p)];
              if (!srcUrl) return null;
              const isSc = scannedSet.has(p);
              let compUrl = srcUrl;
              try {
                if (typeof compressImageForAI === "function" && typeof Image !== "undefined") {
                  const c = await compressImageForAI(srcUrl, isSc ? Math.max(baseMaxW, 1600) : baseMaxW, isSc ? 0.88 : 0.85);
                  if (c) compUrl = c;
                }
              } catch (e) {
                console.error("[AI-Img] 覆蓋率體檢圖片壓縮失敗 (P." + p + "):", e);
              }
              return compUrl ? { label: "【教材原文 P." + p + " 頁面圖片】", dataUrl: compUrl } : null;
            }));
            compressed.forEach(function (it) { if (it) imageParts.push(it); });
          }
          if (isAborted()) return null;

          const auditSchema = XS_PROMPTS.buildAuditCoverageSchema();
          const auditPrompt = XS_PROMPTS.buildAuditCoveragePrompt({
            title: title,
            genDensityLabel: ch.genDensity || data.genDensity || "未記錄",
            candidatePages: candidatePages,
            rawText: rawText,
            postsDigest: postsDigest,
          });

          setStage("AI 附圖核對中");
          const res = await callGeminiJSON(auditPrompt, auditSchema, imageParts, { signal: auditAbortCtrl.signal, noInternalRetry: false });
          if (isAborted()) return null;
          setStage("寫入體檢結果");
          const pctRaw = parseInt(res && res.coveragePercent, 10);
          const percent = isNaN(pctRaw) ? 0 : Math.max(0, Math.min(100, pctRaw));
          const missingDetails = Array.isArray(res && res.missingDetails)
            ? res.missingDetails.map(function (m) {
                if (!m) return null;
                if (typeof m === "string") return { page: "", topic: "未涵蓋細節", detail: m.trim() };
                const detail = String(m.detail || "").trim();
                const topic = String(m.topic || "").trim();
                if (!detail && !topic) return null;
                return { page: String(m.page || "").trim(), topic: topic || "未涵蓋細節", detail: detail || topic };
              }).filter(Boolean).slice(0, 40)
            : [];
          const auditObj = {
            percent: percent,
            summary: String((res && res.summary) || "").trim() || (missingDetails.length ? ("共抓出 " + missingDetails.length + " 項未講到的細節。") : "本章實質內容涵蓋完整，未發現明顯遺漏。"),
            missingDetails: missingDetails,
            checkedAt: Date.now(),
            density: ch.genDensity || data.genDensity || "",
            imageCount: imageParts.length,
            skippedImages: (imgPick.skipped || []).length
          };
          data.coverageAudit = auditObj;
          ch.coveragePercent = percent;
          ch.coverageMissingCount = missingDetails.length;
          await persistChapterAndBook(book, numIdx);
          if (state.activeTab === "chapters") renderChaptersTab();
          refreshOpenCoverageViews(book.id, numIdx);
          showToast(
            "覆蓋率體檢完成：約 " + percent + "%（檢出 " + missingDetails.length + " 項未提及細節，點此查看）",
            function () { openCoverageAuditDialog(book.id, numIdx); },
            { force: true }
          );
          return auditObj;
        } catch (err) {
          if (isAborted() || (err && err.name === "AbortError")) return null;
          const info = classifyGenError(err, err && err.status);
          showToast("覆蓋率體檢失敗：" + info.label, { force: true });
          return null;
        } finally {
          if (window.__activeCoverageAuditTask && window.__activeCoverageAuditTask.abortCtrl === auditAbortCtrl) {
            window.__activeCoverageAuditTask = null;
          }
          if (window.__coverageAuditTimerId) {
            clearInterval(window.__coverageAuditTimerId);
            window.__coverageAuditTimerId = null;
          }
          refreshGenerationUI();
          if (state.activeTab === "chapters") renderChaptersTab();
          if (coverageTaskQueue.length > 0 && !_coverageQueueRunning) {
            setTimeout(function () { processCoverageTaskQueue(); }, 0);
          }
        }
      }
    );
  }

  async function generateCoverageSupplementPosts(bookId, chIdx, opts, btn) {
    opts = opts || {};
    const numIdx = Number(chIdx);
    const book = (state.books || []).find(function (b) { return String(b.id) === String(bookId); });
    if (!book || isNaN(numIdx)) return null;
    const ch = findChapterByIdx(book, numIdx);
    if (!ch) return null;
    if (window.__activeCoverageAuditTask) {
      showToast((window.__activeCoverageAuditTask.label || "覆蓋率體檢中") + "進行中，請先等待完成或中止後再操作", { force: true });
      return null;
    }
    return runWithBusyButton(
      "sup-cov-" + book.id + "-" + numIdx,
      {
        btn: btn,
        busyLabel: "補生成中...",
        startToast: "已開始將覆蓋率明細補生成貼文，可在佇列檢視進度",
        busyToast: "遺漏明細補生成進行中，請稍候...",
      },
      async function () {
        const apiKey = getEffectiveApiKey();
        if (!apiKey) {
          showToast("請先至設定填入 Gemini API Key 再補生成貼文", { force: true });
          return null;
        }
        const title = ch.title || ("第 " + (numIdx + 1) + " 章");
        const supAbortCtrl = new AbortController();
        const isAborted = function () {
          return !!(supAbortCtrl.signal.aborted || !window.__activeCoverageAuditTask || window.__activeCoverageAuditTask.abortCtrl !== supAbortCtrl);
        };
        const setStage = function (stageText) {
          if (window.__activeCoverageAuditTask && window.__activeCoverageAuditTask.abortCtrl === supAbortCtrl) {
            window.__activeCoverageAuditTask.stage = stageText;
            refreshGenerationUI();
          }
        };
        window.__activeCoverageAuditTask = {
          mode: "supplement",
          label: "遺漏補生成中",
          bookId: String(book.id),
          chIdx: numIdx,
          bookTitle: book.title || book.id,
          chTitle: title,
          stage: "整理遺漏明細",
          startedAt: Date.now(),
          abortCtrl: supAbortCtrl,
        };
        if (window.__coverageAuditTimerId) clearInterval(window.__coverageAuditTimerId);
        window.__coverageAuditTimerId = setInterval(function () {
          if (window.__activeCoverageAuditTask) refreshGenerationUI();
        }, 1000);
        isQueueBarCollapsed = false;
        refreshGenerationUI();
        try {
          await ensureChapter(book.id, numIdx);
          if (isAborted()) return null;
          const k = chKey(book.id, numIdx);
          const data = chapterCache[k];
          if (!data || !Array.isArray(data.posts)) {
            showToast("找不到本章貼文資料，無法補生成", { force: true });
            return null;
          }
          const audit = data.coverageAudit || {};
          const missingDetails = Array.isArray(audit.missingDetails) ? audit.missingDetails : [];
          const includeOmitted = !!opts.includeOmitted;
          const omittedNotes = includeOmitted && Array.isArray(data.omittedNotes) ? data.omittedNotes : [];
          if (missingDetails.length === 0 && omittedNotes.length === 0) {
            showToast(
              Array.isArray(data.omittedNotes) && data.omittedNotes.length > 0 && !includeOmitted
                ? "目前無未提及明細，請先勾選「一併補生成主動略過項目」再點擊"
                : "目前沒有可補生成的遺漏或略過項目",
              { force: true }
            );
            return null;
          }
          const rawText = stripTocLines(
            String(data.rawText || "").replace(
              /^=== \[PAGE (\d+)\] ===/gm,
              function (_, pStr) {
                const ed = formatBookPage(book, parseInt(pStr, 10));
                return "\n[第" + pStr + "頁" + (ed ? ("｜書本" + ed) : "") + "]\n";
              },
            ),
          );
          const existingTopicsSummary = data.posts.slice(0, 30).map(function (p, i) {
            return (i + 1) + ". " + (p.author ? (p.author + "：") : "") + String(p.text || "").replace(/\s+/g, " ").slice(0, 60);
          }).join("\n");

          const imgPick = selectChapterImagePages(ch, data, rawText);
          const candidatePages = imgPick.selected || [];
          const supCrossRef = await collectCrossChapterRefImages(book, ch, data, rawText);
          const supCrossPages = (supCrossRef.pages || []).slice(0, Math.max(0, 24 - candidatePages.length));
          const scannedSet = new Set(Array.isArray(ch.scannedPages) ? ch.scannedPages.map(Number) : []);
          const imageParts = [];
          if (candidatePages.length > 0 && data.pageImages) {
            const cnt = candidatePages.length;
            const baseMaxW = cnt <= 8 ? 1600 : (cnt <= 16 ? 1500 : 1440);
            const compressed = await Promise.all(candidatePages.map(async function (p) {
              const srcUrl = data.pageImages[p] || data.pageImages[String(p)];
              if (!srcUrl) return null;
              const isSc = scannedSet.has(p);
              let compUrl = srcUrl;
              try {
                if (typeof compressImageForAI === "function" && typeof Image !== "undefined") {
                  const c = await compressImageForAI(srcUrl, isSc ? Math.max(baseMaxW, 1600) : baseMaxW, isSc ? 0.88 : 0.85);
                  if (c) compUrl = c;
                }
              } catch (e) {
                console.error("[AI-Img] 補遺圖片壓縮失敗 (P." + p + "):", e);
              }
              return compUrl ? { label: "【教材原文 P." + p + " 頁面圖片】", dataUrl: compUrl } : null;
            }));
            compressed.forEach(function (it) { if (it) imageParts.push(it); });
          }
          if (supCrossPages.length > 0) {
            const supCrossRes = await Promise.all(supCrossPages.map(async function (p) {
              const srcUrl = supCrossRef.images[p];
              if (!srcUrl) return null;
              let compUrl = srcUrl;
              try {
                if (typeof compressImageForAI === "function" && typeof Image !== "undefined") {
                  const c = await compressImageForAI(srcUrl, 1500, 0.85);
                  if (c) compUrl = c;
                }
              } catch (e) {
                console.error("[AI-Img] 補遺跨章參照圖壓縮失敗 (P." + p + "):", e);
              }
              return compUrl ? { label: supCrossRef.labels[p] || ("【跨章參照圖 P." + p + "】"), dataUrl: compUrl } : null;
            }));
            supCrossRes.forEach(function (it) { if (it) imageParts.push(it); });
          }
          if (isAborted()) return null;

          const supSchema = XS_PROMPTS.buildCoverageSupplementSchema();
          const supPrompt = XS_PROMPTS.buildCoverageSupplementPrompt({
            title: title,
            rawText: rawText,
            existingTopicsSummary: existingTopicsSummary,
            missingDetails: missingDetails,
            omittedNotes: omittedNotes,
            includeOmitted: includeOmitted,
            candidatePages: candidatePages,
            crossRefPages: supCrossPages,
          });

          setStage("AI 補生成貼文中");
          const res = await callGeminiJSON(supPrompt, supSchema, imageParts, { signal: supAbortCtrl.signal, noInternalRetry: false });
          if (isAborted()) return null;
          setStage("附加寫入章節");
          const rawNewPosts = Array.isArray(res && res.posts) ? res.posts : [];
          if (!rawNewPosts.length) {
            showToast("AI 未回傳可附加的新貼文，原有內容維持不變", { force: true });
            return null;
          }
          const existingIds = new Set(data.posts.map(function (p) { return p && p.id ? String(p.id) : ""; }).filter(Boolean));
          const nowTag = Date.now().toString(36);
          const prepared = sanitizePosts(rawNewPosts).filter(function (p) {
            return p && String(p.text || "").trim().length > 0;
          }).map(function (p, i) {
            let pid = "sup_" + book.id + "_" + numIdx + "_" + nowTag + "_" + i;
            let suffix = 0;
            while (existingIds.has(pid)) {
              suffix++;
              pid = "sup_" + book.id + "_" + numIdx + "_" + nowTag + "_" + i + "_" + suffix;
            }
            existingIds.add(pid);
            const hasSupImgInBook = function (pg) {
              if (data.pageImages && (data.pageImages[pg] || data.pageImages[String(pg)])) return true;
              if (supCrossRef && supCrossRef.images && (supCrossRef.images[pg] || supCrossRef.images[String(pg)])) return true;
              const ownIdx = findChapterIdxOwningPage(book, pg);
              if (ownIdx >= 0 && Number(ownIdx) !== Number(numIdx)) {
                const ownCh = chapterCache[chKey(book.id, ownIdx)];
                if (ownCh && ownCh.pageImages && (ownCh.pageImages[pg] || ownCh.pageImages[String(pg)])) return true;
              }
              return false;
            };
            const rawSupPages = Array.isArray(p.sourcePages) ? p.sourcePages.map(function (n) { return parseInt(n, 10); }).filter(function (n) { return !isNaN(n) && n > 0; }) : [];
            if (!rawSupPages.length && p.sourcePage) {
              const spNum = parseInt(p.sourcePage, 10);
              if (!isNaN(spNum) && spNum > 0) rawSupPages.push(spNum);
            }
            const validSupPages = rawSupPages.filter(hasSupImgInBook);
            const finalSupPages = validSupPages.length ? validSupPages : rawSupPages;
            const filteredImageGuides = Array.isArray(p.imageGuides)
              ? p.imageGuides
                  .map(function (g) {
                    if (!g || typeof g !== "object") return null;
                    const gp = parseInt(g.page, 10);
                    if (isNaN(gp) || finalSupPages.indexOf(gp) === -1) return null;
                    return {
                      page: gp,
                      caption: String(g.caption || "").trim(),
                      guide: String(g.guide || "").trim(),
                    };
                  })
                  .filter(Boolean)
                  .slice(0, 4)
              : undefined;
            return Object.assign({}, p, {
              id: pid,
              chapter: title,
              _bookId: book.id,
              _chIdx: numIdx,
              sourcePages: finalSupPages,
              needsImage: validSupPages.length > 0 && p.needsImage !== false,
              imageGuides: filteredImageGuides,
              isCoverageSupplement: true,
            });
          });
          if (!prepared.length) {
            showToast("新貼文內容為空，已中止附加寫入", { force: true });
            return null;
          }
          // 純附加寫入，嚴禁修改或覆蓋既有貼文與互動紀錄
          data.posts = data.posts.concat(prepared);
          ch.postCount = data.posts.length;
          if (!data.coverageAudit) data.coverageAudit = { percent: 0, summary: "", missingDetails: [] };
          data.coverageAudit.supplementedAt = Date.now();
          data.coverageAudit.supplementedCount = prepared.length;
          await persistChapterAndBook(book, numIdx);

          const isReadingThis = String(state.currentBookId) === String(book.id) && Number(state.selectedChapterIdx) === numIdx;
          if (isReadingThis && state.activeTab === "recommend" && typeof renderFeed === "function") {
            renderFeed(true);
          }
          if (state.activeTab === "chapters") renderChaptersTab();
          refreshOpenCoverageViews(book.id, numIdx);
          showToast(
            "已補生成 " + prepared.length + " 則貼文（點此前往閱讀）",
            function () {
              state.currentBookId = book.id;
              state.selectedChapterIdx = numIdx;
              state.activeTab = "recommend";
              syncActiveChapterReadingState(book.id, numIdx);
              closeCustomDialog();
              updateHeader();
              renderChapterBar();
              renderFeed(true);
            },
            { force: true }
          );
          return prepared;
        } catch (err) {
          if (isAborted() || (err && err.name === "AbortError")) return null;
          const info = classifyGenError(err, err && err.status);
          showToast("遺漏明細補生成失敗：" + info.label, { force: true });
          return null;
        } finally {
          if (window.__activeCoverageAuditTask && window.__activeCoverageAuditTask.abortCtrl === supAbortCtrl) {
            window.__activeCoverageAuditTask = null;
          }
          if (window.__coverageAuditTimerId) {
            clearInterval(window.__coverageAuditTimerId);
            window.__coverageAuditTimerId = null;
          }
          refreshGenerationUI();
          if (state.activeTab === "chapters") renderChaptersTab();
          if (coverageTaskQueue.length > 0 && !_coverageQueueRunning) {
            setTimeout(function () { processCoverageTaskQueue(); }, 0);
          }
        }
      }
    );
  }

  function openCoverageAuditDialog(bookId, chIdx) {
    return window.XStudy.chaptersUi.openCoverageAuditDialog(bookId, chIdx, _getChaptersUiDeps());
  }

  function openChapterOmittedDialog(bookId, chIdx) {
    return window.XStudy.chaptersUi.openChapterOmittedDialog(bookId, chIdx, _getChaptersUiDeps());
  }

  function openRegenDensityDialog(bookId, chIdx) {
    return window.XStudy.chaptersUi.openRegenDensityDialog(bookId, chIdx, _getChaptersUiDeps());
  }

  async function processGenQueue() {
    if (activeGenTask !== null) return;
    const runEpoch = genEpoch;
    try {
      while (genQueue.length > 0 && !genAbortRequested) {
        const task = genQueue.shift();
        if (!task) continue;

        activeGenTask = task;
        activeGenFirstPostEmitted = false;
        activeGenAbortCtrl = new AbortController();
        refreshGenerationUI();
        saveGenQueueSnapshot();

        const book = state.books.find(function (b) { return String(b.id) === String(task.bookId); });
        const myEpoch = genEpoch;
        let success = false;
        let lastErr = null;
        let lastStatus = 0;
        let totalRetries = 0;
        const startTime = Date.now();
        let attemptStartMs = Date.now();
        activeGenCharCount = book ? estimateChapterChars(book, task.chapterIdx) : 2200;

        for (let attempt = 0; attempt < 3; attempt++) {
          if (myEpoch !== genEpoch || genAbortRequested) break;
          attemptStartMs = Date.now();
          activeGenStartedAt = attemptStartMs;
          try {
            const ok = book ? await generateChapterPosts(book, task.chapterIdx, { silent: true, signal: activeGenAbortCtrl.signal, noInternalRetry: true, epoch: myEpoch, density: task.density, force: !!task.force }) : false;
            if (ok) {
              success = true;
              break;
            } else {
              const errObj = window._lastGenError || new Error("生成回傳失敗");
              lastErr = errObj;
              lastStatus = errObj.status || 0;
              const info = classifyGenError(errObj, lastStatus);
              if (info.code === "ABORTED" || info.skipped || info.code === "SKIPPED" || myEpoch !== genEpoch || genAbortRequested) {
                break;
              }
              if (info.pauseQueue) {
                totalRetries = attempt;
                break;
              }
              if (info.retryable && attempt < 2) {
                totalRetries = attempt + 1;
                const waitMs = attempt === 0 ? 3000 : 10000;
                const statusEl = document.getElementById("queue-status-text");
                const startWait = Date.now();
                while (Date.now() - startWait < waitMs) {
                  if (myEpoch !== genEpoch || genAbortRequested) break;
                  const remaining = Math.ceil((waitMs - (Date.now() - startWait)) / 1000);
                  if (statusEl) {
                    statusEl.textContent = info.label + "，" + remaining + " 秒後第 " + (attempt + 2) + " 次重試...";
                  }
                  await new Promise(function (r) { setTimeout(r, 500); });
                }
                continue;
              } else {
                totalRetries = attempt;
                break;
              }
            }
          } catch (err) {
            lastErr = err;
            lastStatus = err && err.status ? err.status : 0;
            const info = classifyGenError(err, lastStatus);
            if (info.code === "ABORTED" || myEpoch !== genEpoch || genAbortRequested) {
              break;
            }
            if (info.pauseQueue) {
              totalRetries = attempt;
              break;
            }
            if (info.retryable && attempt < 2) {
              totalRetries = attempt + 1;
              const waitMs = attempt === 0 ? 3000 : 10000;
              const statusEl = document.getElementById("queue-status-text");
              const startWait = Date.now();
              while (Date.now() - startWait < waitMs) {
                if (myEpoch !== genEpoch || genAbortRequested) break;
                const remaining = Math.ceil((waitMs - (Date.now() - startWait)) / 1000);
                if (statusEl) {
                  statusEl.textContent = info.label + "，" + remaining + " 秒後第 " + (attempt + 2) + " 次重試...";
                }
                await new Promise(function (r) { setTimeout(r, 500); });
              }
              continue;
            } else {
              totalRetries = attempt;
              break;
            }
          }
        }

        const elapsed = Date.now() - startTime;
        activeGenStartedAt = 0;

        if (myEpoch !== genEpoch) {
          return;
        }

        if (success) {
          recordGenTiming(getActiveModelId(), activeGenCharCount, Date.now() - attemptStartMs);
          if (waitingAutoAppendTarget && String(waitingAutoAppendTarget.bookId) === String(task.bookId) && Number(waitingAutoAppendTarget.chIdx) === Number(task.chapterIdx)) {
            const targetWait = waitingAutoAppendTarget;
            waitingAutoAppendTarget = null;
            if (state.currentBookId === targetWait.bookId && state.activeTab === targetWait.tab && feedRenderSeq === targetWait.renderSeq) {
              if (typeof handleAutoNextChapter === "function") {
                handleAutoNextChapter(false);
              }
            }
          }
          if (pendingReturnTarget && !pendingReturnTarget.readyNotified) {
            const isTargetPending = String(pendingReturnTarget.bookId) === String(task.bookId) && Number(pendingReturnTarget.chIdx) === Number(task.chapterIdx);
            if (isTargetPending) {
              pendingReturnTarget.readyNotified = true;
              const tCopy = pendingReturnTarget;
              showToast("「" + tCopy.bookTitle + " - " + tCopy.chTitle + "」已就緒，滑完本章自動接回（點此立即返回）", function () {
                if (typeof window.jumpToPendingReturnTarget === "function") window.jumpToPendingReturnTarget();
              });
            }
          }

          if (book) {
            book.updatedAt = Date.now();
            persistIndexOnly();
          }
          if (genQueue.length === 0) {
            if (typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected) {
              DriveSync.enqueueIndex();
            }
          }
        } else {
          const finalErrInfo = classifyGenError(lastErr, lastStatus);
          if (finalErrInfo.skipped || finalErrInfo.code === "SKIPPED") {
            if (waitingAutoAppendTarget && String(waitingAutoAppendTarget.bookId) === String(task.bookId) && Number(waitingAutoAppendTarget.chIdx) === Number(task.chapterIdx)) {
              const skipWait = waitingAutoAppendTarget;
              waitingAutoAppendTarget = null;
              if (state.currentBookId === skipWait.bookId && state.activeTab === skipWait.tab && feedRenderSeq === skipWait.renderSeq && typeof handleAutoNextChapter === "function") {
                handleAutoNextChapter(false);
              }
            }
          } else {
            const rawErrMsg = (lastErr && lastErr.message) ? lastErr.message : String(lastErr || "未知錯誤");
            if (finalErrInfo.code !== "ABORTED") {
              recordGenErrorLog(task, book, finalErrInfo, totalRetries, elapsed, rawErrMsg);
              if (!genFailedTasks.some(function (t) { return String(t.bookId) === String(task.bookId) && Number(t.chapterIdx) === Number(task.chapterIdx); })) {
                genFailedTasks.push(task);
              }
            }
            if (waitingAutoAppendTarget && String(waitingAutoAppendTarget.bookId) === String(task.bookId) && Number(waitingAutoAppendTarget.chIdx) === Number(task.chapterIdx)) {
              renderGenRecoveryCard(task.bookId, task.chapterIdx, finalErrInfo);
            }
            if (finalErrInfo.pauseQueue) {
              genQueue.unshift(task);
              saveGenQueueSnapshot();
              const pauseMsg = "⚠️ " + finalErrInfo.label + (finalErrInfo.nextStep ? "（" + finalErrInfo.nextStep + "）" : "，生成佇列已暫停");
              showToast(pauseMsg, function () { openModal("settings-modal"); switchStab("queue"); });
              if (myEpoch === genEpoch) {
                activeGenTask = null;
                activeGenAbortCtrl = null;
                refreshGenerationUI();
                saveGenQueueSnapshot();
              }
              break;
            } else if (finalErrInfo.code !== "ABORTED") {
              const bookName = book ? (book.title || book.id) : task.bookId;
              const failCh = findChapterByIdx(book, task.chapterIdx);
              const chTitle = failCh ? (failCh.title || ("第 " + (Number(task.chapterIdx) + 1) + " 章")) : ("第 " + (Number(task.chapterIdx) + 1) + " 章");
              const failMsg = "⚠️ 「" + bookName + " - " + chTitle + "」失敗：" + finalErrInfo.label + (finalErrInfo.nextStep ? "（" + finalErrInfo.nextStep + "）" : "（點此開啟診斷）");
              showToast(failMsg, function () { openModal("settings-modal"); switchStab("queue"); });
            }
          }
        }

        if (myEpoch === genEpoch) {
          activeGenTask = null;
          activeGenAbortCtrl = null;
          refreshGenerationUI();
          saveGenQueueSnapshot();
        }
      }

      if (genAbortRequested && runEpoch === genEpoch) {
        activeGenTask = null;
        activeGenAbortCtrl = null;
        saveGenQueueSnapshot();
        refreshGenerationUI();
      }
    } catch (err) {
      console.error("processGenQueue error:", err);
      showToast("生成佇列發生錯誤：" + (err.message || err));
    } finally {
      if (runEpoch === genEpoch) {
        activeGenTask = null;
        activeGenAbortCtrl = null;
        if (genQueue.length === 0) genAbortRequested = false;
        refreshGenerationUI();
        saveGenQueueSnapshot();
        if (genQueue.length === 0 && activeGenTask === null) {
          if (Date.now() - lastGenStoppedAt >= 15000) {
            setTimeout(function () {
              if (genQueue.length === 0 && activeGenTask === null && Date.now() - lastGenStoppedAt >= 15000 && typeof pregenNextChapterDeep === "function") {
                pregenNextChapterDeep(state.currentBookId, state.selectedChapterIdx);
              }
            }, 2500);
          }
        }
      }
    }
  }

  function stopBookGeneration(bookId, opts) {
    lastGenStoppedAt = Date.now();
    genEpoch++;
    abortAiSplitForBook(bookId);
    if (activeGenTask && String(activeGenTask.bookId) === String(bookId)) {
      if (activeGenAbortCtrl) {
        try { activeGenAbortCtrl.abort(); } catch (e) {}
      }
      activeGenTask = null;
      activeGenAbortCtrl = null;
    }
    genQueue = genQueue.filter(function (t) {
      return String(t.bookId) !== String(bookId);
    });
    refreshGenerationUI();
    saveGenQueueSnapshot();
    if (!(opts && opts.silent)) showToast("已停止該教材的生成任務");
    if (genQueue.length > 0) {
      processGenQueue();
    }
  }

  function stopAllGeneration() {
    lastGenStoppedAt = Date.now();
    genEpoch++;
    if (activeGenAbortCtrl) {
      try { activeGenAbortCtrl.abort(); } catch (e) {}
    }
    genQueue = [];
    activeGenTask = null;
    activeGenAbortCtrl = null;
    genAbortRequested = true;
    saveGenQueueSnapshot();
    showToast("已停止所有生成");
    refreshGenerationUI();
  }

  window.enqueueChapters = enqueueChapters;
  window.processGenQueue = processGenQueue;
  window.stopBookGeneration = stopBookGeneration;
  window.stopAllGeneration = stopAllGeneration;

  async function generateChapterPosts(book, chIdx, opts) {
    opts = opts || {};
    window._lastGenError = null;
    if (Number(chIdx) !== Number(state.selectedChapterIdx)) {
      opts.noRender = true;
    }
    if (!book) {
      window._lastGenError = { code: "MISSING_CHAPTER_DATA", status: 0, message: "找不到對應教材" };
      return false;
    }
    await ensureChapter(book.id, chIdx);
    const k = chKey(book.id, chIdx);
    const data = chapterCache[k];
    if (!data) {
      window._lastGenError = { code: "MISSING_CHAPTER_DATA", status: 0, message: "本章原文尚未同步到本機" };
      return false;
    }
    const ch = (book.chapters || []).find(function (c, idx) {
      const cIdx =
        c.index !== undefined && c.index !== null
          ? c.index
          : c.idx !== undefined && c.idx !== null
            ? c.idx
            : idx;
      return Number(cIdx) === Number(chIdx);
    });
    if (!ch) {
      window._lastGenError = { code: "MISSING_CHAPTER_DATA", status: 0, message: "找不到對應章節索引" };
      return false;
    }
    const btn = opts.btn;
    const oldBtnHtml = btn ? btn.innerHTML : "";
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = "生成中…";
    }
    try {
      let title = ch.title || "第 " + (chIdx + 1) + " 章";
      const _hasPageImgs = !!(data.pageImages && Object.keys(data.pageImages).length > 0);
      if (isTocChapter(ch.title, data.rawText, _hasPageImgs)) {
        ch.status = "skipped";
        ch.postCount = 0;
        if (typeof persistIndexOnly === "function") persistIndexOnly();
        window._lastGenError = { code: "SKIPPED", status: 0, message: "目錄頁已自動略過" };
        return false;
      }
      const rawText = stripTocLines(
        String(data.rawText || "").replace(
          /^=== \[PAGE (\d+)\] ===/gm,
          function (_, pStr) {
            const ed = formatBookPage(book, parseInt(pStr, 10));
            return "\n[第" + pStr + "頁" + (ed ? ("｜書本" + ed) : "") + "]\n";
          },
        ),
      );
      const imgPages = Object.keys(data.pageImages || {})
        .map(function (n) {
          return parseInt(n, 10);
        })
        .filter(function (n) {
          return !isNaN(n);
        });
      function normalizePostItem(item, idx) {
        const rawPages = Array.isArray(item.sourcePages)
          ? item.sourcePages.map(function (n) { return parseInt(n, 10); }).filter(function (n, i, a) { return !isNaN(n) && n > 0 && a.indexOf(n) === i; }).slice(0, 4)
          : [];
        const sp = parseInt(item.sourcePage, 10) || rawPages[0] || ch.startPage || 1;
        const hasImgInBook = function (pg) {
          if (data.pageImages && (data.pageImages[pg] || data.pageImages[String(pg)])) return true;
          const ownIdx = findChapterIdxOwningPage(book, pg);
          if (ownIdx >= 0 && Number(ownIdx) !== Number(chIdx)) {
            const ownCh = chapterCache[chKey(book.id, ownIdx)];
            if (ownCh && ownCh.pageImages && (ownCh.pageImages[pg] || ownCh.pageImages[String(pg)])) return true;
          }
          return false;
        };
        const validPages = rawPages.filter(hasImgInBook);
        if (!validPages.length && hasImgInBook(sp)) validPages.push(sp);
        const finalPages = validPages.length ? validPages : (rawPages.length ? rawPages : [sp]);
        const hasImg = validPages.length > 0;
        return {
          id:
            "ai_" +
            book.id +
            "_" +
            chIdx +
            "_" +
            idx +
            "_" +
            Date.now().toString(36),
          _bookId: book.id,
          _chIdx: chIdx,
          chapter: title,
          avatar: sanitizeAvatar(item.avatar, "bio"),
          author: String(item.author || "核心考點精析").slice(0, 24),
          handle: "@xstudy_ai",
          text: String(item.text || "").trim(),
          sourcePage: validPages[0] || sp,
          sourcePages: finalPages,
          needsImage: hasImg && item.needsImage !== false,
          imageCaption: String(
            item.imageCaption || title + " 第 " + sp + " 頁圖表",
          ),
          imageGuides: Array.isArray(item.imageGuides)
            ? item.imageGuides
                .map(function (g) {
                  if (!g || typeof g !== "object") return null;
                  const gp = parseInt(g.page, 10);
                  if (isNaN(gp) || finalPages.indexOf(gp) === -1) return null;
                  return {
                    page: gp,
                    caption: String(g.caption || "").trim(),
                    guide: String(g.guide || "").trim(),
                  };
                })
                .filter(Boolean)
                .slice(0, 4)
            : undefined,
          quote:
            item.quote && item.quote.text
              ? {
                  author: String(item.quote.author || "路過同學").slice(
                    0,
                    20,
                  ),
                  avatar: sanitizeAvatar(item.quote.avatar, "q"),
                  handle: "@classmate",
                  text: String(item.quote.text).trim(),
                }
              : null,
          quizzes: Array.isArray(item.quizzes) ? item.quizzes : [],
          threads: Array.isArray(item.threads)
            ? item.threads
                .map(function (t) {
                  const txt = String(t.text || "").trim();
                  if (txt.length < 10) return null;
                  return {
                    author: String(t.author || "深入補充").slice(0, 30),
                    avatar: sanitizeAvatar(t.avatar, "ai"),
                    text: txt,
                  };
                })
                .filter(Boolean)
            : [],
          threadsChecked: true,
        };
      }
      let posts = [];
      let genDensityUsed = normalizeGenDensity((opts && opts.density) || state.genDensity);
      let genOmittedNotes = [];
      let streamDividerInserted = false;
      const streamedIds = new Set();
      const cleanBodyLen = rawText.replace(/\[第\d+頁\]/g, "").replace(/\s+/g, "").length;
      const isScannedOnlyCh = cleanBodyLen < 80 && imgPages.length > 0;
      if (getEffectiveApiKey() && (cleanBodyLen > 0 || imgPages.length > 0)) {
        const genSchema = XS_PROMPTS.buildGenPostsSchema();
        const targetCount = opts.targetCount;
        const ratio = opts.ratio !== undefined ? opts.ratio : 0.7;
        const cachedPosts = data && Array.isArray(data.posts) ? data.posts : [];
        const currentCount = cachedPosts.length || ch.postCount || 10;

        const imgPick = selectChapterImagePages(ch, data, rawText);
        const candidatePages = imgPick.selected;
        const crossRefBundle = await collectCrossChapterRefImages(book, ch, data, rawText);
        const allowedCrossRefImgs = crossRefBundle.images || {};
        const crossRefPages = (crossRefBundle.pages || []).slice(0, Math.max(0, 24 - candidatePages.length));
        const scannedSet = new Set(Array.isArray(ch.scannedPages) ? ch.scannedPages.map(Number) : []);
        const effectiveChars = Math.max(cleanBodyLen, imgPages.length * 480);
        const isExerciseCh = /(?:problems|exercises|quick quiz|discussion questions|習題)/i.test(title);
        const activeDensity = normalizeGenDensity((opts && opts.density) || state.genDensity);
        const densityCfg = GEN_DENSITY_PRESETS[activeDensity];
        const baseMaxPosts = effectiveChars < 900 ? 5 : (effectiveChars < 2400 ? 8 : (effectiveChars < 5500 ? 10 : 12));
        const softMaxPosts = Math.max(3, Math.min(14, Math.round(baseMaxPosts * densityCfg.maxScale)));
        const feedbackTags = (function () {
          try {
            var fbList = typeof getPostFeedbacks === "function" ? getPostFeedbacks() : [];
            var tagCountMap = {};
            fbList.forEach(function (fb) {
              if (fb && Array.isArray(fb.tags)) {
                fb.tags.forEach(function (t) {
                  var cleanT = String(t || "").replace(/^[^\w\u4e00-\u9fa5]+/, "").trim() || t;
                  tagCountMap[cleanT] = (tagCountMap[cleanT] || 0) + 1;
                });
              }
            });
            return Object.keys(tagCountMap).sort(function (a, b) {
              return tagCountMap[b] - tagCountMap[a];
            }).filter(function (t) {
              return !((activeDensity === "D1" || activeDensity === "D2") && t === "篇數太多");
            }).slice(0, 3);
          } catch (e) {
            return [];
          }
        })();
        const prompt = XS_PROMPTS.buildGenPostsPrompt({
          title: title,
          startPage: ch.startPage,
          endPage: ch.endPage,
          rawText: rawText,
          density: activeDensity,
          softMaxPosts: softMaxPosts,
          targetCount: targetCount,
          ratio: ratio,
          currentCount: currentCount,
          isScannedOnlyCh: isScannedOnlyCh,
          isExerciseCh: isExerciseCh,
          candidatePages: candidatePages,
          crossRefPages: crossRefPages,
          skippedPages: imgPick.skipped,
          feedbackTags: feedbackTags,
        });
        const imageParts = [];
        if (candidatePages.length > 0) {
          const cnt = candidatePages.length;
          const baseMaxW = cnt <= 8 ? 1600 : (cnt <= 16 ? 1500 : 1440);
          const baseQual = 0.85;
          const compressedResults = await Promise.all(
            candidatePages.map(async function (p) {
              const isSc = isScannedOnlyCh || scannedSet.has(p);
              const compUrl = await compressImageForAI(
                data.pageImages[p],
                isSc ? Math.max(baseMaxW, 1600) : baseMaxW,
                isSc ? 0.88 : baseQual
              );
              if (!compUrl) return null;
              return { label: "【教材原文 P." + p + " 頁面圖片】", dataUrl: compUrl };
            })
          );
          compressedResults.forEach(function (item) {
            if (item) imageParts.push(item);
          });
          if (imgPick.skipped.length > 0 && !opts.silent) {
            showToast("本章含 " + imgPick.allCount + " 張頁圖，已優先送出 24 張關鍵圖；建議重切拆細可完整涵蓋全圖");
          }
        }
        if (crossRefPages.length > 0) {
          const crossResults = await Promise.all(
            crossRefPages.map(async function (p) {
              const srcUrl = allowedCrossRefImgs[p];
              if (!srcUrl) return null;
              let compUrl = srcUrl;
              try {
                if (typeof compressImageForAI === "function" && typeof Image !== "undefined") {
                  const c = await compressImageForAI(srcUrl, 1500, 0.85);
                  if (c) compUrl = c;
                }
              } catch (e) {
                console.error("[AI-Img] 跨章參照圖壓縮失敗 (P." + p + "):", e);
              }
              return compUrl ? { label: crossRefBundle.labels[p] || ("【跨章參照圖 P." + p + "】"), dataUrl: compUrl } : null;
            })
          );
          crossResults.forEach(function (it) { if (it) imageParts.push(it); });
        }
        try {
          const streamStartMs = Date.now();
          const normalizedStreamedPosts = [];
          const onPost = function (rawItem, idx) {
            const ep = normalizePostItem(rawItem, idx);
            normalizedStreamedPosts[idx] = ep;
            if (ep.text.length < 15) return;

            if (idx === 0) {
              activeGenFirstPostEmitted = true;
              recordFirstPostTiming(getActiveModelId(), Date.now() - streamStartMs);
            }

            const curB = getCurrentBook();
            const isWaitingTarget = waitingAutoAppendTarget &&
              String(waitingAutoAppendTarget.bookId) === String(book.id) &&
              Number(waitingAutoAppendTarget.chIdx) === Number(chIdx) &&
              curB && String(curB.id) === String(book.id) &&
              state.activeTab === waitingAutoAppendTarget.tab &&
              feedRenderSeq === waitingAutoAppendTarget.renderSeq;

            if (isWaitingTarget) {
              const feed = document.getElementById("feed-container");
              if (feed) {
                if (!streamDividerInserted) {
                  streamDividerInserted = true;
                  feedTailChapterIdx = chIdx;
                  if (window._waitingEtaTimer) {
                    clearInterval(window._waitingEtaTimer);
                    window._waitingEtaTimer = null;
                  }
                  const dividerText = "下一章 ・ " + escapeHtml(title);
                  const dividerHtml = '<div class="chapter-transition-divider" data-chapter-idx="' + chIdx + '" data-stream-temp="' + book.id + '__' + chIdx + '">' + dividerText + '</div>';
                  feed.insertAdjacentHTML("beforeend", dividerHtml);
                  const etaEl = document.getElementById("waiting-eta-text");
                  if (etaEl) {
                    etaEl.textContent = "正在邊生邊看，後續貼文陸續載入中...";
                  }
                  const sentinelEl = document.getElementById("scroll-sentinel");
                  if (sentinelEl && !etaEl) {
                    sentinelEl.textContent = "正在邊生邊看，後續貼文陸續載入中...";
                  }
                }
                if (!streamedIds.has(ep.id)) {
                  streamedIds.add(ep.id);
                  const postHtml = createTweetHTML(ep, false).replace('<article ', '<article data-stream-temp="' + book.id + '__' + chIdx + '" ');
                  feed.insertAdjacentHTML("beforeend", postHtml);
                  if (state.pushMode === "inline" && (streamedIds.size) % state.pushFreq === 0) {
                    const reelHtml = createReelsInlineHTML(ep, streamedIds.size - 1).replace('<div ', '<div data-stream-temp="' + book.id + '__' + chIdx + '" ');
                    feed.insertAdjacentHTML("beforeend", reelHtml);
                  }
                  syncVisibleChapterOnScroll();
                  const sentinelEl = document.getElementById("scroll-sentinel");
                  if (sentinelEl && sentinelEl.parentNode) {
                    sentinelEl.parentNode.appendChild(sentinelEl);
                  }
                }
              }
            }
          };

          const res = await callGeminiPostsStream(prompt, genSchema, imageParts, {
            signal: opts && opts.signal,
            noInternalRetry: !!(opts && opts.noInternalRetry),
            onPost: onPost,
          });
          if (res && typeof res.refinedTitle === "string") {
            const candidateTitle = res.refinedTitle
              .replace(/\.(?:pdf|txt|docx?|pptx?|md|epub)\b/gi, "")
              .replace(/[\r\n\t]+/g, " ")
              .replace(/\s+/g, " ")
              .trim();
            if (candidateTitle.length >= 2 && candidateTitle.length <= 30 && !isGenericChapterTitle(candidateTitle)) {
              title = candidateTitle;
              ch.title = candidateTitle;
              data.title = candidateTitle;
            }
          }
          if (res && Array.isArray(res.omittedNotes)) {
            genOmittedNotes = res.omittedNotes.map(function (s) { return String(s || "").trim(); }).filter(Boolean).slice(0, 30);
          }
          if (res && Array.isArray(res.posts) && res.posts.length) {
            posts = res.posts
              .map(function (item, idx) {
                const np = normalizedStreamedPosts[idx] || normalizePostItem(item, idx);
                np.chapter = title;
                return np;
              })
              .filter(function (x) {
                return x.text.length >= 15;
              });
          }
        } catch (apiErr) {
          window._lastApiErr =
            apiErr && apiErr.message ? apiErr.message : String(apiErr);
          window._lastGenError = {
            status: (apiErr && apiErr.status) || 0,
            name: (apiErr && apiErr.name) || "",
            message: redactGenSecret((apiErr && (apiErr.rawMessage || apiErr.message)) || String(apiErr || ""))
          };
          console.warn("Gemini chapter generation failed:", apiErr);
          const errInfo = classifyGenError(apiErr, apiErr && apiErr.status);
          if (streamDividerInserted) {
            renderGenRecoveryCard(book.id, chIdx, errInfo);
          }
          if (!opts.silent) {
            showToast("AI 生成失敗：" + errInfo.label + (errInfo.nextStep ? "（" + errInfo.nextStep + "）" : "（點此複製診斷）"), function () {
              openModal("settings-modal");
              switchStab("queue");
            });
          }
        }
      }
      if (
        !posts.length &&
        rawText &&
        !getEffectiveApiKey()
      ) {
        const cleaned = rawText.replace(/\[第\d+頁\]/g, "").trim();
        const blocks = cleaned
          .split(/\n\s*\n|\n/)
          .map(function (s) {
            return s.trim();
          })
          .filter(function (s) {
            return s.length >= 28 && !/^\d+$/.test(s);
          });
        const chunks = [];
        let buf = "";
        for (let i = 0; i < blocks.length; i++) {
          if ((buf + "\n" + blocks[i]).length > 260 && buf.length >= 60) {
            chunks.push(buf.trim());
            buf = blocks[i];
          } else {
            buf = buf ? buf + "\n" + blocks[i] : blocks[i];
          }
          if (chunks.length >= 4) break;
        }
        if (buf && chunks.length < 4) chunks.push(buf.trim());
        if (!chunks.length && cleaned.length >= 10)
          chunks.push(cleaned.slice(0, 280));
        posts = chunks.map(function (chunk, idx) {
          const sp = ch.startPage || 1;
          const hasImg = !!(data.pageImages && data.pageImages[sp]);
          return {
            id:
              "raw_" +
              book.id +
              "_" +
              chIdx +
              "_" +
              idx +
              "_" +
              Date.now().toString(36),
            chapter: title,
            avatar: ["🧬", "🔬", "🧪", "📖"][idx % 4],
            author: title + "・重點 " + (idx + 1),
            handle: "@textbook",
            text: chunk,
            sourcePage: sp,
            needsImage: idx === 0 && hasImg,
            imageCaption: title + " 原文 P." + sp,
            quizzes: [],
          };
        });
        if (
          !opts.silent &&
          posts.length &&
          !getEffectiveApiKey()
        )
          showToast(
            "未填 Gemini API Key，已改用教材原文段落生成（填入 Key 可啟用 AI 出題）",
          );
      }
      if (!posts.length) {
        ch.status = "pending";
        ch.postCount = 0;
        if (!window._lastGenError) {
          window._lastGenError = { code: "EMPTY_SOURCE", status: 0, message: "本章無可讀取的原文文字或生成為空" };
        }
        if (streamDividerInserted) {
          const emptyErr = classifyGenError(window._lastGenError, (window._lastGenError && window._lastGenError.status) || 0);
          renderGenRecoveryCard(book.id, chIdx, emptyErr);
        }
        if (!opts.silent)
          showToast(
            "本章無可讀取的原文文字（若為掃描圖片 PDF，請先至「設定」填入 Gemini API Key）",
          );
        return false;
      }
      if ((opts && opts.signal && opts.signal.aborted) || (opts && opts.epoch !== undefined && opts.epoch !== genEpoch) || (book.chapters || []).indexOf(ch) === -1) {
        if (!window._lastGenError) {
          window._lastGenError = { code: "ABORTED", name: "AbortError", status: 0, message: "已中止生成" };
        }
        return false;
      }
      data.posts = sanitizePosts(posts);
      data.genDensity = genDensityUsed;
      data.omittedNotes = genOmittedNotes;
      delete data.coverageAudit;
      ch.status = data.posts.length > 0 ? "ready" : "pending";
      ch.postCount = data.posts.length;
      ch.genDensity = genDensityUsed;
      ch.omittedCount = genOmittedNotes.length;
      delete ch.coveragePercent;
      await persistChapterAndBook(book, chIdx);
      updateHeader();
      renderChapterBar();
      if (state.activeTab === "chapters") renderChaptersTab();
      const isForcedRegen = !!(opts && opts.force);
      const curBForRender = getCurrentBook();
      if (isForcedRegen) {
        streamDividerInserted = false;
        streamedIds.clear();
        if (curBForRender && String(curBForRender.id) === String(book.id)) {
          waitingAutoAppendTarget = null;
          if (typeof loadReadingState === "function" && typeof saveReadingState === "function") {
            const rsRegen = loadReadingState();
            if (rsRegen && rsRegen.chapters && rsRegen.chapters[book.id + "::" + chIdx]) {
              delete rsRegen.chapters[book.id + "::" + chIdx];
              saveReadingState(rsRegen);
            }
          }
        }
      }
      if (streamDividerInserted && !isForcedRegen) {
        const feed = document.getElementById("feed-container");
        const curB = curBForRender;
        if (feed && curB && String(curB.id) === String(book.id)) {
          data.posts.forEach(function (p, i) {
            if (!streamedIds.has(p.id)) {
              streamedIds.add(p.id);
              feed.insertAdjacentHTML("beforeend", createTweetHTML(p, false));
              if (state.pushMode === "inline" && (i + 1) % state.pushFreq === 0) {
                feed.insertAdjacentHTML("beforeend", createReelsInlineHTML(p, i));
              }
            }
          });
          syncVisibleChapterOnScroll();
        }
        document.querySelectorAll('[data-stream-temp="' + book.id + '__' + chIdx + '"]').forEach(function (el) {
          el.removeAttribute("data-stream-temp");
        });
        waitingAutoAppendTarget = null;
        const sentinelEl = document.getElementById("scroll-sentinel");
        if (sentinelEl) {
          if (sentinelEl.parentNode) sentinelEl.parentNode.appendChild(sentinelEl);
          sentinelEl.style.display = "";
          sentinelEl.classList.remove("hidden");
          sentinelEl.textContent = "往下滑動自動接續下一遍複習";
          sentinelEl.style.cursor = "default";
          sentinelEl.title = "";
        }
      }
      document.querySelectorAll('[data-stream-temp="' + book.id + '__' + chIdx + '"]').forEach(function (el) {
        el.removeAttribute("data-stream-temp");
      });
      if (!opts.noRender && (!streamDividerInserted || isForcedRegen) && state.activeTab !== "chapters") {
        if (isForcedRegen) window._userClickedGoToTop = true;
        renderFeed(true);
      }
      if (!opts.silent)
        showToast(
          "已成功生成「" + title + "」共 " + data.posts.length + " 則推文！",
        );
      return true;
    } finally {
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.innerHTML = oldBtnHtml;
      }
    }
  }

  async function handleAutoNextChapter(isManual) {
    if (!isManual && localStorage.getItem("xstudy_auto_next_ch") !== "1") {
      return false;
    }
    const _curB = getCurrentBook();
    const sentinel = document.getElementById("scroll-sentinel");

    function setSentinelText(txt, clickable) {
      if (sentinel) {
        sentinel.style.display = "";
        sentinel.classList.remove("hidden");
        sentinel.textContent = txt;
        if (clickable) {
          sentinel.style.cursor = "pointer";
          sentinel.title = "點擊重試";
        } else {
          sentinel.style.cursor = "default";
          sentinel.title = "";
        }
      }
    }

    if (!_curB || !_curB.chapters || _curB.chapters.length === 0 || state.selectedChapterIdx < 0) {
      setSentinelText("無法自動換章：未選擇有效書籍或章節", true);
      return false;
    }

    if (pendingReturnTarget) {
      const targetBookId = pendingReturnTarget.bookId;
      const targetChIdx = pendingReturnTarget.chIdx;
      const isAtTarget = String(_curB.id) === String(targetBookId) && Number(state.selectedChapterIdx) === Number(targetChIdx);
      if (!isAtTarget) {
        const tKey = chKey(targetBookId, targetChIdx);
        let tCache = chapterCache[tKey];
        if (!tCache && typeof PersistentDB !== "undefined" && typeof PersistentDB.getChapter === "function") {
          try {
            tCache = await PersistentDB.getChapter(tKey);
            if (tCache && Array.isArray(tCache.posts) && tCache.posts.length > 0) {
              chapterCache[tKey] = tCache;
            }
          } catch (e) {
            console.error("[DB] 預讀原章節失敗 (" + tKey + "):", e);
          }
        }
        const tReady = tCache && Array.isArray(tCache.posts) && tCache.posts.length > 0;
        if (tReady) {
          const tCopy = pendingReturnTarget;
          pendingReturnTarget = null;
          waitingAutoAppendTarget = null;
          if (window._waitingEtaTimer) {
            clearInterval(window._waitingEtaTimer);
            window._waitingEtaTimer = null;
          }
          await jumpToBookChapter(tCopy.bookId, tCopy.chIdx);
          showToast("原章節已就緒，已自動為你接回「" + tCopy.bookTitle + " - " + tCopy.chTitle + "」", { passive: true });
          window._isAutoGeneratingNextChapter = false;
          return true;
        }
      }
    }
    if (window._isAutoGeneratingNextChapter) {
      if (isManual) {
        showToast("正在生成中，請稍候...");
        setSentinelText("正在生成下一章中，請稍候...", true);
      }
      return false;
    }
    window._isAutoGeneratingNextChapter = true;

    const snapBookId = _curB.id;
    const snapChIdx = state.selectedChapterIdx;
    const snapTab = state.activeTab;
    const snapRenderSeq = feedRenderSeq;

    const totalCh = Array.isArray(_curB.chapters) ? _curB.chapters.length : 0;
    let nextIdx;
    let nextCh = null;
    let isSameChapterNewRound = false;

    if (totalCh === 0) {
      window._isAutoGeneratingNextChapter = false;
      return false;
    } else if (totalCh === 1) {
      nextCh = _curB.chapters[0];
      nextIdx = getChapterIdx(nextCh, 0);
      isSameChapterNewRound = true;
    } else {
      const nextInfo = getNextChapterInfo(_curB, feedTailChapterIdx, true);
      if (!nextInfo) {
        window._isAutoGeneratingNextChapter = false;
        return false;
      }
      nextIdx = nextInfo.chIdx;
      nextCh = nextInfo.ch;
    }
    const nextKey = chKey(_curB.id, nextIdx);
    let nextCache = chapterCache[nextKey];
    let hasNextPosts = nextCache && Array.isArray(nextCache.posts) && nextCache.posts.length > 0;

    if (!hasNextPosts && typeof PersistentDB !== "undefined" && typeof PersistentDB.getChapter === "function") {
      try {
        const dbCh = await PersistentDB.getChapter(nextKey);
        if (dbCh && Array.isArray(dbCh.posts) && dbCh.posts.length > 0) {
          chapterCache[nextKey] = dbCh;
          nextCache = dbCh;
          hasNextPosts = true;
        }
      } catch (e) {
        console.error("[DB] 讀取下一章失敗 (" + nextKey + "):", e);
      }
    }

    const feed = document.getElementById("feed-container");

    try {
      if (hasNextPosts) {
        if (state.currentBookId !== snapBookId || state.activeTab !== snapTab || feedRenderSeq !== snapRenderSeq) {
          window._isAutoGeneratingNextChapter = false;
          return false;
        }
        if (!isSameChapterNewRound) {
          feedTailChapterIdx = nextIdx;
        } else {
          renderedRounds++;
        }
        if (feed) {
          const dividerText = isSameChapterNewRound ? "第 " + renderedRounds + " 輪複習開始" : "下一章 ・ " + escapeHtml((nextCh && nextCh.title) || ('第 ' + (Number(nextIdx) + 1) + ' 章'));
          const dividerHtml = '<div class="chapter-transition-divider" data-chapter-idx="' + nextIdx + '">' + dividerText + '</div>';
          let postsHtml = [];
          nextCache.posts.forEach(function (p, i) {
            const ep = Object.assign({}, p, { _bookId: _curB.id, _chIdx: nextIdx });
            postsHtml.push(createTweetHTML(ep, false));
            if (state.pushMode === "inline" && (i + 1) % state.pushFreq === 0) {
              postsHtml.push(createReelsInlineHTML(ep, i));
            }
          });
          feed.insertAdjacentHTML("beforeend", dividerHtml + postsHtml.join(""));
        }
        syncVisibleChapterOnScroll();
        if (isManual && !isSameChapterNewRound) {
          syncHeaderChapterUI(nextIdx);
        }
        setSentinelText("往下滑動自動接續下一遍複習", true);
        return true;
      } else {
        if (!getEffectiveApiKey()) {
          setSentinelText("未設定 API Key，無法自動生成下一章", true);
          window._isAutoGeneratingNextChapter = false;
          return false;
        }
        if (!isManual && waitingAutoAppendTarget && String(waitingAutoAppendTarget.bookId) === String(_curB.id) && Number(waitingAutoAppendTarget.chIdx) === Number(nextIdx)) {
          const isAlreadyActiveOrQueued = (activeGenTask && String(activeGenTask.bookId) === String(_curB.id) && Number(activeGenTask.chapterIdx) === Number(nextIdx)) ||
            genQueue.some(function(t) { return String(t.bookId) === String(_curB.id) && Number(t.chapterIdx) === Number(nextIdx); });
          if (isAlreadyActiveOrQueued) {
            window._isAutoGeneratingNextChapter = false;
            return false;
          }
        }
        const actionTitle = isSameChapterNewRound ? "第 " + (renderedRounds + 1) + " 輪複習" : "下一章：" + (nextCh.title || '第 ' + (nextIdx + 1) + ' 章');
        setSentinelText("正在載入／生成 " + actionTitle + "...", false);
        enqueueChapters(_curB.id, [nextIdx], { priority: true, silent: true });
        waitingAutoAppendTarget = { bookId: _curB.id, chIdx: nextIdx, tab: snapTab, renderSeq: snapRenderSeq };
        const waitInfo = estimateWaitForTarget(_curB.id, nextIdx);
        if (typeof window.renderWaitingSentinelCard === "function") {
          window.renderWaitingSentinelCard(_curB, nextIdx);
        } else {
          setSentinelText("下一章正在優先生成中（" + formatEtaText(waitInfo) + "），完成後自動接續", true);
        }
        return false;
      }
    } catch (err) {
      console.error("handleAutoNextChapter error:", err);
      setSentinelText("自動換章發生錯誤: " + escapeHtml(err.message || err), true);
      return false;
    } finally {
      window._isAutoGeneratingNextChapter = false;
      const sentinelEl = document.getElementById("scroll-sentinel");
      if (sentinelEl && sentinelEl.parentNode) {
        sentinelEl.parentNode.appendChild(sentinelEl);
      }
    }
  }
  window.handleAutoNextChapter = handleAutoNextChapter;

  let _lastScrollCheckTime = 0;
  async function triggerLoadMore() {
    return await handleAutoNextChapter(false);
  }
  window.triggerLoadMore = triggerLoadMore;

  async function handleAutoScrollCheck() {
    if (localStorage.getItem("xstudy_auto_next_ch") !== "1") return;
    if (state.activeTab !== "recommend") return;
    const now = Date.now();
    if (now - _lastScrollCheckTime < 150) return;
    _lastScrollCheckTime = now;

    const _curB = getCurrentBook();
    if (_curB) {
      const docH = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const ratio = document.documentElement.scrollHeight <= window.innerHeight + 80 ? 1 : (window.scrollY / docH);
      if (ratio >= 0.30) {
        await prefetchNextChapterIfNeeded(_curB, feedTailChapterIdx, true);
      }
    }

    if (window._isAutoGeneratingNextChapter) return;

    const sentinel = document.getElementById("scroll-sentinel");
    if (!sentinel || sentinel.offsetParent === null) return;

    const rect = sentinel.getBoundingClientRect();
    if (rect.top <= window.innerHeight + 250) {
      await triggerLoadMore();
    }
  }
  window.handleAutoScrollCheck = handleAutoScrollCheck;

  let _lastScrollY = 0;
  let _anchorY = 0;
  let _scrollDir = 0; // 1 for down, -1 for up
  let _collapseProgress = 0; // 0 (展開) .. 1 (收合)

  function stepScrollCollapseProgress(prevProgress, deltaY, scrollY, opts) {
    opts = opts || {};
    const topResetY = opts.topResetY !== undefined ? opts.topResetY : 40;
    const collapseRange = Math.max(16, Number(opts.collapseRange) || 120);
    const expandRange = Math.max(16, Number(opts.expandRange) || 96);
    if ((Number(scrollY) || 0) <= topResetY) return 0;
    const prev = Math.max(0, Math.min(1, Number(prevProgress) || 0));
    const dy = Number(deltaY) || 0;
    if (dy === 0) return prev;
    const next = dy > 0 ? prev + dy / collapseRange : prev + dy / expandRange;
    return Math.max(0, Math.min(1, Number(next.toFixed(4))));
  }
  window.stepScrollCollapseProgress = stepScrollCollapseProgress;

  function applyScrollCollapseVar(val) {
    const v = Math.max(0, Math.min(1, Number(val) || 0));
    _collapseProgress = v;
    if (document.documentElement && document.documentElement.style && typeof document.documentElement.style.setProperty === "function") {
      document.documentElement.style.setProperty("--hdr-collapse", String(v));
    }
  }

  function handleHeaderScroll(e) {
    if (Date.now() < suppressHeaderUntil) {
      const target = e.target;
      const isDoc = !target || target === document || target === document.documentElement || target === document.body;
      const currentY = isDoc ? (window.scrollY || document.documentElement.scrollTop || window.pageYOffset || document.body.scrollTop || 0) : (target.scrollTop || 0);
      _lastScrollY = currentY;
      _anchorY = currentY;
      return;
    }
    const target = e.target;
    let currentY = 0;
    const isDoc = !target || target === document || target === document.documentElement || target === document.body;
    const isModal = target && typeof target.closest === "function" && target.closest(".modal, .modal-box, .sheet");

    if (isDoc) {
      currentY = window.scrollY || document.documentElement.scrollTop || window.pageYOffset || document.body.scrollTop || 0;
    } else if (!isModal && target && typeof target.scrollTop === "number" && target.scrollHeight > target.clientHeight + 80 && target.clientHeight > 250) {
      currentY = target.scrollTop;
    } else {
      if (isModal) return;
      currentY = window.scrollY || document.documentElement.scrollTop || window.pageYOffset || document.body.scrollTop || 0;
    }
    if (currentY < 0) return;

    const headerEl = document.querySelector(".smart-header") || document.querySelector(".top-header");
    const deltaY = currentY - _lastScrollY;
    applyScrollCollapseVar(stepScrollCollapseProgress(_collapseProgress, deltaY, currentY));

    if (currentY <= 40) {
      if (headerEl) headerEl.classList.remove("is-hidden");
      document.body.classList.remove("header-hidden");
      _anchorY = currentY;
      _lastScrollY = currentY;
      _scrollDir = 0;
      return;
    }

    const currentDir = currentY > _lastScrollY ? 1 : (currentY < _lastScrollY ? -1 : _scrollDir);

    if (_scrollDir !== 0 && currentDir !== _scrollDir) {
      _anchorY = _lastScrollY;
    }
    _scrollDir = currentDir;

    const accum = currentY - _anchorY;

    if (accum > 18 && currentY > 80) {
      if (headerEl) headerEl.classList.add("is-hidden");
      document.body.classList.add("header-hidden");
      _anchorY = currentY;
    } else if (accum < -55) {
      if (headerEl) headerEl.classList.remove("is-hidden");
      document.body.classList.remove("header-hidden");
      _anchorY = currentY;
    }

    _lastScrollY = currentY;
  }
  window.handleHeaderScroll = handleHeaderScroll;

  function updateAppShellPadding() {
    const headerEl = document.querySelector(".smart-header") || document.querySelector(".top-header");
    const appShell = document.getElementById("app-shell");
    if (headerEl) {
      const computed = getComputedStyle(document.documentElement);
      const uiZoom = parseFloat(computed.getPropertyValue("--ui-zoom")) || 1;
      const chromeZoom = parseFloat(computed.getPropertyValue("--ui-chrome-zoom")) || 1;
      const chromeRatio = chromeZoom / uiZoom;
      const effectiveH = Math.round(headerEl.offsetHeight * chromeRatio);
      document.documentElement.style.setProperty('--smart-header-h', effectiveH + 'px');
      if (appShell) {
        appShell.style.paddingTop = effectiveH + "px";
      }
    }
  }
  window.updateAppShellPadding = updateAppShellPadding;
  window.addEventListener("resize", updateAppShellPadding);

  function showTopHeader() {
    if (Date.now() < suppressHeaderUntil) return;
    const headerEl = document.querySelector(".smart-header") || document.querySelector(".top-header");
    if (headerEl) headerEl.classList.remove("is-hidden");
    document.body.classList.remove("header-hidden");
    applyScrollCollapseVar(0);
  }
  window.showTopHeader = showTopHeader;

  function collectPendingChaptersForBook(b) {
    const targets = [];
    if (!b || !Array.isArray(b.chapters)) return targets;
    const _hasKey = !!getEffectiveApiKey();
    b.chapters.forEach(function (ch, idx) {
      if (ch && ch.status === "skipped") return;
      const cIdx =
        ch.index !== undefined && ch.index !== null
          ? ch.index
          : ch.idx !== undefined && ch.idx !== null
            ? ch.idx
            : idx;
      const cached = chapterCache[chKey(b.id, cIdx)];
      const validCount =
        cached && Array.isArray(cached.posts)
          ? cached.posts.filter(function (p) {
              return (
                p &&
                p.text &&
                p.text.indexOf(
                  "此單元著重於基本觀念的掌握與題型判斷，複習時請特別留意專有名詞定義與標準流程！",
                ) === -1
              );
            }).length
          : Number(ch.postCount || 0);
      const _onlyRaw =
        _hasKey &&
        cached &&
        Array.isArray(cached.posts) &&
        cached.posts.length > 0 &&
        cached.posts.every(function (p) {
          return p && p.handle === "@textbook";
        });
      if (validCount === 0 || _onlyRaw) targets.push(cIdx);
    });
    return targets;
  }
  async function applyResplitBuiltChapters(params) {
    const bookId = params.bookId;
    const bookKey = String(bookId);
    const oldTotalLen = params.oldTotalLen;
    const startPos = params.startPos;
    const endPos = params.endPos;
    const selCount = params.selCount;
    const builtChapters = params.builtChapters;
    const combinedImages = params.combinedImages || {};
    const downstreamSnapshots = params.downstreamSnapshots || [];
    const pageEntries = params.pageEntries || [];
    const totalCharsAll = params.totalCharsAll || 0;

    const liveBook = state.books.find(function (b) { return String(b.id) === bookKey; });
    if (!liveBook || !Array.isArray(liveBook.chapters) || liveBook.chapters.length !== oldTotalLen) {
      showToast("切分期間教材清單已變動，已安全取消寫入", { force: true });
      return { ok: false, reason: "book_changed" };
    }

    const newChaptersMeta = builtChapters.map(function (bc, k) {
      return {
        index: startPos + k, title: bc.title, startPage: bc.startPage, endPage: bc.endPage,
        charCount: bc.rawText.length, visualPages: bc.visualPages, scannedPages: bc.scannedPages,
        status: "pending", postCount: 0, imageCount: 0,
      };
    });

    const delta = newChaptersMeta.length - selCount;
    const newTotalLen = oldTotalLen + delta;
    const rsLive = loadReadingState() || { updatedAt: Date.now(), activeBookId: state.currentBookId || "", activeChapterIdx: state.selectedChapterIdx, chapters: {} };
    if (!rsLive.chapters) rsLive.chapters = {};

    for (let idx = startPos; idx < oldTotalLen; idx++) {
      const oldK = chKey(bookId, idx);
      delete chapterCache[oldK];
      if (state.chapterStats) delete state.chapterStats[oldK];
      delete rsLive.chapters[bookKey + "::" + idx];
    }

    liveBook.chapters.splice(startPos, selCount, ...newChaptersMeta);
    liveBook.chapters.forEach(function (c, i) { c.index = i; });
    liveBook.chapterCount = liveBook.chapters.length;

    for (let k = 0; k < builtChapters.length; k++) {
      const newIdx = startPos + k;
      const newKey = chKey(bookId, newIdx);
      const bc = builtChapters[k];
      const assignedImages = {};
      Object.keys(combinedImages).forEach(function (pgStr) {
        const pgNum = parseInt(pgStr, 10);
        if (!isNaN(pgNum) && pgNum >= bc.startPage && pgNum <= bc.endPage) assignedImages[pgStr] = combinedImages[pgStr];
      });
      chapterCache[newKey] = {
        bookId: bookId, index: newIdx, title: bc.title, rawText: bc.rawText,
        imageMode: liveBook.imageMode || "smart", pageImages: assignedImages, posts: [],
      };
      liveBook.chapters[newIdx].imageCount = Object.keys(assignedImages).length;
      await PersistentDB.setChapter(newKey, chapterCache[newKey]);
    }

    for (let d = 0; d < downstreamSnapshots.length; d++) {
      const snap = downstreamSnapshots[d];
      const newIdx = snap.oldPos + delta;
      const newKey = chKey(bookId, newIdx);
      const migratedCache = Object.assign({}, snap.cache, {
        bookId: bookId, index: newIdx,
        posts: Array.isArray(snap.cache && snap.cache.posts)
          ? snap.cache.posts.map(function (p) { return Object.assign({}, p, { _chIdx: newIdx }); })
          : [],
      });
      chapterCache[newKey] = migratedCache;
      await PersistentDB.setChapter(newKey, migratedCache);
      if (snap.stats) {
        if (!state.chapterStats) state.chapterStats = {};
        state.chapterStats[newKey] = snap.stats;
      }
      if (snap.rs) rsLive.chapters[bookKey + "::" + newIdx] = Object.assign({}, snap.rs, { chIdx: newIdx });
    }

    if (newTotalLen < oldTotalLen) {
      for (let tailIdx = newTotalLen; tailIdx < oldTotalLen; tailIdx++) {
        await PersistentDB.deleteChapter(chKey(bookId, tailIdx));
      }
    }

    const wasReadingThisBook = String(state.currentBookId) === bookKey;
    const curSelIdx = Number(state.selectedChapterIdx);
    let readingAffected = false;
    if (wasReadingThisBook && curSelIdx >= 0) {
      if (curSelIdx > endPos) {
        state.selectedChapterIdx = curSelIdx + delta;
        if (typeof feedTailChapterIdx === "number" && feedTailChapterIdx > endPos) feedTailChapterIdx = feedTailChapterIdx + delta;
      } else if (curSelIdx >= startPos && curSelIdx <= endPos) {
        state.selectedChapterIdx = startPos;
        feedTailChapterIdx = startPos;
        readingAffected = true;
      }
    }
    if (String(rsLive.activeBookId) === bookKey) rsLive.activeChapterIdx = state.selectedChapterIdx;
    rsLive.updatedAt = Date.now();
    saveReadingState(rsLive);

    if (waitingAutoAppendTarget && String(waitingAutoAppendTarget.bookId) === bookKey) {
      const wIdx = Number(waitingAutoAppendTarget.chIdx);
      if (wIdx >= startPos && wIdx <= endPos) waitingAutoAppendTarget = null;
      else if (wIdx > endPos) waitingAutoAppendTarget.chIdx = wIdx + delta;
    }
    if (pendingReturnTarget && String(pendingReturnTarget.bookId) === bookKey) {
      const pIdx = Number(pendingReturnTarget.chIdx);
      if (pIdx >= startPos && pIdx <= endPos) pendingReturnTarget = null;
      else if (pIdx > endPos) pendingReturnTarget.chIdx = pIdx + delta;
    }

    liveBook.updatedAt = Date.now();
    liveBook._imgsSynced = false;
    liveBook._imgsSyncedRev = 0;
    state.updatedAt = Date.now();
    DriveSync.enqueueBook(liveBook.id);
    persistIndexOnly();

    if (Object.keys(combinedImages).length > 0) {
      if (typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected && isGDriveLoggedIn() && DriveSync.hydrated && !DriveSync.cloudVersionBlocked && !DriveSync.inFlight && !drivePushInFlight && !drivePullInFlight && typeof buildImageBookBundle === "function") {
        try {
          const imgBundle = await buildImageBookBundle(liveBook);
          if (imgBundle) {
            await DriveSync.call("save_book_imgs", { bookId: liveBook.id, data: imgBundle });
            liveBook._imgsSynced = true;
            liveBook._imgsSyncedRev = Number(liveBook.bookRev) || 0;
          }
        } catch (e) { console.warn("[executeChapterResplit] 儲存圖片雲端 bundle 失敗:", e); }
      }
    }

    const modalBody = document.getElementById("chapter-adjust-modal-body");
    if (modalBody && modalBody.dataset.resplitBookId === bookKey) closeModal("chapter-adjust-modal");
    if (wasReadingThisBook) {
      if (state.activeTab === "chapters") renderChaptersTab();
      else if (readingAffected) renderFeed(true);
      renderChapterBar();
      updateHeader();
    }
    if (globalThis.XStudy && globalThis.XStudy.pdfSplit && typeof globalThis.XStudy.pdfSplit.recordSplitHabit === "function") {
      globalThis.XStudy.pdfSplit.recordSplitHabit({
        source: "resplit",
        totalPages: pageEntries.length,
        totalChars: totalCharsAll,
        targetChapters: builtChapters.length,
        bookTitle: liveBook.title || bookKey,
      });
    }
    showToast("已重新切分為 " + builtChapters.length + " 個章節（完整保留原文）", { force: true });
    return { ok: true, count: builtChapters.length };
  }
  async function generateAllPendingChapters(btn, opts) {
    opts = opts || {};
    const bookPlans = [];
    let totalChapters = 0;
    for (let i = 0; i < state.books.length; i++) {
      const b = state.books[i];
      const targets = collectPendingChaptersForBook(b);
      if (targets.length > 0) {
        bookPlans.push({ book: b, targets: targets });
        totalChapters += targets.length;
      }
    }
    if (totalChapters === 0) {
      if (!opts.silent) showToast("所有教材章節皆已生成完畢，無須重複排隊");
      return { ok: true, bookCount: 0, chapterCount: 0 };
    }
    if (!opts.skipConfirm) {
      const msg = "確定要將全書櫃 " + bookPlans.length + " 本教材、共 " + totalChapters + " 個未生成章節加入背景生成佇列嗎？\n\n（會消耗 Gemini API 額度；若僅想閱讀特定內容，建議進入該教材單章生成）";
      if (!confirm(msg)) {
        return { ok: false, cancelled: true, bookCount: 0, chapterCount: 0 };
      }
    }
    bookPlans.forEach(function (plan) {
      enqueueChapters(plan.book.id, plan.targets, { silent: true });
    });
    if (!opts.silent) showToast("已將 " + bookPlans.length + " 本教材、共 " + totalChapters + " 章加入生成佇列");
    return { ok: true, bookCount: bookPlans.length, chapterCount: totalChapters };
  }

  const resplittingBookIds = new Set();

  function parseLosslessPagesFromChapters(selectedItems) {
    return XS_PDF_SPLIT.parseLosslessPagesFromChapters(selectedItems);
  }
  function partitionPagesBalanced(pageEntries, targetY) {
    return XS_PDF_SPLIT.partitionPagesBalanced(pageEntries, targetY);
  }
  function splitPagesIntoSubChunks(pageEntries, targetY) {
    return XS_PDF_SPLIT.splitPagesIntoSubChunks(pageEntries, targetY);
  }
  function deriveFallbackTitle(rawText, fallbackIdx) {
    return XS_PDF_SPLIT.deriveFallbackTitle(rawText, fallbackIdx);
  }

  function openChapterResplitModal() {
    return window.XStudy.chaptersUi.openChapterResplitModal(_getChaptersUiDeps());
  }

  async function executeChapterResplit(bookOrId, sortedSelIdxs, targetY) {
    const bookId = typeof bookOrId === "string" ? bookOrId : (bookOrId && bookOrId.id);
    if (!bookId || !sortedSelIdxs || sortedSelIdxs.length === 0) return;
    const bookKey = String(bookId);
    if (resplittingBookIds.has(bookKey)) {
      showToast("此教材正在重新切分中，請稍候完成");
      return;
    }
    if (aiSplittingBookIds.has(bookKey)) {
      showToast("此教材正在背景進行 AI 語意切章與命名，請稍候完成");
      return;
    }
    const initBook = state.books.find(function (b) { return String(b.id) === bookKey; });
    if (!initBook || !Array.isArray(initBook.chapters) || !initBook.chapters.length) return;

    const getChIdx = function (c, i) {
      return (c && c.index !== undefined && c.index !== null) ? Number(c.index) : ((c && c.idx !== undefined && c.idx !== null) ? Number(c.idx) : i);
    };
    const selSet = new Set(sortedSelIdxs.map(Number));
    const selPositions = [];
    initBook.chapters.forEach(function (c, pos) {
      if (selSet.has(getChIdx(c, pos))) selPositions.push(pos);
    });
    if (!selPositions.length) return;
    const startPos = selPositions[0];
    const endPos = selPositions[selPositions.length - 1];
    const selCount = endPos - startPos + 1;
    const oldTotalLen = initBook.chapters.length;
    const safeTargetY = Math.max(1, Math.min(80, parseInt(targetY, 10) || 1));

    const hasBookGenRunning =
      (activeGenTask && String(activeGenTask.bookId) === bookKey) ||
      genQueue.some(function (t) { return String(t.bookId) === bookKey; });
    const confirmMsg = hasBookGenRunning
      ? "此教材目前有進行中或排隊中的生成任務，重新切分會先中止該教材的生成（不影響其他書），清除所選章節舊貼文並保留完整原文。確定要繼續嗎？"
      : "確定要重新切分所選的連續章節嗎？原章節舊貼文將被清除，新章節保留 100% 完整原文並維持待生成狀態。";
    if (!confirm(confirmMsg)) return;

    if (window.__pendingResplitFallback && String(window.__pendingResplitFallback.bookId) === bookKey) {
      window.__pendingResplitFallback = null;
    }
    resplittingBookIds.add(bookKey);
    if (typeof closeModal === "function") closeModal("chapter-adjust-modal");
    showToast("已轉入背景重新切章，可繼續閱讀其他內容", { force: true });
    const resplitAbortCtrl = new AbortController();
    window.__activeResplitTask = {
      bookId: bookKey,
      bookTitle: initBook.title || bookKey,
      stage: "讀取章節原文",
      startedAt: Date.now(),
      abortCtrl: resplitAbortCtrl,
    };
    if (window.__resplitTimerId) clearInterval(window.__resplitTimerId);
    window.__resplitTimerId = setInterval(function () {
      if (window.__activeResplitTask) refreshGenerationUI();
    }, 1000);
    refreshGenerationUI();
    const btn = document.querySelector('[data-action="confirm-chapter-resplit"]');
    if (btn) { btn.disabled = true; btn.textContent = "正在重新切分章節..."; }

    function isResplitAborted() {
      return !!(resplitAbortCtrl.signal.aborted || !window.__activeResplitTask || window.__activeResplitTask.abortCtrl !== resplitAbortCtrl);
    }
    function setResplitStage(stageText) {
      if (window.__activeResplitTask && window.__activeResplitTask.abortCtrl === resplitAbortCtrl) {
        window.__activeResplitTask.stage = stageText;
        refreshGenerationUI();
      }
    }
    try {
      if (hasBookGenRunning) stopBookGeneration(bookId, { silent: true });
      genFailedTasks = (genFailedTasks || []).filter(function (t) { return String(t.bookId) !== bookKey; });

      const selectedItems = [];
      const totalSelToRead = endPos - startPos + 1;
      let readDone = 0;
      for (let pos = startPos; pos <= endPos; pos++) {
        readDone++;
        setResplitStage("讀取章節原文（" + readDone + "/" + totalSelToRead + "）");
        const chMeta = initBook.chapters[pos];
        const cIdx = getChIdx(chMeta, pos);
        const cache = await ensureChapter(bookId, cIdx);
        selectedItems.push({ pos: pos, cIdx: cIdx, chMeta: chMeta, cache: cache });
      }

      const downstreamSnapshots = [];
      const rsBefore = loadReadingState();
      for (let pos = endPos + 1; pos < oldTotalLen; pos++) {
        const chMeta = initBook.chapters[pos];
        const cIdx = getChIdx(chMeta, pos);
        const cache = await ensureChapter(bookId, cIdx);
        const oldK = chKey(bookId, cIdx);
        const oldRsK = bookKey + "::" + cIdx;
        downstreamSnapshots.push({
          oldPos: pos, oldIdx: cIdx, chMeta: chMeta, cache: cache,
          stats: state.chapterStats && state.chapterStats[oldK] ? Object.assign({}, state.chapterStats[oldK]) : null,
          rs: rsBefore && rsBefore.chapters && rsBefore.chapters[oldRsK] ? Object.assign({}, rsBefore.chapters[oldRsK]) : null,
        });
      }

      const combinedImages = {};
      selectedItems.forEach(function (it) {
        if (it.cache && it.cache.pageImages) {
          Object.keys(it.cache.pageImages).forEach(function (pg) { combinedImages[pg] = it.cache.pageImages[pg]; });
        }
      });

      const pageEntries = parseLosslessPagesFromChapters(selectedItems);
      const totalCharsAll = pageEntries.reduce(function (s, p) { return s + p.text.length; }, 0);
      if (pageEntries.length === 0 || (totalCharsAll === 0 && Object.keys(combinedImages).length === 0)) {
        showToast("所選章節無可用原文或圖片資料，已中止並保留原章節", { force: true });
        return;
      }

      const hasKey = !!getEffectiveApiKey();
      let builtChapters = null;
      let aiFailReason = "";

      if (safeTargetY <= pageEntries.length) {
        if (hasKey && totalCharsAll >= 80) {
          try {
            const perPageBudget = Math.max(90, Math.min(550, Math.floor(22000 / pageEntries.length)));
            const digest = pageEntries.map(function (pg) {
              const sn = pg.text.replace(/\s+/g, " ").trim().slice(0, perPageBudget);
              return "[PAGE " + pg.pageNum + "] (" + pg.text.length + "字" + (pg.isScanned ? ",掃描頁" : "") + "): " + (sn || "(純圖／掃描頁)");
            }).join("\n");
            const firstP = pageEntries[0].pageNum;
            const lastP = pageEntries[pageEntries.length - 1].pageNum;
            const schema = {
              type: "OBJECT",
              properties: {
                chapters: {
                  type: "ARRAY",
                  items: {
                    type: "OBJECT",
                    properties: {
                      title: { type: "STRING", description: "精準概括該頁碼區間核心主題的繁體中文章節名稱" },
                      startPage: { type: "INTEGER", description: "起始頁碼" },
                      endPage: { type: "INTEGER", description: "結束頁碼（須大於等於 startPage）" }
                    },
                    required: ["title", "startPage", "endPage"]
                  }
                }
              },
              required: ["chapters"]
            };
            const prompt = [
              "你是一位專業的學術教材主編。請完整閱讀以下從第 " + firstP + " 頁到第 " + lastP + " 頁的逐頁摘要，依語意與主題邊界，將整個範圍不遺漏、不重疊地切分為正好 " + safeTargetY + " 個連續章節。",
              "【硬性規則】：",
              "1. 必須剛好回傳 " + safeTargetY + " 個章節物件。",
              "2. 第 1 章 startPage 必須為 " + firstP + "，最後 1 章 endPage 必須為 " + lastP + "，相鄰章節須嚴格遞增（startPage <= endPage）；若某頁上半屬前章、下半屬後章，可共用該交界頁碼。",
              "3. 每章 title 必須對應「該章實際涵蓋頁碼區間」的內容，嚴禁把前段主題重複命名到後半章節，也不可用「第 1 章」「Part 1」敷衍命名。",
              "【逐頁內容摘要（全範圍共 " + pageEntries.length + " 頁）】：\n" + digest
            ].join("\n\n");
            if (isResplitAborted()) return;
            setResplitStage("AI 語意切分中");
            const res = await callGeminiJSON(prompt, schema, null, { signal: resplitAbortCtrl.signal, noInternalRetry: true });
            if (isResplitAborted()) return;
            if (!res || !Array.isArray(res.chapters) || res.chapters.length !== safeTargetY) {
              throw new Error("AI 回傳章節數不符（預期 " + safeTargetY + " 章）");
            }
            const idxRanges = [];
            for (let k = 0; k < safeTargetY; k++) {
              const item = res.chapters[k] || {};
              const sp = parseInt(item.startPage, 10);
              const ep = parseInt(item.endPage, 10);
              if (isNaN(sp) || isNaN(ep) || sp > ep) throw new Error("AI 回傳無效頁碼區間（P." + sp + "-" + ep + "）");
              const sIdx = k === 0 ? 0 : (idxRanges[k - 1].eIdx + 1);
              let eIdx;
              if (k === safeTargetY - 1) {
                eIdx = pageEntries.length - 1;
              } else {
                let found = pageEntries.findIndex(function (pg) { return pg.pageNum >= ep; });
                if (found === -1) found = pageEntries.length - 1;
                else if (pageEntries[found].pageNum > ep && found > sIdx) found = found - 1;
                eIdx = Math.max(sIdx, Math.min(pageEntries.length - (safeTargetY - k), found));
              }
              if (sIdx > eIdx || sIdx >= pageEntries.length) throw new Error("AI 頁碼切點無法對齊所選頁數");
              idxRanges.push({ sIdx: sIdx, eIdx: eIdx, rawTitle: String(item.title || "").trim() });
            }
            builtChapters = idxRanges.map(function (r, k) {
              const slice = pageEntries.slice(r.sIdx, r.eIdx + 1);
              const rawText = slice.map(function (pg) { return "=== [PAGE " + pg.pageNum + "] ===\n" + pg.text; }).join("\n\n").trim();
              const isGeneric = !r.rawTitle || /^(第\s*\d+\s*章|Part\s*\d+|段落\s*\d+|單元\s*\d+)$/i.test(r.rawTitle);
              return {
                title: isGeneric ? deriveFallbackTitle(rawText, k) : r.rawTitle.slice(0, 64),
                startPage: slice[0].pageNum,
                endPage: slice[slice.length - 1].pageNum,
                rawText: rawText,
                visualPages: slice.filter(function (pg) { return pg.hasVisual && !pg.isScanned; }).map(function (pg) { return pg.pageNum; }),
                scannedPages: slice.filter(function (pg) { return pg.isScanned; }).map(function (pg) { return pg.pageNum; }),
              };
            });
          } catch (err) {
            if (isResplitAborted() || (err && err.name === "AbortError")) return;
            console.warn("[executeChapterResplit] AI split failed:", err);
            aiFailReason = (err && err.message) ? err.message : String(err);
          }
        } else {
          aiFailReason = !hasKey ? "尚未設定 Gemini API Key" : "所選區段為無文字層的純掃描頁";
        }
        if (isResplitAborted()) return;
        if (!builtChapters) {
          window.__pendingResplitFallback = {
            bookId: bookKey,
            bookTitle: initBook.title || bookKey,
            oldTotalLen: oldTotalLen,
            startPos: startPos,
            endPos: endPos,
            selCount: selCount,
            targetY: safeTargetY,
            mode: "balanced",
            reason: aiFailReason || "AI 語意切分未完成",
            downstreamSnapshots: downstreamSnapshots,
            combinedImages: combinedImages,
            pageEntries: pageEntries,
            totalCharsAll: totalCharsAll,
            createdAt: Date.now(),
          };
          refreshGenerationUI();
          showToast(
            "AI 重切分未完成（" + (aiFailReason || "請稍後重試") + "），已保留原章節；可點此或至佇列改用本地均分完成",
            function () { openModal("settings-modal"); switchStab("queue"); },
            { force: true }
          );
          return;
        }
      } else {
        const subChunks = splitPagesIntoSubChunks(pageEntries, safeTargetY);
        let aiTitles = null;
        if (hasKey && totalCharsAll >= 80) {
          try {
            const perChunkBudget = Math.max(120, Math.min(700, Math.floor(20000 / subChunks.length)));
            const digest = subChunks.map(function (ck, i) {
              const sn = ck.rawText.replace(/^===\s*\[PAGE\s*\d+\]\s*===\s*$/gm, "").replace(/\s+/g, " ").trim().slice(0, perChunkBudget);
              return "[段落 " + (i + 1) + " / P." + ck.startPage + "-" + ck.endPage + "]: " + sn;
            }).join("\n");
            const schema = { type: "OBJECT", properties: { titles: { type: "ARRAY", items: { type: "STRING" } } }, required: ["titles"] };
            if (isResplitAborted()) return;
            setResplitStage("AI 命名段落中");
            const res = await callGeminiJSON("請為以下 " + subChunks.length + " 個連續教材段落各自命名一個精準的繁體中文章節標題（不可敷衍編號，必須符合各段實際內容）：\n\n" + digest, schema, null, { signal: resplitAbortCtrl.signal, noInternalRetry: true });
            if (isResplitAborted()) return;
            if (res && Array.isArray(res.titles) && res.titles.length === subChunks.length) aiTitles = res.titles;
            else throw new Error("AI 回傳標題數不符");
          } catch (err) {
            if (isResplitAborted() || (err && err.name === "AbortError")) return;
            aiFailReason = (err && err.message) ? err.message : String(err);
          }
        } else {
          aiFailReason = !hasKey ? "尚未設定 Gemini API Key" : "所選區段文字過少";
        }
        if (!aiTitles) {
          window.__pendingResplitFallback = {
            bookId: bookKey,
            bookTitle: initBook.title || bookKey,
            oldTotalLen: oldTotalLen,
            startPos: startPos,
            endPos: endPos,
            selCount: selCount,
            targetY: safeTargetY,
            mode: "subchunks",
            reason: aiFailReason || "AI 章節命名未完成",
            subChunks: subChunks,
            downstreamSnapshots: downstreamSnapshots,
            combinedImages: combinedImages,
            pageEntries: pageEntries,
            totalCharsAll: totalCharsAll,
            createdAt: Date.now(),
          };
          refreshGenerationUI();
          showToast(
            "AI 重切分未完成（" + (aiFailReason || "請稍後重試") + "），已保留原章節；可點此或至佇列改用本地均分完成",
            function () { openModal("settings-modal"); switchStab("queue"); },
            { force: true }
          );
          return;
        }
        builtChapters = subChunks.map(function (ck, k) {
          const rawT = aiTitles && aiTitles[k] ? String(aiTitles[k]).trim() : "";
          const isGeneric = !rawT || /^(第\s*\d+\s*章|Part\s*\d+|段落\s*\d+)$/i.test(rawT);
          return {
            title: isGeneric ? deriveFallbackTitle(ck.rawText, k) : rawT.slice(0, 64),
            startPage: ck.startPage, endPage: ck.endPage, rawText: ck.rawText,
            visualPages: pageEntries.filter(function (pg) { return pg.pageNum >= ck.startPage && pg.pageNum <= ck.endPage && pg.hasVisual && !pg.isScanned; }).map(function (pg) { return pg.pageNum; }),
            scannedPages: pageEntries.filter(function (pg) { return pg.pageNum >= ck.startPage && pg.pageNum <= ck.endPage && pg.isScanned; }).map(function (pg) { return pg.pageNum; }),
          };
        });
      }

      if (isResplitAborted()) return;
      setResplitStage("寫入新章節資料");
      await applyResplitBuiltChapters({
        bookId: bookId,
        oldTotalLen: oldTotalLen,
        startPos: startPos,
        endPos: endPos,
        selCount: selCount,
        builtChapters: builtChapters,
        combinedImages: combinedImages,
        downstreamSnapshots: downstreamSnapshots,
        pageEntries: pageEntries,
        totalCharsAll: totalCharsAll,
      });
    } catch (fatalErr) {
      console.error("[executeChapterResplit] unexpected error:", fatalErr);
      showToast("重新切分發生錯誤，請稍後再試：" + (fatalErr && fatalErr.message ? fatalErr.message : String(fatalErr)), { force: true });
    } finally {
      resplittingBookIds.delete(bookKey);
      if (window.__activeResplitTask && window.__activeResplitTask.bookId === bookKey) window.__activeResplitTask = null;
      if (window.__resplitTimerId) { clearInterval(window.__resplitTimerId); window.__resplitTimerId = null; }
      refreshGenerationUI();
      if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = "開始重新切章"; }
    }
  }

  // 離開分頁與切換自動補存未上傳佇列與錨點 (visibilitychange / pagehide / beforeunload)
  const flushOnLeave = function () {
    if (window.__xstudyResetting) return;
    if (_readingAnchorScrollTimer) {
      clearTimeout(_readingAnchorScrollTimer);
      _readingAnchorScrollTimer = null;
      captureCurrentReadingAnchor({ immediate: true });
    } else if (_readingSyncTimer) {
      clearTimeout(_readingSyncTimer);
      _readingSyncTimer = null;
      if (typeof persistIndexOnly === "function") {
        persistIndexOnly();
      }
    }
    flushBehaviorSignals({ immediate: true });
    if (
      DriveSync.cfg.autoSync &&
      (DriveSync.dirtyIndex ||
        Object.keys(DriveSync.dirtyBooks).length ||
        Object.keys(DriveSync.deletedBooks).length)
    ) {
      clearTimeout(DriveSync.debounceTimer);
      DriveSync.flush();
    }
  };
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") {
      flushOnLeave();
    } else if (document.visibilityState === "visible") {
      if (typeof checkForAppUpdate === "function") {
        checkForAppUpdate({ silent: true });
      }
      if (!isGDriveLoggedIn()) {
        trySilentGDriveRenew({ notifyOnFail: false });
      } else {
        const now = Date.now();
        if (!drivePullInFlight && activeGenTask === null && genQueue.length === 0 && (now - _lastAutoPullTime > 10000)) {
          _lastAutoPullTime = now;
          if (typeof DriveSync.autoCheckRemoteOnBoot === "function") {
            DriveSync.autoCheckRemoteOnBoot();
          } else {
            handleDrivePull({ silent: true });
          }
        }
        if (DriveSync.cfg && DriveSync.cfg.connected && DriveSync.cfg.autoSync && globalThis.XStudy && globalThis.XStudy.pdfVault && typeof globalThis.XStudy.pdfVault.flushPendingUploads === "function") {
          globalThis.XStudy.pdfVault.flushPendingUploads(getPdfVaultCloudDeps()).catch(function (err) {
            console.error("[PdfVault] 切回前景補傳失敗:", err);
          });
        }
      }
    }
  });
  window.addEventListener("pagehide", flushOnLeave);
  window.addEventListener("beforeunload", flushOnLeave);

  const READING_ACTION_HANDLERS = {
    "nav-home": function (btn, ds) {
      state.view = "home";
      syncTabActiveUI();
      renderFeed(true);
      closeDrawer();
    
    },
    "nav-quiz": function (btn, ds) {
      startRandomQuiz();
      closeDrawer();
    
    },
    "open-progress-modal": function (btn, ds) { openProgressModal(); },
    "jump-progress-chapter": function (btn, ds) {
      const chIdx = parseInt(ds.ch, 10);
      const targetBookId = ds.bookId || state.currentBookId;
      const _b = ds.bookId
        ? (state.books || []).find(function (x) { return String(x.id) === String(targetBookId); })
        : getCurrentBook();
      if (_b && !isNaN(chIdx) && findChapterPosByIdx(_b, chIdx) >= 0) {
        captureCurrentReadingAnchor();
        state.currentBookId = _b.id;
        state.selectedChapterIdx = chIdx;
        state.activeTab = "recommend";
        renderedRounds = 1;
        syncActiveChapterReadingState(_b.id, chIdx);
        touchBookLastRead(_b.id, { skipPersist: true });
        persistIndexOnly();
        renderChapterBar();
        renderFeed(true);
        closeModal("progress-modal");
        setTimeout(function () {
          pregenNextChapterDeep(_b.id, state.selectedChapterIdx);
        }, 1500);
      }
    
    },
    "manual-auto-next": async function (btn, ds) { await handleAutoNextChapter(true); },
    "waiting-smart-quiz": function (btn, ds) { startSmartFillerQuiz(); },
    "waiting-goto-filler": async function (btn, ds) {
      const targetBookId = ds.bookId;
      const targetCh = parseInt(ds.ch, 10);
      const waitBookId = ds.waitBookId;
      const waitCh = parseInt(ds.waitCh, 10);
      const bookTitle = ds.bookTitle || waitBookId;
      const chTitle = ds.chTitle || ("第 " + (waitCh + 1) + " 章");

      if (targetBookId !== undefined && !isNaN(targetCh)) {
        pendingReturnTarget = {
          bookId: waitBookId,
          chIdx: waitCh,
          bookTitle: bookTitle,
          chTitle: chTitle,
          readyNotified: false
        };
        waitingAutoAppendTarget = null;
        if (window._waitingEtaTimer) {
          clearInterval(window._waitingEtaTimer);
          window._waitingEtaTimer = null;
        }
        showToast("已記住原章節，生好後滑完本章將自動接回");
        await jumpToBookChapter(targetBookId, targetCh);
      }
    
    },
    "open-reels": function (btn, ds) {
      openModal("reels-modal");
      updateReelsModalUI();
    
    },
    "switch-tab": function (btn, ds) {
      const _targetTab = ds.tab === "mastered" ? "recommend" : ds.tab;
      if (state.activeTab === "recommend" && _targetTab !== "recommend") {
        captureCurrentReadingAnchor();
      }
      state.activeTab = _targetTab;
      syncTabActiveUI();
      renderFeed(true);
      if (ds.tab === "chapters") {
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            const el = document.querySelector('[data-active-chapter="true"]');
            if (el) {
              el.scrollIntoView({ behavior: "smooth", block: "center" });
            }
          });
        });
      }
    
    },
    "slot-refresh": function (btn, ds) {
      const reel1 = document.getElementById("reel-1");
      const reel2 = document.getElementById("reel-2");
      const reel3 = document.getElementById("reel-3");
      const banner = document.getElementById("slot-banner");
      if (banner) banner.classList.remove("hidden");
      if (reel1) reel1.classList.add("spinning");
      if (reel2) reel2.classList.add("spinning");
      if (reel3) reel3.classList.add("spinning");
      setTimeout(function () {
        const emojis = ["⚡", "🔥", "🎯", "🧠", "📚", "💎", "🌟"];
        const e1 = emojis[Math.floor(Math.random() * emojis.length)];
        const e2 = emojis[Math.floor(Math.random() * emojis.length)];
        const e3 = emojis[Math.floor(Math.random() * emojis.length)];
        if (reel1) {
          reel1.textContent = e1;
          reel1.classList.remove("spinning");
        }
        if (reel2) {
          reel2.textContent = e2;
          reel2.classList.remove("spinning");
        }
        if (reel3) {
          reel3.textContent = e3;
          reel3.classList.remove("spinning");
        }
        const posts = getPostsForCurrentBook();
        if (posts.length) {
          const lucky = posts[Math.floor(Math.random() * posts.length)];
          pinnedPostId = lucky.id;
          window._userClickedGoToTop = true;
          renderFeed(true);
          window.scrollTo({ top: 0, behavior: "smooth" });
          showToast(
            "抽中必考題：「" + (lucky.chapter || "重點考點") + "」已置頂！",
          );
        }
        setTimeout(function () {
          if (banner) banner.classList.add("hidden");
        }, 1800);
      }, 600);
    
    },
    "like": function (btn, ds) {
      const pid = ds && ds.id;
      if (!pid) return;
      if (!state.likes || typeof state.likes !== "object") state.likes = {};
      const newVal = !state.likes[pid];
      state.likes[pid] = newVal;
      recordInteractionTs("likes", pid);
      persistIndexOnly();

      document.querySelectorAll('button[data-action="like"][data-id="' + CSS.escape(pid) + '"], [data-action="like"][data-id="' + pid + '"]').forEach(function(b) {
        b.classList.toggle("liked", newVal);
      });

      if (state.activeTab === "bookmarks" || state.activeTab === "mastered") {
        const _sy = window.scrollY;
        renderFeed(true);
        window.scrollTo(0, _sy);
      }
    
    },
    "rt": function (btn, ds) {
      const pid = ds && ds.id;
      if (!pid) return;
      if (!state.retweets || typeof state.retweets !== "object") state.retweets = {};
      const newVal = !state.retweets[pid];
      state.retweets[pid] = newVal;
      recordInteractionTs("retweets", pid);
      persistIndexOnly();

      document.querySelectorAll('button[data-action="rt"][data-id="' + CSS.escape(pid) + '"], [data-action="rt"][data-id="' + pid + '"]').forEach(function(b) {
        b.classList.toggle("retweeted", newVal);
      });

      if (state.activeTab === "bookmarks" || state.activeTab === "mastered") {
        const _sy = window.scrollY;
        renderFeed(true);
        window.scrollTo(0, _sy);
      }
    
    },
    // shared: bookmark, bm
    "bookmark": function (btn, ds) {
      const pid = ds && ds.id;
      if (!pid) return;
      if (!state.bookmarks || typeof state.bookmarks !== "object") state.bookmarks = {};
      if (!state.retweets || typeof state.retweets !== "object") state.retweets = {};
      if (!state.likes || typeof state.likes !== "object") state.likes = {};
      const newVal = !state.bookmarks[pid];
      state.bookmarks[pid] = newVal;
      state.retweets[pid] = newVal;
      state.likes[pid] = newVal;
      recordInteractionTs("bookmarks", pid);
      recordInteractionTs("retweets", pid);
      recordInteractionTs("likes", pid);

      document.querySelectorAll('button[data-action="bookmark"][data-id="' + CSS.escape(pid) + '"], button[data-action="bm"][data-id="' + CSS.escape(pid) + '"], [data-action="bookmark"][data-id="' + pid + '"], [data-action="bm"][data-id="' + pid + '"]').forEach(function(b) {
        b.innerHTML = newVal ? "<svg class=\"x-ico\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"currentColor\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z\"/></svg>" : "<svg class=\"x-ico\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z\"/></svg>";
        b.classList.toggle("bookmarked", newVal);
      });

      if (typeof persistIndexOnly === "function") persistIndexOnly();
      if (state.activeTab === "bookmarks" || state.activeTab === "mastered") {
        const _sy = window.scrollY;
        renderFeed(true);
        window.scrollTo(0, _sy);
      }
    
    },
    "bm": function (btn, ds) { return ACTION_HANDLERS["bookmark"](btn, ds); },
    "quiz": function (btn, ds) { openQuizModal(ds.id); },
    "quiz-answer": function (btn, ds) {
      handleQuizAnswer(
        ds.postId,
        parseInt(ds.qi, 10),
        parseInt(ds.oi, 10),
        btn,
      );
    
    },
    "reels-answer": function (btn, ds) { handleReelsAnswer(btn); },
    "open-lightbox": function (btn, ds) {
      const imgEl = btn && btn.querySelector("img");
      const fallbackSrc = imgEl ? (imgEl.currentSrc || imgEl.getAttribute("src") || "") : "";
      openLightbox(ds.id, ds.imgGuide, fallbackSrc, btn, ds.page ? parseInt(ds.page, 10) : null);
    
    },
    "toggle-fb": function (btn, ds) {
      const pid = ds && ds.id;
      if (!pid) return;
      const panel = document.getElementById("fb-panel-" + pid);
      if (panel) {
        panel.classList.toggle("hidden");
      }
    
    },
    "toggle-fb-tag": function (btn, ds) {
      const pid = ds.id;
      const tag = ds.tag;
      const panel = document.getElementById("fb-panel-" + pid);
      if (panel) {
        btn.classList.toggle("active");
        const isAct = btn.classList.contains("active");
        if (isAct) {
          btn.style.borderColor = "var(--xblue)";
          btn.style.background = "var(--xblue-soft)";
          btn.style.color = "var(--xblue)";
        } else {
          btn.style.borderColor = "var(--border-strong)";
          btn.style.background = "transparent";
          btn.style.color = "var(--text-muted)";
        }
        const activeTagBtns = panel.querySelectorAll('[data-action="toggle-fb-tag"].active');
        const tags = [];
        activeTagBtns.forEach(function(b) {
          tags.push(b.getAttribute("data-tag"));
        });
        const noteInput = panel.querySelector(".fb-note-input");
        const note = noteInput ? noteInput.value.trim() : "";
        const meta = findPostMeta(pid);
        savePostFeedback(pid, tags, note, meta);
        showToast("回饋標籤已更新");
      }
    
    },
    "save-fb": function (btn, ds) {
      const pid = ds.id;
      const panel = document.getElementById("fb-panel-" + pid);
      if (panel) {
        const activeTagBtns = panel.querySelectorAll('[data-action="toggle-fb-tag"].active');
        const tags = [];
        activeTagBtns.forEach(function(b) {
          tags.push(b.getAttribute("data-tag"));
        });
        const noteInput = panel.querySelector(".fb-note-input");
        const note = noteInput ? noteInput.value.trim() : "";
        const meta = findPostMeta(pid);
        savePostFeedback(pid, tags, note, meta);
        showToast("備註與回饋已成功儲存！");
      }
    
    },
    "next-chapter": function (btn, ds) {
      const _b = getCurrentBook();
      if (_b && _b.chapters && _b.chapters.length) {
        const _nextInfo =
          state.selectedChapterIdx < 0
            ? { ch: _b.chapters[0], chIdx: getChapterIdx(_b.chapters[0], 0) }
            : getNextChapterInfo(_b, state.selectedChapterIdx, false);
        if (_nextInfo && _nextInfo.ch) {
          state.selectedChapterIdx = _nextInfo.chIdx;
          state.activeTab = "recommend";
          renderedRounds = 1;
          renderChapterBar();
          renderFeed(true);
          syncActiveChapterReadingState(_b.id, state.selectedChapterIdx);
          touchBookLastRead(_b.id);
          setTimeout(function () {
            pregenNextChapterDeep(_b.id, state.selectedChapterIdx);
          }, 1500);
        } else showToast("已是本書最後一章");
      }
    
    },
    "toggle-auto-next-ch": function (btn, ds) {
      const on =
        btn && btn.type === "checkbox"
          ? !!btn.checked
          : localStorage.getItem("xstudy_auto_next_ch") !== "1";
      localStorage.setItem("xstudy_auto_next_ch", on ? "1" : "0");
      document
        .querySelectorAll("[data-action=toggle-auto-next-ch]")
        .forEach(function (el) {
          if (el.type === "checkbox") {
            el.checked = on;
          } else {
            el.classList.toggle("is-on", on);
          }
        });
      const sentinel = document.getElementById("scroll-sentinel");
      if (sentinel && state.activeTab === "recommend") {
        if (on) {
          sentinel.textContent = "往下滑動自動接續下一遍複習 ";
          sentinel.title = "點擊手動接續下一章";
        } else {
          sentinel.textContent = "自動換章未開啟，可點擊此處手動載入下一章";
          sentinel.title = "點擊手動載入下一章";
        }
      }
      if (state.activeTab === "recommend") {
        const book = getCurrentBook();
        const feed = document.getElementById("feed-container");
        const roundDiv = document.querySelector(".round-divider");
        if (book && feed) {
          const nextHtml = buildRoundDividerHTML(renderedRounds, book);
          if (roundDiv) {
            if (!nextHtml) roundDiv.remove();
            else {
              const tempDiv = document.createElement("div");
              tempDiv.innerHTML = nextHtml;
              if (tempDiv.firstElementChild) roundDiv.replaceWith(tempDiv.firstElementChild);
            }
          } else if (nextHtml) {
            feed.insertAdjacentHTML("beforeend", nextHtml);
          }
        }
      }
    
    },
    "load-prev-chapter": function () {
      prependPrevChapterIfNeeded();
    },
    "deep": async function (btn, ds) {
      if (btn && (btn.disabled || btn.dataset.loading === "1")) return;
      const pid = ds.id;
      if (window._deepGeneratingIds.has(pid)) {
        showToast("背景正在生成這則詳細資訊，請稍候 1～2 秒再點展開");
        return;
      }
      let p = null;
      let targetCacheKey = null;
      const posts = getPostsForCurrentBook();
      p = posts.find(function (x) {
        return x.id === pid;
      });
      if (!p) {
        const keys = Object.keys(chapterCache);
        for (let i = 0; i < keys.length; i++) {
          const ck = keys[i];
          const cData = chapterCache[ck];
          if (cData && Array.isArray(cData.posts)) {
            const found = cData.posts.find(function (x) {
              return x.id === pid;
            });
            if (found) {
              p = found;
              targetCacheKey = ck;
              if (!p._bookId) p._bookId = state.currentBookId;
              if (p._chIdx === undefined) {
                const parts = ck.split("_");
                const parsedCh = parseInt(parts[parts.length - 1], 10);
                if (!isNaN(parsedCh)) p._chIdx = parsedCh;
              }
              break;
            }
          }
        }
      }
      if (!p) {
        showToast("找不到對應貼文資料，請重新整理後再試");
        return;
      }
      const deepItems = getPostDeepItems(p);
      if (deepItems.length > 0) {
        p.threads = deepItems;
        const card = (btn && btn.closest(".tweet-card")) || document.querySelector('.tweet-card[data-post-id="' + pid + '"]');
        let th = card ? card.querySelector(".thread-children") : document.getElementById("threads-" + pid);
        if (!th && card) {
          card.outerHTML = createTweetHTML(p, p.id === pinnedPostId);
          const newCard = document.querySelector('.tweet-card[data-post-id="' + pid + '"]');
          th = newCard ? newCard.querySelector(".thread-children") : document.getElementById("threads-" + pid);
        }
        if (th) {
          th.classList.toggle("hidden");
          const isHidden = th.classList.contains("hidden");
          if (isHidden) {
            expandedPostIds.delete(pid);
          } else {
            expandedPostIds.add(pid);
          }
          const activeBtn = card ? card.querySelector('[data-action="deep"]') : btn;
          if (activeBtn) {
            activeBtn.innerHTML = isHidden 
              ? '<svg class="x-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg><span>展開</span>' 
              : '<svg class="x-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 15 12 9 18 15"/></svg><span>收合</span>';
          }
          return;
        }
      }
      const oldHtml = btn ? btn.innerHTML : "";
      let success = false;
      const busyDeep = await runWithBusyButton(
        "deep-post-" + pid,
        {
          btn: btn,
          busyLabel: "解析中...",
          startToast: "正在生成深度解析...",
          busyToast: "深度解析進行中，請稍候...",
          showSeconds: false,
          preserveTextOnFinish: true,
        },
        async function () {
      if (btn) {
        btn.dataset.loading = "1";
      }
      try {
        window._deepGeneratingIds.add(pid);
        await ensureChapter(p._bookId, p._chIdx);
        const k = targetCacheKey || chKey(p._bookId, p._chIdx);
        const chData = chapterCache[k];
        const origPost =
          (chData &&
            chData.posts &&
            chData.posts.find(function (x) {
              return x.id === pid;
            })) ||
          p;
        if (!origPost.threads) origPost.threads = [];
        if (!p.threads) p.threads = origPost.threads;
        origPost.threads = getPostDeepItems(origPost);
        p.threads = origPost.threads;
        let newThread = null;
        const rawText = (chData && chData.rawText) || "";
        const book =
          (state.books || []).find(function (b) {
            return b.id === p._bookId;
          }) || getCurrentBook();
        const chMeta = findChapterByIdx(book, p._chIdx);
        const chTitle = (chMeta && chMeta.title) || p.chapter || "核心重點";
        if (getEffectiveApiKey()) {
          const deepSchema = {
            type: "OBJECT",
            properties: {
              author: { type: "STRING" },
              avatar: { type: "STRING" },
              text: { type: "STRING" },
            },
            required: ["author", "avatar", "text"],
          };
          const otherPostsSummary = posts
            .filter(function (x) {
              return x && x.id !== pid && x._chIdx === p._chIdx;
            })
            .slice(0, 12)
            .map(function (x) {
              return "- " + (x.author || "推主") + "：" + String(x.text || "").slice(0, 45).replace(/\n/g, " ");
            })
            .join("\n");
          const prompt = [
            "你是一位超懂梗、語氣輕鬆幽默又一針見血的醫科／理工學長姐。請根據下列考點貼文與章節背景，為學生生成 1 則具體的深度延伸推文（包含深入機制解析、類似考點比較、或常見考試陷阱）：",
            "【章節名稱】： " + chTitle,
            otherPostsSummary ? "【同章其他貼文已涵蓋主題（嚴禁重複或撞題）】：\n" + otherPostsSummary + "\n（注意：只准垂直深挖本則貼文主文省略的細節，保持白話易懂，嚴禁重複上面其他貼文的內容）" : "",
            "【主貼文內容】：\n" + (p.text || ""),
            p.quote && p.quote.text ? "【引文補充】：\n" + p.quote.text : "",
            Array.isArray(p.quizzes) && p.quizzes.length
              ? "【關聯測驗與解析】：\n" +
                p.quizzes
                  .map(function (q) {
                    return "- " + q.q + " (詳解: " + (q.exp || "") + ")";
                  })
                  .join("\n")
              : "",
            rawText ? "【章節原文背景】：\n" + rawText.slice(0, 3500) : "",
            "",
            "請以繁體中文輸出 JSON 物件：",
            "- author: 精準的專家/解析視角稱號（例如「機轉深度剖析」、「考試陷阱防雷」、「類似考點對照」）",
            "- avatar: 1個合適的單一 Emoji（例如 🔬、💡、⚖️、⚠️、🧠）",
            "- text: 120~250字的高含金量深入解析。以 **粗體** 標註核心關鍵詞、列點分明，點出底層機制、容易混淆的觀念或常考陷阱（嚴禁輸出 `<em>`、`<i>`、`<sub>`、`<sup>`、`<br>` 等原始 HTML 標籤，禁止使用反引號（`）包裹中英文專有名詞或公式，斜體一律用 Markdown `*斜體*`）。【雙語輸出鐵律】：所有解析內容一律以流暢繁體中文為主體，凡核心專有名詞、學術術語、英文縮寫或化學／生物／物理代號首次出現時，一律保留原文並採『English（中文）』格式表示（例如 Gibbs free energy（吉布斯自由能）、MCS（多選殖位點）），嚴禁整段英文或裸露未解釋的英文。【公式排版規則】：遇物理、數學、化學方程式或符號（如分數、積分、向量、希臘字母、上下標）時，須依學科語意核對並補齊 PDF 純文字抽取常遺漏的根號（`\\\\sqrt{...}`）、分式、次方與上下標（例如相對論勞倫茲因子分母必含 `\\\\sqrt{1-(v/c)^2}`），並使用標準 LaTeX 語法（行內用 $...$，獨立公式用 $$...$$）；輸出在 JSON 字串中所有反斜線皆須正確雙重跳脫（例如 \\\\sqrt、\\\\frac、\\\\Delta、\\\\theta）。",
          ]
            .filter(Boolean)
            .join("\n\n");
          try {
            const res = await callGeminiJSON(prompt, deepSchema);
            if (res && res.text) {
              newThread = {
                author: String(res.author || "AI 深度解析").slice(0, 30),
                avatar: sanitizeAvatar(res.avatar, "ai"),
                text: String(res.text).trim(),
              };
            }
          } catch (apiErr) {
            console.warn("Gemini API deep-dive failed:", apiErr);
            showToast("AI 深度解析失敗：" + (apiErr.message || "請檢查 API Key"));
          }
        }
        if (!newThread) {
          if (!rawText) {
            showToast("此章節尚無原文內容，已使用離線深度解析");
          }
          newThread = extractOfflineThread(p, chData, chTitle);
        }
        if (newThread) {
          const isDup = origPost.threads.some(function (t) {
            return (
              t &&
              t.text &&
              (t.text.trim() === newThread.text.trim() ||
                t.text.indexOf(newThread.text.slice(0, 40)) !== -1)
            );
          });
          if (isDup) {
            showToast("該深度解析內容已存在，已略過重複新增");
          } else {
            if (getPostDeepItems(origPost).length === 0) {
              origPost.threads.push(newThread);
            }
            p.threads = origPost.threads;
          }
        }
        expandedPostIds.add(pid);
        if (chapterCache[k]) {
          await PersistentDB.setChapter(k, chapterCache[k]);
          DriveSync.enqueueBook(p._bookId);
        }
        const card =
          (btn && btn.closest(".tweet-card")) ||
          document.querySelector('.tweet-card[data-post-id="' + pid + '"]');
        if (card) {
          card.outerHTML = createTweetHTML(p, p.id === pinnedPostId);
          const newCard = document.querySelector('.tweet-card[data-post-id="' + pid + '"]');
          const th = newCard ? newCard.querySelector(".thread-children") : null;
          if (th) {
            th.classList.remove("hidden");
          }
        } else {
          const _sy = window.scrollY;
          renderFeed(true);
          const newCard = document.querySelector('.tweet-card[data-post-id="' + pid + '"]');
          const th = newCard ? newCard.querySelector(".thread-children") : null;
          if (th) {
            th.classList.remove("hidden");
          }
          window.scrollTo(0, _sy);
        }
        showToast("已生成並展開詳細內容！", { force: true });
        success = true;
      } catch (err) {
        console.error("Deep dive error:", err);
        success = false;
      } finally {
        window._deepGeneratingIds.delete(pid);
        if (btn && btn.isConnected) {
          btn.disabled = false;
          btn.dataset.loading = "";
          if (success) {
            btn.innerHTML = '<svg class="x-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 15 12 9 18 15"/></svg><span>收合</span>';
          } else {
            btn.innerHTML = oldHtml;
          }
        }
      }
      return { ok: success };
        }
      );
      if (busyDeep && busyDeep.busy) return;
    
    },
  };

  const CHAPTER_ACTION_HANDLERS = {
    "open-chapter-resplit": function (btn, ds) { openChapterResplitModal(); },
    "open-ch-menu": function (btn, ds) {
      return window.XStudy.chaptersUi.openChapterPopoverMenu(btn, ds, _getChaptersUiDeps());
    },
    "menu-rename-ch": function (btn, ds) {
      closeChPopover();
      closeCustomDialog();
      openRenameChapterDialog(ds.bookId, parseInt(ds.ch, 10));
    
    },
    "menu-regen-density": function (btn, ds) {
      closeChPopover();
      openRegenDensityDialog(ds.bookId, parseInt(ds.ch, 10));
    
    },
    "pick-regen-density": function (btn, ds) {
      const code = normalizeGenDensity(ds.density);
      window._pendingRegenDensity = code;
      document.querySelectorAll('[data-action="pick-regen-density"]').forEach(function (b) {
        b.classList.toggle("active", b.dataset && b.dataset.density === code);
      });
      const descEl = document.getElementById("regen-density-desc");
      if (descEl) descEl.textContent = GEN_DENSITY_PRESETS[code].desc;
    
    },
    "confirm-regen-density": function (btn, ds) {
      const bookId = ds.bookId;
      const chIdx = parseInt(ds.ch, 10);
      const chosen = normalizeGenDensity(window._pendingRegenDensity || state.genDensity);
      const book = (state.books || []).find(function (b) { return String(b.id) === String(bookId); });
      closeCustomDialog();
      if (book && !isNaN(chIdx)) {
        const ch = findChapterByIdx(book, chIdx);
        const k = chKey(book.id, chIdx);
        const existingCache = chapterCache[k] || null;
        const nextCache = existingCache
          ? Object.assign({}, existingCache, {
              bookId: book.id,
              index: chIdx,
              rawText: existingCache.rawText || (ch && ch.rawText) || "",
              posts: [],
              genDensity: chosen,
            })
          : {
              bookId: book.id,
              index: chIdx,
              rawText: (ch && ch.rawText) || "",
              posts: [],
              genDensity: chosen,
            };
        delete nextCache.coverageAudit;
        chapterCache[k] = nextCache;
        if (ch) {
          ch.postCount = 0;
          ch.genDensity = chosen;
          delete ch.coveragePercent;
          if (ch.status === "ready") ch.status = "pending";
        }
        if (typeof loadReadingState === "function" && typeof saveReadingState === "function") {
          const rs = loadReadingState();
          if (rs && rs.chapters && rs.chapters[book.id + "::" + chIdx]) {
            delete rs.chapters[book.id + "::" + chIdx];
            saveReadingState(rs);
          }
        }
        if (String(state.currentBookId) === String(book.id)) {
          waitingAutoAppendTarget = null;
          if (Number(state.selectedChapterIdx) === chIdx && state.activeTab === "recommend") {
            window._userClickedGoToTop = true;
            renderFeed(true);
          }
        }
        if (typeof persistChapterAndBook === "function") {
          Promise.resolve(persistChapterAndBook(book, chIdx)).catch(function () {});
        } else {
          persistIndexOnly();
        }
        enqueueChapters(book.id, [chIdx], { force: true, priority: true, density: chosen });
        showToast("已排入以「" + GEN_DENSITY_PRESETS[chosen].label + "」重寫本章");
      }
    
    },
    "menu-audit-ch": function (btn, ds) {
      closeChPopover();
      auditChapterCoverage(ds.bookId, parseInt(ds.ch, 10), null);
    
    },
    "audit-ch-coverage": function (btn, ds) { auditChapterCoverage(ds.bookId, parseInt(ds.ch, 10), btn); },
    "gen-cov-supplement": function (btn, ds) {
      const cb = document.getElementById("cov-include-omitted");
      const bId = ds.bookId;
      const cIdx = parseInt(ds.ch, 10);
      const cached = chapterCache[chKey(bId, cIdx)];
      if (cached && cached.coverageAudit && cached.coverageAudit.supplementedAt) {
        if (typeof confirm === "function" && !confirm("本章先前已補遺過 " + (Number(cached.coverageAudit.supplementedCount) || 0) + " 則貼文，確定要再次補生成貼文嗎？")) {
          return;
        }
      }
      generateCoverageSupplementPosts(bId, cIdx, { includeOmitted: !!(cb && cb.checked) }, btn);
    },
    "view-ch-coverage": function (btn, ds) { openCoverageAuditDialog(ds.bookId, parseInt(ds.ch, 10)); },
    "view-ch-omitted": function (btn, ds) { openChapterOmittedDialog(ds.bookId, parseInt(ds.ch, 10)); },
    "close-ch-dialog": function (btn, ds) { closeCustomDialog(); },
    "menu-reset-ch": function (btn, ds) {
      closeChPopover();
      closeCustomDialog();
      const btnObj = { dataset: { bookId: ds.bookId, ch: ds.ch } };
      handleAction("reset-ch-rounds", btnObj);
    
    },
    "open-ch": function (btn, ds) {
      const rawCh =
        ds.ch !== undefined
          ? ds.ch
          : ds.chIdx !== undefined
            ? ds.chIdx
            : ds.index;
      const parsed = parseInt(rawCh, 10);
      const targetBook = ds.bookId
        ? (state.books || []).find(function (x) { return String(x.id) === String(ds.bookId); })
        : getCurrentBook();
      if (ds.bookId && !targetBook) return;
      if (targetBook && String(state.currentBookId) !== String(targetBook.id)) {
        captureCurrentReadingAnchor();
        state.currentBookId = targetBook.id;
      }
      state.selectedChapterIdx = isNaN(parsed) ? 0 : parsed;
      if (targetBook && Array.isArray(targetBook.chapters) && targetBook.chapters.length > 0 && findChapterPosByIdx(targetBook, state.selectedChapterIdx) < 0) {
        state.selectedChapterIdx = getChapterIdx(targetBook.chapters[0], 0);
      }
      state.activeTab = "recommend";
      syncActiveChapterReadingState(state.currentBookId, state.selectedChapterIdx);
      touchBookLastRead(state.currentBookId, { skipPersist: true });
      persistIndexOnly();
      syncTabActiveUI();
      if (typeof closeCustomDialog === "function") closeCustomDialog();
      closeModal("library-modal");
      renderChapterBar();
      renderFeed(true);
      if (ds.scrollSupplement === "1") {
        setTimeout(function () {
          const supEl = document.querySelector('[data-cov-supplement="1"]');
          if (supEl && typeof supEl.scrollIntoView === "function") {
            supEl.scrollIntoView({ behavior: "smooth", block: "center" });
          }
        }, 80);
      }
      const curBook = getCurrentBook();
      if (curBook && state.selectedChapterIdx >= 0) {
        setTimeout(function () {
          pregenNextChapterDeep(curBook.id, state.selectedChapterIdx);
        }, 1500);
      }
    
    },
    "gen-ch": function (btn, ds) {
      const rawCh =
        ds.ch !== undefined
          ? ds.ch
          : ds.chIdx !== undefined
            ? ds.chIdx
            : ds.index;
      const targetBookId = ds.bookId || (getCurrentBook() ? getCurrentBook().id : state.currentBookId);
      const book = (state.books || []).find(function (x) {
        return String(x.id) === String(targetBookId);
      }) || (ds.bookId ? null : getCurrentBook());
      const bookId = book ? book.id : targetBookId;
      const chIdx = parseInt(rawCh, 10);
      if (!book || isNaN(chIdx)) return;
      const ch = findChapterByIdx(book, chIdx);
      const cache = chapterCache[chKey(book.id, chIdx)] || null;
      const posts = cache && Array.isArray(cache.posts) ? cache.posts : [];
      const hasExistingPosts = (Array.isArray(posts) && posts.length > 0) || (!cache && Number((ch && ch.postCount) || 0) > 0);
      if (hasExistingPosts) {
        if (!confirm("本章已有貼文，確定要重新生成覆蓋嗎？")) {
          return;
        }
        if (cache) cache.posts = [];
        if (ch) {
          ch.postCount = 0;
          if (ch.status === "ready") ch.status = "pending";
        }
        persistIndexOnly();
      }
      enqueueChapters(bookId, [Number(chIdx)]);
      showToast("已加入生成佇列");
    
    },
    "reset-ch-rounds": function (btn, ds) {
      const bookId = ds.bookId;
      const chIdx = parseInt(ds.ch, 10);
      const b = state.books.find(function (x) {
        return String(x.id) === String(bookId);
      });
      if (b && !isNaN(chIdx) && findChapterByIdx(b, chIdx)) {
        if (confirm("確定要將此章節的複習輪數歸零嗎？")) {
          const k = chKey(bookId, chIdx);
          if (state.chapterStats && state.chapterStats[k]) {
            state.chapterStats[k].rounds = 0;
            state.chapterStats[k].answered = 0;
            state.chapterStats[k].correct = 0;
          }
          b.updatedAt = Date.now();
          persistIndexOnly();
          if (typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected) {
            DriveSync.enqueueIndex();
          }
          if (state.activeTab === "chapters") renderChaptersTab();
          renderChapterBar();
          updateHeader();
          showToast("複習輪數已歸零");
        }
      }
    
    },
    "ai-ch-title": async function (btn, ds) {
      const bookId = ds.bookId;
      const chIdx = parseInt(ds.ch, 10);
      const book = state.books.find(function(b) { return String(b.id) === String(bookId); });
      const titleIn = document.getElementById("dlg-ch-title");
      if (!book || isNaN(chIdx)) return;
      const ch = findChapterByIdx(book, chIdx);
      if (!ch) return;
      const cacheKey = bookId + "_" + chIdx;
      if (aiChTitleCache.length > 0 && aiChLastKey === cacheKey) {
        aiChTitleIdx = (aiChTitleIdx + 1) % aiChTitleCache.length;
        if (titleIn) {
          titleIn.value = aiChTitleCache[aiChTitleIdx];
          showToast("已套用章節名：" + aiChTitleCache[aiChTitleIdx]);
        }
        if (btn) {
          btn.textContent = "AI 命名 (" + (aiChTitleIdx + 1) + "/" + aiChTitleCache.length + ")";
        }
        return;
      }
      const oldBtnText = btn ? btn.textContent : "AI 命名";
      const busyRes = await runWithBusyButton(
        "ai-ch-title",
        {
          btn: btn,
          busyLabel: "AI 命名中",
          busyToast: "AI 正在發想章節標題，請稍候...",
          preserveTextOnFinish: true,
        },
        async function () {
          try {
            aiChLastKey = cacheKey;
        showToast("AI 正在閱讀本章內容並發想標題...");
        const chData = await ensureChapter(bookId, chIdx);
        const rawText = chData && chData.rawText ? String(chData.rawText).slice(0, 2500) : "";
        const postsSummary = chData && Array.isArray(chData.posts) ? chData.posts.map(function(p) { return p.content || p.title || ""; }).join("\n").slice(0, 1500) : "";
        const schema = {
          type: "OBJECT",
          properties: {
            titles: {
              type: "ARRAY",
              items: { type: "STRING" },
              description: "3個簡潔精準的繁體中文短章節名稱（6-16字）"
            }
          },
          required: ["titles"]
        };
        const prompt = `這是一本教材中的某個章節，原標題為「${ch.title}」。以下為該章節的部分原文內容與貼文摘要：\n\n原文前段：\n${rawText}\n\n貼文摘要：\n${postsSummary}\n\n【Prompt 鐵律】\n1. 請根據內容給出 3 個簡潔精準的繁體中文短章節名稱（6–16字）。\n2. 嚴禁敷衍編號（如「第一章」、「Chapter 1」）。\n3. 只回傳 JSON 格式。`;
        const res = await callGeminiJSON(prompt, schema);
        if (res && Array.isArray(res.titles) && res.titles.length > 0) {
          aiChTitleCache = res.titles.map(function(t) { return String(t).trim(); }).filter(Boolean);
        }
        if (!aiChTitleCache.length) {
          aiChTitleCache = [ch.title, "核心精華", "重點解析"];
        }
        aiChTitleIdx = 0;
        if (titleIn && aiChTitleCache.length) {
          titleIn.value = aiChTitleCache[aiChTitleIdx];
          showToast("已套用章節名：" + aiChTitleCache[aiChTitleIdx]);
        }
          } catch (err) {
            console.warn("AI Chapter Naming failed:", err);
            showToast("AI 發想失敗，已使用預設章節名");
            if (!aiChTitleCache.length) {
              aiChTitleCache = [ch.title, "核心精華", "重點解析"];
            }
            aiChTitleIdx = 0;
            if (titleIn) {
              titleIn.value = aiChTitleCache[0];
            }
          }
          return { ok: true };
        },
      );
      if (busyRes && busyRes.busy) return;
      if (btn && btn.isConnected) {
        btn.textContent = aiChTitleCache.length > 0 ? "AI 命名 (1/" + aiChTitleCache.length + ")" : oldBtnText;
      }
    
    },
    "confirm-rename-ch": function (btn, ds) {
      const bookId = ds.bookId;
      const chIdx = parseInt(ds.ch, 10);
      const book = state.books.find(function(b) { return String(b.id) === String(bookId); });
      const titleIn = document.getElementById("dlg-ch-title");
      const newTitle = titleIn ? titleIn.value.trim() : "";
      if (book && newTitle && !isNaN(chIdx)) {
        const ch = findChapterByIdx(book, chIdx);
        if (ch) {
          ch.title = newTitle;
          book.updatedAt = Date.now();
          persistIndexOnly();
          if (typeof persistChapterAndBook === "function") {
            persistChapterAndBook(book, chIdx);
          }
          if (state.activeTab === "chapters" && typeof renderChaptersTab === "function") { renderChaptersTab(); } else { renderFeed(true); }
          renderChapterBar();
          updateHeader();
          closeCustomDialog();
          showToast("章節名稱已更新");
          if (typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected) {
            DriveSync.enqueueIndex();
          }
        }
      } else {
        showToast("請輸入有效的章節名稱");
      }
    
    },
  };

  const LIBRARY_ACTION_HANDLERS = {
    "open-library": function (btn, ds) {
      state.libFolderFilter = "__recent__";
      openModal("library-modal");
      renderLibraryView();
      closeDrawer();
    
    },
    "clear-recent-reads": function () {
      openCustomDialog([
        '<div style="font-size:16px; font-weight:800;">清除最近閱讀紀錄</div>',
        '<div style="font-size:13px; color:var(--text-muted); line-height:1.5; margin:8px 0 12px;">確定要清空「最近閱讀」清單嗎？不會刪除任何已匯入的教材。</div>',
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-primary" data-action="confirm-clear-recent-reads" type="button">確認清除</button>',
        '</div>',
      ].join(""));
    },
    "confirm-clear-recent-reads": function () {
      const libUi = globalThis.XStudy && globalThis.XStudy.libraryUi;
      if (libUi && typeof libUi.clearAllRecentReads === "function") {
        libUi.clearAllRecentReads(_getLibraryUiDeps());
      }
      closeCustomDialog();
      renderLibraryView();
      showToast("已清除所有最近閱讀紀錄", { force: true });
    },
    "lib-filter-folder": function (btn, ds) {
      state.libFolderFilter = ds.fid;
      renderLibraryView();
    
    },
    "lib-gen": function (btn, ds) {
      const bookId = ds.bookId || (getCurrentBook() ? getCurrentBook().id : state.currentBookId);
      const b = state.books.find(function (x) {
        return String(x.id) === String(bookId);
      });
      if (b && Array.isArray(b.chapters)) {
        const pendingIndices = collectPendingChaptersForBook(b);
        if (pendingIndices.length > 0) {
          if (pendingIndices.length > 5 && !confirm("確定要將《" + (b.title || "此教材") + "》共 " + pendingIndices.length + " 個未生成章節加入背景生成佇列嗎？")) {
            return;
          }
          enqueueChapters(b.id, pendingIndices);
          showToast("已將 " + pendingIndices.length + " 章加入生成佇列");
        } else {
          showToast("沒有可生成的新章節（請確認教材含有文字或已填入 Gemini API Key）");
        }
      }
    
    },
    "stop-gen": function (btn, ds) {
      stopAllGeneration();
      showToast("已停止生成");
    
    },
    "queue-clear-toasts": function () {
      if (globalThis.XStudy && globalThis.XStudy.uiKit && typeof globalThis.XStudy.uiKit.clearToastHistory === "function") {
        globalThis.XStudy.uiKit.clearToastHistory();
      }
      if (typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
      showToast("已清除通知紀錄");
    },
    "bind-book-pdf": function (btn, ds) {
      const bookId = String((ds && ds.bookId) || state.currentBookId || "");
      const book = (state.books || []).find(function (b) { return String(b.id) === bookId; });
      if (!book) return;
      const oldInput = document.getElementById("bind-book-pdf-input");
      if (oldInput && oldInput.parentNode) oldInput.parentNode.removeChild(oldInput);
      const input = document.createElement("input");
      input.id = "bind-book-pdf-input";
      input.type = "file";
      input.accept = ".pdf,application/pdf";
      input.style.display = "none";
      input.addEventListener("cancel", function () {
        if (input.parentNode) input.parentNode.removeChild(input);
      });
      input.addEventListener("change", async function () {
        const file = input.files && input.files[0];
        if (input.parentNode) input.parentNode.removeChild(input);
        if (!file) return;
        const vault = globalThis.XStudy && globalThis.XStudy.pdfVault;
        if (!vault || typeof vault.put !== "function") return;
        let pdfPages = 0;
        try {
          const pdfjsLib = await ensurePdfJs();
          const buf = await file.arrayBuffer();
          const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
          pdfPages = Number(doc.numPages) || 0;
          if (doc && typeof doc.destroy === "function") {
            try { doc.destroy(); } catch (e) {}
          }
        } catch (err) {
          console.error("[PdfVault] 檢查補綁 PDF 頁數失敗:", err);
          showToast("無法解析此 PDF 檔案，請確認未損毀", { level: "error" });
          return;
        }
        const maxBookPage = (book.chapters || []).reduce(function (m, c) {
          return Math.max(m, Number(c && c.endPage) || 0);
        }, 0);
        const doBind = async function () {
          const ok = await vault.put(book.id, file, {
            fileName: file.name.replace(/\.[^.]+$/, ""),
            pageCount: pdfPages,
            contentHash: book.contentHash || "",
          });
          if (ok) {
            const stEl = document.getElementById("ch-mgr-pdf-status");
            const btEl = document.getElementById("ch-mgr-pdf-btn");
            if (stEl) {
              const mb = (Number(file.size || 0) / (1024 * 1024)).toFixed(1);
              stEl.textContent = "原 PDF 向量高清已就緒（" + (pdfPages || "?") + " 頁 · " + mb + " MB）";
            }
            if (btEl) btEl.textContent = "更換原 PDF";
            refreshPdfVaultStatsUI();
            refreshChapterMgrPdfStatusUI(book.id);
            showToast("已綁定原 PDF，燈箱放大超過 1.6x 自動啟用向量高清");
            if (typeof vault.uploadToCloud === "function") {
              vault.uploadToCloud(book.id, getPdfVaultCloudDeps(), { manual: false }).catch(function (err) {
                console.error("[PdfVault] 補綁後自動上雲失敗:", err);
              });
            }
          } else {
            showToast("原 PDF 存入本機失敗", { level: "error" });
          }
        };
        if (maxBookPage > 0 && pdfPages > 0 && Math.abs(pdfPages - maxBookPage) > 2) {
          _pendingBindPdfFn = doBind;
          openCustomDialog([
            '<div style="font-size:16px; font-weight:800;">確認補綁原 PDF</div>',
            '<div style="font-size:13px; color:var(--text-muted); line-height:1.6;">所選 PDF 共 <b>' + pdfPages + '</b> 頁，與本書紀錄最高頁碼（<b>' + maxBookPage + '</b> 頁）不一致，可能選錯檔案。確定仍要綁定嗎？</div>',
            '<div class="grid-2">',
            '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
            '  <button class="btn btn-primary" data-action="confirm-bind-book-pdf" type="button">仍要綁定</button>',
            '</div>',
          ].join(""));
        } else {
          await doBind();
        }
      });
      document.body.appendChild(input);
      input.click();
    },
    "upload-book-pdf-cloud": function (btn, ds) {
      const bookId = String((ds && ds.bookId) || state.currentBookId || "");
      const vault = globalThis.XStudy && globalThis.XStudy.pdfVault;
      if (!bookId || !vault || typeof vault.uploadToCloud !== "function") return;
      return runWithBusyButton(
        "upload-pdf-cloud-" + bookId,
        {
          btn: btn,
          busyLabel: "上傳中...",
          busyToast: "原 PDF 正在上傳雲端，請稍候...",
        },
        async function () {
          await vault.uploadToCloud(bookId, getPdfVaultCloudDeps(), { manual: true });
          refreshChapterMgrPdfStatusUI(bookId);
        }
      );
    },
    "confirm-bind-book-pdf": async function () {
      const fn = _pendingBindPdfFn;
      _pendingBindPdfFn = null;
      closeCustomDialog();
      if (typeof fn === "function") await fn();
    },
    "clear-pdf-vault": function () {
      openCustomDialog([
        '<div style="font-size:16px; font-weight:800;">清除原 PDF 高清快取</div>',
        '<div style="font-size:13px; color:var(--text-muted); line-height:1.6;">將清空本機儲存的所有原 PDF 向量檔，但<b>保留全部教材、章節、貼文與點陣圖</b>。清除後燈箱放大超過 1.6x 會退回點陣圖，日後仍可重新補綁。</div>',
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-danger" data-action="confirm-clear-pdf-vault" type="button">確認清除</button>',
        '</div>',
      ].join(""));
    },
    "confirm-clear-pdf-vault": async function () {
      closeCustomDialog();
      const vault = globalThis.XStudy && globalThis.XStudy.pdfVault;
      if (vault && typeof vault.clearAll === "function") {
        await vault.clearAll();
      }
      refreshPdfVaultStatsUI();
      showToast("已清除所有本機原 PDF 快取");
    },
    "confirm-rename-staged": function (btn, ds) {
      const idx = parseInt(ds.sidx, 10);
      const inp = document.getElementById("dlg-book-title") || document.getElementById("rename-staged-input");
      const newName = inp ? inp.value.trim() : "";
      if (!newName) {
        showToast("教材名稱不可為空", { force: true });
        return;
      }
      if (!isNaN(idx) && stagedUploads[idx]) {
        stagedUploads[idx].title = newName;
        closeCustomDialog();
        renderStagedUploads();
        showToast("已重新命名待匯入教材為「" + newName + "」");
      }
    },
    "open-new-folder": function (btn, ds) { openNewFolderDialog(); },
    "confirm-new-folder": function (btn, ds) {
      const nameIn = document.getElementById("new-folder-name");
      const iconIn = document.getElementById("new-folder-icon");
      const name = nameIn ? nameIn.value.trim() : "";
      const icon = (iconIn ? iconIn.value.trim() : "") || "📁";
      if (name) {
        state.folders.push({ id: "f_" + Date.now(), name: name, icon: icon });
        persistIndexOnly();
        renderLibraryView();
        closeCustomDialog();
        showToast("資料夾建立成功");
        if (typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected) {
          DriveSync.enqueueIndex();
        }
      } else {
        showToast("請輸入資料夾名稱");
      }
    
    },
    "ai-folder-emoji": async function (btn, ds) {
      const nameId = (ds && ds.nameId) || "new-folder-name";
      const iconId = (ds && ds.iconId) || "new-folder-icon";
      const nameIn = document.getElementById(nameId);
      const name = nameIn ? nameIn.value.trim() : "";
      if (!name) {
        showToast("請先輸入資料夾名稱");
        return;
      }
      const iconIn = document.getElementById(iconId);
      if (aiFolderEmojiCache.length > 0 && aiFolderLastPromptName === name) {
        aiFolderEmojiIdx = (aiFolderEmojiIdx + 1) % aiFolderEmojiCache.length;
        if (iconIn && aiFolderEmojiCache.length) {
          iconIn.value = aiFolderEmojiCache[aiFolderEmojiIdx];
          showToast("已套用 Emoji：" + aiFolderEmojiCache[aiFolderEmojiIdx]);
        }
        if (btn) {
          btn.textContent = "換下一個 (" + (aiFolderEmojiIdx + 1) + "/" + aiFolderEmojiCache.length + ")";
        }
        return;
      }
      const oldBtnText = btn ? btn.textContent : "AI 選 Emoji";
      const busyRes = await runWithBusyButton(
        "ai-folder-emoji",
        {
          btn: btn,
          busyLabel: "AI 挑選中",
          busyToast: "AI 正在選取適合的圖示，請稍候...",
          preserveTextOnFinish: true,
        },
        async function () {
          try {
            aiFolderLastPromptName = name;
        showToast("AI 正在選取適合的圖示...");
        const schema = {
          type: "OBJECT",
          properties: {
            emojis: {
              type: "ARRAY",
              items: { type: "STRING" },
              description: "5個最適合該資料夾名稱的單一 Emoji 符號"
            }
          },
          required: ["emojis"]
        };
        const prompt = `請為教材資料夾名稱「${name}」提供 5 個最適合且具有代表性的單一 Emoji 符號（例如 🦷, 📚, 🧬 等），只回傳 JSON 格式。`;
        const res = await callGeminiJSON(prompt, schema);
        if (res && Array.isArray(res.emojis) && res.emojis.length > 0) {
          aiFolderEmojiCache = res.emojis.map(function(e) { return String(e).trim(); }).filter(Boolean);
        }
        if (!aiFolderEmojiCache.length) {
          aiFolderEmojiCache = ["📁", "📚", "⭐", "💡", "🎯"];
        }
        aiFolderEmojiIdx = 0;
        if (iconIn && aiFolderEmojiCache.length) {
          iconIn.value = aiFolderEmojiCache[aiFolderEmojiIdx];
          showToast("已套用 Emoji：" + aiFolderEmojiCache[aiFolderEmojiIdx]);
        }
          } catch (err) {
            console.warn("AI Emoji failed:", err);
            showToast("AI 生成失敗，已使用預設 Emoji");
            if (!aiFolderEmojiCache.length) {
              aiFolderEmojiCache = ["📁", "📚", "⭐", "💡", "🎯"];
            }
            aiFolderEmojiIdx = 0;
            if (iconIn) {
              iconIn.value = aiFolderEmojiCache[0];
            }
          }
          return { ok: true };
        },
      );
      if (busyRes && busyRes.busy) return;
      if (btn && btn.isConnected) {
        btn.textContent = aiFolderEmojiCache.length > 0 ? "換下一個 (1/" + aiFolderEmojiCache.length + ")" : oldBtnText;
      }
    
    },
    "ai-book-title": async function (btn, ds) {
      const bookId = ds.bookId;
      const book = state.books.find(function(b) { return b.id === bookId; });
      const titleIn = document.getElementById("dlg-book-title");
      if (!book) return;
      if (aiBookTitleCache.length > 0 && aiBookLastId === bookId) {
        aiBookTitleIdx = (aiBookTitleIdx + 1) % aiBookTitleCache.length;
        if (titleIn) {
          titleIn.value = aiBookTitleCache[aiBookTitleIdx];
          showToast("已套用書名：" + aiBookTitleCache[aiBookTitleIdx]);
        }
        if (btn) {
          btn.textContent = "換下一個 (" + (aiBookTitleIdx + 1) + "/" + aiBookTitleCache.length + ")";
        }
        return;
      }
      const oldBtnText = btn ? btn.textContent : "AI 命名";
      const busyRes = await runWithBusyButton(
        "ai-book-title",
        {
          btn: btn,
          busyLabel: "AI 命名中",
          busyToast: "AI 正在閱讀教材發想書名，請稍候...",
          preserveTextOnFinish: true,
        },
        async function () {
          try {
            aiBookLastId = bookId;
        showToast("AI 正在完整閱讀教材並發想書名...");
        const chapters = book.chapters || [];
        let fullContentParts = [];
        for (let i = 0; i < chapters.length; i++) {
          const ch = chapters[i];
          const idx = ch && ch.index !== undefined && ch.index !== null ? ch.index : (ch && ch.idx !== undefined && ch.idx !== null ? ch.idx : i);
          const chData = await ensureChapter(book.id, idx);
          const chTitle = ch.title || ("第 " + (i + 1) + " 章");
          const chText = chData && chData.rawText ? String(chData.rawText) : "";
          fullContentParts.push("【" + chTitle + "】\n" + chText);
        }
        let combinedText = fullContentParts.join("\n\n");
        if (combinedText.length > 120000 && chapters.length > 0) {
          const maxPerCh = Math.floor(120000 / chapters.length);
          fullContentParts = [];
          for (let i = 0; i < chapters.length; i++) {
            const ch = chapters[i];
            const idx = ch && ch.index !== undefined && ch.index !== null ? ch.index : (ch && ch.idx !== undefined && ch.idx !== null ? ch.idx : i);
            const chData = await ensureChapter(book.id, idx);
            const chTitle = ch.title || ("第 " + (i + 1) + " 章");
            let chText = chData && chData.rawText ? String(chData.rawText) : "";
            if (chText.length > maxPerCh) {
              chText = chText.slice(0, maxPerCh);
            }
            fullContentParts.push("【" + chTitle + "】\n" + chText);
          }
          combinedText = fullContentParts.join("\n\n");
          if (combinedText.length > 120000) {
            combinedText = combinedText.slice(0, 120000);
          }
        }
        const schema = {
          type: "OBJECT",
          properties: {
            titles: {
              type: "ARRAY",
              items: { type: "STRING" },
              description: "5個準確、有辨識度的繁體中文教材名稱候選"
            }
          },
          required: ["titles"]
        };
        const prompt = `這是一本教材，原標題為「${book.title}」。以下為該教材所有章節的完整標題與原文內容：\n\n${combinedText}\n\n【Prompt 鐵律】\n1. 請完整閱讀整份教材內容後，給出 5 個準確、有辨識度的繁體中文教材名稱（涵蓋全書核心主題或學科範圍）。\n2. 嚴禁敷衍編號（如「教材 1」、「筆記 Part 1」、「Lecture 4」原封不動照抄）或過度籠統的標題。\n3. 只回傳 JSON 格式。`;
        const res = await callGeminiJSON(prompt, schema);
        if (res && Array.isArray(res.titles) && res.titles.length > 0) {
          aiBookTitleCache = res.titles.map(function(t) { return String(t).trim(); }).filter(Boolean);
        }
        if (!aiBookTitleCache.length) {
          aiBookTitleCache = [book.title, book.title + "精選", "AI 智慧教材: " + book.title, "核心概念: " + book.title, "速學精華: " + book.title];
        }
        aiBookTitleIdx = 0;
        if (titleIn && aiBookTitleCache.length) {
          titleIn.value = aiBookTitleCache[aiBookTitleIdx];
          showToast("已套用書名：" + aiBookTitleCache[aiBookTitleIdx]);
        }
          } catch (err) {
            console.warn("AI Naming failed:", err);
            showToast("AI 發想失敗，已使用預設書名");
            if (!aiBookTitleCache.length) {
              aiBookTitleCache = [book.title, book.title + "精選", "AI 智慧教材: " + book.title, "核心概念: " + book.title, "速學精華: " + book.title];
            }
            aiBookTitleIdx = 0;
            if (titleIn) {
              titleIn.value = aiBookTitleCache[0];
            }
          }
          return { ok: true };
        },
      );
      if (busyRes && busyRes.busy) return;
      if (btn && btn.isConnected) {
        btn.textContent = aiBookTitleCache.length > 0 ? "換下一個 (1/" + aiBookTitleCache.length + ")" : oldBtnText;
      }
    
    },
    "confirm-rename-book": function (btn, ds) {
      const bookId = ds.bookId;
      const book = state.books.find(function(b) { return b.id === bookId; });
      const titleIn = document.getElementById("dlg-book-title");
      const newTitle = titleIn ? titleIn.value.trim() : "";
      if (book && newTitle) {
        book.title = newTitle;
        book.updatedAt = Date.now();
        persistIndexOnly();
        renderLibraryView();
        closeCustomDialog();
        showToast("教材名稱已更新");
        if (typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected) {
          DriveSync.enqueueIndex();
        }
      } else {
        showToast("請輸入有效的教材名稱");
      }
    
    },
    "confirm-rename-folder": function (btn, ds) {
      const folder = getFolderById(state.libFolderFilter);
      const nameEl = document.getElementById("dlg-rn-name");
      const iconEl = document.getElementById("dlg-rn-icon");
      const name = nameEl ? nameEl.value.trim() : "";
      const icon = iconEl ? iconEl.value.trim() : "";
      if (folder && name) {
        folder.name = name;
        if (icon) folder.icon = icon;
        persistIndexOnly();
        renderLibraryView();
        closeCustomDialog();
        showToast("資料夾已重新命名");
        if (typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected) {
          DriveSync.enqueueIndex();
        }
      } else {
        showToast("請輸入有效的資料夾名稱");
      }
    
    },
    "open-delete-folder": function (btn, ds) { openDeleteFolderDialog(); },
    "confirm-delete-folder": function (btn, ds) {
      deleteFolderById(state.libFolderFilter);
      closeCustomDialog();
    
    },
    "open-book-menu": function (btn, ds) {
      const bookId = ds.bookId;
      const book = state.books.find(function(b) { return String(b.id) === String(bookId); });
      if (!book) return;
      const moveIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
      const pencilIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
      const trashIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>';

      let menuHtml = [
        '<div style="font-size:16px; font-weight:800; padding:4px 4px 12px; border-bottom:1px solid var(--border); margin-bottom:6px;">' + escapeHtml(book.title) + '</div>',
        '<div style="display:flex; flex-direction:column; gap:4px;">',
        '  <button class="x-menu-item" data-action="menu-move-book" data-book-id="' + escapeHtml(bookId) + '" type="button">' + moveIcon + ' 移至資料夾</button>',
        '  <button class="x-menu-item" data-action="menu-rename-book" data-book-id="' + escapeHtml(bookId) + '" type="button">' + pencilIcon + ' 重新命名教材（含 AI）</button>',
        '  <button class="x-menu-item danger" data-action="menu-delete-book" data-book-id="' + escapeHtml(bookId) + '" type="button">' + trashIcon + ' 刪除教材</button>',
        '</div>',
        '<div style="margin-top:10px; border-top:1px solid var(--border); padding-top:10px;"><button class="btn btn-ghost btn-full" data-action="close-dialog" type="button">取消</button></div>',
      ];
      openCustomDialog(menuHtml.join(""));
    
    },
    "menu-move-book": function (btn, ds) {
      closeCustomDialog();
      openMoveBookDialog(ds.bookId);
    
    },
    "menu-rename-book": function (btn, ds) {
      closeCustomDialog();
      openRenameBookDialog(ds.bookId);
    
    },
    "menu-delete-book": function (btn, ds) {
      closeCustomDialog();
      openDeleteBookDialog(ds.bookId);
    
    },
    "confirm-move-book": function (btn, ds) {
      moveBookToFolder(ds.bookId, ds.fid);
      closeCustomDialog();
    
    },
    "confirm-delete-book": async function (btn, ds) {
      await deleteBookCompletely(ds.bookId);
      renderLibraryView();
      closeCustomDialog();
    
    },
  };

  const UPLOAD_ACTION_HANDLERS = {
    "open-upload": function (btn, ds) {
      openModal("upload-modal");
      populateUploadFolderSelect();
    
    },
    "apply-staged-ai-title": function (btn, ds) {
      const sIdx = parseInt(ds.sidx, 10);
      const item = stagedUploads[sIdx];
      if (!item || !item._aiSuggestedTitle) return;
      item.title = item._aiSuggestedTitle;
      renderStagedUploads();
      showToast("已套用建議書名：" + item.title, { force: true });
    },
    "ai-staged-title": async function (btn, ds) {
      const sIdx = parseInt(ds.sidx, 10);
      const item = stagedUploads[sIdx];
      if (!item) return;
      if (!getEffectiveApiKey()) {
        showToast("請先至設定填入 Gemini API Key", { force: true });
        return;
      }
      const res = await runWithBusyButton(
        "ai-staged-title-" + sIdx,
        { btn: btn, busyLabel: "AI 命名中..." },
        function () { return analyzeStagedBookWithAI(item, { forceRefresh: !!(item._aiSuggestedTitle) }); }
      );
      const inp = document.getElementById("dlg-book-title");
      const suggested = (res && res.suggestedTitle) || item._aiSuggestedTitle || "";
      if (inp && suggested) inp.value = suggested;
    },
    "rm-staged": function (btn, ds) {
      const sIdx = parseInt(ds.sidx, 10);
      const removed = stagedUploads.splice(sIdx, 1);
      if (removed && removed[0]) abortStagedAiAnalyze(removed[0]);
      if (removed && removed[0] && removed[0].fileName) {
        Object.keys(fileProgressMap).forEach(function (k) {
          if (k.indexOf(removed[0].fileName) > -1) {
            delete fileProgressMap[k];
          }
        });
      }
      if (!stagedUploads.length) {
        Object.keys(fileProgressMap).forEach(function (k) {
          delete fileProgressMap[k];
        });
      }
      renderParseStatus();
      renderStagedUploads();
    
    },
    "staged-move-top": function (btn, ds) {
      const sIdx = parseInt(ds.sidx, 10);
      reorderStagedUploads(sIdx, 0);
    
    },
    "recommend-staged-split-count": function (btn, ds) {
      const sIdx = parseInt(ds.sidx, 10);
      const item = stagedUploads[sIdx];
      if (!item) return;
      const pages = Array.isArray(item.pages) ? item.pages : [];
      const totalPages = pages.length || (Array.isArray(item.chapters) ? item.chapters.length : 1);
      const totalChars = pages.length
        ? pages.reduce(function (s, p) { return s + String((p && p.text) || "").length; }, 0)
        : (item.chapters || []).reduce(function (s, c) { return s + String((c && c.rawText) || "").length; }, 0);
      const maxTargetY = Math.max(1, totalPages);
      const digest = pages.length
        ? pages.slice(0, 60).map(function (p) { return "[P." + (p.pageNum || 1) + "] " + String(p.text || "").replace(/\s+/g, " ").trim().slice(0, 180); }).join("\n")
        : (item.chapters || []).map(function (c) { return "[" + (c.title || "") + "] " + String(c.rawText || "").replace(/\s+/g, " ").trim().slice(0, 260); }).join("\n");
      const cacheKey = "staged_" + (item.contentHash || item.fileName || sIdx);
      const forceRefresh = !!item._splitRec;
      Promise.resolve(recommendSplitCountWithAI({
        cacheKey: cacheKey,
        bookTitle: item.fileName || "待匯入教材",
        totalPages: totalPages,
        totalChars: totalChars,
        maxTargetY: maxTargetY,
        digest: digest,
        forceRefresh: forceRefresh,
      }, btn)).then(function (rec) {
        if (rec && stagedUploads[sIdx] === item) {
          item._splitRec = rec;
          item._expanded = true;
          renderStagedUploads();
        }
      });
    },
    "apply-staged-split-rec": function (btn, ds) {
      const sIdx = parseInt(ds.sidx, 10);
      const item = stagedUploads[sIdx];
      if (!item || !Array.isArray(item.pages) || !item.pages.length) return;
      const maxCh = Math.max(1, item.pages.length);
      const reqVal = parseInt(ds.count, 10);
      const clamped = Math.max(1, Math.min(maxCh, isNaN(reqVal) ? item.chapters.length : reqVal));
      item.exactChapterCount = clamped;
      item._manualChapterCountEdited = true;
      item._aiAutoAppliedChapters = false;
      item.chapters = splitPagesIntoExactChapters(item.pages, clamped);
      item._expanded = true;
      renderStagedUploads();
      showToast("已套用推薦章數：切分為 " + item.chapters.length + " 章", { force: true });
    },
    "inline-new-folder": function (btn, ds) {
      const sIdx = parseInt(ds.sidx, 10);
      const name = prompt("請輸入新資料夾名稱：");
      if (name && name.trim()) {
        const folderName = name.trim();
        const newFolderId = "f_" + Date.now();
        state.folders.push({ id: newFolderId, name: folderName, icon: "📁" });
        persistIndexOnly();
        populateUploadFolderSelect();
        if (stagedUploads[sIdx]) {
          stagedUploads[sIdx].folderId = newFolderId;
        }
        renderStagedUploads();
        showToast("資料夾建立成功");
        if (typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected) {
          DriveSync.enqueueIndex();
        }
      }
    
    },
    "toggle-staged-expand": function (btn, ds) {
      const sIdx = parseInt(ds.sidx, 10);
      const item = stagedUploads[sIdx];
      if (item) {
        const cur = item._expanded !== undefined ? !!item._expanded : stagedUploads.length <= 1;
        item._expanded = !cur;
        renderStagedUploads();
      }
    
    },
    "upload-commit-save": function (btn, ds) { commitStagedUploads(btn); },
    "pick-upload-files": function (btn, ds) {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = ".pdf,.txt";
      input.onchange = function () {
        if (input.files.length) parseFilesIntoStaged(input.files);
      };
      input.click();
    
    },
  };

  const QUEUE_ACTION_HANDLERS = {
    "hide-queue": function (btn, ds) {
      isQueueBarCollapsed = true;
      const qBar = document.getElementById("queue-bar");
      if (qBar) qBar.classList.add("hidden");
    
    },
    // shared: gen-status-hint, open-gen-queue-modal, open-gen-error-modal
    "gen-status-hint": function (btn, ds) {
      openModal("settings-modal");
      switchStab("queue");
    
    },
    "open-gen-queue-modal": function (btn, ds) { return ACTION_HANDLERS["gen-status-hint"](btn, ds); },
    "open-gen-error-modal": function (btn, ds) { return ACTION_HANDLERS["gen-status-hint"](btn, ds); },
    "queue-stop-all": function (btn, ds) {
      lastGenStoppedAt = Date.now();
      genAbortRequested = true;
      genEpoch++;
      if (activeGenAbortCtrl) { try { activeGenAbortCtrl.abort(); } catch (_) {} }
      if (activeGenTask) {
        const pausedTask = activeGenTask;
        activeGenTask = null;
        activeGenAbortCtrl = null;
        const dup = genQueue.some(function (t) { return String(t.bookId) === String(pausedTask.bookId) && Number(t.chapterIdx) === Number(pausedTask.chapterIdx); });
        if (!dup) genQueue.unshift(pausedTask);
      }
      saveGenQueueSnapshot();
      refreshGenerationUI();
      if (typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
      showToast("已暫停生成，可隨時點「繼續執行」續跑");
    
    },
    "queue-abort-active": function (btn, ds) { abortActiveGenTask(); },
    "queue-remove-item": function (btn, ds) {
      if (ds.qidx !== undefined && ds.qidx !== "") {
        const qIdx = parseInt(ds.qidx, 10);
        if (!isNaN(qIdx) && qIdx >= 0 && qIdx < genQueue.length) {
          genQueue.splice(qIdx, 1);
          saveGenQueueSnapshot(); refreshGenerationUI();
          if (typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
        }
      }
    
    },
    "retry-wait-ch": function (btn, ds) { retryWaitChapter(ds.bookId, ds.ch); },
    "copy-gen-error-log": function (btn, ds) {
      const txt = typeof getGenErrorReportText === "function" ? getGenErrorReportText() : "";
      copyText(txt);
      showToast("已複製生成報錯診斷報告");
    
    },
    "retry-failed-gen": function (btn, ds) {
      retryFailedGenTasks();
      if (typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
    
    },
    "queue-move-top": function (btn, ds) {
      const qIdx = parseInt(ds.qidx, 10);
      if (!isNaN(qIdx) && qIdx > 0 && qIdx < genQueue.length) {
        reorderGenQueue(qIdx, 0);
        showToast("已將該章節置頂插隊");
      }
    
    },
    "queue-clear-all": function (btn, ds) {
      if (!genQueue.length) {
        showToast("待生成佇列目前為空");
        return;
      }
      if (!confirm("確定要清空待生成佇列中的 " + genQueue.length + " 個章節嗎？\n（不影響已生成的貼文與正在執行中的章節）")) {
        return;
      }
      genQueue.length = 0; settingsQueueShowAll = false; saveGenQueueSnapshot(); refreshGenerationUI(); renderSettingsQueueTab();
      showToast("已清空待生成佇列");
    
    },
    "queue-show-all": function (btn, ds) { settingsQueueShowAll = true; renderSettingsQueueTab(); },
    "queue-collapse-list": function (btn, ds) { settingsQueueShowAll = false; renderSettingsQueueTab(); },
    "queue-resume-all": function (btn, ds) { resumeGenQueue(); },
    "abort-resplit-task": function (btn, ds) { abortActiveResplit(); },
    "apply-resplit-fallback": async function (btn, ds) {
      const fb = window.__pendingResplitFallback;
      if (!fb) {
        showToast("目前沒有待處理的重切分退路任務", { force: true });
        return;
      }
      const liveBook = state.books.find(function (b) { return String(b.id) === String(fb.bookId); });
      if (!liveBook || !Array.isArray(liveBook.chapters) || liveBook.chapters.length !== fb.oldTotalLen) {
        window.__pendingResplitFallback = null;
        refreshGenerationUI();
        showToast("教材章節數已變動，已安全取消本地退路寫入並保留目前章節", { force: true });
        return;
      }
      let builtChapters = [];
      if (fb.mode === "subchunks" && Array.isArray(fb.subChunks)) {
        builtChapters = fb.subChunks.map(function (ck, k) {
          return {
            title: deriveFallbackTitle(ck.rawText, k),
            startPage: ck.startPage,
            endPage: ck.endPage,
            rawText: ck.rawText,
            visualPages: (fb.pageEntries || []).filter(function (pg) { return pg.pageNum >= ck.startPage && pg.pageNum <= ck.endPage && pg.hasVisual && !pg.isScanned; }).map(function (pg) { return pg.pageNum; }),
            scannedPages: (fb.pageEntries || []).filter(function (pg) { return pg.pageNum >= ck.startPage && pg.pageNum <= ck.endPage && pg.isScanned; }).map(function (pg) { return pg.pageNum; }),
          };
        });
      } else {
        builtChapters = partitionPagesBalanced(fb.pageEntries || [], fb.targetY).map(function (slice, k) {
          const rawText = slice.map(function (pg) { return "=== [PAGE " + pg.pageNum + "] ===\n" + pg.text; }).join("\n\n").trim();
          return {
            title: deriveFallbackTitle(rawText, k),
            startPage: slice[0].pageNum,
            endPage: slice[slice.length - 1].pageNum,
            rawText: rawText,
            visualPages: slice.filter(function (pg) { return pg.hasVisual && !pg.isScanned; }).map(function (pg) { return pg.pageNum; }),
            scannedPages: slice.filter(function (pg) { return pg.isScanned; }).map(function (pg) { return pg.pageNum; }),
          };
        });
      }
      window.__pendingResplitFallback = null;
      await applyResplitBuiltChapters({
        bookId: fb.bookId,
        oldTotalLen: fb.oldTotalLen,
        startPos: fb.startPos,
        endPos: fb.endPos,
        selCount: fb.selCount,
        builtChapters: builtChapters,
        combinedImages: fb.combinedImages || {},
        downstreamSnapshots: fb.downstreamSnapshots || [],
        pageEntries: fb.pageEntries || [],
        totalCharsAll: fb.totalCharsAll || 0,
      });
      refreshGenerationUI();
    },
    "dismiss-resplit-fallback": function (btn, ds) {
      window.__pendingResplitFallback = null;
      refreshGenerationUI();
      showToast("已保留原章節並捨棄待處理的重切分退路", { force: true });
    },
    "abort-coverage-audit": function (btn, ds) { abortActiveCoverageAudit(); },
    "remove-cov-queue-item": function (btn, ds) {
      const idx = parseInt(ds.idx, 10);
      if (!isNaN(idx) && idx >= 0 && idx < coverageTaskQueue.length) {
        coverageTaskQueue.splice(idx, 1);
        refreshGenerationUI();
        if (typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
      }
    },
    "queue-clear-errors": function (btn, ds) {
      clearGenErrorLogs();
      renderSettingsQueueTab();
    
    },
  };

  const SETTINGS_CLOUD_ACTION_HANDLERS = {
    "open-drawer": function (btn, ds) { openDrawer(); },
    "apply-app-update": function (btn, ds) { applyAppUpdate(); },
    "dismiss-app-update": function (btn, ds) { dismissAppUpdateBanner(); },
    "drive-health-check": function (btn, ds) { runDriveFolderHealthCheck(); },
    "drive-update-readme": function (btn, ds) { syncDriveReadmeFile(null, { force: true }); },
    "drive-cleanup-all": function (btn, ds) { runDriveQuickCleanup(); },
    "drive-folder-switch": function (btn, ds) { switchActiveDriveFolder(ds.folderId); },
    "drive-folder-trash": function (btn, ds) { trashDuplicateDriveFolder(ds.folderId); },
    "drive-folder-merge-trash": function (btn, ds) { mergeAndTrashDuplicateDriveFolder(ds.folderId); },
    "close-drawer": function (btn, ds) { closeDrawer(); },
    "close-modal": function (btn, ds) { closeModal(ds.target); },
    "close-dialog": function (btn, ds) { closeCustomDialog(); },
    "open-settings": function (btn, ds) {
      openModal("settings-modal");
      if (ds.stab) {
        switchStab(ds.stab);
      } else {
        const cloudEl = document.getElementById("stab-cloud");
        if (cloudEl && !cloudEl.classList.contains("hidden") && typeof refreshPdfVaultStatsUI === "function") {
          refreshPdfVaultStatsUI();
        }
      }
      closeDrawer();
    
    },
    "open-faq": function (btn, ds) {
      openModal("settings-modal");
      switchStab("faq");
      closeDrawer();
    
    },
    "open-profile": function (btn, ds) {
      openProfileModal();
      closeDrawer();
    
    },
    "open-edit-profile": function (btn, ds) {
      openModal("edit-profile-modal");
      prefillEditProfile();
    
    },
    "save-profile": function (btn, ds) { saveProfile(); },
    "toggle-theme": function (btn, ds) { toggleTheme(); },
    "toggle-mask": function (btn, ds) { toggleMask(); },
    "set-push-mode": function (btn, ds) { setPushMode(ds.mode); },
    "set-gen-density": function (btn, ds) { setGenDensity(ds.density); },
    "set-push-freq": function (btn, ds) { setPushFreq(parseInt(ds.freq, 10)); },
    "switch-stab": function (btn, ds) { switchStab(ds.stab); },
    "copy-gas": function (btn, ds) { copyGasCode(); },
    "toggle-gas": function (btn, ds) { toggleGasPreview(); },
    "drive-connect": function (btn, ds) { handleDriveConnect(btn); },
    "drive-push": function (btn, ds) { handleDrivePush(btn); },
    "drive-pull": function (btn, ds) { handleDrivePull({ btn: btn }); },
    "create-tm-snapshot": async function (btn, ds) {
      await runWithBusyButton("create-tm-snapshot", {
        btn: btn,
        selector: '[data-action="create-tm-snapshot"]',
        busyLabel: "建立還原點中...",
        busyToast: "正在建立本機還原點，請稍候..."
      }, async function () {
        await saveTimeMachineSnapshot("手動建立還原點", { force: true });
        renderTimeMachineUI();
        showToast("已建立本機時光機還原點");
      });
    
    },
    "restore-tm-snapshot": async function (btn, ds) { await restoreTimeMachineSnapshot(ds.snapId, btn); },
    "download-html": function (btn, ds) { downloadHtmlFile(); },
    "archive-html-drive": function (btn, ds) { archiveHtmlToDrive(btn); },
    "export-json-full": function (btn, ds) { exportJsonFull(btn); },
    "export-json-lite": function (btn, ds) { exportJsonLite(btn); },
    "trigger-import-json": function (btn, ds) {
      const fi = document.getElementById("lib-import-input");
      if (fi) fi.click();
    
    },
    "run-selftest": async function (btn, ds) { await runSelfTest(btn); },
    "open-reset-dialog": function (btn, ds) { openResetDialog(); },
    "confirm-reset-all": function (btn, ds) { confirmResetAll(); },
    "toggle-mute-toast": function (btn, ds) {
      const on = btn
        ? !!btn.checked
        : localStorage.getItem("xstudy_mute_toasts") === "0";
      localStorage.setItem("xstudy_mute_toasts", on ? "1" : "0");
    
    },
    "toggle-pregen-deep": function (btn, ds) {
      const on =
        btn && btn.type === "checkbox"
          ? !!btn.checked
          : !isPregenDeepEnabled();
      localStorage.setItem("xstudy_pregen_deep", on ? "1" : "0");
      document
        .querySelectorAll("[data-action=toggle-pregen-deep]")
        .forEach(function (el) {
          if (el.type === "checkbox") el.checked = on;
        });
      showToast(on ? "已開啟背景預生下一章『詳細資訊』" : "已關閉背景預生『詳細資訊』");
      if (on) {
        setTimeout(function () {
          pregenNextChapterDeep(state.currentBookId, state.selectedChapterIdx);
        }, 300);
      }
    
    },
    "set-font-size": function (btn, ds) {
      const size = ds.size || "sm";
      applyFontSize(size);
      const label = FONT_SCALE_NAMES[size] || "標準";
      showToast("介面縮放已切換為：" + label);
    
    },
  };

  const ACTION_HANDLERS = Object.assign(
    {},
    READING_ACTION_HANDLERS,
    CHAPTER_ACTION_HANDLERS,
    LIBRARY_ACTION_HANDLERS,
    UPLOAD_ACTION_HANDLERS,
    QUEUE_ACTION_HANDLERS,
    SETTINGS_CLOUD_ACTION_HANDLERS
  );

  async function handleAction(action, btn) {
    const ds = btn ? btn.dataset : {};
    const handler = ACTION_HANDLERS[action];
    if (handler) return await handler(btn, ds);
    if (typeof window[action] === "function") {
      return window[action](ds);
    }
  }

  function isPregenDeepEnabled() {
    return localStorage.getItem("xstudy_pregen_deep") !== "0";
  }

  async function pregenNextChapterDeep(bookId, chIdx) {
    if (Date.now() - lastGenStoppedAt < 15000) return;
    if (!isPregenDeepEnabled() || window.__pregenDeepRunning) return;
    if (activeGenTask !== null || genQueue.length > 0 || window._isAutoGeneratingNextChapter) return;
    window.__pregenDeepRunning = true;
    try {
      const book = (state.books || []).find(function (b) {
        return b.id === bookId;
      }) || getCurrentBook();
      if (!book || !book.chapters) return;

      const nextInfo = getNextChapterInfo(book, chIdx, false);
      const targetIndices = nextInfo ? [chIdx, nextInfo.chIdx] : [chIdx];

      for (let c = 0; c < targetIndices.length; c++) {
        if (activeGenTask !== null || genQueue.length > 0 || window._isAutoGeneratingNextChapter || !isPregenDeepEnabled()) break;
        const curTargetIdx = targetIndices[c];
        const targetMeta = findChapterByIdx(book, curTargetIdx);
        if (!targetMeta) continue;

        await ensureChapter(bookId, curTargetIdx);
        if (activeGenTask !== null || genQueue.length > 0 || window._isAutoGeneratingNextChapter || !isPregenDeepEnabled()) break;

        const k = chKey(bookId, curTargetIdx);
        const chData = chapterCache[k];
        if (!chData || !Array.isArray(chData.posts) || chData.posts.length === 0) continue;

        const targetPosts = chData.posts.filter(function (p) {
          return p.threadsChecked !== true && getPostDeepItems(p).length === 0;
        });
        if (targetPosts.length === 0) continue;

        const chTitle = targetMeta.title || "核心重點";
        const rawText = chData.rawText || "";
        const otherSummaries = chData.posts
          .map(function (op, oi) {
            return (oi + 1) + ". " + String(op.text || "").replace(/\s+/g, " ").slice(0, 45);
          })
          .join("\n");

        for (let i = 0; i < targetPosts.length; i++) {
          if (activeGenTask !== null || genQueue.length > 0 || window._isAutoGeneratingNextChapter || !isPregenDeepEnabled()) break;
          const p = targetPosts[i];
          if (!p || window._deepGeneratingIds.has(p.id)) continue;
          if (p.threadsChecked === true || getPostDeepItems(p).length > 0) {
            p.threadsChecked = true;
            continue;
          }

          window._deepGeneratingIds.add(p.id);
          try {
            if (!p.threads) p.threads = [];
            const existingItems = getPostDeepItems(p);
            if (existingItems.length > 0) {
              p.threads = existingItems;
              p.threadsChecked = true;
              continue;
            }

            let newThread = null;
            if (getEffectiveApiKey()) {
              const deepSchema = {
                type: "OBJECT",
                properties: {
                  author: { type: "STRING" },
                  avatar: { type: "STRING" },
                  text: { type: "STRING" },
                },
                required: ["author", "avatar", "text"],
              };
              const prompt = [
                "你是一位超懂梗、語氣輕鬆幽默又一針見血的醫科／理工學長姐。請根據下列考點貼文與章節背景，為學生生成 1 則具體的深度延伸推文（包含深入機制解析、類似考點比較、或常見考試陷阱）：",
                "【章節名稱】： " + chTitle,
                "【主貼文內容】：\n" + (p.text || ""),
                p.quote && p.quote.text ? "【引文補充】：\n" + p.quote.text : "",
                Array.isArray(p.quizzes) && p.quizzes.length
                  ? "【關聯測驗與解析】：\n" +
                    p.quizzes
                      .map(function (q) {
                        return "- " + q.q + " (詳解: " + (q.exp || "") + ")";
                      })
                      .join("\n")
                  : "",
                otherSummaries ? "【同章其他貼文主題摘要（防重複機制）】：\n" + otherSummaries : "",
                rawText ? "【章節原文背景】：\n" + rawText.slice(0, 3500) : "",
                "",
                "請以繁體中文輸出 JSON 物件：",
                "- author: 精準的專家/解析視角稱號（例如「機轉深度剖析」、「考試陷阱防雷」、「類似考點對照」）",
                "- avatar: 1個合適的單一 Emoji（例如 🔬、💡、⚖️、⚠️、🧠）",
                "- text: 120~250字的高含金量深入解析。以 **粗體** 標註核心關鍵詞、列點分明，點出底層機制、容易混淆的觀念或常考陷阱（嚴禁輸出 `<em>`、`<i>`、`<sub>`、`<sup>`、`<br>` 等原始 HTML 標籤，禁止使用反引號（`）包裹中英文專有名詞或公式，斜體一律用 Markdown `*斜體*`）。【重要】：每則貼文務必產出 1 則實質有價值的深度解析，不可回傳空字串。【雙語輸出鐵律】：所有解析內容一律以流暢繁體中文為主體，凡核心專有名詞、學術術語、英文縮寫或化學／生物／物理代號首次出現時，一律保留原文並採『English（中文）』格式表示（例如 Gibbs free energy（吉布斯自由能）、MCS（多選殖位點）），嚴禁整段英文或裸露未解釋的英文。【公式排版規則】：遇物理、數學、化學方程式或符號（如分數、積分、向量、希臘字母、上下標）時，須依學科語意核對並補齊 PDF 純文字抽取常遺漏的根號（`\\\\sqrt{...}`）、分式、次方與上下標（例如相對論勞倫茲因子分母必含 `\\\\sqrt{1-(v/c)^2}`），並使用標準 LaTeX 語法（行內用 $...$，獨立公式用 $$...$$）；輸出在 JSON 字串中所有反斜線皆須正確雙重跳脫（例如 \\\\sqrt、\\\\frac、\\\\Delta、\\\\theta）。",
              ]
                .filter(Boolean)
                .join("\n\n");
              try {
                const res = await callGeminiJSON(prompt, deepSchema);
                if (res && typeof res.text === "string" && res.text.trim()) {
                  newThread = {
                    author: String(res.author || "AI 深度解析").slice(0, 30),
                    avatar: sanitizeAvatar(res.avatar, "ai"),
                    text: String(res.text).trim(),
                  };
                }
              } catch (apiErr) {
                console.warn("Pregen Gemini API failed:", apiErr);
              }
            }
            if (!newThread && !getEffectiveApiKey()) {
              newThread = extractOfflineThread(p, chData, chTitle);
            }
            if (newThread && newThread.text && newThread.text.trim()) {
              if (getPostDeepItems(p).length === 0) {
                p.threads.push(newThread);
              }
              p.threadsChecked = true;
              if (chapterCache[k]) {
                await PersistentDB.setChapter(k, chapterCache[k]);
                DriveSync.enqueueBook(bookId);
              }
              const thEl = document.getElementById("threads-" + p.id);
              if (thEl) {
                const updatedThreads = getPostDeepItems(p);
                thEl.innerHTML = updatedThreads.map(function (t) {
                  return (
                    '<div class="thread-child"><div style="display:flex; align-items:center; gap:6px; margin-bottom:4px;"><div class="avatar avatar-sm">' +
                    escapeHtml(sanitizeAvatar(t.avatar, t.author)) +
                    '</div><span style="font-weight:800; font-size:13px;">' +
                    escapeHtml(t.author) +
                    '</span><span style="font-size:11px; color:var(--text-muted); font-weight:700;">深讀延伸</span></div><div style="white-space:pre-line;">' +
                    renderHighlightText(t.text) +
                    "</div></div>"
                  );
                }).join("");
              }
            }
          } catch (err) {
            console.warn("Pregen deep error for post:", err);
          } finally {
            window._deepGeneratingIds.delete(p.id);
          }
          await new Promise(function (resolve) {
            setTimeout(resolve, 1200);
          });
        }
      }
    } catch (e) {
      console.warn("pregenNextChapterDeep error:", e);
    } finally {
      window.__pregenDeepRunning = false;
    }
  }

  window.addEventListener("DOMContentLoaded", async function () {
    let pressTimer = null;
    let pressStartX = 0;
    let pressStartY = 0;
    let isLongPressTriggered = false;

    function handleLongPressAction(targetEl) {
      if (!targetEl) return;
      if (targetEl.id === "header-title-btn") {
        const b = getCurrentBook();
        if (b) openRenameBookDialog(b.id);
      } else if (targetEl.dataset && targetEl.dataset.chapterRow === "true") {
        openRenameChapterDialog(targetEl.dataset.bookId, parseInt(targetEl.dataset.ch, 10));
      } else if (targetEl.dataset && targetEl.dataset.bookId) {
        openRenameBookDialog(targetEl.dataset.bookId);
      }
      setTimeout(function () { isLongPressTriggered = false; }, 350);
    }

    document.addEventListener("mousedown", function(e) {
      const rawBookCard = e.target.closest(".book-card[data-book-id]");
      const bookCard = rawBookCard && !rawBookCard.closest("#library-list") ? rawBookCard : null;
      const chCard = e.target.closest('.book-card.x-list-row[data-chapter-row="true"]');
      const headerBtn = e.target.closest("#header-title-btn");
      const targetEl = bookCard || chCard || headerBtn;
      if (!targetEl) return;
      if (targetEl !== headerBtn && (e.target.closest("button") || e.target.closest("input"))) return;
      pressStartX = e.clientX;
      pressStartY = e.clientY;
      isLongPressTriggered = false;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(function() {
        isLongPressTriggered = true;
        handleLongPressAction(targetEl);
      }, 1000);
    });

    document.addEventListener("mousemove", function(e) {
      if (!pressTimer) return;
      if (Math.abs(e.clientX - pressStartX) > 8 || Math.abs(e.clientY - pressStartY) > 8) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    });

    document.addEventListener("mouseup", function(e) {
      clearTimeout(pressTimer);
      pressTimer = null;
    });

    document.addEventListener("touchstart", function(e) {
      const rawBookCard = e.target.closest(".book-card[data-book-id]");
      const bookCard = rawBookCard && !rawBookCard.closest("#library-list") ? rawBookCard : null;
      const chCard = e.target.closest('.book-card.x-list-row[data-chapter-row="true"]');
      const headerBtn = e.target.closest("#header-title-btn");
      const targetEl = bookCard || chCard || headerBtn;
      if (!targetEl) return;
      if (targetEl !== headerBtn && (e.target.closest("button") || e.target.closest("input"))) return;
      const touch = e.touches[0];
      pressStartX = touch.clientX;
      pressStartY = touch.clientY;
      isLongPressTriggered = false;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(function() {
        isLongPressTriggered = true;
        handleLongPressAction(targetEl);
      }, 1000);
    }, { passive: true });

    document.addEventListener("touchmove", function(e) {
      if (!pressTimer) return;
      const touch = e.touches[0];
      if (Math.abs(touch.clientX - pressStartX) > 8 || Math.abs(touch.clientY - pressStartY) > 8) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    }, { passive: true });

    document.addEventListener("touchend", function(e) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }, { passive: true });

    // Button long-press explanation tooltip
    let tipTimer = null;
    let tipEl = null;
    let isTipTriggered = false;
    let tipStartX = 0;
    let tipStartY = 0;
    function removeTipEl() {
      if (tipEl && tipEl.parentNode) tipEl.remove();
      tipEl = null;
      if (tipTimer) clearTimeout(tipTimer);
      tipTimer = null;
    }

    document.addEventListener("touchstart", function(e) {
      const tipBtn = e.target.closest("button[data-tip], button[aria-label], button[title], a[data-tip], a[title]");
      if (!tipBtn || tipBtn.id === "header-title-btn") return;
      const tipText = tipBtn.getAttribute("data-tip") || tipBtn.getAttribute("title") || tipBtn.getAttribute("aria-label") || "";
      if (!tipText || tipText === tipBtn.textContent.trim()) return;
      removeTipEl();
      const touch = e.touches[0];
      tipStartX = touch.clientX;
      tipStartY = touch.clientY;
      tipTimer = setTimeout(function() {
        tipEl = document.createElement("div");
        tipEl.id = "x-longpress-tip";
        tipEl.className = "x-longpress-tip";
        tipEl.textContent = tipText;
        document.body.appendChild(tipEl);

        const rect = tipBtn.getBoundingClientRect();
        const tRect = tipEl.getBoundingClientRect();
        const cz = parseFloat(getComputedStyle(tipEl).zoom) || 1;
        let left = rect.left + (rect.width - tRect.width) / 2;
        let top = rect.top - tRect.height - 8;
        if (top < 12) top = rect.bottom + 8;
        if (left < 12) left = 12;
        if (left + tRect.width > window.innerWidth - 12) left = window.innerWidth - tRect.width - 12;

        tipEl.style.left = (left / cz) + "px";
        tipEl.style.top = (top / cz) + "px";

        isTipTriggered = true;
        setTimeout(function () { isTipTriggered = false; }, 400);
        setTimeout(removeTipEl, 1400);
      }, 500);
    }, { passive: true });

    document.addEventListener("touchmove", function(e) {
      if (!tipTimer) return;
      const touch = e.touches[0];
      if (Math.abs(touch.clientX - tipStartX) > 8 || Math.abs(touch.clientY - tipStartY) > 8) {
        if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
      }
    }, { passive: true });

    document.addEventListener("touchend", function() {
      if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
    }, { passive: true });

    document.addEventListener("touchcancel", function() {
      if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
    }, { passive: true });

    document.addEventListener("mousedown", function(e) {
      const tipBtn = e.target.closest("button[data-tip], button[aria-label], button[title], a[data-tip], a[title]");
      if (!tipBtn || tipBtn.id === "header-title-btn") return;
      const tipText = tipBtn.getAttribute("data-tip") || tipBtn.getAttribute("title") || tipBtn.getAttribute("aria-label") || "";
      if (!tipText || tipText === tipBtn.textContent.trim()) return;
      removeTipEl();
      tipStartX = e.clientX;
      tipStartY = e.clientY;
      tipTimer = setTimeout(function() {
        tipEl = document.createElement("div");
        tipEl.id = "x-longpress-tip";
        tipEl.className = "x-longpress-tip";
        tipEl.textContent = tipText;
        document.body.appendChild(tipEl);

        const rect = tipBtn.getBoundingClientRect();
        const tRect = tipEl.getBoundingClientRect();
        const cz = parseFloat(getComputedStyle(tipEl).zoom) || 1;
        let left = rect.left + (rect.width - tRect.width) / 2;
        let top = rect.top - tRect.height - 8;
        if (top < 12) top = rect.bottom + 8;
        if (left < 12) left = 12;
        if (left + tRect.width > window.innerWidth - 12) left = window.innerWidth - tRect.width - 12;

        tipEl.style.left = (left / cz) + "px";
        tipEl.style.top = (top / cz) + "px";

        isTipTriggered = true;
        setTimeout(function () { isTipTriggered = false; }, 400);
        setTimeout(removeTipEl, 1400);
      }, 500);
    });

    document.addEventListener("mousemove", function(e) {
      if (!tipTimer) return;
      if (Math.abs(e.clientX - tipStartX) > 8 || Math.abs(e.clientY - tipStartY) > 8) {
        if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
      }
    });

    document.addEventListener("mouseup", function() {
      if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
    });

    document.addEventListener("contextmenu", function(e) {
      const bookCard = e.target.closest(".book-card[data-book-id]");
      const chCard = e.target.closest('.book-card.x-list-row[data-chapter-row="true"]');
      const headerBtn = e.target.closest("#header-title-btn");
      const targetEl = bookCard || chCard || headerBtn;
      if (!targetEl) return;
      if (targetEl !== headerBtn && (e.target.closest("button") || e.target.closest("input"))) return;
      e.preventDefault();
      handleLongPressAction(targetEl);
    });

    document.addEventListener("click", function(e) {
      if (!e.target.closest("#ch-popover-menu") && !e.target.closest('[data-action="open-ch-menu"]')) {
        closeChPopover();
      }
      const backdrop = e.target.closest(".modal-backdrop");
      if (backdrop && e.target === backdrop) {
        const id = backdrop.id;
        if (id === "library-modal" || (id && id !== "quiz-modal" && id !== "reels-modal")) {
          closeModal(id);
        }
      }
    });

    window.addEventListener("scroll", function() {
      const p = document.getElementById("ch-popover-menu");
      if (p && p.dataset && p.dataset.openedAt && Date.now() - Number(p.dataset.openedAt) < 180) return;
      closeChPopover();
    }, { passive: true });

    document.addEventListener("pointerdown", function () {
      isLongPressTriggered = false;
      isTipTriggered = false;
    }, true);

    document.addEventListener("click", async function(e) {
      if (isTipTriggered) {
        e.stopImmediatePropagation();
        e.preventDefault();
        isTipTriggered = false;
        return;
      }
      if (isLongPressTriggered) {
        if (e.target.closest("#custom-dialog, .modal-backdrop, .x-popover-menu")) {
          isLongPressTriggered = false;
        } else {
          e.stopImmediatePropagation();
          e.preventDefault();
          isLongPressTriggered = false;
          return;
        }
      }
      const card = e.target.closest(".book-card[data-book-id]");
      if (!card) return;
      if (card.dataset && card.dataset.chapterRow === "true") return;
      if (e.target.closest("button")) return;
      const bookId = card.dataset.bookId;
      if (!bookId) return;

      await openBookById(bookId);
    }, true);

    applyTheme();
    try {
      const savedFontSize = localStorage.getItem("xstudy_font_size") || "sm";
      applyFontSize(savedFontSize);
    } catch (e) {
      applyFontSize("sm");
    }
    const _mt = document.getElementById("set-mute-toast-toggle");
    if (_mt) _mt.checked = localStorage.getItem("xstudy_mute_toasts") !== "0";
    const _pd = document.getElementById("toggle-pregen-deep");
    if (_pd) _pd.checked = isPregenDeepEnabled();

    // Load saved state from PersistentDB if available
    try {
      const savedProfile = await PersistentDB.getKV("profile_v3");
      if (savedProfile) {
        if (savedProfile.profile)
          state.profile = Object.assign(state.profile, savedProfile.profile);
        if (Array.isArray(savedProfile.folders))
          state.folders = savedProfile.folders;
        if (Array.isArray(savedProfile.books))
          state.books = savedProfile.books;
        if (savedProfile.currentBookId !== undefined && savedProfile.currentBookId !== null)
          state.currentBookId = savedProfile.currentBookId;
        if (state.books.length === 0) {
          state.currentBookId = "";
          state.selectedChapterIdx = 0;
        }
        if (savedProfile.selectedChapterIdx !== undefined && savedProfile.selectedChapterIdx !== null) {
          const _spChIdx = Number(savedProfile.selectedChapterIdx);
          if (!isNaN(_spChIdx) && _spChIdx >= -1) state.selectedChapterIdx = _spChIdx;
        }
        if (savedProfile.darkMode !== undefined)
          state.darkMode = !!savedProfile.darkMode;
        if (savedProfile.maskKeywords !== undefined)
          state.maskKeywords = !!savedProfile.maskKeywords;
        if (savedProfile.autoPruneUnusedImages !== undefined)
          state.autoPruneUnusedImages = !!savedProfile.autoPruneUnusedImages;
        if (savedProfile.pushMode) state.pushMode = savedProfile.pushMode;
      if (savedProfile.genDensity) state.genDensity = normalizeGenDensity(savedProfile.genDensity);
      syncGenDensityUI();
        if (savedProfile.pushFreq) state.pushFreq = savedProfile.pushFreq;
        if (savedProfile.likes)
          state.likes = Object.assign(state.likes, savedProfile.likes);
        if (savedProfile.retweets)
          state.retweets = Object.assign(state.retweets, savedProfile.retweets);
        if (savedProfile.bookmarks)
          state.bookmarks = Object.assign(
            state.bookmarks,
            savedProfile.bookmarks,
          );
        if (savedProfile.interactionTs && typeof savedProfile.interactionTs === "object") {
          state.interactionTs = {
            likes: Object.assign({}, savedProfile.interactionTs.likes || {}),
            bookmarks: Object.assign({}, savedProfile.interactionTs.bookmarks || {}),
            retweets: Object.assign({}, savedProfile.interactionTs.retweets || {}),
          };
        }
        if (savedProfile.quizResults)
          state.quizResults = Object.assign(
            state.quizResults,
            savedProfile.quizResults,
          );
        if (savedProfile.chapterStats)
          state.chapterStats = Object.assign(
            state.chapterStats || {},
            savedProfile.chapterStats,
          );
        if (savedProfile.combo !== undefined) state.combo = savedProfile.combo;
        if (savedProfile.maxCombo !== undefined)
          state.maxCombo = savedProfile.maxCombo;
        if (savedProfile.totalAnswered !== undefined)
          state.totalAnswered = savedProfile.totalAnswered;
        if (savedProfile.totalCorrect !== undefined)
          state.totalCorrect = savedProfile.totalCorrect;
      }
    } catch (e) {
      console.error("[DB] 開機讀取 profile 失敗:", e);
    }

    if (state.activeTab === "mastered") {
      state.activeTab = "recommend";
    }

    loadBehaviorSignals();
    startBehaviorTimer();

    const _bootRS = loadReadingState();
    if (_bootRS && _bootRS.activeBookId) {
      const _bootBook = (state.books || []).find(function (b) {
        return String(b.id) === String(_bootRS.activeBookId);
      });
      if (_bootBook) {
        state.currentBookId = _bootBook.id;
        const _rsChIdx = Number(_bootRS.activeChapterIdx);
        if (!isNaN(_rsChIdx) && _rsChIdx >= 0 && findChapterPosByIdx(_bootBook, _rsChIdx) >= 0) {
          state.selectedChapterIdx = _rsChIdx;
        }
      }
    }
    const _curBootBook = getCurrentBook();
    if (_curBootBook && Array.isArray(_curBootBook.chapters) && _curBootBook.chapters.length > 0 && state.selectedChapterIdx >= 0 && findChapterPosByIdx(_curBootBook, state.selectedChapterIdx) < 0) {
      state.selectedChapterIdx = getChapterIdx(_curBootBook.chapters[0], 0);
    }

    // Preload current book chapters
    await loadBookChapters(getCurrentBook());

    // Update UI elements
    applyTheme();
    const _maskToggleBoot = document.getElementById("set-mask-toggle");
    if (_maskToggleBoot) _maskToggleBoot.checked = !!state.maskKeywords;
    updateHeader();
    updateAppShellPadding();
    updateDrawerInfo();
    syncTabActiveUI();
    renderChapterBar();
    renderFeed(true);
    updateReelsModalUI();

    // Listen for import file change
    const imp = document.getElementById("lib-import-input");
    if (imp) {
      imp.addEventListener("change", function () {
        if (imp.files && imp.files.length) handleImportJsonFile(imp.files[0]);
      });
    }

    // Initialize DriveSync from storage and auto check remote in background
    await initDriveSyncFromStorage();
    if (typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected && DriveSync.cfg.autoSync && isGDriveLoggedIn()) {
      if (globalThis.XStudy && globalThis.XStudy.pdfVault && typeof globalThis.XStudy.pdfVault.flushPendingUploads === "function") {
        globalThis.XStudy.pdfVault.flushPendingUploads(getPdfVaultCloudDeps()).catch(function (err) {
          console.error("[PdfVault] 冷開機補傳失敗:", err);
        });
      }
    }
    if (state.currentBookId && typeof prewarmLocalPdfForBook === "function") {
      prewarmLocalPdfForBook(state.currentBookId, window.__bookSwitchSeq || 0);
    }

    setTimeout(function () {
      try {
        if (typeof getSavedGenQueueCount === "function") {
          const cnt = getSavedGenQueueCount();
          if (cnt > 0) {
            showToast("上次還有 " + cnt + " 章尚未生成，點此繼續", function () {
              if (typeof resumeSavedGenQueue === "function") resumeSavedGenQueue();
            });
          }
        }
      } catch (e) {}
    }, 1200);

    // Global capture scroll check registration
    if (!window._hasGlobalAutoScrollListener) {
      window._hasGlobalAutoScrollListener = true;
      document.addEventListener("scroll", handleAutoScrollCheck, { passive: true, capture: true });
    }

    // Global capture header scroll registration
    if (!window._hasGlobalHeaderScrollListener) {
      window._hasGlobalHeaderScrollListener = true;
      document.addEventListener("scroll", handleHeaderScroll, { passive: true, capture: true });
    }

    // 斷網恢復 online 自動喚醒同步（嚴守 autoSync 與 5000ms 冷卻）
    if (!window._onlineSyncBound) {
      window._onlineSyncBound = true;
      let _lastOnlineSyncAt = 0;
      window.addEventListener("online", function () {
        const nowTs = Date.now();
        if (nowTs - _lastOnlineSyncAt < 5000) return;
        if (
          DriveSync.cfg && DriveSync.cfg.connected && DriveSync.cfg.autoSync &&
          isGDriveLoggedIn() && !drivePullInFlight && !DriveSync.inFlight &&
          activeGenTask === null && genQueue.length === 0
        ) {
          _lastOnlineSyncAt = nowTs;
          DriveSync.autoCheckRemoteOnBoot();
          if (globalThis.XStudy && globalThis.XStudy.pdfVault && typeof globalThis.XStudy.pdfVault.flushPendingUploads === "function") {
            globalThis.XStudy.pdfVault.flushPendingUploads(getPdfVaultCloudDeps()).catch(function (err) {
              console.error("[PdfVault] online 補傳失敗:", err);
            });
          }
        }
      });
    }

    // 頂端向上滾輪 / 下拉手勢自動載入上一章（移除舊重複章節監聽器，統一由 syncVisibleChapterOnScroll 負責）
    if (!window._prevChGestureBound) {
      window._prevChGestureBound = true;
      let _prevTouchStartY = null;
      const isOverlayBlocked = function (e) {
        if (document.body.classList.contains("modal-open")) return true;
        if (e && e.target && e.target.closest && e.target.closest(".modal-backdrop, .dialog-backdrop, .drawer-backdrop, .x-popover-menu")) return true;
        return false;
      };
      window.addEventListener("wheel", function (e) {
        if (state.activeTab !== "recommend" || _isRestoringAnchor || isOverlayBlocked(e)) return;
        const y = window.scrollY || document.documentElement.scrollTop || 0;
        if (y <= 4 && e.deltaY < -20) {
          prependPrevChapterIfNeeded();
        }
      }, { passive: true });
      window.addEventListener("touchstart", function (e) {
        if (state.activeTab !== "recommend" || _isRestoringAnchor || isOverlayBlocked(e)) { _prevTouchStartY = null; return; }
        const y = window.scrollY || document.documentElement.scrollTop || 0;
        _prevTouchStartY = (y <= 4 && e.touches && e.touches.length === 1) ? e.touches[0].clientY : null;
      }, { passive: true });
      window.addEventListener("touchend", function (e) {
        if (_prevTouchStartY === null) return;
        if (isOverlayBlocked(e)) { _prevTouchStartY = null; return; }
        const endY = e.changedTouches && e.changedTouches.length ? e.changedTouches[0].clientY : _prevTouchStartY;
        const dy = endY - _prevTouchStartY;
        _prevTouchStartY = null;
        if (dy > 48 && state.activeTab === "recommend" && !_isRestoringAnchor) {
          prependPrevChapterIfNeeded();
        }
      }, { passive: true });
    }
  });

  function syncModelSelectorUI() {
    var sel = document.getElementById("setting-gemini-model");
    var customInp = document.getElementById("setting-gemini-model-custom");
    var hint = document.getElementById("setting-gemini-model-hint");
    if (!sel) return;
    var cur =
      (
        state.customModel ||
        localStorage.getItem("xstudy_gemini_model") ||
        "gemini-3.8-flash"
      ).trim() || "gemini-3.8-flash";
    state.customModel = cur;
    var presets = [
      "gemini-3.8-flash",
      "gemini-3.5-flash-lite",
      "gemini-4-hydrogen",
      "gemini-3-flash-preview",
    ];
    if (presets.indexOf(cur) !== -1) {
      sel.value = cur;
      if (customInp) customInp.style.display = "none";
    } else {
      sel.value = "__custom__";
      if (customInp) {
        customInp.style.display = "block";
        customInp.value = cur;
      }
    }
    if (hint)
      hint.innerHTML =
        "目前套用模型：<b>" + escapeHtml(cur) + "</b>（切換後自動儲存）";
    if (!sel.dataset.bound) {
      sel.dataset.bound = "1";
      sel.addEventListener("change", function () {
        if (sel.value === "__custom__") {
          if (customInp) {
            customInp.style.display = "block";
            customInp.value = state.customModel || "";
            customInp.focus();
          }
        } else {
          if (customInp) customInp.style.display = "none";
          state.customModel = sel.value;
          localStorage.setItem("xstudy_gemini_model", sel.value);
          persistIndexOnly();
          if (hint)
            hint.innerHTML =
              "目前套用模型：<b>" +
              escapeHtml(sel.value) +
              "</b>（已自動儲存）";
          showToast("已切換模型為 " + sel.value);
        }
      });
      if (customInp) {
        customInp.addEventListener("input", function () {
          var v = customInp.value.trim();
          if (!v) return;
          state.customModel = v;
          localStorage.setItem("xstudy_gemini_model", v);
          persistIndexOnly();
          if (hint)
            hint.innerHTML =
              "目前套用模型：<b>" + escapeHtml(v) + "</b>（已自動儲存）";
        });
      }
    }
  }
  syncModelSelectorUI();
  syncApiKeyPersistence();
  syncApiKeyPersistence();
  syncApiKeyPersistence();
  document.addEventListener("click", function (ev) {
    if (
      ev.target &&
      ev.target.closest('[data-action="open-settings"], [data-stab]')
    ) {
      setTimeout(syncModelSelectorUI, 30);
    }
  });

  function syncApiKeyPersistence() {
    var s = (
      state.customApiKey ||
      localStorage.getItem("xstudy_gemini_api_key") ||
      ""
    ).trim();
    if (s) {
      state.customApiKey = s;
      try {
        localStorage.setItem("xstudy_gemini_api_key", s);
      } catch (e) {}
    }
    var m = document.getElementById("settings-modal");
    if (!m) return;
    var ins = m.querySelectorAll("input"),
      k = null;
    for (var i = 0; i < ins.length; i++) {
      var el = ins[i];
      if (el.id === "setting-gemini-model-custom") continue;
      var h = (
        el.id +
        " " +
        (el.placeholder || "") +
        " " +
        (el.type || "")
      ).toLowerCase();
      if (el.type === "password" || /api|key|aiza/.test(h)) {
        k = el;
        break;
      }
    }
    if (!k) return;
    if (s && !k.value) k.value = s;
    if (!k.dataset.persistBound) {
      k.dataset.persistBound = "1";
      var fn = function () {
        var v = (k.value || "").trim();
        state.customApiKey = v;
        try {
          localStorage.setItem("xstudy_gemini_api_key", v);
        } catch (e) {}
        PersistentDB.setKV("custom_api_key", v);
        persistIndexOnly();
      };
      k.addEventListener("input", fn);
      k.addEventListener("change", fn);
    }
  }
  syncApiKeyPersistence();
  setTimeout(syncApiKeyPersistence, 500);

  (function () {
     var APP_VER = "v164";
    var dVer = document.getElementById("drawer-app-ver");
    if (dVer) dVer.textContent = "X-Study " + APP_VER;

    try {
      var tipEl = document.getElementById("x-tip-bubble");
      if (!tipEl) {
        tipEl = document.createElement("div");
        tipEl.id = "x-tip-bubble";
        tipEl.className = "x-tip-bubble";
        document.body.appendChild(tipEl);
      }
      var tipTimer = null;
      var _tipShown = false;
      var pressX = 0, pressY = 0;

      document.addEventListener("pointerdown", function(e) {
        var target = e.target.closest("[data-tip]");
        if (!target) return;
        var tipText = target.getAttribute("data-tip");
        if (!tipText) return;
        pressX = e.clientX;
        pressY = e.clientY;
        _tipShown = false;
        clearTimeout(tipTimer);
        tipTimer = setTimeout(function() {
          _tipShown = true;
          var rect = target.getBoundingClientRect();
          tipEl.textContent = tipText;
          tipEl.classList.add("show");
          var tipRect = tipEl.getBoundingClientRect();
          var left = rect.left + rect.width / 2;
          var top = rect.top - 8;
          if (left - tipRect.width / 2 < 8) left = tipRect.width / 2 + 8;
          if (left + tipRect.width / 2 > window.innerWidth - 8) left = window.innerWidth - tipRect.width / 2 - 8;
          if (top - tipRect.height < 8) top = rect.bottom + 8 + tipRect.height;
          tipEl.style.left = left + "px";
          tipEl.style.top = top + "px";
        }, 350);
      });

      document.addEventListener("pointermove", function(e) {
        if (!tipTimer && !_tipShown) return;
        if (Math.abs(e.clientX - pressX) > 10 || Math.abs(e.clientY - pressY) > 10) {
          clearTimeout(tipTimer);
          tipTimer = null;
          if (_tipShown) {
            _tipShown = false;
            tipEl.classList.remove("show");
          }
        }
      });

      document.addEventListener("pointerup", function() {
        clearTimeout(tipTimer);
        tipTimer = null;
        if (_tipShown) {
          setTimeout(function() { _tipShown = false; }, 50);
        }
        tipEl.classList.remove("show");
      });

      document.addEventListener("pointercancel", function() {
        clearTimeout(tipTimer);
        tipTimer = null;
        _tipShown = false;
        tipEl.classList.remove("show");
      });

      document.addEventListener("click", function(e) {
        if (_tipShown) {
          e.preventDefault();
          e.stopImmediatePropagation();
          _tipShown = false;
          tipEl.classList.remove("show");
        }
      }, true);
    } catch (err) {}

    if (typeof window.syncApiKeyPersistence !== "function") {
      var _mk = "";
      try {
        _mk = (
          state.customApiKey ||
          localStorage.getItem("xstudy_gemini_api_key") ||
          ""
        ).trim();
      } catch (e) {}
      try {
        Object.defineProperty(state, "customApiKey", {
          configurable: true,
          enumerable: true,
          get: function () {
            var l = "";
            try {
              l = localStorage.getItem("xstudy_gemini_api_key") || "";
            } catch (e) {}
            return (_mk || l).trim();
          },
          set: function (val) {
            var v = String(val || "").trim();
            if (!v && !window._userClearingApiKey) {
              var ex = "";
              try {
                ex = localStorage.getItem("xstudy_gemini_api_key") || "";
              } catch (e) {}
              if (ex.trim()) {
                _mk = ex.trim();
                return;
              }
            }
            _mk = v;
            try {
              localStorage.setItem("xstudy_gemini_api_key", v);
            } catch (e) {}
            try {
              if (typeof PersistentDB !== "undefined" && PersistentDB.setKV)
                PersistentDB.setKV("custom_api_key", v);
            } catch (e) {}
          },
        });
      } catch (e) {}
      window.syncApiKeyPersistence = function () {
        var cur = state.customApiKey || "";
        var m = document.getElementById("settings-modal");
        if (!m) return;
        var ins = m.querySelectorAll("input"),
          k = null;
        for (var i = 0; i < ins.length; i++) {
          var el = ins[i];
          if (
            el.id === "setting-gemini-model-custom" ||
            el.id === "toggle-show-ver"
          )
            continue;
          if (
            el.type === "password" ||
            /api|key|aiza/i.test(el.id + " " + (el.placeholder || ""))
          ) {
            k = el;
            break;
          }
        }
        if (!k) return;
        if (cur && k.value !== cur && document.activeElement !== k)
          k.value = cur;
        if (k.dataset.persistBound !== "1") {
          k.dataset.persistBound = "1";
          var save = function (n) {
            var v = String(k.value || "").trim();
            window._userClearingApiKey = !v;
            state.customApiKey = v;
            window._userClearingApiKey = false;
            if (typeof persistIndexOnly === "function") persistIndexOnly();
            if (n && v && typeof showToast === "function")
              showToast("API Key 已永久儲存");
          };
          k.addEventListener("input", function () {
            save(false);
          });
          k.addEventListener("change", function () {
            save(true);
          });
        }
      };
      window.syncApiKeyPersistence();
      setTimeout(window.syncApiKeyPersistence, 400);
    }
    window._xstudyLogs = window._xstudyLogs || [];
    function _recordXStudyLog(type, msg, stack) {
      try {
        window._xstudyLogs.push({
          time: new Date().toISOString(),
          type: type,
          message: String(msg || ""),
          stack: String(stack || "")
        });
        if (window._xstudyLogs.length > 80) {
          window._xstudyLogs.shift();
        }
      } catch (e) {}
    }
    window._recordXStudyLog = _recordXStudyLog;
    window.addEventListener("error", function (e) {
      _recordXStudyLog("error", e.message, e.filename ? (e.filename + ":" + e.lineno + ":" + e.colno) : "");
    });
    window.addEventListener("unhandledrejection", function (e) {
      var reason = e.reason;
      var msg = reason && reason.message ? reason.message : String(reason);
      var stack = reason && reason.stack ? reason.stack : "";
      _recordXStudyLog("unhandledrejection", msg, stack);
    });
    if (console && console.error && !console._xstudyIntercepted) {
      var _origConsoleError = console.error;
      console.error = function () {
        try {
          var args = Array.prototype.slice.call(arguments);
          var msg = args.map(function (a) {
            return typeof a === "object" ? JSON.stringify(a) : String(a);
          }).join(" ");
          _recordXStudyLog("console.error", msg, "");
        } catch (e) {}
        _origConsoleError.apply(console, arguments);
      };
      console._xstudyIntercepted = true;
    }
    window.buildDebugReportText = function () {
      var mask = function (s) {
        if (typeof redactGenSecret === "function") return redactGenSecret(String(s || ""));
        return String(s || "").replace(/AIza[0-9A-Za-z_\-]{10,}/g, "[REDACTED_KEY]");
      };
      var lines = [];
      lines.push("=== X-STUDY DEBUG REPORT ===");
      lines.push("Time: " + new Date().toISOString());
      lines.push("Version: " + (typeof APP_VER !== "undefined" ? APP_VER : "unknown"));
      var model = (typeof state !== "undefined" && (state.currentModel || state.customModel || state.geminiModel)) || localStorage.getItem("xstudy_gemini_model") || "unknown";
      lines.push("Model: " + model);
      var rawKey = "";
      try {
        rawKey = (typeof state !== "undefined" && state.customApiKey) || localStorage.getItem("xstudy_gemini_api_key") || "";
      } catch (e) {}
      var keyFormat = rawKey ? (rawKey.indexOf("AIza") === 0 ? "AIza... (length: " + rawKey.length + ")" : "Non-AIza / Custom (length: " + rawKey.length + ")") : "Not Set";
      lines.push("API Key Format: " + keyFormat);
      var driveConnected = typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected ? "connected" : "disconnected";
      lines.push("Drive Status: " + driveConnected);

      var gErrs = Array.isArray(genErrorLogs) ? genErrorLogs : [];
      lines.push("--- Generation Error Logs (Latest " + gErrs.length + ") ---");
      if (gErrs.length > 0) {
        gErrs.slice(-20).forEach(function (e, i) {
          lines.push("[" + (i + 1) + "] " + mask((e.bookTitle || e.bookId || "") + " · " + (e.message || e.error || "未知錯誤")));
        });
      } else {
        lines.push("No generation errors recorded.");
      }

      var sErrs = Array.isArray(window._xstudyLogs) ? window._xstudyLogs : [];
      lines.push("--- System & Business Error Logs (Latest " + sErrs.length + ") ---");
      if (sErrs.length > 0) {
        sErrs.forEach(function (l, i) {
          lines.push("[" + (i + 1) + "] " + l.time + " [" + l.type + "] " + mask(l.message) + (l.stack ? "\n    Stack: " + mask(l.stack) : ""));
        });
      } else {
        lines.push("No logs recorded.");
      }

      var tHist = (globalThis.XStudy && globalThis.XStudy.uiKit && typeof globalThis.XStudy.uiKit.getToastHistory === "function")
        ? globalThis.XStudy.uiKit.getToastHistory()
        : (Array.isArray(window._xstudyToastHistory) ? window._xstudyToastHistory : []);
      var tLatest = tHist.slice(-15);
      lines.push("--- Recent Toast History (Latest " + tLatest.length + ") ---");
      if (tLatest.length > 0) {
        tLatest.forEach(function (t, i) {
          lines.push("[" + (i + 1) + "] " + (t.timeStr || "") + " [" + (t.type || "info") + "] " + mask(t.message));
        });
      } else {
        lines.push("No toast history recorded.");
      }
      return mask(lines.join("\n"));
    };
    window.copyDebugReport = function () {
      try {
        var reportText = window.buildDebugReportText();
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(reportText).then(function () {
            if (typeof showToast === "function") showToast("已複製除錯報告");
          }).catch(function () {
            _fallbackCopyReport(reportText);
          });
        } else {
          _fallbackCopyReport(reportText);
        }
      } catch (e) {
        if (typeof showToast === "function") showToast("複製除錯報告失敗");
      }
    };
    function _fallbackCopyReport(text) {
      var ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        if (typeof showToast === "function") showToast("已複製除錯報告");
      } catch (e) {
        if (typeof showToast === "function") showToast("複製除錯報告失敗");
      }
      document.body.removeChild(ta);
    }
    window.copyFeedbackReport = function () {
      try {
        var list = typeof getPostFeedbacks === "function" ? getPostFeedbacks() : [];
        var tagCounts = {};
        var notesList = [];
        list.forEach(function (item) {
          if (item && Array.isArray(item.tags)) {
            item.tags.forEach(function (tag) {
              tagCounts[tag] = (tagCounts[tag] || 0) + 1;
            });
          }
          if (item && (item.note || (item.tags && item.tags.length > 0))) {
            notesList.push(item);
          }
        });
        var sortedTags = Object.keys(tagCounts).sort(function (a, b) {
          return tagCounts[b] - tagCounts[a];
        });

        var lines = [];
        lines.push("=== X-STUDY POST FEEDBACKS REPORT ===");
        lines.push("Time: " + new Date().toISOString());
        lines.push("Total Feedbacks: " + list.length);
        lines.push("--- Tag Statistics ---");
        if (sortedTags.length > 0) {
          sortedTags.forEach(function (tag) {
            lines.push("- " + tag + ": " + tagCounts[tag] + " times");
          });
        } else {
          lines.push("No tags recorded.");
        }
        lines.push("--- Recent Feedbacks & Notes ---");
        notesList.sort(function (a, b) {
          return (b.time || 0) - (a.time || 0);
        });
        var recent = notesList.slice(0, 20);
        if (recent.length > 0) {
          recent.forEach(function (r, idx) {
            var timeStr = r.time ? new Date(r.time).toLocaleString() : "";
            var tagsStr = r.tags && r.tags.length ? r.tags.join(", ") : "none";
            var snippetStr = r.snippet ? r.snippet.trim() : "(no snippet)";
            var noteStr = r.note ? r.note.trim() : "";
            lines.push("[" + (idx + 1) + "] " + timeStr + " | Tags: [" + tagsStr + "]");
            lines.push("    Snippet: " + snippetStr);
            if (noteStr) {
              lines.push("    Note: " + noteStr);
            }
          });
        } else {
          lines.push("No recent notes or tagged feedbacks.");
        }

        var reportText = lines.join("\n");
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(reportText).then(function () {
            if (typeof showToast === "function") showToast("已複製回饋統計");
          }).catch(function () {
            _fallbackCopyFeedbackReport(reportText);
          });
        } else {
          _fallbackCopyFeedbackReport(reportText);
        }
      } catch (e) {
        if (typeof showToast === "function") showToast("複製回饋統計失敗");
      }
    };
    function _fallbackCopyFeedbackReport(text) {
      var ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        if (typeof showToast === "function") showToast("已複製回饋統計");
      } catch (e) {
        if (typeof showToast === "function") showToast("複製回饋統計失敗");
      }
      document.body.removeChild(ta);
    }
    function syncVerBadge() {
      var dVer = document.getElementById("drawer-app-ver");
      if (dVer) dVer.textContent = "X-Study " + APP_VER;
      var show = localStorage.getItem("xstudy_show_version") !== "0";
      var c = document.getElementById("toggle-show-ver");
      if (c) c.checked = show;
    }
    function injectVerToggle() {
      var h = document.getElementById("setting-gemini-model-hint");
      if (!h || !h.parentElement || document.getElementById("toggle-show-ver"))
        return;
      var w = document.createElement("div");
      w.style.cssText =
        "display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:12px;padding-top:12px;border-top:1px solid var(--border);";
      w.innerHTML =
        '<div><div style="font-size:12.5px;font-weight:800;">顯示目前版本號（' +
        APP_VER +
        '）</div><div style="font-size:11px;color:var(--text-muted);">除錯時確認是否已載入最新版，正式使用時可關閉</div></div><input id="toggle-show-ver" type="checkbox" style="width:20px;height:20px;accent-color:var(--xblue);" />';
      h.parentElement.appendChild(w);
      var c = document.getElementById("toggle-show-ver");
      c.checked = localStorage.getItem("xstudy_show_version") !== "0";
      c.addEventListener("change", function () {
        localStorage.setItem("xstudy_show_version", c.checked ? "1" : "0");
        syncVerBadge();
      });
      if (!document.getElementById("btn-copy-debug-report")) {
        var btnCopy = document.createElement("button");
        btnCopy.id = "btn-copy-debug-report";
        btnCopy.type = "button";
        btnCopy.className = "btn btn-secondary";
        btnCopy.style.cssText = "width:100%;margin-top:10px;padding:8px;font-size:12.5px;font-weight:700;cursor:pointer;";
        btnCopy.textContent = "一鍵複製除錯報告";
        btnCopy.addEventListener("click", function () {
          if (typeof window.copyDebugReport === "function") {
            window.copyDebugReport();
          }
        });
        h.parentElement.appendChild(btnCopy);
      }
      if (!document.getElementById("btn-copy-fb-report")) {
        var btnFbCopy = document.createElement("button");
        btnFbCopy.id = "btn-copy-fb-report";
        btnFbCopy.type = "button";
        btnFbCopy.className = "btn btn-secondary";
        btnFbCopy.style.cssText = "width:100%;margin-top:8px;padding:8px;font-size:12.5px;font-weight:700;cursor:pointer;";
        btnFbCopy.textContent = "複製回饋統計";
        btnFbCopy.addEventListener("click", function () {
          if (typeof window.copyFeedbackReport === "function") {
            window.copyFeedbackReport();
          }
        });
        h.parentElement.appendChild(btnFbCopy);
      }
    }
    syncVerBadge();
    injectVerToggle();
    document.addEventListener("click", function (ev) {
      if (
        ev.target &&
        ev.target.closest('[data-action="open-settings"],[data-stab]')
      ) {
        setTimeout(function () {
          injectVerToggle();
          if (window.syncApiKeyPersistence) window.syncApiKeyPersistence();
        }, 40);
      }
    });
  })();

  function getPostFeedbacks() {
    try {
      return JSON.parse(localStorage.getItem("xstudy_post_feedbacks") || "[]");
    } catch (e) {
      return [];
    }
  }

  function findPostMeta(postId) {
    const posts = getPostsForCurrentBook();
    let p = posts.find(function (x) {
      return x.id === postId;
    });
    if (p) return p;
    if (state && Array.isArray(state.books)) {
      for (let i = 0; i < state.books.length; i++) {
        const b = state.books[i];
        if (!b || !b.chapters) continue;
        for (let j = 0; j < b.chapters.length; j++) {
          const chIdx =
            b.chapters[j].index !== undefined ? b.chapters[j].index : j;
          const data = chapterCache[chKey(b.id, chIdx)];
          if (data && Array.isArray(data.posts)) {
            let found = data.posts.find(function (x) {
              return x.id === postId;
            });
            if (found) {
              return Object.assign({}, found, { _bookId: b.id, _chIdx: chIdx });
            }
          }
        }
      }
    }
    return null;
  }

  function savePostFeedback(postId, tags, note, postMeta) {
    let list = getPostFeedbacks();
    let idx = list.findIndex(function (item) {
      return item && item.postId === postId;
    });
    let existing = idx >= 0 ? list[idx] : null;

    let bookId =
      (postMeta && postMeta._bookId) ||
      (existing && existing.bookId) ||
      "";
    let ch =
      (postMeta && (postMeta.chapter || postMeta.ch)) ||
      (existing && existing.ch) ||
      "";
    let snippet =
      (postMeta && postMeta.text)
        ? postMeta.text.slice(0, 100)
        : (existing && existing.snippet) || "";

    let record = {
      postId: postId,
      bookId: bookId,
      ch: ch,
      tags: tags || [],
      note: note !== undefined ? note : existing ? existing.note : "",
      snippet: snippet,
      time: Date.now(),
    };

    if (idx >= 0) {
      list[idx] = record;
    } else {
      list.push(record);
    }
    try {
      localStorage.setItem("xstudy_post_feedbacks", JSON.stringify(list));
    } catch (e) {}

    const card =
      document.querySelector('.tweet-card[data-post-id="' + postId + '"]') ||
      (document.querySelector('[data-id="' + postId + '"]')
        ? document.querySelector('[data-id="' + postId + '"]').closest(".tweet-card")
        : null);
    if (card) {
      const fbBtn = card.querySelector('[data-action="toggle-fb"]');
      if (fbBtn) {
        const hasTags = record.tags.length > 0 || (record.note && record.note.trim().length > 0);
        if (hasTags) {
          fbBtn.innerHTML = "<svg class=\"x-ico\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z\"/><line x1=\"4\" y1=\"22\" x2=\"4\" y2=\"15\"/></svg>";
          fbBtn.style.color = "var(--amber, #f59e0b)";
          fbBtn.style.background = "var(--amber-soft, rgba(245,158,11,0.14))";
        } else {
          fbBtn.innerHTML = "<svg class=\"x-ico\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z\"/><line x1=\"4\" y1=\"22\" x2=\"4\" y2=\"15\"/></svg>";
          fbBtn.style.color = "";
          fbBtn.style.background = "";
        }
      }
    }
  }

  function getFeedbackPanelHTML(post) {
    let feedbacks = getPostFeedbacks();
    let existing = feedbacks.find(function (f) {
      return f && f.postId === post.id;
    });
    let fbTags = existing && Array.isArray(existing.tags) ? existing.tags : [];
    let fbNote = existing && existing.note ? existing.note : "";
    const allTags = [
      "😵 看不懂",
      "♻️ 冗餘重複",
      "🔍 切太細",
      "🧱 切太粗",
      "🖼️ 缺看圖指引",
      "📚 篇數太多",
    ];

    return [
      '    <div class="fb-panel hidden" id="fb-panel-' +
        escapeHtml(post.id) +
        '" style="margin-top:8px; padding:10px 12px; background:var(--surface-2); border-radius:10px; font-size:12.5px; border:1px solid var(--border);">',
      '      <div style="font-weight:700; margin-bottom:6px; color:var(--text); display:flex; align-items:center; justify-content:space-between;">',
      '        <span>🚩 貼文品質回饋（可複選）</span>',
      "      </div>",
      '      <div style="display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px;">',
      allTags
        .map(function (t) {
          const isSelected = fbTags.indexOf(t) !== -1;
          return (
            '<button type="button" class="fb-tag-btn ' +
            (isSelected ? "active" : "") +
            '" data-action="toggle-fb-tag" data-id="' +
            escapeHtml(post.id) +
            '" data-tag="' +
            escapeHtml(t) +
            '" style="padding:5px 9px; border-radius:6px; border:1px solid ' +
            (isSelected ? "var(--xblue)" : "var(--border-strong)") +
            "; background:" +
            (isSelected ? "var(--xblue-soft)" : "transparent") +
            "; color:" +
            (isSelected ? "var(--xblue)" : "var(--text-muted)") +
            '; font-weight:700; cursor:pointer; font-size:12px;">' +
            escapeHtml(t) +
            "</button>"
          );
        })
        .join(""),
      "      </div>",
      '      <div style="display:flex; gap:6px; align-items:center;">',
      '        <input type="text" class="fb-note-input" data-id="' +
        escapeHtml(post.id) +
        '" placeholder="選填補充備註（如：哪裡看不懂或建議怎麼改）..." value="' +
        escapeHtml(fbNote) +
        '" style="flex:1; padding:6px 10px; border-radius:6px; border:1px solid var(--border-strong); background:var(--surface); color:var(--text); font-size:12px;" />',
      '        <button type="button" class="act-btn" data-action="save-fb" data-id="' +
        escapeHtml(post.id) +
        '" style="background:var(--xblue); color:#fff; padding:6px 12px; font-weight:700; border-radius:6px; cursor:pointer; white-space:nowrap;">💾 存備註</button>',
      "      </div>",
      "    </div>",
    ].join("");
  }

  function abortActiveResplit() {
    const task = window.__activeResplitTask;
    if (!task) return;
    try { if (task.abortCtrl) task.abortCtrl.abort(); } catch (_) {}
    resplittingBookIds.delete(String(task.bookId));
    window.__activeResplitTask = null;
    if (window.__resplitTimerId) { clearInterval(window.__resplitTimerId); window.__resplitTimerId = null; }
    refreshGenerationUI(); renderSettingsQueueTab();
    showToast("已中止重新切分，原有章節維持不變", { force: true });
  }

  function reorderGenQueue(fromIdx, toIdx) {
    const f = Number(fromIdx), t = Number(toIdx);
    if (isNaN(f) || isNaN(t) || f === t) return false;
    if (f < 0 || f >= genQueue.length || t < 0 || t >= genQueue.length) return false;
    genQueue.splice(t, 0, genQueue.splice(f, 1)[0]);
    saveGenQueueSnapshot(); refreshGenerationUI(); renderSettingsQueueTab();
    return true;
  }

  function resumeGenQueue() {
    genAbortRequested = false;
    if (genQueue.length === 0 && typeof loadGenQueueSnapshot === "function") {
      try { loadGenQueueSnapshot(); } catch (_) {}
    }
    if (genQueue.length === 0 && !activeGenTask) {
      showToast("目前沒有待續跑的佇列任務"); renderSettingsQueueTab(); return false;
    }
    isQueueBarCollapsed = false;
    refreshGenerationUI(); renderSettingsQueueTab(); processGenQueue();
    showToast("已恢復佇列執行");
    return true;
  }

  let settingsQueueShowAll = false;
  function getQueueTickerDeps() {
    return {
      getTickerState: function () {
        return {
          activeGenTask: activeGenTask,
          activeGenStartedAt: activeGenStartedAt,
          resplitTask: window.__activeResplitTask || null,
          coverageAuditTask: window.__activeCoverageAuditTask || null,
      coverageTaskQueue: coverageTaskQueue,
          aiSplittingCount: typeof aiSplittingBookIds !== "undefined" ? aiSplittingBookIds.size : 0,
        };
      },
      estimateWaitForTarget: estimateWaitForTarget,
    };
  }

  function renderSettingsQueueTab() {
    XS_QUEUE_UI.renderSettingsQueueTab({
      books: state.books,
      genQueue: genQueue,
      activeGenTask: activeGenTask,
      activeGenStartedAt: activeGenStartedAt,
      aiSplittingBookIds: aiSplittingBookIds,
      resplitTask: window.__activeResplitTask || null,
      coverageAuditTask: window.__activeCoverageAuditTask || null,
      coverageTaskQueue: coverageTaskQueue,
      genErrorLogs: genErrorLogs,
      genFailedTasks: genFailedTasks,
      showAll: settingsQueueShowAll,
      setShowAll: function (v) { settingsQueueShowAll = !!v; },
      findChapterByIdx: findChapterByIdx,
      escapeHtml: escapeHtml,
      estimateChapterMs: estimateChapterMs,
      estimateWaitForTarget: estimateWaitForTarget,
      dragDeps: {
        setQueueDragging: function (v) { isQueueDragging = !!v; },
        reorderGenQueue: reorderGenQueue,
        renderSettingsQueueTab: renderSettingsQueueTab,
      },
      tickerDeps: getQueueTickerDeps(),
    });
  }

  function syncSettingsQueueTicker() {
    XS_QUEUE_UI.syncSettingsQueueTicker(getQueueTickerDeps());
  }

  function bindQueueDragHandlers() {
    XS_QUEUE_UI.bindQueueDragHandlers({
      setQueueDragging: function (v) { isQueueDragging = !!v; },
      reorderGenQueue: reorderGenQueue,
      renderSettingsQueueTab: renderSettingsQueueTab,
    });
  }

  (function bindQueueBarOpenSettings() {
    const qBar = document.getElementById("queue-bar");
    if (qBar && !qBar.__v147Bound) {
      qBar.__v147Bound = true;
      qBar.style.cursor = "pointer";
      qBar.addEventListener("click", function (ev) {
        if (ev.target && ev.target.closest && ev.target.closest('[data-action="hide-queue"]')) return;
        openModal("settings-modal");
        switchStab("queue");
      });
    }
  })();


  let _lastAppUpdateCheckAt = 0;
  let _detectedRemoteAppVer = 0;
  let _dismissedAppUpdateVer = -1;

  function showAppUpdateBanner(verNum) {
    const v = Number(verNum) || 0;
    if (v > _detectedRemoteAppVer) _detectedRemoteAppVer = v;
    const effectiveVer = _detectedRemoteAppVer || v;
    if (_dismissedAppUpdateVer >= 0 && effectiveVer <= _dismissedAppUpdateVer) return;
    const banner = document.getElementById("update-banner");
    const txt = document.getElementById("update-banner-text");
    if (txt) {
      txt.textContent = effectiveVer > 0
        ? ("發現新版本 v" + effectiveVer + "，點此立即更新")
        : "發現新版本，點此立即更新";
    }
    if (banner) banner.classList.remove("hidden");
  }

  function dismissAppUpdateBanner() {
    _dismissedAppUpdateVer = _detectedRemoteAppVer || 0;
    const banner = document.getElementById("update-banner");
    if (banner) banner.classList.add("hidden");
  }

  async function checkForAppUpdate(opts) {
    opts = opts || {};
    const now = Date.now();
    if (!opts.force && now - _lastAppUpdateCheckAt < 60000) return { checked: false, hasUpdate: false };
    _lastAppUpdateCheckAt = now;
    try {
      if (window.__swReg && typeof window.__swReg.update === "function") {
        window.__swReg.update().catch(function () {});
      }
      if (typeof fetch !== "function") return { checked: false, hasUpdate: false };
      const res = await fetch("./sw.js?t=" + now, { cache: "no-store" });
      if (!res || !res.ok) return { checked: true, hasUpdate: false };
      const text = await res.text();
      const m = String(text || "").match(/\/\/\s*sw-v(\d+)/i);
      const remoteVer = m ? parseInt(m[1], 10) : 0;
      const localVer = getSyncAppVerNum();
      if (remoteVer > localVer) {
        showAppUpdateBanner(remoteVer);
        return { checked: true, hasUpdate: true, remoteVer: remoteVer, localVer: localVer };
      }
      return { checked: true, hasUpdate: false, remoteVer: remoteVer, localVer: localVer };
    } catch (e) {
      return { checked: false, hasUpdate: false };
    }
  }

  function applyAppUpdate() {
    const busy = !!(activeGenTask || window.__activeResplitTask);
    if (busy) {
      const ok = confirm("目前有進行中的背景生成或重切分，現在更新重整會中斷本次進度（待排隊任務會保留），確定立即更新嗎？");
      if (!ok) return false;
    }
    try {
      if (typeof flushOnLeave === "function") flushOnLeave();
    } catch (_) {}
    if (typeof window.__onAppUpdateReload === "function") {
      window.__onAppUpdateReload();
    } else if (typeof location !== "undefined" && location && typeof location.reload === "function") {
      location.reload();
    }
    return true;
  }

  window.__notifyAppUpdateAvailable = showAppUpdateBanner;
  if (window.__pendingSwUpdateNotify) {
    window.__pendingSwUpdateNotify = false;
    showAppUpdateBanner(0);
  }
  setTimeout(function () {
    checkForAppUpdate({ silent: true });
  }, 4500);

  const DRIVE_README_FILENAME = "00_資料夾說明與教材對照表.txt";
  let _lastReadmeDigest = "";

  function formatTaipeiTime(ts) {
    const d = ts ? new Date(ts) : new Date();
    if (isNaN(d.getTime())) return "未知時間";
    return d.getFullYear() + "/" +
      String(d.getMonth() + 1).padStart(2, "0") + "/" +
      String(d.getDate()).padStart(2, "0") + " " +
      String(d.getHours()).padStart(2, "0") + ":" +
      String(d.getMinutes()).padStart(2, "0");
  }

  function buildDriveReadmeText(idxData) {
    const idx = idxData || buildSettingsIndex();
    const folders = Array.isArray(idx.folders) ? idx.folders : [];
    const folderMap = {};
    folders.forEach(function (f) { if (f && f.id) folderMap[f.id] = f.name || f.id; });
    const books = Array.isArray(idx.books) ? idx.books : [];
    const rev = Number(idx.syncRev || (DriveSync && DriveSync.localBaseRev) || 0);
    const ver = idx.lastWriterAppVer || ("v" + getSyncAppVerNum());

    const lines = [
      "============================================================",
      "X-Study 推學 — Google 雲端資料夾說明與教材對照表",
      "============================================================",
      "更新時間：" + formatTaipeiTime(Date.now()),
      "同步版次：rev " + rev + "（最後寫入版本：" + ver + "）",
      "目前教材總數：" + books.length + " 本｜自訂資料夾：" + folders.length + " 個",
      "",
      "【一、這個資料夾裡的檔案各是做什麼的？】",
      "1. index.json（舊版可能為 settings_index.json）",
      "   → 全站總目錄：紀錄你的資料夾、書單、章節清單、作答紀錄與閱讀進度。",
      "2. book_<書本ID>.json",
      "   → 單本教材的文字與貼文檔：存放該書原文與 AI 生成好的推文和測驗。",
      "3. book_<書本ID>_imgs.json",
      "   → 單本教材的高畫質頁面圖片檔：與文字分開存，避免每次同步都重傳大圖。",
      "4. Versions/ 資料夾（若有）",
      "   → 過去手動封存的歷史 HTML 備份檔，不影響日常同步。",
      "5. " + DRIVE_README_FILENAME + "（本檔案）",
      "   → 自動維護的中文導覽說明檔，供你點進 Google 雲端時一眼對照書名。",
      "",
      "【重要提醒】請勿手動修改或重新命名 index.json 與 book_*.json 的檔名，",
      "否則手機與平板會找不到原本的教材對應檔。",
      "",
      "【二、目前教材與雲端檔名對照表】"
    ];

    if (!books.length) {
      lines.push("（目前書庫為空，尚無任何教材）");
    } else {
      books.forEach(function (b, i) {
        const fName = (b.folderId && folderMap[b.folderId]) ? folderMap[b.folderId] : "未分類";
        const chLen = Array.isArray(b.chapters) ? b.chapters.length : 0;
        const readyLen = Array.isArray(b.chapters)
          ? b.chapters.filter(function (c) { return c && c.status === "ready"; }).length
          : 0;
        const imgTotal = Array.isArray(b.chapters)
          ? b.chapters.reduce(function (sum, c) { return sum + (Number(c && c.imageCount) || 0); }, 0)
          : 0;
        lines.push(
          (i + 1) + ". 《" + (b.title || b.id) + "》" +
          "｜資料夾：" + fName +
          "｜章節：" + readyLen + "/" + chLen + " 章已生成" +
          (imgTotal > 0 ? ("｜頁圖：" + imgTotal + " 張") : "") +
          "｜最後更新：" + formatTaipeiTime(b.updatedAt || b.createdAt)
        );
        lines.push("   對應檔案：book_" + b.id + ".json" + (imgTotal > 0 ? (" ＋ book_" + b.id + "_imgs.json") : ""));
      });
    }

    return lines.join("\n");
  }

  let _driveReadmeBusy = false;
  async function syncDriveReadmeFile(idxData, opts) {
    opts = opts || {};
    if (_driveReadmeBusy) {
      if (!opts.silent) showToast("正在更新雲端說明檔，請稍候...");
      return { ok: false, busy: true };
    }
    if (!isGDriveLoggedIn()) {
      if (!opts.silent) showToast("請先登入 Google 雲端後再更新說明檔");
      return { ok: false, skipped: true, reason: "not_logged_in" };
    }
    const readmeBtn = (!opts.silent && typeof document !== "undefined" && document.querySelector) ? document.querySelector("[data-action=\"drive-update-readme\"]") : null;
    const origReadmeText = readmeBtn ? readmeBtn.textContent : "";
    _driveReadmeBusy = true;
    if (readmeBtn) { readmeBtn.disabled = true; readmeBtn.style.opacity = "0.6"; readmeBtn.textContent = "更新中..."; }
    const idx = idxData || buildSettingsIndex();
    const content = buildDriveReadmeText(idx);
    const digest = JSON.stringify({
      rev: Number(idx.syncRev || 0),
      folders: (idx.folders || []).map(function (f) { return f.id + ":" + f.name; }),
      books: (idx.books || []).map(function (b) { return b.id + ":" + b.title + ":" + (b.folderId || "") + ":" + ((b.chapters || []).length); })
    });
    try {
      if (!opts.force && digest === _lastReadmeDigest) {
        return { ok: true, skipped: true };
      }
      const folderName = (DriveSync.cfg.folderName || "X-Study_推學教材庫").trim();
      const folderId = await ensureGDriveFolder(folderName);
      await writeGDriveFile(folderId, DRIVE_README_FILENAME, content, "text/plain; charset=utf-8");
      _lastReadmeDigest = digest;
      if (!opts.silent) showToast("已更新雲端「" + DRIVE_README_FILENAME + "」");
      return { ok: true, updated: true, fileName: DRIVE_README_FILENAME };
    } catch (e) {
      if (!opts.silent) showToast("更新雲端說明檔失敗：" + ((e && e.message) || e));
      return { ok: false, error: (e && e.message) || String(e) };
    } finally {
      _driveReadmeBusy = false;
      if (readmeBtn) { readmeBtn.disabled = false; readmeBtn.style.opacity = ""; readmeBtn.textContent = origReadmeText; }
    }
  }

  const DRIVE_INDEX_FILENAMES = ["index.json", "settings_index.json", "library_index.json", "xstudy_manifest.json"];
  function isDriveIndexFileName(name) {
    return DRIVE_INDEX_FILENAMES.indexOf(String(name || "")) !== -1;
  }

  let _lastDriveHealthReport = null;

  function pickBestDuplicateFile(files, parsedIndexById) {
    const list = Array.isArray(files) ? files.slice() : [];
    if (list.length <= 1) return { keep: list[0] || null, trash: [] };
    list.sort(function (a, b) {
      const aSize = Number(a && a.size) || 0;
      const bSize = Number(b && b.size) || 0;
      const aNonZero = aSize > 0 ? 1 : 0;
      const bNonZero = bSize > 0 ? 1 : 0;
      if (aNonZero !== bNonZero) return bNonZero - aNonZero;

      if (a && isDriveIndexFileName(a.name) && parsedIndexById) {
        const aObj = parsedIndexById[a.id];
        const bObj = parsedIndexById[b.id];
        const aValid = aObj ? 1 : 0;
        const bValid = bObj ? 1 : 0;
        if (aValid !== bValid) return bValid - aValid;
        if (aObj && bObj) {
          const aRev = Number(aObj.syncRev || 0);
          const bRev = Number(bObj.syncRev || 0);
          if (aRev !== bRev) return bRev - aRev;
          const aBooks = Array.isArray(aObj.books) ? aObj.books.length : 0;
          const bBooks = Array.isArray(bObj.books) ? bObj.books.length : 0;
          if (aBooks !== bBooks) return bBooks - aBooks;
          const aPrim = a.name === "index.json" ? 1 : 0;
          const bPrim = b.name === "index.json" ? 1 : 0;
          if (aPrim !== bPrim) return bPrim - aPrim;
        }
      }

      const aTime = Date.parse((a && a.modifiedTime) || "") || 0;
      const bTime = Date.parse((b && b.modifiedTime) || "") || 0;
      if (aTime !== bTime) return bTime - aTime;
      return bSize - aSize;
    });
    return { keep: list[0], trash: list.slice(1) };
  }

  async function inspectFolderIndexCandidates(nonFolderFiles) {
    const idxCandidates = (nonFolderFiles || []).filter(function (f) { return f && isDriveIndexFileName(f.name); });
    const parsedIndexById = {};
    for (let i = 0; i < idxCandidates.length; i++) {
      const cand = idxCandidates[i];
      if (Number(cand.size || 0) === 0 && cand.size !== undefined && cand.size !== null) continue;
      try {
        const iRes = await fetchGDrive("https://www.googleapis.com/drive/v3/files/" + cand.id + "?alt=media");
        if (iRes.ok) {
          const parsed = JSON.parse(await iRes.text());
          if (parsed && typeof parsed === "object") parsedIndexById[cand.id] = parsed;
        }
      } catch (e) {
        console.error("[Cloud] 解析雲端索引候選檔失敗 (" + (cand && cand.name ? cand.name : cand.id) + "):", e);
      }
    }
    const picked = pickBestDuplicateFile(idxCandidates, parsedIndexById);
    const bestFile = picked.keep;
    const bestData = bestFile ? (parsedIndexById[bestFile.id] || null) : null;
    const idxCorrupt = idxCandidates.length > 0 && !bestData;
    return {
      candidates: idxCandidates,
      parsedIndexById: parsedIndexById,
      bestFile: bestFile,
      bestData: bestData,
      idxCorrupt: idxCorrupt
    };
  }

  let _driveHealthCheckBusy = false;
  let _driveHealthCheckPromise = null;

  async function runDriveFolderHealthCheck(opts) {
    opts = opts || {};
    if (_driveHealthCheckBusy && _driveHealthCheckPromise) {
      if (!opts.silent) showToast("雲端健檢正在執行中，請稍候完成...");
      return _driveHealthCheckPromise;
    }
    const reportEl = document.getElementById("drive-health-report");
    const healthBtn = (!opts.silent && typeof document !== "undefined" && document.querySelector) ? document.querySelector("[data-action=\"drive-health-check\"]") : null;
    const origHealthBtnText = healthBtn ? healthBtn.textContent : "";
    const scanStartedAt = Date.now();
    let currentPhase = "步驟 1/4：連線 Google 雲端並檢查同名資料夾...";
    let progressTimer = null;
    const renderScanProgress = function (phaseText) {
      if (phaseText) currentPhase = phaseText;
      if (!reportEl || opts.silent) return;
      const elapsedSec = Math.max(0, Math.floor((Date.now() - scanStartedAt) / 1000));
      reportEl.innerHTML = "<div style=\"padding:10px 12px; border:1px solid var(--border); border-left:3px solid var(--xblue); border-radius:8px; background:var(--bg-soft); color:var(--text);\">" +
        "<div style=\"font-weight:700; font-size:12.5px; color:var(--xblue);\">正在執行雲端健檢（已耗時 " + elapsedSec + " 秒）</div>" +
        "<div style=\"font-size:12px; color:var(--text-muted); margin-top:4px;\">" + escapeHtml(currentPhase) + "</div>" +
      "</div>";
    };
    _driveHealthCheckBusy = true;
    if (healthBtn) { healthBtn.disabled = true; healthBtn.style.opacity = "0.6"; healthBtn.textContent = "掃描中..."; }
    if (reportEl && !opts.silent) {
      renderScanProgress();
      progressTimer = setInterval(function () { renderScanProgress(); }, 1000);
    }
    const runTask = (async function () {
    try {

    const report = {
      checkedAt: Date.now(),
      folderName: (DriveSync.cfg.folderName || "X-Study_推學教材庫").trim(),
      activeFolderId: "",
      folders: [],
      issues: [],
      checks: [],
      summary: { totalFiles: 0, totalSizeMB: 0, indexedBooks: 0, orphanFiles: 0, duplicateNames: 0 },
      cleanupPlan: {
        zeroFiles: [],
        duplicateGroups: [],
        orphanFiles: [],
        protectedLocalOrphans: [],
        orphanSafeToClean: true,
        orphanLockedReason: "",
        totalSafeTrashCount: 0,
        uniqueSafeTrashFiles: []
      }
    };

    const addCheck = function (title, level, detail) {
      report.checks.push({ title: title, level: level, detail: detail });
      if (level === "error" || level === "warn") {
        report.issues.push({ title: title, level: level, detail: detail });
      }
    };

    // Check 7: 授權與連線狀態
    if (!isGDriveLoggedIn()) {
      addCheck("Google 授權狀態", "error", "尚未登入或登入憑證已過期，請先點上方「登入 Google 同步」。");
      _lastDriveHealthReport = report;
      if (reportEl) renderDriveHealthReport(report);
      return report;
    }
    const tokenLeftMin = Math.max(0, Math.round((gdriveTokenExpiresAt - Date.now()) / 60000));
    addCheck("Google 授權狀態", "ok", "已連線（憑證剩餘約 " + tokenLeftMin + " 分鐘）");

    try {
      const fName = report.folderName;
      // Check 1: 掃描所有同名推學資料夾（揪出多資料夾分裂問題並讀取各自書數與版次）
      const qFld = encodeURIComponent("name = '" + fName + "' and mimeType = 'application/vnd.google-apps.folder' and trashed = false");
      const fldRes = await fetchGDrive("https://www.googleapis.com/drive/v3/files?q=" + qFld + "&orderBy=createdTime&fields=files(id,name,createdTime,modifiedTime)");
      if (!fldRes.ok) throw new Error("查詢同名資料夾失敗（HTTP " + fldRes.status + "）");
      const fldData = await fldRes.json();
      const matchedFolders = Array.isArray(fldData.files) ? fldData.files : [];
      const activeId = await ensureGDriveFolder(fName);
      report.activeFolderId = activeId;

      const folderDetails = [];
      for (let i = 0; i < matchedFolders.length; i++) {
        renderScanProgress("步驟 2/4：讀取資料夾檔案與總目錄（" + (i + 1) + "/" + Math.max(1, matchedFolders.length) + "）...");
        const mf = matchedFolders[i];
        const qList = encodeURIComponent("'" + mf.id + "' in parents and trashed = false");
        const lRes = await fetchGDrive("https://www.googleapis.com/drive/v3/files?q=" + qList + "&pageSize=1000&fields=files(id,name,size,mimeType,modifiedTime)");
        const lData = lRes.ok ? await lRes.json() : { files: [] };
        const files = Array.isArray(lData.files) ? lData.files : [];
        const nfFiles = files.filter(function (f) { return f.mimeType !== "application/vnd.google-apps.folder"; });
        const bytes = nfFiles.reduce(function (s, f) { return s + (Number(f.size) || 0); }, 0);
        const idxInfo = await inspectFolderIndexCandidates(nfFiles);
        const fBooks = (idxInfo.bestData && Array.isArray(idxInfo.bestData.books)) ? idxInfo.bestData.books : [];
        const latestModTs = nfFiles.reduce(function (mx, f) {
          const ts = Date.parse((f && f.modifiedTime) || "") || 0;
          return ts > mx ? ts : mx;
        }, Date.parse(mf.modifiedTime || mf.createdTime || "") || 0);

        folderDetails.push({
          id: mf.id,
          name: mf.name,
          createdTime: mf.createdTime,
          modifiedTime: mf.modifiedTime,
          latestModTs: latestModTs,
          isActive: mf.id === activeId,
          files: files,
          nonFolderFiles: nfFiles,
          totalSizeMB: Math.round((bytes / (1024 * 1024)) * 100) / 100,
          idxInfo: idxInfo,
          indexData: idxInfo.bestData,
          idxCorrupt: idxInfo.idxCorrupt,
          syncRev: Number((idxInfo.bestData && idxInfo.bestData.syncRev) || 0),
          bookCount: fBooks.length,
          books: fBooks,
          missingBooks: [],
          overlapBooks: []
        });
      }

      const activeFolder = folderDetails.find(function (fd) { return fd.isActive; }) || folderDetails[0];
      const activeIdxInfo = activeFolder ? activeFolder.idxInfo : { candidates: [], parsedIndexById: {}, bestFile: null, bestData: null, idxCorrupt: false };
      const remoteIdx = activeIdxInfo.bestData;
      const idxCorrupt = activeIdxInfo.idxCorrupt;
      const remoteBooks = (remoteIdx && Array.isArray(remoteIdx.books)) ? remoteIdx.books : [];
      const activeBookIdSet = new Set(remoteBooks.map(function (b) { return String(b.id); }));

      // 計算每個未連線同名資料夾裡「主資料夾缺少的教材」與「重疊教材」
      folderDetails.forEach(function (fd) {
        if (fd.isActive) return;
        const fdFileNames = new Set(fd.nonFolderFiles.map(function (f) { return f.name; }));
        fd.books.forEach(function (b) {
          const bid = String(b.id);
          const item = {
            id: bid,
            title: b.title || bid,
            folderId: b.folderId || "",
            hasTextFile: fdFileNames.has("book_" + bid + ".json"),
            hasImgFile: fdFileNames.has("book_" + bid + "_imgs.json")
          };
          if (!activeBookIdSet.has(bid)) fd.missingBooks.push(item);
          else fd.overlapBooks.push(item);
        });
      });

      report.folders = folderDetails;

      if (folderDetails.length > 1) {
        const desc = folderDetails.map(function (fd, idx) {
          const extraMissing = (!fd.isActive && fd.missingBooks.length > 0)
            ? ("，含主資料夾缺少的 " + fd.missingBooks.length + " 本書")
            : "";
          return "資料夾 #" + (idx + 1) + (fd.isActive ? "（目前連線中）" : "（未連線）") +
            "：" + fd.bookCount + " 本書、rev " + fd.syncRev + "、共 " + fd.nonFolderFiles.length + " 檔（" + fd.totalSizeMB + " MB），建立於 " + formatTaipeiTime(fd.createdTime) + extraMissing;
        }).join("；");
        addCheck(
          "同名推學資料夾檢查",
          "error",
          "發現 " + folderDetails.length + " 個同名「" + fName + "」資料夾！若手機與平板各自連到不同資料夾會互不同步。" + desc + "。"
        );
      } else if (folderDetails.length === 1) {
        addCheck("同名推學資料夾檢查", "ok", "唯一「" + fName + "」資料夾，無分裂風險。");
      } else {
        addCheck("同名推學資料夾檢查", "warn", "雲端尚未建立同步資料夾，請先按「立即上載」。");
      }

      const files = activeFolder ? activeFolder.files : [];
      const nonFolderFiles = activeFolder ? activeFolder.nonFolderFiles : [];
      report.summary.totalFiles = nonFolderFiles.length;
      report.summary.totalSizeMB = activeFolder ? activeFolder.totalSizeMB : 0;

      renderScanProgress("步驟 3/4：比對總目錄、重複檔、文圖成對與孤兒安全鎖...");
      // Check 2: 資料夾內同名重複檔（並排出建議保留與移至垃圾桶副本）
      const filesByName = {};
      nonFolderFiles.forEach(function (f) {
        if (!filesByName[f.name]) filesByName[f.name] = [];
        filesByName[f.name].push(f);
      });
      const dupNames = Object.keys(filesByName).filter(function (nm) { return filesByName[nm].length > 1; });
      report.summary.duplicateNames = dupNames.length;
      dupNames.forEach(function (nm) {
        const picked = pickBestDuplicateFile(filesByName[nm], isDriveIndexFileName(nm) ? activeIdxInfo.parsedIndexById : null);
        if (picked.keep && picked.trash.length > 0) {
          report.cleanupPlan.duplicateGroups.push({
            name: nm,
            keep: picked.keep,
            trash: picked.trash
          });
        }
      });
      if (dupNames.length > 0) {
        addCheck("資料夾內同名重複檔", "error", "發現重複檔名：" + dupNames.join("、") + "（可能造成不同裝置讀到不同版本）。");
      } else {
        addCheck("資料夾內同名重複檔", "ok", "無同名重複檔。");
      }

      // Check 4: 0 位元組空檔、JSON 損毀與超過 20MB 肥檔預警
      const zeroFileObjs = nonFolderFiles.filter(function (f) { return Number(f.size || 0) === 0; });
      const zeroFiles = zeroFileObjs.map(function (f) { return f.name; });
      report.cleanupPlan.zeroFiles = zeroFileObjs.map(function (f) {
        return { id: f.id, name: f.name, size: Number(f.size || 0), reason: "0 位元組空檔" };
      });
      const hugeFiles = nonFolderFiles.filter(function (f) { return Number(f.size || 0) > 20 * 1024 * 1024; }).map(function (f) {
        return f.name + "（" + Math.round((Number(f.size) / (1024 * 1024)) * 10) / 10 + " MB）";
      });
      if (idxCorrupt) {
        addCheck("空檔、損毀與容量檢查", "error", "總目錄 index.json 無法解析（JSON 損毀），請改用本機「立即上載」或時光機還原。");
      } else if (zeroFiles.length > 0) {
        addCheck("空檔、損毀與容量檢查", "error", "發現 0 位元組異常空檔：" + zeroFiles.join("、") + "。");
      } else if (hugeFiles.length > 0) {
        addCheck("空檔、損毀與容量檢查", "warn", "檔案結構正常，但偵測到超大檔案（>20MB，行動網路同步可能較慢）：" + hugeFiles.join("、") + "。");
      } else {
        addCheck("空檔、損毀與容量檢查", "ok", "共 " + nonFolderFiles.length + " 檔（合計約 " + report.summary.totalSizeMB + " MB），無空檔或損毀目錄。");
      }

      // Check 3 & Check 5: 文／圖成對缺漏、目錄失聯書與孤兒殘留檔
      const fileSet = new Set(nonFolderFiles.map(function (f) { return f.name; }));
      report.summary.indexedBooks = remoteBooks.length;
      const indexedIds = activeBookIdSet;
      const localBookIds = new Set((Array.isArray(state.books) ? state.books : []).map(function (b) { return String(b.id); }));

      const missingTextBooks = [];
      const missingImgBooks = [];
      remoteBooks.forEach(function (b) {
        const bid = String(b.id);
        if (!fileSet.has("book_" + bid + ".json")) {
          missingTextBooks.push(b.title || bid);
        }
        const hasImgs = Array.isArray(b.chapters) && b.chapters.some(function (c) { return Number(c && c.imageCount) > 0; });
        if (hasImgs && !fileSet.has("book_" + bid + "_imgs.json")) {
          missingImgBooks.push(b.title || bid);
        }
      });

      const idxFileMissingOrCorrupt = !activeIdxInfo.bestFile || idxCorrupt;
      const orphanFiles = [];
      const orphanFileObjs = [];
      const protectedLocalOrphans = [];
      const imgOnlyBooks = [];

      if (!idxFileMissingOrCorrupt) {
        nonFolderFiles.forEach(function (f) {
          const mText = f.name.match(/^book_(.+).json$/);
          if (!mText) return;
          const raw = mText[1];
          if (raw.slice(-5) === "_imgs") {
            const bid = raw.slice(0, -5);
            if (!indexedIds.has(bid)) {
              orphanFiles.push(f.name);
              if (localBookIds.has(bid)) protectedLocalOrphans.push(f.name);
              else orphanFileObjs.push({ id: f.id, name: f.name, size: Number(f.size || 0), reason: "未登記孤兒圖片檔" });
            } else if (!fileSet.has("book_" + bid + ".json")) {
              imgOnlyBooks.push(bid);
            }
          } else {
            if (!indexedIds.has(raw)) {
              orphanFiles.push(f.name);
              if (localBookIds.has(raw)) protectedLocalOrphans.push(f.name);
              else orphanFileObjs.push({ id: f.id, name: f.name, size: Number(f.size || 0), reason: "未登記孤兒文字檔" });
            }
          }
        });
      }
      report.summary.orphanFiles = orphanFiles.length;
      report.cleanupPlan.orphanFiles = orphanFileObjs;
      report.cleanupPlan.protectedLocalOrphans = protectedLocalOrphans;

      if (idxFileMissingOrCorrupt) {
        addCheck("文／圖成對與失聯檢查", "warn", "雲端找不到有效總目錄 index.json，無法比對文／圖是否完整成對；若本機教材完整，建議按「立即上載」重建總目錄。");
      } else if (missingTextBooks.length > 0 || missingImgBooks.length > 0 || imgOnlyBooks.length > 0) {
        const parts = [];
        if (missingTextBooks.length > 0) parts.push("缺文字檔：" + missingTextBooks.join("、"));
        if (missingImgBooks.length > 0) parts.push("缺圖片檔：" + missingImgBooks.join("、"));
        if (imgOnlyBooks.length > 0) parts.push("只有圖片缺文字：" + imgOnlyBooks.join("、"));
        addCheck("文／圖成對與失聯檢查", "error", parts.join("；") + "。建議在完整裝置按「立即上載」補齊。");
      } else {
        addCheck("文／圖成對與失聯檢查", "ok", "目錄內 " + remoteBooks.length + " 本教材的文字檔與圖片檔皆完整成對。");
      }

      if (idxFileMissingOrCorrupt) {
        addCheck("孤兒殘留檔檢查", "warn", "總目錄 index.json 缺失或損毀，為防誤判正常書檔，已暫停孤兒檔判定與清理。");
      } else if (orphanFiles.length > 0) {
        const protNote = protectedLocalOrphans.length > 0
          ? ("（其中 " + protectedLocalOrphans.length + " 個仍存在於本機書櫃，已自動保護不列為清理對象）")
          : "";
        addCheck("孤兒殘留檔檢查", "warn", "發現 " + orphanFiles.length + " 個未登記在目錄中的殘留檔：" + orphanFiles.slice(0, 6).join("、") + (orphanFiles.length > 6 ? " 等" : "") + "（不影響閱讀，但佔雲端空間）" + protNote + "。");
      } else {
        addCheck("孤兒殘留檔檢查", "ok", "無未登記的殘留書檔。");
      }

      // Check 6: 本機與雲端版次與卡住佇列
      const remoteRev = Number((remoteIdx && remoteIdx.syncRev) || 0);
      const localRev = Number(DriveSync.localBaseRev || 0);
      const hasPending = localStorage.getItem("xstudy_pending_index_sync") === "1" || DriveSync.dirtyIndex || Object.keys(DriveSync.dirtyBooks || {}).length > 0 || Object.keys(DriveSync.deletedBooks || {}).length > 0;
      if (DriveSync.cloudVersionBlocked) {
        addCheck("雙機同步與版次狀態", "error", "雲端資料由較新版本寫入，本分頁已鎖定上傳，請先更新重整網頁。");
      } else if (idxFileMissingOrCorrupt) {
        addCheck("雙機同步與版次狀態", "warn", "雲端總目錄 index.json 缺失或損毀（本機 rev " + localRev + "），無法比對雙機版次；若本機教材完整，建議按「立即上載」重建總目錄。");
      } else if (hasPending) {
        addCheck("雙機同步與版次狀態", "warn", "本機尚有待上傳變更（本機 rev " + localRev + "／雲端 rev " + remoteRev + "），可按「立即上載」或稍候自動同步。");
      } else if (remoteRev > localRev) {
        addCheck("雙機同步與版次狀態", "warn", "雲端版次較新（本機 rev " + localRev + " < 雲端 rev " + remoteRev + "），建議點「立即下載」取得最新進度。");
      } else {
        addCheck("雙機同步與版次狀態", "ok", "本機與雲端一致（rev " + remoteRev + "），無卡住佇列。");
      }

      // 設定孤兒檔清理安全鎖，並彙整去重後的一鍵安全清理清單
      let orphanLockedReason = "";
      if (idxFileMissingOrCorrupt) orphanLockedReason = "總目錄缺失或損毀，暫鎖孤兒檔清理";
      else if (dupNames.some(isDriveIndexFileName)) orphanLockedReason = "存在多份同名總目錄，先保留孤兒檔待總目錄去重後再判定";
      else if (DriveSync.cloudVersionBlocked) orphanLockedReason = "雲端資料由較新版本寫入，已鎖定孤兒檔清理";
      else if (hasPending) orphanLockedReason = "本機尚有未上載變更，暫鎖孤兒檔清理以防誤刪剛建立的教材";
      report.cleanupPlan.orphanLockedReason = orphanLockedReason;
      report.cleanupPlan.orphanSafeToClean = !orphanLockedReason;

      const seenTrashIds = new Set();
      const uniqueTrash = [];
      const pushUniqueTrash = function (item) {
        if (!item || !item.id || seenTrashIds.has(item.id)) return;
        seenTrashIds.add(item.id);
        uniqueTrash.push(item);
      };
      report.cleanupPlan.zeroFiles.forEach(pushUniqueTrash);
      report.cleanupPlan.duplicateGroups.forEach(function (g) {
        g.trash.forEach(function (tf) {
          pushUniqueTrash({ id: tf.id, name: tf.name, size: Number(tf.size || 0), reason: "重複副本（保留較新版）" });
        });
      });
      if (report.cleanupPlan.orphanSafeToClean) {
        report.cleanupPlan.orphanFiles.forEach(pushUniqueTrash);
      }
      report.cleanupPlan.uniqueSafeTrashFiles = uniqueTrash;
      report.cleanupPlan.totalSafeTrashCount = uniqueTrash.length;

      renderScanProgress("步驟 4/4：彙整健檢報告與可安全清理清單...");
      // 順手確認中文說明檔是否存在
      if (!fileSet.has(DRIVE_README_FILENAME)) {
        addCheck("雲端中文導覽說明檔", "warn", "資料夾內尚未建立「" + DRIVE_README_FILENAME + "」，點右上「更新說明檔」即可立即建立。");
      } else {
        addCheck("雲端中文導覽說明檔", "ok", "已具備「" + DRIVE_README_FILENAME + "」。");
      }
    } catch (err) {
      addCheck("雲端掃描過程", "error", "掃描失敗：" + ((err && err.message) || String(err)));
    }

    _lastDriveHealthReport = report;
    if (reportEl) renderDriveHealthReport(report);
    return report;
    } finally {
      if (progressTimer) clearInterval(progressTimer);
      if (healthBtn) { healthBtn.disabled = false; healthBtn.style.opacity = ""; healthBtn.textContent = origHealthBtnText; }
      _driveHealthCheckBusy = false;
      _driveHealthCheckPromise = null;
    }
    })();
    _driveHealthCheckPromise = runTask;
    return runTask;
  }

  let _driveCleanupBusy = false;

  function startDriveOpProgress(title, btnSelector, busyLabel, opts) {
    return window.XStudy.uiKit.startDriveOpProgress(title, btnSelector, busyLabel, opts, { escapeHtml: escapeHtml });
  }

  async function runDriveQuickCleanup(opts) {
    opts = opts || {};
    if (_driveCleanupBusy) {
      if (!opts.silent) showToast("雲端整理進行中，請稍候完成...");
      return { ok: false, busy: true };
    }
    if (!isGDriveLoggedIn()) {
      if (!opts.silent) showToast("請先登入 Google 雲端後再執行整理");
      return { ok: false, reason: "not_logged_in" };
    }
    const report = _lastDriveHealthReport || await runDriveFolderHealthCheck({ silent: true });
    const plan = report && report.cleanupPlan;
    if (!plan) {
      if (!opts.silent) showToast("請先執行一次雲端健檢");
      return { ok: false, reason: "no_plan" };
    }
    const targets = Array.isArray(plan.uniqueSafeTrashFiles) ? plan.uniqueSafeTrashFiles : [];
    if (!targets.length) {
      if (plan.orphanLockedReason && Array.isArray(plan.orphanFiles) && plan.orphanFiles.length > 0) {
        if (!opts.silent) showToast("目前沒有可自動清理項目（" + plan.orphanLockedReason + "）");
      } else {
        if (!opts.silent) showToast("雲端很乾淨，沒有需要清理的異常檔案");
      }
      return { ok: true, trashedCount: 0, skipped: true };
    }

    const dupTrashCnt = (plan.duplicateGroups || []).reduce(function (s, g) { return s + ((g.trash && g.trash.length) || 0); }, 0);
    const zeroCnt = (plan.zeroFiles || []).length;
    const orphanCnt = plan.orphanSafeToClean ? (plan.orphanFiles || []).length : 0;
    const previewNames = targets.slice(0, 8).map(function (t) { return "・" + t.name + "（" + t.reason + "）"; }).join("\n");
    const moreLine = targets.length > 8 ? ("\n...等共 " + targets.length + " 個檔案") : "";
    const lockNote = (!plan.orphanSafeToClean && (plan.orphanFiles || []).length > 0)
      ? ("\n\n註：" + plan.orphanLockedReason + "，本次不會動到孤兒檔。")
      : "";

    const msg =
      "確定要將以下 " + targets.length + " 個異常檔案移至 Google 雲端垃圾桶嗎？（30 天內隨時可於 Google 雲端垃圾桶還原，絕不永久刪除）\n\n" +
      "分類摘要：0 位元組空檔 " + zeroCnt + " 個、重複舊副本 " + dupTrashCnt + " 個、安全孤兒檔 " + orphanCnt + " 個\n\n" +
      previewNames + moreLine + lockNote;

    if (!opts.skipConfirm && !confirm(msg)) {
      return { ok: false, cancelled: true };
    }

    _driveCleanupBusy = true;
    const opProg = startDriveOpProgress("正在一鍵安全清理雲端異常檔", "[data-action=\"drive-cleanup-all\"]", "清理中...", opts);
    try {
      opProg.update("步驟 1/3：建立本機時光機安全備份...");
      await saveTimeMachineSnapshot("雲端一鍵清理前備份", { force: true });
      const trashed = [];
      const failed = [];
      for (let i = 0; i < targets.length; i++) {
        const item = targets[i];
        opProg.update("步驟 2/3：移至垃圾桶（" + (i + 1) + "/" + targets.length + "）：" + item.name);
        try {
          await trashGDriveFileById(item.id);
          trashed.push(item);
        } catch (err) {
          failed.push({ id: item.id, name: item.name, error: (err && err.message) || String(err) });
        }
      }

      if (trashed.length > 0) {
        opProg.update("步驟 3/3：更新雲端中文說明檔並重新健檢...");
        await syncDriveReadmeFile(null, { force: true, silent: true }).catch(function () {});
      }
      opProg.stop();
      await runDriveFolderHealthCheck({ silent: !!opts.silent });

      if (failed.length > 0) {
        if (!opts.silent) showToast("已將 " + trashed.length + " 檔移至垃圾桶，另有 " + failed.length + " 檔失敗，請重試");
      } else {
        if (!opts.silent) showToast("整理完成！已將 " + trashed.length + " 個異常檔移至 Google 雲端垃圾桶（30 天內可還原）");
      }
      return { ok: failed.length === 0, trashedCount: trashed.length, failedCount: failed.length, trashed: trashed, failed: failed };
    } finally {
      opProg.stop();
      _driveCleanupBusy = false;
    }
  }

  async function switchActiveDriveFolder(folderId, opts) {
    opts = opts || {};
    if (_driveCleanupBusy) {
      if (!opts.silent) showToast("雲端整理進行中，請稍候完成...");
      return { ok: false, busy: true };
    }
    if (!folderId || !isGDriveLoggedIn()) {
      if (!opts.silent) showToast("請先登入 Google 雲端並執行健檢");
      return { ok: false, reason: "invalid_state" };
    }
    const report = _lastDriveHealthReport || await runDriveFolderHealthCheck({ silent: true });
    const folders = (report && Array.isArray(report.folders)) ? report.folders : [];
    const target = folders.find(function (f) { return f.id === folderId; });
    if (!target) {
      if (!opts.silent) showToast("找不到指定的雲端資料夾，請重新健檢");
      return { ok: false, reason: "not_found" };
    }
    if (target.isActive) {
      if (!opts.silent) showToast("目前已經連線在這個資料夾");
      return { ok: true, alreadyActive: true };
    }

    const msg =
      "確定要改連至這個「" + report.folderName + "」資料夾嗎？\n\n" +
      "・教材數：" + target.bookCount + " 本\n" +
      "・同步版次：rev " + target.syncRev + "\n" +
      "・檔案數／容量：" + target.nonFolderFiles.length + " 檔（" + target.totalSizeMB + " MB）\n" +
      "・建立時間：" + formatTaipeiTime(target.createdTime) + "\n\n" +
      "切換前會自動保留本機時光機還原點；切換後請依需要點「立即下載」同步該資料夾內容。";

    if (!opts.skipConfirm && !confirm(msg)) {
      return { ok: false, cancelled: true };
    }

    _driveCleanupBusy = true;
    const opProg = startDriveOpProgress("正在切換連線雲端資料夾", '[data-action="drive-folder-switch"][data-folder-id="' + target.id + '"]', "切換中...", opts);
    try {
      opProg.update("步驟 1/2：建立本機時光機安全備份...");
      await saveTimeMachineSnapshot("切換雲端資料夾前備份", { force: true });
      opProg.update("步驟 2/2：切換連線目標並重新健檢...");
      setPreferredDriveFolderId(report.folderName, target.id);
      cachedFolderId = target.id;
      cachedFolderName = report.folderName;
      DriveSync.localBaseRev = 0;
      DriveSync.hydrated = false;
      opProg.stop();
      await runDriveFolderHealthCheck({ silent: !!opts.silent });
      if (!opts.silent) showToast("已改連至目標資料夾（" + target.bookCount + " 本書、rev " + target.syncRev + "），確認後可點「立即下載」");
      return { ok: true, activeFolderId: target.id };
    } finally {
      opProg.stop();
      _driveCleanupBusy = false;
    }
  }

  async function trashDuplicateDriveFolder(folderId, opts) {
    opts = opts || {};
    if (_driveCleanupBusy) {
      if (!opts.silent) showToast("雲端整理進行中，請稍候完成...");
      return { ok: false, busy: true };
    }
    if (!folderId || !isGDriveLoggedIn()) {
      if (!opts.silent) showToast("請先登入 Google 雲端並執行健檢");
      return { ok: false, reason: "invalid_state" };
    }
    const report = _lastDriveHealthReport || await runDriveFolderHealthCheck({ silent: true });
    const folders = (report && Array.isArray(report.folders)) ? report.folders : [];
    const target = folders.find(function (f) { return f.id === folderId; });
    if (!target) {
      if (!opts.silent) showToast("找不到指定的重複資料夾，請重新健檢");
      return { ok: false, reason: "not_found" };
    }
    if (target.isActive) {
      if (!opts.silent) showToast("無法丟棄目前連線中的主資料夾，請先「改連其他資料夾」後再操作");
      return { ok: false, reason: "cannot_trash_active" };
    }

    const missingList = Array.isArray(target.missingBooks) ? target.missingBooks : [];
    const warnMissing = missingList.length > 0
      ? ("\n\n【重要提醒】這個資料夾裡還有主資料夾缺少的 " + missingList.length + " 本書：" +
          missingList.slice(0, 5).map(function (b) { return "《" + b.title + "》"; }).join("、") +
          (missingList.length > 5 ? " 等" : "") +
          "。建議改按「合併缺漏並移至垃圾桶」以免漏掉教材！")
      : "\n\n此資料夾不含主資料夾缺少的新教材。";

    const msg =
      "確定要將這個未連線的重複資料夾移至 Google 雲端垃圾桶嗎？（30 天內隨時可還原）\n\n" +
      "・教材數：" + target.bookCount + " 本｜同步版次：rev " + target.syncRev + "\n" +
      "・檔案數／容量：" + target.nonFolderFiles.length + " 檔（" + target.totalSizeMB + " MB）\n" +
      "・建立時間：" + formatTaipeiTime(target.createdTime) + warnMissing;

    if (!opts.skipConfirm && !confirm(msg)) {
      return { ok: false, cancelled: true };
    }

    _driveCleanupBusy = true;
    const opProg = startDriveOpProgress("正在將重複資料夾移至垃圾桶", '[data-action="drive-folder-trash"][data-folder-id="' + target.id + '"]', "移至垃圾桶...", opts);
    try {
      opProg.update("步驟 1/3：建立本機時光機安全備份...");
      await saveTimeMachineSnapshot("移棄重複雲端資料夾前備份", { force: true });
      opProg.update("步驟 2/3：將重複資料夾移至 Google 雲端垃圾桶...");
      await trashGDriveFileById(target.id);
      opProg.update("步驟 3/3：重新執行雲端健檢...");
      if (getPreferredDriveFolderId(report.folderName) === target.id) {
        setPreferredDriveFolderId(report.folderName, "");
      }
      opProg.stop();
      await runDriveFolderHealthCheck({ silent: !!opts.silent });
      if (!opts.silent) showToast("已將重複資料夾移至 Google 雲端垃圾桶（30 天內可還原）");
      return { ok: true, trashedFolderId: target.id };
    } catch (err) {
      if (!opts.silent) showToast("移至垃圾桶失敗：" + ((err && err.message) || String(err)));
      return { ok: false, error: (err && err.message) || String(err) };
    } finally {
      opProg.stop();
      _driveCleanupBusy = false;
    }
  }

  async function mergeAndTrashDuplicateDriveFolder(sourceFolderId, opts) {
    opts = opts || {};
    if (_driveCleanupBusy) {
      if (!opts.silent) showToast("雲端整理進行中，請稍候完成...");
      return { ok: false, busy: true };
    }
    if (!sourceFolderId || !isGDriveLoggedIn()) {
      if (!opts.silent) showToast("請先登入 Google 雲端並執行健檢");
      return { ok: false, reason: "invalid_state" };
    }
    const report = _lastDriveHealthReport || await runDriveFolderHealthCheck({ silent: true });
    const folders = (report && Array.isArray(report.folders)) ? report.folders : [];
    const activeFolder = folders.find(function (f) { return f.isActive; });
    const sourceFolder = folders.find(function (f) { return f.id === sourceFolderId; });

    if (!activeFolder || !sourceFolder) {
      if (!opts.silent) showToast("找不到資料夾資訊，請先重新健檢");
      return { ok: false, reason: "not_found" };
    }
    if (sourceFolder.isActive) {
      if (!opts.silent) showToast("無法合併目前連線中的主資料夾本身");
      return { ok: false, reason: "same_folder" };
    }

    // 合併前安全鎖：主資料夾必須健康，禁止在損毀、重複總目錄、版本鎖定或本機未上載狀態下硬合併
    const hasPending = localStorage.getItem("xstudy_pending_index_sync") === "1" || DriveSync.dirtyIndex || Object.keys(DriveSync.dirtyBooks || {}).length > 0 || Object.keys(DriveSync.deletedBooks || {}).length > 0;
    const activeHasDupIdx = (activeFolder.idxInfo && activeFolder.idxInfo.candidates && activeFolder.idxInfo.candidates.length > 1);
    if (activeFolder.idxCorrupt) {
      if (!opts.silent) showToast("主資料夾總目錄損毀，已鎖定自動合併，請先在本機「立即上載」修復主資料夾");
      return { ok: false, reason: "active_index_corrupt" };
    }
    if (activeHasDupIdx) {
      if (!opts.silent) showToast("主資料夾存在多份同名總目錄，請先點上方「一鍵清理」完成去重再合併");
      return { ok: false, reason: "active_dup_index" };
    }
    if (DriveSync.cloudVersionBlocked) {
      if (!opts.silent) showToast("雲端由較新版本寫入，已鎖定合併，請先更新重整網頁");
      return { ok: false, reason: "cloud_version_blocked" };
    }
    if (hasPending) {
      if (!opts.silent) showToast("本機尚有未上載變更，請先按「立即上載」同步完成後再合併");
      return { ok: false, reason: "local_pending" };
    }
    if (sourceFolder.idxCorrupt) {
      if (!opts.silent) showToast("來源資料夾總目錄損毀無法自動讀取，建議先檢查或直接移至垃圾桶");
      return { ok: false, reason: "source_index_corrupt" };
    }

    const missingBooks = Array.isArray(sourceFolder.missingBooks) ? sourceFolder.missingBooks : [];
    const overlapBooks = Array.isArray(sourceFolder.overlapBooks) ? sourceFolder.overlapBooks : [];
    const previewAdd = missingBooks.length > 0
      ? ("將補搬進主資料夾的缺漏教材（" + missingBooks.length + " 本，不覆蓋主資料夾現有書）：\n" +
          missingBooks.slice(0, 8).map(function (b) { return "・《" + b.title + "》"; }).join("\n") +
          (missingBooks.length > 8 ? "\n...等" : ""))
      : "來源資料夾沒有主資料夾缺少的新教材。";
    const overlapNote = overlapBooks.length > 0
      ? ("\n\n已存在於主資料夾、將自動略過不覆蓋：" + overlapBooks.length + " 本。")
      : "";

    const msg =
      "確定要合併這個重複資料夾並將它移至 Google 雲端垃圾桶嗎？\n\n" +
      previewAdd + overlapNote +
      "\n\n【安全承諾】所有缺漏檔案與新總目錄都確認寫入成功後，才會將舊資料夾移至垃圾桶（30 天內可還原）；若中途失敗，舊資料夾將原封不動保留。";

    if (!opts.skipConfirm && !confirm(msg)) {
      return { ok: false, cancelled: true };
    }

    _driveCleanupBusy = true;
    const opProg = startDriveOpProgress("正在合併缺漏教材並收整舊資料夾", '[data-action="drive-folder-merge-trash"][data-folder-id="' + sourceFolder.id + '"]', "合併中...", opts);
    try {
      opProg.update("步驟 1/4：建立本機時光機安全備份...");
      await saveTimeMachineSnapshot("合併重複雲端資料夾前備份", { force: true });

      const srcIdx = sourceFolder.indexData || { books: [], folders: [] };
      const baseIdx = activeFolder.indexData
        ? JSON.parse(JSON.stringify(activeFolder.indexData))
        : JSON.parse(JSON.stringify(buildSettingsIndex()));
      if (!Array.isArray(baseIdx.books)) baseIdx.books = [];
      if (!Array.isArray(baseIdx.folders)) baseIdx.folders = [];

      const activeFolderIdSet = new Set(baseIdx.folders.map(function (f) { return String(f.id); }));
      const activeBookIdSet = new Set(baseIdx.books.map(function (b) { return String(b.id); }));
      const srcBookMap = {};
      (Array.isArray(srcIdx.books) ? srcIdx.books : []).forEach(function (b) {
        if (b && b.id) srcBookMap[String(b.id)] = b;
      });

      // 將來源資料夾檔案依檔名分組，避免來源資料夾本身有同名檔時搬錯版本
      const srcFilesByName = {};
      (sourceFolder.nonFolderFiles || []).forEach(function (f) {
        if (!srcFilesByName[f.name]) srcFilesByName[f.name] = [];
        srcFilesByName[f.name].push(f);
      });

      const copiedBooks = [];
      for (let i = 0; i < missingBooks.length; i++) {
        const mb = missingBooks[i];
        opProg.update("步驟 2/4：補搬缺漏教材（" + (i + 1) + "/" + missingBooks.length + "）：" + (mb.title || mb.id));
        const bid = String(mb.id);
        if (activeBookIdSet.has(bid)) continue;
        const srcMeta = srcBookMap[bid];
        if (!srcMeta) continue;

        const textName = "book_" + bid + ".json";
        const textCands = srcFilesByName[textName] || [];
        if (textCands.length > 0) {
          const bestText = pickBestDuplicateFile(textCands, null).keep;
          const tRes = await fetchGDrive("https://www.googleapis.com/drive/v3/files/" + bestText.id + "?alt=media");
          if (!tRes.ok) throw new Error("讀取來源教材文字檔失敗：" + textName);
          const rawText = await tRes.text();
          try { JSON.parse(rawText); } catch (e) { throw new Error("來源教材文字檔 JSON 損毀：" + textName); }
          await writeGDriveFile(activeFolder.id, textName, rawText, "application/json");
        }

        const imgName = "book_" + bid + "_imgs.json";
        const imgCands = srcFilesByName[imgName] || [];
        if (imgCands.length > 0) {
          const bestImg = pickBestDuplicateFile(imgCands, null).keep;
          const imgRes = await fetchGDrive("https://www.googleapis.com/drive/v3/files/" + bestImg.id + "?alt=media");
          if (!imgRes.ok) throw new Error("讀取來源教材圖片檔失敗：" + imgName);
          const rawImg = await imgRes.text();
          try { JSON.parse(rawImg); } catch (e) { throw new Error("來源教材圖片檔 JSON 損毀：" + imgName); }
          await writeGDriveFile(activeFolder.id, imgName, rawImg, "application/json");
        }

        baseIdx.books.push(JSON.parse(JSON.stringify(srcMeta)));
        activeBookIdSet.add(bid);
        copiedBooks.push(mb.title || bid);
      }

      // 補齊缺漏教材所需的自訂資料夾（只加不覆蓋）
      if (copiedBooks.length > 0 && Array.isArray(srcIdx.folders)) {
        srcIdx.folders.forEach(function (sf) {
          if (sf && sf.id && !activeFolderIdSet.has(String(sf.id))) {
            baseIdx.folders.push(JSON.parse(JSON.stringify(sf)));
            activeFolderIdSet.add(String(sf.id));
          }
        });
      }

      opProg.update("步驟 3/4：寫回合併後總目錄並將舊資料夾移至垃圾桶...");
      // 只有當確實有補搬書時才寫回新總目錄
      if (copiedBooks.length > 0) {
        const nextRev = Math.max(
          Number(baseIdx.syncRev || 0),
          Number(sourceFolder.syncRev || 0),
          Number(DriveSync.localBaseRev || 0)
        ) + 1;
        baseIdx.syncRev = nextRev;
        baseIdx.updatedAt = Date.now();
        baseIdx.lastWriterAppVer = "v" + getSyncAppVerNum();
        baseIdx.lastWriterAppVerNum = getSyncAppVerNum();
        await writeGDriveFile(activeFolder.id, "index.json", JSON.stringify(baseIdx), "application/json");
      }

      // 全部缺漏書與總目錄皆成功落盤後，才將舊資料夾移至垃圾桶
      await trashGDriveFileById(sourceFolder.id);
      if (getPreferredDriveFolderId(report.folderName) === sourceFolder.id) {
        setPreferredDriveFolderId(report.folderName, "");
      }

      opProg.update("步驟 4/4：更新中文說明檔並重新健檢...");
      await syncDriveReadmeFile(baseIdx, { force: true, silent: true }).catch(function () {});
      opProg.stop();
      await runDriveFolderHealthCheck({ silent: !!opts.silent });

      if (copiedBooks.length > 0) {
        if (!opts.silent) showToast("合併完成！已補搬 " + copiedBooks.length + " 本缺漏教材並將舊資料夾移至垃圾桶，請點「立即下載」更新本機書櫃");
      } else {
        if (!opts.silent) showToast("確認無缺漏教材，已將重複資料夾移至 Google 雲端垃圾桶（30 天內可還原）");
      }
      return { ok: true, mergedCount: copiedBooks.length, mergedTitles: copiedBooks, trashedFolderId: sourceFolder.id };
    } catch (err) {
      if (!opts.silent) showToast("合併已安全中止（舊資料夾完整保留未動）：" + ((err && err.message) || String(err)));
      return { ok: false, abortedSafely: true, error: (err && err.message) || String(err) };
    } finally {
      opProg.stop();
      _driveCleanupBusy = false;
    }
  }

  function renderDriveHealthReport(report) {
    const el = document.getElementById("drive-health-report");
    if (!el || !report) return;
    const errCnt = report.issues.filter(function (i) { return i.level === "error"; }).length;
    const warnCnt = report.issues.filter(function (i) { return i.level === "warn"; }).length;
    const headColor = errCnt > 0 ? "#e0245e" : (warnCnt > 0 ? "#d97706" : "var(--xblue)");
    const headText = errCnt > 0
      ? ("發現 " + errCnt + " 項異常" + (warnCnt > 0 ? ("、" + warnCnt + " 項提醒") : ""))
      : (warnCnt > 0 ? ("大致正常，有 " + warnCnt + " 項提醒") : "全部健康，未發現異常");

    const plan = report.cleanupPlan || { totalSafeTrashCount: 0, zeroFiles: [], duplicateGroups: [], orphanFiles: [], orphanSafeToClean: true, orphanLockedReason: "" };
    const dupCnt = (plan.duplicateGroups || []).reduce(function (s, g) { return s + ((g.trash && g.trash.length) || 0); }, 0);
    const zeroCnt = (plan.zeroFiles || []).length;
    const orphanSafeCnt = plan.orphanSafeToClean ? (plan.orphanFiles || []).length : 0;

    let cleanupBannerHtml = "";
    if (plan.totalSafeTrashCount > 0) {
      const detailParts = [];
      if (zeroCnt > 0) detailParts.push("空檔 " + zeroCnt + " 個");
      if (dupCnt > 0) detailParts.push("重複舊副本 " + dupCnt + " 個");
      if (orphanSafeCnt > 0) detailParts.push("孤兒檔 " + orphanSafeCnt + " 個");
      const lockHint = (!plan.orphanSafeToClean && (plan.orphanFiles || []).length > 0)
        ? ("｜已暫鎖孤兒檔：" + plan.orphanLockedReason)
        : "";
      cleanupBannerHtml =
        '<div style="padding:10px; border:1px solid var(--xblue); border-radius:10px; background:var(--surface); margin-bottom:8px; display:flex; flex-direction:column; gap:6px;">' +
          '<div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">' +
            '<div style="font-size:12px; font-weight:800; color:var(--text);">可一鍵安全整理：' + escapeHtml(detailParts.join("、")) + '</div>' +
            '<button class="btn btn-primary" style="padding:5px 12px; font-size:12px; flex-shrink:0;" data-action="drive-cleanup-all" type="button">一鍵清理 ' + plan.totalSafeTrashCount + ' 個異常檔</button>' +
          '</div>' +
          '<div style="font-size:11px; color:var(--text-muted); line-height:1.45;">全部移至 Google 雲端垃圾桶（30 天內可還原，絕不永久刪除）；整理前會顯示清單確認並自動建立本機時光機備份' + escapeHtml(lockHint) + '。</div>' +
        '</div>';
    } else if (!plan.orphanSafeToClean && (plan.orphanFiles || []).length > 0) {
      cleanupBannerHtml =
        '<div style="padding:8px 10px; border:1px dashed var(--border-strong); border-radius:8px; margin-bottom:8px; font-size:11.5px; color:var(--text-muted);">孤兒檔自動清理已安全鎖定：' + escapeHtml(plan.orphanLockedReason) + '。</div>';
    }

    let dupFoldersHtml = "";
    if (Array.isArray(report.folders) && report.folders.length > 1) {
      const fCards = report.folders.map(function (fd, idx) {
        const tag = fd.isActive
          ? '<span style="font-size:11px; font-weight:800; color:var(--xblue);">目前連線中</span>'
          : '<span style="font-size:11px; font-weight:800; color:#e0245e;">未連線重複資料夾</span>';
        const missingNames = (fd.missingBooks || []).slice(0, 4).map(function (b) { return "《" + b.title + "》"; }).join("、");
        const diffLine = fd.isActive
          ? '<div style="font-size:11.5px; color:var(--text-muted);">此為本裝置目前同步寫入的主資料夾。</div>'
          : ((fd.missingBooks && fd.missingBooks.length > 0)
              ? '<div style="font-size:11.5px; color:#d97706; font-weight:700;">含主資料夾缺少的 ' + fd.missingBooks.length + ' 本教材：' + escapeHtml(missingNames) + (fd.missingBooks.length > 4 ? " 等" : "") + '</div>'
              : '<div style="font-size:11.5px; color:var(--text-muted);">未發現主資料夾缺少的新教材，可安心收整。</div>');
        const actions = fd.isActive ? "" : (
          '<div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:4px;">' +
            '<button class="btn btn-primary" style="padding:4px 10px; font-size:11.5px;" data-action="drive-folder-merge-trash" data-folder-id="' + escapeHtml(fd.id) + '" type="button">合併缺漏並移至垃圾桶</button>' +
            '<button class="btn btn-ghost" style="padding:4px 10px; font-size:11.5px;" data-action="drive-folder-switch" data-folder-id="' + escapeHtml(fd.id) + '" type="button">改連此資料夾</button>' +
            '<button class="btn btn-ghost" style="padding:4px 10px; font-size:11.5px; color:#e0245e;" data-action="drive-folder-trash" data-folder-id="' + escapeHtml(fd.id) + '" type="button">直接移至垃圾桶</button>' +
          '</div>'
        );
        return '<div style="padding:8px 10px; border:1px solid var(--border); border-radius:8px; background:var(--bg); display:flex; flex-direction:column; gap:3px;">' +
          '<div style="display:flex; justify-content:space-between; align-items:center; gap:6px;"><span style="font-weight:800; color:var(--text);">資料夾 #' + (idx + 1) + '</span>' + tag + '</div>' +
          '<div style="font-size:11.5px; color:var(--text-muted);">' + fd.bookCount + ' 本教材 · 同步版次 rev ' + fd.syncRev + ' · ' + (fd.nonFolderFiles ? fd.nonFolderFiles.length : 0) + ' 檔（' + fd.totalSizeMB + ' MB）· 建立於 ' + escapeHtml(formatTaipeiTime(fd.createdTime)) + '</div>' +
          diffLine + actions +
        '</div>';
      }).join("");
      dupFoldersHtml =
        '<div style="padding:10px; border:1px solid #e0245e; border-radius:10px; background:var(--surface); margin-bottom:8px; display:flex; flex-direction:column; gap:6px;">' +
          '<div style="font-size:12px; font-weight:800; color:#e0245e;">同名推學資料夾對照與收整（共 ' + report.folders.length + ' 個）</div>' +
          fCards +
        '</div>';
    }

    const rows = report.checks.map(function (c) {
      const badge = c.level === "error" ? "異常" : (c.level === "warn" ? "提醒" : "正常");
      const badgeColor = c.level === "error" ? "#e0245e" : (c.level === "warn" ? "#d97706" : "var(--xblue)");
      return '<div style="padding:6px 8px; border:1px solid var(--border); border-radius:8px; background:var(--bg); display:flex; flex-direction:column; gap:2px;">' +
        '<div style="display:flex; justify-content:space-between; align-items:center; gap:6px;"><span style="font-weight:700; color:var(--text);">' + escapeHtml(c.title) + '</span><span style="font-size:11px; font-weight:800; color:' + badgeColor + ';">' + badge + '</span></div>' +
        '<div style="font-size:11.5px; color:var(--text-muted); line-height:1.45;">' + escapeHtml(c.detail) + '</div>' +
      '</div>';
    }).join("");

    el.innerHTML =
      '<div style="font-weight:800; color:' + headColor + '; margin-bottom:6px;">' + escapeHtml(headText) + '（掃描於 ' + escapeHtml(formatTaipeiTime(report.checkedAt)) + '）</div>' +
      cleanupBannerHtml +
      dupFoldersHtml +
      '<div style="display:flex; flex-direction:column; gap:6px;">' + rows + '</div>';
  }

  function getSyncAppVerNum() {
    if (typeof window !== "undefined" && window.__XSTUDY_VER_NUM__) return Number(window.__XSTUDY_VER_NUM__) || 151;
    return 164;
  }

  function detectSyncRegression(remoteIdx, opts) {
    const isCloudMerge = !!(opts && opts.isCloudMerge);
    const reasons = [];
    if (!remoteIdx || !Array.isArray(remoteIdx.books) || !Array.isArray(state.books) || state.books.length === 0) {
      return reasons;
    }
    const localMap = {};
    const remoteMap = {};
    let localCategorized = 0;
    state.books.forEach(function (b) {
      localMap[String(b.id)] = b;
      if (b.folderId) localCategorized++;
    });
    let remoteCategorized = 0;
    let folderWipedCount = 0;
    let chapterStructMismatch = 0;
    let chapterWipedCount = 0;
    remoteIdx.books.forEach(function (rb) {
      if (!rb || rb.id === undefined) return;
      remoteMap[String(rb.id)] = rb;
      if (rb.folderId) remoteCategorized++;
      const lb = localMap[String(rb.id)];
      if (lb) {
        if (lb.folderId && !rb.folderId) folderWipedCount++;
        const lLen = (lb.chapters || []).length;
        const rLen = (rb.chapters || []).length;
        if (lLen > 0 && Array.isArray(rb.chapters) && rLen === 0) {
          chapterWipedCount++;
        } else if (lLen > 0 && rLen > 0 && lLen !== rLen && (Number(lb.updatedAt) || 0) >= (Number(rb.updatedAt) || 0)) {
          chapterStructMismatch++;
        }
      }
    });
    if (localCategorized > 0 && folderWipedCount > 0 && (remoteCategorized === 0 || folderWipedCount >= 2)) {
      reasons.push(folderWipedCount + " 本已分類教材將退回未分類");
    }
    if (chapterWipedCount > 0) {
      reasons.push(chapterWipedCount + " 本教材章節清單將被清空");
    }
    if (chapterStructMismatch > 0) {
      reasons.push(chapterStructMismatch + " 本教材章節數與本機較新版本不符");
    }
    const dirtyMap = (DriveSync && DriveSync.dirtyBooks) || {};
    let unsyncedDropCount = 0;
    if (!isCloudMerge) {
      state.books.forEach(function (lb) {
        const key = String(lb.id);
        if (!remoteMap[key] && dirtyMap[key]) unsyncedDropCount++;
      });
    }
    if (unsyncedDropCount > 0) {
      reasons.push("本機尚有 " + unsyncedDropCount + " 本未上傳新教材將被移除");
    }
    const localBookCount = state.books.length;
    const remoteBookCount = remoteIdx.books.length;
    if (localBookCount >= 2 && remoteBookCount < localBookCount && (Number(remoteIdx.syncRev) || 0) <= (DriveSync.localBaseRev || 0)) {
      reasons.push("教材總數將由 " + localBookCount + " 本減少為 " + remoteBookCount + " 本");
    }
    return reasons;
  }

  async function loadTimeMachineSnapshots() {
    try {
      const list = await PersistentDB.getKV("time_machine_snapshots_v1");
      if (Array.isArray(list)) return list;
    } catch (e) {
      console.error("[TimeMachine] 讀取本機還原點失敗:", e);
    }
    return [];
  }

  async function saveTimeMachineSnapshot(reason, opts) {
    opts = opts || {};
    try {
      const list = await loadTimeMachineSnapshots();
      const idx = buildSettingsIndex();
      const now = Date.now();
      const bookCount = (idx.books || []).length;
      const folderCount = (idx.folders || []).length;
      const quizCount = idx.quizResults ? Object.keys(idx.quizResults).length : 0;
      // 30 秒內非手動且狀態未變動時才略過，避免連續洗掉舊點
      if (!opts.force && list.length > 0 && (now - (list[0].createdAt || 0) < 30000)) {
        const last = list[0];
        if (last.bookCount === bookCount && last.folderCount === folderCount && last.quizCount === quizCount) {
          return last;
        }
      }
      const snap = {
        id: "tm_" + now + "_" + Math.random().toString(36).slice(2, 6),
        createdAt: now,
        reason: reason || "自動備份",
        bookCount: (idx.books || []).length,
        folderCount: (idx.folders || []).length,
        quizCount: quizCount,
        indexData: JSON.parse(JSON.stringify(idx))
      };
      const next = [snap].concat(list).slice(0, 3);
      await PersistentDB.setKV("time_machine_snapshots_v1", next);
      return snap;
    } catch (e) {
      console.warn("saveTimeMachineSnapshot failed:", e);
      return null;
    }
  }

  async function restoreTimeMachineSnapshot(snapId, btn) {
    return runWithBusyButton("restore-tm-snapshot", {
      btn: btn,
      selector: snapId ? ('[data-action="restore-tm-snapshot"][data-snap-id="' + String(snapId) + '"]') : null,
      busyLabel: "還原中...",
      busyToast: "正在還原本機時光機，請稍候..."
    }, async function () {
    const list = await loadTimeMachineSnapshots();
    const snap = list.find(function (s) { return s.id === snapId; });
    if (!snap || !snap.indexData) {
      showToast("找不到該還原點資料");
      return false;
    }
    const dt = new Date(snap.createdAt);
    const timeStr = dt.getFullYear() + "/" + String(dt.getMonth() + 1).padStart(2, "0") + "/" + String(dt.getDate()).padStart(2, "0") + " " + String(dt.getHours()).padStart(2, "0") + ":" + String(dt.getMinutes()).padStart(2, "0");
    if (!confirm("確定要還原至 " + timeStr + " 的本機還原點（" + snap.bookCount + " 本教材、" + snap.quizCount + " 筆作答紀錄）嗎？")) {
      return false;
    }
    const idx = snap.indexData;
    if (Array.isArray(idx.folders)) state.folders = JSON.parse(JSON.stringify(idx.folders));
    if (Array.isArray(idx.books)) state.books = JSON.parse(JSON.stringify(idx.books));
    if (idx.quizResults) state.quizResults = JSON.parse(JSON.stringify(idx.quizResults));
    if (idx.chapterStats) state.chapterStats = JSON.parse(JSON.stringify(idx.chapterStats));
    if (idx.likes) state.likes = JSON.parse(JSON.stringify(idx.likes));
    if (idx.retweets) state.retweets = JSON.parse(JSON.stringify(idx.retweets));
    if (idx.bookmarks) state.bookmarks = JSON.parse(JSON.stringify(idx.bookmarks));
    if (idx.interactionTs && typeof idx.interactionTs === "object") {
      state.interactionTs = JSON.parse(JSON.stringify(idx.interactionTs));
    }
    if (idx.readingState) saveReadingState(idx.readingState);
    state.updatedAt = Date.now();
    await PersistentDB.setKV("profile_v3", buildSettingsIndex());
    await PersistentDB.setKV("books_v3", state.books);
    await PersistentDB.setKV("folders_v5", state.folders);
    renderLibraryView();
    renderChapterBar();
    renderFeed(true);
    updateHeader();
    showToast("已還原至指定還原點；確認無誤後可點「立即上載」同步至雲端");
    return true;
    });
  }

  async function renderTimeMachineUI() {
    const host = document.getElementById("time-machine-list");
    if (!host) return;
    const list = await loadTimeMachineSnapshots();
    if (!list.length) {
      host.innerHTML = '<div style="font-size:12px; color:var(--text-muted); padding:8px 10px; border:1px dashed var(--border); border-radius:8px; text-align:center;">尚無還原點（首次同步覆寫前會自動建立）</div>';
      return;
    }
    host.innerHTML = list.map(function (s) {
      const dt = new Date(s.createdAt);
      const tStr = dt.getFullYear() + "/" + String(dt.getMonth() + 1).padStart(2, "0") + "/" + String(dt.getDate()).padStart(2, "0") + " " + String(dt.getHours()).padStart(2, "0") + ":" + String(dt.getMinutes()).padStart(2, "0");
      return '<div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:8px 10px; border:1px solid var(--border); border-radius:10px; background:var(--bg);">' +
        '<div style="min-width:0;">' +
        '<div style="font-size:12.5px; font-weight:700;">' + escapeHtml(tStr) + ' · ' + escapeHtml(s.reason || "自動備份") + '</div>' +
        '<div style="font-size:12px; color:var(--text-muted);">' + (s.bookCount || 0) + ' 本教材 · ' + (s.folderCount || 0) + ' 個資料夾 · ' + (s.quizCount || 0) + ' 筆作答紀錄</div>' +
        '</div>' +
        '<button type="button" class="btn btn-ghost" style="padding:4px 10px; font-size:12px; color:var(--xblue); flex-shrink:0;" data-action="restore-tm-snapshot" data-snap-id="' + escapeHtml(s.id) + '">還原</button>' +
        '</div>';
    }).join("");
  }

})();
