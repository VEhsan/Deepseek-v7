const CACHE='ata-v7-v1';
const ASSETS=['./','./index.html','./styles.css','./app.js','./manifest.json'];

self.addEventListener('install',e=>{
  e.waitUntil(
    caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting())
  );
});

self.addEventListener('activate',e=>{
  e.waitUntil(
    caches.keys()
      .then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k))))
      .then(()=>self.clients.claim())
  );
});

self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  // Never cache API calls
  if(
    u.hostname.includes('binance')||
    u.hostname.includes('xaus.com')||
    u.hostname.includes('fred.stlouisfed.org')||
    u.hostname.includes('githubusercontent.com')||
    u.hostname.includes('biquote.io')||
    u.hostname.includes('alternative.me')
  ){
    e.respondWith(
      fetch(e.request).catch(()=>new Response(
        JSON.stringify({error:'offline'}),
        {status:503,headers:{'Content-Type':'application/json'}}
      ))
    );
    return;
  }
  // Cache-first for app shell
  e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request)));
});