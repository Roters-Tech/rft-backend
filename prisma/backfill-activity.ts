/**
 * Reconstructs student daily activity from before live tracking began, using
 * actions the database already timestamps. Only actions a student performs
 * themselves are used. Students who only browsed left no trace, so the result
 * is a lower bound.
 *
 * Safe to re-run: existing rows are never changed, and only days before live
 * tracking started are written.
 *
 *   npx ts-node --transpile-only prisma/backfill-activity.ts --dry-run
 *   npx ts-node --transpile-only prisma/backfill-activity.ts
 */
import 'dotenv/config';
import { Client } from 'pg';

const LIVE_SINCE_KEY = 'analytics.liveTrackingSince';

// [source, user column, timestamp column, table, extra condition]
const SIGNALS: [string, string, string, string, string][] = [
  ['signup', 'id', '"createdAt"', 'users', 'TRUE'],
  ['otp_requested', '"userId"', '"createdAt"', '"Otp"', 'TRUE'],
  ['otp_verified', '"userId"', '"consumedAt"', '"Otp"', '"consumedAt" IS NOT NULL'],
  ['payment', '"userId"', '"createdAt"', '"Payment"', 'TRUE'],
  ['unlock', '"userId"', '"createdAt"', '"UserUnlock"', 'TRUE'],
  ['like', '"userId"', '"createdAt"', '"AnnouncementLike"', 'TRUE'],
  ['comment', '"authorId"', '"createdAt"', '"AnnouncementComment"', 'TRUE'],
  ['notification_read', '"userId"', '"updatedAt"', '"Notification"', '"isRead" AND "updatedAt" > "createdAt" + interval \'5 seconds\''],
  ['chat_message', '"senderId"', '"createdAt"', '"ChatMessage"', 'TRUE'],
  ['feedback', '"userId"', '"createdAt"', '"Feedback"', '"userId" IS NOT NULL'],
  ['support_ticket', '"userId"', '"createdAt"', '"SupportTicket"', 'TRUE'],
  ['submission', '"userId"', '"createdAt"', '"AssessmentSubmission"', 'TRUE'],
  ['admission_request', '"userId"', '"createdAt"', '"AdmissionRequest"', 'TRUE'],
];

const signalsSql = SIGNALS.map(
  ([src, user, ts, table, where]) =>
    `SELECT '${src}' AS src, ${user} AS uid, ${ts} AS ts FROM ${table} WHERE ${where} AND ${ts} IS NOT NULL`,
).join('\nUNION ALL\n');

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const url = process.env.DATABASE_URL;
  const isLocal = !url || url.includes('localhost') || url.includes('127.0.0.1');
  const db = new Client({ connectionString: url, ssl: isLocal ? false : { rejectUnauthorized: false } });
  await db.connect();

  try {
    await db.query('BEGIN');

    // The day live tracking began: stored once, so re-runs keep the same boundary.
    const stored = await db.query(`SELECT value FROM "GlobalSetting" WHERE key = $1`, [LIVE_SINCE_KEY]);
    let liveSince: string = stored.rows[0]?.value;
    if (!liveSince) {
      const first = await db.query(
        `SELECT to_char(min(day), 'YYYY-MM-DD') AS d FROM user_daily_activity`,
      );
      liveSince = first.rows[0]?.d ?? new Date(Date.now() + 3600_000).toISOString().slice(0, 10);
      await db.query(
        `INSERT INTO "GlobalSetting" (key, value, description, "updatedAt") VALUES ($1, $2, $3, now())`,
        [LIVE_SINCE_KEY, liveSince, 'First day (Africa/Lagos) of live student activity tracking; earlier days were reconstructed.'],
      );
    }

    const reconstructed = `
      SELECT s.uid AS "userId", (s.ts + interval '1 hour')::date AS day,
             min(s.ts) AS "firstSeenAt", max(s.ts) AS "lastSeenAt",
             string_agg(DISTINCT s.src, ', ') AS sources
      FROM (${signalsSql}) s
      JOIN users u ON u.id = s.uid AND u.role = 'STUDENT'
      WHERE (s.ts + interval '1 hour')::date < $1::date
      GROUP BY 1, 2`;

    const preview = await db.query(
      `SELECT count(*)::int AS user_days, count(DISTINCT "userId")::int AS students,
              to_char(min(day), 'YYYY-MM-DD') AS first, to_char(max(day), 'YYYY-MM-DD') AS last
       FROM (${reconstructed}) r`,
      [liveSince],
    );
    console.log(`Live tracking since ${liveSince}. Reconstructable before that:`, preview.rows[0]);

    if (dryRun) {
      await db.query('ROLLBACK');
      console.log('Dry run: nothing written.');
      return;
    }

    const inserted = await db.query(
      `INSERT INTO user_daily_activity ("userId", day, "firstSeenAt", "lastSeenAt")
       SELECT "userId", day, "firstSeenAt", "lastSeenAt" FROM (${reconstructed}) r
       ON CONFLICT ("userId", day) DO NOTHING`,
      [liveSince],
    );
    await db.query('COMMIT');
    console.log(`Inserted ${inserted.rowCount} reconstructed student-days.`);
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
