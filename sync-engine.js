(function (App) {
  'use strict';

  const { state } = App;
  const CONFIG_KEY = 'fortissimo_supabase_config_v1';
  const SESSION_KEY = 'fortissimo_supabase_session_v1';
  const DEVICE_KEY = 'fortissimo_sync_device_id_v1';

  let pushTimer = null;
  let isSyncing = false;
  let pendingConflict = null;

  function getDeviceId() {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      const ua = navigator.userAgent || 'device';
      const platform = /iPad|iPhone|iPod/i.test(ua) ? 'iOS' : (/Android/i.test(ua) ? 'Android' : 'Web');
      id = `${platform}-${App.generateId().slice(0, 8)}`;
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  }

  function getConfig() {
    try {
      const raw = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}');
      return {
        url: String(raw.url || '').trim().replace(/\/+$/, ''),
        anonKey: String(raw.anonKey || '').trim()
      };
    } catch (e) {
      return { url: '', anonKey: '' };
    }
  }

  function saveConfig(url, anonKey) {
    const clean = {
      url: String(url || '').trim().replace(/\/+$/, ''),
      anonKey: String(anonKey || '').trim()
    };
    localStorage.setItem(CONFIG_KEY, JSON.stringify(clean));
    return clean;
  }

  function getSession() {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    } catch (e) {
      return null;
    }
  }

  function saveSession(session) {
    if (!session) {
      localStorage.removeItem(SESSION_KEY);
      return;
    }
    const expiresAt = session.expires_at
      ? Number(session.expires_at)
      : Math.floor(Date.now() / 1000) + Number(session.expires_in || 3600);
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_at: expiresAt,
      user: session.user || null
    }));
  }

  function setSyncStatus(text, tone = 'muted') {
    const badge = document.getElementById('syncStatusBadge');
    const metaEl = document.getElementById('syncLastMeta');
    const meta = App.getSyncMeta();
    if (badge) {
      const toneClass =
        tone === 'ok'
          ? 'bg-iosGreen/15 text-emerald-700 dark:text-iosGreen'
          : tone === 'warn'
            ? 'bg-iosOrange/20 text-iosOrange'
            : tone === 'err'
              ? 'bg-iosRed/15 text-iosRed'
              : 'bg-slate-200/80 dark:bg-zinc-700 text-slate-600 dark:text-zinc-300';
      badge.className = `px-2.5 py-0.5 rounded-full text-[11px] font-bold ${toneClass}`;
      badge.textContent = text;
    }
    if (metaEl) {
      const synced = meta.lastSyncedAt ? new Date(meta.lastSyncedAt).toLocaleString() : 'Never';
      metaEl.textContent = `Rev ${meta.revision || 0} • ${meta.isDirty ? 'Unsaved local edits' : 'Clean'} • Last sync: ${synced}`;
    }
  }

  async function refreshSessionIfNeeded() {
    const cfg = getConfig();
    const sess = getSession();
    if (!cfg.url || !cfg.anonKey || !sess || !sess.refresh_token) return sess;

    const nowSec = Math.floor(Date.now() / 1000);
    if (sess.access_token && sess.expires_at && sess.expires_at - nowSec > 90) {
      return sess;
    }

    const res = await fetch(`${cfg.url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.anonKey
      },
      body: JSON.stringify({ refresh_token: sess.refresh_token })
    });
    if (!res.ok) {
      if (res.status === 400 || res.status === 401) {
        saveSession(null);
        syncToolsUI();
        throw new Error('Session expired — please sign in again.');
      }
      return sess;
    }
    const data = await res.json();
    saveSession(data);
    return getSession();
  }

  async function signInWithPassword(email, password) {
    const cfg = getConfig();
    if (!cfg.url || !cfg.anonKey) {
      throw new Error('Enter your Supabase Project URL and anon key first.');
    }
    const res = await fetch(`${cfg.url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.anonKey
      },
      body: JSON.stringify({ email: email.trim(), password })
    });
    const data = await res.json();
    if (!res.ok || !data.access_token) {
      throw new Error(data.error_description || data.msg || 'Sign-in failed.');
    }
    saveSession(data);
    App.updateSyncMeta({ email: data.user?.email || email.trim(), deviceId: getDeviceId() });
    await App.persistAllToDB({ markDirty: false });
    syncToolsUI();
    await syncNow({ reason: 'login' });
  }

  async function signOut() {
    const cfg = getConfig();
    const sess = getSession();
    if (cfg.url && cfg.anonKey && sess?.access_token) {
      fetch(`${cfg.url}/auth/v1/logout`, {
        method: 'POST',
        headers: {
          apikey: cfg.anonKey,
          Authorization: `Bearer ${sess.access_token}`
        }
      }).catch(() => {});
    }
    saveSession(null);
    syncToolsUI();
    App.showToast('Signed out of cloud sync');
  }

  async function fetchRemoteRow() {
    const cfg = getConfig();
    const sess = await refreshSessionIfNeeded();
    if (!cfg.url || !cfg.anonKey || !sess?.access_token || !sess?.user?.id) {
      return null;
    }
    const endpoint = `${cfg.url}/rest/v1/user_backups?user_id=eq.${encodeURIComponent(sess.user.id)}&select=user_id,payload,revision,updated_at,device_id`;
    const res = await fetch(endpoint, {
      headers: {
        apikey: cfg.anonKey,
        Authorization: `Bearer ${sess.access_token}`
      }
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Cloud read failed (${res.status}): ${errText}`);
    }
    const rows = await res.json();
    return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  }

  async function buildSyncPayload() {
    const yr = Number(state.viewingYear);
    const cross = { ...(state.crossYearRecords || {}) };
    cross[yr] = state.records || {};
    const yearsMap = {};
    if (typeof App.idbGetAll === 'function' && App.STORE_YEARS) {
      const allYearDocs = await App.idbGetAll(App.STORE_YEARS);
      (allYearDocs || []).forEach((yd) => {
        if (!yd || yd.year === undefined) return;
        const yNum = Number(yd.year);
        yearsMap[yNum] = {
          records: yd.records || {},
          replacements: (yd.replacements && !Array.isArray(yd.replacements)) ? yd.replacements : {},
          payments: (yd.payments && typeof yd.payments === 'object') ? yd.payments : {}
        };
      });
    }
    yearsMap[yr] = {
      records: state.records || {},
      replacements: state.replacements || {},
      payments: state.payments || {}
    };
    return {
      version: 11,
      appTitle: state.appTitle,
      activeYear: Number(state.activeYear),
      viewingYear: yr,
      archivedYears: state.archivedYears,
      gradeFees: state.gradeFees,
      students: state.students,
      records: state.records,
      crossYearRecords: cross,
      yearsMap,
      replacements: state.replacements,
      payments: state.payments
    };
  }

  async function pushRemoteRow(nextRevision) {
    const cfg = getConfig();
    const sess = await refreshSessionIfNeeded();
    if (!cfg.url || !cfg.anonKey || !sess?.access_token || !sess?.user?.id) return;

    const nowISO = new Date().toISOString();
    const deviceId = getDeviceId();
    const row = {
      user_id: sess.user.id,
      payload: await buildSyncPayload(),
      revision: Number(nextRevision),
      updated_at: nowISO,
      device_id: deviceId
    };

    const res = await fetch(`${cfg.url}/rest/v1/user_backups?on_conflict=user_id`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.anonKey,
        Authorization: `Bearer ${sess.access_token}`,
        Prefer: 'resolution=merge-duplicates,return=minimal'
      },
      body: JSON.stringify(row)
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Cloud push failed (${res.status}): ${errText}`);
    }

    App.updateSyncMeta({
      revision: Number(nextRevision),
      updatedAt: nowISO,
      lastSyncedAt: nowISO,
      lastRemoteUpdatedAt: nowISO,
      isDirty: false,
      deviceId
    });
    await App.persistAllToDB({ markDirty: false });
  }

  async function applyRemotePayload(remoteRow) {
    const p = remoteRow?.payload || {};
    App.invalidateOccurrenceCache();
    App.clearUndoStack();

    if (p.appTitle) App.applyAppTitle(p.appTitle);
    if (p.activeYear) state.activeYear = Number(p.activeYear);
    if (p.viewingYear) state.viewingYear = Number(p.viewingYear);
    if (Array.isArray(p.archivedYears)) state.archivedYears = p.archivedYears;
    if (Array.isArray(p.gradeFees)) state.gradeFees = App.normalizeGradeFees(p.gradeFees);
    if (Array.isArray(p.students)) state.students = App.normalizeStudents(p.students);
    state.crossYearRecords = p.crossYearRecords && typeof p.crossYearRecords === 'object'
     ? { ...p.crossYearRecords }
     : {};
    const viewingKey = Number(state.viewingYear);
    if (p.records && typeof p.records === 'object' && Object.keys(p.records).length > 0) {
    state.records = p.records;
    state.crossYearRecords[viewingKey] = p.records;
    }  else {
    state.records = state.crossYearRecords[viewingKey] || {};
    state.crossYearRecords[viewingKey] = state.records;
    }
	
    const mapEntry = p.yearsMap?.[viewingKey];
    state.replacements = App.normalizeReplacements(mapEntry?.replacements ?? p.replacements);
    state.payments = App.normalizePayments(mapEntry?.payments ?? p.payments);
    if (p.yearsMap && typeof App.idbPut === 'function' && App.STORE_YEARS) {
      for (const [k, yd] of Object.entries(p.yearsMap)) {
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
    state.rosterMonth = `${state.viewingYear}-${App.getYearMonth(state.selectedDate).slice(5, 7)}`;

    const nowISO = new Date().toISOString();
    App.updateSyncMeta({
      revision: Number(remoteRow.revision || 0),
      updatedAt: remoteRow.updated_at || nowISO,
      lastSyncedAt: nowISO,
      lastRemoteUpdatedAt: remoteRow.updated_at || nowISO,
      isDirty: false
    });

    await App.persistAllToDB({ markDirty: false });
    App.renderAll();
  }

  function openConflictModal(remoteRow) {
    pendingConflict = remoteRow;
    const meta = App.getSyncMeta();
    const localCount = Array.isArray(state.students) ? state.students.length : 0;
    const remoteStudents = remoteRow?.payload?.students;
    const remoteCount = Array.isArray(remoteStudents) ? remoteStudents.length : 0;

    const summaryEl = document.getElementById('syncConflictSummary');
    if (summaryEl) {
      summaryEl.textContent =
        `Local (${getDeviceId()}): Rev ${meta.revision || 0}, ${localCount} students, updated ${meta.updatedAt ? new Date(meta.updatedAt).toLocaleString() : 'recently'}. ` +
        `Cloud (${remoteRow.device_id || 'other device'}): Rev ${remoteRow.revision || 0}, ${remoteCount} students, updated ${remoteRow.updated_at ? new Date(remoteRow.updated_at).toLocaleString() : 'recently'}.`;
    }

    const modal = document.getElementById('syncConflictModal');
    if (modal) {
      modal.classList.remove('hidden');
      modal.classList.add('flex');
    }
    setSyncStatus('Conflict detected', 'warn');
  }

  async function resolveConflict(choice) {
    const remoteRow = pendingConflict;
    pendingConflict = null;
    const modal = document.getElementById('syncConflictModal');
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
    }
    if (!remoteRow) return;

    if (choice === 'backup') {
      const payload = App.buildFullBackupPayload(state.viewingYear);
      App.triggerJsonDownload(payload, `fortissimo-conflict-local-${App.getTodayISO()}.json`);
      App.showToast('Downloaded local JSON backup');
      openConflictModal(remoteRow);
      return;
    }

    if (choice === 'cloud') {
      await applyRemotePayload(remoteRow);
      setSyncStatus('Synced (Cloud)', 'ok');
      App.showToast('Applied cloud version');
      return;
    }

    if (choice === 'local') {
      const nextRev = Math.max(Number(App.getSyncMeta().revision || 0), Number(remoteRow.revision || 0)) + 1;
      await pushRemoteRow(nextRev);
      setSyncStatus('Synced (Local)', 'ok');
      App.showToast('Kept this device & pushed to cloud');
    }
  }

  async function syncNow(opts = {}) {
    if (isSyncing) return;
    if (navigator.onLine === false) {
      setSyncStatus('Offline (IDB ready)', 'muted');
      return;
    }

    const cfg = getConfig();
    const sess = getSession();
    if (!cfg.url || !cfg.anonKey || !sess?.access_token) {
      setSyncStatus('Not signed in', 'muted');
      return;
    }

    isSyncing = true;
    setSyncStatus('Syncing…', 'muted');

    try {
      const remoteRow = await fetchRemoteRow();
      const meta = App.getSyncMeta();
      const localRev = Number(meta.revision || 0);
      const localDirty = Boolean(meta.isDirty);

      if (!remoteRow) {
        await pushRemoteRow(Math.max(1, localRev + 1));
        setSyncStatus('Synced', 'ok');
        if (opts.reason === 'manual') App.showToast('Uploaded initial cloud backup');
        return;
      }

      const remoteRev = Number(remoteRow.revision || 0);

      if (remoteRev > localRev && localDirty) {
        openConflictModal(remoteRow);
        return;
      }

      if (remoteRev > localRev && !localDirty) {
        await applyRemotePayload(remoteRow);
        setSyncStatus('Pulled updates', 'ok');
        if (opts.reason === 'manual') App.showToast('Pulled latest cloud changes');
        return;
      }

      if (localDirty) {
        await pushRemoteRow(Math.max(localRev, remoteRev) + 1);
        setSyncStatus('Pushed changes', 'ok');
        if (opts.reason === 'manual') App.showToast('Synced local changes to cloud');
        return;
      }

      App.updateSyncMeta({
        lastSyncedAt: new Date().toISOString(),
        lastRemoteUpdatedAt: remoteRow.updated_at || ''
      });
      setSyncStatus('Up to date', 'ok');
      if (opts.reason === 'manual') App.showToast('Already up to date');
    } catch (err) {
      console.error('Sync error:', err);
      setSyncStatus('Sync error', 'err');
      if (opts.reason === 'manual') App.showToast(err.message || 'Cloud sync failed');
    } finally {
      isSyncing = false;
    }
  }

  function scheduleCloudSync() {
    const sess = getSession();
    if (!sess?.access_token) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      syncNow({ reason: 'auto' });
    }, 2500);
  }

  function syncToolsUI() {
    const cfg = getConfig();
    const sess = getSession();

    const urlInp = document.getElementById('supabaseUrlInput');
    const keyInp = document.getElementById('supabaseAnonKeyInput');
    const emailInp = document.getElementById('supabaseEmailInput');
    const signedOutBox = document.getElementById('supabaseSignedOutBox');
    const signedInBox = document.getElementById('supabaseSignedInBox');
    const signedInEmail = document.getElementById('supabaseSignedInEmail');

    if (urlInp && !urlInp.dataset.dirty) urlInp.value = cfg.url || '';
    if (keyInp && !keyInp.dataset.dirty) keyInp.value = cfg.anonKey || '';
    if (emailInp && !emailInp.dataset.dirty) emailInp.value = sess?.user?.email || App.getSyncMeta().email || '';

    if (signedOutBox && signedInBox) {
      const loggedIn = Boolean(sess?.access_token);
      signedOutBox.classList.toggle('hidden', loggedIn);
      signedInBox.classList.toggle('hidden', !loggedIn);
    }
    if (signedInEmail) {
      signedInEmail.textContent = sess?.user?.email || App.getSyncMeta().email || 'Signed in';
    }

    if (!sess?.access_token) {
      setSyncStatus('Not signed in', 'muted');
    } else if (App.getSyncMeta().isDirty) {
      setSyncStatus('Pending push', 'warn');
    } else {
      setSyncStatus('Connected', 'ok');
    }
  }

  function initCloudSync() {
    syncToolsUI();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        syncNow({ reason: 'resume' });
      }
    });
    window.addEventListener('online', () => {
      syncNow({ reason: 'online' });
    });
    setTimeout(() => {
      syncNow({ reason: 'boot' });
    }, 600);
  }

  Object.assign(App, {
    getDeviceId,
    getConfig,
    saveConfig,
    getSession,
    signInWithPassword,
    signOut,
    syncNow,
    scheduleCloudSync,
    syncToolsUI,
    resolveConflict,
    initCloudSync
  });
})(window.App = window.App || {});
