import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsDefined, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from 'class-validator';
class Tracking { @IsInt() @Min(0) track_id!:number; @IsInt() @Min(1) frames_observed!:number; @IsDateString() entry_at!:string; @IsDateString() exit_at!:string; }
class Vehicle { @IsIn(['CAR','MOTORCYCLE','BUS','TRUCK','VAN','UNKNOWN']) type!:string; @IsNumber() @Min(0) @Max(1) confidence!:number; }
class PlateDto { @IsString() @MaxLength(32) text!:string; @IsString() @MaxLength(128) raw_text!:string; @IsNumber() @Min(0) @Max(1) confidence!:number; @IsBoolean() is_valid_format!:boolean; @IsOptional() @IsString() @MaxLength(512) snapshot_url?:string; }
class Speed { @IsNumber() @Min(0) value_kmh!:number; @IsIn(['homography']) method!:string; @IsNumber() @Min(0) distance_meters!:number; @IsNumber() @Min(0.001) elapsed_seconds!:number; @IsNumber() @Min(0) @Max(1) confidence!:number; }
export class EventDto {
 @IsUUID() event_id!:string; @IsString() @MaxLength(100) worker_id!:string; @IsString() @MaxLength(100) intersection_id!:string; @IsString() @MaxLength(100) camera_id!:string;
 @IsIn(['VIDEO_FILE','RTSP','YOUTUBE']) source_mode!:string; @IsOptional() @IsString() @MaxLength(255) source_file?:string; @IsOptional() @IsNumber() @Min(0) video_time_sec?:number; @IsDateString() captured_at!:string;
 @IsOptional() @IsIn(['RED','YELLOW','GREEN','UNKNOWN']) traffic_light_phase?:string; @IsOptional() @IsInt() @Min(1) lane?:number;
 @IsDefined() @ValidateNested() @Type(() => Tracking) tracking!:Tracking; @IsDefined() @ValidateNested() @Type(() => Vehicle) vehicle!:Vehicle; @IsOptional() @ValidateNested() @Type(() => PlateDto) plate?:PlateDto; @IsOptional() @ValidateNested() @Type(() => Speed) speed?:Speed;
}
export class BatchDto { @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({each:true}) @Type(() => EventDto) events!:EventDto[]; }
export class LoginDto { @IsString() username!:string; @IsString() password!:string; }
export class CalibrationDto { @IsArray() @ArrayMinSize(4) @ArrayMaxSize(4) imagePoints!:number[][]; @IsArray() @ArrayMinSize(4) @ArrayMaxSize(4) worldPoints!:number[][]; @IsArray() @ArrayMinSize(2) @ArrayMaxSize(2) exitLine!:number[][]; }
