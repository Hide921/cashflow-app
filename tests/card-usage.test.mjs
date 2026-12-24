import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const start=html.search(/<script>\s*const \{ useState/);
const source=html.slice(html.indexOf('>',start)+1,html.indexOf('</script>',start)).replace(/ReactDOM\.createRoot[\s\S]*$/,'');
const context={React:{createElement:()=>null},supabase:{createClient:()=>({})},window:{location:{hostname:'localhost',search:'',protocol:'file:'}},URLSearchParams};
runInNewContext(source,context);
const fn=name=>runInNewContext(name,context);
const plain=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));

const TODAY='2026-12-24',A='A(Visa)',B='B(JCB)';
const card=(over={})=>({id:'visa',label:'カードA',type:'expense',category:'カード',amount:30000,startDate:'2026-01-27',recurring:true,frequency:'monthly',adjustBizDay:'next',accountId:'bank',...over});
const bill=(over={})=>({id:'b1:0',card:A,payDate:'2026-12-28',sentDate:'2026-12-23',receivedAt:1000,amount:12345,provisional:false,...over});
let serial=0;
const quick=(date,amount,over={})=>({id:`q${++serial}:0`,card:A,date,store:'',amount,payMonth:'',once:true,...over});
const fixed=(date,amount,payMonth,store='架空ストア',over={})=>({id:`f${++serial}:0`,card:A,date,store,amount,payMonth,once:true,...over});
const estimate=(txs,bills,usages,map={[A]:'visa'},skipped=[])=>fn('applyCardUsages')(txs,bills,usages,map,new Set(skipped),TODAY);
const amounts=result=>plain(result.txs[0].usageEstimates)||{};

test('利用の合計が予定額を超えたら、翌月の引き落としの見込みにする',()=>{
  const result=estimate([card()],[],[quick('2026-12-10',20000),quick('2026-12-20',15000)]);
  assert.deepEqual(amounts(result),{'2027-01-27':35000});
  assert.deepEqual(plain(result.changed),[{txId:'visa',label:'カードA',date:'2027-01-27',amount:35000,count:2}]);
  const [event]=fn('expandRec')(result.txs[0],new Date(2027,0,1),new Date(2027,0,31),null);
  assert.equal(event.amt,-35000);
});

test('利用の合計が予定額より少ないうちは、予定額のままにする',()=>{
  const txs=[card()],result=estimate(txs,[],[quick('2026-12-10',20000)]);
  assert.equal(result.txs,txs);
  // 取り消しなどで下回ったら、前の見込みも消す。
  assert.equal(estimate([card({usageEstimates:{'2027-01-27':35000}})],[],[quick('2026-12-10',20000)]).txs[0].usageEstimates,undefined);
});

test('速報と確定版は同じ利用なので、日付が数日ずれても1回だけ数える',()=>{
  const usages=[quick('2026-12-07',40000),fixed('2026-12-09',40000,'2027-01'),quick('2026-12-10',40000)];
  assert.deepEqual(amounts(estimate([card()],[],usages)),{'2027-01-27':80000});
});

test('支払月は確定版の値を使い、1回払い以外は数えない',()=>{
  const usages=[quick('2026-11-26',50000),fixed('2026-11-26',50000,'2027-01'),quick('2026-12-01',90000),fixed('2026-12-01',90000,'2027-01','架空家電',{once:false})];
  assert.deepEqual(amounts(estimate([card()],[],usages)),{'2027-01-27':50000});
});

test('請求メールが届いた月は見込みを使わず、請求に入らなかった速報は次の月へ送る',()=>{
  const usages=[fixed('2026-11-05',12345,'2026-12'),quick('2026-11-29',45000)];
  assert.deepEqual(amounts(estimate([card()],[bill()],usages)),{'2027-01-27':45000});
  // 請求額に収まる速報は、請求済みとみなす。
  assert.deepEqual(amounts(estimate([card()],[bill({amount:57345})],usages)),{});
});

test('確定版のメールがないカードの速報は、請求が届いたら終わりにする',()=>{
  assert.deepEqual(amounts(estimate([card()],[bill({amount:100})],[quick('2026-11-29',45000)])),{});
});

