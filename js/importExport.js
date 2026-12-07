import { alignStartDate, buildRrule, getTodayKey, parseRrule } from './recurrence.js';

const VALID_CATEGORIES = new Set([
  'General',
  'Bathroom',
  'Kitchen',
  'Living',
  'Bedroom',
  'Laundry',
  'Outdoor'
]);

const VALID_SCHEDULE_TYPES = new Set(['once', 'daily', 'weekly', 'monthly_nth', 'monthly_day']);
const VALID_DAYS = new Set(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']);

/**
 * Exports all chore series as clean, human-editable JSON.
 */
export function exportChoresToJson(series) {
  const payload = {
    app: 'Chore Quest',
    version: 1,
    exportedAt: new Date().toISOString(),
    chores: series.map((c) => {
      const rrule = buildRrule(c.schedule);
      return {
        title: c.title,
        category: c.category || 'General',
        points: Number(c.points) || 25,
        schedule: {
          type: c.schedule.type,
          ...(c.schedule.type !== 'once'
            ? { interval: Math.max(1, Number(c.schedule.interval) || 1) }
            : {}),
          ...(c.schedule.type === 'weekly' || c.schedule.type === 'monthly_nth'
            ? { byDay: c.schedule.byDay || 'MO' }
            : {}),
          ...(c.schedule.type === 'monthly_nth' ? { nth: Number(c.schedule.nth) || 1 } : {}),
          ...(c.schedule.type === 'monthly_day' ? { monthDay: Number(c.schedule.monthDay) || 1 } : {})
        },
        ...(rrule ? { rrule } : { rrule: 'ONCE' }),
        startDate: c.startDate || getTodayKey(),
        reminderTime: c.reminderTime || '09:00',
        reminderEnabled: c.reminderEnabled !== false
      };
    })
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * Exports all chore series as RFC 4180 CSV (easy to bulk-edit in Excel / Google Sheets).
 */
export function exportChoresToCsv(series) {
  const headers = ['title', 'category', 'points', 'rrule', 'startDate', 'reminderTime', 'reminderEnabled'];

  const rows = [headers.join(',')];
  for (const c of series) {
    const cols = [
      c.title,
      c.category || 'General',
      String(Number(c.points) || 25),
      buildRrule(c.schedule) || 'ONCE',
      c.startDate || getTodayKey(),
      c.reminderTime || '09:00',
      String(c.reminderEnabled !== false)
    ];
    rows.push(cols.map(escapeCsvCell).join(','));
  }

  return rows.join('\r\n');
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Parses either JSON or CSV text into normalized chore definitions.
 * Returns { chores: NormalizedChore[], errors: string[] }.
 */
export function parseImportedChores(rawText, filename = '') {
  const text = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!text) {
    return { chores: [], errors: ['The import input is empty.'] };
  }

  const lowerName = filename.toLowerCase();
  const looksLikeJson = lowerName.endsWith('.json') || text.startsWith('{') || text.startsWith('[');

  if (looksLikeJson) {
    return parseJsonChores(text);
  }
  return parseCsvChores(text);
}

function parseJsonChores(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { chores: [], errors: [`Invalid JSON: ${err.message}`] };
  }

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.chores)
      ? parsed.chores
      : Array.isArray(parsed?.series)
        ? parsed.series
        : null;

  if (!list) {
    return {
      chores: [],
      errors: ['JSON must be an array of chores or an object with a "chores" array.']
    };
  }

  return normalizeChoreList(list);
}

function parseCsvChores(text) {
  const matrix = parseCsvMatrix(text);
  if (matrix.length < 2) {
    return {
      chores: [],
      errors: ['CSV must include a header row and at least one chore row.']
    };
  }

  const headerMap = matrix[0].map((h) => h.trim().toLowerCase());
  const titleIdx = headerMap.indexOf('title');
  if (titleIdx === -1) {
    return {
      chores: [],
      errors: ['CSV header must contain a "title" column.']
    };
  }

  const rawItems = [];
  for (let i = 1; i < matrix.length; i++) {
    const row = matrix[i];
    if (row.every((cell) => !cell.trim())) continue;

    const getCol = (name) => {
      const idx = headerMap.indexOf(name);
      return idx >= 0 && idx < row.length ? row[idx].trim() : '';
    };

    rawItems.push({
      title: getCol('title'),
      category: getCol('category'),
      points: getCol('points'),
      rrule: getCol('rrule'),
      startDate: getCol('startdate'),
      reminderTime: getCol('remindertime'),
      reminderEnabled: getCol('reminderenabled')
    });
  }

  return normalizeChoreList(rawItems);
}

// RFC 4180 CSV parser supporting quoted fields, escaped quotes, and CRLF/LF
function parseCsvMatrix(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell);
  rows.push(row);
  return rows;
}

