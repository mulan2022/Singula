package local.deepseek.chat;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.MutableContextWrapper;
import android.net.Uri;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URLConnection;
import java.util.Collections;
import java.util.Map;

public final class ChatWebView {
    private static final String ORIGIN = "https://localhost";
    private static final String CONTENT_SECURITY_POLICY =
        "script-src 'self'; frame-src 'self' blob: data:; object-src 'none'; base-uri 'none'; "
        + "connect-src 'self' https://api.deepseek.com wss://relay.paseo.sh";
    private static volatile ChatWebView current;

    final WebView view;
    final PhoneToolsBridge phoneTools;
    private final Context context;
    private final MutableContextWrapper viewContext;
    private final ProviderApi providerApi = new ProviderApi();
    private final HistoryBridge history;
    private final HtmlPlayerBridge htmlPlayer;
    private final SandboxBridge sandbox;
    private final GatewayLanBridge lan;
    final PhoneTransfer transfer;
    private final String cameraCapability = java.util.UUID.randomUUID().toString();
    private volatile MainActivity activity;
    private volatile boolean floating;
    private String replyDestination;
    private boolean runningHeartbeat;
    private boolean observing;
    private final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
    private final java.util.Map<String, Runnable> replies = new java.util.HashMap<>();

    static void observationChanged(Context context, boolean enabled) {
        ChatWebView page = enabled ? get(context) : current;
        if (page == null) return;
        page.observing = enabled;
        if (page.activity != null) page.activity.refreshFloatingObservation();
        page.view.evaluateJavascript("window.dispatchEvent(new Event('android-screen-observation'))", null);
        if (!enabled) page.releaseIfIdle();
    }

    private ChatWebView(Context source) {
        context = source.getApplicationContext();
        viewContext = new MutableContextWrapper(context);
        view = new WebView(viewContext);
        view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        phoneTools = new PhoneToolsBridge(context, this::notifyIntentResult, this::notifyCameraResult, cameraCapability);
        view.setWebViewClient(new LocalContent());
        history = new HistoryBridge(context, view);
        sandbox = new SandboxBridge(context, this);
        view.addJavascriptInterface(sandbox, "AndroidSandbox");
        transfer = new PhoneTransfer(this, history);
        view.addJavascriptInterface(transfer, "AndroidChatTransfer");
        view.addJavascriptInterface(history, "AndroidHistory");
        htmlPlayer = new HtmlPlayerBridge(this, history);
        view.addJavascriptInterface(htmlPlayer, "AndroidHtmlPlayer");
        view.addJavascriptInterface(new ReplyTransfer(), "AndroidReplyTransfer");
        view.addJavascriptInterface(providerApi, "AndroidProviderApi");
        view.addJavascriptInterface(phoneTools, "AndroidPhoneTools");
        view.addJavascriptInterface(new HeartbeatJob.Bridge(context), "AndroidHeartbeat");
        view.addJavascriptInterface(new ExportFiles(), "AndroidLocalFiles");
        view.addJavascriptInterface(new FloatingChat(), "AndroidFloatingChat");
        view.addJavascriptInterface(new ComposerVoice(), "AndroidVoiceRecording");
        view.addJavascriptInterface(new ModelGatewayPairing(context), "AndroidModelGateway");
        lan = new GatewayLanBridge(view);
        view.loadUrl(ORIGIN + "/index.html");
    }

    // Keep the original encrypted slot so an upgrade never needs the pairing code again.
    private static final class ModelGatewayPairing {
        private final CodeSecrets secrets;
        ModelGatewayPairing(Context context) { secrets = new CodeSecrets(context); }

        @JavascriptInterface public String saved() {
            try {
                String value = secrets.get("relay.paseo.sh", 0, "singula", "pairing");
                return value == null ? "" : value;
            } catch (RuntimeException unavailable) { return ""; }
        }

        @JavascriptInterface public boolean save(String value) {
            if (value == null || !value.startsWith("sgr1.") || value.length() > 4096) return false;
            try {
                secrets.put("relay.paseo.sh", 0, "singula", "pairing", value);
                return true;
            } catch (RuntimeException unavailable) { return false; }
        }
    }

