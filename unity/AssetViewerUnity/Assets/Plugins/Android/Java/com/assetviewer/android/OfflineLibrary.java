package com.assetviewer.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.util.Base64;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.*;
import java.util.regex.*;

/** All API operations are serialized by MainActivity's worker. Model bytes stay on disk. */
public class OfflineLibrary {
    final File root;
    private final File thumbs;
    private final SharedPreferences prefs;
    final GitHubLibrary github;
    OfflineLibrary(Context context) {
        this(context, new GitHubHttp(), new AndroidTokenVault(context));
    }
    OfflineLibrary(Context context, GitHubLibrary.Transport transport, GitHubLibrary.Secrets secrets) {
        root = new File(context.getFilesDir(), "models"); root.mkdirs();
        thumbs = new File(context.getFilesDir(), "thumbnails"); thumbs.mkdirs();
        prefs = context.getSharedPreferences("library", Context.MODE_PRIVATE);
        github = new GitHubLibrary(context.getFilesDir(), transport, secrets);
    }

    static File safe(File root, String relative) throws IOException {
        if (relative == null || relative.isEmpty() || relative.startsWith("/") || relative.contains("\\") || relative.contains(":")) throw new IOException("无效文件路径");
        for (String part : relative.split("/")) if (part.equals("..") || part.equals(".")) throw new IOException("不允许越界路径");
        File target = new File(root, relative).getCanonicalFile();
        if (!target.getPath().startsWith(root.getCanonicalPath() + File.separator)) throw new IOException("文件路径越界");
        return target;
    }
    File asset(String path) throws IOException {
        return path.startsWith("thumbs/") ? safe(thumbs, path.substring(7)) : safe(root, path);
    }
    static void delete(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) delete(child);
        file.delete();
    }
    private Set<String> set(String key) { return new HashSet<>(prefs.getStringSet(key, Collections.emptySet())); }
    private void saveSet(String key, Set<String> values) throws IOException {
        if (!prefs.edit().putStringSet(key, values).commit()) throw new IOException("保存本地配置失败");
    }
    private static JSONObject json(File f) {
        try { if (f.length() > 32L * 1024 * 1024) return null; return new JSONObject(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8)); }
        catch (Exception e) { return null; }
    }
    private static String relative(File base, File f) { return base.toPath().relativize(f.toPath()).toString().replace(File.separatorChar, '/'); }
    private static String url(String pack, String path) { return "/assets/" + pack + "/" + Uri.encode(path, "/"); }
    private static String base(String name) { return name.replaceFirst("(?i)\\.(model3?\\.json|atlas(\\.txt)?|skel(\\.bytes)?|json)$", ""); }
    private static File reference(File packageRoot, File entryDir, String value) throws IOException {
        if (value.isEmpty() || value.startsWith("/") || value.contains("\\") || value.contains(":")) throw new IOException("无效模型引用");
        File target = new File(entryDir, value).getCanonicalFile();
        if (!target.getPath().startsWith(packageRoot.getCanonicalPath() + File.separator)) throw new IOException("模型引用越界");
        return target;
    }

    JSONArray scan(File directory, String pack, boolean includeThumb) throws JSONException {
        JSONArray result = new JSONArray();
        walk(directory, directory, pack, result, includeThumb, 0);
        return result;
    }
    private void walk(File baseDir, File dir, String pack, JSONArray out, boolean includeThumb, int depth) throws JSONException {
        if (depth > 32) return;
        File[] files = dir.listFiles();
        if (files == null) return;
        Arrays.sort(files, Comparator.comparing(File::getName));
        for (File f : files) {
            if (f.isDirectory() || f.getName().startsWith(".")) continue;
            String name = f.getName().toLowerCase(Locale.ROOT);
            if (name.endsWith(".model3.json") || name.endsWith(".model.json")) {
                JSONObject settings = json(f);
                if (settings == null) continue;
                boolean modern = name.endsWith(".model3.json");
                JSONObject refs = modern ? settings.optJSONObject("FileReferences") : settings;
                if (refs == null || refs.optString(modern ? "Moc" : "model").isEmpty()) continue;
                // Require local moc and textures so an incomplete import fails clearly.
                try {
                    if (!reference(baseDir, dir, refs.getString(modern ? "Moc" : "model")).isFile()) continue;
                    JSONArray textures = refs.optJSONArray(modern ? "Textures" : "textures");
                    if (textures != null) {
                        boolean complete = true;
                        for (int i = 0; i < textures.length(); i++) if (!reference(baseDir, dir, textures.getString(i)).isFile()) complete = false;
                        if (!complete) continue;
                    }
                    JSONObject model = model(baseDir, f, pack, "live2d", modern ? "Live2D Cubism 4" : "Live2D Cubism 2", "", includeThumb);
                    model.put("cubismVersion", modern ? 4 : 2);
                    JSONObject meta = model.getJSONObject("meta");
                    meta.put("textures", textures == null ? 0 : textures.length());
                    JSONArray expressions = refs.optJSONArray(modern ? "Expressions" : "expressions");
                    meta.put("expressions", expressions == null ? 0 : expressions.length());
                    JSONObject motions = refs.optJSONObject(modern ? "Motions" : "motions");
                    int motionCount = 0;
                    if (motions != null) for (Iterator<String> it = motions.keys(); it.hasNext();) { JSONArray list = motions.optJSONArray(it.next()); if (list != null) motionCount += list.length(); }
                    meta.put("motions", motionCount);
                    if (textures != null && textures.length() > 0) model.put("previewUrl", url(pack, relative(baseDir, reference(baseDir, dir, textures.getString(0)))));
                    out.put(model);
                } catch (IOException e) { /* Do not index unsafe or incomplete references. */ }
            }
            if (name.endsWith(".atlas") || name.endsWith(".atlas.txt")) {
                File skeleton = matchSkeleton(files, f);
                if (skeleton == null) continue;
                boolean binary = !skeleton.getName().toLowerCase(Locale.ROOT).endsWith(".json");
                JSONObject settings = binary ? null : json(skeleton);
                if (!binary && (settings == null || settings.optJSONObject("skeleton") == null)) continue;
                String version = "";
                if (binary) {
                    try (InputStream input = new FileInputStream(skeleton)) {
                        byte[] header = new byte[128]; int n = input.read(header);
                        Matcher m = Pattern.compile("([34]\\.\\d+\\.\\d+)").matcher(new String(header, 0, Math.max(0, n), StandardCharsets.ISO_8859_1));
                        if (m.find()) version = m.group(1);
                    } catch (IOException ignored) { }
                } else version = settings.getJSONObject("skeleton").optString("spine", "");
                String[] parts = version.split("\\.");
                String minor = parts.length >= 2 ? parts[0] + "." + parts[1] : "4.2";
                JSONObject model = model(baseDir, skeleton, pack, "spine", "Spine " + minor, relative(baseDir, f), includeThumb);
                model.put("atlasUrl", url(pack, relative(baseDir, f))).put("isBinary", binary).put("spineVersion", version).put("spineMinor", minor);
                JSONObject meta = model.getJSONObject("meta");
                meta.put("atlas", f.getName()).put("binary", binary);
                if (settings != null) {
                    JSONObject animations = settings.optJSONObject("animations");
                    Object skins = settings.opt("skins");
                    meta.put("animations", animations == null ? 0 : animations.length());
                    meta.put("skins", skins instanceof JSONArray ? ((JSONArray) skins).length() : skins instanceof JSONObject ? ((JSONObject) skins).length() : 0);
                }
                out.put(model);
            }
        }
        for (File f : files) if (f.isDirectory() && !f.getName().startsWith(".") && !f.getName().equals("__MACOSX")) walk(baseDir, f, pack, out, includeThumb, depth + 1);
    }
    private File matchSkeleton(File[] files, File atlas) {
        String prefix = base(atlas.getName()).toLowerCase(Locale.ROOT);
        List<File> candidates = new ArrayList<>(); int atlasCount = 0;
        for (File f : files) {
            String n = f.getName().toLowerCase(Locale.ROOT);
            if (n.matches(".*\\.atlas(\\.txt)?$")) atlasCount++;
            if (!f.isFile()) continue;
            if (n.matches(".*\\.skel(\\.bytes)?$")) candidates.add(f);
            else if (n.endsWith(".json") && !n.matches(".*\\.(model3?|motion3|physics3|exp3|cdi3)\\.json$")) {
                JSONObject data = json(f);
                if (data != null && data.optJSONObject("skeleton") != null) candidates.add(f);
            }
        }
        for (File f : candidates) if (base(f.getName()).equalsIgnoreCase(prefix)) return f;
        String shortPrefix = prefix.replaceFirst("[-_](pma|ess|pro|hd|sd)$", "");
        for (File f : candidates) if (base(f.getName()).toLowerCase(Locale.ROOT).replaceFirst("[-_](pma|ess|pro|hd|sd)$", "").equals(shortPrefix)) return f;
        return atlasCount == 1 && candidates.size() == 1 ? candidates.get(0) : null;
    }
    private JSONObject model(File baseDir, File f, String pack, String engine, String format, String atlas, boolean includeThumb) throws JSONException {
        String rel = relative(baseDir, f);
        String id = UUID.nameUUIDFromBytes((pack + ":" + rel + ":" + atlas).getBytes(StandardCharsets.UTF_8)).toString();
        String name = base(f.getName());
        if (name.matches("(?i)(model|skeleton|spine|character|char|export)")) name = f.getParentFile().getName();
        long[] stats = stats(f.getParentFile());
        JSONObject model = new JSONObject().put("id", id).put("name", name).put("engine", engine).put("format", format)
            .put("source", "local").put("rootKey", pack).put("rootLabel", "手机离线库").put("deletable", true)
            .put("relPath", rel).put("relDir", relative(baseDir, f.getParentFile())).put("entryUrl", url(pack, rel))
            .put("meta", new JSONObject().put("fileCount", stats[0]).put("totalBytes", stats[1]));
        if (includeThumb) {
            File thumbnail = new File(thumbs, id + ".webp");
            if (thumbnail.isFile()) model.put("thumbUrl", "/assets/thumbs/" + thumbnail.getName() + "?v=" + thumbnail.lastModified());
        }
        return model;
    }
    private static long[] stats(File f) {
        if (f.isFile()) return new long[]{1, f.length()};
        long[] value = {0, 0}; File[] children = f.listFiles();
        if (children != null) for (File child : children) { long[] s = stats(child); value[0] += s[0]; value[1] += s[1]; }
        return value;
    }
    private JSONArray catalog(boolean includeHidden) throws Exception {
        JSONArray out = new JSONArray(); Set<String> hidden = set("hidden"); File[] packs = root.listFiles();
        if (packs != null) for (File pack : packs) if (pack.isDirectory()) {
            JSONArray models = scan(pack, pack.getName(), true);
            for (int i = 0; i < models.length(); i++) if (includeHidden || !hidden.contains(models.getJSONObject(i).getString("id"))) out.put(models.get(i));
        }
        JSONArray remote = github.models();
        for (int i = 0; i < remote.length(); i++) {
            JSONObject model = remote.getJSONObject(i);
            File thumbnail = new File(thumbs, model.getString("id") + ".webp");
            if (thumbnail.isFile()) model.put("thumbUrl", "/assets/thumbs/" + thumbnail.getName() + "?v=" + thumbnail.lastModified());
            out.put(model);
        }
        return out;
    }
    private JSONObject state() throws Exception {
        return new JSONObject().put("models", catalog(false)).put("favorites", new JSONArray(set("favorites")))
            .put("customDirs", new JSONArray()).put("githubRepos", github.repos()).put("githubCache", github.cacheStats()).put("hiddenCount", set("hidden").size());
    }
    private JSONObject find(String id) throws Exception {
        JSONArray all = catalog(true);
        for (int i = 0; i < all.length(); i++) if (all.getJSONObject(i).getString("id").equals(id)) return all.getJSONObject(i);
        throw new IOException("模型不存在，请刷新资源库");
    }
    private void files(File base, File current, String pack, JSONArray out) throws JSONException {
        File[] children = current.listFiles(); if (children == null) return;
        for (File f : children) {
            if (f.isDirectory()) files(base, f, pack, out);
            else {
                String rel = relative(base, f), name = f.getName().toLowerCase(Locale.ROOT);
                String kind = name.endsWith(".json") ? "json" : name.matches(".*\\.(png|webp|jpg|jpeg)$") ? "image" : name.matches(".*\\.(txt|atlas)$") ? "text" : "binary";
                out.put(new JSONObject().put("name", f.getName()).put("relPath", rel).put("size", f.length()).put("kind", kind).put("url", url(pack, rel)));
            }
        }
    }
    private JSONObject remove(JSONArray ids, boolean permanent) throws Exception {
        JSONArray all = catalog(true);
        Set<String> selected = new HashSet<>(), packs = new HashSet<>(), hidden = set("hidden");
        for (int i = 0; i < ids.length(); i++) { String id = ids.getString(i); JSONObject model = find(id); if (model.getString("source").equals("github")) throw new IOException("请通过 GitHub 仓库或缓存管理移除该模型"); selected.add(id); packs.add(model.getString("rootKey")); }
        hidden.addAll(selected); saveSet("hidden", hidden);
        long count = 0, bytes = 0;
        if (permanent) for (String pack : packs) {
            // A package may contain shared textures/motions. Release it only when every model is removed.
            boolean shared = false;
            for (int i = 0; i < all.length(); i++) { JSONObject m = all.getJSONObject(i); if (pack.equals(m.getString("rootKey")) && !hidden.contains(m.getString("id"))) shared = true; }
            if (shared) continue;
            File dir = safe(root, pack); long[] size = stats(dir); delete(dir);
            if (dir.exists()) throw new IOException("删除文件未完成");
            count += size[0]; bytes += size[1];
            Set<String> favorites = set("favorites");
            for (int i = 0; i < all.length(); i++) {
                JSONObject model = all.getJSONObject(i);
                if (!pack.equals(model.getString("rootKey"))) continue;
                String id = model.getString("id"); hidden.remove(id); favorites.remove(id);
                File thumbnail = safe(thumbs, id + ".webp"); if (thumbnail.exists()) thumbnail.delete();
            }
            saveSet("hidden", hidden); saveSet("favorites", favorites);
        }
        return state().put("mode", count > 0 ? "delete" : "hide").put("removedFiles", count).put("freedBytes", bytes);
    }
    String request(String route, String method, String body) {
        int status = 200;
        JSONObject result;
        try {
            Uri uri = Uri.parse(route); String path = uri.getPath();
            JSONObject data = body == null || body.isEmpty() ? new JSONObject() : new JSONObject(body);
            if ((path.equals("/api/models") && method.equals("GET")) || path.equals("/api/rescan")) result = state();
            else if (path.equals("/api/cache/clear-all") && method.equals("POST")) {
                github.clear(null, null);
                delete(thumbs);
                if (thumbs.exists() || !thumbs.mkdirs()) throw new IOException("清理缩略图缓存失败，请重试");
                File[] temporary = root.getParentFile().listFiles();
                if (temporary != null) for (File file : temporary) if (file.getName().startsWith("staging-")) {
                    File target = safe(root.getParentFile(), file.getName()); delete(target);
                    if (target.exists()) throw new IOException("清理临时导入缓存失败，请重试");
                }
                result = state().put("ok", true).put("cache", github.cacheStats());
            }
            else if (path.equals("/api/upload/limits")) result = new JSONObject().put("files", 5000).put("fileSize", 250L * 1024 * 1024);
            else if (path.equals("/api/github/repos") && method.equals("GET")) result = new JSONObject().put("repos", github.repos()).put("cache", github.cacheStats());
            else if (path.equals("/api/github/repos") && method.equals("POST")) {
                JSONObject repo = github.connect(data);
                result = state().put("repos", github.repos()).put("cache", github.cacheStats()).put("repo", repo).put("discoveredCount", repo.getInt("modelCount"));
            } else if (path.matches("/api/github/repos/[^/]+/scan") && method.equals("POST")) {
                JSONObject repo = github.rescan(path.split("/")[4]);
                result = state().put("repos", github.repos()).put("cache", github.cacheStats()).put("discoveredCount", repo.getInt("modelCount"));
            } else if (path.matches("/api/github/repos/[^/]+") && method.equals("DELETE")) {
                github.removeRepository(path.split("/")[4]); result = state().put("repos", github.repos()).put("cache", github.cacheStats());
            } else if (path.equals("/api/github/cache/clear") && method.equals("POST")) {
                result = github.clear(data.has("repoId") ? data.getString("repoId") : null, null);
            } else if (path.equals("/api/models/clear-cache-batch") && method.equals("POST")) {
                JSONArray raw = data.optJSONArray("modelIds");
                Set<String> ids = new LinkedHashSet<>();
                if (raw != null) for (int i = 0; i < raw.length(); i++) ids.add(raw.getString(i));
                result = github.clearModels(ids).put("models", catalog(false));
            } else if (path.matches("/api/models/[^/]+/cache") && method.equals("DELETE")) {
                result = github.clear(null, path.split("/")[3]);
            } else if (path.matches("/api/models/[^/]+/prefetch") && method.equals("POST")) {
                result = new JSONObject().put("model", github.prepare(path.split("/")[3]));
            }
            else if (path.equals("/api/favorites")) {
                String id = data.getString("id"); find(id); Set<String> favorites = set("favorites"); boolean added = favorites.add(id);
                if (!added) favorites.remove(id); saveSet("favorites", favorites);
                result = new JSONObject().put("favorites", new JSONArray(favorites)).put("favorited", added);
            } else if (path.equals("/api/models/restore-hidden")) { saveSet("hidden", new HashSet<>()); result = state(); }
            else if (path.equals("/api/models/remove-batch")) {
                result = remove(data.getJSONArray("modelIds"), data.optBoolean("deleteFiles", false));
            } else if (path.matches("/api/models/ghm-[^/]+/files")) {
                result = github.files(path.split("/")[3]);
            } else if (path.matches("/api/models/[^/]+/files")) {
                JSONObject model = find(path.split("/")[3]); String pack = model.getString("rootKey");
                File baseDir = safe(root, pack); File current = model.getString("relDir").isEmpty() ? baseDir : safe(baseDir, model.getString("relDir"));
                JSONArray list = new JSONArray(); files(baseDir, current, pack, list); result = new JSONObject().put("files", list);
            } else if (path.matches("/api/models/[^/]+/thumbnail")) {
                String id = path.split("/")[3]; find(id); String image = data.getString("dataUrl");
                if (!image.matches("^data:image/(webp|png);base64,[A-Za-z0-9+/=\\r\\n]+$") || image.length() > 2 * 1024 * 1024) throw new IOException("缩略图格式无效或超过 2 MB");
                byte[] decoded = Base64.decode(image.substring(image.indexOf(',') + 1), Base64.DEFAULT);
                File target = safe(thumbs, id + ".webp");
                try (OutputStream out = new FileOutputStream(target)) { out.write(decoded); }
                result = new JSONObject().put("thumbUrl", "/assets/thumbs/" + target.getName() + "?v=" + target.lastModified());
            } else if (path.matches("/api/models/[^/]+") && method.equals("DELETE")) {
                result = remove(new JSONArray().put(path.split("/")[3]), "1".equals(uri.getQueryParameter("deleteFiles")));
            } else { status = 501; result = new JSONObject().put("error", "此功能仅在桌面版提供。Android 离线版支持本地模型导入与预览。"); }
        } catch (Exception e) {
            status = 400; result = new JSONObject(); try { result.put("error", e.getMessage() == null ? "本地操作失败" : e.getMessage()); } catch (JSONException ignored) { }
        }
        try { return new JSONObject().put("status", status).put("body", result).toString(); }
        catch (JSONException e) { return "{\"status\":500,\"body\":{\"error\":\"本地操作失败\"}}"; }
    }
}
