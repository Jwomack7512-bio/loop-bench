/* Loop Bench — playing, looping and stepping.

   Two video players sit on top of each other. One plays; the other waits, already parked on
   the frame that's needed next (the start of the loop, or the next frame when stepping).
   Swapping them takes no time, so a loop doesn't stutter and a step is instant.

   While a loop plays, the picture goes through a canvas on top of both. Every frame's own time
   is checked before it's drawn, so a frame from outside the loop can't appear even if the
   computer is busy: the last good frame just stays up a moment longer.

   Loops too short for the waiting player to get ready in time (a handful of frames) are
   copied into memory once and drawn from there. */
import { FrameTimes } from "./frames.js";

const SHORT = 0.9;            // seconds on screen; shorter loops are drawn from memory
const SHORT_MAX = 64;         // never keep more frames than this
const MIN_RATE = 0.0625;      // browsers refuse to play slower than this
// Safari's frame callback can name the wrong frame (WebKit bug 283448), so it isn't trusted there.
const TRUST_CALLBACK = "requestVideoFrameCallback" in HTMLVideoElement.prototype && !/^((?!chrome|chromium|android|edg).)*safari/i.test(navigator.userAgent);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export class Player extends EventTarget {
  constructor(stage, maxEdge = 1920) {
    super();
    this.stage = stage;
    this.maxEdge = maxEdge;
    this.v = [0, 1].map(() => {
      const v = document.createElement("video");
      v.playsInline = true; v.preload = "auto"; v.disableRemotePlayback = true;
      v.setAttribute("playsinline", ""); v.className = "vid";
      Object.assign(v.style, { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain" });
      stage.appendChild(v);
      return v;
    });
    this.cv = document.createElement("canvas");
    this.cv.className = "vid";
    Object.assign(this.cv.style, { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain", zIndex: 3, display: "none" });
    stage.appendChild(this.cv);
    this.k = 0;
    this.seen = [null, null];  // the frame each player last put on screen: { t: its time, at: when }
    this.leads = new Map();    // for each speed, how many ms early to start the waiting player; learned as we play
    if (TRUST_CALLBACK) this.v.forEach((v, w) => {
      const cb = (now, m) => { this.seen[w] = { t: m.mediaTime, at: m.expectedDisplayTime }; if (this.onSeen) this.onSeen(w); v.requestVideoFrameCallback(cb); };
      v.requestVideoFrameCallback(cb);
    });
    this.frames = null; this.offset = 0; this.patience = 80;
    this.loop = null;          // { a, b }: first and last frame, both included
    this.rate = 1; this.hold = 0; this.volume = 1; this.muted = false;
    this.playing = false; this.pos = 0;
    this.parked = [-1, -1];    // which frame each player is parked on, -1 = none
    this.run = 0;              // goes up whenever playback is started or stopped
    this.short = null;         // frames of a short loop, kept in memory
    this.stepLock = Promise.resolve();
    this.raise();
  }

  get main() { return this.v[this.k]; }
  get spare() { return this.v[1 - this.k]; }
  /** What's on screen right now: a video, or the canvas during a very short loop. */
  get visible() { return this.cv.style.display === "none" ? this.main : this.cv; }
  raise() { this.v[this.k].style.zIndex = 2; this.v[1 - this.k].style.zIndex = 1; }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  /* --------------------------------------------------------------- loading */
  /** src: URL both players can load. frames: FrameTimes, or null to work them out from fps. */
  async load(url, frames) {
    this.stop(); this.dropShort();
    this.frames = null; this.loop = null; this.pos = 0; this.parked = [-1, -1]; this.seen = [null, null]; this.k = 0; this.offset = 0; this.leads.clear();
    this.raise();
    await Promise.all(this.v.map((v) => new Promise((res, rej) => {
      const done = (fn, a) => { v.removeEventListener("loadeddata", ok); v.removeEventListener("error", bad); fn(a); };
      const ok = () => done(res), bad = () => done(rej, Object.assign(new Error("This video can't be played here."), { code: "unplayable", media: v.error }));
      v.addEventListener("loadeddata", ok); v.addEventListener("error", bad);
      v.src = url; v.load();
    })));
    if (!this.main.videoWidth) throw Object.assign(new Error("The picture in this video can't be shown here."), { code: "unplayable" });
    this.frames = frames || FrameTimes.steady(30, this.main.duration);
    // how many ms to wait for the right picture after a jump; with guessed or unreliable frame times it may never match
    this.patience = frames && TRUST_CALLBACK ? 3000 : 80;
    this.applySound();
    await this.show(0);
    this.emit("frame", 0);
  }
  unload() {
    // Do not start a final seek while tearing down a pane.
    this.playing = false; this.run++; this.want = null; this.onSeen = null;
    this.dropShort(); this.frames = null; this.loop = null;
    for (const v of this.v) { v._want = null; v.pause(); v.removeAttribute("src"); v.load(); }
  }

  /* ----------------------------------------------------------------- frames */
  /** Resolves to false if the browser never gets there. A slow computer can need many seconds. */
  seekTo(v, t) {
    return new Promise((res) => {
      let done = false;
      const end = (e) => { if (done) return; done = true; v.removeEventListener("seeked", end); v.removeEventListener("emptied", end); clearTimeout(timer); res(!!e); };
      const timer = setTimeout(end, 30000);
      v.addEventListener("seeked", end); v.addEventListener("emptied", end);
      v.currentTime = Math.min(Math.max(0, t + this.offset), (v.duration || 1e9));
    });
  }
  /** Park a player on frame i. `early` parks at its very start, ready to play the whole frame.
      It only counts as parked once that frame is really there. Resolves to whether it is. */
  async park(w, i, early) {
    const v = this.v[w], tag = i + (early ? 0.5 : 0);
    if (this.parked[w] === tag && !v.seeking) return true;
    this.parked[w] = -1;
    if (!v.paused) v.pause();
    const f = this.frames;
    const t = early ? f.start(i) + Math.min(0.002, f.span(i, i) * 0.25) : f.mid(i);
    const mark = (v._want = {}), before = this.seenNow(w);
    for (let tries = 0; tries < 3; tries++) {
      if (!(await this.seekTo(v, t + tries * 1e-4)) || v._want !== mark) return false;
      // "seeked" can arrive before the new picture does: a moment before, or much longer on a busy computer
      const t0 = performance.now();
      while (!this.shows(w, i) && performance.now() - t0 < this.patience) { await wait(4); if (v._want !== mark) return false; }
      const now = this.seenNow(w);
      if (this.shows(w, i) || this.patience <= 80) { this.parked[w] = tag; return true; }
      // a new picture did come, but its time reads one frame off: checking can't help with this video
      if (now !== before && Math.abs(now - i) <= 1) { this.patience = 80; this.parked[w] = tag; return true; }
    }
    return false;
  }
  shows(w, i) { return (TRUST_CALLBACK && this.seenFrame(w) === i) || this.seenNow(w) === i; }
  /** The frame in a player this instant, from the picture itself. */
  seenNow(w) { const pic = this.grab(w); pic.close(); return pic.i; }
  /** The frame a player really has on screen (-1 if unknown). */
  seenFrame(w) { return this.seen[w] ? this.frames.at(this.seen[w].t - this.offset + 0.0005) : -1; }
  isParked(w, i) { return Math.floor(this.parked[w]) === i && !this.v[w].seeking && this.v[w].paused; }

  swap() { this.k = 1 - this.k; this.raise(); }

  /** Show frame i, paused. */
  async show(i, dir = 0) {
    if (!this.frames) return;
    i = this.frames.clamp(i);
    if (this.isParked(1 - this.k, i)) this.swap();
    else if (!(await this.park(this.k, i))) {
      if (!this.frames) return;
      // it didn't get there: say what is really on screen rather than what was asked for
      const real = this.seenNow(this.k); if (real >= 0) i = real;
    }
    this.hideShort();
    this.pos = i;
    if (dir) { const n = this.neighbour(i, dir); if (n !== i) this.park(1 - this.k, n); }   // get the next one ready
  }
  neighbour(i, dir) {
    let n = i + dir;
    if (this.loop) { const { a, b } = this.loop; if (n > b) n = a; else if (n < a) n = b; }
    return this.frames.clamp(n);
  }

  /** Pause and move one frame (dir = 1 or -1). Inside a loop it wraps round. */
  step(dir) {
    if (!this.frames) return Promise.resolve();
    if (this.playing) this.pause();
    this.stepLock = this.stepLock.then(async () => {
      await this.settled;
      await this.show(this.neighbour(this.pos, dir), dir);
      this.emit("frame", this.pos);
    });
    return this.stepLock;
  }

  /** Jump to frame i. Safe to call many times in a row (dragging): only the newest one counts. */
  async goto(i) {
    if (!this.frames) return;
    i = this.frames.clamp(i);
    this.want = i;
    if (this.going) return this.going;
    const again = this.playing;
    if (again) this.pause();
    this.going = (async () => {
      await this.settled;
      while (this.want != null) { const w = this.want; this.want = null; await this.show(w); this.emit("frame", w); }
    })();
    try { await this.going; } finally { this.going = null; }
    if (again) await this.play();
  }

  /* --------------------------------------------------------------- settings */
  setLoop(loop) {
    this.loop = loop ? { a: this.frames.clamp(Math.min(loop.a, loop.b)), b: this.frames.clamp(Math.max(loop.a, loop.b)) } : null;
    this.dropShort();
    if (this.playing) this.restart();
  }
  setSpeed(rate, hold = 0) {
    this.rate = Math.max(MIN_RATE, rate); this.hold = hold;
    this.applySound();
    if (this.playing) this.restart();
  }
  setSound(volume, muted) { this.volume = volume; this.muted = muted; this.applySound(); }
  applySound() {
    const quiet = this.muted || this.rate < 0.5;      // slower than half speed it's only a rumble
    for (const v of this.v) { v.playbackRate = this.rate; v.volume = this.volume; v.muted = quiet; v.preservesPitch = true; }
  }

  /* ---------------------------------------------------------------- playing */
  async restart() { this.pause(); await this.settled; return this.play(); }
  toggle() { return this.playing ? this.pause() : this.play(); }

  async play() {
    if (!this.frames || this.playing) return;
    this.playing = true;
    const run = ++this.run;
    this.emit("state", true);
    await this.settled; await this.stepLock;
    if (run !== this.run) return;
    const L = this.loop, f = this.frames;
    if (L && (this.pos < L.a || this.pos > L.b)) await this.show(L.a);
    else if (!L && this.pos >= f.length - 1) await this.show(0);
    if (run !== this.run) return;
    if (this.hold) { this.playHeld(run); return; }
    if (L && f.span(L.a, L.b) / this.rate < SHORT && L.b - L.a < SHORT_MAX) return this.playShort(run);
    return this.playVideo(run);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.run++;
    const v = this.main, onCanvas = this.visible === this.cv;
    v.pause(); this.spare.pause();
    this.parked = this.spare.seeking ? [-1, -1] : this.parked.map((p, w) => (w === this.k ? -1 : p));
    // the picture stops wherever it was: work out which frame that is and sit squarely on it
    if (this.frames) {
      if (!onCanvas && !this.hold) {
        const s = this.seenFrame(this.k);
        this.pos = this.inLoop(s >= 0 ? s : Math.max(0, this.seenNow(this.k)));
      }
      this.settled = (async () => { await this.show(this.pos); this.emit("frame", this.pos); })();
    }
    this.emit("state", false);
  }
  stop() { if (this.playing) this.pause(); }
  inLoop(i) { const L = this.loop; return L ? Math.min(L.b, Math.max(L.a, i)) : i; }

  /** Ordinary playing, with the second player taking over at the end of the loop. */
  async playVideo(run) {
    const L = this.loop, f = this.frames;
    this.parked[this.k] = -1;
    this.applySound();
    if (L) {
      this.park(1 - this.k, L.a, true);
      // from here on only checked frames are visible
      this.fitCanvas(); const pic = this.grab(this.k); if (pic.i >= L.a && pic.i <= L.b) this.draw(pic.img); pic.close();
    }
    this.onSeen = null;
    try { await this.main.play(); } catch (e) { if (run === this.run) { this.playing = false; this.emit("state", false); this.emit("blocked", e); } return; }
    let started = false, at = -1, since = performance.now();
    const tick = (now) => {
      if (run !== this.run) return;
      const v = this.main, pic = this.grab(this.k);
      if (pic.i >= 0 && pic.i !== at) { at = pic.i; since = now; }
      if (at < 0) { pic.close(); requestAnimationFrame(tick); return; }
      if (L) {
        if (pic.i >= L.a && pic.i <= L.b && !v.ended) this.draw(pic.img);
        // ms until the last frame of the loop has had its full time on screen
        const left = (f.stop(L.b) - f.start(at)) / this.rate * 1000 - (now - since);
        const over = at > L.b || v.ended || (L.b >= f.length - 1 && left <= 4);
        if (!started && left <= this.lead(L) + 8 && this.isParked(1 - this.k, L.a)) { started = true; this.startSpare(); }
        if (over) {
          if (started) {
            started = false; this.handOver();
            const first = this.grab(this.k); at = first.i < 0 ? L.a : first.i; since = now;
            if (first.i >= L.a && first.i <= L.b) this.draw(first.img);
            first.close();
          } else if (!v.paused) v.pause();                   // the other player isn't ready: rest on the last frame
        }
      } else if (v.ended) {
        pic.close();
        this.playing = false; this.run++;
        this.pos = f.length - 1; this.parked[this.k] = -1;
        this.emit("frame", this.pos); this.emit("state", false);
        return;
      }
      pic.close();
      const p = this.inLoop(at);
      if (p !== this.pos) { this.pos = p; this.emit("frame", p); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  /** The picture a player is showing and which frame it is (-1: none just now). */
  grab(w) {
    const v = this.v[w];
    if (window.VideoFrame && this.exact !== false) {
      try {
        const vf = new VideoFrame(v);
        return { img: vf, i: this.frames.at(vf.timestamp / 1e6 - this.offset + 0.0005), close: () => vf.close() };
      } catch (e) {
        if (v.readyState < 2) return { img: v, i: -1, close() {} };      // no picture at this instant
        this.exact = false;
      }
    }
    return { img: v, i: this.frames.at(v.currentTime - this.offset), close() {} };
  }
  fitCanvas() {
    const v = this.main, s = Math.min(1, this.maxEdge / Math.max(v.videoWidth, v.videoHeight));
    const w = Math.round(v.videoWidth * s), h = Math.round(v.videoHeight * s);
    if (this.cv.width !== w || this.cv.height !== h) { this.cv.width = w; this.cv.height = h; }
  }
  draw(img) {
    this.cv.getContext("2d").drawImage(img, 0, 0, this.cv.width, this.cv.height);
    if (this.cv.style.display === "none") this.cv.style.display = "";
  }
  /** How early to start the waiting player, in ms. Too late and the first frame stays up too long; too early
      and it's cut short. Videos with sound take longer to get going, and it varies (70 to 140 ms). */
  lead(L) {
    if (this.leads.has(this.rate)) return this.leads.get(this.rate);
    const sound = this.frames.info && this.frames.info.hasAudio;
    return Math.min(sound ? 60 : 20, this.frames.span(L.a, L.a) / this.rate * 1000 * 0.8);
  }
  /** Call right before the waiting player w starts from time `from` in the video. (The very first start of
      all is much slower, so it isn't measured.) The frame right after the start can show up early and then
      linger, so the one after that is what counts. */
  timeStart(w, from) {
    const t0 = performance.now(), run = this.run, rate = this.rate, lead = this.lead(this.loop), first = this.frames.at(from), want = Math.min(first + 2, this.loop.b);
    if (want <= first) return;
    this.onSeen = (who) => {
      if (run !== this.run) { this.onSeen = null; return; }
      const i = who === w ? this.seenFrame(w) : -1;
      if (i < want) return;
      this.onSeen = null;
      const took = this.seen[w].at - t0 - (this.frames.start(i) - from) / rate * 1000;
      // go half way each time: starting earlier also makes it start faster, so a full correction would swing to and fro
      if (i <= want + 2) this.leads.set(rate, Math.min(110, Math.max(0, lead + (took - lead) * 0.5)));
    };
  }
  startSpare() {
    const w = 1 - this.k;
    this.timeStart(w, this.v[w].currentTime - this.offset);
    this.v[w].play().catch(() => {});
  }
  handOver() {
    const old = this.k;
    this.parked[1 - old] = -1;
    this.swap();
    this.v[old].pause();
    this.park(old, this.loop.a, true);
    this.emit("again");
  }

  /** Frame by frame: hold each frame for a set time. */
  async playHeld(run) {
    for (;;) {
      const n = this.neighbour(this.pos, 1);
      if (n !== this.pos) this.park(1 - this.k, n);
      await wait(this.hold);
      if (run !== this.run) return;
      if (n === this.pos && !this.loop) { this.playing = false; this.run++; this.emit("state", false); return; }
      await this.show(n);
      if (run !== this.run) return;
      this.emit("frame", this.pos);
      if (this.loop && n === this.loop.a) this.emit("again");
    }
  }

  /* ------------------------------------------------ very short loops (canvas) */
  hideShort() { if (this.cv.style.display !== "none") this.cv.style.display = "none"; }
  dropShort() {
    if (this.short) for (const b of this.short.pics) if (b && b.close) b.close();
    this.short = null; this.hideShort();
  }
  async grabShort(run) {
    const { a, b } = this.loop, v = this.spare, w = v.videoWidth, h = v.videoHeight;
    const s = Math.min(1, this.maxEdge / Math.max(w, h)), pics = [];
    for (let i = a; i <= b; i++) {
      let ok = false; for (let tries = 0; !ok && tries < 3 && run === this.run; tries++) ok = await this.park(1 - this.k, i);
      if (run !== this.run) { for (const p of pics) p.close(); return false; }
      pics.push(await createImageBitmap(v, { resizeWidth: Math.round(w * s), resizeHeight: Math.round(h * s) }));
    }
    if (run !== this.run) { for (const p of pics) p.close(); return false; }
    this.short = { a, b, pics };
    this.cv.width = pics[0].width; this.cv.height = pics[0].height;
    return true;
  }
  async playShort(run) {
    if (!this.short) { this.emit("preparing", true); const ok = await this.grabShort(run); this.emit("preparing", false); if (!ok) return; }
    const { a, b, pics } = this.short, f = this.frames, len = f.span(a, b), ctx = this.cv.getContext("2d");
    const from = f.start(this.pos) - f.start(a), t0 = performance.now();
    let shown = -1, turns = 0;
    const draw = (now) => {
      if (run !== this.run) return;
      const t = from + (Math.max(0, now - t0) / 1000) * this.rate, turn = Math.floor(t / len);
      const i = Math.min(b, Math.max(a, f.at(f.start(a) + (t - turn * len))));
      if (i !== shown) {
        ctx.drawImage(pics[i - a], 0, 0);
        if (shown < 0) this.cv.style.display = "";
        shown = i; this.pos = i; this.emit("frame", i);
      }
      if (turn !== turns) { turns = turn; this.emit("again"); }
      requestAnimationFrame(draw);
    };
    draw(t0);
  }
}
