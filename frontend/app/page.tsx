'use client';
import { useCallback, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import CameraCalibrator, { type CameraCalibration } from './camera-calibrator';

const phaseLabels = {
  RED: 'Cruce en rojo',
  YELLOW: 'Amarillo',
  GREEN: 'Verde',
  WALK: 'Paso peatonal',
  DONT_WALK: 'No pasar',
  UNKNOWN: 'Fase desconocida',
};

const directionLabels = { LEFT: '← Izquierda', RIGHT: '→ Derecha', UP: '↑ Arriba', DOWN: '↓ Abajo' };

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const SESSION_KEY = 'traffic.dashboard.session';
const CAMERA_KEY = 'traffic.dashboard.camera';

function readTabValue(key: string) {
  try {
    return sessionStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeTabValue(key: string, value: string) {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    // The current page can still operate when browser storage is unavailable.
  }
}

function currentSession() {
  const saved = readTabValue(SESSION_KEY);
  try {
    const segment = saved.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(segment));
    if (typeof exp === 'number' && exp * 1000 > Date.now()) return saved;
  } catch {
    // Invalid tokens are handled like expired tokens.
  }
  writeTabValue(SESSION_KEY, '');
  return '';
}

type Event = {
  event_id: string;
  captured_at: string;
  intersection_id: string;
  camera_id: string;
  crossing_line?: number;
  lane_change?: { from_lane: string; to_lane: string; restricted: boolean; snapshot_url?: string };
  crossing_direction?: keyof typeof directionLabels;
  source_mode?: string;
  source_file?: string;
  video_time_sec?: number;
  vehicle: { type: string };
  plate?: { text: string; snapshot_url?: string };
  speed?: { value_kmh: number };
  traffic_light_phase?: keyof typeof phaseLabels;
};
type Row = { payload: Event };
type Camera = { code: string; location: string; youtubeId?: string };
type EventPage = { rows: Row[]; total: number; page: number; totalPages: number };
type Metric = { count: number; speedSum: number; speedCount: number };

function Snapshot({ path, token, alt = 'Recorte de matrícula' }: { path: string; token: string; alt?: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = '';
    setUrl('');
    fetch(API + path, { headers: { Authorization: 'Bearer ' + token }, signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error();
        return response.blob();
      })
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, token]);
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" aria-label={'Abrir ' + alt.toLowerCase()}>
      <img src={url} alt={alt} />
    </a>
  ) : null;
}

