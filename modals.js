(function (App) {
  'use strict';

  const {
    state,
    annotationSession
  } = App;

  // =========================================================================
  // Modals: Single-Event Edit Lesson, Add Student & Add Lesson (+ Overlaps)
  // =========================================================================
  function populateGradeSelect(selectedGrade) {
    const select = document.getElementById('studentGradeSelect');
    const gradeInput = document.getElementById('studentGradeInput');
    const entries = state.gradeFees.filter((g) => (g.name || '').trim());
    const options = entries.map((g) => (g.name || '').trim());

    select.innerHTML = `<option value="">-- Select Grade --</option>` +
      entries.map((g) => {
        const gName = (g.name || '').trim();
        const inst = (g.instrument || '').trim();
        const label = inst ? `${inst} — ${gName}` : gName;
        return `<option value="${App.escapeHTML(gName)}">${App.escapeHTML(label)}</option>`;
      }).join('');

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

    const safeYM = yearMonth || App.getActiveMonthYearMonth();

    if (titleEl) {
      titleEl.textContent = `Specific Lesson Dates & Times (${App.formatMonthReadable(safeYM).toUpperCase()})`;
    }

    const existing = Array.isArray(slotsArray) && slotsArray.length > 0
      ? slotsArray.map(App.normalizeMonthSlotItem)
      : [{ date: '', startTime: '', endTime: '', duration: '', time: '', countMonth: '' }];

    if (countEl) {
      countEl.textContent = String(existing.length);
    }

    container.innerHTML = existing.map((slot, idx) => `
      <div class="p-2.5 rounded-xl bg-white dark:bg-iosDarkCard border border-slate-200/80 dark:border-zinc-700 space-y-2" data-${attrPrefix}-slot-card>
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-extrabold text-iosBlue dark:text-blue-400">#${idx + 1}</span>
          <input type="date" data-${attrPrefix}-date value="${App.escapeHTML(slot.date || '')}"
            class="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-iosDarkElevated text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-iosBlue" />
          <button type="button" data-${attrPrefix}-remove-slot="${idx}" title="Delete this date"
            class="px-2 py-1 rounded-lg bg-iosRed/12 text-iosRed text-[11px] font-bold hover:bg-iosRed/20 transition shrink-0">
            Del
          </button>
        </div>
        <div class="grid grid-cols-2 gap-2">
          <div>
            <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">Start Time</label>
            <input type="time" data-${attrPrefix}-start value="${App.escapeHTML(slot.startTime || '')}"
              class="w-full px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-iosDarkElevated text-xs font-medium focus:outline-none focus:ring-2 focus:ring-iosBlue" />
          </div>
          <div>
            <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">End Time</label>
            <input type="time" data-${attrPrefix}-end value="${App.escapeHTML(slot.endTime || '')}"
              class="w-full px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-iosDarkElevated text-xs font-medium focus:outline-none focus:ring-2 focus:ring-iosBlue" />
          </div>
        </div>
        <div>
          <label class="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">Count Toward Month (Optional)</label>
          <input type="month" data-${attrPrefix}-count-month value="${App.escapeHTML(slot.countMonth || '')}"
            class="w-full px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-iosDarkElevated text-xs font-medium focus:outline-none focus:ring-2 focus:ring-iosBlue" />
        </div>
      </div>
    `).join('');

    container.querySelectorAll(`[data-${attrPrefix}-remove-slot]`).forEach((btn) => {
      btn.addEventListener('click', () => {
        const removeIdx = Number(btn.getAttribute(`data-${attrPrefix}-remove-slot`));
        const allCards = Array.from(container.querySelectorAll(`[data-${attrPrefix}-slot-card]`));
        const currentSlots = allCards.map((card) => ({
          date: (card.querySelector(`[data-${attrPrefix}-date]`)?.value || '').trim(),
          startTime: (card.querySelector(`[data-${attrPrefix}-start]`)?.value || '').trim(),
          endTime: (card.querySelector(`[data-${attrPrefix}-end]`)?.value || '').trim(),
          countMonth: (card.querySelector(`[data-${attrPrefix}-count-month]`)?.value || '').trim()
        }));
        currentSlots.splice(removeIdx, 1);
        buildSlotRowsHTML(containerId, countId, titleId, safeYM, currentSlots, attrPrefix);
        if (attrPrefix === 'monthly') refreshStudentModalOverlapWarning();
        else refreshAddLessonOverlapWarning();
      });
    });

    if (attrPrefix === 'addlesson') {
      container.querySelectorAll('[data-addlesson-start]').forEach((startInp) => {
        const autoShiftEnd = () => {
          const stuId = document.getElementById('addLessonStudentSelect')?.value;
          const stu = state.students.find((s) => s.id === stuId);
          const durMins = stu ? App.getGradeLessonMinutes(stu.grade, stu.subject) : 0;
          if (durMins > 0 && startInp.value) {
            const card = startInp.closest('[data-addlesson-slot-card]');
            const endInp = card ? card.querySelector('[data-addlesson-end]') : null;
            if (endInp) {
              endInp.value = App.computeEndTimeForMinutes(startInp.value, durMins);
            }
          }
        };
        startInp.addEventListener('input', autoShiftEnd);
        startInp.addEventListener('change', autoShiftEnd);
      });
    }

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
      const countMonthVal = (card.querySelector(`[data-${attrPrefix}-count-month]`)?.value || '').trim();
      if (dateVal || startVal || endVal) {
        const computedDur = (startVal && endVal)
          ? `${App.computeDurationMinutesFromRange(startVal, endVal, '45m')}m`
          : '';
        collected.push({
          date: dateVal,
          startTime: startVal,
          endTime: endVal,
          duration: computedDur,
          time: startVal,
          countMonth: countMonthVal
        });
      }
    });
    return collected;
  }

  function collectMonthlyDateSlotsFromUI() {
    return collectSlotRowsFromContainer('#monthlyLessonDateInputs', 'monthly');
  }

  function getEditLessonScope() {
    const scopeGroup = document.getElementById('editLessonScopeGroup');
    if (!scopeGroup || scopeGroup.classList.contains('hidden')) return 'single';
    const checked = document.querySelector('input[name="editLessonScope"]:checked');
    return checked ? checked.value : 'single';
  }

  function refreshStudentModalOverlapWarning() {
    const warnBox = document.getElementById('studentModalOverlapWarning');
    const detailsEl = document.getElementById('studentModalOverlapDetails');
    if (!warnBox || !detailsEl) return;

    const editId = document.getElementById('editStudentId').value;
    const instanceDateISO = document.getElementById('editInstanceDate').value;
    const seriesId = document.getElementById('editInstanceSeriesId')?.value || null;
    const isEditLesson = Boolean(editId && instanceDateISO);

    let messages = [];

    if (isEditLesson) {
      const rawDmy = document.getElementById('editLessonDateDisplayInput').value.trim();
      const pickerISO = document.getElementById('editLessonDatePicker').value;
      const targetDate = App.parseDDMMYYYYToISO(rawDmy) || pickerISO || instanceDateISO;
      const sTime = document.getElementById('editLessonStartTimeInput').value;
      const eTime = document.getElementById('editLessonEndTimeInput').value;
      const scope = getEditLessonScope();

      if (targetDate && sTime) {
        if (scope === 'following') {
          messages = App.findRecurringWeekdayOverlaps(
            App.getShortWeekday(targetDate),
            sTime,
            eTime,
            seriesId,
            targetDate
          );
        } else if (scope === 'all') {
          messages = App.findRecurringWeekdayOverlaps(
            App.getShortWeekday(targetDate),
            sTime,
            eTime,
            seriesId,
            null
          );
        } else {
          messages = App.findSameDayOverlaps(targetDate, sTime, eTime, editId);
        }
      }
    } else {
      const mode = document.getElementById('studentScheduleModeSelect').value;
      if (mode === 'monthly_dates') {
        const slots = collectMonthlyDateSlotsFromUI();
        slots.forEach((slot) => {
          if (slot.date && slot.startTime) {
            const hits = App.findSameDayOverlaps(slot.date, slot.startTime, slot.endTime, editId || null);
            hits.forEach((h) => messages.push(`${App.formatDateDDMMYYYY(slot.date)}: ${h}`));
          }
        });
      } else {
        const day = document.getElementById('studentDaySelect').value;
        const sTime = document.getElementById('studentTimeInput').value;
        const eTime = document.getElementById('studentEndTimeInput').value;
        if (day && sTime) {
          messages = App.findRecurringWeekdayOverlaps(day, sTime, eTime);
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
          const hits = App.findSameDayOverlaps(slot.date, slot.startTime, slot.endTime, null);
          hits.forEach((h) => messages.push(`${App.formatDateDDMMYYYY(slot.date)}: ${h}`));
        }
      });
    } else {
      const day = document.getElementById('addLessonDaySelect').value;
      const sTime = document.getElementById('addLessonStartTimeInput').value;
      const eTime = document.getElementById('addLessonEndTimeInput').value;
      if (day && sTime) {
        messages = App.findRecurringWeekdayOverlaps(day, sTime, eTime);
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

  function refreshReplacementModalOverlapWarning() {
    const warnBox = document.getElementById('replacementOverlapWarning');
    const detailsEl = document.getElementById('replacementOverlapDetails');
    if (!warnBox || !detailsEl) return;

    const date = document.getElementById('replacementDateInput').value;
    const time = document.getElementById('replacementTimeInput').value;
    const endTime = document.getElementById('replacementEndTimeInput').value;

    const messages = (date && time) ? App.findSameDayOverlaps(date, time, endTime, null) : [];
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

    const editId = document.getElementById('editStudentId').value;
    const instanceDateISO = document.getElementById('editInstanceDate').value;
    const stu = editId ? state.students.find((s) => s.id === editId) : null;
    const occ = (isEditLesson && stu) ? App.getOccurrenceOnDate(stu, instanceDateISO) : null;
    const isRecurringSeriesLesson = Boolean(isEditLesson && occ && !occ.isMonthlyDate && !occ.isException);

    const scopeGroup = document.getElementById('editLessonScopeGroup');
    if (scopeGroup) {
      scopeGroup.classList.toggle('hidden', !isRecurringSeriesLesson);
    }

    const scope = getEditLessonScope();
    const noticeEl = document.getElementById('singleEventEditNotice');
    noticeEl.classList.toggle('hidden', !isEditLesson);
    if (isEditLesson) {
      const dateText = App.formatDateWithDay(instanceDateISO);
      if (!isRecurringSeriesLesson || scope === 'single') {
        noticeEl.innerHTML = isRecurringSeriesLesson
          ? `Editing only this single lesson on <span id="singleEventDateLabel" class="underline font-bold">${App.escapeHTML(dateText)}</span>. Saving disconnects it from the weekly series.`
          : `Editing this independent lesson on <span id="singleEventDateLabel" class="underline font-bold">${App.escapeHTML(dateText)}</span>. Other scheduled dates will not be affected.`;
      } else if (scope === 'following') {
        noticeEl.innerHTML = `Editing <span id="singleEventDateLabel" class="underline font-bold">${App.escapeHTML(dateText)}</span> and all following lessons in this series. Earlier lessons stay unchanged.`;
      } else {
        noticeEl.innerHTML = `Editing or deleting <span id="singleEventDateLabel" class="underline font-bold">all lessons</span> in this recurring series from the beginning.`;
      }
    }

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
    if (isEditLesson) {
      document.getElementById('deleteStudentBtn').textContent =
        scope === 'following'
          ? 'Delete This & Following'
          : scope === 'all'
            ? 'Delete All Lessons'
            : 'Delete Lesson';
    } else {
      document.getElementById('deleteStudentBtn').textContent = 'Delete';
    }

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
    const activeYM = App.getActiveMonthYearMonth();

    document.getElementById('editStudentId').value = studentId || '';
    document.getElementById('editInstanceDate').value = instanceDateISO || '';
    const seriesInput = document.getElementById('editInstanceSeriesId');

    const defaultScopeRadio = document.querySelector('input[name="editLessonScope"][value="single"]');
    if (defaultScopeRadio) defaultScopeRadio.checked = true;

    if (studentId) {
      const stu = state.students.find((s) => s.id === studentId);
      if (!stu) return;

      const occ = instanceDateISO ? App.getOccurrenceOnDate(stu, instanceDateISO) : null;
      if (seriesInput) seriesInput.value = occ?.seriesId || '';
      title.textContent = instanceDateISO ? `Edit Lesson (${App.formatDateDDMMYYYY(instanceDateISO)})` : 'Edit Student';
      deleteBtn.classList.remove('hidden');

      if (instanceDateISO) {
        document.getElementById('singleEventDateLabel').textContent = App.formatDateWithDay(instanceDateISO);
        document.getElementById('editLessonDateDisplayInput').value = App.formatDateDDMMYYYY(instanceDateISO);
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

      const targetDay = instanceDateISO ? App.getShortWeekday(instanceDateISO) : (stu.lessonDay || 'Sat');
      document.getElementById('studentDaySelect').value = occ?.lessonDay || targetDay;
      document.getElementById('studentTimeInput').value = occ?.time ?? stu.lessonTime ?? '';
      document.getElementById('studentEndTimeInput').value = occ?.endTime ?? stu.lessonEndTime ?? '';
      document.getElementById('studentNotesInput').value = occ?.notes !== undefined ? occ.notes : (stu.notes || '');

      const monthForEditor = instanceDateISO ? App.getYearMonth(instanceDateISO) : activeYM;
      document.getElementById('monthlyScheduleMonthInput').value = monthForEditor;
      renderMonthlyDateSlots(monthForEditor, []);
    } else {
      if (seriesInput) seriesInput.value = '';
      title.textContent = 'Add Student';
      deleteBtn.classList.add('hidden');

      document.getElementById('studentNameInput').value = '';
      document.getElementById('studentSubjectInput').value = '';
      populateGradeSelect('');
      document.getElementById('studentMonthlyFeeInput').value = '';
      document.getElementById('studentLessonFeeInput').value = '';
      document.getElementById('studentScheduleModeSelect').value = 'recurring';
      document.getElementById('studentDaySelect').value = App.getShortWeekday(state.selectedDate);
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
      App.showToast('Please enter student name');
      return;
    }

    const editId = document.getElementById('editStudentId').value;
    const instanceDateISO = document.getElementById('editInstanceDate').value;
    const seriesId = document.getElementById('editInstanceSeriesId')?.value || null;
    const isEditLesson = Boolean(editId && instanceDateISO);

    const grade = (document.getElementById('studentGradeInput').value || document.getElementById('studentGradeSelect').value || '').trim();
    const notes = document.getElementById('studentNotesInput').value.trim();

    App.invalidateOccurrenceCache();

    if (isEditLesson) {
      const stu = state.students.find((s) => s.id === editId);
      if (!stu) return;

      const rawDmy = document.getElementById('editLessonDateDisplayInput').value.trim();
      const pickerISO = document.getElementById('editLessonDatePicker').value;
      const parsedDateISO = App.parseDDMMYYYYToISO(rawDmy) || pickerISO || instanceDateISO;
      if (!parsedDateISO) {
        App.showToast('Enter valid date in dd/mm/yyyy format');
        return;
      }

      const lessonTime = document.getElementById('editLessonStartTimeInput').value;
      const lessonEndTime = document.getElementById('editLessonEndTimeInput').value;
      const timeErr = App.validateSameDayEndTime(lessonTime, lessonEndTime, 'Lesson');
      if (timeErr) {
        App.showToast(timeErr);
        return;
      }

      const computedDuration = (lessonTime && lessonEndTime)
        ? `${App.computeDurationMinutesFromRange(lessonTime, lessonEndTime, '45m')}m`
        : '45m';

      const scope = getEditLessonScope();
      const scopeLabel =
        scope === 'following'
          ? `Edit ${stu.name}'s this & following lessons (${App.formatDateDDMMYYYY(parsedDateISO)})`
          : scope === 'all'
            ? `Edit all lessons in ${stu.name}'s series`
            : `Edit ${stu.name}'s lesson (${App.formatDateDDMMYYYY(parsedDateISO)})`;
      App.pushUndoSnapshot(scopeLabel);

      stu.name = name;
      stu.grade = grade;

      const updatePayload = {
        newDateISO: parsedDateISO,
        lessonTime,
        lessonEndTime,
        lessonDuration: computedDuration,
        notes
      };

      let overlaps = [];
      if (scope === 'following') {
        App.applyFollowingLessonEdit(stu.id, instanceDateISO, updatePayload, seriesId);
        overlaps = lessonTime
          ? App.findRecurringWeekdayOverlaps(App.getShortWeekday(parsedDateISO), lessonTime, lessonEndTime, null, parsedDateISO)
          : [];
      } else if (scope === 'all') {
        App.applyAllSeriesLessonEdit(stu.id, instanceDateISO, updatePayload, seriesId);
        overlaps = lessonTime
          ? App.findRecurringWeekdayOverlaps(App.getShortWeekday(parsedDateISO), lessonTime, lessonEndTime, seriesId, null)
          : [];
      } else {
        App.applySingleLessonEdit(stu.id, instanceDateISO, updatePayload, seriesId);
        overlaps = lessonTime ? App.findSameDayOverlaps(parsedDateISO, lessonTime, lessonEndTime, stu.id) : [];
      }

      App.scheduleSave(true);
      closeModal('studentModal');
      App.renderAll();

      const successMsg =
        scope === 'following'
          ? `Updated ${App.formatDateDDMMYYYY(parsedDateISO)} & following lessons`
          : scope === 'all'
            ? 'Updated all lessons in series'
            : `Updated lesson on ${App.formatDateDDMMYYYY(parsedDateISO)}`;
      App.showToast(
        overlaps.length > 0
          ? `${successMsg} (⚠️ Overlap with ${overlaps[0]})`
          : successMsg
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

    const editorYM = document.getElementById('monthlyScheduleMonthInput').value || App.getActiveMonthYearMonth();
    const collectedMonthSlots = collectMonthlyDateSlotsFromUI();

    if (isMonthly) {
      for (let i = 0; i < collectedMonthSlots.length; i++) {
        const s = collectedMonthSlots[i];
        const err = App.validateSameDayEndTime(s.startTime, s.endTime, `Date #${i + 1}`);
        if (err) {
          App.showToast(err);
          return;
        }
      }
    } else {
      const err = App.validateSameDayEndTime(lessonTime, lessonEndTime, 'Lesson');
      if (err) {
        App.showToast(err);
        return;
      }
    }

    if (!editId) {
      App.pushUndoSnapshot(`Add student "${name}"`);
    } else {
      App.pushUndoSnapshot(`Edit student "${name}"`);
    }

    const computedDuration = (lessonTime && lessonEndTime)
      ? `${App.computeDurationMinutesFromRange(lessonTime, lessonEndTime, '45m')}m`
      : '45m';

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
        collectedMonthSlots.forEach((slot) => {
          if (!slot.date) return;
          const slotYM = slot.date.slice(0, 7) || editorYM;
          if (!Array.isArray(stu.monthlySchedules[slotYM])) stu.monthlySchedules[slotYM] = [];
          const existingIdx = stu.monthlySchedules[slotYM].findIndex((item) => App.normalizeMonthSlotItem(item).date === slot.date);
          if (existingIdx >= 0) {
            stu.monthlySchedules[slotYM][existingIdx] = slot;
          } else {
            stu.monthlySchedules[slotYM].push(slot);
          }
          if (slot.startTime && App.findSameDayOverlaps(slot.date, slot.startTime, slot.endTime, stu.id).length > 0) {
            hadOverlap = true;
          }
        });
        stu.deletedMonthlyDates = (stu.deletedMonthlyDates || []).filter(
          (d) => !collectedMonthSlots.some((s) => s.date === d)
        );
        App.showToast(hadOverlap ? `Added dates for ${App.formatMonthReadable(editorYM)} (⚠️ Overlap)` : `Saved dates for ${App.formatMonthReadable(editorYM)}`);
      } else {
        const seriesList = App.normalizeSeriesList(stu);
        const alreadyHasSeries = seriesList.some(
          (s) => s.lessonDay === lessonDay && s.lessonTime === lessonTime && (s.lessonEndTime || '') === (lessonEndTime || '')
        );
        if (!alreadyHasSeries) {
          seriesList.push({
            id: App.generateId(),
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
        if (lessonTime && App.findRecurringWeekdayOverlaps(lessonDay, lessonTime, lessonEndTime).length > 0) {
          hadOverlap = true;
        }
        App.showToast(hadOverlap ? 'Student updated (⚠️ Schedule overlap)' : 'Student updated');
      }
    } else {
      const yr = Number(state.viewingYear || new Date().getFullYear());
      const monthlySchedules = {};
      if (isMonthly && collectedMonthSlots.length > 0) {
        collectedMonthSlots.forEach((slot) => {
          if (!slot.date) return;
          const slotYM = slot.date.slice(0, 7) || editorYM;
          if (!Array.isArray(monthlySchedules[slotYM])) monthlySchedules[slotYM] = [];
          monthlySchedules[slotYM].push(slot);
          if (slot.startTime && App.findSameDayOverlaps(slot.date, slot.startTime, slot.endTime, null).length > 0) {
            hadOverlap = true;
          }
        });
      } else if (!isMonthly && lessonTime) {
        if (App.findRecurringWeekdayOverlaps(lessonDay, lessonTime, lessonEndTime).length > 0) {
          hadOverlap = true;
        }
      }

      const firstSlot = collectedMonthSlots[0];
      const newStudent = {
        id: App.generateId(),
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
              id: App.generateId(),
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
        lessonDay: isMonthly && firstSlot?.date ? App.getShortWeekday(firstSlot.date) : lessonDay,
        lessonTime: isMonthly && firstSlot?.startTime ? firstSlot.startTime : lessonTime,
        lessonEndTime: isMonthly && firstSlot?.endTime ? firstSlot.endTime : lessonEndTime,
        lessonDuration: isMonthly && firstSlot?.duration ? firstSlot.duration : computedDuration,
        notes
      };

      state.students.push(newStudent);
      App.showToast(hadOverlap ? `Added ${name} (⚠️ Overlap detected)` : `Added ${name}`);
    }

    App.scheduleSave(true);
    closeModal('studentModal');
    App.renderAll();
  }

  // =========================================================================
  // Add Lesson Modal (+ Lesson Button with Calendar Date Carry-Forward)
  // =========================================================================
  function buildDefaultAddLessonSlot(stu) {
    const deviceDate = App.getLocalDeviceDateISO();
    const roundedStart = App.getRoundedDeviceStartTime10();
    const lessonMins = stu ? App.getGradeLessonMinutes(stu.grade, stu.subject) : 0;
    const autoEnd = lessonMins > 0 ? App.computeEndTimeForMinutes(roundedStart, lessonMins) : '';
    return {
      date: deviceDate,
      startTime: roundedStart,
      endTime: autoEnd,
      duration: lessonMins > 0 ? `${lessonMins}m` : '',
      time: roundedStart,
      countMonth: ''
    };
  }

  function applyAddLessonAutoEndTime() {
    const stuId = document.getElementById('addLessonStudentSelect')?.value;
    const stu = state.students.find((s) => s.id === stuId);
    const startVal = document.getElementById('addLessonStartTimeInput')?.value || '';
    const endInp = document.getElementById('addLessonEndTimeInput');
    if (!endInp) return;
    const lessonMins = stu ? App.getGradeLessonMinutes(stu.grade, stu.subject) : 0;
    if (lessonMins > 0 && startVal) {
      endInp.value = App.computeEndTimeForMinutes(startVal, lessonMins);
    }
    refreshAddLessonOverlapWarning();
  }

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

    const lessonMins = App.getGradeLessonMinutes(stu.grade, stu.subject);
    subjEl.textContent = stu.subject || 'Lesson';
    gradeEl.textContent = stu.grade
      ? `${stu.grade}${lessonMins > 0 ? ` (${lessonMins}m)` : ''}`
      : 'Not set';

    // Update recurring end time based on the newly selected student's grade duration
    const recStart = document.getElementById('addLessonStartTimeInput');
    const recEnd = document.getElementById('addLessonEndTimeInput');
    if (recStart && recEnd) {
      recEnd.value = (lessonMins > 0 && recStart.value)
        ? App.computeEndTimeForMinutes(recStart.value, lessonMins)
        : '';
    }

    // Update existing date slot rows' end times to match the selected student's grade duration
    document.querySelectorAll('#addLessonDateInputs [data-addlesson-slot-card]').forEach((card) => {
      const sInp = card.querySelector('[data-addlesson-start]');
      const eInp = card.querySelector('[data-addlesson-end]');
      if (sInp && eInp) {
        eInp.value = (lessonMins > 0 && sInp.value)
          ? App.computeEndTimeForMinutes(sInp.value, lessonMins)
          : '';
      }
    });

    refreshAddLessonOverlapWarning();
  }

  function syncAddLessonScheduleUI() {
    const mode = document.getElementById('addLessonScheduleModeSelect').value;
    const isSelectDates = mode === 'monthly_dates';
    document.getElementById('addLessonDayFieldWrapper').classList.toggle('hidden', isSelectDates);
    document.getElementById('addLessonRecurringTimingRow').classList.toggle('hidden', isSelectDates);
    document.getElementById('addLessonDatesEditorBox').classList.toggle('hidden', !isSelectDates);
    if (isSelectDates) {
      const existingCards = document.querySelectorAll('#addLessonDateInputs [data-addlesson-slot-card]');
      if (existingCards.length === 0) {
        const stuId = document.getElementById('addLessonStudentSelect').value;
        const stu = state.students.find((s) => s.id === stuId);
        const slot = buildDefaultAddLessonSlot(stu);
        const ym = slot.date.slice(0, 7);
        document.getElementById('addLessonMonthInput').value = ym;
        buildSlotRowsHTML('addLessonDateInputs', 'addLessonSlotCountDisplay', 'addLessonDatesTitle', ym, [slot], 'addlesson');
      }
    }
    refreshAddLessonOverlapWarning();
  }

  function openAddLessonModal() {
    if (state.students.length === 0) {
      App.showToast('Add a student via "+ Student" first');
      return;
    }

    const select = document.getElementById('addLessonStudentSelect');
    select.innerHTML = state.students
      .map((s) => `<option value="${App.escapeHTML(s.id)}">${App.escapeHTML(s.name)}</option>`)
      .join('');

    const firstStu = state.students[0];
    select.value = firstStu.id;

    // Default to a single ready slot using current device date, rounded-to-10 start time,
    // and end time derived from the student's grade lessonMinutes (or blank if 0 / no grade).
    const defaultSlot = buildDefaultAddLessonSlot(firstStu);
    const defaultYM = defaultSlot.date.slice(0, 7);

    document.getElementById('addLessonScheduleModeSelect').value = state.viewMode === 'schedule' ? 'monthly_dates' : 'recurring';
    document.getElementById('addLessonDaySelect').value = App.getShortWeekday(defaultSlot.date) || firstStu.lessonDay || 'Sat';
    document.getElementById('addLessonStartTimeInput').value = defaultSlot.startTime;
    document.getElementById('addLessonEndTimeInput').value = defaultSlot.endTime;
    document.getElementById('addLessonMonthInput').value = defaultYM;
    document.getElementById('addLessonNotesInput').value = '';
    const addCM = document.getElementById('addLessonCountMonthInput');
    if (addCM) addCM.value = '';

    buildSlotRowsHTML(
      'addLessonDateInputs',
      'addLessonSlotCountDisplay',
      'addLessonDatesTitle',
      defaultYM,
      [defaultSlot],
      'addlesson'
    );

    syncAddLessonStudentInfo();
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
      App.showToast('Please select a student');
      return;
    }

    const mode = document.getElementById('addLessonScheduleModeSelect').value;
    const isSelectDates = mode === 'monthly_dates';
    const lessonDay = document.getElementById('addLessonDaySelect').value;
    const startTime = document.getElementById('addLessonStartTimeInput').value;
    const endTime = document.getElementById('addLessonEndTimeInput').value;
    const notes = document.getElementById('addLessonNotesInput').value.trim();
    const editorYM = document.getElementById('addLessonMonthInput').value || App.getActiveMonthYearMonth();
    const collectedSlots = collectSlotRowsFromContainer('#addLessonDateInputs', 'addlesson');

    if (isSelectDates) {
      for (let i = 0; i < collectedSlots.length; i++) {
        const s = collectedSlots[i];
        const err = App.validateSameDayEndTime(s.startTime, s.endTime, `Date #${i + 1}`);
        if (err) {
          App.showToast(err);
          return;
        }
      }
    } else {
      const err = App.validateSameDayEndTime(startTime, endTime, 'Lesson');
      if (err) {
        App.showToast(err);
        return;
      }
    }

    App.pushUndoSnapshot(`Schedule lesson for ${stu.name}`);
    App.invalidateOccurrenceCache();

    let hadOverlap = false;
    const computedDur = (startTime && endTime)
      ? `${App.computeDurationMinutesFromRange(startTime, endTime, '45m')}m`
      : (stu.lessonDuration || '45m');

    const defaultCountMonth = (document.getElementById('addLessonCountMonthInput')?.value || '').trim();
    if (isSelectDates) {
      if (!stu.monthlySchedules) stu.monthlySchedules = {};
      collectedSlots.forEach((slot) => {
        if (!slot.date) return;
        const slotYM = slot.date.slice(0, 7) || editorYM;
        if (!Array.isArray(stu.monthlySchedules[slotYM])) stu.monthlySchedules[slotYM] = [];
        const existingIdx = stu.monthlySchedules[slotYM].findIndex((item) => App.normalizeMonthSlotItem(item).date === slot.date);
        const prevSlot = existingIdx >= 0 ? App.normalizeMonthSlotItem(stu.monthlySchedules[slotYM][existingIdx]) : null;
        const mergedSlot = {
          ...slot,
          countMonth: slot.countMonth || defaultCountMonth || prevSlot?.countMonth || '',
          notes: notes || prevSlot?.notes || ''
        };
        if (existingIdx >= 0) {
          stu.monthlySchedules[slotYM][existingIdx] = mergedSlot;
        } else {
          stu.monthlySchedules[slotYM].push(mergedSlot);
        }
        if (slot.startTime && App.findSameDayOverlaps(slot.date, slot.startTime, slot.endTime, null).length > 0) {
          hadOverlap = true;
        }
      });
      stu.deletedMonthlyDates = (stu.deletedMonthlyDates || []).filter(
        (d) => !collectedSlots.some((slot) => slot.date === d)
      );
      if (notes) stu.notes = notes;
      App.showToast(
        hadOverlap
          ? `Added lesson date(s) for ${stu.name} (⚠️ Overlap detected)`
          : `Added ${collectedSlots.length} lesson date(s) for ${stu.name}`
      );
    } else {
      const yr = Number(state.viewingYear || new Date().getFullYear());
      const seriesList = App.normalizeSeriesList(stu);
      seriesList.push({
        id: App.generateId(),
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
      if (startTime && App.findRecurringWeekdayOverlaps(lessonDay, startTime, endTime).length > 0) {
        hadOverlap = true;
      }
      App.showToast(
        hadOverlap
          ? `Added weekly ${App.getFullDayName(lessonDay).toLowerCase()} lessons for ${stu.name} (⚠️ Overlap)`
          : `Added weekly ${App.getFullDayName(lessonDay).toLowerCase()} lessons for ${stu.name}`
      );
    }

    App.scheduleSave(true);
    closeModal('addLessonModal');
    App.renderAll();
  }

  // =========================================================================
  // Replacement Class Modal (with Live Overlap Warning)
  // =========================================================================
  function openReplacementModal(studentId, defaultDateISO = null) {
    const stu = state.students.find((s) => s.id === studentId);
    if (!stu) return;

    document.getElementById('replacementStudentId').value = stu.id;
    document.getElementById('replacementModalTitle').textContent = `Replacement — ${stu.name}`;
    document.getElementById('replacementModalSubtitle').textContent = `${stu.subject || 'Lesson'}${stu.grade ? ` • ${stu.grade}` : ''}`;

    const stats = App.getReplacementStats(stu);
    const missedList = App.getMissedDatesForStudent(stu);
    const targetYM = defaultDateISO ? defaultDateISO.slice(0, 7) : App.getActiveMonthYearMonth();
    const durStats = App.getStudentMonthlyDurationStats(stu, targetYM);
    const yearCredit = App.getStudentYearlyDurationCredit(stu, state.viewingYear);
    const durSummaryHtml = durStats.hasTarget
      ? `<div class="mt-1.5 pt-1.5 border-t border-amber-500/25 flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-slate-700 dark:text-zinc-200">
          <span>${App.escapeHTML(App.formatMonthReadable(targetYM))}: Planned ${durStats.plannedMins}m • Completed ${durStats.completedMins}m • Remaining ${durStats.remainingMins}m (Min ${durStats.requiredMins}m)</span>
          ${yearCredit.availableCreditMins > 0 ? `<span class="text-emerald-700 dark:text-iosGreen font-bold">Year Credit: +${yearCredit.availableCreditMins}m</span>` : ''}
        </div>`
      : '';

    document.getElementById('replacementPoolSummary').innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 font-bold text-amber-800 dark:text-amber-300">
        <span>Total Absent Lessons (${state.viewingYear}): ${stats.missedCount}</span>
        <span>Booked: ${stats.bookedCount} • Remaining: ${stats.remainingToBook}</span>
      </div>
      ${durSummaryHtml}
      <p class="text-[11px] text-slate-600 dark:text-zinc-300 mt-0.5">
        You can link a missed lesson below or choose "Extra / General Replacement Lesson" anytime to meet monthly duration.
      </p>
    `;

    const missedSelect = document.getElementById('replacementMissedDateSelect');
    const optionsList = [...missedList];
    if (defaultDateISO && !optionsList.some((m) => m.date === defaultDateISO)) {
      optionsList.unshift({
        date: defaultDateISO,
        label: `${App.formatDateWithDay(defaultDateISO)} — Selected Lesson`
      });
    }
    if (optionsList.length > 0) {
      missedSelect.innerHTML = optionsList
        .map((m) => `<option value="${App.escapeHTML(m.date)}">${App.escapeHTML(m.label)}</option>`)
        .join('') + `<option value="">Extra / General Replacement Lesson</option>`;
      if (defaultDateISO && optionsList.some((m) => m.date === defaultDateISO)) {
        missedSelect.value = defaultDateISO;
      }
    } else {
      missedSelect.innerHTML = `<option value="">Extra / General Replacement Lesson (0 Absent)</option>`;
    }

    const baseDate = defaultDateISO || state.selectedDate || App.getTodayISO();
    document.getElementById('replacementDateInput').value = App.shiftDateISO(baseDate, 1);
    document.getElementById('replacementTimeInput').value = stu.lessonTime || '16:00';
    document.getElementById('replacementEndTimeInput').value = stu.lessonEndTime || '';
    document.getElementById('replacementFeeInput').value = stu.lessonFee !== '' ? stu.lessonFee : '';
    document.getElementById('replacementNoteInput').value = '';

    renderStudentReplacementsInModal(stu.id);
    refreshReplacementModalOverlapWarning();

    const modal = document.getElementById('replacementModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  function renderStudentReplacementsInModal(studentId) {
    const container = document.getElementById('studentReplacementsList');
    const reps = App.getStudentReplacements(studentId);

    if (reps.length === 0) {
      container.innerHTML = `<p class="text-xs text-slate-400 dark:text-zinc-500">No replacement classes booked for this student yet.</p>`;
      return;
    }

    container.innerHTML = reps.map((rep) => {
      const isCompleted = rep.status === 'completed';
      const rangeLabel = App.formatLessonTimeRange(rep.time, rep.endTime, rep.duration);
      return `
        <div class="p-2.5 rounded-xl bg-slate-100 dark:bg-iosDarkElevated flex items-center justify-between gap-2 text-xs">
          <div class="min-w-0">
            <div class="font-bold truncate">
              ${App.escapeHTML(App.formatDateWithDay(rep.date))} ${rangeLabel ? `• ${App.escapeHTML(rangeLabel)}` : ''}
              ${rep.fee !== '' && Number(rep.fee) > 0 ? `<span class="text-iosPurple">(${App.escapeHTML(App.formatRM(rep.fee))})</span>` : ''}
            </div>
            <div class="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
              ${rep.missedDate ? `Replaces ${App.escapeHTML(App.formatDateWithDay(rep.missedDate))}` : 'Extra lesson'}
              ${rep.note ? ` • ${App.escapeHTML(rep.note)}` : ''}
            </div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button type="button" data-modal-rep-notes="${App.escapeHTML(rep.id)}"
              class="px-2 py-1 rounded-lg font-bold ${rep.annotation ? 'bg-iosPurple text-white' : 'bg-white dark:bg-iosDarkCard'}">
              Notes
            </button>
            <button type="button" data-modal-rep-toggle="${App.escapeHTML(rep.id)}"
              class="px-2 py-1 rounded-lg font-bold ${isCompleted ? 'bg-iosGreen text-white' : 'bg-iosOrange/20 text-iosOrange'}">
              ${isCompleted ? 'Done' : 'Scheduled'}
            </button>
            <button type="button" data-modal-rep-del="${App.escapeHTML(rep.id)}"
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
        const target = App.getStudentReplacements(studentId).find((r) => r.id === repId);
        if (target) {
          target.status = target.status === 'completed' ? 'scheduled' : 'completed';
          App.scheduleSave(true);
          renderStudentReplacementsInModal(studentId);
          App.renderAll();
        }
      });
    });

    container.querySelectorAll('[data-modal-rep-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const repId = btn.getAttribute('data-modal-rep-del');
        state.replacements[studentId] = App.getStudentReplacements(studentId).filter((r) => r.id !== repId);
        App.scheduleSave(true);
        openReplacementModal(studentId);
        App.renderAll();
        App.showToast('Replacement removed');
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
      App.showToast('Please select a replacement date');
      return;
    }

    const timeErr = App.validateSameDayEndTime(time, endTime, 'Replacement');
    if (timeErr) {
      App.showToast(timeErr);
      return;
    }

    const overlaps = App.findSameDayOverlaps(date, time, endTime, null);

    const computedDur = (time && endTime)
      ? `${App.computeDurationMinutesFromRange(time, endTime, '45m')}m`
      : (stu.lessonDuration || '45m');

    if (!state.replacements[studentId]) state.replacements[studentId] = [];
    state.replacements[studentId].push({
      id: App.generateId(),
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

    App.scheduleSave(true);
    openReplacementModal(studentId, missedDate || date);
    App.renderAll();
    App.showToast(
      overlaps.length > 0
        ? `Replacement booked for ${App.formatDateWithDay(date)} (⚠️ Overlap with ${overlaps[0]})`
        : `Replacement booked for ${App.formatDateWithDay(date)}`
    );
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
      const img = annotationSession.baseImage;
      const imgW = img.naturalWidth || img.width || width;
      const imgH = img.naturalHeight || img.height || height;
      if (imgW > 0 && imgH > 0) {
        const scale = Math.min(width / imgW, height / imgH);
        const drawW = imgW * scale;
        const drawH = imgH * scale;
        const offsetX = (width - drawW) / 2;
        const offsetY = (height - drawH) / 2;
        ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
      } else {
        ctx.drawImage(img, 0, 0, width, height);
      }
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
      const rep = App.getStudentReplacements(studentId).find((r) => r.id === replacementId);
      existingDataURL = rep?.annotation || '';
      document.getElementById('annotationModalTitle').textContent = `Replacement Notes — ${stu.name}`;
      document.getElementById('annotationModalSubtitle').textContent = rep ? `${App.formatDateWithDay(rep.date)} • ${stu.subject || 'Lesson'}` : '';
    } else {
      const rec = App.getRecord(studentId, annotationSession.dateISO);
      existingDataURL = rec.annotation || '';
      document.getElementById('annotationModalTitle').textContent = `Lesson Notes — ${stu.name}`;
      document.getElementById('annotationModalSubtitle').textContent = `${App.formatDateWithDay(annotationSession.dateISO)} • ${stu.subject || 'Lesson'}`;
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
        const rep = App.getStudentReplacements(studentId).find((r) => r.id === replacementId);
        if (rep) rep.annotation = dataURL;
        renderStudentReplacementsInModal(studentId);
      } else {
        const bucket = App.getRecordBucket(studentId, dateISO);
        const existing = bucket[dateISO] || { status: 'unmarked', note: '', annotation: '' };
        bucket[dateISO] = { ...existing, annotation: dataURL };
      }

      App.scheduleSave(true);
      closeModal('annotationModal');
      App.renderAll();
      App.showToast('Lesson notes saved');
    });

    document.getElementById('removeSavedAnnotationBtn').addEventListener('click', () => {
      const { targetType, studentId, dateISO, replacementId } = annotationSession;
      if (targetType === 'replacement' && replacementId) {
        const rep = App.getStudentReplacements(studentId).find((r) => r.id === replacementId);
        if (rep) rep.annotation = '';
        renderStudentReplacementsInModal(studentId);
      } else {
        const bucket = App.getRecordBucket(studentId, dateISO);
        if (bucket[dateISO]) {
          bucket[dateISO].annotation = '';
        }
      }
      App.scheduleSave(true);
      closeModal('annotationModal');
      App.renderAll();
      App.showToast('Saved lesson notes deleted');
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

  Object.assign(App, {
    populateGradeSelect,
    buildSlotRowsHTML,
    renderMonthlyDateSlots,
    collectSlotRowsFromContainer,
    collectMonthlyDateSlotsFromUI,
    getEditLessonScope,
    refreshStudentModalOverlapWarning,
    refreshAddLessonOverlapWarning,
    refreshReplacementModalOverlapWarning,
    isEditLessonInstanceMode,
    syncStudentModalLayout,
    openStudentModal,
    closeModal,
    saveStudentFromModal,
    buildDefaultAddLessonSlot,
    applyAddLessonAutoEndTime,
    syncAddLessonStudentInfo,
    syncAddLessonScheduleUI,
    openAddLessonModal,
    saveLessonFromAddModal,
    openReplacementModal,
    renderStudentReplacementsInModal,
    saveReplacementFromModal,
    getCanvasContextAndSize,
    redrawAnnotationCanvas,
    openAnnotationModal,
    setupAnnotationCanvasEvents
  });
})(window.App = window.App || {});
