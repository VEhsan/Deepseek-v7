/* ============================================================
   AI Trading Analyst v7 — tested against real endpoints
   - XAU/XAG/WTI: xaus.com/api/v1/chart (OHLCV, CORS open)
   - DXY: FRED CSV DTWEXAFEGS (daily, CORS open)
   - Iran: iran-market.github.io (popular + history)
   - Calendar: biquote.io/api/calendar/upcoming (CORS open)
   - Crypto: Binance public
============================================================ */

const DB_NAME='ata_v7';
const STORE={settings:'settings',signals:'signals',orders:'orders',history:'history'};

const DEFAULT_SETTINGS={
  balance:145, currency:'USDT', marketType:'spot', leverage:1,
  riskPerTradePct:0.5, maxRiskPerTradePct:1, maxTotalOpenRiskPct:2,
  minRR:2, minScoreToFire:4,
  symbolsCrypto:['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT'],
  symbolsXaus:['gold','silver','oil'],
  symbolsIran:['GOLD_18K_IRR','COIN_EMAMI_IRR','USD_IRR_FREE'],
  timeframes:['1h','4h','1d'],
  weights:{technical:50,news:25,calendar:15,dataQuality:10},
  iranEnabled:true, calendarEnabled:true
};

let S=null;
let runtime={scanning:false,lastScan:null};

/* ---------- IndexedDB ---------- */
function openDB(){
  return new Promise((res,rej)=>{
    const r=indexedDB.open(DB_NAME,1);
    r.onupgradeneeded=e=>{
      const db=e.target.result;
      Object.values(STORE).forEach(n=>{
        if(!db.objectStoreNames.contains(n))db.createObjectStore(n,{keyPath:'id'});
      });
    };
    r.onsuccess=()=>res(r.result);
    r.onerror=()=>rej(r.error);
  });
}
async function dbGet(s,id){
  const db=await openDB();
  return new Promise((res,rej)=>{
    const tx=db.transaction(s,'readonly');
    const r=tx.objectStore(s).get(id);
    r.onsuccess=()=>res(r.result);
    r.onerror=()=>rej(r.error);
  });
}
async function dbSet(s,v){
  const db=await openDB();
  return new Promise((res,rej)=>{
    const tx=db.transaction(s,'readwrite');
    tx.objectStore(s).put(v);
    tx.oncomplete=()=>res(v);
    tx.onerror=()=>rej(tx.error);
  });
}
async function dbAll(s){
  const db=await openDB();
  return new Promise((res,rej)=>{
    const tx=db.transaction(s,'readonly');
    const r=tx.objectStore(s).getAll();
    r.onsuccess=()=>res(r.result||[]);
    r.onerror=()=>rej(r.error);
  });
}

/* ---------- Indicators ---------- */
function ema(a,p){
  const k=2/(p+1),o=new Array(a.length);
  o[0]=a[0];
  for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);
  return o;
}
function rsi(c,p=14){
  const o=new Array(c.length).fill(null);
  let g=0,l=0;
  for(let i=1;i<=p&&i<c.length;i++){
    const d=c[i]-c[i-1];
    if(d>0)g+=d;else l-=d;
  }
  g/=p;l/=p;
  if(c.length>p)o[p]=100-100/(1+g/(l||1e-9));
  for(let i=p+1;i<c.length;i++){
    const d=c[i]-c[i-1];
    g=(g*(p-1)+(d>0?d:0))/p;
    l=(l*(p-1)+(d<0?-d:0))/p;
    o[i]=100-100/(1+g/(l||1e-9));
  }
  return o;
}
function macd(c,f=12,s=26,g=9){
  const ef=ema(c,f),es=ema(c,s);
  const ml=ef.map((v,i)=>v-es[i]);
  const sl=ema(ml,g);
  return{macdLine:ml,signalLine:sl,histogram:ml.map((v,i)=>v-sl[i])};
}
function atr(h,l,c,p=14){
  const tr=new Array(c.length);
  for(let i=0;i<c.length;i++){
    tr[i]=i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1]));
  }
  const o=new Array(tr.length).fill(null);
  let sum=0;
  for(let i=0;i<p&&i<tr.length;i++)sum+=tr[i];
  o[p-1]=sum/p;
  for(let i=p;i<tr.length;i++)o[i]=(o[i-1]*(p-1)+tr[i])/p;
  return o;
}
function swings(h,l,lb=3){
  const sh=[],sl=[];
  for(let i=lb;i<h.length-lb;i++){
    let isH=true,isL=true;
    for(let j=1;j<=lb;j++){
      if(h[i]<=h[i-j]||h[i]<=h[i+j])isH=false;
      if(l[i]>=l[i-j]||l[i]>=l[i+j])isL=false;
    }
    if(isH)sh.push({i,p:h[i]});
    if(isL)sl.push({i,p:l[i]});
  }
  return{swingHighs:sh,swingLows:sl};
}

