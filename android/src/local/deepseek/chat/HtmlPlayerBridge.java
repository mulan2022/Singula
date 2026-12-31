package local.deepseek.chat;

import android.content.Intent;
import android.os.Build;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.json.JSONObject;

/** Registered only on the chat WebView. Hand off one complete document, never a caller-supplied path. */
final class HtmlPlayerBridge {
    private final ChatWebView chat;
    private final HistoryBridge history;
    private File file;
    private FileOutputStream stream;
    private long remaining;
    private String ticket;

    HtmlPlayerBridge(ChatWebView chat, HistoryBridge history) {
        this.chat = chat;
        this.history = history;
    }

    synchronized void reset() {
        if (stream != null) try { stream.close(); } catch (IOException ignored) {}
        if (file != null) file.delete();
        file = null;
        stream = null;
        ticket = null;
    }

    @JavascriptInterface public synchronized String begin(String token, double size) {
        if (!history.authorized(token) || !Double.isFinite(size) || size <= 0 || size != Math.floor(size)) return "";
        reset();
        try {
            File dir = new File(chat.view.getContext().getCacheDir(), "html-player");
            if (!dir.isDirectory() && !dir.mkdirs()) return "";
            File[] old = dir.listFiles();
            if (old != null) for (File item : old) {
                if (item.lastModified() < System.currentTimeMillis() - 86400000L) item.delete();
            }
            ticket = UUID.randomUUID().toString();
            file = new File(dir, ticket);
            stream = new FileOutputStream(file);
            remaining = (long) size;
            return ticket;
        } catch (Exception error) { reset(); return ""; }
    }

    private boolean owns(String token, String id) {
        return history.authorized(token) && ticket != null && ticket.equals(id);
    }

    @JavascriptInterface public synchronized boolean append(String token, String id, String encoded) {
        if (!owns(token, id) || encoded == null || encoded.length() > 131072) return false;
        try {
            byte[] bytes = Base64.decode(encoded, Base64.NO_WRAP);
            if (bytes.length > remaining) return false;
            stream.write(bytes);
            remaining -= bytes.length;
            return true;
        } catch (Exception error) { reset(); return false; }
    }

    @JavascriptInterface public synchronized void cancel(String token, String id) {
        if (owns(token, id)) reset();
    }

    @JavascriptInterface public synchronized boolean launch(String token, String id, String document, String labels) {
        if (!owns(token, id) || remaining != 0 || document == null || document.length() > 4096 ||
                labels == null || labels.length() > 8192) return false;
        try {
            stream.close();
            JSONObject ui = new JSONObject(labels);
            String name = ui.getString("name");
            if (!name.toLowerCase(java.util.Locale.ROOT).matches(".*[.]html?")) return false;
            String site = UUID.nameUUIDFromBytes(document.getBytes(StandardCharsets.UTF_8)).toString();
            File ready = file;
            boolean queued = chat.view.post(() -> {
                MainActivity owner = chat.activity();
                if (history.authorized(token) && owner != null && owner.isChatActivityVisible()) {
                    Class<?> target = Build.VERSION.SDK_INT >= 28 ? HtmlPlayerActivity.class : HtmlPlayerActivity.Legacy.class;
                    try {
                        owner.startActivity(new Intent(owner, target).putExtra("ticket", id)
                                .putExtra("site", site).putExtra("ui", labels));
                        return;
                    } catch (RuntimeException ignored) {}
                }
                ready.delete();
            });
            if (!queued) return false;
            file = null;
            stream = null;
            ticket = null;
            return true;
        } catch (Exception error) { reset(); return false; }
    }
}
