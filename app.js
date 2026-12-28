(function () {
  "use strict";
  function stripTocLines(text) {
    return String(text || "")
      .split(/\r?\n/)
      .filter(function (line) {
        var s = line.trim();
        if (!s) return true;
        if (/[\.·…•\-_]{4,}\s*\d+\s*$/.test(s)) return false;
        if (
          /^[§\d\.\-\s]*目錄\s*$/i.test(s) ||
          /^table\s+of\s+contents$/i.test(s)
        )
          return false;
        return true;
      })
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  function isTocChapter(title, rawText, hasVisualOrScanned) {
    var t = String(title || "")
      .replace(/[\s§\d\.\-_:：]/g, "")
      .toLowerCase();
    if (
      t === "目錄" ||
      t === "目次" ||
      t === "contents" ||
      t === "tableofcontents"
    )
      return true;
    var lines = String(rawText || "")
      .replace(/^===\s*\[PAGE\s*\d+\]\s*===\s*$/gm, "")
      .split(/\r?\n/)
      .map(function (l) { return l.trim(); })
      .filter(Boolean);
    if (!lines.length) return false;
    var tocLike = lines.filter(function (l) {
      return (
        /[\.·…•\-_]{3,}\s*\d+\s*$/.test(l) ||
        (/^§[^\n]{1,42}\s+\d{1,3}\s*$/.test(l) && !/[。！？，；,]$/.test(l))
      );
    }).length;
    if (tocLike >= 2 && tocLike / lines.length >= 0.45) return true;
    var cleaned = stripTocLines(rawText)
      .replace(/^===\s*\[PAGE\s*\d+\]\s*===\s*$/gm, "")
      .trim();
    if (!hasVisualOrScanned && lines.length >= 3 && cleaned.length < 35) return true;
    return false;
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

  function handleGDriveUnauthorized() {
    gdriveAccessToken = "";
    gdriveTokenExpiresAt = 0;
    try {
      localStorage.removeItem("xstudy_gdrive_token");
    } catch (e) {}
    if (DriveSync.cfg) DriveSync.cfg.connected = false;
    DriveSync.setStatus("local");
    updateCloudSettingsUI();
    showToast("雲端登入已過期，點此一鍵續連 ", function () { handleDriveConnect(); });
  }

  async function fetchGDrive(url, options = {}) {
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
  const FALLBACK_EMOJIS = ["🎓", "🦷", "🧬", "🦊", "🦉", "⚡", "📘"];

  function sanitizeAvatar(raw, seed) {
    const s = String(raw || "").trim();
    if (
      !s ||
      /https?:\/\/|www\.|dicebear|\/svg|\.png|\.jpg|data:/i.test(s) ||
      Array.from(s).length > 2
    ) {
      let hash = 0;
      const src = String(seed || "x");
      for (let i = 0; i < src.length; i++)
        hash = (hash * 31 + src.charCodeAt(i)) | 0;
      return FALLBACK_EMOJIS[Math.abs(hash) % FALLBACK_EMOJIS.length];
    }
    return s;
  }

  function stablePostFallbackId(p, idx) {
    const seed = String(p.chapter || p.chapterLabel || "") + "::" + String(p.sourcePage || "") + "::" + String(p.text || p.content || "").slice(0, 80) + "::" + idx;
    let hash = 0;
    for (let i = 0; i < seed.length; i++) {
      hash = (hash * 31 + seed.charCodeAt(i)) | 0;
    }
    return "post_s_" + Math.abs(hash).toString(36) + "_" + idx;
  }

  function sanitizePosts(posts) {
    return (Array.isArray(posts) ? posts : []).map(function (p, idx) {
      const author = p.author || p.authorName || "推學助教";
      const text = p.text || p.content || "";
      const quoteRaw = p.quote || p.quoteReply || null;
      return Object.assign({}, p, {
        id: p.id || stablePostFallbackId(p, idx),
        author: author,
        text: text,
        avatar: sanitizeAvatar(p.avatar, author + idx),
        chapter: p.chapter || p.chapterLabel || "考點",
        sourcePage: (function () {
          var sp = p.sourcePage ? parseInt(p.sourcePage, 10) : null;
          if (!sp && Array.isArray(p.sourcePages) && p.sourcePages.length) {
            sp = parseInt(p.sourcePages[0], 10) || null;
          }
          return sp;
        })(),
        sourcePages: (function () {
          var arr = Array.isArray(p.sourcePages)
            ? p.sourcePages.map(function (n) { return parseInt(n, 10); }).filter(function (n, i, a) { return !isNaN(n) && n > 0 && a.indexOf(n) === i; }).slice(0, 4)
            : [];
          var sp = p.sourcePage ? parseInt(p.sourcePage, 10) : null;
          if (!arr.length && sp && !isNaN(sp) && sp > 0) arr = [sp];
          return arr;
        })(),
        needsImage: !!p.needsImage,
        imageCaption: p.imageCaption || "",
        quote: quoteRaw
          ? {
              avatar: sanitizeAvatar(
                quoteRaw.avatar,
                quoteRaw.author || quoteRaw.authorName || "q",
              ),
              author: quoteRaw.author || quoteRaw.authorName || "同學補充",
              handle: quoteRaw.handle || "@classmate",
              text: quoteRaw.text || quoteRaw.content || "",
            }
          : null,
        threads: Array.isArray(p.threads)
          ? p.threads.map(function (t, ti) {
              return Object.assign({}, t, {
                avatar: sanitizeAvatar(t.avatar, t.author || "t" + ti),
              });
            })
          : [],
        quizzes: (Array.isArray(p.quizzes) ? p.quizzes : []).map(function (q) {
          return {
            q: q.q || q.question || "",
            opts: Array.isArray(q.opts)
              ? q.opts
              : Array.isArray(q.options)
                ? q.options
                : [],
            ans:
              typeof q.ans === "number"
                ? q.ans
                : typeof q.correctIndex === "number"
                  ? q.correctIndex
                  : 0,
            exp: q.exp || q.explanation || "",
          };
        }),
      });
    });
  }

  function computeContentHash(text) {
    const norm = String(text || "")
      .replace(/\s+/g, " ")
      .trim();
    let h1 = 0x811c9dc5;
    let h2 = 0x1b873593;
    for (let i = 0; i < norm.length; i++) {
      const ch = norm.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= ch + i;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return (
      (h1 >>> 0).toString(16).padStart(8, "0") +
      (h2 >>> 0).toString(16).padStart(8, "0")
    );
  }

  function escapeHtml(str) {
    return String(str || "").replace(/[&<>"']/g, function (m) {
      return {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      }[m];
    });
  }

  function fixMathExpr(expr) {
    let e = String(expr || "").trim();
    const textStore = [];
    let textCounter = 0;
    e = e.replace(/\\(?:text|mathrm)\s*\{[^}]*\}/g, function(match) {
      const ph = "@@KTEXT_" + (textCounter++) + "@@";
      textStore.push(match);
      return ph;
    });

    e = e.replace(/\x0crac/g, () => "\\frac")
         .replace(/\\rac(?=\s*[\{\da-zA-Z])/g, () => "\\frac")
         .replace(/\x09(imes|heta|ext|au|o\b)/g, (_, w) => "\\t" + w)
         .replace(/\x08(eta|ar|egin|inom)/g, (_, w) => "\\b" + w)
         .replace(/\x0d(ight|ho)/g, (_, w) => "\\r" + w);
    e = e.replace(/(?<!\\)\bfrac(\d)(\d)/g, (_, d1, d2) => "\\frac{" + d1 + "}{" + d2 + "}");
    e = e.replace(/(?<!\\)\bfrac(?=[\s0123456789{])/g, () => "\\frac");
    e = e.replace(/(?<!\\)\bsqrt(?=\s*[\{\[\(0-9a-zA-Z])/g, () => "\\sqrt");
    e = e.replace(/(?<!\\)\b(lambda|mu|sigma|gamma|phi|psi|pi|tau|epsilon|nabla|partial|infty|pm|approx|neq|leq|geq|vec|hat|bar|omega|theta|alpha|beta|Delta|cdot|times)\b/g, (_, w) => "\\" + w);

    textStore.forEach(function (item, idx) {
      e = e.split("@@KTEXT_" + idx + "@@").join(item);
    });
    return e;
  }

  function renderHighlightText(text) {
    const raw0 = String(text || "");
    const fixedOtin = raw0.replace(
      /(?:\\n|\r?\n|<br\s*\/?>)+\s*(eq|otin|abla|u|eg|i|mid|parallel|sim|simeq|subset|subseteq|supset|supseteq|approx|cong|exists)\b/gi,
      (_, cmd) => " \\" + (cmd.toLowerCase() === "eq" ? "ne" + cmd : cmd)
    );
    const raw = fixedOtin
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/&lt;br\s*\/?&gt;/gi, "\n")
      .replace(/\\\\n/g, "\n")
      .replace(/\\n/g, "\n");
    const mathStore = [];
    let counter = 0;

    let processed = raw.replace(/\$\$([\s\S]+?)\$\$/g, function (match, expr) {
      const placeholder = "@@KMATH_" + (counter++) + "@@";
      mathStore.push({ expr: fixMathExpr(expr), displayMode: true });
      return placeholder;
    });

    processed = processed.replace(/\\\[([\s\S]+?)\\\]/g, function (match, expr) {
      const placeholder = "@@KMATH_" + (counter++) + "@@";
      mathStore.push({ expr: fixMathExpr(expr), displayMode: true });
      return placeholder;
    });

    processed = processed.replace(/\\\(([^\)\r\n]+?)\\\)/g, function (match, expr) {
      const placeholder = "@@KMATH_" + (counter++) + "@@";
      mathStore.push({ expr: fixMathExpr(expr), displayMode: false });
      return placeholder;
    });

    const inlineMathRegex = /(?<!\\)\$(?!\s|\$)([^\$\r\n]{0,179}[^\s\$\r\n])\$(?!\d)/g;
    processed = processed.replace(inlineMathRegex, function (match, expr) {
      const placeholder = "@@KMATH_" + (counter++) + "@@";
      mathStore.push({ expr: fixMathExpr(expr), displayMode: false });
      return placeholder;
    });

    processed = processed.replace(/(?<!\n)([：。！？])\s*([1-5]\.)/g, "$1\n$2");

    const escaped = escapeHtml(processed);
    let highlighted = escaped
      .replace(/&lt;strong&gt;/gi, '<strong>')
      .replace(/&lt;\/strong&gt;/gi, '</strong>')
      .replace(/&lt;em&gt;/gi, '<em>')
      .replace(/&lt;\/em&gt;/gi, '</em>')
      .replace(/&lt;i&gt;/gi, '<i>')
      .replace(/&lt;\/i&gt;/gi, '</i>')
      .replace(/&lt;sub&gt;/gi, '<sub>')
      .replace(/&lt;\/sub&gt;/gi, '</sub>')
      .replace(/&lt;sup&gt;/gi, '<sup>')
      .replace(/&lt;\/sup&gt;/gi, '</sup>')
      .replace(/\*\*([\s\S]+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(?<!\*)\*([^\s*][^*]*?[^\s*]|[^\s*])\*(?!\*)/g, '<em>$1</em>')
      .replace(/【([^】]+)】/g, '<strong>$1</strong>');

    highlighted = highlighted.replace(/(<[^>]+>)|(@@KMATH_\d+@@)|(\b([A-Za-zωαβθτμλΔ])_([A-Za-z0-9]{1,3})\b)/g, function(match, tag, kmath, subMatch, l, sub) {
      if (tag || kmath) return match;
      return l + "<sub>" + sub + "</sub>";
    });

    mathStore.forEach(function (item, idx) {
      const placeholder = "@@KMATH_" + idx + "@@";
      let rendered = "";
      if (typeof window.katex !== "undefined") {
        try {
          rendered = window.katex.renderToString(item.expr, {
            displayMode: item.displayMode,
            throwOnError: false,
            strict: false,
          });
        } catch (e) {
          rendered = escapeHtml((item.displayMode ? "$$" : "$") + item.expr + (item.displayMode ? "$$" : "$"));
        }
      } else {
        rendered = escapeHtml((item.displayMode ? "$$" : "$") + item.expr + (item.displayMode ? "$$" : "$"));
      }
      highlighted = highlighted.split(placeholder).join(rendered);
    });

    highlighted = highlighted.replace(/\r?\n/g, '<br>');

    return highlighted;
  }

  function splitImgGuide(text) {
    if (!text) return { body: "", guide: "" };
    const raw = String(text);
    const parts = raw.split(/\r?\n\s*\r?\n/);
    let bodyParts = [];
    let guideParts = [];
    let found = false;

    parts.forEach(function (p) {
      if (!found && p.trim().indexOf("🖼️") === 0) {
        found = true;
        guideParts.push(p);
      } else if (found) {
        guideParts.push(p);
      } else {
        bodyParts.push(p);
      }
    });

    if (found && guideParts.length > 0) {
      return {
        body: bodyParts.join("\n\n").trim(),
        guide: guideParts.join("\n\n").trim(),
      };
    }

    const idx = raw.indexOf("🖼️");
    if (idx !== -1) {
      return {
        body: raw.slice(0, idx).trim(),
        guide: raw.slice(idx).trim(),
      };
    }

    return { body: raw, guide: "" };
  }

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

  function showToast(msg, onClick) {
    const strMsg = String(msg || "");
    if (
      localStorage.getItem("xstudy_mute_toasts") !== "0" &&
      !/❌|失敗|錯誤|無法|異常|⚠️|過期|💡|✨|✅|限流|逾時|離線|無效|暫停|待續期|尚未生成|點此/.test(strMsg)
    )
      return;
    const wrap = document.getElementById("toast-wrap");
    if (!wrap) return;
    const el = document.createElement("div");
    let toastType = "";
    if (/❌|失敗|錯誤|無法|異常|⚠️|過期|限流|逾時|離線|無效/.test(strMsg)) {
      toastType = " toast-err";
    } else if (/✅|成功|完成|完畢|已複製|已更新|已套用|已同步|已刪除|已重新命名|已儲存|已切換|已停止/.test(strMsg)) {
      toastType = " toast-ok";
    }
    el.className = "toast-item" + toastType;
    let cleanMsg = strMsg;
    if (!/Emoji/i.test(strMsg)) {
      cleanMsg = strMsg.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").replace(/\s{2,}/g, " ").trim();
    }
    el.textContent = cleanMsg || strMsg;
    if (typeof onClick === "function") {
      el.style.cursor = "pointer";
      el.addEventListener("click", function () {
        onClick();
        el.remove();
      });
    }

    let startX = 0, startY = 0, currentX = 0, currentY = 0, isDragging = false;
    let autoDismissTimer = null;

    function scheduleDismiss(delay) {
      if (autoDismissTimer) clearTimeout(autoDismissTimer);
      autoDismissTimer = setTimeout(function () {
        if (el.parentNode) {
          el.style.opacity = "0";
          el.style.transform = "translateY(-12px)";
          setTimeout(function () { if (el.parentNode) el.remove(); }, 220);
        }
      }, delay);
    }

    const dismissDelay = toastType === " toast-err" ? 3600 : 2400;
    scheduleDismiss(dismissDelay);

    el.addEventListener("pointerdown", function (e) {
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      currentX = 0;
      currentY = 0;
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
      if (autoDismissTimer) {
        clearTimeout(autoDismissTimer);
        autoDismissTimer = null;
      }
    });

    el.addEventListener("pointermove", function (e) {
      if (!isDragging) return;
      currentX = e.clientX - startX;
      currentY = e.clientY - startY;
      el.style.transform = "translate(" + currentX + "px, " + currentY + "px)";
      el.style.opacity = String(Math.max(0.3, 1 - Math.abs(currentY) / 120));
    });

    function endDrag(e) {
      if (!isDragging) return;
      isDragging = false;
      try { el.releasePointerCapture(e.pointerId); } catch (err) {}
      if (currentY < -24 || Math.abs(currentX) > 55 || currentY > 40) {
        el.style.transition = "transform 0.2s ease, opacity 0.2s ease";
        el.style.transform = "translate(" + currentX + "px, " + (currentY < 0 ? -80 : 80) + "px)";
        el.style.opacity = "0";
        setTimeout(function () { if (el.parentNode) el.remove(); }, 200);
      } else {
        el.style.transition = "transform 0.2s ease, opacity 0.2s ease";
        el.style.transform = "translate(0, 0)";
        el.style.opacity = "0.95";
        setTimeout(function () {
          el.style.transition = "";
        }, 200);
        scheduleDismiss(2000);
      }
    }

    el.addEventListener("pointerup", endDrag);
    el.addEventListener("pointercancel", endDrag);

    wrap.innerHTML = "";
    wrap.appendChild(el);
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

  function buildGasFetchOptions(payload) {
    return {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      redirect: "follow",
      mode: "cors",
    };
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
              // 雲端已有較新修訂版：中止上傳並維持 inFlight 鎖住外部併發，結束後禁止 finally 遞迴重入
              conflictHandled = true;
              clearTimeout(this.debounceTimer);
              this.debounceTimer = null;
              await handleDrivePull({ silent: true, fromConflict: true, _allowDuringFlush: true });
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
                  await handleDrivePull({ silent: true, fromConflict: true, _allowDuringFlush: true });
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
          if (!hadError && !conflictHandled && !this.cloudVersionBlocked && this.hydrated && (this.dirtyIndex || Object.keys(this.dirtyBooks).length || Object.keys(this.deletedBooks).length)) {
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
            if (!needSync && remoteIdx.bookmarks) {
              const locBm = state.bookmarks || {};
              for (let pid in remoteIdx.bookmarks) {
                if (remoteIdx.bookmarks[pid] && !locBm[pid]) { needSync = true; break; }
              }
            }
            if (!needSync && remoteIdx.likes) {
              const locLk = state.likes || {};
              for (let pid in remoteIdx.likes) {
                if (remoteIdx.likes[pid] && !locLk[pid]) { needSync = true; break; }
              }
            }
            if (!needSync && remoteIdx.retweets) {
              const locRt = state.retweets || {};
              for (let pid in remoteIdx.retweets) {
                if (remoteIdx.retweets[pid] && !locRt[pid]) { needSync = true; break; }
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
                this.setStatus("synced");
                showToast("已從雲端同步最新進度");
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
    libFolderFilter: "all",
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
  let feedTailChapterIdx = 0;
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
    if (!str) return "";
    return String(str)
      .replace(/AIza[\w-]+/g, "***KEY***")
      .replace(/key=[^&\s"']+/gi, "key=***KEY***");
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

  function recordPostInteraction(pid) {
    if (!pid) return;
    const pSig = ensurePostSignal(pid);
    if (pSig) {
      pSig.interactCount = (pSig.interactCount || 0) + 1;
      markBehaviorSignalModified();
    }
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
    const msg = String((err && err.message) || err || "").toLowerCase();
    const name = err && err.name;
    const isAborted = name === "AbortError" || msg.includes("aborted") || genAbortRequested;
    if (isAborted) {
      return { code: "ABORTED", label: "已手動中止", nextStep: "任務已中止", retryable: false, pauseQueue: false };
    }
    const errCode = err && err.code;
    if (errCode === "SKIPPED") {
      return { code: "SKIPPED", label: "目錄或無需生成章節已略過", nextStep: "", retryable: false, pauseQueue: false, skipped: true };
    }
    if (errCode === "MISSING_CHAPTER_DATA") {
      return { code: "MISSING_CHAPTER_DATA", label: "本章原文尚未同步到本機", nextStep: "已暫停佇列以保護後續章節；請確認網路並完成雲端同步後再點繼續", retryable: false, pauseQueue: true };
    }
    if (errCode === "EMPTY_SOURCE") {
      return { code: "EMPTY_SOURCE", label: "本章無可讀取原文或生成為空", nextStep: "若為掃描圖檔教材，請確認已填入 Gemini API Key 後重試", retryable: false, pauseQueue: false };
    }
    if (httpStatus === 401 || httpStatus === 403 || msg.includes("api_key_invalid") || msg.includes("401") || msg.includes("403") || msg.includes("無效") || msg.includes("權限不足")) {
      return { code: "AUTH_ERROR", label: "API 金鑰無效或無權限", nextStep: "請至設定頁檢查或重新填入 Gemini API Key，完成後可一鍵續跑", retryable: false, pauseQueue: true };
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false || msg.includes("failed to fetch") || msg.includes("networkerror") || msg.includes("離線")) {
      return { code: "OFFLINE", label: "裝置已離線", nextStep: "佇列已保留，待恢復網路連線後點擊繼續即可", retryable: false, pauseQueue: true };
    }
    if (httpStatus === 429 || msg.includes("429") || msg.includes("resource_exhausted") || msg.includes("rate limit") || msg.includes("過於頻繁")) {
      return { code: "RATE_LIMIT", label: "觸發 API 頻率限制 (429)", nextStep: "已自動跳過本章並繼續後續章節；請稍候約 1 分鐘再重試失敗項", retryable: true, pauseQueue: false };
    }
    if (httpStatus === 500 || httpStatus === 502 || httpStatus === 503 || httpStatus === 504 || msg.includes("500") || msg.includes("502") || msg.includes("503") || msg.includes("504") || msg.includes("逾時") || msg.includes("timeout") || msg.includes("忙碌")) {
      return { code: "SERVER_OR_TIMEOUT", label: "模型伺服器忙碌或逾時", nextStep: "模型暫時忙碌或回應逾時，已保留其他排隊章節；可直接重試或複製診斷報告", retryable: true, pauseQueue: false };
    }
    if (msg.includes("json") || msg.includes("parse") || msg.includes("格式") || msg.includes("回應為空")) {
      return { code: "PARSE_ERR", label: "模型輸出格式異常", nextStep: "模型輸出格式異常，可直接點擊重試本章或複製診斷報告", retryable: true, pauseQueue: false };
    }
    return { code: "UNKNOWN", label: "生成發生異常", nextStep: "可點擊重試本章，或開啟診斷欄複製報告排查", retryable: false, pauseQueue: false };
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
  const queueSelectedKeys = new Set();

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

  function removeSelectedQueueItems() {
    if (queueSelectedKeys.size === 0) return;
    const prevLen = genQueue.length;
    genQueue = genQueue.filter(function (t) {
      const k = t.bookId + "__" + t.chapterIdx;
      return !queueSelectedKeys.has(k);
    });
    const removedCount = prevLen - genQueue.length;
    queueSelectedKeys.clear();
    saveGenQueueSnapshot();
    refreshGenerationUI();
    showToast(removedCount > 0 ? ("已移除所選 " + removedCount + " 項章節") : "所選章節已不在排隊清單中");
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
    const sec = Math.max(1, Math.ceil((Number(ms) || 0) / 1000));
    if (sec < 60) return "約 " + sec + " 秒";
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s > 0 ? ("約 " + m + " 分 " + s + " 秒") : ("約 " + m + " 分鐘");
  }

  function estimateWaitForTarget(bookId, chIdx) {
    const b = state.books.find(function (x) { return String(x.id) === String(bookId); });
    const targetEstMs = b ? estimateChapterMs(b, chIdx) : 18000;
    const modelId = getActiveModelId();
    const st = (function () {
      try {
        const m = JSON.parse(localStorage.getItem("xstudy_eta_stats_v1") || "{}");
        return m[modelId] || getModelDefaultStats(modelId);
      } catch (e) { return getModelDefaultStats(modelId); }
    })();
    const samples = st.samples || 0;
    const firstPostTargetMs = Math.ceil((st.firstPostMs || 6000) * 1.35);

    let remainingMs = 0;
    let fullRemainingMs = 0;
    let elapsedMs = 0;
    let isOverEstimate = false;
    let aheadCount = 0;
    let isGeneratingTarget = false;
    let isQueuedTarget = false;

    if (activeGenTask) {
      const activeBook = state.books.find(function (x) { return String(x.id) === String(activeGenTask.bookId); });
      const activeEst = activeBook ? estimateChapterMs(activeBook, activeGenTask.chapterIdx) : 18000;
      const elapsed = activeGenStartedAt > 0 ? Math.max(0, Date.now() - activeGenStartedAt) : 0;
      elapsedMs = elapsed;
      const activeRemRaw = activeEst - elapsed;
      const activeRem = Math.max(5000, activeRemRaw);

      const isTargetActive = String(activeGenTask.bookId) === String(bookId) && Number(activeGenTask.chapterIdx) === Number(chIdx);
      if (isTargetActive) {
        isGeneratingTarget = true;
        isOverEstimate = activeRemRaw <= 0;
        fullRemainingMs = Math.max(0, activeRemRaw);
        remainingMs = activeGenFirstPostEmitted ? Math.max(0, activeRemRaw) : Math.max(2000, firstPostTargetMs - elapsed);
        aheadCount = 0;
      } else {
        remainingMs += activeRem;
        fullRemainingMs += activeRem;
        const qIdx = genQueue.findIndex(function (item) { return String(item.bookId) === String(bookId) && Number(item.chapterIdx) === Number(chIdx); });
        if (qIdx >= 0) {
          isQueuedTarget = true;
          aheadCount = qIdx + 1;
          for (let i = 0; i < qIdx; i++) {
            const qb = state.books.find(function (x) { return String(x.id) === String(genQueue[i].bookId); });
            const qEst = qb ? estimateChapterMs(qb, genQueue[i].chapterIdx) : 18000;
            remainingMs += qEst;
            fullRemainingMs += qEst;
          }
          remainingMs += firstPostTargetMs;
          fullRemainingMs += targetEstMs;
        } else {
          for (let i = 0; i < genQueue.length; i++) {
            const qb = state.books.find(function (x) { return String(x.id) === String(genQueue[i].bookId); });
            const qEst = qb ? estimateChapterMs(qb, genQueue[i].chapterIdx) : 18000;
            remainingMs += qEst;
            fullRemainingMs += qEst;
          }
          aheadCount = genQueue.length + 1;
          remainingMs += firstPostTargetMs;
          fullRemainingMs += targetEstMs;
        }
      }
    } else {
      const qIdx = genQueue.findIndex(function (item) { return String(item.bookId) === String(bookId) && Number(item.chapterIdx) === Number(chIdx); });
      if (qIdx >= 0) {
        isQueuedTarget = true;
        aheadCount = qIdx;
        for (let i = 0; i < qIdx; i++) {
          const qb = state.books.find(function (x) { return String(x.id) === String(genQueue[i].bookId); });
          const qEst = qb ? estimateChapterMs(qb, genQueue[i].chapterIdx) : 18000;
          remainingMs += qEst;
          fullRemainingMs += qEst;
        }
        remainingMs += firstPostTargetMs;
        fullRemainingMs += targetEstMs;
      } else {
        aheadCount = genQueue.length;
        for (let i = 0; i < genQueue.length; i++) {
          const qb = state.books.find(function (x) { return String(x.id) === String(genQueue[i].bookId); });
          const qEst = qb ? estimateChapterMs(qb, genQueue[i].chapterIdx) : 18000;
          remainingMs += qEst;
          fullRemainingMs += qEst;
        }
        remainingMs += firstPostTargetMs;
        fullRemainingMs += targetEstMs;
      }
    }

    return {
      remainingMs: Math.max(0, remainingMs),
      fullRemainingMs: Math.max(0, fullRemainingMs),
      elapsedMs: elapsedMs,
      isOverEstimate: isOverEstimate,
      aheadCount: Math.max(0, aheadCount),
      samples: samples,
      isGeneratingTarget: isGeneratingTarget,
      isQueuedTarget: isQueuedTarget
    };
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
            showToast("已從雲端自動補回 " + recoveredCount + " 張教材圖表");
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

  async function ensureChapter(bookId, chIdx) {
    const k = chKey(bookId, chIdx);
    if (chapterCache[k]) {
      return chapterCache[k];
    }
    const local = await PersistentDB.getChapter(k);
    if (local) {
      local.posts = sanitizePosts(local.posts || []);
      local.pageImages = local.pageImages || {};
      chapterCache[k] = local;
      return local;
    }
    if (DriveSync.cfg.connected && isGDriveLoggedIn()) {
      try {
        const dr = await DriveSync.call("load_book", { bookId: bookId });
        if (dr.data && dr.data.chaptersData && dr.data.chaptersData[chIdx]) {
          const cData = dr.data.chaptersData[chIdx];
          cData.posts = sanitizePosts(cData.posts || []);
          cData.pageImages = cData.pageImages || {};
          chapterCache[k] = cData;
          await PersistentDB.setChapter(k, cData);
          if (Object.keys(cData.pageImages).length === 0) {
            await recoverBookImagesFromCloud(bookId, true);
          }
          return chapterCache[k];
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

  const GEN_DENSITY_PRESETS = {
    D1: {
      code: "D1",
      shortLabel: "D1 詳解",
      label: "D1 詳解拆細",
      desc: "充足白話鋪陳與生活類比，主動補齊前置背景；核心機制與步驟各自成篇，零遺漏。",
      maxScale: 1.2,
      countHint: "不硬湊下限；核心機制與關鍵步驟各自獨立成篇，僅收攏零碎小定義，本檔單章建議不超過 {MAX} 篇。",
      toneRule: "保留自然幽默與充足生活類比，主動補齊前置背景與因果過渡，將跳步原文展開成好懂白話；【原文零遺漏】與【爛教材主動補洞】全面落實，補充內容標註「（補充背景）」。",
      structureRule: "建議空行分三段（①大白話破題 → ②完整展開的因果邏輯與生活比喻 → ③附圖導讀）。",
      threadRule: "長推導、深度對照或額外背景優先放進 threads（0～2 則，每則約 100～200 字），嚴禁跨篇重複。",
      allowOmit: false
    },
    D2: {
      code: "D2",
      shortLabel: "D2 標準",
      label: "D2 流暢標準",
      desc: "自然流暢＋適量生活比喻（近舊版手感）；單一主題成篇，核心與重要範例全保留、零遺漏。",
      maxScale: 1.0,
      countHint: "不硬湊下限；單一核心主題成篇、僅合併過短單句，本檔單章建議不超過 {MAX} 篇。",
      toneRule: "保留自然流暢且帶適度幽默的精準生活類比，輕度去講義死板句型、保留重要範例；落實【原文零遺漏】與【爛教材主動補洞】，補充處標註「（補充背景）」。",
      structureRule: "建議空行分三段（①一句話大白話破題 → ②流暢好懂的因果邏輯與適度比喻 → ③附圖導讀）。",
      threadRule: "延伸補充、前置推導與易混淆對照放進 threads（0～2 則，每則約 100～180 字），嚴禁跨篇重複。",
      allowOmit: false
    },
    D3: {
      code: "D3",
      shortLabel: "D3 精煉",
      label: "D3 精煉高效",
      desc: "預設推薦｜保留俐落幽默、能合就合減少篇數；考點零遺漏，次要細節無損收進留言區。",
      maxScale: 0.8,
      countHint: "沒有最低篇數限制！能用 1 篇講清的同機制、連續步驟或同類對照務必合併成 1 篇，絕不為了湊篇數硬拆（本檔單章上限 {MAX} 篇）。",
      toneRule: "保留俐落機智口吻與點到為止的短比喻，砍掉冗長寒暄、鋪墊與重複敘事舉例，用緊湊因果／對照句換句話說濃縮原意（嚴禁模糊化精確數值、程度限定詞與因果方向）。核心考點【原文零遺漏】且【爛教材主動補洞】（標註「（補充背景）」）。",
      structureRule: "破題直入核心，主幹段可靈活採精簡對照句或短條列（不強制長散文），若有附圖仍單獨分段寫圖說。",
      threadRule: "採無損分層：決定考點成立的核心數值與致命例外留主文；次要配比、完整推導步驟與延伸對照請精簡條列收進該篇 threads（0～2 則，不硬卡死 180 字），嚴禁跨篇重複。",
      allowOmit: false
    },
    D4: {
      code: "D4",
      shortLabel: "D4 緊湊",
      label: "D4 緊湊考點",
      desc: "積極合併、大幅濃縮句型；專攻核心考點與關鍵例外，主動略過之次要項目將列進清單。",
      maxScale: 0.65,
      countHint: "按小節與大考點積極合併，顯著壓低總篇數（絕不硬湊篇數，本檔單章上限 {MAX} 篇）。",
      toneRule: "保留俐落白話語氣但省去生活故事與長類比（僅留助記短句），將整段敘事改寫成高密度「前提→機制→結果」（嚴禁改錯數值、限定詞與因果方向）；遇晦澀核心考點仍須【爛教材主動補洞】並標註「（補充背景）」。可主動捨棄次要舉例與非核心背景，並將實際捨棄的項目條列進根層 omittedNotes（若全數涵蓋無捨棄請回傳空陣列 []，嚴禁硬湊）。",
      structureRule: "精簡破題＋緊湊條列或對照主幹，若有附圖單獨分段寫圖說。",
      threadRule: "threads 僅保留關鍵例外條件與高頻易錯防雷（0～1 則），無必要就給空陣列 []。",
      allowOmit: true
    },
    D5: {
      code: "D5",
      shortLabel: "D5 極簡",
      label: "D5 考前極簡",
      desc: "最少篇數掃描骨架、公式與必背數據；略過推導與次要細節，並誠實列進略過清單。",
      maxScale: 0.5,
      countHint: "最大程度合併成最少篇數的考點骨架與總對照表（本檔單章上限 {MAX} 篇）。",
      toneRule: "純高效率考前口吻，零鋪陳零寒暄，只留核心結論、公式、判別條件與必背數據（嚴禁把精確數值或限定詞改糊）；quote 僅在有極短助記口訣時才填否則為 null。可捨棄推導過程與低頻細節，並將實際主動捨棄項目誠實列進根層 omittedNotes（沒捨棄就回傳 []，嚴禁硬湊）。",
      structureRule: "一句話結論＋高濃縮對照／條件條列，若有附圖單獨分段寫圖說。",
      threadRule: "僅在存在致命例外時附 1 則極短防雷 threads，否則給空陣列 []。",
      allowOmit: true
    }
  };

  function normalizeGenDensity(val) {
    var s = String(val || "").trim().toUpperCase();
    return GEN_DENSITY_PRESETS[s] ? s : "D3";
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
    const out = [];
    for (let i = 0; i < pages.length && out.length < 4; i++) {
      const pg = pages[i];
      const url = ch.pageImages[pg] || ch.pageImages[String(pg)] || null;
      if (url) out.push({ page: pg, url: url });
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
        const hit = ch.pageImages[pNum] || ch.pageImages[String(pNum)] || null;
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
      customApiKey: (
        state.customApiKey ||
        localStorage.getItem("xstudy_gemini_api_key") ||
        ""
      ).trim(),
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

  async function applyRestoredPayload(indexData, booksData, legacyChapters, opts) {
    if (!indexData && !booksData) return { ok: false };
    opts = opts || {};
    if (indexData && !opts.skipGuard) {
      const regReasons = detectSyncRegression(indexData);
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
      if (Array.isArray(indexData.folders)) state.folders = indexData.folders;
      if (Array.isArray(indexData.books)) {
        const remoteBookIds = {};
        indexData.books.forEach(function (b) { if (b && b.id !== undefined) remoteBookIds[String(b.id)] = true; });
        state.books = state.books.filter(function (b) { return remoteBookIds[String(b.id)]; });
        let _clearedDel = false;
        indexData.books.forEach(function (rB) {
          if (!rB || rB.id === undefined) return;
          const _rid = String(rB.id);
          if (DriveSync.deletedBooks && DriveSync.deletedBooks[_rid]) {
            delete DriveSync.deletedBooks[_rid];
            _clearedDel = true;
          }
          const existing = state.books.find(function (b) { return String(b.id) === _rid; });
          if (existing) {
            Object.assign(existing, rB);
          } else {
            state.books.push(rB);
          }
        });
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
      if (indexData.likes)
        state.likes = Object.assign(state.likes, indexData.likes);
      if (indexData.retweets)
        state.retweets = Object.assign(state.retweets, indexData.retweets);
      if (indexData.bookmarks)
        state.bookmarks = Object.assign(state.bookmarks, indexData.bookmarks);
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
            if (!cData.pageImages || Object.keys(cData.pageImages).length === 0) {
              const prevCh = chapterCache[k] || (await PersistentDB.getChapter(k));
              if (prevCh && prevCh.pageImages && Object.keys(prevCh.pageImages).length > 0) {
                cData.pageImages = prevCh.pageImages;
              } else {
                cData.pageImages = {};
              }
            }
            chapterCache[k] = cData;
            await PersistentDB.setChapter(k, cData);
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
          showToast("已同步至雲端最新閱讀位置");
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
    } catch (e) {}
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
    if (!Array.isArray(pages) || pages.length < 4) return pages;
    const total = pages.length;
    const normEdge = (x) => String(x || "").replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
    const isEdgeIdx = (i, len) => i === 0 || (i === 1 && len >= 5) || (len >= 4 && i >= len - Math.min(4, Math.floor(len / 2)));
    const hfCounts = {}, wmCounts = {}, pageEdgeSets = [];
    pages.forEach((pg) => {
      const ls = (pg.lines || String(pg.text || "").split(/\r?\n/)).map((l) => String(l || "").trim()).filter(Boolean);
      const seenHF = new Set(), seenEx = new Set();
      ls.forEach((l, i) => {
        if (isEdgeIdx(i, ls.length)) { const k = normEdge(l); if (k.length >= 3 && !seenHF.has(k)) { seenHF.add(k); hfCounts[k] = (hfCounts[k] || 0) + 1; } }
        if (l.length >= 4 && l.length <= 40 && !seenEx.has(l)) { seenEx.add(l); wmCounts[l] = (wmCounts[l] || 0) + 1; }
      });
      pageEdgeSets.push(seenHF);
    });
    const edgeThresh = Math.max(3, Math.ceil(total * 0.22)), wmThresh = Math.max(5, Math.ceil(total * 0.45));
    const safeKeep = /^(solution|example|strategy|problem|problems|exercises|key ideas?|learning objectives?|說明|證明|範例|例題|習題|問題|答案|註)$/i;
    const isNoiseBody = (raw) => /^copyright\s+\d{4}/i.test(raw) || /editorial review has deemed|all rights reserved\.\s*may not be copied/i.test(raw) || /\.indd\s+\d+/i.test(raw) || /^臺大出版中心$|^出版中心$/.test(raw) || (total >= 8 && raw.length <= 40 && wmCounts[raw] >= wmThresh && !safeKeep.test(raw));
    return pages.map((pg, pIdx) => {
      const ls = (pg.lines || String(pg.text || "").split(/\r?\n/)).map((l) => String(l || "").trim()).filter(Boolean);
      const filtered = ls.filter((l, i) => {
        if (!l || isNoiseBody(l)) return false;
        if (isEdgeIdx(i, ls.length) && l.length <= 120 && !safeKeep.test(l)) {
          const k = normEdge(l);
          if (total >= 6 && hfCounts[k] >= edgeThresh) return false;
          if (l.length >= 4) {
            let prev = 0, next = 0;
            for (let j = Math.max(0, pIdx - 4); j < pIdx; j++) if (pageEdgeSets[j].has(k)) prev++;
            for (let j = pIdx + 1; j <= Math.min(total - 1, pIdx + 4); j++) if (pageEdgeSets[j].has(k)) next++;
            if (prev >= 1 && prev + next >= 2) return false;
          }
        }
        return true;
      });
      const newText = filtered.join("\n").trim();
      const origC = String(pg.text || "").replace(/\s+/g, "").length, newC = newText.replace(/\s+/g, "").length;
      return Object.assign({}, pg, { lines: filtered, text: newText, isScanned: !!pg.isScanned || (newC < 25 && origC >= 60) });
    });
  }

  function detectAlternatingBilingualPages(pages) {
    if (!Array.isArray(pages) || pages.length < 6) {
      return { detected: false, keepOdd: true, keepCount: pages ? pages.length : 0 };
    }
    const classify = function (text) {
      const s = String(text || "");
      const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
      const latin = (s.match(/[A-Za-z]/g) || []).length;
      const weighted = cjk * 3 + latin;
      if (weighted < 40) return "unknown";
      const cjkRatio = (cjk * 3) / weighted;
      if (latin >= 40 && cjkRatio < 0.15) return "en";
      if (cjk >= 12 && cjkRatio >= 0.45) return "zh";
      return "mixed";
    };
    let validPairs = 0, enFirst = 0, zhFirst = 0;
    for (let i = 0; i + 1 < pages.length; i += 2) {
      const a = classify(pages[i].text);
      const b = classify(pages[i + 1].text);
      if (a === "unknown" || b === "unknown") continue;
      validPairs++;
      if (a === "en" && b === "zh") enFirst++;
      else if (a === "zh" && b === "en") zhFirst++;
    }
    if (validPairs >= 3 && enFirst / validPairs >= 0.65) {
      return { detected: true, keepOdd: true, keepCount: Math.ceil(pages.length / 2) };
    }
    if (validPairs >= 3 && zhFirst / validPairs >= 0.65) {
      return { detected: true, keepOdd: false, keepCount: Math.floor(pages.length / 2) };
    }
    return { detected: false, keepOdd: true, keepCount: pages.length };
  }

  function isLikelyMeasurementOrRefLine(line) {
    const s = String(line || "").trim();
    if (!s) return true;
    if (/^(?:(?:Figure|Fig\.?|Table|Equation|Eq\.?|Sample Problem|Interactive Example|Example|Problem|Checkpoint)\s+[0-9A-Za-z\.\-]*\d|(?:例|習題|性質|定義|定理)\s*[0-9])/i.test(s)) {
      return true;
    }
    if (/^[0-9]{1,2}\.0[0-9]\s+[A-Za-z]/.test(s)) return true;
    if (/^\d+(?:\.\d+)?\s*(?:mL|L|g|kg|mg|ug|µg|mol|mmol|M|mM|atm|torr|Pa|kPa|MPa|mmHg|mm\s*Hg|eV|keV|MeV|J|kJ|cal|kcal|N|kN|m|cm|mm|nm|pm|km|Å|s|ms|min|hr|h|K|°C|°F|V|mV|A|mA|Hz|kHz|MHz|W|kW|%|ppm|ppb|psi|bar|a[0-9₀]|D|C\s*m|g\/cm|kg\/m|m\/s|kJ\/mol|J\/mol|deg|rad)(?:\b|[\s\/\^\d\-]|$)/i.test(s)) {
      return true;
    }
    if (/^\d+(?:\.\d+)?\s*[=<>±×÷+\-]/i.test(s)) return true;
    return false;
  }

  const MAJOR_TIER1_PATTERNS = [
    /^第[一二三四五六七八九十百零壹貳參肆伍陸柒捌玖拾0-9]+[章節回講單元課篇部](?:[\s:：．.\-—]+.{0,60})?$/,
    /^(?:Chapter|Section|Lecture|Unit|Part|Topic|Module)\s*[0-9IVXivx]+(?:[\s:：.\-—]+.{0,70})?$/i,
    /^§\s*.{1,80}$/,
    /^[0-9]{1,2}\.[0-9]{1,2}(?:\.[0-9]{1,2})?\s+[^\d\s].{2,75}$/,
    /^[0-9]{1,2}-[0-9]{1,2}\s+[A-Z][A-Za-z0-9\s,'’\-:()]{2,75}$/,
    /^實驗\s*[一二三四五六七八九十0-9]+[\s:：．.\-—]*.{0,50}$/,
    /^(?:Problems|Exercises|Additional Exercises|ChemWork Problems|Challenge Problems|Discussion Questions|Review\s*&\s*Summary|Summary of Key Questions|Quick Quiz|Key Terms|本節習題|章末習題|綜合習題)\s*$/i,
    /^(目錄|Table of Contents|Contents)[\s:：．.\-—]*.{0,40}$/i,
  ];

  const MAJOR_TIER2_PATTERNS = [
    /^[壹貳參肆伍陸柒捌玖拾][、.．]\s*[^\d\s].{1,55}$/,
    /^[一二三四五六七八九十]+[、.．]\s*[^\d\s].{1,55}$/,
    /^【[^】]{2,40}】$/,
  ];

  const SUB_SECTION_PATTERNS = [
    /^(?:[（(][一二三四五六七八九十0-9]+[）)]|[A-F]\.)\s*[^\s].{1,36}$/,
    /^(?:[（(]?[一二三四五六七八九十0-9]+[）)]?[、.．\s]+)(實驗目的|實驗原理|原理|反應原理|儀器(?:與|及)?藥品|材料與方法|實驗步驟|操作步驟|步驟|結果與討論|結果與分析|問題與討論|注意事項|學習目標|重點整理|小結|總結)(?:[\s:：．.\-—]+.{0,20})?$/,
  ];

  function detectHeadingOnLines(lines) {
    if (!Array.isArray(lines)) return null;
    const cleaned = lines.map(function (l) {
      return String(l || "").replace(/\s+/g, " ").trim();
    });
    const isSubLine = function (line) {
      if (line.length < 2 || line.length > 44 || /[。！？，,；;]$/.test(line)) return false;
      return SUB_SECTION_PATTERNS.some(function (re) { return re.test(line); });
    };
    const mergedLines = cleaned.map(function (line, i) {
      if (/^[0-9]{1,2}\.[0-9]{1,2}(?:\.[0-9]{1,2})?$/.test(line) && i + 1 < cleaned.length) {
        const nextL = cleaned[i + 1];
        if (nextL && nextL.length >= 3 && nextL.length <= 72 && /^[A-Za-z\u4e00-\u9fff]/.test(nextL) && !/[。；;]$/.test(nextL)) {
          return line + " " + nextL;
        }
      }
      return line;
    });
    for (let i = 0; i < mergedLines.length; i++) {
      const line = mergedLines[i];
      if (!line || line.length < 2 || line.length > 88 || isLikelyMeasurementOrRefLine(line)) continue;
      for (let p = 0; p < MAJOR_TIER1_PATTERNS.length; p++) {
        if (MAJOR_TIER1_PATTERNS[p].test(line)) return { type: "major", title: line.slice(0, 64) };
      }
    }
    for (let i = 0; i < cleaned.length; i++) {
      const line = cleaned[i];
      if (!line || line.length < 2 || line.length > 64 || isLikelyMeasurementOrRefLine(line) || isSubLine(line)) continue;
      for (let p = 0; p < MAJOR_TIER2_PATTERNS.length; p++) {
        if (MAJOR_TIER2_PATTERNS[p].test(line)) return { type: "major", title: line.slice(0, 64) };
      }
    }
    for (let i = 0; i < cleaned.length; i++) {
      const line = cleaned[i];
      if (!line || isLikelyMeasurementOrRefLine(line)) continue;
      if (isSubLine(line)) return { type: "sub", title: line.slice(0, 44) };
    }
    return null;
  }

  function splitPageByEmptyLines(pg, targetChars, maxChars) {
    if (!pg || !pg.text || pg.text.length <= maxChars) return [pg];
    const lines = pg.lines || pg.text.split(/\r?\n/);
    const chunks = [];
    let curLines = [], curLen = 0;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      curLines.push(ln);
      curLen += ln.length + 1;
      const trimmed = ln.trim();
      const isEmpty = trimmed === "";
      const isSentenceEnd = /[。！？\.?!]$/.test(trimmed);
      if ((isEmpty || isSentenceEnd) && curLen >= targetChars) {
        chunks.push(curLines.join("\n").trim());
        curLines = [];
        curLen = 0;
      } else if (curLen >= maxChars && curLines.length > 1) {
        chunks.push(curLines.join("\n").trim());
        curLines = [];
        curLen = 0;
      }
    }
    if (curLines.length > 0) {
      const remaining = curLines.join("\n").trim();
      if (remaining) {
        if (chunks.length > 0 && remaining.length < 280 && chunks[chunks.length - 1].length + remaining.length <= maxChars * 1.25) {
          chunks[chunks.length - 1] += "\n\n" + remaining;
        } else {
          chunks.push(remaining);
        }
      }
    }
    if (chunks.length <= 1) return [pg];
    return chunks.map(function (cText) {
      return {
        pageNum: pg.pageNum,
        text: cText,
        lines: cText.split(/\r?\n/),
        hasVisual: !!pg.hasVisual,
        isScanned: !!pg.isScanned,
      };
    });
  }

  function detectChaptersFromPages(pages, outlineItems, granularity = 2) {
    if (!Array.isArray(pages) || !pages.length) return [];
    const cleanedPages = cleanRepeatedPageArtifacts(pages);
    const gran = parseInt(granularity || 2, 10);
    const targetMap = { 1: 600, 2: 1400, 3: 2400, 4: 3800, 5: Infinity };
    const minSubMap = { 1: 0, 2: 450, 3: 900, 4: 1600, 5: Infinity };
    const targetChars = targetMap[gran] !== undefined ? targetMap[gran] : 1400;
    const minSubChars = minSubMap[gran] !== undefined ? minSubMap[gran] : 450;
    const maxChars = gran < 5 ? Math.round(targetChars * 1.45) : Infinity;

    const pageNumToIdx = {};
    cleanedPages.forEach(function (pg, idx) {
      if (pageNumToIdx[pg.pageNum] === undefined) pageNumToIdx[pg.pageNum] = idx;
    });

    const rawMajorStarts = {};
    if (Array.isArray(outlineItems) && outlineItems.length > 0) {
      outlineItems.forEach(function (item) {
        const pn = parseInt(item.pageNum, 10);
        let mappedIdx = pageNumToIdx[pn];
        if (mappedIdx === undefined && !isNaN(pn)) {
          mappedIdx = cleanedPages.findIndex(function (pg) { return pg.pageNum >= pn; });
        }
        if (mappedIdx !== undefined && mappedIdx >= 0 && mappedIdx < cleanedPages.length && !rawMajorStarts[mappedIdx]) {
          rawMajorStarts[mappedIdx] = { title: String(item.title || "").trim().slice(0, 60), type: "major" };
        }
      });
    }

    let _lastMajorNorm = "";
    cleanedPages.forEach(function (pg, idx) {
      const lines = pg.lines || pg.text.split(/\r?\n/);
      const heading = detectHeadingOnLines(lines);
      if (heading && heading.type === "major" && !rawMajorStarts[idx]) {
        const hNorm = String(heading.title || "").replace(/[\s\.．:：\-—]/g, "").toLowerCase();
        if (hNorm && hNorm === _lastMajorNorm) return;
        _lastMajorNorm = hNorm;
        rawMajorStarts[idx] = { title: heading.title, type: "major" };
      }
    });

    if (!rawMajorStarts[0]) {
      const firstLine = ((cleanedPages[0] && cleanedPages[0].lines && cleanedPages[0].lines[0]) || "").trim().slice(0, 32);
      rawMajorStarts[0] = { title: firstLine ? "Ch.1 " + firstLine : "Ch.1 導論與核心概念", type: "major" };
    }

    const sortedIdxs = Object.keys(rawMajorStarts).map(Number).sort(function (a, b) { return a - b; });
    let majorSegments = [];
    for (let i = 0; i < sortedIdxs.length; i++) {
      const startI = sortedIdxs[i];
      const endI = i + 1 < sortedIdxs.length ? sortedIdxs[i + 1] - 1 : cleanedPages.length - 1;
      if (startI <= endI) {
        majorSegments.push({ title: rawMajorStarts[startI].title, startIdx: startI, endIdx: endI, type: rawMajorStarts[startI].type });
      }
    }
    if (!majorSegments.length) {
      majorSegments.push({ title: "導論與教材內容", startIdx: 0, endIdx: cleanedPages.length - 1, type: "major" });
    }

    const refinedChapters = [];
    majorSegments.forEach(function (seg) {
      const slice = cleanedPages.slice(seg.startIdx, seg.endIdx + 1);
      if (!slice.length) return;
      let expandedPages = [];
      slice.forEach(function (pg) {
        if (gran < 5 && pg.text.length > maxChars) {
          expandedPages = expandedPages.concat(splitPageByEmptyLines(pg, targetChars, maxChars));
        } else {
          expandedPages.push(pg);
        }
      });

      const subSlices = [];
      let curPages = [], curChars = 0, curTitle = seg.title;
      expandedPages.forEach(function (pg) {
        const lines = pg.lines || pg.text.split(/\r?\n/);
        const heading = gran < 5 ? detectHeadingOnLines(lines) : null;
        const isSub = heading !== null && heading.type === "sub";
        const effLen = pg.isScanned ? Math.max(pg.text.length, 450) : pg.text.length;
        const shouldSplitBySub = isSub && curChars >= minSubChars && curPages.length > 0;
        const shouldSplitBySizeBefore = gran < 5 && curPages.length > 0 && curChars >= minSubChars && curChars + effLen > maxChars;

        if (shouldSplitBySub) {
          subSlices.push({ title: curTitle, pages: curPages });
          curPages = []; curChars = 0;
          curTitle = seg.title + " - " + heading.title;
        } else if (shouldSplitBySizeBefore) {
          subSlices.push({ title: curTitle, pages: curPages });
          curPages = []; curChars = 0;
        } else if (isSub && curPages.length === 0) {
          curTitle = seg.title + " - " + heading.title;
        }
        curPages.push(pg);
        curChars += effLen;
        if (gran < 5 && curChars >= maxChars) {
          subSlices.push({ title: curTitle, pages: curPages });
          curPages = []; curChars = 0;
        }
      });
      if (curPages.length > 0) subSlices.push({ title: curTitle, pages: curPages });

      const titleCounts = {};
      subSlices.forEach(function (sub) { titleCounts[sub.title] = (titleCounts[sub.title] || 0) + 1; });
      const titleOccur = {};
      subSlices.forEach(function (sub) {
        let title = sub.title;
        if (titleCounts[sub.title] > 1) {
          const idx = (titleOccur[sub.title] || 0) + 1;
          titleOccur[sub.title] = idx;
          title = sub.title + " (" + idx + ")";
        }
        const startP = sub.pages[0].pageNum;
        const endP = sub.pages[sub.pages.length - 1].pageNum;
        const sliceText = sub.pages.map(function (p) { return "=== [PAGE " + p.pageNum + "] ===\n" + p.text; }).join("\n\n").trim();
        const visualPages = sub.pages.filter(function (pg) { return pg.hasVisual && !pg.isScanned; }).map(function (pg) { return pg.pageNum; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
        const scannedPages = sub.pages.filter(function (pg) { return pg.isScanned; }).map(function (pg) { return pg.pageNum; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
        const hasVisualOrScanned = visualPages.length > 0 || scannedPages.length > 0;
        if (!isTocChapter(title, sliceText, hasVisualOrScanned)) {
          refinedChapters.push({ title: title, startPage: startP, endPage: endP, rawText: sliceText, charCount: sliceText.length, visualPages: visualPages, scannedPages: scannedPages });
        }
      });
    });
    return refinedChapters;
  }

  function splitPagesIntoExactChapters(pages, targetCount) {
    if (!Array.isArray(pages) || !pages.length) return [];
    const cleaned =
      typeof cleanRepeatedPageArtifacts === "function"
        ? cleanRepeatedPageArtifacts(pages)
        : pages.slice();
    const totalPages = cleaned.length;
    const count = Math.max(1, Math.min(totalPages, parseInt(targetCount, 10) || 1));
    const totalChars = cleaned.reduce(function (acc, pg) {
      return acc + Math.max(1, (pg && pg.text ? pg.text.length : 0));
    }, 0);
    const targetPerCh = totalChars / count;
    const result = [];
    let cursor = 0;
    for (let c = 0; c < count; c++) {
      let endIdx = cursor;
      const maxEnd = totalPages - (count - c);
      if (c === count - 1) {
        endIdx = totalPages - 1;
      } else {
        let accChars = Math.max(1, (cleaned[cursor] && cleaned[cursor].text ? cleaned[cursor].text.length : 0));
        while (endIdx < maxEnd && accChars < targetPerCh) {
          const nextChars = Math.max(1, (cleaned[endIdx + 1] && cleaned[endIdx + 1].text ? cleaned[endIdx + 1].text.length : 0));
          if (Math.abs(accChars + nextChars - targetPerCh) <= Math.abs(accChars - targetPerCh)) {
            endIdx++;
            accChars += nextChars;
          } else {
            break;
          }
        }
      }
      const slice = cleaned.slice(cursor, endIdx + 1);
      const startP = slice[0].pageNum || cursor + 1;
      const endP = slice[slice.length - 1].pageNum || endIdx + 1;
      const sliceText = slice
        .map(function (p) {
          return "=== [PAGE " + (p.pageNum || 1) + "] ===\n" + (p.text || "");
        })
        .join("\n\n")
        .trim();
      const visualPages = slice
        .filter(function (pg) { return pg.hasVisual && !pg.isScanned; })
        .map(function (pg) { return pg.pageNum; })
        .filter(function (v, i, a) { return a.indexOf(v) === i; });
      const scannedPages = slice
        .filter(function (pg) { return pg.isScanned; })
        .map(function (pg) { return pg.pageNum; })
        .filter(function (v, i, a) { return a.indexOf(v) === i; });
      let title = "第 " + (c + 1) + " 章（P." + startP + (endP > startP ? "-" + endP : "") + "）";
      if (slice[0] && Array.isArray(slice[0].lines)) {
        const firstLine = slice[0].lines.find(function (ln) {
          const s = ln ? String(ln).trim() : "";
          return s.length >= 2 && s.length <= 42 && !/^\d+$/.test(s);
        });
        if (firstLine) title = String(firstLine).trim().replace(/^#+\s*/, "");
      }
      result.push({
        title: title,
        startPage: startP,
        endPage: endP,
        rawText: sliceText,
        charCount: sliceText.length,
        visualPages: visualPages,
        scannedPages: scannedPages,
      });
      cursor = endIdx + 1;
    }
    return result;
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
  // 8. Gemini API 呼叫（含指數退避重試）
  // =========================================================================
  async function callGeminiJSON(parts, schema, imageParts, opts) {
    opts = opts || {};
    const apiKey = (
      state.customApiKey ||
      localStorage.getItem("xstudy_gemini_api_key") ||
      ""
    ).trim();
    if (!apiKey) {
      var noKeyErr = new Error("尚未設定 Gemini API Key，請先至設定填入");
      noKeyErr.noRetry = true;
      throw noKeyErr;
    }
    const url =
      "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(
        (
          state.customModel ||
          localStorage.getItem("xstudy_gemini_model") ||
          "gemini-3.8-flash"
        ).trim() || "gemini-3.8-flash",
      ) +
      ":generateContent?key=" +
      apiKey;
    const contentParts = Array.isArray(parts)
      ? parts.slice()
      : [{ text: String(parts) }];

    if (Array.isArray(imageParts)) {
      imageParts.forEach(function (img) {
        if (!img || !img.dataUrl) return;
        var partsArr = String(img.dataUrl).match(/^data:(image\/[a-zA-Z0-9\+\.-]+);base64,(.+)$/);
        if (partsArr && partsArr.length === 3) {
          var mimeType = partsArr[1];
          var data = partsArr[2];
          if (img.label) {
            contentParts.push({ text: String(img.label) });
          }
          contentParts.push({
            inlineData: {
              mimeType: mimeType,
              data: data
            }
          });
        }
      });
    }

    const payload = {
      contents: [{ role: "user", parts: contentParts }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: schema,
        maxOutputTokens: 16384,
      },
    };
    let delay = 1000;
    const maxAttempts = opts.noInternalRetry ? 1 : 4;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      if (opts.signal) {
        if (opts.signal.aborted) controller.abort();
        else opts.signal.addEventListener("abort", function () {
          controller.abort();
        }, { once: true });
      }
      let timedOut = false;
      const timeoutId = setTimeout(function () {
        timedOut = true;
        controller.abort();
      }, 120000);
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        if (!res.ok) {
          var errMsg = "HTTP " + res.status;
          try {
            var errBody = await res.json();
            if (errBody && errBody.error && errBody.error.message)
              errMsg += ": " + errBody.error.message;
          } catch (e) {}
          var httpErr = new Error(errMsg);
          httpErr.status = res.status;
          httpErr.rawMessage = errMsg;
          if (res.status === 429) {
            httpErr.isRateLimit = true;
            httpErr.message = "API 請求過於頻繁（429 限流），請稍候幾秒後再試";
          } else if (res.status === 401 || res.status === 403) {
            httpErr.noRetry = true;
            httpErr.message = "API Key 無效或權限不足（HTTP " + res.status + "），請至設定檢查";
          } else {
            httpErr.noRetry =
              res.status === 400 || res.status === 401 || res.status === 403;
          }
          throw httpErr;
        }
        const data = await res.json();
        const txt =
          data &&
          data.candidates &&
          data.candidates[0] &&
          data.candidates[0].content &&
          data.candidates[0].content.parts &&
          data.candidates[0].content.parts[0] &&
          data.candidates[0].content.parts[0].text;
        if (!txt) throw new Error("AI 回應為空");
        return JSON.parse(txt);
      } catch (err) {
        clearTimeout(timeoutId);
        if (opts.signal && opts.signal.aborted) {
          throw err;
        }
        if (timedOut) {
          err = new Error("AI 回應逾時（超過 120 秒），模型處理較慢可重試");
          err.status = 504;
          err.rawMessage = err.message;
        } else if (err && err.name === "AbortError") {
          err = new Error("AI 回應逾時，請檢查網路後重試");
          err.status = 504;
        }
        if (/Failed to fetch|NetworkError/i.test(String(err && err.message)) && !timedOut) {
          err = new Error("網路連線異常，無法連上 Gemini API，請檢查網路狀態");
          err.status = 503;
        }
        if (opts.noInternalRetry || attempt === maxAttempts - 1 || err.noRetry) throw err;
        let waitTime = delay;
        if (err.isRateLimit) {
          waitTime = 3000 * Math.pow(2, attempt);
        }
        await new Promise(function (r) {
          setTimeout(r, waitTime);
        });
        if (!err.isRateLimit) {
          delay *= 2;
        }
      } finally {
        clearTimeout(timeoutId);
      }
    }
  }

  function extractCompletedArrayObjects(rawJson, arrayKey, startIndex) {
    const results = [];
    if (!rawJson) return results;
    const keyPattern = '"' + (arrayKey || "posts") + '"';
    const keyIdx = rawJson.indexOf(keyPattern);
    if (keyIdx === -1) return results;
    const bracketIdx = rawJson.indexOf('[', keyIdx);
    if (bracketIdx === -1) return results;

    let depth = 0;
    let inString = false;
    let escaped = false;
    let objStart = -1;
    let itemIndex = 0;

    for (let i = bracketIdx + 1; i < rawJson.length; i++) {
      const char = rawJson[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === '\\' && inString) {
        escaped = true;
        continue;
      }
      if (char === '"') {
        inString = !inString;
        continue;
      }
      if (!inString) {
        if (char === '{') {
          if (depth === 0) {
            objStart = i;
          }
          depth++;
        } else if (char === '}') {
          depth--;
          if (depth === 0 && objStart !== -1) {
            const subStr = rawJson.substring(objStart, i + 1);
            if (itemIndex >= startIndex) {
              try {
                const parsed = JSON.parse(subStr);
                results.push(parsed);
              } catch (e) {}
            }
            itemIndex++;
            objStart = -1;
          }
        } else if (char === ']') {
          if (depth === 0) {
            break;
          }
        }
      }
    }
    return results;
  }

  async function callGeminiPostsStream(parts, schema, imageParts, opts) {
    opts = opts || {};
    const apiKey = (
      state.customApiKey ||
      localStorage.getItem("xstudy_gemini_api_key") ||
      ""
    ).trim();
    if (!apiKey) {
      var noKeyErr = new Error("尚未設定 Gemini API Key，請先至設定填入");
      noKeyErr.noRetry = true;
      throw noKeyErr;
    }
    const model = (
      state.customModel ||
      localStorage.getItem("xstudy_gemini_model") ||
      "gemini-3.8-flash"
    ).trim() || "gemini-3.8-flash";
    const url =
      "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(model) +
      ":streamGenerateContent?alt=sse&key=" +
      apiKey;

    const contentParts = Array.isArray(parts)
      ? parts.slice()
      : [{ text: String(parts) }];

    if (Array.isArray(imageParts)) {
      imageParts.forEach(function (img) {
        if (!img || !img.dataUrl) return;
        var partsArr = String(img.dataUrl).match(/^data:(image\/[a-zA-Z0-9\+\.-]+);base64,(.+)$/);
        if (partsArr && partsArr.length === 3) {
          var mimeType = partsArr[1];
          var data = partsArr[2];
          if (img.label) {
            contentParts.push({ text: String(img.label) });
          }
          contentParts.push({
            inlineData: {
              mimeType: mimeType,
              data: data
            }
          });
        }
      });
    }

    const payload = {
      contents: [{ role: "user", parts: contentParts }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: schema,
        maxOutputTokens: 16384,
      },
    };

    let delay = 1000;
    const maxAttempts = opts.noInternalRetry ? 1 : 4;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      if (opts.signal) {
        if (opts.signal.aborted) controller.abort();
        else opts.signal.addEventListener("abort", function () {
          controller.abort();
        }, { once: true });
      }
      let timedOut = false;
      const timeoutId = setTimeout(function () {
        timedOut = true;
        controller.abort();
      }, 120000);

      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        if (!res.ok) {
          var errMsg = "HTTP " + res.status;
          try {
            var errBody = await res.json();
            if (errBody && errBody.error && errBody.error.message)
              errMsg += ": " + errBody.error.message;
          } catch (e) {}
          var httpErr = new Error(errMsg);
          httpErr.status = res.status;
          httpErr.rawMessage = errMsg;
          if (res.status === 429) {
            httpErr.isRateLimit = true;
            httpErr.message = "API 請求過於頻繁（429 限流），請稍候幾秒後再試";
          } else if (res.status === 401 || res.status === 403) {
            httpErr.noRetry = true;
            httpErr.message = "API Key 無效或權限不足（HTTP " + res.status + "），請至設定檢查";
          } else {
            httpErr.noRetry =
              res.status === 400 || res.status === 401 || res.status === 403;
          }
          throw httpErr;
        }

        if (!res.body || typeof res.body.getReader !== "function") {
          return callGeminiJSON(parts, schema, imageParts, opts);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8", { stream: true });
        let accText = "";
        let emittedCount = 0;
        let buffer = "";
        const collectedPosts = [];

        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop();
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i].trim();
              if (line.startsWith("data:")) {
                const dataStr = line.substring(5).trim();
                if (dataStr === "[DONE]") continue;
                try {
                  const chunkObj = JSON.parse(dataStr);
                  const textPart = chunkObj && chunkObj.candidates && chunkObj.candidates[0] &&
                    chunkObj.candidates[0].content && chunkObj.candidates[0].content.parts &&
                    chunkObj.candidates[0].content.parts[0] && chunkObj.candidates[0].content.parts[0].text;
                  if (textPart) {
                    accText += textPart;
                    const extracted = extractCompletedArrayObjects(accText, "posts", emittedCount);
                    for (let j = 0; j < extracted.length; j++) {
                      const postObj = extracted[j];
                      collectedPosts.push(postObj);
                      emittedCount++;
                      if (typeof opts.onPost === "function") {
                        opts.onPost(postObj, emittedCount - 1);
                      }
                    }
                  }
                } catch (e) {}
              }
            }
          }
        } finally {
          clearTimeout(timeoutId);
        }

        try {
          return JSON.parse(accText);
        } catch (e) {
          if (collectedPosts.length > 0) {
            return { posts: collectedPosts };
          }
          throw e;
        }
      } catch (err) {
        clearTimeout(timeoutId);
        if (opts.signal && opts.signal.aborted) {
          throw err;
        }
        if (timedOut) {
          err = new Error("AI 回應逾時（超過 120 秒），模型處理較慢可重試");
          err.status = 504;
          err.rawMessage = err.message;
        } else if (err && err.name === "AbortError") {
          err = new Error("AI 回應逾時，請檢查網路後重試");
          err.status = 504;
        }
        if (/Failed to fetch|NetworkError/i.test(String(err && err.message)) && !timedOut) {
          err = new Error("網路連線異常，無法連上 Gemini API，請檢查網路狀態");
          err.status = 503;
        }
        if (opts.noInternalRetry || attempt === maxAttempts - 1 || err.noRetry) throw err;
        let waitTime = delay;
        if (err.isRateLimit) {
          waitTime = 3000 * Math.pow(2, attempt);
        }
        await new Promise(function (r) {
          setTimeout(r, waitTime);
        });
        if (!err.isRateLimit) {
          delay *= 2;
        }
      } finally {
        clearTimeout(timeoutId);
      }
    }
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
  }
  function closeAllModals() {
    document
      .querySelectorAll(".modal-backdrop, .lightbox-backdrop, .dialog-backdrop")
      .forEach(function (m) {
        m.classList.add("hidden");
      });
    syncBodyScrollLock();
    if (typeof syncSettingsQueueTicker === "function") syncSettingsQueueTicker();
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

  function openCustomDialog(innerHtml) {
    const dlg = document.getElementById("custom-dialog");
    const box = document.getElementById("custom-dialog-box");
    if (!dlg || !box) return;
    box.innerHTML = innerHtml;
    dlg.classList.remove("hidden");
    syncBodyScrollLock();
  }
  function closeCustomDialog() {
    const dlg = document.getElementById("custom-dialog");
    if (dlg) dlg.classList.add("hidden");
    syncBodyScrollLock();
  }
  function closeChPopover() {
    const p = document.getElementById("ch-popover-menu");
    if (p) p.remove();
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
    const liked = !!state.likes[post.id];
    const rted = !!state.retweets[post.id];
    const bmed = !!state.bookmarks[post.id];
    const qRes = state.quizResults[post.id];
    const passed = qRes && qRes.passed;
    const qCount = (post.quizzes || []).length;
    const fbList = getPostFeedbacks();
    const existingFb = fbList.find(function (f) {
      return f && f.postId === post.id;
    });
    const hasFb =
      !!existingFb &&
      ((existingFb.tags && existingFb.tags.length > 0) ||
        (existingFb.note && existingFb.note.trim().length > 0));
    const threads = getPostDeepItems(post);
    if (post.threads && Array.isArray(post.threads)) {
      post.threads = threads;
    }
    const postImgs = getPostImages(post);
    const imgUrl = postImgs.length ? postImgs[0].url : null;
    const { body, guide } = splitImgGuide(post.text);
    const hasValidImage = postImgs.length > 0;

    return [
      '<article class="tweet-card ' +
        (isPinned ? "pinned-gold" : "") +
        '" data-post-id="' +
        escapeHtml(post.id) +
        '">',
      '  <div class="avatar-col">',
      '    <div class="avatar">' +
        escapeHtml(sanitizeAvatar(post.avatar, post.author)) +
        "</div>",
      threads.length ? '    <div class="thread-line"></div>' : "",
      "  </div>",
      '  <div class="tweet-body">',
      isPinned
        ? '    <div style="font-size:11px; font-weight:800; color:#d97706; margin-bottom:4px;">拉霸必考置頂突擊</div>'
        : "",
      '    <div class="tweet-meta">',
      '      <span class="author-name">' + escapeHtml(post.author) + "</span>",
      '      <span class="verified-badge">✔</span>',
      '      <span class="author-handle">' +
        escapeHtml(post.handle || "@study") +
        "</span>",
      '      <span class="chapter-tag" data-action="open-progress-modal" title="點擊開啟閱讀進度表">§ ' +
        escapeHtml(post.chapter || "考點") +
        "</span>",
      !hasValidImage && post.sourcePage
        ? '      <span class="page-tag">P.' +
          escapeHtml(Array.isArray(post.sourcePages) && post.sourcePages.length > 1 ? post.sourcePages.join(", ") : String(post.sourcePage)) +
          "</span>"
        : "",
      "    </div>",
      '    <div class="tweet-text">' +
        renderHighlightText(body) +
        "</div>",
      hasValidImage
        ? [
            '    <div class="media-card">',
            postImgs.length === 1
              ? (
                  '      <button class="media-img-wrap" data-action="open-lightbox" data-id="' +
                  escapeHtml(post.id) +
                  '" data-page="' + postImgs[0].page +
                  '" data-img-guide="' + escapeHtml(guide) +
                  '" type="button">' +
                  '<img class="media-img" src="' + postImgs[0].url + '" alt="原文圖表 P.' + postImgs[0].page + '" loading="eager" decoding="sync" />' +
                  "</button>"
                )
              : (
                  '      <div class="media-grid media-grid-' + Math.min(4, postImgs.length) + '">' +
                  postImgs.map(function (im) {
                    return (
                      '<button class="media-img-wrap media-grid-item" data-action="open-lightbox" data-id="' +
                      escapeHtml(post.id) +
                      '" data-page="' + im.page +
                      '" data-img-guide="' + escapeHtml(guide) +
                      '" type="button">' +
                      '<img class="media-img" src="' + im.url + '" alt="原文圖表 P.' + im.page + '" loading="eager" decoding="sync" />' +
                      '<span class="media-page-badge">P.' + im.page + '</span>' +
                      '</button>'
                    );
                  }).join("") +
                  "</div>"
                ),
            post.imageCaption
              ? [
                  '      <div class="media-footer">',
                  '        <span class="media-caption">' +
                    escapeHtml(post.imageCaption) +
                    "</span>",
                  "      </div>",
                ].join("")
              : "",
            "    </div>",
          ].join("")
        : "",
      post.quote
        ? [
            '    <div class="quote-card">',
            '      <div class="quote-header">',
            '        <div class="avatar avatar-sm">' +
              escapeHtml(sanitizeAvatar(post.quote.avatar, post.quote.author)) +
              "</div>",
            '        <span style="font-weight:800;">' +
              escapeHtml(post.quote.author) +
              "</span>",
            '        <span style="color:var(--text-muted);">' +
              escapeHtml(post.quote.handle || "") +
              "</span>",
            "      </div>",
            '      <div class="quote-text">' +
              renderHighlightText(post.quote.text) +
              "</div>",
            "    </div>",
          ].join("")
        : "",
      '    <div class="action-bar">',
      '      <button class="act-btn ' +
        (passed ? "passed" : "") +
        '" data-action="quiz" data-id="' +
        escapeHtml(post.id) +
        '" type="button">' +
        (passed ? "<svg class=\"x-ico\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M22 11.08V12a10 10 0 1 1-5.93-9.14\"/><polyline points=\"22 4 12 14.01 9 11.01\"/></svg>" : "<svg class=\"x-ico\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z\"/></svg><span>" + qCount) +
        "</button>",
      '      <button class="act-btn ' +
        (bmed ? "bookmarked" : "") +
        '" data-action="bookmark" data-id="' +
        escapeHtml(post.id) +
        '" type="button">' +
        (bmed ? "<svg class=\"x-ico\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"currentColor\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z\"/></svg>" : "<svg class=\"x-ico\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z\"/></svg>") +
        "</button>",
      '      <button class="act-btn" data-action="toggle-fb" data-id="' +
        escapeHtml(post.id) +
        '" type="button" style="' +
        (hasFb
          ? "color:var(--amber, #f59e0b); background:var(--amber-soft, rgba(245,158,11,0.14));"
          : "") +
        '">' +
        (hasFb ? "<svg class=\"x-ico\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z\"/><line x1=\"4\" y1=\"22\" x2=\"4\" y2=\"15\"/></svg>" : "<svg class=\"x-ico\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z\"/><line x1=\"4\" y1=\"22\" x2=\"4\" y2=\"15\"/></svg>") +
        "</button>",
      "    </div>",
      getFeedbackPanelHTML(post),
      (function() {
        const isExp = expandedPostIds.has(post.id);
        const hasTh = threads.length > 0;
        if (!hasTh && post.threadsChecked === true) return "";
        return [
          '    <div class="deep-dive-row">',
          '      <button class="deep-btn" data-action="deep" data-id="' +
            escapeHtml(post.id) +
            '" type="button"><svg class="x-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="' + (isExp && hasTh ? "6 15 12 9 18 15" : "6 9 12 15 18 9") + '"/></svg><span>' + (isExp && hasTh ? "收合" : "展開") + '</span></button>',
          "    </div>",
          '    <div class="thread-children ' + (isExp && hasTh ? "" : "hidden") + '" id="threads-' +
            escapeHtml(post.id) +
            '">' +
            (hasTh
              ? threads
                  .map(function (t) {
                    return (
                      '<div class="thread-child"><div style="display:flex; align-items:center; gap:6px; margin-bottom:4px;"><div class="avatar avatar-sm">' +
                      escapeHtml(sanitizeAvatar(t.avatar, t.author)) +
                      '</div><span style="font-weight:800; font-size:13px;">' +
                      escapeHtml(t.author) +
                      '</span><span style="font-size:11px; color:var(--text-muted); font-weight:700;">深讀延伸</span></div><div style="white-space:pre-line;">' +
                      renderHighlightText(t.text) +
                      "</div></div>"
                    );
                  })
                  .join("")
              : "") +
            "</div>",
        ].join("");
      })(),
      "  </div>",
      "</article>",
    ].join("");
  }

  function createReelsInlineHTML(post, idx) {
    const q = (post.quizzes || [])[0];
    if (!q) return "";
    const rid = "reels_" + post.id + "_" + idx + "_" + Date.now();
    const qr = state.quizResults && state.quizResults[post.id];
    const prevOi = qr && qr.answers && qr.answers["0"] !== undefined ? Number(qr.answers["0"]) : NaN;
    const hasAns = !isNaN(prevOi);
    const ans = parseAnswerIndex(q.ans);

    return [
      '<div class="reels-card" id="' + rid + '">',
      '  <div class="reels-badge">隨堂測驗・' +
        escapeHtml(post.chapter || "考點") +
        "</div>",
      '  <p class="reels-q quiz-q-text">' + renderHighlightText(q.q) + "</p>",
      "  <div>",
      q.opts
        .map(function (o, oi) {
          const isOptCorrect = (oi === ans);
          const isOptPrev = (oi === prevOi);
          let optClass = "reels-opt quiz-opt-btn";
          let btnDisabled = "";
          if (hasAns) {
            btnDisabled = " disabled";
            if (isOptCorrect) {
              optClass += " correct";
            } else if (isOptPrev) {
              optClass += " wrong";
            } else {
              optClass += " answered";
            }
          }
          return (
            '<button class="' + optClass + '" data-action="reels-answer" data-reels-card="' +
            rid +
            '" data-post-id="' +
            escapeHtml(post.id) +
            '" data-oi="' +
            oi +
            '" data-ans="' +
            q.ans +
            '" data-exp="' +
            escapeHtml(q.exp || "") +
            '" type="button"' + btnDisabled + '>' +
            '<span class="opt-label">' + String.fromCharCode(65 + oi) + '.</span>' +
            '<span class="opt-text">' + renderHighlightText(o) + '</span>' +
            "</button>"
          );
        })
        .join(""),
      "  </div>",
      '  <div class="reels-exp quiz-exp-box' + (hasAns ? '' : ' hidden') + '">' + (hasAns ? "<b>解析：</b>" + renderHighlightText(q.exp || "無特別解析") : "") + '</div>',
      "</div>",
    ].join("");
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
  function findNextReadyChapterIdx(book, curIdx) {
    if (!book || !book.chapters) return -1;
    for (let i = curIdx + 1; i < book.chapters.length; i++) {
      if (book.chapters[i] && book.chapters[i].status === "ready") return i;
    }
    return -1;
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
      parts.push(pageIcon + " P." + ch.startPage + "-" + ch.endPage);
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
    const readyCount = totalCh > 0 ? book.chapters.filter(function (c, idx) {
      const chIdx = c.index !== undefined && c.index !== null ? c.index : (c.idx !== undefined && c.idx !== null ? c.idx : idx);
      const cache = chapterCache[chKey(book.id, chIdx)];
      const postCount = cache && Array.isArray(cache.posts) ? cache.posts.length : (c.postCount || 0);
      return c.status === "ready" && postCount > 0;
    }).length : 0;

    const activeForThisBook = (activeGenTask && String(activeGenTask.bookId) === String(book.id)) ? 1 : 0;
    const queueForThisBook = genQueue.filter(function (item) { return String(item.bookId) === String(book.id); }).length;
    const activeOrQueuedCount = activeForThisBook + queueForThisBook;
    const ungeneratedCount = totalCh - readyCount;

    const showGenBtn = book && totalCh > 0 && ungeneratedCount > 0;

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
        genBtnHTML = '<button class="round-btn-secondary" style="font-size:12px; height:30px;" data-action="lib-gen" data-book-id="' + escapeHtml(book.id) + '" type="button" data-tip="生成其餘待處理章節">' + flashIcon + ' 生成其餘 (' + ungeneratedCount + ')</button>';
      }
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

  function renderChaptersTab() {
    const sentinel = document.getElementById("scroll-sentinel");
    if (sentinel) {
      sentinel.style.display = "none";
      sentinel.classList.add("hidden");
    }
    const book = getCurrentBook();
    const feed = document.getElementById("feed-container");
    if (!book || !feed) return;
    const _preserveScrollY = feed.querySelector('[data-active-chapter]') ? window.scrollY : null;
    const pendingCount = book.chapters.filter(function (c, idx) {
      const chIdx =
        c.index !== undefined && c.index !== null
          ? c.index
          : c.idx !== undefined && c.idx !== null
            ? c.idx
            : idx;
      const cache = chapterCache[chKey(book.id, chIdx)];
      const postCount =
        cache && Array.isArray(cache.posts)
          ? cache.posts.length
          : c.postCount || 0;
      return !(postCount > 0);
    }).length;

    const activeForThisBook = (activeGenTask && String(activeGenTask.bookId) === String(book.id)) ? 1 : 0;
    const queueForThisBook = genQueue.filter(function (item) { return String(item.bookId) === String(book.id); }).length;
    const pendingInQueue = activeForThisBook + queueForThisBook;
    const unqueuedPending = book.chapters.filter(function (c, idx) {
      const chIdx = c.index !== undefined && c.index !== null ? c.index : (c.idx !== undefined && c.idx !== null ? c.idx : idx);
      const k = chKey(book.id, chIdx);
      const cache = chapterCache[k];
      const hasPosts = (cache && Array.isArray(cache.posts) && cache.posts.length > 0) || (c.postCount || 0) > 0;
      const isActive = activeGenTask && String(activeGenTask.bookId) === String(book.id) && Number(activeGenTask.chapterIdx) === Number(chIdx);
      const isInQueue = genQueue.some(function (item) { return String(item.bookId) === String(book.id) && Number(item.chapterIdx) === Number(chIdx); });
      return !hasPosts && !isActive && !isInQueue;
    }).length;

    let chaptersBatchBtnHTML = "";
    if (pendingCount > 0 || pendingInQueue > 0) {
      const flashIcon = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>';
      const stopSquareIcon = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>';
      if (pendingInQueue > 0) {
        const addRemBtnHTML = unqueuedPending > 0
          ? '<button class="btn" style="min-height:32px; padding:5px 10px; font-size:12px; font-weight:700; background:var(--text); color:var(--bg); border-radius:9999px; border:none; display:inline-flex; align-items:center; gap:4px;" data-action="lib-gen" data-book-id="' + escapeHtml(book.id) + '" type="button">' + flashIcon + ' 補排剩餘 (' + unqueuedPending + ')</button>'
          : '';
        chaptersBatchBtnHTML = '<div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap; justify-content:flex-end;">' +
          addRemBtnHTML +
          '<button class="btn" style="min-height:32px; padding:5px 10px; font-size:12px; font-weight:700; background:var(--xblue-soft); color:var(--xblue); border:1px solid var(--xblue); border-radius:9999px; display:inline-flex; align-items:center; gap:4px;" data-action="gen-status-hint" data-book-id="' + escapeHtml(book.id) + '" type="button">生成中 (剩 ' + pendingInQueue + ')</button>' +
          '<button class="x-ico-btn" style="width:32px; height:32px;" data-action="stop-gen" type="button" data-tip="停止生成">' + stopSquareIcon + '</button>' +
          '</div>';
      } else {
        chaptersBatchBtnHTML = '<button class="btn" style="min-height:32px; padding:5px 12px; font-size:12px; font-weight:700; background:var(--text); color:var(--bg); border-radius:9999px; border:none; display:inline-flex; align-items:center; gap:5px;" data-action="lib-gen" data-book-id="' + escapeHtml(book.id) + '" type="button">' + flashIcon + ' 生成全部待處理 (' + pendingCount + ')</button>';
      }
    }

    if (book && aiSplittingBookIds.has(String(book.id))) {
      feed.innerHTML =
        '<div style="padding:10px 12px; border:1px solid var(--xblue); border-radius:10px; background:var(--xblue-soft); color:var(--xblue); font-size:12.5px; font-weight:700;">正在背景進行 AI 語意切章與命名，完成後將自動開始生成前 2 章…</div>';
      return;
    }

    const scissorsIcon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>';
    const resplitBtnHTML = '<button class="x-ico-btn" data-action="open-chapter-resplit" type="button" data-tip="重新切分章節">' + scissorsIcon + '</button>';

    feed.innerHTML =
      '<div style="padding:14px; display:flex; flex-direction:column; gap:10px;">' +
      '<div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">' +
      '  <span style="font-size:13px; color:var(--text-muted); font-weight:700;">共 ' +
      book.chapters.length +
      " 個實質章節</span>" +
      '<div style="display:flex; gap:6px; align-items:center;">' +
      resplitBtnHTML +
      chaptersBatchBtnHTML +
      "</div></div>" +
      book.chapters
        .map(function (ch, _chMapIdx) {
          const chIdx =
            ch.index !== undefined && ch.index !== null
              ? ch.index
              : ch.idx !== undefined && ch.idx !== null
                ? ch.idx
                : _chMapIdx;
          const cache = chapterCache[chKey(book.id, chIdx)];
          const postCount =
            cache && Array.isArray(cache.posts)
              ? cache.posts.length
              : ch.postCount || 0;
          const isReady = postCount > 0;
          const isCurrent = Number(state.selectedChapterIdx) === Number(chIdx);

          const isActiveTask = activeGenTask && String(activeGenTask.bookId) === String(book.id) && Number(activeGenTask.chapterIdx) === Number(chIdx);
          const isInQueueTask = genQueue.some(function (item) { return String(item.bookId) === String(book.id) && Number(item.chapterIdx) === Number(chIdx); });

          const spinner = '<span class="x-ch-spin"></span>';
          const clockIcon = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
          const ellipsisIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>';
          const menuBtnHTML = '<button class="x-ico-btn" style="width:32px; height:32px; border:none; background:transparent;" data-action="open-ch-menu" data-book-id="' + escapeHtml(book.id) + '" data-ch="' + chIdx + '" type="button" data-tip="章節操作">' + ellipsisIcon + '</button>';

          let chActionBtnHTML = "";
          if (isActiveTask) {
            chActionBtnHTML = '<button class="btn" style="min-height:30px; padding:4px 10px; font-size:12px; font-weight:700; background:var(--surface-hover, rgba(15,20,25,0.06)); color:var(--text); border:1px solid var(--border); border-radius:9999px; display:inline-flex; align-items:center; gap:5px;" data-action="gen-status-hint" type="button">' + spinner + ' 生成中</button>';
          } else if (isInQueueTask) {
            chActionBtnHTML = '<button class="btn" style="min-height:30px; padding:4px 10px; font-size:12px; font-weight:600; background:transparent; color:var(--text-muted); border:1px solid var(--border); border-radius:9999px; display:inline-flex; align-items:center; gap:4px;" disabled>' + clockIcon + ' 排隊</button>';
          } else if (!isReady) {
            chActionBtnHTML = '<div style="display:flex; align-items:center; gap:4px;">' +
              '<button class="btn" style="min-height:30px; padding:4px 12px; font-size:12px; font-weight:700; background:var(--text); color:var(--bg); border-radius:9999px; border:none;" data-action="gen-ch" data-book-id="' + escapeHtml(book.id) + '" data-ch="' + chIdx + '" type="button">生成</button>' +
              menuBtnHTML +
              '</div>';
          } else {
            chActionBtnHTML = menuBtnHTML;
          }

          const statsTxt = getChapterStatsText(book, ch, _chMapIdx);
          const chDensityCode = ch.genDensity || (cache && cache.genDensity) || "";
          const chDensityCfg = chDensityCode && GEN_DENSITY_PRESETS[chDensityCode] ? GEN_DENSITY_PRESETS[chDensityCode] : null;
          const chOmittedCount = typeof ch.omittedCount === "number"
            ? ch.omittedCount
            : (cache && Array.isArray(cache.omittedNotes) ? cache.omittedNotes.length : 0);
          const chCovPct = typeof ch.coveragePercent === "number"
            ? ch.coveragePercent
            : (cache && cache.coverageAudit && typeof cache.coverageAudit.percent === "number" ? cache.coverageAudit.percent : null);
          const metaPills = [];
          if (isReady && chDensityCfg) {
            metaPills.push('<span class="ch-meta-pill">' + escapeHtml(chDensityCfg.shortLabel) + '</span>');
          }
          if (isReady) {
            if (chCovPct !== null) {
              metaPills.push('<button type="button" class="ch-meta-pill ch-meta-pill-btn ch-meta-pill-cov" data-action="view-ch-coverage" data-book-id="' + escapeHtml(book.id) + '" data-ch="' + chIdx + '">覆蓋 ' + Math.round(chCovPct) + '%</button>');
            } else {
              metaPills.push('<button type="button" class="ch-meta-pill ch-meta-pill-btn" data-action="audit-ch-coverage" data-book-id="' + escapeHtml(book.id) + '" data-ch="' + chIdx + '">覆蓋率體檢</button>');
            }
            if (chOmittedCount > 0) {
              metaPills.push('<button type="button" class="ch-meta-pill ch-meta-pill-btn" data-action="view-ch-omitted" data-book-id="' + escapeHtml(book.id) + '" data-ch="' + chIdx + '">略過 ' + chOmittedCount + ' 項</button>');
            }
          }
          const chMetaPillsHTML = metaPills.length ? ('<div class="ch-meta-pills">' + metaPills.join("") + '</div>') : "";
          const chRowActionsHTML = '<div class="chapter-row-actions">' + chActionBtnHTML + '</div>';
          return (
            '<div class="book-card x-list-row' +
            (isCurrent ? " active-book" : "") +
            '" data-chapter-row="true" data-book-id="' + escapeHtml(book.id) + '" data-ch="' + chIdx + '"' + (isCurrent ? ' data-active-chapter="true"' : '') + '><div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">' +
            '<div style="flex:1; min-width:0;">' +
            (isReady
              ? '<div data-action="open-ch" data-book-id="' + escapeHtml(book.id) + '" data-ch="' +
                chIdx +
                '" style="cursor:pointer;">'
              : '<div>') +
            '<div style="font-weight:800; font-size:14.5px; display:flex; align-items:center; gap:6px;">' +
            escapeHtml(ch.title) +
            (isCurrent
              ? '<span class="chapter-tag" style="background:var(--xblue-soft); color:var(--xblue); font-size:11px; padding:2px 6px; border-radius:4px; font-weight:700;">閱讀中</span>'
              : "") +
            '</div><div style="font-size:12px; color:var(--text-muted); display:flex; align-items:center; flex-wrap:wrap; gap:2px;">' +
            (isReady
              ? postCount + " 則推文" + statsTxt
              : "待生成" + statsTxt) +
            "</div></div>" +
            chMetaPillsHTML +
            "</div>" +
            chRowActionsHTML +
            "</div></div>"
          );
        })
        .join("") +
      "</div>";

    if (_preserveScrollY !== null) { window.scrollTo(0, _preserveScrollY); }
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
      if (!state.customApiKey || !state.customApiKey.trim()) return;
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
    if (activeIdx >= 0 && activeIdx !== state.selectedChapterIdx) {
      syncHeaderChapterUI(activeIdx);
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
  function moveBookToFolder(bookId, fid) {
    const b = state.books.find(function (x) {
      return String(x.id) === String(bookId);
    });
    if (!b) return false;
    const nextFid = !fid || fid === "uncategorized" ? "" : String(fid);
    const curFid = !b.folderId || b.folderId === "uncategorized" || !getFolderById(b.folderId) ? "" : String(b.folderId);
    if (curFid === nextFid) {
      const sameName = nextFid ? ((getFolderById(nextFid) && getFolderById(nextFid).name) || "該資料夾") : "未分類";
      showToast("「" + (b.title || "教材") + "」已在「" + sameName + "」中");
      return false;
    }
    b.folderId = nextFid;
    b.updatedAt = Date.now();
    persistIndexOnly();
    renderLibraryView();
    if (typeof DriveSync !== "undefined" && DriveSync.cfg && DriveSync.cfg.connected) {
      DriveSync.enqueueIndex();
    }
    const targetFolder = nextFid ? getFolderById(nextFid) : null;
    const targetName = targetFolder ? targetFolder.name : "未分類";
    showToast("已將「" + (b.title || "教材") + "」移至「" + targetName + "」");
    return true;
  }

  function bindLibraryDragToFolder() {
    if (typeof document === "undefined" || window.__libDragToFolderBound) return;
    window.__libDragToFolderBound = true;
    let pressTimer = null;
    let dragging = false;
    let dragBookId = "";
    let dragCard = null;
    let ghostEl = null;
    let activePill = null;
    let startX = 0, startY = 0, lastX = 0, lastY = 0;
    let suppressClickUntil = 0;

    function findDropFolderPill(x, y) {
      const bar = document.getElementById("lib-folder-bar");
      if (!bar) return null;
      const pills = bar.querySelectorAll('.folder-pill[data-action="lib-filter-folder"]');
      if (typeof document.elementFromPoint === "function") {
        const hit = document.elementFromPoint(x, y);
        const hitPill = hit && hit.closest ? hit.closest('#lib-folder-bar .folder-pill[data-action="lib-filter-folder"]') : null;
        if (hitPill && hitPill.dataset && hitPill.dataset.fid !== "all") return hitPill;
      }
      for (let i = 0; i < pills.length; i++) {
        const p = pills[i];
        if (!p.dataset || p.dataset.fid === "all") continue;
        const r = p.getBoundingClientRect ? p.getBoundingClientRect() : null;
        if (r && x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 4 && y <= r.bottom + 4) return p;
      }
      return null;
    }

    function setHoverPill(pill) {
      if (activePill && activePill !== pill) activePill.classList.remove("drop-target-hover");
      activePill = pill || null;
      if (activePill) activePill.classList.add("drop-target-hover");
    }

    function cleanupDrag() {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
      if (dragCard) dragCard.classList.remove("lib-dragging-card");
      if (ghostEl && ghostEl.parentNode) ghostEl.parentNode.removeChild(ghostEl);
      ghostEl = null;
      setHoverPill(null);
      const bar = document.getElementById("lib-folder-bar");
      if (bar) bar.classList.remove("lib-drag-active");
      dragging = false;
      dragBookId = "";
      dragCard = null;
    }

    document.addEventListener("pointerdown", function () {
      suppressClickUntil = 0;
    }, true);

    document.addEventListener("click", function (ev) {
      if (suppressClickUntil && Date.now() < suppressClickUntil) {
        ev.stopImmediatePropagation();
        ev.preventDefault();
        suppressClickUntil = 0;
      }
    }, true);

    document.addEventListener("pointerdown", function (ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      const card = ev.target && ev.target.closest ? ev.target.closest("#library-list .book-card[data-book-id]") : null;
      if (!card) return;
      if (ev.target.closest && ev.target.closest("button, input, select, a")) return;
      cleanupDrag();
      startX = lastX = ev.clientX;
      startY = lastY = ev.clientY;
      dragCard = card;
      dragBookId = card.dataset.bookId || "";
      if (!dragBookId) { cleanupDrag(); return; }
      pressTimer = setTimeout(function () {
        pressTimer = null;
        if (!dragCard || !dragCard.isConnected) { cleanupDrag(); return; }
        dragging = true;
        if (typeof navigator !== "undefined" && navigator.vibrate) {
          try { navigator.vibrate(15); } catch (_) {}
        }
        dragCard.classList.add("lib-dragging-card");
        const bar = document.getElementById("lib-folder-bar");
        if (bar) bar.classList.add("lib-drag-active");
        const b = state.books.find(function (x) { return String(x.id) === String(dragBookId); });
        ghostEl = document.createElement("div");
        ghostEl.className = "lib-drag-ghost";
        ghostEl.textContent = "移至資料夾：" + ((b && b.title) || "教材");
        ghostEl.style.left = lastX + "px";
        ghostEl.style.top = (lastY - 22) + "px";
        document.body.appendChild(ghostEl);
        setHoverPill(findDropFolderPill(lastX, lastY));
      }, 280);
    });

    document.addEventListener("pointermove", function (ev) {
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (pressTimer && !dragging) {
        if (Math.abs(ev.clientX - startX) > 8 || Math.abs(ev.clientY - startY) > 8) {
          clearTimeout(pressTimer);
          pressTimer = null;
          dragCard = null;
          dragBookId = "";
        }
        return;
      }
      if (!dragging) return;
      if (ghostEl) {
        ghostEl.style.left = ev.clientX + "px";
        ghostEl.style.top = (ev.clientY - 22) + "px";
      }
      setHoverPill(findDropFolderPill(ev.clientX, ev.clientY));
    });

    document.addEventListener("touchmove", function (ev) {
      if (dragging && ev.cancelable) ev.preventDefault();
    }, { passive: false });

    function finishLibDrag(ev) {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
      if (!dragging) {
        dragCard = null;
        dragBookId = "";
        return;
      }
      const bId = dragBookId;
      const dropPill = (ev && ev.type === "pointerup")
        ? (activePill || findDropFolderPill(ev.clientX, ev.clientY))
        : null;
      suppressClickUntil = Date.now() + 450;
      cleanupDrag();
      if (dropPill && dropPill.dataset && dropPill.dataset.fid && dropPill.dataset.fid !== "all") {
        moveBookToFolder(bId, dropPill.dataset.fid);
      }
    }

    document.addEventListener("pointerup", finishLibDrag);
    document.addEventListener("pointercancel", finishLibDrag);
  }

  function renderLibraryView() {
    bindLibraryDragToFolder();
    const folderBar = document.getElementById("lib-folder-bar");
    const folderActions = document.getElementById("lib-folder-actions");
    const folderLabel = document.getElementById("lib-active-folder-label");
    const list = document.getElementById("library-list");
    if (!folderBar || !list) return;

    const folderMap = Object.create(null);
    (state.folders || []).forEach(function (f) {
      if (f && f.id) folderMap[f.id] = f;
    });
    const folderCounts = Object.create(null);
    let uncatCount = 0;
    (state.books || []).forEach(function (b) {
      if (b && b.folderId && folderMap[b.folderId]) {
        folderCounts[b.folderId] = (folderCounts[b.folderId] || 0) + 1;
      } else {
        uncatCount++;
      }
    });
    const totalCount = state.books.length;

    let fHtml =
      '<button class="folder-pill ' +
      (state.libFolderFilter === "all" ? "active" : "") +
      '" data-action="lib-filter-folder" data-fid="all" type="button">全部教材 (' +
      totalCount +
      ")</button>";
    fHtml +=
      '<button class="folder-pill ' +
      (state.libFolderFilter === "uncategorized" ? "active" : "") +
      '" data-action="lib-filter-folder" data-fid="uncategorized" type="button">未分類 (' +
      uncatCount +
      ")</button>";
    (state.folders || []).forEach(function (f) {
      const cnt = folderCounts[f.id] || 0;
      fHtml +=
        '<button class="folder-pill ' +
        (state.libFolderFilter === f.id ? "active" : "") +
        '" data-action="lib-filter-folder" data-fid="' +
        escapeHtml(f.id) +
        '" type="button" style="display:inline-flex; align-items:center; gap:6px;">' +
        escapeHtml(f.icon + " " + f.name) +
        " (" +
        cnt +
        ")" +
        '<span data-action="delete-folder" data-fid="' + escapeHtml(f.id) + '" data-fname="' + escapeHtml(f.name) + '" style="font-size:12px; opacity:0.8; padding:0 2px; cursor:pointer;" onclick="event.stopPropagation();" title="刪除資料夾">×</span>' +
        "</button>";
    });
    fHtml +=
      '<button class="folder-pill" style="color:var(--xblue); border-color:var(--xblue);" data-action="open-new-folder" type="button">+ 新增資料夾</button>';
    folderBar.innerHTML = fHtml;

    const activeCustomFolder = getFolderById(state.libFolderFilter);
    if (folderActions) {
      folderActions.classList.toggle("hidden", !activeCustomFolder);
      if (activeCustomFolder && folderLabel) {
        folderLabel.textContent =
          activeCustomFolder.icon + " " + activeCustomFolder.name;
      }
    }

    document
      .querySelectorAll("#lib-status-filters button")
      .forEach(function (b) {
        const active = b.dataset.status === state.libStatusFilter;
        b.className = active ? "pill pill-blue" : "pill pill-sync";
      });

    const qEl = document.getElementById("lib-search");
    const q = ((qEl && qEl.value) || "").trim().toLowerCase();

    const getBookChapterStats = function (b) {
      const totalCh = (b.chapters || []).length;
      let readyCount = 0;
      let totalTweets = 0;
      (b.chapters || []).forEach(function (c, idx) {
        const chIdx =
          c.index !== undefined && c.index !== null
            ? c.index
            : c.idx !== undefined && c.idx !== null
              ? c.idx
              : idx;
        const cache = chapterCache[chKey(b.id, chIdx)];
        const postCount =
          cache && Array.isArray(cache.posts)
            ? cache.posts.length
            : c.postCount || 0;
        if (c.status === "ready" && postCount > 0) {
          readyCount++;
        }
        totalTweets += postCount;
      });
      return {
        totalCh: totalCh,
        readyCount: readyCount,
        totalTweets: totalTweets,
      };
    };

    const bookStatsMap = Object.create(null);
    const getCachedBookStats = function (b) {
      if (!bookStatsMap[b.id]) bookStatsMap[b.id] = getBookChapterStats(b);
      return bookStatsMap[b.id];
    };

    const filtered = state.books.filter(function (b) {
      if (
        state.libFolderFilter === "uncategorized" &&
        b.folderId &&
        folderMap[b.folderId]
      )
        return false;
      if (
        state.libFolderFilter !== "all" &&
        state.libFolderFilter !== "uncategorized" &&
        b.folderId !== state.libFolderFilter
      )
        return false;
      const stats = getCachedBookStats(b);
      if (state.libStatusFilter === "ready" && stats.readyCount === 0)
        return false;
      if (
        state.libStatusFilter === "pending" &&
        stats.readyCount >= stats.totalCh
      )
        return false;
      if (
        q &&
        !b.title.toLowerCase().includes(q) &&
        !(b.contentHash || "").toLowerCase().includes(q)
      )
        return false;
      return true;
    });

    if (!filtered.length) {
      list.innerHTML =
        '<div style="padding:36px 16px; text-align:center; color:var(--text-muted); font-size:13.5px; font-weight:700;">此資料夾目前沒有符合條件的教材<br><span style="font-size:12px; font-weight:500;">點右上角「+ 上傳」或把其他教材移進來</span></div>';
      return;
    }

    const queueCountByBook = Object.create(null);
    (genQueue || []).forEach(function (item) {
      if (item && item.bookId) {
        queueCountByBook[item.bookId] = (queueCountByBook[item.bookId] || 0) + 1;
      }
    });

    list.innerHTML = filtered
      .map(function (b) {
        const stats = getCachedBookStats(b);
        const readyCount = stats.readyCount;
        const totalCh = stats.totalCh;
        const totalTweets = stats.totalTweets;
        const pct = totalCh ? Math.round((readyCount / totalCh) * 100) : 0;
        const isCurrent = b.id === state.currentBookId;

        const activeForThisBook = (activeGenTask && activeGenTask.bookId === b.id) ? 1 : 0;
        const queueForThisBook = queueCountByBook[b.id] || 0;
        const pendingInQueueForBook = activeForThisBook + queueForThisBook;

        let bookActionHTML = "";
        if (pendingInQueueForBook > 0) {
          bookActionHTML = '<button class="btn" style="min-height:30px; padding:4px 10px; font-size:12px; font-weight:700; background:var(--xblue-soft); color:var(--xblue); border:1px solid var(--xblue); border-radius:9999px; display:inline-flex; align-items:center; gap:4px;" data-action="gen-status-hint" data-book-id="' + escapeHtml(b.id) + '" type="button">生成中</button>';
        } else if (readyCount < totalCh) {
          bookActionHTML = '<button class="x-pill-btn x-pill-primary" data-action="lib-gen" data-book-id="' + escapeHtml(b.id) + '" type="button">生成 (' + (totalCh - readyCount) + ')</button>';
        }

        const ellipsisIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>';
        const bookMenuBtnHTML = '<button class="x-ico-btn" style="width:32px; height:32px; border:none; background:transparent;" data-action="open-book-menu" data-book-id="' + escapeHtml(b.id) + '" type="button" data-tip="教材操作" aria-label="教材操作">' + ellipsisIcon + '</button>';

        return [
          '<div class="book-card x-list-row ' + (isCurrent ? "active-book" : "") + '" data-book-id="' + escapeHtml(b.id) + '">',
          '  <div class="x-list-top">',
          '    <div class="x-list-info">',
          '      <div class="x-list-title">' + escapeHtml(b.title) + (isCurrent ? '<span class="x-list-cur">閱讀中</span>' : "") + '</div>',
          '      <div class="x-list-meta">' + escapeHtml(getFolderDisplay(b.folderId)) + " · " + readyCount + "/" + totalCh + " 章 · " + totalTweets + " 則" + '</div>',
          '    </div>',
          '    <div class="x-list-actions">',
          bookActionHTML,
          bookMenuBtnHTML,
          '    </div>',
          '  </div>',
          '  <div class="progress-track x-list-prog"><div class="progress-fill" style="width:' + pct + '%;"></div></div>',
          '</div>',
        ].join("");
      })
      .join("");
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
    const book = state.books.find(function(b) { return b.id === bookId; });
    if (!book) return;
    const ch = book.chapters.find(function(c, i) {
      const idx = c.index !== undefined && c.index !== null ? c.index : (c.idx !== undefined && c.idx !== null ? c.idx : i);
      return idx === chIdx;
    });
    if (!ch) return;
    aiChTitleCache = [];
    aiChTitleIdx = 0;
    aiChLastKey = bookId + "_" + chIdx;
    openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800;">重新命名章節</div>',
        '<div style="margin:10px 0;">',
        '  <label class="field-label" for="dlg-ch-title">章節名稱</label>',
        '  <input id="dlg-ch-title" class="input-box" type="text" value="' + escapeHtml(ch.title) + '" />',
        '</div>',
        '<div style="display:flex; gap:8px; margin-bottom:12px;">',
        '  <button class="btn btn-ghost" style="font-size:12px; padding:4px 8px;" data-action="ai-ch-title" data-book-id="' + escapeHtml(bookId) + '" data-ch="' + chIdx + '" type="button">AI 命名</button>',
        '</div>',
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-primary" data-action="confirm-rename-ch" data-book-id="' + escapeHtml(bookId) + '" data-ch="' + chIdx + '" type="button">確認儲存</button>',
        '</div>',
      ].join(""),
    );
  }

  function openNewFolderDialog() {
    aiFolderEmojiCache = [];
    aiFolderEmojiIdx = 0;
    aiFolderLastPromptName = "";
    openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800;">新增自訂資料夾</div>',
        '<div class="grid-2" style="align-items:end;">',
        '  <div><label class="field-label" for="new-folder-icon">資料夾圖示</label><input id="new-folder-icon" class="input-box" type="text" maxlength="4" value="" /></div>',
        '  <div><label class="field-label" for="new-folder-name">資料夾名稱</label><input id="new-folder-name" class="input-box" type="text" placeholder="例如：牙體形態學 / 大三上" /></div>',
        "</div>",
        '<div style="display:flex; gap:8px; margin:10px 0;">',
        '  <button class="btn btn-ghost" style="font-size:12px; padding:4px 8px;" data-action="ai-folder-emoji" type="button">AI 選 Emoji</button>',
        "</div>",
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-primary" data-action="confirm-new-folder" type="button">建立資料夾</button>',
        "</div>",
      ].join(""),
    );
  }

  function openRenameBookDialog(bookId) {
    const book = state.books.find(function(b) { return b.id === bookId; });
    if (!book) return;
    aiBookTitleCache = [];
    aiBookTitleIdx = 0;
    aiBookLastId = bookId;
    openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800;">重新命名教材</div>',
        '<div style="margin:10px 0;">',
        '  <label class="field-label" for="dlg-book-title">教材名稱</label>',
        '  <input id="dlg-book-title" class="input-box" type="text" value="' + escapeHtml(book.title) + '" />',
        '</div>',
        '<div style="display:flex; gap:8px; margin-bottom:12px;">',
        '  <button class="btn btn-ghost" style="font-size:12px; padding:4px 8px;" data-action="ai-book-title" data-book-id="' + escapeHtml(book.id) + '" type="button">AI 命名</button>',
        '</div>',
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-primary" data-action="confirm-rename-book" data-book-id="' + escapeHtml(book.id) + '" type="button">確認儲存</button>',
        '</div>',
      ].join(""),
    );
  }

  function openRenameFolderDialog() {
    const folder = getFolderById(state.libFolderFilter);
    if (!folder) return;
    aiFolderEmojiCache = [];
    aiFolderEmojiIdx = 0;
    aiFolderLastPromptName = "";
    openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800;">重新命名資料夾</div>',
        '<div class="grid-2" style="align-items:end;">',
        '  <div><label class="field-label" for="dlg-rn-icon">資料夾圖示</label><input id="dlg-rn-icon" class="input-box" type="text" maxlength="4" value="' +
          escapeHtml(folder.icon) +
          '" /></div>',
        '  <div><label class="field-label" for="dlg-rn-name">新名稱</label><input id="dlg-rn-name" class="input-box" type="text" value="' +
          escapeHtml(folder.name) +
          '" /></div>',
        "</div>",
        '<div style="display:flex; gap:8px; margin:10px 0;">',
        '  <button class="btn btn-ghost" style="font-size:12px; padding:4px 8px;" data-action="ai-folder-emoji" data-name-id="dlg-rn-name" data-icon-id="dlg-rn-icon" type="button">AI 選 Emoji</button>',
        "</div>",
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-primary" data-action="confirm-rename-folder" type="button">儲存名稱</button>',
        "</div>",
      ].join(""),
    );
  }

  function openDeleteFolderDialog() {
    const folder = getFolderById(state.libFolderFilter);
    if (!folder) return;
    openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800; color:var(--rose);">刪除資料夾「' +
          escapeHtml(folder.name) +
          "」？</div>",
        '<div style="font-size:13px; color:var(--text-2);">資料夾內的教材<b>不會被刪除</b>，會安全移回「未分類」，並於 1.5 秒後同步雲端。</div>',
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-danger" data-action="confirm-delete-folder" type="button">確認刪除資料夾</button>',
        "</div>",
      ].join(""),
    );
  }

  function openMoveBookDialog(bookId) {
    const book = state.books.find(function (b) {
      return b.id === bookId;
    });
    if (!book) return;
    const options = [{ id: "", icon: "📂", name: "未分類" }].concat(
      state.folders || [],
    );
    openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800;">移動「' +
          escapeHtml(book.title) +
          "」</div>",
        '<div style="font-size:12.5px; color:var(--text-muted);">選擇要放入的目標資料夾（移動後 1.5 秒自動同步雲端）：</div>',
        '<div style="display:flex; flex-direction:column; gap:8px;">',
        options
          .map(function (f) {
            const isCur = (book.folderId || "") === f.id;
            return (
              '<button class="quiz-opt ' +
              (isCur ? "correct" : "") +
              '" data-action="confirm-move-book" data-book-id="' +
              escapeHtml(book.id) +
              '" data-fid="' +
              escapeHtml(f.id) +
              '" type="button">' +
              escapeHtml(f.icon + " " + f.name) +
              (isCur ? "（目前所在）" : "") +
              "</button>"
            );
          })
          .join(""),
        "</div>",
        '<button class="btn btn-ghost btn-full" data-action="close-dialog" type="button">取消</button>',
      ].join(""),
    );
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
    if (Array.isArray(genFailedTasks)) {
      genFailedTasks = genFailedTasks.filter(function (t) { return String(t.bookId) !== String(book.id); });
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
          stagedUploads.push({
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
          });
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
              } catch (e) {}
            }

            if (
              effectiveImgMode === "all" ||
              (effectiveImgMode === "smart" && (hasVisual || isScanned))
            ) {
              try {
                pageImages[p] = await renderPdfPageToHighResJpeg(page);
                captured++;
              } catch (e) {}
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
          fileProgressMap[fileKey] = file.name + "：PDF 解析完成（共 " + chs.length + " 章，已擷取 " + captured + " 張圖表）";
          renderParseStatus();
          stagedUploads.push({
            id: "stg_" + Date.now() + "_" + fi,
            fileName: file.name.replace(/\.[^.]+$/, ""),
            folderId: defaultFolderId,
            imageMode: effectiveImgMode,
            contentHash: computeContentHash(fullText),
            pageImages: pageImages,
            pages: pages,
            outlineItems: outlineItems,
            granularity: 2,
            chapters: chs,
          });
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

  function getGranularityLabel(g) {
    const labels = {
      1: "1: 極細・~600字",
      2: "2: 偏細・~1200字",
      3: "3: 標準・~2000字",
      4: "4: 偏寬・~3200字",
      5: "5: 最粗・僅大單元",
    };
    return labels[g] || labels[2];
  }

  let isRenderingStagedUploads = false;
  let stagedRenderQueued = false;

  function renderStagedUploads() {
    if (isRenderingStagedUploads) {
      stagedRenderQueued = true;
      return;
    }
    isRenderingStagedUploads = true;
    try {
      let _rsuLoop = 0;
      do {
        stagedRenderQueued = false;
        const area = document.getElementById("upload-staged-area");
        const btns = document.getElementById("upload-action-btns");
        if (!area || !btns) return;
        if (
          document.activeElement &&
          typeof area.contains === "function" &&
          area.contains(document.activeElement) &&
          typeof document.activeElement.blur === "function"
        ) {
          document.activeElement.blur();
        }
        if (!stagedUploads.length) {
          area.innerHTML = "";
          area.classList.add("hidden");
          btns.classList.add("hidden");
          continue;
        }
        area.classList.remove("hidden");
        btns.classList.remove("hidden");

    const bookByHash = new Map();
    (state.books || []).forEach(function (b) {
      if (b && b.contentHash && !bookByHash.has(b.contentHash)) {
        bookByHash.set(b.contentHash, b);
      }
    });
    const multiStaged = stagedUploads.length > 1;
    const activeDensityCfg = GEN_DENSITY_PRESETS[normalizeGenDensity(state.genDensity)];
    const gripIcon = '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="3.5" r="1.2"/><circle cx="11" cy="3.5" r="1.2"/><circle cx="5" cy="8" r="1.2"/><circle cx="11" cy="8" r="1.2"/><circle cx="5" cy="12.5" r="1.2"/><circle cx="11" cy="12.5" r="1.2"/></svg>';
    const orderHintHtml = multiStaged
      ? '<div class="staged-order-hint">清單第 1 本將自動作為<b>優先閱讀</b>教材；拖曳左側把手或點「置頂優先」可調整順序。</div>'
      : "";
    area.innerHTML = orderHintHtml + stagedUploads
      .map(function (item, sIdx) {
        const dupBook = item.contentHash ? (bookByHash.get(item.contentHash) || null) : null;
        const currentFolderId = item.folderId || "";
        let folderOptions = '<option value="">未分類</option>';
        (state.folders || []).forEach(function (f) {
          folderOptions +=
            '<option value="' +
            escapeHtml(f.id) +
            '" ' +
            (f.id === currentFolderId ? "selected" : "") +
            ">" +
            escapeHtml(f.icon + " " + f.name) +
            "</option>";
        });
        const imgCount = Object.keys(item.pageImages || {}).length;
        const isPriority = sIdx === 0;
        const isExpanded = item._expanded !== undefined ? !!item._expanded : stagedUploads.length <= 1;
        const maxExactCh = Math.max(1, (item.pages && item.pages.length) || item.chapters.length || 1);
        const dragHandleHtml = multiStaged
          ? '<span class="staged-drag-handle" data-drag-sidx="' + sIdx + '" title="拖曳調整順序" aria-label="拖曳調整順序">' + gripIcon + '</span>'
          : "";
        const priorityBtnHtml = isPriority
          ? '<span class="staged-priority-badge" data-staged-priority="1">優先閱讀</span>'
          : '<button type="button" data-action="staged-move-top" data-sidx="' + sIdx + '" style="border:1px solid var(--xblue); background:transparent; color:var(--xblue); border-radius:999px; padding:2px 8px; font-size:11.5px; font-weight:700; cursor:pointer;">置頂優先</button>';
        const detailsHtml = !isExpanded ? "" : [
          dupBook
            ? '  <div style="font-size:12px; padding:6px 10px; border-radius:10px; background:var(--amber-soft); color:#b45309; font-weight:700; margin-top:8px;">書庫已存在相同內容的教材「' +
              escapeHtml(dupBook.title) +
              "」，儲存時將詢問覆蓋或另存</div>"
            : "",
          '  <div style="display:flex; align-items:center; gap:8px; margin:8px 0;">',
          '    <span style="font-size:11.5px; color:var(--text-muted); white-space:nowrap;">存入資料夾：</span>',
          '    <select class="select-box" style="flex:1; min-height:32px; padding:2px 8px; font-size:12.5px;" data-action="change-staged-folder" data-sidx="' + sIdx + '">',
          folderOptions,
          '    </select>',
          '    <button type="button" class="btn btn-ghost" style="padding:4px 8px; font-size:11.5px; color:var(--xblue); white-space:nowrap;" data-action="inline-new-folder" data-sidx="' + sIdx + '">+ 新增資料夾</button>',
          '  </div>',
          '  <div style="font-size:11.5px; color:var(--text-muted); margin-bottom:4px;">圖片模式: ' + escapeHtml(item.imageMode) + ' | 已擷取高畫質圖表: ' + imgCount + ' 張</div>',
          '  <div style="font-size:11.5px; color:var(--text-muted); margin-bottom:6px;">目前生文密度：<b style="color:var(--xblue);">' + escapeHtml(activeDensityCfg.label) + '</b>（存入後自動依預設密度生文；有填 API Key 時將由背景 AI 語意切章與命名）</div>',
          '  <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin:6px 0 6px;">',
          '    <span style="font-size:11.5px; color:var(--text-muted);">手動指定章數（選填，1–' + maxExactCh + '）：</span>',
          '    <div style="display:flex; align-items:center; gap:6px;">',
          '      <input type="number" min="1" max="' + maxExactCh + '" value="' + item.chapters.length + '" data-action="change-staged-chapter-count" data-sidx="' + sIdx + '" class="input-box" style="width:72px; min-height:30px; padding:2px 8px; font-size:12.5px; text-align:center;" />',
          '      <span style="font-size:11.5px; color:var(--text-muted);">章</span>',
          '    </div>',
          '  </div>',
          '  <div style="font-size:11.5px; color:var(--text-muted);">可直接在下方微調章節名稱，或將過短章節向上合併：</div>',
          '  <div style="display:flex; flex-direction:column; gap:6px;">',
          item.chapters
            .map(function (ch, cIdx) {
              return (
                '<div class="ch-preview-item">' +
                '<span class="pill pill-sync" style="flex-shrink:0;">P.' +
                ch.startPage +
                "-" +
                ch.endPage +
                "</span>" +
                '<input class="input-box" style="min-height:32px; padding:4px 8px; font-size:12.5px;" data-action="edit-staged-ch" data-sidx="' +
                sIdx +
                '" data-cidx="' +
                cIdx +
                '" value="' +
                escapeHtml(ch.title) +
                '" />' +
                (cIdx > 0
                  ? '<button type="button" class="btn btn-ghost" style="padding:2px 6px; font-size:11px; color:var(--xblue);" data-action="merge-staged-ch" data-sidx="' +
                    sIdx +
                    '" data-cidx="' +
                    cIdx +
                    '">併入前章</button>'
                  : "") +
                "</div>"
              );
            })
            .join(""),
          "  </div>",
        ].join("");
        return [
          '<div class="step-card" data-staged-card="' + sIdx + '">',
          '  <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">',
          dragHandleHtml,
          '    <button type="button" data-action="toggle-staged-expand" data-sidx="' + sIdx + '" style="flex:1; min-width:0; display:flex; align-items:center; gap:6px; background:transparent; border:none; padding:0; text-align:left; cursor:pointer; color:var(--text-1); font-weight:800; font-size:14px;">',
          '      <span style="font-size:11px; color:var(--text-muted); flex-shrink:0;">' + (isExpanded ? "▾" : "▸") + "</span>",
          '      <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + escapeHtml(item.fileName) + "</span>",
          '      <span style="font-size:11.5px; font-weight:700; color:var(--xblue); flex-shrink:0;">（' + item.chapters.length + ' 章）</span>',
          "    </button>",
          '    <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">',
          priorityBtnHtml,
          '      <button type="button" data-action="rm-staged" data-sidx="' +
            sIdx +
            '" style="color:var(--rose); font-size:12px; font-weight:800;">移除</button>',
          "    </div>",
          "  </div>",
          detailsHtml,
          "</div>",
        ].join("");
      })
      .join("");
      } while (stagedRenderQueued && _rsuLoop++ < 4);
      bindStagedDragHandlers(document.getElementById("upload-staged-area"));
    } finally {
      isRenderingStagedUploads = false;
      stagedRenderQueued = false;
    }
  }

  function reorderStagedUploads(fromIdx, toIdx) {
    const f = parseInt(fromIdx, 10);
    const t = parseInt(toIdx, 10);
    if (isNaN(f) || isNaN(t) || f === t) return false;
    if (f < 0 || f >= stagedUploads.length || t < 0 || t >= stagedUploads.length) return false;
    const moved = stagedUploads.splice(f, 1)[0];
    stagedUploads.splice(t, 0, moved);
    renderStagedUploads();
    if (t === 0 && moved) {
      showToast("已將「" + (moved.fileName || "教材") + "」設為優先閱讀");
    }
    return true;
  }

  function bindStagedDragHandlers(area) {
    if (!area || area._stagedDragBound || typeof document === "undefined") return;
    area._stagedDragBound = true;
    let dragFrom = -1;
    let dragTarget = -1;
    let dragCardEl = null;

    function clearDragVisuals() {
      area.querySelectorAll(".staged-dragging, .staged-drop-target").forEach(function (el) {
        el.classList.remove("staged-dragging", "staged-drop-target");
      });
    }

    area.addEventListener("pointerdown", function (e) {
      const handle = e.target && e.target.closest ? e.target.closest(".staged-drag-handle") : null;
      if (!handle) return;
      const idx = parseInt(handle.dataset.dragSidx, 10);
      if (isNaN(idx) || stagedUploads.length < 2) return;
      e.preventDefault();
      dragFrom = idx;
      dragTarget = idx;
      dragCardEl = handle.closest(".step-card");
      if (dragCardEl) dragCardEl.classList.add("staged-dragging");

      function onMove(ev) {
        if (dragFrom < 0) return;
        const under = document.elementFromPoint ? document.elementFromPoint(ev.clientX, ev.clientY) : null;
        const card = under && under.closest ? under.closest("#upload-staged-area .step-card[data-staged-card]") : null;
        area.querySelectorAll(".staged-drop-target").forEach(function (el) { el.classList.remove("staged-drop-target"); });
        if (card) {
          const tIdx = parseInt(card.getAttribute("data-staged-card"), 10);
          if (!isNaN(tIdx)) {
            dragTarget = tIdx;
            if (tIdx !== dragFrom) card.classList.add("staged-drop-target");
          }
        }
      }

      function onEnd() {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onEnd);
        document.removeEventListener("pointercancel", onEnd);
        const f = dragFrom;
        const t = dragTarget;
        dragFrom = -1;
        dragTarget = -1;
        dragCardEl = null;
        clearDragVisuals();
        if (f >= 0 && t >= 0 && f !== t) {
          reorderStagedUploads(f, t);
        }
      }

      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onEnd);
      document.addEventListener("pointercancel", onEnd);
    });
  }

  /**
   * Check whether a chapter title is a generic placeholder that needs AI refinement.
   */
  function isGenericChapterTitle(t) {
    const s = String(t || "").trim();
    if (s.length < 2) return true;
    return /^(?:第\s*\d+\s*[章節回單元]|Ch\.?\s*\d+|Chapter\s*\d+|Part\s*\d+|段落\s*\d+|P\.?\s*\d+(?:\s*[-~～]\s*\d+)?|第\s*\d+\s*[-~～]\s*\d+\s*頁|未命名.*|.*掃描.*)$/i.test(s);
  }

  /**
   * Clean AI-generated chapter title: strip extensions/page garbage, cap at 20 chars.
   */
  function cleanAiChapterTitle(rawTitle, rawText, idx) {
    let s = String(rawTitle || "")
      .replace(/\.(?:pdf|txt|docx?|pptx?|md|epub)\b/gi, "")
      .replace(/[（(]\s*P\.?\s*\d+(?:\s*[-~～]\s*\d+)?\s*[)）]/gi, "")
      .replace(/[\r\n\t]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (isGenericChapterTitle(s)) {
      return typeof deriveFallbackTitle === "function"
        ? deriveFallbackTitle(rawText, idx)
        : ("第 " + (idx + 1) + " 章");
    }
    return s.length > 20 ? s.slice(0, 20).trim() : s;
  }

  /**
   * Build compact per-page table-of-contents digest for background AI splitting.
   */
  function buildPerPageDigestForAiSplit(pageEntries) {
    const totalPages = pageEntries.length;
    const perPageBudget = Math.max(100, Math.min(380, Math.floor(22000 / Math.max(1, totalPages))));
    return pageEntries.map(function (pg) {
      const raw = String(pg.text || "").trim();
      const lines = raw.split(/\r?\n/).map(function (ln) { return ln.trim(); }).filter(Boolean);
      const heading = (lines.find(function (ln) { return ln.length >= 2 && ln.length <= 48 && !/^\d+$/.test(ln); }) || "").slice(0, 48);
      const snippet = raw.replace(/\s+/g, " ").trim().slice(0, perPageBudget);
      return "[PAGE " + pg.pageNum + "] (" + raw.length + "字" + (pg.isScanned ? ",掃描頁" : "") + ")" +
        (heading ? " 標題候選:「" + heading + "」" : "") +
        " | 摘要: " + (snippet || "(純圖／掃描頁)");
    }).join("\n");
  }

  /**
   * Validate AI-returned page ranges strictly (allow at most 1-page gap snapping) and build lossless chapters.
   */
  function validateAndBuildAiSplitChapters(aiChapters, pageEntries) {
    if (!Array.isArray(aiChapters) || aiChapters.length === 0) {
      throw new Error("AI 回傳空章節陣列");
    }
    const firstP = pageEntries[0].pageNum;
    const lastP = pageEntries[pageEntries.length - 1].pageNum;
    let prevEp = -Infinity;
    let prevEndIdx = -1;
    let totalGapPages = 0;
    const ranges = [];

    for (let k = 0; k < aiChapters.length; k++) {
      const item = aiChapters[k] || {};
      const sp = parseInt(item.startPage, 10);
      const ep = parseInt(item.endPage, 10);
      if (isNaN(sp) || isNaN(ep) || sp > ep) {
        throw new Error("AI 回傳無效頁碼區間");
      }
      if (k > 0 && sp <= prevEp) {
        throw new Error("AI 回傳頁碼重疊或反轉");
      }
      if (sp > lastP || ep < firstP) {
        throw new Error("AI 回傳頁碼超出全書範圍");
      }

      let sIdx = pageEntries.findIndex(function (pg) { return pg.pageNum >= sp; });
      if (sIdx === -1) throw new Error("AI 起始頁無法對應原文");
      if (k === 0) {
        totalGapPages += sIdx;
        if (sIdx > 1) throw new Error("AI 遺漏開頭頁面");
        sIdx = 0;
      } else {
        const gap = sIdx - prevEndIdx - 1;
        if (gap > 1) throw new Error("AI 遺漏中間頁面");
        totalGapPages += Math.max(0, gap);
        sIdx = prevEndIdx + 1;
      }

      let eIdx = -1;
      for (let i = pageEntries.length - 1; i >= sIdx; i--) {
        if (pageEntries[i].pageNum <= ep) {
          eIdx = i;
          break;
        }
      }
      if (eIdx === -1 || eIdx < sIdx) {
        throw new Error("AI 結束頁無法對應原文");
      }
      if (k === aiChapters.length - 1) {
        const tailGap = pageEntries.length - 1 - eIdx;
        if (tailGap > 1) throw new Error("AI 遺漏結尾頁面");
        totalGapPages += tailGap;
        eIdx = pageEntries.length - 1;
      }
      if (totalGapPages > 2) {
        throw new Error("AI 遺漏頁數過多");
      }
      prevEp = ep;
      prevEndIdx = eIdx;
      ranges.push({ sIdx: sIdx, eIdx: eIdx, rawTitle: String(item.title || "").trim() });
    }

    return ranges.map(function (r, k) {
      const slice = pageEntries.slice(r.sIdx, r.eIdx + 1);
      const rawText = slice.map(function (pg) {
        return "=== [PAGE " + pg.pageNum + "] ===\n" + pg.text;
      }).join("\n\n").trim();
      return {
        title: cleanAiChapterTitle(r.rawTitle, rawText, k),
        startPage: slice[0].pageNum,
        endPage: slice[slice.length - 1].pageNum,
        rawText: rawText,
        visualPages: slice.filter(function (pg) { return pg.hasVisual && !pg.isScanned; }).map(function (pg) { return pg.pageNum; }),
        scannedPages: slice.filter(function (pg) { return pg.isScanned; }).map(function (pg) { return pg.pageNum; }),
      };
    });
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
      const schema = {
        type: "OBJECT",
        properties: {
          chapters: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                title: { type: "STRING" },
                startPage: { type: "INTEGER" },
                endPage: { type: "INTEGER" },
              },
              required: ["title", "startPage", "endPage"],
            },
          },
        },
        required: ["chapters"],
      };
      const prompt = [
        "你是一位專業的學術教材主編。請閱讀以下從第 " + firstP + " 頁到第 " + lastP + " 頁的逐頁目錄摘要，依語意與主題邊界將全書不遺漏、不重疊地切分為合適的連續章節，並為每章取一個乾淨精煉的標題。",
        "【硬性規則】：",
        "1. 第 1 章 startPage 必須為 " + firstP + "，最後 1 章 endPage 必須為 " + lastP + "，相鄰章節須嚴格遞增連續且不可重疊或遺漏頁面。",
        "2. 章節命名一律使用繁體中文（專有名詞可附英文），精煉乾淨且控制在 20 字以內（例如「Ch.1 酵素動力學與抑制機制」）。",
        "3. 嚴禁包含檔案副檔名（如 .pdf）、頁碼垃圾字或 OCR 亂碼，不可敷衍使用「未命名」「Part 1」。",
        "【教材名稱】：" + (initBook.title || ""),
        "【逐頁目錄摘要（共 " + pageEntries.length + " 頁）】：\n" + digest,
      ].join("\n\n");

      const res = await callGeminiJSON(prompt, schema, null, {
        signal: abortCtrl.signal,
        noInternalRetry: true,
      });
      if (abortCtrl.signal.aborted) { shouldEnqueue = false; return; }

      const builtChapters = validateAndBuildAiSplitChapters(res && res.chapters, pageEntries);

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
        title: item.fileName,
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
    const hasApiKey = !!(state.customApiKey && state.customApiKey.trim());
    const bgAiTasks = [];

    for (let i = 0; i < orderedBooks.length; i++) {
      const b = orderedBooks[i];
      const isPriority = !!b._isPriority;
      const isManualExact = !!(b._exactChapterCount && b._exactChapterCount > 0);
      delete b._isPriority;
      delete b._exactChapterCount;

      const totalBodyChars = (b.chapters || []).reduce(function (acc, c, idx) {
        const ck = chKey(b.id, getChapterIdx(c, idx));
        const cc = chapterCache[ck];
        const raw = cc && cc.rawText ? String(cc.rawText) : "";
        const cleanLen = raw.replace(/===\s*\[PAGE\s+\d+\]\s*===/g, "").replace(/\s+/g, "").length;
        return acc + cleanLen;
      }, 0);

      if (hasApiKey && !isManualExact && totalBodyChars >= 120 && b.chapters.length > 0) {
        const token = "ais_" + Date.now() + "_" + i + "_" + Math.random().toString(36).slice(2, 6);
        b._aiSplitToken = token;
        aiSplittingBookIds.add(String(b.id));
        bgAiTasks.push({ bookId: b.id, isPriority: isPriority, splitToken: token });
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
    if (action === "edit-staged-ch") {
      const sIdx = parseInt(el.dataset.sidx);
      const cIdx = parseInt(el.dataset.cidx);
      if (stagedUploads[sIdx] && stagedUploads[sIdx].chapters[cIdx]) {
        stagedUploads[sIdx].chapters[cIdx].title = el.value;
      }
    } else if (el.classList.contains("fb-note-input")) {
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
    if (activeTab === "cloud" && typeof renderTimeMachineUI === "function") renderTimeMachineUI();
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

  const _busyButtonLocks = Object.create(null);

  async function runWithBusyButton(lockKey, opts, taskFn) {
    opts = opts || {};
    const key = String(lockKey || "default");
    const silent = !!opts.silent;
    if (_busyButtonLocks[key]) {
      if (!silent && opts.busyToast) showToast(opts.busyToast);
      return { ok: false, busy: true };
    }
    _busyButtonLocks[key] = true;
    let btn = opts.btn || null;
    if (!btn && opts.selector && typeof document !== "undefined" && document.querySelector) {
      btn = document.querySelector(opts.selector);
    }
    const manageBtn = !!(btn && !silent);
    const origText = manageBtn ? btn.textContent : "";
    const origOpacity = manageBtn && btn.style ? btn.style.opacity : "";
    const startedAt = Date.now();
    let label = opts.busyLabel || "處理中...";
    let timer = null;
    const paint = function () {
      if (!manageBtn) return;
      const sec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      btn.textContent = opts.showSeconds === false ? label : (label + " " + sec + "s");
    };
    if (manageBtn) {
      btn.disabled = true;
      if (btn.style) btn.style.opacity = "0.6";
      paint();
      if (opts.showSeconds !== false) {
        timer = setInterval(paint, 1000);
      }
    }
    const ctrl = {
      setLabel: function (nextLabel) {
        if (nextLabel) {
          label = nextLabel;
          paint();
        }
      }
    };
    try {
      return await taskFn(ctrl);
    } finally {
      if (timer) clearInterval(timer);
      if (manageBtn) {
        btn.disabled = false;
        if (btn.style) btn.style.opacity = origOpacity || "";
        if (!opts.preserveTextOnFinish) btn.textContent = origText;
      }
      delete _busyButtonLocks[key];
    }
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

  function copySyncPackage() {
    const url =
      DriveSync.cfg.url ||
      (document.getElementById("drive-url-input") &&
        document.getElementById("drive-url-input").value.trim()) ||
      "";
    const secret =
      DriveSync.cfg.secret ||
      (document.getElementById("drive-secret-input") &&
        document.getElementById("drive-secret-input").value.trim()) ||
      "xstudy-2026-secret";
    const folder =
      DriveSync.cfg.folderName ||
      (document.getElementById("drive-folder-input") &&
        document.getElementById("drive-folder-input").value.trim()) ||
      "X-Study_推學教材庫";
    if (!url) {
      showToast("請先在下方填入 Web App 網址並連線後再複製連線包");
      return;
    }
    const payload = JSON.stringify({ u: url, s: secret, f: folder });
    const pkgStr = "XSTUDY_SYNC:" + btoa(unescape(encodeURIComponent(payload)));
    copyText(pkgStr);
    showToast("已複製一鍵連線包！換裝置直接貼上即可 3 秒同步");
  }

  function pasteSyncPackage() {
    openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800;">貼上連線包快速還原</div>',
        '<div style="font-size:12.5px; color:var(--text-muted); line-height:1.6;">請貼上從其他裝置複製的連線包（<code>XSTUDY_SYNC:...</code>）或直接貼上 Web App 網址：</div>',
        '<textarea id="dlg-sync-pkg-input" class="input-box" style="min-height:90px; font-size:12px; font-family:monospace; resize:none;" placeholder="在此貼上 XSTUDY_SYNC:... 或 https://script.google.com/macros/s/.../exec"></textarea>',
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-emerald" data-action="confirm-restore-package" type="button">還原並拉取雲端</button>',
        "</div>",
      ].join(""),
    );
  }

  async function handleConfirmRestorePackage(btn) {
    const input = document.getElementById("dlg-sync-pkg-input");
    const raw = (input && input.value.trim()) || "";
    if (!raw) {
      showToast("請輸入連線包字串或 Web App 網址");
      return;
    }
    let u = "",
      s = "xstudy-2026-secret",
      f = "X-Study_推學教材庫";
    if (raw.startsWith("XSTUDY_SYNC:")) {
      try {
        const decoded = decodeURIComponent(escape(atob(raw.slice(12))));
        const obj = JSON.parse(decoded);
        u = obj.u || "";
        s = obj.s || s;
        f = obj.f || f;
      } catch (e) {
        showToast("連線包格式錯誤，無法解析");
        return;
      }
    } else if (raw.startsWith("https://script.google.com/")) {
      u = raw;
    } else {
      showToast("未識別的連線包格式");
      return;
    }

    const check = validateGasUrl(u);
    if (!check.ok) {
      showToast("" + check.reason.replace(/<[^>]+>/g, ""));
      return;
    }

    if (!isGDriveLoggedIn()) {
      showToast("請先登入 Google 帳號，再進行連線還原");
      return { ok: false, authRequired: true };
    }
    if (drivePullInFlight || drivePushInFlight || DriveSync.inFlight) {
      showToast("雲端同步進行中，請稍候...");
      return { ok: false, busy: true };
    }
    return runWithBusyButton("confirm-restore-package", {
      btn: btn,
      selector: '[data-action="confirm-restore-package"]',
      busyLabel: "還原拉取中...",
      busyToast: "正在還原連線並拉取雲端，請稍候..."
    }, async function () {
      drivePullInFlight = true;
      const prevCfg = Object.assign({}, DriveSync.cfg);
      DriveSync.cfg.url = u;
      DriveSync.cfg.secret = s;
      DriveSync.cfg.folderName = f;
      localStorage.setItem("gasUrl", u);
      localStorage.setItem("gasSecret", s);
      localStorage.setItem("gasFolder", f);
      closeCustomDialog();
      showToast("正在連線並拉取雲端教材庫...");
      try {
        const full = await DriveSync.call("load_all", { force: true });
        const remoteIdx = full && full.index;
        if (remoteIdx) {
          const localVerNum = getSyncAppVerNum();
          const remoteVerNum = Number(remoteIdx.lastWriterAppVerNum || 0);
          const remoteSchema = Number(remoteIdx.schemaVersion || 0);
          if ((remoteVerNum && remoteVerNum > localVerNum) || remoteSchema > 6) {
            DriveSync.cloudVersionBlocked = true;
            DriveSync.setStatus("local");
            showToast("雲端資料由較新版本寫入，已鎖定上傳以防覆蓋，請重新整理網頁更新");
            return { ok: false, versionBlocked: true };
          }
        }
        DriveSync.cfg.connected = true;
        await PersistentDB.setKV("drive_config", DriveSync.cfg);
        updateCloudSettingsUI();
        if (full && (full.index || full.books)) {
          const applyRes = await applyRestoredPayload(full.index, full.books, full.legacyChapters, {
            source: "manual-pull",
            snapshotReason: "還原連線包前自動備份",
            partialFailure: !!(full && full.partialFailure)
          });
          if (applyRes && applyRes.aborted) {
            DriveSync.hydrated = false;
            DriveSync.setStatus("local");
            return { ok: false, aborted: true };
          }
          if (full && full.partialFailure) {
            DriveSync.hydrated = false;
            DriveSync.setStatus("local");
            showToast("部分教材下載未完成，已保留待重試狀態");
            return { ok: false, partialFailure: true };
          }
          const remoteRev = Number((full.index && full.index.syncRev) || 0);
          if (remoteRev > 0) DriveSync.setLocalBaseRev(remoteRev);
          DriveSync.hydrated = true;
          DriveSync.setStatus("synced");
          showToast("雲端連線與資料還原成功！已同步所有教材與進度");
        } else {
          DriveSync.hydrated = true;
          DriveSync.setStatus("synced");
          showToast("已成功連線至雲端硬碟！");
        }
        return { ok: true };
      } catch (err) {
        DriveSync.cfg = prevCfg;
        DriveSync.setStatus("local");
        showToast("連線或拉取失敗：" + err.message);
        return { ok: false, error: err && err.message };
      } finally {
        drivePullInFlight = false;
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
          return;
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
    } finally {
      drivePullInFlight = false;
    }
    });
  }

  let _lastAutoPullTime = 0;

  function openLightbox(postId, imgGuide, fallbackSrc, triggerBtn, pageNum) {
    let p = null;
    const posts = getPostsForCurrentBook();
    if (posts && posts.length > 0) {
      p = posts.find(function (x) {
        return x.id === postId;
      });
    }
    if (!p && typeof chapterCache === "object" && chapterCache !== null) {
      const chKeys = Object.keys(chapterCache);
      for (let i = 0; i < chKeys.length; i++) {
        const cachedCh = chapterCache[chKeys[i]];
        if (cachedCh && Array.isArray(cachedCh.posts)) {
          const found = cachedCh.posts.find(function (x) {
            return x.id === postId;
          });
          if (found) {
            p = found;
            break;
          }
        }
      }
    }
    const imgUrl = (p && getPostImage(p, pageNum)) || fallbackSrc || "";
    if (!imgUrl) return;

    if (p) {
      currentLightboxPostId = p.id;
    } else {
      currentLightboxPostId = postId || "";
    }

    const img = document.getElementById("lb-img");
    const stage = document.querySelector(".lightbox-stage");

    if (stage) {
      stage._lb = { scale: 1, tx: 0, ty: 0 };
    }

    if (img) {
      img.src = imgUrl;
      img.draggable = false;
      img.style.width = "100%";
      img.style.transition = "none";
      img.style.transform = "translate3d(0px, 0px, 0) scale(1)";
      img.style.opacity = "1";
      img.style.cursor = "";
    }

    if (stage) {
      stage.scrollTop = 0;
      stage.scrollLeft = 0;
      stage.style.alignItems = "center";
      stage.style.justifyContent = "center";

      if (!stage._v118Bound && img) {
        let lastTapTime = 0;
        let lastTapX = 0;
        let lastTapY = 0;
        let downX = 0;
        let downY = 0;
        let downTime = 0;
        let startX = 0;
        let startY = 0;
        let startTx = 0;
        let startTy = 0;
        let startDist = 0;
        let startScale = 1;
        let startMidX = 0;
        let startMidY = 0;
        let moved = false;
        let isSwipingClose = false;
        let lastDx = 0;
        let lastTouchEndTime = 0;
        let mode = "none";

        function clampPan() {
          const maxX = Math.max(0, (img.offsetWidth * stage._lb.scale - stage.clientWidth) / 2);
          const maxY = Math.max(0, (img.offsetHeight * stage._lb.scale - stage.clientHeight) / 2);
          stage._lb.tx = Math.max(-maxX, Math.min(maxX, stage._lb.tx));
          stage._lb.ty = Math.max(-maxY, Math.min(maxY, stage._lb.ty));
        }

        function applyImgTransform(animate) {
          img.style.transition = animate ? "transform 0.2s ease, opacity 0.2s ease" : "none";
          img.style.transform = "translate3d(" + stage._lb.tx + "px, " + stage._lb.ty + "px, 0) scale(" + stage._lb.scale + ")";
        }

        stage.addEventListener("touchstart", function (e) {
          if (e.touches.length >= 2) {
            mode = "pinch";
            const t1 = e.touches[0];
            const t2 = e.touches[1];
            startDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY) || 1;
            startScale = stage._lb.scale;
            startTx = stage._lb.tx;
            startTy = stage._lb.ty;
            startMidX = (t1.clientX + t2.clientX) / 2;
            startMidY = (t1.clientY + t2.clientY) / 2;
            lastTapTime = 0;
            isSwipingClose = false;
          } else if (e.touches.length === 1) {
            const t = e.touches[0];
            downX = t.clientX;
            downY = t.clientY;
            downTime = Date.now();
            startTx = stage._lb.tx;
            startTy = stage._lb.ty;
            moved = false;
            isSwipingClose = false;
            lastDx = 0;
            mode = stage._lb.scale > 1.02 ? "pan" : "swipe";
          }
        }, { passive: false });

        stage.addEventListener("touchmove", function (e) {
          e.preventDefault();
          if (e.touches.length >= 2) {
            if (mode !== "pinch") {
              mode = "pinch";
              const t1 = e.touches[0];
              const t2 = e.touches[1];
              startDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY) || 1;
              startScale = stage._lb.scale;
              startTx = stage._lb.tx;
              startTy = stage._lb.ty;
              startMidX = (t1.clientX + t2.clientX) / 2;
              startMidY = (t1.clientY + t2.clientY) / 2;
            } else {
              const t1 = e.touches[0];
              const t2 = e.touches[1];
              const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
              const midX = (t1.clientX + t2.clientX) / 2;
              const midY = (t1.clientY + t2.clientY) / 2;
              stage._lb.scale = Math.max(1, Math.min(10, startScale * (dist / startDist)));
              if (stage._lb.scale <= 1.02) {
                stage._lb.scale = 1;
                stage._lb.tx = 0;
                stage._lb.ty = 0;
              } else {
                stage._lb.tx = startTx + (midX - startMidX);
                stage._lb.ty = startTy + (midY - startMidY);
                clampPan();
              }
              applyImgTransform(false);
            }
          } else if (e.touches.length === 1 && mode !== "pinch") {
            const t = e.touches[0];
            const dx = t.clientX - downX;
            const dy = t.clientY - downY;
            lastDx = dx;
            if (Math.hypot(dx, dy) > 10) {
              moved = true;
            }
            if (mode === "pan") {
              stage._lb.tx = startTx + dx;
              stage._lb.ty = startTy + dy;
              clampPan();
              applyImgTransform(false);
            } else if (mode === "swipe") {
              if (Math.abs(dx) > Math.abs(dy) * 1.25 && Math.abs(dx) > 14) {
                isSwipingClose = true;
              }
              if (isSwipingClose) {
                img.style.transition = "none";
                img.style.transform = "translate3d(" + dx + "px, 0px, 0) scale(1)";
                const absDx = Math.abs(dx);
                const op = Math.max(0.3, 1 - (absDx / (stage.clientWidth || 400)) * 0.7);
                img.style.opacity = op;
              }
            }
          }
        }, { passive: false });

        stage.addEventListener("touchend", function (e) {
          lastTouchEndTime = Date.now();
          if (e.touches.length > 0) {
            mode = "none";
            return;
          }
          if (mode === "pinch") {
            if (stage._lb.scale < 1.06) {
              stage._lb.scale = 1;
              stage._lb.tx = 0;
              stage._lb.ty = 0;
              applyImgTransform(true);
            }
          } else if (isSwipingClose) {
            const dt = Math.max(Date.now() - downTime, 1);
            if (Math.abs(lastDx) >= 110 || (Math.abs(lastDx) >= 58 && Math.abs(lastDx) / dt >= 0.48)) {
              const dir = lastDx > 0 ? 1 : -1;
              img.style.transition = "transform 0.18s ease, opacity 0.18s ease";
              img.style.transform = "translate3d(" + (dir * (stage.clientWidth || 400)) + "px, 0px, 0) scale(1)";
              img.style.opacity = "0";
              setTimeout(function () {
                closeModal("lightbox-modal");
                stage._lb = { scale: 1, tx: 0, ty: 0 };
                img.style.transform = "";
                img.style.opacity = "1";
                img.style.transition = "";
              }, 180);
            } else {
              applyImgTransform(true);
              img.style.opacity = "1";
            }
          } else if (!moved && mode !== "none") {
            if (e.target === stage) {
              closeModal("lightbox-modal");
            } else {
              const t = e.changedTouches[0] || e.touches[0];
              const cx = t ? t.clientX : downX;
              const cy = t ? t.clientY : downY;
              const now = Date.now();
              const dt = now - lastTapTime;
              const dist = Math.hypot(cx - lastTapX, cy - lastTapY);
              if (dt >= 40 && dt <= 380 && dist < 48) {
                e.preventDefault();
                lastTapTime = 0;
                closeModal("lightbox-modal");
              } else {
                lastTapTime = now;
                lastTapX = cx;
                lastTapY = cy;
              }
            }
          }
          mode = "none";
        }, { passive: false });

        stage.addEventListener("touchcancel", function (e) {
          lastTouchEndTime = Date.now();
          mode = "none";
          applyImgTransform(true);
          img.style.opacity = "1";
        }, { passive: false });

        stage.addEventListener("wheel", function (e) {
          e.preventDefault();
          const factor = e.ctrlKey ? (1 - e.deltaY * 0.01) : (e.deltaY < 0 ? 1.15 : 0.88);
          const oldScale = stage._lb.scale;
          let newScale = Math.max(1, Math.min(10, oldScale * factor));
          if (newScale <= 1.02) {
            newScale = 1;
            stage._lb.tx = 0;
            stage._lb.ty = 0;
          } else {
            stage._lb.scale = newScale;
            clampPan();
          }
          stage._lb.scale = newScale;
          img.style.cursor = stage._lb.scale > 1.02 ? "grab" : "";
          applyImgTransform(false);
        }, { passive: false });

        let mousePanning = false;
        let mouseMoved = false;
        let mouseDownX = 0;
        let mouseDownY = 0;
        let mouseStartTx = 0;
        let mouseStartTy = 0;
        let suppressStageClick = false;

        img.addEventListener("dragstart", function (e) {
          e.preventDefault();
        });

        stage.addEventListener("mousedown", function (e) {
          suppressStageClick = false;
          if (e.button !== 0) return;
          if (Date.now() - lastTouchEndTime < 450) return;
          if (stage._lb.scale <= 1.02) return;
          if (e.target !== img && e.target !== stage) return;
          e.preventDefault();
          mousePanning = true;
          mouseMoved = false;
          mouseDownX = e.clientX;
          mouseDownY = e.clientY;
          mouseStartTx = stage._lb.tx;
          mouseStartTy = stage._lb.ty;
          img.style.cursor = "grabbing";
        });

        window.addEventListener("mousemove", function (e) {
          if (!mousePanning) return;
          const dx = e.clientX - mouseDownX;
          const dy = e.clientY - mouseDownY;
          if (Math.hypot(dx, dy) > 4) mouseMoved = true;
          stage._lb.tx = mouseStartTx + dx;
          stage._lb.ty = mouseStartTy + dy;
          clampPan();
          applyImgTransform(false);
        });

        function endMousePan() {
          if (!mousePanning) return;
          mousePanning = false;
          img.style.cursor = stage._lb.scale > 1.02 ? "grab" : "";
          if (mouseMoved) suppressStageClick = true;
        }
        window.addEventListener("mouseup", endMousePan);
        window.addEventListener("blur", endMousePan);

        img.addEventListener("dblclick", function (e) {
          e.preventDefault();
          closeModal("lightbox-modal");
        });

        stage.addEventListener("click", function (e) {
          if (suppressStageClick) {
            suppressStageClick = false;
            return;
          }
          if (Date.now() - lastTouchEndTime < 450) return;
          if (e.target === stage) {
            closeModal("lightbox-modal");
          }
        });

        stage._v118Bound = true;
      }
    }

    const guideHandle = document.getElementById("lb-guide-handle");
    const guidePanel = document.getElementById("lightbox-guide-panel");
    const guideEl = document.getElementById("lightbox-img-guide");

    if (guidePanel) {
      guidePanel.classList.remove("collapsed");
    }

    let captionText = (p && p.imageCaption) || "";
    if (!captionText && triggerBtn) {
      const mediaCard = triggerBtn.closest(".media-card");
      const mediaCapEl = mediaCard && mediaCard.querySelector(".media-caption");
      if (mediaCapEl) captionText = mediaCapEl.textContent.trim();
    }
    const cleanCaption = String(captionText || "").trim();

    const topBar = document.querySelector(".lightbox-top");
    if (topBar) {
      if (cleanCaption) {
        topBar.style.display = "flex";
        const cap = document.getElementById("lb-caption");
        if (cap) cap.innerHTML = renderHighlightText(cleanCaption);
      } else {
        topBar.style.display = "none";
        const cap = document.getElementById("lb-caption");
        if (cap) cap.innerHTML = "";
      }
    }

    const activeGuide = imgGuide || (p ? splitImgGuide(p.text).guide : "");
    const cleanGuide = String(activeGuide || "").replace(/^\s*(?:🖼️\s*)?(?:這張原文怎麼看\s*[:：]?\s*)/, "").trim();
    if (guidePanel && guideEl) {
      if (cleanGuide) {
        guideEl.innerHTML = renderHighlightText(cleanGuide);
        guidePanel.style.display = "";
      } else {
        guideEl.innerHTML = "";
        guidePanel.style.display = "none";
      }
    }

    if (guideHandle && guidePanel && !guideHandle._v118Bound) {
      let startY = 0;
      let startX = 0;
      let pDown = false;
      let pMoved = false;

      guideHandle.addEventListener("pointerdown", function (e) {
        e.stopPropagation();
        startY = e.clientY;
        startX = e.clientX;
        pDown = true;
        pMoved = false;
        try { guideHandle.setPointerCapture(e.pointerId); } catch (err) {}
      });

      guideHandle.addEventListener("pointermove", function (e) {
        if (!pDown) return;
        e.stopPropagation();
        const dy = e.clientY - startY;
        const dx = e.clientX - startX;
        if (Math.hypot(dx, dy) > 8) {
          pMoved = true;
        }
      });

      const handlePointerEnd = function (e) {
        if (!pDown) return;
        e.stopPropagation();
        pDown = false;
        const dy = e.clientY - startY;
        const dx = e.clientX - startX;
        try { guideHandle.releasePointerCapture(e.pointerId); } catch (err) {}

        if (!pMoved || Math.hypot(dx, dy) <= 8) {
          guidePanel.classList.toggle("collapsed");
        } else if (dy > 20) {
          guidePanel.classList.add("collapsed");
        } else if (dy < -20) {
          guidePanel.classList.remove("collapsed");
        }
      };

      guideHandle.addEventListener("pointerup", handlePointerEnd);
      guideHandle.addEventListener("pointercancel", handlePointerEnd);
      guideHandle._v118Bound = true;
    }

    openModal("lightbox-modal");
  }

  function toggleLightboxGuide() {
    const guideEl = document.getElementById("lightbox-img-guide");
    if (!guideEl) return;
    const isHidden = guideEl.style.display === "none";
    guideEl.style.display = isHidden ? "block" : "none";
  }

  function openQuizModal(postId) {
    let post = getPostsForCurrentBook().find(function (p) {
      return p.id === postId;
    });
    if (!post) {
      post = findPostMeta(postId);
    }
    if (!post || !Array.isArray(post.quizzes) || !post.quizzes.length) {
      showToast("此重點尚未包含測驗題目");
      return;
    }
    const body = document.getElementById("quiz-modal-body");
    if (!body) return;

    const qr = state.quizResults && state.quizResults[post.id];

    const html = post.quizzes
      .map(function (qz, qi) {
        const prevOi = qr && qr.answers && qr.answers[String(qi)] !== undefined ? Number(qr.answers[String(qi)]) : NaN;
        const hasAns = !isNaN(prevOi);
        const ans = parseAnswerIndex(qz.ans);

        return [
          '<div class="quiz-question-item" style="margin-bottom:20px;">',
          '  <div class="quiz-q-text">Q' +
            (qi + 1) +
            ". " +
            renderHighlightText(
              state.maskKeywords
                ? renderMaskedKeywords(qz.q)
                : qz.q
            ) +
            "</div>",
          '  <div style="display:flex; flex-direction:column; gap:8px;">',
          qz.opts
            .map(function (opt, oi) {
              const isOptCorrect = (oi === ans);
              const isOptPrev = (oi === prevOi);
              let optClass = "quiz-opt-btn";
              let btnDisabled = "";
              if (hasAns) {
                btnDisabled = " disabled";
                if (isOptCorrect) {
                  optClass += " correct";
                } else if (isOptPrev) {
                  optClass += " wrong";
                } else {
                  optClass += " answered";
                }
              }
              return (
                '<button class="' + optClass + '" data-action="quiz-answer" data-post-id="' +
                escapeHtml(post.id) +
                '" data-qi="' +
                qi +
                '" data-oi="' +
                oi +
                '" data-ans="' +
                qz.ans +
                '" type="button"' + btnDisabled + '>' +
                '<span class="opt-label">' + String.fromCharCode(65 + oi) + '.</span>' +
                '<span class="opt-text">' + renderHighlightText(opt) + '</span>' +
                "</button>"
              );
            })
            .join(""),
          "  </div>",
          '  <div id="quiz-exp-' +
            escapeHtml(post.id) +
            "-" +
            qi +
            '" class="quiz-exp-box' + (hasAns ? '' : ' hidden') + '" style="margin-top:12px;">',
          "    <b>解析：</b>" + renderHighlightText(qz.exp || "無特別解析"),
          "  </div>",
          "</div>",
        ].join("");
      })
      .join("");

    body.innerHTML = html;
    openModal("quiz-modal");
  }

  function parseAnswerIndex(ansRaw) {
    let ans = parseInt(ansRaw, 10);
    if (isNaN(ans) && typeof ansRaw === "string" && ansRaw.length > 0) {
      const upper = ansRaw.trim().toUpperCase();
      if (upper === "A") ans = 0;
      else if (upper === "B") ans = 1;
      else if (upper === "C") ans = 2;
      else if (upper === "D") ans = 3;
      else if (upper === "E") ans = 4;
    }
    return isNaN(ans) ? 0 : ans;
  }

  function handleQuizAnswer(postId, qi, oi, btn) {
    if (btn && btn.disabled) return;
    const container = btn.closest(".quiz-question-item") || btn.closest(".step-card") || btn.closest("#quiz-modal-body") || btn.closest(".modal-box");
    if (!container) return;
    const qzBtns = container.querySelectorAll("[data-action='quiz-answer']");
    qzBtns.forEach(function (b) {
      b.disabled = true;
      b.style.background = "";
      b.style.borderColor = "";
      b.style.color = "";
      b.style.fontWeight = "";
    });

    const ans = parseAnswerIndex(btn.dataset.ans);
    const isCorrect = oi === ans;

    qzBtns.forEach(function (b) {
      b.classList.add("answered");
      const bOi = parseInt(b.dataset.oi, 10);
      if (bOi === ans) {
        b.classList.remove("answered");
        b.classList.add("correct");
      }
    });

    if (!isCorrect) {
      btn.classList.remove("answered");
      btn.classList.add("wrong");
    } else {
      btn.classList.remove("answered");
      btn.classList.add("correct");
    }

    const expEl = document.getElementById("quiz-exp-" + postId + "-" + qi);
    if (expEl) expEl.classList.remove("hidden");

    recordQuizAnswer(postId, isCorrect, qi, oi);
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
    const tag = document.getElementById("reels-general-tag");
    const box = document.getElementById("reels-general-status-box");
    const modalBox = document.getElementById("reels-current-status-box");
    const modeLabel =
      state.pushMode === "gate"
        ? "強制鎖定"
        : state.pushMode === "off"
          ? "僅留言區"
          : "穿插推題";
    const desc =
      state.pushMode === "gate"
        ? "時間軸每滑過 <b>" +
          state.pushFreq +
          " 篇</b>推文，將強制彈出全螢幕測驗，答對解鎖才可繼續瀏覽！"
        : state.pushMode === "off"
          ? "目前為純淨閱讀模式，時間軸不自動插播測驗，想刷題請點推文下方測驗按鈕。"
          : "時間軸每滑過 <b>" +
            state.pushFreq +
            " 篇</b>推文，在資訊流中自動穿插一張 <b>隨堂測驗卡</b>，直接秒答！";

    if (tag) tag.textContent = modeLabel + " · 每 " + state.pushFreq + " 篇";
    if (box) box.innerHTML = "<b>目前生效規則：</b>" + desc;
    if (modalBox) modalBox.innerHTML = "<b>目前生效規則：</b>" + desc;
    updateHeader();
  }

  function setPushMode(mode) {
    state.pushMode = mode;
    persistIndexOnly();
    updateReelsModalUI();
    renderFeed(true);
    showToast(
      "已切換推題模式為：" +
        (mode === "gate"
          ? "強制鎖定"
          : mode === "off"
            ? "僅留言區"
            : "Reels 穿插推題"),
    );
  }

  function setPushFreq(freq) {
    state.pushFreq = freq;
    persistIndexOnly();
    updateReelsModalUI();
    showToast("推題頻率已設定為：每 " + freq + " 篇");
  }

  function handleReelsAnswer(btn) {
    if (btn && btn.disabled) return;
    const card = btn.closest(".reels-card");
    if (!card) return;
    const btns = card.querySelectorAll("[data-action='reels-answer']");
    btns.forEach(function (b) {
      b.disabled = true;
      b.style.background = "";
      b.style.borderColor = "";
      b.style.color = "";
      b.style.fontWeight = "";
    });

    const oi = parseInt(btn.dataset.oi, 10);
    const ans = parseAnswerIndex(btn.dataset.ans);
    const postId = btn.dataset.postId;
    const exp = btn.dataset.exp || "無特別解析";
    const isCorrect = oi === ans;

    btns.forEach(function (b) {
      b.classList.add("answered");
      const bOi = parseInt(b.dataset.oi, 10);
      if (bOi === ans) {
        b.classList.remove("answered");
        b.classList.add("correct");
      }
    });

    if (!isCorrect) {
      btn.classList.remove("answered");
      btn.classList.add("wrong");
    } else {
      btn.classList.remove("answered");
      btn.classList.add("correct");
    }

    const expEl = card.querySelector(".reels-exp");
    if (expEl) {
      expEl.innerHTML = "<b>解析：</b>" + renderHighlightText(exp);
      expEl.classList.remove("hidden");
    }
    recordQuizAnswer(postId, isCorrect, 0, oi);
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
    const apiKey = (state && state.customApiKey) || localStorage.getItem("xstudy_gemini_api_key") || "";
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
    const errorLogs = (window._xstudyLogs || []).filter(function (l) {
      return l.type === "error" || l.type === "unhandledrejection" || l.type === "console.error";
    });
    const errCount = errorLogs.length;
    if (errCount === 0) {
      addResult("④ 近期錯誤紀錄", true, "無未處理錯誤");
    } else {
      addResult("④ 近期錯誤紀錄", false, `發現 ${errCount} 筆錯誤，建議複製除錯報告`);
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
      if (typeof stopAllGeneration === "function") stopAllGeneration();
      if (typeof abortActiveResplit === "function") abortActiveResplit();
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
            k === "gasFolder")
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
    } catch (e) {}
    showToast("本機快取已清空，正在重整...");
    setTimeout(function () {
      window.location.reload();
    }, 600);
  }

  function startRandomQuiz() {
    const posts = getPostsForCurrentBook().filter(function (p) {
      return Array.isArray(p.quizzes) && p.quizzes.length;
    });
    if (!posts.length) {
      showToast("目前教材無可測驗題目，請切換其他章節或教材");
      return;
    }
    const lucky = posts[Math.floor(Math.random() * posts.length)];
    openQuizModal(lucky.id);
  }

  function startSmartFillerQuiz() {
    const curBook = getCurrentBook();
    const curChIdx = state.selectedChapterIdx;
    let candidates = [];

    function getQuizPostsFromChapter(posts) {
      if (!Array.isArray(posts)) return [];
      return posts.filter(function (p) { return Array.isArray(p.quizzes) && p.quizzes.length > 0; });
    }

    // 分層 1：目前章節未通關
    if (curBook && curBook.chapters) {
      const kCur = chKey(curBook.id, curChIdx);
      const cCur = chapterCache[kCur];
      if (cCur && cCur.posts) {
        getQuizPostsFromChapter(cCur.posts).forEach(function (p) {
          const qr = state.quizResults && state.quizResults[p.id];
          if (!qr || !qr.passed) candidates.push({ p: p });
        });
      }
    }

    // 分層 2：若為 0，收集本書其他已載入章節未通關
    if (candidates.length === 0 && curBook && curBook.chapters) {
      curBook.chapters.forEach(function (ch, idx) {
        if (idx === curChIdx) return;
        const k = chKey(curBook.id, idx);
        const c = chapterCache[k];
        if (c && c.posts) {
          getQuizPostsFromChapter(c.posts).forEach(function (p) {
            const qr = state.quizResults && state.quizResults[p.id];
            if (!qr || !qr.passed) candidates.push({ p: p });
          });
        }
      });
    }

    // 分層 3：若仍為 0，收集其他教材未通關
    if (candidates.length === 0 && state.books) {
      state.books.forEach(function (b) {
        if (curBook && String(b.id) === String(curBook.id)) return;
        if (!b.chapters) return;
        b.chapters.forEach(function (ch, idx) {
          const k = chKey(b.id, idx);
          const c = chapterCache[k];
          if (c && c.posts) {
            getQuizPostsFromChapter(c.posts).forEach(function (p) {
              const qr = state.quizResults && state.quizResults[p.id];
              if (!qr || !qr.passed) candidates.push({ p: p });
            });
          }
        });
      });
    }

    // 分層 4：若仍為 0，退回全站任意有題貼文
    if (candidates.length === 0) {
      Object.keys(chapterCache).forEach(function (k) {
        const c = chapterCache[k];
        if (c && c.posts) {
          getQuizPostsFromChapter(c.posts).forEach(function (p) {
            candidates.push({ p: p });
          });
        }
      });
    }

    if (candidates.length === 0) {
      showToast("目前尚無可測驗題目，請等待生成完成");
      return;
    }

    const lucky = candidates[Math.floor(Math.random() * candidates.length)].p;
    openQuizModal(lucky.id);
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
        const tempDiv = document.createElement("div");
        tempDiv.innerHTML = buildRoundDividerHTML(renderedRounds, book);
        const newDivider = tempDiv.firstElementChild;
        if (newDivider) {
          roundDiv.replaceWith(newDivider);
        }
      }
    }
    renderLibraryView();
    renderChapterBar();
    updateHeader();

    const qBar = document.getElementById("queue-bar");
    const qStatus = document.getElementById("queue-status-text");
    const resplitActive = window.__activeResplitTask || null;
    const totalInQueue = genQueue.length + (activeGenTask ? 1 : 0) + (resplitActive ? 1 : 0) + aiSplittingBookIds.size;
    const qTabBadge = document.getElementById("stab-queue-badge");
    if (qTabBadge) {
      qTabBadge.textContent = String(totalInQueue);
      qTabBadge.style.display = totalInQueue > 0 ? "inline-flex" : "none";
    }
    if (qBar) {
      if (totalInQueue > 0) {
        if (!isQueueBarCollapsed) qBar.classList.remove("hidden");
        if (qStatus && (!qStatus.textContent || !qStatus.textContent.includes("秒後第"))) {
          if (resplitActive) {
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
      const _hasKey = !!(state.customApiKey && state.customApiKey.trim());
      const _onlyRawCache = !!(_hasKey && cache && Array.isArray(cache.posts) && cache.posts.length > 0 && cache.posts.every(function (p) { return p && p.handle === "@textbook"; }));
      const cacheHasPosts = !!(cache && Array.isArray(cache.posts) && cache.posts.length > 0 && !_onlyRawCache);
      const metaHasPosts = !cache && Number(ch.postCount || 0) > 0;
      const hasPosts = !opts.force && (cacheHasPosts || metaHasPosts);
      const isActive = activeGenTask && String(activeGenTask.bookId) === String(b.id) && Number(activeGenTask.chapterIdx) === actualChIdx;
      const existIdx = genQueue.findIndex(function (item) { return String(item.bookId) === String(b.id) && Number(item.chapterIdx) === actualChIdx; });

      if (hasPosts || isActive) return;

      const taskDensity = opts.density ? normalizeGenDensity(opts.density) : undefined;
      if (existIdx >= 0) {
        if (taskDensity) genQueue[existIdx].density = taskDensity;
        if (opts.priority) {
          const item = genQueue.splice(existIdx, 1)[0];
          prioritized.push(item);
        }
      } else {
        const qItem = { bookId: b.id, chapterIdx: actualChIdx };
        if (taskDensity) qItem.density = taskDensity;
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

  async function auditChapterCoverage(bookId, chIdx, btn) {
    const numIdx = Number(chIdx);
    const book = (state.books || []).find(function (b) { return String(b.id) === String(bookId); });
    if (!book || isNaN(numIdx)) return null;
    const ch = findChapterByIdx(book, numIdx);
    if (!ch) return null;
    return runWithBusyButton(
      "audit-cov-" + book.id + "-" + numIdx,
      {
        btn: btn,
        busyLabel: "體檢中...",
        busyToast: "正在附圖核對本章覆蓋率，請稍候...",
      },
      async function () {
        const apiKey = (state.customApiKey || localStorage.getItem("xstudy_gemini_api_key") || "").trim();
        if (!apiKey) {
          showToast("請先至設定填入 Gemini API Key 再進行覆蓋率體檢");
          return null;
        }
        await ensureChapter(book.id, numIdx);
        const k = chKey(book.id, numIdx);
        const data = chapterCache[k];
        if (!data || !Array.isArray(data.posts) || data.posts.length === 0) {
          showToast("本章尚未生成貼文，無法進行覆蓋率體檢");
          return null;
        }
        const rawText = stripTocLines(
          String(data.rawText || "").replace(/^=== \[PAGE (\d+)\] ===/gm, "\n[第$1頁]\n")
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
            } catch (e) {}
            return compUrl ? { label: "【教材原文 P." + p + " 頁面圖片】", dataUrl: compUrl } : null;
          }));
          compressed.forEach(function (it) { if (it) imageParts.push(it); });
        }

        const auditSchema = {
          type: "OBJECT",
          properties: {
            coveragePercent: { type: "INTEGER" },
            summary: { type: "STRING" },
            missingDetails: {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  page: { type: "STRING" },
                  topic: { type: "STRING" },
                  detail: { type: "STRING" }
                },
                required: ["topic", "detail"]
              }
            }
          },
          required: ["coveragePercent", "summary", "missingDetails"]
        };

        const title = ch.title || ("第 " + (numIdx + 1) + " 章");
        const auditPrompt = [
          "你是一位嚴謹但務實的醫科／理工教材品管審查員。",
          "請比對下方「教材章節原文（含隨附頁圖）」與「已生成貼文（含延伸留言 threads）」，重點找出有哪些**實質重要細節沒有講到**（例如漏掉的概念、機制步驟、關鍵數值／配比、例外條件、圖表關鍵標註或限定詞）。",
          "注意：若細節已完整寫在主文或延伸留言 threads 中，皆視為「已涵蓋」，不可誤報為遺漏；單純略過的寒暄與重複故事鋪陳也不算遺漏。",
          "【章節名稱】：" + title,
          "【使用密度】：" + (ch.genDensity || data.genDensity || "未記錄"),
          candidatePages.length ? ("【已隨附頁面圖片】：第 " + candidatePages.join(", ") + " 頁") : "",
          "【教材章節原文】：\n" + rawText.slice(0, 26000),
          "",
          "【已生成貼文與延伸留言】：\n" + postsDigest.slice(0, 26000),
          "",
          "請以繁體中文 JSON 回傳：",
          "1. coveragePercent：0～100 的整數，代表整體實質考點覆蓋率（供讀者安心參考）。",
          "2. summary：1～2 句白話總評，直講這章涵蓋得如何、主要漏在哪些類型。",
          "3. missingDetails：條列所有確實未講到的實質細節（每項附 page 頁碼如 \"P.4\"、topic 主題短標題、detail 具體漏掉的內容）；若無明顯遺漏請回傳空陣列 []，嚴禁硬湊。"
        ].filter(Boolean).join("\n\n");

        try {
          const res = await callGeminiJSON(auditPrompt, auditSchema, imageParts, { noInternalRetry: false });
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
          openCoverageAuditDialog(book.id, numIdx);
          showToast("覆蓋率體檢完成：約 " + percent + "%（檢出 " + missingDetails.length + " 項未提及細節）");
          return auditObj;
        } catch (err) {
          const info = classifyGenError(err, err && err.status);
          showToast("覆蓋率體檢失敗：" + info.label);
          return null;
        }
      }
    );
  }

  async function openCoverageAuditDialog(bookId, chIdx) {
    const numIdx = Number(chIdx);
    const book = (state.books || []).find(function (b) { return String(b.id) === String(bookId); });
    if (!book || isNaN(numIdx)) return;
    const ch = findChapterByIdx(book, numIdx);
    if (!ch) return;
    await ensureChapter(book.id, numIdx);
    const data = chapterCache[chKey(book.id, numIdx)] || {};
    const audit = data.coverageAudit || null;
    const omitted = Array.isArray(data.omittedNotes) ? data.omittedNotes : [];
    const densityCode = ch.genDensity || data.genDensity || "";
    const densityLabel = (densityCode && GEN_DENSITY_PRESETS[densityCode]) ? GEN_DENSITY_PRESETS[densityCode].label : "未記錄";
    const title = ch.title || ("第 " + (numIdx + 1) + " 章");

    let bodyHtml = "";
    if (!audit) {
      bodyHtml = '<div style="font-size:13px; color:var(--text-muted); padding:10px 0;">本章尚未執行過覆蓋率體檢。點擊下方按鈕將附帶頁圖核對原文與貼文，列出未講到的細節。</div>';
    } else {
      const missing = Array.isArray(audit.missingDetails) ? audit.missingDetails : [];
      const imgNote = audit.imageCount > 0
        ? ("已核對 " + audit.imageCount + " 張頁圖" + (audit.skippedImages > 0 ? ("；另有 " + audit.skippedImages + " 張超過單次 24 張上限未送圖") : ""))
        : "純文字核對（本章無頁圖）";
      bodyHtml = [
        '<div style="display:flex; align-items:baseline; justify-content:space-between; gap:8px; padding:10px 12px; border-radius:12px; background:var(--xblue-soft); margin-bottom:10px;">',
        '  <div><div style="font-size:11.5px; color:var(--text-muted); font-weight:700;">內容覆蓋率（安心參考）</div><div style="font-size:24px; font-weight:900; color:var(--xblue);">' + Math.round(audit.percent) + '%</div></div>',
        '  <div style="text-align:right; font-size:11.5px; color:var(--text-muted);"><div>密度：' + escapeHtml(densityLabel) + '</div><div>' + escapeHtml(imgNote) + '</div></div>',
        '</div>',
        '<div style="font-size:13px; line-height:1.55; margin-bottom:12px;">' + escapeHtml(audit.summary || "") + '</div>',
        '<div style="font-weight:800; font-size:13px; margin-bottom:6px;">未講到的細節明細（' + missing.length + ' 項）</div>',
        missing.length === 0
          ? '<div class="cov-detail-item" style="color:var(--text-muted);">未檢出明顯遺漏的實質細節。</div>'
          : '<div style="display:flex; flex-direction:column; gap:6px; max-height:42vh; overflow-y:auto;">' + missing.map(function (m) {
              return '<div class="cov-detail-item"><div style="font-weight:800; font-size:12.5px; margin-bottom:2px;">' +
                (m.page ? '<span class="ch-meta-pill" style="margin-right:6px;">' + escapeHtml(m.page) + '</span>' : '') +
                escapeHtml(m.topic || "細節") + '</div><div style="color:var(--text-muted);">' + escapeHtml(m.detail || "") + '</div></div>';
            }).join("") + '</div>'
      ].join("");
    }
    if (omitted.length > 0) {
      bodyHtml += '<div style="font-weight:800; font-size:12.5px; margin:12px 0 6px; color:var(--text-muted);">生成時主動略過項目（' + omitted.length + ' 項）</div>' +
        '<div style="display:flex; flex-direction:column; gap:4px; max-height:20vh; overflow-y:auto;">' +
        omitted.map(function (s) {
          return '<div style="font-size:12px; padding:6px 9px; border-radius:8px; border:1px dashed var(--border); color:var(--text-muted);">' + escapeHtml(s) + '</div>';
        }).join("") + '</div>';
    }

    openCustomDialog([
      '<div style="font-weight:800; font-size:15px; margin-bottom:4px;">覆蓋率體檢 · ' + escapeHtml(title) + '</div>',
      bodyHtml,
      '<div style="display:flex; justify-content:flex-end; gap:8px; margin-top:14px;">',
      '  <button type="button" class="btn btn-ghost" data-action="close-ch-dialog">關閉</button>',
      '  <button type="button" class="btn btn-primary" data-action="audit-ch-coverage" data-book-id="' + escapeHtml(book.id) + '" data-ch="' + numIdx + '">' + (audit ? "重新體檢" : "開始體檢") + '</button>',
      '</div>'
    ].join(""));
  }

  async function openChapterOmittedDialog(bookId, chIdx) {
    const numIdx = Number(chIdx);
    const book = (state.books || []).find(function (b) { return String(b.id) === String(bookId); });
    if (!book || isNaN(numIdx)) return;
    const ch = findChapterByIdx(book, numIdx);
    if (!ch) return;
    await ensureChapter(book.id, numIdx);
    const data = chapterCache[chKey(book.id, numIdx)] || {};
    const omitted = Array.isArray(data.omittedNotes) ? data.omittedNotes : [];
    const densityCode = ch.genDensity || data.genDensity || "";
    const densityLabel = (densityCode && GEN_DENSITY_PRESETS[densityCode]) ? GEN_DENSITY_PRESETS[densityCode].label : "濃縮模式";
    openCustomDialog([
      '<div style="font-weight:800; font-size:15px; margin-bottom:4px;">主動略過清單 · ' + escapeHtml(ch.title || ("第 " + (numIdx + 1) + " 章")) + '</div>',
      '<div style="font-size:12px; color:var(--text-muted); margin-bottom:10px;">本章以「' + escapeHtml(densityLabel) + '」生成，以下為模型主動省略之次要項目：</div>',
      omitted.length
        ? '<div style="display:flex; flex-direction:column; gap:6px; max-height:46vh; overflow-y:auto;">' + omitted.map(function (s) {
            return '<div class="cov-detail-item">' + escapeHtml(s) + '</div>';
          }).join("") + '</div>'
        : '<div class="cov-detail-item" style="color:var(--text-muted);">本章無記錄主動略過項目。</div>',
      '<div style="display:flex; justify-content:flex-end; gap:8px; margin-top:14px;">',
      '  <button type="button" class="btn btn-ghost" data-action="close-ch-dialog">關閉</button>',
      '  <button type="button" class="btn btn-primary" data-action="audit-ch-coverage" data-book-id="' + escapeHtml(book.id) + '" data-ch="' + numIdx + '">附圖覆蓋率體檢</button>',
      '</div>'
    ].join(""));
  }

  function openRegenDensityDialog(bookId, chIdx) {
    const numIdx = Number(chIdx);
    const book = (state.books || []).find(function (b) { return String(b.id) === String(bookId); });
    if (!book || isNaN(numIdx)) return;
    const ch = findChapterByIdx(book, numIdx);
    if (!ch) return;
    const initCode = normalizeGenDensity(ch.genDensity || state.genDensity);
    window._pendingRegenDensity = initCode;
    const btns = ["D1", "D2", "D3", "D4", "D5"].map(function (code) {
      const cfg = GEN_DENSITY_PRESETS[code];
      return '<button type="button" class="density-seg-btn' + (code === initCode ? ' active' : '') + '" data-action="pick-regen-density" data-density="' + code + '">' + escapeHtml(cfg.shortLabel) + '</button>';
    }).join("");
    openCustomDialog([
      '<div style="font-weight:800; font-size:15px; margin-bottom:6px;">選擇密度重寫本章</div>',
      '<div style="font-size:12.5px; color:var(--text-muted); margin-bottom:10px;">章節：' + escapeHtml(ch.title || ("第 " + (numIdx + 1) + " 章")) + '（將清除本章舊貼文並以選定密度重新生成，不改變全域預設）</div>',
      '<div class="density-seg-group" role="radiogroup">' + btns + '</div>',
      '<div id="regen-density-desc" class="info-callout" style="font-size:12px; line-height:1.5; margin-top:8px;">' + escapeHtml(GEN_DENSITY_PRESETS[initCode].desc) + '</div>',
      '<div style="display:flex; justify-content:flex-end; gap:8px; margin-top:14px;">',
      '  <button type="button" class="btn btn-ghost" data-action="close-ch-dialog">取消</button>',
      '  <button type="button" class="btn btn-primary" data-action="confirm-regen-density" data-book-id="' + escapeHtml(book.id) + '" data-ch="' + numIdx + '">開始重寫</button>',
      '</div>'
    ].join(""));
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
            const ok = book ? await generateChapterPosts(book, task.chapterIdx, { silent: true, signal: activeGenAbortCtrl.signal, noInternalRetry: true, epoch: myEpoch, density: task.density }) : false;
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
          "\n[第$1頁]\n",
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
        const validPages = rawPages.filter(function (p) { return !!(data.pageImages && (data.pageImages[p] || data.pageImages[String(p)])); });
        if (!validPages.length && data.pageImages && (data.pageImages[sp] || data.pageImages[String(sp)])) validPages.push(sp);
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
      if (state.customApiKey && state.customApiKey.trim() && (cleanBodyLen > 0 || imgPages.length > 0)) {
        const genSchema = {
          type: "OBJECT",
          properties: {
            posts: {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  author: { type: "STRING" },
                  avatar: { type: "STRING" },
                  text: { type: "STRING" },
                  sourcePage: { type: "INTEGER" },
                  sourcePages: { type: "ARRAY", items: { type: "INTEGER" } },
                  needsImage: { type: "BOOLEAN" },
                  imageCaption: { type: "STRING" },
                  quote: {
                    type: "OBJECT",
                    properties: {
                      author: { type: "STRING" },
                      avatar: { type: "STRING" },
                      text: { type: "STRING" },
                    },
                  },
                  quizzes: {
                    type: "ARRAY",
                    items: {
                      type: "OBJECT",
                      properties: {
                        q: { type: "STRING" },
                        opts: { type: "ARRAY", items: { type: "STRING" } },
                        ans: { type: "INTEGER" },
                        exp: { type: "STRING" },
                      },
                      required: ["q", "opts", "ans", "exp"],
                    },
                  },
                  threads: {
                    type: "ARRAY",
                    items: {
                      type: "OBJECT",
                      properties: {
                        author: { type: "STRING" },
                        avatar: { type: "STRING" },
                        text: { type: "STRING" },
                      },
                      required: ["author", "avatar", "text"],
                    },
                  },
                },
                required: ["author", "avatar", "text", "sourcePage", "quizzes"],
              },
            },
            omittedNotes: {
              type: "ARRAY",
              items: { type: "STRING" }
            },
            refinedTitle: { type: "STRING" },
          },
          required: ["posts"],
        };
        const targetCount = opts.targetCount;
        const ratio = opts.ratio !== undefined ? opts.ratio : 0.7;
        const cachedPosts = data && Array.isArray(data.posts) ? data.posts : [];
        const currentCount = cachedPosts.length || ch.postCount || 10;

        const imgPick = selectChapterImagePages(ch, data, rawText);
        const candidatePages = imgPick.selected;
        const scannedSet = new Set(Array.isArray(ch.scannedPages) ? ch.scannedPages.map(Number) : []);
        const effectiveChars = Math.max(cleanBodyLen, imgPages.length * 480);
        const isExerciseCh = /(?:problems|exercises|quick quiz|discussion questions|習題)/i.test(title);
        const activeDensity = normalizeGenDensity((opts && opts.density) || state.genDensity);
        const densityCfg = GEN_DENSITY_PRESETS[activeDensity];
        const baseMaxPosts = effectiveChars < 900 ? 5 : (effectiveChars < 2400 ? 8 : (effectiveChars < 5500 ? 10 : 12));
        const softMaxPosts = Math.max(3, Math.min(14, Math.round(baseMaxPosts * densityCfg.maxScale)));
        let dynamicCountRule = "";
        if (targetCount) {
          dynamicCountRule = (ratio < 1 || targetCount < currentCount)
            ? "【強制精簡去重】本章原本有 " + currentCount + " 則貼文，請大幅濃縮並合併相近概念，嚴禁重複提及相同知識，將總貼文數精準控制在 **約 " + targetCount + " 則**。"
            : "【強制細拆微觀】本章原本有 " + currentCount + " 則貼文，請將知識點拆得更細，嚴格遵守『一則貼文只講 1 個單一核心概念或步驟』，將總貼文數擴展至 **約 " + targetCount + " 則**。";
        } else {
          dynamicCountRule = "【生成密度檔位：" + densityCfg.label + "】：" + densityCfg.countHint.replace("{MAX}", String(softMaxPosts)) + " 嚴禁前密後疏或遺漏後半頁核心重點。";
        }
        const imgHintLine = candidatePages.length
          ? ("【已隨附頁面圖片供你直接檢視】：第 " + candidatePages.join(", ") + " 頁（僅當該頁圖表／結構式／公式圖對理解本則考點有實質幫助時，才設 needsImage=true 並填入 sourcePage；若合併跨頁概念需同時對照多張圖，可在 sourcePages 陣列填入最多 4 個頁碼，不需為保圖而硬拆貼文）" +
            (imgPick.skipped.length ? "；另第 " + imgPick.skipped.join(", ") + " 頁因單章圖頁超過 24 張未隨附視覺圖，若無法確認圖中細節請設 needsImage=false。" : ""))
          : "";

        const prompt = [
          "你是一位很會說故事、口條流暢自然且帶有適度幽默感的頂大資深學長姐兼知識推主。",
          dynamicCountRule,
          "【章節名稱】：" + title,
          "【頁碼範圍】：第 " + (ch.startPage || 1) + " ~ " + (ch.endPage || ch.startPage || 1) + " 頁",
          isScannedOnlyCh
            ? "【純掃描／圖表頁模式】：本章 PDF 無完整文字層，請直接精細辨識隨附的頁面圖片中之文字、數學公式、化學結構式與圖表標籤來撰寫貼文。"
            : "",
          (isScannedOnlyCh || isGenericChapterTitle(title))
            ? "【精準章節命名】：本章目前為掃描頁或通用佔位章名，請直接閱讀隨附頁面圖片或原文中的真實標題與核心主題，於 JSON 根層 `refinedTitle` 欄位回傳 20 字內的繁體中文乾淨章節名稱（嚴禁包含檔名副檔名、頁碼或亂碼）。"
            : "",
          isExerciseCh
            ? "【習題章節模式】：本章為課後習題／測驗題組，請歸納核心題型、破題思路、常見陷阱與解題步驟（勿硬套生活迷因，濃縮檔位可合併同題型但不可無故刪除題目）。"
            : "",
          imgHintLine,
          "【教材章節原文】：\n" + rawText.slice(0, 32000),
          "",
          "輸出要求（繁體中文 JSON）：",
          "1. 【口吻、濃縮密度與補洞規則】：" + densityCfg.toneRule + " 遇嚴肅歷史悲劇、工傷或社會議題時自動收斂輕佻玩笑；遇數學定理與物化機制時，務必交代適用前提與例外邊界。",
          "2. 【英文教材雙語輸出鐵律】：即使原始教材為全英文或中英夾雜，所有輸出內容（貼文內文、quote 吐槽引文、🖼️ 這張原文怎麼看圖說、以及 quizzes 題幹／選項／解析）一律以流暢白話的繁體中文為主體撰寫，嚴禁整段輸出英文。原文中的核心專有名詞、學術術語、縮寫或化學／胺基酸／物理代號，首次出現時必須保留英文並緊接括號中文，統一採『English（中文）』格式（例如 Gibbs free energy（吉布斯自由能）、MCS（多選殖位點）、Mesial（近心側）、Arg（精胺酸）），嚴禁只翻中文而遺漏原文關鍵詞，也嚴禁裸露未附中文說明的英文術語。",
          "3. 【非必要不放圖、支援多圖合併與圖說防胡說鐵律】：若原文頁面僅為純文字或該圖非理解核心考點所必需，請設 needsImage=false；若該頁含關鍵圖表、結構式、代謝路徑或解剖圖譜，設 needsImage=true 並填 sourcePage（若本篇合併了跨頁概念且需同時附多張圖，請在 sourcePages 填最多 4 個頁碼，並將主圖填於 sourcePage），於文末單獨分段附上「🖼️ 這張原文怎麼看：」（多格投影片請標明「左上／右下」或小圖標題方便對位）。【圖說防胡說鐵律】：只准描述你能 100% 清晰辨識的區域、圖表主旨與明確文字標註；凡圖中細線箭頭、虛線指向、正負號、微小數值或密集解剖構造只要有任何模糊或不確定，**嚴禁硬猜方向或憑印象腦補**，必須老實寫明「圖中細部箭頭／微小標註請點開大圖核對」。",
          "4. quote 欄位可視需要附上一則 20~50 字的同學或教授幽默吐槽／金句引文（author、avatar、text）呼應重點（無畫龍點睛效果或極簡模式可直接省略）。",
          "5. 每則貼文附帶 1 題 4 選 1 單選測驗（quizzes），題幹帶情境感、選項具誘答力、exp 寫出清楚解析。",
          "6. 【段落與排版】：" + densityCfg.structureRule + " 若有附圖必單獨分段「🖼️ 這張原文怎麼看：」，只導讀清晰可辨的區塊與標註，細線箭頭若不確定必老實註明請點開大圖核對、絕不硬猜。",
          "7. 【公式排版與格式規範】：嚴禁內文輸出 `<em>`、`<i>`、`<sub>`、`<sup>`、`<br>` 等原始 HTML 標籤（斜體一律用 Markdown `*斜體*`，粗體用 `**粗體**`）。遇物理、數學、化學方程式或符號（如分數、積分、向量、希臘字母、上下標）時，須依學科語意與附圖核對並補齊 PDF 純文字抽取常遺漏的根號（`\\\\sqrt{...}`）、分式、次方與上下標，並使用標準 LaTeX 語法（行內用 $...$，獨立公式用 $$...$$）；輸出在 JSON 字串中所有反斜線皆須正確雙重跳脫（例如 \\\\sqrt、\\\\frac、\\\\Delta、\\\\theta），一般純文字與單位維持普通字元即可。",
          "8. 【詳細補充（threads）規則】：" + densityCfg.threadRule + " 【嚴禁跨貼文重複鐵律】：整章先切清各篇貼文互不重疊的知識點邊界；threads 只准「縱向深挖本則貼文細節」，嚴禁劇透或複述同章其他貼文！同樣遵守『English（中文）』雙語鐵律與 LaTeX 雙重跳脫。",
          (function () {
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
              var topTags = Object.keys(tagCountMap).sort(function (a, b) {
                return tagCountMap[b] - tagCountMap[a];
              }).filter(function (t) {
                return !((activeDensity === "D1" || activeDensity === "D2") && t === "篇數太多");
              }).slice(0, 3);
              if (topTags.length > 0) {
                var tagMap = {
                  "篇數太多": "合併次要細碎考點、精簡每章篇數"
                };
                var mapped = topTags.map(function (t) {
                  return tagMap[t] || t;
                });
                return "回饋禁令（" + mapped.join("；") + "）";
              }
            } catch (e) {}
            return "";
          })(),
        ]
          .filter(Boolean)
          .join("\n\n");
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
        !(state.customApiKey && state.customApiKey.trim())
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
          !(state.customApiKey && state.customApiKey.trim())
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
      if (streamDividerInserted) {
        const feed = document.getElementById("feed-container");
        const curB = getCurrentBook();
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
      if (!opts.noRender && !streamDividerInserted && state.activeTab !== "chapters") renderFeed(true);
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
          } catch (e) {}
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
          showToast("原章節已就緒，已自動為你接回「" + tCopy.bookTitle + " - " + tCopy.chTitle + "」");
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
      } catch (e) {}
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
        if (!state.customApiKey || !state.customApiKey.trim()) {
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
    } else if (accum < -95) {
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
  }
  window.showTopHeader = showTopHeader;

  function collectPendingChaptersForBook(b) {
    const targets = [];
    if (!b || !Array.isArray(b.chapters)) return targets;
    const _hasKey = !!(state.customApiKey && state.customApiKey.trim());
    b.chapters.forEach(function (ch, idx) {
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
  async function generatePendingChaptersForBook(bookId, btn, opts) {
    opts = opts || {};
    const b = state.books.find(function (x) {
      return String(x.id) === String(bookId);
    });
    if (!b || !Array.isArray(b.chapters)) return { ok: false, count: 0 };
    const targets = collectPendingChaptersForBook(b);
    if (targets.length === 0) {
      if (!opts.silent) showToast("沒有可生成的新章節（請確認教材含有文字或已填入 Gemini API Key）");
      return { ok: true, count: 0 };
    }
    if (!opts.skipConfirm && targets.length > 5) {
      if (!confirm("確定要將《" + (b.title || "此教材") + "》共 " + targets.length + " 個未生成章節加入背景生成佇列嗎？")) {
        return { ok: false, cancelled: true, count: 0 };
      }
    }
    enqueueChapters(b.id, targets, { silent: !!opts.silent });
    return { ok: true, count: targets.length };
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
    const pageMap = {};
    const orderedKeys = [];
    const ensureEntry = function (pgNum) {
      if (!pageMap[pgNum]) {
        pageMap[pgNum] = { pageNum: pgNum, texts: [], isScanned: false, hasVisual: false };
        orderedKeys.push(pgNum);
      }
      return pageMap[pgNum];
    };
    selectedItems.forEach(function (item) {
      const chMeta = item.chMeta || {};
      const cache = item.cache || {};
      const raw = String(cache.rawText || "");
      const scannedSet = new Set(Array.isArray(chMeta.scannedPages) ? chMeta.scannedPages.map(Number) : []);
      const visualSet = new Set(Array.isArray(chMeta.visualPages) ? chMeta.visualPages.map(Number) : []);
      const markerRe = /^===\s*\[PAGE\s+(\d+)\]\s*===\s*$/gm;
      const matches = [];
      let m;
      while ((m = markerRe.exec(raw)) !== null) {
        matches.push({ pageNum: parseInt(m[1], 10), start: m.index, end: markerRe.lastIndex });
      }
      if (matches.length > 0) {
        for (let i = 0; i < matches.length; i++) {
          const cur = matches[i];
          const nextStart = i + 1 < matches.length ? matches[i + 1].start : raw.length;
          const body = raw.slice(cur.end, nextStart).trim();
          const entry = ensureEntry(cur.pageNum);
          if (body && entry.texts.indexOf(body) === -1) entry.texts.push(body);
          if (scannedSet.has(cur.pageNum)) entry.isScanned = true;
          if (visualSet.has(cur.pageNum)) entry.hasVisual = true;
        }
      } else if (raw.trim()) {
        const sp = parseInt(chMeta.startPage, 10) || 1;
        const entry = ensureEntry(sp);
        if (entry.texts.indexOf(raw.trim()) === -1) entry.texts.push(raw.trim());
      }
      if (cache.pageImages) {
        Object.keys(cache.pageImages).forEach(function (pgStr) {
          const pn = parseInt(pgStr, 10);
          if (!isNaN(pn)) {
            const entry = ensureEntry(pn);
            entry.hasVisual = true;
            if (scannedSet.has(pn)) entry.isScanned = true;
          }
        });
      }
    });
    orderedKeys.sort(function (a, b) { return a - b; });
    return orderedKeys.map(function (pn) {
      const e = pageMap[pn];
      const text = e.texts.join("\n\n").trim();
      const isScanned = e.isScanned || (text.replace(/\s+/g, "").length < 60 && e.hasVisual);
      return { pageNum: pn, text: text, isScanned: isScanned, hasVisual: e.hasVisual };
    });
  }

  function partitionPagesBalanced(pageEntries, targetY) {
    const n = pageEntries.length;
    if (n === 0 || targetY <= 0) return [];
    const k = Math.min(targetY, n);
    const weights = pageEntries.map(function (pg) { return Math.max(200, pg.text.length || 450); });
    const totalW = weights.reduce(function (a, b) { return a + b; }, 0);
    const groups = [];
    let curStart = 0, cumBefore = 0;
    for (let g = 0; g < k; g++) {
      if (g === k - 1) { groups.push(pageEntries.slice(curStart)); break; }
      const targetCum = (totalW * (g + 1)) / k;
      const maxEnd = n - (k - g);
      let bestEnd = curStart, acc = cumBefore;
      for (let i = curStart; i <= maxEnd; i++) {
        acc += weights[i];
        bestEnd = i;
        if (acc >= targetCum) break;
      }
      groups.push(pageEntries.slice(curStart, bestEnd + 1));
      cumBefore = acc;
      curStart = bestEnd + 1;
    }
    return groups;
  }

  function splitPagesIntoSubChunks(pageEntries, targetY) {
    const segments = [];
    pageEntries.forEach(function (pg) {
      const lines = pg.text.split(/\r?\n/);
      let buf = [];
      lines.forEach(function (ln) {
        buf.push(ln);
        const t = ln.trim();
        if (t === "" || /[。！？\.?!]$/.test(t)) {
          const joined = buf.join("\n").trim();
          if (joined) segments.push({ pageNum: pg.pageNum, text: joined });
          buf = [];
        }
      });
      if (buf.length) {
        const joined = buf.join("\n").trim();
        if (joined) segments.push({ pageNum: pg.pageNum, text: joined });
      }
      if (!pg.text.trim()) segments.push({ pageNum: pg.pageNum, text: "" });
    });
    if (segments.length < targetY) {
      const fullText = pageEntries.map(function (pg) { return pg.text; }).join("\n\n").trim();
      const firstP = pageEntries[0] ? pageEntries[0].pageNum : 1;
      const lastP = pageEntries[pageEntries.length - 1] ? pageEntries[pageEntries.length - 1].pageNum : firstP;
      const chunks = [];
      const step = Math.max(1, Math.ceil(fullText.length / targetY));
      for (let i = 0; i < targetY; i++) {
        const part = fullText.slice(i * step, i === targetY - 1 ? fullText.length : (i + 1) * step).trim();
        chunks.push({ startPage: firstP, endPage: lastP, rawText: "=== [PAGE " + firstP + "] ===\n" + part });
      }
      return chunks;
    }
    const weights = segments.map(function (s) { return Math.max(30, s.text.length); });
    const totalW = weights.reduce(function (a, b) { return a + b; }, 0);
    const out = [];
    let cur = 0, cum = 0;
    for (let g = 0; g < targetY; g++) {
      const endLimit = segments.length - (targetY - g);
      let endIdx = g === targetY - 1 ? segments.length - 1 : cur;
      if (g < targetY - 1) {
        const goal = (totalW * (g + 1)) / targetY;
        let acc = cum;
        for (let i = cur; i <= endLimit; i++) {
          acc += weights[i];
          endIdx = i;
          if (acc >= goal) break;
        }
        cum = acc;
      }
      const slice = segments.slice(cur, endIdx + 1);
      const startP = slice[0].pageNum;
      const endP = slice[slice.length - 1].pageNum;
      const byPage = [];
      slice.forEach(function (s) {
        if (!byPage.length || byPage[byPage.length - 1].pageNum !== s.pageNum) {
          byPage.push({ pageNum: s.pageNum, parts: [s.text] });
        } else {
          byPage[byPage.length - 1].parts.push(s.text);
        }
      });
      const rawText = byPage.map(function (bp) {
        return "=== [PAGE " + bp.pageNum + "] ===\n" + bp.parts.join("\n").trim();
      }).join("\n\n").trim();
      out.push({ startPage: startP, endPage: Math.max(startP, endP), rawText: rawText });
      cur = endIdx + 1;
    }
    return out;
  }

  function deriveFallbackTitle(rawText, fallbackIdx) {
    const lines = String(rawText || "")
      .replace(/^===\s*\[PAGE\s*\d+\]\s*===\s*$/gm, "")
      .split(/\r?\n/)
      .map(function (l) { return l.trim(); })
      .filter(function (l) { return l.length >= 4; });
    if (lines.length > 0) {
      const h = detectHeadingOnLines(lines.slice(0, 12));
      if (h && h.title) return h.title.slice(0, 48);
      return lines[0].slice(0, 36);
    }
    return "重切分章節 " + (fallbackIdx + 1);
  }

  function openChapterResplitModal() {
    const book = getCurrentBook();
    if (!book || !Array.isArray(book.chapters) || book.chapters.length === 0) {
      showToast("目前沒有可切分的章節");
      return;
    }
    if (resplittingBookIds.has(String(book.id))) {
      showToast("此教材正在重新切分章節中，請稍候完成");
      return;
    }
    if (aiSplittingBookIds.has(String(book.id))) {
      showToast("此教材正在背景進行 AI 語意切章與命名，請稍候完成");
      return;
    }
    const body = document.getElementById("chapter-adjust-modal-body");
    if (!body) return;
    body.dataset.resplitBookId = String(book.id);

    const allChIdxs = book.chapters.map(function (c, i) {
      return (c.index !== undefined && c.index !== null) ? Number(c.index) : ((c.idx !== undefined && c.idx !== null) ? Number(c.idx) : i);
    });
    const initIdx = allChIdxs.indexOf(Number(state.selectedChapterIdx)) >= 0 ? Number(state.selectedChapterIdx) : (allChIdxs[0] || 0);
    let selectedSet = new Set([initIdx]);
    let targetYCount = 3;
    let trimNotice = "";

    function getSelectionMetrics(selArr) {
      let minP = Infinity, maxP = -Infinity, totalChars = 0, hasBusy = false;
      selArr.forEach(function (cid) {
        const ch = book.chapters.find(function (c, i) {
          const ci = (c.index !== undefined && c.index !== null) ? Number(c.index) : ((c.idx !== undefined && c.idx !== null) ? Number(c.idx) : i);
          return ci === cid;
        });
        if (ch) {
          if (ch.startPage && ch.startPage < minP) minP = ch.startPage;
          if (ch.endPage && ch.endPage > maxP) maxP = ch.endPage;
          const cache = chapterCache[chKey(book.id, cid)];
          if (cache && cache.rawText) totalChars += cache.rawText.length;
          else if (ch.charCount) totalChars += ch.charCount;
        }
        const isAct = activeGenTask && String(activeGenTask.bookId) === String(book.id) && Number(activeGenTask.chapterIdx) === Number(cid);
        const isQ = genQueue.some(function (t) { return String(t.bookId) === String(book.id) && Number(t.chapterIdx) === Number(cid); });
        if (isAct || isQ) hasBusy = true;
      });
      const pageSpan = (minP !== Infinity && maxP >= minP) ? (maxP - minP + 1) : selArr.length;
      const maxTargetY = Math.max(30, Math.min(80, Math.max(pageSpan, selArr.length * 4)));
      return { minP: minP === Infinity ? 1 : minP, maxP: maxP === -Infinity ? 1 : maxP, pageSpan: pageSpan, totalChars: totalChars, hasBusy: hasBusy, maxTargetY: maxTargetY };
    }

    function renderModalContent() {
      const chapters = book.chapters;
      const selArr = Array.from(selectedSet).sort(function (a, b) { return a - b; });
      const isAllSelected = allChIdxs.every(function (id) { return selectedSet.has(id); });
      const metrics = getSelectionMetrics(selArr);
      let html = "";

      html += '<div class="step-card" style="margin-bottom:12px;">';
      html += '<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">';
      html += '<div style="font-weight:800; font-size:13.5px;">1. 選擇要重新切分的連續章節</div>';
      html += '<div style="display:flex; gap:6px;">';
      html += '<button type="button" class="btn btn-ghost" style="font-size:11.5px; padding:2px 8px; min-height:auto;" data-action="ch-select-all">' + (isAllSelected ? "取消全選" : "全選所有章節") + "</button>";
      html += '<button type="button" class="btn btn-ghost" style="font-size:11.5px; padding:2px 8px; min-height:auto;" data-action="ch-select-current">僅選目前章節</button>';
      html += "</div></div>";

      html += '<div style="max-height:180px; overflow-y:auto; display:flex; flex-direction:column; gap:6px; border:1px solid var(--border); padding:8px; border-radius:8px;">';
      chapters.forEach(function (ch, idx) {
        const chIdx = (ch.index !== undefined && ch.index !== null) ? Number(ch.index) : ((ch.idx !== undefined && ch.idx !== null) ? Number(ch.idx) : idx);
        const cache = chapterCache[chKey(book.id, chIdx)];
        const postCount = cache && Array.isArray(cache.posts) ? cache.posts.length : (ch.postCount || 0);
        const isChecked = selectedSet.has(chIdx);
        const pgTxt = ch.startPage ? ("P." + ch.startPage + "-" + (ch.endPage || ch.startPage) + " · ") : "";
        html += '<label style="display:flex; align-items:center; gap:8px; font-size:13px; cursor:pointer; padding:4px 6px; border-radius:6px; background:' + (isChecked ? "var(--surface-2)" : "transparent") + ';">';
        html += '<input type="checkbox" data-action="toggle-ch-check" data-ch="' + chIdx + '" ' + (isChecked ? "checked" : "") + ' style="width:16px; height:16px; accent-color:var(--xblue);">';
        html += '<span style="flex:1; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">' + escapeHtml(ch.title || ("第 " + (chIdx + 1) + " 章")) + "</span>";
        html += '<span style="font-size:11.5px; color:var(--text-muted); flex-shrink:0;">' + pgTxt + postCount + " 則</span>";
        html += "</label>";
      });
      html += "</div>";
      if (trimNotice) {
        html += '<div style="font-size:11.5px; color:var(--xblue); margin-top:6px;">' + escapeHtml(trimNotice) + "</div>";
      }
      html += "</div>";

      const minIdx = selArr.length > 0 ? selArr[0] : 0;
      const maxIdx = selArr.length > 0 ? selArr[selArr.length - 1] : 0;
      html += '<div class="step-card" style="margin-bottom:14px;" id="ch-resplit-preview-box">';
      if (selArr.length === 0) {
        html += '<div style="font-size:13px; color:var(--text-muted);">請至少勾選 1 個章節</div>';
      } else {
        targetYCount = Math.max(1, Math.min(metrics.maxTargetY, targetYCount));
        html += '<div style="font-weight:800; font-size:13px; margin-bottom:8px;">2. 設定目標切分數量</div>';
        html += '<div style="font-size:13px; color:var(--text); margin-bottom:6px;">已選 <b>' + selArr.length + "</b> 章（第 <b>" + (minIdx + 1) + "</b>～<b>" + (maxIdx + 1) + "</b> 章，P." + metrics.minP + "-" + metrics.maxP + "，共 " + metrics.pageSpan + " 頁" + (metrics.totalChars > 0 ? (" / 約 " + metrics.totalChars.toLocaleString() + " 字") : "") + "）→ 重新切為：</div>";
        html += '<div style="display:flex; align-items:center; gap:8px;">';
        html += '<button type="button" class="btn btn-ghost" style="padding:4px 10px; font-weight:800;" data-action="dec-count">−</button>';
        html += '<input type="number" min="1" max="' + metrics.maxTargetY + '" id="ch-resplit-target-input" value="' + targetYCount + '" style="width:74px; text-align:center; padding:6px; border:1px solid var(--border); border-radius:6px; background:var(--surface); color:var(--text); font-weight:800; font-size:14px;">';
        html += '<button type="button" class="btn btn-ghost" style="padding:4px 10px; font-weight:800;" data-action="inc-count">＋</button>';
        html += '<span style="font-size:12.5px; color:var(--text-muted);">章（上限 ' + metrics.maxTargetY + "）</span>";
        html += "</div>";
        html += '<div id="ch-resplit-warn-hint" style="font-size:11.5px; color:var(--text-muted); margin-top:8px;">' +
          (targetYCount > metrics.pageSpan
            ? "目標章數大於所選頁數，將以段落為單位無損細拆（不丟失原文）。"
            : "AI 會依全範圍逐頁內容規劃不重疊頁碼邊界，原文 100% 無損保留。") +
          (metrics.hasBusy ? "（注意：範圍內含生成／排隊任務，執行時將先中止該書佇列）" : "") +
          "</div>";
      }
      html += "</div>";

      const canSubmit = selArr.length > 0;
      html += '<button type="button" class="btn btn-full" data-action="confirm-chapter-resplit" style="width:100%; min-height:42px; border-radius:9999px; border:none; background:var(--xblue); color:#fff; font-weight:700; font-size:14px; cursor:' + (canSubmit ? "pointer" : "not-allowed") + "; opacity:" + (canSubmit ? "1" : "0.45") + ';" ' + (!canSubmit ? "disabled" : "") + ">開始重新切章</button>";
      body.innerHTML = html;
    }

    renderModalContent();
    openModal("chapter-adjust-modal");

    body.onclick = function (e) {
      const btn = e.target.closest("[data-action]");
      if (!btn) return;
      const action = btn.getAttribute("data-action");
      const selArr = Array.from(selectedSet).sort(function (a, b) { return a - b; });
      const metrics = getSelectionMetrics(selArr);
      trimNotice = "";
      if (action === "ch-select-all") {
        const allSelected = allChIdxs.every(function (id) { return selectedSet.has(id); });
        selectedSet = allSelected ? new Set() : new Set(allChIdxs);
        renderModalContent();
      } else if (action === "ch-select-current") {
        const cur = allChIdxs.indexOf(Number(state.selectedChapterIdx)) >= 0 ? Number(state.selectedChapterIdx) : (allChIdxs[0] || 0);
        selectedSet = new Set([cur]);
        renderModalContent();
      } else if (action === "dec-count") {
        const input = document.getElementById("ch-resplit-target-input");
        if (input) { targetYCount = Math.max(1, (parseInt(input.value, 10) || 1) - 1); input.value = targetYCount; }
      } else if (action === "inc-count") {
        const input = document.getElementById("ch-resplit-target-input");
        if (input) { targetYCount = Math.min(metrics.maxTargetY, (parseInt(input.value, 10) || 1) + 1); input.value = targetYCount; }
      } else if (action === "confirm-chapter-resplit") {
        const input = document.getElementById("ch-resplit-target-input");
        if (input) {
          const val = parseInt(input.value, 10);
          if (!isNaN(val)) { targetYCount = Math.max(1, Math.min(metrics.maxTargetY, val)); input.value = targetYCount; }
        }
        executeChapterResplit(book.id, selArr, targetYCount);
      }
    };

    body.oninput = function (e) {
      if (e.target && e.target.id === "ch-resplit-target-input") {
        const selArr = Array.from(selectedSet).sort(function (a, b) { return a - b; });
        const metrics = getSelectionMetrics(selArr);
        const val = parseInt(e.target.value, 10);
        if (!isNaN(val)) targetYCount = Math.max(1, Math.min(metrics.maxTargetY, val));
      }
    };

    body.onchange = function (e) {
      const target = e.target;
      if (target.matches('[data-action="toggle-ch-check"]')) {
        const chIdx = parseInt(target.getAttribute("data-ch"), 10);
        trimNotice = "";
        if (target.checked) {
          selectedSet.add(chIdx);
          const arr = Array.from(selectedSet);
          const minV = Math.min.apply(null, arr), maxV = Math.max.apply(null, arr);
          selectedSet.clear();
          allChIdxs.forEach(function (id) { if (id >= minV && id <= maxV) selectedSet.add(id); });
        } else {
          selectedSet.delete(chIdx);
          if (selectedSet.size > 0) {
            const rem = Array.from(selectedSet).sort(function (a, b) { return a - b; });
            const left = rem.filter(function (id) { return id < chIdx; });
            const right = rem.filter(function (id) { return id > chIdx; });
            if (left.length > 0 && right.length > 0) {
              const keep = right.length >= left.length ? right : left;
              selectedSet.clear();
              keep.forEach(function (id) { selectedSet.add(id); });
              trimNotice = "重切分須為連續區段，已自動保留較長一側。";
            }
          }
        }
        renderModalContent();
      } else if (target.id === "ch-resplit-target-input") {
        const selArr = Array.from(selectedSet).sort(function (a, b) { return a - b; });
        const metrics = getSelectionMetrics(selArr);
        const val = parseInt(target.value, 10);
        if (!isNaN(val)) { targetYCount = Math.max(1, Math.min(metrics.maxTargetY, val)); target.value = targetYCount; }
      }
    };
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

    resplittingBookIds.add(bookKey);
    if (typeof closeModal === "function") closeModal("chapter-adjust-modal");
    showToast("已轉入背景重新切章，可繼續閱讀其他內容");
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
      for (let pos = startPos; pos <= endPos; pos++) {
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
        showToast("所選章節無可用原文或圖片資料，已中止並保留原章節");
        return;
      }

      const hasKey = !!(state.customApiKey && state.customApiKey.trim());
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
              "2. 第 1 章 startPage 必須為 " + firstP + "，最後 1 章 endPage 必須為 " + lastP + "，相鄰章節須嚴格遞增且不可重疊或反轉（startPage <= endPage）。",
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
          const fallbackOk = confirm(
            "AI 語意切分未完成（" + aiFailReason + "），目前仍完整保留原有章節與貼文。\n\n要改用「本地按字數／頁數無損均分」執行重新切分嗎？\n（按「取消」即中止，不更動任何資料）"
          );
          if (!fallbackOk) { showToast("已中止重新切分，原有章節與貼文完整保留"); return; }
          builtChapters = partitionPagesBalanced(pageEntries, safeTargetY).map(function (slice, k) {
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
          const fallbackOk = confirm("AI 章節命名未完成（" + aiFailReason + "），目前仍完整保留原有章節與貼文。\n\n要改用本地段落標題完成無損細拆嗎？");
          if (!fallbackOk) { showToast("已中止重新切分，原有章節與貼文完整保留"); return; }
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
      const liveBook = state.books.find(function (b) { return String(b.id) === bookKey; });
      if (!liveBook || !Array.isArray(liveBook.chapters) || liveBook.chapters.length !== oldTotalLen) {
        showToast("切分期間教材清單已變動，已安全取消寫入");
        return;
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
      showToast("已重新切分為 " + builtChapters.length + " 個章節（完整保留原文）");
    } catch (fatalErr) {
      console.error("[executeChapterResplit] unexpected error:", fatalErr);
      showToast("重新切分發生錯誤，請稍後再試：" + (fatalErr && fatalErr.message ? fatalErr.message : String(fatalErr)));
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
      }
    }
  });
  window.addEventListener("pagehide", flushOnLeave);
  window.addEventListener("beforeunload", flushOnLeave);

  async function handleAction(action, btn) {
    const ds = btn ? btn.dataset : {};

    if (action === "open-drawer") openDrawer();
    else if (action === "apply-app-update") applyAppUpdate();
    else if (action === "dismiss-app-update") dismissAppUpdateBanner();
    else if (action === "drive-health-check") runDriveFolderHealthCheck();
    else if (action === "drive-update-readme") syncDriveReadmeFile(null, { force: true });
    else if (action === "drive-cleanup-all") runDriveQuickCleanup();
    else if (action === "drive-folder-switch") switchActiveDriveFolder(ds.folderId);
    else if (action === "drive-folder-trash") trashDuplicateDriveFolder(ds.folderId);
    else if (action === "drive-folder-merge-trash") mergeAndTrashDuplicateDriveFolder(ds.folderId);
    else if (action === "close-drawer") closeDrawer();
    else if (action === "open-modal") openModal(ds.target);
    else if (action === "close-modal") closeModal(ds.target);
    else if (action === "close-dialog") closeCustomDialog();
    else if (action === "hide-queue") {
      isQueueBarCollapsed = true;
      const qBar = document.getElementById("queue-bar");
      if (qBar) qBar.classList.add("hidden");
    }
    else if (action === "nav-home") {
      state.view = "home";
      syncTabActiveUI();
      renderFeed(true);
      closeDrawer();
    } else if (action === "nav-quiz") {
      startRandomQuiz();
      closeDrawer();
    } else if (action === "open-library") {
      openModal("library-modal");
      renderLibraryView();
      closeDrawer();
    } else if (action === "open-upload") {
      openModal("upload-modal");
      populateUploadFolderSelect();
    } else if (action === "open-settings") {
      openModal("settings-modal");
      if (ds.stab) switchStab(ds.stab);
      closeDrawer();
    } else if (action === "open-faq") {
      openModal("settings-modal");
      switchStab("faq");
      closeDrawer();
    } else if (action === "open-guide") {
      openModal("settings-modal");
      switchStab("faq");
      closeDrawer();
    } else if (action === "open-profile") {
      openProfileModal();
      closeDrawer();
    } else if (action === "open-progress-modal") {
      openProgressModal();
    } else if (action === "jump-progress-chapter") {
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
        persistIndexOnly();
        renderChapterBar();
        renderFeed(true);
        closeModal("progress-modal");
        setTimeout(function () {
          pregenNextChapterDeep(_b.id, state.selectedChapterIdx);
        }, 1500);
      }
    } else if (action === "manual-auto-next") {
      await handleAutoNextChapter(true);
    } else if (action === "waiting-smart-quiz") {
      startSmartFillerQuiz();
    } else if (action === "waiting-goto-filler") {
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
    } else if (action === "gen-status-hint" || action === "open-gen-queue-modal" || action === "open-gen-error-modal") {
      openModal("settings-modal");
      switchStab("queue");
    } else if (action === "queue-stop-all") {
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
    } else if (action === "queue-abort-active") {
      abortActiveGenTask();
    } else if (action === "queue-remove-item") {
      if (ds.qidx !== undefined && ds.qidx !== "") {
        const qIdx = parseInt(ds.qidx, 10);
        if (!isNaN(qIdx) && qIdx >= 0 && qIdx < genQueue.length) {
          genQueue.splice(qIdx, 1);
          saveGenQueueSnapshot(); refreshGenerationUI();
          if (typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
        }
      }
    } else if (action === "retry-wait-ch") {
      retryWaitChapter(ds.bookId, ds.ch);
    } else if (action === "open-edit-profile") {
      openModal("edit-profile-modal");
      prefillEditProfile();
    } else if (action === "save-profile") saveProfile();
    else if (action === "toggle-theme") toggleTheme();
    else if (action === "toggle-mask") toggleMask();
    else if (action === "open-reels") {
      openModal("reels-modal");
      updateReelsModalUI();
    } else if (action === "open-chapter-resplit") {
      openChapterResplitModal();
    } else if (action === "copy-gen-error-log") {
      const txt = typeof getGenErrorReportText === "function" ? getGenErrorReportText() : "";
      copyText(txt);
      showToast("已複製生成報錯診斷報告");
    } else if (action === "retry-failed-gen") {
      retryFailedGenTasks();
      if (typeof renderSettingsQueueTab === "function") renderSettingsQueueTab();
    } else if (action === "set-push-mode") setPushMode(ds.mode);
    else if (action === "set-gen-density") setGenDensity(ds.density);
    else if (action === "set-push-freq") setPushFreq(parseInt(ds.freq, 10));
    else if (action === "switch-tab") {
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
    } else if (action === "select-ch") {
      state.selectedChapterIdx = parseInt(ds.ch, 10);
      renderChapterBar();
      renderFeed(true);
      const curBook = getCurrentBook();
      if (curBook && state.selectedChapterIdx >= 0) {
        syncActiveChapterReadingState(curBook.id, state.selectedChapterIdx);
        setTimeout(function () {
          pregenNextChapterDeep(curBook.id, state.selectedChapterIdx);
        }, 1500);
      }
    } else if (action === "switch-stab") switchStab(ds.stab);
    else if (action === "open-settings-queue") { openModal("settings-modal"); switchStab("queue"); }
    else if (action === "queue-move-top") {
      const qIdx = parseInt(ds.qidx, 10);
      if (!isNaN(qIdx) && qIdx > 0 && qIdx < genQueue.length) {
        reorderGenQueue(qIdx, 0);
        showToast("已將該章節置頂插隊");
      }
    } else if (action === "queue-clear-all") {
      if (!genQueue.length) {
        showToast("待生成佇列目前為空");
        return;
      }
      if (!confirm("確定要清空待生成佇列中的 " + genQueue.length + " 個章節嗎？\n（不影響已生成的貼文與正在執行中的章節）")) {
        return;
      }
      genQueue.length = 0; settingsQueueShowAll = false; saveGenQueueSnapshot(); refreshGenerationUI(); renderSettingsQueueTab();
      showToast("已清空待生成佇列");
    } else if (action === "queue-show-all") {
      settingsQueueShowAll = true; renderSettingsQueueTab();
    } else if (action === "queue-collapse-list") {
      settingsQueueShowAll = false; renderSettingsQueueTab();
    } else if (action === "queue-resume-all") { resumeGenQueue(); }
    else if (action === "abort-resplit-task") { abortActiveResplit(); }
    else if (action === "queue-clear-errors") {
      clearGenErrorLogs();
      renderSettingsQueueTab();
    }
    else if (action === "copy-gas") copyGasCode();
    else if (action === "toggle-gas") toggleGasPreview();
    else if (action === "drive-connect") handleDriveConnect(btn);
    else if (action === "copy-sync-package") copySyncPackage();
    else if (action === "paste-sync-package") pasteSyncPackage();
    else if (action === "confirm-restore-package")
      handleConfirmRestorePackage(btn);
    else if (action === "drive-push") handleDrivePush(btn);
    else if (action === "drive-pull") handleDrivePull({ btn: btn });
    else if (action === "create-tm-snapshot") {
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
    } else if (action === "restore-tm-snapshot") {
      await restoreTimeMachineSnapshot(ds.snapId, btn);
    }
    else if (action === "download-html") downloadHtmlFile();
    else if (action === "archive-html-drive") archiveHtmlToDrive(btn);
    else if (action === "export-json-full") exportJsonFull(btn);
    else if (action === "export-json-lite") exportJsonLite(btn);
    else if (action === "trigger-import-json") {
      const fi = document.getElementById("lib-import-input");
      if (fi) fi.click();
    } else if (action === "run-selftest") await runSelfTest(btn);
    else if (action === "open-reset-dialog") openResetDialog();
    else if (action === "confirm-reset-all") confirmResetAll();
    else if (action === "slot-refresh") {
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
    } else if (action === "like") {
      const pid = ds && ds.id;
      if (!pid) return;
      if (!state.likes || typeof state.likes !== "object") state.likes = {};
      const newVal = !state.likes[pid];
      state.likes[pid] = newVal;
      persistIndexOnly();

      document.querySelectorAll('button[data-action="like"][data-id="' + CSS.escape(pid) + '"], [data-action="like"][data-id="' + pid + '"]').forEach(function(b) {
        b.classList.toggle("liked", newVal);
      });

      if (state.activeTab === "bookmarks" || state.activeTab === "mastered") {
        const _sy = window.scrollY;
        renderFeed(true);
        window.scrollTo(0, _sy);
      }
    } else if (action === "rt") {
      const pid = ds && ds.id;
      if (!pid) return;
      if (!state.retweets || typeof state.retweets !== "object") state.retweets = {};
      const newVal = !state.retweets[pid];
      state.retweets[pid] = newVal;
      persistIndexOnly();

      document.querySelectorAll('button[data-action="rt"][data-id="' + CSS.escape(pid) + '"], [data-action="rt"][data-id="' + pid + '"]').forEach(function(b) {
        b.classList.toggle("retweeted", newVal);
      });

      if (state.activeTab === "bookmarks" || state.activeTab === "mastered") {
        const _sy = window.scrollY;
        renderFeed(true);
        window.scrollTo(0, _sy);
      }
    } else if (action === "bookmark" || action === "bm") {
      const pid = ds && ds.id;
      if (!pid) return;
      if (!state.bookmarks || typeof state.bookmarks !== "object") state.bookmarks = {};
      if (!state.retweets || typeof state.retweets !== "object") state.retweets = {};
      if (!state.likes || typeof state.likes !== "object") state.likes = {};
      const newVal = !state.bookmarks[pid];
      state.bookmarks[pid] = newVal;
      state.retweets[pid] = newVal;
      state.likes[pid] = newVal;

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
    } else if (action === "quiz") {
      openQuizModal(ds.id);
    } else if (action === "quiz-answer") {
      handleQuizAnswer(
        ds.postId,
        parseInt(ds.qi, 10),
        parseInt(ds.oi, 10),
        btn,
      );
    } else if (action === "reels-answer") {
      handleReelsAnswer(btn);
    } else if (action === "open-lightbox") {
      const imgEl = btn && btn.querySelector("img");
      const fallbackSrc = imgEl ? (imgEl.currentSrc || imgEl.getAttribute("src") || "") : "";
      openLightbox(ds.id, ds.imgGuide, fallbackSrc, btn, ds.page ? parseInt(ds.page, 10) : null);
    } else if (action === "toggle-lightbox-guide") {
      toggleLightboxGuide();
    } else if (action === "lb-go-quiz") {
      closeModal("lightbox-modal");
      if (currentLightboxPostId) openQuizModal(currentLightboxPostId);
    } else if (action === "toggle-fb") {
      const pid = ds && ds.id;
      if (!pid) return;
      const panel = document.getElementById("fb-panel-" + pid);
      if (panel) {
        panel.classList.toggle("hidden");
      }
    } else if (action === "toggle-fb-tag") {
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
    } else if (action === "save-fb") {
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
    } else if (action === "toggle-mute-toast") {
      const on = btn
        ? !!btn.checked
        : localStorage.getItem("xstudy_mute_toasts") === "0";
      localStorage.setItem("xstudy_mute_toasts", on ? "1" : "0");
    } else if (action === "toggle-pregen-deep") {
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
    } else if (action === "next-chapter") {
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
          setTimeout(function () {
            pregenNextChapterDeep(_b.id, state.selectedChapterIdx);
          }, 1500);
        } else showToast("已是本書最後一章");
      }
    } else if (action === "replay-chapter") {
      const _b = getCurrentBook();
      if (_b && state.selectedChapterIdx >= 0)
        bumpChapterRound(_b.id, state.selectedChapterIdx);
      renderedRounds++;
      window._userClickedGoToTop = true;
      renderFeed(true);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (action === "toggle-auto-next-ch") {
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
    } else if (action === "open-ch-menu") {
      const existing = document.getElementById("ch-popover-menu");
      if (existing) {
        closeChPopover();
        return;
      }
      closeChPopover();
      const bookId = ds.bookId || (getCurrentBook() ? getCurrentBook().id : state.currentBookId);
      const chIdx = parseInt(ds.ch, 10);
      const book = state.books.find(function(b) { return String(b.id) === String(bookId); });
      if (!book) return;
      const ch = book.chapters.find(function(c, i) {
        const idx = c.index !== undefined && c.index !== null ? c.index : (c.idx !== undefined && c.idx !== null ? c.idx : i);
        return idx === chIdx;
      });
      if (!ch) return;
      const statKey = chKey(bookId, chIdx);
      const chStat = (state.chapterStats && state.chapterStats[statKey]) || {};
      const chRounds = chStat.rounds || 0;
      const hasRecord = chRounds > 0 || (chStat.answered || 0) > 0;

      const pencilIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
      const cycleIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>';
      const trashIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>';

      const _chCache = chapterCache[statKey];
      const _chReady = (_chCache && Array.isArray(_chCache.posts) && _chCache.posts.length > 0) || (ch.postCount || 0) > 0;
      const checkIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>';
      let menuHtml = [
        '  <button class="x-menu-item" data-action="menu-rename-ch" data-book-id="' + escapeHtml(bookId) + '" data-ch="' + chIdx + '" type="button">' + pencilIcon + ' 重新命名章節（含 AI）</button>',
        '  <button class="x-menu-item" data-action="menu-regen-density" data-book-id="' + escapeHtml(bookId) + '" data-ch="' + chIdx + '" type="button">' + cycleIcon + ' 換密度重寫（D1–D5）</button>',
      ];
      if (_chReady) {
        menuHtml.push('  <button class="x-menu-item" data-action="menu-audit-ch" data-book-id="' + escapeHtml(bookId) + '" data-ch="' + chIdx + '" type="button">' + checkIcon + ' 覆蓋率體檢（含頁圖）</button>');
      }
      if (hasRecord) {
        menuHtml.push('  <button class="x-menu-item danger" data-action="menu-reset-ch" data-book-id="' + escapeHtml(bookId) + '" data-ch="' + chIdx + '" type="button">' + trashIcon + ' 複習進度歸零</button>');
      }

      const popover = document.createElement("div");
      popover.id = "ch-popover-menu";
      popover.className = "x-popover-menu";
      popover.innerHTML = menuHtml.join("");
      document.body.appendChild(popover);

      if (btn && typeof btn.getBoundingClientRect === "function") {
        const rect = btn.getBoundingClientRect();
        const cz = parseFloat(getComputedStyle(popover).zoom) || 1;
        const vv = window.visualViewport;
        const vvOk = !!(vv && Math.abs((vv.scale || 1) - 1) < 0.01);
        const vw = (vvOk && vv.width) ? vv.width : window.innerWidth;
        const vh = (vvOk && vv.height) ? vv.height : window.innerHeight;
        const vvTop = vvOk ? (vv.offsetTop || 0) : 0;
        const vvLeft = vvOk ? (vv.offsetLeft || 0) : 0;
        const _saProbe = document.createElement("div");
        _saProbe.style.cssText = "position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);";
        document.body.appendChild(_saProbe);
        const _sa = getComputedStyle(_saProbe);
        const safeLeft = vvLeft + Math.max(12, parseFloat(_sa.paddingLeft) || 0);
        const safeRight = vvLeft + vw - Math.max(12, parseFloat(_sa.paddingRight) || 0);
        const safeTop = vvTop + Math.max(12, parseFloat(_sa.paddingTop) || 0);
        const safeBottom = vvTop + vh - Math.max(12, parseFloat(_sa.paddingBottom) || 0);
        if (_saProbe.parentNode) _saProbe.parentNode.removeChild(_saProbe);
        const availW = Math.max(120, Math.floor((safeRight - safeLeft) / cz));
        const capW = Math.min(240, availW);
        popover.style.minWidth = Math.min(172, capW) + "px";
        popover.style.maxWidth = capW + "px";
        popover.style.maxHeight = Math.max(80, Math.floor((safeBottom - safeTop) / cz)) + "px";
        const pRect = popover.getBoundingClientRect();
        let left = rect.left;
        let top = rect.bottom + 6;
        if (left + pRect.width > safeRight) {
          left = safeRight - pRect.width;
        }
        if (left < safeLeft) left = safeLeft;
        if (top + pRect.height > safeBottom) {
          top = rect.top - pRect.height - 6;
        }
        if (top < safeTop) top = safeTop;
        if (top + pRect.height > safeBottom) {
          top = Math.max(safeTop, safeBottom - pRect.height);
        }
        popover.style.left = (left / cz) + "px";
        popover.style.top = (top / cz) + "px";
      }
    } else if (action === "menu-rename-ch") {
      closeChPopover();
      closeCustomDialog();
      openRenameChapterDialog(ds.bookId, parseInt(ds.ch, 10));
    } else if (action === "menu-gen-ch") {
      closeChPopover();
      closeCustomDialog();
      const btnObj = { dataset: { bookId: ds.bookId, ch: ds.ch } };
      handleAction("gen-ch", btnObj);
    } else if (action === "menu-regen-density") {
      closeChPopover();
      openRegenDensityDialog(ds.bookId, parseInt(ds.ch, 10));
    } else if (action === "pick-regen-density") {
      const code = normalizeGenDensity(ds.density);
      window._pendingRegenDensity = code;
      document.querySelectorAll('[data-action="pick-regen-density"]').forEach(function (b) {
        b.classList.toggle("active", b.dataset && b.dataset.density === code);
      });
      const descEl = document.getElementById("regen-density-desc");
      if (descEl) descEl.textContent = GEN_DENSITY_PRESETS[code].desc;
    } else if (action === "confirm-regen-density") {
      const bookId = ds.bookId;
      const chIdx = parseInt(ds.ch, 10);
      const chosen = normalizeGenDensity(window._pendingRegenDensity || state.genDensity);
      const book = (state.books || []).find(function (b) { return String(b.id) === String(bookId); });
      closeCustomDialog();
      if (book && !isNaN(chIdx)) {
        const ch = findChapterByIdx(book, chIdx);
        const cache = chapterCache[chKey(book.id, chIdx)] || null;
        if (cache) cache.posts = [];
        if (ch) {
          ch.postCount = 0;
          if (ch.status === "ready") ch.status = "pending";
        }
        persistIndexOnly();
        enqueueChapters(book.id, [chIdx], { force: true, priority: true, density: chosen });
        showToast("已排入以「" + GEN_DENSITY_PRESETS[chosen].label + "」重寫本章");
      }
    } else if (action === "menu-audit-ch") {
      closeChPopover();
      auditChapterCoverage(ds.bookId, parseInt(ds.ch, 10), null);
    } else if (action === "audit-ch-coverage") {
      auditChapterCoverage(ds.bookId, parseInt(ds.ch, 10), btn);
    } else if (action === "view-ch-coverage") {
      openCoverageAuditDialog(ds.bookId, parseInt(ds.ch, 10));
    } else if (action === "view-ch-omitted") {
      openChapterOmittedDialog(ds.bookId, parseInt(ds.ch, 10));
    } else if (action === "close-ch-dialog") {
      closeCustomDialog();
    } else if (action === "menu-reset-ch") {
      closeChPopover();
      closeCustomDialog();
      const btnObj = { dataset: { bookId: ds.bookId, ch: ds.ch } };
      handleAction("reset-ch-rounds", btnObj);
    } else if (action === "deep") {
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
      if (btn) {
        btn.disabled = true;
        btn.dataset.loading = "1";
        btn.innerHTML = "生成詳細內容中...";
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
        if (state.customApiKey && state.customApiKey.trim()) {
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
            "- text: 120~250字的高含金量深入解析。以 **粗體** 標註核心關鍵詞、列點分明，點出底層機制、容易混淆的觀念或常考陷阱（嚴禁輸出 `<em>`、`<i>`、`<sub>`、`<sup>`、`<br>` 等原始 HTML 標籤，斜體一律用 Markdown `*斜體*`）。【雙語輸出鐵律】：所有解析內容一律以流暢繁體中文為主體，凡核心專有名詞、學術術語、英文縮寫或化學／生物／物理代號首次出現時，一律保留原文並採『English（中文）』格式表示（例如 Gibbs free energy（吉布斯自由能）、MCS（多選殖位點）），嚴禁整段英文或裸露未解釋的英文。【公式排版規則】：遇物理、數學、化學方程式或符號（如分數、積分、向量、希臘字母、上下標）時，須依學科語意核對並補齊 PDF 純文字抽取常遺漏的根號（`\\\\sqrt{...}`）、分式、次方與上下標（例如相對論勞倫茲因子分母必含 `\\\\sqrt{1-(v/c)^2}`），並使用標準 LaTeX 語法（行內用 $...$，獨立公式用 $$...$$）；輸出在 JSON 字串中所有反斜線皆須正確雙重跳脫（例如 \\\\sqrt、\\\\frac、\\\\Delta、\\\\theta）。",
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
        showToast("已生成並展開詳細內容！");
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
    } else if (action === "lib-filter-folder") {
      state.libFolderFilter = ds.fid;
      renderLibraryView();
    } else if (action === "lib-status-filter") {
      state.libStatusFilter = ds.status;
      renderLibraryView();
    } else if (action === "lib-open") {
      state.currentBookId = ds.bookId;
      selectDefaultChapterForCurrentBook();
      syncActiveChapterReadingState(state.currentBookId, state.selectedChapterIdx);
      persistIndexOnly();
      await loadBookChapters(getCurrentBook());
      closeModal("library-modal");
      renderChapterBar();
      renderFeed(true);
      updateHeader();
    } else if (action === "gen-first-and-swipe") {
      if (window._genRunning) {
        showToast("正在生成中，請稍候...");
        return;
      }
      const b = (state.books || []).find(function (x) {
        return x.id === ds.bookId;
      });
      if (!b || !Array.isArray(b.chapters) || !b.chapters.length) {
        showToast("此教材尚無章節資料");
        return;
      }
      state.currentBookId = b.id;
      selectDefaultChapterForCurrentBook();
      state.view = "home";
      state.activeTab = "recommend";
      syncTabActiveUI();
      closeModal("library-modal");
      updateHeader();
      renderChapterBar();
      renderFeed(true);

      const firstCh = b.chapters[0];
      const chIdx =
        firstCh.index !== undefined && firstCh.index !== null
          ? firstCh.index
          : firstCh.idx !== undefined && firstCh.idx !== null
            ? firstCh.idx
            : 0;

      window._genRunning = true;
      try {
        await generateChapterPosts(b, chIdx, { btn: btn });
      } finally {
        window._genRunning = false;
      }
    } else if (action === "open-ch") {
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
      persistIndexOnly();
      syncTabActiveUI();
      closeModal("library-modal");
      renderChapterBar();
      renderFeed(true);
      const curBook = getCurrentBook();
      if (curBook && state.selectedChapterIdx >= 0) {
        setTimeout(function () {
          pregenNextChapterDeep(curBook.id, state.selectedChapterIdx);
        }, 1500);
      }
    } else if (action === "gen-ch") {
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
    } else if (action === "lib-gen") {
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
    } else if (action === "stop-gen") {
      stopAllGeneration();
      showToast("已停止生成");
    } else if (action === "reset-ch-rounds") {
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
    } else if (action === "delete-folder") {
      const fid = ds.fid;
      const fname = ds.fname || "自訂資料夾";
      if (confirm("確定要刪除資料夾「" + fname + "」嗎？資料夾內的教材會自動移回「未分類」，不會被刪除。")) {
        deleteFolderById(fid);
      }
    } else if (action === "lib-gen-all") {
      await generateAllPendingChapters(btn);
    } else if (action === "rm-staged") {
      const sIdx = parseInt(ds.sidx, 10);
      const removed = stagedUploads.splice(sIdx, 1);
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
    } else if (action === "staged-move-top") {
      const sIdx = parseInt(ds.sidx, 10);
      reorderStagedUploads(sIdx, 0);
    } else if (action === "inline-new-folder") {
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
    } else if (action === "merge-staged-ch") {
      const s = parseInt(ds.sidx, 10),
        c = parseInt(ds.cidx, 10);
      if (stagedUploads[s] && Array.isArray(stagedUploads[s].chapters) && c > 0 && c < stagedUploads[s].chapters.length) {
        const chs = stagedUploads[s].chapters;
        const prev = chs[c - 1];
        const curr = chs[c];
        if (!prev || !curr) return;
        prev.endPage = Math.max(prev.endPage || 1, curr.endPage || prev.endPage || 1);
        const mergedRaw = [prev.rawText || "", curr.rawText || ""].filter(Boolean).join("\n\n").trim();
        prev.rawText = mergedRaw;
        prev.charCount = mergedRaw.length;
        const uniqNums = function (a, b) {
          return (Array.isArray(a) ? a : []).concat(Array.isArray(b) ? b : [])
            .filter(function (v, i, arr) { return arr.indexOf(v) === i; })
            .sort(function (x, y) { return x - y; });
        };
        prev.visualPages = uniqNums(prev.visualPages, curr.visualPages);
        prev.scannedPages = uniqNums(prev.scannedPages, curr.scannedPages);
        chs.splice(c, 1);
        chs.forEach(function (chItem, idx) {
          if (chItem) {
            chItem.index = idx;
            if (chItem.idx !== undefined) delete chItem.idx;
          }
        });
        renderStagedUploads();
      }
    } else if (action === "toggle-staged-expand") {
      const sIdx = parseInt(ds.sidx, 10);
      const item = stagedUploads[sIdx];
      if (item) {
        const cur = item._expanded !== undefined ? !!item._expanded : stagedUploads.length <= 1;
        item._expanded = !cur;
        renderStagedUploads();
      }
    } else if (action === "upload-commit-save" || action === "upload-commit-gen") {
      commitStagedUploads(btn);
    }
    else if (action === "pick-upload-files") {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = ".pdf,.txt";
      input.onchange = function () {
        if (input.files.length) parseFilesIntoStaged(input.files);
      };
      input.click();
    } else if (action === "open-new-folder") openNewFolderDialog();
    else if (action === "confirm-new-folder") {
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
    } else if (action === "ai-folder-emoji") {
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
    } else if (action === "ai-book-title") {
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
    } else if (action === "confirm-rename-book") {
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
    } else if (action === "ai-ch-title") {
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
    } else if (action === "confirm-rename-ch") {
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
    } else if (action === "open-rename-folder") openRenameFolderDialog();
    else if (action === "confirm-rename-folder") {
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
    } else if (action === "open-delete-folder") openDeleteFolderDialog();
    else if (action === "confirm-delete-folder") {
      deleteFolderById(state.libFolderFilter);
      closeCustomDialog();
    } else if (action === "open-book-menu") {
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
    } else if (action === "menu-move-book") {
      closeCustomDialog();
      openMoveBookDialog(ds.bookId);
    } else if (action === "menu-rename-book") {
      closeCustomDialog();
      openRenameBookDialog(ds.bookId);
    } else if (action === "menu-delete-book") {
      closeCustomDialog();
      openDeleteBookDialog(ds.bookId);
    } else if (action === "open-move-book") openMoveBookDialog(ds.bookId);
    else if (action === "confirm-move-book") {
      moveBookToFolder(ds.bookId, ds.fid);
      closeCustomDialog();
    } else if (action === "open-delete-book") openDeleteBookDialog(ds.bookId);
    else if (action === "confirm-delete-book") {
      await deleteBookCompletely(ds.bookId);
      renderLibraryView();
      closeCustomDialog();
    } else if (action === "set-font-size") {
      const size = ds.size || "sm";
      applyFontSize(size);
      const label = FONT_SCALE_NAMES[size] || "標準";
      showToast("介面縮放已切換為：" + label);
    } else if (typeof window[action] === "function") {
      window[action](ds);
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
            if (state.customApiKey && state.customApiKey.trim()) {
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
                "- text: 120~250字的高含金量深入解析。以 **粗體** 標註核心關鍵詞、列點分明，點出底層機制、容易混淆的觀念或常考陷阱（嚴禁輸出 `<em>`、`<i>`、`<sub>`、`<sup>`、`<br>` 等原始 HTML 標籤，斜體一律用 Markdown `*斜體*`）。【重要】：每則貼文務必產出 1 則實質有價值的深度解析，不可回傳空字串。【雙語輸出鐵律】：所有解析內容一律以流暢繁體中文為主體，凡核心專有名詞、學術術語、英文縮寫或化學／生物／物理代號首次出現時，一律保留原文並採『English（中文）』格式表示（例如 Gibbs free energy（吉布斯自由能）、MCS（多選殖位點）），嚴禁整段英文或裸露未解釋的英文。【公式排版規則】：遇物理、數學、化學方程式或符號（如分數、積分、向量、希臘字母、上下標）時，須依學科語意核對並補齊 PDF 純文字抽取常遺漏的根號（`\\\\sqrt{...}`）、分式、次方與上下標（例如相對論勞倫茲因子分母必含 `\\\\sqrt{1-(v/c)^2}`），並使用標準 LaTeX 語法（行內用 $...$，獨立公式用 $$...$$）；輸出在 JSON 字串中所有反斜線皆須正確雙重跳脫（例如 \\\\sqrt、\\\\frac、\\\\Delta、\\\\theta）。",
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
            if (!newThread && (!state.customApiKey || !state.customApiKey.trim())) {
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
      closeChPopover();
    }, { passive: true });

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
      if (e.target.closest("button")) return;
      const bookId = card.dataset.bookId;
      if (!bookId) return;

      state.currentBookId = bookId;
      selectDefaultChapterForCurrentBook();
      state.activeTab = "recommend";
      syncActiveChapterReadingState(state.currentBookId, state.selectedChapterIdx);
      persistIndexOnly();
      if (typeof syncTabActiveUI === "function") syncTabActiveUI();
      const b = getCurrentBook();
      if (b) {
        await loadBookChapters(b);
      }
      closeModal("library-modal");
      renderChapterBar();
      renderFeed(true);
      updateHeader();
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
    } catch (e) {}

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

    window.addEventListener("scroll", function () {
      if (state.activeTab !== "recommend") return;
      const dividers = document.querySelectorAll(".chapter-transition-divider");
      if (!dividers.length) return;
      let activeIdx = state.selectedChapterIdx;
      dividers.forEach(function (div) {
        const rect = div.getBoundingClientRect();
        if (rect.top <= 120) {
          const chIdx = parseInt(div.getAttribute("data-chapter-idx"), 10);
          if (!isNaN(chIdx)) activeIdx = chIdx;
        }
      });
      if (activeIdx !== state.selectedChapterIdx && activeIdx >= 0) {
        state.selectedChapterIdx = activeIdx;
        renderChapterBar();
        updateHeader();
      }
    }, { passive: true });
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
     var APP_VER = "v158";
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
        if (window._xstudyLogs.length > 30) {
          window._xstudyLogs.shift();
        }
      } catch (e) {}
    }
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
    window.copyDebugReport = function () {
      try {
        var lines = [];
        lines.push("=== X-STUDY DEBUG REPORT ===");
        lines.push("Time: " + new Date().toISOString());
        lines.push("Version: " + (typeof APP_VER !== "undefined" ? APP_VER : "unknown"));
        var model = (typeof state !== "undefined" && (state.currentModel || state.geminiModel)) || localStorage.getItem("xstudy_gemini_model") || "unknown";
        lines.push("Model: " + model);
        var rawKey = "";
        try {
          rawKey = (typeof state !== "undefined" && state.customApiKey) || localStorage.getItem("xstudy_gemini_api_key") || "";
        } catch (e) {}
        var keyFormat = rawKey ? (rawKey.indexOf("AIza") === 0 ? "AIza... (length: " + rawKey.length + ")" : "Non-AIza / Custom (length: " + rawKey.length + ")") : "Not Set";
        lines.push("API Key Format: " + keyFormat);
        lines.push("--- Error Logs (Latest " + (window._xstudyLogs ? window._xstudyLogs.length : 0) + ") ---");
        if (window._xstudyLogs && window._xstudyLogs.length > 0) {
          window._xstudyLogs.forEach(function (l, i) {
            lines.push("[" + (i + 1) + "] " + l.time + " [" + l.type + "] " + l.message + (l.stack ? "\n    Stack: " + l.stack : ""));
          });
        } else {
          lines.push("No logs recorded.");
        }
        var reportText = lines.join("\n");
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
    showToast("已中止重新切分，原有章節維持不變");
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
  function renderSettingsQueueTab() {
    const host = document.getElementById("settings-queue-container");
    if (!host) return;
    const bookMap = Object.create(null);
    (Array.isArray(state.books) ? state.books : []).forEach(function (x) {
      if (x && x.id !== undefined) bookMap[String(x.id)] = x;
    });
    const resplit = window.__activeResplitTask || null;
    const gripSvg = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="3.5" r="1.2"/><circle cx="11" cy="3.5" r="1.2"/><circle cx="5" cy="8" r="1.2"/><circle cx="11" cy="8" r="1.2"/><circle cx="5" cy="12.5" r="1.2"/><circle cx="11" cy="12.5" r="1.2"/></svg>';
    const parts = [];
    parts.push('<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-bottom:8px;border-bottom:1px solid var(--border);"><div style="font-weight:700;font-size:14px;">執行佇列與診斷</div><div style="display:flex;gap:6px;flex-wrap:wrap;">');
    if (genQueue.length > 0 && !activeGenTask) parts.push('<button type="button" class="btn btn-primary" style="padding:5px 10px;font-size:12px;" data-action="queue-resume-all">繼續執行 (' + genQueue.length + ')</button>');
    if (activeGenTask || genQueue.length > 0) parts.push('<button type="button" class="btn btn-ghost" style="padding:5px 10px;font-size:12px;" data-action="queue-stop-all">暫停</button>');
    if (genQueue.length > 0) parts.push('<button type="button" class="btn btn-ghost" style="padding:5px 10px;font-size:12px;color:#e0245e;" data-action="queue-clear-all">清空排隊</button>');
    parts.push('</div></div>');

    if (aiSplittingBookIds.size > 0) {
      aiSplittingBookIds.forEach(function (bid) {
        const ab = bookMap[String(bid)] || null;
        const abTitle = ab ? (ab.title || ab.id) : bid;
        parts.push('<div style="border:1px solid var(--xblue);border-radius:12px;padding:10px 12px;background:var(--xblue-soft);display:flex;align-items:center;justify-content:space-between;gap:8px;"><div style="min-width:0;"><div style="font-size:12px;color:var(--xblue);font-weight:700;">正在背景進行 AI 語意切章與命名</div><div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(abTitle) + '</div><div style="font-size:12px;color:var(--muted);">完成後將自動開始生成前 2 章…</div></div></div>');
      });
    }

    if (resplit) {
      const sec = Math.max(0, Math.floor((Date.now() - resplit.startedAt) / 1000));
      parts.push('<div style="border:1px solid var(--xblue);border-radius:12px;padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;"><div style="min-width:0;"><div style="font-size:12px;color:var(--xblue);font-weight:700;">重切分進行中 · <span data-resplit-live-sec="1">' + sec + 's</span></div><div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(resplit.bookTitle) + '</div><div style="font-size:12px;color:var(--muted);">階段：' + escapeHtml(resplit.stage) + '</div></div><button type="button" class="btn btn-ghost" style="padding:4px 10px;font-size:12px;color:#e0245e;flex-shrink:0;" data-action="abort-resplit-task">中止</button></div>');
    }

    if (activeGenTask) {
      const b = bookMap[String(activeGenTask.bookId)] || null;
      const bTitle = b ? (b.title || b.id) : activeGenTask.bookId;
      const ch = findChapterByIdx(b, activeGenTask.chapterIdx);
      const chTitle = ch ? (ch.title || ("第 " + (Number(activeGenTask.chapterIdx) + 1) + " 章")) : ("第 " + (Number(activeGenTask.chapterIdx) + 1) + " 章");
      const sec = activeGenStartedAt ? Math.max(0, Math.floor((Date.now() - activeGenStartedAt) / 1000)) : 0;
      const aw = typeof estimateWaitForTarget === "function" ? estimateWaitForTarget(activeGenTask.bookId, activeGenTask.chapterIdx) : null;
      const activeEtaTxt = aw
        ? (aw.isOverEstimate ? "生成較久，持續處理中" : ("整章預計還需 " + formatDurationShort(aw.fullRemainingMs)))
        : "計算中";
      parts.push('<div style="border:1px solid var(--border);border-radius:12px;padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;"><div style="min-width:0;"><div style="font-size:12px;color:var(--xblue);font-weight:700;">生成中 · 已耗時 <span data-queue-live-sec="1">' + sec + 's</span> · <span data-queue-live-eta="1">' + escapeHtml(activeEtaTxt) + '</span></div><div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(bTitle) + '</div><div style="font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(chTitle) + '</div></div><div style="display:flex;gap:6px;flex-shrink:0;"><button type="button" class="btn btn-ghost" style="padding:4px 10px;font-size:12px;color:#e0245e;" data-action="queue-abort-active">中止本章</button><button type="button" class="btn btn-ghost" style="padding:4px 10px;font-size:12px;" data-action="queue-stop-all">暫停</button></div></div>');
    }

    parts.push('<div style="font-size:12.5px;font-weight:700;color:var(--muted);margin-top:4px;">待處理佇列（' + genQueue.length + '）— 按住把手或長按整列可拖曳排序</div>');
    if (genQueue.length === 0) {
      parts.push('<div style="font-size:13px;color:var(--muted);padding:12px;text-align:center;border:1px dashed var(--border);border-radius:10px;">目前無待處理章節</div>');
    } else {
      let cumMs = 0;
      if (activeGenTask && typeof estimateChapterMs === "function") {
        const ab = bookMap[String(activeGenTask.bookId)];
        const aEst = ab ? estimateChapterMs(ab, activeGenTask.chapterIdx) : 18000;
        const aElapsed = activeGenStartedAt > 0 ? Math.max(0, Date.now() - activeGenStartedAt) : 0;
        cumMs = Math.max(5000, aEst - aElapsed);
      }
      const QUEUE_PREVIEW_LIMIT = 50;
      if (genQueue.length <= QUEUE_PREVIEW_LIMIT) settingsQueueShowAll = false;
      const visibleCount = settingsQueueShowAll ? genQueue.length : Math.min(genQueue.length, QUEUE_PREVIEW_LIMIT);
      parts.push('<div id="settings-queue-list" style="display:flex;flex-direction:column;gap:6px;">');
      for (let idx = 0; idx < visibleCount; idx++) {
        const item = genQueue[idx];
        const b = bookMap[String(item.bookId)];
        const bTitle = b ? (b.title || b.id) : item.bookId;
        const ch = findChapterByIdx(b, item.chapterIdx);
        const chTitle = ch ? (ch.title || ("第 " + (Number(item.chapterIdx) + 1) + " 章")) : ("第 " + (Number(item.chapterIdx) + 1) + " 章");
        const itemMs = typeof estimateChapterMs === "function" ? (b ? estimateChapterMs(b, item.chapterIdx) : 18000) : 0;
        cumMs += itemMs;
        const qEtaTxt = cumMs > 0 ? (" · 預計 " + formatDurationShort(cumMs) + " 後完成") : "";
        parts.push('<div class="queue-drag-row" data-qidx="' + idx + '" style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--bg);user-select:none;"><span class="queue-drag-handle" data-qidx="' + idx + '" title="拖曳調整順序" style="cursor:grab;touch-action:none;color:var(--muted);display:inline-flex;align-items:center;padding:4px 2px;flex-shrink:0;">' + gripSvg + '</span><div style="flex:1;min-width:0;"><div style="font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(bTitle) + '</div><div style="font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(chTitle + qEtaTxt) + '</div></div>' + (idx > 0 ? '<button type="button" class="btn btn-ghost" style="padding:2px 6px;font-size:11.5px;color:var(--xblue);flex-shrink:0;" data-action="queue-move-top" data-qidx="' + idx + '">置頂</button>' : '') + '<button type="button" class="btn btn-ghost" style="padding:2px 6px;font-size:11.5px;color:var(--muted);flex-shrink:0;" data-action="queue-remove-item" data-qidx="' + idx + '">移除</button></div>');
      }
      parts.push('</div>');
      if (!settingsQueueShowAll && genQueue.length > QUEUE_PREVIEW_LIMIT) {
        parts.push('<button type="button" class="btn btn-ghost" style="width:100%;padding:8px;font-size:12.5px;margin-top:4px;border:1px dashed var(--border);" data-action="queue-show-all">展開全部（還有 ' + (genQueue.length - QUEUE_PREVIEW_LIMIT) + ' 筆待處理）</button>');
      } else if (settingsQueueShowAll && genQueue.length > QUEUE_PREVIEW_LIMIT) {
        parts.push('<button type="button" class="btn btn-ghost" style="width:100%;padding:8px;font-size:12.5px;margin-top:4px;border:1px dashed var(--border);" data-action="queue-collapse-list">收合為只顯示前 50 筆</button>');
      }
    }

    const errs = Array.isArray(genErrorLogs) ? genErrorLogs : [];
    const failedList = Array.isArray(genFailedTasks) ? genFailedTasks : [];
    if (errs.length > 0 || failedList.length > 0) {
      parts.push('<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:8px;"><span style="font-size:12.5px;font-weight:700;color:#e0245e;">錯誤與診斷（' + errs.length + '）</span><div style="display:flex;gap:6px;flex-wrap:wrap;">' + (failedList.length > 0 ? '<button type="button" class="btn btn-primary" style="padding:2px 8px;font-size:11.5px;" data-action="retry-failed-gen">重試失敗章節 (' + failedList.length + ')</button>' : '') + '<button type="button" class="btn btn-ghost" style="padding:2px 8px;font-size:11.5px;" data-action="copy-gen-error-log">複製診斷報告</button><button type="button" class="btn btn-ghost" style="padding:2px 6px;font-size:11.5px;" data-action="queue-clear-errors">清除紀錄</button></div></div>');
      if (errs.length > 0) {
        parts.push('<div style="display:flex;flex-direction:column;gap:6px;">');
        errs.slice(-8).reverse().forEach(function (e) {
          parts.push('<div style="font-size:12px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;color:var(--muted);">' + escapeHtml((e.bookTitle || e.bookId || "") + " · " + (e.message || e.error || "未知錯誤")) + '</div>');
        });
        parts.push('</div>');
      }
    }

    host.innerHTML = parts.join("");
    bindQueueDragHandlers();
    syncSettingsQueueTicker();
  }

  let _settingsQueueTickerId = null;
  function syncSettingsQueueTicker() {
    const stModal = document.getElementById("settings-modal");
    const stQueuePanel = document.getElementById("stab-queue");
    const isTabOpen = !!(stModal && !stModal.classList.contains("hidden") && stQueuePanel && !stQueuePanel.classList.contains("hidden"));
    const hasWork = !!(activeGenTask || window.__activeResplitTask || (typeof aiSplittingBookIds !== "undefined" && aiSplittingBookIds.size > 0));
    if (!isTabOpen || !hasWork) {
      if (_settingsQueueTickerId) {
        clearInterval(_settingsQueueTickerId);
        _settingsQueueTickerId = null;
      }
      return;
    }
    if (_settingsQueueTickerId) return;
    _settingsQueueTickerId = setInterval(function () {
      const m = document.getElementById("settings-modal");
      const p = document.getElementById("stab-queue");
      const stillOpen = !!(m && !m.classList.contains("hidden") && p && !p.classList.contains("hidden"));
      const stillWorking = !!(activeGenTask || window.__activeResplitTask || (typeof aiSplittingBookIds !== "undefined" && aiSplittingBookIds.size > 0));
      if (!stillOpen || !stillWorking) {
        clearInterval(_settingsQueueTickerId);
        _settingsQueueTickerId = null;
        return;
      }
      const host = document.getElementById("settings-queue-container");
      if (!host) return;
      if (activeGenTask) {
        const secEl = host.querySelector("[data-queue-live-sec]");
        if (secEl && activeGenStartedAt) {
          secEl.textContent = Math.max(0, Math.floor((Date.now() - activeGenStartedAt) / 1000)) + "s";
        }
        const etaEl = host.querySelector("[data-queue-live-eta]");
        if (etaEl && typeof estimateWaitForTarget === "function") {
          const aw = estimateWaitForTarget(activeGenTask.bookId, activeGenTask.chapterIdx);
          etaEl.textContent = aw
            ? (aw.isOverEstimate ? "生成較久，持續處理中" : ("整章預計還需 " + formatDurationShort(aw.fullRemainingMs)))
            : "計算中";
        }
      }
      if (window.__activeResplitTask) {
        const rEl = host.querySelector("[data-resplit-live-sec]");
        if (rEl) {
          rEl.textContent = Math.max(0, Math.floor((Date.now() - window.__activeResplitTask.startedAt) / 1000)) + "s";
        }
      }
    }, 1000);
  }

  function bindQueueDragHandlers() {
    const list = document.getElementById("settings-queue-list");
    if (!list || list.__dragBound) return;
    list.__dragBound = true;
    let dragFrom = -1, dragOver = -1;
    let longPressTimer = null;
    let startX = 0, startY = 0;
    let suppressQueueClickUntil = 0;

    function startQueueDrag(row, captureEl, pointerId) {
      if (!row || !row.isConnected) return;
      isQueueDragging = true;
      dragFrom = parseInt(row.dataset.qidx, 10);
      dragOver = dragFrom;
      row.style.opacity = "0.55";
      row.style.borderColor = "var(--xblue)";
      if (captureEl && captureEl.setPointerCapture && pointerId !== undefined) {
        try { captureEl.setPointerCapture(pointerId); } catch (_) {}
      }
    }

    list.addEventListener("pointerdown", function () {
      suppressQueueClickUntil = 0;
    }, true);

    list.addEventListener("click", function (ev) {
      if (suppressQueueClickUntil && Date.now() < suppressQueueClickUntil) {
        ev.stopImmediatePropagation();
        ev.preventDefault();
        suppressQueueClickUntil = 0;
      }
    }, true);

    list.addEventListener("pointerdown", function (ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      const handle = ev.target && ev.target.closest ? ev.target.closest(".queue-drag-handle") : null;
      if (handle) {
        ev.preventDefault();
        const row = handle.closest(".queue-drag-row");
        startQueueDrag(row, handle, ev.pointerId);
        return;
      }
      if (ev.target && ev.target.closest && ev.target.closest("button, input, select, a")) return;
      const row = ev.target && ev.target.closest ? ev.target.closest(".queue-drag-row") : null;
      if (!row) return;
      if (longPressTimer) clearTimeout(longPressTimer);
      startX = ev.clientX;
      startY = ev.clientY;
      const pid = ev.pointerId;
      longPressTimer = setTimeout(function () {
        longPressTimer = null;
        if (typeof navigator !== "undefined" && navigator.vibrate) {
          try { navigator.vibrate(15); } catch (_) {}
        }
        startQueueDrag(row, row, pid);
      }, 280);
    });

    list.addEventListener("pointermove", function (ev) {
      if (longPressTimer && dragFrom < 0) {
        if (Math.abs(ev.clientX - startX) > 8 || Math.abs(ev.clientY - startY) > 8) {
          clearTimeout(longPressTimer);
          longPressTimer = null;
        }
        return;
      }
      if (dragFrom < 0) return;
      const rows = list.querySelectorAll(".queue-drag-row");
      let targetIdx = dragOver;
      rows.forEach(function (r, idx) {
        const rect = r.getBoundingClientRect ? r.getBoundingClientRect() : null;
        if (rect && ev.clientY >= rect.top && ev.clientY <= rect.bottom) targetIdx = idx;
        r.style.borderColor = "var(--border)";
      });
      dragOver = targetIdx;
      if (rows[dragOver]) rows[dragOver].style.borderColor = "var(--xblue)";
    });

    list.addEventListener("touchmove", function (ev) {
      if (dragFrom >= 0 && ev.cancelable) ev.preventDefault();
    }, { passive: false });

    function finishDrag() {
      if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
      if (dragFrom < 0) return;
      const f = dragFrom, t = dragOver;
      dragFrom = -1; dragOver = -1;
      isQueueDragging = false;
      suppressQueueClickUntil = Date.now() + 350;
      if (f !== t && t >= 0) reorderGenQueue(f, t); else renderSettingsQueueTab();
    }
    list.addEventListener("pointerup", finishDrag);
    list.addEventListener("pointercancel", finishDrag);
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
      } catch (e) {}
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
    opts = opts || {};
    if (opts.silent || typeof document === "undefined") {
      return { update: function () {}, stop: function () {} };
    }
    const reportEl = document.getElementById("drive-health-report");
    const btn = (btnSelector && document.querySelector) ? document.querySelector(btnSelector) : null;
    const origText = btn ? btn.textContent : "";
    const startedAt = Date.now();
    let phase = "準備執行中...";
    let stopped = false;
    if (btn) { btn.disabled = true; btn.style.opacity = "0.6"; if (busyLabel) btn.textContent = busyLabel; }
    const paint = function (txt) {
      if (txt) phase = txt;
      if (stopped || !reportEl) return;
      const sec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      reportEl.innerHTML = "<div style=\"padding:10px 12px; border:1px solid var(--border); border-left:3px solid var(--xblue); border-radius:8px; background:var(--bg-soft); color:var(--text);\">" +
        "<div style=\"font-weight:700; font-size:12.5px; color:var(--xblue);\">" + escapeHtml(title) + "（已耗時 " + sec + " 秒）</div>" +
        "<div style=\"font-size:12px; color:var(--text-muted); margin-top:4px;\">" + escapeHtml(phase) + "</div>" +
      "</div>";
    };
    paint(phase);
    const timer = setInterval(function () { paint(); }, 1000);
    return {
      update: function (txt) { paint(txt); },
      stop: function () {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        if (btn) { btn.disabled = false; btn.style.opacity = ""; btn.textContent = origText; }
      }
    };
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
    return 158;
  }

  function detectSyncRegression(remoteIdx) {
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
    state.books.forEach(function (lb) {
      const key = String(lb.id);
      if (!remoteMap[key] && dirtyMap[key]) unsyncedDropCount++;
    });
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
    } catch (e) {}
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
