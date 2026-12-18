# Attendance

An offline Android app for tracking attendance across **8 semesters**, with a
weekly timetable, one-tap class marking, a calendar you can edit, and a bunk
calculator that tells you how many classes you can still skip.

![Today screen](docs/today.png)

## What's new in v2

- **Timetable per subject** — give every subject its weekly day + period slots
  and they appear automatically on the Today screen.
- **One-tap marking** — present, absent or **cancelled** (cancelled classes do
  not count as held).
- **Editable log + calendar** — tap any day to fix a mistake or backfill a class
  you forgot to mark.
- **Safe / at risk / in trouble badges** on every subject and on the semester.
- **Warnings** when a subject drops near your target.
- **Bunk calculator** for each subject and for the whole semester.
- **Class-day reminders** — one notification a day, only on days you actually
  have classes.
- **Home-screen widget** with the semester percentage and how many classes you
  can skip.
- **Insights** — attendance trend chart, subject health and the bunk list.
- **CSV export** and **automatic timetable import** from a photo or pasted text.
- **New look** — warm parchment, a deep forest-green summary card, serif
  headings and a floating tab dock instead of the old purple gradient.

| Subjects | Timetable | Calendar |
| --- | --- | --- |
| ![](docs/subjects.png) | ![](docs/timetable.png) | ![](docs/calendar.png) |

| Insights | Subject detail | Settings |
| --- | --- | --- |
| ![](docs/insights.png) | ![](docs/subject-detail.png) | ![](docs/settings.png) |

| Photo import | Home-screen widget | Dark mode |
| --- | --- | --- |
| ![](docs/photo-import.png) | ![](docs/widget.png) | ![](docs/dark.png) |

## Features

- **8 semesters** — each keeps its own subjects, timetable and attendance.
- **Your own subjects** — add, rename, edit counts, delete.
- **Weekly timetable** — pick a day (Mon–Sun) and period (1–8) per class; the
  grid warns you about clashes.
- **Mark classes your way**
  - From **Today**: tap ✓ / ✕ / – for each scheduled class.
  - From **Subjects**: one tap on Present / Absent / Cancelled.
  - From the **Calendar**: fix or backfill any date.
- **Cancelled classes** are tracked separately and never lower your percentage.
- **Live maths** — percentage, "can skip N", "attend N to recover", and a target
  marker on every progress bar.
- **Target attendance** — 75% by default, changeable with presets or any value.
- **History** — every mark with date and time; tap a record to change or delete it.
- **Class-day reminders** — set a time; the notification lists that weekday's
  subjects and opens the app on Today.
- **Widget** — the current semester percentage plus can-skip / recover advice.
- **CSV export** — every class record and a summary row, saved via the system
  file picker.
- **Timetable import** — paste lines like `Mon 1,2 Data Structures`, or choose a
  photo of your timetable and let the app read the days, periods and subject
  names automatically. Review the result, undo it, or adjust the grid by hand.
- **Backup / restore** — share or copy a JSON backup, paste it back later.
- **Dark mode** — follows the system theme.
- **Offline & private** — no internet permission; everything stays in the app's
  private storage.

## Install the app

The ready-to-install APK is **`Attendance.apk`** in this folder.

**From this computer (phone connected with USB debugging):**

```bash
adb install -r Attendance.apk
```

**Without a cable:** copy `Attendance.apk` to the phone (Drive, email, USB
storage), tap it, and allow "install from unknown sources" when asked.

Works on Android 7.0 (API 24) and newer. The app icon is called **Attendance**.

## Rebuild

Requires the Android SDK (build-tools + a platform) and a JDK.

```bash
./build.sh
```

This compiles resources, Java, dexes, aligns and signs the APK, then writes
`Attendance.apk`. The signing key lives in `.keystore/debug.keystore`; keep it
if you want future builds to install as an **update** over the existing app.
If you lose it, uninstall the old app first.

## How the numbers work

For a subject with `a` attended out of `h` held, and target `T`:

- Percentage = `a / h × 100`.
- **Can skip** = `floor(a × 100 / T − h)` — whole classes you can miss and stay
  at or above the target.
- **Need** = `ceil((T × h − 100 × a) / (100 − T))` — consecutive classes you must
  attend to reach the target.

Cancelled classes are counted separately and are not part of `h`. The semester
totals aggregate every subject in the active semester.

## Data model

Attendance is stored as plain JSON in the app's private files
(`files/attendance.json`). Version 2 looks like this:

```json
{
  "version": 2,
  "target": 75,
  "activeSemester": 1,
  "notify": { "enabled": true, "time": "08:00" },
  "semesters": [
    {
      "id": 1,
      "subjects": [
        {
          "id": "abc123",
          "name": "Data Structures",
          "base": { "a": 0, "h": 0, "c": 0 },
          "slots": [{ "day": 1, "period": 1 }],
          "log": [
            {
              "id": "e1",
              "t": 1796000000000,
              "date": "2026-12-03",
              "status": "present",
              "slot": { "day": 4, "period": 1 }
            }
          ]
        }
      ]
    }
  ]
}
```

`day` is `1 = Monday … 7 = Sunday`; `period` is `1…8`. Counts are derived from
`base` plus `log`, so the log is the source of truth for anything marked in the
app. Older v1 data is migrated automatically on first launch.

## Project layout

```
app/src/main/
  AndroidManifest.xml
  java/com/sounak/attendance/
    MainActivity.java              WebView shell, storage, CSV/photo/notification bridges
    Notifications.java             daily reminder scheduling
    NotificationReceiver.java      posts the class-day notification
    BootReceiver.java              reschedules after reboot
    AttendanceWidgetProvider.java  home-screen widget
  assets/index.html                layout and styles
  assets/app.js                    state, timetable, calendar, OCR import, CSV
  assets/vendor/                   bundled Tesseract engine and English model
  res/                             theme, colours, widget, launcher icons
build.sh                           command-line APK build
tools/make_icons.py                regenerates launcher icons
```

The UI is plain HTML/CSS/JS. You can open `app/src/main/assets/index.html` in a
desktop browser to preview it; it falls back to `localStorage` when the Android
bridge is absent.

## Notes

- Editing a subject's *Attended* / *Held* / *Cancelled* numbers clears that
  subject's saved history, because the old log would no longer add up.
- Reminders are scheduled as exact one-shot alarms and rescheduled daily; if the
  system does not allow exact alarms, they fall back to an inexact alarm.
- Photo import runs fully on-device with the bundled Tesseract engine. The app
  finds the day and period headers, reads each filled cell, and matches the
  subject names to what you already have.
- The widget reads the same JSON file, so it updates whenever you save.
- Data survives app restarts and updates. Uninstalling the app deletes it, so
  export a backup first.
