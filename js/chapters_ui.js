(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

  function getIcon(name, fallback) {
    if (XS.uiKit && XS.uiKit.ICONS && XS.uiKit.ICONS[name]) {
      return XS.uiKit.ICONS[name];
    }
    return fallback || "";
  }

  function resolveChapterIdx(deps, c, fallbackIdx) {
    if (deps && typeof deps.getChapterIdx === "function") {
      return deps.getChapterIdx(c, fallbackIdx);
    }
    return c && c.index !== undefined && c.index !== null
      ? Number(c.index)
      : (c && c.idx !== undefined && c.idx !== null ? Number(c.idx) : Number(fallbackIdx));
  }

  function resolveChapter(deps, book, chIdx) {
    if (!book || !Array.isArray(book.chapters)) return null;
    if (deps && typeof deps.findChapterByIdx === "function") {
      return deps.findChapterByIdx(book, chIdx);
    }
    const target = Number(chIdx);
    for (let i = 0; i < book.chapters.length; i++) {
      if (resolveChapterIdx(deps, book.chapters[i], i) === target) return book.chapters[i];
    }
    return null;
  }

  function renderChaptersTab(deps) {
    const sentinel = document.getElementById("scroll-sentinel");
    if (sentinel) {
      sentinel.style.display = "none";
      sentinel.classList.add("hidden");
    }
    const book = deps.getCurrentBook();
    const feed = document.getElementById("feed-container");
    if (!book || !feed) return;
    const state = deps.getState();
    const chapterCache = deps.getChapterCache();
    const genQueue = deps.getGenQueue();
    const activeGenTask = deps.getActiveGenTask();
    const esc = deps.escapeHtml;
    const chKey = deps.chKey;
    const aiSplittingBookIds = deps.getAiSplittingBookIds();
    const GEN_DENSITY_PRESETS = deps.getDensityPresets();
    const _preserveScrollY = feed.querySelector("[data-active-chapter]") ? global.scrollY : null;

    const pendingCount = book.chapters.filter(function (c, idx) {
      const chIdx = resolveChapterIdx(deps, c, idx);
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
      const chIdx = resolveChapterIdx(deps, c, idx);
      const k = chKey(book.id, chIdx);
      const cache = chapterCache[k];
      const hasPosts = (cache && Array.isArray(cache.posts) && cache.posts.length > 0) || (c.postCount || 0) > 0;
      const isActive = activeGenTask && String(activeGenTask.bookId) === String(book.id) && Number(activeGenTask.chapterIdx) === Number(chIdx);
      const isInQueue = genQueue.some(function (item) { return String(item.bookId) === String(book.id) && Number(item.chapterIdx) === Number(chIdx); });
      return !hasPosts && !isActive && !isInQueue;
    }).length;

    let chaptersBatchBtnHTML = "";
    if (pendingCount > 0 || pendingInQueue > 0) {
      const flashIcon = getIcon("zap", "");
      const stopSquareIcon = getIcon("stopSquare", "");
      if (pendingInQueue > 0) {
        const addRemBtnHTML = unqueuedPending > 0
          ? '<button class="btn" style="min-height:32px; padding:5px 10px; font-size:12px; font-weight:700; background:var(--text); color:var(--bg); border-radius:9999px; border:none; display:inline-flex; align-items:center; gap:4px;" data-action="lib-gen" data-book-id="' + esc(book.id) + '" type="button">' + flashIcon + ' 補排剩餘 (' + unqueuedPending + ')</button>'
          : "";
        chaptersBatchBtnHTML = '<div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap; justify-content:flex-end;">' +
          addRemBtnHTML +
          '<button class="btn" style="min-height:32px; padding:5px 10px; font-size:12px; font-weight:700; background:var(--xblue-soft); color:var(--xblue); border:1px solid var(--xblue); border-radius:9999px; display:inline-flex; align-items:center; gap:4px;" data-action="gen-status-hint" data-book-id="' + esc(book.id) + '" type="button">生成中 (剩 ' + pendingInQueue + ')</button>' +
          '<button class="x-ico-btn" style="width:32px; height:32px;" data-action="stop-gen" type="button" data-tip="停止生成">' + stopSquareIcon + '</button>' +
          '</div>';
      } else {
        chaptersBatchBtnHTML = '<button class="btn" style="min-height:32px; padding:5px 12px; font-size:12px; font-weight:700; background:var(--text); color:var(--bg); border-radius:9999px; border:none; display:inline-flex; align-items:center; gap:5px;" data-action="lib-gen" data-book-id="' + esc(book.id) + '" type="button">' + flashIcon + ' 生成全部待處理 (' + pendingCount + ')</button>';
      }
    }

    if (book && aiSplittingBookIds && aiSplittingBookIds.has(String(book.id))) {
      feed.innerHTML =
        '<div style="padding:10px 12px; border:1px solid var(--xblue); border-radius:10px; background:var(--xblue-soft); color:var(--xblue); font-size:12.5px; font-weight:700;">正在背景進行 AI 語意切章與命名，完成後將自動開始生成前 2 章…</div>';
      return;
    }

    const scissorsIcon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>';
    const clockIcon = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
    const ellipsisIcon = getIcon("moreHoriz", "");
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
          const chIdx = resolveChapterIdx(deps, ch, _chMapIdx);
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
          const menuBtnHTML = '<button class="x-ico-btn" style="width:32px; height:32px; border:none; background:transparent;" data-action="open-ch-menu" data-book-id="' + esc(book.id) + '" data-ch="' + chIdx + '" type="button" data-tip="章節操作">' + ellipsisIcon + '</button>';

          let chActionBtnHTML = "";
          if (isActiveTask) {
            chActionBtnHTML = '<button class="btn" style="min-height:30px; padding:4px 10px; font-size:12px; font-weight:700; background:var(--surface-hover, rgba(15,20,25,0.06)); color:var(--text); border:1px solid var(--border); border-radius:9999px; display:inline-flex; align-items:center; gap:5px;" data-action="gen-status-hint" type="button">' + spinner + ' 生成中</button>';
          } else if (isInQueueTask) {
            chActionBtnHTML = '<button class="btn" style="min-height:30px; padding:4px 10px; font-size:12px; font-weight:600; background:transparent; color:var(--text-muted); border:1px solid var(--border); border-radius:9999px; display:inline-flex; align-items:center; gap:4px;" disabled>' + clockIcon + ' 排隊</button>';
          } else if (!isReady) {
            chActionBtnHTML = '<div style="display:flex; align-items:center; gap:4px;">' +
              '<button class="btn" style="min-height:30px; padding:4px 12px; font-size:12px; font-weight:700; background:var(--text); color:var(--bg); border-radius:9999px; border:none;" data-action="gen-ch" data-book-id="' + esc(book.id) + '" data-ch="' + chIdx + '" type="button">生成</button>' +
              menuBtnHTML +
              '</div>';
          } else {
            chActionBtnHTML = menuBtnHTML;
          }

          const statsTxt = deps.getChapterStatsText(book, ch, _chMapIdx);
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
            metaPills.push('<span class="ch-meta-pill">' + esc(chDensityCfg.shortLabel) + '</span>');
          }
          const activeCovTask = (typeof deps.getActiveCoverageAuditTask === "function" ? deps.getActiveCoverageAuditTask() : null) || null;
          const isCovBusy = !!(activeCovTask && String(activeCovTask.bookId) === String(book.id) && Number(activeCovTask.chIdx) === Number(chIdx));
          const covBusyText = activeCovTask && activeCovTask.mode === "supplement" ? "補生成中..." : "體檢中...";
          if (isReady) {
            if (isCovBusy) {
              metaPills.push('<button type="button" class="ch-meta-pill ch-meta-pill-btn ch-meta-pill-cov" data-action="audit-ch-coverage" data-book-id="' + esc(book.id) + '" data-ch="' + chIdx + '" disabled style="opacity:0.6;">' + covBusyText + '</button>');
            } else if (chCovPct !== null) {
              metaPills.push('<button type="button" class="ch-meta-pill ch-meta-pill-btn ch-meta-pill-cov" data-action="view-ch-coverage" data-book-id="' + esc(book.id) + '" data-ch="' + chIdx + '">覆蓋 ' + Math.round(chCovPct) + '%</button>');
            } else {
              metaPills.push('<button type="button" class="ch-meta-pill ch-meta-pill-btn" data-action="audit-ch-coverage" data-book-id="' + esc(book.id) + '" data-ch="' + chIdx + '">覆蓋率體檢</button>');
            }
            if (chOmittedCount > 0) {
              metaPills.push('<button type="button" class="ch-meta-pill ch-meta-pill-btn" data-action="view-ch-omitted" data-book-id="' + esc(book.id) + '" data-ch="' + chIdx + '">略過 ' + chOmittedCount + ' 項</button>');
            }
          }
          const chMetaPillsHTML = metaPills.length ? ('<div class="ch-meta-pills">' + metaPills.join("") + '</div>') : "";
          const chRowActionsHTML = '<div class="chapter-row-actions">' + chActionBtnHTML + '</div>';
          return (
            '<div class="book-card x-list-row' +
            (isCurrent ? " active-book" : "") +
            '" data-chapter-row="true" data-book-id="' + esc(book.id) + '" data-ch="' + chIdx + '"' + (isCurrent ? ' data-active-chapter="true"' : "") + '><div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">' +
            '<div style="flex:1; min-width:0;">' +
            (isReady
              ? '<div data-action="open-ch" data-book-id="' + esc(book.id) + '" data-ch="' +
                chIdx +
                '" style="cursor:pointer;">'
              : "<div>") +
            '<div style="font-weight:800; font-size:14.5px; display:flex; align-items:center; gap:6px;">' +
            esc(ch.title) +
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

    if (_preserveScrollY !== null && typeof global.scrollTo === "function") {
      global.scrollTo(0, _preserveScrollY);
    }
  }

  function openRenameChapterDialog(bookId, chIdx, deps) {
    const state = deps.getState();
    const esc = deps.escapeHtml;
    const book = state.books.find(function (b) { return b.id === bookId; });
    if (!book) return;
    const ch = resolveChapter(deps, book, chIdx);
    if (!ch) return;
    if (deps.resetAiChTitleCache) deps.resetAiChTitleCache(bookId + "_" + chIdx);
    deps.openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800;">重新命名章節</div>',
        '<div style="margin:10px 0;">',
        '  <label class="field-label" for="dlg-ch-title">章節名稱</label>',
        '  <input id="dlg-ch-title" class="input-box" type="text" value="' + esc(ch.title) + '" />',
        '</div>',
        '<div style="display:flex; gap:8px; margin-bottom:12px;">',
        '  <button class="btn btn-ghost" style="font-size:12px; padding:4px 8px;" data-action="ai-ch-title" data-book-id="' + esc(bookId) + '" data-ch="' + chIdx + '" type="button">AI 命名</button>',
        '</div>',
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-primary" data-action="confirm-rename-ch" data-book-id="' + esc(bookId) + '" data-ch="' + chIdx + '" type="button">確認儲存</button>',
        '</div>',
      ].join(""),
    );
  }

  function openChapterPopoverMenu(btn, ds, deps) {
    const closeMenu = function () {
      if (XS.uiKit && typeof XS.uiKit.closePopoverMenu === "function") {
        XS.uiKit.closePopoverMenu("ch-popover-menu");
      } else {
        const p = document.getElementById("ch-popover-menu");
        if (p) p.remove();
      }
    };
    const existing = document.getElementById("ch-popover-menu");
    if (existing) {
      closeMenu();
      return;
    }
    closeMenu();
    const state = deps.getState();
    const esc = deps.escapeHtml;
    const chKey = deps.chKey;
    const chapterCache = deps.getChapterCache();
    const curBook = deps.getCurrentBook();
    const bookId = ds.bookId || (curBook ? curBook.id : state.currentBookId);
    const chIdx = parseInt(ds.ch, 10);
    const book = state.books.find(function (b) { return String(b.id) === String(bookId); });
    if (!book) return;
    const ch = resolveChapter(deps, book, chIdx);
    if (!ch) return;
    const statKey = chKey(bookId, chIdx);
    const chStat = (state.chapterStats && state.chapterStats[statKey]) || {};
    const chRounds = chStat.rounds || 0;
    const hasRecord = chRounds > 0 || (chStat.answered || 0) > 0;

    const pencilIcon = getIcon("pencil", "");
    const cycleIcon = getIcon("cycle", "");
    const trashIcon = getIcon("trash", "");
    const checkIcon = getIcon("checkSquare", "");

    const _chCache = chapterCache[statKey];
    const _chReady = (_chCache && Array.isArray(_chCache.posts) && _chCache.posts.length > 0) || (ch.postCount || 0) > 0;
    const menuHtml = [
      '  <button class="x-menu-item" data-action="menu-rename-ch" data-book-id="' + esc(bookId) + '" data-ch="' + chIdx + '" type="button">' + pencilIcon + ' 重新命名章節（含 AI）</button>',
      '  <button class="x-menu-item" data-action="menu-regen-density" data-book-id="' + esc(bookId) + '" data-ch="' + chIdx + '" type="button">' + cycleIcon + ' 換密度重寫（D1–D5）</button>',
    ];
    if (_chReady) {
      menuHtml.push('  <button class="x-menu-item" data-action="menu-audit-ch" data-book-id="' + esc(bookId) + '" data-ch="' + chIdx + '" type="button">' + checkIcon + ' 覆蓋率體檢（含頁圖）</button>');
    }
    if (hasRecord) {
      menuHtml.push('  <button class="x-menu-item danger" data-action="menu-reset-ch" data-book-id="' + esc(bookId) + '" data-ch="' + chIdx + '" type="button">' + trashIcon + ' 複習進度歸零</button>');
    }

    const popover = document.createElement("div");
    popover.id = "ch-popover-menu";
    popover.className = "x-popover-menu";
    popover.dataset.openedAt = String(Date.now());
    popover.innerHTML = menuHtml.join("");
    document.body.appendChild(popover);

    if (XS.uiKit && typeof XS.uiKit.positionPopoverMenu === "function") {
      XS.uiKit.positionPopoverMenu(popover, btn, { maxWidth: 240, minWidth: 172, gap: 6 });
    }
  }

  async function openCoverageAuditDialog(bookId, chIdx, deps) {
    const numIdx = Number(chIdx);
    const state = deps.getState();
    const esc = deps.escapeHtml;
    const chKey = deps.chKey;
    const chapterCache = deps.getChapterCache();
    const GEN_DENSITY_PRESETS = deps.getDensityPresets();
    const book = (state.books || []).find(function (b) { return String(b.id) === String(bookId); });
    if (!book || isNaN(numIdx)) return;
    const ch = resolveChapter(deps, book, numIdx);
    if (!ch) return;
    await deps.ensureChapter(book.id, numIdx);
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
        '  <div style="text-align:right; font-size:11.5px; color:var(--text-muted);"><div>密度：' + esc(densityLabel) + '</div><div>' + esc(imgNote) + '</div></div>',
        '</div>',
        '<div style="font-size:13px; line-height:1.55; margin-bottom:12px;">' + esc(audit.summary || "") + '</div>',
        '<div style="font-weight:800; font-size:13px; margin-bottom:6px;">未講到的細節明細（' + missing.length + ' 項）</div>',
        missing.length === 0
          ? '<div class="cov-detail-item" style="color:var(--text-muted);">未檢出明顯遺漏的實質細節。</div>'
          : '<div style="display:flex; flex-direction:column; gap:6px;">' + missing.map(function (m) {
              return '<div class="cov-detail-item"><div style="font-weight:800; font-size:12.5px; margin-bottom:2px;">' +
                (m.page ? '<span class="ch-meta-pill" style="margin-right:6px;">' + esc(m.page) + '</span>' : "") +
                esc(m.topic || "細節") + '</div><div style="color:var(--text-muted);">' + esc(m.detail || "") + '</div></div>';
            }).join("") + '</div>'
      ].join("");
    }
    if (omitted.length > 0) {
      bodyHtml += '<div style="font-weight:800; font-size:12.5px; margin:12px 0 6px; color:var(--text-muted);">生成時主動略過項目（' + omitted.length + ' 項）</div>' +
        '<div style="display:flex; flex-direction:column; gap:4px;">' +
        omitted.map(function (s) {
          return '<div style="font-size:12px; padding:6px 9px; border-radius:8px; border:1px dashed var(--border); color:var(--text-muted);">' + esc(s) + '</div>';
        }).join("") + '</div>';
    }

    const activeCovTask = (typeof deps.getActiveCoverageAuditTask === "function" ? deps.getActiveCoverageAuditTask() : null) || null;
    const isThisCovBusy = !!(activeCovTask && String(activeCovTask.bookId) === String(book.id) && Number(activeCovTask.chIdx) === numIdx);
    const covAuditBtnText = isThisCovBusy
      ? (activeCovTask.mode === "supplement" ? "補生成中..." : "體檢中...")
      : (audit ? "重新體檢" : "開始體檢");

    const missingList = audit && Array.isArray(audit.missingDetails) ? audit.missingDetails : [];
    const canSupplement = !!(audit && (missingList.length > 0 || omitted.length > 0));
    let supplementBlockHtml = "";
    if (canSupplement) {
      const supBtnText = isThisCovBusy
        ? (activeCovTask.mode === "supplement" ? "補生成中..." : "體檢中...")
        : "將全部遺漏明細補生成普通貼文";
      supplementBlockHtml = '<div style="margin-top:12px; padding:10px 12px; border:1px solid var(--border); border-radius:12px; background:var(--bg-soft);">' +
        (omitted.length > 0
          ? '<label style="display:flex; align-items:center; gap:8px; font-size:12.5px; color:var(--text); margin-bottom:8px; cursor:pointer;"><input type="checkbox" id="cov-include-omitted" style="width:16px; height:16px; accent-color:var(--xblue);"><span>一併補生成主動略過項目（' + omitted.length + ' 項）</span></label>'
          : "") +
        (missingList.length === 0 && omitted.length > 0
          ? '<div style="font-size:12px; color:var(--text-muted); margin-bottom:8px;">目前無未提及明細；勾選上方選項後即可補生成略過項目。</div>'
          : "") +
        '<button type="button" class="btn btn-primary" style="width:100%;' + (isThisCovBusy ? ' opacity:0.6;' : '') + '" data-action="gen-cov-supplement" data-book-id="' + esc(book.id) + '" data-ch="' + numIdx + '"' + (isThisCovBusy ? ' disabled' : '') + '>' + supBtnText + '</button>' +
        '</div>';
    }
    const supplementedBannerHtml = (audit && audit.supplementedAt)
      ? '<div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:10px; padding:8px 10px; border-radius:10px; background:var(--xblue-soft); font-size:12px;">' +
        '<span style="color:var(--text); font-weight:700;">已補生成過 ' + (Number(audit.supplementedCount) || 0) + ' 則貼文</span>' +
        '<button type="button" class="btn btn-ghost" style="padding:3px 10px; font-size:12px; color:var(--xblue);" data-action="open-ch" data-book-id="' + esc(book.id) + '" data-ch="' + numIdx + '" data-scroll-supplement="1">前往閱讀本章</button>' +
        '</div>'
      : "";

    deps.openCustomDialog([
      '<div style="font-weight:800; font-size:15px; margin-bottom:4px;">覆蓋率體檢 · ' + esc(title) + '</div>',
      bodyHtml,
      supplementedBannerHtml,
      supplementBlockHtml,
      '<div style="display:flex; justify-content:flex-end; gap:8px; margin-top:14px;">',
      '  <button type="button" class="btn btn-ghost" data-action="close-ch-dialog">關閉</button>',
      '  <button type="button" class="btn btn-primary" data-action="audit-ch-coverage" data-book-id="' + esc(book.id) + '" data-ch="' + numIdx + '"' + (isThisCovBusy ? ' disabled style="opacity:0.6;"' : '') + '>' + covAuditBtnText + '</button>',
      '</div>'
    ].join(""));
  }

  async function openChapterOmittedDialog(bookId, chIdx, deps) {
    const numIdx = Number(chIdx);
    const state = deps.getState();
    const esc = deps.escapeHtml;
    const chKey = deps.chKey;
    const chapterCache = deps.getChapterCache();
    const GEN_DENSITY_PRESETS = deps.getDensityPresets();
    const book = (state.books || []).find(function (b) { return String(b.id) === String(bookId); });
    if (!book || isNaN(numIdx)) return;
    const ch = resolveChapter(deps, book, numIdx);
    if (!ch) return;
    await deps.ensureChapter(book.id, numIdx);
    const data = chapterCache[chKey(book.id, numIdx)] || {};
    const omitted = Array.isArray(data.omittedNotes) ? data.omittedNotes : [];
    const densityCode = ch.genDensity || data.genDensity || "";
    const densityLabel = (densityCode && GEN_DENSITY_PRESETS[densityCode]) ? GEN_DENSITY_PRESETS[densityCode].label : "濃縮模式";
    const activeCovTask = (typeof deps.getActiveCoverageAuditTask === "function" ? deps.getActiveCoverageAuditTask() : null) || null;
    const isThisCovBusy = !!(activeCovTask && String(activeCovTask.bookId) === String(book.id) && Number(activeCovTask.chIdx) === numIdx);
    const covAuditBtnText = isThisCovBusy
      ? (activeCovTask.mode === "supplement" ? "補生成中..." : "體檢中...")
      : "附圖覆蓋率體檢";
    deps.openCustomDialog([
      '<div style="font-weight:800; font-size:15px; margin-bottom:4px;">主動略過清單 · ' + esc(ch.title || ("第 " + (numIdx + 1) + " 章")) + '</div>',
      '<div style="font-size:12px; color:var(--text-muted); margin-bottom:10px;">本章以「' + esc(densityLabel) + '」生成，以下為模型主動省略之次要項目：</div>',
      omitted.length
        ? '<div style="display:flex; flex-direction:column; gap:6px;">' + omitted.map(function (s) {
            return '<div class="cov-detail-item">' + esc(s) + '</div>';
          }).join("") + '</div>'
        : '<div class="cov-detail-item" style="color:var(--text-muted);">本章無記錄主動略過項目。</div>',
      '<div style="display:flex; justify-content:flex-end; gap:8px; margin-top:14px;">',
      '  <button type="button" class="btn btn-ghost" data-action="close-ch-dialog">關閉</button>',
      '  <button type="button" class="btn btn-primary" data-action="audit-ch-coverage" data-book-id="' + esc(book.id) + '" data-ch="' + numIdx + '"' + (isThisCovBusy ? ' disabled style="opacity:0.6;"' : '') + '>' + covAuditBtnText + '</button>',
      '</div>'
    ].join(""));
  }

  function openRegenDensityDialog(bookId, chIdx, deps) {
    const numIdx = Number(chIdx);
    const state = deps.getState();
    const esc = deps.escapeHtml;
    const GEN_DENSITY_PRESETS = deps.getDensityPresets();
    const book = (state.books || []).find(function (b) { return String(b.id) === String(bookId); });
    if (!book || isNaN(numIdx)) return;
    const ch = resolveChapter(deps, book, numIdx);
    if (!ch) return;
    const initCode = deps.normalizeGenDensity(ch.genDensity || state.genDensity);
    global._pendingRegenDensity = initCode;
    const btns = ["D1", "D2", "D3", "D4", "D5"].map(function (code) {
      const cfg = GEN_DENSITY_PRESETS[code];
      return '<button type="button" class="density-seg-btn' + (code === initCode ? " active" : "") + '" data-action="pick-regen-density" data-density="' + code + '">' + esc(cfg.shortLabel) + '</button>';
    }).join("");
    deps.openCustomDialog([
      '<div style="font-weight:800; font-size:15px; margin-bottom:6px;">選擇密度重寫本章</div>',
      '<div style="font-size:12.5px; color:var(--text-muted); margin-bottom:10px;">章節：' + esc(ch.title || ("第 " + (numIdx + 1) + " 章")) + '（將清除本章舊貼文並以選定密度重新生成，不改變全域預設）</div>',
      '<div class="density-seg-group" role="radiogroup">' + btns + '</div>',
      '<div id="regen-density-desc" class="info-callout" style="font-size:12px; line-height:1.5; margin-top:8px;">' + esc(GEN_DENSITY_PRESETS[initCode].desc) + '</div>',
      '<div style="display:flex; justify-content:flex-end; gap:8px; margin-top:14px;">',
      '  <button type="button" class="btn btn-ghost" data-action="close-ch-dialog">取消</button>',
      '  <button type="button" class="btn btn-primary" data-action="confirm-regen-density" data-book-id="' + esc(book.id) + '" data-ch="' + numIdx + '">開始重寫</button>',
      '</div>'
    ].join(""));
  }

  function openChapterResplitModal(deps) {
    const book = deps.getCurrentBook();
    const state = deps.getState();
    const esc = deps.escapeHtml;
    const chKey = deps.chKey;
    const chapterCache = deps.getChapterCache();
    const genQueue = deps.getGenQueue();
    const activeGenTask = deps.getActiveGenTask();
    const resplittingBookIds = deps.getResplittingBookIds();
    const aiSplittingBookIds = deps.getAiSplittingBookIds();
    if (!book || !Array.isArray(book.chapters) || book.chapters.length === 0) {
      deps.showToast("目前沒有可切分的章節");
      return;
    }
    if (resplittingBookIds && resplittingBookIds.has(String(book.id))) {
      deps.showToast("此教材正在重新切分章節中，請稍候完成");
      return;
    }
    if (aiSplittingBookIds && aiSplittingBookIds.has(String(book.id))) {
      deps.showToast("此教材正在背景進行 AI 語意切章與命名，請稍候完成");
      return;
    }
    const body = document.getElementById("chapter-adjust-modal-body");
    if (!body) return;
    body.dataset.resplitBookId = String(book.id);

    const allChIdxs = book.chapters.map(function (c, i) {
      return resolveChapterIdx(deps, c, i);
    });
    const initIdx = allChIdxs.indexOf(Number(state.selectedChapterIdx)) >= 0 ? Number(state.selectedChapterIdx) : (allChIdxs[0] || 0);
    let selectedSet = new Set([initIdx]);
    let targetYCount = 3;
    let trimNotice = "";

    function getSelectionMetrics(selArr) {
      let minP = Infinity, maxP = -Infinity, totalChars = 0, hasBusy = false;
      selArr.forEach(function (cid) {
        const ch = resolveChapter(deps, book, cid);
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
        const chIdx = resolveChapterIdx(deps, ch, idx);
        const cache = chapterCache[chKey(book.id, chIdx)];
        const postCount = cache && Array.isArray(cache.posts) ? cache.posts.length : (ch.postCount || 0);
        const isChecked = selectedSet.has(chIdx);
        const pgTxt = ch.startPage ? ("P." + ch.startPage + "-" + (ch.endPage || ch.startPage) + " · ") : "";
        html += '<label style="display:flex; align-items:center; gap:8px; font-size:13px; cursor:pointer; padding:4px 6px; border-radius:6px; background:' + (isChecked ? "var(--surface-2)" : "transparent") + ';">';
        html += '<input type="checkbox" data-action="toggle-ch-check" data-ch="' + chIdx + '" ' + (isChecked ? "checked" : "") + ' style="width:16px; height:16px; accent-color:var(--xblue);">';
        html += '<span style="flex:1; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">' + esc(ch.title || ("第 " + (chIdx + 1) + " 章")) + "</span>";
        html += '<span style="font-size:11.5px; color:var(--text-muted); flex-shrink:0;">' + pgTxt + postCount + " 則</span>";
        html += "</label>";
      });
      html += "</div>";
      if (trimNotice) {
        html += '<div style="font-size:11.5px; color:var(--xblue); margin-top:6px;">' + esc(trimNotice) + "</div>";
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

        const recCacheKey = "resplit_" + book.id + "_" + selArr.join(",");
        const recCacheMap = (typeof deps.getSplitRecCache === "function" ? deps.getSplitRecCache() : null) || {};
        const rec = recCacheMap[recCacheKey] || null;
        html += '<div style="margin-top:10px; display:flex; align-items:center; gap:8px; flex-wrap:wrap;">';
        html += '<button type="button" class="btn btn-ghost" style="padding:5px 10px; font-size:12px; color:var(--xblue); border:1px solid var(--xblue); border-radius:9999px;" data-action="recommend-resplit-count">' + (rec ? "重新分析推薦章數" : "依我習慣 AI 推薦章數") + '</button>';
        html += '</div>';
        if (rec) {
          const sampleNote = rec.sampleCount < 3 ? ("（歷史樣本較少：目前 " + rec.sampleCount + " 筆）") : ("（參考 " + rec.sampleCount + " 筆歷史切章）");
          html += '<div id="ch-resplit-rec-card" style="margin-top:8px; padding:10px 12px; border:1px solid var(--border); border-left:3px solid var(--xblue); border-radius:10px; background:var(--bg-soft); font-size:12px;">';
          html += '<div style="font-weight:800; color:var(--text); margin-bottom:4px;">AI 推薦：主推薦 ' + rec.recommendedChapters + ' 章｜備選 ' + rec.alternativeChapters + ' 章 <span style="font-weight:500; color:var(--text-muted);">' + esc(sampleNote) + '</span></div>';
          html += '<div style="color:var(--text-muted); line-height:1.5; margin-bottom:8px;">' + esc(rec.reason || "") + '</div>';
          html += '<div style="display:flex; gap:6px; flex-wrap:wrap;">';
          html += '<button type="button" class="btn btn-primary" style="padding:4px 10px; font-size:12px;" data-action="apply-resplit-rec" data-count="' + rec.recommendedChapters + '">套用 ' + rec.recommendedChapters + ' 章</button>';
          if (rec.alternativeChapters !== rec.recommendedChapters) {
            html += '<button type="button" class="btn btn-ghost" style="padding:4px 10px; font-size:12px;" data-action="apply-resplit-rec" data-count="' + rec.alternativeChapters + '">套用 ' + rec.alternativeChapters + ' 章</button>';
          }
          html += '</div></div>';
        }
      }
      html += "</div>";

      const canSubmit = selArr.length > 0;
      html += '<button type="button" class="btn btn-full" data-action="confirm-chapter-resplit" style="width:100%; min-height:42px; border-radius:9999px; border:none; background:var(--xblue); color:#fff; font-weight:700; font-size:14px; cursor:' + (canSubmit ? "pointer" : "not-allowed") + "; opacity:" + (canSubmit ? "1" : "0.45") + ';" ' + (!canSubmit ? "disabled" : "") + ">開始重新切章</button>";
      body.innerHTML = html;
    }

    renderModalContent();
    deps.openModal("chapter-adjust-modal");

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
      } else if (action === "apply-resplit-rec") {
        const val = Math.max(1, Math.min(metrics.maxTargetY, parseInt(btn.getAttribute("data-count"), 10) || 1));
        targetYCount = val;
        const input = document.getElementById("ch-resplit-target-input");
        if (input) input.value = String(val);
        const warnHint = document.getElementById("ch-resplit-warn-hint");
        if (warnHint) {
          warnHint.textContent = (val > metrics.pageSpan
            ? "目標章數大於所選頁數，將以段落為單位無損細拆（不丟失原文）。"
            : "AI 會依全範圍逐頁內容規劃不重疊頁碼邊界，原文 100% 無損保留。") +
            (metrics.hasBusy ? "（注意：範圍內含生成／排隊任務，執行時將先中止該書佇列）" : "");
        }
      } else if (action === "recommend-resplit-count") {
        if (typeof deps.recommendSplitCountWithAI === "function") {
          const recCacheKey = "resplit_" + book.id + "_" + selArr.join(",");
          const recCacheMap = (typeof deps.getSplitRecCache === "function" ? deps.getSplitRecCache() : null) || {};
          const forceRefresh = !!recCacheMap[recCacheKey];
          const digestParts = [];
          selArr.forEach(function (cid) {
            const cMeta = resolveChapter(deps, book, cid);
            const cCache = chapterCache[chKey(book.id, cid)];
            const snippet = String((cCache && cCache.rawText) || "").replace(/\s+/g, " ").trim().slice(0, 600);
            digestParts.push("[原章 P." + ((cMeta && cMeta.startPage) || 1) + "-" + ((cMeta && cMeta.endPage) || 1) + "] " + ((cMeta && cMeta.title) || "") + "：" + snippet);
          });
          Promise.resolve(deps.recommendSplitCountWithAI({
            cacheKey: recCacheKey,
            bookId: book.id,
            bookTitle: book.title || book.id,
            totalPages: metrics.pageSpan,
            totalChars: metrics.totalChars,
            maxTargetY: metrics.maxTargetY,
            digest: digestParts.join("\n"),
            forceRefresh: forceRefresh,
          }, btn)).then(function () {
            renderModalContent();
          });
        }
      } else if (action === "confirm-chapter-resplit") {
        const input = document.getElementById("ch-resplit-target-input");
        if (input) {
          const val = parseInt(input.value, 10);
          if (!isNaN(val)) { targetYCount = Math.max(1, Math.min(metrics.maxTargetY, val)); input.value = targetYCount; }
        }
        deps.executeChapterResplit(book.id, selArr, targetYCount);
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

  XS.chaptersUi = {
    renderChaptersTab: renderChaptersTab,
    openRenameChapterDialog: openRenameChapterDialog,
    openChapterPopoverMenu: openChapterPopoverMenu,
    openCoverageAuditDialog: openCoverageAuditDialog,
    openChapterOmittedDialog: openChapterOmittedDialog,
    openRegenDensityDialog: openRegenDensityDialog,
    openChapterResplitModal: openChapterResplitModal,
  };
})(globalThis);