    static ChatWebView get(Context context) {
        if (current == null) current = new ChatWebView(context);
        return current;
    }

    MainActivity activity() {
        return activity;
    }

    void sandboxStarted(String id) { sandbox.onStarted(id); }

    void attach(MainActivity next) {
        if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
        activity = next;
        viewContext.setBaseContext(next);
        phoneTools.attach(next);
    }

    void detach(Activity owner) {
        if (activity != owner) return;
        transfer.stop();
        if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
        activity = null;
        viewContext.setBaseContext(context);
        phoneTools.attach(null);
        view.setWebChromeClient(null);
        releaseIfIdle();
    }

    void startHeartbeat() {
        runningHeartbeat = true;
        dispatchHeartbeat();
    }

    void finishHeartbeat() {
        runningHeartbeat = false;
        if (activity != null) dispatchHeartbeat();
        releaseIfIdle();
    }

    static void refreshHeartbeat() {
        if (current != null && current.runningHeartbeat) current.dispatchHeartbeat();
    }

    static boolean isHeadless() {
        ChatWebView page = current;
        return page != null && page.activity == null;
    }

    static boolean isFullChatVisible() {
        ChatWebView page = current;
        return page != null && !page.floating && page.phoneTools.isResumed();
    }

    static boolean isForeground() {
        ChatWebView page = current;
        return page != null && (page.floating || page.phoneTools.isResumed());
    }

    void notifyFloatingChat(String status) {
        if ("open".equals(status) || "closed".equals(status)) floating = "open".equals(status);
        if (floating) phoneTools.cancelCamera(null);
        view.evaluateJavascript("window.dispatchEvent(new CustomEvent('android-floating-chat', {detail:"
            + JSONObject.quote(status) + "}))", null);
    }

    void requestObservation(String action) {
        view.evaluateJavascript("window.dispatchEvent(new CustomEvent('android-observation-action',{detail:"
            + JSONObject.quote(action) + "}))", null);
    }

    void requestFloatingVoice(String action, String runId) {
        sendVoiceEvent("android-floating-voice", runId, action, "");
    }

    void notifyComposerVoice(String runId, String status) {
        sendVoiceEvent("android-composer-voice", runId, status, "");
    }

    void sendVoiceEvent(String event, String runId, String action, String text) {
        view.evaluateJavascript("window.dispatchEvent(new CustomEvent(" + JSONObject.quote(event)
            + ",{detail:{action:" + JSONObject.quote(action) + ",id:" + JSONObject.quote(runId)
            + ",text:" + JSONObject.quote(text) + "}}))", null);
    }

    private static final String VOICE_AUDIO = "/_voice_audio/";
    private String voiceToken;
    private byte[] voiceAudio;

    // One read from the local origin. Drop unclaimed audio if the page was closed.
    synchronized String offerVoiceAudio(byte[] wav) {
        String token = java.util.UUID.randomUUID().toString();
        voiceToken = token;
        voiceAudio = wav;
        main.postDelayed(() -> takeVoiceAudio(token), 60000L);
        return token;
    }

    private synchronized byte[] takeVoiceAudio(String token) {
        if (!token.equals(voiceToken)) return null;
        byte[] data = voiceAudio;
        voiceToken = null;
        voiceAudio = null;
        return data;
    }

    public final class ComposerVoice {
        @JavascriptInterface public void start(String runId, boolean cloudConfigured) {
            MainActivity owner = activity;
            if (owner != null && runId != null && runId.length() <= 64)
                owner.runOnUiThread(() -> owner.startComposerVoice(runId, cloudConfigured));
        }

        @JavascriptInterface public void finish(String runId) {
            MainActivity owner = activity;
            if (owner != null && runId != null)
                owner.runOnUiThread(() -> owner.finishComposerVoice(runId));
        }

        @JavascriptInterface public void cancel(String runId) {
            if (runId != null) {
                MainActivity owner = activity;
                if (owner != null) owner.runOnUiThread(() -> owner.cancelComposerVoice(runId));
            }
        }
    }

    synchronized void openReply(String folderId, String sessionId) {
        replyDestination = new org.json.JSONArray().put(folderId).put(sessionId).toString();
        view.evaluateJavascript("window.dispatchEvent(new Event('android-open-reply'))", null);
    }

