#!/usr/bin/env node
/**
 * 獨立測試集評估：npm run eval:holdout
 *
 * tests/fixtures/holdout.json：88 筆虛構的民眾說明，正確答案（gold）依國民法官法第 13～16 條標註，
 * 經法律背景成員逐題確認。只用來評估。
 *
 *   法院端規則層：判了幾筆、對幾筆、誤放行幾筆（規則說不需人工確認但類型錯；一定要是 0）
 *   民眾端事由初步判斷：只看民眾自己寫的說明（民眾端沒有勾選欄），對照 gold
 *     cannot→不得擔任　may／judge→得拒絕　none→無　more→資料不足
 *
 * 注意：民眾端在 2026-12-08 依這份測試集的錯誤修正過（修正前 50/88），所以修正後的分數
 * 不是獨立成績；要乾淨的成績，請用另一批沒看過的題目重測（--file 換檔案）。
 */
const S = require('../lib/screening.js');
const H = require('../lib/self-help.js');
const i = process.argv.indexOf('--file');
const file = i > 0 ? require('path').resolve(process.argv[i + 1]) : './fixtures/holdout.json';
const { cases, rocYear } = require(file);
const verbose = process.argv.includes('-v');
const pct = (a, b) => (b ? (100 * a / b).toFixed(1) + '%' : '—');

const rule = cases.map(c => ({ c, out: S.ruleClassify(c, { rocYear }) })).filter(r => r.out);
const ruleOk = rule.filter(r => r.out['類型'] === r.c.gold);
const leaked = rule.filter(r => r.out['需人工確認'] === '否' && r.out['類型'] !== r.c.gold);
console.log(`測試集：${cases.length} 筆（${file}）`);
console.log(`法院端規則層：判了 ${rule.length} 筆，對 ${ruleOk.length} 筆（${pct(ruleOk.length, rule.length)}），誤放行 ${leaked.length} 筆；其餘交給 AI`);

const MAP = { cannot: '不得擔任', may: '得拒絕', judge: '得拒絕', none: '無', more: '資料不足' };
const pub = cases.map(c => ({ c, got: MAP[H.checkSituation(c.note, { rocYear }).verdict] }));
const pubOk = pub.filter(r => r.got === r.c.gold);
console.log(`民眾端事由初步判斷：${pubOk.length}/${cases.length}（${pct(pubOk.length, cases.length)}）`);
// 最嚴重的兩種錯：不是不得擔任卻說不得擔任；不得擔任卻說看起來沒有
const worst = pub.filter(r => (r.got === '不得擔任') !== (r.c.gold === '不得擔任') && (r.got === '不得擔任' || r.got === '無'));
console.log(`  其中「不得擔任」錯判（說成不得擔任，或不得擔任卻說看起來沒有）：${worst.length} 筆`);
pub.filter(r => r.got !== r.c.gold).forEach(r => {
  if (verbose || worst.includes(r)) console.log(`  ✗ ${r.c.id}：民眾端「${r.got}」，答案「${r.c.gold}」　${r.c.考點}`);
});
if (leaked.length) process.exitCode = 1;
