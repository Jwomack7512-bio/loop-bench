import { FrameTimes } from "../app/frames.js";
import { join, saveClip } from "../app/clip.js";
import { makeVideo } from "./lib.js";
import { look } from "./t_clip.js";
// Join a picture-only file and a sound file, the way YouTube videos arrive.
export default async ({ check }) => {
  for (const webm of [false, true]) {
    const name = webm ? "WebM" : "MP4", pic = await makeVideo({ fps: 25, frames: 60, webm }), snd = await makeVideo({ fps: 5, frames: 12, w: 64, h: 36, audio: true, webm });
    let store = new Uint8Array(0), writes = 0;
    await join({ picture: pic, sound: snd }, async (pos, data) => { writes++; if (pos + data.length > store.length) { const n = new Uint8Array(pos + data.length); n.set(store); store = n; } store.set(data, pos); });
    const file = new File([store], "joined.mp4", { type: "video/mp4" }), f = await FrameTimes.read(file), r = await look(file);
    check(f.length === 60 && r.seen.every((s, i) => s.n === i), `${name}: all 60 frames, in order`);
    check(r.sound && r.loud > 0.1 && Math.abs(r.alen - 2.4) < 0.1, `${name}: sound kept (${r.alen.toFixed(2)} s)`);
    const v = document.createElement("video"); v.src = URL.createObjectURL(file);
    check(await new Promise((ok) => { v.onloadeddata = () => ok(true); v.onerror = () => ok(false); }), `${name}: the joined file plays`);
  }
  // cancelling stops the work
  const file = await makeVideo({ fps: 30, frames: 60 }), frames = await FrameTimes.read(file), ctl = new AbortController();
  const e = await saveClip({ src: file, frames, a: 0, b: 59, rate: 1 }, (p) => p > 0.2 && ctl.abort(), ctl.signal).catch((x) => x);
  check(e && e.name === "AbortError", "saving can be cancelled");
};
