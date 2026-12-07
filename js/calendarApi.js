import {
  addDays,
  alignStartDate,
  buildRrule,
  describeSchedule,
  getNextOccurrence,
  getTodayKey,
  getWeekStartKey,
  parseRrule
} from './recurrence.js';

const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const CALENDAR_NAME = 'Chore Quest';
const DEFAULT_CALENDAR_DESCRIPTION = 'Recurring household chores & reminders managed by Chore Quest.';
const SETTINGS_MARKER_START = '[chore-quest-settings:';
const SETTINGS_MARKER_END = ']';
const TOKEN_STORAGE_KEY = 'choreQuest.googleToken.v1';
const COMPLETED_PREFIX = '✓ ';
const SKIPPED_PREFIX = '⊘ ';

let gisScriptPromise = null;

function loadGisScript() {
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (gisScriptPromise) return gisScriptPromise;

  gisScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisScriptPromise = null;
      reject(new Error('Failed to load Google Identity Services. Check your internet connection.'));
    };
    document.head.appendChild(script);
  });

  return gisScriptPromise;
}

function getLocalTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function readStoredToken() {
  try {
    const raw = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.accessToken || !parsed?.expiresAt) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeStoredToken(token) {
  if (!token) {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  } else {
    localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(token));
  }
}

function cleanTitle(summary) {
  const s = (summary || 'Untitled chore').trim();
  if (s.startsWith(COMPLETED_PREFIX)) return s.slice(COMPLETED_PREFIX.length).trim();
  if (s.startsWith(SKIPPED_PREFIX)) return s.slice(SKIPPED_PREFIX.length).trim();
  return s;
}

function extractDateKey(eventStart) {
  if (!eventStart) return getTodayKey();
  if (eventStart.date) return eventStart.date.slice(0, 10);
  if (eventStart.dateTime) return eventStart.dateTime.slice(0, 10);
  return getTodayKey();
}

function extractTime(eventStart) {
  if (eventStart?.dateTime && eventStart.dateTime.length >= 16) {
    return eventStart.dateTime.slice(11, 16);
  }
  return '09:00';
}

function formatRfc3339Local(dateKey, hh, mm) {
  const [y, m, d] = dateKey.split('-').map((n) => parseInt(n, 10));
  const localDate = new Date(y, m - 1, d, hh, mm, 0);
  const offsetMins = -localDate.getTimezoneOffset();
  const sign = offsetMins >= 0 ? '+' : '-';
  const absMins = Math.abs(offsetMins);
  const offH = String(Math.floor(absMins / 60)).padStart(2, '0');
  const offM = String(absMins % 60).padStart(2, '0');
  const padH = String(hh).padStart(2, '0');
  const padM = String(mm).padStart(2, '0');
  return `${dateKey}T${padH}:${padM}:00${sign}${offH}:${offM}`;
}

function buildDateTimeRange(dateKey, timeStr = '09:00', durationMins = 30) {
  const [hh, mm] = (timeStr || '09:00').split(':').map((n) => parseInt(n, 10) || 0);
  const endTotalMins = hh * 60 + mm + durationMins;
  const endH = Math.floor(endTotalMins / 60) % 24;
  const endM = endTotalMins % 60;
  const endDateKey = endTotalMins >= 24 * 60 ? addDays(dateKey, 1) : dateKey;
  const timeZone = getLocalTimeZone();

  return {
    start: { dateTime: formatRfc3339Local(dateKey, hh, mm), timeZone },
    end: { dateTime: formatRfc3339Local(endDateKey, endH, endM), timeZone }
  };
}

function buildChoreReminders(enabled) {
  return {
    useDefault: false,
    overrides: enabled ? [{ method: 'popup', minutes: 0 }] : []
  };
}

function isDigestEvent(ev) {
  return ev?.extendedProperties?.private?.choreQuestDigest === '1';
}

function hasPopupReminder(ev) {
  if (!ev?.reminders || ev.reminders.useDefault) return false;
  return (ev.reminders.overrides || []).some((r) => r.method === 'popup');
}

