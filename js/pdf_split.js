(function (global) {
  "use strict";
  const XS = (global.XStudy = global.XStudy || {});

  function stripTocLines(text) {
    return String(text || "")
      .split(/\r?\n/)
      .filter(function (line) {
        const s = line.trim();
        if (!s) return true;
        if (/[\.·…•\-_]{4,}\s*\d+\s*$/.test(s)) return false;
        if (
          /^[§\d\.\-\s]*目錄\s*$/i.test(s) ||
          /^table\s+of\s+contents$/i.test(s)
        ) {
          return false;
        }
        return true;
      })
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function isTocChapter(title, rawText, hasVisualOrScanned) {
    const t = String(title || "")
      .replace(/[\s§\d\.\-_:：]/g, "")
      .toLowerCase();
    if (
      t === "目錄" ||
      t === "目次" ||
      t === "contents" ||
      t === "tableofcontents"
    ) {
      return true;
    }
    const lines = String(rawText || "")
      .replace(/^===\s*\[PAGE\s*\d+\]\s*===\s*$/gm, "")
      .split(/\r?\n/)
      .map(function (l) { return l.trim(); })
      .filter(Boolean);
    if (!lines.length) return false;
    const tocLike = lines.filter(function (l) {
      return (
        /[\.·…•\-_]{3,}\s*\d+\s*$/.test(l) ||
        (/^§[^\n]{1,42}\s+\d{1,3}\s*$/.test(l) && !/[。！？，；,]$/.test(l))
      );
    }).length;
    if (tocLike >= 2 && tocLike / lines.length >= 0.45) return true;
    const cleaned = stripTocLines(rawText)
      .replace(/^===\s*\[PAGE\s*\d+\]\s*===\s*$/gm, "")
      .trim();
    if (!hasVisualOrScanned && lines.length >= 3 && cleaned.length < 35) return true;
    return false;
  }

  function cleanRepeatedPageArtifacts(pages) {
    if (!Array.isArray(pages) || pages.length < 4) return pages;
    const total = pages.length;
    const normEdge = function (x) {
      return String(x || "").replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
    };
    const isEdgeIdx = function (i, len) {
      return i === 0 || (i === 1 && len >= 5) || (len >= 4 && i >= len - Math.min(4, Math.floor(len / 2)));
    };
    const hfCounts = {}, wmCounts = {}, pageEdgeSets = [];
    pages.forEach(function (pg) {
      const ls = (pg.lines || String(pg.text || "").split(/\r?\n/)).map(function (l) { return String(l || "").trim(); }).filter(Boolean);
      const seenHF = new Set(), seenEx = new Set();
      ls.forEach(function (l, i) {
        if (isEdgeIdx(i, ls.length)) {
          const k = normEdge(l);
          if (k.length >= 3 && !seenHF.has(k)) { seenHF.add(k); hfCounts[k] = (hfCounts[k] || 0) + 1; }
        }
        if (l.length >= 4 && l.length <= 40 && !seenEx.has(l)) {
          seenEx.add(l);
          wmCounts[l] = (wmCounts[l] || 0) + 1;
        }
      });
      pageEdgeSets.push(seenHF);
    });
    const edgeThresh = Math.max(3, Math.ceil(total * 0.22));
    const wmThresh = Math.max(5, Math.ceil(total * 0.45));
    const safeKeep = /^(solution|example|strategy|problem|problems|exercises|key ideas?|learning objectives?|說明|證明|範例|例題|習題|問題|答案|註)$/i;
    const isNoiseBody = function (raw) {
      return /^copyright\s+\d{4}/i.test(raw) ||
        /editorial review has deemed|all rights reserved\.\s*may not be copied/i.test(raw) ||
        /\.indd\s+\d+/i.test(raw) ||
        /^臺大出版中心$|^出版中心$/.test(raw) ||
        (total >= 8 && raw.length <= 40 && wmCounts[raw] >= wmThresh && !safeKeep.test(raw));
    };
    return pages.map(function (pg, pIdx) {
      const ls = (pg.lines || String(pg.text || "").split(/\r?\n/)).map(function (l) { return String(l || "").trim(); }).filter(Boolean);
      const filtered = ls.filter(function (l, i) {
        if (!l || isNoiseBody(l)) return false;
        if (isEdgeIdx(i, ls.length) && l.length <= 120 && !safeKeep.test(l)) {
          const k = normEdge(l);
          if (total >= 6 && hfCounts[k] >= edgeThresh) return false;
          if (l.length >= 4) {
            let prev = 0, next = 0;
            for (let j = Math.max(0, pIdx - 4); j < pIdx; j++) if (pageEdgeSets[j].has(k)) prev++;
            for (let j = pIdx + 1; j <= Math.min(total - 1, pIdx + 4); j++) if (pageEdgeSets[j].has(k)) next++;
            if (prev >= 1 && prev + next >= 2) return false;
          }
        }
        return true;
      });
      const newText = filtered.join("\n").trim();
      const origC = String(pg.text || "").replace(/\s+/g, "").length;
      const newC = newText.replace(/\s+/g, "").length;
      return Object.assign({}, pg, {
        lines: filtered,
        text: newText,
        isScanned: !!pg.isScanned || (newC < 25 && origC >= 60),
      });
    });
  }

  function detectAlternatingBilingualPages(pages) {
    if (!Array.isArray(pages) || pages.length < 6) {
      return { detected: false, keepOdd: true, keepCount: pages ? pages.length : 0 };
    }
    const classify = function (text) {
      const s = String(text || "");
      const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
      const latin = (s.match(/[A-Za-z]/g) || []).length;
      const weighted = cjk * 3 + latin;
      if (weighted < 40) return "unknown";
      const cjkRatio = (cjk * 3) / weighted;
      if (latin >= 40 && cjkRatio < 0.15) return "en";
      if (cjk >= 12 && cjkRatio >= 0.45) return "zh";
      return "mixed";
    };
    let validPairs = 0, enFirst = 0, zhFirst = 0;
    for (let i = 0; i + 1 < pages.length; i += 2) {
      const a = classify(pages[i].text);
      const b = classify(pages[i + 1].text);
      if (a === "unknown" || b === "unknown") continue;
      validPairs++;
      if (a === "en" && b === "zh") enFirst++;
      else if (a === "zh" && b === "en") zhFirst++;
    }
    if (validPairs >= 3 && enFirst / validPairs >= 0.65) {
      return { detected: true, keepOdd: true, keepCount: Math.ceil(pages.length / 2) };
    }
    if (validPairs >= 3 && zhFirst / validPairs >= 0.65) {
      return { detected: true, keepOdd: false, keepCount: Math.floor(pages.length / 2) };
    }
    return { detected: false, keepOdd: true, keepCount: pages.length };
  }

  function isLikelyMeasurementOrRefLine(line) {
    const s = String(line || "").trim();
    if (!s) return true;
    if (/^(?:(?:Figure|Fig\.?|Table|Equation|Eq\.?|Sample Problem|Interactive Example|Example|Problem|Checkpoint)\s+[0-9A-Za-z\.\-]*\d|(?:例|習題|性質|定義|定理)\s*[0-9])/i.test(s)) {
      return true;
    }
    if (/^[0-9]{1,2}\.0[0-9]\s+[A-Za-z]/.test(s)) return true;
    if (/^\d+(?:\.\d+)?\s*(?:mL|L|g|kg|mg|ug|µg|mol|mmol|M|mM|atm|torr|Pa|kPa|MPa|mmHg|mm\s*Hg|eV|keV|MeV|J|kJ|cal|kcal|N|kN|m|cm|mm|nm|pm|km|Å|s|ms|min|hr|h|K|°C|°F|V|mV|A|mA|Hz|kHz|MHz|W|kW|%|ppm|ppb|psi|bar|a[0-9₀]|D|C\s*m|g\/cm|kg\/m|m\/s|kJ\/mol|J\/mol|deg|rad)(?:\b|[\s\/\^\d\-]|$)/i.test(s)) {
      return true;
    }
    if (/^\d+(?:\.\d+)?\s*[=<>±×÷+\-]/i.test(s)) return true;
    return false;
  }

  const MAJOR_TIER1_PATTERNS = [
    /^第[一二三四五六七八九十百零壹貳參肆伍陸柒捌玖拾0-9]+[章節回講單元課篇部](?:[\s:：．.\-—]+.{0,60})?$/,
    /^(?:Chapter|Section|Lecture|Unit|Part|Topic|Module)\s*[0-9IVXivx]+(?:[\s:：.\-—]+.{0,70})?$/i,
    /^§\s*.{1,80}$/,
    /^[0-9]{1,2}\.[0-9]{1,2}(?:\.[0-9]{1,2})?\s+[^\d\s].{2,75}$/,
    /^[0-9]{1,2}-[0-9]{1,2}\s+[A-Z][A-Za-z0-9\s,'’\-:()]{2,75}$/,
    /^實驗\s*[一二三四五六七八九十0-9]+[\s:：．.\-—]*.{0,50}$/,
    /^(?:Problems|Exercises|Additional Exercises|ChemWork Problems|Challenge Problems|Discussion Questions|Review\s*&\s*Summary|Summary of Key Questions|Quick Quiz|Key Terms|本節習題|章末習題|綜合習題)\s*$/i,
    /^(目錄|Table of Contents|Contents)[\s:：．.\-—]*.{0,40}$/i,
  ];

  const MAJOR_TIER2_PATTERNS = [
    /^[壹貳參肆伍陸柒捌玖拾][、.．]\s*[^\d\s].{1,55}$/,
    /^[一二三四五六七八九十]+[、.．]\s*[^\d\s].{1,55}$/,
    /^【[^】]{2,40}】$/,
  ];

  const SUB_SECTION_PATTERNS = [
    /^(?:[（(][一二三四五六七八九十0-9]+[）)]|[A-F]\.)\s*[^\s].{1,36}$/,
    /^(?:[（(]?[一二三四五六七八九十0-9]+[）)]?[、.．\s]+)(實驗目的|實驗原理|原理|反應原理|儀器(?:與|及)?藥品|材料與方法|實驗步驟|操作步驟|步驟|結果與討論|結果與分析|問題與討論|注意事項|學習目標|重點整理|小結|總結)(?:[\s:：．.\-—]+.{0,20})?$/,
  ];

  function detectHeadingOnLines(lines) {
    if (!Array.isArray(lines)) return null;
    const cleaned = lines.map(function (l) {
      return String(l || "").replace(/\s+/g, " ").trim();
    });
    const isSubLine = function (line) {
      if (line.length < 2 || line.length > 44 || /[。！？，,；;]$/.test(line)) return false;
      return SUB_SECTION_PATTERNS.some(function (re) { return re.test(line); });
    };
    const mergedLines = cleaned.map(function (line, i) {
      if (/^[0-9]{1,2}\.[0-9]{1,2}(?:\.[0-9]{1,2})?$/.test(line) && i + 1 < cleaned.length) {
        const nextL = cleaned[i + 1];
        if (nextL && nextL.length >= 3 && nextL.length <= 72 && /^[A-Za-z\u4e00-\u9fff]/.test(nextL) && !/[。；;]$/.test(nextL)) {
          return line + " " + nextL;
        }
      }
      return line;
    });
    for (let i = 0; i < mergedLines.length; i++) {
      const line = mergedLines[i];
      if (!line || line.length < 2 || line.length > 88 || isLikelyMeasurementOrRefLine(line)) continue;
      for (let p = 0; p < MAJOR_TIER1_PATTERNS.length; p++) {
        if (MAJOR_TIER1_PATTERNS[p].test(line)) return { type: "major", title: line.slice(0, 64) };
      }
    }
    for (let i = 0; i < cleaned.length; i++) {
      const line = cleaned[i];
      if (!line || line.length < 2 || line.length > 64 || isLikelyMeasurementOrRefLine(line) || isSubLine(line)) continue;
      for (let p = 0; p < MAJOR_TIER2_PATTERNS.length; p++) {
        if (MAJOR_TIER2_PATTERNS[p].test(line)) return { type: "major", title: line.slice(0, 64) };
      }
    }
    for (let i = 0; i < cleaned.length; i++) {
      const line = cleaned[i];
      if (!line || isLikelyMeasurementOrRefLine(line)) continue;
      if (isSubLine(line)) return { type: "sub", title: line.slice(0, 44) };
    }
    return null;
  }

  function splitPageAtMidHeadings(pg) {
    if (!pg || !pg.text) return [pg];
    const rawLines = Array.isArray(pg.lines) ? pg.lines : String(pg.text).split(/\r?\n/);
    const lines = rawLines.map(function (l) { return String(l || "").trim(); });
    if (lines.length < 3) return [pg];
    const splitPoints = [];
    let lastCut = 0;
    for (let i = 1; i < lines.length; i++) {
      const ln = lines[i];
      if (!ln || ln.length < 2 || ln.length > 88 || isLikelyMeasurementOrRefLine(ln)) continue;
      const h = detectHeadingOnLines([ln]);
      if (!h) continue;
      const beforeText = lines.slice(lastCut, i).join("\n").trim();
      const afterText = lines.slice(i).join("\n").trim();
      if (beforeText.length >= 120 && afterText.length >= 120) {
        splitPoints.push(i);
        lastCut = i;
      }
    }
    if (!splitPoints.length) return [pg];
    const segments = [];
    let prev = 0;
    for (let s = 0; s < splitPoints.length; s++) {
      const cut = splitPoints[s];
      const segLines = lines.slice(prev, cut).filter(Boolean);
      const segText = segLines.join("\n").trim();
      if (segText) {
        segments.push({
          pageNum: pg.pageNum,
          text: segText,
          lines: segLines,
          hasVisual: !!pg.hasVisual,
          isScanned: !!pg.isScanned,
        });
      }
      prev = cut;
    }
    const tailLines = lines.slice(prev).filter(Boolean);
    const tailText = tailLines.join("\n").trim();
    if (tailText) {
      segments.push({
        pageNum: pg.pageNum,
        text: tailText,
        lines: tailLines,
        hasVisual: !!pg.hasVisual,
        isScanned: !!pg.isScanned,
      });
    }
    return segments.length > 1 ? segments : [pg];
  }

  function detectEditorialPageLabels(pages, pdfPageLabels) {
    const pageList = Array.isArray(pages) ? pages : [];
    const total = pageList.length;
    if (Array.isArray(pdfPageLabels) && pdfPageLabels.length > 0 && (total === 0 || pdfPageLabels.length === total)) {
      const isTrivial = pdfPageLabels.every(function (lbl, i) {
        return String(lbl || "").trim() === String(i + 1);
      });
      if (!isTrivial) {
        const labels = {};
        let hasAny = false;
        pdfPageLabels.forEach(function (lbl, i) {
          const v = String(lbl || "").trim();
          if (v) {
            labels[String(i + 1)] = v;
            hasAny = true;
          }
        });
        if (hasAny) return { source: "pdf-labels", labels: labels };
      }
    }
    const offsetCounts = Object.create(null);
    let candidateCount = 0;
    const edgeRe = /^(?:(?:page|p\.?)\s*|\-\s*)?(\d{1,4})(?:\s*\-)?$/i;
    pageList.forEach(function (pg, idx) {
      const pNum = parseInt(pg && pg.pageNum, 10) || (idx + 1);
      const rawLines = Array.isArray(pg && pg.lines)
        ? pg.lines
        : String((pg && pg.text) || "").split(/\r?\n/);
      const nonEmpty = rawLines.map(function (l) { return String(l || "").trim(); }).filter(Boolean);
      if (!nonEmpty.length) return;
      const edgeLines = nonEmpty.slice(0, 2).concat(nonEmpty.slice(-2));
      for (let i = 0; i < edgeLines.length; i++) {
        const m = edgeLines[i].match(edgeRe);
        if (!m) continue;
        const printed = parseInt(m[1], 10);
        if (isNaN(printed) || printed <= 0) continue;
        const offset = printed - pNum;
        offsetCounts[offset] = (offsetCounts[offset] || 0) + 1;
        candidateCount++;
        break;
      }
    });
    if (candidateCount < 3) return null;
    let bestOffset = null;
    let bestHits = 0;
    Object.keys(offsetCounts).forEach(function (k) {
      const hits = offsetCounts[k];
      if (hits > bestHits) {
        bestHits = hits;
        bestOffset = parseInt(k, 10);
      }
    });
    if (bestOffset !== null && bestHits >= 3 && (bestHits / candidateCount) >= 0.6) {
      return { source: "printed-offset", offset: bestOffset };
    }
    return null;
  }

  function resolveBookPageLabel(book, pdfPage) {
    const pNum = parseInt(pdfPage, 10);
    if (!book || isNaN(pNum) || pNum <= 0) return "";
    if (typeof book.pageOffset === "number" && !isNaN(book.pageOffset)) {
      const val = pNum + book.pageOffset;
      return val >= 1 ? String(val) : "";
    }
    if (book.pageLabels && typeof book.pageLabels === "object" && book.pageLabels[String(pNum)]) {
      return String(book.pageLabels[String(pNum)]).trim();
    }
    if (typeof book.detectedPageOffset === "number" && !isNaN(book.detectedPageOffset)) {
      const dVal = pNum + book.detectedPageOffset;
      return dVal >= 1 ? String(dVal) : "";
    }
    return "";
  }

  function formatBookPage(book, pdfPage) {
    const lbl = resolveBookPageLabel(book, pdfPage);
    return lbl ? ("p." + lbl) : "";
  }

  function buildBookFigureIndex(pages, pageImages) {
    const idxMap = Object.create(null);
    const bestScore = Object.create(null);
    const pageList = Array.isArray(pages) ? pages : [];
    const hasImgMap = pageImages && typeof pageImages === "object";
    const leadCaptionRe = /^(?:Figure|Fig\.?|Scheme|Chart|圖)\s*([0-9]+(?:[\.\-–—][0-9A-Za-z]+)?[A-Za-z]?)\b|^(?:Table|Tab\.?|表)\s*([0-9]+(?:[\.\-–—][0-9A-Za-z]+)?[A-Za-z]?)\b/i;
    const inlineFigRe = /(Figure|Fig\.?|Scheme|Chart|圖|Table|Tab\.?|表)\s*([0-9]+(?:[\.\-–—][0-9A-Za-z]+)?[A-Za-z]?)\b/gi;
    const refPrefixRe = /(?:see|refer\s+to|shown\s+in|as\s+in|cf\.?|詳見|見|參考|參見|如)\s*$/i;

    const record = function (kind, rawNum, pNum, score) {
      const normNum = String(rawNum || "").toLowerCase().replace(/[–—]/g, "-");
      if (!normNum) return;
      const key = (kind === "table" ? "table:" : "fig:") + normNum;
      if (bestScore[key] === undefined || score > bestScore[key]) {
        if (bestScore[key] === undefined && Object.keys(idxMap).length >= 200) return;
        bestScore[key] = score;
        idxMap[key] = pNum;
      }
    };

    for (let i = 0; i < pageList.length; i++) {
      const pg = pageList[i];
      if (!pg) continue;
      const pNum = parseInt(pg.pageNum, 10) || (i + 1);
      if (hasImgMap) {
        if (!(pageImages[pNum] || pageImages[String(pNum)])) continue;
      } else if (!pg.hasVisual) {
        continue;
      }
      const lines = Array.isArray(pg.lines) ? pg.lines : String(pg.text || "").split(/\r?\n/);
      for (let li = 0; li < lines.length; li++) {
        const line = String(lines[li] || "").trim();
        if (!line) continue;
        const lm = line.match(leadCaptionRe);
        if (lm) {
          if (lm[1]) record("fig", lm[1], pNum, 10);
          else if (lm[2]) record("table", lm[2], pNum, 10);
          continue;
        }
        inlineFigRe.lastIndex = 0;
        let m;
        while ((m = inlineFigRe.exec(line)) !== null) {
          const prefix = line.slice(Math.max(0, m.index - 16), m.index);
          if (refPrefixRe.test(prefix)) continue;
          const isTbl = /^(?:Table|Tab\.?|表)/i.test(m[1]);
          record(isTbl ? "table" : "fig", m[2], pNum, 3);
        }
      }
    }
    return idxMap;
  }

  function _reverseEditorialPageToPdf(book, edNum) {
    if (!book || isNaN(edNum) || edNum <= 0) return -1;
    if (typeof book.pageOffset === "number" && !isNaN(book.pageOffset)) {
      const p = edNum - book.pageOffset;
      return p >= 1 ? p : -1;
    }
    if (book.pageLabels && typeof book.pageLabels === "object") {
      const targetStr = String(edNum);
      const keys = Object.keys(book.pageLabels);
      for (let i = 0; i < keys.length; i++) {
        if (String(book.pageLabels[keys[i]]).trim() === targetStr) {
          const p = parseInt(keys[i], 10);
          if (!isNaN(p) && p >= 1) return p;
        }
      }
    }
    if (typeof book.detectedPageOffset === "number" && !isNaN(book.detectedPageOffset)) {
      const p = edNum - book.detectedPageOffset;
      return p >= 1 ? p : -1;
    }
    return edNum;
  }

  function extractCrossChapterRefPages(rawText, ownPageSet, book) {
    const txt = String(rawText || "");
    if (!txt || !book) return [];
    const own = ownPageSet instanceof Set ? ownPageSet : new Set(Array.isArray(ownPageSet) ? ownPageSet.map(Number) : []);
    const hits = [];
    const addPage = function (p) {
      const n = parseInt(p, 10);
      if (isNaN(n) || n <= 0 || own.has(n) || hits.indexOf(n) !== -1) return;
      hits.push(n);
    };

    if (book.figureIndex && typeof book.figureIndex === "object") {
      const figRe = /(Figure|Fig\.?|Scheme|Chart|圖|Table|Tab\.?|表)\s*([0-9]+(?:[\.\-–—][0-9A-Za-z]+)?[A-Za-z]?)\b/gi;
      let m;
      while ((m = figRe.exec(txt)) !== null) {
        const isTbl = /^(?:Table|Tab\.?|表)/i.test(m[1]);
        const normNum = String(m[2] || "").toLowerCase().replace(/[–—]/g, "-");
        const key = (isTbl ? "table:" : "fig:") + normNum;
        if (book.figureIndex[key]) addPage(book.figureIndex[key]);
      }
    }

    const pageRefRe = /(?:詳見|見|參考|參見|see|refer\s+to|cf\.?)\s*(?:[^。\r\n]{0,18}?)(?:p\.?|pp\.?|page|第)\s*(\d{1,4})/gi;
    let pm;
    while ((pm = pageRefRe.exec(txt)) !== null) {
      const edNum = parseInt(pm[1], 10);
      if (!isNaN(edNum) && edNum > 0) {
        const pdfP = _reverseEditorialPageToPdf(book, edNum);
        if (pdfP > 0) addPage(pdfP);
      }
    }

    hits.sort(function (a, b) { return a - b; });
    return hits.slice(0, 4);
  }

  function formatBookPageRange(book, startP, endP) {
    const s = resolveBookPageLabel(book, startP);
    const e = resolveBookPageLabel(book, endP !== undefined && endP !== null ? endP : startP);
    if (!s || !e) return "";
    return s === e ? ("p." + s) : ("p." + s + "-" + e);
  }

  function splitPageByEmptyLines(pg, targetChars, maxChars) {
    if (!pg || !pg.text || pg.text.length <= maxChars) return [pg];
    const lines = pg.lines || pg.text.split(/\r?\n/);
    const chunks = [];
    let curLines = [], curLen = 0;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      curLines.push(ln);
      curLen += ln.length + 1;
      const trimmed = ln.trim();
      const isEmpty = trimmed === "";
      const isSentenceEnd = /[。！？\.?!]$/.test(trimmed);
      if ((isEmpty || isSentenceEnd) && curLen >= targetChars) {
        chunks.push(curLines.join("\n").trim());
        curLines = [];
        curLen = 0;
      } else if (curLen >= maxChars && curLines.length > 1) {
        chunks.push(curLines.join("\n").trim());
        curLines = [];
        curLen = 0;
      }
    }
    if (curLines.length > 0) {
      const remaining = curLines.join("\n").trim();
      if (remaining) {
        if (chunks.length > 0 && remaining.length < 280 && chunks[chunks.length - 1].length + remaining.length <= maxChars * 1.25) {
          chunks[chunks.length - 1] += "\n\n" + remaining;
        } else {
          chunks.push(remaining);
        }
      }
    }
    if (chunks.length <= 1) return [pg];
    return chunks.map(function (cText) {
      return {
        pageNum: pg.pageNum,
        text: cText,
        lines: cText.split(/\r?\n/),
        hasVisual: !!pg.hasVisual,
        isScanned: !!pg.isScanned,
      };
    });
  }

  function detectChaptersFromPages(pages, outlineItems, granularity) {
    if (!Array.isArray(pages) || !pages.length) return [];
    let cleanedPages = cleanRepeatedPageArtifacts(pages);
    const gran = parseInt(granularity || 2, 10);
    const targetMap = { 1: 600, 2: 1400, 3: 2400, 4: 3800, 5: Infinity };
    const minSubMap = { 1: 0, 2: 450, 3: 900, 4: 1600, 5: Infinity };
    const targetChars = targetMap[gran] !== undefined ? targetMap[gran] : 1400;
    const minSubChars = minSubMap[gran] !== undefined ? minSubMap[gran] : 450;
    const maxChars = gran < 5 ? Math.round(targetChars * 1.45) : Infinity;

    if (gran < 5) {
      const expandedMid = [];
      cleanedPages.forEach(function (pg) {
        const parts = splitPageAtMidHeadings(pg);
        for (let i = 0; i < parts.length; i++) expandedMid.push(parts[i]);
      });
      cleanedPages = expandedMid;
    }

    const pageNumToIdx = {};
    cleanedPages.forEach(function (pg, idx) {
      if (pageNumToIdx[pg.pageNum] === undefined) pageNumToIdx[pg.pageNum] = idx;
    });

    const rawMajorStarts = {};
    if (Array.isArray(outlineItems) && outlineItems.length > 0) {
      outlineItems.forEach(function (item) {
        const pn = parseInt(item.pageNum, 10);
        let mappedIdx = pageNumToIdx[pn];
        if (mappedIdx === undefined && !isNaN(pn)) {
          mappedIdx = cleanedPages.findIndex(function (pg) { return pg.pageNum >= pn; });
        }
        if (mappedIdx !== undefined && mappedIdx >= 0 && mappedIdx < cleanedPages.length && !rawMajorStarts[mappedIdx]) {
          rawMajorStarts[mappedIdx] = { title: String(item.title || "").trim().slice(0, 60), type: "major" };
        }
      });
    }

    let _lastMajorNorm = "";
    cleanedPages.forEach(function (pg, idx) {
      const lines = pg.lines || pg.text.split(/\r?\n/);
      const heading = detectHeadingOnLines(lines);
      if (heading && heading.type === "major" && !rawMajorStarts[idx]) {
        const hNorm = String(heading.title || "").replace(/[\s\.．:：\-—]/g, "").toLowerCase();
        if (hNorm && hNorm === _lastMajorNorm) return;
        _lastMajorNorm = hNorm;
        rawMajorStarts[idx] = { title: heading.title, type: "major" };
      }
    });

    if (!rawMajorStarts[0]) {
      const firstLine = ((cleanedPages[0] && cleanedPages[0].lines && cleanedPages[0].lines[0]) || "").trim().slice(0, 32);
      rawMajorStarts[0] = { title: firstLine ? "Ch.1 " + firstLine : "Ch.1 導論與核心概念", type: "major" };
    }

    const sortedIdxs = Object.keys(rawMajorStarts).map(Number).sort(function (a, b) { return a - b; });
    const majorSegments = [];
    for (let i = 0; i < sortedIdxs.length; i++) {
      const startI = sortedIdxs[i];
      const endI = i + 1 < sortedIdxs.length ? sortedIdxs[i + 1] - 1 : cleanedPages.length - 1;
      if (startI <= endI) {
        majorSegments.push({ title: rawMajorStarts[startI].title, startIdx: startI, endIdx: endI, type: rawMajorStarts[startI].type });
      }
    }
    if (!majorSegments.length) {
      majorSegments.push({ title: "導論與教材內容", startIdx: 0, endIdx: cleanedPages.length - 1, type: "major" });
    }

    const refinedChapters = [];
    majorSegments.forEach(function (seg) {
      const slice = cleanedPages.slice(seg.startIdx, seg.endIdx + 1);
      if (!slice.length) return;
      let expandedPages = [];
      slice.forEach(function (pg) {
        if (gran < 5 && pg.text.length > maxChars) {
          expandedPages = expandedPages.concat(splitPageByEmptyLines(pg, targetChars, maxChars));
        } else {
          expandedPages.push(pg);
        }
      });

      const subSlices = [];
      let curPages = [], curChars = 0, curTitle = seg.title;
      expandedPages.forEach(function (pg) {
        const lines = pg.lines || pg.text.split(/\r?\n/);
        const heading = gran < 5 ? detectHeadingOnLines(lines) : null;
        const isSub = heading !== null && heading.type === "sub";
        const effLen = pg.isScanned ? Math.max(pg.text.length, 450) : pg.text.length;
        const shouldSplitBySub = isSub && curChars >= minSubChars && curPages.length > 0;
        const shouldSplitBySizeBefore = gran < 5 && curPages.length > 0 && curChars >= minSubChars && curChars + effLen > maxChars;

        if (shouldSplitBySub) {
          subSlices.push({ title: curTitle, pages: curPages });
          curPages = []; curChars = 0;
          curTitle = seg.title + " - " + heading.title;
        } else if (shouldSplitBySizeBefore) {
          subSlices.push({ title: curTitle, pages: curPages });
          curPages = []; curChars = 0;
        } else if (isSub && curPages.length === 0) {
          curTitle = seg.title + " - " + heading.title;
        }
        curPages.push(pg);
        curChars += effLen;
        if (gran < 5 && curChars >= maxChars) {
          subSlices.push({ title: curTitle, pages: curPages });
          curPages = []; curChars = 0;
        }
      });
      if (curPages.length > 0) subSlices.push({ title: curTitle, pages: curPages });

      const titleCounts = {};
      subSlices.forEach(function (sub) { titleCounts[sub.title] = (titleCounts[sub.title] || 0) + 1; });
      const titleOccur = {};
      subSlices.forEach(function (sub) {
        let title = sub.title;
        if (titleCounts[sub.title] > 1) {
          const idx = (titleOccur[sub.title] || 0) + 1;
          titleOccur[sub.title] = idx;
          title = sub.title + " (" + idx + ")";
        }
        const startP = sub.pages[0].pageNum;
        const endP = sub.pages[sub.pages.length - 1].pageNum;
        const sliceText = sub.pages.map(function (p) { return "=== [PAGE " + p.pageNum + "] ===\n" + p.text; }).join("\n\n").trim();
        const visualPages = sub.pages.filter(function (pg) { return pg.hasVisual && !pg.isScanned; }).map(function (pg) { return pg.pageNum; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
        const scannedPages = sub.pages.filter(function (pg) { return pg.isScanned; }).map(function (pg) { return pg.pageNum; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
        const hasVisualOrScanned = visualPages.length > 0 || scannedPages.length > 0;
        if (!isTocChapter(title, sliceText, hasVisualOrScanned)) {
          refinedChapters.push({ title: title, startPage: startP, endPage: endP, rawText: sliceText, charCount: sliceText.length, visualPages: visualPages, scannedPages: scannedPages });
        }
      });
    });
    return refinedChapters;
  }

  function splitPagesIntoExactChapters(pages, targetCount) {
    if (!Array.isArray(pages) || !pages.length) return [];
    const cleaned = cleanRepeatedPageArtifacts(pages);
    const totalPages = cleaned.length;
    const count = Math.max(1, Math.min(totalPages, parseInt(targetCount, 10) || 1));
    const totalChars = cleaned.reduce(function (acc, pg) {
      return acc + Math.max(1, (pg && pg.text ? pg.text.length : 0));
    }, 0);
    const targetPerCh = totalChars / count;
    const result = [];
    let cursor = 0;
    for (let c = 0; c < count; c++) {
      let endIdx = cursor;
      const maxEnd = totalPages - (count - c);
      if (c === count - 1) {
        endIdx = totalPages - 1;
      } else {
        let accChars = Math.max(1, (cleaned[cursor] && cleaned[cursor].text ? cleaned[cursor].text.length : 0));
        while (endIdx < maxEnd && accChars < targetPerCh) {
          const nextChars = Math.max(1, (cleaned[endIdx + 1] && cleaned[endIdx + 1].text ? cleaned[endIdx + 1].text.length : 0));
          if (Math.abs(accChars + nextChars - targetPerCh) <= Math.abs(accChars - targetPerCh)) {
            endIdx++;
            accChars += nextChars;
          } else {
            break;
          }
        }
      }
      const slice = cleaned.slice(cursor, endIdx + 1);
      const startP = slice[0].pageNum || cursor + 1;
      const endP = slice[slice.length - 1].pageNum || endIdx + 1;
      const sliceText = slice
        .map(function (p) {
          return "=== [PAGE " + (p.pageNum || 1) + "] ===\n" + (p.text || "");
        })
        .join("\n\n")
        .trim();
      const visualPages = slice
        .filter(function (pg) { return pg.hasVisual && !pg.isScanned; })
        .map(function (pg) { return pg.pageNum; })
        .filter(function (v, i, a) { return a.indexOf(v) === i; });
      const scannedPages = slice
        .filter(function (pg) { return pg.isScanned; })
        .map(function (pg) { return pg.pageNum; })
        .filter(function (v, i, a) { return a.indexOf(v) === i; });
      let title = "第 " + (c + 1) + " 章（P." + startP + (endP > startP ? "-" + endP : "") + "）";
      if (slice[0] && Array.isArray(slice[0].lines)) {
        const firstLine = slice[0].lines.find(function (ln) {
          const s = ln ? String(ln).trim() : "";
          return s.length >= 2 && s.length <= 42 && !/^\d+$/.test(s);
        });
        if (firstLine) title = String(firstLine).trim().replace(/^#+\s*/, "");
      }
      result.push({
        title: title,
        startPage: startP,
        endPage: endP,
        rawText: sliceText,
        charCount: sliceText.length,
        visualPages: visualPages,
        scannedPages: scannedPages,
      });
      cursor = endIdx + 1;
    }
    return result;
  }

  function buildPerPageDigestForAiSplit(pageEntries) {
    const totalPages = pageEntries.length;
    const perPageBudget = Math.max(100, Math.min(380, Math.floor(22000 / Math.max(1, totalPages))));
    return pageEntries.map(function (pg) {
      const raw = String(pg.text || "").trim();
      const lines = raw.split(/\r?\n/).map(function (ln) { return ln.trim(); }).filter(Boolean);
      const heading = (lines.find(function (ln) { return ln.length >= 2 && ln.length <= 48 && !/^\d+$/.test(ln); }) || "").slice(0, 48);
      const snippet = raw.replace(/\s+/g, " ").trim().slice(0, perPageBudget);
      return "[PAGE " + pg.pageNum + "] (" + raw.length + "字" + (pg.isScanned ? ",掃描頁" : "") + ")" +
        (heading ? " 標題候選:「" + heading + "」" : "") +
        " | 摘要: " + (snippet || "(純圖／掃描頁)");
    }).join("\n");
  }

  function validateAndBuildAiSplitChapters(aiChapters, pageEntries, cleanTitleFn) {
    if (!Array.isArray(aiChapters) || aiChapters.length === 0) {
      throw new Error("AI 回傳空章節陣列");
    }
    const firstP = pageEntries[0].pageNum;
    const lastP = pageEntries[pageEntries.length - 1].pageNum;
    let prevSp = -Infinity;
    let prevEp = -Infinity;
    let prevEndIdx = -1;
    let totalGapPages = 0;
    const ranges = [];

    for (let k = 0; k < aiChapters.length; k++) {
      const item = aiChapters[k] || {};
      const sp = parseInt(item.startPage, 10);
      const ep = parseInt(item.endPage, 10);
      if (isNaN(sp) || isNaN(ep) || sp > ep) {
        throw new Error("AI 回傳無效頁碼區間");
      }
      if (k > 0 && (sp < prevEp || (sp === prevSp && ep === prevEp))) {
        throw new Error("AI 回傳頁碼重疊或反轉");
      }
      const isSharedBoundary = k > 0 && sp === prevEp;
      if (sp > lastP || ep < firstP) {
        throw new Error("AI 回傳頁碼超出全書範圍");
      }

      let sIdx = pageEntries.findIndex(function (pg) { return pg.pageNum >= sp; });
      if (sIdx === -1) throw new Error("AI 起始頁無法對應原文");
      if (k === 0) {
        totalGapPages += sIdx;
        if (sIdx > 1) throw new Error("AI 遺漏開頭頁面");
        sIdx = 0;
      } else if (isSharedBoundary) {
        sIdx = prevEndIdx;
      } else {
        const gap = sIdx - prevEndIdx - 1;
        if (gap > 1) throw new Error("AI 遺漏中間頁面");
        totalGapPages += Math.max(0, gap);
        sIdx = prevEndIdx + 1;
      }

      let eIdx = -1;
      for (let i = pageEntries.length - 1; i >= sIdx; i--) {
        if (pageEntries[i].pageNum <= ep) {
          eIdx = i;
          break;
        }
      }
      if (eIdx === -1 || eIdx < sIdx) {
        throw new Error("AI 結束頁無法對應原文");
      }
      if (k === aiChapters.length - 1) {
        const tailGap = pageEntries.length - 1 - eIdx;
        if (tailGap > 1) throw new Error("AI 遺漏結尾頁面");
        totalGapPages += tailGap;
        eIdx = pageEntries.length - 1;
      }
      if (totalGapPages > 2) {
        throw new Error("AI 遺漏頁數過多");
      }
      prevSp = sp;
      prevEp = ep;
      prevEndIdx = eIdx;
      ranges.push({ sIdx: sIdx, eIdx: eIdx, rawTitle: String(item.title || "").trim() });
    }

    const titleCleaner = typeof cleanTitleFn === "function"
      ? cleanTitleFn
      : function (rt, raw, k) {
          return XS.prompts && typeof XS.prompts.cleanAiChapterTitle === "function"
            ? XS.prompts.cleanAiChapterTitle(rt, raw, k, deriveFallbackTitle)
            : (rt || ("第 " + (k + 1) + " 章"));
        };

    return ranges.map(function (r, k) {
      const slice = pageEntries.slice(r.sIdx, r.eIdx + 1);
      const rawText = slice.map(function (pg) {
        return "=== [PAGE " + pg.pageNum + "] ===\n" + pg.text;
      }).join("\n\n").trim();
      return {
        title: titleCleaner(r.rawTitle, rawText, k),
        startPage: slice[0].pageNum,
        endPage: slice[slice.length - 1].pageNum,
        rawText: rawText,
        visualPages: slice.filter(function (pg) { return pg.hasVisual && !pg.isScanned; }).map(function (pg) { return pg.pageNum; }),
        scannedPages: slice.filter(function (pg) { return pg.isScanned; }).map(function (pg) { return pg.pageNum; }),
      };
    });
  }

  function parseLosslessPagesFromChapters(selectedItems) {
    const pageMap = {};
    const orderedKeys = [];
    const ensureEntry = function (pgNum) {
      if (!pageMap[pgNum]) {
        pageMap[pgNum] = { pageNum: pgNum, texts: [], isScanned: false, hasVisual: false };
        orderedKeys.push(pgNum);
      }
      return pageMap[pgNum];
    };
    selectedItems.forEach(function (item) {
      const chMeta = item.chMeta || {};
      const cache = item.cache || {};
      const raw = String(cache.rawText || "");
      const scannedSet = new Set(Array.isArray(chMeta.scannedPages) ? chMeta.scannedPages.map(Number) : []);
      const visualSet = new Set(Array.isArray(chMeta.visualPages) ? chMeta.visualPages.map(Number) : []);
      const markerRe = /^===\s*\[PAGE\s+(\d+)\]\s*===\s*$/gm;
      const matches = [];
      let m;
      while ((m = markerRe.exec(raw)) !== null) {
        matches.push({ pageNum: parseInt(m[1], 10), start: m.index, end: markerRe.lastIndex });
      }
      if (matches.length > 0) {
        for (let i = 0; i < matches.length; i++) {
          const cur = matches[i];
          const nextStart = i + 1 < matches.length ? matches[i + 1].start : raw.length;
          const body = raw.slice(cur.end, nextStart).trim();
          const entry = ensureEntry(cur.pageNum);
          if (body && entry.texts.indexOf(body) === -1) entry.texts.push(body);
          if (scannedSet.has(cur.pageNum)) entry.isScanned = true;
          if (visualSet.has(cur.pageNum)) entry.hasVisual = true;
        }
      } else if (raw.trim()) {
        const sp = parseInt(chMeta.startPage, 10) || 1;
        const entry = ensureEntry(sp);
        if (entry.texts.indexOf(raw.trim()) === -1) entry.texts.push(raw.trim());
      }
      if (cache.pageImages) {
        Object.keys(cache.pageImages).forEach(function (pgStr) {
          const pn = parseInt(pgStr, 10);
          if (!isNaN(pn)) {
            const entry = ensureEntry(pn);
            entry.hasVisual = true;
            if (scannedSet.has(pn)) entry.isScanned = true;
          }
        });
      }
    });
    orderedKeys.sort(function (a, b) { return a - b; });
    return orderedKeys.map(function (pn) {
      const e = pageMap[pn];
      const text = e.texts.join("\n\n").trim();
      const isScanned = e.isScanned || (text.replace(/\s+/g, "").length < 60 && e.hasVisual);
      return { pageNum: pn, text: text, isScanned: isScanned, hasVisual: e.hasVisual };
    });
  }

  function partitionPagesBalanced(pageEntries, targetY) {
    const n = pageEntries.length;
    if (n === 0 || targetY <= 0) return [];
    const k = Math.min(targetY, n);
    const weights = pageEntries.map(function (pg) { return Math.max(200, pg.text.length || 450); });
    const totalW = weights.reduce(function (a, b) { return a + b; }, 0);
    const groups = [];
    let curStart = 0, cumBefore = 0;
    for (let g = 0; g < k; g++) {
      if (g === k - 1) { groups.push(pageEntries.slice(curStart)); break; }
      const targetCum = (totalW * (g + 1)) / k;
      const maxEnd = n - (k - g);
      let bestEnd = curStart, acc = cumBefore;
      for (let i = curStart; i <= maxEnd; i++) {
        acc += weights[i];
        bestEnd = i;
        if (acc >= targetCum) break;
      }
      groups.push(pageEntries.slice(curStart, bestEnd + 1));
      cumBefore = acc;
      curStart = bestEnd + 1;
    }
    return groups;
  }

  function splitPagesIntoSubChunks(pageEntries, targetY) {
    const segments = [];
    pageEntries.forEach(function (pg) {
      const lines = pg.text.split(/\r?\n/);
      let buf = [];
      lines.forEach(function (ln) {
        buf.push(ln);
        const t = ln.trim();
        if (t === "" || /[。！？\.?!]$/.test(t)) {
          const joined = buf.join("\n").trim();
          if (joined) segments.push({ pageNum: pg.pageNum, text: joined });
          buf = [];
        }
      });
      if (buf.length) {
        const joined = buf.join("\n").trim();
        if (joined) segments.push({ pageNum: pg.pageNum, text: joined });
      }
      if (!pg.text.trim()) segments.push({ pageNum: pg.pageNum, text: "" });
    });
    if (segments.length < targetY) {
      const fullText = pageEntries.map(function (pg) { return pg.text; }).join("\n\n").trim();
      const firstP = pageEntries[0] ? pageEntries[0].pageNum : 1;
      const lastP = pageEntries[pageEntries.length - 1] ? pageEntries[pageEntries.length - 1].pageNum : firstP;
      const chunks = [];
      const step = Math.max(1, Math.ceil(fullText.length / targetY));
      for (let i = 0; i < targetY; i++) {
        const part = fullText.slice(i * step, i === targetY - 1 ? fullText.length : (i + 1) * step).trim();
        chunks.push({ startPage: firstP, endPage: lastP, rawText: "=== [PAGE " + firstP + "] ===\n" + part });
      }
      return chunks;
    }
    const weights = segments.map(function (s) { return Math.max(30, s.text.length); });
    const totalW = weights.reduce(function (a, b) { return a + b; }, 0);
    const out = [];
    let cur = 0, cum = 0;
    for (let g = 0; g < targetY; g++) {
      const endLimit = segments.length - (targetY - g);
      let endIdx = g === targetY - 1 ? segments.length - 1 : cur;
      if (g < targetY - 1) {
        const goal = (totalW * (g + 1)) / targetY;
        let acc = cum;
        for (let i = cur; i <= endLimit; i++) {
          acc += weights[i];
          endIdx = i;
          if (acc >= goal) break;
        }
        cum = acc;
      }
      const slice = segments.slice(cur, endIdx + 1);
      const startP = slice[0].pageNum;
      const endP = slice[slice.length - 1].pageNum;
      const byPage = [];
      slice.forEach(function (s) {
        if (!byPage.length || byPage[byPage.length - 1].pageNum !== s.pageNum) {
          byPage.push({ pageNum: s.pageNum, parts: [s.text] });
        } else {
          byPage[byPage.length - 1].parts.push(s.text);
        }
      });
      const rawText = byPage.map(function (bp) {
        return "=== [PAGE " + bp.pageNum + "] ===\n" + bp.parts.join("\n").trim();
      }).join("\n\n").trim();
      out.push({ startPage: startP, endPage: Math.max(startP, endP), rawText: rawText });
      cur = endIdx + 1;
    }
    return out;
  }

  function deriveFallbackTitle(rawText, fallbackIdx) {
    const lines = String(rawText || "")
      .replace(/^===\s*\[PAGE\s*\d+\]\s*===\s*$/gm, "")
      .split(/\r?\n/)
      .map(function (l) { return l.trim(); })
      .filter(function (l) { return l.length >= 4; });
    if (lines.length > 0) {
      const h = detectHeadingOnLines(lines.slice(0, 12));
      if (h && h.title) return h.title.slice(0, 48);
      return lines[0].slice(0, 36);
    }
    return "重切分章節 " + (fallbackIdx + 1);
  }

  const SPLIT_HABITS_LS_KEY = "xstudy_split_habits_v1";

  function loadSplitHabitHistory() {
    try {
      if (typeof localStorage === "undefined") return [];
      const raw = localStorage.getItem(SPLIT_HABITS_LS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function loadSplitHabits() {
    return loadSplitHabitHistory();
  }

  function mergeSplitHabits(localList, remoteList, limit) {
    const maxItems = Math.max(1, parseInt(limit, 10) || 40);
    const localArr = Array.isArray(localList) ? localList : [];
    const remoteArr = Array.isArray(remoteList) ? remoteList : [];
    const combined = localArr.concat(remoteArr);
    const seen = new Set();
    const out = [];

    for (let i = 0; i < combined.length; i++) {
      const h = combined[i];
      if (!h || typeof h !== "object") continue;
      const tpRaw = Number(h.totalPages);
      const tcRaw = Number(h.targetChapters);
      if (!Number.isInteger(tpRaw) || tpRaw <= 0) continue;
      if (!Number.isInteger(tcRaw) || tcRaw <= 0) continue;
      const ts = Number(h.ts) || 0;
      const bookTitle = String(h.bookTitle || "").slice(0, 60);
      const dedupKey = ts + "|" + bookTitle.slice(0, 40) + "|" + tpRaw + "|" + tcRaw;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      const totalChars = Math.max(0, Math.round(Number(h.totalChars) || 0));
      out.push({
        ts: ts,
        source: h.source === "resplit" ? "resplit" : (h.source === "book" ? "book" : "upload"),
        totalPages: tpRaw,
        totalChars: totalChars,
        targetChapters: tcRaw,
        avgPagesPerCh: Number(h.avgPagesPerCh) > 0
          ? Math.round(Number(h.avgPagesPerCh) * 10) / 10
          : Math.round((tpRaw / tcRaw) * 10) / 10,
        avgCharsPerCh: Number(h.avgCharsPerCh) > 0
          ? Math.round(Number(h.avgCharsPerCh))
          : Math.round(totalChars / tcRaw),
        bookTitle: bookTitle,
      });
    }

    out.sort(function (a, b) {
      return (b.ts || 0) - (a.ts || 0);
    });
    return out.slice(0, maxItems);
  }

  function saveSplitHabits(list) {
    const clean = mergeSplitHabits([], list, 40);
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(SPLIT_HABITS_LS_KEY, JSON.stringify(clean));
      }
    } catch (e) {}
    return clean;
  }

  function recordSplitHabit(entry) {
    if (!entry) return null;
    const totalPages = Math.max(1, parseInt(entry.totalPages, 10) || 1);
    const totalChars = Math.max(0, parseInt(entry.totalChars, 10) || 0);
    const targetChapters = Math.max(1, parseInt(entry.targetChapters, 10) || 1);
    const rec = {
      ts: Date.now(),
      source: entry.source === "resplit" ? "resplit" : "upload",
      totalPages: totalPages,
      totalChars: totalChars,
      targetChapters: targetChapters,
      avgPagesPerCh: Math.round((totalPages / targetChapters) * 10) / 10,
      avgCharsPerCh: Math.round(totalChars / targetChapters),
      bookTitle: String(entry.bookTitle || "").slice(0, 48),
    };
    try {
      if (typeof localStorage !== "undefined") {
        const list = loadSplitHabitHistory();
        list.push(rec);
        const trimmed = list.slice(-40);
        localStorage.setItem(SPLIT_HABITS_LS_KEY, JSON.stringify(trimmed));
      }
    } catch (e) {}
    return rec;
  }

  function _medianNum(nums) {
    if (!Array.isArray(nums) || !nums.length) return 0;
    const s = nums.slice().sort(function (a, b) { return a - b; });
    const mid = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[mid] : Math.round(((s[mid - 1] + s[mid]) / 2) * 10) / 10;
  }

  function collectSplitHabitSummary(books, savedHistory) {
    const history = Array.isArray(savedHistory) ? savedHistory : loadSplitHabitHistory();
    const bookList = Array.isArray(books) ? books : [];
    const seen = new Set();
    const samples = [];

    for (let i = 0; i < history.length; i++) {
      const h = history[i];
      if (!h || !(h.targetChapters > 0) || !(h.totalPages > 0)) continue;
      const sig = String(h.bookTitle || "") + "|" + h.totalPages + "|" + h.targetChapters;
      if (seen.has(sig)) continue;
      seen.add(sig);
      samples.push({
        ts: Number(h.ts) || 0,
        source: h.source === "resplit" ? "resplit" : "upload",
        totalPages: Number(h.totalPages) || 1,
        totalChars: Number(h.totalChars) || 0,
        targetChapters: Number(h.targetChapters) || 1,
        avgPagesPerCh: Number(h.avgPagesPerCh) || Math.round((Number(h.totalPages) / Number(h.targetChapters)) * 10) / 10,
        avgCharsPerCh: Number(h.avgCharsPerCh) || Math.round((Number(h.totalChars) || 0) / Number(h.targetChapters)),
        bookTitle: String(h.bookTitle || "").slice(0, 48),
      });
    }

    for (let i = 0; i < bookList.length; i++) {
      const b = bookList[i];
      if (!b || !Array.isArray(b.chapters) || b.chapters.length === 0) continue;
      const chs = b.chapters;
      let minP = Infinity, maxP = -Infinity, totalChars = 0;
      for (let j = 0; j < chs.length; j++) {
        const c = chs[j] || {};
        if (c.startPage && c.startPage < minP) minP = c.startPage;
        if (c.endPage && c.endPage > maxP) maxP = c.endPage;
        totalChars += Number(c.charCount) || 0;
      }
      const totalPages = (minP !== Infinity && maxP >= minP) ? (maxP - minP + 1) : chs.length;
      const targetChapters = chs.length;
      const title = String(b.title || "").slice(0, 48);
      const sig = title + "|" + totalPages + "|" + targetChapters;
      if (seen.has(sig)) continue;
      seen.add(sig);
      samples.push({
        ts: Number(b.updatedAt || b.createdAt) || 0,
        source: "book",
        totalPages: totalPages,
        totalChars: totalChars,
        targetChapters: targetChapters,
        avgPagesPerCh: Math.round((totalPages / targetChapters) * 10) / 10,
        avgCharsPerCh: Math.round(totalChars / targetChapters),
        bookTitle: title,
      });
    }

    samples.sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
    const count = samples.length;
    const pagesPerCh = samples.map(function (s) { return s.avgPagesPerCh; }).filter(function (v) { return v > 0; });
    const charsPerCh = samples.map(function (s) { return s.avgCharsPerCh; }).filter(function (v) { return v > 0; });
    const avg = function (arr) {
      if (!arr.length) return 0;
      return Math.round((arr.reduce(function (a, b) { return a + b; }, 0) / arr.length) * 10) / 10;
    };
    return {
      sampleCount: count,
      medianPagesPerCh: _medianNum(pagesPerCh),
      avgPagesPerCh: avg(pagesPerCh),
      medianCharsPerCh: Math.round(_medianNum(charsPerCh)),
      avgCharsPerCh: Math.round(avg(charsPerCh)),
      recentSamples: samples.slice(-8),
    };
  }

  function computePageOffsetFromPair(pdfX, bookY) {
    const x = parseInt(pdfX, 10);
    const y = parseInt(bookY, 10);
    if (isNaN(x) || isNaN(y) || x < 1 || y < 1) return null;
    return y - x;
  }

  function pickNonConsecutiveSamplePages(totalPages, count, availablePages) {
    const target = Math.max(1, parseInt(count, 10) || 5);
    let pool = [];
    if (Array.isArray(availablePages) && availablePages.length > 0) {
      const seen = new Set();
      availablePages.forEach(function (v) {
        const n = parseInt(v, 10);
        if (!isNaN(n) && n >= 1 && !seen.has(n)) {
          seen.add(n);
          pool.push(n);
        }
      });
      pool.sort(function (a, b) { return a - b; });
    } else {
      const tot = Math.max(0, parseInt(totalPages, 10) || 0);
      for (let i = 1; i <= tot; i++) pool.push(i);
    }
    if (pool.length === 0) return [];
    if (pool.length <= 2) return pool.slice(0, target);

    // 盡量選出彼此不連續（差值 >= 2）的子集
    const nonAdjCandidates = [];
    for (let i = 0; i < pool.length; i++) {
      if (nonAdjCandidates.length === 0 || pool[i] - nonAdjCandidates[nonAdjCandidates.length - 1] >= 2) {
        nonAdjCandidates.push(pool[i]);
      }
    }
    if (nonAdjCandidates.length <= target) {
      return nonAdjCandidates;
    }

    // 分層隨機抽樣：先切 target 個區間，每區間隨機挑 1 頁且與已選頁保持 >= 2 間隔
    const picked = [];
    const n = pool.length;
    for (let g = 0; g < target; g++) {
      const start = Math.floor((g * n) / target);
      const end = Math.max(start, Math.floor(((g + 1) * n) / target) - 1);
      const candidates = [];
      for (let idx = start; idx <= end; idx++) {
        const p = pool[idx];
        const ok = picked.every(function (prev) { return Math.abs(p - prev) >= 2; });
        if (ok) candidates.push(p);
      }
      if (candidates.length > 0) {
        picked.push(candidates[Math.floor(Math.random() * candidates.length)]);
      } else {
        for (let idx = 0; idx < n; idx++) {
          const p = pool[idx];
          const ok = picked.every(function (prev) { return Math.abs(p - prev) >= 2; });
          if (ok) {
            picked.push(p);
            break;
          }
        }
      }
    }
    picked.sort(function (a, b) { return a - b; });
    return picked;
  }

  XS.pdfSplit = {
    SPLIT_HABITS_LS_KEY: SPLIT_HABITS_LS_KEY,
    computePageOffsetFromPair: computePageOffsetFromPair,
    pickNonConsecutiveSamplePages: pickNonConsecutiveSamplePages,
    loadSplitHabitHistory: loadSplitHabitHistory,
    loadSplitHabits: loadSplitHabits,
    saveSplitHabits: saveSplitHabits,
    mergeSplitHabits: mergeSplitHabits,
    recordSplitHabit: recordSplitHabit,
    collectSplitHabitSummary: collectSplitHabitSummary,
    stripTocLines: stripTocLines,
    isTocChapter: isTocChapter,
    cleanRepeatedPageArtifacts: cleanRepeatedPageArtifacts,
    detectAlternatingBilingualPages: detectAlternatingBilingualPages,
    isLikelyMeasurementOrRefLine: isLikelyMeasurementOrRefLine,
    detectHeadingOnLines: detectHeadingOnLines,
    splitPageAtMidHeadings: splitPageAtMidHeadings,
    detectEditorialPageLabels: detectEditorialPageLabels,
    resolveBookPageLabel: resolveBookPageLabel,
    formatBookPage: formatBookPage,
    formatBookPageRange: formatBookPageRange,
    buildBookFigureIndex: buildBookFigureIndex,
    extractCrossChapterRefPages: extractCrossChapterRefPages,
    splitPageByEmptyLines: splitPageByEmptyLines,
    detectChaptersFromPages: detectChaptersFromPages,
    splitPagesIntoExactChapters: splitPagesIntoExactChapters,
    buildPerPageDigestForAiSplit: buildPerPageDigestForAiSplit,
    validateAndBuildAiSplitChapters: validateAndBuildAiSplitChapters,
    parseLosslessPagesFromChapters: parseLosslessPagesFromChapters,
    partitionPagesBalanced: partitionPagesBalanced,
    splitPagesIntoSubChunks: splitPagesIntoSubChunks,
    deriveFallbackTitle: deriveFallbackTitle,
  };
})(globalThis);
