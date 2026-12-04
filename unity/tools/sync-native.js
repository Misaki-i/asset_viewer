// Reuse audited Android storage/network code. No WebView, HTML or JavaScript is packaged.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root=path.resolve(__dirname,'../..'),project=path.join(root,'unity/AssetViewerUnity');
const plugin=path.join(project,'Assets/Plugins/Android/AssetViewer.androidlib');
const java=path.join(project,'Assets/Plugins/Android/Java/com/assetviewer/android');
fs.mkdirSync(java,{recursive:true});
// Java source plug-ins compile with UnityPlayerActivity in unityLibrary, avoiding a circular Android library dependency.
const oldSources=path.resolve(plugin,'src');if(oldSources.startsWith(path.resolve(project)+path.sep)&&fs.existsSync(oldSources))fs.rmSync(oldSources,{recursive:true,force:true});
const src=path.join(root,'android/src/com/assetviewer/android'),hashes={};
for(const name of fs.readdirSync(src)){
 if(!name.endsWith('.java')||name==='MainActivity.java')continue;
 let text=fs.readFileSync(path.join(src,name),'utf8').replaceAll('MainActivity.class','UnityAssetViewerActivity.class');
 fs.writeFileSync(path.join(java,name),text);
 hashes[name]=crypto.createHash('sha256').update(text).digest('hex');
}
let activity=fs.readFileSync(path.join(src,'MainActivity.java'),'utf8').replace(/\r\n/g,'\n');
activity=activity.replaceAll('MainActivity','UnityAssetViewerActivity').replace('extends Activity','extends com.unity3d.player.UnityPlayerActivity');
activity=activity.replace('private static final int FILES = 10, TREE = 11, SAVE = 12;','private static final int FILES = 410, TREE = 411, SAVE = 412;').replace('    private WebView web;\n','');
const start=activity.indexOf('        web = new WebView(this);'),end=activity.indexOf('        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher()',start);
if(start<0||end<0)throw Error('Android Activity contract changed');
activity=activity.slice(0,start)+activity.slice(end);
const responseStart=activity.indexOf('    private static WebResourceResponse response('),eventStart=activity.indexOf('    private void event(',responseStart);
activity=activity.slice(0,responseStart)+activity.slice(eventStart);
activity=activity.replace(/        javascript\("window\.dispatchEvent[^\n]+\n/,`        try { com.unity3d.player.UnityPlayer.UnitySendMessage("NativeGateway", "OnNativeEvent", new JSONObject().put("name", name).put("detail", detail).toString()); } catch (Exception ignored) { }\n`);
activity=activity.replace('current.javascript("window.NativeOffline.resolve(" + JSONObject.quote(id) + "," + reply + ")");','current.reply(id, reply);');
activity=activity.replace('                if ("/api/cache/clear-all".equals(path)) runOnUiThread(() -> { if (web != null) web.clearCache(true); });\n','');
activity=activity.replace(/        if \(web != null\) \{\n            if \(enabled\) web\.setPadding[\s\S]*?        \}\n/,'');
const tail=activity.indexOf('    private void handleBack()');
activity=activity.slice(0,tail)+`    private void handleBack() { event("native-back", new JSONObject()); }
    private void reply(String id, String value) {
        try { com.unity3d.player.UnityPlayer.UnitySendMessage("NativeGateway", "OnNativeReply", new JSONObject().put("id",id).put("reply",new JSONObject(value)).toString()); } catch(Exception ignored) { }
    }
    public void request(String id,String route,String method,String body) { new Bridge().request(id,route,method,body); }
    public void pick(boolean directory) { new Bridge().pick(directory); }
    public void savePng(String name,String data) { new Bridge().savePng(name,data); }
    public void setFullscreen(boolean enabled) { new Bridge().setFullscreen(enabled); }
    public void minimize() { runOnUiThread(() -> moveTaskToBack(true)); }
    public String resolveAsset(String address) throws Exception {
        String p=Uri.parse(address).getPath();
        if(p.startsWith("/assets/"))return library.asset(p.substring(8)).getCanonicalPath();
        if(p.startsWith("/github-assets/"))return library.github.asset(p.substring(15)).getCanonicalPath();
        throw new IOException("Invalid local asset route");
    }
    @Override protected void onResume() { super.onResume(); if(downloads!=null)event("android-download-state",downloads.queue.snapshot()); }
    @Override protected void onDestroy() { if(downloads!=null)downloads.listeners.remove(downloadListener);super.onDestroy(); }
}
`;
activity=activity.replace('import android.webkit.*;\n','').replaceAll('@JavascriptInterface ','');
if(/\bWebView\b|evaluateJavascript|javascript\(|\bweb\./.test(activity))throw Error('WebView dependency remained');
fs.writeFileSync(path.join(java,'UnityAssetViewerActivity.java'),activity);
fs.writeFileSync(path.join(plugin,'source-hashes.json'),JSON.stringify(hashes,null,2)+'\n');
fs.writeFileSync(path.join(plugin,'project.properties'),'android.library=true\n');
fs.cpSync(path.join(root,'android/res'),path.join(plugin,'res'),{recursive:true});
console.log('Synced native Android storage, providers, pickers, Keystore and background queue without WebView.');
