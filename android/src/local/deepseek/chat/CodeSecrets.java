package local.deepseek.chat;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.Locale;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Keystore-backed encryption for SSH credentials and host-key pins. */
public final class CodeSecrets {
    private static final String PREFS = "singula_dsh_ssh_secrets";
    private static final String KEY_ALIAS = "singula-dsh-ssh-v1";
    private static final String VALUE_PREFIX = "v1.";
    private final SharedPreferences prefs;

    public CodeSecrets(Context context) {
        prefs = context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public synchronized String get(String host, int port, String username, String field) {
        String stored = prefs.getString(key(host, port, username, field), null);
        if (stored == null) return null;
        try {
            byte[] packed = Base64.decode(stored, Base64.NO_WRAP);
            if (packed.length < 13) throw new IllegalArgumentException("Invalid encrypted value");
            byte[] iv = new byte[12];
            byte[] encrypted = new byte[packed.length - iv.length];
            ByteBuffer.wrap(packed).get(iv).get(encrypted);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
            return new String(cipher.doFinal(encrypted), StandardCharsets.UTF_8);
        } catch (Exception failure) {
            throw unavailable();
        }
    }

    public synchronized void put(String host, int port, String username, String field, String value) {
        String key = key(host, port, username, field);
        if (value == null || value.isEmpty()) {
            if (!prefs.edit().remove(key).commit()) throw unavailable();
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] iv = cipher.getIV();
            byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            if (iv.length != 12) throw new IllegalStateException("Unexpected GCM IV");
            byte[] packed = ByteBuffer.allocate(iv.length + encrypted.length).put(iv).put(encrypted).array();
            String encoded = Base64.encodeToString(packed, Base64.NO_WRAP);
            if (!prefs.edit().putString(key, encoded).commit()) throw unavailable();
        } catch (Exception failure) {
            throw unavailable();
        }
    }

    public synchronized void clear(String host, int port, String username) {
        String prefix = scope(host, port, username) + ".";
        SharedPreferences.Editor editor = prefs.edit();
        for (String key : prefs.getAll().keySet()) {
            if (key.startsWith(VALUE_PREFIX + prefix)) editor.remove(key);
        }
        if (!editor.commit()) throw unavailable();
    }

    public String getHostKey(String host, int port, String username) {
        return get(host, port, username, "hostKey");
    }

    public void putHostKey(String host, int port, String username, String fingerprint) {
        put(host, port, username, "hostKey", fingerprint);
    }

    private static String key(String host, int port, String username, String field) {
        return VALUE_PREFIX + scope(host, port, username) + "." + field;
    }

    private static String scope(String host, int port, String username) {
        try {
            String scoped = host.trim().toLowerCase(Locale.ROOT) + "\u0000" + port + "\u0000" + username;
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(scoped.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte value : digest) hex.append(String.format(Locale.ROOT, "%02x", value & 0xff));
            return hex.toString();
        } catch (Exception failure) {
            throw unavailable();
        }
    }

    private static SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY_ALIAS)) return (SecretKey) store.getKey(KEY_ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build());
        return generator.generateKey();
    }

    private static IllegalStateException unavailable() {
        return new IllegalStateException("Secure credential storage is unavailable");
    }
}
