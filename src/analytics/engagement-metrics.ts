import { addDays, lagosDay } from './lagos-time';

// Pure computation of user-level engagement metrics from daily-activity rows.
// Kept free of database access so it can be unit tested.

export interface StudentRow {
  id: string;
  fullName: string;
  email: string;
  matricNumber: string | null;
  level: string | null;
  createdAt: Date;
  departmentId: string | null;
  departmentName: string | null;
  facultyName: string | null;
}

export interface ActivityRow {
  userId: string;
  /** Lagos calendar day, YYYY-MM-DD */
  day: string;
}

export interface EngagementInput {
  /** Today's Lagos calendar day, YYYY-MM-DD */
  today: string;
  students: StudentRow[];
  /** Daily activity rows; must cover at least the last 63 days. */
  activity: ActivityRow[];
  /** All-time most recent activity per user. */
  lastSeen: Map<string, Date>;
  /** First day any activity was recorded (for the scope), or null if none yet. */
  trackingStartDay: string | null;
  inactiveDays: number;
  seriesDays: number;
}

export interface GroupStat {
  key: string;
  label: string;
  sublabel?: string | null;
  registered: number;
  activeLast7: number;
  activeLast30: number;
  returning: number;
  consistent: number;
}

const rate = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 1000) / 10 : null);

function daysInRange(days: Set<string> | undefined, from: string, to: string): number {
  if (!days) return 0;
  let n = 0;
  for (const d of days) if (d >= from && d <= to) n++;
  return n;
}

