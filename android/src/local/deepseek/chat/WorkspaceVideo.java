package local.deepseek.chat;

import android.graphics.Bitmap;
import android.media.MediaDataSource;
import android.media.MediaMetadataRetriever;
import android.os.Build;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;

/** Seek directly in one encoded files row. Keep only the current verified SQLite part. */
final class WorkspaceVideo extends MediaDataSource {
    private static final int PART = 96 * 1024;
    private final HistoryDatabase db;
    private final String key;
    private int index = -1;
    private byte[] data;
    private final int header;
    private final long length;

    private WorkspaceVideo(HistoryDatabase db, String key) throws Exception {
        this.db = db;
        this.key = key;
        load(0);
        header = ByteBuffer.wrap(data).getInt() + 4;
        if (header < 4 || header > data.length) throw new IOException();
        JSONObject row = new JSONObject(new String(data, 4, header - 4, StandardCharsets.UTF_8));
        JSONArray marker = row.getJSONObject("blob").getJSONArray("$singulaBlobV1");
        JSONArray ids = new JSONArray(key);
        length = marker.getLong(1);
        if (marker.getLong(0) != 0 || length <= 0 ||
                !ids.getString(0).equals(row.getString("folderId")) ||
                !ids.getString(1).equals(row.getString("id"))) throw new IOException();
    }

    private void load(int part) throws IOException {
        if (part == index) return;
        String where = " FROM parts WHERE t='files' AND k=? AND i=?";
        String i = Integer.toString(part);
        byte[] bytes = db.blob("SELECT bytes" + where, key, i);
        if (bytes == null || !HistoryFiles.digest(bytes).equals(db.scalar("SELECT checksum" + where, key, i)))
            throw new IOException();
        data = bytes;
        index = part;
    }

    @Override public long getSize() { return length; }
    @Override public void close() {}
    @Override public synchronized int readAt(long position, byte[] buffer, int offset, int size) throws IOException {
        if (size == 0) return 0;
        if (position < 0 || position >= length) return -1;
        int copied = 0;
        while (copied < size && position < length) {
            long p = position + header;
            load((int)(p / PART));
            int start = (int)(p % PART);
            int count = (int)Math.min(length - position, Math.min(size - copied, data.length - start));
            if (count <= 0) throw new IOException();
            System.arraycopy(data, start, buffer, offset + copied, count);
            position += count;
            copied += count;
        }
        return copied;
    }

    static String inspect(File file, String key, long ms) throws Exception {
        HistoryDatabase db = new AndroidHistoryDatabase(file, false, true);
        try {
            MediaMetadataRetriever reader = new MediaMetadataRetriever();
            try {
                reader.setDataSource(new WorkspaceVideo(db, key));
                long duration = Long.parseLong(reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
                int w = Integer.parseInt(reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
                int h = Integer.parseInt(reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
                JSONObject result = new JSONObject().put("width", w).put("height", h).put("duration_ms", duration);
                if (ms >= 0 && ms < duration) {
                    double scale = Math.min(1.0, 1024.0 / Math.max(w, h));
                    int x = Math.max(1, (int)(w * scale)), y = Math.max(1, (int)(h * scale));
                    int mode = MediaMetadataRetriever.OPTION_CLOSEST;
                    Bitmap frame;
                    if (Build.VERSION.SDK_INT >= 27) {
                        frame = reader.getScaledFrameAtTime(ms * 1000L, mode, x, y);
                    } else {
                        Bitmap raw = reader.getFrameAtTime(ms * 1000L, mode);
                        if (raw == null) throw new IOException();
                        frame = Bitmap.createScaledBitmap(raw, x, y, true);
                        if (frame != raw) raw.recycle();
                    }
                    if (frame == null) throw new IOException();
                    try {
                        ByteArrayOutputStream out = new ByteArrayOutputStream();
                        if (!frame.compress(Bitmap.CompressFormat.JPEG, 82, out)) throw new IOException();
                        result.put("jpeg", Base64.getEncoder().encodeToString(out.toByteArray()));
                    } finally { frame.recycle(); }
                }
                return result.toString();
            } finally { reader.release(); }
        } finally { db.close(); }
    }
}
