import {
  Module,
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  NotFoundException,
  Controller,
  Post,
  Get,
  Put,
  Patch,
  ForbiddenException,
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
import { AlertEmailSettingsDto, BatchDto, CalibrationDto, CameraDto, CameraUpdateDto, DashboardUserDto,
  DashboardUserUpdateDto, LoginDto, WorkerStatusDto } from './dto';
import { AlertMailer } from './alert-mailer';

type Session = { sub: string; version: number; scope?: string };
type DashboardRequest = Request & { account: { username: string; role: string; sessionVersion: number } };

async function activeAccount(db: Db, session: Session) {
  if (!session.sub || !Number.isInteger(session.version)) return null;
  const user = await db.dashboardUser.findUnique({ where: { username: session.sub } });
  return user?.enabled && user.sessionVersion === session.version ? user : null;
}

function requireAdmin(req: DashboardRequest) {
  if (req.account.role !== 'ADMIN') throw new ForbiddenException();
}

function validateSource(value: string) {
  const sourceUrl = value.trim();
  try {
    const source = new URL(sourceUrl);
    if (!['rtsp:', 'rtsps:', 'http:', 'https:'].includes(source.protocol) || !source.hostname) throw new Error();
  } catch {
    throw new BadRequestException('La fuente debe ser una URL RTSP o HTTP(S).');
  }
  return sourceUrl;
}

async function passwordHash(password: string) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + (await derivePassword(password, salt)).toString('hex');
}

