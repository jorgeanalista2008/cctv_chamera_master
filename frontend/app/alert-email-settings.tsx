'use client';

import { useEffect, useState, type FormEvent } from 'react';

type Settings = {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  sender: string;
  recipients: string[];
  hasPassword: boolean;
};

export default function AlertEmailSettings({ request }: {
  request: (path: string, options?: RequestInit) => Promise<unknown>;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    request('/settings/alert-email', { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setSettings(data as Settings); })
      .catch((cause: Error) => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [request]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('password') ?? '');
    const sender = String(fields.get('sender') ?? '').trim();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const updated = await request('/settings/alert-email', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: fields.has('enabled'),
          host: String(fields.get('host') ?? '').trim(),
          port: Number(fields.get('port')),
          secure: fields.get('secure') === 'tls',
          username: String(fields.get('username') ?? '').trim(),
          ...(sender ? { sender } : {}),
          ...(password ? { password } : {}),
          recipients: String(fields.get('recipients') ?? '').split(/[\n,;]+/).map((value) => value.trim()).filter(Boolean),
        }),
      }) as Settings;
      setSettings(updated);
      const passwordField = form.elements.namedItem('password') as HTMLInputElement;
      passwordField.value = '';
      setMessage('Configuración guardada.');
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await request('/settings/alert-email/test', { method: 'POST' });
      setMessage('El servidor SMTP aceptó el correo de prueba.');
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <section id="alertas-correo">
    <h2>Alertas por correo</h2>
    {settings ? <form className="camera-form" onSubmit={save}>
      <label><input name="enabled" type="checkbox" defaultChecked={settings.enabled} /> Enviar avisos de posibles infracciones</label>
      <label>Servidor SMTP<input name="host" defaultValue={settings.host} placeholder="smtp.ejemplo.com" maxLength={253} /></label>
      <label>Puerto<input name="port" type="number" defaultValue={settings.port} min={1} max={65535} required /></label>
      <label>Cifrado<select name="secure" defaultValue={settings.secure ? 'tls' : 'starttls'}>
        <option value="starttls">STARTTLS</option><option value="tls">TLS directo</option>
      </select></label>
      <label>Usuario SMTP<input name="username" defaultValue={settings.username} autoComplete="off" maxLength={320} /></label>
      <label>Contraseña SMTP<input name="password" type="password" autoComplete="new-password" maxLength={1024}
        placeholder={settings.hasPassword ? 'Guardada. Déjala vacía para conservarla' : undefined} /></label>
      <label>Remitente<input name="sender" type="email" defaultValue={settings.sender} maxLength={320} /></label>
      <label>Destinatarios<input name="recipients" defaultValue={settings.recipients.join(', ')}
        placeholder="Correos separados por comas" /></label>
      <div className="filters">
        <button disabled={busy}>Guardar configuración</button>
        <button className="secondary" type="button" disabled={busy || !settings.host || !settings.sender || !settings.recipients.length}
          onClick={() => void test()}>Enviar prueba con los datos guardados</button>
      </div>
    </form> : !error && <p>Cargando configuración…</p>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
