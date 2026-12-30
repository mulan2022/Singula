package local.deepseek.chat;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

/** A single microphone owner shared by composer and ball. Never re-record a finished utterance. */
final class VoiceSession implements SystemSpeech.Listener {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final SystemSpeech system = new SystemSpeech(this);
    private final SystemSpeech.Listener listener;
    private final Context context;
    private final boolean cloudConfigured;
    private VoiceRecording recorder;
    private boolean started, finished, cancelled;
    private byte[] audio;

    VoiceSession(Context context, boolean cloudConfigured, SystemSpeech.Listener listener) {
        this.context = context;
        this.cloudConfigured = cloudConfigured;
        this.listener = listener;
    }

    void start() { system.start(context); }

    @Override public void state(String status) {
        started = true;
        listener.state(status);
    }

    @Override public void complete(String status, String text) {
        if (cancelled) return;
        if (started || finished || !"unavailable".equals(status)) {
            listener.complete(status, text);
            return;
        }
        if (!cloudConfigured) {
            listener.complete("missingKey", "");
            return;
        }
        Toast.makeText(context, R.string.voice_cloud_fallback, Toast.LENGTH_LONG).show();
        recorder = new VoiceRecording();
        recorder.start(
            () -> main.post(() -> {
                if (!finished && !cancelled) listener.state("recording");
            }),
            wav -> main.post(() -> {
                if (cancelled) return;
                audio = wav;
                listener.complete(wav == null ? "short" : "audio", "");
            }),
            () -> main.post(() -> {
                if (!cancelled) listener.complete("microphone", "");
            }));
    }

    void finish() {
        finished = true;
        if (recorder != null) recorder.finish();
        else system.finish();
    }

    byte[] takeAudio() {
        byte[] wav = audio;
        audio = null;
        return wav;
    }

    void cancel() {
        cancelled = true;
        system.cancel();
        if (recorder != null) recorder.cancel();
        audio = null;
    }
}
