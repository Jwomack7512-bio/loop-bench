"""Local LibVLC 3 playback for the Windows helper. No transcode or external player."""
import ctypes as c
import os
import struct
import threading
import time

P, U, I, T = c.c_void_p, c.c_uint, c.c_int, c.c_int64
PU = c.POINTER(U)
FORMAT = c.CFUNCTYPE(U, c.POINTER(P), P, PU, PU, PU, PU)
LOCK = c.CFUNCTYPE(P, P, c.POINTER(P))
DISPLAY = c.CFUNCTYPE(None, P, P)
_engine_lock = threading.Lock()
_engine = None


def find_vlc():
    if os.name != 'nt':
        return None
    # Resolve alongside the helper, regardless of the shortcut's working directory.
    local = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'libvlc')
    if all(os.path.isfile(os.path.join(local, f)) for f in ('libvlc.dll', 'libvlccore.dll')) and os.path.isdir(os.path.join(local, 'plugins')):
        return local
    # Developers running a source checkout can still use the system installation.
    for base in ('ProgramW6432', 'ProgramFiles', 'ProgramFiles(x86)'):
        folder = os.path.join(os.environ.get(base, ''), 'VideoLAN', 'VLC')
        if os.path.isabs(folder) and os.path.isfile(os.path.join(folder, 'libvlc.dll')):
            return folder


class Engine:
    def __init__(self):
        folder = find_vlc()
        if not folder:
            raise RuntimeError("VLC isn't installed")
        # LibVLC discovers plugins beside its DLL. Ignore extra plugin directories
        # inherited from other VLC installations in this helper process.
        os.environ.pop("VLC_PLUGIN_PATH", None)
        self.directory = os.add_dll_directory(folder)
        lib = c.CDLL(os.path.join(folder, "libvlc.dll"))
        self.lib = lib

        def bind(name, ret, *args):
            f = getattr(lib, 'libvlc_' + name)
            f.argtypes, f.restype = args, ret
            return f

        if not bind('get_version', c.c_char_p)().startswith(b'3.'):
            raise RuntimeError("Loop Bench needs VLC 3")
        self.media = bind('media_new_path', P, P, c.c_char_p)
        self.create = bind('media_player_new_from_media', P, P)
        self.release_media = bind('media_release', None, P)
        self.release = bind('media_player_release', None, P)
        self.callbacks = bind('video_set_callbacks', None, P, LOCK, P, DISPLAY)
        self.setup = bind('video_set_format_callbacks', None, P, FORMAT, P)
        self.play = bind('media_player_play', I, P)
        self.pause = bind('media_player_set_pause', None, P, I)
        self.stop = bind('media_player_stop', None, P)
        self.state = bind('media_player_get_state', I, P)
        self.length = bind('media_player_get_length', T, P)
        self.pos = bind('media_player_get_time', T, P)
        self.seek = bind('media_player_set_time', None, P, T)
        self.speed = bind('media_player_set_rate', I, P, c.c_float)
        self.mute = bind('audio_set_mute', None, P, I)
        self.audio = bind('audio_get_track_count', I, P)
        self.fps = bind('media_player_get_fps', c.c_float, P)
        self.size = bind('video_get_size', I, P, U, PU, PU)
        opts = [b'--ignore-config', b'--quiet', b'--no-video-title-show', b'--no-osd',
                b'--no-sub-autodetect-file', b'--no-spu', b'--no-repeat', b'--no-loop']
        self.ctx = bind('new', P, I, c.POINTER(c.c_char_p))(len(opts), (c.c_char_p * len(opts))(*opts))
        if not self.ctx:
            raise RuntimeError("VLC couldn't start")


def engine():
    global _engine
    with _engine_lock:
        if _engine is None:
            _engine = Engine()
        return _engine


def aligned(n):
    return (n + 31) & ~31


def avi_duration(path, fps):
    """Use AVI stream length rather than a rounded duration or the main header count."""
    if not path.lower().endswith(".avi"):
        return None
    with open(path, "rb") as src:
        header = src.read(65536)
    if header[:4] != b"RIFF" or header[8:12] != b"AVI ":
        return None
    i = header.find(b"strh")
    while 0 <= i <= len(header) - 44:
        if header[i + 8:i + 12] == b"vids":
            scale, rate, _, count = struct.unpack_from("<4I", header, i + 28)
            if scale and rate and 0 < count < 12000000 and abs(rate / scale - fps) < .01:
                return count / fps if fps > 0 else None
        i = header.find(b"strh", i + 4)
    return None


