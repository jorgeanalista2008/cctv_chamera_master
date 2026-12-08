import {
  Module,
  Injectable,
  OnModuleInit,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  NotFoundException,
  Controller,
  Post,
  Get,
  Put,
  Body,
  Param,
  Query,
  UseGuards,
  Req,
  Res,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { WebSocketGateway, WebSocketServer, OnGatewayConnection } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { PrismaClient, Prisma } from '@prisma/client';
import { randomBytes, scrypt, timingSafeEqual } from 'crypto';
import { EventEmitter } from 'events';
import { Response, Request } from 'express';
import { resolve, sep } from 'path';
import { BatchDto, CalibrationDto, CameraDto, LoginDto } from './dto';

const eq = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const CAMERA_ID_RE = /^[\w-]+$/;
const SIGNAL_PHASES = ['RED', 'YELLOW', 'GREEN', 'WALK', 'DONT_WALK', 'UNKNOWN'];

@Injectable()
class Db extends PrismaClient implements OnModuleInit {
  async onModuleInit() {
    const username = process.env.DASHBOARD_USER!;
    if (await this.dashboardUser.findUnique({ where: { username } })) return;

    const salt = randomBytes(16).toString('hex');
    const key = await derivePassword(process.env.DASHBOARD_PASSWORD!, salt);
    await this.dashboardUser.createMany({
      data: [{ username, passwordHash: salt + ':' + key.toString('hex') }],
      skipDuplicates: true,
    });
  }
}

function derivePassword(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

@Injectable()
class LiveStreamStore {
  private readonly cameras = new Map<
    string,
    { frame: Buffer; reference?: Buffer; signals?: { phases: string[]; updatedAt: number }; updatedAt: number; emitter: EventEmitter }
  >();

  private getOrCreate(cameraId: string) {
    let entry = this.cameras.get(cameraId);
    if (!entry) {
      const emitter = new EventEmitter();
      emitter.setMaxListeners(50);
      entry = { frame: Buffer.alloc(0), updatedAt: 0, emitter };
      this.cameras.set(cameraId, entry);
    }
    return entry;
  }

  /** Stores the latest JPEG frame for a camera and notifies active stream viewers. */
  push(cameraId: string, frame: Buffer) {
    const entry = this.getOrCreate(cameraId);
    entry.frame = frame;
    entry.updatedAt = Date.now();
    entry.emitter.emit('frame', frame);
  }

  pushReference(cameraId: string, frame: Buffer, phases: string[]) {
    const entry = this.getOrCreate(cameraId);
    entry.reference = frame;
    entry.signals = { phases, updatedAt: Date.now() };
  }

  getSignals(cameraId: string) {
    return this.cameras.get(cameraId)?.signals;
  }

  getReference(cameraId: string) {
    return this.cameras.get(cameraId)?.reference;
  }

  /** Returns the most recently received JPEG frame for a camera, if any. */
  getLatest(cameraId: string) {
    const entry = this.cameras.get(cameraId);
    if (!entry || entry.frame.length === 0) return undefined;
    return { frame: entry.frame, updatedAt: entry.updatedAt };
  }

  /** Subscribes to new JPEG frames for a camera and returns an unsubscribe callback. */
  subscribe(cameraId: string, listener: (frame: Buffer) => void) {
    const entry = this.getOrCreate(cameraId);
    entry.emitter.on('frame', listener);
    return () => {
      entry.emitter.off('frame', listener);
    };
  }
}

@Injectable()
class WorkerAuthGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const r = ctx.switchToHttp().getRequest<Request>();
    if (
      !eq(r.header('X-Worker-Id') || '', process.env.WORKER_ID || '') ||
      !eq(r.header('X-Worker-Token') || '', process.env.WORKER_TOKEN || '')
    ) {
      throw new UnauthorizedException();
    }
    return true;
  }
}

@Injectable()
class JwtAuthGuard implements CanActivate {
  constructor(private jwt: JwtService) {}
  canActivate(ctx: ExecutionContext) {
    const r = ctx.switchToHttp().getRequest<Request>();
    try {
      const payload = this.jwt.verify<{ scope?: string }>(
        (r.header('authorization') || '').replace(/^Bearer /, ''),
      );
      if (payload.scope === 'stream') throw new UnauthorizedException();
      return true;
    } catch {
      throw new UnauthorizedException();
    }
  }
}