/* ---------- Data fetchers (unified OHLCV: {t,o,h,l,c,v}) ---------- */
async function fetchBinance(sym,interval,limit=300){
  const r=await fetch(
    `https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${interval}&limit=${limit}`,
    {cache:'no-store'}
  );
  if(!r.ok)throw new Error(`Binance ${r.status}`);
  const j=await r.json();
  return j.map(k=>({t:k[0],o:+k[1],h:+k[2],l:+k[3],c:+k[4],v:+k[5]}));
}

async function fetchXausChart(symbol,range='6mo',interval='1d'){
  const url=`https://xaus.com/api/v1/chart?symbol=${symbol}&range=${range}&interval=${interval}`;
  const r=await fetch(url,{cache:'no-store'});
  if(r.status===503){
    const j=await r.json().catch(()=>({}));
    throw new Error('XAUS unavailable: '+(j.data_state?.status||'503'));
  }
  if(!r.ok)throw new Error(`XAUS ${r.status}`);
  const j=await r.json();
  const pts=j.points||j.data||[];
  if(!pts.length)throw new Error('XAUS empty');
  return pts.map(p=>({
    t:p.t||p.timestamp||p.time,
    o:+p.o,h:+p.h,l:+p.l,c:+p.c,v:+(p.v||0)
  }));
}

async function fetchFredSeries(seriesId){
  const url=`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${seriesId}`;
  const r=await fetch(url,{cache:'no-store',headers:{'User-Agent':'ATA/1.0'}});
  if(!r.ok)throw new Error(`FRED ${r.status}`);
  const text=await r.text();
  const lines=text.trim().split('\n').slice(1);
  const out=[];
  for(const line of lines){
    const [d,v]=line.split(',');
    if(d&&v&&v!=='.')out.push({t:new Date(d).getTime(),o:+v,h:+v,l:+v,c:+v,v:0});
  }
  if(out.length<50)throw new Error('FRED insufficient');
  return out;
}

async function fetchIranHistory(symbol){
  const url=`https://raw.githubusercontent.com/iran-market/iran-market.github.io/main/data/history/${symbol}.json`;
  const r=await fetch(url,{cache:'no-store'});
  if(!r.ok)throw new Error(`Iran history ${r.status}`);
  const j=await r.json();
  const arr=Array.isArray(j)?j:(j.history||j.data||[]);
  return arr.map(p=>({
    t:new Date(p.date||p.d||p.timestamp).getTime(),
    o:+p.open,h:+p.high,l:+p.low,c:+p.close,v:+(p.volume||0)
  })).filter(b=>!isNaN(b.c)&&b.c>0);
}

async function fetchIranSnapshot(){
  const r=await fetch(
    'https://raw.githubusercontent.com/iran-market/iran-market.github.io/main/data/popular.json',
    {cache:'no-store'}
  );
  if(!r.ok)throw new Error('Iran snapshot');
  const j=await r.json();
  return j.data||[];
}

async function fetchCalendar(){
  const r=await fetch(
    'https://biquote.io/api/calendar/upcoming?importance=high&limit=20',
    {cache:'no-store'}
  );
  if(!r.ok)throw new Error('Calendar '+r.status);
  return await r.json();
}

