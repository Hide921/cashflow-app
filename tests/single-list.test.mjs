import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.search(/<script>\s*const \{ useState/);
const source = html.slice(html.indexOf('>', start) + 1, html.indexOf('</script>', start)).replace(/ReactDOM\.createRoot[\s\S]*$/, '');
function appContext(stored = {}) {
  const state = [], refs = [], focused = [];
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
    localStorage: { getItem: key => stored[key] ?? null, setItem(key, value) { stored[key] = value; } },
    window: { location: { hostname: 'localhost', search: '' }, matchMedia: () => ({ matches: false }), innerWidth: 1920, innerHeight: 950 },
    navigator: { maxTouchPoints: 0 },
    document: { addEventListener() {}, removeEventListener() {}, querySelector: () => null, getElementById: id => ({ focus() { focused.push(id); }, blur() {} }) } };
  runInNewContext(source, context);
  const evaluate = code => runInNewContext(code, context);
  return { evaluate, focused, stored, render: (name, props) => { stateCursor = 0; refCursor = 0; return evaluate(name)(props); } };
}
const app = appContext(), fn = name => app.evaluate(name), plain = value => JSON.parse(JSON.stringify(value));
const nodes = (root, match) => Array.isArray(root) ? root.flatMap(item => nodes(item, match))
  : !root || typeof root !== 'object' ? [] : [...(match(root) ? [root] : []), ...nodes(root.props?.children, match)];
const textOf = root => Array.isArray(root) ? root.map(textOf).join('') : root == null || typeof root === 'boolean' ? '' : typeof root !== 'object' ? String(root) : textOf(root.props?.children);
const byId = (tree, id) => nodes(tree, node => node.props?.id === id)[0];
const button = (tree, text) => nodes(tree, node => node.type === 'button' && textOf(node).includes(text))[0];
const named = (tree, name) => nodes(tree, node => node.type?.name === name);

// 日付は実行する日に左右されるため、今日からの日数で作る。
const today = fn('todayStr')(), shift = days => fn('fmt')(fn('addDays')(fn('todayD')(), days));
const accounts = [{ id: 'a', name: '銀行A', balance: 1, color: '#111' }, { id: 'b', name: '銀行B', balance: 2, color: '#222' }];
const one = extra => ({ id: 'one', label: '本', type: 'expense', amount: 900, category: '教育', accountId: 'a', recurring: false, startDate: '2026-12-28', note: 'x', ...extra });
const edit = (tx, field, text, skipped = []) => plain(fn('singleCellEdit')(tx, field, text, { accounts, skippedKeys: new Set(skipped) }));
const leave = value => ({ target: { value } });

test('日付は月日でも日だけでも打て、年は近いほうになる', () => {
  const date = (current, text) => fn('singleDate')(current, text);
  assert.deepEqual(['12/5', '12.5', '１２月５日', '1205', '5', '2026/12/5'].map(text => date('2026-12-28', text)), Array(6).fill('2026-12-05'));
  assert.equal(date('2026-12-28', '1/5'), '2027-01-05');
  assert.equal(date('2027-01-05', '12/28'), '2026-12-28');
  assert.equal(date('2026-12-28', '2028/2/29'), '2028-02-29');
  assert.deepEqual(['', 'あ', '13/1', '2/30', '0', '32', '12345'].map(text => date('2026-12-28', text)), Array(7).fill(''));
});

test('1つの欄だけを直し、ほかの内容は残す', () => {
  assert.deepEqual(edit(one(), 'amount', '1,200円').tx, one({ amount: 1200 }));
  assert.deepEqual(edit(one(), 'day', '1/5').tx, one({ startDate: '2027-01-05' }));
  assert.deepEqual(edit(one(), 'name', ' 雑誌 ').tx, one({ label: '雑誌' }));
  assert.deepEqual(edit(one(), 'account', 'b').tx, one({ accountId: 'b' }));
  for (const [field, text] of [['amount', '0'], ['amount', 'abc'], ['day', '2/30'], ['name', ' ']]) assert.ok(edit(one(), field, text).error, `${field} ${text}`);
  assert.ok(edit(one({ type: 'transfer', accountId: '', fromAccountId: 'a', toAccountId: 'b' }), 'to', 'a').error);
});

test('先に払った予定は、日付を変えて予定に戻してしまわない', () => {
  assert.match(edit(one(), 'day', '30', ['one_2026-12-28']).error, /先に払った/);
  assert.equal(edit(one(), 'amount', '950', ['one_2026-12-28']).tx.amount, 950);
});

