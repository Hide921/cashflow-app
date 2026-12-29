import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.search(/<script>\s*const \{ useState/);
const source = html.slice(html.indexOf('>', start) + 1, html.indexOf('</script>', start)).replace(/ReactDOM\.createRoot[\s\S]*$/, '');
function appContext() {
  const state = [], refs = [];
  let stateCursor = 0, refCursor = 0;
  const React = {
    useState(initial) {
      const index = stateCursor++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
    },
    useEffect() {}, useMemo: calculate => calculate(),
    useRef(initial) { const index = refCursor++; return refs[index] ??= { current: initial }; },
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
  };
  const context = { React, console, setTimeout, URLSearchParams, supabase: { createClient: () => ({}) },
    localStorage: { getItem: () => null, setItem() {} },
    window: { location: { hostname: 'localhost', search: '' }, matchMedia: () => ({ matches: false }), innerWidth: 1920, innerHeight: 950 },
    navigator: { maxTouchPoints: 0 },
    document: { addEventListener() {}, removeEventListener() {}, querySelector: () => null, getElementById: () => null } };
  runInNewContext(source, context);
  const evaluate = code => runInNewContext(code, context);
  return { evaluate, render: (name, props) => { stateCursor = 0; refCursor = 0; return evaluate(name)(props); } };
}
const nodes = (root, match) => Array.isArray(root) ? root.flatMap(item => nodes(item, match))
  : !root || typeof root !== 'object' ? [] : [...(match(root) ? [root] : []), ...nodes(root.props?.children, match)];
const textOf = root => Array.isArray(root) ? root.map(textOf).join('') : root == null || typeof root === 'boolean' ? '' : typeof root !== 'object' ? String(root) : textOf(root.props?.children);
const labelled = (tree, text) => nodes(tree, node => node.type === 'button' && node.props['aria-label']?.includes(text));
const named = (tree, name) => nodes(tree, node => node.type?.name === name)[0];
const fn = name => appContext().evaluate(name);
const plain = value => JSON.parse(JSON.stringify(value));
const shift = days => fn('fmt')(fn('addDays')(fn('todayD')(), days));

const accounts = [{ id: 'a', name: '銀行A', balance: 1000, color: '#111' }, { id: 'b', name: '銀行B', balance: 500, color: '#222' }];
const rows = totals => totals.map((total, day) => ({ date: shift(day), total, a: total, b: 0 }));
const layout = options => fn('balanceLineLayout')({ events: {}, shortfalls: [], width: 1000, height: 260, ...options });
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

test('線の上の予定は日ごとに1つにまとめ、合計が動かない振替は出さない', () => {
  const events = plain(fn('balanceLineEvents')({
    '2099-01-01': { a: [{ label: '家賃', amt: -900, txId: '1' }, { label: '水道', amt: -100, txId: '2' }] },
    '2099-01-02': { a: [{ label: '振替', amt: -300, txId: '3' }], b: [{ label: '振替', amt: 300, txId: '3' }] },
  }));
  assert.deepEqual(Object.keys(events), ['2099-01-01']);
  assert.equal(events['2099-01-01'].label, '家賃 ほか1件');
  assert.equal(events['2099-01-01'].amount, -1000);
});

test('予定の名前は、狭い画面や長い期間でも互いに重ならず枠に収まる', () => {
  for (const [width, days] of [[340, 31], [1000, 31], [1500, 366]]) {
    let total = 1000000;
    const data = rows(Array.from({ length: days }, (_, day) => (total += day % 3 ? 0 : day % 9 ? -40000 : 90000)));
    const events = Object.fromEntries(data.filter((_, day) => day % 3 === 0).map((row, index) => [row.date, { label: `予定その${index}`, amount: -1000 * (index + 1), items: [] }]));
    const { labels } = layout({ data, events, width, shortfalls: [{ account: accounts[0], date: shift(20), shortage: 5000, balance: -5000 }] });
    assert.ok(labels.length > 0);
    labels.forEach((label, index) => {
      assert.ok(label.left >= 0 && label.right <= width && label.top >= 0 && label.bottom <= 260, `${width}px: ${label.text}`);
      labels.slice(index + 1).forEach(other => assert.equal(overlaps(label, other), false, `${width}px: ${label.text} と ${other.text}`));
    });
    assert.equal(labels.filter(label => label.danger).length, 1, '不足は必ず出す');
  }
});

test('不足は、口座名と額、注意ラインがあるときはその旨を出す。期間より先の不足は出さない', () => {
  const data = rows([1000, 1000, -200, -200]), shortfall = { account: accounts[0], date: shift(2), shortage: 200, balance: -200 };
  const danger = options => layout({ data, ...options }).labels.filter(label => label.danger).map(label => label.text);
  assert.deepEqual(plain(danger({ shortfalls: [shortfall] })), ['銀行Aが ¥200 不足']);
  assert.deepEqual(plain(danger({ shortfalls: [shortfall], lowLine: 5000 })), ['銀行Aが注意ラインを下回る']);
  assert.deepEqual(plain(danger({ shortfalls: [{ ...shortfall, date: shift(40) }] })), []);
});

test('予定の名前には、場所があれば金額も添える', () => {
  const text = (data, name, amount) => layout({ data, events: { [shift(1)]: { label: name, amount, items: [] } } }).labels.map(label => label.text);
  assert.deepEqual(plain(text(rows([1000, 700, 700, 700]), '家賃', -300)), ['家賃 -300']);
  assert.deepEqual(plain(text(rows([1000, 321000, 321000]), '給与', 320000)), ['給与 +320,000']);
});

test('予定の名前は、前の日の線の下に回り込まない', () => {
  // 家賃の2日後に小さな引き落としがあり、金額まで入れる幅がない場合。
  const data = rows(Array.from({ length: 32 }, (_, day) => day < 2 ? 1286900 : day < 4 ? 1188900 : day < 20 ? 1186920 : day < 27 ? 924920 : 1244920));
  const events = Object.fromEntries([[2, '家賃', -98000], [4, '動画サブスク', -1980], [20, '旅行', -262000], [27, '給与', 320000]].map(([day, label, amount]) => [shift(day), { label, amount, items: [] }]));
  for (const width of [340, 700, 1000, 1552]) {
    const { labels, x, y } = layout({ data, events, width });
    labels.forEach(label => {
      const index = data.findIndex(row => row.date === label.date), beside = Math.abs(label.baseline - 4 - y(data[index].total)) < 1;
      assert.ok(label.left > x(index) || beside, `${width}px: ${label.text}`);
    });
    assert.ok(labels.some(label => label.text.startsWith('給与')), `${width}px`);
  }
});

test('毎月くり返す予定の名前は、最初の1回だけ出す', () => {
  const data = rows(Array.from({ length: 90 }, (_, day) => 1000000 + Math.floor((day + 20) / 30) * 200000));
  const events = Object.fromEntries([10, 40, 70].map(day => [shift(day), { label: '給与', amount: 200000, items: [] }]));
  const labels = layout({ data, events }).labels;
  assert.deepEqual(plain(labels.map(label => [label.date, label.text])), [[shift(10), '給与 +200,000']]);
});

test('残高がマイナスでも、ずっと同じでも、線は枠の中に収まる', () => {
  for (const totals of [[1000, -5000, 200], [0, 0, 0], [500], [-300, -300]]) {
    const { path, y } = layout({ data: rows(totals) });
    assert.doesNotMatch(path, /NaN|Infinity/);
    totals.forEach(total => assert.ok(y(total) > 0 && y(total) < 260));
  }
  assert.ok(Number.isFinite(layout({ data: rows([1000, -5000]) }).zeroY));
  assert.equal(layout({ data: rows([900000, 1000000]) }).zeroY, null);
});

test('線に触れた日の予定が読め、押すとその日の取引を追加できる', () => {
  const page = appContext(), picked = [];
  const props = { data: rows([1000, 1000, 400]), txEventMap: { [shift(2)]: { a: [{ label: '家賃', amt: -600, txId: '1' }] } }, shortfalls: [], onDateClick: date => picked.push(date) };
  const svg = tree => nodes(tree, node => node.type === 'svg')[0];
  const event = { clientX: 1090, currentTarget: { getBoundingClientRect: () => ({ left: 0 }) } };
  svg(page.render('BalanceLine', props)).props.onPointerMove(event);
  const tree = page.render('BalanceLine', props);
  assert.match(textOf(nodes(tree, node => node.props?.role === 'tooltip')), /¥400.*家賃.*¥600/);
  svg(tree).props.onClick(event);
  assert.deepEqual(picked, [shift(2)]);
});

const table = extra => ({ accounts, fData: rows([1000, 900]), txEventMap: { [shift(0)]: { a: [{ label: '水道', amt: -50, txId: 'w', date: shift(0) }] } }, periodMonths: 1, onCellClick() {}, ...extra });
test('残高表の「今日」の列で残高を直せて、今日の予定の内訳も開ける', () => {
  const page = appContext(), edited = [];
  const props = table({ onEditBalance: account => edited.push(account.id), balanceNotes: { a: { text: '6日前', stale: true } } });
  const tree = page.render('BalanceTable', props), buttons = labelled(tree, 'の残高を直す');
  assert.deepEqual(buttons.map(node => node.props['aria-label']), ['銀行Aの残高を直す', '銀行Bの残高を直す']);
  buttons[1].props.onClick();
  assert.deepEqual(edited, ['b']);
  assert.match(textOf(tree), /6日前/);
  labelled(tree, '水道')[0].props.onClick({ currentTarget: { getBoundingClientRect: () => ({ x: 0, y: 0, width: 1, height: 1 }) } });
  assert.ok(nodes(page.render('BalanceTable', props), node => node.props?.role === 'dialog').length);
  assert.equal(labelled(appContext().render('BalanceTable', table({})), 'の残高を直す').length, 0);
});

test('ホームは使えるお金、残高の線、やること、残高表の順に並び、支出の額を赤くしない', () => {
  const tx = { id: 'rent', label: '家賃', type: 'expense', amount: 300, accountId: 'a', recurring: false, startDate: shift(3), category: '家賃' };
  const props = { accounts, txs: [tx], loans: [], onUpdAcc() {}, onUpdAccs() {}, onNavigate() {}, onAddTx() {}, onUpdTx() {}, skippedOccurrences: [] };
  const tree = appContext().render('Dashboard', props);
  const order = nodes(tree, node => ['today-summary-title', 'home-tasks-title', 'balance-table-title'].includes(node.props?.id) || node.type?.name === 'BalanceLine').map(node => node.props.id || 'line');
  assert.deepEqual(order, ['today-summary-title', 'line', 'home-tasks-title', 'balance-table-title']);
  const cost = nodes(tree, node => typeof node.type === 'string' && textOf(node) === '¥300');
  assert.ok(cost.length);
  cost.forEach(node => assert.doesNotMatch(node.props.className || '', /rose|red/));
  assert.equal(named(tree, 'BalanceTable').props.accounts.length, 2);
});

test('緑の配色は全画面に当たり、投資の中身だけ元の配色のままにする', () => {
  assert.match(html, /return h\('div',\{className:`theme-line min-h-screen /);
  assert.match(html, /h\('main',\{className:activeView==='investments'\?'theme-base /);
  const config = readFileSync(new URL('../tailwind.config.cjs', import.meta.url), 'utf8');
  assert.match(config, /':root,\.theme-base':variables\(colors\)/);
});

test('投資以外の画面は、緑・灰・赤のほかに飾りの色を使わない', () => {
  const own = html.slice(html.indexOf('// ─── Toast notification system'), html.indexOf('function BuyCalculator'));
  assert.ok(own.length > 100000);
  assert.deepEqual([...new Set(own.match(/\b(?:bg|text|border|ring)-(?:slate|amber|orange|yellow|purple|violet|sky|blue)-\d+/g) || [])], []);
  assert.doesNotMatch(own, /\bcardCls\b/);
});

test('支出と振替の金額は普通の文字色、収入だけ緑にする', () => {
  for (const type of ['expense', 'transfer']) assert.doesNotMatch(fn('txAmountCls')(type) + fn('txBadgeCls')(type), /rose|red|emerald|indigo/);
  assert.match(fn('txAmountCls')('income'), /emerald/);
});

test('ホームの取引明細は、支出を含んでいても表示できる', () => {
  const { evaluate, render } = appContext();
  const day = evaluate('todayStr()');
  const tree = render('TxDetails', { txs: [{ id: 'x', label: '家賃', type: 'expense', category: '家賃', amount: 98000, startDate: day, accountId: 'a', recurring: false }],
    startD: evaluate('todayD()'), endD: evaluate('addMonths(todayD(),1)'), isPast: false, accounts: [{ id: 'a', name: '見本', color: '#000' }], skippedKeys: new Set(), skippedOccurrences: [], embedded: true });
  const cost = nodes(tree, node => node.type === 'td' && textOf(node).includes('98,000'));
  assert.equal(cost.length, 1);
  assert.doesNotMatch(cost[0].props.className, /rose|red/);
});

test('ログイン前の画面と起動画面も緑の見た目にする', () => {
  const boot = html.slice(html.indexOf('<div id="root">'), html.indexOf('<script>', html.indexOf('<div id="root">')));
  const before = html.slice(html.indexOf('function AuthScreen('), html.indexOf('async function signOut()'));
  const failed = html.slice(html.indexOf('const AppErrorBoundary='), html.indexOf('ReactDOM.createRoot('));
  for (const part of [boot, before, failed]) {
    assert.doesNotMatch(part, /slate-|#f7f7f5|\bcardCls\b/);
    assert.equal((part.match(/min-h-screen/g) || []).length, (part.match(/theme-line min-h-screen/g) || []).length);
  }
  assert.match(boot, /bg-indigo-600/);
});
