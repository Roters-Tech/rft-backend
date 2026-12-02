import { computeEngagement, StudentRow } from './engagement-metrics';
import { addDays, lagosDay, lagosDayStart } from './lagos-time';

const TODAY = '2026-12-02';

function student(id: string, over: Partial<StudentRow> = {}): StudentRow {
  return {
    id,
    fullName: `Student ${id}`,
    email: `${id}@example.com`,
    matricNumber: null,
    level: '100',
    createdAt: lagosDayStart('2026-10-01'),
    departmentId: 'cs',
    departmentName: 'Computer Science',
    facultyName: 'Science',
    ...over,
  };
}

const act = (userId: string, ...offsets: number[]) => offsets.map((o) => ({ userId, day: addDays(TODAY, o) }));

function run(students: StudentRow[], activity: { userId: string; day: string }[], trackingStartDay: string | null = '2026-09-01') {
  const lastSeen = new Map<string, Date>();
  for (const a of activity) {
    const d = lagosDayStart(a.day);
    if (!lastSeen.has(a.userId) || lastSeen.get(a.userId)! < d) lastSeen.set(a.userId, d);
  }
  return computeEngagement({ today: TODAY, students, activity, lastSeen, trackingStartDay, inactiveDays: 7, seriesDays: 30 });
}

describe('lagos-time', () => {
  it('uses UTC+1 day boundaries', () => {
    expect(lagosDay(new Date('2026-12-01T22:59:59Z'))).toBe('2026-12-01');
    expect(lagosDay(new Date('2026-12-01T23:00:00Z'))).toBe('2026-12-02');
    expect(lagosDayStart('2026-12-02').toISOString()).toBe('2026-12-01T23:00:00.000Z');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('computeEngagement', () => {
  it('counts DAU, WAU and MAU from distinct active students', () => {
    const r = run(
      [student('a'), student('b'), student('c'), student('d')],
      [...act('a', 0, 0, -1), ...act('b', -6), ...act('c', -7, -29), ...act('d', -30)],
    );
    expect(r.overview.dau).toBe(1); // a (duplicate rows collapse)
    expect(r.overview.wau).toBe(2); // a, b
    expect(r.overview.mau).toBe(3); // a, b, c (d is 30 days ago: outside)
    expect(r.overview.stickiness).toBe(33.3);
  });

  it('ignores activity from non-students', () => {
    const r = run([student('a')], [...act('admin', 0), ...act('a', 0)]);
    expect(r.overview.dau).toBe(1);
  });

  it('marks returning (2+ days in 30) and consistent (3 of last 4 weeks)', () => {
    const r = run(
      [student('a'), student('b'), student('c')],
      [...act('a', 0, -8, -15), ...act('b', 0, -1), ...act('c', -3)],
    );
    expect(r.overview.returningLast30).toBe(2); // a, b
    expect(r.overview.consistentLast4Weeks).toBe(1); // a only
  });

  it('splits inactive students into never-active and dormant', () => {
    const r = run([student('a'), student('b'), student('c')], [...act('a', 0), ...act('b', -10)]);
    expect(r.inactive.count).toBe(2);
    expect(r.inactive.neverActive).toBe(1);
    expect(r.inactive.dormant).toBe(1);
    expect(r.inactive.students[0].id).toBe('b'); // most recently seen first
    expect(r.inactive.students[1].lastSeenAt).toBeNull();
  });

  it('groups registrations by department and level with "Not set" for missing level', () => {
    const r = run(
      [
        student('a'),
        student('b', { level: null }),
        student('c', { departmentId: 'math', departmentName: 'Mathematics', level: '200' }),
      ],
      act('a', 0),
    );
    const cs = r.registrations.byDepartment.find((g) => g.key === 'cs')!;
    expect(cs).toMatchObject({ registered: 2, activeLast7: 1, sublabel: 'Science' });
    expect(r.registrations.byLevel.map((g) => g.label).sort()).toEqual(['100 Level', '200 Level', 'Not set']);
  });

  it('computes next-day return only over completed day pairs', () => {
    // Day -3: a, b active; day -2: a returns. Day -1: a active; today: a returns (incomplete pair).
    const r = run([student('a'), student('b')], [...act('a', -3, -2, -1, 0), ...act('b', -3)]);
    const d3 = r.retention.nextDay.find((d) => d.day === addDays(TODAY, -3))!;
    expect(d3).toMatchObject({ active: 2, returned: 1, rate: 50, complete: true });
    const d1 = r.retention.nextDay.find((d) => d.day === addDays(TODAY, -1))!;
    expect(d1.complete).toBe(false);
    // Completed pairs: -3 (2 active, 1 back), -2 (1 active, 0 back on -1? a was active on -1 -> 1 back)
    expect(r.retention.nextDayBase).toBe(3);
    expect(r.retention.nextDayRate).toBe(66.7);
  });

  it('does not report retention for days before tracking started', () => {
    const r = run([student('a')], act('a', -3, -2), addDays(TODAY, -3));
    expect(r.retention.nextDay.map((d) => d.day)).toEqual([addDays(TODAY, -3), addDays(TODAY, -2), addDays(TODAY, -1)]);
    expect(run([student('a')], [], null).retention.nextDay).toEqual([]);
  });

  it('computes next-week return from the last full pair of weeks', () => {
    // Window 2 = days -20..-14, window 1 = days -13..-7.
    const r = run(
      [student('a'), student('b'), student('c')],
      [...act('a', -15, -10), ...act('b', -16), ...act('c', -9)],
    );
    expect(r.retention.nextWeekRate).toBe(50); // a of {a, b}
    expect(r.retention.nextWeekBase).toBe(2);
  });

  it('computes D1 and week-1 return for students who signed up after tracking began', () => {
    const signup = (id: string, offset: number) => student(id, { createdAt: lagosDayStart(addDays(TODAY, offset)) });
    const r = run(
      [signup('a', -10), signup('b', -10), signup('c', -1), student('old')],
      [...act('a', -10, -9), ...act('b', -10, -5), ...act('c', -1, 0)],
      addDays(TODAY, -20),
    );
    // Mature D1 cohorts: day -10 only (day -1's next day is today, still in progress).
    expect(r.retention.newStudents.d1Base).toBe(2);
    expect(r.retention.newStudents.d1Rate).toBe(50);
    expect(r.retention.newStudents.week1Base).toBe(2);
    expect(r.retention.newStudents.week1Rate).toBe(100);
    expect(r.retention.newStudents.cohorts.map((c) => c.day)).toEqual([addDays(TODAY, -10), addDays(TODAY, -1)]);
  });

  it('buckets students by number of active days in the last 30', () => {
    const r = run(
      [student('a'), student('b'), student('c')],
      [...act('a', 0), ...act('b', 0, -1, -2, -3, -4)],
    );
    expect(Object.fromEntries(r.frequency.map((f) => [f.label, f.students]))).toEqual({
      'Not active': 1,
      '1 day': 1,
      '2–3 days': 0,
      '4–9 days': 1,
      '10+ days': 0,
    });
  });
});
