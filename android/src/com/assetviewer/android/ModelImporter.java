package com.assetviewer.android;

import java.io.*;
import java.util.zip.*;

/** Bounded streaming import. Callers only publish the staging directory after successful scanning. */
final class ModelImporter {
    interface Progress { void update(int files, long bytes, String file); }
    static final class Budget {
        long bytes, lastReportMs;
        int files, entries;
        final int maxFiles;
        final long maxFileBytes, maxTotalBytes;
        Progress progress = (files, bytes, file) -> { };
        Budget() { this(50000, 1024L * 1024 * 1024, 8L * 1024 * 1024 * 1024); }
        Budget(int files, long fileBytes, long totalBytes) { maxFiles = files; maxFileBytes = fileBytes; maxTotalBytes = totalBytes; }
        void report(String file, boolean force) {
            long now = System.currentTimeMillis();
            if (!force && now - lastReportMs < 150) return;
            lastReportMs = now;
            progress.update(files, bytes, file == null ? "" : file);
        }
    }
    private static String formatBytes(long bytes) {
        if (bytes >= 1024L * 1024 * 1024 && bytes % (1024L * 1024 * 1024) == 0) return (bytes / (1024L * 1024 * 1024)) + " GB";
        if (bytes >= 1024L * 1024 && bytes % (1024L * 1024) == 0) return (bytes / (1024L * 1024)) + " MB";
        return bytes + " B";
    }
    static void copy(InputStream in, File target, Budget budget) throws IOException {
        if (++budget.files > budget.maxFiles || target.exists()) throw new IOException("文件数量超过限制（最多 " + budget.maxFiles + " 个），或存在重复文件名");
        if (!target.getParentFile().isDirectory() && !target.getParentFile().mkdirs()) throw new IOException("无法创建目录");
        String label = target.getName();
        budget.report(label, budget.files == 1);
        long size = 0;
        try (OutputStream out = new FileOutputStream(target)) {
            byte[] buf = new byte[64 * 1024]; int n;
            while ((n = in.read(buf)) != -1) {
                size += n; budget.bytes += n;
                if (size > budget.maxFileBytes || budget.bytes > budget.maxTotalBytes) throw new IOException("导入限制：单文件 " + formatBytes(budget.maxFileBytes) + "，解压后合计 " + formatBytes(budget.maxTotalBytes));
                out.write(buf, 0, n);
                budget.report(label, false);
            }
        }
    }
    static void unzip(InputStream input, File dir, Budget budget) throws IOException {
        try (ZipInputStream zip = new ZipInputStream(input)) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (++budget.entries > budget.maxFiles * 2) throw new IOException("ZIP 目录项过多");
                String name = entry.getName();
                File target = OfflineLibrary.safe(dir, name);
                if (!entry.isDirectory() && !name.startsWith("__MACOSX/")) copy(zip, target, budget);
                zip.closeEntry();
            }
        }
    }
}
