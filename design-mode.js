(function (App) {
  'use strict';

  let enabled = false;
  let selectedId = null;
  let draft = null;
  let undoStack = [];
  let redoStack = [];
  let panelEl = null;
  let activeHistoryKey = null;

  function pushHistory(groupKey = null) {
    if (groupKey && activeHistoryKey === groupKey) return;
    activeHistoryKey = groupKey;
    undoStack.push(JSON.stringify(draft));
    if (undoStack.length > 30) undoStack.shift();
    redoStack = [];
  }

  function ensureElObj(id) {
    if (!draft.elements) draft.elements = {};
    if (!draft.elements[id]) draft.elements[id] = {};
    return draft.elements[id];
  }

  function setViewportMode(mode) {
    document.body.classList.remove('dm-preview-phone', 'dm-preview-tablet');
    if (mode === 'phone') document.body.classList.add('dm-preview-phone');
    if (mode === 'tablet') document.body.classList.add('dm-preview-tablet');
  }

  function buildPanel() {
    if (panelEl) return panelEl;
    panelEl = document.createElement('div');
    panelEl.id = 'dmInspectorPanel';
    panelEl.style.cssText = [
      'position:fixed',
      'right:12px',
      'bottom:12px',
      'width:min(340px, calc(100vw - 24px))',
      'max-height:72vh',
      'overflow-y:auto',
      'z-index:9999',
      'background:rgba(15,23,42,0.96)',
      'color:#f1f5f9',
      'border:1px solid rgba(148,163,184,0.35)',
      'border-radius:16px',
      'padding:12px',
      'box-shadow:0 18px 40px rgba(0,0,0,0.45)',
      'font-size:12px',
      'backdrop-filter:blur(10px)'
    ].join(';');

    panelEl.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
        <strong style="font-size:13px;">Design Mode</strong>
        <div style="display:flex;gap:6px;">
          <button type="button" id="dmUndoBtn" style="padding:4px 8px;border-radius:8px;background:#334155;color:#fff;border:none;cursor:pointer;">Undo</button>
          <button type="button" id="dmRedoBtn" style="padding:4px 8px;border-radius:8px;background:#334155;color:#fff;border:none;cursor:pointer;">Redo</button>
          <button type="button" id="dmCloseBtn" style="padding:4px 8px;border-radius:8px;background:#ef4444;color:#fff;border:none;cursor:pointer;">Done</button>
        </div>
      </div>

      <div style="display:flex;gap:4px;margin-bottom:8px;">
        <button type="button" data-dm-vp="desktop" style="flex:1;padding:4px;border-radius:8px;background:#1e293b;color:#e2e8f0;border:1px solid #475569;cursor:pointer;">Full</button>
        <button type="button" data-dm-vp="tablet" style="flex:1;padding:4px;border-radius:8px;background:#1e293b;color:#e2e8f0;border:1px solid #475569;cursor:pointer;">iPad</button>
        <button type="button" data-dm-vp="phone" style="flex:1;padding:4px;border-radius:8px;background:#1e293b;color:#e2e8f0;border:1px solid #475569;cursor:pointer;">Phone</button>
      </div>

      <div style="padding:8px;border-radius:10px;background:#1e293b;margin-bottom:8px;">
        <div style="font-weight:700;margin-bottom:6px;">Theme Accents</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
          <label style="display:flex;align-items:center;justify-content:space-between;gap:6px;">Blue <input type="color" id="dmThemeBlue" /></label>
          <label style="display:flex;align-items:center;justify-content:space-between;gap:6px;">Green <input type="color" id="dmThemeGreen" /></label>
          <label style="display:flex;align-items:center;justify-content:space-between;gap:6px;">Orange <input type="color" id="dmThemeOrange" /></label>
          <label style="display:flex;align-items:center;justify-content:space-between;gap:6px;">Red <input type="color" id="dmThemeRed" /></label>
        </div>
      </div>

      <div id="dmSelectedSection" style="padding:8px;border-radius:10px;background:#1e293b;margin-bottom:8px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <strong id="dmSelectedLabel">Tap any pill / button</strong>
          <button type="button" id="dmToggleHideBtn" style="padding:3px 8px;border-radius:6px;background:#475569;color:#fff;border:none;cursor:pointer;">Hide</button>
        </div>
        <div id="dmElementControls" style="display:none;flex-direction:column;gap:6px;">
          <label style="display:flex;justify-content:space-between;align-items:center;">Order <input type="number" id="dmElOrder" style="width:72px;padding:3px 6px;border-radius:6px;background:#0f172a;color:#fff;border:1px solid #475569;" /></label>
          <label style="display:flex;justify-content:space-between;align-items:center;">Font (px) <input type="number" id="dmElFont" min="8" max="40" style="width:72px;padding:3px 6px;border-radius:6px;background:#0f172a;color:#fff;border:1px solid #475569;" /></label>
          <label style="display:flex;justify-content:space-between;align-items:center;">Padding (px) <input type="number" id="dmElPad" min="0" max="40" style="width:72px;padding:3px 6px;border-radius:6px;background:#0f172a;color:#fff;border:1px solid #475569;" /></label>
          <label style="display:flex;justify-content:space-between;align-items:center;">Radius (px) <input type="number" id="dmElRadius" min="0" max="999" style="width:72px;padding:3px 6px;border-radius:6px;background:#0f172a;color:#fff;border:1px solid #475569;" /></label>
          <label style="display:flex;justify-content:space-between;align-items:center;">BG Color <input type="color" id="dmElBg" /></label>
          <label style="display:flex;justify-content:space-between;align-items:center;">Text Color <input type="color" id="dmElColor" /></label>
          <button type="button" id="dmElResetBtn" style="padding:4px 8px;border-radius:6px;background:#334155;color:#fff;border:none;cursor:pointer;">Reset Selected Element</button>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px;">
        <button type="button" id="dmSaveLocalBtn" style="padding:7px;border-radius:8px;background:#007AFF;color:#fff;font-weight:700;border:none;cursor:pointer;">Save Local</button>
        <button type="button" id="dmExportJsonBtn" style="padding:7px;border-radius:8px;background:#334155;color:#fff;font-weight:700;border:none;cursor:pointer;">Export JSON</button>
        <button type="button" id="dmPushSupaBtn" style="padding:7px;border-radius:8px;background:#16a34a;color:#fff;font-weight:700;border:none;cursor:pointer;">Push Supabase</button>
        <button type="button" id="dmPullSupaBtn" style="padding:7px;border-radius:8px;background:#0284c7;color:#fff;font-weight:700;border:none;cursor:pointer;">Pull Supabase</button>
      </div>
      <div style="display:flex;gap:6px;">
        <label style="flex:1;text-align:center;padding:6px;border-radius:8px;background:#1e293b;border:1px solid #475569;cursor:pointer;">
          Import JSON <input type="file" id="dmImportFile" accept=".json" style="display:none;" />
        </label>
        <button type="button" id="dmResetAllBtn" style="padding:6px 10px;border-radius:8px;background:#7f1d1d;color:#fff;border:none;cursor:pointer;">Reset All</button>
      </div>
    `;

    document.body.appendChild(panelEl);
    bindPanelEvents();
    return panelEl;
  }

  function syncPanelFields() {
    if (!panelEl || !draft) return;
    const t = draft.theme || {};
    panelEl.querySelector('#dmThemeBlue').value = t.accentBlue || '#007AFF';
    panelEl.querySelector('#dmThemeGreen').value = t.accentGreen || '#34C759';
    panelEl.querySelector('#dmThemeOrange').value = t.accentOrange || '#FF9500';
    panelEl.querySelector('#dmThemeRed').value = t.accentRed || '#FF3B30';

    const labelEl = panelEl.querySelector('#dmSelectedLabel');
    const controls = panelEl.querySelector('#dmElementControls');
    const hideBtn = panelEl.querySelector('#dmToggleHideBtn');

    if (!selectedId) {
      labelEl.textContent = 'Tap any pill / button';
      controls.style.display = 'none';
      hideBtn.style.display = 'none';
      return;
    }

    const ov = (draft.elements && draft.elements[selectedId]) || {};
    labelEl.textContent = selectedId;
    controls.style.display = 'flex';
    hideBtn.style.display = 'inline-block';
    hideBtn.textContent = ov.hidden ? 'Show' : 'Hide';

    panelEl.querySelector('#dmElOrder').value = ov.order ?? '';
    panelEl.querySelector('#dmElFont').value = ov.fontSize ?? '';
    panelEl.querySelector('#dmElPad').value = ov.padding ?? '';
    panelEl.querySelector('#dmElRadius').value = ov.radius ?? '';
    panelEl.querySelector('#dmElBg').value = ov.bg || '#1e293b';
    panelEl.querySelector('#dmElColor').value = ov.color || '#ffffff';
  }

  function applyDraft() {
    App.saveDraftUiConfig(draft);
    syncPanelFields();
  }

  function bindPanelEvents() {
    panelEl.querySelector('#dmCloseBtn').addEventListener('click', () => toggleDesignMode(false));
    panelEl.querySelector('#dmUndoBtn').addEventListener('click', () => {
      if (!undoStack.length) return;
      redoStack.push(JSON.stringify(draft));
      draft = JSON.parse(undoStack.pop());
      applyDraft();
    });
    panelEl.querySelector('#dmRedoBtn').addEventListener('click', () => {
      if (!redoStack.length) return;
      undoStack.push(JSON.stringify(draft));
      draft = JSON.parse(redoStack.pop());
      applyDraft();
    });

    panelEl.querySelectorAll('[data-dm-vp]').forEach((btn) => {
      btn.addEventListener('click', () => setViewportMode(btn.dataset.dmVp));
    });

    [
      ['#dmThemeBlue', 'accentBlue'],
      ['#dmThemeGreen', 'accentGreen'],
      ['#dmThemeOrange', 'accentOrange'],
      ['#dmThemeRed', 'accentRed']
    ].forEach(([sel, key]) => {
      const inp = panelEl.querySelector(sel);
      inp.addEventListener('input', (e) => {
        pushHistory(`theme:${key}`);
        draft.theme[key] = e.target.value;
        applyDraft();
      });
      inp.addEventListener('change', () => { activeHistoryKey = null; });
    });

    panelEl.querySelector('#dmToggleHideBtn').addEventListener('click', () => {
      if (!selectedId) return;
      pushHistory();
      const obj = ensureElObj(selectedId);
      obj.hidden = !obj.hidden;
      applyDraft();
    });

    [
      ['#dmElOrder', 'order'],
      ['#dmElFont', 'fontSize'],
      ['#dmElPad', 'padding'],
      ['#dmElRadius', 'radius'],
      ['#dmElBg', 'bg'],
      ['#dmElColor', 'color']
    ].forEach(([sel, key]) => {
      const inp = panelEl.querySelector(sel);
      inp.addEventListener('input', (e) => {
        if (!selectedId) return;
        pushHistory(`el:${selectedId}:${key}`);
        const obj = ensureElObj(selectedId);
        obj[key] = e.target.value;
        applyDraft();
      });
      inp.addEventListener('change', () => { activeHistoryKey = null; });
    });

    panelEl.querySelector('#dmElResetBtn').addEventListener('click', () => {
      if (!selectedId || !draft.elements) return;
      pushHistory();
      delete draft.elements[selectedId];
      applyDraft();
    });

    panelEl.querySelector('#dmSaveLocalBtn').addEventListener('click', () => {
      App.saveStoredUiConfig(draft);
      if (App.showToast) App.showToast('Design saved locally');
    });

    panelEl.querySelector('#dmExportJsonBtn').addEventListener('click', () => {
      App.exportUiConfigFile(draft);
    });

    panelEl.querySelector('#dmPushSupaBtn').addEventListener('click', async () => {
      try {
        await App.syncUiConfigToSupabase(draft);
        if (App.showToast) App.showToast('Pushed ui-config to Supabase');
      } catch (err) {
        if (App.showToast) App.showToast(err.message || 'Supabase push failed');
      }
    });

    panelEl.querySelector('#dmPullSupaBtn').addEventListener('click', async () => {
      try {
        const pulled = await App.pullUiConfigFromSupabase();
        if (pulled) {
          draft = pulled;
          syncPanelFields();
          if (App.showToast) App.showToast('Pulled ui-config from Supabase');
        } else if (App.showToast) {
          App.showToast('No remote ui-config found yet');
        }
      } catch (err) {
        if (App.showToast) App.showToast(err.message || 'Supabase pull failed');
      }
    });

    panelEl.querySelector('#dmImportFile').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        pushHistory();
        draft = parsed;
        applyDraft();
        if (App.showToast) App.showToast('Imported ui-config.json');
      } catch (err) {
        if (App.showToast) App.showToast('Invalid JSON file');
      }
      e.target.value = '';
    });

    panelEl.querySelector('#dmResetAllBtn').addEventListener('click', () => {
      pushHistory();
      draft = JSON.parse(JSON.stringify(App.DEFAULT_UI_CONFIG));
      selectedId = null;
      applyDraft();
      if (App.showToast) App.showToast('Reset draft to defaults');
    });
  }

  function onGlobalClick(e) {
    if (!enabled) return;
    if (panelEl && panelEl.contains(e.target)) return;
    const target = e.target.closest('[data-ui-id]');
    if (!target) return;
    e.preventDefault();
    e.stopPropagation();

    document.querySelectorAll('[data-dm-selected="true"]').forEach((el) => el.removeAttribute('data-dm-selected'));
    target.setAttribute('data-dm-selected', 'true');
    selectedId = target.dataset.uiId;
    syncPanelFields();
  }

  function toggleDesignMode(force) {
    enabled = typeof force === 'boolean' ? force : !enabled;
    document.body.classList.toggle('dm-active', enabled);

    if (enabled) {
      App.autoTagUiElements();
      draft = App.getDraftUiConfig();
      buildPanel();
      panelEl.style.display = 'block';
      syncPanelFields();
      document.addEventListener('click', onGlobalClick, true);
      if (App.showToast) App.showToast('Design Mode ON — tap any pill or button');
    } else {
      document.removeEventListener('click', onGlobalClick, true);
      document.querySelectorAll('[data-dm-selected="true"]').forEach((el) => el.removeAttribute('data-dm-selected'));
      setViewportMode('desktop');
      if (panelEl) panelEl.style.display = 'none';
      selectedId = null;
      if (App.showToast) App.showToast('Design Mode closed');
    }
  }

  function mountToolsButton() {
    const host =
      document.getElementById('supabaseSignedOutBox')?.closest('#toolsModal > div') ||
      document.querySelector('#toolsModal > div');
    if (!host || document.getElementById('openDesignModeBtn')) return;
    const wrap = document.createElement('div');
    wrap.className = 'p-3.5 rounded-2xl bg-slate-50 dark:bg-iosDarkElevated/70 border border-slate-200/70 dark:border-zinc-700 space-y-2';
    wrap.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <div class="text-xs font-bold">Built-In Design Mode</div>
        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-iosBlue/15 text-iosBlue">UI Editor</span>
      </div>
      <p class="text-[11px] text-slate-500 dark:text-zinc-400">Visually edit pills, buttons, sizes, colors, and order. Export <code>ui-config.json</code> or sync via Supabase.</p>
      <button type="button" id="openDesignModeBtn" class="w-full py-2 px-3 rounded-xl bg-iosBlue text-white text-xs font-bold hover:bg-blue-600 transition">
        Launch Design Mode
      </button>
    `;
    host.insertBefore(wrap, host.firstChild);
    wrap.querySelector('#openDesignModeBtn').addEventListener('click', () => {
      const toolsModal = document.getElementById('toolsModal');
      if (toolsModal) {
        toolsModal.classList.add('hidden');
        toolsModal.classList.remove('flex');
      }
      toggleDesignMode(true);
    });
  }

  function initDesignMode() {
    mountToolsButton();
  }

  Object.assign(App, {
    toggleDesignMode,
    initDesignMode
  });
})(window.App = window.App || {});
