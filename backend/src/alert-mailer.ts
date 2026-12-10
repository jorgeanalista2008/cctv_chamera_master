import { BadGatewayException, BadRequestException, ConflictException, Logger } from '@nestjs/common';
import { AlertEmailSettings, PrismaClient } from '@prisma/client';
import { createTransport } from 'nodemailer';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { AlertEmailSettingsDto, EventDto } from './dto';

export class AlertMailer {
  private readonly logger = new Logger(AlertMailer.name);
  private readonly key = createHash('sha256')
    .update('cctv-smtp-settings\0' + (process.env.JWT_SECRET ?? '')).digest();
  private readonly envSettings = {
    host: process.env.SMTP_HOST ?? '',
    secure: process.env.SMTP_SECURE === 'true',
    port: Number(process.env.SMTP_PORT || (process.env.SMTP_SECURE === 'true' ? 465 : 587)),
    username: process.env.SMTP_USER ?? '',
    sender: process.env.ALERT_EMAIL_FROM ?? '',
    recipients: (process.env.ALERT_EMAIL_TO || '').split(',').map((value) => value.trim()).filter(Boolean),
  };
  private settings: Omit<AlertEmailSettings, 'id' | 'passwordCipher'> = {
    ...this.envSettings,
    enabled: Boolean(this.envSettings.host && this.envSettings.sender && this.envSettings.recipients.length),
  };
  private password = process.env.SMTP_PASSWORD ?? '';
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private testing = false;

  constructor(private readonly db: PrismaClient) {}

  async start() {
    const saved = await this.db.alertEmailSettings.findUnique({ where: { id: 1 } });
    if (saved) this.apply(saved);
    this.schedule();
  }

  private apply({ id, passwordCipher, ...settings }: AlertEmailSettings) {
    this.settings = settings;
    this.password = '';
    if (passwordCipher) {
      try {
        const [iv, tag, encrypted] = passwordCipher.split('.').map((part) => Buffer.from(part, 'base64'));
        const decoder = createDecipheriv('aes-256-gcm', this.key, iv);
        decoder.setAuthTag(tag);
        this.password = Buffer.concat([decoder.update(encrypted), decoder.final()]).toString('utf8');
      } catch {
        this.logger.warn('La contraseña SMTP guardada requiere volver a configurarse.');
      }
    }
  }

  view() {
    return { ...this.settings, hasPassword: Boolean(this.password) };
  }

  async update(body: AlertEmailSettingsDto) {
    const { password, ...values } = body;
    const settings = { ...values, sender: values.sender ?? '', recipients: [...new Set(values.recipients)] };
    const credential = password || (settings.host === this.settings.host &&
      settings.username === this.settings.username ? this.password : '');
    if (settings.enabled && (!settings.host || !settings.sender || !settings.recipients.length)) {
      throw new BadRequestException('Completa servidor, remitente y destinatarios para habilitar los avisos.');
    }
    if (settings.enabled && settings.username && !credential) {
      throw new BadRequestException('Ingresa la contraseña SMTP para el usuario indicado.');
    }
    let passwordCipher = null;
    if (settings.username && credential) {
      const iv = randomBytes(12);
      const encoder = createCipheriv('aes-256-gcm', this.key, iv);
      const encrypted = Buffer.concat([encoder.update(credential, 'utf8'), encoder.final()]);
      passwordCipher = [iv, encoder.getAuthTag(), encrypted].map((part) => part.toString('base64')).join('.');
    }
    const data = { ...settings, passwordCipher };
    const saved = await this.db.alertEmailSettings.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
    this.apply(saved);
    return this.view();
  }

  private transport() {
    const { host, port, secure, username } = this.settings;
    return createTransport({
      host, port, secure, requireTLS: !secure,
      auth: username ? { user: username, pass: this.password } : undefined,
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    });
  }

  async test() {
    const { host, sender, recipients, username } = this.settings;
    if (!host || !sender || !recipients.length || (username && !this.password)) {
      throw new BadRequestException('Guarda una configuración SMTP completa antes de enviar la prueba.');
    }
    if (this.testing) throw new ConflictException('Ya hay un envío de prueba en curso.');
    this.testing = true;
    try {
      const result = await this.transport().sendMail({
        from: sender, to: recipients, subject: 'CCTV · Prueba de correo',
        text: 'El servidor SMTP aceptó este mensaje de prueba del monitor CCTV.',
      });
      if (result.rejected.length) throw new Error('SMTP rejected recipients');
    } catch {
      throw new BadGatewayException('El servidor SMTP no aceptó la prueba para todos los destinatarios. Revisa conexión, cifrado y credenciales.');
    } finally {
      this.testing = false;
    }
    return { sent: true };
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  message(event: EventDto, reasons: string[]) {
    if (!this.settings.enabled || !reasons.length || event.source_mode === 'VIDEO_FILE') return null;
    return {
      eventId: event.event_id,
      subject: 'CCTV · Posible infracción para revisión',
      body: [
        'Se detectó un evento que requiere revisión.',
        'Cámara: ' + event.camera_id,
        'Intersección: ' + event.intersection_id,
        'Hora UTC: ' + new Date(event.captured_at).toISOString(),
        'Motivos: ' + reasons.join(', '),
        'Evento: ' + event.event_id,
        'Consulta el historial de la cámara en el panel CCTV.',
      ].join('\n'),
    };
  }

  private schedule() {
    if (this.stopped) return;
    this.timer = setTimeout(async () => {
      try {
        await this.deliver();
      } catch {
        this.logger.warn('No se pudo procesar la cola de correo.');
      } finally {
        this.schedule();
      }
    }, 5000);
    this.timer.unref();
  }

  private async deliver() {
    const { enabled, sender, recipients } = this.settings;
    if (!enabled) return;
    const transport = this.transport();
    const email = await this.db.alertEmail.findFirst({
      where: { sentAt: null, nextAttempt: { lte: new Date() } },
      orderBy: { nextAttempt: 'asc' },
    });
    if (!email) return;
    const nextAttempt = new Date(Date.now() + Math.min(3600, 60 * 2 ** Math.min(email.attempts, 6)) * 1000);
    const claim = await this.db.alertEmail.updateMany({
      where: { eventId: email.eventId, attempts: email.attempts, sentAt: null },
      data: { attempts: { increment: 1 }, nextAttempt },
    });
    if (!claim.count) return;
    try {
      await transport.sendMail({
        from: sender, to: recipients, subject: email.subject, text: email.body,
        messageId: '<' + email.eventId + '@cctv.local>',
      });
    } catch {
      this.logger.warn('Correo pendiente de reintento para evento ' + email.eventId);
      return;
    }
    await this.db.alertEmail.update({ where: { eventId: email.eventId }, data: { sentAt: new Date() } });
  }
}
