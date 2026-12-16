package local.deepseek.chat;

import java.io.File;
import java.io.IOException;

final class WorkspaceDownload {
    static File open(File cache, String key, long size) throws IOException {
        if (key == null || !key.matches("[a-f0-9]{64}") || size < 0 || size > 512L * 1024 * 1024) {
            throw new IOException("Invalid download identity");
        }
        File folder = new File(cache, "workspace-download");
        if (!folder.isDirectory() && !folder.mkdir()) throw new IOException("Cannot open download cache");
        File target = new File(folder, key + ".part");
        File[] entries = folder.listFiles();
        if (entries == null) throw new IOException("Cannot list download cache");
        for (File file : entries) {
            if (file.getName().matches("[a-f0-9]{64}\\.part") && (!file.equals(target) || file.length() > size)
                    && !file.delete()) throw new IOException("Cannot replace incomplete download");
        }
        if (!target.isFile() && !target.createNewFile()) throw new IOException("Cannot create download");
        return target;
    }
}
