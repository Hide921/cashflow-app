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
  const context = { React, console, URLSearchParams, supabase: { createClient: () => ({}) }, localStorage: { getItem: () => null, setItem() {} },
    window: { location: { hostname: 'localhost', search: '' } }, navigator: {}, document: { addEventListener() {}, removeEventListener() {} } };
  runInNewContext(source, context);
  const evaluate = code => runInNewContext(code, context);
  return { evaluate, render: (name, props) => { stateCursor = 0; refCursor = 0; return evaluate(name)(props); } };
}
const app = appContext(), fn = name => app.evaluate(name), plain = value => JSON.parse(JSON.stringify(value));
const nodes = (root, match) => Array.isArray(root) ? root.flatMap(item => nodes(item, match))
  : !root || typeof root !== 'object' ? [] : [...(match(root) ? [root] : []), ...nodes(root.props?.children, match)];
const textOf = root => Array.isArray(root) ? root.map(textOf).join('') : root == null || typeof root === 'boolean' ? '' : typeof root !== 'object' ? String(root) : textOf(root.props?.children);
const button = (tree, text) => nodes(tree, node => node.type === 'button' && textOf(node).includes(text))[0];
const byId = (tree, id) => nodes(tree, node => node.props.id === id)[0];

const today = '2026-12-24';
const read = (text, day = today) => plain(fn('parseBalancePaste')(text, day)).map(({ name, amount, date }) => [name, amount, date]);
const accounts = [{ id: 'a', name: '架空銀行', bankName: '', balance: 1, color: '#000' }, { id: 'b', name: '見本ネット', bankName: '見本ネット銀行', balance: 2, color: '#111' }, { id: 'c', name: '例示信金', bankName: '', balance: 3, color: '#222' }];
const match = (list, text, names = {}, day = today) => { const entries = fn('parseBalancePaste')(text, day); return Object.fromEntries(Object.entries(plain(fn('matchPastedBalances')(list, entries, names, day))).map(([id, hit]) => [id, [entries[hit.index].amount, hit.reason]])); };

test('表をコピーしたタブ区切りの一覧から、口座名・金額・取得日を読む', () => {
  assert.deepEqual(read('金融機関\t資産\t最終取得日\t取得状態\t変更\n架空銀行(本サイト)\t186,000円\t12/24 10:20\t正常\t編集\n見本ネット銀行\t92,000円\t12/22 08:10\t正常\t編集'),
    [['架空銀行', 186000, '2026-12-24'], ['見本ネット銀行', 92000, '2026-12-22']]);
});

test('縦に並んだ一覧も読み、ボタンや状態の文字を口座名と間違えない', () => {
  assert.deepEqual(read('銀行\n架空銀行\n186,000円\n取得日時(12/24 10:20)\n正常\n更新\n\n架空カード\n-64,000円\n取得日時(12/23 9:00)\n正常\n更新\n見本ネット銀行\n¥92,000'),
    [['架空銀行', 186000, '2026-12-24'], ['架空カード', -64000, '2026-12-23'], ['見本ネット銀行', 92000, '']]);
});

test('1行に名前と金額が続く形、全角、取得日が金額の前にある形も読む', () => {
  assert.deepEqual(read('架空銀行　１８６，０００円\n見本ネット銀行 ▲5,000円'), [['架空銀行', 186000, ''], ['見本ネット銀行', -5000, '']]);
  assert.deepEqual(read('架空銀行\t12/24 10:20\t186,000\n見本ネット銀行\t12/22 8:00\t92,000'), [['架空銀行', 186000, '2026-12-24'], ['見本ネット銀行', 92000, '2026-12-22']]);
});

test('年のない日付が未来になるときは前の年とみなし、同じ口座の重複は1つにする', () => {
  assert.deepEqual(read('架空銀行\t100円\t12/31 10:00', '2027-01-02'), [['架空銀行', 100, '2026-12-31']]);
  assert.equal(read('架空銀行\n186,000円\n架空銀行\n186,000円').length, 1);
});

test('口座名や金額のない文章、ポイント、件数からは何も読まない', () => {
  assert.deepEqual(read('今日は良い天気です\n12/24 10:20\n3件\n1,200ポイント'), []);
  assert.deepEqual(read('186,000円'), []);
});

test('名前が一致した口座だけ自動で入れ、銀行・信金などの書き方の違いは吸収する', () => {
  assert.deepEqual(match(accounts, '架空銀行(本サイト)\t186,000円\t12/24\n見本ネット銀行\t92,000円\t12/24\n例示信用金庫\t41,000円\t12/24\n知らない銀行\t9円\t12/24'),
    { a: [186000, ''], b: [92000, ''], c: [41000, ''] });
});

