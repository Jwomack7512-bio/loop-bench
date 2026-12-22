import { FrameTimes } from "../app/frames.js";
import { Player } from "../app/player.js";
import { makeVideo, med, max, sleep } from "./lib.js";
// How long is the hiccup where a loop starts again, and how long does a step take?
export default async ({ check, note, stage }) => {
  const file = await makeVideo({ fps: 30, frames: 330, w: 1280, h: 720, key: 5, audio: true, bitrate: 5e6 }), f = await FrameTimes.read(file);
  const p = new Player(stage);
  await p.load(URL.createObjectURL(file), f);
  for (const [name, a, b, rate, turns] of [["1 s, 100%", 200, 229, 1, 8], ["1 s, 50%", 200, 229, 0.5, 6], ["2/3 s, 25%", 200, 219, 0.25, 4], ["6 frames, 100%", 200, 205, 1, 20]]) {
    p.setSpeed(rate); p.setLoop({ a, b }); await p.goto(a);
    const at = []; const mark = () => at.push(performance.now()); p.addEventListener("again", mark);
    await p.play();
    while (at.length < turns + 1) await sleep(10);
    p.pause(); await p.settled; p.removeEventListener("again", mark);
    note(`rounds off by ${at.slice(1).map((t, i) => (t - at[i] - f.span(a, b) / rate * 1000).toFixed(0))} ms, head start ${p.lead(p.loop).toFixed(0)} ms`);
    const ideal = f.span(a, b) / rate * 1000, extra = at.slice(1).map((t, i) => t - at[i] - ideal);
    // at half speed a round is now and then one frame (67 ms) and one screen refresh longer
    check(Math.abs(med(extra)) < 50 && max(extra.map(Math.abs)) < 100, `${name}: each round is ${med(extra).toFixed(0)} ms off perfect (worst ${max(extra.map(Math.abs)).toFixed(0)})`);
  }
};
