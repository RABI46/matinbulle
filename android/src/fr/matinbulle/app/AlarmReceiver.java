package fr.matinbulle.app;

import android.app.AlarmManager;
import org.json.JSONArray;
import org.json.JSONException;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import java.util.Calendar;
import java.util.TimeZone;

/**
 * Déclenché par AlarmManager : confie la sonnerie à RingService. Le son ne
 * peut pas venir d'ici — un receiver ne tient pas plusieurs minutes, et
 * l'activité ne peut plus être ouverte depuis l'arrière-plan.
 */
public class AlarmReceiver extends BroadcastReceiver {

    static final String EXTRA_RING = "matinbulle.ring";
    static final String CHANNEL = "reveil";
    static final String MISSED_CHANNEL = "reveil-manque";
    static final int MISSED_ID = 8;
    static final int REQUEST = 7;
    /** Test de deux minutes : ne touche ni à l'instant ni à l'heure programmés. */
    static final int REQUEST_TEST = 8;
    static final String EXTRA_TEST = "matinbulle.test";
    /** Fenêtre de rattrapage, alignée sur GRACE dans app.js (10 min). */
    static final long GRACE = 10 * 60_000L;

    /** Instant (ms epoch) confié au système, conservé pour survivre au redémarrage. */
    private static final String PREFS = "matinbulle";
    private static final String KEY_AT = "armedAt";
    /** Heure murale visée « yyyy-MM-ddTHH:mm » : un instant absolu ne dit pas de quelle heure il s'agit. */
    private static final String KEY_WALL = "armedWall";
    /** Sonnerie choisie et montée en volume, retenues avec l'alarme. */
    private static final String KEY_SOUND = "armedSound";
    private static final String KEY_RISE = "armedRise";
    private static final String KEY_EFFECTIVE_INSTANT = "armedAbsolute";
    private static final String KEY_QUEUE = "armedQueue";
    private static final String EXTRA_ARMED_AT = "matinbulle.armedAt";

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Réserve les occurrences suivantes même si l’interface n’est plus ouverte. */
    static void schedulePlan(Context context, long at, String wall, String resume, String sound, boolean rise) {
        prefs(context).edit().putBoolean(KEY_EFFECTIVE_INSTANT, true)
                .putString(KEY_QUEUE, at > 0 && resume != null && resume.length() <= 240 ? resume : "[]").apply();
        schedule(context, at, wall, sound, rise);
    }

