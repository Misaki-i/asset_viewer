package com.assetviewer.android;

import org.json.*;
import java.io.*;
import java.nio.file.*;

/** Optional read-only smoke test using a real public repository and the production HTTPS transport. */
public final class GitHubLiveTest {
    public static void main(String[] args) throws Exception {
        File temporary = Files.createTempDirectory("assetviewer-github-live-").toFile();
        GitHubLibrary.Secrets noSecrets = new GitHubLibrary.Secrets() {
            public String seal(String value) { if (!value.isEmpty()) throw new IllegalArgumentException(); return ""; }
            public String open(String value) { return ""; }
        };
        try {
            GitHubLibrary github = new GitHubLibrary(temporary, new GitHubHttp(), noSecrets);
            JSONObject repository = github.connect(new JSONObject().put("repo", "EsotericSoftware/spine-runtimes").put("branch", "4.2").put("subPath", "examples/spineboy/export"));
            JSONArray models = github.models();
            if (models.length() == 0) throw new AssertionError("No models found in public Spine repository");
            JSONObject model = github.prepare(models.getJSONObject(0).getString("id"));
            if (!model.getBoolean("cached")) throw new AssertionError("Public model not cached");
            System.out.println("Real GitHub scan/download passed: " + repository.getString("label") + ", " + models.length() + " models, selected " + model.getString("name") + ", " + model.getJSONObject("meta").getLong("totalBytes") + " bytes.");
            GitHubLibrary.Transport offline = (url, headers, body, out, limit) -> { throw new IOException("offline"); };
            GitHubLibrary reopened = new GitHubLibrary(temporary, offline, noSecrets);
            if (!reopened.prepare(model.getString("id")).getBoolean("cached")) throw new AssertionError("Offline reopen failed");
            System.out.println("Real downloaded model reopened with networking disabled.");
        } finally { OfflineLibrary.delete(temporary); }
    }
}
