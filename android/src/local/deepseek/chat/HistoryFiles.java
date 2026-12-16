package local.deepseek.chat;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.Base64;
import java.util.UUID;

final class HistoryFiles {
    final File root, recovery, active, incoming, marker, secondMarker, first, second, protectedCopy, damagedRecord;
    private final HistoryDatabase.Factory factory;

    HistoryFiles(File root, HistoryDatabase.Factory factory) {
        this.root = root;
        recovery = new File(root.getParentFile(), root.getName() + "-recovery");
        this.factory = factory;
        active = new File(root, "history.db");
        incoming = new File(root, "migration.db");
        marker = new File(root, "activated");
        secondMarker = new File(recovery, "activated");
        first = new File(recovery, "automatic-a.db");
        second = new File(recovery, "automatic-b.db");
        protectedCopy = new File(recovery, "before-delete.db");
        damagedRecord = new File(root, "verify-on-open");
    }

    void prepare() throws IOException {
        if (!root.isDirectory() && !root.mkdirs()) throw new IOException();
        if (!recovery.isDirectory() && !recovery.mkdirs()) throw new IOException();
        // Upgrade existing 0.2.1 snapshots on the same filesystem. Never replace
        // an existing destination or discard a previous snapshot on failure.
        for (File copy : new File[]{first, second, protectedCopy}) {
            File old = new File(root, copy.getName());
            if (old.isFile() && !copy.exists()) {
                requireClean(old);
                move(old, copy);
            }
        }
    }
    static MessageDigest sha() {
        try { return MessageDigest.getInstance("SHA-256"); }
        catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }
    static String digest(byte[] bytes) {
        return Base64.getEncoder().encodeToString(sha().digest(bytes));
    }
    static void move(File from, File to) throws IOException {
        Files.move(from.toPath(), to.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
    }
    private static void atomic(File file, byte[] bytes) throws IOException {
        File next = new File(file.getPath() + ".next");
        try (FileOutputStream out = new FileOutputStream(next)) {
            out.write(bytes);
            out.getFD().sync();
        }
        move(next, file);
    }
    void activate() throws IOException {
        if (!marker.isFile()) atomic(marker, new byte[]{1});
        if (!secondMarker.isFile()) atomic(secondMarker, new byte[]{1});
    }
    boolean hasPriorData() {
        return marker.exists() || secondMarker.exists() || damagedRecord.exists() ||
                first.exists() || second.exists() || protectedCopy.exists()
                || new File(active + "-journal").exists() || new File(active + "-wal").exists();
    }
    // Only discard an interrupted, unpublished working copy. The legacy DB is never deleted.
    void discardIncoming() throws IOException {
        for (String suffix : new String[]{"", "-journal", "-wal", "-shm"}) {
            Files.deleteIfExists(new File(incoming + suffix).toPath());
        }
    }
    static void requireClean(File file) throws IOException {
        if (new File(file + "-wal").length() != 0 || new File(file + "-journal").length() != 0) {
            throw new IOException();
        }
    }

    private void copyChecked(File source, File destination) throws IOException {
        requireClean(source);
        long length = source.length();
        if (length <= 0 || root.getUsableSpace() < length + 16L * 1024 * 1024) throw new IOException();
        MessageDigest written = sha(), read = sha();
        byte[] block = new byte[131072];
        try (InputStream in = new FileInputStream(source);
             FileOutputStream out = new FileOutputStream(destination)) {
            int count;
            while ((count = in.read(block)) != -1) {
                out.write(block, 0, count);
                written.update(block, 0, count);
            }
            out.getFD().sync();
        }
        try (InputStream in = new FileInputStream(destination)) {
            int count;
            while ((count = in.read(block)) != -1) read.update(block, 0, count);
        }
        if (destination.length() != length || !MessageDigest.isEqual(written.digest(), read.digest())) {
            throw new IOException();
        }
        HistoryDatabase db = factory.open(destination, false, true);
        try { HistoryVault.validate(db, true); }
        finally { db.close(); }
    }
    void markDamage() throws IOException { atomic(damagedRecord, new byte[]{1}); }

    // Empty updates (including a rename in a folder-only library) still need a
    // current snapshot. Keep the most recent populated automatic copy separately.
    private boolean populated(File file) {
        if (!file.isFile()) return false;
        try {
            requireClean(file);
            HistoryDatabase db = factory.open(file, false, true);
            try {
                HistoryVault.validate(db, true);
                return HistoryVault.hasContent(db);
            } finally { db.close(); }
        } catch (IOException | RuntimeException invalid) { return false; }
    }
    void backup(boolean protect, boolean empty) throws IOException {
        File older = first.lastModified() <= second.lastModified() ? first : second;
        File newer = older == first ? second : first;
        File destination = protect ? protectedCopy : older;
        if (!protect && empty && !populated(newer) && populated(older)) destination = newer;
        File temp = new File(recovery, "backup.tmp");
        try {
            copyChecked(active, temp);
            move(temp, destination);
        } finally { Files.deleteIfExists(temp.toPath()); }
    }

    File[] copies() {
        File[] files = {first, second, protectedCopy};
        Arrays.sort(files, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        return files;
    }
    long newestTime() {
        for (File f : copies()) if (f.isFile()) return f.lastModified();
        return 0;
    }
    long automaticTime() { return Math.max(first.lastModified(), second.lastModified()); }

    // Explicit recovery only. Preserve the damaged database AND all its journals.
    void restore() throws IOException {
        File work = new File(root, "restore.tmp");
        boolean valid = false;
        for (File file : copies()) {
            if (!file.isFile()) continue;
            try {
                copyChecked(file, work);
                valid = true;
                break;
            } catch (IOException | RuntimeException failure) {
                Files.deleteIfExists(work.toPath());
            }
        }
        if (!valid) throw new IOException();
        File damaged = new File(root, "damaged-" + UUID.randomUUID());
        if (!damaged.mkdir()) throw new IOException();
        activate();
        for (String suffix : new String[]{"", "-journal", "-wal", "-shm"}) {
            File old = new File(active + suffix);
            if (old.exists()) move(old, new File(damaged, old.getName()));
        }
        move(work, active);
    }

    private static byte[] readMemory(File file) throws IOException {
        if (!file.isFile()) return null;
        byte[] packed = Files.readAllBytes(file.toPath());
        if (packed.length < 32) return null;
        MessageDigest sha = sha();
        sha.update(packed, 32, packed.length - 32);
        return MessageDigest.isEqual(Arrays.copyOf(packed, 32), sha.digest()) ? packed : null;
    }

    // The primary is the commit point. Repair a missing or invalid copy from a
    // verified peer. Never overwrite two unreadable files with a default value.
    // A literal JSON null is a tombstone, so an old WebView copy cannot resurrect a deletion.
    String memory(String key, String value) throws IOException {
        if (!"chat-demo:active-folder".equals(key) && !"chat-demo:chat-memory".equals(key) &&
                (!key.startsWith("chat-demo:folder:") || !key.endsWith(":chat-demo:chat-memory"))) {
            throw new IllegalArgumentException();
        }
        String name = Base64.getUrlEncoder().withoutPadding().encodeToString(sha().digest(key.getBytes(StandardCharsets.UTF_8)));
        File file = new File(root, "memory-" + name);
        File mirror = new File(recovery, "mirror-" + name);
        byte[] primary = readMemory(file);
        byte[] other = readMemory(mirror);
        if (primary == null && other == null && (file.exists() || mirror.exists())) throw new IOException();
        if (value != null) {
            byte[] data = value.getBytes(StandardCharsets.UTF_8);
            ByteArrayOutputStream packed = new ByteArrayOutputStream();
            packed.write(sha().digest(data));
            packed.write(data);
            byte[] bytes = packed.toByteArray();
            atomic(file, bytes);
            atomic(mirror, bytes);
            return "";
        }
        byte[] valid = primary != null ? primary : other;
        if (valid == null) return "";
        if (!Arrays.equals(primary, other)) {
            // A failed repair (e.g. full disk) must not hide the remaining good copy.
            try { atomic(primary == null ? file : mirror, valid); } catch (IOException ignored) {}
        }
        return new String(valid, 32, valid.length - 32, StandardCharsets.UTF_8);
    }
}
