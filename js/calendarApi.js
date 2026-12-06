import { getActiveOverdueOccurrences } from './gamification.js';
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
const DIGEST_HORIZON_DAYS = 14;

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

function buildAllDayRange(dateKey) {
  return {
    start: { date: dateKey },
    end: { date: addDays(dateKey, 1) }
  };
}

function buildDateTimeRange(dateKey, timeStr = '09:00', durationMins = 30) {
  const [hh, mm] = (timeStr || '09:00').split(':').map((n) => parseInt(n, 10) || 0);
  const startH = String(hh).padStart(2, '0');
  const startM = String(mm).padStart(2, '0');

  const endTotalMins = hh * 60 + mm + durationMins;
  const endH = String(Math.floor(endTotalMins / 60) % 24).padStart(2, '0');
  const endM = String(endTotalMins % 60).padStart(2, '0');
  const endDateKey = endTotalMins >= 24 * 60 ? addDays(dateKey, 1) : dateKey;
  const timeZone = getLocalTimeZone();

  return {
    start: { dateTime: `${dateKey}T${startH}:${startM}:00`, timeZone },
    end: { dateTime: `${endDateKey}T${endH}:${endM}:00`, timeZone }
  };
}

function isDigestEvent(ev) {
  return ev?.extendedProperties?.private?.choreQuestDigest === '1';
}

function hasPopupReminder(ev) {
  if (!ev?.reminders || ev.reminders.useDefault) return false;
  return (ev.reminders.overrides || []).some((r) => r.method === 'popup' && Number(r.minutes) === 0);
}

function parseTimeToMinutes(timeStr, fallbackMins = 9 * 60) {
  if (!/^\d{2}:\d{2}$/.test(String(timeStr || ''))) return fallbackMins;
  const [hh, mm] = timeStr.split(':').map((n) => parseInt(n, 10));
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return fallbackMins;
  }
  return hh * 60 + mm;
}

