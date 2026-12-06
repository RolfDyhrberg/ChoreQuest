import { addDays, diffDays, getTodayKey, getWeekStartKey, parseDateKey, toDateKey } from './recurrence.js';

const WEEKDAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

function getActionDateKey(timestamp, fallbackDateKey) {
  if (timestamp) {
    const d = new Date(timestamp);
    if (!Number.isNaN(d.getTime())) {
      return toDateKey(d);
    }
  }
  return fallbackDateKey;
}

function getCompletedDateKey(occ) {
  return getActionDateKey(occ.completedAt, occ.dateKey);
}

/**
 * Computes the compounding overdue penalty for a single occurrence:
 * - Rate: Math.ceil(originalPoints / 3) per overdue day.
 * - Does not go away when completed or skipped.
 * - Stops compounding on completion, skip, or when superseded by the next occurrence.
 */
export function computeOccurrencePenalty(
  occ,
  { nextDateKey = null, todayKey = getTodayKey(), weekStartKey = null, weekEndKey = null } = {}
) {
  const pts = Number(occ.points) || 10;
  const dailyRate = Math.ceil(pts / 3);

  if (occ.dateKey >= todayKey) {
    return { overdueDays: 0, dailyRate, totalPenalty: 0, weekOverdueDays: 0, weekPenalty: 0 };
  }

  let stopKey;
  if (occ.completed) {
    stopKey = getActionDateKey(occ.completedAt, occ.dateKey);
  } else if (occ.skipped) {
    stopKey = getActionDateKey(occ.skippedAt, occ.dateKey);
  } else {
    stopKey = nextDateKey && nextDateKey < todayKey ? nextDateKey : todayKey;
  }

  if (stopKey > todayKey) stopKey = todayKey;

  const overdueDays = Math.max(0, diffDays(occ.dateKey, stopKey));
  const totalPenalty = overdueDays * dailyRate;

  let weekOverdueDays = 0;
  if (overdueDays > 0 && weekStartKey && weekEndKey) {
    const firstOverdueDay = addDays(occ.dateKey, 1);
    const overlapStart = firstOverdueDay > weekStartKey ? firstOverdueDay : weekStartKey;
    const overlapEnd = stopKey < weekEndKey ? stopKey : weekEndKey;
    if (overlapStart <= overlapEnd) {
      weekOverdueDays = diffDays(overlapStart, overlapEnd) + 1;
    }
  }

  return {
    overdueDays,
    dailyRate,
    totalPenalty,
    weekOverdueDays,
    weekPenalty: weekOverdueDays * dailyRate
  };
}

/**
 * Formats how long ago a chore was last completed relative to todayKey.
 */
export function formatLastCompleted(lastDateKey, todayKey = getTodayKey()) {
  if (!lastDateKey) return 'Never completed';
  const days = diffDays(lastDateKey, todayKey);
  if (days <= 0) return 'Last done today';
  if (days === 1) return 'Last done yesterday';
  if (days < 60) return `Last done ${days} days ago`;
  const months = Math.floor(days / 30);
  return `Last done ${months} ${months === 1 ? 'month' : 'months'} ago`;
}

/**
 * Returns at most one active overdue occurrence per chore:
 * - Only considers the most recent past occurrence (within 30 days) per chore.
 * - Skips chores that already have an occurrence due today (today supersedes past misses).
 * - If the most recent past occurrence is completed or skipped, older misses do not resurface.
 */
export function getActiveOverdueOccurrences(occurrences, todayKey = getTodayKey()) {
  const recentCutoff = addDays(todayKey, -30);
  const dueTodaySeries = new Set();
  const latestPastBySeries = new Map();

  for (const occ of occurrences) {
    if (occ.dateKey === todayKey) {
      dueTodaySeries.add(occ.seriesId);
      continue;
    }
    if (occ.dateKey < todayKey && occ.dateKey >= recentCutoff) {
      const prev = latestPastBySeries.get(occ.seriesId);
      if (!prev || occ.dateKey > prev.dateKey) {
        latestPastBySeries.set(occ.seriesId, occ);
      }
    }
  }

  const overdue = [];
  for (const [seriesId, latest] of latestPastBySeries.entries()) {
    if (dueTodaySeries.has(seriesId)) continue;
    if (!latest.completed && !latest.skipped) {
      overdue.push(latest);
    }
  }

  overdue.sort((a, b) =>
    a.dateKey === b.dateKey ? a.title.localeCompare(b.title) : a.dateKey.localeCompare(b.dateKey)
  );
  return overdue;
}

