package com.assetviewer.android;
import org.json.*;
import java.io.*;
import java.nio.file.*;

/** Exercises the real queue without a WebView, Activity, or page callbacks. */
public final class DownloadQueueTest {
    private static int checks;
    private static void check(boolean value, String label) { checks++; if (!value) throw new AssertionError(label); }
    public static void main(String[] args) throws Exception {
        File directory = Files.createTempDirectory("assetviewer-queue-").toFile();
        try {
            DownloadQueue queue = new DownloadQueue(directory);
            JSONArray models = new JSONArray();
            for (int i = 0; i < 3; i++) models.put(new JSONObject().put("id", "m" + i).put("name", "Model " + i));
            queue.begin("repository", "repo", "");
            queue.listener = status -> { throw new IllegalStateException("Page is unavailable"); };
            queue.run(models, model -> model.put("cached", true));
            check(queue.snapshot().getInt("done") == 3, "Entire queue continues with no page callback");
            check(!queue.running(), "Completion releases queue");
            check(queue.snapshot().getString("status").equals("complete"), "Completed status");
            check(new DownloadQueue(directory).snapshot().getInt("done") == 3, "Completed progress persists");
            queue.begin("repository", "repo", "");
            queue.run(models, model -> { queue.requestStop(); return model.put("cached", true); });
            check(queue.snapshot().getInt("done") == 1, "Stop allows current model to finish");
            check(queue.snapshot().getString("status").equals("stopped"), "Remaining models stopped");
            queue.begin("repository", "repo", "");
            queue.run(models, model -> { if (model.getString("id").equals("m1")) throw new IOException("Network failure"); return model.put("cached", true); });
            check(queue.snapshot().getInt("done") == 2, "Next model continues after failure");
            check(queue.snapshot().getJSONArray("failed").length() == 1, "Failure recorded");
            check(queue.snapshot().getString("status").equals("partial"), "Partial completion reported");
            queue.begin("repository", "repo", "");
            queue.run(models, model -> {
                if (model.getString("id").equals("m1")) throw GitHubHttp.forbidden(403, "0", null, "90", "", System.currentTimeMillis());
                if (model.getString("id").equals("m2")) throw new AssertionError("Rate-limited queue must not download the next model");
                return model.put("cached", true);
            });
            check(queue.snapshot().getInt("done") == 1 && queue.snapshot().getInt("processed") == 2, "Rate limit stops remaining downloads and keeps completed progress");
            check(queue.snapshot().getString("status").equals("partial") && queue.snapshot().getString("message").contains("已限流"), "Rate limit reason reaches the UI");
            queue.begin("repository", "repo", "");
            boolean duplicate = false;
            try { queue.begin("repository", "repo", ""); } catch (IOException expected) { duplicate = true; }
            check(duplicate, "Duplicate queue rejected");
            DownloadQueue restarted = new DownloadQueue(directory);
            check(!restarted.running(), "Process restart does not claim download is running");
            check(restarted.snapshot().getString("status").equals("interrupted"), "Process restart interruption visible");
            queue.interrupt("System limit");
            queue.run(models, model -> { throw new AssertionError("Interrupted queue must not download"); });
            check(queue.snapshot().getString("status").equals("interrupted"), "System interruption stays visible");
            restarted.begin("model", "", "m0");
            try {
                restarted.run(models, model -> { Thread.currentThread().interrupt(); throw new InterruptedIOException("Stopped by system"); });
            } catch (InterruptedIOException expected) { } finally { Thread.interrupted(); }
            check(restarted.snapshot().getInt("done") == 0 && !restarted.running(), "System interruption aborts active model");
            check(restarted.snapshot().getString("status").equals("interrupted"), "Interrupted model is not successful");
            System.out.println("Download queue: " + checks + " checks passed");
        } finally { OfflineLibrary.delete(directory); }
    }
}
