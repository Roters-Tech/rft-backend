import { Body, Controller, Get, HttpCode, Post, Query, UseGuards, Request } from '@nestjs/common';
import { AnalyticsService } from './analytics.service';
import { EngagementService } from './engagement.service';
import { TrackingService } from './tracking.service';
import { TrackEventsDto } from './dto/track-events.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '@prisma/client';

const ALLOWED_RANGES = [7, 30, 90];

@Controller('admin/analytics')
export class AnalyticsController {
  constructor(
    private readonly analyticsService: AnalyticsService,
    private readonly engagementService: EngagementService,
  ) {}

  @Get('public/overview')
  getPublicOverviewMetrics(@Query('schoolId') schoolId?: string) {
    return this.analyticsService.getDashboardMetrics(schoolId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN, Role.SCHOOL_ADMIN)
  @Get('dashboard')
  getDashboardMetrics(@Request() req: any, @Query('schoolId') querySchoolId?: string) {
    const schoolId = req.user.role === Role.SCHOOL_ADMIN ? req.user.schoolId : (querySchoolId || req.user.schoolId);
    return this.analyticsService.getDashboardMetrics(schoolId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN, Role.SCHOOL_ADMIN)
  @Get('overview')
  getOverviewMetrics(@Request() req: any, @Query('schoolId') querySchoolId?: string) {
    const schoolId = req.user.role === Role.SCHOOL_ADMIN ? req.user.schoolId : (querySchoolId || req.user.schoolId);
    return this.analyticsService.getDashboardMetrics(schoolId);
  }

  /**
   * Student engagement: registrations, DAU/WAU/MAU, retention, inactivity,
   * section usage, session duration and material views/downloads.
   * School admins always get their own school; super admins may pass schoolId
   * or omit it for every school.
   */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN, Role.SCHOOL_ADMIN)
  @Get('engagement')
  getEngagement(
    @Request() req: any,
    @Query('schoolId') querySchoolId?: string,
    @Query('days') daysParam?: string,
    @Query('inactiveDays') inactiveParam?: string,
  ) {
    const schoolId = req.user.role === Role.SCHOOL_ADMIN ? req.user.schoolId : querySchoolId || null;
    const days = ALLOWED_RANGES.includes(Number(daysParam)) ? Number(daysParam) : 30;
    const inactive = Number(inactiveParam);
    const inactiveDays = Number.isInteger(inactive) && inactive >= 1 && inactive <= 60 ? inactive : 7;
    return this.engagementService.getEngagement({ schoolId, days, inactiveDays });
  }
}

/** Receives usage events from the mobile app. */
@Controller('analytics')
export class TrackingController {
  constructor(private readonly trackingService: TrackingService) {}

  @UseGuards(JwtAuthGuard)
  @Post('events')
  @HttpCode(200)
  track(@Request() req: any, @Body() dto: TrackEventsDto) {
    return this.trackingService.ingest(req.user.id, dto);
  }
}
