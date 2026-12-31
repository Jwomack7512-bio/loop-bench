#!/usr/bin/env python3
"""Loop Bench desktop helper.

Serves the Loop Bench app on 127.0.0.1, opens it in a chromeless Edge/Chrome
window, fetches videos from YouTube links with yt-dlp, converts videos the browser
can't play, and saves everything into the Loop Bench folder under Videos.
Standard library only (Python 3.8+).

    pythonw loop_bench.py            start (or focus) Loop Bench
    python  loop_bench.py --dev      keep running with no window, log to console
    python  loop_bench.py --no-window   normal helper (quits when the last window closes), no window
"""

import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import uuid
import webbrowser
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

# The single-file helper also runs without the optional Windows backend.
MODULE_DIR = os.path.dirname(os.path.abspath(__file__))
if MODULE_DIR not in sys.path:
    sys.path.insert(0, MODULE_DIR)
try:
    import vlc_bridge as vlc
except ImportError:
    vlc = None

VERSION = "1.4"
DEFAULT_PORT = 47835
HERE = os.path.dirname(os.path.abspath(__file__))
APP_DIR = os.path.join(HERE, "app")
TOOLS_DIR = os.path.join(HERE, "tools")
CACHE_DIR = os.path.join(HERE, "cache")
CONFIG_PATH = os.path.join(HERE, "config.json")
LOG_PATH = os.path.join(HERE, "loop-bench.log")
YTDLP_URL = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
DENO_URL = "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip"
FFMPEG_URL = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"
VIDEO_EXTS = (".mp4", ".webm", ".mov", ".m4v", ".mkv")
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
TOKEN = secrets.token_urlsafe(24)
ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".json": "application/json",
    ".webmanifest": "application/manifest+json",
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".m4a": "audio/mp4",
}

# --------------------------------------------------------------------- logging
_log_lock = threading.Lock()


def log(msg):
    line = time.strftime("%H:%M:%S ") + str(msg)
    with _log_lock:
        if sys.stderr is not None:
            try:
                print(line, file=sys.stderr)
            except Exception:
                pass
        try:
            with open(LOG_PATH, "a", encoding="utf-8") as fh:
                fh.write(line + "\n")
        except Exception:
            pass


# ---------------------------------------------------------------------- config
def default_output_dir():
    return os.path.join(os.path.expanduser("~"), "Videos", "Loop Bench")


def load_config():
    # past_dirs: folders used before, so videos saved there can still be opened
    cfg = {"output_dir": default_output_dir(), "past_dirs": []}
    try:
        with open(CONFIG_PATH, encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data, dict):
            if isinstance(data.get("output_dir"), str):
                cfg["output_dir"] = data["output_dir"]
            if isinstance(data.get("past_dirs"), list):
                cfg["past_dirs"] = [d for d in data["past_dirs"] if isinstance(d, str)]
    except (OSError, ValueError):
        pass
    return cfg


def save_config(cfg):
    tmp = CONFIG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2)
    os.replace(tmp, CONFIG_PATH)


CONFIG = load_config()

# ------------------------------------------------------------------- utilities
WIN_RESERVED = {"CON", "PRN", "AUX", "NUL"} | {f"COM{i}" for i in range(1, 10)} | {f"LPT{i}" for i in range(1, 10)}


def clean_name(text, fallback):
    """Make one safe Windows path component out of arbitrary text."""
    s = str(text or "").replace('"', "'").replace(": ", " - ")
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "-", s)
    s = re.sub(r"\s+", " ", s).strip().strip(".").strip()
    s = s[:120].rstrip(". ")
    if not s:
        s = fallback
    if s.split(".")[0].upper() in WIN_RESERVED:
        s = "_" + s
    return s


def free_path(folder, name):
    """A path in folder that isn't taken: name.mp4, name (2).mp4, ..."""
    stem, ext = os.path.splitext(name)
    path, n = os.path.join(folder, name), 2
    while os.path.exists(path):
        path, n = os.path.join(folder, f"{stem} ({n}){ext}"), n + 1
    return path


def own_video(path):
    """The full path if it's a video inside a folder Loop Bench saves to, else None."""
    full = os.path.realpath(str(path or ""))
    if os.path.splitext(full)[1].lower() not in VIDEO_EXTS or not os.path.isfile(full):
        return None
    folder = os.path.normcase(os.path.dirname(full))
    allowed = {os.path.normcase(os.path.realpath(d)) for d in [CONFIG["output_dir"], *CONFIG["past_dirs"]]}
    return full if folder in allowed else None


def find_ffmpeg():
    local = os.path.join(TOOLS_DIR, "ffmpeg.exe")
    return local if os.path.isfile(local) else shutil.which("ffmpeg")


def find_ytdlp():
    local = os.path.join(TOOLS_DIR, "yt-dlp.exe")
    if os.path.isfile(local):
        return [local]
    found = shutil.which("yt-dlp")
    if found:
        return [found]
    return None


def js_runtime():
    """Prefer bundled Deno. Source checkouts can use system Deno or Node.js."""
    local = os.path.join(TOOLS_DIR, "deno.exe")
    if os.path.isfile(local):
        return "deno", ["--js-runtimes", "deno:" + local]
    if shutil.which("deno"):
        return "deno", []
    if shutil.which("node"):
        return "node", ["--js-runtimes", "node"]
    return None, []


_version_cache = {}


