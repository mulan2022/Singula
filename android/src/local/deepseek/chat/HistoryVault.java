package local.deepseek.chat;

import java.io.File;
import java.io.IOException;
import java.util.Base64;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** All methods run on the same database thread. No SQL or filesystem path comes from the page. */
final class HistoryVault {
    private static final Set<String> TABLES = new HashSet<>(Arrays.asList(
            "folders", "sessions", "sessionSummaries", "files", "diaries", "favorites",
            "favoriteSnapshots", "requestJournals", "requestPayloads", "sessionsStaging", "filesStaging"));
    private final HistoryDatabase.Factory factory;
    final HistoryFiles files;
    private HistoryDatabase db;
    private boolean transaction, migrating, writable, protectedState, changed;
    private String chunkTable, chunkKey;
    private int expectedParts, nextPart;
    boolean pending, backupFailed;

    HistoryVault(File root, HistoryDatabase.Factory factory) {
        this.factory = factory;
        files = new HistoryFiles(root, factory);
    }

    static void validate(HistoryDatabase database, boolean full) {
        if (!"1".equals(database.scalar("PRAGMA user_version")) ||
                !"1".equals(database.scalar("SELECT COUNT(*) FROM records WHERE t='folders' AND k='\"default\"'"))) {
            throw new IllegalStateException();
        }
        if (full && (!"ok".equals(database.scalar("PRAGMA quick_check(1)")) ||
                database.scalar("SELECT 1 FROM records r WHERE n!=(SELECT COUNT(*) FROM parts p WHERE p.t=r.t AND p.k=r.k) LIMIT 1") != null ||
                database.scalar("SELECT 1 FROM parts p LEFT JOIN records r ON p.t=r.t AND p.k=r.k WHERE r.k IS NULL OR p.i>=r.n LIMIT 1") != null)) {
            throw new IllegalStateException();
        }
        if (full) database.verifyParts();
    }

    private void closeDb() {
        if (db != null) {
            try { db.close(); } finally { db = null; }
        }
    }
    private void openActive() {
        if (db == null) {
            db = factory.open(files.active, false, false);
            try { validate(db, false); }
            catch (RuntimeException error) { closeDb(); throw error; }
        }
    }
    private String state() throws IOException {
        files.prepare();
        if (!files.active.exists() && !files.hasPriorData()) return "new";
        try {
            openActive();
            if (protectedState || files.damagedRecord.exists()) {
                validate(db, true);
                java.nio.file.Files.deleteIfExists(files.damagedRecord.toPath());
            }
            files.activate();
            protectedState = false;
            pending = pending || files.active.lastModified() > files.automaticTime();
            return "ready";
        } catch (RuntimeException failure) {
            closeDb();
            protectedState = true;
            return "protected";
        }
    }

    private void begin(String mode) throws IOException {
        if (transaction || protectedState) throw new IllegalStateException();
        if (!"write".equals(mode) && !"protect".equals(mode) && !"read".equals(mode)
                && !"migration".equals(mode)) throw new IllegalArgumentException();
        migrating = mode.equals("migration");
        expectedParts = nextPart = 0;
        writable = !mode.equals("read");
        changed = false;
        if (migrating) {
            if (files.active.exists() || files.hasPriorData()) throw new IllegalStateException();
            files.discardIncoming();
            db = factory.open(files.incoming, true, false);
        } else {
            if (!files.active.isFile()) {
                protectedState = true;
                closeDb();
                throw new IOException();
            }
            if (mode.equals("protect")) backup(true);
            openActive();
        }
        db.begin();
        transaction = true;
        if (migrating) {
            db.run("CREATE TABLE records(t TEXT NOT NULL,k TEXT NOT NULL,f TEXT,s TEXT,j TEXT," +
                    "n INTEGER NOT NULL CHECK(n>0),PRIMARY KEY(t,k)) WITHOUT ROWID");
            db.run("CREATE TABLE parts(t TEXT NOT NULL,k TEXT NOT NULL,i INTEGER NOT NULL CHECK(i>=0)," +
                    "bytes BLOB NOT NULL,checksum TEXT NOT NULL,PRIMARY KEY(t,k,i)) WITHOUT ROWID");
            db.run("CREATE INDEX by_session ON records(t,f,s)");
            db.run("CREATE INDEX by_journal ON records(t,f,j)");
            db.run("PRAGMA user_version=1");
        }
    }

    private void finish(boolean success) throws IOException {
        if (!transaction) {
            if (success) throw new IllegalStateException();
            return;
        }
        boolean copy = migrating;
        try {
            if (success && nextPart != expectedParts) throw new IllegalStateException();
            if (success && copy) validate(db, true);
        } catch (RuntimeException error) {
            success = false;
            throw error;
        } finally {
            transaction = false;
            migrating = false;
            try { db.end(success); }
            finally { if (copy) closeDb(); }
        }
        if (success && copy) {
            HistoryFiles.requireClean(files.incoming);
            if (files.active.exists() || files.hasPriorData()) throw new IllegalStateException();
            HistoryFiles.move(files.incoming, files.active);
            files.activate();
            pending = true;
        }
        if (success && changed) pending = true;
    }

