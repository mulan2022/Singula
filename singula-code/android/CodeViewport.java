package local.singula.code;

import android.graphics.Insets;
import android.os.Build;
import android.view.WindowInsets;
import android.webkit.WebView;
import android.widget.FrameLayout;

/** Move the whole WebView, including fixed HTML controls and touch targets. */
final class CodeViewport extends FrameLayout {
    CodeViewport(WebView web) {
        super(web.getContext());
        addView(web, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        if (Build.VERSION.SDK_INT >= 30) {
            setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                // Keep the header stable while the shade or a system overlay animates.
                int top = insets.getInsetsIgnoringVisibility(
                    WindowInsets.Type.statusBars() | WindowInsets.Type.displayCutout()).top;
                view.setPadding(safe.left, Math.max(top, safe.top), safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
        }
    }
}