/* ---------- Technical analysis ---------- */
function analyzeTF(candles){
  if(!candles||candles.length<50)throw new Error('need 50+ bars');
  const c=candles.map(x=>x.c),h=candles.map(x=>x.h),l=candles.map(x=>x.l),v=candles.map(x=>x.v||0),n=c.length;
  const e20=ema(c,20),e50=ema(c,50),e200=ema(c,Math.min(200,n-2));
  const r=rsi(c,14),m=macd(c),a=atr(h,l,c,14),sw=swings(h,l,3);
  const price=c[n-1],ema20=e20[n-1],ema50=e50[n-1],ema200=e200[n-1],rsiV=r[n-1],atrV=a[n-1];
  const macdH=m.histogram[n-1],macdL=m.macdLine[n-1],macdS=m.signalLine[n-1];
  const sh=sw.swingHighs.slice(-3),sl=sw.swingLows.slice(-3);
  let trend='range';
  if(sh.length>=2&&sl.length>=2){
    const hh=sh[sh.length-1].p>sh[sh.length-2].p,hl=sl[sl.length-1].p>sl[sl.length-2].p;
    const lh=sh[sh.length-1].p<sh[sh.length-2].p,ll=sl[sl.length-1].p<sl[sl.length-2].p;
    if(hh&&hl)trend='up';else if(lh&&ll)trend='down';
  }
  if(trend==='range'){
    if(price>ema20&&ema20>ema50&&ema50>ema200)trend='up';
    else if(price<ema20&&ema20<ema50&&ema50<ema200)trend='down';
  }
  const recentSH=sh.length?sh[sh.length-1].p:Math.max(...h.slice(-30));
  const recentSL=sl.length?sl[sl.length-1].p:Math.min(...l.slice(-30));
  const avgV=v.slice(-20).reduce((x,y)=>x+y,0)/20;
  const bosUp=price>recentSH&&v[n-1]>avgV;
  const bosDn=price<recentSL&&v[n-1]>avgV;
  let macdCross='none';
  for(let i=n-1;i>=Math.max(1,n-3);i--){
    if(m.macdLine[i]>m.signalLine[i]&&m.macdLine[i-1]<=m.signalLine[i-1]){macdCross='bullish';break}
    if(m.macdLine[i]<m.signalLine[i]&&m.macdLine[i-1]>=m.signalLine[i-1]){macdCross='bearish';break}
  }
  let divergence='none';
  if(sh.length>=2&&sh[sh.length-1].i>=n-15){
    const p1=sh[sh.length-2].i,p2=sh[sh.length-1].i;
    if(sh[sh.length-1].p>sh[sh.length-2].p&&r[p2]<r[p1])divergence='bearish';
  }
  if(sl.length>=2&&sl[sl.length-1].i>=n-15){
    const p1=sl[sl.length-2].i,p2=sl[sl.length-1].i;
    if(sl[sl.length-1].p<sl[sl.length-2].p&&r[p2]>r[p1])divergence='bullish';
  }
  return{
    price,ema20,ema50,ema200,rsi:rsiV,atr:atrV,
    macdHist:macdH,macdLine:macdL,macdSignal:macdS,macdCross,
    trend,recentSH,recentSL,bosUp,bosDn,divergence,
    avgVol:avgV,lastVol:v[n-1],close:c[n-1]
  };
}

