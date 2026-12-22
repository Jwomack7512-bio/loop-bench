"""Tests converting videos the browser can't play, from start to finish through the helper.
   python tests/convert_test.py [folder with ffmpeg.exe]
Uses ffmpeg from that folder, tools/ or the PATH. It is never downloaded by this test."""
import http.client, json, os, re, shutil, subprocess, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 47991
where = os.pathsep.join(sys.argv[1:2] + [os.path.join(ROOT, "tools"), os.environ["PATH"]])
FF = shutil.which("ffmpeg", path=where)
if not FF:
    sys.exit("SKIPPED: no ffmpeg found. Give its folder: python tests/convert_test.py <folder>")
bad = 0


def check(ok, what):
    global bad
    bad += not ok
    print("   ok   " if ok else "   FAIL ", what, flush=True)


def ff(*args):
    return subprocess.run([FF, "-hide_banner", "-nostdin", *args], capture_output=True)


def look(path):
    """What is in a video: its description, the time of every frame, and a tiny grey copy of each."""
    r = ff("-i", path, "-map", "0:v:0", "-vf", "showinfo,scale=32:32,format=gray", "-fps_mode", "passthrough", "-f", "rawvideo", "-")
    text = r.stderr.decode("utf-8", "replace")
    times = [float(t) for t in re.findall(r"pts_time:([-\d.]+)", text)]
    keys = [float(t) for t, k in re.findall(r"pts_time:([-\d.]+).*?iskey:(\d)", text) if k == "1"]
    size = re.search(r"showinfo.*? s:(\d+)x(\d+)", text)
    return {"times": [t - times[0] for t in times], "keys": [k - times[0] for k in keys], "size": tuple(map(int, size.groups())), "sound": "Audio: aac" in text,
            "h264": "Video: h264" in text and "yuv420p" in text, "px": [r.stdout[i * 1024:(i + 1) * 1024] for i in range(len(r.stdout) // 1024)]}


def far(a, b):
    return sum(abs(x - y) for x, y in zip(a, b)) / 1024


tmp = tempfile.mkdtemp(prefix="lb-convert-")
proc = None
try:
    pic = ["-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=3", "-f", "lavfi", "-i", "sine=440:d=3"]
    uneven = ["-vf", "select='mod(n,5)'", "-fps_mode", "passthrough"]
    make = {
        "iPhone clip.mov": pic + uneven + ["-pix_fmt", "yuv420p10le", "-c:v", "libx265", "-x265-params", "log-level=error", "-preset", "ultrafast", "-tag:v", "hvc1", "-c:a", "aac"],
        "camera.mov": pic + ["-c:v", "prores_ks", "-c:a", "pcm_s16le"],
        "old lesson.wmv": pic + ["-c:v", "wmv2", "-b:v", "3M", "-c:a", "wmav2"],
        "disc.mpg": ["-f", "lavfi", "-i", "testsrc2=s=720x480:r=30000/1001:d=3"] + ["-c:v", "mpeg2video", "-b:v", "5M"],
    }
    with ThreadPoolExecutor(2) as pool:
        for name, r in zip(make, pool.map(lambda kv: ff(*kv[1], os.path.join(tmp, kv[0])), make.items())):
            assert r.returncode == 0, (name, r.stderr[-400:])
    # phones store the picture sideways with a note to turn it
    phone = os.path.join(tmp, "iPhone clip.mov")
    r = ff("-display_rotation", "90", "-i", phone, "-c", "copy", phone + ".turned.mov")
    assert r.returncode == 0, r.stderr[-400:]
    os.replace(phone + ".turned.mov", phone)
    with open(os.path.join(tmp, "broken.avi"), "wb") as fh:
        fh.write(b"this is not a video" * 1000)

    home = os.path.join(tmp, "app home")
    os.makedirs(home)
    shutil.copy(os.path.join(ROOT, "loop_bench.py"), home)
    shutil.copytree(os.path.join(ROOT, "app"), os.path.join(home, "app"))
    out = os.path.join(tmp, "videos")
    with open(os.path.join(home, "config.json"), "w") as fh:
        json.dump({"output_dir": out}, fh)
    proc = subprocess.Popen([sys.executable, os.path.join(home, "loop_bench.py"), "--dev", "--port", str(PORT)],
                            env=dict(os.environ, PATH=os.path.dirname(FF) + os.pathsep + os.environ["PATH"]), stderr=subprocess.DEVNULL)

    def ask(method, path, body=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=60)
        c.request(method, path, body, headers or {})
        return c.getresponse().read()
    for _ in range(100):
        try:
            token = re.search(rb'helper" content="([^"]+)"', ask("GET", "/")).group(1).decode()
            break
        except OSError:
            time.sleep(0.1)
    tok = {"X-LB-Token": token}

    def convert(name):
        with open(os.path.join(tmp, name), "rb") as fh:
            job = json.loads(ask("POST", "/api/convert?name=" + quote(name), fh.read(), tok))
        seen = set()
        for _ in range(600):
            job = json.loads(ask("GET", "/api/job/" + job["id"], None, tok))
            seen.add(job["percent"])
            if job["state"] != "running":
                break
            time.sleep(0.1)
        return job, seen

    for name in make:
        before = os.path.getsize(os.path.join(tmp, name))
        t0 = time.time()
        job, seen = convert(name)
        if job["state"] != "done":
            check(False, f"{name}: {job.get('error')}")
            continue
        a, b = look(os.path.join(tmp, name)), look(job["result"]["path"])
        n = len(a["times"])
        off = max(abs(x - y) for x, y in zip(a["times"], b["times"])) if n == len(b["times"]) else 9
        check(b["h264"] and n == len(b["times"]) and n > 60 and off < 0.0015, f"{name}: a playable MP4 with all {n} frames ({len(b['times'])}), each at its own time (at most {off * 1000:.2f} ms off), in {time.time() - t0:.1f} s")
        wrong = [i for i in range(n) if min(range(max(0, i - 2), min(n, i + 3)), key=lambda j: far(b["px"][i], a["px"][j])) != i] if n == len(b["px"]) else "all"
        check(not wrong, f"{name}: the frames are in the right order {wrong or ''}")
        gaps = [y - x for x, y in zip(b["keys"], b["keys"][1:])]
        check(len(gaps) >= 4 and max(gaps) < 0.6, f"{name}: quick to step backwards (a full picture every {max(gaps or [9]):.2f} s)")
        check(b["size"] == a["size"] and (a["size"][0] < a["size"][1]) == name.startswith("iPhone"), f"{name}: the right way up, {b['size'][0]}x{b['size'][1]}")
        check(b["sound"] == (name != "disc.mpg"), f"{name}: sound {'kept' if b['sound'] else 'was never there'}")
        check(os.path.getsize(os.path.join(tmp, name)) == before, f"{name}: the original is untouched")
    job, _ = convert("broken.avi")
    check(job["state"] == "error" and job["error"], f"a broken file is refused: {job.get('error')}")
    left = [f for f in os.listdir(os.path.join(home, "cache"))] + [f for f in os.listdir(out) if not f.endswith(".mp4")]
    check(not left and len(os.listdir(out)) == len(make), f"no temporary files are left behind {left or ''}")
finally:
    if proc:
        proc.kill()
        proc.wait()
    shutil.rmtree(tmp, ignore_errors=True)
print(f"\n{bad} FAILED" if bad else "\nALL PASSED")
sys.exit(1 if bad else 0)
