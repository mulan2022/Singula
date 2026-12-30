package local.deepseek.chat;

import java.io.Closeable;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Base64;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import javax.net.SocketFactory;

/** Single-use QR invitation. Only bounded, ASCII frames cross the page bridge.
 * The receiver acknowledges the final frame only after the database commit. */
final class TransferLink implements Closeable {
    private static final int LIMIT = 140000;
    private static final int WAIT = 120000;
    private final ArrayBlockingQueue<String> frames = new ArrayBlockingQueue<>(12);
    private final CountDownLatch consent = new CountDownLatch(1);
    private final CountDownLatch committed = new CountDownLatch(1);
    private volatile ServerSocket server;
    private volatile Socket socket;
    private volatile boolean stopped;
    private volatile String state = "starting";

    String status() { return stopped ? "failed" : state; }
    void fail(String reason) { state = "failed:" + reason; }

    String call(String action, String arg) {
        if (stopped) return "!";
        if ("status".equals(action)) return state;
        if ("approve".equals(action) && state.startsWith("check:")) {
            consent.countDown();
            return "ok";
        }
        if ("send".equals(action) && "sending".equals(state) && arg.length() <= LIMIT) {
            return frames.offer(arg) ? "ok" : "";
        }
        if ("pull".equals(action) && "receiving".equals(state)) {
            String next = frames.poll();
            return next == null ? "" : next;
        }
        if ("commit".equals(action) && "receiving".equals(state)) {
            committed.countDown();
            return "ok";
        }
        return "!";
    }

    private static String fingerprint(X509Certificate cert) throws Exception {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(
                MessageDigest.getInstance("SHA-256").digest(cert.getEncoded()));
    }

    private static SSLContext pinned(String pin) throws Exception {
        X509TrustManager trust = new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                throw new CertificateException();
            }
            public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                try {
                    if (chain.length == 1 && pin.equals(fingerprint(chain[0]))) return;
                } catch (Exception e) { throw new CertificateException(e); }
                throw new CertificateException();
            }
        };
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, new TrustManager[]{trust}, null);
        return ctx;
    }

    void serve(InetAddress address, SSLContext tls, X509Certificate cert, boolean onlyApi) throws Exception {
        SecureRandom rng = new SecureRandom();
        byte[] token = new byte[24];
        rng.nextBytes(token);
        server = tls.getServerSocketFactory().createServerSocket(0, 1, address);
        if (stopped) throw new IOException();
        server.setSoTimeout(WAIT);
        state = "qr:sgchat1|" + address.getHostAddress() + "|" + server.getLocalPort() + "|"
                + fingerprint(cert) + "|" + Base64.getUrlEncoder().withoutPadding().encodeToString(token)
                + "|" + (onlyApi ? "api" : "all");
        try (SSLSocket client = (SSLSocket)server.accept()) {
            server.close();
            socket = client;
            if (stopped) throw new IOException();
            client.setSoTimeout(12000);
            client.startHandshake();
            DataInputStream in = new DataInputStream(client.getInputStream());
            DataOutputStream out = new DataOutputStream(client.getOutputStream());
            byte[] proof = new byte[token.length];
            in.readFully(proof);
            if (!MessageDigest.isEqual(token, proof)) throw new IOException();
            String code = Integer.toString(100000 + rng.nextInt(900000));
            out.writeUTF(code);
            out.writeBoolean(onlyApi);
            out.flush();
            state = "check:" + code;
            if (!consent.await(WAIT, TimeUnit.MILLISECONDS) || stopped) throw new IOException();
            state = "sending";
            out.writeByte(1);
            out.flush();
            while (!stopped) {
                String part = frames.poll(WAIT, TimeUnit.MILLISECONDS);
                if (part == null) throw new IOException();
                byte[] bytes = part.getBytes(StandardCharsets.US_ASCII);
                out.writeInt(bytes.length);
                out.write(bytes);
                if ("end".equals(part)) break;
            }
            out.flush();
            client.setSoTimeout(WAIT);
            if (in.readByte() != 1) throw new IOException();
            state = "done";
        }
    }

    void receive(String qr) throws Exception {
        receive(qr, ip -> SocketFactory.getDefault());
    }

    interface Route { SocketFactory select(InetAddress ip); }

    void receive(String qr, Route route) throws Exception {
        String[] parts = qr.split("\\|", -1);
        if (parts.length != 6 || !"sgchat1".equals(parts[0]) ||
                !parts[1].matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}") || !parts[2].matches("[0-9]{1,5}") ||
                !parts[3].matches("[\\w-]{43}") || !parts[4].matches("[\\w-]{32}") ||
                !parts[5].matches("all|api")) throw new IOException();
        InetAddress ip = InetAddress.getByName(parts[1]);
        if (!ip.isSiteLocalAddress() || !parts[1].equals(ip.getHostAddress())) throw new IOException();
        int port = Integer.parseInt(parts[2]);
        try (Socket raw = route.select(ip).createSocket()) {
            socket = raw;
            if (stopped) throw new IOException();
            raw.connect(new InetSocketAddress(ip, port), 12000);
            raw.setSoTimeout(12000);
            try (SSLSocket peer = (SSLSocket)pinned(parts[3]).getSocketFactory()
                    .createSocket(raw, ip.getHostAddress(), port, true)) {
                receiveFrames(peer, parts);
            }
        }
    }

    private void receiveFrames(SSLSocket peer, String[] parts) throws Exception {
            if (stopped) throw new IOException();
            peer.setSoTimeout(12000);
            peer.startHandshake();
            DataInputStream in = new DataInputStream(peer.getInputStream());
            DataOutputStream out = new DataOutputStream(peer.getOutputStream());
            out.write(Base64.getUrlDecoder().decode(parts[4]));
            out.flush();
            String code = in.readUTF();
            if (!code.matches("[0-9]{6}") || in.readBoolean() != "api".equals(parts[5])) throw new IOException();
            state = "wait:" + code;
            peer.setSoTimeout(WAIT);
            if (in.readByte() != 1) throw new IOException();
            state = "receiving";
            while (!stopped) {
                int length = in.readInt();
                if (length <= 0 || length > LIMIT) throw new IOException();
                byte[] bytes = new byte[length];
                in.readFully(bytes);
                String part = new String(bytes, StandardCharsets.US_ASCII);
                if (!frames.offer(part, WAIT, TimeUnit.MILLISECONDS)) throw new IOException();
                if ("end".equals(part)) break;
            }
            if (!committed.await(WAIT, TimeUnit.MILLISECONDS) || stopped) throw new IOException();
            out.writeByte(1);
            out.flush();
            state = "done";
    }

    void finish() {
        if (!"done".equals(state) && !state.startsWith("failed:")) state = "failed";
        closeQuietly(server);
        closeQuietly(socket);
        frames.clear();
    }

    private static void closeQuietly(Closeable item) {
        try { if (item != null) item.close(); } catch (IOException ignored) {}
    }

    @Override public void close() {
        stopped = true;
        consent.countDown();
        committed.countDown();
        closeQuietly(server);
        closeQuietly(socket);
        frames.clear();
    }
}
