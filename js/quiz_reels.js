(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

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

  function createReelsInlineHTML(post, idx, deps) {
    deps = deps || {};
    const q = (post && post.quizzes || [])[0];
    if (!q) return "";
    const state = deps.getState ? deps.getState() : {};
    const escapeHtml = deps.escapeHtml || function (s) { return String(s || ""); };
    const renderHighlightText = deps.renderHighlightText || function (s) { return String(s || ""); };
    const rid = "reels_" + post.id + "_" + idx + "_" + Date.now();
    const qr = state.quizResults && state.quizResults[post.id];
    const prevOi = qr && qr.answers && qr.answers["0"] !== undefined ? Number(qr.answers["0"]) : NaN;
    const hasAns = !isNaN(prevOi);
    const ans = parseAnswerIndex(q.ans);

    return [
      '<div class="reels-card" id="' + rid + '">',
      '  <div class="reels-badge">隨堂測驗・' + escapeHtml(post.chapter || "考點") + "</div>",
      '  <p class="reels-q quiz-q-text">' + renderHighlightText(q.q) + "</p>",
      "  <div>",
      q.opts
        .map(function (o, oi) {
          const isOptCorrect = oi === ans;
          const isOptPrev = oi === prevOi;
          let optClass = "reels-opt quiz-opt-btn";
          let btnDisabled = "";
          if (hasAns) {
            btnDisabled = " disabled";
            if (isOptCorrect) optClass += " correct";
            else if (isOptPrev) optClass += " wrong";
            else optClass += " answered";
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
            '" type="button"' + btnDisabled + ">" +
            '<span class="opt-label">' + String.fromCharCode(65 + oi) + ".</span>" +
            '<span class="opt-text">' + renderHighlightText(o) + "</span>" +
            "</button>"
          );
        })
        .join(""),
      "  </div>",
      '  <div class="reels-exp quiz-exp-box' + (hasAns ? "" : " hidden") + '">' +
        (hasAns ? "<b>解析：</b>" + renderHighlightText(q.exp || "無特別解析") : "") +
        "</div>",
      "</div>",
    ].join("");
  }

  function openQuizModal(postId, deps) {
    deps = deps || {};
    const state = deps.getState ? deps.getState() : {};
    const getPosts = deps.getPostsForCurrentBook || function () { return []; };
    const findPostMeta = deps.findPostMeta || function () { return null; };
    const showToast = deps.showToast || function () {};
    const escapeHtml = deps.escapeHtml || function (s) { return String(s || ""); };
    const renderHighlightText = deps.renderHighlightText || function (s) { return String(s || ""); };
    const renderMaskedKeywords = deps.renderMaskedKeywords || function (s) { return String(s || ""); };
    const openModal = deps.openModal || function () {};

    let post = getPosts().find(function (p) { return p.id === postId; });
    if (!post) post = findPostMeta(postId);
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
            renderHighlightText(state.maskKeywords ? renderMaskedKeywords(qz.q) : qz.q) +
            "</div>",
          '  <div style="display:flex; flex-direction:column; gap:8px;">',
          qz.opts
            .map(function (opt, oi) {
              const isOptCorrect = oi === ans;
              const isOptPrev = oi === prevOi;
              let optClass = "quiz-opt-btn";
              let btnDisabled = "";
              if (hasAns) {
                btnDisabled = " disabled";
                if (isOptCorrect) optClass += " correct";
                else if (isOptPrev) optClass += " wrong";
                else optClass += " answered";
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
                '" type="button"' + btnDisabled + ">" +
                '<span class="opt-label">' + String.fromCharCode(65 + oi) + ".</span>" +
                '<span class="opt-text">' + renderHighlightText(opt) + "</span>" +
                "</button>"
              );
            })
            .join(""),
          "  </div>",
          '  <div id="quiz-exp-' +
            escapeHtml(post.id) +
            "-" +
            qi +
            '" class="quiz-exp-box' + (hasAns ? "" : " hidden") + '" style="margin-top:12px;">',
          "    <b>解析：</b>" + renderHighlightText(qz.exp || "無特別解析"),
          "  </div>",
          "</div>",
        ].join("");
      })
      .join("");

    body.innerHTML = html;
    openModal("quiz-modal");
  }

  function handleQuizAnswer(postId, qi, oi, btn, deps) {
    deps = deps || {};
    if (btn && btn.disabled) return;
    const container =
      btn.closest(".quiz-question-item") ||
      btn.closest(".step-card") ||
      btn.closest("#quiz-modal-body") ||
      btn.closest(".modal-box");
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

    if (typeof deps.recordQuizAnswer === "function") {
      deps.recordQuizAnswer(postId, isCorrect, qi, oi);
    }
  }

  function updateReelsModalUI(deps) {
    deps = deps || {};
    const state = deps.getState ? deps.getState() : {};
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
        ? "時間軸每滑過 <b>" + state.pushFreq + " 篇</b>推文，將強制彈出全螢幕測驗，答對解鎖才可繼續瀏覽！"
        : state.pushMode === "off"
          ? "目前為純淨閱讀模式，時間軸不自動插播測驗，想刷題請點推文下方測驗按鈕。"
          : "時間軸每滑過 <b>" + state.pushFreq + " 篇</b>推文，在資訊流中自動穿插一張 <b>隨堂測驗卡</b>，直接秒答！";

    if (tag) tag.textContent = modeLabel + " · 每 " + state.pushFreq + " 篇";
    if (box) box.innerHTML = "<b>目前生效規則：</b>" + desc;
    if (modalBox) modalBox.innerHTML = "<b>目前生效規則：</b>" + desc;
    if (typeof deps.updateHeader === "function") deps.updateHeader();
  }

  function setPushMode(mode, deps) {
    deps = deps || {};
    const state = deps.getState ? deps.getState() : {};
    state.pushMode = mode;
    if (typeof deps.persistIndexOnly === "function") deps.persistIndexOnly();
    updateReelsModalUI(deps);
    if (typeof deps.renderFeed === "function") deps.renderFeed(true);
    if (typeof deps.showToast === "function") {
      deps.showToast(
        "已切換推題模式為：" +
          (mode === "gate" ? "強制鎖定" : mode === "off" ? "僅留言區" : "Reels 穿插推題")
      );
    }
  }

  function setPushFreq(freq, deps) {
    deps = deps || {};
    const state = deps.getState ? deps.getState() : {};
    state.pushFreq = freq;
    if (typeof deps.persistIndexOnly === "function") deps.persistIndexOnly();
    updateReelsModalUI(deps);
    if (typeof deps.showToast === "function") {
      deps.showToast("推題頻率已設定為：每 " + freq + " 篇");
    }
  }

  function handleReelsAnswer(btn, deps) {
    deps = deps || {};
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
    const renderHighlightText = deps.renderHighlightText || function (s) { return String(s || ""); };
    if (expEl) {
      expEl.innerHTML = "<b>解析：</b>" + renderHighlightText(exp);
      expEl.classList.remove("hidden");
    }
    if (typeof deps.recordQuizAnswer === "function") {
      deps.recordQuizAnswer(postId, isCorrect, 0, oi);
    }
  }

  function startRandomQuiz(deps) {
    deps = deps || {};
    const getPosts = deps.getPostsForCurrentBook || function () { return []; };
    const showToast = deps.showToast || function () {};
    const posts = getPosts().filter(function (p) {
      return Array.isArray(p.quizzes) && p.quizzes.length;
    });
    if (!posts.length) {
      showToast("目前教材無可測驗題目，請切換其他章節或教材");
      return;
    }
    const lucky = posts[Math.floor(Math.random() * posts.length)];
    openQuizModal(lucky.id, deps);
  }

  function startSmartFillerQuiz(deps) {
    deps = deps || {};
    const state = deps.getState ? deps.getState() : {};
    const curBook = deps.getCurrentBook ? deps.getCurrentBook() : null;
    const curChIdx = state.selectedChapterIdx;
    const chapterCache = deps.getChapterCache ? deps.getChapterCache() : {};
    const chKey = deps.chKey || function (b, c) { return b + "__" + c; };
    const showToast = deps.showToast || function () {};
    const candidates = [];

    function getQuizPostsFromChapter(posts) {
      if (!Array.isArray(posts)) return [];
      return posts.filter(function (p) { return Array.isArray(p.quizzes) && p.quizzes.length > 0; });
    }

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
    openQuizModal(lucky.id, deps);
  }

  XS.quizReels = {
    parseAnswerIndex: parseAnswerIndex,
    createReelsInlineHTML: createReelsInlineHTML,
    openQuizModal: openQuizModal,
    handleQuizAnswer: handleQuizAnswer,
    updateReelsModalUI: updateReelsModalUI,
    setPushMode: setPushMode,
    setPushFreq: setPushFreq,
    handleReelsAnswer: handleReelsAnswer,
    startRandomQuiz: startRandomQuiz,
    startSmartFillerQuiz: startSmartFillerQuiz,
  };
})(globalThis);
