package local.deepseek.chat;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.graphics.RectF;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/** One offline OCR worker; slow recognition drops sampling ticks rather than building a backlog. */
final class ScreenObserver {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static volatile ScreenObserver current;
    private final Context context;
    private final ScreenCaptureService capture;
    private final String folderId;
    private final OcrFrameBuffer buffer = new OcrFrameBuffer();
    private final HandlerThread thread = new HandlerThread("LocalScreenOcr");
    private final AtomicBoolean closed = new AtomicBoolean();
    private Handler worker;
    private TextRecognizer recognizer;
    private volatile String sessionId = "";
    private final OcrTextGate gate = new OcrTextGate();
    private int reads, changes;
    private volatile String message = "等待开启 OCR 观察";

    private ScreenObserver(ScreenCaptureService capture, String folderId) {
        this.capture = capture; this.context = capture.getApplicationContext();
        this.folderId = PhoneToolsBridge.folder(folderId);
        thread.start(); worker = new Handler(thread.getLooper());
    }
    static void start(ScreenCaptureService capture) {
        start(capture, PhoneToolsBridge.currentFolder(capture));
    }
    static void start(ScreenCaptureService capture, String folderId) {
        stop();
        if (!PhoneToolsBridge.prefs(capture, folderId).getBoolean("ocr", false)) return;
        ScreenObserver next = new ScreenObserver(capture, folderId);
        current = next;
        next.requestSample();
    }
    static void stop() {
        ScreenObserver old = current; current = null;
        if (old == null) return;
        old.closed.set(true);
        old.buffer.clear();
        old.worker.removeCallbacksAndMessages(null);
        old.worker.post(() -> {
            try { if (old.recognizer != null) old.recognizer.close(); }
            catch (Exception ignored) { Log.d("LocalScreenOcr", "OCR recognizer close failed", ignored); }
            finally { old.thread.quitSafely(); }
        });
        MAIN.post(() -> { if (current == null) ChatWebView.observationChanged(old.context, false); });
    }
    static String status() {
        ScreenObserver observer = current;
        return observer == null ? "请先授权屏幕共享" : observer.message;
    }
    static int count() { ScreenObserver observer = current; return observer == null ? 0 : observer.buffer.size(); }
    static long bytes() { ScreenObserver observer = current; return observer == null ? 0 : observer.buffer.bytes(); }
    private boolean enabled() {
        return PhoneToolsBridge.prefs(context, folderId).getBoolean("ocr", false)
            && PhoneToolsBridge.prefs(context, folderId).getBoolean("capture", false) && !closed.get();
    }
    private static int setting(Context context, String folderId, String name, int fallback) {
        return PhoneToolsBridge.prefs(context, folderId).getInt(name, fallback);
    }
    private void init() {
        recognizer = TextRecognition.getClient(new ChineseTextRecognizerOptions.Builder().build());
    }
    private void requestSample() {
        MAIN.post(() -> {
            if (current != this || closed.get()) return;
            if (enabled() && !PhoneToolsBridge.prefs(context, folderId).getString("ocrSessionId", "").isEmpty()) {
                ChatWebView.observationChanged(context, true);
            }
            List<RectF> overlays = FloatingChatWindow.observationRegions();
            worker.post(() -> tick(overlays));
        });
    }