@Injectable()
class StreamAuthGuard implements CanActivate {
  constructor(private jwt: JwtService) {}
  canActivate(ctx: ExecutionContext) {
    const r = ctx.switchToHttp().getRequest<Request>();
    const bearer = (r.header('authorization') || '').replace(/^Bearer /, '');
    const queryToken = typeof r.query.token === 'string' ? r.query.token : '';
    const token = bearer || queryToken;
    if (!token) throw new UnauthorizedException();
    try {
      this.jwt.verify(token);
      return true;
    } catch {
      throw new UnauthorizedException();
    }
  }
}

@WebSocketGateway({ cors: { origin: process.env.CORS_ORIGIN || 'http://localhost:3000' } })
class Gateway implements OnGatewayConnection {
  @WebSocketServer() server!: Server;
  constructor(private jwt: JwtService) {}
  handleConnection(client: Socket) {
    try {
      const payload = this.jwt.verify<{ scope?: string }>(client.handshake.auth.token);
      if (payload.scope === 'stream') client.disconnect(true);
    } catch {
      client.disconnect(true);
    }
  }
}

@Controller()
class Api {
  constructor(
    private db: Db,
    private jwt: JwtService,
    private gateway: Gateway,
    private streams: LiveStreamStore,
  ) {}

  @Post('auth/login')
  async login(@Body() body: LoginDto) {
    const user = await this.db.dashboardUser.findUnique({ where: { username: body.username } });
    const [salt, hash] = user?.passwordHash.split(':') ?? ['0'.repeat(32), '0'.repeat(128)];
    const candidate = await derivePassword(body.password, salt);
    if (!timingSafeEqual(candidate, Buffer.from(hash, 'hex')) || !user) {
      throw new UnauthorizedException();
    }
    return { access_token: this.jwt.sign({ sub: user.username }, { expiresIn: '8h' }) };
  }

  @Post('auth/stream-token')
  @UseGuards(JwtAuthGuard)
  streamToken() {
    return { stream_token: this.jwt.sign({ scope: 'stream' }, { expiresIn: '15m' }) };
  }

