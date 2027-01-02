"""Authenticated desktop video sources and VLC sessions for Loop Bench."""
import json
import os
import secrets
import struct
import subprocess
import tempfile
import threading
import time
import vlc_player

EXTS = set('.avi .mkv .mov .mp4 .m4v .webm .wmv .mpg .mpeg .ts .mts .m2ts .3gp .flv .ogv .vob .asf .divx .mxf'.split())
STORE = os.path.join(os.environ.get("LOCALAPPDATA", tempfile.gettempdir()), "Loop Bench", "selected.json")
LOCK = threading.RLock()
SESSIONS = {}
# Hold dropped originals while a save or comparison is using them.
SAVES = {}


def retain_for_save(key):
    with LOCK:
        video = session(key)
        tmp = SESSIONS[key][1]
        if tmp:
            SAVES[key] = SAVES.get(key, 0) + 1

    def release():
        if tmp:
            with LOCK:
                SAVES[key] -= 1
                if not SAVES[key]:
                    del SAVES[key]
                    if key not in SESSIONS:
                        tmp.cleanup()

    return video.path, release


def available():
    return bool(vlc_player.find_vlc())


def selected():
    try:
        with open(STORE, encoding='utf-8') as src:
            return json.load(src)
    except (OSError, ValueError):
        return {}


