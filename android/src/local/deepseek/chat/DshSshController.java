package local.deepseek.chat;

import android.content.Context;
import android.util.Base64;

import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.HostKey;
import com.jcraft.jsch.HostKeyRepository;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.JSchException;
import com.jcraft.jsch.Session;
import com.jcraft.jsch.UIKeyboardInteractive;
import com.jcraft.jsch.UserInfo;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;

/** Owns one SSH session, its dsh bootstrap, and the loopback port forward. */
public final class DshSshController {
    public interface Listener { void onState(String json); }

    private static final int NONE = 0, UNKNOWN = 1, MISMATCH = 2;
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor(new Threads("dsh-ssh"));
    private final ExecutorService closer = Executors.newSingleThreadExecutor(new Threads("dsh-ssh-close"));
    private final CodeSecrets secrets;
    private final Listener listener;

    private long generation;
    private Session session;
    private SshConfig config;
    private String offeredFingerprint;
    private int hostKeyProblem = NONE;
    private DshRemoteBootstrap.Endpoint endpoint;
    private int localPort;
    private int reconnectAttempt;
    private boolean ready;

    public DshSshController(Context context, Listener listener) {
        if (context == null || listener == null) throw new IllegalArgumentException("Context and listener are required");
        secrets = new CodeSecrets(context);
        this.listener = listener;
    }

    public void saveRelayPairing(String pairing) {
        secrets.put("relay.paseo.sh", 0, "singula", "pairing", pairing);
    }

    public String savedRelayPairing() {
        String pairing = secrets.get("relay.paseo.sh", 0, "singula", "pairing");
        return pairing == null ? "" : pairing;
    }

    public void connect(final String configJson) {
        final long id;
        final Session old;
        synchronized (this) {
            id = ++generation;
            old = session;
            session = null;
            config = null;
            offeredFingerprint = null;
            hostKeyProblem = NONE;
            endpoint = null;
            localPort = 0;
            reconnectAttempt = 0;
            ready = false;
        }
        closeAsync(old);
        worker.execute(new Runnable() {
            @Override public void run() {
                final SshConfig resolved;
                try {
                    SshConfig parsed = SshConfig.parse(configJson);
                    resolved = resolveSecrets(parsed);
                    resolved.validateResolved();
                    persistSecrets(resolved);
                } catch (Exception failure) {
                    emit(id, "failed", safeSetupMessage(failure), null, null);
                    return;
                }
                synchronized (DshSshController.this) {
                    if (id != generation) return;
                    config = resolved;
                }
                emit(id, "connecting", "Opening SSH connection", null, null);
                open(id, false);
            }
        });
    }

    public void disconnect() {
        final long id;
        final Session old;
        synchronized (this) {
            id = ++generation;
            old = session;
            session = null;
            config = null;
            offeredFingerprint = null;
            hostKeyProblem = NONE;
            endpoint = null;
            localPort = 0;
            reconnectAttempt = 0;
            ready = false;
        }
        closer.execute(new Runnable() {
            @Override public void run() {
                close(old);
                emit(id, "idle", "Disconnected", null, null);
            }
        });
    }

    public void trustHostKey() {
        worker.execute(new Runnable() {
            @Override public void run() {
                final long id;
                final SshConfig current;
                final String fingerprint;
                synchronized (DshSshController.this) {
                    if (hostKeyProblem != UNKNOWN || config == null || offeredFingerprint == null) return;
                    id = generation;
                    current = config;
                    fingerprint = offeredFingerprint;
                }
                try {
                    secrets.putHostKey(current.host, current.port, current.username, fingerprint);
                } catch (Exception failure) {
                    emit(id, "failed", safeSetupMessage(failure), null, null);
                    return;
                }
                emit(id, "connecting", "Opening SSH connection", null, null);
                open(id, false);
            }
        });
    }

