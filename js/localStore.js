import {
  addDays,
  alignStartDate,
  expandOccurrences,
  getNextOccurrence,
  getTodayKey,
  getWeekStartKey,
  parseDateKey
} from './recurrence.js';

const SETTINGS_KEY = 'choreQuest.settings.v1';
const LOCAL_DATA_KEY = 'choreQuest.localData.v1';

const DEFAULT_SETTINGS = {
  googleClientId: '',
  calendarId: '',
  weeklyGoal: 200,
  soundEnabled: true,
  theme: 'auto', // 'auto' | 'light' | 'dark'
  defaultReminderTime: '09:00',
  customAreas: [],
  settingsUpdatedAt: 0
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    const merged = { ...DEFAULT_SETTINGS, ...parsed };
    if (!parsed.defaultReminderTime && /^\d{2}:\d{2}$/.test(parsed.dailyReminderTime || '')) {
      merged.defaultReminderTime = parsed.dailyReminderTime;
    }
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(partial) {
  const next = { ...loadSettings(), ...partial };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

function createSeedData() {
  const todayKey = getTodayKey();
  const startBase = addDays(todayKey, -21);
  const todayDow = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][parseDateKey(todayKey).getDay()];

  const series = [
    {
      id: 'local-mirrors',
      title: 'Clean bathroom mirrors',
      points: 25,
      category: 'Bathroom',
      schedule: { type: 'monthly_nth', interval: 1, byDay: 'MO', nth: 3, monthDay: 1 },
      startDate: addDays(todayKey, -45),
      reminderTime: '09:00',
      reminderEnabled: true
    },
    {
      id: 'local-kitchen',
      title: 'Wipe kitchen counters & sink',
      points: 10,
      category: 'Kitchen',
      schedule: { type: 'daily', interval: 1, byDay: 'MO', nth: 1, monthDay: 1 },
      startDate: addDays(todayKey, -5),
      reminderTime: '19:30',
      reminderEnabled: true
    },
    {
      id: 'local-vacuum',
      title: 'Vacuum living room & hallway',
      points: 25,
      category: 'Living',
      schedule: { type: 'weekly', interval: 1, byDay: todayDow, nth: 1, monthDay: 1 },
      startDate: startBase,
      reminderTime: '10:00',
      reminderEnabled: true
    },
    {
      id: 'local-sheets',
      title: 'Wash & change bed sheets',
      points: 50,
      category: 'Laundry',
      schedule: { type: 'weekly', interval: 2, byDay: 'SU', nth: 1, monthDay: 1 },
      startDate: startBase,
      reminderTime: '11:00',
      reminderEnabled: true
    }
  ];

  // Mark past occurrences in the last few days as completed so the user sees a realistic initial streak
  const completions = {};
  for (const chore of series) {
    const dates = expandOccurrences(chore, addDays(todayKey, -21), addDays(todayKey, -1));
    for (const dk of dates) {
      completions[`${chore.id}__${dk}`] = `${dk}T12:00:00.000Z`;
    }
  }

  return { series, completions, skips: {} };
}

function readLocalData() {
  try {
    const raw = localStorage.getItem(LOCAL_DATA_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.series)) {
        return {
          series: parsed.series,
          completions: parsed.completions || {},
          skips: parsed.skips || {}
        };
      }
    }
  } catch {
    // Fall through to seed
  }
  const seeded = createSeedData();
  writeLocalData(seeded);
  return seeded;
}

function writeLocalData(data) {
  localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(data));
}

