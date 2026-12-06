// 瀏覽器測試：用真的 Chromium 打開網頁、用手機尺寸操作一遍。
// 單元測試（tests/*.test.js）不開瀏覽器，畫面問題（例如勾選框看起來全都勾了）考不出來，所以另外寫這份。
//
// 執行：npm run test:browser
// 需要 Playwright（不放進 package.json，平常的 npm test 仍然不用安裝任何套件）：
//   npm i --no-save playwright@1.63.0 && npx playwright install chromium
//
// 民眾端：大多數人用手機掃 QR code，但也有人會在電腦上輸入網址，所以手機和筆電尺寸都檢查。
// 法院端是承辦人員在電腦上用的工作頁：用電腦尺寸檢查，手機上只確認不出錯。
// 外部網路（字型、語意模型）一律擋掉：測試不靠網路，問答會走關鍵字比對。
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const ROOT = path.join(__dirname, '..', '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const PHONES = ['iPhone SE', 'iPhone 13'];
const LAPTOP = { viewport: { width: 1366, height: 768 } };
/** 民眾端要檢查的裝置：[名稱, 裝置, 是否觸控（觸控才檢查按鈕和選項夠不夠大）] */
const PUBLIC_DEVICES = [['iPhone SE', 'iPhone SE', true], ['iPhone 13', 'iPhone 13', true], ['筆電 1366×768', LAPTOP, false]];

let server, base, browser;

test.before(async () => {
  server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});

test.after(async () => {
  await browser?.close();
  server?.close();
});

/** 開一個分頁；外部網路擋掉，頁面上的 JavaScript 錯誤收集在 page.errors。 */
async function open(device, file, opts = {}) {
  const ctx = await browser.newContext({ ...(typeof device === 'string' ? devices[device] : device), reducedMotion: 'reduce', ...opts });
  await ctx.route(url => !url.href.startsWith(base), r => r.abort());
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  await page.goto(base + file);
  return page;
}

/** 遊戲目前的狀態：有沒有文件視窗、選項、對話文字。 */
const state = p => p.evaluate(() => {
  const doc = document.getElementById('doc');
  return {
    modal: !document.getElementById('modal').hidden,
    hold: !!doc.querySelector('#hold'),
    reply: !!doc.querySelector('#rpNext'),
    seal: !!doc.querySelector('.seal'),
    close: [...doc.querySelectorAll('[data-close]')].map(b => b.dataset.close),
    choices: [...document.querySelectorAll('#choices button')].map(b => b.textContent),
    text: document.getElementById('text').textContent,
    stage: document.getElementById('stage').textContent,
  };
});
const nextLine = p => p.evaluate(() => document.getElementById('dialog').click());

/** 開著的文件視窗的版面檢查。回傳問題清單，空的才算通過。touch：觸控裝置另外檢查按鈕和選項的大小。 */
const docLayout = (p, touch = true) => p.evaluate(touch => {
  const out = [];
  const shown = el => el.getClientRects().length > 0;
  const doc = document.getElementById('doc');
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`頁面可以左右捲動（${document.documentElement.scrollWidth}px）`);
  for (const el of doc.querySelectorAll('.sub, .fine, .warn, .aicta small')) {
    const fs = parseFloat(getComputedStyle(el).fontSize);
    if (shown(el) && fs < 13) out.push(`字太小 ${fs}px：${el.textContent.trim().slice(0, 16)}`);
  }
  for (const el of touch ? doc.querySelectorAll('label') : []) {
    const h = el.getBoundingClientRect().height;
    if (shown(el) && h < 40) out.push(`選項太矮 ${Math.round(h)}px：${el.textContent.trim().slice(0, 16)}`);
  }
  for (const el of doc.querySelectorAll('input[type=checkbox], input[type=radio]')) {
    if (!shown(el)) continue;
    if (getComputedStyle(el).colorScheme !== 'light') out.push(`勾選框不是淺色樣式（沒勾的會顯示成深色方塊）：#${el.id}`);
    if (el.getBoundingClientRect().width < 18) out.push(`勾選框太小：#${el.id}`);
  }
  for (const el of touch ? doc.querySelectorAll('button, a.btn') : []) {
    const h = el.getBoundingClientRect().height;
    if (shown(el) && h < 32) out.push(`按鈕太矮 ${Math.round(h)}px：${el.textContent.trim().slice(0, 16)}`);
  }
  return out;
}, touch);

