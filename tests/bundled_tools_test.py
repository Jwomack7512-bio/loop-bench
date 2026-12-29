"""Run with the packaged Python on an extracted or installed Loop Bench directory."""
import functools
import http.server
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

root = Path(sys.argv[1]).resolve()
tools = root / "tools"
sys.path.insert(0, str(root))
os.environ["PATH"] = os.path.join(os.environ["SystemRoot"], "System32")
os.environ["DENO_NO_UPDATE_CHECK"] = "1"
os.environ["NO_PROXY"] = "127.0.0.1,localhost"

import loop_bench as lb


def run(*args):
    return subprocess.check_output(args, text=True, encoding="utf-8", errors="replace", timeout=60,
                                   creationflags=lb.NO_WINDOW).strip()


def check_video(path, frames):
    probe = run(tools / "ffprobe.exe", "-v", "error", "-select_streams", "v:0",
                "-count_frames", "-show_entries", "stream=codec_name,nb_read_frames", "-of", "json", path)
    stream = json.loads(probe)["streams"][0]
    assert stream["codec_name"] == "h264" and int(stream["nb_read_frames"]) == frames, stream


def no_install(*args):
    raise AssertionError("Unexpected tool download")


assert Path(lb.find_ffmpeg()) == tools / "ffmpeg.exe"
assert lb.find_ytdlp() == [str(tools / "yt-dlp.exe")]
assert lb.youtube_needs() == {"ytdlp": False, "js": False}
assert lb.js_runtime() == ("deno", ["--js-runtimes", "deno:" + str(tools / "deno.exe")])
assert run(tools / "deno.exe", "eval", "console.log(6 * 7)") == "42"
assert "youtube" in run(*lb.find_ytdlp(), "--ignore-config", "--list-extractors").lower().splitlines()
lb.download_to = no_install
print("Bundled Deno runs JavaScript and yt-dlp has the YouTube extractor")

with tempfile.TemporaryDirectory(prefix="Loop Bench tools ") as tmp:
    lb.CACHE_DIR = tmp
    lb.CONFIG["output_dir"] = tmp
    lb.LOG_PATH = str(Path(tmp) / "test.log")
    path = Path(tmp) / "input.avi"
    run(lb.find_ffmpeg(), "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=20:duration=3",
        "-c:v", "mjpeg", "-pix_fmt", "yuvj420p", path)
    job = lb.Job("convert")
    lb.convert_video(job, str(path), "demo.avi")
    assert job.state == "done"
    src = Path(job.result["path"])
    check_video(src, 60)
    clip = lb.Job("export")
    lb.export_loop(clip, str(src), dict(start=.5, end=1.5, rate=1, hold=0, count=20,
                                        repeats=3, name="clip.mp4"))
    assert clip.state == "done"
    check_video(clip.result["path"], 60)
    print("Local AVI conversion and three-repeat clip export passed")

    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=tmp)
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            download = lb.Job("fetch")
            lb.fetch_media(download, f"http://127.0.0.1:{server.server_port}/{src.name}")
            assert download.state == "done"
            part = download.result["parts"][0]
            check_video(Path(tmp) / part["name"], 60)
            print("Local download of generated fixture passed with the app's own command")
        finally:
            server.shutdown()
