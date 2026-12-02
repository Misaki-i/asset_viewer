package com.assetviewer.android;
import android.content.Context;
import org.json.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;

public final class GiteeProviderTest {
    static int checks;
    static void check(boolean c,String name){checks++;if(!c)throw new AssertionError(name);}
    static String hash(byte[] bytes)throws Exception{StringBuilder s=new StringBuilder();for(byte b:MessageDigest.getInstance("SHA-256").digest(bytes))s.append(String.format("%02x",b&255));return s.toString();}
    static final class Fixture implements GitHubLibrary.Transport {
        String token="gitee-test-secret",revision="0123456789abcdef0123456789abcdef01234567";
        final GitHubLibraryTest.Fixture assets=new GitHubLibraryTest.Fixture(token);
        final Map<String,String> trees=new LinkedHashMap<>();boolean offline,corrupt,evil,truncated;int downloads;
        Fixture()throws Exception{
            trees.put("",revision);
            for(String p:assets.assets.keySet()){int slash=p.lastIndexOf('/');while(slash>0){String dir=p.substring(0,slash);trees.put(dir,hash(dir.getBytes(StandardCharsets.UTF_8)).substring(0,40));slash=dir.lastIndexOf('/');}}
        }
        public long transfer(String address,Map<String,String> headers,byte[] body,OutputStream out,long limit)throws Exception{
            if(offline)throw new IOException("fixture offline");URI u=URI.create(address);String p=u.getPath();Object result;
            if(u.getHost().equals("lfs.gitee.com")){
                check(!headers.containsKey("Authorization"),"Token not forwarded to object host");downloads++;
                byte[] bytes=corrupt?new byte[assets.lfs.length]:assets.lfs;out.write(bytes);return bytes.length;
            }
            if(p.endsWith("/info/lfs/objects/batch")){
                if(!token.isEmpty())check(headers.get("Authorization").equals("Basic "+Base64.getEncoder().encodeToString(("git-user:"+token).getBytes(StandardCharsets.UTF_8))),"LFS Git username/token");else check(!headers.containsKey("Authorization"),"Anonymous public LFS");
                result=new JSONObject().put("objects",new JSONArray().put(new JSONObject().put("oid",hash(assets.lfs)).put("size",assets.lfs.length).put("actions",new JSONObject().put("download",new JSONObject().put("href",evil?"https://evil.example/object":"https://lfs.gitee.com/object")))));
            }else{
                Map<String,String> query=new HashMap<>();if(u.getRawQuery()!=null)for(String item:u.getRawQuery().split("&")){String[] pair=item.split("=",2);query.put(pair[0],pair.length>1?URLDecoder.decode(pair[1],"UTF-8"):"");}
                check(token.isEmpty()?!query.containsKey("access_token"):token.equals(query.get("access_token")),"Gitee query token or anonymous access");check(!headers.containsKey("Authorization"),"No GitHub header on Gitee");
                if(p.contains("/git/trees/")){
                    String sha=p.substring(p.indexOf("/git/trees/")+11),dir=null;
                    if(sha.equals(revision))dir="";else for(Map.Entry<String,String> e:trees.entrySet())if(e.getValue().equals(sha))dir=e.getKey();
                    check(dir!=null,"Known pinned tree version");String prefix=dir.isEmpty()?"":dir+"/";JSONArray children=new JSONArray();
                    for(Map.Entry<String,String> e:trees.entrySet()){String d=e.getKey();int slash=d.lastIndexOf('/');String parent=slash<0?"":d.substring(0,slash);if(!d.isEmpty()&&parent.equals(dir))children.put(new JSONObject().put("path",d.substring(prefix.length())).put("type","tree").put("mode","040000").put("sha",e.getValue()));}
                    for(String file:assets.assets.keySet()){int slash=file.lastIndexOf('/');String parent=slash<0?"":file.substring(0,slash);if(parent.equals(dir))children.put(new JSONObject().put("path",file.substring(prefix.length())).put("type","blob").put("mode","100644"));}
                    result=new JSONObject().put("tree",children).put("truncated",truncated);
                }else if(p.contains("/commits/"))result=new JSONObject().put("sha",revision);
                else if(p.contains("/contents/")){
                    check(revision.equals(query.get("ref")),"Contents pinned to commit");byte[] bytes=assets.assets.get(p.substring(p.indexOf("/contents/")+10));if(bytes==null)throw new IOException("Missing fixture file");
                    result=new JSONObject().put("content",Base64.getEncoder().encodeToString(bytes)).put("encoding","base64").put("size",bytes.length);
                }else result=new JSONObject().put("default_branch","feature/models").put("private",!token.isEmpty());
            }
            byte[] bytes=result.toString().getBytes(StandardCharsets.UTF_8);if(bytes.length>limit)throw new IOException("Limit");out.write(bytes);return bytes.length;
        }
    }
    static JSONObject call(OfflineLibrary lib,String route,String method,JSONObject body){JSONObject r=new JSONObject(lib.request(route,method,body==null?"":body.toString()));check(r.getInt("status")==200,"API "+route+": "+r);return r.getJSONObject("body");}
    public static void main(String[] args)throws Exception{
        File temp=Files.createTempDirectory("assetviewer-gitee-").toFile();
        try{
            Context context=new Context(temp);Fixture fixture=new Fixture();OfflineLibrary lib=new OfflineLibrary(context,fixture,new AndroidTokenVault(context));
            JSONObject input=new JSONObject().put("provider","gitee").put("repo","https://gitee.com/team/assets.git").put("gitUsername","git-user").put("token",fixture.token).put("subPath","models");
            JSONObject connected=call(lib,"/api/github/repos","POST",input);
            check(!connected.toString().contains(fixture.token)&&!connected.toString().contains("credential"),"Bridge masks credentials");check(!new String(Files.readAllBytes(new File(temp,"github-state.json").toPath()),StandardCharsets.UTF_8).contains(fixture.token),"Token encrypted on disk");
            check(connected.getJSONObject("repo").getString("provider").equals("gitee"),"Provider retained");JSONArray models=connected.getJSONArray("models");check(models.length()==2,"Scoped Live2D and Spine detection");String live=null,spine=null;
            for(int i=0;i<models.length();i++){JSONObject m=models.getJSONObject(i);check(m.getString("rootLabel").startsWith("Gitee"),"Provider label");if(m.getString("engine").equals("live2d"))live=m.getString("id");else spine=m.getString("id");}
            check(call(lib,"/api/models/"+live+"/prefetch","POST",null).getJSONObject("model").getBoolean("cached"),"Live2D cached");check(fixture.downloads==1,"LFS entity downloaded");check(call(lib,"/api/models/"+live+"/files","GET",null).getJSONArray("files").length()==7,"Shared audio and motions downloaded");
            check(call(lib,"/api/models/"+spine+"/prefetch","POST",null).getJSONObject("model").getBoolean("cached"),"Spine atlas pages cached");
            fixture.offline=true;OfflineLibrary reopened=new OfflineLibrary(context,fixture,new AndroidTokenVault(context));check(call(reopened,"/api/models/"+live+"/prefetch","POST",null).getJSONObject("model").getBoolean("cached"),"Offline reopen");fixture.offline=false;
            call(lib,"/api/models/"+live+"/cache","DELETE",null);fixture.corrupt=true;check(new JSONObject(lib.request("/api/models/"+live+"/prefetch","POST","")).getInt("status")!=200,"Hash failure rejected");fixture.corrupt=false;
            fixture.evil=true;check(new JSONObject(lib.request("/api/models/"+live+"/prefetch","POST","")).getInt("status")!=200,"Untrusted LFS host blocked");fixture.evil=false;
            check(call(lib,"/api/models/"+live+"/prefetch","POST",null).getJSONObject("model").getBoolean("cached"),"Retry succeeds");
            String repo=connected.getJSONObject("repo").getString("id");fixture.revision="abcdef0123456789abcdef0123456789abcdef0123";JSONObject rescanned=call(lib,"/api/github/repos/"+repo+"/scan","POST",null);check(!rescanned.getJSONArray("models").getJSONObject(0).optBoolean("cached"),"New commit isolated from cache");
            fixture.truncated=true;check(new JSONObject(lib.request("/api/github/repos/"+repo+"/scan","POST","")).getInt("status")!=200,"Truncated tree rejected");fixture.truncated=false;
            fixture.token="";JSONObject pub=call(lib,"/api/github/repos","POST",new JSONObject(input.toString()).put("repo","team/public").put("token",""));check(!pub.getJSONObject("repo").optBoolean("isPrivate"),"Anonymous public import");
            String publicLive=null;for(int i=0;i<pub.getJSONArray("models").length();i++){JSONObject m=pub.getJSONArray("models").getJSONObject(i);if(m.getString("engine").equals("live2d")&&m.getString("githubRepoId").equals(pub.getJSONObject("repo").getString("id")))publicLive=m.getString("id");}
            check(call(lib,"/api/models/"+publicLive+"/prefetch","POST",null).getJSONObject("model").getBoolean("cached"),"Anonymous public LFS and assets cached");
            for(String bad:new String[]{"https://evil.example/team/assets","git@gitee.com:team/assets.git","https://gitee.com/team/assets/tree/main","team/../assets"}){boolean denied=false;try{GiteeProvider.parse(new JSONObject().put("repo",bad));}catch(Exception expected){denied=true;}check(denied,"Invalid repository blocked");}
            GitHubHttp.validate(new URL("https://gitee.com/api/v5/repos/team/assets"));GitHubHttp.validate(new URL("https://lfs.gitee.com/object"));boolean denied=false;try{GitHubHttp.validate(new URL("https://gitee.com.evil.example/object"));}catch(IOException expected){denied=true;}check(denied,"Native host validation");
            System.out.println("Android Gitee: "+checks+" checks passed.");
        }finally{OfflineLibrary.delete(temp);}
    }
}
