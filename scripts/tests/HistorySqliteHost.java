package local.deepseek.chat;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.sql.*;
import java.util.Base64;
import java.util.function.Function;

/** JDBC test adapter. Only compiled in host tests, never shipped with the app. */
public final class HistorySqliteHost implements HistoryDatabase {
    private final Connection db;
    private static RuntimeException failure(Exception e) { return new IllegalStateException(e); }

    private HistorySqliteHost(File file, boolean create, boolean readOnly) {
        if (!create && !file.isFile()) throw new IllegalStateException();
        try {
            db = DriverManager.getConnection("jdbc:sqlite:" + file.getAbsolutePath());
            if (readOnly) run("PRAGMA query_only=ON");
            else {
                scalar("PRAGMA journal_mode=DELETE");
                run("PRAGMA synchronous=FULL");
            }
        } catch (SQLException e) { throw failure(e); }
    }
    @Override public void begin() { run("BEGIN IMMEDIATE"); }
    @Override public void end(boolean ok) { run(ok ? "COMMIT" : "ROLLBACK"); }
    private PreparedStatement statement(String sql, Object... args) throws SQLException {
        PreparedStatement st = db.prepareStatement(sql);
        for (int i = 0; i < args.length; i++) st.setObject(i+1, args[i]);
        return st;
    }
    @Override public void run(String sql, Object... args) {
        try (PreparedStatement st = statement(sql, args)) { st.execute(); }
        catch (SQLException e) { throw failure(e); }
    }
    @Override public String scalar(String sql, String... args) {
        try (PreparedStatement st = statement(sql, (Object[])args); ResultSet rows = st.executeQuery()) {
            return rows.next() ? rows.getString(1) : null;
        } catch (SQLException e) { throw failure(e); }
    }
    @Override public String column(String sql, String... args) {
        StringBuilder result = new StringBuilder();
        try (PreparedStatement st = statement(sql, (Object[])args); ResultSet rows = st.executeQuery()) {
            while (rows.next()) {
                if (result.length() != 0) result.append('\n');
                result.append(rows.getString(1));
            }
        } catch (SQLException e) { throw failure(e); }
        return result.toString();
    }
    @Override public byte[] blob(String sql, String... args) {
        try (PreparedStatement st = statement(sql, (Object[])args); ResultSet rows = st.executeQuery()) {
            return rows.next() ? rows.getBytes(1) : null;
        } catch (SQLException e) { throw failure(e); }
    }
    @Override public void verifyParts() {
        try (Statement st = db.createStatement(); ResultSet rs = st.executeQuery("SELECT bytes,checksum FROM parts")) {
            while (rs.next()) {
                if (!HistoryFiles.digest(rs.getBytes(1)).equals(rs.getString(2))) throw new IllegalStateException();
            }
        } catch (SQLException e) { throw failure(e); }
    }
    @Override public void close() {
        try { db.close(); } catch (SQLException e) { throw failure(e); }
    }

    public static void main(String[] args) throws Exception {
        Class.forName("org.sqlite.JDBC");
        File root = new File(args[0]);
        HistoryVault vault = new HistoryVault(root, HistorySqliteHost::new);
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        Function<String,String> decode = s -> new String(Base64.getDecoder().decode(s), StandardCharsets.UTF_8);
        for (String line; (line = input.readLine()) != null; ) {
            String[] fields = line.split(" ", -1);
            String result;
            try {
                if (line.equals("damage-session")) {
                    vault.shutdown();
                    try (Connection fault = DriverManager.getConnection("jdbc:sqlite:" + new File(root,"history.db").getAbsolutePath());
                         Statement st = fault.createStatement()) {
                        if (st.executeUpdate("UPDATE parts SET checksum='bad' WHERE t='sessions' AND i=0") == 0)
                            throw new IllegalStateException();
                    }
                    result = "+";
                } else if (line.equals("reopen")) {
                    vault.shutdown();
                    vault = new HistoryVault(root, HistorySqliteHost::new);
                    result = "+";
                } else {
                    result = "+" + vault.call(decode.apply(fields[0]), decode.apply(fields[1]), decode.apply(fields[2]),
                            decode.apply(fields[3]), Integer.parseInt(fields[4]));
                }
            } catch (Exception e) {
                if (vault.busy()) vault.call("abort","","","",0);
                result = vault.guarded() ? "!protected" : vault.backupFailed ? "!backup" : "!storage";
                System.err.println("host rejection " + e.getClass().getSimpleName());
            }
            System.out.println(Base64.getEncoder().encodeToString(result.getBytes(StandardCharsets.UTF_8)));
        }
        vault.shutdown();
    }
}
