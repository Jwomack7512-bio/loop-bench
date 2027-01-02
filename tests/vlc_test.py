"""Muted VLC smoke test. Uses a synthetic AVI in a temporary folder."""
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import vlc_bridge as bridge
import vlc_player

FF = ROOT / 'tools' / 'ffmpeg.exe'
if not FF.is_file():
    FF = shutil.which('ffmpeg')


class ComparisonTest(unittest.TestCase):
    def test_shared_drop_and_packets(self):
        # A dropped file is staged only once, including when the editor closes first.
        handler = Mock()
        handler.receive.side_effect = lambda out, limit: out.write(b"original")
        ids = []
        handler.send_json.side_effect = lambda result: ids.append(result['id'])
        def video(path, preview=False):
            return SimpleNamespace(path=path, preview=preview, info={}, close=Mock(), closed=False,
                                   changed=threading.Condition(), serial=1, picture=(2, 2, b"data"), position=0,
                                   playing=True, rounds=0, error=None, revision=1)

        self.addCleanup(bridge.shutdown)
        with patch.object(vlc_player, 'Video', side_effect=video):
            bridge.open_video(handler, {'name': ['sample.avi']}, None)
            for _ in range(6):
                bridge.open_video(handler, {'parent': [ids[0]]}, None)
        handler.receive.assert_called_once()
        original = Path(bridge.session(ids[0]).path)
        bridge.close(ids[0])
        self.assertEqual(original.read_bytes(), b"original")
        self.assertTrue(all(Path(bridge.session(k).path) == original for k in ids[1:]))
        # Disconnect after one complete group of tagged pictures.
        packets = []
        def write(data):
            packets.append(data)
            if len(packets) == 12:
                raise BrokenPipeError()
        handler.wfile.write.side_effect = write
        bridge.frames(handler, ','.join(ids[1:]))
        for i in range(6):
            self.assertEqual(struct.unpack('<9I', packets[2*i])[:4], (i, 4, 2, 2))
            self.assertEqual(packets[2*i+1], b'data')
            self.assertTrue(original.exists())
            bridge.close(ids[i+1])
        self.assertFalse(original.exists())


@unittest.skipUnless(bridge.available() and FF, 'requires VLC 3 and FFmpeg for the test fixture')
class PlaybackTest(unittest.TestCase):
    def test_direct(self):
        with tempfile.TemporaryDirectory() as tmp:
            old = bridge.STORE
            self.addCleanup(setattr, bridge, 'STORE', old)
            bridge.STORE = str(Path(tmp) / 'chosen.json')
            path = Path(tmp) / 'sample test.avi'
            subprocess.run([str(FF), '-v', 'error', '-f', 'lavfi', '-i',
                            'testsrc2=size=320x180:rate=20:duration=4', '-c:v', 'mjpeg',
                            '-pix_fmt', 'yuvj420p', str(path)], check=True)
            before = path.stat()
            item = bridge.remember(str(path))
            self.assertIsNone(bridge.resolve(str(path)))
            self.assertEqual(bridge.resolve(item['selected']), str(path))
            video = vlc_player.Video(str(path))
            try:
                self.assertEqual((video.info['width'], video.info['height']), (320, 180))
                self.assertAlmostEqual(video.info['duration'], 4, places=1)
                initial = video.picture[2]
                video.control(dict(playing=False, muted=True, rate=1, seek=1500))
                self.wait_for(lambda: video.picture[2] != initial)
                video.control(dict(playing=True, muted=True, rate=1, seek=500, loop=[500, 1300]))
                self.wait_for(lambda: video.rounds > 0)
                video.control(dict(playing=False, muted=True, rate=.5, seek=1000))
                self.assertFalse(video.playing)
                self.assertEqual(video.position, 1000)
            finally:
                video.close()
            self.assertEqual(before.st_mtime_ns, path.stat().st_mtime_ns)
            self.assertEqual(before.st_size, path.stat().st_size)
            self.assertFalse(list(Path(tmp).glob('*.mp4')))

    def wait_for(self, predicate):
        until = time.monotonic() + 6
        while not predicate() and time.monotonic() < until:
            time.sleep(.05)
        self.assertTrue(predicate())


if __name__ == '__main__':
    unittest.main()
