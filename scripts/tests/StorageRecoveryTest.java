package local.deepseek.chat;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Arrays;
import java.util.List;
import java.util.zip.ZipFile;

public final class StorageRecoveryTest {
    private static void check(boolean value) {
        if (!value) throw new AssertionError();
    }
    public static void main(String[] args) throws IOException {
        Path root = Files.createTempDirectory(Paths.get(args[0]), "storage-v2-");
        Path destination = Files.createDirectory(root.resolve("no_backup"));
        File output = destination.toFile();
        Path old = Files.write(destination.resolve("singula-original-web-storage-v1.zip"), new byte[] { 7 });
        Path archive = destination.resolve("singula-web-storage-v2.zip");
        check(WebStorageSnapshot.preserve(root.toFile(), output).fileCount == 0);
        check(!Files.exists(archive));

        Path profile = Files.createDirectories(root.resolve("app_vendor/Profiles/Default"));
        Path db = Files.createDirectories(profile.resolve("INDEXEDDB/https_localhost_0.indexeddb.leveldb"));
        Path raw = Files.createFile(db.resolve("000004.ldb"));
        check(WebStorageSnapshot.preserve(root.toFile(), output).totalBytes == 0);
        check(!Files.exists(archive));
        List<String> ids = Arrays.asList("sample-chat-id-01", "sample-chat-id-02", "sample-chat-id-03", "memory-only-id-04");
        byte[] data = new byte[65536 + 256];
        byte[] before = ids.get(0).getBytes(StandardCharsets.UTF_8);
        System.arraycopy(before, 0, data, 65532, before.length);
        Files.write(raw, data);
        Files.write(db.resolve("000005.log"), ids.get(1).getBytes(StandardCharsets.UTF_16LE));
        Path other = Files.createDirectories(root.resolve("app_webview/Default/WebStorage/1/IndexedDB"));
        Files.write(other.resolve("000013.ldb"), ids.get(2).getBytes(StandardCharsets.UTF_16BE));
        Files.write(Files.createDirectories(profile.resolve("Local Storage/leveldb")).resolve("000001.log"),
                ids.get(3).getBytes(StandardCharsets.UTF_8));
        Files.write(profile.resolve("Cookies"), new byte[] { 1 });
        Path unknown = Files.createDirectories(root.resolve("files/second-provider/store"));
        Files.write(unknown.resolve("MANIFEST-00013"), new byte[] { 1 });
        Files.write(unknown.resolve("000013.log"), new byte[] { 3 });
        WebStorageSnapshot result = WebStorageSnapshot.preserve(root.toFile(), output);
        check(result.fileCount == 6 && result.indexedFiles == 3 && result.indexedBytes > data.length);
        check(WebStorageSnapshot.matchIndexedIds(output, ids) == 3);
        check(WebStorageSnapshot.matchIndexedIds(output, ids.subList(3, 4)) == 0);
        try (ZipFile zip = new ZipFile(archive.toFile())) {
            check(zip.getEntry("app_vendor/Profiles/Default/Cookies") == null);
        }
        byte[] first = Files.readAllBytes(archive);
        Files.write(raw, new byte[] { 4 });
        check(WebStorageSnapshot.preserve(root.toFile(), output).indexedBytes == result.indexedBytes);
        check(Arrays.equals(first, Files.readAllBytes(archive)) && Arrays.equals(new byte[] { 7 }, Files.readAllBytes(old)));
        Files.write(archive, new byte[] { 9 });
        try {
            WebStorageSnapshot.preserve(root.toFile(), output);
            throw new AssertionError("corrupt snapshot accepted");
        } catch (IOException expected) {
            check(Files.size(archive) == 1);
        }
        System.out.println("PASS provider discovery, zero-match rescan, v1/v2 preservation, corruption, ID encodings, storage isolation");
    }
}
