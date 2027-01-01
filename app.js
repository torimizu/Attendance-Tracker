(function (App) {
  'use strict';

  const {
    THEME_KEY,
    VIEW_MODE_KEY,
    state
  } = App;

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
      .map((yr) => {
        const diff = yr - Number(state.activeYear);
        const tag = diff === 0 ? ' (Current)' : (diff > 0 ? ' (Upcoming)' : ' (Past)');
        return `<option value="${yr}">${yr}${tag}</option>`;
      })
      .join('');
    yearSelect.value = String(state.viewingYear);

    const setCurBtn = document.getElementById('setCurrentYearBtn');
    if (setCurBtn) {
      const isViewingCurrent = Number(state.viewingYear) === Number(state.activeYear);
      setCurBtn.classList.toggle('hidden', isViewingCurrent);
      if (!isViewingCurrent) {
        setCurBtn.textContent = `Set ${state.viewingYear} as Current`;
      }
    }

    document.getElementById('startNewYearBtnLabel').textContent = 'Download Full Backup (All Years)';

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
          App.switchViewingYear(btn.getAttribute('data-view-archive-year'));
          App.closeModal('toolsModal');
        });
      });
    }
  }

  function exportMonthlyReportCSV(yearMonth) {
    const prefix = `${yearMonth}-`;
    const rows = [
      ['Month', 'Student Name', 'Subject', 'Grade', 'Monthly Fee (RM)', 'Payment Status', 'Paid Date', 'Present Count', 'Absent Count', 'Booked Replacements', 'Completed Replacements']
    ];

    state.students.forEach((stu) => {
      const payInfo = App.getPaymentInfo(stu.id, yearMonth);
      const fee = App.getEffectiveMonthlyFee(stu);
      const stuRecs = state.records[stu.id] || {};
      let presentCnt = 0;
      let absentCnt = 0;

      Object.keys(stuRecs).forEach((d) => {
        if (d.startsWith(prefix)) {
          if (stuRecs[d]?.status === 'present') presentCnt++;
          if (stuRecs[d]?.status === 'absent') absentCnt++;
        }
      });

      const reps = App.getStudentReplacements(stu.id).filter((r) => (r.date || '').startsWith(prefix) || (r.missedDate || '').startsWith(prefix));
      const repBooked = reps.length;
      const repCompleted = reps.filter((r) => r.status === 'completed').length;

      rows.push([
        App.formatMonthReadable(yearMonth),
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
    App.showToast(`Exported ${App.formatMonthReadable(yearMonth)} CSV`);
  }

  function copyMonthlyFeesSummary(yearMonth) {
    const monthTitle = App.formatMonthReadable(yearMonth);
    const lines = [`${state.appTitle} — ${monthTitle} Fee Summary`];
    let paidTotal = 0;
    let unpaidTotal = 0;

    state.students.forEach((stu) => {
      const fee = App.getEffectiveMonthlyFee(stu);
      const info = App.getPaymentInfo(stu.id, yearMonth);
      if (info.paid) {
        paidTotal += fee;
        lines.push(`• ${stu.name} (${stu.grade || stu.subject || 'Lesson'}): ${App.formatRM(fee)} — PAID${info.paidDate ? ` (${info.paidDate})` : ''}`);
      } else {
        unpaidTotal += fee;
        lines.push(`• ${stu.name} (${stu.grade || stu.subject || 'Lesson'}): ${App.formatRM(fee)} — UNPAID`);
      }
    });

    lines.push('');
    lines.push(`Collected: ${App.formatRM(paidTotal)} | Outstanding: ${App.formatRM(unpaidTotal)}`);
    const text = lines.join('\n');

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text)
        .then(() => App.showToast(`Copied ${monthTitle} fee summary`))
        .catch(() => App.showToast('Clipboard unavailable'));
    } else {
      App.showToast('Clipboard unavailable');
    }
  }

  function copyParentMonthlySummary(studentId, yearMonth) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    const monthTitle = App.formatMonthReadable(yearMonth);
    const [yNum, mNum] = yearMonth.split('-').map(Number);
    const lastDay = new Date(yNum, mNum, 0).getDate();
    const mStart = `${yearMonth}-01`;
    const mEnd = `${yearMonth}-${String(lastDay).padStart(2, '0')}`;

    const occs = App.getOccurrencesInRange(stu, mStart, mEnd);
    const presentDates = [];
    const absentDates = [];
    const unmarkedDates = [];

    occs.forEach((occ) => {
      const rec = App.getRecord(stu.id, occ.date);
      const label = App.formatDateWithDay(occ.date);
      if (rec.status === 'present') presentDates.push(label);
      else if (rec.status === 'absent') absentDates.push(label);
      else unmarkedDates.push(label);
    });

    const repsInMonth = App.getStudentReplacements(stu.id).filter(
      (r) => (r.date >= mStart && r.date <= mEnd) || (r.missedDate >= mStart && r.missedDate <= mEnd)
    );

    const fee = App.getEffectiveMonthlyFee(stu);
    const payInfo = App.getPaymentInfo(stu.id, yearMonth);

    const lines = [
      `${state.appTitle} — ${monthTitle} Lesson Summary`,
      `Student: ${stu.name} (${stu.subject || 'Lesson'}${stu.grade ? ` • ${stu.grade}` : ''})`,
      `Scheduled Lessons: ${occs.length}`,
      `Present (${presentDates.length}): ${presentDates.length ? presentDates.join(', ') : 'None'}`,
      `Absent (${absentDates.length}): ${absentDates.length ? absentDates.join(', ') : 'None'}`
    ];

    if (unmarkedDates.length > 0) {
      lines.push(`Upcoming / Unmarked (${unmarkedDates.length}): ${unmarkedDates.join(', ')}`);
    }

    if (repsInMonth.length > 0) {
      const repText = repsInMonth
        .map((r) => `${App.formatDateWithDay(r.date)} (${r.status === 'completed' ? 'Completed' : 'Scheduled'})`)
        .join(', ');
      lines.push(`Replacements: ${repText}`);
    }

    lines.push(
      `Monthly Fee: ${App.formatRM(fee)} — ${payInfo.paid ? `PAID${payInfo.paidDate ? ` (${App.formatDateDDMMYYYY(payInfo.paidDate)})` : ''}` : 'UNPAID'}`
    );

    const summary = lines.join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(summary)
        .then(() => App.showToast(`Copied ${stu.name}'s ${monthTitle} summary`))
        .catch(() => App.showToast('Clipboard unavailable'));
    } else {
      App.showToast('Clipboard unavailable');
    }
  }

  function copyWhatsappSummary() {
    const slots = App.getStudentsForDate(state.selectedDate);
    const dateLabel = App.formatDateWithDay(state.selectedDate);
    const lines = [`${state.appTitle} — ${dateLabel}`];

    if (slots.length === 0) {
      lines.push('No classes scheduled.');
    } else {
      slots.forEach((slot) => {
        const stu = slot.student;
        const rec = App.getRecord(stu.id, slot.date);
        const statusText = rec.status === 'present' ? 'Present' : rec.status === 'absent' ? 'Absent' : 'Unmarked';
        const rangeLabel = App.formatLessonTimeRange(slot.time, slot.endTime, slot.duration);
        const timeStr = rangeLabel ? `[${rangeLabel}] ` : '';
        const repTag = slot.isReplacement ? ' (Replacement)' : '';
        const noteStr = rec.note ? ` — ${rec.note}` : '';
        lines.push(`• ${timeStr}${stu.name} (${stu.subject || 'Lesson'})${repTag}: ${statusText}${noteStr}`);
      });
    }

    const summary = lines.join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(summary)
        .then(() => App.showToast('Copied day summary'))
        .catch(() => App.showToast('Clipboard unavailable'));
    } else {
      App.showToast('Clipboard unavailable');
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
        const ym = App.getYearMonth(dateISO);
        const payInfo = App.getPaymentInfo(stu.id, ym);
        const fee = App.getEffectiveMonthlyFee(stu);
        const occ = App.getOccurrenceOnDate(stu, dateISO);
        const sTime = occ?.time ?? stu.lessonTime ?? '';
        const eTime = occ?.endTime ?? stu.lessonEndTime ?? '';
        const dur = App.formatComputedDurationLabel(sTime, eTime, occ?.duration ?? stu.lessonDuration ?? '');
        rows.push([
          dateISO,
          App.getFullDayName(App.getShortWeekday(dateISO)),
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

      App.getStudentReplacements(stu.id).forEach((rep) => {
        const ym = App.getYearMonth(rep.date);
        const payInfo = App.getPaymentInfo(stu.id, ym);
        const fee = App.getEffectiveMonthlyFee(stu);
        const dur = App.formatComputedDurationLabel(rep.time, rep.endTime, rep.duration);
        rows.push([
          rep.date,
          App.getFullDayName(App.getShortWeekday(rep.date)),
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
    App.showToast(`Exported ${state.viewingYear} CSV`);
  }

  async function exportBackupJSON() {
    await App.persistAllToDB({ markDirty: false });
    const allYearDocs = typeof App.idbGetAll === 'function' ? await App.idbGetAll(App.STORE_YEARS) : [];
    const yearsMap = {};
    (allYearDocs || []).forEach((yd) => {
      if (!yd || yd.year === undefined) return;
      yearsMap[Number(yd.year)] = {
        records: yd.records || {},
        replacements: yd.replacements || {},
        payments: yd.payments || {}
      };
    });
    const curYr = Number(state.viewingYear);
    yearsMap[curYr] = {
      records: state.records || {},
      replacements: state.replacements || {},
      payments: state.payments || {}
    };
    const payload = {
      ...App.buildFullBackupPayload(curYr),
      allYears: true,
      crossYearRecords: { ...(state.crossYearRecords || {}), [curYr]: state.records || {} },
      yearsMap
    };
    App.triggerJsonDownload(payload, `fortissimo-attendance-backup-all-years-${App.getTodayISO()}.json`);
    App.showToast('All-years backup JSON downloaded');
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
        App.invalidateOccurrenceCache();
        App.clearUndoStack();
        if (parsed.appTitle) App.applyAppTitle(parsed.appTitle);
        if (parsed.activeYear) state.activeYear = Number(parsed.activeYear);
        if (parsed.exportedYear) state.viewingYear = Number(parsed.exportedYear);
        if (Array.isArray(parsed.archivedYears)) state.archivedYears = parsed.archivedYears;
        state.gradeFees = App.normalizeGradeFees(parsed.gradeFees || state.gradeFees);
        state.students = App.normalizeStudents(parsed.students);
        state.crossYearRecords = parsed.crossYearRecords && typeof parsed.crossYearRecords === 'object'
          ? { ...parsed.crossYearRecords }
          : {};
        const yrKey = Number(state.viewingYear);
        const mapEntry = parsed.yearsMap?.[yrKey];
        state.records = mapEntry?.records || (parsed.records && typeof parsed.records === 'object' ? parsed.records : {});
        state.crossYearRecords[yrKey] = state.records;
        state.replacements = App.normalizeReplacements(mapEntry?.replacements ?? parsed.replacements);
        state.payments = App.normalizePayments(mapEntry?.payments ?? parsed.payments);
        state.rosterMonth = `${state.viewingYear}-${App.getYearMonth(state.selectedDate).slice(5, 7)}`;

        if (parsed.yearsMap && typeof App.idbPut === 'function') {
          for (const [k, yd] of Object.entries(parsed.yearsMap)) {
            const yNum = Number(k);
            if (!Number.isFinite(yNum)) continue;
            await App.idbPut(App.STORE_YEARS, {
              year: yNum,
              records: yd?.records || {},
              replacements: App.normalizeReplacements(yd?.replacements),
              payments: App.normalizePayments(yd?.payments),
              updatedAt: new Date().toISOString()
            });
          }
        }

        await App.persistAllToDB();
        renderToolsYearControls();
        App.renderAll();
        App.showToast('Backup restored to IndexedDB');
      } catch (err) {
        App.showToast('Could not read JSON backup file');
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
        navigator.serviceWorker.register('./service.js', { updateViaCache: 'none' })
          .then((reg) => {
            reg.addEventListener('updatefound', () => {
              const installing = reg.installing;
              if (!installing) return;
              installing.addEventListener('statechange', () => {
                if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                  App.showToast('New version ready — refresh to update');
                }
              });
            });
            reg.update().catch(() => {});
          })
          .catch(() => {});
      });
    }
  }

  // =========================================================================
  // Event Listeners & Initialization
  // =========================================================================
  function bindEvents() {
    document.getElementById('undoActionBtn').addEventListener('click', App.performUndo);
    document.getElementById('themeToggleBtn').addEventListener('click', toggleTheme);

    document.getElementById('appTitleDisplayBtn').addEventListener('click', App.startEditingAppTitle);
    const appTitleInput = document.getElementById('appTitleInput');
    appTitleInput.addEventListener('blur', () => App.finishEditingAppTitle(true));
    appTitleInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        App.finishEditingAppTitle(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        App.finishEditingAppTitle(false);
      }
    });

    // Shared Month Range Slider & Buttons (Schedule & Fees)
    document.getElementById('headerMonthRangeSlider').addEventListener('input', (e) => {
      const idx = parseInt(e.target.value, 10) || 0;
      const mm = String(Math.max(0, Math.min(11, idx)) + 1).padStart(2, '0');
      App.setActiveMonth(`${state.viewingYear}-${mm}`);
    });
    document.getElementById('headerPrevMonthBtn').addEventListener('click', () => App.shiftActiveMonth(-1));
    document.getElementById('headerNextMonthBtn').addEventListener('click', () => App.shiftActiveMonth(1));
    const headerAllMonthsBtn = document.getElementById('headerAllMonthsBtn');
    if (headerAllMonthsBtn) {
      headerAllMonthsBtn.addEventListener('click', () => {
        state.rosterAllMonths = !state.rosterAllMonths;
        App.syncMonthSlidersUI();
        App.renderAll();
      });
    }
    document.getElementById('headerTodayBtn').addEventListener('click', () => {
      const today = App.getTodayISO();
      state.selectedDate = today;
      state.rosterMonth = App.getYearMonth(today);
      state.rosterAllMonths = false;
      state.scheduleScope = 'day';
      const fromInp = document.getElementById('holidaySkipFromInput');
      const toInp = document.getElementById('holidaySkipToInput');
      if (fromInp) fromInp.value = today;
      if (toInp) toInp.value = today;
      App.syncMonthSlidersUI();
      App.renderAll();
    });

    // Roster Month Range Slider & Buttons
    document.getElementById('rosterMonthRangeSlider').addEventListener('input', (e) => {
      const idx = parseInt(e.target.value, 10) || 0;
      const mm = String(Math.max(0, Math.min(11, idx)) + 1).padStart(2, '0');
      App.setActiveMonth(`${state.viewingYear}-${mm}`);
    });
    document.getElementById('rosterPrevMonthBtn').addEventListener('click', () => App.shiftActiveMonth(-1));
    document.getElementById('rosterNextMonthBtn').addEventListener('click', () => App.shiftActiveMonth(1));
    document.getElementById('rosterAllMonthsBtn').addEventListener('click', () => {
      state.rosterAllMonths = !state.rosterAllMonths;
      App.syncMonthSlidersUI();
      App.renderAll();
    });

    // Roster Attendance Filter Pills (All vs Unmarked Only)
    document.getElementById('rosterStatusAllBtn').addEventListener('click', () => {
      state.rosterStatusFilter = 'ALL';
      App.renderAll();
    });
    document.getElementById('rosterStatusUnmarkedBtn').addEventListener('click', () => {
      state.rosterStatusFilter = 'unmarked';
      App.renderAll();
    });
    const shortBtn = document.getElementById('rosterStatusShortBtn');
    if (shortBtn) {
      shortBtn.addEventListener('click', () => {
        state.rosterStatusFilter = 'short';
        App.renderAll();
      });
    }

    // Holiday / Studio Closed Date-Range Skip Button
    document.getElementById('skipDateRangeBtn').addEventListener('click', () => {
      const fromISO = document.getElementById('holidaySkipFromInput').value;
      const toISO = document.getElementById('holidaySkipToInput').value;
      if (!fromISO || !toISO) {
        App.showToast('Please select both From and To dates');
        return;
      }
      if (fromISO > toISO) {
        App.showToast('From Date must be on or before To Date');
        return;
      }

      let count = 0;
      state.students.forEach((stu) => {
        count += App.getOccurrencesInRange(stu, fromISO, toISO).length;
        count += App.getStudentReplacements(stu.id).filter((r) => r.date >= fromISO && r.date <= toISO).length;
      });

      if (count === 0) {
        App.showToast('No lessons found in that date range');
        return;
      }

      App.openConfirm(
        'Skip Lessons in Date Range',
        `Skip ${count} ${count === 1 ? 'lesson' : 'lessons'} from ${App.formatDateDDMMYYYY(fromISO)} to ${App.formatDateDDMMYYYY(toISO)}?\nYou can revert this with Undo.`,
        () => {
          App.pushUndoSnapshot(`Skip lessons (${App.formatDateDDMMYYYY(fromISO)}–${App.formatDateDDMMYYYY(toISO)})`);
          const skipped = App.skipLessonsInDateRange(fromISO, toISO);
          App.scheduleSave(true);
          App.renderAll();
          App.showToast(`Skipped ${skipped} ${skipped === 1 ? 'lesson' : 'lessons'}`);
        },
        'Skip Lessons'
      );
    });

    // Segmented View Tabs
    document.getElementById('viewRosterBtn').addEventListener('click', () => {
      state.viewMode = 'roster';
      localStorage.setItem(VIEW_MODE_KEY, 'roster');
      App.renderAll();
    });
    document.getElementById('viewScheduleBtn').addEventListener('click', () => {
      state.viewMode = 'schedule';
      localStorage.setItem(VIEW_MODE_KEY, 'schedule');
      App.renderAll();
    });
    document.getElementById('viewPaymentBtn').addEventListener('click', () => {
      state.viewMode = 'payment';
      localStorage.setItem(VIEW_MODE_KEY, 'payment');
      App.renderAll();
    });

    document.getElementById('searchInput').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      App.renderStudentList();
      App.updateStatsOnly();
    });

    document.getElementById('subjectFilterSelect').addEventListener('change', (e) => {
      state.selectedSubjectFilter = e.target.value;
      App.renderStudentList();
      App.updateStatsOnly();
    });

    document.getElementById('openAddStudentBtn').addEventListener('click', () => App.openStudentModal(null, null));
    document.getElementById('openAddLessonBtn').addEventListener('click', App.openAddLessonModal);

    // Add Lesson Modal bindings
    document.getElementById('addLessonStudentSelect').addEventListener('change', App.syncAddLessonStudentInfo);
    document.getElementById('addLessonScheduleModeSelect').addEventListener('change', App.syncAddLessonScheduleUI);
    document.getElementById('addLessonDaySelect').addEventListener('change', App.refreshAddLessonOverlapWarning);
    document.getElementById('addLessonStartTimeInput').addEventListener('input', App.applyAddLessonAutoEndTime);
    document.getElementById('addLessonStartTimeInput').addEventListener('change', App.applyAddLessonAutoEndTime);
    document.getElementById('addLessonEndTimeInput').addEventListener('input', App.refreshAddLessonOverlapWarning);

    document.getElementById('addLessonMonthInput').addEventListener('change', (e) => {
      const nextYM = e.target.value || App.getActiveMonthYearMonth();
      const existingSlots = App.collectSlotRowsFromContainer('#addLessonDateInputs', 'addlesson');
      App.buildSlotRowsHTML('addLessonDateInputs', 'addLessonSlotCountDisplay', 'addLessonDatesTitle', nextYM, existingSlots, 'addlesson');
      App.refreshAddLessonOverlapWarning();
    });

    document.getElementById('addLessonAddDateBtn').addEventListener('click', () => {
      const ym = document.getElementById('addLessonMonthInput').value || App.getActiveMonthYearMonth();
      const currentSlots = App.collectSlotRowsFromContainer('#addLessonDateInputs', 'addlesson');
      const allCards = document.querySelectorAll('#addLessonDateInputs [data-addlesson-slot-card]');
      const expanded = [];
      allCards.forEach((card, i) => {
        expanded.push(currentSlots[i] || { date: '', startTime: '', endTime: '', duration: '', time: '' });
      });
      const stuId = document.getElementById('addLessonStudentSelect')?.value;
      const stu = state.students.find((s) => s.id === stuId);
      expanded.push(App.buildDefaultAddLessonSlot(stu));
      App.buildSlotRowsHTML('addLessonDateInputs', 'addLessonSlotCountDisplay', 'addLessonDatesTitle', ym, expanded, 'addlesson');
      App.refreshAddLessonOverlapWarning();
    });

    document.getElementById('addLessonRemoveDateBtn').addEventListener('click', () => {
      const ym = document.getElementById('addLessonMonthInput').value || App.getActiveMonthYearMonth();
      const allCards = document.querySelectorAll('#addLessonDateInputs [data-addlesson-slot-card]');
      if (allCards.length <= 1) return;
      const currentSlots = App.collectSlotRowsFromContainer('#addLessonDateInputs', 'addlesson');
      const expanded = [];
      for (let i = 0; i < allCards.length - 1; i++) {
        expanded.push(currentSlots[i] || { date: '', startTime: '', endTime: '', duration: '', time: '' });
      }
      App.buildSlotRowsHTML('addLessonDateInputs', 'addLessonSlotCountDisplay', 'addLessonDatesTitle', ym, expanded, 'addlesson');
      App.refreshAddLessonOverlapWarning();
    });

    document.getElementById('addLessonForm').addEventListener('submit', App.saveLessonFromAddModal);

    // Replacement Modal live overlap listeners
    document.getElementById('replacementDateInput').addEventListener('change', App.refreshReplacementModalOverlapWarning);
    document.getElementById('replacementTimeInput').addEventListener('input', App.refreshReplacementModalOverlapWarning);
    document.getElementById('replacementEndTimeInput').addEventListener('input', App.refreshReplacementModalOverlapWarning);

    // Recurring edit scope radio toggle inside Edit Lesson modal
    document.querySelectorAll('input[name="editLessonScope"]').forEach((radio) => {
      radio.addEventListener('change', App.syncStudentModalLayout);
    });

    // Edit Lesson dd/mm/yyyy + date picker sync + live overlap check
    const editLessonDateDisplayInput = document.getElementById('editLessonDateDisplayInput');
    const editLessonDatePicker = document.getElementById('editLessonDatePicker');

    editLessonDatePicker.addEventListener('change', (e) => {
      if (e.target.value) {
        editLessonDateDisplayInput.value = App.formatDateDDMMYYYY(e.target.value);
        App.refreshStudentModalOverlapWarning();
      }
    });

    editLessonDateDisplayInput.addEventListener('input', (e) => {
      const parsed = App.parseDDMMYYYYToISO(e.target.value);
      if (parsed) {
        editLessonDatePicker.value = parsed;
      }
      App.refreshStudentModalOverlapWarning();
    });

    document.getElementById('editLessonStartTimeInput').addEventListener('input', App.refreshStudentModalOverlapWarning);
    document.getElementById('editLessonEndTimeInput').addEventListener('input', App.refreshStudentModalOverlapWarning);
    document.getElementById('studentDaySelect').addEventListener('change', App.refreshStudentModalOverlapWarning);
    document.getElementById('studentTimeInput').addEventListener('input', App.refreshStudentModalOverlapWarning);
    document.getElementById('studentEndTimeInput').addEventListener('input', App.refreshStudentModalOverlapWarning);

    // Grade selection inside Student modal auto-fills monthly fee
    document.getElementById('studentGradeSelect').addEventListener('change', (e) => {
      const selectedName = e.target.value;
      document.getElementById('studentGradeInput').value = selectedName;
      const entry = App.getGradeFeeEntry(selectedName);
      if (entry && entry.amount > 0) {
        document.getElementById('studentMonthlyFeeInput').value = entry.amount;
      }
    });

    document.getElementById('studentGradeInput').addEventListener('input', (e) => {
      const typed = e.target.value;
      const entry = App.getGradeFeeEntry(typed);
      if (entry && entry.amount > 0) {
        document.getElementById('studentMonthlyFeeInput').value = entry.amount;
      }
    });

    document.getElementById('studentScheduleModeSelect').addEventListener('change', App.syncStudentModalLayout);

    document.getElementById('monthlyScheduleMonthInput').addEventListener('change', (e) => {
      const nextYM = e.target.value || App.getActiveMonthYearMonth();
      const existingSlots = App.collectMonthlyDateSlotsFromUI();
      App.renderMonthlyDateSlots(nextYM, existingSlots);
      App.refreshStudentModalOverlapWarning();
    });

    document.getElementById('addMonthlySlotBtn').addEventListener('click', () => {
      const ym = document.getElementById('monthlyScheduleMonthInput').value || App.getActiveMonthYearMonth();
      const allCards = document.querySelectorAll('#monthlyLessonDateInputs [data-monthly-slot-card]');
      const currentSlots = App.collectMonthlyDateSlotsFromUI();
      const expanded = [];
      allCards.forEach((card, i) => {
        expanded.push(currentSlots[i] || { date: '', startTime: '', endTime: '', duration: '', time: '' });
      });
      expanded.push({ date: '', startTime: '', endTime: '', duration: '', time: '' });
      App.renderMonthlyDateSlots(ym, expanded);
      App.refreshStudentModalOverlapWarning();
    });

    document.getElementById('removeMonthlySlotBtn').addEventListener('click', () => {
      const ym = document.getElementById('monthlyScheduleMonthInput').value || App.getActiveMonthYearMonth();
      const allCards = document.querySelectorAll('#monthlyLessonDateInputs [data-monthly-slot-card]');
      if (allCards.length <= 1) return;
      const currentSlots = App.collectMonthlyDateSlotsFromUI();
      const expanded = [];
      for (let i = 0; i < allCards.length - 1; i++) {
        expanded.push(currentSlots[i] || { date: '', startTime: '', endTime: '', duration: '', time: '' });
      }
      App.renderMonthlyDateSlots(ym, expanded);
      App.refreshStudentModalOverlapWarning();
    });

    document.getElementById('studentForm').addEventListener('submit', App.saveStudentFromModal);
    document.getElementById('replacementForm').addEventListener('submit', App.saveReplacementFromModal);

    document.getElementById('deleteStudentBtn').addEventListener('click', () => {
      const editId = document.getElementById('editStudentId').value;
      const instanceDateISO = document.getElementById('editInstanceDate').value;
      const seriesId = document.getElementById('editInstanceSeriesId')?.value || null;
      const stu = state.students.find((s) => s.id === editId);
      if (!stu) return;

      if (instanceDateISO) {
        const scope = App.getEditLessonScope();

        if (scope === 'following') {
          App.openConfirm(
            'Delete This & Following Lessons',
            `Delete ${stu.name}'s lesson on ${App.formatDateWithDay(instanceDateISO)} and all following lessons in this series?\nEarlier lessons and past attendance will remain intact.`,
            () => {
              App.pushUndoSnapshot(`Delete ${stu.name}'s this & following lessons (${App.formatDateDDMMYYYY(instanceDateISO)})`);
              App.deleteFollowingLessonEvents(editId, instanceDateISO, seriesId);
              App.scheduleSave(true);
              App.closeModal('studentModal');
              App.renderAll();
              App.showToast(`Deleted ${App.formatDateDDMMYYYY(instanceDateISO)} & following lessons`);
            },
            'Delete This & Following'
          );
          return;
        }

        if (scope === 'all') {
          App.openConfirm(
            'Delete All Lessons in Series',
            `Delete ALL lessons in this recurring series for ${stu.name} from the beginning?\nOther weekly classes will not be affected.`,
            () => {
              App.pushUndoSnapshot(`Delete all lessons in ${stu.name}'s series`);
              App.deleteAllSeriesLessonEvents(editId, instanceDateISO, seriesId);
              App.scheduleSave(true);
              App.closeModal('studentModal');
              App.renderAll();
              App.showToast('Deleted all lessons in series');
            },
            'Delete All Lessons'
          );
          return;
        }

        App.openConfirm(
          'Delete Single Lesson',
          `Delete only ${stu.name}'s lesson on ${App.formatDateWithDay(instanceDateISO)}?\nOther scheduled lessons will not be affected.`,
          () => {
            App.pushUndoSnapshot(`Delete ${stu.name}'s lesson (${App.formatDateDDMMYYYY(instanceDateISO)})`);
            App.deleteSingleLessonEvent(editId, instanceDateISO, seriesId);
            App.scheduleSave(true);
            App.closeModal('studentModal');
            App.renderAll();
            App.showToast(`Deleted lesson on ${App.formatDateDDMMYYYY(instanceDateISO)}`);
          },
          'Delete Lesson'
        );
        return;
      }

      App.openConfirm(
        'Delete Student',
        `Remove ${stu.name} and all their attendance, replacement, and fee records?`,
        () => {
          App.pushUndoSnapshot(`Delete student "${stu.name}"`);
          App.invalidateOccurrenceCache();
          state.students = state.students.filter((s) => s.id !== editId);
          delete state.records[editId];
          delete state.replacements[editId];
          delete state.payments[editId];
          App.scheduleSave(true);
          App.closeModal('studentModal');
          App.renderAll();
          App.showToast(`Deleted ${stu.name}`);
        },
        'Delete Student'
      );
    });

    // Supabase Cloud Sync bindings
    ['supabaseUrlInput', 'supabaseAnonKeyInput', 'supabaseEmailInput'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => {
        el.dataset.dirty = '1';
        const u = document.getElementById('supabaseUrlInput')?.value || '';
        const k = document.getElementById('supabaseAnonKeyInput')?.value || '';
        App.saveConfig(u, k);
      });
    });

    document.getElementById('supabaseSignInBtn')?.addEventListener('click', async () => {
      const u = document.getElementById('supabaseUrlInput')?.value || '';
      const k = document.getElementById('supabaseAnonKeyInput')?.value || '';
      const email = document.getElementById('supabaseEmailInput')?.value || '';
      const password = document.getElementById('supabasePasswordInput')?.value || '';
      App.saveConfig(u, k);
      try {
        await App.signInWithPassword(email, password);
        const pwdEl = document.getElementById('supabasePasswordInput');
        if (pwdEl) pwdEl.value = '';
        App.showToast('Signed in & synced');
      } catch (err) {
        App.showToast(err.message || 'Sign-in failed');
      }
    });

    document.getElementById('supabaseSignOutBtn')?.addEventListener('click', () => {
      App.signOut();
    });

    document.getElementById('supabaseSyncNowBtn')?.addEventListener('click', () => {
      App.syncNow({ reason: 'manual' });
    });

    document.getElementById('conflictUseLocalBtn')?.addEventListener('click', () => {
      App.resolveConflict('local');
    });
    document.getElementById('conflictUseCloudBtn')?.addEventListener('click', () => {
      App.resolveConflict('cloud');
    });
    document.getElementById('conflictBackupLocalBtn')?.addEventListener('click', () => {
      App.resolveConflict('backup');
    });

    document.getElementById('openToolsBtn').addEventListener('click', async () => {
      renderToolsYearControls();
      App.syncToolsUI();
      await App.updateStorageBadge();
      const modal = document.getElementById('toolsModal');
      modal.classList.remove('hidden');
      modal.classList.add('flex');
    });

    document.getElementById('yearSwitchSelect').addEventListener('change', (e) => {
      App.switchViewingYear(e.target.value);
      renderToolsYearControls();
    });

    document.getElementById('setCurrentYearBtn')?.addEventListener('click', () => {
      if (typeof App.setActiveYear === 'function') {
        App.setActiveYear(state.viewingYear);
      }
    });

    const handleRolloverTrigger = () => {
      App.closeModal('toolsModal');
      exportBackupJSON();
    };

    document.getElementById('startNewYearBtn').addEventListener('click', handleRolloverTrigger);
    document.getElementById('bannerRolloverBtn').addEventListener('click', handleRolloverTrigger);

    document.getElementById('exportMonthlyAttendanceFeesBtn').addEventListener('click', () => {
      exportMonthlyReportCSV(App.getActiveMonthYearMonth());
    });
    document.getElementById('copyMonthlyFeesSummaryBtn').addEventListener('click', () => {
      copyMonthlyFeesSummary(App.getActiveMonthYearMonth());
    });

    document.getElementById('copyWhatsappBtn').addEventListener('click', copyWhatsappSummary);
    document.getElementById('exportCsvBtn').addEventListener('click', exportFullYearCSV);
    document.getElementById('exportJsonBtn').addEventListener('click', exportBackupJSON);
    document.getElementById('importJsonInput').addEventListener('change', (e) => {
      importBackupJSON(e.target.files[0]);
      e.target.value = '';
    });

    document.getElementById('clearAllDataBtn').addEventListener('click', () => {
      App.openConfirm(
        'Clear All Data',
        `Delete all students, grade rates, attendance logs, replacements, and fee records in ${state.viewingYear}?`,
        async () => {
          App.invalidateOccurrenceCache();
          App.clearUndoStack();
          state.students = [];
          state.records = {};
          state.replacements = {};
          state.payments = {};
          await App.idbDeleteYear(state.viewingYear);
          await App.persistAllToDB();
          App.closeModal('toolsModal');
          App.renderAll();
          App.showToast('All data cleared');
        },
        'Clear All'
      );
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => App.closeModal(btn.getAttribute('data-close-modal')));
    });

    ['studentModal', 'addLessonModal', 'replacementModal', 'annotationModal', 'toolsModal'].forEach((modalId) => {
      const overlay = document.getElementById(modalId);
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) App.closeModal(modalId);
      });
    });

    document.getElementById('confirmCancelBtn').addEventListener('click', App.closeConfirm);
    document.getElementById('confirmAcceptBtn').addEventListener('click', App.acceptConfirm);

    window.addEventListener('pagehide', () => {
      App.scheduleSave(true);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        App.scheduleSave(true);
      }
    });
  }

  // =========================================================================
  // Boot
  // =========================================================================
  async function boot() {
    initTheme();
    App.applyAppTitle(state.appTitle);
    App.setupAnnotationCanvasEvents();
    bindEvents();
    await App.initDatabaseAndLoad();
    App.renderAll();
    registerServiceWorker();
    if (typeof App.initCloudSync === 'function') App.initCloudSync();
    if (typeof App.initUiConfig === 'function') await App.initUiConfig();
    if (typeof App.initDesignMode === 'function') App.initDesignMode();
  }

  Object.assign(App, {
    renderToolsYearControls,
    exportMonthlyReportCSV,
    copyMonthlyFeesSummary,
    copyParentMonthlySummary,
    copyWhatsappSummary,
    exportFullYearCSV,
    exportBackupJSON,
    importBackupJSON,
    initTheme,
    toggleTheme,
    registerServiceWorker,
    bindEvents,
    boot
  });

  boot();
})(window.App = window.App || {});
