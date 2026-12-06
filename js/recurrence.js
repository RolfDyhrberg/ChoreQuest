// Recurrence utilities compatible with RFC 5545 (Google Calendar RRULE)
// All dates use local YYYY-MM-DD strings to avoid UTC timezone drift.

export const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
export const DAY_NAMES = {
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
  SU: 'Sunday'
};
export const DAY_SHORT = {
  MO: 'Mon',
  TU: 'Tue',
  WE: 'Wed',
  TH: 'Thu',
  FR: 'Fri',
  SA: 'Sat',
  SU: 'Sun'
};
export const NTH_LABELS = {
  1: '1st',
  2: '2nd',
  3: '3rd',
  4: '4th',
  [-1]: 'last'
};

export function toDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDateKey(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function getTodayKey() {
  return toDateKey(new Date());
}

export function addDays(dateKey, days) {
  const d = parseDateKey(dateKey);
  d.setDate(d.getDate() + days);
  return toDateKey(d);
}

export function diffDays(aKey, bKey) {
  const a = parseDateKey(aKey);
  const b = parseDateKey(bKey);
  const msPerDay = 24 * 60 * 60 * 1000;
  return Math.round((b.getTime() - a.getTime()) / msPerDay);
}

// Monday-based start of week
export function getWeekStartKey(dateKey) {
  const d = parseDateKey(dateKey);
  const day = d.getDay(); // 0=Sun..6=Sat
  const offset = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + offset);
  return toDateKey(d);
}

export function getDayCode(dateKey) {
  return DAY_CODES[parseDateKey(dateKey).getDay()];
}

export function formatShortDate(dateKey) {
  const d = parseDateKey(dateKey);
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  });
}

export function formatRelativeDate(dateKey, todayKey = getTodayKey()) {
  const diff = diffDays(todayKey, dateKey);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (diff < -1) return `${Math.abs(diff)} days overdue`;
  if (diff <= 6) {
    return parseDateKey(dateKey).toLocaleDateString(undefined, { weekday: 'long' });
  }
  return formatShortDate(dateKey);
}

export function buildRrule(schedule) {
  if (schedule.type === 'once') {
    return '';
  }

  const interval = Math.max(1, parseInt(schedule.interval, 10) || 1);
  const intervalPart = interval > 1 ? `;INTERVAL=${interval}` : '';

  switch (schedule.type) {
    case 'daily':
      return `RRULE:FREQ=DAILY${intervalPart}`;
    case 'weekly': {
      const day = schedule.byDay || 'MO';
      return `RRULE:FREQ=WEEKLY${intervalPart};BYDAY=${day}`;
    }
    case 'monthly_nth': {
      const nth = Number(schedule.nth) || 1;
      const day = schedule.byDay || 'MO';
      return `RRULE:FREQ=MONTHLY${intervalPart};BYDAY=${nth}${day}`;
    }
    case 'monthly_day': {
      const monthDay = Math.min(31, Math.max(1, parseInt(schedule.monthDay, 10) || 1));
      return `RRULE:FREQ=MONTHLY${intervalPart};BYMONTHDAY=${monthDay}`;
    }
    default:
      return schedule.customRrule || 'RRULE:FREQ=WEEKLY';
  }
}

