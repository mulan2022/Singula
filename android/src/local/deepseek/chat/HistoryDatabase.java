package local.deepseek.chat;

import java.io.File;

/** Keeps Android's SQLite API at the edge, so the production SQL can also be exercised on a host. */
interface HistoryDatabase {
    interface Factory { HistoryDatabase open(File path, boolean create, boolean readOnly); }
    void begin();
    void end(boolean successful);
    void run(String sql, Object... args);
    String scalar(String sql, String... args);
    String column(String sql, String... args);
    byte[] blob(String sql, String... args);
    void verifyParts();
    void close();
}
