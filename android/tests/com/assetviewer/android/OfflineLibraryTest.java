package com.assetviewer.android;
import android.content.Context;
import org.json.*;
import java.io.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.util.zip.*;

public class OfflineLibraryTest {
    private static int checks;
    private static void check(boolean condition, String label) { checks++; if (!condition) throw new AssertionError(label); }
    private static void write(File root, String name, String text) throws Exception {
        File file = new File(root, name); file.getParentFile().mkdirs(); Files.write(file.toPath(), text.getBytes(StandardCharsets.UTF_8));
    }
    private static JSONObject call(OfflineLibrary lib, String route, String method, JSONObject body) {
        JSONObject reply = new JSONObject(lib.request(route, method, body == null ? "" : body.toString()));
        check(reply.getInt("status") == 200, route + ": " + reply);
        return reply.getJSONObject("body");
    }
    private static byte[] zip(String name, String content) throws Exception {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        try (ZipOutputStream out = new ZipOutputStream(buffer)) { out.putNextEntry(new ZipEntry(name)); out.write(content.getBytes(StandardCharsets.UTF_8)); out.closeEntry(); }
        return buffer.toByteArray();
    }
    public static void main(String[] args) throws Exception {
        File temp = Files.createTempDirectory("assetviewer-android-test-").toFile();
        try {
            Context context = new Context(temp);
            OfflineLibrary lib = new OfflineLibrary(context);
            File staging = new File(temp, "staging"); staging.mkdirs();
            ModelImporter.unzip(new ByteArrayInputStream(zip("nested/角色.txt", "model bytes")), staging, new ModelImporter.Budget());
            check(new File(staging, "nested/角色.txt").isFile(), "ZIP preserves Unicode and nested paths");
            boolean traversal = false;
            try { ModelImporter.unzip(new ByteArrayInputStream(zip("../escape.txt", "attack")), staging, new ModelImporter.Budget()); } catch (IOException expected) { traversal = true; }
            check(traversal && !new File(temp, "escape.txt").exists(), "ZIP traversal blocked before write");
            boolean oversize = false;
            try { ModelImporter.unzip(new ByteArrayInputStream(zip("large.txt", "123456789")), staging, new ModelImporter.Budget(5, 4, 20)); } catch (IOException expected) { oversize = true; }
            check(oversize, "Expanded ZIP file size bounded");
            ModelImporter.Budget total = new ModelImporter.Budget(5, 10, 6);
            ModelImporter.copy(new ByteArrayInputStream(new byte[4]), new File(staging, "first"), total);
            boolean totalLimit = false;
            try { ModelImporter.copy(new ByteArrayInputStream(new byte[4]), new File(staging, "second"), total); } catch (IOException expected) { totalLimit = true; }
            check(totalLimit, "Aggregate import size bounded across files");
            boolean duplicate = false;
            try { ModelImporter.copy(new ByteArrayInputStream(new byte[1]), new File(staging, "first"), new ModelImporter.Budget()); } catch (IOException expected) { duplicate = true; }
            check(duplicate && new File(staging, "first").length() == 4, "Duplicate filename rejected without overwriting");
            for (String bad : new String[]{"../escape", "/absolute", "a/../../escape", "a\\b", "C:/escape", "a/../b", ""}) {
                boolean rejected = false;
                try { OfflineLibrary.safe(lib.root, bad); } catch (IOException expected) { rejected = true; }
                check(rejected, "Reject unsafe path " + bad);
            }
            File pack = new File(lib.root, "fixture"); pack.mkdirs();
            write(pack, "角色 A/hero.model3.json", "{\"FileReferences\":{\"Moc\":\"hero.moc3\",\"Textures\":[\"textures/a.png\"],\"Motions\":{\"Idle\":[{},{}]}}}");
            write(pack, "角色 A/hero.moc3", "fixture"); write(pack, "角色 A/textures/a.png", "fixture");
            write(pack, "old/old.model.json", "{\"model\":\"./old.moc\",\"textures\":[]}"); write(pack, "old/old.moc", "fixture");
            write(pack, "broken/broken.model3.json", "{\"FileReferences\":{\"Moc\":\"absent.moc3\"}}");
            write(pack, "unsafe/unsafe.model3.json", "{\"FileReferences\":{\"Moc\":\"../../outside.moc\"}}");
            write(pack, "spine/hero-pro.json", "{\"skeleton\":{\"spine\":\"4.2.43\"},\"animations\":{\"idle\":{}},\"skins\":[{\"name\":\"default\"}]}");
            write(pack, "spine/hero-pma.atlas", "hero.png\nsize: 32,32\n"); write(pack, "spine/hero.png", "fixture");
            write(pack, "binary/raptor.skel.bytes", "binaryHeader3.8.99end"); write(pack, "binary/raptor.atlas.txt", "raptor.png\n");
            JSONObject state = call(lib, "/api/models", "GET", null);
            JSONArray models = state.getJSONArray("models"); check(models.length() == 4, "Scan Live2D 2/4 and Spine JSON/binary; reject incomplete and unsafe models");
            JSONObject live = null, spine = null, binary = null;
            for (int i = 0; i < models.length(); i++) {
                JSONObject m = models.getJSONObject(i);
                if (m.getString("name").equals("hero") && m.getString("engine").equals("live2d")) live = m;
                if (m.getString("engine").equals("spine") && !m.getBoolean("isBinary")) spine = m;
                if (m.getString("engine").equals("spine") && m.getBoolean("isBinary")) binary = m;
            }
            check(live != null && live.getJSONObject("meta").getInt("motions") == 2, "Live2D motion metadata");
            check(live.getString("entryUrl").contains("%20"), "Model paths URL-encode spaces");
            check(spine != null && spine.getString("spineMinor").equals("4.2"), "Spine prefix pairing and runtime selection");
            check(binary != null && binary.getString("spineMinor").equals("3.8"), "Spine binary version sniffing");
            String id = live.getString("id");
            JSONObject fav = call(lib, "/api/favorites", "POST", new JSONObject().put("id", id));
            check(fav.getBoolean("favorited"), "Favorite added");
            OfflineLibrary reopened = new OfflineLibrary(context);
            check(call(reopened, "/api/models", "GET", null).getJSONArray("favorites").getString(0).equals(id), "Favorites survive library recreation");
            check(!call(lib, "/api/favorites", "POST", new JSONObject().put("id", id)).getBoolean("favorited"), "Favorite removed");
            JSONArray listing = call(lib, "/api/models/" + id + "/files", "GET", null).getJSONArray("files");
            boolean image = false, json = false;
            for (int i = 0; i < listing.length(); i++) { String kind = listing.getJSONObject(i).getString("kind"); image |= kind.equals("image"); json |= kind.equals("json"); }
            check(image && json, "File inspector uses supported preview kinds");
            call(lib, "/api/models/" + id, "DELETE", null);
            check(call(lib, "/api/models", "GET", null).getJSONArray("models").length() == 3, "Hide removes model from catalog");
            check(new File(pack, "角色 A/hero.moc3").exists(), "Hide preserves original imported files");
            check(call(lib, "/api/models/restore-hidden", "POST", null).getJSONArray("models").length() == 4, "Restore hidden model");
            JSONObject removed = call(lib, "/api/models/" + id + "?deleteFiles=1", "DELETE", null);
            check(removed.getString("mode").equals("hide") && new File(pack, "角色 A/textures/a.png").exists(), "Removing one model preserves shared package assets");
            JSONArray remaining = call(lib, "/api/models", "GET", null).getJSONArray("models");
            for (int i = 0; i < remaining.length(); i++) removed = call(lib, "/api/models/" + remaining.getJSONObject(i).getString("id") + "?deleteFiles=1", "DELETE", null);
            check(removed.getLong("removedFiles") > 0 && !pack.exists(), "Last permanent removal releases package");
            check(removed.getInt("hiddenCount") == 0, "Deleted packages leave no stale hidden entries");
            JSONObject unsupported = new JSONObject(lib.request("/api/unityfs/load", "POST", "{}"));
            check(unsupported.getInt("status") == 501, "Unsupported APIs fail explicitly");
            System.out.println("Offline Android library: " + checks + " checks passed.");
        } finally { OfflineLibrary.delete(temp); }
    }
}
