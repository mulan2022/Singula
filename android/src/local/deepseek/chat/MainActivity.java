package local.deepseek.chat;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.widget.Toast;
import android.widget.FrameLayout;
import android.view.WindowInsets;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.LinkedHashSet;

import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final int PICK_FILE = 1;
    private static final int REQUEST_MICROPHONE = 2;
    private static final int SAVE_FILE = 3;
    private static final int OVERLAY_PERMISSION = 4;
    private static final int FLOATING_MICROPHONE = 5;
    private static final String CODE_NOTIFY_CHANNEL = "code_tasks";
    private static final int CODE_NOTIFY_ID = 1843;

    final LocalFiles localFiles = new LocalFiles();
    private ChatWebView chat;
    private boolean chatActivityVisible;
    private FrameLayout chatContent;
    private CodeWebView codeView;
    private DshSshController codeController;
    private volatile String codeBackend = "dsh";
    private final Object gatewayLock = new Object();
    private GatewayWsClient gatewayClient;
    private boolean codeVisible;
    private FloatingChatWindow floatingChat;
    private boolean openAfterPermission;
    private boolean requestFloatingMicrophoneOnResume;
    private ValueCallback<Uri[]> fileChooser;
    private VoiceRecording composerRecording;
    private String composerVoiceRun;
    private boolean requestingComposerMicrophone;
    private boolean finishingComposerVoice;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        chat = ChatWebView.get(this);
        chat.attach(this);
        floatingChat = new FloatingChatWindow(this, chat);
        WebView webView = chat.view;
        webView.setWebChromeClient(new AndroidDialogs());
        chatContent = new FrameLayout(this);
        // Keep keyboard avoidance on the Activity's container. The WebView also lives in the overlay.
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            chatContent.setOnApplyWindowInsetsListener((view, insets) -> {
                fitChatContent(insets);
                return WindowInsets.CONSUMED;
            });
        }
        chatContent.getViewTreeObserver().addOnGlobalLayoutListener(
            () -> fitChatContent(chatContent.getRootWindowInsets()));
        codeView = new CodeWebView(this);
        codeView.view.setWebChromeClient(new AndroidDialogs());
        codeController = new DshSshController(this, this::notifyCodeState);
        setContentView(chatContent);
        attachFullChat();
        openReply(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        openReply(intent);
    }

    private void openReply(Intent intent) {
        if (!ChatReplyNotification.OPEN.equals(intent.getAction())) return;
        String folder = intent.getStringExtra("folder");
        String session = intent.getStringExtra("session");
        if (folder != null && session != null) chat.openReply(folder, session);
    }

    boolean isChatActivityVisible() { return chatActivityVisible; }

    void attachFullChat() {
        chatContent.addView(chat.view, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        chatContent.requestApplyInsets();
    }

    void codeConnect(String config) {
        String backend = "dsh";
        try {
            backend = new JSONObject(config).optString("backend", "dsh");
        } catch (Exception ignored) {
            // DshSshController reports malformed configuration through its normal state event.
        }
        codeBackend = backend;
        closeGateway();
        codeController.connect(config);
    }

    void codeDisconnect() {
        codeController.disconnect();
        closeGateway();
        codeHide();
    }

    void codeTrustHostKey() {
        codeController.trustHostKey();
    }

    void codeGatewayConnect(String config) {
        final int port;
        final String token;
        try {
            JSONObject options = new JSONObject(config);
            port = options.optInt("port");
            token = options.optString("token");
        } catch (Exception invalid) {
            notifyGatewayClose("Invalid gateway configuration");
            return;
        }
        GatewayWsClient replacement = new GatewayWsClient(new GatewayWsClient.Listener() {
            @Override public void onOpen() {}
            @Override public void onMessage(String message) { dispatchGatewayEvent(message); }
            @Override public void onClose(String message) { notifyGatewayClose(message); }
            @Override public void onError(String message) { notifyGatewayClose(message); }
        });
        synchronized (gatewayLock) {
            GatewayWsClient old = gatewayClient;
            gatewayClient = replacement;
            if (old != null) old.close();
            replacement.connect(port, token);
        }
    }

    void codeGatewayRelaySave(String pairing) {
        codeController.saveRelayPairing(pairing);
    }

    String codeGatewayRelaySaved() {
        return codeController.savedRelayPairing();
    }

    void codeGatewayCommand(String json) {
        boolean sent;
        synchronized (gatewayLock) {
            sent = gatewayClient != null && gatewayClient.send(json);
        }
        if (sent) return;
        try {
            JSONObject event = new JSONObject();
            event.put("type", "error");
            event.put("code", "not_connected");
            event.put("message", "Gateway is not connected");
            dispatchGatewayEvent(event.toString());
        } catch (Exception ignored) {
            // Fixed JSON above should always be serializable.
        }
    }

    private void closeGateway() {
        GatewayWsClient old;
        synchronized (gatewayLock) {
            old = gatewayClient;
            gatewayClient = null;
        }
        if (old != null) old.close();
    }

    private void notifyGatewayClose(String message) {
        try {
            JSONObject event = new JSONObject();
            event.put("type", "gateway/close");
            if (message != null && !message.isEmpty()) event.put("message", message);
            dispatchGatewayEvent(event.toString());
        } catch (Exception ignored) {
            // A connection callback must not terminate the WebSocket worker.
        }
    }

    private void dispatchGatewayEvent(String json) {
        runOnUiThread(() -> {
            String script = "window.dispatchEvent(new CustomEvent('android-gateway-event',{detail:"
                + JSONObject.quote(json) + "}))";
            chat.view.evaluateJavascript(script, null);
        });
    }

    void codeShow(String bounds) {
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            try {
                JSONObject area = new JSONObject(bounds);
                FrameLayout.LayoutParams layout = new FrameLayout.LayoutParams(
                    Math.max(1, area.optInt("width", 1)), Math.max(1, area.optInt("height", 1)));
                layout.leftMargin = area.optInt("x");
                layout.topMargin = area.optInt("y");
                if (codeView.view.getParent() == null) chatContent.addView(codeView.view, layout);
                else codeView.view.setLayoutParams(layout);
                codeVisible = true;
                codeView.view.setVisibility(WebView.VISIBLE);
                codeView.view.bringToFront();
            } catch (Exception ignored) {
                // A stale layout event must not break the remote session.
            }
        });
    }

    void codeHide() {
        runOnUiThread(() -> {
            codeVisible = false;
            if (codeView != null) codeView.view.setVisibility(WebView.GONE);
        });
    }

    void codeNotifyDone(String title, String body) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || !manager.areNotificationsEnabled()) return;
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        String safeTitle = title == null || title.trim().isEmpty() ? "Singula Code" : title.trim();
        String safeBody = body == null ? "" : body.trim();
        if (safeTitle.length() > 120) safeTitle = safeTitle.substring(0, 120);
        if (safeBody.length() > 400) safeBody = safeBody.substring(0, 400);
        NotificationChannel channel = new NotificationChannel(
                CODE_NOTIFY_CHANNEL, "Singula Code", NotificationManager.IMPORTANCE_HIGH);
        channel.enableVibration(true);
        manager.createNotificationChannel(channel);
        Intent open = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pending = PendingIntent.getActivity(this, CODE_NOTIFY_ID, open,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder = new Notification.Builder(this, CODE_NOTIFY_CHANNEL)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(safeTitle)
                .setContentText(safeBody)
                .setStyle(new Notification.BigTextStyle().bigText(safeBody))
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentIntent(pending)
                .setAutoCancel(true);
        manager.notify(CODE_NOTIFY_ID, builder.build());
    }

    private void notifyCodeState(String json) {
        runOnUiThread(() -> {
            try {
                JSONObject state = new JSONObject(json);
                if (state.optString("status").equals("ready") && "dsh".equals(codeBackend)) {
                    codeView.load(state.optString("url"));
                }
            } catch (Exception ignored) {
                // The status event is still delivered to the Chat UI for diagnostics.
            }
            String script = "window.dispatchEvent(new CustomEvent('android-code-state',{detail:"
                + JSONObject.quote(json) + "}))";
            chat.view.evaluateJavascript(script, null);
        });
    }

    @Override
    public void onBackPressed() {
        if (codeVisible && codeView.goBack()) return;
        super.onBackPressed();
    }

    private void fitChatContent(WindowInsets windowInsets) {
        if (chatContent.getHeight() == 0 || chat.view.getParent() != chatContent) return;

        Rect visible = new Rect();
        int[] location = new int[2];
        chatContent.getWindowVisibleDisplayFrame(visible);
        chatContent.getLocationOnScreen(location);
        int bottom = visible.isEmpty() ? location[1] + chatContent.getHeight() : visible.bottom;
        int leftPadding = 0, topPadding = 0, rightPadding = 0;

        if (Build.VERSION.SDK_INT >= 30 && windowInsets != null) {
            Rect window = getWindowManager().getCurrentWindowMetrics().getBounds();
            Insets insets = windowInsets.getInsets(
                WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            leftPadding = Math.max(0, window.left + insets.left - location[0]);
            topPadding = Math.max(0, window.top + insets.top - location[1]);
            rightPadding = Math.max(0, location[0] + chatContent.getWidth() - (window.right - insets.right));
            bottom = Math.min(bottom, window.bottom - insets.bottom);
            if (Build.VERSION.SDK_INT >= 35) {
                for (Rect keyboard : windowInsets.getBoundingRects(WindowInsets.Type.ime())) {
                    int keyboardTop = window.top + keyboard.top;
                    if (!keyboard.isEmpty() && keyboardTop > location[1] + topPadding) {
                        bottom = Math.min(bottom, keyboardTop);
                    }
                }
            }
        }
        // Some keyboards only shrink the reported visible frame. Add only overlap that remains
        // after Android has resized the container, so the keyboard space is never counted twice.
        int bottomPadding = Math.max(0, location[1] + chatContent.getHeight() - bottom);
        if (chatContent.getPaddingLeft() != leftPadding || chatContent.getPaddingTop() != topPadding
                || chatContent.getPaddingRight() != rightPadding || chatContent.getPaddingBottom() != bottomPadding) {
            chatContent.setPadding(leftPadding, topPadding, rightPadding, bottomPadding);
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        chatActivityVisible = true;
    }

    @Override
    protected void onResume() {
        super.onResume();
        chat.phoneTools.setResumed(this, true);
        floatingChat.restore();
        startComposerRecordingIfReady();
        HeartbeatJob.resumeLocalSchedule(this);
        if (requestFloatingMicrophoneOnResume) {
            requestFloatingMicrophoneOnResume = false;
            getWindow().getDecorView().post(this::askForFloatingMicrophone);
        }
        if (openAfterPermission) {
            openAfterPermission = false;
            getWindow().getDecorView().post(this::openFloatingChat);
        }
    }

    @Override
    protected void onPause() {
        if (!requestingComposerMicrophone) cancelComposerVoice();
        chat.phoneTools.setResumed(this, false);
        super.onPause();
    }

    @Override
    protected void onStop() {
        chatActivityVisible = false;
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        cancelComposerVoice();
        codeHide();
        codeController.disconnect();
        closeGateway();
        codeView.destroy();
        floatingChat.remove();
        chat.detach(this);
        super.onDestroy();
    }

    void openFloatingChat() {
        if (isFinishing() || isDestroyed()) return;
        codeHide();
        if (Settings.canDrawOverlays(this)) {
            cancelComposerVoice();
            floatingChat.show();
            return;
        }
        try {
            startActivityForResult(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:" + getPackageName())), OVERLAY_PERMISSION);
        } catch (ActivityNotFoundException unavailable) {
            chat.notifyFloatingChat("unavailable");
        }
    }

    void returnFromFloatingChat() {
        try {
            startActivity(new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP));
        } catch (RuntimeException unavailable) {
            chat.notifyFloatingChat("unavailable");
        }
    }

    void floatingReply(String session, String run, String text, boolean currentChat) { floatingChat.receive(session, run, text, currentChat); }
    void refreshFloatingObservation() { floatingChat.refreshObservation(); }
    void floatingVoiceState(String runId, String status) { floatingChat.voiceState(runId, status); }

    void startComposerVoice(String runId) {
        if (!ChatWebView.isFullChatVisible() || composerVoiceRun != null ||
                requestingComposerMicrophone || isFinishing() || isDestroyed()) {
            chat.notifyComposerVoice(runId, "cancel");
            return;
        }
        composerVoiceRun = runId;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestingComposerMicrophone = true;
            requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, REQUEST_MICROPHONE);
        } else {
            startComposerRecordingIfReady();
        }
    }

    private void startComposerRecordingIfReady() {
        String runId = composerVoiceRun;
        if (runId == null || composerRecording != null || requestingComposerMicrophone ||
                !ChatWebView.isFullChatVisible()) return;
        composerRecording = new VoiceRecording();
        composerRecording.start(
            () -> runOnUiThread(() -> {
                if (runId.equals(composerVoiceRun)) chat.notifyComposerVoice(runId, "recording");
            }),
            wav -> runOnUiThread(() -> {
                if (!runId.equals(composerVoiceRun)) return;
                if (wav == null) {
                    completeComposerVoice(runId, "empty");
                    return;
                }
                if (!finishingComposerVoice) chat.notifyComposerVoice(runId, "limit");
                chat.setVoiceAudio(runId, wav);
                completeComposerVoice(runId, "audio");
            }),
            () -> runOnUiThread(() -> {
                if (runId.equals(composerVoiceRun)) completeComposerVoice(runId, "failed");
            }));
    }

    private void completeComposerVoice(String runId, String status) {
        composerVoiceRun = null;
        composerRecording = null;
        finishingComposerVoice = false;
        chat.notifyComposerVoice(runId, status);
    }

    void finishComposerVoice(String runId) {
        if (runId.equals(composerVoiceRun) && composerRecording != null) {
            finishingComposerVoice = true;
            composerRecording.finish();
        }
    }

    void cancelComposerVoice(String runId) {
        chat.clearVoiceAudio(runId);
        if (runId.equals(composerVoiceRun)) cancelComposerVoice();
    }

    private void cancelComposerVoice() {
        if (composerVoiceRun == null) return;
        if (composerRecording != null) composerRecording.cancel();
        completeComposerVoice(composerVoiceRun, "cancel");
    }

    void requestFloatingMicrophone() {
        if (chat.phoneTools.isResumed()) {
            floatingChat.restore();
            askForFloatingMicrophone();
        } else {
            requestFloatingMicrophoneOnResume = true;
            returnFromFloatingChat();
        }
    }

    private void askForFloatingMicrophone() {
        requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, FLOATING_MICROPHONE);
    }

    void focusFloatingInput(boolean focused) {
        floatingChat.focusInput(focused);
    }

    @Override public void onConfigurationChanged(android.content.res.Configuration config) {
        super.onConfigurationChanged(config);
        floatingChat.resize();
    }

    private final class AndroidDialogs extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                FileChooserParams params) {
            if (fileChooser != null) fileChooser.onReceiveValue(null);
            fileChooser = callback;
            try {
                openFileChooser(params);
            } catch (ActivityNotFoundException error) {
                fileChooser = null;
                callback.onReceiveValue(null);
            }
            return true;
        }

        private void openFileChooser(FileChooserParams params) {
            Intent intent = params.createIntent();
            if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                if (Intent.ACTION_GET_CONTENT.equals(intent.getAction())) {
                    // Prefer the system document picker over a gallery that may handle only one item.
                    Intent documents = new Intent(intent).setAction(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE);
                    try {
                        startActivityForResult(documents, PICK_FILE);
                        return;
                    } catch (ActivityNotFoundException unavailable) {
                        // Fall back to the WebView's picker on devices without a document picker.
                    }
                }
            }
            startActivityForResult(intent, PICK_FILE);
        }

    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == FLOATING_MICROPHONE) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
                Toast.makeText(this, R.string.floating_voice_hold_hint, Toast.LENGTH_SHORT).show();
                if (chat.phoneTools.isResumed()) getWindow().getDecorView().post(this::openFloatingChat);
                else openAfterPermission = true;
            }
            return;
        }
        if (code == REQUEST_MICROPHONE) {
            requestingComposerMicrophone = false;
            if (composerVoiceRun == null) return;
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
                startComposerRecordingIfReady();
            } else {
                completeComposerVoice(composerVoiceRun, "denied");
            }
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        chat.phoneTools.onActivityResult(code, result, data);
        if (code == OVERLAY_PERMISSION) {
            if (Settings.canDrawOverlays(this)) openAfterPermission = true;
            else chat.notifyFloatingChat("denied");
        }
        if (code == PICK_FILE && fileChooser != null) {
            ValueCallback<Uri[]> callback = fileChooser;
            fileChooser = null;
            callback.onReceiveValue(fileChooserResult(result, data));
        }
        if (code == SAVE_FILE) {
            localFiles.writeTo(result == RESULT_OK && data != null ? data.getData() : null);
        }
    }

    private static Uri[] fileChooserResult(int result, Intent data) {
        if (result != RESULT_OK || data == null) return null;
        ClipData picked = data.getClipData();
        if (picked != null) {
            LinkedHashSet<Uri> uris = new LinkedHashSet<>();
            for (int index = 0; index < picked.getItemCount(); index++) {
                Uri uri = picked.getItemAt(index).getUri();
                if (uri != null) uris.add(uri);
            }
            if (!uris.isEmpty()) return uris.toArray(new Uri[0]);
        }
        return WebChromeClient.FileChooserParams.parseResult(result, data);
    }

    public final class LocalFiles {
        private File pending;
        private boolean saving;
        private long expectedSize = -1;

        // Keep at most one version-specific partial APK. Ordinary exports never reuse it.
        synchronized long resumeDownload(String key, long size) {
            if (saving || pending != null) return -1;
            try {
                pending = WorkspaceDownload.open(getCacheDir(), key, size);
                expectedSize = size;
                return pending.length();
            } catch (IOException error) {
                return -1;
            }
        }

        synchronized void pauseDownload() {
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