test('取得日が古い、名前が一部だけ一致、候補が複数のときは自動で入れない', () => {
  assert.deepEqual(match(accounts, '架空銀行\t186,000円\t12/22'), { a: [186000, 'stale'] });
  assert.deepEqual(match(accounts, '架空銀行カード\t5,000円\t12/24'), { a: [5000, 'similar'] });
  assert.deepEqual(match(accounts, '架空銀行\t1,000円\t12/24\n架空銀行\t2,000円\t12/24'), { a: [1000, 'shared'] });
  const same = [{ id: 'x', name: '生活用', bankName: '架空銀行' }, { id: 'y', name: '貯金用', bankName: '架空銀行' }];
  assert.deepEqual(match(same, '架空銀行\t186,000円\t12/24'), { x: [186000, 'shared'], y: [186000, 'shared'] });
});

test('名前が変わった銀行は旧名や略称でも同じ口座とみなし、同じ系列の証券などは勧めない', () => {
  const list = 'SBI証券\t9,000円\t12/24\nドコモSMTBネット銀行\t1,000円\t12/24\nSBI新生銀行\t8,000円\t12/24';
  for (const name of ['SBI', '住信SBIネット銀行', '住信SBI', 'SBIネット銀行', 'ドコモ銀行', 'ドコモSMTBネット銀行'])
    assert.deepEqual(match([{ id: 'x', name, bankName: '' }], list), { x: [1000, ''] }, name);
  assert.deepEqual(match([{ id: 'x', name: '生活用', bankName: '住信SBIネット銀行' }], list), { x: [1000, ''] });
  assert.deepEqual(match([{ id: 'x', name: 'SBI', bankName: '' }, { id: 'y', name: 'SBI証券', bankName: '' }, { id: 'z', name: 'SBI新生銀行', bankName: '' }], list), { x: [1000, ''], y: [9000, ''], z: [8000, ''] });
  assert.deepEqual(match([{ id: 'x', name: 'SBI', bankName: '' }], 'ドコモSMTBネット銀行\t1,000円\t12/20'), { x: [1000, 'stale'] });
  assert.deepEqual(match([{ id: 'x', name: 'SBI', bankName: '' }], 'SBI証券\t9,000円\t12/24\nドコモ\t500円\t12/24'), {});
});

test('前に選んだ組み合わせを優先し、その金額をほかの口座には勧めない', () => {
  const same = [{ id: 'x', name: '生活用', bankName: '架空銀行' }, { id: 'y', name: '貯金用', bankName: '架空銀行' }];
  assert.deepEqual(match(same, '架空銀行\t186,000円\t12/24', { y: '架空銀行' }), { y: [186000, ''] });
  assert.deepEqual(match(accounts, 'まったく別の名前\t7,000円\t12/22', { a: 'まったく別の名前' }), { a: [7000, 'stale'] });
});

test('マイナスの残高も、増減ではなくその額として扱う', () => {
  const row = fn('bulkBalanceRow')(accounts[0], 100000, [], { exact: -5000 });
  assert.equal(row.parsed.value, -5000);
  assert.equal(fn('bulkBalanceUpdates')([row], false, today)[0].balance, -5000);
});

// 実際の口座一覧（/accounts）をコピーしたときの並び。名前と金額は架空。
const row = (name, mask, amount, added, fetched, status) => `${name} ( 本サイト )\n${mask}${amount ? `\n${amount}` : ''}\t\n${added}\n\n(${fetched})\n\n${status}\t`;
const list = [
  '金融機関\t資産\t登録日\n（最終取得日）\t更新状態\t更新\t編集\t削除',
  row('架空銀行', '555*******', '186,000円', '2021/01/11', '12/24 08:11', '正常'),
  row('見本ネット銀行', '666*******', '15,000円', '2021/02/12', '12/13 21:05', '一時停止中 '),
  row('ふたつ銀行', '777**********', '51,000円', '2021/03/13', '12/24 08:11', '正常'),
  row('ふたつ銀行', '888**********', '0円', '2021/03/13', '12/24 08:11', '正常'),
  row('架空コイン', 'abc****', '0円', '2021/04/14', '12/24 08:11', ' 設定エラー '),
  row('例示カード', 'abc****', '', '2021/03/13', '05/02 07:45', '取得を停止しています'),
  row('見本カード (見本ID)', 'abc****', '', '2021/05/15', '12/19 16:33', ' 要ワンタイムパスワード'),
  row('年金の見本', '444****', '537,000円', '2021/03/13', '12/24 08:11', '正常'),
  row('去年の見本', 'xyz****', '432円', '2021/03/13', '12/29 13:08', '正常'),
].join('\n');

