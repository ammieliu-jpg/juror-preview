// lib/self-help.js：民眾端免除初篩、專屬準備清單（取代 PartyRock 模組 2、3）
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../lib/self-help.js');
const Q = require('../lib/qa-search.js');
const { loadKB } = require('./helpers');

const check = t => H.checkSituation(t, { rocYear: 115 });

// 模組 3 原本的 5 題測試題（prompts/模組3_免除初篩設定.txt 第 4 步），加上幾個邊界
const CASES = [
  ['我是大學三年級學生', 'may', '第16條第3款'],
  ['我是現役警察', 'cannot', '第14條'],
  ['我要照顧中風的爸爸，家裡沒有其他人', 'judge', '第16條第6款'],
  ['我覺得很麻煩不想去', 'none', ''],
  ['我最近心情不太好', 'more', ''],
  ['我今年 72 歲', 'may', '第16條第1款'],
  ['民國 40 年次', 'may', '第16條第1款'],
  ['我在國小當老師', 'may', '第16條第2款'],
  ['下個月要開心臟手術，要住院兩週', 'judge', '第16條第4款'],
  ['我是夜市攤販，那幾天沒辦法擺攤', 'judge', '第16條第8款'],
  ['家裡上個月淹水全毀', 'judge', '第16條第7款'],
  ['我先生是警察', 'none', ''],          // 家人的職業不算自己的事由
  ['照顧 85 歲的母親', 'judge', '第16條第6款'], // 家人的年齡不算第 1 款
  ['嗨', 'more', ''],
];
for (const [text, verdict, law] of CASES) {
  test(`checkSituation：「${text}」→ ${verdict} ${law}`, () => {
    const r = check(text);
    assert.equal(r.verdict, verdict);
    if (law) assert.ok(r.items.some(i => i.law.includes(law)), JSON.stringify(r.items));
    else assert.equal(r.items.length, 0);
    assert.ok(r.cites.length > 0, '每個結果都要附出處');
  });
}

test('checkSituation：只有符合事由才產生說明草稿，草稿不放姓名、用民眾原文', () => {
  const r = check('我要照顧中風的爸爸，家裡沒有其他人');
  assert.match(r.draft, /○○○/);
  assert.match(r.draft, /我要照顧中風的爸爸，家裡沒有其他人。/);
  assert.match(r.draft, /陳明拒絕被選任[\s\S]*敬請法院審核。$/);
  assert.equal(check('我覺得很麻煩不想去').draft, '');
  assert.equal(check('我最近心情不太好').draft, '');
});

test('checkSituation：結果用「可能符合」，不替法院下決定', () => {
  for (const [t] of CASES) {
    const r = check(t);
    assert.doesNotMatch(r.title + r.tips.join(''), /准許你|一定可以|核准/);
  }
});

test('checkSituation：輸入過長會截斷，不會出錯', () => {
  const r = check('我是學生'.repeat(400));
  assert.ok(r.draft.length < 800);
});

test('buildGuide：引用的題號都在問答資料庫裡', () => {
  const { KB, ALT } = loadKB();
  const ids = new Set(Q.parseEntries(KB, ALT).map(e => e.id));
  const all = [...H.NEXT, ...H.ROLES.flatMap(r => r[2]), ...H.WORRIES.flatMap(w => w[2]), 'Q3617', 'Q3637', 'Q3638'];
  for (const id of all) assert.ok(ids.has(id), `${id} 不在資料庫`);
  for (const k in H.ART16) assert.ok(H.ART16[k][1].startsWith('國民法官法第16條第'));
});

test('buildGuide：擔心的事優先、不重複、最多 6 題，最後附下一步', () => {
  const { KB, ALT } = loadKB();
  const entries = Q.parseEntries(KB, ALT);
  const g = H.buildGuide('office', ['money', 'leave', 'law', 'safety', 'far'], entries);
  assert.equal(g.cards[0].id, 'Q3638'); // WORRIES 的順序：請假在前
  assert.ok(g.cards.length <= 6);
  assert.equal(new Set(g.cards.map(c => c.id)).size, g.cards.length);
  assert.deepEqual(g.next.map(c => c.id), H.NEXT);
  assert.ok(g.cards.every(c => c.a && c.src), '只用資料庫原文');
  const empty = H.buildGuide('', [], entries);
  assert.ok(empty.cards.length > 0, '什麼都沒選也有基本題目');
});

test('checkSituation：第 13 條（犯罪紀錄等）判為可能不得擔任，不要求附證明；家人的紀錄不算', () => {
  const r = H.checkSituation('我有犯罪紀錄，之前被判緩刑');
  assert.equal(r.verdict, 'cannot');
  assert.match(r.items[0].law, /第13條/);
  assert.equal(r.items[0].doc, '');
  assert.match(r.tips.join(''), /不是「可以拒絕」/);
  assert.notEqual(H.checkSituation('我爸爸有前科').verdict, 'cannot');
});

