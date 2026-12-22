import { FrameTimes } from "../app/frames.js";
import { makeVideo } from "./lib.js";
export default async ({ check, note }) => {
  // half an hour, to see how long reading the times takes
  for (const webm of [false, true]) {
    const long = await makeVideo({ fps: 5, frames: 900, w: 64, h: 36, webm, bitrate: 5e4 });
    const t0 = performance.now(); const f = await FrameTimes.read(long); const ms = performance.now() - t0;
    check(f.length === 900, `${webm ? "WebM" : "MP4"}: 900 frames found (${f.length})`);
    note(`${webm ? "WebM" : "MP4"}: 900 frames read in ${ms.toFixed(0)} ms = ${(ms / 900 * 216000 / 1000).toFixed(1)} s for a 2-hour video`);
  }
};
