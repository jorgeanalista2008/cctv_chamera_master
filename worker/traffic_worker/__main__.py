import argparse
import asyncio
import json
import os
import re
import sqlite3
import time
import uuid
from collections import deque
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urljoin, urlparse

if 'SSL_CERT_FILE' not in os.environ and Path('/etc/ssl/certs/ca-certificates.crt').exists():
    os.environ['SSL_CERT_FILE'] = '/etc/ssl/certs/ca-certificates.crt'

import cv2
import httpx
import numpy as np
from ultralytics import YOLO


def is_youtube_url(source: str) -> bool:
    parsed = urlparse(source)
    host = (parsed.hostname or '').lower()
    return parsed.scheme in ('http', 'https') and (
        host == 'youtu.be' or host == 'youtube.com' or host.endswith('.youtube.com')
    )


def is_live_source(source: str) -> bool:
    parsed = urlparse(source)
    return parsed.scheme.lower() in ('rtsp', 'rtsps', 'http', 'https')


def detect_source_mode(source: str) -> str:
    if is_youtube_url(source):
        return 'YOUTUBE'
    if is_live_source(source):
        return 'RTSP'
    return 'VIDEO_FILE'


def sanitize_source_label(source: str) -> str:
    if not is_live_source(source):
        return Path(source).name
    parsed = urlparse(source)
    host = parsed.hostname or 'stream'
    port = f':{parsed.port}' if parsed.port else ''
    path = parsed.path or ''
    return f'{parsed.scheme}://{host}{port}{path}'[:255]


DIRECT_STREAM_EXTS = ('.m3u8', '.mp4', '.mkv', '.avi', '.ts', '.flv', '.mjpeg', '.mjpg')
YOUTUBE_EMBED_RE = re.compile(
    r'https?://(?:www\.)?(?:youtube\.com/embed/|youtube-nocookie\.com/embed/|youtube\.com/watch\?v=|youtu\.be/)([A-Za-z0-9_-]{11})'
)
M3U8_RE = re.compile(r'https?://[^\s"\'<>\\]+\.m3u8(?:\?[^\s"\'<>\\]*)?', re.IGNORECASE)
EMBED_IFRAME_RE = re.compile(r'https?://[^\s"\'<>\\]+/embed/[A-Za-z0-9_/-]+(?:\?[^\s"\'<>\\]*)?', re.IGNORECASE)


