package local.deepseek.chat;

import android.app.Activity;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import org.json.JSONObject;

// This activity is available only in a dedicated offline maintenance APK, guarded by DUMP.
// Neither the archive path nor any executable content is taken from the launching intent.
public final class UsbRestoreActivity extends Activity {
    private TextView progress;
    private WebView web;
    private boolean verify;
    private File status;
    private FileInputStream input;
    private volatile boolean stopped;
    private final byte[] buffer = new byte[196608];

    private String asset(String file) throws IOException {
        try (InputStream stream=getAssets().open(file);
             ByteArrayOutputStream bytes=new ByteArrayOutputStream()) {
            byte[] block=new byte[8192];
            int n;
            while ((n=stream.read(block))!=-1) bytes.write(block,0,n);
            return bytes.toString("UTF-8");
        }
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        verify=getIntent().getBooleanExtra("verify",false);
        LinearLayout root=new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        progress=new TextView(this);
        progress.setPadding(48,96,48,32);
        progress.setTextSize(19);
        progress.setKeepScreenOn(true);
        root.addView(progress);
        web=new WebView(this);
        root.addView(web,new LinearLayout.LayoutParams(-1,8));
        setContentView(root);
        File cache=getExternalCacheDir();
        if (cache==null) {progress.setText("暂存目录不可用，操作已停止。"); return;}
        status=new File(cache,verify?"singula-verify.progress.json":"singula-restore.progress.json");
        publish("{\"phase\":\"checking\"}");
        new Thread(()->{
            try {
                JSONObject plan=new JSONObject(asset("import-plan.json"));
                String script=asset("restore.js");
                if (!verify) {
                    String id=plan.getString("folderId");
                    if (!id.matches("[0-9a-f-]{36}")) throw new IOException();
                    File file=new File(cache,"singula-restore-"+id+".zip");
                    FileInputStream stream=new FileInputStream(file);
                    try {
                        MessageDigest sha=MessageDigest.getInstance("SHA-256");
                        int n;
                        while ((n=stream.read(buffer))!=-1) sha.update(buffer,0,n);
                        StringBuilder hex=new StringBuilder();
                        for (byte b:sha.digest()) hex.append(String.format(Locale.US,"%02x",b&255));
                        if (!hex.toString().equals(plan.getString("zipSha"))) throw new IOException();
                        stream.getChannel().position(0L);
                        synchronized (this) {
                            if (stopped) { stream.close(); return; }
                            input=stream;
                        }
                    } catch (Exception problem) { stream.close(); throw problem; }
                }
                runOnUiThread(()->startPage(script));
            } catch (Exception failure) {
                publish("{\"phase\":\"error\",\"at\":\"sourceCheck\"}");
            }
        },"singula-backup-check").start();
    }

    private void startPage(String script) {
        if (stopped) return;
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setBlockNetworkLoads(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setJavaScriptEnabled(true);
        web.addJavascriptInterface(new Bridge(),"UsbRestore");
        String html="<!doctype html><meta charset=utf-8><meta http-equiv=\"Content-Security-Policy\" "
            +"content=\"default-src 'none'; script-src 'unsafe-inline'\"><script>"
            +script.replace("</script","<\\/script")+"</script>";
        web.loadDataWithBaseURL("https://localhost/",html,"text/html","UTF-8",null);
    }

    public final class Bridge {
        @JavascriptInterface public boolean verifyOnly() { return verify; }
        @JavascriptInterface public void report(String message) { publish(message); }
        @JavascriptInterface public String next() {
            synchronized (UsbRestoreActivity.this) {
                if (input==null || stopped) return "";
                try {
                    int n=input.read(buffer);
                    if (n>0) return Base64.encodeToString(buffer,0,n,Base64.NO_WRAP);
                    closeStream();
                    return "";
                } catch (IOException failure) { closeStream(); return "!"; }
            }
        }
    }

    private synchronized void publish(String message) {
        if (stopped) return;
        try {
            JSONObject src=new JSONObject(message), out=new JSONObject();
            for (String key:new String[]{"phase","at","reason"}) {
                String v=src.optString(key,"");
                if (v.matches("[A-Za-z]{1,40}")) out.put(key,v);
            }
            for (String key:new String[]{"sessions","messages","n","images","bytes","folders","references",
                    "memories","active","linked","quotaMiB","remapped"}) {
                Object v=src.opt(key);
                if (v instanceof Number || v instanceof Boolean) out.put(key,v);
            }
            File tmp=new File(status.getPath()+".new");
            try (FileOutputStream f=new FileOutputStream(tmp)) {
                f.write(out.toString().getBytes(StandardCharsets.UTF_8));
                f.getFD().sync();
            }
            if (!tmp.renameTo(status)) throw new IOException();
            String phase=out.getString("phase");
            boolean success=phase.equals("verified")||phase.equals("complete");
            String msg=success?"已校验 "+out.optInt("sessions")+" 段对话、"+out.optInt("messages")+" 条消息和 "+out.optInt("images")+" 张图片。\n正在准备日常版本，请保持连接。":
                phase.equals("error")?"恢复暂停，备份仍在。请保持连接。":
                "正在本机"+(verify?"复核":"恢复")+"，请保持连接，暂时不要关闭应用。"+(out.optInt("n")>0?"\n已处理 "+out.optInt("n")+" 段对话":"");
            runOnUiThread(()->progress.setText("Singula\n\n"+msg));
        } catch (Exception failure) {
            runOnUiThread(()->progress.setText("进度记录不可用，请保持连接。"));
        }
    }

    private synchronized void closeStream() {
        if (input!=null) try { input.close(); } catch (IOException ignored) {}
        input=null;
    }

    @Override protected void onDestroy() {
        stopped=true;
        closeStream();
        if (web!=null) { web.removeJavascriptInterface("UsbRestore"); web.destroy(); }
        super.onDestroy();
    }
}
