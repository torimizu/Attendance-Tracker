(function (App) {
  'use strict';

  const {
    APP_TITLE_KEY,
    JS_DAY_TO_SHORT,
    WEEKDAY_ORDER,
    rangeOccCache,
    state
  } = App;

  let pendingConfirmCallback = null;
  let toastTimer = null;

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

  function getEditableYearBounds() {
    const yrs = new Set([
      Number(state.viewingYear),
      Number(state.activeYear),
      new Date().getFullYear(),
      new Date().getFullYear() + 1
    ]);
    if (Array.isArray(state.archivedYears)) {
      state.archivedYears.forEach((y) => yrs.add(Number(y && typeof y === 'object' ? y.year : y)));
    }
    if (state.crossYearRecords && typeof state.crossYearRecords === 'object') {
     Object.keys(state.crossYearRecords).forEach((y) => yrs.add(Number(y)));
    }
    const list = Array.from(yrs).filter((n) => Number.isFinite(n) && n >= 2000 && n <= 2100);
    const minY = Math.min(...list);
    const maxY = Math.max(...list);
    return { minISO: `${minY}-01-01`, maxISO: `${maxY}-12-31`, years: list.sort((a, b) => a - b) };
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
    return `${formatShortDate(isoStr)} (${App.getFullDayName(getShortWeekday(isoStr))})`;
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

  // =========================================================================
  // Toast & Confirm Dialogs
  // =========================================================================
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

  function acceptConfirm() {
    const cb = pendingConfirmCallback;
    closeConfirm();
    if (typeof cb === 'function') cb();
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
      App.scheduleSave(true);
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
  function getGradeFeeEntry(gradeName, instrumentName = '') {
    if (!gradeName) return null;
    const target = String(gradeName).trim().toLowerCase();
    if (!target) return null;
    const inst = String(instrumentName || '').trim().toLowerCase();
    if (inst) {
      const exact = state.gradeFees.find(
        (g) => String(g.name || '').trim().toLowerCase() === target &&
               String(g.instrument || '').trim().toLowerCase() === inst
      );
      if (exact) return exact;
    }
    return state.gradeFees.find(
      (g) => String(g.name || '').trim().toLowerCase() === target && !String(g.instrument || '').trim()
    ) || state.gradeFees.find((g) => String(g.name || '').trim().toLowerCase() === target) || null;
  }

  function getEffectiveMonthlyFee(stu) {
    if (!stu) return 0;
    const monthly = parseFloat(stu.monthlyFee);
    if (isFinite(monthly) && monthly > 0) return monthly;
    const gradeEntry = getGradeFeeEntry(stu.grade, stu.subject);
    if (gradeEntry && isFinite(Number(gradeEntry.amount)) && Number(gradeEntry.amount) > 0) {
      return Number(gradeEntry.amount);
    }
    const perLesson = parseFloat(stu.lessonFee);
    if (isFinite(perLesson) && perLesson > 0) return perLesson;
    return 0;
  }

  function getGradeRequiredMinutes(gradeName, instrumentName = '') {
    const entry = getGradeFeeEntry(gradeName, instrumentName);
    return entry ? Math.max(0, Math.round(Number(entry.requiredMinutes) || 0)) : 0;
  }

  function getGradeLessonMinutes(gradeName, instrumentName = '') {
    const entry = getGradeFeeEntry(gradeName, instrumentName);
    return entry ? Math.max(0, Math.round(Number(entry.lessonMinutes) || 0)) : 0;
  }

  function getLocalDeviceDateISO(now = new Date()) {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getRoundedDeviceStartTime10(now = new Date()) {
    const totalMins = now.getHours() * 60 + now.getMinutes();
    const rounded = Math.ceil(totalMins / 10) * 10;
    const wrapped = ((rounded % 1440) + 1440) % 1440;
    const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
    const mm = String(wrapped % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  function computeEndTimeForMinutes(start24, durationMins) {
    const mins = Math.round(Number(durationMins) || 0);
    if (!start24 || mins <= 0) return '';
    const startMins = timeToMinutes(start24);
    if (startMins === null) return '';
    const endMins = ((startMins + mins) % 1440 + 1440) % 1440;
    return minutesToTime24(endMins);
  }

  function getStudentMonthlyDurationStats(stu, yearMonth) {
    const requiredMins = getGradeRequiredMinutes(stu?.grade, stu?.subject);
    if (!stu || !yearMonth) {
      return {
        requiredMins,
        scheduledMins: 0,
        plannedMins: 0,
        completedMins: 0,
        remainingMins: requiredMins,
        extraMins: 0,
        hasTarget: requiredMins > 0
      };
    }

    const [yStr, mStr] = yearMonth.split('-');
    const y = Number(yStr);
    const m = Number(mStr);
    const lastDay = new Date(y, m, 0).getDate();
    const monthStart = `${yearMonth}-01`;
    const monthEnd = `${yearMonth}-${String(lastDay).padStart(2, '0')}`;

    // Replacements linked to a missedDate fulfill that lesson's minutes instead of double-counting the original slot.
    const reps = getStudentReplacements(stu.id);
    const replacedMissedDates = new Set(
      reps.map((r) => (r.missedDate || '').trim()).filter(Boolean)
    );

    const occs = getOccurrencesInRange(stu, monthStart, monthEnd);
    let scheduledMins = 0;
    let attendedMins = 0;
    const countedMonthlyDates = new Set();

    occs.forEach((occ) => {
      if (occ.countMonth && occ.countMonth !== yearMonth) return;
      if (replacedMissedDates.has(occ.date)) return;
      const dur = computeDurationMinutesFromRange(occ.time, occ.endTime, occ.duration);
      scheduledMins += dur;
      if (occ.isMonthlyDate) countedMonthlyDates.add(occ.date);
      const rec = getRecord(stu.id, occ.date);
      if (rec.status === 'present' || rec.status === 'absent') {
        attendedMins += dur;
      }
    });

    // Include cross-month / cross-year Specific Date slots assigned to count toward yearMonth
    const deletedSet = new Set(Array.isArray(stu.deletedMonthlyDates) ? stu.deletedMonthlyDates : []);
    Object.values(stu.monthlySchedules || {}).forEach((arr) => {
      (Array.isArray(arr) ? arr : []).forEach((rawSlot) => {
        const slot = App.normalizeMonthSlotItem(rawSlot);
        if (!slot.date || deletedSet.has(slot.date)) return;
        if (slot.countMonth !== yearMonth) return;
        if (countedMonthlyDates.has(slot.date)) return;
        if (replacedMissedDates.has(slot.date)) return;
        countedMonthlyDates.add(slot.date);
        const startT = slot.startTime || stu.lessonTime || '';
        const durStr = slot.duration || stu.lessonDuration || '45m';
        const _sMin = startT ? timeToMinutes(startT) : null;
        const endT = slot.endTime || (_sMin !== null && durStr ? minutesToTime24(_sMin + computeDurationMinutesFromRange(startT, '', durStr)) : '');
        const dur = computeDurationMinutesFromRange(startT, endT, durStr);
        scheduledMins += dur;
        const rec = getRecord(stu.id, slot.date);
        if (rec.status === 'present' || rec.status === 'absent') {
          attendedMins += dur;
        }
      });
    });

    // Replacements linked to a missedDate count toward the missed lesson's month;
    // unlinked replacements count toward their own taught date's month.
    // Either Present, Absent, or Done marks the replacement's minutes as fulfilled.
    let repPlannedMins = 0;
    let repCompletedMins = 0;

    reps.forEach((rep) => {
      const targetDate = rep.missedDate || rep.date || '';
      const targetYM = targetDate ? targetDate.slice(0, 7) : '';
      if (targetYM !== yearMonth) return;
      const repDur = computeDurationMinutesFromRange(rep.time, rep.endTime, rep.duration || stu.lessonDuration || '45m');
      repPlannedMins += repDur;
      const repRec = rep.date ? getRecord(stu.id, rep.date) : null;
      const fulfilledByAttendance = repRec && (repRec.status === 'present' || repRec.status === 'absent');
      if (rep.status === 'completed' || fulfilledByAttendance) {
        repCompletedMins += repDur;
      }
    });

    const plannedMins = scheduledMins + repPlannedMins;
    const completedMins = attendedMins + repCompletedMins;
    const remainingMins = requiredMins > 0 ? Math.max(0, requiredMins - completedMins) : 0;
    const extraMins = requiredMins > 0 ? Math.max(0, completedMins - requiredMins) : 0;

    return {
      requiredMins,
      scheduledMins,
      plannedMins,
      completedMins,
      remainingMins,
      extraMins,
      hasTarget: requiredMins > 0
    };
  }

  function getStudentYearlyDurationCredit(stu, year = state.viewingYear) {
    const requiredMins = getGradeRequiredMinutes(stu?.grade, stu?.subject);
    if (!stu || requiredMins <= 0) {
      return { earnedCreditMins: 0, usedCreditMins: 0, availableCreditMins: 0 };
    }
    let earnedCreditMins = 0;
    let usedCreditMins = 0;
    for (let m = 1; m <= 12; m++) {
      const ym = `${year}-${String(m).padStart(2, '0')}`;
      const stats = getStudentMonthlyDurationStats(stu, ym);
      earnedCreditMins += stats.extraMins;
      if (stats.plannedMins > 0 || stats.completedMins > 0) {
        usedCreditMins += stats.remainingMins;
      }
    }
    return {
      earnedCreditMins,
      usedCreditMins,
      availableCreditMins: Math.max(0, earnedCreditMins - usedCreditMins)
    };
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
        const norm = App.normalizeMonthSlotItem(rawSlot);
        if (!norm.date || deletedDates.has(norm.date)) return;
        if (norm.date >= rangeStartISO && norm.date <= rangeEndISO) {
          const startT = norm.startTime || stu.lessonTime || '';
          const durStr = norm.duration || '';
          const _sMin = startT ? timeToMinutes(startT) : null;
          const endT = norm.endTime || (_sMin !== null && durStr ? minutesToTime24(_sMin + computeDurationMinutesFromRange(startT, '', durStr)) : '');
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
            seriesId: null,
            countMonth: norm.countMonth || ''
          });
        }
      });
    });

    // 2. Recurring Weekly Series (seriesList)
    const seriesList = App.normalizeSeriesList(stu);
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
    const { minISO, maxISO } = getEditableYearBounds();
    const occs = getOccurrencesInRange(stu, minISO, maxISO);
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

  function findRecurringWeekdayOverlaps(lessonDay, start24, end24, excludeSeriesId = null, fromDateISO = null) {
    const sMin = timeToMinutes(start24);
    if (sMin === null || !lessonDay) return [];
    const durMins = computeDurationMinutesFromRange(start24, end24, '45m');
    const eMin = sMin + durMins;

    const { minISO, maxISO } = getEditableYearBounds();
    const conflictMap = new Map();

    state.students.forEach((stu) => {
      const occs = getOccurrencesInRange(stu, minISO, maxISO);
      occs.forEach((occ) => {
        if (excludeSeriesId && occ.seriesId === excludeSeriesId) return;
        if (fromDateISO && occ.date < fromDateISO) return;
        if (getShortWeekday(occ.date) !== lessonDay) return;
        const otherStart = timeToMinutes(occ.time);
        if (otherStart === null) return;
        const otherDur = computeDurationMinutesFromRange(occ.time, occ.endTime, occ.duration);
        const otherEnd = otherStart + otherDur;
        if (sMin < otherEnd && eMin > otherStart) {
          const key = `${stu.name}|${occ.time}|${occ.endTime}`;
          if (!conflictMap.has(key)) {
            conflictMap.set(key, `${stu.name} on ${App.getFullDayName(lessonDay)} (${formatLessonTimeRange(occ.time, occ.endTime, occ.duration)})`);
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
  // Series Targeting & Single / Following / All / Holiday Range Edit & Delete
  // =========================================================================
  function findTargetSeries(seriesList, anchorDateISO, seriesId = null) {
    if (!Array.isArray(seriesList) || seriesList.length === 0) return null;
    if (seriesId) {
      const byId = seriesList.find((s) => s.id === seriesId);
      if (byId) return byId;
    }
    const anchorDay = getShortWeekday(anchorDateISO);
    return (
      seriesList.find((s) => {
        const afterStart = !s.startDate || anchorDateISO >= s.startDate;
        const beforeEnd = !s.endDate || anchorDateISO <= s.endDate;
        const dayMatches = s.lessonDay === anchorDay || Boolean(s.exceptions?.[anchorDateISO]);
        return afterStart && beforeEnd && dayMatches;
      }) ||
      seriesList.find((s) => {
        const afterStart = !s.startDate || anchorDateISO >= s.startDate;
        const beforeEnd = !s.endDate || anchorDateISO <= s.endDate;
        return afterStart && beforeEnd;
      }) ||
      seriesList[seriesList.length - 1]
    );
  }

  function cleanupSeriesFutureExceptions(seriesObj, cutoffDateISO) {
    if (!seriesObj || !seriesObj.exceptions) return;
    Object.keys(seriesObj.exceptions).forEach((origDate) => {
      const ex = seriesObj.exceptions[origDate];
      if (origDate >= cutoffDateISO || (ex && ex.movedDate && ex.movedDate >= cutoffDateISO)) {
        delete seriesObj.exceptions[origDate];
      }
    });
  }

  function finalizeSeriesListAfterRemoval(stu, seriesList) {
    stu.seriesList = seriesList;
    if (seriesList.length > 0) {
      const last = seriesList[seriesList.length - 1];
      stu.lessonDay = last.lessonDay || stu.lessonDay;
      stu.lessonTime = last.lessonTime ?? stu.lessonTime;
      stu.lessonEndTime = last.lessonEndTime ?? stu.lessonEndTime;
      stu.lessonDuration = last.lessonDuration ?? stu.lessonDuration;
    } else {
      stu.scheduleMode = 'monthly_dates';
      stu.isRecurring = false;
    }
  }

  function deleteSingleLessonEvent(studentId, dateISO, seriesId = null) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu || !dateISO) return;

    App.invalidateOccurrenceCache();
    const occ = getOccurrenceOnDate(stu, dateISO);
    const origDate = occ?.originalDate || dateISO;
    const effectiveSeriesId = seriesId || occ?.seriesId || null;

    if (!Array.isArray(stu.deletedMonthlyDates)) stu.deletedMonthlyDates = [];
    if (!stu.deletedMonthlyDates.includes(origDate)) stu.deletedMonthlyDates.push(origDate);
    if (!stu.deletedMonthlyDates.includes(dateISO)) stu.deletedMonthlyDates.push(dateISO);

    if (stu.monthlySchedules && typeof stu.monthlySchedules === 'object') {
      Object.keys(stu.monthlySchedules).forEach((ym) => {
        stu.monthlySchedules[ym] = (stu.monthlySchedules[ym] || []).filter(
          (item) => App.normalizeMonthSlotItem(item).date !== dateISO && App.normalizeMonthSlotItem(item).date !== origDate
        );
      });
    }

    const seriesList = App.normalizeSeriesList(stu);
    if (seriesList.length > 0) {
      let marked = false;
      seriesList.forEach((ser) => {
        if (effectiveSeriesId && ser.id !== effectiveSeriesId) return;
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
      if (!marked && !occ?.isMonthlyDate) {
        const fallback = findTargetSeries(seriesList, origDate, effectiveSeriesId);
        if (fallback) {
          if (!fallback.exceptions) fallback.exceptions = {};
          fallback.exceptions[origDate] = { deleted: true };
        }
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

  function deleteFollowingLessonEvents(studentId, dateISO, seriesId = null) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu || !dateISO) return;

    App.invalidateOccurrenceCache();
    const occ = getOccurrenceOnDate(stu, dateISO);
    const effectiveSeriesId = seriesId || occ?.seriesId || null;
    const seriesList = App.normalizeSeriesList(stu);
    const targetSeries = findTargetSeries(seriesList, dateISO, effectiveSeriesId);
    if (!targetSeries) {
      deleteSingleLessonEvent(studentId, dateISO, effectiveSeriesId);
      return;
    }

    const { maxISO } = getEditableYearBounds();
    const maxEnd = targetSeries.endDate && targetSeries.endDate < maxISO ? targetSeries.endDate : maxISO;
    const datesToClear = new Set();
    let cursor = dateISO;
    while (cursor <= maxEnd) {
      if (getShortWeekday(cursor) === targetSeries.lessonDay) {
        datesToClear.add(cursor);
      }
      cursor = shiftDateISO(cursor, 1);
    }
    if (targetSeries.exceptions) {
      Object.keys(targetSeries.exceptions).forEach((origD) => {
        const ex = targetSeries.exceptions[origD];
        if (origD >= dateISO) datesToClear.add(origD);
        if (ex?.movedDate && ex.movedDate >= dateISO) datesToClear.add(ex.movedDate);
      });
    }

    if (state.records?.[studentId]) {
      datesToClear.forEach((d) => {
        if (d >= dateISO && state.records[studentId][d]) {
          delete state.records[studentId][d];
        }
      });
    }

    cleanupSeriesFutureExceptions(targetSeries, dateISO);

    let updatedSeriesList = seriesList;
    if (targetSeries.startDate && dateISO <= targetSeries.startDate) {
      updatedSeriesList = seriesList.filter((s) => s.id !== targetSeries.id);
    } else {
      targetSeries.endDate = shiftDateISO(dateISO, -1);
    }

    finalizeSeriesListAfterRemoval(stu, updatedSeriesList);
  }

  function deleteAllSeriesLessonEvents(studentId, anchorDateISO, seriesId = null) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    App.invalidateOccurrenceCache();
    const occ = anchorDateISO ? getOccurrenceOnDate(stu, anchorDateISO) : null;
    const effectiveSeriesId = seriesId || occ?.seriesId || null;
    const seriesList = App.normalizeSeriesList(stu);
    const targetSeries = findTargetSeries(seriesList, anchorDateISO, effectiveSeriesId);
    if (!targetSeries) {
      if (anchorDateISO) deleteSingleLessonEvent(studentId, anchorDateISO, effectiveSeriesId);
      return;
    }

    const { minISO, maxISO } = getEditableYearBounds();
    const sStart = targetSeries.startDate && targetSeries.startDate > minISO ? targetSeries.startDate : minISO;
    const sEnd = targetSeries.endDate && targetSeries.endDate < maxISO ? targetSeries.endDate : maxISO;
    if (state.records?.[studentId]) {
      let cursor = sStart;
      while (cursor <= sEnd) {
        if (getShortWeekday(cursor) === targetSeries.lessonDay && state.records[studentId][cursor]) {
          delete state.records[studentId][cursor];
        }
        cursor = shiftDateISO(cursor, 1);
      }
      if (targetSeries.exceptions) {
        Object.keys(targetSeries.exceptions).forEach((origD) => {
          const ex = targetSeries.exceptions[origD];
          if (state.records[studentId][origD]) delete state.records[studentId][origD];
          if (ex?.movedDate && state.records[studentId][ex.movedDate]) delete state.records[studentId][ex.movedDate];
        });
      }
    }

    const updatedSeriesList = seriesList.filter((s) => s.id !== targetSeries.id);
    finalizeSeriesListAfterRemoval(stu, updatedSeriesList);
  }

  function skipLessonsInDateRange(fromISO, toISO) {
    if (!fromISO || !toISO || fromISO > toISO) return 0;

    let skippedCount = 0;
    state.students.forEach((stu) => {
      const occs = getOccurrencesInRange(stu, fromISO, toISO);
      occs.forEach((occ) => {
        deleteSingleLessonEvent(stu.id, occ.date, occ.seriesId);
        skippedCount++;
      });

      const reps = getStudentReplacements(stu.id);
      const remainingReps = reps.filter((r) => !(r.date >= fromISO && r.date <= toISO));
      if (remainingReps.length !== reps.length) {
        skippedCount += reps.length - remainingReps.length;
        state.replacements[stu.id] = remainingReps;
      }
    });

    App.invalidateOccurrenceCache();
    return skippedCount;
  }

  function applySingleLessonEdit(studentId, anchorDateISO, updates, seriesId = null) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    App.invalidateOccurrenceCache();
    const occOnAnchor = getOccurrenceOnDate(stu, anchorDateISO);
    const effectiveAnchorDate = occOnAnchor?.originalDate || anchorDateISO;
    const effectiveSeriesId = seriesId || occOnAnchor?.seriesId || null;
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
          (item) => App.normalizeMonthSlotItem(item).date !== anchorDateISO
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
      const seriesList = App.normalizeSeriesList(stu);
      const targetSeries = findTargetSeries(seriesList, effectiveAnchorDate, effectiveSeriesId);

      if (targetSeries) {
        if (!targetSeries.exceptions) targetSeries.exceptions = {};
        targetSeries.exceptions[effectiveAnchorDate] = {
          ...(targetSeries.exceptions[effectiveAnchorDate] || {}),
          deleted: true
        };
        stu.seriesList = seriesList;
      }

      const newYM = getYearMonth(newDateISO);
      if (!stu.monthlySchedules) stu.monthlySchedules = {};
      if (!Array.isArray(stu.monthlySchedules[newYM])) {
        stu.monthlySchedules[newYM] = [];
      }
      stu.monthlySchedules[newYM] = stu.monthlySchedules[newYM].filter(
        (item) => App.normalizeMonthSlotItem(item).date !== newDateISO
      );
      stu.monthlySchedules[newYM].push({
        date: newDateISO,
        startTime: newTime,
        endTime: newEndTime,
        duration: newDuration,
        time: newTime,
        notes: newNotes
      });
      stu.deletedMonthlyDates = (stu.deletedMonthlyDates || []).filter((d) => d !== newDateISO);
    }

    if (newDateISO !== anchorDateISO) {
      const oldBucket = getRecordBucket(studentId, anchorDateISO);
      if (oldBucket[anchorDateISO]) {
        const newBucket = getRecordBucket(studentId, newDateISO);
        if (!newBucket[newDateISO]) {
          newBucket[newDateISO] = { ...oldBucket[anchorDateISO] };
        }
        delete oldBucket[anchorDateISO];
      }
    }

    state.selectedDate = newDateISO;
    state.rosterMonth = getYearMonth(newDateISO);
    state.rosterAllMonths = false;
  }

  function applyFollowingLessonEdit(studentId, anchorDateISO, updates, seriesId = null) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    App.invalidateOccurrenceCache();
    const occOnAnchor = getOccurrenceOnDate(stu, anchorDateISO);
    const effectiveAnchorDate = occOnAnchor?.originalDate || anchorDateISO;
    const effectiveSeriesId = seriesId || occOnAnchor?.seriesId || null;
    const newDateISO = updates.newDateISO || anchorDateISO;
    const newDay = getShortWeekday(newDateISO);
    const newTime = updates.lessonTime !== undefined ? updates.lessonTime : '';
    const newEndTime = updates.lessonEndTime !== undefined ? updates.lessonEndTime : '';
    const newDuration = updates.lessonDuration || '45m';
    const newNotes = updates.notes !== undefined ? updates.notes : (stu.notes || '');

    let seriesList = App.normalizeSeriesList(stu);
    const targetSeries = findTargetSeries(seriesList, effectiveAnchorDate, effectiveSeriesId);
    const inheritedEndDate = targetSeries?.endDate || '';

    if (targetSeries) {
      cleanupSeriesFutureExceptions(targetSeries, effectiveAnchorDate);
      if (targetSeries.startDate && effectiveAnchorDate <= targetSeries.startDate) {
        seriesList = seriesList.filter((s) => s.id !== targetSeries.id);
      } else {
        targetSeries.endDate = shiftDateISO(effectiveAnchorDate, -1);
      }
    }

    const newSeries = {
      id: generateId(),
      startDate: newDateISO,
      endDate: inheritedEndDate,
      lessonDay: newDay,
      lessonTime: newTime,
      lessonEndTime: newEndTime,
      lessonDuration: newDuration,
      subject: stu.subject || 'Lesson',
      notes: newNotes,
      exceptions: {}
    };
    seriesList.push(newSeries);

    stu.seriesList = seriesList;
    stu.scheduleMode = 'recurring';
    stu.isRecurring = true;
    stu.lessonDay = newDay;
    stu.lessonTime = newTime;
    stu.lessonEndTime = newEndTime;
    stu.lessonDuration = newDuration;

    if (newDateISO !== anchorDateISO) {
      const oldBucket = getRecordBucket(studentId, anchorDateISO);
      if (oldBucket[anchorDateISO]) {
        const newBucket = getRecordBucket(studentId, newDateISO);
        if (!newBucket[newDateISO]) {
          newBucket[newDateISO] = { ...oldBucket[anchorDateISO] };
        }
        delete oldBucket[anchorDateISO];
      }
    }

    state.selectedDate = newDateISO;
    state.rosterMonth = getYearMonth(newDateISO);
    state.rosterAllMonths = false;
  }

  function applyAllSeriesLessonEdit(studentId, anchorDateISO, updates, seriesId = null) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    App.invalidateOccurrenceCache();
    const occOnAnchor = getOccurrenceOnDate(stu, anchorDateISO);
    const effectiveAnchorDate = occOnAnchor?.originalDate || anchorDateISO;
    const effectiveSeriesId = seriesId || occOnAnchor?.seriesId || null;
    const newDateISO = updates.newDateISO || anchorDateISO;
    const newDay = getShortWeekday(newDateISO);
    const newTime = updates.lessonTime !== undefined ? updates.lessonTime : '';
    const newEndTime = updates.lessonEndTime !== undefined ? updates.lessonEndTime : '';
    const newDuration = updates.lessonDuration || '45m';
    const newNotes = updates.notes !== undefined ? updates.notes : (stu.notes || '');

    const seriesList = App.normalizeSeriesList(stu);
    const targetSeries = findTargetSeries(seriesList, effectiveAnchorDate, effectiveSeriesId);

    if (targetSeries) {
      targetSeries.lessonDay = newDay;
      targetSeries.lessonTime = newTime;
      targetSeries.lessonEndTime = newEndTime;
      targetSeries.lessonDuration = newDuration;
      targetSeries.notes = newNotes;
    }

    stu.seriesList = seriesList;
    stu.scheduleMode = 'recurring';
    stu.isRecurring = true;
    stu.lessonDay = newDay;
    stu.lessonTime = newTime;
    stu.lessonEndTime = newEndTime;
    stu.lessonDuration = newDuration;

    if (newDateISO !== anchorDateISO) {
      const oldBucket = getRecordBucket(studentId, anchorDateISO);
      if (oldBucket[anchorDateISO]) {
        const newBucket = getRecordBucket(studentId, newDateISO);
        if (!newBucket[newDateISO]) {
          newBucket[newDateISO] = { ...oldBucket[anchorDateISO] };
        }
        delete oldBucket[anchorDateISO];
      }
    }

    state.selectedDate = newDateISO;
    state.rosterMonth = getYearMonth(newDateISO);
    state.rosterAllMonths = false;
  }

  // =========================================================================
  // Attendance, Replacement & Payment Helpers (Incremental Updates)
  // =========================================================================
  
  function getRecordBucket(studentId, dateISO) {
    const yr = dateISO ? Number(String(dateISO).slice(0, 4)) : Number(state.viewingYear);
    if (yr && yr !== Number(state.viewingYear)) {
      if (!state.crossYearRecords) state.crossYearRecords = {};
      if (!state.crossYearRecords[yr]) state.crossYearRecords[yr] = {};
      if (!state.crossYearRecords[yr][studentId]) state.crossYearRecords[yr][studentId] = {};
      if (typeof App.markCrossYearDirty === 'function') App.markCrossYearDirty(yr);
      return state.crossYearRecords[yr][studentId];
    }
    if (!state.records[studentId]) state.records[studentId] = {};
    return state.records[studentId];
  }
  
  function getRecord(studentId, dateISO) {
    const yr = dateISO ? Number(String(dateISO).slice(0, 4)) : Number(state.viewingYear);
    if (yr && Number(yr) !== Number(state.viewingYear)) {
      return state.crossYearRecords?.[yr]?.[studentId]?.[dateISO] || { status: 'unmarked', note: '', annotation: '' };
    }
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
    wrapper.innerHTML = App.renderStudentCard(stu, dateISO, occ).trim();
    const freshCard = wrapper.firstElementChild;
    if (!freshCard) return false;

    existingCard.replaceWith(freshCard);
    App.bindStudentCardEvents(freshCard.parentElement || document);
    return true;
  }

  function setRecordStatus(studentId, dateISO, nextStatus) {
    const bucket = getRecordBucket(studentId, dateISO);
    const existing = bucket[dateISO] || { status: 'unmarked', note: '', annotation: '' };
    const finalStatus = existing.status === nextStatus ? 'unmarked' : nextStatus;

    let nextNote = existing.note || '';
    if (finalStatus === 'absent' && !nextNote) {
      nextNote = 'Absent';
    } else if (finalStatus !== 'absent' && nextNote === 'Absent') {
      nextNote = '';
    }

    bucket[dateISO] = {
      ...existing,
      status: finalStatus,
      note: nextNote
    };

    // Keep any replacement event scheduled on this date in sync with Present/Absent
    const repsOnDate = getStudentReplacements(studentId).filter((r) => r.date === dateISO);
    repsOnDate.forEach((rep) => {
      rep.status = (finalStatus === 'present' || finalStatus === 'absent') ? 'completed' : 'scheduled';
    });

    App.scheduleSave();

    App.updateStatsOnly();
    if (state.viewMode === 'roster' && state.rosterStatusFilter === 'ALL') {
      const stu = state.students.find((s) => s.id === studentId);
      const hasDurationTarget = stu && getGradeRequiredMinutes(stu.grade, stu.subject) > 0;
      const hasRepsOnDate = repsOnDate.length > 0;
      if (!hasDurationTarget && !hasRepsOnDate && refreshSingleStudentCard(studentId, dateISO)) {
        return;
      }
    }
    App.renderAll();
  }

  function setRecordNote(studentId, dateISO, noteText) {
    const bucket = getRecordBucket(studentId, dateISO);
    const existing = bucket[dateISO] || { status: 'unmarked', note: '', annotation: '' };
    bucket[dateISO] = {
      ...existing,
      note: noteText
    };
    App.scheduleSave();
    App.updateStatsOnly();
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
    App.scheduleSave();
    App.renderAll();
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
    App.scheduleSave();
    App.renderAll();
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

  Object.assign(App, {
    generateId,
    escapeHTML,
    formatRM,
    getTodayISO,
    getYearMonth,
    getActiveMonthYearMonth,
    formatMonthReadable,
    parseDateISO,
    toISOFromDate,
    formatDateDDMMYYYY,
    parseDDMMYYYYToISO,
    shiftDateISO,
    getShortWeekday,
    getWeekOfMonthIndex,
    getMonthWeekMondayISO,
    getMonthWeeksList,
    getWeekDateRangeLabel,
    formatShortDate,
    formatDateWithDay,
    formatDotTime12h,
    timeToMinutes,
    minutesToTime24,
    validateSameDayEndTime,
    computeDurationMinutesFromRange,
    formatComputedDurationLabel,
    formatLessonTimeRange,
    formatMinutesSpan,
    showToast,
    openConfirm,
    closeConfirm,
    acceptConfirm,
    applyAppTitle,
    startEditingAppTitle,
    finishEditingAppTitle,
    getGradeFeeEntry,
    getEffectiveMonthlyFee,
    getGradeRequiredMinutes,
    getGradeLessonMinutes,
    getLocalDeviceDateISO,
    getRoundedDeviceStartTime10,
    computeEndTimeForMinutes,
    getStudentMonthlyDurationStats,
    getStudentYearlyDurationCredit,
    computeOccurrencesInRangeRaw,
    getOccurrencesInRange,
    getOccurrenceOnDate,
    getStudentScheduledWeekdays,
    findSameDayOverlaps,
    findRecurringWeekdayOverlaps,
    getCardOverlapDescriptions,
    deleteSingleLessonEvent,
    deleteFollowingLessonEvents,
    deleteAllSeriesLessonEvents,
    skipLessonsInDateRange,
    applySingleLessonEdit,
    applyFollowingLessonEdit,
    applyAllSeriesLessonEdit,
    getRecordBucket,
    getRecord,
    refreshSingleStudentCard,
    setRecordStatus,
    setRecordNote,
    getStudentReplacements,
    getMissedDatesForStudent,
    getReplacementStats,
    getPaymentInfo,
    togglePaymentStatus,
    setPaymentDate,
    getStudentsForDate,
    getFilteredStudents
  });
})(window.App = window.App || {});
