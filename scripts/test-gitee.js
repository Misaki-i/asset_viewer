const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const network=require('../lib/net'),actualHttpGet=network.httpGet;
let offline=false,corrupt=false,evil=false,privateRepo=true,token='gitee-fixture-secret',revision='1'.repeat(40),truncated=false,liveNetwork=false;
const requests=[],lfs=Buffer.from('Gitee LFS model contents'),oid=crypto.createHash('sha256').update(lfs).digest('hex');
const files={
 'models/Hero/Hero.model3.json':JSON.stringify({FileReferences:{Moc:'Hero.moc3',Textures:['Hero.png'],Motions:{Idle:[{File:'idle.motion3.json',Sound:'../shared/voice.wav'}]}}}),
 'models/Hero/Hero.moc3':`version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${lfs.length}\n`,
 'models/Hero/Hero.png':'texture','models/Hero/idle.motion3.json':'{}','models/shared/voice.wav':'audio',
 'models/Spine/hero.json':'{"skeleton":{"spine":"4.2.43"},"bones":[{"name":"root"}]}',
 'models/Spine/hero.atlas':'page.png\nsize: 1,1\nregion\n  bounds: 0,0,1,1\n','models/Spine/page.png':'page'
};
const directories=new Map([['',revision]]);
for(const p of Object.keys(files)){const parts=p.split('/');parts.pop();while(parts.length){const dir=parts.join('/');directories.set(dir,crypto.createHash('sha1').update(dir).digest('hex'));parts.pop();}}
const response=d=>({ok:true,status:200,buffer:Buffer.isBuffer(d)?d:Buffer.from(JSON.stringify(d)),json:()=>d});
network.httpGet=async(address,options={})=>{
 if(liveNetwork)return actualHttpGet(address,options);
 if(offline)throw Error('fixture offline');options.validateUrl?.(address);requests.push({address,options});const u=new URL(address);
 if(u.hostname==='lfs.gitee.com'){assert(!Object.values(options.headers).some(v=>String(v).includes(token)));return response(corrupt==='short'?Buffer.from('x'):corrupt?Buffer.alloc(lfs.length):lfs);}
 if(u.pathname.endsWith('/info/lfs/objects/batch')){
  if(token)assert.equal(options.headers.Authorization,'Basic '+Buffer.from('git-user:'+token).toString('base64'));else assert(!options.headers.Authorization);
  assert(!u.searchParams.has('access_token'));assert.equal(JSON.parse(options.body).objects[0].oid,oid);
  assert.throws(()=>options.validateUrl('https://evil.example'),/跨域/);
  return response({objects:[{oid,size:lfs.length,actions:{download:{href:evil?'https://evil.example/object':'https://lfs.gitee.com/object'}}}]});
 }
 assert.equal(u.hostname,'gitee.com');assert.equal(u.searchParams.get('access_token'),token||null);assert(!options.headers.Authorization);
 assert.throws(()=>options.validateUrl('https://evil.example/?access_token='+token),/跨域/);
 if(u.pathname.includes('/commits/'))return response({sha:revision});
 if(u.pathname.includes('/git/trees/')){
  const sha=decodeURIComponent(u.pathname.split('/git/trees/')[1]);const dir=sha===revision?'':[...directories].find(([p,s])=>s===sha)?.[0];assert.notEqual(dir,undefined);
  const prefix=dir?dir+'/':'',tree=[];
  for(const [p,s] of directories)if(p&&path.posix.dirname(p)===(dir||'.'))tree.push({path:p.slice(prefix.length),type:'tree',mode:'040000',sha:s});
  for(const p of Object.keys(files))if(path.posix.dirname(p)===(dir||'.'))tree.push({path:p.slice(prefix.length),type:'blob',mode:'100644',size:Buffer.byteLength(files[p])});
  return response({tree,truncated});
 }
 if(u.pathname.includes('/contents/')){assert.equal(u.searchParams.get('ref'),revision);const p=decodeURIComponent(u.pathname.split('/contents/')[1]);assert(p in files,p);const b=Buffer.from(files[p]);return response({encoding:'base64',content:b.toString('base64'),size:b.length});}
 return response({default_branch:'feature/models',private:privateRepo});
};
const gitee=require('../lib/gitee'),github=require('../lib/github');
(async()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'assetviewer-gitee-'));let server;
 try{
  const input={provider:'gitee',repo:'https://gitee.com/team/assets.git',token,gitUsername:'git-user',subPath:'models'};
  for(const bad of ['https://evil.example/team/assets','git@gitee.com:team/assets.git','team/../assets','https://gitee.com/team/assets/tree/main','https://user:secret@gitee.com/team/assets','https://gitee.com/team/assets?access_token=secret'])assert.throws(()=>gitee.parseGiteeInput({...input,repo:bad}));
  for(const bad of ['https://127.0.0.1/file','http://gitee.com/file','https://gitee.com.evil.example/file'])assert.throws(()=>gitee.validateDownload(bad));
  const repo={...gitee.parseGiteeInput(input),token,id:'gitee-test'};
  let scanned=await github.scanGitHubRepo(repo);assert.equal(scanned.models.length,2);assert.equal(scanned.resolvedBranch,'feature/models');assert(scanned.models.every(m=>m.provider==='gitee'&&m.rootLabel.startsWith('Gitee')));assert(scanned.isPrivate);assert(scanned.models.every(m=>m.entryUrl.includes(revision)));repo.branch=scanned.resolvedBranch;
  let cached=await github.fetchGitHubFileCached(repo,'models/Hero/Hero.moc3',temp);assert.deepEqual(fs.readFileSync(cached.filePath),lfs);
  offline=true;assert((await github.fetchGitHubFileCached(repo,'models/Hero/Hero.moc3',temp)).fromCache);offline=false;
  revision='2'.repeat(40);await github.scanGitHubRepo(repo);corrupt=true;await assert.rejects(github.fetchGitHubFileCached(repo,'models/Hero/Hero.moc3',temp),/校验/);assert(!fs.existsSync(path.join(temp,repo.id,revision,'models/Hero/Hero.moc3')));corrupt=false;
  corrupt='short';await assert.rejects(github.fetchGitHubFileCached(repo,'models/Hero/Hero.moc3',temp),/校验/);corrupt=false;
  evil=true;await assert.rejects(github.fetchGitHubFileCached(repo,'models/Hero/Hero.moc3',temp),/Gitee HTTPS/);evil=false;
  await github.fetchGitHubFileCached(repo,'models/Hero/Hero.moc3',temp);assert(fs.existsSync(path.join(temp,repo.id,'1'.repeat(40),'models/Hero/Hero.moc3')));
  truncated=true;await assert.rejects(github.scanGitHubRepo(repo),/不完整/);truncated=false;
  const {startServer}=require('../server');const started=await startServer({port:0,dataDir:path.join(temp,'data'),modelsDir:path.join(temp,'models'),uploadsDir:path.join(temp,'uploads'),samplesDir:path.join(temp,'samples')});server=started.server;
  let res=await fetch(started.url+'/api/github/repos',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});const connected=await res.json();assert.equal(res.status,200,JSON.stringify(connected));assert.equal(connected.repo.provider,'gitee');assert(!JSON.stringify(connected).includes(token));
  for(const m of connected.models){const res=await fetch(started.url+'/api/models/'+m.id+'/prefetch?all=1',{method:'POST'});const events=(await res.text()).trim().split('\n').map(JSON.parse);assert.deepEqual(events.find(e=>e.type==='done').failedFiles,[]);assert((await fetch(started.url+m.entryUrl)).ok);}
  assert(requests.some(r=>r.address.includes('voice.wav')));assert(requests.some(r=>r.address.includes('page.png')));
  privateRepo=false;token='';const publicRepo={...gitee.parseGiteeInput(input),id:'public',token:''};assert(!(await github.scanGitHubRepo(publicRepo)).isPrivate);await github.fetchGitHubFileCached(publicRepo,'models/Hero/Hero.moc3',temp);
  if(process.argv.includes('--live')){liveNetwork=true;const real={...gitee.parseGiteeInput({repo:'oschina/mcp-gitee'}),id:'live'};const scan=await gitee.scanGitee(real);assert(scan.treeData.tree.length>0);const readme=await gitee.fetchGiteeFile(real,'README.md');assert(readme.length>0);console.log('Gitee public live API passed: metadata, commit, direct tree traversal and README download.');}
  console.log('Gitee desktop integration passed: public/private, scoped scan, fixed commits, token isolation, LFS integrity/retry, offline cache, rescan and Live2D/Spine full-download APIs.');
 }finally{if(server)await new Promise(r=>server.close(r));const absolute=path.resolve(temp);if(!absolute.startsWith(path.resolve(os.tmpdir())+path.sep))throw Error('Unsafe cleanup');fs.rmSync(absolute,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
