import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsDefined, IsEmail, IsIn, IsInt, IsNumber, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Matches, Min, ValidateNested } from 'class-validator';
class Tracking { @IsInt() @Min(0) track_id!:number; @IsInt() @Min(1) frames_observed!:number; @IsDateString() entry_at!:string; @IsDateString() exit_at!:string; }
class Vehicle { @IsIn(['CAR','MOTORCYCLE','BUS','TRUCK','VAN','PERSON','UNKNOWN']) type!:string; @IsNumber() @Min(0) @Max(1) confidence!:number; }
class PlateDto { @IsString() @MaxLength(32) text!:string; @IsString() @MaxLength(128) raw_text!:string; @IsNumber() @Min(0) @Max(1) confidence!:number; @IsBoolean() is_valid_format!:boolean; @IsOptional() @IsString() @MaxLength(512) snapshot_url?:string; }
class Speed { @IsNumber() @Min(0) value_kmh!:number; @IsIn(['homography']) method!:string; @IsNumber() @Min(0) distance_meters!:number; @IsNumber() @Min(0.001) elapsed_seconds!:number; @IsNumber() @Min(0) @Max(1) confidence!:number; }
class LaneChangeDto {
  @IsString() @IsNotEmpty() @MaxLength(48) from_lane!: string;
  @IsString() @IsNotEmpty() @MaxLength(48) to_lane!: string;
  @IsBoolean() restricted!: boolean;
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(2) trajectory!: number[][];
  @IsOptional() @Matches(/^\/api\/v1\/evidences\/\d{4}-\d{2}-\d{2}\/[\w-]+\/[\w.-]+\.jpg$/)
  snapshot_url?: string;
}

export class EventDto {
 @IsUUID() event_id!:string; @IsString() @MaxLength(100) worker_id!:string; @IsString() @MaxLength(100) intersection_id!:string; @IsString() @MaxLength(100) camera_id!:string;
 @IsIn(['VIDEO_FILE','RTSP','YOUTUBE']) source_mode!:string; @IsOptional() @IsString() @MaxLength(255) source_file?:string; @IsOptional() @IsNumber() @Min(0) video_time_sec?:number; @IsDateString() captured_at!:string;
 @IsOptional() @IsIn(['RED','YELLOW','GREEN','WALK','DONT_WALK','UNKNOWN']) traffic_light_phase?:string; @IsOptional() @IsInt() @Min(1) lane?:number; @IsOptional() @IsInt() @Min(1) crossing_line?:number; @IsOptional() @IsIn(['LEFT','RIGHT','UP','DOWN']) crossing_direction?:string;
 @IsOptional() @ValidateNested() @Type(() => LaneChangeDto) lane_change?: LaneChangeDto;
 @IsDefined() @ValidateNested() @Type(() => Tracking) tracking!:Tracking; @IsDefined() @ValidateNested() @Type(() => Vehicle) vehicle!:Vehicle; @IsOptional() @ValidateNested() @Type(() => PlateDto) plate?:PlateDto; @IsOptional() @ValidateNested() @Type(() => Speed) speed?:Speed;
}
export class BatchDto { @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({each:true}) @Type(() => EventDto) events!:EventDto[]; }
export class LoginDto { @IsString() @IsNotEmpty() @MaxLength(256) username!:string; @IsString() @IsNotEmpty() @MaxLength(1024) password!:string; }
export class CameraDto {
  @Matches(/^[\w-]{1,100}$/) code!: string;
  @IsString() @IsNotEmpty() @MaxLength(2048) sourceUrl!: string;
  @IsString() @IsNotEmpty() @MaxLength(200) location!: string;
  @IsOptional() @IsNumber() @Min(0.01) speedLimitKmh?: number | null;
}

class LaneAreaDto {
  @Matches(/^[\w-]{1,48}$/) id!: string;
  @IsString() @IsNotEmpty() @MaxLength(48) name!: string;
  @IsArray() @ArrayMinSize(3) @ArrayMaxSize(12) points!: number[][];
}

class LaneRuleDto {
  @Matches(/^[\w-]{1,48}$/) fromLane!: string;
  @Matches(/^[\w-]{1,48}$/) toLane!: string;
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(2) segment!: number[][];
}

export class CalibrationDto {
  @IsArray() @ArrayMinSize(4) @ArrayMaxSize(4) imagePoints!: number[][];
  @IsArray() @ArrayMinSize(4) @ArrayMaxSize(4) worldPoints!: number[][];
  @IsOptional() @IsArray() @ArrayMinSize(2) @ArrayMaxSize(2) exitLine?: number[][];
  @IsOptional() @IsArray() @ArrayMaxSize(20) exitLines?: number[][][];
  @IsOptional() @IsArray() @ArrayMaxSize(20) signalRegions?: (number[] | null)[];
  @IsOptional() @IsArray() @ArrayMaxSize(20)
  @IsIn(['VEHICLE', 'PEDESTRIAN'], { each: true }) crossingTypes?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true })
  @Type(() => LaneAreaDto) lanes?: LaneAreaDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true })
  @Type(() => LaneRuleDto) laneRules?: LaneRuleDto[];
  @IsOptional() @IsBoolean() measureSpeed?: boolean;
}

export class CameraUpdateDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsNumber() @Min(0.01) speedLimitKmh?: number | null;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(200) location?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(2048) sourceUrl?: string;
}

export class WorkerStatusDto {
  @IsIn(['starting', 'processing', 'stalled', 'paused', 'stopped']) state!: string;
  @IsOptional() @IsNumber() @Min(0) fps?: number;
  @IsOptional() @IsInt() @Min(0) pending?: number;
}

export class DashboardUserDto {
  @Matches(/^[a-zA-Z0-9_.-]{1,64}$/) username!: string;
  @IsString() @Matches(/^[\s\S]{12,256}$/) password!: string;
  @IsIn(['ADMIN', 'VIEWER']) role!: string;
}

export class DashboardUserUpdateDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsIn(['ADMIN', 'VIEWER']) role?: string;
  @IsOptional() @IsString() @Matches(/^[\s\S]{12,256}$/) password?: string;
}

export class AlertEmailSettingsDto {
  @IsBoolean() enabled!: boolean;
  @IsString() @Matches(/^(?:[a-zA-Z0-9][a-zA-Z0-9.-]{0,252})?$/) host!: string;
  @IsInt() @Min(1) @Max(65535) port!: number;
  @IsBoolean() secure!: boolean;
  @IsString() @MaxLength(320) username!: string;
  @IsOptional() @IsString() @MaxLength(1024) password?: string;
  @IsOptional() @IsEmail() @MaxLength(320) sender?: string;
  @IsArray() @ArrayMaxSize(20) @IsEmail({}, { each: true }) recipients!: string[];
}
