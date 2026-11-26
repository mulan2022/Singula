package local.deepseek.chat;

public final class SshConfigTest {
    private static void check(boolean pass, String why) { if (!pass) throw new AssertionError(why); }
    private static void invalid(String json, String label) {
        try {
            SshConfig.parse(json);
            throw new AssertionError("Accepted " + label);
        } catch (IllegalArgumentException expected) {
            check(expected.getMessage() != null && !expected.getMessage().isEmpty(), "Safe validation message");
        }
    }
    private static String valid() {
        return "{\"host\":\"example.test\",\"username\":\"alice\",\"auth\":\"password\","
            + "\"password\":\"secret\",\"mode\":\"managed\"}";
    }

    public static void main(String[] args) {
        SshConfig defaults = SshConfig.parse(valid());
        check(defaults.port == 22, "Default SSH port");
        check(defaults.remotePort == 3080, "Default remote port");
        check(defaults.command.equals(SshConfig.DEFAULT_COMMAND), "Default managed command");
        check(defaults.remember, "Remember defaults to true");
        defaults.validateResolved();

        SshConfig custom = SshConfig.parse("{\"host\":\" 192.0.2.8 \",\"port\":2222,"
            + "\"username\":\"bob\",\"auth\":\"key\",\"privateKey\":\"line1\\nline2\\n\","
            + "\"passphrase\":\"  pass phrase  \",\"mode\":\"attach\",\"remotePort\":4040,"
            + "\"token\":\"launch-token\",\"remember\":false,\"command\":\"dsh web --port 0\","
            + "\"future\":{\"nested\":[true,null,1.5]}}");
        check(custom.host.equals("192.0.2.8") && custom.port == 2222, "Trim host and parse integer port");
        check(custom.privateKey.equals("line1\nline2\n"), "Decode PEM newlines");
        check(custom.passphrase.equals("  pass phrase  "), "Preserve passphrase exactly");
        check(custom.remotePort == 4040 && custom.token.equals("launch-token"), "Attach endpoint");
        check(!custom.remember && custom.command.equals("dsh web --port 0"), "Custom options");
        custom.validateResolved();

        SshConfig restored = defaults.withSecrets("stored-password", "", "", "");
        restored.validateResolved();
        check(restored.password.equals("stored-password"), "Inject stored password");
        try {
            defaults.withSecrets("", "", "", "").validateResolved();
            throw new AssertionError("Accepted missing password");
        } catch (IllegalArgumentException expected) {
            check(!expected.getMessage().contains("secret"), "Never echo secrets");
        }
        try {
            SshConfig.parse("{\"host\":\"h\",\"username\":\"u\",\"auth\":\"password\","
                + "\"password\":\"p\",\"mode\":\"attach\"}").validateResolved();
            throw new AssertionError("Accepted attach mode without token");
        } catch (IllegalArgumentException expected) {
            check(expected.getMessage().contains("token"), "Attach token validation");
        }

        invalid(null, "null JSON");
        invalid("[]", "non-object config");
        invalid("{", "truncated JSON");
        invalid(valid() + "garbage", "trailing content");
        invalid("{\"host\":\"h\",\"host\":\"other\",\"username\":\"u\","
            + "\"auth\":\"password\",\"mode\":\"managed\"}", "duplicate fields");
        invalid("{\"username\":\"u\",\"auth\":\"password\",\"mode\":\"managed\"}", "missing host");
        invalid("{\"host\":\"bad host\",\"username\":\"u\",\"auth\":\"password\",\"mode\":\"managed\"}",
            "host whitespace");
        invalid("{\"host\":\"h\",\"auth\":\"password\",\"mode\":\"managed\"}", "missing username");
        invalid("{\"host\":\"h\",\"username\":\"u\",\"mode\":\"managed\"}", "missing auth");
        invalid("{\"host\":\"h\",\"username\":\"u\",\"auth\":\"none\",\"mode\":\"managed\"}", "bad auth");
        invalid("{\"host\":\"h\",\"username\":\"u\",\"auth\":\"password\"}", "missing mode");
        invalid("{\"host\":\"h\",\"username\":\"u\",\"auth\":\"password\",\"mode\":\"other\"}", "bad mode");
        invalid("{\"host\":\"h\",\"username\":\"u\",\"auth\":\"password\",\"mode\":\"managed\",\"port\":22.0}",
            "fractional port");
        invalid("{\"host\":\"h\",\"username\":\"u\",\"auth\":\"password\",\"mode\":\"managed\",\"port\":0}",
            "zero port");
        invalid("{\"host\":\"h\",\"username\":\"u\",\"auth\":\"password\",\"mode\":\"managed\",\"port\":65536}",
            "large port");
        invalid("{\"host\":\"h\",\"username\":\"u\",\"auth\":\"password\",\"mode\":\"managed\","
            + "\"remotePort\":-1}", "negative remote port");
        invalid("{\"host\":\"h\",\"username\":\"u\",\"auth\":\"password\",\"mode\":\"managed\","
            + "\"remember\":\"yes\"}", "non-boolean remember");
        invalid("{\"host\":\"h\",\"username\":\"u\",\"auth\":\"password\",\"mode\":\"managed\","
            + "\"password\":123}", "non-string password");
        invalid("{\"host\":\"h\",\"username\":\"u\",\"auth\":\"password\",\"mode\":\"managed\","
            + "\"port\":01}", "invalid JSON number");
        System.out.println("SSH config validation tests passed");
    }
}
