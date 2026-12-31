package local.deepseek.chat;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.atomic.AtomicInteger;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Wi-Fi transport only. The web client authenticates the pinned Gateway key
 * and encrypts application data before it reaches this class. */
public final class LanTransport implements Closeable {
    public interface Network {
        Inet4Address address();
        int prefix();
        void bind(DatagramSocket socket) throws IOException;
        void bind(Socket socket) throws IOException;
    }
    public interface Listener {
        void open();
        void receive(boolean binary, byte[] bytes);
        void closed();
    }
    private static final int MAX = 512 * 1024;
    private final ArrayBlockingQueue<byte[]> pending = new ArrayBlockingQueue<>(1024);
    private final AtomicInteger buffered = new AtomicInteger();
    private final Socket tcp = new Socket();
    private volatile DatagramSocket udp;
    private volatile boolean closed;
    private volatile Thread writer;

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder();
        String digits = "0123456789abcdef";
        for (byte b : bytes) out.append(digits.charAt((b & 255) >> 4)).append(digits.charAt(b & 15));
        return out.toString();
    }

    private static String tag(String token, String text) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(token.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        return hex(mac.doFinal(text.getBytes(StandardCharsets.UTF_8)));
    }

    private static int number(InetAddress address) {
        int n = 0;
        for (byte b : address.getAddress()) n = (n << 8) | (b & 255);
        return n;
    }

    private InetSocketAddress find(Network net, String token, int port) throws Exception {
        int prefix = net.prefix();
        Inet4Address local = net.address();
        if (prefix < 8 || prefix > 30 || !local.isSiteLocalAddress()) throw new IOException();
        int mask = -1 << (32 - prefix);
        int b = number(local) | ~mask;
        InetAddress broadcast = InetAddress.getByAddress(new byte[] {
            (byte)(b >>> 24), (byte)(b >>> 16), (byte)(b >>> 8), (byte)b });
        SecureRandom random = new SecureRandom();
        try (DatagramSocket socket = new DatagramSocket(null)) {
            udp = socket;
            net.bind(socket);
            socket.bind(new InetSocketAddress(local, 0));
            socket.setBroadcast(true);
            for (int attempt = 0; attempt < 2 && !closed; attempt++) {
                byte[] bytes = new byte[16];
                random.nextBytes(bytes);
                String nonce = hex(bytes);
                String query = "SGL1 " + nonce;
                byte[] message = (query + " " + tag(token, query)).getBytes(StandardCharsets.UTF_8);
                socket.send(new DatagramPacket(message, message.length, broadcast, port));
                long until = System.nanoTime() + 350_000_000L;
                while (System.nanoTime() < until) {
                    socket.setSoTimeout((int)Math.max(1, (until - System.nanoTime()) / 1_000_000L));
                    DatagramPacket response = new DatagramPacket(new byte[192], 192);
                    try { socket.receive(response); } catch (SocketTimeoutException timeout) { break; }
                    InetAddress from = response.getAddress();
                    if (response.getPort() != port || !(from instanceof Inet4Address) || !from.isSiteLocalAddress()
                            || ((number(from) ^ number(local)) & mask) != 0) continue;
                    String reply = new String(response.getData(), 0, response.getLength(), StandardCharsets.UTF_8);
                    String head = "SGL1-OK " + nonce + " " + from.getHostAddress() + " ";
                    if (!reply.startsWith(head)) continue;
                    int split = reply.lastIndexOf(' ');
                    if (split < head.length() || split > head.length() + 5) continue;
                    String expected = tag(token, reply.substring(0, split));
                    if (!MessageDigest.isEqual(expected.getBytes(StandardCharsets.UTF_8),
                            reply.substring(split + 1).getBytes(StandardCharsets.UTF_8))) continue;
                    int target = Integer.parseInt(reply.substring(head.length(), split));
                    if (target >= 1024 && target <= 65535) return new InetSocketAddress(from, target);
                }
            }
        }
        throw new SocketTimeoutException();
    }

    public void run(Network net, String token, int port, Listener listener) {
        try {
            InetSocketAddress peer = find(net, token, port);
            if (closed) return;
            net.bind(tcp);
            tcp.connect(peer, 1000);
            tcp.setTcpNoDelay(true);
            tcp.setSoTimeout(70_000);
            DataInputStream in = new DataInputStream(new BufferedInputStream(tcp.getInputStream()));
            DataOutputStream out = new DataOutputStream(tcp.getOutputStream());
            writer = new Thread(() -> {
                try {
                    while (!closed) {
                        byte[] frame = pending.take();
                        int length = frame.length - 1;
                        out.writeInt(frame[0] == 1 ? -length : length);
                        out.write(frame, 1, length);
                        buffered.addAndGet(-length);
                    }
                } catch (IOException | InterruptedException failed) { close(); }
            }, "Singula-LAN-write");
            writer.start();
            listener.open();
            while (!closed) {
                int n = in.readInt();
                if (n == 0) {
                    if (!pending.offer(new byte[1])) break;
                    continue;
                }
                if (n < -MAX || n > MAX) break;
                byte[] data = new byte[Math.abs(n)];
                in.readFully(data);
                listener.receive(n < 0, data);
            }
        } catch (Exception unavailable) {
            // Missing Wi-Fi, isolated access point or closed peer. JS owns retry.
        } finally {
            close();
            listener.closed();
        }
    }

    public boolean send(boolean binary, byte[] data) {
        if (closed || data.length == 0 || data.length > MAX) return false;
        byte[] frame = new byte[data.length + 1];
        frame[0] = (byte)(binary ? 1 : 0);
        System.arraycopy(data, 0, frame, 1, data.length);
        if (buffered.addAndGet(data.length) <= 8 * 1024 * 1024 && pending.offer(frame)) return true;
        close();
        return false;
    }
    public int buffered() { return buffered.get(); }
    @Override public void close() {
        closed = true;
        if (udp != null) udp.close();
        try { tcp.close(); } catch (IOException ignored) {}
        if (writer != null) writer.interrupt();
    }
}
