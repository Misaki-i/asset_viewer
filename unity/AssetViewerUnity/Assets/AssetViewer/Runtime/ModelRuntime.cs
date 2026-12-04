using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace AssetViewer.UnityApp {
    public sealed class ModelControl {public string Id,Name;public float Min,Max,Default,Value;public Action<float> Apply;}
    public interface IModelRuntime {
        GameObject Root {get;}
        IList<string> Animations {get;}
        IList<string> Expressions {get;}
        IList<string> Skins {get;}
        IList<ModelControl> Parameters {get;}
        IList<ModelControl> Parts {get;}
        float Duration {get;}
        float Position {get;set;}
        float Speed {get;set;}
        bool Playing {get;set;}
        bool Loop {get;set;}
        bool DebugDraw {get;set;}
        bool Premultiplied {get;set;}
        void Play(string name);
        void Expression(string name);
        void Skin(string name);
        void Look(Vector2 point);
        void Tap(Vector2 world);
        void Dispose();
    }
    public abstract class RuntimeBase : MonoBehaviour,IModelRuntime {
        public GameObject Root=>gameObject;
        public IList<string> Animations {get;}=new List<string>();
        public IList<string> Expressions {get;}=new List<string>();
        public IList<string> Skins {get;}=new List<string>();
        public IList<ModelControl> Parameters {get;}=new List<ModelControl>();
        public IList<ModelControl> Parts {get;}=new List<ModelControl>();
        public virtual float Duration=>0;
        public virtual float Position{get;set;}
        public virtual float Speed{get;set;}=1;
        public virtual bool Playing{get;set;}=true;
        public bool Loop{get;set;}=true;
        public bool DebugDraw{get;set;}
        public virtual bool Premultiplied{get;set;}
        public abstract void Play(string name);
        public virtual void Expression(string name){}
        public virtual void Skin(string name){}
        public virtual void Look(Vector2 point){}
        public virtual void Tap(Vector2 world){}
        public virtual void Dispose(){Destroy(gameObject);}
    }
    public sealed class ModelStage : MonoBehaviour {
        public IModelRuntime Runtime {get;private set;}
        public JObject Model {get;private set;}
        public Camera Camera {get;private set;}
        public RenderTexture Target {get;private set;}
        public event Action Changed;
        public bool Follow=true,Breath=true,Blink=true;
        Vector3 fittedPosition;float fittedSize=2;
        void Awake(){var cameraObject=new GameObject("Model Camera");Camera=cameraObject.AddComponent<Camera>();Camera.orthographic=true;Camera.clearFlags=CameraClearFlags.SolidColor;Camera.backgroundColor=Color.clear;Camera.cullingMask=1<<28;Camera.nearClipPlane=.01f;Camera.farClipPlane=1000;Camera.transform.position=new Vector3(0,0,-100);Resize(780,1440);}
        public void Resize(int width,int height){width=Mathf.Clamp(width,64,2048);height=Mathf.Clamp(height,64,2048);if(Target!=null&&Target.width==width&&Target.height==height)return;if(Target!=null){Target.Release();Destroy(Target);}Target=new RenderTexture(width,height,24,RenderTextureFormat.ARGB32){antiAliasing=2,name="Native Model Preview"};Target.Create();Camera.targetTexture=Target;Changed?.Invoke();}
        public async Task Load(JObject model){
            Unload();Model=(JObject)model.DeepClone();
            if((string)Model["source"]=="github"){var result=await NativeGateway.Instance.Request("/api/models/"+(string)Model["id"]+"/prefetch","POST");Model=(JObject)result["model"];}
            string entry=NativeGateway.Instance.ResolveAsset((string)Model["entryUrl"]);
            string packageRoot=entry;foreach(string segment in ((string)Model["relPath"]??Path.GetFileName(entry)).Split('/'))packageRoot=Path.GetDirectoryName(packageRoot);
            if((string)Model["engine"]=="live2d"){
                if(entry.EndsWith(".model.json",StringComparison.OrdinalIgnoreCase))throw new NotSupportedException("Cubism 2.1 .moc 需要旧版 Unity SDK。官方已停止新下载；当前原生工程支持现代 .moc3，不能用 Web 渲染器代替。");
                Runtime=CubismRuntime.Load(entry,packageRoot);
            }else{
                string atlas=NativeGateway.Instance.ResolveAsset((string)Model["atlasUrl"]);string version=SpineVersion(entry);
                Runtime=SpineRuntimeFactory.Load(entry,atlas,version,packageRoot);
            }
            SetLayer(Runtime.Root,28);Fit();if(Runtime.Animations.Count>0)Runtime.Play(Runtime.Animations[0]);Changed?.Invoke();
        }
        public static string SpineVersion(string entry){if(entry.EndsWith(".json",StringComparison.OrdinalIgnoreCase))return (string)JObject.Parse(File.ReadAllText(entry))["skeleton"]?["spine"]??"4.2";using(var input=File.OpenRead(entry))return Spine42.SkeletonBinary.GetVersionString(input);}
        static string ReadSpineString(Stream stream){int size=0,shift=0,b;do{b=stream.ReadByte();if(b<0||shift>28)throw new IOException("Spine 二进制头无效");size|=(b&127)<<shift;shift+=7;}while((b&128)!=0);if(size<=1)return "";size--;if(size>4096)throw new IOException("Spine 二进制版本信息过长");byte[] data=new byte[size];int count=0,n;while(count<size&&(n=stream.Read(data,count,size-count))>0)count+=n;if(count!=size)throw new IOException("Spine 二进制不完整");return System.Text.Encoding.UTF8.GetString(data);}
        static void SetLayer(GameObject root,int layer){root.layer=layer;foreach(Transform child in root.transform)SetLayer(child.gameObject,layer);}
        public void Fit(){if(Runtime==null)return;var renderers=Runtime.Root.GetComponentsInChildren<Renderer>();if(renderers.Length==0)return;Bounds bounds=renderers[0].bounds;foreach(var r in renderers)bounds.Encapsulate(r.bounds);Camera.transform.position=fittedPosition=new Vector3(bounds.center.x,bounds.center.y,-100);Camera.orthographicSize=fittedSize=Mathf.Max(.01f,Mathf.Max(bounds.size.y/2,bounds.size.x/(2*Camera.aspect))*1.12f);}
        public void ResetView(){Camera.transform.position=fittedPosition;Camera.orthographicSize=fittedSize;}
        public void Pan(Vector2 delta,Vector2 viewport){float factor=Camera.orthographicSize*2/Mathf.Max(1,viewport.y);Camera.transform.position-=new Vector3(delta.x*factor,-delta.y*factor,0);}
        public void Zoom(float scale){Camera.orthographicSize=Mathf.Clamp(Camera.orthographicSize/scale,fittedSize*.1f,fittedSize*8);}
        public void Tap(Vector2 normalized){if(Runtime!=null)Runtime.Tap(Camera.ViewportToWorldPoint(new Vector3((normalized.x+1)*.5f,(normalized.y+1)*.5f,100)));}
        public byte[] Screenshot(int width=0,int height=0){var previous=RenderTexture.active;Camera.Render();RenderTexture.active=Target;var image=new Texture2D(Target.width,Target.height,TextureFormat.RGBA32,false);image.ReadPixels(new Rect(0,0,Target.width,Target.height),0,0);image.Apply();byte[] png=image.EncodeToPNG();Destroy(image);RenderTexture.active=previous;return png;}
        public async Task Thumbnail(){if(Model==null)return;byte[] png=Screenshot();var tex=new Texture2D(Target.width,Target.height,TextureFormat.RGBA32,false);tex.LoadImage(png);var small=new RenderTexture(160,160,0);Graphics.Blit(tex,small);var prev=RenderTexture.active;RenderTexture.active=small;var output=new Texture2D(160,160,TextureFormat.RGBA32,false);output.ReadPixels(new Rect(0,0,160,160),0,0);output.Apply();RenderTexture.active=prev;await NativeGateway.Instance.Request("/api/models/"+(string)Model["id"]+"/thumbnail","POST",new JObject{{"dataUrl","data:image/png;base64,"+Convert.ToBase64String(output.EncodeToPNG())}});Destroy(tex);Destroy(output);small.Release();Destroy(small);}
        public void Unload(){if(Runtime!=null){if(!(Runtime is UnityEngine.Object obj)||obj!=null)Runtime.Dispose();Runtime=null;}Model=null;Changed?.Invoke();}
        void OnDestroy(){Unload();if(Target!=null){Target.Release();Destroy(Target);}if(Camera!=null)Destroy(Camera.gameObject);}
    }
}
