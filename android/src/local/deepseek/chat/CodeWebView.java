package local.deepseek.chat;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Isolated WebView for remote coding UIs. No application JavaScript bridges are exposed here. */
final class CodeWebView {
    final WebView view;
    private String loadedUrl = "";

    CodeWebView(Context context) {
        view = new WebView(context);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false);
        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView target, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isLoopback(uri)) return false;
                try {
                    target.getContext().startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (ActivityNotFoundException ignored) {
                    // No browser can handle this link.
                }
                return true;
            }
        });
        view.setVisibility(WebView.GONE);
    }

    private static boolean isLoopback(Uri uri) {
        String scheme = uri.getScheme();
        String host = uri.getHost();
        return scheme != null && host != null
            && (scheme.equals("http") || scheme.equals("https"))
            && (host.equals("127.0.0.1") || host.equals("localhost"));
    }

    void load(String url) {
        if (url == null || url.isEmpty() || url.equals(loadedUrl)) return;
        loadedUrl = url;
        view.loadUrl(url);
    }

    boolean goBack() {
        if (!view.canGoBack()) return false;
        view.goBack();
        return true;
    }

    void destroy() {
        loadedUrl = "";
        view.stopLoading();
        view.setWebChromeClient(null);
        view.setWebViewClient(null);
        view.destroy();
    }
}
