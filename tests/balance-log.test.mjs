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

const shift = days => fn('fmt')(fn('addDays')(fn('todayD')(), days)), today = shift(0);
const acc = extra => ({ id: 'a', name: '銀行A', balance: 100000, balanceAsOf: shift(-7), balanceIncludesAsOfDay: false, color: '#111', ...extra });
const log = (before, after) => plain(fn('logBalances')(before, after));
const spend = extra => ({ id: 't', label: '本', type: 'expense', amount: 3000, accountId: 'a', recurring: false, startDate: shift(-3), ...extra });
const gapOf = (account, { txs = [], loans = [], skipped = [] } = {}) => fn('balanceGap')(account, fn('withLoanRepaymentPlans')(txs, loans, [account]), loans, new Set(skipped))?.gap ?? null;
const logged = (last, extra = {}) => acc({ balance: last, balanceAsOf: today, balanceLog: [{ date: shift(-7), balance: 100000 }, { date: today, balance: last }], ...extra });

test('残高を直すと、前の残高と新しい残高が残る', () => {
  const before = [acc()], [after] = log(before, [{ ...before[0], balance: 92000, balanceAsOf: today }]);
  assert.deepEqual(after.balanceLog, [{ date: shift(-7), balance: 100000 }, { date: today, balance: 92000 }]);
});

test('同じ日の打ち直しは上書きし、口座名だけの変更や返済の反映では記録しない', () => {
  const first = plain(logged(92000));
  assert.deepEqual(log([first], [{ ...first, balance: 93000 }])[0].balanceLog.map(item => item.balance), [100000, 93000]);
  const name = [{ ...first, name: '別名' }];
  assert.equal(fn('logBalances')([first], name)[0], name[0]);
  const paid = [{ ...first, balance: 82000, loanRepayments: [{ id: 'p', amount: 10000, paidAt: today }] }];
  assert.equal(fn('logBalances')([first], paid)[0], paid[0]);
});

test('新しい口座は最初の残高から記録し、元に戻したときは書き足さない', () => {
  assert.deepEqual(log([], [acc({ balanceAsOf: today })])[0].balanceLog, [{ date: today, balance: 100000 }]);
  const old = [acc()], next = fn('logBalances')(old, [{ ...old[0], balance: 1, balanceAsOf: today }]);
  assert.equal(fn('logBalances')(next, old)[0], old[0]);
});

test('1年より前は月の最後の記録だけにし、最初と確かめた記録は残す', () => {
  const list = Array.from({ length: 500 }, (_, index) => ({ date: shift(index - 499), balance: index }));
  list[40].checked = true;
  const thin = plain(fn('thinBalanceLog')(list, today)), old = thin.filter(item => item.date < shift(-400));
  assert.ok(old.length <= 7, String(old.length));
  assert.equal(thin[0].balance, 0);
  assert.ok(thin.some(item => item.checked));
  assert.equal(thin.filter(item => item.date >= shift(-400)).length, 401);
});

test('予定にない減りだけを差として出し、取引を足すと差が減る', () => {
  assert.equal(gapOf(logged(92000)), -8000);
  assert.equal(gapOf(logged(92000), { txs: [spend()] }), -5000);
  assert.equal(gapOf(logged(92000), { txs: [spend({ amount: 8000 })] }), 0);
  assert.equal(gapOf(logged(92000), { txs: [spend({ startDate: shift(-9) }), spend({ id: 'z', startDate: today })] }), -8000);
  assert.equal(gapOf(acc()), null);
});

test('今日の予定まで入った残高なら、今日の分も差に数える', () => {
  const account = logged(97000, { balanceLog: [{ date: shift(-7), balance: 100000 }, { date: today, balance: 97000, incl: true }] });
  assert.equal(gapOf(account, { txs: [spend({ startDate: today })] }), 0);
});

test('借入の返済は、残高への反映の有無にかかわらず記録もれにしない', () => {
  const loan = { id: 'l', name: '見本', balance: 50000, monthlyPayment: 10000, repaymentAccountId: 'a', payments: [{ id: 'p', amount: 10000, paidAt: shift(-2), coversDate: shift(-2) }] };
  assert.equal(gapOf(logged(90000), { loans: [loan] }), 0);
  const reflected = logged(90000, { loanRepayments: [{ id: 'loan-payment:l:p', loanId: 'l', paymentId: 'p', amount: 10000, paidAt: shift(-2) }],
    balanceLog: [{ date: shift(-7), balance: 100000 }, { date: today, balance: 90000, paid: 10000 }] });
  assert.equal(gapOf(reflected, { loans: [loan] }), 0);
});

test('先に払った分は差に数えない', () => {
  const rent = spend({ id: 'rent', amount: 85000, startDate: shift(5) }), key = `rent_${shift(5)}`;
  assert.equal(gapOf(logged(15000), { txs: [rent] }), -85000);
  assert.equal(gapOf(logged(15000), { txs: [rent], skipped: [key] }), 0);
  assert.equal(gapOf(logged(92000), { txs: [rent], skipped: [key] }), -8000);
});

test('確かめたあとは、その時点から数え直す', () => {
  const account = logged(92000);
  account.balanceLog[1].checked = true;
  assert.equal(gapOf(account), null);
  account.balanceLog.push({ date: today, balance: 90000, incl: true });
  assert.equal(gapOf(account), -2000);
});

