"use strict";

module.exports = async function run_sync_storage(h) {
  const {
    fs, path, vm, assert, ROOT,
    htmlSrc, appSrc, swSrc, cssSrc, geminiMdSrc, refArchMdSrc,
    getOrderedModuleScriptsFromHtml, getAllFrontendSource,
    createEnv, runTest,
  } = h;

  await runTest("A1. 開頁先拉再推鎖：hydrated=false 時禁止自動上傳", async () => {
    const { api } = createEnv();
    let pushed = 0;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.autoSync = true;
    api.setGDriveLoggedIn(true);
    api.DriveSync.hydrated = false;
    api.DriveSync.call = async (act) => {
      if (act === "save_index" || act === "save_book") pushed++;
      return { ok: true };
    };
    api.persistIndexOnly();
    await api.DriveSync.flush();
    assert.strictEqual(pushed, 0, "未拉取前絕不能上傳");
    assert.strictEqual(api.DriveSync.dirtyIndex, true, "變更須留在待同步佇列");
  });

  await runTest("A2. CAS 樂觀鎖：舊平板 (rev 2) 無法覆蓋手機雲端 (rev 5)", async () => {
    const { api } = createEnv();
    let savedIndex = false;
    let pulled = false;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.autoSync = true;
    api.setGDriveLoggedIn(true);
    api.DriveSync.hydrated = true;
    api.DriveSync.cloudVersionBlocked = false;
    api.DriveSync.setLocalBaseRev(2);
    api.DriveSync.dirtyIndex = true;
    api.DriveSync.call = async (act) => {
      if (act === "load_index") return { ok: true, data: { syncRev: 5, lastWriterAppVerNum: 148, schemaVersion: 6 } };
      if (act === "load_all") { pulled = true; return { ok: true, index: { syncRev: 5, folders: [], books: [] }, books: {} }; }
      if (act === "save_index") savedIndex = true;
      return { ok: true };
    };
    await api.DriveSync.flush();
    assert.strictEqual(savedIndex, false, "舊機絕不可覆蓋較新雲端");
    assert.strictEqual(pulled, true, "偵測衝突後須改拉雲端");
  });

  await runTest("A3. 版本落差攔截：舊版分頁遇到新版雲端 (v199) 立刻鎖死上傳", async () => {
    const { api } = createEnv();
    api.DriveSync.cfg.connected = true;
    api.setGDriveLoggedIn(true);
    api.DriveSync.hydrated = false;
    api.DriveSync.cloudVersionBlocked = false;
    api.DriveSync.call = async (act) => {
      if (act === "load_index") return { ok: true, data: { syncRev: 9, lastWriterAppVerNum: 199, schemaVersion: 6 } };
      return { ok: true };
    };
    await api.DriveSync.autoCheckRemoteOnBoot();
    assert.strictEqual(api.DriveSync.cloudVersionBlocked, true);
    assert.strictEqual(api.DriveSync.hydrated, false);
  });

  await runTest("A4. 上傳失敗保留 dirty 標記與 pending 旗標不吞錯", async () => {
    const { api, lsMap } = createEnv();
    api.DriveSync.cfg.connected = true;
    api.setGDriveLoggedIn(true);
    api.DriveSync.cloudVersionBlocked = false;
    api.DriveSync.hydrated = true;
    api.DriveSync.setLocalBaseRev(5);
    api.state.books = [{ id: "bk1", title: "書1", chapters: [] }];
    api.DriveSync.dirtyBooks = { bk1: true };
    api.DriveSync.dirtyIndex = true;
    api.DriveSync.call = async (act) => {
      if (act === "load_index") return { ok: true, data: { syncRev: 5, lastWriterAppVerNum: 148, schemaVersion: 6 } };
      if (act === "save_book") throw new Error("Network 503");
      return { ok: true };
    };
    await api.DriveSync.flush();
    assert.strictEqual(api.DriveSync.dirtyBooks.bk1, true, "失敗後 dirtyBooks 不可被清掉");
    assert.strictEqual(api.DriveSync.dirtyIndex, true, "失敗後 dirtyIndex 不可被清掉");
    assert.strictEqual(lsMap.get("xstudy_pending_index_sync"), "1");
  });

  await runTest("A5. 防倒退熔斷確認 ＋ 本機時光機自動備份與一鍵還原", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    api.DriveSync.setLocalBaseRev(5);
    api.state.folders = [{ id: "f_bio", name: "生化", icon: "🧬" }];
    api.state.books = [{
      id: "bk_bio", title: "生化4到7", folderId: "f_bio", updatedAt: 2000,
      chapters: Array.from({ length: 10 }, (_, i) => ({ index: i, title: "Ch " + (i + 1), status: "ready" }))
    }];
    api.state.quizResults = { p1: { answered: 1, correct: 1, passed: true } };
    const regressedRemote = {
      schemaVersion: 6, syncRev: 5, updatedAt: 1500, folders: [],
      books: [{
        id: "bk_bio", title: "生化4到7", folderId: "", updatedAt: 1000,
        chapters: Array.from({ length: 29 }, (_, i) => ({ index: i, title: "Old " + (i + 1), status: "pending" }))
      }]
    };
    env.setConfirmResult(false);
    const rCancel = await api.applyRestoredPayload(regressedRemote, {}, null, { snapshotReason: "測試取消" });
    assert.strictEqual(rCancel.aborted, true, "使用者取消時應中止覆寫");
    assert.strictEqual(api.state.books[0].chapters.length, 10);
    assert.strictEqual(api.state.books[0].folderId, "f_bio");

    env.setConfirmResult(true);
    await api.applyRestoredPayload(regressedRemote, {}, null, { snapshotReason: "測試前自動備份" });
    assert.strictEqual(api.state.books[0].chapters.length, 29);

    const snaps = await api.loadTimeMachineSnapshots();
    assert(snaps.length >= 1, "須自動建立時光機還原點");
    await api.renderTimeMachineUI();
    const tmHtml = getEl("time-machine-list").innerHTML;
    assert(tmHtml.includes("1 本教材") && tmHtml.includes("還原"), "時光機 UI 應顯示還原點");
    assert(!/[⏳✅⚠️❌🔥✨🗑️☁️]/.test(tmHtml), "時光機介面嚴禁裝飾 Emoji");

    await api.restoreTimeMachineSnapshot(snaps[0].id);
    assert.strictEqual(api.state.books[0].chapters.length, 10, "時光機應還原回 10 章");
    assert.strictEqual(api.state.books[0].folderId, "f_bio", "時光機應還原回生化資料夾");
  });

  await runTest("A6. 拔除背景全量覆寫 handleDrivePush() 且設定頁含時光機容器", async () => {
    const matches = appSrc.match(/setTimeout\(function\s*\(\)\s*\{\s*handleDrivePush\(\);\s*\},\s*500\);/g);
    assert.strictEqual(matches, null, "不應殘留背景自動全量推播");
    assert(htmlSrc.includes('id="time-machine-box"'), "index.html 須包含時光機容器");
  });

  await runTest("B6. PersistentDB.setKV 避開 localStorage 爆倉並清理 v3~v5 舊鍵", async () => {
    const { api, lsMap } = createEnv();
    lsMap.set("xstudy_v3_books", "[1]");
    lsMap.set("xstudy_v4_profile", "{}");
    lsMap.set("xstudy_v5_folders", "[]");
    lsMap.set("xstudy_v6_books_v3", "[huge]");
    lsMap.set("xstudy_gemini_api_key", "keep_me");
    await api.PersistentDB.setKV("books_v3", [{ id: "b1", title: "大教材" }]);
    assert.strictEqual(lsMap.has("xstudy_v6_books_v3"), false);
    assert.strictEqual(lsMap.has("xstudy_v3_books"), false);
    assert.strictEqual(lsMap.has("xstudy_v4_profile"), false);
    assert.strictEqual(lsMap.has("xstudy_v5_folders"), false);
    assert.strictEqual(lsMap.get("xstudy_gemini_api_key"), "keep_me");
  });

  await runTest("B7. 刪書同步停佇列、清殘留統計（不誤傷相似前綴）與閱讀進度", async () => {
    const { api, deletedChapters } = createEnv();
    api.state.books = [
      { id: "b_del", title: "待刪書", chapters: [{ idx: 3, title: "Ch3" }, { index: 4, title: "Ch4" }] },
      { id: "b_keep", title: "保留書", chapters: [{ index: 0, title: "Keep0" }] }
    ];
    api.state.currentBookId = "b_del";
    api.state.chapterStats = { "b_del__3": { rounds: 2 }, "b_del__99": { rounds: 1 }, "b_keep__0": { rounds: 5 }, "b_del_extra__0": { rounds: 7 } };
    api.chapterCache["b_del__3"] = { rawText: "x" };
    api.chapterCache["b_del__4"] = { rawText: "y" };
    api.genQueue = [{ bookId: "b_del", chapterIdx: 3 }, { bookId: "b_keep", chapterIdx: 0 }];
    api.genFailedTasks = [{ bookId: "b_del", chapterIdx: 3 }];
    api.saveReadingState({
      updatedAt: 1, activeBookId: "b_del", activeChapterIdx: 3,
      chapters: { "b_del::3": { postId: "p1" }, "b_keep::0": { postId: "p2" } }
    });
    api.setMockGenerate(() => new Promise(() => {}));
    await api.deleteBookCompletely("b_del");
    assert.strictEqual(api.state.books.length, 1);
    assert(deletedChapters.includes("b_del__3") && deletedChapters.includes("b_del__4"));
    assert.strictEqual(api.state.chapterStats["b_del__3"], undefined);
    assert.strictEqual(api.state.chapterStats["b_del__99"], undefined);
    assert.strictEqual(api.state.chapterStats["b_keep__0"].rounds, 5);
    assert.strictEqual(api.state.chapterStats["b_del_extra__0"].rounds, 7);
    const remaining = (api.activeGenTask ? [api.activeGenTask] : []).concat(api.genQueue);
    assert.strictEqual(remaining.length, 1);
    assert.strictEqual(remaining[0].bookId, "b_keep");
    const rsAfter = api.loadReadingState();
    assert.strictEqual(rsAfter.chapters["b_del::3"], undefined);
    assert.strictEqual(rsAfter.chapters["b_keep::0"].postId, "p2");
  });

  await runTest("D10. 雲端中文導覽檔 00_資料夾說明與教材對照表.txt 正確產出對照書名與資料夾", async () => {
    const { api } = createEnv();
    const txt = api.buildDriveReadmeText({
      syncRev: 12, lastWriterAppVer: "v149",
      folders: [{ id: "f1", name: "口腔病理" }],
      books: [{
        id: "bk_oral", title: "口腔病理 Ch1-3", folderId: "f1",
        chapters: [{ index: 0, status: "ready", imageCount: 4 }, { index: 1, status: "pending", imageCount: 2 }]
      }]
    });
    assert(txt.includes("口腔病理 Ch1-3"), "須列出中文書名");
    assert(txt.includes("資料夾：口腔病理"), "須列出資料夾名稱");
    assert(txt.includes("book_bk_oral.json") && txt.includes("book_bk_oral_imgs.json"), "須對照文字檔與圖片檔名");
    assert(txt.includes("rev 12"), "須含目前同步版次");
  });

  await runTest("D11. 雲端 7 項全面健檢可精準揪出 2 個同名資料夾、重複檔、空檔、缺圖與孤兒檔", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    const mockIndex = {
      syncRev: 5, folders: [],
      books: [{ id: "bk1", title: "生化", chapters: [{ index: 0, imageCount: 3 }] }]
    };
    env.setMockFetch(async (url) => {
      const dec = decodeURIComponent(String(url));
      if (dec.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        return {
          ok: true,
          json: async () => ({
            files: [
              { id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-18T00:00:00Z" },
              { id: "fld_2", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }
            ]
          })
        };
      }
      if (dec.includes("/files/fld_1?fields=id,trashed")) {
        return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      }
      if (dec.includes("'fld_1' in parents")) {
        return {
          ok: true,
          json: async () => ({
            files: [
              { id: "f_idx", name: "settings_index.json", size: "512", mimeType: "application/json" },
              { id: "f_idx_dup", name: "settings_index.json", size: "400", mimeType: "application/json" },
              { id: "f_b1", name: "book_bk1.json", size: "2048", mimeType: "application/json" },
              { id: "f_zero", name: "book_orphan_old.json", size: "0", mimeType: "application/json" }
            ]
          })
        };
      }
      if (dec.includes("'fld_2' in parents")) {
        return { ok: true, json: async () => ({ files: [] }) };
      }
      if (dec.includes("/files/f_idx?alt=media")) {
        return { ok: true, text: async () => JSON.stringify(mockIndex) };
      }
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });
    const rep = await api.runDriveFolderHealthCheck({ silent: true });
    const titles = rep.issues.map((i) => i.title);
    assert(titles.includes("同名推學資料夾檢查"), "須揪出 2 個同名推學資料夾");
    assert(titles.includes("資料夾內同名重複檔"), "須揪出重複 settings_index.json");
    assert(titles.includes("空檔、損毀與容量檢查"), "須揪出 0 位元組空檔");
    assert(titles.includes("文／圖成對與失聯檢查"), "須揪出缺少 book_bk1_imgs.json");
    assert(titles.includes("孤兒殘留檔檢查"), "須揪出 book_orphan_old.json");
    const htmlOut = getEl("drive-health-report").innerHTML;
    assert(htmlOut.includes("發現 2 個同名") && !/[⏳✅⚠️❌🔥✨🗑️☁️]/.test(htmlOut), "健檢報告須清楚呈現異常且無裝飾 Emoji");
  });

  await runTest("E1. 一鍵清理只進垃圾桶（禁 DELETE）、留高 rev 總目錄、護本機書並自動存時光機", async () => {
    const env = createEnv();
    const { api } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    api.state.books = [{ id: "bk_local", title: "本機新建書", chapters: [] }];

    let files = [
      { id: "f_idx_new", name: "settings_index.json", size: "500", mimeType: "application/json" },
      { id: "f_idx_old", name: "settings_index.json", size: "600", mimeType: "application/json" },
      { id: "f_b1", name: "book_bk1.json", size: "1000", mimeType: "application/json" },
      { id: "f_zero", name: "book_zero.json", size: "0", mimeType: "application/json" },
      { id: "f_local", name: "book_bk_local.json", size: "800", mimeType: "application/json" },
      { id: "f_orphan", name: "book_old_deleted.json", size: "900", mimeType: "application/json" }
    ];
    const reqLog = [];
    env.setMockFetch(async (url, opt) => {
      const u = decodeURIComponent(String(url));
      const method = (opt && opt.method) || "GET";
      reqLog.push({ method, u, body: opt && opt.body });
      if (method === "PATCH" && u.includes("/drive/v3/files/") && !u.includes("uploadType=multipart")) {
        const fid = u.split("/drive/v3/files/")[1].split("?")[0];
        const parsed = JSON.parse(opt.body || "{}");
        assert(parsed.trashed === true, "整理動作必須送 trashed:true");
        files = files.filter((f) => f.id !== fid);
        return { ok: true, json: async () => ({ id: fid, trashed: true }) };
      }
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        return { ok: true, json: async () => ({ files: [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }] }) };
      }
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("'fld_1' in parents and trashed = false")) return { ok: true, json: async () => ({ files: files.slice() }) };
      if (u.includes("/files/f_idx_new?alt=media")) return { ok: true, text: async () => JSON.stringify({ syncRev: 8, books: [{ id: "bk1", title: "書1", chapters: [] }] }) };
      if (u.includes("/files/f_idx_old?alt=media")) return { ok: true, text: async () => JSON.stringify({ syncRev: 3, books: [] }) };
      return { ok: true, json: async () => ({ id: "ok", files: [] }), text: async () => "{}" };
    });

    await api.runDriveFolderHealthCheck({ silent: true });
    const r1 = await api.runDriveQuickCleanup({ silent: true });
    assert(r1.ok && r1.trashedCount === 2, "首輪應清掉舊總目錄與 0KB 空檔，暫鎖孤兒檔");
    assert(files.some((f) => f.id === "f_idx_new"), "須保留高 rev 總目錄");
    assert(!files.some((f) => f.id === "f_idx_old") && !files.some((f) => f.id === "f_zero"), "舊副本與空檔須進垃圾桶");
    assert(files.some((f) => f.id === "f_orphan"), "總目錄重複期間不得動孤兒檔");

    const r2 = await api.runDriveQuickCleanup({ silent: true });
    assert(r2.ok && r2.trashedCount === 1, "總目錄唯一後應清掉真正孤兒檔");
    assert(!files.some((f) => f.id === "f_orphan"), "孤兒檔須已移至垃圾桶");
    assert(files.some((f) => f.id === "f_local"), "本機書櫃仍存在的書檔絕不可誤清");
    assert(reqLog.every((r) => r.method !== "DELETE"), "雲端整理嚴禁送出永久 DELETE");
    const snaps = await api.loadTimeMachineSnapshots();
    assert(snaps.length >= 1, "整理前須自動建立本機時光機備份");
  });

  await runTest("E2. 總目錄損毀或本機未上載時鎖定孤兒清理，防誤判正常書", async () => {
    const env = createEnv();
    const { api } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    let idxBody = "{broken_json";
    env.setMockFetch(async (url) => {
      const u = decodeURIComponent(String(url));
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        return { ok: true, json: async () => ({ files: [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }] }) };
      }
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("'fld_1' in parents")) {
        return { ok: true, json: async () => ({ files: [
          { id: "f_idx", name: "settings_index.json", size: "120", mimeType: "application/json" },
          { id: "f_b1", name: "book_bk1.json", size: "1200", mimeType: "application/json" }
        ] }) };
      }
      if (u.includes("/files/f_idx?alt=media")) return { ok: true, text: async () => idxBody };
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });

    const rep1 = await api.runDriveFolderHealthCheck({ silent: true });
    assert(rep1.summary.orphanFiles === 0 && rep1.cleanupPlan.orphanSafeToClean === false, "總目錄損毀時不得誤報孤兒檔");

    idxBody = JSON.stringify({ syncRev: 2, books: [] });
    api.DriveSync.dirtyIndex = true;
    const rep2 = await api.runDriveFolderHealthCheck({ silent: true });
    assert(rep2.cleanupPlan.orphanSafeToClean === false && rep2.cleanupPlan.totalSafeTrashCount === 0, "本機未上載時須鎖定孤兒清理");
  });

  await runTest("E3. 同名資料夾合併只補缺不蓋舊；中途失敗絕不移棄來源資料夾", async () => {
    const env = createEnv();
    const { api } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);

    let failBk2Read = true;
    let fld2Trashed = false;
    const writtenFiles = [];
    const idx1 = { syncRev: 5, folders: [], books: [{ id: "bk1", title: "主書1", chapters: [] }] };
    const idx2 = { syncRev: 4, folders: [{ id: "f_bio", name: "生化" }], books: [{ id: "bk1", title: "舊版書1", chapters: [] }, { id: "bk2", title: "缺漏書2", folderId: "f_bio", chapters: [] }] };

    env.setMockFetch(async (url, opt) => {
      const u = decodeURIComponent(String(url));
      const method = (opt && opt.method) || "GET";
      if (method === "PATCH" && u.includes("/drive/v3/files/fld_2") && !u.includes("uploadType=multipart")) {
        assert(JSON.parse(opt.body || "{}").trashed === true, "舊資料夾只可移至垃圾桶");
        fld2Trashed = true;
        return { ok: true, json: async () => ({ id: "fld_2", trashed: true }) };
      }
      if (u.includes("uploadType=multipart")) {
        writtenFiles.push(String(opt && opt.body || ""));
        return { ok: true, json: async () => ({ id: "new_f" }) };
      }
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        const list = [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-18T00:00:00Z" }];
        if (!fld2Trashed) list.push({ id: "fld_2", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" });
        return { ok: true, json: async () => ({ files: list }) };
      }
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("'fld_1' in parents and name =")) return { ok: true, json: async () => ({ files: (u.includes("index.json") || u.includes("settings_index.json")) ? [{ id: "f_idx1" }] : [] }) };
      if (u.includes("'fld_1' in parents")) return { ok: true, json: async () => ({ files: [
        { id: "f_idx1", name: "settings_index.json", size: "300", mimeType: "application/json" },
        { id: "f_b1", name: "book_bk1.json", size: "500", mimeType: "application/json" }
      ] }) };
      if (u.includes("'fld_2' in parents")) return { ok: true, json: async () => ({ files: [
        { id: "f_idx2", name: "settings_index.json", size: "320", mimeType: "application/json" },
        { id: "f_b1_old", name: "book_bk1.json", size: "400", mimeType: "application/json" },
        { id: "f_b2", name: "book_bk2.json", size: "600", mimeType: "application/json" },
        { id: "f_b2_img", name: "book_bk2_imgs.json", size: "800", mimeType: "application/json" }
      ] }) };
      if (u.includes("/files/f_idx1?alt=media")) return { ok: true, text: async () => JSON.stringify(idx1) };
      if (u.includes("/files/f_idx2?alt=media")) return { ok: true, text: async () => JSON.stringify(idx2) };
      if (u.includes("/files/f_b2?alt=media")) return failBk2Read ? { ok: false, status: 500 } : { ok: true, text: async () => JSON.stringify({ id: "bk2", title: "缺漏書2" }) };
      if (u.includes("/files/f_b2_img?alt=media")) return { ok: true, text: async () => JSON.stringify({ pages: [] }) };
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });

    await api.runDriveFolderHealthCheck({ silent: true });
    const failRes = await api.mergeAndTrashDuplicateDriveFolder("fld_2", { silent: true });
    assert(!failRes.ok && failRes.abortedSafely && !fld2Trashed, "中途失敗必中止且不可移棄舊資料夾");

    failBk2Read = false;
    const okRes = await api.mergeAndTrashDuplicateDriveFolder("fld_2", { silent: true });
    assert(okRes.ok && okRes.mergedCount === 1 && fld2Trashed, "成功補搬 1 本缺漏書後才移棄舊資料夾");
    assert(writtenFiles.some((b) => b.includes("book_bk2.json")) && writtenFiles.some((b) => b.includes("book_bk2_imgs.json")), "須補搬缺漏書文字與圖片檔");
    assert(!writtenFiles.some((b) => b.includes('"name":"book_bk1.json"')), "不可覆蓋主資料夾已存在的 book_bk1.json");
    assert(writtenFiles.some((b) => b.includes("index.json") && b.includes("bk2") && b.includes("f_bio")), "總目錄須寫入 index.json 並補齊新書與自訂資料夾");
  });

  await runTest("E4. 禁棄主資料夾、改連資料夾持久化、操作卡符 1A 且補齊 3 條規則", async () => {
    const env = createEnv();
    const { api, lsMap, getEl } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    env.setMockFetch(async (url) => {
      const u = decodeURIComponent(String(url));
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        return { ok: true, json: async () => ({ files: [
          { id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-18T00:00:00Z" },
          { id: "fld_2", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }
        ] }) };
      }
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("/files/fld_2?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_2", trashed: false }) };
      if (u.includes("'fld_1' in parents")) return { ok: true, json: async () => ({ files: [] }) };
      if (u.includes("'fld_2' in parents")) return { ok: true, json: async () => ({ files: [{ id: "f_idx2", name: "settings_index.json", size: "200", mimeType: "application/json" }] }) };
      if (u.includes("/files/f_idx2?alt=media")) return { ok: true, text: async () => JSON.stringify({ syncRev: 9, books: [{ id: "bk9", title: "新書", chapters: [] }] }) };
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });

    await api.runDriveFolderHealthCheck({ silent: true });
    const htmlOut = getEl("drive-health-report").innerHTML;
    assert(htmlOut.includes("drive-folder-merge-trash") && htmlOut.includes("drive-folder-switch"), "須渲染資料夾合併與切換操作卡");
    assert(!/[⏳✅⚠️❌🔥✨🗑️☁️]/.test(htmlOut), "操作卡不可含裝飾 Emoji");

    const denyActive = await api.trashDuplicateDriveFolder("fld_1", { silent: true });
    assert(!denyActive.ok && denyActive.reason === "cannot_trash_active", "不可直接丟棄連線中主資料夾");

    const swRes = await api.switchActiveDriveFolder("fld_2", { silent: true });
    assert(swRes.ok && swRes.activeFolderId === "fld_2", "應可安全改連至目標資料夾");
    assert(String(lsMap.get("xstudy_drive_preferred_folder_id") || "").includes("fld_2"), "偏好資料夾 ID 須持久化防重整跳回");
    const docSrc = geminiMdSrc + "\n" + refArchMdSrc;
    assert(docSrc.includes("每批全綠燈本機小 commit 紀律") && docSrc.includes("悲觀 ETA 1.35x 體驗原則") && docSrc.includes("大檔容量防呆規範"), "規則檔須收錄新補寫 3 條規則");
  });

  await runTest("E5. 健檢優先辨識真實總目錄 index.json，並正確讀出書單與 rev", async () => {
    const env = createEnv();
    const { api } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.DriveSync.localBaseRev = 12;
    api.setGDriveLoggedIn(true);
    env.setMockFetch(async (url) => {
      const u = decodeURIComponent(String(url));
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) return { ok: true, json: async () => ({ files: [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }] }) };
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("'fld_1' in parents")) return { ok: true, json: async () => ({ files: [
        { id: "f_idx", name: "index.json", size: "500", mimeType: "application/json" },
        { id: "f_b1", name: "book_bk1.json", size: "900", mimeType: "application/json" },
        { id: "f_b1_img", name: "book_bk1_imgs.json", size: "1500", mimeType: "application/json" }
      ] }) };
      if (u.includes("/files/f_idx?alt=media")) return { ok: true, text: async () => JSON.stringify({ syncRev: 12, books: [{ id: "bk1", title: "生化原文書", chapters: [{ imageCount: 3 }] }] }) };
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });
    const rep = await api.runDriveFolderHealthCheck({ silent: true });
    assert(rep.summary.indexedBooks === 1, "須從 index.json 讀出 1 本教材");
    assert(rep.checks.find((c) => c.title === "雙機同步與版次狀態").detail.includes("rev 12"), "須讀出 index.json 的 rev 12");
    assert(rep.checks.find((c) => c.title === "孤兒殘留檔檢查").level === "ok", "有 index.json 時不應誤報總目錄缺失");
  });

  await runTest("E6. 總目錄確實缺失時，文圖成對與雙機同步必亮警告不得誤亮正常", async () => {
    const env = createEnv();
    const { api } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    env.setMockFetch(async (url) => {
      const u = decodeURIComponent(String(url));
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) return { ok: true, json: async () => ({ files: [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }] }) };
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("'fld_1' in parents")) return { ok: true, json: async () => ({ files: [{ id: "f_b1", name: "book_bk1.json", size: "900", mimeType: "application/json" }] }) };
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });
    const rep = await api.runDriveFolderHealthCheck({ silent: true });
    assert(rep.checks.find((c) => c.title === "文／圖成對與失聯檢查").level === "warn", "總目錄缺失時 Check 3 必亮警告");
    assert(rep.checks.find((c) => c.title === "雙機同步與版次狀態").level === "warn", "總目錄缺失時 Check 6 必亮警告");
  });

  await runTest("E7. 開始健檢防連點重入、執行中鎖定按鈕顯示進度，結束自動還原", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    let scanCalls = 0;
    env.setMockFetch(async (url) => {
      const u = decodeURIComponent(String(url));
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        if (u.includes("modifiedTime")) scanCalls++;
        await new Promise((r) => setTimeout(r, 35));
        return { ok: true, json: async () => ({ files: [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }] }) };
      }
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      return { ok: true, json: async () => ({ files: [] }), text: async () => "{}" };
    });
    const p1 = api.runDriveFolderHealthCheck();
    const btn = getEl("__btn_health");
    assert(btn.disabled === true && btn.textContent === "掃描中...", "掃描中按鈕須鎖定並改字");
    assert(String(getEl("drive-health-report").innerHTML || "").includes("正在執行雲端健檢"), "報告區須即時顯示進行中與步驟");
    const p2 = api.runDriveFolderHealthCheck();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert(scanCalls === 1 && r1 === r2, "連按兩次只可執行一次掃描");
    assert(btn.disabled === false && btn.textContent === "開始健檢", "掃描結束按鈕須自動還原");
    const docSrc = geminiMdSrc + "\n" + refArchMdSrc;
    assert(docSrc.includes("網頁單輪改碼 150 行上限") && docSrc.includes("分檔架構時間戳盲點"), "規則檔須補齊 2 條新規則");
  });

  await runTest("E9. 一鍵清理執行中鎖定按鈕改字、顯示逐筆進度與防重入，結束自動還原", async () => {
    const env = createEnv();
    const { api, getEl } = env;
    api.DriveSync.cfg.connected = true;
    api.DriveSync.cfg.folderName = "X-Study_推學教材庫";
    api.setGDriveLoggedIn(true);
    let sawStep2 = false;
    env.setMockFetch(async (url, opt) => {
      const u = decodeURIComponent(String(url));
      if (opt && opt.method === "PATCH" && u.includes("/files/f_b1_old")) {
        sawStep2 = String(getEl("drive-health-report").innerHTML || "").includes("步驟 2/3：移至垃圾桶（1/1）");
        await new Promise((r) => setTimeout(r, 25));
        return { ok: true, json: async () => ({ id: "f_b1_old", trashed: true }) };
      }
      if (u.includes("mimeType = 'application/vnd.google-apps.folder'")) {
        return { ok: true, json: async () => ({ files: [{ id: "fld_1", name: "X-Study_推學教材庫", createdTime: "2026-12-20T00:00:00Z" }] }) };
      }
      if (u.includes("/files/fld_1?fields=id,trashed")) return { ok: true, json: async () => ({ id: "fld_1", trashed: false }) };
      if (u.includes("'fld_1' in parents")) {
        return { ok: true, json: async () => ({ files: [
          { id: "f_idx", name: "index.json", size: "120", modifiedTime: "2026-12-27T10:00:00Z", mimeType: "application/json" },
          { id: "f_b1_new", name: "book_b1.json", size: "1000", modifiedTime: "2026-12-27T10:00:00Z", mimeType: "application/json" },
          { id: "f_b1_old", name: "book_b1.json", size: "900", modifiedTime: "2026-12-26T10:00:00Z", mimeType: "application/json" }
        ] }) };
      }
      if (u.includes("/files/f_idx") && u.includes("alt=media")) {
        return { ok: true, text: async () => JSON.stringify({ syncRev: 2, books: [{ id: "b1", title: "測試書" }], folders: [] }) };
      }
      return { ok: true, json: async () => ({ id: "f_ok", files: [] }), text: async () => "{}" };
    });
    await api.runDriveFolderHealthCheck({ silent: true });
    const p1 = api.runDriveQuickCleanup({ skipConfirm: true });
    const btn = getEl("__btn_cleanup");
    assert(btn.disabled === true && btn.textContent === "清理中...", "清理中按鈕須鎖定改字");
    assert(String(getEl("drive-health-report").innerHTML || "").includes("正在一鍵安全清理雲端異常檔"), "應即時顯示清理進度");
    const busyRes = await api.runDriveQuickCleanup({ skipConfirm: true, silent: true });
    assert(busyRes.busy === true, "清理進行中連點須被防重入鎖擋下");
    const res = await p1;
    assert(res.ok === true && res.trashedCount === 1 && sawStep2, "應成功移至垃圾桶並顯示步驟 2/3 逐筆進度");
    assert(btn.disabled === false && btn.textContent === "一鍵清理 1 個異常檔", "清理結束按鈕須自動還原");
  });

  await runTest("E20. v156 批次3通則：confirmResetAll清IDB與重置鎖、deleteFolderById雙軌正規化、renderSettingsQueueTab線性與50筆上限及1秒跳秒器", async () => {
    const { api, sandbox, getEl, setConfirmResult } = createEnv();

    // 1) deleteFolderById 雙軌入口皆將未分類正規化為 "" 並重置 libFolderFilter
    api.state.folders = [
      { id: "f_bio", name: "生化", icon: "🧬" },
      { id: "f_ana", name: "解剖", icon: "🦴" },
    ];
    api.state.books = [
      { id: "b1", title: "酵素學", folderId: "f_bio", updatedAt: 1, chapters: [] },
      { id: "b2", title: "頭頸解剖", folderId: "f_ana", updatedAt: 1, chapters: [] },
    ];
    api.state.libFolderFilter = "f_bio";
    setConfirmResult(true);
    await api.handleAction("delete-folder", { dataset: { fid: "f_bio", fname: "生化" } });
    assert.strictEqual(api.state.books[0].folderId, "", "delete-folder 刪除後教材 folderId 須正規化為空字串");
    assert.strictEqual(api.state.libFolderFilter, "all", "刪除目前篩選中的資料夾後須切回 all");

    api.state.libFolderFilter = "f_ana";
    await api.handleAction("confirm-delete-folder", { dataset: {} });
    assert.strictEqual(api.state.books[1].folderId, "", "confirm-delete-folder 刪除後教材 folderId 須正規化為空字串");
    assert.strictEqual(api.state.folders.length, 0, "兩個資料夾皆應已移除");

    // 2) renderSettingsQueueTab：65 筆佇列預設 50 筆上限、非連續章節索引正確對應標題、展開/收合與 1 秒跳秒器啟停
    const chapters65 = [];
    const queue65 = [];
    for (let i = 0; i < 65; i++) {
      const realIdx = i * 2 + 10; // 刻意使用非連續章節索引，驗證 findChapterByIdx
      chapters65.push({ index: realIdx, title: "自訂單元_" + realIdx, postCount: 0, status: "pending" });
      queue65.push({ bookId: "b_long", chapterIdx: realIdx });
    }
    api.state.books = [{ id: "b_long", title: "長佇列壓力教材", folderId: "", chapters: chapters65 }];
    api.activeGenTask = null;
    api.genQueue = queue65;
    api.renderSettingsQueueTab();
    const panelHtml50 = getEl("settings-queue-container").innerHTML;
    const rows50 = (panelHtml50.match(/class="queue-drag-row"/g) || []).length;
    assert.strictEqual(rows50, 50, "主佇列面板 65 筆預設應只渲染 50 筆，實際為 " + rows50);
    assert(panelHtml50.includes("自訂單元_10"), "非連續章節索引須透過 findChapterByIdx 顯示正確標題");
    assert(panelHtml50.includes("展開全部（還有 15 筆待處理）"), "須顯示剩餘 15 筆展開按鈕");

    await api.handleAction("queue-show-all", { dataset: {} });
    const panelHtml65 = getEl("settings-queue-container").innerHTML;
    const rows65 = (panelHtml65.match(/class="queue-drag-row"/g) || []).length;
    assert.strictEqual(rows65, 65, "展開全部後主佇列面板應渲染 65 筆，實際為 " + rows65);
    assert(panelHtml65.includes("收合為只顯示前 50 筆"), "展開後須出現收合按鈕");

    await api.handleAction("queue-collapse-list", { dataset: {} });
    const rowsBack = (getEl("settings-queue-container").innerHTML.match(/class="queue-drag-row"/g) || []).length;
    assert.strictEqual(rowsBack, 50, "收合後須回到 50 筆，實際為 " + rowsBack);

    // 2b) 1 秒跳秒器：僅於 #settings-modal 開啟、#stab-queue 顯示且有進行中任務時啟動，離開或結束即停錶
    getEl("settings-modal").classList.remove("hidden");
    getEl("stab-queue").classList.remove("hidden");
    api.activeGenTask = { bookId: "b_long", chapterIdx: 10 };
    api.activeGenStartedAt = Date.now() - 3000;
    api.renderSettingsQueueTab();
    const activeHtml = getEl("settings-queue-container").innerHTML;
    assert(activeHtml.includes("data-queue-live-sec"), "進行中任務須含 data-queue-live-sec 標記");
    assert(activeHtml.includes("data-queue-live-eta"), "進行中任務須含 data-queue-live-eta 標記");
    assert.strictEqual(api.getSettingsQueueTickerActive(), true, "佇列分頁可見且有進行中任務時須啟動 1 秒跳秒器");

    getEl("stab-queue").classList.add("hidden");
    api.syncSettingsQueueTicker();
    assert.strictEqual(api.getSettingsQueueTickerActive(), false, "切換離開佇列分頁須立即停錶");

    getEl("stab-queue").classList.remove("hidden");
    api.activeGenTask = null;
    api.syncSettingsQueueTicker();
    assert.strictEqual(api.getSettingsQueueTickerActive(), false, "無進行中任務時不得啟動跳秒器");
    getEl("settings-modal").classList.add("hidden");

    // 3) confirmResetAll：清空 localStorage 與 IndexedDB 並立起 __xstudyResetting 防重整瞬間寫回
    sandbox.localStorage.setItem("xstudy_test_key", "1");
    await api.PersistentDB.setKV("books_v3", [{ id: "b_old" }]);
    await api.PersistentDB.setChapter("b_old__0", { rawText: "hello", posts: [] });
    await api.confirmResetAll();
    assert.strictEqual(sandbox.__xstudyResetting, true, "confirmResetAll 須立起 __xstudyResetting 鎖阻斷 flushOnLeave");
    assert.strictEqual(sandbox.localStorage.getItem("xstudy_test_key"), null, "confirmResetAll 須清空 xstudy_ localStorage");
    assert.strictEqual(await api.PersistentDB.getKV("books_v3"), null, "confirmResetAll 須清空 IndexedDB kv");
    assert.strictEqual(await api.PersistentDB.getChapter("b_old__0"), null, "confirmResetAll 須清空 IndexedDB chapters");

    // 4) 靜態通則：flushOnLeave 具重置鎖、renderSettingsQueueTab 不含迴圈內 state.books.find
    assert(appSrc.includes("if (window.__xstudyResetting) return;"), "flushOnLeave 須檢查 __xstudyResetting");
    const gpStart = appSrc.indexOf("function renderSettingsQueueTab()");
    const gpNext = appSrc.slice(gpStart + 35).match(/\n  (?:async )?function /);
    const gpBody = appSrc.slice(gpStart, gpNext ? gpStart + 35 + gpNext.index : appSrc.length);
    assert(!gpBody.includes("state.books.find("), "renderSettingsQueueTab 不得在渲染內使用 state.books.find");
  });

  await runTest("E24. 同步 S1 防線：readGDriveJson 錯誤區分、統一互斥鎖、衝突不遞迴與索引版號清暫態", async () => {
    const mkRes = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
      json: async () => JSON.parse(body)
    });

    // 1) readGDriveJson 區分查無檔案/404 與 HTTP 非 OK/空內容/損毀 JSON
    {
      const { api, setMockFetch, cleanupTimers } = createEnv();
      try {
        api.setGDriveLoggedIn(true);

        // 1A) 查無檔案 -> null
        setMockFetch(async () => mkRes(200, JSON.stringify({ files: [] })));
        assert.strictEqual(await api.readGDriveJson("fid", "index.json"), null, "查無檔案應回傳 null");

        // 1B) 檔案清單有 ID 但下載 404 -> null
        setMockFetch(async (url) => {
          if (url.includes("?q=")) return mkRes(200, JSON.stringify({ files: [{ id: "file_1" }] }));
          return mkRes(404, "not found");
        });
        assert.strictEqual(await api.readGDriveJson("fid", "index.json"), null, "HTTP 404 應回傳 null");

        // 1C) 下載 HTTP 503 -> 必須拋錯，絕不可回傳 null 擊穿 CAS
        setMockFetch(async (url) => {
          if (url.includes("?q=")) return mkRes(200, JSON.stringify({ files: [{ id: "file_1" }] }));
          return mkRes(503, "Service Unavailable");
        });
        let err503 = null;
        try { await api.readGDriveJson("fid", "index.json"); } catch (e) { err503 = e; }
        assert(err503 && /503/.test(err503.message), "HTTP 503 必須拋錯而非吞成 null");

        // 1D) 空白內容 -> 必須拋錯
        setMockFetch(async (url) => {
          if (url.includes("?q=")) return mkRes(200, JSON.stringify({ files: [{ id: "file_1" }] }));
          return mkRes(200, "   ");
        });
        let errEmpty = null;
        try { await api.readGDriveJson("fid", "index.json"); } catch (e) { errEmpty = e; }
        assert(errEmpty && /空/.test(errEmpty.message), "空白內容必須拋錯而非回傳 null");

        // 1E) JSON 損毀 -> 必須拋錯
        setMockFetch(async (url) => {
          if (url.includes("?q=")) return mkRes(200, JSON.stringify({ files: [{ id: "file_1" }] }));
          return mkRes(200, "{broken_json");
        });
        let errJson = null;
        try { await api.readGDriveJson("fid", "index.json"); } catch (e) { errJson = e; }
        assert(errJson && /JSON/.test(errJson.message), "損毀 JSON 必須拋錯而非回傳 null");

        // 1F) 正常 JSON -> 正確解析
        setMockFetch(async (url) => {
          if (url.includes("?q=")) return mkRes(200, JSON.stringify({ files: [{ id: "file_1" }] }));
          return mkRes(200, JSON.stringify({ syncRev: 8, ok: true }));
        });
        const good = await api.readGDriveJson("fid", "index.json");
        assert.strictEqual(good.syncRev, 8, "正常 JSON 須正確解析");
      } finally {
        cleanupTimers();
      }
    }

    // 2) load_index 拋錯（HTTP 503 / 損毀）時 DriveSync.flush 絕不可寫入雲端
    {
      const { api, lsMap, cleanupTimers } = createEnv();
      try {
        api.DriveSync.cfg.connected = true;
        api.setGDriveLoggedIn(true);
        api.DriveSync.hydrated = true;
        api.DriveSync.cloudVersionBlocked = false;
        api.DriveSync.setLocalBaseRev(3);
        api.DriveSync.dirtyIndex = true;
        let saved = 0;
        api.DriveSync.call = async (act) => {
          if (act === "load_index") throw new Error("讀取雲端檔案 index.json 失敗（HTTP 503）");
          if (act === "save_index" || act === "save_book") saved++;
          return { ok: true };
        };
        await api.DriveSync.flush();
        assert.strictEqual(saved, 0, "load_index 失敗時絕不可跳過 CAS 直接覆蓋雲端");
        assert.strictEqual(api.DriveSync.dirtyIndex, true, "load_index 失敗須保留 dirtyIndex");
        assert.strictEqual(lsMap.get("xstudy_pending_index_sync"), "1", "load_index 失敗須保留 pending 旗標");
        assert.strictEqual(api.DriveSync.inFlight, false, "失敗後須釋放 inFlight");
      } finally {
        cleanupTimers();
      }
    }

    // 3) 衝突改拉雲端：禁止 finally 遞迴重入、禁止搶跑反推、且 cancel 時鎖回 hydrated=false
    {
      const { api, lsMap, cleanupTimers } = createEnv();
      try {
        api.DriveSync.cfg.connected = true;
        api.DriveSync.cfg.autoSync = true;
        api.setGDriveLoggedIn(true);
        api.DriveSync.hydrated = true;
        api.DriveSync.cloudVersionBlocked = false;
        api.DriveSync.setLocalBaseRev(2);
        api.DriveSync.dirtyIndex = true;
        lsMap.set("xstudy_pending_index_sync", "1");

        let loadIndexCalls = 0;
        let loadAllCalls = 0;
        let saveIndexCalls = 0;
        api.DriveSync.call = async (act) => {
          if (act === "load_index") {
            loadIndexCalls++;
            return { ok: true, data: { syncRev: 5, lastWriterAppVerNum: 156, schemaVersion: 6 } };
          }
          if (act === "load_all") {
            loadAllCalls++;
            return {
              ok: true,
              index: { syncRev: 5, lastWriterAppVerNum: 156, schemaVersion: 6, folders: [], books: [] },
              books: {}
            };
          }
          if (act === "save_index") saveIndexCalls++;
          return { ok: true };
        };
        await api.DriveSync.flush();
        assert.strictEqual(loadIndexCalls, 1, "衝突拉取結束後絕不可遞迴重入第二次 load_index");
        assert.strictEqual(loadAllCalls, 1, "衝突時應恰好拉取雲端一次");
        assert.strictEqual(saveIndexCalls, 0, "衝突時不可覆蓋雲端");
        assert.strictEqual(api.DriveSync.localBaseRev, 5, "衝突拉取成功後 localBaseRev 須推進至 5");
        assert.strictEqual(api.DriveSync.debounceTimer, null, "衝突拉取後 applyRestoredPayload 不得排程反推 debounce");
        assert.strictEqual(api.DriveSync.inFlight, false, "衝突拉取結束後 inFlight 須釋放");
      } finally {
        cleanupTimers();
      }
    }

    // 3B) 衝突拉取時使用者取消套用 (aborted) -> 不可遞迴、localBaseRev 不動、hydrated 鎖回 false
    {
      const env = createEnv();
      const { api, cleanupTimers } = env;
      try {
        api.DriveSync.cfg.connected = true;
        api.DriveSync.cfg.autoSync = true;
        api.setGDriveLoggedIn(true);
        api.DriveSync.hydrated = true;
        api.DriveSync.cloudVersionBlocked = false;
        api.DriveSync.setLocalBaseRev(2);
        api.state.folders = [{ id: "f1", name: "F", icon: "📁" }];
        api.state.books = [{ id: "bk1", title: "本地書", folderId: "f1", updatedAt: 5000, chapters: [{ index: 0, title: "C0", status: "ready" }] }];
        api.DriveSync.dirtyIndex = true;
        let loadIndexCalls = 0;
        let saveIndexCalls = 0;
        api.DriveSync.call = async (act) => {
          if (act === "load_index") {
            loadIndexCalls++;
            return { ok: true, data: { syncRev: 6, lastWriterAppVerNum: 156, schemaVersion: 6 } };
          }
          if (act === "load_all") {
            return {
              ok: true,
              index: {
                syncRev: 6, lastWriterAppVerNum: 156, schemaVersion: 6, folders: [],
                books: [{ id: "bk1", title: "本地書", folderId: "", updatedAt: 1000, chapters: [] }]
              },
              books: {}
            };
          }
          if (act === "save_index") saveIndexCalls++;
          return { ok: true };
        };
        env.setConfirmResult(false);
        await api.DriveSync.flush();
        assert.strictEqual(loadIndexCalls, 1, "取消套用後絕不可遞迴觸發第二次 flush");
        assert.strictEqual(saveIndexCalls, 0, "取消套用後不可上傳覆蓋雲端");
        assert.strictEqual(api.DriveSync.localBaseRev, 2, "取消套用時 localBaseRev 不得前進");
        assert.strictEqual(api.DriveSync.hydrated, false, "取消套用時 hydrated 須鎖回 false");
        assert.strictEqual(api.DriveSync.inFlight, false, "取消套用後 inFlight 須釋放");
      } finally {
        cleanupTimers();
      }
    }

    // 4) 統一同步互斥鎖：手動 push / 手動 pull / 背景 flush 任一進行中時，其餘入口必須擋下
    {
      const mkDeferred = () => {
        let resolve;
        const promise = new Promise((r) => { resolve = r; });
        return { promise, resolve };
      };

      // 4A) handleDrivePush 進行中 -> 擋住 flush 與 handleDrivePull
      {
        const { api, cleanupTimers } = createEnv();
        try {
          api.DriveSync.cfg.connected = true;
          api.setGDriveLoggedIn(true);
          api.DriveSync.hydrated = true;
          api.DriveSync.dirtyIndex = true;
          const gate = mkDeferred();
          let calls = [];
          api.DriveSync.call = async (act) => {
            calls.push(act);
            if (act === "load_index") return await gate.promise;
            return { ok: true };
          };
          const pushP = api.handleDrivePush();
          await Promise.resolve();
          await api.DriveSync.flush();
          const pullRes = await api.handleDrivePull({ silent: true });
          assert.strictEqual(pullRes && pullRes.busy, true, "push 進行中時 handleDrivePull 須回傳 busy");
          assert.deepStrictEqual(calls, ["load_index"], "push 進行中時 flush 與 pull 不可再發請求");
          gate.resolve({ ok: true, data: { syncRev: 1, schemaVersion: 7 } });
          await pushP;
          // 同時驗證 5) handleDrivePush 攔截 remoteSchema > 6
          assert.strictEqual(api.DriveSync.cloudVersionBlocked, true, "handleDrivePush 遇 schemaVersion > 6 須鎖定上傳");
        } finally {
          cleanupTimers();
        }
      }

      // 4B) handleDrivePull 進行中 -> 擋住 flush 與 handleDrivePush
      {
        const { api, cleanupTimers } = createEnv();
        try {
          api.DriveSync.cfg.connected = true;
          api.setGDriveLoggedIn(true);
          api.DriveSync.hydrated = true;
          api.DriveSync.dirtyIndex = true;
          const gate = mkDeferred();
          let calls = [];
          api.DriveSync.call = async (act) => {
            calls.push(act);
            if (act === "load_all") return await gate.promise;
            return { ok: true };
          };
          const pullP = api.handleDrivePull({ silent: true });
          await Promise.resolve();
          await api.DriveSync.flush();
          const pushRes = await api.handleDrivePush();
          assert.strictEqual(pushRes && pushRes.busy, true, "pull 進行中時 handleDrivePush 須回傳 busy");
          assert.deepStrictEqual(calls, ["load_all"], "pull 進行中時 flush 與 push 不可再發請求");
          gate.resolve({ ok: true, index: null, books: {} });
          await pullP;
        } finally {
          cleanupTimers();
        }
      }

      // 4C) 背景 DriveSync.flush 進行中 -> 擋住 handleDrivePush 與外部 handleDrivePull
      {
        const { api, cleanupTimers } = createEnv();
        try {
          api.DriveSync.cfg.connected = true;
          api.setGDriveLoggedIn(true);
          api.DriveSync.hydrated = true;
          api.DriveSync.dirtyIndex = true;
          const gate = mkDeferred();
          let calls = [];
          api.DriveSync.call = async (act) => {
            calls.push(act);
            if (act === "load_index") return await gate.promise;
            return { ok: true };
          };
          const flushP = api.DriveSync.flush();
          await Promise.resolve();
          const pushRes = await api.handleDrivePush();
          const pullRes = await api.handleDrivePull({ silent: true });
          assert.strictEqual(pushRes && pushRes.busy, true, "flush 進行中時 handleDrivePush 須回傳 busy");
          assert.strictEqual(pullRes && pullRes.busy, true, "flush 進行中時外部 handleDrivePull 須回傳 busy");
          assert.deepStrictEqual(calls, ["load_index"], "flush 進行中時外部推拉不可再發請求");
          gate.resolve({ ok: true, data: { syncRev: 1, lastWriterAppVerNum: 156, schemaVersion: 6 } });
          await flushP;
        } finally {
          cleanupTimers();
        }
      }
    }

    // 6) buildSettingsIndex 補版號、syncRev、selectedChapterIdx，濾除 _ 暫態欄位且不改動記憶體原物件
    {
      const { api, cleanupTimers } = createEnv();
      try {
        api.DriveSync.setLocalBaseRev(12);
        api.state.selectedChapterIdx = 5;
        const rawBook = {
          id: "bk_clean_e24",
          title: "乾淨索引測試",
          chapters: [{ index: 2, title: "Ch2" }],
          _imgsSynced: true,
          _isPriority: true
        };
        api.state.books = [rawBook];
        const idx = api.buildSettingsIndex();
        assert.strictEqual(idx.lastWriterAppVerNum, api.getSyncAppVerNum(), "索引須帶 lastWriterAppVerNum");
        assert.strictEqual(idx.lastWriterAppVer, "v" + api.getSyncAppVerNum(), "索引須帶 lastWriterAppVer");
        assert.strictEqual(idx.syncRev, 12, "索引須帶目前 syncRev");
        assert.strictEqual(idx.selectedChapterIdx, 5, "索引須帶 selectedChapterIdx");
        assert.strictEqual(idx.books[0]._imgsSynced, undefined, "索引不得包含暫態欄位 _imgsSynced");
        assert.strictEqual(idx.books[0]._isPriority, undefined, "索引不得包含暫態欄位 _isPriority");
        assert.strictEqual(rawBook._imgsSynced, true, "不得破壞記憶體中原書本的 _imgsSynced");
        assert.strictEqual(rawBook.updatedAt, undefined, "buildSettingsIndex 不得副作用改寫原書本 updatedAt");
      } finally {
        cleanupTimers();
      }
    }
  });

  await runTest("E25. 同步 S2 雙機模擬（FakeGoogleDrive）：離線刪書不復活、覆蓋必更圖、分頁與單書失敗不推 rev", async () => {
    const { createFakeGoogleDrive } = require("../fake_gdrive");

    // 1) 離線刪書後冷重整（清空記憶體 deletedBooks，僅留 localStorage）-> handleDrivePush 補刪雲端書檔
    {
      const drive = createFakeGoogleDrive();
      const folder = drive.seedFolder("X-Study_推學教材庫", "fld_s2");
      const bookA = { id: "bk_a", title: "書A", updatedAt: 1000, bookRev: 1, chapters: [{ index: 0, title: "Ch0", status: "ready" }] };
      const bookB = { id: "bk_b", title: "書B", updatedAt: 1000, bookRev: 1, chapters: [{ index: 0, title: "Ch0", status: "ready" }] };
      drive.seedFile(folder.id, "book_bk_a.json", { meta: bookA, chaptersData: {} });
      drive.seedFile(folder.id, "book_bk_b.json", { meta: bookB, chaptersData: {} });
      drive.seedFile(folder.id, "index.json", { schemaVersion: 6, syncRev: 1, lastWriterAppVerNum: 156, books: [bookA, bookB] });

      const phone = createEnv();
      try {
        phone.setMockFetch(drive.fetch);
        phone.api.DriveSync.cfg.connected = true;
        phone.api.setGDriveLoggedIn(true);
        phone.api.DriveSync.setLocalBaseRev(1);
        phone.api.state.books = [bookA, bookB];
        await phone.api.deleteBookCompletely("bk_b");
        assert.strictEqual(phone.lsMap.get("xstudy_deleted_books_v1"), JSON.stringify({ bk_b: true }), "刪書須持久化 deletedBooks");

        // 模擬冷重整：新建獨立沙盒但沿用 phone.lsMap（記憶體 deletedBooks 歸零）
        const phoneReloaded = createEnv();
        try {
          phoneReloaded.lsMap.clear();
          for (const [k, v] of phone.lsMap.entries()) phoneReloaded.lsMap.set(k, v);
          // 重新以同一 lsMap 建環境
        } finally {
          phoneReloaded.cleanupTimers();
        }
        const env2 = createEnv();
        try {
          // 灌入持久化佇列到 lsMap 後重跑 createEnv 邏輯（直接用同 lsMap 實測）
          const sharedLs = phone.lsMap;
          const { api, setMockFetch, cleanupTimers } = (() => {
            const e = createEnv();
            for (const [k, v] of sharedLs.entries()) e.lsMap.set(k, v);
            e.api.DriveSync.deletedBooks = JSON.parse(sharedLs.get("xstudy_deleted_books_v1") || "{}");
            e.api.DriveSync.dirtyIndex = true;
            e.api.DriveSync.hydrated = true;
            e.api.DriveSync.cfg.connected = true;
            e.api.setGDriveLoggedIn(true);
            e.api.DriveSync.setLocalBaseRev(1);
            e.api.state.books = [bookA];
            e.setMockFetch(drive.fetch);
            return e;
          })();
          await api.handleDrivePush();
          const names = drive.listFiles().map((f) => f.name);
          assert(!names.includes("book_bk_b.json"), "handleDrivePush 須補刪雲端已刪除書檔 book_bk_b.json");
          assert(names.includes("book_bk_a.json"), "保留教材 book_bk_a.json 須仍在雲端");
          cleanupTimers();
        } finally {
          env2.cleanupTimers();
        }
      } finally {
        phone.cleanupTimers();
      }
    }

    // 2) 覆蓋舊書（同 ID 新圖）後上傳 -> 雲端 book_*_imgs.json 必須更新為新圖
    {
      const drive = createFakeGoogleDrive();
      const folder = drive.seedFolder("X-Study_推學教材庫", "fld_img");
      drive.seedFile(folder.id, "book_bk_img_imgs.json", { id: "bk_img", chaptersData: { 0: { pageImages: { "1": "OLD_IMG_V1" } } } });
      drive.seedFile(folder.id, "index.json", { schemaVersion: 6, syncRev: 1, lastWriterAppVerNum: 156, books: [] });

      const env = createEnv();
      try {
        env.setMockFetch(drive.fetch);
        env.api.DriveSync.cfg.connected = true;
        env.api.setGDriveLoggedIn(true);
        env.api.DriveSync.setLocalBaseRev(1);
        env.api.state.books = [{
          id: "bk_img", title: "圖書", bookRev: 1, _imgsSynced: true, _imgsSyncedRev: 1,
          chapters: [{ index: 0, title: "Ch0", status: "ready" }]
        }];
        env.api.chapterCache["bk_img__0"] = {
          bookId: "bk_img", index: 0, posts: [], pageImages: { "1": "NEW_IMG_V2" }
        };
        env.api.DriveSync.dirtyBooks = { bk_img: true };
        env.api.DriveSync.dirtyIndex = true;
        env.api.DriveSync.hydrated = true;

        await env.api.DriveSync.flush();
        const rawImgs = drive.getFileContent("book_bk_img_imgs.json", folder.id);
        assert(rawImgs && rawImgs.includes("NEW_IMG_V2") && !rawImgs.includes("OLD_IMG_V1"), "覆蓋上傳後雲端圖片檔須更新為 NEW_IMG_V2");
      } finally {
        env.cleanupTimers();
      }
    }

    // 3) nextPageToken 分頁 + 單書下載 503 失敗 -> 不推進 localBaseRev 且保留 hydrated=false
    {
      const drive = createFakeGoogleDrive({ pageSize: 1 });
      const folder = drive.seedFolder("X-Study_推學教材庫", "fld_page");
      const b1 = { id: "bk_1", title: "第一本", updatedAt: 2000, bookRev: 2, chapters: [{ index: 0, title: "Ch0", status: "ready" }] };
      const b2 = { id: "bk_2", title: "第二本", updatedAt: 2000, bookRev: 2, chapters: [{ index: 0, title: "Ch0", status: "ready" }] };
      drive.seedFile(folder.id, "book_bk_1.json", { meta: b1, chaptersData: { 0: { posts: [], pageImages: {} } } });
      drive.seedFile(folder.id, "book_bk_2.json", { meta: b2, chaptersData: { 0: { posts: [], pageImages: {} } } });
      drive.seedFile(folder.id, "index.json", { schemaVersion: 6, syncRev: 7, lastWriterAppVerNum: 156, books: [b1, b2] });
      drive.faults.getFailByName["book_bk_2.json"] = 1;

      const env = createEnv();
      try {
        env.setMockFetch(drive.fetch);
        env.api.DriveSync.cfg.connected = true;
        env.api.setGDriveLoggedIn(true);
        env.api.DriveSync.setLocalBaseRev(1);

        await env.api.DriveSync.autoCheckRemoteOnBoot();
        assert.strictEqual(env.api.DriveSync.localBaseRev, 1, "單書下載失敗時絕不可推進 localBaseRev 至 7");
        assert.strictEqual(env.api.DriveSync.hydrated, false, "單書下載失敗時須維持 hydrated=false");

        // 第二次重試（分頁仍啟用，但故障已解除）-> 成功拉齊 rev 7
        await env.api.DriveSync.autoCheckRemoteOnBoot();
        assert.strictEqual(env.api.DriveSync.localBaseRev, 7, "分頁重試成功後須推進 localBaseRev 至 7");
        assert.strictEqual(env.api.DriveSync.hydrated, true, "分頁重試成功後須解鎖 hydrated=true");
      } finally {
        env.cleanupTimers();
      }
    }
  });

  await runTest("E26. 同步 S3 雙機模擬：TOCTOU 二次核對、清空書單與未同步防護、跳號跳轉、縮章清幽靈、單引號與垃圾桶刪除", async () => {
    const { createFakeGoogleDrive } = require("../fake_gdrive");

    // 1) TOCTOU：手機寫完書檔、尚未寫 index.json 時平板搶先推進 rev -> 手機中止覆蓋並保留平板書單
    {
      const drive = createFakeGoogleDrive();
      const folder = drive.seedFolder("X-Study_推學教材庫", "fld_toctou");
      const bookPhone = { id: "bk_phone", title: "手機書", updatedAt: 1000, bookRev: 1, chapters: [{ index: 0, title: "Ch0", status: "ready" }] };
      const bookTablet = { id: "bk_tab", title: "平板書", updatedAt: 2000, bookRev: 1, chapters: [{ index: 0, title: "Ch0", status: "ready" }] };
      drive.seedFile(folder.id, "index.json", { schemaVersion: 6, syncRev: 1, lastWriterAppVerNum: 156, books: [bookPhone] });
      drive.seedFile(folder.id, "book_bk_tab.json", { meta: bookTablet, chaptersData: { 0: { posts: [], pageImages: {} } } });

      let injected = false;
      const interceptFetch = async (url, init) => {
        const res = await drive.fetch(url, init);
        if (!injected && init && init.method === "POST" && String(url).includes("uploadType=multipart") && String(init.body || "").includes("book_bk_phone.json")) {
          injected = true;
          const idxFile = drive.listFiles().find((f) => f.name === "index.json");
          const tabRes = await drive.fetch(`https://www.googleapis.com/upload/drive/v3/files/${idxFile.id}?uploadType=multipart`, {
            method: "PATCH",
            headers: { "Content-Type": "multipart/related; boundary=b_tab" },
            body:
              "\r\n--b_tab\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
              JSON.stringify({ name: "index.json", mimeType: "application/json" }) +
              "\r\n--b_tab\r\nContent-Type: application/json\r\n\r\n" +
              JSON.stringify({ schemaVersion: 6, syncRev: 5, lastWriterAppVerNum: 156, books: [bookPhone, bookTablet] }) +
              "\r\n--b_tab--\r\n"
          });
          assert.strictEqual(tabRes.ok, true, "平板搶寫 index.json 須成功");
        }
        return res;
      };

      const env = createEnv();
      try {
        env.setMockFetch(interceptFetch);
        env.api.DriveSync.cfg.connected = true;
        env.api.setGDriveLoggedIn(true);
        env.api.DriveSync.hydrated = true;
        env.api.DriveSync.setLocalBaseRev(1);
        env.api.state.books = [bookPhone];
        env.api.chapterCache["bk_phone__0"] = { bookId: "bk_phone", index: 0, posts: [], pageImages: {} };
        env.api.DriveSync.dirtyBooks = { bk_phone: true };
        env.api.DriveSync.dirtyIndex = true;
        env.setConfirmResult(true);

        await env.api.DriveSync.flush();
        const remoteIdx = JSON.parse(drive.getFileContent("index.json", folder.id));
        assert.strictEqual(injected, true, "測試須成功注入平板搶寫事件");
        assert.strictEqual(remoteIdx.syncRev, 5, "TOCTOU 偵測到搶寫後，手機絕不可覆蓋平板的 rev 5");
        assert(remoteIdx.books.some((b) => b.id === "bk_tab"), "平板剛寫入的 bk_tab 不可被抹掉");
      } finally {
        env.cleanupTimers();
      }
    }

    // 2) 雲端清空書單 (books: []) + detectSyncRegression 未同步新書與部分資料夾盲區
    {
      const env = createEnv();
      try {
        env.api.DriveSync.setLocalBaseRev(5);
        env.api.state.books = [
          { id: "b1", title: "已上傳1", folderId: "f1", updatedAt: 1000, chapters: [{ index: 0 }] },
          { id: "b2", title: "已上傳2", folderId: "f1", updatedAt: 1000, chapters: [{ index: 0 }] },
          { id: "b3", title: "已上傳3", folderId: "f1", updatedAt: 1000, chapters: [{ index: 0 }] },
          { id: "b_local", title: "離線新增", folderId: "", updatedAt: 5000, chapters: [{ index: 0 }] }
        ];
        env.api.DriveSync.dirtyBooks = { b_local: true };
        const reasons = env.api.detectSyncRegression({
          syncRev: 9,
          books: [
            { id: "b1", title: "已上傳1", folderId: "f1", updatedAt: 2000, chapters: [{ index: 0 }] },
            { id: "b2", title: "已上傳2", folderId: "", updatedAt: 2000, chapters: [{ index: 0 }] },
            { id: "b3", title: "已上傳3", folderId: "", updatedAt: 2000, chapters: [{ index: 0 }] }
          ]
        });
        assert(reasons.some((r) => r.includes("未上傳新教材")), "高 rev 雲端缺 dirtyBooks 新書須警告");
        assert(reasons.some((r) => r.includes("退回未分類")), "雲端仍有 1 本分類時，2 本退回未分類也須警告");

        env.api.DriveSync.dirtyBooks = {};
        env.setConfirmResult(true);
        await env.api.applyRestoredPayload({ schemaVersion: 6, syncRev: 10, folders: [], books: [] }, {}, null, { source: "manual-pull" });
        assert.strictEqual(env.api.state.books.length, 0, "雲端空書單 [] 後本機須同步清空");
        assert.strictEqual(env.api.state.currentBookId, "", "清空書單後 currentBookId 須歸空");
      } finally {
        env.cleanupTimers();
      }
    }

    // 3) 跳號教材自動跳轉 + 縮章清除幽靈舊章節
    {
      const env = createEnv();
      try {
        env.api.state.books = [{ id: "bk_jump", title: "跳號書", chapters: [{ index: 2, title: "Ch2" }, { index: 5, title: "Ch5" }, { index: 8, title: "Ch8" }] }];
        env.api.state.currentBookId = "";
        env.api.state.selectedChapterIdx = 0;
        env.api.chapterCache["bk_jump__2"] = { posts: [], pageImages: {} };
        env.api.chapterCache["bk_jump__5"] = { posts: [], pageImages: {} };
        env.api.chapterCache["bk_jump__8"] = { posts: [], pageImages: {} };
        env.setConfirmResult(true);
        await env.api.applyRestoredPayload(
          {
            schemaVersion: 6, syncRev: 11,
            books: [{ id: "bk_jump", title: "跳號書", chapters: [{ index: 2, title: "Ch2" }, { index: 5, title: "Ch5" }] }],
            readingState: { updatedAt: Date.now() + 5000, activeBookId: "bk_jump", activeChapterIdx: 5, chapters: { "bk_jump::5": { postId: "p5" } } }
          },
          { bk_jump: { chaptersData: { 2: { posts: [], pageImages: {} }, 5: { posts: [], pageImages: {} } } } },
          null,
          { source: "manual-pull" }
        );
        assert.strictEqual(env.api.state.selectedChapterIdx, 5, "跳號書遠端停在真實 index 5 須正確跳轉");
        assert.strictEqual(env.api.chapterCache["bk_jump__8"], undefined, "縮章移除 Ch8 後幽靈鍵須清除");
        assert(env.api.chapterCache["bk_jump__5"] !== undefined, "有效章節鍵 bk_jump__5 須保留");
      } finally {
        env.cleanupTimers();
      }
    }

    // 4) 單引號跳脫 & deleteGDriveFile 改移垃圾桶守門
    {
      const drive = createFakeGoogleDrive();
      const env = createEnv();
      try {
        env.setMockFetch(drive.fetch);
        env.api.setGDriveLoggedIn(true);
        const fid = await env.api.ensureGDriveFolder("Evan's Books");
        assert(fid, "含單引號資料夾名須正常建立與查詢");
        await env.api.writeGDriveFile(fid, "book_a'b.json", JSON.stringify({ ok: true }), "application/json");
        const readBack = await env.api.readGDriveJson(fid, "book_a'b.json");
        assert.strictEqual(readBack.ok, true, "含單引號檔名須正常讀寫");

        await env.api.deleteGDriveFile(fid, "book_a'b.json");
        assert.strictEqual(drive.listFiles(false).some((f) => f.name === "book_a'b.json"), false, "刪檔後不得留在非垃圾桶清單");
        assert.strictEqual(drive.listFiles(true).some((f) => f.name === "book_a'b.json" && f.trashed === true), true, "刪檔必須移至垃圾桶而非永久 DELETE");
      } finally {
        env.cleanupTimers();
      }
    }
  });

  await runTest("E35. 舊書冷快取 ensureChapter 批次補缺：load_book 僅呼叫 1 次且絕不覆蓋本機既有章節", async () => {
    const env = createEnv();
    try {
      const { api } = env;
      const bid = "bk_old_5ch";
      api.state.books = [{
        id: bid,
        title: "舊書五章",
        chapters: [0, 1, 2, 3, 4].map((i) => ({ index: i, title: "Ch" + i, status: "ready", postCount: 1 })),
      }];
      api.DriveSync.cfg.connected = true;
      api.setGDriveLoggedIn(true);

      // 僅第 0 章在本機有未上傳修改，第 1–4 章冷快取缺失
      const db = api.PersistentDB || env.sandbox.PersistentDB;
      await db.setChapter(bid + "__0", {
        bookId: bid, index: 0, rawText: "LOCAL_DIRTY_CH0", posts: [{ id: "p0", text: "本地修改" }], pageImages: {},
      });

      let loadBookCalls = 0;
      const origCall = api.DriveSync.call;
      api.DriveSync.call = async (action, payload) => {
        if (action === "load_book" && payload && payload.bookId === bid) {
          loadBookCalls++;
          const chaptersData = {};
          for (let i = 0; i < 5; i++) {
            chaptersData[i] = {
              bookId: bid,
              index: i,
              rawText: "REMOTE_CH" + i,
              posts: [{ id: "rp" + i, text: "遠端貼文" + i }],
              pageImages: {},
            };
          }
          return { ok: true, data: { chaptersData } };
        }
        return origCall.call(api.DriveSync, action, payload);
      };

      const results = [];
      for (let i = 0; i < 5; i++) {
        results.push(await api.ensureChapter(bid, i));
      }

      assert.strictEqual(loadBookCalls, 1, "連續讀取 5 章只應觸發 1 次 load_book，實際=" + loadBookCalls);
      assert.strictEqual(results[0].rawText, "LOCAL_DIRTY_CH0", "本機第 0 章修改絕不可被遠端覆蓋");
      const db0 = await db.getChapter(bid + "__0");
      assert.strictEqual(db0.rawText, "LOCAL_DIRTY_CH0", "DB 中第 0 章仍須保留 LOCAL_DIRTY_CH0");
      for (let i = 1; i < 5; i++) {
        assert.strictEqual(results[i].rawText, "REMOTE_CH" + i, "第 " + i + " 章應已從批次補寫回傳");
        const dbi = await db.getChapter(bid + "__" + i);
        assert(dbi && dbi.rawText === "REMOTE_CH" + i, "第 " + i + " 章應已補寫入 PersistentDB");
      }
    } finally {
      env.cleanupTimers();
    }
  });

  await runTest("E39. 切章習慣 splitHabits 跨機雙向合併、舊版 payload 防蓋與 40 筆裁切", async () => {
    const env = createEnv();
    try {
      const { api, sandbox } = env;
      const pdfMod = sandbox.XStudy && sandbox.XStudy.pdfSplit;
      assert(pdfMod && typeof pdfMod.mergeSplitHabits === "function", "xs.pdfSplit.mergeSplitHabits 須已匯出");
      assert(typeof pdfMod.loadSplitHabits === "function" && typeof pdfMod.saveSplitHabits === "function", "loadSplitHabits / saveSplitHabits 須已匯出");

      // 1. A 機 3 筆，B 機為空陣列 [] 或舊版無 splitHabits 欄位，不可洗掉既有紀錄
      const local3 = [
        { ts: 1000, source: "upload", totalPages: 20, totalChars: 5000, targetChapters: 4, bookTitle: "線性代數" },
        { ts: 2000, source: "resplit", totalPages: 30, totalChars: 9000, targetChapters: 6, bookTitle: "微積分" },
        { ts: 3000, source: "upload", totalPages: 10, totalChars: 2500, targetChapters: 2, bookTitle: "物理導論" },
      ];
      pdfMod.saveSplitHabits(local3);

      const packed = api.buildSettingsIndex();
      assert(Array.isArray(packed.splitHabits) && packed.splitHabits.length === 3, "buildSettingsIndex() 須打包 splitHabits");

      await api.applyRestoredPayload({ schemaVersion: 6, books: [], folders: [], splitHabits: [] }, null, null, { source: "test" });
      assert.strictEqual(pdfMod.loadSplitHabits().length, 3, "遠端 splitHabits 為 [] 時不可覆蓋本機 3 筆");

      await api.applyRestoredPayload({ schemaVersion: 6, books: [], folders: [] }, null, null, { source: "test" });
      assert.strictEqual(pdfMod.loadSplitHabits().length, 3, "舊版無 splitHabits 欄位時不可覆蓋本機 3 筆");

      // 2. 雙向聯集去重（含 1 筆重複、1 筆不合法項目與超長書名裁切）
      const longTitle = "超長教材名稱".repeat(15); // 90 chars
      const remoteMixed = [
        { ts: 2000, source: "resplit", totalPages: 30, totalChars: 9000, targetChapters: 6, bookTitle: "微積分" }, // 重複
        { ts: 4000, source: "upload", totalPages: 50, totalChars: 12000, targetChapters: 10, bookTitle: longTitle }, // 新
        { ts: 5000, source: "upload", totalPages: 0, targetChapters: 3, bookTitle: "不合法頁數" }, // 過濾
        { ts: 6000, source: "upload", totalPages: 15, targetChapters: -1, bookTitle: "不合法章數" }, // 過濾
        null,
      ];
      await api.applyRestoredPayload({ schemaVersion: 6, books: [], folders: [], splitHabits: remoteMixed }, null, null, { source: "test" });
      const merged = pdfMod.loadSplitHabits();
      assert.strictEqual(merged.length, 4, "聯集去重並過濾不合法項後應為 4 筆，實際=" + merged.length);
      assert.strictEqual(merged[0].ts, 4000, "應依 ts 由新到舊排序");
      assert.strictEqual(merged[0].bookTitle.length, 60, "bookTitle 應裁切為不超過 60 字");
      assert.strictEqual(merged[3].ts, 1000, "最舊紀錄應排最後");

      // 3. 超過 40 筆自動裁切保留最新 40 筆
      const manyLocal = Array.from({ length: 25 }, (_, i) => ({
        ts: 100 + i, totalPages: 10 + i, totalChars: 1000, targetChapters: 2, bookTitle: "L" + i,
      }));
      const manyRemote = Array.from({ length: 25 }, (_, i) => ({
        ts: 200 + i, totalPages: 20 + i, totalChars: 1000, targetChapters: 4, bookTitle: "R" + i,
      }));
      const capped = pdfMod.mergeSplitHabits(manyLocal, manyRemote, 40);
      assert.strictEqual(capped.length, 40, "合併超過 40 筆應自動截斷為 40 筆");
      assert.strictEqual(capped[0].ts, 224, "保留之第 1 筆應為最新 ts=224");
      assert.strictEqual(capped[39].ts, 110, "保留之第 40 筆應為 ts=110");
    } finally {
      env.cleanupTimers();
    }
  });

  await runTest("E41. confirmResetAll 徹底清理防幽靈：清 gasAutoSync/gasClientId/gasFolder/splitHabits 並中止活躍體檢", async () => {
    const env = createEnv();
    try {
      const { api, sandbox } = env;
      const origReload = sandbox.window.location && sandbox.window.location.reload;
      let reloaded = false;
      if (sandbox.window.location) {
        sandbox.window.location.reload = () => { reloaded = true; };
      }

      sandbox.localStorage.setItem("gasAutoSync", "1");
      sandbox.localStorage.setItem("gasClientId", "fake_cid_e41");
      sandbox.localStorage.setItem("gasFolder", "folder_e41");
      sandbox.localStorage.setItem("gasUrl", "https://example.invalid");
      sandbox.localStorage.setItem("gasSecret", "sec_e41");
      sandbox.localStorage.setItem("xstudy_split_habits_v1", JSON.stringify([{ ts: 1, totalPages: 10, targetChapters: 2 }]));
      let aborted = false;
      sandbox.window.__activeCoverageAuditTask = {
        bookId: "b1",
        chIdx: 0,
        abortCtrl: { abort() { aborted = true; } },
      };

      await api.confirmResetAll();

      assert.strictEqual(sandbox.localStorage.getItem("gasAutoSync"), null, "gasAutoSync 須被清除");
      assert.strictEqual(sandbox.localStorage.getItem("gasClientId"), null, "gasClientId 須被清除");
      assert.strictEqual(sandbox.localStorage.getItem("gasFolder"), null, "gasFolder 須被清除");
      assert.strictEqual(sandbox.localStorage.getItem("gasUrl"), null, "gasUrl 須被清除");
      assert.strictEqual(sandbox.localStorage.getItem("gasSecret"), null, "gasSecret 須被清除");
      assert.strictEqual(sandbox.localStorage.getItem("xstudy_split_habits_v1"), null, "xstudy_split_habits_v1 須被清除");
      assert.strictEqual(sandbox.window.__activeCoverageAuditTask, null, "__activeCoverageAuditTask 須已清零");
      if (origReload && sandbox.window.location) sandbox.window.location.reload = origReload;
      void aborted;
      void reloaded;
    } finally {
      env.cleanupTimers();
    }
  });

  await runTest("E44. mergeToggleMapWithTs 逐筆 LWW 時間戳合併 4 矩陣：遠端新取消／本機新取消／無時間戳舊版相容／混合單邊新增", async () => {
    const env = createEnv();
    try {
      const { api } = env;
      assert.strictEqual(typeof api.mergeToggleMapWithTs, "function", "mergeToggleMapWithTs 須可供測試呼叫");

      const res = api.mergeToggleMapWithTs(
        {
          remoteCancelWins: true,
          localCancelWins: false,
          legacyBoth: true,
          onlyLocal: true,
        },
        {
          remoteCancelWins: 1000,
          localCancelWins: 5000,
        },
        {
          remoteCancelWins: false,
          localCancelWins: true,
          legacyBoth: false,
          onlyRemote: true,
        },
        {
          remoteCancelWins: 2000,
          localCancelWins: 1500,
        }
      );

      assert.strictEqual(res.map.remoteCancelWins, false, "遠端時間戳較新之取消須勝出");
      assert.strictEqual(res.ts.remoteCancelWins, 2000);
      assert.strictEqual(res.map.localCancelWins, false, "本機時間戳較新之取消不得被舊雲端 true 復活");
      assert.strictEqual(res.ts.localCancelWins, 5000);
      assert.strictEqual(res.map.legacyBoth, true, "雙邊皆無時間戳時須維持舊版相容（|| true）");
      assert.strictEqual(res.map.onlyLocal, true, "單邊本機無時間戳須保留");
      assert.strictEqual(res.map.onlyRemote, true, "單邊遠端無時間戳須保留");
    } finally {
      env.cleanupTimers();
    }
  });

  await runTest("E54. 雙機非即時同步最終一致性（未上傳新書防蒸發、待刪書防復活、分章生成不互蓋、單調欄位保護、衝突有限重推與 online 喚醒）", async () => {
    // 測試 1：未上傳新書防蒸發 + 待刪書防復活 + manual-import 完整覆蓋對照
    {
      const env = createEnv();
      try {
        const { api } = env;
        api.state.books = [
          { id: "book_local_new", title: "本機新書", updatedAt: 5000, chapters: [{ index: 0, title: "Ch0", status: "ready", postCount: 1 }] },
          { id: "book_shared", title: "共用書", updatedAt: 1000, chapters: [{ index: 0, title: "Ch0", status: "ready", postCount: 1 }] },
        ];
        api.DriveSync.dirtyBooks = { book_local_new: true };
        api.DriveSync.deletedBooks = { book_deleted: true };
        api.DriveSync.dirtyIndex = true;
        await api.applyRestoredPayload(
          {
            schemaVersion: 6,
            syncRev: 5,
            folders: [],
            books: [
              { id: "book_deleted", title: "已刪舊書", updatedAt: 1000, chapters: [] },
              { id: "book_remote", title: "雲端新書", updatedAt: 4000, chapters: [] },
            ],
          },
          {},
          null,
          { source: "auto-pull", skipSnapshot: true, skipGuard: true }
        );
        const ids = api.state.books.map((b) => b.id);
        assert(ids.includes("book_local_new"), "auto-pull 時未上傳新書 book_local_new 絕不得蒸發，實際=" + JSON.stringify(ids));
        assert(ids.includes("book_remote"), "auto-pull 時須納入雲端新書 book_remote");
        assert(!ids.includes("book_deleted"), "auto-pull 時待刪書 book_deleted 絕不得復活");
        assert.strictEqual(api.DriveSync.deletedBooks.book_deleted, true, "待刪標記 deletedBooks.book_deleted 須維持保留");

        // manual-import 對照：完整套用備份（不套用雲端同步留存）
        await api.applyRestoredPayload(
          {
            schemaVersion: 6,
            syncRev: 1,
            folders: [],
            books: [{ id: "book_deleted", title: "還原舊書", updatedAt: 9000, chapters: [] }],
          },
          {},
          null,
          { source: "manual-import", skipSnapshot: true, skipGuard: true }
        );
        assert(api.state.books.some((b) => b.id === "book_deleted"), "manual-import 應正常完整套用備份");
      } finally {
        env.cleanupTimers();
      }
    }

    // 測試 2：雙機各自生成不同章節 + 同底稿補遺合併 + 整章重生成不混舊文
    {
      const env = createEnv();
      try {
        const { api } = env;
        const bid = "bk_ch_merge";
        api.state.books = [{
          id: bid, title: "分章合併書", updatedAt: 1000,
          chapters: [
            { index: 0, title: "Ch0", status: "ready", postCount: 2 },
            { index: 1, title: "Ch1", status: "pending", postCount: 0 },
          ],
        }];
        api.chapterCache[bid + "__0"] = {
          bookId: bid, index: 0, title: "Ch0", rawText: "A原文", pageImages: {},
          posts: [{ id: "a0", text: "A0" }, { id: "a1", text: "A1" }],
        };
        api.chapterCache[bid + "__1"] = {
          bookId: bid, index: 1, title: "Ch1", rawText: "", pageImages: {}, posts: [],
        };
        await api.applyRestoredPayload(
          {
            schemaVersion: 6, syncRev: 2, folders: [],
            books: [{
              id: bid, title: "分章合併書", updatedAt: 2000,
              chapters: [
                { index: 0, title: "Ch0", status: "pending", postCount: 0 },
                { index: 1, title: "Ch1", status: "ready", postCount: 2 },
              ],
            }],
          },
          {
            [bid]: {
              chaptersData: {
                "0": { bookId: bid, index: 0, title: "Ch0", rawText: "", pageImages: {}, posts: [] },
                "1": { bookId: bid, index: 1, title: "Ch1", rawText: "B原文", pageImages: {}, posts: [{ id: "b0", text: "B0" }, { id: "b1", text: "B1" }] },
              },
            },
          },
          null,
          { source: "auto-pull", skipSnapshot: true, skipGuard: true }
        );
        assert.strictEqual(api.chapterCache[bid + "__0"].posts.length, 2, "Ch0 須保留 A 機 2 則貼文");
        assert.strictEqual(api.chapterCache[bid + "__1"].posts.length, 2, "Ch1 須取得雲端 2 則貼文");
        assert.strictEqual(api.state.books[0].chapters[0].status, "ready");
        assert.strictEqual(api.state.books[0].chapters[1].status, "ready");
        assert.strictEqual(api.DriveSync.dirtyBooks[bid], true, "本機有額外章節內容時須標記 dirty 待回推");

        // 同底稿補遺合併
        api.chapterCache[bid + "__0"].posts = [{ id: "p1", text: "底稿" }, { id: "p_sup_a", text: "A補遺" }];
        await api.applyRestoredPayload(
          { schemaVersion: 6, syncRev: 3, folders: [], books: [{ id: bid, title: "分章合併書", updatedAt: 3000, chapters: [{ index: 0, title: "Ch0", status: "ready", postCount: 2 }] }] },
          { [bid]: { chaptersData: { "0": { bookId: bid, index: 0, title: "Ch0", rawText: "原文", pageImages: {}, posts: [{ id: "p1", text: "底稿" }, { id: "p_sup_b", text: "B補遺" }] } } } },
          null,
          { source: "auto-pull", skipSnapshot: true, skipGuard: true }
        );
        const idsSup = api.chapterCache[bid + "__0"].posts.map((p) => p.id);
        assert(idsSup.includes("p1") && idsSup.includes("p_sup_a") && idsSup.includes("p_sup_b"), "同底稿補遺合併須同時保留三則貼文，實際=" + JSON.stringify(idsSup));

        // 整章重生成不混舊文
        api.state.books[0].updatedAt = 3000;
        api.chapterCache[bid + "__0"].posts = [{ id: "old_1", text: "舊批" }];
        await api.applyRestoredPayload(
          { schemaVersion: 6, syncRev: 4, folders: [], books: [{ id: bid, title: "分章合併書", updatedAt: 9000, chapters: [{ index: 0, title: "Ch0", status: "ready", postCount: 2 }] }] },
          { [bid]: { chaptersData: { "0": { bookId: bid, index: 0, title: "Ch0", rawText: "原文", pageImages: {}, posts: [{ id: "new_1", text: "新1" }, { id: "new_2", text: "新2" }] } } } },
          null,
          { source: "auto-pull", skipSnapshot: true, skipGuard: true }
        );
        assert.deepStrictEqual(api.chapterCache[bid + "__0"].posts.map((p) => p.id), ["new_1", "new_2"], "整章重生成（無共同 id 且雲端較新）不得混入舊文 old_1");
      } finally {
        env.cleanupTimers();
      }
    }

    // 測試 3：書本單調欄位與資料夾不倒退
    {
      const env = createEnv();
      try {
        const { api } = env;
        api.state.folders = [{ id: "f_local", name: "本機新建夾", icon: "📁" }];
        api.state.books = [{
          id: "bk_meta", title: "元資料書", updatedAt: 5000, lastReadAt: 9000, pageOffset: 100,
          figureIndex: { "fig:1.1": 2 }, chapters: [],
        }];
        api.DriveSync.dirtyIndex = true;
        await api.applyRestoredPayload(
          {
            schemaVersion: 6, syncRev: 2,
            folders: [{ id: "f_remote", name: "雲端夾", icon: "📁" }],
            books: [{
              id: "bk_meta", title: "元資料書", updatedAt: 4000, lastReadAt: 3000,
              figureIndex: { "fig:2.1": 8 }, chapters: [],
            }],
          },
          {},
          null,
          { source: "auto-pull", skipSnapshot: true, skipGuard: true }
        );
        const bm = api.state.books[0];
        assert.strictEqual(bm.lastReadAt, 9000, "須保留較新 lastReadAt");
        assert.strictEqual(bm.pageOffset, 100, "雲端無 pageOffset 時須保留本機手動偏移");
        assert.strictEqual(bm.figureIndex["fig:1.1"], 2);
        assert.strictEqual(bm.figureIndex["fig:2.1"], 8);
        assert(api.state.folders.some((f) => f.id === "f_local") && api.state.folders.some((f) => f.id === "f_remote"), "dirtyIndex 下資料夾須做聯集合併不抹除本機新建資料夾");
      } finally {
        env.cleanupTimers();
      }
    }

    // 測試 4：autoSync: false 時 online / autoCheckRemoteOnBoot 皆嚴禁呼叫 flush()
    {
      const env = createEnv();
      try {
        const { api, triggerWindowEvent } = env;
        let flushCalls = 0;
        api.DriveSync.cfg.connected = true;
        api.DriveSync.cfg.autoSync = false;
        api.DriveSync.hydrated = true;
        api.DriveSync.dirtyIndex = true;
        api.setGDriveLoggedIn(true);
        api.DriveSync.call = async (action) => {
          if (action === "load_index") return { data: { schemaVersion: 6, syncRev: 1, books: [], folders: [] } };
          return {};
        };
        const origFlush = api.DriveSync.flush;
        api.DriveSync.flush = async function () { flushCalls++; return origFlush.apply(this, arguments); };
        await api.DriveSync.autoCheckRemoteOnBoot();
        await triggerWindowEvent("online");
        assert.strictEqual(flushCalls, 0, "autoSync: false 時背景路徑嚴禁呼叫 flush()");
      } finally {
        env.cleanupTimers();
      }
    }
  });

  await runTest("E57. 獨立 PDF 雲端同步防呆契約（autoSync 紅線、60MB 上限、重試冷卻、切書中止與垃圾桶刪除）", async () => {
    const { sandbox, cleanupTimers } = createEnv();
    try {
      const pv = sandbox.XStudy && sandbox.XStudy.pdfVault;
      assert(pv, "XStudy.pdfVault 須存在");
      assert.strictEqual(pv.MAX_AUTO_CLOUD_BYTES, 60 * 1024 * 1024, "MAX_AUTO_CLOUD_BYTES 須為 60MB");
      for (const fnName of ["uploadToCloud", "prefetchFromCloud", "flushPendingUploads", "trashCloudPdf", "abortDownload", "isDownloading"]) {
        assert.strictEqual(typeof pv[fnName], "function", "pdfVault 須匯出 " + fnName);
      }

      // 建立記憶體假 DB 支援 pdfs / meta 雙表
      const pdfsStore = new Map();
      const metaStore = new Map();
      const makeFakeDb = () => ({
        transaction: () => ({
          objectStore: (name) => {
            const m = name === "meta" ? metaStore : pdfsStore;
            return {
              get: (k) => {
                const r = { result: m.has(k) ? Object.assign({}, m.get(k)) : undefined, onsuccess: null, onerror: null };
                setTimeout(() => r.onsuccess && r.onsuccess(), 0);
                return r;
              },
              put: (v) => { m.set(String(v.bookId), Object.assign({}, v)); },
              delete: (k) => { m.delete(String(k)); },
              clear: () => { m.clear(); },
              openCursor: () => {
                const vals = Array.from(m.values());
                let idx = 0;
                const r = { result: null, onsuccess: null, onerror: null };
                const step = () => {
                  if (idx < vals.length) {
                    r.result = { value: Object.assign({}, vals[idx++]), continue: () => setTimeout(step, 0) };
                  } else {
                    r.result = null;
                  }
                  if (r.onsuccess) r.onsuccess();
                };
                setTimeout(step, 0);
                return r;
              },
            };
          },
          set oncomplete(fn) { if (fn) setTimeout(fn, 0); },
          set onerror(_fn) {},
        }),
      });
      sandbox.indexedDB = {
        open: () => {
          const r = { result: makeFakeDb(), onupgradeneeded: null, onsuccess: null, onerror: null };
          setTimeout(() => r.onsuccess && r.onsuccess(), 0);
          return r;
        },
      };

      const fetchLog = [];
      const mkBlob = (size) => ({
        size,
        name: "test.pdf",
        slice: (a, b) => ({ size: Math.max(0, b - a), arrayBuffer: async () => new ArrayBuffer(Math.max(0, b - a)) }),
        arrayBuffer: async () => new ArrayBuffer(Math.min(size, 64)),
      });
      const baseDeps = (overrides) => Object.assign({
        folderName: "X-Study_推學教材庫",
        isLoggedIn: () => true,
        isAutoSyncEnabled: () => true,
        ensureGDriveFolder: async () => "fld_1",
        showToast: () => {},
        onStatusChange: () => {},
        fetchGDrive: async (url, init) => {
          const method = (init && init.method ? init.method : "GET").toUpperCase();
          fetchLog.push({ url: String(url), method, body: init && init.body });
          if (String(url).includes("uploadType=resumable")) {
            return { ok: true, status: 200, headers: { get: (k) => k.toLowerCase() === "location" ? "https://www.googleapis.com/upload/session_1" : null }, json: async () => ({}), text: async () => "" };
          }
          if (String(url).includes("upload/session_1")) {
            return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ id: "cloud_pdf_1" }), text: async () => '{"id":"cloud_pdf_1"}' };
          }
          if (String(url).includes("/drive/v3/files?")) {
            return { ok: true, status: 200, json: async () => ({ files: [] }), text: async () => '{"files":[]}' };
          }
          if (method === "PATCH") {
            return { ok: true, status: 200, json: async () => ({ id: "cloud_pdf_1", trashed: true }), text: async () => "{}" };
          }
          return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
        },
      }, overrides || {});

      // 1) 寫入一筆正常大小 PDF，autoSync: false 時背景上傳/下載/補傳皆 0 次網路請求
      await pv.put("bk_e57", mkBlob(1024), { fileName: "e57.pdf", pageCount: 2 });
      const offDeps = baseDeps({ isAutoSyncEnabled: () => false });
      const rOff1 = await pv.uploadToCloud("bk_e57", offDeps, { manual: false });
      const rOff2 = await pv.prefetchFromCloud("bk_remote", offDeps);
      await pv.flushPendingUploads(offDeps);
      assert.strictEqual(rOff1.skipped, "autosync_off");
      assert.strictEqual(rOff2.skipped, "autosync_off");
      assert.strictEqual(fetchLog.length, 0, "autoSync: false 時背景路徑不得發出任何 fetchGDrive 請求");

      // manual: true 時允許手動上傳
      const rMan = await pv.uploadToCloud("bk_e57", offDeps, { manual: true });
      assert.strictEqual(rMan.ok, true, "manual: true 須允許手動上傳");
      assert(fetchLog.length >= 2, "manual: true 須發出 resumable 上傳請求");

      // 2) >60MB 且 manual: false 標記 too_large 且 0 自動上傳請求
      fetchLog.length = 0;
      await pv.put("bk_big", mkBlob(61 * 1024 * 1024), { fileName: "big.pdf", pageCount: 200 });
      const rBig = await pv.uploadToCloud("bk_big", baseDeps(), { manual: false });
      assert.strictEqual(rBig.skipped, "too_large");
      assert.strictEqual((await pv.getMeta("bk_big")).cloudStatus, "too_large");
      assert.strictEqual(fetchLog.length, 0, ">60MB 不得自動上傳");

      // 3) 失敗達 3 次上限後 flushPendingUploads 不再無限重試
      await pv.put("bk_retry", mkBlob(512), { fileName: "retry.pdf", pageCount: 1 });
      await pv.updateMeta("bk_retry", { cloudStatus: "pending_upload", cloudUploadRetries: 3, cloudLastTryAt: 0 });
      fetchLog.length = 0;
      await pv.flushPendingUploads(baseDeps());
      assert.strictEqual(fetchLog.length, 0, "重試達 3 次上限後 flushPendingUploads 不得再自動重試");

      // 4) trashCloudPdf 一律走 PATCH { trashed: true }，絕不發出 DELETE
      fetchLog.length = 0;
      await pv.trashCloudPdf("bk_e57", baseDeps());
      assert(fetchLog.some((x) => x.method === "PATCH" && String(x.body || "").includes('"trashed":true')), "trashCloudPdf 須送出 PATCH { trashed: true }");
      assert(!fetchLog.some((x) => x.method === "DELETE"), "trashCloudPdf 嚴禁送出永久 DELETE");

      // 5) prefetchFromCloud 中途呼叫 abortDownload 立即中止
      let abortedSeen = false;
      const slowDeps = baseDeps({
        fetchGDrive: async (url, init) => {
          if (String(url).includes("/drive/v3/files?")) {
            return { ok: true, status: 200, json: async () => ({ files: [{ id: "cf_slow", name: "pdf_bk_slow.pdf" }] }) };
          }
          return new Promise((_res, rej) => {
            if (init && init.signal) {
              init.signal.addEventListener("abort", () => {
                abortedSeen = true;
                const e = new Error("Aborted");
                e.name = "AbortError";
                rej(e);
              });
            }
          });
        },
      });
      const pSlow = pv.prefetchFromCloud("bk_slow", slowDeps);
      await new Promise((r) => setTimeout(r, 10));
      pv.abortDownload();
      const slowRes = await pSlow;
      assert.strictEqual(abortedSeen, true, "abortDownload 須立即中止進行中的 AbortController");
      assert.strictEqual(slowRes.aborted, true);

      // 6) 正例補傳測試（未滿 30 秒冷卻不觸發；超過冷卻則真的上傳並歸零重試）
      await pv.put("bk_cool", mkBlob(512), { fileName: "cool.pdf", pageCount: 1 });
      await pv.updateMeta("bk_cool", { cloudStatus: "pending_upload", cloudUploadRetries: 1, cloudLastTryAt: Date.now() - 5000 });
      fetchLog.length = 0;
      await pv.flushPendingUploads(baseDeps());
      assert.strictEqual(fetchLog.length, 0, "未滿 30 秒冷卻不得自動補傳");

      await pv.updateMeta("bk_cool", { cloudStatus: "pending_upload", cloudUploadRetries: 1, cloudLastTryAt: Date.now() - 60000 });
      fetchLog.length = 0;
      const flushRes = await pv.flushPendingUploads(baseDeps());
      assert.strictEqual(flushRes.ok, true);
      assert(fetchLog.some((x) => x.url.includes("uploadType=resumable")), "超過冷卻須真的觸發補傳");
      const coolMeta = await pv.getMeta("bk_cool");
      assert.strictEqual(coolMeta.cloudStatus, "synced", "補傳成功後須更新為 synced");
      assert.strictEqual(coolMeta.cloudUploadRetries, 0, "補傳成功後須歸零重試次數");

      // 7) 防幽靈復活測試（delete 後 updateMeta 須回傳 false 且不重建紀錄）
      await pv.put("bk_ghost", mkBlob(256), { fileName: "ghost.pdf", pageCount: 1 });
      const countBeforeGhost = (await pv.getStats()).count;
      await pv.delete("bk_ghost");
      const updGhost = await pv.updateMeta("bk_ghost", { cloudStatus: "synced" });
      assert.strictEqual(updGhost, false, "刪除後呼叫 updateMeta 須回傳 false");
      assert.strictEqual(await pv.getMeta("bk_ghost"), null, "刪除後不得復活 0MB 幽靈 meta");
      assert.strictEqual((await pv.getStats()).count, countBeforeGhost - 1, "刪除後統計總數不得因 updateMeta 增加");

      // 8) 多塊 308 續傳測試（1000 bytes / chunkBytes: 400 -> 0-399, 400-799, 800-999）
      await pv.put("bk_chunk", mkBlob(1000), { fileName: "chunk.pdf", pageCount: 3 });
      const chunkRanges = [];
      let putIdx = 0;
      const chunkDeps = baseDeps({
        fetchGDrive: async (url, init) => {
          const u = String(url);
          if (u.includes("uploadType=resumable")) {
            return { ok: true, status: 200, headers: { get: (k) => k.toLowerCase() === "location" ? "https://www.googleapis.com/upload/chunk_sess" : null }, json: async () => ({}), text: async () => "" };
          }
          if (u.includes("/drive/v3/files?")) {
            return { ok: true, status: 200, json: async () => ({ files: [] }), text: async () => '{"files":[]}' };
          }
          if (u.includes("upload/chunk_sess")) {
            const cr = init && init.headers ? (init.headers["Content-Range"] || "") : "";
            chunkRanges.push(cr);
            putIdx++;
            if (putIdx < 3) {
              return { ok: false, status: 308, headers: { get: () => null }, json: async () => ({}), text: async () => "" };
            }
            return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ id: "cloud_chunk_1" }), text: async () => '{"id":"cloud_chunk_1"}' };
          }
          return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
        },
      });
      const chRes = await pv.uploadToCloud("bk_chunk", chunkDeps, { manual: true, chunkBytes: 400 });
      assert.strictEqual(chRes.ok, true, "多塊 308 上傳須最終成功");
      assert.deepStrictEqual(chunkRanges, [
        "bytes 0-399/1000",
        "bytes 400-799/1000",
        "bytes 800-999/1000",
      ], "分塊 Content-Range 須精準無差 1 位元組");
      assert.strictEqual((await pv.getMeta("bk_chunk")).cloudStatus, "synced");
    } finally {
      cleanupTimers();
    }
  });
};
