package fr.matinbulle.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.Voice;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Matinbulle en APK : la maquette web est embarquée dans assets/www et servie
 * sous une origine https locale, pour que localStorage et le reste du DOM
 * fonctionnent exactement comme dans un navigateur.
 */
public class MainActivity extends Activity {

    /** Hôte fictif intercepté ; jamais résolu sur le réseau. */
    private static final String HOST = "matinbulle.local";
    private static final String RELEASES = "https://github.com/RABI46/matinbulle/releases/latest";
    private static final int EXPORT_BACKUP = 61;
    private static final int IMPORT_BACKUP = 62;
    private static final int BACKUP_LIMIT = 256 * 1024;

    private static final Map<String, String> MIMES = new HashMap<>();

    static {
        MIMES.put("html", "text/html");
        MIMES.put("js", "application/javascript");
        MIMES.put("mjs", "application/javascript");
        MIMES.put("json", "application/json");
        MIMES.put("css", "text/css");
        MIMES.put("svg", "image/svg+xml");
        MIMES.put("png", "image/png");
        MIMES.put("jpg", "image/jpeg");
        MIMES.put("webp", "image/webp");
        MIMES.put("ico", "image/x-icon");
        MIMES.put("woff2", "font/woff2");
        MIMES.put("ttf", "font/ttf");
        MIMES.put("wav", "audio/wav");
        MIMES.put("mp3", "audio/mpeg");
    }

    private WebView web;
    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private Voice ttsVoice;
    private boolean ringing = false;
    private boolean askedFullScreen = false;
    private String pendingBackup;
    private boolean documentPending;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (state != null) {
            pendingBackup = state.getString("pendingBackup");
            documentPending = state.getBoolean("documentPending");
        }

