using System;
using System.Linq;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using UnityEngine;
using UnityEngine.UIElements;

namespace AssetViewer.UnityApp {
    public sealed partial class AssetViewerApp {
        VisualElement Group(string name,VisualElement parent){var group=Box("group",parent);Text(name,"group-title",group);return group;}
        TextField Field(string label,string placeholder,VisualElement parent,bool secret=false){Text(label,"body-text",parent);var field=new TextField{isPasswordField=secret};field.tooltip=placeholder;parent.Add(field);return field;}
        void Toggle(string name,bool value,Action<bool> changed,VisualElement parent){var toggle=new Toggle(UiText.Translate(name)){value=value};toggle.AddToClassList("control");toggle.RegisterValueChangedCallback(e=>changed(e.newValue));parent.Add(toggle);}
        void Settings(string tab){
            BeginSheet("设置");var tabs=Box("sheet-tabs",sheet);foreach(string title in new[]{"通用","仓库","本地","显示"}){string selected=title;Button(title,()=>Settings(selected),tabs,tab==title?"active":"");}
            var scroll=new ScrollView();scroll.AddToClassList("content");sheet.Add(scroll);
            if(tab=="通用"){
                var about=Group("AssetViewer Unity",scroll);Text("Unity 2022.3.62f3 · 原生界面与模型渲染\nGitHub / Codeup / Gitee · Android 离线模型库","body-text",about);
                var cache=Group("缓存管理",scroll);Text("清除下载资源、模型缩略图和临时缓存，保留导入模型、仓库配置、Token、收藏和设置。","body-text",cache);AsyncButton("清除全部缓存",async()=>{if(!await Confirm("是否清除全部缓存？\n下载资源和缩略图将删除，并关闭当前预览。\n已导入模型、仓库配置、Token、收藏和设置会保留。"))return;stage.Unload();await api.Request("/api/cache/clear-all","POST");foreach(var texture in textures.Values)Destroy(texture);textures.Clear();await Refresh();Toast("全部缓存已清除");},cache,"danger");
                var downloads=Group("后台下载",scroll);Text("模型下载由 Android 原生前台服务执行。通知栏显示任务进度，可在当前模型完成后停止；息屏时持有临时 CPU 唤醒锁。","body-text",downloads);AsyncButton("完成当前模型后停止",async()=>{await api.Request("/api/github/download/stop","POST");},downloads);
            }else if(tab=="仓库")RepositorySettings(scroll);
            else if(tab=="本地"){
                var imported=Group("导入与恢复",scroll);Text("目录 / ZIP 保留相对路径。隐藏模型不会立即删除共享文件；永久删除仅在整包无其他可见模型时释放文件。","body-text",imported);Button("导入模型",ImportSheet,imported,"primary");AsyncButton("恢复全部隐藏模型",async()=>{await api.Request("/api/models/restore-hidden","POST");await Refresh();Toast("隐藏模型已恢复");},imported);Text("已隐藏："+((int?)state["hiddenCount"]??0),"body-text",imported);
                var limits=Group("容量限制",scroll);Text("导入：单次 5 万文件 / 8GB；单文件 1GB。\n远程模型：最多 5000 个引用文件 / 4GB。\nCodeup / Gitee 普通 API 文件最多 32MiB，LFS 单文件最多 1GiB，另受平台配额约束。","body-text",limits);
            }else{
                var appearance=Group("外观与舞台",scroll);var language=new DropdownField(UiText.Translate("语言"),new System.Collections.Generic.List<string>{"简体中文","English","日本語"},UiText.Language=="en"?1:UiText.Language=="ja"?2:0);appearance.Add(language);language.RegisterValueChangedCallback(e=>{UiText.Language=e.newValue=="English"?"en":e.newValue=="日本語"?"ja":"zh";BuildUi();Settings("显示");});Toggle("浅色外观",root.ClassListContains("light"),value=>{root.EnableInClassList("light",value);PlayerPrefs.SetInt("light-theme",value?1:0);PlayerPrefs.Save();},appearance);Toggle("眼神跟随",stage.Follow,value=>stage.Follow=value,appearance);Toggle("自动呼吸",stage.Breath,value=>stage.Breath=value,appearance);Toggle("自动眨眼",stage.Blink,value=>stage.Blink=value,appearance);Button("恢复取景",stage.ResetView,appearance);Button("全屏预览",()=>{CloseSheet();SwitchPanel("stage");SetFullscreen(true);},appearance);
            }
        }
        void RepositorySettings(VisualElement parent){
            var connect=Group("添加远程模型仓库",parent);var provider=new DropdownField("仓库平台",new System.Collections.Generic.List<string>{"GitHub","Codeup","Gitee"},0);connect.Add(provider);
            var repo=Field("仓库地址","owner/repo 或 HTTPS 克隆地址",connect);var branch=Field("分支（留空使用默认分支）","支持含 / 的分支名",connect);var sub=Field("子目录（可选）","如 models/live2d",connect);var extra=Box("",connect);
            TextField endpoint=null,org=null,username=null;var token=Field("Token（公开 GitHub / Gitee 可留空）","私人令牌",connect,true);
            void Fields(){extra.Clear();endpoint=org=username=null;if(provider.value=="Codeup"){Text("中心版需组织 ID，Region 版需实例接入点。Token 必填。","body-text",extra);endpoint=Field("API 接入点","https://openapi-rdc.aliyuncs.com 或 Region 实例域名",extra);org=Field("组织 ID（中心版）","组织管理后台中的 ID",extra);}if(provider.value!="GitHub")username=Field("Git 用户名（LFS 认证需要）","个人空间路径中的用户名，不是昵称",extra);if(provider.value=="Gitee")Text("私有库使用具有 projects 权限的 Gitee 私人令牌。LFS 需仓库已开通且配额可用。","body-text",extra);}
            provider.RegisterValueChangedCallback(_=>Fields());Fields();Text("Token 仅保存在本机；Android 使用 Keystore 加密。仓库卡片仅显示掩码。","body-text",connect);
            AsyncButton("连接并扫描仓库",async()=>{
                if(string.IsNullOrWhiteSpace(repo.value))throw new InvalidOperationException("请填写仓库地址");if(provider.value=="Codeup"&&string.IsNullOrWhiteSpace(token.value))throw new InvalidOperationException("Codeup 必须填写个人访问令牌");
                var input=new JObject{{"provider",provider.value.ToLowerInvariant()},{"repo",repo.value.Trim()},{"branch",branch.value.Trim()},{"subPath",sub.value.Trim()},{"token",token.value.Trim()}};if(endpoint!=null)input["apiEndpoint"]=endpoint.value.Trim();if(org!=null)input["organizationId"]=org.value.Trim();if(username!=null)input["gitUsername"]=username.value.Trim();
                Toast("正在连接并扫描 "+provider.value+"…",600);try{var result=await api.Request("/api/github/repos","POST",input);token.value="";repo.value="";await Refresh();Settings("仓库");var repository=(JObject)result["repo"];Toast("已发现 "+((int?)result["discoveredCount"]??0)+" 个模型");await OfferDownload(repository);}finally{input.Remove("token");}
            },connect,"primary");
            var repos=(JArray)state["githubRepos"]??new JArray();foreach(JObject configuration in repos){var r=(JObject)configuration.DeepClone();var group=Group((string)r["label"]??((string)r["owner"]+"/"+(string)r["repo"]),parent);Text(((string)r["provider"]??"GitHub")+" · @"+(string)r["branch"]+" · "+((int?)r["modelCount"]??0)+" 个模型\n"+((bool?)r["hasToken"]==true?"Token: "+(string)r["tokenPreview"]:"公开访问 / 无 Token"),"body-text",group);
                AsyncButton("下载全部模型",()=>OfferDownload(r),group,"primary");AsyncButton("重新扫描",async()=>{Toast("正在重新扫描…",600);await api.Request("/api/github/repos/"+(string)r["id"]+"/scan","POST");await Refresh();Settings("仓库");Toast("扫描完成");},group);
                AsyncButton("清理仓库缓存",async()=>{if(!await Confirm("清除此仓库的下载缓存？索引和 Token 会保留。"))return;stage.Unload();await api.Request("/api/github/cache/clear","POST",new JObject{{"repoId",r["id"]}});await Refresh();Toast("仓库缓存已清理");},group);
                AsyncButton("移除仓库",async()=>{if(!await Confirm("移除此仓库及其本机配置、Token 和缓存？"))return;stage.Unload();await api.Request("/api/github/repos/"+(string)r["id"],"DELETE");await Refresh();Settings("仓库");},group,"danger");
            }
        }
        async Task OfferDownload(JObject repository){if(!await Confirm("是否一次性下载仓库的全部模型？\n"+((string)repository["label"]??(string)repository["repo"])+"\n模型数量："+((int?)repository["modelCount"]??0)+"\n将消耗网络流量与本机存储；也可稍后按需下载。","下载全部模型","按需下载"))return;await api.Request("/api/github/download/start","POST",new JObject{{"repoId",repository["id"]}});Toast("下载任务已启动");}
        void Inspector(string tab){
            if(stage.Runtime==null){Toast("请先打开模型");return;}BeginSheet("模型操控");var tabs=Box("sheet-tabs",sheet);foreach(string name in new[]{"动作","表情","参数","部件","舞台","文件"}){string selected=name;Button(name,()=>Inspector(selected),tabs,name==tab?"active":"");}var scroll=new ScrollView();sheet.Add(scroll);var runtime=stage.Runtime;
            if(tab=="动作"){foreach(string name in runtime.Animations){string animation=name;Button(name,()=>runtime.Play(animation),scroll);}if(runtime.Animations.Count==0)Text("此模型没有动作文件。","body-text",scroll);}
            else if(tab=="表情"){Button("还原表情",()=>runtime.Expression("还原"),scroll);foreach(string name in runtime.Expressions){string expression=name;Button(name,()=>runtime.Expression(expression),scroll);}foreach(string name in runtime.Skins){string skin=name;Button("皮肤 · "+skin,()=>runtime.Skin(skin),scroll);}}
            else if(tab=="参数"||tab=="部件"){
                var controls=tab=="参数"?runtime.Parameters:runtime.Parts;Button("全部重置",()=>{if(runtime is CubismRuntime cubism&&tab=="参数")cubism.ResetParameters();else foreach(var c in controls)c.Apply(c.Default);Inspector(tab);},scroll);
                foreach(var item in controls){var control=item;var group=Box("control",scroll);Text(control.Name,"body-text",group);var slider=new Slider(control.Min,control.Max){value=control.Value,showInputField=true};slider.RegisterValueChangedCallback(e=>{control.Value=e.newValue;control.Apply(e.newValue);});group.Add(slider);Button("重置",()=>{control.Value=control.Default;control.Apply(control.Default);slider.SetValueWithoutNotify(control.Default);},group,"small");}
            }else if(tab=="舞台"){
                Text("背景","group-title",scroll);foreach(var item in new[]{new {Name="雾蓝",Key="mist",Color=new Color(.72f,.80f,.86f)},new{Name="深邃夜",Key="night",Color=new Color(.06f,.07f,.11f)},new{Name="浅色",Key="light",Color=new Color(.96f,.95f,.98f)},new{Name="透明",Key="transparent",Color=Color.clear},new{Name="绿幕",Key="green",Color=Color.green}}){var value=item;Button(item.Name,()=>{background=value.Key;preview.style.backgroundColor=value.Color;},scroll);}
                Toggle("PMA 预乘贴图",runtime.Premultiplied,value=>runtime.Premultiplied=value,scroll);Toggle("骨骼 / 网格调试",runtime.DebugDraw,value=>runtime.DebugDraw=value,scroll);Toggle("眼神跟随",stage.Follow,value=>stage.Follow=value,scroll);Toggle("自动呼吸",stage.Breath,value=>stage.Breath=value,scroll);Toggle("自动眨眼",stage.Blink,value=>stage.Blink=value,scroll);Button("恢复取景",stage.ResetView,scroll);
            }else if(tab=="文件")_=Guard(()=>FileSheet(stage.Model));
        }
    }
}
