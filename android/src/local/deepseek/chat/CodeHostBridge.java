package local.deepseek.chat;

import android.webkit.JavascriptInterface;

/** Chat-side control bridge. The remote Code WebView intentionally has no such bridge. */
final class CodeHostBridge {
    private final ChatWebView owner;

    CodeHostBridge(ChatWebView owner) {
        this.owner = owner;
    }

    @JavascriptInterface
    public void connect(String config) {
        MainActivity activity = owner.activity();
        if (activity != null) activity.codeConnect(config);
    }

    @JavascriptInterface
    public void disconnect() {
        MainActivity activity = owner.activity();
        if (activity != null) activity.codeDisconnect();
    }

    @JavascriptInterface
    public void gatewayConnect(String config) {
        MainActivity activity = owner.activity();
        if (activity != null) activity.codeGatewayConnect(config);
    }

    @JavascriptInterface
    public void gatewayCommand(String json) {
        MainActivity activity = owner.activity();
        if (activity != null) activity.codeGatewayCommand(json);
    }

    @JavascriptInterface
    public void gatewayRelaySave(String pairing) {
        MainActivity activity = owner.activity();
        if (activity != null) activity.codeGatewayRelaySave(pairing);
    }

    @JavascriptInterface
    public String gatewayRelaySaved() {
        MainActivity activity = owner.activity();
        return activity == null ? "" : activity.codeGatewayRelaySaved();
    }

    @JavascriptInterface
    public void trustHostKey() {
        MainActivity activity = owner.activity();
        if (activity != null) activity.codeTrustHostKey();
    }

    @JavascriptInterface
    public void show(String bounds) {
        MainActivity activity = owner.activity();
        if (activity != null) activity.codeShow(bounds);
    }

    @JavascriptInterface
    public void hide() {
        MainActivity activity = owner.activity();
        if (activity != null) activity.codeHide();
    }

    @JavascriptInterface
    public void notifyCodeDone(String title, String body) {
        MainActivity owner = activity();
        if (owner != null) owner.codeNotifyDone(title, body);
    }

    @JavascriptInterface
    public String setHtmlPreview(String id, String html) {
        return owner.setHtmlPreview(id, html);
    }

    private MainActivity activity() {
        return owner.activity();
    }
}
