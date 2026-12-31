package local.deepseek.chat;

import android.content.*;
import android.content.pm.*;
import android.os.*;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.json.JSONObject;

/** Only the top-level chat page receives a capability. Never accept paths from JS. */
public final class SandboxBridge {
    private static final String PACKAGE = "local.deepseek.sandbox";
    private static final ComponentName SERVICE = new ComponentName(PACKAGE, PACKAGE + ".WorkspaceService");
    private static final int LIMIT = 8 * 1024 * 1024, CHUNK = 48 * 1024;
    // ColorOS may pause the caller while the user reads a cross-app launch prompt.
    // This budget applies only before dispatch and is separate from script runtime.
    private static final int LAUNCH_CONFIRM_MS = 60000;
    private final Context app;
    private final Handler main = new Handler(Looper.getMainLooper());
    private String token;
    private Job active;

    private final ChatWebView chat;
    SandboxBridge(Context app, ChatWebView chat) { this.app = app; this.chat = chat; }

    synchronized void onStarted(String id) {
        if (active == null || !active.id.equals(id) || !active.waking || active.peer != null ||
                !active.result.isEmpty() || !enabled(active.folder)) return;
        main.removeCallbacks(active.connectionTimeout);
        android.util.Log.i("SingulaSandbox", "Wake acknowledged, binding service");
        active.connect();
    }

    synchronized String authorize() {
        reset();
        token = UUID.randomUUID().toString();
        return token;
    }
    synchronized void reset() {
        token = null;
        if (active != null) active.close();
    }
    private boolean trusted(String key) { return token != null && token.equals(key); }

    private boolean installed() {
        try {
            PackageManager pm = app.getPackageManager();
            ServiceInfo info = pm.getServiceInfo(SERVICE, 0);
            return info.exported && info.enabled && (PACKAGE + ".RUN").equals(info.permission)
                && pm.checkSignatures(app.getPackageName(), PACKAGE) == PackageManager.SIGNATURE_MATCH
                && app.checkSelfPermission(info.permission) == PackageManager.PERMISSION_GRANTED;
        } catch (Exception e) { return false; }
    }
    private boolean enabled(String folder) {
        return PhoneToolsBridge.currentFolder(app).equals(folder)
            && PhoneToolsBridge.prefs(app, folder).getBoolean("sandbox", false);
    }

    @JavascriptInterface public synchronized String state(String key) {
        if (!trusted(key) || !installed()) return "missing";
        return enabled(PhoneToolsBridge.currentFolder(app)) ? "on" : "off";
    }
    @JavascriptInterface public synchronized boolean enable(String key, boolean value) {
        if (!trusted(key) || (value && !installed())) return false;
        PhoneToolsBridge.prefs(app).edit().putBoolean("sandbox", value).apply();
        if (!value && active != null) active.close();
        return true;
    }

    private boolean networkCapable() {
        try {
            PackageManager pm = app.getPackageManager();
            return installed() && pm.getPackageInfo(PACKAGE, 0).versionCode >= 3 &&
                    pm.checkPermission(android.Manifest.permission.INTERNET, PACKAGE) == PackageManager.PERMISSION_GRANTED;
        } catch (Exception error) { return false; }
    }

    @JavascriptInterface public synchronized String networkState(String key) {
        if (!trusted(key) || !networkCapable()) return "missing";
        return enabled(PhoneToolsBridge.currentFolder(app)) &&
                PhoneToolsBridge.prefs(app).getBoolean("sandboxNetwork", false) ? "on" : "off";
    }

    @JavascriptInterface public synchronized boolean enableNetwork(String key, boolean value) {
        if (!trusted(key) || (value && (!networkCapable() || !enabled(PhoneToolsBridge.currentFolder(app))))) return false;
        PhoneToolsBridge.prefs(app).edit().putBoolean("sandboxNetwork", value).apply();
        if (!value && active != null) active.close();
        return true;
    }

    @JavascriptInterface public synchronized String begin(String key, String folder, String session, int bytes) {
        if (!trusted(key) || !enabled(folder) || !installed() || session == null
                || bytes < -1 || bytes > LIMIT || active != null) return "";
        active = new Job(folder, session, bytes);
        main.postDelayed(active.expire, 240000);
        return active.id;
    }

