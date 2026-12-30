package local.deepseek.chat;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import java.util.ArrayList;

/** One main-thread Android recognition session. Only final text crosses the WebView bridge. */
final class SystemSpeech implements RecognitionListener {
    interface Listener {
        void state(String state);
        void complete(String status, String text);
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Listener listener;
    private SpeechRecognizer recognizer;
    private boolean listening, stopping, done;
    private final Runnable timeout = () -> complete("timeout", "");
    private final Runnable limit = this::finish;

    SystemSpeech(Listener listener) {
        this.listener = listener;
    }

    private static boolean hasDefault(Context context) {
        if (!SpeechRecognizer.isRecognitionAvailable(context)) return false;
        try {
            // Installed assistants may advertise recognition without a selected system service.
            String service = android.provider.Settings.Secure.getString(
                context.getContentResolver(), "voice_recognition_service");
            return service != null && !service.trim().isEmpty();
        } catch (SecurityException restricted) {
            // Let Android try the default when the OEM hides this setting.
            return true;
        }
    }

    void start(Context context) {
        try {
            if (hasDefault(context)) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(context);
            } else if (Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) {
                recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context);
            } else {
                complete("unavailable", "");
                return;
            }
            recognizer.setRecognitionListener(this);
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            main.postDelayed(timeout, 10000);
            recognizer.startListening(intent);
        } catch (SecurityException denied) {
            complete("denied", "");
        } catch (RuntimeException unavailable) {
            complete("unavailable", "");
        }
    }

    private void ready() {
        if (done || stopping || listening) return;
        listening = true;
        main.removeCallbacks(timeout);
        main.postDelayed(limit, 120000);
        listener.state("recording");
    }

    @Override public void onReadyForSpeech(Bundle params) { ready(); }
    @Override public void onBeginningOfSpeech() { ready(); }

    @Override public void onEndOfSpeech() {
        if (done || stopping) return;
        stopping = true;
        main.removeCallbacks(limit);
        main.removeCallbacks(timeout);
        main.postDelayed(timeout, 15000);
        listener.state("transcribing");
    }

    void finish() {
        if (done || stopping) return;
        // Some vendor services omit the ready callback. Let them return their final result.
        onEndOfSpeech();
        try {
            recognizer.stopListening();
        } catch (RuntimeException error) {
            complete("failed", "");
        }
    }

    @Override public void onResults(Bundle results) {
        ArrayList<String> values = results == null ? null
            : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        String text = values == null || values.isEmpty() || values.get(0) == null ? "" : values.get(0).trim();
        complete(text.isEmpty() ? "empty" : "result", text);
    }

    @Override public void onError(int error) {
        String status;
        switch (error) {
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: status = "denied"; break;
            case SpeechRecognizer.ERROR_AUDIO: status = "microphone"; break;
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
            case SpeechRecognizer.ERROR_TOO_MANY_REQUESTS: status = "busy"; break;
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: status = "network"; break;
            case SpeechRecognizer.ERROR_NO_MATCH:
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: status = "empty"; break;
            case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED:
            case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE: status = "language"; break;
            case SpeechRecognizer.ERROR_CLIENT:
            case SpeechRecognizer.ERROR_SERVER_DISCONNECTED: status = "unavailable"; break;
            default: status = "failed";
        }
        complete(status, "");
    }

    private void complete(String status, String text) {
        if (done) return;
        cancel();
        listener.complete(status, text);
    }

    void cancel() {
        if (done) return;
        done = true;
        main.removeCallbacks(timeout);
        main.removeCallbacks(limit);
        if (recognizer != null) {
            try { recognizer.destroy(); } catch (RuntimeException ignored) {}
            recognizer = null;
        }
    }

    @Override public void onRmsChanged(float rms) {}
    @Override public void onBufferReceived(byte[] buffer) {}
    @Override public void onPartialResults(Bundle partialResults) {}
    @Override public void onEvent(int eventType, Bundle params) {}
}
