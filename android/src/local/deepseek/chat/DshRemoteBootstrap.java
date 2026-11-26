package local.deepseek.chat;

import java.io.IOException;
import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Starts or reuses the remote dsh web process without depending on Android or JSch types. */
public final class DshRemoteBootstrap {
    private static final Pattern LAUNCH_URL = Pattern.compile(
        "http://127\\.0\\.0\\.1:[0-9]{1,5}/\\?token=[A-Za-z0-9._~%+/=-]+");
    private static final Pattern GATEWAY_TOKEN = Pattern.compile("\\\"token\\\"\\s*:\\s*\\\"([^\\\"]+)\\\"");

    private DshRemoteBootstrap() {}

    public static final class Endpoint {
        public final int remotePort;
        public final String token;

        Endpoint(int remotePort, String token) {
            this.remotePort = remotePort;
            this.token = token;
        }

        boolean sameRemote(Endpoint other) {
            return other != null && remotePort == other.remotePort && token.equals(other.token);
        }
    }

    public interface CommandRunner {
        CommandResult run(String script, long timeoutMillis) throws Exception;
    }

    public static final class CommandResult {
        public final int exitCode;
        public final String stdout;

        public CommandResult(int exitCode, String stdout) {
            this.exitCode = exitCode;
            this.stdout = stdout == null ? "" : stdout;
        }
    }

    public static final class BootstrapException extends IOException {
        BootstrapException(String message) { super(message); }
    }

    /** The runner is normally a JSch ChannelExec adapter supplied by DshSshController. */
    public static Endpoint bootstrap(SshConfig config, CommandRunner runner) throws Exception {
        if (config.mode.equals("attach")) {
            if (config.backend.equals("gateway") && config.token.trim().isEmpty()) {
                CommandResult discovered = runner.run(
                    "node -e 'const fs=require(\"fs\"),os=require(\"os\"),path=require(\"path\");"
                    + "process.stdout.write(fs.readFileSync(path.join(os.homedir(),\".singula\",\"gateway.json\"),\"utf8\"))'",
                    10_000);
                String token = parseGatewayToken(discovered.stdout);
                if (token == null) throw new BootstrapException("Gateway pairing token was not found");
                return new Endpoint(config.remotePort, token);
            }
            return new Endpoint(config.remotePort, config.token);
        }
        CommandResult result = runner.run(managedScript(config.command), 65_000);
        if (result.exitCode == 0) {
            String url = parseLatestLaunchUrl(result.stdout);
            Endpoint endpoint = parseLaunchUrl(url);
            if (endpoint != null) return endpoint;
            throw new BootstrapException("dsh web returned an invalid launch URL");
        }
        if (result.exitCode == 127) {
            throw new BootstrapException("dsh is not installed or is not on the login-shell PATH");
        }
        if (result.exitCode == 71 || result.exitCode == 124) {
            throw new BootstrapException("Timed out waiting for dsh web");
        }
        if (result.exitCode == 70) throw new BootstrapException("dsh web exited before reporting its URL");
        throw new BootstrapException("Unable to start or reuse dsh web");
    }

    public static String parseGatewayToken(String json) {
        if (json == null) return null;
        Matcher matcher = GATEWAY_TOKEN.matcher(json);
        return matcher.find() ? matcher.group(1) : null;
    }

    /** Returns the latest syntactically valid loopback launch URL, or null when none exists. */
    public static String parseLatestLaunchUrl(String log) {
        if (log == null || log.isEmpty()) return null;
        Matcher matcher = LAUNCH_URL.matcher(log);
        String latest = null;
        while (matcher.find()) {
            String candidate = matcher.group();
            int end = matcher.end();
            // Do not turn a URL with extra query parameters or a fragment into a shorter valid one.
            if (end < log.length() && (log.charAt(end) == '&' || log.charAt(end) == '#')) continue;
            if (parseLaunchUrl(candidate) != null) latest = candidate;
        }
        return latest;
    }

    public static Endpoint parseLaunchUrl(String url) {
        if (url == null) return null;
        try {
            URI uri = new URI(url);
            if (!"http".equals(uri.getScheme()) || !"127.0.0.1".equals(uri.getHost())
                    || uri.getUserInfo() != null || uri.getFragment() != null
                    || !"/".equals(uri.getRawPath()) || uri.getPort() < 1 || uri.getPort() > 65535) {
                return null;
            }
            String query = uri.getRawQuery();
            if (query == null || !query.startsWith("token=") || query.indexOf('&') >= 0) return null;
            String token = URLDecoder.decode(query.substring("token=".length()), "UTF-8");
            if (!validToken(token)) return null;
            return new Endpoint(uri.getPort(), token);
        } catch (Exception invalid) {
            return null;
        }
    }

