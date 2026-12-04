using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine.UIElements;
namespace AssetViewer.UnityApp {
    public sealed partial class AssetViewerApp {
        string FolderPath(JObject model)=>((string)model["rootLabel"]??"本地")+"/"+((string)model["relDir"]??"");
        void RenderFolders(JObject[] items,HashSet<string> favorites){
            if(folder.Length>0)Button("返回上级",()=>{int slash=folder.LastIndexOf('/');folder=slash<0?"":folder.Substring(0,slash);RenderGallery();},grid);
            string prefix=folder.Length==0?"":folder+"/";
            var relevant=items.Where(m=>folder.Length==0||FolderPath(m)==folder||FolderPath(m).StartsWith(prefix,StringComparison.Ordinal)).ToArray();
            var branches=relevant.Select(FolderPath).Where(p=>p!=folder).Select(p=>p.Substring(prefix.Length).Split('/')[0]).Where(p=>p.Length>0).Distinct().OrderBy(p=>p).ToArray();
            foreach(string branch in branches){string destination=prefix+branch;var group=Group(branch,grid);group.style.width=Length.Percent(97);int count=relevant.Count(m=>FolderPath(m)==destination||FolderPath(m).StartsWith(destination+"/",StringComparison.Ordinal));Text(count+" 个模型","body-text",group);Button("打开文件夹",()=>{folder=destination;RenderGallery();},group,"primary");}
            foreach(var model in relevant.Where(m=>FolderPath(m)==folder||FolderPath(m).TrimEnd('/')==folder))ModelCard(model,grid,favorites);
            if(folder.Length>0&&relevant.Length>0){var actions=Group("文件夹操作",grid);actions.style.width=Length.Percent(97);var remote=relevant.Where(m=>(string)m["source"]=="github").ToArray();
                if(remote.Length>0)AsyncButton("清理此文件夹远程缓存",async()=>{if(!await Confirm("清除该文件夹中远程模型的缓存？导入文件会保留。"))return;stage.Unload();await api.Request("/api/models/clear-cache-batch","POST",new JObject{{"modelIds",new JArray(remote.Select(m=>(string)m["id"]))}});await Refresh();},actions);
                var local=relevant.Where(m=>(string)m["source"]!="github").ToArray();
                if(local.Length>0){AsyncButton("隐藏此文件夹的本地模型",async()=>{if(!await Confirm("隐藏此文件夹中的本地模型？文件会保留，可在设置中恢复。"))return;await api.Request("/api/models/remove-batch","POST",new JObject{{"modelIds",new JArray(local.Select(m=>(string)m["id"]))},{"deleteFiles",false}});await Refresh();},actions);AsyncButton("永久删除此文件夹的本地模型",async()=>{if(!await Confirm("永久删除这些模型？若导入包仍有其他可见模型，共享文件会保留。"))return;stage.Unload();await api.Request("/api/models/remove-batch","POST",new JObject{{"modelIds",new JArray(local.Select(m=>(string)m["id"]))},{"deleteFiles",true}});folder="";await Refresh();},actions,"danger");}
            }
        }
    }
}