function normalizeChoreList(rawItems) {
  const todayKey = getTodayKey();
  const chores = [];
  const errors = [];

  rawItems.forEach((raw, index) => {
    const rowLabel = `Item #${index + 1}`;
    if (!raw || typeof raw !== 'object') {
      errors.push(`${rowLabel}: expected an object.`);
      return;
    }

    const title = String(raw.title || raw.name || '').trim();
    if (!title) {
      errors.push(`${rowLabel}: missing "title".`);
      return;
    }

    const rawStart = String(raw.startDate || '').trim();
    const startDate = /^\d{4}-\d{2}-\d{2}$/.test(rawStart) ? rawStart : todayKey;

    let schedule = null;
    if (raw.schedule && typeof raw.schedule === 'object' && VALID_SCHEDULE_TYPES.has(raw.schedule.type)) {
      const s = raw.schedule;
      const byDay = VALID_DAYS.has(String(s.byDay || '').toUpperCase())
        ? String(s.byDay).toUpperCase()
        : 'MO';
      const nthNum = Number(s.nth);
      schedule = {
        type: s.type,
        interval: Math.max(1, parseInt(s.interval, 10) || 1),
        byDay,
        nth: [-1, 1, 2, 3, 4].includes(nthNum) ? nthNum : 1,
        monthDay: Math.min(31, Math.max(1, parseInt(s.monthDay, 10) || 1))
      };
    } else if (raw.rrule) {
      schedule = parseRrule(String(raw.rrule), startDate);
    } else {
      schedule = parseRrule('RRULE:FREQ=WEEKLY', startDate);
    }

    const pointsNum = parseInt(raw.points, 10);
    const points = Number.isFinite(pointsNum) && pointsNum > 0 ? Math.min(500, pointsNum) : 25;

    const rawCat = String(raw.category || 'General').trim();
    const category = rawCat ? rawCat.slice(0, 40) : 'General';

    const rawTime = String(raw.reminderTime || '09:00').trim();
    const reminderTime = /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : '09:00';

    let reminderEnabled = true;
    if (typeof raw.reminderEnabled === 'boolean') {
      reminderEnabled = raw.reminderEnabled;
    } else if (typeof raw.reminderEnabled === 'string' && raw.reminderEnabled !== '') {
      reminderEnabled = raw.reminderEnabled.toLowerCase() !== 'false' && raw.reminderEnabled !== '0';
    }

    chores.push({
      title: title.slice(0, 80),
      category,
      points,
      schedule,
      startDate: alignStartDate(startDate, schedule),
      reminderTime,
      reminderEnabled
    });
  });

  return { chores, errors };
}

export function createSampleTemplateJson() {
  const today = getTodayKey();
  return JSON.stringify(
    {
      app: 'Chore Quest',
      version: 1,
      chores: [
        {
          title: 'Clean bathroom mirrors',
          category: 'Bathroom',
          points: 25,
          rrule: 'RRULE:FREQ=MONTHLY;BYDAY=3MO',
          startDate: today,
          reminderTime: '09:00',
          reminderEnabled: true
        },
        {
          title: 'Take out trash & recycling',
          category: 'Kitchen',
          points: 10,
          rrule: 'RRULE:FREQ=WEEKLY;BYDAY=TH',
          startDate: today,
          reminderTime: '18:00',
          reminderEnabled: true
        },
        {
          title: 'Descale coffee maker',
          category: 'Kitchen',
          points: 50,
          rrule: 'RRULE:FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=1',
          startDate: today,
          reminderTime: '10:00',
          reminderEnabled: true
        }
      ]
    },
    null,
    2
  );
}
