import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const TRACKED_EVENT_TYPES = [
  'screen',
  'material_view',
  'material_preview',
  'material_view_failed',
  'material_download',
] as const;

export class TrackSessionDto {
  @IsString()
  @Length(8, 64)
  id!: string;

  @IsISO8601()
  startedAt!: string;

  @IsISO8601()
  lastSeenAt!: string;

  @IsInt()
  @Min(0)
  @Max(24 * 60 * 60)
  activeSeconds!: number;
}

export class TrackEventDto {
  @IsString()
  @Length(8, 64)
  id!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sessionId?: string;

  @IsIn(TRACKED_EVENT_TYPES as unknown as string[])
  type!: (typeof TRACKED_EVENT_TYPES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(64)
  screen?: string;

  @IsOptional()
  @IsBoolean()
  entered?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(24 * 60 * 60 * 1000)
  durationMs?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  contentId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  contentTitle?: string;

  @IsISO8601()
  occurredAt!: string;
}

export class TrackEventsDto {
  @IsOptional()
  @IsString()
  @MaxLength(20)
  platform?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  appVersion?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TrackEventDto)
  events?: TrackEventDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => TrackSessionDto)
  sessions?: TrackSessionDto[];
}