def remember(path):
    """Only the system file dialog grants access. An API caller cannot supply a path."""
    path = os.path.realpath(path)
    if os.path.splitext(path)[1].lower() not in EXTS or not os.path.isfile(path):
        raise ValueError("Choose a video file")
    stat = os.stat(path)
    with LOCK:
        items = selected()
        key = next((k for k, p in items.items() if p == path), secrets.token_hex(16))
        items.pop(key, None)
        items[key] = path
        os.makedirs(os.path.dirname(STORE), exist_ok=True)
        with tempfile.NamedTemporaryFile('w', dir=os.path.dirname(STORE), delete=False, encoding='utf-8') as tmp:
            json.dump(dict(list(items.items())[-120:]), tmp)
        os.replace(tmp.name, STORE)
    return dict(selected=key, name=os.path.basename(path), size=stat.st_size,
                modified=stat.st_mtime_ns // 1000000)


def resolve(key):
    with LOCK:
        path = selected().get(key)
    if path and os.path.realpath(path) == path and os.path.isfile(path) and os.path.splitext(path)[1].lower() in EXTS:
        return path
    return None


def choose():
    # The embedded Windows Python distribution may not have Tk.
    filters = ';'.join('*' + x for x in sorted(EXTS))
    ps = r"""
Add-Type -AssemblyName System.Windows.Forms
$form = New-Object Windows.Forms.Form
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.Opacity = 0
$form.Show()
$d = New-Object Windows.Forms.OpenFileDialog
$d.Title = 'Open video in Loop Bench'
$d.Filter = 'Video files|FILTERS|All files|*.*'
if ($d.ShowDialog($form) -eq 'OK') {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    [Console]::Write($d.FileName)
}
$d.Dispose()
$form.Dispose()
""".replace('FILTERS', filters)
    exe = os.path.join(os.environ['SystemRoot'], 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    out = subprocess.run([exe, '-NoProfile', '-STA', '-Command', ps], capture_output=True,
                         creationflags=subprocess.CREATE_NO_WINDOW, check=True)
    path = out.stdout.decode("utf-8-sig").strip()
    return remember(path) if path else {}


def close(key):
    with LOCK:
        entry = SESSIONS.pop(key, None)
        if entry:
            video, tmp, _ = entry
            try:
                video.close()
            finally:
                if tmp and key not in SAVES:
                    tmp.cleanup()


def expire():
    with LOCK:
        stale = [k for k, (_, _, t) in SESSIONS.items() if time.monotonic() - t > 45]
    for k in stale:
        close(k)


def shutdown():
    with LOCK:
        keys = list(SESSIONS)
    for k in keys:
        close(k)


def session(key):
    with LOCK:
        if key not in SESSIONS:
            raise ValueError("This VLC session has ended. Reopen the video.")
        entry = SESSIONS[key]
        entry[2] = time.monotonic()
        return entry[0]


class SharedSource:
    """Keep the editor's dropped original alive until this pane closes."""
    def __init__(self, key):
        with LOCK:
            if session(key).preview:
                raise ValueError("Choose the original video in the editor")
            self.path, self.cleanup = retain_for_save(key)


def open_video(handler, query, own_video):
    tmp = None
    try:
        if 'parent' in query:
            tmp = SharedSource(query['parent'][0])
            path = tmp.path
        elif 'selected' in query:
            path = resolve(query['selected'][0])
        elif 'path' in query:
            path = own_video(query['path'][0])
        else:
            # A dropped File has no OS path in the browser. Stage unchanged bytes
            # outside OneDrive, then release them with the session.
            ext = os.path.splitext(query.get('name', [''])[0])[1].lower()
            if ext not in EXTS:
                raise ValueError("Unsupported video extension")
            tmp = tempfile.TemporaryDirectory(prefix="loopbench-vlc-")
            path = os.path.join(tmp.name, 'input' + ext)
            with open(path, 'wb') as out:
                if handler.receive(out, 64 * 1024 ** 3) is None:
                    raise ValueError("Interrupted while reading the video")
        if not path:
            raise ValueError("Choose the original video again")
        video = vlc_player.Video(path, preview='parent' in query)
        key = secrets.token_hex(16)
        with LOCK:
            SESSIONS[key] = [video, tmp, time.monotonic()]
        tmp = None
        try:
            handler.send_json(dict(id=key, **video.info))
        except OSError:
            close(key)
            raise
    finally:
        if tmp:
            tmp.cleanup()


def frames(handler, key):
    """Send uncompressed I420 pictures over loopback. No encoded copy is created."""
    try:
        keys = key.split(',')
        if len(keys) > 6:
            raise ValueError("Choose up to six loops")
        videos = [session(k) for k in keys]
    except ValueError as exc:
        return handler.send_error_json(404, str(exc))
    handler.send_response(200)
    handler.send_header("Content-Type", "application/octet-stream")
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.send_header("Connection", "close")
    handler.end_headers()
    # One connection for the whole grid leaves browser connections free
    # for controls and the editor. A group packet starts with its pane index.
    if len(videos) > 1:
        return group_frames(handler, videos)
    video = videos[0]
    last = 0
    try:
        while not video.closed:
            with video.changed:
                video.changed.wait_for(lambda: video.closed or video.serial != last, timeout=.35)
                if video.closed:
                    break
                current = video.serial
                w, h, data = video.picture
            if current == last:
                data = b''
            last = current
            # A fixed 32 byte header before each frame or playback state update.
            handler.wfile.write(struct.pack('<8I', len(data), w, h, int(max(0, video.position)),
                                            int(video.playing), video.rounds, int(bool(video.error)),
                                            video.revision))
            if data:
                handler.wfile.write(data)
    except OSError:
        pass


def group_frames(handler, videos):
    last = [0] * len(videos)
    heartbeat = 0
    try:
        while True:
            now = time.monotonic()
            for index, video in enumerate(videos):
                with video.changed:
                    if video.closed:
                        return
                    serial = video.serial
                    if serial == last[index] and now < heartbeat:
                        continue
                    w, h, data = video.picture
                if serial == last[index]:
                    data = b''
                last[index] = serial
                handler.wfile.write(struct.pack('<9I', index, len(data), w, h, int(max(0, video.position)),
                                                int(video.playing), video.rounds, int(bool(video.error)),
                                                video.revision))
                if data:
                    handler.wfile.write(data)
            if now >= heartbeat:
                heartbeat = now + .35
            time.sleep(.012)
    except OSError:
        pass
