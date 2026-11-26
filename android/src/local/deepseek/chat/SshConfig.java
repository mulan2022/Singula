package local.deepseek.chat;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Validated, immutable SSH settings. Secret values are never included in validation errors. */
public final class SshConfig {
    public static final String DEFAULT_COMMAND = "dsh web --host 127.0.0.1 --port 0 --no-open";

    public final String backend;
    public final String host;
    public final int port;
    public final String username;
    public final String auth;
    public final String password;
    public final String privateKey;
    public final String passphrase;
    public final String mode;
    public final String command;
    public final int remotePort;
    public final String token;
    public final boolean remember;

    private SshConfig(String backend, String host, int port, String username, String auth, String password,
            String privateKey, String passphrase, String mode, String command, int remotePort,
            String token, boolean remember) {
        this.backend = backend;
        this.host = host;
        this.port = port;
        this.username = username;
        this.auth = auth;
        this.password = password;
        this.privateKey = privateKey;
        this.passphrase = passphrase;
        this.mode = mode;
        this.command = command;
        this.remotePort = remotePort;
        this.token = token;
        this.remember = remember;
    }

    public static SshConfig parse(String json) {
        if (json == null || json.length() > 1_000_000) throw new IllegalArgumentException("Invalid config JSON");
        final Object parsed;
        try {
            parsed = new Json(json).parse();
        } catch (RuntimeException invalid) {
            throw new IllegalArgumentException("Invalid config JSON");
        }
        if (!(parsed instanceof Map)) throw new IllegalArgumentException("Config must be a JSON object");
        Map<?, ?> values = (Map<?, ?>) parsed;
        String host = string(values, "host").trim();
        String username = string(values, "username").trim();
        String auth = string(values, "auth").trim().toLowerCase(Locale.ROOT);
        String mode = string(values, "mode").trim().toLowerCase(Locale.ROOT);
        String backend = string(values, "backend").trim().toLowerCase(Locale.ROOT);
        if (backend.isEmpty()) backend = "dsh";
        if (!backend.equals("dsh") && !backend.equals("gateway")) {
            throw new IllegalArgumentException("Code backend must be dsh or gateway");
        }
        String command = string(values, "command");
        if (host.isEmpty()) throw new IllegalArgumentException("SSH host is required");
        if (username.isEmpty()) throw new IllegalArgumentException("SSH username is required");
        if (hasControl(host) || hasWhitespace(host)) throw new IllegalArgumentException("SSH host is invalid");
        if (hasControl(username)) throw new IllegalArgumentException("SSH username is invalid");
        if (!auth.equals("password") && !auth.equals("key")) {
            throw new IllegalArgumentException("SSH auth must be password or key");
        }
        if (!mode.equals("managed") && !mode.equals("attach")) {
            throw new IllegalArgumentException("DSH mode must be managed or attach");
        }
        int port = integer(values, "port", 22);
        int remotePort = integer(values, "remotePort", 3080);
        if (port < 1 || port > 65535) throw new IllegalArgumentException("SSH port is invalid");
        if (remotePort < 1 || remotePort > 65535) throw new IllegalArgumentException("Remote port is invalid");
        boolean remember = bool(values, "remember", true);
        return new SshConfig(backend, host, port, username, auth, string(values, "password"),
            string(values, "privateKey"), string(values, "passphrase"), mode,
            command.trim().isEmpty() ? DEFAULT_COMMAND : command, remotePort,
            string(values, "token"), remember);
    }

    SshConfig withSecrets(String password, String privateKey, String passphrase, String token) {
        return new SshConfig(backend, host, port, username, auth, value(password), value(privateKey),
            value(passphrase), mode, command, remotePort, value(token), remember);
    }

    void validateResolved() {
        if (auth.equals("password") && password.isEmpty()) {
            throw new IllegalArgumentException("SSH password is required");
        }
        if (auth.equals("key") && privateKey.trim().isEmpty()) {
            throw new IllegalArgumentException("SSH private key is required");
        }
        if (mode.equals("attach") && backend.equals("dsh") && token.isEmpty()) {
            throw new IllegalArgumentException("DSH token is required in attach mode");
        }
    }

    private static String value(String value) { return value == null ? "" : value; }
    private static boolean hasControl(String value) {
        for (int i = 0; i < value.length(); i++) if (Character.isISOControl(value.charAt(i))) return true;
        return false;
    }
    private static boolean hasWhitespace(String value) {
        for (int i = 0; i < value.length(); i++) if (Character.isWhitespace(value.charAt(i))) return true;
        return false;
    }

    private static String string(Map<?, ?> values, String key) {
        Object value = values.get(key);
        if (value == null) return "";
        if (!(value instanceof String)) throw new IllegalArgumentException(key + " must be a string");
        return (String) value;
    }

