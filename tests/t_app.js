import { makeVideo, readFrame, sleep } from "./lib.js";
// Use the real app like a person would: buttons, keys, dragging, closing and coming back.
export default async ({ check, note, stage }) => {
  const file = await makeVideo({ fps: 30, frames: 120, audio: true });
  const boot = async () => {
    stage.innerHTML = ""; stage.style.cssText = "width:1200px;height:760px;background:none";
    const fr = document.createElement("iframe"); fr.style.cssText = "width:100%;height:100%;border:0"; fr.src = "../app/index.html"; stage.appendChild(fr);
    await new Promise((r) => (fr.onload = r)); for (let i = 0; i < 100 && !fr.contentWindow.LoopBench; i++) await sleep(20);
    return fr.contentWindow;
  };
  let w = await boot(), $ = (id) => w.document.getElementById(id), L = () => w.LoopBench;
  const key = (k, o = {}) => w.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o }));
  const still = async () => { await sleep(60); await L().player.settled; await L().player.going; await sleep(60); };
  await L().openVideo({ file }); await still();
  check(L().S.frames.length === 120 && !$("app").classList.contains("empty"), "video opens");
  $("btnOut").click(); check(/First press Start here/.test($("statusMsg").textContent), "End here before Start here explains itself");
  await L().player.goto(30); $("btnIn").click(); check($("btnOut").classList.contains("wait"), "after Start here, End here lights up");
  await L().player.goto(59); $("btnOut").click(); await sleep(400);
  check(L().S.loops.length === 1 && L().S.loops[0].a === 30 && L().S.loops[0].b === 59 && L().player.playing, "End here makes the loop and starts it");
  for (let k = 0; k < 160 && !L().S.rounds; k++) await sleep(50); check(L().S.rounds >= 1 && !$("badge").hidden, `it goes round (${L().S.rounds} so far)`);
  key("ArrowRight"); await still(); const i = L().player.pos; check(!L().player.playing && readFrame(L().player.visible) === i, `an arrow key pauses and steps (frame ${i})`);
  key("ArrowLeft"); await still(); check(L().player.pos === (i === 30 ? 59 : i - 1), "and back again");
  key("4"); check(L().S.loops[0].rate === 0.25 && $("speeds").querySelector(".on").textContent === "25%", "speed is kept with the loop");
  key("f"); check(L().S.loops[0].hold === 500 && !$("holdWrap").hidden, "frame by frame shows how long to hold"); key("3");
  // drag the end of the loop on the timeline
  const tl = L().tl, cv = $("tl"), r = cv.getBoundingClientRect(), pe = (t, x, y, o = {}) => cv.dispatchEvent(new w.PointerEvent(t, { clientX: r.left + x, clientY: r.top + y, pointerId: 1, bubbles: true, pointerType: "mouse", ...o }));
  cv.setPointerCapture = () => {};
  const xe = tl.x(L().S.frames.stop(59)) + 5; pe("pointerdown", xe, 50); pe("pointermove", tl.x(L().S.frames.stop(54)), 50); await still();
  check(L().S.loops[0].b === 54 && readFrame(L().player.visible) === 54, "dragging the end shows the exact frame under it"); pe("pointerup", tl.x(L().S.frames.stop(54)), 50); await still();
  key("z", { ctrlKey: true }); await still(); check(L().S.loops[0].b === 59, "undo puts the end back"); key("y", { ctrlKey: true }); await still(); check(L().S.loops[0].b === 54, "redo");
  key("m"); check(/-1/.test($("flip").style.transform) && $("btnMirror").getAttribute("aria-pressed") === "true", "mirror");
  key("l"); await still(); check(L().S.cur === null && $("btnLeave").hidden, "leave the loop"); key("l"); await still(); check(L().S.cur === L().S.loops[0].id, "and go back to it"); L().player.pause();
  key("l"); await still();
  const x0 = tl.x(L().S.frames.start(80), 1), x1 = tl.x(L().S.frames.start(100), 1); pe("pointerdown", x0, 10, { shiftKey: true }); pe("pointermove", x1, 10, { shiftKey: true }); await still(); pe("pointerup", x1, 10, { shiftKey: true }); await still();
  check(L().S.loops.length === 2 && Math.abs(L().S.loops[1].a - 80) <= 1 && Math.abs(L().S.loops[1].b - 99) <= 1, "Shift+drag marks a second loop"); L().player.pause();
  $("loops").querySelectorAll("[data-do=name]")[1].click(); const inp = $("loops").querySelector("input"); inp.value = "left hand turn <b>"; inp.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); await sleep(50);
  check(L().S.loops[1].name === "left hand turn <b>" && $("loops").textContent.includes("left hand turn <b>"), "rename a loop");
  key("Delete"); check(L().S.loops.length === 1, "delete a loop"); $("statusAct").click(); await still(); check(L().S.loops.length === 2, "undo from the message brings it back");
  // save dialog
  $("btnSave").click(); check($("dlgSave").open && /without sound|with sound/.test($("saveNote").textContent), "save window: " + $("saveNote").textContent); $("saveTimes").value = "50"; $("saveSpeed").value = "1,2000"; $("saveSpeed").onchange(); check($("saveGo").disabled, "refuses to make an endless video"); $("saveCancel").click();
  await sleep(700);
  // come back later
  w = await boot(); await sleep(300);
  check($("recentList").children.length === 1 && /2 loops/.test($("recentList").textContent), "the start screen remembers the video");
  $("recentList").querySelector("li").click(); for (let k = 0; k < 100 && !L().S.frames; k++) await sleep(50); await sleep(500);
  check(L().S.loops.length === 2 && L().S.loops[1].name === "left hand turn <b>" && L().S.mirror, "opening it again brings back loops, names and mirror");
  check(L().S.frames && readFrame(L().player.visible, false) === L().player.pos, "and the picture");
  note("status: " + $("statusMsg").textContent);
};
