package local.deepseek.chat;

import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.io.IOException;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.Socket;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/** No WebView-provided host or port. Only paired discovery on a real Wi-Fi network. */
public final class GatewayLanBridge {
    private final WebView web;
    private final ConnectivityManager manager;
    private volatile String active = "";
    private LanTransport connection;
    private boolean released;

    public GatewayLanBridge(WebView web) {
        this.web = web;
        manager = web.getContext().getSystemService(ConnectivityManager.class);
        web.addJavascriptInterface(this, "AndroidGatewayLan");
    }

    private LanTransport.Network wifi() {
        for (Network network : manager.getAllNetworks()) {
            NetworkCapabilities caps = manager.getNetworkCapabilities(network);
            if (caps == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) continue;
            LinkProperties properties = manager.getLinkProperties(network);
            if (properties == null) continue;
            for (LinkAddress entry : properties.getLinkAddresses()) {
                if (!(entry.getAddress() instanceof Inet4Address) || !entry.getAddress().isSiteLocalAddress()) continue;
                return new LanTransport.Network() {
                    public Inet4Address address() { return (Inet4Address)entry.getAddress(); }
                    public int prefix() { return entry.getPrefixLength(); }
                    public void bind(DatagramSocket socket) throws IOException { network.bindSocket(socket); }
                    public void bind(Socket socket) throws IOException { network.bindSocket(socket); }
                };
            }
        }
        return null;
    }

    @JavascriptInterface public synchronized void discover(String id, String token) {
        if (released || id == null || !id.matches("[0-9a-f-]{36}") ||
                token == null || token.isEmpty() || token.length() > 512) return;
        close(active);
        active = id;
        LanTransport link = new LanTransport();
        connection = link;
        new Thread(() -> {
            Semaphore slots = new Semaphore(24);
            LanTransport.Listener listener = new LanTransport.Listener() {
                private void event(String kind, String data) {
                    // Only UUID, literal event names and unwrapped Base64 enter this script.
                    if (!id.equals(active)) return;
                    web.post(() -> {
                        if (!id.equals(active)) return;
                        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('singula-lan',{detail:['"
                            + id + "','" + kind + "','" + data + "']}))", result -> slots.release());
                    });
                }
                public void open() { event("open", ""); }
                public void receive(boolean binary, byte[] data) {
                    try {
                        if (!slots.tryAcquire(30, TimeUnit.SECONDS)) { link.close(); return; }
                    } catch (InterruptedException interrupted) { link.close(); return; }
                    event(binary ? "binary" : "text", Base64.encodeToString(data, Base64.NO_WRAP));
                }
                public void closed() { event("close", ""); }
            };
            try {
                LanTransport.Network network = wifi();
                if (network != null) link.run(network, token, 47877, listener);
                else listener.closed();
            } catch (RuntimeException unavailable) { listener.closed(); }
        }, "Singula-LAN").start();
    }

    @JavascriptInterface public synchronized boolean write(String id, boolean binary, String data) {
        if (!active.equals(id) || connection == null || data == null || data.length() > 720000) return false;
        try { return connection.send(binary, Base64.decode(data, Base64.NO_WRAP)); }
        catch (IllegalArgumentException invalid) { return false; }
    }
    @JavascriptInterface public synchronized int buffered(String id) {
        return active.equals(id) && connection != null ? connection.buffered() : 0;
    }
    @JavascriptInterface public synchronized void close(String id) {
        if (!active.equals(id)) return;
        active = "";
        if (connection != null) connection.close();
        connection = null;
    }
    public synchronized void release() { released = true; close(active); }
}
