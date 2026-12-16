package local.deepseek.chat;

import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;
import android.system.Os;
import android.system.OsConstants;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.spec.*;
import java.util.*;
import java.util.zip.*;
import javax.crypto.*;
import javax.crypto.spec.*;

/** Explicit USB-only diagnostic build. No WebView, no automatic import and no network. */
public final class UsbSnapshotActivity extends Activity {
    private static final String FILE = "singula-check-2.bin";
    private final List<String> fileTypes = new ArrayList<>();
    private static final Object LOCK = new Object();
    private final List<File> files = new ArrayList<>();
    private final List<String> names = new ArrayList<>();
    private final Map<String, long[]> inventory = new TreeMap<>();
    private int skipped;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView text = new TextView(this);
        text.setTextSize(18);
        text.setPadding(60,180,50,60);
        setContentView(text);
        text.setText("Singula · USB 本机检查\n\n正在读取对话数据库并加密。暂时不要打开聊天页。");
        new Thread(() -> {
            String result;
            synchronized (LOCK) {
                try { result = copy(); }
                catch (Exception failed) { result = "未能生成副本。原始记录未修改。\n" + failed.getClass().getSimpleName(); }
            }
            final String message = result;
            runOnUiThread(() -> { if (!isDestroyed()) text.setText("Singula · USB 本机检查\n\n" + message); });
        }, "usb-db-snapshot").start();
    }

    private static String fileKind(File file) {
        byte[] h = new byte[24];
        try (InputStream in = new FileInputStream(file)) {
            int n = in.read(h);
            if (n < 1) return "empty";
            String header = new String(h, StandardCharsets.ISO_8859_1);
            if (header.startsWith("SQLite format 3")) return "sqlite";
            if (header.startsWith("PK\u0003\u0004")) return "zip";
            if (header.startsWith("dex\n")) return "android-code";
            if (header.startsWith("\u007fELF")) return "library";
            if (header.startsWith("RIFF") || header.startsWith("OggS") || header.contains("ftyp")) return "media";
            if (header.startsWith("\u001f\u008b")) return "gzip";
            if (header.startsWith("{") || header.startsWith("[")) return "json-like";
        } catch (IOException invalid) { return "unreadable"; }
        return "other";
    }

    private void visit(File dir, String path, int depth) {
        if (depth > 32) { skipped++; return; }
        File[] children = dir.listFiles();
        if (children == null) { skipped++; return; }
        for (File file : children) {
            String name = path + "/" + file.getName();
            String lower = name.toLowerCase(Locale.ROOT);
            boolean indexed = lower.contains("/indexeddb/") || lower.contains(".indexeddb.")
                || lower.contains("/indexeddb.") || lower.contains("/indexeddb_");
            if (lower.contains("/local storage/") || lower.contains("/localstorage/")
                    || lower.contains("/session storage/") || lower.contains("/shared_prefs/")) continue;
            int mode;
            try { mode = Os.lstat(file.getAbsolutePath()).st_mode; }
            catch (Exception inaccessible) { skipped++; continue; }
            if (OsConstants.S_ISDIR(mode)) {
                visit(file, name, depth + 1);
            } else if (OsConstants.S_ISREG(mode)) {
                String[] parts = name.split("/");
                String top = parts.length > 2 ? parts[1] : "root";
                String kind = indexed ? "indexeddb" : lower.endsWith(".ldb") || lower.endsWith(".sst")
                    || lower.contains("/leveldb/") ? "other-level" :
                    lower.matches(".*\\.(db|sqlite|sqlite3)(-wal|-shm)?") ? "other-db" : "other";
                String bucket = parts[0] + "/" + (top.matches("[a-zA-Z0-9_.-]{1,55}") ? top : "misc") + "/" + kind;
                long[] counts = inventory.get(bucket);
                if (counts == null) { counts = new long[2]; inventory.put(bucket, counts); }
                counts[0]++; counts[1] += file.length();
                if (!indexed && (top.equals("files") || file.length() >= 100000 || !kind.equals("other"))) {
                    String leaf = file.getName().replaceAll("[^a-zA-Z0-9_.-]", "_");
                    if (leaf.length() > 64) leaf = "other";
                    fileTypes.add(bucket + " " + leaf + " " + file.length() + " " + file.lastModified() + " " + fileKind(file));
                }
                if (indexed && !name.contains("\\") && !name.contains("../")) {
                    files.add(file);
                    names.add(name);
                }
            }
        }
    }

    private String copy() throws Exception {
        File dest = getExternalCacheDir();
        if (dest == null) throw new IOException();
        File target = new File(dest, FILE);
        if (target.exists()) return "已保留此前的加密副本，未覆盖。";
        visit(getDataDir().getCanonicalFile(), "user", 0);
        File de = createDeviceProtectedStorageContext().getDataDir().getCanonicalFile();
        if (de.isDirectory() && !de.equals(getDataDir().getCanonicalFile())) visit(de, "device", 0);
        long total = 0;
        for (File f : files) total += f.length();
        if (total > dest.getUsableSpace() - 256L*1024*1024) throw new IOException();
        ByteArrayOutputStream keyBytes = new ByteArrayOutputStream();
        byte[] buffer = new byte[65536];
        try (InputStream in = getAssets().open("recipient.der")) {
            int n;
            while ((n=in.read(buffer)) != -1) keyBytes.write(buffer,0,n);
        }
        PublicKey recipient = KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(keyBytes.toByteArray()));
        KeyGenerator aes = KeyGenerator.getInstance("AES");
        aes.init(256);
        SecretKey key = aes.generateKey();
        Cipher wrap = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding");
        wrap.init(Cipher.ENCRYPT_MODE, recipient, new OAEPParameterSpec("SHA-256", "MGF1",
            MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT));
        byte[] wrapped = wrap.doFinal(key.getEncoded());
        byte[] iv = new byte[12];
        new SecureRandom().nextBytes(iv);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, iv));
        File tmp = File.createTempFile("usb-db-", ".part", dest);
        try {
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write("SGUSB1".getBytes(StandardCharsets.US_ASCII));
                out.write(wrapped);
                out.write(iv);
                try (ZipOutputStream zip = new ZipOutputStream(new BufferedOutputStream(new CipherOutputStream(out,cipher)))) {
                    zip.setLevel(1);
                    StringBuilder meta = new StringBuilder("skipped " + skipped + "\n");
                    for (Map.Entry<String,long[]> e : inventory.entrySet()) {
                        meta.append(e.getKey()).append(" ").append(e.getValue()[0]).append(" ").append(e.getValue()[1]).append("\n");
                    }
                    zip.putNextEntry(new ZipEntry("inventory.txt"));
                    zip.write(meta.toString().getBytes(StandardCharsets.UTF_8));
                    zip.closeEntry();
                    zip.putNextEntry(new ZipEntry("file-types.txt"));
                    for (String note : fileTypes) zip.write((note + "\n").getBytes(StandardCharsets.UTF_8));
                    zip.closeEntry();
                    for (int i=0; i<files.size(); i++) {
                        File f=files.get(i);
                        long size=f.length(), time=f.lastModified();
                        ZipEntry entry=new ZipEntry(names.get(i));
                        entry.setTime(time);
                        zip.putNextEntry(entry);
                        try (InputStream in = new FileInputStream(f)) {
                            int n;
                            while ((n=in.read(buffer)) != -1) zip.write(buffer,0,n);
                        }
                        zip.closeEntry();
                        if (entry.getSize()!=size || size!=f.length() || time!=f.lastModified()) throw new IOException();
                    }
                }
            }
            if (!tmp.renameTo(target)) throw new IOException();
        } finally { if (tmp.exists()) tmp.delete(); }
        return "加密副本已生成。可识别的数据库文件 " + files.size() + " 个，共 " + total +
            " 字节。\n正在等待电脑核对。文件数量不代表对话数量。";
    }
}
