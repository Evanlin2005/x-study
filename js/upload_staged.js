(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

  function applyStagedAiAnalysisResult(item, res, opts) {
    if (!item || !res || typeof res !== "object") {
      return { chaptersApplied: false, titleSaved: false };
    }
    opts = opts || {};
    const splitFn = typeof opts.splitFn === "function"
      ? opts.splitFn
      : (XS.pdfSplit && typeof XS.pdfSplit.splitPagesIntoExactChapters === "function" ? XS.pdfSplit.splitPagesIntoExactChapters : null);
    let titleSaved = false;
    const rawTitle = String(res.suggestedTitle || "").trim().slice(0, 60);
    if (rawTitle) {
      item._aiSuggestedTitle = rawTitle;
      titleSaved = true;
    }
    const maxCh = Math.max(1, (Array.isArray(item.pages) && item.pages.length) || (Array.isArray(item.chapters) && item.chapters.length) || 1);
    const reqCh = parseInt(res.suggestedChapters, 10);
    const clampedCh = (!isNaN(reqCh) && reqCh >= 1) ? Math.min(maxCh, reqCh) : 0;
    if (clampedCh >= 1) {
      item._splitRec = {
        recommendedChapters: clampedCh,
        alternativeChapters: Math.max(1, Math.min(maxCh, clampedCh > 1 ? clampedCh - 1 : clampedCh + 1)),
        reason: String(res.reason || "").trim(),
      };
    }
    let chaptersApplied = false;
    if (!item._manualChapterCountEdited && clampedCh >= 1 && Array.isArray(item.pages) && item.pages.length && splitFn) {
      item.exactChapterCount = clampedCh;
      item.chapters = splitFn(item.pages, clampedCh);
      item._aiAutoAppliedChapters = true;
      chaptersApplied = true;
    }
    return { chaptersApplied: chaptersApplied, titleSaved: titleSaved };
  }

  let isRenderingStagedUploads = false;
  let stagedRenderQueued = false;

  function renderStagedUploads(deps) {
    deps = deps || {};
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
        const stagedUploads = deps.getStagedUploads ? deps.getStagedUploads() : [];
        const state = deps.getState ? deps.getState() : {};
        const escapeHtml = deps.escapeHtml || function (s) { return String(s || ""); };
        const getActiveDensityCfg = deps.getActiveDensityCfg || function () { return { label: "D3" }; };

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

        // O(books) lookup map to avoid O(staged * books) scans
        const bookByHash = new Map();
        (state.books || []).forEach(function (b) {
          if (b && b.contentHash && !bookByHash.has(b.contentHash)) {
            bookByHash.set(b.contentHash, b);
          }
        });

        // Build folder option tuples once outside the staged loop
        const folders = (state.folders || []).map(function (f) {
          return {
            id: f.id,
            escId: escapeHtml(f.id),
            escLabel: escapeHtml(f.icon + " " + f.name),
          };
        });

        const multiStaged = stagedUploads.length > 1;
        const activeDensityCfg = getActiveDensityCfg();
        const gripIcon = '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="3.5" r="1.2"/><circle cx="11" cy="3.5" r="1.2"/><circle cx="5" cy="8" r="1.2"/><circle cx="11" cy="8" r="1.2"/><circle cx="5" cy="12.5" r="1.2"/><circle cx="11" cy="12.5" r="1.2"/></svg>';
        const orderHintHtml = multiStaged
          ? '<div class="staged-order-hint">清單第 1 本將自動作為<b>優先閱讀</b>教材；拖曳左側把手或點「置頂優先」可調整順序。</div>'
          : "";

        area.innerHTML = orderHintHtml + stagedUploads
          .map(function (item, sIdx) {
            const dupBook = item.contentHash ? (bookByHash.get(item.contentHash) || null) : null;
            const currentFolderId = item.folderId || "";
            let folderOptions = '<option value="">未分類</option>';
            for (let fi = 0; fi < folders.length; fi++) {
              const f = folders[fi];
              folderOptions +=
                '<option value="' + f.escId + '" ' + (f.id === currentFolderId ? "selected" : "") + ">" +
                f.escLabel +
                "</option>";
            }
            const imgCount = Object.keys(item.pageImages || {}).length;
            const isPriority = sIdx === 0;
            const isExpanded = item._expanded !== undefined ? !!item._expanded : stagedUploads.length <= 1;
            const maxExactCh = Math.max(1, (item.pages && item.pages.length) || item.chapters.length || 1);
            const dragHandleHtml = multiStaged
              ? '<span class="staged-drag-handle" data-drag-sidx="' + sIdx + '" title="拖曳調整順序" aria-label="拖曳調整順序">' + gripIcon + "</span>"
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
              "    </select>",
              '    <button type="button" class="btn btn-ghost" style="padding:4px 8px; font-size:11.5px; color:var(--xblue); white-space:nowrap;" data-action="inline-new-folder" data-sidx="' + sIdx + '">+ 新增資料夾</button>',
              "  </div>",
              '  <div style="font-size:11.5px; color:var(--text-muted); margin-bottom:4px;">圖片模式: ' + escapeHtml(item.imageMode) + " | 已擷取高畫質圖表: " + imgCount + " 張</div>",
              '  <div style="font-size:11.5px; color:var(--text-muted); margin-bottom:6px;">目前生文密度：<b style="color:var(--xblue);">' + escapeHtml(activeDensityCfg.label) + "</b>（存入後自動依預設密度生文）</div>",
              (typeof deps.hasApiKey === "function" && deps.hasApiKey()
                ? ('  <div style="font-size:11.5px; color:var(--text-muted); margin-bottom:6px;">' +
                    (item.exactChapterCount && item.exactChapterCount > 0
                      ? ("匯入後將由 AI 依語意精準切為 " + item.exactChapterCount + " 章並命名")
                      : "預覽為本機初切，匯入後將自動進行 AI 語意切章與命名") +
                    "</div>")
                : ""),
              '  <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin:6px 0 6px;">',
              '    <span style="font-size:11.5px; color:var(--text-muted);">手動指定章數（選填，1–' + maxExactCh + "）：</span>",
              '    <div style="display:flex; align-items:center; gap:6px;">',
              '      <input type="number" min="1" max="' + maxExactCh + '" value="' + item.chapters.length + '" data-action="change-staged-chapter-count" data-sidx="' + sIdx + '" class="input-box" style="width:72px; min-height:30px; padding:2px 8px; font-size:12.5px; text-align:center;" />',
              '      <span style="font-size:11.5px; color:var(--text-muted);">章</span>',
              (item._aiAutoAppliedChapters && item.exactChapterCount && item.exactChapterCount > 0
                ? '      <span data-staged-exact-badge="' + sIdx + '" style="font-size:11px; font-weight:700; color:var(--xblue); border:1px solid var(--xblue); border-radius:9999px; padding:1px 7px; white-space:nowrap;">AI 推薦 ' + item.exactChapterCount + " 章</span>"
                : (item.exactChapterCount && item.exactChapterCount > 0
                  ? '      <span data-staged-exact-badge="' + sIdx + '" style="font-size:11px; font-weight:700; color:var(--xblue); border:1px solid var(--xblue); border-radius:9999px; padding:1px 7px; white-space:nowrap;">已套用 ' + item.exactChapterCount + " 章</span>"
                  : "")),
              "    </div>",
              "  </div>",
              (item._aiSuggestedTitle && item._aiSuggestedTitle !== (item.title || item.fileName)
                ? ('  <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin:4px 0 6px;">' +
                    '<button type="button" class="btn btn-ghost" style="padding:3px 10px; font-size:11.5px; color:var(--xblue); border:1px solid var(--xblue); border-radius:9999px;" data-action="apply-staged-ai-title" data-sidx="' + sIdx + '">AI 建議書名：' + escapeHtml(item._aiSuggestedTitle) + "</button>" +
                    "</div>")
                : ""),
              (item._aiAnalyzing
                ? '  <div style="font-size:11.5px; color:var(--text-muted); margin:4px 0 6px;">AI 正在分析建議書名與章數…</div>'
                : ""),
              '  <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin:4px 0 6px;">',
              '    <button type="button" class="btn btn-ghost" style="padding:3px 9px; font-size:11.5px; color:var(--xblue); border:1px solid var(--xblue); border-radius:9999px;" data-action="recommend-staged-split-count" data-sidx="' + sIdx + '">' + (item._splitRec ? "重新分析推薦章數" : "依習慣 AI 推薦章數") + "</button>",
              "  </div>",
              item._splitRec
                ? ('  <div style="margin:4px 0 8px; padding:8px 10px; border:1px solid var(--border); border-left:3px solid var(--xblue); border-radius:8px; background:var(--bg-soft); font-size:11.5px;">' +
                    '<div style="font-weight:800; margin-bottom:3px;">AI 推薦：主推薦 ' + item._splitRec.recommendedChapters + ' 章｜備選 ' + item._splitRec.alternativeChapters + ' 章</div>' +
                    '<div style="color:var(--text-muted); line-height:1.45; margin-bottom:6px;">' + escapeHtml(item._splitRec.reason || "") + '</div>' +
                    '<div style="display:flex; gap:6px; flex-wrap:wrap;">' +
                      '<button type="button" class="btn btn-primary" style="padding:2px 8px; font-size:11.5px;" data-action="apply-staged-split-rec" data-sidx="' + sIdx + '" data-count="' + item._splitRec.recommendedChapters + '">套用 ' + item._splitRec.recommendedChapters + ' 章</button>' +
                      (item._splitRec.alternativeChapters !== item._splitRec.recommendedChapters
                        ? '<button type="button" class="btn btn-ghost" style="padding:2px 8px; font-size:11.5px;" data-action="apply-staged-split-rec" data-sidx="' + sIdx + '" data-count="' + item._splitRec.alternativeChapters + '">套用 ' + item._splitRec.alternativeChapters + ' 章</button>'
                        : "") +
                    '</div></div>')
                : "",
            ].join("");

            return [
              '<div class="step-card" data-staged-card="' + sIdx + '">',
              '  <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">',
              dragHandleHtml,
              '    <button type="button" data-action="toggle-staged-expand" data-sidx="' + sIdx + '" style="flex:1; min-width:0; display:flex; align-items:center; gap:6px; background:transparent; border:none; padding:0; text-align:left; cursor:pointer; color:var(--text-1); font-weight:800; font-size:14px;">',
              '      <span style="font-size:11px; color:var(--text-muted); flex-shrink:0;">' + (isExpanded ? "▾" : "▸") + "</span>",
              '      <span class="staged-book-title" data-staged-title-idx="' + sIdx + '" title="長按可重新命名" style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; user-select:none; -webkit-user-select:none;">' + escapeHtml(item.title || item.fileName) + "</span>",
              '      <span style="font-size:11.5px; font-weight:700; color:var(--xblue); flex-shrink:0;">（' + item.chapters.length + " 章）</span>",
              "    </button>",
              '    <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">',
              priorityBtnHtml,
              '      <button type="button" data-action="rm-staged" data-sidx="' + sIdx + '" style="color:var(--rose); font-size:12px; font-weight:800;">移除</button>',
              "    </div>",
              "  </div>",
              detailsHtml,
              "</div>",
            ].join("");
          })
          .join("");
      } while (stagedRenderQueued && _rsuLoop++ < 4);
      bindStagedDragHandlers(document.getElementById("upload-staged-area"), deps);
      const stArea = document.getElementById("upload-staged-area");
      if (stArea && !stArea._stagedLpBound && typeof deps.openRenameStagedDialog === "function") {
        stArea._stagedLpBound = true;
        let lpTimer = null;
        let lpStartX = 0;
        let lpStartY = 0;
        let lpIdx = -1;
        const clearLp = function () {
          if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
          lpIdx = -1;
        };
        stArea.addEventListener("pointerdown", function (e) {
          const tEl = e.target && e.target.closest ? e.target.closest("[data-staged-title-idx]") : null;
          if (!tEl) return;
          const idx = parseInt(tEl.getAttribute("data-staged-title-idx"), 10);
          if (isNaN(idx)) return;
          lpStartX = e.clientX;
          lpStartY = e.clientY;
          lpIdx = idx;
          if (lpTimer) clearTimeout(lpTimer);
          lpTimer = setTimeout(function () {
            const targetIdx = lpIdx;
            clearLp();
            if (targetIdx >= 0) {
              stArea._stagedLpFiredAt = Date.now();
              deps.openRenameStagedDialog(targetIdx);
            }
          }, 500);
        });
        stArea.addEventListener("pointermove", function (e) {
          if (!lpTimer) return;
          if (Math.hypot(e.clientX - lpStartX, e.clientY - lpStartY) > 10) clearLp();
        });
        stArea.addEventListener("pointerup", clearLp);
        stArea.addEventListener("pointercancel", clearLp);
        stArea.addEventListener("click", function (e) {
          if (Date.now() - (stArea._stagedLpFiredAt || 0) < 450) {
            e.preventDefault();
            e.stopPropagation();
          }
        }, true);
        stArea.addEventListener("contextmenu", function (e) {
          if (e.target && e.target.closest && e.target.closest("[data-staged-title-idx]")) {
            e.preventDefault();
          }
        });
      }
    } finally {
      isRenderingStagedUploads = false;
      stagedRenderQueued = false;
    }
  }

  function reorderStagedUploads(fromIdx, toIdx, deps) {
    deps = deps || {};
    const stagedUploads = deps.getStagedUploads ? deps.getStagedUploads() : [];
    const f = parseInt(fromIdx, 10);
    const t = parseInt(toIdx, 10);
    if (isNaN(f) || isNaN(t) || f === t) return false;
    if (f < 0 || f >= stagedUploads.length || t < 0 || t >= stagedUploads.length) return false;
    const moved = stagedUploads.splice(f, 1)[0];
    stagedUploads.splice(t, 0, moved);
    if (deps.skipRender !== true) renderStagedUploads(deps);
    if (t === 0 && moved && typeof deps.showToast === "function") {
      deps.showToast("已將「" + (moved.fileName || "教材") + "」設為優先閱讀");
    }
    return true;
  }

  function bindStagedDragHandlers(area, deps) {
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
      const stagedUploads = deps && deps.getStagedUploads ? deps.getStagedUploads() : [];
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
          reorderStagedUploads(f, t, deps);
        }
      }

      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onEnd);
      document.addEventListener("pointercancel", onEnd);
    });
  }

  XS.uploadStaged = {
    applyStagedAiAnalysisResult: applyStagedAiAnalysisResult,
    renderStagedUploads: renderStagedUploads,
    reorderStagedUploads: reorderStagedUploads,
    bindStagedDragHandlers: bindStagedDragHandlers,
  };
})(globalThis);
