const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const base=path.resolve(__dirname,'..');
const assets=[];
function check(file,width,height,color,max){
  const data=fs.readFileSync(path.join(base,file));
  if(data.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw new Error(file+': invalid PNG');
  if(data.readUInt32BE(16)!==width || data.readUInt32BE(20)!==height || data[24]!==8 || data[25]!==color)throw new Error(file+': unexpected size or PNG color encoding');
  if(data.length>max)throw new Error(file+': too large');
  assets.push({file,width,height,format:color===6?'PNG RGBA 32-bit':'PNG RGB 24-bit',bytes:data.length,sha256:crypto.createHash('sha256').update(data).digest('hex')});
}
check('icon/icon-512.png',512,512,6,1024*1024);
check('icon/master-1024.png',1024,1024,6,8*1024*1024);
for(const lang of ['zh-CN','en-US']){
  check('feature-graphic/'+lang+'-1024x500.png',1024,500,2,8*1024*1024);
  for(const [i,scene] of ['gallery','preview','motions','tools','github'].entries()){
    check('screenshots/'+lang+'/0'+(i+1)+'-'+scene+'.png',1080,1920,2,8*1024*1024);
    check('screenshots/raw/'+lang+'-0'+(i+1)+'-'+scene+'.png',1080,1920,2,8*1024*1024);
  }
  const listing=JSON.parse(fs.readFileSync(path.join(base,'listing',lang+'.json'),'utf8'));
  for(const [field,max] of [['title',30],['shortDescription',80],['fullDescription',4000],['releaseNotes',500]]){
    const n=Array.from(listing[field]).length;if(n>max)throw new Error(lang+' '+field+': '+n+' exceeds '+max);console.log(lang+' '+field+': '+n+'/'+max);
  }
  if(listing.screenshotAltText.length!==5)throw new Error('Missing screenshot alt text');
  for(const [name,field] of [['title','title'],['short-description','shortDescription'],['full-description','fullDescription'],['release-notes','releaseNotes']])fs.writeFileSync(path.join(base,'listing',lang+'-'+name+'.txt'),listing[field]+'\n');
}
check('preview/contact-sheet.png',1600,770,2,8*1024*1024);
for(const name of ['01-clay-toy','02-holographic-glass','03-anime-enamel','04-titanium-mesh','05-paper-sculpture'])check('icon-concepts/'+name+'.png',1254,1254,2,8*1024*1024);
check('icon-concepts/comparison.png',1840,840,2,8*1024*1024);
for(const file of ['privacy-policy/index.html','privacy-policy/zh-CN.html','privacy-policy/support.html','release/demo-import.zip'])if(!fs.existsSync(path.join(base,file)))throw new Error('Missing '+file);
const demo=new (require('adm-zip'))(path.join(base,'release/demo-import.zip'));
if(!demo.test() || demo.getEntries().map(e=>e.entryName).sort().join(',')!=='cat.atlas,cat.json,cat.png')throw new Error('Invalid demo import ZIP');
const manifest={preparedDate:'2026-12-01',applicationId:'com.assetviewer.android',artworkChecksPassed:true,submissionReady:false,blockers:['Production AAB and upload signing are not configured in this asset task.','Real developer identity, working support email and hosted privacy URL are required.','In-app privacy access, runtime licensing, declarations and release-device testing remain to be completed.'],captureMethod:'Actual shipped Android web UI and Spine renderer in local Chromium, with a simulated native storage bridge and self-created imported demo content. Not physical-device screenshots.',assets};
fs.writeFileSync(path.join(base,'asset-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
console.log(assets.length+' PNG files validated. Artwork checks passed; submission blockers remain listed in asset-manifest.json.');
