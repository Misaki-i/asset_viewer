/* Reproducible store assets. Uses shipped UI + local demonstration models, never real credentials. */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const {spawn} = require('node:child_process');
const base = path.resolve(__dirname, '..'), root = path.resolve(base, '..');
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const pause = ms => new Promise(r => setTimeout(r, ms));
const write = (name, data) => { const file = path.join(base,name); fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,data); };
// Play requests a 32-bit icon. Headless screenshots are otherwise RGB PNGs.
function rgbaIcon(file) {
  const png=fs.readFileSync(file),w=png.readUInt32BE(16),h=png.readUInt32BE(20);
  if(png[25]===6)return;
  if(png[25]!==2 || png[24]!==8)throw new Error('Unexpected icon PNG encoding');
  const blocks=[];for(let p=8;p<png.length;){const n=png.readUInt32BE(p);if(png.toString('ascii',p+4,p+8)==='IDAT')blocks.push(png.subarray(p+8,p+8+n));p+=12+n;}
  const raw=zlib.inflateSync(Buffer.concat(blocks)),stride=w*3,pixels=Buffer.alloc(stride*h);let pos=0;
  const paeth=(a,b,c)=>{const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;};
  for(let y=0;y<h;y++){const f=raw[pos++];for(let x=0;x<stride;x++){const a=x>=3?pixels[y*stride+x-3]:0,b=y?pixels[(y-1)*stride+x]:0,c=y&&x>=3?pixels[(y-1)*stride+x-3]:0;pixels[y*stride+x]=(raw[pos++]+(f===0?0:f===1?a:f===2?b:f===3?Math.floor((a+b)/2):paeth(a,b,c)))&255;}}
  const rgba=Buffer.alloc(h*(w*4+1));for(let y=0;y<h;y++)for(let x=0;x<w;x++){const dst=y*(w*4+1)+1+x*4,src=y*stride+x*3;pixels.copy(rgba,dst,src,src+3);rgba[dst+3]=255;}
  const crc32=data=>{let c=0xffffffff;for(const v of data){c^=v;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;};
  const chunk=(name,data)=>{const label=Buffer.from(name),out=Buffer.alloc(data.length+12);out.writeUInt32BE(data.length);label.copy(out,4);data.copy(out,8);out.writeUInt32BE(crc32(Buffer.concat([label,data])),8+data.length);return out;};
  const head=Buffer.alloc(13);head.writeUInt32BE(w);head.writeUInt32BE(h,4);head[8]=8;head[9]=6;fs.writeFileSync(file,Buffer.concat([png.subarray(0,8),chunk('IHDR',head),chunk('IDAT',zlib.deflateSync(rgba)),chunk('IEND',Buffer.alloc(0))]));
}
const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const original = fs.readFileSync(path.join(root,'build/icon.svg'),'utf8');
const icon = original.replace('width="1024" height="1024"','width="512" height="512"').replace('x="24" y="24" width="464" height="464" rx="112"','x="0" y="0" width="512" height="512"');
write('source/icon-play.svg',icon);
const mascot = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><defs><linearGradient id="suit" x2=".8" y2="1"><stop stop-color="#91a5ff"/><stop offset="1" stop-color="#6d54de"/></linearGradient></defs><ellipse cx="256" cy="466" rx="113" ry="14" fill="#6053aa" opacity=".12"/><path d="M342 365q106-20 65-95" fill="none" stroke="#f7c891" stroke-width="32" stroke-linecap="round"/><path d="M342 365q106-20 65-95" fill="none" stroke="#334155" stroke-width="7" stroke-linecap="round"/><path d="M199 282q-59 5-67 85l27 12 34-51-18 109h61l20-65 20 65h61l-18-109 34 51 27-12q-8-80-67-85z" fill="url(#suit)" stroke="#334155" stroke-width="7" stroke-linejoin="round"/><path d="M200 285l56 47 57-47" fill="#eef0ff"/><path d="M256 331v92" stroke="#e7e6ff" stroke-width="5"/><path d="M177 435v24h59v-24m40 0v24h59v-24" fill="#344564" stroke="#334155" stroke-width="7" stroke-linejoin="round"/><path d="M153 158l24-80 53 39q27-8 54 0l54-39 22 80q39 41 15 97-24 48-119 48t-119-48q-23-56 16-97z" fill="#f7c891" stroke="#334155" stroke-width="9" stroke-linejoin="round"/><path d="M165 154l16-49 32 28m123 21-14-49-32 28" fill="#ed9fa2"/><ellipse cx="202" cy="211" rx="12" ry="17" fill="#27354b"/><ellipse cx="310" cy="211" rx="12" ry="17" fill="#27354b"/><circle cx="198" cy="204" r="4" fill="white"/><circle cx="306" cy="204" r="4" fill="white"/><path d="M247 237l9 7 9-7m-27 11q18 19 36 0" fill="none" stroke="#334155" stroke-width="6" stroke-linecap="round"/><ellipse cx="177" cy="239" rx="16" ry="8" fill="#ed9fa2" opacity=".65"/><ellipse cx="335" cy="239" rx="16" ry="8" fill="#ed9fa2" opacity=".65"/><circle cx="284" cy="350" r="10" fill="#c8f4e6"/><path d="M279 350l4 4 7-8" stroke="#3d9580" stroke-width="3" fill="none"/></svg>`;
write('source/demo-cat.svg',mascot);
const names = ['Luna · Studio','Luna · Motion','Luna · Sketch','Luna · Night'];
const models = names.map((name,i)=>({id:'store-demo-'+i,name,engine:'spine',format:'Spine 4.2',spineVersion:'4.2.43',spineMinor:'4.2',isBinary:false,source:'local',rootKey:'store-demo',rootLabel:'AssetViewer Demo',relPath:'cat.json',relDir:'',entryUrl:'/demo/cat.json',atlasUrl:'/demo/cat.atlas',thumbUrl:'/demo/cover.png?'+i,meta:{animations:3,skins:1}}));
const skeleton = {skeleton:{spine:'4.2.43',width:512,height:512},bones:[{name:'root'},{name:'cat',parent:'root',y:256}],slots:[{name:'body',bone:'cat',attachment:'cat'}],skins:[{name:'default',attachments:{body:{cat:{width:512,height:512}}}}],animations:{Idle:{bones:{cat:{translate:[{time:0,y:0},{time:1,y:5},{time:2,y:0}]}}},Sway:{bones:{cat:{rotate:[{time:0,value:-4},{time:.8,value:4},{time:1.6,value:-4}]}}},Bounce:{bones:{cat:{translate:[{time:0,y:0},{time:.4,y:24},{time:.8,y:0}]}}}}};
write('source/demo-model/cat.json',JSON.stringify(skeleton,null,2));
const atlas = 'cat.png\nsize: 512,512\nfilter: Linear,Linear\npma: false\ncat\n  bounds: 0,0,512,512\n  offsets: 0,0,512,512\n';
write('source/demo-model/cat.atlas',atlas);
const bridge = `(()=>{const state={models:${JSON.stringify(models)},favorites:[],customDirs:[],githubRepos:[],hiddenCount:0};localStorage.setItem('asset_viewer_prefs_v1',JSON.stringify({theme:'dark',bg:'mist',mode:'library',lang:new URL(location.href).searchParams.get('lang')||'zh',renderScale:1}));window.AssetViewerAndroid={backgroundDownloads(){return true},request(id,route,method,body){let result=state;if(route==='/api/github/repos')result={repos:[],cache:{fileCount:0,totalBytes:0}};else if(route==='/api/github/download/status')result={};else if(route.endsWith('/thumbnail'))result={thumbUrl:JSON.parse(body).dataUrl};else if(route.includes('/prefetch'))result={model:state.models[0]};queueMicrotask(()=>window.NativeOffline.resolve(id,{status:200,body:result}));},pick(){},savePng(){},setFullscreen(){}}})();`;
const mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.json':'application/json'};
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost'); let file,allowed=base;
  if(url.pathname==='/demo/cat.json'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(skeleton));}
  if(url.pathname==='/demo/cat.atlas')return res.end(atlas);
  if(url.pathname==='/demo/cat.png')file=path.join(base,'source/demo-model/cat.png');
  else if(url.pathname==='/demo/cover.png')file=path.join(base,'source/demo-cover.png');
  else if(url.pathname.startsWith('/pack/'))file=path.resolve(base,'.'+url.pathname.slice(5));
  else {allowed=path.join(root,'android/build/package/assets/public');file=path.resolve(allowed,'.'+(url.pathname==='/'?'/index.html':url.pathname));}
  if(!file.startsWith(allowed+path.sep)){res.statusCode=403;return res.end();}
  try{res.setHeader('Content-Type',mime[path.extname(file)]||'application/octet-stream');let data=fs.readFileSync(file);if(url.pathname==='/')data=data.toString().replace('<script src="/js/native-offline.js">',`<script>${bridge}</script><script src="/js/native-offline.js">`);res.end(data);}catch(e){res.statusCode=404;res.end();}
});
let browser,ws,send,evaluate;
const pages={};
const html = (body,w,h,extra='')=>`<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden;font-family:'Microsoft YaHei','Segoe UI',sans-serif}${extra}</style>${body}`;
async function capture(name,w,h,markup){write('source/render.html',markup);await send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});await send('Page.navigate',{url:pages.origin+'/pack/source/render.html'});await pause(550);await evaluate('document.fonts.ready');const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});write(name,Buffer.from(shot.data,'base64'));}
async function raw(name){await pause(400);await evaluate("document.getElementById('toast-stack')?.replaceChildren()");await pause(80);const shot=await send('Page.captureScreenshot',{format:'png'});write('screenshots/raw/'+name+'.png',Buffer.from(shot.data,'base64'));}
const copy={
  'zh-CN':[
    ['模型，一目了然','画廊封面 · 搜索筛选 · 本机收藏','MODEL GALLERY'],
    ['让模型动起来','Live2D / Spine · 触摸缩放 · 实时预览','LIVE PREVIEW'],
    ['动作，随手切换','动画列表与预览同屏，细节尽在掌握','MOTION CONTROLS'],
    ['找到合适的舞台','切换背景 · 调整视图 · 导出 PNG','STAGE TOOLS'],
    ['连接你的 GitHub','公开仓库 / Token 私有库 · 完整缓存后离线用','YOUR REPOSITORIES']
  ],
  'en-US':[
    ['Your model gallery','Browse covers. Search, filter and organize.','MODEL GALLERY'],
    ['Bring models to life','Live2D / Spine · Touch controls · Live preview','LIVE PREVIEW'],
    ['Motion at your fingertips','Switch animations while keeping the model in view.','MOTION CONTROLS'],
    ['Set the stage','Choose backgrounds. Adjust the view. Export PNG.','STAGE TOOLS'],
    ['Connect your GitHub','Public or private repos. Cache models for offline use.','YOUR REPOSITORIES']
  ]
};
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));pages.origin='http://127.0.0.1:'+server.address().port;
  const profile=path.join(root,'android/build/chrome-play-assets-'+Date.now());fs.mkdirSync(profile,{recursive:true});
  browser=spawn(chrome,['--headless=new','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
  const endpoint=path.join(profile,'DevToolsActivePort');for(let i=0;i<100&&!fs.existsSync(endpoint);i++)await pause(100);
  const port=fs.readFileSync(endpoint,'utf8').split('\n')[0];const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);await new Promise(r=>ws.addEventListener('open',r,{once:true}));
  let n=0;const requests=new Map();ws.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.id){const r=requests.get(m.id);requests.delete(m.id);m.error?r.reject(new Error(JSON.stringify(m.error))):r.resolve(m.result);}});
  send=(method,params={})=>new Promise((resolve,reject)=>{const id=++n;requests.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
  evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
  await send('Page.enable');await send('Runtime.enable');
  await capture('icon/icon-512.png',512,512,html(icon,512,512));
  rgbaIcon(path.join(base,'icon/icon-512.png'));
  await capture('icon/master-1024.png',1024,1024,html(icon.replace('width="512" height="512"','width="1024" height="1024"'),1024,1024));
  rgbaIcon(path.join(base,'icon/master-1024.png'));
  await send('Emulation.setDefaultBackgroundColorOverride',{color:{r:0,g:0,b:0,a:0}});
  await capture('source/demo-model/cat.png',512,512,html(mascot,512,512));
  await send('Emulation.setDefaultBackgroundColorOverride',{});
  await capture('source/demo-cover.png',512,512,html(`<div style="height:512px;background:radial-gradient(circle at 50% 30%,#3d375c,#1a1827);padding:15px">${mascot.replace('width="512" height="512"','width="482" height="482"')}</div>`,512,512));
  for(const lang of ['zh-CN','en-US']){
    await send('Emulation.setDeviceMetricsOverride',{width:432,height:768,deviceScaleFactor:2.5,mobile:true});
    await send('Page.navigate',{url:pages.origin+'/?lang='+(lang==='zh-CN'?'zh':'en')});
    for(let i=0;i<100&&!await evaluate("!!document.querySelector('.model-row-card')");i++)await pause(100);
    if(!await evaluate("!!document.querySelector('.model-row-card')"))throw new Error('Gallery failed to load');
    await raw(lang+'-01-gallery');
    await evaluate("document.querySelector('.model-row-card').click()");
    for(let i=0;i<100&&!await evaluate("document.getElementById('stage-loading').hidden && !document.getElementById('stage-toolbar').hidden");i++)await pause(100);
    if(!await evaluate("document.getElementById('stage-loading').hidden && !document.getElementById('stage-toolbar').hidden"))throw new Error('Demo model failed to render');
    await raw(lang+'-02-preview');
    await evaluate("document.querySelector('#android-stage-dock [data-dock=motions]').click()");await raw(lang+'-03-motions');
    await evaluate("document.getElementById('android-inspector-close').click(); document.querySelector('#android-stage-dock [data-dock=tools]').click()");await raw(lang+'-04-tools');
    await evaluate("document.getElementById('android-tools-close').click(); document.getElementById('btn-settings').click(); document.querySelector('#settings-nav [data-tab=github]').click()");await raw(lang+'-05-github');
  }
  for(const lang of ['zh-CN','en-US']){
    for(let i=0;i<5;i++){
      const [title,sub,kicker]=copy[lang][i];const scene=['gallery','preview','motions','tools','github'][i];
      const rawUrl=pages.origin+'/pack/screenshots/raw/'+lang+'-0'+(i+1)+'-'+scene+'.png';
      await capture('screenshots/'+lang+'/0'+(i+1)+'-'+scene+'.png',1080,1920,html(`<main><div class="brand"><img src="${pages.origin}/pack/icon/icon-512.png">AssetViewer<span>MODEL WORKSPACE</span></div><div class="kicker">0${i+1} / ${kicker}</div><h1>${escape(title)}</h1><p>${escape(sub)}</p><div class="screen"><img src="${rawUrl}"></div><footer>${lang==='zh-CN'?'实际应用界面 · 自制演示模型，需自行导入':'Actual app UI · Custom demo model; import your own'}</footer></main>`,1080,1920,`body{background:#11101b;color:#fff}main{height:100%;padding:65px 64px;background:radial-gradient(ellipse at 90% 0%,#34305c 0%,transparent 52%),radial-gradient(ellipse at 0% 95%,#2d2455 0%,transparent 48%)}.brand{display:flex;align-items:center;gap:16px;font-size:30px;font-weight:700}.brand img{width:52px;height:52px;border-radius:14px}.brand span{font-size:16px;font-weight:400;margin-left:auto;letter-spacing:3px;color:#a79ec8}.kicker{color:#bfaaff;font-size:18px;letter-spacing:4px;margin-top:56px}h1{font-size:${lang==='zh-CN'?76:65}px;line-height:1.12;letter-spacing:-2px;margin:20px 0 22px;font-weight:750;white-space:nowrap}p{font-size:25px;line-height:1.5;margin:0;color:#c0bad3}.screen{position:absolute;left:154px;top:390px;width:772px;height:1372px;border:2px solid #5b5275;border-radius:30px;overflow:hidden;box-shadow:0 25px 75px #0008}.screen img{width:100%;height:100%;object-fit:cover;display:block}footer{position:absolute;bottom:65px;width:952px;text-align:center;font-size:19px;color:#a59bbf;letter-spacing:1px}`));
    }
    const text=lang==='zh-CN'?['模型预览，随时随地','Live2D / Spine · 本机导入 · GitHub 接入']:['Your models. In motion.','Live2D / Spine · Local imports · GitHub repos'];
    await capture('feature-graphic/'+lang+'-1024x500.png',1024,500,html(`<main><div class="logo"><img src="${pages.origin}/pack/icon/icon-512.png"><b>AssetViewer</b></div><h1>${text[0]}</h1><p>${text[1]}</p><div class="chips"><span>LIVE2D</span><span>SPINE</span><span>OFFLINE</span></div><div class="art"><img src="${pages.origin}/pack/source/demo-cat.svg"></div></main>`,1024,500,`body{background:#15131f;color:#fff}main{height:500px;padding:72px 64px;background:radial-gradient(ellipse at 88% 50%,#423369 0,transparent 65%)}.logo{display:flex;align-items:center;gap:15px;font-size:27px}.logo img{height:46px;width:46px;border-radius:12px}h1{font-size:${lang==='zh-CN'?42:39}px;line-height:1.2;margin:40px 0 20px;letter-spacing:-1px;position:relative;z-index:1}p{font-size:18px;color:#c8beda}.chips{display:flex;gap:10px;margin-top:30px}.chips span{border:1px solid #69557f;border-radius:18px;padding:8px 15px;font-size:12px;letter-spacing:2px;color:#cfb9ff}.art{position:absolute;width:390px;height:390px;right:10px;top:70px}.art img{width:100%}`));
  }
  await capture('preview/contact-sheet.png',1600,770,html(`<h1>AssetViewer / Google Play</h1><p>中文商店五图 · 1080 × 1920 · 同时提供英文版与原始界面截图</p><div class="row">${copy['zh-CN'].map((_,i)=>`<img src="${pages.origin}/pack/screenshots/zh-CN/0${i+1}-${['gallery','preview','motions','tools','github'][i]}.png">`).join('')}</div>`,1600,770,`body{background:#e9e7f2;padding:40px;color:#2b2241}h1{font-size:30px;margin:0 0 8px}p{color:#716681;margin:0 0 28px}.row{display:flex;gap:22px}.row img{width:286px;height:509px;border-radius:12px;box-shadow:0 10px 20px #261f4422}`));
  // render.html is a temporary canvas, not an editable design source.
  fs.unlinkSync(path.join(base,'source/render.html'));
  const Zip=require('adm-zip'),zip=new Zip();
  for(const name of ['cat.json','cat.atlas','cat.png'])zip.addLocalFile(path.join(base,'source/demo-model',name));
  zip.writeZip(path.join(base,'release/demo-import.zip'));
  console.log('Store artwork rendered: 10 promotional screenshots, 10 raw screenshots, 2 feature graphics, icon and contact sheet.');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{ws?.close();browser?.kill();server.close();});
