package com.assetviewer.android;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.os.*;
import org.json.*;
import java.io.*;
import java.util.concurrent.*;
import java.util.function.Consumer;

/** Owns the entire batch and its CPU wake lock, independent of Activity/WebView lifecycle. */
public final class DownloadService extends Service {
    private static final String CHANNEL = "model-downloads", STOP = "stop-after-current";
    private static final int NOTIFICATION = 42;
    private static Runtime runtime;
    private PowerManager.WakeLock wakeLock;
    private long lastNotification;
    private boolean active;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Consumer<JSONObject> notificationListener = status -> main.post(() -> updateNotification(status));

    static synchronized Runtime runtime(Context context) {
        if (runtime == null) runtime = new Runtime(context.getApplicationContext());
        return runtime;
    }
    static final class Task {
        final String mode, repository, model;
        final Consumer<String> reply;
        Task(String mode, String repository, String model, Consumer<String> reply) { this.mode = mode; this.repository = repository; this.model = model; this.reply = reply; }
    }
    static final class Runtime {
        final OfflineLibrary library;
        final DownloadQueue queue;
        final ExecutorService worker = Executors.newSingleThreadExecutor();
        final ExecutorService downloadWorker = Executors.newSingleThreadExecutor();
        final CopyOnWriteArrayList<Consumer<JSONObject>> listeners = new CopyOnWriteArrayList<>();
        volatile Task task;
        volatile Thread downloadThread;
        Runtime(Context context) {
            library = new OfflineLibrary(context);
            queue = new DownloadQueue(context.getFilesDir());
            queue.listener = status -> { for (Consumer<JSONObject> listener : listeners) listener.accept(status); };
            library.github.progress = (done, total, bytes, file) -> queue.progress(done, total, bytes, file);
        }
        synchronized void start(Context context, String mode, String repository, String model, Consumer<String> reply) {
            if (task != null) { reply.accept(error("已有下载任务正在进行，请等待完成或停止后续下载。")); return; }
            Task accepted = new Task(mode, repository, model, reply);
            try {
                queue.begin(mode, repository, model);
                task = accepted;
                context.startForegroundService(new Intent(context, DownloadService.class));
                if (mode.equals("repository")) reply.accept(success(queue.snapshot()));
            } catch (Exception e) {
                task = null; queue.interrupt("无法启动后台下载，请返回应用后重试。");
                reply.accept(error("无法启动后台下载，请返回应用后重试。"));
            }
        }
        String status() { return success(queue.snapshot()); }
        String stop() { try { queue.requestStop(); return status(); } catch (Exception e) { return error(e.getMessage()); } }
    }
    static String success(JSONObject value) { try { return new JSONObject().put("status", 200).put("body", value).toString(); } catch (JSONException e) { throw new IllegalStateException(e); } }
    static String error(String message) { try { return new JSONObject().put("status", 400).put("body", new JSONObject().put("error", message == null ? "下载失败" : message)).toString(); } catch (JSONException e) { throw new IllegalStateException(e); } }

