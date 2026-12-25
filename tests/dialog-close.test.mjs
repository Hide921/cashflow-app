import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.search(/<script>\s*const \{ useState/);
const source = html.slice(html.indexOf('>', start) + 1, html.indexOf('</script>', start)).replace(/ReactDOM\.createRoot[\s\S]*$/, '');
function appContext(stored = {}) {
  const state = [], refs = [], focused = [], listeners = [];
  let stateCursor = 0, refCursor = 0;
  const React = {
    useState(initial) {
      const index = stateCursor++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
    },
    useEffect(run) { run(); }, useMemo: calculate => calculate(),
    useRef(initial) { const index = refCursor++; return refs[index] ??= { current: initial }; },
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
  };
  const context = { React, console, setTimeout, URLSearchParams, supabase: { createClient: () => ({}) },
    localStorage: { getItem: key => stored[key] ?? null, setItem(key, value) { stored[key] = value; } },
    window: { location: { hostname: 'localhost', search: '' }, matchMedia: () => ({ matches: false }), innerWidth: 1920, innerHeight: 950 },
    navigator: { maxTouchPoints: 0 },
    document: { addEventListener(type, run) { listeners.push([type, run]); }, removeEventListener() {}, querySelector: () => null, getElementById: id => ({ focus() { focused.push(id); }, blur() {} }) } };
  runInNewContext(source, context);
  const evaluate = code => runInNewContext(code, context);
  return { evaluate, listeners, render: (name, props) => { stateCursor = 0; refCursor = 0; return evaluate(name)(props); } };
}

// 残高などを打っている途中で画面が閉じると、入力が消えてしまう。閉じるのはボタンと Esc だけにする。
const accounts = [{ id: 'a', name: '銀行A', balance: 1000, color: '#111' }, { id: 'b', name: '銀行B', balance: 2000, color: '#222' }];
const rent = { id: 'rent', label: '家賃', type: 'expense', amount: 78000, category: '住居', accountId: 'a', recurring: true, frequency: 'monthly', startDate: '2026-06-27', overrides: {} };
function open(name) {
  const page = appContext(), closed = [], onClose = () => closed.push(name), fn = code => page.evaluate(code);
  const props = {
    BulkBalanceDialog: { accounts, estimates: {}, todayEvents: () => [], staleDays: () => 0, onSave() {}, onClose },
    OccurrenceDialog: { tx: rent, date: fn('nextOccurrence')(rent), skippedKeys: new Set(), onSave() {}, onClose },
    RecurringAmountsDialog: { txs: [rent], accounts, skippedKeys: new Set(), initialMonth: fn('nextOccurrence')(rent).slice(0, 7), onSave() {}, onClose },
  }[name];
  const tree = page.render(name, props);
  return { tree, closed, key: event => page.listeners.filter(([type]) => type === 'keydown').forEach(([, run]) => run({ preventDefault() {}, stopPropagation() {}, ...event })) };
}
for (const name of ['BulkBalanceDialog', 'OccurrenceDialog', 'RecurringAmountsDialog']) test(`${name} は外側に触れても、変換を取り消しても閉じない`, () => {
  const { tree, closed, key } = open(name), backdrop = {};
  tree.props.onClick?.({ target: backdrop, currentTarget: backdrop });
  key({ key: 'Escape', isComposing: true });
  assert.deepEqual(closed, []);
  key({ key: 'Escape' });
  assert.deepEqual(closed, [name]);
});

test('外側に触れて閉じるのは、入力のない確認画面だけ', () => {
  const lines = source.split('\n').filter(line => line.includes('e.target===e.currentTarget'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /onCancel\(\)/);
});
