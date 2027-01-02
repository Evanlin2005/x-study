(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

  function getMoreHorizIcon() {
    if (XS.uiKit && XS.uiKit.ICONS && XS.uiKit.ICONS.moreHoriz) {
      return XS.uiKit.ICONS.moreHoriz;
    }
    return '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>';
  }

  function computeBookChapterStats(b, chapterCache, chKey) {
    const totalCh = ((b && b.chapters) || []).length;
    let readyCount = 0;
    let totalTweets = 0;
    ((b && b.chapters) || []).forEach(function (c, idx) {
      const chIdx =
        c.index !== undefined && c.index !== null
          ? c.index
          : c.idx !== undefined && c.idx !== null
            ? c.idx
            : idx;
      const cache = chapterCache && chKey ? chapterCache[chKey(b.id, chIdx)] : null;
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
  }

  function moveBookToFolder(bookId, fid, deps) {
    const state = deps.getState();
    const b = state.books.find(function (x) {
      return String(x.id) === String(bookId);
    });
    if (!b) return false;
    const nextFid = !fid || fid === "uncategorized" ? "" : String(fid);
    const curFid = !b.folderId || b.folderId === "uncategorized" || !deps.getFolderById(b.folderId) ? "" : String(b.folderId);
    if (curFid === nextFid) {
      const sameName = nextFid ? ((deps.getFolderById(nextFid) && deps.getFolderById(nextFid).name) || "該資料夾") : "未分類";
      deps.showToast("「" + (b.title || "教材") + "」已在「" + sameName + "」中");
      return false;
    }
    b.folderId = nextFid;
    b.updatedAt = Date.now();
    deps.persistIndexOnly();
    deps.renderLibraryView();
    deps.enqueueIndexSync();
    const targetFolder = nextFid ? deps.getFolderById(nextFid) : null;
    const targetName = targetFolder ? targetFolder.name : "未分類";
    deps.showToast("已將「" + (b.title || "教材") + "」移至「" + targetName + "」");
    return true;
  }

  function bindLibraryDragToFolder(deps) {
    if (typeof document === "undefined" || global.__libDragToFolderBound) return;
    global.__libDragToFolderBound = true;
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
        const state = deps.getState();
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
        deps.moveBookToFolder(bId, dropPill.dataset.fid);
      }
    }

    document.addEventListener("pointerup", finishLibDrag);
    document.addEventListener("pointercancel", finishLibDrag);
  }

  function formatRelativeReadTime(ts, nowTs) {
    const t = Number(ts) || 0;
    if (!t) return "";
    const now = typeof nowTs === "number" ? nowTs : Date.now();
    const diffSec = Math.max(0, Math.floor((now - t) / 1000));
    if (diffSec < 60) return "剛剛";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return diffMin + " 分鐘前";
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return diffHr + " 小時前";
    const diffDay = Math.floor(diffHr / 24);
    return diffDay + " 天前";
  }

  function isCustomFolderId(fid, folders) {
    const id = String(fid || "");
    if (!id || id === "__recent__" || id === "all" || id === "uncategorized") return false;
    return Array.isArray(folders) && folders.some(function (f) { return f && String(f.id) === id; });
  }

  function clearAllRecentReads(deps) {
    const state = deps.getState();
    const now = Date.now();
    let count = 0;
    (state.books || []).forEach(function (b) {
      if (!b || !(Number(b.lastReadAt) > 0)) return;
      const dismissed = Number(b.recentDismissedAt) || 0;
      if (dismissed < Number(b.lastReadAt)) {
        b.recentDismissedAt = Math.max(now, Number(b.lastReadAt));
        count++;
      }
    });
    if (count > 0) {
      if (typeof deps.persistIndexOnly === "function") deps.persistIndexOnly();
      if (typeof deps.enqueueIndexSync === "function") deps.enqueueIndexSync();
    }
    return count;
  }

  function bindFolderPillLongPress(deps) {
    if (typeof document === "undefined" || global.__libFolderLpBound) return;
    global.__libFolderLpBound = true;
    let timer = null;
    let startX = 0;
    let startY = 0;
    let targetFid = "";
    let suppressClickUntil = 0;
    const clear = function () {
      if (timer) { clearTimeout(timer); timer = null; }
      targetFid = "";
    };
    document.addEventListener("pointerdown", function (ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      const pill = ev.target && ev.target.closest ? ev.target.closest('#lib-folder-bar .folder-pill[data-action="lib-filter-folder"]') : null;
      if (!pill) return;
      const fid = pill.getAttribute("data-fid") || "";
      const state = deps.getState();
      if (!isCustomFolderId(fid, state.folders)) return;
      clear();
      startX = ev.clientX;
      startY = ev.clientY;
      targetFid = fid;
      timer = setTimeout(function () {
        const fidNow = targetFid;
        clear();
        if (!fidNow) return;
        suppressClickUntil = Date.now() + 500;
        if (typeof navigator !== "undefined" && navigator.vibrate) {
          try { navigator.vibrate(12); } catch (_) {}
        }
        state.libFolderFilter = fidNow;
        openRenameFolderDialog(deps);
      }, 500);
    });
    document.addEventListener("pointermove", function (ev) {
      if (!timer) return;
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 10) clear();
    });
    document.addEventListener("pointerup", clear);
    document.addEventListener("pointercancel", clear);
    document.addEventListener("contextmenu", function (ev) {
      const pill = ev.target && ev.target.closest ? ev.target.closest('#lib-folder-bar .folder-pill[data-action="lib-filter-folder"]') : null;
      if (!pill) return;
      const fid = pill.getAttribute("data-fid") || "";
      const state = deps.getState();
      if (isCustomFolderId(fid, state.folders)) {
        ev.preventDefault();
      }
    });
    document.addEventListener("click", function (ev) {
      if (suppressClickUntil && Date.now() < suppressClickUntil) {
        const inFolderBar = ev.target && ev.target.closest && ev.target.closest("#lib-folder-bar");
        if (inFolderBar) {
          ev.stopImmediatePropagation();
          ev.preventDefault();
          suppressClickUntil = 0;
        }
      }
    }, true);
  }

  function renderLibraryView(deps) {
    bindLibraryDragToFolder(deps);
    bindFolderPillLongPress(deps);
    const state = deps.getState();
    const esc = deps.escapeHtml;
    const chapterCache = deps.getChapterCache();
    const chKey = deps.chKey;
    const genQueue = deps.getGenQueue();
    const activeGenTask = deps.getActiveGenTask();
    const folderBar = document.getElementById("lib-folder-bar");
    const list = document.getElementById("library-list");
    if (!folderBar || !list) return;

    const folderMap = Object.create(null);
    (state.folders || []).forEach(function (f) {
      if (f && f.id) folderMap[f.id] = f;
    });
    const folderCounts = Object.create(null);
    (state.books || []).forEach(function (b) {
      if (b && b.folderId && folderMap[b.folderId]) {
        folderCounts[b.folderId] = (folderCounts[b.folderId] || 0) + 1;
      }
    });
    const recentBooks = (state.books || [])
      .filter(function (b) {
        if (!b || !(Number(b.lastReadAt) > 0)) return false;
        const dismissed = Number(b.recentDismissedAt) || 0;
        return dismissed < Number(b.lastReadAt);
      })
      .sort(function (a, b) {
        return (Number(b.lastReadAt) || 0) - (Number(a.lastReadAt) || 0);
      });
    const totalCount = state.books.length;
    const activeFilter = state.libFolderFilter || "__recent__";

    let fHtml =
      '<button class="folder-pill ' +
      (activeFilter === "__recent__" ? "active" : "") +
      '" data-action="lib-filter-folder" data-fid="__recent__" type="button">最近閱讀' +
      (recentBooks.length ? " (" + recentBooks.length + ")" : "") +
      "</button>";
    fHtml +=
      '<button class="folder-pill ' +
      (activeFilter === "all" ? "active" : "") +
      '" data-action="lib-filter-folder" data-fid="all" type="button">全部教材 (' +
      totalCount +
      ")</button>";
    (state.folders || []).forEach(function (f) {
      const cnt = folderCounts[f.id] || 0;
      fHtml +=
        '<button class="folder-pill ' +
        (activeFilter === f.id ? "active" : "") +
        '" data-action="lib-filter-folder" data-fid="' +
        esc(f.id) +
        '" type="button" title="長按可改名或刪除">' +
        esc((f.icon ? f.icon + " " : "") + f.name) +
        " (" +
        cnt +
        ")" +
        "</button>";
    });
    fHtml +=
      '<button class="folder-pill" style="color:var(--xblue); border-color:var(--xblue); font-weight:800;" data-action="open-new-folder" type="button" aria-label="新增資料夾">＋</button>';
    folderBar.innerHTML = fHtml;

    const bookStatsMap = Object.create(null);
    const getCachedBookStats = function (b) {
      if (!bookStatsMap[b.id]) bookStatsMap[b.id] = computeBookChapterStats(b, chapterCache, chKey);
      return bookStatsMap[b.id];
    };

    let filtered;
    if (activeFilter === "__recent__") {
      filtered = recentBooks;
    } else {
      filtered = state.books.filter(function (b) {
        if (activeFilter === "uncategorized" && b.folderId && folderMap[b.folderId]) return false;
        if (activeFilter !== "all" && activeFilter !== "uncategorized" && b.folderId !== activeFilter) return false;
        return true;
      });
    }

    const recentBarHtml = (activeFilter === "__recent__" && recentBooks.length > 0)
      ? '<div style="display:flex; justify-content:flex-end; margin-bottom:2px;"><button type="button" class="btn btn-ghost" style="min-height:28px; padding:2px 10px; font-size:12px; color:var(--text-muted);" data-action="clear-recent-reads">清除最近閱讀</button></div>'
      : "";

    if (!filtered.length) {
      list.innerHTML = activeFilter === "__recent__"
        ? '<div style="padding:36px 16px; text-align:center; color:var(--text-muted); font-size:13.5px; font-weight:700;">目前沒有最近閱讀紀錄<br><span style="font-size:12px; font-weight:500;">點上方「全部教材」開啟書本後將自動出現在此</span></div>'
        : '<div style="padding:36px 16px; text-align:center; color:var(--text-muted); font-size:13.5px; font-weight:700;">此資料夾目前沒有符合條件的教材</div>';
      return;
    }

    const queueCountByBook = Object.create(null);
    (genQueue || []).forEach(function (item) {
      if (item && item.bookId) {
        queueCountByBook[item.bookId] = (queueCountByBook[item.bookId] || 0) + 1;
      }
    });

    const ellipsisIcon = getMoreHorizIcon();

    list.innerHTML = recentBarHtml + filtered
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
          bookActionHTML = '<button class="btn" style="min-height:30px; padding:4px 10px; font-size:12px; font-weight:700; background:var(--xblue-soft); color:var(--xblue); border:1px solid var(--xblue); border-radius:9999px; display:inline-flex; align-items:center; gap:4px;" data-action="gen-status-hint" data-book-id="' + esc(b.id) + '" type="button">生成中</button>';
        }

        const bookMenuBtnHTML = '<button class="x-ico-btn" style="width:32px; height:32px; border:none; background:transparent;" data-action="open-book-menu" data-book-id="' + esc(b.id) + '" type="button" data-tip="教材操作" aria-label="教材操作">' + ellipsisIcon + '</button>';
        const relRead = b.lastReadAt > 0 ? formatRelativeReadTime(b.lastReadAt) : "";

        return [
          '<div class="book-card x-list-row ' + (isCurrent ? "active-book" : "") + '" data-book-id="' + esc(b.id) + '">',
          '  <div class="x-list-top">',
          '    <div class="x-list-info">',
          '      <div class="x-list-title">' + esc(b.title) + (isCurrent ? '<span class="x-list-cur">閱讀中</span>' : "") + '</div>',
          '      <div class="x-list-meta">' + esc(deps.getFolderDisplay(b.folderId)) + " · " + readyCount + "/" + totalCh + " 章 · " + totalTweets + " 則" + (relRead ? (" · " + esc(relRead) + "閱讀") : "") + '</div>',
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

  function openNewFolderDialog(deps) {
    if (deps.resetAiFolderEmojiCache) deps.resetAiFolderEmojiCache();
    deps.openCustomDialog(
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

  function openRenameBookDialog(bookId, deps) {
    const state = deps.getState();
    const esc = deps.escapeHtml;
    const book = state.books.find(function (b) { return b.id === bookId; });
    if (!book) return;
    if (deps.resetAiBookTitleCache) deps.resetAiBookTitleCache(bookId);
    deps.openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800;">重新命名教材</div>',
        '<div style="margin:10px 0;">',
        '  <label class="field-label" for="dlg-book-title">教材名稱</label>',
        '  <input id="dlg-book-title" class="input-box" type="text" value="' + esc(book.title) + '" />',
        '</div>',
        '<div style="display:flex; gap:8px; margin-bottom:12px;">',
        '  <button class="btn btn-ghost" style="font-size:12px; padding:4px 8px;" data-action="ai-book-title" data-book-id="' + esc(book.id) + '" type="button">AI 命名</button>',
        '</div>',
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-primary" data-action="confirm-rename-book" data-book-id="' + esc(book.id) + '" type="button">確認儲存</button>',
        '</div>',
      ].join(""),
    );
  }

  function openRenameFolderDialog(deps) {
    const state = deps.getState();
    const esc = deps.escapeHtml;
    const folder = deps.getFolderById(state.libFolderFilter);
    if (!folder) return;
    if (deps.resetAiFolderEmojiCache) deps.resetAiFolderEmojiCache();
    deps.openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800;">重新命名資料夾</div>',
        '<div class="grid-2" style="align-items:end;">',
        '  <div><label class="field-label" for="dlg-rn-icon">資料夾圖示</label><input id="dlg-rn-icon" class="input-box" type="text" maxlength="4" value="' +
          esc(folder.icon) +
          '" /></div>',
        '  <div><label class="field-label" for="dlg-rn-name">新名稱</label><input id="dlg-rn-name" class="input-box" type="text" value="' +
          esc(folder.name) +
          '" /></div>',
        "</div>",
        '<div style="display:flex; gap:8px; margin:10px 0;">',
        '  <button class="btn btn-ghost" style="font-size:12px; padding:4px 8px;" data-action="ai-folder-emoji" data-name-id="dlg-rn-name" data-icon-id="dlg-rn-icon" type="button">AI 選 Emoji</button>',
        '  <button class="btn btn-danger" style="font-size:12px; padding:4px 8px; margin-left:auto;" data-action="open-delete-folder" type="button">刪除資料夾</button>',
        "</div>",
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-primary" data-action="confirm-rename-folder" type="button">儲存名稱</button>',
        "</div>",
      ].join(""),
    );
  }

  function openDeleteFolderDialog(deps) {
    const state = deps.getState();
    const esc = deps.escapeHtml;
    const folder = deps.getFolderById(state.libFolderFilter);
    if (!folder) return;
    deps.openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800; color:var(--rose);">刪除資料夾「' +
          esc(folder.name) +
          "」？</div>",
        '<div style="font-size:13px; color:var(--text-2);">資料夾內的教材<b>不會被刪除</b>，會安全移回「未分類」，並於 1.5 秒後同步雲端。</div>',
        '<div class="grid-2">',
        '  <button class="btn btn-ghost" data-action="close-dialog" type="button">取消</button>',
        '  <button class="btn btn-danger" data-action="confirm-delete-folder" type="button">確認刪除資料夾</button>',
        "</div>",
      ].join(""),
    );
  }

  function openMoveBookDialog(bookId, deps) {
    const state = deps.getState();
    const esc = deps.escapeHtml;
    const book = state.books.find(function (b) {
      return b.id === bookId;
    });
    if (!book) return;
    const options = [{ id: "", icon: "📂", name: "未分類" }].concat(
      state.folders || [],
    );
    deps.openCustomDialog(
      [
        '<div style="font-size:16px; font-weight:800;">移動「' +
          esc(book.title) +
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
              esc(book.id) +
              '" data-fid="' +
              esc(f.id) +
              '" type="button">' +
              esc(f.icon + " " + f.name) +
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

  XS.libraryUi = {
    isCustomFolderId: isCustomFolderId,
    clearAllRecentReads: clearAllRecentReads,
    formatRelativeReadTime: formatRelativeReadTime,
    computeBookChapterStats: computeBookChapterStats,
    moveBookToFolder: moveBookToFolder,
    bindLibraryDragToFolder: bindLibraryDragToFolder,
    renderLibraryView: renderLibraryView,
    openNewFolderDialog: openNewFolderDialog,
    openRenameBookDialog: openRenameBookDialog,
    openRenameFolderDialog: openRenameFolderDialog,
    openDeleteFolderDialog: openDeleteFolderDialog,
    openMoveBookDialog: openMoveBookDialog,
  };
})(globalThis);
