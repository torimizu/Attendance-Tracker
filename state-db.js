(function (App) {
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
  const SYNC_META_KEY = 'fortissimo_sync_meta_v1';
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
  let dirtyCrossYears = new Set();
  let lastSavedStudentsJSON = '';

  function markCrossYearDirty(yearNum) {
    const yr = Number(yearNum);
    if (Number.isFinite(yr)) dirtyCrossYears.add(yr);
  }

  function invalidateOccurrenceCache() {
    rangeOccCache.clear();
  }

  const _nowInit = new Date();
  const _todayInitISO = `${_nowInit.getFullYear()}-${String(_nowInit.getMonth() + 1).padStart(2, '0')}-${String(_nowInit.getDate()).padStart(2, '0')}`;

  function loadSyncMetaFromStorage() {
    try {
      const raw = JSON.parse(localStorage.getItem(SYNC_META_KEY) || '{}');
      return {
        revision: Number(raw.revision || 0),
        updatedAt: String(raw.updatedAt || ''),
        lastSyncedAt: String(raw.lastSyncedAt || ''),
        lastRemoteUpdatedAt: String(raw.lastRemoteUpdatedAt || ''),
        isDirty: Boolean(raw.isDirty),
        deviceId: String(raw.deviceId || ''),
        email: String(raw.email || '')
      };
    } catch (e) {
      return {
        revision: 0,
        updatedAt: '',
        lastSyncedAt: '',
        lastRemoteUpdatedAt: '',
        isDirty: false,
        deviceId: '',
        email: ''
      };
    }
  }

  let state = {
    appTitle: localStorage.getItem(APP_TITLE_KEY) || 'Fortissimo Music Attendance',
    activeYear: new Date().getFullYear(),
    viewingYear: new Date().getFullYear(),
    archivedYears: [],
    gradeFees: [],
    students: [],
    records: {},
    crossYearRecords: {},
    replacements: {},
    payments: {},
    syncMeta: loadSyncMetaFromStorage(),
    selectedDate: _todayInitISO,
    rosterMonth: _todayInitISO.slice(0, 7),
    rosterAllMonths: false,
    rosterStatusFilter: 'ALL',
    feesStatusFilter: 'ALL',
    feesInstrumentFilter: 'ALL',
    selectedSubjectFilter: 'ALL',
    searchQuery: '',
    viewMode: localStorage.getItem(VIEW_MODE_KEY) || 'roster',
    scheduleScope: 'day'
  };

  function getSyncMeta() {
    if (!state.syncMeta) state.syncMeta = loadSyncMetaFromStorage();
    return state.syncMeta;
  }

  function updateSyncMeta(patch) {
    state.syncMeta = { ...getSyncMeta(), ...(patch || {}) };
    try {
      localStorage.setItem(SYNC_META_KEY, JSON.stringify(state.syncMeta));
    } catch (e) {}
    return state.syncMeta;
  }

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
      crossYearRecords: deepClone(state.crossYearRecords || {}),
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
      App.showToast('Nothing to undo');
      return;
    }
    const snapshot = undoStack.pop();
    state.students = normalizeStudents(snapshot.students);
    state.records = snapshot.records || {};
    if (snapshot.crossYearRecords && typeof snapshot.crossYearRecords === 'object') {
      state.crossYearRecords = snapshot.crossYearRecords;
      Object.keys(state.crossYearRecords).forEach((y) => markCrossYearDirty(Number(y)));
    }
    state.replacements = normalizeReplacements(snapshot.replacements);
    state.payments = normalizePayments(snapshot.payments);
    invalidateOccurrenceCache();
    updateUndoButtonUI();
    scheduleSave(true);
    App.renderAll();
    App.showToast(`Undid: ${snapshot.label}`);
  }

  function clearUndoStack() {
    undoStack = [];
    updateUndoButtonUI();
  }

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

  async function persistAllToDB(opts = {}) {
    try {
      const markDirty = opts.markDirty !== false;
      if (markDirty) {
        updateSyncMeta({
          updatedAt: new Date().toISOString(),
          isDirty: true,
          deviceId: App.getDeviceId ? App.getDeviceId() : getSyncMeta().deviceId
        });
      }
      await idbPut(STORE_META, {
        key: 'app_config',
        appTitle: state.appTitle,
        activeYear: state.activeYear,
        archivedYears: state.archivedYears,
        gradeFees: state.gradeFees,
        syncMeta: getSyncMeta(),
        updatedAt: new Date().toISOString()
      });
      const studentsJSON = JSON.stringify(state.students);
      if (opts.forceStudents || studentsJSON !== lastSavedStudentsJSON) {
        await idbReplaceStudents(state.students);
        lastSavedStudentsJSON = studentsJSON;
      }

      if (!state.crossYearRecords) state.crossYearRecords = {};
      const curYr = Number(state.viewingYear);
      state.crossYearRecords[curYr] = state.records;

      await idbPut(STORE_YEARS, {
        year: curYr,
        records: state.records,
        replacements: state.replacements,
        payments: state.payments,
        updatedAt: new Date().toISOString()
      });

      for (const yrNum of Array.from(dirtyCrossYears)) {
        if (!Number.isFinite(yrNum) || yrNum === curYr) {
          dirtyCrossYears.delete(yrNum);
          continue;
        }
        const existing = await idbGet(STORE_YEARS, yrNum);
        await idbPut(STORE_YEARS, {
          ...(existing || {}),
          year: yrNum,
          records: state.crossYearRecords[yrNum] || {},
          replacements: (existing && existing.replacements && !Array.isArray(existing.replacements)) ? existing.replacements : {},
          payments: (existing && existing.payments && typeof existing.payments === 'object') ? existing.payments : {},
          updatedAt: new Date().toISOString()
        });
        dirtyCrossYears.delete(yrNum);
      }

      updateStorageBadge();
      if (markDirty && typeof App.scheduleCloudSync === 'function') {
        App.scheduleCloudSync();
      }
    } catch (err) {
      console.error('IndexedDB save failed:', err);
      App.showToast('Database write warning');
    }
  }

  function scheduleSave(immediate = false) {
    clearTimeout(saveDebounceTimer);
    if (immediate) {
      persistAllToDB({ markDirty: true });
      return;
    }
    saveDebounceTimer = setTimeout(() => {
      persistAllToDB({ markDirty: true });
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
    const yDiff = Number(state.viewingYear) - Number(state.activeYear);
    const yTag = yDiff === 0 ? ' (Current)' : (yDiff > 0 ? ' (Upcoming)' : ' (Past)');
    el.textContent = `IndexedDB Active • Year ${state.viewingYear}${yTag}${estText}`;
  }

  function normalizeMonthSlotItem(item) {
    if (item && typeof item === 'object') {
      const startTime = String(item.startTime || item.time || '').trim();
      const duration = String(item.duration || '').trim();
      let endTime = String(item.endTime || '').trim();
      if (!endTime && startTime && duration) {
        const sMin = App.timeToMinutes(startTime);
        if (sMin !== null) {
          endTime = App.minutesToTime24(sMin + App.computeDurationMinutesFromRange(startTime, '', duration));
        }
      }
      return {
        date: String(item.date || '').trim(),
        startTime,
        endTime,
        duration,
        time: startTime,
        notes: String(item.notes || '').trim(),
        countMonth: String(item.countMonth || '').trim()
      };
    }
    return {
      date: String(item || '').trim(),
      startTime: '',
      endTime: '',
      duration: '',
      time: '',
      notes: '',
      countMonth: ''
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
        id: s.id || App.generateId(),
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
        id: App.generateId(),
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

  function normalizeGradeFees(list) {
    if (!Array.isArray(list)) return [];
    return list.map((g) => ({
      id: g.id || App.generateId(),
      instrument: String(g.instrument ?? '').trim(),
      name: String(g.name ?? ''),
      amount: g.amount !== undefined && g.amount !== '' ? Math.max(0, Number(g.amount) || 0) : 0,
      requiredMinutes: g.requiredMinutes !== undefined && g.requiredMinutes !== '' ? Math.max(0, Math.round(Number(g.requiredMinutes) || 0)) : 0,
      lessonMinutes: g.lessonMinutes !== undefined && g.lessonMinutes !== '' ? Math.max(0, Math.round(Number(g.lessonMinutes) || 0)) : 0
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
        id: stu.id || App.generateId(),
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
        id: r.id || App.generateId(),
        missedDate: r.missedDate || '',
        date: r.date || App.getTodayISO(),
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
        if (meta.appTitle) App.applyAppTitle(meta.appTitle);
        state.activeYear = Math.max(Number(meta.activeYear) || currentCalendarYear, currentCalendarYear);
        state.viewingYear = state.activeYear;
        state.archivedYears = Array.isArray(meta.archivedYears) ? meta.archivedYears : [];
        state.gradeFees = normalizeGradeFees(meta.gradeFees);
        if (meta.syncMeta) updateSyncMeta(meta.syncMeta);
        state.students = normalizeStudents(dbStudents);

        const allYearDocs = await idbGetAll(STORE_YEARS);
        state.crossYearRecords = {};
        (allYearDocs || []).forEach((yd) => {
          if (yd && yd.year) state.crossYearRecords[Number(yd.year)] = yd.records || {};
        });
        const yearDoc = (allYearDocs || []).find((yd) => Number(yd.year) === Number(state.viewingYear));
        state.records = yearDoc?.records || {};
        state.crossYearRecords[Number(state.viewingYear)] = state.records;
        state.replacements = normalizeReplacements(yearDoc?.replacements);
        state.payments = normalizePayments(yearDoc?.payments);
      } else {
        let migrated = false;
        for (const key of LEGACY_KEYS) {
          const raw = localStorage.getItem(key);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed.appTitle) App.applyAppTitle(parsed.appTitle);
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
        await persistAllToDB({ markDirty: false });
      }
    } catch (err) {
      console.error('Falling back to memory:', err);
      seedInitialData();
    }

    state.rosterMonth = `${state.viewingYear}-${App.getYearMonth(state.selectedDate).slice(5, 7)}`;
    checkNewYearRolloverPrompt();
  }

  function defaultGradeFees() {
    return [
      { id: App.generateId(), instrument: '', name: 'Grade 1', amount: 160, requiredMinutes: 0, lessonMinutes: 0 },
      { id: App.generateId(), instrument: '', name: 'Grade 3', amount: 220, requiredMinutes: 0, lessonMinutes: 0 },
      { id: App.generateId(), instrument: '', name: 'Grade 5', amount: 280, requiredMinutes: 0, lessonMinutes: 0 },
      { id: App.generateId(), instrument: '', name: 'Grade 8', amount: 390, requiredMinutes: 0, lessonMinutes: 0 }
    ];
  }

  function seedInitialData() {
    const today = App.getTodayISO();
    const ym = App.getYearMonth(today);
    const todayDay = App.getShortWeekday(today);
    const yr = new Date().getFullYear();
    const s1Id = App.generateId();
    const s2Id = App.generateId();
    const s3Id = App.generateId();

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
          id: App.generateId(),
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
          id: App.generateId(),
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
          id: App.generateId(),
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

    const prevSat = App.shiftDateISO(today, -7);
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

  function checkNewYearRolloverPrompt() {
  const banner = document.getElementById('newYearBanner');
  if (banner) {
    banner.classList.add('hidden');
    banner.classList.remove('flex');
  }
}

  async function switchViewingYear(targetYear, opts = {}) {
    const yr = Number(targetYear);
    if (!yr || yr === Number(state.viewingYear)) return;

    await persistAllToDB({ markDirty: false });
    invalidateOccurrenceCache();
    undoStack = [];
    updateUndoButtonUI();
    state.viewingYear = yr;

    const allYearDocs = await idbGetAll(STORE_YEARS);
    state.crossYearRecords = {};
    (allYearDocs || []).forEach((yd) => {
      if (yd && yd.year) state.crossYearRecords[Number(yd.year)] = yd.records || {};
    });
    const yearDoc = (allYearDocs || []).find((yd) => Number(yd.year) === yr);
    state.records = yearDoc?.records && typeof yearDoc.records === 'object' ? yearDoc.records : {};
    state.crossYearRecords[yr] = state.records;
    state.replacements = normalizeReplacements(yearDoc?.replacements);
    state.payments = normalizePayments(yearDoc?.payments);

    const curMM = App.getYearMonth(state.selectedDate).slice(5, 7);
    state.selectedDate = `${yr}-${curMM}-01`;
    state.rosterMonth = `${yr}-${curMM}`;
    state.rosterAllMonths = false;

    await updateStorageBadge();
    if (!opts.skipRender) {
      App.renderAll();
      App.showToast(`Viewing Year ${yr}`);
    }
  }

  async function setActiveYear(targetYear) {
    const yr = Number(targetYear);
    if (!Number.isFinite(yr) || yr < 2000 || yr > 2100) return;
    state.activeYear = yr;
    await persistAllToDB({ markDirty: true });
    await updateStorageBadge();
    if (typeof App.renderToolsYearControls === 'function') App.renderToolsYearControls();
    App.renderAll();
    App.showToast(`Set ${yr} as current year`);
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
    // Annual reset/archive gate retired — all years remain editable.
    await persistAllToDB({ markDirty: false });
    const allYearDocs = await idbGetAll(STORE_YEARS);
    const yearsMap = {};
    (allYearDocs || []).forEach((yd) => {
      if (!yd || yd.year === undefined) return;
      yearsMap[Number(yd.year)] = {
        records: yd.records || {},
        replacements: (yd.replacements && !Array.isArray(yd.replacements)) ? yd.replacements : {},
        payments: (yd.payments && typeof yd.payments === 'object') ? yd.payments : {}
      };
    });
    const curYr = Number(state.viewingYear);
    yearsMap[curYr] = {
      records: state.records || {},
      replacements: state.replacements || {},
      payments: state.payments || {}
    };
    const payload = {
      ...buildFullBackupPayload(curYr),
      allYears: true,
      crossYearRecords: { ...(state.crossYearRecords || {}), [curYr]: state.records || {} },
      yearsMap
    };
    triggerJsonDownload(payload, `fortissimo-backup-all-years-${App.getTodayISO()}.json`);
    App.renderAll();
    App.showToast('Downloaded all-years backup — no years were reset');
  }

  Object.assign(App, {
    IDB_NAME,
    IDB_VERSION,
    STORE_META,
    STORE_STUDENTS,
    STORE_YEARS,
    LEGACY_KEYS,
    THEME_KEY,
    VIEW_MODE_KEY,
    APP_TITLE_KEY,
    SYNC_META_KEY,
    JS_DAY_TO_SHORT,
    SHORT_TO_FULL_DAY,
    WEEKDAY_ORDER,
    MAX_UNDO_HISTORY,
    rangeOccCache,
    state,
    annotationSession,
    getSyncMeta,
    updateSyncMeta,
    getFullDayName,
    invalidateOccurrenceCache,
    deepClone,
    updateUndoButtonUI,
    pushUndoSnapshot,
    performUndo,
    clearUndoStack,
    markCrossYearDirty,
    openDatabase,
    idbGet,
    idbGetAll,
    idbPut,
    idbReplaceStudents,
    idbDeleteYear,
    persistAllToDB,
    scheduleSave,
    updateStorageBadge,
    normalizeMonthSlotItem,
    normalizeExceptionsMap,
    normalizeSeriesList,
    normalizeGradeFees,
    normalizeStudents,
    normalizeReplacements,
    normalizePayments,
    initDatabaseAndLoad,
    defaultGradeFees,
    seedInitialData,
    checkNewYearRolloverPrompt,
    switchViewingYear,
    setActiveYear,
    buildFullBackupPayload,
    triggerJsonDownload,
    performAnnualRollover
  });
})(window.App = window.App || {});