def resolve_ytdlp_stream(url: str) -> str:
    import yt_dlp

    opts = {
        'quiet': True,
        'no_warnings': True,
        'noplaylist': True,
        'format': 'best[ext=mp4][vcodec!=none]/best[vcodec!=none]/best',
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
        stream_url = info.get('url')
        if not stream_url and info.get('entries'):
            stream_url = info['entries'][0].get('url')
        if not stream_url:
            raise ValueError('Could not resolve playable stream URL')
        return stream_url


def extract_stream_from_html(html: str) -> tuple[str, str] | None:
    """Extracts an embedded YouTube watch URL, direct HLS .m3u8 URL, or player embed URL from HTML."""
    yt_match = YOUTUBE_EMBED_RE.search(html)
    if yt_match:
        return ('youtube', f'https://www.youtube.com/watch?v={yt_match.group(1)}')
    m3u8_match = M3U8_RE.search(html)
    if m3u8_match:
        return ('hls', m3u8_match.group(0).replace('\\/', '/'))
    embed_match = EMBED_IFRAME_RE.search(html)
    if embed_match:
        return ('embed', embed_match.group(0).replace('\\/', '/'))
    return None


def pick_hls_variant_from_playlist(
    playlist_text: str,
    base_url: str,
    max_width: int = 1280,
) -> str | None:
    """Picks a single video variant URI from an HLS master playlist, preferring <= max_width."""
    variants = []
    lines = [line.strip() for line in playlist_text.splitlines() if line.strip()]
    for idx, line in enumerate(lines):
        if line.startswith('#EXT-X-STREAM-INF') and idx + 1 < len(lines):
            next_line = lines[idx + 1]
            if next_line.startswith('#'):
                continue
            res_match = re.search(r'RESOLUTION=(\d+)x(\d+)', line)
            bw_match = re.search(r'BANDWIDTH=(\d+)', line)
            width = int(res_match.group(1)) if res_match else 0
            bandwidth = int(bw_match.group(1)) if bw_match else 0
            variants.append((width, bandwidth, urljoin(base_url, next_line)))
    if not variants:
        return None
    under_cap = [v for v in variants if 0 < v[0] <= max_width]
    chosen = max(under_cap, key=lambda v: (v[0], v[1])) if under_cap else min(variants, key=lambda v: (v[0] or 99999, v[1]))
    return chosen[2]


def select_hls_variant(hls_url: str, max_width: int = 1280) -> str:
    try:
        response = httpx.get(
            hls_url,
            headers={'User-Agent': 'Mozilla/5.0'},
            follow_redirects=True,
            timeout=10.0,
        )
        response.raise_for_status()
        return pick_hls_variant_from_playlist(response.text, str(response.url), max_width) or str(response.url)
    except httpx.HTTPError:
        return hls_url


def resolve_live_stream(source: str, referer: str | None = None, depth: int = 0) -> str:
    parsed = urlparse(source)
    if parsed.scheme.lower() in ('rtsp', 'rtsps'):
        return source
    if parsed.path.lower().endswith('.m3u8'):
        return select_hls_variant(source)
    if parsed.path.lower().endswith(DIRECT_STREAM_EXTS):
        return source
    if is_youtube_url(source):
        return resolve_ytdlp_stream(source)

    req_headers = {'User-Agent': 'Mozilla/5.0'}
    if referer:
        req_headers['Referer'] = referer
    response = httpx.get(source, headers=req_headers, follow_redirects=True, timeout=10.0)
    response.raise_for_status()
    content_type = response.headers.get('content-type', '').lower()
    if 'mpegurl' in content_type:
        return pick_hls_variant_from_playlist(response.text, str(response.url)) or str(response.url)
    if any(
        ct in content_type
        for ct in ('video/', 'multipart/x-mixed-replace', 'application/octet-stream')
    ):
        return str(response.url)

    extracted = extract_stream_from_html(response.text)
    if extracted:
        kind, target = extracted
        if kind == 'youtube':
            return resolve_ytdlp_stream(target)
        if kind == 'embed' and depth < 2:
            return resolve_live_stream(target, referer=str(response.url), depth=depth + 1)
        if kind == 'hls':
            return select_hls_variant(target)

    try:
        return resolve_ytdlp_stream(source)
    except Exception:
        pass

    raise ValueError(
        'La página no expone un stream directo (.m3u8 o embed de YouTube) en su HTML; '
        'pase la URL .m3u8, YouTube o rtsp:// directamente.'
    )


class VideoFileSource:
    def __init__(self, path, loop=False):
        self.path = Path(path)
        self.loop = loop
        self.capture = cv2.VideoCapture(str(path))
        self.fps = self.capture.get(cv2.CAP_PROP_FPS)
        if not self.capture.isOpened() or not np.isfinite(self.fps) or self.fps <= 0:
            raise ValueError('Cannot open video or video has invalid FPS')

    def __iter__(self):
        index = 0
        try:
            while True:
                ok, frame = self.capture.read()
                if not ok:
                    if not self.loop:
                        break
                    self.capture.set(cv2.CAP_PROP_POS_FRAMES, 0)
                    ok, frame = self.capture.read()
                    if not ok:
                        break
                yield index, index / self.fps, frame
                index += 1
        finally:
            self.capture.release()


class LiveStreamSource:
    """Reads frames from RTSP, HTTP, or YouTube live streams with automatic reconnect."""

    def __init__(self, source: str, reconnect_delay: float = 2.0):
        self.source = source
        self.reconnect_delay = reconnect_delay
        self.fps = 15.0

    def _open_capture(self):
        stream_url = resolve_live_stream(self.source)
        capture = cv2.VideoCapture(stream_url, cv2.CAP_FFMPEG)
        capture.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        if not capture.isOpened():
            capture.release()
            raise RuntimeError(f'Unable to open live stream: {sanitize_source_label(self.source)}')
        fps = capture.get(cv2.CAP_PROP_FPS)
        if np.isfinite(fps) and 1.0 <= fps <= 120.0:
            self.fps = float(fps)
        return capture

    def __iter__(self):
        index = 0
        start_mono = time.monotonic()
        delay = self.reconnect_delay
        capture = None
        try:
            while True:
                if capture is None:
                    try:
                        capture = self._open_capture()
                        delay = self.reconnect_delay
                        print(f'Connected to live stream: {sanitize_source_label(self.source)}', flush=True)
                    except Exception as exc:
                        print(f'Stream connection failed ({exc}); retrying in {delay:.1f}s', flush=True)
                        time.sleep(delay)
                        delay = min(delay * 1.5, 15.0)
                        continue
                ok, frame = capture.read()
                if not ok or frame is None:
                    print('Live stream interrupted; reconnecting...', flush=True)
                    capture.release()
                    capture = None
                    time.sleep(delay)
                    continue
                yield index, time.monotonic() - start_mono, frame
                index += 1
        finally:
            if capture is not None:
                capture.release()


class Outbox:
    def __init__(self, path):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path)
        self.db.execute('CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, payload TEXT NOT NULL)')
        self.db.commit()

    def add(self, event):
        self.db.execute('INSERT OR IGNORE INTO outbox VALUES (?,?)', (event['event_id'], json.dumps(event)))
        self.db.commit()

    def pending_count(self) -> int:
        return int(self.db.execute('SELECT count(*) FROM outbox').fetchone()[0])

    async def flush(self, client, base, headers):
        while True:
            rows = self.db.execute('SELECT id,payload FROM outbox ORDER BY rowid LIMIT 100').fetchall()
            if not rows:
                return
            try:
                response = await client.post(
                    base + '/telemetry/events/batch',
                    json={'events': [json.loads(row[1]) for row in rows]},
                    headers=headers,
                )
                response.raise_for_status()
                acknowledged = {
                    x['event_id']
                    for x in response.json()['results']
                    if x['status'] in ('created', 'duplicate')
                }
                acknowledged.intersection_update(row[0] for row in rows)
                if not acknowledged:
                    return
                self.db.executemany(
                    'DELETE FROM outbox WHERE id=?',
                    [(row[0],) for row in rows if row[0] in acknowledged],
                )
                self.db.commit()
            except (httpx.HTTPError, ValueError, KeyError) as exc:
                print(f'Outbox retained for retry: {exc}', flush=True)
                return