def tool_version(cmd, refresh=False):
    key = tuple(cmd)
    if not refresh and key in _version_cache:
        return _version_cache[key]
    try:
        out = subprocess.run(cmd + ["--version"], capture_output=True, timeout=60,
                             creationflags=NO_WINDOW)
        ver = out.stdout.decode("utf-8", "replace").strip().splitlines()[0] if out.returncode == 0 else None
    except Exception as exc:  # noqa: BLE001
        log(f"version check failed for {cmd}: {exc}")
        ver = None
    _version_cache[key] = ver
    return ver


def clean_cache(max_age_hours=48):
    if not os.path.isdir(CACHE_DIR):
        return
    cutoff = time.time() - max_age_hours * 3600
    for name in os.listdir(CACHE_DIR):
        path = os.path.join(CACHE_DIR, name)
        try:
            if os.path.isfile(path) and os.path.getmtime(path) < cutoff:
                os.remove(path)
        except OSError:
            pass


# ------------------------------------------------------------------------ jobs
class Job:
    def __init__(self, kind):
        self.id = uuid.uuid4().hex[:12]
        self.kind = kind
        self.state = "running"  # running | done | error | cancelled
        self.phase = "Starting"
        self.percent = None
        self.detail = ""
        self.error = ""
        self.result = None
        self.proc = None
        self.tail = []

    def view(self):
        return {"id": self.id, "kind": self.kind, "state": self.state, "phase": self.phase,
                "percent": self.percent, "detail": self.detail, "error": self.error,
                "result": self.result}

    def fail(self, msg):
        if self.state == "running":
            self.state = "error"
            self.error = msg
        log(f"job {self.id} ({self.kind}) failed: {msg}")


JOBS = {}
JOBS_LOCK = threading.Lock()


def new_job(kind, target, *args):
    job = Job(kind)
    with JOBS_LOCK:
        JOBS[job.id] = job

    def runner():
        try:
            target(job, *args)
        except Exception as exc:  # noqa: BLE001
            job.fail(str(exc) or exc.__class__.__name__)

    threading.Thread(target=runner, daemon=True).start()
    return job


def jobs_busy():
    with JOBS_LOCK:
        return any(j.state == "running" for j in JOBS.values())


def run_lines(job, args):
    """Run a command, feeding each output line to the caller. Returns the exit code."""
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1", DENO_NO_UPDATE_CHECK="1")
    job.proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, env=env, creationflags=NO_WINDOW)
    for raw in job.proc.stdout:
        line = ANSI.sub("", raw.decode("utf-8", "replace")).rstrip()
        if not line:
            continue
        job.tail = (job.tail + [line])[-30:]
        yield line
    job.proc.wait()
    job.proc.stdout.close()
    return


def fetch_media(job, url):
    exe = find_ytdlp()
    if not exe:
        raise RuntimeError("yt-dlp is not installed yet")
    os.makedirs(CACHE_DIR, exist_ok=True)
    _, js_args = js_runtime()
    ffmpeg = find_ffmpeg()
    ff_args = ["--ffmpeg-location", os.path.dirname(ffmpeg)] if ffmpeg else []
    args = exe + [
        "--ignore-config",
        "--newline", "--no-playlist", "--no-mtime", "--encoding", "utf-8",
        # H.264 up to 1080p steps and plays best; picture and sound come as two files, which the app joins
        "-f", "(bv*[height<=1080][vcodec^=avc1]/bv*[height<=1080]/b),(ba[ext=m4a]/ba/b)",
        "--write-info-json", "--no-part",
        "--progress-template",
        "download:LBPROG %(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s",
        "-o", os.path.join(CACHE_DIR, job.id + ".f%(format_id)s.%(ext)s"),
    ] + js_args + ff_args + ["--", url]
    log("yt-dlp " + " ".join(args[1:]))
    job.phase = "Looking up the video"
    errors, files = [], 0
    for line in run_lines(job, args):
        if line.startswith("LBPROG "):
            pct, speed, eta = (line[7:].split("|") + ["", "", ""])[:3]
            job.phase = "Downloading the picture" if files < 2 else "Downloading the sound"
            try:
                job.percent = float(pct.strip().rstrip("%"))
            except ValueError:
                pass
            speed, eta = speed.strip(), eta.strip()
            bits = [b for b in (speed if speed and "N/A" not in speed else "",
                                (eta + " left") if eta and "N/A" not in eta and "Unknown" not in eta else "") if b]
            job.detail = " · ".join(bits)
        elif line.startswith("[download] Destination:"):
            files += 1
        elif line.startswith("ERROR:"):
            errors.append(line[6:].strip())
        elif line.startswith("[info]") and "Downloading" in line:
            job.phase = "Starting download"
        if job.state == "cancelled":
            break
    code = job.proc.wait()
    if job.state == "cancelled":
        return
    if code != 0:
        msg = errors[-1] if errors else (job.tail[-1] if job.tail else f"yt-dlp exited with code {code}")
        raise RuntimeError(msg)

    infos = {}
    for name in sorted(os.listdir(CACHE_DIR)):
        if name.startswith(job.id + ".") and name.endswith(".info.json"):
            try:
                with open(os.path.join(CACHE_DIR, name), encoding="utf-8") as fh:
                    infos[name[:-10]] = json.load(fh)
            except (OSError, ValueError):
                pass
    parts = []
    for name in sorted(os.listdir(CACHE_DIR)):
        stem, ext = os.path.splitext(name)
        if name.startswith(job.id + ".") and ext not in (".json", ".part", ".ytdl", ".tmp"):
            meta = infos.get(stem, {})
            parts.append({"name": name, "size": os.path.getsize(os.path.join(CACHE_DIR, name)),
                          "picture": (meta.get("vcodec") or "none") != "none", "sound": (meta.get("acodec") or "none") != "none"})
    if not parts:
        raise RuntimeError("yt-dlp finished but no video was written")
    info = next(iter(infos.values()), {})
    job.result = {
        "parts": parts,
        "title": info.get("title") or "",
        "uploader": info.get("uploader") or info.get("channel") or "",
        "duration": info.get("duration") or 0,
        "webpage_url": info.get("webpage_url") or url,
    }
    job.phase = "Downloaded"
    job.percent = 100
    job.state = "done"