/* ---------- 民眾端（手機） ---------- */

for (const [name, device, touch] of PUBLIC_DEVICES) {
  test(`民眾端（${name}）：看懂調查表 → 試填，版面與勾選框`, async () => {
    const p = await open(device, 'index.html');
    assert.deepEqual(await docLayout(p, touch), [], '開頭的說明');
    // 掃不了 QR code 的人也要知道怎麼辦
    assert.match(await p.textContent('#doc'), /依通知書上的說明[\s\S]*承辦法院/);
    await p.click('#doc [data-close="reply"]');

    // 調查表說明：勾選後即時初篩
    assert.ok(await p.isVisible('#svOut'), '選「看懂調查表」要先看到逐項說明');
    await p.check('#sv0');
    await p.check('#sv6');
    assert.match(await p.textContent('#svOut'), /不得擔任[\s\S]*得拒絕/);
    await p.check('#sv7');
    assert.match(await p.textContent('#svOut'), /第 13 條/, '第 13 條的情形也要提示不得擔任');
    await p.click('.law13 summary');
    assert.match(await p.textContent('.law13'), /褫奪公權[\s\S]*受破產宣告/, '展開看得到第 13 條逐款');
    assert.deepEqual(await docLayout(p, touch), [], '調查表說明');
    await p.click('#doc [data-close="1"]');

    // 試填表單：勾選不能丟出錯誤（以前調查表的事件會留到這裡）
    assert.ok(await p.isVisible('#rpNext'), '說明之後是試填表單');
    await p.check('#rp1');
    await p.check('#rr3');
    await p.check('#rr6');
    assert.deepEqual(await docLayout(p, touch), [], '試填表單');
    assert.deepEqual(p.errors, []);
    await p.context().close();
  });
}

test('民眾端（iPhone SE）：通知書的印章不蓋住標題', async () => {
  const p = await open('iPhone SE', 'index.html');
  await p.click('#doc [data-close="play"]');
  await p.click('#doc [data-close="skip"]'); // 跳過開始前的小測驗
  for (let i = 0; i < 30 && !(await state(p)).seal; i++) { await nextLine(p); await p.waitForTimeout(50); }
  const overlap = await p.evaluate(() => {
    const a = document.querySelector('#doc .seal').getBoundingClientRect(), b = document.querySelector('#doc h3').getBoundingClientRect();
    return !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
  });
  assert.equal(overlap, false);
  assert.deepEqual(p.errors, []);
  await p.context().close();
});

for (const phone of PHONES) {
  test(`民眾端（${phone}）：問答小幫手的回答從開頭顯示`, async () => {
    const p = await open(phone, 'index.html');
    await p.click('#doc [data-close="play"]');
    await p.click('#doc [data-close="skip"]'); // 跳過開始前的小測驗
    await p.click('#phoneBtn');
    await p.fill('#phInput', '去一天有多少錢？');
    await p.press('#phInput', 'Enter');
    await p.waitForFunction(() => { const b = [...document.querySelectorAll('#msgs .msg.bot')].pop(); return b && b.textContent !== '……'; });
    const r = await p.evaluate(() => {
      const m = document.getElementById('msgs'), b = [...m.querySelectorAll('.msg.bot')].pop();
      const mr = m.getBoundingClientRect(), br = b.getBoundingClientRect();
      return { top: br.top - mr.top, bottom: br.bottom - mr.top, height: mr.height, text: b.textContent };
    });
    assert.match(r.text, /出處/, '回答要附出處');
    assert.ok(r.top >= -1, '回答的開頭不能捲到看不見');
    assert.ok(r.top <= 40 || r.bottom <= r.height + 1, `回答要從開頭顯示（開頭在 ${Math.round(r.top)}px）`);
    assert.deepEqual(p.errors, []);
    await p.context().close();
  });
}

/** 小測驗的正確答案（每題第幾個選項，0 起算）。和 index.html 的 QUIZ 一致。 */
const QUIZ_RIGHT = [1, 3, 1, 1, 2];
const answerQuiz = async (p, picks) => { for (let i = 0; i < picks.length; i++) await p.check(`#doc input[name=qz${i}][value="${picks[i]}"]`); };

