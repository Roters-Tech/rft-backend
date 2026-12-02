import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { computeEngagement } from './engagement-metrics';
import { addDays, lagosDay, lagosDayStart } from './lagos-time';

// Daily-activity history loaded for user-level metrics: enough for 8 weeks of
// next-week retention plus the current week.
const ACTIVITY_HISTORY_DAYS = 63;

export interface EngagementQuery {
  schoolId?: string | null;
  days: number;
  inactiveDays: number;
}

const num = (v: unknown) => (v == null ? 0 : Number(v));

@Injectable()
export class EngagementService {
  constructor(private readonly prisma: PrismaService) {}

  async getEngagement({ schoolId, days, inactiveDays }: EngagementQuery) {
    const today = lagosDay();
    const rangeStartDay = addDays(today, -(days - 1));
    const rangeFrom = lagosDayStart(rangeStartDay);
    // Students only; optionally limited to one school.
    const userScope = schoolId
      ? Prisma.sql`u.role = 'STUDENT' AND u."schoolId" = ${schoolId}`
      : Prisma.sql`u.role = 'STUDENT'`;

    const [students, activity, lastSeenRows, trackingRows, appTrackingRows, liveSinceSetting] = await Promise.all([
      this.prisma.user.findMany({
        where: { role: 'STUDENT', ...(schoolId ? { schoolId } : {}) },
        select: {
          id: true,
          fullName: true,
          email: true,
          matricNumber: true,
          level: true,
          createdAt: true,
          departmentId: true,
          department: { select: { name: true, faculty: { select: { name: true } } } },
        },
      }),
      this.prisma.$queryRaw<{ userId: string; day: string }[]>`
        SELECT a."userId", to_char(a."day", 'YYYY-MM-DD') AS "day"
        FROM user_daily_activity a JOIN users u ON u.id = a."userId"
        WHERE ${userScope} AND a."day" >= ${addDays(today, -(ACTIVITY_HISTORY_DAYS - 1))}::date`,
      this.prisma.$queryRaw<{ userId: string; lastSeenAt: Date }[]>`
        SELECT a."userId", max(a."lastSeenAt") AS "lastSeenAt"
        FROM user_daily_activity a JOIN users u ON u.id = a."userId"
        WHERE ${userScope} GROUP BY a."userId"`,
      // Tracking start is global (not per school) so a school with no activity
      // yet still shows zeros instead of "not tracking".
      this.prisma.$queryRaw<{ first: string | null }[]>`
        SELECT to_char(min("day"), 'YYYY-MM-DD') AS "first" FROM user_daily_activity`,
      this.prisma.$queryRaw<{ first: Date | null }[]>`
        SELECT min("occurredAt") AS "first" FROM analytics_events`,
      // Set by prisma/backfill-activity.ts: days before it were reconstructed.
      this.prisma.globalSetting.findUnique({ where: { key: 'analytics.liveTrackingSince' } }),
    ]);
    const activitySince = trackingRows[0]?.first ?? null;
    const liveSince = liveSinceSetting?.value ?? activitySince;

    const userMetrics = computeEngagement({
      today,
      students: students.map((s) => ({
        id: s.id,
        fullName: s.fullName,
        email: s.email,
        matricNumber: s.matricNumber,
        level: s.level,
        createdAt: s.createdAt,
        departmentId: s.departmentId,
        departmentName: s.department?.name ?? null,
        facultyName: s.department?.faculty?.name ?? null,
      })),
      activity,
      lastSeen: new Map(lastSeenRows.map((r) => [r.userId, new Date(r.lastSeenAt)])),
      trackingStartDay: activitySince,
      inactiveDays,
      seriesDays: Math.min(days, 60),
    });

    const [sections, screens, sessions, sessionSeries, materials, materialSeries, topMaterials, materialsByType] =
      await Promise.all([
        this.prisma.$queryRaw<any[]>`
          SELECT COALESCE(e.section, 'Other') AS section,
                 count(*) FILTER (WHERE e.entered IS NOT FALSE)::int AS visits,
                 count(DISTINCT e."userId")::int AS users,
                 COALESCE(sum(e."durationMs"), 0)::float8 AS "totalMs"
          FROM analytics_events e JOIN users u ON u.id = e."userId"
          WHERE ${userScope} AND e.type = 'screen' AND e."occurredAt" >= ${rangeFrom}
          GROUP BY 1 ORDER BY "totalMs" DESC`,
        this.prisma.$queryRaw<any[]>`
          SELECT COALESCE(e.section, 'Other') AS section, e.screen,
                 count(*) FILTER (WHERE e.entered IS NOT FALSE)::int AS visits,
                 count(DISTINCT e."userId")::int AS users,
                 COALESCE(sum(e."durationMs"), 0)::float8 AS "totalMs"
          FROM analytics_events e JOIN users u ON u.id = e."userId"
          WHERE ${userScope} AND e.type = 'screen' AND e."occurredAt" >= ${rangeFrom}
          GROUP BY 1, 2 ORDER BY "totalMs" DESC LIMIT 30`,
        this.prisma.$queryRaw<any[]>`
          SELECT count(*)::int AS sessions,
                 count(DISTINCT s."userId")::int AS users,
                 count(DISTINCT (s."userId", (s."startedAt" + interval '1 hour')::date))::int AS "userDays",
                 COALESCE(avg(s."activeSeconds"), 0)::float8 AS "avgSeconds",
                 COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY s."activeSeconds"), 0)::float8 AS "medianSeconds",
                 COALESCE(sum(s."activeSeconds"), 0)::float8 AS "totalSeconds"
          FROM app_sessions s JOIN users u ON u.id = s."userId"
          WHERE ${userScope} AND s."activeSeconds" > 0 AND s."startedAt" >= ${rangeFrom}`,
        this.prisma.$queryRaw<any[]>`
          SELECT to_char((s."startedAt" + interval '1 hour')::date, 'YYYY-MM-DD') AS day,
                 count(*)::int AS sessions,
                 count(DISTINCT s."userId")::int AS users,
                 COALESCE(avg(s."activeSeconds"), 0)::float8 AS "avgSeconds",
                 COALESCE(sum(s."activeSeconds"), 0)::float8 AS "totalSeconds"
          FROM app_sessions s JOIN users u ON u.id = s."userId"
          WHERE ${userScope} AND s."activeSeconds" > 0 AND s."startedAt" >= ${rangeFrom}
          GROUP BY 1 ORDER BY 1`,
        this.prisma.$queryRaw<any[]>`
          SELECT e.type,
                 count(*) FILTER (WHERE e."occurredAt" >= ${rangeFrom})::int AS "inRange",
                 count(DISTINCT e."userId") FILTER (WHERE e."occurredAt" >= ${rangeFrom})::int AS "usersInRange",
                 count(*)::int AS "allTime",
                 count(DISTINCT e."userId")::int AS "usersAllTime"
          FROM analytics_events e JOIN users u ON u.id = e."userId"
          WHERE ${userScope} AND e.type IN ('material_view', 'material_preview', 'material_view_failed', 'material_download')
          GROUP BY e.type`,
        this.prisma.$queryRaw<any[]>`
          SELECT to_char((e."occurredAt" + interval '1 hour')::date, 'YYYY-MM-DD') AS day,
                 count(*) FILTER (WHERE e.type = 'material_view')::int AS views,
                 count(*) FILTER (WHERE e.type = 'material_download')::int AS downloads,
                 count(*) FILTER (WHERE e.type = 'material_preview')::int AS previews,
                 count(*) FILTER (WHERE e.type = 'material_view_failed')::int AS failed
          FROM analytics_events e JOIN users u ON u.id = e."userId"
          WHERE ${userScope} AND e.type IN ('material_view', 'material_preview', 'material_view_failed', 'material_download')
            AND e."occurredAt" >= ${rangeFrom}
          GROUP BY 1 ORDER BY 1`,
        this.prisma.$queryRaw<any[]>`
          SELECT COALESCE(e."contentId", 'title:' || COALESCE(e."contentTitle", 'Untitled')) AS key,
                 max(e."contentId") AS "contentId",
                 max(e."contentTitle") AS "contentTitle",
                 count(*) FILTER (WHERE e.type = 'material_view')::int AS views,
                 count(*) FILTER (WHERE e.type = 'material_preview')::int AS previews,
                 count(*) FILTER (WHERE e.type = 'material_download')::int AS downloads,
                 count(DISTINCT e."userId") FILTER (WHERE e.type = 'material_view')::int AS viewers
          FROM analytics_events e JOIN users u ON u.id = e."userId"
          WHERE ${userScope} AND e.type IN ('material_view', 'material_preview', 'material_download')
            AND e."occurredAt" >= ${rangeFrom}
          GROUP BY 1 ORDER BY views DESC, downloads DESC, previews DESC LIMIT 15`,
        this.prisma.$queryRaw<any[]>`
          SELECT COALESCE(c.type, 'unknown') AS "contentType",
                 count(*) FILTER (WHERE e.type = 'material_view')::int AS views,
                 count(*) FILTER (WHERE e.type = 'material_download')::int AS downloads
          FROM analytics_events e JOIN users u ON u.id = e."userId"
          LEFT JOIN "Content" c ON c.id = e."contentId"
          WHERE ${userScope} AND e.type IN ('material_view', 'material_download')
            AND e."occurredAt" >= ${rangeFrom}
          GROUP BY 1 ORDER BY views DESC`,
      ]);

    // Prefer the current title/course from the Content table over the title the app sent.
    const contentIds = topMaterials.map((m) => m.contentId).filter(Boolean);
    const contents = contentIds.length
      ? await this.prisma.content.findMany({
          where: { id: { in: contentIds } },
          select: { id: true, title: true, type: true, course: { select: { code: true } } },
        })
      : [];
    const contentById = new Map(contents.map((c) => [c.id, c]));

    const materialCount = (type: string) => materials.find((m) => m.type === type) ?? {};
    const views = materialCount('material_view');
    const previews = materialCount('material_preview');
    const failed = materialCount('material_view_failed');
    const downloads = materialCount('material_download');
    const s = sessions[0] ?? {};

    const payments = await this.getPayments(userScope, rangeFrom);

    return {
      generatedAt: new Date().toISOString(),
      today,
      range: { days, from: rangeStartDay, to: today },
      tracking: {
        activitySince,
        liveSince,
        appEventsSince: appTrackingRows[0]?.first ? new Date(appTrackingRows[0].first).toISOString() : null,
      },
      ...userMetrics,
      activeSeries: userMetrics.activeSeries.map((d) => ({
        ...d,
        reconstructed: liveSince != null && d.day < liveSince,
      })),
      usage: {
        sections: sections.map((r) => ({
          section: r.section,
          visits: num(r.visits),
          users: num(r.users),
          totalMinutes: Math.round(num(r.totalMs) / 6000) / 10,
          avgSecondsPerVisit: num(r.visits) ? Math.round(num(r.totalMs) / num(r.visits) / 1000) : 0,
        })),
        screens: screens.map((r) => ({
          section: r.section,
          screen: r.screen,
          visits: num(r.visits),
          users: num(r.users),
          totalMinutes: Math.round(num(r.totalMs) / 6000) / 10,
        })),
        sessions: {
          count: num(s.sessions),
          users: num(s.users),
          avgSeconds: Math.round(num(s.avgSeconds)),
          medianSeconds: Math.round(num(s.medianSeconds)),
          avgSecondsPerUserPerDay: num(s.userDays) ? Math.round(num(s.totalSeconds) / num(s.userDays)) : 0,
          sessionsPerUser: num(s.users) ? Math.round((num(s.sessions) / num(s.users)) * 10) / 10 : 0,
          totalHours: Math.round(num(s.totalSeconds) / 360) / 10,
        },
        sessionSeries: sessionSeries.map((r) => ({
          day: r.day,
          sessions: num(r.sessions),
          users: num(r.users),
          avgSeconds: Math.round(num(r.avgSeconds)),
          totalMinutes: Math.round(num(r.totalSeconds) / 6) / 10,
        })),
      },
      materials: {
        views: num(views.inRange),
        viewers: num(views.usersInRange),
        previews: num(previews.inRange),
        failedViews: num(failed.inRange),
        downloads: num(downloads.inRange),
        downloaders: num(downloads.usersInRange),
        allTime: {
          views: num(views.allTime),
          viewers: num(views.usersAllTime),
          previews: num(previews.allTime),
          failedViews: num(failed.allTime),
          downloads: num(downloads.allTime),
          downloaders: num(downloads.usersAllTime),
        },
        series: materialSeries.map((r) => ({
          day: r.day,
          views: num(r.views),
          downloads: num(r.downloads),
          previews: num(r.previews),
          failed: num(r.failed),
        })),
        byType: materialsByType.map((r) => ({
          contentType: r.contentType,
          views: num(r.views),
          downloads: num(r.downloads),
        })),
        top: topMaterials.map((m) => {
          const c = m.contentId ? contentById.get(m.contentId) : undefined;
          return {
            contentId: m.contentId,
            title: c?.title ?? m.contentTitle ?? 'Untitled',
            contentType: c?.type ?? null,
            courseCode: c?.course?.code ?? null,
            views: num(m.views),
            previews: num(m.previews),
            downloads: num(m.downloads),
            viewers: num(m.viewers),
          };
        }),
      },
      payments,
    };
  }

