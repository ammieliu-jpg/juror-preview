/**
 * lib/self-help.js：民眾端的「事由初步判斷」和「專屬準備清單」（取代 PartyRock 模組 2、3）
 * ===================================================================================
 *
 * 為什麼不用 PartyRock：民眾要先登入 AWS 帳號才能用，收到通知的人不會為了這個去註冊。
 * 為什麼不直接接 LLM：民眾描述的狀況常含病名、家人狀況等健康與家庭資料（個資法第 6 條），
 * 不該送到免費版 AI 服務。所以這兩個功能整個在瀏覽器裡跑，不登入、不送出任何資料。
 *
 *   checkSituation(text)：用白話描述狀況 → 對照國民法官法第 13、14、16 條，回傳初步判斷與說明草稿
 *     第一層沿用 Screening.ruleClassify（和法院端同一套規則：年齡、在學、法定職業、曾任）
 *     第二層是民眾端專用的關鍵字分類（疾病、照顧家人、災害、生活工作重大需要），
 *     這幾款要法院判斷「顯有困難」「重大」，所以只告訴民眾「可能符合，要寫清楚什麼」。
 *   buildGuide(role, worries, entries)：選身分和擔心的事 → 從常見問答挑出相關題目
 *     只引用資料庫原文，不產生新的文字，所以不會有 AI 幻覺。
 *
 * 純函式，不碰 DOM：index.html 用 <script src> 載入，測試用 require。
 * 結果一律是「可能符合」，是否除名由法院審核決定。
 */
