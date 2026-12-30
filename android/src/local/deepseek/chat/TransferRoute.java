package local.deepseek.chat;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.Collections;

/** A tethering interface can coexist with the upstream Wi-Fi network. It is
 * generally not returned as an Internet network by ConnectivityManager. */
final class TransferRoute {
    private TransferRoute() {}

    static int rank(String name, InetAddress ip, InetAddress upstream) {
        if (!(ip instanceof Inet4Address) || !ip.isSiteLocalAddress() || ip.equals(upstream)) return 0;
        if (name.matches("(ap|softap|swlan|wlan_ap|wlanap|bridge|br)[0-9_-]*")) return 4;
        if (name.startsWith("p2p") || name.startsWith("wi-fi_direct")) return 3;
        if (name.matches("wlan[0-9]+")) return 2;
        return 0;
    }

    static InetAddress hotspot(InetAddress upstream) throws SocketException {
        InetAddress best = null;
        int priority = 0;
        for (NetworkInterface iface : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            for (InetAddress ip : Collections.list(iface.getInetAddresses())) {
                int score = rank(iface.getName(), ip, upstream);
                if (score > priority) {
                    best = ip;
                    priority = score;
                }
            }
        }
        return best;
    }
}
