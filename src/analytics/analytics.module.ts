import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AnalyticsController, TrackingController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { EngagementService } from './engagement.service';
import { TrackingService } from './tracking.service';
import { ActivityInterceptor, ActivityTracker } from './activity.tracker';

@Module({
  controllers: [AnalyticsController, TrackingController],
  providers: [
    AnalyticsService,
    EngagementService,
    TrackingService,
    ActivityTracker,
    // Global: records daily activity for every authenticated request.
    { provide: APP_INTERCEPTOR, useClass: ActivityInterceptor },
  ],
})
export class AnalyticsModule {}
