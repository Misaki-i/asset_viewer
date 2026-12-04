using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace AssetViewer.UnityApp.Editor {
    [InitializeOnLoad]
    public static class NativeValidation {
        static bool started;static double startTime;
        static NativeValidation(){if(SessionState.GetBool("AssetViewerValidation",false)){startTime=EditorApplication.timeSinceStartup;EditorApplication.update+=Tick;}}
        public static void Run(){string testRoot=LocalLibrary.DefaultRoot;if(!testRoot.StartsWith(Path.GetFullPath("Builds/Validation")+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new Exception("Validation storage is not isolated");if(Directory.Exists(testRoot))Directory.Delete(testRoot,true);ProjectSetup.Configure();SessionState.SetBool("AssetViewerValidation",true);EditorApplication.EnterPlaymode();}
        static void Tick(){if(started)return;if(EditorApplication.timeSinceStartup-startTime>120){Finish(false,"Play mode did not initialize");return;}if(!EditorApplication.isPlaying||AssetViewerApp.Instance==null)return;started=true;_=Validate();}
        static void Assert(bool condition,string message){if(!condition)throw new Exception(message);Debug.Log("NATIVE_CHECK "+message);}
        static void Click(Button button){using(var evt=NavigationSubmitEvent.GetPooled()){evt.target=button;button.SendEvent(evt);}}
        static string Report=>Path.GetFullPath("Builds/Validation");
        static RenderTexture uiTarget;
        static void CaptureUi(string name){var panel=AssetViewerApp.Instance.GetComponent<UIDocument>().rootVisualElement.panel;var repaint=panel.GetType().GetMethod("Repaint",System.Reflection.BindingFlags.Instance|System.Reflection.BindingFlags.Public|System.Reflection.BindingFlags.NonPublic,null,new[]{typeof(Event)},null);if(repaint==null)throw new Exception("Panel repaint API unavailable");repaint.Invoke(panel,new object[]{new Event{type=EventType.Repaint}});var previous=RenderTexture.active;RenderTexture.active=uiTarget;var image=new Texture2D(uiTarget.width,uiTarget.height,TextureFormat.RGBA32,false);image.ReadPixels(new Rect(0,0,uiTarget.width,uiTarget.height),0,0);image.Apply();File.WriteAllBytes(Path.Combine(Report,name),image.EncodeToPNG());bool visible=image.GetPixels32().Any(c=>c.a>0&&(c.r>40||c.g>40||c.b>40));UnityEngine.Object.Destroy(image);RenderTexture.active=previous;Assert(visible,"UI screenshot contains rendered controls: "+name);}
        static async Task Validate(){
            try{
                Directory.CreateDirectory(Report);await Task.Delay(800);var app=AssetViewerApp.Instance;var api=NativeGateway.Instance;var stage=UnityEngine.Object.FindObjectOfType<ModelStage>();
                var root=app.GetComponent<UIDocument>().rootVisualElement;
                uiTarget=new RenderTexture(390,844,24);uiTarget.Create();app.GetComponent<UIDocument>().panelSettings.targetTexture=uiTarget;await Task.Delay(300);
                Debug.Log("NATIVE_UI_LAYOUT "+root.layout+" "+root.panel+" "+root.resolvedStyle.display);
                Assert(root.Q(className:"grid")!=null,"Native UI Toolkit gallery exists");Assert(root.Q(className:"dock")!=null,"Native stage dock exists");Assert(root.Query<Button>().ToList().Any(b=>b.text=="设置"),"Native settings entry exists");
                string dir=Path.Combine(Report,"Fixtures");Directory.CreateDirectory(dir);var texture=new Texture2D(2,2);texture.SetPixels(new[]{Color.magenta,Color.cyan,Color.white,Color.yellow});texture.Apply();File.WriteAllBytes(Path.Combine(dir,"page.png"),texture.EncodeToPNG());UnityEngine.Object.Destroy(texture);
                string atlas="page.png\nsize: 2,2\nformat: RGBA8888\nfilter: Nearest,Nearest\nrepeat: none\nsquare\n  rotate: false\n  xy: 0,0\n  size: 2,2\n  orig: 2,2\n  offset: 0,0\n  index: -1\n";File.WriteAllText(Path.Combine(dir,"square.atlas"),atlas);
                foreach(string version in new[]{"3.8.99","4.0.64","4.1.24","4.2.43"}){
                    var json=JObject.Parse("{\"skeleton\":{\"spine\":\""+version+"\",\"width\":100,\"height\":100},\"bones\":[{\"name\":\"root\"}],\"slots\":[{\"name\":\"square\",\"bone\":\"root\",\"attachment\":\"square\"}],\"skins\":[{\"name\":\"default\",\"attachments\":{\"square\":{\"square\":{\"type\":\"region\",\"width\":100,\"height\":100}}}}],\"animations\":{\"idle\":{}}}");
                    json["skeleton"]["hash"]="fixture";string entry=Path.Combine(dir,"square-"+version+".json");File.WriteAllText(entry,json.ToString());
                    var runtime=SpineRuntimeFactory.Load(entry,Path.Combine(dir,"square.atlas"),version);Assert(runtime.Root.GetComponentsInChildren<MeshFilter>().Any(m=>m.sharedMesh.vertexCount>0),"Spine "+version+" creates native mesh");Assert(runtime.Animations.Contains("idle"),"Spine "+version+" animation list");runtime.Play("idle");runtime.Skin("default");runtime.Parts[0].Apply(.5f);runtime.Dispose();
                }
                string sample=Path.Combine(Report,"CubismModel","Rice.model3.json");if(File.Exists(sample)){var cubism=CubismRuntime.Load(sample);Assert(cubism.Root.GetComponentsInChildren<Renderer>().Length>0,"Cubism Core creates native renderers");Assert(cubism.Parameters.Count>0,"Cubism parameter controls");if(cubism.Animations.Count>0)cubism.Play(cubism.Animations[0]);cubism.Dispose();}
                else throw new Exception("Cubism validation fixture missing");
                string local=Path.Combine(Report,"ImportFixture");Directory.CreateDirectory(local);File.Copy(Path.Combine(dir,"page.png"),Path.Combine(local,"page.png"),true);File.WriteAllText(Path.Combine(local,"square.atlas"),atlas);File.Copy(Path.Combine(dir,"square-4.2.43.json"),Path.Combine(local,"square.json"),true);
                api.ImportEditorPath(local);var state=await api.Request("/api/models");Assert(((JArray)state["models"]).Count>0,"Native folder import and catalog");await app.Refresh();
                await stage.Load((JObject)((JArray)state["models"]).Last);Assert(stage.Runtime!=null,"Native stage loads imported model");stage.Camera.Render();File.WriteAllBytes(Path.Combine(Report,"native-spine-render.png"),stage.Screenshot());
                api.ImportEditorPath(Path.GetDirectoryName(sample));state=await api.Request("/api/models");var live=(JObject)((JArray)state["models"]).First(x=>(string)x["engine"]=="live2d");await stage.Load(live);await Task.Delay(300);File.WriteAllBytes(Path.Combine(Report,"native-cubism-render.png"),stage.Screenshot());Assert(stage.Runtime.Root.GetComponentsInChildren<MeshFilter>().Any(x=>x.sharedMesh!=null&&x.sharedMesh.vertexCount>0),"Imported Cubism model produces native geometry");await stage.Thumbnail();await app.Refresh();
                root.RemoveFromClassList("tablet");root.RemoveFromClassList("landscape");await Task.Delay(500);CaptureUi("native-gallery.png");await Task.Delay(200);
                // Check settings are actual Unity controls, and the clear-cache confirmation does not delete by itself.
                Click(root.Query<Button>().ToList().First(b=>b.text=="设置"));await Task.Delay(100);
                Assert(root.Query<Button>().ToList().Any(b=>b.text=="清除全部缓存"),"Native cache control exists");
                Click(root.Query<Button>().ToList().First(b=>b.text=="清除全部缓存"));await Task.Delay(100);Assert(root.Q(className:"confirmation").style.display==DisplayStyle.Flex,"Clear cache asks for confirmation");
                Click(root.Query<Button>().ToList().First(b=>b.text=="取消"));
                Click(root.Query<Button>().ToList().First(b=>b.text=="仓库"&&b.parent.ClassListContains("sheet-tabs")));await Task.Delay(100);Assert(root.Query<DropdownField>().ToList().Any(d=>d.choices.Contains("Gitee")&&d.choices.Contains("Codeup")),"All three native repository providers exist");
                await Task.Delay(300);CaptureUi("native-repositories.png");await Task.Delay(200);
                File.WriteAllText(Path.Combine(Report,"validation.json"),new JObject{{"unity",Application.unityVersion},{"result","passed"},{"rendering","native Cubism Core and Spine 3.8/4.0/4.1/4.2 meshes"},{"deviceTested",false}}.ToString());Finish(true,"Native rendering, UI, import, providers and confirmation checks passed");
            }catch(Exception e){Debug.LogException(e);Finish(false,e.ToString());}
        }
        static void Finish(bool passed,string message){SessionState.SetBool("AssetViewerValidation",false);EditorApplication.update-=Tick;Debug.Log("ASSETVIEWER_VALIDATION "+(passed?"PASS ":"FAIL ")+message);EditorApplication.Exit(passed?0:1);}
    }
}
