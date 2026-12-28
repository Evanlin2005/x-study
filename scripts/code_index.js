#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");

const args = process.argv.slice(2);
const auditMode = args.includes("--audit");
const kw = (args.find((a) => !a.startsWith("-")) || "").toLowerCase();
const htmlSrc = fs.readFileSync("index.html", "utf8");

const jsDir = "js";
const moduleFiles = fs.existsSync(jsDir)
  ? fs.readdirSync(jsDir).filter((f) => f.endsWith(".js")).sort().map((f) => path.join(jsDir, f))
  : [];
const sourceFiles = [...moduleFiles, "app.js"];

const fns = [];
const actions = [];
const fileStats = [];
let totalLines = 0;
let appLinesCount = 0;

for (const file of sourceFiles) {
  const raw = fs.readFileSync(file, "utf8");
  const lines = raw.split("\n");
  totalLines += lines.length;
  if (file === "app.js") appLinesCount = lines.length;

  let fileFnCount = 0;
  let inActionHandlers = false;
  let handlerDepth = 0;

  lines.forEach((l, i) => {
    const fm = l.match(/^(\s*)(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(([^)]*)\)/);
    if (fm && fm[1].length <= 4) {
      fileFnCount++;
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
      if (km) actions.push({ file, line: i + 1, action: km[1], kind: "handler" });
      if (handlerDepth <= 0 && l.includes("}")) inActionHandlers = false;
    }
  });
  fileStats.push({ file, lines: lines.length, fns: fileFnCount });
}

if (auditMode) {
  console.log(`=== X-Study 程式碼體檢 (--audit) ===`);
  console.log(`總行數: ${totalLines} | app.js: ${appLinesCount} | 模組數: ${moduleFiles.length} | 函式總數: ${fns.length}`);
  console.log("-- 各檔明細 --");
  fileStats.forEach((s) => {
    console.log(`  ${s.file.padEnd(26)} ${String(s.lines).padStart(6)} 行 | ${String(s.fns).padStart(3)} 函式`);
  });

  // 偵測 ACTION_HANDLERS 與 index.html / 動態模板 data-action 交叉比對
  const handlerNames = new Set(actions.filter((a) => a.kind === "handler").map((a) => a.action));
  const allSrc = sourceFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");
  const refMatches = [
    ...(htmlSrc.matchAll(/data-action="([a-z0-9-]+)"/g) || []),
    ...(allSrc.matchAll(/data-action=\\?["']([a-z0-9-]+)\\?["']/g) || []),
    ...(allSrc.matchAll(/handleAction\(\s*["']([a-z0-9-]+)["']/g) || []),
    ...(allSrc.matchAll(/ACTION_HANDLERS\[\s*["']([a-z0-9-]+)["']\s*\]/g) || []),
  ];
  const refNames = new Set(refMatches.map((m) => m[1]));

  const orphanInHtml = [...new Set([...(htmlSrc.matchAll(/data-action="([a-z0-9-]+)"/g) || [])].map((m) => m[1]))]
    .filter((a) => !handlerNames.has(a) && !allSrc.includes('"' + a + '"'));
  const unusedHandlers = [...handlerNames].filter((a) => !refNames.has(a));

  console.log(`-- Action 交叉體檢（已註冊 ${handlerNames.size} / 已引用 ${refNames.size}） --`);
  console.log(`  index.html 孤兒 data-action（無 handler）: ${orphanInHtml.length}${orphanInHtml.length ? " -> " + orphanInHtml.join(", ") : ""}`);
  console.log(`  ACTION_HANDLERS 未偵測到直接引用: ${unusedHandlers.length}${unusedHandlers.length ? " -> " + unusedHandlers.join(", ") : ""}`);
  if (orphanInHtml.length > 0) process.exit(1);
} else if (kw) {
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
  console.log("用法: node scripts/code_index.js <關鍵字> | --audit");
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