export function parseRrule(rrule, fallbackDateKey = getTodayKey()) {
  const fallbackDay = getDayCode(fallbackDateKey);
  const fallbackMonthDay = parseDateKey(fallbackDateKey).getDate();

  if (!rrule || typeof rrule !== 'string' || !rrule.trim()) {
    return { type: 'once', interval: 1, byDay: fallbackDay, nth: 1, monthDay: fallbackMonthDay };
  }

  const clean = rrule.replace(/^RRULE:/i, '').trim();
  if (!clean || clean.toUpperCase() === 'ONCE' || clean.toUpperCase() === 'NONE') {
    return { type: 'once', interval: 1, byDay: fallbackDay, nth: 1, monthDay: fallbackMonthDay };
  }

  const parts = {};
  for (const token of clean.split(';')) {
    const [k, v] = token.split('=');
    if (k && v) parts[k.toUpperCase()] = v.toUpperCase();
  }

  const freq = parts.FREQ || 'WEEKLY';
  const interval = Math.max(1, parseInt(parts.INTERVAL || '1', 10) || 1);

  if (freq === 'DAILY') {
    return { type: 'daily', interval, byDay: fallbackDay, nth: 1, monthDay: fallbackMonthDay };
  }

  if (freq === 'WEEKLY') {
    const firstDay = (parts.BYDAY || fallbackDay).split(',')[0].slice(-2);
    const byDay = DAY_NAMES[firstDay] ? firstDay : fallbackDay;
    return { type: 'weekly', interval, byDay, nth: 1, monthDay: fallbackMonthDay };
  }

  if (freq === 'MONTHLY') {
    if (parts.BYDAY) {
      const match = parts.BYDAY.split(',')[0].match(/^(-?\d+)([A-Z]{2})$/);
      if (match && DAY_NAMES[match[2]]) {
        const nth = parseInt(match[1], 10);
        return {
          type: 'monthly_nth',
          interval,
          byDay: match[2],
          nth: [-1, 1, 2, 3, 4].includes(nth) ? nth : 1,
          monthDay: fallbackMonthDay
        };
      }
    }
    const md = parseInt(parts.BYMONTHDAY || String(fallbackMonthDay), 10) || fallbackMonthDay;
    return {
      type: 'monthly_day',
      interval,
      byDay: fallbackDay,
      nth: 1,
      monthDay: Math.min(31, Math.max(1, md))
    };
  }

  return {
    type: 'weekly',
    interval: 1,
    byDay: fallbackDay,
    nth: 1,
    monthDay: fallbackMonthDay,
    customRrule: rrule
  };
}

export function describeSchedule(schedule) {
  const interval = Math.max(1, parseInt(schedule.interval, 10) || 1);
  const dayName = DAY_NAMES[schedule.byDay] || 'Monday';

  switch (schedule.type) {
    case 'once':
      return 'One-time';
    case 'daily':
      return interval === 1 ? 'Every day' : `Every ${interval} days`;
    case 'weekly':
      if (interval === 1) return `Every ${dayName}`;
      return `Every ${interval} weeks on ${dayName}`;
    case 'monthly_nth': {
      const nthLabel = NTH_LABELS[Number(schedule.nth)] || '1st';
      if (interval === 1) return `Every ${nthLabel} ${dayName} of the month`;
      return `Every ${interval} months on the ${nthLabel} ${dayName}`;
    }
    case 'monthly_day': {
      const ord = ordinal(schedule.monthDay || 1);
      if (interval === 1) return `Monthly on the ${ord}`;
      return `Every ${interval} months on the ${ord}`;
    }
    default:
      return 'Recurring';
  }
}

function ordinal(n) {
  const num = Number(n);
  const mod100 = num % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
  switch (num % 10) {
    case 1: return `${num}st`;
    case 2: return `${num}nd`;
    case 3: return `${num}rd`;
    default: return `${num}th`;
  }
}

// Compute the nth weekday (1..4 or -1 for last) in a given year/month (0-indexed month)
function getNthWeekdayInMonth(year, month, dayCode, nth) {
  const targetDow = DAY_CODES.indexOf(dayCode);
  if (targetDow === -1) return null;

  if (nth === -1) {
    const lastDay = new Date(year, month + 1, 0);
    const diff = (lastDay.getDay() - targetDow + 7) % 7;
    return new Date(year, month, lastDay.getDate() - diff);
  }

  const firstDay = new Date(year, month, 1);
  const offset = (targetDow - firstDay.getDay() + 7) % 7;
  const dayOfMonth = 1 + offset + (nth - 1) * 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  if (dayOfMonth > daysInMonth) return null;
  return new Date(year, month, dayOfMonth);
}