function sanitizeCustomAreas(areas) {
  if (!Array.isArray(areas)) return [];
  const seen = new Set();
  const out = [];
  for (const item of areas) {
    const clean = String(item || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function sanitizeSyncedSettings(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};

  if (Number.isFinite(Number(raw.weeklyGoal)) && Number(raw.weeklyGoal) >= 20) {
    out.weeklyGoal = Math.round(Number(raw.weeklyGoal));
  }
  const timeCandidate =
    typeof raw.defaultReminderTime === 'string' && /^\d{2}:\d{2}$/.test(raw.defaultReminderTime)
      ? raw.defaultReminderTime
      : typeof raw.dailyReminderTime === 'string' && /^\d{2}:\d{2}$/.test(raw.dailyReminderTime)
        ? raw.dailyReminderTime
        : null;
  if (timeCandidate) {
    out.defaultReminderTime = timeCandidate;
  }
  if (Array.isArray(raw.customAreas)) {
    out.customAreas = sanitizeCustomAreas(raw.customAreas);
  }
  if (Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) >= 0) {
    out.updatedAt = Math.round(Number(raw.updatedAt));
  } else {
    out.updatedAt = 0;
  }

  return Object.keys(out).length > 1 ? out : null;
}

export function parseCalendarSettings(description) {
  if (typeof description !== 'string' || !description) return null;
  const startIdx = description.lastIndexOf(SETTINGS_MARKER_START);
  if (startIdx === -1) return null;
  const jsonStart = startIdx + SETTINGS_MARKER_START.length;
  const endIdx = description.lastIndexOf(SETTINGS_MARKER_END);
  if (endIdx <= jsonStart) return null;

  try {
    const parsed = JSON.parse(description.slice(jsonStart, endIdx));
    return sanitizeSyncedSettings(parsed);
  } catch {
    return null;
  }
}

export function formatCalendarDescription(existingDescription, settings) {
  let base = typeof existingDescription === 'string' ? existingDescription : '';
  const startIdx = base.lastIndexOf(SETTINGS_MARKER_START);
  if (startIdx !== -1) {
    base = base.slice(0, startIdx);
  }
  base = base.trim() || DEFAULT_CALENDAR_DESCRIPTION;

  const payload = {
    v: 2,
    weeklyGoal: Math.max(20, Math.round(Number(settings.weeklyGoal) || 200)),
    defaultReminderTime: /^\d{2}:\d{2}$/.test(settings.defaultReminderTime || '')
      ? settings.defaultReminderTime
      : '09:00',
    customAreas: sanitizeCustomAreas(settings.customAreas),
    updatedAt: Math.round(Number(settings.updatedAt) || Date.now())
  };

  return `${base}\n\n${SETTINGS_MARKER_START}${JSON.stringify(payload)}${SETTINGS_MARKER_END}`;
}

export class GoogleCalendarStore {
  constructor() {
    this.clientId = '';
    this.calendarId = '';
    this.token = readStoredToken();
    this.legacyDigestIds = []; // leftover digest events from earlier version (cleaned up once)
    this.legacyAllDaySeries = []; // legacy all-day chores to upgrade once to timed notifications
    this.calendarDescription = '';
    this.remoteSettings = null;
  }

  configure({ clientId, calendarId }) {
    this.clientId = (clientId || '').trim();
    this.calendarId = (calendarId || '').trim();
  }

  hasValidToken() {
    return Boolean(this.token?.accessToken && Date.now() < this.token.expiresAt - 60_000);
  }

  isConfigured() {
    return Boolean(this.clientId);
  }

  preloadAuth() {
    loadGisScript().catch(() => {});
  }

  connect({ interactive = true } = {}) {
    if (!this.clientId) {
      return Promise.reject(new Error('Add your Google OAuth Client ID in Settings first.'));
    }

    const startOAuth = () =>
      new Promise((resolve, reject) => {
        const tokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: this.clientId,
          scope: CALENDAR_SCOPE,
          callback: (response) => {
            if (response.error) {
              reject(new Error(response.error_description || response.error));
              return;
            }
            const expiresInSec = Number(response.expires_in) || 3600;
            this.token = {
              accessToken: response.access_token,
              expiresAt: Date.now() + expiresInSec * 1000
            };
            writeStoredToken(this.token);
            resolve(this.token);
          },
          error_callback: (err) => {
            reject(new Error(err?.message || 'Google sign-in popup was closed or blocked.'));
          }
        });

        tokenClient.requestAccessToken({ prompt: interactive ? 'consent' : '' });
      });

    // Run synchronously inside the user tap gesture when GIS is already loaded (prevents iOS Safari popup blocking)
    if (window.google?.accounts?.oauth2) {
      return startOAuth();
    }
    return loadGisScript().then(startOAuth);
  }

  disconnect() {
    if (this.token?.accessToken && window.google?.accounts?.oauth2) {
      try {
        window.google.accounts.oauth2.revoke(this.token.accessToken, () => {});
      } catch {
        // Ignore revoke failures
      }
    }
    this.token = null;
    this.calendarDescription = '';
    this.remoteSettings = null;
    writeStoredToken(null);
  }

  async apiFetch(path, options = {}) {
    if (!this.hasValidToken()) {
      throw new Error('TOKEN_EXPIRED');
    }

    const res = await fetch(`${CALENDAR_API}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.token.accessToken}`,
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });

    if (res.status === 401) {
      this.token = null;
      writeStoredToken(null);
      throw new Error('TOKEN_EXPIRED');
    }

    if (res.status === 204) {
      return null;
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data?.error?.message || `Google Calendar API error (${res.status})`;
      throw new Error(message);
    }

    return data;
  }

  async ensureCalendar() {
    // Verify cached calendarId still exists
    if (this.calendarId) {
      try {
        const cal = await this.apiFetch(`/calendars/${encodeURIComponent(this.calendarId)}`);
        this.calendarDescription = cal?.description || '';
        this.remoteSettings = parseCalendarSettings(this.calendarDescription);
        return this.calendarId;
      } catch (err) {
        if (err.message === 'TOKEN_EXPIRED') throw err;
        this.calendarId = '';
      }
    }

    // Look for existing "Chore Quest" calendar
    const list = await this.apiFetch('/users/me/calendarList?minAccessRole=writer');
    const existing = (list.items || []).find((c) => c.summary === CALENDAR_NAME);
    if (existing) {
      this.calendarId = existing.id;
      this.calendarDescription = existing.description || '';
      this.remoteSettings = parseCalendarSettings(this.calendarDescription);
      return this.calendarId;
    }

    // Create dedicated secondary calendar
    const created = await this.apiFetch('/calendars', {
      method: 'POST',
      body: JSON.stringify({
        summary: CALENDAR_NAME,
        description: DEFAULT_CALENDAR_DESCRIPTION,
        timeZone: getLocalTimeZone()
      })
    });

    this.calendarId = created.id;
    this.calendarDescription = created?.description || DEFAULT_CALENDAR_DESCRIPTION;
    this.remoteSettings = null;
    return this.calendarId;
  }

  async saveSettings(settings) {
    const calId = await this.ensureCalendar();
    const encCal = encodeURIComponent(calId);
    const description = formatCalendarDescription(this.calendarDescription, settings);
    const updated = await this.apiFetch(`/calendars/${encCal}`, {
      method: 'PATCH',
      body: JSON.stringify({ description })
    });
    this.calendarDescription = updated?.description || description;
    this.remoteSettings = parseCalendarSettings(this.calendarDescription);
    return this.remoteSettings;
  }

  async fetchAllPages(basePath) {
    const items = [];
    let pageToken = '';
    for (let page = 0; page < 20; page++) {
      const sep = basePath.includes('?') ? '&' : '?';
      const url = pageToken
        ? `${basePath}${sep}pageToken=${encodeURIComponent(pageToken)}`
        : basePath;
      const resp = await this.apiFetch(url);
      if (resp?.items?.length) {
        items.push(...resp.items);
      }
      pageToken = resp?.nextPageToken || '';
      if (!pageToken) break;
    }
    return items;
  }

  async fetchAll(todayKey = getTodayKey()) {
    const calId = await this.ensureCalendar();
    const encCal = encodeURIComponent(calId);

    const timeMin = `${addDays(getWeekStartKey(todayKey), -52 * 7)}T00:00:00Z`;
    const timeMax = `${addDays(todayKey, 45)}T23:59:59Z`;

    const [masterItems, instanceItems] = await Promise.all([
      this.fetchAllPages(
        `/calendars/${encCal}/events?singleEvents=false&timeMin=${encodeURIComponent(timeMin)}&maxResults=2500`
      ),
      this.fetchAllPages(
        `/calendars/${encCal}/events?singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&maxResults=2500`
      )
    ]);

    const seriesMap = new Map();
    const series = [];
    const legacyDigestIds = [];
    const legacyAllDaySeries = [];

    for (const ev of masterItems) {
      if (ev.status === 'cancelled' || ev.recurringEventId) continue;

      if (isDigestEvent(ev)) {
        legacyDigestIds.push(ev.id);
        continue;
      }

      const startDate = extractDateKey(ev.start);
      const rruleLine = (ev.recurrence || []).find((r) => r.toUpperCase().startsWith('RRULE:'));
      const priv = ev.extendedProperties?.private || {};
      const schedule = parseRrule(rruleLine, startDate);
      const summaryTrim = (ev.summary || '').trim();
      const isOnce = schedule.type === 'once';
      const isAllDay = Boolean(ev.start?.date && !ev.start?.dateTime);
      const skipped = isOnce && (priv.skipped === 'true' || summaryTrim.startsWith(SKIPPED_PREFIX));
      const completed =
        isOnce &&
        !skipped &&
        (priv.completed === 'true' || summaryTrim.startsWith(COMPLETED_PREFIX));
      const reminderEnabled =
        priv.reminderEnabled !== undefined
          ? priv.reminderEnabled !== 'false'
          : isAllDay
            ? true
            : hasPopupReminder(ev);

      const item = {
        id: ev.id,
        title: cleanTitle(ev.summary),
        points: Math.max(1, parseInt(priv.points || '25', 10) || 25),
        category: priv.category || 'General',
        schedule,
        startDate,
        isAllDay,
        reminderTime: extractTime(ev.start),
        reminderEnabled,
        ...(isOnce ? { completed, skipped } : {})
      };
      series.push(item);
      seriesMap.set(item.id, item);

      if (isAllDay && !(isOnce && (completed || skipped))) {
        legacyAllDaySeries.push(item);
      }
    }

    const occurrences = [];
    for (const inst of instanceItems) {
      if (inst.status === 'cancelled' || isDigestEvent(inst)) continue;
      const parentId = inst.recurringEventId || inst.id;
      const parent = seriesMap.get(parentId);
      const priv = inst.extendedProperties?.private || {};
      const dateKey = extractDateKey(inst.start);
      const title = parent ? parent.title : cleanTitle(inst.summary);
      const summaryTrim = (inst.summary || '').trim();
      const skipped = priv.skipped === 'true' || summaryTrim.startsWith(SKIPPED_PREFIX);
      const completed =
        !skipped &&
        (priv.completed === 'true' || summaryTrim.startsWith(COMPLETED_PREFIX));

      occurrences.push({
        id: inst.id,
        seriesId: parentId,
        dateKey,
        title,
        points: Number(priv.points) || parent?.points || 25,
        category: priv.category || parent?.category || 'General',
        reminderTime: parent?.reminderTime || extractTime(inst.start),
        reminderEnabled: parent ? parent.reminderEnabled : hasPopupReminder(inst),
        completed,
        completedAt: priv.completedAt || (completed ? `${dateKey}T12:00:00.000Z` : null),
        skipped,
        skippedAt: priv.skippedAt || (skipped ? `${dateKey}T12:00:00.000Z` : null)
      });
    }

    this.legacyDigestIds = legacyDigestIds;
    this.legacyAllDaySeries = legacyAllDaySeries;

    occurrences.sort((a, b) => (a.dateKey === b.dateKey ? a.title.localeCompare(b.title) : a.dateKey.localeCompare(b.dateKey)));
    return { calendarId: calId, series, occurrences, remoteSettings: this.remoteSettings };
  }

  async createChore(choreInput) {
    const calId = await this.ensureCalendar();
    const encCal = encodeURIComponent(calId);
    const alignedStart = alignStartDate(choreInput.startDate || getTodayKey(), choreInput.schedule);
    const reminderTime = /^\d{2}:\d{2}$/.test(choreInput.reminderTime || '')
      ? choreInput.reminderTime
      : '09:00';
    const reminderEnabled = choreInput.reminderEnabled !== false;
    const { start, end } = buildDateTimeRange(alignedStart, reminderTime, 30);
    const rrule = buildRrule(choreInput.schedule);

    const payload = {
      summary: choreInput.title.trim(),
      description: `${choreInput.points} pts · ${describeSchedule(choreInput.schedule)}\nManaged by Chore Quest`,
      start,
      end,
      transparency: 'transparent',
      ...(rrule ? { recurrence: [rrule] } : {}),
      reminders: buildChoreReminders(reminderEnabled),
      extendedProperties: {
        private: {
          choreQuest: '1',
          points: String(Number(choreInput.points) || 25),
          category: choreInput.category || 'General',
          reminderEnabled: String(reminderEnabled)
        }
      }
    };

    const created = await this.apiFetch(`/calendars/${encCal}/events`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    return created;
  }

  async updateChore(choreInput) {
    const calId = await this.ensureCalendar();
    const encCal = encodeURIComponent(calId);
    const alignedStart = alignStartDate(choreInput.startDate || getTodayKey(), choreInput.schedule);
    const reminderTime = /^\d{2}:\d{2}$/.test(choreInput.reminderTime || '')
      ? choreInput.reminderTime
      : '09:00';
    const reminderEnabled = choreInput.reminderEnabled !== false;
    const range = buildDateTimeRange(alignedStart, reminderTime, 30);
    const start = choreInput.isAllDay ? { date: null, ...range.start } : range.start;
    const end = choreInput.isAllDay ? { date: null, ...range.end } : range.end;
    const rrule = buildRrule(choreInput.schedule);

    const payload = {
      summary: choreInput.title.trim(),
      description: `${choreInput.points} pts · ${describeSchedule(choreInput.schedule)}\nManaged by Chore Quest`,
      start,
      end,
      transparency: 'transparent',
      recurrence: rrule ? [rrule] : [],
      reminders: buildChoreReminders(reminderEnabled),
      extendedProperties: {
        private: {
          choreQuest: '1',
          points: String(Number(choreInput.points) || 25),
          category: choreInput.category || 'General',
          reminderEnabled: String(reminderEnabled)
        }
      }
    };

    try {
      return await this.apiFetch(`/calendars/${encCal}/events/${encodeURIComponent(choreInput.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
      });
    } catch (err) {
      if (err.message === 'TOKEN_EXPIRED' || !choreInput.isAllDay) throw err;
      // Google Calendar occasionally rejects converting a legacy all-day series in place; recreate as timed
      const created = await this.createChore({ ...choreInput, isAllDay: false });
      await this.deleteChore(choreInput.id).catch(() => {});
      return created;
    }
  }

  async deleteChore(seriesId) {
    const calId = await this.ensureCalendar();
    const encCal = encodeURIComponent(calId);
    await this.apiFetch(`/calendars/${encCal}/events/${encodeURIComponent(seriesId)}`, {
      method: 'DELETE'
    });
  }

  async setOccurrenceCompleted(occurrence, completed, timestampOverride = null) {
    const calId = await this.ensureCalendar();
    const encCal = encodeURIComponent(calId);
    const completedAt = completed ? timestampOverride || new Date().toISOString() : '';

    // Silence completed occurrences so early completions don't trigger reminders; restore when unchecked
    const payload = {
      summary: completed ? `${COMPLETED_PREFIX}${occurrence.title}` : occurrence.title,
      colorId: completed ? '2' : null,
      reminders: buildChoreReminders(!completed && occurrence.reminderEnabled !== false),
      extendedProperties: {
        private: {
          choreQuest: '1',
          completed: String(completed),
          completedAt,
          skipped: 'false',
          skippedAt: '',
          points: String(Number(occurrence.points) || 25),
          category: occurrence.category || 'General',
          reminderEnabled: String(occurrence.reminderEnabled !== false)
        }
      }
    };

    await this.apiFetch(`/calendars/${encCal}/events/${encodeURIComponent(occurrence.id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload)
    });
  }

  async setOccurrenceSkipped(occurrence, skipped, timestampOverride = null) {
    const calId = await this.ensureCalendar();
    const encCal = encodeURIComponent(calId);
    const skippedAt = skipped ? timestampOverride || new Date().toISOString() : '';

    // Silence skipped occurrences; restore when unskipped
    const payload = {
      summary: skipped ? `${SKIPPED_PREFIX}${occurrence.title}` : occurrence.title,
      colorId: skipped ? '8' : null,
      reminders: buildChoreReminders(!skipped && occurrence.reminderEnabled !== false),
      extendedProperties: {
        private: {
          choreQuest: '1',
          completed: 'false',
          completedAt: '',
          skipped: String(skipped),
          skippedAt,
          points: String(Number(occurrence.points) || 25),
          category: occurrence.category || 'General',
          reminderEnabled: String(occurrence.reminderEnabled !== false)
        }
      }
    };

    await this.apiFetch(`/calendars/${encCal}/events/${encodeURIComponent(occurrence.id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload)
    });
  }

  /**
   * Removes all historical chore occurrences, old one-time chores, and old digest events
   * strictly prior to cutoffKey (Monday of the current week), while preserving recurring
   * schedules (with exact phase) and any current-week/future completed or skipped states.
   */
  async clearHistoryBefore(cutoffKey, { series = [], occurrences = [] } = {}) {
    const calId = await this.ensureCalendar();
    const encCal = encodeURIComponent(calId);

    let updatedSeriesCount = 0;
    let deletedEventsCount = 0;
    let restoredCount = 0;

    // 1. Snapshot current-week/future completed or skipped states for series whose master start will shift
    const shiftingSeriesIds = new Set(
      series
        .filter((c) => c.schedule?.type !== 'once' && (c.startDate || '') < cutoffKey)
        .map((c) => c.id)
    );

    const preserved = new Map();
    let maxPreservedDate = cutoffKey;
    for (const occ of occurrences) {
      if (
        shiftingSeriesIds.has(occ.seriesId) &&
        occ.dateKey >= cutoffKey &&
        (occ.completed || occ.skipped)
      ) {
        preserved.set(`${occ.seriesId}__${occ.dateKey}`, {
          title: occ.title,
          points: occ.points,
          category: occ.category,
          reminderEnabled: occ.reminderEnabled !== false,
          completed: Boolean(occ.completed),
          completedAt: occ.completedAt || null,
          skipped: Boolean(occ.skipped),
          skippedAt: occ.skippedAt || null
        });
        if (occ.dateKey > maxPreservedDate) maxPreservedDate = occ.dateKey;
      }
    }

    // 2. Delete old one-time chores (< cutoffKey) and advance recurring masters (< cutoffKey)
    for (const chore of series) {
      if ((chore.startDate || '') >= cutoffKey) continue;

      if (chore.schedule?.type === 'once') {
        try {
          await this.deleteChore(chore.id);
          deletedEventsCount++;
        } catch {
          // Ignore if already deleted
        }
      } else {
        const nextStart =
          getNextOccurrence(chore, cutoffKey) || alignStartDate(cutoffKey, chore.schedule);
        await this.updateChore({ ...chore, startDate: nextStart });
        updatedSeriesCount++;
      }
    }

    // 3. Re-apply any current-week/future completed or skipped states if shifting the master reset them
    if (preserved.size > 0) {
      const timeMin = `${cutoffKey}T00:00:00Z`;
      const timeMax = `${addDays(maxPreservedDate, 2)}T23:59:59Z`;
      const freshInstances = await this.fetchAllPages(
        `/calendars/${encCal}/events?singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&maxResults=2500`
      );

      for (const inst of freshInstances) {
        if (inst.status === 'cancelled' || isDigestEvent(inst)) continue;
        const parentId = inst.recurringEventId || inst.id;
        const dk = extractDateKey(inst.start);
        const snap = preserved.get(`${parentId}__${dk}`);
        if (!snap) continue;

        const priv = inst.extendedProperties?.private || {};
        const summaryTrim = (inst.summary || '').trim();
        const alreadySkipped = priv.skipped === 'true' || summaryTrim.startsWith(SKIPPED_PREFIX);
        const alreadyCompleted =
          !alreadySkipped &&
          (priv.completed === 'true' || summaryTrim.startsWith(COMPLETED_PREFIX));

        const freshOcc = {
          id: inst.id,
          title: snap.title,
          points: snap.points,
          category: snap.category,
          reminderEnabled: snap.reminderEnabled
        };

        if (snap.completed && !alreadyCompleted) {
          await this.setOccurrenceCompleted(freshOcc, true, snap.completedAt);
          restoredCount++;
        } else if (snap.skipped && !alreadySkipped) {
          await this.setOccurrenceSkipped(freshOcc, true, snap.skippedAt);
          restoredCount++;
        }
      }
    }

    // 4. Delete any remaining events strictly before cutoffKey (old digests, orphaned exceptions, old one-time events)
    const pastEvents = await this.fetchAllPages(
      `/calendars/${encCal}/events?singleEvents=true&timeMax=${encodeURIComponent(`${cutoffKey}T23:59:59Z`)}&maxResults=2500`
    );

    for (const ev of pastEvents) {
      if (ev.status === 'cancelled') continue;
      const dk = extractDateKey(ev.start);
      // Strict date check protects current-week Monday events across all UTC offsets
      if (!dk || dk >= cutoffKey) continue;
      try {
        await this.apiFetch(`/calendars/${encCal}/events/${encodeURIComponent(ev.id)}`, {
          method: 'DELETE'
        });
        deletedEventsCount++;
      } catch {
        // Ignore already-deleted (404/410) instances
      }
    }

    return { updatedSeriesCount, deletedEventsCount, restoredCount };
  }

  /**
   * One-time cleanup: deletes leftover legacy digest events and upgrades any
   * legacy all-day chores to timed events with per-chore popup notifications.
   * Performs 0 API calls once migrated.
   */
  async migrateLegacyEvents(defaultReminderTime = '09:00') {
    const digestIds = [...this.legacyDigestIds];
    const allDayChores = [...this.legacyAllDaySeries];
    if (digestIds.length === 0 && allDayChores.length === 0) {
      return { deletedDigests: 0, upgradedChores: 0 };
    }

    const calId = await this.ensureCalendar();
    const encCal = encodeURIComponent(calId);
    const fallbackTime = /^\d{2}:\d{2}$/.test(defaultReminderTime || '')
      ? defaultReminderTime
      : '09:00';

    this.legacyDigestIds = [];
    this.legacyAllDaySeries = [];

    let deletedDigests = 0;
    let upgradedChores = 0;

    for (const id of digestIds) {
      try {
        await this.apiFetch(`/calendars/${encCal}/events/${encodeURIComponent(id)}`, {
          method: 'DELETE'
        });
        deletedDigests++;
      } catch (err) {
        if (err.message === 'TOKEN_EXPIRED') throw err;
      }
    }

    for (const chore of allDayChores) {
      try {
        await this.updateChore({
          ...chore,
          reminderTime: fallbackTime,
          reminderEnabled: chore.reminderEnabled !== false
        });
        upgradedChores++;
      } catch (err) {
        if (err.message === 'TOKEN_EXPIRED') throw err;
      }
    }

    return { deletedDigests, upgradedChores };
  }

  async migrateLocalChores(localSeries) {
    let createdCount = 0;
    for (const chore of localSeries) {
      await this.createChore(chore);
      createdCount++;
    }
    return createdCount;
  }

  async importChores(chores, existingSeries = [], { mode = 'skip-duplicates', onProgress = null } = {}) {
    let deleted = 0;
    let skipped = 0;
    let added = 0;

    const existingTitles = new Set(existingSeries.map((c) => c.title.trim().toLowerCase()));
    const toCreate = [];

    for (const chore of chores) {
      const normTitle = chore.title.trim().toLowerCase();
      if (mode === 'skip-duplicates' && existingTitles.has(normTitle)) {
        skipped++;
        continue;
      }
      existingTitles.add(normTitle);
      toCreate.push(chore);
    }

    const totalOps = (mode === 'replace' ? existingSeries.length : 0) + toCreate.length;
    let completedOps = 0;

    if (mode === 'replace') {
      for (const existing of existingSeries) {
        await this.deleteChore(existing.id);
        deleted++;
        completedOps++;
        if (onProgress) onProgress(completedOps, totalOps, 'Removing existing chores');
      }
    }

    for (const chore of toCreate) {
      await this.createChore(chore);
      added++;
      completedOps++;
      if (onProgress) onProgress(completedOps, totalOps, 'Creating chores');
    }

    return { added, skipped, deleted };
  }
}
