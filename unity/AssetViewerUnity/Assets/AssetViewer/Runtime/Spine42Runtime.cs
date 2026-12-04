// Unity mesh adapter for the separately namespaced official Spine runtime.
using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;
using UnityEngine.Rendering;
using S=Spine42;
namespace AssetViewer.UnityApp {
    public sealed class Spine42Runtime : RuntimeBase {
        S.Skeleton skeleton;S.AnimationState animationState;S.TrackEntry track;S.SkeletonClipping clipping=new S.SkeletonClipping();
        readonly List<Mesh> meshes=new List<Mesh>();readonly List<MeshRenderer> renderers=new List<MeshRenderer>();readonly List<Texture2D> textures=new List<Texture2D>();readonly Dictionary<string,Material> materials=new Dictionary<string,Material>();
        readonly Dictionary<int,float> opacity=new Dictionary<int,float>();float[] world=new float[16];Material debugMaterial;
        static readonly int[] quad={0,1,2,2,3,0};string packageRoot;
        public override float Duration=>track?.Animation.Duration??0;
        public override float Position{get=>track?.AnimationTime??0;set{if(track!=null){track.TrackTime=value;animationState.Apply(skeleton);TransformBones();Draw();}}}
        public static IModelRuntime Load(string entry,string atlasPath,string packageRoot){
            var root=new GameObject("Spine 4.2 Native Model");var runtime=root.AddComponent<Spine42Runtime>();
            runtime.packageRoot=Path.GetFullPath(packageRoot??Path.GetDirectoryName(atlasPath));
            try{var atlas=new S.Atlas(new StringReader(File.ReadAllText(atlasPath)),Path.GetDirectoryName(atlasPath),new TextureLoader(runtime));S.SkeletonData data;
                if(entry.EndsWith(".json",StringComparison.OrdinalIgnoreCase)){var parser=new S.SkeletonJson(atlas);using(var reader=File.OpenText(entry))data=parser.ReadSkeletonData(reader);}else{var parser=new S.SkeletonBinary(atlas);using(var reader=File.OpenRead(entry))data=parser.ReadSkeletonData(reader);}
                runtime.skeleton=new S.Skeleton(data);runtime.animationState=new S.AnimationState(new S.AnimationStateData(data));foreach(var a in data.Animations)runtime.Animations.Add(a.Name);foreach(var skin in data.Skins)runtime.Skins.Add(skin.Name);
                for(int i=0;i<runtime.skeleton.Slots.Count;i++){int index=i;var slot=runtime.skeleton.Slots.Items[i];runtime.Parts.Add(new ModelControl{Id=slot.Data.Name,Name=slot.Data.Name,Min=0,Max=1,Value=slot.A,Default=slot.Data.A,Apply=value=>{runtime.opacity[index]=value;slot.A=value;}});}
                runtime.Premultiplied=File.ReadAllText(atlasPath).IndexOf("pma: true",StringComparison.OrdinalIgnoreCase)>=0;runtime.TransformBones();runtime.Draw();return runtime;
            }catch{runtime.Dispose();throw;}
        }
        sealed class TextureLoader:S.TextureLoader {readonly Spine42Runtime owner;public TextureLoader(Spine42Runtime owner){this.owner=owner;}public void Load(S.AtlasPage page,string path){path=Path.GetFullPath(path);if(!path.StartsWith(owner.packageRoot+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new IOException("Atlas texture escapes imported package");var texture=new Texture2D(2,2,TextureFormat.RGBA32,false){name=Path.GetFileName(path),wrapMode=TextureWrapMode.Clamp};if(!texture.LoadImage(File.ReadAllBytes(path)))throw new IOException("Spine 贴图无法解码："+Path.GetFileName(path));owner.textures.Add(texture);page.rendererObject=texture;if(page.width==0)page.width=texture.width;if(page.height==0)page.height=texture.height;}public void Unload(object texture){}}
        public override void Play(string name){track=animationState.SetAnimation(0,name,Loop);Playing=true;}
        public override void Skin(string name){skeleton.SetSkin(name);skeleton.SetSlotsToSetupPose();animationState.Apply(skeleton);TransformBones();Draw();}
        void TransformBones(){skeleton.UpdateWorldTransform(S.Skeleton.Physics.Update);}
        void Update(){if(skeleton==null)return;float delta=Playing?Time.deltaTime*Speed:0;if(track!=null)track.Loop=Loop;animationState.Update(delta);skeleton.Update(delta);animationState.Apply(skeleton);foreach(var item in opacity)skeleton.Slots.Items[item.Key].A=item.Value;TransformBones();Draw();}
        Material Material(Texture2D texture,S.BlendMode mode){string key=texture.GetInstanceID()+":"+mode+":"+Premultiplied;if(materials.TryGetValue(key,out var material))return material;material=new Material(Shader.Find("AssetViewer/Spine")){mainTexture=texture};material.SetFloat("_PMA",Premultiplied?1:0);BlendMode src=Premultiplied?BlendMode.One:BlendMode.SrcAlpha,dst=BlendMode.OneMinusSrcAlpha;if(mode==S.BlendMode.Additive)dst=BlendMode.One;else if(mode==S.BlendMode.Multiply)src=BlendMode.DstColor;else if(mode==S.BlendMode.Screen){src=BlendMode.One;dst=BlendMode.OneMinusSrcColor;}material.SetInt("_SrcBlend",(int)src);material.SetInt("_DstBlend",(int)dst);materials[key]=material;return material;}
        void Draw(){int drawn=0;clipping.ClipEnd();foreach(var slot in skeleton.DrawOrder){if(!slot.Bone.Active||slot.A<=0){clipping.ClipEnd(slot);continue;}var attachment=slot.Attachment;if(attachment is S.ClippingAttachment clip){clipping.ClipStart(slot,clip);continue;}
                float[] uvs=null;int[] triangles=null;int length=0;S.AtlasRegion region=null;Color color=new Color(skeleton.R*slot.R,skeleton.G*slot.G,skeleton.B*slot.B,skeleton.A*slot.A);
                if(attachment is S.RegionAttachment quadAttachment){length=8;if(world.Length<length)world=new float[length];quadAttachment.ComputeWorldVertices(slot,world,0,2);uvs=quadAttachment.UVs;triangles=quad;region=(S.AtlasRegion)quadAttachment.Region;color*=new Color(quadAttachment.R,quadAttachment.G,quadAttachment.B,quadAttachment.A);}
                else if(attachment is S.MeshAttachment meshAttachment){length=meshAttachment.WorldVerticesLength;if(world.Length<length)world=new float[length];meshAttachment.ComputeWorldVertices(slot,0,length,world,0,2);uvs=meshAttachment.UVs;triangles=meshAttachment.Triangles;region=(S.AtlasRegion)meshAttachment.Region;color*=new Color(meshAttachment.R,meshAttachment.G,meshAttachment.B,meshAttachment.A);}
                if(uvs==null||region==null){clipping.ClipEnd(slot);continue;}float[] vertices=world;int vertexCount=length/2;int[] indices=triangles;int indexCount=triangles.Length;
                if(clipping.IsClipping){clipping.ClipTriangles(world,triangles,triangles.Length,uvs);vertices=clipping.ClippedVertices.Items;uvs=clipping.ClippedUVs.Items;indices=clipping.ClippedTriangles.Items;vertexCount=clipping.ClippedVertices.Count/2;indexCount=clipping.ClippedTriangles.Count;}
                if(vertexCount==0){clipping.ClipEnd(slot);continue;}
                while(meshes.Count<=drawn){var node=new GameObject("Slot "+meshes.Count);node.transform.SetParent(transform,false);node.layer=28;var mesh=new Mesh{name="Spine runtime slot"};mesh.MarkDynamic();node.AddComponent<MeshFilter>().sharedMesh=mesh;renderers.Add(node.AddComponent<MeshRenderer>());meshes.Add(mesh);}
                var positions=new Vector3[vertexCount];var textureUvs=new Vector2[vertexCount];var colors=new Color[vertexCount];var darkRG=new Vector2[vertexCount];var darkBA=new Vector2[vertexCount];for(int i=0;i<vertexCount;i++){positions[i]=new Vector3(vertices[i*2],vertices[i*2+1],0);textureUvs[i]=new Vector2(uvs[i*2],1-uvs[i*2+1]);colors[i]=color;if(slot.HasSecondColor){darkRG[i]=new Vector2(slot.R2,slot.G2);darkBA[i]=new Vector2(slot.B2,1);}}
                var topology=new int[indexCount];Array.Copy(indices,topology,indexCount);var target=meshes[drawn];target.Clear();if(vertexCount>65535)target.indexFormat=IndexFormat.UInt32;target.vertices=positions;target.uv=textureUvs;target.uv2=darkRG;target.uv3=darkBA;target.colors=colors;target.triangles=topology;target.RecalculateBounds();var renderer=renderers[drawn];renderer.enabled=true;renderer.sortingOrder=drawn;renderer.sharedMaterial=Material((Texture2D)region.page.rendererObject,slot.Data.BlendMode);drawn++;clipping.ClipEnd(slot);
            }clipping.ClipEnd();for(int i=drawn;i<renderers.Count;i++)renderers[i].enabled=false;
        }
        void OnRenderObject(){if(!DebugDraw||skeleton==null)return;if(debugMaterial==null)debugMaterial=new Material(Shader.Find("AssetViewer/DebugLines")){hideFlags=HideFlags.HideAndDontSave};debugMaterial.SetPass(0);GL.PushMatrix();GL.MultMatrix(transform.localToWorldMatrix);GL.Begin(GL.LINES);GL.Color(Color.cyan);foreach(var bone in skeleton.Bones){if(bone.Parent==null)continue;GL.Vertex3(bone.WorldX,bone.WorldY,-1);GL.Vertex3(bone.Parent.WorldX,bone.Parent.WorldY,-1);}GL.End();GL.PopMatrix();}
        public override void Dispose(){foreach(var mesh in meshes)Destroy(mesh);foreach(var material in materials.Values)Destroy(material);foreach(var texture in textures)Destroy(texture);if(debugMaterial!=null)Destroy(debugMaterial);base.Dispose();}
    }
}
