// 画面の部品だけを保存し、圏外でも開けるようにする。家計のデータ（別のサイトとの通信）には触れない。
const CACHE='cashflow-shell-v1';
const HOME=self.registration.scope;
const WAIT_MS=4000;
const same=url=>url.startsWith(HOME);
const plainUrl=url=>{const value=new URL(url);return value.origin+value.pathname;};

// 画面を保存するときは、使う部品を先にそろえる。画面だけ新しく見た目がない、という状態を作らない。
async function keepHome(response){
  const cache=await caches.open(CACHE),html=await response.clone().text();
  const parts=[...html.matchAll(/(?:src|href)="(\.\/[^"]+)"/g)].map(match=>new URL(match[1],HOME).href);
  for(const url of parts){
    if(await cache.match(url))continue;
    const part=await fetch(url);
    if(!part.ok)throw new Error(url);
    await cache.put(url,part);
  }
  await cache.put(HOME,response);
  for(const request of await cache.keys())if(new URL(request.url).search&&!parts.includes(request.url))await cache.delete(request);
}
// つながるときは必ず最新を使い、つながらない・遅すぎるときだけ保存した画面を出す。
async function newest(event,key,keep){
  const cache=await caches.open(CACHE);
  let timer;
  const network=fetch(event.request.url,{cache:'no-cache',credentials:'same-origin'}).then(response=>{
    if(response.ok)event.waitUntil(keep(response.clone()).catch(()=>{}));
    return response;
  });
  const saved=await cache.match(key);
  if(!saved)return network;
  const late=new Promise(resolve=>{timer=setTimeout(()=>resolve(saved),WAIT_MS);});
  return Promise.race([network.then(response=>response.ok?response:saved,()=>saved),late]).finally(()=>clearTimeout(timer));
}
self.addEventListener('install',event=>{
  self.skipWaiting();
  event.waitUntil(fetch(HOME,{cache:'no-cache'}).then(response=>response.ok?keepHome(response):undefined));
});
self.addEventListener('activate',event=>{
  event.waitUntil(caches.keys().then(names=>Promise.all(names.filter(name=>name.startsWith('cashflow-')&&name!==CACHE).map(name=>caches.delete(name)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
  const {request}=event;
  if(request.method!=='GET'||!same(request.url))return;
  const url=new URL(request.url),page=plainUrl(request.url);
  if(request.mode==='navigate'&&(page===HOME||page===HOME+'index.html')){event.respondWith(newest(event,HOME,keepHome));return;}
  // 版番号の付いた部品は中身が変わらない。
  if(url.search.startsWith('?v=')||page.startsWith(HOME+'vendor/')){
    event.respondWith(caches.open(CACHE).then(cache=>cache.match(request.url).then(saved=>saved||fetch(request.url))));return;
  }
  event.respondWith(newest(event,page,async response=>(await caches.open(CACHE)).put(page,response)));
});