test('同じ引き落としの複数カードは合計し、反映しないカードと払い済みの回は除く',()=>{
  const usages=[quick('2026-12-10',20000),quick('2026-12-11',15000,{card:B})];
  assert.deepEqual(amounts(estimate([card()],[],usages,{[A]:'visa',[B]:'visa'})),{'2027-01-27':35000});
  assert.deepEqual(amounts(estimate([card()],[],usages,{[A]:'visa',[B]:''})),{});
  assert.deepEqual(amounts(estimate([card()],[],[quick('2026-12-10',99999)],undefined,['visa_2027-01-27'])),{});
});

test('確定額は見込みより優先し、同じ内容なら取引を変えない',()=>{
  const usages=[quick('2026-12-10',50000)],first=estimate([card()],[],usages);
  const again=estimate(first.txs,[],usages);
  assert.equal(again.txs,first.txs);
  assert.equal(again.changed.length,0);
  const manual=fn('setOccurrenceAmount')(first.txs[0],'2027-01-27',44444);
  assert.equal(fn('occurrenceAmount')(manual,'2027-01-27'),44444);
  assert.equal(fn('occurrenceAmount')(first.txs[0],'2027-01-27'),50000);
  assert.equal(fn('occurrenceAmount')(first.txs[0],'2027-02-27'),30000);
});

test('見込みのある回を予定額へ直すと、予定額が確定額として残る',()=>{
  const tx=card({usageEstimates:{'2027-01-27':50000}});
  const same=fn('editOccurrence')(tx,'2027-01-27',{amount:50000},new Set(),TODAY).transaction;
  assert.equal(same.overrides,undefined);
  assert.equal(fn('editOccurrence')(tx,'2027-01-27',{amount:30000},new Set(),TODAY).transaction.overrides['2027-01-27'],30000);
});

test('引き落とし日を移しても見込みの額を保つ',()=>{
  const moved=fn('moveScheduledTransaction')(card({usageEstimates:{'2027-01-27':50000}}),'2027-01-27','2027-01-29',TODAY).transaction;
  const [event]=fn('expandRec')(moved,new Date(2027,0,1),new Date(2027,0,31),null);
  assert.equal(event.amt,-50000);
  assert.deepEqual(amounts(estimate([moved],[],[quick('2026-12-10',60000)])),{'2027-01-29':60000});
});

test('古いスクリプトの応答では利用なしとして扱い、壊れた利用は受け付けない',()=>{
  const clean=fn('cleanCardUsages');
  assert.equal(clean({version:1,bills:[]}),null);
  assert.equal(clean({usages:[quick('2026-12-10',1),fixed('2026-12-10',1,'2027-01')]}).length,2);
  for(const bad of [{amount:-1},{amount:'1'},{date:'2026-13-01'},{payMonth:'2027-13'},{card:''},{store:1}])assert.throws(()=>clean({usages:[quick('2026-12-10',1,bad)]}));
});

test('バックアップの見込みを検証し、正しいものは残す',()=>{
  const data=over=>({accounts:[],transactions:[card(over)]});
  assert.equal(fn('validateBackup')(data({usageEstimates:{'2027-01-27':1}})).transactions[0].usageEstimates['2027-01-27'],1);
  assert.throws(()=>fn('validateBackup')(data({usageEstimates:{x:1}})));
});

const statements=(bills,usages,cardData={statements:[],stores:{}},map={[A]:'visa'},txs=[card()],skipped=[])=>fn('applyCardItems')(txs,bills,usages,map,cardData,new Set(skipped));
const lines=statement=>plain(statement.items).map(item=>[item.store,item.amount]);
const DEC=[fixed('2026-11-05',4000,'2026-12','架空スーパー'),fixed('2026-11-11',8000,'2026-12','架空モバイル')];

test('請求のあった月の利用を内訳にし、差額の行で合計を請求額に合わせる',()=>{
  const result=statements([bill()],[...DEC,fixed('2026-12-11',999,'2027-01'),quick('2026-11-05',4000)]);
  const [made]=result.cardData.statements;
  assert.deepEqual([made.payMonth,made.txId,made.total,made.auto],['2026-12','visa',12345,true]);
  assert.deepEqual(lines(made),[['架空スーパー',4000],['架空モバイル',8000],['A(Visa)（内訳なし）',345]]);
  assert.deepEqual(plain(result.added),[{payMonth:'2026-12',label:'カードA',count:2}]);
  const stats=fn('buildMonthlyStats')([card()],new Date(2026,11,1),new Set(),false,result.cardData);
  assert.equal(stats.expense,12345);
});

