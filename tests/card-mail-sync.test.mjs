import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const start=html.search(/<script>\s*const \{ useState/);
const source=html.slice(html.indexOf('>',start)+1,html.indexOf('</script>',start)).replace(/ReactDOM\.createRoot[\s\S]*$/,'');
const requests=[];let respond=()=>'{}';
const context={React:{createElement:()=>null},supabase:{createClient:()=>({})},window:{location:{hostname:'localhost',search:'',protocol:'file:'}},URLSearchParams,AbortSignal,
  fetch:async(url,options)=>{requests.push({url,options});const body=respond();if(body instanceof Error)throw body;return {ok:true,text:async()=>body};}};
runInNewContext(source,context);
const fn=name=>runInNewContext(name,context);
const plain=value=>JSON.parse(JSON.stringify(value));

const card=(over={})=>({id:'visa',label:'カードA',type:'expense',category:'カード',amount:30000,startDate:'2026-01-27',recurring:true,frequency:'monthly',adjustBizDay:'next',accountId:'bank',...over});
const bill=(over={})=>({id:'m1:0',card:'A(Visa)',payDate:'2026-12-28',sentDate:'2026-12-23',receivedAt:1000,amount:12345,provisional:false,...over});
const apply=(txs,bills,map={'A(Visa)':'visa'},skipped=[])=>fn('applyCardBills')(txs,bills,map,new Set(skipped));

test('引落日と同じ月の回へ金額を入れ、自動で入れたことを控える',()=>{
  const result=apply([card()],[bill()]);
  assert.deepEqual(plain(result.txs[0].overrides),{'2026-12-28':12345});
  assert.deepEqual(plain(result.txs[0].autoOverrides),{'2026-12-28':12345});
  assert.deepEqual(plain(result.applied),[{txId:'visa',label:'カードA',date:'2026-12-28',amount:12345,provisional:false,count:1,expected:1}]);
});

test('同じ内容をもう一度受け取っても取引を変えない',()=>{
  const first=apply([card()],[bill()]);
  const second=apply(first.txs,[bill()]);
  assert.equal(second.txs,first.txs);
  assert.equal(second.applied.length,0);
});

test('仮確定は後から届いた確定で置き換え、受け取る順番には左右されない',()=>{
  const planned=bill({id:'p',amount:9000,provisional:true,receivedAt:3000}),fixed=bill({amount:8000,receivedAt:2000});
  const first=apply([card()],[planned]);
  assert.equal(first.applied[0].provisional,true);
  assert.equal(apply(first.txs,[planned,fixed]).txs[0].overrides['2026-12-28'],8000);
  assert.equal(apply([card()],[fixed,planned]).txs[0].overrides['2026-12-28'],8000);
});

test('手で確定した額は上書きしない',()=>{
  const manual=apply([card({overrides:{'2026-12-28':11111}})],[bill()]);
  assert.equal(manual.txs[0].overrides['2026-12-28'],11111);
  assert.equal(manual.kept.length,1);
  // 仮確定が入った後に直した場合も、確定メールで戻さない。
  const auto=apply([card()],[bill({amount:9000,provisional:true})]).txs[0];
  const edited=fn('setOccurrenceAmount')(auto,'2026-12-28',7000);
  assert.equal(apply([edited],[bill()]).txs[0].overrides['2026-12-28'],7000);
});

test('自動で入れた額を取り消したら、次の取得で入れ直さない',()=>{
  const auto=apply([card()],[bill()]).txs[0];
  const cleared=fn('setOccurrenceAmount')(auto,'2026-12-28',null);
  const result=apply([cleared],[bill()]);
  assert.equal(result.txs[0].overrides['2026-12-28'],undefined);
  assert.equal(result.kept.length,1);
});

test('請求0円も確定額として反映する',()=>{
  const result=apply([card()],[bill({amount:0})]);
  assert.equal(result.txs[0].overrides['2026-12-28'],0);
  assert.equal(result.applied.length,1);
  assert.equal(result.unreadable.length,0);
});

test('同じ引き落としに対応づけた複数カードは合計し、何枚分かを返す',()=>{
  const map={'A(Visa)':'visa','B(JCB)':'visa'},other=bill({id:'m2:0',card:'B(JCB)',amount:655});
  const one=apply([card()],[bill()],map);
  assert.deepEqual([one.applied[0].amount,one.applied[0].count,one.applied[0].expected],[12345,1,2]);
  const both=apply(one.txs,[bill(),other],map);
  assert.deepEqual([both.applied[0].amount,both.applied[0].count,both.applied[0].expected],[13000,2,2]);
});

test('引落日のないメールは、受信日の次の引き落としに入れる',()=>{
  const tenth=card({startDate:'2026-01-10'});
  assert.deepEqual(Object.keys(apply([tenth],[bill({payDate:'',sentDate:'2026-10-27'})]).txs[0].overrides),['2026-11-10']);
  assert.deepEqual(Object.keys(apply([card()],[bill({payDate:'',sentDate:'2026-12-11'})]).txs[0].overrides),['2026-12-28']);
});

test('先に払った回・予定のない月・反映しないカードには入れない',()=>{
  const txs=[card()];
  assert.equal(apply(txs,[bill()],undefined,['visa_2026-12-28']).txs,txs);
  assert.equal(apply([card({endDate:'2026-11-30'})],[bill()]).applied.length,0);
  const ignored=apply(txs,[bill()],{'A(Visa)':''});
  assert.equal(ignored.txs,txs);
  assert.equal(ignored.unmapped.length,0);
});

test('未設定・削除済みの対応先と、読めなかったメールを知らせる',()=>{
  assert.deepEqual(plain(apply([card()],[bill()],{}).unmapped),['A(Visa)']);
  assert.deepEqual(plain(apply([],[bill()]).unmapped),['A(Visa)']);
  const result=apply([card()],[bill({amount:null})]);
  assert.equal(result.txs[0].overrides,undefined);
  assert.deepEqual(plain(result.unreadable),[{card:'A(Visa)',sentDate:'2026-12-23'}]);
});

test('対応先を変えると、前の取引に自動で入れた額だけを取り消す',()=>{
  const auto=apply([card(),card({id:'other'})],[bill()]).txs;
  const cleared=fn('clearAutoCardAmounts')(auto,[bill()],'A(Visa)','visa');
  assert.deepEqual(plain(cleared[0].overrides),{});
  assert.deepEqual(plain(cleared[0].autoOverrides),{});
  const edited=[fn('setOccurrenceAmount')(auto[0],'2026-12-28',5)];
  assert.equal(fn('clearAutoCardAmounts')(edited,[bill()],'A(Visa)','visa')[0].overrides['2026-12-28'],5);
});

test('引き落とし日を移しても、自動で入れた額として更新を続ける',()=>{
  const auto=apply([card()],[bill({amount:9000,provisional:true})]).txs[0];
  const moved=fn('moveScheduledTransaction')(auto,'2026-12-28','2026-12-30','2026-12-24').transaction;
  assert.deepEqual(plain(moved.autoOverrides),{'2026-12-30':9000});
  assert.deepEqual(plain(apply([moved],[bill()]).txs[0].overrides),{'2026-12-30':12345});
});

test('受け取った内容の形式を確かめる',()=>{
  assert.equal(fn('cleanCardBills')({version:1,bills:[bill()]}).length,1);
  for(const bad of [null,{},{version:2,bills:[]},{version:1,bills:[bill({amount:-1})]},{version:1,bills:[bill({amount:'12'})]},{version:1,bills:[bill({payDate:'2026-13-01'})]},{version:1,bills:[bill({card:''})]}])
    assert.throws(()=>fn('cleanCardBills')(bad));
});

const URL_OK='https://script.google.com/macros/s/AKfy_test-1/exec';
test('合言葉は本文で送り、Googleのスクリプト以外のURLへは送らない',async()=>{
  respond=()=>JSON.stringify({version:1,bills:[bill()]});requests.length=0;
  assert.deepEqual(plain(await fn('fetchCardBills')({url:URL_OK,key:'k'})),{bills:[bill()],usages:null});
  assert.ok(!requests[0].url.includes('k='));
  assert.equal(requests[0].options.body,'{"key":"k"}');
  for(const url of ['','http://script.google.com/macros/s/a/exec','https://example.com/macros/s/a/exec','https://script.google.com.example.com/macros/s/a/exec',URL_OK.replace('/exec','/dev')])
    await assert.rejects(fn('fetchCardBills')({url,key:'k'}));
  assert.equal(requests.length,1);
});

test('合言葉違い・HTMLの応答・通信失敗は、理由がわかる文にする',async()=>{
  const failure=async body=>{respond=()=>body;try{await fn('fetchCardBills')({url:URL_OK,key:'k'});return '';}catch(error){return error.message;}};
  assert.match(await failure('{"error":"unauthorized"}'),/合言葉/);
  assert.match(await failure('<!DOCTYPE html><title>ログイン</title>'),/全員/);
  assert.match(await failure(new TypeError('Failed to fetch')),/通信/);
});

test('バックアップの設定と控えを検証し、正しいものは残す',()=>{
  const base={accounts:[],transactions:[card({overrides:{'2026-12-28':1},autoOverrides:{'2026-12-28':1}})],preferences:{cardMail:{url:URL_OK,key:'k',map:{'A(Visa)':'visa'}}}};
  const restored=fn('validateBackup')(plain(base));
  assert.equal(restored.preferences.cardMail.map['A(Visa)'],'visa');
  assert.throws(()=>fn('validateBackup')({...plain(base),preferences:{cardMail:{url:1}}}));
  assert.throws(()=>fn('validateBackup')({...plain(base),transactions:[card({autoOverrides:{x:1}})]}));
});