    public static String buildReadyUrl(int localPort, String token) {
        if (localPort < 1 || localPort > 65535 || !validToken(token)) {
            throw new IllegalArgumentException("Invalid local dsh endpoint");
        }
        try {
            return "http://127.0.0.1:" + localPort + "/?token="
                + URLEncoder.encode(token, StandardCharsets.UTF_8.name());
        } catch (Exception impossible) {
            throw new IllegalArgumentException("Invalid local dsh endpoint");
        }
    }

    private static boolean validToken(String token) {
        if (token == null || token.isEmpty() || token.length() > 4096) return false;
        for (int i = 0; i < token.length(); i++) {
            char c = token.charAt(i);
            if (Character.isWhitespace(c) || Character.isISOControl(c)) return false;
        }
        return true;
    }

    static String shellQuote(String value) { return "'" + value.replace("'", "'\"'\"'") + "'"; }

    static String managedScript(String command) {
        StringBuilder script = new StringBuilder(4096);
        script.append("#!/bin/sh\n")
            .append("set -u\n")
            .append("umask 077\n")
            .append("DSH_DIR=\"$HOME/.dsh-app-remote\"\n")
            .append("PID_FILE=\"$DSH_DIR/web.pid\"\n")
            .append("CMD_FILE=\"$DSH_DIR/web.cmd\"\n")
            .append("LOG_FILE=\"$DSH_DIR/web.log\"\n")
            .append("COMMAND=").append(shellQuote(command)).append('\n')
            .append("mkdir -p \"$DSH_DIR\" || exit 65\n")
            .append("chmod 700 \"$DSH_DIR\" 2>/dev/null || true\n")
            .append("latest_url() {\n")
            .append("  [ -f \"$LOG_FILE\" ] || return 1\n")
            .append("  url=$(sed -n 's#.*\\(http://127\\.0\\.0\\.1:[0-9][0-9]*/?token=")
            .append("[A-Za-z0-9._~%+/=-][A-Za-z0-9._~%+/=-]*\\).*#\\1#p' \"$LOG_FILE\" | tail -n 1)\n")
            .append("  case \"$url\" in http://127.0.0.1:[0-9]*'/?token='?*) ;; *) return 1;; esac\n")
            .append("  port=${url#http://127.0.0.1:}\n")
            .append("  port=${port%%/?token=*}\n")
            .append("  case \"$port\" in ''|*[!0-9]*) return 1;; esac\n")
            .append("  [ \"$port\" -ge 1 ] && [ \"$port\" -le 65535 ] || return 1\n")
            .append("  printf '%s\\n' \"$url\"\n")
            .append("  return 0\n")
            .append("}\n")
            .append("if [ -f \"$PID_FILE\" ] && [ -f \"$CMD_FILE\" ]; then\n")
            .append("  pid=$(cat \"$PID_FILE\" 2>/dev/null || true)\n")
            .append("  case \"$pid\" in ''|*[!0-9]*) pid='';; esac\n")
            .append("  if [ -n \"$pid\" ] && kill -0 \"$pid\" 2>/dev/null; then\n")
            .append("    process=$(ps -p \"$pid\" -o args= 2>/dev/null || true)\n")
            .append("    saved=$(cat \"$CMD_FILE\" 2>/dev/null || true)\n")
            .append("    case \"$process\" in *dsh*web*)\n")
            .append("      if [ \"$saved\" = \"$COMMAND\" ] && url=$(latest_url); then\n")
            .append("        printf 'DSH_URL=%s\\n' \"$url\"\n")
            .append("        exit 0\n")
            .append("      fi;;\n")
            .append("    esac\n")
            .append("  fi\n")
            .append("fi\n")
            .append(": > \"$LOG_FILE\" || exit 65\n")
            .append("printf '%s\\n' \"$COMMAND\" > \"$CMD_FILE\" || exit 65\n")
            .append("nohup sh -lc \"exec $COMMAND\" >> \"$LOG_FILE\" 2>&1 < /dev/null &\n")
            .append("pid=$!\n")
            .append("printf '%s\\n' \"$pid\" > \"$PID_FILE\" || exit 65\n")
            .append("count=0\n")
            .append("while [ \"$count\" -lt 60 ]; do\n")
            .append("  if url=$(latest_url); then printf 'DSH_URL=%s\\n' \"$url\"; exit 0; fi\n")
            .append("  if ! kill -0 \"$pid\" 2>/dev/null; then\n")
            .append("    wait \"$pid\"\n")
            .append("    status=$?\n")
            .append("    [ \"$status\" -eq 127 ] && exit 127\n")
            .append("    exit 70\n")
            .append("  fi\n")
            .append("  sleep 1\n")
            .append("  count=$((count + 1))\n")
            .append("done\n")
            .append("exit 71\n");
        return script.toString();
    }
}
