'use client';
import { useCallback, useEffect, useState } from 'react';
import { io } from 'socket.io-client';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

type Event = {
  event_id: string;
  captured_at: string;
  intersection_id: string;
  camera_id: string;
  source_mode?: string;
  source_file?: string;
  video_time_sec?: number;
  vehicle: { type: string };
  plate?: { text: string; snapshot_url?: string };
  speed?: { value_kmh: number };
};
type Row = { payload: Event };
type Metric = { count: number; speedSum: number; speedCount: number };

function Snapshot({ path, token }: { path: string; token: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let objectUrl = '';
    fetch(API + path, { headers: { Authorization: 'Bearer ' + token } })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.blob();
      })
      .then((b) => {
        objectUrl = URL.createObjectURL(b);
        setUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, token]);
  return url ? <img src={url} alt="Recorte de matrícula" /> : null;
}

export default function Home() {
  const [token, setToken] = useState('');
  const [streamToken, setStreamToken] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [events, setEvents] = useState<Event[]>([]);
  const [metrics, setMetrics] = useState<Metric[]>([]);
  const [plate, setPlate] = useState('');
  const [type, setType] = useState('');
  const [minSpeed, setMinSpeed] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [camera, setCamera] = useState('cam-01');
  const [viewMode, setViewMode] = useState<'annotated' | 'youtube'>('annotated');
  const [streamStatus, setStreamStatus] = useState<'waiting' | 'live'>('waiting');
  const [streamKey, setStreamKey] = useState(0);
  const [calibration, setCalibration] = useState(
    '{\n  "imagePoints": [[100,100],[600,100],[600,400],[100,400]],\n  "worldPoints": [[0,0],[10,0],[10,20],[0,20]],\n  "exitLine": [[100,300],[600,300]]\n}',
  );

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
      if (!r.ok) throw Error(`Error ${r.status}`);
      return r.json();
    },
    [token],
  );

  const fetchStreamToken = useCallback(async () => {
    try {
      const data = await request('/auth/stream-token', { method: 'POST' });
      setStreamToken(data.stream_token);
    } catch {
      setStreamToken('');
    }
  }, [request]);

  const refresh = useCallback(async () => {
    try {
      const q = new URLSearchParams();
      if (plate) q.set('plate', plate);
      if (type) q.set('type', type);
      if (minSpeed) q.set('minSpeed', minSpeed);
      const [rows, m] = await Promise.all([request('/events?' + q), request('/metrics')]);
      setEvents(rows.map((x: Row) => x.payload));
      setMetrics(m);
      setError('');
    } catch (e) {
      setError(String(e));
    }
  }, [request, plate, type, minSpeed]);

  useEffect(() => {
    if (!token) return;
    void refresh();
    void fetchStreamToken();
    const timer = setInterval(() => void fetchStreamToken(), 10 * 60 * 1000);
    const socket = io(API, { auth: { token } });
    socket.on('traffic.event', () => void refresh());
    return () => {
      clearInterval(timer);
      socket.disconnect();
    };
  }, [token, refresh, fetchStreamToken]);

  async function login(e: React.FormEvent) {
    e.preventDefault();
    try {
      const r = await fetch(API + '/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      if (!r.ok) throw Error('Credenciales inválidas');
      setToken((await r.json()).access_token);
      setPassword('');
      setError('');
    } catch (e) {
      setError(String(e));
    }
  }

  if (!token) {
    return (
      <main>
        <h1>Monitor de tráfico</h1>
        <form onSubmit={login}>
          <input
            placeholder="Usuario"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <input
            type="password"
            placeholder="Contraseña"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button>Ingresar</button>
        </form>
        <p role="alert">{error}</p>
      </main>
    );
  }

  const total = metrics.reduce((a, m) => a + m.count, 0);
  const sum = metrics.reduce((a, m) => a + m.speedSum, 0);
  const n = metrics.reduce((a, m) => a + m.speedCount, 0);
  const streamUrl =
    streamToken && camera
      ? `${API}/api/v1/stream/${encodeURIComponent(camera)}?token=${encodeURIComponent(streamToken)}&v=${streamKey}`
      : '';

  return (
    <main>
      <header>
        <div>
          <p>OPERACIONES / INTERSECCIONES</p>
          <h1>Monitor de tráfico</h1>
        </div>
        <button
          onClick={() => {
            setToken('');
            setStreamToken('');
          }}
        >
          Salir
        </button>
      </header>

      <section className="live-camera">
        <div className="live-header">
          <div>
            <h2>Emisión en tiempo real · {camera}</h2>
            <small>
              Stream anotado del worker (vehículos, velocidad en km/h, línea de cruce y placa).
            </small>
          </div>
          <div className="filters">
            <input
              value={camera}
              onChange={(e) => {
                setCamera(e.target.value);
                setStreamStatus('waiting');
              }}
              aria-label="Cámara en vivo"
              placeholder="cam-01"
            />
            <button
              type="button"
              className={viewMode === 'annotated' ? '' : 'secondary'}
              onClick={() => setViewMode('annotated')}
            >
              Stream anotado
            </button>
            <button
              type="button"
              className={viewMode === 'youtube' ? '' : 'secondary'}
              onClick={() => setViewMode('youtube')}
            >
              YouTube referencia
            </button>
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
            {viewMode === 'youtube' ? (
              <iframe
                src="https://www.youtube.com/embed/_0wPODlF9wU"
                title="Cámara en vivo de Main Street, Canmore"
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
            {events.length === 0 ? (
              <small>Aún no hay vehículos registrados.</small>
            ) : (
              events.slice(0, 6).map((ev) => (
                <div className="feed-item" key={ev.event_id}>
                  <div>
                    <strong>{ev.vehicle.type}</strong> ·{' '}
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
                href="https://www.youtube.com/watch?v=_0wPODlF9wU"
                target="_blank"
                rel="noreferrer"
              >
                Abrir cámara de prueba en YouTube
              </a>
              .
            </small>
          </p>
        )}
      </section>

      <div className="cards">
        <article>
          <small>Eventos en las últimas 60 ventanas</small>
          <strong>{total}</strong>
        </article>
        <article>
          <small>Velocidad media</small>
          <strong>
            {n ? (sum / n).toFixed(1) : '—'} <small>km/h</small>
          </strong>
        </article>
        <article>
          <small>Resultados cargados</small>
          <strong>{events.length}</strong>
        </article>
      </div>

      <section>
        <h2>Detecciones e historial</h2>
        <div className="filters">
          <input
            placeholder="Matrícula"
            value={plate}
            onChange={(e) => setPlate(e.target.value)}
          />
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Todos los vehículos</option>
            {['CAR', 'MOTORCYCLE', 'BUS', 'TRUCK', 'VAN', 'UNKNOWN'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <input
            type="number"
            min="0"
            placeholder="Velocidad mínima"
            value={minSpeed}
            onChange={(e) => setMinSpeed(e.target.value)}
          />
        </div>
        <p role="alert">{error}</p>
        {notice && <p className="notice">{notice}</p>}
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Fecha UTC</th>
                <th>Intersección / cámara</th>
                <th>Vehículo</th>
                <th>Matrícula</th>
                <th>Velocidad</th>
                <th>Evidencia</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.event_id}>
                  <td>{e.captured_at}</td>
                  <td>
                    {e.intersection_id} / {e.camera_id}
                  </td>
                  <td>{e.vehicle.type}</td>
                  <td>{e.plate?.text || '—'}</td>
                  <td>{e.speed ? e.speed.value_kmh.toFixed(1) + ' km/h' : '—'}</td>
                  <td>
                    {e.plate?.snapshot_url && (
                      <Snapshot path={e.plate.snapshot_url} token={token} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2>Calibración de homografía</h2>
        <p>
          Introduzca cuatro puntos de imagen y sus coordenadas correspondientes en metros, además de
          la línea de salida en píxeles.
        </p>
        <input
          value={camera}
          onChange={(e) => setCamera(e.target.value)}
          aria-label="Cámara"
        />
        <textarea
          rows={8}
          value={calibration}
          onChange={(e) => setCalibration(e.target.value)}
        />
        <div className="filters">
          <button
            onClick={async () => {
              try {
                const data = await request('/calibrations/' + encodeURIComponent(camera));
                if (data) {
                  setCalibration(
                    JSON.stringify(
                      {
                        imagePoints: data.imagePoints,
                        worldPoints: data.worldPoints,
                        exitLine: data.exitLine,
                      },
                      null,
                      2,
                    ),
                  );
                  setNotice('Calibración cargada.');
                  setError('');
                } else {
                  setError('Sin calibración guardada');
                  setNotice('');
                }
              } catch (e) {
                setError(String(e));
                setNotice('');
              }
            }}
          >
            Cargar
          </button>
          <button
            onClick={async () => {
              try {
                await request('/calibrations/' + encodeURIComponent(camera), {
                  method: 'PUT',
                  body: JSON.stringify(JSON.parse(calibration)),
                });
                setNotice('Calibración guardada. Exporte el JSON al worker para aplicarla.');
                setError('');
              } catch (e) {
                setError(String(e));
                setNotice('');
              }
            }}
          >
            Guardar
          </button>
        </div>
      </section>
    </main>
  );
}
