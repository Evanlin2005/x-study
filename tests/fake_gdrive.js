"use strict";

function createFakeGoogleDrive(options) {
  const opts = options || {};
  let seq = 0;
  let files = [];
  const faults = {
    listFailRemaining: 0,
    getFailByName: {}, // name -> remaining count
    corruptJsonByName: {}, // name -> remaining count
    writeFailByName: {}, // name -> remaining count
    status401Remaining: 0,
    pageSize: typeof opts.pageSize === "number" ? opts.pageSize : 1000
  };

  function nextId(prefix) {
    seq += 1;
    return (prefix || "f") + "_" + seq;
  }

  function cloneFile(f) {
    return Object.assign({}, f);
  }

  function parseMultipart(body, contentType) {
    const m = /boundary=([^\s;]+)/i.exec(contentType || "");
    if (!m) return { meta: {}, content: String(body || "") };
    const boundary = m[1].replace(/^"|"$/g, "");
    const parts = String(body || "").split("--" + boundary);
    let meta = {};
    let hasMeta = false;
    let content = "";
    for (let i = 1; i < parts.length; i++) {
      const rawPart = parts[i];
      if (!rawPart || rawPart === "--" || rawPart.startsWith("--")) continue;
      const splitIdx = rawPart.indexOf("\r\n\r\n");
      if (splitIdx < 0) continue;
      const hdr = rawPart.slice(0, splitIdx);
      let payload = rawPart.slice(splitIdx + 4);
      if (payload.endsWith("\r\n")) payload = payload.slice(0, -2);
      if (!hasMeta && /application\/json/i.test(hdr)) {
        try { meta = JSON.parse(payload); hasMeta = true; } catch (_) {}
      } else {
        content = payload;
      }
    }
    return { meta, content };
  }

  function matchQuery(file, q) {
    if (!q) return true;
    if (/trashed\s*=\s*false/i.test(q) && file.trashed) return false;
    if (/trashed\s*=\s*true/i.test(q) && !file.trashed) return false;
    const parentMatch = /'([^']+)'\s+in\s+parents/i.exec(q);
    if (parentMatch && !file.parents.includes(parentMatch[1])) return false;
    if (/mimeType\s*=\s*'application\/vnd\.google-apps\.folder'/i.test(q) && file.mimeType !== "application/vnd.google-apps.folder") {
      return false;
    }
    const nameMatch = /\bname\s*=\s*'((?:\\.|[^'\\])+)'/i.exec(q);
    if (nameMatch) {
      const expectedName = nameMatch[1].replace(/\\'/g, "'").replace(/\\\\/g, "\\");
      if (file.name !== expectedName) return false;
    }
    return true;
  }

  function jsonResponse(status, obj) {
    const text = typeof obj === "string" ? obj : JSON.stringify(obj);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
      json: async () => JSON.parse(text)
    };
  }

  async function handleRequest(url, init) {
    const reqInit = init || {};
    const method = (reqInit.method || "GET").toUpperCase();
    const headers = reqInit.headers || {};
    const body = reqInit.body || "";

    if (faults.status401Remaining > 0) {
      faults.status401Remaining -= 1;
      return jsonResponse(401, { error: { code: 401, message: "Unauthorized" } });
    }

    const parsed = new URL(url);
    const pathname = parsed.pathname;

    // GET /drive/v3/files (list)
    if (method === "GET" && pathname === "/drive/v3/files") {
      if (faults.listFailRemaining > 0) {
        faults.listFailRemaining -= 1;
        return jsonResponse(503, { error: { code: 503, message: "List transient error" } });
      }
      const q = parsed.searchParams.get("q") || "";
      const pageSize = Math.max(1, Number(parsed.searchParams.get("pageSize") || faults.pageSize) || faults.pageSize);
      const pageToken = Number(parsed.searchParams.get("pageToken") || "0") || 0;
      const matched = files.filter((f) => matchQuery(f, q)).map(cloneFile);
      const slice = matched.slice(pageToken, pageToken + pageSize);
      const nextToken = pageToken + pageSize < matched.length ? String(pageToken + pageSize) : undefined;
      const payload = { files: slice };
      if (nextToken !== undefined) payload.nextPageToken = nextToken;
      return jsonResponse(200, payload);
    }

    // Multipart upload (POST /upload/drive/v3/files or PATCH /upload/drive/v3/files/{id})
    if (pathname.startsWith("/upload/drive/v3/files") && parsed.searchParams.get("uploadType") === "multipart") {
      const { meta, content } = parseMultipart(body, headers["Content-Type"] || headers["content-type"] || "");
      const targetName = meta.name || "unnamed";
      if (faults.writeFailByName[targetName] > 0) {
        faults.writeFailByName[targetName] -= 1;
        return jsonResponse(503, { error: { code: 503, message: "Write failed: " + targetName } });
      }
      const patchMatch = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(pathname);
      if (method === "PATCH" && patchMatch) {
        const existing = files.find((f) => f.id === patchMatch[1]);
        if (!existing) return jsonResponse(404, { error: { code: 404, message: "Not found" } });
        if (meta.name) existing.name = meta.name;
        if (meta.mimeType) existing.mimeType = meta.mimeType;
        existing.content = content;
        existing.size = Buffer.byteLength(content, "utf8");
        existing.modifiedTime = new Date().toISOString();
        return jsonResponse(200, cloneFile(existing));
      }
      const created = {
        id: nextId(meta.mimeType === "application/vnd.google-apps.folder" ? "fld" : "file"),
        name: targetName,
        mimeType: meta.mimeType || "application/json",
        parents: Array.isArray(meta.parents) ? meta.parents.slice() : [],
        trashed: false,
        content: content,
        size: Buffer.byteLength(content, "utf8"),
        createdTime: new Date().toISOString(),
        modifiedTime: new Date().toISOString()
      };
      files.push(created);
      return jsonResponse(200, cloneFile(created));
    }

    const mediaPatchMatch = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(pathname);
    if (method === "PATCH" && mediaPatchMatch && parsed.searchParams.get("uploadType") === "media") {
      const existing = files.find((f) => f.id === mediaPatchMatch[1]);
      if (!existing) return jsonResponse(404, { error: { code: 404, message: "Not found" } });
      if (faults.writeFailByName[existing.name] > 0) {
        faults.writeFailByName[existing.name] -= 1;
        return jsonResponse(503, { error: { code: 503, message: "Write failed: " + existing.name } });
      }
      const content = String(body || "");
      existing.content = content;
      existing.size = Buffer.byteLength(content, "utf8");
      existing.modifiedTime = new Date().toISOString();
      return jsonResponse(200, cloneFile(existing));
    }

    // POST /drive/v3/files (create folder/metadata)
    if (method === "POST" && pathname === "/drive/v3/files") {
      let meta = {};
      try { meta = JSON.parse(String(body || "{}")); } catch (_) {}
      const targetName = meta.name || "folder";
      if (faults.writeFailByName[targetName] > 0) {
        faults.writeFailByName[targetName] -= 1;
        return jsonResponse(503, { error: { code: 503, message: "Create failed" } });
      }
      const created = {
        id: nextId(meta.mimeType === "application/vnd.google-apps.folder" ? "fld" : "file"),
        name: targetName,
        mimeType: meta.mimeType || "application/octet-stream",
        parents: Array.isArray(meta.parents) ? meta.parents.slice() : [],
        trashed: false,
        content: "",
        size: 0,
        createdTime: new Date().toISOString(),
        modifiedTime: new Date().toISOString()
      };
      files.push(created);
      return jsonResponse(200, cloneFile(created));
    }

    // GET / PATCH / DELETE /drive/v3/files/{id}
    const fileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(pathname);
    if (fileMatch) {
      const fid = decodeURIComponent(fileMatch[1]);
      const target = files.find((f) => f.id === fid);
      if (!target) return jsonResponse(404, { error: { code: 404, message: "Not found" } });

      if (method === "GET") {
        if (parsed.searchParams.get("alt") === "media") {
          if (faults.getFailByName[target.name] > 0) {
            faults.getFailByName[target.name] -= 1;
            return jsonResponse(503, "Transient media failure");
          }
          if (faults.corruptJsonByName[target.name] > 0) {
            faults.corruptJsonByName[target.name] -= 1;
            return jsonResponse(200, "{corrupt_json");
          }
          return jsonResponse(200, target.content || "");
        }
        return jsonResponse(200, cloneFile(target));
      }

      if (method === "PATCH") {
        let patch = {};
        try { patch = JSON.parse(String(body || "{}")); } catch (_) {}
        if (typeof patch.trashed === "boolean") target.trashed = patch.trashed;
        if (patch.name) target.name = patch.name;
        target.modifiedTime = new Date().toISOString();
        return jsonResponse(200, cloneFile(target));
      }

      if (method === "DELETE") {
        files = files.filter((f) => f.id !== fid);
        return jsonResponse(204, "");
      }
    }

    return jsonResponse(404, { error: { code: 404, message: "Unhandled fake Drive route: " + method + " " + pathname } });
  }

  return {
    fetch: handleRequest,
    faults,
    seedFolder(name, folderId) {
      const id = folderId || nextId("fld");
      const folder = {
        id,
        name,
        mimeType: "application/vnd.google-apps.folder",
        parents: [],
        trashed: false,
        content: "",
        size: 0,
        createdTime: new Date().toISOString(),
        modifiedTime: new Date().toISOString()
      };
      files.push(folder);
      return folder;
    },
    seedFile(folderId, name, contentObjOrStr, mimeType) {
      const content = typeof contentObjOrStr === "string" ? contentObjOrStr : JSON.stringify(contentObjOrStr);
      const file = {
        id: nextId("file"),
        name,
        mimeType: mimeType || "application/json",
        parents: folderId ? [folderId] : [],
        trashed: false,
        content,
        size: Buffer.byteLength(content, "utf8"),
        createdTime: new Date().toISOString(),
        modifiedTime: new Date().toISOString()
      };
      files.push(file);
      return file;
    },
    listFiles(includeTrashed) {
      return files.filter((f) => includeTrashed || !f.trashed).map(cloneFile);
    },
    getFileContent(name, folderId) {
      const found = files.find((f) => !f.trashed && f.name === name && (!folderId || f.parents.includes(folderId)));
      return found ? found.content : null;
    },
    reset() {
      files = [];
      seq = 0;
      faults.listFailRemaining = 0;
      faults.getFailByName = {};
      faults.corruptJsonByName = {};
      faults.writeFailByName = {};
      faults.status401Remaining = 0;
    }
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { createFakeGoogleDrive };
}
