package com.sounak.attendance;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.util.Locale;

public class AttendanceWidgetProvider extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] appWidgetIds) {
        for (int id : appWidgetIds) {
            manager.updateAppWidget(id, build(context));
        }
    }

    static void updateAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        ComponentName provider = new ComponentName(context, AttendanceWidgetProvider.class);
        int[] ids = manager.getAppWidgetIds(provider);
        for (int id : ids) {
            manager.updateAppWidget(id, build(context));
        }
    }

    private static RemoteViews build(Context context) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_attendance);
        WidgetData data = load(context);
        views.setTextViewText(R.id.widget_pct, data.percent);
        views.setTextViewText(R.id.widget_sem, data.semester);
        views.setTextViewText(R.id.widget_note, data.note);

        Intent open = new Intent(context, MainActivity.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        views.setOnClickPendingIntent(R.id.widget_root,
                PendingIntent.getActivity(context, 4301, open, flags));
        return views;
    }

    private static WidgetData load(Context context) {
        WidgetData data = new WidgetData();
        File file = new File(context.getFilesDir(), "attendance.json");
        if (!file.exists()) {
            data.note = "Open the app to start";
            return data;
        }
        try (FileInputStream in = new FileInputStream(file);
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);

            JSONObject root = new JSONObject(out.toString("UTF-8"));
            int target = root.optInt("target", 75);
            int active = root.optInt("activeSemester", 1);
            JSONArray semesters = root.optJSONArray("semesters");
            JSONObject semester = semesters != null ? semesters.optJSONObject(active - 1) : null;
            JSONArray subjects = semester != null ? semester.optJSONArray("subjects") : null;

            int attended = 0;
            int held = 0;
            int count = 0;
            if (subjects != null) {
                count = subjects.length();
                for (int i = 0; i < subjects.length(); i++) {
                    JSONObject subject = subjects.optJSONObject(i);
                    if (subject == null) continue;

                    JSONObject base = subject.optJSONObject("base");
                    if (base != null) {
                        attended += base.optInt("a", 0);
                        held += base.optInt("h", 0);
                    } else {
                        attended += subject.optInt("attended", 0);
                        held += subject.optInt("held", 0);
                    }

                    JSONArray log = subject.optJSONArray("log");
                    if (log == null) continue;
                    for (int j = 0; j < log.length(); j++) {
                        JSONObject entry = log.optJSONObject(j);
                        if (entry == null) continue;
                        String status = entry.optString("status",
                                entry.optBoolean("a") ? "present" : "absent");
                        if ("present".equals(status)) {
                            attended++;
                            held++;
                        } else if ("absent".equals(status)) {
                            held++;
                        }
                    }
                }
            }

            data.semester = "Semester " + active + " · " + count
                    + (count == 1 ? " subject" : " subjects");
            if (held > 0) {
                double pct = attended * 100.0 / held;
                data.percent = String.format(Locale.US, "%.1f%%", pct);
                if (pct >= target) {
                    int canMiss = (int) Math.floor(attended * 100.0 / target - held + 1e-9);
                    data.note = canMiss > 0
                            ? "Can skip " + canMiss + (canMiss == 1 ? " class" : " classes")
                            : "No room to miss";
                } else if (target >= 100) {
                    data.note = "Target out of reach";
                } else {
                    int need = (int) Math.ceil(
                            (target * (double) held - 100.0 * attended) / (100.0 - target) - 1e-9);
                    need = Math.max(0, need);
                    data.note = "Attend " + need + (need == 1 ? " class" : " classes") + " to recover";
                }
            } else {
                data.percent = "—";
                data.note = count > 0 ? "No classes logged" : "Add subjects in the app";
            }
        } catch (Exception e) {
            data.percent = "—";
            data.semester = "Attendance";
            data.note = "Open the app";
        }
        return data;
    }

    private static class WidgetData {
        String percent = "—";
        String semester = "Semester 1";
        String note = "Open the app";
    }
}
