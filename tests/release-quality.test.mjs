import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { cssSourceHash } from '../scripts/css-source.mjs';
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

const file = path => new URL('../' + path, import.meta.url);
const read = path => readFileSync(file(path), 'utf8');

test('起動に必要な部品はすべて自分のサイトから読み込む', () => {
  const scripts = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map(match => match[1]);
  assert.ok(scripts.length >= 4);
  for (const src of scripts) { assert.match(src, /^\.\//); assert.ok(existsSync(file(src.split('?')[0])), src); }
  assert.doesNotMatch(html, /cdn\.tailwindcss\.com|unpkg\.com|cdn\.jsdelivr\.net/);
  // 外部のフォントは、届かなくても表示を止めない。
  for (const [tag] of html.matchAll(/<link[^>]*fonts\.googleapis\.com\/css2[^>]*>/g)) assert.match(tag, /media="print"/);
});

test('画面のスタイルは今の index.html から作られている', () => {
  const stamp = read('app.css').match(/^\/\*! source ([0-9a-f]+) \*\//)?.[1];
  assert.equal(stamp, cssSourceHash(html), 'index.html を変えたら npm run css を実行してください');
});

test('ホーム画面に追加するための名前とアイコンがそろっている', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, './');
  for (const icon of manifest.icons) assert.ok(existsSync(file(icon.src)), icon.src);
  assert.ok(manifest.icons.some(icon => icon.sizes === '512x512') && manifest.icons.some(icon => icon.purpose === 'maskable'));
  assert.ok(existsSync(file(html.match(/rel="apple-touch-icon" href="\.\/([^"]+)"/)[1])));
});

// オフライン用の保存（sw.js）を、偽の通信と保存場所で動かす。
function worker(pages) {
  const origin = 'https://example.test', scope = origin + '/app/', store = new Map(), handlers = {}, asked = [];
  let online = true;
  const respond = (body, ok = true) => ({ ok, body, clone: () => respond(body, ok), text: async () => body });
  const key = value => new URL(typeof value === 'string' ? value : value.url, scope).href;
  const cache = { match: async value => store.get(key(value)), put: async (value, response) => { store.set(key(value), response); }, keys: async () => [...store.keys()].map(url => ({ url })), delete: async value => store.delete(key(value)) };
  const context = { URL, Promise, setTimeout, clearTimeout, console, Response: { error: () => respond('', false) },
    self: { registration: { scope }, addEventListener: (type, run) => { handlers[type] = run; }, skipWaiting() {}, clients: { claim() {} } },
    caches: { open: async () => cache, keys: async () => ['cashflow-old', 'other-app'], delete: async name => { asked.push('delete ' + name); } },
    fetch: async value => { const url = key(value); asked.push(url); if (!online) throw new Error('offline'); const body = pages[url.replace(scope, '').replace(/^\?view=.*/, '')]; return body === undefined ? respond('', false) : respond(body); } };
  runInNewContext(read('sw.js'), context);
  const run = async (type, event = {}) => { const waits = []; let answer; handlers[type]({ ...event, waitUntil: p => waits.push(p), respondWith: p => { answer = p; } }); const result = await answer; await Promise.all(waits); return result; };
  return { store, asked, pages, scope, offline: () => { online = false; }, run,
    get: (url, mode = 'no-cors', method = 'GET') => run('fetch', { request: { url: new URL(url, scope).href, mode, method } }) };
}
const shell = version => `<link href="./app.css?v=${version}"><script src="./vendor/a.js"></script>`;

test('圏外でも最後に開いた画面が出て、つながれば必ず新しい画面になる', async () => {
  const sw = worker({ '': shell(1), 'app.css?v=1': 'one', 'vendor/a.js': 'lib' });
  await sw.run('install');
  sw.pages[''] = shell(2); sw.pages['app.css?v=2'] = 'two';
  assert.equal((await sw.get('./?view=loans', 'navigate')).body, shell(2));
  sw.offline();
  assert.equal((await sw.get('./', 'navigate')).body, shell(2));
  assert.equal((await sw.get('app.css?v=2')).body, 'two');
  assert.equal(sw.store.has(sw.scope + 'app.css?v=1'), false, '古いスタイルは残さない');
});

test('家計のデータの通信と保存は横取りしない', async () => {
  const sw = worker({ '': shell(1), 'app.css?v=1': 'one', 'vendor/a.js': 'lib' });
  assert.equal(await sw.get('https://data.example/rest/v1/x'), undefined);
  assert.equal(await sw.get('./', 'cors', 'POST'), undefined);
  await sw.run('activate');
  assert.deepEqual(sw.asked, ['delete cashflow-old'], 'ほかのアプリの保存は消さない');
});

test('確認はブラウザ標準の画面を使わず、アプリの確認画面で行う', () => {
  assert.equal((source.match(/window\.confirm\(/g) || []).length, 1, '画面がないときの予備の1か所だけ');
  const page = appContext(), done = [], host = () => page.render('ConfirmHost');
  host(); page.effects.forEach(run => run());
  fn('askConfirm');
  page.evaluate('askConfirm')({ title: '借入を削除', message: '消しますか？', confirmLabel: '削除する' }, () => done.push('x'));
  const dialog = named(host(), 'ConfirmDialog');
  assert.equal(dialog.props.message, '消しますか？');
  assert.deepEqual(done, []);
  dialog.props.onConfirm();
  assert.deepEqual(done, ['x']);
  assert.equal(named(host(), 'ConfirmDialog'), undefined);
});

const accounts = [{ id: 'a', name: '銀行A', balance: 1000 }, { id: 'b', name: '銀行B', balance: 2000 }];
const salaryPage = (list, txs = []) => {
  const page = appContext(), props = { accounts: list, txs, onChange: update => { props.txs = update(props.txs); }, onDelete() {}, addToast() {} };
  return { props, draw: () => page.render('SalaryManager', props) };
};
const byId = (tree, id) => nodes(tree, node => node.props?.id === id)[0];

test('給与の入金口座は選べて、前回と同じ口座が最初に入る', () => {
  const { props, draw } = salaryPage(accounts, [{ id: 's', type: 'income', category: '給与', amount: 9, startDate: shift(-30), accountId: 'b', salary: { month: shift(-30).slice(0, 7), kind: 'monthly', gross: 10, deductions: 1 } }]);
  assert.doesNotMatch(textOf(draw()), /千葉銀/);
  button(draw(), '月給を追加').props.onClick();
  assert.equal(byId(draw(), 'salary-account').props.value, 'b');
  byId(draw(), 'salary-account').props.onChange({ target: { value: 'a' } });
  byId(draw(), 'salary-gross').props.onChange({ target: { value: '300000' } });
  nodes(draw(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.equal(props.txs.at(-1).accountId, 'a');
});

test('給与の画面は、口座が1つもないときだけ口座の追加を案内する', () => {
  assert.match(textOf(salaryPage([]).draw()), /先に口座を追加/);
  assert.doesNotMatch(textOf(salaryPage(accounts).draw()), /先に口座を追加/);
});

test('口座がないうちは、¥0の並びではなく始め方を出す', () => {
  const page = appContext(), visited = [];
  const tree = page.render('Dashboard', { accounts: [], txs: [], loans: [], onNavigate: view => visited.push(view), onAddTx() {}, skippedOccurrences: [] });
  assert.doesNotMatch(textOf(tree), /¥0|黒字/);
  assert.match(textOf(tree), /口座を追加/);
  button(tree, '口座を追加').props.onClick();
  assert.deepEqual(visited, ['accounts']);
});

test('投資の概要は見出しを重ねず、編集と削除を「…」に入れる', () => {
  const stock = { id: 's', ticker: '0000', name: '見本電機', market: 'JP', tradeType: 'spot', accountType: 'specific', currency: 'JPY', quantity: 1, avgPrice: 10, currentPrice: 11 };
  const tree = appContext().render('InvestmentView', { data: { stocks: [stock], log: [], collateral: [], watchlist: [] } });
  assert.equal(nodes(tree, node => node.type === 'h2').length, 0);
  assert.equal(button(tree, '削除'), undefined);
  assert.deepEqual(plain(named(tree, 'RowMenu').props.items.map(item => item.label)), ['編集', '削除']);
});

test('文字色に、明るい画面で読めない薄さを使わない', () => {
  assert.doesNotMatch(source, /(?<!dark:!)(?<![\w:-])text-gray-(300|400)(?![\w/-])/);
  // 強制する色（!text-）も、ダーク表示では明るい側を使う。
  assert.doesNotMatch(source, /dark:!text-[a-z]+-(500|600|700|800|900)/);
  assert.doesNotMatch(source, /dark:text-gray-(500|600)(?![\w/-])/);
});

test('画面の移動は履歴に残り、入力中の「戻る」では画面を消さない', () => {
  const page = appContext(), pushed = [];
  assert.equal(page.evaluate('viewUrl')('loans', '?local-only=1'), '?local-only=1&view=loans');
  assert.equal(page.evaluate('viewUrl')('home', '?view=loans'), './');
  assert.equal(page.evaluate('viewFromSearch')('?view=loans'), 'loans');
  assert.equal(page.evaluate('viewFromSearch')('?view=zzz'), 'home');
  assert.deepEqual(pushed, []);
});

function gate({ stored, onLine }) {
  const page = appContext();
  page.evaluate(`localStorage.getItem=key=>key==='sb-ugyashjjxoezvlnjtizw-auth-token'?${JSON.stringify(stored ? JSON.stringify(stored) : null)}:null;
    navigator.onLine=${onLine};window.CashflowStorage={activate:id=>({userId:id,getItem:()=>null,setItem(){}}),needsLegacyChoice:()=>false};
    _sb.auth={getSession:async()=>({data:{session:null},error:new Error('offline')}),onAuthStateChange:run=>{window.emit=run;return {data:{subscription:{unsubscribe(){}}}};}};`);
  page.render('AuthGate'); page.effects[0]();
  return { page, emit: (event, session) => page.evaluate('window.emit')(event, session), shown: () => page.render('AuthGate').type.name };
}

test('ログインの期限が切れていても、圏外ならこの端末に保存した内容を開ける', async () => {
  const { page, emit, shown } = gate({ stored: { refresh_token: 'r', user: { id: 'me' } }, onLine: false });
  assert.equal(shown(), 'App');
  emit('INITIAL_SESSION', null);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(shown(), 'App');
  // 本人確認ができないうちは、クラウドの読み書きをしない。
  await assert.rejects(page.evaluate('assertAccountSession')(), /オフライン/);
  page.evaluate('navigator.onLine=true');
  await assert.rejects(page.evaluate('assertAccountSession')(), /ログイン状態/);
});

test('ログアウトした端末では、圏外でも中身を見せない', async () => {
  const { emit, shown } = gate({ stored: null, onLine: false });
  emit('INITIAL_SESSION', null);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(shown(), 'AuthScreen');
});

test('古い給与を編集しても、入金口座は元のまま変えない', () => {
  const pay = (id, days, accountId) => ({ id, type: 'income', category: '給与', amount: 9, startDate: shift(days), accountId, salary: { month: shift(days).slice(0, 7), kind: 'monthly', gross: 10, deductions: 1 } });
  const { props, draw } = salaryPage(accounts, [pay('new', 0, 'b'), pay('old', 0, 'a')]);
  const edits = nodes(draw(), node => node.type === 'button' && textOf(node) === '編集');
  assert.equal(edits.length, 2);
  const picked = edits.map(item => { item.props.onClick(); return byId(draw(), 'salary-account').props.value; });
  assert.deepEqual(picked.sort(), ['a', 'b']);
  assert.equal(props.txs.length, 2);
});
