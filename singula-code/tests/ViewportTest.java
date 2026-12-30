package local.singula.code;

import android.app.Activity;
import android.app.Instrumentation;
import android.graphics.Insets;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.WebView;

/** Run as self-instrumentation in an isolated test APK on Android 11+. */
public final class ViewportTest extends Instrumentation {
    @Override public void onCreate(Bundle args) { start(); }

    @Override public void onStart() {
        Bundle result = new Bundle();
        runOnMainSync(() -> {
            try {
                WebView web = new WebView(getTargetContext());
                CodeViewport parent = new CodeViewport(web);
                check(parent, web, 1080, 2400, 96, 120, 0, 0);
                check(parent, web, 1080, 2400, 96, 120, 0, 900);
                check(parent, web, 1080, 2400, 96, 0, 0, 0);
                check(parent, web, 2400, 1080, 72, 0, 120, 0);
                web.destroy();
                result.putString("test", "PASS portrait, cutout, IME, landscape and touch offsets");
            } catch (Throwable failure) {
                result.putString("error", android.util.Log.getStackTraceString(failure));
            }
        });
        finish(result.containsKey("error") ? Activity.RESULT_CANCELED : Activity.RESULT_OK, result);
    }

    private static void check(CodeViewport parent, WebView web, int w, int h,
            int status, int notch, int left, int keyboard) {
        Insets bar = Insets.of(0, status, 0, 0);
        Insets cutout = Insets.of(left, notch, 0, 0);
        WindowInsets insets = new WindowInsets.Builder()
            .setInsets(WindowInsets.Type.statusBars(), bar)
            .setInsetsIgnoringVisibility(WindowInsets.Type.statusBars(), bar)
            .setInsets(WindowInsets.Type.displayCutout(), cutout)
            .setInsetsIgnoringVisibility(WindowInsets.Type.displayCutout(), cutout)
            .setInsets(WindowInsets.Type.navigationBars(), Insets.of(0, 0, 0, 48))
            .setInsets(WindowInsets.Type.ime(), Insets.of(0, 0, 0, keyboard)).build();
        parent.dispatchApplyWindowInsets(insets);
        parent.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY));
        parent.layout(0, 0, w, h);
        int top = Math.max(status, notch);
        if (web.getTop() != top || web.getLeft() != left || web.getRight() != w
                || web.getBottom() != h - Math.max(48, keyboard)) {
            throw new AssertionError("Unexpected WebView bounds " + web);
        }
        final int[] hits = {0};
        web.setOnTouchListener((v, e) -> {
            if (e.getAction() == MotionEvent.ACTION_DOWN) {
                if (e.getY() != 12 || e.getX() != 24) throw new AssertionError("Wrong touch offset");
                hits[0]++;
            }
            return true;
        });
        for (int y : new int[] {top - 1, top + 12}) {
            for (int action : new int[] {MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP}) {
                MotionEvent event = MotionEvent.obtain(0, 0, action, left + 24, y, 0);
                parent.dispatchTouchEvent(event);
                event.recycle();
            }
        }
        if (hits[0] != 1) throw new AssertionError("Expected exactly one header hit");
    }
}