/* ---------- Signal engine ---------- */
function generateSignal(symbol,analysis,marketLabel){
  const tfs=analysis.tfs;
  const tf1h=tfs['1h']||tfs['4h']||tfs['1d'];
  const tf4h=tfs['4h']||tfs['1d']||tf1h;
  const tf1d=tfs['1d']||tf4h;
  if(!tf1h||!tf4h)return null;
  const htf=tf4h.trend,daily=tf1d?tf1d.trend:'range',p=tf1h.price,atrV=tf1h.atr;

  // LONG
  if(htf==='up'&&daily!=='down'){
    const nearPullback=p<=tf1h.ema20*1.015||p<=tf1h.recentSL*1.02||tf1h.rsi<45;
    const momentumOk=tf1h.rsi>40&&tf1h.rsi<72;
    const macdOk=tf1h.macdHist>0||tf1h.macdCross==='bullish';
    const trendOk=tf1h.trend==='up'||tf1h.bosUp;
    if(nearPullback&&momentumOk&&macdOk&&trendOk){
      const entry=p,sl=Math.min(tf1h.recentSL*0.995,entry-atrV*1.4),risk=entry-sl;
      if(risk>0){
        const score=scoreSignal('long',tf1h,tf4h,tf1d);
        if(score>=S.minScoreToFire){
          const s=makeSignal({
            type:'BUY_NOW',symbol,side:'long',market:marketLabel,
            entry,sl,tp1:entry+risk*2,tp2:entry+risk*3,tp3:entry+risk*4,
            score,reason:buildReason('long',tf1h,tf4h,'pullback confirmed')
          });
          if(s)return s;
        }
      }
    }
    if(p>tf1h.ema20*1.02&&tf1h.rsi>55&&trendOk){
      const entry=tf1h.ema20,sl=Math.min(tf1h.ema50*0.99,entry-atrV*1.5),risk=entry-sl;
      if(risk>0&&(p-entry)/p<0.06){
        const score=scoreSignal('long',tf1h,tf4h,tf1d);
        if(score>=S.minScoreToFire-1){
          const s=makeSignal({
            type:'BUY_LIMIT',symbol,side:'long',market:marketLabel,
            entry,sl,tp1:entry+risk*2,tp2:entry+risk*3,tp3:entry+risk*4,
            score,expireMin:240,
            reason:buildReason('long',tf1h,tf4h,'price extended - waiting for pullback')
          });
          if(s)return s;
        }
      }
    }
  }

  // SHORT (futures or xaus)
  if((S.marketType==='futures'||marketLabel==='xaus')&&htf==='down'&&daily!=='up'){
    const nearRally=p>=tf1h.ema20*0.985||p>=tf1h.recentSH*0.98||tf1h.rsi>55;
    const momentumOk=tf1h.rsi<60&&tf1h.rsi>28;
    const macdOk=tf1h.macdHist<0||tf1h.macdCross==='bearish';
    const trendOk=tf1h.trend==='down'||tf1h.bosDn;
    if(nearRally&&momentumOk&&macdOk&&trendOk){
      const entry=p,sl=Math.max(tf1h.recentSH*1.005,entry+atrV*1.4),risk=sl-entry;
      if(risk>0){
        const score=scoreSignal('short',tf1h,tf4h,tf1d);
        if(score>=S.minScoreToFire){
          const s=makeSignal({
            type:'SELL_NOW',symbol,side:'short',market:marketLabel,
            entry,sl,tp1:entry-risk*2,tp2:entry-risk*3,tp3:entry-risk*4,
            score,reason:buildReason('short',tf1h,tf4h,'rally into resistance')
          });
          if(s)return s;
        }
      }
    }
  }
  return null;
}

function scoreSignal(side,tf1h,tf4h,tf1d){
  let sc=0;
  if((side==='long'&&tf4h.trend==='up')||(side==='short'&&tf4h.trend==='down'))sc+=2;
  if(tf1d&&((side==='long'&&tf1d.trend==='up')||(side==='short'&&tf1d.trend==='down')))sc+=1;
  if((side==='long'&&tf1h.trend==='up')||(side==='short'&&tf1h.trend==='down'))sc+=1;
  if(side==='long'&&tf1h.rsi>45&&tf1h.rsi<70)sc+=1;
  if(side==='short'&&tf1h.rsi<55&&tf1h.rsi>30)sc+=1;
  if(side==='long'&&tf1h.macdHist>0)sc+=1;
  if(side==='short'&&tf1h.macdHist<0)sc+=1;
  if(side==='long'&&tf1h.bosUp)sc+=1;
  if(side==='short'&&tf1h.bosDn)sc+=1;
  if(side==='long'&&tf1h.divergence==='bullish')sc+=1;
  if(side==='short'&&tf1h.divergence==='bearish')sc+=1;
  return sc;
}

function buildReason(side,tf1h,tf4h,ctx){
  const r=[
    `Trend 4h: ${tf4h.trend} | 1h: ${tf1h.trend}`,
    `RSI: ${tf1h.rsi.toFixed(1)}`,
    `MACD hist: ${tf1h.macdHist>0?'+':''}${tf1h.macdHist.toFixed(2)}${tf1h.macdCross!=='none'?' ('+tf1h.macdCross+')':''}`
  ];
  if(tf1h.bosUp)r.push('BOS up');
  if(tf1h.bosDn)r.push('BOS down');
  if(tf1h.divergence!=='none')r.push(`${tf1h.divergence} divergence`);
  r.push(ctx);
  return r;
}

