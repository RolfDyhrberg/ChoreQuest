import { buildReminderSlots, GoogleCalendarStore } from './calendarApi.js';
import { playCheckSound, spawnConfetti, spawnFloatingPoints } from './celebration.js';
import {
  computeStats,
  computeWeeklyHistory,
  formatLastCompleted,
  getActiveOverdueOccurrences
} from './gamification.js';
import {
  createSampleTemplateJson,
  exportChoresToCsv,
  exportChoresToJson,
  parseImportedChores
} from './importExport.js';
import { loadSettings, localStore, saveSettings } from './localStore.js';
import {
  addDays,
  alignStartDate,
  describeSchedule,
  diffDays,
  formatRelativeDate,
  formatShortDate,
  generateIcs,
  getDayCode,
  getNextOccurrence,
  getTodayKey,
  getWeekStartKey,
  parseDateKey,
  toDateKey
} from './recurrence.js';

const RING_CIRCUMFERENCE = 2 * Math.PI * 50; // r=50
const DEFAULT_AREAS = [
  'General',
  'Bathroom',
  'Kitchen',
  'Living Room',
  'Bedroom',
  'Laundry',
  'Outdoor'
];

const calendarStore = new GoogleCalendarStore();

const state = {
  settings: loadSettings(),
  mode: 'local', // 'local' | 'google'
  syncing: false,
  activeTab: 'today',
  todayAreaFilter: 'all',
  series: [],
  occurrences: [],
  stats: null,
  history: null,
  historyFilter: 'all', // 'all' | 'active'
  lastSyncedAt: null,
  editingChoreId: null,
  selectedDay: 'MO'
};

// DOM references
const el = {
  syncPill: document.getElementById('sync-pill'),
  syncPillText: document.getElementById('sync-pill-text'),
  btnSyncNow: document.getElementById('btn-sync-now'),
  btnSound: document.getElementById('btn-sound'),
  btnTheme: document.getElementById('btn-theme'),
  btnSettings: document.getElementById('btn-settings'),
  btnAddChore: document.getElementById('btn-add-chore'),
  fabAdd: document.getElementById('fab-add'),

  ringFill: document.getElementById('ring-fill'),
  ringPercent: document.getElementById('ring-percent'),
  weeklyScore: document.getElementById('weekly-score'),
  weeklyGoalLabel: document.getElementById('weekly-goal-label'),
  weeklyPenaltyBadge: document.getElementById('weekly-penalty-badge'),
  goalBarFill: document.getElementById('goal-bar-fill'),
  todaySummary: document.getElementById('today-summary'),
  streakCount: document.getElementById('streak-count'),
  streakBest: document.getElementById('streak-best'),
  weekStrip: document.getElementById('week-strip'),

  reconnectBanner: document.getElementById('reconnect-banner'),
  btnReconnect: document.getElementById('btn-reconnect'),

  badgeToday: document.getElementById('badge-today'),
  badgeManage: document.getElementById('badge-manage'),
  mainContent: document.getElementById('main-content'),

  toast: document.getElementById('toast'),
  toastMessage: document.getElementById('toast-message'),
  toastAction: document.getElementById('toast-action'),

  // Chore modal
  choreModal: document.getElementById('chore-modal'),
  choreModalTitle: document.getElementById('chore-modal-title'),
  choreForm: document.getElementById('chore-form'),
  choreId: document.getElementById('chore-id'),
  choreTitle: document.getElementById('chore-title'),
  choreCategory: document.getElementById('chore-category'),
  categoryCombobox: document.getElementById('category-combobox'),
  btnCategoryToggle: document.getElementById('btn-category-toggle'),
  categoryDropdown: document.getElementById('category-dropdown'),
  chorePoints: document.getElementById('chore-points'),
  scheduleType: document.getElementById('schedule-type'),
  scheduleInterval: document.getElementById('schedule-interval'),
  scheduleIntervalUnit: document.getElementById('schedule-interval-unit'),
  scheduleNth: document.getElementById('schedule-nth'),
  scheduleMonthday: document.getElementById('schedule-monthday'),
  optIntervalRow: document.getElementById('opt-interval-row'),
  optNthRow: document.getElementById('opt-nth-row'),
  optWeekdayRow: document.getElementById('opt-weekday-row'),
  optMonthdayRow: document.getElementById('opt-monthday-row'),
  schedulePreview: document.getElementById('schedule-preview'),
  choreStartDateLabel: document.getElementById('chore-start-date-label'),
  choreStartDate: document.getElementById('chore-start-date'),
  btnDeleteChore: document.getElementById('btn-delete-chore'),
  btnSaveChore: document.getElementById('btn-save-chore'),

  // Settings modal
  settingsModal: document.getElementById('settings-modal'),
  settingClientId: document.getElementById('setting-client-id'),
  settingReminderEnabled: document.getElementById('setting-reminder-enabled'),
  settingReminderTime: document.getElementById('setting-reminder-time'),
  settingReminderRepeat: document.getElementById('setting-reminder-repeat'),
  settingReminderUntil: document.getElementById('setting-reminder-until'),
  reminderSchedulePreview: document.getElementById('reminder-schedule-preview'),
  settingWeeklyGoal: document.getElementById('setting-weekly-goal'),
  settingTheme: document.getElementById('setting-theme'),
  settingSound: document.getElementById('setting-sound'),
  btnGoogleConnect: document.getElementById('btn-google-connect'),
  btnGoogleDisconnect: document.getElementById('btn-google-disconnect'),
  btnMigrateLocal: document.getElementById('btn-migrate-local'),
  importExportSection: document.getElementById('import-export-section'),
  btnExportJson: document.getElementById('btn-export-json'),
  btnExportCsv: document.getElementById('btn-export-csv'),
  btnExportIcs: document.getElementById('btn-export-ics'),
  importMode: document.getElementById('import-mode'),
  importFileInput: document.getElementById('import-file-input'),
  btnImportFile: document.getElementById('btn-import-file'),
  btnDownloadTemplate: document.getElementById('btn-download-template'),
  importPasteInput: document.getElementById('import-paste-input'),
  btnImportPaste: document.getElementById('btn-import-paste'),
  importStatus: document.getElementById('import-status'),
  currentOriginCode: document.getElementById('current-origin-code'),
  clearHistoryModal: document.getElementById('clear-history-modal'),
  clearHistorySummary: document.getElementById('clear-history-summary'),
  btnConfirmClearHistory: document.getElementById('btn-confirm-clear-history'),
  historyTooltip: document.getElementById('history-tooltip')
};

let toastTimer = null;
let toastCallback = null;

// --- Initialization ---

async function init() {
  applyTheme(state.settings.theme);
  renderHeaderIcons();
  bindEvents();
  registerServiceWorker();

  calendarStore.configure({
    clientId: state.settings.googleClientId,
    calendarId: state.settings.calendarId
  });

  if (calendarStore.isConfigured() && calendarStore.hasValidToken()) {
    state.mode = 'google';
    await refreshData();
  } else {
    state.mode = 'local';
    if (calendarStore.isConfigured()) {
      el.reconnectBanner.classList.remove('hidden');
    }
    await refreshData();
  }
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

// --- Theme & Sound ---

function applyTheme(theme) {
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const resolved = theme === 'auto' ? (prefersDark ? 'dark' : 'light') : theme;
  document.documentElement.dataset.theme = resolved;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', resolved === 'dark' ? '#0b1120' : '#10b981');
}

function renderHeaderIcons() {
  const isDark = document.documentElement.dataset.theme === 'dark';
  el.btnTheme.innerHTML = isDark
    ? `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`
    : `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;

  el.btnSound.innerHTML = state.settings.soundEnabled
    ? `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`
    : `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;
}

// --- Data Sync ---

async function syncDailyNotifications({ notifyErrors = false } = {}) {
  if (state.mode !== 'google') return;
  try {
    await calendarStore.syncDailyNotifications({
      occurrences: state.occurrences,
      todayKey: getTodayKey(),
      enabled: state.settings.dailyReminderEnabled !== false,
      time: state.settings.dailyReminderTime || '09:00',
      repeatHours: Number(state.settings.dailyReminderRepeatHours) || 0,
      untilTime: state.settings.dailyReminderUntil || '22:00'
    });
  } catch (err) {
    if (err.message === 'TOKEN_EXPIRED') {
      el.reconnectBanner.classList.remove('hidden');
      if (notifyErrors) showToast('Google session expired. Please reconnect.');
    } else if (notifyErrors) {
      showToast(err.message || 'Could not update daily notification');
    }
  }
}

function mergeAreaLists(primary = [], secondary = []) {
  const seen = new Set();
  const out = [];
  for (const list of [primary, secondary]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const clean = String(item || '').trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(clean);
      }
    }
  }
  return out;
}

function getSyncedSettingsPayload(settings = state.settings) {
  return {
    weeklyGoal: Number(settings.weeklyGoal) || 200,
    dailyReminderEnabled: settings.dailyReminderEnabled !== false,
    dailyReminderTime: settings.dailyReminderTime || '09:00',
    dailyReminderRepeatHours: Number(settings.dailyReminderRepeatHours) || 0,
    dailyReminderUntil: settings.dailyReminderUntil || '22:00',
    customAreas: Array.isArray(settings.customAreas) ? settings.customAreas : [],
    updatedAt: Number(settings.settingsUpdatedAt) || Date.now()
  };
}

async function pushSyncedSettings({ notifyErrors = false } = {}) {
  if (state.mode !== 'google') return;
  try {
    await calendarStore.saveSettings(getSyncedSettingsPayload());
  } catch (err) {
    if (err.message === 'TOKEN_EXPIRED') {
      el.reconnectBanner.classList.remove('hidden');
      if (notifyErrors) showToast('Google session expired. Please reconnect.');
    } else if (notifyErrors) {
      showToast(err.message || 'Could not sync settings to Google Calendar');
    }
  }
}