/**
 * 從目前的畫面一路玩到結尾。onQuiz：遇到小測驗時怎麼答（沒給就跳過；結尾的小測驗只有開頭作答過才會出現）。
 * @returns {Promise<{done:boolean, stages:Set<string>}>}
 */
async function playToEnd(p, onQuiz) {
  const AVOID = /重播|重新填寫|不表態|再玩一次/; // 會繞回原處的選項
  const stages = new Set(), tools = new Set();
  for (let i = 0; i < 1000; i++) {
    const s = await state(p);
    stages.add(s.stage.slice(0, 9));
    if (/謝謝你走完這次預演/.test(s.text) && s.choices.length) return { done: true, stages, tools };
    // 免登入小工具（事由初步判斷、準備清單）是另一層視窗：打開過就確認畫得出來，再關掉
    if (await p.locator('#tool').isVisible()) {
      tools.add(await p.locator('#toolDoc h3').first().textContent());
      await p.click('#toolDoc [data-x]');
      await p.waitForTimeout(40);
      continue;
    }
    if (s.modal) {
      if (s.hold) { await p.locator('#hold').dispatchEvent('pointerdown'); await p.waitForTimeout(2600); continue; }
      if (await p.locator('#doc #qzGo').count() && onQuiz) { await onQuiz(p); await p.waitForTimeout(40); continue; }
      const pick = s.reply ? '0' : s.close.find(v => v !== 'reply' && v !== '0'); // 試填表單按「取消」
      assert.ok(pick !== undefined, `文件視窗沒有可以關掉的按鈕（${s.stage}）`);
      await p.click(`#doc [data-close="${pick}"]`);
    } else if (s.choices.length) {
      const idx = s.choices.findIndex(t => !AVOID.test(t));
      await p.click(`#choices button:nth-child(${idx + 1})`);
    } else {
      await nextLine(p);
    }
    await p.waitForTimeout(40);
  }
  return { done: false, stages, tools };
}

for (const [name, device] of [['iPhone SE', 'iPhone SE'], ['筆電 1366×768', LAPTOP]]) test(`民眾端（${name}）：從頭玩到結尾，沒有任何錯誤`, async () => {
  const p = await open(device, 'index.html');
  const r = await playToEnd(p); // 小測驗按「跳過」
  assert.ok(r.done, '沒有走到結尾');
  assert.ok(r.stages.has('STAGE 8/8'), '要經過第 8 關');
  assert.deepEqual(p.errors, []);
  await p.context().close();
});

test('民眾端（iPhone SE）：免登入小工具：初步判斷寫出草稿、準備清單只列原文，頁面沒有 PartyRock 連結', async () => {
  const p = await open('iPhone SE', 'index.html');
  assert.equal(await p.locator('a[href*="partyrock"]').count(), 0, '民眾端不再連到 PartyRock');
  await p.evaluate(() => { openTool('check'); });
  await p.fill('#ckText', '我是大學三年級學生，平日要上課');
  await p.click('#ckGo');
  assert.match(await p.textContent('#ckOut'), /得拒絕[\s\S]*第16條第3款/);
  assert.match(await p.inputValue('#ckDraft'), /陳明拒絕被選任[\s\S]*敬請法院審核/);
  await p.fill('#ckText', '我有犯罪紀錄，之前被判緩刑');
  await p.click('#ckGo');
  assert.match(await p.textContent('#ckOut'), /不得擔任[\s\S]*第13條/);
  await p.click('#toolDoc [data-tab="guide"]');
  await p.check('#toolDoc input[name=gdRole]');
  await p.click('#gdGo');
  assert.ok(await p.locator('#gdOut .qa-card').count() > 0, '準備清單要列出常見問答');
  assert.deepEqual(await p.evaluate(() => [document.documentElement.scrollWidth <= innerWidth + 1]), [true]);
  assert.deepEqual(p.errors, []);
  await p.context().close();
});

