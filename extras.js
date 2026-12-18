// extras.js - X-Study v11 擴充功能：API Key 防呆與一鍵除錯報告
(function () {
  'use strict';

  // ================= 1. 錯誤日誌攔截 (最多存 30 筆至 window._xstudyLogs) =================
  window._xstudyLogs = window._xstudyLogs || [];

  function addLog(type, detail) {
    const time = new Date().toTimeString().split(' ')[0];
    let message = '';
    if (typeof detail === 'string') {
      message = detail;
    } else if (detail && detail.stack) {
      message = detail.stack;
    } else if (detail && detail.message) {
      message = detail.message;
    } else {
      try {
        message = JSON.stringify(detail);
      } catch (e) {
        message = String(detail);
      }
    }
    window._xstudyLogs.push({ time, type, detail: message });
    if (window._xstudyLogs.length > 30) {
      window._xstudyLogs.shift();
    }
  }

  // 攔截 window error
  window.addEventListener('error', function (event) {
    addLog('error', `${event.message || 'Error'} at ${event.filename || 'unknown'}:${event.lineno || 0}:${event.colno || 0}`);
  });

  // 攔截 unhandledrejection
  window.addEventListener('unhandledrejection', function (event) {
    const reason = event.reason;
    const msg = reason && (reason.stack || reason.message) ? (reason.stack || reason.message) : String(reason);
    addLog('unhandledrejection', msg);
  });

  // 攔截 console.error
  const origConsoleError = console.error;
  console.error = function (...args) {
    try {
      const msg = args.map(a => {
        if (typeof a === 'string') return a;
        if (a && a.stack) return a.stack;
        try { return JSON.stringify(a); } catch (e) { return String(a); }
      }).join(' ');
      addLog('console.error', msg);
    } catch (e) {}
    return origConsoleError.apply(console, args);
  };

  // ================= 通用 Toast 提示 =================
  function showToast(msg) {
    if (typeof window.showToast === 'function' && window.showToast !== showToast) {
      window.showToast(msg);
      return;
    }
    const wrap = document.getElementById('toast-wrap') || document.body;
    const toast = document.createElement('div');
    toast.className = 'toast show';
    toast.style.cssText = 'background:rgba(23,23,23,0.92); color:#fff; border:1px solid rgba(255,255,255,0.2); padding:10px 16px; border-radius:12px; font-weight:700; font-size:13px; z-index:999999; box-shadow:0 6px 18px rgba(0,0,0,0.4); margin:8px auto; max-width:90%; text-align:center; pointer-events:auto; backdrop-filter:blur(8px);';
    toast.textContent = msg;
    wrap.appendChild(toast);
    setTimeout(() => {
      toast.style.transition = 'opacity 0.3s ease';
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 300);
    }, 3500);
  }

  // ================= 2. API Key 防呆與密碼顯示切換 =================
  function validateApiKey(key) {
    const val = (key || '').trim();
    if (val && !val.startsWith('AIza')) {
      showToast('⚠️ API Key 格式提醒：Gemini API Key 通常以 "AIza" 開頭，請確認是否複製完整。');
    }
  }

  function setupApiKeyFeature() {
    const input = document.getElementById('set-api-key');
    if (!input) return;

    // 插入「👁️ 顯示」按鈕
    if (!document.getElementById('btn-toggle-api-key')) {
      const toggleBtn = document.createElement('button');
      toggleBtn.id = 'btn-toggle-api-key';
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn btn-ghost';
      toggleBtn.textContent = '👁️ 顯示';
      toggleBtn.style.padding = '8px 12px';
      toggleBtn.style.fontSize = '12px';
      toggleBtn.style.fontWeight = '700';
      toggleBtn.style.whiteSpace = 'nowrap';
      toggleBtn.style.cursor = 'pointer';

      // 用 flex wrapper 整合
      const wrapper = document.createElement('div');
      wrapper.id = 'api-key-wrapper';
      wrapper.style.display = 'flex';
      wrapper.style.gap = '8px';
      wrapper.style.alignItems = 'center';
      wrapper.style.width = '100%';

      if (input.parentNode) {
        input.parentNode.insertBefore(wrapper, input);
        input.style.flex = '1';
        wrapper.appendChild(input);
        wrapper.appendChild(toggleBtn);
      }

      toggleBtn.addEventListener('click', function (e) {
        e.preventDefault();
        if (input.type === 'password') {
          input.type = 'text';
          toggleBtn.textContent = '🙈 隱藏';
        } else {
          input.type = 'password';
          toggleBtn.textContent = '👁️ 顯示';
        }
      });
    }

    // 綁定輸入驗證（儲存/變更時）
    if (!input._hasValidationHook) {
      input._hasValidationHook = true;
      input.addEventListener('change', function () {
        validateApiKey(input.value);
      });
      input.addEventListener('blur', function () {
        validateApiKey(input.value);
      });
    }
  }

  // 攔截 localStorage 儲存以防呆
  try {
    const origSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, val) {
      if (typeof key === 'string' && (key.toLowerCase().includes('key') || key.toLowerCase().includes('api')) && typeof val === 'string') {
        const lowerKey = key.toLowerCase();
        if (!lowerKey.includes('secret') && !lowerKey.includes('folder') && !lowerKey.includes('model')) {
          validateApiKey(val);
        }
      }
      return origSetItem.apply(this, arguments);
    };
  } catch (e) {}

  // ================= 3. 除錯報告生成與複製 =================
  function getCurrentModel() {
    try {
      const customInput = document.getElementById('setting-gemini-model-custom');
      const modelSelect = document.getElementById('setting-gemini-model');
      if (modelSelect) {
        if (modelSelect.value === '__custom__' && customInput && customInput.value.trim()) {
          return customInput.value.trim();
        }
        if (modelSelect.value) {
          return modelSelect.value;
        }
      }
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.toLowerCase().includes('model')) {
          const v = localStorage.getItem(k);
          if (v && v.length < 50) return v;
        }
      }
    } catch (e) {}
    return 'gemini-3.8-flash (預設)';
  }

  function getMaskedKey() {
    let key = '';
    try {
      const input = document.getElementById('set-api-key');
      if (input && input.value) {
        key = input.value.trim();
      }
      if (!key) {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && (k.toLowerCase().includes('api_key') || k.toLowerCase().includes('apikey') || k === 'gemini_api_key')) {
            const v = localStorage.getItem(k);
            if (v && typeof v === 'string' && v.trim()) {
              key = v.trim();
              break;
            }
          }
        }
      }
    } catch (e) {}

    if (!key) {
      return '（未設定，使用環境預設金鑰）';
    }
    const len = key.length;
    const prefix = key.slice(0, 4);
    return `${prefix}**** (長度: ${len} 字元)`;
  }

  function generateDebugReport() {
    const time = new Date().toLocaleString('zh-TW', { timeZoneName: 'short' });
    const model = getCurrentModel();
    const keyFormat = getMaskedKey();
    const logs = (window._xstudyLogs || []).map((l, i) => `[${i + 1}] [${l.time}] [${l.type}] ${l.detail}`).join('\n') || '（無錯誤紀錄）';

    return `=== X-Study 一鍵除錯報告 ===
版本：X-Study v11
時間：${time}
模型：${model}
Key格式：${keyFormat}
網址：${window.location.href}
UserAgent：${navigator.userAgent}

--- 錯誤紀錄 (最新 30 筆) ---
${logs}
============================`;
  }

  function copyDebugReport() {
    const text = generateDebugReport();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        showToast('📋 已複製除錯報告至剪貼簿！');
      }).catch(() => {
        fallbackCopy(text);
      });
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.pointerEvents = 'none';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast('📋 已複製除錯報告至剪貼簿！');
    } catch (e) {
      showToast('⚠️ 複製失敗，請手動複製除錯報告');
    }
  }

  // ================= 4. 更新 #xstudy-ver-badge 與設置按鈕 =================
  function setupVerBadge() {
    let badge = document.getElementById('xstudy-ver-badge');
    if (!badge) {
      const rightGroup = document.querySelector('.header-right-group') || document.querySelector('.top-header');
      if (rightGroup) {
        badge = document.createElement('button');
        badge.id = 'xstudy-ver-badge';
        badge.type = 'button';
        badge.className = 'pill pill-purple';
        badge.style.fontSize = '11px';
        badge.style.fontWeight = '800';
        badge.style.padding = '3px 8px';
        badge.style.marginLeft = '4px';
        rightGroup.prepend(badge);
      }
    }

    if (badge) {
      badge.textContent = 'X-Study v11';
      badge.style.pointerEvents = 'auto';
      badge.style.cursor = 'pointer';
      badge.title = '點擊直接複製除錯報告';

      if (!badge._hasDebugClick) {
        badge._hasDebugClick = true;
        badge.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          copyDebugReport();
        });
      }
    }
  }

  function setupSettingsReportButton() {
    if (document.getElementById('btn-copy-debug-report')) return;

    const btn = document.createElement('button');
    btn.id = 'btn-copy-debug-report';
    btn.type = 'button';
    btn.className = 'btn btn-ghost btn-full';
    btn.style.marginTop = '8px';
    btn.style.fontWeight = '800';
    btn.style.display = 'flex';
    btn.style.alignItems = 'center';
    btn.style.justifyContent = 'center';
    btn.style.gap = '6px';
    btn.textContent = '📋 一鍵複製除錯報告';
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      copyDebugReport();
    });

    const settingsModal = document.getElementById('settings-modal');
    if (!settingsModal) return;

    // 尋找設定頁版本號開關下方
    let verRow = null;
    const candidates = ['set-ver-toggle', 'set-version-toggle', 'setting-ver-toggle', 'setting-version-toggle'];
    for (const id of candidates) {
      const el = document.getElementById(id);
      if (el) {
        verRow = el.closest('.settings-row') || el.parentElement;
        break;
      }
    }

    if (!verRow) {
      const rows = settingsModal.querySelectorAll('.settings-row');
      for (const row of rows) {
        if (row.textContent && row.textContent.includes('版本號')) {
          verRow = row;
          break;
        }
      }
    }

    if (!verRow) {
      const all = settingsModal.querySelectorAll('*');
      for (const el of all) {
        if (el.children.length === 0 && el.textContent && el.textContent.includes('版本號')) {
          verRow = el.closest('.settings-row') || el.closest('.step-card') || el.parentElement;
          if (verRow) break;
        }
      }
    }

    if (verRow && verRow.parentNode) {
      verRow.parentNode.insertBefore(btn, verRow.nextSibling);
    } else {
      const stab = document.getElementById('stab-general');
      if (stab) {
        const card = stab.querySelector('.step-card');
        if (card) {
          card.appendChild(btn);
        } else {
          stab.appendChild(btn);
        }
      }
    }
  }

  // ================= 5. 生命週期與 DOM 監聽 =================
  function initAll() {
    setupVerBadge();
    setupApiKeyFeature();
    setupSettingsReportButton();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAll);
  } else {
    initAll();
  }

  window.addEventListener('load', initAll);

  try {
    const observer = new MutationObserver(function () {
      setupVerBadge();
      setupApiKeyFeature();
      setupSettingsReportButton();
    });
    observer.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true
    });
  } catch (e) {}

  document.addEventListener('click', function (e) {
    if (e.target && e.target.closest && e.target.closest('[data-action*="settings"], [data-stab]')) {
      setTimeout(setupSettingsReportButton, 100);
      setTimeout(setupApiKeyFeature, 100);
    }
  });

})();