    private boolean owns(String key, String id) {
        return trusted(key) && active != null && active.id.equals(id);
    }
    @JavascriptInterface public synchronized boolean append(String key, String id, String encoded) {
        if (!owns(key, id) || active.started || encoded == null || encoded.length() > 65536) return false;
        try {
            byte[] bytes = Base64.decode(encoded, Base64.NO_WRAP);
            if (active.input.size() + bytes.length > active.expected) return false;
            active.input.write(bytes, 0, bytes.length);
            return true;
        } catch (IllegalArgumentException invalid) { return false; }
    }

    @JavascriptInterface public synchronized boolean run(String key, String id, String lang, String code, int timeout) {
        if (!owns(key, id) || active.started || !enabled(active.folder) || !installed()
                || !("python".equals(lang) || "node".equals(lang) || "sh".equals(lang))
                || code == null || code.trim().isEmpty() || code.indexOf(0) >= 0
                || code.getBytes(StandardCharsets.UTF_8).length > 32768 || timeout < 1 || timeout > 60
                || active.input.size() != Math.max(0, active.expected)) return false;
        try {
            active.prepare(lang, code, timeout);
            active.started = true;
            active.connect();
            return true;
        } catch (Exception failed) { return false; }
    }

    @JavascriptInterface public synchronized String poll(String key, String id) {
        if (!owns(key, id) || !enabled(active.folder)) return "{\"status\":\"cancelled\"}";
        return active.result;
    }
    @JavascriptInterface public synchronized String read(String key, String id) {
        if (!owns(key, id) || !enabled(active.folder) || active.remaining <= 0) return "";
        try {
            byte[] bytes = new byte[Math.min(CHUNK, active.remaining)];
            active.reader.readFully(bytes);
            active.remaining -= bytes.length;
            return Base64.encodeToString(bytes, Base64.NO_WRAP);
        } catch (IOException failed) { return ""; }
    }
    @JavascriptInterface public synchronized void finish(String key, String id) {
        if (owns(key, id)) active.close();
    }

    private final class Job implements ServiceConnection {
        final String id = UUID.randomUUID().toString(), folder;
        final int expected;
        final ByteArrayOutputStream input = new ByteArrayOutputStream();
        final Bundle request = new Bundle();
        Messenger peer;
        final Runnable expire = () -> {
            synchronized (SandboxBridge.this) { if (active == this) close(); }
        };
        final Runnable connectionTimeout = () -> {
            synchronized (SandboxBridge.this) { recoverColdStart(); }
        };
        boolean bound, started, waking;
        String result = "";
        int remaining;
        ParcelFileDescriptor in, out;
        DataInputStream reader;
        final Messenger reply = new Messenger(new Handler(Looper.getMainLooper(), this::receive));

        void connect() {
            if (peer != null || !installed() || !enabled(folder)) { fail(); return; }
            try {
                bound = app.bindService(new Intent().setComponent(SERVICE), this,
                        Context.BIND_AUTO_CREATE | Context.BIND_IMPORTANT);
            } catch (RuntimeException unavailable) { bound = false; }
            main.postDelayed(connectionTimeout, bound ? (waking ? 12000 : 4500) : 0);
        }

        // Only before dispatch. Once a script has reached the peer, never replay it on a disconnect.
        void recoverColdStart() {
            if (active != this || peer != null || !result.isEmpty()) return;
            MainActivity owner = chat.activity();
            if (waking || owner == null || !owner.isChatActivityVisible() || !installed() || !enabled(folder)) {
                fail();
                return;
            }
            if (bound) {
                try { app.unbindService(this); } catch (RuntimeException ignored) {}
                bound = false;
            }
            waking = true;
            try {
                owner.startActivityForResult(new Intent().setComponent(new ComponentName(PACKAGE, PACKAGE + ".WakeActivity"))
                    .putExtra("job", id), MainActivity.START_SANDBOX);
                main.postDelayed(connectionTimeout, LAUNCH_CONFIRM_MS);
            } catch (RuntimeException unavailable) { fail(); }
        }

