/**
 * カード会社のお知らせメールから、引き落とし額とカードの利用（日付・店名・金額）を取り出して資金管理アプリへ返す。
 * Gmail は読み取り専用。氏名・口座・メール本文は返さない。設定手順: docs/card-mail-setup.md
 */
const LOOKBACK_DAYS = 45;
// 請求より前の月の利用も要るので、利用のメールは長めに読む。
const USAGE_LOOKBACK_DAYS = 70;
const DATE = '(\\d{4})\\s*[年/]\\s*(\\d{1,2})\\s*[月/]\\s*(\\d{1,2})';
const YEN = '(?:¥\\s*([\\d,]+)|([\\d,]+)\\s*円)';

// 送信元と件名の両方が合うメールだけを読む。subject は Gmail の検索にも使う。
const MAIL_RULES = [
  { from: 'info@mail.rakuten-card.co.jp', subject: /お支払い?予定金額のご案内/, search: 'お支払予定金額のご案内', provisional: true, read: readRakutenPlanned },
  { from: 'info@mail.rakuten-card.co.jp', subject: /(ご請求金額|お支払い?金額)のご案内/, search: '金額のご案内', provisional: false, read: readRakuten },
  { from: 'paypaycard-info@mail.paypay-card.co.jp', subject: /請求予定金額のお知らせ/, search: '請求予定金額のお知らせ', provisional: true, read: readPayPay },
  { from: 'paypaycard-info@mail.paypay-card.co.jp', subject: /請求金額のお知らせ/, search: '請求金額のお知らせ', provisional: false, read: readPayPay },
  { from: 'viewcard@mail.viewsnet.jp', subject: /次回お引落日/, search: '次回お引落日', provisional: false, read: readView },
  { from: 'statement@vpass.ne.jp', subject: /お支払い?金額のお知らせ/, search: 'お支払い金額のお知らせ', provisional: false, read: readSmbc }
];

// カードを使うたびに届くメール。請求が届くまでの見込みと、楽天カードの内訳に使う。
const USAGE_RULES = [
  { from: 'info@mail.rakuten-card.co.jp', subject: /^(【速報版】)?カード利用のお知らせ/, search: 'カード利用のお知らせ', read: readRakutenUsage },
  { from: 'paypaycard-info@mail.paypay-card.co.jp', subject: /利用速報$/, search: '利用速報', read: readPayPayUsage }
];

/** 最初に1回実行する。Gmail の許可を求め、アプリに登録する合言葉を実行ログに出す。 */
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('KEY')) resetKey();
  const bills = collectCardBills();
  console.log('合言葉: ' + props.getProperty('KEY'));
  console.log('見つかったカード: ' + (Array.from(new Set(bills.map(bill => bill.card))).join('、') || 'なし'));
  console.log('見つかった利用: ' + collectCardUsages().length + '件');
}

/** 合言葉を作り直す。アプリ側の合言葉も入れ直すまで、前の合言葉では取得できなくなる。 */
function resetKey() {
  const key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('KEY', key);
  console.log('新しい合言葉: ' + key);
}

function doGet() {
  return ContentService.createTextOutput('資金管理アプリ用のURLです。アプリの設定に登録してください。');
}