def download_to(job, url, dest):
    """Download url to dest with progress on the job. False if cancelled."""
    tmp = dest + ".download"
    req = urllib.request.Request(url, headers={"User-Agent": "LoopBench/" + VERSION})
    with urllib.request.urlopen(req, timeout=60) as resp, open(tmp, "wb") as out:
        total = int(resp.headers.get("Content-Length") or 0)
        got = 0
        while True:
            if job.state == "cancelled":
                break
            chunk = resp.read(1 << 16)
            if not chunk:
                break
            out.write(chunk)
            got += len(chunk)
            if total:
                job.percent = round(got * 100 / total, 1)
                job.detail = f"{got / 1048576:.1f} of {total / 1048576:.1f} MB"
    if job.state == "cancelled":
        os.remove(tmp)
        return False
    os.replace(tmp, dest)
    return True


def youtube_needs():
    return {"ytdlp": not find_ytdlp(), "js": js_runtime()[0] is None}


def install_ytdlp(job):
    """Set up YouTube downloads: get yt-dlp, and Deno when the PC has no JavaScript runtime."""
    os.makedirs(TOOLS_DIR, exist_ok=True)
    need = youtube_needs()
    steps = [k for k in ("ytdlp", "js") if need[k]]
    for n, step in enumerate(steps, 1):
        of = f" ({n} of {len(steps)})" if len(steps) > 1 else ""
        job.percent = 0
        if step == "ytdlp":
            job.phase = "Downloading yt-dlp" + of
            dest = os.path.join(TOOLS_DIR, "yt-dlp.exe")
            if not download_to(job, YTDLP_URL, dest):
                return
            job.phase = "Checking yt-dlp"
            job.percent = None
            if not tool_version([dest], refresh=True):
                raise RuntimeError("yt-dlp was downloaded but would not start")
        else:
            job.phase = "Downloading Deno, which reads YouTube pages" + of
            archive = os.path.join(TOOLS_DIR, "deno.zip")
            if not download_to(job, DENO_URL, archive):
                return
            job.phase = "Unpacking Deno"
            job.percent = None
            dest = os.path.join(TOOLS_DIR, "deno.exe")
            with zipfile.ZipFile(archive) as z:
                member = next((m for m in z.namelist() if os.path.basename(m).lower() == "deno.exe"), None)
                if not member:
                    raise RuntimeError("the Deno download didn't contain deno.exe")
                with z.open(member) as src, open(dest + ".tmp", "wb") as out:
                    shutil.copyfileobj(src, out, 1 << 20)
            os.replace(dest + ".tmp", dest)
            os.remove(archive)
            if not tool_version([dest], refresh=True):
                raise RuntimeError("Deno was downloaded but would not start")
    exe = find_ytdlp()
    job.result = {"version": tool_version(exe) if exe else None, "js_runtime": js_runtime()[0]}
    job.phase = "Installed"
    job.state = "done"


def install_ffmpeg(job):
    """Get ffmpeg, which can read nearly every kind of video."""
    os.makedirs(TOOLS_DIR, exist_ok=True)
    archive = os.path.join(TOOLS_DIR, "ffmpeg.zip")
    job.phase = "Downloading the video converter"
    if not download_to(job, FFMPEG_URL, archive):
        return False
    job.phase, job.percent, job.detail = "Unpacking the video converter", None, ""
    dest = os.path.join(TOOLS_DIR, "ffmpeg.exe")
    with zipfile.ZipFile(archive) as z:
        member = next((m for m in z.namelist() if m.lower().endswith("/bin/ffmpeg.exe")), None)
        if not member:
            raise RuntimeError("the download didn't contain ffmpeg.exe")
        with z.open(member) as src, open(dest + ".tmp", "wb") as out:
            shutil.copyfileobj(src, out, 1 << 20)
    os.replace(dest + ".tmp", dest)
    os.remove(archive)
    return True