// 2026-12-08：依獨立測試集找到的法律錯誤（說法另外寫，不照抄測試集）
const LEGAL = [
  ['我曾經被移送地檢署，最後檢察官不起訴', 'none'],       // 不起訴不是事由
  ['八年前判刑5個月緩刑2年，期滿也沒有被撤銷', 'none'],   // 緩刑期滿逾 2 年
  ['今年初緩刑才期滿', 'cannot'],                         // 期滿未逾 2 年
  ['我有前科', 'more'],                                   // 要知道是哪種處分
  ['我怕被告會找到我家', 'none'],                         // 案件的被告，不是自己被告
  ['我在高等法院當法警', 'cannot'],
  ['目前在看守所擔任管理員', 'cannot'],
  ['現在在海軍服義務役', 'cannot'],
  ['我是替代役男', 'none'],
  ['我是市議員', 'cannot'],
  ['律師考試及格，在事務所當法務', 'cannot'],
  ['律師考了三次都沒考上', 'none'],
  ['我在法院旁邊的便利商店上班', 'more'],                 // 判不出來就請補充，不說不得擔任
  ['國小畢業就去工作了，民國75年次', 'cannot'],           // 未完成國民教育
  ['本人民國42年3月生', 'may'],
  ['西元1948年出生', 'may'],
  ['虛歲七十', 'more'],
  ['我下週才滿70歲', 'none'],
  ['我是研究生', 'may'],
  ['在職專班碩一', 'may'],
  ['我以前是老師，已經退休', 'none'],
  ['去年剛從高中畢業，在打工', 'none'],
  ['公司不准我請假', 'none'],                              // 不是第 8 款
  ['那幾天剛好要參加國家考試，已經報名', 'judge'],
  ['家裡被淹水，不過都修好了', 'none'],
  ['兩個小孩讀幼兒園，外婆也會幫忙接送', 'none'],
  ['要照顧媽媽', 'more'],
  ['有憂鬱的情況', 'more'],
  ['憂鬱症固定在身心科回診吃藥', 'judge'],
];
// 保守設計：提到本人的公職、機關、軍警、刑事程序、學歷，判不出來時請補充，不說「看起來沒有」
LEGAL.push(
  ['我在海洋委員會海巡署上班', 'more'],
  ['我是區公所的約僱人員', 'more'],
  ['以前被判過刑，現在沒事了', 'more'],
  ['我只有國中肄業', 'more'],
  ['我是退休的公務員', 'none'],
  ['住很遠，去法院要坐三小時的車', 'none'],
  ['之前被判拘役', 'none'],
);
// 2026-12-10：第二批測試集找到的問題（說法另外寫，不照抄測試集）
LEGAL.push(
  ['我被移送地檢署，現在還在偵查階段，還沒被起訴，有交保', 'none'],  // 偵查中、交保不是第 13 條
  ['我被起訴了，現在一審還在審', 'cannot'],
  ['我是○○縣議員的女兒', 'none'],                                    // 議員是家人
  ['我是警察的太太', 'none'],
  ['我生日是民國43年4月20日', 'may'],                                 // 寫到「日」的生日
  ['我是民國45年12月出生的', 'none'],                                 // 送達時還沒過生日，69 歲
  ['民國45年11月生', 'more'],                                         // 剛好在送達月份，看日期
  ['老公在外地上班，兩個小孩都還沒上學，都是我自己帶', 'judge'],      // 一個人帶小孩
  ['（附診斷證明書、住院收據）', 'more'],                             // 只有附件
  ['我媽失智，平日有日照中心，只有週末要我照顧', 'none'],             // 只有週末，法院多在平日開庭
  ['我是分局的員警', 'cannot'],
  ['曾經當過檢察官，十年前離職', 'cannot'],                           // 曾任也不得擔任
  ['以前在律師事務所當助理', 'more'],                                 // 不是曾任律師；判不出來請補充
);
for (const [text, verdict] of LEGAL) {
  test(`checkSituation（法律修正）：「${text}」→ ${verdict}`, () => assert.equal(check(text).verdict, verdict));
}

test('獨立測試集：民眾端沒有「不得擔任」的嚴重錯判', () => {
  const { cases, rocYear } = require('./fixtures/holdout.json');
  const MAP = { cannot: '不得擔任', may: '得拒絕', judge: '得拒絕', none: '無', more: '資料不足' };
  const bad = cases.filter(c => {
    const got = MAP[H.checkSituation(c.note, { rocYear }).verdict];
    return (got === '不得擔任') !== (c.gold === '不得擔任') && (got === '不得擔任' || got === '無');
  }).map(c => c.id);
  assert.deepEqual(bad, []);
});
