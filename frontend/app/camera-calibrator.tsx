'use client';

import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';

type Point = [number, number];
type Line = [Point, Point];
type Region = [number, number, number, number];
type Tool = 'line' | 'signal' | 'ground' | 'lane' | 'restriction';
type Lane = { id: string; name: string; points: Point[] };
type LaneRule = { fromLane: string; toLane: string; segment: Line };
type CrossingType = 'VEHICLE' | 'PEDESTRIAN';

const signalLabels: Record<string, string> = {
  RED: 'Rojo', YELLOW: 'Amarillo', GREEN: 'Verde',
  WALK: 'Paso peatonal', DONT_WALK: 'No pasar', UNKNOWN: 'Estado desconocido',
};

export type CameraCalibration = {
  imagePoints: Point[];
  worldPoints: Point[];
  exitLine?: Line;
  exitLines?: Line[];
  signalRegions?: (Region | null)[];
  crossingTypes?: CrossingType[];
  measureSpeed?: boolean;
  lanes?: Lane[];
  laneRules?: LaneRule[];
};

type Props = {
  camera: string;
  initial: CameraCalibration | null;
  signalUrl: string;
  token: string;
  loadFrame: (signal: AbortSignal) => Promise<Blob>;
  save: (calibration: CameraCalibration) => Promise<void>;
};

function polygonArea(points: Point[]) {
  return Math.abs(points.reduce((area, [x, y], index) => {
    const [nextX, nextY] = points[(index + 1) % points.length];
    return area + x * nextY - y * nextX;
  }, 0)) / 2;
}

