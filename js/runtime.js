(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

  const BOOT_GUARD_KEYS = [
    "__XSTUDY_VER_NUM__",
    "__legacyLsCleaned",
    "__libDragToFolderBound",
    "__swReg",
    "__notifyAppUpdateAvailable",
    "__onAppUpdateReload",
    "__pendingSwUpdateNotify",
    "_hasGlobalAutoScrollListener",
    "_hasGlobalHeaderScrollListener",
    "_v120ChScrollBound",
    "_v125EscBound",
    "_prevChGestureBound",
    "_customDialogBackdropBound",
    "_onlineSyncBound",
    "_gdriveSilentRenewTimer",
    "_xstudyLogs",
  ];

  const BOOK_SWITCH_TRANSIENT_KEYS = [
    "_preserveScrollOnce",
    "_lastRoundKey",
    "_lastRoundTs",
    "_userClickedGoToTop",
    "_waitingEtaTimer",
    "_pendingRegenDensity",
  ];

  const TRANSIENT_KEYS = [
    "_deepGeneratingIds",
    "_imgRecoverInFlight",
    "_imgRecoverTried",
    "_preserveScrollOnce",
    "_pendingRegenDensity",
    "_lastRoundKey",
    "_lastRoundTs",
    "_userClickedGoToTop",
    "_waitingEtaTimer",
    "_genRunning",
    "_isAutoGeneratingNextChapter",
    "_lastApiErr",
    "_lastGenError",
    "__activeResplitTask",
    "__pendingResplitFallback",
    "__bookSwitchSeq",
    "__activeCoverageAuditTask",
    "__coverageAuditTimerId",
    "__splitRecCache",
    "__bgAiSplitPromise",
    "__pregenDeepRunning",
    "__resplitTimerId",
    "__xstudyResetting",
    "_silentRenewNotified",
    "_userClearingApiKey",
  ];

  const bootGuards = Object.create(null);
  const transient = Object.create(null);

  function bindProxy(target, bucket, key) {
    if (Object.prototype.hasOwnProperty.call(target, key)) {
      const desc = Object.getOwnPropertyDescriptor(target, key);
      if (desc && !desc.get && !desc.set) {
        bucket[key] = target[key];
      }
    }
    try {
      Object.defineProperty(target, key, {
        configurable: true,
        enumerable: true,
        get: function () {
          return bucket[key];
        },
        set: function (val) {
          bucket[key] = val;
        },
      });
    } catch (e) {
      // If a host environment locks the property, keep bucket usable directly.
    }
  }

  for (let i = 0; i < BOOT_GUARD_KEYS.length; i++) {
    bindProxy(global, bootGuards, BOOT_GUARD_KEYS[i]);
  }
  for (let i = 0; i < TRANSIENT_KEYS.length; i++) {
    bindProxy(global, transient, TRANSIENT_KEYS[i]);
  }

  function clearTimerHandle(handle) {
    if (!handle) return;
    try { clearInterval(handle); } catch (e) {}
    try { clearTimeout(handle); } catch (e) {}
  }

  function resetOnBookSwitch() {
    if (transient._waitingEtaTimer) {
      clearTimerHandle(transient._waitingEtaTimer);
    }
    for (let i = 0; i < BOOK_SWITCH_TRANSIENT_KEYS.length; i++) {
      const key = BOOK_SWITCH_TRANSIENT_KEYS[i];
      if (key === "_preserveScrollOnce" || key === "_userClickedGoToTop") {
        transient[key] = false;
      } else {
        transient[key] = null;
      }
    }
  }

  function resetAllTransient(opts) {
    opts = opts || {};
    clearTimerHandle(transient._waitingEtaTimer);
    clearTimerHandle(transient.__resplitTimerId);
    clearTimerHandle(transient.__coverageAuditTimerId);
    for (let i = 0; i < TRANSIENT_KEYS.length; i++) {
      const key = TRANSIENT_KEYS[i];
      if (opts.preserveResetting && key === "__xstudyResetting") continue;
      if (key === "_deepGeneratingIds" || key === "_imgRecoverInFlight" || key === "_imgRecoverTried") {
        transient[key] = undefined;
      } else if (
        key === "_preserveScrollOnce" ||
        key === "_userClickedGoToTop" ||
        key === "_genRunning" ||
        key === "_isAutoGeneratingNextChapter" ||
        key === "__pregenDeepRunning" ||
        key === "__xstudyResetting" ||
        key === "_silentRenewNotified" ||
        key === "_userClearingApiKey"
      ) {
        transient[key] = false;
      } else {
        transient[key] = null;
      }
    }
  }

  XS.runtime = {
    BOOT_GUARD_KEYS: BOOT_GUARD_KEYS.slice(),
    TRANSIENT_KEYS: TRANSIENT_KEYS.slice(),
    BOOK_SWITCH_TRANSIENT_KEYS: BOOK_SWITCH_TRANSIENT_KEYS.slice(),
    bootGuards: bootGuards,
    transient: transient,
    resetOnBookSwitch: resetOnBookSwitch,
    resetAllTransient: resetAllTransient,
  };
})(globalThis);
