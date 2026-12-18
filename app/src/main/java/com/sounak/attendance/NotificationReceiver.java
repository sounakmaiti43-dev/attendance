package com.sounak.attendance;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;

public class NotificationReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        SharedPreferences prefs = Notifications.prefs(context);
        if (!prefs.getBoolean(Notifications.KEY_ENABLED, false)) return;
        // Chain the next day's reminder; repeating alarms are deferred too heavily.
        Notifications.rescheduleNext(context);
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(
                android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }

        // Monday = 1 ... Sunday = 7.
        int day = ((Calendar.getInstance().get(Calendar.DAY_OF_WEEK) + 5) % 7) + 1;
        JSONArray names = null;
        try {
            names = new JSONObject(prefs.getString(Notifications.KEY_DAYS, "{}"))
                    .optJSONArray(String.valueOf(day));
        } catch (Exception ignored) {
            // No timetable stored yet.
        }
        if (names == null || names.length() == 0) return;

        StringBuilder list = new StringBuilder();
        for (int i = 0; i < names.length(); i++) {
            if (i > 0) list.append(i == names.length() - 1 ? " and " : ", ");
            list.append(names.optString(i));
        }
        int count = names.length();
        String text = count + (count == 1 ? " class" : " classes")
                + " today: " + list + ". Tap to log attendance.";

        Notifications.ensureChannel(context);

        Intent open = new Intent(context, MainActivity.class);
        open.putExtra("open", "today");
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(context, 4201, open, flags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(context, Notifications.CHANNEL)
                : new Notification.Builder(context);
        builder.setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Classes today")
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(contentIntent)
                .setAutoCancel(true);

        NotificationManager manager =
                (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.notify(4201, builder.build());
    }
}
