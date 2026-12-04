package com.assetviewer.android;

import org.json.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.regex.*;

/** Persistent repository index and per-model, transactional offline downloads. */
final class GitHubLibrary {
    interface Transport { long transfer(String url, Map<String, String> headers, byte[] body, OutputStream target, long limit) throws Exception; }
    interface Secrets { String seal(String plaintext) throws Exception; String open(String sealed) throws Exception; }
    interface Progress { void update(int done, int total, long bytes, String file); }
    private static final long FILE_LIMIT = 1024L * 1024 * 1024, MODEL_LIMIT = 4L * 1024 * 1024 * 1024;
    private final File stateFile, cache;
    private final Transport network;
    private final Secrets secrets;
    private final Object stateLock = new Object();
    private JSONArray repositories;
    Progress progress = (done, total, bytes, file) -> { };
    String progressModel = "";

    GitHubLibrary(File filesDir, Transport network, Secrets secrets) {
        stateFile = new File(filesDir, "github-state.json"); cache = new File(filesDir, "github-cache"); cache.mkdirs();
        this.network = network; this.secrets = secrets;
        try { repositories = new JSONObject(read(stateFile)).getJSONArray("repositories"); }
        catch (Exception e) { repositories = new JSONArray(); }
    }
    private static String read(File file) throws IOException { return new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8); }
    private void save() throws Exception {
        synchronized (stateLock) {
            File temporary = new File(stateFile.getParentFile(), "github-state.tmp");
            Files.write(temporary.toPath(), new JSONObject().put("repositories", repositories).toString().getBytes(StandardCharsets.UTF_8));
            Files.move(temporary.toPath(), stateFile.toPath(), StandardCopyOption.REPLACE_EXISTING);
        }
    }
    private static String enc(String value) { try { return URLEncoder.encode(value, "UTF-8").replace("+", "%20"); } catch (Exception e) { throw new IllegalArgumentException(e); } }
    private static String encodedPath(String path) { StringJoiner out = new StringJoiner("/"); for (String part : path.split("/")) out.add(enc(part)); return out.toString(); }
    private static String id(String text) { return UUID.nameUUIDFromBytes(text.getBytes(StandardCharsets.UTF_8)).toString(); }
    private static String dir(String path) { int i = path.lastIndexOf('/'); return i < 0 ? "" : path.substring(0, i); }
    private static String name(String path) { return path.substring(path.lastIndexOf('/') + 1); }
    private static String stem(String path) { return name(path).replaceFirst("(?i)\\.(model3?\\.json|atlas(\\.txt)?|skel(\\.bytes)?|json)$", ""); }

    static JSONObject parse(String raw, String branch, String subpath) throws Exception {
        String owner, repo; String input = raw.trim(); branch = branch.trim(); subpath = subpath.trim().replaceAll("^/+|/+$", "");
        if (input.startsWith("https://")) {
            URI uri = new URI(input);
            if (!"github.com".equalsIgnoreCase(uri.getHost()) || uri.getQuery() != null || uri.getFragment() != null || uri.getUserInfo() != null) throw new IOException("请输入 github.com 仓库链接");
            String[] parts = uri.getPath().replaceAll("^/+|/+$", "").split("/", 4);
            if (parts.length < 2) throw new IOException("仓库格式应为 owner/repo");
            owner = parts[0]; repo = parts[1];
            if (parts.length > 2) {
                if (!parts[2].equals("tree") || parts.length < 4) throw new IOException("请使用仓库链接或 /tree/分支/子目录 链接");
                String tail = parts[3];
                if (!branch.isEmpty() && (tail.equals(branch) || tail.startsWith(branch + "/"))) { if (subpath.isEmpty() && tail.length() > branch.length()) subpath = tail.substring(branch.length() + 1); }
                else { String[] rest = tail.split("/", 2); if (branch.isEmpty()) branch = rest[0]; if (subpath.isEmpty() && rest.length > 1) subpath = rest[1]; }
            }
        } else {
            String[] parts = input.split("/", -1); if (parts.length != 2) throw new IOException("仓库格式应为 owner/repo"); owner = parts[0]; repo = parts[1];
        }
        repo = repo.replaceFirst("\\.git$", "");
        if (!owner.matches("[A-Za-z0-9_.-]+") || !repo.matches("[A-Za-z0-9_.-]+") || owner.equals("..") || repo.equals("..")) throw new IOException("GitHub 仓库名无效");
        if (branch.contains("\n") || branch.contains("\r")) throw new IOException("分支无效");
        if (!subpath.isEmpty()) OfflineLibrary.safe(new File(System.getProperty("java.io.tmpdir")), subpath);
        return new JSONObject().put("owner", owner).put("repo", repo).put("branch", branch).put("subPath", subpath);
    }
    private String api(JSONObject repo) throws JSONException { return "https://api.github.com/repos/" + enc(repo.getString("owner")) + "/" + enc(repo.getString("repo")); }
    private Map<String, String> headers(JSONObject repo, String accept) throws Exception {
        Map<String, String> out = new HashMap<>(); out.put("Accept", accept); out.put("X-GitHub-Api-Version", "2022-11-28");
        String token = secrets.open(repo.optString("credential")); if (!token.isEmpty()) out.put("Authorization", "Bearer " + token); return out;
    }
    private JSONObject json(String url, Map<String, String> headers, JSONObject body) throws Exception {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        network.transfer(url, headers, body == null ? null : body.toString().getBytes(StandardCharsets.UTF_8), buffer, 32L * 1024 * 1024);
        return new JSONObject(new String(buffer.toByteArray(), StandardCharsets.UTF_8));
    }
    JSONObject connect(JSONObject input) throws Exception {
        String provider = input.optString("provider", "github");
        if (!provider.equals("github") && !provider.equals("codeup") && !provider.equals("gitee")) throw new IOException("不支持的仓库平台");
        JSONObject config = provider.equals("codeup") ? CodeupProvider.parse(input) : provider.equals("gitee") ? GiteeProvider.parse(input) : parse(input.getString("repo"), input.optString("branch"), input.optString("subPath"));
        String token = input.optString("token").trim(); if (token.matches("(?s).*[\\x00-\\x1f].*")) throw new IOException("Token 无效");
        config.put("credential", secrets.seal(token));
        JSONObject scanned = scan(config);
        synchronized (stateLock) {
            for (int i = 0; i < repositories.length(); i++) if (repositories.getJSONObject(i).getString("id").equals(scanned.getString("id"))) {
                repositories.put(i, scanned); save(); return sanitized(scanned);
            }
            repositories.put(scanned); save(); return sanitized(scanned);
        }
    }
    JSONObject rescan(String repository) throws Exception {
        JSONObject old = repository(repository), scanned = scan(new JSONObject(old.toString()));
        synchronized (stateLock) {
            for (int i = 0; i < repositories.length(); i++) if (repositories.getJSONObject(i).getString("id").equals(repository)) repositories.put(i, scanned);
            save();
        }
        return sanitized(scanned);
    }
    private JSONObject scan(JSONObject config) throws Exception {
        JSONArray entries;
        String revision;
        if (config.optString("provider").equals("codeup")) {
            JSONObject result = CodeupProvider.scan(network, config, secrets.open(config.optString("credential")));
            entries = result.getJSONArray("entries"); revision = result.getString("revision");
        } else if (config.optString("provider").equals("gitee")) {
            JSONObject result = GiteeProvider.scan(network, config, secrets.open(config.optString("credential")));
            entries = result.getJSONArray("entries"); revision = result.getString("revision");
        } else {
        Map<String, String> headers = headers(config, "application/vnd.github+json");
        JSONObject metadata = json(api(config), headers, null);
        String branch = config.optString("branch"); if (branch.isEmpty()) branch = metadata.getString("default_branch");
        config.put("branch", branch).put("isPrivate", metadata.optBoolean("private"));
        String repositoryId = "gh-" + id(config.getString("owner").toLowerCase(Locale.ROOT) + "/" + config.getString("repo").toLowerCase(Locale.ROOT) + ":" + branch + ":" + config.getString("subPath"));
        config.put("id", repositoryId).put("label", config.getString("owner") + "/" + config.getString("repo"));
        JSONObject commit = json(api(config) + "/commits/" + enc(branch), headers, null);
        revision = commit.getString("sha"); String treeSha = commit.getJSONObject("commit").getJSONObject("tree").getString("sha");
        JSONObject tree = json(api(config) + "/git/trees/" + enc(treeSha) + "?recursive=1", headers, null);
        entries = tree.getJSONArray("tree");
        if (tree.optBoolean("truncated")) {
            entries = new JSONArray(); Deque<String[]> queue = new ArrayDeque<>(); queue.add(new String[]{treeSha, ""}); int requests = 0;
            while (!queue.isEmpty()) {
                if (++requests > 2000 || entries.length() > 100000) throw new IOException("仓库过大，请指定更小的子目录或拆分仓库");
                String[] item = queue.remove(); JSONObject part = json(api(config) + "/git/trees/" + enc(item[0]), headers, null);
                if (part.optBoolean("truncated")) throw new IOException("GitHub 目录树被截断，请缩小仓库范围");
                JSONArray children = part.getJSONArray("tree");
                for (int i = 0; i < children.length(); i++) {
                    JSONObject child = children.getJSONObject(i); String p = item[1] + child.getString("path");
                    String scope = config.getString("subPath");
                    if (child.getString("type").equals("tree")) {
                        if (scope.isEmpty() || scope.equals(p) || scope.startsWith(p + "/") || p.startsWith(scope + "/")) queue.add(new String[]{child.getString("sha"), p + "/"});
                    }
                    else entries.put(new JSONObject(child.toString()).put("path", p));
                }
            }
        }
        }
        Map<String, JSONObject> blobs = new LinkedHashMap<>(); String sub = config.getString("subPath");
        for (int i = 0; i < entries.length(); i++) {
            JSONObject item = entries.getJSONObject(i); String p = item.getString("path");
            if (!item.getString("type").equals("blob") || item.optString("mode").equals("120000")) continue;
            OfflineLibrary.safe(cache, p); blobs.put(p, item);
        }
        JSONArray models = new JSONArray();
        for (String p : blobs.keySet()) {
            if (!sub.isEmpty() && !p.startsWith(sub + "/")) continue;
            String lower = p.toLowerCase(Locale.ROOT);
            if (lower.endsWith(".model3.json") || lower.endsWith(".model.json")) models.put(descriptor(config, p, "", revision));
            if (lower.endsWith(".atlas") || lower.endsWith(".atlas.txt")) {
                List<String> candidates = new ArrayList<>(); int atlasCount = 0;
                for (String candidate : blobs.keySet()) if (dir(candidate).equals(dir(p))) {
                    String n = candidate.toLowerCase(Locale.ROOT);
                    if (n.matches(".*\\.atlas(\\.txt)?$")) atlasCount++;
                    if (n.matches(".*\\.skel(\\.bytes)?$") || (n.endsWith(".json") && !n.matches(".*\\.(model3?|motion3?|physics3?|pose3?|exp3|cdi3)\\.json$"))) candidates.add(candidate);
                }
                String matched = null, prefix = stem(p).replaceFirst("(?i)[-_](pma|ess|pro|hd|sd)$", "");
                for (String candidate : candidates) if (stem(candidate).equalsIgnoreCase(stem(p))) { matched = candidate; break; }
                if (matched == null) for (String candidate : candidates) if (stem(candidate).replaceFirst("(?i)[-_](pma|ess|pro|hd|sd)$", "").equalsIgnoreCase(prefix)) { matched = candidate; break; }
                if (matched == null && atlasCount == 1 && candidates.size() == 1) matched = candidates.get(0);
                if (matched != null) models.put(descriptor(config, matched, p, revision));
            }
        }
        config.put("models", models).put("revision", revision).put("lastScanAt", java.time.Instant.now().toString());
        return config;
    }
    private JSONObject descriptor(JSONObject repo, String entry, String atlas, String revision) throws Exception {
        String modelId = "ghm-" + id(repo.getString("id") + ":" + entry + ":" + atlas), modelName = stem(entry);
        if (modelName.matches("(?i)(model|skeleton|spine|character|export)") && !dir(entry).isEmpty()) modelName = name(dir(entry));
        boolean live = atlas.isEmpty(), modern = entry.toLowerCase(Locale.ROOT).endsWith(".model3.json");
        JSONObject m = new JSONObject().put("id", modelId).put("name", modelName).put("engine", live ? "live2d" : "spine")
            .put("format", live ? modern ? "Live2D Cubism 4" : "Live2D Cubism 2" : "Spine")
            .put("cubismVersion", modern ? 4 : 2).put("source", "github").put("githubRepoId", repo.getString("id"))
            .put("provider", repo.optString("provider", "github")).put("rootLabel", (repo.optString("provider").equals("codeup") ? "Codeup" : repo.optString("provider").equals("gitee") ? "Gitee" : "GitHub") + " · " + repo.getString("label")).put("relPath", entry).put("relDir", dir(entry))
            .put("revision", revision).put("entryUrl", assetUrl(modelId, revision, entry)).put("meta", new JSONObject());
        if (!live) m.put("atlasPath", atlas).put("atlasUrl", assetUrl(modelId, revision, atlas)).put("isBinary", !entry.toLowerCase(Locale.ROOT).endsWith(".json"));
        return m;
    }
    private static String assetUrl(String id, String revision, String path) { return "/github-assets/" + id + "/" + revision + "/" + encodedPath(path); }
    private JSONObject repository(String id) throws Exception {
        synchronized (stateLock) {
            for (int i = 0; i < repositories.length(); i++) if (repositories.getJSONObject(i).getString("id").equals(id)) return new JSONObject(repositories.getJSONObject(i).toString());
        }
        throw new IOException("GitHub 仓库不存在");
    }
    JSONObject find(String id) throws Exception {
        synchronized (stateLock) {
            for (int r = 0; r < repositories.length(); r++) {
                JSONArray list = repositories.getJSONObject(r).getJSONArray("models");
                for (int i = 0; i < list.length(); i++) if (list.getJSONObject(i).getString("id").equals(id)) return new JSONObject(list.getJSONObject(i).toString());
            }
        }
        throw new IOException("GitHub 模型不存在，请重新扫描仓库");
    }
    private File modelDirectory(JSONObject m) throws Exception { return OfflineLibrary.safe(cache, m.getString("id") + "/" + m.getString("revision")); }
    private JSONObject completed(JSONObject m) {
        try {
            File directory = modelDirectory(m); JSONObject marker = new JSONObject(read(new File(directory, ".complete.json"))); JSONArray files = marker.getJSONArray("files");
            for (int i = 0; i < files.length(); i++) { JSONObject f = files.getJSONObject(i); File asset = OfflineLibrary.safe(directory, f.getString("path")); if (!asset.isFile() || asset.length() != f.getLong("size")) return null; }
            if (files.length() == 0) return null;
            return marker;
        } catch (Exception e) { return null; }
    }
    JSONArray models() throws Exception {
        List<JSONObject> copy = new ArrayList<>();
        synchronized (stateLock) {
            for (int r = 0; r < repositories.length(); r++) {
                JSONArray list = repositories.getJSONObject(r).getJSONArray("models");
                for (int i = 0; i < list.length(); i++) copy.add(new JSONObject(list.getJSONObject(i).toString()));
            }
        }
        JSONArray out = new JSONArray();
        for (JSONObject m : copy) {
            JSONObject marker = completed(m);
            out.put(new JSONObject((marker == null ? m : marker.getJSONObject("model")).toString()).put("cached", marker != null));
        }
        return out;
    }
    private JSONObject sanitized(JSONObject r) throws Exception {
        boolean hasToken = !r.optString("credential").isEmpty();
        return new JSONObject().put("id", r.getString("id")).put("owner", r.getString("owner")).put("repo", r.getString("repo"))
            .put("provider", r.optString("provider", "github")).put("apiEndpoint", r.optString("apiEndpoint")).put("organizationId", r.optString("organizationId")).put("repositoryId", r.optString("repositoryId")).put("gitUsername", r.optString("gitUsername"))
            .put("branch", r.getString("branch")).put("subPath", r.getString("subPath")).put("label", r.getString("label"))
            .put("hasToken", hasToken).put("tokenPreview", hasToken ? "••••••••" : "").put("isPrivate", r.optBoolean("isPrivate"))
            .put("modelCount", r.getJSONArray("models").length()).put("lastScanAt", r.optString("lastScanAt"));
    }
    JSONArray repos() throws Exception {
        JSONArray out = new JSONArray();
        synchronized (stateLock) {
            for (int i = 0; i < repositories.length(); i++) out.put(sanitized(repositories.getJSONObject(i)));
        }
        return out;
    }
    private static long[] stats(File f) { if (f.isFile()) return new long[]{1, f.length()}; long[] total = {0, 0}; File[] list = f.listFiles(); if (list != null) for (File child : list) { long[] s = stats(child); total[0] += s[0]; total[1] += s[1]; } return total; }
    JSONObject cacheStats() throws Exception { long[] s = stats(cache); return new JSONObject().put("fileCount", s[0]).put("totalBytes", s[1]); }
    File asset(String path) throws IOException { return OfflineLibrary.safe(cache, path); }

    private String resolve(String entry, String reference) throws Exception {
        if (reference.isEmpty() || reference.contains(":") || reference.contains("\\") || reference.startsWith("/")) throw new IOException("模型引用包含远程或绝对路径");
        Path root = cache.toPath().toAbsolutePath().normalize(), target = root.resolve(dir(entry)).resolve(reference).normalize();
        if (!target.startsWith(root) || target.equals(root)) throw new IOException("模型引用越过仓库根目录");
        String relative = root.relativize(target).toString().replace(File.separatorChar, '/'); OfflineLibrary.safe(cache, relative); return relative;
    }
    private void reference(Set<String> required, String entry, String value) throws Exception { if (!value.isEmpty()) required.add(resolve(entry, value)); }
    private void collectLive(JSONObject settings, String entry, Set<String> required) throws Exception {
        boolean modern = settings.optJSONObject("FileReferences") != null; JSONObject refs = modern ? settings.getJSONObject("FileReferences") : settings;
        for (String key : modern ? new String[]{"Moc", "Physics", "Pose", "DisplayInfo", "UserData"} : new String[]{"model", "physics", "pose"}) reference(required, entry, refs.optString(key));
        JSONArray textures = refs.optJSONArray(modern ? "Textures" : "textures");
        if (textures != null) for (int i = 0; i < textures.length(); i++) reference(required, entry, textures.getString(i));
        JSONArray expressions = refs.optJSONArray(modern ? "Expressions" : "expressions");
        if (expressions != null) for (int i = 0; i < expressions.length(); i++) reference(required, entry, expressions.getJSONObject(i).optString(modern ? "File" : "file"));
        JSONObject groups = refs.optJSONObject(modern ? "Motions" : "motions");
        if (groups != null) for (Iterator<String> keys = groups.keys(); keys.hasNext();) {
            JSONArray motions = groups.optJSONArray(keys.next()); if (motions == null) continue;
            for (int i = 0; i < motions.length(); i++) { JSONObject motion = motions.getJSONObject(i); reference(required, entry, motion.optString(modern ? "File" : "file")); reference(required, entry, motion.optString(modern ? "Sound" : "sound")); }
        }
    }
    private void downloadGitHubBlob(JSONObject repo, String revision, String path, File destination, long limit) throws Exception {
        String encoded = encodedPath(path);
        if (!repo.optBoolean("isPrivate", true)) {
            String raw = "https://raw.githubusercontent.com/" + enc(repo.getString("owner")) + "/" + enc(repo.getString("repo")) + "/" + enc(revision) + "/" + encoded;
            try (OutputStream out = new FileOutputStream(destination)) {
                network.transfer(raw, Collections.emptyMap(), null, out, limit);
                return;
            } catch (GitHubHttp.ResponseFailure e) {
                if (e.rateLimited || (e.status != 403 && e.status != 404 && e.status < 500)) throw e;
            } catch (UnknownHostException | ConnectException | SocketTimeoutException e) {
                if (Thread.currentThread().isInterrupted()) throw e;
            }
        }
        try (OutputStream out = new FileOutputStream(destination)) {
            network.transfer(api(repo) + "/contents/" + encoded + "?ref=" + enc(revision), headers(repo, "application/vnd.github.raw+json"), null, out, limit);
        }
    }

    private void download(JSONObject repo, String revision, String path, File destination, long limit) throws Exception {
        destination.getParentFile().mkdirs();
        if (repo.optString("provider").equals("gitee")) {
            GiteeProvider.download(network, repo, secrets.open(repo.optString("credential")), revision, path, destination, Math.min(FILE_LIMIT, limit));
            return;
        }
        if (repo.optString("provider").equals("codeup")) {
            CodeupProvider.download(network, repo, secrets.open(repo.optString("credential")), revision, path, destination, Math.min(FILE_LIMIT, limit));
            return;
        }
        downloadGitHubBlob(repo, revision, path, destination, Math.min(FILE_LIMIT, limit));
        if (destination.length() <= 2048) {
            String pointer = read(destination);
            if (pointer.startsWith("version https://git-lfs.github.com/spec/v1")) {
                Matcher oid = Pattern.compile("(?m)^oid sha256:([0-9a-f]{64})\\r?$").matcher(pointer), size = Pattern.compile("(?m)^size ([0-9]+)\\r?$").matcher(pointer);
                if (!oid.find() || !size.find()) throw new IOException("Git LFS 指针格式无效");
                String hash = oid.group(1); long expected = Long.parseLong(size.group(1));
                if (expected > FILE_LIMIT || expected > limit) throw new IOException("Git LFS 文件超过下载限制");
                Map<String, String> headers = new HashMap<>(); headers.put("Accept", "application/vnd.git-lfs+json"); headers.put("Content-Type", "application/vnd.git-lfs+json");
                String token = secrets.open(repo.optString("credential"));
                if (!token.isEmpty()) headers.put("Authorization", "Basic " + Base64.getEncoder().encodeToString(("x-access-token:" + token).getBytes(StandardCharsets.UTF_8)));
                JSONObject body = new JSONObject().put("operation", "download").put("transfers", new JSONArray().put("basic")).put("objects", new JSONArray().put(new JSONObject().put("oid", hash).put("size", expected)));
                JSONObject action = null;
                try {
                    JSONObject batch = json("https://github.com/" + enc(repo.getString("owner")) + "/" + enc(repo.getString("repo")) + ".git/info/lfs/objects/batch", headers, body);
                    JSONObject object = batch.getJSONArray("objects").getJSONObject(0);
                    if (object.has("error")) throw new IOException("Git LFS 对象不可用，请检查仓库 LFS 配额和读取权限");
                    action = object.getJSONObject("actions").getJSONObject("download");
                } catch (Exception e) {
                    if (repo.optBoolean("isPrivate", true) || Thread.currentThread().isInterrupted() ||
                        (e instanceof GitHubHttp.ResponseFailure && ((GitHubHttp.ResponseFailure) e).rateLimited)) throw e;
                    // Public repositories can also download LFS objects from GitHub's media endpoint.
                }
                Map<String, String> actionHeaders = new HashMap<>();
                String address;
                if (action != null) {
                    JSONObject extra = action.optJSONObject("header");
                    if (extra != null) for (Iterator<String> keys = extra.keys(); keys.hasNext();) { String key = keys.next(); actionHeaders.put(key, extra.getString(key)); }
                    address = action.getString("href");
                } else address = "https://media.githubusercontent.com/media/" + enc(repo.getString("owner")) + "/" + enc(repo.getString("repo")) + "/" + enc(revision) + "/" + encodedPath(path);
                try (OutputStream out = new FileOutputStream(destination)) { network.transfer(address, actionHeaders, null, out, expected); }
                if (destination.length() != expected) throw new IOException("Git LFS 下载大小不匹配");
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                try (InputStream input = new FileInputStream(destination)) { byte[] buffer = new byte[65536]; int n; while ((n = input.read(buffer)) != -1) digest.update(buffer, 0, n); }
                StringBuilder actual = new StringBuilder(); for (byte b : digest.digest()) actual.append(String.format(Locale.ROOT, "%02x", b & 255));
                if (!hash.equals(actual.toString())) throw new IOException("Git LFS 下载校验失败");
            }
        }
        if (destination.length() > limit || destination.length() > FILE_LIMIT) throw new IOException("GitHub 文件超过下载容量限制");
    }
    JSONObject prepare(String id) throws Exception {
        if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException("下载已中断");
        JSONObject model = find(id), cached = completed(model);
        if (cached != null) return cached.getJSONObject("model").put("cached", true);
        JSONObject repo = repository(model.getString("githubRepoId")); String revision = model.getString("revision"), entry = model.getString("relPath");
        progressModel = id;
        File staging = new File(cache, ".staging-" + UUID.randomUUID()); staging.mkdirs();
        try {
            Set<String> required = new LinkedHashSet<>(); required.add(entry);
            progress.update(0, 1, 0, entry);
            download(repo, revision, entry, OfflineLibrary.safe(staging, entry), MODEL_LIMIT);
            if (model.getString("engine").equals("live2d")) collectLive(new JSONObject(read(OfflineLibrary.safe(staging, entry))), entry, required);
            else {
                String atlas = model.getString("atlasPath"); required.add(atlas);
                download(repo, revision, atlas, OfflineLibrary.safe(staging, atlas), MODEL_LIMIT - OfflineLibrary.safe(staging, entry).length());
                boolean pageExpected = true;
                for (String raw : read(OfflineLibrary.safe(staging, atlas)).replace("\uFEFF", "").split("\\r?\\n")) {
                    String line = raw.trim();
                    if (line.isEmpty()) { pageExpected = true; continue; }
                    if (pageExpected) { reference(required, atlas, line); pageExpected = false; }
                }
                String version;
                if (model.getBoolean("isBinary")) {
                    byte[] bytes = new byte[128]; int n; try (InputStream input = new FileInputStream(OfflineLibrary.safe(staging, entry))) { n = input.read(bytes); }
                    Matcher m = Pattern.compile("([34]\\.\\d+\\.\\d+)").matcher(new String(bytes, 0, Math.max(0, n), StandardCharsets.ISO_8859_1)); version = m.find() ? m.group(1) : "4.2";
                } else version = new JSONObject(read(OfflineLibrary.safe(staging, entry))).getJSONObject("skeleton").optString("spine", "4.2");
                String[] parts = version.split("\\."); String minor = parts[0] + "." + parts[1];
                if (!Arrays.asList("3.8", "4.0", "4.1", "4.2").contains(minor)) throw new IOException("暂不支持 Spine " + version);
                model.put("spineVersion", version).put("spineMinor", minor).put("format", "Spine " + minor);
            }
            if (required.size() > 5000) throw new IOException("单个 GitHub 模型引用超过 5000 个文件");
            long bytes = 0; int done = 0; JSONArray manifest = new JSONArray();
            for (String file : required) {
                if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException("下载已中断");
                File target = OfflineLibrary.safe(staging, file);
                progress.update(done, required.size(), bytes, file);
                if (!target.exists()) download(repo, revision, file, target, MODEL_LIMIT - bytes);
                bytes += target.length(); if (bytes > MODEL_LIMIT) throw new IOException("模型下载超过 4 GB 限制");
                manifest.put(new JSONObject().put("path", file).put("size", target.length())); done++;
                progress.update(done, required.size(), bytes, file);
            }
            if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException("下载已中断");
            model.put("cached", true).put("meta", new JSONObject().put("fileCount", manifest.length()).put("totalBytes", bytes));
            Files.write(new File(staging, ".complete.json").toPath(), new JSONObject().put("model", model).put("files", manifest).toString().getBytes(StandardCharsets.UTF_8));
            File destination = modelDirectory(model); destination.getParentFile().mkdirs();
            if (destination.exists()) { OfflineLibrary.delete(destination); if (destination.exists()) throw new IOException("无法替换模型缓存"); }
            if (!staging.renameTo(destination)) throw new IOException("无法保存 GitHub 离线缓存");
            File[] previous = destination.getParentFile().listFiles(); if (previous != null) for (File old : previous) if (!old.equals(destination)) OfflineLibrary.delete(old);
            return model;
        } finally { if (staging.exists()) OfflineLibrary.delete(staging); }
    }
    JSONObject files(String id) throws Exception {
        JSONObject model = find(id), marker = completed(model); JSONArray out = new JSONArray();
        if (marker == null) throw new IOException("请先打开模型，下载完整离线缓存");
        JSONArray manifest = marker.getJSONArray("files");
        for (int i = 0; i < manifest.length(); i++) {
            JSONObject f = manifest.getJSONObject(i); String p = f.getString("path"), lower = p.toLowerCase(Locale.ROOT);
            String kind = lower.endsWith(".json") ? "json" : lower.matches(".*\\.(png|jpg|jpeg|webp)$") ? "image" : lower.matches(".*\\.(atlas|txt)$") ? "text" : "binary";
            out.put(new JSONObject().put("name", name(p)).put("relPath", p).put("size", f.getLong("size")).put("kind", kind).put("url", assetUrl(id, model.getString("revision"), p)));
        }
        return new JSONObject().put("files", out);
    }
    JSONObject clear(String repositoryId, String modelId) throws Exception {
        long count = 0, bytes = 0; JSONArray list = models(); Set<String> targets = new HashSet<>();
        for (int i = 0; i < list.length(); i++) {
            JSONObject m = list.getJSONObject(i);
            if (repositoryId != null && !repositoryId.equals(m.getString("githubRepoId"))) continue;
            if (modelId != null && !modelId.equals(m.getString("id"))) continue;
            targets.add(m.getString("id"));
        }
        // Include older revisions and models removed from the latest remote tree.
        File[] cached = cache.listFiles();
        if (cached != null) for (File directory : cached) if (directory.isDirectory()) {
            if (modelId != null) { if (modelId.equals(directory.getName())) targets.add(directory.getName()); continue; }
            if (repositoryId == null) { targets.add(directory.getName()); continue; }
            File[] versions = directory.listFiles();
            if (versions != null) for (File version : versions) {
                try {
                    JSONObject marker = new JSONObject(read(new File(version, ".complete.json")));
                    if (repositoryId.equals(marker.getJSONObject("model").getString("githubRepoId"))) targets.add(directory.getName());
                } catch (Exception ignored) { }
            }
        }
        for (String target : targets) {
            File directory = OfflineLibrary.safe(cache, target); long[] size = stats(directory); OfflineLibrary.delete(directory);
            if (directory.exists()) throw new IOException("清理 GitHub 缓存失败"); count += size[0]; bytes += size[1];
        }
        return new JSONObject().put("cached", false).put("cache", cacheStats()).put("removedFiles", count).put("freedBytes", bytes);
    }
    JSONObject clearModels(Set<String> modelIds) throws Exception {
        long count = 0, bytes = 0;
        for (String modelId : modelIds) {
            if (modelId == null || modelId.isEmpty()) continue;
            JSONObject part = clear(null, modelId);
            count += part.getLong("removedFiles");
            bytes += part.getLong("freedBytes");
        }
        return new JSONObject().put("ok", true).put("count", modelIds.size()).put("cached", false)
            .put("cache", cacheStats()).put("removedFiles", count).put("freedBytes", bytes);
    }
    void removeRepository(String id) throws Exception {
        repository(id); clear(id, null);
        synchronized (stateLock) {
            JSONArray remaining = new JSONArray();
            for (int i = 0; i < repositories.length(); i++) if (!repositories.getJSONObject(i).getString("id").equals(id)) remaining.put(repositories.get(i));
            repositories = remaining; save();
        }
    }
}