export function computeEngagement(input: EngagementInput) {
  const { today, students, activity, lastSeen, trackingStartDay, inactiveDays, seriesDays } = input;
  const studentIds = new Set(students.map((s) => s.id));

  const daysByUser = new Map<string, Set<string>>();
  const usersByDay = new Map<string, Set<string>>();
  for (const { userId, day } of activity) {
    if (!studentIds.has(userId)) continue;
    if (!daysByUser.has(userId)) daysByUser.set(userId, new Set());
    daysByUser.get(userId)!.add(day);
    if (!usersByDay.has(day)) usersByDay.set(day, new Set());
    usersByDay.get(day)!.add(userId);
  }

  const activeBetween = (from: string, to: string): Set<string> => {
    const out = new Set<string>();
    for (let d = from; d <= to; d = addDays(d, 1)) for (const u of usersByDay.get(d) ?? []) out.add(u);
    return out;
  };

  // ── Per-student flags ──────────────────────────────────────────────────────
  const last7From = addDays(today, -6);
  const last30From = addDays(today, -29);
  const inactiveFrom = addDays(today, -(inactiveDays - 1));
  // "Consistent" = active in at least 3 of the last 4 weeks (7-day windows).
  const weekWindows = [0, 1, 2, 3].map((k) => [addDays(today, -7 * k - 6), addDays(today, -7 * k)] as const);

  const perStudent = students.map((s) => {
    const days = daysByUser.get(s.id);
    const activeDays30 = daysInRange(days, last30From, today);
    const weeksActive = weekWindows.filter(([f, t]) => daysInRange(days, f, t) > 0).length;
    return {
      s,
      signupDay: lagosDay(s.createdAt),
      active7: daysInRange(days, last7From, today) > 0,
      active30: activeDays30 > 0,
      activeDays30,
      returning: activeDays30 >= 2,
      consistent: weeksActive >= 3,
      inactive: daysInRange(days, inactiveFrom, today) === 0,
    };
  });

  // ── Headline numbers ───────────────────────────────────────────────────────
  const dau = usersByDay.get(today)?.size ?? 0;
  const wau = perStudent.filter((p) => p.active7).length;
  const mau = perStudent.filter((p) => p.active30).length;
  const inactiveList = perStudent.filter((p) => p.inactive);
  const neverActive = inactiveList.filter((p) => !lastSeen.has(p.s.id)).length;

  const overview = {
    totalStudents: students.length,
    newStudentsLast7: perStudent.filter((p) => p.signupDay >= last7From).length,
    newStudentsLast30: perStudent.filter((p) => p.signupDay >= last30From).length,
    dau,
    wau,
    mau,
    stickiness: rate(dau, mau),
    returningLast30: perStudent.filter((p) => p.returning).length,
    consistentLast4Weeks: perStudent.filter((p) => p.consistent).length,
    inactive: inactiveList.length,
    neverActive,
  };

  // ── Daily active series ────────────────────────────────────────────────────
  const activeSeries = [] as { day: string; dau: number; wau: number; newSignups: number; tracked: boolean }[];
  for (let i = seriesDays - 1; i >= 0; i--) {
    const day = addDays(today, -i);
    activeSeries.push({
      day,
      dau: usersByDay.get(day)?.size ?? 0,
      wau: activeBetween(addDays(day, -6), day).size,
      newSignups: perStudent.filter((p) => p.signupDay === day).length,
      tracked: trackingStartDay != null && day >= trackingStartDay,
    });
  }

  // ── Registrations by department / level / faculty ─────────────────────────
  const groupBy = (keyOf: (s: StudentRow) => string, labelOf: (s: StudentRow) => string, subOf?: (s: StudentRow) => string | null) => {
    const groups = new Map<string, GroupStat>();
    for (const p of perStudent) {
      const key = keyOf(p.s);
      let g = groups.get(key);
      if (!g) {
        g = { key, label: labelOf(p.s), sublabel: subOf?.(p.s) ?? null, registered: 0, activeLast7: 0, activeLast30: 0, returning: 0, consistent: 0 };
        groups.set(key, g);
      }
      g.registered++;
      if (p.active7) g.activeLast7++;
      if (p.active30) g.activeLast30++;
      if (p.returning) g.returning++;
      if (p.consistent) g.consistent++;
    }
    return [...groups.values()].sort((a, b) => b.registered - a.registered || a.label.localeCompare(b.label));
  };

  const levelLabel = (s: StudentRow) => {
    const l = (s.level ?? '').trim();
    if (!l) return 'Not set';
    return /^\d+$/.test(l) ? `${l} Level` : l;
  };

  const registrations = {
    byDepartment: groupBy(
      (s) => s.departmentId ?? 'none',
      (s) => s.departmentName ?? 'No department',
      (s) => s.facultyName,
    ),
    byLevel: groupBy((s) => levelLabel(s), levelLabel),
    byFaculty: groupBy((s) => s.facultyName ?? 'none', (s) => s.facultyName ?? 'No faculty'),
  };

  // ── How often students come back (distinct active days, last 30) ──────────
  const buckets = [
    { label: 'Not active', min: 0, max: 0 },
    { label: '1 day', min: 1, max: 1 },
    { label: '2–3 days', min: 2, max: 3 },
    { label: '4–9 days', min: 4, max: 9 },
    { label: '10+ days', min: 10, max: Infinity },
  ];
  const frequency = buckets.map((b) => ({
    label: b.label,
    students: perStudent.filter((p) => p.activeDays30 >= b.min && p.activeDays30 <= b.max).length,
  }));

  // ── Retention ──────────────────────────────────────────────────────────────
  const tracked = (day: string) => trackingStartDay != null && day >= trackingStartDay;

  // Next-day return: of students active on day D, how many were active on D+1.
  const nextDay = [] as { day: string; active: number; returned: number; rate: number | null; complete: boolean }[];
  for (let i = 14; i >= 1; i--) {
    const day = addDays(today, -i);
    if (!tracked(day)) continue;
    const active = usersByDay.get(day) ?? new Set<string>();
    const next = usersByDay.get(addDays(day, 1)) ?? new Set<string>();
    let returned = 0;
    for (const u of active) if (next.has(u)) returned++;
    nextDay.push({ day, active: active.size, returned, rate: rate(returned, active.size), complete: addDays(day, 1) < today });
  }
  const nextDayRecent = nextDay.filter((d) => d.complete).slice(-7);
  const nextDaySummary = {
    active: nextDayRecent.reduce((a, d) => a + d.active, 0),
    returned: nextDayRecent.reduce((a, d) => a + d.returned, 0),
  };

  // Next-week return over rolling 7-day windows ending today.
  // Window k covers [today-7k-6, today-7k]; window 0 is the current, unfinished week.
  const windows = Array.from({ length: 9 }, (_, k) => {
    const from = addDays(today, -7 * k - 6);
    const to = addDays(today, -7 * k);
    return { from, to, users: activeBetween(from, to) };
  });
  const nextWeek = [] as { from: string; to: string; active: number; returned: number; rate: number | null; complete: boolean; partial: boolean }[];
  for (let k = 8; k >= 1; k--) {
    const w = windows[k];
    if (!tracked(w.to)) continue;
    let returned = 0;
    for (const u of w.users) if (windows[k - 1].users.has(u)) returned++;
    nextWeek.push({
      from: w.from,
      to: w.to,
      active: w.users.size,
      returned,
      rate: rate(returned, w.users.size),
      complete: k >= 2,
      partial: !tracked(w.from),
    });
  }
  const lastFullWeek = [...nextWeek].reverse().find((w) => w.complete && !w.partial) ?? null;

  // New-student cohorts (signed up after tracking began): D1 = came back the
  // day after signing up; Week 1 = came back on any of the 7 days after.
  const cohortMap = new Map<string, { day: string; signups: number; d1: number; week1: number }>();
  for (const p of perStudent) {
    if (!tracked(p.signupDay) || p.signupDay < last30From) continue;
    const c = cohortMap.get(p.signupDay) ?? { day: p.signupDay, signups: 0, d1: 0, week1: 0 };
    c.signups++;
    const days = daysByUser.get(p.s.id);
    if (days?.has(addDays(p.signupDay, 1))) c.d1++;
    if (daysInRange(days, addDays(p.signupDay, 1), addDays(p.signupDay, 7)) > 0) c.week1++;
    cohortMap.set(p.signupDay, c);
  }
  const cohorts = [...cohortMap.values()]
    .sort((a, b) => a.day.localeCompare(b.day))
    .map((c) => ({
      ...c,
      d1Mature: addDays(c.day, 1) < today,
      week1Mature: addDays(c.day, 7) < today,
    }));
  const d1Mature = cohorts.filter((c) => c.d1Mature);
  const w1Mature = cohorts.filter((c) => c.week1Mature);

  const retention = {
    nextDayRate: rate(nextDaySummary.returned, nextDaySummary.active),
    nextDayBase: nextDaySummary.active,
    nextWeekRate: lastFullWeek ? lastFullWeek.rate : null,
    nextWeekBase: lastFullWeek ? lastFullWeek.active : 0,
    nextDay,
    nextWeek,
    newStudents: {
      d1Rate: rate(d1Mature.reduce((a, c) => a + c.d1, 0), d1Mature.reduce((a, c) => a + c.signups, 0)),
      d1Base: d1Mature.reduce((a, c) => a + c.signups, 0),
      week1Rate: rate(w1Mature.reduce((a, c) => a + c.week1, 0), w1Mature.reduce((a, c) => a + c.signups, 0)),
      week1Base: w1Mature.reduce((a, c) => a + c.signups, 0),
      cohorts,
    },
  };

  // ── Inactive students ─────────────────────────────────────────────────────
  const inactive = {
    thresholdDays: inactiveDays,
    count: inactiveList.length,
    neverActive,
    dormant: inactiveList.length - neverActive,
    students: inactiveList
      .map((p) => ({
        id: p.s.id,
        name: p.s.fullName,
        email: p.s.email,
        matricNumber: p.s.matricNumber,
        department: p.s.departmentName,
        level: levelLabel(p.s),
        registeredAt: p.s.createdAt.toISOString(),
        lastSeenAt: lastSeen.get(p.s.id)?.toISOString() ?? null,
      }))
      .sort((a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? '') || a.name.localeCompare(b.name)),
  };

  return { overview, activeSeries, registrations, frequency, retention, inactive };
}