function makeSignal(o){
  const risk=Math.abs(o.entry-o.sl);
  if(risk<=0)return null;
  const rr=Math.abs(o.tp1-o.entry)/risk;
  if(rr<S.minRR)return null;
  const riskAmount=S.balance*(S.riskPerTradePct/100);
  let size=riskAmount/risk;
  const prec=o.market==='futures'?3:6;
  size=Math.floor(size*10**prec)/10**prec;
  if(size<=0)return null;
  const notional=size*o.entry;
  const feeRate=o.market==='futures'?0.0004:0.001;
  const fee=notional*feeRate*2;
  const margin=S.marketType==='futures'?notional/S.leverage:notional;
  return{
    id:'sig_'+o.symbol+'_'+Date.now(),ts:Date.now(),
    symbol:o.symbol,side:o.side,market:o.market,type:o.type,
    entry:o.entry,sl:o.sl,tp1:o.tp1,tp2:o.tp2,tp3:o.tp3,
    rr,size,riskAmount,riskPct:S.riskPerTradePct,notional,fee,margin,
    leverage:S.leverage,score:o.score,reason:o.reason||[],
    expireMin:o.expireMin||null,
    expireAt:o.expireMin?Date.now()+o.expireMin*60000:null,
    invalidation:o.side==='long'
      ?`Close below ${o.sl.toFixed(2)} invalidates`
      :`Close above ${o.sl.toFixed(2)} invalidates`
  };
}

/* ---------- Scan all markets ---------- */
async function scanAll(){
  if(runtime.scanning)return;
  runtime.scanning=true;
  render();
  const out={signals:[],noData:[],errors:[],calendar:null,iranSnapshot:null};

  // Parallel: calendar + iran snapshot
  const [cal,iranSnap]=await Promise.all([
    S.calendarEnabled
      ?fetchCalendar().catch(e=>{out.errors.push({symbol:'calendar',err:e.message});return null})
      :null,
    S.iranEnabled
      ?fetchIranSnapshot().catch(e=>{out.errors.push({symbol:'iran',err:e.message});return null})
      :null
  ]);
  out.calendar=cal;
  out.iranSnapshot=iranSnap;

  // 1. Crypto (Binance)
  for(const sym of S.symbolsCrypto){
    try{
      const data={};
      for(const tf of S.timeframes){
        try{data[tf]=analyzeTF(await fetchBinance(sym,tf,300))}catch(e){}
      }
      if(Object.keys(data).length<2){
        out.noData.push({symbol:sym,reason:'insufficient TFs'});
        continue;
      }
      const sig=generateSignal(sym,{tfs:data},S.marketType);
      if(sig)out.signals.push(sig);
    }catch(e){
      out.errors.push({symbol:sym,err:e.message});
    }
  }

  // 2. XAUS (gold, silver, oil)
  for(const sym of S.symbolsXaus){
    try{
      const data={};
      const tfMap={
        '1h':{range:'1mo',interval:'1h'},
        '4h':{range:'3mo',interval:'4h'},
        '1d':{range:'1y',interval:'1d'}
      };
      for(const tf of S.timeframes){
        const cfg=tfMap[tf]||{range:'6mo',interval:'1d'};
        try{data[tf]=analyzeTF(await fetchXausChart(sym,cfg.range,cfg.interval))}catch(e){}
      }
      if(Object.keys(data).length<2){
        out.noData.push({symbol:sym,reason:'xaus insufficient TFs'});
        continue;
      }
      const sig=generateSignal(sym,{tfs:data},'xaus');
      if(sig)out.signals.push(sig);
    }catch(e){
      out.errors.push({symbol:sym,err:e.message});
    }
  }

  // 3. DXY (FRED daily)
  try{
    const bars=await fetchFredSeries('DTWEXAFEGS');
    if(bars.length<100)throw new Error('DXY history short');
    const d=analyzeTF(bars.slice(-250));
    const sig=generateSignal('DXY',{tfs:{'1d':d,'4h':d,'1h':d}},'dxy');
    if(sig)out.signals.push(sig);
  }catch(e){
    out.errors.push({symbol:'DXY',err:e.message});
  }

  // 4. Iran (daily OHLC)
  if(S.iranEnabled){
    for(const sym of S.symbolsIran){
      try{
        const bars=await fetchIranHistory(sym);
        if(bars.length<50){
          out.noData.push({symbol:sym,reason:'iran history <50'});
          continue;
        }
        const d=analyzeTF(bars.slice(-200));
        const sig=generateSignal(sym,{tfs:{'1d':d,'4h':d,'1h':d}},'iran');
        if(sig)out.signals.push(sig);
      }catch(e){
        out.errors.push({symbol:sym,err:e.message});
      }
    }
  }

  out.signals.sort((a,b)=>(b.score-a.score)||(b.rr-a.rr));
  runtime.lastScan={ts:Date.now(),result:out};
  runtime.scanning=false;
  await dbSet(STORE.signals,{id:'last',data:out,ts:Date.now()});
  render();
}

