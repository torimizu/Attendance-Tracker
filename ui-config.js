(function (App) {
  'use strict';

  const STORAGE_KEY = 'fortissimo_ui_config_v1';
  const DRAFT_KEY = 'fortissimo_ui_config_draft_v1';
  const DEFAULT_CONFIG = {
    version: 1,
    updatedAt: '',
    theme: {
      accentBlue: '#007AFF',
      accentGreen: '#34C759',
      accentOrange: '#FF9500',
      accentRed: '#FF3B30',
      radiusScale: 1,
      fontScale: 1,
      paddingScale: 1
    },
    elements: {},
    slots: {}
  };

  let activeConfig = structuredClone ? structuredClone(DEFAULT_CONFIG) : JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  let isDraftActive = false;

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj || DEFAULT_CONFIG));
  }

  function mergeConfig(base, incoming) {
    const out = clone(base || DEFAULT_CONFIG);
    if (!incoming || typeof incoming !== 'object') return out;
    out.version = Number(incoming.version || 1);
    out.updatedAt = String(incoming.updatedAt || '');
    out.theme = { ...DEFAULT_CONFIG.theme, ...(incoming.theme || {}) };
    out.elements = (incoming.elements && typeof incoming.elements === 'object') ? clone(incoming.elements) : {};
    out.slots = (incoming.slots && typeof incoming.slots === 'object') ? clone(incoming.slots) : {};
    return out;
  }

  function ensureStyleTag() {
    let styleEl = document.getElementById('fortissimo-ui-config-style');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'fortissimo-ui-config-style';
      document.head.appendChild(styleEl);
    }
    return styleEl;
  }

  function autoTagElements() {
    // Auto-assign stable data-ui-id to common interactive elements that lack one
    document.querySelectorAll('button[id], [role="tab"][id], a[id]').forEach((el) => {
      if (!el.dataset.uiId && el.id) {
        el.dataset.uiId = el.id;
      }
      if (!el.dataset.uiRole) {
        el.dataset.uiRole = el.classList.contains('rounded-full') ? 'pill' : 'button';
      }
    });
    document.querySelectorAll('[data-ui-id]').forEach((el) => {
      if (!el.dataset.uiRole) {
        el.dataset.uiRole = el.classList.contains('rounded-full') ? 'pill' : 'element';
      }
    });
  }

  function safeColor(val, fallback) {
    const s = String(val || '').trim();
    return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : fallback;
  }

  function applyConfigToDOM(cfg) {
    const c = mergeConfig(DEFAULT_CONFIG, cfg);
    const root = document.documentElement;
    const t = c.theme || {};
    const blue = safeColor(t.accentBlue, '#007AFF');
    const green = safeColor(t.accentGreen, '#34C759');
    const orange = safeColor(t.accentOrange, '#FF9500');
    const red = safeColor(t.accentRed, '#FF3B30');

    root.style.setProperty('--dm-accent-blue', blue);
    root.style.setProperty('--dm-accent-green', green);
    root.style.setProperty('--dm-accent-orange', orange);
    root.style.setProperty('--dm-accent-red', red);
    root.style.setProperty('--dm-radius-scale', String(t.radiusScale ?? 1));
    root.style.setProperty('--dm-font-scale', String(t.fontScale ?? 1));
    root.style.setProperty('--dm-pad-scale', String(t.paddingScale ?? 1));

    const styleEl = ensureStyleTag();
    const cssRules = [
      `:root {`,
      `  --dm-accent-blue: ${blue};`,
      `  --dm-accent-green: ${green};`,
      `  --dm-accent-orange: ${orange};`,
      `  --dm-accent-red: ${red};`,
      `}`,
      `.bg-iosBlue { background-color: var(--dm-accent-blue) !important; }`,
      `.text-iosBlue { color: var(--dm-accent-blue) !important; }`,
      `.accent-iosBlue { accent-color: var(--dm-accent-blue) !important; }`,
      `.ring-iosBlue { --ring-color: var(--dm-accent-blue); box-shadow: 0 0 0 2px var(--dm-accent-blue) !important; }`,
      `.focus\\:ring-iosBlue:focus { --ring-color: var(--dm-accent-blue); box-shadow: 0 0 0 2px var(--dm-accent-blue) !important; }`,
      `.bg-iosGreen { background-color: var(--dm-accent-green) !important; }`,
      `.text-iosGreen { color: var(--dm-accent-green) !important; }`,
      `.bg-iosOrange { background-color: var(--dm-accent-orange) !important; }`,
      `.text-iosOrange { color: var(--dm-accent-orange) !important; }`,
      `.bg-iosRed { background-color: var(--dm-accent-red) !important; }`,
      `.text-iosRed { color: var(--dm-accent-red) !important; }`,
      `[data-dm-hidden="true"] { display: none !important; }`,
      `body.dm-active [data-ui-id] { outline: 1px dashed rgba(0,122,255,0.45); outline-offset: 2px; cursor: pointer !important; }`,
      `body.dm-active [data-dm-selected="true"] { outline: 2px solid var(--dm-accent-blue) !important; outline-offset: 2px; box-shadow: 0 0 0 4px rgba(0,122,255,0.18); }`,
      `body.dm-preview-phone #appShell, body.dm-preview-phone main { max-width: 390px !important; margin-left: auto !important; margin-right: auto !important; }`,
      `body.dm-preview-tablet #appShell, body.dm-preview-tablet main { max-width: 820px !important; margin-left: auto !important; margin-right: auto !important; }`
    ];
    styleEl.textContent = cssRules.join('\n');

    const elementEntries = Object.entries(c.elements || {});
    if (elementEntries.length === 0 && !document.querySelector('[data-dm-styled="1"]')) {
      return;
    }

    autoTagElements();

    // Clear previous inline overrides before re-applying
    document.querySelectorAll('[data-dm-styled="1"]').forEach((el) => {
      el.removeAttribute('data-dm-hidden');
      el.style.removeProperty('order');
      el.style.removeProperty('font-size');
      el.style.removeProperty('padding');
      el.style.removeProperty('border-radius');
      el.style.removeProperty('background-color');
      el.style.removeProperty('color');
      el.style.removeProperty('border-color');
      el.style.removeProperty('min-width');
      el.style.removeProperty('min-height');
      el.removeAttribute('data-dm-styled');
    });

    // Apply per-element overrides safely (ignore missing IDs)
    elementEntries.forEach(([uiId, ov]) => {
      if (!ov || typeof ov !== 'object') return;
      const safeId = (window.CSS && typeof window.CSS.escape === 'function') ? window.CSS.escape(uiId) : uiId.replace(/"/g, '\\"');
      const selector = `[data-ui-id="${safeId}"]`;
      const els = document.querySelectorAll(selector);
      els.forEach((el) => {
        el.setAttribute('data-dm-styled', '1');

        if (ov.hidden) {
          el.setAttribute('data-dm-hidden', 'true');
        } else {
          el.removeAttribute('data-dm-hidden');
        }
        if (ov.order !== undefined && ov.order !== '') el.style.order = String(ov.order);
        if (ov.fontSize) el.style.fontSize = `${Number(ov.fontSize)}px`;
        if (ov.padding !== undefined && ov.padding !== '') el.style.padding = `${Number(ov.padding)}px`;
        if (ov.radius !== undefined && ov.radius !== '') el.style.borderRadius = `${Number(ov.radius)}px`;
        if (ov.minWidth) el.style.minWidth = `${Number(ov.minWidth)}px`;
        if (ov.minHeight) el.style.minHeight = `${Number(ov.minHeight)}px`;
        if (ov.bg) el.style.backgroundColor = String(ov.bg);
        if (ov.color) el.style.color = String(ov.color);
        if (ov.borderColor) {
          el.style.borderColor = String(ov.borderColor);
          if (!el.style.borderStyle) el.style.borderStyle = 'solid';
          if (!el.style.borderWidth) el.style.borderWidth = '1px';
        }
        if (ov.label && el.children.length === 0) {
          el.textContent = String(ov.label);
        }
      });
    });
   }
  
  function loadStoredConfig() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (raw && typeof raw === 'object') return mergeConfig(DEFAULT_CONFIG, raw);
    } catch (e) {}
    return null;
  }

  function loadDraftConfig() {
    try {
      const raw = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (raw && typeof raw === 'object') return mergeConfig(DEFAULT_CONFIG, raw);
    } catch (e) {}
    return null;
  }

  function saveStoredConfig(cfg) {
    activeConfig = mergeConfig(DEFAULT_CONFIG, cfg);
    activeConfig.updatedAt = new Date().toISOString();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(activeConfig));
      localStorage.removeItem(DRAFT_KEY);
    } catch (e) {}
    isDraftActive = false;
    applyConfigToDOM(activeConfig);
    return activeConfig;
  }

  function saveDraftConfig(cfg) {
    const merged = mergeConfig(DEFAULT_CONFIG, cfg);
    merged.updatedAt = new Date().toISOString();
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(merged));
    } catch (e) {}
    isDraftActive = true;
    applyConfigToDOM(merged);
    return merged;
  }

  function exportConfigFile(cfg) {
    const payload = mergeConfig(DEFAULT_CONFIG, cfg || activeConfig);
    payload.updatedAt = new Date().toISOString();
    if (typeof App.triggerJsonDownload === 'function') {
      App.triggerJsonDownload(payload, 'ui-config.json');
    } else {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'ui-config.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    if (typeof App.showToast === 'function') App.showToast('Exported ui-config.json');
  }

  async function syncUiConfigToSupabase(cfg) {
    if (!App.getConfig || !App.getSession) {
      throw new Error('Supabase sync engine not loaded.');
    }
    const supCfg = App.getConfig();
    const sess = App.getSession();
    if (!supCfg.url || !supCfg.anonKey || !sess?.access_token || !sess?.user?.id) {
      throw new Error('Sign in to Supabase Cloud Sync first.');
    }
    const payload = mergeConfig(DEFAULT_CONFIG, cfg || activeConfig);
    payload.updatedAt = new Date().toISOString();

    const res = await fetch(`${supCfg.url}/rest/v1/ui_configs?on_conflict=user_id`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: supCfg.anonKey,
        Authorization: `Bearer ${sess.access_token}`,
        Prefer: 'resolution=merge-duplicates,return=minimal'
      },
      body: JSON.stringify({
        user_id: sess.user.id,
        config: payload,
        updated_at: payload.updatedAt
      })
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`UI config push failed (${res.status}): ${txt}`);
    }
    saveStoredConfig(payload);
    return payload;
  }

  async function pullUiConfigFromSupabase() {
    if (!App.getConfig || !App.getSession) {
      throw new Error('Supabase sync engine not loaded.');
    }
    const supCfg = App.getConfig();
    const sess = App.getSession();
    if (!supCfg.url || !supCfg.anonKey || !sess?.access_token || !sess?.user?.id) {
      throw new Error('Sign in to Supabase Cloud Sync first.');
    }
    const endpoint = `${supCfg.url}/rest/v1/ui_configs?user_id=eq.${encodeURIComponent(sess.user.id)}&select=config,updated_at`;
    const res = await fetch(endpoint, {
      headers: {
        apikey: supCfg.anonKey,
        Authorization: `Bearer ${sess.access_token}`
      }
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`UI config pull failed (${res.status}): ${txt}`);
    }
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0 || !rows[0].config) {
      return null;
    }
    return saveStoredConfig(rows[0].config);
  }

  async function initUiConfig() {
    const local = loadStoredConfig();
    if (local) {
      activeConfig = local;
    } else {
      try {
        const res = await fetch('./ui-config.json', { cache: 'no-store' });
        if (res.ok) {
          const json = await res.json();
          activeConfig = mergeConfig(DEFAULT_CONFIG, json);
        }
      } catch (e) {}
    }
    applyConfigToDOM(activeConfig);

    // Re-apply gently after dynamic renders
    if (typeof App.renderAll === 'function' && !App._uiConfigWrapped) {
      const origRenderAll = App.renderAll;
      App.renderAll = function () {
        const r = origRenderAll.apply(this, arguments);
        const target = isDraftActive ? (loadDraftConfig() || activeConfig) : activeConfig;
        applyConfigToDOM(target);
        return r;
      };
      App._uiConfigWrapped = true;
    }
  }

  Object.assign(App, {
    DEFAULT_UI_CONFIG: DEFAULT_CONFIG,
    getActiveUiConfig: () => clone(activeConfig),
    getDraftUiConfig: () => loadDraftConfig() || clone(activeConfig),
    saveStoredUiConfig: saveStoredConfig,
    saveDraftUiConfig: saveDraftConfig,
    applyUiConfigToDOM: applyConfigToDOM,
    exportUiConfigFile: exportConfigFile,
    syncUiConfigToSupabase,
    pullUiConfigFromSupabase,
    initUiConfig,
    autoTagUiElements: autoTagElements
  });
})(window.App = window.App || {});
