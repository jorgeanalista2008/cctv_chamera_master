"""Keep the camera control loop separate from blocking video and inference."""
import json
import os
from pathlib import Path
import re
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time

import httpx


def stop(child):
    if child is None or child.poll() is not None:
        return
    child.terminate()
    try:
        child.wait(timeout=3)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait()


def pending_events(path):
    try:
        with sqlite3.connect(Path(path).resolve().as_uri() + '?mode=ro', uri=True, timeout=0.2) as db:
            return db.execute('SELECT count(*) FROM outbox').fetchone()[0]
    except sqlite3.Error:
        return None


def supervise(args):
    camera = os.environ['CAMERA_ID']
    if not re.fullmatch(r'[\w-]+', camera):
        raise ValueError('Invalid camera ID')
    api = os.getenv('API_URL', 'http://localhost:3001/api/v1').rstrip('/')
    headers = {'X-Worker-Id': os.environ['WORKER_ID'], 'X-Worker-Token': os.environ['WORKER_TOKEN']}
    explicit = bool(args.video and args.calibration)
    stopped = False

    def shutdown(_signum, _frame):
        nonlocal stopped
        stopped = True

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    command = [sys.executable, '-m', 'traffic_worker', *sys.argv[1:]]
    child = None
    revision = None
    state = 'starting'
    started_at = 0.0
    with tempfile.TemporaryDirectory(prefix='cctv-worker-') as directory, httpx.Client(timeout=3) as client:
        stats_path = Path(directory) / 'stats.json'
        env = {**os.environ, 'CCTV_WORKER_CHILD_STATS': str(stats_path)}
        def run_explicit():
            nonlocal child
            child = subprocess.Popen(command, env=env)
            while not stopped and child.poll() is None:
                time.sleep(0.2)
            return child.returncode or 0

        try:
            while not stopped:
                status = {'state': state}
                pending = pending_events(args.outbox)
                if pending is not None:
                    status['pending'] = pending
                if child is not None and child.poll() is not None:
                    status['state'] = 'stopped'
                if child is not None and child.poll() is None:
                    status['state'] = 'starting'
                    if stats_path.exists():
                        status['state'] = 'stalled'
                        if time.time() - stats_path.stat().st_mtime < 15:
                            status.update(state='processing', fps=json.loads(stats_path.read_text())['fps'])
                    elif time.monotonic() - started_at > 45:
                        status['state'] = 'stalled'

                try:
                    response = client.post(f'{api}/worker/cameras/{camera}/status', json=status, headers=headers)
                    if response.status_code == 404 and explicit and revision is None:
                        # Keep the existing offline-file/explicit-source entry point.
                        return run_explicit()
                    response.raise_for_status()
                    config = response.json()
                except (httpx.HTTPError, ValueError) as error:
                    if isinstance(error, httpx.RequestError) and explicit and revision is None and '://' not in args.video:
                        return run_explicit()
                    print(f'{camera}: control de cámara sin conexión ({type(error).__name__})', flush=True)
                else:
                    if child is not None and child.poll() is not None:
                        if child.returncode == 0 and args.video and not args.loop:
                            return 0
                        child = None
                    if not config['enabled']:
                        stop(child)
                        child = None
                        if state != 'paused':
                            print(f'{camera}: vigilancia pausada', flush=True)
                        state = 'paused'
                    else:
                        speed_limit = config.get('speedLimitKmh')
                        current_revision = (config['sourceRevision'], speed_limit)
                        if revision != current_revision:
                            stop(child)
                            child = None
                            revision = current_revision
                        if child is None and not stopped:
                            stats_path.unlink(missing_ok=True)
                            child_env = env if speed_limit is None else {**env, 'SPEED_LIMIT_KMH': str(speed_limit)}
                            child = subprocess.Popen(command, env=child_env)
                            started_at = time.monotonic()
                        state = 'starting'

                for _ in range(20):
                    if stopped:
                        break
                    time.sleep(0.2)
        finally:
            stop(child)
            try:
                client.post(f'{api}/worker/cameras/{camera}/status', json={'state': 'stopped'}, headers=headers)
            except httpx.HTTPError:
                pass
    return 0
