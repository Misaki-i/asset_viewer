using System;
using Newtonsoft.Json.Linq;
using UnityEngine;
using UnityEngine.UIElements;
namespace AssetViewer.UnityApp {
    public sealed partial class AssetViewerApp {
        Rect safeArea;int viewportWidth,viewportHeight;string lastTerminal="",activeDownload="";ProgressBar downloadMeter;
        void UpdateViewport(){
            if(root==null)return;Rect safe=Screen.safeArea;
            if(viewportWidth==Screen.width&&viewportHeight==Screen.height&&safeArea==safe)return;
            viewportWidth=Screen.width;viewportHeight=Screen.height;safeArea=safe;
            var settings=GetComponent<UIDocument>().panelSettings;
            if(!Application.isEditor){float density=Screen.dpi>0?Mathf.Max(1,Screen.dpi/160f):3;settings.referenceResolution=new Vector2Int(Mathf.Clamp(Mathf.RoundToInt(Screen.width/density),360,1400),Mathf.Max(240,Mathf.RoundToInt(Screen.height/density)));}
            float scale=root.layout.width/Mathf.Max(1,Screen.width);float top=fullscreen?0:(Screen.height-safe.yMax)*scale,bottom=fullscreen?0:safe.y*scale,left=fullscreen?0:safe.x*scale,right=fullscreen?0:(Screen.width-safe.xMax)*scale;
            root.style.paddingTop=top;root.style.paddingBottom=bottom;root.style.paddingLeft=left;root.style.paddingRight=right;
            preview.style.top=top;preview.style.bottom=bottom;preview.style.left=left;preview.style.right=right;progress.style.top=top+8;sheet.style.paddingBottom=bottom+24;
        }
        void ShowDownload(JObject detail){
            bool running=(bool?)detail["running"]==true;string id=(string)detail["id"]??"",status=(string)detail["status"]??"idle";progress.style.display=running?DisplayStyle.Flex:DisplayStyle.None;
            downloadText.text=$"下载 {detail["processed"]}/{detail["total"]} · {detail["currentName"]}\n{detail["filesDone"]}/{detail["filesTotal"]} 文件 · {Bytes((long?)detail["bytes"]??0)}\n{detail["file"]}";
            if(downloadMeter!=null){downloadMeter.highValue=Mathf.Max(1,(float?)detail["total"]??1);downloadMeter.value=(float?)detail["processed"]??0;}
            if(running){activeDownload=id;return;}string terminal=id+"/"+status;if(status=="idle"||terminal==lastTerminal)return;lastTerminal=terminal;
            if(activeDownload==id&&id.Length>0){
                var failures=detail["failed"] as JArray;
                string message=(string)detail["message"];
                if(string.IsNullOrEmpty(message)){
                    if(failures?.Count>0)message=$"下载结束，失败 {failures.Count} 个模型。\n{failures[0]}";
                    else message=status=="stopped"?"下载已停止，已完成的缓存会保留。":"下载完成";
                }
                Toast(message,10);activeDownload="";
            }
            _=Guard(Refresh);
        }
    }
}
