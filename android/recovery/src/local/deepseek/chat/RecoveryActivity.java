package local.deepseek.chat;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.text.format.Formatter;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.DateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Entry point of the recovery APK only. Normal chat bootstrapping is opt-in. */
public final class RecoveryActivity extends Activity {
    private static final int EXPORT_TEXT = 91;
    private TextView snapshot;
    private TextView traces;
    private boolean hasIndexCopy;
    private int comparison;
    private TextView report;
    private TextView exportStatus;
    private Button scan;
    private Button save;
    private Button enter;
    private WebView reader;
    private final ReaderBridge bridge = new ReaderBridge();
    private boolean exporting;
    private boolean busy;
    private final Runnable scanTimeout = () -> {
        if (reader == null || !busy || isDestroyed()) return;
        reader.destroy();
        reader = null;
        bridge.close();
        report.setText(R.string.rescue_scan_error);
        if (exporting) exportStatus.setText(R.string.rescue_write_error);
        setBusy(false);
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        ScrollView page = new ScrollView(this);
        page.setBackgroundColor(Color.rgb(248, 248, 245));
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            page.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets edges = insets.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                view.setPadding(edges.left, edges.top, edges.right, edges.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int margin = Math.round(22 * getResources().getDisplayMetrics().density);
        content.setPadding(margin, margin, margin, margin);
        page.addView(content);
        label(content, 25, R.string.rescue_title).setTypeface(Typeface.DEFAULT_BOLD);
        snapshot = label(content, 16, R.string.rescue_copying);
        scan = button(content, R.string.rescue_scan, view -> startScan(false));
        report = label(content, 16, 0);
        report.setTextIsSelectable(true);
        traces = label(content, 15, 0);
        save = button(content, R.string.rescue_export, view -> requestExport());
        exportStatus = label(content, 14, 0);
        label(content, 14, R.string.rescue_privacy);
        enter = button(content, R.string.rescue_enter, view -> confirmNormalLaunch());
        setContentView(page);
        new Thread(() -> {
            try {
                WebStorageSnapshot info = WebStorageSnapshot.preserve(getDataDir(), getNoBackupFilesDir());
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    hasIndexCopy = info.indexedBytes > 0;
                    if (info.totalBytes == 0) {
                        snapshot.setText(R.string.rescue_empty_copy);
                    } else {
                        snapshot.setText(getString(R.string.rescue_copied, info.fileCount,
                            Formatter.formatFileSize(this, info.totalBytes), info.indexedFiles,
                            Formatter.formatFileSize(this, info.indexedBytes)));
                        if (!hasIndexCopy) snapshot.append("\n" + getString(R.string.rescue_no_index));
                    }
                    scan.setEnabled(true);
                    enter.setEnabled(true);
                });
            } catch (IOException | RuntimeException error) {
                runOnUiThread(() -> snapshot.setText("space".equals(error.getMessage())
                    ? R.string.rescue_space : R.string.rescue_failed));
            }
        }, "preserve-web-storage").start();
    }

    private TextView label(LinearLayout content, int size, int text) {
        TextView view = new TextView(this);
        view.setTextSize(size);
        view.setTextColor(Color.rgb(29, 39, 49));
        view.setLineSpacing(0, 1.22f);
        view.setPadding(0, 15, 0, 20);
        if (text != 0) view.setText(text);
        content.addView(view);
        return view;
    }

    private Button button(LinearLayout content, int text, View.OnClickListener action) {
        Button button = new Button(this);
        button.setText(text);
        button.setAllCaps(false);
        button.setEnabled(false);
        button.setOnClickListener(action);
        content.addView(button);
        return button;
    }

    private void confirmNormalLaunch() {
        new AlertDialog.Builder(this)
            .setMessage(R.string.rescue_enter_warning)
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton(R.string.rescue_enter, (dialog, which) -> {
                startActivity(new Intent(this, MainActivity.class));
                finish();
            }).show();
    }

    private void requestExport() {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE).setType("application/octet-stream")
            .putExtra(Intent.EXTRA_TITLE, "Singula-recovered-" + System.currentTimeMillis() + ".jsonl");
        try {
            startActivityForResult(intent, EXPORT_TEXT);
        } catch (RuntimeException error) {
            exportStatus.setText(R.string.rescue_write_error);
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != EXPORT_TEXT || result != RESULT_OK || data == null) return;
        Uri target = data.getData();
        if (target == null || !"content".equals(target.getScheme()) || reader == null || busy) {
            exportStatus.setText(R.string.rescue_write_error);
            return;
        }
        setBusy(true);
        new Thread(() -> {
            try {
                OutputStream stream = getContentResolver().openOutputStream(target, "w");
                if (stream == null) throw new IOException();
                runOnUiThread(() -> {
                    bridge.output = new BufferedOutputStream(stream);
                    if (isDestroyed()) { bridge.close(); return; }
                    startScan(true);
                });
            } catch (IOException | RuntimeException error) {
                runOnUiThread(() -> {
                    exportStatus.setText(R.string.rescue_write_error);
                    setBusy(false);
                });
            }
        }, "open-recovery-export").start();
    }

    private void setBusy(boolean value) {
        busy = value;
        scan.setEnabled(!value);
        enter.setEnabled(!value);
        save.setEnabled(!value && reader != null);
    }

    private void startScan(boolean export) {
        exporting = export;
        if (!export) {
            comparison++;
            traces.setText("");
        }
        setBusy(true);
        report.postDelayed(scanTimeout, 180000);
        if (export) exportStatus.setText(R.string.rescue_writing);
        else report.setText(R.string.rescue_scanning);
        if (reader != null) {
            reader.evaluateJavascript("scanSingula(" + export + ")", null);
            return;
        }
        try (InputStream input = getAssets().open("scan.js")) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int length;
            while ((length = input.read(buffer)) != -1) bytes.write(buffer, 0, length);
            String html = "<!doctype html><meta charset=utf-8>"
                + "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'\">"
                + "<script>" + bytes.toString("UTF-8") + "\nscanSingula(false)</script>";
            reader = new WebView(this);
            reader.getSettings().setBlockNetworkLoads(true);
            reader.getSettings().setAllowFileAccess(false);
            reader.getSettings().setAllowContentAccess(false);
            reader.getSettings().setDomStorageEnabled(true);
            reader.getSettings().setJavaScriptEnabled(true);
            reader.setWebViewClient(new WebViewClient());
            reader.addJavascriptInterface(bridge, "RecoveryBridge");
            reader.loadDataWithBaseURL("https://localhost/", html, "text/html", "UTF-8", null);
        } catch (IOException | RuntimeException error) {
            report.removeCallbacks(scanTimeout);
            if (reader != null) reader.destroy();
            reader = null;
            report.setText(R.string.rescue_scan_error);
            setBusy(false);
        }
    }

    private static String count(JSONObject object, String name) {
        return object.has(name) ? String.valueOf(object.optLong(name)) : "—";
    }

    private void showResult(String json, boolean closed) {
        if (isDestroyed() || reader == null) return;
        report.removeCallbacks(scanTimeout);
        setBusy(false);
        try {
            JSONObject result = new JSONObject(json);
            JSONObject counts = result.getJSONObject("counts");
            JSONArray errors = result.getJSONArray("errors");
            String overview = result.optBoolean("absent") ? getString(R.string.rescue_absent)
                : getString(R.string.rescue_database, count(result, "version"));
            if (result.has("defaultCreatedAt")) {
                Date created = new Date(result.getLong("defaultCreatedAt"));
                overview += "\n" + getString(R.string.rescue_created,
                    DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.MEDIUM).format(created));
            }
            String details = getString(R.string.rescue_counts,
                count(counts, "sessions"), count(result, "readable"), count(result, "messages"),
                count(counts, "folders"), count(counts, "sessionSummaries"),
                count(result, "missingSummaries"), count(result, "orphans"),
                count(counts, "favorites"), count(counts, "favoriteSnapshots"),
                count(counts, "diaries"), count(counts, "files"), count(counts, "sessionsStaging"),
                count(counts, "filesStaging"), count(counts, "requestJournals"), count(counts, "requestPayloads"),
                count(result, "memoryFiles"), count(result, "memoryIds"));
            details += "\n" + getString(R.string.rescue_digests, count(result, "digestIds"));
            if (!exporting && hasIndexCopy) compareIds(result.optJSONArray("compareIds"));
            if (errors.length() > 0) {
                details += "\n\n" + getString(R.string.rescue_partial) + "\n" + errors.join(", ");
            }
            report.setText(overview + "\n\n" + details);
            if (exporting) {
                if (!closed || result.optBoolean("writeFailed")) exportStatus.setText(R.string.rescue_write_error);
                else exportStatus.setText(getString(R.string.rescue_saved, result.optInt("exported")));
            }
        } catch (JSONException error) {
            report.setText(R.string.rescue_scan_error);
        }
    }

    private void compareIds(JSONArray array) {
        if (array == null || array.length() == 0) return;
        final int revision = comparison;
        List<String> ids = new ArrayList<>();
        for (int i = 0; i < Math.min(array.length(), 200); i++) ids.add(array.optString(i));
        traces.setText(R.string.rescue_matching);
        new Thread(() -> {
            int count;
            try {
                count = WebStorageSnapshot.matchIndexedIds(getNoBackupFilesDir(), ids);
            } catch (IOException | RuntimeException unavailable) {
                count = -1;
            }
            final int found = count;
            runOnUiThread(() -> {
                if (isDestroyed() || comparison != revision) return;
                traces.setText(found < 0 ? getString(R.string.rescue_match_failed)
                    : getString(R.string.rescue_matches, ids.size(), found));
            });
        }, "compare-private-archive").start();
    }

    public final class ReaderBridge {
        private volatile OutputStream output;

        @JavascriptInterface public synchronized boolean write(String text) {
            if (output == null) return false;
            try {
                output.write(text.getBytes(StandardCharsets.UTF_8));
                return true;
            } catch (IOException error) { return false; }
        }

        synchronized boolean close() {
            try {
                if (output != null) output.close();
                return true;
            } catch (IOException error) { return false; }
            finally { output = null; }
        }

        @JavascriptInterface public void complete(String json) {
            boolean closed = close();
            runOnUiThread(() -> showResult(json, closed));
        }
    }

    @Override protected void onDestroy() {
        report.removeCallbacks(scanTimeout);
        if (reader != null) reader.destroy();
        bridge.close();
        super.onDestroy();
    }
}