    @Override public void onCreate() {
        super.onCreate();
        active = true;
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "模型下载", NotificationManager.IMPORTANCE_LOW));
        PowerManager power = getSystemService(PowerManager.class);
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AssetViewer:ModelDownloads");
        wakeLock.setReferenceCounted(false);
        runtime(this).listeners.add(notificationListener);
    }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        Runtime state = runtime(this);
        if (intent != null && STOP.equals(intent.getAction())) { state.stop(); if (state.task == null) stopSelf(); return START_NOT_STICKY; }
        Task task = state.task;
        if (task == null) { stopSelf(); return START_NOT_STICKY; }
        try {
            Notification notification = notification(state.queue.snapshot(), true);
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(NOTIFICATION, notification);
            wakeLock.acquire(6L * 60 * 60 * 1000);
        } catch (Exception e) {
            state.queue.interrupt("无法启动前台下载，请检查系统后台运行设置后重试。");
            if (task.mode.equals("model")) task.reply.accept(error("无法启动前台下载，请检查系统后台运行设置。"));
            state.task = null; stopSelf(); return START_NOT_STICKY;
        }
        state.downloadWorker.execute(() -> {
            state.downloadThread = Thread.currentThread();
            try {
                if (!state.queue.running()) throw new InterruptedIOException("下载已中断");
                JSONArray targets = new JSONArray();
                if (task.mode.equals("model")) targets.put(state.library.github.find(task.model));
                else {
                    JSONArray models = state.library.github.models();
                    for (int i = 0; i < models.length(); i++) if (task.repository.equals(models.getJSONObject(i).getString("githubRepoId"))) targets.put(models.get(i));
                }
                if (targets.length() == 0) throw new IOException("仓库中没有可下载模型，请重新扫描仓库。");
                JSONObject result = state.queue.run(targets, model -> state.library.github.prepare(model.getString("id")));
                if (task.mode.equals("model")) {
                    if (result == null) task.reply.accept(error(state.queue.snapshot().getJSONArray("failed").optString(0, "模型下载已停止，请重试。")));
                    else task.reply.accept(success(new JSONObject().put("model", result)));
                }
            } catch (Exception e) {
                state.queue.interrupt(e.getMessage() == null ? "下载被中断，请重新尝试。" : e.getMessage());
                if (task.mode.equals("model")) task.reply.accept(error(e.getMessage()));
            } finally {
                state.downloadThread = null;
                Thread.interrupted();
                main.post(() -> {
                    if (state.task != task) return;
                    state.task = null;
                    if (wakeLock.isHeld()) wakeLock.release();
                    stopForeground(STOP_FOREGROUND_REMOVE);
                    // Notification actions have newer start IDs; stop the finished task's service too.
                    stopSelf();
                });
            }
        });
        return START_NOT_STICKY;
    }
    private Notification notification(JSONObject status, boolean running) {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, UnityAssetViewerActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, DownloadService.class).setAction(STOP), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        int total = status.optInt("total"), processed = status.optInt("processed");
        String title = status.optBoolean("stopRequested") ? "当前模型完成后停止" : "正在下载模型 " + processed + "/" + total;
        String detail = status.optString("currentName") + (status.optString("file").isEmpty() ? "" : " · " + status.optString("file"));
        return new Notification.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(title).setContentText(detail.isEmpty() ? "可息屏或切换应用，下载将在后台继续" : detail)
            .setContentIntent(open).setOnlyAlertOnce(true).setOngoing(running).setCategory(Notification.CATEGORY_PROGRESS)
            .setProgress(Math.max(1, total), processed, total == 0)
            .addAction(new Notification.Action.Builder(null, "完成当前模型后停止", stop).build()).build();
    }
    private void updateNotification(JSONObject status) {
        if (!active || !status.optBoolean("running")) return;
        long now = System.currentTimeMillis();
        if (now - lastNotification < 750 && !status.optBoolean("stopRequested")) return;
        lastNotification = now;
        getSystemService(NotificationManager.class).notify(NOTIFICATION, notification(status, true));
    }
    @Override public void onTimeout(int startId, int foregroundServiceType) { stopForSystemLimit(); }
    private void stopForSystemLimit() {
        Runtime state = runtime(this);
        state.queue.interrupt("系统后台下载时限已到，请回到应用重新开始；已完成的缓存会保留。");
        if (state.downloadThread != null) state.downloadThread.interrupt();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        stopForeground(STOP_FOREGROUND_REMOVE); stopSelf();
    }
    @Override public void onDestroy() {
        active = false;
        Runtime state = runtime(this);
        state.listeners.remove(notificationListener);
        if (state.task != null) {
            state.queue.interrupt("后台下载已中断，请返回应用重试；已完成的缓存会保留。");
            if (state.downloadThread != null) state.downloadThread.interrupt();
        }
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
