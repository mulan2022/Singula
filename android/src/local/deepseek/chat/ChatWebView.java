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
    private static final String VOICE_AUDIO = "/_voice_audio/";
    private static final String HTML_PREVIEW = "/_preview/";
    private static final int MAX_PREVIEW_HTML_BYTES = 4 * 1024 * 1024;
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
    private final String cameraCapability = java.util.UUID.randomUUID().toString();
    private volatile MainActivity activity;
    private volatile boolean floating;
    private String replyDestination;
    private boolean runningHeartbeat;
    private boolean observing;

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
        view.addJavascriptInterface(history, "AndroidHistory");
        view.addJavascriptInterface(providerApi, "AndroidProviderApi");
        view.addJavascriptInterface(phoneTools, "AndroidPhoneTools");
        view.addJavascriptInterface(new HeartbeatJob.Bridge(context), "AndroidHeartbeat");
        view.addJavascriptInterface(new ExportFiles(), "AndroidLocalFiles");
        view.addJavascriptInterface(new FloatingChat(), "AndroidFloatingChat");
        view.addJavascriptInterface(new ComposerVoice(), "AndroidVoiceRecording");
        view.addJavascriptInterface(new CodeHostBridge(this), "AndroidCodeHost");
        view.loadUrl(ORIGIN + "/index.html");
    }

    static ChatWebView get(Context context) {
        if (current == null) current = new ChatWebView(context);
        return current;
    }

    MainActivity activity() {
        return activity;
    }

    void attach(MainActivity next) {
        if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
        activity = next;
        viewContext.setBaseContext(next);
        phoneTools.attach(next);
    }

    void detach(Activity owner) {
        if (activity != owner) return;
        setVoiceAudio(null, null);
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
        view.evaluateJavascript("window.dispatchEvent(new CustomEvent('android-floating-voice',{detail:{action:"
            + JSONObject.quote(action) + ",id:" + JSONObject.quote(runId) + "}}))", null);
    }

    void notifyComposerVoice(String runId, String status) {
        view.evaluateJavascript("window.dispatchEvent(new CustomEvent('android-composer-voice',{detail:{action:"
            + JSONObject.quote(status) + ",id:" + JSONObject.quote(runId) + "}}))", null);
    }

    private String voiceAudioId;
    private byte[] voiceAudio;
    private String previewHtmlId;
    private byte[] previewHtml;

    synchronized void setVoiceAudio(String runId, byte[] wav) {
        voiceAudioId = runId;
        voiceAudio = wav;
    }

    synchronized String setHtmlPreview(String id, String html) {
        if (id == null || html == null) return "";
        String safeId = id.replaceAll("[^A-Za-z0-9._-]", "");
        if (safeId.isEmpty() || safeId.length() > 64) return "";
        byte[] bytes = html.getBytes(java.nio.charset.StandardCharsets.UTF_8);
        if (bytes.length > MAX_PREVIEW_HTML_BYTES) return "";
        previewHtmlId = safeId;
        previewHtml = bytes;
        return ORIGIN + HTML_PREVIEW + safeId;
    }

    private synchronized byte[] getHtmlPreview(String id) {
        if (id == null || !id.equals(previewHtmlId)) return null;
        return previewHtml;
    }

    synchronized void clearVoiceAudio(String runId) {
        if (runId.equals(voiceAudioId)) setVoiceAudio(null, null);
    }

    private synchronized byte[] takeVoiceAudio(String runId) {
        if (!runId.equals(voiceAudioId)) return null;
        byte[] wav = voiceAudio;
        setVoiceAudio(null, null);
        return wav;
    }

    public final class ComposerVoice {
        @JavascriptInterface public void start(String runId) {
            MainActivity owner = activity;
            if (owner != null && runId != null && runId.length() <= 64)
                owner.runOnUiThread(() -> owner.startComposerVoice(runId));
        }

        @JavascriptInterface public void finish(String runId) {
            MainActivity owner = activity;
            if (owner != null && runId != null)
                owner.runOnUiThread(() -> owner.finishComposerVoice(runId));
        }

        @JavascriptInterface public void cancel(String runId) {
            if (runId != null) {
                clearVoiceAudio(runId);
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

        @JavascriptInterface public void voiceState(String runId, String status) {
            MainActivity owner = activity;
            if (owner != null && floating) owner.runOnUiThread(() -> owner.floatingVoiceState(runId, status));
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

    private void releaseIfIdle() {
        if (activity != null || runningHeartbeat || observing) return;
        current = null;
        history.close();
        providerApi.close();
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
            history.resetPage();
        }

        @Override public void onPageFinished(WebView finishedView, String url) {
            Uri page = Uri.parse(url);
            if (current == ChatWebView.this && isLocal(page) && "/index.html".equals(page.getPath())) {
                // JavascriptInterface is visible to subframes. Only the trusted top page receives this capability.
                finishedView.evaluateJavascript("window.__singulaCameraCapability=" + JSONObject.quote(cameraCapability), null);
                finishedView.evaluateJavascript("window.__singulaHistory=" + JSONObject.quote(history.authorizeMainPage()), null);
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
                if (path.startsWith(ProviderApi.PREFIX)) {
                    return providerApi.serve(path.substring(ProviderApi.PREFIX.length()));
                }
                if (path.startsWith(VOICE_AUDIO)) {
                    byte[] wav = takeVoiceAudio(path.substring(VOICE_AUDIO.length()));
                    return wav == null ? missingAsset() : new WebResourceResponse("audio/wav", null, 200, "OK",
                        Collections.singletonMap("Cache-Control", "no-store"), new ByteArrayInputStream(wav));
                }
                if (path.startsWith(HTML_PREVIEW)) {
                    byte[] htmlBytes = getHtmlPreview(path.substring(HTML_PREVIEW.length()));
                    return htmlBytes == null ? missingAsset() : new WebResourceResponse("text/html", "UTF-8", 200, "OK",
                        Collections.singletonMap("Cache-Control", "no-store"), new ByteArrayInputStream(htmlBytes));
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
