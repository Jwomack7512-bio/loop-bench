import { FrameTimes } from "../app/frames.js";
import { Player } from "../app/player.js";
import { makeVideo, med, max, sleep } from "./lib.js";
// How long does one step take, and how fast does holding the button go?
export default async ({ check, note, stage }) => {
  const file = await makeVideo({ fps: 30, frames: 330, w: 1280, h: 720, key: 5, audio: true, bitrate: 5e6 }), f = await FrameTimes.read(file);
  const p = new Player(stage);
  await p.load(URL.createObjectURL(file), f);
  p.setLoop(null); p.setSpeed(1);
  for (const [name, dir, from] of [["forward", 1, 120], ["back", -1, 298]]) {
    await p.goto(from); const single = [], held = [];
    for (let i = 0; i < 10; i++) { const t = performance.now(); await p.step(dir); single.push(performance.now() - t); await sleep(250); }
    for (let i = 0; i < 20; i++) { const t = performance.now(); await p.step(dir); held.push(performance.now() - t); }
    check(med(single) < 150 && max(single) < 300, `one step ${name}: ${med(single).toFixed(0)} ms (worst ${max(single).toFixed(0)})`);
    check(med(held) < 150, `holding the button ${name}: ${med(held).toFixed(0)} ms a frame (worst ${max(held).toFixed(0)})`);
  }
};
