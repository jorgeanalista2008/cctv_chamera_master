import argparse
import asyncio
import json
import math
import os
import re
import sqlite3
import time
import uuid
from collections import deque
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urljoin, urlparse

from .geometry import orientation
from .lanes import LaneTracker
from .plates import matches_plate_format

if 'SSL_CERT_FILE' not in os.environ and Path('/etc/ssl/certs/ca-certificates.crt').exists():
    os.environ['SSL_CERT_FILE'] = '/etc/ssl/certs/ca-certificates.crt'

import httpx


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
        'socket_timeout': 8,
        'retries': 1,
        'extractor_retries': 1,
        'format': 'best[ext=mp4][vcodec!=none]/bestvideo[protocol^=m3u8][height<=720]/best[vcodec!=none]/bestvideo',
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
        self.connection = 0
        self.media_seconds = None

    def _open_capture(self):
        stream_url = resolve_live_stream(self.source)
        capture = cv2.VideoCapture(stream_url, cv2.CAP_FFMPEG)
        capture.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        if not capture.isOpened():
            capture.release()
            raise RuntimeError(f'Unable to open live stream: {sanitize_source_label(self.source)}')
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
                        self.connection += 1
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
                pts = capture.get(cv2.CAP_PROP_POS_MSEC) / 1000
                self.media_seconds = pts if math.isfinite(pts) and pts > 0 else None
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
    return orientation(a, b, point)


def crossing_fraction(line, previous, current, direction=None):
    before, after = side(line, previous), side(line, current)
    if before * after >= 0:
        return None
    if (direction == 'positive' and after < 0) or (direction == 'negative' and after > 0):
        return None
    fraction = before / (before - after)
    x, y = (a + fraction * (b - a) for a, b in zip(previous, current))
    (ax, ay), (bx, by) = line
    dx, dy = bx - ax, by - ay
    if 0 <= (x - ax) * dx + (y - ay) * dy <= dx * dx + dy * dy:
        return fraction
    return None


def first_crossing(lines, previous, current, direction, crossing_types=None, pedestrian=False):
    crossings = (
        (fraction, index)
        for index, line in enumerate(lines)
        if (crossing_types is None or (crossing_types[index] == 'PEDESTRIAN') == pedestrian)
        if (fraction := crossing_fraction(line, previous, current, direction)) is not None
    )
    return min(crossings, default=(None, None))


def screen_direction(previous, current):
    dx, dy = (b - a for a, b in zip(previous, current))
    if abs(dx) >= abs(dy):
        return 'RIGHT' if dx > 0 else 'LEFT'
    return 'DOWN' if dy > 0 else 'UP'


def visible_signal_phase(frame, region, crossing_type='VEHICLE'):
    x1, y1, x2, y2 = region
    if not (0 <= x1 < x2 <= frame.shape[1] and 0 <= y1 < y2 <= frame.shape[0]):
        return 'UNKNOWN'
    hue, saturation, value = cv2.split(cv2.cvtColor(frame[y1:y2, x1:x2], cv2.COLOR_BGR2HSV))
    lit = (saturation >= 95) & (value >= 145)
    if crossing_type == 'PEDESTRIAN':
        masks = {
            'WALK': (saturation <= 55) & (value >= 220),
            'DONT_WALK': lit & ((hue <= 28) | (hue >= 170)),
        }
    else:
        masks = {
            'RED': lit & ((hue <= 10) | (hue >= 170)),
            'YELLOW': lit & (hue >= 15) & (hue <= 35),
            'GREEN': lit & (hue >= 40) & (hue <= 105),
        }
    candidates = [phase for phase, mask in masks.items() if np.count_nonzero(mask) >= 3]
    return candidates[0] if len(candidates) == 1 else 'UNKNOWN'


def load_phase_timeline(path):
    intervals = json.loads(Path(path).read_text(encoding='utf-8'))
    if not isinstance(intervals, list):
        raise ValueError('Phase timeline must be a list of intervals')
    previous_end = 0
    for interval in intervals:
        if not isinstance(interval, dict):
            raise ValueError('Expected phase interval objects')
        start, end, phase = (interval.get(key) for key in ('start', 'end', 'phase'))
        if (
            any(type(value) not in (float, int) or not math.isfinite(value) for value in (start, end))
            or not previous_end <= start < end
            or phase not in ('RED', 'YELLOW', 'GREEN')
        ):
            raise ValueError('Expected ordered, nonoverlapping phase intervals in video seconds')
        previous_end = end
    return intervals