        Job(String folder, String session, int expected) {
            this.folder = folder;
            this.expected = expected;
            String space = folder.length() + ":" + folder + session;
            // Only the settings self-check supplies an empty session. The service wipes _check_ jobs.
            request.putString("space", session.isEmpty() ? "_check_" + id :
                UUID.nameUUIDFromBytes(space.getBytes(StandardCharsets.UTF_8)).toString());
            request.putString("id", id);
        }
        // Only regular, unlinked files cross the UID boundary. No payload goes in a Binder message.
        void prepare(String lang, String code, int timeout) throws IOException {
            request.putString("lang", lang);
            request.putString("code", code);
            request.putInt("timeout", timeout);
            request.putBoolean("network", "on".equals(networkState(token)));
            if (expected >= 0) {
                File f = File.createTempFile("linux-in", ".tmp", app.getCacheDir());
                try {
                    try (FileOutputStream stream = new FileOutputStream(f)) { input.writeTo(stream); }
                    in = ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
                    request.putParcelable("inputFd", in);
                } finally { f.delete(); }
            }
            File f = File.createTempFile("linux-out", ".tmp", app.getCacheDir());
            try {
                reader = new DataInputStream(new FileInputStream(f));
                out = ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_WRITE_ONLY);
                request.putParcelable("outputFd", out);
            } finally { f.delete(); }
        }
        void send(int type, Bundle data) throws RemoteException {
            Message m = Message.obtain(null, type);
            m.setData(data);
            m.replyTo = reply;
            peer.send(m);
        }
        @Override public void onServiceConnected(ComponentName name, IBinder binder) {
            synchronized (SandboxBridge.this) {
                if (active != this || !bound || !result.isEmpty() || peer != null) return;
                main.removeCallbacks(connectionTimeout);
                if (!SERVICE.equals(name) || !installed() || !enabled(folder)) { fail(); return; }
                peer = new Messenger(binder);
                try {
                    send(1, request);
                    android.util.Log.i("SingulaSandbox", "Script dispatched");
                    monitor(binder);
                } catch (Exception failed) { fail(); }
            }
        }
        // Messenger is one-way. On ColorOS the remote process can be suspended
        // with a live binding even during a job. Check the binder synchronously
        // off the UI thread, only while a dispatched script has no result.
        void monitor(IBinder binder) {
            new Thread(() -> {
                while (true) {
                    SystemClock.sleep(1000);
                    synchronized (SandboxBridge.this) {
                        if (active != this || !bound || !result.isEmpty()) return;
                    }
                    if (!binder.pingBinder()) {
                        synchronized (SandboxBridge.this) {
                            if (active == this) fail();
                        }
                        return;
                    }
                }
            }, "singula-sandbox-health").start();
        }
        boolean receive(Message m) {
            synchronized (SandboxBridge.this) {
                if (active != this || !result.isEmpty() || m.what != 4) return true;
                try {
                    if (m.sendingUid != app.getPackageManager().getApplicationInfo(PACKAGE, 0).uid) return true;
                    Bundle b = m.getData();
                    if (!id.equals(b.getString("id")) || !installed() || !enabled(folder)) { fail(); return true; }
                    String status = b.getString("status", "error");
                    android.util.Log.i("SingulaSandbox", "Service replied: " + status);
                    boolean written = "ok".equals(status) && b.getBoolean("resultWritten");
                    long size = b.getLong("resultBytes");
                    if (written && (size < 0 || size > LIMIT || reader.available() != size)) { fail(); return true; }
                    remaining = written ? (int) size : 0;
                    result = new JSONObject().put("status", status).put("exit", b.getInt("exit", -1))
                        .put("output", b.getString("output", "")).put("truncated", b.getBoolean("truncated"))
                        .put("bytes", written ? remaining : -1).toString();
                } catch (Exception failed) { fail(); }
                return true;
            }
        }
        void fail() {
            if (!result.isEmpty()) return;
            android.util.Log.w("SingulaSandbox", peer != null ? "Lost connection after binding" :
                    waking && !bound ? "Launch not acknowledged" : "Service unavailable");
            result = "{\"status\":\"disconnected\"}";
        }
        @Override public void onServiceDisconnected(ComponentName name) {
            synchronized (SandboxBridge.this) { fail(); }
        }
        @Override public void onNullBinding(ComponentName name) { onServiceDisconnected(name); }
        @Override public void onBindingDied(ComponentName name) { onServiceDisconnected(name); }
        void close() {
            active = null;
            main.removeCallbacks(expire);
            main.removeCallbacks(connectionTimeout);
            if (peer != null && result.isEmpty()) {
                Bundle b = new Bundle();
                b.putString("id", id);
                try { send(2, b); } catch (Exception ignored) {}
            }
            if (bound) try { app.unbindService(this); } catch (Exception ignored) {}
            for (Closeable file : new Closeable[]{in, out, reader}) {
                if (file != null) try { file.close(); } catch (IOException ignored) {}
            }
        }
    }
}
