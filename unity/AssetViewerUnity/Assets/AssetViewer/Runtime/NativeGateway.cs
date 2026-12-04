using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace AssetViewer.UnityApp {
    public sealed class NativeGateway : MonoBehaviour {
        public static NativeGateway Instance { get; private set; }
        public event Action<string,JObject> Event;
        readonly Dictionary<string,TaskCompletionSource<JObject>> pending=new Dictionary<string,TaskCompletionSource<JObject>>();
        int sequence;
        LocalLibrary local;
        void Awake(){Instance=this;gameObject.name="NativeGateway";DontDestroyOnLoad(gameObject);local=new LocalLibrary();}
        public async Task<JObject> Request(string route,string method="GET",JObject body=null){
#if UNITY_ANDROID && !UNITY_EDITOR
            string id=(++sequence).ToString();var completion=new TaskCompletionSource<JObject>();pending[id]=completion;
            try { using(var activity=Activity())activity.Call("request",id,route,method,body?.ToString(Newtonsoft.Json.Formatting.None)??""); }
            catch(Exception e){pending.Remove(id);throw new InvalidOperationException("Android 原生接口初始化失败",e);}
            var timeout=Task.Delay(TimeSpan.FromMinutes(20));
            if(await Task.WhenAny(completion.Task,timeout)!=completion.Task){pending.Remove(id);throw new TimeoutException("操作超时，请检查下载任务或重试");}
            return await completion.Task;
#else
            await Task.Yield();return local.Request(route,method,body??new JObject());
#endif
        }
        public void OnNativeReply(string message){
            var envelope=JObject.Parse(message);string id=(string)envelope["id"];
            if(!pending.TryGetValue(id,out var completion))return;pending.Remove(id);
            var reply=(JObject)envelope["reply"];var body=reply["body"] as JObject??new JObject();
            if((int?)reply["status"]>=400)completion.TrySetException(new InvalidOperationException((string)body["error"]??"本地操作失败"));else completion.TrySetResult(body);
        }
        public void OnNativeEvent(string message){var value=JObject.Parse(message);Event?.Invoke((string)value["name"],value["detail"] as JObject??new JObject());}
        public string ResolveAsset(string route){
#if UNITY_ANDROID && !UNITY_EDITOR
            using(var activity=Activity())return activity.Call<string>("resolveAsset",route);
#else
            return local.ResolveAsset(route);
#endif
        }
        public void Pick(bool directory){
#if UNITY_ANDROID && !UNITY_EDITOR
            using(var activity=Activity())activity.Call("pick",directory);
#elif UNITY_EDITOR
            string selected=directory?UnityEditor.EditorUtility.OpenFolderPanel("选择完整模型目录","",""):UnityEditor.EditorUtility.OpenFilePanel("选择 ZIP 或模型文件","","");
            if(string.IsNullOrEmpty(selected))return;
            try{Event?.Invoke("offline-import-start",new JObject());local.Import(selected);Event?.Invoke("offline-import-done",new JObject());}catch(Exception e){Event?.Invoke("offline-import-done",new JObject{{"error",e.Message}});}
#endif
        }
#if UNITY_EDITOR
        public void ImportEditorPath(string source){local.Import(source);Event?.Invoke("offline-import-done",new JObject());}
#endif
        public void SavePng(string name,byte[] bytes){
#if UNITY_ANDROID && !UNITY_EDITOR
            using(var activity=Activity())activity.Call("savePng",name,"data:image/png;base64,"+Convert.ToBase64String(bytes));
#elif UNITY_EDITOR
            string target=UnityEditor.EditorUtility.SaveFilePanel("保存截图","",name,"png");if(!string.IsNullOrEmpty(target))System.IO.File.WriteAllBytes(target,bytes);
#else
            System.IO.File.WriteAllBytes(System.IO.Path.Combine(Application.persistentDataPath,name),bytes);
#endif
        }
        public void Fullscreen(bool enabled){
#if UNITY_ANDROID && !UNITY_EDITOR
            using(var activity=Activity())activity.Call("setFullscreen",enabled);
#endif
            Screen.fullScreen=enabled;
        }
        public void Minimize(){
#if UNITY_ANDROID && !UNITY_EDITOR
            using(var activity=Activity())activity.Call("minimize");
#endif
        }
#if UNITY_ANDROID && !UNITY_EDITOR
        static AndroidJavaObject Activity(){using(var player=new AndroidJavaClass("com.unity3d.player.UnityPlayer"))return player.GetStatic<AndroidJavaObject>("currentActivity");}
#endif
        void OnDestroy(){foreach(var item in pending.Values)item.TrySetCanceled();pending.Clear();if(Instance==this)Instance=null;}
    }
}
