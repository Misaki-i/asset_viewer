package com.assetviewer.android;

import android.app.*;
import android.os.*;
import android.content.*;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.*;
import android.view.*;
import android.widget.Toast;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.zip.*;
import java.lang.ref.WeakReference;
import java.util.function.Consumer;

/** Offline-capable host. GitHub networking stays in native code; storage uses system pickers. */
public class MainActivity extends Activity {
    private static final String HOST = "assetviewer.local";
    private static final int FILES = 10, TREE = 11, SAVE = 12;
    private WebView web;
    private OfflineLibrary library;
    private ExecutorService worker;
    private DownloadService.Runtime downloads;
    private final Consumer<JSONObject> downloadListener = status -> {
        event("android-download-state", status);
        if (!status.optBoolean("running") || !status.optString("mode").equals("model")) return;
        try { event("android-github-progress", new JSONObject().put("id", status.optString("currentId")).put("done", status.optInt("filesDone")).put("total", status.optInt("filesTotal")).put("bytes", status.optLong("bytes")).put("file", status.optString("file"))); }
        catch (JSONException ignored) { }
    };
    private byte[] pendingPng;
    private boolean importing, pickerOpen, fullscreen;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        downloads = DownloadService.runtime(this);
        library = downloads.library;
        worker = downloads.worker;
        downloads.listeners.add(downloadListener);
        getWindow().setStatusBarColor(0xff15141c);
        getWindow().setNavigationBarColor(0xff15141c);
        web = new WebView(this);
        web.setBackgroundColor(0xff15141c);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        web.addJavascriptInterface(new Bridge(), "AssetViewerAndroid");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return true; }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (!"https".equals(u.getScheme()) || !HOST.equals(u.getHost())) return response(403, "text/plain", null);
                try {
                    String path = u.getPath();
                    InputStream input;
                    if (path.startsWith("/assets/")) input = new FileInputStream(library.asset(path.substring(8)));
                    else if (path.startsWith("/github-assets/")) input = new FileInputStream(library.github.asset(path.substring(15)));
                    else {
                        if (path.contains("..") || path.contains("\\")) throw new IOException("Invalid path");
                        input = getAssets().open("public" + (path.equals("/") ? "/index.html" : path));
                    }
                    return response(200, mime(path), input);
                } catch (Exception e) { return response(404, "text/plain", null); }
            }
        });
        setContentView(web);
        // Keep content clear of system bars unless immersive fullscreen preview is active.
        web.setOnApplyWindowInsetsListener((view, insets) -> {
            if (fullscreen) {
                view.setPadding(0, 0, 0, 0);
            } else {
                view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            }
            return insets.consumeSystemWindowInsets();
        });
        web.loadUrl("https://" + HOST + "/");
        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
            android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
    }

    private static WebResourceResponse response(int status, String mime, InputStream input) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Content-Security-Policy", "default-src 'self' data: blob:; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob:; frame-src 'none'; object-src 'none'");
        return new WebResourceResponse(mime, "UTF-8", status, status == 200 ? "OK" : "Unavailable", headers,
            input == null ? new ByteArrayInputStream(new byte[0]) : input);
    }

    private static String mime(String p) {
        p = p.toLowerCase(Locale.ROOT);
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.equals("/") || p.equals("/index.html")) return "text/html";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".wav")) return "audio/wav";
        if (p.endsWith(".mp3")) return "audio/mpeg";
        return "application/octet-stream";
    }

    private void javascript(String code) { runOnUiThread(() -> { if (web != null) web.evaluateJavascript(code, null); }); }
    private void event(String name, JSONObject detail) {
        javascript("window.dispatchEvent(new CustomEvent(" + JSONObject.quote(name) + ",{detail:" + detail + "}))");
    }
    private void message(String text) { runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_LONG).show()); }

    public class Bridge {
        @JavascriptInterface public boolean backgroundDownloads() { return true; }
        @JavascriptInterface public void request(String id, String route, String method, String body) {
            String path = Uri.parse(route).getPath();
            WeakReference<MainActivity> activity = new WeakReference<>(MainActivity.this);
            Consumer<String> replyToPage = reply -> {
                MainActivity current = activity.get();
                if (current != null) current.javascript("window.NativeOffline.resolve(" + JSONObject.quote(id) + "," + reply + ")");
            };
            if ("GET".equals(method) && "/api/github/download/status".equals(path)) { replyToPage.accept(downloads.status()); return; }
            if ("POST".equals(method) && "/api/github/download/stop".equals(path)) { replyToPage.accept(downloads.stop()); return; }
            if ("POST".equals(method) && ("/api/github/download/start".equals(path) || path.matches("/api/models/[^/]+/prefetch"))) {
                try {
                    boolean repository = path.equals("/api/github/download/start");
                    String repoId = repository ? new JSONObject(body).getString("repoId") : "";
                    String modelId = repository ? "" : Uri.decode(path.substring("/api/models/".length(), path.length() - "/prefetch".length()));
                    runOnUiThread(() -> {
                        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED)
                            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 30);
                        downloads.start(MainActivity.this, repository ? "repository" : "model", repoId, modelId, replyToPage);
                    });
                } catch (Exception e) { replyToPage.accept(DownloadService.error(e.getMessage())); }
                return;
            }
            if (downloads.task != null && isMutatingGitHubOrCache(path, method)) {
                replyToPage.accept(DownloadService.error("后台下载进行中，请先停止下载后再修改仓库或清理缓存。"));
                return;
            }
            worker.execute(() -> {
                String reply = library.request(route, method, body);
                if ("/api/cache/clear-all".equals(path)) runOnUiThread(() -> { if (web != null) web.clearCache(true); });
                replyToPage.accept(reply);
            });
        }
        private boolean isMutatingGitHubOrCache(String path, String method) {
            if (path == null) return false;
            if ("POST".equals(method) && ("/api/github/repos".equals(path) || "/api/cache/clear-all".equals(path) || "/api/github/cache/clear".equals(path) || "/api/models/clear-cache-batch".equals(path))) return true;
            if ("DELETE".equals(method) && (path.matches("/api/models/[^/]+/cache") || path.matches("/api/github/repos/[^/]+"))) return true;
            return "POST".equals(method) && path.matches("/api/github/repos/[^/]+/scan");
        }
        @JavascriptInterface public void pick(boolean directory) {
            runOnUiThread(() -> {
                if (importing || pickerOpen) { message("请等待当前导入完成"); return; }
                Intent intent = new Intent(directory ? Intent.ACTION_OPEN_DOCUMENT_TREE : Intent.ACTION_OPEN_DOCUMENT);
                if (!directory) {
                    intent.setType("*/*");
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                try { pickerOpen = true; startActivityForResult(intent, directory ? TREE : FILES); }
                catch (Exception e) { pickerOpen = false; message("无法打开系统文件选择器：" + e.getMessage()); }
            });
        }
        @JavascriptInterface public void setFullscreen(boolean enabled) {
            runOnUiThread(() -> applyFullscreen(enabled));
        }
        @JavascriptInterface public void savePng(String name, String data) {
            runOnUiThread(() -> {
                if (pickerOpen || pendingPng != null) { message("请先完成当前文件操作"); return; }
                try {
                    if (!data.startsWith("data:image/png;base64,") || data.length() > 48 * 1024 * 1024) throw new IOException("截图过大或格式无效");
                    pendingPng = Base64.decode(data.substring(data.indexOf(',') + 1), Base64.DEFAULT);
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).setType("image/png").addCategory(Intent.CATEGORY_OPENABLE);
                    intent.putExtra(Intent.EXTRA_TITLE, name.replaceAll("[^\\p{L}\\p{N}_.-]", "_"));
                    pickerOpen = true;
                    startActivityForResult(intent, SAVE);
                } catch (Exception e) { pickerOpen = false; pendingPng = null; message("截图保存失败：" + e.getMessage()); }
            });
        }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        pickerOpen = false;
        if (result != RESULT_OK || data == null) { if (code == SAVE) pendingPng = null; return; }
        if (code == SAVE) {
            final byte[] png = pendingPng; pendingPng = null;
            final Uri uri = data.getData();
            if (png != null && uri != null) worker.execute(() -> {
                try (OutputStream out = getContentResolver().openOutputStream(uri)) { if (out == null) throw new IOException("无法写入文件"); out.write(png); message("截图已保存"); }
                catch (Exception e) { message("截图保存失败：" + e.getMessage()); }
            });
            return;
        }
        if (code != FILES && code != TREE) return;
        importing = true;
        event("offline-import-start", new JSONObject());
        worker.execute(() -> {
            File staging = null;
            try {
                String pack = UUID.randomUUID().toString();
                staging = new File(getFilesDir(), "staging-" + pack);
                if (!staging.mkdirs()) throw new IOException("无法创建导入目录");
                ModelImporter.Budget budget = new ModelImporter.Budget();
                budget.progress = (files, bytes, file) -> {
                    try {
                        event("offline-import-progress", new JSONObject()
                            .put("phase", code == TREE ? "copying" : "extracting")
                            .put("files", files).put("bytes", bytes).put("file", file));
                    } catch (JSONException ignored) { }
                };
                if (code == TREE) {
                    Uri tree = data.getData();
                    copyTree(tree, DocumentsContract.getTreeDocumentId(tree), staging, "", budget, 0);
                } else {
                    List<Uri> uris = new ArrayList<>();
                    if (data.getClipData() != null) for (int i = 0; i < data.getClipData().getItemCount(); i++) uris.add(data.getClipData().getItemAt(i).getUri());
                    else if (data.getData() != null) uris.add(data.getData());
                    for (Uri uri : uris) {
                        String name = displayName(uri);
                        try (InputStream in = getContentResolver().openInputStream(uri)) {
                            if (in == null) throw new IOException("无法读取文件");
                            if (name.toLowerCase(Locale.ROOT).endsWith(".zip")) ModelImporter.unzip(in, staging, budget);
                            else ModelImporter.copy(in, OfflineLibrary.safe(staging, name), budget);
                        }
                    }
                }
                try {
                    event("offline-import-progress", new JSONObject()
                        .put("phase", "scanning").put("files", budget.files).put("bytes", budget.bytes).put("file", ""));
                } catch (JSONException ignored) { }
                JSONArray discovered = library.scan(staging, pack, false);
                if (discovered.length() == 0) throw new IOException("未找到 Live2D 或 Spine 模型。请选择完整模型目录，或保留目录结构的 ZIP。");
                try {
                    event("offline-import-progress", new JSONObject()
                        .put("phase", "saving").put("files", budget.files).put("bytes", budget.bytes).put("models", discovered.length()).put("file", ""));
                } catch (JSONException ignored) { }
                File destination = new File(library.root, pack);
                if (!staging.renameTo(destination)) throw new IOException("保存导入文件失败");
                staging = null;
                JSONObject detail = new JSONObject().put("added", library.scan(destination, pack, true));
                event("offline-import-done", detail);
            } catch (Exception e) {
                try { event("offline-import-done", new JSONObject().put("error", e.getMessage())); } catch (JSONException ignored) { }
            } finally {
                if (staging != null) OfflineLibrary.delete(staging);
                importing = false;
            }
        });
    }

    private String displayName(Uri uri) throws IOException {
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        }
        throw new IOException("无法读取文件名");
    }
    private void copyTree(Uri tree, String document, File dir, String prefix, ModelImporter.Budget budget, int depth) throws IOException {
        if (depth > 32) throw new IOException("目录层级超过 32 层");
        if (++budget.entries > budget.maxFiles * 2) throw new IOException("目录项超过 " + (budget.maxFiles * 2));
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, document);
        try (Cursor c = getContentResolver().query(children, new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE}, null, null, null)) {
            if (c == null) throw new IOException("无法读取目录");
            while (c.moveToNext()) {
                String name = prefix + c.getString(1);
                OfflineLibrary.safe(dir, name);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(c.getString(2))) copyTree(tree, c.getString(0), dir, name + "/", budget, depth + 1);
                else try (InputStream in = getContentResolver().openInputStream(DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0)))) {
                    if (in == null) throw new IOException("无法读取 " + name);
                    ModelImporter.copy(in, OfflineLibrary.safe(dir, name), budget);
                }
            }
        }
    }
    @SuppressWarnings("deprecation")
    private void applyFullscreen(boolean enabled) {
        fullscreen = enabled;
        View decor = getWindow().getDecorView();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                if (enabled) {
                    controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    controller.hide(WindowInsets.Type.systemBars());
                } else {
                    controller.show(WindowInsets.Type.systemBars());
                }
            }
        } else {
            decor.setSystemUiVisibility(enabled
                ? (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION)
                : View.SYSTEM_UI_FLAG_VISIBLE);
        }
        if (web != null) {
            if (enabled) web.setPadding(0, 0, 0, 0);
            web.requestApplyInsets();
        }
    }
    @Override public void onBackPressed() {
        handleBack();
    }
    private void handleBack() {
        web.evaluateJavascript("(() => { if(window.NativeOffline && window.NativeOffline.handleBack && window.NativeOffline.handleBack()) return true; const modal = document.querySelector('.modal-backdrop:not([hidden])'); if(modal || document.body.classList.contains('web-fullscreen')) { document.activeElement?.blur(); window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); return true; } if(document.body.dataset.mobilePanel !== 'library') { document.querySelector('.android-nav [data-panel=library]')?.click(); return true; } return false; })()", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }
    @Override protected void onPause() { super.onPause(); web.onPause(); }
    @Override protected void onResume() { super.onResume(); if (web != null) { web.onResume(); event("android-download-state", downloads.queue.snapshot()); } }
    @Override protected void onDestroy() { if (downloads != null) downloads.listeners.remove(downloadListener); if (web != null) { web.removeJavascriptInterface("AssetViewerAndroid"); web.destroy(); web = null; } super.onDestroy(); }
}
