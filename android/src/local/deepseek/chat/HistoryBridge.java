package local.deepseek.chat;

import android.content.Context;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.io.File;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/** One SQLite thread across Activity, floating window, WebView recreation and heartbeat. */
final class HistoryBridge {
    private static final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
    private final HistoryVault vault;
    private final WebView view;
    private final File dataDirectory;
    private volatile String token;
    private volatile boolean closed;
    private ScheduledFuture<?> scheduled;
    private long lastBackup;
    private java.util.concurrent.Future<String> video;
    private String videoId;

    @JavascriptInterface public synchronized String inspectVideo(String capability, String key, double ms) {
        if (!authorized(capability) || key == null || key.length() > 2048 ||
                !Double.isFinite(ms) || ms < -1 || ms > Long.MAX_VALUE / 1000L ||
                (video != null && !video.isDone())) return "";
        videoId = UUID.randomUUID().toString();
        video = worker.submit(() -> {
            if (!authorized(capability) || vault.guarded()) return "";
            return WorkspaceVideo.inspect(vault.files.active, key, (long)ms);
        });
        return videoId;
    }

    @JavascriptInterface public synchronized String videoResult(String capability, String id) {
        if (!authorized(capability) || video == null || !videoId.equals(id)) return "";
        if (!video.isDone()) return "pending";
        try { return video.get(); }
        catch (Exception failed) { return ""; }
        finally { video = null; }
    }

    HistoryBridge(Context context, WebView view) {
        this.view = view;
        dataDirectory = context.getDataDir();
        vault = new HistoryVault(new File(context.getNoBackupFilesDir(), "singula-history"),
                AndroidHistoryDatabase::new);
    }

    // Only aggregate sizes of the two known WebView stores. Do not emit paths or content.
    private long legacyBytes(File directory, int depth) {
        if (depth < 0 || !directory.isDirectory() || java.nio.file.Files.isSymbolicLink(directory.toPath())) return 0L;
        File[] entries = directory.listFiles();
        long bytes = 0L;
        if (entries != null) for (File f : entries) {
            if (java.nio.file.Files.isSymbolicLink(f.toPath())) continue;
            bytes += f.isDirectory() ? legacyBytes(f, depth - 1) : f.length();
        }
        return bytes;
    }

    void resetPage() {
        token = null;
        worker.execute(() -> {
            try { vault.shutdown(); } catch (Exception ignored) { /* No unpublished transaction is reused. */ }
        });
    }

    boolean authorized(String capability) {
        return !closed && capability != null && capability.equals(token);
    }

    String authorizeMainPage() {
        if (token == null) token = UUID.randomUUID().toString();
        android.util.Log.i("SingulaHistory", "page");
        return token;
    }

    @JavascriptInterface public void event(String capability, int stage, int count, int reason) {
        if (closed || capability == null || !capability.equals(token)) return;
        if (stage < 1 || stage > 41 || count < 0 || count > 10000000 || reason < 0 || reason > 150) return;
        android.util.Log.i("SingulaHistory", "event " + stage + " " + count + " " + reason);
    }

    @JavascriptInterface public String call(String capability, String op, String table,
                                            String key, String arg, int part) {
        if (closed || capability == null || !capability.equals(token)) return "!unauthorized";
        try {
            return worker.submit(() -> {
                if (closed || !capability.equals(token)) return "!unauthorized";
                try {
                    String value = vault.call(op, table, key, arg, part);
                    if ("state".equals(op) && "new".equals(value)) {
                        long hw = legacyBytes(new File(dataDirectory, "app_hws_webview/Default/IndexedDB"), 5);
                        long web = legacyBytes(new File(dataDirectory, "app_webview/Default/IndexedDB"), 5);
                        android.util.Log.i("SingulaHistory", "legacy " + hw + " " + web);
                    }
                    if ("backup".equals(op)) lastBackup = System.currentTimeMillis();
                    if (vault.pending && scheduled == null && !vault.guarded()) {
                        long delay = Math.max(12000, 120000 - (System.currentTimeMillis() - lastBackup));
                        schedule(delay);
                    }
                    return "+" + value;
                } catch (Exception e) {
                    android.util.Log.w("SingulaHistory", "rejected " + e.getClass().getSimpleName());
                    if (e instanceof android.database.sqlite.SQLiteDatabaseCorruptException) vault.guard();
                    if (vault.busy() && !"memoryWrite".equals(op) && !"memoryRead".equals(op)) {
                        try { vault.call("abort", "", "", "", 0); } catch (Exception ignored) {}
                    }
                    return vault.guarded() ? "!protected" : vault.backupFailed ? "!backup" : "!storage";
                }
            }).get();
        } catch (Exception failure) { return "!storage"; }
    }

    private void schedule(long delay) {
        scheduled = worker.schedule(() -> {
            scheduled = null;
            if (closed || !vault.pending || vault.guarded()) return;
            if (vault.busy()) { schedule(3000); return; }
            try {
                vault.backup(false);
                lastBackup = System.currentTimeMillis();
                notifyPage(true);
            } catch (Exception error) {
                notifyPage(false);
                schedule(300000);
            }
        }, delay, TimeUnit.MILLISECONDS);
    }

    private void notifyPage(boolean ok) {
        android.util.Log.i("SingulaHistory", ok ? "backup complete" : "backup failed");
        if (closed) return;
        view.post(() -> {
            if (!closed) view.evaluateJavascript("window.dispatchEvent(new CustomEvent('singula-backup',"
                    + "{detail:" + ok + "}))", null);
        });
    }

    void close() {
        closed = true;
        token = null;
        worker.execute(() -> {
            if (scheduled != null) scheduled.cancel(false);
            try {
                vault.shutdown();
                if (vault.pending && !vault.guarded()) vault.backup(false);
            } catch (Exception ignored) {
                // Startup compares the last save with the last snapshot and retries.
            } finally {
                try { vault.shutdown(); } catch (Exception ignored) {}
            }
        });
    }
}
