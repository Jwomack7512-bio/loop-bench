/* VLC supplies pictures to the same stage and plays the audio on Windows. */
import { FrameTimes } from "./frames.js";

const align = n => (n + 31) & ~31;

export class VlcPlayer extends EventTarget {
  constructor(stage, api, token) {
    super();
    this.api = api;
    this.token = token;
    this.cv = document.createElement("canvas");
    this.cv.hidden = true;
    Object.assign(this.cv.style, { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain", zIndex: 4 });
    this.ctx = this.cv.getContext("2d", { alpha: false });
    stage.appendChild(this.cv);
    this.pos = 0;
    this.playing = false;
    this.rate = 1;
    this.hold = 0;
    this.muted = true;
  }
  get visible() { return this.cv; }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  async load(what, signal) {
    this.unload();
    const src = what.parent ? "parent=" + encodeURIComponent(what.parent)
      : what.selected ? "selected=" + encodeURIComponent(what.selected)
      : what.path ? "path=" + encodeURIComponent(what.path) : "name=" + encodeURIComponent(what.file.name);
    const info = await this.api("/api/vlc/open?" + src, { body: what.file || "", signal });
    this.id = info.id;
    this.abort = new AbortController();
    this.rev = this.rounds = this.pos = 0;
    this.loop = null;
    this.main = { videoWidth: info.width, videoHeight: info.height };
    const fps = info.fps > 0 && info.fps <= 240 ? info.fps : 30;
    if (!(info.duration > 0) || info.duration * fps > 12000000) throw Error("Invalid video duration");
    this.frames = what.frames || FrameTimes.steady(fps, info.duration);
    if (!what.frames) this.frames.info = info;
    this.heartbeat = setInterval(() => this.api("/api/vlc/ping?id=" + info.id, { body: "" }).catch(() => {}), 15000);
    this.queue = Promise.resolve();
    this.lastSeek = 0;
    this.drawn = false;
    // Comparison players share one picture stream after every pane opens.
    if (what.parent) return;
    let timeout, cancel;
    try { await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(Error("VLC didn't return a picture")), 12000);
      cancel = () => reject(new DOMException("Cancelled", "AbortError"));
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      this.read(info.id, this.abort.signal, resolve).catch(e => {
        if (this.id !== info.id) return;
        if (this.drawn) {
          this.unload();
          this.emit("failure", e.message);
        } else reject(e);
      });
    }); } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
    }
    this.cv.hidden = false;
  }
  async read(id, signal, first, group = null) {
    const r = await fetch("/api/vlc/frames?id=" + id, { headers: { "X-LB-Token": this.token }, signal });
    if (!r.ok) throw Error("Could not connect to VLC");
    const reader = r.body.getReader();
    let chunk = new Uint8Array(), offset = 0;
    const next = async n => {
      const result = new Uint8Array(n);
      for (let at = 0; at < n;) {
        if (offset === chunk.length) {
          const part = await reader.read();
          if (part.done) throw Error("VLC disconnected. Please reopen the video.");
          chunk = part.value; offset = 0;
        }
        const len = Math.min(chunk.length - offset, n - at);
        result.set(chunk.subarray(offset, offset + len), at);
        at += len; offset += len;
      }
      return result;
    };
    while (!signal.aborted) {
      const pane = group ? group[new DataView((await next(4)).buffer).getUint32(0, true)] : this;
      const [size, w, h, ms, playing, rounds, error, revision] = new Uint32Array((await next(32)).buffer);
      if (size > 16000000 || error) throw Error("VLC couldn't read this video");
      const data = size ? await next(size) : null;
      if (signal.aborted || !pane.id) return;
      pane.paint(data, w, h, ms, playing, rounds, revision, first);
    }
  }
  paint(data, w, h, ms, playing, rounds, revision, first) {
    if (data) {
      const stride = align(w), uv = align(w / 2), u = stride * align(h);
      const layout = [{ stride, offset: 0 }, { stride: uv, offset: u }, { stride: uv, offset: u + uv * align(h / 2) }];
      const frame = new VideoFrame(data, { format: "I420", codedWidth: w, codedHeight: h, layout, timestamp: ms * 1000 });
      try {
        const width = Math.round(h * this.main.videoWidth / this.main.videoHeight);
        if (this.cv.width !== width || this.cv.height !== h) { this.cv.width = width; this.cv.height = h; }
        this.ctx.drawImage(frame, 0, 0, width, h);
      } finally { frame.close(); }
      if (!this.drawn) { this.drawn = true; first(); }
    }
    if (revision !== this.rev || !this.playing || this.hold) return;
    const current = this.frames.at((ms + 0.5) / 1000);
    this.pos = this.loop ? Math.min(this.loop.b, Math.max(this.loop.a, current)) : current;
    this.emit("frame", this.pos);
    if (rounds !== this.rounds) { this.rounds = rounds; this.emit("again"); }
    if (!playing) { this.playing = false; this.emit("state", false); }
  }
  command(seek = null) {
    if (!this.id) return Promise.resolve();
    const id = this.id, f = this.frames, l = this.loop;
    const json = { revision: ++this.rev, seek, playing: this.playing && !this.hold, rate: this.rate,
      muted: this.muted || !!this.hold, loop: l ? [Math.floor(f.start(l.a) * 1000), Math.ceil(f.stop(l.b) * 1000)] : null };
    if (seek !== null) this.lastSeek = json.revision;
    this.queue = this.queue.then(async () => {
      if (json.revision < this.lastSeek) return; // coalesce scrub events while VLC is busy
      if (id === this.id) await this.api("/api/vlc/control?id=" + id, { json });
    }).catch(e => { if (id === this.id) { this.unload(); this.emit("failure", e.message); } });
    return this.queue;
  }
  setLoop(l) {
    this.loop = l ? { a: this.frames.clamp(l.a), b: this.frames.clamp(l.b) } : null;
    return this.command();
  }
  setSpeed(rate, hold = 0) {
    const changedMode = !!this.hold !== !!hold;
    this.rate = rate; this.hold = hold;
    this.schedule();
    return this.command(changedMode ? this.time() : null);
  }
  setSound(volume, muted) { this.muted = muted || !volume; return this.command(); }
  time() { return Math.floor(this.frames.start(this.pos) * 1000); }
  goto(i) {
    if (!this.id) return Promise.resolve();
    this.pos = this.frames.clamp(i);
    this.emit("frame", this.pos);
    return this.command(this.time());
  }
  next(dir) {
    const l = this.loop, n = this.pos + dir;
    return l && n > l.b ? l.a : l && n < l.a ? l.b : this.frames.clamp(n);
  }
  step(dir) { this.pause(); return this.goto(this.next(dir)); }
  schedule() {
    clearTimeout(this.timer);
    if (this.playing && this.hold) this.timer = setTimeout(async () => {
      const i = this.next(1);
      if (!this.loop && i === this.pos) return this.pause();
      if (i <= this.pos) this.emit("again");
      await this.goto(i); this.schedule();
    }, this.hold);
  }
  play() {
    if (this.playing || !this.id) return;
    if (this.loop && (this.pos < this.loop.a || this.pos > this.loop.b)) this.pos = this.loop.a;
    if (!this.loop && this.pos === this.frames.length - 1) this.pos = 0;
    this.playing = true; this.emit("state", true);
    this.schedule();
    return this.command(this.time());
  }
  pause() {
    if (!this.playing) return;
    this.playing = false; this.emit("state", false);
    clearTimeout(this.timer);
    return this.command();
  }
  toggle() { return this.playing ? this.pause() : this.play(); }
  unload() {
    const id = this.id;
    this.id = null;
    this.playing = false;
    this.cv.hidden = true;
    this.abort?.abort();
    clearTimeout(this.timer); clearInterval(this.heartbeat);
    if (id) fetch("/api/vlc/close?id=" + id, { method: "POST", keepalive: true,
      headers: { "X-LB-Token": this.token }, body: "" }).catch(() => {});
  }
}
