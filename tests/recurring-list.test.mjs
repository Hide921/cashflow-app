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

const today = '2026-12-25';
const accounts = [{ id: 'a', name: '銀行A', balance: 1, color: '#111' }, { id: 'b', name: '銀行B', balance: 2, color: '#222' }];
const rent = extra => ({ id: 'rent', label: '家賃', type: 'expense', amount: 78000, category: '住居', accountId: 'a', recurring: true, frequency: 'monthly', startDate: '2026-06-27', overrides: {}, ...extra });
const dates = (tx, from, to, skipped = null) => plain(fn('expandRec')(tx, fn('parseISO')(from), fn('parseISO')(to), skipped).map(e => [fn('fmt')(e.date), Math.abs(e.amt)]));
const edit = (tx, field, text, skipped = []) => plain(fn('recurringCellEdit')(tx, field, text, { accounts, skippedKeys: new Set(skipped), today }));

test('日を変えると先の回が確定額ごと移り、過ぎた回は元の日付と額のまま残る', () => {
  const tx = rent({ overrides: { '2026-11-27': 77000, '2026-12-27': 80000, '2027-01-27': 90000 }, autoOverrides: { '2027-01-27': 90000 }, usageEstimates: { '2027-02-27': 5000 } });
  const next = edit(tx, 'day', '28').tx;
  assert.deepEqual(dates(next, '2026-06-01', '2027-03-31'), [['2026-06-27', 78000], ['2026-07-27', 78000], ['2026-08-27', 78000], ['2026-09-27', 78000], ['2026-10-27', 78000], ['2026-11-27', 77000], ['2026-12-28', 80000], ['2027-01-28', 90000], ['2027-02-28', 5000], ['2027-03-28', 78000]]);
  assert.deepEqual(next.autoOverrides, { '2027-01-28': 90000 });
  // もう一度変えても、過ぎた回は動かない。
  assert.deepEqual(dates(edit(next, 'day', '30').tx, '2026-10-01', '2027-01-31'), [['2026-10-27', 78000], ['2026-11-27', 77000], ['2026-12-30', 80000], ['2027-01-30', 90000]]);
});

test('新しい日が今月はもう過ぎているとき、まだ来ていない今月分は元の日に残る', () => {
  const result = edit(rent({ overrides: { '2026-12-27': 80000 } }), 'day', '5');
  assert.deepEqual(dates(result.tx, '2026-11-01', '2027-02-28'), [['2026-11-27', 78000], ['2026-12-27', 80000], ['2027-01-05', 78000], ['2027-02-05', 78000]]);
  assert.match(result.message, /次は 12\/27/);
});

test('今月分が過ぎたあとに日を遅らせても、今月もう一度引かれない', () => {
  assert.deepEqual(dates(edit(rent({ startDate: '2026-06-20' }), 'day', '28').tx, '2026-12-01', '2027-01-31'), [['2026-12-20', 78000], ['2027-01-28', 78000]]);
});

test('先に払った回と、個別に動かした回は、日を変えても元のまま', () => {
  const skipped = new Set(['rent_2026-12-27']);
  assert.deepEqual(dates(edit(rent(), 'day', '28', [...skipped]).tx, '2026-12-01', '2027-01-31', skipped), [['2027-01-28', 78000]]);
  assert.deepEqual(dates(edit(rent({ dateMoves: { '2026-12-27': '2026-12-30' } }), 'day', '28').tx, '2026-12-01', '2027-01-31'), [['2026-12-30', 78000], ['2027-01-28', 78000]]);
});

test('開始月にない日も選べ、回数は増えない', () => {
  const next = edit(rent(), 'day', '末日').tx;
  assert.deepEqual(dates(next, '2026-05-01', '2026-07-31').map(row => row[0]), ['2026-06-27', '2026-07-27']);
  assert.deepEqual(dates(next, '2026-12-01', '2027-02-28').map(row => row[0]), ['2026-12-31', '2027-01-31', '2027-02-28']);
  assert.deepEqual(dates(edit(next, 'day', '15').tx, '2026-05-01', '2026-06-30').map(row => row[0]), ['2026-06-27']);
});

test('終わりのある取引は、日を変えても回数が変わらない', () => {
  const months = tx => dates(tx, '2027-01-01', '2027-12-31').map(row => row[0]);
  assert.deepEqual(months(edit(rent({ endDate: '2027-02-27' }), 'day', '28').tx), ['2027-01-28', '2027-02-28']);
  assert.deepEqual(months(edit(rent({ endDate: '2027-03-20' }), 'day', '5').tx), ['2027-01-05', '2027-02-05']);
});