// Align startDateKey to the first valid occurrence on or after startDateKey
export function alignStartDate(startDateKey, schedule) {
  const start = parseDateKey(startDateKey);

  if (schedule.type === 'once' || schedule.type === 'daily') {
    return startDateKey;
  }

  if (schedule.type === 'weekly') {
    const targetDow = DAY_CODES.indexOf(schedule.byDay || 'MO');
    const diff = (targetDow - start.getDay() + 7) % 7;
    return addDays(startDateKey, diff);
  }

  if (schedule.type === 'monthly_nth') {
    let year = start.getFullYear();
    let month = start.getMonth();
    for (let i = 0; i < 24; i++) {
      const candidate = getNthWeekdayInMonth(year, month, schedule.byDay || 'MO', Number(schedule.nth) || 1);
      if (candidate && toDateKey(candidate) >= startDateKey) {
        return toDateKey(candidate);
      }
      month++;
      if (month > 11) {
        month = 0;
        year++;
      }
    }
    return startDateKey;
  }

  if (schedule.type === 'monthly_day') {
    const targetDay = Math.min(31, Math.max(1, parseInt(schedule.monthDay, 10) || 1));
    let year = start.getFullYear();
    let month = start.getMonth();
    for (let i = 0; i < 24; i++) {
      const daysInMonth = new Date(year, month + 1, 0).getDate();
      const clampedDay = Math.min(targetDay, daysInMonth);
      const candidateKey = toDateKey(new Date(year, month, clampedDay));
      if (candidateKey >= startDateKey) {
        return candidateKey;
      }
      month++;
      if (month > 11) {
        month = 0;
        year++;
      }
    }
  }

  return startDateKey;
}

// Expand a chore's schedule into date keys within [rangeStartKey, rangeEndKey]
export function expandOccurrences(chore, rangeStartKey, rangeEndKey) {
  const schedule = chore.schedule;
  const interval = Math.max(1, parseInt(schedule.interval, 10) || 1);
  const anchorKey = alignStartDate(chore.startDate || rangeStartKey, schedule);
  const results = [];

  if (anchorKey > rangeEndKey) {
    return results;
  }

  if (schedule.type === 'once') {
    if (anchorKey >= rangeStartKey && anchorKey <= rangeEndKey) {
      results.push(anchorKey);
    }
    return results;
  }

  if (schedule.type === 'daily') {
    let cur = anchorKey;
    if (cur < rangeStartKey) {
      const delta = diffDays(cur, rangeStartKey);
      const steps = Math.ceil(delta / interval);
      cur = addDays(cur, steps * interval);
    }
    while (cur <= rangeEndKey) {
      results.push(cur);
      cur = addDays(cur, interval);
    }
    return results;
  }

  if (schedule.type === 'weekly') {
    const stepDays = interval * 7;
    let cur = anchorKey;
    if (cur < rangeStartKey) {
      const delta = diffDays(cur, rangeStartKey);
      const steps = Math.ceil(delta / stepDays);
      cur = addDays(cur, steps * stepDays);
    }
    while (cur <= rangeEndKey) {
      results.push(cur);
      cur = addDays(cur, stepDays);
    }
    return results;
  }

  if (schedule.type === 'monthly_nth' || schedule.type === 'monthly_day') {
    const anchorDate = parseDateKey(anchorKey);
    const endDate = parseDateKey(rangeEndKey);
    let year = anchorDate.getFullYear();
    let month = anchorDate.getMonth();
    const maxLoops = 240;

    for (let i = 0; i < maxLoops; i++) {
      let candidate = null;
      if (schedule.type === 'monthly_nth') {
        candidate = getNthWeekdayInMonth(year, month, schedule.byDay || 'MO', Number(schedule.nth) || 1);
      } else {
        const targetDay = Math.min(31, Math.max(1, parseInt(schedule.monthDay, 10) || 1));
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        candidate = new Date(year, month, Math.min(targetDay, daysInMonth));
      }

      if (candidate) {
        const key = toDateKey(candidate);
        if (key > rangeEndKey) break;
        if (key >= rangeStartKey && key >= anchorKey) {
          results.push(key);
        }
      }

      month += interval;
      while (month > 11) {
        month -= 12;
        year++;
      }
      if (new Date(year, month, 1) > endDate) break;
    }
    return results;
  }

  return results;
}