  @Post('telemetry/frames/:camera')
  @UseGuards(WorkerAuthGuard)
  pushFrame(@Param('camera') camera: string, @Req() req: Request) {
    if (!CAMERA_ID_RE.test(camera)) throw new BadRequestException('Invalid camera ID');
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new BadRequestException('Expected image/jpeg body');
    }
    if (req.query.reference === '1') {
      const phases = typeof req.query.phases === 'string' ? req.query.phases.split(',') : [];
      if (phases.length > 20 || phases.some((phase) => !SIGNAL_PHASES.includes(phase))) {
        throw new BadRequestException('Invalid signal phases');
      }
      this.streams.pushReference(camera, req.body, phases);
    } else {
      this.streams.push(camera, req.body);
    }
    return { ok: true };
  }

  @Get('stream/:camera')
  @UseGuards(StreamAuthGuard)
  stream(@Param('camera') camera: string, @Req() req: Request, @Res() res: Response) {
    if (!CAMERA_ID_RE.test(camera)) throw new BadRequestException('Invalid camera ID');
    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      Pragma: 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    const writeFrame = (frame: Buffer) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`);
      res.write(frame);
      res.write('\r\n');
    };

    const latest = this.streams.getLatest(camera);
    if (latest) writeFrame(latest.frame);

    const unsubscribe = this.streams.subscribe(camera, writeFrame);
    req.on('close', () => {
      unsubscribe();
      if (!res.writableEnded) res.end();
    });
  }

  @Get('stream/:camera/signals')
  @UseGuards(JwtAuthGuard)
  signals(@Param('camera') camera: string, @Res({ passthrough: true }) res: Response) {
    if (!CAMERA_ID_RE.test(camera)) throw new BadRequestException('Invalid camera ID');
    res.setHeader('Cache-Control', 'no-store');
    const signals = this.streams.getSignals(camera);
    const current = signals && Date.now() - signals.updatedAt < 12000;
    return { phases: current ? signals.phases : [], updatedAt: current ? signals.updatedAt : null };
  }

  @Get('stream/:camera/snapshot')
  @UseGuards(StreamAuthGuard)
  snapshot(
    @Param('camera') camera: string,
    @Query('reference') reference: string | undefined,
    @Res() res: Response,
  ) {
    if (!CAMERA_ID_RE.test(camera)) throw new BadRequestException('Invalid camera ID');
    const rawFrame = reference === '1' ? this.streams.getReference(camera) : undefined;
    const frame = rawFrame ?? this.streams.getLatest(camera)?.frame;
    if (!frame) throw new NotFoundException('No frame available for camera');
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.send(frame);
  }

  @Post('telemetry/events/batch')
  @UseGuards(WorkerAuthGuard)
  async batch(@Body() body: BatchDto, @Req() req: Request) {
    if (body.events.some((e) => e.worker_id !== req.header('X-Worker-Id'))) {
      throw new BadRequestException('worker_id mismatch');
    }
    for (const event of body.events) {
      const change = event.lane_change;
      if (change && (event.vehicle.type === 'PERSON' || change.from_lane === change.to_lane
        || !change.trajectory.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)))) {
        throw new BadRequestException('Invalid lane change');
      }
    }
    const results = [];
    for (const e of body.events) {
      try {
        const saved = await this.db.$transaction(async (tx) => {
          const p = e.plate?.text
            ? await tx.plate.upsert({
                where: { text: e.plate.text },
                create: { text: e.plate.text },
                update: {},
              })
            : null;
          const event = await tx.trafficEvent.create({
            data: {
              eventId: e.event_id,
              workerId: e.worker_id,
              intersectionId: e.intersection_id,
              cameraId: e.camera_id,
              sourceMode: e.source_mode,
              sourceFile: e.source_file,
              videoTimeSec: e.video_time_sec,
              capturedAt: new Date(e.captured_at),
              trafficLightPhase: e.traffic_light_phase,
              lane: e.lane,
              vehicleType: e.vehicle.type,
              speedKmh: e.speed?.value_kmh,
              plateId: p?.id,
              payload: JSON.parse(JSON.stringify(e)) as Prisma.InputJsonValue,
            },
          });
          const start = new Date(Math.floor(new Date(e.captured_at).getTime() / 60000) * 60000);
          const speed = e.speed?.value_kmh;
          await tx.trafficMetricWindow.upsert({
            where: {
              intersectionId_windowStart: {
                intersectionId: e.intersection_id,
                windowStart: start,
              },
            },
            create: {
              intersectionId: e.intersection_id,
              windowStart: start,
              count: 1,
              speedSum: speed ?? 0,
              speedCount: speed === undefined ? 0 : 1,
            },
            update: {
              count: { increment: 1 },
              speedSum: { increment: speed ?? 0 },
              speedCount: { increment: speed === undefined ? 0 : 1 },
            },
          });
          const limit = Number(process.env.SPEED_LIMIT_KMH || 60);
          if (speed !== undefined && speed > limit) {
            await tx.trafficAlert.create({
              data: {
                eventId: e.event_id,
                intersectionId: e.intersection_id,
                kind: 'SPEEDING',
                value: speed,
              },
            });
          }
          if (e.lane_change?.restricted && !(speed !== undefined && speed > limit)) {
            await tx.trafficAlert.create({
              data: { eventId: e.event_id, intersectionId: e.intersection_id, kind: 'LANE_CHANGE_REVIEW', value: 1 },
            });
          }
          return event;
        });
        this.gateway.server.emit('traffic.event', saved.payload);
        results.push({ event_id: e.event_id, status: 'created' });
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002' &&
          (await this.db.trafficEvent.findUnique({ where: { eventId: e.event_id } }))
        ) {
          results.push({ event_id: e.event_id, status: 'duplicate' });
        } else {
          throw err;
        }
      }
    }
    return { results };
  }

  @Get('events')
  @UseGuards(JwtAuthGuard)
  async events(
    @Query('plate') plate?: string,
    @Query('type') type?: string,
    @Query('minSpeed') minSpeed?: string,
    @Query('camera') camera?: string,
    @Query('phase') phase?: string,
    @Query('movement') movement?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const n = minSpeed === undefined ? undefined : Number(minSpeed);
    if (n !== undefined && (!Number.isFinite(n) || n < 0)) {
      throw new BadRequestException('Invalid minSpeed');
    }
    if (phase && !SIGNAL_PHASES.includes(phase)) {
      throw new BadRequestException('Invalid phase');
    }
    if (movement && !['lane-change', 'review'].includes(movement)) {
      throw new BadRequestException('Invalid movement filter');
    }
    const where: Prisma.TrafficEventWhereInput = {
      plate: plate?.trim() ? { text: { contains: plate.trim(), mode: 'insensitive' } } : undefined,
      vehicleType: type || undefined,
      cameraId: camera?.trim() || undefined,
      speedKmh: n === undefined ? undefined : { gte: n },
      trafficLightPhase: phase && phase !== 'UNKNOWN' ? phase : undefined,
      payload: movement ? {
        path: ['lane_change', 'restricted'],
        ...(movement === 'review' ? { equals: true } : { not: Prisma.AnyNull }),
      } : undefined,
      OR: phase === 'UNKNOWN' ? [{ trafficLightPhase: null }, { trafficLightPhase: 'UNKNOWN' }] : undefined,
    };
    const orderBy: Prisma.TrafficEventOrderByWithRelationInput[] = [
      { capturedAt: 'desc' }, { eventId: 'desc' },
    ];
    if (page === undefined && pageSize === undefined) {
      return this.db.trafficEvent.findMany({ where, orderBy, take: 100 });
    }

    const size = Number(pageSize ?? 20);
    const requested = Number(page ?? 1);
    if (!Number.isSafeInteger(requested) || requested < 1
      || !Number.isSafeInteger(size) || size < 1 || size > 100) {
      throw new BadRequestException('Invalid pagination');
    }
    return this.db.$transaction(async (tx) => {
      const total = await tx.trafficEvent.count({ where });
      const totalPages = Math.max(1, Math.ceil(total / size));
      const current = Math.min(requested, totalPages);
      const rows = await tx.trafficEvent.findMany({
        where, orderBy, skip: (current - 1) * size, take: size,
      });
      return { rows, total, page: current, totalPages };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  @Get('metrics')
  @UseGuards(JwtAuthGuard)
  async metrics(@Query('camera') camera?: string) {
    if (!camera) {
      return this.db.trafficMetricWindow.findMany({ orderBy: { windowStart: 'desc' }, take: 60 });
    }
    const totals = await this.db.trafficEvent.aggregate({
      where: { cameraId: camera, capturedAt: { gte: new Date(Date.now() - 3600000) } },
      _count: { _all: true, speedKmh: true },
      _sum: { speedKmh: true },
    });
    return [{ count: totals._count._all, speedCount: totals._count.speedKmh, speedSum: totals._sum.speedKmh ?? 0 }];
  }

  @Get('alerts')
  @UseGuards(JwtAuthGuard)
  alerts() {
    return this.db.trafficAlert.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
  }

  @Get('cameras')
  @UseGuards(JwtAuthGuard)
  async cameras() {
    const rows = await this.db.camera.findMany({ orderBy: { code: 'asc' } });
    return rows.map(({ code, location, sourceUrl }) => {
      const url = new URL(sourceUrl);
      const videoId = url.hostname === 'youtu.be' ? url.pathname.slice(1)
        : ['youtube.com', 'www.youtube.com'].includes(url.hostname) ? url.searchParams.get('v') : null;
      return {
        code, location,
        ...(videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId) && { youtubeId: videoId }),
      };
    });
  }

  @Post('cameras')
  @UseGuards(JwtAuthGuard)
  async registerCamera(@Body() dto: CameraDto) {
    const location = dto.location.trim();
    const sourceUrl = dto.sourceUrl.trim();
    if (!location) throw new BadRequestException('Camera location is required');
    try {
      const source = new URL(sourceUrl);
      if (!['rtsp:', 'rtsps:', 'http:', 'https:'].includes(source.protocol) || !source.hostname) {
        throw new Error('Invalid source');
      }
    } catch {
      throw new BadRequestException('Expected an RTSP or HTTP(S) camera URL');
    }
    try {
      return await this.db.camera.create({
        data: { code: dto.code, sourceUrl, location },
        select: { code: true, location: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Camera code already registered');
      }
      throw error;
    }
  }

  @Get('worker/cameras/:camera')
  @UseGuards(WorkerAuthGuard)
  async workerCamera(@Param('camera') camera: string) {
    const [source, calibration] = await Promise.all([
      this.db.camera.findUnique({ where: { code: camera } }),
      this.calibration(camera),
    ]);
    if (!source) throw new NotFoundException('Camera not registered');
    return { sourceUrl: source.sourceUrl, calibration };
  }

  @Get('calibrations/:camera')
  @UseGuards(JwtAuthGuard)
  async calibration(@Param('camera') camera: string) {
    const row = await this.db.calibration.findUnique({ where: { cameraId: camera } });
    if (!row) return null;
    const { settings, ...calibration } = row;
    return { ...calibration, ...(settings as Prisma.JsonObject | null) };
  }

  @Put('calibrations/:camera')
  @UseGuards(JwtAuthGuard)
  async saveCalibration(@Param('camera') camera: string, @Body() dto: CalibrationDto) {
    if (!CAMERA_ID_RE.test(camera) || camera.length > 100) {
      throw new BadRequestException('Invalid camera code');
    }
    const lines = dto.exitLines ?? (dto.exitLine ? [dto.exitLine] : []);
    const lanes = dto.lanes ?? [];
    const rules = dto.laneRules ?? [];
    if ((!lines.length && !lanes.length) || lines.some((line) => !Array.isArray(line) || line.length !== 2)) {
      throw new BadRequestException('Expected an exit line or a lane');
    }
    for (const points of [dto.imagePoints, dto.worldPoints, ...lines,
      ...lanes.map((lane) => lane.points), ...rules.map((rule) => rule.segment)]) {
      if (!points.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) {
        throw new BadRequestException('Expected pairs of finite coordinates');
      }
    }
    if (lines.some(([a, b]) => a[0] === b[0] && a[1] === b[1])) {
      throw new BadRequestException('Exit line endpoints must be distinct');
    }
    const regions = dto.signalRegions;
    if (regions && (regions.length !== lines.length || regions.some((r) =>
      r !== null && (!Array.isArray(r) || r.length !== 4 || !r.every(Number.isSafeInteger)
        || r[0] < 0 || r[1] < 0 || r[0] >= r[2] || r[1] >= r[3])))) {
      throw new BadRequestException('Expected a valid pixel rectangle or null for each exit line');
    }
    if (dto.crossingTypes && dto.crossingTypes.length !== lines.length) {
      throw new BadRequestException('Expected a crossing type per line');
    }
    const ids = new Set(lanes.map((lane) => lane.id));
    const names = new Set(lanes.map((lane) => lane.name.trim().toLowerCase()));
    if (ids.size !== lanes.length || names.size !== lanes.length || names.has('') || lanes.some(({ points }) =>
      new Set(points.map((point) => point.join(','))).size !== points.length
      || Math.abs(points.reduce((sum, [x, y], index) => {
        const [nextX, nextY] = points[(index + 1) % points.length];
        return sum + x * nextY - y * nextX;
      }, 0)) < 2)) {
      throw new BadRequestException('Expected distinct lane polygons and names');
    }
    if (rules.some(({ fromLane, toLane, segment: [a, b] }) =>
      !ids.has(fromLane) || !ids.has(toLane) || fromLane === toLane || (a[0] === b[0] && a[1] === b[1]))) {
      throw new BadRequestException('Expected a directed rule between two existing lanes and a valid segment');
    }
    const settings: Prisma.InputJsonObject = {
      ...(dto.exitLines && { exitLines: dto.exitLines }),
      ...(regions && { signalRegions: regions }),
      ...(dto.crossingTypes && { crossingTypes: dto.crossingTypes }),
      ...(dto.lanes && { lanes: lanes.map(({ id, name, points }) => ({ id, name: name.trim(), points })) }),
      ...(dto.laneRules && { laneRules: rules.map(({ fromLane, toLane, segment }) => ({ fromLane, toLane, segment })) }),
      ...(typeof dto.measureSpeed === 'boolean' && { measureSpeed: dto.measureSpeed }),
    };
    const data = {
      imagePoints: dto.imagePoints,
      worldPoints: dto.worldPoints,
      exitLine: lines[0] ?? Prisma.JsonNull,
      settings,
    };
    await this.db.calibration.upsert({
      where: { cameraId: camera },
      create: { cameraId: camera, ...data },
      update: data,
    });
    return this.calibration(camera);
  }

  @Get('evidences/:date/:intersection/:file')
  @UseGuards(JwtAuthGuard)
  evidence(
    @Param('date') date: string,
    @Param('intersection') intersection: string,
    @Param('file') file: string,
    @Res() res: Response,
  ) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !/^[\w-]+$/.test(intersection) ||
      !/^[\w.-]+\.jpg$/.test(file)
    ) {
      throw new BadRequestException();
    }
    const root = resolve(process.env.EVIDENCE_DIR || 'evidences');
    const path = resolve(root, date, intersection, file);
    if (!path.startsWith(root + sep)) throw new BadRequestException();
    return res.sendFile(path);
  }
}

@Module({
  imports: [JwtModule.register({ secret: process.env.JWT_SECRET })],
  controllers: [Api],
  providers: [Db, LiveStreamStore, WorkerAuthGuard, JwtAuthGuard, StreamAuthGuard, Gateway],
})
export class AppModule {}
