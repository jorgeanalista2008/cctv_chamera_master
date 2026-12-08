import asyncio
import importlib
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

# The queue is independent of inference; isolate it from heavy vision libraries.
for name in ('cv2', 'numpy', 'ultralytics'):
    sys.modules.setdefault(name, types.ModuleType(name))
sys.modules['ultralytics'].YOLO = object
try:
    import httpx
except ImportError:
    httpx = types.ModuleType('httpx')
    httpx.HTTPError = type('HTTPError', (Exception,), {})
    sys.modules['httpx'] = httpx
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
worker = importlib.import_module('traffic_worker.__main__')

class Response:
    def raise_for_status(self): pass
    def json(self): return {'results': [{'event_id': 'one', 'status': 'created'}]}
class Client:
    async def post(self, *args, **kwargs): return Response()
class FailingClient:
    async def post(self, *args, **kwargs): raise httpx.HTTPError('offline')
def run_immediate(coroutine):
    try:
        coroutine.send(None)
    except StopIteration:
        return
    raise AssertionError('Unexpected suspension')

class OutboxTest(unittest.TestCase):
    def test_persists_when_offline_and_removes_only_acknowledged(self):
        with tempfile.TemporaryDirectory() as directory:
            dbpath = str(Path(directory) / 'outbox.db')
            box = worker.Outbox(dbpath)
            box.add({'event_id':'one'})
            box.add({'event_id':'two'})
            run_immediate(box.flush(FailingClient(), 'http://localhost', {}))
            self.assertEqual(box.db.execute('SELECT count(*) FROM outbox').fetchone()[0], 2)
            box.db.close()
            box = worker.Outbox(dbpath)
            run_immediate(box.flush(Client(), 'http://localhost', {}))
            self.assertEqual(box.db.execute('SELECT id FROM outbox').fetchall(), [('two',)])
            box.db.close()

    def test_source_mode_detection_and_url_sanitization(self):
        self.assertEqual(worker.detect_source_mode('/videos/input.mp4'), 'VIDEO_FILE')
        self.assertEqual(worker.detect_source_mode('rtsp://user:secret@192.168.1.20:554/h264'), 'RTSP')
        self.assertEqual(
            worker.detect_source_mode('https://www.youtube.com/watch?v=_0wPODlF9wU'),
            'YOUTUBE',
        )
        self.assertEqual(
            worker.sanitize_source_label('rtsp://user:secret@192.168.1.20:554/h264'),
            'rtsp://192.168.1.20:554/h264',
        )
        self.assertEqual(worker.sanitize_source_label('/videos/demo.mp4'), 'demo.mp4')

    def test_side_sign_change(self):
        line = [[0, 100], [500, 100]]
        self.assertLess(worker.side(line, (250, 90)), 0)
        self.assertGreater(worker.side(line, (250, 110)), 0)
        self.assertEqual(worker.side(line, (250, 100)), 0)

    def test_crossing_requires_segment_and_monitored_direction(self):
        line = [[0, 100], [500, 100]]
        self.assertAlmostEqual(worker.crossing_fraction(line, (250, 90), (250, 130), 'positive'), 0.25)
        self.assertIsNone(worker.crossing_fraction(line, (550, 90), (550, 130)))
        self.assertIsNone(worker.crossing_fraction(line, (250, 130), (250, 90), 'positive'))
        self.assertIsNone(worker.crossing_fraction(line, (250, 90), (250, 100)))

    def test_selects_first_of_multiple_crossing_lines(self):
        lines = [[[5, 15], [15, 15]], [[5, 10], [15, 10]]]
        self.assertEqual(worker.first_crossing(lines, (10, 0), (10, 20), None), (0.5, 1))
        self.assertEqual(worker.first_crossing(lines, (20, 0), (20, 20), None), (None, None))

    def test_pedestrian_crosses_only_pedestrian_line(self):
        lines = [[[5, 10], [15, 10]], [[5, 15], [15, 15]]]
        kinds = ['VEHICLE', 'PEDESTRIAN']
        self.assertEqual(worker.first_crossing(lines, (10, 0), (10, 20), None, kinds, True), (0.75, 1))
        self.assertEqual(worker.first_crossing(lines, (10, 0), (10, 20), None, kinds, False), (0.5, 0))
        self.assertEqual(worker.screen_direction((10, 20), (12, 3)), 'UP')
        self.assertEqual(worker.screen_direction((10, 20), (5, 21)), 'LEFT')

    def test_lane_transition_requires_stability_and_directional_rule(self):
        lanes = [
            {'id': 'a', 'name': 'Carril A', 'points': [[0, 0], [10, 0], [10, 30], [0, 30]]},
            {'id': 'b', 'name': 'Carril B', 'points': [[10, 0], [20, 0], [20, 30], [10, 30]]},
        ]
        rule = {'fromLane': 'a', 'toLane': 'b', 'segment': [[10, 0], [10, 15]]}
        tracker = worker.LaneTracker(lanes, [rule])
        for frame, x in enumerate([8, 8, 8, 11, 8, 11, 12]):
            self.assertIsNone(tracker.observe(1, (x, 8), frame / 10, frame))
        origin, destination, restricted = tracker.observe(1, (13, 8), 0.7, 7)
        self.assertEqual((origin.lane, destination.lane, restricted), ('a', 'b', True))
        self.assertIsNone(tracker.observe(1, (9, 8), 0.8, 8))
        self.assertIsNone(tracker.observe(1, (8, 8), 0.9, 9))
        self.assertFalse(tracker.observe(1, (7, 8), 1.0, 10)[2])
        for frame, x in enumerate([8, 8, 8, 11, 12]):
            self.assertIsNone(tracker.observe(2, (x, 20), frame / 10, frame))
        self.assertFalse(tracker.observe(2, (13, 20), 0.5, 5)[2])

    def test_phase_at_boundary_and_gap(self):
        phases = [{'start': 1, 'end': 2, 'phase': 'GREEN'}, {'start': 2, 'end': 3, 'phase': 'RED'}]
        self.assertEqual(worker.phase_at(phases, 1.99), 'GREEN')
        self.assertEqual(worker.phase_at(phases, 2), 'RED')
        self.assertEqual(worker.phase_at(phases, 3), 'UNKNOWN')

    def test_extract_stream_from_html(self):
        yt_html = '<iframe src="https://www.youtube.com/embed/abc123XYZ_9?autoplay=1"></iframe>'
        self.assertEqual(
            worker.extract_stream_from_html(yt_html),
            ('youtube', 'https://www.youtube.com/watch?v=abc123XYZ_9'),
        )
        hls_html = '<script>const src="https://cdn.example.com/live/town-square/playlist.m3u8?token=1";</script>'
        self.assertEqual(
            worker.extract_stream_from_html(hls_html),
            ('hls', 'https://cdn.example.com/live/town-square/playlist.m3u8?token=1'),
        )
        embed_html = '<div data-player="https://cams.seejh.ai/embed/townsquarecache"></div>'
        self.assertEqual(
            worker.extract_stream_from_html(embed_html),
            ('embed', 'https://cams.seejh.ai/embed/townsquarecache'),
        )
        self.assertIsNone(worker.extract_stream_from_html('<html><body>No stream</body></html>'))

    def test_pick_hls_variant_prefers_720p(self):
        playlist = (
            '#EXTM3U\n'
            '#EXT-X-STREAM-INF:RESOLUTION=1920x1080,BANDWIDTH=2000000\n'
            'stream_1080.m3u8\n'
            '#EXT-X-STREAM-INF:RESOLUTION=1280x720,BANDWIDTH=1300000\n'
            'stream_720.m3u8?token=abc\n'
            '#EXT-X-STREAM-INF:RESOLUTION=640x360,BANDWIDTH=600000\n'
            'stream_360.m3u8\n'
        )
        self.assertEqual(
            worker.pick_hls_variant_from_playlist(playlist, 'https://cdn.example.com/manifest/video.m3u8'),
            'https://cdn.example.com/manifest/stream_720.m3u8?token=abc',
        )

if __name__ == '__main__': unittest.main()