export function getNextOccurrence(chore, fromDateKey = getTodayKey()) {
  const endKey = addDays(fromDateKey, 400);
  const dates = expandOccurrences(chore, fromDateKey, endKey);
  return dates[0] || null;
}

// Generate an RFC 5545 .ics calendar file for manual import into Google/Apple Calendar
export function generateIcs(
  chores,
  { dailyReminderEnabled = true, dailyReminderTime = '09:00', todayKey = getTodayKey() } = {}
) {
  const nowStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Chore Quest//PWA//EN',
    'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:Chore Quest'
  ];

  for (const chore of chores) {
    const startKey = alignStartDate(chore.startDate || todayKey, chore.schedule);
    const endKey = addDays(startKey, 1);
    const rrule = buildRrule(chore.schedule);
    const uid = `${chore.id}@chorequest.local`;

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${nowStamp}`);
    lines.push(`DTSTART;VALUE=DATE:${startKey.replace(/-/g, '')}`);
    lines.push(`DTEND;VALUE=DATE:${endKey.replace(/-/g, '')}`);
    if (rrule) {
      lines.push(rrule);
    }
    lines.push(`SUMMARY:${escapeIcsText(chore.title)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(`${chore.points} pts · ${describeSchedule(chore.schedule)}`)}`);
    lines.push('TRANSP:TRANSPARENT');
    lines.push('END:VEVENT');
  }

  if (dailyReminderEnabled) {
    const horizonEnd = addDays(todayKey, 14);
    const byDate = new Map();
    for (const chore of chores) {
      const dates = expandOccurrences(chore, todayKey, horizonEnd);
      for (const dk of dates) {
        if (!byDate.has(dk)) byDate.set(dk, []);
        byDate.get(dk).push(chore);
      }
    }

    const [hh, mm] = (dailyReminderTime || '09:00').split(':').map((n) => n.padStart(2, '0'));
    const endDate = new Date(2000, 0, 1, Number(hh), Number(mm) + 15);
    const eh = String(endDate.getHours()).padStart(2, '0');
    const em = String(endDate.getMinutes()).padStart(2, '0');

    for (const [dk, items] of [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const sorted = [...items].sort((a, b) => a.title.localeCompare(b.title));
      const titles = sorted.map((c) => c.title);
      const summary =
        titles.length === 1 ? `Chore: ${titles[0]}` : `Chores (${titles.length}): ${titles.join(', ')}`;
      const desc = `Tasks to complete:\n${sorted.map((c) => `• ${c.title} (${c.points} pts)`).join('\n')}\n\nManaged by Chore Quest`;
      const compactDate = dk.replace(/-/g, '');

      lines.push('BEGIN:VEVENT');
      lines.push(`UID:digest-${dk}@chorequest.local`);
      lines.push(`DTSTAMP:${nowStamp}`);
      lines.push(`DTSTART:${compactDate}T${hh}${mm}00`);
      lines.push(`DTEND:${compactDate}T${eh}${em}00`);
      lines.push(`SUMMARY:${escapeIcsText(summary)}`);
      lines.push(`DESCRIPTION:${escapeIcsText(desc)}`);
      lines.push('TRANSP:TRANSPARENT');
      lines.push('BEGIN:VALARM');
      lines.push('TRIGGER:PT0M');
      lines.push('ACTION:DISPLAY');
      lines.push(`DESCRIPTION:${escapeIcsText(summary)}`);
      lines.push('END:VALARM');
      lines.push('END:VEVENT');
    }
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

function escapeIcsText(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}
