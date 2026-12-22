import { FrameTimes } from "../app/frames.js";
import { Player } from "../app/player.js";
import { makeVideo, onScreen, readFrame, sleep } from "./lib.js";
// A computer so slow that every jump in the video takes ages. Everything may be late, but the
// picture must never be wrong: nothing from outside the loop, and always the frame it says.
export default async ({ check, stage }) => {
  const file = await makeVideo({ fps: 30, frames: 90 }), f = await FrameTimes.read(file), url = URL.createObjectURL(file);
  const real = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
  let delay = 0;
  const make = async () => {
    const box = document.createElement("div"); box.style.cssText = "position:absolute;inset:0"; stage.appendChild(box);
    const p = new Player(box); await p.load(url, f);
    for (const v of p.v) Object.defineProperty(v, "currentTime", { get() { return real.get.call(v); }, set(t) { clearTimeout(v._late); v._late = setTimeout(() => real.set.call(v, t), delay); } });
    return p;
  };
  const inside = (list, a, b) => list.filter((n) => n < a || n > b);

  // the first jump takes 5 s, then playing a loop
  const p = await make(); delay = 5000; p.setSpeed(0.5); p.setLoop({ a: 40, b: 69 });
  await p.goto(40); check(readFrame(p.visible) === 40 && p.pos === 40, `a 5-second jump: shows frame ${readFrame(p.visible)}, says ${p.pos}`);
  delay = 1500; let again = 0; p.addEventListener("again", () => again++);
  let shots = await onScreen(stage, async () => { p.play(); await sleep(7000); p.pause(); await p.settled; });
  check(shots.length > 10 && !inside(shots, 40, 69).length, `slow loop: ${shots.length} screen captures, all inside it ${inside(shots, 40, 69).slice(0, 8)}`);
  check(again >= 2, `slow loop: still goes round (${again} times)`);
  check(readFrame(p.visible) === p.pos, `slow loop: paused on frame ${readFrame(p.visible)}, says ${p.pos}`);

  // steps and a very short loop, which is copied into memory first
  delay = 400; let wrong = [];
  for (const d of [1, 1, -1, -1, -1]) { await p.step(d); if (readFrame(p.visible) !== p.pos) wrong.push([p.pos, readFrame(p.visible)]); }
  check(!wrong.length, "slow steps: every one shows the frame it says " + JSON.stringify(wrong));
  p.setSpeed(1); p.setLoop({ a: 50, b: 55 });
  shots = await onScreen(stage, async () => { await p.goto(50); p.play(); await sleep(5000); p.pause(); await p.settled; });
  check(p.exact !== false && p.patience > 80, "still reading every frame's own time after all that");
  const got = new Set(shots.slice(-40)); check([50, 51, 52, 53, 54, 55].every((n) => got.has(n)) && !inside([...got], 50, 55).length, `slow short loop: shows ${[...got].sort((x, y) => x - y)}`);
};