async function reconcileRemoteSettings(remoteSettings) {
  const localUpdatedAt = Number(state.settings.settingsUpdatedAt) || 0;

  if (!remoteSettings) {
    // Existing or brand-new calendar has no synced settings yet — seed it from this device
    const stamped = localUpdatedAt || Date.now();
    if (!localUpdatedAt) {
      state.settings = saveSettings({ settingsUpdatedAt: stamped });
    }
    await pushSyncedSettings();
    return;
  }

  const remoteUpdatedAt = Number(remoteSettings.updatedAt) || 0;

  if (remoteUpdatedAt > localUpdatedAt) {
    const mergedAreas = mergeAreaLists(remoteSettings.customAreas, state.settings.customAreas);
    const hasExtraLocalAreas = mergedAreas.length > (remoteSettings.customAreas || []).length;
    const nextStamp = hasExtraLocalAreas
      ? Math.max(Date.now(), remoteUpdatedAt + 1)
      : remoteUpdatedAt;

    state.settings = saveSettings({
      ...(remoteSettings.weeklyGoal !== undefined ? { weeklyGoal: remoteSettings.weeklyGoal } : {}),
      ...(remoteSettings.dailyReminderEnabled !== undefined
        ? { dailyReminderEnabled: remoteSettings.dailyReminderEnabled }
        : {}),
      ...(remoteSettings.dailyReminderTime !== undefined
        ? { dailyReminderTime: remoteSettings.dailyReminderTime }
        : {}),
      ...(remoteSettings.dailyReminderRepeatHours !== undefined
        ? { dailyReminderRepeatHours: remoteSettings.dailyReminderRepeatHours }
        : {}),
      ...(remoteSettings.dailyReminderUntil !== undefined
        ? { dailyReminderUntil: remoteSettings.dailyReminderUntil }
        : {}),
      customAreas: mergedAreas,
      settingsUpdatedAt: nextStamp
    });

    if (!el.settingsModal.classList.contains('hidden')) {
      syncSettingsModalFields();
    }

    if (hasExtraLocalAreas) {
      await pushSyncedSettings();
    }
    return;
  }

  if (localUpdatedAt > remoteUpdatedAt) {
    const mergedAreas = mergeAreaLists(state.settings.customAreas, remoteSettings.customAreas);
    if (mergedAreas.length > (state.settings.customAreas || []).length) {
      state.settings = saveSettings({ customAreas: mergedAreas });
    }
    await pushSyncedSettings();
  }
}

async function refreshData() {
  const todayKey = getTodayKey();

  if (state.mode === 'google') {
    setSyncing(true);
    try {
      const result = await calendarStore.fetchAll(todayKey);
      if (result.calendarId && result.calendarId !== state.settings.calendarId) {
        state.settings = saveSettings({ calendarId: result.calendarId });
      }
      await reconcileRemoteSettings(result.remoteSettings);
      state.series = result.series;
      state.occurrences = result.occurrences;
      state.lastSyncedAt = new Date();
      el.reconnectBanner.classList.add('hidden');
      await syncDailyNotifications();
    } catch (err) {
      if (err.message === 'TOKEN_EXPIRED') {
        state.mode = 'local';
        el.reconnectBanner.classList.remove('hidden');
        const local = localStore.getAll(todayKey);
        state.series = local.series;
        state.occurrences = local.occurrences;
      } else {
        showToast(err.message || 'Calendar sync failed');
      }
    } finally {
      setSyncing(false);
    }
  } else {
    const local = localStore.getAll(todayKey);
    state.series = local.series;
    state.occurrences = local.occurrences;
  }

  recomputeAndRender();
}

function setSyncing(flag) {
  state.syncing = flag;
  el.btnSyncNow.classList.toggle('spinning', flag);
  renderSyncStatus();
}

function renderSyncStatus() {
  const connected = state.mode === 'google';
  el.syncPill.classList.toggle('connected', connected && !state.syncing);
  el.syncPill.classList.toggle('syncing', state.syncing);
  el.btnSyncNow.classList.toggle('hidden', !connected);

  if (state.syncing) {
    el.syncPillText.textContent = 'Syncing Google Calendar…';
  } else if (connected) {
    const time = state.lastSyncedAt
      ? state.lastSyncedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '';
    el.syncPillText.textContent = time ? `Google Calendar · ${time}` : 'Google Calendar · Synced';
  } else if (calendarStore.isConfigured()) {
    el.syncPillText.textContent = 'Calendar disconnected · Tap to reconnect';
  } else {
    el.syncPillText.textContent = 'Local preview · Connect Google Calendar';
  }
}

// --- Rendering ---

function recomputeAndRender(animateScore = false) {
  const todayKey = getTodayKey();
  state.stats = computeStats(state.occurrences, todayKey, state.settings.weeklyGoal);

  renderSyncStatus();
  renderStats(animateScore);
  renderTabs();
  renderActiveView();
}

function renderStats(animateScore = false) {
  const s = state.stats;

  // Completion Ring
  const offset = RING_CIRCUMFERENCE * (1 - s.weekPercent / 100);
  el.ringFill.style.strokeDashoffset = String(offset);
  el.ringPercent.textContent = `${s.weekPercent}%`;

  // Weekly score (earned minus overdue penalties)
  el.weeklyScore.textContent = String(s.weeklyScore);
  el.weeklyScore.classList.toggle('is-negative', s.weeklyScore < 0);
  el.weeklyGoalLabel.textContent = `/ ${s.weeklyGoal} pts`;
  el.goalBarFill.style.width = `${s.weeklyGoalPercent}%`;

  if (s.weeklyPenalty > 0) {
    el.weeklyPenaltyBadge.textContent = `-${s.weeklyPenalty} penalty`;
    el.weeklyPenaltyBadge.title = `${s.weeklyEarned} pts earned − ${s.weeklyPenalty} pts overdue penalty this week`;
    el.weeklyPenaltyBadge.classList.remove('hidden');
  } else {
    el.weeklyPenaltyBadge.classList.add('hidden');
  }

  if (animateScore) {
    el.weeklyScore.classList.remove('pop');
    void el.weeklyScore.offsetWidth;
    el.weeklyScore.classList.add('pop');
    setTimeout(() => el.weeklyScore.classList.remove('pop'), 350);
  }

  // Today summary
  const remainingToday = s.todayTotal - s.todayDone;
  if (s.overdueCount > 0 && remainingToday > 0) {
    el.todaySummary.textContent = `${s.todayDone}/${s.todayTotal} today · ${s.overdueCount} overdue`;
  } else if (s.overdueCount > 0) {
    el.todaySummary.textContent = `${s.overdueCount} overdue chore${s.overdueCount === 1 ? '' : 's'}`;
  } else if (s.todayTotal === 0) {
    el.todaySummary.textContent = 'No chores due today';
  } else if (remainingToday === 0) {
    el.todaySummary.textContent = `All ${s.todayTotal} chores done today!`;
  } else {
    el.todaySummary.textContent = `${s.todayDone} of ${s.todayTotal} due today`;
  }

  // Streak
  el.streakCount.textContent = `${s.currentStreak}d`;
  el.streakBest.textContent = `best ${s.bestStreak}d`;

  // 7-day strip
  el.weekStrip.innerHTML = s.weekDays
    .map((day) => {
      const checkIcon =
        day.status === 'complete'
          ? `<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5L6.5 11.5L12.5 4.5"/></svg>`
          : '';
      const tip =
        day.total > 0
          ? `${formatShortDate(day.dateKey)}: ${day.done}/${day.total} done`
          : day.isFuture
            ? `${formatShortDate(day.dateKey)}: No tasks scheduled`
            : day.dayStreak > 0
              ? `${formatShortDate(day.dateKey)}: No tasks · Streak kept (${day.dayStreak}d)`
              : `${formatShortDate(day.dateKey)}: No tasks`;
      return `
        <div class="day-cell status-${day.status} ${day.isToday ? 'is-today' : ''}" title="${escapeHtml(tip)}">
          <span>${day.label}</span>
          <span class="day-dot">${checkIcon}</span>
        </div>
      `;
    })
    .join('');
}

function isOneTimeResolved(chore) {
  if (chore.schedule?.type !== 'once') return false;
  const occ = state.occurrences.find((o) => o.seriesId === chore.id);
  if (occ) return Boolean(occ.completed || occ.skipped);
  return Boolean(chore.completed || chore.skipped);
}

function getVisibleSeries() {
  return state.series.filter((c) => !isOneTimeResolved(c));
}

