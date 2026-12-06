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

if __name__ == '__main__': unittest.main()