test('実際の並びでは登録日ではなく取得日を使い、伏せ字の番号を口座名と間違えない', () => {
  assert.deepEqual(read(list), [
    ['架空銀行', 186000, '2026-12-24'], ['見本ネット銀行', 15000, '2026-12-13'],
    ['ふたつ銀行（777…）', 51000, '2026-12-24'], ['ふたつ銀行（888…）', 0, '2026-12-24'], ['架空コイン', 0, '2026-12-24'],
    ['年金の見本', 537000, '2026-12-24'], ['去年の見本', 432, '2025-12-29']]);
});

test('金額のないカードの行の名前や日付が、次の口座に混ざらない', () => {
  const card = [{ id: 'k', name: '例示カード', bankName: '' }, { id: 'm', name: '見本カード', bankName: '' }];
  assert.deepEqual(match(card, list), {});
  assert.deepEqual(match([{ id: 'n', name: '年金の見本', bankName: '' }], list), { n: [537000, ''] });
});

test('リンクの書式が付いたコピーでも同じように読む', () => {
  const linked = list.replace(/^(.+?) \( 本サイト \)/gm, (_, name) => `[${name}](https://example.com/accounts/show/a1-2_3) (  [本サイト](https://example.com/0134/B?x=1,000円) )`);
  assert.notEqual(linked, list);
  assert.deepEqual(read(linked), read(list));
});

test('同じ銀行が2つあるときは選んでもらい、次からは番号で見分けて自動で入れる', () => {
  const two = [{ id: 't', name: 'ふたつ銀行', bankName: '' }];
  assert.equal(match(two, list).t[1], 'shared');
  assert.deepEqual(match(two, list, { t: 'ふたつ銀行（777…）' }), { t: [51000, ''] });
  assert.deepEqual(match(two, list, { t: 'ふたつ銀行（888…）' }), { t: [0, ''] });
  const zero = [row('ふたつ銀行', '777***', '0円', '2021/03/13', '12/24 08:11', '正常'), row('ふたつ銀行', '888***', '0円', '2021/03/13', '12/24 08:11', '正常')].join('\n');
  assert.equal(read(zero).length, 2);
});

const day = fn('todayStr')(), md = date => `${+date.slice(5, 7)}/${+date.slice(8)}`, yesterday = fn('fmt')(fn('addDays')(fn('todayD')(), -1));
const dialog = (extra = {}) => { const page = appContext(), saved = [], props = { accounts, estimates: { a: 1, b: 2, c: 3 }, todayEvents: () => [], staleDays: () => null, pasteNames: {}, onSave: (...args) => saved.push(plain(args)), onClose() {}, ...extra }; return { saved, draw: () => page.render('BulkBalanceDialog', props) }; };
const paste = (tree, text) => { let stopped = false; nodes(tree, node => node.props.onPaste && node.type === 'div')[0].props.onPaste({ clipboardData: { getData: () => text }, preventDefault() { stopped = true; } }); return stopped; };
const choose = (tree, name) => nodes(tree, node => node.type === 'button' && node.props['aria-label']?.startsWith(`${name}に使う口座`))[0].props.onClick();

test('貼ると入力欄に入り、保存するまで残高は変わらず、選んだ組み合わせを一緒に渡す', () => {
  const { draw, saved } = dialog();
  assert.equal(paste(draw(), `架空銀行(本サイト)\t186,000円\t${md(day)}\n見本ネット銀行\t92,000円\t${md(yesterday)}\n名前が違う銀行\t41,000円\t${md(day)}`), true);
  assert.equal(byId(draw(), 'bulk-balance-a').props.value, '186,000');
  assert.equal(byId(draw(), 'bulk-balance-b').props.value, '');
  assert.equal(saved.length, 0);
  button(draw(), '入れる').props.onClick();
  assert.equal(byId(draw(), 'bulk-balance-b').props.value, '92,000');
  choose(draw(), '例示信金');
  byId(draw(), 'bulk-paste-c').props.onChange({ target: { value: '2' } });
  assert.equal(byId(draw(), 'bulk-paste-c'), undefined);
  button(draw(), '3口座を保存').props.onClick();
  assert.deepEqual(saved[0][0].map(item => [item.id, item.balance]), [['a', 186000], ['b', 92000], ['c', 41000]]);
  assert.deepEqual(saved[0][1], { a: '架空銀行', b: '見本ネット銀行', c: '名前が違う銀行' });
});

