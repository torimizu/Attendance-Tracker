(function (App) {
  'use strict';

  const {
    WEEKDAY_ORDER,
    state
  } = App;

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

    const currentDay = (state.selectedDate || App.getTodayISO()).slice(8, 10) || '01';
    const [yNum, mNum] = cleanYM.split('-').map(Number);
    const maxDay = new Date(yNum, mNum, 0).getDate();
    const clampedDay = Math.min(Number(currentDay) || 1, maxDay);
    if (opts.syncSelectedDate !== false) {
      state.selectedDate = `${cleanYM}-${String(clampedDay).padStart(2, '0')}`;
    }

    syncMonthSlidersUI();
    renderAll();
  }

  async function shiftActiveMonth(deltaMonths) {
    const curYM = App.getActiveMonthYearMonth();
    const [yStr, mStr] = curYM.split('-');
    const dt = new Date(Number(yStr), Number(mStr) - 1 + Number(deltaMonths), 1);
    const nextYear = dt.getFullYear();
    const nextYM = `${nextYear}-${String(dt.getMonth() + 1).padStart(2, '0')}`;

    if (nextYear !== Number(state.viewingYear) && typeof App.switchViewingYear === 'function') {
      await App.switchViewingYear(nextYear, { skipRender: true });
    }
    setActiveMonth(nextYM);
  }

  function syncMonthSlidersUI() {
    const yr = Number(state.viewingYear || new Date().getFullYear());
    const months = getViewingYearMonths();
    const activeYM = App.getActiveMonthYearMonth();
    const monthIdx = Math.max(0, Math.min(11, months.indexOf(activeYM)));
    const readable = App.formatMonthReadable(activeYM);

    const headerBar = document.getElementById('monthSliderHeaderBar');
    const headerSlider = document.getElementById('headerMonthRangeSlider');
    const headerLabel = document.getElementById('headerMonthSliderLabel');
    const headerCaption = document.getElementById('headerMonthSliderCaption');
    const headerPrevBtn = document.getElementById('headerPrevMonthBtn');
    const headerNextBtn = document.getElementById('headerNextMonthBtn');

    const headerAllBtn = document.getElementById('headerAllMonthsBtn');
    const isRosterView = state.viewMode === 'roster';

    if (headerBar) {
      headerBar.classList.remove('hidden');
      headerBar.classList.add('flex');
    }

    if (headerSlider) {
      headerSlider.min = '0';
      headerSlider.max = '11';
      headerSlider.value = String(monthIdx);
    }
    if (headerLabel) {
      headerLabel.textContent = (isRosterView && state.rosterAllMonths)
        ? `All Months • ${yr}`
        : `${readable} (${monthIdx + 1}/12)`;
      headerLabel.className = (isRosterView && state.rosterAllMonths)
        ? 'px-2.5 py-0.5 rounded-full bg-iosPurple/15 text-iosPurple border border-iosBlue/25 text-xs font-extrabold'
        : 'px-2.5 py-0.5 rounded-full bg-iosBlue/12 text-iosBlue dark:text-blue-400 border border-iosBlue/35 text-xs font-extrabold';
    }
    if (headerCaption) {
      headerCaption.textContent = state.viewMode === 'payment'
        ? 'Fees Month'
        : state.viewMode === 'schedule'
          ? 'Schedule Month'
          : 'Roster Month';
    }
    if (headerAllBtn) {
      headerAllBtn.classList.toggle('hidden', !isRosterView);
      headerAllBtn.className = isRosterView
        ? (state.rosterAllMonths
            ? 'px-2 py-1 rounded-lg bg-iosBlue text-white text-xs font-bold transition'
            : 'px-2 py-1 rounded-lg bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300 text-xs font-bold hover:bg-slate-200 dark:hover:bg-zinc-700 transition')
        : 'hidden';
    }
    if (headerPrevBtn) headerPrevBtn.disabled = false;
    if (headerNextBtn) headerNextBtn.disabled = false;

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
    if (rosterPrevBtn) rosterPrevBtn.disabled = false;
    if (rosterNextBtn) rosterNextBtn.disabled = false;
  }

  // =========================================================================
  // Rendering: Header, Filters, Stats & Schedule Calendar
  // =========================================================================
  function renderHeaderAndFilters() {
    document.getElementById('appTitleText').textContent = state.appTitle;
    document.getElementById('activeYearBadge').textContent = `${state.viewingYear}`;
    App.updateUndoButtonUI();

    const select = document.getElementById('subjectFilterSelect');
    const subjects = Array.from(
      new Set(state.students.map((s) => (s.subject || 'Lesson').trim()).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b));

    const currentVal = state.selectedSubjectFilter;
    select.innerHTML = `<option value="ALL">All Subjects</option>` +
      subjects.map((subj) => `<option value="${App.escapeHTML(subj)}">${App.escapeHTML(subj)}</option>`).join('');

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
    const holidayCard = document.getElementById('holidaySkipCard');
    if (holidayCard) {
      holidayCard.classList.toggle('hidden', !isSchedule);
      const fromInp = document.getElementById('holidaySkipFromInput');
      const toInp = document.getElementById('holidaySkipToInput');
      if (isSchedule && fromInp && !fromInp.value) fromInp.value = state.selectedDate || App.getTodayISO();
      if (isSchedule && toInp && !toInp.value) toInp.value = state.selectedDate || App.getTodayISO();
    }
    document.getElementById('studentListContainer').classList.toggle('hidden', !isRoster);
    document.getElementById('scheduleViewContainer').classList.toggle('hidden', !isSchedule);
    document.getElementById('paymentViewContainer').classList.toggle('hidden', !isPayment);

    const allPill = document.getElementById('rosterStatusAllBtn');
    const unmarkedPill = document.getElementById('rosterStatusUnmarkedBtn');
    const shortPill = document.getElementById('rosterStatusShortBtn');
    if (allPill && unmarkedPill) {
      const activeClass = 'px-3 py-1 rounded-full text-xs font-bold transition bg-iosBlue text-white';
      const inactiveClass = 'px-3 py-1 rounded-full text-xs font-bold transition bg-white dark:bg-iosDarkCard text-slate-600 dark:text-zinc-300 border border-slate-200/80 dark:border-zinc-800';
      const f = state.rosterStatusFilter || 'ALL';
      allPill.className = f === 'ALL' ? activeClass : inactiveClass;
      unmarkedPill.className = f === 'unmarked' ? activeClass : inactiveClass;
      if (shortPill) shortPill.className = f === 'short' ? activeClass : inactiveClass;
    }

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

    const activeYM = App.getActiveMonthYearMonth();
    const exportLabel = document.getElementById('monthlyExportMonthLabel');
    const exportBtnText = document.getElementById('exportMonthBtnText');
    if (exportLabel) {
      exportLabel.textContent = `Export attendance & fee payment status for ${App.formatMonthReadable(activeYM)}.`;
    }
    if (exportBtnText) {
      exportBtnText.textContent = `Export ${App.formatMonthReadable(activeYM)} CSV`;
    }
  }

  function renderScheduleCalendar() {
    const container = document.getElementById('scheduleCalendarCard');
    if (!container || state.viewMode !== 'schedule') return;

    const activeYM = App.getActiveMonthYearMonth();
    const [y, m] = activeYM.split('-').map(Number);
    const firstOfMonth = new Date(y, (m || 1) - 1, 1);
    const daysInMonth = new Date(y, m, 0).getDate();
    const startOffsetMon0 = (firstOfMonth.getDay() + 6) % 7;
    const todayISO = App.getTodayISO();
    const selectedISO = state.selectedDate;

    const dayLessonsMap = {};
    let totalMonthLessons = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${activeYM}-${String(d).padStart(2, '0')}`;
      const count = App.getStudentsForDate(iso).length;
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
          <div class="text-sm font-bold text-slate-900 dark:text-white">${App.escapeHTML(App.formatMonthReadable(activeYM))}</div>
          <div class="text-[11px] text-slate-500 dark:text-zinc-400">Tap any date to view lessons • Selected: <span class="font-semibold text-iosBlue dark:text-blue-400">${App.escapeHTML(App.formatDateWithDay(selectedISO))}</span></div>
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
        state.rosterMonth = App.getYearMonth(pickedISO);
        state.rosterAllMonths = false;
        const fromInp = document.getElementById('holidaySkipFromInput');
        const toInp = document.getElementById('holidaySkipToInput');
        if (fromInp) fromInp.value = pickedISO;
        if (toInp) toInp.value = pickedISO;
        syncMonthSlidersUI();
        renderAll();
      });
    });
  }

  function updateStatsOnly() {
    const activeYM = App.getActiveMonthYearMonth();
    const monthLabelShort = App.formatMonthReadable(activeYM).toUpperCase();

    let present = 0;
    let absent = 0;
    let repBooked = 0;
    let shownCount = 0;

    if (state.viewMode === 'schedule' && state.scheduleScope === 'all') {
      const yr = Number(state.viewingYear || new Date().getFullYear());
      const occs = [];
      state.students.forEach((stu) => {
        App.getOccurrencesInRange(stu, `${yr}-01-01`, `${yr}-12-31`).forEach((o) => {
          occs.push({ stu, date: o.date });
        });
      });
      shownCount = occs.length;
      occs.forEach(({ stu, date }) => {
        const st = App.getRecord(stu.id, date).status;
        if (st === 'present') present++;
        if (st === 'absent') absent++;
      });
      repBooked = state.students.reduce((sum, s) => sum + App.getStudentReplacements(s.id).length, 0);
    } else if (state.viewMode === 'schedule') {
      const slots = App.getStudentsForDate(state.selectedDate);
      shownCount = slots.length;
      slots.forEach((slot) => {
        const st = App.getRecord(slot.student.id, slot.date).status;
        if (st === 'present') present++;
        if (st === 'absent') absent++;
      });
      repBooked = state.students.reduce((sum, s) => sum + App.getStudentReplacements(s.id).length, 0);
    } else {
      const [y, m] = activeYM.split('-').map(Number);
      const lastDay = new Date(y, m, 0).getDate();
      const mStart = `${activeYM}-01`;
      const mEnd = `${activeYM}-${String(lastDay).padStart(2, '0')}`;
      const list = state.viewMode === 'roster' ? App.getFilteredStudents() : state.students;

      list.forEach((stu) => {
        const occs = App.getOccurrencesInRange(stu, mStart, mEnd);
        shownCount += occs.length;
        occs.forEach((o) => {
          const st = App.getRecord(stu.id, o.date).status;
          if (st === 'present') present++;
          if (st === 'absent') absent++;
        });
        repBooked += App.getStudentReplacements(stu.id).filter((r) => r.date >= mStart && r.date <= mEnd).length;
      });
    }

    let paidCount = 0;
    let paidAmount = 0;
    state.students.forEach((stu) => {
      const info = App.getPaymentInfo(stu.id, activeYM);
      if (info.paid) {
        paidCount++;
        paidAmount += App.getEffectiveMonthlyFee(stu);
      }
    });

    document.getElementById('statShown').textContent = String(shownCount);
    document.getElementById('statShownLabel').textContent = state.viewMode === 'schedule' ? 'Slots' : 'Lessons';
    document.getElementById('statPresent').textContent = String(present);
    document.getElementById('statAbsent').textContent = String(absent);
    document.getElementById('statMissedPool').textContent = String(repBooked);
    document.getElementById('statMonthlyFees').textContent = `${paidCount}/${state.students.length} (${App.formatRM(paidAmount)})`;
    document.getElementById('statMonthPaidLabel').textContent = `${monthLabelShort} PAID`;
  }

  function renderReplacementQueue() {
    const section = document.getElementById('replacementQueueSection');
    const items = [];

    state.students.forEach((stu) => {
      const reps = App.getStudentReplacements(stu.id);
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
          const repRec = rep.date ? App.getRecord(student.id, rep.date) : { status: 'unmarked' };
          const repAttStatus = repRec.status || 'unmarked';
          const isCompleted = rep.status === 'completed' || repAttStatus === 'present' || repAttStatus === 'absent';
          const rangeLabel = App.formatLessonTimeRange(rep.time, rep.endTime, rep.duration);
          const durLabel = App.formatComputedDurationLabel(rep.time, rep.endTime, rep.duration);
          return `
            <div class="p-3 rounded-2xl bg-slate-50 dark:bg-iosDarkElevated/80 border border-slate-200/70 dark:border-zinc-700/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div class="space-y-0.5 min-w-0">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-bold text-sm text-slate-900 dark:text-white">${App.escapeHTML(student.name)}</span>
                  <span class="px-2 py-0.5 rounded-md bg-iosBlue/12 text-iosBlue dark:text-blue-400 text-[11px] font-semibold">${App.escapeHTML(student.subject || 'Lesson')}</span>
                  ${rep.fee !== '' && Number(rep.fee) > 0 ? `<span class="px-2 py-0.5 rounded-md bg-iosPurple/15 text-iosPurple text-[11px] font-bold">${App.escapeHTML(App.formatRM(rep.fee))}</span>` : ''}
                  <span class="px-2 py-0.5 rounded-md text-[11px] font-bold ${isCompleted ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen' : 'bg-iosOrange/15 text-iosOrange'}">
                    ${isCompleted ? 'Completed' : 'Scheduled'}
                  </span>
                </div>
                <div class="text-xs font-medium text-slate-600 dark:text-zinc-300">
                  Replacement: <span class="font-bold">${App.escapeHTML(App.formatDateWithDay(rep.date))}</span>
                  ${rangeLabel ? `at <span class="font-semibold">${App.escapeHTML(rangeLabel)}</span>` : ''}
                  ${durLabel ? `<span class="text-slate-400">(${App.escapeHTML(durLabel)})</span>` : ''}
                  ${rep.missedDate ? `<span class="text-slate-400">• For ${App.escapeHTML(App.formatDateWithDay(rep.missedDate))}</span>` : ''}
                </div>
                ${rep.note ? `<div class="text-xs text-slate-500 dark:text-zinc-400">Note: ${App.escapeHTML(rep.note)}</div>` : ''}
              </div>
              <div class="flex items-center gap-1.5 shrink-0 self-end sm:self-center flex-wrap">
                <button type="button" data-rep-status="present" data-rep-student="${App.escapeHTML(student.id)}" data-rep-date="${App.escapeHTML(rep.date)}"
                  class="px-2.5 py-1.5 rounded-xl text-xs font-bold transition ${repAttStatus === 'present' ? 'bg-iosGreen text-white' : 'bg-slate-200 dark:bg-zinc-700 text-slate-700 dark:text-zinc-200'}">
                  Present
                </button>
                <button type="button" data-rep-status="absent" data-rep-student="${App.escapeHTML(student.id)}" data-rep-date="${App.escapeHTML(rep.date)}"
                  class="px-2.5 py-1.5 rounded-xl text-xs font-bold transition ${repAttStatus === 'absent' ? 'bg-iosRed text-white' : 'bg-slate-200 dark:bg-zinc-700 text-slate-700 dark:text-zinc-200'}">
                  Absent
                </button>
                <button type="button" data-rep-delete="${App.escapeHTML(student.id)}" data-rep-id="${App.escapeHTML(rep.id)}"
                  class="px-2.5 py-1.5 rounded-xl bg-iosRed/15 text-iosRed text-xs font-bold hover:bg-iosRed/25 transition">
                  Remove
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;

    section.querySelectorAll('[data-rep-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        App.setRecordStatus(
          btn.getAttribute('data-rep-student'),
          btn.getAttribute('data-rep-date'),
          btn.getAttribute('data-rep-status')
        );
      });
    });

    section.querySelectorAll('[data-rep-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stuId = btn.getAttribute('data-rep-toggle');
        const repId = btn.getAttribute('data-rep-id');
        const list = App.getStudentReplacements(stuId);
        const target = list.find((r) => r.id === repId);
        if (target) {
          target.status = target.status === 'completed' ? 'scheduled' : 'completed';
          App.scheduleSave();
          renderAll();
          App.showToast(target.status === 'completed' ? 'Replacement marked completed' : 'Replacement reopened');
        }
      });
    });

    section.querySelectorAll('[data-rep-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stuId = btn.getAttribute('data-rep-delete');
        const repId = btn.getAttribute('data-rep-id');
        state.replacements[stuId] = App.getStudentReplacements(stuId).filter((r) => r.id !== repId);
        App.scheduleSave();
        renderAll();
        App.showToast('Replacement removed');
      });
    });
  }

  // =========================================================================
  // Rendering: Roster Timeline (Month -> Week 1..N -> Mon..Sun) + Overlap Chips
  // =========================================================================
  function renderDurationPillsHTML(stu, yearMonth, precomputedDurStats = null) {
    let durStats = precomputedDurStats || { hasTarget: false };
    let yearCredit = null;
    try {
      if (!precomputedDurStats && typeof App.getStudentMonthlyDurationStats === 'function') {
        durStats = App.getStudentMonthlyDurationStats(stu, yearMonth);
      }
      if (durStats.hasTarget && typeof App.getStudentYearlyDurationCredit === 'function') {
        yearCredit = App.getStudentYearlyDurationCredit(stu, state.viewingYear);
      }
    } catch (e) {
      console.warn('Duration stats fallback:', e);
      return '';
    }
    if (!durStats.hasTarget) return '';

    const fmt = (m) => App.formatMinutesSpan(m);
    const shortMonth = App.formatMonthReadable(yearMonth);
    const isMet = durStats.remainingMins === 0;

    return `
      <div class="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
        <span class="text-slate-500 dark:text-zinc-400 font-semibold mr-0.5">${App.escapeHTML(shortMonth)}:</span>
        <span class="px-2 py-0.5 rounded-full bg-iosBlue/10 text-iosBlue dark:text-blue-400 border border-iosBlue/35">
          Planned ${App.escapeHTML(fmt(durStats.plannedMins))}
        </span>
        <span class="px-2 py-0.5 rounded-full bg-iosGreen/15 text-emerald-700 dark:text-iosGreen border border-iosGreen/50 dark:border-iosGreen/40">
          Completed ${App.escapeHTML(fmt(durStats.completedMins))}
        </span>
        <span class="px-2 py-0.5 rounded-full ${isMet ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen border border-iosGreen/50 dark:border-iosGreen/40' : 'bg-iosOrange/15 text-iosOrange border border-iosOrange/40'}">
          ${isMet ? 'Remaining 0m' : `Remaining ${App.escapeHTML(fmt(durStats.remainingMins))}`}
        </span>
        <span class="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300 border border-slate-200 dark:border-zinc-700">
          Min ${App.escapeHTML(fmt(durStats.requiredMins))}
        </span>
        ${durStats.extraMins > 0 ? `<span class="px-2 py-0.5 rounded-full bg-iosBlue/12 text-iosBlue dark:text-blue-400 border border-iosBlue/25">+${App.escapeHTML(fmt(durStats.extraMins))} extra</span>` : ''}
        ${yearCredit && yearCredit.availableCreditMins > 0 ? `<span class="px-2 py-0.5 rounded-full bg-iosGreen/10 text-emerald-700 dark:text-iosGreen border border-iosGreen/25">Year Credit +${App.escapeHTML(fmt(yearCredit.availableCreditMins))}</span>` : ''}
      </div>
    `;
  }

  function renderStudentCard(stu, lessonDateISO, occOverride = null) {
    const rec = App.getRecord(stu.id, lessonDateISO);
    const status = rec.status;
    const note = rec.note || '';
    const hasAnnotation = Boolean(rec.annotation);
    const repStats = App.getReplacementStats(stu);
    const activeYM = App.getYearMonth(lessonDateISO);
    const payInfo = App.getPaymentInfo(stu.id, activeYM);
    const monthlyFeeVal = App.getEffectiveMonthlyFee(stu);
    const isMonthlyMode = Boolean(occOverride && occOverride.isMonthlyDate);
    const isExceptionOcc = Boolean(occOverride && occOverride.isException);
    const isReplacementOcc = Boolean(occOverride && occOverride.isReplacement);
    const linkedReps = !isReplacementOcc
      ? App.getStudentReplacements(stu.id).filter((r) => (r.missedDate || '') === lessonDateISO)
      : [];
    const isReplaced = linkedReps.length > 0;

    const startT = occOverride?.time ?? stu.lessonTime;
    const endT = occOverride?.endTime ?? stu.lessonEndTime;
    const durStr = occOverride?.duration ?? stu.lessonDuration;
    const timeRangeText = App.formatLessonTimeRange(startT, endT, durStr);
    const computedDur = App.formatComputedDurationLabel(startT, endT, durStr);
    const overlapMatches = App.getCardOverlapDescriptions(stu.id, lessonDateISO, startT, endT, durStr);
    const hasOverlap = overlapMatches.length > 0;
    const cardYM = App.getYearMonth(lessonDateISO);
    const durProgressHtml = renderDurationPillsHTML(stu, cardYM);

    const borderClass = (hasOverlap || isReplaced)
      ? 'border-iosOrange/70 dark:border-iosOrange/60'
      : status === 'present'
        ? 'border-iosGreen/50 dark:border-iosGreen/40'
        : status === 'absent'
          ? 'border-iosRed/50 dark:border-iosRed/40'
          : 'border-slate-200/80 dark:border-zinc-800';

    const statusBadge = isReplaced
      ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosOrange/15 text-iosOrange">Replaced</span>`
      : status === 'present'
        ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosGreen/15 text-emerald-700 dark:text-iosGreen">Present</span>`
        : status === 'absent'
          ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosRed/15 text-iosRed">Absent</span>`
          : `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-iosDarkElevated text-slate-500 dark:text-zinc-400">Unmarked</span>`;

    const overlapChip = hasOverlap
      ? `<span title="Overlaps with ${App.escapeHTML(overlapMatches.join(', '))}" class="px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-iosOrange/20 text-iosOrange border border-iosOrange/40">⚠️ Overlap</span>`
      : '';

    const feeBadge = monthlyFeeVal > 0
      ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${payInfo.paid ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen' : 'bg-iosPurple/15 text-iosPurple'}">${App.escapeHTML(App.formatRM(monthlyFeeVal))} • ${payInfo.paid ? 'Paid' : 'Unpaid'}</span>`
      : '';

    const modeBadge = isReplacementOcc
      ? `<span class="px-2 py-0.5 rounded-md bg-iosOrange/15 text-iosOrange text-[11px] font-bold">Replacement${occOverride.missedDate ? ` (for ${App.escapeHTML(App.formatShortDate(occOverride.missedDate))})` : ''}</span>`
      : isMonthlyMode
        ? `<span class="px-2 py-0.5 rounded-md bg-iosPurple/12 text-iosPurple text-[11px] font-bold">Specific Date</span>`
        : isExceptionOcc
          ? `<span class="px-2 py-0.5 rounded-md bg-iosOrange/15 text-iosOrange text-[11px] font-bold">Modified Lesson</span>`
          : '';

    return `
      <article data-ui-id="student-card" data-ui-role="card" data-student-id="${App.escapeHTML(stu.id)}" data-lesson-date="${App.escapeHTML(lessonDateISO)}"
       class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border ${borderClass} shadow-2xs transition space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div class="space-y-1 min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h3 class="text-base font-bold text-slate-900 dark:text-white truncate">${App.escapeHTML(stu.name)}</h3>
              <span class="px-2 py-0.5 rounded-lg bg-iosBlue/12 text-iosBlue dark:text-blue-400 text-xs font-semibold">${App.escapeHTML(stu.subject || 'Lesson')}</span>
              ${stu.grade ? `<span class="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 text-xs font-bold">${App.escapeHTML(stu.grade)}</span>` : ''}
              ${overlapChip}
              ${modeBadge}
              ${feeBadge}
              ${statusBadge}
            </div>

            <div class="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-zinc-400">
              <span class="font-semibold text-slate-700 dark:text-zinc-200">${App.escapeHTML(App.formatDateWithDay(lessonDateISO))}</span>
              ${timeRangeText ? `<span>• ${App.escapeHTML(timeRangeText)}</span>` : ''}
              ${computedDur ? `<span>(${App.escapeHTML(computedDur)})</span>` : ''}
              ${hasOverlap ? `<span class="text-iosOrange font-semibold">• Overlaps ${App.escapeHTML(overlapMatches.join(', '))}</span>` : ''}
              ${repStats.missedCount > 0 ? `<span class="text-iosRed font-semibold">• ${repStats.missedCount} missed</span>` : ''}
              ${repStats.bookedCount > 0 ? `<span class="text-iosOrange font-semibold">• ${repStats.bookedCount} rep booked</span>` : ''}
            </div>

            ${stu.notes ? `<p class="text-xs text-slate-500 dark:text-zinc-400 line-clamp-1">${App.escapeHTML(stu.notes)}</p>` : ''}
          </div>

          <div class="flex items-center gap-1 shrink-0">
            <button type="button" data-action="annotate" data-id="${App.escapeHTML(stu.id)}" data-date="${App.escapeHTML(lessonDateISO)}"
              title="Draw / Write Lesson Notes"
              class="p-2 rounded-xl transition ${hasAnnotation ? 'bg-iosPurple/15 text-iosPurple' : 'text-slate-400 hover:text-iosPurple hover:bg-iosPurple/10'}">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
              </svg>
            </button>

            <button type="button" data-action="edit" data-id="${App.escapeHTML(stu.id)}" data-date="${App.escapeHTML(lessonDateISO)}"
              title="Edit Lesson"
              class="p-2 rounded-xl text-slate-400 hover:text-iosBlue hover:bg-slate-100 dark:hover:bg-iosDarkElevated transition">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
              </svg>
            </button>
          </div>
        </div>

        ${durProgressHtml}

        <div class="grid grid-cols-4 gap-1.5">
          <button type="button" data-action="present" data-id="${App.escapeHTML(stu.id)}" data-date="${App.escapeHTML(lessonDateISO)}"
            class="py-2 px-2 rounded-xl text-xs font-bold transition active:scale-95 ${
              status === 'present'
                ? 'bg-iosGreen text-white shadow-2xs'
                : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 hover:bg-iosGreen/15 hover:text-emerald-700 dark:hover:text-iosGreen'
            }">
            Present
          </button>

          <button type="button" data-action="absent" data-id="${App.escapeHTML(stu.id)}" data-date="${App.escapeHTML(lessonDateISO)}"
            class="py-2 px-2 rounded-xl text-xs font-bold transition active:scale-95 ${
              status === 'absent'
                ? 'bg-iosRed text-white shadow-2xs'
                : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 hover:bg-iosRed/15 hover:text-iosRed'
            }">
            Absent
          </button>

          <button type="button" data-action="replace" data-id="${App.escapeHTML(stu.id)}" data-date="${App.escapeHTML(lessonDateISO)}"
            class="py-2 px-2 rounded-xl text-xs font-bold transition active:scale-95 ${
              isReplaced
                ? 'bg-iosOrange text-white shadow-2xs'
                : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 hover:bg-iosOrange/15 hover:text-iosOrange'
            }">
            ${isReplaced ? (linkedReps.length > 1 ? `Replaced (${linkedReps.length})` : 'Replaced') : 'Replace'}
          </button>

          <button type="button" data-action="annotate" data-id="${App.escapeHTML(stu.id)}" data-date="${App.escapeHTML(lessonDateISO)}"
            class="py-2 px-2 rounded-xl text-xs font-bold transition active:scale-95 ${
              hasAnnotation
                ? 'bg-iosPurple text-white shadow-2xs'
                : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-700 dark:text-zinc-200 hover:bg-iosPurple/15 hover:text-iosPurple'
            }">
            ${hasAnnotation ? 'View Notes' : 'Write Notes'}
          </button>
        </div>

        <input type="text" data-role="note-input" data-id="${App.escapeHTML(stu.id)}" data-date="${App.escapeHTML(lessonDateISO)}"
          value="${App.escapeHTML(note)}" placeholder="Quick text tag (e.g., Grade 5 scales, homework)..."
          class="w-full px-3 py-2 rounded-xl bg-slate-100/80 dark:bg-iosDarkElevated/70 text-xs placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-iosBlue" />
      </article>
    `;
  }

  function handleReplaceButtonClick(stuId, dateISO) {
    const linkedReps = App.getStudentReplacements(stuId).filter((r) => (r.missedDate || '') === dateISO);
    if (linkedReps.length > 0) {
      const stu = state.students.find((s) => s.id === stuId);
      const stuName = stu ? stu.name : 'this student';
      const datesText = linkedReps.map((r) => App.formatDateWithDay(r.date)).join(', ');
      App.openConfirm(
        'Remove Replacement Lesson?',
        `A replacement lesson is scheduled for ${stuName} on ${datesText}. Unselecting Replace will delete ${linkedReps.length === 1 ? 'that replacement event' : 'those replacement events'}.`,
        () => {
          App.pushUndoSnapshot(`Remove replacement for ${stuName} (${App.formatDateDDMMYYYY(dateISO)})`);
          state.replacements[stuId] = App.getStudentReplacements(stuId).filter((r) => (r.missedDate || '') !== dateISO);
          App.scheduleSave(true);
          renderAll();
          App.showToast(`Removed replacement lesson${linkedReps.length > 1 ? 's' : ''}`);
        },
        'Delete Replacement'
      );
      return;
    }
    App.openReplacementModal(stuId, dateISO);
  }

  function bindStudentCardEvents(container) {
    container.querySelectorAll('button[data-action]').forEach((btn) => {
      if (btn.dataset.bound === '1') return;
      btn.dataset.bound = '1';
      btn.addEventListener('click', () => {
        const action = btn.getAttribute('data-action');
        const stuId = btn.getAttribute('data-id');
        const dateISO = btn.getAttribute('data-date') || state.selectedDate;
        if (action === 'present') App.setRecordStatus(stuId, dateISO, 'present');
        else if (action === 'absent') App.setRecordStatus(stuId, dateISO, 'absent');
        else if (action === 'replace') handleReplaceButtonClick(stuId, dateISO);
        else if (action === 'edit') App.openStudentModal(stuId, dateISO);
        else if (action === 'annotate') App.openAnnotationModal('lesson', stuId, dateISO, null);
      });
    });

    container.querySelectorAll('input[data-role="note-input"]').forEach((input) => {
      if (input.dataset.bound === '1') return;
      input.dataset.bound = '1';
      input.addEventListener('input', (e) => {
        const stuId = e.target.getAttribute('data-id');
        const dateISO = e.target.getAttribute('data-date') || state.selectedDate;
        App.setRecordNote(stuId, dateISO, e.target.value);
      });
    });
  }

  function renderStudentList() {
    const container = document.getElementById('studentListContainer');
    const filtered = App.getFilteredStudents();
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
      : [App.getActiveMonthYearMonth()];

    const monthBlocksHtml = [];

    monthsToRender.forEach((ym) => {
      const [yNum, mNum] = ym.split('-').map(Number);
      const lastDay = new Date(yNum, mNum, 0).getDate();
      const monthStartISO = `${ym}-01`;
      const monthEndISO = `${ym}-${String(lastDay).padStart(2, '0')}`;

      const monthOccurrences = [];
      filtered.forEach((stu) => {
        const studentReps = App.getStudentReplacements(stu.id);
        App.getOccurrencesInRange(stu, monthStartISO, monthEndISO).forEach((occ) => {
          const isOccReplaced = studentReps.some((r) => (r.missedDate || '') === occ.date);
          if (state.rosterStatusFilter === 'unmarked' && (isOccReplaced || App.getRecord(stu.id, occ.date).status !== 'unmarked')) {
            return;
          }
          if (state.rosterStatusFilter === 'short') {
            const ds = App.getStudentMonthlyDurationStats(stu, ym);
            if (!ds.hasTarget || ds.remainingMins <= 0) return;
          }
          monthOccurrences.push({
            student: stu,
            date: occ.date,
            occ
          });
        });

        App.getStudentReplacements(stu.id).forEach((rep) => {
          if (!rep.date || rep.date < monthStartISO || rep.date > monthEndISO) return;
          if (state.rosterStatusFilter === 'unmarked' && App.getRecord(stu.id, rep.date).status !== 'unmarked') {
            return;
          }
          if (state.rosterStatusFilter === 'short') {
            const ds = App.getStudentMonthlyDurationStats(stu, ym);
            if (!ds.hasTarget || ds.remainingMins <= 0) return;
          }
          monthOccurrences.push({
            student: stu,
            date: rep.date,
            occ: {
              date: rep.date,
              originalDate: rep.missedDate || rep.date,
              time: rep.time || stu.lessonTime || '16:00',
              endTime: rep.endTime || '',
              duration: rep.duration || stu.lessonDuration || '45m',
              isException: false,
              isMonthlyDate: false,
              isReplacement: true,
              replacementId: rep.id,
              missedDate: rep.missedDate || ''
            }
          });
        });
      });

      if (monthOccurrences.length === 0 && !state.rosterAllMonths) {
        return;
      }

      const weekNums = App.getMonthWeeksList(ym);
      const weekSectionsHtml = [];

      weekNums.forEach((weekNum) => {
        const weekOccs = monthOccurrences.filter((item) => App.getWeekOfMonthIndex(item.date) === weekNum);
        if (weekOccs.length === 0) return;

        const dayBuckets = {};
        WEEKDAY_ORDER.forEach((d) => {
          dayBuckets[d] = [];
        });

        weekOccs.forEach((item) => {
          const shortDay = App.getShortWeekday(item.date);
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
                  <span class="text-xs font-extrabold uppercase tracking-wider text-iosBlue dark:text-blue-400">${App.escapeHTML(App.getFullDayName(shortDay))}</span>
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
                  ${App.escapeHTML(App.getWeekDateRangeLabel(ym, weekNum))}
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
              <h2 class="text-base font-extrabold text-slate-900 dark:text-white">${App.escapeHTML(App.formatMonthReadable(ym))}</h2>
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
      const activeYM = App.getActiveMonthYearMonth();
      const emptyMsg = state.rosterStatusFilter === 'unmarked'
        ? `No unmarked lessons in ${App.escapeHTML(App.formatMonthReadable(activeYM))}`
        : state.rosterStatusFilter === 'short'
          ? `No students short on minutes in ${App.escapeHTML(App.formatMonthReadable(activeYM))}`
          : `No lessons scheduled in ${App.escapeHTML(App.formatMonthReadable(activeYM))}`;
      const emptySub = state.rosterStatusFilter === 'unmarked'
        ? 'All lessons in this period have been marked Present or Absent.'
        : state.rosterStatusFilter === 'short'
          ? 'Every student with a minute target has met their quota for this period.'
          : `Slide the Month bar above to another month or tap "All Months" for ${yr}.`;
      container.innerHTML = `
        <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/70 dark:border-zinc-800 space-y-2">
          <div class="text-base font-bold">${emptyMsg}</div>
          <p class="text-xs text-slate-500 dark:text-zinc-400">${emptySub}</p>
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
        App.getOccurrencesInRange(stu, `${yr}-01-01`, `${yr}-12-31`).forEach((occ) => {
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
        App.getStudentReplacements(stu.id).forEach((rep) => {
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
        (sum, e) => sum + App.computeDurationMinutesFromRange(e.time, e.endTime, e.duration),
        0
      );

      container.innerHTML = `
        <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <h2 class="text-base font-bold">All Scheduled Lessons (${yr})</h2>
              <span class="px-2.5 py-0.5 rounded-full bg-iosBlue/15 text-iosBlue dark:text-blue-400 text-xs font-bold">
                ${allEntries.length} ${allEntries.length === 1 ? 'Slot' : 'Slots'} • ${App.formatMinutesSpan(totalMinsAll)}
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
                  const rec = App.getRecord(stu.id, entry.date);
                  const rangeLabel = App.formatLessonTimeRange(entry.time, entry.endTime, entry.duration);
                  const durLabel = App.formatComputedDurationLabel(entry.time, entry.endTime, entry.duration);
                  const overlaps = App.getCardOverlapDescriptions(stu.id, entry.date, entry.time, entry.endTime, entry.duration);
                  const statusBadge =
                    rec.status === 'present'
                      ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosGreen/15 text-emerald-700 dark:text-iosGreen">Present</span>`
                      : rec.status === 'absent'
                        ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosRed/15 text-iosRed">Absent</span>`
                        : `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-iosDarkElevated text-slate-500 dark:text-zinc-400">Unmarked</span>`;

                  return `
                    <div data-ui-id="student-card" data-ui-role="card" class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border ${overlaps.length > 0 ? 'border-iosOrange/70' : 'border-slate-200/80 dark:border-zinc-800'} flex items-center justify-between gap-3">
                      <div class="space-y-0.5 min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap">
                          <span class="text-xs font-extrabold text-iosBlue dark:text-blue-400">${App.escapeHTML(App.formatDateWithDay(entry.date))}</span>
                          <span class="text-xs font-bold text-slate-700 dark:text-zinc-200">${App.escapeHTML(rangeLabel || 'Time TBD')}</span>
                          ${durLabel ? `<span class="text-[11px] text-slate-400">(${App.escapeHTML(durLabel)})</span>` : ''}
                          ${overlaps.length > 0 ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-iosOrange/20 text-iosOrange border border-iosOrange/40">⚠️ Overlap</span>` : ''}
                          ${entry.isReplacement ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosOrange/15 text-iosOrange">Replacement</span>` : ''}
                          ${entry.isException ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosOrange/15 text-iosOrange">Modified</span>` : ''}
                          ${statusBadge}
                        </div>
                        <div class="text-sm font-bold text-slate-900 dark:text-white truncate">${App.escapeHTML(stu.name)}</div>
                        <div class="text-xs text-slate-500 dark:text-zinc-400 truncate">${App.escapeHTML(stu.subject || 'Lesson')}${stu.grade ? ` • ${App.escapeHTML(stu.grade)}` : ''}${overlaps.length > 0 ? ` • Overlaps ${App.escapeHTML(overlaps.join(', '))}` : ''}</div>
                      </div>
                      <div class="flex items-center gap-1.5 shrink-0">
                        ${entry.isReplacement && entry.replacementId ? (() => {
                          const repObj = App.getStudentReplacements(stu.id).find((x) => x.id === entry.replacementId);
                          const isRepDone = repObj && repObj.status === 'completed';
                          return `<button type="button" data-sched-rep-toggle="${App.escapeHTML(stu.id)}" data-rep-id="${App.escapeHTML(entry.replacementId)}"
                            class="px-2.5 py-1.5 rounded-xl text-xs font-bold transition ${isRepDone ? 'bg-iosGreen text-white' : 'bg-iosOrange/15 text-iosOrange hover:bg-iosOrange/25'}">
                            ${isRepDone ? 'Completed' : 'Mark Done'}
                          </button>`;
                        })() : ''}
                        <button type="button" data-jump-date="${App.escapeHTML(entry.date)}"
                          class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-iosDarkElevated text-xs font-bold hover:bg-slate-200 dark:hover:bg-zinc-700 transition shrink-0">
                          View Day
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

      container.querySelectorAll('[data-sched-rep-toggle]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const stuId = btn.getAttribute('data-sched-rep-toggle');
          const repId = btn.getAttribute('data-rep-id');
          const target = App.getStudentReplacements(stuId).find((x) => x.id === repId);
          if (target) {
            target.status = target.status === 'completed' ? 'scheduled' : 'completed';
            App.scheduleSave(true);
            renderAll();
            App.showToast(target.status === 'completed' ? 'Replacement marked completed' : 'Replacement reopened');
          }
        });
      });

      container.querySelectorAll('[data-jump-date]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const d = btn.getAttribute('data-jump-date');
          if (!d) return;
          state.selectedDate = d;
          state.rosterMonth = App.getYearMonth(d);
          state.rosterAllMonths = false;
          state.scheduleScope = 'day';
          syncMonthSlidersUI();
          renderAll();
        });
      });
      return;
    }

    const slots = App.getStudentsForDate(state.selectedDate);
    const totalMinutes = slots.reduce(
      (sum, s) => sum + App.computeDurationMinutesFromRange(s.time, s.endTime, s.duration),
      0
    );

    container.innerHTML = `
      <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div class="flex items-center gap-2 flex-wrap">
            <h2 class="text-base font-bold">Timetable for ${App.escapeHTML(App.formatDateWithDay(state.selectedDate))}</h2>
            <span class="px-2.5 py-0.5 rounded-full bg-iosBlue/15 text-iosBlue dark:text-blue-400 text-xs font-bold">
              ${slots.length} ${slots.length === 1 ? 'Slot' : 'Slots'} • ${App.formatMinutesSpan(totalMinutes)}
            </span>
          </div>
          <p class="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">Tap "+ Lesson" to schedule on ${App.escapeHTML(App.formatDateWithDay(state.selectedDate))} or edit any slot</p>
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
              <div class="text-sm font-bold">No lessons scheduled on ${App.escapeHTML(App.formatDateWithDay(state.selectedDate))}</div>
              <p class="text-xs text-slate-500 dark:text-zinc-400">Select another date on the calendar above or tap "+ Lesson" to add one for this date.</p>
            </div>`
          : `<div class="space-y-2.5">
              ${slots.map((slot) => {
                const stu = slot.student;
                const rec = App.getRecord(stu.id, slot.date);
                const status = rec.status;
                const hasAnnotation = Boolean(rec.annotation);
                const activeYM = App.getYearMonth(slot.date);
                const payInfo = App.getPaymentInfo(stu.id, activeYM);
                const monthlyFeeVal = App.getEffectiveMonthlyFee(stu);
                const startFormatted = App.formatDotTime12h(slot.time);
                const rangeLabel = App.formatLessonTimeRange(slot.time, slot.endTime, slot.duration);
                const durLabel = App.formatComputedDurationLabel(slot.time, slot.endTime, slot.duration);
                const overlaps = App.getCardOverlapDescriptions(stu.id, slot.date, slot.time, slot.endTime, slot.duration);
                const slotLinkedReps = !slot.isReplacement
                  ? App.getStudentReplacements(stu.id).filter((r) => (r.missedDate || '') === slot.date)
                  : [];
                const isSlotReplaced = slotLinkedReps.length > 0;

                return `
                  <div data-ui-id="student-card" data-ui-role="card" class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border ${(overlaps.length > 0 || isSlotReplaced) ? 'border-iosOrange/70' : 'border-slate-200/80 dark:border-zinc-800'} flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div class="flex items-start gap-3 min-w-0">
                      <div class="w-20 shrink-0 text-right pt-0.5">
                        <div class="text-sm font-extrabold text-iosBlue dark:text-blue-400">${App.escapeHTML(startFormatted || 'Time TBD')}</div>
                        ${slot.endTime ? `<div class="text-[11px] font-semibold text-slate-400">${App.escapeHTML(App.formatDotTime12h(slot.endTime))}</div>` : ''}
                      </div>
                      <div class="space-y-1 min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap">
                          ${rangeLabel ? `<span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-iosDarkElevated text-[11px] font-bold text-slate-700 dark:text-zinc-200">${App.escapeHTML(rangeLabel)}${durLabel ? ` (${App.escapeHTML(durLabel)})` : ''}</span>` : ''}
                          ${overlaps.length > 0 ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-iosOrange/20 text-iosOrange border border-iosOrange/40">⚠️ Overlap</span>` : ''}
                          ${slot.isReplacement ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosOrange/15 text-iosOrange">Replacement</span>` : ''}
                          ${slot.isException ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-iosOrange/15 text-iosOrange">Modified Event</span>` : ''}
                          ${monthlyFeeVal > 0 ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${payInfo.paid ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen' : 'bg-iosPurple/15 text-iosPurple'}">${payInfo.paid ? 'Paid' : 'Unpaid'}</span>` : ''}
                          <span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${
                            isSlotReplaced
                              ? 'bg-iosOrange/15 text-iosOrange'
                              : status === 'present'
                                ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen'
                                : status === 'absent'
                                  ? 'bg-iosRed/15 text-iosRed'
                                  : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-500 dark:text-zinc-400'
                          }">${isSlotReplaced ? 'Replaced' : (status === 'present' ? 'Present' : status === 'absent' ? 'Absent' : 'Unmarked')}</span>
                        </div>
                        <div class="text-base font-bold text-slate-900 dark:text-white truncate">${App.escapeHTML(stu.name)}</div>
                        <div class="text-xs text-slate-500 dark:text-zinc-400">${App.escapeHTML(stu.subject || 'Lesson')}${stu.grade ? ` • ${App.escapeHTML(stu.grade)}` : ''}${overlaps.length > 0 ? ` • Overlaps ${App.escapeHTML(overlaps.join(', '))}` : ''}</div>
                        ${renderDurationPillsHTML(stu, activeYM)}
                      </div>
                    </div>

                    <div class="flex items-center gap-1.5 self-end sm:self-center shrink-0 flex-wrap">
                      ${slot.isReplacement && slot.replacementId ? (() => {
                        const repObj = App.getStudentReplacements(stu.id).find((x) => x.id === slot.replacementId);
                        const isRepDone = repObj && repObj.status === 'completed';
                        return `<button type="button" data-sched-rep-toggle="${App.escapeHTML(stu.id)}" data-rep-id="${App.escapeHTML(slot.replacementId)}"
                          class="px-3 py-1.5 rounded-xl text-xs font-bold transition ${isRepDone ? 'bg-iosGreen text-white' : 'bg-iosOrange text-white hover:opacity-90'}">
                          ${isRepDone ? 'Completed' : 'Mark Completed'}
                        </button>`;
                      })() : ''}
                      <button type="button" data-sched-status="present" data-id="${App.escapeHTML(stu.id)}" data-date="${App.escapeHTML(slot.date)}"
                        class="px-3 py-1.5 rounded-xl text-xs font-bold transition ${status === 'present' ? 'bg-iosGreen text-white' : 'bg-slate-100 dark:bg-iosDarkElevated'}">
                        Present
                      </button>
                      <button type="button" data-sched-status="absent" data-id="${App.escapeHTML(stu.id)}" data-date="${App.escapeHTML(slot.date)}"
                        class="px-3 py-1.5 rounded-xl text-xs font-bold transition ${status === 'absent' ? 'bg-iosRed text-white' : 'bg-slate-100 dark:bg-iosDarkElevated'}">
                        Absent
                      </button>
                      <button type="button" data-sched-replace="1" data-id="${App.escapeHTML(stu.id)}" data-date="${App.escapeHTML(slot.date)}"
                        class="px-3 py-1.5 rounded-xl text-xs font-bold transition ${isSlotReplaced ? 'bg-iosOrange text-white shadow-2xs' : 'bg-iosOrange/15 text-iosOrange hover:bg-iosOrange/25'}">
                        ${isSlotReplaced ? 'Replaced' : 'Replace'}
                      </button>
                      <button type="button" data-sched-annotate="1" data-id="${App.escapeHTML(stu.id)}" data-date="${App.escapeHTML(slot.date)}"
                        class="px-3 py-1.5 rounded-xl text-xs font-bold transition ${hasAnnotation ? 'bg-iosPurple text-white' : 'bg-slate-100 dark:bg-iosDarkElevated'}">
                        ${hasAnnotation ? 'View Notes' : 'Write Notes'}
                      </button>
                      <button type="button" data-sched-edit="1" data-id="${App.escapeHTML(stu.id)}" data-date="${App.escapeHTML(slot.date)}"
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

    container.querySelectorAll('[data-sched-rep-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stuId = btn.getAttribute('data-sched-rep-toggle');
        const repId = btn.getAttribute('data-rep-id');
        const target = App.getStudentReplacements(stuId).find((x) => x.id === repId);
        if (target) {
          target.status = target.status === 'completed' ? 'scheduled' : 'completed';
          App.scheduleSave(true);
          renderAll();
          App.showToast(target.status === 'completed' ? 'Replacement marked completed' : 'Replacement reopened');
        }
      });
    });

    container.querySelectorAll('[data-sched-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        App.setRecordStatus(btn.getAttribute('data-id'), btn.getAttribute('data-date'), btn.getAttribute('data-sched-status'));
      });
    });

    container.querySelectorAll('[data-sched-replace]').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleReplaceButtonClick(btn.getAttribute('data-id'), btn.getAttribute('data-date'));
      });
    });

    container.querySelectorAll('[data-sched-annotate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        App.openAnnotationModal('lesson', btn.getAttribute('data-id'), btn.getAttribute('data-date'), null);
      });
    });

    container.querySelectorAll('[data-sched-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        App.openStudentModal(btn.getAttribute('data-id'), btn.getAttribute('data-date'));
      });
    });
  }

  // =========================================================================
  // Rendering: Fees Tab (with Unpaid Filter Pill + Copy Monthly Summary for Parents)
  // =========================================================================
  function renderPaymentView() {
    const container = document.getElementById('paymentViewContainer');
    const activeYM = App.getActiveMonthYearMonth();
    const monthTitle = App.formatMonthReadable(activeYM);

    let totalExpected = 0;
    let totalPaid = 0;
    let totalUnpaid = 0;
    let paidStudentsCount = 0;

    state.students.forEach((stu) => {
      const fee = App.getEffectiveMonthlyFee(stu);
      const info = App.getPaymentInfo(stu.id, activeYM);
      totalExpected += fee;
      if (info.paid) {
        totalPaid += fee;
        paidStudentsCount++;
      } else {
        totalUnpaid += fee;
      }
    });

    const durStatsMap = new Map();
    state.students.forEach((stu) => {
      durStatsMap.set(stu.id, App.getStudentMonthlyDurationStats(stu, activeYM));
    });
    const unpaidStudentsCount = Math.max(0, state.students.length - paidStudentsCount);
    const shortStudentsCount = state.students.filter((stu) => {
      const ds = durStatsMap.get(stu.id);
      return ds && ds.hasTarget && ds.remainingMins > 0;
    }).length;
    const activeFeesFilter = state.feesStatusFilter || 'ALL';
    const isUnpaidOnly = activeFeesFilter === 'unpaid';
    const isShortOnly = activeFeesFilter === 'short';
    const displayedStudents = isUnpaidOnly
      ? state.students.filter((stu) => !App.getPaymentInfo(stu.id, activeYM).paid)
      : isShortOnly
        ? state.students.filter((stu) => {
            const ds = durStatsMap.get(stu.id);
            return ds && ds.hasTarget && ds.remainingMins > 0;
          })
        : state.students;

    const instrumentNames = Array.from(new Set([
      ...state.gradeFees.map((g) => (g.instrument || '').trim()).filter(Boolean),
      ...state.students.map((stu) => (stu.subject || '').trim()).filter(Boolean)
    ])).sort((a, b) => a.localeCompare(b));

    const activeInstFilter = state.feesInstrumentFilter || 'ALL';
    const hasUnassignedGrades = state.gradeFees.some((g) => !(g.instrument || '').trim());

    const filteredGradeFees = activeInstFilter === 'ALL'
      ? state.gradeFees
      : activeInstFilter === '__NONE__'
        ? state.gradeFees.filter((g) => !(g.instrument || '').trim())
        : state.gradeFees.filter((g) => (g.instrument || '').trim().toLowerCase() === activeInstFilter.toLowerCase());

    const instFilterPillsHtml = `
      <div class="flex flex-wrap items-center gap-1.5">
        <button type="button" data-grade-inst-filter="ALL"
          class="px-2.5 py-1 rounded-full text-[11px] font-bold transition ${activeInstFilter === 'ALL' ? 'bg-iosBlue text-white' : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300'}">
          All (${state.gradeFees.length})
        </button>
        ${instrumentNames.map((inst) => {
          const count = state.gradeFees.filter((g) => (g.instrument || '').trim().toLowerCase() === inst.toLowerCase()).length;
          const isActive = activeInstFilter.toLowerCase() === inst.toLowerCase();
          return `
            <button type="button" data-grade-inst-filter="${App.escapeHTML(inst)}"
              class="px-2.5 py-1 rounded-full text-[11px] font-bold transition ${isActive ? 'bg-iosBlue text-white' : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300'}">
              ${App.escapeHTML(inst)} (${count})
            </button>
          `;
        }).join('')}
        ${hasUnassignedGrades ? `
          <button type="button" data-grade-inst-filter="__NONE__"
            class="px-2.5 py-1 rounded-full text-[11px] font-bold transition ${activeInstFilter === '__NONE__' ? 'bg-iosBlue text-white' : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300'}">
            General (${state.gradeFees.filter((g) => !(g.instrument || '').trim()).length})
          </button>
        ` : ''}
      </div>
    `;

    const gradeRowsHtml = state.gradeFees.length === 0
      ? `<p class="text-xs text-slate-500 dark:text-zinc-400">No grades added yet. Tap "+ Add Grade" to set instrument, grade name, monthly RM fee, and required monthly minutes.</p>`
      : filteredGradeFees.length === 0
        ? `<p class="text-xs text-slate-500 dark:text-zinc-400">No grades for ${App.escapeHTML(activeInstFilter)} yet. Tap "+ Add Grade" to add one.</p>`
        : filteredGradeFees.map((g) => `
          <div class="p-2.5 rounded-2xl bg-slate-50 dark:bg-iosDarkElevated/70 border border-slate-200/70 dark:border-zinc-700/70 space-y-2">
            <div class="grid grid-cols-2 gap-2">
              <div class="min-w-0">
                <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">Instrument</label>
                <input type="text" data-grade-id="${App.escapeHTML(g.id)}" data-grade-field="instrument"
                  value="${App.escapeHTML(g.instrument || '')}" placeholder="e.g., Piano"
                  class="w-full min-w-0 px-3 py-2 rounded-xl bg-white dark:bg-iosDarkCard text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-iosBlue" />
              </div>
              <div class="min-w-0">
                <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">Grade</label>
                <input type="text" data-grade-id="${App.escapeHTML(g.id)}" data-grade-field="name"
                  value="${App.escapeHTML(g.name)}" placeholder="e.g., Grade 5"
                  class="w-full min-w-0 px-3 py-2 rounded-xl bg-white dark:bg-iosDarkCard text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-iosBlue" />
              </div>
            </div>
            <div class="grid grid-cols-2 sm:grid-cols-12 gap-2 items-end">
              <div class="col-span-1 sm:col-span-4 min-w-0">
                <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">Fee (RM / mo)</label>
                <div class="relative">
                  <span class="text-[11px] font-bold text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2">RM</span>
                  <input type="number" min="0" step="0.5" data-grade-id="${App.escapeHTML(g.id)}" data-grade-field="amount"
                    value="${g.amount > 0 ? App.escapeHTML(String(g.amount)) : ''}" placeholder="0"
                    class="w-full pl-8 pr-2.5 py-2 rounded-xl bg-white dark:bg-iosDarkCard text-xs font-bold focus:outline-none focus:ring-2 focus:ring-iosBlue" />
                </div>
              </div>
              <div class="col-span-1 sm:col-span-3 min-w-0">
                <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">Time / Lesson</label>
                <div class="relative">
                  <input type="number" min="0" step="5" data-grade-id="${App.escapeHTML(g.id)}" data-grade-field="lessonMinutes"
                    value="${g.lessonMinutes > 0 ? App.escapeHTML(String(g.lessonMinutes)) : ''}" placeholder="0"
                    title="Default duration per lesson in minutes"
                    class="w-full pl-2.5 pr-9 py-2 rounded-xl bg-white dark:bg-iosDarkCard text-xs font-bold focus:outline-none focus:ring-2 focus:ring-iosBlue" />
                  <span class="text-[10px] font-bold text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none">min</span>
                </div>
              </div>
              <div class="col-span-1 sm:col-span-3 min-w-0">
                <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">Req / Month</label>
                <div class="relative">
                  <input type="number" min="0" step="5" data-grade-id="${App.escapeHTML(g.id)}" data-grade-field="requiredMinutes"
                    value="${g.requiredMinutes > 0 ? App.escapeHTML(String(g.requiredMinutes)) : ''}" placeholder="0"
                    title="Required minutes per month"
                    class="w-full pl-2.5 pr-9 py-2 rounded-xl bg-white dark:bg-iosDarkCard text-xs font-bold focus:outline-none focus:ring-2 focus:ring-iosBlue" />
                  <span class="text-[10px] font-bold text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none">min</span>
                </div>
              </div>
              <button type="button" data-delete-grade="${App.escapeHTML(g.id)}"
                class="col-span-1 sm:col-span-2 py-2 rounded-xl bg-iosRed/12 text-iosRed text-xs font-bold hover:bg-iosRed/20 transition">
                Del
              </button>
            </div>
          </div>
        `).join('');

    const studentRowsHtml = state.students.length === 0
      ? `<div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/80 dark:border-zinc-800">
          <div class="text-sm font-bold">No students to track fees for</div>
        </div>`
      : displayedStudents.length === 0
        ? `<div class="bg-white dark:bg-iosDarkCard rounded-3xl p-8 text-center border border-slate-200/80 dark:border-zinc-800 space-y-1">
            <div class="text-sm font-bold">${isShortOnly ? `No students short on minutes for ${App.escapeHTML(monthTitle)}` : `All students are paid for ${App.escapeHTML(monthTitle)}`}</div>
            <p class="text-xs text-slate-500 dark:text-zinc-400">Switch back to "All Students" to view everyone.</p>
          </div>`
        : displayedStudents.map((stu) => {
            const fee = App.getEffectiveMonthlyFee(stu);
            const info = App.getPaymentInfo(stu.id, activeYM);
            const durStats = durStatsMap.get(stu.id) || App.getStudentMonthlyDurationStats(stu, activeYM);
            const gradeAutoHint = (!stu.monthlyFee || Number(stu.monthlyFee) <= 0) && App.getGradeFeeEntry(stu.grade, stu.subject)
              ? ` <span class="text-[11px] text-slate-400">(Grade rate)</span>`
              : '';
            const feeDurHtml = durStats.hasTarget ? `<div class="pt-1">${renderDurationPillsHTML(stu, activeYM, durStats)}</div>` : '';

            return `
              <div data-ui-id="student-card" data-ui-role="card" class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border ${info.paid ? 'border-iosGreen/45' : 'border-slate-200/80 dark:border-zinc-800'} space-y-3">
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div class="space-y-0.5 min-w-0">
                    <div class="flex items-center gap-2 flex-wrap">
                      <span class="text-base font-bold text-slate-900 dark:text-white">${App.escapeHTML(stu.name)}</span>
                      <span class="px-2 py-0.5 rounded-lg bg-iosBlue/12 text-iosBlue dark:text-blue-400 text-xs font-semibold">${App.escapeHTML(stu.subject || 'Lesson')}</span>
                      ${stu.grade ? `<span class="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-iosDarkElevated text-xs font-bold">${App.escapeHTML(stu.grade)}</span>` : ''}
                      <span class="px-2 py-0.5 rounded-lg bg-iosPurple/15 text-iosPurple text-xs font-extrabold">${App.escapeHTML(App.formatRM(fee))}/mo</span>${gradeAutoHint}
                      ${Number(stu.lessonFee) > 0 ? `<span class="px-2 py-0.5 rounded-lg bg-iosOrange/15 text-iosOrange text-xs font-bold">${App.escapeHTML(App.formatRM(Number(stu.lessonFee)))}/lesson</span>` : ''}
                    </div>
                    <div class="text-xs ${info.paid ? 'text-emerald-600 dark:text-iosGreen font-semibold' : 'text-slate-500 dark:text-zinc-400'}">
                      ${info.paid ? `Paid for ${App.escapeHTML(monthTitle)}${info.paidDate ? ` on ${App.escapeHTML(App.formatDateWithDay(info.paidDate))}` : ''}` : `Not yet paid for ${App.escapeHTML(monthTitle)}`}
                    </div>
                    ${feeDurHtml}
                  </div>

                  <div class="flex items-center gap-2 flex-wrap sm:justify-end">
                    <button type="button" data-fees-edit-student="${App.escapeHTML(stu.id)}"
                      title="Edit Student Grade, Fee & Details"
                      class="p-2 rounded-xl text-slate-400 hover:text-iosBlue hover:bg-slate-100 dark:hover:bg-iosDarkElevated transition">
                      <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                      </svg>
                    </button>
                    <button type="button" data-pay-toggle="${App.escapeHTML(stu.id)}"
                      class="px-3.5 py-2 rounded-xl text-xs font-bold transition active:scale-95 ${
                        info.paid
                          ? 'bg-iosGreen text-white'
                          : 'bg-iosRed/15 text-iosRed hover:bg-iosRed/25'
                      }">
                      ${info.paid ? 'Paid' : 'Mark Paid'}
                    </button>

                    <label class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-iosDarkElevated text-xs font-semibold">
                      <span class="text-slate-500 dark:text-zinc-400">Paid Date:</span>
                      <input type="date" data-pay-date="${App.escapeHTML(stu.id)}" value="${App.escapeHTML(info.paidDate)}"
                        class="bg-transparent text-xs font-bold focus:outline-none" />
                    </label>
                  </div>
                </div>

                <div class="pt-2 border-t border-slate-200/60 dark:border-zinc-800/80 flex flex-wrap items-center justify-end gap-2">
                  <button type="button" data-fees-replace-student="${App.escapeHTML(stu.id)}"
                    class="px-3 py-1.5 rounded-xl bg-iosOrange/15 text-iosOrange text-xs font-bold hover:bg-iosOrange/25 transition">
                    Replace / Add Makeup
                  </button>
                  <button type="button" data-copy-parent-summary="${App.escapeHTML(stu.id)}"
                    class="px-3 py-1.5 rounded-xl bg-iosBlue/12 text-iosBlue dark:text-blue-400 text-xs font-bold hover:bg-iosBlue/20 transition">
                    Copy Monthly Lesson Summary for Parents
                  </button>
                </div>
              </div>
            `;
          }).join('');

    const isGradeCardHidden = localStorage.getItem('fortissimo_hide_grade_fees') === '1';

    container.innerHTML = `
      <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="min-w-0">
            <h2 class="text-sm font-bold">Grade Fee Amounts (${state.gradeFees.length})</h2>
            ${isGradeCardHidden ? '' : `<p class="text-xs text-slate-500 dark:text-zinc-400">Set grade names, monthly RM fees, and required monthly minutes (0 = no target)</p>`}
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" id="toggleGradeFeesCardBtn"
              class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300 text-xs font-bold hover:bg-slate-200 dark:hover:bg-zinc-700 transition">
              ${isGradeCardHidden ? 'Show' : 'Hide'}
            </button>
            ${isGradeCardHidden ? '' : `<button type="button" id="addGradeFeeBtn"
              class="px-3 py-1.5 rounded-xl bg-iosBlue text-white text-xs font-bold hover:bg-blue-600 transition">
              + Add Grade
            </button>`}
          </div>
        </div>
        ${isGradeCardHidden ? '' : `${instFilterPillsHtml}
        <div id="gradeFeeRowsList" class="space-y-2">
          ${gradeRowsHtml}
        </div>`}
      </div>

      <div class="bg-white dark:bg-iosDarkCard rounded-3xl p-4 border border-slate-200/80 dark:border-zinc-800 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 class="text-base font-bold">${App.escapeHTML(monthTitle)} Fee Payments</h2>
            <p class="text-xs text-slate-500 dark:text-zinc-400">Filtered by month slider • Toggle Paid / Unpaid and record payment date</p>
          </div>
          <button type="button" id="exportMonthFeesCsvBtn"
            class="px-3 py-1.5 rounded-xl bg-iosGreen text-white text-xs font-bold hover:opacity-95 transition">
            Export ${App.escapeHTML(monthTitle)} CSV
          </button>
        </div>

        <div class="grid grid-cols-3 gap-2">
          <div class="p-3 rounded-2xl bg-iosGreen/10 border border-iosGreen/25 text-center">
            <div class="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-iosGreen">Paid</div>
            <div class="text-xs sm:text-sm font-extrabold text-emerald-700 dark:text-iosGreen mt-0.5">${paidStudentsCount}/${state.students.length} • ${App.escapeHTML(App.formatRM(totalPaid))}</div>
          </div>
          <div class="p-3 rounded-2xl bg-iosRed/10 border border-iosRed/25 text-center">
            <div class="text-[10px] font-bold uppercase tracking-wider text-iosRed">Unpaid</div>
            <div class="text-xs sm:text-sm font-extrabold text-iosRed mt-0.5">${unpaidStudentsCount} • ${App.escapeHTML(App.formatRM(totalUnpaid))}</div>
          </div>
          <div class="p-3 rounded-2xl bg-slate-100 dark:bg-iosDarkElevated text-center">
            <div class="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400">Expected</div>
            <div class="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white mt-0.5">${App.escapeHTML(App.formatRM(totalExpected))}</div>
          </div>
        </div>

        <div class="flex items-center gap-1.5 flex-wrap pt-0.5">
          <button type="button" data-fees-filter="ALL"
            class="px-3 py-1 rounded-full text-xs font-bold transition ${activeFeesFilter === 'ALL' ? 'bg-iosBlue text-white' : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300'}">
            All Students
          </button>
          <button type="button" data-fees-filter="unpaid"
            class="px-3 py-1 rounded-full text-xs font-bold transition ${isUnpaidOnly ? 'bg-iosBlue text-white' : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300'}">
            Unpaid Only (${unpaidStudentsCount})
          </button>
          <button type="button" data-fees-filter="short"
            class="px-3 py-1 rounded-full text-xs font-bold transition ${isShortOnly ? 'bg-iosBlue text-white' : 'bg-slate-100 dark:bg-iosDarkElevated text-slate-600 dark:text-zinc-300'}">
            Short on Minutes (${shortStudentsCount})
          </button>
        </div>
      </div>

      <div class="space-y-2.5">
        ${studentRowsHtml}
      </div>
    `;

    document.getElementById('toggleGradeFeesCardBtn')?.addEventListener('click', () => {
      const nextHidden = localStorage.getItem('fortissimo_hide_grade_fees') !== '1';
      localStorage.setItem('fortissimo_hide_grade_fees', nextHidden ? '1' : '0');
      renderPaymentView();
    });

    document.getElementById('addGradeFeeBtn')?.addEventListener('click', () => {
      const presetInst = (state.feesInstrumentFilter && state.feesInstrumentFilter !== 'ALL' && state.feesInstrumentFilter !== '__NONE__')
        ? state.feesInstrumentFilter
        : '';
      state.gradeFees.push({ id: App.generateId(), instrument: presetInst, name: '', amount: 0, requiredMinutes: 0, lessonMinutes: 0 });
      App.scheduleSave();
      renderPaymentView();
    });

    container.querySelectorAll('[data-grade-inst-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.feesInstrumentFilter = btn.getAttribute('data-grade-inst-filter') || 'ALL';
        renderPaymentView();
      });
    });

    container.querySelectorAll('[data-grade-id]').forEach((input) => {
      input.addEventListener('focus', (e) => {
        const gId = e.target.getAttribute('data-grade-id');
        const entry = state.gradeFees.find((g) => g.id === gId);
        if (entry) e.target.dataset.prevName = entry.name || '';
      });
      input.addEventListener('input', (e) => {
        const gId = e.target.getAttribute('data-grade-id');
        const field = e.target.getAttribute('data-grade-field');
        const entry = state.gradeFees.find((g) => g.id === gId);
        if (!entry) return;
        if (field === 'instrument') {
          entry.instrument = e.target.value;
        } else if (field === 'name') {
          const prevName = (e.target.dataset.prevName || '').trim();
          const nextName = e.target.value;
          entry.name = nextName;
          if (prevName && nextName.trim() && prevName !== nextName.trim()) {
            const entryInst = (entry.instrument || '').trim().toLowerCase();
            state.students.forEach((stu) => {
              const stuInst = (stu.subject || '').trim().toLowerCase();
              if ((stu.grade || '').trim() === prevName && (!entryInst || stuInst === entryInst)) {
                stu.grade = nextName.trim();
              }
            });
            e.target.dataset.prevName = nextName.trim();
          }
        } else if (field === 'amount') {
          entry.amount = Math.max(0, parseFloat(e.target.value) || 0);
        } else if (field === 'requiredMinutes') {
          entry.requiredMinutes = Math.max(0, Math.round(parseFloat(e.target.value) || 0));
        } else if (field === 'lessonMinutes') {
          entry.lessonMinutes = Math.max(0, Math.round(parseFloat(e.target.value) || 0));
        }
        App.scheduleSave();
        updateStatsOnly();
      });
      input.addEventListener('change', () => {
        App.scheduleSave(true);
        renderPaymentView();
      });
    });

    container.querySelectorAll('[data-delete-grade]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gId = btn.getAttribute('data-delete-grade');
        state.gradeFees = state.gradeFees.filter((g) => g.id !== gId);
        App.scheduleSave();
        renderPaymentView();
        App.showToast('Grade fee removed');
      });
    });

    document.getElementById('exportMonthFeesCsvBtn')?.addEventListener('click', () => {
      App.exportMonthlyReportCSV(activeYM);
    });

    container.querySelectorAll('[data-fees-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.feesStatusFilter = btn.getAttribute('data-fees-filter') || 'ALL';
        renderPaymentView();
      });
    });

    container.querySelectorAll('[data-pay-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        App.togglePaymentStatus(btn.getAttribute('data-pay-toggle'), activeYM);
      });
    });

    container.querySelectorAll('[data-pay-date]').forEach((input) => {
      input.addEventListener('change', (e) => {
        App.setPaymentDate(e.target.getAttribute('data-pay-date'), activeYM, e.target.value);
      });
    });

    container.querySelectorAll('[data-fees-edit-student]').forEach((btn) => {
      btn.addEventListener('click', () => {
        App.openStudentModal(btn.getAttribute('data-fees-edit-student'), null);
      });
    });

    container.querySelectorAll('[data-fees-replace-student]').forEach((btn) => {
      btn.addEventListener('click', () => {
        App.openReplacementModal(btn.getAttribute('data-fees-replace-student'), null);
      });
    });

    container.querySelectorAll('[data-copy-parent-summary]').forEach((btn) => {
      btn.addEventListener('click', () => {
        App.copyParentMonthlySummary(btn.getAttribute('data-copy-parent-summary'), activeYM);
      });
    });
  }

  function renderAll() {
    App.invalidateOccurrenceCache();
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

  Object.assign(App, {
    getViewingYearMonths,
    setActiveMonth,
    shiftActiveMonth,
    syncMonthSlidersUI,
    renderHeaderAndFilters,
    renderScheduleCalendar,
    updateStatsOnly,
    renderReplacementQueue,
    renderStudentCard,
    bindStudentCardEvents,
    renderStudentList,
    renderScheduleView,
    renderPaymentView,
    renderAll
  });
})(window.App = window.App || {});