export default function Home() {
  const [token, setToken] = useState('');
  const [sessionReady, setSessionReady] = useState(false);
  const [streamToken, setStreamToken] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [history, setHistory] = useState<EventPage>({ rows: [], total: 0, page: 1, totalPages: 1 });
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [phase, setPhase] = useState('');
  const [movement, setMovement] = useState('');
  const [revision, setRevision] = useState(0);
  const events = history.rows.map((row) => row.payload);
  const [metrics, setMetrics] = useState<Metric[]>([]);
  const [plate, setPlate] = useState('');
  const [type, setType] = useState('');
  const [minSpeed, setMinSpeed] = useState('');
  const [error, setError] = useState('');
  const [camera, setCamera] = useState('cam-01');
  const [viewMode, setViewMode] = useState<'annotated' | 'youtube'>('annotated');
  const [streamStatus, setStreamStatus] = useState<'waiting' | 'live'>('waiting');
  const [streamKey, setStreamKey] = useState(0);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [cameraCode, setCameraCode] = useState('');
  const [cameraUrl, setCameraUrl] = useState('');
  const [cameraLocation, setCameraLocation] = useState('');
  const [cameraError, setCameraError] = useState('');
  const [registeringCamera, setRegisteringCamera] = useState(false);
  const [calibration, setCalibration] = useState<CameraCalibration | null>(null);
  const [calibrationBusy, setCalibrationBusy] = useState(true);
  const [cameraActions, setCameraActions] = useState<string[]>([]);
  const [calibrationError, setCalibrationError] = useState('');
  const [recentEvents, setRecentEvents] = useState<Event[]>([]);

  useEffect(() => {
    setToken(currentSession());
    const savedCamera = readTabValue(CAMERA_KEY);
    if (savedCamera) setCamera(savedCamera);
    setSessionReady(true);
  }, []);

  const signOut = useCallback((message = '') => {
    writeTabValue(SESSION_KEY, '');
    setToken('');
    setStreamToken('');
    setShowPassword(false);
    setError(message);
  }, []);

  const request = useCallback(
    async (path: string, options: RequestInit = {}) => {
      const r = await fetch(API + '/api/v1' + path, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token,
          ...options.headers,
        },
      });
      if (!r.ok) {
        if (r.status === 401 && !options.signal?.aborted && readTabValue(SESSION_KEY) === token) {
          signOut('La sesión venció. Inicia sesión de nuevo.');
        }
        const body = await r.json().catch(() => null);
        throw Error(body?.message || `Error ${r.status}`);
      }
      const body = await r.text();
      return body ? JSON.parse(body) : null;
    },
    [token, signOut],
  );

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    request('/cameras', { signal: controller.signal })
      .then((items: Camera[]) => {
        if (controller.signal.aborted) return;
        setCameras(items);
        setCamera((previous) => items.some((item) => item.code === previous)
          ? previous : (items[0]?.code ?? previous));
      })
      .catch(() => {
        if (!controller.signal.aborted) setCameraError('No se pudo cargar el registro de cámaras.');
      });
    return () => controller.abort();
  }, [request, token]);

  useEffect(() => {
    if (!token || !camera) return;
    const controller = new AbortController();
    setCalibration(null);
    setCalibrationBusy(true);
    setCalibrationError('');
    request('/calibrations/' + encodeURIComponent(camera), { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setCameraActions(data ? [
          ...((data.exitLines?.length || data.exitLine) ? ['Registrar cruces'] : []),
          ...(data.lanes?.length ? ['Monitorear carriles'] : []),
          ...(data.crossingTypes?.includes('PEDESTRIAN') ? ['Contar peatones'] : []),
          ...(data.measureSpeed !== false ? ['Estimar velocidad'] : []),
          ...(data.signalRegions?.some(Boolean) ? ['Leer semáforo'] : []),
        ] : []);
        if (!data) return;
        setCalibration(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCalibrationError('No se pudo cargar la calibración.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setCalibrationBusy(false);
      });
    return () => controller.abort();
  }, [request, token, camera]);

  useEffect(() => {
    if (!token || !camera) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ camera, page: '1', pageSize: '6' });
    request('/events?' + params, { signal: controller.signal })
      .then((data: EventPage) => {
        if (!controller.signal.aborted) setRecentEvents(data.rows.map((row) => row.payload));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [request, token, camera, revision]);

  function selectCamera(code: string) {
    setCamera(code);
    writeTabValue(CAMERA_KEY, code);
    setStreamStatus('waiting');
    setRecentEvents([]);
    setHistory({ rows: [], total: 0, page: 1, totalPages: 1 });
    setMetrics([]);
    setCameraActions([]);
    setViewMode('annotated');
    setPage(1);
  }

  async function registerCamera(e: React.FormEvent) {
    e.preventDefault();
    if (registeringCamera) return;
    setRegisteringCamera(true);
    setCameraError('');
    try {
      const item: Camera = await request('/cameras', {
        method: 'POST',
        body: JSON.stringify({ code: cameraCode.trim(), sourceUrl: cameraUrl, location: cameraLocation }),
      });
      setCameras((items) => [...items, item].sort((a, b) => a.code.localeCompare(b.code)));
      selectCamera(item.code);
      setCameraCode('');
      setCameraUrl('');
      setCameraLocation('');
    } catch (error) {
      setCameraError((error as Error).message);
    } finally {
      setRegisteringCamera(false);
    }
  }

  const fetchStreamToken = useCallback(async () => {
    try {
      const data = await request('/auth/stream-token', { method: 'POST' });
      setStreamToken(data.stream_token);
    } catch {
      setStreamToken('');
    }
  }, [request]);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    setHistoryLoading(true);
    setHistoryError('');
    const timer = setTimeout(async () => {
      const q = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (plate.trim()) q.set('plate', plate.trim());
      if (type) q.set('type', type);
      if (minSpeed) q.set('minSpeed', minSpeed);
      q.set('camera', camera);
      if (phase) q.set('phase', phase);
      if (movement) q.set('movement', movement);
      try {
        const data = await request('/events?' + q, { signal: controller.signal });
        if (!controller.signal.aborted) setHistory(data);
      } catch {
        if (!controller.signal.aborted) setHistoryError('No se pudo cargar el historial.');
      } finally {
        if (!controller.signal.aborted) setHistoryLoading(false);
      }
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [token, request, plate, type, minSpeed, camera, phase, movement, page, pageSize, revision]);

  useEffect(() => {
    if (!token) return;
    void fetchStreamToken();
    const timer = setInterval(() => void fetchStreamToken(), 10 * 60 * 1000);
    const socket = io(API, { auth: { token } });
    let pending: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (pending) return;
      pending = setTimeout(() => {
        pending = undefined;
        setRevision((value) => value + 1);

      }, 500);
    };
    socket.on('connect', refresh);
    socket.on('traffic.event', refresh);
    refresh();
    return () => {
      clearInterval(timer);
      clearTimeout(pending);
      socket.disconnect();
    };
  }, [token, request, fetchStreamToken]);

  useEffect(() => {
    if (!token || !camera) return;
    const controller = new AbortController();
    request('/metrics?camera=' + encodeURIComponent(camera), { signal: controller.signal })
      .then((data: Metric[]) => {
        if (!controller.signal.aborted) setMetrics(data);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [token, camera, request, revision]);

  async function login(e: React.FormEvent) {
    e.preventDefault();
    if (signingIn) return;
    setSigningIn(true);
    setError('');
    try {
      const r = await fetch(API + '/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      if (r.status === 401) throw Error('Usuario o contraseña incorrectos.');
      if (!r.ok) throw Error('No se pudo iniciar sesión.');
      const accessToken = (await r.json()).access_token;
      writeTabValue(SESSION_KEY, accessToken);
      setToken(accessToken);
      setPassword('');
      setShowPassword(false);
      setError('');
    } catch (e) {
      setError(e instanceof TypeError ? 'No se pudo conectar con el servidor.' : (e as Error).message);
    } finally {
      setSigningIn(false);
    }
  }

  if (!sessionReady) return <main className="login-page" aria-busy="true" />;

  if (!token) {
    return (
      <main className="login-page">
        <section className="login-card" aria-labelledby="login-title">
          <span className="brand-symbol" aria-hidden="true"><i /><i /><i /></span>
          <h1 id="login-title">Monitor de tráfico</h1>
          <form onSubmit={login}>
            <label htmlFor="username">Usuario</label>
            <input id="username" name="username" autoComplete="username" required maxLength={256}
              value={username} onChange={(e) => setUsername(e.target.value)} />
            <label htmlFor="password">Contraseña</label>
            <div className="login-password">
              <input id="password" name="password" type={showPassword ? 'text' : 'password'}
                autoComplete="current-password" required maxLength={1024} value={password}
                onChange={(e) => setPassword(e.target.value)} />
              <button type="button" className="login-password-toggle" aria-controls="password"
                onClick={() => setShowPassword((value) => !value)}>
                {showPassword ? 'Ocultar' : 'Mostrar'}
              </button>
            </div>
            {error && <p className="login-error" role="alert">{error}</p>}
            <button className="login-submit" disabled={signingIn}>
              {signingIn ? 'Ingresando…' : 'Iniciar sesión'}
            </button>
          </form>
        </section>
      </main>
    );
  }

  const total = metrics.reduce((a, m) => a + m.count, 0);
  const sum = metrics.reduce((a, m) => a + m.speedSum, 0);
  const n = metrics.reduce((a, m) => a + m.speedCount, 0);
  const selectedCamera = cameras.find((item) => item.code === camera);
  const referenceId = selectedCamera?.youtubeId ?? (camera === 'cam-01' ? '_0wPODlF9wU' : undefined);
  const streamUrl =
    streamToken && camera
      ? `${API}/api/v1/stream/${encodeURIComponent(camera)}?token=${encodeURIComponent(streamToken)}&v=${streamKey}`
      : '';

  return (
    <main className="dashboard">
      <header className="dashboard-header">
        <div className="dashboard-brand">
          <span className="brand-symbol" aria-hidden="true"><i /><i /><i /></span>
          <h1>Monitor de tráfico</h1>
        </div>
        <button type="button" className="secondary logout" onClick={() => signOut()}>
          Cerrar sesión
        </button>
        <nav className="dashboard-nav" aria-label="Secciones del panel">
          <a href="#video">Video en vivo</a>
          <a href="#historial">Historial</a>
          <a href="#camaras">Cámaras</a>
          <a href="#calibracion">Calibración</a>
        </nav>
      </header>

      <section className="live-camera" id="video">
        <div className="live-header">
          <div>
            <h2>Emisión en tiempo real · {camera}</h2>
            <small>{cameraActions.length ? cameraActions.join(' · ') : 'Vista previa · Sin calibración'}</small>
          </div>
          <div className="filters">
            <select value={camera} onChange={(e) => selectCamera(e.target.value)} aria-label="Cámara en vivo">
              {!cameras.some((item) => item.code === camera) && <option value={camera}>{camera}</option>}
              {cameras.map((item) => (
                <option key={item.code} value={item.code}>{item.code} · {item.location}</option>
              ))}
            </select>
            <button
              type="button"
              className={viewMode === 'annotated' ? '' : 'secondary'}
              onClick={() => setViewMode('annotated')}
            >
              Stream anotado
            </button>
            {referenceId && (
            <button
              type="button"
              className={viewMode === 'youtube' ? '' : 'secondary'}
              onClick={() => setViewMode('youtube')}
            >
              YouTube referencia
            </button>
            )}
            {viewMode === 'annotated' && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setStreamStatus('waiting');
                  setStreamKey((k) => k + 1);
                  void fetchStreamToken();
                }}
              >
                Reconectar
              </button>
            )}
            <span className={`badge ${streamStatus === 'live' ? '' : 'waiting'}`}>
              {viewMode === 'youtube'
                ? 'Referencia YouTube'
                : streamStatus === 'live'
                  ? 'En vivo'
                  : 'Esperando worker'}
            </span>
          </div>
        </div>

        <div className="live-grid">
          <div className="video-frame">
            {viewMode === 'youtube' && referenceId ? (
              <iframe
                src={`https://www.youtube.com/embed/${referenceId}`}
                title={`Transmisión de referencia · ${camera}`}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin"
              />
            ) : streamUrl ? (
              <img
                key={streamUrl}
                src={streamUrl}
                alt={`Transmisión anotada en tiempo real de ${camera}`}
                onLoad={() => setStreamStatus('live')}
                onError={() => setStreamStatus('waiting')}
              />
            ) : (
              <div className="stream-placeholder">
                <p>Obteniendo ticket de transmisión...</p>
              </div>
            )}
          </div>

          <aside className="live-feed">
            <h3>Últimas detecciones en vivo</h3>
            {recentEvents.length === 0 ? (
              <small>Aún no hay vehículos registrados en esta cámara.</small>
            ) : (
              recentEvents.map((ev) => (
                <div className="feed-item" key={ev.event_id}>
                  <div>
                    <strong>{ev.vehicle.type === 'PERSON' ? 'Peatón' : ev.vehicle.type}</strong> ·{' '}
                    {ev.speed ? `${ev.speed.value_kmh.toFixed(1)} km/h` : 'Sin velocidad'}
                  </div>
                  <div>
                    Placa: <strong>{ev.plate?.text || '—'}</strong> ·{' '}
                    <small>{ev.captured_at.slice(11, 19)} UTC</small>
                  </div>
                </div>
              ))
            )}
          </aside>
        </div>

        {viewMode === 'annotated' && streamStatus !== 'live' && (
          <p>
            <small>
              Si no ves imagen, inicia el worker apuntando a tu cámara RTSP o URL de YouTube para
              transmitir fotogramas anotados de <code>{camera}</code>.{' '}
              <a
                href={referenceId ? `https://www.youtube.com/watch?v=${referenceId}` : undefined}
                target="_blank"
                rel="noreferrer"
              >
                {referenceId ? 'Abrir referencia en YouTube' : ''}
              </a>
              .
            </small>
          </p>
        )}
      </section>

      <div className="cards">
        <article>
          <small>Eventos de la cámara en la última hora</small>
          <strong>{total}</strong>
        </article>
        <article>
          <small>Velocidad media</small>
          <strong>
            {n ? (sum / n).toFixed(1) : '—'} <small>km/h</small>
          </strong>
        </article>
        <article>
          <small>Coincidencias del historial</small>
          <strong>{history.total}</strong>
        </article>
      </div>

      <section id="historial">
        <h2>Historial · {camera}</h2>
        <div className="filters">
          <input
            placeholder="Matrícula"
            aria-label="Filtrar por matrícula"
            value={plate}
            onChange={(e) => { setPlate(e.target.value); setPage(1); }}
          />
          <select aria-label="Filtrar por vehículo" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
            <option value="">Todos los vehículos</option>
            {['CAR', 'MOTORCYCLE', 'BUS', 'TRUCK', 'VAN', 'PERSON', 'UNKNOWN'].map((x) => (
              <option key={x} value={x}>{x === 'PERSON' ? 'Peatones' : x}</option>
            ))}
          </select>
          <input
            type="number"
            min="0"
            placeholder="Velocidad mínima"
            aria-label="Velocidad mínima en km/h"
            step="any"
            value={minSpeed}
            onChange={(e) => { setMinSpeed(e.target.value); setPage(1); }}
          />
          <select aria-label="Filtrar por fase" value={phase}
            onChange={(e) => { setPhase(e.target.value); setPage(1); }}>
            <option value="">Todas las fases</option>
            {Object.entries(phaseLabels).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
          <select aria-label="Filtrar por maniobra" value={movement}
            onChange={(e) => { setMovement(e.target.value); setPage(1); }}>
            <option value="">Todas las maniobras</option>
            <option value="lane-change">Cambios de carril</option>
            <option value="review">Posibles infracciones</option>
          </select>
          <button className="secondary" onClick={() => {
            setPlate(''); setType(''); setMinSpeed(''); setPhase(''); setMovement(''); setPage(1);
          }}>Limpiar filtros</button>
        </div>
        {historyError && <p role="alert">{historyError}</p>}
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Fecha UTC</th>
                <th>Intersección / cámara</th>
                <th>Tipo</th>
                <th>Maniobra</th>
                <th>Matrícula</th>
                <th>Velocidad</th>
                <th>Semáforo</th>
                <th>Evidencia</th>
              </tr>
            </thead>
            <tbody>
              {events.length === 0 && (
                <tr><td colSpan={8}>{historyLoading ? 'Cargando eventos…' : historyError ||
                  (plate || type || minSpeed || phase || movement
                    ? 'No hay eventos que coincidan con los filtros.'
                    : 'Aún no hay cruces registrados.')}</td></tr>
              )}
              {events.map((e) => (
                <tr key={e.event_id}>
                  <td>{e.captured_at}</td>
                  <td>
                    {e.intersection_id} / {e.camera_id}
                    {e.crossing_line !== undefined && <> · Cruce {e.crossing_line}</>}
                  </td>
                  <td>{e.vehicle.type === 'PERSON' ? 'Peatón' : e.vehicle.type}</td>
                  <td>
                    {e.lane_change ? (
                      <>
                        {e.lane_change.from_lane} → {e.lane_change.to_lane}
                        {e.lane_change.restricted && <span className="badge waiting lane-review">Posible infracción</span>}
                      </>
                    ) : (e.crossing_direction ? directionLabels[e.crossing_direction] : '—')}
                  </td>
                  <td>{e.plate?.text || '—'}</td>
                  <td>{e.speed ? e.speed.value_kmh.toFixed(1) + ' km/h' : '—'}</td>
                  <td>{phaseLabels[e.traffic_light_phase ?? 'UNKNOWN']}</td>
                  <td>
                    {e.lane_change?.snapshot_url && <Snapshot path={e.lane_change.snapshot_url} token={token}
                      alt="Fotogramas del cambio de carril" />}
                    {e.plate?.snapshot_url && <Snapshot path={e.plate.snapshot_url} token={token} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <nav className="filters pagination" aria-label="Paginación del historial">
          <button className="secondary" disabled={historyLoading || history.page <= 1}
            onClick={() => setPage(history.page - 1)}>Anterior</button>
          <span aria-live="polite">Página {history.page} de {history.totalPages} · {history.total} eventos</span>
          <button className="secondary" disabled={historyLoading || history.page >= history.totalPages}
            onClick={() => setPage(history.page + 1)}>Siguiente</button>
          <label>Por página{' '}
            <select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
              {[10, 20, 50].map((size) => <option key={size}>{size}</option>)}
            </select>
          </label>
        </nav>
      </section>

      <section id="camaras">
        <h2>Registro de cámaras</h2>
        <form onSubmit={registerCamera} className="camera-form">
          <label>Código
            <input value={cameraCode} onChange={(e) => setCameraCode(e.target.value)}
              placeholder="cam-02" pattern="[A-Za-z0-9_\-]+" maxLength={100} required />
          </label>
          <label>Enlace de video
            <input type="text" inputMode="url" value={cameraUrl} onChange={(e) => setCameraUrl(e.target.value)}
              placeholder="rtsp:// o https://" maxLength={2048} required />
          </label>
          <label>Ubicación
            <input value={cameraLocation} onChange={(e) => setCameraLocation(e.target.value)}
              placeholder="Intersección o dirección" maxLength={200} required />
          </label>
          <button disabled={registeringCamera}>{registeringCamera ? 'Registrando…' : 'Registrar cámara'}</button>
        </form>
        {cameraError && <p role="alert">{cameraError}</p>}
      </section>

      <section id="calibracion">
        <h2>Calibración visual · {camera}</h2>
        {calibrationBusy && <p>Cargando calibración…</p>}
        {calibrationError && <p role="alert">{calibrationError}</p>}
        {!calibrationBusy && !calibrationError && (
          <CameraCalibrator key={camera} camera={camera} initial={calibration} token={token}
            signalUrl={API + '/api/v1/stream/' + encodeURIComponent(camera) + '/signals'}
            loadFrame={async (signal) => {
              const response = await fetch(API + '/api/v1/stream/' + encodeURIComponent(camera) + '/snapshot?reference=1', {
                headers: { Authorization: 'Bearer ' + token },
                cache: 'no-store',
                signal,
              });
              if (!response.ok) throw new Error('No se pudo capturar el fotograma');
              return response.blob();
            }}
            save={async (settings) => {
              await request('/calibrations/' + encodeURIComponent(camera), {
                method: 'PUT',
                body: JSON.stringify(settings),
              });
              setCalibration(settings);
              setCameraActions([
                ...((settings.exitLines?.length || settings.exitLine) ? ['Registrar cruces'] : []),
                ...(settings.lanes?.length ? ['Monitorear carriles'] : []),
                ...(settings.crossingTypes?.includes('PEDESTRIAN') ? ['Contar peatones'] : []),
                ...(settings.measureSpeed ? ['Estimar velocidad'] : []),
                ...(settings.signalRegions?.some(Boolean) ? ['Leer semáforo'] : []),
              ]);
            }}
          />
        )}
      </section>
    </main>
  );
}
