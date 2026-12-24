import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.search(/<script>\s*const \{ useState/);
const end = html.indexOf('</script>', start);
const source = html.slice(html.indexOf('>', start) + 1, end).replace(/ReactDOM\.createRoot[\s\S]*$/, '');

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
  const context = {
    React, console, setTimeout, URLSearchParams, supabase: { createClient: () => ({}) },
    localStorage: { getItem: () => null, setItem() {} },
    window: { location: { hostname: 'localhost', search: '' }, matchMedia: () => ({ matches: false }), innerWidth: 1920, innerHeight: 950 },
    navigator: { maxTouchPoints: 0 },
    document: { addEventListener() {}, removeEventListener() {}, querySelector: () => null, getElementById: () => null },
  };
  runInNewContext(source, context);
  const evaluate = code => runInNewContext(code, context);
  return { evaluate, render: (name, props) => { stateCursor = 0; refCursor = 0; return evaluate(name)(props); } };
}
const app = appContext(), fn = name => app.evaluate(name);
const plain = value => JSON.parse(JSON.stringify(value));
const nodes = (root, match) => Array.isArray(root) ? root.flatMap(item => nodes(item, match))
  : !root || typeof root !== 'object' ? [] : [...(match(root) ? [root] : []), ...nodes(root.props?.children, match)];
const textOf = root => Array.isArray(root) ? root.map(textOf).join('') : root == null || typeof root === 'boolean' ? '' : typeof root !== 'object' ? String(root) : textOf(root.props?.children);
const button = (tree, text) => nodes(tree, node => node.type === 'button' && textOf(node).includes(text))[0];
const field = (tree, id) => nodes(tree, node => node.props?.id === id)[0];
const named = (tree, name) => nodes(tree, node => node.type?.name === name)[0];

const rent = extra => ({ id: 'rent', label: '家賃', type: 'expense', amount: 78000, category: '住居', accountId: 'a', recurring: true, frequency: 'monthly', startDate: '2026-06-27', overrides: {}, ...extra });
const amounts = (tx, from, to, skipped = null) => plain(fn('expandRec')(tx, fn('parseISO')(from), fn('parseISO')(to), skipped).map(e => [fn('fmt')(e.date), Math.abs(e.amt)]));
const accounts = [{ id: 'a', name: '銀行A', balance: 100000, color: '#000' }];
const shift = days => fn('fmt')(fn('addDays')(fn('todayD')(), days));

test('この回から先ずっとは、過去の額を変えずに先の額だけ変える', () => {
  const tx = rent(), next = fn('changeAmountFrom')(tx, '2027-01-27', 85000);
  assert.deepEqual(amounts(next, '2026-11-01', '2027-03-31'), [['2026-11-27', 78000], ['2026-12-27', 78000], ['2027-01-27', 85000], ['2027-02-27', 85000], ['2027-03-27', 85000]]);
  assert.equal(next.amount, 78000);
  assert.equal(tx.amountSteps, undefined);
  assert.equal(fn('occurrenceAmount')(next, '2026-12-27'), 78000);
  assert.equal(fn('occurrenceAmount')(next, '2027-02-27'), 85000);
});

test('後から決めた「先ずっと」は、それより先の切り替えを置き換え、最初の回からなら元の額を直す', () => {
  const twice = fn('changeAmountFrom')(fn('changeAmountFrom')(rent(), '2027-03-27', 90000), '2027-01-27', 85000);
  assert.deepEqual(amounts(twice, '2027-03-01', '2027-04-30'), [['2027-03-27', 85000], ['2027-04-27', 85000]]);
  assert.equal('amountSteps' in fn('changeAmountFrom')(twice, '2027-01-27', 78000), false);
  const first = fn('changeAmountFrom')(twice, '2026-06-27', 80000);
  assert.equal(first.amount, 80000);
  assert.equal('amountSteps' in first, false);
});