function renderTabs() {
  const s = state.stats;
  const actionNeeded = s.todayPending + s.overdueCount;
  el.badgeToday.textContent = String(actionNeeded);
  el.badgeToday.classList.toggle('hidden', actionNeeded === 0);
  el.badgeManage.textContent = String(getVisibleSeries().length);

  document.querySelectorAll('.tab').forEach((btn) => {
    const active = btn.dataset.tab === state.activeTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
}

function renderActiveView() {
  hideHistoryTooltip();
  if (state.activeTab === 'today') {
    renderTodayView();
  } else if (state.activeTab === 'upcoming') {
    renderUpcomingView();
  } else if (state.activeTab === 'history') {
    renderHistoryView();
  } else {
    renderManageView();
  }
}

function isActionedToday(timestamp, todayKey) {
  if (!timestamp) return false;
  const d = new Date(timestamp);
  return !Number.isNaN(d.getTime()) && toDateKey(d) === todayKey;
}

function renderLastDoneMeta(seriesId, todayKey, prefix = '') {
  const lastDateKey = state.stats?.lastCompleted.get(seriesId) || null;
  const label = formatLastCompleted(lastDateKey, todayKey);
  const titleAttr = lastDateKey
    ? ` title="Last completed on ${escapeHtml(formatShortDate(lastDateKey))}"`
    : '';
  return `<span class="meta-last-done"${titleAttr}>${prefix}${escapeHtml(label)}</span>`;
}

function normalizeArea(area) {
  const trimmed = String(area || '').trim();
  return trimmed || 'General';
}

function getAvailableAreas() {
  const seen = new Set();
  const list = [];
  const add = (name) => {
    const clean = normalizeArea(name);
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      list.push(clean);
    }
  };

  for (const area of DEFAULT_AREAS) add(area);
  for (const area of state.settings.customAreas || []) add(area);
  for (const chore of state.series) {
    if (chore.category) add(chore.category);
  }
  return list;
}

function rememberCustomArea(area) {
  const clean = normalizeArea(area);
  const existing = getAvailableAreas();
  const matched = existing.find((a) => a.toLowerCase() === clean.toLowerCase());
  if (matched) {
    // Still ensure custom areas not in DEFAULT_AREAS stay persisted in settings
    if (
      !DEFAULT_AREAS.some((a) => a.toLowerCase() === matched.toLowerCase()) &&
      !(state.settings.customAreas || []).some((a) => a.toLowerCase() === matched.toLowerCase())
    ) {
      const nextCustom = [...(state.settings.customAreas || []), matched];
      state.settings = saveSettings({ customAreas: nextCustom, settingsUpdatedAt: Date.now() });
      pushSyncedSettings();
    }
    return matched;
  }

  const nextCustom = [...(state.settings.customAreas || []), clean];
  state.settings = saveSettings({ customAreas: nextCustom, settingsUpdatedAt: Date.now() });
  pushSyncedSettings();
  return clean;
}

function renderTodayView() {
  const todayKey = getTodayKey();
  const allOverdue = getActiveOverdueOccurrences(state.occurrences, todayKey);
  const allDueToday = state.occurrences.filter(
    (o) => o.dateKey === todayKey && !o.completed && !o.skipped
  );
  const allDoneToday = state.occurrences.filter(
    (o) =>
      o.completed &&
      (o.dateKey === todayKey || (o.dateKey < todayKey && isActionedToday(o.completedAt, todayKey)))
  );
  const allSkippedToday = state.occurrences.filter(
    (o) =>
      o.skipped &&
      (o.dateKey === todayKey || (o.dateKey < todayKey && isActionedToday(o.skippedAt, todayKey)))
  );

  const allTodayItems = [...allOverdue, ...allDueToday, ...allDoneToday, ...allSkippedToday];

  if (allTodayItems.length === 0) {
    state.todayAreaFilter = 'all';
    const upcomingNext = state.occurrences.find(
      (o) => o.dateKey > todayKey && !o.completed && !o.skipped
    );
    const nextHint = upcomingNext
      ? `Next up: <strong>${escapeHtml(upcomingNext.title)}</strong> on ${escapeHtml(formatShortDate(upcomingNext.dateKey))}.`
      : 'Add your first recurring chore to start building your streak.';

    el.mainContent.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">✨</div>
        <h3>Clear day!</h3>
        <p>${nextHint}</p>
        <button class="btn btn-primary" data-action="open-new" type="button">Add a Chore</button>
      </div>
    `;
    return;
  }

  // Build room/area filter chips from today's tasks
  const areaStats = new Map();
  for (const occ of allTodayItems) {
    const area = normalizeArea(occ.category);
    const key = area.toLowerCase();
    if (!areaStats.has(key)) {
      areaStats.set(key, { label: area, pending: 0, total: 0 });
    }
    const entry = areaStats.get(key);
    entry.total++;
    if (!occ.completed && !occ.skipped) {
      entry.pending++;
    }
  }

  const activeFilterKey =
    state.todayAreaFilter !== 'all' ? state.todayAreaFilter.toLowerCase() : 'all';
  if (activeFilterKey !== 'all' && !areaStats.has(activeFilterKey)) {
    state.todayAreaFilter = 'all';
  }

  const isFiltered = state.todayAreaFilter !== 'all';
  const activeAreaLabel = isFiltered
    ? areaStats.get(state.todayAreaFilter.toLowerCase())?.label || state.todayAreaFilter
    : '';
  const matchesArea = (occ) =>
    !isFiltered || normalizeArea(occ.category).toLowerCase() === state.todayAreaFilter.toLowerCase();

  const overdue = allOverdue.filter(matchesArea);
  const dueToday = allDueToday.filter(matchesArea);
  const doneToday = allDoneToday.filter(matchesArea);
  const skippedToday = allSkippedToday.filter(matchesArea);

  const totalPendingAll = allOverdue.length + allDueToday.length;
  const sortedAreas = Array.from(areaStats.values()).sort((a, b) => {
    if (b.pending !== a.pending) return b.pending - a.pending;
    return a.label.localeCompare(b.label);
  });

  const areaPillsHtml = sortedAreas
    .map((a) => {
      const selected = isFiltered && a.label.toLowerCase() === state.todayAreaFilter.toLowerCase();
      const countBadge =
        a.pending > 0
          ? `<span class="area-pill-count">${a.pending}</span>`
          : `<span class="area-pill-done" aria-label="All done">✓</span>`;
      return `
        <button
          class="area-pill ${selected ? 'active' : ''}"
          data-action="filter-today-area"
          data-area="${escapeHtml(a.label)}"
          type="button"
          aria-pressed="${selected}"
        >
          <span>${escapeHtml(a.label)}</span>
          ${countBadge}
        </button>
      `;
    })
    .join('');

  let html = `
    <div class="area-filter-bar" role="group" aria-label="Filter today's tasks by room area">
      <button
        class="area-pill ${!isFiltered ? 'active' : ''}"
        data-action="filter-today-area"
        data-area="all"
        type="button"
        aria-pressed="${!isFiltered}"
      >
        <span>All areas</span>
        ${totalPendingAll > 0 ? `<span class="area-pill-count">${totalPendingAll}</span>` : ''}
      </button>
      ${areaPillsHtml}
    </div>
  `;

  if (overdue.length > 0) {
    html += renderSection('Overdue', overdue, { isOverdue: true });
  }

  if (dueToday.length > 0) {
    html += renderSection('Due Today', dueToday);
  } else if (overdue.length === 0 && (doneToday.length > 0 || skippedToday.length > 0)) {
    const allCompleted = doneToday.length > 0 && skippedToday.length === 0;
    const otherPending = totalPendingAll - (overdue.length + dueToday.length);
    const titleText = isFiltered
      ? allCompleted
        ? `All ${activeAreaLabel} chores done!`
        : `Nothing left in ${activeAreaLabel}`
      : allCompleted
        ? 'All chores done for today!'
        : 'Nothing left for today';
    const subText = isFiltered
      ? otherPending > 0
        ? `${otherPending} chore${otherPending === 1 ? '' : 's'} remaining in other areas.`
        : 'All areas are clear for today!'
      : allCompleted
        ? 'Your streak is safe. Enjoy your clean space.'
        : 'Remaining chores were skipped (no points or streak added).';
    const showAllBtn =
      isFiltered && otherPending > 0
        ? `<button class="btn btn-secondary btn-sm" data-action="filter-today-area" data-area="all" type="button" style="margin-top: 10px;">Show all areas (${otherPending} left)</button>`
        : '';

    html += `
      <div class="empty-state" style="margin-bottom: 18px; padding: 26px 18px;">
        <div class="empty-icon">${allCompleted ? '🎉' : '✅'}</div>
        <h3>${escapeHtml(titleText)}</h3>
        <p>${escapeHtml(subText)}</p>
        ${showAllBtn}
      </div>
    `;
  }

  if (doneToday.length > 0) {
    html += renderSection(`Completed Today (${doneToday.length})`, doneToday);
  }

  if (skippedToday.length > 0) {
    html += renderSection(`Skipped Today (${skippedToday.length})`, skippedToday);
  }

  el.mainContent.innerHTML = html;
}

function renderUpcomingView() {
  const todayKey = getTodayKey();
  const seenSeries = new Set();
  const upcoming = [];

  for (const occ of state.occurrences) {
    if (occ.dateKey <= todayKey) continue;
    if (seenSeries.has(occ.seriesId)) continue;

    // Show the next incomplete/unskipped instance, or one completed/skipped today so feedback stays visible
    const completedToday = occ.completed && isActionedToday(occ.completedAt, todayKey);
    const skippedToday = occ.skipped && isActionedToday(occ.skippedAt, todayKey);
    if (occ.completed && !completedToday) continue;
    if (occ.skipped && !skippedToday) continue;

    seenSeries.add(occ.seriesId);
    upcoming.push(occ);
  }

  if (upcoming.length === 0) {
    el.mainContent.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📅</div>
        <h3>No upcoming chores in the next 45 days</h3>
        <p>Create recurring chores and they'll appear here automatically.</p>
        <button class="btn btn-primary" data-action="open-new" type="button">Add a Chore</button>
      </div>
    `;
    return;
  }

  // Group by dateKey
  const groups = new Map();
  for (const occ of upcoming) {
    if (!groups.has(occ.dateKey)) groups.set(occ.dateKey, []);
    groups.get(occ.dateKey).push(occ);
  }

  let html = '';
  for (const [dateKey, items] of groups.entries()) {
    const days = diffDays(todayKey, dateKey);
    const shortDate = formatShortDate(dateKey);
    const subtitle = `(in ${days} ${days === 1 ? 'day' : 'days'})`;
    html += renderSection(shortDate, items, { showDate: false, subtitle });
  }

  el.mainContent.innerHTML = html;
}

function renderManageView() {
  const visibleSeries = getVisibleSeries();
  if (visibleSeries.length === 0) {
    el.mainContent.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🧹</div>
        <h3>No chores yet</h3>
        <p>Add recurring chores like "every 3rd Monday" or one-time tasks and let Google Calendar remind you.</p>
        <button class="btn btn-primary" data-action="open-new" type="button">Create First Chore</button>
      </div>
    `;
    return;
  }

  const todayKey = getTodayKey();
  const cards = visibleSeries
    .map((chore) => {
      const isOnce = chore.schedule?.type === 'once';
      const nextDate = isOnce ? chore.startDate : getNextOccurrence(chore, todayKey);
      const choreStreak = state.stats?.choreStreaks.get(chore.id) || 0;
      const dateLabel = nextDate
        ? `<span>${isOnce ? 'Due' : 'Next'}: ${escapeHtml(formatShortDate(nextDate))}</span>`
        : '';

      return `
        <article class="chore-card">
          <div class="chore-info">
            <div class="chore-title">${escapeHtml(chore.title)}</div>
            <div class="chore-meta">
              <span class="pill pill-pts">+${chore.points} pts</span>
              <span class="pill">${escapeHtml(chore.category || 'General')}</span>
              ${isOnce ? `<span class="pill">One-time</span>` : ''}
              ${choreStreak > 0 ? `<span class="pill pill-streak">🔥 ${choreStreak}</span>` : ''}
              ${!isOnce ? `<span>${escapeHtml(describeSchedule(chore.schedule))}</span>` : ''}
              ${dateLabel ? `<span>· </span>${dateLabel}` : ''}
              ${renderLastDoneMeta(chore.id, todayKey, '· ')}
            </div>
          </div>
          <div class="chore-actions">
            <button class="icon-btn" data-action="edit-series" data-id="${escapeHtml(chore.id)}" type="button" title="Edit chore" aria-label="Edit ${escapeHtml(chore.title)}">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
              </svg>
            </button>
          </div>
        </article>
      `;
    })
    .join('');

  el.mainContent.innerHTML = `
    <section class="section-group">
      <div class="section-header">
        <h2 class="section-title">All Chores (${visibleSeries.length})</h2>
        <button class="btn btn-ghost btn-sm" data-action="open-import-export" type="button">Import / Export</button>
      </div>
      <div class="chore-list">${cards}</div>
    </section>
  `;
}

function formatWeekRangeLabel(weekStartKey, weekEndKey, currentYear) {
  const s = parseDateKey(weekStartKey);
  const e = parseDateKey(weekEndKey);
  const sm = s.toLocaleDateString(undefined, { month: 'short' });
  const em = e.toLocaleDateString(undefined, { month: 'short' });
  const base =
    s.getMonth() === e.getMonth()
      ? `${sm} ${s.getDate()}–${e.getDate()}`
      : `${sm} ${s.getDate()} – ${em} ${e.getDate()}`;
  return e.getFullYear() !== currentYear ? `${base} '${String(e.getFullYear()).slice(-2)}` : base;
}

function renderHistoryView() {
  const todayKey = getTodayKey();
  const currentYear = parseDateKey(todayKey).getFullYear();
  const history = computeWeeklyHistory(state.occurrences, todayKey, state.settings.weeklyGoal, 52);
  state.history = history;

  const { weeks, summary } = history;
  const maxWeekScore = weeks.reduce((acc, w) => Math.max(acc, w.score), 0);
  const chartScaleMax = Math.max(summary.weeklyGoal * 1.2, maxWeekScore, 20);
  const goalLinePct = Math.min(96, Math.round((summary.weeklyGoal / chartScaleMax) * 100));

  // Build 52-week vertical bars (oldest -> newest)
  const barsHtml = weeks
    .map((w) => {
      const barPct = w.score > 0 ? Math.max(5, Math.min(100, Math.round((w.score / chartScaleMax) * 100))) : 0;
      const cls = !w.hasActivity
        ? 'bar-empty'
        : w.score < 0
          ? 'bar-negative'
          : w.goalMet
            ? 'bar-goal'
            : w.score > 0
              ? 'bar-partial'
              : 'bar-zero';
      const heightStyle = w.score < 0 ? 'height: 10%' : barPct > 0 ? `height: ${barPct}%` : 'height: 3px';
      return `
        <button
          class="history-bar-btn ${w.isCurrentWeek ? 'is-current' : ''}"
          type="button"
          data-action="jump-week"
          data-week="${w.weekStartKey}"
          data-history-bar="${w.weekStartKey}"
          aria-label="Week of ${escapeHtml(formatWeekRangeLabel(w.weekStartKey, w.weekEndKey, currentYear))}: ${w.score} points"
        >
          <span class="history-bar ${cls}" style="${heightStyle}"></span>
        </button>
      `;
    })
    .join('');

  // Month markers across the 52-week bar chart (6 evenly spaced labels)
  const monthLabelsHtml = [0, 10, 20, 30, 40, 51]
    .map((idx) => {
      const w = weeks[idx];
      if (!w) return '';
      const d = parseDateKey(w.weekStartKey);
      const lbl =
        idx === 51
          ? 'Now'
          : d.toLocaleDateString(undefined, { month: 'short' }) +
            (d.getFullYear() !== currentYear ? ` '${String(d.getFullYear()).slice(-2)}` : '');
      return `<span>${escapeHtml(lbl)}</span>`;
    })
    .join('');

  // Newest -> oldest list of weeks
  const weeksNewestFirst = [...weeks].reverse();
  const visibleWeeks =
    state.historyFilter === 'active'
      ? weeksNewestFirst.filter((w) => w.hasActivity || w.isCurrentWeek)
      : weeksNewestFirst;

  const rowsHtml = visibleWeeks
    .map((w) => {
      const rangeLabel = formatWeekRangeLabel(w.weekStartKey, w.weekEndKey, currentYear);
      const dayDotsHtml = w.days
        .map((day) => {
          const dotLabel = `${formatShortDate(day.dateKey)}: ${
            day.total === 0 ? 'No chores' : `${day.done}/${day.total} done`
          }`;
          return `
            <button
              class="history-day-dot status-${day.status} ${day.isToday ? 'is-today' : ''}"
              type="button"
              data-history-day="${day.dateKey}"
              data-week-start="${w.weekStartKey}"
              aria-label="${escapeHtml(dotLabel)}"
            ></button>
          `;
        })
        .join('');

      const streakTitle =
        w.peakStreak > 0
          ? w.streakBroken && w.endStreak < w.peakStreak
            ? `Peak ${w.peakStreak}-day streak (reset before week end; ended at ${w.endStreak}d)`
            : `Reached ${w.peakStreak}-day streak`
          : !w.hasActivity
            ? 'No active streak'
            : 'No full scheduled day completed';

      const streakHtml =
        w.peakStreak > 0
          ? `<span class="history-streak-pill ${w.streakBroken ? 'is-broken' : ''}" title="${escapeHtml(streakTitle)}">🔥 ${w.peakStreak}d</span>`
          : `<span class="history-muted" title="${escapeHtml(streakTitle)}">—</span>`;

      const scoreClass = !w.hasActivity
        ? 'is-empty'
        : w.score < 0
          ? 'is-negative'
          : w.goalMet
            ? 'is-goal'
            : '';

      const scoreText = !w.hasActivity ? '—' : `${w.score} pts`;
      const penaltyTag =
        w.penalty > 0
          ? `<span class="history-penalty-tag" title="${w.earned} earned − ${w.penalty} overdue penalty">-${w.penalty}</span>`
          : '';

      const miniBarHtml = w.hasActivity
        ? `<div class="history-mini-bar"><div class="history-mini-bar-fill ${w.goalMet ? 'is-goal' : ''} ${w.score < 0 ? 'is-negative' : ''}" style="width: ${w.goalPercent}%"></div></div>`
        : '';

      return `
        <div
          class="history-week-row ${w.isCurrentWeek ? 'is-current' : ''} ${!w.hasActivity && w.peakStreak === 0 ? 'is-inactive' : ''}"
          data-week-row="${w.weekStartKey}"
        >
          <div class="history-week-label">
            <span class="history-week-dates">${escapeHtml(rangeLabel)}</span>
            <span class="history-week-sub">
              W${w.isoWeek}${w.isCurrentWeek ? ' · <span class="history-now-tag">This week</span>' : w.scheduledTotal > 0 ? ` · ${w.percent}%` : ''}
            </span>
          </div>
          <div class="history-days" aria-label="Daily status Monday through Sunday">${dayDotsHtml}</div>
          <div class="history-streak-col">${streakHtml}</div>
          <div class="history-score-col">
            <div class="history-score-line">
              <span class="history-score-val ${scoreClass}">${escapeHtml(scoreText)}</span>
              ${penaltyTag}
            </div>
            ${miniBarHtml}
          </div>
        </div>
      `;
    })
    .join('');

  const bestWeekSub = summary.bestWeekStartKey
    ? formatWeekRangeLabel(summary.bestWeekStartKey, addDays(summary.bestWeekStartKey, 6), currentYear)
    : 'No active weeks yet';

  const totalScoreSub =
    summary.totalPenalty > 0
      ? `-${summary.totalPenalty} pts penalty`
      : summary.activeWeeks > 0
        ? `avg ${summary.avgActiveScore} / active wk`
        : 'Last 52 weeks';

  const weekStartKey = getWeekStartKey(todayKey);
  const pastTaskCount = state.occurrences.filter((o) => o.dateKey < weekStartKey).length;
  const hasPastSeries = state.series.some((c) => (c.startDate || '') < weekStartKey);
  const hasPastHistory = pastTaskCount > 0 || hasPastSeries;

  el.mainContent.innerHTML = `
    <section class="history-view">
      <div class="history-summary-grid">
        <div class="history-kpi">
          <span class="history-kpi-label">52-Week Score</span>
          <strong class="history-kpi-val ${summary.totalScore < 0 ? 'is-negative' : ''}">${summary.totalScore} pts</strong>
          <span class="history-kpi-sub">${escapeHtml(totalScoreSub)}</span>
        </div>
        <div class="history-kpi">
          <span class="history-kpi-label">Goals Met</span>
          <strong class="history-kpi-val">${summary.goalsMet}<span class="history-kpi-denom"> / ${summary.activeWeeks || 52}</span></strong>
          <span class="history-kpi-sub">≥ ${summary.weeklyGoal} pts/wk</span>
        </div>
        <div class="history-kpi">
          <span class="history-kpi-label">Best Week</span>
          <strong class="history-kpi-val">${summary.bestWeekStartKey ? `${summary.bestWeekScore} pts` : '—'}</strong>
          <span class="history-kpi-sub">${escapeHtml(bestWeekSub)}</span>
        </div>
        <div class="history-kpi">
          <span class="history-kpi-label">Best Streak</span>
          <strong class="history-kpi-val">${summary.bestStreak > 0 ? `🔥 ${summary.bestStreak}d` : '0d'}</strong>
          <span class="history-kpi-sub">consecutive days</span>
        </div>
      </div>

      <div class="history-chart-card">
        <div class="history-chart-head">
          <div>
            <h2 class="section-title">52-Week Score Trend</h2>
            <span class="history-chart-hint">Hover any bar or day square for details · Click a bar to jump</span>
          </div>
          <span class="history-goal-legend">Goal: ${summary.weeklyGoal} pts</span>
        </div>
        <div class="history-chart-wrap">
          <div class="history-goal-line" style="bottom: ${goalLinePct}%" aria-hidden="true"></div>
          <div class="history-bars" role="list" aria-label="Weekly scores over the last 52 weeks">
            ${barsHtml}
          </div>
        </div>
        <div class="history-chart-axis">${monthLabelsHtml}</div>
      </div>

      <div class="history-weeks-card">
        <div class="history-weeks-head">
          <div class="history-weeks-title-row">
            <h2 class="section-title">Week by Week</h2>
            <div class="history-weeks-actions">
              <div class="history-filter-group" role="group" aria-label="Filter weeks">
                <button
                  class="history-filter-btn ${state.historyFilter === 'all' ? 'active' : ''}"
                  data-action="history-filter"
                  data-filter="all"
                  type="button"
                >All 52</button>
                <button
                  class="history-filter-btn ${state.historyFilter === 'active' ? 'active' : ''}"
                  data-action="history-filter"
                  data-filter="active"
                  type="button"
                >Active (${summary.activeWeeks})</button>
              </div>
              <button
                class="btn-clear-history"
                data-action="open-clear-history"
                type="button"
                ${hasPastHistory ? '' : 'disabled'}
                title="${hasPastHistory ? `Remove all tasks prior to ${formatShortDate(weekStartKey)}` : 'No history prior to this week'}"
              >Clear history</button>
            </div>
          </div>
          <div class="history-legend" aria-hidden="true">
            <span><i class="legend-dot status-complete"></i>Done</span>
            <span><i class="legend-dot status-rest"></i>No tasks</span>
            <span><i class="legend-dot status-partial"></i>Partial</span>
            <span><i class="legend-dot status-missed"></i>Missed</span>
            <span><i class="legend-dot status-skipped"></i>Skipped</span>
          </div>
        </div>

        <div class="history-table-header">
          <span>Week</span>
          <span class="history-days-header">
            <i>M</i><i>T</i><i>W</i><i>T</i><i>F</i><i>S</i><i>S</i>
          </span>
          <span class="history-col-center">Streak</span>
          <span class="history-col-right">Score</span>
        </div>

        <div class="history-week-list">
          ${rowsHtml || '<div class="history-empty-note">No active weeks yet. Complete chores to build your 52-week history!</div>'}
        </div>
      </div>
    </section>
  `;
}

let activeTooltipTarget = null;

function hideHistoryTooltip() {
  activeTooltipTarget = null;
  if (el.historyTooltip) {
    el.historyTooltip.classList.add('hidden');
  }
}

function positionHistoryTooltip(anchorEl) {
  const tip = el.historyTooltip;
  if (!tip || !anchorEl) return;

  tip.classList.remove('hidden');
  const rect = anchorEl.getBoundingClientRect();
  const tipRect = tip.getBoundingClientRect();
  const pad = 10;

  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  left = Math.max(pad, Math.min(window.innerWidth - tipRect.width - pad, left));

  let top = rect.top - tipRect.height - 10;
  if (top < pad) {
    top = rect.bottom + 10;
  }
  top = Math.max(pad, Math.min(window.innerHeight - tipRect.height - pad, top));

  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

function showDayTooltip(anchorEl, weekStartKey, dateKey) {
  if (!state.history || !el.historyTooltip) return;
  const week = state.history.weeks.find((w) => w.weekStartKey === weekStartKey);
  const day = week?.days.find((d) => d.dateKey === dateKey);
  if (!day) return;

  const d = parseDateKey(dateKey);
  const dateLabel = d.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined
  });

  const statusText =
    day.total === 0
      ? day.isFuture
        ? 'No tasks'
        : day.dayStreak > 0
          ? `No tasks · 🔥 ${day.dayStreak}d`
          : 'No tasks'
      : `${day.done}/${day.total} done${day.skipped > 0 ? ` · ${day.skipped} skipped` : ''}`;

  const tasksHtml =
    day.tasks.length > 0
      ? `<ul class="history-tooltip-list">${day.tasks
          .map((t) => {
            const icon = t.completed ? '✓' : t.skipped ? '⊘' : '○';
            const cls = t.completed ? 'is-done' : t.skipped ? 'is-skipped' : 'is-pending';
            const ptsStr = t.skipped
              ? '0 pts'
              : t.completed
                ? `+${t.points}`
                : `${t.points} pts`;
            const penStr = t.penalty > 0 ? ` <span class="tip-pen">-${t.penalty}</span>` : '';
            return `<li class="${cls}"><span class="tip-icon">${icon}</span><span class="tip-title">${escapeHtml(t.title)}</span><span class="tip-pts">${ptsStr}${penStr}</span></li>`;
          })
          .join('')}</ul>`
      : `<div class="history-tooltip-empty">${
          !day.isFuture && day.dayStreak > 0
            ? 'No chores scheduled — streak kept going'
            : 'No chores scheduled'
        }</div>`;

  el.historyTooltip.innerHTML = `
    <div class="history-tooltip-head">
      <strong>${escapeHtml(dateLabel)}</strong>
      <span>${escapeHtml(statusText)}</span>
    </div>
    ${tasksHtml}
  `;

  activeTooltipTarget = anchorEl;
  positionHistoryTooltip(anchorEl);
}

function showWeekBarTooltip(anchorEl, weekStartKey) {
  if (!state.history || !el.historyTooltip) return;
  const week = state.history.weeks.find((w) => w.weekStartKey === weekStartKey);
  if (!week) return;

  const currentYear = parseDateKey(getTodayKey()).getFullYear();
  const range = formatWeekRangeLabel(week.weekStartKey, week.weekEndKey, currentYear);

  const details = !week.hasActivity
    ? '<div class="history-tooltip-empty">No chores recorded this week</div>'
    : `
      <div class="history-tooltip-stats">
        <span>Score: <strong>${week.score} pts</strong>${week.penalty > 0 ? ` <span class="tip-pen">(-${week.penalty} penalty)</span>` : ''}</span>
        <span>Completed: <strong>${week.scheduledDone}/${week.scheduledTotal}</strong> (${week.percent}%)</span>
        <span>Streak: <strong>${week.peakStreak > 0 ? `🔥 ${week.peakStreak}d` : '—'}</strong></span>
      </div>
    `;

  el.historyTooltip.innerHTML = `
    <div class="history-tooltip-head">
      <strong>${escapeHtml(range)}</strong>
      <span>W${week.isoWeek}</span>
    </div>
    ${details}
  `;

  activeTooltipTarget = anchorEl;
  positionHistoryTooltip(anchorEl);
}

function openClearHistoryModal() {
  const todayKey = getTodayKey();
  const cutoffKey = getWeekStartKey(todayKey);
  const pastCount = state.occurrences.filter((o) => o.dateKey < cutoffKey).length;
  const cutoffLabel = formatShortDate(cutoffKey);

  const countText =
    pastCount > 0
      ? `<strong>${pastCount} old task occurrence${pastCount === 1 ? '' : 's'}</strong>`
      : 'all old task history';

  const calendarNote =
    state.mode === 'google'
      ? ' Old events prior to this week will also be deleted from your Google Calendar.'
      : '';

  el.clearHistorySummary.innerHTML = `This will permanently remove ${countText} prior to <strong>${escapeHtml(cutoffLabel)}</strong>.${calendarNote}<br><br>Your recurring chores and everything from this week onward will stay intact.`;
  el.btnConfirmClearHistory.disabled = false;
  el.btnConfirmClearHistory.textContent = 'Clear History';
  el.clearHistoryModal.classList.remove('hidden');
}

async function handleConfirmClearHistory() {
  const todayKey = getTodayKey();
  const cutoffKey = getWeekStartKey(todayKey);
  const cutoffLabel = formatShortDate(cutoffKey);

  el.btnConfirmClearHistory.disabled = true;
  el.btnConfirmClearHistory.textContent = 'Clearing…';

  try {
    if (state.mode === 'google') {
      await calendarStore.clearHistoryBefore(cutoffKey, {
        series: state.series,
        occurrences: state.occurrences
      });
    } else {
      localStore.clearHistoryBefore(cutoffKey);
    }

    closeModal('clear-history-modal');
    await refreshData();
    showToast(`Cleared history prior to ${cutoffLabel}`);
  } catch (err) {
    if (err.message === 'TOKEN_EXPIRED') {
      closeModal('clear-history-modal');
      el.reconnectBanner.classList.remove('hidden');
      showToast('Google session expired. Please reconnect.');
    } else {
      showToast(err.message || 'Could not clear history');
    }
  } finally {
    el.btnConfirmClearHistory.disabled = false;
    el.btnConfirmClearHistory.textContent = 'Clear History';
  }
}

function renderSection(title, items, { isOverdue = false, showDate = true, subtitle = '' } = {}) {
  const todayKey = getTodayKey();
  const seriesById = new Map(state.series.map((c) => [c.id, c]));
  const cards = items
    .map((occ) => {
      const parentSeries = seriesById.get(occ.seriesId);
      const isOnce = parentSeries?.schedule?.type === 'once';
      const choreStreak = state.stats?.choreStreaks.get(occ.seriesId) || 0;
      const penaltyInfo = state.stats?.occurrencePenalties.get(occ.id) || null;
      const penaltyTag = penaltyInfo
        ? `<span class="pill pill-penalty" title="${escapeHtml(
            occ.completed
              ? `Completed ${penaltyInfo.overdueDays} day${penaltyInfo.overdueDays === 1 ? '' : 's'} late (-${penaltyInfo.dailyRate} pts/day) · penalty kept`
              : occ.skipped
                ? `Skipped ${penaltyInfo.overdueDays} day${penaltyInfo.overdueDays === 1 ? '' : 's'} late (-${penaltyInfo.dailyRate} pts/day) · compounding stopped`
                : `${penaltyInfo.overdueDays} day${penaltyInfo.overdueDays === 1 ? '' : 's'} overdue × -${penaltyInfo.dailyRate} pts/day · compounds daily until completed or skipped`
          )}">-${penaltyInfo.totalPenalty} pts penalty</span>`
        : '';
      const overdueTag =
        isOverdue || (occ.dateKey < todayKey && !occ.completed && !occ.skipped)
          ? `<span class="pill pill-overdue">${escapeHtml(formatRelativeDate(occ.dateKey, todayKey))}</span>`
          : showDate && occ.dateKey !== todayKey
            ? `<span>${escapeHtml(formatShortDate(occ.dateKey))}</span>`
            : '';

      const ptsPill = occ.skipped
        ? `<span class="pill pill-skipped">Skipped · 0 pts</span>`
        : `<span class="pill pill-pts">+${occ.points} pts</span>`;

      const skipBtn = !occ.completed
        ? `
            <button
              class="btn-skip ${occ.skipped ? 'is-unskip' : ''}"
              data-action="skip-occ"
              data-id="${escapeHtml(occ.id)}"
              type="button"
              title="${occ.skipped ? 'Restore this chore' : 'Skip this occurrence (no points, no streak)'}"
              aria-label="${occ.skipped ? 'Undo skip for' : 'Skip'} ${escapeHtml(occ.title)}"
            >
              ${
                occ.skipped
                  ? 'Undo'
                  : `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg><span>Skip</span>`
              }
            </button>
          `
        : '';

      return `
        <article class="chore-card ${occ.completed ? 'is-completed' : ''} ${occ.skipped ? 'is-skipped' : ''} ${isOverdue ? 'is-overdue' : ''}" data-occ-id="${escapeHtml(occ.id)}">
          <button
            class="check-btn ${occ.completed ? 'checked' : ''}"
            data-action="toggle-occ"
            data-id="${escapeHtml(occ.id)}"
            type="button"
            role="checkbox"
            aria-checked="${occ.completed}"
            aria-label="Mark ${escapeHtml(occ.title)} as ${occ.completed ? 'incomplete' : 'complete'}"
          >
            <svg viewBox="0 0 20 20">
              <path class="check-path" d="M4.5 10.5 L8.5 14.5 L15.5 6" />
            </svg>
          </button>

          <div class="chore-info">
            <div class="chore-title">${escapeHtml(occ.title)}</div>
            <div class="chore-meta">
              ${ptsPill}
              <span class="pill">${escapeHtml(occ.category || 'General')}</span>
              ${isOnce ? `<span class="pill">One-time</span>` : ''}
              ${choreStreak > 1 ? `<span class="pill pill-streak" title="Consecutive times completed">🔥 ${choreStreak}</span>` : ''}
              ${overdueTag}
              ${penaltyTag}
              ${renderLastDoneMeta(occ.seriesId, todayKey)}
            </div>
          </div>

          <div class="chore-actions">
            ${skipBtn}
            <button class="icon-btn" data-action="edit-series" data-id="${escapeHtml(occ.seriesId)}" type="button" title="Edit schedule" aria-label="Edit schedule">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>
              </svg>
            </button>
          </div>
        </article>
      `;
    })
    .join('');

  const subtitleHtml = subtitle
    ? ` <span class="section-subtitle">${escapeHtml(subtitle)}</span>`
    : '';

  return `
    <section class="section-group">
      <div class="section-header">
        <h2 class="section-title ${isOverdue ? 'overdue' : ''}">${escapeHtml(title)}${subtitleHtml}</h2>
      </div>
      <div class="chore-list">${cards}</div>
    </section>
  `;
}

// --- Completing / Skipping a Chore ---

async function toggleOccurrence(occId, triggerBtn) {
  const occ = state.occurrences.find((o) => o.id === occId);
  if (!occ) return;

  const nextCompleted = !occ.completed;
  const prevCompleted = occ.completed;
  const prevCompletedAt = occ.completedAt;
  const prevSkipped = occ.skipped;
  const prevSkippedAt = occ.skippedAt;

  // Optimistic update for instant tactile feedback
  occ.completed = nextCompleted;
  occ.completedAt = nextCompleted ? new Date().toISOString() : null;
  if (nextCompleted) {
    occ.skipped = false;
    occ.skippedAt = null;
  }

  if (nextCompleted && triggerBtn) {
    const rect = triggerBtn.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;

    const prevStats = state.stats;
    recomputeAndRender(true);

    const hitMilestone =
      (prevStats && prevStats.weekPercent < 100 && state.stats.weekPercent === 100) ||
      (prevStats && prevStats.todayDone < prevStats.todayTotal && state.stats.todayDone === state.stats.todayTotal && state.stats.todayTotal > 0);

    spawnConfetti(cx, cy, hitMilestone ? 42 : 20);
    spawnFloatingPoints(cx, cy, occ.points);
    if (state.settings.soundEnabled) {
      playCheckSound(hitMilestone);
    }

    const penaltyInfo = state.stats?.occurrencePenalties.get(occId);
    const toastMsg = penaltyInfo
      ? `Completed "${occ.title}" (+${occ.points} pts, -${penaltyInfo.totalPenalty} overdue penalty kept)`
      : `Completed "${occ.title}" (+${occ.points} pts)`;

    showToast(toastMsg, 'Undo', () => {
      toggleOccurrence(occId, null);
    });
  } else {
    recomputeAndRender(false);
  }

  // Persist to backend
  try {
    if (state.mode === 'google') {
      await calendarStore.setOccurrenceCompleted(occ, nextCompleted);
      syncDailyNotifications();
    } else {
      localStore.setOccurrenceCompleted(occId, nextCompleted);
    }
  } catch (err) {
    // Revert on failure
    occ.completed = prevCompleted;
    occ.completedAt = prevCompletedAt;
    occ.skipped = prevSkipped;
    occ.skippedAt = prevSkippedAt;
    recomputeAndRender(false);
    if (err.message === 'TOKEN_EXPIRED') {
      el.reconnectBanner.classList.remove('hidden');
      showToast('Google session expired. Please reconnect.');
    } else {
      showToast(err.message || 'Could not update chore');
    }
  }
}

async function toggleSkipOccurrence(occId) {
  const occ = state.occurrences.find((o) => o.id === occId);
  if (!occ) return;

  const nextSkipped = !occ.skipped;
  const prevSkipped = occ.skipped;
  const prevSkippedAt = occ.skippedAt;
  const prevCompleted = occ.completed;
  const prevCompletedAt = occ.completedAt;

  // Optimistic update (no points, no streak, no celebration)
  occ.skipped = nextSkipped;
  occ.skippedAt = nextSkipped ? new Date().toISOString() : null;
  if (nextSkipped) {
    occ.completed = false;
    occ.completedAt = null;
  }

  recomputeAndRender(false);

  if (nextSkipped) {
    const penaltyInfo = state.stats?.occurrencePenalties.get(occId);
    const skipMsg = penaltyInfo
      ? `Skipped "${occ.title}" (-${penaltyInfo.totalPenalty} penalty kept, compounding stopped)`
      : `Skipped "${occ.title}" (no points)`;
    showToast(skipMsg, 'Undo', () => {
      toggleSkipOccurrence(occId);
    });
  } else {
    showToast(`Restored "${occ.title}"`);
  }

  try {
    if (state.mode === 'google') {
      await calendarStore.setOccurrenceSkipped(occ, nextSkipped);
      syncDailyNotifications();
    } else {
      localStore.setOccurrenceSkipped(occId, nextSkipped);
    }
  } catch (err) {
    occ.skipped = prevSkipped;
    occ.skippedAt = prevSkippedAt;
    occ.completed = prevCompleted;
    occ.completedAt = prevCompletedAt;
    recomputeAndRender(false);
    if (err.message === 'TOKEN_EXPIRED') {
      el.reconnectBanner.classList.remove('hidden');
      showToast('Google session expired. Please reconnect.');
    } else {
      showToast(err.message || 'Could not update chore');
    }
  }
}

// --- Room / Area Combobox ---

function renderCategoryDropdown(filterText = '') {
  const areas = getAvailableAreas();
  const query = filterText.trim();
  const queryLower = query.toLowerCase();
  const currentLower = el.choreCategory.value.trim().toLowerCase();

  const matches = query
    ? areas.filter((a) => a.toLowerCase().includes(queryLower))
    : areas;

  const exactExists = query && areas.some((a) => a.toLowerCase() === queryLower);

  let html = matches
    .map((area) => {
      const isSelected = area.toLowerCase() === currentLower;
      return `
        <button
          class="combobox-option ${isSelected ? 'is-selected' : ''}"
          type="button"
          role="option"
          aria-selected="${isSelected}"
          data-area-option="${escapeHtml(area)}"
        >
          <span>${escapeHtml(area)}</span>
          ${isSelected ? '<span class="combobox-check" aria-hidden="true">✓</span>' : ''}
        </button>
      `;
    })
    .join('');

  if (query && !exactExists) {
    html += `
      <button
        class="combobox-option is-create"
        type="button"
        role="option"
        data-area-option="${escapeHtml(query)}"
      >
        <span>+ Add "${escapeHtml(query)}"</span>
      </button>
    `;
  }

  el.categoryDropdown.innerHTML =
    html || '<div class="combobox-empty">Type a custom area name</div>';
}

function openCategoryDropdown(showAll = false) {
  renderCategoryDropdown(showAll ? '' : el.choreCategory.value);
  el.categoryDropdown.classList.remove('hidden');
  el.choreCategory.setAttribute('aria-expanded', 'true');
}

function closeCategoryDropdown() {
  el.categoryDropdown.classList.add('hidden');
  el.choreCategory.setAttribute('aria-expanded', 'false');
}

// --- Chore Modal ---

function openChoreModal(chore = null) {
  state.editingChoreId = chore ? chore.id : null;
  el.choreModalTitle.textContent = chore ? 'Edit Chore' : 'New Chore';
  el.btnDeleteChore.classList.toggle('hidden', !chore);

  const todayKey = getTodayKey();
  el.choreId.value = chore?.id || '';
  el.choreTitle.value = chore?.title || '';
  const defaultArea =
    !chore && state.activeTab === 'today' && state.todayAreaFilter !== 'all'
      ? state.todayAreaFilter
      : 'General';
  el.choreCategory.value = chore?.category || defaultArea;
  closeCategoryDropdown();
  setPointsValue(chore?.points || 25);

  const sched = chore?.schedule || {
    type: 'weekly',
    interval: 1,
    byDay: getDayCode(todayKey),
    nth: 3,
    monthDay: new Date().getDate()
  };

  el.scheduleType.value = sched.type;
  el.scheduleInterval.value = String(sched.interval || 1);
  el.scheduleNth.value = String(sched.nth || 1);
  el.scheduleMonthday.value = String(sched.monthDay || 1);
  state.selectedDay = sched.byDay || getDayCode(todayKey);

  el.choreStartDate.value = chore?.startDate || todayKey;

  updateScheduleControls();
  el.choreModal.classList.remove('hidden');
  setTimeout(() => el.choreTitle.focus(), 40);
}

function setPointsValue(pts) {
  el.chorePoints.value = String(pts);
  document.querySelectorAll('.chip-btn[data-pts]').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.pts) === Number(pts));
  });
}

