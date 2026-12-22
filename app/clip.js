/* Loop Bench — writing video files: saving a loop as its own video, and joining the separate
   picture and sound that YouTube sends. */
import {
  AudioBufferSink, AudioBufferSource, BufferTarget, CanvasSource, EncodedAudioPacketSource, EncodedPacketSink,
  EncodedVideoPacketSource, Mp4OutputFormat, Output, QUALITY_HIGH, StreamTarget, VideoSampleSink, canEncodeAudio, canEncodeVideo,
} from "./vendor/mediabunny.min.mjs";
import { openInput } from "./frames.js";

const stopIf = (signal) => { if (signal && signal.aborted) throw new DOMException("cancelled", "AbortError"); };
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const LONGEST = 0.1;     // slow clips repeat a frame at least this often; some players dislike very long frames

/** Can this device save clips at all, and with sound? */
export async function abilities() {
  if (!("VideoEncoder" in window) || !("VideoDecoder" in window)) return { clips: false, sound: false };
  const [clips, sound] = await Promise.all([canEncodeVideo("avc", { width: 1280, height: 720 }).catch(() => false), canEncodeAudio("aac").catch(() => false)]);
  return { clips, sound };
}

/** Frames a..b of a video as an MP4. rate: 1 = normal speed. hold: ms per frame instead of a rate. */
export async function saveClip({ src, frames, a, b, rate = 1, hold = 0, repeats = 1, mirror = false, sound = true, title = "" }, onProgress = () => {}, signal) {
  const input = openInput(src);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!(await track.canDecode())) throw new Error("This browser can play the video but can't take it apart to save a clip.");
    const w0 = await track.getDisplayWidth(), h0 = await track.getDisplayHeight(), s = Math.min(1, 1920 / Math.max(w0, h0));
    const cv = new OffscreenCanvas(even(w0 * s), even(h0 * s)), ctx = cv.getContext("2d");
    if (mirror) { ctx.translate(cv.width, 0); ctx.scale(-1, 1); }
    // 1: the loop once, encoded
    const once = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
    const vs = new CanvasSource(cv, { codec: "avc", quality: QUALITY_HIGH, keyFrameInterval: 1 });
    once.addVideoTrack(vs);
    await once.start();
    let t = 0, next = a;
    for await (const sample of new VideoSampleSink(track).samples(frames.start(a), frames.stop(b) - 1e-4)) {
      const i = frames.at(sample.timestamp + 0.0005);
      if (i < next || i > b) { sample.close(); continue; }
      sample.draw(ctx, 0, 0, cv.width, cv.height);
      sample.close();
      next = i + 1;
      const d = hold ? hold / 1000 : frames.span(i, i) / rate, n = Math.max(1, Math.ceil(d / LONGEST - 1e-6));
      for (let k = 0; k < n; k++) await vs.add(t + (d * k) / n, d / n);
      t += d;
      onProgress(((i - a + 1) / (b - a + 1)) * 0.9);
      if (signal && signal.aborted) { await once.cancel(); stopIf(signal); }
    }
    if (next !== b + 1) throw new Error("Some frames of this loop couldn't be read.");
    vs.close();
    await once.finalize();
    const len = t;

    // 2: that picture as often as asked, with the sound (at normal speed only)
    let pcm = null;
    const at = sound && rate === 1 && !hold ? await input.getPrimaryAudioTrack() : null;
    if (at && (await at.canDecode()) && (await canEncodeAudio("aac").catch(() => false))) pcm = await soundOf(at, frames.start(a), len);
    if (repeats === 1 && !pcm && !title) { onProgress(1); return new Blob([once.target.buffer], { type: "video/mp4" }); }
    const part = openInput(new Blob([once.target.buffer]));
    const out = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
    try {
      const pt = await part.getPrimaryVideoTrack(), sink = new EncodedPacketSink(pt), packets = [];
      for await (const p of sink.packets()) packets.push(p);
      const vo = new EncodedVideoPacketSource("avc"); out.addVideoTrack(vo);
      let ao = null;
      if (pcm) { ao = new AudioBufferSource({ codec: "aac", bitrate: 160e3 }); out.addAudioTrack(ao); }
      if (title) out.setMetadataTags({ title });
      await out.start();
      const meta = { decoderConfig: await pt.getDecoderConfig() };
      for (let r = 0; r < repeats; r++) {
        stopIf(signal);
        await Promise.all([
          (async () => { for (const p of packets) await vo.add(p.clone({ timestamp: p.timestamp + r * len }), meta); })(),
          ao ? ao.add(pcm) : null,
        ]);
        onProgress(0.9 + (0.1 * (r + 1)) / repeats);
      }
      vo.close(); if (ao) ao.close();
      await out.finalize();
      return new Blob([out.target.buffer], { type: "video/mp4" });
    } finally { part.dispose(); }
  } finally { input.dispose(); }
}

