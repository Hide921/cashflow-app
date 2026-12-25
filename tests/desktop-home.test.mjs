import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.search(/<script>\s*const \{ useState/);
const end = html.indexOf('</script>', start);
const source = html.slice(html.indexOf('>', start) + 1, end).replace(/ReactDOM\.createRoot[\s\S]*$/, '');

function appContext(storage = new Map()) {
  const state = [], refs = [], effects = [], listeners = {};
  let stateCursor = 0, refCursor = 0, openDialog = false;
  const React = {
    useState(initial) {
      const index = stateCursor++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
    },
    useEffect(effect) { effects.push(effect); },
    useMemo: calculate => calculate(),
    useRef(initial) { const index = refCursor++; return refs[index] ??= { current: initial }; },
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
  };
  const context = {
    React, console, setTimeout, URLSearchParams,
    supabase: { createClient: () => ({}) },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
    window: { location: { hostname: 'localhost', search: '' }, matchMedia: () => ({ matches: false }), innerWidth: 1920, innerHeight: 950 },
    navigator: { maxTouchPoints: 0 },
    document: { addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener() {}, querySelector: () => openDialog ? {} : null, getElementById: () => null },
  };
  runInNewContext(source, context);
  const evaluate = code => runInNewContext(code, context);
  const render = (name, props) => { stateCursor = 0; refCursor = 0; effects.length = 0; return evaluate(name)(props); };
  return { evaluate, render, effects, listeners, storage, setDialog: value => { openDialog = value; } };
}
const nodes = (root, match) => Array.isArray(root) ? root.flatMap(item => nodes(item, match))
  : !root || typeof root !== 'object' ? [] : [...(match(root) ? [root] : []), ...nodes(root.props?.children, match)];
const textOf = root => Array.isArray(root) ? root.map(textOf).join('') : root == null || root === false || root === true ? '' : typeof root !== 'object' ? String(root) : textOf(root.props?.children);
const button = (tree, text) => nodes(tree, node => node.type === 'button' && textOf(node).includes(text))[0];
const field = (tree, id) => nodes(tree, node => node.props?.id === id)[0];
const plain = value => JSON.parse(JSON.stringify(value));

const accounts = [{ id: 'a', name: '銀行A', balance: 100000, color: '#000' }, { id: 'b', name: '銀行B', balance: 50000, color: '#111' }];
const single = (id, label, startDate, extra = {}) => ({ id, label, type: 'expense', amount: 1000, category: '食費', accountId: 'a', startDate, recurring: false, ...extra });

test('やることは、14日以内を日付順（同じ日は残高不足が先）、次に残高の更新と返済、最後に先の不足を並べる', () => {
  const tasks = appContext().evaluate('homeTasks')({
    today: '2026-12-24',
    shortfalls: [{ account: accounts[0], date: '2026-12-28', balance: 1 }, { account: accounts[1], date: '2027-02-01', balance: 1 }],
    bills: [{ txId: 'c', label: 'カード', date: '2026-12-26', amount: 1 }, { txId: 'd', label: 'カード2', date: '2026-12-28', amount: 1 }],
    staleAccounts: [accounts[0]], unconfiguredRepayments: [{ id: 'l' }],
  });
  assert.deepEqual(plain(tasks.map(task => [task.kind, task.date || ''])), [
    ['bill', '2026-12-26'], ['shortfall', '2026-12-28'], ['bill', '2026-12-28'], ['stale', ''], ['repayment', ''], ['shortfall', '2027-02-01'],
  ]);
  assert.equal(appContext().evaluate('homeTasks')({ today: '2026-12-24', shortfalls: [], bills: [], staleAccounts: [], unconfiguredRepayments: [] }).length, 0);
});

test('よく使う取引は単発だけを回数の多い順に出し、定期・給与・借入・削除済み口座の取引は出さない', () => {
  const templates = appContext().evaluate('quickTemplates')([
    single('1', 'スーパー', '2026-12-01'), single('2', 'スーパー', '2026-12-20', { amount: 4300 }), single('3', '書店', '2026-12-22'),
    single('4', '家賃', '2026-12-01', { recurring: true }), single('5', '給与', '2026-12-25', { type: 'income', salary: {} }),
    single('6', '借入（X）', '2026-12-25', { type: 'income', loanId: 'l' }), single('7', '旧口座の店', '2026-12-23', { accountId: 'gone' }),
    { id: '8', label: '資金振替', type: 'transfer', amount: 5000, fromAccountId: 'a', toAccountId: 'b', startDate: '2026-12-10' },
  ], accounts);
  assert.deepEqual(plain(templates.map(item => [item.label, item.tx.amount])), [['スーパー', 4300], ['書店', 1000], ['銀行A→銀行B', 5000]]);
});

test('よく使う取引は最大6件', () => {
  const txs = Array.from({ length: 9 }, (_, i) => single(String(i), `店${i}`, `2026-12-0${i + 1}`));
  assert.equal(appContext().evaluate('quickTemplates')(txs, accounts).length, 6);
});

test('取引一覧は見出しごとに並べ替わり、次回予定のない取引は常に最後に置く', () => {
  const app = appContext(), sort = app.evaluate('sortTransactions');
  const txs = [single('1', 'い', '', { amount: 300 }), single('2', 'あ', '', { amount: 100, accountId: 'b' }), single('3', 'う', '', { amount: 200 })];
  const dates = { 1: '2027-01-05', 2: '', 3: '2026-12-28' };
  const order = (key, dir) => plain(sort(txs, key && { key, dir }, { accountName: tx => tx.accountId, nextDate: tx => dates[tx.id] }).map(tx => tx.id)).join('');
  assert.equal(order(null), '123');
  assert.equal(order('label', 'asc'), '213');
  assert.equal(order('amount', 'asc'), '231');
  assert.equal(order('amount', 'desc'), '132');
  assert.equal(order('account', 'asc'), '132');
  assert.equal(order('next', 'asc'), '312');
  assert.equal(order('next', 'desc'), '132');
  assert.equal(txs[0].id, '1', '元の配列は並べ替えない');
  const next = app.evaluate('nextSort');
  assert.deepEqual(plain(next(null, 'label')), { key: 'label', dir: 'asc' });
  assert.deepEqual(plain(next({ key: 'label', dir: 'asc' }, 'label')), { key: 'label', dir: 'desc' });
  assert.equal(next({ key: 'label', dir: 'desc' }, 'label'), null);
  assert.deepEqual(plain(next({ key: 'label', dir: 'desc' }, 'amount')), { key: 'amount', dir: 'asc' });
});

test('取引一覧の見出しを押すと行が並べ替わる', () => {
  const app = appContext();
  const props = { accounts, txs: [single('1', '高い', '2026-12-01', { amount: 900 }), single('2', '安い', '2026-12-02', { amount: 100 })], onChange() {}, onDelete() {} };
  const names = tree => nodes(nodes(tree, node => node.type === 'tbody')[0], node => node.type === 'tr').map(row => textOf(nodes(row, node => node.type === 'td')[0]));
  let tree = app.render('TxManager', props);
  assert.deepEqual(names(tree), ['高い', '安い']);
  const header = nodes(tree, node => node.type === 'th').find(node => textOf(node).includes('金額'));
  assert.equal(header.props['aria-sort'], 'none');
  button(header, '金額').props.onClick();
  tree = app.render('TxManager', props);
  assert.deepEqual(names(tree), ['安い', '高い']);
  assert.equal(nodes(tree, node => node.type === 'th').find(node => textOf(node).includes('金額')).props['aria-sort'], 'ascending');
});

test('Nキーは入力中・修飾キー・ダイアログ表示中には反応しない', () => {
  const is = appContext().evaluate('isAddShortcut');
  const event = (extra = {}, target = { tagName: 'BODY' }) => ({ key: 'n', target, ...extra });
  assert.equal(is(event(), false), true);
  assert.equal(is(event({ key: 'N' }), false), true);
  assert.equal(is(event({ key: 'Process', code: 'KeyN' }), false), true);
  assert.equal(is(event(), true), false);
  for (const extra of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { repeat: true }, { isComposing: true }, { defaultPrevented: true }, { key: 'm' }]) assert.equal(is(event(extra), false), false);
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) assert.equal(is(event({}, { tagName }), false), false);
  assert.equal(is(event({}, { tagName: 'DIV', isContentEditable: true }), false), false);
});