function readScheduleFromForm() {
  return {
    type: el.scheduleType.value,
    interval: Math.max(1, parseInt(el.scheduleInterval.value, 10) || 1),
    byDay: state.selectedDay,
    nth: parseInt(el.scheduleNth.value, 10) || 1,
    monthDay: Math.min(31, Math.max(1, parseInt(el.scheduleMonthday.value, 10) || 1))
  };
}

function updateScheduleControls() {
  const type = el.scheduleType.value;
  const isOnce = type === 'once';
  el.optIntervalRow.classList.toggle('hidden', isOnce);
  el.optNthRow.classList.toggle('hidden', type !== 'monthly_nth');
  el.optWeekdayRow.classList.toggle('hidden', type !== 'weekly' && type !== 'monthly_nth');
  el.optMonthdayRow.classList.toggle('hidden', type !== 'monthly_day');

  if (el.choreStartDateLabel) {
    el.choreStartDateLabel.textContent = isOnce ? 'Due date' : 'Starts from';
  }

  const unitMap = {
    daily: 'day(s)',
    weekly: 'week(s)',
    monthly_nth: 'month(s)',
    monthly_day: 'month(s)'
  };
  el.scheduleIntervalUnit.textContent = unitMap[type] || 'week(s)';

  document.querySelectorAll('.day-pill').forEach((pill) => {
    pill.classList.toggle('active', pill.dataset.day === state.selectedDay);
  });

  const schedule = readScheduleFromForm();
  const startKey = el.choreStartDate.value || getTodayKey();
  const firstDue = alignStartDate(startKey, schedule);
  el.schedulePreview.textContent = isOnce
    ? `One-time · Due ${formatShortDate(firstDue)}`
    : `${describeSchedule(schedule)} · First due ${formatShortDate(firstDue)}`;
}

