package com.assetviewer.android;

import org.json.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.*;
import java.util.regex.*;

/** Codeup OpenAPI + standard Git LFS, with pinned commits and scoped credentials. */
final class CodeupProvider {
    static boolean apiHost(String host) { return host.equals("openapi-rdc.aliyuncs.com") || host.matches("[a-z0-9-]+\\.devops\\.aliyuncs\\.com"); }
    static boolean downloadHost(String host) { return apiHost(host) || host.equals("codeup.aliyun.com") || host.matches("[a-z0-9.-]+\\.oss(-[a-z0-9-]+)?\\.aliyuncs\\.com"); }
    static String enc(String s) throws Exception { return URLEncoder.encode(s, "UTF-8").replace("+", "%20"); }
    static URI trusted(String address) throws Exception {
        URI u = new URI(address);
        if (!"https".equals(u.getScheme()) || u.getHost() == null || u.getPort() != -1 || u.getUserInfo() != null || u.getFragment() != null) throw new IOException("Codeup 仅支持官方 HTTPS 地址");
        return u;
    }
    static String endpoint(String address) throws Exception {
        URI u = trusted(address.isEmpty() ? "https://openapi-rdc.aliyuncs.com" : address);
        if (!apiHost(u.getHost()) || u.getQuery() != null || !(u.getPath().isEmpty() || u.getPath().equals("/"))) throw new IOException("请输入官方 Codeup API 接入点；Region 版请从实例详情复制访问域名");
        return "https://" + u.getHost();
    }
    static String safe(String path) throws Exception {
        if (path.isEmpty() || path.startsWith("/") || path.matches("(?s).*[\\\\\\x00-\\x1f?#].*")) throw new IOException("Codeup 路径无效");
        for (String part : path.split("/", -1)) if (part.isEmpty() || part.equals(".") || part.equals("..")) throw new IOException("Codeup 路径无效");
        return path;
    }
    static JSONObject parse(JSONObject input) throws Exception {
        String address = input.optString("repo").trim().replaceFirst("\\.git/?$", ""), base = endpoint(input.optString("apiEndpoint"));
        if (address.startsWith("https://")) {
            URI u = trusted(address);
            if (!(u.getHost().equals("codeup.aliyun.com") || u.getHost().matches("[a-z0-9-]+\\.devops\\.aliyuncs\\.com")) || u.getQuery() != null) throw new IOException("请输入 Codeup HTTPS 克隆链接或仓库 ID");
            address = u.getPath().replaceAll("^/|/$", "").replaceFirst("\\.git$", "");
            if (input.optString("apiEndpoint").isEmpty() && u.getHost().endsWith(".devops.aliyuncs.com")) base = endpoint("https://" + u.getHost());
        }
        safe(address);
        String org = input.optString("organizationId").trim();
        if (base.equals("https://openapi-rdc.aliyuncs.com") && !org.matches("[A-Za-z0-9_-]+")) throw new IOException("Codeup 中心版必须填写组织 ID；Region 版请填写实例接入点");
        String branch = input.optString("branch").trim(), sub = input.optString("subPath").trim().replaceAll("^/+|/+$", ""), user = input.optString("gitUsername").trim();
        if (branch.matches("(?s).*[\\x00-\\x1f].*") || user.matches("(?s).*[:\\x00-\\x1f].*")) throw new IOException("Codeup 分支或 Git 用户名无效");
        if (!sub.isEmpty()) safe(sub);
        int slash = address.lastIndexOf('/');
        return new JSONObject().put("provider", "codeup").put("apiEndpoint", base).put("organizationId", org).put("repositoryId", address)
            .put("owner", slash < 0 ? org.isEmpty() ? "Codeup" : org : address.substring(0, slash)).put("repo", address.substring(slash + 1))
            .put("branch", branch).put("subPath", sub).put("gitUsername", user);
    }
    static String apiBase(JSONObject config) throws Exception {
        String base = endpoint(config.getString("apiEndpoint"));
        return base + "/oapi/v1/codeup/" + (base.equals("https://openapi-rdc.aliyuncs.com") ? "organizations/" + enc(config.getString("organizationId")) + "/" : "") + "repositories";
    }
    static String api(JSONObject config) throws Exception {
        return apiBase(config) + "/" + enc(config.getString("repositoryId"));
    }
    static Object requestUrl(GitHubLibrary.Transport network, String fullUrl, String token) throws Exception {
        Map<String,String> headers = new HashMap<>(); headers.put("Accept", "application/json"); headers.put("x-yunxiao-token", token);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        network.transfer(fullUrl, headers, null, out, 48L * 1024 * 1024);
        Object result = new JSONTokener(new String(out.toByteArray(), StandardCharsets.UTF_8)).nextValue();
        if (result instanceof JSONObject) {
            JSONObject obj = (JSONObject) result;
            if (obj.has("success") && !obj.optBoolean("success")) throw new IOException("Codeup 请求未成功，请检查读取权限");
            if (obj.has("result")) return obj.get("result");
        }
        return result;
    }
    static Object request(GitHubLibrary.Transport network, JSONObject config, String token, String suffix) throws Exception {
        return requestUrl(network, api(config) + suffix, token);
    }
    private static String normPath(String value) {
        if (value == null) return "";
        return value.trim().replaceFirst("(?i)^https?://[^/]+/", "").replaceAll("^/+|/+$", "").replaceFirst("(?i)\\.git$", "").toLowerCase(Locale.ROOT);
    }
    private static JSONObject fetchRepoMeta(GitHubLibrary.Transport network, JSONObject config, String token) throws Exception {
        try {
            return (JSONObject) request(network, config, token, "");
        } catch (Exception first) {
            String rawId = config.optString("repositoryId");
            if (rawId.matches("\\d+") || first.getMessage() == null || !first.getMessage().contains("404")) throw first;
            String shortName = rawId.contains("/") ? rawId.substring(rawId.lastIndexOf('/') + 1) : rawId;
            if (rawId.toLowerCase(Locale.ROOT).startsWith("codeup/") && !shortName.isEmpty()) {
                String stripped = rawId.substring(7);
                try {
                    JSONObject meta = (JSONObject) requestUrl(network, apiBase(config) + "/" + enc(stripped), token);
                    config.put("repositoryId", meta.has("id") ? String.valueOf(meta.get("id")) : stripped);
                    return meta;
                } catch (Exception ignored) { }
            }
            Object listed = null;
            try {
                listed = requestUrl(network, apiBase(config) + "?search=" + enc(shortName) + "&perPage=100", token);
            } catch (Exception searchErr) {
                if (searchErr.getMessage() == null || !searchErr.getMessage().contains("404")) throw searchErr;
            }
            if (!(listed instanceof JSONArray) || ((JSONArray) listed).length() == 0) {
                listed = requestUrl(network, apiBase(config) + "?perPage=100", token);
            }
            if (!(listed instanceof JSONArray)) throw first;
            JSONArray arr = (JSONArray) listed;
            String c1 = normPath(rawId), c2 = normPath(rawId.replaceFirst("(?i)^codeup/", ""));
            String target = shortName.toLowerCase(Locale.ROOT);
            JSONObject match = null, fallback = null;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.getJSONObject(i);
                String pwn = normPath(item.optString("pathWithNamespace", item.optString("path_with_namespace")));
                String httpPath = normPath(item.optString("httpUrlToRepo", item.optString("http_url_to_repo")));
                String webPath = normPath(item.optString("webUrl", item.optString("web_url")));
                if ((!pwn.isEmpty() && (pwn.equals(c1) || pwn.equals(c2))) || (!httpPath.isEmpty() && (httpPath.equals(c1) || httpPath.equals(c2))) || (!webPath.isEmpty() && (webPath.equals(c1) || webPath.equals(c2)))) {
                    match = item; break;
                }
                if (fallback == null && (target.equals(item.optString("path").trim().toLowerCase(Locale.ROOT)) || target.equals(item.optString("name").trim().toLowerCase(Locale.ROOT)))) {
                    fallback = item;
                }
            }
            JSONObject chosen = match != null ? match : fallback;
            if (chosen == null || !chosen.has("id")) throw first;
            config.put("repositoryId", String.valueOf(chosen.get("id")));
            if (!chosen.optString("defaultBranch").isEmpty() && !chosen.optString("httpUrlToRepo").isEmpty()) return chosen;
            return (JSONObject) request(network, config, token, "");
        }
    }
    static String cloneUrl(JSONObject config, String value) throws Exception {
        URI u = trusted(value); String api = endpoint(config.getString("apiEndpoint"));
        if (u.getQuery() != null || !(api.equals("https://" + u.getHost()) || (api.equals("https://openapi-rdc.aliyuncs.com") && u.getHost().equals("codeup.aliyun.com")))) throw new IOException("Codeup 克隆地址不可信");
        safe(u.getPath().replaceAll("^/|/$", ""));
        return value.replaceFirst("/$", "").replaceFirst("\\.git$", "") + ".git";
    }
    static JSONObject scan(GitHubLibrary.Transport network, JSONObject config, String token) throws Exception {
        if (token.isEmpty()) throw new IOException("Codeup 必须填写个人访问令牌");
        JSONObject meta = fetchRepoMeta(network, config, token);
        String branch = config.optString("branch"); if (branch.isEmpty()) branch = meta.optString("defaultBranch");
        if (branch.isEmpty()) throw new IOException("Codeup 仓库没有默认分支");
        JSONObject commit = (JSONObject) request(network, config, token, "/branches/" + enc(branch));
        String revision = commit.getJSONObject("commit").getString("id");
        if (!revision.matches("[a-fA-F0-9]{40,64}")) throw new IOException("Codeup 分支提交无效");
        config.put("cloneUrl", cloneUrl(config, meta.getString("httpUrlToRepo"))).put("branch", branch).put("isPrivate", true);
        config.put("id", "codeup-" + UUID.nameUUIDFromBytes((api(config) + ":" + branch + ":" + config.getString("subPath")).getBytes(StandardCharsets.UTF_8))).put("label", config.getString("owner") + "/" + config.getString("repo"));
        Deque<String> queue = new ArrayDeque<>(); Set<String> seen = new HashSet<>(); queue.add(config.optString("subPath")); JSONArray entries = new JSONArray();
        while (!queue.isEmpty()) {
            if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException("扫描已中断");
            String dir = queue.remove(); if (!seen.add(dir) || seen.size() > 2000) throw new IOException("Codeup 目录重复或过多，请拆分仓库");
            Object value = request(network, config, token, "/files/tree?ref=" + enc(revision) + "&type=DIRECT&path=" + enc(dir));
            if (!(value instanceof JSONArray)) throw new IOException("Codeup 文件树格式无效");
            JSONArray children = (JSONArray) value;
            for (int i = 0; i < children.length(); i++) {
                JSONObject child = children.getJSONObject(i); String p = safe(child.getString("path"));
                if ((!dir.isEmpty() && !p.startsWith(dir + "/")) || p.substring(dir.isEmpty() ? 0 : dir.length() + 1).contains("/")) throw new IOException("Codeup 返回非直属目录项");
                if (child.optString("type").equals("tree")) queue.add(p);
                else if (child.optString("type").equals("blob") && !child.optString("mode").equals("120000")) entries.put(child);
                if (entries.length() + queue.size() > 100000) throw new IOException("Codeup 仓库过大");
            }
        }
        return new JSONObject().put("revision", revision).put("entries", entries);
    }
    static void download(GitHubLibrary.Transport network, JSONObject config, String token, String revision, String path, File destination, long limit) throws Exception {
        safe(path); JSONObject blob = (JSONObject) request(network, config, token, "/files/" + enc(path) + "?ref=" + enc(revision));
        String encoding = blob.optString("encoding", "base64"); if (!encoding.equals("base64") && !encoding.equals("text")) throw new IOException("Codeup 文件编码无效");
        byte[] bytes = encoding.equals("text") ? blob.getString("content").getBytes(StandardCharsets.UTF_8) : Base64.getMimeDecoder().decode(blob.getString("content"));
        if (bytes.length > 32 * 1024 * 1024) throw new IOException("Codeup 普通文件超过 32MiB，请改用 Git LFS");
        if (blob.has("size") && bytes.length != blob.getLong("size")) throw new IOException("Codeup 文件下载不完整");
        if (bytes.length > limit) throw new IOException("Codeup 文件超过模型容量限制");
        String pointer = bytes.length <= 2048 ? new String(bytes, StandardCharsets.UTF_8) : "";
        if (!pointer.startsWith("version https://git-lfs.github.com/spec/v1")) { Files.write(destination.toPath(), bytes); return; }
        Matcher oid = Pattern.compile("(?m)^oid sha256:([a-f0-9]{64})\\r?$", Pattern.CASE_INSENSITIVE).matcher(pointer), size = Pattern.compile("(?m)^size ([0-9]+)\\r?$").matcher(pointer);
        if (!oid.find() || !size.find()) throw new IOException("Codeup LFS 指针无效");
        String hash = oid.group(1).toLowerCase(Locale.ROOT); long expected = Long.parseLong(size.group(1));
        if (expected > limit || expected > 1024L * 1024 * 1024) throw new IOException("Codeup LFS 文件超过容量限制");
        if (config.optString("gitUsername").isEmpty()) throw new IOException("Codeup LFS 需要填写 Git 用户名和令牌仓库读取权限");
        Map<String,String> headers = new HashMap<>(); headers.put("Accept", "application/vnd.git-lfs+json"); headers.put("Content-Type", "application/vnd.git-lfs+json");
        headers.put("Authorization", "Basic " + Base64.getEncoder().encodeToString((config.getString("gitUsername") + ":" + token).getBytes(StandardCharsets.UTF_8)));
        JSONObject body = new JSONObject().put("operation", "download").put("transfers", new JSONArray().put("basic")).put("objects", new JSONArray().put(new JSONObject().put("oid", hash).put("size", expected)));
        ByteArrayOutputStream batch = new ByteArrayOutputStream(); network.transfer(cloneUrl(config, config.getString("cloneUrl")) + "/info/lfs/objects/batch", headers, body.toString().getBytes(StandardCharsets.UTF_8), batch, 1024 * 1024);
        JSONObject object = new JSONObject(new String(batch.toByteArray(), StandardCharsets.UTF_8)).getJSONArray("objects").getJSONObject(0);
        if (object.has("error") || !hash.equals(object.optString("oid")) || (object.has("size") && expected != object.getLong("size"))) throw new IOException("Codeup LFS 对象响应无效");
        JSONObject action = object.getJSONObject("actions").getJSONObject("download"); String address = action.getString("href"); URI u = trusted(address);
        if (!downloadHost(u.getHost())) throw new IOException("拒绝非 Codeup / OSS LFS 下载地址");
        headers = new HashMap<>(); JSONObject extra = action.optJSONObject("header");
        if (extra != null) for (Iterator<String> keys = extra.keys(); keys.hasNext();) {
            String key = keys.next(), value = extra.getString(key);
            String credentials = value.regionMatches(true, 0, "Basic ", 0, 6) ? new String(Base64.getDecoder().decode(value.substring(6)), StandardCharsets.UTF_8) : value;
            if (credentials.contains(token) || !key.matches("(?i)(Authorization|Range|Accept|X-Oss-[a-z-]+)") || value.contains("\r") || value.contains("\n")) throw new IOException("Codeup LFS 下载头无效，拒绝转发仓库令牌");
            headers.put(key, value);
        }
        try (OutputStream out = new FileOutputStream(destination)) { network.transfer(address, headers, null, out, expected); }
        if (destination.length() != expected) throw new IOException("Codeup LFS 文件长度校验失败");
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(destination)) { byte[] b = new byte[65536]; int n; while ((n = in.read(b)) != -1) { if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException("下载已中断"); digest.update(b, 0, n); } }
        StringBuilder actual = new StringBuilder(); for (byte b : digest.digest()) actual.append(String.format(Locale.ROOT, "%02x", b & 255));
        if (!hash.equals(actual.toString())) throw new IOException("Codeup LFS SHA-256 校验失败");
    }
}