/**
 * Walks every calendar day from the earliest scheduled date up to todayKey.
 * - Completed scheduled day: increments streak.
 * - Day with no tasks: keeps an active streak going (+1 day) so rest days never count against you.
 * - Incomplete/skipped past scheduled day: resets streak to 0.
 * - Today with pending tasks: preserves yesterday's streak without breaking it yet.
 */
function computeDailyStreaks(byDate, todayKey) {
  const scheduledDatesAsc = Array.from(byDate.keys())
    .filter((dk) => dk <= todayKey)
    .sort((a, b) => a.localeCompare(b));

  const streakByDate = new Map();
  if (scheduledDatesAsc.length === 0) {
    return { streakByDate, currentStreak: 0, bestStreak: 0, firstActivityKey: null };
  }

  const firstActivityKey = scheduledDatesAsc[0];
  let running = 0;
  let bestStreak = 0;

  for (let dk = firstActivityKey; dk <= todayKey; dk = addDays(dk, 1)) {
    const items = byDate.get(dk);
    if (items && items.length > 0) {
      const allDone = items.every((x) => x.completed);
      if (allDone) {
        running++;
        if (running > bestStreak) bestStreak = running;
        streakByDate.set(dk, running);
      } else if (dk === todayKey) {
        streakByDate.set(dk, running);
      } else {
        running = 0;
        streakByDate.set(dk, 0);
      }
    } else if (running > 0) {
      running++;
      if (running > bestStreak) bestStreak = running;
      streakByDate.set(dk, running);
    } else {
      streakByDate.set(dk, 0);
    }
  }

  return {
    streakByDate,
    currentStreak: running,
    bestStreak: Math.max(bestStreak, running),
    firstActivityKey
  };
}

/**
 * Computes minimalist gamification metrics from all occurrences:
 * - Weekly completion ring %
 * - Weekly score & goal progress
 * - Consecutive-day streak (days with no chores keep the streak going; skipped chores do not count)
 * - Per-chore streak (consecutive completed occurrences per chore; skipped chores do not count)
 * - Last completed date per chore
 * - 7-day Mon-Sun status strip
 */
