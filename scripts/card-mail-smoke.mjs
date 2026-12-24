import { createRequire } from 'node:module';
import { readFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

// カードの引き落とし額の自動反映を、架空の口座・メールで画面から確かめる。クラウドと Google への通信は差し替える。
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright');
const root=fileURLToPath(new URL('../',import.meta.url));
const modules=process.env.REACT_MODULES||path.join(root,'node_modules');
const output=path.join(root,'.artifacts');await mkdir(output,{recursive:true});
const files={'/':'index.html','/account-storage.js':'account-storage.js','/investment-boot.js':'investment-boot.js'};
const server=createServer(async(req,res)=>{
  const file=files[new URL(req.url,'http://localhost').pathname];
  if(!file){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':'text/html');
  res.end(await readFile(path.join(root,file)));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const next=new Date();next.setDate(1);next.setMonth(next.getMonth()+1);
const payDate=`${next.getFullYear()}-${String(next.getMonth()+1).padStart(2,'0')}-15`;
const sentDate=new Date().toLocaleDateString('sv-SE'),receivedAt=Date.now();
const bill=(id,card,amount,extra={})=>({id,card,payDate,sentDate,receivedAt,amount,provisional:false,...extra});
let reply={version:1,bills:[bill('1','架空カード(Visa)',12345,{provisional:true}),bill('2','架空カード(JCB)',null,{payDate:''})]};
const received=[];
const scriptUrl='https://script.google.com/macros/s/smoke-test/exec';
let browser;
try{
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'msedge',headless:true});
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  context.setDefaultTimeout(15000);
  await context.route('**/*',async route=>{
    const request=route.request(),url=request.url();
    if(url.startsWith(origin)||url.startsWith('https://cdn.tailwindcss.com/'))return route.continue();
    if(url===scriptUrl){received.push({method:request.method(),body:request.postData()});return route.fulfill({contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:typeof reply==='string'?reply:JSON.stringify(reply)});}
    for(const [name,file] of [['react@','react/umd/react.production.min.js'],['react-dom@','react-dom/umd/react-dom.production.min.js']])
      if(url.includes(`unpkg.com/${name}`))return route.fulfill({contentType:'application/javascript',body:await readFile(path.join(modules,file),'utf8')});
    return route.abort();
  });
  await context.addInitScript(({day})=>{
    const cloud=JSON.parse(sessionStorage.getItem('fixture')||'null')||{accounts:[{id:'bank',name:'架空銀行',balance:500000,color:'#6366f1'}],
      transactions:[{id:'card',label:'架空カード',type:'expense',category:'カード',amount:30000,startDate:day,recurring:true,frequency:'monthly',adjustBizDay:'next',accountId:'bank'},{id:'rent',label:'家賃',type:'expense',category:'家賃',amount:70000,startDate:day,recurring:true,frequency:'monthly',accountId:'bank'}],
      loans:[],budgets:{},skipped:[],preferences:{autoSalary:false,autoLoanPayments:false}};
    window.fixtureCloud=cloud;window.fixtureWrites=[];
    const query=(op,payload)=>{
      const filters=[];
      const run=async()=>{
        if(op==='write')for(const row of [payload]){const key=row.key||builder.key;cloud[key]=row.value;window.fixtureWrites.push(key);sessionStorage.setItem('fixture',JSON.stringify(cloud));}
        return {data:Object.entries(cloud).filter(([key])=>filters.every(fn=>fn(key))).map(([key,value])=>({key,value,updated_at:'2026-10-01T00:00:00Z'})),error:null};
      };
      const builder={select:()=>builder,in:(_key,keys)=>{filters.push(key=>keys.includes(key));return builder;},eq:(field,value)=>{if(field==='key'){builder.key=value;filters.push(key=>key===value);}return builder;},maybeSingle:async()=>({data:(await run()).data[0]||null,error:null}),then:(resolve,reject)=>run().then(resolve,reject)};
      return builder;
    };
    const client={auth:{getSession:async()=>({data:{session:{user:{id:'fixture-user',email:'test@example.invalid'}}},error:null}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},from:()=>({select:()=>query('read'),upsert:value=>query('write',value),update:value=>query('write',value),insert:value=>query('write',value)})};
    Object.defineProperty(window,'supabase',{configurable:true,get:()=>({createClient:()=>client}),set(){}});
  },{day:`${new Date().getFullYear()}-01-15`});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',message=>{if(message.type()==='error'&&!message.text().includes('Failed to load resource'))errors.push(message.text());});
  page.on('dialog',dialog=>dialog.accept());
  const cardTx=()=>page.evaluate(()=>window.fixtureCloud.transactions.find(tx=>tx.id==='card'));
  const amounts=async()=>Object.values((await cardTx()).overrides||{});
  const openSettings=async()=>{await page.getByRole('button',{name:'設定を開く'}).click();await page.getByRole('heading',{name:'カードの引き落とし額（メールから自動反映）'}).scrollIntoViewIfNeeded();};

  const openAnalysis=async()=>{await page.getByRole('button',{name:'分析',exact:true}).filter({visible:true}).first().click();await page.getByText('カード明細の取り込み').scrollIntoViewIfNeeded();};

  await page.goto(origin+'/');
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('header')||document.body).position==='sticky');
  assert.equal(received.length,0,'設定するまで通信しない');
  await openSettings();
  await page.getByLabel('スクリプトのURL').fill(scriptUrl);
  await page.getByLabel('合言葉').fill('smoke-key');
  await page.getByRole('button',{name:'接続して確認'}).click();
  await page.getByLabel('架空カード(Visa)').waitFor();
  assert.deepEqual(received,[{method:'POST',body:'{"key":"smoke-key"}'}]);
  assert.deepEqual(await amounts(),[],'反映先を選ぶまで金額を入れない');
  await page.getByText('のメールに金額がありません').waitFor();

  await page.getByLabel('架空カード(Visa)').selectOption('card');
  await page.getByText(/カードの引き落とし額を反映: 架空カード .*¥12,345（仮確定）/).waitFor();
  assert.deepEqual(await amounts(),[12345]);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'スマホ幅で横にはみ出さない');
  await page.screenshot({path:path.join(output,'card-mail-settings.png')});
  // 反映先を選び直すと、前の取引から取り消して新しい取引に入る。
  await page.getByLabel('架空カード(Visa)').selectOption('rent');
  await page.waitForFunction(()=>Object.values(window.fixtureCloud.transactions[1].overrides||{})[0]===12345);
  assert.deepEqual(await amounts(),[]);
  await page.getByLabel('架空カード(Visa)').selectOption('card');
  await page.waitForFunction(()=>Object.values(window.fixtureCloud.transactions[0].overrides||{})[0]===12345);

  // 開き直すと、設定を触らなくても確定メールの金額に変わる。
  reply={version:1,bills:[...reply.bills,bill('3','架空カード(Visa)',11000)]};
  await page.reload();
  await page.getByText(/カードの引き落とし額を反映: 架空カード .*¥11,000/).waitFor();
  assert.deepEqual(await amounts(),[11000]);
  await page.screenshot({path:path.join(output,'card-mail-launch.png')});

  // もう一度開いても、取引を保存し直さない。
  const before=received.length;
  await page.reload();
  await openSettings();
  await page.getByLabel('架空カード(Visa)').waitFor();
  assert.equal(received.length,before+1);
  assert.deepEqual(await page.evaluate(()=>window.fixtureWrites.filter(key=>key==='transactions')),[]);

  // 利用のメールも届くと、次の引き落としの見込みと、請求の届いた月の内訳が入る。
  const payMonth=payDate.slice(0,7);
  await page.getByText('スクリプトを新しい内容に更新すると').waitFor();
  reply={...reply,usages:[{id:'u1',card:'架空カード(Visa)',date:sentDate,store:'架空スーパー',amount:8000,payMonth,once:true},{id:'u2',card:'架空カード(Visa)',date:sentDate,store:'',amount:60000,payMonth:'',once:true}]};
  await page.getByRole('button',{name:'今すぐ確認'}).click();
  await page.getByText(/カードの利用から見込みを更新: 架空カード .*¥60,000.*カードの内訳を追加: 架空カード/).waitFor();
  await page.getByText('利用はこれまで ¥60,000（1件）。この額を見込みにしています').waitFor();
  assert.deepEqual(Object.values((await cardTx()).usageEstimates),[60000]);
  assert.deepEqual(await amounts(),[11000],'見込みは確定額に混ぜない');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'スマホ幅で横にはみ出さない');
  await page.getByText('利用はこれまで ¥60,000').scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(output,'card-usage-settings.png')});
  await page.reload();
  await openAnalysis();
  await page.getByText('2件・架空カード・メールから').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.fixtureWrites.filter(key=>['transactions','cardStatements'].includes(key))),[],'開き直しても保存し直さない');
  await page.getByRole('button',{name:'分類を直す'}).click();
  await page.getByRole('dialog').getByLabel('架空スーパーのカテゴリ').selectOption('日用品');
  await page.screenshot({path:path.join(output,'card-usage-categories.png')});
  await page.getByRole('dialog').getByRole('button',{name:'保存',exact:true}).click();
  await page.waitForFunction(()=>window.fixtureCloud.cardStatements?.stores['架空スーパー']==='日用品');
  assert.equal(await page.evaluate(()=>window.fixtureCloud.cardStatements.statements[0].auto),true);
  await page.getByRole('listitem').filter({hasText:'メールから'}).getByRole('button',{name:'削除'}).click();
  await page.waitForFunction(()=>window.fixtureCloud.cardStatements.statements.length===0);
  await page.reload();
  await openSettings();
  await page.getByText('利用はこれまで ¥60,000').waitFor();
  assert.equal(await page.evaluate(()=>window.fixtureCloud.cardStatements.statements.length),0,'削除した内訳を作り直さない');

  // 取得に失敗しても、アプリと反映済みの金額はそのまま使える。
  reply='<!DOCTYPE html><title>ログイン</title>';
  await page.getByRole('button',{name:'今すぐ確認'}).click();
  await page.getByRole('alert').filter({hasText:'全員'}).waitFor();
  assert.deepEqual(await amounts(),[11000]);
  await page.getByRole('button',{name:'自動反映をやめる'}).click();
  await page.waitForFunction(()=>!window.fixtureCloud.preferences.cardMail);
  await page.waitForFunction(()=>window.fixtureCloud.transactions.every(tx=>!tx.usageEstimates));
  assert.deepEqual(await amounts(),[11000]);
  assert.deepEqual(errors,[]);
  console.log('画面確認完了: 接続・反映先の選択と変更・起動時の自動反映・二重反映なし・利用からの見込み・内訳の分類と削除・取得失敗・解除');
}finally{
  await browser?.close();await new Promise(resolve=>server.close(resolve));
}