test('民眾端（iPhone SE）：前後小測驗，玩之前全錯、玩之後全對，結尾顯示 0 → 5', async () => {
  const p = await open('iPhone SE', 'index.html');
  await p.click('#doc [data-close="play"]');
  assert.match(await p.textContent('#doc h3'), /先猜 5 題/);
  assert.deepEqual(await docLayout(p), [], '小測驗版面');
  await p.click('#qzGo');
  assert.ok(await p.isVisible('#qzErr'), '沒答完不能送出');
  let rounds = 0, result = '';
  const r = await playToEnd(p, async q => {
    rounds++;
    await answerQuiz(q, rounds === 1 ? QUIZ_RIGHT.map(v => (v === 0 ? 1 : 0)) : QUIZ_RIGHT);
    await q.click('#qzGo');
    if (rounds === 2) { result = await q.textContent('#doc'); await q.click('#qzDone'); }
  });
  assert.ok(r.done, '沒有走到結尾');
  assert.equal(rounds, 2, '開頭、結尾各答一次');
  assert.match(result, /0 題→ 5 題（共 5 題）/, '答對題數 0 → 5');
  for (const src of ['Q3608', 'Q3637', 'Q3639', 'Q3638', 'Q3607']) assert.ok(result.includes(src), '每題附出處 ' + src);
  // 遊戲裡要真的講到每一題的答案（不然前後測就只是公布答案）
  const html = await p.content();
  for (const t of ['不需要有法律背景', '每天可以領 3,000 元日費', '全程保密', '公司也必須給你公假', '具有老師或學生身分']) assert.ok(html.includes(t), '遊戲內容要有：' + t);
  assert.deepEqual(p.errors, []);
  await p.context().close();
});

/* ---------- 法院端：電腦完整檢查，手機只確認不出錯 ---------- */

test('法院端（電腦）：示範資料、附件核對、摘要', async () => {
  const p = await open({ viewport: { width: 1280, height: 800 } }, 'court.html');
  await p.click('#demo');
  await p.waitForFunction(() => document.querySelectorAll('#rows tr').length === 17);
  assert.equal(await p.locator('.kpi').count(), 8);
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '頁面不能左右捲動');
  assert.equal(await p.isVisible('#verWarn'), false, '示範資料不比對規則版本');
  assert.equal(await p.isVisible('#sheetUrl'), false, '沒選到的資料來源欄位要藏起來');

  const pending = async () => Number(await p.locator('.kpi').last().locator('b').textContent());
  const before = await pending();
  assert.ok(before > 0, '要有「待核對附件」');
  // 附件核對：要打開附件才能標記；標「相符」後待核對少一筆
  await p.locator('#rows tr', { hasText: 'C055' }).locator('.doc-btn').click();
  assert.ok(await p.isVisible('#docDlg'), '按「查看附件」會打開附件視窗');
  assert.match(await p.textContent('#docView'), /示範用虛構文件/);
  assert.match(await p.textContent('#docInfo'), /已滿 70 歲/, '提示要核對什麼');
  await p.click('#docOkBtn');
  assert.equal(await pending(), before - 1, '標「相符」後待核對少一筆');
  assert.match(await p.locator('#rows tr', { hasText: 'C055' }).textContent(), /附件已核對，可送法院/);

  // C056：自稱民國 45 年次，附件是 46 年 → 不符，改人工審閱，不再算「待核對附件」
  const chk = async () => Number(await p.locator('.kpi', { hasText: '需承辦確認' }).locator('b').textContent());
  const chkBefore = await chk();
  await p.locator('#rows tr', { hasText: 'C056' }).locator('.doc-btn').click();
  assert.match(await p.textContent('#docView'), /民國 46 年/);
  await p.fill('#docWhy', '出生年為民國 46 年，未滿 70 歲');
  await p.click('#docBadBtn');
  const row056 = await p.locator('#rows tr', { hasText: 'C056' }).textContent();
  assert.match(row056, /附件與說明不符：出生年為民國 46 年，未滿 70 歲，請人工審閱/);
  assert.equal(await chk(), chkBefore + 1, '不符的那筆改成需承辦確認');
  assert.equal(await pending(), before - 2);

  // 補件通知草稿：單筆、全部
  assert.equal(await p.isVisible('#noticePanel'), false);
  await p.locator('#rows tr', { hasText: 'C123' }).locator('.notice-btn').click();
  const one = await p.inputValue('#noticeText');
  assert.match(one, /^候選國民法官 C123 您好/);
  assert.match(one, /身分證明/);
  assert.ok(!one.includes('C055'), '單筆只產生那一筆');
  const kpiNotice = Number(await p.locator('.kpi', { hasText: '需補件' }).locator('b').textContent());
  assert.equal(await p.locator('.notice-btn').count(), kpiNotice);
  await p.click('#noticeAll');
  const all = await p.inputValue('#noticeText');
  assert.equal((all.match(/候選國民法官 C\d+ 您好/g) || []).length, kpiNotice, '全部產生的份數和「需補件」一樣');
  assert.ok(!/C055|C107/.test(all), '只差核對附件的不發補件通知');

  await p.click('#sumBtn');
  assert.match(await p.textContent('#summary'), /^共 17 筆表明不能或拒絕擔任/);
  assert.doesNotMatch(await p.textContent('#rows'), /可直接送法官/);
  assert.deepEqual(p.errors, []);
  await p.context().close();
});

