package local.deepseek.chat;

import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import java.io.File;

final class AndroidHistoryDatabase implements HistoryDatabase {
    private final SQLiteDatabase database;

    AndroidHistoryDatabase(File path, boolean create, boolean readOnly) {
        int mode = readOnly ? SQLiteDatabase.OPEN_READONLY : SQLiteDatabase.OPEN_READWRITE;
        if (create) mode |= SQLiteDatabase.CREATE_IF_NECESSARY;
        // The platform's default corruption handler can delete a damaged database.
        // Keep the file for recovery and propagate the open/read failure.
        database = SQLiteDatabase.openDatabase(path.getAbsolutePath(), null,
                mode | SQLiteDatabase.NO_LOCALIZED_COLLATORS, damaged -> {});
        try {
            if (!readOnly) {
                database.disableWriteAheadLogging();
                String modeName = scalar("PRAGMA journal_mode=DELETE");
                if (!"delete".equalsIgnoreCase(modeName)) throw new IllegalStateException();
                database.execSQL("PRAGMA synchronous=FULL");
            }
        } catch (RuntimeException error) {
            database.close();
            throw error;
        }
    }

    @Override public void begin() { database.beginTransaction(); }
    @Override public void end(boolean successful) {
        try { if (successful) database.setTransactionSuccessful(); }
        finally { database.endTransaction(); }
    }
    @Override public void run(String sql, Object... args) { database.execSQL(sql, args); }
    @Override public String scalar(String sql, String... args) {
        try (Cursor cursor = database.rawQuery(sql, args)) {
            return cursor.moveToFirst() ? cursor.getString(0) : null;
        }
    }
    @Override public String column(String sql, String... args) {
        StringBuilder keys = new StringBuilder();
        try (Cursor cursor = database.rawQuery(sql, args)) {
            while (cursor.moveToNext()) {
                if (keys.length() > 0) keys.append('\n');
                keys.append(cursor.getString(0));
            }
        }
        return keys.toString();
    }
    @Override public byte[] blob(String sql, String... args) {
        try (Cursor cursor = database.rawQuery(sql, args)) {
            return cursor.moveToFirst() ? cursor.getBlob(0) : null;
        }
    }
    @Override public void verifyParts() {
        try (Cursor cursor = database.rawQuery("SELECT bytes,checksum FROM parts", null)) {
            while (cursor.moveToNext()) {
                if (!HistoryFiles.digest(cursor.getBlob(0)).equals(cursor.getString(1))) throw new IllegalStateException();
            }
        }
    }
    @Override public void close() { database.close(); }
}
