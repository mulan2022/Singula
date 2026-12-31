package local.deepseek.chat;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.ext.SdkExtensions;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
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

public final class MainActivity extends Activity {
    private static final int PICK_FILE = 1;
    private static final int REQUEST_MICROPHONE = 2;
    private static final int SAVE_FILE = 3;
    private static final int OVERLAY_PERMISSION = 4;
    private static final int FLOATING_MICROPHONE = 5;
    private static final int TRANSFER_CAMERA = 6;
    static final int START_SANDBOX = 207;
    private PermissionRequest scanRequest;

    final LocalFiles localFiles = new LocalFiles();
    private ChatWebView chat;
    private volatile boolean chatActivityVisible;
    private FrameLayout chatContent;
    private FloatingChatWindow floatingChat;
    private boolean openAfterPermission;
    private boolean requestFloatingMicrophoneOnResume;
    private ValueCallback<Uri[]> fileChooser;
    private VoiceSession composerRecording;
    private boolean composerCloudConfigured;
    private String composerVoiceRun;
    private boolean requestingComposerMicrophone;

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
        setContentView(chatContent);
        attachFullChat();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::navigateBack);
        }
        openReply(getIntent());
    }

    @Override public void onBackPressed() {
        navigateBack();
    }

    private void navigateBack() {
        if (chat.view.getParent() != chatContent) {
            moveTaskToBack(true);
            return;
        }
        // An unready WebView must never be mistaken for a request to leave the app.
        chat.view.evaluateJavascript("window.singulaBack?.() === 'background'", background -> {
            if ("true".equals(background) && !isFinishing() && !isDestroyed()
                    && chat.view.getParent() == chatContent) moveTaskToBack(true);
        });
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
        ReplyTransferService.visibilityChanged(true);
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
        ReplyTransferService.visibilityChanged(false);
        chat.transfer.stop();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        cancelComposerVoice();
        floatingChat.remove();
        chat.detach(this);
        super.onDestroy();
    }

    void openFloatingChat() {
        if (isFinishing() || isDestroyed()) return;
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
    void floatingVoiceState(String runId, String status, boolean cloudConfigured) {
        floatingChat.voiceState(runId, status, cloudConfigured);
    }

    void startComposerVoice(String runId, boolean cloudConfigured) {
        if (!ChatWebView.isFullChatVisible() || composerVoiceRun != null ||
                requestingComposerMicrophone || isFinishing() || isDestroyed()) {
            chat.notifyComposerVoice(runId, "cancel");
            return;
        }
        composerVoiceRun = runId;
        composerCloudConfigured = cloudConfigured;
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
        composerRecording = new VoiceSession(this, composerCloudConfigured, new SystemSpeech.Listener() {
            @Override public void state(String state) {
                if (runId.equals(composerVoiceRun)) chat.notifyComposerVoice(runId, state);
            }

            @Override public void complete(String status, String text) {
                if (runId.equals(composerVoiceRun)) completeComposerVoice(runId, status, text);
            }
        });
        composerRecording.start();
    }

    private void completeComposerVoice(String runId, String status, String text) {
        if ("audio".equals(status)) text = chat.offerVoiceAudio(composerRecording.takeAudio());
        composerVoiceRun = null;
        composerRecording = null;
        chat.sendVoiceEvent("android-composer-voice", runId, status, text);
    }

    void finishComposerVoice(String runId) {
        if (runId.equals(composerVoiceRun) && composerRecording != null) composerRecording.finish();
    }

    void cancelComposerVoice(String runId) {
        if (runId.equals(composerVoiceRun)) cancelComposerVoice();
    }

    private void cancelComposerVoice() {
        if (composerVoiceRun == null) return;
        if (composerRecording != null) composerRecording.cancel();
        completeComposerVoice(composerVoiceRun, "cancel", "");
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

    private boolean canScan(PermissionRequest request) {
        return chatActivityVisible && chat.transfer.scanning()
                && "https://localhost".equals(request.getOrigin().toString().replaceFirst("/$", ""))
                && request.getResources().length == 1
                && PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(request.getResources()[0]);
    }

    private final class AndroidDialogs extends WebChromeClient {
        @Override public void onPermissionRequest(PermissionRequest request) {
            if (scanRequest != null || !canScan(request)) { request.deny(); return; }
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            } else {
                scanRequest = request;
                requestPermissions(new String[]{Manifest.permission.CAMERA}, TRANSFER_CAMERA);
            }
        }

        @Override public void onPermissionRequestCanceled(PermissionRequest request) {
            if (request == scanRequest) scanRequest = null;
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                FileChooserParams params) {
            if (fileChooser != null) fileChooser.onReceiveValue(null);
            fileChooser = callback;
            try {
                openFileChooser(params);
            } catch (ActivityNotFoundException | SecurityException error) {
                fileChooser = null;
                callback.onReceiveValue(null);
            }
            return true;
        }

        private void openFileChooser(FileChooserParams params) {
            String[] types = params.getAcceptTypes();
            boolean multiple = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
            if ((multiple || params.getMode() == FileChooserParams.MODE_OPEN) && !params.isCaptureEnabled()
                    && types.length == 1 && "image/*".equalsIgnoreCase(types[0])) {
                if (Build.VERSION.SDK_INT >= 33 || (Build.VERSION.SDK_INT >= 30
                        && SdkExtensions.getExtensionVersion(Build.VERSION_CODES.R) >= 2)) {
                    Intent photos = new Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*");
                    if (multiple) {
                        // Match MAX_COUNT in attachments.ts, within the system picker's limit.
                        photos.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, Math.min(50, MediaStore.getPickImagesMaxLimit()));
                    }
                    if (tryPicker(photos)) return;
                }
                Intent gallery = new Intent(Intent.ACTION_PICK).setType("image/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
                if (tryPicker(gallery)) return;
            }

            Intent intent = params.createIntent();
            if (multiple) {
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                if (Intent.ACTION_GET_CONTENT.equals(intent.getAction())) {
                    Intent documents = new Intent(intent).setAction(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE);
                    if (tryPicker(documents)) return;
                }
            }
            startActivityForResult(intent, PICK_FILE);
        }

        private boolean tryPicker(Intent intent) {
            try {
                startActivityForResult(intent, PICK_FILE);
                return true;
            } catch (ActivityNotFoundException | SecurityException unavailable) {
                return false;
            }
        }

    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == TRANSFER_CAMERA) {
            PermissionRequest request = scanRequest;
            scanRequest = null;
            if (request == null) return;
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED && canScan(request)) {
                request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            } else request.deny();
            return;
        }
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
                completeComposerVoice(composerVoiceRun, "denied", "");
            }
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == START_SANDBOX) {
            if (result == RESULT_OK && data != null) chat.sandboxStarted(data.getStringExtra("job"));
            return;
        }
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
