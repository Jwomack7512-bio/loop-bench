import { FrameTimes } from "../app/frames.js";
import { Player } from "../app/player.js";
import { makeVideo, readFrame } from "./lib.js";
// Step through whole videos both ways: every frame exactly once, in order.
export default async ({ check, note, stage }) => {
  const cases = [["30 fps, one keyframe", { fps: 30, frames: 90 }], ["29.97 fps with sound", { fps: 30000 / 1001, frames: 60, audio: true }],
    ["60 fps", { fps: 60, frames: 90 }]];
  const p = new Player(stage);
  for (const [name, o] of cases) {
    const file = await makeVideo(o), f = await FrameTimes.read(file);
    await p.load(URL.createObjectURL(file), f);
    const fwd = [readFrame(p.visible)], back = [];
    while (p.pos < f.length - 1) { await p.step(1); fwd.push(readFrame(p.visible)); }
    while (p.pos > 0) { back.push(readFrame(p.visible)); await p.step(-1); }
    back.push(readFrame(p.visible));
    const wrongF = fwd.filter((n, i) => n !== i).length, wrongB = back.filter((n, i) => n !== f.length - 1 - i).length;
    check(fwd.length === f.length && !wrongF, `${name}: forwards, ${fwd.length} frames, ${wrongF} wrong`);
    check(back.length === f.length && !wrongB, `${name}: backwards, ${back.length} frames, ${wrongB} wrong`);
    if (wrongF || wrongB) note("wrong ones (wanted>saw): " + fwd.map((n, i) => (n !== i ? i + ">" + n : "")).concat(back.map((n, i) => (n !== f.length - 1 - i ? f.length - 1 - i + ">" + n : ""))).filter(Boolean).slice(0, 12).join(" "));
    check(p.patience > 80, `${name}: every picture could be checked`);
    // random jumps
    let bad = 0; for (let k = 0; k < 12; k++) { const i = (k * 37 + 5) % f.length; await p.goto(i); if (readFrame(p.visible) !== i) bad++; }
    check(!bad, `${name}: 12 jumps, ${bad} wrong`);
  }
};
