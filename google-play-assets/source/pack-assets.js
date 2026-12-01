const fs=require('node:fs'),path=require('node:path'),Zip=require('adm-zip');
const base=path.resolve(__dirname,'..'),output=path.join(base,'AssetViewer-GooglePlay-assets.zip');
const zip=new Zip();let count=0;
function add(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(file===output)continue;if(entry.isDirectory())add(file);else{zip.addFile(path.relative(base,file).replaceAll('\\','/'),fs.readFileSync(file));count++;}}}
add(base);zip.writeZip(output);console.log(count+' files archived to '+output);
