import { makeVideo, sleep } from "./lib.js";
// The phone version: once opened, it has to start and play a video with no internet at all.
export default async ({ check, stage }) => {
  const open = async (url) => {
    stage.innerHTML = ""; const fr = document.createElement("iframe"); fr.style.cssText = "width:390px;height:844px;border:0"; fr.src = url; stage.appendChild(fr);
    await new Promise((r) => (fr.onload = r)); for (let i = 0; i < 150 && !fr.contentWindow.LoopBench; i++) await sleep(20); return fr.contentWindow;
  };
  let w = await open("/phone/index.html?sw");
  check(!!w.LoopBench, "opens the first time");
  const reg = await Promise.race([w.navigator.serviceWorker.ready, sleep(15000)]); check(!!reg, "keeps itself on the device");
  const man = await (await fetch("/phone/manifest.webmanifest")).json(), sizes = [];
  for (const i of man.icons) { const b = await createImageBitmap(await (await fetch("/phone/" + i.src)).blob()); sizes.push(`${b.width}x${b.height}` === i.sizes); }
  check(sizes.length >= 3 && sizes.every(Boolean), "home-screen icons are there, in the sizes promised");
  await fetch("/unplug");
  check(await fetch("/phone/nothing-here.txt").then(() => false, () => true), "(the internet really is off)");
  w = await open("/phone/"); check(!!w.LoopBench, "opens from the home screen without internet");
  await w.LoopBench.openVideo({ file: await makeVideo({ fps: 30, frames: 40 }) });
  await w.LoopBench.player.goto(12); check(w.LoopBench.player.pos === 12 && w.LoopBench.S.frames.length === 40, "opens a video and steps through it without internet");
};