export default function CameraCalibrator({ camera, initial, signalUrl, token, loadFrame, save }: Props) {
  const originalLines = initial?.exitLines ?? (initial?.exitLine ? [initial.exitLine] : []);
  const [lines, setLines] = useState<Line[]>(originalLines);
  const [regions, setRegions] = useState<(Region | null)[]>(
    initial?.signalRegions ?? originalLines.map(() => null),
  );
  const [crossingTypes, setCrossingTypes] = useState<CrossingType[]>(
    initial?.crossingTypes ?? originalLines.map(() => 'VEHICLE'),
  );
  const [liveSignals, setLiveSignals] = useState<string[]>([]);
  const [lanes, setLanes] = useState<Lane[]>(initial?.lanes ?? []);
  const [laneRules, setLaneRules] = useState<LaneRule[]>(initial?.laneRules ?? []);
  const [lanePoints, setLanePoints] = useState<Point[]>([]);
  const [laneName, setLaneName] = useState('');
  const [fromLane, setFromLane] = useState('');
  const [toLane, setToLane] = useState('');
  const [ground, setGround] = useState<Point[]>(initial?.measureSpeed !== false ? initial?.imagePoints ?? [] : []);
  const [measureSpeed, setMeasureSpeed] = useState(!!initial && initial.measureSpeed !== false);
  const [width, setWidth] = useState('');
  const [length, setLength] = useState('');
  const [selected, setSelected] = useState(0);
  const [tool, setTool] = useState<Tool>('line');
  const [frame, setFrame] = useState<ImageBitmap | null>(null);
  const [draft, setDraft] = useState<Line | null>(null);
  const [frameLoading, setFrameLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const capture = useRef<AbortController | null>(null);
  const start = useRef<Point | null>(null);

  useEffect(() => () => capture.current?.abort(), []);
  useEffect(() => () => frame?.close(), [frame]);

  useEffect(() => {
    if (!originalLines.length) return;
    const controller = new AbortController();
    const read = async () => {
      try {
        const response = await fetch(signalUrl, {
          headers: { Authorization: 'Bearer ' + token },
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted) setLiveSignals(data.phases);
      } catch {
        if (!controller.signal.aborted) setLiveSignals([]);
      }
    };
    void read();
    const timer = setInterval(() => void read(), 3000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [signalUrl, token, originalLines.length]);

  async function freeze(file?: File) {
    capture.current?.abort();
    const controller = new AbortController();
    capture.current = controller;
    setFrameLoading(true);
    setFailure('');
    setMessage('');
    try {
      const image = await createImageBitmap(file ?? await loadFrame(controller.signal));
      if (controller.signal.aborted) image.close();
      else if (frame && (image.width !== frame.width || image.height !== frame.height) && (lines.length || lanes.length)) {
        image.close();
        setFailure('La captura tiene otra resolución. Usa una imagen con el tamaño del video que vas a calibrar.');
      } else setFrame(image);
    } catch {
      if (!controller.signal.aborted) {
        setFailure('No se pudo cargar el fotograma. Comprueba que el worker esté enviando video o abre una imagen de la cámara.');
      }
    } finally {
      if (!controller.signal.aborted) setFrameLoading(false);
    }
  }

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!frame || !ctx) return;
    ctx.drawImage(frame, 0, 0);
    const scale = frame.width / 900;
    ctx.font = `bold ${15 * scale}px system-ui`;
    ctx.lineCap = 'round';
    ctx.lineWidth = 3 * scale;

    const segment = ([a, b]: Line, color: string) => {
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    };
    const label = (text: string, [x, y]: Point) => {
      const left = Math.min(Math.max(0, x), Math.max(0, frame.width - ctx.measureText(text).width - 10 * scale));
      const top = Math.max(0, y - 24 * scale);
      ctx.fillStyle = '#08222a';
      ctx.fillRect(left, top, ctx.measureText(text).width + 10 * scale, 20 * scale);
      ctx.fillStyle = '#fff';
      ctx.fillText(text, left + 5 * scale, top + 15 * scale);
    };

    lines.forEach((line, index) => {
      segment(line, index === selected ? '#ffce4f' : '#ff8d52');
      label((crossingTypes[index] === 'PEDESTRIAN' ? 'Peatonal ' : 'Cruce ') + (index + 1), line[0]);
      const region = regions[index];
      if (region) {
        const [x1, y1, x2, y2] = region;
        ctx.strokeStyle = index === selected ? '#64f3ca' : '#83b9a8';
        ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
        label('Semáforo ' + (index + 1), [x1, y1]);
      }
    });

    const polygon = (points: Point[], color: string, closed: boolean) => {
      for (let i = 1; i < points.length; i++) segment([points[i - 1], points[i]], color);
      if (closed) segment([points[points.length - 1], points[0]], color);
    };
    lanes.forEach((lane) => {
      polygon(lane.points, '#5ee5fb', true);
      label(lane.name, lane.points[0]);
    });
    if (lanePoints.length) {
      polygon(lanePoints, '#5ee5fb', false);
      lanePoints.forEach((point) => label('•', point));
    }
    laneRules.forEach((rule, index) => {
      segment(rule.segment, '#ff6868');
      label('Restricción ' + (index + 1), rule.segment[0]);
    });

    ground.forEach((point, index) => {
      if (index > 0) segment([ground[index - 1], point], '#72e7ff');
      if (index === 3) segment([point, ground[0]], '#72e7ff');
      ctx.fillStyle = '#72e7ff';
      ctx.beginPath();
      ctx.arc(point[0], point[1], 5 * scale, 0, Math.PI * 2);
      ctx.fill();
      label(String(index + 1), point);
    });

    if (draft) {
      if (tool === 'line') segment(draft, '#ffce4f');
      if (tool === 'restriction') segment(draft, '#ff6868');
      if (tool === 'signal') {
        ctx.strokeStyle = '#64f3ca';
        ctx.strokeRect(draft[0][0], draft[0][1], draft[1][0] - draft[0][0], draft[1][1] - draft[0][1]);
      }
    }
  }, [frame, lines, regions, crossingTypes, ground, selected, tool, draft, lanes, lanePoints, laneRules]);

  function imagePoint(e: PointerEvent<HTMLCanvasElement>): Point {
    const element = e.currentTarget;
    const bounds = element.getBoundingClientRect();
    return [
      Math.max(0, Math.min(element.width - 1, Math.round((e.clientX - bounds.left) * element.width / bounds.width))),
      Math.max(0, Math.min(element.height - 1, Math.round((e.clientY - bounds.top) * element.height / bounds.height))),
    ];
  }

  function begin(e: PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0 || saving) return;
    const point = imagePoint(e);
    setMessage('');
    setFailure('');
    if (tool === 'lane') {
      if (lanePoints.length < 12) setLanePoints((points) => [...points, point]);
      return;
    }
    if (tool === 'restriction' && (!fromLane || !toLane || fromLane === toLane || laneRules.length >= 40)) {
      setFailure('Selecciona carriles de origen y destino distintos antes de marcar el tramo.');
      return;
    }
    if (tool === 'ground') {
      setGround((points) => points.length === 4 ? [point] : [...points, point]);
      return;
    }
    if (tool === 'line' && lines.length >= 20) {
      setFailure('Esta cámara admite hasta 20 líneas de cruce.');
      return;
    }
    if (tool === 'signal' && !lines[selected]) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = point;
    setDraft([point, point]);
  }

  function finish(e: PointerEvent<HTMLCanvasElement>) {
    const a = start.current;
    start.current = null;
    setDraft(null);
    if (!a) return;
    const b = imagePoint(e);
    const distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (tool === 'restriction' && distance >= 5) {
      setLaneRules([...laneRules, { fromLane, toLane, segment: [a, b] }]);
    } else if (tool === 'line' && distance >= 5) {
      setSelected(lines.length);
      setLines([...lines, [a, b]]);
      setRegions([...regions, null]);
      setCrossingTypes([...crossingTypes, 'VEHICLE']);
    } else if (tool === 'signal' && Math.abs(a[0] - b[0]) >= 3 && Math.abs(a[1] - b[1]) >= 3) {
      const region: Region = [
        Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]),
      ];
      setRegions(regions.map((previous, index) => index === selected ? region : previous));
    }
  }

  function addLane() {
    const name = laneName.trim();
    if (!name || lanes.some((lane) => lane.name.toLowerCase() === name.toLowerCase())) {
      setFailure('Escribe un nombre distinto para este carril.');
      return;
    }
    if (lanePoints.length < 3 || polygonArea(lanePoints) < 1) {
      setFailure('Marca al menos tres vértices alrededor del carril.');
      return;
    }
    setLanes([...lanes, { id: crypto.randomUUID(), name, points: lanePoints }]);
    setLanePoints([]);
    setLaneName('');
    setFailure('');
  }

  async function persist() {
    if (!frame || (!lines.length && !lanes.length) || saving || lanePoints.length) return;
    setFailure('');
    setMessage('');
    const corners: Point[] = [[0, 0], [frame.width - 1, 0],
      [frame.width - 1, frame.height - 1], [0, frame.height - 1]];
    let imagePoints = corners;
    let worldPoints = corners;
    if (measureSpeed) {
      if (ground.length !== 4 || polygonArea(ground) < 1) {
        setFailure('Marca las cuatro esquinas de un rectángulo visible sobre la calzada.');
        return;
      }
      imagePoints = ground;
      if (initial && JSON.stringify(initial.imagePoints) === JSON.stringify(ground) && !width && !length) {
        worldPoints = initial.worldPoints;
      } else {
        const w = Number(width);
        const l = Number(length);
        if (!Number.isFinite(w) || !Number.isFinite(l) || w <= 0 || l <= 0) {
          setFailure('Ingresa el ancho y el largo medidos para habilitar la velocidad.');
          return;
        }
        worldPoints = [[0, 0], [w, 0], [w, l], [0, l]];
      }
    }
    setSaving(true);
    try {
      await save({ imagePoints, worldPoints, exitLines: lines, signalRegions: regions, crossingTypes, measureSpeed, lanes, laneRules });
      setMessage('Calibración guardada. Reinicia el worker de esta cámara para aplicar los cambios.');
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'No se pudo guardar la calibración.');
    } finally {
      setSaving(false);
    }
  }

  const prompt = tool === 'lane' ? 'Marca los vértices en orden alrededor del carril y pulsa Añadir carril.'
    : tool === 'restriction' ? 'Arrastra sobre la parte de la separación donde rige la restricción.'
    : tool === 'line' ? 'Arrastra de un extremo al otro de la línea de cruce.'
    : tool === 'signal'
      ? crossingTypes[selected] === 'PEDESTRIAN'
        ? 'Encierra el cabezal peatonal completo que muestra la persona blanca o la mano naranja.'
        : 'Encierra solo el cabezal vehicular que controla el cruce seleccionado.'
    : 'Marca en orden las cuatro esquinas del rectángulo. Empieza por un lado del ancho.';

  return (
    <>
      <div className="filters calibrator-controls">
        <button type="button" disabled={frameLoading || saving} onClick={() => void freeze()}>
          {frameLoading ? 'Capturando…' : frame ? 'Actualizar fotograma' : 'Congelar fotograma'}
        </button>
        <label>
          O abrir imagen de la cámara
          <input type="file" accept="image/*" disabled={saving} onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void freeze(file);
            e.target.value = '';
          }} />
        </label>
        {initial && <small>{originalLines.length} {originalLines.length === 1 ? 'cruce guardado' : 'cruces guardados'}</small>}
      </div>

      {originalLines.length > 0 && (
        <div className="filters calibrator-controls" aria-label="Estados activos del worker">
          <small>Semáforos en vivo</small>
          {originalLines.map((_, index) => (
            <span className="badge" key={index}>
              Cruce {index + 1} · {signalLabels[liveSignals[index]] ?? 'Sin lectura del worker'}
            </span>
          ))}
        </div>
      )}

      {frame && (
        <>
          <div className="filters calibrator-controls" aria-label="Herramientas de dibujo">
            <button type="button" className={tool === 'line' ? '' : 'secondary'} aria-pressed={tool === 'line'}
              onClick={() => setTool('line')}>Dibujar cruce</button>
            <button type="button" className={tool === 'signal' ? '' : 'secondary'} aria-pressed={tool === 'signal'}
              disabled={!lines.length} onClick={() => setTool('signal')}>Marcar semáforo</button>
            {measureSpeed && <button type="button" className={tool === 'ground' ? '' : 'secondary'}
              aria-pressed={tool === 'ground'} onClick={() => setTool('ground')}>Marcar tramo medido</button>}
            {lines.length > 0 && (
              <select aria-label="Tipo del cruce seleccionado" value={crossingTypes[selected]}
                onChange={(e) => {
                  const kind = e.target.value as CrossingType;
                  if (kind === crossingTypes[selected]) return;
                  setCrossingTypes(crossingTypes.map((previous, i) => i === selected ? kind : previous));
                  setRegions(regions.map((region, i) => i === selected ? null : region));
                }}>
                <option value="VEHICLE">Vehículos</option>
                <option value="PEDESTRIAN">Peatones</option>
              </select>
            )}
            {lines.length > 0 && (
              <select aria-label="Cruce seleccionado" value={selected} onChange={(e) => setSelected(Number(e.target.value))}>
                {lines.map((_, index) => <option key={index} value={index}>Cruce {index + 1}</option>)}
              </select>
            )}
            <button type="button" className={tool === 'lane' ? '' : 'secondary'} aria-pressed={tool === 'lane'}
              disabled={lanes.length >= 20} onClick={() => setTool('lane')}>Dibujar carril</button>
            <button type="button" className={tool === 'restriction' ? '' : 'secondary'}
              aria-pressed={tool === 'restriction'} disabled={lanes.length < 2 || laneRules.length >= 40}
              onClick={() => setTool('restriction')}>Tramo restringido</button>
          </div>
          {tool === 'lane' && (
            <div className="filters calibrator-controls">
              <label>Nombre del carril <input value={laneName} maxLength={48} placeholder="Carril 1"
                onChange={(e) => setLaneName(e.target.value)} /></label>
              <button type="button" onClick={addLane} disabled={lanePoints.length < 3 || saving}>Añadir carril</button>
              <button type="button" className="secondary" disabled={!lanePoints.length || saving}
                onClick={() => setLanePoints(lanePoints.slice(0, -1))}>Deshacer punto</button>
              <button type="button" className="secondary" disabled={!lanePoints.length || saving}
                onClick={() => setLanePoints([])}>Descartar trazado</button>
            </div>
          )}
          {tool === 'restriction' && (
            <div className="filters calibrator-controls">
              <label>Desde
                <select value={fromLane} onChange={(e) => setFromLane(e.target.value)}>
                  <option value="">Elige origen</option>
                  {lanes.filter((lane) => lane.id !== toLane).map((lane) =>
                    <option key={lane.id} value={lane.id}>{lane.name}</option>)}
                </select>
              </label>
              <label>Hacia
                <select value={toLane} onChange={(e) => setToLane(e.target.value)}>
                  <option value="">Elige destino</option>
                  {lanes.filter((lane) => lane.id !== fromLane).map((lane) =>
                    <option key={lane.id} value={lane.id}>{lane.name}</option>)}
                </select>
              </label>
            </div>
          )}
          <p className="calibrator-hint" id="calibrator-hint">{prompt}</p>
          <canvas ref={canvas} className="calibrator-canvas" width={frame.width} height={frame.height}
            aria-label={'Fotograma de ' + camera} aria-describedby="calibrator-hint"
            onPointerDown={begin}
            onPointerMove={(e) => { if (start.current) setDraft([start.current, imagePoint(e)]); }}
            onPointerUp={finish}
            onPointerCancel={() => { start.current = null; setDraft(null); }} />
          <div className="filters calibrator-controls">
            <button type="button" className="secondary" disabled={!regions[selected] || saving}
              onClick={() => setRegions(regions.map((region, index) => index === selected ? null : region))}>
              Quitar semáforo
            </button>
            <button type="button" className="secondary" disabled={!lines.length || saving} onClick={() => {
              setLines(lines.filter((_, index) => index !== selected));
              setRegions(regions.filter((_, index) => index !== selected));
              setCrossingTypes(crossingTypes.filter((_, index) => index !== selected));
              setSelected(Math.max(0, selected - 1));
              setTool('line');
            }}>Quitar cruce</button>
            <label className="calibrator-toggle">
              <input type="checkbox" checked={measureSpeed} disabled={saving} onChange={(e) => {
                setMeasureSpeed(e.target.checked);
                setTool(e.target.checked ? 'ground' : 'line');
              }} />
              Estimar velocidad
            </label>
            <button type="button" className="calibrator-save" disabled={(!lines.length && !lanes.length) || saving || !!lanePoints.length}
              onClick={() => void persist()}>{saving ? 'Guardando…' : 'Guardar calibración'}</button>
          </div>
          {(lanes.length > 0 || laneRules.length > 0) && (
            <div className="calibrator-lanes">
              {lanes.map((lane) => (
                <div className="filters" key={lane.id}>
                  <span>{lane.name}</span>
                  <button type="button" className="secondary" disabled={saving}
                    aria-label={'Quitar ' + lane.name} onClick={() => {
                      setLanes(lanes.filter((item) => item.id !== lane.id));
                      setLaneRules(laneRules.filter((rule) => rule.fromLane !== lane.id && rule.toLane !== lane.id));
                      if (fromLane === lane.id) setFromLane('');
                      if (toLane === lane.id) setToLane('');
                      if (lanes.length <= 2 && tool === 'restriction') setTool('lane');
                    }}>Quitar</button>
                </div>
              ))}
              {laneRules.map((rule, index) => (
                <div className="filters" key={index}>
                  <span>Restricción {index + 1} · {lanes.find((lane) => lane.id === rule.fromLane)?.name}
                    {' → '}{lanes.find((lane) => lane.id === rule.toLane)?.name}</span>
                  <button type="button" className="secondary" disabled={saving}
                    aria-label={'Quitar restricción ' + (index + 1)}
                    onClick={() => setLaneRules(laneRules.filter((_, i) => i !== index))}>Quitar</button>
                </div>
              ))}
            </div>
          )}
          {measureSpeed && (
            <div className="filters calibrator-controls">
              <label>Ancho medido (m) <input type="number" min="0" step="any" value={width}
                onChange={(e) => setWidth(e.target.value)} /></label>
              <label>Largo medido (m) <input type="number" min="0" step="any" value={length}
                onChange={(e) => setLength(e.target.value)} /></label>
              <small>{ground.length} de 4 esquinas marcadas.</small>
            </div>
          )}
        </>
      )}
      {failure && <p role="alert">{failure}</p>}
      {message && <p className="notice" role="status">{message}</p>}
    </>
  );
}