function doPost(e) {
  const key = PropertiesService.getScriptProperties().getProperty('KEY');
  if (!key) return json_({ error: 'not_configured' });
  let given = '';
  try { given = JSON.parse(e.postData.contents).key; } catch (error) { given = ''; }
  if (given !== key) return json_({ error: 'unauthorized' });
  try {
    return json_({ version: 1, bills: collectCardBills(), usages: collectCardUsages() });
  } catch (error) {
    console.error(error);
    return json_({ error: 'failed' });
  }
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function collectCardBills() {
  const bills = [];
  eachMail_(MAIL_RULES, LOOKBACK_DAYS, (message, mail) => {
    const receivedAt = Number(message.internalDate);
    readMessage_(mail, message.payload).forEach((bill, index) => bills.push({
      id: message.id + ':' + index,
      card: bill.card,
      payDate: bill.payDate,
      sentDate: Utilities.formatDate(new Date(receivedAt), 'Asia/Tokyo', 'yyyy-MM-dd'),
      receivedAt: receivedAt,
      amount: bill.amount,
      provisional: bill.provisional
    }));
  });
  return bills;
}

function collectCardUsages() {
  const usages = [];
  eachMail_(USAGE_RULES, USAGE_LOOKBACK_DAYS, (message, mail) => {
    parseUsageMail({ from: mail.from, subject: mail.subject, text: partText_(message.payload, 'text/plain') })
      .forEach((usage, index) => usages.push(Object.assign({ id: message.id + ':' + index }, usage)));
  });
  return usages;
}

function eachMail_(rules, days, callback) {
  const ids = new Set();
  const query = 'newer_than:' + days + 'd {' + rules.map(rule => '(from:' + rule.from + ' subject:"' + rule.search + '")').join(' ') + '}';
  let pageToken;
  do {
    const options = { q: query, maxResults: 100 };
    if (pageToken) options.pageToken = pageToken;
    const page = Gmail.Users.Messages.list('me', options);
    (page.messages || []).forEach(message => ids.add(message.id));
    pageToken = page.nextPageToken;
  } while (pageToken);
  ids.forEach(id => {
    const message = Gmail.Users.Messages.get('me', id, { format: 'full' });
    callback(message, { from: header_(message.payload, 'From'), subject: header_(message.payload, 'Subject') });
  });
}

// テキスト版を優先し、金額がなければ HTML 版を読む。
function readMessage_(mail, payload) {
  let fallback = [];
  for (const type of ['text/plain', 'text/html']) {
    const text = partText_(payload, type);
    if (!text) continue;
    const bills = parseCardMail({ from: mail.from, subject: mail.subject, text: type === 'text/html' ? htmlToText_(text) : text });
    if (bills.some(bill => bill.amount !== null)) return bills;
    if (!fallback.length) fallback = bills;
  }
  return fallback;
}

/** @return {{card:string,payDate:string,amount:?number,provisional:boolean}[]} 対象外のメールは [] */
function parseCardMail(mail) {
  const rule = findRule_(MAIL_RULES, mail);
  if (!rule) return [];
  return rule.read(normalize_(mail.text))
    .map(bill => ({ card: bill.card, payDate: bill.payDate, amount: bill.amount, provisional: rule.provisional }))
    // 仮確定は後から確定が届くので、読めないものは省く。
    .filter(bill => bill.amount !== null || !bill.provisional);
}

/** payMonth があるのは楽天カードの確定版だけ。once は1回払い。対象外のメールは [] */
function parseUsageMail(mail) {
  const rule = findRule_(USAGE_RULES, mail);
  return rule ? rule.read(normalize_(mail.text)) : [];
}

function findRule_(rules, mail) {
  const address = (String(mail.from).match(/<([^<>]+)>\s*$/) || [null, mail.from])[1].trim().toLowerCase();
  const subject = normalize_(mail.subject);
  return rules.find(rule => rule.from === address && rule.subject.test(subject));
}

function readRakutenUsage(text) {
  const card = find_(text, /(楽天[^\s]*カード\s?\([^)]{1,20}\))をご利用/) || '楽天カード';
  return text.split(/■\s*利用日:\s*/).slice(1).map(row => {
    const month = row.match(/■\s*支払月:\s*(\d{4})\/(\d{1,2})/);
    const method = find_(row, /■\s*支払方法:\s*(\S+)/);
    return {
      card: card,
      date: date_(row, '^'),
      store: find_(row, /■\s*利用先:\s*(.{1,80}?)\s*■/),
      amount: amount_(row, '■\\s*利用金額:\\s*'),
      payMonth: month ? month[1] + '-' + month[2].padStart(2, '0') : '',
      once: !method || method === '1回'
    };
  }).filter(usage => usage.date && usage.amount !== null);
}