    private void open(final long id, final boolean reconnecting) {
        SshConfig current;
        synchronized (this) {
            if (id != generation || config == null) return;
            current = config;
            offeredFingerprint = null;
            hostKeyProblem = NONE;
            ready = false;
        }
        PinningRepository repository;
        Session opened = null;
        try {
            repository = new PinningRepository(id, current,
                secrets.getHostKey(current.host, current.port, current.username));
            JSch jsch = new JSch();
            if (current.auth.equals("key")) {
                byte[] key = current.privateKey.getBytes(StandardCharsets.UTF_8);
                byte[] passphrase = current.passphrase.isEmpty() ? null
                    : current.passphrase.getBytes(StandardCharsets.UTF_8);
                try {
                    jsch.addIdentity("Singula", key, null, passphrase);
                } finally {
                    Arrays.fill(key, (byte) 0);
                    if (passphrase != null) Arrays.fill(passphrase, (byte) 0);
                }
            }
            opened = jsch.getSession(current.username, current.host, current.port);
            if (current.auth.equals("password")) opened.setPassword(current.password);
            opened.setHostKeyRepository(repository);
            opened.setUserInfo(new SshUserInfo(current));
            opened.setConfig("StrictHostKeyChecking", "ask");
            opened.setConfig("PreferredAuthentications", current.auth.equals("key")
                ? "publickey" : "password,keyboard-interactive");
            opened.setTimeout(15_000);
            synchronized (this) {
                if (id != generation) { close(opened); return; }
                session = opened;
            }
            opened.connect(15_000);
            opened.setServerAliveInterval(15_000);
            opened.setServerAliveCountMax(3);
            if (!current(id)) return;
            emit(id, "startingDsh", "Starting or attaching to dsh web", null, null);
            DshRemoteBootstrap.Endpoint launched = DshRemoteBootstrap.bootstrap(current,
                new SessionCommandRunner(opened));
            int requestedLocal;
            synchronized (this) { requestedLocal = reconnecting ? localPort : 0; }
            int forwarded = opened.setPortForwardingL("127.0.0.1", requestedLocal,
                "127.0.0.1", launched.remotePort);
            final boolean endpointChanged;
            synchronized (this) {
                if (id != generation) { close(opened); return; }
                endpointChanged = !launched.sameRemote(endpoint);
                endpoint = launched;
                localPort = forwarded;
                reconnectAttempt = 0;
                ready = true;
            }
            String url = DshRemoteBootstrap.buildReadyUrl(forwarded, launched.token);
            emit(id, "ready", "DSH is ready", (!reconnecting || endpointChanged) ? url : null, null);
            scheduleMonitor(id);
        } catch (Exception failure) {
            close(opened);
            synchronized (this) {
                if (id == generation && session == opened) session = null;
            }
            if (!current(id)) return;
            int problem;
            String fingerprint;
            synchronized (this) {
                problem = hostKeyProblem;
                fingerprint = offeredFingerprint;
            }
            if (problem == UNKNOWN) {
                emit(id, "verifyingHostKey", "SSH host key requires trust", null, fingerprint);
            } else if (problem == MISMATCH) {
                emit(id, "failed", "SSH host key does not match the pinned key", null, fingerprint);
            } else if (reconnecting) {
                scheduleReconnect(id);
            } else {
                emit(id, "failed", safeConnectionMessage(failure), null, null);
            }
        }
    }

    private void scheduleMonitor(final long id) {
        worker.schedule(new Runnable() {
            @Override public void run() {
                Session current;
                synchronized (DshSshController.this) {
                    if (id != generation || !ready) return;
                    current = session;
                }
                if (current == null || !current.isConnected()) {
                    synchronized (DshSshController.this) {
                        if (id != generation || !ready) return;
                        ready = false;
                        session = null;
                    }
                    closeAsync(current);
                    scheduleReconnect(id);
                } else {
                    scheduleMonitor(id);
                }
            }
        }, 1, TimeUnit.SECONDS);
    }

    private void scheduleReconnect(final long id) {
        final int attempt;
        final long delay;
        synchronized (this) {
            if (id != generation || config == null) return;
            ready = false;
            reconnectAttempt++;
            attempt = reconnectAttempt;
            delay = attempt < 6 ? 1L << (attempt - 1) : 30L;
        }
        emit(id, "reconnecting", "Reconnecting to SSH (attempt " + attempt + ")", null, null);
        worker.schedule(new Runnable() {
            @Override public void run() { open(id, true); }
        }, delay, TimeUnit.SECONDS);
    }

    private SshConfig resolveSecrets(SshConfig input) {
        String password = blank(input.password) ? secrets.get(input.host, input.port, input.username, "password") : input.password;
        String key = blank(input.privateKey) ? secrets.get(input.host, input.port, input.username, "privateKey") : input.privateKey;
        String passphrase = blank(input.passphrase) ? secrets.get(input.host, input.port, input.username, "passphrase") : input.passphrase;
        String token = blank(input.token) ? secrets.get(input.host, input.port, input.username, "token") : input.token;
        return input.withSecrets(password, key, passphrase, token);
    }

    private void persistSecrets(SshConfig input) {
        if (!input.remember) return;
        secrets.put(input.host, input.port, input.username, "password", input.password);
        secrets.put(input.host, input.port, input.username, "privateKey", input.privateKey);
        secrets.put(input.host, input.port, input.username, "passphrase", input.passphrase);
        secrets.put(input.host, input.port, input.username, "token", input.token);
    }

    private boolean current(long id) { synchronized (this) { return id == generation; } }

    private void emit(long id, String status, String message, String url, String fingerprint) {
        final int forwarded;
        synchronized (this) {
            if (id != generation) return;
            forwarded = localPort;
        }
        try {
            JSONObject json = new JSONObject();
            json.put("status", status);
            if (message != null) json.put("message", message);
            if (fingerprint != null) json.put("fingerprint", fingerprint);
            if (url != null) json.put("url", url);
            if ("ready".equals(status)) json.put("localPort", forwarded);
            listener.onState(json.toString());
        } catch (Exception ignored) {
            // A UI callback must not terminate the connection worker.
        }
    }

    private static String safeSetupMessage(Exception failure) {
        if (failure instanceof IllegalArgumentException || failure instanceof IllegalStateException) {
            String message = failure.getMessage();
            if (message != null && message.length() <= 120) return message;
        }
        return "Invalid SSH configuration";
    }

