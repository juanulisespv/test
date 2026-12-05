package es.ulises.testvoz;

import android.util.Base64;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

final class VoiceApi {
    static final String SITE = "https://test-dun-iota-14.vercel.app";
    private final String authorization;

    VoiceApi(String username, String password) {
        authorization = "Basic " + Base64.encodeToString(
            (username + ":" + password).getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
    }

    JSONObject post(String route, JSONObject payload) throws Exception {
        try (InputStream input = open(route, payload)) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            copy(input, output, 4_500_000);
            return new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
        }
    }

    void speech(int questionId, File file) throws Exception {
        JSONObject body = new JSONObject().put("id", questionId).put("voice", "marin");
        try (InputStream input = open("speech", body); FileOutputStream output = new FileOutputStream(file)) {
            copy(input, output, 4_500_000);
        }
    }

    private InputStream open(String route, JSONObject payload) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(SITE + "/api/" + route).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(route.equals("speech") ? 100000 : 15000);
        connection.setRequestMethod("POST");
        connection.setRequestProperty("Authorization", authorization);
        connection.setRequestProperty("Origin", SITE);
        connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        connection.setDoOutput(true);
        byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
        connection.setFixedLengthStreamingMode(bytes.length);
        try {
            try (java.io.OutputStream output = connection.getOutputStream()) {
                output.write(bytes);
            }
            int status = connection.getResponseCode();
            if (status < 200 || status >= 300) {
                String message = status == 401 ? "Usuario o contraseña incorrectos." : "El servidor devolvió HTTP " + status + ".";
                try (InputStream error = connection.getErrorStream()) {
                    if (error != null) {
                        ByteArrayOutputStream output = new ByteArrayOutputStream();
                        copy(error, output, 8192);
                        String detail = new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8)).optString("error");
                        if (!detail.isEmpty() && status != 401) message = detail;
                    }
                } catch (Exception ignored) {
                    // Preserve the HTTP status when the server does not send JSON.
                }
                throw new IOException(message);
            }
            return new java.io.FilterInputStream(connection.getInputStream()) {
                @Override public void close() throws IOException {
                    try { super.close(); } finally { connection.disconnect(); }
                }
            };
        } catch (Exception error) {
            connection.disconnect();
            throw error;
        }
    }

    private static void copy(InputStream input, java.io.OutputStream output, int limit) throws IOException {
        byte[] buffer = new byte[16384];
        int total = 0;
        int count;
        while ((count = input.read(buffer)) != -1) {
            total += count;
            if (total > limit) throw new IOException("La respuesta supera el tamaño admitido.");
            output.write(buffer, 0, count);
        }
    }
}