test('貼ったあとに打ち直した金額を優先し、その組み合わせは覚えない', () => {
  const { draw, saved } = dialog();
  paste(draw(), `架空銀行\t186,000円\t${md(day)}`);
  byId(draw(), 'bulk-balance-a').props.onChange({ target: { value: '200000' } });
  button(draw(), '1口座を保存').props.onClick();
  assert.equal(saved[0][0][0].balance, 200000);
  assert.deepEqual(saved[0][1], {});
});

test('取得日が今日より前の口座は、取得日と差額を見て1回で全部入れられる', () => {
  const { draw, saved } = dialog({ estimates: { a: 1, b: 100000, c: 40000 } });
  paste(draw(), `架空銀行\t186,000円\t${md(day)} 10:20\n見本ネット銀行\t92,000円\t${md(yesterday)} 8:10\n例示信金\t45,000円\t${md(yesterday)} 8:12`);
  const box = byId(draw(), 'bulk-stale'), text = textOf(box);
  assert.ok(text.includes('取得後の入出金は含みません'));
  assert.ok(text.includes(`見本ネット${md(yesterday)}¥92,000−¥8,000`), text);
  assert.ok(text.includes(`例示信金${md(yesterday)}¥45,000+¥5,000`), text);
  assert.ok(!text.includes('架空銀行'));
  button(box, '2口座にまとめて入れる').props.onClick();
  assert.equal(byId(draw(), 'bulk-balance-b').props.value, '92,000');
  assert.equal(byId(draw(), 'bulk-balance-c').props.value, '45,000');
  assert.equal(byId(draw(), 'bulk-stale'), undefined);
  assert.equal(saved.length, 0);
  button(draw(), '3口座を保存').props.onClick();
  assert.deepEqual(saved[0][0].map(item => [item.id, item.balance]), [['a', 186000], ['b', 92000], ['c', 45000]]);
  assert.deepEqual(saved[0][1], { a: '架空銀行', b: '見本ネット銀行', c: '例示信金' });
});

test('まとめて入れるとき、打ち込んだ口座と口座が決めきれないものには触らない', () => {
  const four = [...accounts, { id: 'd', name: 'ふたつ銀行', bankName: '', balance: 4, color: '#333' }];
  const { draw } = dialog({ accounts: four, estimates: { a: 1, b: 2, c: 3, d: 4 } });
  const old = md(yesterday);
  paste(draw(), `架空銀行\t100円\t${old}\n見本ネット銀行\t200円\t${old}\n例示信金\t300円\t${old}\nふたつ銀行\t400円\t${old}\nふたつ銀行\t500円\t${old}`);
  byId(draw(), 'bulk-balance-a').props.onChange({ target: { value: '999' } });
  button(byId(draw(), 'bulk-stale'), '2口座にまとめて入れる').props.onClick();
  assert.deepEqual(['a', 'b', 'c', 'd'].map(id => byId(draw(), `bulk-balance-${id}`).props.value), ['999', '200', '300', '']);
});

test('取得日の古い口座が1つだけなら、まとめて入れるボタンは出さない', () => {
  const { draw } = dialog();
  paste(draw(), `架空銀行\t186,000円\t${md(day)}\n見本ネット銀行\t92,000円\t${md(yesterday)}`);
  assert.equal(byId(draw(), 'bulk-stale'), undefined);
  assert.ok(textOf(draw()).includes(`¥92,000（${md(yesterday)}時点）`));
  assert.ok(button(draw(), '入れる'));
});

test('取得日が今日より前の金額には今日の予定がまだ入っていないものとして計算する', () => {
  const todayEvents = account => account.id === 'b' ? [{ aid: 'b', amt: -30000, tx: { label: '家賃' } }] : [];
  const { draw, saved } = dialog({ estimates: { a: 1, b: 70000, c: 3 }, todayEvents });
  const list = date => `見本ネット銀行\t92,000円\t${md(date)}\n例示信金\t45,000円\t${md(date)}`;
  const reflected = () => nodes(draw(), node => node.type === 'input' && node.props.type === 'checkbox')[0].props;
  paste(draw(), list(yesterday));
  // 92,000 から今日の家賃 30,000 を引いた 62,000 と、見込み 70,000 の差。
  assert.ok(textOf(byId(draw(), 'bulk-stale')).includes('−¥8,000今日の予定 −¥30,000 込み'));
  button(draw(), '2口座にまとめて入れる').props.onClick();
  assert.equal(reflected().checked, false);
  button(draw(), '2口座を保存').props.onClick();
  assert.deepEqual(saved[0][0].map(item => [item.id, item.balance, item.balanceIncludesAsOfDay]), [['b', 92000, false], ['c', 45000, false]]);
  // 自分で選び直せば、その選択に従う。
  reflected().onChange({ target: { checked: true } });
  assert.equal(reflected().checked, true);
  // 今日取得した一覧なら、今までどおり反映済みとして扱う。
  const fresh = dialog({ estimates: { a: 1, b: 70000, c: 3 }, todayEvents });
  paste(fresh.draw(), list(day));
  button(fresh.draw(), '2口座を保存').props.onClick();
  assert.equal(fresh.saved[0][0][0].balanceIncludesAsOfDay, true);
});

