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
  let rangeOccCache = new Map();

  function invalidateOccurrenceCache() {
    rangeOccCache.clear();
  }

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

  function getActiveMonthYearMonth() {
    const yr = Number(state.viewingYear || new Date().getFullYear());
    if (state.rosterMonth && state.rosterMonth.startsWith(`${yr}-`)) {
      return state.rosterMonth;
    }
    const selYM = getYearMonth(state.selectedDate);
    return selYM.startsWith(`${yr}-`) ? selYM : `${yr}-${selYM.slice(5, 7)}`;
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

  function formatDateDDMMYYYY(isoStr) {
    if (!isoStr || !/^\d{4}-\d{2}-\d{2}$/.test(isoStr)) return '';
    const [yyyy, mm, dd] = isoStr.split('-');
    return `${dd}/${mm}/${yyyy}`;
  }

  function parseDDMMYYYYToISO(dmyStr) {
    const cleaned = String(dmyStr || '').trim();
    const match = cleaned.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!match) return null;
    const day = parseInt(match[1], 10);
    const month = parseInt(match[2], 10);
    const year = parseInt(match[3], 10);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const checkDate = new Date(year, month - 1, day);
    if (
      checkDate.getFullYear() !== year ||
      checkDate.getMonth() !== month - 1 ||
      checkDate.getDate() !== day
    ) {
      return null;
    }
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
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

  function validateSameDayEndTime(start24, end24, label = 'Lesson') {
    const sMin = timeToMinutes(start24);
    const eMin = timeToMinutes(end24);
    if (sMin !== null && eMin !== null && eMin <= sMin) {
      return `${label}: End time (${formatDotTime12h(end24)}) must be later than start time (${formatDotTime12h(start24)}).`;
    }
    return null;
  }

  function computeDurationMinutesFromRange(start24, end24, fallbackDuration = '45m') {
    const sMin = timeToMinutes(start24);
    const eMin = timeToMinutes(end24);
    if (sMin !== null && eMin !== null && eMin > sMin) {
      return eMin - sMin;
    }
    const match = String(fallbackDuration || '').match(/(\d+(?:\.\d+)?)/);
    if (match) {
      const parsed = parseFloat(match[1]);
      if (isFinite(parsed) && parsed > 0) return Math.round(parsed);
    }
    return 45;
  }

  function formatComputedDurationLabel(start24, end24, fallbackDuration = '') {
    const sMin = timeToMinutes(start24);
    const eMin = timeToMinutes(end24);
    if (sMin !== null && eMin !== null && eMin > sMin) {
      return `${eMin - sMin}m`;
    }
    const cleaned = String(fallbackDuration || '').trim();
    if (!cleaned) return '';
    return /^\d+$/.test(cleaned) ? `${cleaned}m` : cleaned;
  }

  function formatLessonTimeRange(start24, end24, fallbackDuration = '') {
    const startMins = timeToMinutes(start24);
    if (startMins === null) return '';

    let endMins = timeToMinutes(end24);
    if (endMins === null || endMins <= startMins) {
      endMins = startMins + computeDurationMinutesFromRange(start24, '', fallbackDuration);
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
  // Recurring Series, Single-Event Deletion & Exceptions Engine (Cached)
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
          endTime = minutesToTime24(sMin + computeDurationMinutesFromRange(startTime, '', duration));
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

  function computeOccurrencesInRangeRaw(stu, rangeStartISO, rangeEndISO) {
    if (!stu) return [];
    const results = [];

    if (stu.scheduleMode === 'monthly_dates') {
      const schedules = stu.monthlySchedules || {};
      const deletedDates = new Set(Array.isArray(stu.deletedMonthlyDates) ? stu.deletedMonthlyDates : []);
      Object.keys(schedules).forEach((ym) => {
        const arr = Array.isArray(schedules[ym]) ? schedules[ym] : [];
        arr.forEach((rawSlot) => {
          const norm = normalizeMonthSlotItem(rawSlot);
          if (!norm.date || deletedDates.has(norm.date)) return;
          if (norm.date >= rangeStartISO && norm.date <= rangeEndISO) {
            const startT = norm.startTime || stu.lessonTime || '';
            const durStr = norm.duration || '';
            const endT = norm.endTime || (startT && durStr ? minutesToTime24(timeToMinutes(startT) + computeDurationMinutesFromRange(startT, '', durStr)) : '');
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

  function getOccurrencesInRange(stu, rangeStartISO, rangeEndISO) {
    if (!stu) return [];
    const cacheKey = `${stu.id}|${rangeStartISO}|${rangeEndISO}`;
    if (rangeOccCache.has(cacheKey)) {
      return rangeOccCache.get(cacheKey);
    }
    const computed = computeOccurrencesInRangeRaw(stu, rangeStartISO, rangeEndISO);
    rangeOccCache.set(cacheKey, computed);
    return computed;
  }

  function getOccurrenceOnDate(stu, dateISO) {
    const list = getOccurrencesInRange(stu, dateISO, dateISO);
    return list[0] || null;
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

  function findSameDayOverlaps(targetDateISO, start24, end24, excludeStudentId = null) {
    const sMin = timeToMinutes(start24);
    if (sMin === null || !targetDateISO) return [];
    const durMins = computeDurationMinutesFromRange(start24, end24, '45m');
    const eMin = sMin + durMins;

    const conflicts = [];
    const daySlots = getStudentsForDate(targetDateISO);
    daySlots.forEach((slot) => {
      if (excludeStudentId && slot.student.id === excludeStudentId) return;
      const otherStart = timeToMinutes(slot.time);
      if (otherStart === null) return;
      const otherDur = computeDurationMinutesFromRange(slot.time, slot.endTime, slot.duration);
      const otherEnd = otherStart + otherDur;
      if (sMin < otherEnd && eMin > otherStart) {
        conflicts.push(`${slot.student.name} (${formatLessonTimeRange(slot.time, slot.endTime, slot.duration)})`);
      }
    });
    return conflicts;
  }

  function deleteSingleLessonEvent(studentId, dateISO) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu || !dateISO) return;

    invalidateOccurrenceCache();
    const occ = getOccurrenceOnDate(stu, dateISO);
    const origDate = occ?.originalDate || dateISO;

    if (stu.scheduleMode === 'monthly_dates') {
      if (!Array.isArray(stu.deletedMonthlyDates)) stu.deletedMonthlyDates = [];
      if (!stu.deletedMonthlyDates.includes(origDate)) {
        stu.deletedMonthlyDates.push(origDate);
      }
      if (!stu.deletedMonthlyDates.includes(dateISO)) {
        stu.deletedMonthlyDates.push(dateISO);
      }
      if (stu.monthlySchedules && typeof stu.monthlySchedules === 'object') {
        Object.keys(stu.monthlySchedules).forEach((ym) => {
          stu.monthlySchedules[ym] = (stu.monthlySchedules[ym] || []).filter(
            (item) => normalizeMonthSlotItem(item).date !== dateISO && normalizeMonthSlotItem(item).date !== origDate
          );
        });
      }
    } else {
      const seriesList = normalizeSeriesList(stu);
      let marked = false;
      seriesList.forEach((ser) => {
        if (!ser.exceptions) ser.exceptions = {};
        if (ser.exceptions[origDate] || (getShortWeekday(origDate) === ser.lessonDay && (!ser.startDate || origDate >= ser.startDate) && (!ser.endDate || origDate <= ser.endDate))) {
          ser.exceptions[origDate] = {
            ...(ser.exceptions[origDate] || {}),
            deleted: true
          };
          marked = true;
        }
        Object.keys(ser.exceptions).forEach((k) => {
          const ex = ser.exceptions[k];
          if (ex && !ex.deleted && (ex.movedDate === dateISO || k === dateISO)) {
            ser.exceptions[k] = { ...ex, deleted: true };
            marked = true;
          }
        });
      });
      if (!marked && seriesList.length > 0) {
        const fallback = seriesList[seriesList.length - 1];
        if (!fallback.exceptions) fallback.exceptions = {};
        fallback.exceptions[origDate] = { deleted: true };
      }
      stu.seriesList = seriesList;
    }

    if (state.records?.[studentId]?.[dateISO]) {
      delete state.records[studentId][dateISO];
    }
    if (origDate !== dateISO && state.records?.[studentId]?.[origDate]) {
      delete state.records[studentId][origDate];
    }
  }

  function applyRecurringLessonChange(studentId, anchorDateISO, scope, updates) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    invalidateOccurrenceCache();
    const occOnAnchor = getOccurrenceOnDate(stu, anchorDateISO);
    const effectiveAnchorDate = occOnAnchor?.originalDate || anchorDateISO;

    const seriesList = normalizeSeriesList(stu);
    let targetSeries = seriesList.find((s) => {
      const afterStart = !s.startDate || effectiveAnchorDate >= s.startDate;
      const beforeEnd = !s.endDate || effectiveAnchorDate <= s.endDate;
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
      const movedTargetDate = (updates.movedDate && updates.movedDate !== effectiveAnchorDate) ? updates.movedDate : '';
      targetSeries.exceptions[effectiveAnchorDate] = {
        deleted: false,
        movedDate: movedTargetDate,
        time: newTime,
        endTime: newEndTime,
        duration: newDuration,
        subject: newSubject,
        notes: newNotes
      };
      stu.seriesList = seriesList;
      const focusDate = movedTargetDate || anchorDateISO;
      state.selectedDate = focusDate;
      state.rosterMonth = getYearMonth(focusDate);
      state.rosterAllMonths = false;
      showToast(`Updated lesson on ${formatDateDDMMYYYY(focusDate)}`);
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
      showToast(`Updated series from ${formatDateDDMMYYYY(anchorDateISO)} forward`);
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
        deletedMonthlyDates: Array.isArray(stu.deletedMonthlyDates) ? stu.deletedMonthlyDates : [],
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
    invalidateOccurrenceCache();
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
        deletedMonthlyDates: [],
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
        deletedMonthlyDates: [],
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
        deletedMonthlyDates: [],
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
  // Annual Rollover & Year Archive Engine
  // =========================================================================
  function checkNewYearRolloverPrompt() {
    const banner = document.getElementById('newYearBanner');
    const titleEl = document.getElementById('newYearBannerTitle');
    const descEl = document.getElementById('newYearBannerDesc');
    if (!banner) return;

    const currentCalYear = new Date().getFullYear();
    const alreadyArchived = state.archivedYears.some((y) => Number(y.year) === Number(state.activeYear));

    if (currentCalYear > Number(state.activeYear) && !alreadyArchived) {
      banner.classList.remove('hidden');
      banner.classList.add('flex');
      titleEl.textContent = `Year ${currentCalYear} Is Here — Roll Over ${state.activeYear}?`;
      descEl.textContent = `Download a full backup of ${state.activeYear} and start a clean ${currentCalYear} log while keeping all ${state.students.length} students & grade fees.`;
    } else {
      banner.classList.add('hidden');
      banner.classList.remove('flex');
    }
  }

  async function switchViewingYear(targetYear) {
    const yr = Number(targetYear);
    if (!yr || yr === Number(state.viewingYear)) return;

    await persistAllToDB();
    invalidateOccurrenceCache();
    state.viewingYear = yr;

    const yearDoc = await idbGet(STORE_YEARS, yr);
    state.records = yearDoc?.records && typeof yearDoc.records === 'object' ? yearDoc.records : {};
    state.replacements = normalizeReplacements(yearDoc?.replacements);
    state.payments = normalizePayments(yearDoc?.payments);

    const curMM = getYearMonth(state.selectedDate).slice(5, 7);
    state.selectedDate = `${yr}-${curMM}-01`;
    state.rosterMonth = `${yr}-${curMM}`;
    state.rosterAllMonths = false;

    await updateStorageBadge();
    renderAll();
    showToast(`Viewing Year ${yr}`);
  }

  function buildFullBackupPayload(overrideYear = null) {
    const yr = overrideYear || state.viewingYear;
    return {
      app: 'Fortissimo Music Attendance',
      appTitle: state.appTitle,
      version: 7,
      activeYear: state.activeYear,
      exportedYear: yr,
      archivedYears: state.archivedYears,
      exportedAt: new Date().toISOString(),
      gradeFees: state.gradeFees,
      students: state.students,
      records: state.records,
      replacements: state.replacements,
      payments: state.payments
    };
  }

  function triggerJsonDownload(payload, filename) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function performAnnualRollover() {
    const oldYear = Number(state.activeYear);
    const nextYear = Math.max(new Date().getFullYear(), oldYear + 1);

    await persistAllToDB();
    invalidateOccurrenceCache();

    const backupPayload = buildFullBackupPayload(oldYear);
    triggerJsonDownload(backupPayload, `fortissimo-attendance-backup-${oldYear}.json`);

    const archiveEntry = {
      year: oldYear,
      rolledOverAt: new Date().toISOString(),
      studentCount: state.students.length,
      gradeCount: state.gradeFees.length
    };
    const filteredArchives = state.archivedYears.filter((a) => Number(a.year) !== oldYear);
    filteredArchives.unshift(archiveEntry);
    state.archivedYears = filteredArchives;

    state.activeYear = nextYear;
    state.viewingYear = nextYear;
    state.records = {};
    state.replacements = {};
    state.payments = {};
    state.selectedDate = `${nextYear}-01-01`;
    state.rosterMonth = `${nextYear}-01`;
    state.rosterAllMonths = false;

    await persistAllToDB();
    checkNewYearRolloverPrompt();
    renderAll();
    showToast(`Archived ${oldYear} & started ${nextYear}`);
  }

  // =========================================================================
  // Attendance, Replacement & Payment Helpers (Incremental Updates)
  // =========================================================================
  function getRecord(studentId, dateISO) {
    return state.records?.[studentId]?.[dateISO] || { status: 'unmarked', note: '', annotation: '' };
  }

  function refreshSingleStudentCard(studentId, dateISO) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return false;
    const occ = getOccurrenceOnDate(stu, dateISO);
    const selector = `article[data-student-id="${CSS.escape(studentId)}"][data-lesson-date="${CSS.escape(dateISO)}"]`;
    const existingCard = document.querySelector(selector);
    if (!existingCard) return false;

    const wrapper = document.createElement('div');
    wrapper.innerHTML = renderStudentCard(stu, dateISO, occ).trim();
    const freshCard = wrapper.firstElementChild;
    if (!freshCard) return false;

    existingCard.replaceWith(freshCard);
    bindStudentCardEvents(freshCard.parentElement || document);
    return true;
  }

  function setRecordStatus(studentId, dateISO, nextStatus) {
    if (!state.records[studentId]) state.records[studentId] = {};
    const existing = state.records[studentId][dateISO] || { status: 'unmarked', note: '', annotation: '' };
    const finalStatus = existing.status === nextStatus ? 'unmarked' : nextStatus;

    let nextNote = existing.note || '';
    if (finalStatus === 'absent' && !nextNote) {
      nextNote = 'Absent';
    } else if (finalStatus !== 'absent' && nextNote === 'Absent') {
      nextNote = '';
    }

    state.records[studentId][dateISO] = {
      ...existing,
      status: finalStatus,
      note: nextNote
    };
    scheduleSave();

    updateStatsOnly();
    if (state.viewMode === 'roster' && refreshSingleStudentCard(studentId, dateISO)) {
      return;
    }
    renderAll();
  }

  function setRecordNote(studentId, dateISO, noteText) {
    if (!state.records[studentId]) state.records[studentId] = {};
    const existing = state.records[studentId][dateISO] || { status: 'unmarked', note: '', annotation: '' };
    state.records[studentId][dateISO] = {
      ...existing,
      note: noteText
    };
    scheduleSave();
    updateStatsOnly();
  }

  function getStudentReplacements(studentId) {
    return Array.isArray(state.replacements[studentId]) ? state.replacements[studentId] : [];
  }

  function getMissedDatesForStudent(stu) {
    const yr = Number(state.viewingYear || new Date().getFullYear());
    const occs = getOccurrencesInRange(stu, `${yr}-01-01`, `${yr}-12-31`);
    const missed = [];

    occs.forEach((occ) => {
      const rec = getRecord(stu.id, occ.date);
      if (rec.status === 'absent') {
        missed.push({
          date: occ.date,
          label: `${formatDateWithDay(occ.date)} — Absent`
        });
      }
    });

    const stuRecs = state.records[stu.id] || {};
    Object.keys(stuRecs).forEach((d) => {
      if (d.startsWith(`${yr}-`) && stuRecs[d]?.status === 'absent' && !missed.some((m) => m.date === d)) {
        missed.push({
          date: d,
          label: `${formatDateWithDay(d)} — Absent`
        });
      }
    });

    missed.sort((a, b) => a.date.localeCompare(b.date));
    return missed;
  }

  function getReplacementStats(stu) {
    const reps = getStudentReplacements(stu.id);
    const bookedCount = reps.length;
    const completedCount = reps.filter((r) => r.status === 'completed').length;
    const missedCount = getMissedDatesForStudent(stu).length;
    const remainingToBook = Math.max(0, missedCount - bookedCount);
    return { missedCount, bookedCount, completedCount, remainingToBook };
  }

  function getPaymentInfo(studentId, yearMonth) {
    const entry = state.payments?.[studentId]?.[yearMonth];
    return {
      paid: Boolean(entry?.paid),
      paidDate: entry?.paidDate || ''
    };
  }

  function togglePaymentStatus(studentId, yearMonth) {
    if (!state.payments[studentId]) state.payments[studentId] = {};
    const current = getPaymentInfo(studentId, yearMonth);
    const nextPaid = !current.paid;
    state.payments[studentId][yearMonth] = {
      paid: nextPaid,
      paidDate: nextPaid ? (current.paidDate || getTodayISO()) : ''
    };
    scheduleSave();
    renderAll();
    showToast(nextPaid ? `Marked paid (${formatMonthReadable(yearMonth)})` : `Marked unpaid (${formatMonthReadable(yearMonth)})`);
  }

  function setPaymentDate(studentId, yearMonth, paidDateISO) {
    if (!state.payments[studentId]) state.payments[studentId] = {};
    const current = getPaymentInfo(studentId, yearMonth);
    const hasDate = Boolean(paidDateISO);
    state.payments[studentId][yearMonth] = {
      paid: hasDate ? true : current.paid,
      paidDate: paidDateISO || ''
    };
    scheduleSave();
    renderAll();
  }

  function getStudentsForDate(dateISO) {
    const matches = [];

    state.students.forEach((stu) => {
      const occ = getOccurrenceOnDate(stu, dateISO);
      if (occ) {
        matches.push({
          student: stu,
          date: dateISO,
          originalDate: occ.originalDate,
          time: occ.time,
          endTime: occ.endTime,
          duration: occ.duration,
          subject: occ.subject || stu.subject,
          notes: occ.notes !== undefined ? occ.notes : stu.notes,
          isException: occ.isException,
          isMonthlyDate: occ.isMonthlyDate,
          isReplacement: false,
          replacementId: null,
          missedDate: null,
          replacementFee: null
        });
      }

      const reps = getStudentReplacements(stu.id);
      reps.forEach((rep) => {
        if (rep.date === dateISO) {
          matches.push({
            student: stu,
            date: dateISO,
            originalDate: rep.missedDate || dateISO,
            time: rep.time || stu.lessonTime || '16:00',
            endTime: rep.endTime || '',
            duration: rep.duration || stu.lessonDuration || '45m',
            subject: stu.subject,
            notes: rep.note ? `Replacement: ${rep.note}` : (stu.notes || ''),
            isException: false,
            isMonthlyDate: false,
            isReplacement: true,
            replacementId: rep.id,
            missedDate: rep.missedDate || '',
            replacementFee: rep.fee
          });
        }
      });
    });

    matches.sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99') || a.student.name.localeCompare(b.student.name));
    return matches;
  }

  function getFilteredStudents() {
    const q = state.searchQuery.trim().toLowerCase();
    return state.students.filter((stu) => {
      const matchesSubject =
        state.selectedSubjectFilter === 'ALL' ||
        (stu.subject || 'Lesson').toLowerCase() === state.selectedSubjectFilter.toLowerCase();
      if (!matchesSubject) return false;
      if (!q) return true;

      const scheduledDaysText = getStudentScheduledWeekdays(stu).join(' ').toLowerCase();
      const monthlyDatesText = Object.values(stu.monthlySchedules || {})
        .flat()
        .map((s) => (typeof s === 'string' ? s : s?.date || ''))
        .join(' ')
        .toLowerCase();

      const haystack = [
        stu.name,
        stu.subject,
        stu.grade,
        stu.lessonDay,
        scheduledDaysText,
        monthlyDatesText,
        stu.lessonTime,
        stu.lessonEndTime,
        stu.notes
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }

  // =========================================================================
  // Shared Month Slider Sync (Roster, Schedule & Fees)
  // =========================================================================
  function getViewingYearMonths() {
    const yr = Number(state.viewingYear || new Date().getFullYear());
    return Array.from({ length: 12 }, (_, idx) => {
      const mm = String(idx + 1).padStart(2, '0');
      return `${yr}-${mm}`;
    });
  }

  function setActiveMonth(yearMonth, opts = {}) {
    const yr = Number(state.viewingYear || new Date().getFullYear());
    const cleanYM = yearMonth && /^\d{4}-\d{2}$/.test(yearMonth)
      ? yearMonth
      : `${yr}-01`;

    state.rosterMonth = cleanYM;
    state.rosterAllMonths = false;

    const currentDay = (state.selectedDate || getTodayISO()).slice(8, 10) || '01';
    const [yNum, mNum] = cleanYM.split('-').map(Number);
    const maxDay = new Date(yNum, mNum, 0).getDate();
    const clampedDay = Math.min(Number(currentDay) || 1, maxDay);
    if (opts.syncSelectedDate !== false) {
      state.selectedDate = `${cleanYM}-${String(clampedDay).padStart(2, '0')}`;
    }

    syncMonthSlidersUI();
    renderAll();
  }

  function shiftActiveMonth(deltaMonths) {
    const months = getViewingYearMonths();
    const curYM = getActiveMonthYearMonth();
    const idx = Math.max(0, months.indexOf(curYM));
    const nextIdx = Math.max(0, Math.min(months.length - 1, idx + deltaMonths));
    setActiveMonth(months[nextIdx]);
  }

  function syncMonthSlidersUI() {
    const yr = Number(state.viewingYear || new Date().getFullYear());
    const months = getViewingYearMonths();
    const activeYM = getActiveMonthYearMonth();
    const monthIdx = Math.max(0, Math.min(11, months.indexOf(activeYM)));
    const readable = formatMonthReadable(activeYM);

    const headerBar = document.getElementById('monthSliderHeaderBar');
    const headerSlider = document.getElementById('headerMonthRangeSlider');
    const headerLabel = document.getElementById('headerMonthSliderLabel');
    const headerCaption = document.getElementById('headerMonthSliderCaption');
    const headerPrevBtn = document.getElementById('headerPrevMonthBtn');
    const headerNextBtn = document.getElementById('headerNextMonthBtn');

    if (headerBar) {
      if (state.viewMode === 'schedule' || state.viewMode === 'payment') {
        headerBar.classList.remove('hidden');
        headerBar.classList.add('flex');
      } else {
        headerBar.classList.add('hidden');
        headerBar.classList.remove('flex');
      }
    }

    if (headerSlider) {
      headerSlider.min = '0';
      headerSlider.max = '11';
      headerSlider.value = String(monthIdx);
    }
    if (headerLabel) {
      headerLabel.textContent = readable;
    }
    if (headerCaption) {
      headerCaption.textContent = state.viewMode === 'payment' ? 'Fees Month' : 'Calendar Month';
    }
    if (headerPrevBtn) headerPrevBtn.disabled = monthIdx <= 0;
    if (headerNextBtn) headerNextBtn.disabled = monthIdx >= 11;

    const rosterSlider = document.getElementById('rosterMonthRangeSlider');
    const rosterLabel = document.getElementById('rosterMonthSliderLabel');
    const rosterAllBtn = document.getElementById('rosterAllMonthsBtn');
    const rosterPrevBtn = document.getElementById('rosterPrevMonthBtn');
    const rosterNextBtn = document.getElementById('rosterNextMonthBtn');

    if (rosterSlider) {
      rosterSlider.min = '0';
      rosterSlider.max = '11';
      rosterSlider.value = String(monthIdx);
    }
    if (rosterLabel) {
      rosterLabel.textContent = state.rosterAllMonths
        ? `All Months (${yr})`
        : `${readable} (${monthIdx + 1}/12)`;
    }
    if (rosterAllBtn) {
      rosterAllBtn.className = state.rosterAllMonths
        ? 'text-[11px] font-extrabold px-2 py-0.5 rounded-md bg-iosBlue text-white shrink-0'
        : 'text-[11px] font-bold text-iosBlue dark:text-blue-400 hover:underline shrink-0';
    }
    if (rosterPrevBtn) rosterPrevBtn.disabled = !state.rosterAllMonths && monthIdx <= 0;
    if (rosterNextBtn) rosterNextBtn.disabled = !state.rosterAllMonths && monthIdx >= 11;
  }

  // =========================================================================
  // Rendering: Header, Filters, Stats & Schedule Calendar
  // =========================================================================
  function renderHeaderAndFilters() {
    document.getElementById('appTitleText').textContent = state.appTitle;
    document.getElementById('activeYearBadge').textContent = `${state.viewingYear}`;

    const select = document.getElementById('subjectFilterSelect');
    const subjects = Array.from(
      new Set(state.students.map((s) => (s.subject || 'Lesson').trim()).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b));

    const currentVal = state.selectedSubjectFilter;
    select.innerHTML = `<option value="ALL">All Subjects</option>` +
      subjects.map((subj) => `<option value="${escapeHTML(subj)}">${escapeHTML(subj)}</option>`).join('');

    if (currentVal !== 'ALL' && subjects.some((s) => s.toLowerCase() === currentVal.toLowerCase())) {
      select.value = subjects.find((s) => s.toLowerCase() === currentVal.toLowerCase());
    } else {
      state.selectedSubjectFilter = 'ALL';
      select.value = 'ALL';
    }

    const isRoster = state.viewMode === 'roster';
    const isSchedule = state.viewMode === 'schedule';
    const isPayment = state.viewMode === 'payment';

    document.getElementById('filterControlsSection').classList.toggle('hidden', !isRoster);
    document.getElementById('scheduleCalendarCard').classList.toggle('hidden', !isSchedule);
    document.getElementById('studentListContainer').classList.toggle('hidden', !isRoster);
    document.getElementById('scheduleViewContainer').classList.toggle('hidden', !isSchedule);
    document.getElementById('paymentViewContainer').classList.toggle('hidden', !isPayment);

    const activeTabClasses = ['bg-white', 'dark:bg-iosDarkCard', 'text-slate-900', 'dark:text-white', 'shadow-2xs'];
    const inactiveTabClasses = ['text-slate-600', 'dark:text-zinc-300'];

    [
      ['viewRosterBtn', isRoster],
      ['viewScheduleBtn', isSchedule],
      ['viewPaymentBtn', isPayment]
    ].forEach(([btnId, active]) => {
      const btn = document.getElementById(btnId);
      btn.setAttribute('aria-selected', String(active));
      activeTabClasses.forEach((c) => btn.classList.toggle(c, active));
      inactiveTabClasses.forEach((c) => btn.classList.toggle(c, !active));
    });

    syncMonthSlidersUI();

    const activeYM = getActiveMonthYearMonth();
    const exportLabel = document.getElementById('monthlyExportMonthLabel');
    const exportBtnText = document.getElementById('exportMonthBtnText');
    if (exportLabel) {
      exportLabel.textContent = `Export attendance & fee payment status for ${formatMonthReadable(activeYM)}.`;
    }
    if (exportBtnText) {
      exportBtnText.textContent = `Export ${formatMonthReadable(activeYM)} CSV`;
    }
  }

  function renderScheduleCalendar() {
    const container = document.getElementById('scheduleCalendarCard');
    if (!container || state.viewMode !== 'schedule') return;

    const activeYM = getActiveMonthYearMonth();
    const [y, m] = activeYM.split('-').map(Number);
    const firstOfMonth = new Date(y, (m || 1) - 1, 1);
    const daysInMonth = new Date(y, m, 0).getDate();
    const startOffsetMon0 = (firstOfMonth.getDay() + 6) % 7;
    const todayISO = getTodayISO();
    const selectedISO = state.selectedDate;

    const dayLessonsMap = {};
    let totalMonthLessons = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${activeYM}-${String(d).padStart(2, '0')}`;
      const count = getStudentsForDate(iso).length;
      dayLessonsMap[iso] = count;
      totalMonthLessons += count;
    }

    const cells = [];
    for (let i = 0; i < startOffsetMon0; i++) {
      cells.push(`<div class="h-11 rounded-xl"></div>`);
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${activeYM}-${String(d).padStart(2, '0')}`;
      const count = dayLessonsMap[iso] || 0;
      const isSelected = iso === selectedISO;
      const isToday = iso === todayISO;

      const btnClasses = isSelected
        ? 'bg-iosBlue text-white shadow-sm ring-2 ring-iosBlue/40'
        : isToday
          ? 'bg-iosBlue/15 text-iosBlue dark:text-blue-300 font-extrabold ring-1 ring-iosBlue/50'
          : count > 0
            ? 'bg-slate-100 dark:bg-iosDarkElevated text-slate-900 dark:text-white hover:bg-slate-200 dark:hover:bg-zinc-700'
            : 'text-slate-500 dark:text-zinc-400 hover:bg-slate-100/70 dark:hover:bg-iosDarkElevated/60';

      const dotsHtml = count > 0
        ? Array.from({ length: Math.min(count, 3) })
            .map(() => `<span class="w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-white' : 'bg-iosGreen'}"></span>`)
            .join('')
        : '';

      cells.push(`
        <button type="button" data-calendar-date="${iso}"
          class="h-11 rounded-xl flex flex-col items-center justify-center gap-1 transition active:scale-95 ${btnClasses}">
          <span class="text-xs sm:text-sm font-bold leading-none">${d}</span>
          <span class="flex items-center justify-center gap-0.5 h-1.5">${dotsHtml}</span>
        </button>
      `);
    }

    container.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <div>
          <div class="text-sm font-bold text-slate-900 dark:text-white">${escapeHTML(formatMonthReadable(activeYM))}</div>
          <div class="text-[11px] text-slate-500 dark:text-zinc-400">Tap any date to view lessons • Selected: <span class="font-semibold text-iosBlue dark:text-blue-400">${escapeHTML(formatDateWithDay(selectedISO))}</span></div>
        </div>
        <span class="px-2.5 py-1 rounded-full bg-iosGreen/15 text-emerald-700 dark:text-iosGreen text-[11px] font-bold shrink-0">
          ${totalMonthLessons} ${totalMonthLessons === 1 ? 'lesson' : 'lessons'}
        </span>
      </div>

      <div class="grid grid-cols-7 gap-1 text-center text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-400 pt-1">
        <div>Mon</div>
        <div>Tue</div>
        <div>Wed</div>
        <div>Thu</div>
        <div>Fri</div>
        <div>Sat</div>
        <div>Sun</div>
      </div>

      <div class="grid grid-cols-7 gap-1">
        ${cells.join('')}
      </div>
    `;

    container.querySelectorAll('[data-calendar-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pickedISO = btn.getAttribute('data-calendar-date');
        if (!pickedISO) return;
        state.selectedDate = pickedISO;
        state.rosterMonth = getYearMonth(pickedISO);
        state.rosterAllMonths = false;
        syncMonthSlidersUI();
        renderAll();
      });
    });
  }

  function updateStatsOnly() {
    const activeYM = getActiveMonthYearMonth();
    const monthLabelShort = formatMonthReadable(activeYM).toUpperCase();

    let present = 0;
    let absent = 0;
    let repBooked = 0;
    let shownCount = 0;

    if (state.viewMode === 'schedule' && state.scheduleScope === 'all') {
      const yr = Number(state.viewingYear || new Date().getFullYear());
      const occs = [];
      state.students.forEach((stu) => {
        getOccurrencesInRange(stu, `${yr}-01-01`, `${yr}-12-31`).forEach((o) => {
          occs.push({ stu, date: o.date });
        });
      });
      shownCount = occs.length;
      occs.forEach(({ stu, date }) => {
        const st = getRecord(stu.id, date).status;
        if (st === 'present') present++;
        if (st === 'absent') absent++;
      });
      repBooked = state.students.reduce((sum, s) => sum + getStudentReplacements(s.id).length, 0);
    } else if (state.viewMode === 'schedule') {
      const slots = getStudentsForDate(state.selectedDate);
      shownCount = slots.length;
      slots.forEach((slot) => {
        const st = getRecord(slot.student.id, slot.date).status;
        if (st === 'present') present++;
        if (st === 'absent') absent++;
      });
      repBooked = state.students.reduce((sum, s) => sum + getStudentReplacements(s.id).length, 0);
    } else {
      const [y, m] = activeYM.split('-').map(Number);
      const lastDay = new Date(y, m, 0).getDate();
      const mStart = `${activeYM}-01`;
      const mEnd = `${activeYM}-${String(lastDay).padStart(2, '0')}`;
      const list = state.viewMode === 'roster' ? getFilteredStudents() : state.students;

      list.forEach((stu) => {
        const occs = getOccurrencesInRange(stu, mStart, mEnd);
        shownCount += occs.length;
        occs.forEach((o) => {
          const st = getRecord(stu.id, o.date).status;
          if (st === 'present') present++;
          if (st === 'absent') absent++;
        });
        repBooked += getStudentReplacements(stu.id).filter((r) => r.date >= mStart && r.date <= mEnd).length;
      });
    }

    let paidCount = 0;
    let paidAmount = 0;
    state.students.forEach((stu) => {
      const info = getPaymentInfo(stu.id, activeYM);
      if (info.paid) {
        paidCount++;
        paidAmount += getEffectiveMonthlyFee(stu);
      }
    });

    document.getElementById('statShown').textContent = String(shownCount);
    document.getElementById('statShownLabel').textContent = state.viewMode === 'schedule' ? 'Slots' : 'Lessons';
    document.getElementById('statPresent').textContent = String(present);
    document.getElementById('statAbsent').textContent = String(absent);
    document.getElementById('statMissedPool').textContent = String(repBooked);
    document.getElementById('statMonthlyFees').textContent = `${paidCount}/${state.students.length} (${formatRM(paidAmount)})`;
    document.getElementById('statMonthPaidLabel').textContent = `${monthLabelShort} PAID`;
  }

    function renderReplacementQueue() {
    const section = document.getElementById('replacementQueueSection');
    const items = [];

    state.students.forEach((stu) => {
      const reps = getStudentReplacements(stu.id);
      reps.forEach((rep) => {
        items.push({ student: stu, rep });
      });
    });

    if (items.length === 0 || state.viewMode === 'payment') {
      section.classList.add('hidden');
      section.innerHTML = '';
      return;
    }

    items.sort((a, b) => (a.rep.date || '').localeCompare(b.rep.date || '') || (a.rep.time || '').localeCompare(b.rep.time || ''));
    section.classList.remove('hidden');

    section.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span class="w-2.5 h-2.5 rounded-full bg-iosOrange"></span>
          <h2 class="text-sm font-bold">Booked Replacement Classes</h2>
        </div>
        <span class="text-xs font-semibold text-slate-400 dark:text-zinc-400">${items.length} booked</span>
      </div>
      <div class="space-y-2">
        ${items.map(({ student, rep }) => {
          const isCompleted = rep.status === 'completed';
          const rangeLabel = formatLessonTimeRange(rep.time, rep.endTime, rep.duration);
          const durLabel = formatComputedDurationLabel(rep.time, rep.endTime, rep.duration);
          return `
            <div class="p-3 rounded-2xl bg-slate-50 dark:bg-iosDarkElevated/80 border border-slate-200/70 dark:border-zinc-700/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div class="space-y-0.5 min-w-0">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-bold text-sm text-slate-900 dark:text-white">${escapeHTML(student.name)}</span>
                  <span class="px-2 py-0.5 rounded-md bg-iosBlue/12 text-iosBlue dark:text-blue-400 text-[11px] font-semibold">${escapeHTML(student.subject || 'Lesson')}</span>
                  ${rep.fee !== '' && Number(rep.fee) > 0 ? `<span class="px-2 py-0.5 rounded-md bg-iosPurple/15 text-iosPurple text-[11px] font-bold">${escapeHTML(formatRM(rep.fee))}</span>` : ''}
                  <span class="px-2 py-0.5 rounded-md text-[11px] font-bold ${isCompleted ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen' : 'bg-iosOrange/15 text-iosOrange'}">
                    ${isCompleted ? 'Completed' : 'Scheduled'}
                  </span>
                </div>
                <div class="text-xs font-medium text-slate-600 dark:text-zinc-300">
                  Replacement: <span class="font-bold">${escapeHTML(formatDateWithDay(rep.date))}</span>
                  ${rangeLabel ? `at <span class="font-semibold">${escapeHTML(rangeLabel)}</span>` : ''}
                  ${durLabel ? `<span class="text-slate-400">(${escapeHTML(durLabel)})</span>` : ''}
                  ${rep.missedDate ? `<span class="text-slate-400">• For ${escapeHTML(formatDateWithDay(rep.missedDate))}</span>` : ''}
                </div>
                ${rep.note ? `<div class="text-xs text-slate-500 dark:text-zinc-400">Note: ${escapeHTML(rep.note)}</div>` : ''}
              </div>
              <div class="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                <button type="button" data-rep-toggle="${escapeHTML(student.id)}" data-rep-id="${escapeHTML(rep.id)}"
                  class="px-2.5 py-1.5 rounded-xl text-xs font-bold transition ${isCompleted ? 'bg-slate-200 dark:bg-zinc-700 text-slate-700 dark:text-zinc-200' : 'bg-iosGreen text-white'}">
                  ${isCompleted ? 'Reopen' : 'Done'}
                </button>
                <button type="button" data-rep-delete="${escapeHTML(student.id)}" data-rep-id="${escapeHTML(rep.id)}"
                  class="px-2.5 py-1.5 rounded-xl bg-iosRed/15 text-iosRed text-xs font-bold hover:bg-iosRed/25 transition">
                  Remove
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;

    section.querySelectorAll('[data-rep-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stuId = btn.getAttribute('data-rep-toggle');
        const repId = btn.getAttribute('data-rep-id');
        const list = getStudentReplacements(stuId);
        const target = list.find((r) => r.id === repId);
        if (target) {
          target.status = target.status === 'completed' ? 'scheduled' : 'completed';
          scheduleSave();
          renderAll();
          showToast(target.status === 'completed' ? 'Replacement marked completed' : 'Replacement reopened');
        }
      });
    });

    section.querySelectorAll('[data-rep-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stuId = btn.getAttribute('data-rep-delete');
        const repId = btn.getAttribute('data-rep-id');
        state.replacements[stuId] = getStudentReplacements(stuId).filter((r) => r.id !== repId);
        scheduleSave();
        renderAll();
        showToast('Replacement removed');
      });
    });
  }

  // =========================================================================
  // Rendering: Roster Timeline (Month -> Week 1..N -> Mon..Sun)
  // =========================================================================
  function renderStudentCard(stu, lessonDateISO, occOverride = null) {
    const rec = getRecord(stu.id, lessonDateISO);
    const status = rec.status;
    const note = rec.note || '';
    const hasAnnotation = Boolean(rec.annotation);
    const repStats = getReplacementStats(stu);
    const activeYM = getYearMonth(lessonDateISO);
    const payInfo = getPaymentInfo(stu.id, activeYM);
    const monthlyFeeVal = getEffectiveMonthlyFee(stu);
    const isMonthlyMode = stu.scheduleMode === 'monthly_dates';
    const isExceptionOcc = Boolean(occOverride && occOverride.isException);

    const startT = occOverride?.time ?? stu.lessonTime;
    const endT = occOverride?.endTime ?? stu.lessonEndTime;
    const durStr = occOverride?.duration ?? stu.lessonDuration;
    const timeRangeText = formatLessonTimeRange(startT, endT, durStr);
    const computedDur = formatComputedDurationLabel(startT, endT, durStr);

    const borderClass =
      status === 'present'
        ? 'border-iosGreen/50 dark:border-iosGreen/40'
        : status === 'absent'
          ? 'border-iosRed/50 dark:border-iosRed/40'
          : 'border-slate-200/80 dark:border-zinc-800';

    const statusBadge =
      status === 'present'
        ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosGreen/15 text-emerald-700 dark:text-iosGreen">Present</span>`
        : status === 'absent'
          ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosRed/15 text-iosRed">Absent</span>`
          : `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-iosDarkElevated text-slate-500 dark:text-zinc-400">Unmarked</span>`;

    const feeBadge = monthlyFeeVal > 0
      ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${payInfo.paid ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen' : 'bg-iosPurple/15 text-iosPurple'}">${escapeHTML(formatRM(monthlyFeeVal))} • ${payInfo.paid ? 'Paid' : 'Unpaid'}</span>`
      : '';

    const modeBadge = isMonthlyMode
      ? `<span class="px-2 py-0.5 rounded-md bg-iosPurple/12 text-iosPurple text-[11px] font-bold">Specific Dates</span>`
      : isExceptionOcc
        ? `<span class="px-2 py-0.5 rounded-md bg-iosOrange/15 text-iosOrange text-[11px] font-bold">Modified Series</span>`
        : '';

    return `
      <article data-student-id="${escapeHTML(stu.id)}" data-lesson-date="${escapeHTML(lessonDateISO)}"
        class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border ${borderClass} shadow-2xs transition space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div class="space-y-1 min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h3 class="text-base font-bold text-slate-900 dark:text-white truncate">${escapeHTML(stu.name)}</h3>
              <span class="px-2 py-0.5 rounded-lg bg-iosBlue/12 text-iosBlue dark:text-blue-400 text-xs font-semibold">${escapeHTML(stu.subject || 'Lesson')}</span>
              ${stu.grade ? `<span class="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 text-xs font-bold">${escapeHTML(stu.grade)}</span>` : ''}
              ${modeBadge}
              ${feeBadge}
              ${statusBadge}
            </div>

            <div class="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-zinc-400">
              <span class="font-semibold text-slate-700 dark:text-zinc-200">${escapeHTML(formatDateWithDay(lessonDateISO))}</span>
              ${timeRangeText ? `<span>• ${escapeHTML(timeRangeText)}</span>` : ''}
              ${computedDur ? `<span>(${escapeHTML(computedDur)})</span>` : ''}
              ${repStats.missedCount > 0 ? `<span class="text-iosRed font-semibold">• ${repStats.missedCount} missed</span>` : ''}
              ${repStats.bookedCount > 0 ? `<span class="text-iosOrange font-semibold">• ${repStats.bookedCount} rep booked</span>` : ''}
            </div>

            ${stu.notes ? `<p class="text-xs text-slate-500 dark:text-zinc-400 line-clamp-1">${escapeHTML(stu.notes)}</p>` : ''}
          </div>

          <div class="flex items-center gap-1 shrink-0">
            <button type="button" data-action="annotate" data-id="${escapeHTML(stu.id)}" data-date="${escapeHTML(lessonDateISO)}"
              title="Draw / Write Lesson Notes"
              class="p-2 rounded-xl transition ${hasAnnotation ? 'bg-iosPurple/15 text-iosPurple' : 'text-slate-400 hover:text-iosPurple hover:bg-iosPurple/10'}">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
              </svg>
            </button>

            <button type="button" data-action="edit" data-id="${escapeHTML(stu.id)}" data-date="${escapeHTML(lessonDateISO)}"
              title="Edit Lesson"
              class="p-2 rounded-xl text-slate-400 hover:text-iosBlue hover:bg-slate-100 dark:hover:bg-iosDarkElevated transition">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
              </svg>
            </button>
          </div>
        </div>

        <div class="grid grid-cols-4 gap-1.5">
          <button type="button" data-action="present" data-id="${escapeHTML(stu.id)}" data-date="${escapeHTML(lessonDateISO)}"
            class="py-2 px-2 rounded-xl text-xs font-bold transition active:scale-95 ${
              status === 'present'
                ? 'bg-iosGreen text-white shadow-2xs'
                : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 hover:bg-iosGreen/15 hover:text-emerald-700 dark:hover:text-iosGreen'
            }">
            Present
          </button>

          <button type="button" data-action="absent" data-id="${escapeHTML(stu.id)}" data-date="${escapeHTML(lessonDateISO)}"
            class="py-2 px-2 rounded-xl text-xs font-bold transition active:scale-95 ${
              status === 'absent'
                ? 'bg-iosRed text-white shadow-2xs'
                : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 hover:bg-iosRed/15 hover:text-iosRed'
            }">
            Absent
          </button>

          <button type="button" data-action="replace" data-id="${escapeHTML(stu.id)}" data-date="${escapeHTML(lessonDateISO)}"
            class="py-2 px-2 rounded-xl text-xs font-bold transition active:scale-95 ${
              repStats.bookedCount > 0
                ? 'bg-iosOrange text-white shadow-2xs'
                : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 hover:bg-iosOrange/15 hover:text-iosOrange'
            }">
            Replace${repStats.bookedCount > 0 ? ` (${repStats.bookedCount})` : ''}
          </button>

          <button type="button" data-action="annotate" data-id="${escapeHTML(stu.id)}" data-date="${escapeHTML(lessonDateISO)}"
            class="py-2 px-2 rounded-xl text-xs font-bold transition active:scale-95 ${
              hasAnnotation
                ? 'bg-iosPurple text-white shadow-2xs'
                : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 hover:bg-iosPurple/15 hover:text-iosPurple'
            }">
            ${hasAnnotation ? 'View Notes' : 'Write Notes'}
          </button>
        </div>

        <input type="text" data-role="note-input" data-id="${escapeHTML(stu.id)}" data-date="${escapeHTML(lessonDateISO)}"
          value="${escapeHTML(note)}" placeholder="Quick text tag (e.g., Grade 5 scales, homework)..."
          class="w-full px-3 py-2 rounded-xl bg-slate-100/80 dark:bg-iosDarkElevated/70 text-xs placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-iosBlue" />
      </article>
    `;
  }

  function bindStudentCardEvents(container) {
    container.querySelectorAll('button[data-action]').forEach((btn) => {
      if (btn.dataset.bound === '1') return;
      btn.dataset.bound = '1';
      btn.addEventListener('click', () => {
        const action = btn.getAttribute('data-action');
        const stuId = btn.getAttribute('data-id');
        const dateISO = btn.getAttribute('data-date') || state.selectedDate;
        if (action === 'present') setRecordStatus(stuId, dateISO, 'present');
        else if (action === 'absent') setRecordStatus(stuId, dateISO, 'absent');
        else if (action === 'replace') openReplacementModal(stuId, dateISO);
        else if (action === 'edit') openStudentModal(stuId, dateISO);
        else if (action === 'annotate') openAnnotationModal('lesson', stuId, dateISO, null);
      });
    });

    container.querySelectorAll('input[data-role="note-input"]').forEach((input) => {
      if (input.dataset.bound === '1') return;
      input.dataset.bound = '1';
      input.addEventListener('input', (e) => {
        const stuId = e.target.getAttribute('data-id');
        const dateISO = e.target.getAttribute('data-date') || state.selectedDate;
        setRecordNote(stuId, dateISO, e.target.value);
      });
    });
  }

  function renderStudentList() {
    const container = document.getElementById('studentListContainer');
    const filtered = getFilteredStudents();
    const yr = Number(state.viewingYear || new Date().getFullYear());

    if (state.students.length === 0) {
      container.innerHTML = `
        <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/70 dark:border-zinc-800 space-y-2">
          <div class="text-base font-bold">No students yet</div>
          <p class="text-xs text-slate-500 dark:text-zinc-400">Tap "+ Student" at the top to add your first student.</p>
        </div>
      `;
      return;
    }

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/70 dark:border-zinc-800 space-y-2">
          <div class="text-base font-bold">No matching students</div>
          <p class="text-xs text-slate-500 dark:text-zinc-400">Try clearing your search or switching the subject filter.</p>
        </div>
      `;
      return;
    }

    const monthsToRender = state.rosterAllMonths
      ? getViewingYearMonths()
      : [getActiveMonthYearMonth()];

    const monthBlocksHtml = [];

    monthsToRender.forEach((ym) => {
      const [yNum, mNum] = ym.split('-').map(Number);
      const lastDay = new Date(yNum, mNum, 0).getDate();
      const monthStartISO = `${ym}-01`;
      const monthEndISO = `${ym}-${String(lastDay).padStart(2, '0')}`;

      const monthOccurrences = [];
      filtered.forEach((stu) => {
        getOccurrencesInRange(stu, monthStartISO, monthEndISO).forEach((occ) => {
          monthOccurrences.push({
            student: stu,
            date: occ.date,
            occ
          });
        });
      });

      if (monthOccurrences.length === 0 && !state.rosterAllMonths) {
        return;
      }

      const weekNums = getMonthWeeksList(ym);
      const weekSectionsHtml = [];

      weekNums.forEach((weekNum) => {
        const weekOccs = monthOccurrences.filter((item) => getWeekOfMonthIndex(item.date) === weekNum);
        if (weekOccs.length === 0) return;

        const dayBuckets = {};
        WEEKDAY_ORDER.forEach((d) => {
          dayBuckets[d] = [];
        });

        weekOccs.forEach((item) => {
          const shortDay = getShortWeekday(item.date);
          if (dayBuckets[shortDay]) {
            dayBuckets[shortDay].push(item);
          }
        });

        const activeDaysHtml = WEEKDAY_ORDER.filter((d) => dayBuckets[d].length > 0)
          .map((shortDay) => {
            const list = dayBuckets[shortDay].sort((a, b) =>
              (a.occ.time || '99:99').localeCompare(b.occ.time || '99:99') ||
              a.student.name.localeCompare(b.student.name)
            );
            return `
              <div class="space-y-2.5">
                <div class="flex items-center gap-2 px-1">
                  <span class="text-xs font-extrabold uppercase tracking-wider text-iosBlue dark:text-blue-400">${escapeHTML(getFullDayName(shortDay))}</span>
                  <span class="text-[11px] font-semibold text-slate-400 dark:text-zinc-500">${list.length} ${list.length === 1 ? 'lesson' : 'lessons'}</span>
                </div>
                <div class="space-y-2.5">
                  ${list.map((entry) => renderStudentCard(entry.student, entry.date, entry.occ)).join('')}
                </div>
              </div>
            `;
          })
          .join('');

        weekSectionsHtml.push(`
          <div class="space-y-3 pt-2 border-t border-slate-200/60 dark:border-zinc-800/80">
            <div class="flex items-center justify-between gap-2 px-1">
              <div class="flex items-center gap-2">
                <span class="px-2.5 py-1 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-extrabold tracking-wide">
                  WEEK ${weekNum}
                </span>
                <span class="text-xs font-semibold text-slate-500 dark:text-zinc-400">
                  ${escapeHTML(getWeekDateRangeLabel(ym, weekNum))}
                </span>
              </div>
              <span class="text-xs font-bold text-slate-400 dark:text-zinc-400">${weekOccs.length} ${weekOccs.length === 1 ? 'lesson' : 'lessons'}</span>
            </div>
            <div class="space-y-4">
              ${activeDaysHtml}
            </div>
          </div>
        `);
      });

      if (weekSectionsHtml.length > 0) {
        monthBlocksHtml.push(`
          <div class="space-y-4 bg-white/50 dark:bg-iosDarkCard/40 rounded-3xl p-4 border border-slate-200/70 dark:border-zinc-800/80">
            <div class="flex items-center justify-between gap-2">
              <h2 class="text-base font-extrabold text-slate-900 dark:text-white">${escapeHTML(formatMonthReadable(ym))}</h2>
              <span class="px-2.5 py-0.5 rounded-full bg-iosBlue/12 text-iosBlue dark:text-blue-400 text-xs font-bold">
                ${monthOccurrences.length} ${monthOccurrences.length === 1 ? 'lesson' : 'lessons'}
              </span>
            </div>
            <div class="space-y-5">
              ${weekSectionsHtml.join('')}
            </div>
          </div>
        `);
      }
    });

    if (monthBlocksHtml.length === 0) {
      const activeYM = getActiveMonthYearMonth();
      container.innerHTML = `
        <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/70 dark:border-zinc-800 space-y-2">
          <div class="text-base font-bold">No lessons scheduled in ${escapeHTML(formatMonthReadable(activeYM))}</div>
          <p class="text-xs text-slate-500 dark:text-zinc-400">Slide the Month bar above to another month or tap "All Months" for ${yr}.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = monthBlocksHtml.join('');
    bindStudentCardEvents(container);
  }

  // =========================================================================
  // Rendering: Schedule View (Calendar + Selected Date / All Dates)
  // =========================================================================
  function renderScheduleView() {
    renderScheduleCalendar();

    const container = document.getElementById('scheduleViewContainer');
    const isAllScope = state.scheduleScope === 'all';
    const yr = Number(state.viewingYear || new Date().getFullYear());

    if (isAllScope) {
      const allEntries = [];
      state.students.forEach((stu) => {
        getOccurrencesInRange(stu, `${yr}-01-01`, `${yr}-12-31`).forEach((occ) => {
          allEntries.push({
            student: stu,
            date: occ.date,
            time: occ.time,
            endTime: occ.endTime,
            duration: occ.duration,
            isException: occ.isException,
            isMonthlyDate: occ.isMonthlyDate,
            isReplacement: false,
            replacementId: null
          });
        });
        getStudentReplacements(stu.id).forEach((rep) => {
          if (rep.date) {
            allEntries.push({
              student: stu,
              date: rep.date,
              time: rep.time || stu.lessonTime || '16:00',
              endTime: rep.endTime || '',
              duration: rep.duration || stu.lessonDuration || '45m',
              isException: false,
              isMonthlyDate: false,
              isReplacement: true,
              replacementId: rep.id
            });
          }
        });
      });

      allEntries.sort((a, b) => a.date.localeCompare(b.date) || (a.time || '99:99').localeCompare(b.time || '99:99'));
      const totalMinsAll = allEntries.reduce(
        (sum, e) => sum + computeDurationMinutesFromRange(e.time, e.endTime, e.duration),
        0
      );

      container.innerHTML = `
        <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <h2 class="text-base font-bold">All Scheduled Lessons (${yr})</h2>
              <span class="px-2.5 py-0.5 rounded-full bg-iosBlue/15 text-iosBlue dark:text-blue-400 text-xs font-bold">
                ${allEntries.length} ${allEntries.length === 1 ? 'Slot' : 'Slots'} • ${formatMinutesSpan(totalMinsAll)}
              </span>
            </div>
            <p class="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">All recurring series, specific dates, and replacements across ${yr}</p>
          </div>

          <div class="flex items-center gap-1 bg-slate-100 dark:bg-iosDarkElevated p-1 rounded-xl">
            <button type="button" data-schedule-scope="day"
              class="px-2.5 py-1 rounded-lg text-xs font-bold transition text-slate-600 dark:text-zinc-300">
              Selected Date
            </button>
            <button type="button" data-schedule-scope="all"
              class="px-2.5 py-1 rounded-lg text-xs font-bold transition bg-white dark:bg-iosDarkCard text-slate-900 dark:text-white shadow-2xs">
              All Dates
            </button>
          </div>
        </div>

        ${
          allEntries.length === 0
            ? `<div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/80 dark:border-zinc-800 space-y-1">
                <div class="text-sm font-bold">No scheduled lessons in ${yr}</div>
                <p class="text-xs text-slate-500 dark:text-zinc-400">Add a student or tap "+ Lesson" to schedule lessons.</p>
              </div>`
            : `<div class="space-y-2.5">
                ${allEntries.map((entry) => {
                  const stu = entry.student;
                  const rec = getRecord(stu.id, entry.date);
                  const rangeLabel = formatLessonTimeRange(entry.time, entry.endTime, entry.duration);
                  const durLabel = formatComputedDurationLabel(entry.time, entry.endTime, entry.duration);
                  const statusBadge =
                    rec.status === 'present'
                      ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosGreen/15 text-emerald-700 dark:text-iosGreen">Present</span>`
                      : rec.status === 'absent'
                        ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosRed/15 text-iosRed">Absent</span>`
                        : `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-iosDarkElevated text-slate-500 dark:text-zinc-400">Unmarked</span>`;

                  return `
                    <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 flex items-center justify-between gap-3">
                      <div class="space-y-0.5 min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap">
                          <span class="text-xs font-extrabold text-iosBlue dark:text-blue-400">${escapeHTML(formatDateWithDay(entry.date))}</span>
                          <span class="text-xs font-bold text-slate-700 dark:text-zinc-200">${escapeHTML(rangeLabel || 'Time TBD')}</span>
                          ${durLabel ? `<span class="text-[11px] text-slate-400">(${escapeHTML(durLabel)})</span>` : ''}
                          ${entry.isReplacement ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosOrange/15 text-iosOrange">Replacement</span>` : ''}
                          ${entry.isException ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosOrange/15 text-iosOrange">Modified</span>` : ''}
                          ${statusBadge}
                        </div>
                        <div class="text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHTML(stu.name)}</div>
                        <div class="text-xs text-slate-500 dark:text-zinc-400 truncate">${escapeHTML(stu.subject || 'Lesson')}${stu.grade ? ` • ${escapeHTML(stu.grade)}` : ''}</div>
                      </div>
                      <button type="button" data-jump-date="${escapeHTML(entry.date)}"
                        class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-iosDarkElevated text-xs font-bold hover:bg-slate-200 dark:hover:bg-zinc-700 transition shrink-0">
                        View Day
                      </button>
                    </div>
                  `;
                }).join('')}
              </div>`
        }
      `;

      container.querySelectorAll('[data-schedule-scope]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.scheduleScope = btn.getAttribute('data-schedule-scope') || 'day';
          renderAll();
        });
      });

      container.querySelectorAll('[data-jump-date]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const d = btn.getAttribute('data-jump-date');
          if (!d) return;
          state.selectedDate = d;
          state.rosterMonth = getYearMonth(d);
          state.rosterAllMonths = false;
          state.scheduleScope = 'day';
          syncMonthSlidersUI();
          renderAll();
        });
      });
      return;
    }

    const slots = getStudentsForDate(state.selectedDate);
    const totalMinutes = slots.reduce(
      (sum, s) => sum + computeDurationMinutesFromRange(s.time, s.endTime, s.duration),
      0
    );

    container.innerHTML = `
      <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div class="flex items-center gap-2 flex-wrap">
            <h2 class="text-base font-bold">Timetable for ${escapeHTML(formatDateWithDay(state.selectedDate))}</h2>
            <span class="px-2.5 py-0.5 rounded-full bg-iosBlue/15 text-iosBlue dark:text-blue-400 text-xs font-bold">
              ${slots.length} ${slots.length === 1 ? 'Slot' : 'Slots'} • ${formatMinutesSpan(totalMinutes)}
            </span>
          </div>
          <p class="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">Reflects recurring series, single-event exceptions, specific dates, and replacements</p>
        </div>

        <div class="flex items-center gap-1 bg-slate-100 dark:bg-iosDarkElevated p-1 rounded-xl">
          <button type="button" data-schedule-scope="day"
            class="px-2.5 py-1 rounded-lg text-xs font-bold transition bg-white dark:bg-iosDarkCard text-slate-900 dark:text-white shadow-2xs">
            Selected Date
          </button>
          <button type="button" data-schedule-scope="all"
            class="px-2.5 py-1 rounded-lg text-xs font-bold transition text-slate-600 dark:text-zinc-300">
            All Dates
          </button>
        </div>
      </div>

      ${
        slots.length === 0
          ? `<div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/80 dark:border-zinc-800 space-y-1">
              <div class="text-sm font-bold">No lessons scheduled on ${escapeHTML(formatDateWithDay(state.selectedDate))}</div>
              <p class="text-xs text-slate-500 dark:text-zinc-400">Select another date on the calendar above or switch to "All Dates".</p>
            </div>`
          : `<div class="space-y-2.5">
              ${slots.map((slot) => {
                const stu = slot.student;
                const rec = getRecord(stu.id, slot.date);
                const status = rec.status;
                const hasAnnotation = Boolean(rec.annotation);
                const activeYM = getYearMonth(slot.date);
                const payInfo = getPaymentInfo(stu.id, activeYM);
                const monthlyFeeVal = getEffectiveMonthlyFee(stu);
                const startFormatted = formatDotTime12h(slot.time);
                const rangeLabel = formatLessonTimeRange(slot.time, slot.endTime, slot.duration);
                const durLabel = formatComputedDurationLabel(slot.time, slot.endTime, slot.duration);

                return `
                  <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div class="flex items-start gap-3 min-w-0">
                      <div class="w-20 shrink-0 text-right pt-0.5">
                        <div class="text-sm font-extrabold text-iosBlue dark:text-blue-400">${escapeHTML(startFormatted || 'Time TBD')}</div>
                        ${slot.endTime ? `<div class="text-[11px] font-semibold text-slate-400">${escapeHTML(formatDotTime12h(slot.endTime))}</div>` : ''}
                      </div>
                      <div class="space-y-1 min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap">
                          ${rangeLabel ? `<span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-iosDarkElevated text-[11px] font-bold text-slate-700 dark:text-zinc-200">${escapeHTML(rangeLabel)}${durLabel ? ` (${escapeHTML(durLabel)})` : ''}</span>` : ''}
                          ${slot.isReplacement ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosOrange/15 text-iosOrange">Replacement</span>` : ''}
                          ${slot.isException ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosOrange/15 text-iosOrange">Modified Event</span>` : ''}
                          ${monthlyFeeVal > 0 ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${payInfo.paid ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen' : 'bg-iosPurple/15 text-iosPurple'}">${payInfo.paid ? 'Paid' : 'Unpaid'}</span>` : ''}
                          <span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${
                            status === 'present'
                              ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen'
                              : status === 'absent'
                                ? 'bg-iosRed/15 text-iosRed'
                                : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-500 dark:text-zinc-400'
                          }">${status === 'present' ? 'Present' : status === 'absent' ? 'Absent' : 'Unmarked'}</span>
                        </div>
                        <div class="text-base font-bold text-slate-900 dark:text-white truncate">${escapeHTML(stu.name)}</div>
                        <div class="text-xs text-slate-500 dark:text-zinc-400">${escapeHTML(stu.subject || 'Lesson')}${stu.grade ? ` • ${escapeHTML(stu.grade)}` : ''}</div>
                      </div>
                    </div>

                    <div class="flex items-center gap-1.5 self-end sm:self-center shrink-0 flex-wrap">
                      <button type="button" data-sched-status="present" data-id="${escapeHTML(stu.id)}" data-date="${escapeHTML(slot.date)}"
                        class="px-3 py-1.5 rounded-xl text-xs font-bold transition ${status === 'present' ? 'bg-iosGreen text-white' : 'bg-slate-100 dark:bg-iosDarkElevated'}">
                        Present
                      </button>
                      <button type="button" data-sched-status="absent" data-id="${escapeHTML(stu.id)}" data-date="${escapeHTML(slot.date)}"
                        class="px-3 py-1.5 rounded-xl text-xs font-bold transition ${status === 'absent' ? 'bg-iosRed text-white' : 'bg-slate-100 dark:bg-iosDarkElevated'}">
                        Absent
                      </button>
                      <button type="button" data-sched-replace="1" data-id="${escapeHTML(stu.id)}" data-date="${escapeHTML(slot.date)}"
                        class="px-3 py-1.5 rounded-xl text-xs font-bold bg-iosOrange/15 text-iosOrange hover:bg-iosOrange/25 transition">
                        Replace
                      </button>
                      <button type="button" data-sched-annotate="1" data-id="${escapeHTML(stu.id)}" data-date="${escapeHTML(slot.date)}"
                        class="px-3 py-1.5 rounded-xl text-xs font-bold transition ${hasAnnotation ? 'bg-iosPurple text-white' : 'bg-slate-100 dark:bg-iosDarkElevated'}">
                        ${hasAnnotation ? 'View Notes' : 'Write Notes'}
                      </button>
                      <button type="button" data-sched-edit="1" data-id="${escapeHTML(stu.id)}" data-date="${escapeHTML(slot.date)}"
                        class="p-2 rounded-xl bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300 hover:text-iosBlue transition" title="Edit Lesson">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                          <path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                        </svg>
                      </button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>`
      }
    `;

    container.querySelectorAll('[data-schedule-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.scheduleScope = btn.getAttribute('data-schedule-scope') || 'day';
        renderAll();
      });
    });

    container.querySelectorAll('[data-sched-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setRecordStatus(btn.getAttribute('data-id'), btn.getAttribute('data-date'), btn.getAttribute('data-sched-status'));
      });
    });

    container.querySelectorAll('[data-sched-replace]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openReplacementModal(btn.getAttribute('data-id'), btn.getAttribute('data-date'));
      });
    });

    container.querySelectorAll('[data-sched-annotate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openAnnotationModal('lesson', btn.getAttribute('data-id'), btn.getAttribute('data-date'), null);
      });
    });

    container.querySelectorAll('[data-sched-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openStudentModal(btn.getAttribute('data-id'), btn.getAttribute('data-date'));
      });
    });
  }

  // =========================================================================
  // Rendering: Fees Tab (Filtered by Month Slider, Not Day-to-Day)
  // =========================================================================
  function renderPaymentView() {
    const container = document.getElementById('paymentViewContainer');
    const activeYM = getActiveMonthYearMonth();
    const monthTitle = formatMonthReadable(activeYM);

    let totalExpected = 0;
    let totalPaid = 0;
    let totalUnpaid = 0;
    let paidStudentsCount = 0;

    state.students.forEach((stu) => {
      const fee = getEffectiveMonthlyFee(stu);
      const info = getPaymentInfo(stu.id, activeYM);
      totalExpected += fee;
      if (info.paid) {
        totalPaid += fee;
        paidStudentsCount++;
      } else {
        totalUnpaid += fee;
      }
    });

    const unpaidStudentsCount = Math.max(0, state.students.length - paidStudentsCount);

    const gradeRowsHtml = state.gradeFees.length === 0
      ? `<p class="text-xs text-slate-500 dark:text-zinc-400">No grades added yet. Tap "+ Add Grade" to set grade names and monthly RM fees.</p>`
      : state.gradeFees.map((g) => `
          <div class="grid grid-cols-12 gap-2 items-center">
            <input type="text" data-grade-id="${escapeHTML(g.id)}" data-grade-field="name"
              value="${escapeHTML(g.name)}" placeholder="Grade (e.g., Grade 5)"
              class="col-span-6 px-3 py-2 rounded-xl bg-slate-100 dark:bg-iosDarkElevated text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-iosBlue" />
            <div class="col-span-4 relative">
              <span class="text-[11px] font-bold text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2">RM</span>
              <input type="number" min="0" step="0.5" data-grade-id="${escapeHTML(g.id)}" data-grade-field="amount"
                value="${g.amount > 0 ? escapeHTML(String(g.amount)) : ''}" placeholder="0"
                class="w-full pl-8 pr-2.5 py-2 rounded-xl bg-slate-100 dark:bg-iosDarkElevated text-xs font-bold focus:outline-none focus:ring-2 focus:ring-iosBlue" />
            </div>
            <button type="button" data-delete-grade="${escapeHTML(g.id)}"
              class="col-span-2 py-2 rounded-xl bg-iosRed/12 text-iosRed text-xs font-bold hover:bg-iosRed/20 transition">
              Del
            </button>
          </div>
        `).join('');

    const studentRowsHtml = state.students.length === 0
      ? `<div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/80 dark:border-zinc-800">
          <div class="text-sm font-bold">No students to track fees for</div>
        </div>`
      : state.students.map((stu) => {
          const fee = getEffectiveMonthlyFee(stu);
          const info = getPaymentInfo(stu.id, activeYM);
          const gradeAutoHint = (!stu.monthlyFee || Number(stu.monthlyFee) <= 0) && getGradeFeeEntry(stu.grade)
            ? ` <span class="text-[11px] text-slate-400">(Grade rate)</span>`
            : '';

          return `
            <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border ${info.paid ? 'border-iosGreen/45' : 'border-slate-200/80 dark:border-zinc-800'} flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="space-y-0.5 min-w-0">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="text-base font-bold text-slate-900 dark:text-white">${escapeHTML(stu.name)}</span>
                  <span class="px-2 py-0.5 rounded-lg bg-iosBlue/12 text-iosBlue dark:text-blue-400 text-xs font-semibold">${escapeHTML(stu.subject || 'Lesson')}</span>
                  ${stu.grade ? `<span class="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-iosDarkElevated text-xs font-bold">${escapeHTML(stu.grade)}</span>` : ''}
                  <span class="px-2 py-0.5 rounded-lg bg-iosPurple/15 text-iosPurple text-xs font-extrabold">${escapeHTML(formatRM(fee))}/mo</span>${gradeAutoHint}
                </div>
                <div class="text-xs ${info.paid ? 'text-emerald-600 dark:text-iosGreen font-semibold' : 'text-slate-500 dark:text-zinc-400'}">
                  ${info.paid ? `Paid for ${escapeHTML(monthTitle)}${info.paidDate ? ` on ${escapeHTML(formatDateWithDay(info.paidDate))}` : ''}` : `Not yet paid for ${escapeHTML(monthTitle)}`}
                </div>
              </div>

              <div class="flex items-center gap-2 flex-wrap sm:justify-end">
                <button type="button" data-pay-toggle="${escapeHTML(stu.id)}"
                  class="px-3.5 py-2 rounded-xl text-xs font-bold transition active:scale-95 ${
                    info.paid
                      ? 'bg-iosGreen text-white'
                      : 'bg-iosRed/15 text-iosRed hover:bg-iosRed/25'
                  }">
                  ${info.paid ? 'Paid' : 'Mark Paid'}
                </button>

                <label class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-iosDarkElevated text-xs font-semibold">
                  <span class="text-slate-500 dark:text-zinc-400">Paid Date:</span>
                  <input type="date" data-pay-date="${escapeHTML(stu.id)}" value="${escapeHTML(info.paidDate)}"
                    class="bg-transparent text-xs font-bold focus:outline-none" />
                </label>
              </div>
            </div>
          `;
        }).join('');

    container.innerHTML = `
      <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h2 class="text-sm font-bold">Grade Fee Amounts (Custom)</h2>
            <p class="text-xs text-slate-500 dark:text-zinc-400">Write your grades and monthly RM fees — selectable inside the student menu</p>
          </div>
          <button type="button" id="addGradeFeeBtn"
            class="px-3 py-1.5 rounded-xl bg-iosBlue text-white text-xs font-bold hover:bg-blue-600 transition shrink-0">
            + Add Grade
          </button>
        </div>
        <div id="gradeFeeRowsList" class="space-y-2">
          ${gradeRowsHtml}
        </div>
      </div>

      <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 class="text-base font-bold">${escapeHTML(monthTitle)} Fee Payments</h2>
            <p class="text-xs text-slate-500 dark:text-zinc-400">Filtered by month slider • Toggle Paid / Unpaid and record payment date</p>
          </div>
          <button type="button" id="exportMonthFeesCsvBtn"
            class="px-3 py-1.5 rounded-xl bg-iosGreen text-white text-xs font-bold hover:opacity-95 transition">
            Export ${escapeHTML(monthTitle)} CSV
          </button>
        </div>

        <div class="grid grid-cols-3 gap-2">
          <div class="p-3 rounded-2xl bg-iosGreen/10 border border-iosGreen/25 text-center">
            <div class="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-iosGreen">Paid</div>
            <div class="text-xs sm:text-sm font-extrabold text-emerald-700 dark:text-iosGreen mt-0.5">${paidStudentsCount}/${state.students.length} • ${escapeHTML(formatRM(totalPaid))}</div>
          </div>
          <div class="p-3 rounded-2xl bg-iosRed/10 border border-iosRed/25 text-center">
            <div class="text-[10px] font-bold uppercase tracking-wider text-iosRed">Unpaid</div>
            <div class="text-xs sm:text-sm font-extrabold text-iosRed mt-0.5">${unpaidStudentsCount} • ${escapeHTML(formatRM(totalUnpaid))}</div>
          </div>
          <div class="p-3 rounded-2xl bg-slate-100 dark:bg-iosDarkElevated text-center">
            <div class="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400">Expected</div>
            <div class="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white mt-0.5">${escapeHTML(formatRM(totalExpected))}</div>
          </div>
        </div>
      </div>

      <div class="space-y-2.5">
        ${studentRowsHtml}
      </div>
    `;

    document.getElementById('addGradeFeeBtn')?.addEventListener('click', () => {
      state.gradeFees.push({ id: generateId(), name: '', amount: 0 });
      scheduleSave();
      renderPaymentView();
    });

    container.querySelectorAll('[data-grade-id]').forEach((input) => {
      input.addEventListener('input', (e) => {
        const gId = e.target.getAttribute('data-grade-id');
        const field = e.target.getAttribute('data-grade-field');
        const entry = state.gradeFees.find((g) => g.id === gId);
        if (!entry) return;
        if (field === 'name') {
          entry.name = e.target.value;
        } else if (field === 'amount') {
          entry.amount = Math.max(0, parseFloat(e.target.value) || 0);
        }
        scheduleSave();
        updateStatsOnly();
      });
    });

    container.querySelectorAll('[data-delete-grade]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gId = btn.getAttribute('data-delete-grade');
        state.gradeFees = state.gradeFees.filter((g) => g.id !== gId);
        scheduleSave();
        renderPaymentView();
        showToast('Grade fee removed');
      });
    });

    document.getElementById('exportMonthFeesCsvBtn')?.addEventListener('click', () => {
      exportMonthlyReportCSV(activeYM);
    });

    container.querySelectorAll('[data-pay-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        togglePaymentStatus(btn.getAttribute('data-pay-toggle'), activeYM);
      });
    });

    container.querySelectorAll('[data-pay-date]').forEach((input) => {
      input.addEventListener('change', (e) => {
        setPaymentDate(e.target.getAttribute('data-pay-date'), activeYM, e.target.value);
      });
    });
  }

  function renderAll() {
    invalidateOccurrenceCache();
    renderHeaderAndFilters();
    updateStatsOnly();
    renderReplacementQueue();
    if (state.viewMode === 'roster') {
      renderStudentList();
    } else if (state.viewMode === 'schedule') {
      renderScheduleView();
    } else if (state.viewMode === 'payment') {
      renderPaymentView();
    }
  }

  // =========================================================================
  // Modals: Edit Lesson (Single Grade, dd/mm/yyyy Date, Stacked Times,
  // Single-Lesson Delete) & Add Lesson Modal (+ Lesson Button)
  // =========================================================================
  function populateGradeSelect(selectedGrade) {
    const select = document.getElementById('studentGradeSelect');
    const gradeInput = document.getElementById('studentGradeInput');
    const options = state.gradeFees
      .map((g) => (g.name || '').trim())
      .filter(Boolean);

    select.innerHTML = `<option value="">-- Select Grade --</option>` +
      options.map((gName) => `<option value="${escapeHTML(gName)}">${escapeHTML(gName)}</option>`).join('');

    const matched = options.find((o) => o.toLowerCase() === String(selectedGrade || '').trim().toLowerCase());
    if (matched) {
      select.value = matched;
      gradeInput.value = matched;
    } else {
      select.value = '';
      gradeInput.value = selectedGrade || '';
    }
  }

  function buildSlotRowsHTML(containerId, countId, titleId, yearMonth, slotsArray = [], attrPrefix = 'monthly') {
    const container = document.getElementById(containerId);
    const countEl = document.getElementById(countId);
    const titleEl = document.getElementById(titleId);

    const safeYM = yearMonth || getActiveMonthYearMonth();
    const [y, m] = safeYM.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    const minDate = `${safeYM}-01`;
    const maxDate = `${safeYM}-${String(lastDay).padStart(2, '0')}`;

    if (titleEl) {
      titleEl.textContent = `Specific Lesson Dates & Times (${formatMonthReadable(safeYM).toUpperCase()})`;
    }

    const existing = Array.isArray(slotsArray) && slotsArray.length > 0
      ? slotsArray.map(normalizeMonthSlotItem)
      : [{ date: '', startTime: '', endTime: '', duration: '', time: '' }];

    if (countEl) {
      countEl.textContent = String(existing.length);
    }

    container.innerHTML = existing.map((slot, idx) => `
      <div class="p-2.5 rounded-xl bg-white dark:bg-iosDarkCard border border-slate-200/80 dark:border-zinc-700 space-y-2" data-${attrPrefix}-slot-card>
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-extrabold text-iosBlue dark:text-blue-400">#${idx + 1}</span>
          <input type="date" data-${attrPrefix}-date min="${minDate}" max="${maxDate}" value="${escapeHTML(slot.date || '')}"
            class="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-iosDarkElevated text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-iosBlue" />
        </div>
        <div class="grid grid-cols-2 gap-2">
          <div>
            <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">Start Time</label>
            <input type="time" data-${attrPrefix}-start value="${escapeHTML(slot.startTime || '')}"
              class="w-full px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-iosDarkElevated text-xs font-medium focus:outline-none focus:ring-2 focus:ring-iosBlue" />
          </div>
          <div>
            <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">End Time</label>
            <input type="time" data-${attrPrefix}-end value="${escapeHTML(slot.endTime || '')}"
              class="w-full px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-iosDarkElevated text-xs font-medium focus:outline-none focus:ring-2 focus:ring-iosBlue" />
          </div>
        </div>
      </div>
    `).join('');
  }

  function renderMonthlyDateSlots(yearMonth, slotsArray = []) {
    buildSlotRowsHTML('monthlyLessonDateInputs', 'monthlySlotCountDisplay', 'monthlyDatesEditorTitle', yearMonth, slotsArray, 'monthly');
  }

  function collectSlotRowsFromContainer(containerSelector, attrPrefix = 'monthly') {
    const cards = Array.from(document.querySelectorAll(`${containerSelector} [data-${attrPrefix}-slot-card]`));
    const collected = [];
    cards.forEach((card) => {
      const dateVal = (card.querySelector(`[data-${attrPrefix}-date]`)?.value || '').trim();
      const startVal = (card.querySelector(`[data-${attrPrefix}-start]`)?.value || '').trim();
      const endVal = (card.querySelector(`[data-${attrPrefix}-end]`)?.value || '').trim();
      if (dateVal || startVal || endVal) {
        const computedDur = (startVal && endVal)
          ? `${computeDurationMinutesFromRange(startVal, endVal, '45m')}m`
          : '';
        collected.push({
          date: dateVal,
          startTime: startVal,
          endTime: endVal,
          duration: computedDur,
          time: startVal
        });
      }
    });
    return collected;
  }

  function collectMonthlyDateSlotsFromUI() {
    return collectSlotRowsFromContainer('#monthlyLessonDateInputs', 'monthly');
  }

  function isEditLessonInstanceMode() {
    return Boolean(document.getElementById('editStudentId').value && document.getElementById('editInstanceDate').value);
  }

  function syncStudentModalLayout() {
    const isEditLesson = isEditLessonInstanceMode();
    const isEditingStudent = Boolean(document.getElementById('editStudentId').value) && !isEditLesson;
    const mode = document.getElementById('studentScheduleModeSelect').value;
    const isMonthly = mode === 'monthly_dates';

    document.getElementById('recurringScopeBox').classList.toggle('hidden', !isEditLesson || isMonthly);
    document.getElementById('studentSubjectFieldGroup').classList.toggle('hidden', isEditLesson);
    document.getElementById('studentFeesRow').classList.toggle('hidden', isEditLesson);
    document.getElementById('studentProfileScheduleGroup').classList.toggle('hidden', isEditLesson);
    document.getElementById('editLessonDateAndTimeGroup').classList.toggle('hidden', !isEditLesson);

    const subjectGradeRow = document.getElementById('subjectAndGradeRow');
    subjectGradeRow.className = isEditLesson ? 'grid grid-cols-1 gap-2.5' : 'grid grid-cols-1 sm:grid-cols-2 gap-2.5';

    const gradeSelect = document.getElementById('studentGradeSelect');
    const gradeInput = document.getElementById('studentGradeInput');
    if (isEditLesson) {
      gradeSelect.classList.add('hidden');
      gradeInput.classList.remove('mt-1.5');
      gradeInput.placeholder = 'e.g., Grade 1';
    } else {
      gradeSelect.classList.remove('hidden');
      gradeInput.classList.add('mt-1.5');
      gradeInput.placeholder = 'Or type grade (e.g., Grade 5)';
    }

    document.getElementById('studentNotesLabel').textContent = (isEditLesson || isEditingStudent) ? 'Lesson notes' : 'Student Notes';
    document.getElementById('deleteStudentBtn').textContent = isEditLesson ? 'Delete Lesson' : 'Delete';

    if (!isEditLesson) {
      document.getElementById('recurringDayFieldWrapper').classList.toggle('hidden', isMonthly);
      document.getElementById('recurringTimingRow').classList.toggle('hidden', isMonthly);
      document.getElementById('monthlyDatesEditorBox').classList.toggle('hidden', !isMonthly);
    }
  }

  function openStudentModal(studentId = null, instanceDateISO = null) {
    const modal = document.getElementById('studentModal');
    const title = document.getElementById('studentModalTitle');
    const deleteBtn = document.getElementById('deleteStudentBtn');
    const activeYM = getActiveMonthYearMonth();

    document.getElementById('editStudentId').value = studentId || '';
    document.getElementById('editInstanceDate').value = instanceDateISO || '';

    if (studentId) {
      const stu = state.students.find((s) => s.id === studentId);
      if (!stu) return;

      const occ = instanceDateISO ? getOccurrenceOnDate(stu, instanceDateISO) : null;
      title.textContent = instanceDateISO ? `Edit Lesson (${formatShortDate(instanceDateISO)})` : 'Edit Student';
      deleteBtn.classList.remove('hidden');

      if (instanceDateISO) {
        document.getElementById('recurringScopeDateLabel').textContent = formatDateWithDay(instanceDateISO);
        document.getElementById('scopeFollowingEvents').checked = true;
        document.getElementById('editLessonDateDisplayInput').value = formatDateDDMMYYYY(instanceDateISO);
        document.getElementById('editLessonDatePicker').value = instanceDateISO;
        document.getElementById('editLessonStartTimeInput').value = occ?.time ?? stu.lessonTime ?? '';
        document.getElementById('editLessonEndTimeInput').value = occ?.endTime ?? stu.lessonEndTime ?? '';
      }

      document.getElementById('studentNameInput').value = stu.name || '';
      document.getElementById('studentSubjectInput').value = occ?.subject || stu.subject || '';
      populateGradeSelect(stu.grade || '');
      document.getElementById('studentMonthlyFeeInput').value = stu.monthlyFee !== '' ? stu.monthlyFee : '';
      document.getElementById('studentLessonFeeInput').value = stu.lessonFee !== '' ? stu.lessonFee : '';
      document.getElementById('studentScheduleModeSelect').value = stu.scheduleMode || 'recurring';

      const targetDay = instanceDateISO ? getShortWeekday(instanceDateISO) : (stu.lessonDay || 'Sat');
      document.getElementById('studentDaySelect').value = occ?.lessonDay || targetDay;
      document.getElementById('studentTimeInput').value = occ?.time ?? stu.lessonTime ?? '';
      document.getElementById('studentEndTimeInput').value = occ?.endTime ?? stu.lessonEndTime ?? '';
      document.getElementById('studentNotesInput').value = occ?.notes !== undefined ? occ.notes : (stu.notes || '');

      const monthForEditor = instanceDateISO ? getYearMonth(instanceDateISO) : activeYM;
      document.getElementById('monthlyScheduleMonthInput').value = monthForEditor;
      renderMonthlyDateSlots(monthForEditor, stu.monthlySchedules?.[monthForEditor] || []);
    } else {
      title.textContent = 'Add Student';
      deleteBtn.classList.add('hidden');

      document.getElementById('studentNameInput').value = '';
      document.getElementById('studentSubjectInput').value = '';
      populateGradeSelect('');
      document.getElementById('studentMonthlyFeeInput').value = '';
      document.getElementById('studentLessonFeeInput').value = '';
      document.getElementById('studentScheduleModeSelect').value = 'recurring';
      document.getElementById('studentDaySelect').value = getShortWeekday(state.selectedDate);
      document.getElementById('studentTimeInput').value = '';
      document.getElementById('studentEndTimeInput').value = '';
      document.getElementById('studentNotesInput').value = '';
      document.getElementById('monthlyScheduleMonthInput').value = activeYM;
      renderMonthlyDateSlots(activeYM, []);
    }

    syncStudentModalLayout();
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.getElementById('studentNameInput').focus();
  }

  function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }

  function saveStudentFromModal(e) {
    e.preventDefault();
    const name = document.getElementById('studentNameInput').value.trim();
    if (!name) {
      showToast('Please enter student name');
      return;
    }

    const editId = document.getElementById('editStudentId').value;
    const instanceDateISO = document.getElementById('editInstanceDate').value;
    const isEditLesson = Boolean(editId && instanceDateISO);

    const grade = (document.getElementById('studentGradeInput').value || document.getElementById('studentGradeSelect').value || '').trim();
    const notes = document.getElementById('studentNotesInput').value.trim();

    invalidateOccurrenceCache();

    if (isEditLesson) {
      const stu = state.students.find((s) => s.id === editId);
      if (!stu) return;

      const rawDmy = document.getElementById('editLessonDateDisplayInput').value.trim();
      const pickerISO = document.getElementById('editLessonDatePicker').value;
      const parsedDateISO = parseDDMMYYYYToISO(rawDmy) || pickerISO || instanceDateISO;
      if (!parsedDateISO) {
        showToast('Enter valid date in dd/mm/yyyy format');
        return;
      }

      const lessonTime = document.getElementById('editLessonStartTimeInput').value;
      const lessonEndTime = document.getElementById('editLessonEndTimeInput').value;
      const timeErr = validateSameDayEndTime(lessonTime, lessonEndTime, 'Lesson');
      if (timeErr) {
        showToast(timeErr);
        return;
      }

      const computedDuration = (lessonTime && lessonEndTime)
        ? `${computeDurationMinutesFromRange(lessonTime, lessonEndTime, '45m')}m`
        : '45m';
      const newDay = getShortWeekday(parsedDateISO);

      stu.name = name;
      stu.grade = grade;

      if (stu.scheduleMode === 'monthly_dates') {
        const ym = getYearMonth(parsedDateISO);
        if (!stu.monthlySchedules) stu.monthlySchedules = {};
        const list = Array.isArray(stu.monthlySchedules[ym]) ? [...stu.monthlySchedules[ym]] : [];
        const normList = list.map(normalizeMonthSlotItem);
        const idx = normList.findIndex((item) => item.date === instanceDateISO);
        const updatedSlot = {
          date: parsedDateISO,
          startTime: lessonTime,
          endTime: lessonEndTime,
          duration: computedDuration,
          time: lessonTime
        };
        if (idx >= 0) normList[idx] = updatedSlot;
        else normList.push(updatedSlot);
        stu.monthlySchedules[ym] = normList;
        stu.notes = notes;
        state.selectedDate = parsedDateISO;
        state.rosterMonth = ym;
        state.rosterAllMonths = false;
        showToast(`Updated lesson on ${formatDateDDMMYYYY(parsedDateISO)}`);
      } else {
        const scopeEl = document.querySelector('input[name="recurringEditScope"]:checked');
        const scope = scopeEl ? scopeEl.value : 'following';
        applyRecurringLessonChange(stu.id, instanceDateISO, scope, {
          lessonDay: newDay,
          lessonTime,
          lessonEndTime,
          lessonDuration: computedDuration,
          subject: stu.subject,
          notes,
          movedDate: scope === 'this_event' ? parsedDateISO : ''
        });
      }

      if (lessonTime) {
        const overlaps = findSameDayOverlaps(parsedDateISO, lessonTime, lessonEndTime, stu.id);
        if (overlaps.length > 0) {
          setTimeout(() => showToast(`Overlap on ${formatDateDDMMYYYY(parsedDateISO)}: ${overlaps[0]}`), 250);
        }
      }

      scheduleSave();
      closeModal('studentModal');
      renderAll();
      return;
    }

    const subject = document.getElementById('studentSubjectInput').value.trim() || 'Lesson';
    const monthlyFeeRaw = document.getElementById('studentMonthlyFeeInput').value;
    const lessonFeeRaw = document.getElementById('studentLessonFeeInput').value;
    const monthlyFee = monthlyFeeRaw !== '' ? Math.max(0, parseFloat(monthlyFeeRaw) || 0) : '';
    const lessonFee = lessonFeeRaw !== '' ? Math.max(0, parseFloat(lessonFeeRaw) || 0) : '';

    const scheduleMode = document.getElementById('studentScheduleModeSelect').value;
    const isMonthly = scheduleMode === 'monthly_dates';
    const lessonDay = document.getElementById('studentDaySelect').value;
    const lessonTime = document.getElementById('studentTimeInput').value;
    const lessonEndTime = document.getElementById('studentEndTimeInput').value;

    const editorYM = document.getElementById('monthlyScheduleMonthInput').value || getActiveMonthYearMonth();
    const collectedMonthSlots = collectMonthlyDateSlotsFromUI();

    if (isMonthly) {
      for (let i = 0; i < collectedMonthSlots.length; i++) {
        const s = collectedMonthSlots[i];
        const err = validateSameDayEndTime(s.startTime, s.endTime, `Date #${i + 1}`);
        if (err) {
          showToast(err);
          return;
        }
      }
    } else {
      const err = validateSameDayEndTime(lessonTime, lessonEndTime, 'Lesson');
      if (err) {
        showToast(err);
        return;
      }
    }

    const computedDuration = (lessonTime && lessonEndTime)
      ? `${computeDurationMinutesFromRange(lessonTime, lessonEndTime, '45m')}m`
      : '45m';

    if (editId) {
      const stu = state.students.find((s) => s.id === editId);
      if (!stu) return;

      stu.name = name;
      stu.subject = subject;
      stu.grade = grade;
      stu.monthlyFee = monthlyFee;
      stu.lessonFee = lessonFee;
      stu.scheduleMode = scheduleMode;
      stu.isRecurring = !isMonthly;
      stu.notes = notes;

      if (isMonthly) {
        if (!stu.monthlySchedules) stu.monthlySchedules = {};
        stu.monthlySchedules[editorYM] = collectedMonthSlots;
        const firstSlot = collectedMonthSlots[0];
        if (firstSlot?.date) stu.lessonDay = getShortWeekday(firstSlot.date);
        if (firstSlot?.startTime) stu.lessonTime = firstSlot.startTime;
        if (firstSlot?.endTime) stu.lessonEndTime = firstSlot.endTime;
        if (firstSlot?.duration) stu.lessonDuration = firstSlot.duration;
        showToast(`Saved ${collectedMonthSlots.length} specific date(s) for ${formatMonthReadable(editorYM)}`);
      } else {
        stu.lessonDay = lessonDay;
        stu.lessonTime = lessonTime;
        stu.lessonEndTime = lessonEndTime;
        stu.lessonDuration = computedDuration;
        stu.seriesList = [{
          id: generateId(),
          startDate: `${state.viewingYear || new Date().getFullYear()}-01-01`,
          endDate: '',
          lessonDay,
          lessonTime,
          lessonEndTime,
          lessonDuration: computedDuration,
          subject,
          notes,
          exceptions: {}
        }];
        showToast('Student updated');
      }
    } else {
      const yr = Number(state.viewingYear || new Date().getFullYear());
      const monthlySchedules = {};
      if (isMonthly && collectedMonthSlots.length > 0) {
        monthlySchedules[editorYM] = collectedMonthSlots;
      }
      const firstSlot = collectedMonthSlots[0];

      const newStudent = {
        id: generateId(),
        name,
        subject,
        grade,
        monthlyFee,
        lessonFee,
        scheduleMode,
        isRecurring: !isMonthly,
        monthlySchedules,
        deletedMonthlyDates: [],
        seriesList: isMonthly
          ? []
          : [{
              id: generateId(),
              startDate: `${yr}-01-01`,
              endDate: '',
              lessonDay,
              lessonTime,
              lessonEndTime,
              lessonDuration: computedDuration,
              subject,
              notes,
              exceptions: {}
            }],
        lessonDay: isMonthly && firstSlot?.date ? getShortWeekday(firstSlot.date) : lessonDay,
        lessonTime: isMonthly && firstSlot?.startTime ? firstSlot.startTime : lessonTime,
        lessonEndTime: isMonthly && firstSlot?.endTime ? firstSlot.endTime : lessonEndTime,
        lessonDuration: isMonthly && firstSlot?.duration ? firstSlot.duration : computedDuration,
        notes
      };

      state.students.push(newStudent);
      showToast('Student added');
    }

    scheduleSave();
    closeModal('studentModal');
    renderAll();
  }

  // =========================================================================
  // Add Lesson Modal (+ Lesson Button)
  // =========================================================================
  function syncAddLessonStudentInfo() {
    const stuId = document.getElementById('addLessonStudentSelect').value;
    const stu = state.students.find((s) => s.id === stuId);
    const subjEl = document.getElementById('addLessonSubjectInfo');
    const gradeEl = document.getElementById('addLessonGradeInfo');

    if (!stu) {
      subjEl.textContent = '—';
      gradeEl.textContent = '—';
      return;
    }

    subjEl.textContent = stu.subject || 'Lesson';
    gradeEl.textContent = stu.grade || 'Not set';
  }

  function syncAddLessonScheduleUI() {
    const mode = document.getElementById('addLessonScheduleModeSelect').value;
    const isSelectDates = mode === 'monthly_dates';
    document.getElementById('addLessonDayFieldWrapper').classList.toggle('hidden', isSelectDates);
    document.getElementById('addLessonRecurringTimingRow').classList.toggle('hidden', isSelectDates);
    document.getElementById('addLessonDatesEditorBox').classList.toggle('hidden', !isSelectDates);
  }

  function openAddLessonModal() {
    if (state.students.length === 0) {
      showToast('Add a student via "+ Student" first');
      return;
    }

    const select = document.getElementById('addLessonStudentSelect');
    select.innerHTML = state.students
      .map((s) => `<option value="${escapeHTML(s.id)}">${escapeHTML(s.name)}</option>`)
      .join('');

    const firstStu = state.students[0];
    select.value = firstStu.id;
    syncAddLessonStudentInfo();

    const activeYM = getActiveMonthYearMonth();
    document.getElementById('addLessonScheduleModeSelect').value = 'recurring';
    document.getElementById('addLessonDaySelect').value = firstStu.lessonDay || getShortWeekday(state.selectedDate);
    document.getElementById('addLessonStartTimeInput').value = firstStu.lessonTime || '';
    document.getElementById('addLessonEndTimeInput').value = firstStu.lessonEndTime || '';
    document.getElementById('addLessonMonthInput').value = activeYM;
    document.getElementById('addLessonNotesInput').value = '';

    buildSlotRowsHTML(
      'addLessonDateInputs',
      'addLessonSlotCountDisplay',
      'addLessonDatesTitle',
      activeYM,
      firstStu.monthlySchedules?.[activeYM] || [],
      'addlesson'
    );

    syncAddLessonScheduleUI();
    const modal = document.getElementById('addLessonModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  function saveLessonFromAddModal(e) {
    e.preventDefault();
    const stuId = document.getElementById('addLessonStudentSelect').value;
    const stu = state.students.find((s) => s.id === stuId);
    if (!stu) {
      showToast('Please select a student');
      return;
    }

    const mode = document.getElementById('addLessonScheduleModeSelect').value;
    const isSelectDates = mode === 'monthly_dates';
    const lessonDay = document.getElementById('addLessonDaySelect').value;
    const startTime = document.getElementById('addLessonStartTimeInput').value;
    const endTime = document.getElementById('addLessonEndTimeInput').value;
    const notes = document.getElementById('addLessonNotesInput').value.trim();
    const editorYM = document.getElementById('addLessonMonthInput').value || getActiveMonthYearMonth();
    const collectedSlots = collectSlotRowsFromContainer('#addLessonDateInputs', 'addlesson');

    if (isSelectDates) {
      for (let i = 0; i < collectedSlots.length; i++) {
        const s = collectedSlots[i];
        const err = validateSameDayEndTime(s.startTime, s.endTime, `Date #${i + 1}`);
        if (err) {
          showToast(err);
          return;
        }
      }
    } else {
      const err = validateSameDayEndTime(startTime, endTime, 'Lesson');
      if (err) {
        showToast(err);
        return;
      }
    }

    invalidateOccurrenceCache();
    stu.scheduleMode = mode;
    stu.isRecurring = !isSelectDates;
    if (notes) stu.notes = notes;

    const computedDur = (startTime && endTime)
      ? `${computeDurationMinutesFromRange(startTime, endTime, '45m')}m`
      : (stu.lessonDuration || '45m');

    if (isSelectDates) {
      if (!stu.monthlySchedules) stu.monthlySchedules = {};
      stu.monthlySchedules[editorYM] = collectedSlots;
      stu.deletedMonthlyDates = (stu.deletedMonthlyDates || []).filter(
        (d) => !collectedSlots.some((slot) => slot.date === d)
      );
      const firstSlot = collectedSlots[0];
      if (firstSlot?.date) stu.lessonDay = getShortWeekday(firstSlot.date);
      if (firstSlot?.startTime) stu.lessonTime = firstSlot.startTime;
      if (firstSlot?.endTime) stu.lessonEndTime = firstSlot.endTime;
      if (firstSlot?.duration) stu.lessonDuration = firstSlot.duration;
      showToast(`Added ${collectedSlots.length} lesson date(s) for ${stu.name}`);
    } else {
      const yr = Number(state.viewingYear || new Date().getFullYear());
      const seriesList = normalizeSeriesList(stu);
      seriesList.push({
        id: generateId(),
        startDate: `${yr}-01-01`,
        endDate: '',
        lessonDay,
        lessonTime: startTime,
        lessonEndTime: endTime,
        lessonDuration: computedDur,
        subject: stu.subject || 'Lesson',
        notes: notes || stu.notes || '',
        exceptions: {}
      });
      stu.seriesList = seriesList;
      stu.lessonDay = lessonDay;
      stu.lessonTime = startTime;
      stu.lessonEndTime = endTime;
      stu.lessonDuration = computedDur;
      showToast(`Added weekly ${getFullDayName(lessonDay).toLowerCase()} lessons for ${stu.name}`);
    }

    scheduleSave();
    closeModal('addLessonModal');
    renderAll();
  }

  function openReplacementModal(studentId, preferredMissedDate = null) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    document.getElementById('replacementStudentId').value = stu.id;
    document.getElementById('replacementModalTitle').textContent = `Replacement — ${stu.name}`;
    document.getElementById('replacementModalSubtitle').textContent = `${stu.subject || 'Lesson'}${stu.grade ? ` • ${stu.grade}` : ''}`;

    const stats = getReplacementStats(stu);
    document.getElementById('replacementPoolSummary').innerHTML = `
      <div class="flex items-center justify-between font-bold text-amber-800 dark:text-iosOrange">
        <span>Missed Lessons: ${stats.missedCount}</span>
        <span>Replacements Booked: ${stats.bookedCount} (${stats.completedCount} done)</span>
      </div>
      <div class="text-slate-600 dark:text-zinc-300">
        ${stats.remainingToBook > 0 ? `${stats.remainingToBook} missed lesson(s) still awaiting replacement.` : 'No unbooked missed lessons.'}
      </div>
    `;

    const missedList = getMissedDatesForStudent(stu);
    const select = document.getElementById('replacementMissedDateSelect');
    const optionsHtml = [`<option value="">General / Unspecified Missed Lesson</option>`];
    missedList.forEach((m) => {
      optionsHtml.push(`<option value="${escapeHTML(m.date)}">${escapeHTML(m.label)}</option>`);
    });
    if (preferredMissedDate && !missedList.some((m) => m.date === preferredMissedDate)) {
      optionsHtml.push(`<option value="${escapeHTML(preferredMissedDate)}">${escapeHTML(formatDateWithDay(preferredMissedDate))}</option>`);
    }
    select.innerHTML = optionsHtml.join('');
    if (preferredMissedDate) {
      select.value = preferredMissedDate;
    }

    document.getElementById('replacementDateInput').value = state.selectedDate || getTodayISO();
    document.getElementById('replacementTimeInput').value = stu.lessonTime || '16:00';
    document.getElementById('replacementEndTimeInput').value = stu.lessonEndTime || '';
    document.getElementById('replacementFeeInput').value = '';
    document.getElementById('replacementNoteInput').value = '';

    renderStudentReplacementsInsideModal(stu.id);

    const modal = document.getElementById('replacementModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  function renderStudentReplacementsInsideModal(studentId) {
    const listEl = document.getElementById('studentReplacementsList');
    const reps = getStudentReplacements(studentId);
    if (reps.length === 0) {
      listEl.innerHTML = `<p class="text-xs text-slate-400 text-center py-2">No replacement classes booked yet.</p>`;
      return;
    }

    listEl.innerHTML = reps.map((rep) => {
      const rangeLabel = formatLessonTimeRange(rep.time, rep.endTime, rep.duration);
      const durLabel = formatComputedDurationLabel(rep.time, rep.endTime, rep.duration);
      return `
        <div class="p-3 rounded-2xl bg-slate-50 dark:bg-iosDarkElevated border border-slate-200/70 dark:border-zinc-700 flex items-center justify-between gap-2">
          <div class="space-y-0.5 text-xs min-w-0">
            <div class="font-bold text-slate-900 dark:text-white">
              ${escapeHTML(formatDateWithDay(rep.date))} ${rangeLabel ? `• ${escapeHTML(rangeLabel)}` : ''} ${durLabel ? `(${escapeHTML(durLabel)})` : ''}
            </div>
            ${rep.missedDate ? `<div class="text-slate-500 dark:text-zinc-400">For missed: ${escapeHTML(formatDateWithDay(rep.missedDate))}</div>` : ''}
            ${rep.fee !== '' && Number(rep.fee) > 0 ? `<div class="text-iosPurple font-bold">Fee: ${escapeHTML(formatRM(rep.fee))}</div>` : ''}
            ${rep.note ? `<div class="text-slate-600 dark:text-zinc-300">${escapeHTML(rep.note)}</div>` : ''}
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" data-modal-rep-status="${escapeHTML(rep.id)}"
              class="px-2.5 py-1.5 rounded-xl text-xs font-bold ${rep.status === 'completed' ? 'bg-iosGreen text-white' : 'bg-slate-200 dark:bg-zinc-700'}">
              ${rep.status === 'completed' ? 'Done' : 'Mark Done'}
            </button>
            <button type="button" data-modal-rep-del="${escapeHTML(rep.id)}"
              class="px-2.5 py-1.5 rounded-xl bg-iosRed/15 text-iosRed text-xs font-bold">
              Delete
            </button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-modal-rep-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const repId = btn.getAttribute('data-modal-rep-status');
        const list = getStudentReplacements(studentId);
        const target = list.find((r) => r.id === repId);
        if (target) {
          target.status = target.status === 'completed' ? 'scheduled' : 'completed';
          scheduleSave();
          renderStudentReplacementsInsideModal(studentId);
          renderAll();
        }
      });
    });

    listEl.querySelectorAll('[data-modal-rep-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const repId = btn.getAttribute('data-modal-rep-del');
        state.replacements[studentId] = getStudentReplacements(studentId).filter((r) => r.id !== repId);
        scheduleSave();
        renderStudentReplacementsInsideModal(studentId);
        renderAll();
      });
    });
  }

  function saveReplacementFromModal(e) {
    e.preventDefault();
    const stuId = document.getElementById('replacementStudentId').value;
    const stu = state.students.find((s) => s.id === stuId);
    if (!stu) return;

    const missedDate = document.getElementById('replacementMissedDateSelect').value;
    const date = document.getElementById('replacementDateInput').value;
    const time = document.getElementById('replacementTimeInput').value;
    const endTime = document.getElementById('replacementEndTimeInput').value;
    const feeRaw = document.getElementById('replacementFeeInput').value;
    const fee = feeRaw !== '' ? Math.max(0, parseFloat(feeRaw) || 0) : '';
    const note = document.getElementById('replacementNoteInput').value.trim();

    if (!date || !time) {
      showToast('Please pick replacement date & start time');
      return;
    }

    const timeErr = validateSameDayEndTime(time, endTime, 'Replacement');
    if (timeErr) {
      showToast(timeErr);
      return;
    }

    const duration = (time && endTime)
      ? `${computeDurationMinutesFromRange(time, endTime, stu.lessonDuration || '45m')}m`
      : (stu.lessonDuration || '45m');

    if (!state.replacements[stuId]) state.replacements[stuId] = [];
    state.replacements[stuId].push({
      id: generateId(),
      missedDate,
      date,
      time,
      endTime,
      duration,
      fee,
      status: 'scheduled',
      note,
      annotation: ''
    });

    const overlaps = findSameDayOverlaps(date, time, endTime, null);
    scheduleSave();
    renderStudentReplacementsInsideModal(stuId);
    renderAll();
    showToast(overlaps.length > 0 ? `Booked (overlaps ${overlaps[0]})` : 'Replacement class booked');
  }

  // =========================================================================
  // Apple Pencil / Touch Lesson Notes Pad (with True Eraser)
  // =========================================================================
  function getCanvasContextAndSize() {
    const canvas = document.getElementById('annotationCanvas');
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { canvas, ctx, width: rect.width, height: rect.height };
  }

  function redrawAnnotationCanvas() {
    const { ctx, width, height } = getCanvasContextAndSize();
    ctx.clearRect(0, 0, width, height);

    if (annotationSession.baseImage) {
      ctx.drawImage(annotationSession.baseImage, 0, 0, width, height);
    }

    const drawStroke = (stroke) => {
      if (!stroke || !stroke.points || stroke.points.length === 0) return;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (stroke.mode === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.globalAlpha = 1;
        ctx.strokeStyle = 'rgba(0,0,0,1)';
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = stroke.alpha ?? 1;
        ctx.strokeStyle = stroke.color;
      }

      if (stroke.points.length === 1) {
        const pt = stroke.points[0];
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, (stroke.size || 2) / 2, 0, Math.PI * 2);
        if (stroke.mode === 'eraser') {
          ctx.fillStyle = 'rgba(0,0,0,1)';
        } else {
          ctx.fillStyle = stroke.color;
        }
        ctx.fill();
        ctx.restore();
        return;
      }

      for (let i = 1; i < stroke.points.length; i++) {
        const p0 = stroke.points[i - 1];
        const p1 = stroke.points[i];
        const pressureFactor = stroke.mode === 'eraser'
          ? 1
          : (p1.pressure && p1.pressure > 0 ? 0.55 + p1.pressure * 0.95 : 1);
        ctx.lineWidth = (stroke.size || 2) * pressureFactor;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
      ctx.restore();
    };

    annotationSession.strokes.forEach(drawStroke);
    if (annotationSession.currentStroke) {
      drawStroke(annotationSession.currentStroke);
    }
  }

  function updateAnnotationToolButtonsUI() {
    document.querySelectorAll('#penModeGroup [data-tool-mode]').forEach((btn) => {
      const btnMode = btn.getAttribute('data-tool-mode');
      const isSelected =
        btnMode === 'eraser'
          ? annotationSession.mode === 'eraser'
          : annotationSession.mode === 'pen' &&
            Number(btn.getAttribute('data-pen-size')) === annotationSession.size &&
            Number(btn.getAttribute('data-pen-alpha')) === annotationSession.alpha;

      if (btnMode === 'eraser') {
        btn.className = isSelected
          ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-iosOrange text-white transition flex items-center gap-1 shadow-2xs'
          : 'px-2.5 py-1 rounded-lg text-xs font-bold text-slate-600 dark:text-zinc-300 transition flex items-center gap-1';
      } else {
        btn.className = isSelected
          ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-iosBlue text-white transition'
          : 'px-2.5 py-1 rounded-lg text-xs font-bold text-slate-600 dark:text-zinc-300 transition';
      }
    });
  }

  function openAnnotationModal(targetType, studentId, dateISO, replacementId = null) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    annotationSession.targetType = targetType;
    annotationSession.studentId = studentId;
    annotationSession.dateISO = dateISO;
    annotationSession.replacementId = replacementId;
    annotationSession.strokes = [];
    annotationSession.currentStroke = null;
    annotationSession.isDrawing = false;
    annotationSession.baseImage = null;
    annotationSession.mode = 'pen';

    let existingDataUrl = '';
    if (targetType === 'replacement' && replacementId) {
      const rep = getStudentReplacements(studentId).find((r) => r.id === replacementId);
      existingDataUrl = rep?.annotation || '';
      document.getElementById('annotationModalTitle').textContent = `Replacement Notes — ${stu.name}`;
      document.getElementById('annotationModalSubtitle').textContent = formatDateWithDay(dateISO);
    } else {
      existingDataUrl = getRecord(studentId, dateISO).annotation || '';
      document.getElementById('annotationModalTitle').textContent = `Lesson Notes — ${stu.name}`;
      document.getElementById('annotationModalSubtitle').textContent = `${stu.subject || 'Lesson'}${stu.grade ? ` • ${stu.grade}` : ''} • ${formatDateWithDay(dateISO)}`;
    }

    const delBtn = document.getElementById('removeSavedAnnotationBtn');
    delBtn.classList.toggle('hidden', !existingDataUrl);

    updateAnnotationToolButtonsUI();

    const modal = document.getElementById('annotationModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');

    requestAnimationFrame(() => {
      if (existingDataUrl) {
        const img = new Image();
        img.onload = () => {
          annotationSession.baseImage = img;
          redrawAnnotationCanvas();
        };
        img.src = existingDataUrl;
      } else {
        redrawAnnotationCanvas();
      }
    });
  }

  function saveAnnotationFromCanvas() {
    const { width, height } = getCanvasContextAndSize();
    const outCanvas = document.createElement('canvas');
    const scale = 2;
    outCanvas.width = Math.round(width * scale);
    outCanvas.height = Math.round(height * scale);
    const outCtx = outCanvas.getContext('2d');
    outCtx.scale(scale, scale);

    outCtx.fillStyle = '#FFFDF9';
    outCtx.fillRect(0, 0, width, height);

    const visibleCanvas = document.getElementById('annotationCanvas');
    outCtx.drawImage(visibleCanvas, 0, 0, width, height);

    const dataUrl = outCanvas.toDataURL('image/png');
    const { targetType, studentId, dateISO, replacementId } = annotationSession;

    if (targetType === 'replacement' && replacementId) {
      const rep = getStudentReplacements(studentId).find((r) => r.id === replacementId);
      if (rep) rep.annotation = dataUrl;
    } else {
      if (!state.records[studentId]) state.records[studentId] = {};
      const existing = state.records[studentId][dateISO] || { status: 'unmarked', note: '', annotation: '' };
      state.records[studentId][dateISO] = { ...existing, annotation: dataUrl };
    }

    scheduleSave();
    closeModal('annotationModal');
    renderAll();
    showToast('Lesson notes saved');
  }

  function deleteSavedAnnotation() {
    const { targetType, studentId, dateISO, replacementId } = annotationSession;
    if (targetType === 'replacement' && replacementId) {
      const rep = getStudentReplacements(studentId).find((r) => r.id === replacementId);
      if (rep) rep.annotation = '';
    } else if (state.records[studentId]?.[dateISO]) {
      state.records[studentId][dateISO].annotation = '';
    }
    annotationSession.strokes = [];
    annotationSession.baseImage = null;
    scheduleSave();
    closeModal('annotationModal');
    renderAll();
    showToast('Saved notes deleted');
  }

  // =========================================================================
  // Backup, Exports, Restore & WhatsApp Summary
  // =========================================================================
  function copyDayWhatsappSummary() {
    const slots = getStudentsForDate(state.selectedDate);
    const lines = [`*${state.appTitle} (${state.viewingYear}) — ${formatDateWithDay(state.selectedDate)}*`];

    if (slots.length === 0) {
      lines.push('No lessons scheduled.');
    } else {
      slots.forEach((slot) => {
        const stu = slot.student;
        const rec = getRecord(stu.id, slot.date);
        const statusLabel =
          rec.status === 'present' ? 'Present' : rec.status === 'absent' ? 'Absent' : 'Unmarked';
        const rangeStr = formatLessonTimeRange(slot.time, slot.endTime, slot.duration);
        const durStr = formatComputedDurationLabel(slot.time, slot.endTime, slot.duration);
        const timeStr = rangeStr ? ` (${rangeStr}${durStr ? ` • ${durStr}` : ''})` : '';
        const gradeStr = stu.grade ? ` [${stu.grade}]` : '';
        const repTag = slot.isReplacement ? ' [Replacement]' : '';
        const noteStr = rec.note ? ` — ${rec.note}` : '';
        lines.push(`• ${stu.name}${gradeStr} (${stu.subject})${repTag}${timeStr}: *${statusLabel}*${noteStr}`);
      });
    }

    const text = lines.join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast('Copied day summary to clipboard'),
        () => showToast('Could not access clipboard')
      );
    } else {
      showToast('Clipboard unavailable');
    }
  }

  function copyMonthlyFeesSummary() {
    const activeYM = getActiveMonthYearMonth();
    const monthTitle = formatMonthReadable(activeYM);
    const lines = [`*${state.appTitle} — ${monthTitle} Fee Summary*`];
    let paidTotal = 0;
    let unpaidTotal = 0;

    state.students.forEach((stu) => {
      const fee = getEffectiveMonthlyFee(stu);
      const info = getPaymentInfo(stu.id, activeYM);
      if (info.paid) paidTotal += fee;
      else unpaidTotal += fee;
      const gradeTag = stu.grade ? ` (${stu.grade})` : '';
      const paidInfo = info.paid
        ? `PAID${info.paidDate ? ` on ${info.paidDate}` : ''}`
        : 'UNPAID';
      lines.push(`• ${stu.name}${gradeTag}: ${formatRM(fee)} — *${paidInfo}*`);
    });

    lines.push(`\nPaid Total: ${formatRM(paidTotal)} | Unpaid Total: ${formatRM(unpaidTotal)}`);
    const text = lines.join('\n');

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast(`Copied ${monthTitle} fee summary`),
        () => showToast('Could not access clipboard')
      );
    } else {
      showToast('Clipboard unavailable');
    }
  }

  function exportMonthlyReportCSV(yearMonth) {
    const activeYM = yearMonth || getActiveMonthYearMonth();
    const [y, m] = activeYM.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    const monthStart = `${activeYM}-01`;
    const monthEnd = `${activeYM}-${String(lastDay).padStart(2, '0')}`;

    const rows = [
      ['Month', 'Student Name', 'Subject', 'Grade', 'Schedule Type', 'Monthly Fee (RM)', 'Fee Status', 'Paid Date', 'Present Count', 'Absent Count', 'Scheduled Dates', 'Notes']
    ];

    state.students.forEach((stu) => {
      const fee = getEffectiveMonthlyFee(stu);
      const payInfo = getPaymentInfo(stu.id, activeYM);
      const occs = getOccurrencesInRange(stu, monthStart, monthEnd);
      let pCount = 0;
      let aCount = 0;
      const noteBits = [];

      occs.forEach((o) => {
        const rec = getRecord(stu.id, o.date);
        if (rec.status === 'present') pCount++;
        if (rec.status === 'absent') aCount++;
        if (rec.note) noteBits.push(`${o.date}: ${rec.note}`);
      });

      rows.push([
        activeYM,
        stu.name,
        stu.subject || '',
        stu.grade || '',
        stu.scheduleMode === 'monthly_dates' ? 'Specific Dates' : 'Recurring Weekly',
        String(fee),
        payInfo.paid ? 'Paid' : 'Unpaid',
        payInfo.paidDate || '',
        String(pCount),
        String(aCount),
        occs.map((o) => o.date).join(' | '),
        noteBits.join(' ; ')
      ]);
    });

    const csvContent = rows
      .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fortissimo-monthly-fees-attendance-${activeYM}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported ${formatMonthReadable(activeYM)} CSV`);
  }

  function exportAllCSV() {
    const yr = Number(state.viewingYear || new Date().getFullYear());
    const rows = [
      ['Year', 'Date', 'Day', 'Type', 'Student Name', 'Subject', 'Grade', 'Monthly Fee (RM)', 'Monthly Fee Paid', 'Paid Date', 'Start Time', 'End Time', 'Duration', 'Status', 'Has Handwritten Notes', 'Note']
    ];

    state.students.forEach((stu) => {
      const stuRecords = state.records[stu.id] || {};
      const fee = getEffectiveMonthlyFee(stu);
      Object.keys(stuRecords)
        .filter((d) => d.startsWith(`${yr}-`))
        .sort()
        .forEach((dateISO) => {
          const rec = stuRecords[dateISO];
          const occ = getOccurrenceOnDate(stu, dateISO);
          const startT = occ?.time || stu.lessonTime || '';
          const endT = occ?.endTime || stu.lessonEndTime || '';
          const dur = formatComputedDurationLabel(startT, endT, occ?.duration || stu.lessonDuration || '');
          const ym = getYearMonth(dateISO);
          const pay = getPaymentInfo(stu.id, ym);
          rows.push([
            String(yr),
            dateISO,
            getFullDayName(getShortWeekday(dateISO)),
            'Regular',
            stu.name,
            stu.subject || '',
            stu.grade || '',
            String(fee),
            pay.paid ? 'Paid' : 'Unpaid',
            pay.paidDate || '',
            startT,
            endT,
            dur,
            rec.status || 'unmarked',
            rec.annotation ? 'Yes' : 'No',
            rec.note || ''
          ]);
        });

      const reps = getStudentReplacements(stu.id);
      reps.forEach((rep) => {
        const ym = getYearMonth(rep.date);
        const pay = getPaymentInfo(stu.id, ym);
        const dur = formatComputedDurationLabel(rep.time, rep.endTime, rep.duration);
        rows.push([
          String(yr),
          rep.date,
          getFullDayName(getShortWeekday(rep.date)),
          `Replacement (Missed ${rep.missedDate || 'N/A'})`,
          stu.name,
          stu.subject || '',
          stu.grade || '',
          String(fee),
          pay.paid ? 'Paid' : 'Unpaid',
          pay.paidDate || '',
          rep.time || '',
          rep.endTime || '',
          dur,
          rep.status || 'scheduled',
          rep.annotation ? 'Yes' : 'No',
          rep.note || ''
        ]);
      });
    });

    const csvContent = rows
      .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fortissimo-attendance-${yr}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported ${yr} CSV`);
  }

  function exportJSON() {
    const payload = buildFullBackupPayload(state.viewingYear);
    triggerJsonDownload(payload, `fortissimo-attendance-backup-${state.viewingYear}.json`);
    showToast(`Exported ${state.viewingYear} JSON backup`);
  }

  function importJSONFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async function (evt) {
      try {
        const parsed = JSON.parse(evt.target.result);
        if (!parsed || !Array.isArray(parsed.students)) {
          throw new Error('Invalid backup format');
        }
        if (parsed.appTitle) applyAppTitle(parsed.appTitle);
        state.gradeFees = normalizeGradeFees(parsed.gradeFees || state.gradeFees);
        state.students = normalizeStudents(parsed.students);
        state.records = parsed.records && typeof parsed.records === 'object' ? parsed.records : {};
        state.replacements = normalizeReplacements(parsed.replacements);
        state.payments = normalizePayments(parsed.payments);
        if (Array.isArray(parsed.archivedYears)) {
          state.archivedYears = parsed.archivedYears;
        }
        invalidateOccurrenceCache();
        await persistAllToDB();
        closeModal('toolsModal');
        renderAll();
        showToast('Backup restored to IndexedDB');
      } catch (err) {
        showToast('Invalid JSON backup file');
      }
    };
    reader.readAsText(file);
  }

  function populateToolsModalYearControls() {
    const select = document.getElementById('yearSwitchSelect');
    const archivesList = document.getElementById('archivedYearsList');
    const rolloverBtnLabel = document.getElementById('startNewYearBtnLabel');

    const yearsSet = new Set([Number(state.activeYear), Number(state.viewingYear), new Date().getFullYear()]);
    state.archivedYears.forEach((a) => yearsSet.add(Number(a.year)));

    const sortedYears = Array.from(yearsSet).filter(Boolean).sort((a, b) => b - a);
    select.innerHTML = sortedYears
      .map((yr) => {
        const tag = yr === Number(state.activeYear) ? ' (Current Active Year)' : ' (Archived)';
        return `<option value="${yr}">${yr}${tag}</option>`;
      })
      .join('');
    select.value = String(state.viewingYear);

    const nextYr = Math.max(new Date().getFullYear(), Number(state.activeYear) + 1);
    rolloverBtnLabel.textContent = `Backup ${state.activeYear} & Start Fresh ${nextYr}`;

    if (state.archivedYears.length === 0) {
      archivesList.innerHTML = `<p class="text-[11px] text-slate-500 dark:text-zinc-400">No archived years yet.</p>`;
    } else {
      archivesList.innerHTML = state.archivedYears
        .map((arch) => `
          <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-white/80 dark:bg-iosDarkElevated text-[11px]">
            <span class="font-bold">Year ${escapeHTML(String(arch.year))} Archive</span>
            <button type="button" data-delete-archive="${escapeHTML(String(arch.year))}"
              class="text-iosRed font-bold hover:underline">
              Delete Archive
            </button>
          </div>
        `)
        .join('');

      archivesList.querySelectorAll('[data-delete-archive]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const yrToDel = Number(btn.getAttribute('data-delete-archive'));
          openConfirm(
            `Delete Year ${yrToDel} Archive?`,
            `This permanently deletes attendance, replacements, and fee payment records for ${yrToDel}. Your current student roster will remain untouched.`,
            async () => {
              await idbDeleteYear(yrToDel);
              state.archivedYears = state.archivedYears.filter((a) => Number(a.year) !== yrToDel);
              if (Number(state.viewingYear) === yrToDel) {
                await switchViewingYear(state.activeYear);
              }
              await persistAllToDB();
              populateToolsModalYearControls();
              showToast(`Deleted ${yrToDel} archive`);
            },
            'Delete Archive',
            true
          );
        });
      });
    }
  }

  // =========================================================================
  // Theme, Service Worker & Event Wiring
  // =========================================================================
  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./service.js', { scope: './' }).catch((err) => {
          console.warn('Service worker registration skipped:', err);
        });
      });
    }
  }

  function initTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light') {
      document.documentElement.classList.remove('dark');
    } else {
      document.documentElement.classList.add('dark');
    }
  }

  function toggleTheme() {
    const isDark = document.documentElement.classList.toggle('dark');
    localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
  }

  function bindGlobalEvents() {
    document.getElementById('themeToggleBtn').addEventListener('click', toggleTheme);

    document.getElementById('appTitleDisplayBtn').addEventListener('click', startEditingAppTitle);
    const titleInput = document.getElementById('appTitleInput');
    titleInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        finishEditingAppTitle(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finishEditingAppTitle(false);
      }
    });
    titleInput.addEventListener('blur', () => finishEditingAppTitle(true));

    document.getElementById('viewRosterBtn').addEventListener('click', () => {
      state.viewMode = 'roster';
      localStorage.setItem(VIEW_MODE_KEY, 'roster');
      renderAll();
    });

    document.getElementById('viewScheduleBtn').addEventListener('click', () => {
      state.viewMode = 'schedule';
      localStorage.setItem(VIEW_MODE_KEY, 'schedule');
      renderAll();
    });

    document.getElementById('viewPaymentBtn').addEventListener('click', () => {
      state.viewMode = 'payment';
      localStorage.setItem(VIEW_MODE_KEY, 'payment');
      renderAll();
    });

    document.getElementById('headerPrevMonthBtn').addEventListener('click', () => {
      shiftActiveMonth(-1);
    });
    document.getElementById('headerNextMonthBtn').addEventListener('click', () => {
      shiftActiveMonth(1);
    });
    document.getElementById('headerTodayBtn').addEventListener('click', () => {
      const todayISO = getTodayISO();
      state.selectedDate = todayISO;
      setActiveMonth(getYearMonth(todayISO), { syncSelectedDate: false });
    });
    document.getElementById('headerMonthRangeSlider').addEventListener('input', (e) => {
      const months = getViewingYearMonths();
      const idx = Math.max(0, Math.min(months.length - 1, Number(e.target.value) || 0));
      setActiveMonth(months[idx]);
    });

    document.getElementById('rosterPrevMonthBtn').addEventListener('click', () => {
      shiftActiveMonth(-1);
    });
    document.getElementById('rosterNextMonthBtn').addEventListener('click', () => {
      shiftActiveMonth(1);
    });
    document.getElementById('rosterAllMonthsBtn').addEventListener('click', () => {
      state.rosterAllMonths = !state.rosterAllMonths;
      syncMonthSlidersUI();
      renderAll();
    });
    document.getElementById('rosterMonthRangeSlider').addEventListener('input', (e) => {
      const months = getViewingYearMonths();
      const idx = Math.max(0, Math.min(months.length - 1, Number(e.target.value) || 0));
      setActiveMonth(months[idx]);
    });

    document.getElementById('searchInput').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderStudentList();
      updateStatsOnly();
    });

    document.getElementById('subjectFilterSelect').addEventListener('change', (e) => {
      state.selectedSubjectFilter = e.target.value;
      renderStudentList();
      updateStatsOnly();
    });

    document.getElementById('openAddStudentBtn').addEventListener('click', () => openStudentModal(null, null));
    document.getElementById('studentForm').addEventListener('submit', saveStudentFromModal);

    // Sync dd/mm/yyyy text field and ISO date picker inside Edit Lesson
    const dmyInput = document.getElementById('editLessonDateDisplayInput');
    const datePicker = document.getElementById('editLessonDatePicker');
    dmyInput.addEventListener('input', () => {
      const iso = parseDDMMYYYYToISO(dmyInput.value);
      if (iso) datePicker.value = iso;
    });
    datePicker.addEventListener('change', () => {
      if (datePicker.value) {
        dmyInput.value = formatDateDDMMYYYY(datePicker.value);
      }
    });

    document.getElementById('studentGradeSelect').addEventListener('change', (e) => {
      const val = e.target.value;
      if (val) {
        document.getElementById('studentGradeInput').value = val;
        const entry = getGradeFeeEntry(val);
        if (entry && entry.amount > 0) {
          document.getElementById('studentMonthlyFeeInput').value = String(entry.amount);
        }
      }
    });

    document.getElementById('studentScheduleModeSelect').addEventListener('change', syncStudentModalLayout);

    document.getElementById('monthlyScheduleMonthInput').addEventListener('change', (e) => {
      const newYM = e.target.value || getActiveMonthYearMonth();
      const editId = document.getElementById('editStudentId').value;
      const stu = editId ? state.students.find((s) => s.id === editId) : null;
      renderMonthlyDateSlots(newYM, stu?.monthlySchedules?.[newYM] || []);
    });

    document.getElementById('addMonthlySlotBtn').addEventListener('click', () => {
      const editorYM = document.getElementById('monthlyScheduleMonthInput').value || getActiveMonthYearMonth();
      const currentSlots = collectMonthlyDateSlotsFromUI();
      const allCardsCount = document.querySelectorAll('#monthlyLessonDateInputs [data-monthly-slot-card]').length;
      while (currentSlots.length < allCardsCount) {
        currentSlots.push({ date: '', startTime: '', endTime: '', duration: '', time: '' });
      }
      currentSlots.push({ date: '', startTime: '', endTime: '', duration: '', time: '' });
      renderMonthlyDateSlots(editorYM, currentSlots);
    });

    document.getElementById('removeMonthlySlotBtn').addEventListener('click', () => {
      const editorYM = document.getElementById('monthlyScheduleMonthInput').value || getActiveMonthYearMonth();
      const allCards = Array.from(document.querySelectorAll('#monthlyLessonDateInputs [data-monthly-slot-card]'));
      if (allCards.length <= 1) {
        renderMonthlyDateSlots(editorYM, [{ date: '', startTime: '', endTime: '', duration: '', time: '' }]);
        return;
      }
      const trimmed = allCards.slice(0, -1).map((card) => ({
        date: (card.querySelector('[data-monthly-date]')?.value || '').trim(),
        startTime: (card.querySelector('[data-monthly-start]')?.value || '').trim(),
        endTime: (card.querySelector('[data-monthly-end]')?.value || '').trim(),
        duration: '',
        time: (card.querySelector('[data-monthly-start]')?.value || '').trim()
      }));
      renderMonthlyDateSlots(editorYM, trimmed);
    });

    document.getElementById('deleteStudentBtn').addEventListener('click', () => {
      const editId = document.getElementById('editStudentId').value;
      const instanceDateISO = document.getElementById('editInstanceDate').value;
      const stu = state.students.find((s) => s.id === editId);
      if (!stu) return;

      if (editId && instanceDateISO) {
        openConfirm(
          `Delete Lesson on ${formatDateDDMMYYYY(instanceDateISO)}?`,
          `This removes only this lesson/event for ${stu.name}. The rest of the schedule and student profile remain intact.`,
          () => {
            deleteSingleLessonEvent(stu.id, instanceDateISO);
            scheduleSave();
            closeModal('studentModal');
            renderAll();
            showToast(`Deleted lesson on ${formatDateDDMMYYYY(instanceDateISO)}`);
          },
          'Delete Lesson',
          true
        );
        return;
      }

      openConfirm(
        `Delete ${stu.name}?`,
        'This removes the student and their attendance, replacement, and payment history.',
        () => {
          state.students = state.students.filter((s) => s.id !== editId);
          delete state.records[editId];
          delete state.replacements[editId];
          delete state.payments[editId];
          invalidateOccurrenceCache();
          scheduleSave();
          closeModal('studentModal');
          renderAll();
          showToast('Student deleted');
        },
        'Delete',
        true
      );
    });

    // + Lesson Modal & Form Events
    document.getElementById('openAddLessonBtn').addEventListener('click', openAddLessonModal);
    document.getElementById('addLessonStudentSelect').addEventListener('change', syncAddLessonStudentInfo);
    document.getElementById('addLessonScheduleModeSelect').addEventListener('change', syncAddLessonScheduleUI);
    document.getElementById('addLessonForm').addEventListener('submit', saveLessonFromAddModal);

    document.getElementById('addLessonMonthInput').addEventListener('change', (e) => {
      const newYM = e.target.value || getActiveMonthYearMonth();
      const stuId = document.getElementById('addLessonStudentSelect').value;
      const stu = state.students.find((s) => s.id === stuId);
      buildSlotRowsHTML(
        'addLessonDateInputs',
        'addLessonSlotCountDisplay',
        'addLessonDatesTitle',
        newYM,
        stu?.monthlySchedules?.[newYM] || [],
        'addlesson'
      );
    });

    document.getElementById('addLessonAddDateBtn').addEventListener('click', () => {
      const editorYM = document.getElementById('addLessonMonthInput').value || getActiveMonthYearMonth();
      const currentSlots = collectSlotRowsFromContainer('#addLessonDateInputs', 'addlesson');
      const allCardsCount = document.querySelectorAll('#addLessonDateInputs [data-addlesson-slot-card]').length;
      while (currentSlots.length < allCardsCount) {
        currentSlots.push({ date: '', startTime: '', endTime: '', duration: '', time: '' });
      }
      currentSlots.push({ date: '', startTime: '', endTime: '', duration: '', time: '' });
      buildSlotRowsHTML('addLessonDateInputs', 'addLessonSlotCountDisplay', 'addLessonDatesTitle', editorYM, currentSlots, 'addlesson');
    });

    document.getElementById('addLessonRemoveDateBtn').addEventListener('click', () => {
      const editorYM = document.getElementById('addLessonMonthInput').value || getActiveMonthYearMonth();
      const allCards = Array.from(document.querySelectorAll('#addLessonDateInputs [data-addlesson-slot-card]'));
      if (allCards.length <= 1) {
        buildSlotRowsHTML('addLessonDateInputs', 'addLessonSlotCountDisplay', 'addLessonDatesTitle', editorYM, [{ date: '', startTime: '', endTime: '', duration: '', time: '' }], 'addlesson');
        return;
      }
      const trimmed = allCards.slice(0, -1).map((card) => ({
        date: (card.querySelector('[data-addlesson-date]')?.value || '').trim(),
        startTime: (card.querySelector('[data-addlesson-start]')?.value || '').trim(),
        endTime: (card.querySelector('[data-addlesson-end]')?.value || '').trim(),
        duration: '',
        time: (card.querySelector('[data-addlesson-start]')?.value || '').trim()
      }));
      buildSlotRowsHTML('addLessonDateInputs', 'addLessonSlotCountDisplay', 'addLessonDatesTitle', editorYM, trimmed, 'addlesson');
    });

    document.getElementById('replacementForm').addEventListener('submit', saveReplacementFromModal);

    const canvas = document.getElementById('annotationCanvas');
    const getPoint = (e) => {
      const rect = canvas.getBoundingClientRect();
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        pressure: e.pressure || 0.5
      };
    };

    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      annotationSession.isDrawing = true;
      annotationSession.currentStroke = {
        mode: annotationSession.mode,
        color: annotationSession.color,
        size: annotationSession.mode === 'eraser' ? annotationSession.eraserSize : annotationSession.size,
        alpha: annotationSession.mode === 'eraser' ? 1 : annotationSession.alpha,
        points: [getPoint(e)]
      };
      redrawAnnotationCanvas();
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!annotationSession.isDrawing || !annotationSession.currentStroke) return;
      e.preventDefault();
      annotationSession.currentStroke.points.push(getPoint(e));
      redrawAnnotationCanvas();
    });

    const endStroke = (e) => {
      if (!annotationSession.isDrawing) return;
      if (e && e.pointerId !== undefined && canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
      if (annotationSession.currentStroke) {
        annotationSession.strokes.push(annotationSession.currentStroke);
        annotationSession.currentStroke = null;
      }
      annotationSession.isDrawing = false;
      redrawAnnotationCanvas();
    };

    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);
    window.addEventListener('resize', () => {
      if (!document.getElementById('annotationModal').classList.contains('hidden')) {
        redrawAnnotationCanvas();
      }
    });

    document.querySelectorAll('#penColorGroup [data-pen-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        annotationSession.mode = 'pen';
        annotationSession.color = btn.getAttribute('data-pen-color');
        document.querySelectorAll('#penColorGroup [data-pen-color]').forEach((b) => {
          b.classList.remove('ring-2', 'ring-offset-2', 'ring-iosBlue', 'dark:ring-offset-iosDarkCard');
        });
        btn.classList.add('ring-2', 'ring-offset-2', 'ring-iosBlue', 'dark:ring-offset-iosDarkCard');
        updateAnnotationToolButtonsUI();
      });
    });

    document.querySelectorAll('#penModeGroup [data-tool-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-tool-mode');
        if (mode === 'eraser') {
          annotationSession.mode = 'eraser';
          annotationSession.eraserSize = Number(btn.getAttribute('data-eraser-size') || 22);
        } else {
          annotationSession.mode = 'pen';
          annotationSession.size = Number(btn.getAttribute('data-pen-size') || 2);
          annotationSession.alpha = Number(btn.getAttribute('data-pen-alpha') || 1);
        }
        updateAnnotationToolButtonsUI();
      });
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

    document.getElementById('saveAnnotationBtn').addEventListener('click', saveAnnotationFromCanvas);
    document.getElementById('removeSavedAnnotationBtn').addEventListener('click', deleteSavedAnnotation);

    document.getElementById('openToolsBtn').addEventListener('click', async () => {
      await updateStorageBadge();
      populateToolsModalYearControls();
      const modal = document.getElementById('toolsModal');
      modal.classList.remove('hidden');
      modal.classList.add('flex');
    });

    document.getElementById('yearSwitchSelect').addEventListener('change', (e) => {
      switchViewingYear(e.target.value);
    });

    const triggerRolloverConfirm = () => {
      const oldYear = Number(state.activeYear);
      const nextYear = Math.max(new Date().getFullYear(), oldYear + 1);
      openConfirm(
        `Archive ${oldYear} & Start Fresh ${nextYear}?`,
        `1) Downloads a full JSON backup of ${oldYear}.\n2) Archives ${oldYear}'s attendance, replacements & fee records.\n3) Keeps all ${state.students.length} students & grade fees, starting ${nextYear} completely fresh.`,
        () => {
          closeModal('toolsModal');
          performAnnualRollover();
        },
        `Start ${nextYear}`,
        false
      );
    };

    document.getElementById('startNewYearBtn').addEventListener('click', triggerRolloverConfirm);
    document.getElementById('bannerRolloverBtn').addEventListener('click', triggerRolloverConfirm);

    document.getElementById('exportMonthlyAttendanceFeesBtn').addEventListener('click', () => {
      exportMonthlyReportCSV(getActiveMonthYearMonth());
    });
    document.getElementById('copyMonthlyFeesSummaryBtn').addEventListener('click', copyMonthlyFeesSummary);

    document.getElementById('copyWhatsappBtn').addEventListener('click', () => {
      closeModal('toolsModal');
      copyDayWhatsappSummary();
    });
    document.getElementById('exportCsvBtn').addEventListener('click', exportAllCSV);
    document.getElementById('exportJsonBtn').addEventListener('click', exportJSON);
    document.getElementById('importJsonInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      importJSONFile(file);
      e.target.value = '';
    });

    document.getElementById('clearAllDataBtn').addEventListener('click', () => {
      openConfirm(
        'Clear All Data?',
        'This permanently deletes all students, grades, attendance logs, replacements, handwritten notes, and fee records.',
        async () => {
          state.students = [];
          state.records = {};
          state.replacements = {};
          state.payments = {};
          state.gradeFees = [];
          invalidateOccurrenceCache();
          await persistAllToDB();
          closeModal('toolsModal');
          renderAll();
          showToast('All data cleared');
        },
        'Clear Everything',
        true
      );
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
    });

    ['studentModal', 'addLessonModal', 'replacementModal', 'annotationModal', 'toolsModal'].forEach((modalId) => {
      const overlay = document.getElementById(modalId);
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeModal(modalId);
      });
    });

    document.getElementById('confirmCancelBtn').addEventListener('click', closeConfirm);
    document.getElementById('confirmAcceptBtn').addEventListener('click', () => {
      const cb = pendingConfirmCallback;
      closeConfirm();
      if (typeof cb === 'function') cb();
    });
  }

  // =========================================================================
  // Initialize App
  // =========================================================================
  registerServiceWorker();

  document.addEventListener('DOMContentLoaded', async () => {
    initTheme();
    applyAppTitle(state.appTitle);
    bindGlobalEvents();
    await initDatabaseAndLoad();
    await updateStorageBadge();
    renderAll();
  });
})();


