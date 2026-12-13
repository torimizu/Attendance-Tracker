(function () {
  'use strict';

  const IDB_NAME = 'StudioAttendanceDB';
  const IDB_VERSION = 1;
  const STORE_META = 'meta';
  const STORE_STUDENTS = 'students';
  const STORE_YEARS = 'year_data';

  const LEGACY_KEYS = [
    'attendance_tracker_v4',
    'attendance_tracker_v3',
    'attendance_tracker_v2',
    'ios_student_attendance_v1'
  ];
  const THEME_KEY = 'ios_student_attendance_theme';
  const VIEW_MODE_KEY = 'attendance_tracker_view_mode';
  const APP_TITLE_KEY = 'attendance_tracker_app_title';
  const JS_DAY_TO_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const SHORT_TO_FULL_DAY = {
    Mon: 'MONDAY',
    Tue: 'TUESDAY',
    Wed: 'WEDNESDAY',
    Thu: 'THURSDAY',
    Fri: 'FRIDAY',
    Sat: 'SATURDAY',
    Sun: 'SUNDAY'
  };
  const WEEKDAY_ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  function getFullDayName(shortOrFullDay) {
    if (!shortOrFullDay) return 'DAY';
    const trimmed = String(shortOrFullDay).trim();
    if (SHORT_TO_FULL_DAY[trimmed]) return SHORT_TO_FULL_DAY[trimmed];
    const upper = trimmed.toUpperCase();
    const matchedKey = Object.keys(SHORT_TO_FULL_DAY).find(
      (k) => k.toUpperCase() === upper || SHORT_TO_FULL_DAY[k] === upper
    );
    return matchedKey ? SHORT_TO_FULL_DAY[matchedKey] : upper;
  }

  let dbInstance = null;
  let saveDebounceTimer = null;

  let state = {
    appTitle: localStorage.getItem(APP_TITLE_KEY) || 'Fortissimo Music Attendance',
    activeYear: new Date().getFullYear(),
    viewingYear: new Date().getFullYear(),
    archivedYears: [],
    gradeFees: [],
    students: [],
    records: {},
    replacements: {},
    payments: {},
    selectedDate: getTodayISO(),
    rosterMonth: getYearMonth(getTodayISO()),
    rosterAllMonths: false,
    selectedSubjectFilter: 'ALL',
    searchQuery: '',
    viewMode: localStorage.getItem(VIEW_MODE_KEY) || 'roster',
    scheduleScope: 'day'
  };

  const annotationSession = {
    targetType: 'lesson',
    studentId: null,
    dateISO: null,
    replacementId: null,
    mode: 'pen',
    color: '#1E293B',
    size: 2,
    eraserSize: 22,
    alpha: 1,
    strokes: [],
    currentStroke: null,
    isDrawing: false,
    baseImage: null
  };

  let pendingConfirmCallback = null;
  let toastTimer = null;

  // =========================================================================
  // IndexedDB Layer
  // =========================================================================
  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = function (e) {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_STUDENTS)) {
          db.createObjectStore(STORE_STUDENTS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_YEARS)) {
          db.createObjectStore(STORE_YEARS, { keyPath: 'year' });
        }
      };
      req.onsuccess = function (e) {
        dbInstance = e.target.result;
        resolve(dbInstance);
      };
      req.onerror = function (e) {
        reject(e.target.error);
      };
    });
  }

  function idbGet(storeName, key) {
    return new Promise((resolve, reject) => {
      if (!dbInstance) return resolve(null);
      const tx = dbInstance.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  function idbGetAll(storeName) {
    return new Promise((resolve, reject) => {
      if (!dbInstance) return resolve([]);
      const tx = dbInstance.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  function idbPut(storeName, value) {
    return new Promise((resolve, reject) => {
      if (!dbInstance) return resolve();
      const tx = dbInstance.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.put(value);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  function idbReplaceStudents(studentsList) {
    return new Promise((resolve, reject) => {
      if (!dbInstance) return resolve();
      const tx = dbInstance.transaction(STORE_STUDENTS, 'readwrite');
      const store = tx.objectStore(STORE_STUDENTS);
      store.clear();
      studentsList.forEach((stu) => store.put(stu));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function idbDeleteYear(yearNum) {
    return new Promise((resolve, reject) => {
      if (!dbInstance) return resolve();
      const tx = dbInstance.transaction(STORE_YEARS, 'readwrite');
      tx.objectStore(STORE_YEARS).delete(Number(yearNum));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function persistAllToDB() {
    try {
      await idbPut(STORE_META, {
        key: 'app_config',
        appTitle: state.appTitle,
        activeYear: state.activeYear,
        archivedYears: state.archivedYears,
        gradeFees: state.gradeFees,
        updatedAt: new Date().toISOString()
      });
      await idbReplaceStudents(state.students);
      await idbPut(STORE_YEARS, {
        year: Number(state.viewingYear),
        records: state.records,
        replacements: state.replacements,
        payments: state.payments,
        updatedAt: new Date().toISOString()
      });
      updateStorageBadge();
    } catch (err) {
      console.error('IndexedDB save failed:', err);
      showToast('Database write warning');
    }
  }

  function scheduleSave(immediate = false) {
    clearTimeout(saveDebounceTimer);
    if (immediate) {
      persistAllToDB();
      return;
    }
    saveDebounceTimer = setTimeout(() => {
      persistAllToDB();
    }, 300);
  }

  async function updateStorageBadge() {
    const el = document.getElementById('dbStatusSummary');
    if (!el) return;
    let estText = '';
    if (navigator.storage && navigator.storage.estimate) {
      try {
        const est = await navigator.storage.estimate();
        if (est.usage !== undefined) {
          const mb = (est.usage / (1024 * 1024)).toFixed(2);
          estText = ` • ${mb} MB used`;
        }
      } catch (e) {}
    }
    el.textContent = `IndexedDB Active • Year ${state.viewingYear}${state.viewingYear !== state.activeYear ? ' (Archived)' : ' (Current)'}${estText}`;
  }

  // =========================================================================
  // Utility & Date/Week/Time Helpers
  // =========================================================================
  function generateId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9);
  }

  function escapeHTML(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatRM(amount) {
    const num = Number(amount);
    if (!isFinite(num) || num <= 0) return 'RM 0';
    return Number.isInteger(num) ? `RM ${num}` : `RM ${num.toFixed(2)}`;
  }

  function getTodayISO() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function getYearMonth(dateISO) {
    return (dateISO || getTodayISO()).slice(0, 7);
  }

  function formatMonthReadable(yearMonth) {
    if (!yearMonth || !yearMonth.includes('-')) return yearMonth || '';
    const [y, m] = yearMonth.split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, 1);
    try {
      return dt.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    } catch (e) {
      return yearMonth;
    }
  }

  function parseDateISO(isoStr) {
    const parts = (isoStr || getTodayISO()).split('-').map(Number);
    return new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1);
  }

  function toISOFromDate(dt) {
    const year = dt.getFullYear();
    const month = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function shiftDateISO(isoStr, deltaDays) {
    const dt = parseDateISO(isoStr);
    dt.setDate(dt.getDate() + deltaDays);
    return toISOFromDate(dt);
  }

  function getShortWeekday(isoStr) {
    const dt = parseDateISO(isoStr);
    return JS_DAY_TO_SHORT[dt.getDay()];
  }

  // Week 1..5 inside the calendar month (Monday-based weeks)
  function getWeekOfMonthIndex(dateISO) {
    const dt = parseDateISO(dateISO);
    const year = dt.getFullYear();
    const month = dt.getMonth();
    const firstOfMonth = new Date(year, month, 1);
    const firstMonOffset = (firstOfMonth.getDay() + 6) % 7;
    const dayOfMonth = dt.getDate();
    return Math.floor((dayOfMonth + firstMonOffset - 1) / 7) + 1;
  }

  function getMonthWeekMondayISO(yearMonth, weekNum) {
    const [y, m] = yearMonth.split('-').map(Number);
    const firstOfMonth = new Date(y, (m || 1) - 1, 1);
    const dayOfWeekMon0 = (firstOfMonth.getDay() + 6) % 7;
    const mondayDate = 1 - dayOfWeekMon0 + (weekNum - 1) * 7;
    return toISOFromDate(new Date(y, (m || 1) - 1, mondayDate));
  }

  function getMonthWeeksList(yearMonth) {
    const [y, m] = yearMonth.split('-').map(Number);
    const daysInMonth = new Date(y, m, 0).getDate();
    const weekSet = new Set();
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${yearMonth}-${String(d).padStart(2, '0')}`;
      weekSet.add(getWeekOfMonthIndex(iso));
    }
    return Array.from(weekSet).sort((a, b) => a - b);
  }

  function getWeekDateRangeLabel(yearMonth, weekNum) {
    const [y, m] = yearMonth.split('-').map(Number);
    const monthStartISO = `${yearMonth}-01`;
    const lastDayNum = new Date(y, m, 0).getDate();
    const monthEndISO = `${yearMonth}-${String(lastDayNum).padStart(2, '0')}`;
    const rawMonISO = getMonthWeekMondayISO(yearMonth, weekNum);
    const rawSunISO = shiftDateISO(rawMonISO, 6);
    const clampedStart = rawMonISO < monthStartISO ? monthStartISO : rawMonISO;
    const clampedEnd = rawSunISO > monthEndISO ? monthEndISO : rawSunISO;
    return `${formatShortDate(clampedStart)} – ${formatShortDate(clampedEnd)}`;
  }

  function formatReadableDate(isoStr) {
    if (!isoStr) return '';
    const dt = parseDateISO(isoStr);
    try {
      return dt.toLocaleDateString(undefined, {
        weekday: 'long',
        year: 'numeric',
        month: 'short',
        day: 'numeric'
      });
    } catch (e) {
      return isoStr;
    }
  }

  function formatShortDate(isoStr) {
    if (!isoStr) return '';
    const dt = parseDateISO(isoStr);
    try {
      return dt.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric'
      });
    } catch (e) {
      return isoStr;
    }
  }

  function formatDateWithDay(isoStr) {
    if (!isoStr) return '';
    return `${formatShortDate(isoStr)} (${getFullDayName(getShortWeekday(isoStr))})`;
  }

  // Formats "23:30" -> "11.30pm"
  function formatDotTime12h(time24) {
    if (!time24 || !time24.includes(':')) return '';
    const [hourStr, minStr] = time24.split(':');
    let hour = parseInt(hourStr, 10);
    if (isNaN(hour)) return time24;
    const suffix = hour >= 12 ? 'pm' : 'am';
    hour = hour % 12 || 12;
    return `${hour}.${minStr}${suffix}`;
  }

  function formatLessonTime12h(time24) {
    return formatDotTime12h(time24);
  }

  function timeToMinutes(time24) {
    if (!time24 || !time24.includes(':')) return null;
    const [h, m] = time24.split(':').map(Number);
    if (isNaN(h) || isNaN(m)) return null;
    return h * 60 + m;
  }

  function minutesToTime24(totalMinutes) {
    const normalized = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
    const h = String(Math.floor(normalized / 60)).padStart(2, '0');
    const m = String(normalized % 60).padStart(2, '0');
    return `${h}:${m}`;
  }

  function parseDurationMinutes(durationStr) {
    if (durationStr === undefined || durationStr === null || durationStr === '') return 45;
    if (typeof durationStr === 'number') {
      return isFinite(durationStr) && durationStr > 0 ? Math.round(durationStr) : 45;
    }
    const match = String(durationStr).match(/(\d+(?:\.\d+)?)/);
    if (!match) return 45;
    const parsed = parseFloat(match[1]);
    return isNaN(parsed) || parsed <= 0 ? 45 : Math.round(parsed);
  }

  function formatCustomDurationLabel(durationStr, start24, end24) {
    const cleaned = String(durationStr || '').trim();
    if (cleaned) {
      return /^\d+$/.test(cleaned) ? `${cleaned}m` : cleaned;
    }
    const sMin = timeToMinutes(start24);
    const eMin = timeToMinutes(end24);
    if (sMin !== null && eMin !== null) {
      let diff = eMin - sMin;
      if (diff <= 0) diff += 1440;
      return `${diff}m`;
    }
    return '';
  }

  // Returns e.g. "11.30pm - 12.00pm"
  function formatLessonTimeRange(start24, end24, durationStr) {
    const startMins = timeToMinutes(start24);
    if (startMins === null) return '';

    let endMins = timeToMinutes(end24);
    if (endMins === null) {
      endMins = startMins + parseDurationMinutes(durationStr);
    }
    const startFormatted = formatDotTime12h(minutesToTime24(startMins));
    const endFormatted = formatDotTime12h(minutesToTime24(endMins));
    return `${startFormatted} - ${endFormatted}`;
  }

  function formatMinutesSpan(mins) {
    if (mins <= 0) return '0m';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h > 0 && m > 0) return `${h}h ${m}m`;
    if (h > 0) return `${h}h`;
    return `${m}m`;
  }

  function showToast(message) {
    const banner = document.getElementById('toastBanner');
    const textEl = document.getElementById('toastText');
    textEl.textContent = message;
    banner.classList.remove('opacity-0', 'pointer-events-none');
    banner.classList.add('opacity-100');

    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      banner.classList.remove('opacity-100');
      banner.classList.add('opacity-0', 'pointer-events-none');
    }, 2400);
  }

  function openConfirm(title, message, onAccept, acceptLabel = 'Confirm', isDestructive = true) {
    pendingConfirmCallback = onAccept;
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    const acceptBtn = document.getElementById('confirmAcceptBtn');
    acceptBtn.textContent = acceptLabel;
    acceptBtn.className = isDestructive
      ? 'py-2.5 rounded-xl bg-iosRed text-white font-semibold text-sm'
      : 'py-2.5 rounded-xl bg-iosBlue text-white font-semibold text-sm';

    const dialog = document.getElementById('confirmDialog');
    dialog.classList.remove('hidden');
    dialog.classList.add('flex');
  }

  function closeConfirm() {
    pendingConfirmCallback = null;
    const dialog = document.getElementById('confirmDialog');
    dialog.classList.add('hidden');
    dialog.classList.remove('flex');
  }

  // =========================================================================
  // Editable App Title Handling
  // =========================================================================
  function applyAppTitle(newTitle) {
    const cleaned = (newTitle || '').trim() || 'Fortissimo Music Attendance';
    state.appTitle = cleaned;
    localStorage.setItem(APP_TITLE_KEY, cleaned);
    document.getElementById('appTitleText').textContent = cleaned;
    document.title = cleaned;
    const appleTitleMeta = document.querySelector('meta[name="apple-mobile-web-app-title"]');
    if (appleTitleMeta) {
      appleTitleMeta.setAttribute('content', cleaned);
    }
  }

  function startEditingAppTitle() {
    const displayBtn = document.getElementById('appTitleDisplayBtn');
    const input = document.getElementById('appTitleInput');
    input.value = state.appTitle;
    displayBtn.classList.add('hidden');
    input.classList.remove('hidden');
    input.focus();
    input.select();
  }

  function finishEditingAppTitle(saveChanges) {
    const displayBtn = document.getElementById('appTitleDisplayBtn');
    const input = document.getElementById('appTitleInput');
    if (input.classList.contains('hidden')) return;

    if (saveChanges) {
      const previous = state.appTitle;
      applyAppTitle(input.value);
      scheduleSave(true);
      if (state.appTitle !== previous) {
        showToast('Header title updated');
      }
    }
    input.classList.add('hidden');
    displayBtn.classList.remove('hidden');
  }

  // =========================================================================
  // Google Calendar-Style Recurring Series & Exceptions Engine
  // =========================================================================
  function getGradeFeeEntry(gradeName) {
    if (!gradeName) return null;
    const target = String(gradeName).trim().toLowerCase();
    if (!target) return null;
    return state.gradeFees.find((g) => String(g.name || '').trim().toLowerCase() === target) || null;
  }

  function getEffectiveMonthlyFee(stu) {
    if (!stu) return 0;
    const monthly = parseFloat(stu.monthlyFee);
    if (isFinite(monthly) && monthly > 0) return monthly;
    const gradeEntry = getGradeFeeEntry(stu.grade);
    if (gradeEntry && isFinite(Number(gradeEntry.amount)) && Number(gradeEntry.amount) > 0) {
      return Number(gradeEntry.amount);
    }
    const perLesson = parseFloat(stu.lessonFee);
    if (isFinite(perLesson) && perLesson > 0) return perLesson;
    return 0;
  }

  function getEffectivePerLessonFee(stu) {
    if (!stu) return 0;
    const perLesson = parseFloat(stu.lessonFee);
    if (isFinite(perLesson) && perLesson > 0) return perLesson;
    const monthly = getEffectiveMonthlyFee(stu);
    return monthly > 0 ? monthly : 0;
  }

  function normalizeMonthSlotItem(item) {
    if (item && typeof item === 'object') {
      const startTime = String(item.startTime || item.time || '').trim();
      const duration = String(item.duration || '').trim();
      let endTime = String(item.endTime || '').trim();
      if (!endTime && startTime && duration) {
        const sMin = timeToMinutes(startTime);
        if (sMin !== null) {
          endTime = minutesToTime24(sMin + parseDurationMinutes(duration));
        }
      }
      return {
        date: String(item.date || '').trim(),
        startTime,
        endTime,
        duration,
        time: startTime
      };
    }
    return {
      date: String(item || '').trim(),
      startTime: '',
      endTime: '',
      duration: '',
      time: ''
    };
  }

  function normalizeExceptionsMap(exc) {
    if (!exc || typeof exc !== 'object') return {};
    const out = {};
    Object.keys(exc).forEach((origDate) => {
      const val = exc[origDate];
      if (!val || typeof val !== 'object') return;
      out[origDate] = {
        deleted: Boolean(val.deleted),
        movedDate: String(val.movedDate || '').trim(),
        time: String(val.time || '').trim(),
        endTime: String(val.endTime || '').trim(),
        duration: String(val.duration || '').trim(),
        subject: String(val.subject || '').trim(),
        notes: String(val.notes || '').trim()
      };
    });
    return out;
  }

  function normalizeSeriesList(stu) {
    const rawSeries = Array.isArray(stu.seriesList) ? stu.seriesList : [];
    if (rawSeries.length > 0) {
      return rawSeries.map((s) => ({
        id: s.id || generateId(),
        startDate: String(s.startDate || `${state.viewingYear || new Date().getFullYear()}-01-01`),
        endDate: s.endDate ? String(s.endDate) : '',
        lessonDay: s.lessonDay || stu.lessonDay || 'Sat',
        lessonTime: s.lessonTime !== undefined ? String(s.lessonTime) : String(stu.lessonTime || ''),
        lessonEndTime: s.lessonEndTime !== undefined ? String(s.lessonEndTime) : String(stu.lessonEndTime || ''),
        lessonDuration: s.lessonDuration !== undefined ? String(s.lessonDuration) : String(stu.lessonDuration || '45m'),
        subject: s.subject !== undefined ? String(s.subject) : String(stu.subject || 'Lesson'),
        notes: s.notes !== undefined ? String(s.notes) : String(stu.notes || ''),
        exceptions: normalizeExceptionsMap(s.exceptions)
      }));
    }

    const yr = Number(state.viewingYear || new Date().getFullYear());
    return [
      {
        id: generateId(),
        startDate: `${yr}-01-01`,
        endDate: '',
        lessonDay: stu.lessonDay || 'Sat',
        lessonTime: stu.lessonTime || '',
        lessonEndTime: stu.lessonEndTime || '',
        lessonDuration: stu.lessonDuration || '45m',
        subject: stu.subject || 'Lesson',
        notes: stu.notes || '',
        exceptions: normalizeExceptionsMap(stu.exceptions)
      }
    ];
  }

  function getOccurrencesInRange(stu, rangeStartISO, rangeEndISO) {
    if (!stu) return [];
    const results = [];

    if (stu.scheduleMode === 'monthly_dates') {
      const schedules = stu.monthlySchedules || {};
      Object.keys(schedules).forEach((ym) => {
        const arr = Array.isArray(schedules[ym]) ? schedules[ym] : [];
        arr.forEach((rawSlot) => {
          const norm = normalizeMonthSlotItem(rawSlot);
          if (!norm.date) return;
          if (norm.date >= rangeStartISO && norm.date <= rangeEndISO) {
            const startT = norm.startTime || stu.lessonTime || '';
            const durStr = norm.duration || '';
            const endT = norm.endTime || (startT && durStr ? minutesToTime24(timeToMinutes(startT) + parseDurationMinutes(durStr)) : '');
            results.push({
              date: norm.date,
              originalDate: norm.date,
              time: startT,
              endTime: endT,
              duration: durStr,
              subject: stu.subject || 'Lesson',
              notes: stu.notes || '',
              isException: false,
              isMonthlyDate: true,
              seriesId: null
            });
          }
        });
      });
    } else {
      const seriesList = normalizeSeriesList(stu);
      const movedTargetDates = new Set();

      seriesList.forEach((ser) => {
        const excMap = ser.exceptions || {};
        Object.keys(excMap).forEach((origDate) => {
          const ex = excMap[origDate];
          if (!ex || ex.deleted) return;
          const effDate = ex.movedDate || origDate;
          if (effDate >= rangeStartISO && effDate <= rangeEndISO) {
            movedTargetDates.add(effDate);
            const startT = ex.time || ser.lessonTime || stu.lessonTime || '';
            const durStr = ex.duration || ser.lessonDuration || stu.lessonDuration || '45m';
            const endT = ex.endTime || ser.lessonEndTime || stu.lessonEndTime || '';
            results.push({
              date: effDate,
              originalDate: origDate,
              time: startT,
              endTime: endT,
              duration: durStr,
              subject: ex.subject || ser.subject || stu.subject || 'Lesson',
              notes: ex.notes !== undefined ? ex.notes : (ser.notes || stu.notes || ''),
              isException: true,
              isMonthlyDate: false,
              seriesId: ser.id
            });
          }
        });
      });

      seriesList.forEach((ser) => {
        const startISO = ser.startDate && ser.startDate > rangeStartISO ? ser.startDate : rangeStartISO;
        const endISO = ser.endDate && ser.endDate < rangeEndISO ? ser.endDate : rangeEndISO;
        if (startISO > endISO) return;

        let cursor = startISO;
        while (cursor <= endISO) {
          if (getShortWeekday(cursor) === ser.lessonDay) {
            const ex = ser.exceptions?.[cursor];
            const isHandledByException = Boolean(ex && (ex.deleted || ex.movedDate));
            if (!isHandledByException && !movedTargetDates.has(cursor)) {
              const startT = ex?.time || ser.lessonTime || stu.lessonTime || '';
              const durStr = ex?.duration || ser.lessonDuration || stu.lessonDuration || '45m';
              const endT = ex?.endTime || ser.lessonEndTime || stu.lessonEndTime || '';
              results.push({
                date: cursor,
                originalDate: cursor,
                time: startT,
                endTime: endT,
                duration: durStr,
                subject: ex?.subject || ser.subject || stu.subject || 'Lesson',
                notes: ex?.notes !== undefined ? ex.notes : (ser.notes || stu.notes || ''),
                isException: Boolean(ex),
                isMonthlyDate: false,
                seriesId: ser.id
              });
            }
          }
          cursor = shiftDateISO(cursor, 1);
        }
      });
    }

    results.sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return (a.time || '').localeCompare(b.time || '');
    });

    const seenDates = new Set();
    return results.filter((item) => {
      if (seenDates.has(item.date)) return false;
      seenDates.add(item.date);
      return true;
    });
  }

  function getOccurrenceOnDate(stu, dateISO) {
    const list = getOccurrencesInRange(stu, dateISO, dateISO);
    return list[0] || null;
  }

  function getScheduledTimeForDate(stu, dateISO) {
    const occ = getOccurrenceOnDate(stu, dateISO);
    return occ?.time || stu?.lessonTime || '';
  }

  function getStudentScheduledWeekdays(stu) {
    if (!stu) return [];
    const yr = Number(state.viewingYear || new Date().getFullYear());
    const occs = getOccurrencesInRange(stu, `${yr}-01-01`, `${yr}-12-31`);
    const daySet = new Set(occs.map((o) => getShortWeekday(o.date)).filter(Boolean));
    return WEEKDAY_ORDER.filter((d) => daySet.has(d));
  }

  function getMonthlyScheduledSlots(stu, yearMonth) {
    if (!stu || !yearMonth) return [];
    const [y, m] = yearMonth.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    const startISO = `${yearMonth}-01`;
    const endISO = `${yearMonth}-${String(lastDay).padStart(2, '0')}`;
    return getOccurrencesInRange(stu, startISO, endISO).map((o) => ({
      date: o.date,
      originalDate: o.originalDate,
      time: o.time,
      endTime: o.endTime,
      duration: o.duration,
      isException: o.isException,
      isMonthlyDate: o.isMonthlyDate
    }));
  }

  function getMonthlyScheduledDates(stu, yearMonth) {
    return getMonthlyScheduledSlots(stu, yearMonth).map((s) => s.date);
  }

  function getScheduledBillingMonthForDate(stu, dateISO) {
    if (!stu || stu.scheduleMode !== 'monthly_dates' || !stu.monthlySchedules || !dateISO) return null;
    const ymList = Object.keys(stu.monthlySchedules).sort();
    for (const ym of ymList) {
      const dates = getMonthlyScheduledDates(stu, ym);
      if (dates.includes(dateISO)) return ym;
    }
    return null;
  }

  function applyRecurringLessonChange(studentId, anchorDateISO, scope, updates) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    const seriesList = normalizeSeriesList(stu);
    let targetSeries = seriesList.find((s) => {
      const afterStart = !s.startDate || anchorDateISO >= s.startDate;
      const beforeEnd = !s.endDate || anchorDateISO <= s.endDate;
      return afterStart && beforeEnd;
    }) || seriesList[seriesList.length - 1];

    const newDay = updates.lessonDay || targetSeries.lessonDay;
    const newTime = updates.lessonTime !== undefined ? updates.lessonTime : targetSeries.lessonTime;
    const newEndTime = updates.lessonEndTime !== undefined ? updates.lessonEndTime : (targetSeries.lessonEndTime || '');
    const newDuration = updates.lessonDuration !== undefined ? updates.lessonDuration : targetSeries.lessonDuration;
    const newSubject = updates.subject !== undefined ? updates.subject : targetSeries.subject;
    const newNotes = updates.notes !== undefined ? updates.notes : targetSeries.notes;

    if (scope === 'this_event') {
      if (!targetSeries.exceptions) targetSeries.exceptions = {};
      const movedTargetDate = (updates.movedDate && updates.movedDate !== anchorDateISO) ? updates.movedDate : '';
      targetSeries.exceptions[anchorDateISO] = {
        deleted: false,
        movedDate: movedTargetDate,
        time: newTime,
        endTime: newEndTime,
        duration: newDuration,
        subject: newSubject,
        notes: newNotes
      };
      stu.seriesList = seriesList;
      if (movedTargetDate) {
        state.selectedDate = movedTargetDate;
        state.rosterMonth = getYearMonth(movedTargetDate);
        state.rosterAllMonths = false;
      }
      showToast(`Updated "${anchorDateISO}" only${movedTargetDate ? ` → moved to ${movedTargetDate}` : ''}`);
    } else {
      const dayBeforeAnchor = shiftDateISO(anchorDateISO, -1);
      const updatedList = [];

      seriesList.forEach((ser) => {
        const afterStart = !ser.startDate || anchorDateISO >= ser.startDate;
        const beforeEnd = !ser.endDate || anchorDateISO <= ser.endDate;
        if (afterStart && beforeEnd && ser.id === targetSeries.id) {
          if (!ser.startDate || ser.startDate < anchorDateISO) {
            updatedList.push({
              ...ser,
              endDate: dayBeforeAnchor
            });
            updatedList.push({
              id: generateId(),
              startDate: anchorDateISO,
              endDate: ser.endDate || '',
              lessonDay: newDay,
              lessonTime: newTime,
              lessonEndTime: newEndTime,
              lessonDuration: newDuration,
              subject: newSubject,
              notes: newNotes,
              exceptions: {}
            });
          } else {
            updatedList.push({
              ...ser,
              startDate: anchorDateISO,
              lessonDay: newDay,
              lessonTime: newTime,
              lessonEndTime: newEndTime,
              lessonDuration: newDuration,
              subject: newSubject,
              notes: newNotes,
              exceptions: {}
            });
          }
        } else if (ser.startDate && ser.startDate > anchorDateISO) {
          updatedList.push({
            ...ser,
            lessonDay: newDay,
            lessonTime: newTime,
            lessonEndTime: newEndTime,
            lessonDuration: newDuration,
            subject: newSubject,
            notes: newNotes
          });
        } else {
          updatedList.push(ser);
        }
      });

      stu.seriesList = updatedList;
      stu.lessonDay = newDay;
      stu.lessonTime = newTime;
      stu.lessonEndTime = newEndTime;
      stu.lessonDuration = newDuration;
      stu.subject = newSubject;
      stu.notes = newNotes;
      showToast(`Updated series from ${anchorDateISO} forward`);
    }
  }

  function normalizeGradeFees(list) {
    if (!Array.isArray(list)) return [];
    return list.map((g) => ({
      id: g.id || generateId(),
      name: String(g.name ?? ''),
      amount: g.amount !== undefined && g.amount !== '' ? Math.max(0, Number(g.amount) || 0) : 0
    }));
  }

  function normalizeStudents(list) {
    return (Array.isArray(list) ? list : []).map((stu) => {
      const scheduleMode = stu.scheduleMode === 'monthly_dates' ? 'monthly_dates' : 'recurring';
      const monthlySchedules = {};
      if (stu.monthlySchedules && typeof stu.monthlySchedules === 'object') {
        Object.keys(stu.monthlySchedules).forEach((ym) => {
          const arr = Array.isArray(stu.monthlySchedules[ym]) ? stu.monthlySchedules[ym] : [];
          monthlySchedules[ym] = arr.map(normalizeMonthSlotItem);
        });
      }
      const seriesList = normalizeSeriesList(stu);
      const primarySeries = seriesList[seriesList.length - 1];

      return {
        id: stu.id || generateId(),
        name: stu.name || 'Unnamed Student',
        subject: stu.subject || 'Lesson',
        grade: stu.grade || '',
        monthlyFee: stu.monthlyFee !== undefined && stu.monthlyFee !== '' ? Number(stu.monthlyFee) : '',
        lessonFee: stu.lessonFee !== undefined && stu.lessonFee !== '' ? Number(stu.lessonFee) : '',
        scheduleMode,
        isRecurring: scheduleMode !== 'monthly_dates',
        monthlySchedules,
        seriesList,
        lessonDay: primarySeries?.lessonDay || stu.lessonDay || 'Sat',
        lessonTime: primarySeries?.lessonTime ?? (stu.lessonTime || ''),
        lessonEndTime: primarySeries?.lessonEndTime ?? (stu.lessonEndTime || ''),
        lessonDuration: primarySeries?.lessonDuration ?? (stu.lessonDuration || '45m'),
        notes: stu.notes || ''
      };
    });
  }

  function normalizeReplacements(repMap) {
    if (!repMap || typeof repMap !== 'object') return {};
    const out = {};
    Object.keys(repMap).forEach((stuId) => {
      const list = Array.isArray(repMap[stuId]) ? repMap[stuId] : [];
      out[stuId] = list.map((r) => ({
        id: r.id || generateId(),
        missedDate: r.missedDate || '',
        date: r.date || getTodayISO(),
        time: r.time || '16:00',
        endTime: r.endTime || '',
        duration: r.duration || '45m',
        fee: r.fee !== undefined && r.fee !== '' ? Number(r.fee) : '',
        status: r.status || 'scheduled',
        note: r.note || '',
        annotation: r.annotation || ''
      }));
    });
    return out;
  }

  function normalizePayments(payMap) {
    if (!payMap || typeof payMap !== 'object') return {};
    const out = {};
    Object.keys(payMap).forEach((stuId) => {
      const monthObj = payMap[stuId];
      if (monthObj && typeof monthObj === 'object') {
        out[stuId] = {};
        Object.keys(monthObj).forEach((ym) => {
          const entry = monthObj[ym];
          out[stuId][ym] = {
            paid: Boolean(entry?.paid),
            paidDate: entry?.paidDate || ''
          };
        });
      }
    });
    return out;
  }

  async function initDatabaseAndLoad() {
    const currentCalendarYear = new Date().getFullYear();

    try {
      await openDatabase();
      const meta = await idbGet(STORE_META, 'app_config');
      const dbStudents = await idbGetAll(STORE_STUDENTS);

      if (meta) {
        if (meta.appTitle) applyAppTitle(meta.appTitle);
        state.activeYear = Number(meta.activeYear) || currentCalendarYear;
        state.viewingYear = state.activeYear;
        state.archivedYears = Array.isArray(meta.archivedYears) ? meta.archivedYears : [];
        state.gradeFees = normalizeGradeFees(meta.gradeFees);
        state.students = normalizeStudents(dbStudents);

        const yearDoc = await idbGet(STORE_YEARS, state.viewingYear);
        state.records = yearDoc?.records || {};
        state.replacements = normalizeReplacements(yearDoc?.replacements);
        state.payments = normalizePayments(yearDoc?.payments);
      } else {
        let migrated = false;
        for (const key of LEGACY_KEYS) {
          const raw = localStorage.getItem(key);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed.appTitle) applyAppTitle(parsed.appTitle);
            state.activeYear = currentCalendarYear;
            state.viewingYear = currentCalendarYear;
            state.gradeFees = normalizeGradeFees(parsed.gradeFees || defaultGradeFees());
            state.students = normalizeStudents(parsed.students);
            state.records = parsed.records && typeof parsed.records === 'object' ? parsed.records : {};
            state.replacements = normalizeReplacements(parsed.replacements);
            state.payments = normalizePayments(parsed.payments);
            migrated = true;
            break;
          }
        }

        if (!migrated) {
          seedInitialData();
        }
        await persistAllToDB();
      }
    } catch (err) {
      console.error('Falling back to memory:', err);
      seedInitialData();
    }

    state.rosterMonth = `${state.viewingYear}-${getYearMonth(state.selectedDate).slice(5, 7)}`;
    checkNewYearRolloverPrompt();
  }

  function defaultGradeFees() {
    return [
      { id: generateId(), name: 'Grade 1', amount: 160 },
      { id: generateId(), name: 'Grade 3', amount: 220 },
      { id: generateId(), name: 'Grade 5', amount: 280 },
      { id: generateId(), name: 'Grade 8', amount: 390 }
    ];
  }

  function seedInitialData() {
    const today = getTodayISO();
    const ym = getYearMonth(today);
    const todayDay = getShortWeekday(today);
    const yr = new Date().getFullYear();
    const s1Id = generateId();
    const s2Id = generateId();
    const s3Id = generateId();

    state.activeYear = yr;
    state.viewingYear = yr;
    state.gradeFees = defaultGradeFees();
    state.students = [
      {
        id: s1Id,
        name: 'Joo Yan',
        subject: 'Piano & Theory',
        grade: 'Grade 5',
        monthlyFee: 280,
        lessonFee: 70,
        scheduleMode: 'recurring',
        isRecurring: true,
        monthlySchedules: {},
        seriesList: [{
          id: generateId(),
          startDate: `${yr}-01-01`,
          endDate: '',
          lessonDay: todayDay,
          lessonTime: '14:00',
          lessonEndTime: '15:00',
          lessonDuration: '60m',
          subject: 'Piano & Theory',
          notes: 'Weekly recurring slot',
          exceptions: {}
        }],
        lessonDay: todayDay,
        lessonTime: '14:00',
        lessonEndTime: '15:00',
        lessonDuration: '60m',
        notes: 'Weekly recurring slot'
      },
      {
        id: s2Id,
        name: 'Max',
        subject: 'Violin',
        grade: 'Grade 3',
        monthlyFee: 220,
        lessonFee: 55,
        scheduleMode: 'recurring',
        isRecurring: true,
        monthlySchedules: {},
        seriesList: [{
          id: generateId(),
          startDate: `${yr}-01-01`,
          endDate: '',
          lessonDay: todayDay,
          lessonTime: '15:30',
          lessonEndTime: '16:15',
          lessonDuration: '45m',
          subject: 'Violin',
          notes: 'Recurring weekly slot',
          exceptions: {}
        }],
        lessonDay: todayDay,
        lessonTime: '15:30',
        lessonEndTime: '16:15',
        lessonDuration: '45m',
        notes: 'Recurring weekly slot'
      },
      {
        id: s3Id,
        name: 'Chloe Tan',
        subject: 'Music Theory',
        grade: 'Grade 1',
        monthlyFee: 160,
        lessonFee: 40,
        scheduleMode: 'recurring',
        isRecurring: true,
        monthlySchedules: {},
        seriesList: [{
          id: generateId(),
          startDate: `${yr}-01-01`,
          endDate: '',
          lessonDay: todayDay === 'Sat' ? 'Sun' : 'Sat',
          lessonTime: '10:30',
          lessonEndTime: '11:15',
          lessonDuration: '45m',
          subject: 'Music Theory',
          notes: 'Cadence & harmony exercises',
          exceptions: {}
        }],
        lessonDay: todayDay === 'Sat' ? 'Sun' : 'Sat',
        lessonTime: '10:30',
        lessonEndTime: '11:15',
        lessonDuration: '45m',
        notes: 'Cadence & harmony exercises'
      }
    ];

    const prevSat = shiftDateISO(today, -7);
    state.records = {
      [s1Id]: {
        [today]: { status: 'present', note: 'Grade 5 pieces & Grade 3 theory', annotation: '' }
      },
      [s2Id]: {
        [prevSat]: { status: 'absent', note: 'Absent', annotation: '' }
      }
    };
    state.replacements = {};
    state.payments = {
      [s1Id]: { [ym]: { paid: true, paidDate: today } },
      [s2Id]: { [ym]: { paid: false, paidDate: '' } },
      [s3Id]: { [ym]: { paid: true, paidDate: today } }
    };
  }

    // =========================================================================
  // Annual Rollover, Theme & Payment Logic
  // =========================================================================
  function checkNewYearRolloverPrompt() {
    const currentCalendarYear = new Date().getFullYear();
    const banner = document.getElementById('newYearBanner');
    if (currentCalendarYear > state.activeYear) {
      document.getElementById('newYearBannerTitle').textContent = `Welcome to ${currentCalendarYear}! Ready to roll over ${state.activeYear}?`;
      document.getElementById('newYearBannerDesc').textContent = `Save a full JSON backup of ${state.activeYear} and start ${currentCalendarYear} fresh with all ${state.students.length} students kept.`;
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
  }

  async function switchViewingYear(targetYear) {
    const yearNum = Number(targetYear);
    if (!yearNum || yearNum === state.viewingYear) return;

    await persistAllToDB();

    const yearDoc = await idbGet(STORE_YEARS, yearNum);
    state.viewingYear = yearNum;
    state.records = yearDoc?.records || {};
    state.replacements = normalizeReplacements(yearDoc?.replacements);
    state.payments = normalizePayments(yearDoc?.payments);

    if (yearNum === new Date().getFullYear()) {
      state.selectedDate = getTodayISO();
    } else {
      state.selectedDate = `${yearNum}-01-01`;
    }
    state.rosterMonth = `${yearNum}-${getYearMonth(state.selectedDate).slice(5, 7)}`;

    renderAll();
    updateStorageBadge();
    showToast(`Loaded ${yearNum} records`);
  }

  async function performAnnualRollover(targetNewYear) {
    const oldYear = state.activeYear;
    const newYear = Number(targetNewYear) || (oldYear + 1);

    const recordCount = Object.values(state.records).reduce((sum, map) => sum + Object.keys(map || {}).length, 0);
    const archivePayload = {
      app: 'StudentAttendanceTracker',
      type: 'AnnualArchiveBackup',
      version: 11,
      archivedYear: oldYear,
      nextYear: newYear,
      appTitle: state.appTitle,
      gradeFees: state.gradeFees,
      exportedAt: new Date().toISOString(),
      students: state.students,
      records: state.records,
      replacements: state.replacements,
      payments: state.payments
    };
    triggerDownload(
      `attendance_archive_${oldYear}_backup.json`,
      JSON.stringify(archivePayload, null, 2),
      'application/json'
    );

    await idbPut(STORE_YEARS, {
      year: Number(oldYear),
      records: state.records,
      replacements: state.replacements,
      payments: state.payments,
      archivedAt: new Date().toISOString()
    });

    const existingArchiveIdx = state.archivedYears.findIndex((a) => Number(a.year) === Number(oldYear));
    const archiveSummary = {
      year: Number(oldYear),
      archivedAt: new Date().toISOString(),
      studentCount: state.students.length,
      recordCount
    };
    if (existingArchiveIdx >= 0) {
      state.archivedYears[existingArchiveIdx] = archiveSummary;
    } else {
      state.archivedYears.push(archiveSummary);
    }

    state.activeYear = newYear;
    state.viewingYear = newYear;
    state.records = {};
    state.replacements = {};
    state.payments = {};
    if (new Date().getFullYear() === newYear) {
      state.selectedDate = getTodayISO();
    } else {
      state.selectedDate = `${newYear}-01-01`;
    }
    state.rosterMonth = `${newYear}-${getYearMonth(state.selectedDate).slice(5, 7)}`;

    await persistAllToDB();
    checkNewYearRolloverPrompt();
    closeConfirm();
    closeModal('toolsModal');
    renderAll();
    showToast(`${oldYear} backed up! Fresh ${newYear} started with ${state.students.length} students.`);
  }

  function initTheme() {
    const savedTheme = localStorage.getItem(THEME_KEY);
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (savedTheme === 'dark' || (!savedTheme && prefersDark)) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }

  function toggleTheme() {
    const isDark = document.documentElement.classList.toggle('dark');
    localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
  }

  function addGradeFeeRow(name = '', amount = '') {
    state.gradeFees.push({
      id: generateId(),
      name: String(name),
      amount: amount !== '' ? Math.max(0, Number(amount) || 0) : 0
    });
    scheduleSave(true);
    renderPaymentView(computeTotalsCache());
  }

  function updateGradeFeeRow(gradeId, field, value) {
    const item = state.gradeFees.find((g) => g.id === gradeId);
    if (!item) return;
    if (field === 'name') {
      item.name = String(value);
    } else if (field === 'amount') {
      item.amount = Math.max(0, parseFloat(value) || 0);
    }
    scheduleSave(false);
  }

  function applyGradeFeeToMatchingStudents(gradeId) {
    const gradeEntry = state.gradeFees.find((g) => g.id === gradeId);
    if (!gradeEntry || !gradeEntry.name.trim()) return;
    const target = gradeEntry.name.trim().toLowerCase();
    let updatedCount = 0;
    state.students.forEach((stu) => {
      if (String(stu.grade || '').trim().toLowerCase() === target) {
        stu.monthlyFee = Number(gradeEntry.amount) || 0;
        stu.lessonFee = Number(gradeEntry.amount) > 0 ? Number(gradeEntry.amount) : '';
        updatedCount++;
      }
    });
    scheduleSave(true);
    renderAll();
    showToast(`Updated ${updatedCount} student(s) in "${gradeEntry.name.trim()}" to ${formatRM(gradeEntry.amount)}/mo`);
  }

  function removeGradeFeeRow(gradeId) {
    state.gradeFees = state.gradeFees.filter((g) => g.id !== gradeId);
    scheduleSave(true);
    renderPaymentView(computeTotalsCache());
    showToast('Grade fee removed');
  }

  function getPaymentStatus(studentId, yearMonth) {
    const entry = state.payments[studentId]?.[yearMonth];
    return {
      paid: Boolean(entry?.paid),
      paidDate: entry?.paidDate || ''
    };
  }

  function setStudentPaymentPaidDate(studentId, yearMonth, paidDateISO) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu || !yearMonth) return;

    if (!state.payments[studentId]) {
      state.payments[studentId] = {};
    }
    const current = getPaymentStatus(studentId, yearMonth);
    const hasDate = Boolean(paidDateISO);

    state.payments[studentId][yearMonth] = {
      paid: hasDate ? true : current.paid,
      paidDate: paidDateISO || ''
    };

    scheduleSave(true);
    renderAll();
    if (hasDate) {
      showToast(`${stu.name} paid date set to ${formatShortDate(paidDateISO)}`);
    }
  }

  function togglePaymentStatus(studentId, yearMonth) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu || !yearMonth) return;

    if (!state.payments[studentId]) {
      state.payments[studentId] = {};
    }
    const current = getPaymentStatus(studentId, yearMonth);
    const nextPaid = !current.paid;

    state.payments[studentId][yearMonth] = {
      paid: nextPaid,
      paidDate: nextPaid ? (current.paidDate || state.selectedDate || getTodayISO()) : ''
    };

    scheduleSave(true);
    renderAll();
    showToast(`${stu.name} (${formatMonthReadable(yearMonth)}): ${nextPaid ? 'Paid' : 'Unpaid'}`);
  }

  // =========================================================================
  // Attendance & Replacement Logic
  // =========================================================================
  function getRecord(studentId, dateISO) {
    const raw = state.records[studentId]?.[dateISO];
    return {
      status: raw?.status || 'unmarked',
      note: raw?.note || '',
      annotation: raw?.annotation || ''
    };
  }

  function isRecordEmpty(rec) {
    return rec.status === 'unmarked' && !rec.note.trim() && !rec.annotation;
  }

  function getStudentReplacements(studentId) {
    const list = state.replacements[studentId];
    return Array.isArray(list) ? list : [];
  }

  function getReplacementById(studentId, replacementId) {
    return getStudentReplacements(studentId).find((r) => r.id === replacementId) || null;
  }

  function setAttendanceStatus(studentId, dateISO, newStatus) {
    const stu = state.students.find((s) => s.id === studentId);
    const isDateBased = stu?.scheduleMode === 'monthly_dates';
    const effectiveStatus = (isDateBased && newStatus === 'replacement') ? 'unmarked' : newStatus;

    if (!state.records[studentId]) {
      state.records[studentId] = {};
    }
    const current = getRecord(studentId, dateISO);
    const updated = { ...current, status: effectiveStatus };

    if (isRecordEmpty(updated)) {
      delete state.records[studentId][dateISO];
    } else {
      state.records[studentId][dateISO] = updated;
    }

    scheduleSave(true);
    renderAll();

    if (stu) {
      const billingYM = getScheduledBillingMonthForDate(stu, dateISO) || getYearMonth(dateISO);
      const mBreakdown = getStudentMonthBreakdown(studentId, billingYM);
      if (effectiveStatus === 'present') {
        showToast(`${stu.name} marked Present (${mBreakdown.monthAttendedCount} logged in ${formatMonthReadable(billingYM)})`);
      } else if (effectiveStatus === 'absent') {
        showToast(`${stu.name} marked Absent (${mBreakdown.monthAttendedCount} logged in ${formatMonthReadable(billingYM)})`);
      } else if (effectiveStatus === 'replacement' && !isDateBased) {
        openReplacementModal(studentId, dateISO);
      } else {
        showToast(`${stu.name} unmarked`);
      }
    }
  }

  function setLessonNote(studentId, dateISO, noteText) {
    if (!state.records[studentId]) {
      state.records[studentId] = {};
    }
    const current = getRecord(studentId, dateISO);
    const updated = { ...current, note: noteText };

    if (isRecordEmpty(updated)) {
      delete state.records[studentId][dateISO];
    } else {
      state.records[studentId][dateISO] = updated;
    }
    scheduleSave(false);
  }

  function setLessonAnnotation(studentId, dateISO, dataUrl) {
    if (!state.records[studentId]) {
      state.records[studentId] = {};
    }
    const current = getRecord(studentId, dateISO);
    const updated = { ...current, annotation: dataUrl || '' };

    if (isRecordEmpty(updated)) {
      delete state.records[studentId][dateISO];
    } else {
      state.records[studentId][dateISO] = updated;
    }
    scheduleSave(true);
    renderAll();
  }

  function getReplaceableDatesBreakdown(studentId) {
    const stu = state.students.find((s) => s.id === studentId);
    if (stu?.scheduleMode === 'monthly_dates') {
      return {
        replaceRequestedDates: [],
        coveredDates: [],
        unbookedReplaceDates: []
      };
    }

    const studentMap = state.records[studentId] || {};
    const repList = getStudentReplacements(studentId);

    const replaceRequestedDates = Object.keys(studentMap)
      .filter((d) => studentMap[d]?.status === 'replacement')
      .sort();

    const activeReps = repList.filter((r) => r.status !== 'cancelled');
    const explicitlyCovered = new Set(
      activeReps
        .map((r) => r.missedDate)
        .filter((d) => d && replaceRequestedDates.includes(d))
    );

    const unbookedReplaceDates = replaceRequestedDates.filter((d) => !explicitlyCovered.has(d));

    return {
      replaceRequestedDates,
      coveredDates: Array.from(explicitlyCovered).sort(),
      unbookedReplaceDates
    };
  }

  function scheduleReplacementClass(studentId, { missedDate, date, time, endTime, duration, fee, note }) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu || stu.scheduleMode === 'monthly_dates' || !date || !time) return;

    const breakdown = getReplaceableDatesBreakdown(studentId);
    const chosenTargetDate = (missedDate || breakdown.unbookedReplaceDates[0] || state.selectedDate || '').trim();

    if (chosenTargetDate) {
      if (!state.records[studentId]) {
        state.records[studentId] = {};
      }
      const existingRec = getRecord(studentId, chosenTargetDate);
      if (existingRec.status !== 'replacement') {
        state.records[studentId][chosenTargetDate] = {
          ...existingRec,
          status: 'replacement'
        };
      }
    }

    if (!state.replacements[studentId]) {
      state.replacements[studentId] = [];
    }

    const cleanedDur = (duration || '').trim() || formatCustomDurationLabel('', time, endTime) || stu.lessonDuration || '45m';

    state.replacements[studentId].push({
      id: generateId(),
      missedDate: chosenTargetDate,
      date,
      time,
      endTime: endTime || '',
      duration: cleanedDur,
      fee: fee !== '' && fee !== undefined ? Number(fee) : '',
      status: 'scheduled',
      note: (note || '').trim(),
      annotation: '',
      createdAt: new Date().toISOString()
    });

    scheduleSave(true);
    renderAll();
    const coverLabel = chosenTargetDate ? ` replacing ${formatShortDate(chosenTargetDate)}` : '';
    showToast(`Replacement booked (${formatShortDate(date)} ${formatLessonTimeRange(time, endTime, cleanedDur)})${coverLabel}`);
  }

  function updateReplacementNote(studentId, replacementId, noteText) {
    const rep = getReplacementById(studentId, replacementId);
    if (!rep) return;
    rep.note = noteText;
    scheduleSave(false);
  }

  function setReplacementAnnotation(studentId, replacementId, dataUrl) {
    const rep = getReplacementById(studentId, replacementId);
    if (!rep) return;
    rep.annotation = dataUrl || '';
    scheduleSave(true);
    renderAll();
  }

  function updateReplacementStatus(studentId, replacementId, nextStatus) {
    const rep = getReplacementById(studentId, replacementId);
    if (!rep) return;

    rep.status = nextStatus;
    scheduleSave(true);
    renderAll();

    if (nextStatus === 'completed') {
      showToast('Replacement marked Present');
    } else if (nextStatus === 'absent') {
      showToast('Replacement marked Absent');
    } else if (nextStatus === 'scheduled') {
      showToast('Replacement reset to Scheduled');
    } else if (nextStatus === 'cancelled') {
      showToast('Replacement cancelled');
    }
  }

  function removeReplacementItem(studentId, replacementId) {
    const list = state.replacements[studentId];
    if (!Array.isArray(list)) return;
    state.replacements[studentId] = list.filter((r) => r.id !== replacementId);
    scheduleSave(true);
    renderAll();
    showToast('Replacement entry removed');
  }

  function getStudentTotals(studentId) {
    const stu = state.students.find((s) => s.id === studentId);
    const isDateBased = stu?.scheduleMode === 'monthly_dates';
    const isRecurring = !isDateBased;
    const currentYM = getYearMonth(state.selectedDate);
    const studentMap = state.records[studentId] || {};
    const repList = getStudentReplacements(studentId);
    const replaceBreakdown = getReplaceableDatesBreakdown(studentId);

    const mInfo = getStudentMonthBreakdown(studentId, currentYM);
    const monthlyFee = getEffectiveMonthlyFee(stu);
    const lessonFee = getEffectivePerLessonFee(stu);
    const paymentInfo = getPaymentStatus(studentId, currentYM);

    let totalPresent = 0;
    let totalAbsent = 0;
    let totalDirectRep = 0;
    Object.values(studentMap).forEach((entry) => {
      if (entry.status === 'present') totalPresent++;
      else if (entry.status === 'absent') totalAbsent++;
      else if (entry.status === 'replacement') totalDirectRep++;
    });

    const scheduledReplacements = repList.filter((r) => r.status === 'scheduled');
    const completedReplacements = repList.filter((r) => r.status === 'completed');
    const absentReplacements = repList.filter((r) => r.status === 'absent');
    const activeBookedReplacements = repList.filter((r) => r.status !== 'cancelled');
    const fulfilledReplacementsCount = completedReplacements.length + absentReplacements.length;
    const attendedLessons = totalPresent + totalAbsent + fulfilledReplacementsCount;

    return {
      isRecurring,
      scheduleMode: isDateBased ? 'monthly_dates' : 'recurring',
      monthScheduledDates: mInfo.scheduledDates,
      monthPlannedCount: mInfo.scheduledDates.length,
      present: totalPresent,
      absent: totalAbsent,
      directReplacement: totalDirectRep,
      scheduledCount: scheduledReplacements.length,
      completedReplacementCount: completedReplacements.length,
      absentReplacementCount: absentReplacements.length,
      bookedReplacementCount: activeBookedReplacements.length,
      unbookedReplaceDates: replaceBreakdown.unbookedReplaceDates,
      coveredMissedDates: replaceBreakdown.coveredDates,
      attendedLessons,
      monthAttendedCount: mInfo.monthAttendedCount,
      scheduledReplacements,
      activeBookedReplacements,
      monthlyFee,
      lessonFee,
      monthPaid: paymentInfo.paid,
      monthPaidDate: paymentInfo.paidDate
    };
  }

  function getStudentMonthBreakdown(studentId, yearMonth) {
    const stu = state.students.find((s) => s.id === studentId);
    const studentMap = state.records[studentId] || {};
    const repList = getStudentReplacements(studentId);
    const paymentInfo = getPaymentStatus(studentId, yearMonth);
    const isMonthlyDates = stu?.scheduleMode === 'monthly_dates';
    const scheduledDates = getMonthlyScheduledDates(stu, yearMonth).filter(Boolean);

    let monthPresent = 0;
    let monthAbsent = 0;
    let monthDirectRep = 0;
    const monthAbsentDates = [];
    const monthAttendedDates = [];

    Object.keys(studentMap)
      .sort()
      .forEach((d) => {
        if (!d.startsWith(yearMonth + '-')) return;
        const st = studentMap[d]?.status;
        if (st === 'present') {
          monthPresent++;
          monthAttendedDates.push(d);
        } else if (st === 'absent') {
          monthAbsent++;
          monthAbsentDates.push(d);
        } else if (st === 'replacement') {
          monthDirectRep++;
          monthAttendedDates.push(d);
        }
      });

    const monthRepsCompleted = isMonthlyDates
      ? 0
      : repList.filter(
          (r) => (r.status === 'completed' || r.status === 'absent') && (r.date || '').startsWith(yearMonth + '-')
        ).length;

    const monthRepsScheduled = isMonthlyDates
      ? 0
      : repList.filter(
          (r) => r.status === 'scheduled' && (r.date || '').startsWith(yearMonth + '-')
        ).length;

    const monthlyFee = getEffectiveMonthlyFee(stu);
    const monthAttendedCount = monthPresent + monthAbsent + monthRepsCompleted;

    return {
      yearMonth,
      scheduleMode: isMonthlyDates ? 'monthly_dates' : 'recurring',
      scheduledDates,
      monthPresent,
      monthAbsent,
      monthDirectRep,
      monthRepsCompleted,
      monthRepsScheduled,
      monthAttendedCount,
      monthAbsentDates,
      monthAttendedDates,
      monthlyFee,
      paid: paymentInfo.paid,
      paidDate: paymentInfo.paidDate
    };
  }

  function computeTotalsCache() {
    const map = {};
    let totalBookedReplacementsAll = 0;
    let paidStudentsCount = 0;
    let paidFeesTotal = 0;
    let totalFeesExpected = 0;

    state.students.forEach((stu) => {
      const t = getStudentTotals(stu.id);
      map[stu.id] = t;
      totalBookedReplacementsAll += t.scheduledCount;
      totalFeesExpected += t.monthlyFee;
      if (t.monthPaid) {
        paidStudentsCount++;
        paidFeesTotal += t.monthlyFee;
      }
    });

    return {
      map,
      totalBookedReplacementsAll,
      paidStudentsCount,
      paidFeesTotal,
      totalFeesExpected
    };
  }

  // =========================================================================
  // Roster View: Month Slider Filter -> Scrolling by Week 1, 2... -> Mon..Sun
  // =========================================================================
  function syncRosterMonthSliderUI() {
    const slider = document.getElementById('rosterMonthRangeSlider');
    const labelEl = document.getElementById('rosterMonthSliderLabel');
    const allBtn = document.getElementById('rosterAllMonthsBtn');
    if (!slider || !labelEl) return;

    const yr = Number(state.viewingYear || new Date().getFullYear());
    const currentYM = state.rosterMonth && state.rosterMonth.startsWith(`${yr}-`)
      ? state.rosterMonth
      : `${yr}-01`;
    state.rosterMonth = currentYM;

    const monthIdx = Math.max(0, Math.min(11, (parseInt(currentYM.slice(5, 7), 10) || 1) - 1));
    slider.value = String(monthIdx);

    if (state.rosterAllMonths) {
      labelEl.textContent = `All Months (${yr})`;
      if (allBtn) {
        allBtn.textContent = `Show ${formatMonthReadable(currentYM).split(' ')[0]}`;
      }
    } else {
      labelEl.textContent = formatMonthReadable(currentYM);
      if (allBtn) {
        allBtn.textContent = 'All Months';
      }
    }
  }

  function setRosterMonthIndex(monthIdx) {
    const clamped = Math.max(0, Math.min(11, Number(monthIdx) || 0));
    const yr = Number(state.viewingYear || new Date().getFullYear());
    const ym = `${yr}-${String(clamped + 1).padStart(2, '0')}`;
    state.rosterMonth = ym;
    state.rosterAllMonths = false;
    state.selectedDate = `${ym}-01`;
    syncRosterMonthSliderUI();
    renderAll();
  }

  function stepRosterMonth(delta) {
    const currentIdx = Math.max(0, Math.min(11, (parseInt((state.rosterMonth || '').slice(5, 7), 10) || 1) - 1));
    const nextIdx = (currentIdx + delta + 12) % 12;
    setRosterMonthIndex(nextIdx);
  }

  function getFilteredStudents() {
    const query = state.searchQuery.trim().toLowerCase();
    const filtered = state.students.filter((stu) => {
      if (state.selectedSubjectFilter !== 'ALL' && stu.subject !== state.selectedSubjectFilter) {
        return false;
      }

      if (query) {
        const currentDateNote = getRecord(stu.id, state.selectedDate).note || '';
        const allNotesForStudent = Object.values(state.records[stu.id] || {})
          .map((entry) => entry?.note || '')
          .join(' ');
        const allRepNotes = getStudentReplacements(stu.id)
          .map((r) => r?.note || '')
          .join(' ');
        const rangeText = formatLessonTimeRange(stu.lessonTime, stu.lessonEndTime, stu.lessonDuration);
        const fullDays = getStudentScheduledWeekdays(stu).map(getFullDayName).join(' ');
        const haystack = `${stu.name} ${stu.subject} ${stu.grade} ${stu.lessonDay || ''} ${fullDays} ${stu.lessonTime || ''} ${rangeText} ${stu.lessonDuration || ''} ${stu.notes} ${currentDateNote} ${allNotesForStudent} ${allRepNotes}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }

      return true;
    });

    return filtered.sort((a, b) => {
      const timeA = a.lessonTime || '';
      const timeB = b.lessonTime || '';
      if (timeA && timeB && timeA !== timeB) {
        return timeA.localeCompare(timeB);
      }
      if (timeA && !timeB) return -1;
      if (!timeA && timeB) return 1;
      return a.name.localeCompare(b.name);
    });
  }

  function setViewMode(mode) {
    if (mode === 'schedule') state.viewMode = 'schedule';
    else if (mode === 'payment') state.viewMode = 'payment';
    else state.viewMode = 'roster';
    localStorage.setItem(VIEW_MODE_KEY, state.viewMode);
    renderAll();
  }

  function renderViewToggle() {
    const rosterBtn = document.getElementById('viewRosterBtn');
    const scheduleBtn = document.getElementById('viewScheduleBtn');
    const paymentBtn = document.getElementById('viewPaymentBtn');
    const dateNavBar = document.getElementById('dateNavigationBar');
    const filterControls = document.getElementById('filterControlsSection');
    const rosterContainer = document.getElementById('studentListContainer');
    const scheduleContainer = document.getElementById('scheduleViewContainer');
    const paymentContainer = document.getElementById('paymentViewContainer');

    const activeClasses = ['bg-white', 'dark:bg-iosDarkCard', 'text-slate-900', 'dark:text-white', 'shadow-xs'];
    const inactiveClasses = ['text-slate-600', 'dark:text-zinc-300'];

    [rosterBtn, scheduleBtn, paymentBtn].forEach((btn) => {
      btn.classList.remove(...activeClasses);
      btn.classList.add(...inactiveClasses);
      btn.setAttribute('aria-selected', 'false');
    });

    rosterContainer.classList.add('hidden');
    scheduleContainer.classList.add('hidden');
    paymentContainer.classList.add('hidden');
    filterControls.classList.add('hidden');

    if (state.viewMode === 'schedule') {
      scheduleBtn.classList.remove(...inactiveClasses);
      scheduleBtn.classList.add(...activeClasses);
      scheduleBtn.setAttribute('aria-selected', 'true');
      dateNavBar.classList.remove('hidden');
      dateNavBar.classList.add('flex');
      scheduleContainer.classList.remove('hidden');
      document.getElementById('statShownLabel').textContent = 'Slots';
    } else if (state.viewMode === 'payment') {
      paymentBtn.classList.remove(...inactiveClasses);
      paymentBtn.classList.add(...activeClasses);
      paymentBtn.setAttribute('aria-selected', 'true');
      dateNavBar.classList.remove('hidden');
      dateNavBar.classList.add('flex');
      paymentContainer.classList.remove('hidden');
      document.getElementById('statShownLabel').textContent = 'Students';
    } else {
      rosterBtn.classList.remove(...inactiveClasses);
      rosterBtn.classList.add(...activeClasses);
      rosterBtn.setAttribute('aria-selected', 'true');
      dateNavBar.classList.add('hidden');
      dateNavBar.classList.remove('flex');
      filterControls.classList.remove('hidden');
      rosterContainer.classList.remove('hidden');
      syncRosterMonthSliderUI();
      document.getElementById('statShownLabel').textContent = 'Shown';
    }
  }

  function renderDateHeader() {
    document.getElementById('datePickerInput').value = state.selectedDate;
    document.getElementById('selectedDateReadable').textContent = formatReadableDate(state.selectedDate);

    const ym = getYearMonth(state.selectedDate);
    document.getElementById('statMonthPaidLabel').textContent = `${formatMonthReadable(ym)} Paid`;

    const yearBadge = document.getElementById('activeYearBadge');
    if (state.viewingYear !== state.activeYear) {
      yearBadge.textContent = `${state.viewingYear} Archive`;
      yearBadge.className = 'px-2 py-0.5 rounded-lg bg-iosOrange/20 text-amber-700 dark:text-iosOrange text-xs font-bold shrink-0';
    } else {
      yearBadge.textContent = `${state.activeYear}`;
      yearBadge.className = 'px-2 py-0.5 rounded-lg bg-iosBlue/15 text-iosBlue dark:text-blue-400 text-xs font-bold shrink-0';
    }
  }

  function renderSubjectDropdown() {
    const select = document.getElementById('subjectFilterSelect');
    const subjects = Array.from(new Set(state.students.map((s) => s.subject).filter(Boolean))).sort();
    if (state.selectedSubjectFilter !== 'ALL' && !subjects.includes(state.selectedSubjectFilter)) {
      state.selectedSubjectFilter = 'ALL';
    }
    select.innerHTML = `<option value="ALL">All Subjects (${state.students.length})</option>` +
      subjects.map((subj) => {
        const selected = state.selectedSubjectFilter === subj ? 'selected' : '';
        return `<option value="${escapeHTML(subj)}" ${selected}>${escapeHTML(subj)}</option>`;
      }).join('');
  }

  function renderReplacementQueue(totalsCache) {
    const section = document.getElementById('replacementQueueSection');
    if (state.viewMode !== 'schedule') {
      section.classList.add('hidden');
      section.innerHTML = '';
      return;
    }

    const rows = [];
    state.students.forEach((stu) => {
      if (stu.scheduleMode === 'monthly_dates') return;
      const totals = totalsCache.map[stu.id];
      if (totals && totals.scheduledCount > 0) {
        rows.push({ student: stu, totals });
      }
    });

    if (rows.length === 0) {
      section.classList.add('hidden');
      section.innerHTML = '';
      return;
    }

    section.classList.remove('hidden');
    section.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <div>
          <h2 class="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
            <span class="w-2 h-2 rounded-full bg-iosOrange"></span>
            <span>Booked Replacement Classes (${state.viewingYear})</span>
          </h2>
          <p class="text-xs text-slate-500 dark:text-zinc-400">Explicitly scheduled replacement sessions</p>
        </div>
      </div>
      <div class="divide-y divide-slate-100 dark:divide-zinc-800">
        ${rows.map(({ student: stu, totals }) => {
          const scheduledSummary = totals.scheduledReplacements
            .map((r) => `${formatShortDate(r.date)} ${formatLessonTimeRange(r.time, r.endTime, r.duration)}${r.missedDate ? ` (replaces ${formatShortDate(r.missedDate)})` : ''}`)
            .join('; ');

          return `
            <div class="py-2.5 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div class="space-y-1">
                <div class="text-sm font-bold text-slate-900 dark:text-white">
                  ${escapeHTML(stu.name)} <span class="text-xs font-medium text-slate-500 dark:text-zinc-400">• ${escapeHTML(stu.subject)}</span>
                </div>
                <div class="text-xs font-semibold text-amber-700 dark:text-iosOrange">
                  Booked: ${escapeHTML(scheduledSummary)}
                </div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" data-open-replacement="${stu.id}"
                  class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 text-xs font-bold hover:bg-slate-200 dark:hover:bg-zinc-700 transition">
                  Manage Replacements (${totals.scheduledCount})
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderPaymentView(totalsCache) {
    const container = document.getElementById('paymentViewContainer');
    const ym = getYearMonth(state.selectedDate);
    const monthLabel = formatMonthReadable(ym);
    const unpaidTotal = Math.max(0, totalsCache.totalFeesExpected - totalsCache.paidFeesTotal);

    if (state.viewMode === 'payment') {
      let presentToday = 0;
      let absentToday = 0;
      state.students.forEach((stu) => {
        const st = getRecord(stu.id, state.selectedDate).status;
        if (st === 'present') presentToday++;
        else if (st === 'absent') absentToday++;
      });
      document.getElementById('statShown').textContent = state.students.length;
      document.getElementById('statPresent').textContent = presentToday;
      document.getElementById('statAbsent').textContent = absentToday;
      document.getElementById('statMissedPool').textContent = totalsCache.totalBookedReplacementsAll;
    }

    document.getElementById('statMonthlyFees').textContent =
      `${totalsCache.paidStudentsCount}/${state.students.length} (${formatRM(totalsCache.paidFeesTotal)})`;

    const gradeRowsHtml = state.gradeFees.length === 0
      ? `<p class="text-xs text-slate-500 dark:text-zinc-400 py-2">No grades added yet. Tap <strong>+ Add Grade</strong> to type your grade names and fee amounts.</p>`
      : state.gradeFees.map((g) => `
        <div class="flex flex-col sm:flex-row sm:items-center gap-2 p-2.5 rounded-2xl bg-slate-50 dark:bg-iosDarkElevated/70 border border-slate-200/70 dark:border-zinc-800">
          <input type="text" data-grade-id="${g.id}" data-grade-field="name" value="${escapeHTML(g.name)}"
            placeholder="Grade name (e.g., Grade 5)"
            class="flex-1 px-3 py-2 rounded-xl bg-white dark:bg-iosDarkCard border border-slate-200 dark:border-zinc-700 text-xs sm:text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-iosBlue" />
          <div class="flex items-center gap-1.5">
            <span class="text-xs font-bold text-slate-500 dark:text-zinc-400">RM</span>
            <input type="number" min="0" step="0.5" data-grade-id="${g.id}" data-grade-field="amount" value="${escapeHTML(g.amount)}"
              placeholder="0"
              class="w-24 px-2.5 py-2 rounded-xl bg-white dark:bg-iosDarkCard border border-slate-200 dark:border-zinc-700 text-xs sm:text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-iosBlue" />
          </div>
          <div class="flex items-center gap-1.5 justify-end">
            <button type="button" data-apply-grade-id="${g.id}" title="Apply this fee to all students with matching grade"
              class="px-2.5 py-2 rounded-xl bg-iosBlue/15 text-iosBlue dark:text-blue-400 text-xs font-bold hover:bg-iosBlue/25 active:scale-95 transition">
              Sync Students
            </button>
            <button type="button" data-delete-grade-id="${g.id}" aria-label="Remove grade"
              class="px-2.5 py-2 rounded-xl bg-iosRed/15 text-iosRed text-xs font-bold hover:bg-iosRed/25 active:scale-95 transition">
              Remove
            </button>
          </div>
        </div>
      `).join('');

    const gradeFeesCardHtml = `
      <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 shadow-sm space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h2 class="text-sm sm:text-base font-bold text-slate-900 dark:text-white">Grade Fee Amounts (Custom)</h2>
            <p class="text-xs text-slate-500 dark:text-zinc-400">Write your grades and monthly RM fees — selectable inside the student menu</p>
          </div>
          <button type="button" id="addGradeFeeBtn"
            class="shrink-0 px-3 py-2 rounded-xl bg-iosBlue text-white text-xs font-bold hover:bg-blue-600 active:scale-95 transition flex items-center gap-1">
            <span>+ Add Grade</span>
          </button>
        </div>
        <div id="gradeFeesList" class="space-y-2">
          ${gradeRowsHtml}
        </div>
      </div>
    `;

    const summaryCardHtml = `
      <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 shadow-sm">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-zinc-800">
          <div>
            <h2 class="text-base sm:text-lg font-bold text-slate-900 dark:text-white">${escapeHTML(monthLabel)} Fee Payments</h2>
            <p class="text-xs text-slate-500 dark:text-zinc-400">Toggle Paid / Unpaid and select the exact date the fee was paid</p>
          </div>
          <button type="button" data-quick-action="export-month-csv"
            class="px-3.5 py-2 rounded-xl bg-iosGreen text-white text-xs font-bold hover:opacity-95 active:scale-95 transition self-start sm:self-auto">
            Export ${escapeHTML(monthLabel)} CSV
          </button>
        </div>
        <div class="grid grid-cols-3 gap-2 pt-3 text-center">
          <div class="p-2.5 rounded-2xl bg-iosGreen/10">
            <div class="text-[11px] font-bold uppercase text-emerald-700 dark:text-iosGreen">Paid</div>
            <div class="text-sm sm:text-base font-bold text-emerald-700 dark:text-iosGreen mt-0.5">
              ${totalsCache.paidStudentsCount}/${state.students.length} • ${formatRM(totalsCache.paidFeesTotal)}
            </div>
          </div>
          <div class="p-2.5 rounded-2xl bg-iosRed/10">
            <div class="text-[11px] font-bold uppercase text-iosRed">Unpaid</div>
            <div class="text-sm sm:text-base font-bold text-iosRed mt-0.5">
              ${state.students.length - totalsCache.paidStudentsCount} • ${formatRM(unpaidTotal)}
            </div>
          </div>
          <div class="p-2.5 rounded-2xl bg-slate-100 dark:bg-iosDarkElevated">
            <div class="text-[11px] font-bold uppercase text-slate-500 dark:text-zinc-400">Expected</div>
            <div class="text-sm sm:text-base font-bold text-slate-900 dark:text-white mt-0.5">
              ${formatRM(totalsCache.totalFeesExpected)}
            </div>
          </div>
        </div>
      </div>
    `;

    if (state.students.length === 0) {
      container.innerHTML = gradeFeesCardHtml + summaryCardHtml + `
        <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/70 dark:border-zinc-800">
          <p class="text-sm text-slate-500 dark:text-zinc-400">No students added yet.</p>
        </div>
      `;
      return;
    }

    const studentRowsHtml = state.students.map((stu) => {
      const totals = totalsCache.map[stu.id];
      const paidVal = totals.monthPaidDate || '';

      return `
        <article class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 shadow-sm space-y-3">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div class="space-y-1">
              <div class="flex items-center flex-wrap gap-1.5">
                <h3 class="text-base font-bold text-slate-900 dark:text-white">${escapeHTML(stu.name)}</h3>
                <span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 text-[11px] font-bold">
                  ${escapeHTML(stu.subject)}${stu.grade ? ` • ${escapeHTML(stu.grade)}` : ''}
                </span>
                <span class="px-2 py-0.5 rounded-md bg-iosPurple/15 text-iosPurple text-[11px] font-bold">
                  ${formatRM(totals.monthlyFee)}/mo
                </span>
              </div>
              <p class="text-xs text-slate-500 dark:text-zinc-400">
                ${totals.monthPaid
                  ? `Paid for ${escapeHTML(monthLabel)}${paidVal ? ` on <strong>${escapeHTML(formatReadableDate(paidVal))}</strong>` : ''}`
                  : `Not yet paid for ${escapeHTML(monthLabel)}`}
              </p>
            </div>

            <div class="flex items-center flex-wrap gap-2">
              <button type="button" data-toggle-paid-student="${stu.id}" data-year-month="${ym}"
                class="px-3.5 py-2 rounded-xl text-xs font-bold transition active:scale-95 ${totals.monthPaid
                  ? 'bg-iosGreen text-white shadow-2xs'
                  : 'bg-iosRed/15 text-iosRed hover:bg-iosRed/25'}">
                ${totals.monthPaid ? '✓ Paid' : 'Mark Paid'}
              </button>

              <div class="flex items-center gap-1.5 bg-slate-100 dark:bg-iosDarkElevated px-2.5 py-1.5 rounded-xl">
                <label for="paidDate_${stu.id}" class="text-[11px] font-bold text-slate-500 dark:text-zinc-400">Paid Date:</label>
                <input id="paidDate_${stu.id}" type="date" data-paid-date-student="${stu.id}" data-year-month="${ym}" value="${escapeHTML(paidVal)}"
                  class="bg-transparent text-xs font-bold text-slate-900 dark:text-white focus:outline-none cursor-pointer" />
              </div>
            </div>
          </div>
        </article>
      `;
    }).join('');

    container.innerHTML = gradeFeesCardHtml + summaryCardHtml + `<div class="space-y-3">${studentRowsHtml}</div>`;
  }

  function renderRosterLessonCard(occ, stu, totalsCache) {
    const lessonDate = occ.date;
    const rec = getRecord(stu.id, lessonDate);
    const totals = totalsCache.map[stu.id];
    const ym = getYearMonth(lessonDate);
    const mBreakdown = getStudentMonthBreakdown(stu.id, ym);
    const isDateBased = stu.scheduleMode === 'monthly_dates';

    const startT = occ.time || stu.lessonTime || '';
    const endT = occ.endTime || stu.lessonEndTime || '';
    const durStr = occ.duration || stu.lessonDuration || '';
    const rangeStr = formatLessonTimeRange(startT, endT, durStr);
    const durLabel = formatCustomDurationLabel(durStr, startT, endT);
    const timeLabel = rangeStr
      ? `${escapeHTML(rangeStr)}${durLabel ? ` (${escapeHTML(durLabel)})` : ''}`
      : '';

    const fullDay = getFullDayName(getShortWeekday(lessonDate));
    const typeLabel = isDateBased
      ? 'SPECIFIC DATES'
      : occ.isException
        ? `EXCEPTION (FROM ${formatShortDate(occ.originalDate)})`
        : 'RECURRING WEEKLY';

    const dayChipHtml = `<span class="px-2.5 py-0.5 rounded-md ${occ.isException ? 'bg-iosOrange/20 text-amber-700 dark:text-iosOrange' : 'bg-iosBlue/15 text-iosBlue dark:text-blue-400'} text-[11px] font-bold uppercase tracking-wide">
      ${escapeHTML(fullDay)} • ${escapeHTML(formatShortDate(lessonDate))}
    </span>
    <span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300 text-[11px] font-bold">
      ${escapeHTML(typeLabel)}
    </span>`;

    const monthCountBadge = `<span class="px-2 py-0.5 rounded-md bg-iosPurple/15 text-iosPurple text-[11px] font-bold">
      ${escapeHTML(formatMonthReadable(ym))}: ${mBreakdown.monthAttendedCount} Logged
    </span>`;

    const feeBadge = totals.monthlyFee > 0
      ? `<span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 text-[11px] font-bold">
          ${formatRM(totals.monthlyFee)}/mo
        </span>`
      : '';

    const paidBtnClass = totals.monthPaid
      ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen border border-iosGreen/35'
      : 'bg-iosRed/15 text-iosRed border border-iosRed/30';

    const paidBadgeHtml = `<button type="button" data-toggle-paid-student="${stu.id}" data-year-month="${ym}"
      title="Tap to toggle ${escapeHTML(formatMonthReadable(ym))} fee payment status"
      class="px-2.5 py-0.5 rounded-md text-[11px] font-bold transition active:scale-95 ${paidBtnClass}">
      ${totals.monthPaid ? `✓ Paid${totals.monthPaidDate ? ` • ${escapeHTML(formatShortDate(totals.monthPaidDate))}` : ''}` : `✕ Unpaid (${ym})`}
    </button>`;

    const bookedBadge = (!isDateBased && totals.scheduledCount > 0)
      ? `<span class="px-2 py-0.5 rounded-md bg-iosOrange/15 text-amber-700 dark:text-iosOrange text-[11px] font-bold">
          Replacement Booked: ${totals.scheduledCount}
        </span>`
      : '';

    const statusOptions = isDateBased
      ? [
          { key: 'present', label: 'Present', activeClass: 'bg-iosGreen text-white shadow-xs' },
          { key: 'absent', label: 'Absent', activeClass: 'bg-iosRed text-white shadow-xs' }
        ]
      : [
          { key: 'present', label: 'Present', activeClass: 'bg-iosGreen text-white shadow-xs' },
          { key: 'absent', label: 'Absent', activeClass: 'bg-iosRed text-white shadow-xs' },
          { key: 'replacement', label: 'Replace', activeClass: 'bg-iosOrange text-white shadow-xs' }
        ];

    const statusButtonsHtml = statusOptions.map((opt) => {
      const isActive = rec.status === opt.key;
      const nextStatus = isActive ? 'unmarked' : opt.key;
      const btnClass = isActive
        ? opt.activeClass
        : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 hover:bg-slate-200 dark:hover:bg-zinc-700';

      return `<button type="button" data-student-id="${stu.id}" data-lesson-date="${escapeHTML(lessonDate)}" data-status="${nextStatus}"
        class="py-2.5 px-2 rounded-xl text-xs sm:text-sm font-bold transition active:scale-95 ${btnClass}">
        ${opt.label}
      </button>`;
    }).join('');

    const showReplacementActionBtn = !isDateBased && (rec.status === 'replacement' || totals.bookedReplacementCount > 0);
    const replacementBtnLabel = totals.scheduledCount > 0
      ? `Schedule / View Replacements (${totals.scheduledCount} Booked)`
      : 'Pick Replacement Date & Book';

    return `
      <article class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 shadow-sm space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div class="space-y-1.5">
            <div class="flex items-center flex-wrap gap-1.5">
              ${dayChipHtml}
              ${timeLabel ? `<span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 text-[11px] font-bold">${timeLabel}</span>` : ''}
              ${feeBadge}
              ${paidBadgeHtml}
              ${monthCountBadge}
              ${bookedBadge}
            </div>
            <h3 class="text-base sm:text-lg font-bold text-slate-900 dark:text-white leading-tight">${escapeHTML(stu.name)}</h3>
            <p class="text-xs sm:text-sm font-medium text-slate-600 dark:text-zinc-300">
              ${escapeHTML(occ.subject || stu.subject)}${stu.grade ? ` • <span class="text-slate-500 dark:text-zinc-400">${escapeHTML(stu.grade)}</span>` : ''}
            </p>
            ${(occ.notes || stu.notes) ? `<p class="text-xs text-slate-400 dark:text-zinc-400">${escapeHTML(occ.notes || stu.notes)}</p>` : ''}
          </div>

          <button type="button" data-edit-student="${stu.id}" data-edit-date="${escapeHTML(lessonDate)}" aria-label="Edit ${escapeHTML(stu.name)} on ${escapeHTML(lessonDate)}"
            class="p-2 rounded-xl bg-slate-100 dark:bg-iosDarkElevated text-slate-500 dark:text-zinc-300 hover:text-iosBlue dark:hover:text-blue-400 transition shrink-0">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
            </svg>
          </button>
        </div>

        <div class="grid ${isDateBased ? 'grid-cols-2' : 'grid-cols-3'} gap-2">
          ${statusButtonsHtml}
        </div>

        ${showReplacementActionBtn ? `
          <button type="button" data-open-replacement="${stu.id}" data-missed-date="${escapeHTML(lessonDate)}"
            class="w-full py-2.5 px-3.5 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition active:scale-[0.99] bg-iosOrange/15 text-amber-700 dark:text-iosOrange hover:bg-iosOrange/25">
            <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
            <span class="truncate">${escapeHTML(replacementBtnLabel)}</span>
          </button>
        ` : ''}

        <div class="space-y-2 pt-0.5">
          <button type="button" data-annotate-student="${stu.id}" data-annotate-date="${escapeHTML(lessonDate)}"
            class="w-full py-2.5 px-3.5 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition active:scale-[0.99] ${rec.annotation ? 'bg-iosPurple/15 text-iosPurple border border-iosPurple/30' : 'bg-iosBlue/10 text-iosBlue dark:text-blue-400 hover:bg-iosBlue/20'}">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L6.832 19.82a4.5 4.5 0 01-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 011.13-1.897L16.863 4.487zm0 0L19.5 7.125" />
            </svg>
            <span>${rec.annotation ? 'Edit Written Lesson Notes' : 'Write Lesson Notes (Pencil / Touch)'}</span>
          </button>

          ${rec.annotation ? `
            <div data-annotate-student="${stu.id}" data-annotate-date="${escapeHTML(lessonDate)}" role="button" tabindex="0"
              class="rounded-2xl overflow-hidden border border-slate-200 dark:border-zinc-700 bg-[#FFFDF9] cursor-pointer shadow-2xs">
              <img src="${rec.annotation}" alt="Written lesson notes for ${escapeHTML(stu.name)}" class="w-full h-36 sm:h-44 object-contain block" />
            </div>
          ` : ''}

          <input type="text" data-note-student="${stu.id}" data-note-date="${escapeHTML(lessonDate)}" value="${escapeHTML(rec.note)}"
            placeholder="Optional quick text tag (e.g., exam piece, homework)..."
            class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-iosDarkElevated/70 border border-slate-200/70 dark:border-zinc-800 text-xs text-slate-800 dark:text-zinc-200 placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-iosBlue" />
        </div>
      </article>
    `;
  }

  function renderStudentList(totalsCache) {
    const container = document.getElementById('studentListContainer');
    const filteredStudents = getFilteredStudents();
    const ym = getYearMonth(state.selectedDate);
    const hasSearchQuery = Boolean(state.searchQuery.trim());

    document.getElementById('statMonthlyFees').textContent =
      `${totalsCache.paidStudentsCount}/${state.students.length} (${formatRM(totalsCache.paidFeesTotal)})`;

    if (state.viewMode === 'roster') {
      let presentCount = 0;
      let absentCount = 0;

      filteredStudents.forEach((stu) => {
        const rec = getRecord(stu.id, state.selectedDate);
        if (rec.status === 'present') presentCount++;
        else if (rec.status === 'absent') absentCount++;
      });

      document.getElementById('statShown').textContent = filteredStudents.length;
      document.getElementById('statPresent').textContent = presentCount;
      document.getElementById('statAbsent').textContent = absentCount;
      document.getElementById('statMissedPool').textContent = totalsCache.totalBookedReplacementsAll;
    }

    if (state.students.length === 0) {
      container.innerHTML = `
        <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/70 dark:border-zinc-800 shadow-sm space-y-3">
          <div class="w-12 h-12 rounded-2xl bg-iosBlue/10 text-iosBlue mx-auto flex items-center justify-center">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4" />
            </svg>
          </div>
          <h3 class="text-base font-bold text-slate-900 dark:text-white">No Students Yet</h3>
          <p class="text-sm text-slate-500 dark:text-zinc-400">Tap <strong>+ Student</strong> above to add your roster and track daily attendance.</p>
        </div>
      `;
      return;
    }

    if (filteredStudents.length === 0) {
      container.innerHTML = `
        <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/70 dark:border-zinc-800 shadow-sm space-y-2">
          <h3 class="text-base font-bold text-slate-900 dark:text-white">No Matching Students</h3>
          <p class="text-sm text-slate-500 dark:text-zinc-400">Try clearing your search or switching the subject filter.</p>
          <button type="button" id="resetFiltersBtn"
            class="mt-2 px-4 py-2 rounded-xl bg-iosBlue/15 text-iosBlue text-xs font-bold hover:bg-iosBlue/25 transition">
            Reset Filters
          </button>
        </div>
      `;
      return;
    }

    const yr = Number(state.viewingYear || new Date().getFullYear());
    const activeSliderMonth = state.rosterMonth && state.rosterMonth.startsWith(`${yr}-`)
      ? state.rosterMonth
      : `${yr}-01`;

    const allOccurrences = [];
    filteredStudents.forEach((stu) => {
      const occs = getOccurrencesInRange(stu, `${yr}-01-01`, `${yr}-12-31`);
      occs.forEach((occ) => {
        const occYM = getYearMonth(occ.date);
        if (!state.rosterAllMonths && !hasSearchQuery && occYM !== activeSliderMonth) {
          return;
        }
        if (hasSearchQuery) {
          const q = state.searchQuery.trim().toLowerCase();
          const noteText = getRecord(stu.id, occ.date).note || '';
          const weekLabel = `week ${getWeekOfMonthIndex(occ.date)}`;
          const monthLabel = formatMonthReadable(occYM).toLowerCase();
          const dayLabel = getFullDayName(getShortWeekday(occ.date)).toLowerCase();
          const entryHaystack = `${stu.name} ${stu.subject} ${stu.grade} ${occ.date} ${weekLabel} ${monthLabel} ${dayLabel} ${noteText} ${occ.notes || ''}`.toLowerCase();
          if (!entryHaystack.includes(q)) return;
        }
        allOccurrences.push({
          student: stu,
          occ,
          ym: occYM,
          weekNum: getWeekOfMonthIndex(occ.date),
          weekday: getShortWeekday(occ.date)
        });
      });
    });

    const monthsPresent = Array.from(new Set(allOccurrences.map((item) => item.ym))).sort();
    const monthsToRender = state.rosterAllMonths
      ? (monthsPresent.length > 0 ? monthsPresent : [activeSliderMonth])
      : [activeSliderMonth];

    const monthBlocksHtml = monthsToRender.map((monthKey) => {
      const monthItems = allOccurrences.filter((item) => item.ym === monthKey);
      const weeksInMonth = Array.from(new Set(monthItems.map((item) => item.weekNum))).sort((a, b) => a - b);
      const weeksList = weeksInMonth.length > 0 ? weeksInMonth : getMonthWeeksList(monthKey);

      const weekBlocksHtml = weeksList.map((wkNum) => {
        const weekItems = monthItems.filter((item) => item.weekNum === wkNum);
        const dayBlocksHtml = WEEKDAY_ORDER.map((dayShort) => {
          const dayItems = weekItems
            .filter((item) => item.weekday === dayShort)
            .sort((a, b) => {
              if (a.occ.date !== b.occ.date) return a.occ.date.localeCompare(b.occ.date);
              return (a.occ.time || '').localeCompare(b.occ.time || '');
            });

          if (dayItems.length === 0) return '';

          return `
            <div class="space-y-2">
              <div class="flex items-center justify-between gap-2 px-1">
                <span class="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-zinc-200">
                  ${escapeHTML(getFullDayName(dayShort))}
                </span>
                <span class="text-[11px] font-semibold text-slate-400 dark:text-zinc-500">
                  ${dayItems.length} ${dayItems.length === 1 ? 'lesson' : 'lessons'}
                </span>
              </div>
              <div class="space-y-3">
                ${dayItems.map((item) => renderRosterLessonCard(item.occ, item.student, totalsCache)).join('')}
              </div>
            </div>
          `;
        }).filter(Boolean);

        if (dayBlocksHtml.length === 0) return '';

        return `
          <div class="relative pl-5 sm:pl-6 border-l-2 border-iosBlue/35 dark:border-blue-500/35 space-y-3.5">
            <div class="flex items-center justify-between gap-2 -ml-[25px] sm:-ml-[29px]">
              <div class="flex items-center gap-2">
                <span class="w-3 h-3 rounded-full bg-iosBlue ring-4 ring-iosBg dark:ring-iosDarkBg shrink-0"></span>
                <h3 class="text-sm font-extrabold uppercase tracking-wider text-iosBlue dark:text-blue-400">
                  Week ${wkNum}
                </h3>
                <span class="text-xs font-semibold text-slate-500 dark:text-zinc-400">
                  (${escapeHTML(getWeekDateRangeLabel(monthKey, wkNum))})
                </span>
              </div>
              <span class="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-iosDarkElevated text-[11px] font-bold text-slate-600 dark:text-zinc-300">
                ${weekItems.length}
              </span>
            </div>
            <div class="space-y-4">
              ${dayBlocksHtml.join('')}
            </div>
          </div>
        `;
      }).filter(Boolean);

      if (weekBlocksHtml.length === 0) {
        return `
          <section class="space-y-3">
            <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-200/80 dark:border-zinc-800">
              <h2 class="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white">${escapeHTML(formatMonthReadable(monthKey))}</h2>
              <span class="text-xs text-slate-400 dark:text-zinc-500">0 lessons</span>
            </div>
            <div class="bg-white dark:bg-iosDarkCard rounded-2xl p-6 text-center border border-slate-200/70 dark:border-zinc-800">
              <p class="text-xs sm:text-sm text-slate-500 dark:text-zinc-400">No scheduled lessons in ${escapeHTML(formatMonthReadable(monthKey))}. Slide the Month bar to browse other months.</p>
            </div>
          </section>
        `;
      }

      return `
        <section class="space-y-4">
          <div class="flex items-center justify-between gap-2 pb-2 border-b-2 border-slate-200 dark:border-zinc-800">
            <h2 class="text-base sm:text-lg font-extrabold tracking-tight text-slate-900 dark:text-white">
              ${escapeHTML(formatMonthReadable(monthKey))}
            </h2>
            <span class="px-2.5 py-0.5 rounded-full bg-iosBlue/15 text-iosBlue dark:text-blue-400 text-xs font-bold">
              ${monthItems.length} ${monthItems.length === 1 ? 'Lesson' : 'Lessons'}
            </span>
          </div>
          <div class="space-y-5">
            ${weekBlocksHtml.join('')}
          </div>
        </section>
      `;
    });

    container.innerHTML = monthBlocksHtml.join('');
  }

  // =========================================================================
  // Schedule View & Google Calendar Edit Scope / Custom Duration Modal
  // =========================================================================
  function renderScheduleView(totalsCache) {
    const container = document.getElementById('scheduleViewContainer');
    const dateWeekday = getShortWeekday(state.selectedDate);

    document.getElementById('statMonthlyFees').textContent =
      `${totalsCache.paidStudentsCount}/${state.students.length} (${formatRM(totalsCache.paidFeesTotal)})`;

    const timedStudents = [];
    const untimedStudents = [];

    state.students.forEach((stu) => {
      const occs = state.scheduleScope === 'day'
        ? getOccurrencesInRange(stu, state.selectedDate, state.selectedDate)
        : getOccurrencesInRange(stu, `${state.viewingYear}-01-01`, `${state.viewingYear}-12-31`);

      if (occs.length === 0) {
        if (state.scheduleScope === 'all' && !stu.lessonTime) {
          untimedStudents.push(stu);
        }
        return;
      }

      occs.forEach((occ) => {
        const startT = occ.time || stu.lessonTime || '';
        const endT = occ.endTime || stu.lessonEndTime || '';
        const durStr = occ.duration || stu.lessonDuration || '';
        const startMin = timeToMinutes(startT);
        if (startMin !== null) {
          const explicitEndMin = timeToMinutes(endT);
          const durationMin = explicitEndMin !== null
            ? ((explicitEndMin - startMin + 1440) % 1440 || parseDurationMinutes(durStr))
            : parseDurationMinutes(durStr);
          timedStudents.push({
            kind: 'regular',
            student: stu,
            occ,
            startMin,
            endMin: startMin + durationMin,
            durationMin,
            rangeText: formatLessonTimeRange(startT, endT, durStr),
            durLabel: formatCustomDurationLabel(durStr, startT, endT)
          });
        } else {
          untimedStudents.push(stu);
        }
      });
    });

    state.students.forEach((stu) => {
      if (stu.scheduleMode === 'monthly_dates') return;
      const reps = getStudentReplacements(stu.id).filter((r) => {
        if (r.status === 'cancelled') return false;
        if (state.scheduleScope === 'day') {
          return r.date === state.selectedDate;
        }
        return true;
      });

      reps.forEach((rep) => {
        const startMin = timeToMinutes(rep.time);
        if (startMin !== null) {
          const explicitEndMin = timeToMinutes(rep.endTime);
          const durationMin = explicitEndMin !== null
            ? ((explicitEndMin - startMin + 1440) % 1440 || parseDurationMinutes(rep.duration || stu.lessonDuration))
            : parseDurationMinutes(rep.duration || stu.lessonDuration);
          timedStudents.push({
            kind: 'replacement',
            replacement: rep,
            student: stu,
            startMin,
            endMin: startMin + durationMin,
            durationMin,
            rangeText: formatLessonTimeRange(rep.time, rep.endTime, rep.duration || stu.lessonDuration),
            durLabel: formatCustomDurationLabel(rep.duration || stu.lessonDuration, rep.time, rep.endTime)
          });
        }
      });
    });

    timedStudents.sort((a, b) => {
      if (a.startMin !== b.startMin) return a.startMin - b.startMin;
      return a.student.name.localeCompare(b.student.name);
    });

    if (state.viewMode === 'schedule') {
      let presentCount = 0;
      let absentCount = 0;

      timedStudents.forEach((slot) => {
        if (slot.kind === 'regular') {
          const st = getRecord(slot.student.id, slot.occ.date).status;
          if (st === 'present') presentCount++;
          else if (st === 'absent') absentCount++;
        }
      });

      document.getElementById('statShown').textContent = timedStudents.length;
      document.getElementById('statPresent').textContent = presentCount;
      document.getElementById('statAbsent').textContent = absentCount;
      document.getElementById('statMissedPool').textContent = totalsCache.totalBookedReplacementsAll;
    }

    const totalOccupiedMinutes = timedStudents.reduce((acc, item) => acc + item.durationMin, 0);

    const headerHtml = `
      <div class="bg-white dark:bg-iosDarkCard rounded-2xl p-3.5 border border-slate-200/70 dark:border-zinc-800 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div class="flex items-center gap-2">
            <h2 class="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
              ${state.scheduleScope === 'day' ? `Timetable for ${formatShortDate(state.selectedDate)} (${escapeHTML(getFullDayName(dateWeekday))})` : `All Scheduled Lessons (${state.viewingYear})`}
            </h2>
            <span class="px-2 py-0.5 rounded-lg bg-iosBlue/15 text-iosBlue dark:text-blue-400 text-[11px] font-bold">
              ${timedStudents.length} ${timedStudents.length === 1 ? 'Slot' : 'Slots'}${totalOccupiedMinutes > 0 ? ` • ${formatMinutesSpan(totalOccupiedMinutes)}` : ''}
            </span>
          </div>
          <p class="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
            Reflects recurring series, single-event exceptions, and scheduled replacements
          </p>
        </div>

        <div class="grid grid-cols-2 gap-1 bg-slate-100 dark:bg-iosDarkElevated p-1 rounded-xl sm:w-56 shrink-0">
          <button type="button" data-schedule-scope="day"
            class="py-1.5 px-2.5 rounded-lg text-xs font-bold transition ${state.scheduleScope === 'day' ? 'bg-white dark:bg-iosDarkCard text-slate-900 dark:text-white shadow-2xs' : 'text-slate-600 dark:text-zinc-300'}">
            Selected Date
          </button>
          <button type="button" data-schedule-scope="all"
            class="py-1.5 px-2.5 rounded-lg text-xs font-bold transition ${state.scheduleScope === 'all' ? 'bg-white dark:bg-iosDarkCard text-slate-900 dark:text-white shadow-2xs' : 'text-slate-600 dark:text-zinc-300'}">
            All Dates
          </button>
        </div>
      </div>
    `;

    let timelineHtml = '';

    if (timedStudents.length === 0) {
      timelineHtml = `
        <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/70 dark:border-zinc-800 space-y-3">
          <div class="w-12 h-12 rounded-2xl bg-iosBlue/10 text-iosBlue mx-auto flex items-center justify-center">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <h3 class="text-base font-bold text-slate-900 dark:text-white">No Timed Lessons on ${formatShortDate(state.selectedDate)} (${escapeHTML(getFullDayName(dateWeekday))})</h3>
          <p class="text-sm text-slate-500 dark:text-zinc-400 max-w-sm mx-auto">
            Add a student with a start time or switch to <strong>All Dates</strong>.
          </p>
          <div class="pt-1">
            <button type="button" data-book-slot-day="${dateWeekday}" data-book-slot-time="14:00"
              class="px-4 py-2.5 rounded-xl bg-iosBlue text-white text-xs sm:text-sm font-semibold hover:bg-blue-600 active:scale-95 transition shadow-xs">
              + Book ${escapeHTML(getFullDayName(dateWeekday))} Lesson Slot
            </button>
          </div>
        </div>
      `;
    } else {
      const items = [];
      let maxEndSoFar = null;

      timedStudents.forEach((slot, idx) => {
        const stu = slot.student;
        const startFormatted = formatDotTime12h(minutesToTime24(slot.startMin));
        const endFormatted = formatDotTime12h(minutesToTime24(slot.endMin));
        const isOverlapping = maxEndSoFar !== null && slot.startMin < maxEndSoFar;

        if (maxEndSoFar !== null && slot.startMin > maxEndSoFar) {
          const gapMinutes = slot.startMin - maxEndSoFar;
          const gapStart24 = minutesToTime24(maxEndSoFar);
          const gapStart12 = formatDotTime12h(gapStart24);
          const gapEnd12 = startFormatted;

          items.push(`
            <div class="relative flex items-center gap-3 pl-2 sm:pl-4 py-1">
              <div class="w-16 sm:w-20 shrink-0 text-right pr-2">
                <span class="text-[11px] font-medium text-slate-400 dark:text-zinc-500">${gapStart12}</span>
              </div>
              <div class="flex-1 flex items-center justify-between gap-2 px-3.5 py-2 rounded-2xl border border-dashed border-slate-300/90 dark:border-zinc-700 bg-slate-50/70 dark:bg-iosDarkElevated/40">
                <div class="flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
                  <span class="w-2 h-2 rounded-full bg-emerald-400"></span>
                  <span><strong>${formatMinutesSpan(gapMinutes)} free</strong> (${gapStart12} - ${gapEnd12})</span>
                </div>
                <button type="button" data-book-slot-day="${dateWeekday}" data-book-slot-time="${gapStart24}"
                  class="shrink-0 px-2.5 py-1 rounded-lg bg-iosBlue/15 text-iosBlue dark:text-blue-400 text-[11px] font-bold hover:bg-iosBlue/25 active:scale-95 transition">
                  + Book Slot
                </button>
              </div>
            </div>
          `);
        }

        if (slot.kind === 'replacement') {
          const rep = slot.replacement;
          const isPresent = rep.status === 'completed';
          const isAbsent = rep.status === 'absent';
          const repFeeDisplay = rep.fee !== '' && rep.fee !== undefined ? formatRM(rep.fee) : '';

          const statusPill = isPresent
            ? `<span class="px-2 py-0.5 rounded-md bg-iosGreen/15 text-emerald-700 dark:text-iosGreen text-[11px] font-bold">Present</span>`
            : isAbsent
              ? `<span class="px-2 py-0.5 rounded-md bg-iosRed/15 text-iosRed text-[11px] font-bold">Absent</span>`
              : `<span class="px-2 py-0.5 rounded-md bg-iosBlue/15 text-iosBlue text-[11px] font-bold">Scheduled</span>`;

          items.push(`
            <div class="relative flex items-stretch gap-3 pl-2 sm:pl-4">
              <div class="w-16 sm:w-20 shrink-0 text-right pr-2 pt-3 flex flex-col justify-between">
                <div>
                  <div class="text-xs sm:text-sm font-bold text-iosOrange leading-tight">${startFormatted}</div>
                  <div class="text-[11px] font-medium text-slate-400 dark:text-zinc-500 mt-0.5">${endFormatted}</div>
                </div>
                ${idx < timedStudents.length - 1 ? '<div class="w-px flex-1 bg-slate-200 dark:bg-zinc-800 ml-auto mr-1 my-1.5"></div>' : ''}
              </div>

              <article class="flex-1 bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-iosOrange/35 dark:border-iosOrange/30 border-l-4 border-l-iosOrange shadow-xs space-y-2.5">
                <div class="flex items-start justify-between gap-2">
                  <div class="space-y-1">
                    <div class="flex items-center flex-wrap gap-1.5">
                      <span class="px-2 py-0.5 rounded-md bg-iosOrange/15 text-amber-700 dark:text-iosOrange text-[11px] font-bold">
                        Replacement Class (${escapeHTML(slot.durLabel || `${slot.durationMin}m`)})
                      </span>
                      ${repFeeDisplay ? `<span class="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-iosGreen text-[11px] font-bold">${escapeHTML(repFeeDisplay)}</span>` : ''}
                      ${state.scheduleScope === 'all' ? `<span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 text-[11px] font-bold">${escapeHTML(formatShortDate(rep.date))}</span>` : ''}
                      ${statusPill}
                    </div>
                    <h3 class="text-base font-bold text-slate-900 dark:text-white leading-tight">${escapeHTML(stu.name)}</h3>
                    <p class="text-xs text-slate-500 dark:text-zinc-400">
                      ${escapeHTML(stu.subject)}${rep.missedDate ? ` • Replaces ${escapeHTML(formatDateWithDay(rep.missedDate))}` : ''}
                    </p>
                  </div>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div class="flex items-center gap-1.5">
                    <button type="button" data-rep-action="${isPresent ? 'reset' : 'present'}" data-rep-student="${stu.id}" data-rep-id="${rep.id}"
                      class="px-3 py-1.5 rounded-xl text-xs font-bold transition active:scale-95 ${isPresent ? 'bg-iosGreen text-white shadow-2xs' : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300 hover:bg-slate-200 dark:hover:bg-zinc-700'}">
                      Present
                    </button>
                    <button type="button" data-rep-action="${isAbsent ? 'reset' : 'absent'}" data-rep-student="${stu.id}" data-rep-id="${rep.id}"
                      class="px-3 py-1.5 rounded-xl text-xs font-bold transition active:scale-95 ${isAbsent ? 'bg-iosRed text-white shadow-2xs' : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300 hover:bg-slate-200 dark:hover:bg-zinc-700'}">
                      Absent
                    </button>
                  </div>

                  <div class="flex items-center gap-1.5">
                    <button type="button" data-annotate-replacement-student="${stu.id}" data-annotate-replacement-id="${rep.id}"
                      class="px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1 transition active:scale-95 ${rep.annotation ? 'bg-iosPurple/15 text-iosPurple border border-iosPurple/30' : 'bg-iosBlue/10 text-iosBlue dark:text-blue-400 hover:bg-iosBlue/20'}">
                      <span>${rep.annotation ? 'Edit Written Notes' : 'Write Notes'}</span>
                    </button>
                  </div>
                </div>

                ${rep.annotation ? `
                  <div data-annotate-replacement-student="${stu.id}" data-annotate-replacement-id="${rep.id}" role="button" tabindex="0"
                    class="rounded-2xl overflow-hidden border border-slate-200 dark:border-zinc-700 bg-[#FFFDF9] cursor-pointer">
                    <img src="${rep.annotation}" alt="Replacement notes for ${escapeHTML(stu.name)}" class="w-full h-32 object-contain block" />
                  </div>
                ` : ''}

                <input type="text" data-rep-note-student="${stu.id}" data-rep-note-id="${rep.id}" value="${escapeHTML(rep.note)}"
                  placeholder="Replacement note..."
                  class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-iosDarkElevated/70 border border-slate-200/70 dark:border-zinc-800 text-xs text-slate-800 dark:text-zinc-200 placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-iosBlue" />
              </article>
            </div>
          `);
        } else {
          const occDate = slot.occ.date;
          const rec = getRecord(stu.id, occDate);
          const totals = totalsCache.map[stu.id];
          const isDateBased = stu.scheduleMode === 'monthly_dates';
          let statusAccentClass = 'border-l-iosBlue';
          let statusPillHtml = '<span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-iosDarkElevated text-slate-500 dark:text-zinc-400 text-[11px] font-bold">Unmarked</span>';

          if (rec.status === 'present') {
            statusAccentClass = 'border-l-iosGreen';
            statusPillHtml = '<span class="px-2 py-0.5 rounded-md bg-iosGreen/15 text-emerald-700 dark:text-iosGreen text-[11px] font-bold">Present</span>';
          } else if (rec.status === 'absent') {
            statusAccentClass = 'border-l-iosRed';
            statusPillHtml = '<span class="px-2 py-0.5 rounded-md bg-iosRed/15 text-iosRed text-[11px] font-bold">Absent</span>';
          } else if (rec.status === 'replacement' && !isDateBased) {
            statusAccentClass = 'border-l-iosOrange';
            statusPillHtml = '<span class="px-2 py-0.5 rounded-md bg-iosOrange/15 text-amber-700 dark:text-iosOrange text-[11px] font-bold">Replace</span>';
          }

          const overlapBadgeHtml = isOverlapping
            ? `<span class="px-2 py-0.5 rounded-md bg-iosRed/15 text-iosRed text-[11px] font-bold flex items-center gap-1">
                <svg class="w-3 h-3" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                </svg>
                Overlap
              </span>`
            : '';

          const quickStatuses = isDateBased
            ? [
                { key: 'present', label: 'Present', activeClass: 'bg-iosGreen text-white shadow-2xs' },
                { key: 'absent', label: 'Absent', activeClass: 'bg-iosRed text-white shadow-2xs' }
              ]
            : [
                { key: 'present', label: 'Present', activeClass: 'bg-iosGreen text-white shadow-2xs' },
                { key: 'absent', label: 'Absent', activeClass: 'bg-iosRed text-white shadow-2xs' },
                { key: 'replacement', label: 'Replace', activeClass: 'bg-iosOrange text-white shadow-2xs' }
              ];

          const quickStatusButtons = quickStatuses.map((st) => {
            const isSelected = rec.status === st.key;
            return `<button type="button" data-student-id="${stu.id}" data-lesson-date="${escapeHTML(occDate)}" data-status="${isSelected ? 'unmarked' : st.key}"
              class="px-2.5 py-1.5 rounded-xl text-xs font-bold transition active:scale-95 ${isSelected ? st.activeClass : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300 hover:bg-slate-200 dark:hover:bg-zinc-700'}">
              ${st.label}
            </button>`;
          }).join('');

          const dateBadgeHtml = state.scheduleScope === 'all'
            ? `<span class="px-2 py-0.5 rounded-md bg-iosBlue/15 text-iosBlue dark:text-blue-400 text-[11px] font-bold uppercase">${escapeHTML(formatShortDate(occDate))} • ${escapeHTML(getFullDayName(getShortWeekday(occDate)))}</span>`
            : (slot.occ.isException ? `<span class="px-2 py-0.5 rounded-md bg-iosOrange/20 text-amber-700 dark:text-iosOrange text-[11px] font-bold">Exception</span>` : '');

          items.push(`
            <div class="relative flex items-stretch gap-3 pl-2 sm:pl-4">
              <div class="w-16 sm:w-20 shrink-0 text-right pr-2 pt-3 flex flex-col justify-between">
                <div>
                  <div class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white leading-tight">${startFormatted}</div>
                  <div class="text-[11px] font-medium text-slate-400 dark:text-zinc-500 mt-0.5">${endFormatted}</div>
                </div>
                ${idx < timedStudents.length - 1 ? '<div class="w-px flex-1 bg-slate-200 dark:bg-zinc-800 ml-auto mr-1 my-1.5"></div>' : ''}
              </div>

              <article class="flex-1 bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 border-l-4 ${statusAccentClass} shadow-xs space-y-3">
                <div class="flex items-start justify-between gap-2">
                  <div class="space-y-1">
                    <div class="flex items-center flex-wrap gap-1.5">
                      <span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 text-[11px] font-bold">
                        ${escapeHTML(slot.rangeText)}${slot.durLabel ? ` (${escapeHTML(slot.durLabel)})` : ''}
                      </span>
                      <span class="px-2 py-0.5 rounded-md ${totals.monthPaid ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen' : 'bg-iosRed/15 text-iosRed'} text-[11px] font-bold">
                        ${totals.monthPaid ? 'Paid' : 'Unpaid'}${totals.monthlyFee > 0 ? ` (${formatRM(totals.monthlyFee)})` : ''}
                      </span>
                      ${dateBadgeHtml}
                      ${statusPillHtml}
                      ${overlapBadgeHtml}
                    </div>
                    <h3 class="text-base sm:text-lg font-bold text-slate-900 dark:text-white leading-tight">${escapeHTML(stu.name)}</h3>
                    <p class="text-xs sm:text-sm font-medium text-slate-600 dark:text-zinc-300">
                      ${escapeHTML(slot.occ.subject || stu.subject)}${stu.grade ? ` • <span class="text-slate-500 dark:text-zinc-400">${escapeHTML(stu.grade)}</span>` : ''}
                    </p>
                  </div>

                  <button type="button" data-edit-student="${stu.id}" data-edit-date="${escapeHTML(occDate)}" aria-label="Edit ${escapeHTML(stu.name)}"
                    class="p-2 rounded-xl bg-slate-100 dark:bg-iosDarkElevated text-slate-500 dark:text-zinc-300 hover:text-iosBlue dark:hover:text-blue-400 transition shrink-0">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                    </svg>
                  </button>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div class="flex items-center gap-1.5">
                    ${quickStatusButtons}
                  </div>

                  <div class="flex items-center gap-1.5">
                    ${(!isDateBased && (rec.status === 'replacement' || totals.scheduledCount > 0)) ? `
                      <button type="button" data-open-replacement="${stu.id}" data-missed-date="${escapeHTML(occDate)}"
                        class="px-2.5 py-1.5 rounded-xl bg-iosOrange/15 text-amber-700 dark:text-iosOrange text-xs font-bold hover:bg-iosOrange/25 active:scale-95 transition">
                        ${totals.scheduledCount > 0 ? `Replacements (${totals.scheduledCount})` : 'Book Replacement'}
                      </button>
                    ` : ''}
                    <button type="button" data-annotate-student="${stu.id}" data-annotate-date="${escapeHTML(occDate)}"
                      class="px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition active:scale-95 ${rec.annotation ? 'bg-iosPurple/15 text-iosPurple border border-iosPurple/30' : 'bg-iosBlue/10 text-iosBlue dark:text-blue-400 hover:bg-iosBlue/20'}">
                      <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L6.832 19.82a4.5 4.5 0 01-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 011.13-1.897L16.863 4.487zm0 0L19.5 7.125" />
                      </svg>
                      <span>${rec.annotation ? 'Edit Notes' : 'Write Notes'}</span>
                    </button>
                  </div>
                </div>

                ${rec.annotation ? `
                  <div data-annotate-student="${stu.id}" data-annotate-date="${escapeHTML(occDate)}" role="button" tabindex="0"
                    class="rounded-2xl overflow-hidden border border-slate-200 dark:border-zinc-700 bg-[#FFFDF9] cursor-pointer">
                    <img src="${rec.annotation}" alt="Written lesson notes for ${escapeHTML(stu.name)}" class="w-full h-32 object-contain block" />
                  </div>
                ` : ''}

                <input type="text" data-note-student="${stu.id}" data-note-date="${escapeHTML(occDate)}" value="${escapeHTML(rec.note)}"
                  placeholder="Quick text tag..."
                  class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-iosDarkElevated/70 border border-slate-200/70 dark:border-zinc-800 text-xs text-slate-800 dark:text-zinc-200 placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-iosBlue" />
              </article>
            </div>
          `);
        }

        if (maxEndSoFar === null || slot.endMin > maxEndSoFar) {
          maxEndSoFar = slot.endMin;
        }
      });

      timelineHtml = `<div class="space-y-3">${items.join('')}</div>`;
    }

    let untimedHtml = '';
    if (untimedStudents.length > 0) {
      untimedHtml = `
        <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/70 dark:border-zinc-800 shadow-xs space-y-2.5">
          <div class="flex items-center justify-between">
            <h3 class="text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-400">
              Unscheduled / No Time Set (${untimedStudents.length})
            </h3>
            <span class="text-[11px] text-slate-400 dark:text-zinc-500">Tap Assign Time to place on timetable</span>
          </div>
          <div class="divide-y divide-slate-100 dark:divide-zinc-800">
            ${untimedStudents.map((stu) => `
              <div class="py-2.5 first:pt-1 last:pb-1 flex items-center justify-between gap-2">
                <div>
                  <div class="text-sm font-bold text-slate-900 dark:text-white">${escapeHTML(stu.name)}</div>
                  <div class="text-xs text-slate-500 dark:text-zinc-400">${escapeHTML(stu.subject)} • ${stu.scheduleMode === 'monthly_dates' ? 'Specific Dates' : escapeHTML(getFullDayName(stu.lessonDay))}</div>
                </div>
                <button type="button" data-edit-student="${stu.id}"
                  class="px-3 py-1.5 rounded-xl bg-iosBlue/15 text-iosBlue dark:text-blue-400 text-xs font-bold hover:bg-iosBlue/25 active:scale-95 transition">
                  Assign Time
                </button>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }

    container.innerHTML = headerHtml + timelineHtml + untimedHtml;
  }

  function renderToolsYearControls() {
    const ym = getYearMonth(state.selectedDate);
    const monthReadable = formatMonthReadable(ym);
    const monthExportLabel = document.getElementById('monthlyExportMonthLabel');
    const monthExportBtnText = document.getElementById('exportMonthBtnText');
    if (monthExportLabel) {
      monthExportLabel.textContent = `Report month: ${monthReadable} (${ym}) — includes attendance counts, monthly fee, paid date, and Paid/Unpaid status.`;
    }
    if (monthExportBtnText) {
      monthExportBtnText.textContent = `Export ${monthReadable} CSV`;
    }

    const yearSelect = document.getElementById('yearSwitchSelect');
    if (!yearSelect) return;

    const yearSet = new Set([state.activeYear, state.viewingYear]);
    state.archivedYears.forEach((a) => yearSet.add(Number(a.year)));
    const sortedYears = Array.from(yearSet).sort((a, b) => b - a);

    yearSelect.innerHTML = sortedYears.map((yr) => {
      const isCurrent = yr === state.activeYear;
      const label = isCurrent ? `${yr} (Current Active Year)` : `${yr} (Archived Year)`;
      return `<option value="${yr}" ${yr === state.viewingYear ? 'selected' : ''}>${label}</option>`;
    }).join('');

    const nextYear = Math.max(state.activeYear + 1, new Date().getFullYear());
    document.getElementById('startNewYearBtnLabel').textContent = `Backup ${state.activeYear} & Start Fresh ${nextYear}`;

    const archiveListEl = document.getElementById('archivedYearsList');
    if (state.archivedYears.length === 0) {
      archiveListEl.innerHTML = `<p class="text-[11px] text-slate-500 dark:text-zinc-400">No archived years yet. At year-end, tap above to archive & reset logs while keeping all students.</p>`;
    } else {
      archiveListEl.innerHTML = state.archivedYears
        .slice()
        .sort((a, b) => b.year - a.year)
        .map((a) => `
          <div class="flex items-center justify-between text-xs px-3 py-2 rounded-xl bg-white/80 dark:bg-iosDarkCard/80 border border-slate-200/70 dark:border-zinc-800">
            <div>
              <span class="font-bold text-slate-900 dark:text-white">${a.year} Archive</span>
              <span class="text-slate-500 dark:text-zinc-400"> • ${a.recordCount} entries</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button type="button" data-switch-year="${a.year}"
                class="px-2 py-1 rounded-lg bg-iosBlue/15 text-iosBlue font-bold">Open</button>
              <button type="button" data-purge-archive-year="${a.year}"
                class="px-2 py-1 rounded-lg bg-iosRed/15 text-iosRed font-bold">Purge</button>
            </div>
          </div>
        `).join('');
    }
  }

  function renderAll() {
    const totalsCache = computeTotalsCache();
    renderViewToggle();
    renderDateHeader();
    renderSubjectDropdown();
    renderReplacementQueue(totalsCache);
    if (state.viewMode === 'schedule') {
      renderScheduleView(totalsCache);
    } else if (state.viewMode === 'payment') {
      renderPaymentView(totalsCache);
    } else {
      renderStudentList(totalsCache);
    }
    renderToolsYearControls();
  }

  // =========================================================================
  // Student Modal Management (Custom Start/End Times & Custom Duration)
  // =========================================================================
  let draftMonthlySchedules = {};

  function createMonthSlot(count = 1) {
    const safeCount = Math.max(1, Number(count) || 1);
    return Array.from({ length: safeCount }, () => ({
      date: '',
      startTime: '',
      endTime: '',
      duration: '',
      time: ''
    }));
  }

  function ensureMonthSlotsArray(rawSlots) {
    if (!Array.isArray(rawSlots) || rawSlots.length === 0) {
      return createMonthSlot(1);
    }
    return rawSlots.map(normalizeMonthSlotItem);
  }

  function syncScheduleModeVisibility() {
    const modeSelect = document.getElementById('studentScheduleModeSelect');
    const monthlyBox = document.getElementById('monthlyDatesEditorBox');
    const recurringDayWrapper = document.getElementById('recurringDayFieldWrapper');
    const recurringTimingRow = document.getElementById('recurringTimingRow');
    const scopeBox = document.getElementById('recurringScopeBox');
    if (!modeSelect || !monthlyBox || !recurringDayWrapper) return;

    const isMonthlyDates = modeSelect.value === 'monthly_dates';
    monthlyBox.classList.toggle('hidden', !isMonthlyDates);
    recurringDayWrapper.classList.toggle('hidden', isMonthlyDates);
    if (recurringTimingRow) {
      recurringTimingRow.classList.toggle('hidden', isMonthlyDates);
    }

    const hasEditId = Boolean(document.getElementById('editStudentId').value);
    const hasInstanceDate = Boolean(document.getElementById('editInstanceDate').value);
    if (scopeBox) {
      scopeBox.classList.toggle('hidden', !(hasEditId && hasInstanceDate && !isMonthlyDates));
    }

    if (isMonthlyDates) {
      const monthInput = document.getElementById('monthlyScheduleMonthInput');
      if (!monthInput.value) {
        monthInput.value = getYearMonth(state.selectedDate);
      }
      if (!draftMonthlySchedules[monthInput.value]) {
        draftMonthlySchedules[monthInput.value] = createMonthSlot(1);
      }
      renderMonthlyDateInputsForMonth(monthInput.value);
    }
  }

  function renderMonthlyDateInputsForMonth(yearMonth) {
    const ym = yearMonth || getYearMonth(state.selectedDate);
    const titleEl = document.getElementById('monthlyDatesEditorTitle');
    const listContainer = document.getElementById('monthlyLessonDateInputs');
    const countDisplay = document.getElementById('monthlySlotCountDisplay');
    const removeBtn = document.getElementById('removeMonthlySlotBtn');

    const slots = ensureMonthSlotsArray(draftMonthlySchedules[ym]);
    draftMonthlySchedules[ym] = slots;

    if (titleEl) {
      titleEl.textContent = `Specific Lesson Dates & Times (${formatMonthReadable(ym)})`;
    }
    if (countDisplay) {
      countDisplay.textContent = String(slots.length);
    }
    if (removeBtn) {
      removeBtn.disabled = slots.length <= 1;
      removeBtn.classList.toggle('opacity-40', slots.length <= 1);
      removeBtn.classList.toggle('cursor-not-allowed', slots.length <= 1);
    }

    if (!listContainer) return;

    listContainer.innerHTML = slots.map((slot, idx) => `
      <div class="p-2.5 rounded-xl bg-white dark:bg-iosDarkCard border border-slate-200 dark:border-zinc-700 space-y-2">
        <div class="flex items-center gap-2">
          <span class="text-xs font-extrabold text-slate-400">#${idx + 1}</span>
          <input type="date" data-month-lesson-idx="${idx}" data-month-slot-field="date" value="${escapeHTML(slot.date || '')}"
            class="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-iosDarkElevated border border-slate-200 dark:border-zinc-700 text-xs font-semibold text-slate-900 dark:text-white" />
        </div>
        <div class="grid grid-cols-3 gap-1.5">
          <div>
            <label class="block text-[10px] font-bold uppercase text-slate-400 mb-0.5">Start</label>
            <input type="time" data-month-lesson-idx="${idx}" data-month-slot-field="startTime" value="${escapeHTML(slot.startTime || '')}"
              class="w-full px-2 py-1 rounded-lg bg-slate-100 dark:bg-iosDarkElevated border border-slate-200 dark:border-zinc-700 text-xs font-semibold text-slate-900 dark:text-white" />
          </div>
          <div>
            <label class="block text-[10px] font-bold uppercase text-slate-400 mb-0.5">End</label>
            <input type="time" data-month-lesson-idx="${idx}" data-month-slot-field="endTime" value="${escapeHTML(slot.endTime || '')}"
              class="w-full px-2 py-1 rounded-lg bg-slate-100 dark:bg-iosDarkElevated border border-slate-200 dark:border-zinc-700 text-xs font-semibold text-slate-900 dark:text-white" />
          </div>
          <div>
            <label class="block text-[10px] font-bold uppercase text-slate-400 mb-0.5">Duration</label>
            <input type="text" data-month-lesson-idx="${idx}" data-month-slot-field="duration" value="${escapeHTML(slot.duration || '')}"
              placeholder="e.g., 30m"
              class="w-full px-2 py-1 rounded-lg bg-slate-100 dark:bg-iosDarkElevated border border-slate-200 dark:border-zinc-700 text-xs font-semibold text-slate-900 dark:text-white" />
          </div>
        </div>
      </div>
    `).join('');
  }

  function captureCurrentMonthInputsToDraft() {
    const monthInput = document.getElementById('monthlyScheduleMonthInput');
    const ym = monthInput?.value || getYearMonth(state.selectedDate);
    const dateEls = Array.from(document.querySelectorAll('#monthlyLessonDateInputs [data-month-slot-field="date"]'));
    const slotCount = Math.max(1, dateEls.length);

    draftMonthlySchedules[ym] = Array.from({ length: slotCount }, (_, idx) => {
      const dateEl = document.querySelector(`#monthlyLessonDateInputs [data-month-lesson-idx="${idx}"][data-month-slot-field="date"]`);
      const startEl = document.querySelector(`#monthlyLessonDateInputs [data-month-lesson-idx="${idx}"][data-month-slot-field="startTime"]`);
      const endEl = document.querySelector(`#monthlyLessonDateInputs [data-month-lesson-idx="${idx}"][data-month-slot-field="endTime"]`);
      const durEl = document.querySelector(`#monthlyLessonDateInputs [data-month-lesson-idx="${idx}"][data-month-slot-field="duration"]`);

      const startTime = startEl ? String(startEl.value || '').trim() : '';
      let endTime = endEl ? String(endEl.value || '').trim() : '';
      const duration = durEl ? String(durEl.value || '').trim() : '';

      if (!endTime && startTime && duration) {
        const sMin = timeToMinutes(startTime);
        if (sMin !== null) {
          endTime = minutesToTime24(sMin + parseDurationMinutes(duration));
        }
      }

      return {
        date: dateEl ? String(dateEl.value || '').trim() : '',
        startTime,
        endTime,
        duration,
        time: startTime
      };
    });
  }

  function adjustMonthlySlotCount(delta) {
    captureCurrentMonthInputsToDraft();
    const monthInput = document.getElementById('monthlyScheduleMonthInput');
    const ym = monthInput?.value || getYearMonth(state.selectedDate);
    const currentSlots = ensureMonthSlotsArray(draftMonthlySchedules[ym]);

    if (delta > 0) {
      const lastSlot = currentSlots[currentSlots.length - 1] || {};
      currentSlots.push({
        date: '',
        startTime: lastSlot.startTime || '',
        endTime: lastSlot.endTime || '',
        duration: lastSlot.duration || '',
        time: lastSlot.startTime || ''
      });
    } else if (delta < 0 && currentSlots.length > 1) {
      currentSlots.pop();
    }

    draftMonthlySchedules[ym] = currentSlots;
    renderMonthlyDateInputsForMonth(ym);
  }

  function populateStudentGradeDropdown(currentGradeValue) {
    const select = document.getElementById('studentGradeSelect');
    const names = state.gradeFees
      .map((g) => String(g.name || '').trim())
      .filter(Boolean);

    const matched = state.gradeFees.find(
      (g) => String(g.name || '').trim().toLowerCase() === String(currentGradeValue || '').trim().toLowerCase()
    );

    let optionsHtml = `<option value="">-- Select Grade --</option>`;
    optionsHtml += names.map((n) => {
      const entry = getGradeFeeEntry(n);
      const feeHint = entry && entry.amount > 0 ? ` (${formatRM(entry.amount)}/mo)` : '';
      const isSel = matched && matched.name === n ? 'selected' : '';
      return `<option value="${escapeHTML(n)}" ${isSel}>${escapeHTML(n)}${feeHint}</option>`;
    }).join('');

    if (currentGradeValue && !matched) {
      optionsHtml += `<option value="__CUSTOM__" selected>Custom: ${escapeHTML(currentGradeValue)}</option>`;
    } else {
      optionsHtml += `<option value="__CUSTOM__">+ Type Custom Grade...</option>`;
    }

    select.innerHTML = optionsHtml;
  }

  function openStudentModal(studentId = null, instanceDateISO = '', presetSlot = null) {
    const modal = document.getElementById('studentModal');
    const title = document.getElementById('studentModalTitle');
    const deleteBtn = document.getElementById('deleteStudentBtn');
    const anchorDate = instanceDateISO || state.selectedDate;
    const activeYM = getYearMonth(anchorDate);

    if (studentId) {
      const stu = state.students.find((s) => s.id === studentId);
      if (!stu) return;
      const occ = instanceDateISO ? getOccurrenceOnDate(stu, instanceDateISO) : null;

      title.textContent = instanceDateISO ? `Edit Lesson (${formatShortDate(instanceDateISO)})` : 'Edit Student';
      document.getElementById('editStudentId').value = stu.id;
      document.getElementById('editInstanceDate').value = instanceDateISO || '';
      const dateLabelEl = document.getElementById('recurringScopeDateLabel');
      if (dateLabelEl && instanceDateISO) {
        dateLabelEl.textContent = `${formatShortDate(instanceDateISO)} (${getFullDayName(getShortWeekday(instanceDateISO))})`;
      }
      const followingRadio = document.getElementById('scopeFollowingEvents');
      if (followingRadio) followingRadio.checked = true;

      document.getElementById('studentNameInput').value = stu.name;
      document.getElementById('studentSubjectInput').value = occ?.subject || stu.subject;
      populateStudentGradeDropdown(stu.grade || '');
      document.getElementById('studentGradeInput').value = stu.grade || '';
      document.getElementById('studentMonthlyFeeInput').value = stu.monthlyFee !== '' && stu.monthlyFee !== undefined ? stu.monthlyFee : '';
      document.getElementById('studentLessonFeeInput').value = stu.lessonFee !== '' && stu.lessonFee !== undefined ? stu.lessonFee : '';

      draftMonthlySchedules = {};
      if (stu.monthlySchedules && typeof stu.monthlySchedules === 'object') {
        Object.keys(stu.monthlySchedules).forEach((ymKey) => {
          const rawArr = Array.isArray(stu.monthlySchedules[ymKey]) ? stu.monthlySchedules[ymKey] : [];
          draftMonthlySchedules[ymKey] = ensureMonthSlotsArray(rawArr);
        });
      }
      if (!draftMonthlySchedules[activeYM]) {
        draftMonthlySchedules[activeYM] = createMonthSlot(1);
      }

      document.getElementById('studentScheduleModeSelect').value = stu.scheduleMode === 'monthly_dates' ? 'monthly_dates' : 'recurring';
      document.getElementById('monthlyScheduleMonthInput').value = activeYM;
      document.getElementById('studentDaySelect').value = instanceDateISO ? getShortWeekday(instanceDateISO) : (stu.lessonDay || 'Sat');

      const startVal = occ?.time || stu.lessonTime || '';
      const durVal = occ?.duration || stu.lessonDuration || '';
      let endVal = occ?.endTime || stu.lessonEndTime || '';
      if (!endVal && startVal && durVal) {
        const sMin = timeToMinutes(startVal);
        if (sMin !== null) endVal = minutesToTime24(sMin + parseDurationMinutes(durVal));
      }

      document.getElementById('studentTimeInput').value = startVal;
      document.getElementById('studentEndTimeInput').value = endVal;
      document.getElementById('studentDurationInput').value = durVal;
      document.getElementById('studentNotesInput').value = occ?.notes ?? (stu.notes || '');
      deleteBtn.classList.remove('hidden');
    } else {
      title.textContent = 'Add Student';
      document.getElementById('editStudentId').value = '';
      document.getElementById('editInstanceDate').value = '';
      document.getElementById('studentForm').reset();
      populateStudentGradeDropdown('');
      document.getElementById('studentGradeInput').value = '';
      document.getElementById('studentMonthlyFeeInput').value = '';
      document.getElementById('studentLessonFeeInput').value = '';

      draftMonthlySchedules = {
        [activeYM]: createMonthSlot(1)
      };
      document.getElementById('studentScheduleModeSelect').value = 'recurring';
      document.getElementById('monthlyScheduleMonthInput').value = activeYM;
      document.getElementById('studentDaySelect').value = presetSlot?.day || getShortWeekday(state.selectedDate);
      document.getElementById('studentTimeInput').value = presetSlot?.time || '';
      document.getElementById('studentEndTimeInput').value = '';
      document.getElementById('studentDurationInput').value = '45m';
      deleteBtn.classList.add('hidden');
    }

    syncScheduleModeVisibility();
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }

  function handleStudentFormSubmit(e) {
    e.preventDefault();
    const id = document.getElementById('editStudentId').value;
    const instanceDate = document.getElementById('editInstanceDate').value;
    const name = document.getElementById('studentNameInput').value.trim();
    const subject = document.getElementById('studentSubjectInput').value.trim() || 'Lesson';
    const gradeSelectVal = document.getElementById('studentGradeSelect').value;
    const gradeTypedVal = document.getElementById('studentGradeInput').value.trim();
    const grade = gradeTypedVal || (gradeSelectVal && gradeSelectVal !== '__CUSTOM__' ? gradeSelectVal : '');

    const monthlyRaw = document.getElementById('studentMonthlyFeeInput').value.trim();
    const lessonRaw = document.getElementById('studentLessonFeeInput').value.trim();
    const matchedGradeFee = getGradeFeeEntry(grade);
    const monthlyFee = monthlyRaw === ''
      ? (matchedGradeFee && matchedGradeFee.amount > 0 ? Number(matchedGradeFee.amount) : '')
      : Math.max(0, parseFloat(monthlyRaw) || 0);
    const lessonFee = lessonRaw === '' ? '' : Math.max(0, parseFloat(lessonRaw) || 0);

    const scheduleMode = document.getElementById('studentScheduleModeSelect').value === 'monthly_dates' ? 'monthly_dates' : 'recurring';
    let monthlySchedules = {};
    if (scheduleMode === 'monthly_dates') {
      captureCurrentMonthInputsToDraft();
      Object.keys(draftMonthlySchedules).forEach((ymKey) => {
        const cleaned = (draftMonthlySchedules[ymKey] || []).map(normalizeMonthSlotItem);
        if (cleaned.some((s) => Boolean(s.date))) {
          monthlySchedules[ymKey] = cleaned;
        }
      });
    }

    const lessonDay = document.getElementById('studentDaySelect').value;
    const lessonTime = document.getElementById('studentTimeInput').value;
    let lessonEndTime = document.getElementById('studentEndTimeInput').value;
    let lessonDuration = document.getElementById('studentDurationInput').value.trim();

    if (!lessonEndTime && lessonTime && lessonDuration) {
      const sMin = timeToMinutes(lessonTime);
      if (sMin !== null) {
        lessonEndTime = minutesToTime24(sMin + parseDurationMinutes(lessonDuration));
      }
    } else if (!lessonDuration && lessonTime && lessonEndTime) {
      lessonDuration = formatCustomDurationLabel('', lessonTime, lessonEndTime);
    }

    const notes = document.getElementById('studentNotesInput').value.trim();

    if (!name) return;

    if (id) {
      const index = state.students.findIndex((s) => s.id === id);
      if (index !== -1) {
        const existingStu = state.students[index];
        const scope = document.querySelector('input[name="recurringEditScope"]:checked')?.value || 'following';

        if (scheduleMode === 'recurring' && instanceDate) {
          const anchorDt = parseDateISO(instanceDate);
          const targetDayIdx = WEEKDAY_ORDER.indexOf(lessonDay);
          const currentDayIdx = (anchorDt.getDay() + 6) % 7;
          const diffDays = targetDayIdx >= 0 ? (targetDayIdx - currentDayIdx) : 0;
          const movedDateISO = scope === 'this_event' ? shiftDateISO(instanceDate, diffDays) : '';

          existingStu.name = name;
          existingStu.grade = grade;
          existingStu.monthlyFee = monthlyFee;
          existingStu.lessonFee = lessonFee;
          existingStu.scheduleMode = 'recurring';
          existingStu.isRecurring = true;

          applyRecurringLessonChange(id, instanceDate, scope, {
            movedDate: movedDateISO,
            lessonDay,
            lessonTime,
            lessonEndTime,
            lessonDuration,
            subject,
            notes
          });
        } else {
          const yr = Number(state.viewingYear || new Date().getFullYear());
          const startAnchor = instanceDate || `${yr}-01-01`;
          const seriesList = [{
            id: generateId(),
            startDate: startAnchor,
            endDate: '',
            lessonDay,
            lessonTime,
            lessonEndTime,
            lessonDuration,
            subject,
            notes,
            exceptions: {}
          }];

          state.students[index] = {
            ...existingStu,
            name,
            subject,
            grade,
            monthlyFee,
            lessonFee,
            scheduleMode,
            isRecurring: scheduleMode !== 'monthly_dates',
            monthlySchedules,
            seriesList,
            lessonDay,
            lessonTime,
            lessonEndTime,
            lessonDuration,
            notes
          };
          showToast('Student updated');
        }
      }
    } else {
      const yr = Number(state.viewingYear || new Date().getFullYear());
      state.students.push({
        id: generateId(),
        name,
        subject,
        grade,
        monthlyFee,
        lessonFee,
        scheduleMode,
        isRecurring: scheduleMode !== 'monthly_dates',
        monthlySchedules,
        seriesList: [{
          id: generateId(),
          startDate: `${yr}-01-01`,
          endDate: '',
          lessonDay,
          lessonTime,
          lessonEndTime,
          lessonDuration,
          subject,
          notes,
          exceptions: {}
        }],
        lessonDay,
        lessonTime,
        lessonEndTime,
        lessonDuration,
        notes
      });
      showToast('Student added');
    }

    scheduleSave(true);
    closeModal('studentModal');
    renderAll();
  }

  function handleDeleteStudent() {
    const id = document.getElementById('editStudentId').value;
    const stu = state.students.find((s) => s.id === id);
    if (!stu) return;

    openConfirm(
      `Delete ${stu.name}?`,
      'This will remove the student and their attendance, fee payment, and replacement records for the active year.',
      () => {
        state.students = state.students.filter((s) => s.id !== id);
        delete state.records[id];
        delete state.replacements[id];
        delete state.payments[id];
        scheduleSave(true);
        closeConfirm();
        closeModal('studentModal');
        renderAll();
        showToast('Student deleted');
      },
      'Delete',
      true
    );
  }

  // =========================================================================
  // Replacement Modal & Apple Pencil / Touch Lesson Notes Pad
  // =========================================================================
  function openReplacementModal(studentId, preferredTargetDate = '') {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    const totals = getStudentTotals(studentId);
    const reps = getStudentReplacements(studentId);

    document.getElementById('replacementModalTitle').textContent = `${stu.name} • Replacement / Exception`;
    document.getElementById('replacementModalSubtitle').textContent = `${stu.subject} • ${totals.monthAttendedCount} logged this month${totals.monthlyFee > 0 ? ` • ${formatRM(totals.monthlyFee)}/mo` : ''}`;
    document.getElementById('replacementStudentId').value = studentId;

    const targetDate = preferredTargetDate || state.selectedDate;
    const candidateDatesSet = new Set([
      targetDate,
      state.selectedDate,
      ...totals.unbookedReplaceDates
    ].filter(Boolean));
    const candidateDates = Array.from(candidateDatesSet).sort((a, b) => b.localeCompare(a));

    document.getElementById('replacementPoolSummary').innerHTML = `
      <div class="font-bold text-amber-700 dark:text-iosOrange">Select which lesson date is being replaced and book the replacement session below.</div>
      <div class="text-slate-600 dark:text-zinc-300">
        <span class="font-bold text-iosOrange">${totals.scheduledCount}</span> scheduled
        <span class="mx-1.5 text-slate-400">•</span>
        <span class="font-bold text-iosGreen">${totals.completedReplacementCount}</span> present
        <span class="mx-1.5 text-slate-400">•</span>
        <span class="font-bold text-iosRed">${totals.absentReplacementCount}</span> absent
      </div>
    `;

    const missedSelect = document.getElementById('replacementMissedDateSelect');
    missedSelect.innerHTML = candidateDates.map((d) => {
      const isSel = d === targetDate ? 'selected' : '';
      return `<option value="${escapeHTML(d)}" ${isSel}>Replace lesson on ${escapeHTML(formatDateWithDay(d))} (${escapeHTML(d)})</option>`;
    }).join('');
    missedSelect.disabled = false;

    document.getElementById('replacementDateInput').value = shiftDateISO(targetDate, 1);
    document.getElementById('replacementTimeInput').value = stu.lessonTime || '16:00';
    document.getElementById('replacementEndTimeInput').value = stu.lessonEndTime || '';
    document.getElementById('replacementDurationInput').value = stu.lessonDuration || '45m';
    document.getElementById('replacementFeeInput').value = totals.lessonFee > 0 ? totals.lessonFee : '';
    const selectedTargetVal = missedSelect.value;
    document.getElementById('replacementNoteInput').value = selectedTargetVal ? `Replacement for ${formatShortDate(selectedTargetVal)}` : '';

    const listContainer = document.getElementById('studentReplacementsList');
    if (reps.length === 0) {
      listContainer.innerHTML = `<p class="text-xs text-slate-400 dark:text-zinc-500">No replacement classes booked yet for ${escapeHTML(stu.name)}.</p>`;
    } else {
      listContainer.innerHTML = `
        <h3 class="text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-400">Booked Replacement Classes & Notes</h3>
        <div class="space-y-2.5">
          ${reps.slice().reverse().map((r) => {
            const isPresent = r.status === 'completed';
            const isAbsent = r.status === 'absent';
            const statusBadge = isPresent
              ? `<span class="px-2 py-0.5 rounded-md bg-iosGreen/15 text-emerald-700 dark:text-iosGreen text-[11px] font-bold">Present</span>`
              : isAbsent
                ? `<span class="px-2 py-0.5 rounded-md bg-iosRed/15 text-iosRed text-[11px] font-bold">Absent</span>`
                : r.status === 'cancelled'
                  ? `<span class="px-2 py-0.5 rounded-md bg-slate-200 dark:bg-zinc-700 text-slate-600 dark:text-zinc-300 text-[11px] font-bold">Cancelled</span>`
                  : `<span class="px-2 py-0.5 rounded-md bg-iosOrange/15 text-amber-700 dark:text-iosOrange text-[11px] font-bold">Scheduled</span>`;

            const feePill = r.fee !== '' && r.fee !== undefined && Number(r.fee) > 0
              ? `<span class="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-iosGreen text-[11px] font-bold">${formatRM(r.fee)}</span>`
              : '';

            const repRange = formatLessonTimeRange(r.time, r.endTime, r.duration);
            const repDur = formatCustomDurationLabel(r.duration, r.time, r.endTime);

            return `
              <div class="p-3.5 rounded-2xl bg-slate-50 dark:bg-iosDarkElevated/70 border border-slate-200/70 dark:border-zinc-800 space-y-2.5">
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div class="space-y-0.5">
                    <div class="flex items-center flex-wrap gap-1.5">
                      <span class="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">${escapeHTML(formatShortDate(r.date))} • ${escapeHTML(repRange)}${repDur ? ` (${escapeHTML(repDur)})` : ''}</span>
                      ${feePill}
                      ${statusBadge}
                    </div>
                    ${r.missedDate ? `<div class="text-[11px] font-semibold text-amber-700 dark:text-iosOrange">Replaces class on: ${escapeHTML(formatDateWithDay(r.missedDate))}</div>` : ''}
                  </div>
                  <div class="flex items-center flex-wrap gap-1.5">
                    ${r.status !== 'cancelled' ? `
                      <button type="button" data-modal-rep-action="${isPresent ? 'reset' : 'present'}" data-rep-id="${r.id}"
                        class="px-2.5 py-1 rounded-lg text-xs font-bold ${isPresent ? 'bg-iosGreen text-white' : 'bg-slate-200 dark:bg-zinc-700 text-slate-700 dark:text-zinc-200'}">Present</button>
                      <button type="button" data-modal-rep-action="${isAbsent ? 'reset' : 'absent'}" data-rep-id="${r.id}"
                        class="px-2.5 py-1 rounded-lg text-xs font-bold ${isAbsent ? 'bg-iosRed text-white' : 'bg-slate-200 dark:bg-zinc-700 text-slate-700 dark:text-zinc-200'}">Absent</button>
                    ` : ''}
                    <button type="button" data-modal-rep-action="delete" data-rep-id="${r.id}"
                      class="px-2.5 py-1 rounded-lg bg-iosRed/15 text-iosRed text-xs font-bold">Remove</button>
                  </div>
                </div>

                <button type="button" data-annotate-replacement-student="${stu.id}" data-annotate-replacement-id="${r.id}"
                  class="w-full py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition ${r.annotation ? 'bg-iosPurple/15 text-iosPurple border border-iosPurple/30' : 'bg-iosBlue/10 text-iosBlue dark:text-blue-400 hover:bg-iosBlue/20'}">
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L6.832 19.82a4.5 4.5 0 01-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 011.13-1.897L16.863 4.487zm0 0L19.5 7.125" />
                  </svg>
                  <span>${r.annotation ? 'Edit Written Replacement Notes' : 'Write Replacement Notes (Pencil / Touch)'}</span>
                </button>

                ${r.annotation ? `
                  <div data-annotate-replacement-student="${stu.id}" data-annotate-replacement-id="${r.id}" role="button" tabindex="0"
                    class="rounded-xl overflow-hidden border border-slate-200 dark:border-zinc-700 bg-[#FFFDF9] cursor-pointer">
                    <img src="${r.annotation}" alt="Written replacement notes" class="w-full h-28 object-contain block" />
                  </div>
                ` : ''}

                <input type="text" data-modal-rep-note-id="${r.id}" value="${escapeHTML(r.note)}"
                  placeholder="Replacement lesson note..."
                  class="w-full px-3 py-1.5 rounded-xl bg-white dark:bg-iosDarkCard border border-slate-200 dark:border-zinc-700 text-xs text-slate-800 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-iosBlue" />
              </div>
            `;
          }).join('')}
        </div>
      `;
    }

    const modal = document.getElementById('replacementModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  function handleReplacementFormSubmit(e) {
    e.preventDefault();
    const studentId = document.getElementById('replacementStudentId').value;
    const missedDate = document.getElementById('replacementMissedDateSelect').value;
    const date = document.getElementById('replacementDateInput').value;
    const time = document.getElementById('replacementTimeInput').value;
    const endTime = document.getElementById('replacementEndTimeInput').value;
    const duration = document.getElementById('replacementDurationInput').value.trim();
    const feeRaw = document.getElementById('replacementFeeInput').value.trim();
    const fee = feeRaw === '' ? '' : Math.max(0, parseFloat(feeRaw) || 0);
    const note = document.getElementById('replacementNoteInput').value;

    scheduleReplacementClass(studentId, { missedDate, date, time, endTime, duration, fee, note });
    if (!document.getElementById('replacementModal').classList.contains('hidden')) {
      openReplacementModal(studentId, missedDate);
    }
  }

  function syncToolButtonsUI() {
    document.querySelectorAll('#penModeGroup [data-tool-mode]').forEach((el) => {
      el.classList.remove('bg-iosBlue', 'bg-iosOrange', 'text-white');
      el.classList.add('text-slate-600', 'dark:text-zinc-300');
    });

    if (annotationSession.mode === 'eraser') {
      const eraserBtn = document.querySelector('#penModeGroup [data-tool-mode="eraser"]');
      if (eraserBtn) {
        eraserBtn.classList.remove('text-slate-600', 'dark:text-zinc-300');
        eraserBtn.classList.add('bg-iosOrange', 'text-white');
      }
      document.querySelectorAll('#penColorGroup [data-pen-color]').forEach((el) => {
        el.classList.remove('ring-2', 'ring-offset-2', 'ring-iosBlue', 'dark:ring-offset-iosDarkElevated');
      });
    } else {
      const activePenBtn = Array.from(document.querySelectorAll('#penModeGroup [data-tool-mode="pen"]')).find((el) => {
        return parseFloat(el.getAttribute('data-pen-size')) === annotationSession.size
          && parseFloat(el.getAttribute('data-pen-alpha') || '1') === annotationSession.alpha;
      });
      if (activePenBtn) {
        activePenBtn.classList.remove('text-slate-600', 'dark:text-zinc-300');
        activePenBtn.classList.add('bg-iosBlue', 'text-white');
      }
      document.querySelectorAll('#penColorGroup [data-pen-color]').forEach((el) => {
        const isSelectedColor = el.getAttribute('data-pen-color') === annotationSession.color;
        el.classList.toggle('ring-2', isSelectedColor);
        el.classList.toggle('ring-offset-2', isSelectedColor);
        el.classList.toggle('ring-iosBlue', isSelectedColor);
        el.classList.toggle('dark:ring-offset-iosDarkElevated', isSelectedColor);
      });
    }
  }

  function openAnnotationModal(studentId, targetDateISO = '') {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    const dateISO = targetDateISO || state.selectedDate;
    const rec = getRecord(studentId, dateISO);
    annotationSession.targetType = 'lesson';
    annotationSession.studentId = studentId;
    annotationSession.dateISO = dateISO;
    annotationSession.replacementId = null;
    annotationSession.mode = 'pen';
    annotationSession.strokes = [];
    annotationSession.currentStroke = null;
    annotationSession.isDrawing = false;
    annotationSession.baseImage = null;

    syncToolButtonsUI();

    document.getElementById('annotationModalTitle').textContent = `${stu.name} • Lesson Notes`;
    document.getElementById('annotationModalSubtitle').textContent = `${formatReadableDate(dateISO)} • Pen & Eraser Ready`;

    const removeBtn = document.getElementById('removeSavedAnnotationBtn');
    removeBtn.classList.toggle('hidden', !rec.annotation);

    const modal = document.getElementById('annotationModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');

    requestAnimationFrame(() => {
      setupAnnotationCanvas(rec.annotation);
    });
  }

  function openReplacementAnnotationModal(studentId, replacementId) {
    const stu = state.students.find((s) => s.id === studentId);
    const rep = getReplacementById(studentId, replacementId);
    if (!stu || !rep) return;

    annotationSession.targetType = 'replacement';
    annotationSession.studentId = studentId;
    annotationSession.replacementId = replacementId;
    annotationSession.dateISO = rep.date;
    annotationSession.mode = 'pen';
    annotationSession.strokes = [];
    annotationSession.currentStroke = null;
    annotationSession.isDrawing = false;
    annotationSession.baseImage = null;

    syncToolButtonsUI();

    document.getElementById('annotationModalTitle').textContent = `${stu.name} • Replacement Notes`;
    document.getElementById('annotationModalSubtitle').textContent = `Replacement on ${formatShortDate(rep.date)} • ${formatLessonTimeRange(rep.time, rep.endTime, rep.duration)} • Pen & Eraser Ready`;

    const removeBtn = document.getElementById('removeSavedAnnotationBtn');
    removeBtn.classList.toggle('hidden', !rep.annotation);

    const modal = document.getElementById('annotationModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');

    requestAnimationFrame(() => {
      setupAnnotationCanvas(rep.annotation);
    });
  }

  function setupAnnotationCanvas(existingDataUrl) {
    const canvas = document.getElementById('annotationCanvas');
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));

    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(dpr, dpr);

    if (existingDataUrl) {
      const img = new Image();
      img.onload = function () {
        annotationSession.baseImage = img;
        redrawAnnotationCanvas();
      };
      img.src = existingDataUrl;
    } else {
      redrawAnnotationCanvas();
    }
  }

  function drawRuledPaperBackground(ctx, width, height) {
    ctx.fillStyle = '#FFFDF9';
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
    ctx.lineWidth = 1;
    const lineSpacing = 32;
    for (let y = lineSpacing; y < height; y += lineSpacing) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  }

  function redrawAnnotationCanvas() {
    const canvas = document.getElementById('annotationCanvas');
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext('2d');

    ctx.clearRect(0, 0, rect.width, rect.height);
    drawRuledPaperBackground(ctx, rect.width, rect.height);

    if (annotationSession.baseImage) {
      ctx.drawImage(annotationSession.baseImage, 0, 0, rect.width, rect.height);
    }

    const allStrokes = annotationSession.currentStroke
      ? [...annotationSession.strokes, annotationSession.currentStroke]
      : annotationSession.strokes;

    allStrokes.forEach((stroke) => {
      if (!stroke.points.length) return;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (stroke.mode === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.globalAlpha = 1;
        ctx.strokeStyle = 'rgba(0,0,0,1)';
        ctx.fillStyle = 'rgba(0,0,0,1)';
        ctx.lineWidth = stroke.size;
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = stroke.color;
        ctx.fillStyle = stroke.color;
        ctx.globalAlpha = stroke.alpha;
      }

      if (stroke.points.length === 1) {
        const pt = stroke.points[0];
        const radius = stroke.mode === 'eraser'
          ? stroke.size / 2
          : Math.max(1, (stroke.size * (pt.pressure || 0.5)) / 2);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
        ctx.fill();
      } else {
        for (let i = 1; i < stroke.points.length; i++) {
          const p0 = stroke.points[i - 1];
          const p1 = stroke.points[i];
          if (stroke.mode === 'eraser') {
            ctx.lineWidth = stroke.size;
          } else {
            const pressureFactor = p1.pressure && p1.pressure > 0 ? (0.55 + p1.pressure * 0.9) : 1;
            ctx.lineWidth = stroke.size * pressureFactor;
          }
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
      }
      ctx.restore();
    });
  }

  function getCanvasCoords(e) {
    const canvas = document.getElementById('annotationCanvas');
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      pressure: e.pointerType === 'pen' ? e.pressure : 0.5
    };
  }

  function handleCanvasPointerDown(e) {
    e.preventDefault();
    const canvas = document.getElementById('annotationCanvas');
    canvas.setPointerCapture(e.pointerId);
    annotationSession.isDrawing = true;
    annotationSession.currentStroke = {
      mode: annotationSession.mode,
      color: annotationSession.color,
      size: annotationSession.mode === 'eraser' ? annotationSession.eraserSize : annotationSession.size,
      alpha: annotationSession.mode === 'eraser' ? 1 : annotationSession.alpha,
      points: [getCanvasCoords(e)]
    };
    redrawAnnotationCanvas();
  }

  function handleCanvasPointerMove(e) {
    if (!annotationSession.isDrawing || !annotationSession.currentStroke) return;
    e.preventDefault();
    annotationSession.currentStroke.points.push(getCanvasCoords(e));
    redrawAnnotationCanvas();
  }

  function handleCanvasPointerUp(e) {
    if (!annotationSession.isDrawing) return;
    e.preventDefault();
    if (annotationSession.currentStroke) {
      annotationSession.strokes.push(annotationSession.currentStroke);
      annotationSession.currentStroke = null;
    }
    annotationSession.isDrawing = false;
    redrawAnnotationCanvas();
  }

  function saveCurrentAnnotation() {
    if (!annotationSession.studentId) return;
    const canvas = document.getElementById('annotationCanvas');
    const hasContent = annotationSession.strokes.length > 0 || Boolean(annotationSession.baseImage);
    const dataUrl = hasContent ? canvas.toDataURL('image/webp', 0.82) : '';

    if (annotationSession.targetType === 'replacement' && annotationSession.replacementId) {
      setReplacementAnnotation(annotationSession.studentId, annotationSession.replacementId, dataUrl);
      if (!document.getElementById('replacementModal').classList.contains('hidden')) {
        openReplacementModal(annotationSession.studentId, '');
      }
    } else if (annotationSession.dateISO) {
      setLessonAnnotation(annotationSession.studentId, annotationSession.dateISO, dataUrl);
    }

    closeModal('annotationModal');
    showToast('Lesson notes saved to database');
  }

  function deleteCurrentAnnotation() {
    if (!annotationSession.studentId) return;
    if (annotationSession.targetType === 'replacement' && annotationSession.replacementId) {
      setReplacementAnnotation(annotationSession.studentId, annotationSession.replacementId, '');
      if (!document.getElementById('replacementModal').classList.contains('hidden')) {
        openReplacementModal(annotationSession.studentId, '');
      }
    } else if (annotationSession.dateISO) {
      setLessonAnnotation(annotationSession.studentId, annotationSession.dateISO, '');
    }
    closeModal('annotationModal');
    showToast('Written lesson notes deleted');
  }

  // =========================================================================
  // Export & Import
  // =========================================================================
  function exportMonthlyAttendanceAndFeesCSV() {
    const ym = getYearMonth(state.selectedDate);
    const rows = [
      [
        'Month',
        'Student Name',
        'Subject',
        'Grade/Level',
        'Schedule Mode',
        'Scheduled Dates in Month',
        'Lesson Time Range',
        'Monthly Fee (RM)',
        'Fee Status',
        'Paid Date',
        'Month Present',
        'Month Absent',
        'Month Logged',
        'Month Rep. Completed',
        'Month Rep. Scheduled',
        'Absent Dates',
        'Booked Replacement Dates',
        'Attended Dates'
      ]
    ];

    state.students.forEach((stu) => {
      const m = getStudentMonthBreakdown(stu.id, ym);
      const isDateBased = stu.scheduleMode === 'monthly_dates';
      const bookedRepDates = isDateBased
        ? []
        : getStudentReplacements(stu.id)
            .filter((r) => r.status === 'scheduled' && (r.date || '').startsWith(ym + '-'))
            .map((r) => r.date);
      rows.push([
        ym,
        stu.name,
        stu.subject,
        stu.grade || '',
        isDateBased ? 'Specific Dates' : 'Recurring Weekly',
        getMonthlyScheduledSlots(stu, ym)
          .filter((s) => s.date)
          .map((s) => {
            const rng = formatLessonTimeRange(s.time || stu.lessonTime, s.endTime || stu.lessonEndTime, s.duration || stu.lessonDuration);
            return rng ? `${s.date} (${rng})` : s.date;
          })
          .join('; '),
        formatLessonTimeRange(stu.lessonTime, stu.lessonEndTime, stu.lessonDuration) || '',
        m.monthlyFee > 0 ? m.monthlyFee : 0,
        m.paid ? 'Paid' : 'Unpaid',
        m.paidDate || '',
        m.monthPresent,
        m.monthAbsent,
        m.monthAttendedCount,
        m.monthRepsCompleted,
        m.monthRepsScheduled,
        m.monthAbsentDates.join('; '),
        bookedRepDates.join('; '),
        m.monthAttendedDates.join('; ')
      ]);
    });

    const csvString = rows.map((row) =>
      row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')
    ).join('\n');

    triggerDownload(`monthly_attendance_fees_${ym}.csv`, csvString, 'text/csv;charset=utf-8;');
    showToast(`Exported ${formatMonthReadable(ym)} attendance & fees CSV`);
  }

  function copyMonthlySummaryText() {
    const ym = getYearMonth(state.selectedDate);
    const lines = [
      `📊 *${state.appTitle} — ${formatMonthReadable(ym)}*`,
      ''
    ];

    state.students.forEach((stu) => {
      const m = getStudentMonthBreakdown(stu.id, ym);
      const feeStr = m.monthlyFee > 0 ? formatRM(m.monthlyFee) : 'RM 0';
      const paidStr = m.paid ? `✅ Paid (${feeStr}${m.paidDate ? ` on ${m.paidDate}` : ''})` : `❌ Unpaid (${feeStr})`;
      lines.push(`• *${stu.name}* (${stu.subject}${stu.grade ? `, ${stu.grade}` : ''}): ${paidStr} | ${m.monthAttendedCount} logged (Present: ${m.monthPresent}, Absent: ${m.monthAbsent})`);
    });

    const textToCopy = lines.join('\n');
    const textArea = document.createElement('textarea');
    textArea.value = textToCopy;
    textArea.style.position = 'fixed';
    textArea.style.left = '-9999px';
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();

    try {
      document.execCommand('copy');
      showToast(`${formatMonthReadable(ym)} summary copied!`);
    } catch (err) {
      showToast('Could not copy summary');
    }
    document.body.removeChild(textArea);
  }

  function copyWhatsAppSummary() {
    const filtered = getFilteredStudents();
    const dateHeader = formatReadableDate(state.selectedDate);
    const ym = getYearMonth(state.selectedDate);
    const lines = [
      `📋 *${state.appTitle} (${dateHeader})*`,
      `_Month: ${formatMonthReadable(ym)}_`,
      ''
    ];

    if (filtered.length === 0) {
      lines.push('No students in current filter.');
    } else {
      filtered.forEach((stu) => {
        const rec = getRecord(stu.id, state.selectedDate);
        const totals = getStudentTotals(stu.id);
        const icon = rec.status === 'present' ? '✅' : rec.status === 'absent' ? '❌' : rec.status === 'replacement' ? '🔄' : '⬜';
        const statusLabel = rec.status === 'replacement' ? 'Replace' : (rec.status.charAt(0).toUpperCase() + rec.status.slice(1));
        const occ = getOccurrenceOnDate(stu, state.selectedDate);
        const rangeStr = formatLessonTimeRange(
          occ?.time || stu.lessonTime,
          occ?.endTime || stu.lessonEndTime,
          occ?.duration || stu.lessonDuration
        );
        const timePart = rangeStr ? ` @ ${rangeStr}` : '';
        const feePart = ` [${totals.monthPaid ? `PAID${totals.monthPaidDate ? ` ${totals.monthPaidDate}` : ''}` : 'UNPAID'}${totals.monthlyFee > 0 ? ` ${formatRM(totals.monthlyFee)}` : ''}]`;
        const notePart = rec.note ? ` — _${rec.note}_` : '';
        const sketchPart = rec.annotation ? ' ✍️[Written Notes]' : '';
        lines.push(`${icon} *${stu.name}*${timePart}${feePart} (${stu.subject}${stu.grade ? ` - ${stu.grade}` : ''}): ${statusLabel}${notePart}${sketchPart}`);
        lines.push(`   ${formatMonthReadable(ym)}: ${totals.monthAttendedCount} logged${stu.scheduleMode === 'monthly_dates' ? '' : ` | Rep. Booked: ${totals.scheduledCount}`}`);
      });
    }

    const textToCopy = lines.join('\n');
    const textArea = document.createElement('textarea');
    textArea.value = textToCopy;
    textArea.style.position = 'fixed';
    textArea.style.left = '-9999px';
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();

    try {
      document.execCommand('copy');
      showToast('WhatsApp summary copied!');
    } catch (err) {
      showToast('Could not copy summary');
    }
    document.body.removeChild(textArea);
  }

  function triggerDownload(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function exportCSV() {
    const rows = [
      ['Year', 'Date', 'Student Name', 'Subject', 'Grade/Level', 'Monthly Fee (RM)', 'Month Paid Status', 'Paid Date', 'Schedule Mode', 'Lesson Time Range', 'Duration', 'Status', 'Text Tag', 'Has Written Notes', 'Month Logged', 'Scheduled Replacements', 'Completed Replacements']
    ];

    state.students.forEach((stu) => {
      const totals = getStudentTotals(stu.id);
      const studentRecords = state.records[stu.id] || {};
      const dates = Object.keys(studentRecords).sort();
      const rangeStr = formatLessonTimeRange(stu.lessonTime, stu.lessonEndTime, stu.lessonDuration) || '';
      const modeLabel = stu.scheduleMode === 'monthly_dates' ? 'Specific Dates' : 'Recurring Weekly';

      if (dates.length === 0) {
        rows.push([
          state.viewingYear,
          '',
          stu.name,
          stu.subject,
          stu.grade || '',
          totals.monthlyFee || '',
          totals.monthPaid ? 'Paid' : 'Unpaid',
          totals.monthPaidDate || '',
          modeLabel,
          rangeStr,
          stu.lessonDuration || '',
          'Unmarked',
          '',
          'No',
          totals.monthAttendedCount,
          totals.scheduledCount,
          totals.completedReplacementCount
        ]);
      } else {
        dates.forEach((dateISO) => {
          const rec = studentRecords[dateISO];
          const pInfo = getPaymentStatus(stu.id, getYearMonth(dateISO));
          const occ = getOccurrenceOnDate(stu, dateISO);
          const occRange = formatLessonTimeRange(
            occ?.time || stu.lessonTime,
            occ?.endTime || stu.lessonEndTime,
            occ?.duration || stu.lessonDuration
          ) || rangeStr;
          rows.push([
            state.viewingYear,
            dateISO,
            stu.name,
            stu.subject,
            stu.grade || '',
            totals.monthlyFee || '',
            pInfo.paid ? 'Paid' : 'Unpaid',
            pInfo.paidDate || '',
            modeLabel,
            occRange,
            occ?.duration || stu.lessonDuration || '',
            rec.status,
            rec.note || '',
            rec.annotation ? 'Yes' : 'No',
            totals.monthAttendedCount,
            totals.scheduledCount,
            totals.completedReplacementCount
          ]);
        });
      }
    });

    const csvString = rows.map((row) =>
      row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')
    ).join('\n');

    triggerDownload(`attendance_${state.viewingYear}_${getTodayISO()}.csv`, csvString, 'text/csv;charset=utf-8;');
    showToast(`CSV (${state.viewingYear}) downloaded`);
  }

  function exportJSON() {
    const backup = {
      app: 'StudentAttendanceTracker',
      version: 11,
      activeYear: state.activeYear,
      viewingYear: state.viewingYear,
      appTitle: state.appTitle,
      gradeFees: state.gradeFees,
      exportedAt: new Date().toISOString(),
      students: state.students,
      records: state.records,
      replacements: state.replacements,
      payments: state.payments
    };
    triggerDownload(`attendance_backup_${state.viewingYear}_${getTodayISO()}.json`, JSON.stringify(backup, null, 2), 'application/json');
    showToast('JSON backup exported');
  }

  function handleImportJSON(e) {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function (event) {
      try {
        const parsed = JSON.parse(event.target.result);
        if (!Array.isArray(parsed.students) || typeof parsed.records !== 'object') {
          throw new Error('Invalid backup format');
        }
        const importYear = Number(parsed.viewingYear || parsed.archivedYear || parsed.activeYear || state.viewingYear);
        openConfirm(
          `Restore ${importYear} Backup?`,
          `Replace current roster (${state.students.length} students) and ${importYear} records with backup (${parsed.students.length} students)?`,
          async () => {
            if (parsed.appTitle) {
              applyAppTitle(parsed.appTitle);
            }
            if (Array.isArray(parsed.gradeFees)) {
              state.gradeFees = normalizeGradeFees(parsed.gradeFees);
            }
            state.students = normalizeStudents(parsed.students);
            state.viewingYear = importYear;
            state.records = parsed.records;
            state.replacements = normalizeReplacements(parsed.replacements);
            state.payments = normalizePayments(parsed.payments);
            state.rosterMonth = `${importYear}-${getYearMonth(state.selectedDate).slice(5, 7)}`;
            await persistAllToDB();
            closeConfirm();
            closeModal('toolsModal');
            renderAll();
            showToast('Backup restored to IndexedDB');
          },
          'Restore',
          false
        );
      } catch (err) {
        showToast('Invalid JSON backup file');
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  }

  // =========================================================================
  // Event Listeners
  // =========================================================================
  function bindEvents() {
    const titleDisplayBtn = document.getElementById('appTitleDisplayBtn');
    const titleInput = document.getElementById('appTitleInput');

    titleDisplayBtn.addEventListener('click', startEditingAppTitle);
    titleInput.addEventListener('blur', () => finishEditingAppTitle(true));
    titleInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        finishEditingAppTitle(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finishEditingAppTitle(false);
      }
    });

    document.getElementById('themeToggleBtn').addEventListener('click', toggleTheme);

    document.getElementById('viewRosterBtn').addEventListener('click', () => setViewMode('roster'));
    document.getElementById('viewScheduleBtn').addEventListener('click', () => setViewMode('schedule'));
    document.getElementById('viewPaymentBtn').addEventListener('click', () => setViewMode('payment'));

    // Roster month slider controls
    document.getElementById('rosterMonthRangeSlider').addEventListener('input', (e) => {
      setRosterMonthIndex(e.target.value);
    });
    document.getElementById('rosterPrevMonthBtn').addEventListener('click', () => stepRosterMonth(-1));
    document.getElementById('rosterNextMonthBtn').addEventListener('click', () => stepRosterMonth(1));
    document.getElementById('rosterAllMonthsBtn').addEventListener('click', () => {
      state.rosterAllMonths = !state.rosterAllMonths;
      syncRosterMonthSliderUI();
      renderStudentList(computeTotalsCache());
    });

    // Auto-calculate end time from start time + custom duration if end time is blank
    const syncEndTimeFromDuration = (startEl, endEl, durEl) => {
      const sMin = timeToMinutes(startEl.value);
      const durText = (durEl.value || '').trim();
      if (sMin !== null && durText && !endEl.value) {
        endEl.value = minutesToTime24(sMin + parseDurationMinutes(durText));
      }
    };
    const stuStartEl = document.getElementById('studentTimeInput');
    const stuEndEl = document.getElementById('studentEndTimeInput');
    const stuDurEl = document.getElementById('studentDurationInput');
    stuStartEl.addEventListener('change', () => syncEndTimeFromDuration(stuStartEl, stuEndEl, stuDurEl));
    stuDurEl.addEventListener('change', () => syncEndTimeFromDuration(stuStartEl, stuEndEl, stuDurEl));

    document.getElementById('studentScheduleModeSelect').addEventListener('change', syncScheduleModeVisibility);

    document.getElementById('monthlyScheduleMonthInput').addEventListener('change', (e) => {
      const nextYM = e.target.value || getYearMonth(state.selectedDate);
      if (!draftMonthlySchedules[nextYM]) {
        draftMonthlySchedules[nextYM] = createMonthSlot(1);
      }
      renderMonthlyDateInputsForMonth(nextYM);
    });

    document.getElementById('addMonthlySlotBtn').addEventListener('click', () => adjustMonthlySlotCount(1));
    document.getElementById('removeMonthlySlotBtn').addEventListener('click', () => adjustMonthlySlotCount(-1));

    const monthlyDatesContainer = document.getElementById('monthlyLessonDateInputs');
    monthlyDatesContainer.addEventListener('change', (e) => {
      if (e.target.closest('[data-month-lesson-idx]')) {
        captureCurrentMonthInputsToDraft();
      }
    });
    monthlyDatesContainer.addEventListener('input', (e) => {
      if (e.target.closest('[data-month-lesson-idx]')) {
        captureCurrentMonthInputsToDraft();
      }
    });

    document.getElementById('studentGradeSelect').addEventListener('change', (e) => {
      const val = e.target.value;
      const gradeInput = document.getElementById('studentGradeInput');
      const monthlyInput = document.getElementById('studentMonthlyFeeInput');
      if (val === '__CUSTOM__') {
        gradeInput.focus();
      } else if (val) {
        gradeInput.value = val;
        const entry = getGradeFeeEntry(val);
        if (entry && entry.amount > 0) {
          monthlyInput.value = entry.amount;
        }
      }
    });

    const paymentContainer = document.getElementById('paymentViewContainer');
    paymentContainer.addEventListener('click', (e) => {
      if (e.target.closest('#addGradeFeeBtn')) {
        addGradeFeeRow('', 0);
        return;
      }
      const applyBtn = e.target.closest('[data-apply-grade-id]');
      if (applyBtn) {
        applyGradeFeeToMatchingStudents(applyBtn.getAttribute('data-apply-grade-id'));
        return;
      }
      const delGradeBtn = e.target.closest('[data-delete-grade-id]');
      if (delGradeBtn) {
        removeGradeFeeRow(delGradeBtn.getAttribute('data-delete-grade-id'));
        return;
      }
      const paidBtn = e.target.closest('[data-toggle-paid-student]');
      if (paidBtn) {
        togglePaymentStatus(
          paidBtn.getAttribute('data-toggle-paid-student'),
          paidBtn.getAttribute('data-year-month')
        );
        return;
      }
      const quickAct = e.target.closest('[data-quick-action="export-month-csv"]');
      if (quickAct) {
        exportMonthlyAttendanceAndFeesCSV();
      }
    });

    paymentContainer.addEventListener('input', (e) => {
      const gradeEl = e.target.closest('[data-grade-id]');
      if (gradeEl) {
        updateGradeFeeRow(
          gradeEl.getAttribute('data-grade-id'),
          gradeEl.getAttribute('data-grade-field'),
          gradeEl.value
        );
      }
    });

    paymentContainer.addEventListener('change', (e) => {
      const paidDateEl = e.target.closest('[data-paid-date-student]');
      if (paidDateEl) {
        setStudentPaymentPaidDate(
          paidDateEl.getAttribute('data-paid-date-student'),
          paidDateEl.getAttribute('data-year-month'),
          paidDateEl.value
        );
      }
    });

    paymentContainer.addEventListener('focusout', (e) => {
      if (e.target.closest('[data-grade-id]')) {
        scheduleSave(true);
        renderAll();
      }
    });

    document.getElementById('prevDayBtn').addEventListener('click', () => {
      state.selectedDate = shiftDateISO(state.selectedDate, -1);
      state.rosterMonth = getYearMonth(state.selectedDate);
      renderAll();
    });

    document.getElementById('nextDayBtn').addEventListener('click', () => {
      state.selectedDate = shiftDateISO(state.selectedDate, 1);
      state.rosterMonth = getYearMonth(state.selectedDate);
      renderAll();
    });

    document.getElementById('todayBtn').addEventListener('click', () => {
      state.selectedDate = getTodayISO();
      state.rosterMonth = getYearMonth(state.selectedDate);
      renderAll();
    });

    document.getElementById('datePickerInput').addEventListener('change', (e) => {
      if (e.target.value) {
        state.selectedDate = e.target.value;
        state.rosterMonth = getYearMonth(state.selectedDate);
        renderAll();
      }
    });

    document.getElementById('searchInput').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderStudentList(computeTotalsCache());
    });

    document.getElementById('subjectFilterSelect').addEventListener('change', (e) => {
      state.selectedSubjectFilter = e.target.value;
      renderStudentList(computeTotalsCache());
    });

    document.getElementById('replacementQueueSection').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open-replacement]');
      if (!btn) return;
      openReplacementModal(btn.getAttribute('data-open-replacement'));
    });

    document.getElementById('exportMonthlyAttendanceFeesBtn').addEventListener('click', exportMonthlyAttendanceAndFeesCSV);
    document.getElementById('copyMonthlyFeesSummaryBtn').addEventListener('click', copyMonthlySummaryText);

    const triggerRolloverDialog = () => {
      const oldYear = state.activeYear;
      const nextYear = Math.max(oldYear + 1, new Date().getFullYear());
      openConfirm(
        `Archive ${oldYear} & Start ${nextYear}?`,
        `This will download a full JSON backup of ${oldYear}, keep all ${state.students.length} students (with their series, exceptions, grades & fees), and reset attendance, fees & replacements for ${nextYear}.`,
        () => performAnnualRollover(nextYear),
        `Backup & Start ${nextYear}`,
        false
      );
    };

    document.getElementById('bannerRolloverBtn').addEventListener('click', triggerRolloverDialog);
    document.getElementById('startNewYearBtn').addEventListener('click', triggerRolloverDialog);

    document.getElementById('yearSwitchSelect').addEventListener('change', (e) => {
      switchViewingYear(e.target.value);
    });

    document.getElementById('archivedYearsList').addEventListener('click', (e) => {
      const switchBtn = e.target.closest('[data-switch-year]');
      if (switchBtn) {
        switchViewingYear(switchBtn.getAttribute('data-switch-year'));
        closeModal('toolsModal');
        return;
      }
      const purgeBtn = e.target.closest('[data-purge-archive-year]');
      if (purgeBtn) {
        const yr = Number(purgeBtn.getAttribute('data-purge-archive-year'));
        openConfirm(
          `Purge ${yr} Archive from Device?`,
          `Remove stored ${yr} attendance and written notes from IndexedDB to free device space? (Make sure you saved the JSON backup first.)`,
          async () => {
            await idbDeleteYear(yr);
            state.archivedYears = state.archivedYears.filter((a) => Number(a.year) !== yr);
            if (state.viewingYear === yr) {
              await switchViewingYear(state.activeYear);
            } else {
              await persistAllToDB();
              renderToolsYearControls();
            }
            closeConfirm();
            showToast(`${yr} archive purged`);
          },
          'Purge Archive',
          true
        );
      }
    });

    const listContainer = document.getElementById('studentListContainer');

    listContainer.addEventListener('click', (e) => {
      const paidBtn = e.target.closest('[data-toggle-paid-student]');
      if (paidBtn) {
        togglePaymentStatus(
          paidBtn.getAttribute('data-toggle-paid-student'),
          paidBtn.getAttribute('data-year-month')
        );
        return;
      }

      const statusBtn = e.target.closest('[data-status]');
      if (statusBtn) {
        const studentId = statusBtn.getAttribute('data-student-id');
        const lessonDate = statusBtn.getAttribute('data-lesson-date') || state.selectedDate;
        const newStatus = statusBtn.getAttribute('data-status');
        setAttendanceStatus(studentId, lessonDate, newStatus);
        return;
      }

      const repBtn = e.target.closest('[data-open-replacement]');
      if (repBtn) {
        openReplacementModal(
          repBtn.getAttribute('data-open-replacement'),
          repBtn.getAttribute('data-missed-date') || ''
        );
        return;
      }

      const editBtn = e.target.closest('[data-edit-student]');
      if (editBtn) {
        openStudentModal(
          editBtn.getAttribute('data-edit-student'),
          editBtn.getAttribute('data-edit-date') || ''
        );
        return;
      }

      const annotateBtn = e.target.closest('[data-annotate-student]');
      if (annotateBtn) {
        openAnnotationModal(
          annotateBtn.getAttribute('data-annotate-student'),
          annotateBtn.getAttribute('data-annotate-date') || ''
        );
        return;
      }

      const resetBtn = e.target.closest('#resetFiltersBtn');
      if (resetBtn) {
        state.selectedSubjectFilter = 'ALL';
        state.searchQuery = '';
        state.rosterAllMonths = false;
        document.getElementById('searchInput').value = '';
        renderAll();
      }
    });

    listContainer.addEventListener('input', (e) => {
      const noteInput = e.target.closest('[data-note-student]');
      if (noteInput) {
        const studentId = noteInput.getAttribute('data-note-student');
        const lessonDate = noteInput.getAttribute('data-note-date') || state.selectedDate;
        setLessonNote(studentId, lessonDate, noteInput.value);
      }
    });

    listContainer.addEventListener('focusout', (e) => {
      if (e.target.closest('[data-note-student]')) {
        scheduleSave(true);
      }
    });

    const scheduleContainer = document.getElementById('scheduleViewContainer');

    scheduleContainer.addEventListener('click', (e) => {
      const scopeBtn = e.target.closest('[data-schedule-scope]');
      if (scopeBtn) {
        state.scheduleScope = scopeBtn.getAttribute('data-schedule-scope');
        renderScheduleView(computeTotalsCache());
        return;
      }

      const bookSlotBtn = e.target.closest('[data-book-slot-time]');
      if (bookSlotBtn) {
        const day = bookSlotBtn.getAttribute('data-book-slot-day') || getShortWeekday(state.selectedDate);
        const time = bookSlotBtn.getAttribute('data-book-slot-time') || '';
        openStudentModal(null, '', { day, time });
        return;
      }

      const repActionBtn = e.target.closest('[data-rep-action]');
      if (repActionBtn) {
        const action = repActionBtn.getAttribute('data-rep-action');
        const stuId = repActionBtn.getAttribute('data-rep-student');
        const repId = repActionBtn.getAttribute('data-rep-id');
        if (action === 'present') updateReplacementStatus(stuId, repId, 'completed');
        else if (action === 'absent') updateReplacementStatus(stuId, repId, 'absent');
        else if (action === 'reset') updateReplacementStatus(stuId, repId, 'scheduled');
        return;
      }

      const repAnnotateBtn = e.target.closest('[data-annotate-replacement-student]');
      if (repAnnotateBtn) {
        openReplacementAnnotationModal(
          repAnnotateBtn.getAttribute('data-annotate-replacement-student'),
          repAnnotateBtn.getAttribute('data-annotate-replacement-id')
        );
        return;
      }

      const openRepBtn = e.target.closest('[data-open-replacement]');
      if (openRepBtn) {
        openReplacementModal(
          openRepBtn.getAttribute('data-open-replacement'),
          openRepBtn.getAttribute('data-missed-date') || ''
        );
        return;
      }

      const statusBtn = e.target.closest('[data-status]');
      if (statusBtn) {
        const studentId = statusBtn.getAttribute('data-student-id');
        const lessonDate = statusBtn.getAttribute('data-lesson-date') || state.selectedDate;
        const newStatus = statusBtn.getAttribute('data-status');
        setAttendanceStatus(studentId, lessonDate, newStatus);
        return;
      }

      const editBtn = e.target.closest('[data-edit-student]');
      if (editBtn) {
        openStudentModal(
          editBtn.getAttribute('data-edit-student'),
          editBtn.getAttribute('data-edit-date') || ''
        );
        return;
      }

      const annotateBtn = e.target.closest('[data-annotate-student]');
      if (annotateBtn) {
        openAnnotationModal(
          annotateBtn.getAttribute('data-annotate-student'),
          annotateBtn.getAttribute('data-annotate-date') || ''
        );
        return;
      }
    });

    scheduleContainer.addEventListener('input', (e) => {
      const noteInput = e.target.closest('[data-note-student]');
      if (noteInput) {
        const studentId = noteInput.getAttribute('data-note-student');
        const lessonDate = noteInput.getAttribute('data-note-date') || state.selectedDate;
        setLessonNote(studentId, lessonDate, noteInput.value);
        return;
      }

      const repNoteInput = e.target.closest('[data-rep-note-student]');
      if (repNoteInput) {
        updateReplacementNote(
          repNoteInput.getAttribute('data-rep-note-student'),
          repNoteInput.getAttribute('data-rep-note-id'),
          repNoteInput.value
        );
      }
    });

    scheduleContainer.addEventListener('focusout', (e) => {
      if (e.target.closest('[data-note-student]') || e.target.closest('[data-rep-note-student]')) {
        scheduleSave(true);
      }
    });

    document.getElementById('replacementMissedDateSelect').addEventListener('change', (e) => {
      const d = e.target.value;
      const noteField = document.getElementById('replacementNoteInput');
      if (d && (!noteField.value.trim() || noteField.value.startsWith('Replacement for ') || noteField.value.startsWith('Makeup for '))) {
        noteField.value = `Replacement for ${formatShortDate(d)}`;
      }
    });

    document.getElementById('replacementForm').addEventListener('submit', handleReplacementFormSubmit);

    const repListContainer = document.getElementById('studentReplacementsList');
    repListContainer.addEventListener('click', (e) => {
      const repAnnotateBtn = e.target.closest('[data-annotate-replacement-student]');
      if (repAnnotateBtn) {
        openReplacementAnnotationModal(
          repAnnotateBtn.getAttribute('data-annotate-replacement-student'),
          repAnnotateBtn.getAttribute('data-annotate-replacement-id')
        );
        return;
      }

      const btn = e.target.closest('[data-modal-rep-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-modal-rep-action');
      const repId = btn.getAttribute('data-rep-id');
      const stuId = document.getElementById('replacementStudentId').value;

      if (action === 'present') updateReplacementStatus(stuId, repId, 'completed');
      else if (action === 'absent') updateReplacementStatus(stuId, repId, 'absent');
      else if (action === 'reset') updateReplacementStatus(stuId, repId, 'scheduled');
      else if (action === 'delete') removeReplacementItem(stuId, repId);

      if (!document.getElementById('replacementModal').classList.contains('hidden')) {
        openReplacementModal(stuId, '');
      }
    });

    repListContainer.addEventListener('input', (e) => {
      const noteInput = e.target.closest('[data-modal-rep-note-id]');
      if (!noteInput) return;
      const stuId = document.getElementById('replacementStudentId').value;
      updateReplacementNote(stuId, noteInput.getAttribute('data-modal-rep-note-id'), noteInput.value);
    });

    repListContainer.addEventListener('focusout', (e) => {
      if (e.target.closest('[data-modal-rep-note-id]')) {
        scheduleSave(true);
      }
    });

    document.getElementById('openAddStudentBtn').addEventListener('click', () => openStudentModal(null));
    document.getElementById('openToolsBtn').addEventListener('click', () => {
      renderToolsYearControls();
      updateStorageBadge();
      const modal = document.getElementById('toolsModal');
      modal.classList.remove('hidden');
      modal.classList.add('flex');
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
    });

    document.getElementById('studentForm').addEventListener('submit', handleStudentFormSubmit);
    document.getElementById('deleteStudentBtn').addEventListener('click', handleDeleteStudent);

    document.getElementById('confirmCancelBtn').addEventListener('click', closeConfirm);
    document.getElementById('confirmAcceptBtn').addEventListener('click', () => {
      if (typeof pendingConfirmCallback === 'function') pendingConfirmCallback();
    });

    document.getElementById('copyWhatsappBtn').addEventListener('click', copyWhatsAppSummary);
    document.getElementById('exportCsvBtn').addEventListener('click', exportCSV);
    document.getElementById('exportJsonBtn').addEventListener('click', exportJSON);
    document.getElementById('importJsonInput').addEventListener('change', handleImportJSON);

    document.getElementById('clearAllDataBtn').addEventListener('click', () => {
      openConfirm(
        'Clear All Data?',
        'This will permanently remove all students, lesson times, replacement schedules, fees, notes, and written pages on this device.',
        async () => {
          state.students = [];
          state.gradeFees = [];
          state.records = {};
          state.replacements = {};
          state.payments = {};
          state.archivedYears = [];
          await persistAllToDB();
          closeConfirm();
          closeModal('toolsModal');
          renderAll();
          showToast('All data cleared');
        },
        'Clear Everything',
        true
      );
    });

    const canvas = document.getElementById('annotationCanvas');
    canvas.addEventListener('pointerdown', handleCanvasPointerDown);
    canvas.addEventListener('pointermove', handleCanvasPointerMove);
    canvas.addEventListener('pointerup', handleCanvasPointerUp);
    canvas.addEventListener('pointercancel', handleCanvasPointerUp);

    document.getElementById('penColorGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pen-color]');
      if (!btn) return;
      annotationSession.mode = 'pen';
      annotationSession.color = btn.getAttribute('data-pen-color');
      syncToolButtonsUI();
    });

    document.getElementById('penModeGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tool-mode]');
      if (!btn) return;
      const toolMode = btn.getAttribute('data-tool-mode');
      if (toolMode === 'eraser') {
        annotationSession.mode = 'eraser';
        annotationSession.eraserSize = parseFloat(btn.getAttribute('data-eraser-size') || '22');
      } else {
        annotationSession.mode = 'pen';
        annotationSession.size = parseFloat(btn.getAttribute('data-pen-size') || '2');
        annotationSession.alpha = parseFloat(btn.getAttribute('data-pen-alpha') || '1');
      }
      syncToolButtonsUI();
    });

    document.getElementById('undoStrokeBtn').addEventListener('click', () => {
      if (annotationSession.strokes.length > 0) {
        annotationSession.strokes.pop();
        redrawAnnotationCanvas();
      }
    });

    document.getElementById('clearCanvasBtn').addEventListener('click', () => {
      annotationSession.strokes = [];
      annotationSession.baseImage = null;
      redrawAnnotationCanvas();
    });

    document.getElementById('saveAnnotationBtn').addEventListener('click', saveCurrentAnnotation);
    document.getElementById('removeSavedAnnotationBtn').addEventListener('click', deleteCurrentAnnotation);
  }

  // =========================================================================
  // Bootstrap App
  // =========================================================================
  initTheme();
  applyAppTitle(state.appTitle);
  bindEvents();
  initDatabaseAndLoad().then(() => {
    renderAll();
  });
})();


 
