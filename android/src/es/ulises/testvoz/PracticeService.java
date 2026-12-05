package es.ulises.testvoz;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.os.Binder;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.util.ArrayList;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

public final class PracticeService extends Service {
    static final String START = "es.ulises.testvoz.START";
    private static final String STOP = "es.ulises.testvoz.STOP";
    private static final String CHANNEL = "practice";
    private static final int NOTICE = 1;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final IBinder binder = new LocalBinder();
    private Runnable observer;
    private PowerManager.WakeLock wakeLock;
    private AudioManager audioManager;
    private boolean routed;
    private int previousAudioMode;
    private VoiceApi api;
    private Future<?> pending;
    private File playingFile;
    private MediaPlayer player;
    private SpeechRecognizer recognizer;
    private Runnable recognitionTimeout;
    private TextToSpeech tts;
    private boolean voiceReady;
    private Runnable afterFeedback;
    private String utteranceId;
    private JSONArray questions;
    private int attemptId, index, hits, generation, round, registeredIndex;
    private String mode, selectedSubject, selectedTopic;
    private String pendingChoice;
    private boolean active, saving, settling;
    private String message = "Elige la materia y el tema para empezar.";
    private String correction = "";

    final class LocalBinder extends Binder {
        PracticeService service() { return PracticeService.this; }
    }

    @Override public IBinder onBind(Intent intent) { return binder; }