test('営業日の調整・日付の移動・引落日の変更があっても、切り替わる月はずれない', () => {
  // 2027-01-31 は日曜。前営業日は 1/29、翌営業日は 2/1。
  const prev = fn('changeAmountFrom')(rent({ startDate: '2026-08-31', adjustBizDay: 'prev' }), '2027-01-29', 85000);
  assert.deepEqual(amounts(prev, '2026-12-01', '2027-02-27').map(row => row[1]), [78000, 85000, 85000]);
  const next = fn('changeAmountFrom')(rent({ startDate: '2026-08-31', adjustBizDay: 'next' }), '2027-02-01', 85000);
  assert.deepEqual(amounts({ ...next, adjustBizDay: '' }, '2026-12-01', '2027-02-28').map(row => row[1]), [78000, 85000, 85000]);
  const stepped = fn('changeAmountFrom')(rent(), '2027-01-27', 85000);
  assert.deepEqual(amounts({ ...stepped, startDate: '2026-06-05' }, '2026-12-01', '2027-01-31'), [['2026-12-05', 78000], ['2027-01-05', 85000]]);
  // 12月分を1月に、1月分を12月に動かしても、元の月の額のまま。
  const moved = { ...stepped, dateMoves: { '2026-12-27': '2027-01-04' } };
  assert.deepEqual(amounts(moved, '2027-01-01', '2027-01-31'), [['2027-01-04', 78000], ['2027-01-27', 85000]]);
  assert.equal(fn('occurrenceAmount')(moved, '2027-01-04'), 78000);
  const fromMoved = fn('changeAmountFrom')({ ...rent(), dateMoves: { '2026-12-27': '2027-01-04' } }, '2027-01-04', 81000);
  assert.deepEqual(amounts(fromMoved, '2026-11-01', '2027-01-31').map(row => row[1]), [78000, 81000, 81000]);
});

test('毎週の取引も、選んだ回から変わる', () => {
  const next = fn('changeAmountFrom')(rent({ frequency: 'weekly', startDate: '2026-12-01', amount: 1000 }), '2026-12-15', 1200);
  assert.deepEqual(amounts(next, '2026-12-01', '2026-12-23').map(row => row[1]), [1000, 1000, 1200, 1200]);
});

test('月あたりの合計と「今の額」は次の回の額を使う', () => {
  const today = fn('todayStr')();
  const tx = rent({ startDate: fn('fmt')(fn('addMonths')(fn('todayD')(), -3)) });
  const next = fn('changeAmountFrom')(tx, today, 85000);
  assert.equal(fn('currentAmount')(next), 85000);
  assert.equal(fn('monthlyEquivalent')(next), 85000);
  assert.equal(fn('currentAmount')({ ...tx, endDate: tx.startDate }), 78000);
  assert.equal(fn('currentAmount')({ amount: 500, recurring: false }), 500);
});

test('1回の変更は、日付だけなら確定にせず、金額を保存すると同じ額でも確定になる', () => {
  const date = shift(10), tx = rent({ startDate: date }), edit = fn('editOccurrence');
  const moved = edit(tx, date, { amount: 78000, toDate: shift(12) }).transaction;
  assert.deepEqual(plain(moved.overrides), {});
  assert.equal(edit(tx, date, { amount: 78000, toDate: date, confirm: true }).transaction.overrides[date], 78000);
});

test('先ずっとの変更は、金額が毎回変わる引落や見込みの入った回だけ確定額にもする', () => {
  const date = shift(10), edit = fn('editOccurrence'), base = { startDate: date };
  const plainTx = edit(rent(base), date, { amount: 80000, onward: true }).transaction;
  assert.deepEqual([plainTx.amount, plain(plainTx.overrides)], [80000, {}]);
  const card = edit(rent({ ...base, label: 'カード', usageEstimates: { [date]: 90000 } }), date, { amount: 80000, onward: true }).transaction;
  assert.equal(fn('occurrenceAmount')(card, date), 80000);
  assert.equal(fn('unconfirmedVariableBills')([card]).length, 0);
  assert.match(edit(rent({ ...base, loanPlan: true }), date, { amount: 1, onward: true }).error, /借入/);
});

test('カードの見込みは、切り替え後の額より大きいときだけ使う', () => {
  const tx = fn('changeAmountFrom')(rent(), '2027-01-27', 85000);
  assert.equal(amounts({ ...tx, usageEstimates: { '2027-01-27': 90000 } }, '2027-01-01', '2027-01-31')[0][1], 90000);
  assert.equal(amounts({ ...tx, overrides: { '2027-01-27': 70000 } }, '2027-01-01', '2027-01-31')[0][1], 70000);
});

test('編集で金額を変えると次の回から変わり、選んだときだけ過去も直る', () => {
  const edit = fn('editedAmount'), tx = rent(), at = { today: '2026-12-28' };
  const next = edit(tx, tx, 85000, at);
  assert.deepEqual(amounts(next, '2026-12-01', '2027-01-31').map(row => row[1]), [78000, 85000]);
  const all = edit(next, next, 86000, { ...at, all: true });
  assert.deepEqual([all.amount, 'amountSteps' in all], [86000, false]);
  // 名前だけの変更では、額の切り替えをそのまま残す。
  const renamed = edit(next, { ...next, label: '新しい家賃' }, 85000, at);
  assert.deepEqual([renamed.amount, plain(renamed.amountSteps)], [78000, plain(next.amountSteps)]);
  const once = edit(next, { ...next, recurring: false }, 85000, at);
  assert.deepEqual([once.amount, 'amountSteps' in once], [85000, false]);
  assert.equal(edit(null, { recurring: true }, 5, at).amount, 5);
});