        web = new WebView(this);
        web.setBackgroundColor(0xFF14181D);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        // Les sons doux et les annonces doivent pouvoir démarrer après un geste unique.
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setBlockNetworkLoads(true);
        web.setWebChromeClient(new WebChromeClient());

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !request.isForMainFrame() || !isAppPage(request.getUrl());
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return "GET".equals(request.getMethod()) ? serve(request.getUrl()) : notFound();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!isAppPage(Uri.parse(url))) return;
                view.evaluateJavascript(readAsset("www/bridge.js"), null);
                if (ringing) triggerRingJs();
            }
        });
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");

        setContentView(web);

        tts = new TextToSpeech(this, new TextToSpeech.OnInitListener() {
            @Override
            public void onInit(int status) {
                if (status != TextToSpeech.SUCCESS || tts == null) return;
                ttsVoice = bestFrenchVoice(tts);
                if (ttsVoice != null) {
                    try {
                        tts.setVoice(ttsVoice);
                    } catch (RuntimeException refused) {
                        tts.setLanguage(Locale.FRENCH);
                    }
                } else {
                    tts.setLanguage(Locale.FRENCH);
                }
                tts.setPitch(1f);
                tts.setSpeechRate(0.95f);
                ttsReady = true;
            }
        });

        web.loadUrl("https://" + HOST + "/index.html");

        handleRing(getIntent());

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        } else {
            askFullScreenPermission();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == 1) askFullScreenPermission();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleRing(intent);
    }

    /** Lancée par AlarmReceiver : sonnerie au-dessus du verrouillage, écran allumé. */
    private void handleRing(Intent intent) {
        if (intent == null || !intent.getBooleanExtra(AlarmReceiver.EXTRA_RING, false)) return;
        intent.removeExtra(AlarmReceiver.EXTRA_RING);
        ringing = true;
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // La notification et le son appartiennent à RingService : la page ne
        // fait que montrer l'écran de sonnerie et acquitter le réveil.
        triggerRingJs();
    }

    /**
     * Android 14 ne réserve l'ouverture plein écran qu'aux réveils, et cette
     * permission ne se demande pas comme les autres : elle se donne dans les
     * réglages. Sans elle, le son et la notification partent quand même, mais
     * l'écran de réveil n'apparaît pas par-dessus le verrouillage.
     */
    private void askFullScreenPermission() {
        if (askedFullScreen || ringing || Build.VERSION.SDK_INT < 34) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null || nm.canUseFullScreenIntent()) return;
        askedFullScreen = true;
        new AlertDialog.Builder(this)
                .setTitle(R.string.full_screen_title)
                .setMessage(R.string.full_screen_message)
                .setPositiveButton(R.string.full_screen_open, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        openFullScreenSettings();
                    }
                })
                .setNegativeButton(R.string.full_screen_later, null)
                .show();
    }

    private void openFullScreenSettings() {
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                    Uri.parse("package:" + getPackageName())));
        } catch (RuntimeException missing) {
            try {
                startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + getPackageName())));
            } catch (RuntimeException ignored) {
                // Aucun écran de réglage : la notification reste le recours.
            }
        }
    }

    /**
     * Voix française la plus naturelle disponible : qualité maximale, locale
     * de préférence pour que le réveil parle même sans réseau. Les voix
     * « compact » du système sont celles qui sonnent robotique.
     */
    private Voice bestFrenchVoice(TextToSpeech engine) {
        java.util.Set<Voice> voices;
        try {
            voices = engine.getVoices();
        } catch (RuntimeException missing) {
            return null;
        }
        if (voices == null) return null;
        Voice best = null;
        int bestScore = Integer.MIN_VALUE;
        for (Voice voice : voices) {
            if (voice == null || voice.getLocale() == null) continue;
            if (!"fr".equals(voice.getLocale().getLanguage())) continue;
            String name = voice.getName() == null ? "" : voice.getName().toLowerCase(Locale.ROOT);
            int score = voice.getQuality() * 10;
            if (!voice.isNetworkConnectionRequired()) score += 1001;
            if (name.contains("-frc")) score += 50;
            if (name.contains("compact")) score -= 400;
            if (score > bestScore) {
                bestScore = score;
                best = voice;
            }
        }
        return best;
    }

    private void triggerRingJs() {
        if (web == null) return;
        web.evaluateJavascript("window.matinbulleRing && window.matinbulleRing()", null);
    }

    /** Programme (ou annule, avec at <= 0) la sonnerie déléguée au système. */
    private void scheduleAlarm(long at, String wall, String sound, boolean rise) {
        AlarmReceiver.schedule(this, at, wall, sound, rise);
    }

    private static boolean isLocal(Uri uri) {
        return uri != null && "https".equals(uri.getScheme()) && HOST.equals(uri.getHost())
                && uri.getPort() == -1 && uri.getUserInfo() == null;
    }

    private static boolean isAppPage(Uri uri) {
        if (!isLocal(uri)) return false;
        String path = uri.getPath();
        return "/index.html".equals(path) || "/".equals(path);
    }

    /** Sert un fichier de assets/www, ou une 404 locale pour tout le reste. */
    private WebResourceResponse serve(Uri uri) {
        if (!isLocal(uri)) return notFound();

        String path = uri.getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) path = "/index.html";
        String name = path.startsWith("/") ? path.substring(1) : path;
        if (name.contains("..")) return notFound();

        int dot = name.lastIndexOf('.');
        String ext = dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT);
        String mime = MIMES.containsKey(ext) ? MIMES.get(ext) : "application/octet-stream";

        try {
            InputStream in = getAssets().open("www/" + name);
            WebResourceResponse response = new WebResourceResponse(mime, "utf-8", in);
            if (Build.VERSION.SDK_INT >= 21) {
                Map<String, String> headers = new HashMap<>();
                headers.put("Cache-Control", "no-cache");
                headers.put("X-Content-Type-Options", "nosniff");
                headers.put("Content-Security-Policy", "default-src 'none'; script-src 'self'; "
                        + "style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; "
                        + "media-src 'self' blob:; frame-src 'none'; frame-ancestors 'none'; "
                        + "base-uri 'none'; form-action 'none'");
                response.setResponseHeaders(headers);
            }
            return response;
        } catch (IOException e) {
            return notFound();
        }
    }

    private WebResourceResponse notFound() {
        return new WebResourceResponse(
                "text/plain",
                "utf-8",
                404,
                "Not Found",
                Collections.<String, String>emptyMap(),
                new ByteArrayInputStream("Introuvable".getBytes()));
    }

    private String readAsset(String name) {
        InputStream in = null;
        try {
            in = getAssets().open(name);
            byte[] buffer = new byte[8192];
            StringBuilder out = new StringBuilder();
            int read;
            while ((read = in.read(buffer)) > 0) out.append(new String(buffer, 0, read, "UTF-8"));
            return out.toString();
        } catch (IOException e) {
            return "";
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) {
                    // rien à faire
                }
            }
        }
    }

    /** Pont appelé par bridge.js (synthèse vocale du système, fr-FR). */
    private class Bridge {
        @JavascriptInterface
        public void speak(final String text, final String lang, final float rate) {
            if (text == null || text.trim().isEmpty()) return;
            web.post(new Runnable() {
                @Override
                public void run() {
                    if (!ttsReady || tts == null) return;
                    Locale locale = lang != null && lang.toLowerCase(Locale.ROOT).startsWith("fr")
                            ? Locale.FRENCH
                            : Locale.getDefault();
                    if (ttsVoice != null && "fr".equals(locale.getLanguage())) {
                        tts.setVoice(ttsVoice);
                    } else {
                        tts.setLanguage(locale);
                    }
                    tts.setPitch(1f);
                    tts.setSpeechRate(rate > 0f ? rate : 0.95f);
                    tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "matinbulle");
                }
            });
        }

        @JavascriptInterface
        public void arm(final long at, final String wall, final String sound, final boolean rise) {
            web.post(new Runnable() {
                @Override
                public void run() {
                    scheduleAlarm(at, wall, sound, rise);
                }
            });
        }

        @JavascriptInterface
        public void disarm() {
            web.post(new Runnable() {
                @Override
                public void run() {
                    scheduleAlarm(0, null, null, false);
                }
            });
        }

        @JavascriptInterface
        public void stop() {
            web.post(new Runnable() {
                @Override
                public void run() {
                    if (tts != null) tts.stop();
                }
            });
        }

        /**
         * Vrai : le son du réveil est tenu par RingService, la page ne joue
         * pas sa propre sonnerie. Une seule source, qui survit au balayage de
         * l'application.
         */
        @JavascriptInterface
        public boolean nativeAlarm() {
            return true;
        }

        /** Réveil acquitté : la sonnerie native s'arrête. */
        @JavascriptInterface
        public void ringDone() {
            RingService.stop(MainActivity.this);
        }

        /** État réel des permissions, du volume et du journal (écran Santé). */
        @JavascriptInterface
        public String health() {
            return Health.json(MainActivity.this);
        }

        /** Ouvre le réglage système qui corrige un contrôle en défaut. */
        @JavascriptInterface
        public void openSetting(final String kind) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent intent = null;
                    try {
                        if ("notifications".equals(kind)) {
                            intent = Build.VERSION.SDK_INT >= 26
                                    ? new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                                            .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())
                                    : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                            Uri.parse("package:" + getPackageName()));
                        } else if ("exact".equals(kind) && Build.VERSION.SDK_INT >= 31) {
                            intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                                    Uri.parse("package:" + getPackageName()));
                        } else if ("fullscreen".equals(kind) && Build.VERSION.SDK_INT >= 34) {
                            intent = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                                    Uri.parse("package:" + getPackageName()));
                        } else if ("battery".equals(kind)) {
                            intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                        } else if ("sound".equals(kind)) {
                            intent = new Intent(Settings.ACTION_SOUND_SETTINGS);
                        }
                    } catch (RuntimeException ignored) {
                        intent = null;
                    }
                    if (intent == null) {
                        intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.parse("package:" + getPackageName()));
                    }
                    try {
                        startActivity(intent);
                    } catch (RuntimeException missing) {
                        // Aucun écran de réglage disponible sur cet appareil.
                    }
                }
            });
        }

        /** Sonnerie de test dans deux minutes, application fermée comprise. */
        @JavascriptInterface
        public String testAlarm() {
            return AlarmReceiver.scheduleTest(MainActivity.this);
        }

        /** Impression système du mois (feuille #printSheet de la page). */
        @JavascriptInterface
        public void printPage() {
            web.post(new Runnable() {
                @Override
                public void run() {
                    if (web == null) return;
                    PrintManager print = (PrintManager) getSystemService(PRINT_SERVICE);
                    if (print == null) return;
                    PrintDocumentAdapter adapter = web.createPrintDocumentAdapter("matinbulle");
                    print.print("Matinbulle", adapter, new PrintAttributes.Builder()
                            .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                            .build());
                }
            });
        }

        /** Ouvre uniquement la page officielle dans le navigateur système. */
        @JavascriptInterface
        public void openReleases() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(RELEASES)));
                } catch (RuntimeException ignored) {
                    android.widget.Toast.makeText(MainActivity.this, "Navigateur indisponible.", android.widget.Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void saveBackup(String text) {
            runOnUiThread(() -> launchDocument(true, text));
        }

        @JavascriptInterface
        public void openBackup() {
            runOnUiThread(() -> launchDocument(false, null));
        }

        /** Dernier état affiché par les widgets d'écran d'accueil. */
        @JavascriptInterface
        public void widget(String json) {
            MatinbulleWidget.store(MainActivity.this, json);
            MatinbulleWidget.updateAll(MainActivity.this);
        }
    }

    private void jsCallback(String callback, String argument) {
        if (isFinishing() || isDestroyed() || web == null || !isAppPage(Uri.parse(web.getUrl() == null ? "" : web.getUrl()))) return;
        web.evaluateJavascript("window." + callback + "?.(" + JSONObject.quote(argument) + ")", null);
    }

    private void backupStatus(String message) {
        jsCallback("matinbulleBackupStatus", message);
    }

    private void launchDocument(boolean save, String text) {
        if (documentPending) return;
        if (save && (text == null || text.length() > BACKUP_LIMIT
                || text.getBytes(StandardCharsets.UTF_8).length > BACKUP_LIMIT)) {
            backupStatus("Sauvegarde trop volumineuse.");
            return;
        }
        Intent picker = new Intent(save ? Intent.ACTION_CREATE_DOCUMENT : Intent.ACTION_OPEN_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.setType(save ? "application/json" : "*/*");
        if (save) picker.putExtra(Intent.EXTRA_TITLE, "matinbulle-sauvegarde.json");
        pendingBackup = text;
        documentPending = true;
        try {
            startActivityForResult(picker, save ? EXPORT_BACKUP : IMPORT_BACKUP);
        } catch (RuntimeException missing) {
            pendingBackup = null;
            documentPending = false;
            backupStatus("Sélecteur de fichiers indisponible.");
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putString("pendingBackup", pendingBackup);
        outState.putBoolean("documentPending", documentPending);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != IMPORT_BACKUP && requestCode != EXPORT_BACKUP) return;
        String payload = pendingBackup;
        pendingBackup = null;
        Uri uri = data == null ? null : data.getData();
        if (resultCode != RESULT_OK || uri == null || !"content".equals(uri.getScheme())) {
            documentPending = false;
            backupStatus("Opération annulée.");
            return;
        }
        new Thread(() -> {
            try {
                if (requestCode == EXPORT_BACKUP) {
                    if (payload == null) throw new IOException("Sauvegarde manquante");
                    try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                        if (out == null) throw new IOException("Fichier indisponible");
                        out.write(payload.getBytes(StandardCharsets.UTF_8));
                    }
                    runOnUiThread(() -> {
                        documentPending = false;
                        backupStatus("Sauvegarde enregistrée.");
                    });
                } else {
                    final String restored = readBackup(uri);
                    runOnUiThread(() -> {
                        documentPending = false;
                        if (isFinishing() || isDestroyed()) return;
                        new AlertDialog.Builder(this)
                                .setTitle("Restaurer la sauvegarde ?")
                                .setMessage("Les réglages, profils et étoiles actuels seront remplacés si le fichier est valide.")
                                .setNegativeButton("Annuler", (dialog, which) -> backupStatus("Restauration annulée."))
                                .setPositiveButton("Restaurer", (dialog, which) -> jsCallback("matinbulleRestoreBackup", restored))
                                .show();
                    });
                }
            } catch (IOException | RuntimeException error) {
                runOnUiThread(() -> {
                    documentPending = false;
                    backupStatus("Impossible de lire ou d’enregistrer ce fichier (limite : 256 Kio).");
                });
            }
        }, "matinbulle-documents").start();
    }

    private String readBackup(Uri uri) throws IOException {
        try (InputStream in = getContentResolver().openInputStream(uri);
                ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            if (in == null) throw new IOException("Fichier indisponible");
            byte[] buf = new byte[8192];
            int count;
            while ((count = in.read(buf)) != -1) {
                if (out.size() + count > BACKUP_LIMIT) throw new IOException("Fichier trop volumineux");
                out.write(buf, 0, count);
            }
            String text = StandardCharsets.UTF_8.newDecoder()
                    .decode(java.nio.ByteBuffer.wrap(out.toByteArray())).toString();
            return text.startsWith("\uFEFF") ? text.substring(1) : text;
        }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onPause() {
        if (tts != null) tts.stop();
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override
    protected void onDestroy() {
        if (tts != null) {
            tts.stop();
            tts.shutdown();
            tts = null;
        }
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