    @Override public void onCreate() {
        super.onCreate();
        audioManager = getSystemService(AudioManager.class);
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Test en curso", NotificationManager.IMPORTANCE_LOW);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
        tts = new TextToSpeech(this, result -> {
            if (result != TextToSpeech.SUCCESS || tts == null) return;
            voiceReady = tts.setLanguage(Locale.forLanguageTag("es-ES")) >= TextToSpeech.LANG_AVAILABLE;
        });
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) {}
            @Override public void onDone(String id) { main.post(() -> finishFeedback(id)); }
            @Override public void onError(String id) { main.post(() -> finishFeedback(id)); }
        });
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        if (STOP.equals(intent.getAction())) {
            stopPractice();
            return START_NOT_STICKY;
        }
        if (!START.equals(intent.getAction()) || active) return START_NOT_STICKY;

        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            report("Concede permiso al micrófono para comenzar.");
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        String username = intent.getStringExtra("username");
        String password = intent.getStringExtra("password");
        if (username == null || username.isEmpty() || password == null || password.isEmpty()) {
            report("Introduce el usuario y la contraseña de Test por voz.");
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        api = new VoiceApi(username, password);
        active = true;
        message = "Preparando el test…";
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                startForeground(NOTICE, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                    | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTICE, notification());
            }
        } catch (RuntimeException error) {
            finish("Android no permitió iniciar el micrófono. Abre la app y vuelve a comenzar el test.");
            return START_NOT_STICKY;
        }
        wakeLock = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,
            "TestPorVoz:practice");
        wakeLock.acquire(2 * 60 * 60 * 1000L);
        mode = intent.getStringExtra("mode");
        if (mode == null) mode = "all";
        selectedSubject = intent.getStringExtra("subject");
        selectedTopic = intent.getStringExtra("topic");
        round = 0;
        startRound();
        return START_NOT_STICKY;
    }

    private boolean isMix() { return "mix".equals(mode) || "mix-review".equals(mode); }

    private void startRound() {
        questions = null;
        pendingChoice = null;
        correction = "";
        report(round == 0 ? "Preparando el test…" : "Preparando la siguiente vuelta…");
        try {
            JSONObject body = new JSONObject()
                .put("subject", nullable(selectedSubject))
                .put("topic", isMix() ? JSONObject.NULL : nullable(selectedTopic))
                .put("mode", mode);
            VoiceApi client = api;
            submit(() -> client.post("attempt", body), result -> {
                attemptId = result.optInt("id");
                questions = result.optJSONArray("questions");
                registeredIndex = -1;
                index = 0;
                hits = 0;
                round++;
                settling = false;
                if (question() == null) finish("No hay preguntas para esta selección.");
                else readQuestion();
            }, error -> finish("No se pudo comenzar. " + explain(error)));
        } catch (Exception error) {
            finish("No se pudo preparar el test.");
        }
    }

    private static Object nullable(String value) {
        return value == null || value.isEmpty() ? JSONObject.NULL : value;
    }

    private Notification notification() {
        int flags = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent open = PendingIntent.getActivity(this, 1, new Intent(this, MainActivity.class), flags);
        Intent stopIntent = new Intent(this, PracticeService.class).setAction(STOP);
        PendingIntent stop = PendingIntent.getService(this, 2, stopIntent, flags);
        return new Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Test por voz")
            .setContentText(message)
            .setContentIntent(open)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .addAction(new Notification.Action.Builder(null, "Detener test", stop).build())
            .build();
    }

    private void report(String text) {
        message = text;
        if (active) getSystemService(NotificationManager.class).notify(NOTICE, notification());
        notifyObserver();
    }

    void observe(Runnable listener) {
        observer = listener;
        notifyObserver();
    }

    private void notifyObserver() { if (observer != null) observer.run(); }
    boolean isActive() { return active; }
    boolean canControl() { return active && !saving && !settling && question() != null; }
    String status() { return message; }
    String feedback() { return correction; }
    JSONObject question() { return questions == null ? null : questions.optJSONObject(index); }
    String progress() {
        if (question() == null) return "";
        String prefix = isMix() ? ("mix-review".equals(mode) ? "Mix repaso" : "Mix") + " · Vuelta " + round + " · " : "";
        return prefix + "Pregunta " + (index + 1) + " de " + questions.length() + " · " + hits + " aciertos";
    }

    void readQuestion() {
        JSONObject item = question();
        if (!canControl() || item == null) return;
        stopStage();
        correction = "";
        report("Preparando la lectura…");
        VoiceApi client = api;
        int questionIndex = index;
        int currentAttempt = attemptId;
        boolean present = "mix".equals(mode) && registeredIndex != index;
        submit(() -> {
            if (present) {
                client.post("present", new JSONObject().put("attempt", currentAttempt).put("position", questionIndex));
            }
            File file = File.createTempFile("test-voz-", ".mp3", getCacheDir());
            try {
                client.speech(item.getInt("id"), file);
                return file;
            } catch (Exception error) {
                file.delete();
                throw error;
            }
        }, file -> {
            if (present) registeredIndex = questionIndex;
            playQuestion(file);
        }, error -> {
            report("No se pudo leer. " + explain(error));
            scheduleListen(700);
        });
    }

    private void playQuestion(File file) {
        playingFile = file;
        final int token = generation;
        try {
            player = new MediaPlayer();
            player.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
            player.setDataSource(file.getAbsolutePath());
            player.setOnPreparedListener(media -> {
                if (token != generation) return;
                try {
                    media.start();
                    report("Leyendo pregunta…");
                } catch (RuntimeException error) {
                    audioFailed();
                }
            });
            player.setOnCompletionListener(media -> {
                if (token != generation) return;
                releasePlayer();
                report("Preparado para escuchar.");
                sayFeedback("Puedes contestar ahora.", () -> scheduleListen(150));
            });
            player.setOnErrorListener((media, what, extra) -> {
                if (token == generation) audioFailed();
                return true;
            });
            player.prepareAsync();
        } catch (Exception error) {
            audioFailed();
        }
    }

    private void audioFailed() {
        releasePlayer();
        report("No se pudo reproducir la pregunta. Puedes pedir que la repita.");
        scheduleListen(600);
    }

    private void releasePlayer() {
        if (player != null) {
            player.release();
            player = null;
        }
        if (playingFile != null) {
            playingFile.delete();
            playingFile = null;
        }
    }

    private void scheduleListen(long delay) {
        int token = generation;
        main.postDelayed(() -> { if (active && generation == token) startListening(0); }, delay);
    }

    void listenNow() {
        if (!canControl()) return;
        stopStage();
        startListening(0);
    }

    private void startListening(int errors) {
        if (!canControl()) return;
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            report("Android no tiene un servicio de reconocimiento de voz disponible.");
            return;
        }
        int token = ++generation;
        long startedAt = SystemClock.elapsedRealtime();
        if (!routed) routeHeadset();
        try {
            if (recognizer == null) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(this);
                report("Activando el micrófono…");
            }
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) {
                    if (token == generation) report("Escuchando…");
                }
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float rms) {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onEndOfSpeech() {}
                @Override public void onPartialResults(Bundle partial) {}
                @Override public void onEvent(int type, Bundle params) {}
                @Override public void onError(int error) {
                    if (token != generation) return;
                    if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                        stopStage();
                        report("Android ha interrumpido el permiso del micrófono. Vuelve a abrir la app.");
                        return;
                    }
                    boolean normal = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT;
                    boolean endedImmediately = SystemClock.elapsedRealtime() - startedAt < 800;
                    retryListening(token, normal && !endedImmediately ? 0 : errors + 1, false);
                }
                @Override public void onResults(Bundle result) {
                    if (token != generation) return;
                    ArrayList<String> readings = result.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    String command = readings == null || readings.isEmpty() ? null : VoiceCommand.parse(readings.get(0));
                    if (!usableCommand(command)) command = null;
                    if (command != null) {
                        for (String phrase : readings) {
                            String alternative = VoiceCommand.parse(phrase);
                            if (usableCommand(alternative) && !command.equals(alternative)) {
                                command = null;
                                break;
                            }
                        }
                    }
                    if (VoiceCommand.REPEAT.equals(command)) readQuestion();
                    else if (VoiceCommand.STOP.equals(command)) stopPractice();
                    else if (command != null) answer(command);
                    else {
                        report("Respuesta poco clara. Di, por ejemplo, «B de Barcelona».");
                        retryListening(token, 0, false);
                    }
                }
            });
            Intent config = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "es-ES")
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
            recognitionTimeout = () -> retryListening(token, errors + 1, true);
            main.postDelayed(recognitionTimeout, 20000);
            recognizer.startListening(config);
        } catch (RuntimeException error) {
            retryListening(token, errors + 1, true);
        }
    }

    private boolean usableCommand(String command) {
        return command != null && (VoiceCommand.REPEAT.equals(command) || VoiceCommand.STOP.equals(command) || validChoice(command));
    }

    private void retryListening(int token, int errors, boolean resetRecognizer) {
        if (token != generation) return;
        int current = ++generation;
        clearRecognitionTimeout();
        if (errors >= 3) {
            stopStage();
            report("El reconocimiento se interrumpió. Abre la app y pulsa Usar micrófono.");
            return;
        }
        if (resetRecognizer) destroyRecognizer();
        // Normal platform callbacks end this utterance. Keep the recognizer and Bluetooth route.
        main.postDelayed(() -> {
            if (active && generation == current) startListening(errors);
        }, errors == 0 ? 350 : errors * 900L);
    }

    private void clearRecognitionTimeout() {
        if (recognitionTimeout != null) main.removeCallbacks(recognitionTimeout);
        recognitionTimeout = null;
    }

    private void destroyRecognizer() {
        if (recognizer == null) return;
        recognizer.destroy();
        recognizer = null;
    }

    private void routeHeadset() {
        if (Build.VERSION.SDK_INT < 31 || checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT)
            != PackageManager.PERMISSION_GRANTED) return;
        for (AudioDeviceInfo device : communicationDevices()) {
            int type = device.getType();
            if (type != AudioDeviceInfo.TYPE_BLUETOOTH_SCO && type != AudioDeviceInfo.TYPE_BLE_HEADSET) continue;
            try {
                previousAudioMode = audioManager.getMode();
                audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
                routed = audioManager.setCommunicationDevice(device);
            } catch (RuntimeException ignored) {
                // Android can still use its default input if explicit routing is unavailable.
            } finally {
                if (!routed) restoreAudioMode();
            }
            return;
        }
    }

    private java.util.List<AudioDeviceInfo> communicationDevices() {
        try {
            return audioManager.getAvailableCommunicationDevices();
        } catch (RuntimeException ignored) {
            return java.util.Collections.emptyList();
        }
    }

    private void restoreAudioMode() {
        try { audioManager.setMode(previousAudioMode); } catch (RuntimeException ignored) {}
    }

    private void clearHeadsetRoute() {
        if (!routed || Build.VERSION.SDK_INT < 31) return;
        routed = false;
        try {
            audioManager.clearCommunicationDevice();
        } catch (RuntimeException ignored) {
            // The headset may have been disconnected.
        } finally {
            restoreAudioMode();
        }
    }

    private boolean validChoice(String choice) {
        if (pendingChoice != null && !pendingChoice.equals(choice)) return false;
        JSONObject question = question();
        JSONArray options = question == null ? null : question.optJSONArray("options");
        if (options == null) return false;
        for (int i = 0; i < options.length(); i++) {
            if (choice.equals(options.optJSONObject(i).optString("key"))) return true;
        }
        return false;
    }

    void answer(String choice) {
        if (!canControl() || !validChoice(choice)) return;
        stopStage();
        pendingChoice = choice;
        saving = true;
        report("Registrando la respuesta " + choice + "…");
        try {
            JSONObject body = new JSONObject().put("attempt", attemptId).put("position", index).put("selected", choice);
            VoiceApi client = api;
            submit(() -> client.post("answer", body), result -> {
                saving = false;
                settling = true;
                pendingChoice = null;
                boolean right = result.optBoolean("correct");
                if (right) hits++;
                String verdict = right ? "Correcto." : "Incorrecto.";
                correction = verdict + "\n" + result.optString("solution");
                report("Respuesta corregida.");
                sayFeedback(verdict, () -> {
                    index++;
                    if (question() == null && isMix()) {
                        startRound();
                    } else if (question() == null) {
                        String summary = "Test finalizado. " + hits + " aciertos de " + questions.length() + ".";
                        report(summary);
                        sayFeedback(summary, () -> finish(summary));
                    } else {
                        settling = false;
                        readQuestion();
                    }
                });
            }, error -> {
                saving = false;
                report("No se pudo confirmar la respuesta. Repite la misma letra. " + explain(error));
                scheduleListen(650);
            });
        } catch (Exception error) {
            saving = false;
            report("No se pudo preparar la respuesta.");
        }
    }

    private void sayFeedback(String text, Runnable next) {
        int token = generation;
        if (!voiceReady) {
            main.postDelayed(() -> { if (active && generation == token) next.run(); }, 1200);
            return;
        }
        utteranceId = "feedback-" + token + "-" + System.nanoTime();
        afterFeedback = next;
        String id = utteranceId;
        if (tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.ERROR) {
            finishFeedback(id);
        } else {
            main.postDelayed(() -> finishFeedback(id), 4500);
        }
    }

    private void finishFeedback(String id) {
        if (id == null || !id.equals(utteranceId) || afterFeedback == null) return;
        Runnable next = afterFeedback;
        afterFeedback = null;
        utteranceId = null;
        if (voiceReady) tts.stop();
        int token = generation;
        main.postDelayed(() -> { if (active && generation == token) next.run(); }, 400);
    }

    private interface Task<T> { T run() throws Exception; }
    private interface Result<T> { void accept(T value); }

    private <T> void submit(Task<T> task, Result<T> completed, Result<Exception> failed) {
        int token = generation;
        pending = network.submit(() -> {
            try {
                T result = task.run();
                main.post(() -> {
                    if (active && token == generation) {
                        pending = null;
                        completed.accept(result);
                    } else if (result instanceof File) {
                        ((File) result).delete();
                    }
                });
            } catch (Exception error) {
                main.post(() -> {
                    if (active && token == generation) {
                        pending = null;
                        failed.accept(error);
                    }
                });
            }
        });
    }

    private static String explain(Exception e) {
        return e.getMessage() == null ? "Comprueba la conexión." : e.getMessage();
    }

    private void stopStage() {
        generation++;
        if (pending != null) {
            pending.cancel(true);
            pending = null;
        }
        clearRecognitionTimeout();
        destroyRecognizer();
        clearHeadsetRoute();
        releasePlayer();
        utteranceId = null;
        afterFeedback = null;
        if (voiceReady) tts.stop();
    }

    void stopPractice() {
        finish("Test detenido. Las respuestas confirmadas están en el historial.");
    }

    private void finish(String text) {
        active = false;
        saving = false;
        settling = false;
        stopStage();
        questions = null;
        api = null;
        pendingChoice = null;
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        wakeLock = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        report(text);
        stopSelf();
    }

    @Override public void onDestroy() {
        stopStage();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (tts != null) tts.shutdown();
        network.shutdownNow();
        main.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