    public final class FloatingChat {
        @JavascriptInterface public String takeReplyDestination() {
            synchronized (ChatWebView.this) {
                String destination = replyDestination;
                replyDestination = null;
                return destination;
            }
        }

        @JavascriptInterface public boolean active() { return floating; }

        @JavascriptInterface public void open() {
            MainActivity owner = activity;
            if (owner != null) owner.runOnUiThread(owner::openFloatingChat);
        }

        @JavascriptInterface public void notifyReply(String session, String run, String text, boolean currentChat) {
            if (session == null || run == null || text == null || text.trim().isEmpty()
                    || "HEARTBEAT_OK".equals(text.trim())) return;
            String folder = PhoneToolsBridge.currentFolder(context);
            new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
                MainActivity owner = activity;
                if (floating && owner != null) {
                    owner.floatingReply(session, run, text, currentChat);
                } else if (owner == null || !owner.isChatActivityVisible()) {
                    ChatReplyNotification.show(context, folder, session, text);
                }
            });
        }

        @JavascriptInterface public void focusInput(boolean focused) {
            MainActivity owner = activity;
            if (owner != null && floating) owner.runOnUiThread(() -> owner.focusFloatingInput(focused));
        }

        @JavascriptInterface public void voiceState(String runId, String status, boolean cloudConfigured) {
            MainActivity owner = activity;
            if (owner != null && floating) owner.runOnUiThread(() -> owner.floatingVoiceState(runId, status, cloudConfigured));
        }
    }

    private void dispatchHeartbeat() {
        view.evaluateJavascript("window.dispatchEvent(new Event('android-heartbeat'))", null);
    }

    private void notifyIntentResult(String id, String error) {
        notifyPhoneResult("android-intent-result", id, error);
    }

    private void notifyCameraResult(String id, String error) {
        notifyPhoneResult("android-camera-result", id, error);
    }

    private void notifyPhoneResult(String event, String id, String error) {
        if (current != this) return;
        view.evaluateJavascript("window.dispatchEvent(new CustomEvent(" + JSONObject.quote(event) + ", {detail:{id:"
            + JSONObject.quote(id) + ",error:" + JSONObject.quote(error) + "}}))", null);
    }

    static boolean hasPendingReplies() {
        return current != null && !current.replies.isEmpty();
    }

    private void endReply(String id) {
        Runnable timeout = replies.remove(id);
        if (timeout == null) return;
        main.removeCallbacks(timeout);
        if (replies.isEmpty()) {
            ReplyTransferService.finishIfIdle();
            releaseIfIdle();
        }
    }

    public final class ReplyTransfer {
        @JavascriptInterface public void update(String token, String id, String action) {
            if (id == null || id.isEmpty() || id.length() > 128 || !history.authorized(token)) return;
            main.post(() -> {
                if (current != ChatWebView.this || !history.authorized(token)) return;
                if ("finish".equals(action)) {
                    endReply(id);
                    return;
                }
                Runnable timeout = replies.get(id);
                if (timeout == null) {
                    if (!"begin".equals(action)) return;
                    timeout = () -> endReply(id);
                    replies.put(id, timeout);
                    if (replies.size() == 1) ReplyTransferService.start(context);
                }
                // A stalled or lost renderer must not leave a permanent foreground service.
                main.removeCallbacks(timeout);
                main.postDelayed(timeout, 15 * 60_000L);
            });
        }
    }

    private void releaseIfIdle() {
        if (current != this || activity != null || runningHeartbeat || observing || !replies.isEmpty()) return;
        current = null;
        history.close();
        htmlPlayer.reset();
        sandbox.reset();
        providerApi.close();
        lan.release();
        view.destroy();
    }

    static boolean isLocal(Uri uri) {
        return "https".equals(uri.getScheme()) && "localhost".equals(uri.getAuthority());
    }

    public final class ExportFiles {
        @JavascriptInterface public long resumeDownload(String key, long size) {
            MainActivity owner = activity;
            return owner == null ? -1 : owner.localFiles.resumeDownload(key, size);
        }
        @JavascriptInterface public void pauseDownload() {
            MainActivity owner = activity;
            if (owner != null) owner.localFiles.pauseDownload();
        }
        @JavascriptInterface public boolean begin() {
            MainActivity owner = activity;
            return owner != null && owner.localFiles.begin();
        }
        @JavascriptInterface public boolean append(String chunk) {
            MainActivity owner = activity;
            return owner != null && owner.localFiles.append(chunk);
        }
        @JavascriptInterface public boolean chooseDestination(String name, String type) {
            MainActivity owner = activity;
            return owner != null && owner.localFiles.chooseDestination(name, type);
        }
        @JavascriptInterface public void cancel() {
            MainActivity owner = activity;
            if (owner != null) owner.localFiles.cancel();
        }
    }

    private final class LocalContent extends WebViewClient {
        @Override public void onPageStarted(WebView page, String url, android.graphics.Bitmap icon) {
            for (Runnable timeout : replies.values()) main.removeCallbacks(timeout);
            replies.clear();
            ReplyTransferService.finishIfIdle();
            transfer.stop();
            history.resetPage();
            htmlPlayer.reset();
            sandbox.reset();
        }

        @Override public void onPageFinished(WebView finishedView, String url) {
            Uri page = Uri.parse(url);
            if (current == ChatWebView.this && isLocal(page) && "/index.html".equals(page.getPath())) {
                // JavascriptInterface is visible to subframes. Only the trusted top page receives this capability.
                finishedView.evaluateJavascript("window.__singulaCameraCapability=" + JSONObject.quote(cameraCapability), null);
                finishedView.evaluateJavascript("window.__singulaHistory=" + JSONObject.quote(history.authorizeMainPage()), null);
                finishedView.evaluateJavascript("window.__singulaSandbox=" + JSONObject.quote(sandbox.authorize()), null);
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (isLocal(uri)) return false;
            if (request.isForMainFrame() && ("https".equals(uri.getScheme())
                    || "http".equals(uri.getScheme()))) {
                try {
                    if (activity != null) activity.startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (ActivityNotFoundException ignored) {
                    Toast.makeText(context, "无法打开链接", Toast.LENGTH_SHORT).show();
                }
            }
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!isLocal(uri)) return null;
            String path = uri.getPath();
            if (!request.isForMainFrame() && "GET".equals(request.getMethod()) && path != null) {
                if (path.startsWith(VOICE_AUDIO)) {
                    byte[] wav = takeVoiceAudio(path.substring(VOICE_AUDIO.length()));
                    return wav == null ? missingAsset() : new WebResourceResponse("audio/wav", null,
                        200, "OK", Collections.singletonMap("Cache-Control", "no-store"), new ByteArrayInputStream(wav));
                }
                if (path.startsWith(ProviderApi.PREFIX)) {
                    return providerApi.serve(path.substring(ProviderApi.PREFIX.length()));
                }
            }
            if ("/".equals(path)) path = "/index.html";
            if (!"/index.html".equals(path) && !"/LICENSE".equals(path)
                    && (path == null || !path.startsWith("/static/")
                        || path.contains("..") || path.contains("\\"))) {
                return missingAsset();
            }
            String mimeType = URLConnection.guessContentTypeFromName(path);
            if (path.endsWith(".js")) mimeType = "text/javascript";
            if (path.endsWith(".css")) mimeType = "text/css";
            if (path.endsWith(".woff2")) mimeType = "font/woff2";
            if (path.endsWith(".woff")) mimeType = "font/woff";
            if (path.endsWith(".ttf")) mimeType = "font/ttf";
            if (mimeType == null) mimeType = path.equals("/LICENSE")
                ? "text/plain" : "application/octet-stream";
            try {
                InputStream file = context.getAssets().open("web" + path);
                Map<String, String> headers = path.equals("/index.html")
                    ? Collections.singletonMap("Content-Security-Policy", CONTENT_SECURITY_POLICY)
                    : Collections.emptyMap();
                String charset = mimeType.startsWith("text/") ? "UTF-8" : null;
                return new WebResourceResponse(mimeType, charset, 200, "OK", headers, file);
            } catch (IOException error) {
                return missingAsset();
            }
        }

        private WebResourceResponse missingAsset() {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
        }
    }

}