    private static int integer(Map<?, ?> values, String key, int fallback) {
        Object value = values.get(key);
        if (value == null) return fallback;
        if (!(value instanceof Long)) throw new IllegalArgumentException(key + " must be an integer");
        long number = (Long) value;
        if (number < Integer.MIN_VALUE || number > Integer.MAX_VALUE) {
            throw new IllegalArgumentException(key + " is invalid");
        }
        return (int) number;
    }

    private static boolean bool(Map<?, ?> values, String key, boolean fallback) {
        Object value = values.get(key);
        if (value == null) return fallback;
        if (!(value instanceof Boolean)) throw new IllegalArgumentException(key + " must be a boolean");
        return (Boolean) value;
    }

    /** Small strict JSON reader kept here so configuration tests need neither Android nor a JSON library. */
    private static final class Json {
        private final String text;
        private int at;

        Json(String text) { this.text = text; }

        Object parse() {
            space();
            Object value = value(0);
            space();
            if (at != text.length()) throw invalid();
            return value;
        }

        private Object value(int depth) {
            if (depth > 32 || at >= text.length()) throw invalid();
            char c = text.charAt(at);
            if (c == '{') return object(depth + 1);
            if (c == '[') return array(depth + 1);
            if (c == '"') return string();
            if (c == 't') { literal("true"); return Boolean.TRUE; }
            if (c == 'f') { literal("false"); return Boolean.FALSE; }
            if (c == 'n') { literal("null"); return null; }
            if (c == '-' || (c >= '0' && c <= '9')) return number();
            throw invalid();
        }

        private Map<String, Object> object(int depth) {
            Map<String, Object> result = new LinkedHashMap<>();
            at++;
            space();
            if (take('}')) return result;
            while (true) {
                if (at >= text.length() || text.charAt(at) != '"') throw invalid();
                String key = string();
                space();
                require(':');
                space();
                Object value = value(depth);
                if (result.containsKey(key)) throw invalid();
                result.put(key, value);
                space();
                if (take('}')) return result;
                require(',');
                space();
            }
        }

        private List<Object> array(int depth) {
            List<Object> result = new ArrayList<>();
            at++;
            space();
            if (take(']')) return result;
            while (true) {
                result.add(value(depth));
                space();
                if (take(']')) return result;
                require(',');
                space();
            }
        }

        private String string() {
            require('"');
            StringBuilder result = new StringBuilder();
            while (at < text.length()) {
                char c = text.charAt(at++);
                if (c == '"') return result.toString();
                if (c == '\\') {
                    if (at >= text.length()) throw invalid();
                    char escaped = text.charAt(at++);
                    switch (escaped) {
                        case '"': case '\\': case '/': result.append(escaped); break;
                        case 'b': result.append('\b'); break;
                        case 'f': result.append('\f'); break;
                        case 'n': result.append('\n'); break;
                        case 'r': result.append('\r'); break;
                        case 't': result.append('\t'); break;
                        case 'u':
                            if (at + 4 > text.length()) throw invalid();
                            int code = 0;
                            for (int i = 0; i < 4; i++) {
                                int digit = Character.digit(text.charAt(at++), 16);
                                if (digit < 0) throw invalid();
                                code = code * 16 + digit;
                            }
                            result.append((char) code);
                            break;
                        default: throw invalid();
                    }
                } else {
                    if (c < 0x20) throw invalid();
                    result.append(c);
                }
            }
            throw invalid();
        }

        private Number number() {
            int start = at;
            if (take('-') && at >= text.length()) throw invalid();
            if (take('0')) {
                if (at < text.length() && Character.isDigit(text.charAt(at))) throw invalid();
            } else {
                digits();
            }
            boolean integral = true;
            if (take('.')) { integral = false; digits(); }
            if (at < text.length() && (text.charAt(at) == 'e' || text.charAt(at) == 'E')) {
                integral = false;
                at++;
                if (at < text.length() && (text.charAt(at) == '+' || text.charAt(at) == '-')) at++;
                digits();
            }
            String number = text.substring(start, at);
            try {
                if (integral) return Long.valueOf(number);
                return Double.valueOf(number);
            } catch (NumberFormatException invalidNumber) {
                throw invalid();
            }
        }

        private void digits() {
            int start = at;
            while (at < text.length() && Character.isDigit(text.charAt(at))) at++;
            if (start == at) throw invalid();
        }

        private void literal(String expected) {
            if (!text.regionMatches(at, expected, 0, expected.length())) throw invalid();
            at += expected.length();
        }
        private void space() {
            while (at < text.length()) {
                char c = text.charAt(at);
                if (c != ' ' && c != '\n' && c != '\r' && c != '\t') return;
                at++;
            }
        }
        private boolean take(char c) {
            if (at < text.length() && text.charAt(at) == c) { at++; return true; }
            return false;
        }
        private void require(char c) { if (!take(c)) throw invalid(); }
        private IllegalArgumentException invalid() { return new IllegalArgumentException("Invalid JSON"); }
    }
}