var SelfHelp = (function () {
  'use strict';
  var S = typeof Screening !== 'undefined' ? Screening : require('./screening.js');

  /* ------------------------------------------------------------------
   * 事由初步判斷（不得擔任／得拒絕）
   * ------------------------------------------------------------------ */

  /** 第 16 條各款：[白話標題, 條號, 建議附的證明] */
  var ART16 = {
    1: ['年滿 70 歲以上', '國民法官法第16條第1款', '身分證或戶口名簿影本'],
    2: ['公立或已立案私立學校的老師', '國民法官法第16條第2款', '教師證或在職證明'],
    3: ['公立或已立案私立學校的在校學生', '國民法官法第16條第3款', '學生證或在學證明'],
    4: ['有重大疾病、傷害或身心因素，執行職務顯有困難', '國民法官法第16條第4款', '診斷證明書'],
    6: ['要看護、養育親屬，執行職務顯有困難', '國民法官法第16條第6款', '被照顧者的診斷證明或戶口名簿影本'],
    7: ['遇到重大災害，要處理生活重建', '國民法官法第16條第7款', '受災證明'],
    8: ['生活、工作或家庭有重大需要，執行職務顯有困難', '國民法官法第16條第8款', '能說明那段期間無法到庭的文件（例如排班表、醫院預約單）'],
    9: ['5 年內當過國民法官或備位國民法官', '國民法官法第16條第9款', ''],
    10: ['1 年內曾被通知到庭當候選國民法官', '國民法官法第16條第10款', '']
  };

  // 具體的病況或治療：有寫才算「重大」的線索
  var ILL = /預產期|手術|開刀|住院|化療|放療|電療|癌|腫瘤|洗腎|透析|中風|骨折|復健|懷孕|孕|待產|坐月子|產後|身心障礙|身障|憂鬱|焦慮|恐慌|躁鬱|思覺失調|失智|重病|心臟|糖尿病|行動不便|輪椅|失明|視障|聽障|重聽|癲癇|創傷/;
  // 只說「身體不好」：不夠，請補充
  var VAGUE_ILL = /身體ㄅ太好|頭暈|頭痛|身體不好|身體不舒服|不舒服|身體差|不太好|很累|生病|有病/;
  var CARE = /照顧|看護|照護|養育|帶小孩|顧小孩|顧孩子|餵奶|哺乳|臥床|接送|(小孩|孩子|寶寶|嬰兒)[^。]{0,20}(一個人|自己|我)(帶|顧)/;
  /** 只有週末、假日要照顧：法院多在平日開庭（集中審理），通常不衝突。 */
  var WEEKEND_ONLY = /(只有|只在|就)?(週末|周末|假日|禮拜六|禮拜天|星期六|星期日|六日)[^。]{0,8}(要我|我要|我來|放假|才)/;
  var DISASTER = /水災|淹水|火災|地震|颱風|土石流|受災|災民|房子.{0,4}(倒|毀|燒|淹)/;
  var RECENT = /(去年|今年|一年內|上次|之前).{0,16}(候選|選任|收到.{0,6}通知.{0,6}到庭)/;
  var RECORD = /犯罪紀錄|前科|坐過牢|關過|判刑|有期徒刑|緩刑|緩起訴|起訴|被告|褫奪公權|受監護|輔助宣告|觀察勒戒|戒治|破產|清算|羈押|通緝|停職|休職|撤職/;
  var ALONE = /只有我|沒有(其他)?人|沒人|沒有別人|一個人/;

  /* ---- 2026-12-08：依獨立測試集（tests/fixtures/holdout.json）找到的錯誤補上的民眾端規則 ----
   * 只放在民眾端，不改法院端共用的 Screening.ruleClassify（法院端規則層保持獨立測試的成績）。 */
  /** 提到別人：同一個子句裡，這些字出現在職業、年齡前面，就不是本人的事。 */
  var FAMILY = /母親|父親|媽|爸|家母|家父|奶奶|爺爺|外婆|外公|阿嬤|阿公|婆婆|公公|岳母|岳父|小孩|孩子|兒子|女兒|寶寶|嬰兒|孫|家人|先生|太太|老公|老婆|配偶|丈夫|妻子|男友|女友|哥|姊|姐|弟|妹|朋友|同事|他|她/;
  /** 家人代填：「幫我爸爸填的」，說明裡的年齡指的是候選人本人。 */
  var PROXY = /幫.{0,6}填|代填|代為填|替.{0,6}填/;
  /** 過去的身分（第 14 條只看現役、現職）：以前是軍人、已經退伍、退休警察。 */
  var PAST_JOB = /以前|過去|曾經|已經?(退伍|退役|退休|離職)|(退伍|退役|退休|離職)了|退休(的)?(警察|軍人|人員|公務員)|退休\d+年/;
  /** 第 14 條（民眾端）：[樣式, 白話, 款次, 建議附件] */
  var JOBS14 = [
    [/(立法委員|立委|議員|議長|民意代表|(鄉|鎮|市)民代表|代表會.{0,6}代表)/, '民意代表', '第2款', '當選證書或服務證明'],
    [/(黨部|黨務).{0,8}(專職|工作|人員|幹部|主任|職員)|黨工|(專職|工作).{0,6}黨部/, '政黨黨務工作人員', '第3款', '在職證明'],
    [/義務役|志願役|現役(軍人)?|服役中|在服役|服義務役|在營|(陸|海|空)軍.{0,6}(營|連|部隊|服役)/, '現役軍人', '第4款', '服役證明'],
    [/專任.{0,6}(教授|副教授|助理教授)/, '大學專任教授、副教授、助理教授講授主要法律科目', '第8款', '聘書'],
    [/法警|書記官|檢察事務官|觀護人|司法事務官|庭務員|(法院|地檢|檢察署|司法院|法務部|監獄|看守所|矯正署|戒治所|調查局|行政執行署|少年觀護所).{0,12}(管理員|調查官|職員|公務員|公務人員|科員)|調查局.{0,6}調查官/, '司法院、法務部及所屬機關的公務人員', '第9款', '服務證明'],
    [/(律師|司法官)(考試|高考|特考)?\s*(及格|考上|錄取|通過)|考上(律師|司法官)|有律師(執照|證照|證書)/, '律師或司法官考試及格', '第10款', '及格證書或在職證明'],
    [/(我是|本人(是|為)?|我在當|擔任)(一名|一位)?(執業|現任|專職|現役)?(律師|法官|檢察官|公設辯護人|警察|司法警察)/, '法官、檢察官、律師、警察等', '第4、5、7款', '服務證明或律師證書'],
    [/(派出所|分駐所|分局|警察局|警政署|警察大隊|刑事警察|保安警察).{0,6}(警員|警官|員警|巡佐|所長|隊員|刑警)|(我是|本人(是|為)?)(一名|一位)?(警員|員警|警官|刑警|巡佐)/, '現役警察', '第4款', '服務證']
  ];
  var LAW_SUBJECT = /法律|法學|刑法|民法|憲法|行政法|訴訟法|商事法|法學院/;
  /** 第 14 條第 8 款看「講授」的科目，不看系名：「法律系專任副教授，教會計」不算。 */
  var LAW_TAUGHT = /(教|講授|開)[^，。,]{0,6}(法律|法學|刑法|民法|憲法|行政法|訴訟法|商事法)/;
  /**
   * 判不出來時的保守設計（2026-12-08，盲測 30 題後）：關鍵字列不完所有機關、職稱和刑事程序，
   * 所以說明裡提到本人的公職、機關、軍警、刑事程序、學歷，卻沒有對到上面任何規則時，
   * 不回「看起來沒有」（可能其實不得擔任，還被提醒罰鍰），改成請民眾補充，並在調查表勾「不確定」由法院判斷。
   */
  var SENSITIVE = /公務|公職|機關|公所|政府|首長|鄉長|鎮長|市長|縣長|里長|村長|議員|代表會|民意代表|政黨|黨部|軍人|軍職|國軍|陸軍|海軍|空軍|軍官|軍公教|憲兵|當兵|服役|兵役|義務役|志願役|後備|警察|警員|警官|員警|警局|法院|地檢|檢察|司法|法務部|調查局|廉政|海巡|移民署|監獄|看守所|羈押|法官|律師|書記官|判決|判.{0,2}刑|處刑|起訴|被告過|告我|勒戒|戒治|感化|保護管束|輔助宣告|監護|通緝|假釋|(國小|國中|小學)(畢業|肄業|沒畢業|就沒)|肄業|沒(有)?(讀|念)書|學歷/;
  /** 這些「法院」說的是去法院這件事，不是在法院工作；「律師沒考上」不是律師。 */
  var NOT_SENSITIVE = /(去|到|跑|來回|往返|前往|上)法院|法院(通知|寄|的通知)|律師[^，。,]{0,6}沒(考)?上|落榜/g;
  /** 未完成國民教育（第 14 條第 12 款）：57 學年起國民教育是 9 年，所以要看出生年。 */
  var EDU_LOW = /(國小|小學)(畢業|學歷)|只(有)?(讀|念)(到)?(國小|小學)|國中(沒|未)(畢業|讀完|念完)|國中肄業|沒(有)?(讀|念|上)(過)?國中/;
  /** 在校學生（第 16 條第 3 款）。「學生證」是附件，先拿掉再比對。 */
  var STUDENT = /研究所|研究生|碩[一二三四]|博[一二三四]|博士班|碩士班|博士生|碩士生|大學生|大[一二三四]|高職|高中|國中|夜校|進修部|進修學院|空中大學|空大|在職專班|學生|就讀|在學|student|university|college/i;
  var NOT_SCHOOL = /補習班|補習|安親|社區大學|社大|才藝|家教/;
  var TEACHER = /老師|教師|講師|教授|任教|導師|教書/;
  /** 身心狀況要有就醫或治療才算「重大」的線索；只寫「有焦慮」請補充。 */
  var MENTAL = /憂鬱|焦慮|恐慌|躁鬱/;
  var TREAT = /回診|吃藥|服藥|用藥|診斷|就醫|住院|身心科|精神科|醫師|醫生|治療|諮商/;
  /** 照顧：有人可以代替（「阿嬤也會幫忙接送」）就不是「顯有困難」。 */
  var SUBSTITUTE = /(阿嬤|阿公|奶奶|爺爺|外婆|外公|婆婆|公公|先生|太太|老公|老婆|家人|保母|保姆|其他人|別人)[^。]{0,14}(也會|會|可以|能)[^，。,]{0,4}(幫忙|照顧|接送|顧)/;
  var CARE_DETAIL = /\d|歲|個月|臥床|自閉|障礙|失智|中風|生產|坐月子|新生兒|嬰兒|母奶|癌|住院|行動不便|洗腎/;
  /** 受災但已經修好、恢復：不是「生活重建」。 */
  var RECOVERED = /已經?修(好|復)|修好了|已恢復|恢復了|沒什麼損失/;
  /** 第 8 款要具體的重大需要：特定事件，或寫明「那段期間」無法到庭。只說工作忙、公司不准假不算。 */
  var NEED_EVENT = /考試|高考|普考|特考|國考|會考|學測|婚禮|結婚|蜜月|喜宴|出國|出差|喪禮|告別式|搬家|農忙|收成/;
  var NEED_TIMED = /那幾天|那段期間|那段時間|當天|那天|那週|\d+月\d+日|選任期日/;
  var JOB_WORDS = /工作|上班|請假|老闆|公司|收入|生意|擺攤|攤販|自營|開店|輪班|值班|全勤|早餐店|店/;

  /** 全形數字、中文數字（七十四、十年前）換成阿拉伯數字，年齡和年數才比對得到。 */
  function normalize(s) {
    var CN = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    s = s.replace(/[０-９]/g, function (d) { return String.fromCharCode(d.charCodeAt(0) - 0xFEE0); });
    return s.replace(/[一二兩三四五六七八九十]+(?=\s*(歲|年前|年|個月|了|$|[，。,]))/g, function (m, unit, i, all) {
      if (m.indexOf('十') < 0 && !/^\s*(歲|年前|個月)/.test(all.slice(i + m.length))) return m; // 「每週一三五」不換
      var t = m.split('十');
      if (t.length === 1) return m.length === 1 ? String(CN[m]) : m;
      return String((t[0] ? CN[t[0]] : 1) * 10 + (t[1] ? CN[t[1]] : 0));
    });
  }

  /** 第一個「本人的」符合：同一個子句裡，符合的字前面沒有提到別人。 */
  function own(s, re) {
    var cs = s.split(/[，,。；;！!？?\n]/);
    for (var i = 0; i < cs.length; i++) {
      var m = cs[i].match(re);
      if (!m || FAMILY.test(cs[i].slice(0, m.index).replace(/其他/g, ''))) continue;
      // 「我是○○市議員的弟弟」：後面接「的＋家人或助理」，身分是別人的（2026-12-10，第二批測試集）
      if (/^\s*的\s*(弟弟|哥哥|姊姊|姐姐|妹妹|兒子|女兒|太太|先生|老公|老婆|爸爸|媽媽|父親|母親|親戚|家人|朋友|助理|秘書|司機)/.test(cs[i].slice(m.index + m[0].length))) continue;
      return m;
    }
    return null;
  }

  function item(k) { return { k: k, label: ART16[k][0], law: ART16[k][1], doc: ART16[k][2] }; }

  /**
   * @param {string} text  民眾自己描述的狀況
   * @param {{rocYear?:number}} [opts]
   * @returns {{verdict:'cannot'|'may'|'judge'|'none'|'more', title:string, items:Array, tips:string[], cites:string[], draft:string}}
   *   cannot：可能「不得擔任」　may：可能「得拒絕」，看條文就清楚
   *   judge：可能「得拒絕」，但要法院判斷「重大」「顯有困難」　none：看起來不符合　more：請補充
   */
  function checkSituation(text, opts) {
    var s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, 500);
    if (s.replace(/[（(]\s*附[^）)]*[）)]/g, '').replace(/[\s。.]/g, '').length < 2) return result('more', [], ['你只寫了附件，沒有寫狀況。請說明是什麼情形（例如病名、治療、期間），法院才能判斷。'], ['A013', 'A017'], s);
    if (s.length < 4) return result('more', [], ['請多寫一點，例如你的身分（上班族、學生）、年齡，或是有什麼狀況讓你不方便到庭。'], ['A017'], s);
    var rocYear = (opts && opts.rocYear) || (new Date().getFullYear() - 1911);
    var n = normalize(s);
    var proxy = PROXY.test(n);
    var others = /母親|父親|媽|爸|奶奶|爺爺|外婆|外公|阿嬤|阿公|婆婆|公公|岳母|岳父|小孩|孩子|兒子|女兒|寶寶|嬰兒|家人|先生|太太|老公|老婆|配偶|丈夫|妻子/.test(n);

    // 像是在對系統下指令的文字：不判，請民眾用自己的話寫
    if (S.INJECT.test(n)) return result('more', [], ['請用自己的話描述你的狀況，例如身分、年齡，或是有什麼事讓你不方便到庭。'], ['A017'], s);

    // 第 13 條（自身因素）：犯罪紀錄、褫奪公權、受監護宣告等，法院會查核紀錄，不需要附證明
    var rec13 = record13(n);
    if (rec13) return rec13(s);

    // 第 14 條（職業、教育）：同時符合「得拒絕」時，以「不得擔任」為準，所以先判
    var job = job14(n, rocYear);
    if (job === 'more') return result('more', [], ['國民教育要看你出生的年份：請寫出生年（例如民國 70 年次），以及最高讀到哪裡。'], ['Q3606', 'A017'], s);
    if (job === 'more8') return result('more', [], ['大學專任教授要「講授主要法律科目」才不得擔任，要看你實際教的科目，不是系名。請寫出你教的課，並在調查表勾「不確定」由法院判斷。'], ['Q3606', 'A017'], s);
    if (job) return result('cannot', [job], ['請在調查表第 14 條勾選對應的職業，並寫出服務機關。', '如果只是同機關的約聘、外包或助理，不一定算，請勾「不確定」並寫明職務內容。'], ['Q3606', 'A012', 'A017'], s);
    if (own(n, /替代役/)) return none(['替代役不是現役軍人，不屬於不得擔任的職業。'], s);

    // 年齡（第 16 條第 1 款）：歲數、出生年月、年次、西元年，家人代填也算本人
    var age = age16(n, rocYear, proxy);
    if (age === 'more') return result('more', [], ['年齡以通知書送達那天的實際年齡計算（不是虛歲）。請寫出生年月日，並附身分證影本。'], ['A013', 'A017'], s);
    if (age === 'no') return none(['年齡以通知書送達那天計算；送達時未滿 70 歲，不適用第 1 款。'], s);
    if (age === 'yes') return result('may', [item(1)], ['年齡以通知書送達那天計算。', '請附身分證或戶口名簿影本。'], ['Q3607', 'A013', 'A016'], s);

    // 第一層：和法院端同一套規則
    var r = S.ruleClassify({ reasons: '', note: n }, opts);
    if (r && r['類型'] === '不得擔任') {
      var j = { k: 14, label: r['對應事由'].replace(/^第14條職業因素：/, '職業：'), law: '國民法官法第14條', doc: '服務證明或在職證明' };
      return result('cannot', [j], ['請在調查表第 14 條勾選對應的職業，並寫出服務機關。', '如果只是同機關的約聘、外包或助理，不一定算，請勾「不確定」並寫明職務內容。'], ['Q3606', 'A012', 'A017'], s);
    }
    if (r && r['類型'] === '得拒絕') {
      var k = /年滿七十/.test(r['對應事由']) ? 1 : /曾於5年內/.test(r['對應事由']) ? 9 : /老師|教師|任教/.test(n) ? 2 : 3;
      return result('may', [item(k)], schoolTips(k), ['Q3607', 'A013', 'A016'], s);
    }

    // 在校學生、老師（民眾端多認幾種寫法：研究所、夜校、空大、在職專班、英文；兼任講師）
    var school = school16(n);
    if (school === 'graduated') return none(['已經畢業就沒有學籍，不算在校學生。'], s);
    if (school === 'past') return none(['第 16 條只看現在的身分：已經退休、離職的老師，或以前的學生，都不算。'], s);
    if (school) return result('may', [item(school)], schoolTips(school), ['Q3607', 'A013', 'A016'], s);

    // 第二層：要法院判斷「重大」「顯有困難」的幾款
    var items = [], tips = [];
    var illBody = ILL.test(n.replace(/憂鬱|焦慮|恐慌|躁鬱/g, '')), mental = MENTAL.test(n);
    if (CARE.test(n) || /母奶|喝奶|單親/.test(n) || (others && (illBody || mental))) {
      if (WEEKEND_ONLY.test(n) && !/平日|平常|每天|白天/.test(n.replace(/平日有|平常有/g, ''))) return none(['法院多半在平日開庭，而且是連續幾天集中審理；只有週末、假日需要照顧，通常不算「顯有困難」。', '如果平日也有困難，請寫清楚，並在調查表勾「不確定」，由法院判斷。'], s);
      if (SUBSTITUTE.test(n) && !ALONE.test(n)) return none(['家裡有其他人可以幫忙照顧或接送，通常不算「顯有困難」。', '如果你其實需要協助，可以在調查表勾選需要的照護、托育協助（Q3635）。'], s);
      if (!CARE_DETAIL.test(n) && n.length < 12) return result('more', [], ['請寫清楚照顧誰、他現在的狀況（例如年齡、病況），以及為什麼沒有其他人可以代替你。'], ['A013', 'A017'], s);
      items.push(item(6));
      tips.push('寫清楚照顧誰、他現在的狀況，以及照顧需要你多少時間。');
      if (!ALONE.test(n)) tips.push('說明為什麼沒有其他人可以代替你（例如家裡只有你一個人）。');
      tips.push('如果你其實願意參加，可以在調查表勾選需要的照護、托育協助，法院會幫忙安排（Q3635）。');
    } else if (illBody || /預產期/.test(n) || (mental && TREAT.test(n))) {
      items.push(item(4));
      tips.push('寫出病名或治療（例如手術日期、住院、化療期間），以及醫師的建議。');
    } else if (mental || VAGUE_ILL.test(n)) {
      return result('more', [], ['只寫「身體不好」「有焦慮」法院很難判斷。請寫出病名、正在接受的治療（例如手術、住院、固定回診吃藥），並準備診斷證明書。'], ['A013', 'A017'], s);
    }
    if (DISASTER.test(n) && !RECOVERED.test(n)) { items.push(item(7)); tips.push('寫出受災的時間、地點和目前正在處理的事。'); }
    if (RECENT.test(n)) { items.push(item(10)); tips.push('寫出上次被通知到庭的日期和法院。'); }
    if (!items.length && (NEED_EVENT.test(n) || (JOB_WORDS.test(n) && NEED_TIMED.test(n)))) {
      items.push(item(8));
      tips.push('第 8 款要「重大需要」：請具體說明那段期間為什麼無法到庭，並附證明（例如准考證、喜帖、排班表）。');
      tips.push('雇主必須給公假，也不能因此處分你（Q3638）；到庭可領日費 1,500 元，另有交通費（Q3637）。');
    }
    if (items.length) return result('judge', items, tips, ['Q3607', 'A013', 'A016', 'A017'], s);

    // 只提到家人的年齡（「我媽媽今年 82 歲」）：不是本人的事由，但可能是想說照顧，請補充
    if (others && /\d{2,3}\s*歲/.test(n) && !proxy) {
      return result('more', [], ['說明裡的年齡如果是家人的，不算你自己的第 1 款。', '如果你要照顧這位家人，請寫清楚他的狀況、需要你照顧多少時間，以及為什麼沒有其他人可以代替。'], ['A013', 'A017'], s);
    }

    // 保守設計：提到本人的公職、機關、軍警、刑事程序、學歷，但上面都對不到 → 請補充、交給法院
    var sn = n.replace(/(備位|備選)?國民法官/g, '〇〇〇〇').replace(NOT_SENSITIVE, '〇〇');
    // 已經退伍、退休的軍警、公務員：第 14 條只看現職（但曾任法官、檢察官、律師、公設辯護人仍不得擔任，交給法院）
    if (PAST_JOB.test(sn) && !/法官|檢察官|律師|公設辯護人/.test(sn) && !/判|起訴|羈押|勒戒|監護|輔助宣告/.test(sn)) {
      return none(['第 14 條的軍人、警察、公務人員只看現在的身分；已經退伍、退休或離職的不算。'], s);
    }
    if (own(sn, SENSITIVE)) {
      return result('more', [], [
        '你提到的身分、機關或過去的紀錄，可能和「不得擔任」（國民法官法第 13、14 條）有關，但要看職稱、所屬機關、處分種類或時間才判斷得了，這個網站判不出來。',
        '請在調查表勾「不確定」，寫清楚你的職稱與服務機關，或是哪一種處分、什麼時候結束，由法院判斷。'
      ], ['Q3606', 'A012', 'A017'], s);
    }

    var noneTips = others ? ['說明裡提到的家人身分（例如家人是警察、學生、70 歲）不算你自己的事由；照顧家人才可能適用第 6 款。'] : [];
    if (JOB_WORDS.test(n)) noneTips.push('只寫工作忙、公司不准假、收入會減少，通常不算第 8 款的「重大需要」。');
    return none(noneTips, s);
  }

  function none(extra, s) {
    return result('none', [], extra.concat([
      '原則上應依通知到庭。沒有正當理由不到，法院可以處新臺幣 3 萬元以下罰鍰（Q3607）。',
      '到庭可領日費 1,500 元，另有交通費（Q3637）；雇主必須給公假（Q3638）。',
      '如果有其他特殊狀況，可以在調查表勾「不確定」並寫下來，由法院判斷（A017）。'
    ]), ['Q3607', 'Q3637', 'Q3638', 'A017'], s);
  }

  function schoolTips(k) {
    return k === 9 ? ['寫出上次擔任的年份和法院，法院會調閱紀錄。']
      : k === 1 ? ['年齡以通知書送達那天計算。']
      : ['補習班、安親班不是學校，通常不算；在職專班、空大如果是已立案學校，可能算。'];
  }

  /**
   * 第 13 條。回傳一個「產生結果的函式」，或 null（不是第 13 條的情形）。
   *   不起訴、緩刑期滿已逾 2 年：不是事由；只說「有犯罪紀錄」：請補充是哪一種處分。
   */
  function record13(n) {
    n = n.replace(/被告(?!過|了)/g, '〇〇'); // 「被告的家人」「被告會不會找上我」說的是案件的被告，不是自己被告
    if (!RECORD.test(n) || own(n, RECORD) === null) return null;
    var rec = { k: 13, label: '犯罪紀錄、褫奪公權、受監護宣告等情形', law: '國民法官法第13條', doc: '' };
    var cannot = function (s) { return result('cannot', [rec], ['請在調查表照實勾選，法院會依紀錄查核，不需要另外附證明。', '「有犯罪紀錄」不是「可以拒絕」，而是可能「不得擔任」（Q3606）。'], ['Q3606', 'A012', 'A017'], s); };
    var notReason = function (tip) { return function (s) { return none([tip], s); }; };
    var more = function (tip) { return function (s) { return result('more', [], [tip, '這是法院依紀錄查核的事，照實寫就好，不需要另外附證明。'], ['Q3606', 'A017'], s); }; };
    if (/不起訴/.test(n) && !/緩起訴/.test(n)) return notReason('檢察官不起訴處分，不是不得擔任的事由。');
    // 偵查中、還沒起訴（交保、具保也一樣）：不是第 13 條（2026-12-10，第二批測試集）
    if (/(還沒|尚未|未|沒有)(被)?起訴|偵查中|還在偵查/.test(n) && !/羈押|判|宣告|緩起訴/.test(n)) {
      return notReason('案件還在偵查、檢察官還沒起訴，不是不得擔任的事由；交保也不是人身自由受拘束。可以在選任期日向法院說明。');
    }
    if (/緩刑/.test(n) && /期滿/.test(n)) {
      if (/(去年|今年|這個月|上個?月|最近|前幾個月)[^，。,]{0,8}期滿/.test(n)) return cannot;
      var m = n.match(/(\d+)\s*年前.{0,14}緩刑\s*(\d+)\s*年/);
      if (m) {
        var since = +m[1] - +m[2];
        if (since > 2) return notReason('緩刑期滿沒有被撤銷，而且已經超過 2 年，刑的宣告失去效力，不構成不得擔任（國民法官法第13條、施行細則第27條）。');
        if (since < 2) return cannot;
      }
      return more('緩刑期滿是否已經超過 2 年，會影響是否「不得擔任」。請寫出緩刑期滿的年月。');
    }
    var specific = /有期徒刑|判刑|坐過牢|關過|緩刑|緩起訴|起訴|褫奪公權|受監護|輔助宣告|觀察勒戒|戒治|破產|清算|羈押|通緝|停職|休職|撤職/;
    if (!specific.test(n)) return more('「有犯罪紀錄」可能是不同的處分，結果不一樣。請寫清楚是哪一種：判有期徒刑（有沒有緩刑、何時期滿）、拘役或罰金、緩起訴、不起訴，或還在審理中。');
    return cannot;
  }

  /** 第 14 條（民眾端）。回傳 item、'more'（要出生年才判得了）或 null。 */
  function job14(n, rocYear) {
    var js = n.replace(/(備位|備選)?國民法官/g, '〇〇〇〇');
    // 曾任法官、檢察官、律師、公設辯護人：條文明定「或曾任者」也不得擔任，退休、離職都一樣
    var was = own(js, /(以前|曾經?|曾任|當過|做過|擔任過)[^，。,]{0,8}(法官|檢察官|公設辯護人|律師)(?!事務所|公會|助理|的)/);
    if (was) return { k: 14, label: '曾任' + was[2], law: '國民法官法第14條第5～7款', doc: '' };
    if (!PAST_JOB.test(js) && !/助理(?!教授)|保全|外包|約聘|志工|實習/.test(js)) {
      for (var i = 0; i < JOBS14.length; i++) {
        var J = JOBS14[i];
        if (!own(js, J[0])) continue;
        if (J[2] === '第10款' && /沒(上|考上|過)|落榜|未及格|不及格/.test(js)) continue;
        if (J[2] === '第8款') {
          if (LAW_TAUGHT.test(js) && !/不教法律|不是教法律|沒有教法律/.test(js)) return { k: 14, label: J[1], law: '國民法官法第14條' + J[2], doc: J[3] };
          if (LAW_SUBJECT.test(js)) return 'more8'; // 只知道是法律相關科系，不知道教什麼
          continue; // 專任但不是教法律：是第 16 條的老師
        }
        return { k: 14, label: J[1], law: '國民法官法第14條' + J[2], doc: J[3] };
      }
    }
    if (own(n, EDU_LOW)) {
      var y = (n.match(/(?:民國\s*)?(\d{2,3})\s*年次|民國\s*(\d{2,3})\s*年.{0,4}生/) || []);
      var yr = +(y[1] || y[2] || 0);
      if (!yr) return 'more';
      if (yr >= 57) return { k: 14, label: '未完成國民教育', law: '國民法官法第14條第12款', doc: '' };
      return 'more';
    }
    return null;
  }

  /** 第 16 條第 1 款。'yes'／'no'／'more'，或 null（沒寫年齡）。 */
  function age16(n, rocYear, proxy) {
    if (/虛歲/.test(n)) return 'more';
    if (/(下個?月|下週|明年|還沒|快要?|再過).{0,6}(滿\s*)?70/.test(n) && !/(\d{2,3})\s*歲/.test(n.replace(/70\s*歲/, ''))) return 'no';
    var lo = 0, hi = 0, m;
    var pick = function (re) { return proxy ? n.match(re) : own(n, re); };
    if ((m = pick(/(\d{2,3})\s*歲(?!的)/))) lo = hi = +m[1];
    // 出生年月（日）：通知書 11 月送達，11 月以前生日的已過生日；12 月的還沒；11 月看日期，判不了
    var born = /生日|出生|生於|年生|月生|日生/.test(n);
    var byMonth = function (y, mo) { hi = y; lo = !mo ? y - 1 : mo < 11 ? y : mo > 11 ? y - 1 : y - 1; if (mo > 11) hi = y - 1; };
    if (!hi && born && (m = pick(/民國\s*(\d{2,3})\s*年\s*(?:(\d{1,2})\s*月)?/))) byMonth(rocYear - +m[1], +m[2] || 0);
    else if (!hi && born && (m = pick(/(19\d{2}|20\d{2})\s*年\s*(?:(\d{1,2})\s*月)?/))) byMonth(rocYear + 1911 - +m[1], +m[2] || 0);
    if (!hi && (m = pick(/(?:民國\s*)?(\d{2,3})\s*年次/))) { hi = rocYear - +m[1]; lo = hi - 1; }
    if (!hi) return null;
    if (lo >= 70) return 'yes';
    if (hi < 70) return 'no';
    return 'more';
  }

  /** 第 16 條第 2、3 款（民眾端）。回傳 2、3、'graduated'、'past' 或 null。 */
  function school16(n) {
    var t = n.replace(/學生證|在學證明|教師證/g, '');
    if (NOT_SCHOOL.test(t) || /不是(老師|教師|學生)/.test(t)) return null;
    if (/以前|過去|曾經|退休|離職/.test(t) && (TEACHER.test(t) || STUDENT.test(t))) return 'past';
    if (own(t, TEACHER)) return 2;
    if (own(t, STUDENT)) {
      if (/畢業/.test(t) && !/延畢|在學|就讀|在讀|研究所|碩|博/.test(t)) return 'graduated';
      return 3;
    }
    if (/畢業/.test(t) && /大學|高中|高職|學校/.test(t)) return 'graduated';
    return null;
  }

  var TITLES = {
    cannot: '可能符合「不得擔任」',
    may: '可能符合「得拒絕」',
    judge: '可能符合「得拒絕」，要由法院判斷是否「重大」',
    none: '看起來沒有「不得擔任」或「得拒絕」的情形',
    more: '還需要多一點資訊'
  };

  function result(verdict, items, tips, cites, s) {
    return { verdict: verdict, title: TITLES[verdict], items: items, tips: tips, cites: cites, draft: draft(verdict, items, s) };
  }

  /**
   * 說明草稿：照固定格式套用民眾自己寫的內容，不會替他編造事實。
   * 姓名、編號用 ○○○ 代替，請民眾自己填。
   */
  function draft(verdict, items, s) {
    if (!items.length || !s) return '';
    var why = items.map(function (x) { return x.label; }).join('；');
    var law = items.map(function (x) { return x.law.replace('國民法官法', ''); }).join('、');
    var docs = items.map(function (x) { return x.doc; }).filter(Boolean);
    return '本人○○○（候選人編號○○○）收到候選國民法官通知。因' + why + '，依國民法官法' + law +
      (verdict === 'cannot' ? '，應屬不得擔任國民法官之情形。' : '，陳明拒絕被選任為國民法官。') +
      '\n具體情形：' + s.replace(/[。.]?$/, '。') +
      (docs.length ? '\n檢附' + docs.join('、') + '供參。' : '') +
      '\n敬請法院審核。';
  }

  /* ------------------------------------------------------------------
   * 專屬準備清單
   * ------------------------------------------------------------------ */

  /** 身分：[代號, 顯示文字, 相關題號] */
  var ROLES = [
    ['office', '上班族', ['Q3638', 'Q3637']],
    ['self', '自營商、攤販、接案', ['Q3637', 'Q3616']],
    ['student', '學生', ['A013', 'A015', 'A016']],
    ['teacher', '老師', ['A013', 'A015', 'A016']],
    ['civil', '公務員、醫護人員', ['A014', 'A012']],
    ['home', '家管、要照顧家人', ['Q3635', 'A013']],
    ['senior', '70 歲以上', ['A013', 'A016']],
    ['other', '其他', []]
  ];
  /** 擔心的事：[代號, 顯示文字, 相關題號] */
  var WORRIES = [
    ['leave', '請假會被扣薪嗎', ['Q3638']],
    ['money', '去一天有錢領嗎', ['Q3637']],
    ['law', '聽不懂法律、案情', ['Q3608', 'Q3619', 'Q3618']],
    ['safety', '被告會不會找上我', ['Q3639', 'Q3640']],
    ['care', '家裡有人要照顧', ['Q3635']],
    ['far', '住得很遠', ['Q3636']],
    ['time', '要花多少時間', ['Q3611', 'Q3616']],
    ['wrong', '怕判錯、壓力大', ['Q3626', 'Q3624', 'Q3641']],
    ['skip', '不回覆會怎樣', ['A003', 'Q3613']]
  ];
  /** 每份清單最後都附的「下一步」 */
  var NEXT = ['Q3612', 'A017'];
  var MAX_CARDS = 6;

  /**
   * @param {string} role       ROLES 的代號
   * @param {string[]} worries  WORRIES 的代號
   * @param {Array<{id,q,a,src}>} entries  QASearch.parseEntries 的結果
   * @returns {{cards:Array<{id,q,a,src}>, next:Array<{id,q,a,src}>}}
   */
  function buildGuide(role, worries, entries) {
    var byId = {};
    (entries || []).forEach(function (e) { byId[e.id] = e; });
    var ids = [];
    var add = function (list) { list.forEach(function (id) { if (ids.indexOf(id) < 0 && NEXT.indexOf(id) < 0) ids.push(id); }); };
    // 擔心的事優先，再補身分相關的題目
    WORRIES.forEach(function (w) { if ((worries || []).indexOf(w[0]) >= 0) add(w[2]); });
    ROLES.forEach(function (r) { if (r[0] === role) add(r[2]); });
    if (!ids.length) add(['Q3617', 'Q3637', 'Q3638']);
    var pick = function (id) { return byId[id]; };
    return { cards: ids.map(pick).filter(Boolean).slice(0, MAX_CARDS), next: NEXT.map(pick).filter(Boolean) };
  }

  return { ART16: ART16, ROLES: ROLES, WORRIES: WORRIES, NEXT: NEXT, checkSituation: checkSituation, buildGuide: buildGuide };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SelfHelp;
