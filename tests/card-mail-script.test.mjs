import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// メールの書式は実物に合わせ、金額・カードは架空の値にしている。
const source=readFileSync(new URL('../gas/card-bills/Code.gs',import.meta.url),'utf8');
const manifest=JSON.parse(readFileSync(new URL('../gas/card-bills/appsscript.json',import.meta.url),'utf8'));
const plain=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));
function load(messages=[],props={KEY:'secret'}){
  const queries=[];
  const context={
    PropertiesService:{getScriptProperties:()=>({getProperty:name=>props[name]??null,setProperty:(name,value)=>{props[name]=value;}})},
    ContentService:{MimeType:{JSON:'json',TEXT:'text'},createTextOutput:text=>({text,setMimeType(){return this;}})},
    Utilities:{
      getUuid:()=>'0000-1111',
      base64DecodeWebSafe:value=>[...Buffer.from(value,'base64url')],
      newBlob:bytes=>({getDataAsString:charset=>new TextDecoder(charset).decode(Uint8Array.from(bytes))}),
      formatDate:date=>new Date(date.getTime()+9*3600000).toISOString().slice(0,10)
    },
    Gmail:{Users:{Messages:{
      list:(_user,options)=>{queries.push(options.q);return {messages:options.pageToken?[]:messages.map(({id})=>({id}))};},
      get:(_user,id)=>messages.find(message=>message.id===id)
    }}},
    console:{log(){},error(){}}
  };
  runInNewContext(source,context);
  return {context,queries,props,call:(name,...args)=>plain(runInNewContext(name,context)(...args))};
}
const parse=mail=>load().call('parseCardMail',mail);
const RAKUTEN='楽天カード株式会社 <info@mail.rakuten-card.co.jp>',PAYPAY='PayPayカード <paypaycard-info@mail.paypay-card.co.jp>',VIEW='株式会社ビューカード <viewcard@mail.viewsnet.jp>',SMBC='三井住友カード <statement@vpass.ne.jp>';

test('楽天カードの確定額・カード名・引落日を読む',()=>{
  const text='ご請求金額のご案内\nいつも 楽天カード（Visa） をご利用いただきありがとうございます。\n\n[ご利用カード]\n楽天カード（Visa）\n\n[お支払い日]\n2026/12/28\n\n[お支払い方法]\n口座振替\n\n[ご請求口座]\n架空銀行\n\n[ご請求金額]\n12,345円（確定）\n\n●ご利用明細は「ご請求金額の照会」にて';
  assert.deepEqual(parse({from:RAKUTEN,subject:'【楽天カード】カードご請求金額のご案内',text}),[{card:'楽天カード(Visa)',payDate:'2026-12-28',amount:12345,provisional:false}]);
});

test('楽天カードの請求0円は0円として読む',()=>{
  const text='[ご利用カード]\n楽天カード（Mastercard）\n\n[お支払い日]\n2026/11/27\n\n[お支払い方法]\n口座振替\n\n[お支払い金額]\n0円（確定）';
  assert.deepEqual(parse({from:RAKUTEN,subject:'【楽天カード】お支払い金額のご案内（お支払い金額の無い方にもご案内しております）',text}),[{card:'楽天カード(Mastercard)',payDate:'2026-11-27',amount:0,provisional:false}]);
});

test('楽天カードの予定額はカードごとに仮確定で読み、合計は使わない',()=>{
  const text='[合計お支払予定金額]\n3,000円\n\n[お支払日]\n2026/12/28\n\n[ご利用カード]\n楽天カード（Visa）\n\n[お支払予定金額]\n2,000円\n\n[お支払方法]\n口座振替\n\n[ご利用カード]\n楽天カード（JCB）\n\n[お支払予定金額]\n1,000円\n\n[お支払方法]\n口座振替';
  assert.deepEqual(parse({from:RAKUTEN,subject:'【楽天カード】お支払予定金額のご案内',text}),[
    {card:'楽天カード(Visa)',payDate:'2026-12-28',amount:2000,provisional:true},
    {card:'楽天カード(JCB)',payDate:'2026-12-28',amount:1000,provisional:true}
  ]);
});

test('PayPayカードの確定と仮確定を区別し、説明文の0円を拾わない',()=>{
  const body=(label,state)=>`2026年12月の${label}のお知らせ\n━━━━\n${label}：6,543円（${state}）\n━━━━\n利用カード：PayPayカード（Mastercard）\n支払い日：2026年12月28日（月）\n支払い口座：架空銀行\n※ 請求金額が0円となった方にも`;
  assert.deepEqual(parse({from:PAYPAY,subject:'12月の請求金額のお知らせ',text:body('請求金額','確定')}),[{card:'PayPayカード(Mastercard)',payDate:'2026-12-28',amount:6543,provisional:false}]);
  assert.deepEqual(parse({from:PAYPAY,subject:'12月の請求予定金額のお知らせ',text:body('請求予定金額','仮確定')}),[{card:'PayPayカード(Mastercard)',payDate:'2026-12-28',amount:6543,provisional:true}]);
});

