package local.deepseek.chat;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import org.json.JSONObject;

import java.util.ArrayList;

/** One explicitly-connected loopback Gateway WebSocket. Reconnection is controlled by the caller. */
final class GatewayWsClient {
    interface Listener {
        void onOpen();
        void onMessage(String message);
        void onClose(String message);
        void onError(String message);
    }

    private final Listener listener;
    private final OkHttpClient http = new OkHttpClient();
    private final Object lock = new Object();
    private final ArrayList<String> pending = new ArrayList<>();
    private WebSocket client;
    private String token;
    private long generation;
    private boolean open;

    GatewayWsClient(Listener listener) {
        if (listener == null) throw new IllegalArgumentException("Listener is required");
        this.listener = listener;
    }

    void connect(int port, String token) {
        if (port < 1 || port > 65535) {
            listener.onError("Invalid gateway port");
            return;
        }
        final String secret = token == null ? "" : token;
        final long id;
        final WebSocket old;
        final WebSocket opened;
        synchronized (lock) {
            id = ++generation;
            this.token = secret;
            old = client;
            open = false;
            pending.clear();
            Request request = new Request.Builder()
                .url("ws://127.0.0.1:" + port + "/gateway")
                .build();
            opened = http.newWebSocket(request, new WebSocketListener() {
                @Override
                public void onOpen(WebSocket webSocket, Response response) {
                    if (!current(id, webSocket)) return;
                    try {
                        JSONObject hello = new JSONObject();
                        hello.put("type", "hello");
                        hello.put("token", secret);
                        webSocket.send(hello.toString());
                        synchronized (lock) {
                            if (id != generation || client != webSocket) return;
                            open = true;
                        }
                        flush(webSocket);
                    } catch (Exception failure) {
                        emitError(id, webSocket, failure);
                        return;
                    }
                    listener.onOpen();
                }

                @Override
                public void onMessage(WebSocket webSocket, String text) {
                    if (current(id, webSocket)) listener.onMessage(text);
                }

                @Override
                public void onMessage(WebSocket webSocket, ByteString bytes) {
                    if (current(id, webSocket)) listener.onMessage(bytes.utf8());
                }

                @Override
                public void onClosing(WebSocket webSocket, int code, String reason) {
                    if (current(id, webSocket)) listener.onClose(sanitize(reason));
                }

                @Override
                public void onClosed(WebSocket webSocket, int code, String reason) {
                    if (current(id, webSocket)) listener.onClose(sanitize(reason));
                }

                @Override
                public void onFailure(WebSocket webSocket, Throwable failure, Response response) {
                    emitError(id, webSocket, failure);
                }
            });
            client = opened;
        }
        if (old != null) old.close(1000, null);
    }

    boolean send(String json) {
        WebSocket current;
        synchronized (lock) {
            current = client;
            if (json == null || current == null) return false;
            if (!open) {
                if (pending.size() >= 64) return false;
                pending.add(json);
                return true;
            }
        }
        try {
            return current.send(json);
        } catch (Exception ignored) {
            return false;
        }
    }

    private void flush(WebSocket current) {
        ArrayList<String> queued;
        synchronized (lock) {
            queued = new ArrayList<>(pending);
            pending.clear();
        }
        for (String json : queued) {
            try {
                current.send(json);
            } catch (Exception ignored) {
                return;
            }
        }
    }

    void close() {
        WebSocket old;
        synchronized (lock) {
            generation++;
            old = client;
            client = null;
            token = null;
            open = false;
            pending.clear();
        }
        if (old != null) old.close(1000, null);
    }

    private boolean current(long id, WebSocket expected) {
        synchronized (lock) { return id == generation && client == expected; }
    }

    private void emitError(long id, WebSocket expected, Throwable failure) {
        if (!current(id, expected)) return;
        listener.onError(sanitize(failure == null ? null : failure.getMessage()));
    }

    private String sanitize(String message) {
        if (message == null) return null;
        String sanitized = message;
        synchronized (lock) {
            if (token != null && !token.isEmpty()) sanitized = sanitized.replace(token, "[redacted]");
        }
        sanitized = sanitized.trim();
        if (sanitized.length() > 240) sanitized = sanitized.substring(0, 240);
        return sanitized;
    }
}
