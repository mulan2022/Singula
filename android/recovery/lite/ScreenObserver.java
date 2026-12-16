package local.deepseek.chat;

import android.content.Context;

/** The low-bandwidth rescue APK excludes the entire screen OCR pipeline. */
final class ScreenObserver {
    static void start(ScreenCaptureService capture, String folderId) {}
    static void stop() {}
    static String status() { return "轻量救援版暂不支持屏幕文字识别"; }
    static int count() { return 0; }
    static long bytes() { return 0L; }
    static String pending(Context context, String folderId) { return "null"; }
    static String active(String session) { return "null"; }
    static String image(String batch, String image, String session) { return ""; }
    static void complete(String batch, String state) {}
}