    private static String safeConnectionMessage(Exception failure) {
        if (failure instanceof DshRemoteBootstrap.BootstrapException
                || failure instanceof IllegalStateException) {
            return failure.getMessage();
        }
        if (failure instanceof JSchException) {
            String message = failure.getMessage();
            if (message != null && message.toLowerCase(Locale.ROOT).contains("auth")) {
                return "SSH authentication failed";
            }
        }
        return "SSH connection failed";
    }

    private static String fingerprint(byte[] key) {
        try {
            return "SHA256:" + Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(key),
                Base64.NO_PADDING | Base64.NO_WRAP);
        } catch (Exception impossible) {
            return "SHA256:unavailable";
        }
    }

    private static boolean blank(String value) { return value == null || value.trim().isEmpty(); }
    private static void close(Session session) { if (session != null) session.disconnect(); }
    private void closeAsync(final Session session) {
        if (session == null) return;
        closer.execute(new Runnable() { @Override public void run() { close(session); } });
    }

    private final class PinningRepository implements HostKeyRepository {
        private final long id;
        private final SshConfig config;
        private final String pinned;

        PinningRepository(long id, SshConfig config, String pinned) {
            this.id = id;
            this.config = config;
            this.pinned = pinned;
        }

        @Override public int check(String host, byte[] key) {
            String offered = fingerprint(key);
            synchronized (DshSshController.this) {
                if (id != generation || config != DshSshController.this.config) return CHANGED;
                offeredFingerprint = offered;
                if (pinned == null || pinned.isEmpty()) {
                    hostKeyProblem = UNKNOWN;
                    return NOT_INCLUDED;
                }
                if (pinned.equals(offered)) {
                    hostKeyProblem = NONE;
                    return OK;
                }
                hostKeyProblem = MISMATCH;
                return CHANGED;
            }
        }
        @Override public void add(HostKey hostkey, UserInfo ui) {}
        @Override public void remove(String host, String type) {}
        @Override public void remove(String host, String type, byte[] key) {}
        @Override public String getKnownHostsRepositoryID() { return "Singula encrypted host-key pins"; }
        @Override public HostKey[] getHostKey() { return new HostKey[0]; }
        @Override public HostKey[] getHostKey(String host, String type) { return new HostKey[0]; }
    }

    private static final class SshUserInfo implements UserInfo, UIKeyboardInteractive {
        private final SshConfig config;
        SshUserInfo(SshConfig config) { this.config = config; }
        @Override public String getPassphrase() { return null; }
        @Override public String getPassword() { return config.auth.equals("password") ? config.password : null; }
        @Override public boolean promptPassword(String message) { return config.auth.equals("password"); }
        @Override public boolean promptPassphrase(String message) { return false; }
        @Override public boolean promptYesNo(String message) { return false; }
        @Override public void showMessage(String message) {}
        @Override public String[] promptKeyboardInteractive(String destination, String name,
                String instruction, String[] prompt, boolean[] echo) {
            if (!config.auth.equals("password") || config.password.isEmpty()) return null;
            String[] answers = new String[prompt.length];
            Arrays.fill(answers, config.password);
            return answers;
        }
    }

    private static final class SessionCommandRunner implements DshRemoteBootstrap.CommandRunner {
        private final Session session;
        SessionCommandRunner(Session session) { this.session = session; }

        @Override public DshRemoteBootstrap.CommandResult run(String script, long timeoutMillis) throws Exception {
            ChannelExec channel = (ChannelExec) session.openChannel("exec");
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            ByteArrayOutputStream errors = new ByteArrayOutputStream();
            long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMillis);
            try {
                channel.setCommand(script);
                InputStream input = channel.getInputStream();
                InputStream error = channel.getErrStream();
                channel.connect(15_000);
                boolean timedOut = false;
                while (true) {
                    drain(input, output);
                    drain(error, errors);
                    if (channel.isClosed()) {
                        drain(input, output);
                        drain(error, errors);
                        break;
                    }
                    if (System.nanoTime() >= deadline) { timedOut = true; break; }
                    Thread.sleep(50);
                }
                if (timedOut) return new DshRemoteBootstrap.CommandResult(124,
                    new String(output.toByteArray(), StandardCharsets.UTF_8));
                return new DshRemoteBootstrap.CommandResult(channel.getExitStatus(),
                    new String(output.toByteArray(), StandardCharsets.UTF_8));
            } finally {
                channel.disconnect();
            }
        }

        private static void drain(InputStream input, ByteArrayOutputStream output) throws Exception {
            byte[] buffer = new byte[4096];
            while (input.available() > 0) {
                int read = input.read(buffer, 0, Math.min(buffer.length, input.available()));
                if (read < 0) return;
                if (output.size() < 1_000_000) {
                    output.write(buffer, 0, Math.min(read, 1_000_000 - output.size()));
                }
            }
        }
    }

    private static final class Threads implements ThreadFactory {
        private final String name;
        Threads(String name) { this.name = name; }
        @Override public Thread newThread(Runnable runnable) {
            Thread thread = new Thread(runnable, name);
            thread.setDaemon(true);
            return thread;
        }
    }
}
