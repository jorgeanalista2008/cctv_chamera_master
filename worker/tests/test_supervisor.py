from argparse import Namespace
from contextlib import nullcontext
import os
import signal
import unittest
from unittest.mock import Mock, patch

from traffic_worker import supervisor


class CameraSupervisorTest(unittest.TestCase):
    def test_pausing_stops_inference_and_reactivating_starts_a_new_process(self):
        environment = {
            'CAMERA_ID': 'cam-02', 'WORKER_ID': 'worker', 'WORKER_TOKEN': 'secret',
        }
        args = Namespace(video=None, calibration=None, outbox='queue.db', loop=False)
        initial, resumed = Mock(), Mock()
        initial.poll.return_value = None
        resumed.poll.return_value = None
        client = Mock()
        statuses = []
        shutdown = {}

        def register_signal(number, handler):
            shutdown[number] = handler

        def report(_url, *, json, headers):
            statuses.append(json)
            responses = [
                {'enabled': True, 'sourceRevision': 0},
                {'enabled': False, 'sourceRevision': 0},
                {'enabled': False, 'sourceRevision': 0},
                {'enabled': True, 'sourceRevision': 0},
                {'enabled': True, 'sourceRevision': 0},
            ]
            if len(statuses) == 3:
                initial.terminate.assert_called_once()
                initial.wait.assert_called_once_with(timeout=3)
                launch.assert_called_once()
            if len(statuses) == 5:
                shutdown[signal.SIGTERM](None, None)
            response = Mock()
            response.json.return_value = responses[min(len(statuses) - 1, 4)]
            return response

        client.post.side_effect = report
        with patch.dict(os.environ, environment), patch.object(supervisor.signal, 'signal', register_signal), \
                patch.object(supervisor.httpx, 'Client', return_value=nullcontext(client)), \
                patch.object(supervisor, 'pending_events', return_value=2), \
                patch.object(supervisor.time, 'sleep'), \
                patch.object(supervisor.subprocess, 'Popen', side_effect=[initial, resumed]) as launch:
            self.assertEqual(supervisor.supervise(args), 0)

        self.assertEqual(launch.call_count, 2)
        self.assertEqual(statuses[2], {'state': 'paused', 'pending': 2})
        self.assertEqual(statuses[-1], {'state': 'stopped'})
        resumed.terminate.assert_called_once()
