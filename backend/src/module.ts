import { Module, Injectable, CanActivate, ExecutionContext, UnauthorizedException, Controller, Post, Get, Put, Body, Param, Query, UseGuards, Req, Res, BadRequestException } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { WebSocketGateway, WebSocketServer, OnGatewayConnection } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { PrismaClient, Prisma } from '@prisma/client';
import { timingSafeEqual } from 'crypto';
import { Response, Request } from 'express';
import { resolve, sep } from 'path';
import { BatchDto, CalibrationDto, LoginDto } from './dto';
const eq=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length && timingSafeEqual(x,y)};
@Injectable() class Db extends PrismaClient {}
@Injectable() class WorkerAuthGuard implements CanActivate { canActivate(ctx:ExecutionContext) { const r=ctx.switchToHttp().getRequest<Request>(); if (!eq(r.header('X-Worker-Id')||'',process.env.WORKER_ID||'') || !eq(r.header('X-Worker-Token')||'',process.env.WORKER_TOKEN||'')) throw new UnauthorizedException(); return true; } }
@Injectable() class JwtAuthGuard implements CanActivate { constructor(private jwt:JwtService) {} canActivate(ctx:ExecutionContext) { const r=ctx.switchToHttp().getRequest<Request>(); try { this.jwt.verify((r.header('authorization')||'').replace(/^Bearer /,'')); return true; } catch { throw new UnauthorizedException(); } } }
@WebSocketGateway({cors:{origin:process.env.CORS_ORIGIN || 'http://localhost:3000'}}) class Gateway implements OnGatewayConnection { @WebSocketServer() server!:Server; constructor(private jwt:JwtService) {} handleConnection(client:Socket) { try {this.jwt.verify(client.handshake.auth.token);} catch {client.disconnect(true);} } }
@Controller() class Api {
 constructor(private db:Db, private jwt:JwtService, private gateway:Gateway) {}
 @Post('auth/login') login(@Body() body:LoginDto) { if (!eq(body.username,process.env.DASHBOARD_USER||'') || !eq(body.password,process.env.DASHBOARD_PASSWORD||'')) throw new UnauthorizedException(); return {access_token:this.jwt.sign({sub:body.username},{expiresIn:'8h'})}; }
 @Post('telemetry/events/batch') @UseGuards(WorkerAuthGuard) async batch(@Body() body:BatchDto, @Req() req:Request) {
  if(body.events.some(e=>e.worker_id!==req.header('X-Worker-Id'))) throw new BadRequestException('worker_id mismatch');
  const results=[];
  for(const e of body.events) {
   try {
    const saved=await this.db.$transaction(async tx=>{
     const p=e.plate?.text ? await tx.plate.upsert({where:{text:e.plate.text},create:{text:e.plate.text},update:{}}):null;
     const event=await tx.trafficEvent.create({data:{eventId:e.event_id,workerId:e.worker_id,intersectionId:e.intersection_id,cameraId:e.camera_id,sourceMode:e.source_mode,sourceFile:e.source_file,videoTimeSec:e.video_time_sec,capturedAt:new Date(e.captured_at),trafficLightPhase:e.traffic_light_phase,lane:e.lane,vehicleType:e.vehicle.type,speedKmh:e.speed?.value_kmh,plateId:p?.id,payload:JSON.parse(JSON.stringify(e)) as Prisma.InputJsonValue}});
     const start=new Date(Math.floor(new Date(e.captured_at).getTime()/60000)*60000); const speed=e.speed?.value_kmh;
     await tx.trafficMetricWindow.upsert({where:{intersectionId_windowStart:{intersectionId:e.intersection_id,windowStart:start}},create:{intersectionId:e.intersection_id,windowStart:start,count:1,speedSum:speed??0,speedCount:speed===undefined?0:1},update:{count:{increment:1},speedSum:{increment:speed??0},speedCount:{increment:speed===undefined?0:1}}});
     const limit=Number(process.env.SPEED_LIMIT_KMH||60); if(speed!==undefined && speed>limit) await tx.trafficAlert.create({data:{eventId:e.event_id,intersectionId:e.intersection_id,kind:'SPEEDING',value:speed}});
     return event;
    });
    this.gateway.server.emit('traffic.event',saved.payload); results.push({event_id:e.event_id,status:'created'});
   } catch(err) { if(err instanceof Prisma.PrismaClientKnownRequestError && err.code==='P2002' && await this.db.trafficEvent.findUnique({where:{eventId:e.event_id}})) results.push({event_id:e.event_id,status:'duplicate'}); else throw err; }
  } return {results};
 }
 @Get('events') @UseGuards(JwtAuthGuard) async events(@Query('plate') plate?:string,@Query('type') type?:string,@Query('minSpeed') minSpeed?:string) { const n=minSpeed===undefined?undefined:Number(minSpeed); if(n!==undefined && (!Number.isFinite(n)||n<0)) throw new BadRequestException('Invalid minSpeed'); return this.db.trafficEvent.findMany({where:{plate:plate?{text:{contains:plate.toUpperCase()}}:undefined,vehicleType:type||undefined,speedKmh:n===undefined?undefined:{gte:n}},orderBy:{capturedAt:'desc'},take:100}); }
 @Get('metrics') @UseGuards(JwtAuthGuard) metrics() {return this.db.trafficMetricWindow.findMany({orderBy:{windowStart:'desc'},take:60});}
 @Get('alerts') @UseGuards(JwtAuthGuard) alerts() {return this.db.trafficAlert.findMany({orderBy:{createdAt:'desc'},take:100});}
 @Get('calibrations/:camera') @UseGuards(JwtAuthGuard) calibration(@Param('camera') camera:string) {return this.db.calibration.findUnique({where:{cameraId:camera}});}
 @Put('calibrations/:camera') @UseGuards(JwtAuthGuard) async saveCalibration(@Param('camera') camera:string,@Body() dto:CalibrationDto) { for(const points of [dto.imagePoints,dto.worldPoints,dto.exitLine]) if(!points.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))) throw new BadRequestException('Expected pairs of finite coordinates'); const data={imagePoints:dto.imagePoints,worldPoints:dto.worldPoints,exitLine:dto.exitLine}; return this.db.calibration.upsert({where:{cameraId:camera},create:{cameraId:camera,...data},update:data}); }
 @Get('evidences/:date/:intersection/:file') @UseGuards(JwtAuthGuard) evidence(@Param('date') date:string,@Param('intersection') intersection:string,@Param('file') file:string,@Res() res:Response) { if(!/^\d{4}-\d{2}-\d{2}$/.test(date)|| !/^[\w-]+$/.test(intersection)|| !/^[\w.-]+\.jpg$/.test(file)) throw new BadRequestException(); const root=resolve(process.env.EVIDENCE_DIR||'evidences'), path=resolve(root,date,intersection,file); if(!path.startsWith(root+sep)) throw new BadRequestException(); return res.sendFile(path); }
}
@Module({imports:[JwtModule.register({secret:process.env.JWT_SECRET})],controllers:[Api],providers:[Db,WorkerAuthGuard,JwtAuthGuard,Gateway]}) export class AppModule {}