    static void schedule(Context context, long at, String wall, String sound, boolean rise) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Intent intent = new Intent(context, AlarmReceiver.class).putExtra(EXTRA_ARMED_AT, at);
        PendingIntent ring = PendingIntent.getBroadcast(context, REQUEST, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        SharedPreferences prefs = prefs(context);
        if (at <= 0) {
            am.cancel(ring);
            prefs.edit().remove(KEY_AT).remove(KEY_WALL).remove(KEY_QUEUE).apply();
            RingLog.add(context, "DISARM", null);
            return;
        }
        prefs.edit().putLong(KEY_AT, at).putString(KEY_WALL, wall)
                .putString(KEY_SOUND, sound).putBoolean(KEY_RISE, rise).apply();
        try {
            am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, null), ring);
            RingLog.add(context, "ARM", hourOf(wall));
        } catch (SecurityException refused) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring);
            RingLog.add(context, "INEXACT", hourOf(wall));
        }
    }

    static long atAfterBoot(Context context) {
        long at = armedAt(context);
        if (prefs(context).getBoolean(KEY_EFFECTIVE_INSTANT, false)) return at;
        long legacy = resolveWall(armedWall(context));
        return legacy > 0 ? legacy : at;
    }

    static void finishOccurrence(Context context, long now) {
        long resume = 0;
        String wall = null;
        JSONArray remaining = new JSONArray();
        try {
            JSONArray queue = new JSONArray(prefs(context).getString(KEY_QUEUE, "[]"));
            for (int i = 0; i < Math.min(queue.length(), 2); i++) {
                JSONArray entry = queue.optJSONArray(i);
                if (entry == null || entry.optLong(0) <= now) continue;
                if (resume == 0) {
                    resume = entry.optLong(0);
                    wall = entry.optString(1);
                } else {
                    remaining.put(entry);
                }
            }
        } catch (JSONException invalidQueue) {
            RingLog.add(context, "BLOCKED", "file de réveils illisible");
        }
        schedulePlan(context, resume, wall, remaining.toString(), armedSound(context), armedRise(context));
    }

    /** Sonnerie choisie pour le réveil ("bulles" par défaut). */
    static String armedSound(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(KEY_SOUND, "bulles");
    }

    /** Le son doit-il monter progressivement ? */
    static boolean armedRise(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getBoolean(KEY_RISE, true);
    }

    /**
     * Sonnerie de test dans deux minutes, même application fermée. Elle a son
     * propre PendingIntent : elle ne remplace pas le réveil du lendemain.
     */
    static String scheduleTest(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return "{\"status\":\"failed\"}";
        Intent intent = new Intent(context, AlarmReceiver.class).putExtra(EXTRA_TEST, true);
        PendingIntent ring = PendingIntent.getBroadcast(context, REQUEST_TEST, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        long at = System.currentTimeMillis() + 2 * 60_000L;
        String status = "exact";
        try {
            am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, null), ring);
        } catch (SecurityException refused) {
            try {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring);
                status = "approximate";
            } catch (RuntimeException failed) {
                return "{\"status\":\"failed\"}";
            }
        }
        RingLog.add(context, "TEST", status.equals("exact") ? "dans 2 min" : "horaire approximatif");
        return "{\"status\":\"" + status + "\",\"at\":" + at + "}";
    }

    /** Instant encore confié au système (0 = rien de programmé). */
    static long armedAt(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(KEY_AT, 0);
    }

    /** Heure murale encore confiée au système (null = inconnue, ancienne version). */
    static String armedWall(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_WALL, null);
    }

    /**
     * Instant réel de l'heure murale mémorisée, rapportée au fuseau courant de
     * l'appareil (0 si illisible). La page a déjà choisi la date et l'heure ;
     * ici on ne fait que les reconvertir, heure d'été comprise.
     */
    static long resolveWall(String wall) {
        if (wall == null) return 0;
        String[] dateAndTime = wall.split("T");
        if (dateAndTime.length != 2) return 0;
        String[] ymd = dateAndTime[0].split("-");
        String[] hm = dateAndTime[1].split(":");
        if (ymd.length != 3 || hm.length != 2) return 0;
        try {
            Calendar calendar = Calendar.getInstance(TimeZone.getDefault());
            calendar.clear();
            calendar.set(Integer.parseInt(ymd[0]), Integer.parseInt(ymd[1]) - 1,
                    Integer.parseInt(ymd[2]), Integer.parseInt(hm[0]), Integer.parseInt(hm[1]), 0);
            return calendar.getTimeInMillis();
        } catch (NumberFormatException bad) {
            return 0;
        }
    }

    /** « 2026-11-25T07:15 » -> « 07:15 ». */
    static String hourOf(String wall) {
        if (wall == null) return null;
        int sep = wall.indexOf('T');
        return sep < 0 || sep + 1 >= wall.length() ? null : wall.substring(sep + 1);
    }

    /**
     * Réveil tombé pendant que l'appareil était éteint : au redémarrage on
     * prévient au lieu de laisser le réveil disparaître en silence. Une
     * sonnerie immédiate est hors de portée depuis un boot (lancer une
     * activité en arrière-plan est bloqué) : c'est une notification.
     */
    static void notifyMissed(Context context, String wall) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                    MISSED_CHANNEL, "Réveil manqué", NotificationManager.IMPORTANCE_DEFAULT);
            channel.setDescription("Réveil tombé pendant que le téléphone était éteint");
            nm.createNotificationChannel(channel);
        }
        Intent open = new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent screen = PendingIntent.getActivity(context, MISSED_ID, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(context, MISSED_CHANNEL)
                : new Notification.Builder(context);
        RingLog.add(context, "MISSED", hourOf(wall));
        String hour = hourOf(wall);
        builder.setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                .setContentTitle("Réveil manqué")
                .setContentText(hour == null
                        ? "Le réveil a sonné pendant que le téléphone était éteint."
                        : "Le réveil de " + hour + " a sonné pendant que le téléphone était éteint.")
                .setCategory(Notification.CATEGORY_ALARM)
                .setPriority(Notification.PRIORITY_DEFAULT)
                .setAutoCancel(true)
                .setContentIntent(screen);
        nm.notify(MISSED_ID, builder.build());
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        boolean test = intent != null && intent.getBooleanExtra(EXTRA_TEST, false);
        long current = armedAt(context);
        if (!test && (current <= 0
                || (intent != null && intent.getLongExtra(EXTRA_ARMED_AT, current) != current))) return;
        String wall = test ? null : armedWall(context);
        String sound = armedSound(context);
        boolean rise = armedRise(context);
        if (!test) {
            try {
                finishOccurrence(context, System.currentTimeMillis());
            } catch (RuntimeException failed) {
                RingLog.add(context, "BLOCKED", "réveil suivant");
            }
        }
        try {
            // Une alarme exacte autorise le démarrage d'un service de premier
            // plan depuis l'arrière-plan : c'est lui qui porte le son.
            RingService.start(context, wall, sound, rise);
            RingLog.add(context, test ? "TEST_FIRE" : "FIRE", test ? "test" : hourOf(wall));
        } catch (RuntimeException refused) {
            RingLog.add(context, "BLOCKED", test ? "test" : hourOf(wall));
            // Service refusé par le système : au moins la notification, et
            // l'écran de réveil si l'ouverture est acceptée.
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(RingService.NOTIFICATION_ID, RingService.notification(context, wall, false));
            Intent open = new Intent(context, MainActivity.class)
                    .putExtra(EXTRA_RING, true)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                            | Intent.FLAG_ACTIVITY_CLEAR_TOP
                            | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            try {
                context.startActivity(open);
            } catch (RuntimeException blocked) {
                // Arrière-plan verrouillé : la notification reste le seul recours.
            }
        }
    }
}