test('これからは早い順、過ぎた分は月ごとに新しい順で並べる', () => {
  const txs = ['2027-01-05', '2026-12-28', '2026-12-26', '2026-12-10', '2026-12-20', '2026-11-03', '2025-11-03'].map(startDate => one({ id: startDate, startDate }));
  const groups = plain(fn('singleGroups')(txs, undefined, '2026-12-26')).map(group => [group.label, group.rows.map(tx => tx.id)]);
  assert.deepEqual(groups, [['これから', ['2026-12-26', '2026-12-28', '2027-01-05']], ['12月', ['2026-12-20', '2026-12-10']], ['11月', ['2026-11-03']], ['2025年11月', ['2025-11-03']]]);
});

const list = (txs, extra = {}) => { const page = appContext(), saved = [], props = { accounts, txs, onSave: (tx, message) => { saved.push([plain(tx), message]); props.txs = props.txs.map(item => item.id === tx.id ? tx : item); }, onEdit() {}, onRemove() {}, ...extra }; return { page, saved, props, draw: () => page.render('SingleList', props) }; };
const ids = tree => nodes(tree, node => node.props?.id?.startsWith('one-name-')).map(node => node.props.id.slice(9));

test('前の月はたたんでおき、見出しで開く。探しているときは全部開く', () => {
  const txs = [one({ id: 'next', startDate: shift(3) }), one({ id: 'old', startDate: shift(-70) })];
  const { draw } = list(txs);
  assert.deepEqual(ids(draw()), ['next']);
  nodes(draw(), node => node.type === 'button' && node.props['aria-expanded'] === false)[0].props.onClick();
  assert.deepEqual(ids(draw()), ['next', 'old']);
  assert.deepEqual(ids(list(txs, { showAll: true }).draw()), ['next', 'old']);
});

test('触っている間は行を動かさず、離れたら移した月を開いて見せる', () => {
  const { draw, saved } = list([one({ id: 'x', startDate: shift(3) }), one({ id: 'y', startDate: shift(5) })]);
  const past = shift(-70);
  draw();
  byId(draw(), 'single-list').props.onFocus();
  byId(draw(), 'one-day-x').props.onBlur(leave(past.replace(/-/g, '/')));
  assert.equal(saved[0][0].startDate, past);
  assert.deepEqual(ids(draw()), ['x', 'y']);
  byId(draw(), 'single-list').props.onBlur({ relatedTarget: null, currentTarget: { contains: () => false } });
  draw();
  assert.deepEqual(ids(draw()), ['y', 'x']);
});

test('変えていなければ保存せず、読み取れない値は理由と一緒に残す', () => {
  const { draw, saved } = list([one({ startDate: today })]);
  byId(draw(), 'one-amount-one').props.onBlur(leave('900'));
  byId(draw(), 'one-day-one').props.onBlur(leave('99'));
  assert.equal(saved.length, 0);
  assert.equal(byId(draw(), 'one-day-one').props.value, '99');
  assert.match(textOf(nodes(draw(), node => node.props?.role === 'alert')), /12\/28 のように/);
});

test('Enter は開いている月の行だけを移り、最後の行では欄を離れる', () => {
  const { page, draw } = list([one({ id: 'x', startDate: shift(1) }), one({ id: 'y', startDate: shift(2) }), one({ id: 'old', startDate: shift(-70) })]);
  let left = 0;
  const press = id => byId(draw(), id).props.onKeyDown({ key: 'Enter', preventDefault() {}, stopPropagation() {}, nativeEvent: {}, target: { blur() { left++; } } });
  press('one-amount-x'); press('one-amount-y');
  assert.deepEqual([page.focused, left], [['one-amount-y'], 1]);
});

test('取引画面の「単発」で一覧になり、直した内容は元に戻せる形で保存する', () => {
  const page = appContext(), undo = [];
  const props = { accounts, txs: [one({ startDate: today }), one({ id: 'rent', label: '家賃', recurring: true, frequency: 'monthly' })], skippedKeys: new Set(), onDelete() {}, addToast() {},
    onChange: update => { props.txs = update(props.txs); }, withUndo: (message, run, group) => { undo.push(group); run(); } };
  button(page.render('TxManager', props), '単発').props.onClick();
  const shown = named(page.render('TxManager', props), 'SingleList')[0];
  assert.deepEqual(plain(shown.props.txs.map(tx => tx.id)), ['one']);
  shown.props.onSave({ ...props.txs[0], amount: 1200 }, '直しました');
  assert.deepEqual([props.txs.map(tx => tx.amount), undo], [[1200, 900], ['single']]);
  assert.equal(named(page.render('TxManager', props), 'RecurringList').length, 0);
});

test('「これから」の支出に、先に払った分と収入を含めない', () => {
  const { draw } = list([one({ id: 'x', startDate: shift(2), amount: 700 }), one({ id: 'y', startDate: shift(3), amount: 5000 }), one({ id: 'z', type: 'income', startDate: shift(3), amount: 9000 })], { skippedKeys: new Set([`y_${shift(3)}`]) });
  assert.match(textOf(nodes(draw(), node => node.type === 'h3')[0]), /これから3.*支出 ¥700$/);
});
