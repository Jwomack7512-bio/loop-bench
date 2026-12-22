/* Loop Bench — the timeline. Top strip: the whole video. Bottom strip: a close-up with every
   frame marked, for placing the ends of a loop exactly. */
const TOP = 24, GAP = 6, PAD = 10, GRIP = 13;

export class Timeline {
  /** on: { seek(frame, done), edge(which, frame, done), make(a, b, done), start(), hover(frame|null) } */
  constructor(canvas, on) {
    this.cv = canvas; this.on = on;
    this.f = null; this.loops = []; this.cur = null; this.pos = 0; this.mark = null;
    this.view = { t0: 0, t1: 1 }; this.drag = null; this.dirty = true; this.hot = null;
    new ResizeObserver(() => this.redraw()).observe(canvas);
    canvas.addEventListener("pointerdown", (e) => this.down(e));
    canvas.addEventListener("pointermove", (e) => this.move(e));
    for (const t of ["pointerup", "pointercancel"]) canvas.addEventListener(t, (e) => this.up(e));
    canvas.addEventListener("pointerleave", () => { if (!this.drag) { this.hot = null; this.on.hover(null); this.redraw(); } });
  }
  set({ frames, loops, cur, mark }) {
    const fresh = frames !== this.f || (cur && cur.id) !== (this.cur && this.cur.id);
    this.f = frames; this.loops = loops; this.cur = cur; this.mark = mark;
    if (fresh || !this.drag) this.frame(true);
    this.redraw();
  }
  setPos(i) {
    if (i === this.pos) return;
    this.pos = i;
    if (this.f && !this.drag) this.frame(false);
    this.redraw();
  }
  /** Choose what the close-up shows: the loop with some room around it, or the seconds around the playhead. */
  frame(force) {
    const f = this.f; if (!f) return;
    const end = f.end, one = f.typical();
    if (this.cur) {
      const a = f.start(this.cur.a), b = f.stop(this.cur.b), room = Math.max((b - a) * 0.3, one * 5);
      this.view = { t0: a - room, t1: b + room };
    } else {
      const span = Math.min(end, Math.max(4, one * 24)), t = f.start(this.pos), v = this.view;
      if (force || t < v.t0 || t > v.t1 - one || Math.abs(v.t1 - v.t0 - span) > 0.01) {
        const t0 = Math.max(0, Math.min(end - span, force ? t - span / 2 : t - span * 0.08));
        this.view = { t0, t1: t0 + span };
      }
    }
  }
  redraw() { if (!this.queued) { this.queued = true; requestAnimationFrame(() => { this.queued = false; this.draw(); }); } }

