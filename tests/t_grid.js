import { makeVideo, sleep } from "./lib.js";
import { playGrid } from "../app/grid.js";

export default async ({ check, stage }) => {
  const urls = await Promise.all([24, 48].map(async frames =>
    URL.createObjectURL(await makeVideo({ fps: 24, frames, audio: true }))));
  const clips = Array.from({ length: 6 }, (_, i) => ({
    url: urls[i % 2], name: "Clip <" + i + ">", rate: 1,
  }));
  try {
    for (let n = 1; n < 6; n++) {
      const view = playGrid(stage, clips.slice(0, n));
      check(stage.querySelectorAll("video").length === n, n + " panes");
      view.close();
    }
    const view = playGrid(stage, clips);
    const videos = [...stage.querySelectorAll("video")];
    for (let i = 0; i < 100 && videos.some(v => !v.currentTime); i++) await sleep(50);
    check(videos.length === 6 && videos.every(v => v.loop && !v.paused && v.currentTime && v.muted), "six muted clips play");
    const panes = [...stage.children];
    panes[0].querySelector(".toggle").click();
    const speed = panes[1].querySelector("select");
    speed.value = "0.5";
    speed.onchange();
    check(videos[0].paused && videos[1].playbackRate === .5 && videos.slice(2).every(v => v.playbackRate === 1 && !v.paused), "independent speed and pause");
    const sound = i => panes[i].querySelector(".sound").click();
    sound(1);
    check(!videos[1].muted, "enable sound");
    sound(3);
    check(videos.every((v, i) => v.muted === (i !== 3)), "switch audio exclusively");
    view.pause();
    check(videos.every(v => v.paused), "pause all");
    view.play();
    await sleep(150);
    check(videos.every(v => !v.paused), "play all");
    view.restart();
    check(videos.every(v => v.currentTime < .1) && !videos[3].muted && videos[1].playbackRate === .5, "restart preserves speed and sound");
    sound(3);
    check(videos.every(v => v.muted), "mute all");
    view.close();
    check(!stage.children.length && videos.every(v => v.paused && !v.hasAttribute("src")), "release all players");
  } finally { urls.forEach(u => URL.revokeObjectURL(u)); }
};