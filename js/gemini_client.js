(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

  function redactGenSecret(str) {
    if (!str) return "";
    return String(str)
      .replace(/AIza[\w-]+/g, "***KEY***")
      .replace(/key=[^&\s"']+/gi, "key=***KEY***");
  }

  function classifyGenError(err, httpStatus, opts) {
    const genAbortRequested = !!(opts && opts.genAbortRequested);
    const msg = String((err && err.message) || err || "").toLowerCase();
    const name = err && err.name;
    const isAborted = name === "AbortError" || msg.includes("aborted") || genAbortRequested;
    if (isAborted) {
      return { code: "ABORTED", label: "已手動中止", nextStep: "任務已中止", retryable: false, pauseQueue: false };
    }
    const errCode = err && err.code;
    if (errCode === "SKIPPED") {
      return { code: "SKIPPED", label: "目錄或無需生成章節已略過", nextStep: "", retryable: false, pauseQueue: false, skipped: true };
    }
    if (errCode === "MISSING_CHAPTER_DATA") {
      return { code: "MISSING_CHAPTER_DATA", label: "本章原文尚未同步到本機", nextStep: "已暫停佇列以保護後續章節；請確認網路並完成雲端同步後再點繼續", retryable: false, pauseQueue: true };
    }
    if (errCode === "EMPTY_SOURCE") {
      return { code: "EMPTY_SOURCE", label: "本章無可讀取原文或生成為空", nextStep: "若為掃描圖檔教材，請確認已填入 Gemini API Key 後重試", retryable: false, pauseQueue: false };
    }
    if (httpStatus === 401 || httpStatus === 403 || msg.includes("api_key_invalid") || msg.includes("401") || msg.includes("403") || msg.includes("無效") || msg.includes("權限不足")) {
      return { code: "AUTH_ERROR", label: "API 金鑰無效或無權限", nextStep: "請至設定頁檢查或重新填入 Gemini API Key，完成後可一鍵續跑", retryable: false, pauseQueue: true };
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false || msg.includes("failed to fetch") || msg.includes("networkerror") || msg.includes("離線")) {
      return { code: "OFFLINE", label: "裝置已離線", nextStep: "佇列已保留，待恢復網路連線後點擊繼續即可", retryable: false, pauseQueue: true };
    }
    if (httpStatus === 429 || msg.includes("429") || msg.includes("resource_exhausted") || msg.includes("rate limit") || msg.includes("過於頻繁")) {
      return { code: "RATE_LIMIT", label: "觸發 API 頻率限制 (429)", nextStep: "已自動跳過本章並繼續後續章節；請稍候約 1 分鐘再重試失敗項", retryable: true, pauseQueue: false };
    }
    if (httpStatus === 500 || httpStatus === 502 || httpStatus === 503 || httpStatus === 504 || msg.includes("500") || msg.includes("502") || msg.includes("503") || msg.includes("504") || msg.includes("逾時") || msg.includes("timeout") || msg.includes("忙碌") || (err && err.timedOut)) {
      return { code: "SERVER_OR_TIMEOUT", label: "模型伺服器忙碌或逾時", nextStep: "模型暫時忙碌或回應逾時，已保留其他排隊章節；可直接重試或複製診斷報告", retryable: true, pauseQueue: false };
    }
    if (msg.includes("json") || msg.includes("parse") || msg.includes("格式") || msg.includes("回應為空")) {
      return { code: "PARSE_ERR", label: "模型輸出格式異常", nextStep: "模型輸出格式異常，可直接點擊重試本章或複製診斷報告", retryable: true, pauseQueue: false };
    }
    return { code: "UNKNOWN", label: "生成發生異常", nextStep: "可點擊重試本章，或開啟診斷欄複製報告排查", retryable: false, pauseQueue: false };
  }

  function buildGeminiPayload(parts, schema, imageParts) {
    const contentParts = Array.isArray(parts)
      ? parts.slice()
      : [{ text: String(parts) }];

    if (Array.isArray(imageParts)) {
      imageParts.forEach(function (img) {
        if (!img || !img.dataUrl) return;
        const partsArr = String(img.dataUrl).match(/^data:(image\/[a-zA-Z0-9\+\.-]+);base64,(.+)$/);
        if (partsArr && partsArr.length === 3) {
          const mimeType = partsArr[1];
          const data = partsArr[2];
          if (img.label) contentParts.push({ text: String(img.label) });
          contentParts.push({ inlineData: { mimeType: mimeType, data: data } });
        }
      });
    }

    return {
      contents: [{ role: "user", parts: contentParts }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: schema,
        maxOutputTokens: 16384,
      },
    };
  }

  async function buildHttpError(res) {
    let errMsg = "HTTP " + res.status;
    try {
      const errBody = await res.json();
      if (errBody && errBody.error && errBody.error.message) {
        errMsg += ": " + errBody.error.message;
      }
    } catch (e) {}
    const httpErr = new Error(errMsg);
    httpErr.status = res.status;
    httpErr.rawMessage = errMsg;
    if (res.status === 429) {
      httpErr.isRateLimit = true;
      httpErr.message = "API 請求過於頻繁（429 限流），請稍候幾秒後再試";
    } else if (res.status === 401 || res.status === 403) {
      httpErr.noRetry = true;
      httpErr.message = "API Key 無效或權限不足（HTTP " + res.status + "），請至設定檢查";
    } else {
      httpErr.noRetry = res.status === 400 || res.status === 401 || res.status === 403;
    }
    return httpErr;
  }

  function normalizeRequestError(err, timedOut) {
    if (timedOut) {
      const tErr = new Error("AI 回應逾時（超過 120 秒），模型處理較慢可重試");
      tErr.status = 504;
      tErr.timedOut = true;
      tErr.rawMessage = tErr.message;
      return tErr;
    }
    if (err && err.name === "AbortError") {
      const aErr = new Error("AI 回應逾時，請檢查網路後重試");
      aErr.status = 504;
      return aErr;
    }
    if (/Failed to fetch|NetworkError/i.test(String(err && err.message))) {
      const nErr = new Error("網路連線異常，無法連上 Gemini API，請檢查網路狀態");
      nErr.status = 503;
      return nErr;
    }
    return err;
  }

  function resolveKeyAndModel(deps) {
    const apiKey = String((deps && typeof deps.getApiKey === "function" ? deps.getApiKey() : "") || "").trim();
    if (!apiKey) {
      const noKeyErr = new Error("尚未設定 Gemini API Key，請先至設定填入");
      noKeyErr.noRetry = true;
      throw noKeyErr;
    }
    const model = String((deps && typeof deps.getModel === "function" ? deps.getModel() : "") || "gemini-3.8-flash").trim() || "gemini-3.8-flash";
    return { apiKey, model };
  }

  function extractCompletedArrayObjects(rawJson, arrayKey, startIndex) {
    const results = [];
    if (!rawJson) return results;
    const keyPattern = '"' + (arrayKey || "posts") + '"';
    const keyIdx = rawJson.indexOf(keyPattern);
    if (keyIdx === -1) return results;
    const bracketIdx = rawJson.indexOf("[", keyIdx);
    if (bracketIdx === -1) return results;

    let depth = 0;
    let inString = false;
    let escaped = false;
    let objStart = -1;
    let itemIndex = 0;

    for (let i = bracketIdx + 1; i < rawJson.length; i++) {
      const char = rawJson[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\" && inString) {
        escaped = true;
        continue;
      }
      if (char === '"') {
        inString = !inString;
        continue;
      }
      if (!inString) {
        if (char === "{") {
          if (depth === 0) objStart = i;
          depth++;
        } else if (char === "}") {
          depth--;
          if (depth === 0 && objStart !== -1) {
            const subStr = rawJson.substring(objStart, i + 1);
            if (itemIndex >= startIndex) {
              try {
                results.push(JSON.parse(subStr));
              } catch (e) {}
            }
            itemIndex++;
            objStart = -1;
          }
        } else if (char === "]" && depth === 0) {
          break;
        }
      }
    }
    return results;
  }

  async function callGeminiJSON(parts, schema, imageParts, opts, deps) {
    opts = opts || {};
    const creds = resolveKeyAndModel(deps);
    const url =
      "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(creds.model) +
      ":generateContent?key=" +
      creds.apiKey;
    const payload = buildGeminiPayload(parts, schema, imageParts);
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 120000;
    let delay = 1000;
    const maxAttempts = opts.noInternalRetry ? 1 : 4;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      if (opts.signal) {
        if (opts.signal.aborted) controller.abort();
        else opts.signal.addEventListener("abort", function () { controller.abort(); }, { once: true });
      }
      let timedOut = false;
      const timeoutId = setTimeout(function () {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        if (!res.ok) throw await buildHttpError(res);
        const data = await res.json();
        const txt =
          data &&
          data.candidates &&
          data.candidates[0] &&
          data.candidates[0].content &&
          data.candidates[0].content.parts &&
          data.candidates[0].content.parts[0] &&
          data.candidates[0].content.parts[0].text;
        if (!txt) throw new Error("AI 回應為空");
        return JSON.parse(txt);
      } catch (err) {
        clearTimeout(timeoutId);
        if (opts.signal && opts.signal.aborted) throw err;
        err = normalizeRequestError(err, timedOut);
        if (opts.noInternalRetry || attempt === maxAttempts - 1 || err.noRetry) throw err;
        const waitTime = err.isRateLimit ? 3000 * Math.pow(2, attempt) : delay;
        await new Promise(function (r) { setTimeout(r, waitTime); });
        if (!err.isRateLimit) delay *= 2;
      } finally {
        clearTimeout(timeoutId);
      }
    }
  }

  async function callGeminiPostsStream(parts, schema, imageParts, opts, deps) {
    opts = opts || {};
    const creds = resolveKeyAndModel(deps);
    const url =
      "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(creds.model) +
      ":streamGenerateContent?alt=sse&key=" +
      creds.apiKey;
    const payload = buildGeminiPayload(parts, schema, imageParts);
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 120000;
    let delay = 1000;
    const maxAttempts = opts.noInternalRetry ? 1 : 4;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      if (opts.signal) {
        if (opts.signal.aborted) controller.abort();
        else opts.signal.addEventListener("abort", function () { controller.abort(); }, { once: true });
      }
      let timedOut = false;
      const timeoutId = setTimeout(function () {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        if (!res.ok) throw await buildHttpError(res);

        if (!res.body || typeof res.body.getReader !== "function") {
          return callGeminiJSON(parts, schema, imageParts, opts, deps);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8", { stream: true });
        let accText = "";
        let emittedCount = 0;
        let buffer = "";
        const collectedPosts = [];

        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop();
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i].trim();
              if (line.startsWith("data:")) {
                const dataStr = line.substring(5).trim();
                if (dataStr === "[DONE]") continue;
                try {
                  const chunkObj = JSON.parse(dataStr);
                  const textPart =
                    chunkObj &&
                    chunkObj.candidates &&
                    chunkObj.candidates[0] &&
                    chunkObj.candidates[0].content &&
                    chunkObj.candidates[0].content.parts &&
                    chunkObj.candidates[0].content.parts[0] &&
                    chunkObj.candidates[0].content.parts[0].text;
                  if (textPart) {
                    accText += textPart;
                    const extracted = extractCompletedArrayObjects(accText, "posts", emittedCount);
                    for (let j = 0; j < extracted.length; j++) {
                      const postObj = extracted[j];
                      collectedPosts.push(postObj);
                      emittedCount++;
                      if (typeof opts.onPost === "function") {
                        opts.onPost(postObj, emittedCount - 1);
                      }
                    }
                  }
                } catch (e) {}
              }
            }
          }
        } finally {
          clearTimeout(timeoutId);
        }

        try {
          return JSON.parse(accText);
        } catch (e) {
          if (collectedPosts.length > 0) return { posts: collectedPosts };
          throw e;
        }
      } catch (err) {
        clearTimeout(timeoutId);
        if (opts.signal && opts.signal.aborted) throw err;
        err = normalizeRequestError(err, timedOut);
        if (opts.noInternalRetry || attempt === maxAttempts - 1 || err.noRetry) throw err;
        const waitTime = err.isRateLimit ? 3000 * Math.pow(2, attempt) : delay;
        await new Promise(function (r) { setTimeout(r, waitTime); });
        if (!err.isRateLimit) delay *= 2;
      } finally {
        clearTimeout(timeoutId);
      }
    }
  }

  XS.geminiClient = {
    redactGenSecret: redactGenSecret,
    classifyGenError: classifyGenError,
    extractCompletedArrayObjects: extractCompletedArrayObjects,
    normalizeRequestError: normalizeRequestError,
    callGeminiJSON: callGeminiJSON,
    callGeminiPostsStream: callGeminiPostsStream,
  };
})(globalThis);
