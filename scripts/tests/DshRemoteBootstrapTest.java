package local.deepseek.chat;

public final class DshRemoteBootstrapTest {
    private static final String URL = "http://127.0.0.1:34567/?token=abc123";

    private static void check(boolean pass, String why) { if (!pass) throw new AssertionError(why); }
    private static SshConfig config(String mode) {
        return SshConfig.parse("{\"host\":\"example.test\",\"username\":\"alice\",\"auth\":\"password\","
            + "\"password\":\"secret\",\"mode\":\"" + mode + "\",\"remotePort\":3081,\"token\":\"attach-token\"}");
    }
    private static DshRemoteBootstrap.CommandRunner result(final int code, final String output) {
        return new DshRemoteBootstrap.CommandRunner() {
            @Override public DshRemoteBootstrap.CommandResult run(String script, long timeoutMillis) {
                check(timeoutMillis == 65_000, "Managed execution timeout");
                return new DshRemoteBootstrap.CommandResult(code, output);
            }
        };
    }

    public static void main(String[] args) throws Exception {
        check(URL.equals(DshRemoteBootstrap.parseLatestLaunchUrl("starting\n" + URL + "\n")), "Read launch URL");
        String older = "http://127.0.0.1:30001/?token=older";
        String newer = "http://127.0.0.1:30002/?token=newer";
        check(newer.equals(DshRemoteBootstrap.parseLatestLaunchUrl(older + "\nlog\n\u001b[32m" + newer + "\u001b[0m")),
            "Latest URL wins with ANSI output");
        check(older.equals(DshRemoteBootstrap.parseLatestLaunchUrl(older + "\n"
            + "http://127.0.0.1:99999/?token=invalid")), "Ignore invalid newest URL");
        check(DshRemoteBootstrap.parseLatestLaunchUrl("http://127.0.0.1:0/?token=x") == null, "Reject zero port");
        check(DshRemoteBootstrap.parseLatestLaunchUrl("http://127.0.0.1:8080/?token=") == null, "Reject empty token");
        check(DshRemoteBootstrap.parseLatestLaunchUrl("https://127.0.0.1:8080/?token=x") == null, "Require HTTP");
        check(DshRemoteBootstrap.parseLatestLaunchUrl("http://192.0.2.1:8080/?token=x") == null, "Require loopback");
        check(DshRemoteBootstrap.parseLatestLaunchUrl(URL + "&admin=true") == null, "Reject extra query");
        check(DshRemoteBootstrap.parseLatestLaunchUrl(URL + "#fragment") == null, "Reject fragment");
        check(DshRemoteBootstrap.parseLatestLaunchUrl("http://127.0.0.1:8080/?token=%ZZ") == null,
            "Reject bad percent encoding");

        DshRemoteBootstrap.Endpoint endpoint = DshRemoteBootstrap.parseLaunchUrl(
            "http://127.0.0.1:43210/?token=a%2Fb-c");
        check(endpoint != null && endpoint.remotePort == 43210 && endpoint.token.equals("a/b-c"),
            "Parse endpoint and decode token");
        check(DshRemoteBootstrap.parseLaunchUrl(URL + "&x=1") == null, "Endpoint rejects extra parameters");
        check(DshRemoteBootstrap.parseLaunchUrl("http://user@127.0.0.1:8080/?token=x") == null,
            "Endpoint rejects user info");
        String ready = DshRemoteBootstrap.buildReadyUrl(12345, "a/b?&");
        check(ready.equals("http://127.0.0.1:12345/?token=a%2Fb%3F%26"), "Encode ready URL token");
        DshRemoteBootstrap.Endpoint reparsed = DshRemoteBootstrap.parseLaunchUrl(ready);
        check(reparsed != null && reparsed.token.equals("a/b?&"), "Ready URL round trip");

        DshRemoteBootstrap.Endpoint attached = DshRemoteBootstrap.bootstrap(config("attach"),
            new DshRemoteBootstrap.CommandRunner() {
                @Override public DshRemoteBootstrap.CommandResult run(String script, long timeoutMillis) {
                    throw new AssertionError("Attach mode must not execute remotely");
                }
            });
        check(attached.remotePort == 3081 && attached.token.equals("attach-token"), "Attach endpoint passthrough");

        final String[] script = new String[1];
        DshRemoteBootstrap.Endpoint managed = DshRemoteBootstrap.bootstrap(config("managed"),
            new DshRemoteBootstrap.CommandRunner() {
                @Override public DshRemoteBootstrap.CommandResult run(String value, long timeoutMillis) {
                    script[0] = value;
                    return new DshRemoteBootstrap.CommandResult(0, "DSH_URL=" + URL + "\n");
                }
            });
        check(managed.remotePort == 34567 && managed.token.equals("abc123"), "Managed endpoint parsing");
        check(script[0].contains("nohup sh -lc") && script[0].contains("web.pid")
            && script[0].contains("web.cmd") && script[0].contains("web.log"), "Managed process files and nohup");
        check(script[0].contains("kill -0") && script[0].contains("ps -p"), "Safe process reuse checks");
        check(script[0].contains("[ \"$count\" -lt 60 ]"), "Sixty-second remote poll");

        final String customCommand = "dsh web --name 'it'\"'\"'s' --port 0";
        SshConfig custom = SshConfig.parse("{\"host\":\"h\",\"username\":\"u\",\"auth\":\"password\","
            + "\"password\":\"p\",\"mode\":\"managed\",\"command\":\"dsh web --name 'it'\\\"'\\\"'s' --port 0\"}");
        DshRemoteBootstrap.bootstrap(custom, new DshRemoteBootstrap.CommandRunner() {
            @Override public DshRemoteBootstrap.CommandResult run(String value, long timeoutMillis) {
                check(value.contains("COMMAND=" + DshRemoteBootstrap.shellQuote(customCommand)), "Single-quote custom command");
                return new DshRemoteBootstrap.CommandResult(0, URL);
            }
        });

        try {
            DshRemoteBootstrap.bootstrap(config("managed"), result(127, "password=do-not-return"));
            throw new AssertionError("Accepted missing dsh");
        } catch (DshRemoteBootstrap.BootstrapException expected) {
            check(expected.getMessage().contains("not installed") && !expected.getMessage().contains("do-not-return"),
                "Safe not-installed error");
        }
        try {
            DshRemoteBootstrap.bootstrap(config("managed"), result(70, ""));
            throw new AssertionError("Accepted early exit");
        } catch (DshRemoteBootstrap.BootstrapException expected) {
            check(expected.getMessage().contains("exited"), "Early-exit error");
        }
        try {
            DshRemoteBootstrap.bootstrap(config("managed"), result(124, ""));
            throw new AssertionError("Accepted timeout");
        } catch (DshRemoteBootstrap.BootstrapException expected) {
            check(expected.getMessage().contains("Timed out"), "Timeout error");
        }
        System.out.println("DSH remote bootstrap parsing tests passed");
    }
}
