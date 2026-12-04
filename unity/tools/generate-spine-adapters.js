const fs=require('fs'),path=require('path');
const template=fs.readFileSync(path.join(__dirname,'SpineRuntime.template.cs'),'utf8');
for(const minor of ['3.8','4.0','4.1','4.2']){
 const suffix=minor.replace('.',''),modern=minor==='4.1'||minor==='4.2';
 const replacements={VERSION:suffix,MINOR:minor,WORLD_TRANSFORM:minor==='4.2'?'skeleton.UpdateWorldTransform(S.Skeleton.Physics.Update);':'skeleton.UpdateWorldTransform();',SKELETON_UPDATE:minor==='4.2'?'skeleton.Update(delta);':'',REGION_VERTICES:`quadAttachment.ComputeWorldVertices(${modern?'slot':'slot.Bone'},world,0,2)`,REGION_OBJECT:modern?'quadAttachment.Region':'quadAttachment.RendererObject',MESH_OBJECT:modern?'meshAttachment.Region':'meshAttachment.RendererObject',CLIP_TRIANGLES:minor==='4.2'?'clipping.ClipTriangles(world,triangles,triangles.Length,uvs)':'clipping.ClipTriangles(world,length,triangles,triangles.Length,uvs)'};
 const source=template.replace(/__([A-Z_]+)__/g,(_,key)=>replacements[key]);fs.writeFileSync(path.join(__dirname,'../AssetViewerUnity/Assets/AssetViewer/Runtime/Spine'+suffix+'Runtime.cs'),source);
 const dir=path.join(__dirname,'../AssetViewerUnity/Assets/ThirdParty/Spine'+suffix+'/src');
 function isolate(folder){for(const item of fs.readdirSync(folder,{withFileTypes:true})){const p=path.join(folder,item.name);if(item.isDirectory())isolate(p);else if(item.name.endsWith('.cs')){const value=fs.readFileSync(p,'utf8').replace(/\bSharpJson\b/g,'Spine'+suffix+'SharpJson');fs.writeFileSync(p,value);}}}isolate(dir);
}
