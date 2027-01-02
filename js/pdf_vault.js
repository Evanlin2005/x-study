(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

  const DB_NAME = "XStudyPdfVault";
  const DB_VERSION = 2;
  const STORE_NAME = "pdfs";
  const META_STORE = "meta";
  const MAX_CACHE_BYTES = 300 * 1024 * 1024;
  const MAX_AUTO_CLOUD_BYTES = 60 * 1024 * 1024;
  const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
  const MAX_AUTO_UPLOAD_RETRIES = 3;
  const UPLOAD_RETRY_COOLDOWN_MS = 30000;
  const CLOUD_MISS_COOLDOWN_MS = 60000;
  const DOC_IDLE_MS = 30000;

  let _dbPromise = null;
  let _activeDoc = null;
  let _activeDocBookId = "";
  let _activeDocPromise = null;
  let _activeDocPromiseBookId = "";
  let _docReleaseTimer = null;
  let _docAcquireSeq = 0;

  const _uploadingBooks = new Set();
  const _cloudMissMap = new Map();
  let _downloadingBookId = "";
  let _downloadAbortCtrl = null;
  let _downloadPromise = null;
  let _downloadSeq = 0;

  function computeContainImageRect(elemRect, natW, natH) {
    if (!elemRect) return { left: 0, top: 0, width: 0, height: 0 };
    const ew = Math.max(0, Number(elemRect.width) || 0);
    const eh = Math.max(0, Number(elemRect.height) || 0);
    const el = Number(elemRect.left) || 0;
    const et = Number(elemRect.top) || 0;
    const nw = Number(natW) || 0;
    const nh = Number(natH) || 0;
    if (ew <= 0 || eh <= 0 || nw <= 0 || nh <= 0) {
      return { left: el, top: et, width: ew, height: eh };
    }
    const imgRatio = nw / nh;
    const boxRatio = ew / eh;
    let rw = ew;
    let rh = eh;
    if (imgRatio > boxRatio) {
      rw = ew;
      rh = ew / imgRatio;
    } else {
      rh = eh;
      rw = eh * imgRatio;
    }
    return {
      left: el + (ew - rw) / 2,
      top: et + (eh - rh) / 2,
      width: rw,
      height: rh,
    };
  }

  function computeViewportRenderPlan(opts) {
    opts = opts || {};
    const imgRect = opts.imgRect;
    const stageRect = opts.stageRect;
    const pageW = Number(opts.pageWidth) || 0;
    const pageH = Number(opts.pageHeight) || 0;
    if (!imgRect || !stageRect || pageW <= 0 || pageH <= 0 || imgRect.width <= 0 || imgRect.height <= 0) {
      return null;
    }
    const visLeft = Math.max(imgRect.left, stageRect.left);
    const visTop = Math.max(imgRect.top, stageRect.top);
    const visRight = Math.min(imgRect.left + imgRect.width, stageRect.left + stageRect.width);
    const visBottom = Math.min(imgRect.top + imgRect.height, stageRect.top + stageRect.height);
    const cssWidth = visRight - visLeft;
    const cssHeight = visBottom - visTop;
    if (cssWidth <= 1 || cssHeight <= 1) return null;

    const maxDim = Math.max(256, Number(opts.maxCanvasDim) || 4096);
    const maxPixels = Math.max(65536, Number(opts.maxCanvasPixels) || 6000000);
    const dpr = Math.max(1, Math.min(3, Number(opts.dpr) || 1));

    let effScale = dpr;
    let canvasW = Math.round(cssWidth * effScale);
    let canvasH = Math.round(cssHeight * effScale);
    if (canvasW > maxDim || canvasH > maxDim) {
      const dimFactor = Math.min(maxDim / canvasW, maxDim / canvasH);
      effScale *= dimFactor;
      canvasW = Math.max(1, Math.floor(cssWidth * effScale));
      canvasH = Math.max(1, Math.floor(cssHeight * effScale));
    }
    if (canvasW * canvasH > maxPixels) {
      const areaFactor = Math.sqrt(maxPixels / (canvasW * canvasH));
      effScale *= areaFactor;
      canvasW = Math.max(1, Math.floor(cssWidth * effScale));
      canvasH = Math.max(1, Math.floor(cssHeight * effScale));
    }

    const viewportScale = (imgRect.width / pageW) * effScale;
    const offsetX = (imgRect.left - visLeft) * effScale;
    const offsetY = (imgRect.top - visTop) * effScale;

    return {
      cssLeft: visLeft - stageRect.left,
      cssTop: visTop - stageRect.top,
      cssWidth: cssWidth,
      cssHeight: cssHeight,
      canvasW: canvasW,
      canvasH: canvasH,
      viewportScale: viewportScale,
      effScale: effScale,
      transform: [1, 0, 0, 1, offsetX, offsetY],
    };
  }

  function selectLruEvictions(records, maxBytes, protectBookId) {
    if (!Array.isArray(records) || !records.length) return [];
    const limit = typeof maxBytes === "number" ? maxBytes : MAX_CACHE_BYTES;
    const protectKey = protectBookId !== undefined && protectBookId !== null ? String(protectBookId) : "";
    let total = 0;
    for (let i = 0; i < records.length; i++) {
      total += Math.max(0, Number(records[i] && records[i].size) || 0);
    }
    if (total <= limit) return [];
    const candidates = records
      .filter(function (r) { return r && r.bookId !== undefined && String(r.bookId) !== protectKey; })
      .slice()
      .sort(function (a, b) {
        return (Number(a.lastAccessAt) || 0) - (Number(b.lastAccessAt) || 0);
      });
    const evictIds = [];
    for (let j = 0; j < candidates.length && total > limit; j++) {
      evictIds.push(String(candidates[j].bookId));
      total -= Math.max(0, Number(candidates[j].size) || 0);
    }
    return evictIds;
  }

  function openDb() {
    if (_dbPromise) return _dbPromise;
    if (typeof indexedDB === "undefined") {
      return Promise.resolve(null);
    }
    _dbPromise = new Promise(function (resolve) {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = function () {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: "bookId" });
          }
          if (!db.objectStoreNames.contains(META_STORE)) {
            db.createObjectStore(META_STORE, { keyPath: "bookId" });
          }
        };
        req.onsuccess = function () {
          resolve(req.result);
        };
        req.onerror = function () {
          console.error("[PdfVault] 開啟 IndexedDB 失敗:", req.error);
          _dbPromise = null;
          resolve(null);
        };
      } catch (err) {
        console.error("[PdfVault] 初始化 IndexedDB 例外:", err);
        _dbPromise = null;
        resolve(null);
      }
    });
    return _dbPromise;
  }

  function listAllRecordsMeta(db) {
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction([META_STORE], "readonly");
        const store = tx.objectStore(META_STORE);
        const list = [];
        const req = store.openCursor();
        req.onsuccess = function () {
          const cursor = req.result;
          if (!cursor) {
            resolve(list);
            return;
          }
          const v = cursor.value || {};
          list.push({
            bookId: String(v.bookId || ""),
            size: Math.max(0, Number(v.size) || 0),
            fileName: v.fileName || "",
            pageCount: Number(v.pageCount) || 0,
            contentHash: v.contentHash || "",
            updatedAt: Number(v.updatedAt) || 0,
            lastAccessAt: Number(v.lastAccessAt) || 0,
            cloudFileId: String(v.cloudFileId || ""),
            cloudStatus: String(v.cloudStatus || "local_only"),
            cloudUploadRetries: Number(v.cloudUploadRetries) || 0,
            cloudLastTryAt: Number(v.cloudLastTryAt) || 0,
            cloudUpdatedAt: Number(v.cloudUpdatedAt) || 0,
          });
          cursor.continue();
        };
        req.onerror = function () {
          console.error("[PdfVault] 掃描 meta 失敗:", req.error);
          resolve([]);
        };
      } catch (err) {
        console.error("[PdfVault] 掃描 meta 例外:", err);
        resolve([]);
      }
    });
  }

  function deleteKeysFromDb(db, keys) {
    if (!keys || !keys.length) return Promise.resolve(true);
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction([STORE_NAME, META_STORE], "readwrite");
        const pdfStore = tx.objectStore(STORE_NAME);
        const metaStore = tx.objectStore(META_STORE);
        keys.forEach(function (k) {
          const key = String(k);
          pdfStore.delete(key);
          metaStore.delete(key);
        });
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () {
          console.error("[PdfVault] 刪除紀錄失敗:", tx.error);
          resolve(false);
        };
      } catch (err) {
        console.error("[PdfVault] 刪除紀錄例外:", err);
        resolve(false);
      }
    });
  }

  function touchMetaAccess(db, bookId) {
    if (!db || !bookId) return;
    try {
      const tx = db.transaction([META_STORE], "readwrite");
      const metaStore = tx.objectStore(META_STORE);
      const req = metaStore.get(String(bookId));
      req.onsuccess = function () {
        const m = req.result;
        if (m) {
          m.lastAccessAt = Date.now();
          metaStore.put(m);
        }
      };
    } catch (err) {
      console.error("[PdfVault] 更新 lastAccessAt 失敗:", err);
    }
  }

  async function put(bookId, blob, meta) {
    if (!bookId || !blob) return false;
    meta = meta || {};
    try {
      const db = await openDb();
      if (!db) return false;
      const now = Date.now();
      const size = Math.max(0, Number(blob.size) || 0);
      const key = String(bookId);
      const pdfRecord = { bookId: key, blob: blob };
      const metaRecord = {
        bookId: key,
        size: size,
        fileName: String(meta.fileName || (blob && blob.name) || ""),
        pageCount: Number(meta.pageCount) || 0,
        contentHash: String(meta.contentHash || ""),
        updatedAt: now,
        lastAccessAt: now,
        cloudFileId: String(meta.cloudFileId || ""),
        cloudStatus: String(meta.cloudStatus || "local_only"),
        cloudUploadRetries: Number(meta.cloudUploadRetries) || 0,
        cloudLastTryAt: Number(meta.cloudLastTryAt) || 0,
        cloudUpdatedAt: Number(meta.cloudUpdatedAt) || 0,
      };
      const saved = await new Promise(function (resolve) {
        try {
          const tx = db.transaction([STORE_NAME, META_STORE], "readwrite");
          tx.objectStore(STORE_NAME).put(pdfRecord);
          tx.objectStore(META_STORE).put(metaRecord);
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () {
            console.error("[PdfVault] 寫入原 PDF 失敗:", tx.error);
            resolve(false);
          };
        } catch (err) {
          console.error("[PdfVault] 寫入原 PDF 例外:", err);
          resolve(false);
        }
      });
      if (!saved) return false;
      const allMeta = await listAllRecordsMeta(db);
      const evictIds = selectLruEvictions(allMeta, MAX_CACHE_BYTES, key);
      if (evictIds.length > 0) {
        await deleteKeysFromDb(db, evictIds);
      }
      if (_activeDocBookId === key) {
        releaseDoc(true);
      }
      return true;
    } catch (err) {
      console.error("[PdfVault] put 失敗:", err);
      return false;
    }
  }

  async function get(bookId) {
    if (!bookId) return null;
    try {
      const db = await openDb();
      if (!db) return null;
      const key = String(bookId);
      const rec = await new Promise(function (resolve) {
        try {
          const tx = db.transaction([STORE_NAME], "readonly");
          const req = tx.objectStore(STORE_NAME).get(key);
          req.onsuccess = function () {
            resolve(req.result || null);
          };
          req.onerror = function () {
            console.error("[PdfVault] 讀取原 PDF 失敗:", req.error);
            resolve(null);
          };
        } catch (err) {
          console.error("[PdfVault] 讀取原 PDF 例外:", err);
          resolve(null);
        }
      });
      if (rec) {
        touchMetaAccess(db, key);
      }
      return rec;
    } catch (err) {
      console.error("[PdfVault] get 失敗:", err);
      return null;
    }
  }

  async function getMeta(bookId) {
    if (!bookId) return null;
    try {
      const db = await openDb();
      if (!db) return null;
      return await new Promise(function (resolve) {
        try {
          const tx = db.transaction([META_STORE], "readonly");
          const req = tx.objectStore(META_STORE).get(String(bookId));
          req.onsuccess = function () {
            const v = req.result;
            if (!v) { resolve(null); return; }
            resolve({
              bookId: String(v.bookId || ""),
              size: Math.max(0, Number(v.size) || 0),
              fileName: v.fileName || "",
              pageCount: Number(v.pageCount) || 0,
              contentHash: v.contentHash || "",
              updatedAt: Number(v.updatedAt) || 0,
              lastAccessAt: Number(v.lastAccessAt) || 0,
              cloudFileId: String(v.cloudFileId || ""),
              cloudStatus: String(v.cloudStatus || "local_only"),
              cloudUploadRetries: Number(v.cloudUploadRetries) || 0,
              cloudLastTryAt: Number(v.cloudLastTryAt) || 0,
              cloudUpdatedAt: Number(v.cloudUpdatedAt) || 0,
            });
          };
          req.onerror = function () {
            console.error("[PdfVault] 讀取 meta 失敗:", req.error);
            resolve(null);
          };
        } catch (err) {
          console.error("[PdfVault] 讀取 meta 例外:", err);
          resolve(null);
        }
      });
    } catch (err) {
      console.error("[PdfVault] getMeta 失敗:", err);
      return null;
    }
  }

  async function has(bookId) {
    const meta = await getMeta(bookId);
    return !!meta;
  }

  async function del(bookId) {
    if (!bookId) return false;
    try {
      if (_activeDocBookId === String(bookId) || _activeDocPromiseBookId === String(bookId)) {
        releaseDoc(true);
      }
      const db = await openDb();
      if (!db) return false;
      return await deleteKeysFromDb(db, [String(bookId)]);
    } catch (err) {
      console.error("[PdfVault] delete 失敗:", err);
      return false;
    }
  }

  async function clearAll() {
    try {
      releaseDoc(true);
      const db = await openDb();
      if (!db) return false;
      return await new Promise(function (resolve) {
        try {
          const tx = db.transaction([STORE_NAME, META_STORE], "readwrite");
          tx.objectStore(STORE_NAME).clear();
          tx.objectStore(META_STORE).clear();
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () {
            console.error("[PdfVault] 清空原 PDF 快取失敗:", tx.error);
            resolve(false);
          };
        } catch (err) {
          console.error("[PdfVault] 清空原 PDF 快取例外:", err);
          resolve(false);
        }
      });
    } catch (err) {
      console.error("[PdfVault] clearAll 失敗:", err);
      return false;
    }
  }

  async function getStats() {
    try {
      const db = await openDb();
      if (!db) return { count: 0, totalBytes: 0, maxBytes: MAX_CACHE_BYTES };
      const list = await listAllRecordsMeta(db);
      let totalBytes = 0;
      for (let i = 0; i < list.length; i++) {
        totalBytes += Math.max(0, Number(list[i].size) || 0);
      }
      return { count: list.length, totalBytes: totalBytes, maxBytes: MAX_CACHE_BYTES };
    } catch (err) {
      console.error("[PdfVault] getStats 失敗:", err);
      return { count: 0, totalBytes: 0, maxBytes: MAX_CACHE_BYTES };
    }
  }

  function getActiveBookId() {
    return _activeDocBookId || _activeDocPromiseBookId || "";
  }

  function destroyActiveDoc() {
    if (_docReleaseTimer) {
      clearTimeout(_docReleaseTimer);
      _docReleaseTimer = null;
    }
    const old = _activeDoc;
    _activeDoc = null;
    _activeDocBookId = "";
    _activeDocPromise = null;
    _activeDocPromiseBookId = "";
    if (old && typeof old.destroy === "function") {
      try { old.destroy(); } catch (e) {}
    }
  }

  function releaseDoc(immediate) {
    if (_docReleaseTimer) {
      clearTimeout(_docReleaseTimer);
      _docReleaseTimer = null;
    }
    if (immediate) {
      _docAcquireSeq++;
      destroyActiveDoc();
      return;
    }
    if (!_activeDoc) return;
    _docReleaseTimer = setTimeout(function () {
      _docReleaseTimer = null;
      destroyActiveDoc();
    }, DOC_IDLE_MS);
  }

  function acquireDoc(bookId, ensurePdfJsFn) {
    if (!bookId) return Promise.resolve(null);
    const key = String(bookId);
    if (_docReleaseTimer) {
      clearTimeout(_docReleaseTimer);
      _docReleaseTimer = null;
    }
    if (_activeDoc && _activeDocBookId === key) {
      return Promise.resolve(_activeDoc);
    }
    if (_activeDocPromise && _activeDocPromiseBookId === key) {
      return _activeDocPromise;
    }
    const mySeq = ++_docAcquireSeq;
    if ((_activeDoc && _activeDocBookId !== key) || (_activeDocPromise && _activeDocPromiseBookId !== key)) {
      destroyActiveDoc();
    }
    const p = (async function () {
      try {
        const rec = await get(key);
        if (!rec || !rec.blob) return null;
        if (mySeq !== _docAcquireSeq) return null;
        const pdfjsLib = typeof ensurePdfJsFn === "function" ? await ensurePdfJsFn() : global.pdfjsLib;
        if (!pdfjsLib || typeof pdfjsLib.getDocument !== "function") return null;
        const buf = await rec.blob.arrayBuffer();
        if (mySeq !== _docAcquireSeq) return null;
        const dataCopy = new Uint8Array(buf);
        const doc = await pdfjsLib.getDocument({ data: dataCopy }).promise;
        if (mySeq !== _docAcquireSeq) {
          if (doc && typeof doc.destroy === "function") {
            try { doc.destroy(); } catch (e) {}
          }
          return null;
        }
        _activeDoc = doc;
        _activeDocBookId = key;
        return doc;
      } catch (err) {
        console.error("[PdfVault] acquireDoc 失敗:", err);
        return null;
      } finally {
        if (_activeDocPromiseBookId === key && _activeDocPromise === p) {
          _activeDocPromise = null;
          _activeDocPromiseBookId = "";
        }
      }
    })();
    _activeDocPromise = p;
    _activeDocPromiseBookId = key;
    return p;
  }

  async function updateMeta(bookId, patch) {
    if (!bookId || !patch || typeof patch !== "object") return false;
    try {
      const db = await openDb();
      if (!db) return false;
      const key = String(bookId);
      return await new Promise(function (resolve) {
        try {
          const tx = db.transaction([META_STORE], "readwrite");
          const store = tx.objectStore(META_STORE);
          let updated = false;
          const req = store.get(key);
          req.onsuccess = function () {
            const cur = req.result;
            if (!cur) return;
            Object.assign(cur, patch, { bookId: key });
            store.put(cur);
            updated = true;
          };
          req.onerror = function () {
            console.error("[PdfVault] 更新 meta 失敗:", req.error);
            resolve(false);
          };
          tx.oncomplete = function () { resolve(updated); };
          tx.onerror = function () {
            console.error("[PdfVault] 更新 meta 交易失敗:", tx.error);
            resolve(false);
          };
        } catch (err) {
          console.error("[PdfVault] updateMeta 例外:", err);
          resolve(false);
        }
      });
    } catch (err) {
      console.error("[PdfVault] updateMeta 失敗:", err);
      return false;
    }
  }

  function escapeDriveQ(val) {
    return String(val || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  }

  function cloudPdfFileName(bookId) {
    return "pdf_" + String(bookId) + ".pdf";
  }

  async function findCloudPdfFile(bookId, deps) {
    if (!bookId || !deps || typeof deps.fetchGDrive !== "function" || typeof deps.ensureGDriveFolder !== "function") {
      return null;
    }
    const folderId = await deps.ensureGDriveFolder(deps.folderName || "X-Study_推學教材庫");
    if (!folderId) return null;
    const fname = cloudPdfFileName(bookId);
    const q = encodeURIComponent("name = '" + escapeDriveQ(fname) + "' and '" + escapeDriveQ(folderId) + "' in parents and trashed = false");
    const res = await deps.fetchGDrive("https://www.googleapis.com/drive/v3/files?q=" + q + "&fields=files(id,name,size,modifiedTime)");
    if (!res || !res.ok) return null;
    const data = await res.json();
    const files = data && Array.isArray(data.files) ? data.files : [];
    return files.length > 0 ? files[0] : null;
  }

  function isDownloading(bookId) {
    if (!_downloadingBookId) return false;
    if (bookId === undefined || bookId === null || bookId === "") return true;
    return _downloadingBookId === String(bookId);
  }

  function abortDownload() {
    _downloadSeq++;
    const ctrl = _downloadAbortCtrl;
    _downloadAbortCtrl = null;
    _downloadingBookId = "";
    _downloadPromise = null;
    if (ctrl && typeof ctrl.abort === "function") {
      try { ctrl.abort(); } catch (e) {}
    }
  }

  async function uploadToCloud(bookId, deps, opts) {
    opts = opts || {};
    deps = deps || {};
    if (!bookId) return { ok: false, skipped: "invalid_id" };
    const key = String(bookId);
    const manual = !!opts.manual;
    const isLoggedIn = typeof deps.isLoggedIn === "function" ? !!deps.isLoggedIn() : false;
    const isAutoSync = typeof deps.isAutoSyncEnabled === "function" ? !!deps.isAutoSyncEnabled() : false;

    if (!isLoggedIn) {
      if (!manual) await updateMeta(key, { cloudStatus: "pending_upload" });
      return { ok: false, skipped: "not_logged_in" };
    }
    if (!manual && !isAutoSync) {
      return { ok: false, skipped: "autosync_off" };
    }
    if (_uploadingBooks.has(key)) {
      return { ok: false, skipped: "in_flight" };
    }

    const meta = await getMeta(key);
    const rec = await get(key);
    if (!rec || !rec.blob) return { ok: false, skipped: "missing_local" };
    const blob = rec.blob;
    const totalSize = Math.max(0, Number(blob.size) || 0);

    if (!manual && totalSize > MAX_AUTO_CLOUD_BYTES) {
      await updateMeta(key, { cloudStatus: "too_large" });
      if (typeof deps.onStatusChange === "function") deps.onStatusChange(key, "too_large");
      return { ok: false, skipped: "too_large" };
    }

    _uploadingBooks.add(key);
    await updateMeta(key, { cloudStatus: "uploading" });
    if (typeof deps.onStatusChange === "function") deps.onStatusChange(key, "uploading");

    try {
      const folderId = await deps.ensureGDriveFolder(deps.folderName || "X-Study_推學教材庫");
      if (!folderId) throw new Error("無法取得雲端資料夾");
      let fileId = (meta && meta.cloudFileId) || "";
      if (!fileId) {
        const existing = await findCloudPdfFile(key, deps);
        if (existing && existing.id) fileId = existing.id;
      }
      const fname = cloudPdfFileName(key);
      const initUrl = fileId
        ? "https://www.googleapis.com/upload/drive/v3/files/" + encodeURIComponent(fileId) + "?uploadType=resumable"
        : "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable";
      const initMethod = fileId ? "PATCH" : "POST";
      const initMeta = fileId
        ? { name: fname, mimeType: "application/pdf" }
        : { name: fname, mimeType: "application/pdf", parents: [folderId] };
      const initRes = await deps.fetchGDrive(initUrl, {
        method: initMethod,
        headers: {
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": "application/pdf",
          "X-Upload-Content-Length": String(totalSize),
        },
        body: JSON.stringify(initMeta),
      });
      if (!initRes || !initRes.ok) {
        throw new Error("建立上傳工作階段失敗 (HTTP " + (initRes ? initRes.status : "?") + ")");
      }
      const sessionUri = initRes.headers && typeof initRes.headers.get === "function"
        ? (initRes.headers.get("Location") || initRes.headers.get("location"))
        : "";
      if (!sessionUri) throw new Error("雲端未回傳 resumable Location URI");

      const chunkSize = Math.max(1, Number(opts.chunkBytes) || UPLOAD_CHUNK_BYTES);
      let finalJson = null;
      if (totalSize <= chunkSize) {
        const putRes = await deps.fetchGDrive(sessionUri, {
          method: "PUT",
          headers: { "Content-Type": "application/pdf" },
          body: blob,
        });
        if (!putRes || !putRes.ok) {
          throw new Error("上傳 PDF 失敗 (HTTP " + (putRes ? putRes.status : "?") + ")");
        }
        finalJson = await putRes.json().catch(function () { return null; });
      } else {
        let offset = 0;
        while (offset < totalSize) {
          const end = Math.min(totalSize, offset + chunkSize);
          const chunk = typeof blob.slice === "function" ? blob.slice(offset, end) : blob;
          const putRes = await deps.fetchGDrive(sessionUri, {
            method: "PUT",
            headers: {
              "Content-Type": "application/pdf",
              "Content-Range": "bytes " + offset + "-" + (end - 1) + "/" + totalSize,
            },
            body: chunk,
          });
          if (!putRes) throw new Error("分塊上傳無回應");
          if (putRes.status === 308) {
            offset = end;
            continue;
          }
          if (!putRes.ok) {
            throw new Error("分塊上傳失敗 (HTTP " + putRes.status + ")");
          }
          finalJson = await putRes.json().catch(function () { return null; });
          offset = end;
        }
      }

      const savedFileId = (finalJson && finalJson.id) || fileId || "";
      _cloudMissMap.delete(key);
      await updateMeta(key, {
        cloudFileId: savedFileId,
        cloudStatus: "synced",
        cloudUploadRetries: 0,
        cloudUpdatedAt: Date.now(),
      });
      if (typeof deps.onStatusChange === "function") deps.onStatusChange(key, "synced");
      if (typeof deps.showToast === "function") {
        deps.showToast("原 PDF 已備份至雲端", { passive: !manual });
      }
      return { ok: true, cloudFileId: savedFileId };
    } catch (err) {
      console.error("[PdfVault] 雲端上傳原 PDF 失敗:", err);
      const prevRetries = Number((meta && meta.cloudUploadRetries) || 0);
      await updateMeta(key, {
        cloudStatus: "pending_upload",
        cloudUploadRetries: prevRetries + 1,
        cloudLastTryAt: Date.now(),
      });
      if (typeof deps.onStatusChange === "function") deps.onStatusChange(key, "pending_upload");
      if (manual && typeof deps.showToast === "function") {
        deps.showToast("原 PDF 上傳雲端失敗，請稍後再試", { level: "error" });
      }
      return { ok: false, error: (err && err.message) || String(err) };
    } finally {
      _uploadingBooks.delete(key);
    }
  }

  async function flushPendingUploads(deps) {
    deps = deps || {};
    const isLoggedIn = typeof deps.isLoggedIn === "function" ? !!deps.isLoggedIn() : false;
    const isAutoSync = typeof deps.isAutoSyncEnabled === "function" ? !!deps.isAutoSyncEnabled() : false;
    if (!isLoggedIn || !isAutoSync) return { ok: false, skipped: "autosync_off" };
    try {
      const db = await openDb();
      if (!db) return { ok: false, skipped: "no_db" };
      const all = await listAllRecordsMeta(db);
      const now = Date.now();
      const pending = all.filter(function (m) {
        return (
          m &&
          m.cloudStatus === "pending_upload" &&
          Number(m.size || 0) <= MAX_AUTO_CLOUD_BYTES &&
          Number(m.cloudUploadRetries || 0) < MAX_AUTO_UPLOAD_RETRIES &&
          now - Number(m.cloudLastTryAt || 0) >= UPLOAD_RETRY_COOLDOWN_MS
        );
      });
      let uploaded = 0;
      for (let i = 0; i < pending.length; i++) {
        if (typeof deps.isAutoSyncEnabled === "function" && !deps.isAutoSyncEnabled()) break;
        const res = await uploadToCloud(pending[i].bookId, deps, { manual: false });
        if (res && res.ok) uploaded++;
      }
      return { ok: true, count: uploaded };
    } catch (err) {
      console.error("[PdfVault] flushPendingUploads 失敗:", err);
      return { ok: false, error: (err && err.message) || String(err) };
    }
  }

  function prefetchFromCloud(bookId, deps, opts) {
    deps = deps || {};
    opts = opts || {};
    if (!bookId) return Promise.resolve({ ok: false, skipped: "invalid_id" });
    const key = String(bookId);
    const isLoggedIn = typeof deps.isLoggedIn === "function" ? !!deps.isLoggedIn() : false;
    const isAutoSync = typeof deps.isAutoSyncEnabled === "function" ? !!deps.isAutoSyncEnabled() : false;
    if (!opts.manual && (!isLoggedIn || !isAutoSync)) {
      return Promise.resolve({ ok: false, skipped: "autosync_off" });
    }
    if (!isLoggedIn) {
      return Promise.resolve({ ok: false, skipped: "not_logged_in" });
    }
    const lastMiss = _cloudMissMap.get(key) || 0;
    if (!opts.force && lastMiss && Date.now() - lastMiss < CLOUD_MISS_COOLDOWN_MS) {
      return Promise.resolve({ ok: false, skipped: "miss_cooldown" });
    }
    if (_downloadingBookId === key && _downloadPromise) {
      return _downloadPromise;
    }
    if (_downloadingBookId && _downloadingBookId !== key) {
      abortDownload();
    }
    const mySeq = ++_downloadSeq;
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    _downloadAbortCtrl = ctrl;
    _downloadingBookId = key;

    const p = (async function () {
      try {
        const localExists = await has(key);
        if (localExists) return { ok: true, skipped: "exists_local" };
        if (mySeq !== _downloadSeq) return { ok: false, aborted: true };
        const fileInfo = await findCloudPdfFile(key, deps);
        if (mySeq !== _downloadSeq) return { ok: false, aborted: true };
        if (!fileInfo || !fileInfo.id) {
          _cloudMissMap.set(key, Date.now());
          return { ok: false, skipped: "not_found" };
        }
        if (typeof deps.onStatusChange === "function") deps.onStatusChange(key, "downloading");
        const mediaRes = await deps.fetchGDrive(
          "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileInfo.id) + "?alt=media",
          ctrl ? { signal: ctrl.signal } : {}
        );
        if (mySeq !== _downloadSeq) return { ok: false, aborted: true };
        if (!mediaRes || !mediaRes.ok) {
          throw new Error("下載原 PDF 失敗 (HTTP " + (mediaRes ? mediaRes.status : "?") + ")");
        }
        const blob = typeof mediaRes.blob === "function" ? await mediaRes.blob() : null;
        if (mySeq !== _downloadSeq) return { ok: false, aborted: true };
        if (!blob) throw new Error("下載原 PDF 回傳空白 Blob");
        await put(key, blob, {
          fileName: fileInfo.name || cloudPdfFileName(key),
          cloudFileId: fileInfo.id,
          cloudStatus: "synced",
          cloudUpdatedAt: Date.now(),
        });
        _cloudMissMap.delete(key);
        if (typeof deps.onStatusChange === "function") deps.onStatusChange(key, "downloaded");
        return { ok: true, cloudFileId: fileInfo.id };
      } catch (err) {
        if ((err && err.name === "AbortError") || (ctrl && ctrl.signal && ctrl.signal.aborted) || mySeq !== _downloadSeq) {
          return { ok: false, aborted: true };
        }
        console.error("[PdfVault] 雲端下載原 PDF 失敗:", err);
        return { ok: false, error: (err && err.message) || String(err) };
      } finally {
        if (mySeq === _downloadSeq) {
          _downloadAbortCtrl = null;
          _downloadingBookId = "";
          _downloadPromise = null;
        }
      }
    })();
    _downloadPromise = p;
    return p;
  }

  async function trashCloudPdf(bookId, deps, opts) {
    deps = deps || {};
    opts = opts || {};
    if (!bookId) return { ok: false, skipped: "invalid_id" };
    const isLoggedIn = typeof deps.isLoggedIn === "function" ? !!deps.isLoggedIn() : false;
    if (!isLoggedIn) return { ok: false, skipped: "not_logged_in" };
    try {
      const key = String(bookId);
      let fileId = String(opts.cloudFileId || "");
      if (!fileId) {
        const meta = await getMeta(key);
        fileId = (meta && meta.cloudFileId) || "";
      }
      if (!fileId) {
        const existing = await findCloudPdfFile(key, deps);
        if (existing && existing.id) fileId = existing.id;
      }
      if (!fileId) return { ok: true, skipped: "not_found" };
      const res = await deps.fetchGDrive("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trashed: true }),
      });
      if (!res || !res.ok) {
        throw new Error("移至垃圾桶失敗 (HTTP " + (res ? res.status : "?") + ")");
      }
      return { ok: true, trashed: true, cloudFileId: fileId };
    } catch (err) {
      console.error("[PdfVault] 刪除雲端原 PDF（進垃圾桶）失敗:", err);
      return { ok: false, error: (err && err.message) || String(err) };
    }
  }

  XS.pdfVault = {
    DB_NAME: DB_NAME,
    DB_VERSION: DB_VERSION,
    STORE_NAME: STORE_NAME,
    META_STORE: META_STORE,
    MAX_CACHE_BYTES: MAX_CACHE_BYTES,
    MAX_AUTO_CLOUD_BYTES: MAX_AUTO_CLOUD_BYTES,
    UPLOAD_CHUNK_BYTES: UPLOAD_CHUNK_BYTES,
    MAX_AUTO_UPLOAD_RETRIES: MAX_AUTO_UPLOAD_RETRIES,
    computeContainImageRect: computeContainImageRect,
    computeViewportRenderPlan: computeViewportRenderPlan,
    selectLruEvictions: selectLruEvictions,
    put: put,
    get: get,
    getMeta: getMeta,
    updateMeta: updateMeta,
    has: has,
    delete: del,
    clearAll: clearAll,
    getStats: getStats,
    getActiveBookId: getActiveBookId,
    acquireDoc: acquireDoc,
    releaseDoc: releaseDoc,
    uploadToCloud: uploadToCloud,
    flushPendingUploads: flushPendingUploads,
    prefetchFromCloud: prefetchFromCloud,
    trashCloudPdf: trashCloudPdf,
    abortDownload: abortDownload,
    isDownloading: isDownloading,
  };
})(globalThis);
