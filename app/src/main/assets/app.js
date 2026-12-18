(function () {
  "use strict";

  var SEM_COUNT = 8;
  var STORE_KEY = "attendance.v2";
  var DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  var DAYS_FULL = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  var PALETTE = ["#3F6E5E", "#B5653C", "#5B6E9E", "#A07C2F", "#7A5B7E", "#4E7E7A", "#8B4F4F", "#5F7A3F"];
  var MAX_LOG = 2000;

  var state = null;
  var tab = "today";
  var sheetType = null;
  var sheetId = null;
  var confirmCb = null;
  var saveTimer = null;
  var toastTimer = null;
  var notifyTimer = null;
  var calYear = 0;
  var calMonth = 0;

  var draftSlots = [];
  var draftDay = 1;
  var draftPeriod = 1;
  var draftPhoto = null;
  var draftMap = null;
  var draftMapSubject = null;
  var draftOcr = null;
  var draftShowMap = false;
  var ocrBusy = false;
  var ocrToken = 0;
  var ocrProgress = 0;
  var ocrStatusText = "";
  var ocrPhaseBase = 0.05;
  var ocrPhaseSpan = 0.35;
  var activeOcrWorker = null;
  var ocrWorkerPromise = null;
  var tessLoadPromise = null;
  var OCR_DAY_NAMES = { 1: "Mon", 2: "Tue", 3: "Wed", 4: "Thu", 5: "Fri", 6: "Sat", 7: "Sun" };

  var $ = function (sel) { return document.querySelector(sel); };
  var $$ = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function esc(value) {
    return String(value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function clampInt(value, min, max, fallback) {
    var n = parseInt(value, 10);
    if (isNaN(n)) n = fallback;
    return Math.max(min, Math.min(max, n));
  }

  function plural(n, word) {
    return n + " " + word + (n === 1 ? "" : (word === "class" ? "es" : "s"));
  }

  function fmtPct(p) {
    if (p === null || p === undefined || isNaN(p)) return "—";
    var r = Math.round(p * 10) / 10;
    return (Number.isInteger(r) ? r : r.toFixed(1)) + "%";
  }

  function pad2(n) { return n < 10 ? "0" + n : String(n); }

  function dateKey(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function todayKey() { return dateKey(new Date()); }

  function parseDateKey(key) {
    var parts = String(key).split("-");
    return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  }

  function weekdayMon1(d) { return ((d.getDay() + 6) % 7) + 1; }

  function addDays(d, n) {
    var copy = new Date(d.getTime());
    copy.setDate(copy.getDate() + n);
    return copy;
  }

  function fmtShortDate(d) {
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  }

  function fmtLongDate(d) {
    return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
  }

  function fmtTime(ts) {
    return new Date(ts).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }

  function monthLabel(y, m) {
    return new Date(y, m, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  }

  function statusLabel(status) {
    if (status === "present") return "Present";
    if (status === "absent") return "Absent";
    if (status === "cancelled") return "Cancelled";
    return "Unmarked";
  }

  function statusLetter(status) {
    if (status === "present") return "✓";
    if (status === "absent") return "✕";
    if (status === "cancelled") return "–";
    return "·";
  }

  function subjectColor(index) { return PALETTE[index % PALETTE.length]; }

  /* ---------------- data ---------------- */

  function blank() {
    var sems = [];
    for (var i = 0; i < SEM_COUNT; i++) sems.push({ id: i + 1, subjects: [] });
    return {
      version: 2,
      target: 75,
      activeSemester: 1,
      notify: { enabled: false, time: "08:00" },
      semesters: sems
    };
  }

  function sanitize(raw) {
    var out = blank();
    if (!raw || typeof raw !== "object") return out;

    out.target = clampInt(raw.target, 1, 100, 75);
    out.activeSemester = clampInt(raw.activeSemester, 1, SEM_COUNT, 1);

    if (raw.notify && typeof raw.notify === "object") {
      out.notify.enabled = !!raw.notify.enabled;
      var time = String(raw.notify.time || "");
      if (/^\d{2}:\d{2}$/.test(time)) out.notify.time = time;
    }

    if (Array.isArray(raw.semesters)) {
      for (var i = 0; i < SEM_COUNT; i++) {
        var rs = raw.semesters[i];
        if (!rs || !Array.isArray(rs.subjects)) continue;
        out.semesters[i].subjects = rs.subjects
          .filter(function (s) { return s && typeof s.name === "string" && s.name.trim().length > 0; })
          .map(sanitizeSubject);
      }
    }
    return out;
  }

  function sanitizeSubject(s) {
    var log = [];
    if (Array.isArray(s.log)) {
      s.log.forEach(function (x) {
        if (!x || typeof x !== "object") return;
        var t = typeof x.t === "number" ? x.t : Date.now();
        var status = x.status;
        if (status !== "present" && status !== "absent" && status !== "cancelled") {
          status = x.a ? "present" : "absent";
        }
        var date = (typeof x.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x.date))
          ? x.date : dateKey(new Date(t));
        var slot = null;
        if (x.slot && typeof x.slot === "object") {
          slot = {
            day: clampInt(x.slot.day, 1, 7, 1),
            period: clampInt(x.slot.period, 1, 8, 1)
          };
        }
        log.push({
          id: typeof x.id === "string" && x.id ? x.id : uid(),
          t: t,
          date: date,
          status: status,
          slot: slot
        });
      });
    }
    log = log.slice(-MAX_LOG);

    var base = { a: 0, h: 0, c: 0 };
    if (s.base && typeof s.base === "object") {
      base.a = clampInt(s.base.a, 0, 1000000, 0);
      base.h = clampInt(s.base.h, 0, 1000000, base.a);
      base.c = clampInt(s.base.c, 0, 1000000, 0);
    } else {
      var attended = clampInt(s.attended, 0, 1000000, 0);
      var held = clampInt(s.held, 0, 1000000, 0);
      var logAttended = 0;
      var logHeld = 0;
      log.forEach(function (entry) {
        if (entry.status === "present") { logAttended++; logHeld++; }
        else if (entry.status === "absent") { logHeld++; }
      });
      base.a = Math.max(0, attended - logAttended);
      base.h = Math.max(base.a, held - logHeld);
      base.c = clampInt(s.cancelled, 0, 1000000, 0);
    }
    if (base.h < base.a) base.h = base.a;

    var slots = [];
    if (Array.isArray(s.slots)) {
      s.slots.forEach(function (x) {
        if (!x || typeof x !== "object") return;
        var day = clampInt(x.day, 1, 7, 1);
        var period = clampInt(x.period, 1, 8, 1);
        var exists = slots.some(function (y) { return y.day === day && y.period === period; });
        if (!exists) slots.push({ day: day, period: period });
      });
    }
    slots.sort(function (a, b) { return a.day - b.day || a.period - b.period; });

    return {
      id: typeof s.id === "string" && s.id ? s.id : uid(),
      name: String(s.name).trim().slice(0, 60),
      base: base,
      slots: slots,
      log: log
    };
  }

  function loadState() {
    var raw = null;
    try {
      if (window.AndroidApp && typeof window.AndroidApp.load === "function") {
        raw = window.AndroidApp.load();
      }
    } catch (e) { raw = null; }
    if (!raw) {
      try { raw = localStorage.getItem(STORE_KEY) || localStorage.getItem("attendance.v1"); } catch (e) { raw = null; }
    }
    if (!raw) return blank();
    try {
      return sanitize(JSON.parse(raw));
    } catch (e) {
      return blank();
    }
  }

  function persist(immediate) {
    clearTimeout(saveTimer);
    var write = function () {
      var json = JSON.stringify(state);
      try {
        if (window.AndroidApp && typeof window.AndroidApp.save === "function") {
          window.AndroidApp.save(json);
        } else {
          localStorage.setItem(STORE_KEY, json);
        }
      } catch (e) { /* storage unavailable */ }
      syncNotificationsSoon();
    };
    if (immediate) write();
    else saveTimer = setTimeout(write, 160);
  }

  function currentSem() {
    return state.semesters[state.activeSemester - 1];
  }

  function findSubject(id) {
    for (var i = 0; i < state.semesters.length; i++) {
      var list = state.semesters[i].subjects;
      for (var j = 0; j < list.length; j++) {
        if (list[j].id === id) return list[j];
      }
    }
    return null;
  }

  function findSubjectByName(name) {
    var wanted = String(name).trim().toLowerCase();
    var list = currentSem().subjects;
    for (var i = 0; i < list.length; i++) {
      if (list[i].name.trim().toLowerCase() === wanted) return list[i];
    }
    return null;
  }

  function findConflict(excludeId, day, period) {
    var list = currentSem().subjects;
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (s.id === excludeId) continue;
      for (var j = 0; j < s.slots.length; j++) {
        if (s.slots[j].day === day && s.slots[j].period === period) return s;
      }
    }
    return null;
  }

  function findEntryFor(subject, date, slot) {
    for (var i = subject.log.length - 1; i >= 0; i--) {
      var e = subject.log[i];
      if (e.date === date && e.slot && e.slot.day === slot.day && e.slot.period === slot.period) {
        return e;
      }
    }
    return null;
  }

  function findEntry(subject, entryId) {
    for (var i = 0; i < subject.log.length; i++) {
      if (subject.log[i].id === entryId) return subject.log[i];
    }
    return null;
  }

  function removeEntryById(subject, entryId) {
    for (var i = 0; i < subject.log.length; i++) {
      if (subject.log[i].id === entryId) {
        subject.log.splice(i, 1);
        return true;
      }
    }
    return false;
  }

  /* ---------------- math ---------------- */

  function calc(attended, held, target) {
    var pct = held > 0 ? (attended / held) * 100 : null;
    var canMiss = 0;
    var need = 0;
    if (pct !== null) {
      if (pct >= target - 1e-9) {
        canMiss = Math.max(0, Math.floor((attended * 100) / target - held + 1e-9));
      } else if (target >= 100) {
        need = Infinity;
      } else {
        need = Math.max(0, Math.ceil(((target * held) - (100 * attended)) / (100 - target) - 1e-9));
      }
    }
    return { pct: pct, canMiss: canMiss, need: need };
  }

  function counts(subject) {
    var a = subject.base.a;
    var h = subject.base.h;
    var c = subject.base.c;
    for (var i = 0; i < subject.log.length; i++) {
      var status = subject.log[i].status;
      if (status === "present") { a++; h++; }
      else if (status === "absent") { h++; }
      else if (status === "cancelled") { c++; }
    }
    return { a: a, h: h, c: c };
  }

  function stats(subject) {
    var c = counts(subject);
    var st = calc(c.a, c.h, state.target);
    st.a = c.a;
    st.h = c.h;
    st.c = c.c;
    return st;
  }

  function semTotals(list) {
    var a = 0;
    var h = 0;
    var c = 0;
    for (var i = 0; i < list.length; i++) {
      var x = counts(list[i]);
      a += x.a;
      h += x.h;
      c += x.c;
    }
    var st = calc(a, h, state.target);
    st.a = a;
    st.h = h;
    st.c = c;
    return st;
  }

  function statusOf(pct, canMiss) {
    var target = state.target;
    if (pct === null) return { key: "none", label: "No data" };
    if (pct >= target) {
      return canMiss >= 1
        ? { key: "safe", label: "Safe" }
        : { key: "risk", label: "At risk" };
    }
    if (pct >= target - 5) return { key: "risk", label: "At risk" };
    return { key: "trouble", label: "In trouble" };
  }

  function noteFor(st) {
    if (st.pct === null) return st.c > 0 ? "Only cancelled classes" : "No classes yet";
    if (st.pct >= state.target) {
      return st.canMiss > 0 ? "skip " + plural(st.canMiss, "class") : "no room to miss";
    }
    if (st.need === Infinity) return "target out of reach";
    return "attend " + plural(st.need, "class");
  }

  function canSkip(st) {
    if (st.pct === null) return "—";
    return st.pct >= state.target ? String(st.canMiss) : "0";
  }

  function mustAttend(st) {
    if (st.pct === null) return "—";
    if (st.pct >= state.target) return "0";
    return st.need === Infinity ? "—" : String(st.need);
  }

  /* ---------------- notifications ---------------- */

  function notificationDays() {
    var days = {};
    var list = currentSem().subjects;
    for (var d = 1; d <= 7; d++) {
      var names = [];
      for (var i = 0; i < list.length; i++) {
        var slots = list[i].slots;
        for (var j = 0; j < slots.length; j++) {
          if (slots[j].day === d && names.indexOf(list[i].name) < 0) {
            names.push(list[i].name);
          }
        }
      }
      if (names.length) days[d] = names;
    }
    return days;
  }

  function syncNotifications() {
    if (!window.AndroidApp || typeof window.AndroidApp.syncNotifications !== "function") return;
    try {
      window.AndroidApp.syncNotifications(
        state.notify.enabled ? "true" : "false",
        state.notify.time,
        JSON.stringify(notificationDays())
      );
    } catch (e) { /* native bridge unavailable */ }
  }

  function syncNotificationsSoon() {
    clearTimeout(notifyTimer);
    notifyTimer = setTimeout(syncNotifications, 250);
  }

  /* ---------------- rendering ---------------- */

  function render() {
    if (!state) return;
    renderSemesters();
    renderTabbar();
    renderView();
    updateFab();
  }

  function renderSemesters() {
    var html = "";
    for (var i = 0; i < SEM_COUNT; i++) {
      var count = state.semesters[i].subjects.length;
      html += '<button class="sem-chip' + (i + 1 === state.activeSemester ? " active" : "") +
        (count ? " has" : "") + '" data-act="sem" data-i="' + (i + 1) +
        '" aria-label="Semester ' + (i + 1) + '"><span>' + (i + 1) +
        '</span><span class="doty"></span></button>';
    }
    var host = $("#sems");
    host.innerHTML = html;
    var active = $("#sems .sem-chip.active");
    if (active) {
      var left = active.offsetLeft - host.clientWidth / 2 + active.clientWidth / 2;
      host.scrollLeft = Math.max(0, left);
    }
  }

  var TABS = [
    { key: "today", label: "Today", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5z"/><path d="M8 2.8v3.4M16 2.8v3.4M4 9h16M8.6 14.3l2.2 2.2 4.6-4.6"/></svg>' },
    { key: "subjects", label: "Subjects", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 5.5v15M8 7h8M8 11h6"/></svg>' },
    { key: "timetable", label: "Timetable", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M9 9.5v10M15 9.5v10M3.5 14.5h17"/></svg>' },
    { key: "calendar", label: "Calendar", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 2.8v4M16 2.8v4"/><path d="M7.5 14h.01M12 14h.01M16.5 14h.01M7.5 17h.01M12 17h.01M16.5 17h.01"/></svg>' },
    { key: "stats", label: "Insights", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V4M4 20h16"/><path d="M8 16v-5M12 16V7M16 16v-8M20 16v-3"/></svg>' }
  ];

  function renderTabbar() {
    $("#tabbar").innerHTML = TABS.map(function (t) {
      return '<button class="tab' + (tab === t.key ? " active" : "") +
        '" data-act="tab" data-tab="' + t.key + '"><span class="tab-ico">' +
        t.icon + '</span><span>' + t.label + '</span></button>';
    }).join("");
  }

  function updateFab() {
    $("#fab").classList.toggle("hidden", tab !== "subjects");
  }

  function renderView() {
    var y = window.scrollY;
    var host = $("#view");
    if (tab === "today") host.innerHTML = todayHTML();
    else if (tab === "subjects") host.innerHTML = subjectsHTML();
    else if (tab === "timetable") host.innerHTML = timetableHTML();
    else if (tab === "calendar") host.innerHTML = calendarHTML();
    else if (tab === "stats") host.innerHTML = statsHTML();
    window.scrollTo(0, y);
  }

  function summaryHTML(totals, status) {
    var target = state.target;
    var pct = totals.pct;
    return '<section class="summary">' +
      '<div class="summary-top">' +
        '<div>' +
          '<div class="eyebrow">Semester ' + state.activeSemester + ' · overall</div>' +
          '<div class="summary-pct' + (pct === null ? " no-data" : "") + '">' + fmtPct(pct) + '</div>' +
          '<div class="summary-sub">' + (totals.h > 0
            ? totals.a + " of " + totals.h + " classes attended"
            : "No classes recorded yet") + '</div>' +
        '</div>' +
        '<span class="badge ' + status.key + '">' + status.label + '</span>' +
      '</div>' +
      '<div class="summary-bar"><div class="bar-fill ' + status.key + '" style="width:' +
        (pct === null ? 0 : Math.min(100, pct)) + '%"></div>' +
        '<div class="bar-target" style="left:' + target + '%"></div></div>' +
      '<div class="summary-foot"><span>Target ' + target + '%</span><span>' +
        (totals.h === 0 ? "Start marking classes" :
          (pct >= target ? "You can skip " + plural(totals.canMiss, "class") :
            (totals.need === Infinity ? "Target out of reach" : "Attend " + plural(totals.need, "class") + " to recover"))) +
      '</span></div>' +
      '<div class="bunk-row">' +
        '<div class="bunk"><b>' + canSkip(totals) + '</b><span>Can skip</span></div>' +
        '<div class="bunk"><b>' + mustAttend(totals) + '</b><span>Must attend</span></div>' +
        '<div class="bunk"><b>' + currentSem().subjects.length + '</b><span>Subjects</span></div>' +
      '</div>' +
    '</section>';
  }

  function warningHTML() {
    var list = currentSem().subjects;
    var alerts = [];
    for (var i = 0; i < list.length; i++) {
      var st = stats(list[i]);
      var status = statusOf(st.pct, st.canMiss);
      if (status.key === "risk" || status.key === "trouble") {
        alerts.push({ subject: list[i], st: st, status: status });
      }
    }
    if (!alerts.length) return "";
    alerts.sort(function (a, b) {
      var rank = { trouble: 0, risk: 1 };
      return rank[a.status.key] - rank[b.status.key] || (a.st.pct || 0) - (b.st.pct || 0);
    });
    var worst = alerts[0];
    var extra = alerts.length > 1 ? " and " + (alerts.length - 1) + " more" : "";
    var message;
    if (worst.st.pct !== null && worst.st.pct < state.target) {
      var gap = (state.target - worst.st.pct).toFixed(1);
      message = "<b>" + esc(worst.subject.name) + " is " + gap + " points below target" + extra + ".</b>" +
        (worst.st.need === Infinity
          ? "A " + state.target + "% target is out of reach this term."
          : "Attend the next " + plural(worst.st.need, "class") + " to recover.");
    } else {
      message = "<b>" + esc(worst.subject.name) + " is at risk" + extra + ".</b>" +
        "One missed class would drop it below " + state.target + "%.";
    }
    return '<div class="warning ' + (worst.status.key === "trouble" ? "trouble" : "") + '">' +
      '<span class="warning-icon">' +
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M12 8v5M12 17h.01"/><path d="M10.3 3.9 2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>' +
      '</span>' +
      '<div class="warning-body">' + message + '</div>' +
      '<button class="warning-link" data-act="tab" data-tab="subjects">Review</button>' +
    '</div>';
  }

  function todayHTML() {
    var sem = currentSem();
    var totals = semTotals(sem.subjects);
    var status = statusOf(totals.pct, totals.canMiss);
    var now = new Date();
    var day = weekdayMon1(now);
    var date = todayKey();
    var rows = [];

    for (var i = 0; i < sem.subjects.length; i++) {
      var subject = sem.subjects[i];
      for (var j = 0; j < subject.slots.length; j++) {
        var slot = subject.slots[j];
        if (slot.day !== day) continue;
        rows.push({ subject: subject, slot: slot, entry: findEntryFor(subject, date, slot) });
      }
    }
    rows.sort(function (a, b) { return a.slot.period - b.slot.period; });

    var body;
    if (!sem.subjects.length) {
      body = emptyState(
        "Nothing here yet",
        "Add your subjects and their weekly timetable, then mark classes with one tap.",
        '<button class="btn primary" data-act="add">Add your first subject</button>'
      );
    } else if (!rows.length) {
      body = '<div class="empty-state">' +
        '<div class="empty-icon">' +
          '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="16" rx="3"/><path d="M3.5 9h17M8 2.8v3.4M16 2.8v3.4"/></svg>' +
        '</div>' +
        '<h3>No classes on ' + DAYS_FULL[day - 1] + '</h3>' +
        '<p>Your timetable has nothing scheduled for today. You can still log a class from the Subjects tab.</p>' +
        '<div class="row-2"><button class="btn ghost" data-act="tab" data-tab="timetable">Timetable</button>' +
        '<button class="btn ghost" data-act="tab" data-tab="subjects">Subjects</button></div>' +
      '</div>';
    } else {
      body = rows.map(function (row) {
        var subject = row.subject;
        var entry = row.entry;
        var color = subjectColor(sem.subjects.indexOf(subject));
        var statusText = entry
          ? statusLabel(entry.status) + " · " + fmtTime(entry.t)
          : "Tap to mark";
        return '<div class="class-row' + (entry ? " logged" : "") + '" style="--sc:' + color + '">' +
          '<span class="period">P' + row.slot.period + '</span>' +
          '<div class="class-main"><b>' + esc(subject.name) + '</b><span>' +
            esc(statusText) + '</span></div>' +
          '<div class="mark-group">' +
            '<button class="mark-btn p' + (entry && entry.status === "present" ? " on" : "") +
              '" data-act="markSlot" data-id="' + esc(subject.id) + '" data-day="' + row.slot.day +
              '" data-period="' + row.slot.period + '" data-date="' + date +
              '" data-status="present" aria-label="Present">✓</button>' +
            '<button class="mark-btn a' + (entry && entry.status === "absent" ? " on" : "") +
              '" data-act="markSlot" data-id="' + esc(subject.id) + '" data-day="' + row.slot.day +
              '" data-period="' + row.slot.period + '" data-date="' + date +
              '" data-status="absent" aria-label="Absent">✕</button>' +
            '<button class="mark-btn c' + (entry && entry.status === "cancelled" ? " on" : "") +
              '" data-act="markSlot" data-id="' + esc(subject.id) + '" data-day="' + row.slot.day +
              '" data-period="' + row.slot.period + '" data-date="' + date +
              '" data-status="cancelled" aria-label="Cancelled">–</button>' +
          '</div>' +
        '</div>';
      }).join("");
    }

    return '<div class="page-head"><div><h1>' + greeting() + '</h1>' +
      '<p>' + fmtLongDate(now) + '</p></div>' +
      '<div class="page-actions"><button class="btn ghost small" data-act="tab" data-tab="timetable">Edit</button></div></div>' +
      summaryHTML(totals, status) +
      warningHTML() +
      '<div class="section-head"><h2>Today</h2><span class="count">' +
        (rows.length ? plural(rows.length, "class") : "No classes") + '</span></div>' +
      body +
      '<div class="section-head"><h2>Shortcuts</h2></div>' +
      '<div class="row-2">' +
        '<button class="btn ghost" data-act="tab" data-tab="calendar">Open calendar</button>' +
        '<button class="btn ghost" data-act="import">Import timetable</button>' +
      '</div>';
  }

  function greeting() {
    var h = new Date().getHours();
    if (h < 12) return "Good morning";
    if (h < 17) return "Good afternoon";
    return "Good evening";
  }

  function emptyState(title, text, action) {
    return '<div class="empty-state">' +
      '<div class="empty-icon">' +
        '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="16" rx="3"/><path d="M3.5 9h17M8 2.8v3.4M16 2.8v3.4"/></svg>' +
      '</div>' +
      '<h3>' + title + '</h3><p>' + text + '</p>' + action +
    '</div>';
  }

  function subjectsHTML() {
    var sem = currentSem();
    var list = sem.subjects;
    var head = '<div class="page-head"><div><h1>Subjects</h1>' +
      '<p>Semester ' + state.activeSemester + ' · ' + (list.length ? plural(list.length, "subject") : "no subjects yet") + '</p></div></div>';

    if (!list.length) {
      return head + emptyState(
        "Your semester is a blank page",
        "Add each subject, then set its weekly classes so it shows up on the Today screen.",
        '<div class="row-2"><button class="btn primary" data-act="add">Add subject</button>' +
        '<button class="btn ghost" data-act="import">Import</button></div>'
      );
    }

    var cards = list.map(function (s, i) {
      var st = stats(s);
      var status = statusOf(st.pct, st.canMiss);
      var color = subjectColor(i);
      var schedule = s.slots.length
        ? s.slots.map(function (slot) { return DAYS[slot.day - 1] + " P" + slot.period; }).join(" · ")
        : "No timetable slots yet";
      return '<article class="subject" data-act="open" data-id="' + esc(s.id) + '" style="--sc:' + color + '">' +
        '<div class="subj-top">' +
          '<span class="subject-dot" style="background:' + color + '"></span>' +
          '<div class="subj-name">' + esc(s.name) + '</div>' +
          '<span class="pct ' + status.key + '">' + fmtPct(st.pct) + '</span>' +
        '</div>' +
        '<div class="subj-meta"><span class="badge ' + status.key + '">' + status.label +
          '</span><span class="note">' + st.a + " / " + st.h + " classes · " + esc(noteFor(st)) +
          '</span></div>' +
        '<div class="subj-schedule">' + esc(schedule) + '</div>' +
        '<div class="bar"><div class="bar-fill ' + status.key + '" style="width:' +
          (st.pct === null ? 0 : Math.min(100, st.pct)) + '%"></div>' +
          '<div class="bar-target" style="left:' + state.target + '%"></div></div>' +
        '<div class="subj-actions">' +
          '<button class="mini p" data-act="mark" data-id="' + esc(s.id) + '" data-status="present">✓ Present</button>' +
          '<button class="mini a" data-act="mark" data-id="' + esc(s.id) + '" data-status="absent">✕ Absent</button>' +
          '<button class="mini c" data-act="mark" data-id="' + esc(s.id) + '" data-status="cancelled">– Cancelled</button>' +
        '</div>' +
      '</article>';
    }).join("");

    return head + '<div class="subjects">' + cards + '</div>';
  }

  function timetableHTML() {
    var sem = currentSem();
    var head = '<div class="page-head"><div><h1>Timetable</h1>' +
      '<p>Tap a cell to edit · swipe sideways for the full week</p></div>' +
      '<div class="page-actions"><button class="btn ghost small" data-act="import">Import</button></div></div>';

    if (!sem.subjects.length) {
      return head + emptyState(
        "Build your week",
        "Add a subject, then give it a day and period. Your classes will appear on the Today screen.",
        '<button class="btn primary" data-act="add">Add subject</button>'
      );
    }

    var map = {};
    var today = weekdayMon1(new Date());
    sem.subjects.forEach(function (s, index) {
      s.slots.forEach(function (slot) {
        var key = slot.day + ":" + slot.period;
        if (!map[key]) map[key] = { subject: s, color: subjectColor(index), slot: slot };
      });
    });

    var header = '<tr><th class="period-cell"></th>';
    for (var d = 1; d <= 7; d++) {
      header += '<th' + (d === today ? ' class="today"' : "") + '>' + DAYS[d - 1] + '</th>';
    }
    header += '</tr>';

    var rows = "";
    for (var p = 1; p <= 8; p++) {
      rows += '<tr><td class="period-cell">P' + p + '</td>';
      for (var day = 1; day <= 7; day++) {
        var cell = map[day + ":" + p];
        if (cell) {
          rows += '<td><button class="slot-block" style="background:' + cell.color +
            '" data-act="slot" data-day="' + day + '" data-period="' + p + '">' +
            esc(cell.subject.name) + '</button></td>';
        } else {
          rows += '<td><button class="slot-empty" data-act="slotAdd" data-day="' + day +
            '" data-period="' + p + '" aria-label="Add class">+</button></td>';
        }
      }
      rows += '</tr>';
    }

    var unscheduled = sem.subjects.filter(function (s) { return !s.slots.length; });
    var unscheduledHTML = "";
    if (unscheduled.length) {
      unscheduledHTML = '<div class="section-head"><h2>Not scheduled</h2></div>' +
        '<div class="unscheduled">' + unscheduled.map(function (s) {
          return '<button class="slot-chip" data-act="edit" data-id="' + esc(s.id) + '">' +
            esc(s.name) + ' · add slots</button>';
        }).join("") + '</div>';
    }

    return head +
      '<div class="week-wrap"><table class="week-grid">' + header + rows + '</table></div>' +
      '<div class="legend">' +
        '<span><i style="background:var(--accent)"></i>Your classes</span>' +
        '<span><i style="background:var(--line-strong)"></i>Empty slot</span>' +
      '</div>' +
      unscheduledHTML;
  }

  function calendarHTML() {
    var sem = currentSem();
    var head = '<div class="page-head"><div><h1>Calendar</h1>' +
      '<p>Tap a day to fix a mark or backfill an old class.</p></div></div>';

    if (!sem.subjects.length) {
      return head + emptyState(
        "No calendar yet",
        "Add a subject and log a class. Days with attendance will show up here.",
        '<button class="btn primary" data-act="add">Add subject</button>'
      );
    }

    var entryMap = {};
    sem.subjects.forEach(function (s) {
      s.log.forEach(function (entry) {
        if (!entry.date) return;
        if (!entryMap[entry.date]) entryMap[entry.date] = [];
        entryMap[entry.date].push({ subject: s, entry: entry });
      });
    });

    var first = new Date(calYear, calMonth, 1);
    var offset = (first.getDay() + 6) % 7;
    var start = addDays(first, -offset);
    var today = todayKey();
    var dows = DAYS.map(function (d) { return '<span>' + d + '</span>'; }).join("");
    var cells = "";

    for (var i = 0; i < 42; i++) {
      var day = addDays(start, i);
      var key = dateKey(day);
      var entries = entryMap[key] || [];
      var counts = { p: 0, a: 0, c: 0 };
      entries.forEach(function (item) {
        if (item.entry.status === "present") counts.p++;
        else if (item.entry.status === "absent") counts.a++;
        else if (item.entry.status === "cancelled") counts.c++;
      });
      var dots = "";
      if (counts.p) dots += '<span class="cal-dot p"></span>';
      if (counts.a) dots += '<span class="cal-dot a"></span>';
      if (counts.c) dots += '<span class="cal-dot c"></span>';
      var total = counts.p + counts.a + counts.c;
      if (total > 3) dots += '<span class="cal-more">+' + (total - 3) + '</span>';
      cells += '<button class="cal-cell' +
        (day.getMonth() !== calMonth ? " out" : "") +
        (key === today ? " today" : "") +
        (total ? " has" : "") +
        '" data-act="day" data-date="' + key + '">' +
        '<span class="cal-num">' + day.getDate() + '</span>' +
        '<span class="cal-dots">' + dots + '</span>' +
      '</button>';
    }

    return head +
      '<div class="cal-card">' +
        '<div class="cal-head">' +
          '<div class="cal-title">' + monthLabel(calYear, calMonth) + '</div>' +
          '<div class="cal-nav">' +
            '<button data-act="calPrev" aria-label="Previous month">‹</button>' +
            '<button class="today-btn" data-act="calToday">Today</button>' +
            '<button data-act="calNext" aria-label="Next month">›</button>' +
          '</div>' +
        '</div>' +
        '<div class="cal-dow">' + dows + '</div>' +
        '<div class="cal-grid">' + cells + '</div>' +
      '</div>' +
      '<div class="legend" style="margin-top:10px">' +
        '<span><i style="background:var(--safe)"></i>Present</span>' +
        '<span><i style="background:var(--trouble)"></i>Absent</span>' +
        '<span><i style="background:var(--muted)"></i>Cancelled</span>' +
      '</div>';
  }

  function buildTrend(sem) {
    var logs = [];
    sem.subjects.forEach(function (s) {
      s.log.forEach(function (entry) {
        if (entry.date) logs.push({ date: entry.date, status: entry.status });
      });
    });
    if (!logs.length) return null;
    logs.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });

    var end = new Date();
    end.setHours(0, 0, 0, 0);
    var lastLog = parseDateKey(logs[logs.length - 1].date);
    if (lastLog > end) end = lastLog;

    var start = parseDateKey(logs[0].date);
    var earliest = addDays(end, -89);
    if (start < earliest) start = earliest;
    var startKey = dateKey(start);
    var endKey = dateKey(end);

    var baseA = 0;
    var baseH = 0;
    sem.subjects.forEach(function (s) {
      baseA += s.base.a;
      baseH += s.base.h;
      s.log.forEach(function (entry) {
        if (entry.date < startKey) {
          if (entry.status === "present") { baseA++; baseH++; }
          else if (entry.status === "absent") baseH++;
        }
      });
    });

    var deltas = {};
    logs.forEach(function (entry) {
      if (entry.date >= startKey && entry.date <= endKey) {
        if (!deltas[entry.date]) deltas[entry.date] = [];
        deltas[entry.date].push(entry);
      }
    });

    var a = baseA;
    var h = baseH;
    var points = [];
    for (var d = new Date(start.getTime()); d <= end; d = addDays(d, 1)) {
      var key = dateKey(d);
      var list = deltas[key] || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i].status === "present") { a++; h++; }
        else if (list[i].status === "absent") h++;
      }
      if (h > 0) points.push({ date: key, pct: (a * 100) / h });
    }
    if (!points.length) return null;

    if (points.length > 80) {
      var step = Math.ceil(points.length / 80);
      var sampled = [];
      for (var j = 0; j < points.length; j += step) sampled.push(points[j]);
      if (sampled[sampled.length - 1] !== points[points.length - 1]) {
        sampled.push(points[points.length - 1]);
      }
      points = sampled;
    }
    return { points: points, start: points[0].date, end: points[points.length - 1].date };
  }

  function trendSVG(series) {
    var W = 320;
    var H = 150;
    var P = 9;
    var pts = series.points;
    var n = pts.length;

    // Zoom the vertical range to the data so small changes stay readable.
    var lowest = state.target;
    pts.forEach(function (p) { lowest = Math.min(lowest, p.pct); });
    var lo = Math.max(0, Math.floor((lowest - 5) / 10) * 10);
    if (100 - lo < 30) lo = 70;
    var span = 100 - lo;
    function yFor(value) {
      return P + ((100 - Math.max(lo, Math.min(100, value))) / span) * (H - 2 * P);
    }

    var coords = pts.map(function (p, i) {
      var x = n === 1 ? W / 2 : P + (i * (W - 2 * P)) / (n - 1);
      return [x, yFor(p.pct)];
    });
    var line = coords.map(function (c, i) {
      return (i ? "L" : "M") + c[0].toFixed(1) + "," + c[1].toFixed(1);
    }).join(" ");
    var last = coords[n - 1];
    var area = line + " L" + last[0].toFixed(1) + "," + (H - P) +
      " L" + coords[0][0].toFixed(1) + "," + (H - P) + " Z";
    var targetY = yFor(state.target);

    var grid = "";
    for (var g = 0; g <= 4; g++) {
      var value = lo + (span * g) / 4;
      var y = yFor(value);
      grid += '<line x1="' + P + '" y1="' + y.toFixed(1) + '" x2="' + (W - P) +
        '" y2="' + y.toFixed(1) + '" stroke="var(--line)" stroke-width="1" vector-effect="non-scaling-stroke"/>';
    }

    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H +
      '" preserveAspectRatio="none" aria-label="Attendance trend over time">' +
      grid +
      '<line x1="' + P + '" y1="' + targetY.toFixed(1) + '" x2="' + (W - P) +
        '" y2="' + targetY.toFixed(1) + '" stroke="var(--warm)" stroke-width="1.4" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>' +
      '<path d="' + area + '" fill="var(--accent)" opacity=".11"/>' +
      '<path d="' + line + '" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>' +
      '<circle cx="' + last[0].toFixed(1) + '" cy="' + last[1].toFixed(1) +
        '" r="3.4" fill="var(--accent)" vector-effect="non-scaling-stroke"/>' +
    '</svg>';
  }

  function statsHTML() {
    var sem = currentSem();
    var list = sem.subjects;
    var head = '<div class="page-head"><div><h1>Insights</h1>' +
      '<p>Your percentage over time, and what it takes to stay safe.</p></div></div>';

    if (!list.length) {
      return head + emptyState(
        "No numbers to show",
        "Mark a few classes and your trend, badges and bunk calculator will appear here.",
        '<button class="btn primary" data-act="add">Add subject</button>'
      );
    }

    var series = buildTrend(sem);
    var chart = series
      ? trendSVG(series)
      : '<div class="chart-empty">Your trend will appear after you log a few classes.<br>Each mark is plotted by date.</div>';

    var chartCard = '<div class="chart-card">' +
      '<div class="chart-top"><div><div class="chart-title">Attendance trend</div>' +
        '<div class="chart-sub">' + (series ? fmtShortDate(parseDateKey(series.start)) + " → " + fmtShortDate(parseDateKey(series.end)) : "No history yet") + '</div></div>' +
        '<span class="badge ' + statusOf(semTotals(list).pct, semTotals(list).canMiss).key + '">' +
          statusOf(semTotals(list).pct, semTotals(list).canMiss).label + '</span>' +
      '</div>' + chart +
      '<div class="chart-foot"><span>' + (series ? fmtShortDate(parseDateKey(series.start)) : "") +
        '</span><span>Target ' + state.target + '%</span><span>' +
        (series ? fmtShortDate(parseDateKey(series.end)) : "") + '</span></div>' +
    '</div>';

    var safe = 0;
    var risk = 0;
    var trouble = 0;
    list.forEach(function (s) {
      var key = statusOf(stats(s).pct, stats(s).canMiss).key;
      if (key === "safe") safe++;
      else if (key === "risk") risk++;
      else if (key === "trouble") trouble++;
    });

    var statusCards = '<div class="status-row">' +
      '<div class="status-card safe"><b>' + safe + '</b><span>Safe</span></div>' +
      '<div class="status-card risk"><b>' + risk + '</b><span>At risk</span></div>' +
      '<div class="status-card trouble"><b>' + trouble + '</b><span>In trouble</span></div>' +
    '</div>';

    var calcRows = list.map(function (s, i) {
      var st = stats(s);
      var status = statusOf(st.pct, st.canMiss);
      var above = st.pct !== null && st.pct >= state.target;
      var value = above ? st.canMiss : (st.need === Infinity ? "—" : st.need);
      var label = above ? "can skip" : "to recover";
      return '<div class="calc-row">' +
        '<span class="subject-dot" style="background:' + subjectColor(i) + '"></span>' +
        '<span class="calc-name">' + esc(s.name) + '</span>' +
        '<span class="badge ' + status.key + '">' + status.label + '</span>' +
        '<span style="text-align:right"><b class="' + status.key + '">' + value +
          '</b><small>' + label + '</small></span>' +
      '</div>';
    }).join("");

    return head + chartCard +
      '<div class="section-head"><h2>Subject health</h2></div>' +
      statusCards +
      '<div class="section-head"><h2>Bunk calculator</h2>' +
        '<span class="count">Target ' + state.target + '%</span></div>' +
      '<div class="calc-list">' + calcRows + '</div>' +
      '<div class="export-row">' +
        '<button class="btn ghost wide" data-act="exportCsv">Export CSV</button>' +
      '</div>';
  }

  /* ---------------- sheets ---------------- */

  function renderSheet() {
    if (!sheetType) return;
    var host = $("#sheetBody");
    var y = $("#sheet").scrollTop;
    if (sheetType === "subject") host.innerHTML = subjectFormHTML(sheetId);
    else if (sheetType === "detail") host.innerHTML = detailHTML(sheetId);
    else if (sheetType === "entry") host.innerHTML = entryHTML(sheetId);
    else if (sheetType === "day") host.innerHTML = dayHTML(sheetId);
    else if (sheetType === "settings") host.innerHTML = settingsHTML();
    else if (sheetType === "slot") host.innerHTML = slotHTML(sheetId);
    else if (sheetType === "slotAdd") host.innerHTML = slotAddHTML(sheetId);
    else if (sheetType === "import") host.innerHTML = importHTML();
    $("#sheet").scrollTop = y;
  }

  function closeIcon() {
    return '<button class="close-btn" data-act="close" aria-label="Close">' +
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>' +
    '</button>';
  }

  function statusCopy(st, status) {
    var target = state.target;
    if (st.pct === null) {
      return { title: "No classes yet", text: "Mark your first class to start tracking." };
    }
    if (status.key === "safe") {
      return {
        title: "On track",
        text: "You can skip " + plural(st.canMiss, "class") + " and stay at or above " + target + "%."
      };
    }
    if (status.key === "risk") {
      if (st.pct >= target) {
        return {
          title: "Right at the edge",
          text: "You're above target, but one absence would drop you below. Attend the next class."
        };
      }
      return {
        title: "Slipping below target",
        text: "You're " + (target - st.pct).toFixed(1) + " points below " + target +
          "%. Attend the next " + plural(st.need, "class") + " to recover."
      };
    }
    if (st.need === Infinity) {
      return {
        title: "Needs attention",
        text: "A " + target + "% target can't be reached this term after a missed class."
      };
    }
    return {
      title: "Needs attention",
      text: "You're " + (target - st.pct).toFixed(1) + " points below " + target +
        "%. Attend the next " + plural(st.need, "class") + " to recover."
    };
  }

  function detailHTML(id) {
    var subject = findSubject(id);
    if (!subject) return "";
    var st = stats(subject);
    var status = statusOf(st.pct, st.canMiss);
    var copy = statusCopy(st, status);
    var index = currentSem().subjects.indexOf(subject);
    var color = subjectColor(index < 0 ? 0 : index);

    var history = subject.log.slice().sort(function (a, b) { return b.t - a.t; }).slice(0, 12);
    var historyHTML = history.length
      ? history.map(function (entry) {
          return '<button class="hist-row" data-act="entry" data-sid="' + esc(subject.id) +
            '" data-eid="' + esc(entry.id) + '">' +
            '<span class="hist-badge ' + entry.status.charAt(0) + '">' + statusLetter(entry.status) + '</span>' +
            '<span class="hist-when">' + esc(fmtShortDate(parseDateKey(entry.date)) + " · " + fmtTime(entry.t)) + '</span>' +
            '<span class="hist-what ' + entry.status.charAt(0) + '">' + statusLabel(entry.status) + '</span>' +
            '<span class="hist-go">›</span>' +
          '</button>';
        }).join("")
      : '<p class="hint" style="margin:0">No classes marked yet.</p>';

    var slotChips = subject.slots.length
      ? subject.slots.map(function (slot) {
          return '<span class="slot-chip">' + DAYS[slot.day - 1] + ' P' + slot.period + '</span>';
        }).join("")
      : '<p class="hint" style="margin:0">No timetable slots. Edit the subject to add them.</p>';

    return '<div class="sheet-head">' +
        '<div class="sheet-title"><span class="subject-dot" style="background:' + color + '"></span>' +
          '<h3>' + esc(subject.name) + '</h3></div>' + closeIcon() +
      '</div>' +
      '<div class="detail-top">' +
        '<div class="pct-xl ' + status.key + '">' + fmtPct(st.pct) + '</div>' +
        '<div class="detail-copy"><strong>' + esc(copy.title) + '</strong><span>' + esc(copy.text) + '</span></div>' +
      '</div>' +
      '<div class="stats">' +
        '<div class="stat"><b>' + st.a + '</b><span>Attended</span></div>' +
        '<div class="stat"><b>' + st.h + '</b><span>Held</span></div>' +
        '<div class="stat"><b>' + st.c + '</b><span>Cancelled</span></div>' +
      '</div>' +
      '<div class="calc-strip">' +
        '<div class="calc"><b>' + canSkip(st) + '</b><span>Can skip</span></div>' +
        '<div class="calc"><b>' + mustAttend(st) + '</b><span>Must attend</span></div>' +
      '</div>' +
      '<div class="bar big"><div class="bar-fill ' + status.key + '" style="width:' +
        (st.pct === null ? 0 : Math.min(100, st.pct)) + '%"></div>' +
        '<div class="bar-target" style="left:' + state.target + '%"></div></div>' +
      '<div class="quick">' +
        '<button class="btn good-solid" data-act="mark" data-id="' + esc(subject.id) + '" data-status="present">✓ Present</button>' +
        '<button class="btn bad-solid" data-act="mark" data-id="' + esc(subject.id) + '" data-status="absent">✕ Absent</button>' +
        '<button class="btn cancel-solid" data-act="mark" data-id="' + esc(subject.id) + '" data-status="cancelled">– Cancelled</button>' +
      '</div>' +
      '<div class="row-2">' +
        '<button class="btn ghost" data-act="edit" data-id="' + esc(subject.id) + '">Edit subject</button>' +
        '<button class="btn ghost danger-text" data-act="del" data-id="' + esc(subject.id) + '">Delete</button>' +
      '</div>' +
      '<div class="section-label">Timetable</div>' +
      '<div class="slots">' + slotChips + '</div>' +
      '<div class="section-label">Recent history</div>' +
      '<div class="history">' + historyHTML + '</div>';
  }

  function entryHTML(id) {
    var parts = String(id || "").split("|");
    var subject = findSubject(parts[0]);
    var entry = subject ? findEntry(subject, parts[1]) : null;
    if (!subject || !entry) return "";
    var when = fmtShortDate(parseDateKey(entry.date)) + " · " + fmtTime(entry.t);
    var slotText = entry.slot ? DAYS[entry.slot.day - 1] + " · Period " + entry.slot.period : "Logged manually";

    return '<div class="sheet-head"><h3>Class record</h3>' + closeIcon() + '</div>' +
      '<p class="hint" style="margin-top:-6px"><b style="color:var(--text)">' + esc(subject.name) +
        '</b><br>' + esc(when) + ' · ' + esc(slotText) + '</p>' +
      '<div class="quick">' +
        '<button class="btn ' + (entry.status === "present" ? "good-solid" : "ghost") +
          '" data-act="entryStatus" data-status="present">✓ Present</button>' +
        '<button class="btn ' + (entry.status === "absent" ? "bad-solid" : "ghost") +
          '" data-act="entryStatus" data-status="absent">✕ Absent</button>' +
        '<button class="btn ' + (entry.status === "cancelled" ? "cancel-solid" : "ghost") +
          '" data-act="entryStatus" data-status="cancelled">– Cancelled</button>' +
      '</div>' +
      '<button class="btn ghost wide danger-text" data-act="entryDelete">Delete this record</button>' +
      '<div style="height:8px"></div>' +
      '<button class="btn ghost wide" data-act="open" data-id="' + esc(subject.id) + '">Back to subject</button>';
  }

  function dayHTML(key) {
    var sem = currentSem();
    var date = parseDateKey(key);
    var day = weekdayMon1(date);
    var matched = {};
    var scheduled = [];

    sem.subjects.forEach(function (subject) {
      subject.slots.forEach(function (slot) {
        if (slot.day !== day) return;
        var entry = findEntryFor(subject, key, slot);
        if (entry) matched[entry.id] = true;
        scheduled.push({ subject: subject, slot: slot, entry: entry });
      });
    });
    scheduled.sort(function (a, b) { return a.slot.period - b.slot.period; });

    var rows = scheduled.map(function (row) {
      var entry = row.entry;
      var color = subjectColor(sem.subjects.indexOf(row.subject));
      return '<div class="class-row' + (entry ? " logged" : "") + '" style="--sc:' + color + '">' +
        '<span class="period">P' + row.slot.period + '</span>' +
        '<div class="class-main"><b>' + esc(row.subject.name) + '</b><span>' +
          (entry ? statusLabel(entry.status) + " · " + fmtTime(entry.t) : "Not marked") + '</span></div>' +
        '<div class="mark-group">' +
          '<button class="mark-btn p' + (entry && entry.status === "present" ? " on" : "") +
            '" data-act="markSlot" data-id="' + esc(row.subject.id) + '" data-day="' + row.slot.day +
            '" data-period="' + row.slot.period + '" data-date="' + key + '" data-status="present">✓</button>' +
          '<button class="mark-btn a' + (entry && entry.status === "absent" ? " on" : "") +
            '" data-act="markSlot" data-id="' + esc(row.subject.id) + '" data-day="' + row.slot.day +
            '" data-period="' + row.slot.period + '" data-date="' + key + '" data-status="absent">✕</button>' +
          '<button class="mark-btn c' + (entry && entry.status === "cancelled" ? " on" : "") +
            '" data-act="markSlot" data-id="' + esc(row.subject.id) + '" data-day="' + row.slot.day +
            '" data-period="' + row.slot.period + '" data-date="' + key + '" data-status="cancelled">–</button>' +
        '</div>' +
      '</div>';
    }).join("");

    if (!scheduled.length) {
      rows = '<p class="hint">Nothing scheduled for ' + DAYS_FULL[day - 1] + '.</p>';
    }

    var extra = "";
    sem.subjects.forEach(function (subject) {
      var color = subjectColor(sem.subjects.indexOf(subject));
      subject.log.forEach(function (entry) {
        if (entry.date !== key || matched[entry.id]) return;
        extra += '<div class="class-row logged" style="--sc:' + color + '">' +
          '<span class="period">' + statusLetter(entry.status) + '</span>' +
          '<div class="class-main"><b>' + esc(subject.name) + '</b><span>' +
            statusLabel(entry.status) + " · " + fmtTime(entry.t) + '</span></div>' +
          '<div class="mark-group">' +
            '<button class="mark-btn p' + (entry.status === "present" ? " on" : "") +
              '" data-act="dayEntryStatus" data-sid="' + esc(subject.id) + '" data-eid="' + esc(entry.id) +
              '" data-status="present">✓</button>' +
            '<button class="mark-btn a' + (entry.status === "absent" ? " on" : "") +
              '" data-act="dayEntryStatus" data-sid="' + esc(subject.id) + '" data-eid="' + esc(entry.id) +
              '" data-status="absent">✕</button>' +
            '<button class="mark-btn c' + (entry.status === "cancelled" ? " on" : "") +
              '" data-act="dayEntryStatus" data-sid="' + esc(subject.id) + '" data-eid="' + esc(entry.id) +
              '" data-status="cancelled">–</button>' +
            '<button class="mark-btn" data-act="dayEntryDelete" data-sid="' + esc(subject.id) +
              '" data-eid="' + esc(entry.id) + '" aria-label="Delete">×</button>' +
          '</div>' +
        '</div>';
      });
    });

    var subjectOptions = sem.subjects.map(function (s) {
      return '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>';
    }).join("");

    var backfill = sem.subjects.length
      ? '<div class="section-label">Backfill a class</div>' +
        '<div class="field"><span>Subject</span><select id="bfSubject">' + subjectOptions + '</select></div>' +
        '<div class="field"><span>Status</span><select id="bfStatus">' +
          '<option value="present">Present</option>' +
          '<option value="absent">Absent</option>' +
          '<option value="cancelled">Cancelled</option>' +
        '</select></div>' +
        '<button class="btn primary wide" data-act="backfill" data-date="' + key + '">Add to ' +
          esc(fmtShortDate(date)) + '</button>'
      : '<p class="hint">Add a subject first to backfill this day.</p>';

    return '<div class="sheet-head"><h3>' + esc(fmtLongDate(date)) + '</h3>' + closeIcon() + '</div>' +
      '<div class="section-label first">Scheduled</div>' +
      rows +
      (extra ? '<div class="section-label">Other records</div>' + extra : "") +
      backfill;
  }

  function settingsHTML() {
    var presets = [60, 65, 70, 75, 80, 85, 90];
    var chips = presets.map(function (v) {
      return '<button class="chip' + (state.target === v ? " on" : "") +
        '" data-act="target" data-v="' + v + '">' + v + '%</button>';
    }).join("");

    return '<div class="sheet-head"><h3>Settings</h3>' + closeIcon() + '</div>' +
      '<div class="setting-block first">' +
        '<label class="field" style="margin-bottom:7px"><span>Target attendance</span></label>' +
        '<div class="target-row"><input id="fTarget" type="number" min="1" max="100" inputmode="numeric" value="' +
          state.target + '"><span>%</span></div>' +
        '<div class="chips">' + chips + '</div>' +
      '</div>' +
      '<div class="setting-block">' +
        '<div class="setting-line"><div><h4>Class-day reminder</h4>' +
          '<p>A short notification at the time below, only on days you have classes.</p></div>' +
          '<button class="switch' + (state.notify.enabled ? " on" : "") +
            '" data-act="notifyToggle" aria-label="Toggle reminders"></button></div>' +
        '<div class="setting-line" style="margin-top:10px"><p>Reminder time</p>' +
          '<input class="time-input" id="notifyTime" type="time" value="' + esc(state.notify.time) + '"></div>' +
      '</div>' +
      '<div class="setting-block">' +
        '<h4>Timetable</h4>' +
        '<p class="hint" style="margin:4px 0 8px">Import your timetable from a photo automatically, or paste it as text.</p>' +
        '<button class="btn ghost wide" data-act="import">Import timetable</button>' +
      '</div>' +
      '<div class="setting-block">' +
        '<h4>Backup &amp; restore</h4>' +
        '<p class="hint" style="margin:4px 0 8px">Everything is saved on this phone and works offline. Export a backup before changing phones.</p>' +
        '<div class="row-2" style="margin-bottom:7px">' +
          '<button class="btn ghost" data-act="share">Share backup</button>' +
          '<button class="btn ghost" data-act="copy">Copy</button>' +
        '</div>' +
        '<button class="btn ghost wide" data-act="importToggle">Restore from backup</button>' +
        '<div class="import-box hidden" id="importBox">' +
          '<textarea id="importText" placeholder="Paste a backup JSON here…" spellcheck="false"></textarea>' +
          '<button class="btn primary wide" data-act="importGo">Restore data</button>' +
        '</div>' +
      '</div>' +
      '<div class="setting-block">' +
        '<h4>Export</h4>' +
        '<p class="hint" style="margin:4px 0 8px">A CSV with every class record, plus a summary row for subjects without history.</p>' +
        '<button class="btn ghost wide" data-act="exportCsv">Export attendance CSV</button>' +
      '</div>' +
      '<div class="setting-block">' +
        '<button class="btn ghost wide danger-text" data-act="wipe">Erase all data</button>' +
      '</div>' +
      '<p class="version">Attendance · v2.0 · offline</p>';
  }

  function findSlotSubject(day, period) {
    var list = currentSem().subjects;
    for (var i = 0; i < list.length; i++) {
      for (var j = 0; j < list[i].slots.length; j++) {
        if (list[i].slots[j].day === day && list[i].slots[j].period === period) return list[i];
      }
    }
    return null;
  }

  function slotHTML(id) {
    var parts = String(id || "").split("|");
    var day = clampInt(parts[0], 1, 7, 1);
    var period = clampInt(parts[1], 1, 8, 1);
    var subject = findSlotSubject(day, period);
    var label = DAYS[day - 1] + " · Period " + period;

    if (!subject) {
      return '<div class="sheet-head"><h3>' + label + '</h3>' + closeIcon() + '</div>' +
        '<p class="hint">No class in this slot.</p>' +
        '<button class="btn primary wide" data-act="slotAdd" data-day="' + day +
          '" data-period="' + period + '">Add a class</button>';
    }

    var today = weekdayMon1(new Date()) === day;
    var markButtons = today
      ? '<div class="quick">' +
          '<button class="btn good-solid" data-act="markSlot" data-id="' + esc(subject.id) +
            '" data-day="' + day + '" data-period="' + period + '" data-date="' + todayKey() +
            '" data-status="present">✓ Present</button>' +
          '<button class="btn bad-solid" data-act="markSlot" data-id="' + esc(subject.id) +
            '" data-day="' + day + '" data-period="' + period + '" data-date="' + todayKey() +
            '" data-status="absent">✕ Absent</button>' +
          '<button class="btn cancel-solid" data-act="markSlot" data-id="' + esc(subject.id) +
            '" data-day="' + day + '" data-period="' + period + '" data-date="' + todayKey() +
            '" data-status="cancelled">– Cancelled</button>' +
        '</div>'
      : '<p class="hint">Mark this class from the Today screen on ' + DAYS_FULL[day - 1] + '.</p>';

    return '<div class="sheet-head"><div class="sheet-title"><span class="subject-dot" style="background:' +
        subjectColor(currentSem().subjects.indexOf(subject)) + '"></span><h3>' + esc(subject.name) +
        '</h3></div>' + closeIcon() + '</div>' +
      '<p class="hint" style="margin-top:-6px">' + label + '</p>' +
      markButtons +
      '<button class="btn ghost wide" data-act="open" data-id="' + esc(subject.id) + '">Open subject</button>' +
      '<div style="height:8px"></div>' +
      '<button class="btn ghost wide danger-text" data-act="removeSlot" data-day="' + day +
        '" data-period="' + period + '">Remove from timetable</button>';
  }

  function slotAddHTML(id) {
    var parts = String(id || "").split("|");
    var day = clampInt(parts[0], 1, 7, 1);
    var period = clampInt(parts[1], 1, 8, 1);
    var list = currentSem().subjects;
    var options = list.map(function (s) {
      return '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>';
    }).join("");

    return '<div class="sheet-head"><h3>Add a class</h3>' + closeIcon() + '</div>' +
      '<p class="hint" style="margin-top:-6px">' + DAYS_FULL[day - 1] + ' · Period ' + period + '</p>' +
      (list.length
        ? '<div class="field"><span>Subject</span><select id="slotSubject">' + options + '</select></div>' +
          '<button class="btn primary wide" data-act="addSlotGo" data-day="' + day +
            '" data-period="' + period + '">Add to timetable</button>'
        : '<p class="hint">Add a subject first.</p>' +
          '<button class="btn primary wide" data-act="add">New subject</button>');
  }

  function initials(name) {
    var parts = String(name).trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 3);
    return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
  }

  function photoMapHTML() {
    var subjects = currentSem().subjects;
    if (!subjects.length) return '<p class="hint">Add a subject first, then map the photo.</p>';
    if (!draftMap) draftMap = {};
    if (!draftMapSubject || !findSubject(draftMapSubject)) draftMapSubject = subjects[0].id;

    var html = '<div class="map-grid">';
    for (var d = 1; d <= 7; d++) html += '<div class="map-dow">' + DAYS[d - 1] + '</div>';
    for (var p = 1; p <= 8; p++) {
      for (var day = 1; day <= 7; day++) {
        var key = day + ":" + p;
        var sid = draftMap[key];
        var subject = sid ? findSubject(sid) : null;
        var color = subject ? subjectColor(subjects.indexOf(subject)) : "";
        html += '<button class="map-cell' + (subject ? " filled" : "") +
          (sid === draftMapSubject ? " sel" : "") + '"' +
          (subject ? ' style="background:' + color + '"' : "") +
          ' data-act="mapCell" data-day="' + day + '" data-period="' + p + '">' +
          (subject ? esc(initials(subject.name)) : "P" + p) + '</button>';
      }
    }
    html += '</div>';
    return html;
  }

  function ocrProgressHTML() {
    var pct = Math.max(2, Math.min(100, Math.round(ocrProgress * 100)));
    return '<div class="ocr-progress">' +
        '<div class="ocr-progress-top"><span>Reading timetable</span><span id="ocrPct">' + pct + '%</span></div>' +
        '<div class="track"><div class="bar" id="ocrBar" style="width:' + pct + '%"></div></div>' +
        '<div class="ocr-status" id="ocrStatus">' + esc(ocrStatusText || "Starting…") + '</div>' +
      '</div>' +
      '<button class="btn ghost wide" data-act="ocrCancel">Cancel</button>';
  }

  function ocrResultHTML() {
    var summary = draftOcr.summary || { added: 0, conflicts: 0, resolved: [] };
    var groups = {};
    var order = [];
    summary.resolved.forEach(function (row) {
      var id = row.subject.id;
      if (!groups[id]) {
        groups[id] = { subject: row.subject, parts: [] };
        order.push(id);
      }
      groups[id].parts.push(DAYS[row.day - 1] + " " +
        row.periods.map(function (p) { return "P" + p; }).join(", "));
    });
    var rows = order.map(function (id) {
      var item = groups[id];
      var idx = currentSem().subjects.indexOf(item.subject);
      return '<div class="ocr-row">' +
          '<span class="subject-dot" style="background:' + subjectColor(idx < 0 ? 0 : idx) + '"></span>' +
          '<span class="ocr-name">' + esc(item.subject.name) + '</span>' +
          '<span class="ocr-when">' + esc(item.parts.join(" · ")) + '</span>' +
        '</div>';
    }).join("");
    var title = summary.added
      ? "Added " + summary.added + " class" + (summary.added === 1 ? "" : "es")
      : "Timetable already up to date";
    return '<div class="ocr-result">' +
        '<div class="ocr-result-head"><span class="ocr-check">✓</span><div>' +
          '<b>' + title + '</b>' +
          '<span>' + order.length + ' subject' + (order.length === 1 ? "" : "s") +
            ' read from the photo</span>' +
        '</div></div>' +
        (rows ? '<div class="ocr-list">' + rows + '</div>' : '') +
        (summary.conflicts
          ? '<p class="hint">Skipped ' + summary.conflicts + ' slot' +
            (summary.conflicts === 1 ? "" : "s") + ' already taken by another subject.</p>'
          : '') +
        '<div class="ocr-actions">' +
          '<button class="btn primary" data-act="close">Done</button>' +
          '<button class="btn ghost danger-text" data-act="undoOcrImport">Undo import</button>' +
        '</div>' +
      '</div>';
  }

  function importHTML() {
    var subjects = currentSem().subjects;
    var options = subjects.map(function (s) {
      return '<option value="' + esc(s.id) + '"' + (draftMapSubject === s.id ? " selected" : "") +
        '>' + esc(s.name) + '</option>';
    }).join("");

    var photoSection = "";
    if (draftPhoto) {
      photoSection = '<div class="photo-box"><img id="photoImg" src="' + draftPhoto + '" alt="Timetable photo"></div>';
      if (ocrBusy) {
        photoSection += ocrProgressHTML();
      } else if (draftOcr && draftOcr.done) {
        photoSection += ocrResultHTML();
      } else if (draftOcr && draftOcr.error) {
        photoSection += '<div class="ocr-note"><b>Couldn\'t read that timetable</b><span>' +
            esc(draftOcr.error) + '</span></div>' +
          '<button class="btn primary wide" data-act="ocrRetry">Try reading again</button>' +
          '<div style="height:8px"></div>' +
          '<button class="btn ghost wide" data-act="openManualMap">Map it manually</button>';
      } else {
        photoSection += '<button class="btn ghost wide" data-act="ocrRetry">Read timetable from photo</button>' +
          '<p class="hint" style="margin-top:7px">Subjects, days and periods are read automatically. Nothing leaves your phone.</p>';
      }

      if (subjects.length && draftShowMap) {
        photoSection += '<div class="section-label">Adjust the grid</div>' +
          '<div class="map-tools"><select id="mapSubject">' + options + '</select>' +
          '<button class="btn small" data-act="applyPhotoMap">Apply</button></div>' +
          photoMapHTML() +
          '<p class="hint">Pick a subject, then tap its cells. Tap a cell again to clear it. Apply replaces the whole week.</p>';
      } else if (subjects.length) {
        photoSection += '<button class="btn ghost wide" data-act="openManualMap">Adjust manually</button>';
      }

      photoSection += '<button class="btn ghost wide" data-act="pickPhoto">Choose another photo</button>';
    } else {
      photoSection = '<button class="btn primary wide" data-act="pickPhoto">Choose a photo</button>' +
        '<p class="hint" style="margin-top:7px">Pick a timetable photo and the subjects are added to their days and periods automatically. Nothing is uploaded.</p>';
    }

    return '<div class="sheet-head"><h3>Import timetable</h3>' + closeIcon() + '</div>' +
      '<div class="section-label first">From a photo</div>' +
      photoSection +
      '<div class="section-label">Paste text</div>' +
      '<textarea id="importTimetableText" placeholder="Mon 1,2 Data Structures&#10;Wed 3 Operating Systems&#10;Fri 2,3 DBMS" spellcheck="false" style="width:100%;min-height:104px;border-radius:10px;border:1.5px solid var(--line);background:var(--bg);color:var(--text);padding:10px;font-size:11.5px;font-family:ui-monospace,Menlo,Consolas,monospace;outline:none;resize:vertical;margin-bottom:8px"></textarea>' +
      '<button class="btn primary wide" data-act="importTextGo">Import text</button>' +
      '<p class="hint" style="margin-top:7px">One day per line: <b>Mon 1,2 Data Structures</b> or <b>Data Structures Mon 1-2</b>. Days: Mon–Sun.</p>';
  }

  function subjectFormHTML(id) {
    var subject = id ? findSubject(id) : null;
    if (id && !subject) return "";
    var title = subject ? "Edit subject" : "New subject";
    var name = subject ? esc(subject.name) : "";
    var st = subject ? stats(subject) : { a: 0, h: 0, c: 0 };

    return '<div class="sheet-head"><h3>' + title + '</h3>' + closeIcon() + '</div>' +
      '<form id="subjForm" data-id="' + (subject ? esc(subject.id) : "") + '" novalidate>' +
        '<label class="field"><span>Subject name</span>' +
          '<input id="fName" maxlength="60" placeholder="e.g. Data Structures" autocomplete="off" value="' + name + '">' +
        '</label>' +
        '<div class="three">' +
          '<label class="field"><span>Attended</span><input id="fAtt" type="number" min="0" inputmode="numeric" value="' + st.a + '"></label>' +
          '<label class="field"><span>Held</span><input id="fHeld" type="number" min="0" inputmode="numeric" value="' + st.h + '"></label>' +
          '<label class="field"><span>Cancelled</span><input id="fCancelled" type="number" min="0" inputmode="numeric" value="' + st.c + '"></label>' +
        '</div>' +
        '<p class="hint">Changing these numbers clears the saved class history for this subject. Leave them alone and use Present / Absent / Cancelled instead.</p>' +
        '<div class="section-label">Weekly timetable</div>' +
        slotDraftHTML() +
        '<div style="height:10px"></div>' +
        '<button class="btn primary wide" type="submit">' + (subject ? "Save changes" : "Add subject") + '</button>' +
      '</form>';
  }

  function slotDraftHTML() {
    var days = DAYS.map(function (name, i) {
      var d = i + 1;
      return '<button type="button" class="day-chip' + (draftDay === d ? " on" : "") +
        '" data-act="slotDay" data-day="' + d + '">' + name + '</button>';
    }).join("");

    var options = "";
    for (var p = 1; p <= 8; p++) {
      options += '<option value="' + p + '"' + (draftPeriod === p ? " selected" : "") +
        '>Period ' + p + '</option>';
    }

    return '<div class="day-picker" id="slotDayPicker">' + days + '</div>' +
      '<div class="slot-add-row"><select id="slotPeriod">' + options + '</select>' +
        '<button type="button" class="btn small" data-act="slotAddDraft">Add slot</button></div>' +
      '<div class="slot-draft-list" id="slotDraftList">' + slotDraftListHTML() + '</div>';
  }

  function slotDraftListHTML() {
    if (!draftSlots.length) {
      return '<p class="hint" style="margin:6px 0 0">No slots yet. Pick a day and period, then tap Add slot.</p>';
    }
    return draftSlots.map(function (slot, i) {
      return '<span class="slot-draft">' + DAYS[slot.day - 1] + ' P' + slot.period +
        ' <button type="button" data-act="slotRemoveDraft" data-i="' + i + '" aria-label="Remove">×</button></span>';
    }).join("");
  }

  function renderSlotDraft() {
    var picker = $("#slotDayPicker");
    if (picker) {
      picker.innerHTML = DAYS.map(function (name, i) {
        var d = i + 1;
        return '<button type="button" class="day-chip' + (draftDay === d ? " on" : "") +
          '" data-act="slotDay" data-day="' + d + '">' + name + '</button>';
      }).join("");
    }
    var list = $("#slotDraftList");
    if (list) list.innerHTML = slotDraftListHTML();
  }

  /* ---------------- sheets and actions ---------------- */

  function openSheet(type, id) {
    sheetType = type;
    sheetId = id || null;
    renderSheet();
    $("#sheet").scrollTop = 0;
    $("#scrim").classList.add("open");
    $("#sheet").classList.add("open");
    document.body.classList.add("locked");
    $("#toast").classList.add("up");
  }

  function closeSheet() {
    if (ocrBusy) {
      ocrToken++;
      ocrBusy = false;
      ocrProgress = 0;
      ocrStatusText = "";
      var worker = activeOcrWorker;
      activeOcrWorker = null;
      ocrWorkerPromise = null;
      if (worker) {
        try {
          var result = worker.terminate();
          if (result && typeof result.catch === "function") result.catch(function () {});
        } catch (e) { /* ignore */ }
      }
    }
    sheetType = null;
    sheetId = null;
    $("#sheet").classList.remove("open");
    $("#scrim").classList.remove("open");
    document.body.classList.remove("locked");
    $("#toast").classList.remove("up");
  }

  function openSubjectForm(id) {
    var subject = id ? findSubject(id) : null;
    draftSlots = subject ? subject.slots.map(function (slot) {
      return { day: slot.day, period: slot.period };
    }) : [];
    draftDay = draftSlots.length ? draftSlots[0].day : 1;
    draftPeriod = draftSlots.length ? draftSlots[0].period : 1;
    openSheet("subject", id || null);
  }

  function openEntry(subjectId, entryId) {
    openSheet("entry", subjectId + "|" + entryId);
  }

  function openDay(key) {
    openSheet("day", key);
  }

  function openSlot(day, period) {
    openSheet("slot", day + "|" + period);
  }

  function openSlotAdd(day, period) {
    openSheet("slotAdd", day + "|" + period);
  }

  function openImport() {
    draftPhoto = null;
    draftMap = null;
    draftMapSubject = null;
    draftOcr = null;
    draftShowMap = false;
    openSheet("import");
  }

  function switchTab(name) {
    tab = name;
    window.scrollTo(0, 0);
    render();
  }

  function closeConfirm() {
    confirmCb = null;
    $("#dialogScrim").classList.remove("open");
  }

  function askConfirm(title, message, yesLabel, cb) {
    confirmCb = cb;
    $("#dlgTitle").textContent = title;
    $("#dlgMsg").textContent = message;
    $("#dlgYes").textContent = yesLabel;
    $("#dialogScrim").classList.add("open");
  }

  function hideToast() {
    $("#toast").classList.remove("show");
  }

  function showToast(message, actionLabel, action) {
    $("#toastMsg").textContent = message;
    var btn = $("#toastAct");
    if (actionLabel) {
      btn.textContent = actionLabel;
      btn.classList.remove("hidden");
      btn.onclick = function () {
        hideToast();
        action();
      };
    } else {
      btn.classList.add("hidden");
      btn.onclick = null;
    }
    $("#toast").classList.toggle("up", $("#sheet").classList.contains("open"));
    $("#toast").classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 4200);
  }

  function refreshAfterMark(subjectId, date) {
    persist();
    renderView();
    if (sheetType === "detail" && sheetId === subjectId) renderSheet();
    if (sheetType === "day" && sheetId === date) renderSheet();
    if (sheetType === "slot") renderSheet();
  }

  function markSubject(id, status) {
    var subject = findSubject(id);
    if (!subject) return;
    var entry = {
      id: uid(),
      t: Date.now(),
      date: todayKey(),
      status: status,
      slot: null
    };
    subject.log.push(entry);
    if (subject.log.length > MAX_LOG) subject.log.splice(0, subject.log.length - MAX_LOG);
    refreshAfterMark(subject.id, entry.date);
    showToast(statusLabel(status) + " · " + subject.name, "Undo", function () {
      removeEntryById(subject, entry.id);
      refreshAfterMark(subject.id, entry.date);
    });
  }

  function markSlot(id, day, period, status, date) {
    var subject = findSubject(id);
    if (!subject) return;
    var key = date || todayKey();
    var slot = { day: clampInt(day, 1, 7, 1), period: clampInt(period, 1, 8, 1) };
    var existing = findEntryFor(subject, key, slot);

    if (existing) {
      if (existing.status === status) {
        showToast("Already marked " + statusLabel(status).toLowerCase());
        return;
      }
      var old = existing.status;
      existing.status = status;
      refreshAfterMark(subject.id, key);
      showToast("Changed to " + statusLabel(status) + " · " + subject.name, "Undo", function () {
        existing.status = old;
        refreshAfterMark(subject.id, key);
      });
      return;
    }

    var entry = {
      id: uid(),
      t: Date.now(),
      date: key,
      status: status,
      slot: slot
    };
    subject.log.push(entry);
    if (subject.log.length > MAX_LOG) subject.log.splice(0, subject.log.length - MAX_LOG);
    refreshAfterMark(subject.id, key);
    showToast(statusLabel(status) + " · " + subject.name, "Undo", function () {
      removeEntryById(subject, entry.id);
      refreshAfterMark(subject.id, key);
    });
  }

  function entryStatus(status) {
    var parts = String(sheetId || "").split("|");
    var subject = findSubject(parts[0]);
    var entry = subject ? findEntry(subject, parts[1]) : null;
    if (!subject || !entry) return;
    var old = entry.status;
    entry.status = status;
    persist();
    renderView();
    renderSheet();
    showToast("Changed to " + statusLabel(status), "Undo", function () {
      entry.status = old;
      persist();
      renderView();
      renderSheet();
    });
  }

  function entryDelete() {
    var parts = String(sheetId || "").split("|");
    var subject = findSubject(parts[0]);
    var entry = subject ? findEntry(subject, parts[1]) : null;
    if (!subject || !entry) return;
    askConfirm("Delete this record?", "The class will be removed from " + subject.name + " and the counts will be adjusted.", "Delete", function () {
      closeConfirm();
      removeEntryById(subject, entry.id);
      persist();
      closeSheet();
      renderView();
      showToast("Record deleted");
    });
  }

  function dayEntryStatus(sid, eid, status) {
    var subject = findSubject(sid);
    var entry = subject ? findEntry(subject, eid) : null;
    if (!subject || !entry) return;
    var old = entry.status;
    entry.status = status;
    persist();
    renderView();
    if (sheetType === "day") renderSheet();
    showToast("Changed to " + statusLabel(status), "Undo", function () {
      entry.status = old;
      persist();
      renderView();
      if (sheetType === "day") renderSheet();
    });
  }

  function dayEntryDelete(sid, eid) {
    var subject = findSubject(sid);
    var entry = subject ? findEntry(subject, eid) : null;
    if (!subject || !entry) return;
    askConfirm("Delete this record?", "It will be removed from " + subject.name + " and the counts will be adjusted.", "Delete", function () {
      closeConfirm();
      removeEntryById(subject, entry.id);
      persist();
      renderView();
      if (sheetType === "day") renderSheet();
      showToast("Record deleted");
    });
  }

  function backfill(dateKeyValue) {
    var sid = $("#bfSubject") ? $("#bfSubject").value : "";
    var status = $("#bfStatus") ? $("#bfStatus").value : "present";
    var subject = findSubject(sid);
    if (!subject) return;
    var entry = {
      id: uid(),
      t: Date.now(),
      date: dateKeyValue,
      status: status,
      slot: null
    };
    subject.log.push(entry);
    persist();
    renderView();
    if (sheetType === "day") renderSheet();
    showToast("Added " + statusLabel(status).toLowerCase() + " for " + subject.name, "Undo", function () {
      removeEntryById(subject, entry.id);
      persist();
      renderView();
      if (sheetType === "day") renderSheet();
    });
  }

  function setTarget(value) {
    var v = clampInt(value, 1, 100, state.target);
    state.target = v;
    persist();
    render();
    if (sheetType === "settings") renderSheet();
  }

  function addSlotToSubject(subject, day, period) {
    var exists = subject.slots.some(function (slot) {
      return slot.day === day && slot.period === period;
    });
    if (exists) return false;
    var conflict = findConflict(subject.id, day, period);
    if (conflict) {
      showToast(DAYS[day - 1] + " P" + period + " is taken by " + conflict.name);
      return false;
    }
    subject.slots.push({ day: day, period: period });
    subject.slots.sort(function (a, b) { return a.day - b.day || a.period - b.period; });
    return true;
  }

  function removeSlot(day, period) {
    var subject = findSlotSubject(day, period);
    if (!subject) return;
    subject.slots = subject.slots.filter(function (slot) {
      return !(slot.day === day && slot.period === period);
    });
    persist();
    closeSheet();
    render();
    showToast("Removed " + DAYS[day - 1] + " P" + period + " from " + subject.name);
  }

  function addSlotGo(day, period) {
    var sid = $("#slotSubject") ? $("#slotSubject").value : "";
    var subject = findSubject(sid);
    if (!subject) return;
    if (addSlotToSubject(subject, day, period)) {
      persist();
      closeSheet();
      render();
      showToast("Added " + subject.name + " · " + DAYS[day - 1] + " P" + period);
    }
  }

  function addDraftSlot() {
    var form = $("#subjForm");
    if (!form) return;
    var periodSelect = $("#slotPeriod");
    var period = periodSelect ? clampInt(periodSelect.value, 1, 8, 1) : draftPeriod;
    draftPeriod = period;
    var day = draftDay;
    var subjectId = form.getAttribute("data-id");
    var exists = draftSlots.some(function (slot) { return slot.day === day && slot.period === period; });
    if (exists) {
      showToast("That slot is already added");
      return;
    }
    var conflict = findConflict(subjectId, day, period);
    if (conflict) {
      showToast(DAYS[day - 1] + " P" + period + " is taken by " + conflict.name);
      return;
    }
    draftSlots.push({ day: day, period: period });
    draftSlots.sort(function (a, b) { return a.day - b.day || a.period - b.period; });
    renderSlotDraft();
  }

  function removeDraftSlot(index) {
    if (index < 0 || index >= draftSlots.length) return;
    draftSlots.splice(index, 1);
    renderSlotDraft();
  }

  function notifyToggle() {
    state.notify.enabled = !state.notify.enabled;
    if (state.notify.enabled && window.AndroidApp && typeof window.AndroidApp.requestNotifications === "function") {
      try { window.AndroidApp.requestNotifications(); } catch (e) { /* ignore */ }
    }
    persist();
    syncNotifications();
    if (sheetType === "settings") renderSheet();
    showToast(state.notify.enabled ? "Class reminders on" : "Class reminders off");
  }

  /* ---------------- timetable import ---------------- */

  function parseTimetableText(text) {
    var dayMap = {
      mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
      thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5,
      sat: 6, saturday: 6, sun: 7, sunday: 7
    };
    var dayRe = /\b(mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/i;
    var periodRe = /^\s*(?:p|period|pd)?\s*(\d{1,2}(?:\s*(?:,|&|-|–|—|to)\s*\d{1,2})*)/i;
    var results = [];

    String(text || "").split(/\n/).forEach(function (rawLine) {
      var line = rawLine.trim();
      if (!line || /^#/.test(line)) return;
      var match = line.match(dayRe);
      if (!match) return;
      var day = dayMap[match[1].toLowerCase().replace(/[^a-z]/g, "")];
      if (!day) return;

      var before = line.slice(0, match.index);
      var after = line.slice(match.index + match[0].length);
      var periods = [];
      var pm = after.match(periodRe);
      if (pm && pm[1]) {
        periods = pm[1].split(/\s*(?:,|&|-|–|—|to)\s*/i)
          .map(function (x) { return parseInt(x, 10); })
          .filter(function (n) { return n >= 1 && n <= 8; });
        after = after.slice(pm[0].length);
      }
      if (!periods.length) {
        var pm2 = before.match(/(?:p|period|pd)?\s*(\d{1,2}(?:\s*(?:,|&|-|–|—|to)\s*\d{1,2})*)\s*$/i);
        if (pm2 && pm2[1]) {
          periods = pm2[1].split(/\s*(?:,|&|-|–|—|to)\s*/i)
            .map(function (x) { return parseInt(x, 10); })
            .filter(function (n) { return n >= 1 && n <= 8; });
          before = before.slice(0, pm2.index);
        }
      }
      if (!periods.length) {
        var whole = line.match(/\b(?:p|period|pd)\s*(\d{1,2})\b/i);
        if (whole) {
          var n = parseInt(whole[1], 10);
          if (n >= 1 && n <= 8) periods = [n];
          before = before.replace(whole[0], " ");
          after = after.replace(whole[0], " ");
        }
      }
      if (!periods.length) periods = [1];

      var name = (before + " " + after)
        .replace(/[\u2013\u2014]/g, " ")
        .replace(/[|•·:;()\[\]]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (!name) return;
      results.push({ name: name.slice(0, 60), day: day, periods: periods });
    });
    return results;
  }

  function normalizeSubjectKey(name) {
    return String(name || "").toLowerCase()
      .replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  }

  function editDistance(a, b) {
    if (a === b) return 0;
    var prev = [];
    var i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      var cur = [i];
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(
          prev[j] + 1,
          cur[j - 1] + 1,
          prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1)
        );
      }
      prev = cur;
    }
    return prev[b.length];
  }

  function namesClose(a, b) {
    a = normalizeSubjectKey(a);
    b = normalizeSubjectKey(b);
    if (!a || !b) return false;
    if (a === b) return true;
    var numbersA = (a.match(/\d+/g) || []).join(",");
    var numbersB = (b.match(/\d+/g) || []).join(",");
    if (numbersA !== numbersB) return false;
    if (Math.min(a.length, b.length) < 4) return false;
    var limit = Math.max(1, Math.floor(Math.max(a.length, b.length) * 0.2));
    return editDistance(a, b) <= limit;
  }

  function findSubjectByLooseName(name) {
    var exact = findSubjectByName(name);
    if (exact) return exact;
    var list = currentSem().subjects;
    for (var i = 0; i < list.length; i++) {
      if (namesClose(list[i].name, name)) return list[i];
    }
    return null;
  }

  function applyImported(entries, options) {
    options = options || {};
    if (!entries.length) {
      if (!options.quiet) showToast("Couldn't read any timetable lines");
      return null;
    }
    var sem = currentSem();
    var before = {};
    sem.subjects.forEach(function (subject) {
      before[subject.id] = subject.slots.map(function (slot) {
        return { day: slot.day, period: slot.period };
      });
    });
    var added = 0;
    var conflicts = 0;
    var createdIds = [];
    var resolved = [];
    entries.forEach(function (item) {
      var subject = findSubjectByLooseName(item.name);
      if (!subject) {
        subject = {
          id: uid(),
          name: item.name,
          base: { a: 0, h: 0, c: 0 },
          slots: [],
          log: []
        };
        sem.subjects.push(subject);
        createdIds.push(subject.id);
      }
      resolved.push({ subject: subject, day: item.day, periods: item.periods.slice() });
      item.periods.forEach(function (period) {
        var exists = subject.slots.some(function (slot) {
          return slot.day === item.day && slot.period === period;
        });
        if (exists) return;
        var conflict = findConflict(subject.id, item.day, period);
        if (conflict) {
          conflicts++;
          return;
        }
        subject.slots.push({ day: item.day, period: period });
        added++;
      });
      subject.slots.sort(function (a, b) { return a.day - b.day || a.period - b.period; });
    });
    persist();
    syncNotificationsSoon();
    if (options.keepOpen) {
      render();
    } else {
      closeSheet();
      render();
      showToast("Imported " + added + " slot" + (added === 1 ? "" : "s") +
        (conflicts ? " · " + conflicts + " conflict" + (conflicts === 1 ? "" : "s") : ""));
    }
    return {
      added: added,
      conflicts: conflicts,
      createdIds: createdIds,
      resolved: resolved,
      before: before
    };
  }

  function importTimetableText() {
    var area = $("#importTimetableText");
    var text = area ? area.value : "";
    if (!text.trim()) {
      showToast("Paste a timetable first");
      return;
    }
    applyImported(parseTimetableText(text));
  }

  /* ---------------- photo import ---------------- */

  function pickPhoto() {
    if (window.AndroidApp && typeof window.AndroidApp.pickPhoto === "function") {
      try {
        window.AndroidApp.pickPhoto();
        return;
      } catch (e) { /* fall through to file input */ }
    }
    var input = $("#photoFile");
    if (input) input.click();
  }

  function applyPhotoMap() {
    if (!draftMap) return;
    var sem = currentSem();
    sem.subjects.forEach(function (subject) { subject.slots = []; });
    Object.keys(draftMap).forEach(function (key) {
      var parts = key.split(":");
      var subject = findSubject(draftMap[key]);
      if (subject) {
        subject.slots.push({ day: parseInt(parts[0], 10), period: parseInt(parts[1], 10) });
      }
    });
    sem.subjects.forEach(function (subject) {
      subject.slots.sort(function (a, b) { return a.day - b.day || a.period - b.period; });
    });
    persist();
    closeSheet();
    render();
    syncNotificationsSoon();
    showToast("Timetable updated from photo");
  }

  function mapCell(day, period) {
    if (!draftMapSubject) return;
    if (!draftMap) draftMap = {};
    var key = day + ":" + period;
    if (draftMap[key] === draftMapSubject) delete draftMap[key];
    else draftMap[key] = draftMapSubject;
    renderSheet();
  }

  /* ---------- on-device timetable OCR ---------- */

  function paintOcrProgress() {
    var pct = Math.max(2, Math.min(100, Math.round(ocrProgress * 100)));
    var bar = document.getElementById("ocrBar");
    var label = document.getElementById("ocrPct");
    var text = document.getElementById("ocrStatus");
    if (bar) bar.style.width = pct + "%";
    if (label) label.textContent = pct + "%";
    if (text) text.textContent = ocrStatusText || "Working…";
  }

  function setOcrStatus(text, progress) {
    if (text) ocrStatusText = text;
    if (typeof progress === "number") ocrProgress = Math.max(ocrProgress, Math.min(1, progress));
    paintOcrProgress();
  }

  function ocrCheck(token) {
    if (token !== ocrToken) throw new Error("cancelled");
  }

  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (tessLoadPromise) return tessLoadPromise;
    tessLoadPromise = new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = "vendor/tesseract.min.js";
      script.async = true;
      script.onload = function () {
        if (window.Tesseract) resolve(window.Tesseract);
        else { tessLoadPromise = null; reject(new Error("Text reader did not load")); }
      };
      script.onerror = function () {
        tessLoadPromise = null;
        reject(new Error("Text reader did not load"));
      };
      document.head.appendChild(script);
    });
    return tessLoadPromise;
  }

  function getOcrWorker() {
    if (activeOcrWorker) return Promise.resolve(activeOcrWorker);
    if (ocrWorkerPromise) return ocrWorkerPromise;
    ocrWorkerPromise = loadTesseract().then(function (T) {
      return T.createWorker("eng", 1, {
        workerPath: "vendor/tesseract-worker-bundle.js",
        langPath: "vendor",
        workerBlobURL: false,
        cacheMethod: "none",
        gzip: true,
        logger: function (message) {
          if (!ocrBusy || !message || !message.status) return;
          var status = String(message.status);
          var p = typeof message.progress === "number" ? message.progress : 0;
          if (/recogniz/i.test(status)) {
            ocrProgress = Math.max(ocrProgress, ocrPhaseBase + p * ocrPhaseSpan);
            if (ocrPhaseBase < 0.5) ocrStatusText = "Reading the photo…";
          } else if (/language|traineddata/i.test(status)) {
            ocrProgress = Math.max(ocrProgress, 0.06 + p * 0.05);
            ocrStatusText = "Loading the text reader…";
          } else if (/initial/i.test(status)) {
            ocrProgress = Math.max(ocrProgress, 0.03 + p * 0.02);
            ocrStatusText = "Starting the text reader…";
          } else {
            ocrProgress = Math.max(ocrProgress, 0.02 + p * 0.02);
            ocrStatusText = "Preparing…";
          }
          paintOcrProgress();
        }
      });
    }).then(function (worker) {
      activeOcrWorker = worker;
      ocrWorkerPromise = null;
      return worker;
    }).catch(function (err) {
      ocrWorkerPromise = null;
      throw err;
    });
    return ocrWorkerPromise;
  }

  function cancelOcr() {
    ocrToken++;
    ocrBusy = false;
    ocrProgress = 0;
    ocrStatusText = "";
    var worker = activeOcrWorker;
    activeOcrWorker = null;
    ocrWorkerPromise = null;
    if (worker) {
      try {
        var result = worker.terminate();
        if (result && typeof result.catch === "function") result.catch(function () {});
      } catch (e) { /* ignore */ }
    }
    if (sheetType === "import") renderSheet();
  }

  function startAutoOcr() {
    if (!draftPhoto) return;
    if (ocrBusy) cancelOcr();
    var token = ++ocrToken;
    ocrBusy = true;
    draftOcr = null;
    draftShowMap = false;
    ocrProgress = 0.01;
    ocrStatusText = "Preparing photo…";
    if (sheetType !== "import") openSheet("import");
    else renderSheet();
    readTimetablePhoto(draftPhoto, token).then(function (result) {
      if (token !== ocrToken) return;
      if (result && result.entries && result.entries.length) {
        var summary = applyImported(result.entries, { keepOpen: true, quiet: true });
        ocrBusy = false;
        ocrProgress = 1;
        ocrStatusText = "";
        draftOcr = { done: true, entries: result.entries, grid: result.grid, summary: summary };
        renderSheet();
        showToast("Timetable read from photo");
      } else {
        ocrBusy = false;
        ocrProgress = 0;
        draftOcr = { error: (result && result.reason) || "No timetable grid was found." };
        renderSheet();
      }
    }).catch(function (err) {
      if (token !== ocrToken) return;
      ocrBusy = false;
      ocrProgress = 0;
      draftOcr = { error: err && err.message ? err.message : "Couldn't read that photo." };
      renderSheet();
    });
  }

  function openManualMap() {
    var list = currentSem().subjects;
    if (!list.length) {
      showToast("Add a subject first");
      return;
    }
    draftShowMap = true;
    draftMap = {};
    list.forEach(function (subject) {
      subject.slots.forEach(function (slot) {
        draftMap[slot.day + ":" + slot.period] = subject.id;
      });
    });
    draftMapSubject = draftMapSubject && findSubject(draftMapSubject) ? draftMapSubject : list[0].id;
    renderSheet();
  }

  function undoOcrImport() {
    var info = draftOcr;
    if (!info || !info.summary) return;
    var created = {};
    info.summary.createdIds.forEach(function (id) { created[id] = true; });
    var sem = currentSem();
    sem.subjects = sem.subjects.filter(function (subject) { return !created[subject.id]; });
    sem.subjects.forEach(function (subject) {
      if (info.summary.before[subject.id]) {
        subject.slots = info.summary.before[subject.id].map(function (slot) {
          return { day: slot.day, period: slot.period };
        });
      }
    });
    persist();
    render();
    syncNotificationsSoon();
    draftOcr = null;
    draftShowMap = false;
    closeSheet();
    showToast("Photo import undone");
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var image = new Image();
      image.onload = function () { resolve(image); };
      image.onerror = function () { reject(new Error("Couldn't open that photo")); };
      image.src = src;
    });
  }

  function imageToCanvas(image, maxDim) {
    var width = image.naturalWidth || image.width;
    var height = image.naturalHeight || image.height;
    var scale = Math.min(1, maxDim / Math.max(width, height));
    var canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function rotateCanvas(source, degrees) {
    if (!degrees) return source;
    var canvas = document.createElement("canvas");
    canvas.width = source.height;
    canvas.height = source.width;
    var ctx = canvas.getContext("2d");
    if (degrees === 90) {
      ctx.translate(canvas.width, 0);
      ctx.rotate(Math.PI / 2);
    } else {
      ctx.translate(0, canvas.height);
      ctx.rotate(-Math.PI / 2);
    }
    ctx.drawImage(source, 0, 0);
    return canvas;
  }

  function parseTsvWords(tsv) {
    var words = [];
    String(tsv || "").split(/\r?\n/).forEach(function (line) {
      var cols = line.split("\t");
      if (cols.length < 12 || cols[0] !== "5") return;
      var text = String(cols[11] || "").trim();
      if (!text) return;
      var conf = parseFloat(cols[10]);
      if (!isFinite(conf)) conf = 0;
      var left = parseInt(cols[6], 10) || 0;
      var top = parseInt(cols[7], 10) || 0;
      var width = parseInt(cols[8], 10) || 0;
      var height = parseInt(cols[9], 10) || 0;
      if (width <= 0 || height <= 0) return;
      words.push({
        text: text, left: left, top: top, width: width, height: height,
        conf: conf, cx: left + width / 2, cy: top + height / 2
      });
    });
    return words;
  }

  function median(values) {
    if (!values.length) return 0;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function dayNumberFromWord(text) {
    var t = String(text || "").toLowerCase().replace(/[^a-z]/g, "");
    if (/^(mon|monday|mo)$/.test(t)) return 1;
    if (/^(tue|tues|tuesday|tu)$/.test(t)) return 2;
    if (/^(wed|weds|wednesday|we)$/.test(t)) return 3;
    if (/^(thu|thur|thurs|thursday|th)$/.test(t)) return 4;
    if (/^(fri|friday|fr)$/.test(t)) return 5;
    if (/^(sat|saturday|sa)$/.test(t)) return 6;
    if (/^(sun|sunday|su)$/.test(t)) return 7;
    return 0;
  }

  function periodNumberFromWord(text) {
    var t = String(text || "").replace(/[^A-Za-z0-9]/g, "");
    var match = t.match(/^(?:p|pd|period|hr|hour|class)?(\d{1,2})$/i);
    if (!match) return 0;
    var n = parseInt(match[1], 10);
    return n >= 1 && n <= 8 ? n : 0;
  }

  function clusterWords(words, axis, keyFn, tolerance) {
    var items = [];
    words.forEach(function (word) {
      var key = keyFn(word.text);
      if (!key) return;
      items.push({ word: word, key: key, coord: axis === "x" ? word.cx : word.cy, conf: word.conf });
    });
    items.sort(function (a, b) { return a.coord - b.coord; });
    var groups = [];
    items.forEach(function (item) {
      var group = groups[groups.length - 1];
      if (!group || item.coord - group.last > tolerance) {
        groups.push({ items: [item], last: item.coord });
      } else {
        group.items.push(item);
        group.last = item.coord;
      }
    });
    groups.forEach(function (group) {
      var unique = {};
      group.items.forEach(function (item) {
        if (!unique[item.key] || item.conf > unique[item.key].conf) unique[item.key] = item;
      });
      group.unique = Object.keys(unique).map(function (key) { return unique[key]; })
        .sort(function (a, b) { return a.coord - b.coord; });
      group.distinct = group.unique.length;
      group.center = group.items.reduce(function (sum, item) { return sum + item.coord; }, 0) / group.items.length;
    });
    return groups;
  }

  function pickDayCluster(words) {
    var candidates = words.filter(function (word) {
      return dayNumberFromWord(word.text) > 0 && word.conf >= 35 && word.text.length <= 12;
    });
    if (candidates.length < 2) return null;
    var tolerance = Math.max(10, median(candidates.map(function (w) { return w.height; })) * 0.8);
    var horizontal = clusterWords(candidates, "y", dayNumberFromWord, tolerance);
    var vertical = clusterWords(candidates, "x", dayNumberFromWord, tolerance);
    var best = null;
    function consider(group, axis) {
      if (group.distinct < 2) return;
      if (!best || group.distinct > best.group.distinct ||
          (group.distinct === best.group.distinct && axis === "x")) {
        best = {
          axis: axis,
          group: group,
          items: group.unique.map(function (item) {
            return {
              day: item.key,
              center: axis === "x" ? item.word.cx : item.word.cy,
              conf: item.conf
            };
          })
        };
      }
    }
    horizontal.forEach(function (group) { consider(group, "x"); });
    vertical.forEach(function (group) { consider(group, "y"); });
    return best;
  }

  function pickPeriodCluster(words, dayAxis, dayItems) {
    var candidates = words.filter(function (word) {
      return periodNumberFromWord(word.text) > 0 && word.conf >= 30 && word.text.length <= 8;
    });
    if (candidates.length < 2) return null;
    var axis = dayAxis === "x" ? "x" : "y";
    var tolerance = Math.max(8, median(candidates.map(function (w) { return w.height; })) * 0.8);
    var groups = clusterWords(candidates, axis, periodNumberFromWord, tolerance);
    var dayMin = Math.min.apply(null, dayItems.map(function (item) { return item.center; }));
    var dayMax = Math.max.apply(null, dayItems.map(function (item) { return item.center; }));
    var best = null;
    groups.forEach(function (group) {
      if (group.distinct < 2) return;
      var explicit = group.unique.some(function (item) {
        return /p|period|hr|hour|class/i.test(item.word.text);
      });
      if (!explicit && group.distinct < 3) return;
      if (dayAxis === "x" && !explicit && group.center > dayMin && group.center < dayMax) return;
      if (dayAxis === "y" && !explicit && group.center > dayMin && group.center < dayMax) return;
      var score = group.distinct * 10 + (explicit ? 5 : 0);
      if (!best || score > best.score) {
        best = {
          group: group,
          score: score,
          items: group.unique.map(function (item) {
            return {
              period: item.key,
              center: axis === "x" ? item.word.cy : item.word.cx,
              conf: item.conf
            };
          })
        };
      }
    });
    return best;
  }

  function fitPeriods(items) {
    if (!items.length) return [];
    var sorted = items.slice().sort(function (a, b) { return a.period - b.period; });
    if (sorted.length === 1) return [{ period: sorted[0].period, center: sorted[0].center }];
    var maxPeriod = sorted[sorted.length - 1].period;
    var targetMax = maxPeriod >= 7 ? 8 : maxPeriod;
    var n = sorted.length;
    var sx = 0, sy = 0, sxx = 0, sxy = 0;
    sorted.forEach(function (item) {
      sx += item.period;
      sy += item.center;
      sxx += item.period * item.period;
      sxy += item.period * item.center;
    });
    var denom = n * sxx - sx * sx;
    if (!denom) return sorted;
    var slope = (n * sxy - sx * sy) / denom;
    var intercept = (sy - slope * sx) / n;
    if (!isFinite(slope) || Math.abs(slope) < 4) return sorted;
    var maxError = 0;
    sorted.forEach(function (item) {
      maxError = Math.max(maxError, Math.abs((intercept + slope * item.period) - item.center));
    });
    if (maxError > Math.abs(slope) * 0.35) return sorted;
    var result = [];
    for (var p = 1; p <= targetMax; p++) {
      result.push({ period: p, center: intercept + slope * p });
    }
    return result;
  }

  function axisBounds(items, pitch, max) {
    return items.map(function (item, index) {
      var left = index === 0 ? item.center - pitch / 2 :
        (items[index - 1].center + item.center) / 2;
      var right = index === items.length - 1 ? item.center + pitch / 2 :
        (item.center + items[index + 1].center) / 2;
      return {
        center: item.center,
        left: Math.max(0, Math.min(max, left)),
        right: Math.max(0, Math.min(max, right))
      };
    });
  }

  function cleanCellName(raw) {
    var source = String(raw || "").replace(/\s+/g, " ").trim();
    if (!source) return "";
    if (/^(room|rm|lab|hall|lt|ltc|lhc|lh|block|floor|classroom|tutorial|tut|seminar|sr)\b/i.test(source) && /\d/.test(source)) return "";
    if (/^(dr|prof|professor|mr|mrs|ms|miss|sir|madam|maam)\b/i.test(source)) return "";
    source = source.replace(/\s+(room|rm|lab|hall|lt|ltc|lhc|lh|block|floor)\b\s*[-:#]?\s*[A-Za-z0-9]+\s*$/i, "");
    var text = source
      .replace(/[\u2018\u2019\u201c\u201d"'`]/g, "")
      .replace(/[|¦©®•·=~_+]+/g, " ")
      .replace(/[\[\]{}<>]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) return "";
    var tokens = text.split(" ").filter(function (token) {
      if (!/[A-Za-z]/.test(token)) return false;
      var letters = token.replace(/[^A-Za-z]/g, "");
      if (!letters) return false;
      if (letters.length === 1 && !/^[IVX]$/i.test(letters)) return false;
      return true;
    });
    text = tokens.join(" ").replace(/^[^A-Za-z]+|[^A-Za-z0-9)]+$/g, "").trim();
    var letterCount = (text.match(/[A-Za-z]/g) || []).length;
    if (letterCount < 2) return "";
    if (/^(break|lunch|recess|free|your classes|empty slot|class|period|day|time|subject|teacher|room)$/i.test(text)) return "";
    if (/^(room|rm|lab|hall|block|floor|classroom|tutorial|tut|seminar)\b/i.test(text) && /\d/.test(text)) return "";
    if (text === text.toUpperCase() && (text.length > 6 || text.indexOf(" ") > 0)) {
      text = text.toLowerCase().replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); });
    }
    text = text
      .replace(/\bPoftware\b/gi, "Software")
      .replace(/\bDperating\b/gi, "Operating")
      .replace(/\b0perating\b/gi, "Operating")
      .replace(/\bOperatmg\b/gi, "Operating")
      .replace(/\bEngmeering\b/gi, "Engineering")
      .replace(/\bNetwerks\b/gi, "Networks");
    return text.slice(0, 60).trim();
  }

  function ocrNamesClose(a, b) {
    if (namesClose(a, b)) return true;
    var na = normalizeSubjectKey(a);
    var nb = normalizeSubjectKey(b);
    if (Math.min(na.length, nb.length) < 4) return false;
    return na.indexOf(nb) === 0 || nb.indexOf(na) === 0;
  }

  function subjectTextScore(text) {
    var t = String(text || "").trim();
    var letters = (t.match(/[A-Za-z]/g) || []).length;
    var vowels = (t.match(/[aeiouAEIOU]/g) || []).length;
    var digits = (t.match(/\d/g) || []).length;
    var words = t.split(/\s+/).filter(Boolean).length;
    if (letters < 2) return 0;
    if (letters >= 5 && vowels === 0) return 0;
    var score = letters + Math.min(vowels, 8) * 0.8 + (words > 1 ? 1.5 : 0) - digits * 0.8;
    if (words === 1 && /^[A-Z]{2,6}$/.test(t)) score = Math.max(score, 5.5);
    return score;
  }

  function cellTextFromWords(words) {
    if (!words || !words.length) return { text: "", conf: 0 };
    var tolerance = Math.max(7, median(words.map(function (w) { return w.height; })) * 0.6);
    var sorted = words.slice().sort(function (a, b) { return a.cy - b.cy || a.cx - b.cx; });
    var lines = [];
    sorted.forEach(function (word) {
      var line = lines[lines.length - 1];
      if (!line || Math.abs(word.cy - line.cy) > tolerance) {
        lines.push({ cy: word.cy, words: [word] });
      } else {
        line.words.push(word);
        line.cy = (line.cy * (line.words.length - 1) + word.cy) / line.words.length;
      }
    });
    var parts = [];
    lines.forEach(function (line) {
      var raw = line.words.sort(function (a, b) { return a.cx - b.cx; })
        .map(function (word) { return word.text; }).join(" ");
      var text = cleanCellName(raw);
      var score = subjectTextScore(text);
      if (text && score >= 4) parts.push({ text: text, score: score });
    });
    parts.sort(function (a, b) { return b.score - a.score; });
    var text = parts.length ? parts[0].text : "";
    for (var i = 1; i < parts.length; i++) {
      if (text.indexOf(parts[i].text) >= 0 || parts[i].text.indexOf(text) >= 0) continue;
      var combined = text + " " + parts[i].text;
      if (combined.length <= 60) text = combined;
    }
    var conf = words.reduce(function (sum, word) { return sum + word.conf; }, 0) / words.length;
    return { text: text, conf: conf };
  }

  function buildGrid(words, width, height) {
    var dayInfo = pickDayCluster(words);
    if (!dayInfo) return null;
    var periodInfo = pickPeriodCluster(words, dayInfo.axis, dayInfo.items);
    if (!periodInfo) return null;
    if (dayInfo.items.length < 2) return null;
    var periods = fitPeriods(periodInfo.items);
    if (periods.length < 2) return null;

    var dayCenters = dayInfo.items.map(function (item) { return item.center; });
    var dayPitch = median(dayCenters.slice(1).map(function (center, i) { return center - dayCenters[i]; }));
    var periodCenters = periods.map(function (item) { return item.center; });
    var periodPitch = Math.abs(median(periodCenters.slice(1).map(function (center, i) { return center - periodCenters[i]; })));
    if (!(dayPitch > 8) || !(periodPitch > 8)) return null;

    var dayMax = dayInfo.axis === "x" ? width : height;
    var periodMax = dayInfo.axis === "x" ? height : width;
    var dayBounds = axisBounds(dayInfo.items, dayPitch, dayMax);
    var periodBounds = axisBounds(periods, periodPitch, periodMax);

    var grid = {
      transposed: dayInfo.axis === "y",
      days: [],
      periods: [],
      width: width,
      height: height,
      dayPitch: dayPitch,
      periodPitch: periodPitch,
      words: {},
      text: {},
      meta: {}
    };
    dayInfo.items.forEach(function (item, i) {
      grid.days.push({ day: item.day, center: item.center, left: dayBounds[i].left, right: dayBounds[i].right });
    });
    periods.forEach(function (item, i) {
      grid.periods.push({ period: item.period, center: item.center, left: periodBounds[i].left, right: periodBounds[i].right });
    });

    var usable = words.filter(function (w) { return w.conf >= 20; });
    var medHeight = median(usable.map(function (w) { return w.height; })) || 10;
    usable.forEach(function (word) {
      if (dayNumberFromWord(word.text) > 0 || periodNumberFromWord(word.text) > 0) return;
      if (word.text.length > 40) return;
      if (word.height > medHeight * 2.2) return;
      if (word.width > dayPitch * 1.6) return;
      var dayAxis = dayInfo.axis;
      var periodAxis = dayAxis === "x" ? "y" : "x";
      var dayPick = nearestItem(grid.days, word, dayAxis, dayPitch);
      if (!dayPick || dayPick.distance > dayPitch * 0.72) return;
      var periodPick = nearestItem(grid.periods, word, periodAxis, periodPitch);
      if (!periodPick || periodPick.distance > periodPitch * 0.78) return;
      var key = dayPick.item.day + ":" + periodPick.item.period;
      if (!grid.words[key]) grid.words[key] = [];
      grid.words[key].push(word);
    });

    Object.keys(grid.words).forEach(function (key) {
      var cell = cellTextFromWords(grid.words[key]);
      if (cell.text) {
        grid.text[key] = cell.text;
        grid.meta[key] = { conf: cell.conf };
      }
    });
    return grid;
  }

  function nearestItem(items, word, axis, pitch) {
    var coord = axis === "x" ? word.cx : word.cy;
    var best = null;
    items.forEach(function (item) {
      var distance = Math.abs(coord - item.center);
      if (!best || distance < best.distance) best = { item: item, distance: distance };
    });
    return best;
  }

  function gridFilledCount(grid) {
    var count = 0;
    Object.keys(grid.text).forEach(function (key) {
      if (subjectTextScore(grid.text[key]) >= 4) count++;
    });
    return count;
  }

  async function recognizeFull(worker, canvas, token, psm) {
    ocrCheck(token);
    var result = await worker.recognize(canvas, { tessedit_pageseg_mode: psm || "3" }, {
      text: true, tsv: true, blocks: false
    });
    ocrCheck(token);
    return result.data || {};
  }

  async function readTimetablePhoto(dataUrl, token) {
    var image = await loadImage(dataUrl);
    ocrCheck(token);
    var base = imageToCanvas(image, 2400);
    var worker = await getOcrWorker();
    ocrCheck(token);

    var angles = [0, 90, 270];
    var best = null;
    for (var i = 0; i < angles.length; i++) {
      ocrCheck(token);
      setOcrStatus(i === 0 ? "Finding days and periods…" : "Trying another angle…", 0.05 + i * 0.015);
      var canvas = angles[i] ? rotateCanvas(base, angles[i]) : base;
      var psms = ["11", "3"];
      for (var mode = 0; mode < psms.length; mode++) {
        ocrCheck(token);
        setOcrStatus(i === 0 && mode === 0 ? "Finding days and periods…" : "Reading the table…",
          0.05 + i * 0.02 + mode * 0.01);
        ocrPhaseBase = 0.05 + (i * psms.length + mode) * 0.07;
        ocrPhaseSpan = 0.06;
        var data = await recognizeFull(worker, canvas, token, psms[mode]);
        var words = parseTsvWords(data.tsv);
        var grid = buildGrid(words, canvas.width, canvas.height);
        if (!grid) continue;
        var filled = gridFilledCount(grid);
        if (filled <= 0) continue;
        var score = filled * 10 + grid.days.length * 2 + grid.periods.length * 0.2;
        if (!best || score > best.score) {
          best = { grid: grid, canvas: canvas, filled: filled, angle: angles[i], score: score };
        }
        if (filled >= 10) break;
      }
      if (best && best.filled >= 8) break;
      if (best && best.filled >= 4) break;
    }

    if (!best) {
      return { reason: "I couldn't find the day and period headers. Try a straighter, brighter photo, or map it manually." };
    }

    setOcrStatus("Checking the empty cells…", 0.5);
    await readMissingCells(worker, best.canvas, best.grid, token);
    var entries = entriesFromGrid(best.grid);
    if (!entries.length) {
      return { reason: "I found the table, but couldn't read any subject names. Try a sharper photo, or map it manually." };
    }
    return { entries: entries, grid: best.grid, angle: best.angle };
  }

  async function readMissingCells(worker, canvas, grid, token) {
    var todo = [];
    grid.days.forEach(function (day) {
      grid.periods.forEach(function (period) {
        var key = day.day + ":" + period.period;
        var text = grid.text[key] || "";
        var score = subjectTextScore(text);
        var rect = cellRect(grid, day, period);
        if (!rect) return;
        var metrics = cellMetrics(canvas, rect);
        if (!cellHasInk(metrics)) return;
        todo.push({ key: key, rect: rect, oldScore: score, oldText: text });
      });
    });
    if (!todo.length) return;
    for (var i = 0; i < todo.length; i++) {
      ocrCheck(token);
      ocrPhaseBase = 0.55 + 0.38 * (i / todo.length);
      ocrPhaseSpan = 0.38 / todo.length;
      setOcrStatus("Reading class " + (i + 1) + " of " + todo.length + "…", ocrPhaseBase);
      var canvases = prepareCellCanvases(canvas, todo[i].rect);
      if (!canvases) continue;
      var text = await ocrCell(worker, canvases, token);
      if (text) {
        var newScore = subjectTextScore(text);
        var newLetters = (text.match(/[A-Za-z]/g) || []).length;
        var oldLetters = (todo[i].oldText.match(/[A-Za-z]/g) || []).length;
        var oldKey = normalizeSubjectKey(todo[i].oldText).replace(/ /g, "");
        var newKey = normalizeSubjectKey(text).replace(/ /g, "");
        var take = false;
        if (!todo[i].oldText) {
          take = newScore >= 4 && newLetters >= 4;
        } else if (oldKey === newKey) {
          var oldSpaces = (todo[i].oldText.match(/ /g) || []).length;
          var newSpaces = (text.match(/ /g) || []).length;
          take = newSpaces < oldSpaces;
        } else {
          take = newScore >= 4 && newLetters >= 4 && newLetters >= oldLetters;
        }
        if (take) {
          grid.text[todo[i].key] = text;
          grid.meta[todo[i].key] = { conf: 60, secondPass: true };
        }
      }
    }
  }

  function cellRect(grid, day, period) {
    var inset = 3;
    var x0, x1, y0, y1;
    if (!grid.transposed) {
      x0 = day.left + inset;
      x1 = day.right - inset;
      y0 = period.center - grid.periodPitch * 0.32;
      y1 = period.center + grid.periodPitch * 0.66;
    } else {
      x0 = period.center - grid.periodPitch * 0.45;
      x1 = period.center + grid.periodPitch * 0.5;
      y0 = day.left + inset;
      y1 = day.right - inset;
    }
    x0 = Math.max(0, Math.round(x0));
    y0 = Math.max(0, Math.round(y0));
    x1 = Math.min(grid.width, Math.round(x1));
    y1 = Math.min(grid.height, Math.round(y1));
    if (x1 - x0 < 8 || y1 - y0 < 8) return null;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  function readGray(canvas, rect) {
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    var data = ctx.getImageData(rect.x, rect.y, rect.w, rect.h).data;
    var gray = new Uint8Array(rect.w * rect.h);
    var hist = new Array(256);
    for (var i = 0; i < 256; i++) hist[i] = 0;
    var sum = 0;
    for (var p = 0, g = 0; p < data.length; p += 4, g++) {
      var value = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
      gray[g] = value;
      hist[value]++;
      sum += value;
    }
    return { gray: gray, hist: hist, sum: sum, count: rect.w * rect.h, width: rect.w, height: rect.h };
  }

  function cellMetrics(canvas, rect) {
    var info = readGray(canvas, rect);
    var n = info.count;
    var mean = info.sum / n;
    var variance = 0;
    for (var i = 0; i < n; i++) {
      var d = info.gray[i] - mean;
      variance += d * d;
    }
    var std = Math.sqrt(variance / n);
    var p2 = percentile(info.hist, n, 0.02);
    var p98 = percentile(info.hist, n, 0.98);
    var edges = 0;
    var w = info.width;
    for (var y = 1; y < info.height; y++) {
      for (var x = 1; x < w; x++) {
        var idx = y * w + x;
        if (Math.abs(info.gray[idx] - info.gray[idx - 1]) > 26 ||
            Math.abs(info.gray[idx] - info.gray[idx - w]) > 26) edges++;
      }
    }
    return { mean: mean, std: std, range: p98 - p2, edge: edges / n };
  }

  function cellHasInk(metrics) {
    return metrics.std > 23 && metrics.range > 55 && metrics.edge > 0.012;
  }

  function percentile(hist, total, fraction) {
    var target = Math.max(1, Math.round(total * fraction));
    var seen = 0;
    for (var i = 0; i < 256; i++) {
      seen += hist[i];
      if (seen >= target) return i;
    }
    return 255;
  }

  function otsuThreshold(hist, total) {
    var sum = 0;
    for (var i = 0; i < 256; i++) sum += i * hist[i];
    var sumB = 0;
    var weightB = 0;
    var best = 0;
    var threshold = 127;
    for (var t = 0; t < 256; t++) {
      weightB += hist[t];
      if (!weightB) continue;
      var weightF = total - weightB;
      if (!weightF) break;
      sumB += t * hist[t];
      var meanB = sumB / weightB;
      var meanF = (sum - sumB) / weightF;
      var between = weightB * weightF * (meanB - meanF) * (meanB - meanF);
      if (between > best) {
        best = between;
        threshold = t;
      }
    }
    return threshold;
  }

  function scaleCanvas(source, factor) {
    var canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(source.width * factor));
    canvas.height = Math.max(1, Math.round(source.height * factor));
    var ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function keepTextComponents(mask, width, height) {
    var seen = new Uint8Array(width * height);
    var keep = new Uint8Array(width * height);
    var stack = [];
    var area = width * height;
    for (var start = 0; start < mask.length; start++) {
      if (!mask[start] || seen[start]) continue;
      seen[start] = 1;
      stack.length = 0;
      stack.push(start);
      var pixels = [];
      var touches = false;
      var minX = width, maxX = -1, minY = height, maxY = -1;
      while (stack.length) {
        var at = stack.pop();
        pixels.push(at);
        var x = at % width;
        var y = (at / width) | 0;
        if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touches = true;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            var nx = x + dx;
            var ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            var next = ny * width + nx;
            if (mask[next] && !seen[next]) {
              seen[next] = 1;
              stack.push(next);
            }
          }
        }
      }
      var cw = maxX - minX + 1;
      var ch = maxY - minY + 1;
      if (pixels.length < 3) continue;
      if (cw > width * 0.9 || ch > height * 0.75 || pixels.length > area * 0.2) continue;
      if (touches && (pixels.length > area * 0.02 || cw > width * 0.5 || ch > height * 0.6)) continue;
      if (ch <= 1 && cw > width * 0.3) continue;
      if (cw <= 1 && ch > height * 0.3) continue;
      for (var p = 0; p < pixels.length; p++) keep[pixels[p]] = 1;
    }
    return keep;
  }

  function prepareCellCanvases(canvas, rect) {
    var info = readGray(canvas, rect);
    var n = info.count;
    var threshold = otsuThreshold(info.hist, n);
    var below = 0;
    for (var i = 0; i <= threshold; i++) below += info.hist[i];
    var backgroundDark = below > n - below;
    var mask = new Uint8Array(n);
    var rawCount = 0;
    for (var y = 0; y < info.height; y++) {
      for (var x = 0; x < info.width; x++) {
        var idx = y * info.width + x;
        var isText = backgroundDark ? info.gray[idx] > threshold : info.gray[idx] < threshold;
        if (isText) {
          mask[idx] = 1;
          rawCount++;
        }
      }
    }
    var ratio = rawCount / n;
    if (rawCount < 8 || ratio < 0.0015 || ratio > 0.6) return null;
    mask = keepTextComponents(mask, info.width, info.height);
    var count = 0;
    var minX = info.width, maxX = -1, minY = info.height, maxY = -1;
    for (var my = 0; my < info.height; my++) {
      for (var mx = 0; mx < info.width; mx++) {
        if (!mask[my * info.width + mx]) continue;
        count++;
        if (mx < minX) minX = mx;
        if (mx > maxX) maxX = mx;
        if (my < minY) minY = my;
        if (my > maxY) maxY = my;
      }
    }
    if (count < 8) return null;
    var pad = 6;
    var bx0 = Math.max(0, minX - pad);
    var by0 = Math.max(0, minY - pad);
    var bx1 = Math.min(info.width - 1, maxX + pad);
    var by1 = Math.min(info.height - 1, maxY + pad);
    var bw = bx1 - bx0 + 1;
    var bh = by1 - by0 + 1;
    if (bw < 5 || bh < 4) return null;

    var tmp = document.createElement("canvas");
    tmp.width = bw;
    tmp.height = bh;
    var tctx = tmp.getContext("2d");
    var binary = tctx.createImageData(bw, bh);
    for (var b = 0; b < binary.data.length; b += 4) {
      binary.data[b] = 255;
      binary.data[b + 1] = 255;
      binary.data[b + 2] = 255;
      binary.data[b + 3] = 255;
    }
    for (var yy = 0; yy < bh; yy++) {
      for (var xx = 0; xx < bw; xx++) {
        if (!mask[(by0 + yy) * info.width + (bx0 + xx)]) continue;
        var off = (yy * bw + xx) * 4;
        binary.data[off] = 0;
        binary.data[off + 1] = 0;
        binary.data[off + 2] = 0;
      }
    }
    tctx.putImageData(binary, 0, 0);

    var rawTmp = document.createElement("canvas");
    rawTmp.width = bw;
    rawTmp.height = bh;
    var rctx = rawTmp.getContext("2d");
    var rawImage = rctx.createImageData(bw, bh);
    var lo = percentile(info.hist, n, 0.02);
    var hi = percentile(info.hist, n, 0.98);
    if (hi - lo < 30) {
      lo = 0;
      hi = 255;
    }
    var invert = info.sum / n < 130;
    for (var ry = 0; ry < bh; ry++) {
      for (var rx = 0; rx < bw; rx++) {
        var srcIndex = (by0 + ry) * info.width + (bx0 + rx);
        var value = (info.gray[srcIndex] - lo) * 255 / (hi - lo);
        value = Math.max(0, Math.min(255, invert ? 255 - value : value));
        var rawOff = (ry * bw + rx) * 4;
        rawImage.data[rawOff] = value;
        rawImage.data[rawOff + 1] = value;
        rawImage.data[rawOff + 2] = value;
        rawImage.data[rawOff + 3] = 255;
      }
    }
    rctx.putImageData(rawImage, 0, 0);

    return { bin: scaleCanvas(tmp, 3), raw: scaleCanvas(rawTmp, 3) };
  }

  async function ocrCell(worker, canvases, token) {
    var best = null;
    var attempts = [
      { canvas: canvases.bin, psm: "7" },
      { canvas: canvases.bin, psm: "6" }
    ];
    for (var i = 0; i < attempts.length; i++) {
      ocrCheck(token);
      var result = await worker.recognize(attempts[i].canvas, { tessedit_pageseg_mode: attempts[i].psm }, {
        text: true, tsv: false, blocks: false
      });
      ocrCheck(token);
      var text = cleanCellName(result.data ? result.data.text : "");
      var score = subjectTextScore(text);
      if (score >= 4 && (!best || score > best.score)) best = { text: text, score: score };
    }
    if (best && best.score >= 7) return best.text;
    ocrCheck(token);
    var rawResult = await worker.recognize(canvases.raw, { tessedit_pageseg_mode: "6" }, {
      text: true, tsv: false, blocks: false
    });
    ocrCheck(token);
    var rawText = cleanCellName(rawResult.data ? rawResult.data.text : "");
    var rawScore = subjectTextScore(rawText);
    if (rawScore >= 4 && (!best || rawScore > best.score)) best = { text: rawText, score: rawScore };
    return best ? best.text : "";
  }

  function entriesFromGrid(grid) {
    var groups = [];
    grid.days.forEach(function (day) {
      grid.periods.forEach(function (period) {
        var key = day.day + ":" + period.period;
        var name = grid.text[key];
        if (!name) return;
        var score = subjectTextScore(name);
        if (score < 4) return;
        var group = null;
        for (var i = 0; i < groups.length; i++) {
          if (ocrNamesClose(groups[i].name, name)) {
            group = groups[i];
            break;
          }
        }
        if (!group) {
          group = { name: name, score: score, slots: [] };
          groups.push(group);
        } else if (score > group.score) {
          group.name = name;
          group.score = score;
        }
        group.slots.push({ day: day.day, period: period.period });
      });
    });
    var entries = [];
    groups.forEach(function (group) {
      var byDay = {};
      group.slots.forEach(function (slot) {
        if (!byDay[slot.day]) byDay[slot.day] = [];
        byDay[slot.day].push(slot.period);
      });
      Object.keys(byDay).map(Number).sort(function (a, b) { return a - b; }).forEach(function (day) {
        var periods = byDay[day].slice().sort(function (a, b) { return a - b; });
        entries.push({ name: group.name, day: day, periods: periods });
      });
    });
    return entries;
  }

  function readPhotoFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      draftPhoto = reader.result;
      draftMap = null;
      draftMapSubject = currentSem().subjects.length ? currentSem().subjects[0].id : null;
      draftShowMap = false;
      if (sheetType === "import") renderSheet();
      else openSheet("import");
      startAutoOcr();
    };
    reader.onerror = function () { showToast("Couldn't read that image"); };
    reader.readAsDataURL(file);
  }

  /* ---------------- backup / csv ---------------- */

  function backupJSON() {
    return JSON.stringify(state, null, 2);
  }

  function copyText(text, done) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { legacyCopy(text, done); });
    } else {
      legacyCopy(text, done);
    }
  }

  function legacyCopy(text, done) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      done();
    } catch (e) {
      showToast("Copy failed");
    }
    document.body.removeChild(ta);
  }

  function shareBackup() {
    var json = backupJSON();
    if (window.AndroidApp && typeof window.AndroidApp.share === "function") {
      window.AndroidApp.share(json);
    } else if (navigator.share) {
      navigator.share({ title: "Attendance backup", text: json }).catch(function () {});
    } else {
      copyText(json, function () { showToast("Backup copied"); });
    }
  }

  function importBackup() {
    var text = $("#importText") ? $("#importText").value.trim() : "";
    if (!text) {
      showToast("Paste a backup first");
      return;
    }
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      showToast("That isn't valid backup data");
      return;
    }
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.semesters)) {
      showToast("That isn't valid backup data");
      return;
    }
    state = sanitize(parsed);
    persist(true);
    closeSheet();
    render();
    syncNotifications();
    showToast("Backup restored");
  }

  function csvCell(value) {
    var text = String(value === null || value === undefined ? "" : value);
    if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
  }

  function csvText() {
    var rows = [["Semester", "Subject", "Attended", "Held", "Cancelled", "Percentage", "Date", "Time", "Status"]];
    state.semesters.forEach(function (sem, index) {
      sem.subjects.forEach(function (subject) {
        var c = counts(subject);
        var pct = c.h ? (c.a * 100 / c.h).toFixed(1) : "";
        if (subject.log.length) {
          subject.log.slice().sort(function (a, b) { return a.t - b.t; }).forEach(function (entry) {
            rows.push([index + 1, subject.name, c.a, c.h, c.c, pct, entry.date, fmtTime(entry.t), entry.status]);
          });
        } else {
          rows.push([index + 1, subject.name, c.a, c.h, c.c, pct, "", "", "summary"]);
        }
      });
    });
    return "\uFEFF" + rows.map(function (row) {
      return row.map(csvCell).join(",");
    }).join("\r\n");
  }

  function exportCsv() {
    var csv = csvText();
    var name = "attendance-" + todayKey() + ".csv";
    if (window.AndroidApp && typeof window.AndroidApp.exportCsv === "function") {
      try {
        window.AndroidApp.exportCsv(name, csv);
        showToast("Choose where to save the CSV");
        return;
      } catch (e) { /* fall through to download */ }
    }
    var blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    showToast("CSV downloaded");
  }

  /* ---------------- form submission ---------------- */

  function submitSubjectForm(event) {
    event.preventDefault();
    var form = event.target;
    var id = form.getAttribute("data-id") || null;
    var nameInput = $("#fName");
    var name = nameInput ? nameInput.value.trim() : "";
    if (!name) {
      if (nameInput) nameInput.classList.add("invalid");
      showToast("Give the subject a name");
      return;
    }
    var a = clampInt($("#fAtt") ? $("#fAtt").value : 0, 0, 1000000, 0);
    var h = clampInt($("#fHeld") ? $("#fHeld").value : 0, 0, 1000000, a);
    if (h < a) h = a;
    var c = clampInt($("#fCancelled") ? $("#fCancelled").value : 0, 0, 1000000, 0);
    var sem = currentSem();
    var subject = id ? findSubject(id) : null;
    var slots = draftSlots.map(function (slot) {
      return { day: slot.day, period: slot.period };
    });

    if (subject) {
      var before = stats(subject);
      var changed = before.a !== a || before.h !== h || before.c !== c;
      subject.name = name.slice(0, 60);
      subject.slots = slots;
      if (changed) {
        subject.base = { a: a, h: h, c: c };
        subject.log = [];
      }
    } else {
      subject = {
        id: uid(),
        name: name.slice(0, 60),
        base: { a: a, h: h, c: c },
        slots: slots,
        log: []
      };
      sem.subjects.push(subject);
    }

    persist(true);
    closeSheet();
    render();
    syncNotificationsSoon();
    showToast(id ? "Subject updated" : "Subject added");
  }

  /* ---------------- actions ---------------- */

  function setSemester(index) {
    if (index < 1 || index > SEM_COUNT) return;
    state.activeSemester = index;
    persist();
    window.scrollTo(0, 0);
    render();
    syncNotificationsSoon();
  }

  function deleteSubject(id) {
    var subject = findSubject(id);
    if (!subject) return;
    var sem = state.semesters[state.activeSemester - 1];
    askConfirm(
      "Delete subject?",
      "This removes " + subject.name + " and all of its attendance history from this semester.",
      "Delete",
      function () {
        closeConfirm();
        sem.subjects = sem.subjects.filter(function (s) { return s.id !== id; });
        persist(true);
        closeSheet();
        render();
        syncNotificationsSoon();
        showToast("Subject deleted");
      }
    );
  }

  function wipeAll() {
    askConfirm(
      "Erase everything?",
      "All semesters, subjects and attendance history will be deleted from this phone.",
      "Erase",
      function () {
        closeConfirm();
        state = blank();
        persist(true);
        closeSheet();
        render();
        syncNotifications();
        showToast("All data erased");
      }
    );
  }

  function handleAction(act, el) {
    var id = el.getAttribute("data-id") || "";
    var day = el.getAttribute("data-day");
    var period = el.getAttribute("data-period");
    var date = el.getAttribute("data-date");
    var status = el.getAttribute("data-status");

    switch (act) {
      case "tab": switchTab(el.getAttribute("data-tab")); break;
      case "sem": setSemester(parseInt(el.getAttribute("data-i"), 10)); break;
      case "add": openSubjectForm(null); break;
      case "open": openSheet("detail", id); break;
      case "edit": openSubjectForm(id); break;
      case "del": deleteSubject(id); break;
      case "close": closeSheet(); break;
      case "settings": openSheet("settings"); break;
      case "import": openImport(); break;
      case "mark": markSubject(id, status); break;
      case "markSlot": markSlot(id, parseInt(day, 10), parseInt(period, 10), status, date); break;
      case "slot": openSlot(parseInt(day, 10), parseInt(period, 10)); break;
      case "slotAdd": openSlotAdd(parseInt(day, 10), parseInt(period, 10)); break;
      case "addSlotGo": addSlotGo(parseInt(day, 10), parseInt(period, 10)); break;
      case "removeSlot": removeSlot(parseInt(day, 10), parseInt(period, 10)); break;
      case "entry": openEntry(el.getAttribute("data-sid"), el.getAttribute("data-eid")); break;
      case "entryStatus": entryStatus(status); break;
      case "entryDelete": entryDelete(); break;
      case "dayEntryStatus": dayEntryStatus(el.getAttribute("data-sid"), el.getAttribute("data-eid"), status); break;
      case "dayEntryDelete": dayEntryDelete(el.getAttribute("data-sid"), el.getAttribute("data-eid")); break;
      case "day": openDay(date); break;
      case "backfill": backfill(date); break;
      case "calPrev": shiftMonth(-1); break;
      case "calNext": shiftMonth(1); break;
      case "calToday": goToday(); break;
      case "target": setTarget(parseInt(el.getAttribute("data-v"), 10)); break;
      case "notifyToggle": notifyToggle(); break;
      case "importToggle":
        var box = $("#importBox");
        if (box) box.classList.toggle("hidden");
        break;
      case "importGo": importBackup(); break;
      case "share": shareBackup(); break;
      case "copy": copyText(backupJSON(), function () { showToast("Backup copied"); }); break;
      case "exportCsv": exportCsv(); break;
      case "wipe": wipeAll(); break;
      case "slotDay": draftDay = parseInt(el.getAttribute("data-day"), 10); renderSlotDraft(); break;
      case "slotAddDraft": addDraftSlot(); break;
      case "slotRemoveDraft": removeDraftSlot(parseInt(el.getAttribute("data-i"), 10)); break;
      case "mapCell": mapCell(parseInt(day, 10), parseInt(period, 10)); break;
      case "applyPhotoMap": applyPhotoMap(); break;
      case "ocrRetry": startAutoOcr(); break;
      case "ocrCancel": cancelOcr(); break;
      case "openManualMap": openManualMap(); break;
      case "undoOcrImport": undoOcrImport(); break;
      case "pickPhoto": pickPhoto(); break;
      case "importTextGo": importTimetableText(); break;
      case "dlgYes": if (confirmCb) confirmCb(); break;
      case "dlgNo": closeConfirm(); break;
      default: break;
    }
  }

  function shiftMonth(delta) {
    var d = new Date(calYear, calMonth + delta, 1);
    calYear = d.getFullYear();
    calMonth = d.getMonth();
    renderView();
  }

  function goToday() {
    var now = new Date();
    calYear = now.getFullYear();
    calMonth = now.getMonth();
    renderView();
  }

  /* ---------------- boot ---------------- */

  function init() {
    state = loadState();
    var now = new Date();
    calYear = now.getFullYear();
    calMonth = now.getMonth();

    if (window.AndroidApp && typeof window.AndroidApp.isDark === "function") {
      try {
        document.documentElement.classList.toggle("dark", !!window.AndroidApp.isDark());
      } catch (e) { /* ignore */ }
    }

    render();
    syncNotificationsSoon();

    document.addEventListener("click", function (event) {
      var el = event.target.closest ? event.target.closest("[data-act]") : null;
      if (!el) return;
      event.preventDefault();
      handleAction(el.getAttribute("data-act"), el);
    });

    document.addEventListener("submit", function (event) {
      if (event.target && event.target.id === "subjForm") submitSubjectForm(event);
    });

    document.addEventListener("change", function (event) {
      var t = event.target;
      if (!t || !t.id) return;
      if (t.id === "fTarget") setTarget(t.value);
      else if (t.id === "notifyTime") {
        var value = String(t.value || "");
        if (/^\d{2}:\d{2}$/.test(value)) {
          state.notify.time = value;
          persist();
          syncNotifications();
        }
      } else if (t.id === "slotPeriod") {
        draftPeriod = clampInt(t.value, 1, 8, 1);
      } else if (t.id === "mapSubject") {
        draftMapSubject = t.value;
        renderSheet();
      } else if (t.id === "photoFile") {
        readPhotoFile(t.files && t.files[0]);
        t.value = "";
      }
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) {
        renderView();
        renderSemesters();
      }
    });

    window.__openTab = function (target) {
      if (!target) return;
      if (sheetType) closeSheet();
      if (target === "today" || target === "subjects" || target === "timetable" ||
          target === "calendar" || target === "stats") {
        switchTab(target);
      }
    };

    window.__setDark = function (dark) {
      document.documentElement.classList.toggle("dark", !!dark);
    };

    window.__flushSave = function () {
      clearTimeout(saveTimer);
      persist(true);
    };

    window.__androidBack = function () {
      if ($("#dialogScrim").classList.contains("open")) {
        closeConfirm();
        return true;
      }
      if (sheetType) {
        closeSheet();
        return true;
      }
      if (tab !== "today") {
        switchTab("today");
        return true;
      }
      return false;
    };

    window.__photoPicked = function (dataUrl) {
      draftPhoto = dataUrl;
      draftMap = null;
      draftMapSubject = currentSem().subjects.length ? currentSem().subjects[0].id : null;
      draftShowMap = false;
      if (sheetType === "import") renderSheet();
      else openSheet("import");
      startAutoOcr();
    };

    window.__photoCancelled = function () {
      showToast("No photo chosen");
    };

    window.__notifyPermission = function (granted) {
      if (!granted && state.notify.enabled) {
        state.notify.enabled = false;
        persist();
        syncNotifications();
        if (sheetType === "settings") renderSheet();
        showToast("Allow notifications in system settings to get reminders");
      }
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
