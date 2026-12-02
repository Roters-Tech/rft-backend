import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { lagosDay } from './lagos-time';

// How often, at most, one user's activity row is rewritten by one server
// instance. Day membership is exact; lastSeenAt is accurate to this window.
const WRITE_THROTTLE_MS = 60_000;
const MAX_TRACKED_USERS = 20_000;

/**
 * Records that a user was active today. Called for every authenticated request,
 * so it works for every app build (no client changes needed) and backs
 * DAU / WAU / MAU, retention and inactivity metrics.
 */
@Injectable()
export class ActivityTracker {
  private readonly logger = new Logger(ActivityTracker.name);
  private readonly lastWrite = new Map<string, { day: string; at: number }>();
  private lastErrorLogAt = 0;

  constructor(private readonly prisma: PrismaService) {}

  touch(userId: string, now: Date = new Date()): void {
    const day = lagosDay(now);
    const prev = this.lastWrite.get(userId);
    if (prev && prev.day === day && now.getTime() - prev.at < WRITE_THROTTLE_MS) return;

    if (this.lastWrite.size >= MAX_TRACKED_USERS) this.lastWrite.clear();
    this.lastWrite.set(userId, { day, at: now.getTime() });

    this.prisma.$executeRaw`
      INSERT INTO user_daily_activity ("userId", "day", "firstSeenAt", "lastSeenAt")
      VALUES (${userId}, ${day}::date, ${now}, ${now})
      ON CONFLICT ("userId", "day")
      DO UPDATE SET "lastSeenAt" = GREATEST(user_daily_activity."lastSeenAt", EXCLUDED."lastSeenAt")
    `.catch((err: any) => {
      // Never fail a user's request because analytics could not be written.
      this.lastWrite.delete(userId);
      if (Date.now() - this.lastErrorLogAt > 60_000) {
        this.lastErrorLogAt = Date.now();
        this.logger.warn(`Could not record daily activity: ${err?.message ?? err}`);
      }
    });
  }
}

@Injectable()
export class ActivityInterceptor implements NestInterceptor {
  constructor(private readonly tracker: ActivityTracker) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const userId = context.switchToHttp().getRequest()?.user?.id;
      if (typeof userId === 'string' && userId) this.tracker.touch(userId);
    }
    return next.handle();
  }
}