const forecast = Array.from({ length: 10 }, (_, i) => ({ date: `2099-01-${String(i + 1).padStart(2, '0')}`, a: i < 5 ? 100 : 50, b: 10, total: 0 }));
const tableProps = { accounts, fData: forecast, txEventMap: {}, periodMonths: 1, onMoveTx() {} };
const pressed = tree => nodes(tree, node => node.type === 'button' && node.props['aria-pressed'] === true).map(textOf).filter(text => ['日次', '変動日', '週次', '月次'].includes(text));

test('残高表は変動日で始まり、選んだ表示単位を次回も使う', () => {
  const app = appContext();
  assert.deepEqual(pressed(app.render('BalanceTable', tableProps)), ['変動日']);
  button(app.render('BalanceTable', tableProps), '月次').props.onClick();
  assert.deepEqual(pressed(appContext(app.storage).render('BalanceTable', tableProps)), ['月次']);
  assert.deepEqual(pressed(appContext().render('BalanceTable', { ...tableProps, periodMonths: 12 })), ['週次']);
  assert.deepEqual(pressed(appContext(new Map([['cf_balance_view', 'broken']])).render('BalanceTable', tableProps)), ['変動日']);
});

test('予定の移動中だけ日次になり、終わると元の表示に戻る。選択としては保存しない', () => {
  const app = appContext();
  nodes(app.render('BalanceTable', tableProps), node => node.type?.name === 'RowMenu').flatMap(node => node.props.items).find(item => item.label === '予定を移動').run();
  const moving = app.render('BalanceTable', tableProps);
  assert.deepEqual(pressed(moving), ['日次']);
  button(moving, '移動').props.onClick();
  assert.deepEqual(pressed(app.render('BalanceTable', tableProps)), ['変動日']);
  assert.equal(app.storage.has('cf_balance_view'), false);
});