def convert_video(job, src, name):
    """Turn any video into an MP4 the app can play and step through."""
    try:
        if not find_ffmpeg() and not install_ffmpeg(job):
            return
        folder = CONFIG["output_dir"]
        os.makedirs(folder, exist_ok=True)
        dest = free_path(folder, clean_name(os.path.splitext(name)[0], "video") + ".mp4")
        tmp = os.path.join(CACHE_DIR, job.id + ".out.mp4")
        job.phase, job.percent = "Converting", 0
        total = 0.0
        args = [find_ffmpeg(), "-hide_banner", "-nostdin", "-y", "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
                # keep every frame and its own time; keyframes twice a second make stepping back quick
                "-fps_mode", "passthrough", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
                "-force_key_frames", "expr:gte(t,n_forced*0.5)",
                "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-progress", "pipe:1", tmp]
        for line in run_lines(job, args):
            m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", line)
            if m:
                total = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
            m = re.match(r"out_time_us=(\d+)", line)
            if m and total:
                job.percent = round(min(100.0, int(m.group(1)) / 1e4 / total), 1)
                job.detail = f"{job.percent:.0f}%"
            if job.state == "cancelled":
                break
        job.proc.wait()
        if job.state == "cancelled":
            return
        if job.proc.returncode != 0 or not os.path.isfile(tmp):
            bad = [t for t in job.tail if "=" not in t]
            raise RuntimeError(bad[-1] if bad else "the converter could not read this video")
        shutil.move(tmp, dest)
        job.result = {"path": dest, "name": os.path.basename(dest), "size": os.path.getsize(dest)}
        job.phase = "Converted"
        job.state = "done"
    finally:
        for path in (src, os.path.join(CACHE_DIR, job.id + ".out.mp4")):
            try:
                os.remove(path)
            except OSError:
                pass



# A clip is committed by renaming its directory only after the MP4, poster
# and metadata are complete. Recent-video pruning never sees these files.
def library_folder():
    return os.path.join(default_output_dir(), "Clip Library")


def clip_file(key, filename):
    if not re.fullmatch(r"[a-f0-9]{32}", key):
        return None
    folder = os.path.join(os.path.realpath(library_folder()), key)
    path = os.path.join(folder, filename)
    return path if os.path.isfile(path) and os.path.realpath(path) == path else None


def library_items():
    try:
        keys = os.listdir(library_folder())
    except FileNotFoundError:
        return []
    items = []
    for key in keys:
        meta = clip_file(key, "info.json")
        if not meta:
            continue
        try:
            with open(meta, encoding="utf-8") as f:
                info = json.load(f)
            items.append(dict(id=key, name=str(info["name"]), duration=float(info["duration"]),
                              created=int(info["created"]), rate=float(info["rate"]),
                              mirror=bool(info["mirror"]), missing=not clip_file(key, "clip.mp4")))
        except (OSError, ValueError, TypeError, KeyError):
            continue
    return sorted(items, key=lambda item: item["created"], reverse=True)


def publish_clip(job, ff, output, options, length):
    root = library_folder()
    os.makedirs(root, exist_ok=True)
    key = uuid.uuid4().hex
    pending = os.path.join(root, ".saving-" + key)
    os.mkdir(pending)
    try:
        if job.state == "cancelled":
            return
        job.phase = "Checking saved clip"
        video = os.path.join(pending, "clip.mp4")
        shutil.move(output, video)
        # Reopen the output and decode a frame before the clip becomes visible.
        poster = os.path.join(pending, "poster.jpg")
        for _ in run_lines(job, [ff, "-nostdin", "-v", "error", "-i", video, "-frames:v", "1",
                                 "-vf", "scale=384:-2", "-q:v", "3", "-update", "1", poster]):
            pass
        if job.proc.returncode or not os.path.isfile(poster):
            raise ValueError("Couldn't verify the saved clip")
        info = dict(name=clean_name(options.get("name"), "Loop"), duration=length,
                    rate=options.get("speed", 1), mirror=bool(options.get("mirror")),
                    created=int(time.time() * 1000))
        with open(os.path.join(pending, "info.json"), "w", encoding="utf-8") as f:
            json.dump(info, f)
        with JOBS_LOCK:
            if job.state != "running":
                return
            os.rename(pending, os.path.join(root, key))
            job.result = dict(id=key, name=info["name"])
            job.phase, job.percent, job.state = "Saved", 100, "done"
    finally:
        shutil.rmtree(pending, ignore_errors=True)


def save_library_clip(job, src, options, release):
    try:
        if options.get("speed") not in (1, .75, .5, .25, .1):
            raise ValueError("Invalid speed")
        settings = dict(start=options["start"], end=options["end"], count=options["count"],
                        name="clip.mp4", rate=1, hold=0, repeats=1)
        export_loop(job, src, settings, library=options)
    finally:
        release()


