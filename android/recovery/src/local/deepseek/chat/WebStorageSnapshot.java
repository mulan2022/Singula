package local.deepseek.chat;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

/** The first verified snapshot stays private, including any localStorage credentials. */
final class WebStorageSnapshot {
    private static final String ARCHIVE = "singula-web-storage-v2.zip";
    long databaseBytes;
    long totalBytes;
    int fileCount;
    int indexedFiles;
    long indexedBytes;

    private static boolean isIndexed(String name) {
        return name.contains("/indexeddb/") || name.contains(".indexeddb.")
            || name.contains("/indexeddb.") || name.contains("/indexeddb_");
    }

    private static boolean isDatabasePath(String name) {
        return isIndexed(name) || name.contains("/webstorage/") || name.contains("/databases/")
            || name.endsWith(".ldb") || name.endsWith(".sst")
            || name.matches(".*\\.(sqlite3?|db)(-(wal|shm|journal))?");
    }

    private static boolean isStoragePath(String name) {
        return isDatabasePath(name) || name.contains("/local storage/") || name.contains("/localstorage/")
            || name.contains("/leveldb/") || name.contains("/quotamanager") || name.contains("/webviewlocalstorage/");
    }

    private static List<Path> storageFiles(Path root) throws IOException {
        // WebView provider names differ. Match storage components throughout our own data
        // directory. Files.walkFileTree does not follow child symlinks by default.
        List<Path> candidates = new ArrayList<>();
        Set<Path> levelDirs = new HashSet<>();
        Files.walkFileTree(root, new SimpleFileVisitor<Path>() {
            @Override public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) {
                if (!attrs.isRegularFile()) return FileVisitResult.CONTINUE;
                String leaf = file.getFileName().toString().toLowerCase(Locale.ROOT);
                if (leaf.endsWith(".ldb") || leaf.endsWith(".sst") || leaf.startsWith("manifest-")) {
                    levelDirs.add(file.getParent());
                }
                candidates.add(file);
                return FileVisitResult.CONTINUE;
            }
        });
        List<Path> files = new ArrayList<>();
        for (Path file : candidates) {
            String name = "/" + relativeName(root, file).toLowerCase(Locale.ROOT);
            if (isStoragePath(name) || (levelDirs.contains(file.getParent()) &&
                    file.getFileName().toString().matches("(?i)CURRENT|MANIFEST-.*|LOG(\\.old)?|[0-9]+\\.(log|dbtmp)"))) {
                files.add(file);
            }
        }
        return files;
    }

    private static String relativeName(Path root, Path file) {
        return root.relativize(file).toString().replace(File.separatorChar, '/');
    }

    static synchronized WebStorageSnapshot preserve(File data, File privateDir) throws IOException {
        // Keep v1 intact even if that older scan matched nothing. Never freeze an empty result.
        File archive = new File(privateDir, ARCHIVE);
        if (archive.exists()) return verify(archive);
        Path root = data.getCanonicalFile().toPath();
        List<Path> files = storageFiles(root);
        if (files.isEmpty()) return new WebStorageSnapshot();
        long required = 8L * 1024 * 1024;
        for (Path file : files) required += Files.size(file) + 512;
        if (privateDir.getUsableSpace() < required) throw new IOException("space");

        File partial = File.createTempFile("singula-preserve-", ".part", privateDir);
        try {
            byte[] buffer = new byte[65536];
            try (FileOutputStream out = new FileOutputStream(partial);
                 ZipOutputStream zip = new ZipOutputStream(new BufferedOutputStream(out))) {
                zip.setLevel(1);
                zip.putNextEntry(new ZipEntry("snapshot-v2/"));
                zip.closeEntry();
                for (Path path : files) {
                    long length = Files.size(path);
                    long modified = Files.getLastModifiedTime(path).toMillis();
                    ZipEntry entry = new ZipEntry(relativeName(root, path));
                    entry.setTime(modified);
                    zip.putNextEntry(entry);
                    try (InputStream in = new BufferedInputStream(new FileInputStream(path.toFile()))) {
                        int n;
                        while ((n = in.read(buffer)) != -1) zip.write(buffer, 0, n);
                    }
                    zip.closeEntry();
                    if (entry.getSize() != length || Files.size(path) != length
                            || Files.getLastModifiedTime(path).toMillis() != modified) {
                        throw new IOException("changed");
                    }
                }
                zip.finish();
                zip.flush();
                out.getFD().sync();
            }
            WebStorageSnapshot info = verify(partial);
            if (info.fileCount != files.size()) throw new IOException("incomplete");
            if (info.totalBytes == 0) return info;
            Files.move(partial.toPath(), archive.toPath());
            return info;
        } finally {
            if (partial.exists()) partial.delete();
        }
    }

    private static WebStorageSnapshot verify(File archive) throws IOException {
        WebStorageSnapshot info = new WebStorageSnapshot();
        byte[] buffer = new byte[65536];
        try (ZipFile zip = new ZipFile(archive)) {
            if (zip.getEntry("snapshot-v2/") == null) throw new IOException("invalid");
            Enumeration<? extends ZipEntry> entries = zip.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                if (entry.isDirectory()) continue;
                CRC32 crc = new CRC32();
                long size = 0;
                try (InputStream in = zip.getInputStream(entry)) {
                    int n;
                    while ((n = in.read(buffer)) != -1) {
                        crc.update(buffer, 0, n);
                        size += n;
                    }
                }
                if (crc.getValue() != entry.getCrc() || entry.getSize() != size) throw new IOException("crc");
                info.fileCount++;
                info.totalBytes += size;
                String name = "/" + entry.getName().toLowerCase(Locale.ROOT);
                if (isDatabasePath(name)) info.databaseBytes += size;
                if (isIndexed(name)) {
                    info.indexedFiles++;
                    info.indexedBytes += size;
                }
            }
        }
        return info;
    }

    // A match is only a lead. Do not count the Local Storage records supplying the IDs.
    static int matchIndexedIds(File privateDir, List<String> ids) throws IOException {
        Set<String> found = new HashSet<>();
        List<String[]> needles = new ArrayList<>();
        for (String id : ids) {
            if (!id.matches("[a-zA-Z0-9_-]{12,80}")) continue;
            needles.add(new String[] { id,
                new String(id.getBytes(StandardCharsets.UTF_16BE), StandardCharsets.ISO_8859_1),
                new String(id.getBytes(StandardCharsets.UTF_16LE), StandardCharsets.ISO_8859_1) });
        }
        if (needles.isEmpty()) return -1;
        byte[] buffer = new byte[65536 + 160];
        boolean scanned = false;
        try (ZipFile zip = new ZipFile(new File(privateDir, ARCHIVE))) {
            Enumeration<? extends ZipEntry> entries = zip.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                String name = "/" + entry.getName().toLowerCase(Locale.ROOT);
                if (!isIndexed(name) || entry.isDirectory() || entry.getSize() == 0) continue;
                scanned = true;
                try (InputStream in = zip.getInputStream(entry)) {
                    int carry = 0, count;
                    while ((count = in.read(buffer, carry, 65536)) > 0) {
                        String block = new String(buffer, 0, count + carry, StandardCharsets.ISO_8859_1);
                        for (String[] needle : needles) {
                            if (!found.contains(needle[0]) && (block.contains(needle[0])
                                    || block.contains(needle[1]) || block.contains(needle[2]))) found.add(needle[0]);
                        }
                        int length = count + carry;
                        carry = Math.min(160, length);
                        System.arraycopy(buffer, length - carry, buffer, 0, carry);
                    }
                }
            }
        }
        return scanned ? found.size() : -1;
    }
}