test('追加画面のよく使う取引は1回押すと日付以外が入り、続けて追加すると口座と日付だけ残る', () => {
  const app = appContext(), saved = [];
  const props = { date: '2026-12-24', accounts, suggestions: [single('1', 'スーパー', '2026-12-01', { amount: 4300, accountId: 'b' })], onSave: (tx, options) => saved.push([tx, options]), onClose() {} };
  button(app.render('AddTxModal', props), 'スーパー').props.onClick();
  let tree = app.render('AddTxModal', props);
  assert.equal(field(tree, 'quick-label').props.value, 'スーパー');
  assert.equal(field(tree, 'quick-amount').props.value, '4300');
  assert.equal(field(tree, 'quick-account').props.value, 'b');
  assert.equal(field(tree, 'quick-start-date').props.value, '2026-12-24');
  button(tree, '続けて追加').props.onClick();
  assert.equal(saved[0][0].amount, 4300);
  assert.equal(saved[0][1].keepOpen, true);
  tree = app.render('AddTxModal', props);
  assert.equal(field(tree, 'quick-label').props.value, '');
  assert.equal(field(tree, 'quick-amount').props.value, '');
  assert.equal(field(tree, 'quick-account').props.value, 'b');
  button(tree, '続けて追加').props.onClick();
  assert.equal(saved.length, 1, '空のままでは登録しない');
});

test('取引の編集では、よく使う取引と続けて追加を出さない', () => {
  const tx = single('1', 'スーパー', '2026-12-01');
  const tree = appContext().render('AddTxModal', { date: tx.startDate, accounts, editTx: tx, suggestions: [tx], onSave() {}, onClose() {} });
  assert.equal(button(tree, '続けて追加'), undefined);
  assert.equal(field(tree, 'quick-templates'), undefined);
});

test('取引画面でもよく使う取引と続けて追加が使える', () => {
  const app = appContext();
  let list = [single('1', 'スーパー', '2026-12-01', { amount: 4300, accountId: 'b' })];
  const props = () => ({ accounts, txs: list, onChange: update => { list = update(list); }, onDelete() {} });
  button(app.render('TxManager', props()), '取引を追加').props.onClick();
  let tree = app.render('TxManager', props());
  assert.equal(field(tree, 'tx-label').props.autoFocus, true);
  button(field(tree, 'tx-templates'), 'スーパー').props.onClick();
  button(app.render('TxManager', props()), '続けて追加').props.onClick();
  assert.equal(list.length, 2);
  assert.equal(list[1].amount, 4300);
  assert.equal(list[1].recurring, false);
  tree = app.render('TxManager', props());
  assert.equal(field(tree, 'tx-label').props.value, '');
  assert.equal(field(tree, 'tx-account').props.value, 'b');
});