async function handleSaveChore(e) {
  e.preventDefault();
  const title = el.choreTitle.value.trim();
  if (!title) return;

  const existingChore = state.editingChoreId
    ? state.series.find((c) => c.id === state.editingChoreId)
    : null;

  const category = rememberCustomArea(el.choreCategory.value);

  const choreInput = {
    id: state.editingChoreId,
    title,
    category,
    points: Math.max(1, parseInt(el.chorePoints.value, 10) || 25),
    schedule: readScheduleFromForm(),
    startDate: el.choreStartDate.value || getTodayKey(),
    ...(existingChore ? { isAllDay: existingChore.isAllDay, reminderTime: existingChore.reminderTime } : {})
  };

  el.btnSaveChore.disabled = true;
  try {
    if (state.mode === 'google') {
      if (state.editingChoreId) {
        await calendarStore.updateChore(choreInput);
      } else {
        await calendarStore.createChore(choreInput);
      }
    } else {
      if (state.editingChoreId) {
        localStore.updateChore(choreInput);
      } else {
        localStore.createChore(choreInput);
      }
    }

    closeModal('chore-modal');
    await refreshData();
    showToast(state.editingChoreId ? 'Chore updated' : 'Chore added');
  } catch (err) {
    showToast(err.message || 'Could not save chore');
  } finally {
    el.btnSaveChore.disabled = false;
  }
}

