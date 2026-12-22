import { FrameTimes, openInput } from "../app/frames.js";
import { saveClip } from "../app/clip.js";
import { MB, makeVideo, readFrame } from "./lib.js";
// Save loops as videos, then open the saved files and read every frame back.
export async function look(blob, mirrored) {
  const input = openInput(blob), v = await input.getPrimaryVideoTrack(), a = await input.getPrimaryAudioTrack(), seen = [];
  for await (const s of new MB.VideoSampleSink(v).samples()) { const c = new OffscreenCanvas(s.displayWidth, s.displayHeight); s.draw(c.getContext("2d"), 0, 0); seen.push({ n: readFrame(c, mirrored), t: s.timestamp, d: s.duration }); s.close(); }
  let loud = 0, alen = 0;
  if (a) for await (const { buffer, timestamp, duration } of new MB.AudioBufferSink(a).buffers()) { alen = timestamp + duration; const d = buffer.getChannelData(0); for (let i = 0; i < d.length; i += 50) loud = Math.max(loud, Math.abs(d[i])); }
  const len = await v.computeDuration(); input.dispose();
  return { seen, len, sound: !!a, loud, alen };
}
const runs = (seen) => seen.map((s) => s.n).filter((n, i, x) => i === 0 || n !== x[i - 1]);
export default async ({ check, note }) => {
  const file = await makeVideo({ fps: 30, frames: 75, audio: true, key: 5 }), frames = await FrameTimes.read(file);
  for (const [name, o, secs] of [["100%, 3 times", { a: 20, b: 44, rate: 1, repeats: 3 }, 2.5], ["50%, 2 times, mirrored", { a: 30, b: 39, rate: 0.5, repeats: 2, mirror: true }, 4 / 3],
    ["10%, 10 times", { a: 60, b: 62, rate: 0.1, repeats: 10 }, 10], ["held 1/2 s", { a: 10, b: 13, hold: 500, repeats: 1 }, 2], ["one frame", { a: 74, b: 74, rate: 1, repeats: 5 }, 1 / 6]]) {
    const t0 = performance.now(), blob = await saveClip({ src: file, frames, title: "x", ...o }), ms = performance.now() - t0, r = await look(blob, o.mirror);
    const want = []; for (let k = 0; k < o.repeats; k++) for (let i = o.a; i <= o.b; i++) want.push(i);
    const got = o.a === o.b ? [...new Set(r.seen.map((s) => s.n))] : runs(r.seen), exp = o.a === o.b ? [o.a] : want;
    check(got.join() === exp.join(), `${name}: ${got.length} frames in the right order`);
    if (got.join() !== exp.join()) note("got " + got.slice(0, 40).join(" "));
    check(Math.abs(r.len - secs) < 0.03, `${name}: ${r.len.toFixed(2)} s long (should be ${secs.toFixed(2)})`);
    const loudShould = o.rate === 1; check(r.sound === loudShould && (!loudShould || (r.loud > 0.1 && Math.abs(r.alen - secs) < 0.06)), `${name}: ${r.sound ? "has sound, " + r.alen.toFixed(2) + " s" : "silent"}`);
    note(`${name}: ${(blob.size / 1024).toFixed(0)} KB in ${ms.toFixed(0)} ms`);
  }
};
