package local.deepseek.chat;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

/** Keep the existing chat transport alive. Never restart or replay a paid request. */
public final class ReplyTransferService extends Service {
    private static final String CHANNEL = "reply_transfer";
    private static final int ID = 1844;
    private static ReplyTransferService running;
    private PowerManager.WakeLock wakeLock;

    static void start(Context context) {
        try {
            context.startForegroundService(new Intent(context, ReplyTransferService.class));
        } catch (RuntimeException denied) {
            Log.w("SingulaReply", "Background transfer unavailable: " + denied.getClass().getSimpleName());
        }
    }

    // Only stop an instance that has already fulfilled startForegroundService().
    // A short request can finish before Android delivers onStartCommand.
    static void finishIfIdle() {
        if (running != null && !ChatWebView.hasPendingReplies()) running.finish();
    }

    static void visibilityChanged(boolean visible) {
        if (running != null) running.keepAwake(!visible);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            String title = getString(R.string.reply_transfer_title);
            NotificationManager manager = getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, title, NotificationManager.IMPORTANCE_LOW));
            Intent launch = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent open = PendingIntent.getActivity(this, ID, launch, PendingIntent.FLAG_IMMUTABLE);
            Notification.Builder builder = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle(title).setContentText(getString(R.string.reply_transfer_hint))
                .setContentIntent(open).setOnlyAlertOnce(true).setOngoing(true)
                .setVisibility(Notification.VISIBILITY_PRIVATE);
            if (Build.VERSION.SDK_INT >= 31) {
                builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
            }
            Notification notification = builder.build();
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(ID, notification);
            }
            running = this;
            if (!ChatWebView.hasPendingReplies()) finish();
            else keepAwake(!ChatWebView.isFullChatVisible());
        } catch (RuntimeException denied) {
            Log.w("SingulaReply", "Foreground transfer denied: " + denied.getClass().getSimpleName());
            finish();
        }
        return START_NOT_STICKY;
    }

    private void keepAwake(boolean active) {
        if (active && wakeLock == null) {
            wakeLock = getSystemService(PowerManager.class)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Singula:ReplyTransfer");
            wakeLock.setReferenceCounted(false);
            wakeLock.acquire(15 * 60_000L);
        } else if (!active && wakeLock != null) {
            if (wakeLock.isHeld()) wakeLock.release();
            wakeLock = null;
        }
    }

    private void finish() {
        if (running == this) running = null;
        keepAwake(false);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onTimeout(int startId, int type) { finish(); }
    @Override public void onDestroy() {
        if (running == this) running = null;
        keepAwake(false);
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