async function handleDeleteChore() {
  if (!state.editingChoreId) return;
  const target = state.series.find((c) => c.id === state.editingChoreId);
  const confirmMsg =
    target?.schedule?.type === 'once'
      ? 'Delete this one-time chore?'
      : 'Delete this recurring chore and its future schedule?';
  if (!confirm(confirmMsg)) return;

  el.btnDeleteChore.disabled = true;
  try {
    if (state.mode === 'google') {
      await calendarStore.deleteChore(state.editingChoreId);
    } else {
      localStore.deleteChore(state.editingChoreId);
    }
    closeModal('chore-modal');
    await refreshData();
    showToast('Chore deleted');
  } catch (err) {
    showToast(err.message || 'Could not delete chore');
  } finally {
    el.btnDeleteChore.disabled = false;
  }
}

// --- Settings & Google Calendar Connection ---

function updateReminderSettingsUI() {
  const enabled = el.settingReminderEnabled.checked;
  const time = /^\d{2}:\d{2}$/.test(el.settingReminderTime.value)
    ? el.settingReminderTime.value
    : '09:00';
  const repeatHours = Number(el.settingReminderRepeat.value) || 0;
  const untilTime = /^\d{2}:\d{2}$/.test(el.settingReminderUntil.value)
    ? el.settingReminderUntil.value
    : '22:00';

  el.settingReminderTime.disabled = !enabled;
  el.settingReminderRepeat.disabled = !enabled;
  el.settingReminderUntil.disabled = !enabled || repeatHours <= 0;

  if (!enabled) {
    el.reminderSchedulePreview.textContent = 'Daily notifications are turned off.';
    return;
  }

  const slots = buildReminderSlots(time, repeatHours, untilTime);
  if (slots.length === 1) {
    el.reminderSchedulePreview.textContent = `1 notification per day at ${slots[0]}.`;
  } else {
    el.reminderSchedulePreview.textContent = `Schedule: ${slots.join(', ')} (stops once all chores are done).`;
  }
}

