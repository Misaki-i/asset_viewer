using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Live2D.Cubism.Core;
using Live2D.Cubism.Framework;
using Live2D.Cubism.Framework.Json;
using Newtonsoft.Json.Linq;
using UnityEngine;
using UnityEngine.Networking;

namespace AssetViewer.UnityApp {
    [DefaultExecutionOrder(-10000)]
    public sealed class CubismRuntime : RuntimeBase {
        CubismModel model;JObject json;string directory,packageRoot;AnimationClip current;float time;
        readonly Dictionary<string,JObject> motions=new Dictionary<string,JObject>(),expressions=new Dictionary<string,JObject>();
        readonly Dictionary<string,AnimationClip> clips=new Dictionary<string,AnimationClip>();
        readonly Dictionary<string,float> overrides=new Dictionary<string,float>();
        readonly List<UnityEngine.Object> owned=new List<UnityEngine.Object>();
        JObject expression;ModelStage stage;AudioSource audioSource;Vector2 look;Material debugMaterial;
        public override float Duration=>current==null?0:current.length;
        public override float Position{get=>time;set{time=Mathf.Clamp(value,0,Duration);Sample();}}
        public static CubismRuntime Load(string path,string packageRoot=null){
            string directory=Path.GetDirectoryName(Path.GetFullPath(path));packageRoot=Path.GetFullPath(packageRoot??directory);var owned=new List<UnityEngine.Object>();
            object Read(Type type,string asset){string target=Path.GetFullPath(asset);if(!target.StartsWith(packageRoot+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new IOException("模型资源引用越过导入包边界");
                if(type==typeof(byte[]))return File.ReadAllBytes(target);if(type==typeof(string))return File.ReadAllText(target);
                if(type==typeof(Texture2D)){var texture=new Texture2D(2,2,TextureFormat.RGBA32,false){name=Path.GetFileName(target),wrapMode=TextureWrapMode.Clamp};if(!texture.LoadImage(File.ReadAllBytes(target)))throw new IOException("贴图解码失败");owned.Add(texture);return texture;}
                return null;
            }
            CubismModel instance=null;
            try{var data=CubismModel3Json.LoadAtPath(path,Read);instance=data.ToModel();if(instance==null)throw new IOException("Cubism Core 无法创建模型");
                var animator=instance.GetComponent<Animator>();if(animator!=null)animator.enabled=false;
                var runtime=instance.gameObject.AddComponent<CubismRuntime>();runtime.model=instance;runtime.directory=directory;runtime.packageRoot=packageRoot;runtime.json=JObject.Parse(File.ReadAllText(path));runtime.owned.AddRange(owned);runtime.stage=FindObjectOfType<ModelStage>();runtime.audioSource=instance.gameObject.AddComponent<AudioSource>();runtime.audioSource.playOnAwake=false;
                var refs=runtime.json["FileReferences"];
                if(refs?["Motions"] is JObject groups)foreach(var group in groups.Properties()){int i=0;foreach(JObject motion in group.Value){string name=group.Name+" / "+(++i);runtime.Animations.Add(name);runtime.motions[name]=motion;}}
                if(refs?["Expressions"] is JArray expressionList)foreach(JObject exp in expressionList){string name=(string)exp["Name"]??Path.GetFileName((string)exp["File"]);runtime.Expressions.Add(name);runtime.expressions[name]=exp;}
                foreach(var p in instance.Parameters){var parameter=p;runtime.Parameters.Add(new ModelControl{Id=p.Id,Name=p.Id,Min=p.MinimumValue,Max=p.MaximumValue,Default=p.DefaultValue,Value=p.Value,Apply=value=>{runtime.overrides[parameter.Id]=value;parameter.Value=value;}});}
                foreach(var p in instance.Parts){var part=p;runtime.Parts.Add(new ModelControl{Id=p.Id,Name=p.Id,Min=0,Max=1,Default=1,Value=p.Opacity,Apply=value=>part.Opacity=value});}
                instance.ForceUpdateNow();return runtime;
            }catch{if(instance!=null)Destroy(instance.gameObject);foreach(var item in owned)Destroy(item);throw;}
        }
        public override void Play(string name){if(!motions.TryGetValue(name,out var motion))return;if(!clips.TryGetValue(name,out current)){string path=Reference((string)motion["File"]);current=CubismMotion3Json.LoadFrom(File.ReadAllText(path),false).ToAnimationClip();current.name=name;clips[name]=current;owned.Add(current);}time=0;Playing=true;audioSource.Stop();if(motion["Sound"]!=null)StartCoroutine(PlayAudio(Reference((string)motion["Sound"])));Sample();}
        string Reference(string value){if(string.IsNullOrEmpty(value)||Path.IsPathRooted(value)||value.Contains(":")||value.Contains("\\"))throw new IOException("模型资源引用无效");string resolved=Path.GetFullPath(Path.Combine(directory,value));if(!resolved.StartsWith(packageRoot+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new IOException("模型资源引用越过导入包边界");return resolved;}
        IEnumerator PlayAudio(string path){AudioType type=path.EndsWith(".wav",StringComparison.OrdinalIgnoreCase)?AudioType.WAV:path.EndsWith(".ogg",StringComparison.OrdinalIgnoreCase)?AudioType.OGGVORBIS:AudioType.MPEG;using(var request=UnityWebRequestMultimedia.GetAudioClip(new Uri(path).AbsoluteUri,type)){yield return request.SendWebRequest();if(request.result==UnityWebRequest.Result.Success){var clip=DownloadHandlerAudioClip.GetContent(request);owned.Add(clip);audioSource.clip=clip;audioSource.Play();}}}
        public override void Expression(string name){if(name=="还原"||!expressions.TryGetValue(name,out var item)){expression=null;return;}expression=JObject.Parse(File.ReadAllText(Reference((string)item["File"])));}
        public override void Look(Vector2 point){look=point;}
        public override void Tap(Vector2 world){
            foreach(var drawable in model.Drawables){string hitName=null;if(json["HitAreas"] is JArray hits)foreach(JObject hit in hits)if((string)hit["Id"]==drawable.Id)hitName=(string)hit["Name"];if(hitName==null&&(drawable.Id.StartsWith("Touch",StringComparison.OrdinalIgnoreCase)||drawable.Id.StartsWith("Hit",StringComparison.OrdinalIgnoreCase)))hitName=drawable.Id;if(hitName==null)continue;
                Vector2 p=drawable.transform.InverseTransformPoint(world);var vertices=drawable.VertexPositions;var indices=drawable.Indices;bool hitMesh=false;for(int i=0;i+2<indices.Length;i+=3){Vector2 a=vertices[indices[i]],b=vertices[indices[i+1]],c=vertices[indices[i+2]];float ab=(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x),bc=(c.x-b.x)*(p.y-b.y)-(c.y-b.y)*(p.x-b.x),ca=(a.x-c.x)*(p.y-c.y)-(a.y-c.y)*(p.x-c.x);if((ab>=0&&bc>=0&&ca>=0)||(ab<=0&&bc<=0&&ca<=0)){hitMesh=true;break;}}if(!hitMesh)continue;
                string name=hitName.ToLowerInvariant().Replace("touch","").Replace("hitarea","").Replace("hit","");var candidates=Animations.Where(x=>x.IndexOf(name,StringComparison.OrdinalIgnoreCase)>=0).ToArray();if(candidates.Length==0)candidates=Animations.Where(x=>x.IndexOf("tap",StringComparison.OrdinalIgnoreCase)>=0).ToArray();if(candidates.Length>0)Play(candidates[UnityEngine.Random.Range(0,candidates.Length)]);return;
            }
        }
        public void ResetParameters(){overrides.Clear();foreach(var p in model.Parameters)p.Value=p.DefaultValue;}
        void Update(){if(current!=null&&Playing){time+=Time.deltaTime*Speed;if(time>Duration){if(Loop)time=Duration>0?time%Duration:0;else{time=Duration;Playing=false;}}}Sample();}
        void Sample(){if(model==null)return;foreach(var p in model.Parameters)p.Value=p.DefaultValue;if(current!=null)current.SampleAnimation(gameObject,time);
            if(expression?["Parameters"] is JArray values)foreach(JObject item in values){var p=model.Parameters.FirstOrDefault(x=>x.Id==(string)item["Id"]);if(p==null)continue;float value=(float?)item["Value"]??0;string blend=(string)item["Blend"];p.Value=blend=="Multiply"?p.Value*value:blend=="Overwrite"?value:p.Value+value;}
            if(stage!=null){foreach(var p in model.Parameters){if(stage.Follow){if(p.Id=="ParamAngleX")p.Value+=look.x*20;if(p.Id=="ParamAngleY")p.Value+=look.y*15;if(p.Id=="ParamEyeBallX")p.Value=look.x;if(p.Id=="ParamEyeBallY")p.Value=look.y;}if(stage.Breath&&p.Id=="ParamBreath")p.Value=(Mathf.Sin(Time.time*1.4f)+1)*.5f;if(stage.Blink&&(p.Id=="ParamEyeLOpen"||p.Id=="ParamEyeROpen")){float phase=Time.time%4.5f;if(phase>.02f&&phase<.22f)p.Value*=Mathf.Abs(phase-.12f)/.1f;}}}
            foreach(var p in model.Parameters)if(overrides.TryGetValue(p.Id,out float value))p.Value=value;
        }
        void OnRenderObject(){if(!DebugDraw||model==null)return;if(debugMaterial==null){debugMaterial=new Material(Shader.Find("AssetViewer/DebugLines")){hideFlags=HideFlags.HideAndDontSave};debugMaterial.SetInt("_ZTest",(int)UnityEngine.Rendering.CompareFunction.Always);}debugMaterial.SetPass(0);GL.PushMatrix();GL.MultMatrix(transform.localToWorldMatrix);GL.Begin(GL.LINES);GL.Color(Color.cyan);foreach(var drawable in model.Drawables){if(!drawable.Id.StartsWith("Touch",StringComparison.OrdinalIgnoreCase)&&!drawable.Id.StartsWith("Hit",StringComparison.OrdinalIgnoreCase))continue;var vertices=drawable.VertexPositions;var indices=drawable.Indices;for(int i=0;i+2<indices.Length;i+=3)for(int edge=0;edge<3;edge++){Vector3 a=vertices[indices[i+edge]],b=vertices[indices[i+(edge+1)%3]];GL.Vertex3(a.x,a.y,-1);GL.Vertex3(b.x,b.y,-1);}}GL.End();GL.PopMatrix();}
        public override void Dispose(){StopAllCoroutines();if(audioSource!=null)audioSource.Stop();foreach(var item in owned)if(item!=null)Destroy(item);if(debugMaterial!=null)Destroy(debugMaterial);base.Dispose();}
    }
}