/** The sound under the loop as one buffer exactly as long as the picture. */
async function soundOf(track, from, len) {
  const sr = await track.getSampleRate(), ch = Math.min(2, await track.getNumberOfChannels()), n = Math.max(1, Math.round(len * sr));
  const out = new AudioBuffer({ length: n, sampleRate: sr, numberOfChannels: ch });
  for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers(from, from + len)) {
    const at = Math.round((timestamp - from) * sr);
    for (let c = 0; c < ch; c++) {
      const s = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1)), cut = at < 0 ? s.subarray(-at) : s;
      const pos = Math.max(0, at);
      if (pos < n && cut.length) out.getChannelData(c).set(cut.subarray(0, n - pos), pos);
    }
  }
  const fade = Math.min(n >> 1, Math.round(sr * 0.004));      // no click where the loop starts again
  for (let c = 0; c < ch; c++) { const d = out.getChannelData(c); for (let i = 0; i < fade; i++) { d[i] *= i / fade; d[n - 1 - i] *= i / fade; } }
  return out;
}

/** Put separate picture and sound files together without re-encoding. write(position, bytes) stores the result. */
export async function join({ picture, sound }, write, onProgress = () => {}, signal) {
  const vi = openInput(picture), ai = sound && sound !== picture ? openInput(sound) : vi;
  try {
    const vt = await vi.getPrimaryVideoTrack(), at = await ai.getPrimaryAudioTrack();
    if (!vt) throw new Error("no picture was found in the download");
    const out = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(new WritableStream({ write: (c) => write(c.position, c.data) }), { chunked: true, chunkSize: 8 << 20 }),
    });
    const vo = new EncodedVideoPacketSource(await vt.getCodec());
    out.addVideoTrack(vo, { rotation: await vt.getRotation() });
    const ao = at ? new EncodedAudioPacketSource(await at.getCodec()) : null;
    if (ao) out.addAudioTrack(ao);
    await out.start();
    const total = (await vt.getDurationFromMetadata()) || (await vt.computeDuration()) || 1;
    const vm = { decoderConfig: await vt.getDecoderConfig() }, am = at ? { decoderConfig: await at.getDecoderConfig() } : null;
    const vp = new EncodedPacketSink(vt).packets(), ap = at ? new EncodedPacketSink(at).packets() : null;
    let v = (await vp.next()).value, u = ap ? (await ap.next()).value : null, n = 0;
    while (v || u) {                                    // in time order, so the file can be played while it loads
      if (v && (!u || v.timestamp <= u.timestamp)) { await vo.add(v, vm); if (++n % 60 === 0) { onProgress(Math.min(1, v.timestamp / total)); stopIf(signal); } v = (await vp.next()).value; }
      else { if (u.timestamp >= 0) await ao.add(u, am); u = (await ap.next()).value; }
    }
    vo.close(); if (ao) ao.close();
    await out.finalize();
  } finally { vi.dispose(); if (ai !== vi) ai.dispose(); }
}
