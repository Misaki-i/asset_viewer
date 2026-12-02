// Desktop Chromium smoke test of the Android UI and offline bridge contract.
// It supplements, and does not replace, device/WebView testing.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const work = path.join(root, 'android/build');
const assets = path.join(work, 'package/assets/public');
const chrome = [
  process.env.CHROME_PATH,
  process.platform === 'win32' && 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  process.platform === 'darwin' && '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  process.platform === 'darwin' && '/Applications/Chromium.app/Contents/MacOS/Chromium',
  process.platform === 'linux' && '/usr/bin/google-chrome',
  process.platform === 'linux' && '/usr/bin/chromium',
].find((p) => p && fs.existsSync(p)) || 'google-chrome';
const model = { id: 'qa-spine', name: 'Offline Spine test', engine: 'spine', format: 'Spine 4.2', spineVersion: '4.2.43', spineMinor: '4.2', isBinary: false, source: 'local', rootKey: 'fixture', rootLabel: 'Offline QA', relPath: 'square.json', relDir: '', entryUrl: '/assets/fixture/square.json', atlasUrl: '/assets/fixture/square.atlas', meta: { animations: 1, skins: 1 } };
const skeleton = { skeleton: { spine: '4.2.43', width: 128, height: 128 }, bones: [{ name: 'root' }], slots: [{ name: 'body', bone: 'root', attachment: 'square' }], skins: [{ name: 'default', attachments: { body: { square: { width: 128, height: 128 } } } }], animations: { idle: {} } };
const state = { models: [model], favorites: [], customDirs: [], githubRepos: [], hiddenCount: 0 };
const bridge = `(() => {
  const state = ${JSON.stringify(state)};
  const githubModel = {...state.models[0], id:'qa-github', name:'GitHub Spine test', source:'github', githubRepoId:'qa-repo', cached:false};
  const cache = {fileCount:0,totalBytes:0};
  window.AssetViewerAndroid = {
    request(id,route,method,body) {
      let result=state, status=200;
      if(route==='/api/github/download/start') {
        window.__nativeStarts=(window.__nativeStarts||0)+1;
        result=window.__nativeDownload={id:'native-batch',mode:'repository',repoId:JSON.parse(body).repoId,running:true,status:'downloading',total:2,processed:0,done:0,failed:[],currentId:'qa-github',currentName:'GitHub Spine test',file:'square.png',filesDone:1,filesTotal:3,bytes:100,stopRequested:false};
      } else if(route==='/api/github/download/status') result=window.__nativeDownload||{};
      else if(route==='/api/github/download/stop') {window.__nativeStops=(window.__nativeStops||0)+1;window.__nativeDownload.stopRequested=true;result=window.__nativeDownload;}
      else if(route==='/api/github/repos' && method==='POST') {
        window.__lastRepoRequest=JSON.parse(body);
        githubModel.provider=window.__lastRepoRequest.provider||'github';
        const privateRepo=Boolean(JSON.parse(body).token);
        state.githubRepos=[{id:'qa-repo',provider:githubModel.provider,owner:'fixture',repo:'models',branch:'main',subPath:'',hasToken:privateRepo,tokenPreview:privateRepo?'••••••••':'',isPrivate:privateRepo,modelCount:1}];
        if(!state.models.some(m=>m.id===githubModel.id))state.models.push(githubModel);
        if(window.__extraModel && !state.models.some(m=>m.id==='qa-github-extra'))state.models.push({...githubModel,id:'qa-github-extra',name:'Second GitHub model'});
        state.githubRepos[0].modelCount=state.models.filter(m=>m.source==='github').length;
        result={...state,repos:state.githubRepos,repo:state.githubRepos[0],cache,discoveredCount:1};
      } else if(route==='/api/github/repos') result={repos:state.githubRepos,cache};
      else if(route.split('?')[0].endsWith('/prefetch')) {githubModel.cached=true;if(route.includes('all=1'))window.__bulkCalls=(window.__bulkCalls||0)+1;else window.__prefetchCalls=(window.__prefetchCalls||0)+1;result={model:githubModel};}
      else if(route.endsWith('/thumbnail')) {window.__thumbCalls=(window.__thumbCalls||0)+1;result={thumbUrl:JSON.parse(body).dataUrl};}
      else if(route==='/api/cache/clear-all') {window.__cacheClearCalls=(window.__cacheClearCalls||0)+1;state.models.forEach(m=>{delete m.thumbUrl;if(m.source==='github')m.cached=false;});result={ok:true};}
      if(route.includes('all=1') && window.__failBulk) {status=503;result={error:'Simulated download failure'};window.__failBulk=false;}
      if(route.includes('all=1') && window.__holdBulk) {window.__releaseBulk=()=>window.NativeOffline.resolve(id,{status,body:result});return;}
      queueMicrotask(()=>window.NativeOffline.resolve(id,{status,body:result}));
    },
    pick(directory){window.__picked=directory?'directory':'files';},
    savePng(name,data){window.__savedPng={name,data};},
    setFullscreen(enabled){window.__fullscreen=Boolean(enabled);}
  };
})();`;
const mime = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname === '/assets/fixture/square.json') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(skeleton)); }
  if (pathname === '/assets/fixture/square.atlas') return res.end('square.png\nsize: 1,1\nfilter: Nearest,Nearest\npma: false\nsquare\n  bounds: 0,0,1,1\n  offsets: 0,0,1,1\n');
  if (pathname === '/assets/fixture/square.png') { res.setHeader('Content-Type', 'image/png'); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64')); }
  const file = path.join(assets, pathname === '/' ? 'index.html' : pathname);
  if (!file.startsWith(assets + path.sep)) { res.statusCode = 403; return res.end(); }
  try {
    res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
    let data = fs.readFileSync(file);
    if (pathname === '/') data = data.toString().replace('<script src="/js/native-offline.js">', `<script>${bridge}</script><script src="/js/native-offline.js">`);
    res.end(data);
  } catch { res.statusCode = 404; res.end(); }
});
let browser, ws;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
(async () => {
  if (!fs.existsSync(assets)) throw new Error('Run npm run build:apk first.');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const profile = path.join(work, 'chrome-qa-' + Date.now());
  fs.mkdirSync(profile, { recursive: true });
  browser = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--remote-allow-origins=*', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const endpoint = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 80 && !fs.existsSync(endpoint); i++) await pause(100);
  const debugPort = fs.readFileSync(endpoint, 'utf8').split('\n')[0];
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let sequence = 0; const requests = new Map(), errors = [];
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) { const request = requests.get(message.id); requests.delete(message.id); message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result); }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map((a) => a.description || a.value).join(' '));
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; requests.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  };
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 892, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  for (let i = 0; i < 80 && !await evaluate("!!document.getElementById('android-gallery-header')"); i++) await pause(100);
  check(await evaluate("document.documentElement.classList.contains('android-offline')"), 'Offline adapter did not initialize');
  await evaluate("document.getElementById('gh-provider').value='codeup'; document.getElementById('gh-provider').dispatchEvent(new Event('change'))");
  check(await evaluate("!document.getElementById('codeup-fields').hidden && document.getElementById('gh-token-input').required"), 'Codeup selection must show endpoint/org/Git user fields and require a token');
  await evaluate("document.getElementById('gh-provider').value='github'; document.getElementById('gh-provider').dispatchEvent(new Event('change'))");
  check(await evaluate("document.getElementById('codeup-fields').hidden && !document.getElementById('gh-token-input').required"), 'GitHub must retain optional public-repository token');
  check(await evaluate("document.body.dataset.mobilePanel === 'library' && getComputedStyle(document.getElementById('sidebar')).display !== 'none'"), 'Scheme C should land on Gallery Home');
  await evaluate("document.getElementById('android-btn-import').click(); document.getElementById('android-import-files').click()");
  check(await evaluate("window.__picked === 'files'"), 'Import sheet button did not invoke native picker');
  // Test Global Import Progress Overlay over Gallery
  await evaluate("window.dispatchEvent(new CustomEvent('offline-import-start')); window.dispatchEvent(new CustomEvent('offline-import-progress',{detail:{phase:'copying',files:128,bytes:15728640,file:'hero.moc3'}}))");
  check(await evaluate("!document.getElementById('android-import-progress').hidden && document.getElementById('android-import-stats').textContent.includes('128') && document.getElementById('android-import-file').textContent.includes('hero.moc3')"), 'Import progress overlay did not show live status over Gallery');
  await evaluate("window.dispatchEvent(new CustomEvent('offline-import-done',{detail:{added:[]}}))");
  check(await evaluate("document.getElementById('android-import-progress').hidden"), 'Import progress overlay did not close on completion');
  check(await evaluate("getComputedStyle(document.querySelector('[data-mode=unityfs]')).display === 'none'"), 'Unavailable UnityFS entry visible');
  check(await evaluate("getComputedStyle(document.querySelector('[data-tab=github]')).display !== 'none'"), 'GitHub settings entry hidden');
  // Test Batch Thumbnail Generation directly from Gallery (stage hidden behind Gallery)
  await evaluate("document.getElementById('btn-batch-thumbs').click()");
  for (let i = 0; i < 100 && !await evaluate("window.__thumbCalls >= 1 && document.getElementById('btn-batch-thumbs').textContent === '生成缩略图'"); i++) await pause(100);
  check(await evaluate("window.__thumbCalls >= 1 && !!document.querySelector('#library-list .model-row-card[data-id=qa-spine] .model-row-thumb img') && document.body.dataset.mobilePanel === 'library'"), 'Batch thumbnail generation from Gallery did not capture and save thumbnail');
  await evaluate("document.querySelector('#library-list .model-row-card').click()");
  check(await evaluate("document.body.dataset.mobilePanel === 'stage'"), 'Selecting a model did not switch to mobile stage panel');
  for (let i = 0; i < 100 && !await evaluate("document.getElementById('stage-loading').hidden && !document.getElementById('android-stage-dock').hidden"); i++) await pause(100);
  check(await evaluate("!document.getElementById('android-stage-dock').hidden && !document.getElementById('android-motion-strip').hidden && document.getElementById('android-motion-strip').textContent.includes('idle')"), 'Spine model failed to render or populate quick-motion strip');
  // Test Fullscreen Preview button & exit button
  await evaluate("document.getElementById('android-btn-fullscreen').click()");
  check(await evaluate("document.body.classList.contains('android-fullscreen') && window.__fullscreen === true && !document.getElementById('android-fs-exit').hidden && getComputedStyle(document.getElementById('android-stage-dock')).display === 'none'"), 'Fullscreen preview button did not enter pure fullscreen mode');
  await evaluate("document.getElementById('android-fs-exit').click()");
  check(await evaluate("!document.body.classList.contains('android-fullscreen') && window.__fullscreen === false && document.getElementById('android-fs-exit').hidden"), 'Exit fullscreen button did not restore stage HUD');
  // Test Half-Screen Inspector Sheet (live stage remains visible)
  await evaluate("document.querySelector('#android-stage-dock [data-dock=motions]').click()");
  check(await evaluate("document.body.dataset.androidSheet === 'inspector' && getComputedStyle(document.querySelector('.workspace-col')).display !== 'none' && document.getElementById('sidebar-inspector-content').textContent.includes('idle')"), 'Half-screen Spine inspector did not open over live stage');
  await evaluate("document.getElementById('android-inspector-close').click()");
  // Test Visual Background & Tools Sheet
  await evaluate("document.querySelector('#android-stage-dock [data-dock=tools]').click()");
  check(await evaluate("document.body.dataset.androidSheet === 'tools'"), 'Stage tools sheet did not open');
  await evaluate("document.querySelector('#android-tools-sheet [data-bg=mist]').click(); document.getElementById('android-tools-close').click()");
  check(await evaluate("document.getElementById('stage-card').classList.contains('bg-mist')"), 'Background swatch did not switch stage background');
  // Return to Gallery & connect GitHub repo
  await evaluate("document.getElementById('android-btn-back').click(); document.getElementById('android-btn-github').click(); document.getElementById('gh-repo-input').value='fixture/models'; document.getElementById('gh-token-input').value='ui-secret-token'; document.getElementById('btn-add-gh-repo').click()");
  for (let i = 0; i < 50 && !await evaluate("!!document.querySelector('#library-list .model-row-card[data-id=qa-github]')"); i++) await pause(100);
  check(await evaluate("!!document.querySelector('#library-list .model-row-card[data-id=qa-github]') && !document.getElementById('gh-token-input').value"), 'GitHub connect did not populate models or clear credential input');
  check(await evaluate("!document.getElementById('gh-repos-list').textContent.includes('ui-secret-token')"), 'Credential leaked in repository card');
  check(await evaluate("!document.getElementById('confirm-modal').hidden && document.getElementById('confirm-modal-msg').textContent.includes('fixture/models') && document.getElementById('confirm-modal-msg').textContent.includes('1')"), 'Private repository import did not ask to download all models');
  await evaluate("document.getElementById('btn-confirm-cancel').click()");
  check(await evaluate("!window.__bulkCalls"), 'Declining full download must not start downloads');
  await evaluate("document.getElementById('btn-close-settings').click(); document.querySelector('#library-list .model-row-card[data-id=qa-github]').click()");
  for (let i = 0; i < 100 && !await evaluate("window.__prefetchCalls === 1 && document.getElementById('stage-loading').hidden && document.getElementById('android-stage-title').textContent.includes('GitHub Spine test')"); i++) await pause(100);
  check(await evaluate("window.__prefetchCalls === 1 && document.getElementById('android-stage-title').textContent.includes('GitHub Spine test')"), 'Android GitHub prefetch/render flow failed');
  await evaluate("document.getElementById('android-btn-back').click(); document.getElementById('android-btn-github').click(); document.getElementById('gh-repo-input').value='fixture/models'; document.getElementById('gh-token-input').value=''; document.getElementById('btn-add-gh-repo').click()");
  for (let i = 0; i < 50 && !await evaluate("!document.getElementById('confirm-modal').hidden"); i++) await pause(100);
  check(await evaluate("!document.getElementById('confirm-modal').hidden"), 'Public repository import did not ask to download all models');
  await evaluate("document.getElementById('btn-confirm-ok').click()");
  for (let i = 0; i < 50 && !await evaluate("window.__bulkCalls === 1 && !document.getElementById('btn-add-gh-repo').disabled"); i++) await pause(100);
  check(await evaluate("window.__bulkCalls === 1 && document.getElementById('gh-download-status').textContent.includes('1/1') && document.getElementById('gh-download-stop').hidden"), 'Confirmed bulk download did not complete or show a result');
  await evaluate("window.__failBulk=true; document.querySelector('[data-act=download]').click(); document.getElementById('btn-confirm-ok').click()");
  for (let i = 0; i < 50 && !await evaluate("!document.getElementById('btn-add-gh-repo').disabled"); i++) await pause(100);
  check(await evaluate("document.getElementById('gh-download-status').textContent.includes('失败 1') && document.getElementById('gh-download-detail').textContent.includes('Simulated download failure')"), 'Bulk failures were reported as success');
  await evaluate("window.__extraModel=true; window.__holdBulk=true; document.getElementById('gh-repo-input').value='fixture/models'; document.getElementById('btn-add-gh-repo').click()");
  for (let i = 0; i < 50 && !await evaluate("!document.getElementById('confirm-modal').hidden"); i++) await pause(100);
  check(await evaluate("document.getElementById('confirm-modal-msg').textContent.includes('2')"), 'Confirmation model count did not update');
  await evaluate("window.__callsBeforeStop=window.__bulkCalls; document.getElementById('btn-confirm-ok').click()");
  for (let i = 0; i < 50 && !await evaluate("!!window.__releaseBulk"); i++) await pause(100);
  await evaluate("document.getElementById('gh-download-stop').click(); window.__holdBulk=false; window.__releaseBulk()");
  for (let i = 0; i < 50 && !await evaluate("!document.getElementById('btn-add-gh-repo').disabled"); i++) await pause(100);
  check(await evaluate("window.__bulkCalls === window.__callsBeforeStop+1 && document.getElementById('gh-download-detail').textContent.includes('已停止')"), 'Stop should finish the current model and skip the remaining models');
  await evaluate("window.NativeOffline.backgroundDownloads=true; window.__bulkBeforeNative=window.__bulkCalls; document.querySelector('[data-act=download]').click(); document.getElementById('btn-confirm-ok').click()");
  for (let i = 0; i < 50 && !await evaluate("window.__nativeStarts===1"); i++) await pause(100);
  check(await evaluate("window.__nativeStarts===1 && window.__bulkCalls===window.__bulkBeforeNative && document.getElementById('btn-add-gh-repo').disabled"), 'Native queue must start once without a page-managed per-model loop');
  await evaluate("window.__nativeDownload.processed=1; window.__nativeDownload.done=1; window.__nativeDownload.currentName='Second GitHub model'; document.dispatchEvent(new Event('visibilitychange'))");
  for (let i = 0; i < 50 && !await evaluate("document.getElementById('gh-download-meter').value===1"); i++) await pause(100);
  check(await evaluate("document.getElementById('gh-download-detail').textContent.includes('Second GitHub model')"), 'Returning to page must recover native progress without previous callbacks');
  await evaluate("document.getElementById('gh-download-stop').click()");
  for (let i = 0; i < 50 && !await evaluate("window.__nativeStops===1"); i++) await pause(100);
  check(await evaluate("window.__nativeStops===1 && document.getElementById('gh-download-stop').disabled"), 'Stop action must reach native queue');
  await evaluate("window.__nativeDownload.running=false; window.__nativeDownload.status='stopped'; window.dispatchEvent(new CustomEvent('android-download-state',{detail:window.__nativeDownload}))");
  for (let i = 0; i < 50 && !await evaluate("!document.getElementById('btn-add-gh-repo').disabled"); i++) await pause(100);
  check(await evaluate("document.getElementById('gh-download-stop').hidden && document.getElementById('gh-download-detail').textContent.includes('已停止')"), 'Native terminal event must restore controls');
  await evaluate("document.getElementById('btn-close-settings').click()");
  await evaluate("document.querySelector('.android-nav [data-panel=stage]').click()");
  await evaluate("document.getElementById('toast-stack').replaceChildren()");
  await pause(200);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(work, 'android-ui-portrait.png'), Buffer.from(shot.data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', { width: 892, height: 412, deviceScaleFactor: 1, mobile: true });
  await pause(200);
  check(await evaluate("document.querySelector('.stage-card').getBoundingClientRect().height > 200"), 'Landscape stage too short');
  const landscape = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(work, 'android-ui-landscape.png'), Buffer.from(landscape.data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  for (const panel of ['library', 'inspector']) {
    await evaluate(`document.querySelector('.android-nav [data-panel=${panel}]').click()`);
    await pause(280);
    const screenshot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(work, `android-ui-${panel}.png`), Buffer.from(screenshot.data, 'base64'));
  }
  await evaluate("document.getElementById('android-inspector-close').click(); document.querySelector('#android-stage-dock [data-dock=tools]').click()");
  await pause(280);
  const toolsShot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(work, 'android-ui-tools.png'), Buffer.from(toolsShot.data, 'base64'));
  await evaluate("document.getElementById('android-tools-close').click(); document.getElementById('android-btn-fullscreen').click()");
  await pause(200);
  const fsShot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(work, 'android-ui-fullscreen.png'), Buffer.from(fsShot.data, 'base64'));
  await evaluate("document.getElementById('android-fs-exit').click(); document.getElementById('btn-settings').click(); document.querySelector('#settings-nav [data-tab=github]').click()");
  await pause(150);
  const settingsShot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(work, 'android-ui-settings.png'), Buffer.from(settingsShot.data, 'base64'));
  await evaluate("document.querySelector('#settings-nav [data-tab=general]').click(); document.getElementById('btn-clear-all-cache').click()");
  check(await evaluate("!document.getElementById('confirm-modal').hidden && document.getElementById('confirm-modal-msg').textContent.includes('已导入模型')"), 'Clear-all must ask and explain preserved user data');
  await evaluate("document.getElementById('btn-confirm-cancel').click()");
  check(await evaluate("!window.__cacheClearCalls && !document.getElementById('stage-toolbar').hidden"), 'Cancel must preserve caches and current preview');
  await evaluate("document.getElementById('btn-clear-all-cache').click(); document.getElementById('btn-confirm-ok').click()");
  for (let i = 0; i < 50 && !await evaluate("window.__cacheClearCalls === 1 && !document.getElementById('btn-clear-all-cache').disabled"); i++) await pause(100);
  check(await evaluate("window.__cacheClearCalls === 1 && document.getElementById('stage-toolbar').hidden && document.getElementById('gh-repos-list').textContent.includes('fixture/models')"), 'Confirmed cache clear must close preview and preserve repositories');
  // Codeup uses the same repository UI/cache pipeline, with provider-specific configuration.
  await evaluate("document.querySelector('#settings-nav [data-tab=github]').click(); document.getElementById('gh-provider').value='codeup'; document.getElementById('gh-provider').dispatchEvent(new Event('change')); document.getElementById('gh-repo-input').value='https://codeup.aliyun.com/org/team/models.git'; document.getElementById('codeup-endpoint').value='https://openapi-rdc.aliyuncs.com'; document.getElementById('codeup-org').value='org'; document.getElementById('codeup-username').value='git-user'; document.getElementById('gh-token-input').value='pt-ui-token'; document.getElementById('btn-add-gh-repo').click()");
  for (let i = 0; i < 50 && !await evaluate("!document.getElementById('confirm-modal').hidden"); i++) await pause(100);
  check(await evaluate("window.__lastRepoRequest.provider==='codeup' && window.__lastRepoRequest.organizationId==='org' && window.__lastRepoRequest.gitUsername==='git-user' && window.__lastRepoRequest.apiEndpoint==='https://openapi-rdc.aliyuncs.com' && !document.getElementById('gh-token-input').value"), 'Codeup configuration not passed correctly or token input not cleared');
  check(await evaluate("document.getElementById('gh-repos-list').textContent.includes('Codeup') && !document.getElementById('gh-repos-list').textContent.includes('pt-ui-token')"), 'Codeup provider label or credential masking failed');
  await evaluate("document.getElementById('btn-confirm-cancel').click()");
  const codeupShot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(work, 'android-ui-codeup.png'), Buffer.from(codeupShot.data, 'base64'));
  await evaluate("document.getElementById('gh-provider').value='gitee'; document.getElementById('gh-provider').dispatchEvent(new Event('change'))");
  check(await evaluate("!document.getElementById('gitee-fields').hidden && document.getElementById('codeup-fields').hidden && !document.getElementById('gh-token-input').required && document.getElementById('gh-repo-input').placeholder.includes('gitee.com')"), 'Gitee fields or optional public token incorrect');
  await evaluate("document.getElementById('gh-repo-input').value='https://gitee.com/team/models.git'; document.getElementById('gitee-username').value='git-user'; document.getElementById('gh-token-input').value='gitee-ui-secret'; document.getElementById('btn-add-gh-repo').click()");
  for (let i = 0; i < 50 && !await evaluate("!document.getElementById('confirm-modal').hidden"); i++) await pause(100);
  check(await evaluate("window.__lastRepoRequest.provider==='gitee' && window.__lastRepoRequest.gitUsername==='git-user' && !('organizationId' in window.__lastRepoRequest) && !document.getElementById('gh-token-input').value && document.getElementById('gh-repos-list').textContent.includes('Gitee') && !document.getElementById('gh-repos-list').textContent.includes('gitee-ui-secret')"), 'Gitee payload, provider label or token masking incorrect');
  await evaluate("document.getElementById('btn-confirm-cancel').click()");
  const giteeShot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(work, 'android-ui-gitee.png'), Buffer.from(giteeShot.data, 'base64'));
  await evaluate("document.getElementById('gh-repo-input').value='team/public'; document.getElementById('btn-add-gh-repo').click()");
  for (let i = 0; i < 50 && !await evaluate("!document.getElementById('confirm-modal').hidden"); i++) await pause(100);
  check(await evaluate("window.__lastRepoRequest.provider==='gitee' && window.__lastRepoRequest.token===''"), 'Anonymous Gitee import must still show all-download confirmation');
  await evaluate("document.getElementById('btn-confirm-cancel').click()");
  // Tablet 3-column stress check: verify 30 cards never overlap vertically
  await send('Emulation.setDeviceMetricsOverride', { width: 768, height: 1024, deviceScaleFactor: 2, mobile: true });
  await evaluate(`(() => {
    document.getElementById('btn-close-settings').click();
    window.NativeOffline.setPanel('library');
    const list = document.getElementById('library-list');
    const sample = list.querySelector('.model-row-card');
    if (sample) {
      for (let i = 0; i < 27; i++) {
        const clone = sample.cloneNode(true);
        clone.querySelector('.model-row-title').textContent = 'Model_' + String(i + 1).padStart(3, '0');
        list.appendChild(clone);
      }
    }
  })()`);
  await pause(200);
  const tabletOverlap = await evaluate(`(() => {
    const cards = [...document.querySelectorAll('#library-list .model-row-card')].map((el) => el.getBoundingClientRect());
    if (cards.length < 9) return 'too-few-cards';
    for (let i = 0; i < 6; i++) {
      if (cards[i].height < 200) return 'collapsed-height:' + cards[i].height;
      if (cards[i + 3].top < cards[i].bottom + 4) return 'overlap:' + cards[i].bottom + '>' + cards[i + 3].top;
    }
    return 'ok';
  })()`);
  check(tabletOverlap === 'ok', 'Tablet gallery cards overlapped or collapsed: ' + tabletOverlap);
  const tabletShot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(work, 'android-ui-tablet-gallery.png'), Buffer.from(tabletShot.data, 'base64'));
  check(!errors.length, 'Browser errors: ' + errors.join('\n'));
  console.log('Android UI smoke test passed: native background queue start/foreground recovery/stop/completion, public/private download prompts, failure reporting, GitHub preview, credential masking, offline rendering and mobile layout.');
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => { ws?.close(); browser?.kill(); server.close(); });