def export_loop(job, src, options, library=None):
    """Encode only the selected interval. Repeat it by copying packets."""
    start, end = float(options["start"]), float(options["end"])
    rate, hold = float(options["rate"]), int(options["hold"])
    count, repeats = int(options["count"]), int(options["repeats"])
    if not (0 <= start < end and rate in (.1, .25, .5, .75, 1) and
            hold in (0, 250, 500, 1000, 2000) and 1 <= repeats <= 50 and count > 0):
        raise ValueError("Invalid loop settings")
    length = count * hold / 1000 if hold else (end - start) / rate
    if not 0 < length * repeats <= 1200:
        raise ValueError("Choose a loop shorter than 20 minutes")
    ff = find_ffmpeg()
    if not ff and options.get("installConverter") is True:
        if not install_ffmpeg(job):
            return
        ff = find_ffmpeg()
    if not ff:
        raise RuntimeError("Saving a VLC clip needs the FFmpeg converter")
    folder = library_folder() if library is not None else CONFIG["output_dir"]
    os.makedirs(folder, exist_ok=True)
    os.makedirs(CACHE_DIR, exist_ok=True)
    name = clean_name(os.path.splitext(options["name"])[0], "loop") + ".mp4"
    one = os.path.join(CACHE_DIR, job.id + ".clip.mp4")
    final = os.path.join(CACHE_DIR, job.id + ".repeat.mp4")
    filters = ["pad=ceil(iw/2)*2:ceil(ih/2)*2"]
    if options.get("mirror"):
        filters.append("hflip")
    if hold:
        filters.append(f"setpts=N*{hold}/1000/TB")
    elif rate != 1:
        filters.append(f"setpts=(PTS-STARTPTS)/{rate}")
    args = ["-ss", str(start), "-t", str(end - start), "-i", src, "-map", "0:v:0",
            "-vf", ",".join(filters), "-c:v", "libx264", "-crf", "18", "-preset", "veryfast",
            "-pix_fmt", "yuv420p", "-frames:v", str(count)]
    if hold:
        args += ["-r", f"1000/{hold}", "-fps_mode", "cfr"]
    else:
        args += ["-fps_mode", "passthrough"]
    if not hold and rate == 1:
        args += ["-map", "0:a:0?", "-c:a", "aac", "-b:a", "160k"]
    else:
        args += ["-an"]
    stages = [(args, one, length)]
    if repeats > 1:
        stages.append((["-stream_loop", str(repeats - 1), "-i", one, "-c", "copy"], final, length * repeats))
    try:
        for index, (args, output, duration) in enumerate(stages):
            if job.state == "cancelled":
                return
            job.phase = "Repeating the loop" if index else "Saving the selected frames"
            cmd = [ff, "-hide_banner", "-nostdin", "-y"] + args + ["-movflags", "+faststart", "-progress", "pipe:1", output]
            for line in run_lines(job, cmd):
                if line.startswith("out_time_us=") and line[12:].isdigit():
                    job.percent = min(99, (index + int(line[12:]) / (1e6 * duration)) * 100 / len(stages))
            if job.state == "cancelled":
                return
            if job.proc.returncode or not os.path.isfile(output):
                raise RuntimeError("Could not write the selected frames")
        if library is not None:
            return publish_clip(job, ff, one, library, length)
        dest = free_path(folder, name)
        shutil.move(stages[-1][1], dest)
        job.result = {"path": dest, "name": os.path.basename(dest)}
        job.phase, job.percent, job.state = "Saved", 100, "done"
    finally:
        for path in (one, final):
            try:
                os.remove(path)
            except OSError:
                pass


def update_ytdlp(job):
    exe = find_ytdlp()
    if not exe:
        raise RuntimeError("yt-dlp is not installed yet")
    job.phase = "Updating yt-dlp"
    last = ""
    for line in run_lines(job, exe + ["-U"]):
        last = line
        job.detail = line[:160]
    if job.proc.returncode != 0:
        raise RuntimeError(last or "update failed")
    job.result = {"version": tool_version(exe, refresh=True), "message": last}
    job.phase = "Up to date"
    job.state = "done"


# ------------------------------------------------------------ client tracking
CLIENTS = {}
CLIENTS_LOCK = threading.Lock()
SEEN_CLIENT = threading.Event()


def touch_client(cid):
    with CLIENTS_LOCK:
        CLIENTS[str(cid)[:64]] = time.time()
    SEEN_CLIENT.set()


def drop_client(cid):
    with CLIENTS_LOCK:
        CLIENTS.pop(str(cid)[:64], None)


def idle_watch(server):
    """Exit once every Loop Bench window has been closed."""
    started = time.time()
    quiet_since = None
    while True:
        time.sleep(2)
        now = time.time()
        if vlc:
            vlc.expire()
        with CLIENTS_LOCK:
            for cid, seen in list(CLIENTS.items()):
                if now - seen > 150:
                    del CLIENTS[cid]
            active = len(CLIENTS)
        if active or jobs_busy():
            quiet_since = None
            continue
        if not SEEN_CLIENT.is_set():
            if now - started > 120:
                break
            continue
        quiet_since = quiet_since or now
        if now - quiet_since > 12:
            break
    log("no open windows; shutting down")
    server.shutdown()