function syncSettingsModalFields() {
  el.settingClientId.value = state.settings.googleClientId || '';
  el.settingReminderEnabled.checked = state.settings.dailyReminderEnabled !== false;
  el.settingReminderTime.value = state.settings.dailyReminderTime || '09:00';
  el.settingReminderRepeat.value = String(
    state.settings.dailyReminderRepeatHours !== undefined
      ? state.settings.dailyReminderRepeatHours
      : 6
  );
  el.settingReminderUntil.value = state.settings.dailyReminderUntil || '22:00';
  updateReminderSettingsUI();
  el.settingWeeklyGoal.value = String(state.settings.weeklyGoal || 150);
  el.settingTheme.value = state.settings.theme || 'auto';
  el.settingSound.checked = state.settings.soundEnabled !== false;
}

function openSettingsModal() {
  syncSettingsModalFields();
  el.currentOriginCode.textContent = location.origin === 'null' ? 'http://localhost:8080' : location.origin;

  const isConnected = state.mode === 'google';
  el.btnGoogleConnect.textContent = isConnected ? 'Reconnect Google Calendar' : 'Connect Google Calendar';
  el.btnGoogleDisconnect.classList.toggle('hidden', !isConnected);

  const hasLocalChores = localStore.getSeries().length > 0;
  el.btnMigrateLocal.classList.toggle('hidden', !(isConnected && hasLocalChores));

  setImportStatus('');
  el.settingsModal.classList.remove('hidden');
}

async function handleConnectGoogle() {
  const clientId = el.settingClientId.value.trim();
  if (!clientId) {
    showToast('Paste your Google OAuth Client ID first');
    el.settingClientId.focus();
    return;
  }

  state.settings = saveSettings({ googleClientId: clientId });
  calendarStore.configure({ clientId, calendarId: state.settings.calendarId });

  el.btnGoogleConnect.disabled = true;
  try {
    await calendarStore.connect({ interactive: true });
    state.mode = 'google';
    await refreshData();
    openSettingsModal(); // refresh buttons inside settings
    showToast('Connected to Google Calendar!');
  } catch (err) {
    showToast(err.message || 'Could not sign in with Google');
  } finally {
    el.btnGoogleConnect.disabled = false;
  }
}

async function handleDisconnectGoogle() {
  calendarStore.disconnect();
  state.mode = 'local';
  el.reconnectBanner.classList.add('hidden');
  await refreshData();
  openSettingsModal();
  showToast('Switched to local mode');
}

async function handleMigrateLocal() {
  const localSeries = localStore.getSeries();
  if (localSeries.length === 0) return;
  if (!confirm(`Upload ${localSeries.length} local chore(s) to your "Chore Quest" Google Calendar?`)) return;

  el.btnMigrateLocal.disabled = true;
  try {
    const count = await calendarStore.migrateLocalChores(localSeries);
    await refreshData();
    showToast(`Uploaded ${count} chore(s) to Google Calendar!`);
  } catch (err) {
    showToast(err.message || 'Upload failed');
  } finally {
    el.btnMigrateLocal.disabled = false;
  }
}

function downloadFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function handleExportJson() {
  const exportable = getVisibleSeries();
  if (exportable.length === 0) {
    showToast('No chores to export yet');
    return;
  }
  const content = exportChoresToJson(exportable);
  downloadFile(content, 'chore-quest-chores.json', 'application/json;charset=utf-8');
  showToast(`Exported ${exportable.length} chore(s) to JSON`);
}

function handleExportCsv() {
  const exportable = getVisibleSeries();
  if (exportable.length === 0) {
    showToast('No chores to export yet');
    return;
  }
  const content = exportChoresToCsv(exportable);
  downloadFile(content, 'chore-quest-chores.csv', 'text/csv;charset=utf-8');
  showToast(`Exported ${exportable.length} chore(s) to CSV`);
}

function handleExportIcs() {
  const exportable = getVisibleSeries();
  if (exportable.length === 0) {
    showToast('No chores to export yet');
    return;
  }
  const content = generateIcs(exportable, {
    dailyReminderEnabled: state.settings.dailyReminderEnabled !== false,
    dailyReminderTime: state.settings.dailyReminderTime || '09:00'
  });
  downloadFile(content, 'chore-quest.ics', 'text/calendar;charset=utf-8');
  showToast('Downloaded chore-quest.ics');
}

function handleDownloadTemplate() {
  downloadFile(createSampleTemplateJson(), 'chore-quest-sample.json', 'application/json;charset=utf-8');
  showToast('Downloaded sample JSON template');
}

function setImportStatus(message, isError = false) {
  if (!message) {
    el.importStatus.classList.add('hidden');
    el.importStatus.textContent = '';
    el.importStatus.classList.remove('is-error');
    return;
  }
  el.importStatus.textContent = message;
  el.importStatus.classList.toggle('is-error', isError);
  el.importStatus.classList.remove('hidden');
}

async function runBulkImport(rawText, filename = '') {
  const { chores, errors } = parseImportedChores(rawText, filename);

  if (chores.length === 0) {
    const msg = errors.length > 0 ? errors.slice(0, 4).join('\n') : 'No valid chores found to import.';
    setImportStatus(msg, true);
    return;
  }

  const mode = el.importMode.value || 'skip-duplicates';
  if (mode === 'replace') {
    const target = state.mode === 'google' ? 'your "Chore Quest" Google Calendar' : 'local storage';
    if (!confirm(`Replace all ${state.series.length} existing chore(s) in ${target} with ${chores.length} imported chore(s)?`)) {
      return;
    }
  }

  el.btnImportFile.disabled = true;
  el.btnImportPaste.disabled = true;
  setImportStatus(`Importing ${chores.length} chore(s)…`, false);

  try {
    let result;
    if (state.mode === 'google') {
      result = await calendarStore.importChores(chores, state.series, {
        mode,
        onProgress: (done, total, label) => {
          setImportStatus(`${label} (${done}/${total})…`, false);
        }
      });
    } else {
      result = localStore.importChores(chores, { mode });
    }

    await refreshData();

    const parts = [`Imported ${result.added} chore${result.added === 1 ? '' : 's'}`];
    if (result.skipped > 0) parts.push(`${result.skipped} duplicate${result.skipped === 1 ? '' : 's'} skipped`);
    if (result.deleted > 0) parts.push(`${result.deleted} replaced`);
    if (errors.length > 0) parts.push(`${errors.length} invalid row${errors.length === 1 ? '' : 's'} ignored`);

    const summary = parts.join(' · ');
    setImportStatus(summary, false);
    showToast(summary);
  } catch (err) {
    setImportStatus(err.message || 'Import failed', true);
    showToast(err.message || 'Import failed');
  } finally {
    el.btnImportFile.disabled = false;
    el.btnImportPaste.disabled = false;
  }
}

async function handleImportFileChange(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    await runBulkImport(text, file.name);
  } finally {
    el.importFileInput.value = '';
  }
}

async function handleImportPaste() {
  const text = el.importPasteInput.value;
  await runBulkImport(text, '');
}

// --- Modal & Toast Helpers ---

function closeModal(id) {
  document.getElementById(id)?.classList.add('hidden');
}

function showToast(message, actionText = '', onAction = null) {
  clearTimeout(toastTimer);
  el.toastMessage.textContent = message;
  toastCallback = onAction;

  if (actionText && onAction) {
    el.toastAction.textContent = actionText;
    el.toastAction.classList.remove('hidden');
  } else {
    el.toastAction.classList.add('hidden');
  }

  el.toast.classList.remove('hidden');
  toastTimer = setTimeout(() => {
    el.toast.classList.add('hidden');
    toastCallback = null;
  }, 4200);
}

// --- Event Listeners ---