export function computeStats(occurrences, todayKey = getTodayKey(), weeklyGoal = 150) {
  const weekStartKey = getWeekStartKey(todayKey);
  const weekEndKey = addDays(weekStartKey, 6);

  let todayTotal = 0;
  let todayDone = 0;
  let todaySkipped = 0;
  let todayPending = 0;
  const overdueCount = getActiveOverdueOccurrences(occurrences, todayKey).length;
  let weekScheduledTotal = 0;
  let weekScheduledDone = 0;
  let weekExtraDone = 0;
  let weeklyEarned = 0;

  // Group occurrences by date and by seriesId, and track last completed date per series
  const byDate = new Map();
  const bySeries = new Map();
  const lastCompleted = new Map();

  for (const occ of occurrences) {
    if (!byDate.has(occ.dateKey)) byDate.set(occ.dateKey, []);
    byDate.get(occ.dateKey).push(occ);

    if (!bySeries.has(occ.seriesId)) bySeries.set(occ.seriesId, []);
    bySeries.get(occ.seriesId).push(occ);

    const pts = Number(occ.points) || 10;

    if (occ.completed) {
      const doneDateKey = getCompletedDateKey(occ);
      const prevLast = lastCompleted.get(occ.seriesId);
      if (!prevLast || doneDateKey > prevLast) {
        lastCompleted.set(occ.seriesId, doneDateKey);
      }
    }

    if (occ.dateKey === todayKey) {
      todayTotal++;
      if (occ.completed) todayDone++;
      else if (occ.skipped) todaySkipped++;
      else todayPending++;
    }

    const inThisWeek = occ.dateKey >= weekStartKey && occ.dateKey <= weekEndKey;
    if (inThisWeek) {
      weekScheduledTotal++;
      if (occ.completed) {
        weekScheduledDone++;
        weeklyEarned += pts;
      }
    } else if (occ.completed && occ.completedAt) {
      // Completed this week (e.g., cleared an overdue chore or finished one early)
      const completedDateKey = getCompletedDateKey(occ);
      if (completedDateKey >= weekStartKey && completedDateKey <= weekEndKey) {
        weeklyEarned += pts;
        weekExtraDone++;
      }
    }
  }

  // Compute compounding overdue penalties per occurrence (1/3 of original score rounded up per overdue day)
  const occurrencePenalties = new Map();
  let weeklyPenalty = 0;
  for (const list of bySeries.values()) {
    const asc = [...list].sort((a, b) => a.dateKey.localeCompare(b.dateKey));
    for (let i = 0; i < asc.length; i++) {
      const occ = asc[i];
      const nextDateKey = i + 1 < asc.length ? asc[i + 1].dateKey : null;
      const info = computeOccurrencePenalty(occ, {
        nextDateKey,
        todayKey,
        weekStartKey,
        weekEndKey
      });
      if (info.totalPenalty > 0) {
        occurrencePenalties.set(occ.id, info);
      }
      weeklyPenalty += info.weekPenalty;
    }
  }

  const weeklyScore = weeklyEarned - weeklyPenalty;

  // Ring percentage: reflects this week's scheduled chores (capped at 100%)
  const weekPercent =
    weekScheduledTotal > 0
      ? Math.min(100, Math.round((weekScheduledDone / weekScheduledTotal) * 100))
      : weekExtraDone > 0
        ? 100
        : 0;

  const safeGoal = Math.max(10, Number(weeklyGoal) || 150);
  const weeklyGoalPercent = Math.max(0, Math.min(100, Math.round((weeklyScore / safeGoal) * 100)));

  const { streakByDate, currentStreak, bestStreak } = computeDailyStreaks(byDate, todayKey);

  // Build 7-day Mon..Sun strip
  const weekDays = [];
  for (let i = 0; i < 7; i++) {
    const dk = addDays(weekStartKey, i);
    const items = byDate.get(dk) || [];
    const total = items.length;
    const done = items.filter((x) => x.completed).length;
    const isFuture = dk > todayKey;

    let status = isFuture ? 'empty' : 'rest';
    if (total > 0) {
      if (done === total) status = 'complete';
      else if (isFuture) status = done > 0 ? 'partial' : 'upcoming';
      else if (dk === todayKey) status = done > 0 ? 'partial' : 'today';
      else status = done > 0 ? 'partial' : 'missed';
    }

    weekDays.push({
      dateKey: dk,
      label: WEEKDAY_LETTERS[i],
      dayNum: parseDateKey(dk).getDate(),
      isToday: dk === todayKey,
      isFuture,
      dayStreak: !isFuture ? (streakByDate.get(dk) ?? 0) : null,
      total,
      done,
      status
    });
  }

  // Per-chore streaks: consecutive completed occurrences for each chore up to today (plus today/future if done)
  const choreStreaks = new Map();
  for (const [seriesId, list] of bySeries.entries()) {
    const sorted = [...list].sort((a, b) => (a.dateKey < b.dateKey ? 1 : -1));
    let streak = 0;
    for (const item of sorted) {
      if (item.dateKey > todayKey) {
        if (item.completed) streak++;
        continue;
      }
      if (item.dateKey === todayKey) {
        if (item.completed) streak++;
        else if (item.skipped) break;
        continue;
      }
      if (item.completed) {
        streak++;
      } else {
        break;
      }
    }
    choreStreaks.set(seriesId, streak);
  }

  return {
    todayTotal,
    todayDone,
    todaySkipped,
    todayPending,
    overdueCount,
    weekScheduledTotal,
    weekScheduledDone,
    weekExtraDone,
    weekPercent,
    weeklyEarned,
    weeklyPenalty,
    weeklyScore,
    weeklyGoal: safeGoal,
    weeklyGoalPercent,
    currentStreak,
    bestStreak,
    weekDays,
    choreStreaks,
    lastCompleted,
    occurrencePenalties
  };
}