test('まとめて入力の行は、その月の定期取引だけを日付順に出す', () => {
  const txs = [rent(), rent({ id: 'gas', label: 'ガス', amount: 5400, startDate: '2026-06-05' }), rent({ id: 'loan', loanPlan: true }),
    rent({ id: 'one', recurring: false, startDate: '2027-01-10' }), rent({ id: 'paid', startDate: '2026-06-08' }), rent({ id: 'ended', endDate: '2026-12-31' })];
  const rows = fn('recurringAmountRows')(txs, '2027-01', new Set(['paid_2027-01-08']));
  assert.deepEqual(plain(rows.map(row => [row.tx.id, row.date, row.amount, row.confirmed])), [['gas', '2027-01-05', 5400, false], ['rent', '2027-01-27', 78000, false]]);
  assert.equal(fn('amountEntryMonth')(txs, new Set(), '2026-12-28'), '2027-01');
  assert.equal(fn('amountEntryMonth')([], new Set(), '2026-12-28'), '2026-12');
});

test('まとめて入力は、月をまたいで入れた金額を1回で保存し、空欄は変えない', () => {
  const page = appContext(), txs = [rent(), rent({ id: 'gas', label: 'ガス', amount: 5400, startDate: '2026-06-05' })];
  let saved = null;
  const render = () => page.render('RecurringAmountsDialog', { txs, accounts, skippedKeys: new Set(), initialMonth: '2027-01', onSave: list => { saved = list; }, onClose() {} });
  assert.equal(button(render(), '保存').props.disabled, true);
  field(render(), 'amount-gas_2027-01-05').props.onChange({ target: { value: '6,120' } });
  button(render(), '›').props.onClick();
  field(render(), 'amount-rent_2027-02-27').props.onChange({ target: { value: 'あ' } });
  assert.equal(button(render(), '保存').props.disabled, true);
  field(render(), 'amount-rent_2027-02-27').props.onChange({ target: { value: '8万' } });
  button(render(), '2件を保存').props.onClick();
  assert.deepEqual(plain(saved), [{ txId: 'gas', date: '2027-01-05', amount: 6120 }, { txId: 'rent', date: '2027-02-27', amount: 80000 }]);
  const next = fn('applyOccurrenceAmounts')(txs, saved);
  assert.deepEqual(plain(next.map(tx => tx.overrides)), [{ '2027-02-27': 80000 }, { '2027-01-05': 6120 }]);
});