test('取得日が去年なら、今年の日付と見間違えないよう年も出す', () => {
  const { draw } = dialog(), lastYear = `${+day.slice(0, 4) - 1}/1/5`;
  paste(draw(), `架空銀行\t186,000円\t${lastYear} 10:03`);
  assert.ok(textOf(draw()).includes(`（${lastYear}時点）`));
});

test('1つの金額を2つの口座には選べない', () => {
  const { draw } = dialog();
  paste(draw(), `架空銀行\t186,000円\t${md(day)}`);
  choose(draw(), '見本ネット');
  const option = nodes(byId(draw(), 'bulk-paste-b'), node => node.type === 'option' && node.props.value === '0')[0];
  assert.equal(option.props.disabled, true);
});

test('金額だけの貼り付けは今までどおり入力欄に入り、読めない一覧には理由を出す', () => {
  const { draw } = dialog();
  assert.equal(paste(draw(), '186,000'), false);
  button(draw(), 'マネーフォワードから貼り付け').props.onClick();
  byId(draw(), 'bulk-paste-text').props.onChange({ target: { value: '読めない\n文章' } });
  assert.match(textOf(draw()), /読み取れませんでした/);
});

test('入力していない口座には、名前と見込みのほかに説明や今日の予定を出さない', () => {
  const todayEvents = account => account.id === 'a' ? [{ aid: 'a', amt: -30000, tx: { label: '家賃' } }] : [];
  const { draw } = dialog({ todayEvents, staleDays: () => 5 });
  assert.ok(!textOf(draw()).includes('家賃'));
  assert.ok(!textOf(draw()).includes('に使う口座'));
  byId(draw(), 'bulk-balance-a').props.onChange({ target: { value: '50000' } });
  assert.ok(textOf(draw()).includes('今日の予定（家賃 −¥30,000）は反映済み'));
});

test('自動で選んだ口座の名前が違うときは、どの口座の金額かを出す', () => {
  const { draw } = dialog();
  paste(draw(), `架空銀行\t186,000円\t${md(day)}\n見本ネット銀行\t92,000円\t${md(day)}`);
  const label = name => textOf(nodes(draw(), node => node.type === 'button' && node.props['aria-label']?.startsWith(`${name}に使う口座`)));
  assert.equal(label('架空銀行'), '変更');
  assert.equal(label('見本ネット'), '見本ネット銀行・変更');
  assert.equal(label('例示信金'), '一覧から選ぶ');
});

test('入れた金額がそのまま見込みになるなら差額だけ、増減や今日の予定があれば結果の額も出す', () => {
  const { draw } = dialog({ estimates: { a: 100000, b: 2, c: 3 } });
  const type = value => { byId(draw(), 'bulk-balance-a').props.onChange({ target: { value } }); return textOf(byId(draw(), 'bulk-result-a')); };
  assert.equal(type('120000'), '+¥20,000');
  assert.equal(type('100000'), '見込みと同じ');
  assert.equal(type('-30000'), '→ ¥70,000（−¥30,000）');
});

test('口座を1つだけ直すときは貼り付けを出さない', () => {
  assert.equal(button(dialog({ accounts: [accounts[0]] }).draw(), 'マネーフォワードから貼り付け'), undefined);
});

test('組み合わせの設定はバックアップから戻せ、壊れた形は断る', () => {
  const backup = names => ({ accounts: [], transactions: [], loans: [], preferences: { balancePasteNames: names } });
  const validate = fn('validateBackup');
  assert.deepEqual(plain(validate(backup({ a: '架空銀行' })).preferences.balancePasteNames), { a: '架空銀行' });
  assert.throws(() => validate(backup({ a: 1 })), /貼り付けの設定が不正です/);
});
