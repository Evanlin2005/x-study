"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");

function listJsFiles(relDir) {
  const dir = path.join(ROOT, relDir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".js"))
    .sort()
    .map((f) => path.join(relDir, f));
}

function fail(stage, detail) {
  console.error(`[VERIFY FAIL] ${stage}`);
  if (detail) console.error(detail);
  process.exit(1);
}

// (a) node --check 語法全檢
const checkTargets = [
  "app.js",
  "sw.js",
  ...listJsFiles("js"),
  ...listJsFiles("scripts"),
  ...listJsFiles("tests"),
  ...listJsFiles(path.join("tests", "reg")),
];

let checked = 0;
for (const rel of checkTargets) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) continue;
  const res = spawnSync(process.execPath, ["--check", full], { encoding: "utf8" });
  if (res.status !== 0) {
    fail("語法檢查失敗: " + rel, (res.stderr || res.stdout || "").trim());
  }
  checked++;
}
console.log(`[1/4] node --check 語法全檢：${checked} 檔通過`);

// (b) node scripts/code_index.js --audit 精簡摘要
const auditRes = spawnSync(process.execPath, [path.join(ROOT, "scripts", "code_index.js"), "--audit"], {
  cwd: ROOT,
  encoding: "utf8",
});
if (auditRes.status !== 0) {
  fail("code_index.js --audit 失敗", (auditRes.stderr || auditRes.stdout || "").trim());
}
const auditLines = (auditRes.stdout || "").split(/\r?\n/);
const summaryLines = auditLines.filter((l) =>
  /^總行數:|^  index\.html 孤兒|^  ACTION_HANDLERS 未偵測到|^-- 候選零引用函式|^-- js\/\*\.js IIFE/.test(l)
);
const zeroRefIdx = auditLines.findIndex((l) => l.startsWith("-- 候選零引用函式"));
if (zeroRefIdx !== -1) {
  for (let i = zeroRefIdx + 1; i < auditLines.length; i++) {
    if (auditLines[i].startsWith("-- ")) break;
    if (auditLines[i].trim()) summaryLines.push("  " + auditLines[i].trim());
  }
}
console.log("[2/4] code_index.js --audit 摘要：");
for (const l of summaryLines) console.log("  " + l.trim());

// (c) 三份文件行數與條目數盤點
function countLines(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) fail("缺少必要文件: " + rel);
  return fs.readFileSync(p, "utf8").split(/\r?\n/).length;
}
const gLines = countLines("GEMINI.md");
const rLines = countLines("REF_ARCH.md");
const cSrc = fs.readFileSync(path.join(ROOT, "CONCEPTS.md"), "utf8");
const cLines = cSrc.split(/\r?\n/).length;
const cItems = cSrc.split(/\r?\n/).filter((l) => /^\d+\.\s+\*\*/.test(l)).length;
console.log(`[3/4] 文件盤點：GEMINI.md ${gLines} 行 | REF_ARCH.md ${rLines} 行 | CONCEPTS.md ${cLines} 行 (${cItems} 條)`);

// (d) node tests/regression.js 離線回歸
const regRes = spawnSync(process.execPath, [path.join(ROOT, "tests", "regression.js")], {
  cwd: ROOT,
  encoding: "utf8",
});
const regOut = (regRes.stdout || "") + (regRes.stderr ? "\n" + regRes.stderr : "");
if (regRes.status !== 0) {
  fail("tests/regression.js 離線回歸失敗", regOut.trim());
}
const regSummary = regOut
  .split(/\r?\n/)
  .find((l) => l.includes("回歸驗收結果：")) || "回歸驗收通過";
console.log("[4/4] " + regSummary.trim());

console.log("=== VERIFY PASS ===");
process.exit(0);