    private void tick(List<RectF> overlays) {
        if (closed.get()) return;
        Bitmap image = null;
        try {
            if (!enabled()) {
                buffer.clear(); gate.reset(); sessionId = "";
                message = "OCR 观察未开启";
                MAIN.post(() -> {
                    if (current == this && !enabled()) ChatWebView.observationChanged(context, false);
                });
                return;
            }
            String selected = PhoneToolsBridge.prefs(context, folderId).getString("ocrSessionId", "");
            if (!sessionId.equals(selected)) {
                buffer.clear(); gate.reset(); sessionId = selected; reads = 0; changes = 0;
            }
            if (selected.isEmpty()) { message = "请选择接收 OCR 的会话"; return; }
            if (recognizer == null) { message = "正在初始化离线中文 OCR"; init(); }
            long capturedAt = System.currentTimeMillis();
            image = capture.readBitmap();
            if (image == null) { message = "等待可读取的共享画面"; return; }
            Text result = Tasks.await(recognizer.process(InputImage.fromBitmap(image, 0)));
            StringBuilder reliable = new StringBuilder();
            Set<String> trusted = new HashSet<>();
            for (Text.TextBlock block : result.getTextBlocks()) {
                for (Text.Line row : block.getLines()) {
                    // ML Kit does not expose line confidence; its on-device result is treated as trusted.
                    String line = OcrTextGate.cleanLine(row.getText(), OcrTextGate.TRUSTED_CONFIDENCE);
                    Rect bounds = row.getBoundingBox();
                    if (!line.isEmpty() && (bounds == null || overlays.isEmpty() ||
                            !overlapsOverlay(bounds, image, overlays))) {
                        reliable.append(line).append('\n');
                        trusted.add(line);
                    }
                    if (reliable.length() >= 6000) break;
                }
                if (reliable.length() >= 6000) break;
            }
            String text = reliable.toString().trim();
            if (text.length() > 6000) text = text.substring(0, 6000);
            double threshold = PhoneToolsBridge.ocrChangePercent(context, folderId) / 100.0;
            reads++;
            if (gate.offer(text, trusted, threshold)) {
                ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
                double scale = Math.min(1.0, 1280.0 / Math.max(image.getWidth(), image.getHeight()));
                Bitmap compressed = Bitmap.createScaledBitmap(image, Math.max(1, (int)(image.getWidth() * scale)),
                    Math.max(1, (int)(image.getHeight() * scale)), true);
                try { compressed.compress(Bitmap.CompressFormat.JPEG, 75, jpeg); }
                finally { if (compressed != image) compressed.recycle(); }
                if (!closed.get() && enabled() && selected.equals(PhoneToolsBridge.prefs(context, folderId).getString("ocrSessionId", ""))
                        && buffer.add(capturedAt, text, jpeg.toByteArray())) {
                    gate.commit(); changes++;
                }
            }
            message = "本地 OCR 观察中 · 已识别 " + reads + " 次 · 新文字 " + changes + " 次 · 缓存 " + buffer.size() + "/100 张";
        } catch (Exception | LinkageError failed) {
            message = "ML Kit OCR 启动或识别失败，请重新开启观察";
            Log.w("LocalScreenOcr", "Offline OCR failed", failed);
        } finally {
            if (image != null) image.recycle();
            if (!closed.get()) worker.postDelayed(this::requestSample,
                Math.max(1000, setting(context, folderId, "ocrIntervalSeconds", 1) * 1000L));
        }
    }

    private static boolean overlapsOverlay(Rect line, Bitmap image, List<RectF> overlays) {
        float width = image.getWidth();
        float height = image.getHeight();
        for (RectF overlay : overlays) {
            if (overlay.intersects(line.left / width, line.top / height, line.right / width, line.bottom / height)) {
                return true;
            }
        }
        return false;
    }
    static String pending(Context context) {
        return pending(context, PhoneToolsBridge.currentFolder(context));
    }
    static String pending(Context context, String folderId) {
        ScreenObserver observer = current;
        String selected = PhoneToolsBridge.folder(folderId);
        if (observer == null || !observer.folderId.equals(selected) || !observer.enabled()) return "null";
        String session = PhoneToolsBridge.prefs(context, selected).getString("ocrSessionId", "");
        if (session.isEmpty() || !observer.sessionId.equals(session)) return "null";
        OcrFrameBuffer.Batch batch = observer.buffer.claim(session, System.currentTimeMillis(),
            setting(context, selected, "ocrBatchChars", 500), setting(context, selected, "ocrWaitSeconds", 15) * 1000L);
        return json(batch, selected);
    }
    static String active(String session) {
        ScreenObserver observer = current;
        return observer == null || !observer.enabled() ? "null" : json(observer.buffer.active(session), observer.folderId);
    }
    private static String json(OcrFrameBuffer.Batch batch, String folderId) {
        if (batch == null) return "null";
        try {
            JSONArray frames = new JSONArray();
            for (OcrFrameBuffer.Frame frame : batch.frames)
                frames.put(new JSONObject().put("id", frame.id).put("at", frame.at).put("text", frame.text));
            return new JSONObject().put("id", batch.id).put("folderId", folderId).put("sessionId", batch.sessionId)
                .put("at", batch.frames.get(0).at).put("frames", frames).toString();
        } catch (Exception invalid) { return "null"; }
    }
    static String image(String batch, String id, String session) {
        ScreenObserver observer = current;
        byte[] jpeg = observer == null || !observer.enabled() ? null : observer.buffer.image(batch, id, session);
        return jpeg == null ? "" : Base64.encodeToString(jpeg, Base64.NO_WRAP);
    }
    static void complete(String batch, String state) {
        ScreenObserver observer = current;
        if (observer != null && !"busy".equals(state)) observer.buffer.complete(batch);
    }
}
