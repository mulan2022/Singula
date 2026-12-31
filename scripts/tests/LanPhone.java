import java.io.*;
import java.net.*;
import java.util.Base64;
import local.deepseek.chat.LanTransport;

// Host-side stand-in for Android's Network.bindSocket and WebView event bridge.
public final class LanPhone {
    public static void main(String[] args) throws Exception {
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in, "UTF-8"));
        String token = input.readLine();
        Inet4Address ip = (Inet4Address)InetAddress.getByName(args[0]);
        LanTransport.Network network = new LanTransport.Network() {
            public Inet4Address address() { return ip; }
            public int prefix() { return Integer.parseInt(args[1]); }
            public void bind(DatagramSocket socket) {}
            public void bind(Socket socket) throws IOException { socket.bind(new InetSocketAddress(ip, 0)); }
        };
        LanTransport link = new LanTransport();
        Thread writer = new Thread(() -> {
            try {
                String line;
                while ((line = input.readLine()) != null) {
                    if (!link.send(line.startsWith("binary "), Base64.getDecoder().decode(line.substring(line.indexOf(' ') + 1)))) break;
                }
            } catch (IOException stopped) { /* Closed by the browser. */ }
            finally { link.close(); }
        });
        writer.setDaemon(true);
        writer.start();
        link.run(network, token, Integer.parseInt(args[2]), new LanTransport.Listener() {
            public void open() { System.out.println("open"); }
            public void receive(boolean binary, byte[] frame) {
                System.out.println((binary ? "binary " : "text ") + Base64.getEncoder().encodeToString(frame));
            }
            public void closed() { System.out.println("close"); }
        });
    }
}