  /**
   * Student payments for materials (Paystack). Amounts are in naira.
   * "Pending" payments were started but never confirmed (abandoned or failed
   * checkouts). Test purchases made through /payments/mock-purchase are excluded.
   */
  private async getPayments(userScope: Prisma.Sql, rangeFrom: Date) {
    // Payment rows for students, joined to the material they were for. The
    // material's own type wins over the app-supplied itemType, which is not
    // always accurate.
    const base = Prisma.sql`
      FROM "Payment" p
      JOIN users u ON u.id = p."userId"
      LEFT JOIN "Content" c ON c.id = p."itemId"
      LEFT JOIN "Department" d ON d.id = u."departmentId"
      WHERE ${userScope} AND p."itemType" <> 'SUBSCRIPTION' AND p.reference NOT LIKE 'mock_ref_%'`;
    const kind = Prisma.sql`COALESCE(c.type, CASE p."itemType" WHEN 'PAST_QUESTION' THEN 'past_question' ELSE 'resource' END)`;

    const [totals, series, byType, top, byDept, recent] = await Promise.all([
      this.prisma.$queryRaw<any[]>`
        SELECT
          count(*) FILTER (WHERE p.status = 'success' AND p."createdAt" >= ${rangeFrom})::int AS "purchases",
          COALESCE(sum(p.amount) FILTER (WHERE p.status = 'success' AND p."createdAt" >= ${rangeFrom}), 0)::float8 AS "revenue",
          count(DISTINCT p."userId") FILTER (WHERE p.status = 'success' AND p."createdAt" >= ${rangeFrom})::int AS "buyers",
          count(*) FILTER (WHERE p."createdAt" >= ${rangeFrom})::int AS "attempts",
          count(*) FILTER (WHERE p.status <> 'success' AND p."createdAt" >= ${rangeFrom})::int AS "incomplete",
          COALESCE(sum(p.amount) FILTER (WHERE p.status <> 'success' AND p."createdAt" >= ${rangeFrom}), 0)::float8 AS "incompleteValue",
          count(*) FILTER (WHERE p.status = 'success')::int AS "purchasesAllTime",
          COALESCE(sum(p.amount) FILTER (WHERE p.status = 'success'), 0)::float8 AS "revenueAllTime",
          count(DISTINCT p."userId") FILTER (WHERE p.status = 'success')::int AS "buyersAllTime"
        ${base}`,
      this.prisma.$queryRaw<any[]>`
        SELECT to_char((p."createdAt" + interval '1 hour')::date, 'YYYY-MM-DD') AS day,
               COALESCE(sum(p.amount) FILTER (WHERE p.status = 'success'), 0)::float8 AS revenue,
               count(*) FILTER (WHERE p.status = 'success')::int AS purchases,
               count(*) FILTER (WHERE p.status <> 'success')::int AS incomplete
        ${base} AND p."createdAt" >= ${rangeFrom}
        GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<any[]>`
        SELECT ${kind} AS "contentType",
               count(*) FILTER (WHERE p.status = 'success')::int AS purchases,
               COALESCE(sum(p.amount) FILTER (WHERE p.status = 'success'), 0)::float8 AS revenue,
               count(*) FILTER (WHERE p.status <> 'success')::int AS incomplete
        ${base} AND p."createdAt" >= ${rangeFrom}
        GROUP BY 1 ORDER BY revenue DESC`,
      this.prisma.$queryRaw<any[]>`
        SELECT p."itemId", max(c.title) AS title, max(${kind}) AS "contentType",
               max(c."courseId") AS "courseId",
               (max(c.id) IS NULL) AS deleted,
               count(*) FILTER (WHERE p.status = 'success')::int AS purchases,
               COALESCE(sum(p.amount) FILTER (WHERE p.status = 'success'), 0)::float8 AS revenue,
               count(DISTINCT p."userId") FILTER (WHERE p.status = 'success')::int AS buyers,
               count(*) FILTER (WHERE p.status <> 'success')::int AS incomplete,
               max(p.amount)::int AS price
        ${base} AND p."createdAt" >= ${rangeFrom}
        GROUP BY p."itemId"
        ORDER BY revenue DESC, purchases DESC, incomplete DESC LIMIT 20`,
      this.prisma.$queryRaw<any[]>`
        SELECT COALESCE(d.name, 'No department') AS department,
               count(DISTINCT p."userId") FILTER (WHERE p.status = 'success')::int AS buyers,
               count(*) FILTER (WHERE p.status = 'success')::int AS purchases,
               COALESCE(sum(p.amount) FILTER (WHERE p.status = 'success'), 0)::float8 AS revenue
        ${base} AND p."createdAt" >= ${rangeFrom}
        GROUP BY 1 ORDER BY revenue DESC, purchases DESC`,
      this.prisma.$queryRaw<any[]>`
        SELECT p.id, p.amount::int AS amount, p.status, p."createdAt", p."itemId",
               u."fullName" AS student, c.title, ${kind} AS "contentType", (c.id IS NULL) AS deleted
        ${base} AND p."createdAt" >= ${rangeFrom}
        ORDER BY p."createdAt" DESC LIMIT 50`,
    ]);

    const courseIds = [...new Set(top.map((t) => t.courseId).filter(Boolean))] as string[];
    const courses = courseIds.length
      ? await this.prisma.course.findMany({ where: { id: { in: courseIds } }, select: { id: true, code: true } })
      : [];
    const courseCode = new Map(courses.map((c) => [c.id, c.code]));
    const t = totals[0] ?? {};
    const attempts = num(t.attempts);

    return {
      purchases: num(t.purchases),
      revenue: num(t.revenue),
      buyers: num(t.buyers),
      attempts,
      incomplete: num(t.incomplete),
      incompleteValue: num(t.incompleteValue),
      completionRate: attempts ? Math.round((num(t.purchases) / attempts) * 1000) / 10 : null,
      allTime: {
        purchases: num(t.purchasesAllTime),
        revenue: num(t.revenueAllTime),
        buyers: num(t.buyersAllTime),
      },
      series: series.map((r) => ({
        day: r.day,
        revenue: num(r.revenue),
        purchases: num(r.purchases),
        incomplete: num(r.incomplete),
      })),
      byType: byType.map((r) => ({
        contentType: r.contentType,
        purchases: num(r.purchases),
        revenue: num(r.revenue),
        incomplete: num(r.incomplete),
      })),
      top: top.map((r) => ({
        itemId: r.itemId,
        title: r.deleted ? 'Deleted material' : (r.title ?? 'Untitled'),
        deleted: !!r.deleted,
        contentType: r.contentType,
        courseCode: r.courseId ? (courseCode.get(r.courseId) ?? null) : null,
        price: num(r.price),
        purchases: num(r.purchases),
        buyers: num(r.buyers),
        revenue: num(r.revenue),
        incomplete: num(r.incomplete),
      })),
      byDepartment: byDept.map((r) => ({
        department: r.department,
        buyers: num(r.buyers),
        purchases: num(r.purchases),
        revenue: num(r.revenue),
      })),
      recent: recent.map((r) => ({
        id: r.id,
        student: r.student,
        title: r.deleted ? 'Deleted material' : (r.title ?? 'Untitled'),
        contentType: r.contentType,
        amount: num(r.amount),
        status: r.status === 'success' ? 'success' : 'incomplete',
        createdAt: new Date(r.createdAt).toISOString(),
      })),
    };
  }
}
