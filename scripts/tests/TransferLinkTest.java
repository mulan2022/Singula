package local.deepseek.chat;

import java.io.FileInputStream;
import java.net.InetAddress;
import java.net.Inet4Address;
import java.net.NetworkInterface;
import java.security.KeyStore;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.Arrays;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;

/** Supply a disposable PKCS12 test identity (alias test, password changeit). */
public final class TransferLinkTest {
    private static void check(boolean value) {
        if (!value) throw new AssertionError();
    }

    private static String waitFor(TransferLink link, String prefix) throws Exception {
        for (int i = 0; i < 500; i++) {
            String state = link.status();
            if (state.startsWith(prefix)) return state.substring(prefix.length());
            if ("failed".equals(state)) throw new AssertionError(prefix);
            Thread.sleep(10);
        }
        throw new AssertionError("timeout " + prefix);
    }

    private static InetAddress local() throws Exception {
        for (NetworkInterface net : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            if (!net.isUp()) continue;
            for (InetAddress ip : Collections.list(net.getInetAddresses())) {
                if (ip instanceof Inet4Address && ip.isSiteLocalAddress()) return ip;
            }
        }
        throw new AssertionError("Requires a private network interface");
    }

    public static void main(String[] args) throws Exception {
        InetAddress upstream = InetAddress.getByName("10.1.32.235");
        InetAddress gateway = InetAddress.getByName("192.168.43.1");
        check(TransferRoute.rank("wlan0", upstream, upstream) == 0);
        check(TransferRoute.rank("tun0", InetAddress.getByName("172.19.0.1"), upstream) == 0);
        check(TransferRoute.rank("p2p-p2p0-0", gateway, upstream) > 0);
        check(TransferRoute.rank("ap0", gateway, upstream) > 0);
        check(TransferRoute.rank("wlan0", gateway, null) > 0);
        check(TransferRoute.rank("rmnet0", gateway, null) == 0);
        System.out.println("PASS hotspot, Wi-Fi repeater and VPN interface selection");
        char[] pass = "changeit".toCharArray();
        KeyStore keys = KeyStore.getInstance("PKCS12");
        try (FileInputStream f = new FileInputStream(args[0])) { keys.load(f, pass); }
        KeyManagerFactory factory = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        factory.init(keys, pass);
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(factory.getKeyManagers(), null, null);
        X509Certificate cert = (X509Certificate)keys.getCertificate("test");
        InetAddress address = local();
        for (String mode : Arrays.asList("ok", "api", "cancel", "wrongpin", "wrongtoken")) {
            try (TransferLink a = new TransferLink(); TransferLink b = new TransferLink()) {
                Thread sender = new Thread(() -> {
                    try { a.serve(address, tls, cert, "api".equals(mode)); }
                    catch (Exception e) { if ("ok".equals(mode)) e.printStackTrace(); }
                    finally { a.finish(); }
                });
                sender.setDaemon(true);
                sender.start();
                String[] parts = waitFor(a, "qr:").split("\\|");
                check(parts.length == 6);
                if (mode.startsWith("wrong")) {
                    int n = mode.equals("wrongpin") ? 3 : 4;
                    parts[n] = (parts[n].startsWith("A") ? "B" : "A") + parts[n].substring(1);
                }
                Thread receiver = new Thread(() -> {
                    try { b.receive(String.join("|", parts)); }
                    catch (Exception e) { if ("ok".equals(mode)) e.printStackTrace(); }
                    finally { b.finish(); }
                });
                receiver.setDaemon(true);
                receiver.start();
                if (mode.startsWith("wrong")) {
                    waitFor(b, "failed");
                    waitFor(a, "failed");
                } else {
                    check(waitFor(a, "check:").equals(waitFor(b, "wait:")));
                    check("!".equals(a.call("send", "blocked")));
                    if (mode.equals("cancel")) {
                        a.close();
                        waitFor(b, "failed");
                    } else {
                        a.call("approve", "");
                        waitFor(a, "sending");
                        waitFor(b, "receiving");
                        for (int i = 0; i <= 20; i++) {
                            String frame = i == 20 ? "end" : new String(new char[131073]).replace('\0', 'A');
                            check(a.call("send", frame).equals("ok"));
                            String got = "";
                            for (int j = 0; j < 500 && got.isEmpty(); j++) {
                                Thread.sleep(2);
                                got = b.call("pull", "");
                            }
                            check(frame.equals(got));
                        }
                        check(a.status().equals("sending"));
                        b.call("commit", "");
                        waitFor(a, "done");
                        waitFor(b, "done");
                    }
                }
                System.out.println("PASS TLS " + mode);
            }
        }
    }
}
