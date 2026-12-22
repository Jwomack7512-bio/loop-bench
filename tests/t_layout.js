import { makeVideo, sleep } from "./lib.js";
// Nothing may be cut off, hidden behind something else or squashed, at any window size.
export default async ({ check, note, stage }) => {
  const file = await makeVideo({ fps: 30, frames: 60 });
  stage.style.cssText = "background:none";
  for (const [W, H] of [[1360, 880], [1093, 545], [880, 600], [760, 520], [390, 844], [360, 640], [844, 390], [667, 375], [740, 330]]) {
    stage.innerHTML = ""; const fr = document.createElement("iframe"); fr.style.cssText = `width:${W}px;height:${H}px;border:0`; fr.src = "../app/index.html"; stage.appendChild(fr);
    await new Promise((r) => (fr.onload = r)); const w = fr.contentWindow, d = w.document; for (let i = 0; i < 100 && !w.LoopBench; i++) await sleep(20);
    d.getElementById("urlForm").hidden = H <= 460;               // shown as on the PC, where it takes the most room
    await w.LoopBench.openVideo({ file }); const b = (id) => d.getElementById(id);
    await w.LoopBench.player.goto(10); b("btnIn").click(); await w.LoopBench.player.goto(30); b("btnOut").click(); await sleep(150); w.LoopBench.player.pause(); d.querySelector("[data-hold]").click(); await sleep(150);
    const phone = W <= 700 || H <= 460, bad = [], page = d.documentElement;
    if (page.scrollWidth > W) bad.push(`page is ${page.scrollWidth} wide`);
    for (const el of d.querySelectorAll("button, select, .lcd, .timeline, .loops li, .stage")) {
      if (!el.offsetParent || el.closest("dialog, .menu, .busy, .welcome")) continue;
      if (phone) el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect(), id = el.id || el.textContent.trim() || el.className;
      if (r.left < -0.5 || r.right > W + 0.5 || (!phone && (r.bottom > H + 0.5 || r.top < 0))) bad.push(id + " is off screen");
      if (el.scrollWidth > el.clientWidth + 1 && !el.matches(".stage, .loops li")) bad.push(id + " text is cut");
      if (el.matches("button")) { const hit = d.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); if (!hit || !(el === hit || el.contains(hit))) bad.push(id + " is covered by " + (hit && (hit.id || hit.className || hit.tagName))); }
      if (phone && el.matches("button:not(.sm)") && r.height < 38) bad.push(id + ` is only ${r.height.toFixed(0)} high`);
    }
    const st = b("stage").getBoundingClientRect(); if (st.height < 120) bad.push(`picture is only ${st.height.toFixed(0)} high`);
    check(!bad.length, `${W}x${H}: picture ${st.width.toFixed(0)}x${st.height.toFixed(0)}${bad.length ? " — " + [...new Set(bad)].slice(0, 8).join("; ") : ""}`);
  }
};
