package local.deepseek.chat;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.net.Uri;
import android.os.Build;
import android.content.Context;
import android.content.Intent;

public final class HeartbeatClockReceiver extends BroadcastReceiver {
    private static final String WAKE = "local.deepseek.chat.HEARTBEAT_WAKE";

    static boolean canScheduleExact(Context context) {
        return Build.VERSION.SDK_INT < 31 || context.getSystemService(AlarmManager.class).canScheduleExactAlarms();
    }

    private static Intent wakeIntent(Context context, String folderId) {
        return new Intent(context, HeartbeatClockReceiver.class).setAction(WAKE)
            .setData(new Uri.Builder().scheme("singula").authority("heartbeat").appendPath(folderId).build());
    }

    static void arm(Context context, String folderId, String revision, long dueAt, long runAt) {
        Intent intent = wakeIntent(context, folderId).putExtra("revision", revision).putExtra("dueAt", dueAt);
        PendingIntent wake = PendingIntent.getBroadcast(context, 0, intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        if (canScheduleExact(context)) {
            try {
                alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, runAt, wake);
                return;
            } catch (SecurityException revoked) {
                // Special access can change between checking it and registering the alarm.
            }
        }
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, runAt, wake);
    }

    static void cancel(Context context, String folderId) {
        PendingIntent wake = PendingIntent.getBroadcast(context, 0, wakeIntent(context, folderId),
            PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
        if (wake != null) {
            context.getSystemService(AlarmManager.class).cancel(wake);
            wake.cancel();
        }
    }

    @Override public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (WAKE.equals(action) && intent.getData() != null) {
            HeartbeatJob.onAlarm(context, intent.getData().getLastPathSegment(),
                intent.getStringExtra("revision"), intent.getLongExtra("dueAt", 0));
        } else if (Intent.ACTION_TIME_CHANGED.equals(action) || Intent.ACTION_TIMEZONE_CHANGED.equals(action)) {
            HeartbeatJob.onClockChanged(context);
        } else {
            HeartbeatJob.resumeLocalSchedule(context);
        }
    }
}
