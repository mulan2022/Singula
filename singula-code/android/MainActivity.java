package local.singula.code;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.*;
import android.util.Base64;
import android.view.*;
import android.webkit.*;
import android.widget.Toast;
import java.io.*;
import java.net.URLConnection;
import java.util.Collections;
import local.deepseek.chat.CodeSecrets;

public final class MainActivity extends Activity {
    private static final int PICK_FILE = 1, SAVE_FILE = 2;
    private final LocalFiles files = new LocalFiles();
    private ValueCallback<Uri[]> picker;
    private WebView web;
    private CodeSecrets secrets;
    private static final String CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        + "img-src 'self' blob: data:; font-src 'self' data:; frame-src 'self'; base-uri 'none'; "
        + "connect-src 'self' wss://relay.paseo.sh; worker-src 'self' blob:; form-action 'none'";

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        secrets = new CodeSecrets(this);
        web = new WebView(this);
        web.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 35) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            }
            return insets;
        });
        setContentView(web);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new Assets());
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (picker != null) picker.onReceiveValue(null);
                picker = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*")
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try { startActivityForResult(intent, PICK_FILE); }
                catch (ActivityNotFoundException e) { callback.onReceiveValue(null); picker = null; }
                return true;
            }
        });
        web.addJavascriptInterface(new CodeHost(), "AndroidCodeHost");
        web.addJavascriptInterface(files, "AndroidLocalFiles");
        web.loadUrl("https://localhost/index.html");
        getSystemService(NotificationManager.class).createNotificationChannel(
            new NotificationChannel("tasks", "Singula Code", NotificationManager.IMPORTANCE_DEFAULT));
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED && state == null) {
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 20);
        }
    }

    @Override public void onBackPressed() {
        web.evaluateJavascript("(() => {const b = document.querySelector('[data-exit-html]') || "
            + "document.querySelector('[data-exit-full=preview]') || document.querySelector('[data-exit-full=panel]');"
            + "if (!b) return false; b.click(); return true;})()", handled -> {
            if (!"true".equals(handled) && !isFinishing() && !isDestroyed()) super.onBackPressed();
        });
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == SAVE_FILE) files.writeTo(result == RESULT_OK && data != null ? data.getData() : null);
        if (code != PICK_FILE || picker == null) return;
        Uri[] values = null;
        if (result == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null) {
                values = new Uri[clip.getItemCount()];
                for (int i = 0; i < values.length; ++i) values[i] = clip.getItemAt(i).getUri();
            } else if (data.getData() != null) values = new Uri[]{data.getData()};
        }
        picker.onReceiveValue(values);
        picker = null;
    }

    @Override protected void onDestroy() {
        if (picker != null) picker.onReceiveValue(null);
        web.destroy();
        super.onDestroy();
    }

    public final class CodeHost {
        @JavascriptInterface public void openOfficial(String agent) {
            String url;
            if ("claude".equals(agent)) url = "https://claude.ai/code";
            else if ("antigravity".equals(agent)) url = "https://antigravity.google.com/";
            else return;
            runOnUiThread(() -> {
                try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); }
                catch (ActivityNotFoundException ignored) { }
            });
        }
        @JavascriptInterface public void gatewayRelaySave(String offer) {
            if (offer != null && offer.startsWith("sgr1.") && offer.length() <= 4096) {
                secrets.put("gateway", 0, "code", "pair", offer);
            }
        }
        @JavascriptInterface public String gatewayRelaySaved() { return secrets.get("gateway", 0, "code", "pair"); }
        @JavascriptInterface public void disconnect() { /* Relay connection is owned by CodeView. */ }
        @JavascriptInterface public void hide() {}
        @JavascriptInterface public void notifyCodeDone(String title, String body) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (!manager.areNotificationsEnabled()) return;
            PendingIntent open = PendingIntent.getActivity(MainActivity.this, 0,
                new Intent(MainActivity.this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
            manager.notify((int) SystemClock.elapsedRealtime(), new Notification.Builder(MainActivity.this, "tasks")
                .setSmallIcon(R.drawable.code_icon).setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentTitle(title).setContentText(body).setContentIntent(open).setAutoCancel(true).build());
        }
    }

    private final class Assets extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            String path = url.getPath();
            if ("https".equals(url.getScheme()) && "localhost".equals(url.getAuthority()) && path != null
                    && ("/index.html".equals(path) || "/LICENSE".equals(path) || path.startsWith("/static/"))
                    && !path.contains("..") && !path.contains("\\")) {
                String mime = URLConnection.guessContentTypeFromName(path);
                if (path.endsWith(".js")) mime = "text/javascript";
                if (path.endsWith(".html")) mime = "text/html";
                if (path.endsWith(".css")) mime = "text/css";
                if (path.endsWith(".woff2")) mime = "font/woff2";
                if (mime == null) mime = "application/octet-stream";
                try {
                    return new WebResourceResponse(mime, mime.startsWith("text/") ? "UTF-8" : null,
                        200, "OK", Collections.singletonMap("Content-Security-Policy", CSP),
                        getAssets().open(path.substring(1)));
                } catch (IOException ignored) {}
            }
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
        }
    }

    public final class LocalFiles {
        private File pending;
        private boolean saving;
        private long expectedSize = -1;

        // Keep at most one version-specific partial APK. Ordinary exports never reuse it.
        @JavascriptInterface public synchronized long resumeDownload(String key, long size) {
            if (saving || pending != null) return -1;
            try {
                pending = WorkspaceDownload.open(getCacheDir(), key, size);
                expectedSize = size;
                return pending.length();
            } catch (IOException error) {
                return -1;
            }
        }

        @JavascriptInterface public synchronized void pauseDownload() {
            if (saving || expectedSize < 0) return;
            pending = null;
            expectedSize = -1;
        }

        @JavascriptInterface
        public synchronized boolean begin() {
            if (saving || pending != null) return false;
            try {
                pending = File.createTempFile("export-", ".tmp", getCacheDir());
                return true;
            } catch (IOException error) {
                return false;
            }
        }

        @JavascriptInterface
        public synchronized boolean append(String chunk) {
            if (pending == null || saving) return false;
            try (OutputStream out = new FileOutputStream(pending, true)) {
                out.write(Base64.decode(chunk, Base64.DEFAULT));
                return true;
            } catch (IOException | IllegalArgumentException error) {
                return false;
            }
        }

        @JavascriptInterface
        public synchronized boolean chooseDestination(String name, String type) {
            if (pending == null || saving) return false;
            if (expectedSize >= 0 && (!pending.isFile() || pending.length() != expectedSize)) return false;
            saving = true;
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(type)
                    .putExtra(Intent.EXTRA_TITLE, name);
                try {
                    startActivityForResult(intent, SAVE_FILE);
                } catch (ActivityNotFoundException error) {
                    preserveDownloadOrReset();
                    Toast.makeText(MainActivity.this, "无法打开保存窗口", Toast.LENGTH_SHORT).show();
                }
            });
            return true;
        }

        @JavascriptInterface
        public synchronized void cancel() {
            if (!saving) reset();
        }

        private synchronized void reset() {
            if (pending != null) pending.delete();
            pending = null;
            expectedSize = -1;
            saving = false;
        }

        private synchronized void preserveDownloadOrReset() {
            saving = false;
            if (expectedSize >= 0) pauseDownload();
            else reset();
        }

        private synchronized void writeTo(Uri destination) {
            if (destination == null || pending == null) {
                preserveDownloadOrReset();
                return;
            }
            File source = pending;
            new Thread(() -> {
                boolean success = false;
                try (InputStream in = new java.io.FileInputStream(source);
                        OutputStream out = getContentResolver().openOutputStream(destination, "w")) {
                    if (out == null) throw new IOException("Cannot open destination");
                    byte[] buffer = new byte[64 * 1024];
                    int length;
                    while ((length = in.read(buffer)) != -1) out.write(buffer, 0, length);
                    out.flush();
                    success = true;
                } catch (IOException | SecurityException ignored) {
                    // A storage provider can revoke access while writing.
                } finally {
                    if (success) reset();
                    else preserveDownloadOrReset();
                }
                String message = success ? "文件已保存" : "文件保存失败";
                runOnUiThread(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show());
            }, "local-file-export").start();
        }
    }
}
