import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const start=html.search(/<script>\s*const \{ useState/);
const source=html.slice(html.indexOf('>',start)+1,html.indexOf('</script>',start)).replace(/ReactDOM\.createRoot[\s\S]*$/,'');
const context={React:{createElement:()=>null},supabase:{createClient:()=>({})},window:{location:{hostname:'localhost',search:''}},URLSearchParams};
runInNewContext(source,context);
const fn=name=>runInNewContext(name,context);
const plain=value=>JSON.parse(JSON.stringify(value));
const account=id=>({id,name:id,balance:100000,balanceAsOf:'2026-12-01'});
const row=(id,estimate,events=[],input={})=>fn('bulkBalanceRow')(account(id),estimate,events,input);
const event=amt=>({tx:{label:'家賃'},amt});
const saved=(rows,rest)=>plain(fn('bulkBalanceUpdates')(rows,rest,'2026-12-24')).map(({id,balance,balanceAsOf,balanceIncludesAsOfDay})=>[id,balance,balanceAsOf,balanceIncludesAsOfDay]);

test('全部見込みどおりで保存すると、全口座が今日の見込み額になる',()=>{
  assert.deepEqual(saved([row('a',80000),row('b',50000)],true),[['a',80000,'2026-12-24',false],['b',50000,'2026-12-24',false]]);
});

test('入力した口座は入力額、残りは見込み額で保存する',()=>{
  assert.deepEqual(saved([row('a',80000,[],{text:'-5000'}),row('b',50000)],true).map(item=>item[1]),[75000,50000]);
  assert.deepEqual(saved([row('a',80000,[],{text:'-5000'}),row('b',50000)],false).map(item=>item[0]),['a']);
});

test('見込みがマイナスの口座でも、見込みどおりなら同じ額で保存する',()=>{
  const minus=row('a',-5000,[],{expected:true});
  assert.equal(minus.after,-5000);
  assert.equal(saved([minus],false)[0][1],-5000);
  assert.equal(saved([row('a',-5000)],true)[0][1],-5000);
});

test('今日の予定が銀行に未反映なら、予定前の額を保存して二重に引かない',()=>{
  assert.deepEqual(saved([row('a',30000,[event(-70000)],{incl:false})],true),[['a',100000,'2026-12-24',false]]);
  assert.deepEqual(saved([row('a',30000,[event(-70000)])],true),[['a',30000,'2026-12-24',true]]);
});

test('読み取れない入力があるときは、何も保存しない',()=>{
  assert.deepEqual(saved([row('a',80000,[],{text:'abc'}),row('b',50000)],true),[]);
});