test('直す画面は金額が選択された状態で開き、範囲を選んで保存できる', () => {
  const page = appContext(), date = shift(10), tx = rent({ startDate: fn('fmt')(fn('addMonths')(fn('parseISO')(date), -2)) });
  let saved = null, selected = 0;
  const render = () => page.render('OccurrenceDialog', { tx, date, skippedKeys: new Set(), onSave: value => { saved = value; }, onClose() {} });
  const input = field(render(), 'occurrence-amount');
  assert.equal(input.props.autoFocus, true);
  input.props.onFocus({ target: { select() { selected++; } } });
  assert.equal(selected, 1);
  input.props.onChange({ target: { value: '85000' } });
  field(render(), 'occurrence-scope-onward').props.onChange();
  nodes(render(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.equal(fn('occurrenceAmount')(saved, date), 85000);
  assert.equal(saved.amount, 78000);
  const loan = appContext().render('OccurrenceDialog', { tx: { ...tx, loanPlan: true }, date, skippedKeys: new Set(), onSave() {}, onClose() {} });
  assert.equal(field(loan, 'occurrence-scope-onward'), undefined);
});

test('取引一覧の金額を押すと、定期は直す画面、単発は編集が開く', () => {
  const page = appContext(), txs = [rent({ startDate: shift(3) }), rent({ id: 'one', label: '本', recurring: false, startDate: shift(1), amount: 900 })];
  const render = () => page.render('TxManager', { accounts, txs, onChange() {}, onDelete() {}, addToast() {}, skippedKeys: new Set() });
  nodes(render(), node => node.type === 'button' && node.props['aria-label'] === '家賃の金額を直す')[0].props.onClick();
  assert.equal(named(render(), 'OccurrenceDialog').props.date, shift(3));
  nodes(render(), node => node.type === 'button' && node.props['aria-label'] === '本の金額を直す')[0].props.onClick();
  assert.match(textOf(render()), /「本」を編集/);
  button(render(), '金額をまとめて入力').props.onClick();
  assert.ok(named(render(), 'RecurringAmountsDialog'));
});

test('ホームからの登録でも土日祝の調整を保存し、編集では過去の額を守る', () => {
  const page = appContext();
  let saved = null;
  const render = extra => page.render('AddTxModal', { date: shift(1), accounts, onSave: tx => { saved = tx; }, onClose() {}, ...extra });
  field(render(), 'quick-label').props.onChange({ target: { value: '電気' } });
  field(render(), 'quick-amount').props.onChange({ target: { value: '9200' } });
  field(render(), 'quick-recurring').props.onChange({ target: { checked: true } });
  button(render(), '翌営業日').props.onClick();
  nodes(render(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual([saved.adjustBizDay, saved.recurring, saved.amount], ['next', true, 9200]);

  const editing = appContext(), tx = rent({ startDate: fn('fmt')(fn('addMonths')(fn('todayD')(), -3)), adjustBizDay: 'prev' });
  const edit = () => editing.render('AddTxModal', { date: tx.startDate, accounts, editTx: tx, onSave: value => { saved = value; }, onClose() {} });
  field(edit(), 'quick-amount').props.onChange({ target: { value: '85000' } });
  assert.equal(field(edit(), 'quick-amount-all').props.checked, false);
  nodes(edit(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual([saved.amount, saved.adjustBizDay, fn('currentAmount')(saved)], [78000, 'prev', 85000]);
});

test('バックアップは額の切り替えも検査して復元する', () => {
  const data = amountSteps => ({ accounts: [], transactions: [rent({ amountSteps })] });
  assert.equal(fn('validateBackup')(data({ '2027-01-01': 85000 })).transactions[0].amountSteps['2027-01-01'], 85000);
  assert.throws(() => fn('validateBackup')(data({ x: 1 })));
});

test('借入につないだ定期取引は、額の切り替えを使って残高まで返済し、残高で返済額が決まる借入では切り替えを使わない', () => {
  const first = shift(5), tx = rent({ startDate: first, amount: 10000 });
  const second = fn('nextOccurrence')(tx, shift(6)), stepped = fn('changeAmountFrom')(tx, second, 20000);
  const loan = { id: 'l', name: '借入', balance: 45000, repaymentTransactionId: 'rent', repaymentMethod: 'monthly' };
  const total = plans => amounts(plans[0], shift(0), shift(400)).map(row => row[1]);
  assert.deepEqual(total(fn('withLoanRepaymentPlans')([stepped], [loan], accounts)), [10000, 20000, 15000]);
  const tiered = fn('withLoanRepaymentPlans')([stepped], [{ ...loan, paymentTiers: [{ upTo: 100000, amount: 5000 }] }], accounts)[0];
  assert.equal(tiered.amountSteps, undefined);
  assert.match(fn('editOccurrence')({ ...tiered, slideComputed: tiered.slideComputed || {} }, first, { amount: 1, onward: true }).error, /借入/);
});

test('まとめて入力は、過ぎた回を飛ばして、これから来る回から始まる', () => {
  const past = rent({ id: 'past', startDate: '2026-06-01' }), today = fn('todayStr')();
  const later = rent({ id: 'later', startDate: today });
  const tree = appContext().render('RecurringAmountsDialog', { txs: [past, later], accounts, skippedKeys: new Set(), initialMonth: today.slice(0, 7), onSave() {}, onClose() {} });
  const focused = nodes(tree, node => node.type === 'input' && node.props.autoFocus);
  assert.equal(focused.length, 1);
  assert.ok(focused[0].props.id.slice(-10) >= today);
});

test('確定した次回の額を一覧に出し、編集では確定済みの回が残ることを伝える', () => {
  const date = shift(3), tx = rent({ startDate: fn('fmt')(fn('addMonths')(fn('parseISO')(date), -2)), overrides: { [date]: 58300 } });
  assert.match(textOf(appContext().render('TxManager', { accounts, txs: [tx], onChange() {}, onDelete() {}, addToast() {} })), /（確定 ¥58,300）/);
  const note = amount => textOf(fn('amountChangeNote')('x', tx, { ...tx, amount }, false, () => {}));
  assert.match(note('90000'), /確定済みの金額（先の1件）はそのまま/);
  assert.equal(note('78000'), '');
});
