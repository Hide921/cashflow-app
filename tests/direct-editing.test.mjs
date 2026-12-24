import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.search(/<script>\s*const \{ useState/);
const end = html.indexOf('</script>', start);
const source = html.slice(html.indexOf('>', start) + 1, end).replace(/ReactDOM\.createRoot[\s\S]*$/, '');

function appContext(remote) {
  const state = [], refs = [], effects = [], timers = [];
  let stateCursor = 0, refCursor = 0;
  const React = {
    useState(initial) {
      const index = stateCursor++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
    },
    useEffect(effect) { effects.push(effect); }, useMemo: calculate => calculate(),
    useRef(initial) { const index = refCursor++; return refs[index] ??= { current: initial }; },
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
  };
  const rows = Object.entries(remote || {}).map(([key, value]) => ({ key, value, updated_at: '2026-01-01' }));
  const table = () => { const query = { select: () => query, in: () => query, eq: () => query, then: (resolve, reject) => Promise.resolve({ data: rows, error: null }).then(resolve, reject) }; return query; };
  const context = {
    React, console, setTimeout: (run, ms) => { timers.push(ms); return remote ? setTimeout(run, Math.min(ms, 5)) : 0; }, clearTimeout, URLSearchParams,
    supabase: { createClient: () => ({ from: table }) },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    window: { location: { hostname: 'localhost', search: '' }, matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {}, innerWidth: 1920, innerHeight: 950, confirm: () => true },
    navigator: { maxTouchPoints: 0, onLine: false },
    document: { addEventListener() {}, removeEventListener() {}, querySelector: () => null, getElementById: () => null, documentElement: { classList: { toggle() {}, add() {}, remove() {} } } },
  };
  runInNewContext(source, context);
  const evaluate = code => runInNewContext(code, context);
  return { evaluate, state, effects, timers, render: (name, props = {}) => { stateCursor = 0; refCursor = 0; return evaluate(name)(props); } };
}
const app = appContext(), fn = name => app.evaluate(name);
const plain = value => JSON.parse(JSON.stringify(value));
const nodes = (root, match) => Array.isArray(root) ? root.flatMap(item => nodes(item, match))
  : !root || typeof root !== 'object' ? [] : [...(match(root) ? [root] : []), ...nodes(root.props?.children, match)];
const textOf = root => Array.isArray(root) ? root.map(textOf).join('') : root == null || typeof root === 'boolean' ? '' : typeof root !== 'object' ? String(root) : textOf(root.props?.children);
const button = (tree, text) => nodes(tree, node => node.type === 'button' && textOf(node).includes(text))[0];
const labelled = (tree, text) => nodes(tree, node => node.type === 'button' && node.props['aria-label']?.includes(text))[0];
const named = (tree, name) => nodes(tree, node => node.type?.name === name)[0];
const shift = days => fn('fmt')(fn('addDays')(fn('todayD')(), days));
const click = { stopPropagation() {}, currentTarget: { getBoundingClientRect: () => ({ x: 100, y: 200, width: 100, height: 40, right: 200, bottom: 240 }), focus() {} } };

const accounts = [{ id: 'a', name: '銀行A', balance: 100000, color: '#000', balanceAsOf: shift(0) }];
const rent = extra => ({ id: 'rent', label: '家賃', type: 'expense', amount: 78000, category: '住居', accountId: 'a', recurring: true, frequency: 'monthly', startDate: shift(3), overrides: {}, ...extra });

const day = shift(3);
const table = extra => ({ accounts, fData: [{ date: shift(0), a: 100000 }, { date: day, a: 12800 }],
  txEventMap: { [day]: { a: [{ label: '家賃', amt: -78000, txId: 'rent', recurring: true }, { label: '電気', amt: -9200, txId: 'power', recurring: false }] } },
  onCellClick() {}, onSkip() {}, onEditTx() {}, onEditOccurrence() {}, ...extra });
const cell = (tree, date) => nodes(tree, node => node.type === 'button' && node.props['aria-label']?.startsWith(`${fn('fmtDisp')(date)} 銀行Aの残高`))[0];

test('残高表で予定のある日を押すと内訳が開いたままになり、直す・先に払った・追加を選べる', () => {
  const page = appContext(), calls = [];
  const props = table({ onCellClick: (...args) => calls.push(['add', ...args]), onSkip: key => calls.push(['skip', key]),
    onEditTx: id => calls.push(['tx', id]), onEditOccurrence: (...args) => calls.push(['occurrence', ...args]) });
  const panel = () => nodes(page.render('BalanceTable', props), node => node.props?.role === 'dialog')[0];
  const open = () => cell(page.render('BalanceTable', props), day).props.onClick(click);
  open();
  assert.deepEqual(calls, []);
  assert.match(textOf(panel()), /家賃.*電気/);
  labelled(panel(), '家賃を直す').props.onClick(click);
  assert.equal(panel(), undefined);
  open(); labelled(panel(), '電気を直す').props.onClick(click);
  open(); labelled(panel(), '電気を先に払った').props.onClick(click);
  open(); button(panel(), 'この日に取引を追加').props.onClick(click);
  assert.deepEqual(calls, [['occurrence', 'rent', day], ['tx', 'power'], ['skip', `power_${day}`], ['add', day, 'a']]);
});

test('残高表で予定のない日を押すと取引の追加が開き、セルには予定名が出る', () => {
  const page = appContext(), calls = [], props = table({ onCellClick: (...args) => calls.push(args) });
  page.state[0] = 'daily';
  const tree = page.render('BalanceTable', props);
  assert.match(textOf(cell(tree, day)), /家賃 ほか1件/);
  cell(tree, shift(0)).props.onClick(click);
  assert.deepEqual(calls, [[shift(0), 'a']]);
});

test('マウスを乗せたときの内訳は見るだけで、ボタンを出さない', () => {
  const page = appContext(), props = table();
  cell(page.render('BalanceTable', props), day).props.onMouseEnter({ clientX: 10, clientY: 10 });
  const tip = nodes(page.render('BalanceTable', props), node => node.props?.role === 'tooltip')[0];
  assert.match(textOf(tip), /家賃/);
  assert.equal(nodes(tip, node => node.type === 'button').length, 0);
});

test('これからの予定は、金額を押すと定期はその回、単発は取引の編集が開く', () => {
  const page = appContext(), edited = [], single = { id: 'gift', label: '贈り物', type: 'expense', amount: 5000, accountId: 'a', recurring: false, startDate: shift(5) };
  const props = { txs: [rent(), single], accounts, skippedKeys: new Set(), onUpdTx() {}, onSkip() {}, onDeleteTx() {}, onEditTx: id => edited.push(id) };
  const tree = page.render('UpcomingPayments', props);
  labelled(tree, '贈り物の金額を直す').props.onClick();
  assert.deepEqual(edited, ['gift']);
  labelled(tree, '家賃の金額を直す').props.onClick();
  assert.equal(named(page.render('UpcomingPayments', props), 'OccurrenceDialog').props.date, day);
});

test('同じ操作を別の名前で呼ばない', () => {
  for (const old of ['金額確定', '次回を確定', '確定額を修正', '金額を修正', '残高を編集', '残高を更新', '残高をまとめて更新', "'まとめて更新'", "'スキップ'", 'スキップ済み', 'スキップ中'])
    assert.equal(source.includes(old), false, `「${old}」が残っている`);
});

test('口座画面では残高を押すとその口座だけ、まとめてならすべての口座を直せる', () => {
  const page = appContext(), two = [...accounts, { id: 'b', name: '銀行B', balance: 5, color: '#111' }], saved = [];
  const props = { accounts: two, onChange() {}, addToast() {}, todayBalances: { a: 90000, b: 5 }, todayEvents: () => [], onUpdAccs: list => saved.push(list) };
  labelled(page.render('AccountManager', props), '銀行Aの残高を直す').props.onClick();
  let dialog = named(page.render('AccountManager', props), 'BulkBalanceDialog');
  assert.deepEqual(plain(dialog.props.accounts.map(item => item.id)), ['a']);
  assert.equal(dialog.props.estimates.a, 90000);
  dialog.props.onSave([two[0]]);
  assert.equal(saved.length, 1);
  assert.equal(named(page.render('AccountManager', props), 'BulkBalanceDialog'), undefined);
  button(page.render('AccountManager', props), '残高をまとめて直す').props.onClick();
  dialog = named(page.render('AccountManager', props), 'BulkBalanceDialog');
  assert.deepEqual(plain(dialog.props.accounts.map(item => item.id)), ['a', 'b']);
});

test('元に戻すと、その操作で変わった項目だけが戻り、あとの変更は残る', () => {
  const revert = fn('revertChanges');
  const [a, b, c] = ['a', 'b', 'c'].map(id => ({ id, amount: 1 }));
  const d = { id: 'd', amount: 9 };
  assert.deepEqual(plain(revert([a, c, d], [a, b, c], [a, c])), { items: [a, b, c, d], missed: 0 });
  const changed = { ...a, amount: 2 };
  assert.deepEqual(plain(revert([changed, b, d], [a, b], [changed, b])), { items: [a, b, d], missed: 0 });
  const again = { ...a, amount: 3 };
  assert.deepEqual(plain(revert([again, b], [a, b], [changed, b])), { items: [again, b], missed: 1 });
  assert.deepEqual(plain(revert([b], [a, b], [changed, b])), { items: [b], missed: 1 });
});

async function loadedApp(remote) {
  const page = appContext({ accounts, transactions: [], loans: [], budgets: {}, skipped: [], preferences: {}, ...remote });
  page.render('App'); page.effects[0]();
  await new Promise(resolve => setTimeout(resolve, 40));
  const dashboard = () => named(page.render('App'), 'Dashboard').props;
  const undo = () => { const toast = named(page.render('App'), 'Toast').props; const target = toast.toasts.filter(item => item.action).at(-1); assert.ok(target, '元に戻すが出ていない'); toast.onAction(target); };
  return { page, dashboard, undo };
}

test('取引を削除しても、元に戻すで順番・先に払った記録ごと戻る', async () => {
  const txs = [rent(), { ...rent(), id: 'power', label: '電気' }];
  const { dashboard, undo } = await loadedApp({ transactions: txs, skipped: [`rent_${day}`] });
  assert.equal(dashboard().txs.length, 2);
  dashboard().onDeleteTx('rent');
  assert.deepEqual(plain(dashboard().txs.map(tx => tx.id)), ['power']);
  assert.equal(dashboard().skippedOccurrences.length, 0);
  undo();
  assert.deepEqual(plain(dashboard().txs.map(tx => tx.id)), ['rent', 'power']);
  assert.deepEqual(plain(dashboard().skippedOccurrences), [`rent_${day}`]);
});

test('先に払った・まとめた金額・残高の入力も元に戻せる', async () => {
  const { dashboard, undo } = await loadedApp({ transactions: [rent()] });
  dashboard().onSkip(`rent_${day}`);
  assert.equal(dashboard().skippedOccurrences.length, 1);
  undo(); assert.equal(dashboard().skippedOccurrences.length, 0);
  dashboard().onUpdAmounts([{ txId: 'rent', date: day, amount: 81000 }]);
  assert.equal(dashboard().txs[0].overrides[day], 81000);
  undo(); assert.equal(dashboard().txs[0].overrides[day], undefined);
  dashboard().onUpdAccs([{ ...accounts[0], balance: 5 }]);
  assert.equal(dashboard().accounts[0].balance, 5);
  undo(); assert.equal(dashboard().accounts[0].balance, 100000);
});

test('お知らせの「元に戻す」は10秒間押せる', async () => {
  const { page, dashboard } = await loadedApp({ transactions: [rent()] });
  dashboard().onSkip(`rent_${day}`);
  assert.ok(page.timers.includes(10000));
  const toast = { id: 1, message: '削除しました', type: 'success', action: { label: '元に戻す', run() {} } }, pressed = [];
  button(app.render('Toast', { toasts: [toast], onAction: item => pressed.push(item.id) }), '元に戻す').props.onClick();
  assert.deepEqual(pressed, [1]);
});

test('取引一覧の削除は「…」の中にあり、確認なしで削除する', () => {
  const page = appContext(), deleted = [];
  const tree = page.render('TxManager', { accounts, txs: [rent()], onChange() {}, onDelete: id => deleted.push(id), addToast() {}, skippedKeys: new Set() });
  assert.equal(button(tree, '削除'), undefined);
  const menu = named(tree, 'RowMenu');
  assert.match(menu.props.label, /家賃/);
  menu.props.items.find(item => item.label.includes('削除')).run();
  assert.deepEqual(deleted, ['rent']);
});

test('「…」を押すとメニューが開き、選ぶと閉じて実行する', () => {
  const page = appContext(), done = [], props = { label: '家賃のその他の操作', items: [{ label: '削除', danger: true, run: () => done.push('x') }] };
  assert.equal(nodes(page.render('RowMenu', props), node => node.props?.role === 'menu').length, 0);
  labelled(page.render('RowMenu', props), 'その他の操作').props.onClick(click);
  nodes(page.render('RowMenu', props), node => node.props?.role === 'menuitem')[0].props.onClick();
  assert.deepEqual(done, ['x']);
  assert.equal(nodes(page.render('RowMenu', props), node => node.props?.role === 'menu').length, 0);
});

test('追加ボタンは、どの画面でも見出しの右上に同じ色で出る', () => {
  const loan = { id: 'l', name: 'カードローン', balance: 1000, payments: [] };
  const screens = [
    ['TxManager', { accounts, txs: [], onChange() {}, onDelete() {}, addToast() {} }, '取引を追加'],
    ['SalaryManager', { accounts, txs: [], onChange() {}, onDelete() {}, addToast() {} }, '月給を追加'],
    ['AccountManager', { accounts, onChange() {}, addToast() {}, todayEvents: () => [] }, '口座を追加'],
    ['LoanManager', { loans: [loan], accounts, txs: [], onChange() {}, addToast() {} }, '借入を追加'],
  ];
  for (const [name, props, label] of screens) {
    const header = named(appContext().render(name, props), 'PageHeader');
    assert.ok(header, name);
    assert.equal(button(header, label)?.props.className.includes(fn('addBtnCls')), true, name);
  }
});

test('借入の「返済する」はその場で入力画面を開き、記録すると閉じる', () => {
  const page = appContext();
  let loans = [{ id: 'l', name: 'カードローン', balance: 1000, payments: [], repaymentAccountId: 'a' }, { id: 'm', name: '別の借入', balance: 9, payments: [] }];
  const props = () => ({ loans, accounts, txs: [], onChange: next => { loans = next(loans); }, addToast() {} });
  const dialog = () => nodes(page.render('LoanManager', props()), node => node.props?.role === 'dialog')[0];
  assert.equal(dialog(), undefined);
  button(page.render('LoanManager', props()), '返済する').props.onClick();
  assert.match(textOf(dialog()), /カードローンの返済/);
  assert.doesNotMatch(textOf(dialog()), /別の借入/);
  nodes(dialog(), node => node.props?.id === 'loan-payment-amount')[0].props.onChange({ target: { value: '400' } });
  nodes(dialog(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.equal(loans[0].balance, 600);
  assert.equal(dialog(), undefined);
});

const stats = (txs, base, options, cards) => { return fn('buildMonthlyStats')(txs, fn('parseISO')(base), new Set(), false, cards || fn('EMPTY_CARD_DATA'), options); };
const spend = (id, date, amount) => ({ id, label: id, type: 'expense', amount, category: '食費', accountId: 'a', recurring: false, startDate: date });

test('前月は同じ日までの支出で比べ、月末なら1か月分で比べる', () => {
  const through = (date) => fn('sameDayLastMonth')(fn('parseISO')(date));
  assert.equal(fn('fmt')(through('2026-12-24')), '2026-11-24');
  assert.equal(fn('fmt')(through('2026-03-30')), '2026-02-28');
  assert.equal(fn('fmt')(through('2026-02-28')), '2026-01-31');
  const txs = [spend('早い', '2026-11-05', 1000), spend('遅い', '2026-11-28', 9000)];
  assert.equal(stats(txs, '2026-11-01', { until: through('2026-12-24') }).expense, 1000);
  assert.equal(stats(txs, '2026-11-01').expense, 10000);
});

test('引き落とし前のカード明細は、今月も数えているカードだけ前月に数える', () => {
  const card = { id: 'card', label: 'カード', type: 'expense', amount: 50000, category: 'その他', accountId: 'a', recurring: true, frequency: 'monthly', startDate: '2026-08-26', overrides: {} };
  const cards = { stores: {}, statements: [{ id: 's', txId: 'card', payMonth: '2026-11', items: [{ store: '店', amount: 30000 }] }] };
  const until = fn('parseISO')('2026-11-24');
  assert.equal(stats([card], '2026-11-01', { until }, cards).expense, 0);
  assert.equal(stats([card], '2026-11-01', { until, pendingTxIds: new Set(['card']) }, cards).expense, 30000);
  assert.equal(stats([card], '2026-11-01', { until, pendingTxIds: new Set(['card']) }).expense, 50000);
});

test('分析は今月だけ同じ日までの比較にし、使っていない予算の項目を折りたたむ', () => {
  const page = appContext(), saved = [];
  const props = { txs: [spend('昼食', shift(0), 800)], budgets: { '家賃': 80000 }, onBudgetChange: next => saved.push(plain(next)), skippedOccurrences: [] };
  const budgets = () => nodes(page.render('AnalysisView', props), node => node.type === 'input' && node.props.id?.startsWith('budget-')).map(node => node.props.id.slice(7));
  assert.match(textOf(page.render('AnalysisView', props)), /前月の同じ日まで|前月1か月分/);
  assert.deepEqual(budgets().sort(), ['家賃', '食費'].sort());
  const input = () => nodes(page.render('AnalysisView', props), node => node.props?.id === 'budget-食費')[0];
  input().props.onBlur();
  assert.equal(saved.length, 0);
  input().props.onChange({ target: { value: '30000' } });
  input().props.onBlur();
  assert.deepEqual(saved, [{ '家賃': 80000, 食費: 30000 }]);
  button(page.render('AnalysisView', props), '使っていない').props.onClick();
  assert.equal(budgets().length, fn('EXPENSE_CATS').length);
  button(page.render('AnalysisView', props), '‹').props.onClick();
  assert.doesNotMatch(textOf(page.render('AnalysisView', props)), /前月の同じ日まで|前月1か月分/);
});
