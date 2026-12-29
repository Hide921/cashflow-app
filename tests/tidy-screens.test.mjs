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
    window: { location: { hostname: 'localhost', search: '' }, matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {}, innerWidth: 1920, innerHeight: 950, scrollTo() {}, confirm: () => true },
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

const accounts = [{ id: 'a', name: '銀行A', balance: 100000, color: '#000', balanceAsOf: shift(-6) }, { id: 'b', name: '銀行B', balance: 5, color: '#111', balanceAsOf: shift(0) }];
const menuItem = (tree, menu, label) => named(tree, 'RowMenu') && nodes(tree, node => node.type?.name === 'RowMenu' && node.props.label.includes(menu))[0]?.props.items.find(item => item.label === label);
const card = extra => ({ id: 'l', name: 'カードローン', lender: '見本銀行', loanType: 'card', repaymentMethod: 'monthly', balance: 420000, creditLimit: 500000, interestRate: 14.8, monthlyPayment: 10000, nextPaymentDate: shift(10), repaymentAccountId: 'a', payments: [], ...extra });

test('残高表は説明文を出さず、ふだん使わない切り替えを「…」に入れる', () => {
  const page = appContext(), props = { accounts, fData: [0, 1, 2].map(n => ({ date: shift(n), a: 100 - n, b: 5 })), txEventMap: {}, periodMonths: 1, onMoveTx() {}, onToggleAcc() {}, onCellClick() {} };
  const tree = page.render('BalanceTable', props);
  assert.doesNotMatch(textOf(tree), /数字を押すと|表示単位|増減を表示/);
  assert.equal(button(tree, '予定を移動'), undefined);
  assert.equal(button(tree, '表示口座'), undefined);
  menuItem(tree, '残高表', '予定を移動').run();
  const moving = page.render('BalanceTable', props);
  assert.ok(button(moving, '移動を終了'));
  assert.equal(menuItem(moving, '残高表', '予定を移動'), undefined);
});

test('口座を隠しているあいだは、隠していることが見える', () => {
  const props = { accounts, fData: [{ date: shift(0), a: 100, b: 5 }], txEventMap: {}, periodMonths: 1, onToggleAcc() {}, hiddenAccIds: new Set(['b']) };
  assert.ok(button(appContext().render('BalanceTable', props), '表示口座 1/2'));
});

test('ホームは短い補足だけを出し、残高の古さと入力額は残す', () => {
  const page = appContext(), tx = { id: 'book', label: '書籍', type: 'expense', amount: 2200, accountId: 'a', recurring: false, startDate: shift(0), category: '娯楽' };
  const tree = page.render('Dashboard', { accounts, txs: [tx], loans: [], onUpdAcc() {}, onUpdAccs() {}, onNavigate() {}, onAddTx() {}, onUpdTx() {}, skippedKeys: new Set() });
  const text = textOf(tree) + textOf(appContext().render('BalanceTable', named(tree, 'BalanceTable').props));
  assert.doesNotMatch(text, /過ぎた予定はそのまま|未反映の予定|押すと直せます|今月の手取り/);
  assert.match(text, /6日前/);
  assert.match(text, /入力 ¥100,000/);
});

test('口座は1行ずつの一覧で、編集と削除は「…」の中にある', () => {
  const page = appContext(), props = { accounts, onChange() {}, addToast() {}, onUpdAccs() {}, todayBalances: { a: 97800, b: 5 }, todayEvents: () => [] };
  const tree = page.render('AccountManager', props);
  assert.equal(nodes(tree, node => node.type === 'li').length, 2);
  assert.equal(button(tree, '削除'), undefined);
  assert.equal(textOf(labelled(tree, '銀行Aの残高を直す')), '¥97,800');
  menuItem(tree, '銀行A', '削除').run();
  assert.match(named(page.render('AccountManager', props), 'ConfirmDialog').props.message, /銀行A/);
  menuItem(tree, '銀行B', '編集').run();
  assert.equal(nodes(page.render('AccountManager', props), node => node.props?.id === 'account-name')[0].props.value, '銀行B');
});

test('次の返済日と額は、その回だけの確定額も反映する', () => {
  const next = loan => plain(fn('loanNextPayment')(loan, [loan], [], accounts));
  assert.deepEqual(next(card()), { date: shift(10), amount: 10000 });
  assert.deepEqual(next(card({ repaymentOverrides: { [shift(10)]: 7000 } })), { date: shift(10), amount: 7000 });
  assert.equal(next(card({ balance: 0 })), null);
  // 返済元の口座が未設定でも、登録した日と額は出す。
  assert.deepEqual(next(card({ repaymentAccountId: '' })), { date: shift(10), amount: 10000 });
  assert.deepEqual(next({ ...card(), repaymentMethod: 'lumpSum', borrowings: [{ id: 'x', amount: 30000, date: shift(0), due: shift(20) }], interestRate: 0 }), { date: shift(20), amount: 30000 });
});

const loanPage = loans => { const page = appContext(), props = { loans, accounts, txs: [], onChange() {}, onAddTx() {}, addToast() {} }; return () => page.render('LoanManager', props); };
const folded = tree => textOf(nodes(tree, node => node.type === 'details'));
const outside = root => Array.isArray(root) ? root.map(outside).join('') : root == null || typeof root === 'boolean' ? '' : typeof root !== 'object' ? String(root) : root.type === 'details' ? '' : outside(root.props?.children);

test('借入は残高・次の返済・「返済する」を見せ、細かい内訳は押すと開く', () => {
  const tree = loanPage([card()])();
  assert.match(outside(tree), /¥420,000/);
  assert.match(outside(tree), /¥10,000/);
  assert.match(outside(tree), /空き枠 ¥80,000/);
  assert.doesNotMatch(outside(tree), /利息|完済|年 14.8%|残高表:/);
  assert.match(folded(tree), /年 14.8%/);
  assert.match(folded(tree), /完済まで/);
  assert.ok(button(tree, '返済する'));
  assert.equal(button(tree, '削除'), undefined);
  assert.deepEqual(plain(nodes(tree, node => node.type?.name === 'RowMenu')[0].props.items.map(item => item.label)), ['口座へ入金・追加借入', '編集', '削除']);
});

test('借入の設定もれと、返し終わらない返済額は、たたまずに知らせる', () => {
  assert.match(outside(loanPage([card({ repaymentAccountId: '' })])()), /残高表に未反映です/);
  const stuck = card({ monthlyPayment: 100 });
  const { error } = fn('loanPayoffPlan')(stuck);
  assert.ok(error);
  assert.ok(outside(loanPage([stuck])()).includes(error));
});

test('「口座へ入金・追加借入」は「…」から開き、入力欄はたたまれない', () => {
  const draw = loanPage([card()]);
  menuItem(draw(), 'カードローン', '口座へ入金・追加借入').run();
  assert.match(outside(draw()), /借りたお金を口座へ入れる/);
});