test('毎週は曜日、毎年は月日で変えられる', () => {
  // 2026-12-02 は水曜。金曜に変えると 12/25（今日）から金曜になる。
  const weekly = edit(rent({ frequency: 'weekly', startDate: '2026-12-02' }), 'day', '5').tx;
  assert.deepEqual(dates(weekly, '2026-12-20', '2027-01-08').map(row => row[0]), ['2026-12-23', '2027-01-01', '2027-01-08']);
  assert.deepEqual(dates(edit(rent({ frequency: 'yearly', startDate: '2026-05-31' }), 'day', '4/15').tx, '2026-01-01', '2027-12-31').map(row => row[0]), ['2026-05-31', '2027-04-15']);
});

test('読み取れない値は理由を返し、何も変えない', () => {
  for (const [field, text] of [['day', '0'], ['day', '32'], ['day', 'あ'], ['amount', '0'], ['amount', 'abc'], ['name', '  ']]) assert.ok(edit(rent(), field, text).error, `${field} ${text}`);
  assert.ok(edit(rent({ frequency: 'yearly' }), 'day', '2/30').error);
});

test('金額は次の回から変わり、名前と口座も直せる', () => {
  const result = edit(rent(), 'amount', '8.5万');
  assert.deepEqual(dates(result.tx, '2026-11-01', '2027-01-31'), [['2026-11-27', 78000], ['2026-12-27', 85000], ['2027-01-27', 85000]]);
  assert.match(result.message, /家賃.*12\/27.*¥85,000/);
  assert.equal(edit(rent(), 'name', ' 新居 ').tx.label, '新居');
  assert.equal(edit(rent(), 'account', 'b').tx.accountId, 'b');
  const transfer = rent({ type: 'transfer', accountId: '', fromAccountId: 'a', toAccountId: 'b' });
  assert.ok(edit(transfer, 'to', 'a').error);
});

const list = (txs, extra = {}) => { const page = appContext(), saved = [], props = { accounts, txs, skippedKeys: new Set(), onSave: (tx, message) => saved.push([plain(tx), message]), onEdit() {}, onRemove() {}, onOccurrence() {}, onAdd() {}, ...extra }; return { page, saved, props, draw: () => page.render('RecurringList', props) }; };
const order = tree => nodes(tree, node => node.props?.id?.startsWith('rec-name-')).map(node => node.props.value);

test('支出・収入・振替に分けて日の早い順に並べ、終わった取引はたたむ', () => {
  const { draw } = list([rent(), rent({ id: 'x', label: '管理費', startDate: '2026-06-08' }), rent({ id: 'i', label: '入金', type: 'income', startDate: '2026-06-01' }), rent({ id: 'old', label: '解約済み', endDate: '2026-08-31' })]);
  assert.deepEqual(order(draw()), ['管理費', '家賃', '入金']);
  assert.ok(textOf(nodes(draw(), node => node.type === 'details')).includes('解約済み'));
});

test('欄を離れると保存し、変えていなければ保存しない', () => {
  const { draw, saved } = list([rent()]);
  byId(draw(), 'rec-amount-rent').props.onBlur({ target: { value: '78,000' } });
  assert.equal(saved.length, 0);
  byId(draw(), 'rec-amount-rent').props.onChange({ target: { value: '80000' } });
  assert.equal(byId(draw(), 'rec-amount-rent').props.value, '80000');
  byId(draw(), 'rec-amount-rent').props.onBlur({ target: { value: '80000' } });
  assert.equal(fn('currentAmount')(saved[0][0]), 80000);
});

test('読み取れない値は保存せずに欄へ残し、Esc で打つ前に戻す', () => {
  const { draw, saved } = list([rent()]);
  byId(draw(), 'rec-day-rent').props.onChange({ target: { value: '40' } });
  byId(draw(), 'rec-day-rent').props.onBlur({ target: { value: '40' } });
  assert.equal(saved.length, 0);
  assert.equal(byId(draw(), 'rec-day-rent').props.value, '40');
  assert.equal(byId(draw(), 'rec-day-rent').props['aria-invalid'], 'true');
  byId(draw(), 'rec-day-rent').props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {}, nativeEvent: {}, target: { value: '40', blur() { byId(draw(), 'rec-day-rent').props.onBlur({ target: { value: '40' } }); } } });
  assert.equal(byId(draw(), 'rec-day-rent').props.value, '27');
  assert.equal(saved.length, 0);
});

