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
  const MAX_UNDO_HISTORY = 25;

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
  let undoStack = [];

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
  // Undo History Stack (+ Student, + Lesson, Edit Lesson Delete)
  // =========================================================================
  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function updateUndoButtonUI() {
    const btn = document.getElementById('undoActionBtn');
    if (!btn) return;
    btn.disabled = undoStack.length === 0;
    if (undoStack.length > 0) {
      const lastLabel = undoStack[undoStack.length - 1].label || 'last action';
      btn.title = `Undo: ${lastLabel}`;
    } else {
      btn.title = 'Nothing to undo';
    }
  }

  function pushUndoSnapshot(actionLabel) {
    undoStack.push({
      label: actionLabel,
      viewingYear: Number(state.viewingYear),
      students: deepClone(state.students),
      records: deepClone(state.records),
      replacements: deepClone(state.replacements),
      payments: deepClone(state.payments)
    });
    if (undoStack.length > MAX_UNDO_HISTORY) {
      undoStack.shift();
    }
    updateUndoButtonUI();
  }

  function performUndo() {
    if (undoStack.length === 0) {
      showToast('Nothing to undo');
      return;
    }
    const snapshot = undoStack.pop();
    state.students = normalizeStudents(snapshot.students);
    state.records = snapshot.records || {};
    state.replacements = normalizeReplacements(snapshot.replacements);
    state.payments = normalizePayments(snapshot.payments);
    invalidateOccurrenceCache();
    updateUndoButtonUI();
    scheduleSave(true);
    renderAll();
    showToast(`Undid: ${snapshot.label}`);
  }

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
    }, 2600);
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
  // Additive Schedule Engine (Recurring Series + Specific Dates + Overlaps)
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
        time: startTime,
        notes: String(item.notes || '').trim()
      };
    }
    return {
      date: String(item || '').trim(),
      startTime: '',
      endTime: '',
      duration: '',
      time: '',
      notes: ''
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

    if (stu.scheduleMode === 'monthly_dates') {
      return [];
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

  // Always evaluates BOTH recurring series AND specific monthly dates additively
  // so adding either type never wipes out existing scheduled lessons.
  function computeOccurrencesInRangeRaw(stu, rangeStartISO, rangeEndISO) {
    if (!stu) return [];
    const results = [];

    // 1. Specific Dates (monthlySchedules)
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
            notes: norm.notes || stu.notes || '',
            isException: false,
            isMonthlyDate: true,
            seriesId: null
          });
        }
      });
    });

    // 2. Recurring Weekly Series (seriesList)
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

    results.sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return (a.time || '').localeCompare(b.time || '');
    });

    const seenKeys = new Set();
    return results.filter((item) => {
      const dedupeKey = `${item.date}|${item.time || ''}`;
      if (seenKeys.has(dedupeKey)) return false;
      seenKeys.add(dedupeKey);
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

  // =========================================================================
  // Overlap Detection Helpers (Live Warnings + Overlap Chips on Cards)
  // =========================================================================
  function findSameDayOverlaps(targetDateISO, start24, end24, excludeStudentId = null) {
    const sMin = timeToMinutes(start24);
    if (sMin === null || !targetDateISO) return [];
    const durMins = computeDurationMinutesFromRange(start24, end24, '45m');
    const eMin = sMin + durMins;

    const conflicts = [];
    const daySlots = getStudentsForDate(targetDateISO);
    daySlots.forEach((slot) => {
      if (excludeStudentId && slot.student.id === excludeStudentId && slot.time === start24) return;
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

  function findRecurringWeekdayOverlaps(lessonDay, start24, end24) {
    const sMin = timeToMinutes(start24);
    if (sMin === null || !lessonDay) return [];
    const durMins = computeDurationMinutesFromRange(start24, end24, '45m');
    const eMin = sMin + durMins;

    const yr = Number(state.viewingYear || new Date().getFullYear());
    const conflictMap = new Map();

    state.students.forEach((stu) => {
      const occs = getOccurrencesInRange(stu, `${yr}-01-01`, `${yr}-12-31`);
      occs.forEach((occ) => {
        if (getShortWeekday(occ.date) !== lessonDay) return;
        const otherStart = timeToMinutes(occ.time);
        if (otherStart === null) return;
        const otherDur = computeDurationMinutesFromRange(occ.time, occ.endTime, occ.duration);
        const otherEnd = otherStart + otherDur;
        if (sMin < otherEnd && eMin > otherStart) {
          const key = `${stu.name}|${occ.time}|${occ.endTime}`;
          if (!conflictMap.has(key)) {
            conflictMap.set(key, `${stu.name} on ${getFullDayName(lessonDay)} (${formatLessonTimeRange(occ.time, occ.endTime, occ.duration)})`);
          }
        }
      });
    });

    return Array.from(conflictMap.values());
  }

  function getCardOverlapDescriptions(studentId, dateISO, start24, end24, durationFallback = '45m') {
    const sMin = timeToMinutes(start24);
    if (sMin === null || !dateISO) return [];
    const durMins = computeDurationMinutesFromRange(start24, end24, durationFallback);
    const eMin = sMin + durMins;

    const daySlots = getStudentsForDate(dateISO);
    const matches = [];
    daySlots.forEach((slot) => {
      if (slot.student.id === studentId && slot.time === start24 && (slot.endTime || '') === (end24 || '')) {
        return;
      }
      const otherStart = timeToMinutes(slot.time);
      if (otherStart === null) return;
      const otherDur = computeDurationMinutesFromRange(slot.time, slot.endTime, slot.duration);
      const otherEnd = otherStart + otherDur;
      if (sMin < otherEnd && eMin > otherStart) {
        matches.push(`${slot.student.name} (${formatLessonTimeRange(slot.time, slot.endTime, slot.duration)})`);
      }
    });
    return matches;
  }

  // =========================================================================
  // Single-Lesson Edit & Single-Lesson Delete
  // =========================================================================
  function deleteSingleLessonEvent(studentId, dateISO) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu || !dateISO) return;

    invalidateOccurrenceCache();
    const occ = getOccurrenceOnDate(stu, dateISO);
    const origDate = occ?.originalDate || dateISO;

    if (!Array.isArray(stu.deletedMonthlyDates)) stu.deletedMonthlyDates = [];
    if (!stu.deletedMonthlyDates.includes(origDate)) stu.deletedMonthlyDates.push(origDate);
    if (!stu.deletedMonthlyDates.includes(dateISO)) stu.deletedMonthlyDates.push(dateISO);

    if (stu.monthlySchedules && typeof stu.monthlySchedules === 'object') {
      Object.keys(stu.monthlySchedules).forEach((ym) => {
        stu.monthlySchedules[ym] = (stu.monthlySchedules[ym] || []).filter(
          (item) => normalizeMonthSlotItem(item).date !== dateISO && normalizeMonthSlotItem(item).date !== origDate
        );
      });
    }

    const seriesList = normalizeSeriesList(stu);
    if (seriesList.length > 0) {
      let marked = false;
      seriesList.forEach((ser) => {
        if (!ser.exceptions) ser.exceptions = {};
        if (
          ser.exceptions[origDate] ||
          (getShortWeekday(origDate) === ser.lessonDay &&
            (!ser.startDate || origDate >= ser.startDate) &&
            (!ser.endDate || origDate <= ser.endDate))
        ) {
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
      if (!marked) {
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

  function applySingleLessonEdit(studentId, anchorDateISO, updates) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    invalidateOccurrenceCache();
    const occOnAnchor = getOccurrenceOnDate(stu, anchorDateISO);
    const effectiveAnchorDate = occOnAnchor?.originalDate || anchorDateISO;
    const newDateISO = updates.newDateISO || anchorDateISO;
    const newTime = updates.lessonTime !== undefined ? updates.lessonTime : '';
    const newEndTime = updates.lessonEndTime !== undefined ? updates.lessonEndTime : '';
    const newDuration = updates.lessonDuration || '45m';
    const newNotes = updates.notes !== undefined ? updates.notes : (stu.notes || '');

    if (occOnAnchor && occOnAnchor.isMonthlyDate) {
      const oldYM = getYearMonth(anchorDateISO);
      const newYM = getYearMonth(newDateISO);
      if (!stu.monthlySchedules) stu.monthlySchedules = {};

      if (Array.isArray(stu.monthlySchedules[oldYM])) {
        stu.monthlySchedules[oldYM] = stu.monthlySchedules[oldYM].filter(
          (item) => normalizeMonthSlotItem(item).date !== anchorDateISO
        );
      }
      if (!Array.isArray(stu.monthlySchedules[newYM])) {
        stu.monthlySchedules[newYM] = [];
      }
      stu.monthlySchedules[newYM].push({
        date: newDateISO,
        startTime: newTime,
        endTime: newEndTime,
        duration: newDuration,
        time: newTime,
        notes: newNotes
      });
      stu.deletedMonthlyDates = (stu.deletedMonthlyDates || []).filter((d) => d !== newDateISO);
    } else {
      const seriesList = normalizeSeriesList(stu);
      let targetSeries = seriesList.find((s) => {
        const afterStart = !s.startDate || effectiveAnchorDate >= s.startDate;
        const beforeEnd = !s.endDate || effectiveAnchorDate <= s.endDate;
        return afterStart && beforeEnd;
      }) || seriesList[seriesList.length - 1];

      if (!targetSeries) {
        const yr = Number(state.viewingYear || new Date().getFullYear());
        targetSeries = {
          id: generateId(),
          startDate: `${yr}-01-01`,
          endDate: '',
          lessonDay: getShortWeekday(effectiveAnchorDate),
          lessonTime: newTime,
          lessonEndTime: newEndTime,
          lessonDuration: newDuration,
          subject: stu.subject || 'Lesson',
          notes: newNotes,
          exceptions: {}
        };
        seriesList.push(targetSeries);
      }

      if (!targetSeries.exceptions) targetSeries.exceptions = {};
      const movedTargetDate = newDateISO !== effectiveAnchorDate ? newDateISO : '';
      targetSeries.exceptions[effectiveAnchorDate] = {
        deleted: false,
        movedDate: movedTargetDate,
        time: newTime,
        endTime: newEndTime,
        duration: newDuration,
        subject: stu.subject || 'Lesson',
        notes: newNotes
      };
      stu.seriesList = seriesList;
    }

    if (newDateISO !== anchorDateISO && state.records?.[studentId]?.[anchorDateISO]) {
      if (!state.records[studentId][newDateISO]) {
        state.records[studentId][newDateISO] = { ...state.records[studentId][anchorDateISO] };
      }
      delete state.records[studentId][anchorDateISO];
    }

    state.selectedDate = newDateISO;
    state.rosterMonth = getYearMonth(newDateISO);
    state.rosterAllMonths = false;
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
    undoStack = [];
    updateUndoButtonUI();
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
      version: 8,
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
    undoStack = [];
    updateUndoButtonUI();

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
      const occs = getOccurrencesInRange(stu, dateISO, dateISO);
      occs.forEach((occ) => {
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
      });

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
    updateUndoButtonUI();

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
  // Rendering: Roster Timeline (Month -> Week 1..N -> Mon..Sun) + Overlap Chips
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
    const isMonthlyMode = Boolean(occOverride && occOverride.isMonthlyDate);
    const isExceptionOcc = Boolean(occOverride && occOverride.isException);

    const startT = occOverride?.time ?? stu.lessonTime;
    const endT = occOverride?.endTime ?? stu.lessonEndTime;
    const durStr = occOverride?.duration ?? stu.lessonDuration;
    const timeRangeText = formatLessonTimeRange(startT, endT, durStr);
    const computedDur = formatComputedDurationLabel(startT, endT, durStr);
    const overlapMatches = getCardOverlapDescriptions(stu.id, lessonDateISO, startT, endT, durStr);
    const hasOverlap = overlapMatches.length > 0;

    const borderClass = hasOverlap
      ? 'border-iosOrange/70 dark:border-iosOrange/60'
      : status === 'present'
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

    const overlapChip = hasOverlap
      ? `<span title="Overlaps with ${escapeHTML(overlapMatches.join(', '))}" class="px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-iosOrange/20 text-iosOrange border border-iosOrange/40">⚠️ Overlap</span>`
      : '';

    const feeBadge = monthlyFeeVal > 0
      ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${payInfo.paid ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen' : 'bg-iosPurple/15 text-iosPurple'}">${escapeHTML(formatRM(monthlyFeeVal))} • ${payInfo.paid ? 'Paid' : 'Unpaid'}</span>`
      : '';

    const modeBadge = isMonthlyMode
      ? `<span class="px-2 py-0.5 rounded-md bg-iosPurple/12 text-iosPurple text-[11px] font-bold">Specific Date</span>`
      : isExceptionOcc
        ? `<span class="px-2 py-0.5 rounded-md bg-iosOrange/15 text-iosOrange text-[11px] font-bold">Modified Lesson</span>`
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
              ${overlapChip}
              ${modeBadge}
              ${feeBadge}
              ${statusBadge}
            </div>

            <div class="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-zinc-400">
              <span class="font-semibold text-slate-700 dark:text-zinc-200">${escapeHTML(formatDateWithDay(lessonDateISO))}</span>
              ${timeRangeText ? `<span>• ${escapeHTML(timeRangeText)}</span>` : ''}
              ${computedDur ? `<span>(${escapeHTML(computedDur)})</span>` : ''}
              ${hasOverlap ? `<span class="text-iosOrange font-semibold">• Overlaps ${escapeHTML(overlapMatches.join(', '))}</span>` : ''}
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
  // Rendering: Schedule View (Calendar + Selected Date / All Dates + Overlap Chip)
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
                  const overlaps = getCardOverlapDescriptions(stu.id, entry.date, entry.time, entry.endTime, entry.duration);
                  const statusBadge =
                    rec.status === 'present'
                      ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosGreen/15 text-emerald-700 dark:text-iosGreen">Present</span>`
                      : rec.status === 'absent'
                        ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosRed/15 text-iosRed">Absent</span>`
                        : `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-iosDarkElevated text-slate-500 dark:text-zinc-400">Unmarked</span>`;

                  return `
                    <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border ${overlaps.length > 0 ? 'border-iosOrange/70' : 'border-slate-200/80 dark:border-zinc-800'} flex items-center justify-between gap-3">
                      <div class="space-y-0.5 min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap">
                          <span class="text-xs font-extrabold text-iosBlue dark:text-blue-400">${escapeHTML(formatDateWithDay(entry.date))}</span>
                          <span class="text-xs font-bold text-slate-700 dark:text-zinc-200">${escapeHTML(rangeLabel || 'Time TBD')}</span>
                          ${durLabel ? `<span class="text-[11px] text-slate-400">(${escapeHTML(durLabel)})</span>` : ''}
                          ${overlaps.length > 0 ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-iosOrange/20 text-iosOrange border border-iosOrange/40">⚠️ Overlap</span>` : ''}
                          ${entry.isReplacement ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosOrange/15 text-iosOrange">Replacement</span>` : ''}
                          ${entry.isException ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosOrange/15 text-iosOrange">Modified</span>` : ''}
                          ${statusBadge}
                        </div>
                        <div class="text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHTML(stu.name)}</div>
                        <div class="text-xs text-slate-500 dark:text-zinc-400 truncate">${escapeHTML(stu.subject || 'Lesson')}${stu.grade ? ` • ${escapeHTML(stu.grade)}` : ''}${overlaps.length > 0 ? ` • Overlaps ${escapeHTML(overlaps.join(', '))}` : ''}</div>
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
          <p class="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">Tap "+ Lesson" to schedule on ${escapeHTML(formatDateWithDay(state.selectedDate))} or edit any slot</p>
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
              <p class="text-xs text-slate-500 dark:text-zinc-400">Select another date on the calendar above or tap "+ Lesson" to add one for this date.</p>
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
                const overlaps = getCardOverlapDescriptions(stu.id, slot.date, slot.time, slot.endTime, slot.duration);

                return `
                  <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border ${overlaps.length > 0 ? 'border-iosOrange/70' : 'border-slate-200/80 dark:border-zinc-800'} flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div class="flex items-start gap-3 min-w-0">
                      <div class="w-20 shrink-0 text-right pt-0.5">
                        <div class="text-sm font-extrabold text-iosBlue dark:text-blue-400">${escapeHTML(startFormatted || 'Time TBD')}</div>
                        ${slot.endTime ? `<div class="text-[11px] font-semibold text-slate-400">${escapeHTML(formatDotTime12h(slot.endTime))}</div>` : ''}
                      </div>
                      <div class="space-y-1 min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap">
                          ${rangeLabel ? `<span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-iosDarkElevated text-[11px] font-bold text-slate-700 dark:text-zinc-200">${escapeHTML(rangeLabel)}${durLabel ? ` (${escapeHTML(durLabel)})` : ''}</span>` : ''}
                          ${overlaps.length > 0 ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-iosOrange/20 text-iosOrange border border-iosOrange/40">⚠️ Overlap</span>` : ''}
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
                        <div class="text-xs text-slate-500 dark:text-zinc-400">${escapeHTML(stu.subject || 'Lesson')}${stu.grade ? ` • ${escapeHTML(stu.grade)}` : ''}${overlaps.length > 0 ? ` • Overlaps ${escapeHTML(overlaps.join(', '))}` : ''}</div>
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
  // Rendering: Fees Tab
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
  // Modals: Single-Event Edit Lesson, Add Student & Add Lesson (+ Overlaps)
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

    container.querySelectorAll('input').forEach((inp) => {
      inp.addEventListener('input', () => {
        if (attrPrefix === 'monthly') refreshStudentModalOverlapWarning();
        else refreshAddLessonOverlapWarning();
      });
      inp.addEventListener('change', () => {
        if (attrPrefix === 'monthly') refreshStudentModalOverlapWarning();
        else refreshAddLessonOverlapWarning();
      });
    });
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

  function refreshStudentModalOverlapWarning() {
    const warnBox = document.getElementById('studentModalOverlapWarning');
    const detailsEl = document.getElementById('studentModalOverlapDetails');
    if (!warnBox || !detailsEl) return;

    const editId = document.getElementById('editStudentId').value;
    const instanceDateISO = document.getElementById('editInstanceDate').value;
    const isEditLesson = Boolean(editId && instanceDateISO);

    let messages = [];

    if (isEditLesson) {
      const rawDmy = document.getElementById('editLessonDateDisplayInput').value.trim();
      const pickerISO = document.getElementById('editLessonDatePicker').value;
      const targetDate = parseDDMMYYYYToISO(rawDmy) || pickerISO || instanceDateISO;
      const sTime = document.getElementById('editLessonStartTimeInput').value;
      const eTime = document.getElementById('editLessonEndTimeInput').value;
      if (targetDate && sTime) {
        messages = findSameDayOverlaps(targetDate, sTime, eTime, editId);
      }
    } else {
      const mode = document.getElementById('studentScheduleModeSelect').value;
      if (mode === 'monthly_dates') {
        const slots = collectMonthlyDateSlotsFromUI();
        slots.forEach((slot) => {
          if (slot.date && slot.startTime) {
            const hits = findSameDayOverlaps(slot.date, slot.startTime, slot.endTime, editId || null);
            hits.forEach((h) => messages.push(`${formatDateDDMMYYYY(slot.date)}: ${h}`));
          }
        });
      } else {
        const day = document.getElementById('studentDaySelect').value;
        const sTime = document.getElementById('studentTimeInput').value;
        const eTime = document.getElementById('studentEndTimeInput').value;
        if (day && sTime) {
          messages = findRecurringWeekdayOverlaps(day, sTime, eTime);
        }
      }
    }

    const uniqueMsgs = Array.from(new Set(messages));
    if (uniqueMsgs.length > 0) {
      warnBox.classList.remove('hidden');
      detailsEl.textContent = `Overlaps with ${uniqueMsgs.join('; ')}.`;
    } else {
      warnBox.classList.add('hidden');
      detailsEl.textContent = '';
    }
  }

  function refreshAddLessonOverlapWarning() {
    const warnBox = document.getElementById('addLessonOverlapWarning');
    const detailsEl = document.getElementById('addLessonOverlapDetails');
    if (!warnBox || !detailsEl) return;

    const mode = document.getElementById('addLessonScheduleModeSelect').value;
    let messages = [];

    if (mode === 'monthly_dates') {
      const slots = collectSlotRowsFromContainer('#addLessonDateInputs', 'addlesson');
      slots.forEach((slot) => {
        if (slot.date && slot.startTime) {
          const hits = findSameDayOverlaps(slot.date, slot.startTime, slot.endTime, null);
          hits.forEach((h) => messages.push(`${formatDateDDMMYYYY(slot.date)}: ${h}`));
        }
      });
    } else {
      const day = document.getElementById('addLessonDaySelect').value;
      const sTime = document.getElementById('addLessonStartTimeInput').value;
      const eTime = document.getElementById('addLessonEndTimeInput').value;
      if (day && sTime) {
        messages = findRecurringWeekdayOverlaps(day, sTime, eTime);
      }
    }

    const uniqueMsgs = Array.from(new Set(messages));
    if (uniqueMsgs.length > 0) {
      warnBox.classList.remove('hidden');
      detailsEl.textContent = `Overlaps with ${uniqueMsgs.join('; ')}.`;
    } else {
      warnBox.classList.add('hidden');
      detailsEl.textContent = '';
    }
  }

  function isEditLessonInstanceMode() {
    return Boolean(document.getElementById('editStudentId').value && document.getElementById('editInstanceDate').value);
  }

  function syncStudentModalLayout() {
    const isEditLesson = isEditLessonInstanceMode();
    const isEditingStudent = Boolean(document.getElementById('editStudentId').value) && !isEditLesson;
    const mode = document.getElementById('studentScheduleModeSelect').value;
    const isMonthly = mode === 'monthly_dates';

    document.getElementById('singleEventEditNotice').classList.toggle('hidden', !isEditLesson);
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

    refreshStudentModalOverlapWarning();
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
      title.textContent = instanceDateISO ? `Edit Lesson (${formatDateDDMMYYYY(instanceDateISO)})` : 'Edit Student';
      deleteBtn.classList.remove('hidden');

      if (instanceDateISO) {
        document.getElementById('singleEventDateLabel').textContent = formatDateWithDay(instanceDateISO);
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
      renderMonthlyDateSlots(monthForEditor, []);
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
      renderMonthlyDateSlots(activeYM, [{ date: state.selectedDate || '', startTime: '', endTime: '', duration: '', time: '' }]);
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

      stu.name = name;
      stu.grade = grade;

      applySingleLessonEdit(stu.id, instanceDateISO, {
        newDateISO: parsedDateISO,
        lessonTime,
        lessonEndTime,
        lessonDuration: computedDuration,
        notes
      });

      const overlaps = lessonTime ? findSameDayOverlaps(parsedDateISO, lessonTime, lessonEndTime, stu.id) : [];
      scheduleSave();
      closeModal('studentModal');
      renderAll();
      showToast(
        overlaps.length > 0
          ? `Updated ${formatDateDDMMYYYY(parsedDateISO)} (⚠️ Overlap with ${overlaps[0]})`
          : `Updated lesson on ${formatDateDDMMYYYY(parsedDateISO)}`
      );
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

    if (!editId) {
      pushUndoSnapshot(`Add student "${name}"`);
    }

    let hadOverlap = false;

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
        const existingArr = Array.isArray(stu.monthlySchedules[editorYM]) ? [...stu.monthlySchedules[editorYM]] : [];
        const existingDates = new Set(existingArr.map((item) => normalizeMonthSlotItem(item).date));
        collectedMonthSlots.forEach((slot) => {
          if (slot.date && !existingDates.has(slot.date)) {
            existingArr.push(slot);
            existingDates.add(slot.date);
          } else if (slot.date) {
            const idx = existingArr.findIndex((item) => normalizeMonthSlotItem(item).date === slot.date);
            if (idx >= 0) existingArr[idx] = slot;
          }
          if (slot.date && slot.startTime) {
            if (findSameDayOverlaps(slot.date, slot.startTime, slot.endTime, stu.id).length > 0) hadOverlap = true;
          }
        });
        stu.monthlySchedules[editorYM] = existingArr;
        stu.deletedMonthlyDates = (stu.deletedMonthlyDates || []).filter(
          (d) => !collectedMonthSlots.some((s) => s.date === d)
        );
        showToast(hadOverlap ? `Added dates for ${formatMonthReadable(editorYM)} (⚠️ Overlap)` : `Saved dates for ${formatMonthReadable(editorYM)}`);
      } else {
        const seriesList = normalizeSeriesList(stu);
        const alreadyHasSeries = seriesList.some(
          (s) => s.lessonDay === lessonDay && s.lessonTime === lessonTime && (s.lessonEndTime || '') === (lessonEndTime || '')
        );
        if (!alreadyHasSeries) {
          seriesList.push({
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
          });
        }
        stu.seriesList = seriesList;
        stu.lessonDay = lessonDay;
        stu.lessonTime = lessonTime;
        stu.lessonEndTime = lessonEndTime;
        stu.lessonDuration = computedDuration;
        if (lessonTime && findRecurringWeekdayOverlaps(lessonDay, lessonTime, lessonEndTime).length > 0) {
          hadOverlap = true;
        }
        showToast(hadOverlap ? 'Student updated (⚠️ Schedule overlap)' : 'Student updated');
      }
    } else {
      const yr = Number(state.viewingYear || new Date().getFullYear());
      const monthlySchedules = {};
      if (isMonthly && collectedMonthSlots.length > 0) {
        monthlySchedules[editorYM] = collectedMonthSlots;
        collectedMonthSlots.forEach((slot) => {
          if (slot.date && slot.startTime && findSameDayOverlaps(slot.date, slot.startTime, slot.endTime, null).length > 0) {
            hadOverlap = true;
          }
        });
      } else if (!isMonthly && lessonTime) {
        if (findRecurringWeekdayOverlaps(lessonDay, lessonTime, lessonEndTime).length > 0) {
          hadOverlap = true;
        }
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
      showToast(hadOverlap ? `Added ${name} (⚠️ Overlap detected)` : `Added ${name}`);
    }

    scheduleSave();
    closeModal('studentModal');
    renderAll();
  }

  // =========================================================================
  // Add Lesson Modal (+ Lesson Button with Calendar Date Carry-Forward)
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
    refreshAddLessonOverlapWarning();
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

    // Carry forward selected date from Schedule tab if on Schedule view; otherwise active month
    const carriedDateISO = state.selectedDate || getTodayISO();
    const carriedYM = state.viewMode === 'schedule'
      ? getYearMonth(carriedDateISO)
      : getActiveMonthYearMonth();

    const prefilledSlot = state.viewMode === 'schedule'
      ? [{ date: carriedDateISO, startTime: firstStu.lessonTime || '', endTime: firstStu.lessonEndTime || '', duration: '', time: firstStu.lessonTime || '' }]
      : (firstStu.monthlySchedules?.[carriedYM] || [{ date: '', startTime: '', endTime: '', duration: '', time: '' }]);

    document.getElementById('addLessonScheduleModeSelect').value = state.viewMode === 'schedule' ? 'monthly_dates' : 'recurring';
    document.getElementById('addLessonDaySelect').value = getShortWeekday(carriedDateISO) || firstStu.lessonDay || 'Sat';
    document.getElementById('addLessonStartTimeInput').value = firstStu.lessonTime || '';
    document.getElementById('addLessonEndTimeInput').value = firstStu.lessonEndTime || '';
    document.getElementById('addLessonMonthInput').value = carriedYM;
    document.getElementById('addLessonNotesInput').value = '';

    buildSlotRowsHTML(
      'addLessonDateInputs',
      'addLessonSlotCountDisplay',
      'addLessonDatesTitle',
      carriedYM,
      prefilledSlot,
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

    pushUndoSnapshot(`Schedule lesson for ${stu.name}`);
    invalidateOccurrenceCache();

    let hadOverlap = false;
    const computedDur = (startTime && endTime)
      ? `${computeDurationMinutesFromRange(startTime, endTime, '45m')}m`
      : (stu.lessonDuration || '45m');

    if (isSelectDates) {
      if (!stu.monthlySchedules) stu.monthlySchedules = {};
      const existingArr = Array.isArray(stu.monthlySchedules[editorYM]) ? [...stu.monthlySchedules[editorYM]] : [];
      const existingByDate = new Map(existingArr.map((item) => [normalizeMonthSlotItem(item).date, normalizeMonthSlotItem(item)]));

      collectedSlots.forEach((slot) => {
        if (!slot.date) return;
        const mergedSlot = {
          ...slot,
          notes: notes || existingByDate.get(slot.date)?.notes || ''
        };
        existingByDate.set(slot.date, mergedSlot);
        if (slot.startTime && findSameDayOverlaps(slot.date, slot.startTime, slot.endTime, null).length > 0) {
          hadOverlap = true;
        }
      });

      stu.monthlySchedules[editorYM] = Array.from(existingByDate.values());
      stu.deletedMonthlyDates = (stu.deletedMonthlyDates || []).filter(
        (d) => !collectedSlots.some((slot) => slot.date === d)
      );
      if (notes) stu.notes = notes;
      showToast(
        hadOverlap
          ? `Added lesson date(s) for ${stu.name} (⚠️ Overlap detected)`
          : `Added ${collectedSlots.length} lesson date(s) for ${stu.name}`
      );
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
      if (notes) stu.notes = notes;
      if (startTime && findRecurringWeekdayOverlaps(lessonDay, startTime, endTime).length > 0) {
        hadOverlap = true;
      }
      showToast(
        hadOverlap
          ? `Added weekly ${getFullDayName(lessonDay).toLowerCase()} lessons for ${stu.name} (⚠️ Overlap)`
          : `Added weekly ${getFullDayName(lessonDay).toLowerCase()} lessons for ${stu.name}`
      );
    }

    scheduleSave();
    closeModal('addLessonModal');
    renderAll();
  }

    // =========================================================================
  // Replacement Class Modal
  // =========================================================================
  function openReplacementModal(studentId, defaultDateISO = null) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    document.getElementById('replacementStudentId').value = stu.id;
    document.getElementById('replacementModalTitle').textContent = `Replacement — ${stu.name}`;
    document.getElementById('replacementModalSubtitle').textContent = `${stu.subject || 'Lesson'}${stu.grade ? ` • ${stu.grade}` : ''}`;

    const stats = getReplacementStats(stu);
    const missedList = getMissedDatesForStudent(stu);

    document.getElementById('replacementPoolSummary').innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 font-bold text-amber-800 dark:text-amber-300">
        <span>Total Absent Lessons (${state.viewingYear}): ${stats.missedCount}</span>
        <span>Booked: ${stats.bookedCount} • Remaining: ${stats.remainingToBook}</span>
      </div>
      <p class="text-[11px] text-slate-600 dark:text-zinc-300 mt-0.5">
        Only lessons marked Absent appear in the missed lesson list below.
      </p>
    `;

    const missedSelect = document.getElementById('replacementMissedDateSelect');
    if (missedList.length > 0) {
      missedSelect.innerHTML = missedList
        .map((m) => `<option value="${escapeHTML(m.date)}">${escapeHTML(m.label)}</option>`)
        .join('') + `<option value="">Extra / General Replacement Lesson</option>`;
      if (defaultDateISO && missedList.some((m) => m.date === defaultDateISO)) {
        missedSelect.value = defaultDateISO;
      }
    } else {
      missedSelect.innerHTML = `<option value="">Extra / General Replacement Lesson (0 Absent)</option>`;
    }

    const baseDate = defaultDateISO || state.selectedDate || getTodayISO();
    document.getElementById('replacementDateInput').value = shiftDateISO(baseDate, 1);
    document.getElementById('replacementTimeInput').value = stu.lessonTime || '16:00';
    document.getElementById('replacementEndTimeInput').value = stu.lessonEndTime || '';
    document.getElementById('replacementFeeInput').value = stu.lessonFee !== '' ? stu.lessonFee : '';
    document.getElementById('replacementNoteInput').value = '';

    renderStudentReplacementsInModal(stu.id);

    const modal = document.getElementById('replacementModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  function renderStudentReplacementsInModal(studentId) {
    const container = document.getElementById('studentReplacementsList');
    const reps = getStudentReplacements(studentId);

    if (reps.length === 0) {
      container.innerHTML = `<p class="text-xs text-slate-400 dark:text-zinc-500">No replacement classes booked for this student yet.</p>`;
      return;
    }

    container.innerHTML = reps.map((rep) => {
      const isCompleted = rep.status === 'completed';
      const rangeLabel = formatLessonTimeRange(rep.time, rep.endTime, rep.duration);
      return `
        <div class="p-2.5 rounded-xl bg-slate-100 dark:bg-iosDarkElevated flex items-center justify-between gap-2 text-xs">
          <div class="min-w-0">
            <div class="font-bold truncate">
              ${escapeHTML(formatDateWithDay(rep.date))} ${rangeLabel ? `• ${escapeHTML(rangeLabel)}` : ''}
              ${rep.fee !== '' && Number(rep.fee) > 0 ? `<span class="text-iosPurple">(${escapeHTML(formatRM(rep.fee))})</span>` : ''}
            </div>
            <div class="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
              ${rep.missedDate ? `Replaces ${escapeHTML(formatDateWithDay(rep.missedDate))}` : 'Extra lesson'}
              ${rep.note ? ` • ${escapeHTML(rep.note)}` : ''}
            </div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button type="button" data-modal-rep-notes="${escapeHTML(rep.id)}"
              class="px-2 py-1 rounded-lg font-bold ${rep.annotation ? 'bg-iosPurple text-white' : 'bg-white dark:bg-iosDarkCard'}">
              Notes
            </button>
            <button type="button" data-modal-rep-toggle="${escapeHTML(rep.id)}"
              class="px-2 py-1 rounded-lg font-bold ${isCompleted ? 'bg-iosGreen text-white' : 'bg-iosOrange/20 text-iosOrange'}">
              ${isCompleted ? 'Done' : 'Scheduled'}
            </button>
            <button type="button" data-modal-rep-del="${escapeHTML(rep.id)}"
              class="px-2 py-1 rounded-lg bg-iosRed/15 text-iosRed font-bold">
              Del
            </button>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-modal-rep-notes]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const repId = btn.getAttribute('data-modal-rep-notes');
        openAnnotationModal('replacement', studentId, null, repId);
      });
    });

    container.querySelectorAll('[data-modal-rep-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const repId = btn.getAttribute('data-modal-rep-toggle');
        const target = getStudentReplacements(studentId).find((r) => r.id === repId);
        if (target) {
          target.status = target.status === 'completed' ? 'scheduled' : 'completed';
          scheduleSave();
          renderStudentReplacementsInModal(studentId);
          renderAll();
        }
      });
    });

    container.querySelectorAll('[data-modal-rep-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const repId = btn.getAttribute('data-modal-rep-del');
        state.replacements[studentId] = getStudentReplacements(studentId).filter((r) => r.id !== repId);
        scheduleSave();
        openReplacementModal(studentId);
        renderAll();
        showToast('Replacement removed');
      });
    });
  }

  function saveReplacementFromModal(e) {
    e.preventDefault();
    const studentId = document.getElementById('replacementStudentId').value;
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    const missedDate = document.getElementById('replacementMissedDateSelect').value;
    const date = document.getElementById('replacementDateInput').value;
    const time = document.getElementById('replacementTimeInput').value || '16:00';
    const endTime = document.getElementById('replacementEndTimeInput').value || '';
    const feeRaw = document.getElementById('replacementFeeInput').value;
    const fee = feeRaw !== '' ? Math.max(0, parseFloat(feeRaw) || 0) : '';
    const note = document.getElementById('replacementNoteInput').value.trim();

    if (!date) {
      showToast('Please select a replacement date');
      return;
    }

    const timeErr = validateSameDayEndTime(time, endTime, 'Replacement');
    if (timeErr) {
      showToast(timeErr);
      return;
    }

    const computedDur = (time && endTime)
      ? `${computeDurationMinutesFromRange(time, endTime, '45m')}m`
      : (stu.lessonDuration || '45m');

    if (!state.replacements[studentId]) state.replacements[studentId] = [];
    state.replacements[studentId].push({
      id: generateId(),
      missedDate,
      date,
      time,
      endTime,
      duration: computedDur,
      fee,
      status: 'scheduled',
      note,
      annotation: ''
    });

    scheduleSave();
    openReplacementModal(studentId, missedDate || date);
    renderAll();
    showToast(`Replacement booked for ${formatDateWithDay(date)}`);
  }

  // =========================================================================
  // Apple Pencil / Touch Lesson Notes Pad
  // =========================================================================
  function getCanvasContextAndSize() {
    const canvas = document.getElementById('annotationCanvas');
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.max(window.devicePixelRatio || 1, 1);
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

    ctx.fillStyle = '#FFFDF9';
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
    ctx.lineWidth = 1;
    const spacing = 30;
    for (let y = spacing; y < height; y += spacing) {
      ctx.beginPath();
      ctx.moveTo(16, y);
      ctx.lineTo(width - 16, y);
      ctx.stroke();
    }

    if (annotationSession.baseImage) {
      ctx.drawImage(annotationSession.baseImage, 0, 0, width, height);
    }

    annotationSession.strokes.forEach((stroke) => {
      if (!stroke.points || stroke.points.length === 0) return;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = stroke.isEraser ? '#FFFDF9' : stroke.color;
      ctx.globalAlpha = stroke.isEraser ? 1 : stroke.alpha;
      ctx.lineWidth = stroke.size;

      ctx.beginPath();
      stroke.points.forEach((pt, index) => {
        const pressureFactor = pt.pressure && pt.pressure > 0 ? 0.65 + pt.pressure * 0.7 : 1;
        ctx.lineWidth = stroke.size * pressureFactor;
        if (index === 0) {
          ctx.moveTo(pt.x, pt.y);
        } else {
          ctx.lineTo(pt.x, pt.y);
        }
      });
      if (stroke.points.length === 1) {
        ctx.lineTo(stroke.points[0].x + 0.1, stroke.points[0].y + 0.1);
      }
      ctx.stroke();
      ctx.restore();
    });
  }

  function openAnnotationModal(targetType, studentId, dateISO, replacementId) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    annotationSession.targetType = targetType;
    annotationSession.studentId = studentId;
    annotationSession.dateISO = dateISO || state.selectedDate;
    annotationSession.replacementId = replacementId;
    annotationSession.strokes = [];
    annotationSession.currentStroke = null;
    annotationSession.isDrawing = false;
    annotationSession.baseImage = null;

    let existingDataURL = '';
    if (targetType === 'replacement' && replacementId) {
      const rep = getStudentReplacements(studentId).find((r) => r.id === replacementId);
      existingDataURL = rep?.annotation || '';
      document.getElementById('annotationModalTitle').textContent = `Replacement Notes — ${stu.name}`;
      document.getElementById('annotationModalSubtitle').textContent = rep ? `${formatDateWithDay(rep.date)} • ${stu.subject || 'Lesson'}` : '';
    } else {
      const rec = getRecord(studentId, annotationSession.dateISO);
      existingDataURL = rec.annotation || '';
      document.getElementById('annotationModalTitle').textContent = `Lesson Notes — ${stu.name}`;
      document.getElementById('annotationModalSubtitle').textContent = `${formatDateWithDay(annotationSession.dateISO)} • ${stu.subject || 'Lesson'}`;
    }

    const removeBtn = document.getElementById('removeSavedAnnotationBtn');
    removeBtn.classList.toggle('hidden', !existingDataURL);

    const modal = document.getElementById('annotationModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');

    requestAnimationFrame(() => {
      if (existingDataURL) {
        const img = new Image();
        img.onload = () => {
          annotationSession.baseImage = img;
          redrawAnnotationCanvas();
        };
        img.src = existingDataURL;
      } else {
        redrawAnnotationCanvas();
      }
    });
  }

  function setupAnnotationCanvasEvents() {
    const canvas = document.getElementById('annotationCanvas');

    function getPointerPos(e) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        pressure: e.pointerType === 'pen' ? e.pressure : 0.5
      };
    }

    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      annotationSession.isDrawing = true;
      const isEraser = annotationSession.mode === 'eraser';
      annotationSession.currentStroke = {
        isEraser,
        color: annotationSession.color,
        size: isEraser ? annotationSession.eraserSize : annotationSession.size,
        alpha: isEraser ? 1 : annotationSession.alpha,
        points: [getPointerPos(e)]
      };
      annotationSession.strokes.push(annotationSession.currentStroke);
      redrawAnnotationCanvas();
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!annotationSession.isDrawing || !annotationSession.currentStroke) return;
      e.preventDefault();
      annotationSession.currentStroke.points.push(getPointerPos(e));
      redrawAnnotationCanvas();
    });

    function endStroke(e) {
      if (!annotationSession.isDrawing) return;
      if (e && e.pointerId !== undefined) {
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch (err) {}
      }
      annotationSession.isDrawing = false;
      annotationSession.currentStroke = null;
    }

    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);

    document.getElementById('undoStrokeBtn').addEventListener('click', () => {
      annotationSession.strokes.pop();
      redrawAnnotationCanvas();
    });

    document.getElementById('clearCanvasBtn').addEventListener('click', () => {
      annotationSession.strokes = [];
      annotationSession.baseImage = null;
      redrawAnnotationCanvas();
    });

    document.getElementById('saveAnnotationBtn').addEventListener('click', () => {
      const dataURL = canvas.toDataURL('image/png');
      const { targetType, studentId, dateISO, replacementId } = annotationSession;

      if (targetType === 'replacement' && replacementId) {
        const rep = getStudentReplacements(studentId).find((r) => r.id === replacementId);
        if (rep) rep.annotation = dataURL;
        renderStudentReplacementsInModal(studentId);
      } else {
        if (!state.records[studentId]) state.records[studentId] = {};
        const existing = state.records[studentId][dateISO] || { status: 'unmarked', note: '', annotation: '' };
        state.records[studentId][dateISO] = { ...existing, annotation: dataURL };
      }

      scheduleSave();
      closeModal('annotationModal');
      renderAll();
      showToast('Lesson notes saved');
    });

    document.getElementById('removeSavedAnnotationBtn').addEventListener('click', () => {
      const { targetType, studentId, dateISO, replacementId } = annotationSession;
      if (targetType === 'replacement' && replacementId) {
        const rep = getStudentReplacements(studentId).find((r) => r.id === replacementId);
        if (rep) rep.annotation = '';
        renderStudentReplacementsInModal(studentId);
      } else if (state.records[studentId]?.[dateISO]) {
        state.records[studentId][dateISO].annotation = '';
      }
      scheduleSave();
      closeModal('annotationModal');
      renderAll();
      showToast('Saved lesson notes deleted');
    });

    document.querySelectorAll('#penColorGroup button[data-pen-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        annotationSession.color = btn.getAttribute('data-pen-color');
        if (annotationSession.mode === 'eraser') {
          annotationSession.mode = 'pen';
          syncPenToolModeButtons();
        }
        document.querySelectorAll('#penColorGroup button[data-pen-color]').forEach((b) => {
          b.classList.remove('ring-2', 'ring-offset-2', 'ring-iosBlue', 'dark:ring-offset-iosDarkCard');
        });
        btn.classList.add('ring-2', 'ring-offset-2', 'ring-iosBlue', 'dark:ring-offset-iosDarkCard');
      });
    });

    function syncPenToolModeButtons() {
      document.querySelectorAll('#penModeGroup button[data-tool-mode]').forEach((b) => {
        const bMode = b.getAttribute('data-tool-mode');
        const isMatch = bMode === 'eraser'
          ? annotationSession.mode === 'eraser'
          : (annotationSession.mode === 'pen' &&
             Number(b.getAttribute('data-pen-size')) === annotationSession.size &&
             Number(b.getAttribute('data-pen-alpha')) === annotationSession.alpha);

        if (isMatch) {
          b.classList.add('bg-iosBlue', 'text-white');
          b.classList.remove('text-slate-600', 'dark:text-zinc-300');
        } else {
          b.classList.remove('bg-iosBlue', 'text-white');
          b.classList.add('text-slate-600', 'dark:text-zinc-300');
        }
      });
    }

    document.querySelectorAll('#penModeGroup button[data-tool-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const toolMode = btn.getAttribute('data-tool-mode');
        if (toolMode === 'eraser') {
          annotationSession.mode = 'eraser';
          annotationSession.eraserSize = Number(btn.getAttribute('data-eraser-size')) || 22;
        } else {
          annotationSession.mode = 'pen';
          annotationSession.size = Number(btn.getAttribute('data-pen-size')) || 2;
          annotationSession.alpha = Number(btn.getAttribute('data-pen-alpha')) || 1;
        }
        syncPenToolModeButtons();
      });
    });

    window.addEventListener('resize', () => {
      const modal = document.getElementById('annotationModal');
      if (!modal.classList.contains('hidden')) {
        redrawAnnotationCanvas();
      }
    });
  }

  // =========================================================================
  // Backup, Year Archive, Monthly Reports, CSV & WhatsApp Exports
  // =========================================================================
  function renderToolsYearControls() {
    const yearSelect = document.getElementById('yearSwitchSelect');
    const allYears = new Set([
      Number(state.activeYear),
      Number(state.viewingYear),
      new Date().getFullYear(),
      ...state.archivedYears.map((y) => Number(y.year))
    ]);

    const sortedYears = Array.from(allYears).filter(Boolean).sort((a, b) => b - a);
    yearSelect.innerHTML = sortedYears
      .map((yr) => `<option value="${yr}">${yr}${yr === Number(state.activeYear) ? ' (Current)' : ' (Archived)'}</option>`)
      .join('');
    yearSelect.value = String(state.viewingYear);

    const nextYear = Math.max(new Date().getFullYear(), Number(state.activeYear) + 1);
    document.getElementById('startNewYearBtnLabel').textContent = `Backup ${state.activeYear} & Start ${nextYear}`;

    const archiveListEl = document.getElementById('archivedYearsList');
    if (state.archivedYears.length === 0) {
      archiveListEl.innerHTML = `<p class="text-[11px] text-slate-500 dark:text-zinc-400">No archived years yet.</p>`;
    } else {
      archiveListEl.innerHTML = state.archivedYears.map((a) => `
        <div class="flex items-center justify-between text-[11px] px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-iosDarkCard">
          <span class="font-bold">Year ${a.year} (${a.studentCount || 0} students)</span>
          <button type="button" data-view-archive-year="${a.year}" class="text-iosBlue font-bold hover:underline">
            ${Number(state.viewingYear) === Number(a.year) ? 'Viewing' : 'Open'}
          </button>
        </div>
      `).join('');

      archiveListEl.querySelectorAll('[data-view-archive-year]').forEach((btn) => {
        btn.addEventListener('click', () => {
          switchViewingYear(btn.getAttribute('data-view-archive-year'));
          closeModal('toolsModal');
        });
      });
    }
  }

  function exportMonthlyReportCSV(yearMonth) {
    const [y, m] = yearMonth.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    const prefix = `${yearMonth}-`;
    const rows = [
      ['Month', 'Student Name', 'Subject', 'Grade', 'Monthly Fee (RM)', 'Payment Status', 'Paid Date', 'Present Count', 'Absent Count', 'Booked Replacements', 'Completed Replacements']
    ];

    state.students.forEach((stu) => {
      const payInfo = getPaymentInfo(stu.id, yearMonth);
      const fee = getEffectiveMonthlyFee(stu);
      const stuRecs = state.records[stu.id] || {};
      let presentCnt = 0;
      let absentCnt = 0;

      Object.keys(stuRecs).forEach((d) => {
        if (d.startsWith(prefix)) {
          if (stuRecs[d]?.status === 'present') presentCnt++;
          if (stuRecs[d]?.status === 'absent') absentCnt++;
        }
      });

      const reps = getStudentReplacements(stu.id).filter((r) => (r.date || '').startsWith(prefix) || (r.missedDate || '').startsWith(prefix));
      const repBooked = reps.length;
      const repCompleted = reps.filter((r) => r.status === 'completed').length;

      rows.push([
        formatMonthReadable(yearMonth),
        stu.name,
        stu.subject,
        stu.grade || '',
        fee > 0 ? String(fee) : '0',
        payInfo.paid ? 'Paid' : 'Unpaid',
        payInfo.paidDate || '',
        String(presentCnt),
        String(absentCnt),
        String(repBooked),
        String(repCompleted)
      ]);
    });

    const csvContent = rows
      .map((r) => r.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `attendance-fees-${yearMonth}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported ${formatMonthReadable(yearMonth)} CSV`);
  }

  function copyMonthlyFeesSummary(yearMonth) {
    const monthTitle = formatMonthReadable(yearMonth);
    const lines = [`${state.appTitle} — ${monthTitle} Fee Summary`];
    let paidTotal = 0;
    let unpaidTotal = 0;

    state.students.forEach((stu) => {
      const fee = getEffectiveMonthlyFee(stu);
      const info = getPaymentInfo(stu.id, yearMonth);
      if (info.paid) {
        paidTotal += fee;
        lines.push(`• ${stu.name} (${stu.grade || stu.subject || 'Lesson'}): ${formatRM(fee)} — PAID${info.paidDate ? ` (${info.paidDate})` : ''}`);
      } else {
        unpaidTotal += fee;
        lines.push(`• ${stu.name} (${stu.grade || stu.subject || 'Lesson'}): ${formatRM(fee)} — UNPAID`);
      }
    });

    lines.push('');
    lines.push(`Collected: ${formatRM(paidTotal)} | Outstanding: ${formatRM(unpaidTotal)}`);
    const text = lines.join('\n');

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast(`Copied ${monthTitle} fee summary`));
    } else {
      showToast('Clipboard unavailable');
    }
  }

  function copyWhatsappSummary() {
    const slots = getStudentsForDate(state.selectedDate);
    const dateLabel = formatDateWithDay(state.selectedDate);
    const lines = [`${state.appTitle} — ${dateLabel}`];

    if (slots.length === 0) {
      lines.push('No classes scheduled.');
    } else {
      slots.forEach((slot) => {
        const stu = slot.student;
        const rec = getRecord(stu.id, slot.date);
        const statusText = rec.status === 'present' ? 'Present' : rec.status === 'absent' ? 'Absent' : 'Unmarked';
        const rangeLabel = formatLessonTimeRange(slot.time, slot.endTime, slot.duration);
        const timeStr = rangeLabel ? `[${rangeLabel}] ` : '';
        const repTag = slot.isReplacement ? ' (Replacement)' : '';
        const noteStr = rec.note ? ` — ${rec.note}` : '';
        lines.push(`• ${timeStr}${stu.name} (${stu.subject || 'Lesson'})${repTag}: ${statusText}${noteStr}`);
      });
    }

    const summary = lines.join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(summary).then(() => showToast('Copied day summary'));
    } else {
      showToast('Clipboard unavailable');
    }
  }

  function exportFullYearCSV() {
    const rows = [
      ['Date', 'Weekday', 'Student Name', 'Subject', 'Grade', 'Monthly Fee (RM)', 'Month Paid Status', 'Start Time', 'End Time', 'Duration', 'Lesson Type', 'Attendance Status', 'Notes', 'Has Handwriting Notes']
    ];

    state.students.forEach((stu) => {
      const stuRecords = state.records[stu.id] || {};
      Object.keys(stuRecords).sort().forEach((dateISO) => {
        const rec = stuRecords[dateISO];
        const ym = getYearMonth(dateISO);
        const payInfo = getPaymentInfo(stu.id, ym);
        const fee = getEffectiveMonthlyFee(stu);
        const occ = getOccurrenceOnDate(stu, dateISO);
        const sTime = occ?.time ?? stu.lessonTime ?? '';
        const eTime = occ?.endTime ?? stu.lessonEndTime ?? '';
        const dur = formatComputedDurationLabel(sTime, eTime, occ?.duration ?? stu.lessonDuration ?? '');
        rows.push([
          dateISO,
          getFullDayName(getShortWeekday(dateISO)),
          stu.name,
          stu.subject,
          stu.grade || '',
          fee > 0 ? String(fee) : '0',
          payInfo.paid ? 'Paid' : 'Unpaid',
          sTime,
          eTime,
          dur,
          'Regular Lesson',
          rec.status || 'unmarked',
          rec.note || '',
          rec.annotation ? 'Yes' : 'No'
        ]);
      });

      getStudentReplacements(stu.id).forEach((rep) => {
        const ym = getYearMonth(rep.date);
        const payInfo = getPaymentInfo(stu.id, ym);
        const fee = getEffectiveMonthlyFee(stu);
        const dur = formatComputedDurationLabel(rep.time, rep.endTime, rep.duration);
        rows.push([
          rep.date,
          getFullDayName(getShortWeekday(rep.date)),
          stu.name,
          stu.subject,
          stu.grade || '',
          fee > 0 ? String(fee) : '0',
          payInfo.paid ? 'Paid' : 'Unpaid',
          rep.time || '',
          rep.endTime || '',
          dur,
          `Replacement (Missed ${rep.missedDate || 'N/A'})`,
          rep.status || 'scheduled',
          rep.note || '',
          rep.annotation ? 'Yes' : 'No'
        ]);
      });
    });

    const csvContent = rows
      .map((r) => r.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fortissimo-attendance-${state.viewingYear}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported ${state.viewingYear} CSV`);
  }

  function exportBackupJSON() {
    const payload = buildFullBackupPayload(state.viewingYear);
    triggerJsonDownload(payload, `fortissimo-attendance-backup-${state.viewingYear}.json`);
    showToast('Backup JSON downloaded');
  }

  function importBackupJSON(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async function (event) {
      try {
        const parsed = JSON.parse(event.target.result);
        if (!parsed || !Array.isArray(parsed.students)) {
          throw new Error('Invalid backup format');
        }
        invalidateOccurrenceCache();
        undoStack = [];
        updateUndoButtonUI();
        if (parsed.appTitle) applyAppTitle(parsed.appTitle);
        if (parsed.activeYear) state.activeYear = Number(parsed.activeYear);
        if (parsed.exportedYear) state.viewingYear = Number(parsed.exportedYear);
        if (Array.isArray(parsed.archivedYears)) state.archivedYears = parsed.archivedYears;
        state.gradeFees = normalizeGradeFees(parsed.gradeFees || state.gradeFees);
        state.students = normalizeStudents(parsed.students);
        state.records = parsed.records && typeof parsed.records === 'object' ? parsed.records : {};
        state.replacements = normalizeReplacements(parsed.replacements);
        state.payments = normalizePayments(parsed.payments);
        state.rosterMonth = `${state.viewingYear}-${getYearMonth(state.selectedDate).slice(5, 7)}`;

        await persistAllToDB();
        renderToolsYearControls();
        renderAll();
        showToast('Backup restored to IndexedDB');
      } catch (err) {
        showToast('Could not read JSON backup file');
      }
    };
    reader.readAsText(file);
  }

  // =========================================================================
  // Theme & Service Worker
  // =========================================================================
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

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./service.js').catch(() => {});
      });
    }
  }

  // =========================================================================
  // Event Listeners & Initialization
  // =========================================================================
  function bindEvents() {
    document.getElementById('undoActionBtn').addEventListener('click', performUndo);
    document.getElementById('themeToggleBtn').addEventListener('click', toggleTheme);

    document.getElementById('appTitleDisplayBtn').addEventListener('click', startEditingAppTitle);
    const appTitleInput = document.getElementById('appTitleInput');
    appTitleInput.addEventListener('blur', () => finishEditingAppTitle(true));
    appTitleInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        finishEditingAppTitle(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finishEditingAppTitle(false);
      }
    });

    // Shared Month Range Slider & Buttons (Schedule & Fees)
    document.getElementById('headerMonthRangeSlider').addEventListener('input', (e) => {
      const idx = parseInt(e.target.value, 10) || 0;
      const months = getViewingYearMonths();
      if (months[idx]) setActiveMonth(months[idx]);
    });
    document.getElementById('headerPrevMonthBtn').addEventListener('click', () => shiftActiveMonth(-1));
    document.getElementById('headerNextMonthBtn').addEventListener('click', () => shiftActiveMonth(1));
    document.getElementById('headerTodayBtn').addEventListener('click', () => {
      const today = getTodayISO();
      state.selectedDate = today;
      state.rosterMonth = getYearMonth(today);
      state.rosterAllMonths = false;
      state.scheduleScope = 'day';
      syncMonthSlidersUI();
      renderAll();
    });

    // Roster Month Range Slider & Buttons
    document.getElementById('rosterMonthRangeSlider').addEventListener('input', (e) => {
      const idx = parseInt(e.target.value, 10) || 0;
      const months = getViewingYearMonths();
      if (months[idx]) setActiveMonth(months[idx]);
    });
    document.getElementById('rosterPrevMonthBtn').addEventListener('click', () => shiftActiveMonth(-1));
    document.getElementById('rosterNextMonthBtn').addEventListener('click', () => shiftActiveMonth(1));
    document.getElementById('rosterAllMonthsBtn').addEventListener('click', () => {
      state.rosterAllMonths = !state.rosterAllMonths;
      syncMonthSlidersUI();
      renderAll();
    });

    // Segmented View Tabs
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
    document.getElementById('openAddLessonBtn').addEventListener('click', openAddLessonModal);

    // Add Lesson Modal bindings
    document.getElementById('addLessonStudentSelect').addEventListener('change', syncAddLessonStudentInfo);
    document.getElementById('addLessonScheduleModeSelect').addEventListener('change', syncAddLessonScheduleUI);
    document.getElementById('addLessonDaySelect').addEventListener('change', refreshAddLessonOverlapWarning);
    document.getElementById('addLessonStartTimeInput').addEventListener('input', refreshAddLessonOverlapWarning);
    document.getElementById('addLessonEndTimeInput').addEventListener('input', refreshAddLessonOverlapWarning);

    document.getElementById('addLessonMonthInput').addEventListener('change', (e) => {
      const nextYM = e.target.value || getActiveMonthYearMonth();
      const existingSlots = collectSlotRowsFromContainer('#addLessonDateInputs', 'addlesson');
      buildSlotRowsHTML('addLessonDateInputs', 'addLessonSlotCountDisplay', 'addLessonDatesTitle', nextYM, existingSlots, 'addlesson');
      refreshAddLessonOverlapWarning();
    });

    document.getElementById('addLessonAddDateBtn').addEventListener('click', () => {
      const ym = document.getElementById('addLessonMonthInput').value || getActiveMonthYearMonth();
      const currentSlots = collectSlotRowsFromContainer('#addLessonDateInputs', 'addlesson');
      const allCards = document.querySelectorAll('#addLessonDateInputs [data-addlesson-slot-card]');
      const expanded = [];
      allCards.forEach((card, i) => {
        expanded.push(currentSlots[i] || { date: '', startTime: '', endTime: '', duration: '', time: '' });
      });
      expanded.push({ date: '', startTime: '', endTime: '', duration: '', time: '' });
      buildSlotRowsHTML('addLessonDateInputs', 'addLessonSlotCountDisplay', 'addLessonDatesTitle', ym, expanded, 'addlesson');
      refreshAddLessonOverlapWarning();
    });

    document.getElementById('addLessonRemoveDateBtn').addEventListener('click', () => {
      const ym = document.getElementById('addLessonMonthInput').value || getActiveMonthYearMonth();
      const allCards = document.querySelectorAll('#addLessonDateInputs [data-addlesson-slot-card]');
      if (allCards.length <= 1) return;
      const currentSlots = collectSlotRowsFromContainer('#addLessonDateInputs', 'addlesson');
      const expanded = [];
      for (let i = 0; i < allCards.length - 1; i++) {
        expanded.push(currentSlots[i] || { date: '', startTime: '', endTime: '', duration: '', time: '' });
      }
      buildSlotRowsHTML('addLessonDateInputs', 'addLessonSlotCountDisplay', 'addLessonDatesTitle', ym, expanded, 'addlesson');
      refreshAddLessonOverlapWarning();
    });

    document.getElementById('addLessonForm').addEventListener('submit', saveLessonFromAddModal);

    // Edit Lesson dd/mm/yyyy + date picker sync + live overlap check
    const editLessonDateDisplayInput = document.getElementById('editLessonDateDisplayInput');
    const editLessonDatePicker = document.getElementById('editLessonDatePicker');

    editLessonDatePicker.addEventListener('change', (e) => {
      if (e.target.value) {
        editLessonDateDisplayInput.value = formatDateDDMMYYYY(e.target.value);
        refreshStudentModalOverlapWarning();
      }
    });

    editLessonDateDisplayInput.addEventListener('input', (e) => {
      const parsed = parseDDMMYYYYToISO(e.target.value);
      if (parsed) {
        editLessonDatePicker.value = parsed;
      }
      refreshStudentModalOverlapWarning();
    });

    document.getElementById('editLessonStartTimeInput').addEventListener('input', refreshStudentModalOverlapWarning);
    document.getElementById('editLessonEndTimeInput').addEventListener('input', refreshStudentModalOverlapWarning);
    document.getElementById('studentDaySelect').addEventListener('change', refreshStudentModalOverlapWarning);
    document.getElementById('studentTimeInput').addEventListener('input', refreshStudentModalOverlapWarning);
    document.getElementById('studentEndTimeInput').addEventListener('input', refreshStudentModalOverlapWarning);

    // Grade selection inside Student modal auto-fills monthly fee
    document.getElementById('studentGradeSelect').addEventListener('change', (e) => {
      const selectedName = e.target.value;
      document.getElementById('studentGradeInput').value = selectedName;
      const entry = getGradeFeeEntry(selectedName);
      if (entry && entry.amount > 0) {
        document.getElementById('studentMonthlyFeeInput').value = entry.amount;
      }
    });

    document.getElementById('studentGradeInput').addEventListener('input', (e) => {
      const typed = e.target.value;
      const entry = getGradeFeeEntry(typed);
      if (entry && entry.amount > 0) {
        document.getElementById('studentMonthlyFeeInput').value = entry.amount;
      }
    });

    document.getElementById('studentScheduleModeSelect').addEventListener('change', syncStudentModalLayout);

    document.getElementById('monthlyScheduleMonthInput').addEventListener('change', (e) => {
      const nextYM = e.target.value || getActiveMonthYearMonth();
      const existingSlots = collectMonthlyDateSlotsFromUI();
      renderMonthlyDateSlots(nextYM, existingSlots);
      refreshStudentModalOverlapWarning();
    });

    document.getElementById('addMonthlySlotBtn').addEventListener('click', () => {
      const ym = document.getElementById('monthlyScheduleMonthInput').value || getActiveMonthYearMonth();
      const allCards = document.querySelectorAll('#monthlyLessonDateInputs [data-monthly-slot-card]');
      const currentSlots = collectMonthlyDateSlotsFromUI();
      const expanded = [];
      allCards.forEach((card, i) => {
        expanded.push(currentSlots[i] || { date: '', startTime: '', endTime: '', duration: '', time: '' });
      });
      expanded.push({ date: '', startTime: '', endTime: '', duration: '', time: '' });
      renderMonthlyDateSlots(ym, expanded);
      refreshStudentModalOverlapWarning();
    });

    document.getElementById('removeMonthlySlotBtn').addEventListener('click', () => {
      const ym = document.getElementById('monthlyScheduleMonthInput').value || getActiveMonthYearMonth();
      const allCards = document.querySelectorAll('#monthlyLessonDateInputs [data-monthly-slot-card]');
      if (allCards.length <= 1) return;
      const currentSlots = collectMonthlyDateSlotsFromUI();
      const expanded = [];
      for (let i = 0; i < allCards.length - 1; i++) {
        expanded.push(currentSlots[i] || { date: '', startTime: '', endTime: '', duration: '', time: '' });
      }
      renderMonthlyDateSlots(ym, expanded);
      refreshStudentModalOverlapWarning();
    });

    document.getElementById('studentForm').addEventListener('submit', saveStudentFromModal);
    document.getElementById('replacementForm').addEventListener('submit', saveReplacementFromModal);

    document.getElementById('deleteStudentBtn').addEventListener('click', () => {
      const editId = document.getElementById('editStudentId').value;
      const instanceDateISO = document.getElementById('editInstanceDate').value;
      const stu = state.students.find((s) => s.id === editId);
      if (!stu) return;

      if (instanceDateISO) {
        openConfirm(
          'Delete Single Lesson',
          `Delete only ${stu.name}'s lesson on ${formatDateWithDay(instanceDateISO)}?\nOther scheduled lessons will not be affected.`,
          () => {
            pushUndoSnapshot(`Delete ${stu.name}'s lesson (${formatDateDDMMYYYY(instanceDateISO)})`);
            deleteSingleLessonEvent(editId, instanceDateISO);
            scheduleSave(true);
            closeModal('studentModal');
            renderAll();
            showToast(`Deleted lesson on ${formatDateDDMMYYYY(instanceDateISO)}`);
          },
          'Delete Lesson'
        );
        return;
      }

      openConfirm(
        'Delete Student',
        `Remove ${stu.name} and all their attendance, replacement, and fee records?`,
        () => {
          pushUndoSnapshot(`Delete student "${stu.name}"`);
          invalidateOccurrenceCache();
          state.students = state.students.filter((s) => s.id !== editId);
          delete state.records[editId];
          delete state.replacements[editId];
          delete state.payments[editId];
          scheduleSave(true);
          closeModal('studentModal');
          renderAll();
          showToast(`Deleted ${stu.name}`);
        },
        'Delete Student'
      );
    });

    document.getElementById('openToolsBtn').addEventListener('click', async () => {
      renderToolsYearControls();
      await updateStorageBadge();
      const modal = document.getElementById('toolsModal');
      modal.classList.remove('hidden');
      modal.classList.add('flex');
    });

    document.getElementById('yearSwitchSelect').addEventListener('change', (e) => {
      switchViewingYear(e.target.value);
    });

    const handleRolloverTrigger = () => {
      const oldYear = Number(state.activeYear);
      const nextYear = Math.max(new Date().getFullYear(), oldYear + 1);
      openConfirm(
        `Archive ${oldYear} & Start ${nextYear}?`,
        `1. Downloads a full JSON backup of ${oldYear}.\n2. Archives ${oldYear} attendance, replacements & fees safely in IndexedDB.\n3. Starts a clean ${nextYear} log keeping all ${state.students.length} students & grade rates.`,
        () => {
          closeModal('toolsModal');
          performAnnualRollover();
        },
        `Start ${nextYear}`,
        false
      );
    };

    document.getElementById('startNewYearBtn').addEventListener('click', handleRolloverTrigger);
    document.getElementById('bannerRolloverBtn').addEventListener('click', handleRolloverTrigger);

    document.getElementById('exportMonthlyAttendanceFeesBtn').addEventListener('click', () => {
      exportMonthlyReportCSV(getActiveMonthYearMonth());
    });
    document.getElementById('copyMonthlyFeesSummaryBtn').addEventListener('click', () => {
      copyMonthlyFeesSummary(getActiveMonthYearMonth());
    });

    document.getElementById('copyWhatsappBtn').addEventListener('click', copyWhatsappSummary);
    document.getElementById('exportCsvBtn').addEventListener('click', exportFullYearCSV);
    document.getElementById('exportJsonBtn').addEventListener('click', exportBackupJSON);
    document.getElementById('importJsonInput').addEventListener('change', (e) => {
      importBackupJSON(e.target.files[0]);
      e.target.value = '';
    });

    document.getElementById('clearAllDataBtn').addEventListener('click', () => {
      openConfirm(
        'Clear All Data',
        `Delete all students, grade rates, attendance logs, replacements, and fee records in ${state.viewingYear}?`,
        async () => {
          invalidateOccurrenceCache();
          undoStack = [];
          updateUndoButtonUI();
          state.students = [];
          state.records = {};
          state.replacements = {};
          state.payments = {};
          await idbDeleteYear(state.viewingYear);
          await persistAllToDB();
          closeModal('toolsModal');
          renderAll();
          showToast('All data cleared');
        },
        'Clear All'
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
  // Boot
  // =========================================================================
  async function boot() {
    initTheme();
    applyAppTitle(state.appTitle);
    setupAnnotationCanvasEvents();
    bindEvents();
    await initDatabaseAndLoad();
    renderAll();
    registerServiceWorker();
  }

  boot();
})();


 