def phase_at(intervals, seconds):
    for interval in intervals:
        if interval['start'] <= seconds < interval['end']:
            return interval['phase']
    return 'UNKNOWN'


def stamp(base, seconds):
    return (base + timedelta(seconds=seconds)).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def ocr_plate(frame, box, detector, reader, evidence, intersection, event_id, captured, vehicle_type):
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
        'is_valid_format': matches_plate_format(text, vehicle_type),
        'snapshot_url': f'/api/v1/evidences/{date}/{intersection}/{filename}',
    }


def lane_evidence(recent_frames, previous, first, frame_width, frame_height, intersection, event_id, captured):
    before = next((frame for index, frame in recent_frames if index == previous.frame), None)
    after = next((frame for index, frame in recent_frames if index == first.frame), None)
    if before is None or after is None:
        return None
    after = after.copy()
    start, end = (
        (round(x * after.shape[1] / frame_width), round(y * after.shape[0] / frame_height))
        for x, y in (previous.point, first.point)
    )
    cv2.arrowedLine(after, start, end, (0, 170, 255), 3, cv2.LINE_AA, tipLength=0.22)
    montage = np.hstack((before, after))
    date = captured[:10]
    name = event_id + '_lane.jpg'
    try:
        folder = Path(os.getenv('EVIDENCE_DIR', 'evidences')) / date / intersection
        folder.mkdir(parents=True, exist_ok=True)
        if cv2.imwrite(str(folder / name), montage):
            return f'/api/v1/evidences/{date}/{intersection}/{name}'
    except (OSError, cv2.error) as error:
        print(f'{event_id}: could not save lane evidence ({error})', flush=True)
    return None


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
    exit_lines,
    signal_phases,
    crossing_types,
    lanes,
    lane_rules,
    tracks_overlay,
    recent_crossings,
    hud_text,
    speed_limit,
):
    canvas = frame.copy()
    if image_points is not None:
        quad = np.asarray(image_points, dtype=np.int32).reshape((-1, 1, 2))
        cv2.polylines(canvas, [quad], True, (180, 160, 40), 1, cv2.LINE_AA)
    for lane in lanes:
        polygon = np.asarray(lane['points'], dtype=np.int32)
        cv2.polylines(canvas, [polygon], True, (250, 200, 60), 2, cv2.LINE_AA)
        draw_label(canvas, lane['name'], tuple(polygon[0]), (100, 85, 15))
    for rule in lane_rules:
        a, b = (tuple(int(value) for value in point) for point in rule['segment'])
        cv2.line(canvas, a, b, (65, 65, 245), 3, cv2.LINE_AA)
    for index, (line, phase, crossing_type) in enumerate(zip(exit_lines, signal_phases, crossing_types), 1):
        p1, p2 = (tuple(int(v) for v in point) for point in line)
        cv2.line(canvas, p1, p2, (0, 180, 255), 3, cv2.LINE_AA)
        name = 'PEATONAL' if crossing_type == 'PEDESTRIAN' else 'CRUCE'
        phase_text = {'WALK': 'PASO', 'DONT_WALK': 'NO PASAR'}.get(phase, phase)
        label = f'{name} {index}' + (f' | {phase_text}' if phase != 'UNKNOWN' else '')
        draw_label(canvas, label, (min(p1[0], p2[0]), max(24, min(p1[1], p2[1]) - 6)), (0, 140, 210))


    for item in tracks_overlay:
        x1, y1, x2, y2 = item['box']
        kmh = item.get('speed_kmh')
        is_speeding = kmh is not None and kmh > speed_limit
        color = (40, 40, 230) if is_speeding else ((0, 180, 255) if item.get('crossed') else (60, 190, 90))
        cv2.rectangle(canvas, (x1, y1), (x2, y2), color, 2)
        if trajectory := item.get('trajectory'):
            a, b = (tuple(int(value) for value in point) for point in trajectory)
            cv2.arrowedLine(canvas, a, b, color, 3, cv2.LINE_AA, tipLength=0.25)
        parts = [f"{item['type']} #{item['track_id']}"]
        if kmh is not None:
            parts.append(f'{kmh:.1f} km/h')
        if is_speeding:
            parts.append('EXCESO DE VELOCIDAD')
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