/* ---------- UI ---------- */
let activeTab='dashboard';
function setTab(t){activeTab=t;render();window.scrollTo(0,0)}
function tabLabel(t){
  return{
    dashboard:'داشبورد',signals:'سیگنال‌ها',calendar:'تقویم',
    iran:'ایران',positions:'پوزیشن‌ها',settings:'تنظیمات'
  }[t]||t;
}

function render(){
  const app=document.getElementById('app');
  const last=runtime.lastScan;
  app.innerHTML=`
  <header>
    <div class="head-row">
      <div class="brand">⚡ ATA <span class="pill">v7</span></div>
      <div class="pill">${S.balance.toFixed(2)} ${S.currency} · ${S.marketType}</div>
    </div>
    <div class="tabs">
      ${['dashboard','signals','calendar','iran','positions','settings']
        .map(t=>`<div class="tab ${activeTab===t?'active':''}" onclick="setTab('${t}')">${tabLabel(t)}</div>`)
        .join('')}
    </div>
  </header>
  <main>${renderTab(activeTab,last)}</main>
  <nav class="bottom">
    ${[
      ['dashboard','📊','داشبورد'],
      ['signals','🎯','سیگنال'],
      ['calendar','📅','تقویم'],
      ['settings','⚙️','تنظیمات']
    ].map(([k,i,l])=>`<button class="${activeTab===k?'on':''}" onclick="setTab('${k}')"><span class="i">${i}</span>${l}</button>`).join('')}
  </nav>`;
}

function renderTab(tab,last){
  if(tab==='dashboard')return renderDashboard(last);
  if(tab==='signals')return renderSignals(last);
  if(tab==='calendar')return renderCalendar(last);
  if(tab==='iran')return renderIran(last);
  if(tab==='positions')return renderPositions();
  if(tab==='settings')return renderSettings();
  return'';
}

function renderDashboard(last){
  const sigs=last?.result?.signals||[];
  const errs=last?.result?.errors||[];
  const noData=last?.result?.noData||[];
  return`
  <div class="card"><h3>خلاصه</h3><div class="kpis">
    <div class="kpi"><div class="l">موجودی</div><div class="v">${S.balance.toFixed(2)} ${S.currency}</div></div>
    <div class="kpi"><div class="l">آخرین اسکن</div><div class="v">${last?new Date(last.ts).toLocaleTimeString('fa-IR'):'—'}</div></div>
    <div class="kpi"><div class="l">سیگنال‌های فعال</div><div class="v ok">${sigs.length}</div></div>
    <div class="kpi"><div class="l">بدون داده</div><div class="v warn">${noData.length}</div></div>
  </div></div>
  <div class="card"><h3>اسکن همه بازارها</h3>
    <div class="btn-row">
      <button class="btn" onclick="scanAll()" ${runtime.scanning?'disabled':''}>
        ${runtime.scanning?'<span class="loader"></span> در حال اسکن...':'🔍 اسکن همه بازارها'}
      </button>
    </div>
    <div class="note info" style="margin-top:8px">
      کریپتو: Binance · XAU/XAG/WTI: xaus.com · DXY: FRED · ایران: iran-market · تقویم: biquote.io
    </div>
  </div>
  ${sigs.length?`<div class="card"><h3>بهترین سیگنال</h3>${renderSignalCard(sigs[0],true)}</div>`:
    last?`<div class="card"><div class="note warn">هیچ سیگنال معتبری یافت نشد (WAIT واقعی).</div></div>`:''}
  ${errs.length?`<div class="card"><h3>خطاهای دریافت</h3>${errs.slice(0,5).map(e=>`<div class="note bad">${e.symbol}: ${e.err}</div>`).join('')}</div>`:''}`;
}