  /* ------------------------------------------------------------ geometry */
  get W() { return this.cv.clientWidth; }
  get H() { return this.cv.clientHeight; }
  x(t, top) { const w = this.W - PAD * 2; return PAD + (top ? t / this.f.end : (t - this.view.t0) / (this.view.t1 - this.view.t0)) * w; }
  t(x, top) { const r = (x - PAD) / (this.W - PAD * 2); return top ? r * this.f.end : this.view.t0 + r * (this.view.t1 - this.view.t0); }
  at(e) { const r = this.cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, touch: e.pointerType !== "mouse" }; }
  grip(p, top) {
    if (!this.cur) return null;
    const reach = p.touch ? 26 : 12, a = this.x(this.f.start(this.cur.a), top), b = this.x(this.f.stop(this.cur.b), top);
    // the grips sit just outside the loop, so a one-frame loop still has two separate ones
    const da = Math.abs(p.x - (a - (top ? 0 : GRIP / 2))), dbb = Math.abs(p.x - (b + (top ? 0 : GRIP / 2)));
    if (Math.min(da, dbb) > reach) return null;
    return da < dbb || (da === dbb && p.x < a) ? "a" : "b";
  }
  /** The frame boundary nearest to time t (0 = start of the first frame, n = end of the last). */
  boundary(t) { const i = this.f.at(t); return t - this.f.start(i) > this.f.stop(i) - t ? i + 1 : i; }

  /* ------------------------------------------------------------- pointer */
  down(e) {
    if (!this.f || (e.button && e.button !== 0)) return;
    const p = this.at(e), top = p.y < TOP + GAP / 2, g = this.grip(p, top);
    this.cv.setPointerCapture(e.pointerId);
    this.drag = { kind: g ? "edge" : e.shiftKey ? "make" : "seek", g, top, from: this.boundary(this.t(p.x, top)), p };
    this.on.start();
    this.move(e);
  }
  move(e) {
    if (!this.f) return;
    const p = this.at(e), d = this.drag;
    if (!d) {
      const top = p.y < TOP + GAP / 2, g = this.grip(p, top), t = this.t(p.x, top);
      this.cv.style.cursor = g ? "ew-resize" : "pointer";
      if (g !== this.hot) { this.hot = g; this.redraw(); }
      this.on.hover(t >= 0 && t <= this.f.end ? this.f.at(t) : null);
      return;
    }
    d.p = p; this.apply(false); this.edgePan();
  }
  up(e) { if (this.drag) { this.drag.p = this.at(e); this.apply(true); this.drag = null; this.frame(false); this.redraw(); } }
  apply(done) {
    const d = this.drag, f = this.f, t = this.t(d.p.x, d.top);
    if (d.kind === "seek") this.on.seek(f.at(Math.max(0, t)), done);
    else if (d.kind === "edge") {
      const n = this.boundary(t);
      this.on.edge(d.g, d.g === "a" ? Math.min(f.clamp(n), this.cur.b) : Math.max(f.clamp(n - 1), this.cur.a), done);
    } else {
      const n = this.boundary(t), a = Math.min(n, d.from), b = Math.max(n, d.from) - 1;
      if (b >= a) this.on.make(f.clamp(a), f.clamp(b), done);
    }
  }
  /** Dragging against the side of the close-up moves it along. */
  edgePan() {
    if (this.panning) return;
    const tick = () => {
      this.panning = false;
      const d = this.drag; if (!d || d.top) return;
      const v = this.view, w = v.t1 - v.t0, over = d.p.x < 6 ? d.p.x - 6 : d.p.x > this.W - 6 ? d.p.x - this.W + 6 : 0;
      if (!over) return;
      const by = Math.sign(over) * Math.min(1, Math.abs(over) / 60 + 0.15) * w * 0.02, one = this.f.typical() * 5;
      if ((by < 0 && v.t0 < -one) || (by > 0 && v.t1 > this.f.end + one)) return;
      v.t0 += by; v.t1 += by; this.apply(false); this.redraw();
      this.panning = true; requestAnimationFrame(tick);
    };
    this.panning = true; requestAnimationFrame(tick);
  }

  /* ------------------------------------------------------------- drawing */
  draw() {
    const cv = this.cv, W = this.W, H = this.H, k = window.devicePixelRatio || 1;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * k) || cv.height !== Math.round(H * k)) { cv.width = Math.round(W * k); cv.height = Math.round(H * k); }
    const c = cv.getContext("2d"), css = getComputedStyle(cv), col = (n) => css.getPropertyValue("--" + n).trim();
    c.setTransform(k, 0, 0, k, 0, 0); c.clearRect(0, 0, W, H);
    const f = this.f; if (!f) return;
    const box = (x0, y, x1, h, fill, r = 4) => { c.fillStyle = fill; c.beginPath(); c.roundRect(x0, y, Math.max(1, x1 - x0), h, r); c.fill(); };
    const y2 = TOP + GAP, h2 = H - y2 - 15;

    // whole video
    box(PAD, 5, W - PAD, TOP - 10, col("track"));
    for (const l of this.loops) box(this.x(f.start(l.a), 1), 5, Math.max(this.x(f.start(l.a), 1) + 3, this.x(f.stop(l.b), 1)), TOP - 10, l === this.cur ? col("sel") : col("sel-dim"), 2);
    if (this.mark != null) box(this.x(f.start(this.mark), 1) - 1, 2, this.x(f.start(this.mark), 1) + 1, TOP - 4, col("sel"), 0);
    const vx0 = Math.max(PAD, this.x(Math.max(0, this.view.t0), 1)), vx1 = Math.min(W - PAD, this.x(Math.min(f.end, this.view.t1), 1));
    c.strokeStyle = col("muted"); c.lineWidth = 1; c.strokeRect(Math.round(vx0) - 0.5, 2.5, Math.max(4, Math.round(vx1 - vx0) + 1), TOP - 5);

    // close-up
    c.save(); c.beginPath(); c.rect(0, y2, W, H - y2); c.clip();
    const xa = this.x(0), xb = this.x(f.end);
    box(Math.max(-9, xa), y2, Math.min(W + 9, xb), h2, col("track"));
    if (this.cur) box(this.x(f.start(this.cur.a)), y2, this.x(f.stop(this.cur.b)), h2, col("sel-soft"), 0);
    else if (this.mark != null) { const m = this.x(f.start(this.mark)), n = this.x(f.stop(this.pos)); if (n > m) box(m, y2, n, h2, col("sel-soft"), 0); }
    const i0 = f.at(Math.max(0, this.view.t0)), i1 = f.at(Math.min(f.end, this.view.t1)), per = (W - PAD * 2) / Math.max(1, i1 - i0 + 1);
    // the frame on screen
    box(this.x(f.start(this.pos)), y2, Math.max(this.x(f.start(this.pos)) + 2, this.x(f.stop(this.pos))), h2, col("now-soft"), 0);
    if (per >= 4) { c.fillStyle = col("tick"); for (let i = i0; i <= i1; i++) c.fillRect(Math.round(this.x(f.start(i))), y2 + h2 * 0.62, 1, h2 * 0.38); }
    if (per >= 26) { c.fillStyle = col("muted"); c.font = "10px " + css.fontFamily; c.textAlign = "center"; for (let i = i0; i <= i1; i++) c.fillText(i + 1, (this.x(f.start(i)) + this.x(f.stop(i))) / 2, y2 + h2 * 0.5); }
    // times underneath
    const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60].find((s) => (s / (this.view.t1 - this.view.t0)) * W > 62) || 60;
    c.fillStyle = col("muted"); c.font = "10.5px " + css.fontFamily; c.textAlign = "center";
    for (let t = Math.max(0, Math.ceil(this.view.t0 / step) * step); t <= Math.min(f.end, this.view.t1); t += step) {
      const x = this.x(t); if (x < 16 || x > W - 16) continue;
      c.fillText(`${Math.floor((t + 1e-6) / 60)}:${((t + 1e-6) % 60).toFixed(step < 1 ? 1 : 0).padStart(step < 1 ? 4 : 2, "0")}`, x, H - 3);
    }
    if (this.cur) for (const g of ["a", "b"]) {
      const x = g === "a" ? this.x(f.start(this.cur.a)) - GRIP : this.x(f.stop(this.cur.b));
      box(x, y2, x + GRIP, h2, this.hot === g || (this.drag && this.drag.g === g) ? col("sel-hi") : col("sel"), g === "a" ? [5, 0, 0, 5] : [0, 5, 5, 0]);
      c.fillStyle = col("sel-ink"); for (const d of [-2.5, 1.5]) c.fillRect(x + GRIP / 2 + d, y2 + h2 / 2 - 7, 1.5, 14);
    }
    if (this.mark != null && !this.cur) { const x = this.x(f.start(this.mark)); box(x - 1, y2, x + 1, h2, col("sel"), 0); }
    c.restore();
    // playhead
    for (const top of [1, 0]) { const x = this.x(f.start(this.pos), top); if (x > PAD - 2 && x < W - PAD + 2) box(x - 1, top ? 1 : y2 - 2, x + 1, top ? TOP - 2 : h2 + 4, col("now"), 1); }
  }
}