async def push_frame(client, api, headers, camera, frame, quality, *, reference=False, signal_phases=()):
    ok, encoded = cv2.imencode('.jpg', frame, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        return
    try:
        await client.post(
            f'{api}/telemetry/frames/{camera}',
            content=encoded.tobytes(),
            params={'reference': '1', **({'phases': ','.join(signal_phases)} if signal_phases else {})} if reference else None,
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

    api = os.getenv('API_URL', 'http://localhost:3001/api/v1').rstrip('/')
    headers = {'X-Worker-Id': worker, 'X-Worker-Token': token}
    registered = None
    if not args.video or not args.calibration:
        async with httpx.AsyncClient(timeout=10) as client:
            response = await client.get(f'{api}/worker/cameras/{camera}', headers=headers)
            response.raise_for_status()
            registered = response.json()
    video = args.video or registered['sourceUrl']
    config = (
        json.loads(Path(args.calibration).read_text(encoding='utf-8'))
        if args.calibration else registered['calibration']
    )
    image = None
    matrix = None
    lines = []
    signal_regions = []
    crossing_types = []
    measure_speed = False
    lanes = []
    lane_rules = []
    if config is not None:
        image = np.asarray(config['imagePoints'], dtype=np.float32)
        world = np.asarray(config['worldPoints'], dtype=np.float32)
        lines = config.get('exitLines')
        if lines is None:
            lines = [config['exitLine']]
        if lines == [None]:
            lines = []
        lanes = config.get('lanes') or []
        lane_rules = config.get('laneRules') or []
        if image.shape != (4, 2) or world.shape != (4, 2) or not (lines or lanes):
            raise ValueError('Calibration requires four image/world pairs and at least one exit line')
        for line in lines:
            if np.asarray(line).shape != (2, 2) or line[0] == line[1]:
                raise ValueError('Each exit line requires two distinct endpoints')
        if not all(np.isfinite(points).all() for points in (image, world, np.asarray(lines, dtype=float))):
            raise ValueError('Calibration coordinates must be finite')
        signal_regions = config.get('signalRegions', [None] * len(lines))
        if len(signal_regions) != len(lines) or any(
            region is not None and (not isinstance(region, list) or len(region) != 4
                                    or any(type(value) is not int for value in region))
            for region in signal_regions
        ):
            raise ValueError('Provide one pixel rectangle or null per exit line')
        crossing_types = config.get('crossingTypes', ['VEHICLE'] * len(lines))
        if len(crossing_types) != len(lines) or any(kind not in ('VEHICLE', 'PEDESTRIAN') for kind in crossing_types):
            raise ValueError('Provide one valid crossing type per exit line')
        signal_history = [deque(maxlen=3) for _ in lines]
        measure_speed = config.get('measureSpeed', True)
        matrix = cv2.getPerspectiveTransform(image, world)
        if abs(np.linalg.det(matrix)) < 1e-12:
            raise ValueError('Degenerate homography')

    else:
        signal_history = []
        print(f'{camera}: preview only; save a camera calibration and restart to record crossings', flush=True)

    live_mode = is_live_source(video)
    if args.phase_timeline and (live_mode or args.loop or not args.crossing_direction):
        raise ValueError('Phase timeline requires a local video without loop and a crossing direction')
    if args.phase_timeline and crossing_types != ['VEHICLE']:
        raise ValueError('A phase timeline is supported for a single exit line')
    phases = load_phase_timeline(args.phase_timeline) if args.phase_timeline else []
    source_mode = detect_source_mode(video)
    source_label = sanitize_source_label(video)

    if live_mode:
        start = datetime.now(timezone.utc)
        source = LiveStreamSource(video)
    else:
        start = (
            datetime.fromisoformat(args.start_time.replace('Z', '+00:00'))
            if args.start_time
            else datetime.now(timezone.utc)
        )
        if start.tzinfo is None:
            raise ValueError('Start time must include timezone')
        start = start.astimezone(timezone.utc)
        source = VideoFileSource(video, loop=args.loop)

    inference_size = args.inference_size or (416 if live_mode else 640)
    inference_threads = args.inference_threads if args.inference_threads is not None else (1 if live_mode else None)
    if inference_threads is not None:
        import torch

        torch.set_num_threads(inference_threads)
        cv2.setNumThreads(inference_threads)
    model = YOLO(args.model) if config is not None else None
    if model is not None:
        print(f'{camera}: YOLO input {inference_size}px; CPU threads {inference_threads or "auto"}', flush=True)
    plate_detector = YOLO(args.plate_model) if model is not None and args.plate_model else None
    reader = None
    if plate_detector:
        import easyocr

        reader = easyocr.Reader(['en'], gpu=False)

    lane_tracker = LaneTracker(lanes, lane_rules)
    recent_frames = deque(maxlen=12)
    outbox = Outbox(args.outbox)
    states = {}
    completed_queue = deque(maxlen=2000)
    completed_set = set()
    recent_crossings = deque(maxlen=4)
    crossed_badges = {}

    types = {2: 'CAR', 3: 'MOTORCYCLE', 5: 'BUS', 7: 'TRUCK'} if lanes or 'VEHICLE' in crossing_types else {}
    if 'PEDESTRIAN' in crossing_types:
        types[0] = 'PERSON'
    speed_limit = float((registered or {}).get('speedLimitKmh', os.getenv('SPEED_LIMIT_KMH') or '60'))
    stream_interval = (1.0 / args.stream_fps) if args.stream_fps > 0 else 0.0
    last_stream_push = 0.0
    last_reference_push = -math.inf
    last_outbox_flush = time.monotonic()
    fps_window_start = time.monotonic()
    fps_frames = 0
    measured_fps = 0.0
    connection = None
    stats_path = Path(os.environ['CCTV_WORKER_CHILD_STATS']) if 'CCTV_WORKER_CHILD_STATS' in os.environ else None
    last_stats = -math.inf

    async with httpx.AsyncClient(timeout=10) as client:
        await outbox.flush(client, api, headers)
        for index, seconds, frame in source:
            media_seconds = source.media_seconds if live_mode else seconds
            if live_mode and connection != source.connection:
                states.clear()
                lane_tracker.tracks.clear()
                recent_frames.clear()
                completed_queue.clear()
                completed_set.clear()
                crossed_badges.clear()
                connection = source.connection
                for history in signal_history:
                    history.clear()
            signal_phases = []
            for region, history, crossing_type in zip(signal_regions, signal_history, crossing_types):
                history.append(visible_signal_phase(frame, region, crossing_type) if region else 'UNKNOWN')
                signal_phases.append(history[-1] if len(history) == 3 and len(set(history)) == 1 else 'UNKNOWN')
            fps_frames += 1
            now_mono = time.monotonic()
            if now_mono - fps_window_start >= 1.0:
                measured_fps = fps_frames / (now_mono - fps_window_start)
                fps_window_start = now_mono
                fps_frames = 0

            if stats_path and now_mono - last_stats >= 3:
                last_stats = now_mono
                temp_stats = stats_path.with_suffix('.tmp')
                temp_stats.write_text(json.dumps({'fps': round(measured_fps, 1)}))
                temp_stats.replace(stats_path)

            if not args.no_stream and now_mono - last_reference_push >= 3:
                last_reference_push = now_mono
                await push_frame(client, api, headers, camera, frame, args.stream_quality, reference=True,
                                 signal_phases=signal_phases)

            if model is None:
                if not args.no_stream and now_mono - last_stream_push >= stream_interval:
                    last_stream_push = now_mono
                    draw_label(frame, 'VISTA PREVIA | SIN CALIBRACION', (10, 32), (20, 90, 110))
                    await push_frame(client, api, headers, camera, frame, args.stream_quality)
                continue

            if lane_rules:
                scale = min(1.0, 900 / frame.shape[1])
                preview = cv2.resize(frame, (round(frame.shape[1] * scale), round(frame.shape[0] * scale)))
                recent_frames.append((index, preview))

            result = model.track(
                frame,
                persist=True,
                tracker='bytetrack.yaml',
                imgsz=inference_size,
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

                    point = ((float(box[0]) + float(box[2])) / 2, float(box[3]))
                    if lanes and vehicle_type != 'PERSON':
                        change = lane_tracker.observe(track, point, seconds, index)
                        if change:
                            previous, first, restricted = change
                            event_id = str(uuid.uuid4())
                            captured = stamp(start, first.timestamp)
                            transition = {
                                'from_lane': lane_tracker.names[previous.lane],
                                'to_lane': lane_tracker.names[first.lane],
                                'restricted': restricted,
                                'trajectory': [list(previous.point), list(first.point)],
                            }
                            if restricted:
                                evidence = lane_evidence(recent_frames, previous, first, frame.shape[1], frame.shape[0],
                                                         intersection, event_id, captured)
                                if evidence:
                                    transition['snapshot_url'] = evidence
                            event = {
                                'event_id': event_id,
                                'worker_id': worker,
                                'intersection_id': intersection,
                                'camera_id': camera,
                                'source_mode': source_mode,
                                'source_file': source_label,
                                'video_time_sec': round(first.timestamp, 3),
                                'captured_at': captured,
                                'tracking': {
                                    'track_id': track, 'frames_observed': 3,
                                    'entry_at': stamp(start, previous.timestamp), 'exit_at': captured,
                                },
                                'vehicle': {'type': vehicle_type, 'confidence': float(conf)},
                                'crossing_direction': screen_direction(previous.point, first.point),
                                'lane_change': transition,
                            }
                            plate = ocr_plate(
                                frame, box, plate_detector, reader, os.getenv('EVIDENCE_DIR', 'evidences'),
                                intersection, event_id, captured, vehicle_type,
                            )
                            if plate:
                                event['plate'] = plate
                            outbox.add(event)
                            recent_crossings.appendleft(
                                f"{transition['from_lane']} > {transition['to_lane']}" +
                                (' | REVISAR' if restricted else '')
                            )

                    if track in completed_set:
                        badge = crossed_badges.get(track)
                        if badge:
                            tracks_overlay.append({'box': (x1, y1, x2, y2), **badge, 'crossed': True})
                        continue

                    position = point_world(matrix, point)
                    on_line = any(side(line, point) == 0 for line in lines)

                    s = states.get(track)
                    if s is None:
                        states[track] = {
                            'first': seconds,
                            'last_seen': seconds,
                            'world': position,
                            'last_point': point,
                            'last_time': seconds,
                            'last_media': media_seconds,
                            'last_signal_phases': signal_phases,
                            'first_media': media_seconds,
                            'frames': 1,
                            'type': vehicle_type,
                            'confidence': float(conf),
                        }
                        tracks_overlay.append(
                            {'box': (x1, y1, x2, y2), 'track_id': track, 'type': vehicle_type}
                        )
                        continue

                    pedestrian = s['type'] == 'PERSON'
                    s['frames'] += 1
                    s['last_seen'] = seconds
                    elapsed = (
                        media_seconds - s['first_media']
                        if media_seconds is not None and s['first_media'] is not None
                        else 0
                    )
                    distance = float(np.linalg.norm(position - s['world']))
                    live_kmh = (
                        distance / elapsed * 3.6
                        if measure_speed and not pedestrian and elapsed >= 0.15 and np.isfinite(distance)
                        else None
                    )

                    fraction, line_index = first_crossing(
                        lines, s['last_point'], point, args.crossing_direction, crossing_types, pedestrian
                    )
                    if fraction is not None:
                        crossed_at = s['last_time'] + fraction * (seconds - s['last_time'])
                        if (
                            media_seconds is not None and s['last_media'] is not None
                            and media_seconds > s['last_media'] and elapsed > 0
                        ):
                            crossing_media = s['last_media'] + fraction * (media_seconds - s['last_media'])
                            elapsed = crossing_media - s['first_media']
                            crossing_point = tuple(
                                a + fraction * (b - a) for a, b in zip(s['last_point'], point)
                            )
                            distance = float(np.linalg.norm(point_world(matrix, crossing_point) - s['world']))
                        else:
                            elapsed = 0
                        event_id = str(uuid.uuid4())
                        captured = stamp(start, crossed_at)
                        entry_at = stamp(start, s['first'])

                        phase = phase_at(phases, crossed_at)
                        if not args.phase_timeline and signal_phases[line_index] == s['last_signal_phases'][line_index]:
                            phase = signal_phases[line_index]
                        event = {
                            'event_id': event_id,
                            'worker_id': worker,
                            'intersection_id': intersection,
                            'camera_id': camera,
                            'source_mode': source_mode,
                            'source_file': source_label,
                            'video_time_sec': round(crossed_at, 3),
                            'traffic_light_phase': phase,
                            'crossing_line': line_index + 1,
                            'crossing_direction': screen_direction(s['last_point'], point),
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
                        if measure_speed and not pedestrian and elapsed >= 0.15 and np.isfinite(distance):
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
                            None if pedestrian else plate_detector,
                            reader,
                            os.getenv('EVIDENCE_DIR', 'evidences'),
                            intersection,
                            event_id,
                            captured,
                            vehicle_type,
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
                            'trajectory': (s['last_point'], point),
                        }
                        crossed_badges[track] = badge
                        tracks_overlay.append({'box': (x1, y1, x2, y2), **badge, 'crossed': True})

                        summary_parts = [f"CRUCE {line_index + 1} | #{track} {s['type']} | {phase}"]
                        if final_kmh is not None:
                            summary_parts.append(f'{final_kmh:.1f} km/h')
                        if plate_label:
                            summary_parts.append(plate_label)
                        recent_crossings.appendleft(' | '.join(summary_parts))
                    else:
                        if not on_line:
                            s['last_point'] = point
                            s['last_time'] = seconds
                            s['last_media'] = media_seconds
                            s['last_signal_phases'] = signal_phases
                        tracks_overlay.append(
                            {
                                'box': (x1, y1, x2, y2),
                                'track_id': track,
                                'type': s['type'],
                                'speed_kmh': live_kmh,
                            }
                        )

            # Prune tracks that left the scene without crossing the exit line.
            if index % 60 == 0:
                lane_tracker.prune(seconds)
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
                    image if measure_speed else None,
                    lines,
                    signal_phases,
                    crossing_types,
                    lanes,
                    lane_rules,
                    tracks_overlay,
                    list(recent_crossings),
                    hud,
                    speed_limit,
                )
                await push_frame(client, api, headers, camera, annotated, args.stream_quality)

            if now_mono - last_outbox_flush >= 5 or index % 150 == 0:
                last_outbox_flush = now_mono
                await outbox.flush(client, api, headers)

        await outbox.flush(client, api, headers)
        print('Pending events:', outbox.pending_count(), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('video', nargs='?', help='Source override; defaults to the registered camera URL')
    parser.add_argument('--calibration', help='Calibration file override; defaults to the registered calibration')
    parser.add_argument('--start-time', help='Capture start ISO 8601 with timezone; defaults to processing start')
    parser.add_argument('--model', default='yolo11n.pt')
    parser.add_argument('--inference-size', type=int,
                        help='YOLO input size in pixels (default: 416 live, 640 local video)')
    parser.add_argument('--inference-threads', type=int,
                        help='CPU thread limit for PyTorch and OpenCV (default: one per live worker)')
    parser.add_argument('--plate-model', default=os.getenv('PLATE_MODEL'))
    parser.add_argument('--outbox', default='/data/outbox.db')
    parser.add_argument('--phase-timeline', help='JSON file containing observed signal phases by video time')
    parser.add_argument('--crossing-direction', choices=('positive', 'negative'),
                        help='Destination side of the oriented stop line for the monitored approach')
    parser.add_argument('--loop', action='store_true', help='Loop local video files continuously for testing')
    parser.add_argument('--no-stream', action='store_true', help='Disable pushing annotated JPEG frames to backend')
    parser.add_argument('--stream-fps', type=float, default=10.0, help='Max annotated FPS pushed to backend')
    parser.add_argument('--stream-quality', type=int, default=75, help='JPEG quality (1-100) for live stream')
    args = parser.parse_args()
    if args.inference_size is not None and (args.inference_size < 32 or args.inference_size % 32):
        parser.error('--inference-size must be a positive multiple of 32')
    if args.inference_threads is not None and args.inference_threads < 1:
        parser.error('--inference-threads must be positive')
    if 'CCTV_WORKER_CHILD_STATS' not in os.environ:
        from .supervisor import supervise

        raise SystemExit(supervise(args))

    global cv2, np, YOLO
    import cv2
    import numpy as np
    from ultralytics import YOLO

    asyncio.run(run(args))


if __name__ == '__main__':
    main()
