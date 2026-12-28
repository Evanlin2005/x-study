#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");

const kw = (process.argv[2] || "").toLowerCase();
const htmlSrc = fs.readFileSync("index.html", "utf8");

const jsDir = "js";
const moduleFiles = fs.existsSync(jsDir)
  ? fs.readdirSync(jsDir).filter((f) => f.endsWith(".js")).sort().map((f) => path.join(jsDir, f))
  : [];
const sourceFiles = [...moduleFiles, "app.js"];

const fns = [];
const actions = [];
let totalLines = 0;
let appLinesCount = 0;

for (const file of sourceFiles) {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  totalLines += lines.length;
  if (file === "app.js") appLinesCount = lines.length;

  let inActionHandlers = false;
  let handlerDepth = 0;

  lines.forEach((l, i) => {
    const fm = l.match(/^(\s*)(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(([^)]*)\)/);
    if (fm && fm[1].length <= 4) {
      fns.push({ file, line: i + 1, name: fm[2], args: fm[3].trim() });
    }
    const am = l.match(/action\s*===\s*["']([^"']+)["']/g);
    if (am) {
      am.forEach((m) => actions.push({ file, line: i + 1, action: m.match(/["']([^"']+)["']/)[1] }));
    }
    if (/\b[A-Z0-9_]*ACTION_HANDLERS\b\s*=/.test(l) || /\bObject\.assign\([^)]*ACTION_HANDLERS/.test(l)) {
      inActionHandlers = true;
      handlerDepth = 0;
    }
    if (inActionHandlers) {
      for (const ch of l) {
        if (ch === "{") handlerDepth++;
        else if (ch === "}") handlerDepth--;
      }
      const km = l.match(/^\s*["']([a-z0-9-]+)["']\s*:/);
      if (km) actions.push({ file, line: i + 1, action: km[1] });
      if (handlerDepth <= 0 && l.includes("}")) inActionHandlers = false;
    }
  });
}

if (kw) {
  console.log(`=== code_index 搜尋 "${kw}" ===`);
  console.log("-- 函式 --");
  fns.filter((f) => f.name.toLowerCase().includes(kw)).forEach((f) => console.log(`  ${f.file}:L${f.line}\t${f.name}(${f.args})`));
  console.log("-- handleAction / ACTION_HANDLERS --");
  actions.filter((a) => a.action.toLowerCase().includes(kw)).forEach((a) => console.log(`  ${a.file}:L${a.line}\t${a.action}`));
  console.log("-- index.html ID --");
  htmlSrc.split("\n").forEach((l, i) => {
    if (l.toLowerCase().includes(kw) && /id=|data-action=/.test(l)) console.log(`  H${i + 1}\t${l.trim().slice(0, 100)}`);
  });
} else {
  const modals = [...new Set((htmlSrc.match(/id="[^"]*(?:modal|stab-|dialog)[^"]*"/g) || []).map((s) => s.slice(4, -1)))];
  console.log(`=== X-Study 程式碼索引 (總計 ${totalLines}行 | app.js ${appLinesCount}行 | 模組 ${moduleFiles.length} | 函式 ${fns.length} | action ${actions.length}) ===`);
  console.log("用法: node scripts/code_index.js <關鍵字>");
  console.log("已載入模組:", moduleFiles.join(", ") || "(無)");
  console.log("HTML 主要面板/彈窗:", modals.join(", "));
  console.log("\n核心頂層函式（app.js 前 40 支大區塊）:");
  const appFns = fns.filter((f) => f.file === "app.js");
  const sized = appFns
    .map((f, idx) => ({ ...f, size: (appFns[idx + 1] ? appFns[idx + 1].line : appLinesCount) - f.line }))
    .sort((a, b) => b.size - a.size)
    .slice(0, 40);
  sized.forEach((f) => console.log(`  L${f.line}\t~${f.size}行\t${f.name}(${f.args})`));
}