    boolean busy() { return transaction; }
    boolean guarded() { return protectedState; }
    void guard() {
        if (migrating) return;
        protectedState = true;
        try { files.markDamage(); } catch (IOException ignored) { /* Remain locked in this process. */ }
    }
    static boolean hasContent(HistoryDatabase database) {
        return database.scalar("SELECT 1 FROM records WHERE t IN ('sessions','sessionSummaries','favorites'," +
                "'favoriteSnapshots','diaries','files') LIMIT 1") != null;
    }

    void backup(boolean protect) throws IOException {
        if (transaction || protectedState || !files.active.exists()) throw new IllegalStateException();
        try {
            openActive();
            boolean empty = !hasContent(db);
            closeDb();
            files.backup(protect, empty);
            backupFailed = false;
            if (!protect) pending = false;
        } catch (IOException | RuntimeException problem) {
            backupFailed = true;
            throw problem;
        }
    }
    void shutdown() throws IOException {
        try { finish(false); }
        finally { closeDb(); }
    }

    private String keys(String table, String index, String filter) {
        String[] args = filter.split("\n", -1);
        String sql = "SELECT k FROM records WHERE t=?";
        if (index.isEmpty()) return db.column(sql + " ORDER BY k", table);
        if ("folderId".equals(index)) return db.column(sql + " AND f=? ORDER BY k", table, args[0]);
        if ("folderSession".equals(index)) return db.column(sql + " AND f=? AND s=? ORDER BY k", table, args[0], args[1]);
        if ("folderJournal".equals(index)) return db.column(sql + " AND f=? AND j=? ORDER BY k", table, args[0], args[1]);
        throw new IllegalArgumentException();
    }
    private String read(String table, String key, int part) {
        String n = db.scalar("SELECT n FROM records WHERE t=? AND k=?", table, key);
        if (n == null) return "";
        String i = Integer.toString(part);
        String filter = " FROM parts WHERE t=? AND k=? AND i=?";
        byte[] data = db.blob("SELECT bytes" + filter, table, key, i);
        if (data == null || !HistoryFiles.digest(data).equals(db.scalar("SELECT checksum" + filter, table, key, i))) {
            guard();
            throw new IllegalStateException();
        }
        return (part + 1 == Integer.parseInt(n) ? "." : ":") + Base64.getEncoder().encodeToString(data);
    }
    private void remove(String table, String key) {
        db.run("DELETE FROM parts WHERE t=? AND k=?", table, key);
        db.run("DELETE FROM records WHERE t=? AND k=?", table, key);
    }

    String call(String op, String table, String key, String arg, int part) throws IOException {
        if ("abort".equals(op)) { finish(false); return ""; }
        if ("commit".equals(op)) { finish(true); return ""; }
        if ("begin".equals(op)) { begin(arg); return ""; }
        if ("memoryRead".equals(op)) return files.memory(key, null);
        if ("memoryWrite".equals(op)) return files.memory(key, arg);
        if ("status".equals(op)) return Long.toString(files.newestTime());
        if (!transaction) {
            if ("state".equals(op)) return state();
            if ("backup".equals(op)) { backup(false); return ""; }
            if ("restore".equals(op) && protectedState) {
                closeDb();
                files.restore();
                if (!"ready".equals(state())) throw new IOException();
                return "";
            }
        }
        if (!transaction || !TABLES.contains(table) || key.contains("\n")) throw new IllegalStateException();
        if ("keys".equals(op)) return keys(table, key, arg);
        if ("read".equals(op)) return read(table, key, part);
        if ("has".equals(op)) return db.scalar("SELECT COUNT(*) FROM records WHERE t=? AND k=?", table, key);
        if (!writable) throw new IllegalStateException();
        if (nextPart != expectedParts && !"chunk".equals(op)) throw new IllegalStateException();
        if (!table.endsWith("Staging")) changed = true;
        switch (op) {
            case "delete": remove(table, key); break;
            case "add":
            case "put":
                if (part <= 0) throw new IllegalArgumentException();
                chunkTable = table;
                chunkKey = key;
                expectedParts = part;
                nextPart = 0;
                String[] fields = arg.split("\n", -1);
                if ("put".equals(op)) remove(table, key);
                db.run("INSERT INTO records(t,k,f,s,j,n) VALUES(?,?,?,?,?,?)", table,key,fields[0],fields[1],fields[2],part);
                break;
            case "chunk":
                if (!table.equals(chunkTable) || !key.equals(chunkKey) || part != nextPart || part >= expectedParts)
                    throw new IllegalStateException();
                byte[] bytes = Base64.getDecoder().decode(arg);
                if (bytes.length == 0 || bytes.length > 96 * 1024) throw new IllegalArgumentException();
                db.run("INSERT INTO parts(t,k,i,bytes,checksum) VALUES(?,?,?,?,?)",
                        table,key,part,bytes,HistoryFiles.digest(bytes));
                nextPart++;
                break;
            default: throw new IllegalArgumentException();
        }
        return "";
    }
}
