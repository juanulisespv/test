package es.ulises.testvoz;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.text.InputType;
import android.view.View;
import android.view.WindowInsets;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;

public final class MainActivity extends Activity {
    private static final int REQUEST_PERMISSIONS = 7;
    private PracticeService service;
    private boolean bound, starting;
    private String pendingMode;
    private EditText username, password;
    private Spinner subject, topic;
    private LinearLayout configuration, exercise, options;
    private TextView status, progress, question, feedback;
    private Button start, review, mix, mixReview, repeat, listen;
    private int displayedQuestion = -1;

    private final ServiceConnection connection = new ServiceConnection() {
        @Override public void onServiceConnected(ComponentName name, IBinder binder) {
            service = ((PracticeService.LocalBinder) binder).service();
            service.observe(MainActivity.this::render);
        }
        @Override public void onServiceDisconnected(ComponentName name) {
            service = null;
            starting = false;
            render();
        }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        ScrollView scroll = new ScrollView(this);
        LinearLayout page = column();
        int padding = dp(20);
        page.setPadding(padding, padding, padding, padding);
        scroll.setFillViewport(true);
        scroll.addView(page);
        if (Build.VERSION.SDK_INT >= 30) {
            scroll.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        }
        setContentView(scroll);

        page.addView(label("Test por voz", 30));
        configuration = column();
        page.addView(configuration);
        configuration.addView(label("Usa el mismo acceso que en la web. Inicia el test aquí antes de bloquear la pantalla.", 16));
        username = new EditText(this);
        username.setSingleLine(true);
        username.setHint("Usuario");
        username.setText("uli");
        username.setContentDescription("Usuario");
        configuration.addView(username);
        password = new EditText(this);
        password.setSingleLine(true);
        password.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        password.setHint("Contraseña");
        password.setContentDescription("Contraseña");
        configuration.addView(password);

        configuration.addView(label("Materia", 16));
        subject = spinner(new String[]{"Todas las materias", "IA", "Filosofía"});
        configuration.addView(subject);
        String[] topics = new String[13];
        topics[0] = "Todos los temas";
        for (int i = 1; i < topics.length; i++) topics[i] = "Tema " + i;
        configuration.addView(label("Tema", 16));
        topic = spinner(topics);
        configuration.addView(topic);
        start = button("Comenzar test", () -> begin("all"));
        review = button("Repasar falladas", () -> begin("review"));
        configuration.addView(start);
        configuration.addView(review);
        mix = button("Mix", () -> begin("mix"));
        mixReview = button("Mix repaso", () -> begin("mix-review"));
        configuration.addView(mix);
        configuration.addView(mixReview);
        configuration.addView(label("Mix y Mix repaso usan toda la materia. Di «detén el test» cuando quieras terminar.", 15));
        subject.setOnItemSelectedListener(new android.widget.AdapterView.OnItemSelectedListener() {
            @Override public void onItemSelected(android.widget.AdapterView<?> parent, View view, int position, long id) {
                updateStartButtons();
            }
            @Override public void onNothingSelected(android.widget.AdapterView<?> parent) {}
        });
        configuration.addView(button("Abrir historial en la web", () ->
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(VoiceApi.SITE + "/#resultados")))));

        status = label("", 17);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        page.addView(status);
        exercise = column();
        page.addView(exercise);
        progress = label("", 15);
        exercise.addView(progress);
        question = label("", 21);
        exercise.addView(question);
        options = column();
        exercise.addView(options);
        feedback = label("", 17);
        feedback.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        exercise.addView(feedback);
        repeat = button("Leer de nuevo", () -> { if (service != null) service.readQuestion(); });
        listen = button("Usar micrófono", () -> { if (service != null) service.listenNow(); });
        exercise.addView(repeat);
        exercise.addView(listen);
        exercise.addView(button("Detener test", () -> { if (service != null) service.stopPractice(); }));
        exercise.addView(label("Puedes decir «creo que es la B», «B de Barcelona», «¿puedes repetir la pregunta?» o «detén el test».", 15));
        render();
    }

    @Override protected void onStart() {
        super.onStart();
        bound = bindService(new Intent(this, PracticeService.class), connection, BIND_AUTO_CREATE);
    }

    @Override protected void onStop() {
        if (service != null) service.observe(null);
        if (bound) unbindService(connection);
        bound = false;
        service = null;
        super.onStop();
    }

    private void begin(String mode) {
        if (password.getText().length() == 0 || username.getText().toString().trim().isEmpty()) {
            status.setText("Introduce el usuario y la contraseña.");
            return;
        }
        pendingMode = mode;
        ArrayList<String> permissions = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            permissions.add(Manifest.permission.RECORD_AUDIO);
        }
        if (Build.VERSION.SDK_INT >= 31 && !getPreferences(MODE_PRIVATE).getBoolean("askedBluetooth", false)
            && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            permissions.add(Manifest.permission.BLUETOOTH_CONNECT);
            getPreferences(MODE_PRIVATE).edit().putBoolean("askedBluetooth", true).apply();
        }
        if (Build.VERSION.SDK_INT >= 33 && !getPreferences(MODE_PRIVATE).getBoolean("askedNotifications", false)
            && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            permissions.add(Manifest.permission.POST_NOTIFICATIONS);
            getPreferences(MODE_PRIVATE).edit().putBoolean("askedNotifications", true).apply();
        }
        if (permissions.isEmpty()) launch();
        else requestPermissions(permissions.toArray(new String[0]), REQUEST_PERMISSIONS);
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != REQUEST_PERMISSIONS) return;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) launch();
        else status.setText("Activa el permiso de micrófono para poder contestar por voz.");
    }

    private void launch() {
        if (starting || (service != null && service.isActive())) return;
        int selection = subject.getSelectedItemPosition();
        Intent intent = new Intent(this, PracticeService.class).setAction(PracticeService.START)
            .putExtra("username", username.getText().toString().trim())
            .putExtra("password", password.getText().toString())
            .putExtra("subject", selection == 1 ? "ia" : selection == 2 ? "filo" : "")
            .putExtra("topic", topic.getSelectedItemPosition() == 0 ? "" : Integer.toString(topic.getSelectedItemPosition()))
            .putExtra("mode", pendingMode);
        try {
            starting = true;
            updateStartButtons();
            status.setText("Preparando el test…");
            startForegroundService(intent);
        } catch (RuntimeException error) {
            starting = false;
            render();
            status.setText("Android no permitió iniciar el test. Pulsa Comenzar test de nuevo.");
        }
    }

    private void render() {
        boolean active = service != null && service.isActive();
        if (service != null) {
            starting = false;
            status.setText(service.status());
        }
        configuration.setVisibility(active ? View.GONE : View.VISIBLE);
        updateStartButtons();
        exercise.setVisibility(active ? View.VISIBLE : View.GONE);
        JSONObject item = service == null ? null : service.question();
        int id = item == null ? -1 : item.optInt("id", -1);
        boolean controls = service != null && service.canControl();
        repeat.setEnabled(controls);
        listen.setEnabled(controls);
        if (id != displayedQuestion) {
            displayedQuestion = id;
            options.removeAllViews();
            question.setText(item == null ? "" : item.optString("stem"));
            JSONArray answers = item == null ? null : item.optJSONArray("options");
            if (answers != null) {
                for (int i = 0; i < answers.length(); i++) {
                    JSONObject choice = answers.optJSONObject(i);
                    String key = choice.optString("key");
                    String text = choice.optString("text");
                    String stripped = text.trim();
                    String shown = stripped.startsWith(key + ".") || stripped.startsWith(key + ")") ? text : key + ". " + text;
                    options.addView(button(shown, () -> { if (service != null) service.answer(key); }));
                }
            }
        }
        for (int i = 0; i < options.getChildCount(); i++) options.getChildAt(i).setEnabled(controls);
        progress.setText(service == null ? "" : service.progress());
        feedback.setText(service == null ? "" : service.feedback());
    }

    private void updateStartButtons() {
        start.setEnabled(!starting);
        review.setEnabled(!starting);
        boolean hasSubject = !starting && subject.getSelectedItemPosition() > 0;
        mix.setEnabled(hasSubject);
        mixReview.setEnabled(hasSubject);
    }

    private LinearLayout column() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }

    private TextView label(String content, int size) {
        TextView view = new TextView(this);
        view.setText(content);
        view.setTextSize(size);
        view.setTextColor(Color.rgb(23, 47, 50));
        view.setPadding(0, dp(7), 0, dp(7));
        return view;
    }

    private Button button(String text, Runnable click) {
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText(text);
        button.setOnClickListener(v -> click.run());
        return button;
    }

    private Spinner spinner(String[] values) {
        Spinner spinner = new Spinner(this);
        ArrayAdapter<String> adapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, values);
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        spinner.setAdapter(adapter);
        return spinner;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