test('ビューカードの支払総額と引落日を読む',()=>{
  const text='次回のお引落しについて、ご案内いたします。 お支払総額（確定済み） 4,321 円 お引落日 2026年10月5日（月） お引落口座 架空銀行';
  assert.deepEqual(parse({from:VIEW,subject:'【ビューカード】次回お引落日は10月5日（月）です。',text}),[{card:'ビューカード',payDate:'2026-10-05',amount:4321,provisional:false}]);
});

test('三井住友カードは金額があれば読み、なければ読めなかったと返す',()=>{
  const head='山田 様\n\n三井住友カード（ＮＬ）をご利用いただきありがとうございます。\n次回のお支払い金額のお知らせです。\n\n';
  const subject='お支払い金額のお知らせ';
  assert.deepEqual(parse({from:SMBC,subject,text:head+'お支払い合計額\n23,456円\n保有Vポイント 789ポイント'}),[{card:'三井住友カード(NL)',payDate:'',amount:23456,provisional:false}]);
  assert.deepEqual(parse({from:SMBC,subject,text:head+'Vpassの設定でお支払い合計額やポイントをメールで表示できます。\n登録番号 00209号'}),[{card:'三井住友カード(NL)',payDate:'',amount:null,provisional:false}]);
});

test('対象外の件名と、表示名だけ似せた送信元は無視する',()=>{
  const text='[ご利用カード]\n楽天カード（Visa）\n[ご請求金額]\n1円';
  assert.deepEqual(parse({from:RAKUTEN,subject:'【お知らせ】今月のご請求金額とお支払い金額調整サービスのご案内',text}),[]);
  assert.deepEqual(parse({from:'"info@mail.rakuten-card.co.jp" <x@example.com>',subject:'カードご請求金額のご案内',text}),[]);
  assert.deepEqual(parse({from:PAYPAY,subject:'【ご確認ください】お引き落としは11月27日（金）です',text:'請求金額'}),[]);
});

const encode=(text,asBytes)=>asBytes?[...Buffer.from(text)]:Buffer.from(text).toString('base64url');
const mail=(id,from,subject,parts)=>({id,internalDate:String(Date.UTC(2026,11,22,16)),payload:{mimeType:'multipart/alternative',headers:[{name:'From',value:from},{name:'Subject',value:subject}],
  parts:parts.map(([mimeType,text,asBytes])=>({mimeType,headers:[{name:'Content-Type',value:`${mimeType}; charset="UTF-8"`}],body:{data:encode(text,asBytes)}}))}});
const viewHtml='<style>.a{width:1円}</style><table><tr><td>お支払総額（確定済み）</td></tr><tr><td><b>4,321</b>&nbsp;円</td></tr><tr><td>お引落日</td><td>2026年10月5日（月）</td></tr></table>';

test('本文がHTMLだけのメールも読み、日本時間の受信日を付け、氏名や本文は返さない',()=>{
  const {call,queries}=load([mail('m1',VIEW,'【ビューカード】次回お引落日は10月5日（月）です。',[['text/html',viewHtml,true]])]);
  assert.deepEqual(call('collectCardBills'),[{id:'m1:0',card:'ビューカード',payDate:'2026-10-05',sentDate:'2026-12-23',receivedAt:Date.UTC(2026,11,22,16),amount:4321,provisional:false}]);
  assert.ok(queries.every(query=>query.includes('newer_than:45d')&&query.includes('from:')));
});

test('テキスト版に金額がなければHTML版から読む',()=>{
  const head='山田 様 三井住友カード（ＮＬ）をご利用いただきありがとうございます。';
  const {call}=load([mail('m2',SMBC,'お支払い金額のお知らせ',[['text/plain',head,false],['text/html',`<p>${head}</p><p>お支払い合計額</p><p>¥9,876</p>`,false]])]);
  assert.equal(call('collectCardBills')[0].amount,9876);
});

const post=(loaded,body)=>JSON.parse(runInNewContext('doPost',loaded.context)({postData:{contents:body}}).text);
test('合言葉が合うときだけ金額を返す',()=>{
  const loaded=load([mail('m1',VIEW,'次回お引落日は10月5日です',[['text/html',viewHtml,false]])]);
  assert.equal(post(loaded,'{"key":"secret"}').bills.length,1);
  for(const body of ['{"key":"wrong"}','{}','null','こわれた本文'])assert.deepEqual(post(loaded,body),{error:'unauthorized'});
  assert.deepEqual(post(load([],{}),'{"key":""}'),{error:'not_configured'});
});

