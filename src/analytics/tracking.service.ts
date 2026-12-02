import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TrackEventsDto } from './dto/track-events.dto';
import { sectionForScreen } from './sections';

// Events queued offline are accepted for this long after they happened.
const MAX_EVENT_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// Client clocks can run fast; anything further ahead than this is clamped.
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
// A single screen visit segment longer than this is almost certainly a phone
// left on with the app open; cap it so it cannot distort time-per-section.
const MAX_SCREEN_SEGMENT_MS = 30 * 60 * 1000;

@Injectable()
export class TrackingService {
  constructor(private readonly prisma: PrismaService) {}

  /** Returns the time to store, or null if the event is too old to accept. */
  private normalizeTime(iso: string, now: number): Date | null {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return new Date(now);
    if (t > now + MAX_CLOCK_SKEW_MS) return new Date(now);
    if (t < now - MAX_EVENT_AGE_MS) return null;
    return new Date(t);
  }

  async ingest(userId: string, dto: TrackEventsDto) {
    const now = Date.now();
    const platform = dto.platform ?? null;
    const appVersion = dto.appVersion ?? null;

    const events = (dto.events ?? []).flatMap((e) => {
      const occurredAt = this.normalizeTime(e.occurredAt, now);
      if (!occurredAt) return [];
      const isScreen = e.type === 'screen';
      return [
        {
          id: e.id,
          userId,
          sessionId: e.sessionId ?? null,
          type: e.type,
          screen: e.screen ?? null,
          section: isScreen ? sectionForScreen(e.screen) : null,
          entered: isScreen ? (e.entered ?? true) : null,
          durationMs:
            e.durationMs == null
              ? null
              : isScreen
                ? Math.min(e.durationMs, MAX_SCREEN_SEGMENT_MS)
                : e.durationMs,
          contentId: e.contentId ?? null,
          contentTitle: e.contentTitle ?? null,
          platform,
          appVersion,
          occurredAt,
        },
      ];
    });

    let accepted = 0;
    if (events.length) {
      // Client-generated ids make retries idempotent.
      const res = await this.prisma.analyticsEvent.createMany({ data: events, skipDuplicates: true });
      accepted = res.count;
    }

    for (const s of dto.sessions ?? []) {
      const startedAt = this.normalizeTime(s.startedAt, now);
      const lastSeenAt = this.normalizeTime(s.lastSeenAt, now);
      if (!startedAt || !lastSeenAt) continue;
      // Sessions are reported repeatedly as they grow; keep the largest values.
      // The userId check stops one user from overwriting another's session id.
      await this.prisma.$executeRaw`
        INSERT INTO app_sessions ("id", "userId", "startedAt", "lastSeenAt", "activeSeconds", "platform", "appVersion")
        VALUES (${s.id}, ${userId}, ${startedAt}, ${lastSeenAt}, ${s.activeSeconds}, ${platform}, ${appVersion})
        ON CONFLICT ("id") DO UPDATE SET
          "lastSeenAt" = GREATEST(app_sessions."lastSeenAt", EXCLUDED."lastSeenAt"),
          "activeSeconds" = GREATEST(app_sessions."activeSeconds", EXCLUDED."activeSeconds"),
          "appVersion" = COALESCE(EXCLUDED."appVersion", app_sessions."appVersion")
        WHERE app_sessions."userId" = EXCLUDED."userId"
      `;
    }

    return { accepted, sessions: dto.sessions?.length ?? 0 };
  }
}