# ---------------------------------------------------------------- HTTP server
class Handler(BaseHTTPRequestHandler):
    server_version = "LoopBench/" + VERSION

    def log_message(self, fmt, *args):  # noqa: N802 - request lines are not worth logging
        return

    # ---- guards
    def host_ok(self):
        return (self.headers.get("Host") or "").lower() in self.server.hosts

    def origin_ok(self):
        origin = self.headers.get("Origin")
        return origin is None or origin.lower() in self.server.origins

    def token_ok(self, query=None):
        tok = self.headers.get("X-LB-Token") or ((query or {}).get("token") or [""])[0]
        return secrets.compare_digest(str(tok), TOKEN)

    # ---- responses
    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, code, msg):
        self.send_json({"error": msg}, code)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > 1 << 20:
            raise ValueError("request too large")
        raw = self.rfile.read(length) if length else b""
        return json.loads(raw.decode("utf-8")) if raw else {}

    def send_file(self, path, ctype, inject=None):
        if inject is not None:
            with open(path, "rb") as fh:
                extra = ' data-vlc="1"' if vlc and vlc.available() else ''
                data = fh.read().replace(b'name="loop-bench-helper" content=""',
                                         ('name="loop-bench-helper" content="' + TOKEN + '"' + extra).encode())
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return
        size = os.path.getsize(path)
        first, last, partial = 0, size - 1, False
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", (self.headers.get("Range") or "").strip())
        if m and (m.group(1) or m.group(2)) and size:
            if m.group(1):
                first = int(m.group(1))
                last = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
            else:                                   # the last N bytes
                first = max(0, size - int(m.group(2)))
            if first >= size or last < first:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            partial = True
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(last - first + 1 if size else 0))
        if partial:
            self.send_header("Content-Range", f"bytes {first}-{last}/{size}")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        left = last - first + 1
        try:
            with open(path, "rb") as fh:
                fh.seek(first)
                while left > 0:
                    chunk = fh.read(min(left, 1 << 19))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass                                    # the player moved elsewhere and dropped this request

    # ---- routing
    def do_GET(self):  # noqa: N802
        if not self.host_ok():
            return self.send_error_json(403, "bad host")
        url = urlparse(self.path)
        path, query = url.path, parse_qs(url.query)
        if path == "/api/hello":
            return self.send_json({"app": "loop-bench", "version": VERSION})
        if path.startswith("/api/"):
            if not self.token_ok(query):
                return self.send_error_json(403, "missing token")
            return self.api_get(path, query)
        return self.static(path)

    def do_POST(self):  # noqa: N802
        if not self.host_ok() or not self.origin_ok():
            return self.send_error_json(403, "bad origin")
        url = urlparse(self.path)
        path, query = url.path, parse_qs(url.query)
        if not self.token_ok(query):
            return self.send_error_json(403, "missing token")
        try:
            return self.api_post(path, query)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:  # noqa: BLE001
            log(f"POST {path} failed: {exc}")
            try:
                self.send_error_json(500, str(exc))
            except Exception:
                pass

    def static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        rel = os.path.normpath(path.lstrip("/"))
        full = os.path.join(APP_DIR, rel)
        if rel.startswith("..") or os.path.isabs(rel) or not os.path.isfile(full):
            return self.send_error_json(404, "not found")
        ext = os.path.splitext(full)[1].lower()
        self.send_file(full, MIME.get(ext, "application/octet-stream"),
                       inject=True if rel == "index.html" else None)

    def api_get(self, path, query):
        if path == "/api/clips":
            try:
                return self.send_json({"clips": library_items()})
            except OSError as exc:
                return self.send_error_json(500, str(exc))
        m = re.fullmatch(r"/api/clips/([0-9a-f]{32})/(clip\.mp4|poster\.jpg)", path)
        if m:
            file = clip_file(*m.groups())
            if not file:
                return self.send_error_json(404, "Clip unavailable")
            return self.send_file(file, "video/mp4" if file.endswith(".mp4") else "image/jpeg")
        if path == "/api/status":
            exe = find_ytdlp()
            runtime, _ = js_runtime()
            needs = youtube_needs()
            return self.send_json({
                "version": VERSION,
                "ytdlp": {"path": exe[0], "version": tool_version(exe)} if exe else None,
                "js_runtime": runtime,
                "needs": needs,
                "output_dir": CONFIG["output_dir"],
                "converter": bool(find_ffmpeg()),
                "vlc": bool(vlc and vlc.available()),
            })
        m = re.fullmatch(r"/api/job/([0-9a-f]{12})", path)
        if m:
            job = JOBS.get(m.group(1))
            return self.send_json(job.view()) if job else self.send_error_json(404, "no such job")
        if path == "/api/selected" and vlc:
            full = vlc.resolve(query.get("id", [""])[0])
            if not full:
                return self.send_error_json(404, "Choose the video again")
            return self.send_file(full, MIME.get(os.path.splitext(full)[1].lower(), "application/octet-stream"))
        if path == "/api/vlc/frames" and vlc:
            return vlc.frames(self, query.get("id", [""])[0])
        if path == "/api/video":
            full = own_video((query.get("path") or [""])[0])
            if not full:
                return self.send_error_json(404, "That video isn't in the Loop Bench folder any more.")
            return self.send_file(full, MIME.get(os.path.splitext(full)[1].lower(), "video/mp4"))
        m = re.fullmatch(r"/api/media/([0-9a-f]{12}\.[\w.-]+)", path)
        if m:
            full = os.path.join(CACHE_DIR, os.path.basename(m.group(1)))
            if os.path.isfile(full) and not full.endswith(".json"):
                return self.send_file(full, MIME.get(os.path.splitext(full)[1].lower(), "application/octet-stream"))
            return self.send_error_json(404, "media not found")
        return self.send_error_json(404, "unknown endpoint")


    def add_clip(self, query):
        # Only accept a session, a picker grant, a managed path or uploaded bytes.
        release = lambda: None
        if "upload" in query:
            options = json.loads(query["upload"][0])
            tmp = tempfile.TemporaryDirectory(prefix="loopbench-input-")
            release = tmp.cleanup
            src = os.path.join(tmp.name, "input")
            try:
                with open(src, "wb") as f:
                    if self.receive(f, 64 * 1024 ** 3) is None:
                        raise ValueError("Upload interrupted")
            except Exception:
                release()
                raise
        else:
            options = self.read_json()
            if options.get("session") and vlc:
                src, release = vlc.retain_for_save(options["session"])
            elif options.get("selected") and vlc:
                src = vlc.resolve(options["selected"])
            else:
                src = own_video(options.get("path"))
        if not src:
            return self.send_error_json(404, "Reopen the original video to save this clip")
        return self.send_json(new_job("library", save_library_clip, src, options, release).view())

    def api_post(self, path, query):
        if path == "/api/clips":
            return self.add_clip(query)
        if path == "/api/select-video" and vlc:
            with _dialog_lock:
                return self.send_json(vlc.choose())
        if path.startswith("/api/vlc/") and vlc:
            key = query.get("id", [""])[0]
            if path == "/api/vlc/open":
                return vlc.open_video(self, query, own_video)
            if path == "/api/vlc/close":
                vlc.close(key)
                return self.send_json({"ok": True})
            if path == "/api/vlc/control":
                vlc.session(key).control(self.read_json())
                return self.send_json({"ok": True})
            if path == "/api/vlc/ping":
                vlc.session(key)
                return self.send_json({"ok": True})
            if path == "/api/vlc/export":
                video = vlc.session(key)
                return self.send_json(new_job("export", export_loop, video.path, self.read_json()).view())
        if path == "/api/ping":
            touch_client(self.read_json().get("client", "?"))
            return self.send_json({"ok": True})
        if path == "/api/bye":
            drop_client((query.get("client") or ["?"])[0])
            return self.send_json({"ok": True})
        if path == "/api/fetch":
            url = str(self.read_json().get("url") or "").strip()
            if not re.match(r"^https?://\S+$", url):
                return self.send_error_json(400, "That doesn't look like a web link.")
            if not find_ytdlp():
                return self.send_error_json(409, "yt-dlp is not installed yet")
            return self.send_json(new_job("fetch", fetch_media, url).view())
        if path == "/api/setup/ytdlp":
            return self.send_json(new_job("install", install_ytdlp).view())
        if path == "/api/setup/update":
            return self.send_json(new_job("update", update_ytdlp).view())
        m = re.fullmatch(r"/api/job/([0-9a-f]{12})/cancel", path)
        if m:
            job = JOBS.get(m.group(1))
            with JOBS_LOCK:
                if job and job.state == "running":
                    job.state = "cancelled"
                    if job.proc and job.proc.poll() is None:
                        job.proc.kill()
            return self.send_json({"ok": True})
        if path == "/api/save":
            return self.save_upload(query)
        if path == "/api/write":
            return self.write_piece(query)
        if path == "/api/write/done":
            return self.write_done(self.read_json())
        if path == "/api/convert":
            return self.convert_upload(query)
        if path == "/api/open-folder":
            folder = CONFIG["output_dir"]
            shown = own_video(self.read_json().get("path"))
            if shown:                               # open the folder with this file picked out
                subprocess.Popen(["explorer.exe", "/select,", shown])
                return self.send_json({"ok": True, "path": shown})
            os.makedirs(folder, exist_ok=True)
            os.startfile(folder)  # noqa: S606 - Windows only
            return self.send_json({"ok": True, "path": folder})
        if path == "/api/choose-folder":
            chosen = choose_folder(CONFIG["output_dir"])
            if chosen and in_program_folder(chosen):
                return self.send_error_json(400, "That folder belongs to Loop Bench itself, and uninstalling would "
                                                 "delete it. Pick another folder for your videos.")
            if chosen:
                if CONFIG["output_dir"] not in CONFIG["past_dirs"]:
                    CONFIG["past_dirs"].append(CONFIG["output_dir"])
                CONFIG["output_dir"] = os.path.normpath(chosen)
                save_config(CONFIG)
            return self.send_json({"output_dir": CONFIG["output_dir"], "changed": bool(chosen)})
        return self.send_error_json(404, "unknown endpoint")

    # ---- files
    def receive(self, out, limit):
        """Write the request body to an open file. Returns the number of bytes, or None if it was cut short."""
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > limit:
            raise ValueError("bad length")
        left = length
        while left > 0:
            chunk = self.rfile.read(min(left, 1 << 20))
            if not chunk:
                return None
            out.write(chunk)
            left -= len(chunk)
        return length

    def save_upload(self, query):
        """Save a finished clip into the Loop Bench folder."""
        name = clean_name((query.get("name") or [""])[0], "")
        if not name or os.path.splitext(name)[1].lower() not in (".mp4", ".webm"):
            return self.send_error_json(400, "bad file name")
        folder = CONFIG["output_dir"]
        os.makedirs(folder, exist_ok=True)
        dest = free_path(folder, name)
        tmp = dest + ".partial"
        with open(tmp, "wb") as out:
            got = self.receive(out, 4 * 1024 ** 3)
        if got is None:
            os.remove(tmp)
            return self.send_error_json(400, "upload was cut short")
        os.replace(tmp, dest)
        return self.send_json({"ok": True, "path": dest, "name": os.path.basename(dest), "folder": folder})

    def piece_path(self, key):
        if not re.fullmatch(r"[0-9a-z]{8,24}", str(key or "")):
            raise ValueError("bad id")
        os.makedirs(CACHE_DIR, exist_ok=True)
        return os.path.join(CACHE_DIR, "joined-" + key + ".tmp")

    def write_piece(self, query):
        """One piece of a large file the app is putting together (a joined YouTube video)."""
        path = self.piece_path((query.get("id") or [""])[0])
        pos = int((query.get("pos") or ["-1"])[0])
        if pos < 0 or pos > 64 * 1024 ** 3:
            return self.send_error_json(400, "bad position")
        with open(path, "r+b" if os.path.exists(path) else "w+b") as out:
            out.seek(pos)
            got = self.receive(out, 128 * 1024 ** 2)
        return self.send_json({"ok": True}) if got is not None else self.send_error_json(400, "upload was cut short")

    def write_done(self, body):
        path = self.piece_path(body.get("id"))
        for name in body.get("used") or []:         # the separate picture and sound aren't needed any more
            m = re.fullmatch(r"([0-9a-f]{12})\.[\w.-]+", str(name))
            if m:
                for f in os.listdir(CACHE_DIR):
                    if f.startswith(m.group(1) + "."):
                        try:
                            os.remove(os.path.join(CACHE_DIR, f))
                        except OSError:
                            pass
        if body.get("discard"):
            if os.path.exists(path):
                os.remove(path)
            return self.send_json({"ok": True})
        folder = CONFIG["output_dir"]
        os.makedirs(folder, exist_ok=True)
        dest = free_path(folder, clean_name(body.get("name"), "video") + ".mp4")
        shutil.move(path, dest)
        return self.send_json({"ok": True, "path": dest, "name": os.path.basename(dest), "size": os.path.getsize(dest)})

    def convert_upload(self, query):
        name = clean_name((query.get("name") or [""])[0], "video")
        os.makedirs(CACHE_DIR, exist_ok=True)
        src = os.path.join(CACHE_DIR, "convert-" + uuid.uuid4().hex[:12] + (os.path.splitext(name)[1] or ".bin"))
        with open(src, "wb") as out:
            got = self.receive(out, 64 * 1024 ** 3)
        if got is None:
            os.remove(src)
            return self.send_error_json(400, "upload was cut short")
        return self.send_json(new_job("convert", convert_video, src, name).view())


