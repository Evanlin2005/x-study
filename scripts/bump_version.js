#!/usr/bin/env node
"use strict";
/**
 * X-Study 一鍵升版工具
 * 用法: node scripts/bump_version.js <新整數版號> [--dry-run]
 * 自動同步更新：
 *   - index.html（styles.css?v=、app.js?v=、全部 js/*.js?v=）
 *   - app.js（APP_VER、getSyncAppVerNum()）
 *   - sw.js（// sw-vXXX、caches.open("xstudy-vXXX")）
 *   - tests/cloud_sync_stress.js（S13 高版本鎖 = 新+1）
 *   - tests/ui_quirks_stress.js（Q11 高版本鎖 = 新+1）
 * 刻意保留舊版相容基準（如 156）不變。
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const verArg = args.find((a) => !a.startsWith("-"));

if (!verArg || !/^\d+$/.test(verArg)) {
  console.error("用法: node scripts/bump_version.js <新整數版號> [--dry-run]");
  process.exit(1);
}

const nextVer = Number(verArg);
const nextLockVer = nextVer + 1;

const changes = [];

function readFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function recordEdit(rel, desc, nextContent, prevContent) {
  const changed = nextContent !== prevContent;
  changes.push({ file: rel, desc, changed });
  if (!dryRun && changed) {
    fs.writeFileSync(path.join(ROOT, rel), nextContent, "utf8");
  }
}

// 1. index.html
{
  const rel = "index.html";
  const prev = readFile(rel);
  const next = prev
    .replace(/(href="styles\.css\?v=)\d+(")/g, "$1" + nextVer + "$2")
    .replace(/(src="(?:js\/[^"]+\.js|app\.js)\?v=)\d+(")/g, "$1" + nextVer + "$2");
  const hits = (next.match(new RegExp("\\?v=" + nextVer, "g")) || []).length;
  recordEdit(rel, `styles.css / app.js / 全部 js/*.js -> ?v=${nextVer}（共 ${hits} 處）`, next, prev);
}

// 2. app.js
{
  const rel = "app.js";
  const prev = readFile(rel);
  const verNumMatch = prev.match(/function\s+getSyncAppVerNum\s*\(\)\s*\{[\s\S]*?return\s+(\d+);/);
  if (!verNumMatch) throw new Error("app.js 找不到 getSyncAppVerNum() return 數值");
  const oldVer = verNumMatch[1];
  let next = prev.replace(/(var\s+APP_VER\s*=\s*"v)\d+(";)/, "$1" + nextVer + "$2");
  next = next.replace(
    /(function\s+getSyncAppVerNum\s*\(\)\s*\{[\s\S]*?return\s+)\d+(;)/,
    "$1" + nextVer + "$2"
  );
  recordEdit(rel, `APP_VER ("v${oldVer}" -> "v${nextVer}")、getSyncAppVerNum() (${oldVer} -> ${nextVer})`, next, prev);
}

// 3. sw.js
{
  const rel = "sw.js";
  const prev = readFile(rel);
  const next = prev
    .replace(/^(\/\/\s*sw-v)\d+/m, "$1" + nextVer)
    .replace(/(caches\.open\("xstudy-v)\d+("\))/g, "$1" + nextVer + "$2");
  recordEdit(rel, `// sw-v${nextVer} 與 caches.open("xstudy-v${nextVer}")`, next, prev);
}

// 4. tests/cloud_sync_stress.js (S13 高版本鎖 = nextVer + 1，不動 156 基準)
{
  const rel = "tests/cloud_sync_stress.js";
  const prev = readFile(rel);
  const next = prev.replace(
    /(\{\s*id:\s*"S13",[\s\S]*?name:\s*"[^"]*lastWriterAppVerNum=)\d+([\s\S]*?label:\s*"ver)\d+("[\s\S]*?lastWriterAppVerNum:\s*)\d+(\b)/,
    "$1" + nextLockVer + "$2" + nextLockVer + "$3" + nextLockVer + "$4"
  );
  recordEdit(rel, `S13 高版本鎖 -> lastWriterAppVerNum=${nextLockVer}（保留 156 舊版基準）`, next, prev);
}

// 5. tests/ui_quirks_stress.js (Q11 高版本鎖 = nextVer + 1)
{
  const rel = "tests/ui_quirks_stress.js";
  const prev = readFile(rel);
  const q11Start = prev.indexOf('id: "Q11",');
  if (q11Start < 0) throw new Error("tests/ui_quirks_stress.js 找不到 Q11");
  const q12Start = prev.indexOf('id: "Q12",', q11Start);
  const before = prev.slice(0, q11Start);
  let block = prev.slice(q11Start, q12Start > q11Start ? q12Start : prev.length);
  const after = q12Start > q11Start ? prev.slice(q12Start) : "";
  const oldLockMatch = block.match(/j\.lastWriterAppVerNum\s*=\s*(\d+)/);
  if (!oldLockMatch) throw new Error("Q11 找不到 j.lastWriterAppVerNum");
  const oldLock = oldLockMatch[1];
  block = block
    .replace(new RegExp("v" + oldLock + "\\b", "g"), "v" + nextLockVer)
    .replace(new RegExp("(j\\.lastWriterAppVerNum\\s*=\\s*)" + oldLock + "\\b", "g"), "$1" + nextLockVer);
  const next = before + block + after;
  recordEdit(rel, `Q11 高版本鎖 -> v${oldLock} -> v${nextLockVer}`, next, prev);
}

console.log(`=== X-Study 升版${dryRun ? "預覽 (--dry-run，未寫入任何檔案)" : "完成"}：目標 v${nextVer}（高版本鎖 v${nextLockVer}） ===`);
for (const c of changes) {
  console.log(`  [${c.changed ? (dryRun ? "WILL_UPDATE" : "UPDATED") : "NO_CHANGE"}] ${c.file}: ${c.desc}`);
}
