package local.deepseek.chat;

import android.app.Activity;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONObject;

/** Native player for a single local HTML file. No chat WebView, app JS interfaces or external intents. */
public class HtmlPlayerActivity extends Activity {
    // Before API 28 two processes cannot select separate WebView data directories.
    public static final class Legacy extends HtmlPlayerActivity {}
    private static boolean profileReady;
    private static final String POLICY = "default-src 'none'; base-uri 'none'; form-action 'none'; "
            + "script-src 'unsafe-inline' 'unsafe-eval' blob: data:; worker-src blob:; "
            + "style-src 'unsafe-inline' data: blob:; img-src data: blob:; media-src data: blob:; "
            + "font-src data: blob:; connect-src data: blob:; frame-src 'none'; object-src 'none'";
    private WebView player;
    private File document;
    private String entry;
    private LinearLayout bar;
    private boolean full;
    private JSONObject ui;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        try {
            if (Build.VERSION.SDK_INT >= 28 && !profileReady && !(this instanceof Legacy)) {
                WebView.setDataDirectorySuffix("html-player");
                profileReady = true;
            }
            String ticket = getIntent().getStringExtra("ticket");
            String site = getIntent().getStringExtra("site");
            if (ticket == null || !ticket.matches("[a-f0-9-]{36}") || site == null || !site.matches("[a-f0-9-]{36}")) {
                finish();
                return;
            }
            ui = new JSONObject(getIntent().getStringExtra("ui"));
            document = new File(new File(getCacheDir(), "html-player"), ticket);
            if (!document.isFile()) { fail(); return; }
            entry = "https://" + site + ".invalid/index.html";
            setup();
            start();
        } catch (Exception error) { fail(); }
    }

    private void fail() {
        if (isFinishing() || isDestroyed()) return;
        if (ui != null) Toast.makeText(this, ui.optString("error"), Toast.LENGTH_LONG).show();
        finish();
    }

    private int dp(int size) { return Math.round(getResources().getDisplayMetrics().density * size); }

    private void action(String key, View.OnClickListener listener) {
        TextView button = new TextView(this);
        button.setText(ui.optString(key));
        button.setTextColor(0xffbcdeff);
        button.setTextSize(14);
        button.setGravity(Gravity.CENTER);
        button.setMinWidth(dp(48));
        button.setPadding(dp(10), 0, dp(10), 0);
        button.setFocusable(true);
        button.setOnClickListener(listener);
        button.setBackgroundResource(android.R.drawable.list_selector_background);
        bar.addView(button, -2, -1);
    }

    private void setup() {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xff141823);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            } else {
                view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            }
            return insets;
        });
        bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        root.addView(bar, -1, dp(48));
        action("back", v -> finish());
        TextView title = new TextView(this);
        title.setText(ui.optString("name"));
        title.setTextColor(Color.WHITE);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        title.setGravity(Gravity.CENTER);
        title.setTextSize(14);
        bar.addView(title, new LinearLayout.LayoutParams(0, -1, 1));
        action("restart", v -> { if (player != null) player.loadUrl(entry); });
        action("full", v -> {
            setFull(true);
            Toast.makeText(this, ui.optString("exitFull"), Toast.LENGTH_SHORT).show();
        });
        player = new WebView(this);
        root.addView(player, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(root);
    }

    private void setFull(boolean enabled) {
        full = enabled;
        bar.setVisibility(enabled ? View.GONE : View.VISIBLE);
        getWindow().getDecorView().setSystemUiVisibility(enabled
                ? View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN
                : View.SYSTEM_UI_FLAG_VISIBLE);
        player.requestApplyInsets();
    }

    @Override public void onBackPressed() {
        if (full) setFull(false);
        else finish();
    }

    private void start() {
        WebSettings options = player.getSettings();
        options.setJavaScriptEnabled(true);
        options.setDomStorageEnabled(true);
        options.setAllowContentAccess(false);
        options.setAllowFileAccess(false);
        options.setAllowFileAccessFromFileURLs(false);
        options.setAllowUniversalAccessFromFileURLs(false);
        options.setGeolocationEnabled(false);
        options.setBlockNetworkLoads(true);
        options.setCacheMode(WebSettings.LOAD_NO_CACHE);
        options.setSupportMultipleWindows(true);
        options.setJavaScriptCanOpenWindowsAutomatically(false);
        options.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        options.setMediaPlaybackRequiresUserGesture(true);
        player.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        CookieManager.getInstance().setAcceptThirdPartyCookies(player, false);
        player.setDownloadListener((url, agent, disposition, mime, length) -> {});
        player.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) { request.deny(); }
        });
        player.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !request.isForMainFrame() || !entry.equals(request.getUrl().toString());
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (request.isForMainFrame() && "GET".equals(request.getMethod()) && entry.equals(request.getUrl().toString())) {
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Content-Security-Policy", POLICY);
                    headers.put("Cache-Control", "no-store");
                    headers.put("Referrer-Policy", "no-referrer");
                    headers.put("X-DNS-Prefetch-Control", "off");
                    headers.put("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=()");
                    try {
                        return new WebResourceResponse("text/html", "UTF-8", 200, "OK", headers,
                                new FileInputStream(document));
                    } catch (IOException failure) { runOnUiThread(HtmlPlayerActivity.this::fail); }
                }
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", null,
                        new ByteArrayInputStream(new byte[0]));
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, android.webkit.WebResourceError error) {
                if (request.isForMainFrame() && entry.equals(request.getUrl().toString())) fail();
            }

            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                dispose();
                fail();
                return true;
            }
        });
        player.loadUrl(entry);
    }

    private void dispose() {
        if (player == null) return;
        if (player.getParent() instanceof ViewGroup) ((ViewGroup) player.getParent()).removeView(player);
        player.destroy();
        player = null;
    }

    @Override protected void onPause() {
        if (player != null) {
            player.onPause();
            if (!(this instanceof Legacy)) player.pauseTimers();
        }
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (player != null) {
            if (!(this instanceof Legacy)) player.resumeTimers();
            player.onResume();
        }
    }

    @Override protected void onDestroy() {
        dispose();
        if (isFinishing() && document != null) document.delete();
        super.onDestroy();
    }
}
