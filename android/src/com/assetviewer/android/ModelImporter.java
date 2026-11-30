package com.assetviewer.android;

import java.io.*;
import java.util.zip.*;

/** Bounded streaming import. Callers only publish the staging directory after successful scanning. */
final class ModelImporter {
    static final class Budget {
        long bytes;
        int files, entries;
        final int maxFiles;
        final long maxFileBytes, maxTotalBytes;
        Budget() { this(5000, 250L * 1024 * 1024, 512L * 1024 * 1024); }
        Budget(int files, long fileBytes, long totalBytes) { maxFiles = files; maxFileBytes = fileBytes; maxTotalBytes = totalBytes; }
    }
    static void copy(InputStream in, File target, Budget budget) throws IOException {
        if (++budget.files > budget.maxFiles || target.exists()) throw new IOException("文件数量超过限制，或存在重复文件名");
        if (!target.getParentFile().isDirectory() && !target.getParentFile().mkdirs()) throw new IOException("无法创建目录");
        long size = 0;
        try (OutputStream out = new FileOutputStream(target)) {
            byte[] buf = new byte[64 * 1024]; int n;
            while ((n = in.read(buf)) != -1) {
                size += n; budget.bytes += n;
                if (size > budget.maxFileBytes || budget.bytes > budget.maxTotalBytes) throw new IOException("导入限制：单文件 250 MB，解压后合计 512 MB");
                out.write(buf, 0, n);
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