function renderSignalCard(sig,compact=false){
  const cls=sig.side==='long'?'':'short';
  const tc=sig.type.includes('BUY')?'buy':sig.type.includes('SELL')?'sell':sig.type.includes('LIMIT')?'limit':'stop';
  const dec=sig.entry<1?6:sig.entry<100?4:2;
  const pr=v=>v.toFixed(dec);
  const marketFa={spot:'اسپات',futures:'فیوچرز',xaus:'XAUS',dxy:'DXY',iran:'ایران'}[sig.market]||sig.market;
  return`<div class="sig ${cls}" style="background:var(--bg2);border-radius:10px;padding:10px;border-right:4px solid ${sig.side==='long'?'var(--ok)':'var(--bad)'}">
    <div class="sig-head">
      <b>${sig.symbol}</b>
      <span class="type ${tc}">${sig.type.replace('_',' ')}</span>
    </div>
    <div class="grid2">
      <div class="row"><span class="k">ورود</span><span class="v">${pr(sig.entry)}</span></div>
      <div class="row"><span class="k">SL</span><span class="v" style="color:var(--bad)">${pr(sig.sl)}</span></div>
      <div class="row"><span class="k">TP1</span><span class="v" style="color:var(--ok)">${pr(sig.tp1)}</span></div>
      <div class="row"><span class="k">TP2</span><span class="v" style="color:var(--ok)">${pr(sig.tp2)}</span></div>
      <div class="row"><span class="k">حجم</span><span class="v">${sig.size}</span></div>
      <div class="row"><span class="k">R/R</span><span class="v">1:${sig.rr.toFixed(2)}</span></div>
      <div class="row"><span class="k">ریسک USDT</span><span class="v">${sig.riskAmount.toFixed(3)}</span></div>
      <div class="row"><span class="k">امتیاز</span><span class="v">${sig.score}</span></div>
      <div class="row"><span class="k">بازار</span><span class="v">${marketFa}</span></div>
    </div>
    <ul class="reason">${(sig.reason||[]).map(r=>`<li>${r}</li>`).join('')}</ul>
    ${!compact?`<div class="btn-row" style="margin-top:8px">
      <button class="btn" onclick="acceptSignal('${sig.id}')">✅ ثبت کردم</button>
      <button class="btn sec" onclick="dismissSignal('${sig.id}')">رد</button>
    </div>`:''}
  </div>`;
}

function renderSignals(last){
  const sigs=last?.result?.signals||[];
  if(!last)return`<div class="empty">هنوز اسکن نشده.</div>`;
  if(!sigs.length)return`<div class="card"><div class="note warn">هیچ سیگنالی یافت نشد. WAIT واقعی: نه روند، نه پولبک، نه R/R کافی.</div></div>`;
  return sigs.map(s=>`<div class="card">${renderSignalCard(s)}</div>`).join('');
}

function renderCalendar(last){
  const cal=last?.result?.calendar;
  if(!cal)return`<div class="empty">تقویم دریافت نشده.</div>`;
  const arr=Array.isArray(cal)?cal:(cal.events||cal.data||[]);
  if(!arr.length)return`<div class="empty">رویداد مهمی یافت نشد.</div>`;
  return`<div class="card"><h3>رویدادهای مهم اقتصادی</h3>
    ${arr.slice(0,15).map(e=>`<div class="row">
      <span class="k">${e.date||e.time||''}</span>
      <span class="v">${e.currency||e.country||''} · ${e.name||e.title||e.event||''} · ${e.importance||''}</span>
    </div>`).join('')}
  </div>`;
}

function renderIran(last){
  const snap=last?.result?.iranSnapshot;
  if(!snap)return`<div class="empty">داده ایران دریافت نشده.</div>`;
  return`<div class="card"><h3>بازار ایران</h3>
    ${snap.slice(0,15).map(i=>`<div class="row">
      <span class="k">${i.name_fa||i.symbol}</span>
      <span class="v">${i.price?i.price.toLocaleString('fa-IR'):'—'} ${i.unit||''}</span>
    </div>`).join('')}
  </div>`;
}

