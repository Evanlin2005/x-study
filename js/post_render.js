(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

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
      for (let i = 0; i < src.length; i++) {
        hash = (hash * 31 + src.charCodeAt(i)) | 0;
      }
      return FALLBACK_EMOJIS[Math.abs(hash) % FALLBACK_EMOJIS.length];
    }
    return s;
  }

  function stablePostFallbackId(p, idx) {
    const seed =
      String(p.chapter || p.chapterLabel || "") +
      "::" +
      String(p.sourcePage || "") +
      "::" +
      String(p.text || p.content || "").slice(0, 80) +
      "::" +
      idx;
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
          let sp = p.sourcePage ? parseInt(p.sourcePage, 10) : null;
          if (!sp && Array.isArray(p.sourcePages) && p.sourcePages.length) {
            sp = parseInt(p.sourcePages[0], 10) || null;
          }
          return sp;
        })(),
        sourcePages: (function () {
          let arr = Array.isArray(p.sourcePages)
            ? p.sourcePages
                .map(function (n) { return parseInt(n, 10); })
                .filter(function (n, i, a) { return !isNaN(n) && n > 0 && a.indexOf(n) === i; })
                .slice(0, 4)
            : [];
          const sp = p.sourcePage ? parseInt(p.sourcePage, 10) : null;
          if (!arr.length && sp && !isNaN(sp) && sp > 0) arr = [sp];
          return arr;
        })(),
        needsImage: !!p.needsImage,
        imageCaption: p.imageCaption || "",
        imageGuides: Array.isArray(p.imageGuides)
          ? p.imageGuides
              .map(function (g) {
                if (!g || typeof g !== "object") return null;
                const pg = parseInt(g.page, 10);
                if (isNaN(pg) || pg <= 0) return null;
                return {
                  page: pg,
                  caption: String(g.caption || "").trim(),
                  guide: String(g.guide || "").trim(),
                };
              })
              .filter(Boolean)
              .slice(0, 4)
          : undefined,
        quote: quoteRaw
          ? {
              avatar: sanitizeAvatar(
                quoteRaw.avatar,
                quoteRaw.author || quoteRaw.authorName || "q"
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
    let e = String(expr || "");
    const textStore = [];
    let textCounter = 0;
    // 須在 .trim() 之前還原被 JSON 吃成開頭控制字元（\n, \t, \f, \b, \r）的 LaTeX 指令
    e = e
      .replace(/\x0crac/g, function () { return "\\frac"; })
      .replace(/\x0c(orall|lat)\b/g, function (_, w) { return "\\f" + w; })
      .replace(/\\rac(?=\s*[\{\da-zA-Z])/g, function () { return "\\frac"; })
      .replace(/\x09(imes|heta|ext|au|anh|an|op|riangle|herefore|ilde|frac|o\b)/g, function (_, w) { return "\\t" + w; })
      .replace(/\x08(Big|eta|ar|egin|inom|oxed|ullet|ot|oldsymbol|ig|mod)/g, function (_, w) { return "\\b" + w; })
      .replace(/\x0d(ight|ho|angle|floor|ceil)/g, function (_, w) { return "\\r" + w; })
      .replace(
        /(?:\r?\n)\s*(neq|ne|notin|nabla|nu|neg|ni|nmid|nparallel|nsim|nsimeq|nsubseteq|nsupseteq|napprox|ncong|nexists|nleq|ngeq|nless|ngtr|natural|eq|e|otin|abla|u|eg|i|mid|parallel|sim|simeq|subseteq|supseteq|subset|supset|approx|cong|exists|leq|geq|less|gtr|atural)\b/g,
        function (_, cmd) {
          if (/^n(?:eq|e|otin|abla|u|eg|i|mid|parallel|sim|simeq|subseteq|supseteq|approx|cong|exists|leq|geq|less|gtr|atural)$/.test(cmd)) {
            return " \\" + cmd;
          }
          return " \\n" + cmd;
        }
      );
    e = e.trim();
    e = e.replace(/\\(?:text|mathrm)\s*\{[^}]*\}/g, function (match) {
      const ph = "@@KTEXT_" + (textCounter++) + "@@";
      textStore.push(match);
      return ph;
    });

    e = e.replace(/\r?\n/g, " ");
    e = e.replace(/(?<!\\)\bfrac(\d)(\d)/g, function (_, d1, d2) { return "\\frac{" + d1 + "}{" + d2 + "}"; });
    e = e.replace(/(?<!\\)\bfrac(?=[\s0123456789{])/g, function () { return "\\frac"; });
    e = e.replace(/(?<!\\)\bsqrt(?=\s*[\{\[\(0-9a-zA-Z])/g, function () { return "\\sqrt"; });
    e = e.replace(/(?<!\\)\b(lambda|mu|sigma|gamma|phi|psi|pi|tau|epsilon|nabla|partial|infty|pm|approx|neq|leq|geq|vec|hat|bar|omega|theta|alpha|beta|Delta|cdot|times)\b/g, function (_, w) { return "\\" + w; });

    textStore.forEach(function (item, idx) {
      e = e.split("@@KTEXT_" + idx + "@@").join(item);
    });
    return e.trim();
  }

  function renderHighlightText(text) {
    const raw0 = String(text || "");
    const raw = raw0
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

    const brokenNCmdRe = /(?:\r?\n)\s*(?:eq|e|otin|abla|u|eg|i|mid|parallel|sim|simeq|subseteq|supseteq|subset|supset|approx|cong|exists|leq|geq|less|gtr|atural)\b/;
    const leadingBrokenCtrlRe = /^(?:\r?\n\s*(?:eq|e|otin|abla|u|eg|i|mid|parallel|sim|simeq|subseteq|supseteq|subset|supset|approx|cong|exists|leq|geq|less|gtr|atural)\b|\x09(?:imes|heta|ext|au|anh|an|op|riangle|herefore|ilde|frac|o\b)|\x0c(?:rac|orall|lat)|\x08(?:Big|eta|ar|egin|inom|oxed|ullet|ot|oldsymbol|ig|mod)|\x0d(?:ight|ho|angle|floor|ceil))/;
    const mathFeatureRe = /[\\^_=|+\-\{\}<>]/;
    const inlineMathRegex = /(?<!\\)\$(?!\$)(?! )([^\$]{0,179}[^\s\$])\$(?!\d)/g;
    processed = processed.replace(inlineMathRegex, function (match, expr) {
      if (/^[\t\f\b\r\n]/.test(expr) && !leadingBrokenCtrlRe.test(expr)) return match;
      if (/\r?\n/.test(expr)) {
        if (/\r?\n\s*\r?\n/.test(expr)) return match;
        if (/[。！？]/.test(expr)) return match;
        if (!mathFeatureRe.test(expr) && !brokenNCmdRe.test(expr)) return match;
      }
      const placeholder = "@@KMATH_" + (counter++) + "@@";
      mathStore.push({ expr: fixMathExpr(expr), displayMode: false });
      return placeholder;
    });

    processed = processed.replace(/(?<!\n)([：。！？])\s*([1-5]\.)/g, "$1\n$2");

    const escaped = escapeHtml(processed);
    let highlighted = escaped
      .replace(/&lt;strong&gt;/gi, "<strong>")
      .replace(/&lt;\/strong&gt;/gi, "</strong>")
      .replace(/&lt;em&gt;/gi, "<em>")
      .replace(/&lt;\/em&gt;/gi, "</em>")
      .replace(/&lt;i&gt;/gi, "<i>")
      .replace(/&lt;\/i&gt;/gi, "</i>")
      .replace(/&lt;sub&gt;/gi, "<sub>")
      .replace(/&lt;\/sub&gt;/gi, "</sub>")
      .replace(/&lt;sup&gt;/gi, "<sup>")
      .replace(/&lt;\/sup&gt;/gi, "</sup>")
      .replace(/```(?:[\w-]+)?[ \t]*\r?\n?([\s\S]*?)```/g, function (_, inner) {
        return '<div class="post-md-code">' + inner.replace(/^\r?\n+|\r?\n+$/g, "") + "</div>";
      })
      .replace(/^[ \t]*(?:---+|___+|\*\*\*+)[ \t]*$/gm, '<hr class="post-md-hr">')
      .replace(/^[ \t]*&gt;[ \t]+(.+)$/gm, '<div class="post-md-quote">$1</div>')
      .replace(/^[ \t]*#{1,4}[ \t]+(.+?)[ \t]*$/gm, '<div class="post-md-h">$1</div>')
      .replace(/^[ \t]*[-*][ \t]+(.+)$/gm, '<div class="post-md-li"><span class="post-md-bullet" aria-hidden="true">•</span><span class="post-md-li-text">$1</span></div>')
      .replace(/`([^`\r\n]+)`/g, '<span class="post-md-term">$1</span>')
      .replace(/`/g, "")
      .replace(/~~([^~\r\n]+?)~~/g, "<del>$1</del>")
      .replace(/__([^_\r\n]+?)__/g, "<strong>$1</strong>")
      .replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(?<!\*)\*([^\s*][^*]*?[^\s*]|[^\s*])\*(?!\*)/g, "<em>$1</em>")
      .replace(/【([^】]+)】/g, "<strong>$1</strong>");

    highlighted = highlighted.replace(/(<[^>]+>)|(@@KMATH_\d+@@)|(\b([A-Za-zωαβθτμλΔ])_([A-Za-z0-9]{1,3})\b)/g, function (match, tag, kmath, subMatch, l, sub) {
      if (tag || kmath) return match;
      return l + "<sub>" + sub + "</sub>";
    });

    // 必須在展開 KaTeX SVG/MathML 之前將正文換行轉為 <br>，防止破壞 <svg><path d="..."> 內建換行
    highlighted = highlighted
      .replace(/\r?\n(?=<div class="post-md-(?:h|li|code|quote)"|<hr class="post-md-hr")/g, "")
      .replace(/(<\/div>|<hr class="post-md-hr">)\r?\n/g, "$1")
      .replace(/\r?\n/g, "<br>");

    const katexObj = global.katex || (typeof window !== "undefined" ? window.katex : undefined);
    mathStore.forEach(function (item, idx) {
      const placeholder = "@@KMATH_" + idx + "@@";
      let rendered = "";
      if (typeof katexObj !== "undefined") {
        try {
          rendered = katexObj.renderToString(item.expr, {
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

    return highlighted;
  }

  function cleanImgGuideBoilerplate(str) {
    let s = String(str || "");
    if (!s) return "";
    // 保守濾除既有的「請點開大圖核對／請放大核對／請放大查看」整句或括號冗餘提醒
    s = s.replace(/[（(][^）)]*(?:請?點開大圖核對|請?放大核對|請?放大查看)[^）)]*[）)]/g, "");
    s = s.replace(/[^。！？\r\n]*(?:請?點開大圖核對|請?放大核對|請?放大查看)[^。！？\r\n]*[。！？]?/g, "");
    s = s.replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ").trim();
    return s;
  }

  function splitImgGuide(text) {
    if (!text) return { body: "", guide: "" };
    const raw = String(text);
    const parts = raw.split(/\r?\n\s*\r?\n/);
    const bodyParts = [];
    const guideParts = [];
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

    // Backward-compatible fallback for older posts without leading picture emoji
    const fallbackRe = /^\*{0,2}(?:這張原文怎麼看|原文圖表導讀|原文圖說|圖表導讀|圖說)\s*[:：]/;
    const fbBody = [];
    const fbGuide = [];
    let fbFound = false;
    parts.forEach(function (p) {
      if (!fbFound && fallbackRe.test(p.trim())) {
        fbFound = true;
        fbGuide.push(p);
      } else if (fbFound) {
        fbGuide.push(p);
      } else {
        fbBody.push(p);
      }
    });
    if (fbFound && fbGuide.length > 0) {
      return {
        body: fbBody.join("\n\n").trim(),
        guide: fbGuide.join("\n\n").trim(),
      };
    }

    return { body: raw, guide: "" };
  }

  function createTweetHTML(post, isPinned, ctx) {
    const c = ctx || {};
    const bmed = !!c.bmed;
    const passed = !!c.passed;
    const qCount = (post.quizzes || []).length;
    const hasFb = !!c.hasFb;
    const threads = Array.isArray(c.threads) ? c.threads : [];
    const postImgs = Array.isArray(c.postImgs) ? c.postImgs : [];
    const { body, guide } = splitImgGuide(post.text);
    const hasValidImage = postImgs.length > 0;
    const isExp = !!c.isExpanded;
    const hasTh = threads.length > 0;

    return [
      '<article class="tweet-card ' +
        (isPinned ? "pinned-gold" : "") +
        '" data-post-id="' +
        escapeHtml(post.id) +
        '"' + (post.isCoverageSupplement ? ' data-cov-supplement="1"' : "") + ">",
      '  <div class="avatar-col">',
      '    <div class="avatar">' +
        escapeHtml(sanitizeAvatar(post.avatar, post.author)) +
        "</div>",
      hasTh ? '    <div class="thread-line"></div>' : "",
      "  </div>",
      '  <div class="tweet-body">',
      isPinned
        ? '    <div style="font-size:11px; font-weight:800; color:#d97706; margin-bottom:4px;">拉霸必考置頂突擊</div>'
        : (post.isCoverageSupplement
          ? '    <div style="font-size:11px; font-weight:700; color:var(--xblue); margin-bottom:4px;">覆蓋率補遺</div>'
          : ""),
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
                      '" data-img-guide="' + escapeHtml(im.guide || guide) +
                      '" type="button">' +
                      '<img class="media-img" src="' + im.url + '" alt="原文圖表 P.' + im.page + '" loading="eager" decoding="sync" />' +
                      "</button>"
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
        "<svg class=\"x-ico\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z\"/><line x1=\"4\" y1=\"22\" x2=\"4\" y2=\"15\"/></svg>" +
        "</button>",
      "    </div>",
      c.feedbackPanelHTML || "",
      !hasTh && post.threadsChecked === true
        ? ""
        : [
            '    <div class="deep-dive-row">',
            '      <button class="deep-btn" data-action="deep" data-id="' +
              escapeHtml(post.id) +
              '" type="button"><svg class="x-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke=\"currentColor\" stroke-width=\"1.9\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><polyline points="' + (isExp && hasTh ? "6 15 12 9 18 15" : "6 9 12 15 18 9") + '"/></svg><span>' + (isExp && hasTh ? "收合" : "展開") + "</span></button>",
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
          ].join(""),
      "  </div>",
      "</article>",
    ].join("");
  }

  XS.postRender = {
    FALLBACK_EMOJIS: FALLBACK_EMOJIS,
    sanitizeAvatar: sanitizeAvatar,
    stablePostFallbackId: stablePostFallbackId,
    sanitizePosts: sanitizePosts,
    computeContentHash: computeContentHash,
    escapeHtml: escapeHtml,
    fixMathExpr: fixMathExpr,
    renderHighlightText: renderHighlightText,
    cleanImgGuideBoilerplate: cleanImgGuideBoilerplate,
    splitImgGuide: splitImgGuide,
    createTweetHTML: createTweetHTML,
  };
})(globalThis);