class Video:
    """Keep C callbacks alive until VLC stops. Only retain the latest decoded picture."""
    def __init__(self, path, preview=False):
        self.preview = preview
        self.path = path
        self.guard = threading.RLock()
        self.changed = threading.Condition()
        self.serial = 0
        self.picture = None
        self.closed = False
        self.playing = False
        self.rate = 1.0
        self.loop = None
        self.rounds = 0
        self.revision = 0
        self.position = self.raw = 0
        self.clock = time.monotonic()
        self.error = ''
        self.v = v = engine()
        media = v.media(v.ctx, os.fsdecode(path).encode('utf8'))
        if not media:
            raise RuntimeError("VLC couldn't open this file")
        self.p = p = v.create(media)
        v.release_media(media)
        if not p:
            raise RuntimeError("VLC couldn't create a player")
        self._callbacks = (FORMAT(self._format), LOCK(self._lock), DISPLAY(self._display))
        v.callbacks(p, self._callbacks[1], None, self._callbacks[2])
        v.setup(p, self._callbacks[0], None)
        try:
            v.mute(p, 1)
            if v.play(p) < 0:
                raise RuntimeError("VLC couldn't play this file")
            until = time.monotonic() + 12
            while not self.serial or v.length(p) <= 0:
                if time.monotonic() > until or v.state(p) in (6, 7):
                    raise RuntimeError("VLC couldn't read a video track")
                time.sleep(.015)
            v.pause(p, 1)
            duration = v.length(p) / 1000
            exact = avi_duration(path, v.fps(p))
            if exact and abs(exact - duration) < 1:
                duration = exact
            self.length = round(duration * 1000)
            w, h = U(), U()
            v.size(p, 0, c.byref(w), c.byref(h))
            self.info = dict(width=w.value or self.width, height=h.value or self.height,
                             duration=duration, fps=v.fps(p), hasAudio=v.audio(p) > 0)
            self._seek(0)
            threading.Thread(target=self._watch, daemon=True).start()
        except Exception:
            self.close()
            raise

    def _format(self, opaque, chroma, w, h, pitches, lines):
        # Limit transport bandwidth, not the original file or the exported clip.
        if not w[0] or not h[0]:
            return 0
        width, height = (768, 432) if self.preview else (1920, 1080)
        scale = min(1, width / w[0], height / h[0])
        self.width = w[0] = max(2, round(w[0] * scale / 2) * 2)
        self.height = h[0] = max(2, round(h[0] * scale / 2) * 2)
        c.memmove(chroma, b'I420', 4)
        n = 0
        offsets = []
        for i, divisor in enumerate((1, 2, 2)):
            pitches[i] = aligned(w[0] // divisor)
            lines[i] = aligned(h[0] // divisor)
            offsets.append(n)
            n += pitches[i] * lines[i]
        self.storage = c.create_string_buffer(n + 32)
        self.base = aligned(c.addressof(self.storage))
        self.offsets, self.n = offsets, n
        return 1

    def _lock(self, opaque, planes):
        for i, off in enumerate(self.offsets):
            planes[i] = self.base + off
        return self.base

    def _display(self, opaque, picture):
        if self.closed:
            return
        data = c.string_at(self.base, self.n)
        # VLC repaints paused pictures regularly, even when nothing changed.
        if not self.playing and self.picture and self.picture[2] == data:
            return
        with self.changed:
            self.picture = (self.width, self.height, data)
            self.serial += 1
            self.changed.notify_all()

    def _seek(self, ms):
        self.position = min(max(0, int(ms)), self.length - 1)
        self.v.seek(self.p, self.position)
        self.raw = self.v.pos(self.p)
        self.clock = time.monotonic()

    def control(self, body):
        with self.guard:
            if self.closed:
                return
            v, p = self.v, self.p
            playing = bool(body['playing'])
            rate = max(.1, min(1, float(body['rate'])))
            span = body.get('loop')
            self.loop = (max(0, int(span[0])), min(self.length, int(span[1]))) if span else None
            if self.loop and self.loop[0] >= self.loop[1]:
                self.loop = None
            if v.state(p) == 6:
                v.stop(p)
                v.play(p)
                v.pause(p, 1)
            if not playing and self.playing:
                v.pause(p, 1)
            if rate != self.rate:
                v.speed(p, rate)
                self.rate = rate
            v.mute(p, int(bool(body.get('muted')) or rate < .5))
            if body.get('seek') is not None:
                self._seek(body['seek'])
            if playing and not self.playing:
                self.clock = time.monotonic()
                v.pause(p, 0)
            self.playing = playing
            self.revision = int(body.get('revision', 0)) & 0xffffffff

    def _watch(self):
        # LibVLC 3 reports time only a few times a second. Interpolate between
        # updates so the loop restarts even while the browser is painting.
        while not self.closed:
            time.sleep(.01 if self.playing else .05)
            with self.guard:
                if self.closed or not self.playing:
                    continue
                v, p = self.v, self.p
                now = time.monotonic()
                state, raw = v.state(p), v.pos(p)
                if state == 7:
                    self.error = "VLC stopped while reading this video"
                    self.playing = False
                    continue
                if raw >= 0 and raw != self.raw:
                    self.position = self.raw = raw
                elif state == 3:
                    self.position += (now - self.clock) * self.rate * 1000
                self.clock = now
                if self.loop and (self.position >= self.loop[1] or state == 6):
                    if state == 6:
                        v.stop(p)
                        v.play(p)
                        v.speed(p, self.rate)
                    self._seek(self.loop[0])
                    self.rounds += 1
                elif state == 6 or self.position >= self.length:
                    self.playing = False
                    self.position = self.length
                    v.pause(p, 1)

    def close(self):
        with self.guard:
            if self.closed:
                return
            self.closed = True
            with self.changed:
                self.changed.notify_all()
            self.v.stop(self.p)
            self.v.release(self.p)
            self._callbacks = None
            self.picture = self.storage = None