def point_world(matrix, point):
    return cv2.perspectiveTransform(np.array([[point]], dtype=np.float32), matrix)[0, 0]


def side(line, point):
    a, b = line
    return (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0])


def stamp(base, seconds):
    return (base + timedelta(seconds=seconds)).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def ocr_plate(frame, box, detector, reader, evidence, intersection, event_id, captured):
    if detector is None:
        return None
    x1, y1, x2, y2 = map(int, box)
    h, w = frame.shape[:2]
    x1, y1, x2, y2 = max(0, x1), max(0, y1), min(w, x2), min(h, y2)
    crop = frame[y1:y2, x1:x2]
    if crop.size == 0:
        return None
    results = detector.predict(crop, verbose=False)
    if not results or not len(results[0].boxes):
        return None
    boxes = results[0].boxes
    best = int(boxes.conf.argmax().item())
    px1, py1, px2, py2 = map(int, boxes.xyxy[best].tolist())
    plate = crop[max(0, py1):max(0, py2), max(0, px1):max(0, px2)]
    if plate.size == 0:
        return None
    words = reader.readtext(plate, detail=1)
    if not words:
        return None
    raw = ''.join(str(word[1]) for word in words)
    text = re.sub(r'[^A-Z0-9]', '', raw.upper())
    if not text:
        return None
    confidence = float(sum(float(word[2]) for word in words) / len(words))
    date = captured[:10]
    folder = Path(evidence) / date / intersection
    folder.mkdir(parents=True, exist_ok=True)
    filename = event_id + '_plate.jpg'
    if not cv2.imwrite(str(folder / filename), plate):
        raise OSError('Could not write plate evidence')
    return {
        'text': text,
        'raw_text': raw,
        'confidence': confidence,
        'is_valid_format': bool(re.fullmatch(os.getenv('PLATE_REGEX', r'[A-Z0-9]{5,10}'), text)),
        'snapshot_url': f'/api/v1/evidences/{date}/{intersection}/{filename}',
    }


