using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace AssetViewer.UnityApp {
    // Editor/desktop native library. Android uses the existing transactional Java library.
    public sealed class LocalLibrary {
        public static string DefaultRoot=>Application.isEditor&&Environment.GetCommandLineArgs().Any(x=>x.EndsWith(".NativeValidation.Run",StringComparison.Ordinal))?Path.GetFullPath(Path.Combine(Application.dataPath,"../Builds/Validation/Library")):Path.Combine(Application.persistentDataPath,"UnityLibrary");
        readonly string root=DefaultRoot;
        JObject state;
        public LocalLibrary(){Directory.CreateDirectory(root);string p=Path.Combine(root,"catalog.json");state=File.Exists(p)?JObject.Parse(File.ReadAllText(p)):new JObject{{"models",new JArray()},{"favorites",new JArray()},{"hidden",new JArray()},{"githubRepos",new JArray()}};}
        void Save(){string p=Path.Combine(root,"catalog.json"),temp=p+".tmp";File.WriteAllText(temp,state.ToString());if(File.Exists(p))File.Delete(p);File.Move(temp,p);}
        JObject Snapshot(){var result=(JObject)state.DeepClone();var hidden=new HashSet<string>(((JArray)state["hidden"]).Values<string>());result["models"]=new JArray(((JArray)state["models"]).Where(m=>!hidden.Contains((string)m["id"])));result["hiddenCount"]=hidden.Count;return result;}
        public static string Within(string parent,string relative){if(string.IsNullOrEmpty(relative)||Path.IsPathRooted(relative)||relative.Contains(":")||relative.Contains("\\"))throw new IOException("文件路径无效");string target=Path.GetFullPath(Path.Combine(parent,relative));if(!target.StartsWith(Path.GetFullPath(parent)+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new IOException("文件路径越界");return target;}
        public string ResolveAsset(string route){string clean=route.Split('?')[0];if(!clean.StartsWith("/unity-local/"))throw new IOException("未知本地资源");return Within(root,Uri.UnescapeDataString(clean.Substring(13)));}
        static IEnumerable<string> Walk(string dir,int depth=0){if(depth>32)throw new IOException("目录层级超过 32 层");foreach(string file in Directory.GetFiles(dir))if((File.GetAttributes(file)&FileAttributes.ReparsePoint)==0)yield return file;foreach(string child in Directory.GetDirectories(dir))if((File.GetAttributes(child)&FileAttributes.ReparsePoint)==0)foreach(string f in Walk(child,depth+1))yield return f;}
        public void Import(string selected){
            string pack=Guid.NewGuid().ToString("N"),staging=Path.Combine(root,"staging-"+pack),destination=Path.Combine(root,pack);Directory.CreateDirectory(staging);long total=0;int count=0;
            Action<string,Stream> copy=(name,input)=>{if(++count>50000)throw new IOException("超过 50000 个文件");string output=Within(staging,name);Directory.CreateDirectory(Path.GetDirectoryName(output));long bytes=0;using(var stream=new FileStream(output,FileMode.CreateNew)){byte[] buffer=new byte[65536];int n;while((n=input.Read(buffer,0,buffer.Length))>0){bytes+=n;total+=n;if(bytes>1024L*1024*1024||total>8L*1024*1024*1024)throw new IOException("超过导入容量限制");stream.Write(buffer,0,n);}}};
            try{
                if(Directory.Exists(selected)){foreach(string p in Walk(selected)){using(var input=File.OpenRead(p))copy(p.Substring(selected.TrimEnd(Path.DirectorySeparatorChar).Length+1).Replace('\\','/'),input);}}
                else if(selected.EndsWith(".zip",StringComparison.OrdinalIgnoreCase)){using(var zip=ZipFile.OpenRead(selected)){if(zip.Entries.Count>100000)throw new IOException("目录项过多");foreach(var entry in zip.Entries){if(entry.FullName.EndsWith("/"))continue;using(var input=entry.Open())copy(entry.FullName,input);}}}
                else{using(var input=File.OpenRead(selected))copy(Path.GetFileName(selected),input);}
                var files=Walk(staging).ToArray();var models=new JArray();
                foreach(string file in files){bool live=file.EndsWith(".model3.json",StringComparison.OrdinalIgnoreCase)||file.EndsWith(".model.json",StringComparison.OrdinalIgnoreCase);string atlas="";bool spine=file.EndsWith(".atlas",StringComparison.OrdinalIgnoreCase)||file.EndsWith(".atlas.txt",StringComparison.OrdinalIgnoreCase);string entry=file;
                    if(!live&&!spine)continue;
                    if(spine){atlas=file;string dir=Path.GetDirectoryName(file),stem=Path.GetFileName(file).Replace(".atlas.txt","").Replace(".atlas","");var candidates=files.Where(p=>Path.GetDirectoryName(p)==dir&&(p.EndsWith(".skel")||p.EndsWith(".skel.bytes")||p.EndsWith(".json")&&!p.Contains(".model")&&!p.Contains(".motion"))).ToArray();entry=candidates.FirstOrDefault(p=>Path.GetFileNameWithoutExtension(p)==stem)??(candidates.Length==1?candidates[0]:null);if(entry==null)continue;}
                    string rel=entry.Substring(staging.Length+1).Replace('\\','/');if(live){var json=JObject.Parse(File.ReadAllText(entry));var refs=json["FileReferences"]??json;string moc=(string)(refs["Moc"]??refs["model"]);if(string.IsNullOrEmpty(moc)||!File.Exists(Within(staging,((Path.GetDirectoryName(rel)??"").Length>0?Path.GetDirectoryName(rel).Replace('\\','/')+"/":"")+moc)))continue;}
                    var model=new JObject{{"id",Guid.NewGuid().ToString("N")},{"name",Path.GetFileNameWithoutExtension(entry).Replace(".model3","").Replace(".model","")},{"engine",live?"live2d":"spine"},{"source","local"},{"rootKey",pack},{"rootLabel","Unity 离线库"},{"relPath",rel},{"relDir",(Path.GetDirectoryName(rel)??"").Replace('\\','/')},{"entryUrl","/unity-local/"+pack+"/"+rel},{"format",live?"Live2D":"Spine"},{"deletable",true}};
                    if(spine)model["atlasUrl"]="/unity-local/"+pack+"/"+atlas.Substring(staging.Length+1).Replace('\\','/');models.Add(model);
                }
                if(models.Count==0)throw new IOException("未找到完整 Live2D / Spine 模型");Directory.Move(staging,destination);foreach(var m in models)((JArray)state["models"]).Add(m);Save();
            }finally{if(Directory.Exists(staging))Directory.Delete(staging,true);}
        }
        public JObject Request(string route,string method,JObject body){
            string[] parts=route.Split('?')[0].Split('/');var models=(JArray)state["models"];
            if(route=="/api/models"||route=="/api/rescan")return Snapshot();
            if(route=="/api/favorites"){var favorites=(JArray)state["favorites"];var match=favorites.FirstOrDefault(x=>(string)x==(string)body["id"]);if(match==null)favorites.Add((string)body["id"]);else match.Remove();Save();return new JObject{{"favorites",favorites.DeepClone()}};}
            if(route=="/api/models/restore-hidden"){state["hidden"]=new JArray();Save();return Snapshot();}
            if(route=="/api/models/remove-batch"){var ids=new HashSet<string>(((JArray)body["modelIds"]).Values<string>());foreach(string id in ids)if(!((JArray)state["hidden"]).Values<string>().Contains(id))((JArray)state["hidden"]).Add(id);if((bool?)body["deleteFiles"]==true){foreach(string pack in models.Where(m=>ids.Contains((string)m["id"])).Select(m=>(string)m["rootKey"]).Distinct().ToArray()){var group=models.Where(m=>(string)m["rootKey"]==pack).ToArray();if(group.All(m=>((JArray)state["hidden"]).Values<string>().Contains((string)m["id"]))){Directory.Delete(Within(root,pack),true);foreach(var m in group)m.Remove();}}}Save();return Snapshot();}
            if(route=="/api/cache/clear-all"){foreach(var m in models)((JObject)m).Remove("thumbUrl");string thumbs=Path.Combine(root,"thumbs");if(Directory.Exists(thumbs))Directory.Delete(thumbs,true);Save();return Snapshot();}
            if(route=="/api/github/download/status")return new JObject{{"running",false}};
            if(route=="/api/github/repos"&&method=="GET")return new JObject{{"repos",new JArray()}};
            if(parts.Length>=5&&parts[2]=="models"){
                var model=(JObject)models.First(m=>(string)m["id"]==parts[3]);
                if(parts[4]=="prefetch")return new JObject{{"model",model.DeepClone()}};
                if(parts[4]=="thumbnail"){string dir=Path.Combine(root,"thumbs");Directory.CreateDirectory(dir);string file=parts[3]+".png";File.WriteAllBytes(Path.Combine(dir,file),Convert.FromBase64String(((string)body["dataUrl"]).Split(',')[1]));model["thumbUrl"]="/unity-local/thumbs/"+file;Save();return new JObject{{"thumbUrl",model["thumbUrl"]}};}
                if(parts[4]=="files"){string pack=(string)model["rootKey"],dir=Within(root,pack);return new JObject{{"files",new JArray(Walk(dir).Select(p=>new JObject{{"name",Path.GetFileName(p)},{"size",new FileInfo(p).Length},{"relPath",p.Substring(dir.Length+1).Replace('\\','/')},{"url","/unity-local/"+pack+"/"+p.Substring(dir.Length+1).Replace('\\','/')}}))}};}
            }
            throw new NotSupportedException("仓库联网、系统文件选择和后台服务请在 Android 构建中验证；Editor 可导入本机目录 / ZIP 预览。");
        }
    }
}
