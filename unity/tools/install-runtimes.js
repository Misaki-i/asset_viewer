const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {httpGet}=require('../../lib/net');
const project=path.resolve(__dirname,'../AssetViewerUnity'),base=path.join(project,'Assets/ThirdParty');
const lockPath=path.join(__dirname,'runtime-sources.json'),previous=fs.existsSync(lockPath)?JSON.parse(fs.readFileSync(lockPath,'utf8')):{},lock={};
async function read(url){const r=await httpGet(url,{connectTimeoutMs:15000,stallTimeoutMs:20000,maxBytes:4000000});if(!r.ok)throw Error('Download failed '+r.status+' '+url);return r.buffer;}
async function pool(items,fn){let cursor=0;await Promise.all(Array.from({length:6},async()=>{while(cursor<items.length)await fn(items[cursor++]);}));}
(async()=>{
 for(const version of ['3.8','4.0','4.1','4.2']){
  const root=`https://raw.githubusercontent.com/EsotericSoftware/spine-runtimes/${version}/spine-csharp/`,suffix=version.replace('.','');
  const csproj=(await read(root+'spine-csharp.csproj')).toString();
  const names=[...csproj.matchAll(/<Compile Include="(src\\[^"]+\.cs)"/g)].map(m=>m[1].replaceAll('\\','/'));
  // The official 4.1 csproj omits these runtime sources; the Unity distribution includes them.
  if(version==='4.1')for(const name of ['src/Attachments/IHasTextureRegion.cs','src/Attachments/Sequence.cs','src/TextureRegion.cs'])if(!names.includes(name))names.push(name);
  if(names.length<35)throw Error('Unexpected Spine source manifest '+version);
  await pool(names,async name=>{
   const url=root+name,bytes=await read(url),hash=crypto.createHash('sha256').update(bytes).digest('hex');
   if(previous[url]&&previous[url]!==hash)throw Error('Spine upstream changed: '+url+'; inspect before updating source lock.');lock[url]=hash;
   let text=bytes.toString('utf8').replace(/\bnamespace Spine\b/g,'namespace Spine'+suffix).replace(/\busing Spine\b/g,'using Spine'+suffix).replace(/\bSpine\./g,'Spine'+suffix+'.').replace(/\bSharpJson\b/g,'Spine'+suffix+'SharpJson');
   const target=path.join(base,'Spine'+suffix,name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,text);
  });
  const license=await read(`https://raw.githubusercontent.com/EsotericSoftware/spine-runtimes/${version}/LICENSE`);fs.writeFileSync(path.join(base,'Spine'+suffix,'LICENSE.txt'),license);
  console.log('Installed isolated Spine '+version+' runtime: '+names.length+' C# files.');
 }
 fs.writeFileSync(lockPath,JSON.stringify(lock,null,2)+'\n');
})().catch(e=>{console.error(e);process.exitCode=1});
