"""Clip library integration checks. Use temporary originals and an isolated library."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import loop_bench as lb


@unittest.skipUnless(lb.find_ffmpeg(), "requires FFmpeg")
class LibraryTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for patch in (mock.patch.object(lb, "default_output_dir", return_value=tmp.name),
                      mock.patch.object(lb, "CACHE_DIR", str(self.root / "cache")),
                      mock.patch.dict(lb.CONFIG, output_dir=tmp.name)):
            patch.start()
            self.addCleanup(patch.stop)
        self.options = dict(start=.5, end=1.5, count=20, name="A/B", speed=.5, mirror=True)
        self.ff = lb.find_ffmpeg()
        self.probe = Path(self.ff).with_name("ffprobe.exe" if os.name == "nt" else "ffprobe")
        self.src = self.root / "sample.avi"
        self.run_tool(self.ff, "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=20:duration=2",
                      "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "mpeg4", "-c:a", "pcm_s16le", self.src)

    def run_tool(self, exe, *args):
        return subprocess.check_output([exe, "-v", "error", *args], timeout=60, creationflags=lb.NO_WINDOW)

    def save(self, job=None):
        job = job or lb.Job("library")
        release = mock.Mock()
        try:
            lb.save_library_clip(job, str(self.src), self.options, release)
        finally:
            release.assert_called_once()
        return job

    def test_duplicate_titles_and_reopen(self):
        self.assertEqual(lb.library_items(), [])
        keys = [self.save().result["id"] for _ in range(2)]
        self.assertNotEqual(*keys)
        self.src.rename(self.root / "moved.avi")
        items = lb.library_items()
        self.assertEqual(len(items), 2)
        for clip in items:
            self.assertEqual((clip["name"], clip["rate"], clip["mirror"]), ("A-B", .5, True))
            self.assertFalse(clip["missing"])
            self.assertTrue(lb.clip_file(clip["id"], "poster.jpg"))
            file = lb.clip_file(clip["id"], "clip.mp4")
            self.run_tool(self.ff, "-i", file, "-f", "null", "-")
            if self.probe.is_file():
                streams = json.loads(self.run_tool(self.probe, "-show_streams", "-of", "json", file))["streams"]
                self.assertEqual([s["codec_name"] for s in streams], ["h264", "aac"])
                self.assertEqual(int(streams[0]["nb_frames"]), 20)
                self.assertAlmostEqual(float(streams[0]["duration"]), 1, places=2)
        os.remove(lb.clip_file(keys[0], "clip.mp4"))
        self.assertEqual([c["id"] for c in lb.library_items() if c["missing"]], keys[:1])
        self.assertIsNone(lb.clip_file("../", "clip.mp4"))

    def test_cancel_and_failure(self):
        job = lb.Job("library")
        job.state = "cancelled"
        self.save(job)
        with mock.patch.object(lb.os, "rename", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.save()
        self.assertEqual(lb.library_items(), [])
        self.assertEqual(list(Path(lb.library_folder()).iterdir()), [])
        self.options.update(start=3, end=4)
        with self.assertRaises((ValueError, RuntimeError)):
            self.save()
        self.assertEqual(lb.library_items(), [])

    def test_dropped_source_lifetime(self):
        bridge = lb.vlc
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        bridge.SESSIONS["drop"] = [mock.Mock(path=str(self.src)), tmp, 0]
        _, first = bridge.retain_for_save("drop")
        _, second = bridge.retain_for_save("drop")
        bridge.close("drop")
        first()
        self.assertTrue(os.path.isdir(tmp.name))
        second()
        self.assertFalse(os.path.exists(tmp.name))


if __name__ == "__main__":
    unittest.main()