export const localStore = {
  getAll(todayKey = getTodayKey()) {
    const data = readLocalData();
    const rangeStart = addDays(getWeekStartKey(todayKey), -52 * 7);
    const rangeEnd = addDays(todayKey, 45);
    const occurrences = [];

    for (const chore of data.series) {
      const dates = expandOccurrences(chore, rangeStart, rangeEnd);
      for (const dk of dates) {
        const occId = `${chore.id}__${dk}`;
        const completedAt = data.completions[occId] || null;
        const skippedAt = !completedAt ? data.skips[occId] || null : null;
        occurrences.push({
          id: occId,
          seriesId: chore.id,
          dateKey: dk,
          title: chore.title,
          points: Number(chore.points) || 10,
          category: chore.category || 'General',
          reminderTime: chore.reminderTime || '09:00',
          reminderEnabled: chore.reminderEnabled !== false,
          completed: Boolean(completedAt),
          completedAt,
          skipped: Boolean(skippedAt),
          skippedAt
        });
      }
    }

    const series = data.series.map((chore) => {
      if (chore.schedule?.type !== 'once') return chore;
      const onceOccId = `${chore.id}__${chore.startDate}`;
      const completedAt = data.completions[onceOccId] || null;
      const skippedAt = !completedAt ? data.skips[onceOccId] || null : null;
      return {
        ...chore,
        completed: Boolean(completedAt),
        skipped: Boolean(skippedAt)
      };
    });

    occurrences.sort((a, b) => (a.dateKey === b.dateKey ? a.title.localeCompare(b.title) : a.dateKey.localeCompare(b.dateKey)));
    return { series, occurrences };
  },

  getSeries() {
    const data = readLocalData();
    return data.series.filter((chore) => {
      if (chore.schedule?.type !== 'once') return true;
      const onceOccId = `${chore.id}__${chore.startDate}`;
      return !data.completions[onceOccId] && !data.skips[onceOccId];
    });
  },

  createChore(choreInput) {
    const data = readLocalData();
    const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const alignedStart = alignStartDate(choreInput.startDate || getTodayKey(), choreInput.schedule);
    const chore = {
      id,
      title: choreInput.title.trim(),
      points: Number(choreInput.points) || 10,
      category: choreInput.category || 'General',
      schedule: choreInput.schedule,
      startDate: alignedStart,
      reminderTime: choreInput.reminderTime || '09:00',
      reminderEnabled: choreInput.reminderEnabled !== false
    };
    data.series.push(chore);
    writeLocalData(data);
    return chore;
  },

  updateChore(choreInput) {
    const data = readLocalData();
    const idx = data.series.findIndex((c) => c.id === choreInput.id);
    if (idx === -1) return null;
    const alignedStart = alignStartDate(choreInput.startDate || data.series[idx].startDate, choreInput.schedule);
    const updated = {
      ...data.series[idx],
      title: choreInput.title.trim(),
      points: Number(choreInput.points) || 10,
      category: choreInput.category || 'General',
      schedule: choreInput.schedule,
      startDate: alignedStart,
      reminderTime: choreInput.reminderTime || '09:00',
      reminderEnabled: choreInput.reminderEnabled !== false
    };
    data.series[idx] = updated;
    writeLocalData(data);
    return updated;
  },

  deleteChore(seriesId) {
    const data = readLocalData();
    data.series = data.series.filter((c) => c.id !== seriesId);
    for (const key of Object.keys(data.completions)) {
      if (key.startsWith(`${seriesId}__`)) {
        delete data.completions[key];
      }
    }
    for (const key of Object.keys(data.skips)) {
      if (key.startsWith(`${seriesId}__`)) {
        delete data.skips[key];
      }
    }
    writeLocalData(data);
  },

  setOccurrenceCompleted(occId, completed) {
    const data = readLocalData();
    if (completed) {
      data.completions[occId] = new Date().toISOString();
      delete data.skips[occId];
    } else {
      delete data.completions[occId];
    }
    writeLocalData(data);
  },

  setOccurrenceSkipped(occId, skipped) {
    const data = readLocalData();
    if (skipped) {
      data.skips[occId] = new Date().toISOString();
      delete data.completions[occId];
    } else {
      delete data.skips[occId];
    }
    writeLocalData(data);
  },

  clearHistoryBefore(cutoffKey) {
    const data = readLocalData();
    let updatedSeriesCount = 0;
    let deletedOneTimeCount = 0;
    let removedMarksCount = 0;

    const keptSeries = [];
    const keptSeriesIds = new Set();

    for (const chore of data.series) {
      if (chore.schedule?.type === 'once' && (chore.startDate || '') < cutoffKey) {
        deletedOneTimeCount++;
        continue;
      }

      if ((chore.startDate || '') < cutoffKey) {
        const nextStart = getNextOccurrence(chore, cutoffKey) || alignStartDate(cutoffKey, chore.schedule);
        keptSeries.push({ ...chore, startDate: nextStart });
        keptSeriesIds.add(chore.id);
        updatedSeriesCount++;
      } else {
        keptSeries.push(chore);
        keptSeriesIds.add(chore.id);
      }
    }

    data.series = keptSeries;

    for (const key of Object.keys(data.completions)) {
      const sep = key.lastIndexOf('__');
      const seriesId = sep > 0 ? key.slice(0, sep) : '';
      const dk = sep > 0 ? key.slice(sep + 2) : '';
      if (!keptSeriesIds.has(seriesId) || (dk && dk < cutoffKey)) {
        delete data.completions[key];
        removedMarksCount++;
      }
    }

    for (const key of Object.keys(data.skips)) {
      const sep = key.lastIndexOf('__');
      const seriesId = sep > 0 ? key.slice(0, sep) : '';
      const dk = sep > 0 ? key.slice(sep + 2) : '';
      if (!keptSeriesIds.has(seriesId) || (dk && dk < cutoffKey)) {
        delete data.skips[key];
        removedMarksCount++;
      }
    }

    writeLocalData(data);
    return { updatedSeriesCount, deletedOneTimeCount, removedMarksCount };
  },

  importChores(chores, { mode = 'skip-duplicates' } = {}) {
    const data = readLocalData();
    let deleted = 0;

    if (mode === 'replace') {
      deleted = data.series.length;
      data.series = [];
      data.completions = {};
      data.skips = {};
    }

    const existingTitles = new Set(data.series.map((c) => c.title.trim().toLowerCase()));
    let added = 0;
    let skipped = 0;

    chores.forEach((choreInput, index) => {
      const normTitle = choreInput.title.trim().toLowerCase();
      if (mode === 'skip-duplicates' && existingTitles.has(normTitle)) {
        skipped++;
        return;
      }

      const id = `local-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`;
      const alignedStart = alignStartDate(choreInput.startDate || getTodayKey(), choreInput.schedule);
      data.series.push({
        id,
        title: choreInput.title.trim(),
        points: Number(choreInput.points) || 25,
        category: choreInput.category || 'General',
        schedule: choreInput.schedule,
        startDate: alignedStart,
        reminderTime: choreInput.reminderTime || '09:00',
        reminderEnabled: choreInput.reminderEnabled !== false
      });
      existingTitles.add(normTitle);
      added++;
    });

    writeLocalData(data);
    return { added, skipped, deleted };
  }
};