function getIsoWeekNumber(dateKey) {
  const d = parseDateKey(dateKey);
  const utc = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  return Math.ceil(((utc - yearStart) / 86400000 + 1) / 7);
}

/**
 * Computes a week-by-week 52-week lookback (Monday–Sunday weeks) of scores, penalties,
 * completion percentages, streaks, and per-day hover metadata.
 * Returns { weeks (oldest -> newest), summary }.
 */
export function computeWeeklyHistory(
  occurrences,
  todayKey = getTodayKey(),
  weeklyGoal = 150,
  weekCount = 52
) {
  const safeGoal = Math.max(10, Number(weeklyGoal) || 150);
  const currentWeekStart = getWeekStartKey(todayKey);
  const currentWeekEnd = addDays(currentWeekStart, 6);
  const oldestWeekStart = addDays(currentWeekStart, -(weekCount - 1) * 7);

  // Initialize week buckets (oldest -> newest)
  const weeks = [];
  const weekByStart = new Map();
  for (let i = 0; i < weekCount; i++) {
    const weekStartKey = addDays(oldestWeekStart, i * 7);
    const weekEndKey = addDays(weekStartKey, 6);
    const bucket = {
      weekStartKey,
      weekEndKey,
      isoWeek: getIsoWeekNumber(weekStartKey),
      isCurrentWeek: weekStartKey === currentWeekStart,
      scheduledTotal: 0,
      scheduledDone: 0,
      scheduledSkipped: 0,
      earned: 0,
      penalty: 0,
      score: 0,
      percent: 0,
      goalPercent: 0,
      goalMet: false,
      hasActivity: false,
      peakStreak: 0,
      endStreak: 0,
      streakBroken: false,
      days: []
    };
    weeks.push(bucket);
    weekByStart.set(weekStartKey, bucket);
  }

  // Group occurrences by date and by seriesId
  const byDate = new Map();
  const bySeries = new Map();
  const penaltyByOccId = new Map();

  for (const occ of occurrences) {
    if (!byDate.has(occ.dateKey)) byDate.set(occ.dateKey, []);
    byDate.get(occ.dateKey).push(occ);

    if (!bySeries.has(occ.seriesId)) bySeries.set(occ.seriesId, []);
    bySeries.get(occ.seriesId).push(occ);

    const pts = Number(occ.points) || 10;
    const schedWeek = weekByStart.get(getWeekStartKey(occ.dateKey));
    if (schedWeek) {
      schedWeek.scheduledTotal++;
      if (occ.completed) schedWeek.scheduledDone++;
      else if (occ.skipped) schedWeek.scheduledSkipped++;
    }

    if (occ.completed) {
      const creditDateKey = occ.completedAt ? getCompletedDateKey(occ) : occ.dateKey;
      const creditWeek = weekByStart.get(getWeekStartKey(creditDateKey));
      if (creditWeek) {
        creditWeek.earned += pts;
      }
    }
  }

  // Attribute compounding overdue penalties to each week they occurred in
  for (const list of bySeries.values()) {
    const asc = [...list].sort((a, b) => a.dateKey.localeCompare(b.dateKey));
    for (let i = 0; i < asc.length; i++) {
      const occ = asc[i];
      const nextDateKey = i + 1 < asc.length ? asc[i + 1].dateKey : null;
      const info = computeOccurrencePenalty(occ, { nextDateKey, todayKey });
      if (info.totalPenalty > 0) {
        penaltyByOccId.set(occ.id, info);

        const firstOverdueDay = addDays(occ.dateKey, 1);
        const stopKey = addDays(occ.dateKey, info.overdueDays);
        let cur = firstOverdueDay < oldestWeekStart ? oldestWeekStart : firstOverdueDay;
        const limitEnd = stopKey < currentWeekEnd ? stopKey : currentWeekEnd;

        while (cur <= limitEnd) {
          const ws = getWeekStartKey(cur);
          const we = addDays(ws, 6);
          const segEnd = limitEnd < we ? limitEnd : we;
          const daysInWeek = diffDays(cur, segEnd) + 1;
          const w = weekByStart.get(ws);
          if (w) {
            w.penalty += daysInWeek * info.dailyRate;
          }
          cur = addDays(we, 1);
        }
      }
    }
  }

  // Compute daily streaks across every calendar day (no-task days keep an active streak going)
  const { streakByDate, firstActivityKey } = computeDailyStreaks(byDate, todayKey);

  // Finalize each week's 7 days, streak stats, and net scores
  let activeWeeks = 0;
  let totalScore = 0;
  let totalEarned = 0;
  let totalPenalty = 0;
  let goalsMet = 0;
  let bestWeekScore = null;
  let bestWeekStartKey = null;
  let bestStreak = 0;

  for (const w of weeks) {
    let weekPeak = 0;
    let weekEndStreak = 0;
    let weekBroken = false;

    for (let dIdx = 0; dIdx < 7; dIdx++) {
      const dk = addDays(w.weekStartKey, dIdx);
      const isFuture = dk > todayKey;
      const isToday = dk === todayKey;
      const isBeforeStart = !firstActivityKey || dk < firstActivityKey;
      const items = byDate.get(dk) || [];
      const total = items.length;
      const done = items.filter((x) => x.completed).length;
      const skipped = items.filter((x) => x.skipped).length;

      let status = isFuture || isBeforeStart ? 'empty' : 'rest';
      if (total > 0) {
        if (done === total) status = 'complete';
        else if (isFuture) status = done > 0 ? 'partial' : 'upcoming';
        else if (isToday) status = done > 0 ? 'partial' : skipped === total ? 'skipped' : 'today';
        else if (done > 0) status = 'partial';
        else if (skipped === total) status = 'skipped';
        else status = 'missed';
      }

      let dayStreak = null;
      if (!isFuture) {
        const s = streakByDate.get(dk) ?? 0;
        dayStreak = s;
        if (s > weekPeak) {
          weekPeak = s;
        }
        if (total > 0 && done < total && !isToday) {
          weekBroken = true;
        }
        weekEndStreak = s;
      }

      const tasks = items.map((occ) => ({
        title: occ.title,
        points: Number(occ.points) || 10,
        completed: Boolean(occ.completed),
        skipped: Boolean(occ.skipped),
        penalty: penaltyByOccId.get(occ.id)?.totalPenalty || 0
      }));

      w.days.push({
        dateKey: dk,
        label: WEEKDAY_LETTERS[dIdx],
        dayNum: parseDateKey(dk).getDate(),
        isToday,
        isFuture,
        total,
        done,
        skipped,
        status,
        dayStreak,
        tasks
      });
    }

    w.score = w.earned - w.penalty;
    w.hasActivity = w.scheduledTotal > 0 || w.earned > 0 || w.penalty > 0;
    w.percent =
      w.scheduledTotal > 0 ? Math.min(100, Math.round((w.scheduledDone / w.scheduledTotal) * 100)) : 0;
    w.goalPercent = Math.max(0, Math.min(100, Math.round((w.score / safeGoal) * 100)));
    w.goalMet = w.hasActivity && w.score >= safeGoal;
    w.peakStreak = weekPeak;
    w.endStreak = weekEndStreak;
    w.streakBroken = weekBroken;

    if (w.peakStreak > bestStreak) {
      bestStreak = w.peakStreak;
    }

    if (w.hasActivity) {
      activeWeeks++;
      totalScore += w.score;
      totalEarned += w.earned;
      totalPenalty += w.penalty;
      if (w.goalMet) goalsMet++;
      if (bestWeekScore === null || w.score > bestWeekScore) {
        bestWeekScore = w.score;
        bestWeekStartKey = w.weekStartKey;
      }
    }
  }

  return {
    weeks,
    summary: {
      weekCount,
      activeWeeks,
      totalScore,
      totalEarned,
      totalPenalty,
      goalsMet,
      bestWeekScore: bestWeekScore ?? 0,
      bestWeekStartKey,
      bestStreak,
      avgActiveScore: activeWeeks > 0 ? Math.round(totalScore / activeWeeks) : 0,
      weeklyGoal: safeGoal
    }
  };
}