_dialog_lock = threading.Lock()


PICK_FOLDER_PS = r"""
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0 }
$owner.Show()
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = 'Choose where Loop Bench saves videos'
$d.ShowNewFolderButton = $true
if ($env:LB_START -and (Test-Path $env:LB_START)) { $d.SelectedPath = $env:LB_START }
$r = $d.ShowDialog($owner)
$owner.Close()
if ($r -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  [Console]::Out.Write($d.SelectedPath)
}
"""


def in_program_folder(path):
    """Videos must never be kept here: uninstalling removes this whole folder."""
    mine, other = (os.path.normcase(os.path.realpath(p)) for p in (HERE, path))
    return other == mine or other.startswith(mine + os.sep)


def choose_folder(initial):
    with _dialog_lock:
        try:
            import tkinter as tk
            from tkinter import filedialog
        except ImportError:
            # the bundled Python has no tkinter: use Windows' own folder picker instead
            env = dict(os.environ, LB_START=initial or "")
            out = subprocess.run(["powershell.exe", "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass",
                                  "-Command", PICK_FOLDER_PS], capture_output=True, env=env,
                                 creationflags=NO_WINDOW)
            path = out.stdout.decode("utf-8", "replace").strip()
            return path or None
        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        try:
            path = filedialog.askdirectory(parent=root, initialdir=initial if os.path.isdir(initial) else None,
                                           title="Choose where Loop Bench saves videos", mustexist=False)
        finally:
            root.destroy()
        return path or None