test('法院端（iPhone SE）：打得開、不出錯', async () => {
  const p = await open('iPhone SE', 'court.html');
  await p.click('#demo');
  await p.waitForFunction(() => document.querySelectorAll('#rows tr').length === 17);
  assert.deepEqual(p.errors, []);
  await p.context().close();
});

for (const file of ['import-utf8.csv', 'import-big5.csv']) {
  test(`法院端（電腦）：匯入官方匯出的表格（${file}），只在本機用規則判、不送 AI`, async () => {
    const p = await open({ viewport: { width: 1280, height: 800 } }, 'court.html');
    const outside = [];
    p.on('request', r => { if (!r.url().startsWith(base)) outside.push(r.url()); });
    // 就算填了 Gemini 金鑰，匯入的資料也不能送出去
    await p.evaluate(() => sessionStorage.setItem('court:apiKey', JSON.stringify('test-key')));
    await p.reload();
    outside.length = 0;
    await p.setInputFiles('#importFile', path.join(ROOT, 'tests', 'fixtures', file));
    await p.waitForFunction(() => /已匯入/.test(document.getElementById('status').textContent));
    assert.match(await p.textContent('#status'), /4 列.*不會上傳/);
    const rows = await p.$$eval('#rows tr', trs => trs.map(t => t.innerText.replace(/\s+/g, ' ')));
    assert.equal(rows.length, 2, '兩筆申請免除（標題是「回覆意願」、內容是「申請拒絕被選任」）');
    assert.ok(rows.some(t => /C201.*年滿七十歲以上.*規則判.*核對身分證明後送法院/.test(t)), rows.join('\n'));
    assert.ok(rows.some(t => /C203.*待 AI.*不送 AI/.test(t)), rows.join('\n'));
    assert.deepEqual(outside.filter(u => /generativelanguage|script\.google|docs\.google/.test(u)), [], '匯入的資料不能送到外部');
    assert.deepEqual(p.errors, []);
    await p.context().close();
  });
}

test('民眾端（iPhone 13）：AI 代理開啟時可以進 AI 評議室，回覆的 Markdown 符號會拿掉', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], reducedMotion: 'reduce' });
  await ctx.route(url => !url.href.startsWith(base), r => r.abort());
  // 後註冊的 route 優先：把 AI 代理換成假的回應，測試不連外
  const posts = [];
  await ctx.route(url => url.hostname === 'script.google.com', r => {
    const req = r.request();
    if (req.method() === 'GET') return r.fulfill({ contentType: 'application/json', body: '{"on":true,"kinds":["delib"]}' });
    posts.push(JSON.parse(req.postData()));
    return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ reply: '**爭點一**：審判長請大家發言。\n## 投票\n國民法官 1 號：我覺得是故意。', left: 15 }) });
  });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(base);
  await p.waitForFunction(() => delibAvailable(), null, { timeout: 5000 });
  await p.evaluate(() => { openDelib(); });
  await p.fill('#phInput', '開始');
  await p.press('#phInput', 'Enter');
  await p.waitForFunction(() => [...document.querySelectorAll('#msgs *')].some(e => e.textContent.includes('審判長請大家發言')), null, { timeout: 5000 });
  const text = await p.evaluate(() => document.getElementById('msgs').textContent);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].kind, 'delib');
  assert.equal(posts[0].text, '開始');
  assert.match(posts[0].sid, /^[A-Za-z0-9_-]{16,64}$/);
  assert.ok(!text.includes('**') && !text.includes('##'), text);
  assert.match(text, /爭點一：審判長請大家發言/);
  assert.deepEqual(errors, []);
  await ctx.close();
});
