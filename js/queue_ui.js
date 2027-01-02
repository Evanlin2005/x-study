(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

  function formatDurationShort(ms) {
    const sec = Math.max(1, Math.ceil((Number(ms) || 0) / 1000));
    if (sec < 60) return "約 " + sec + " 秒";
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s > 0 ? ("約 " + m + " 分 " + s + " 秒") : ("約 " + m + " 分鐘");
  }

  function estimateWaitForTarget(bookId, chIdx, deps) {
    const d = deps || {};
    const books = Array.isArray(d.books) ? d.books : [];
    const activeGenTask = d.activeGenTask || null;
    const genQueue = Array.isArray(d.genQueue) ? d.genQueue : [];
    const activeGenStartedAt = d.activeGenStartedAt || 0;
    const activeGenFirstPostEmitted = !!d.activeGenFirstPostEmitted;
    const estimateChapterMs = typeof d.estimateChapterMs === "function" ? d.estimateChapterMs : function () { return 18000; };
    const getActiveModelId = typeof d.getActiveModelId === "function" ? d.getActiveModelId : function () { return "gemini-3.8-flash"; };
    const getModelDefaultStats = typeof d.getModelDefaultStats === "function" ? d.getModelDefaultStats : function () { return { firstPostMs: 6000, samples: 0 }; };

    const b = books.find(function (x) { return String(x.id) === String(bookId); });
    const targetEstMs = b ? estimateChapterMs(b, chIdx) : 18000;
    const modelId = getActiveModelId();
    const st = (function () {
      try {
        const m = JSON.parse((typeof localStorage !== "undefined" ? localStorage.getItem("xstudy_eta_stats_v1") : null) || "{}");
        return m[modelId] || getModelDefaultStats(modelId);
      } catch (e) {
        return getModelDefaultStats(modelId);
      }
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
      const activeBook = books.find(function (x) { return String(x.id) === String(activeGenTask.bookId); });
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
            const qb = books.find(function (x) { return String(x.id) === String(genQueue[i].bookId); });
            const qEst = qb ? estimateChapterMs(qb, genQueue[i].chapterIdx) : 18000;
            remainingMs += qEst;
            fullRemainingMs += qEst;
          }
          remainingMs += firstPostTargetMs;
          fullRemainingMs += targetEstMs;
        } else {
          for (let i = 0; i < genQueue.length; i++) {
            const qb = books.find(function (x) { return String(x.id) === String(genQueue[i].bookId); });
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
          const qb = books.find(function (x) { return String(x.id) === String(genQueue[i].bookId); });
          const qEst = qb ? estimateChapterMs(qb, genQueue[i].chapterIdx) : 18000;
          remainingMs += qEst;
          fullRemainingMs += qEst;
        }
        remainingMs += firstPostTargetMs;
        fullRemainingMs += targetEstMs;
      } else {
        aheadCount = genQueue.length;
        for (let i = 0; i < genQueue.length; i++) {
          const qb = books.find(function (x) { return String(x.id) === String(genQueue[i].bookId); });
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
      isQueuedTarget: isQueuedTarget,
    };
  }

  let _settingsQueueTickerId = null;

  function isSettingsQueueTickerActive() {
    return !!_settingsQueueTickerId;
  }

  function syncSettingsQueueTicker(deps) {
    const d = deps || {};
    const getState = typeof d.getTickerState === "function" ? d.getTickerState : function () { return {}; };
    const stModal = document.getElementById("settings-modal");
    const stQueuePanel = document.getElementById("stab-queue");
    const isTabOpen = !!(stModal && !stModal.classList.contains("hidden") && stQueuePanel && !stQueuePanel.classList.contains("hidden"));
    const cur = getState();
    const hasWork = !!(cur.activeGenTask || cur.resplitTask || cur.coverageAuditTask || (cur.aiSplittingCount > 0));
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
      const live = getState();
      const stillWorking = !!(live.activeGenTask || live.resplitTask || live.coverageAuditTask || (live.aiSplittingCount > 0));
      if (!stillOpen || !stillWorking) {
        clearInterval(_settingsQueueTickerId);
        _settingsQueueTickerId = null;
        return;
      }
      const host = document.getElementById("settings-queue-container");
      if (!host) return;
      if (live.activeGenTask) {
        const secEl = host.querySelector("[data-queue-live-sec]");
        if (secEl && live.activeGenStartedAt) {
          secEl.textContent = Math.max(0, Math.floor((Date.now() - live.activeGenStartedAt) / 1000)) + "s";
        }
        const etaEl = host.querySelector("[data-queue-live-eta]");
        if (etaEl && typeof d.estimateWaitForTarget === "function") {
          const aw = d.estimateWaitForTarget(live.activeGenTask.bookId, live.activeGenTask.chapterIdx);
          etaEl.textContent = aw
            ? (aw.isOverEstimate ? "生成較久，持續處理中" : ("整章預計還需 " + formatDurationShort(aw.fullRemainingMs)))
            : "計算中";
        }
      }
      if (live.resplitTask) {
        const rEl = host.querySelector("[data-resplit-live-sec]");
        if (rEl) {
          rEl.textContent = Math.max(0, Math.floor((Date.now() - live.resplitTask.startedAt) / 1000)) + "s";
        }
      }
      if (live.coverageAuditTask) {
        const cEl = host.querySelector("[data-cov-live-sec]");
        if (cEl) {
          cEl.textContent = Math.max(0, Math.floor((Date.now() - live.coverageAuditTask.startedAt) / 1000)) + "s";
        }
      }
    }, 1000);
  }

  function bindQueueDragHandlers(deps) {
    const d = deps || {};
    const list = document.getElementById("settings-queue-list");
    if (!list || list.__dragBound) return;
    list.__dragBound = true;
    let dragFrom = -1, dragOver = -1;
    let longPressTimer = null;
    let startX = 0, startY = 0;
    let suppressQueueClickUntil = 0;

    function startQueueDrag(row, captureEl, pointerId) {
      if (!row || !row.isConnected) return;
      if (typeof d.setQueueDragging === "function") d.setQueueDragging(true);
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
      if (typeof d.setQueueDragging === "function") d.setQueueDragging(false);
      suppressQueueClickUntil = Date.now() + 350;
      if (f !== t && t >= 0 && typeof d.reorderGenQueue === "function") d.reorderGenQueue(f, t);
      else if (typeof d.renderSettingsQueueTab === "function") d.renderSettingsQueueTab();
    }
    list.addEventListener("pointerup", finishDrag);
    list.addEventListener("pointercancel", finishDrag);
  }

  function renderSettingsQueueTab(deps) {
    const d = deps || {};
    const host = document.getElementById("settings-queue-container");
    if (!host) return;
    const books = Array.isArray(d.books) ? d.books : [];
    const genQueue = Array.isArray(d.genQueue) ? d.genQueue : [];
    const activeGenTask = d.activeGenTask || null;
    const activeGenStartedAt = d.activeGenStartedAt || 0;
    const aiSplittingBookIds = d.aiSplittingBookIds || new Set();
    const resplit = d.resplitTask || null;
    const covTask = d.coverageAuditTask || null;
    const errs = Array.isArray(d.genErrorLogs) ? d.genErrorLogs : [];
    const failedList = Array.isArray(d.genFailedTasks) ? d.genFailedTasks : [];
    const escapeHtml = typeof d.escapeHtml === "function" ? d.escapeHtml : function (s) { return String(s || ""); };
    const findChapterByIdx = typeof d.findChapterByIdx === "function" ? d.findChapterByIdx : function () { return null; };

    const bookMap = Object.create(null);
    books.forEach(function (x) {
      if (x && x.id !== undefined) bookMap[String(x.id)] = x;
    });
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

    const resplitFb = (typeof window !== "undefined" && window.__pendingResplitFallback) ? window.__pendingResplitFallback : null;
    if (resplitFb) {
      const fbLabel = resplitFb.mode === "subchunks" ? "AI 章節命名未完成" : "AI 語意切分未完成";
      parts.push(
        '<div data-resplit-fallback-card="1" style="border:1px solid var(--xblue);border-left:3px solid var(--xblue);border-radius:12px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;">' +
          '<div style="min-width:0;">' +
            '<div style="font-size:12px;color:var(--xblue);font-weight:700;">' + escapeHtml(fbLabel) + '（已保留原章節）</div>' +
            '<div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(resplitFb.bookTitle || resplitFb.bookId || "") + ' · 目標 ' + (Number(resplitFb.targetY) || 1) + ' 章</div>' +
            '<div style="font-size:12px;color:var(--muted);line-height:1.45;">原因：' + escapeHtml(resplitFb.reason || "AI 服務暫時無法完成") + '</div>' +
          '</div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
            '<button type="button" class="btn btn-primary" style="padding:5px 10px;font-size:12px;" data-action="apply-resplit-fallback">改用本地均分完成</button>' +
            '<button type="button" class="btn btn-ghost" style="padding:5px 10px;font-size:12px;" data-action="dismiss-resplit-fallback">保留原章節</button>' +
          '</div>' +
        '</div>'
      );
    }

    const covQueue = Array.isArray(d.coverageTaskQueue) ? d.coverageTaskQueue : [];
    if (covTask) {
      const cSec = Math.max(0, Math.floor((Date.now() - covTask.startedAt) / 1000));
      const modeLabel = covTask.mode === "supplement" ? "補遺" : "體檢";
      parts.push('<div style="border:1px solid var(--xblue);border-radius:12px;padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;"><div style="min-width:0;"><div style="font-size:12px;color:var(--xblue);font-weight:700;">' + escapeHtml(covTask.label || ("覆蓋率" + modeLabel + "中")) + ' · <span data-cov-live-sec="1">' + cSec + 's</span></div><div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml((covTask.bookTitle || covTask.bookId || "") + (covTask.chTitle ? " - " + covTask.chTitle : "")) + '</div><div style="font-size:12px;color:var(--muted);">階段：' + escapeHtml(covTask.stage || "處理中") + '</div></div><button type="button" class="btn btn-ghost" style="padding:4px 10px;font-size:12px;color:#e0245e;flex-shrink:0;" data-action="abort-coverage-audit">中止</button></div>');
    }
    if (covQueue.length > 0) {
      const covRows = covQueue.map(function (t, qi) {
        const mTag = t.mode === "supplement" ? (t.includeOmitted ? "補遺(含略過)" : "補遺") : "體檢";
        return '<div style="border:1px solid var(--border);border-radius:10px;padding:7px 10px;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;">' +
          '<div style="min-width:0;"><span style="color:var(--xblue);font-weight:700;margin-right:6px;">' + escapeHtml(mTag) + '</span>' +
          '<span style="font-weight:600;">' + escapeHtml((t.bookTitle || t.bookId || "") + (t.chTitle ? " - " + t.chTitle : "")) + '</span></div>' +
          '<button type="button" class="btn btn-ghost" style="padding:2px 8px;font-size:11.5px;flex-shrink:0;" data-action="remove-cov-queue-item" data-idx="' + qi + '">移除</button>' +
          '</div>';
      }).join("");
      parts.push('<div style="display:flex;flex-direction:column;gap:6px;"><div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:700;color:var(--muted);"><span>待執行覆蓋率／補遺（' + covQueue.length + '）</span>' +
        (!covTask ? '<button type="button" class="btn btn-ghost" style="padding:2px 8px;font-size:11.5px;color:#e0245e;" data-action="abort-coverage-audit">清空</button>' : "") +
        '</div>' + covRows + '</div>');
    }

    if (activeGenTask) {
      const b = bookMap[String(activeGenTask.bookId)] || null;
      const bTitle = b ? (b.title || b.id) : activeGenTask.bookId;
      const ch = findChapterByIdx(b, activeGenTask.chapterIdx);
      const chTitle = ch ? (ch.title || ("第 " + (Number(activeGenTask.chapterIdx) + 1) + " 章")) : ("第 " + (Number(activeGenTask.chapterIdx) + 1) + " 章");
      const sec = activeGenStartedAt ? Math.max(0, Math.floor((Date.now() - activeGenStartedAt) / 1000)) : 0;
      const aw = typeof d.estimateWaitForTarget === "function" ? d.estimateWaitForTarget(activeGenTask.bookId, activeGenTask.chapterIdx) : null;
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
      if (activeGenTask && typeof d.estimateChapterMs === "function") {
        const ab = bookMap[String(activeGenTask.bookId)];
        const aEst = ab ? d.estimateChapterMs(ab, activeGenTask.chapterIdx) : 18000;
        const aElapsed = activeGenStartedAt > 0 ? Math.max(0, Date.now() - activeGenStartedAt) : 0;
        cumMs = Math.max(5000, aEst - aElapsed);
      }
      const QUEUE_PREVIEW_LIMIT = 50;
      let showAll = !!d.showAll;
      if (genQueue.length <= QUEUE_PREVIEW_LIMIT && showAll) {
        showAll = false;
        if (typeof d.setShowAll === "function") d.setShowAll(false);
      }
      const visibleCount = showAll ? genQueue.length : Math.min(genQueue.length, QUEUE_PREVIEW_LIMIT);
      parts.push('<div id="settings-queue-list" style="display:flex;flex-direction:column;gap:6px;">');
      for (let idx = 0; idx < visibleCount; idx++) {
        const item = genQueue[idx];
        const b = bookMap[String(item.bookId)];
        const bTitle = b ? (b.title || b.id) : item.bookId;
        const ch = findChapterByIdx(b, item.chapterIdx);
        const chTitle = ch ? (ch.title || ("第 " + (Number(item.chapterIdx) + 1) + " 章")) : ("第 " + (Number(item.chapterIdx) + 1) + " 章");
        const itemMs = typeof d.estimateChapterMs === "function" ? (b ? d.estimateChapterMs(b, item.chapterIdx) : 18000) : 0;
        cumMs += itemMs;
        const qEtaTxt = cumMs > 0 ? (" · 預計 " + formatDurationShort(cumMs) + " 後完成") : "";
        parts.push('<div class="queue-drag-row" data-qidx="' + idx + '" style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--bg);user-select:none;"><span class="queue-drag-handle" data-qidx="' + idx + '" title="拖曳調整順序" style="cursor:grab;touch-action:none;color:var(--muted);display:inline-flex;align-items:center;padding:4px 2px;flex-shrink:0;">' + gripSvg + '</span><div style="flex:1;min-width:0;"><div style="font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(bTitle) + '</div><div style="font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(chTitle + qEtaTxt) + '</div></div>' + (idx > 0 ? '<button type="button" class="btn btn-ghost" style="padding:2px 6px;font-size:11.5px;color:var(--xblue);flex-shrink:0;" data-action="queue-move-top" data-qidx="' + idx + '">置頂</button>' : '') + '<button type="button" class="btn btn-ghost" style="padding:2px 6px;font-size:11.5px;color:var(--muted);flex-shrink:0;" data-action="queue-remove-item" data-qidx="' + idx + '">移除</button></div>');
      }
      parts.push('</div>');
      if (!showAll && genQueue.length > QUEUE_PREVIEW_LIMIT) {
        parts.push('<button type="button" class="btn btn-ghost" style="width:100%;padding:8px;font-size:12.5px;margin-top:4px;border:1px dashed var(--border);" data-action="queue-show-all">展開全部（還有 ' + (genQueue.length - QUEUE_PREVIEW_LIMIT) + ' 筆待處理）</button>');
      } else if (showAll && genQueue.length > QUEUE_PREVIEW_LIMIT) {
        parts.push('<button type="button" class="btn btn-ghost" style="width:100%;padding:8px;font-size:12.5px;margin-top:4px;border:1px dashed var(--border);" data-action="queue-collapse-list">收合為只顯示前 50 筆</button>');
      }
    }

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

    const toastHist = (XS.uiKit && typeof XS.uiKit.getToastHistory === "function")
      ? XS.uiKit.getToastHistory()
      : (Array.isArray(global._xstudyToastHistory) ? global._xstudyToastHistory : []);
    parts.push('<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;"><span style="font-size:12.5px;font-weight:700;color:var(--muted);">近期通知紀錄（' + toastHist.length + '）</span>' + (toastHist.length > 0 ? '<button type="button" class="btn btn-ghost" style="padding:2px 6px;font-size:11.5px;" data-action="queue-clear-toasts">清除</button>' : '') + '</div>');
    if (toastHist.length === 0) {
      parts.push('<div style="font-size:12px;color:var(--muted);padding:10px;text-align:center;border:1px dashed var(--border);border-radius:10px;">目前尚無通知紀錄</div>');
    } else {
      parts.push('<div style="display:flex;flex-direction:column;gap:5px;max-height:220px;overflow-y:auto;">');
      toastHist.slice(-20).reverse().forEach(function (t) {
        const isErr = t && t.type === "err";
        const isOk = t && t.type === "ok";
        const dotColor = isErr ? "#e0245e" : (isOk ? "#10b981" : "var(--xblue)");
        const txtColor = isErr ? "#e0245e" : "var(--text)";
        parts.push('<div style="font-size:12px;padding:6px 10px;border:1px solid var(--border);border-radius:8px;display:flex;align-items:flex-start;gap:6px;line-height:1.4;">' +
          '<span style="width:6px;height:6px;border-radius:999px;background:' + dotColor + ';margin-top:5px;flex-shrink:0;"></span>' +
          '<span style="color:var(--muted);font-family:monospace;font-size:11px;flex-shrink:0;">' + escapeHtml((t && t.timeStr) || "") + '</span>' +
          '<span style="color:' + txtColor + ';word-break:break-word;">' + escapeHtml((t && t.message) || "") + '</span>' +
          '</div>');
      });
      parts.push('</div>');
    }

    host.innerHTML = parts.join("");
    bindQueueDragHandlers(d.dragDeps);
    syncSettingsQueueTicker(d.tickerDeps);
  }

  XS.queueUi = {
    formatDurationShort: formatDurationShort,
    estimateWaitForTarget: estimateWaitForTarget,
    isSettingsQueueTickerActive: isSettingsQueueTickerActive,
    syncSettingsQueueTicker: syncSettingsQueueTicker,
    bindQueueDragHandlers: bindQueueDragHandlers,
    renderSettingsQueueTab: renderSettingsQueueTab,
  };
})(globalThis);
