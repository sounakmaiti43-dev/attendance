package com.sounak.attendance;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import java.util.Calendar;

/**
 * Schedules one daily reminder. The JavaScript side supplies the subject names
 * for each weekday, so the receiver does not need to parse the attendance file.
 */
final class Notifications {

    static final String PREFS = "attendance_prefs";
    static final String KEY_ENABLED = "notify_enabled";
    static final String KEY_TIME = "notify_time";
    static final String KEY_DAYS = "notify_days";
    static final String CHANNEL = "class_reminders";
    private static final int ALARM_ID = 4102;

    private Notifications() {}

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static void sync(Context context, boolean enabled, String time, String daysJson) {
        prefs(context).edit()
                .putBoolean(KEY_ENABLED, enabled)
                .putString(KEY_TIME, time)
                .putString(KEY_DAYS, daysJson)
                .apply();

        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        PendingIntent pending = pending(context);
        alarms.cancel(pending);
        if (!enabled) return;
        scheduleNext(context, alarms, time, pending);
    }

    static void reschedule(Context context) {
        SharedPreferences p = prefs(context);
        if (p.getBoolean(KEY_ENABLED, false)) {
            sync(context, true, p.getString(KEY_TIME, "08:00"),
                    p.getString(KEY_DAYS, "{}"));
        }
    }

    /** Queues tomorrow's reminder after today's notification has fired. */
    static void rescheduleNext(Context context) {
        SharedPreferences p = prefs(context);
        if (!p.getBoolean(KEY_ENABLED, false)) return;
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        long at = nextTrigger(p.getString(KEY_TIME, "08:00"));
        // We are rescheduling right after a fire, so always target the next day.
        if (at - System.currentTimeMillis() < 300000L) at += 86400000L;
        scheduleAt(alarms, at, pending(context));
    }

    private static void scheduleNext(Context context, AlarmManager alarms,
                                     String time, PendingIntent pending) {
        scheduleAt(alarms, nextTrigger(time), pending);
    }

    private static void scheduleAt(AlarmManager alarms, long at, PendingIntent pending) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                if (alarms.canScheduleExactAlarms()) {
                    alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
                } else {
                    alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
            } else {
                alarms.setExact(AlarmManager.RTC_WAKEUP, at, pending);
            }
        } catch (SecurityException e) {
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
        }
    }

    private static PendingIntent pending(Context context) {
        Intent intent = new Intent(context, NotificationReceiver.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getBroadcast(context, ALARM_ID, intent, flags);
    }

    private static long nextTrigger(String time) {
        int hour = 8;
        int minute = 0;
        try {
            String[] parts = time.split(":");
            hour = Math.max(0, Math.min(23, Integer.parseInt(parts[0])));
            minute = Math.max(0, Math.min(59, Integer.parseInt(parts[1])));
        } catch (Exception ignored) {
            // Keep the 08:00 default.
        }
        Calendar cal = Calendar.getInstance();
        cal.set(Calendar.HOUR_OF_DAY, hour);
        cal.set(Calendar.MINUTE, minute);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        if (cal.getTimeInMillis() <= System.currentTimeMillis()) {
            cal.add(Calendar.DAY_OF_YEAR, 1);
        }
        return cal.getTimeInMillis();
    }

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager =
                (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL, "Class reminders", NotificationManager.IMPORTANCE_DEFAULT);
        channel.setDescription("A short reminder on days you have classes.");
        manager.createNotificationChannel(channel);
    }
}
