(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

  const ICONS = Object.freeze({
    flag: '<svg class="x-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>',
    arrowRight: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>',
    chevronsDown: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 6 12 11 17 6"/><polyline points="7 13 12 18 17 13"/></svg>',
    zap: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
    stopSquare: '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>',
    moreHoriz: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>',
    bookmarkFill: '<svg class="x-ico" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
    bookmark: '<svg class="x-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
    chevronUp: '<svg class="x-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 15 12 9 18 15"/></svg>',
    pencil: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
    trash: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>',
    cycle: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>',
    checkSquare: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
  });

  function _formatTimeHMS(ts) {
    const d = new Date(ts);
    const pad = function (n) { return String(n).padStart(2, "0"); };
    return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
  }

  function getToastHistory() {
    return Array.isArray(global._xstudyToastHistory) ? global._xstudyToastHistory.slice() : [];
  }

  function clearToastHistory() {
    global._xstudyToastHistory = [];
  }

  function showToast(msg, onClickOrOpts, extraOpts) {
    const strMsg = String(msg || "");
    const onClick = typeof onClickOrOpts === "function" ? onClickOrOpts : null;
    const opts = (onClickOrOpts && typeof onClickOrOpts === "object")
      ? onClickOrOpts
      : ((extraOpts && typeof extraOpts === "object") ? extraOpts : {});
    const force = !!opts.force;
    const passive = !!opts.passive;
    const isMuted = !force && passive && localStorage.getItem("xstudy_mute_toasts") !== "0";

    let toastType = "";
    let histType = "info";
    if (opts.level === "error" || /❌|失敗|錯誤|無法|異常|⚠️|過期|限流|逾時|離線|無效|損毀|找不到|中斷|拒絕/.test(strMsg)) {
      toastType = " toast-err";
      histType = "err";
    } else if (/✅|成功|完成|完畢|已複製|已更新|已套用|已同步|已刪除|已重新命名|已儲存|已切換|已停止/.test(strMsg)) {
      toastType = " toast-ok";
      histType = "ok";
    }
    let cleanMsg = strMsg;
    if (!/Emoji/i.test(strMsg)) {
      cleanMsg = strMsg.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").replace(/\s{2,}/g, " ").trim();
    }
    const finalText = cleanMsg || strMsg;

    // 紀錄歷史通知（上限 60 筆；3 秒內完全相同訊息不重複刷爆）
    try {
      if (!Array.isArray(global._xstudyToastHistory)) global._xstudyToastHistory = [];
      const nowTs = Date.now();
      const hist = global._xstudyToastHistory;
      const last = hist.length ? hist[hist.length - 1] : null;
      if (!(last && last.message === finalText && (nowTs - last.ts) < 3000)) {
        hist.push({
          ts: nowTs,
          timeStr: _formatTimeHMS(nowTs),
          type: histType,
          message: finalText,
          muted: isMuted,
        });
        if (hist.length > 60) hist.splice(0, hist.length - 60);
        if (toastType === " toast-err" && typeof global._recordXStudyLog === "function") {
          global._recordXStudyLog("toast.error", finalText, "");
        }
      }
    } catch (e) {}

    if (isMuted) return;
    const wrap = document.getElementById("toast-wrap");
    if (!wrap) return;
    const dismissDelay = toastType === " toast-err" ? 6500 : 4500;

    // 同文防重複閃爍：若已存在同文字的可見 toast，僅重設其計時器
    const existingList = wrap.children || [];
    for (let i = 0; i < existingList.length; i++) {
      const ex = existingList[i];
      if (ex && ex.dataset && ex.dataset.toastText === finalText) {
        if (typeof ex._rescheduleDismiss === "function") ex._rescheduleDismiss(dismissDelay);
        return;
      }
    }

    const el = document.createElement("div");
    el.className = "toast-item" + toastType;
    if (!el.dataset) el.dataset = {};
    el.dataset.toastText = finalText;
    el.textContent = finalText;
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

    el._rescheduleDismiss = scheduleDismiss;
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

  const _busyButtonLocks = Object.create(null);

  async function runWithBusyButton(lockKey, opts, taskFn) {
    opts = opts || {};
    const key = String(lockKey || "default");
    const silent = !!opts.silent;
    if (_busyButtonLocks[key]) {
      if (!silent && opts.busyToast) showToast(opts.busyToast, { force: true });
      return { ok: false, busy: true };
    }
    _busyButtonLocks[key] = true;
    if (!silent && opts.startToast) showToast(opts.startToast, { force: true });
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

  function startDriveOpProgress(title, btnSelector, busyLabel, opts, deps) {
    opts = opts || {};
    if (opts.silent || typeof document === "undefined") {
      return { update: function () {}, stop: function () {} };
    }
    const esc = (deps && typeof deps.escapeHtml === "function")
      ? deps.escapeHtml
      : function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]; }); };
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
        "<div style=\"font-weight:700; font-size:12.5px; color:var(--xblue);\">" + esc(title) + "（已耗時 " + sec + " 秒）</div>" +
        "<div style=\"font-size:12px; color:var(--text-muted); margin-top:4px;\">" + esc(phase) + "</div>" +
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

  function closePopoverMenu(id) {
    if (typeof document === "undefined") return;
    const p = document.getElementById(id || "ch-popover-menu");
    if (p) p.remove();
  }

  function positionPopoverMenu(popover, anchorBtn, opts) {
    if (!popover || !anchorBtn || typeof anchorBtn.getBoundingClientRect !== "function") return;
    opts = opts || {};
    const maxCap = Number(opts.maxWidth) > 0 ? Number(opts.maxWidth) : 240;
    const minPref = Number(opts.minWidth) > 0 ? Number(opts.minWidth) : 172;
    const gap = Number(opts.gap) >= 0 ? Number(opts.gap) : 6;
    const rect = anchorBtn.getBoundingClientRect();
    const cz = parseFloat((typeof getComputedStyle === "function" ? getComputedStyle(popover).zoom : 1)) || 1;
    const vv = (typeof window !== "undefined") ? window.visualViewport : null;
    const vvOk = !!(vv && Math.abs((vv.scale || 1) - 1) < 0.01);
    const vw = (vvOk && vv.width) ? vv.width : (typeof window !== "undefined" ? window.innerWidth : 390);
    const vh = (vvOk && vv.height) ? vv.height : (typeof window !== "undefined" ? window.innerHeight : 844);
    const vvTop = vvOk ? (vv.offsetTop || 0) : 0;
    const vvLeft = vvOk ? (vv.offsetLeft || 0) : 0;
    let saPadL = 0, saPadR = 0, saPadT = 0, saPadB = 0;
    if (typeof document !== "undefined" && document.body && typeof getComputedStyle === "function") {
      const saProbe = document.createElement("div");
      saProbe.style.cssText = "position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);";
      document.body.appendChild(saProbe);
      const sa = getComputedStyle(saProbe);
      saPadL = parseFloat(sa.paddingLeft) || 0;
      saPadR = parseFloat(sa.paddingRight) || 0;
      saPadT = parseFloat(sa.paddingTop) || 0;
      saPadB = parseFloat(sa.paddingBottom) || 0;
      if (saProbe.parentNode) saProbe.parentNode.removeChild(saProbe);
    }
    const safeLeft = vvLeft + Math.max(12, saPadL);
    const safeRight = vvLeft + vw - Math.max(12, saPadR);
    const safeTop = vvTop + Math.max(12, saPadT);
    const safeBottom = vvTop + vh - Math.max(12, saPadB);
    const availW = Math.max(120, Math.floor((safeRight - safeLeft) / cz));
    const capW = Math.min(maxCap, availW);
    popover.style.minWidth = Math.min(minPref, capW) + "px";
    popover.style.maxWidth = capW + "px";
    popover.style.maxHeight = Math.max(80, Math.floor((safeBottom - safeTop) / cz)) + "px";
    const pRect = popover.getBoundingClientRect();
    let left = rect.left;
    let top = rect.bottom + gap;
    if (left + pRect.width > safeRight) {
      left = safeRight - pRect.width;
    }
    if (left < safeLeft) left = safeLeft;
    if (top + pRect.height > safeBottom) {
      top = rect.top - pRect.height - gap;
    }
    if (top < safeTop) top = safeTop;
    if (top + pRect.height > safeBottom) {
      top = Math.max(safeTop, safeBottom - pRect.height);
    }
    popover.style.left = (left / cz) + "px";
    popover.style.top = (top / cz) + "px";
  }

  XS.uiKit = {
    ICONS: ICONS,
    showToast: showToast,
    getToastHistory: getToastHistory,
    clearToastHistory: clearToastHistory,
    runWithBusyButton: runWithBusyButton,
    startDriveOpProgress: startDriveOpProgress,
    positionPopoverMenu: positionPopoverMenu,
    closePopoverMenu: closePopoverMenu,
  };
})(globalThis);
