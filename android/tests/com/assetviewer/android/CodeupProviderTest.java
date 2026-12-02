package com.assetviewer.android;
import android.content.Context;
import org.json.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;

public final class CodeupProviderTest {
    static int checks;
    static void check(boolean condition, String name) { checks++; if (!condition) throw new AssertionError(name); }
    static String hash(byte[] bytes) throws Exception { StringBuilder s = new StringBuilder(); for (byte b : MessageDigest.getInstance("SHA-256").digest(bytes)) s.append(String.format("%02x", b & 255)); return s.toString(); }
    static final class Fixture implements GitHubLibrary.Transport {
        final String token = "pt-codeup-test-secret";
        final GitHubLibraryTest.Fixture assets = new GitHubLibraryTest.Fixture(token);
        String revision = "0123456789abcdef0123456789abcdef01234567";
        boolean offline, corrupt, evil;
        int downloads;
        Fixture() throws Exception { }
        public long transfer(String address, Map<String,String> headers, byte[] body, OutputStream out, long limit) throws Exception {
            if (offline) throw new IOException("fixture offline");
            URI u = URI.create(address); String p = u.getPath(); Object result;
            if (u.getHost().equals("fixture.oss-cn-hangzhou.aliyuncs.com")) {
                check(!headers.containsKey("x-yunxiao-token") && !headers.containsKey("Authorization"), "Repository auth not sent to OSS"); downloads++;
                byte[] bytes = corrupt ? new byte[assets.lfs.length] : assets.lfs; out.write(bytes); return bytes.length;
            }
            if (p.endsWith("/info/lfs/objects/batch")) {
                check(headers.get("Authorization").equals("Basic " + Base64.getEncoder().encodeToString(("git-user:" + token).getBytes(StandardCharsets.UTF_8))), "LFS Git username/token auth");
                JSONObject object = new JSONObject().put("oid", hash(assets.lfs)).put("size", assets.lfs.length)
                    .put("actions", new JSONObject().put("download", new JSONObject().put("href", evil ? "https://evil.example/object" : "https://fixture.oss-cn-hangzhou.aliyuncs.com/object")));
                result = new JSONObject().put("objects", new JSONArray().put(object));
            } else {
                check(token.equals(headers.get("x-yunxiao-token")), "OpenAPI authenticates with PAT");
                Map<String,String> query = new HashMap<>(); if (u.getRawQuery() != null) for (String item : u.getRawQuery().split("&")) { String[] pair = item.split("=",2); query.put(pair[0], pair.length > 1 ? URLDecoder.decode(pair[1],"UTF-8") : ""); }
                if (p.endsWith("/files/tree")) {
                    check(revision.equals(query.get("ref")), "Tree pinned to commit");
                    String dir = query.get("path"), prefix = dir.isEmpty() ? "" : dir + "/"; Map<String,JSONObject> children = new LinkedHashMap<>();
                    for (String path : assets.assets.keySet()) if (path.startsWith(prefix)) {
                        String rest = path.substring(prefix.length()), name = rest.split("/",2)[0];
                        children.put(name, new JSONObject().put("path", prefix + name).put("name",name).put("type",rest.contains("/") ? "tree":"blob").put("mode", "100644"));
                    }
                    result = new JSONArray(children.values());
                } else if (p.contains("/branches/")) result = new JSONObject().put("commit",new JSONObject().put("id",revision));
                else if (p.contains("/files/")) {
                    check(revision.equals(query.get("ref")), "File pinned to commit"); String file = p.substring(p.indexOf("/files/") + 7); byte[] bytes = assets.assets.get(file);
                    if (bytes == null) throw new IOException("Missing fixture file " + file);
                    result = new JSONObject().put("content",Base64.getEncoder().encodeToString(bytes)).put("encoding","base64").put("size",bytes.length);
                } else result = new JSONObject().put("defaultBranch","feature/models").put("httpUrlToRepo", u.getHost().equals("openapi-rdc.aliyuncs.com") ? "https://codeup.aliyun.com/org/team/assets.git" : "https://org.devops.aliyuncs.com/team/assets.git");
            }
            byte[] bytes = result.toString().getBytes(StandardCharsets.UTF_8); if (bytes.length > limit) throw new IOException("Limit"); out.write(bytes); return bytes.length;
        }
    }
    static JSONObject call(OfflineLibrary lib, String route, String method, JSONObject body) {
        JSONObject response = new JSONObject(lib.request(route,method,body == null ? "" : body.toString()));
        check(response.getInt("status")==200, "API " + route + ": " + response);
        return response.getJSONObject("body");
    }
    public static void main(String[] args) throws Exception {
        File temp = Files.createTempDirectory("assetviewer-codeup-").toFile();
        try {
            Context context = new Context(temp); Fixture fixture = new Fixture(); OfflineLibrary lib = new OfflineLibrary(context,fixture,new AndroidTokenVault(context));
            JSONObject input = new JSONObject().put("provider","codeup").put("repo","https://codeup.aliyun.com/org/team/assets.git").put("organizationId","org").put("gitUsername","git-user").put("token",fixture.token).put("subPath","models");
            JSONObject connected = call(lib,"/api/github/repos","POST",input);
            check(!connected.toString().contains(fixture.token) && !connected.toString().contains("credential"), "No token in bridge response");
            check(!new String(Files.readAllBytes(new File(temp,"github-state.json").toPath()),StandardCharsets.UTF_8).contains(fixture.token), "PAT vault-encrypted in state");
            check(connected.getJSONObject("repo").getString("provider").equals("codeup"), "Provider retained");
            JSONArray models = connected.getJSONArray("models"); check(models.length()==2,"Scoped scan finds Live2D and Spine");
            String live = null,spine = null; for (int i=0;i<models.length();i++) { JSONObject model = models.getJSONObject(i); check(model.getString("rootLabel").startsWith("Codeup"),"Provider label"); if(model.getString("engine").equals("live2d"))live=model.getString("id");else spine=model.getString("id"); }
            check(call(lib,"/api/models/"+live+"/prefetch","POST",null).getJSONObject("model").getBoolean("cached"),"Live2D fully cached");
            check(fixture.downloads==1,"LFS entity downloaded");
            check(call(lib,"/api/models/"+live+"/files","GET",null).getJSONArray("files").length()==7,"Referenced motions and shared audio downloaded");
            check(call(lib,"/api/models/"+spine+"/prefetch","POST",null).getJSONObject("model").getBoolean("cached"),"Spine atlas pages cached");
            fixture.offline=true; OfflineLibrary reopened = new OfflineLibrary(context,fixture,new AndroidTokenVault(context));
            check(call(reopened,"/api/models/"+live+"/prefetch","POST",null).getJSONObject("model").getBoolean("cached"),"Cached model reopens offline"); fixture.offline=false;
            call(lib,"/api/models/"+live+"/cache","DELETE",null); fixture.corrupt=true;
            check(new JSONObject(lib.request("/api/models/"+live+"/prefetch","POST","")).getInt("status")!=200,"SHA mismatch fails download"); fixture.corrupt=false;
            fixture.evil=true; check(new JSONObject(lib.request("/api/models/"+live+"/prefetch","POST","")).getInt("status")!=200,"Untrusted LFS host blocked"); fixture.evil=false;
            check(call(lib,"/api/models/"+live+"/prefetch","POST",null).getJSONObject("model").getBoolean("cached"),"Retry succeeds after failures");
            String repo = connected.getJSONObject("repo").getString("id"); fixture.revision = "abcdef0123456789abcdef0123456789abcdef0123";
            JSONObject rescanned = call(lib,"/api/github/repos/"+repo+"/scan","POST",null); check(!rescanned.getJSONArray("models").getJSONObject(0).optBoolean("cached"),"New commit does not reuse old cache");
            JSONObject region = new JSONObject(input.toString()).put("repo","https://org.devops.aliyuncs.com/team/assets.git").put("organizationId","");
            check(CodeupProvider.parse(region).getString("apiEndpoint").equals("https://org.devops.aliyuncs.com"),"Region endpoint inferred");
            call(lib,"/api/github/repos","POST",region);
            for (String address : new String[]{"https://evil.example","http://openapi-rdc.aliyuncs.com","https://127.0.0.1"}) { boolean denied=false; try {CodeupProvider.endpoint(address);}catch(Exception expected){denied=true;} check(denied,"Untrusted endpoint blocked"); }
            System.out.println("Android Codeup: "+checks+" checks passed.");
        } finally { OfflineLibrary.delete(temp); }
    }
}
