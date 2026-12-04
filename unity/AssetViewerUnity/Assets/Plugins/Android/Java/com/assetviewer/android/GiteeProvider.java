package com.assetviewer.android;

import org.json.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.*;
import java.util.regex.*;

/** Gitee OpenAPI v5, fixed-commit scanning and authenticated Git LFS. */
final class GiteeProvider {
    static String enc(String s) throws Exception { return CodeupProvider.enc(s); }
    static String safe(String s) throws Exception { return CodeupProvider.safe(s); }
    static String encodedPath(String path) throws Exception { StringJoiner out=new StringJoiner("/");for(String part:path.split("/"))out.add(enc(part));return out.toString(); }
    static JSONObject parse(JSONObject input) throws Exception {
        String address = input.optString("repo").trim();
        if (address.startsWith("https://")) {
            URI u = CodeupProvider.trusted(address);
            if (!"gitee.com".equals(u.getHost()) || u.getQuery() != null) throw new IOException("请输入 gitee.com 的 HTTPS 克隆地址");
            address = u.getPath().replaceAll("^/|/$", "");
        }
        address = address.replaceFirst("\\.git$", ""); safe(address);
        String[] parts = address.split("/"); if (parts.length != 2 || address.matches(".*[:@%].*")) throw new IOException("Gitee 仓库格式应为 owner/repo 或 HTTPS 克隆地址");
        String branch = input.optString("branch").trim(), sub = input.optString("subPath").trim().replaceAll("^/+|/+$", ""), user = input.optString("gitUsername").trim();
        if (branch.matches("(?s).*[\\x00-\\x1f].*") || user.matches("(?s).*[:\\x00-\\x1f].*")) throw new IOException("Gitee 分支或 Git 用户名无效");
        if (!sub.isEmpty()) safe(sub);
        return new JSONObject().put("provider","gitee").put("owner",parts[0]).put("repo",parts[1]).put("branch",branch).put("subPath",sub).put("gitUsername",user);
    }
    static String api(JSONObject config) throws Exception { return "https://gitee.com/api/v5/repos/" + enc(config.getString("owner")) + "/" + enc(config.getString("repo")); }
    static JSONObject request(GitHubLibrary.Transport network, JSONObject config, String token, String suffix) throws Exception {
        String address = api(config) + suffix;
        if (!token.isEmpty()) address += (suffix.contains("?") ? "&" : "?") + "access_token=" + enc(token);
        ByteArrayOutputStream out = new ByteArrayOutputStream(); Map<String,String> headers = new HashMap<>(); headers.put("Accept","application/json");
        // Keep access_token URLs out of diagnostics and bridge responses.
        try { network.transfer(address,headers,null,out,48L*1024*1024); }
        catch (Exception e) { if (e instanceof InterruptedIOException || Thread.currentThread().isInterrupted()) throw e; throw new IOException("Gitee API 请求失败，请检查网络、仓库、分支、Token 的 projects 权限或请求限额"); }
        return new JSONObject(new String(out.toByteArray(),StandardCharsets.UTF_8));
    }
    static JSONObject scan(GitHubLibrary.Transport network, JSONObject config, String token) throws Exception {
        JSONObject meta = request(network,config,token,"");
        String branch = config.optString("branch"); if (branch.isEmpty()) branch = meta.optString("default_branch");
        if (branch.isEmpty()) throw new IOException("Gitee 仓库没有默认分支");
        String revision = request(network,config,token,"/commits/"+enc(branch)).getString("sha");
        if (!revision.matches("[a-fA-F0-9]{40,64}")) throw new IOException("Gitee 提交版本无效");
        config.put("branch",branch).put("isPrivate",meta.optBoolean("private")).put("label",config.getString("owner")+"/"+config.getString("repo"));
        config.put("id","gitee-"+UUID.nameUUIDFromBytes((api(config).toLowerCase(Locale.ROOT)+":"+branch+":"+config.getString("subPath")).getBytes(StandardCharsets.UTF_8)));
        Deque<String[]> queue = new ArrayDeque<>(); queue.add(new String[]{revision,""}); JSONArray entries = new JSONArray(); int count = 0;
        while (!queue.isEmpty()) {
            if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException("扫描已中断");
            if (++count > 2000) throw new IOException("Gitee 目录过多，请缩小子目录或拆分仓库");
            String[] item = queue.remove(); JSONObject data = request(network,config,token,"/git/trees/"+enc(item[0]));
            if (data.optBoolean("truncated")) throw new IOException("Gitee 目录树不完整，请缩小仓库范围");
            JSONArray children = data.getJSONArray("tree"); String scope = config.getString("subPath");
            for (int i=0;i<children.length();i++) {
                JSONObject child=children.getJSONObject(i); String name=safe(child.getString("path"));
                if (name.contains("/")) throw new IOException("Gitee 返回非直属目录项");
                String p=item[1]+name;
                if (child.optString("type").equals("tree")) {
                    if (scope.isEmpty() || p.equals(scope) || scope.startsWith(p+"/") || p.startsWith(scope+"/")) {
                        String sha=child.getString("sha"); if(!sha.matches("[a-fA-F0-9]{40,64}")) throw new IOException("Gitee 目录版本无效");
                        queue.add(new String[]{sha,p+"/"});
                    }
                } else if (child.optString("type").equals("blob") && !child.optString("mode").equals("120000")) entries.put(new JSONObject(child.toString()).put("path",p));
                if(entries.length()+queue.size()>100000) throw new IOException("Gitee 仓库文件过多");
            }
        }
        return new JSONObject().put("revision",revision).put("entries",entries);
    }
    static boolean downloadHost(String host) { return host.equals("gitee.com") || host.equals("gitee.cn") || host.endsWith(".gitee.com") || host.endsWith(".gitee.cn"); }
    static void download(GitHubLibrary.Transport network, JSONObject config, String token, String revision, String path, File destination, long limit) throws Exception {
        safe(path); JSONObject blob=request(network,config,token,"/contents/"+encodedPath(path)+"?ref="+enc(revision));
        if (!blob.optString("encoding").equals("base64") || !blob.has("content")) throw new IOException("Gitee 文件内容无效或超出 API 限制，大文件请使用 LFS");
        byte[] bytes=Base64.getMimeDecoder().decode(blob.getString("content"));
        if(bytes.length>32L*1024*1024 || bytes.length>limit || (blob.has("size")&&bytes.length!=blob.getLong("size"))) throw new IOException("Gitee 普通文件超过容量限制或下载不完整");
        String pointer=bytes.length<=2048?new String(bytes,StandardCharsets.UTF_8):"";
        if(!pointer.startsWith("version https://git-lfs.github.com/spec/v1")){Files.write(destination.toPath(),bytes);return;}
        Matcher oid=Pattern.compile("(?m)^oid sha256:([a-f0-9]{64})\\r?$",Pattern.CASE_INSENSITIVE).matcher(pointer), size=Pattern.compile("(?m)^size ([0-9]+)\\r?$").matcher(pointer);
        if(!oid.find()||!size.find())throw new IOException("Gitee LFS 指针无效");
        String hash=oid.group(1).toLowerCase(Locale.ROOT);long expected=Long.parseLong(size.group(1));
        if(expected>limit||expected>1024L*1024*1024)throw new IOException("Gitee LFS 文件超过 1GiB 或模型容量限制");
        Map<String,String> headers=new HashMap<>();headers.put("Accept","application/vnd.git-lfs+json");headers.put("Content-Type","application/vnd.git-lfs+json");
        if(!token.isEmpty()){
            if(config.optString("gitUsername").isEmpty())throw new IOException("Gitee LFS 认证需要填写 Git 用户名");
            headers.put("Authorization","Basic "+Base64.getEncoder().encodeToString((config.getString("gitUsername")+":"+token).getBytes(StandardCharsets.UTF_8)));
        }
        JSONObject body=new JSONObject().put("operation","download").put("transfers",new JSONArray().put("basic")).put("objects",new JSONArray().put(new JSONObject().put("oid",hash).put("size",expected)));
        ByteArrayOutputStream batch=new ByteArrayOutputStream();
        network.transfer("https://gitee.com/"+enc(config.getString("owner"))+"/"+enc(config.getString("repo"))+".git/info/lfs/objects/batch",headers,body.toString().getBytes(StandardCharsets.UTF_8),batch,1024*1024);
        JSONObject object=new JSONObject(new String(batch.toByteArray(),StandardCharsets.UTF_8)).getJSONArray("objects").getJSONObject(0);
        if(object.has("error")||!hash.equals(object.optString("oid"))||(object.has("size")&&expected!=object.getLong("size")))throw new IOException("Gitee LFS 对象响应无效");
        JSONObject action=object.getJSONObject("actions").getJSONObject("download");String address=action.getString("href");URI u=CodeupProvider.trusted(address);
        if(!downloadHost(u.getHost())||(!token.isEmpty()&&address.contains(token)))throw new IOException("Gitee LFS 下载地址无效");
        headers=new HashMap<>();JSONObject extra=action.optJSONObject("header");
        if(extra!=null)for(Iterator<String> keys=extra.keys();keys.hasNext();){
            String key=keys.next(),value=extra.getString(key),credential=value.regionMatches(true,0,"Basic ",0,6)?new String(Base64.getDecoder().decode(value.substring(6)),StandardCharsets.UTF_8):value;
            if((!token.isEmpty()&&credential.contains(token))||!key.matches("(?i)(Authorization|Range|Accept|X-[a-z0-9-]+)")||value.contains("\r")||value.contains("\n"))throw new IOException("Gitee LFS 下载头无效或包含仓库 Token");
            headers.put(key,value);
        }
        try(OutputStream out=new FileOutputStream(destination)){network.transfer(address,headers,null,out,expected);}
        if(destination.length()!=expected)throw new IOException("Gitee LFS 长度校验失败");
        MessageDigest digest=MessageDigest.getInstance("SHA-256");try(InputStream in=new FileInputStream(destination)){byte[] b=new byte[65536];int n;while((n=in.read(b))!=-1){if(Thread.currentThread().isInterrupted())throw new InterruptedIOException("下载已中断");digest.update(b,0,n);}}
        StringBuilder actual=new StringBuilder();for(byte b:digest.digest())actual.append(String.format(Locale.ROOT,"%02x",b&255));
        if(!hash.equals(actual.toString()))throw new IOException("Gitee LFS SHA-256 校验失败");
    }
}
