// All "day" boundaries in analytics use West Africa Time (Africa/Lagos, UTC+1,
// no daylight saving), so a "day" matches what students and admins experience.
export const LAGOS_OFFSET_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Calendar day in Lagos for an instant, as YYYY-MM-DD. */
export function lagosDay(d: Date = new Date()): string {
  return new Date(d.getTime() + LAGOS_OFFSET_MS).toISOString().slice(0, 10);
}

/** Shift a YYYY-MM-DD day by n days. */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** The UTC instant at which a Lagos calendar day starts. */
export function lagosDayStart(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) - LAGOS_OFFSET_MS);
}