test('小さな差は出さず、同じ額の減りと増えは振替とみなす', () => {
  const b = { ...logged(130000), id: 'b', name: '銀行B' }, c = { ...logged(99500), id: 'c' };
  const found = plain(fn('balanceGaps')([logged(70000), b, c], [], [], new Set()));
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].type, found[0].amount, found[0].from.id, found[0].to.id], ['transfer', 30000, 'a', 'b']);
  assert.deepEqual(plain(fn('balanceGaps')([logged(70000)], [], [], new Set())).map(item => [item.type, item.amount]), [['expense', 30000]]);
});

test('差を取引にすると、残高はそのままで差が消える', () => {
  const account = logged(92000), [item] = fn('balanceGaps')([account], [], [], new Set());
  const tx = plain(fn('gapTransaction')(item, ' 外食 '));
  assert.deepEqual([tx.type, tx.label, tx.amount, tx.accountId, tx.startDate], ['expense', '外食', 8000, 'a', shift(-1)]);
  assert.equal(fn('gapTransaction')(item, '').label, '記録もれの支出');
  assert.equal(gapOf(account, { txs: [{ ...tx, id: 'n' }] }), 0);
  assert.equal(fn('buildForecast')([account], [{ ...tx, id: 'n' }], fn('todayD')(), new Set())[0].a, 92000);
  assert.equal(gapOf(plain(fn('checkBalances')([account], ['a']))[0]), null);
});

test('過去の残高は、記録がある日はその額になる', () => {
  const account = logged(92000, { balanceLog: [{ date: shift(-7), balance: 100000 }, { date: shift(-4), balance: 95000 }, { date: today, balance: 92000 }] });
  const rows = fn('buildHistoricalForecast')([account], [spend()], fn('addDays')(fn('todayD')(), -9), new Set());
  assert.deepEqual(plain(rows).map(row => row.a), [100000, 100000, 100000, 100000, 100000, 95000, 92000, 92000, 92000, 92000]);
  assert.equal(rows[3].total, 100000);
});

test('ホームの「やること」から差を確かめ、記録できる', () => {
  const page = appContext(), saved = [];
  const props = { accounts: [logged(92000)], txs: [], loans: [], skippedOccurrences: [], onNavigate() {}, onAddTx() {}, onUpdAcc() {}, onResolveGap: (...args) => saved.push(plain(args)) };
  button(page.render('Dashboard', props), '確かめる').props.onClick();
  assert.equal(named(page.render('Dashboard', props), 'GapDialog').length, 1);
  const dialog = appContext(), items = fn('balanceGaps')(props.accounts, [], [], new Set()), draw = () => dialog.render('GapDialog', { items, onResolve: props.onResolveGap, onClose() {} });
  assert.match(textOf(draw()), /銀行A.*¥8,000/);
  byId(draw(), 'gap-label-a').props.onChange({ target: { value: '外食' } });
  button(draw(), '記録する').props.onClick();
  assert.deepEqual([saved[0][0], saved[0][1].label], [['a'], '外食']);
  button(draw(), '記録しない').props.onClick();
  assert.deepEqual(saved[1], [['a'], null]);
});

test('口座の「…」から残高の記録を見られる', () => {
  const page = appContext(), props = { accounts: [logged(92000)], onChange() {}, onUpdAccs() {} };
  named(page.render('AccountManager', props), 'RowMenu')[0].props.items.find(item => item.label === '残高の記録').run();
  const dialog = named(page.render('AccountManager', props), 'BalanceLogDialog')[0];
  assert.match(textOf(appContext().render('BalanceLogDialog', dialog.props)), /¥92,000.*-¥8,000.*¥100,000/);
});

test('バックアップは残高の記録も検査する', () => {
  const data = balanceLog => ({ accounts: [acc({ balanceLog })], transactions: [] });
  assert.equal(fn('validateBackup')(data([{ date: today, balance: -5 }])).accounts[0].balanceLog.length, 1);
  assert.throws(() => fn('validateBackup')(data([{ date: 'x', balance: 1 }])));
  assert.throws(() => fn('validateBackup')(data({})));
});

test('元に戻すと、その操作で足した取引も消え、あとから直したものは残す', () => {
  const revert = (...args) => plain(fn('revertChanges')(...args)), old = spend(), added = spend({ id: 'n', amount: 8000 }), later = spend({ id: 'later' });
  assert.deepEqual(revert([old, added, later], [old], [old, added]), { items: [old, later], missed: 0 });
  assert.deepEqual(revert([old, { ...added, amount: 1 }], [old], [old, added]), { items: [old, { ...added, amount: 1 }], missed: 1 });
});

test('記録する日は前日にし、前日が数える範囲の外なら当日にする', () => {
  const day = (from, incl) => fn('balanceGap')(acc({ balanceLog: [{ date: from, balance: 9000 }, { date: today, balance: 1, ...(incl ? { incl } : {}) }] }), [], [], new Set()).date;
  assert.deepEqual([day(shift(-7), true), day(shift(-7)), day(today, true)], [shift(-1), shift(-1), today]);
});