function formatMinutesToTime(totalMins) {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.floor(totalMins)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function getCurrentLocalTimeStr() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

/**
 * Computes the list of daily notification times ("HH:MM") starting at startTime
 * and repeating every repeatHours until untilTime (inclusive, capped within the same day).
 */
export function buildReminderSlots(startTime = '09:00', repeatHours = 0, untilTime = '22:00') {
  const startMin = parseTimeToMinutes(startTime, 9 * 60);
  const slots = [formatMinutesToTime(startMin)];
  const repeat = Number(repeatHours) || 0;
  if (repeat <= 0) return slots;

  const stepMins = Math.max(60, Math.round(repeat * 60));
  const untilMin = parseTimeToMinutes(untilTime, 22 * 60);
  if (untilMin < startMin) return slots;

  for (let m = startMin + stepMins; m <= untilMin && m < 24 * 60; m += stepMins) {
    slots.push(formatMinutesToTime(m));
  }
  return slots;
}

/**
 * Builds the desired single-per-day notification digest map for [todayKey, todayKey + horizonDays].
 * Returns Map<dateKey, { dateKey, summary, description, count }>.
 */
export function buildDailyDigestPlan(occurrences, todayKey = getTodayKey(), horizonDays = DIGEST_HORIZON_DAYS) {
  const endKey = addDays(todayKey, horizonDays);
  const byDate = new Map();

  for (const occ of occurrences) {
    if (occ.completed || occ.skipped) continue;
    if (occ.dateKey < todayKey || occ.dateKey > endKey) continue;
    if (!byDate.has(occ.dateKey)) byDate.set(occ.dateKey, []);
    byDate.get(occ.dateKey).push({ ...occ, _isOverdue: false });
  }

  // Include active overdue chores in today's single notification so missed tasks aren't forgotten
  const activeOverdue = getActiveOverdueOccurrences(occurrences, todayKey);
  if (activeOverdue.length > 0) {
    const todayItems = byDate.get(todayKey) || [];
    for (const occ of activeOverdue) {
      todayItems.push({ ...occ, _isOverdue: true });
    }
    byDate.set(todayKey, todayItems);
  }

  const plan = new Map();
  for (const [dateKey, items] of byDate.entries()) {
    const sorted = [...items].sort((a, b) => {
      if (a._isOverdue !== b._isOverdue) return a._isOverdue ? -1 : 1;
      return a.title.localeCompare(b.title);
    });

    const summaryLabels = sorted.map((item) => (item._isOverdue ? `${item.title} (overdue)` : item.title));
    const summary =
      sorted.length === 1
        ? `Chore: ${summaryLabels[0]}`
        : `Chores (${sorted.length}): ${summaryLabels.join(', ')}`;

    const lines = sorted.map(
      (item) =>
        `• ${item.title} (${Number(item.points) || 25} pts)${item._isOverdue ? ' [overdue]' : ''}`
    );
    const description = `Tasks to complete:\n${lines.join('\n')}\n\nManaged by Chore Quest`;

    plan.set(dateKey, { dateKey, summary, description, count: sorted.length });
  }

  return plan;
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
  if (typeof raw.dailyReminderEnabled === 'boolean') {
    out.dailyReminderEnabled = raw.dailyReminderEnabled;
  }
  if (typeof raw.dailyReminderTime === 'string' && /^\d{2}:\d{2}$/.test(raw.dailyReminderTime)) {
    out.dailyReminderTime = raw.dailyReminderTime;
  }
  if (Number.isFinite(Number(raw.dailyReminderRepeatHours)) && Number(raw.dailyReminderRepeatHours) >= 0) {
    out.dailyReminderRepeatHours = Math.round(Number(raw.dailyReminderRepeatHours));
  }
  if (typeof raw.dailyReminderUntil === 'string' && /^\d{2}:\d{2}$/.test(raw.dailyReminderUntil)) {
    out.dailyReminderUntil = raw.dailyReminderUntil;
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
    v: 1,
    weeklyGoal: Math.max(20, Math.round(Number(settings.weeklyGoal) || 200)),
    dailyReminderEnabled: settings.dailyReminderEnabled !== false,
    dailyReminderTime: /^\d{2}:\d{2}$/.test(settings.dailyReminderTime || '')
      ? settings.dailyReminderTime
      : '09:00',
    dailyReminderRepeatHours: Math.max(0, Math.round(Number(settings.dailyReminderRepeatHours) || 0)),
    dailyReminderUntil: /^\d{2}:\d{2}$/.test(settings.dailyReminderUntil || '')
      ? settings.dailyReminderUntil
      : '22:00',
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
    this.digestEvents = new Map(); // digestDate -> raw event[]
    this.noisyMasterIds = []; // legacy chore events still carrying per-task reminders
    this.calendarDescription = '';
    this.remoteSettings = null;
    this._digestSyncPromise = null;
    this._pendingDigestArgs = null;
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

  async connect({ interactive = true } = {}) {
    if (!this.clientId) {
      throw new Error('Add your Google OAuth Client ID in Settings first.');
    }

    await loadGisScript();

    return new Promise((resolve, reject) => {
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
      this.fetchAllPages(`/calendars/${encCal}/events?singleEvents=false&maxResults=2500`),
      this.fetchAllPages(
        `/calendars/${encCal}/events?singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&maxResults=2500`
      )
    ]);

    const seriesMap = new Map();
    const series = [];
    const digestEvents = new Map();
    const noisyMasterIds = [];

    for (const ev of masterItems) {
      if (ev.status === 'cancelled' || ev.recurringEventId) continue;

      if (isDigestEvent(ev)) {
        const dk = ev.extendedProperties?.private?.digestDate || extractDateKey(ev.start);
        if (!digestEvents.has(dk)) digestEvents.set(dk, []);
        digestEvents.get(dk).push(ev);
        continue;
      }

      if (ev.reminders?.useDefault !== false || (ev.reminders?.overrides?.length || 0) > 0) {
        noisyMasterIds.push(ev.id);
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

      const item = {
        id: ev.id,
        title: cleanTitle(ev.summary),
        points: Math.max(1, parseInt(priv.points || '25', 10) || 25),
        category: priv.category || 'General',
        schedule,
        startDate,
        isAllDay,
        reminderTime: extractTime(ev.start),
        ...(isOnce ? { completed, skipped } : {})
      };
      series.push(item);
      seriesMap.set(item.id, item);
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
        completed,
        completedAt: priv.completedAt || (completed ? `${dateKey}T12:00:00.000Z` : null),
        skipped,
        skippedAt: priv.skippedAt || (skipped ? `${dateKey}T12:00:00.000Z` : null)
      });
    }

    this.digestEvents = digestEvents;
    this.noisyMasterIds = noisyMasterIds;

    occurrences.sort((a, b) => (a.dateKey === b.dateKey ? a.title.localeCompare(b.title) : a.dateKey.localeCompare(b.dateKey)));
    return { calendarId: calId, series, occurrences, remoteSettings: this.remoteSettings };
  }

  async createChore(choreInput) {
    const calId = await this.ensureCalendar();
    const encCal = encodeURIComponent(calId);
    const alignedStart = alignStartDate(choreInput.startDate || getTodayKey(), choreInput.schedule);
    const { start, end } = buildAllDayRange(alignedStart);
    const rrule = buildRrule(choreInput.schedule);

    // Individual chore events carry NO reminders — the single daily digest event handles notifications.
    const payload = {
      summary: choreInput.title.trim(),
      description: `${choreInput.points} pts · ${describeSchedule(choreInput.schedule)}\nManaged by Chore Quest`,
      start,
      end,
      transparency: 'transparent',
      ...(rrule ? { recurrence: [rrule] } : {}),
      reminders: {
        useDefault: false,
        overrides: []
      },
      extendedProperties: {
        private: {
          choreQuest: '1',
          points: String(Number(choreInput.points) || 25),
          category: choreInput.category || 'General'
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
    // Preserve timed vs all-day format when patching legacy timed events to avoid Google API 400 errors
    const { start, end } =
      choreInput.isAllDay === false
        ? buildDateTimeRange(alignedStart, choreInput.reminderTime || '09:00', 30)
        : buildAllDayRange(alignedStart);
    const rrule = buildRrule(choreInput.schedule);

    const payload = {
      summary: choreInput.title.trim(),
      description: `${choreInput.points} pts · ${describeSchedule(choreInput.schedule)}\nManaged by Chore Quest`,
      start,
      end,
      transparency: 'transparent',
      recurrence: rrule ? [rrule] : [],
      reminders: {
        useDefault: false,
        overrides: []
      },
      extendedProperties: {
        private: {
          choreQuest: '1',
          points: String(Number(choreInput.points) || 25),
          category: choreInput.category || 'General'
        }
      }
    };

    return this.apiFetch(`/calendars/${encCal}/events/${encodeURIComponent(choreInput.id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload)
    });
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

    // Individual chore events never carry reminders; mark completed instances green with ✓
    const payload = {
      summary: completed ? `${COMPLETED_PREFIX}${occurrence.title}` : occurrence.title,
      colorId: completed ? '2' : null,
      reminders: {
        useDefault: false,
        overrides: []
      },
      extendedProperties: {
        private: {
          choreQuest: '1',
          completed: String(completed),
          completedAt,
          skipped: 'false',
          skippedAt: '',
          points: String(Number(occurrence.points) || 25),
          category: occurrence.category || 'General'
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

    // Individual chore events never carry reminders; mark skipped instances grey with ⊘
    const payload = {
      summary: skipped ? `${SKIPPED_PREFIX}${occurrence.title}` : occurrence.title,
      colorId: skipped ? '8' : null,
      reminders: {
        useDefault: false,
        overrides: []
      },
      extendedProperties: {
        private: {
          choreQuest: '1',
          completed: 'false',
          completedAt: '',
          skipped: String(skipped),
          skippedAt,
          points: String(Number(occurrence.points) || 25),
          category: occurrence.category || 'General'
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
          category: snap.category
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

    // Clean cached digest map entries prior to cutoffKey
    for (const dk of Array.from(this.digestEvents.keys())) {
      if (dk < cutoffKey) {
        this.digestEvents.delete(dk);
      }
    }

    return { updatedSeriesCount, deletedEventsCount, restoredCount };
  }

  /**
   * Keeps one Google Calendar notification event per day (over the next 14 days)
   * containing all pending chores for that day. Serialized so rapid clicks never race.
   */
  syncDailyNotifications(args) {
    this._pendingDigestArgs = args;
    if (this._digestSyncPromise) {
      return this._digestSyncPromise;
    }

    this._digestSyncPromise = (async () => {
      try {
        while (this._pendingDigestArgs) {
          const nextArgs = this._pendingDigestArgs;
          this._pendingDigestArgs = null;
          await this._runDailyDigestSync(nextArgs);
        }
      } finally {
        this._digestSyncPromise = null;
      }
    })();

    return this._digestSyncPromise;
  }

  async _runDailyDigestSync({
    occurrences,
    todayKey = getTodayKey(),
    enabled = true,
    time = '09:00',
    repeatHours = 0,
    untilTime = '22:00',
    nowTime = getCurrentLocalTimeStr()
  }) {
    const calId = await this.ensureCalendar();
    const encCal = encodeURIComponent(calId);

    // 1. Silence any legacy individual chore events that still have old per-task reminders
    if (this.noisyMasterIds.length > 0) {
      const toSilence = [...this.noisyMasterIds];
      this.noisyMasterIds = [];
      for (const id of toSilence) {
        try {
          await this.apiFetch(`/calendars/${encCal}/events/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ reminders: { useDefault: false, overrides: [] } })
          });
        } catch (err) {
          if (err.message === 'TOKEN_EXPIRED') throw err;
        }
      }
    }

    // 2. Compute desired daily digests & reminder slots
    const desired = enabled ? buildDailyDigestPlan(occurrences, todayKey, DIGEST_HORIZON_DAYS) : new Map();
    const slots = buildReminderSlots(time || '09:00', repeatHours, untilTime || '22:00');
    const slotSet = new Set(slots);

    // 3. Delete stale, past, disabled, out-of-schedule, or duplicate digest events
    const existingByDaySlot = new Map(); // dk -> Map<slotTime, ev>
    for (const [dk, evList] of [...this.digestEvents.entries()]) {
      const wantThisDay = desired.has(dk);
      if (!wantThisDay || dk < todayKey) {
        for (const ev of evList) {
          await this.apiFetch(`/calendars/${encCal}/events/${encodeURIComponent(ev.id)}`, {
            method: 'DELETE'
          }).catch((err) => {
            if (err.message === 'TOKEN_EXPIRED') throw err;
          });
        }
        this.digestEvents.delete(dk);
        continue;
      }

      const daySlotMap = new Map();
      const kept = [];
      for (const ev of evList) {
        const slotKey = ev.extendedProperties?.private?.digestSlot || extractTime(ev.start);
        if (!slotSet.has(slotKey) || daySlotMap.has(slotKey)) {
          await this.apiFetch(`/calendars/${encCal}/events/${encodeURIComponent(ev.id)}`, {
            method: 'DELETE'
          }).catch((err) => {
            if (err.message === 'TOKEN_EXPIRED') throw err;
          });
        } else {
          daySlotMap.set(slotKey, ev);
          kept.push(ev);
        }
      }
      existingByDaySlot.set(dk, daySlotMap);
      this.digestEvents.set(dk, kept);
    }

    // 4. Create or update digest events per slot
    for (const [dk, item] of desired.entries()) {
      const daySlotMap = existingByDaySlot.get(dk) || new Map();
      const nextEvList = [];

      for (let i = 0; i < slots.length; i++) {
        const slotTime = slots[i];
        const existing = daySlotMap.get(slotTime) || null;
        const isPastToday = dk === todayKey && slotTime < nowTime;

        if (isPastToday) {
          // Avoid creating past events or patching already-fired slots (prevents stale re-popups)
          if (existing) nextEvList.push(existing);
          continue;
        }

        const slotSummary = i === 0 ? item.summary : `Reminder — ${item.summary}`;
        const { start, end } = buildDateTimeRange(dk, slotTime, 15);
        const payload = {
          summary: slotSummary,
          description: item.description,
          start,
          end,
          colorId: '9',
          transparency: 'transparent',
          reminders: {
            useDefault: false,
            overrides: [{ method: 'popup', minutes: 0 }]
          },
          extendedProperties: {
            private: {
              choreQuest: '1',
              choreQuestDigest: '1',
              digestDate: dk,
              digestSlot: slotTime
            }
          }
        };

        if (existing) {
          const unchanged =
            existing.summary === slotSummary &&
            (existing.description || '') === item.description &&
            extractTime(existing.start) === slotTime &&
            existing.extendedProperties?.private?.digestSlot === slotTime &&
            hasPopupReminder(existing);

          if (unchanged) {
            nextEvList.push(existing);
            continue;
          }

          const patched = await this.apiFetch(
            `/calendars/${encCal}/events/${encodeURIComponent(existing.id)}`,
            {
              method: 'PATCH',
              body: JSON.stringify(payload)
            }
          );
          nextEvList.push(patched || { ...existing, ...payload });
        } else {
          const created = await this.apiFetch(`/calendars/${encCal}/events`, {
            method: 'POST',
            body: JSON.stringify(payload)
          });
          nextEvList.push(created || payload);
        }
      }

      if (nextEvList.length > 0) {
        this.digestEvents.set(dk, nextEvList);
      } else {
        this.digestEvents.delete(dk);
      }
    }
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
