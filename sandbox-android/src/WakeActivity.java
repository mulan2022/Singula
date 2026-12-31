package local.deepseek.sandbox;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/** Foreground cold start only. This activity accepts no command, code, file or URI. */
public final class WakeActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        String id = getIntent().getStringExtra("job");
        if ("local.deepseek.chat".equals(getCallingPackage()) && Commands.validId(id)) {
            setResult(RESULT_OK, new Intent().putExtra("job", id));
        }
        finish();
    }
}