def draw_label(canvas, text, origin, bg_color, fg_color=(255, 255, 255)):
    x, y = origin
    font = cv2.FONT_HERSHEY_SIMPLEX
    scale = 0.55
    thickness = 2
    (tw, th), baseline = cv2.getTextSize(text, font, scale, thickness)
    top = max(0, y - th - baseline - 6)
    cv2.rectangle(canvas, (x, top), (x + tw + 10, top + th + baseline + 6), bg_color, -1)
    cv2.putText(canvas, text, (x + 5, top + th + 3), font, scale, fg_color, thickness, cv2.LINE_AA)


def annotate_frame(
    frame,
    image_points,
    exit_line,
    tracks_overlay,
    recent_crossings,
    hud_text,
    speed_limit,
):
    canvas = frame.copy()
    quad = np.asarray(image_points, dtype=np.int32).reshape((-1, 1, 2))
    cv2.polylines(canvas, [quad], True, (180, 160, 40), 1, cv2.LINE_AA)
    p1 = tuple(int(v) for v in exit_line[0])
    p2 = tuple(int(v) for v in exit_line[1])
    cv2.line(canvas, p1, p2, (0, 180, 255), 3, cv2.LINE_AA)
    draw_label(canvas, 'LINEA DE CRUCE', (min(p1[0], p2[0]), max(24, min(p1[1], p2[1]) - 6)), (0, 140, 210))

    for item in tracks_overlay:
        x1, y1, x2, y2 = item['box']
        kmh = item.get('speed_kmh')
        is_speeding = kmh is not None and kmh > speed_limit
        color = (40, 40, 230) if is_speeding else ((0, 180, 255) if item.get('crossed') else (60, 190, 90))
        cv2.rectangle(canvas, (x1, y1), (x2, y2), color, 2)
        parts = [f"{item['type']} #{item['track_id']}"]
        if kmh is not None:
            parts.append(f'{kmh:.1f} km/h')
        if item.get('plate'):
            parts.append(item['plate'])
        draw_label(canvas, ' | '.join(parts), (x1, max(24, y1)), color)

    cv2.rectangle(canvas, (0, 0), (canvas.shape[1], 34), (18, 28, 38), -1)
    cv2.putText(canvas, hud_text, (12, 23), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (235, 244, 250), 2, cv2.LINE_AA)

    if recent_crossings:
        y_offset = 54
        for summary in recent_crossings:
            draw_label(canvas, summary, (12, y_offset), (20, 90, 110))
            y_offset += 28
    return canvas


