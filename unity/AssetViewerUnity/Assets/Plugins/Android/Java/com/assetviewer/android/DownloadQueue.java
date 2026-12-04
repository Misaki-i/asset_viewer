package com.assetviewer.android;

import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.UUID;

/** Native queue: never needs a WebView callback to advance to the next model. */
final class DownloadQueue {
    interface Runner { JSONObject prepare(JSONObject model) throws Exception; }
    interface Listener { void changed(JSONObject status); }
    private final File file;
    private JSONObject state;
    private boolean stop;
    private long lastSave;
    Listener listener = snapshot -> { };

    DownloadQueue(File directory) {
        file = new File(directory, "download-state.json");
        try {
            state = new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
            if (state.optBoolean("running")) {
                state.put("running", false).put("status", "interrupted").put("message", "上次下载被系统中断。可重新下载全部模型，已完成的缓存会复用。");
                save();
            }
        } catch (Exception e) { state = new JSONObject(); }
    }
    synchronized JSONObject snapshot() { try { return new JSONObject(state.toString()); } catch (JSONException e) { throw new IllegalStateException(e); } }
    synchronized boolean running() { return state.optBoolean("running"); }
    synchronized void begin(String mode, String repository, String model) throws Exception {
        if (running()) throw new IOException("已有下载任务正在进行");
        stop = false;
        state = new JSONObject().put("id", UUID.randomUUID().toString()).put("mode", mode).put("repoId", repository)
            .put("running", true).put("status", "queued").put("total", 0).put("done", 0).put("processed", 0)
            .put("failed", new JSONArray()).put("currentId", model).put("currentName", "").put("file", "")
            .put("filesDone", 0).put("filesTotal", 0).put("bytes", 0).put("stopRequested", false);
        publish(true);
    }
    synchronized void requestStop() throws Exception {
        if (!running()) return;
        stop = true; state.put("stopRequested", true); publish(true);
    }
    synchronized void interrupt(String message) {
        stop = true;
        try { state.put("running", false).put("status", "interrupted").put("message", message); publish(true); }
        catch (Exception ignored) { }
    }
    synchronized void progress(int done, int total, long bytes, String path) {
        if (!running()) return;
        try { state.put("filesDone", done).put("filesTotal", total).put("bytes", bytes).put("file", path); publish(false); }
        catch (Exception ignored) { }
    }
    JSONObject run(JSONArray models, Runner runner) throws Exception {
        synchronized (this) { if (!running()) return null; state.put("total", models.length()).put("status", "downloading"); publish(true); }
        JSONObject singleResult = null;
        try {
            for (int i = 0; i < models.length(); i++) {
                synchronized (this) { if (stop || !running()) break; }
                if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException("下载已中断");
                JSONObject model = models.getJSONObject(i);
                synchronized (this) {
                    state.put("currentId", model.getString("id")).put("currentName", model.getString("name"))
                        .put("file", "").put("filesDone", 0).put("filesTotal", 0).put("bytes", 0);
                    publish(true);
                }
                boolean rateLimited = false;
                try {
                    JSONObject result = runner.prepare(model);
                    if (!result.optBoolean("cached")) throw new IOException("模型未完整下载");
                    singleResult = result;
                    synchronized (this) { if (!running()) throw new InterruptedIOException("下载已中断"); state.put("done", state.getInt("done") + 1); }
                } catch (Exception e) {
                    if (Thread.currentThread().isInterrupted()) throw e;
                    rateLimited = e instanceof GitHubHttp.ResponseFailure && ((GitHubHttp.ResponseFailure) e).rateLimited;
                    synchronized (this) {
                        state.getJSONArray("failed").put(model.getString("name") + ": " + e.getMessage());
                        if (rateLimited) state.put("message", e.getMessage());
                    }
                }
                synchronized (this) { state.put("processed", state.getInt("processed") + 1); publish(true); }
                if (rateLimited) break;
            }
            synchronized (this) {
                if (running()) state.put("status", stop ? "stopped" : state.getJSONArray("failed").length() > 0 ? "partial" : "complete").put("running", false);
            }
        } catch (Exception e) {
            interrupt(e.getMessage() == null ? "下载被中断，可重新尝试" : e.getMessage());
            throw e;
        } finally { synchronized (this) { publish(true); } }
        return singleResult;
    }
    private void save() throws IOException {
        file.getParentFile().mkdirs();
        File temporary = new File(file.getParentFile(), "download-state.tmp");
        Files.write(temporary.toPath(), state.toString().getBytes(StandardCharsets.UTF_8));
        Files.move(temporary.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING);
        lastSave = System.currentTimeMillis();
    }
    private void publish(boolean force) throws IOException {
        if (force || System.currentTimeMillis() - lastSave > 1000) save();
        try { listener.changed(snapshot()); } catch (RuntimeException ignored) { }
    }
}