async function renderPositions(){
  const o=await dbAll(STORE.orders);
  if(!o.length)return`<div class="empty">سفارشی نیست.</div>`;
  return o.map(x=>`<div class="card">
    <b>${x.symbol}</b> · ${x.type}
    <div class="btn-row">
      <button class="btn warn" onclick="closeOrder('${x.id}','tp')">سود</button>
      <button class="btn bad" onclick="closeOrder('${x.id}','sl')">ضرر</button>
      <button class="btn sec" onclick="cancelOrder('${x.id}')">لغو</button>
    </div>
  </div>`).join('');
}

function renderSettings(){
  return`
  <div class="card"><h3>تنظیمات</h3>
    <label>موجودی</label>
    <input type="number" value="${S.balance}" onchange="S.balance=+this.value;saveSettings()">
    <label>نوع بازار کریپتو</label>
    <select onchange="S.marketType=this.value;saveSettings()">
      <option value="spot" ${S.marketType==='spot'?'selected':''}>Spot</option>
      <option value="futures" ${S.marketType==='futures'?'selected':''}>Futures</option>
    </select>
    <label>ریسک (٪)</label>
    <input type="number" value="${S.riskPerTradePct}" onchange="S.riskPerTradePct=+this.value;saveSettings()">
    <label>حداقل R/R</label>
    <input type="number" value="${S.minRR}" onchange="S.minRR=+this.value;saveSettings()">
    <label>حداقل امتیاز</label>
    <input type="number" value="${S.minScoreToFire}" onchange="S.minScoreToFire=+this.value;saveSettings()">
  </div>`;
}

async function saveSettings(){await dbSet(STORE.settings,{id:'main',...S})}

async function acceptSignal(id){
  const last=await dbGet(STORE.signals,'last');
  const sig=last?.data?.signals?.find(s=>s.id===id);
  if(!sig)return;
  await dbSet(STORE.orders,sig);
  setTab('positions');
}

async function dismissSignal(id){
  const last=await dbGet(STORE.signals,'last');
  if(!last?.data?.signals)return;
  last.data.signals=last.data.signals.filter(s=>s.id!==id);
  await dbSet(STORE.signals,last);
  render();
}

async function closeOrder(id,outcome){
  const o=(await dbAll(STORE.orders)).find(x=>x.id===id);
  if(!o)return;
  const price=outcome==='tp'?o.tp1:o.sl;
  const pnl=(o.side==='long'?(price-o.entry):(o.entry-price))*o.size;
  const pnlNet=pnl-o.fee;
  await dbSet(STORE.history,{id:'h_'+Date.now(),...o,outcome,pnl:pnlNet,closedAt:Date.now()});
  const db=await openDB();
  await new Promise((res,rej)=>{
    const tx=db.transaction(STORE.orders,'readwrite');
    tx.objectStore(STORE.orders).delete(id);
    tx.oncomplete=res;
    tx.onerror=()=>rej(tx.error);
  });
  S.balance+=pnlNet;
  await saveSettings();
  render();
}

async function cancelOrder(id){
  const db=await openDB();
  await new Promise((res,rej)=>{
    const tx=db.transaction(STORE.orders,'readwrite');
    tx.objectStore(STORE.orders).delete(id);
    tx.oncomplete=res;
    tx.onerror=()=>rej(tx.error);
  });
  render();
}

/* ---------- Boot ---------- */
(async function init(){
  const saved=await dbGet(STORE.settings,'main');
  S=saved?{...DEFAULT_SETTINGS,...saved}:{...DEFAULT_SETTINGS};
  delete S.id;
  window.S=S;
  window.scanAll=scanAll;
  window.setTab=setTab;
  window.acceptSignal=acceptSignal;
  window.dismissSignal=dismissSignal;
  window.closeOrder=closeOrder;
  window.cancelOrder=cancelOrder;
  window.saveSettings=saveSettings;
  const last=await dbGet(STORE.signals,'last');
  if(last?.data)runtime.lastScan={ts:last.ts,result:last.data};
  render();
  if('serviceWorker'in navigator){
    navigator.serviceWorker.register('./sw.js').catch(()=>{});
  }
})();