test('同じ内容なら明細を保存し直さず、差額のない月には差額の行を作らない',()=>{
  const first=statements([bill({amount:12000})],DEC);
  assert.equal(first.cardData.statements[0].items.length,2);
  assert.equal(statements([bill({amount:12000})],DEC,first.cardData).cardData,first.cardData);
});

test('仮確定から確定に変わると合計を直し、期限切れのメールの行は残す',()=>{
  const first=statements([bill({amount:12000,provisional:true})],DEC).cardData;
  const next=statements([bill({amount:12000,provisional:true}),bill({id:'b2:0',amount:12500})],[DEC[1]],first);
  assert.equal(next.cardData.statements[0].id,first.statements[0].id);
  assert.deepEqual(lines(next.cardData.statements[0]).map(([,amount])=>amount),[4000,8000,500]);
  assert.equal(next.added.length,0);
});

test('CSVの明細・削除した月・利用のない月・払い済みの回には作らない',()=>{
  const csv={statements:[{id:'c',payMonth:'2026-12',txId:'visa',total:1,items:[]}],stores:{}};
  assert.equal(statements([bill()],DEC,csv).cardData,csv);
  const gone={statements:[],stores:{},dismissed:['visa_2026-12']};
  assert.equal(statements([bill()],DEC,gone).cardData,gone);
  assert.equal(statements([bill()],[]).cardData.statements.length,0);
  assert.equal(statements([bill()],DEC,undefined,undefined,undefined,['visa_2026-12-28']).cardData.statements.length,0);
});

test('複数カードの引き落としでは、内訳のないカードの分も1行で残す',()=>{
  const made=statements([bill({amount:12000}),bill({id:'b9:0',card:B,amount:700})],DEC,undefined,{[A]:'visa',[B]:'visa'}).cardData.statements[0];
  assert.equal(made.total,12700);
  assert.deepEqual(lines(made).at(-1),['B(JCB)（内訳なし）',700]);
});

test('反映先を変えると、その月の自動の内訳も新しい取引へ移る',()=>{
  const txs=[card(),card({id:'other',label:'カードC'})],first=statements([bill()],DEC,undefined,undefined,txs).cardData;
  const moved=statements([bill()],DEC,first,{[A]:'other'},txs).cardData;
  assert.deepEqual(plain(moved.statements).map(item=>item.txId),['other']);
  assert.equal(statements([bill()],DEC,first,{[A]:''},txs).cardData.statements.length,0);
});

test('バックアップでも、自動の明細と削除した月の控えを保つ',()=>{
  const cardData={...plain(statements([bill()],DEC).cardData),dismissed:['visa_2026-11']};
  const restored=fn('validateBackup')({accounts:[],transactions:[card()],cardStatements:cardData}).cardStatements;
  assert.equal(restored.statements[0].auto,true);
  assert.deepEqual(plain(restored.dismissed),['visa_2026-11']);
  assert.throws(()=>fn('validateBackup')({accounts:[],transactions:[],cardStatements:{...cardData,dismissed:[1]}}));
});

test('旅行の予約は娯楽、差額の行はカードに分類する',()=>{
  assert.equal(fn('cardCategory')('架空トラベル 国内宿泊'),'娯楽');
  assert.equal(fn('cardCategory')('楽天カード(Visa)（内訳なし）'),'カード');
});

test('クラウド保存で項目の順番が変わっても、同じ内容なら保存し直さない',()=>{
  const first=plain(statements([bill()],DEC).cardData);
  const shuffled={...first,statements:first.statements.map(item=>({...item,items:item.items.map(line=>Object.fromEntries(Object.entries(line).reverse()))}))};
  assert.equal(statements([bill()],DEC,shuffled).cardData,shuffled);
});

test('予定額に届かない利用も、これまでの合計として返す',()=>{
  const result=estimate([card()],[],[quick('2026-12-10',20000)]);
  assert.deepEqual(plain(result.totals),[{txId:'visa',date:'2027-01-27',amount:20000,count:1,used:false}]);
});