async def push_annotated_frame(client, api, headers, camera, frame, quality):
    ok, encoded = cv2.imencode('.jpg', frame, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        return
    try:
        await client.post(
            f'{api}/telemetry/frames/{camera}',
            content=encoded.tobytes(),
            headers={**headers, 'Content-Type': 'image/jpeg'},
            timeout=1.5,
        )
    except httpx.HTTPError:
        pass


async def run(args):
    worker = os.environ['WORKER_ID']
    token = os.environ['WORKER_TOKEN']
    intersection = os.environ['INTERSECTION_ID']
    camera = os.environ['CAMERA_ID']
    if not re.fullmatch(r'[\w-]+', intersection):
        raise ValueError('Invalid intersection ID')
    if not re.fullmatch(r'[\w-]+', camera):
        raise ValueError('Invalid camera ID')

    config = json.loads(Path(args.calibration).read_text(encoding='utf-8'))
    image = np.asarray(config['imagePoints'], dtype=np.float32)
    world = np.asarray(config['worldPoints'], dtype=np.float32)
    line = config['exitLine']
    if image.shape != (4, 2) or world.shape != (4, 2) or np.asarray(line).shape != (2, 2):
        raise ValueError('Calibration requires four image/world pairs and two exit points')
    matrix = cv2.getPerspectiveTransform(image, world)
    if abs(np.linalg.det(matrix)) < 1e-12:
        raise ValueError('Degenerate homography')

    live_mode = is_live_source(args.video)
    source_mode = detect_source_mode(args.video)
    source_label = sanitize_source_label(args.video)

    if live_mode:
        start = datetime.now(timezone.utc)
        source = LiveStreamSource(args.video)
    else:
        start = (
            datetime.fromisoformat(args.start_time.replace('Z', '+00:00'))
            if args.start_time
            else datetime.now(timezone.utc)
        )
        if start.tzinfo is None:
            raise ValueError('Start time must include timezone')
        start = start.astimezone(timezone.utc)
        source = VideoFileSource(args.video, loop=args.loop)

    model = YOLO(args.model)
    plate_detector = YOLO(args.plate_model) if args.plate_model else None
    reader = None
    if plate_detector:
        import easyocr

        reader = easyocr.Reader(['en'], gpu=False)

    outbox = Outbox(args.outbox)
    states = {}
    completed_queue = deque(maxlen=2000)
    completed_set = set()
    recent_crossings = deque(maxlen=4)
    crossed_badges = {}

    api = os.getenv('API_URL', 'http://localhost:3001/api/v1').rstrip('/')
    headers = {'X-Worker-Id': worker, 'X-Worker-Token': token}
    types = {2: 'CAR', 3: 'MOTORCYCLE', 5: 'BUS', 7: 'TRUCK'}
    speed_limit = float(os.getenv('SPEED_LIMIT_KMH', '60'))
    stream_interval = (1.0 / args.stream_fps) if args.stream_fps > 0 else 0.0
    last_stream_push = 0.0
    fps_window_start = time.monotonic()
    fps_frames = 0
    measured_fps = 0.0

    async with httpx.AsyncClient(timeout=10) as client:
        await outbox.flush(client, api, headers)
        for index, seconds, frame in source:
            fps_frames += 1
            now_mono = time.monotonic()
            if now_mono - fps_window_start >= 1.0:
                measured_fps = fps_frames / (now_mono - fps_window_start)
                fps_window_start = now_mono
                fps_frames = 0

            result = model.track(
                frame,
                persist=True,
                tracker='bytetrack.yaml',
                classes=list(types),
                verbose=False,
            )[0]

            tracks_overlay = []
            if result.boxes.id is not None:
                for box, identifier, cls, conf in zip(
                    result.boxes.xyxy.cpu().numpy(),
                    result.boxes.id.cpu().numpy(),
                    result.boxes.cls.cpu().numpy(),
                    result.boxes.conf.cpu().numpy(),
                ):
                    track = int(identifier)
                    x1, y1, x2, y2 = (int(box[0]), int(box[1]), int(box[2]), int(box[3]))
                    vehicle_type = types.get(int(cls), 'UNKNOWN')

                    if track in completed_set:
                        badge = crossed_badges.get(track)
                        if badge:
                            tracks_overlay.append({'box': (x1, y1, x2, y2), **badge, 'crossed': True})
                        continue

                    point = ((float(box[0]) + float(box[2])) / 2, float(box[3]))
                    position = point_world(matrix, point)
                    current_side = side(line, point)

                    s = states.get(track)
                    if s is None:
                        states[track] = {
                            'first': seconds,
                            'last_seen': seconds,
                            'world': position,
                            'side': current_side,
                            'frames': 1,
                            'type': vehicle_type,
                            'confidence': float(conf),
                        }
                        tracks_overlay.append(
                            {'box': (x1, y1, x2, y2), 'track_id': track, 'type': vehicle_type}
                        )
                        continue

                    s['frames'] += 1
                    s['last_seen'] = seconds
                    elapsed = seconds - s['first']
                    distance = float(np.linalg.norm(position - s['world']))
                    live_kmh = (
                        distance / elapsed * 3.6
                        if elapsed >= 0.15 and np.isfinite(distance)
                        else None
                    )

                    if s['side'] != 0 and current_side != 0 and s['side'] * current_side < 0:
                        event_id = str(uuid.uuid4())
                        captured = (
                            datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
                            if live_mode
                            else stamp(start, seconds)
                        )
                        entry_at = (
                            datetime.now(timezone.utc) - timedelta(seconds=max(0.0, elapsed))
                        ).isoformat(timespec='milliseconds').replace('+00:00', 'Z') if live_mode else stamp(start, s['first'])

                        event = {
                            'event_id': event_id,
                            'worker_id': worker,
                            'intersection_id': intersection,
                            'camera_id': camera,
                            'source_mode': source_mode,
                            'source_file': source_label,
                            'video_time_sec': round(seconds, 3),
                            'captured_at': captured,
                            'tracking': {
                                'track_id': track,
                                'frames_observed': s['frames'],
                                'entry_at': entry_at,
                                'exit_at': captured,
                            },
                            'vehicle': {'type': s['type'], 'confidence': s['confidence']},
                        }
                        final_kmh = None
                        if elapsed > 0 and np.isfinite(distance):
                            final_kmh = distance / elapsed * 3.6
                            event['speed'] = {
                                'value_kmh': final_kmh,
                                'method': 'homography',
                                'distance_meters': distance,
                                'elapsed_seconds': elapsed,
                                'confidence': min(1.0, s['frames'] / 10),
                            }
                        plate = ocr_plate(
                            frame,
                            box,
                            plate_detector,
                            reader,
                            os.getenv('EVIDENCE_DIR', 'evidences'),
                            intersection,
                            event_id,
                            captured,
                        )
                        if plate:
                            event['plate'] = plate

                        outbox.add(event)
                        if len(completed_queue) == completed_queue.maxlen:
                            evicted = completed_queue.popleft()
                            completed_set.discard(evicted)
                            crossed_badges.pop(evicted, None)
                        completed_queue.append(track)
                        completed_set.add(track)
                        del states[track]

                        plate_label = plate['text'] if plate else None
                        badge = {
                            'track_id': track,
                            'type': s['type'],
                            'speed_kmh': final_kmh,
                            'plate': plate_label,
                        }
                        crossed_badges[track] = badge
                        tracks_overlay.append({'box': (x1, y1, x2, y2), **badge, 'crossed': True})

                        summary_parts = [f"#{track} {s['type']}"]
                        if final_kmh is not None:
                            summary_parts.append(f'{final_kmh:.1f} km/h')
                        if plate_label:
                            summary_parts.append(plate_label)
                        recent_crossings.appendleft(' | '.join(summary_parts))
                    else:
                        if current_side != 0:
                            s['side'] = current_side
                        tracks_overlay.append(
                            {
                                'box': (x1, y1, x2, y2),
                                'track_id': track,
                                'type': s['type'],
                                'speed_kmh': live_kmh,
                            }
                        )

            # Prune tracks that left the scene without crossing the exit line.
            if index % 60 == 0 and states:
                stale = [tid for tid, st in states.items() if seconds - st['last_seen'] > 10.0]
                for tid in stale:
                    del states[tid]

            if not args.no_stream and (now_mono - last_stream_push >= stream_interval):
                last_stream_push = now_mono
                hud = (
                    f'{camera} | {source_mode} | {measured_fps:.1f} FPS | '
                    f'Activos: {len(states)} | Cola: {outbox.pending_count()}'
                )
                annotated = annotate_frame(
                    frame,
                    image,
                    line,
                    tracks_overlay,
                    list(recent_crossings),
                    hud,
                    speed_limit,
                )
                await push_annotated_frame(client, api, headers, camera, annotated, args.stream_quality)

            if index % 150 == 0:
                await outbox.flush(client, api, headers)

        await outbox.flush(client, api, headers)
        print('Pending events:', outbox.pending_count(), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('video', help='Local video path, RTSP URL, or YouTube live URL')
    parser.add_argument('--calibration', required=True)
    parser.add_argument('--start-time', help='Capture start ISO 8601 with timezone; defaults to processing start')
    parser.add_argument('--model', default='yolo11n.pt')
    parser.add_argument('--plate-model', default=os.getenv('PLATE_MODEL'))
    parser.add_argument('--outbox', default='/data/outbox.db')
    parser.add_argument('--loop', action='store_true', help='Loop local video files continuously for testing')
    parser.add_argument('--no-stream', action='store_true', help='Disable pushing annotated JPEG frames to backend')
    parser.add_argument('--stream-fps', type=float, default=10.0, help='Max annotated FPS pushed to backend')
    parser.add_argument('--stream-quality', type=int, default=75, help='JPEG quality (1-100) for live stream')
    args = parser.parse_args()
    asyncio.run(run(args))


if __name__ == '__main__':
    main()
