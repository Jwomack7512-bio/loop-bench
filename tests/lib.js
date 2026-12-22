/* Test videos: every frame carries its own number as a row of black and white blocks,
   so a test can look at the picture and know exactly which frame it is seeing. */
import { FrameTimes } from "../app/frames.js";
import { Player } from "../app/player.js";
import * as MB from "../app/vendor/mediabunny.min.mjs";
export { MB };
const BITS = 14;

export function drawFrame(ctx, n, w, h) {
  ctx.fillStyle = `hsl(${(n * 7) % 360} 45% 38%)`;
  ctx.fillRect(0, 0, w, h);
  const bw = w / BITS, bh = h / 6;
  for (let i = 0; i < BITS; i++) {
    const on = (n >> i) & 1;
    ctx.fillStyle = on ? "#fff" : "#000"; ctx.fillRect(i * bw, 0, bw + 1, bh);
    ctx.fillStyle = on ? "#000" : "#fff"; ctx.fillRect(i * bw, bh, bw + 1, bh);   // the opposite, as a check
  }
  ctx.fillStyle = "#fff"; ctx.font = `bold ${Math.round(h / 3)}px sans-serif`; ctx.textAlign = "center";
  ctx.fillText(String(n), w / 2, h * 0.78);
  ctx.fillRect(((n * 11) % w), h * 0.92, w / 20, h * 0.05);
}

const probe = new OffscreenCanvas(BITS * 4, 24).getContext("2d", { willReadFrequently: true });
/** The frame number visible in a video, canvas or image; -1 if it can't be read. */
export function readFrame(img, mirrored, part) {
  const W = BITS * 4, H = 24;
  probe.setTransform(mirrored ? -1 : 1, 0, 0, 1, mirrored ? W : 0, 0);
  if (part) probe.drawImage(img, ...part, 0, 0, W, H); else probe.drawImage(img, 0, 0, W, H);
  const d = probe.getImageData(0, 0, W, H).data;
  let n = 0;
  for (let i = 0; i < BITS; i++) {
    const g = (y) => d[(y * W + i * 4 + 2) * 4 + 1];
    const a = g(1), b = g(6);
    if (Math.abs(a - b) < 70) return -1;
    if (a > b) n |= 1 << i;
  }
  return n;
}

/** Make an MP4 (or WebM). times: start of each frame, or fps + frames. key: seconds between keyframes. */
export async function makeVideo({ fps = 30, frames = 90, times, w = 640, h = 360, key = 10, audio = false, start = 0, audioStart = 0, webm = false, bitrate = 2e6 } = {}) {
  times = times || Array.from({ length: frames }, (_, i) => start + i / fps);
  const cv = new OffscreenCanvas(w, h), ctx = cv.getContext("2d");
  const out = new MB.Output({ format: webm ? new MB.WebMOutputFormat() : new MB.Mp4OutputFormat({ fastStart: "in-memory" }), target: new MB.BufferTarget() });
  const vs = new MB.CanvasSource(cv, { codec: webm ? "vp9" : "avc", bitrate, keyFrameInterval: key, latencyMode: "quality" });
  out.addVideoTrack(vs);
  let as = null;
  if (audio) { as = new MB.AudioBufferSource({ codec: webm ? "opus" : "aac", bitrate: 96e3 }); out.addAudioTrack(as); }
  await out.start();
  const end = times[times.length - 1] + 1 / fps;
  if (as) {
    const sr = 48000, len = Math.round((end - audioStart) * sr), buf = new AudioBuffer({ length: len, sampleRate: sr, numberOfChannels: 1 });
    const c = buf.getChannelData(0);
    for (let i = 0; i < len; i++) c[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / sr);
    await as.add(buf); as.close();
  }
  for (let i = 0; i < times.length; i++) {
    drawFrame(ctx, i, w, h);
    await vs.add(times[i], (i + 1 < times.length ? times[i + 1] : end) - times[i]);
  }
  vs.close();
  await out.finalize();
  return new File([out.target.buffer], webm ? "test.webm" : "test.mp4", { type: webm ? "video/webm" : "video/mp4" });
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
export const max = (a) => a.reduce((m, v) => Math.max(m, v), -Infinity);

/** Capture what the browser really puts on screen while fn runs; returns the frame numbers seen in #stage. */
export async function onScreen(stage, fn) {
  // the recorder's first picture is whatever the screen showed last, so let the screen catch up first
  for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
  window.__shots = null; window.__cap = true;
  while (!window.__capOn) await sleep(10);
  await fn();
  window.__cap = false;
  while (window.__capOn || !window.__shots) await sleep(10);
  const r = stage.getBoundingClientRect(), seen = [], all = window.__shots;
  for (let i = 0; i < all.length; i += 24) {
    const imgs = await Promise.all(all.slice(i, i + 24).map(async (b64) => createImageBitmap(await (await fetch("data:image/jpeg;base64," + b64)).blob())));
    for (const img of imgs) { const k = img.width / innerWidth; const n = readFrame(img, false, [r.left * k, r.top * k, r.width * k, r.height * k]); seen.push(n); if (n < 0) (window.__odd = window.__odd || []).push({ nr: seen.length, of: all.length, img: all[seen.length - 1] }); img.close(); }
  }
  return seen;
}

/** Watch loops play: only frames from inside the loop, and all of them.
    cases: [name, first frame, last frame, speed, hold in ms, rounds to watch] */
export async function watchLoops({ check, stage }, cases) {
  const file = await makeVideo({ fps: 30, frames: 90, audio: true }), f = await FrameTimes.read(file);
  const p = new Player(stage);
  await p.load(URL.createObjectURL(file), f);
  for (const [name, a, b, rate, hold, turns] of cases) {
    p.setSpeed(rate, hold); p.setLoop({ a, b }); await p.goto(a);
    let again = 0; const count = () => again++; p.addEventListener("again", count);
    const seen = new Map(), t0 = performance.now(); let watching = true, blank = 0;
    const shots = await onScreen(stage, async () => {
      await p.play();
      // started after the player, so each look comes after the player has decided what to show
      (async () => { while (watching) { await new Promise(requestAnimationFrame); if (!watching) break; const n = readFrame(p.visible); if (n < 0) blank++; else seen.set(n, (seen.get(n) || 0) + 1); } })();
      while (again < turns && performance.now() - t0 < 16000) await sleep(10);
      watching = false; p.pause(); await p.settled;
    });
    p.removeEventListener("again", count);
    const stray = shots.map((n, i) => (n < a || n > b ? `${n} (picture ${i + 1})` : "")).filter(Boolean);
    check(shots.length >= Math.min(8, b - a) && !stray.length, `${name}: ${shots.length} screen captures, all inside the loop${stray.length ? " — saw " + stray : ""}`);
    const out = [...seen.keys()].filter((n) => n < a || n > b), missing = []; for (let n = a; n <= b; n++) if (!seen.has(n)) missing.push(n);
    check(again >= turns, `${name}: went round ${again} times`);
    check(!out.length && !blank, `${name}: nothing from outside the loop${out.length ? " — saw " + out : ""}${blank ? " — unreadable " + blank : ""}`);
    check(!missing.length, `${name}: all ${b - a + 1} frames were shown${missing.length ? " — missing " + missing : ""}`);
    const at = readFrame(p.visible); check(at === p.pos && at >= a && at <= b, `${name}: paused on the frame it says (${at})`);
  }
}
