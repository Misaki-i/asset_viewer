const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const network=require('../lib/net');
const actualHttpGet=network.httpGet;
const requests=[];let offline=false,corrupt=false,revision='1'.repeat(40),badTree=false;
const token='pt-fixture-secret',user='fixture-user',lfs=Buffer.from('complete Codeup LFS model'),oid=crypto.createHash('sha256').update(lfs).digest('hex');
const files={
  'models/Hero/Hero.model3.json':JSON.stringify({FileReferences:{Moc:'Hero.moc3',Textures:['Hero.png'],Motions:{Idle:[{File:'idle.motion3.json',Sound:'../shared/voice.wav'}]}}}),
  'models/Hero/Hero.moc3':`version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${lfs.length}\n`,
  'models/Hero/Hero.png':'texture','models/Hero/idle.motion3.json':'{}','models/shared/voice.wav':'audio',
  'spine/hero.json':'{"skeleton":{"spine":"4.2.43"},"bones":[{"name":"root"}]}','spine/hero.atlas':'page.png\nsize: 1,1\nregion\n  bounds: 0,0,1,1\n','spine/page.png':'page'
};
const response=data=>({ok:true,status:200,buffer:Buffer.isBuffer(data)?data:Buffer.from(JSON.stringify(data)),json:()=>data});
network.httpGet=async(address,options={})=>{
  if(offline)throw Error('fixture offline');options.validateUrl?.(address);requests.push({address,options});const u=new URL(address);
  if(u.hostname==='fixture.oss-cn-hangzhou.aliyuncs.com'){assert(!Object.values(options.headers).some(v=>String(v).includes(token)));return response(corrupt==='short'?Buffer.from('wrong'):corrupt?Buffer.alloc(lfs.length):lfs);}
  if(u.pathname.endsWith('/info/lfs/objects/batch')){
    assert.equal(options.headers.Authorization,'Basic '+Buffer.from(user+':'+token).toString('base64'));
    assert(!options.headers['x-yunxiao-token']);const body=JSON.parse(options.body);assert.equal(body.objects[0].oid,oid);
    assert.throws(()=>options.validateUrl('https://evil.example/token'),/跨域/);
    return response({objects:[{oid,size:lfs.length,actions:{download:{href:'https://fixture.oss-cn-hangzhou.aliyuncs.com/model'}}}]});
  }
  assert.equal(options.headers['x-yunxiao-token'],token);assert.throws(()=>options.validateUrl('https://evil.example'),/跨域/);
  if(u.pathname.endsWith('/files/tree')){
    assert.equal(u.searchParams.get('ref'),revision);assert.equal(u.searchParams.get('type'),'DIRECT');
    const dir=u.searchParams.get('path'),prefix=dir?dir+'/':'',items=new Map();
    for(const p of Object.keys(files))if(p.startsWith(prefix)){const rest=p.slice(prefix.length),name=rest.split('/')[0],isDir=rest.includes('/');items.set(name,{path:prefix+name,name,type:isDir?'tree':'blob',mode:isDir?'040000':'100644'});}
    return response(badTree?[{path:'../escape',type:'blob'}]:[...items.values()]);
  }
  if(u.pathname.includes('/branches/'))return response({commit:{id:revision}});
  if(u.pathname.includes('/files/')){
    assert.equal(u.searchParams.get('ref'),revision);const p=decodeURIComponent(u.pathname.split('/files/')[1]);assert(p in files,p);
    const content=Buffer.from(files[p]);return response({encoding:'base64',content:content.toString('base64'),size:content.length});
  }
  if(u.pathname.endsWith('/repositories') && u.searchParams.get('search')==='spark_asset'){
    return response([{id:987654,name:'spark_asset',path:'spark_asset',pathWithNamespace:'codeup/spark_asset',httpUrlToRepo:'https://org.devops.aliyuncs.com/codeup/spark_asset.git',defaultBranch:'feature/models'}]);
  }
  if(u.pathname.endsWith('/repositories/codeup%2Fspark_asset') || u.pathname.endsWith('/repositories/spark_asset')){
    return {ok:false,status:404,buffer:Buffer.from('{}'),json:()=>({})};
  }
  return response({defaultBranch:'feature/models',httpUrlToRepo:u.hostname==='openapi-rdc.aliyuncs.com'?'https://codeup.aliyun.com/org/team/assets.git':'https://org.devops.aliyuncs.com/codeup/spark_asset.git'});
};
const codeup=require('../lib/codeup'),github=require('../lib/github');
(async()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'assetviewer-codeup-'));let server,redirectServer,targetServer;
  try{
    const input={provider:'codeup',repo:'https://codeup.aliyun.com/org/team/assets.git',organizationId:'org',token,gitUsername:user};
    assert.throws(()=>codeup.parseCodeupInput({...input,organizationId:''}),/组织 ID/);
    for(const bad of ['http://openapi-rdc.aliyuncs.com','https://evil.example','https://openapi-rdc.aliyuncs.com.evil.example'])assert.throws(()=>codeup.parseCodeupInput({...input,apiEndpoint:bad}));
    assert.throws(()=>codeup.parseCodeupInput({...input,repo:'org/../assets'}));
    assert.throws(()=>codeup.validateDownload('https://127.0.0.1/file'));
    assert.throws(()=>codeup.validateDownload('https://bucket.oss-cn-hangzhou.aliyuncs.com.evil.example/file'));
    const repo={...codeup.parseCodeupInput(input),token,id:'codeup-test'};
    let scanned=await github.scanGitHubRepo(repo);assert.equal(scanned.models.length,2);assert.equal(scanned.resolvedBranch,'feature/models');assert(scanned.models.every(m=>m.provider==='codeup'&&m.rootLabel.startsWith('Codeup')));repo.branch=scanned.resolvedBranch;
    const live=scanned.models.find(m=>m.engine==='live2d');assert.equal(live.revision,revision);assert(live.entryUrl.startsWith('/gh-raw-v/'+revision+'/'));
    let cached=await github.fetchGitHubFileCached(repo,'models/Hero/Hero.moc3',temp);assert.deepEqual(fs.readFileSync(cached.filePath),lfs);
    offline=true;cached=await github.fetchGitHubFileCached(repo,'models/Hero/Hero.moc3',temp);assert(cached.fromCache);offline=false;
    revision='2'.repeat(40);scanned=await github.scanGitHubRepo(repo);corrupt=true;await assert.rejects(github.fetchGitHubFileCached(repo,'models/Hero/Hero.moc3',temp),/校验/);assert(!fs.existsSync(path.join(temp,repo.id,revision,'models/Hero/Hero.moc3')));corrupt=false;
    corrupt='short';await assert.rejects(github.fetchGitHubFileCached(repo,'models/Hero/Hero.moc3',temp),/校验/);corrupt=false;
    await github.fetchGitHubFileCached(repo,'models/Hero/Hero.moc3',temp);assert(fs.existsSync(path.join(temp,repo.id,'1'.repeat(40),'models/Hero/Hero.moc3')));
    badTree=true;await assert.rejects(github.scanGitHubRepo(repo),/路径/);badTree=false;
    const region={...codeup.parseCodeupInput({...input,repo:'https://org.devops.aliyuncs.com/team/assets.git',organizationId:''}),token,id:'region'};
    await github.scanGitHubRepo(region);assert(requests.some(r=>r.address.includes('org.devops.aliyuncs.com/oapi/v1/codeup/repositories/team%2Fassets')));
    const regionFallback={...codeup.parseCodeupInput({...input,repo:'https://org.devops.aliyuncs.com/codeup/spark_asset.git',organizationId:''}),token,id:'region-fallback'};
    await github.scanGitHubRepo(regionFallback);
    assert.equal(regionFallback.repositoryId,'987654');
    assert(requests.some(r=>r.address.includes('/oapi/v1/codeup/repositories/987654/branches/')));
    const {startServer}=require('../server');const started=await startServer({port:0,dataDir:path.join(temp,'server-data'),modelsDir:path.join(temp,'models'),uploadsDir:path.join(temp,'uploads'),samplesDir:path.join(temp,'samples')});server=started.server;
    const res=await fetch(started.url+'/api/github/repos',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});const connected=await res.json();assert.equal(res.status,200,JSON.stringify(connected));assert.equal(connected.repo.provider,'codeup');assert(!JSON.stringify(connected).includes(token));
    const m=connected.models.find(m=>m.engine==='live2d');const download=await fetch(started.url+'/api/models/'+m.id+'/prefetch?all=1',{method:'POST'});const events=(await download.text()).trim().split('\n').map(JSON.parse);const done=events.find(e=>e.type==='done');assert(done);assert.deepEqual(done.failedFiles,[]);assert(requests.some(r=>r.address.includes('voice.wav')));
    const raw=await fetch(started.url+m.entryUrl);assert(raw.ok);assert.equal((await raw.json()).FileReferences.Moc,'Hero.moc3');
    const spine=connected.models.find(m=>m.engine==='spine');assert.equal(spine.relAtlasPath,'spine/hero.atlas');
    const spineDownload=await fetch(started.url+'/api/models/'+spine.id+'/prefetch?all=1',{method:'POST'});
    const spineEvents=(await spineDownload.text()).trim().split('\n').map(JSON.parse);assert.deepEqual(spineEvents.find(e=>e.type==='done').failedFiles,[]);assert(requests.some(r=>r.address.includes('page.png')));
    assert.equal((await fetch(started.url+m.entryUrl.replace(revision,'invalid'))).status,400);
    const http=require('node:http');
    targetServer=http.createServer((req,res)=>res.end(JSON.stringify(req.headers)));await new Promise(r=>targetServer.listen(0,'127.0.0.1',r));
    const target='http://127.0.0.1:'+targetServer.address().port;
    redirectServer=http.createServer((req,res)=>{if(req.url==='/large'){res.setHeader('Content-Encoding','gzip');return res.end(require('node:zlib').gzipSync(Buffer.alloc(2048)));}res.writeHead(302,{Location:target});res.end();});await new Promise(r=>redirectServer.listen(0,'127.0.0.1',r));
    const redirect='http://127.0.0.1:'+redirectServer.address().port;
    const redirected=await actualHttpGet(redirect,{bypassProxy:true,headers:{'X-Yunxiao-Token':'sentinel','aUThorization':'secret',Cookie:'session'}});const received=redirected.json();assert(!received['x-yunxiao-token']&&!received.authorization&&!received.cookie);
    await assert.rejects(actualHttpGet(redirect+'/large',{bypassProxy:true,maxBytes:128}),/解压|容量/);
    await assert.rejects(actualHttpGet(redirect,{bypassProxy:true,validateUrl:address=>{if(new URL(address).origin!==redirect)throw Error('Untrusted redirect');}}),/Untrusted redirect/);
    console.log('Codeup desktop integration passed: central/Region, nested paths, pinned commits, private token isolation, LFS hash/length failures, offline cache, rescan isolation and server full-download API.');
  }finally{for(const s of [server,redirectServer,targetServer])if(s)await new Promise(r=>s.close(r));const resolved=path.resolve(temp);if(!resolved.startsWith(path.resolve(os.tmpdir())+path.sep))throw Error('Unsafe cleanup');fs.rmSync(resolved,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