function bindEvents() {
  // Header controls
  el.syncPill.addEventListener('click', openSettingsModal);
  el.btnSettings.addEventListener('click', openSettingsModal);
  el.btnSyncNow.addEventListener('click', () => refreshData());
  el.btnAddChore.addEventListener('click', () => openChoreModal(null));
  el.fabAdd.addEventListener('click', () => openChoreModal(null));

  el.btnReconnect.addEventListener('click', async () => {
    try {
      await calendarStore.connect({ interactive: false });
      state.mode = 'google';
      await refreshData();
      showToast('Reconnected to Google Calendar');
    } catch {
      openSettingsModal();
    }
  });

  el.btnTheme.addEventListener('click', () => {
    const isDark = document.documentElement.dataset.theme === 'dark';
    const nextTheme = isDark ? 'light' : 'dark';
    state.settings = saveSettings({ theme: nextTheme });
    applyTheme(nextTheme);
    renderHeaderIcons();
  });

  el.btnSound.addEventListener('click', () => {
    const next = !state.settings.soundEnabled;
    state.settings = saveSettings({ soundEnabled: next });
    renderHeaderIcons();
    if (next) playCheckSound(false);
  });

  // Tabs
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.tab;
      renderTabs();
      renderActiveView();
    });
  });

  // Delegated clicks inside main content
  el.mainContent.addEventListener('click', (e) => {
    const target = e.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;

    if (action === 'toggle-occ') {
      toggleOccurrence(target.dataset.id, target);
    } else if (action === 'skip-occ') {
      toggleSkipOccurrence(target.dataset.id);
    } else if (action === 'edit-series') {
      const chore = state.series.find((c) => c.id === target.dataset.id);
      if (chore) openChoreModal(chore);
    } else if (action === 'open-new') {
      openChoreModal(null);
    } else if (action === 'open-import-export') {
      openSettingsModal();
      setTimeout(() => el.importExportSection?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
    } else if (action === 'filter-today-area') {
      const nextArea = target.dataset.area || 'all';
      state.todayAreaFilter =
        nextArea !== 'all' &&
        state.todayAreaFilter.toLowerCase() === nextArea.toLowerCase()
          ? 'all'
          : nextArea;
      renderTodayView();
    } else if (action === 'history-filter') {
      state.historyFilter = target.dataset.filter === 'active' ? 'active' : 'all';
      renderHistoryView();
    } else if (action === 'open-clear-history') {
      openClearHistoryModal();
    } else if (action === 'jump-week') {
      const weekKey = target.dataset.week;
      if (state.historyFilter === 'active') {
        const w = state.history?.weeks.find((x) => x.weekStartKey === weekKey);
        if (w && !w.hasActivity && !w.isCurrentWeek) {
          state.historyFilter = 'all';
          renderHistoryView();
        }
      }
      const row = el.mainContent.querySelector(`[data-week-row="${weekKey}"]`);
      if (row) {
        hideHistoryTooltip();
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row.classList.remove('is-flash');
        void row.offsetWidth;
        row.classList.add('is-flash');
        setTimeout(() => row.classList.remove('is-flash'), 1200);
      }
    }
  });

  // Delegated hover/focus/tap tooltip for History day squares and 52-week bars
  el.mainContent.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const dayEl = e.target.closest('[data-history-day]');
    if (dayEl) {
      showDayTooltip(dayEl, dayEl.dataset.weekStart, dayEl.dataset.historyDay);
      return;
    }
    const barEl = e.target.closest('[data-history-bar]');
    if (barEl) {
      showWeekBarTooltip(barEl, barEl.dataset.historyBar);
    }
  });

  el.mainContent.addEventListener('pointerout', (e) => {
    if (e.pointerType === 'touch') return;
    const fromTarget = e.target.closest('[data-history-day], [data-history-bar]');
    if (!fromTarget) return;
    const toTarget = e.relatedTarget?.closest?.('[data-history-day], [data-history-bar]');
    if (!toTarget || toTarget !== fromTarget) {
      hideHistoryTooltip();
    }
  });

  el.mainContent.addEventListener('focusin', (e) => {
    const dayEl = e.target.closest('[data-history-day]');
    if (dayEl) {
      showDayTooltip(dayEl, dayEl.dataset.weekStart, dayEl.dataset.historyDay);
      return;
    }
    const barEl = e.target.closest('[data-history-bar]');
    if (barEl) {
      showWeekBarTooltip(barEl, barEl.dataset.historyBar);
    }
  });

  el.mainContent.addEventListener('focusout', (e) => {
    if (e.target.closest('[data-history-day], [data-history-bar]')) {
      hideHistoryTooltip();
    }
  });

  // Touch tap support on day dots (and dismiss on outside tap/scroll)
  document.addEventListener('click', (e) => {
    const dayEl = e.target.closest('[data-history-day]');
    if (dayEl) {
      if (activeTooltipTarget === dayEl) {
        hideHistoryTooltip();
      } else {
        showDayTooltip(dayEl, dayEl.dataset.weekStart, dayEl.dataset.historyDay);
      }
      return;
    }
    if (activeTooltipTarget && !e.target.closest('#history-tooltip')) {
      hideHistoryTooltip();
    }
  });

  window.addEventListener('scroll', hideHistoryTooltip, { passive: true });
  window.addEventListener('resize', hideHistoryTooltip, { passive: true });

  // Chore modal interactions
  el.choreForm.addEventListener('submit', handleSaveChore);
  el.btnDeleteChore.addEventListener('click', handleDeleteChore);

  // Room / Area writable dropdown (combobox)
  el.choreCategory.addEventListener('focus', () => openCategoryDropdown(true));
  el.choreCategory.addEventListener('click', () => openCategoryDropdown(true));
  el.choreCategory.addEventListener('input', () => openCategoryDropdown(false));
  el.choreCategory.addEventListener('blur', () => closeCategoryDropdown());
  el.choreCategory.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!el.categoryDropdown.classList.contains('hidden')) {
        e.stopPropagation();
        closeCategoryDropdown();
      }
    } else if (e.key === 'Enter' && !el.categoryDropdown.classList.contains('hidden')) {
      e.preventDefault();
      const firstOpt = el.categoryDropdown.querySelector('[data-area-option]');
      if (firstOpt) {
        el.choreCategory.value = firstOpt.dataset.areaOption;
        rememberCustomArea(el.choreCategory.value);
      }
      closeCategoryDropdown();
    }
  });

  el.btnCategoryToggle.addEventListener('mousedown', (e) => {
    // Prevent input blur before toggle click runs
    e.preventDefault();
  });

  el.btnCategoryToggle.addEventListener('click', () => {
    if (el.categoryDropdown.classList.contains('hidden')) {
      el.choreCategory.focus();
      openCategoryDropdown(true);
    } else {
      closeCategoryDropdown();
    }
  });

  el.categoryDropdown.addEventListener('mousedown', (e) => {
    // Prevent input blur before option click runs
    e.preventDefault();
  });

  el.categoryDropdown.addEventListener('click', (e) => {
    const opt = e.target.closest('[data-area-option]');
    if (!opt) return;
    el.choreCategory.value = opt.dataset.areaOption;
    rememberCustomArea(el.choreCategory.value);
    closeCategoryDropdown();
  });

  document.addEventListener('click', (e) => {
    if (
      !el.categoryDropdown.classList.contains('hidden') &&
      !e.target.closest('#category-combobox')
    ) {
      closeCategoryDropdown();
    }
  });

  document.querySelectorAll('.chip-btn[data-pts]').forEach((btn) => {
    btn.addEventListener('click', () => setPointsValue(Number(btn.dataset.pts)));
  });

  el.chorePoints.addEventListener('input', () => setPointsValue(el.chorePoints.value));
  el.scheduleType.addEventListener('change', updateScheduleControls);
  el.scheduleInterval.addEventListener('input', updateScheduleControls);
  el.scheduleNth.addEventListener('change', updateScheduleControls);
  el.scheduleMonthday.addEventListener('input', updateScheduleControls);
  el.choreStartDate.addEventListener('change', () => {
    const dk = el.choreStartDate.value;
    if (/^\d{4}-\d{2}-\d{2}$/.test(dk)) {
      const d = parseDateKey(dk);
      const dayOfMonth = d.getDate();
      const nth = Math.ceil(dayOfMonth / 7);
      state.selectedDay = getDayCode(dk);
      el.scheduleMonthday.value = String(dayOfMonth);
      el.scheduleNth.value = String(nth >= 5 ? -1 : nth);
    }
    updateScheduleControls();
  });

  document.querySelectorAll('.day-pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      state.selectedDay = pill.dataset.day;
      updateScheduleControls();
    });
  });

  // Settings modal interactions
  el.btnGoogleConnect.addEventListener('click', handleConnectGoogle);
  el.btnGoogleDisconnect.addEventListener('click', handleDisconnectGoogle);
  el.btnMigrateLocal.addEventListener('click', handleMigrateLocal);
  el.btnExportJson.addEventListener('click', handleExportJson);
  el.btnExportCsv.addEventListener('click', handleExportCsv);
  el.btnExportIcs.addEventListener('click', handleExportIcs);
  el.btnDownloadTemplate.addEventListener('click', handleDownloadTemplate);
  el.btnImportFile.addEventListener('click', () => el.importFileInput.click());
  el.importFileInput.addEventListener('change', handleImportFileChange);
  el.btnImportPaste.addEventListener('click', handleImportPaste);

  const handleDailyReminderChange = async () => {
    const enabled = el.settingReminderEnabled.checked;
    const time = /^\d{2}:\d{2}$/.test(el.settingReminderTime.value)
      ? el.settingReminderTime.value
      : '09:00';
    const repeatHours = Math.max(0, parseInt(el.settingReminderRepeat.value, 10) || 0);
    const untilTime = /^\d{2}:\d{2}$/.test(el.settingReminderUntil.value)
      ? el.settingReminderUntil.value
      : '22:00';
    updateReminderSettingsUI();

    state.settings = saveSettings({
      dailyReminderEnabled: enabled,
      dailyReminderTime: time,
      dailyReminderRepeatHours: repeatHours,
      dailyReminderUntil: untilTime,
      settingsUpdatedAt: Date.now()
    });

    const slots = buildReminderSlots(time, repeatHours, untilTime);
    const summaryLabel = slots.length > 1 ? slots.join(', ') : slots[0];
    if (state.mode === 'google') {
      await pushSyncedSettings({ notifyErrors: true });
      await syncDailyNotifications({ notifyErrors: true });
      showToast(enabled ? `Notifications set to ${summaryLabel}` : 'Daily notifications disabled');
    } else {
      showToast(enabled ? `Notification schedule saved (${summaryLabel})` : 'Daily notifications disabled');
    }
  };

  el.settingReminderEnabled.addEventListener('change', handleDailyReminderChange);
  el.settingReminderTime.addEventListener('change', handleDailyReminderChange);
  el.settingReminderRepeat.addEventListener('change', handleDailyReminderChange);
  el.settingReminderUntil.addEventListener('change', handleDailyReminderChange);

  el.settingWeeklyGoal.addEventListener('change', async () => {
    const val = Math.max(20, parseInt(el.settingWeeklyGoal.value, 10) || 150);
    state.settings = saveSettings({ weeklyGoal: val, settingsUpdatedAt: Date.now() });
    recomputeAndRender();
    await pushSyncedSettings({ notifyErrors: true });
  });

  el.settingTheme.addEventListener('change', () => {
    state.settings = saveSettings({ theme: el.settingTheme.value });
    applyTheme(state.settings.theme);
    renderHeaderIcons();
  });

  el.settingSound.addEventListener('change', () => {
    state.settings = saveSettings({ soundEnabled: el.settingSound.checked });
    renderHeaderIcons();
  });

  // Clear History confirmation
  el.btnConfirmClearHistory.addEventListener('click', handleConfirmClearHistory);

  // Toast action
  el.toastAction.addEventListener('click', () => {
    if (toastCallback) {
      const fn = toastCallback;
      toastCallback = null;
      el.toast.classList.add('hidden');
      fn();
    }
  });

  // Modal close buttons & backdrop click
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal('chore-modal');
      closeModal('settings-modal');
      closeModal('clear-history-modal');
    }
  });

  // Refresh when returning to the PWA tab (great when switching back from phone notifications!)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.mode === 'google') {
      refreshData();
    }
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

init();
