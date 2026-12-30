package local.deepseek.chat;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.webkit.JavascriptInterface;
import android.view.WindowManager;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.cert.X509Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.SocketFactory;

final class PhoneTransfer {
    private static final String ALIAS = "singula-chat-transfer-v1";
    private static final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ChatWebView page;
    private final HistoryBridge history;
    private TransferLink link;
    private Thread running;
    private volatile boolean scanning;
    private volatile boolean alternate;
    private int addedFlags;

    PhoneTransfer(ChatWebView page, HistoryBridge history) {
        this.page = page;
        this.history = history;
    }

    boolean scanning() { return scanning; }

    private static InetAddress wifi(Context context) {
        ConnectivityManager cm = context.getSystemService(ConnectivityManager.class);
        for (Network net : cm.getAllNetworks()) {
            NetworkCapabilities caps = cm.getNetworkCapabilities(net);
            LinkProperties props = cm.getLinkProperties(net);
            if (caps == null || props == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) continue;
            for (LinkAddress item : props.getLinkAddresses()) {
                InetAddress ip = item.getAddress();
                if (ip instanceof Inet4Address && ip.isSiteLocalAddress()) return ip;
            }
        }
        return null;
    }

    // Route only this connection via the directly connected Wi-Fi subnet.
    // Do not change the process default network or rely on Internet validation.
    private static SocketFactory clientNetwork(Context context, InetAddress destination) {
        ConnectivityManager cm = context.getSystemService(ConnectivityManager.class);
        for (Network net : cm.getAllNetworks()) {
            NetworkCapabilities caps = cm.getNetworkCapabilities(net);
            LinkProperties props = cm.getLinkProperties(net);
            if (caps == null || props == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) continue;
            for (android.net.RouteInfo route : props.getRoutes()) {
                if (!route.isDefaultRoute() && route.matches(destination)) return net.getSocketFactory();
            }
        }
        return SocketFactory.getDefault();
    }

    static void serve(TransferLink session, InetAddress ip, boolean api) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        try {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("EC", "AndroidKeyStore");
            generator.initialize(new KeyGenParameterSpec.Builder(ALIAS,
                    KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_VERIFY)
                    .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256,
                            KeyProperties.DIGEST_SHA384, KeyProperties.DIGEST_SHA512).build());
            generator.generateKeyPair();
            X509Certificate cert = (X509Certificate)store.getCertificate(ALIAS);
            KeyManagerFactory keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
            keys.init(store, null);
            SSLContext tls = SSLContext.getInstance("TLS");
            tls.init(keys.getKeyManagers(), null, null);
            session.serve(ip, tls, cert, api);
        } finally { store.deleteEntry(ALIAS); }
    }

    private void protect(MainActivity activity) {
        activity.runOnUiThread(() -> {
            if (page.activity() != activity) return;
            int flags = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_SECURE;
            addedFlags |= flags & ~activity.getWindow().getAttributes().flags;
            activity.getWindow().addFlags(flags);
        });
    }

    synchronized void stop() {
        scanning = false;
        TransferLink old = link;
        link = null;
        if (running != null) running.interrupt();
        if (old != null) new Thread(old::close, "close-transfer").start();
        MainActivity activity = page.activity();
        if (activity != null) activity.runOnUiThread(() -> {
            activity.getWindow().clearFlags(addedFlags);
            addedFlags = 0;
        });
    }

    @JavascriptInterface public synchronized String call(String token, String op, String arg) {
        if (!history.authorized(token) || op == null || arg == null) return "!";
        if ("cancel".equals(op)) { stop(); return "ok"; }
        if ("alternate".equals(op)) return alternate ? "yes" : "no";
        MainActivity activity = page.activity();
        if (activity == null || !activity.isChatActivityVisible()) return "!";
        if ("scan".equals(op) && link == null) {
            protect(activity);
            scanning = true;
            return "ok";
        }
        if (link != null) return link.call(op, arg);
        boolean sending = "start".equals(op);
        if (!sending && (!"connect".equals(op) || !scanning || arg.length() > 256)) return "!";
        scanning = false;
        alternate = false;
        protect(activity);
        TransferLink session = new TransferLink();
        link = session;
        worker.execute(() -> {
            synchronized (this) {
                if (session != link) return;
                running = Thread.currentThread();
            }
            try {
                if (sending) {
                    InetAddress upstream = wifi(activity);
                    InetAddress ap = null;
                    try { ap = TransferRoute.hotspot(upstream); }
                    catch (SocketException | SecurityException unavailable) { /* Use the Wi-Fi address. */ }
                    alternate = upstream != null && ap != null;
                    InetAddress address = ap != null && !arg.endsWith("-wifi") ? ap : upstream;
                    if (address == null) { session.fail("network"); return; }
                    serve(session, address, arg.startsWith("api"));
                } else {
                    session.receive(arg, ip -> clientNetwork(activity, ip));
                }
            } catch (Exception error) {
                // Never log invitation text, certificates, addresses or credentials.
                if (error instanceof SSLException || error instanceof java.security.GeneralSecurityException) {
                    session.fail("tls");
                } else if (error instanceof SocketTimeoutException && session.status().startsWith("qr:")) {
                    session.fail("expired");
                } else if (session.status().equals("starting")) {
                    session.fail(sending ? "network" : "connect");
                } else if (session.status().startsWith("qr:")) {
                    session.fail("tls");
                } else if (!session.status().equals("done")) {
                    session.fail("lost");
                }
            } finally {
                session.finish();
                synchronized (this) { running = null; }
            }
        });
        return "ok";
    }
}