const accountFields = { username: true, role: true, enabled: true } as const;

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

    await this.dashboardUser.createMany({
      data: [{ username, passwordHash: await passwordHash(process.env.DASHBOARD_PASSWORD!) }],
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
  readonly paused = new Set<string>();
  readonly workers = new Map<string, WorkerStatusDto & { updatedAt: number }>();

  clear(camera: string) {
    const entry = this.cameras.get(camera);
    if (!entry) return;
    entry.frame = Buffer.alloc(0);
    entry.reference = undefined;
    entry.signals = undefined;
  }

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

  lastFrameAt(cameraId: string) {
    return this.cameras.get(cameraId)?.updatedAt || null;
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
  constructor(private jwt: JwtService, private db: Db) {}
  async canActivate(ctx: ExecutionContext) {
    const r = ctx.switchToHttp().getRequest<DashboardRequest>();
    try {
      const session = this.jwt.verify<Session>(
        (r.header('authorization') || '').replace(/^Bearer /, ''),
      );
      if (session.scope === 'stream') throw new UnauthorizedException();
      const account = await activeAccount(this.db, session);
      if (!account) throw new UnauthorizedException();
      r.account = account;
      return true;
    } catch {
      throw new UnauthorizedException();
    }
  }
}

@Injectable()
class StreamAuthGuard implements CanActivate {
  constructor(private jwt: JwtService, private db: Db) {}
  async canActivate(ctx: ExecutionContext) {
    const r = ctx.switchToHttp().getRequest<Request & { streamSession: Session; streamExpires: number }>();
    try {
      const bearer = (r.header('authorization') || '').replace(/^Bearer /, '');
      const queryToken = typeof r.query.token === 'string' ? r.query.token : '';
      const session = this.jwt.verify<Session & { exp: number }>(bearer || queryToken);
      if (!await activeAccount(this.db, session)) throw new UnauthorizedException();
      r.streamSession = session;
      r.streamExpires = session.exp * 1000;
      return true;
    } catch {
      throw new UnauthorizedException();
    }
  }
}

@WebSocketGateway({ cors: { origin: process.env.CORS_ORIGIN || 'http://localhost:3000' } })
class Gateway implements OnGatewayConnection {
  @WebSocketServer() server!: Server;
  constructor(private jwt: JwtService, private db: Db) {}
  async handleConnection(client: Socket) {
    try {
      const payload = this.jwt.verify<Session & { exp: number }>(client.handshake.auth.token);
      if (payload.scope === 'stream' || !await activeAccount(this.db, payload)) {
        client.disconnect(true);
        return;
      }
      await client.join('dashboard');
      const timer = setInterval(async () => {
        try {
          if (Date.now() < payload.exp * 1000 && await activeAccount(this.db, payload)) return;
        } catch {
          // Close the connection if the session cannot be verified.
        }
        client.disconnect(true);
      }, 10000);
      client.once('disconnect', () => clearInterval(timer));
      if (!client.connected) clearInterval(timer);
    } catch {
      client.disconnect(true);
    }
  }
}

function cameraSpeedLimit(speedLimitKmh?: number | null) {
  return speedLimitKmh ?? Number(process.env.SPEED_LIMIT_KMH || 60);
}

@Controller()
class Api implements OnModuleInit, OnModuleDestroy {
  private readonly mailer: AlertMailer;
  constructor(
    private db: Db,
    private jwt: JwtService,
    private gateway: Gateway,
    private streams: LiveStreamStore,
  ) {
    this.mailer = new AlertMailer(db);
  }

  async onModuleInit() {
    const paused = await this.db.camera.findMany({ where: { enabled: false }, select: { code: true } });
    for (const { code } of paused) this.streams.paused.add(code);
    await this.mailer.start();
  }

  onModuleDestroy() {
    this.mailer.stop();
  }

  @Post('auth/login')
  async login(@Body() body: LoginDto) {
    const user = await this.db.dashboardUser.findUnique({ where: { username: body.username } });
    const [salt, hash] = user?.passwordHash.split(':') ?? ['0'.repeat(32), '0'.repeat(128)];
    const candidate = await derivePassword(body.password, salt);
    if (!timingSafeEqual(candidate, Buffer.from(hash, 'hex')) || !user?.enabled) {
      throw new UnauthorizedException();
    }
    return { access_token: this.jwt.sign({ sub: user.username, version: user.sessionVersion }, { expiresIn: '8h' }) };
  }

  @Post('auth/stream-token')
  @UseGuards(JwtAuthGuard)
  streamToken(@Req() req: DashboardRequest) {
    return { stream_token: this.jwt.sign({
      scope: 'stream', sub: req.account.username, version: req.account.sessionVersion,
    }, { expiresIn: '15m' }) };
  }

  @Get('auth/me')
  @UseGuards(JwtAuthGuard)
  me(@Req() req: DashboardRequest) {
    return { username: req.account.username, role: req.account.role };
  }

  @Get('settings/alert-email')
  @UseGuards(JwtAuthGuard)
  alertEmailSettings(@Req() req: DashboardRequest) {
    requireAdmin(req);
    return this.mailer.view();
  }

  @Put('settings/alert-email')
  @UseGuards(JwtAuthGuard)
  updateAlertEmail(@Req() req: DashboardRequest, @Body() body: AlertEmailSettingsDto) {
    requireAdmin(req);
    return this.mailer.update(body);
  }

  @Post('settings/alert-email/test')
  @UseGuards(JwtAuthGuard)
  testAlertEmail(@Req() req: DashboardRequest) {
    requireAdmin(req);
    return this.mailer.test();
  }

  @Get('users')
  @UseGuards(JwtAuthGuard)
  users(@Req() req: DashboardRequest) {
    requireAdmin(req);
    return this.db.dashboardUser.findMany({ select: accountFields, orderBy: { username: 'asc' } });
  }

  @Post('users')
  @UseGuards(JwtAuthGuard)
  async createUser(@Req() req: DashboardRequest, @Body() body: DashboardUserDto) {
    requireAdmin(req);
    try {
      return await this.db.dashboardUser.create({
        data: { username: body.username, role: body.role, passwordHash: await passwordHash(body.password) },
        select: accountFields,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('El usuario ya existe.');
      }
      throw error;
    }
  }

  @Patch('users/:username')
  @UseGuards(JwtAuthGuard)
  async updateUser(@Req() req: DashboardRequest, @Param('username') username: string,
                   @Body() body: DashboardUserUpdateDto) {
    requireAdmin(req);
    if ((username === req.account.username || username === process.env.DASHBOARD_USER)
        && (body.enabled === false || body.role === 'VIEWER')) {
      throw new BadRequestException('La cuenta inicial y tu propia cuenta deben conservar acceso de administrador.');
    }
    try {
      return await this.db.dashboardUser.update({
        where: { username },
        data: {
          enabled: body.enabled ?? undefined, role: body.role ?? undefined,
          passwordHash: body.password ? await passwordHash(body.password) : undefined,
          sessionVersion: { increment: 1 },
        },
        select: accountFields,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new NotFoundException('Usuario no encontrado.');
      }
      throw error;
    }
  }

  @Post('telemetry/frames/:camera')
  @UseGuards(WorkerAuthGuard)
  pushFrame(@Param('camera') camera: string, @Req() req: Request) {
    if (!CAMERA_ID_RE.test(camera)) throw new BadRequestException('Invalid camera ID');
    if (this.streams.paused.has(camera)) return { ok: false };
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
  stream(@Param('camera') camera: string, @Req() req: Request & { streamSession: Session; streamExpires: number }, @Res() res: Response) {
    if (!CAMERA_ID_RE.test(camera)) throw new BadRequestException('Invalid camera ID');
    if (this.streams.paused.has(camera)) throw new NotFoundException('Camera paused');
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
    const timer = setInterval(async () => {
      try {
        if (!this.streams.paused.has(camera) && Date.now() < req.streamExpires && await activeAccount(this.db, req.streamSession)) return;
      } catch {
        // Close the stream if the session cannot be verified.
      }
      res.end();
    }, 10000);
    res.on('close', () => {
      clearInterval(timer);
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
          const camera = speed === undefined ? null : await tx.camera.findUnique({
            where: { code: e.camera_id },
            select: { speedLimitKmh: true },
          });
          const limit = cameraSpeedLimit(camera?.speedLimitKmh);
          const speeding = speed !== undefined && speed > limit;
          const restricted = e.lane_change?.restricted;
          const red = e.vehicle.type !== 'PERSON' && e.crossing_line && e.traffic_light_phase === 'RED';
          const kind = speeding ? 'SPEEDING' : restricted ? 'LANE_CHANGE_REVIEW' : red ? 'RED_LIGHT_REVIEW' : null;
          if (kind) {
            await tx.trafficAlert.create({
              data: { eventId: e.event_id, intersectionId: e.intersection_id, kind, value: speeding ? speed : 1 },
            });
            const reasons = [];
            if (speeding) reasons.push('velocidad estimada ' + speed.toFixed(1) + ' km/h (límite ' + limit + ')');
            if (restricted) reasons.push('cambio de carril restringido');
            if (red) reasons.push('cruce con fase roja observada');
            const email = this.mailer.message(e, reasons);
            if (email) await tx.alertEmail.create({ data: email });
          }
          return event;
        });
        this.gateway.server.to('dashboard').emit('traffic.event', saved.payload);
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
    @Query('violation') violation?: string,
    @Query('from') from?: string,
    @Query('before') before?: string,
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
    if (violation !== undefined && violation !== 'speeding') {
      throw new BadRequestException('Invalid violation filter');
    }
    const start = this.historyDate(from);
    const end = this.historyDate(before);
    if (start && end && start >= end) {
      throw new BadRequestException('El inicio del rango debe ser anterior al final.');
    }
    const where: Prisma.TrafficEventWhereInput = {
      plate: plate?.trim() ? { text: { contains: plate.trim(), mode: 'insensitive' } } : undefined,
      alert: violation === 'speeding' ? { is: { kind: 'SPEEDING' } } : undefined,
      vehicleType: type || undefined,
      cameraId: camera?.trim() || undefined,
      capturedAt: start || end ? { gte: start, lt: end } : undefined,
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

  private historyDate(value?: string) {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
      throw new BadRequestException('La fecha debe estar en formato ISO UTC.');
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime()) || date.toISOString() !== value) {
      throw new BadRequestException('Fecha u hora inválida.');
    }
    return date;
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
  async alerts() {
    const alerts = await this.db.trafficAlert.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    if (alerts.length === 0) return alerts;
    const events = await this.db.trafficEvent.findMany({
      where: { eventId: { in: alerts.map(({ eventId }) => eventId) } },
      select: { eventId: true, payload: true },
    });
    const plates = new Map(events.map(({ eventId, payload }) => [
      eventId, (payload as Prisma.JsonObject | null)?.plate ?? null,
    ]));
    return alerts.map((alert) => ({ ...alert, plate: plates.get(alert.eventId) ?? null }));
  }

  @Get('cameras')
  @UseGuards(JwtAuthGuard)
  async cameras() {
    const [rows, events] = await Promise.all([
      this.db.camera.findMany({ orderBy: { code: 'asc' } }),
      this.db.trafficEvent.groupBy({ by: ['cameraId'], _max: { createdAt: true } }),
    ]);
    const lastEvents = new Map(events.map((event) => [event.cameraId, event._max.createdAt]));
    return rows.map(({ code, location, sourceUrl, enabled, speedLimitKmh }) => {
      const url = new URL(sourceUrl);
      const videoId = url.hostname === 'youtu.be' ? url.pathname.slice(1)
        : ['youtube.com', 'www.youtube.com'].includes(url.hostname) ? url.searchParams.get('v') : null;
      const worker = this.streams.workers.get(code);
      const fresh = worker && Date.now() - worker.updatedAt < 20000;
      const lastFrameAt = this.streams.lastFrameAt(code);
      const state = !enabled ? (fresh && worker.state !== 'paused' ? 'pausing' : 'paused')
        : !fresh ? 'offline' : worker.state === 'paused' ? 'starting' : worker.state;
      return {
        code, location, enabled, speedLimitKmh, state, lastFrameAt, lastWorkerAt: worker?.updatedAt ?? null,
        lastEventAt: lastEvents.get(code) ?? null,
        fps: fresh && state === 'processing' ? worker.fps ?? null : null,
        pending: worker?.pending ?? null,
        ...(videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId) && { youtubeId: videoId }),
      };
    });
  }

  @Post('cameras')
  @UseGuards(JwtAuthGuard)
  async registerCamera(@Req() req: DashboardRequest, @Body() dto: CameraDto) {
    requireAdmin(req);
    const location = dto.location.trim();
    if (!location) throw new BadRequestException('Location is required');
    const sourceUrl = validateSource(dto.sourceUrl);
    try {
      return await this.db.camera.create({
        data: { code: dto.code, sourceUrl, location, speedLimitKmh: dto.speedLimitKmh },
        select: { code: true, location: true, enabled: true, speedLimitKmh: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Camera code already registered');
      }
      throw error;
    }
  }

  @Patch('cameras/:camera')
  @UseGuards(JwtAuthGuard)
  async updateCamera(@Req() req: DashboardRequest, @Param('camera') camera: string,
                     @Body() body: CameraUpdateDto) {
    requireAdmin(req);
    const location = body.location?.trim();
    if (location === '') throw new BadRequestException('Location is required');
    try {
      const updated = await this.db.camera.update({
        where: { code: camera },
        data: {
          location, enabled: body.enabled ?? undefined, speedLimitKmh: body.speedLimitKmh,
          sourceUrl: body.sourceUrl ? validateSource(body.sourceUrl) : undefined,
          sourceRevision: body.sourceUrl ? { increment: 1 } : undefined,
        },
        select: { code: true, location: true, enabled: true, speedLimitKmh: true },
      });
      if (body.enabled === false) this.streams.paused.add(camera);
      if (body.enabled === true) this.streams.paused.delete(camera);
      if (body.enabled === false || body.sourceUrl) this.streams.clear(camera);
      return updated;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new NotFoundException('Cámara no encontrada.');
      }
      throw error;
    }
  }

  @Post('worker/cameras/:camera/status')
  @UseGuards(WorkerAuthGuard)
  async workerStatus(@Param('camera') camera: string, @Body() body: WorkerStatusDto) {
    const source = await this.db.camera.findUnique({
      where: { code: camera }, select: { enabled: true, sourceRevision: true, speedLimitKmh: true },
    });
    if (!source) throw new NotFoundException('Camera not registered');
    this.streams.workers.set(camera, { ...body, updatedAt: Date.now() });
    return { ...source, speedLimitKmh: cameraSpeedLimit(source.speedLimitKmh) };
  }

  @Get('worker/cameras/:camera')
  @UseGuards(WorkerAuthGuard)
  async workerCamera(@Param('camera') camera: string) {
    const [source, calibration] = await Promise.all([
      this.db.camera.findUnique({ where: { code: camera } }),
      this.calibration(camera),
    ]);
    if (!source) throw new NotFoundException('Camera not registered');
    return {
      sourceUrl: source.sourceUrl, enabled: source.enabled, calibration,
      speedLimitKmh: cameraSpeedLimit(source.speedLimitKmh),
    };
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
  async saveCalibration(@Req() req: DashboardRequest, @Param('camera') camera: string, @Body() dto: CalibrationDto) {
    requireAdmin(req);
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
