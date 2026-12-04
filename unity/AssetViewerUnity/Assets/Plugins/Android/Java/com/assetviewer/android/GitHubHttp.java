package com.assetviewer.android;

import java.io.*;
import java.net.*;
import java.util.*;

/** Native repository requests; arbitrary WebView networking stays disabled. */
final class GitHubHttp implements GitHubLibrary.Transport {
    static void validate(URL url) throws IOException {
        String host = url.getHost().toLowerCase(Locale.ROOT);
        if (!"https".equals(url.getProtocol()) || (url.getPort() != -1 && url.getPort() != 443) || url.getUserInfo() != null ||
            !(host.equals("github.com") || host.equals("api.github.com") || host.endsWith(".githubusercontent.com") || host.endsWith(".github.com") || host.endsWith(".s3.amazonaws.com") || CodeupProvider.downloadHost(host) || GiteeProvider.downloadHost(host)))
            throw new IOException("拒绝非 GitHub / Codeup / Gitee HTTPS 下载地址");
    }
    public long transfer(String address, Map<String, String> supplied, byte[] body, OutputStream out, long limit) throws Exception {
        URL url = new URL(address); Map<String, String> headers = new HashMap<>(supplied);
        String service = GiteeProvider.downloadHost(url.getHost().toLowerCase(Locale.ROOT)) ? "Gitee" : CodeupProvider.downloadHost(url.getHost().toLowerCase(Locale.ROOT)) ? "Codeup" : "GitHub";
        long deadline = System.nanoTime() + 10L * 60 * 1000 * 1000 * 1000;
        for (int redirects = 0; redirects <= 5; redirects++) {
            if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException("下载已中断");
            validate(url);
            HttpURLConnection connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(20000); connection.setReadTimeout(45000); connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("User-Agent", "AssetViewer-Android/1.0");
            connection.setRequestProperty("Accept-Encoding", "identity");
            for (Map.Entry<String, String> header : headers.entrySet()) connection.setRequestProperty(header.getKey(), header.getValue());
            try {
                if (body != null) {
                    connection.setRequestMethod("POST"); connection.setDoOutput(true); connection.setFixedLengthStreamingMode(body.length);
                    try (OutputStream request = connection.getOutputStream()) { request.write(body); }
                }
                int status = connection.getResponseCode();
                if (Arrays.asList(301, 302, 303, 307, 308).contains(status)) {
                    String location = connection.getHeaderField("Location"); if (location == null) throw new IOException(service + " 重定向缺少地址");
                    URL next = new URL(url, location); validate(next);
                    if (url.getHost().equals("gitee.com") && url.getPath().startsWith("/api/v5/") && (!next.getHost().equals("gitee.com") || !next.getPath().startsWith("/api/v5/"))) throw new IOException("Gitee API 禁止跨域跳转");
                    if (!url.getHost().equalsIgnoreCase(next.getHost())) {
                        boolean repositoryAuth = headers.keySet().stream().anyMatch(key -> key.equalsIgnoreCase("x-yunxiao-token")) || (body != null && (CodeupProvider.apiHost(url.getHost()) || url.getHost().equals("codeup.aliyun.com") || url.getHost().equals("gitee.com")));
                        if (repositoryAuth) throw new IOException(service + " 认证端点不允许跨域跳转");
                        headers.keySet().removeIf(key -> key.equalsIgnoreCase("Authorization") || key.equalsIgnoreCase("Cookie") || key.equalsIgnoreCase("x-yunxiao-token"));
                    }
                    if (status == 303 || ((status == 301 || status == 302) && body != null)) body = null;
                    url = next; continue;
                }
                if (status == 401) throw new IOException(service + " Token 无效或已过期（401），请重新填写。");
                if (status == 403 || status == 429) throw new IOException(service + " 权限不足或达到请求限额（" + status + "），请检查读取权限或稍后重试。");
                if (status == 404) throw new IOException(service + " 仓库、分支或文件不存在（404），请检查接入点及私有仓库读取权限。");
                if (status < 200 || status >= 300) throw new IOException(service + " 请求失败（HTTP " + status + "）");
                long expected = connection.getContentLengthLong(), count = 0;
                if (expected > limit) throw new IOException(service + " 文件超过下载容量限制；大文件请使用 Git LFS");
                try (InputStream input = connection.getInputStream()) {
                    byte[] buffer = new byte[64 * 1024]; int n;
                    while ((n = input.read(buffer)) != -1) {
                        if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException("下载已中断");
                        count += n;
                        if (count > limit) throw new IOException(service + " 文件超过下载容量限制；大文件请使用 Git LFS");
                        if (System.nanoTime() > deadline) throw new IOException(service + " 下载超时，请重试");
                        out.write(buffer, 0, n);
                    }
                }
                if (expected >= 0 && expected != count) throw new IOException(service + " 下载不完整，请重试");
                return count;
            } finally { connection.disconnect(); }
        }
        throw new IOException(service + " 重定向次数过多");
    }
}
