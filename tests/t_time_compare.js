import { makeVideo, readFrame, sleep } from "./lib.js";

export default async ({ check, stage }) => {
  const fixture = await makeVideo({ fps: 20, frames: 180, w: 320, h: 180, audio: true });
  stage.style.cssText = "width:1150px;height:740px;background:none";
  const frame = document.createElement("iframe");
  frame.style.cssText = "width:1150px;height:740px;border:0";
  frame.src = "../app/index.html";
  stage.append(frame);
  await new Promise(resolve => frame.onload = resolve);
  const w = frame.contentWindow, d = w.document, $ = id => d.getElementById(id);
  const picks = () => [...d.querySelectorAll(".compare-pick")];
  const panes = () => [...$("clipGrid").children];
  const app = w.LoopBench;
  const file = new w.File([await fixture.arrayBuffer()], "fixture.mp4", {type:"video/mp4"});
  const loops = Array.from({ length: 7 }, (_, i) => ({
    id: String(i + 1), name: "Practice " + i, a: i * 24, b: i * 24 + 19,
    rate: i === 0 ? .5 : 1, hold: i === 2 ? 250 : 0,
  }));
  await app.openVideo({ file, rec: { id: "example", title: "Practice", loops, cur: "1" } });
  check(app.S.frames.length === 180, "reads original frame times");
  const original = JSON.stringify(app.S.loops);
  picks()[1].click();
  check($("compareLoops").disabled && app.S.cur === "1", "checking a loop leaves the editor selection alone");
  picks()[0].click();
  check(!$("compareLoops").disabled && picks()[0].textContent === "2", "two checks enable comparison");
  $("compareLoops").click();
  const playing = async () => {
    for (let i = 0; i < 150 && !panes().every(p => p.querySelector(".toggle").title === "Pause"); i++) await sleep(60);
  };
  await playing();
  check(panes().length === 2 && panes()[0].querySelector("strong").textContent === "Practice 1", "plays in selection order");
  check(panes()[1].querySelector("select").value === "0.5", "keeps each saved speed");
  const seen = [[], []];
  const wrapped = numbers => numbers.some((n,i) => i && n >= 0 && n < numbers[i-1]);
  const deadline = performance.now() + 11000;
  while (!seen.every(wrapped) && performance.now() < deadline) {
    await sleep(42);
    panes().forEach((pane, j) => {
      const canvas = pane.querySelector("canvas");
      if (canvas.style.display !== "none") seen[j].push(readFrame(canvas));
    });
  }
  for (let j = 0; j < 2; j++) {
    const l = loops[1-j], numbers = seen[j].filter(n => n >= 0);
    check(numbers.length > 5 && numbers.every(n => n >= l.a && n <= l.b), "only selected frames in pane " + j);
    check(wrapped(numbers), "wraps its own range in pane " + j);
  }
  const sounds = panes().map(p => p.querySelector(".sound"));
  sounds[0].click();
  sounds[1].click();
  check(panes().every((p, i) => [...p.querySelectorAll("video")].every(v => v.muted === (i === 0))), "audio follows only the last speaker selected");
  sounds[1].click();
  $("pauseGrid").click();
  await sleep(200);
  check(panes().every(p => p.querySelector(".toggle").title === "Play"), "pause both loops");
  $("restartGrid").click();
  await playing();
  panes()[0].querySelector(".toggle").click();
  check(panes()[1].querySelector(".toggle").title === "Pause", "independent pause");
  $("changeClips").click();
  check(!$("clipsDialog").open && !panes().length && picks()[0].textContent === "2", "returns to selection and releases players");
  for (const button of picks().slice(2,6)) button.click();
  check(picks()[6].disabled && $("compareCount").textContent === "6 of 6", "six-loop limit");
  $("compareLoops").click();
  await playing();
  check(panes().length === 6 && panes().every(p => p.querySelector(".toggle").title === "Pause"), "all six play");
  check(panes()[2].querySelector("select").value === "hold", "retains frame hold");
  $("closeGrid").click(); await sleep(100);
  check(JSON.stringify(app.S.loops) === original, "comparison preserves all loops");
  $("clearCompare").click();
  check($("compareLoops").disabled && picks().every(p => !p.disabled), "clear selection");
  picks()[0].click(); picks()[1].click();
  $("compareLoops").click(); $("closeGrid").click();
  $("compareLoops").click();
  await playing();
  check(panes().length === 2 && panes().every(p => p.querySelector(".toggle").title === "Pause"), "can reopen immediately");
  $("closeGrid").click();
  await sleep(400);
  check(!panes().length && !app.player.playing, "safe to close during load");
  d.querySelector(".loops [data-do=del]").click();
  check($("compareLoops").disabled, "deleted loops leave selection");
  await app.openVideo({ file, rec: { id: "other", title: "Other", loops } });
  check(picks().every(b => b.getAttribute("aria-checked") === "false"), "changing videos clears the selection");
};
