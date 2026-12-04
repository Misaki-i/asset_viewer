package com.assetviewer.android;

import org.json.*;
import android.content.Context;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.security.MessageDigest;

public final class GitHubLibraryTest {
    private static int checks;
    private static final String SHA = "0123456789abcdef0123456789abcdef01234567";
    private static void check(boolean ok, String label) { checks++; if (!ok) throw new AssertionError(label); }
    private static String hash(byte[] bytes) throws Exception { StringBuilder out = new StringBuilder(); for (byte b : MessageDigest.getInstance("SHA-256").digest(bytes)) out.append(String.format("%02x", b & 255)); return out.toString(); }
    static final class Fixture implements GitHubLibrary.Transport {
        final Map<String, byte[]> assets = new LinkedHashMap<>();
        final String token;
        byte[] lfs = "real moc3 bytes".getBytes(StandardCharsets.UTF_8);
        boolean offline, truncated, corrupt, batchDenied, privateRepo;
        String rawMissing = "";
        int requests, lfsRequests, contentsRequests, rawRequests;
        Fixture(String token) throws Exception {
            this.token = token;
            privateRepo = !token.isEmpty();
            put("models/Hero/Hero.model3.json", "{\"FileReferences\":{\"Moc\":\"Hero.moc3\",\"Textures\":[\"textures/Hero.png\"],\"Physics\":\"Hero.physics3.json\",\"Motions\":{\"Idle\":[{\"File\":\"motions/idle.motion3.json\",\"Sound\":\"../shared/voice.wav\"}]},\"Expressions\":[{\"File\":\"face.exp3.json\"}]}}");
            put("models/Hero/Hero.moc3", "version https://git-lfs.github.com/spec/v1\noid sha256:" + hash(lfs) + "\nsize " + lfs.length + "\n");
            put("models/Hero/textures/Hero.png", "texture"); put("models/Hero/Hero.physics3.json", "{}"); put("models/Hero/motions/idle.motion3.json", "{}"); put("models/Hero/face.exp3.json", "{}"); put("models/shared/voice.wav", "voice");
            put("models/Spine/Hero-pro.json", "{\"skeleton\":{\"spine\":\"4.1.24\"},\"bones\":[{\"name\":\"root\"}]}");
            put("models/Spine/Hero-pma.atlas", "page.png\nsize: 1,1\nregion.png\n  bounds: 0,0,1,1\n\nsecond\nsize: 1,1\nother\n  bounds: 0,0,1,1\n");
            put("models/Spine/page.png", "page"); put("models/Spine/second", "page2");
            put("outside/Other.model3.json", "{}");
        }
        void put(String path, String text) { assets.put(path, text.getBytes(StandardCharsets.UTF_8)); }
        public long transfer(String address, Map<String, String> headers, byte[] body, OutputStream out, long limit) throws Exception {
            if (offline) throw new IOException("fixture offline");
            requests++; URI uri = URI.create(address); String path = uri.getPath(); byte[] bytes;
            if (uri.getHost().equals("api.github.com")) {
                check(!token.isEmpty() ? ("Bearer " + token).equals(headers.get("Authorization")) : !headers.containsKey("Authorization"), "Native API auth scoped correctly");
                if (path.equals("/repos/owner/repo")) bytes = ("{\"default_branch\":\"feature/test\",\"private\":" + privateRepo + "}").getBytes(StandardCharsets.UTF_8);
                else if (path.contains("/commits/")) bytes = ("{\"sha\":\"" + SHA + "\",\"commit\":{\"tree\":{\"sha\":\"root-tree\"}}}").getBytes(StandardCharsets.UTF_8);
                else if (path.contains("/git/trees/")) {
                    JSONObject tree = new JSONObject().put("truncated", truncated && uri.getQuery() != null); JSONArray entries = new JSONArray();
                    if (!tree.getBoolean("truncated")) for (String name : assets.keySet()) entries.put(new JSONObject().put("path", name).put("type", "blob").put("mode", "100644").put("sha", "fixture").put("size", assets.get(name).length));
                    bytes = tree.put("tree", entries).toString().getBytes(StandardCharsets.UTF_8);
                } else if (path.contains("/contents/")) {
                    contentsRequests++;
                    check(uri.getQuery().equals("ref=" + SHA), "Downloads use pinned commit");
                    String p = path.substring(path.indexOf("/contents/") + 10); bytes = assets.get(p);
                    if (bytes == null) throw new IOException("Missing fixture asset: " + p);
                } else throw new IOException("Unexpected fixture API route");
            } else if (uri.getHost().equals("raw.githubusercontent.com")) {
                rawRequests++;
                String prefix = "/owner/repo/" + SHA + "/";
                check(path.startsWith(prefix), "Public raw files use pinned commit");
                check(!headers.containsKey("Authorization"), "Public raw requests never forward the PAT");
                String asset = path.substring(prefix.length());
                if (asset.equals(rawMissing)) throw new GitHubHttp.ResponseFailure(404, false, "Raw file unavailable");
                bytes = assets.get(asset);
                if (bytes == null) throw new IOException("Missing raw fixture asset: " + asset);
            } else if (uri.getHost().equals("github.com")) {
                if (batchDenied) throw new IOException("fixture batch unavailable");
                lfsRequests++; check(body != null, "LFS uses batch POST");
                check(token.isEmpty() ? !headers.containsKey("Authorization") : headers.get("Authorization").startsWith("Basic "), "LFS credentials use scoped Basic auth");
                bytes = "{\"objects\":[{\"actions\":{\"download\":{\"href\":\"https://media.githubusercontent.com/lfs-object\",\"header\":{\"X-LFS-Test\":\"signed-header\"}}}}]}".getBytes(StandardCharsets.UTF_8);
            } else {
                check(!headers.containsKey("Authorization"), "PAT never forwarded to LFS CDN");
                check(uri.getPath().startsWith("/media/") || "signed-header".equals(headers.get("X-LFS-Test")), "LFS action headers preserved");
                bytes = corrupt ? "wrong moc3 byte".getBytes(StandardCharsets.UTF_8) : lfs;
            }
            if (bytes.length > limit) throw new IOException("Fixture file limit"); out.write(bytes); return bytes.length;
        }
    }
    private static JSONObject call(OfflineLibrary lib, String path, String method, JSONObject body) {
        JSONObject response = new JSONObject(lib.request(path, method, body == null ? "" : body.toString()));
        check(response.getInt("status") == 200, path + " returns " + response); return response.getJSONObject("body");
    }
    public static void main(String[] args) throws Exception {
        File root = Files.createTempDirectory("assetviewer-github-test-").toFile();
        try {
            JSONObject parsed = GitHubLibrary.parse("https://github.com/owner/repo/tree/feature/test/models", "feature/test", "");
            check(parsed.getString("branch").equals("feature/test") && parsed.getString("subPath").equals("models"), "Slash branch and URL subpath parsing");
            check(GitHubLibrary.parse("owner/repo.git", "", "").getString("repo").equals("repo"), "Short .git repository parsing");
            for (String url : new String[]{"https://evil.example/owner/repo", "owner/repo/extra", "https://github.com/owner/repo?token=secret"}) {
                boolean rejected = false; try { GitHubLibrary.parse(url, "", ""); } catch (Exception e) { rejected = true; } check(rejected, "Reject unsupported repo URL");
            }
            for (String url : new String[]{"http://api.github.com/repos/a/b", "https://127.0.0.1/a", "https://evilgithub.com/a", "https://github.com:444/a", "https://token@github.com/a"}) {
                boolean rejected = false; try { GitHubHttp.validate(new URL(url)); } catch (IOException e) { rejected = true; } check(rejected, "Reject unsafe download URL");
            }
            GitHubHttp.validate(new URL("https://api.github.com/repos/a/b"));
            long now = 1700000000000L;
            String resetTime = java.text.DateFormat.getDateTimeInstance().format(new Date(now + 3600000));
            check(GitHubHttp.forbidden(403, "0", "1700003600", null, "", now).getMessage().contains(resetTime), "Primary limit reports reset time");
            check(GitHubHttp.forbidden(403, "0", "1700003600", null, "", now).rateLimited, "GitHub 403 with zero remaining is a primary limit");
            check(GitHubHttp.forbidden(403, "12", null, null, "You have exceeded a secondary rate limit", now).rateLimited, "GitHub identifies secondary limits from the error body");
            String retryTime = java.text.DateFormat.getDateTimeInstance().format(new Date(now + 90000));
            GitHubHttp.ResponseFailure retry = GitHubHttp.forbidden(429, null, null, "90", "", now);
            check(retry.rateLimited && retry.getMessage().contains(retryTime), "GitHub 429 honors Retry-After");
            check(!GitHubHttp.forbidden(403, "12", null, null, "Resource not accessible by personal access token", now).rateLimited, "GitHub repository permission errors are distinct from limits");
            Context context = new Context(root); Fixture fixture = new Fixture("private-test-token");
            OfflineLibrary lib = new OfflineLibrary(context, fixture, new AndroidTokenVault(context));
            JSONObject connected = call(lib, "/api/github/repos", "POST", new JSONObject().put("repo", "owner/repo").put("subPath", "models").put("token", fixture.token));
            check(connected.getJSONArray("models").length() == 2, "Subdirectory scan discovers only Live2D and Spine models");
            check(!connected.toString().contains(fixture.token) && !connected.toString().contains("credential"), "Credentials excluded from bridge responses");
            check(!new String(Files.readAllBytes(new File(root, "github-state.json").toPath()), StandardCharsets.UTF_8).contains(fixture.token), "State uses vault-sealed credentials");
            String repo = connected.getJSONObject("repo").getString("id"), live = null, spine = null;
            JSONArray models = connected.getJSONArray("models");
            for (int i = 0; i < models.length(); i++) if (models.getJSONObject(i).getString("engine").equals("live2d")) live = models.getJSONObject(i).getString("id"); else spine = models.getJSONObject(i).getString("id");
            JSONObject prepared = call(lib, "/api/models/" + live + "/prefetch", "POST", null).getJSONObject("model");
            check(prepared.getBoolean("cached") && fixture.lfsRequests == 1, "Private LFS model downloaded to complete offline cache");
            check(fixture.rawRequests == 0 && fixture.contentsRequests == 7, "Private assets use authenticated Contents API");
            JSONArray files = call(lib, "/api/models/" + live + "/files", "GET", null).getJSONArray("files");
            check(files.length() == 7, "All Live2D references include motions, expressions and parent-folder audio");
            boolean audio = false; for (int i = 0; i < files.length(); i++) audio |= files.getJSONObject(i).getString("relPath").equals("models/shared/voice.wav");
            check(audio, "References outside model folder stay within repository");
            JSONObject skeleton = call(lib, "/api/models/" + spine + "/prefetch", "POST", null).getJSONObject("model");
            check(skeleton.getString("spineMinor").equals("4.1"), "Spine actual version selected after download");
            check(call(lib, "/api/models/" + spine + "/files", "GET", null).getJSONArray("files").length() == 4, "Atlas page parser handles extensionless pages and PNG-named regions");
            fixture.offline = true; int networkCount = fixture.requests;
            OfflineLibrary reopened = new OfflineLibrary(context, fixture, new AndroidTokenVault(context));
            JSONArray restored = call(reopened, "/api/models", "GET", null).getJSONArray("models");
            check(restored.length() == 2 && restored.getJSONObject(0).getBoolean("cached"), "Repository index and cached models survive app recreation offline");
            call(reopened, "/api/models/" + live + "/prefetch", "POST", null);
            check(fixture.requests == networkCount, "Offline cached prefetch performs zero network calls");
            call(reopened, "/api/favorites", "POST", new JSONObject().put("id", live));
            JSONObject cleared = call(reopened, "/api/models/" + live + "/cache", "DELETE", null);
            check(cleared.getLong("removedFiles") > 0, "Per-model cache cleanup frees storage");
            check(call(reopened, "/api/models/" + spine + "/prefetch", "POST", null).getJSONObject("model").getBoolean("cached"), "Clearing one model preserves another model cache");
            JSONObject batchCleared = call(reopened, "/api/models/clear-cache-batch", "POST", new JSONObject().put("modelIds", new JSONArray().put(spine)));
            check(batchCleared.getLong("removedFiles") > 0 && batchCleared.getJSONObject("cache").getLong("totalBytes") == 0, "Batch folder cache cleanup clears specified models");
            JSONObject failed = new JSONObject(reopened.request("/api/models/" + live + "/prefetch", "POST", ""));
            check(failed.getInt("status") == 400, "Offline cache miss returns actionable error");
            fixture.offline = false; fixture.corrupt = true;
            failed = new JSONObject(reopened.request("/api/models/" + live + "/prefetch", "POST", ""));
            check(failed.getInt("status") == 400, "Corrupt LFS object is rejected");
            fixture.corrupt = false;
            call(reopened, "/api/models/" + live + "/prefetch", "POST", null);
            check(fixture.lfsRequests == 3, "Failed transactional downloads can be retried");
            fixture.truncated = true;
            check(call(reopened, "/api/github/repos/" + repo + "/scan", "POST", null).getInt("discoveredCount") == 2, "Truncated tree falls back to nonrecursive traversal");
            fixture.assets.remove("models/Spine/Hero-pro.json");
            check(call(reopened, "/api/github/repos/" + repo + "/scan", "POST", null).getInt("discoveredCount") == 1, "Rescan removes deleted remote model from index");
            call(reopened, "/api/github/repos/" + repo, "DELETE", null);
            check(call(reopened, "/api/models", "GET", null).getJSONArray("models").length() == 0, "Removing repository removes its index and cached models");
            check(lib.github.cacheStats().getLong("totalBytes") == 0, "Repository cleanup also releases models removed from latest tree");
            Fixture publicRepo = new Fixture("");
            GitHubLibrary publicLibrary = new GitHubLibrary(new File(root, "public"), publicRepo, new AndroidTokenVault(context));
            new File(root, "public").mkdirs();
            check(!publicLibrary.connect(new JSONObject().put("repo", "owner/repo").put("subPath", "models")).getBoolean("hasToken"), "Public repository works without credentials");
            publicRepo.batchDenied = true;
            String publicLive = null; JSONArray publicModels = publicLibrary.models();
            for (int i = 0; i < publicModels.length(); i++) if (publicModels.getJSONObject(i).getString("engine").equals("live2d")) publicLive = publicModels.getJSONObject(i).getString("id");
            check(publicLibrary.prepare(publicLive).getBoolean("cached"), "Public LFS falls back to media endpoint if batch is unavailable");
            check(publicRepo.rawRequests == 7 && publicRepo.contentsRequests == 0, "Public download consumes no per-file REST requests");
            Fixture authenticatedPublic = new Fixture("public-test-token");
            authenticatedPublic.privateRepo = false;
            authenticatedPublic.rawMissing = "models/Hero/textures/Hero.png";
            File publicTokenDir = new File(root, "public-token");
            publicTokenDir.mkdirs();
            GitHubLibrary publicTokenLibrary = new GitHubLibrary(publicTokenDir, authenticatedPublic, new AndroidTokenVault(context));
            publicTokenLibrary.connect(new JSONObject().put("repo", "owner/repo").put("subPath", "models").put("token", authenticatedPublic.token));
            check(publicTokenLibrary.prepare(publicLive).getBoolean("cached"), "Public raw failure falls back to the authenticated API");
            check(authenticatedPublic.rawRequests == 7 && authenticatedPublic.contentsRequests == 1, "Only the unavailable public raw file uses REST");
            Context clearContext = new Context(new File(root, "public"));
            OfflineLibrary clearLibrary = new OfflineLibrary(clearContext, publicRepo, new AndroidTokenVault(clearContext));
            File imported = new File(clearLibrary.root, "keep"); imported.mkdirs();
            Files.write(new File(imported, "keep.model3.json").toPath(), "{\"FileReferences\":{\"Moc\":\"keep.moc3\"}}".getBytes(StandardCharsets.UTF_8));
            Files.write(new File(imported, "keep.moc3").toPath(), "keep".getBytes(StandardCharsets.UTF_8));
            File thumbnails = new File(clearContext.getFilesDir(), "thumbnails");
            Files.write(new File(thumbnails, "test.webp").toPath(), "thumbnail".getBytes(StandardCharsets.UTF_8));
            File staging = new File(clearContext.getFilesDir(), "staging-abandoned"); staging.mkdirs();
            Files.write(new File(staging, "temp").toPath(), new byte[]{1});
            call(clearLibrary, "/api/favorites", "POST", new JSONObject().put("id", publicLive));
            String configuration = new String(Files.readAllBytes(new File(clearContext.getFilesDir(), "github-state.json").toPath()), StandardCharsets.UTF_8);
            JSONObject allCleared = call(clearLibrary, "/api/cache/clear-all", "POST", null);
            check(allCleared.getJSONObject("cache").getLong("totalBytes") == 0 && thumbnails.list().length == 0 && !staging.exists(), "Clear all removes downloads, thumbnails and abandoned temporary imports");
            check(new File(imported, "keep.moc3").isFile(), "Clear all preserves imported models");
            check(allCleared.getJSONArray("favorites").length() == 1 && allCleared.getJSONArray("githubRepos").length() == 1, "Clear all preserves favorites and repositories");
            check(configuration.equals(new String(Files.readAllBytes(new File(clearContext.getFilesDir(), "github-state.json").toPath()), StandardCharsets.UTF_8)), "Clear all does not modify repository credentials or index");
            System.out.println("Android GitHub integration: " + checks + " checks passed.");
        } finally { OfflineLibrary.delete(root); }
    }
}