// 店名は「国内加盟店」としか載らないので返さない。キャッシングは翌月の一括払いにならないので除く。
function readPayPayUsage(text) {
  const row = text.match(new RegExp('^(\\S*カード\\s?\\([^)]{1,20}\\))\\s*利用速報\\s+(.{1,60}?)\\s+' + DATE + '日\\s*\\d{1,2}:\\d{2}\\s+([\\d,]+)\\s*円'));
  if (!row || /キャッシング/.test(row[2])) return [];
  return [{ card: row[1], date: row[3] + '-' + row[4].padStart(2, '0') + '-' + row[5].padStart(2, '0'), store: '', amount: Number(row[6].replace(/,/g, '')), payMonth: '', once: true }];
}

function readRakuten(text) {
  return [{
    card: find_(text, /ご利用カード\]?\s*([^\[]{1,40}?)\s*(?:\[|お支払)/) || '楽天カード',
    payDate: date_(text, 'お支払い?日\\]?\\s*'),
    amount: amount_(text, '(?:ご請求金額|お支払い?金額)\\]?\\s*')
  }];
}

function readRakutenPlanned(text) {
  const payDate = date_(text, 'お支払い?日\\]?\\s*');
  const plain = Array.from(text.matchAll(/ご利用カード\]\s*([^\[]{1,40}?)\s*\[お支払い?予定金額\]\s*([\d,]+)\s*円/g));
  const rows = plain.length ? plain : Array.from(text.matchAll(/(楽天[^\s]*カード\s?\([^)]{1,20}\))\s*([\d,]+)\s*円/g));
  return rows.map(row => ({ card: row[1], payDate: payDate, amount: Number(row[2].replace(/,/g, '')) }));
}

function readPayPay(text) {
  return [{
    card: find_(text, /利用カード:?\s*(PayPayカード[^()]{0,20}\([^)]{1,20}\)|\S+)/) || 'PayPayカード',
    payDate: date_(text, '支払い日:?\\s*'),
    amount: amount_(text, '請求(?:予定)?金額(?::\\s*|のお知らせ\\s*仮?確定\\s*)')
  }];
}

function readView(text) {
  return [{
    card: 'ビューカード',
    payDate: date_(text, 'お引落日\\s*'),
    amount: amount_(text, 'お支払総額\\s*(?:\\([^)]*\\))?\\s*')
  }];
}

// 金額は Vpass で「お支払い合計額」の表示をオンにしたときだけ載る。
function readSmbc(text) {
  return [{
    card: find_(text, /様\s+(.{2,40}?)をご利用いただき/) || '三井住友カード',
    payDate: date_(text, 'お支払い?日[^\\d]{0,10}'),
    amount: amount_(text, 'お支払い?(?:合計)?(?:金)?額[^\\d円¥]{0,20}')
  }];
}

function find_(text, pattern) {
  const match = text.match(pattern);
  return match ? match[1].trim() : '';
}

function date_(text, before) {
  const match = text.match(new RegExp(before + DATE));
  return match ? match[1] + '-' + match[2].padStart(2, '0') + '-' + match[3].padStart(2, '0') : '';
}

function amount_(text, before) {
  const match = text.match(new RegExp(before + YEN));
  return match ? Number((match[1] || match[2]).replace(/,/g, '')) : null;
}

function normalize_(value) {
  return String(value || '').normalize('NFKC').replace(/[\s\u200b\ufeff]+/g, ' ').trim();
}

function htmlToText_(html) {
  return html
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&yen;/g, '¥').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&');
}

function header_(part, name) {
  const found = (part.headers || []).find(item => item.name.toLowerCase() === name.toLowerCase());
  return found ? found.value : '';
}

function partText_(part, type) {
  if (part.mimeType === type && part.body && part.body.data) {
    // Gmail の高度なサービスは、本文をバイト列で返す場合と base64 で返す場合がある。
    const data = part.body.data;
    const bytes = typeof data === 'string' ? Utilities.base64DecodeWebSafe(data) : data;
    const charset = (header_(part, 'Content-Type').match(/charset="?([^";\s]+)/i) || [null, 'UTF-8'])[1];
    return Utilities.newBlob(bytes).getDataAsString(charset);
  }
  for (const child of part.parts || []) {
    const text = partText_(child, type);
    if (text) return text;
  }
  return '';
}
