#!/usr/bin/env node
const fs = require('fs');
const kw = (process.argv[2] || '').toLowerCase();
const appLines = fs.readFileSync('app.js', 'utf8').split('\n');
const htmlSrc = fs.readFileSync('index.html', 'utf8');

const fns = [];
const actions = [];
appLines.forEach((l, i) => {
  const fm = l.match(/^(\s*)(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(([^)]*)\)/);
  if (fm && fm[1].length <= 4) fns.push({ line: i + 1, name: fm[2], args: fm[3].trim() });
  const am = l.match(/action\s*===\s*["']([^"']+)["']/g);
  if (am) am.forEach(m => actions.push({ line: i + 1, action: m.match(/["']([^"']+)["']/)[1] }));
});

if (kw) {
  console.log(`=== code_index 搜尋 "${kw}" ===`);
  console.log('-- 函式 --');
  fns.filter(f => f.name.toLowerCase().includes(kw)).forEach(f => console.log(`  L${f.line}\t${f.name}(${f.args})`));
  console.log('-- handleAction --');
  actions.filter(a => a.action.toLowerCase().includes(kw)).forEach(a => console.log(`  L${a.line}\t${a.action}`));
  console.log('-- index.html ID --');
  htmlSrc.split('\n').forEach((l, i) => {
    if (l.toLowerCase().includes(kw) && /id=|data-action=/.test(l)) console.log(`  H${i + 1}\t${l.trim().slice(0, 100)}`);
  });
} else {
  const modals = [...new Set((htmlSrc.match(/id="[^"]*(?:modal|stab-|dialog)[^"]*"/g) || []).map(s => s.slice(4, -1)))];
  console.log(`=== X-Study 程式碼索引 (app.js ${appLines.length}行 | 函式 ${fns.length} | action ${actions.length}) ===`);
  console.log('用法: node scripts/code_index.js <關鍵字>');
  console.log('HTML 主要面板/彈窗:', modals.join(', '));
  console.log('\n核心頂層函式（前 40 支大區塊）:');
  const top = fns.filter((_, idx) => idx < fns.length);
  const sized = top.map((f, idx) => ({ ...f, size: (top[idx + 1] ? top[idx + 1].line : appLines.length) - f.line }))
    .sort((a, b) => b.size - a.size).slice(0, 40);
  sized.forEach(f => console.log(`  L${f.line}\t~${f.size}行\t${f.name}(${f.args})`));
}