test('権限はGmailの読み取りだけで、合言葉をソースに書いていない',()=>{
  assert.deepEqual(manifest.oauthScopes,['https://www.googleapis.com/auth/gmail.readonly']);
  assert.deepEqual(manifest.webapp,{executeAs:'USER_DEPLOYING',access:'ANYONE_ANONYMOUS'});
  assert.ok(!/GmailApp|UrlFetchApp|MailApp/.test(source));
  const loaded=load([],{});loaded.call('setup');
  assert.ok(loaded.props.KEY.length>=8);
});

const usage=item=>load().call('parseUsageMail',item);
const QUICK='━━━━\n【速報版】カード利用お知らせメール\n━━━━\n\n楽天カード（Visa）をご利用いただき誠にありがとうございます。\n＜速報情報＞\n\n■利用日: 2026/12/20\n■利用者: 本人\n■利用金額: 10,000 円\n\n■利用日: 2026/12/21\n■利用者: 本人\n■利用金額: 2,345 円\n\n━━━━\n実際の利用とは異なる金額でメールが届いた場合';
const FIXED='カード利用お知らせメール\n\n楽天カード（Visa）をご利用いただき誠にありがとうございます。\n\n<カードご利用情報>\n\n《ショッピングご利用分》\n■利用日: 2026/12/11\n■利用先: 架空ストア　渋谷店\n■利用者: 本人\n■支払方法: 1回\n■利用金額: 6,000 円\n■支払月: 2027/01\n\n■利用日: 2026/12/12\n■利用先: 架空家電\n■利用者: 本人\n■支払方法: 3回\n■利用金額: 30,000 円\n■支払月: 2027/02\n\n■ご利用明細のご確認\nhttps://example.com/\n■お支払金額を調整したい方へ\n0円';
const FLASH=(store,amount)=>`PayPayカード（Mastercard）利用速報\n\n${store}\n2026年12月22日 9:01\n${amount}円\n\nPayPayで取引履歴とポイントを確認\n利用速報をPayPayアプリのプッシュ通知で受け取ろう`;

test('楽天カードの速報は、1通に載った利用を全部読む',()=>{
  assert.deepEqual(usage({from:RAKUTEN,subject:'【速報版】カード利用のお知らせ(本人ご利用分)',text:QUICK}),[
    {card:'楽天カード(Visa)',date:'2026-12-20',store:'',amount:10000,payMonth:'',once:true},
    {card:'楽天カード(Visa)',date:'2026-12-21',store:'',amount:2345,payMonth:'',once:true}
  ]);
});

test('楽天カードの確定版は、店名・支払月・1回払いかどうかも読む',()=>{
  assert.deepEqual(usage({from:RAKUTEN,subject:'カード利用のお知らせ(本人ご利用分)',text:FIXED}),[
    {card:'楽天カード(Visa)',date:'2026-12-11',store:'架空ストア 渋谷店',amount:6000,payMonth:'2027-01',once:true},
    {card:'楽天カード(Visa)',date:'2026-12-12',store:'架空家電',amount:30000,payMonth:'2027-02',once:false}
  ]);
});

test('PayPayカードの利用速報を読み、キャッシングは数えない',()=>{
  const subject='PayPayカード（Mastercard）利用速報';
  assert.deepEqual(usage({from:PAYPAY,subject,text:FLASH('Mastercard国内加盟店','3,456')}),[{card:'PayPayカード(Mastercard)',date:'2026-12-22',store:'',amount:3456,payMonth:'',once:true}]);
  assert.deepEqual(usage({from:PAYPAY,subject,text:FLASH('キャッシング利用','50,000')}),[]);
});

test('利用メールも、件名か送信元が違えば無視する',()=>{
  assert.deepEqual(usage({from:'"info@mail.rakuten-card.co.jp" <x@example.com>',subject:'カード利用のお知らせ',text:FIXED}),[]);
  assert.deepEqual(usage({from:RAKUTEN,subject:'【楽天ポイント進呈のお知らせ】カード利用による12月獲得ポイント',text:FIXED}),[]);
  assert.deepEqual(usage({from:PAYPAY,subject:'本人認証をして取引を完了してください',text:FLASH('Mastercard国内加盟店','1')}),[]);
});

test('利用は直近70日から集め、請求と分けて返す',()=>{
  const loaded=load([
    mail('u1',RAKUTEN,'カード利用のお知らせ(本人ご利用分)',[['text/plain',FIXED,true]]),
    mail('b1',VIEW,'次回お引落日は10月5日です',[['text/html',viewHtml,false]])
  ]);
  const data=post(loaded,'{"key":"secret"}');
  assert.equal(data.version,1);
  assert.deepEqual(data.bills.map(item=>item.id),['b1:0']);
  assert.deepEqual(data.usages.map(item=>item.id),['u1:0','u1:1']);
  assert.deepEqual(Object.keys(data.usages[0]).sort(),['amount','card','date','id','once','payMonth','store']);
  assert.ok(loaded.queries.some(query=>query.includes('newer_than:70d')&&query.includes('利用速報')));
});