test('Enter と矢印で同じ列を移り、日本語の変換中は動かない', () => {
  const { page, draw } = list([rent(), rent({ id: 'x', startDate: '2026-06-08' }), rent({ id: 'i', type: 'income', startDate: '2026-06-01' })]);
  const press = (id, key, extra = {}) => byId(draw(), id).props.onKeyDown({ key, preventDefault() {}, stopPropagation() {}, nativeEvent: {}, target: { blur() {} }, ...extra });
  press('rec-amount-x', 'Enter'); press('rec-amount-rent', 'ArrowDown'); press('rec-amount-rent', 'Enter', { shiftKey: true });
  press('rec-name-x', 'Enter', { nativeEvent: { isComposing: true } });
  assert.deepEqual(page.focused, ['rec-amount-rent', 'rec-amount-i', 'rec-amount-x']);
});

test('触っている間は並びを変えず、離れたら日付順に戻す', () => {
  const { draw, props } = list([rent({ id: 'x', label: '管理費', startDate: '2026-06-08' }), rent()]);
  draw();
  byId(draw(), 'recurring-list').props.onFocus();
  props.txs = [rent({ id: 'x', label: '管理費', startDate: '2026-06-28' }), rent()];
  assert.deepEqual(order(draw()), ['管理費', '家賃']);
  byId(draw(), 'recurring-list').props.onBlur({ relatedTarget: null, currentTarget: { contains: () => false } });
  assert.deepEqual(order(draw()), ['家賃', '管理費']);
});

test('次の回の額がいつもと違うときだけ「次回」を出し、押すとその回を直せる', () => {
  const day = fn('nextOccurrence')(rent()), opened = [];
  const { draw } = list([rent({ overrides: { [day]: 34491 } }), rent({ id: 'x' })], { onOccurrence: (tx, date) => opened.push([tx.id, date]) });
  // PC とスマホで置き場所が違うため、1行に2つ描いて片方を隠す。
  const hints = nodes(draw(), node => node.type === 'li').map(row => nodes(row, node => node.type === 'button' && textOf(node).startsWith('次回')).map(node => node.props.className.split(' ').filter(name => name.includes('hidden') || name === 'lg:block').join(' ')));
  assert.deepEqual(hints.sort((a, b) => b.length - a.length), [['hidden lg:block', 'lg:hidden'], []]);
  button(draw(), '次回 ¥34,491').props.onClick();
  assert.deepEqual(opened, [['rent', day]]);
});

test('取引画面の「定期」で一覧に切り替わり、選んだ表示を覚える', () => {
  const page = appContext(), props = { accounts, txs: [rent()], onChange() {}, onDelete() {}, addToast() {}, skippedKeys: new Set() };
  assert.equal(named(page.render('TxManager', props), 'RecurringList').length, 0);
  button(page.render('TxManager', props), '定期').props.onClick();
  assert.equal(named(page.render('TxManager', props), 'RecurringList').length, 0 + 1);
  assert.equal(named(appContext(page.stored).render('TxManager', props), 'RecurringList').length, 1);
});

test('続けて直したお知らせは最新の1枚だけ見せ、元に戻すと1つ前が出る', () => {
  const undo = (id, group) => ({ id, message: `変更${id}`, type: 'success', action: { label: '元に戻す', run() {}, group } });
  const shown = toasts => nodes(fn('Toast')({ toasts, onAction() {} }), node => node.props?.role === 'status').map(node => textOf(node).replace('元に戻す', ''));
  const toasts = [undo(1, 'recurring'), undo(2, 'recurring'), undo(3), undo(4, 'recurring')];
  assert.deepEqual(shown(toasts), ['変更3', '変更4']);
  assert.deepEqual(shown(toasts.slice(0, 3)), ['変更2', '変更3']);
});

test('日を月末へ変えて外した最初の回は、ほかの画面で直しても戻らない', () => {
  const next = edit(rent(), 'day', '31').tx;
  assert.deepEqual(next.paidDates, ['2026-05-31']);
  assert.deepEqual(plain(fn('stripLoanScheduleFields')(next)), next);
  assert.equal('paidDates' in fn('stripLoanScheduleFields')({ ...next, loanPlan: true }), false);
});
