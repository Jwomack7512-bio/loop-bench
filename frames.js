/* Loop Bench — the exact time of every frame in a video.
   Videos rarely run at a neat 30 frames a second, and phone videos don't even keep a steady
   rate, so nothing here guesses: the times come out of the file itself. */
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input, UrlSource } from "./vendor/mediabunny.min.mjs";

export function openInput(src) {
  return new Input({ formats: ALL_FORMATS, source: typeof src === "string" ? new UrlSource(src) : new BlobSource(src) });
}

export class FrameTimes {
  constructor(times, end) {
    this.t = times;             // start of each frame in seconds, in the order they are shown
    this.end = end;             // when the last frame ends
    this.info = {};
  }

  /** Read the frame times of a File/Blob or URL. onProgress(0..1) is called now and then. */
  static async read(src, { onProgress, signal } = {}) {
    const input = openInput(src);
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track) throw new Error("There is no picture in this file, only sound.");
      const guess = (await track.getDurationFromMetadata()) || 0;
      const sink = new EncodedPacketSink(track);
      let times = [], end = 0, n = 0, last = performance.now();
      for await (const p of sink.packets(undefined, undefined, { metadataOnly: true })) {
        times.push(p.timestamp);
        if (p.timestamp + p.duration > end) end = p.timestamp + p.duration;
        if (++n % 512 === 0 && performance.now() - last > 60) {
          if (signal && signal.aborted) throw new DOMException("cancelled", "AbortError");
          if (onProgress && guess) onProgress(Math.min(1, p.timestamp / guess));
          await new Promise((r) => setTimeout(r));   // keep the window responsive
          last = performance.now();
        }
      }
      // files store frames in decoding order, which isn't always the order they are shown in
      times = Float64Array.from(times).sort();
      let k = 0;                                      // drop anything before zero and exact repeats
      const out = new Float64Array(times.length);
      for (const t of times) if (t > -1e-6 && (!k || t - out[k - 1] > 1e-6)) out[k++] = Math.max(0, t);
      if (!k) throw new Error("No frames were found in this video.");
      const f = new FrameTimes(out.slice(0, k), end);
      const audio = await input.getPrimaryAudioTrack();
      f.info = {
        codec: await track.getCodec(), width: await track.getDisplayWidth(), height: await track.getDisplayHeight(),
        hasAudio: !!audio, audioCodec: audio ? await audio.getCodec() : null,
      };
      if (f.end <= f.t[k - 1]) f.end = f.t[k - 1] + f.typical();
      return f;
    } finally {
      input.dispose();
    }
  }

  /** Stand-in for files whose times can't be read: a steady rate. */
  static steady(fps, duration) {
    const n = Math.max(1, Math.round(duration * fps));
    const f = new FrameTimes(Float64Array.from({ length: n }, (_, i) => i / fps), duration);
    f.guessed = true;
    return f;
  }

  get length() { return this.t.length; }
  get fps() { return this.length > 1 ? (this.length - 1) / (this.t[this.length - 1] - this.t[0]) : 0; }
  typical() {
    if (this.length < 2) return 1 / 30;
    const d = [];
    for (let i = 1; i < Math.min(this.length, 400); i++) d.push(this.t[i] - this.t[i - 1]);
    return d.sort((a, b) => a - b)[d.length >> 1];
  }
  clamp(i) { return i < 0 ? 0 : i >= this.length ? this.length - 1 : i; }
  start(i) { return this.t[this.clamp(i)]; }
  stop(i) { return i + 1 < this.length ? this.t[i + 1] : this.end; }
  /** A time safely inside frame i: seeking here always shows that frame. */
  mid(i) { i = this.clamp(i); return (this.start(i) + this.stop(i)) / 2; }
  /** The frame on screen at time t. */
  at(t) {
    let lo = 0, hi = this.length - 1;
    t += 1e-6;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.t[m] <= t) lo = m; else hi = m - 1; }
    return lo;
  }
  span(a, b) { return this.stop(b) - this.start(a); }
}