# --------------------------------------------------------------------- launch
def browser_exe():
    pf86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
    pf = os.environ.get("ProgramFiles", r"C:\Program Files")
    local = os.environ.get("LOCALAPPDATA", "")
    for path in (
        os.path.join(pf86, r"Microsoft\Edge\Application\msedge.exe"),
        os.path.join(pf, r"Microsoft\Edge\Application\msedge.exe"),
        os.path.join(pf, r"Google\Chrome\Application\chrome.exe"),
        os.path.join(pf86, r"Google\Chrome\Application\chrome.exe"),
        os.path.join(local, r"Google\Chrome\Application\chrome.exe"),
    ):
        if os.path.isfile(path):
            return path
    return None


def open_window(url):
    exe = browser_exe()
    if exe:
        subprocess.Popen([exe, "--app=" + url, "--window-size=1360,880"], creationflags=NO_WINDOW)
    else:
        webbrowser.open(url)


def already_running(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/hello", timeout=1.5) as resp:
            return json.load(resp).get("app") == "loop-bench"
    except Exception:  # noqa: BLE001
        return False


def main():
    dev = "--dev" in sys.argv
    no_window = dev or "--no-window" in sys.argv
    port = DEFAULT_PORT
    if "--port" in sys.argv:
        port = int(sys.argv[sys.argv.index("--port") + 1])

    if already_running(port):
        if not no_window:
            open_window(f"http://127.0.0.1:{port}/")
        return

    server = None
    for p in range(port, port + 10):
        try:
            server = ThreadingHTTPServer(("127.0.0.1", p), Handler)
            port = p
            break
        except OSError:
            continue
    if server is None:
        log("could not open a local port")
        return
    server.daemon_threads = True
    server.hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
    server.origins = {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}
    clean_cache()
    url = f"http://127.0.0.1:{port}/"
    log(f"Loop Bench {VERSION} listening on {url}")
    if not dev:
        threading.Thread(target=idle_watch, args=(server,), daemon=True).start()
    if not no_window:
        open_window(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if vlc:
            vlc.shutdown()
        for job in list(JOBS.values()):
            if job.proc and job.proc.poll() is None:
                job.proc.kill()


if __name__ == "__main__":
    main()
