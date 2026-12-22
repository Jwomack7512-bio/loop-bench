import { FrameTimes } from "../app/frames.js";
import { makeVideo } from "./lib.js";
export default async ({ check, note }) => {
  for (const fps of [30, 30000 / 1001, 60]) {
    const f = await FrameTimes.read(await makeVideo({ fps, frames: 60, w: 160, h: 90 }));
    check(f.length === 60, `${fps.toFixed(2)} fps: 60 frames found (${f.length})`);
    let worst = 0; for (let i = 0; i < f.length; i++) worst = Math.max(worst, Math.abs(f.t[i] - i / fps));
    check(worst < 0.0005, `${fps.toFixed(2)} fps: times exact to ${(worst * 1000).toFixed(3)} ms`);
    let ok = true; for (let i = 0; i < f.length; i++) if (f.at(f.start(i)) !== i || f.at(f.mid(i)) !== i || f.at(f.stop(i) - 0.0005) !== i) ok = false;
    check(ok, `${fps.toFixed(2)} fps: every time maps back to its frame`);
  }
};
