import { Player } from "./player.js";
import { VlcPlayer } from "./vlc.js";

const svg = name => '<svg aria-hidden="true"><use href="#i-' + name + '"/></svg>';

// Standalone library files only need one looping video element.
function libraryPlayer(screen, clip, sync, problem) {
  const v = document.createElement("video");
  v.playsInline = v.loop = v.muted = true;
  v.defaultPlaybackRate = clip.rate || 1;
  v.onplay = v.onpause = sync;
  v.onerror = () => problem("Clip unavailable");
  v.src = clip.url;
  screen.append(v);
  return {
    get playing() { return !v.paused; },
    setSound(volume, mute) { v.muted = mute; },
    setSpeed(rate) { v.playbackRate = rate; },
    play: () => v.play(),
    pause: () => v.pause(),
    restart() { v.currentTime = 0; return v.play(); },
    unload() {
      v.onplay = v.onpause = v.onerror = null;
      v.pause();
      v.removeAttribute("src");
      v.load();
    }
  };
}

export function playGrid(container, clips, source = null) {
  if (!clips.length || clips.length > 6) throw new RangeError("Choose one to six clips");
  container.replaceChildren();
  container.dataset.count = clips.length;
  const players = [], controller = new AbortController(), { signal } = controller;
  let audible = null, ready = !source, wanted = true;

  async function listen(target) {
    const previous = audible;
    audible = target === previous ? null : target;
    for (const p of players) {
      p.sound.innerHTML = svg(p === audible ? "sound" : "mute");
      p.sound.setAttribute("aria-pressed", p === audible);
    }
    const muted = previous?.player.setSound(1, true);
    if (muted) await muted;
    if (!signal.aborted && target === audible) target.player.setSound(1, false);
  }

  for (const clip of clips) {
    const pane = document.createElement("section");
    pane.className = "clip-pane";
    pane.setAttribute("aria-label", clip.name);
    pane.innerHTML = `
      <div class="clip-screen"><div class="clip-picture"></div><span role="alert" hidden></span></div>
      <div class="clip-controls">
        <strong></strong>
        <button class="ibtn toggle"></button>
        <button class="ibtn restart" aria-label="Restart" title="Restart">${svg("undo")}</button>
        <select aria-label="Playback speed" title="Playback speed">
          <option value="0.1">0.1×</option><option value="0.25">0.25×</option><option value="0.5">0.5×</option>
          <option value="0.75">0.75×</option><option value="1" selected>1×</option>
          <option value="1.5">1.5×</option><option value="2">2×</option>
        </select>
        <button class="ibtn tog sound" aria-pressed="false" aria-label="Sound" title="Sound on / off">${svg("mute")}</button>
      </div>`;
    const el = s => pane.querySelector(s);
    const screen = el(".clip-picture"), toggle = el(".toggle"), speed = el("select"), sound = el(".sound");
    const label = el("strong"), error = el("[role=alert]");
    label.textContent = label.title = clip.name;
    if (clip.mirror) screen.style.transform = "scaleX(-1)";
    if (source?.parent) for (const option of [...speed.options]) {
      if (+option.value > 1) option.remove();
    }
    if (clip.hold) speed.add(new Option(clip.hold + " ms/frame", "hold"));
    speed.value = clip.hold ? "hold" : String(clip.rate || 1);

    function sync() {
      const action = player.playing ? "Pause" : "Play";
      toggle.title = action;
      toggle.setAttribute("aria-label", action);
      toggle.innerHTML = svg(action.toLowerCase());
    }
    function problem(message) {
      if (signal.aborted) return;
      error.textContent = message;
      error.hidden = false;
      sync();
    }
    const player = !source ? libraryPlayer(screen, clip, sync, problem)
      : source.parent ? new VlcPlayer(screen, source.api, source.token)
      : new Player(screen, 768);
    const item = { player, sound, clip, pane, screen, error, problem };
    players.push(item);
    function setSpeed() {
      const held = speed.value === "hold";
      player.setSpeed(held ? 1 : Number(speed.value), held ? clip.hold : 0);
    }
    item.setSpeed = setSpeed;
    item.play = async (restart = false) => {
      if (!ready || signal.aborted) return;
      error.hidden = true;
      try {
        if (restart && !source) return await player.restart();
        if (restart) {
          player.pause();
          await player.goto(clip.a);
          if (signal.aborted) return;
        }
        await player.play();
      } catch (e) {
        if (e.name !== "AbortError") problem("Could not play this clip");
      }
    };
    toggle.onclick = () => player.playing ? player.pause() : item.play();
    screen.onclick = toggle.onclick;
    el(".restart").onclick = () => item.play(true);
    speed.onchange = setSpeed;
    sound.onclick = () => listen(item);
    container.append(pane);
    sync();
    if (source) {
      player.addEventListener("state", sync);
      player.addEventListener("blocked", () => problem("Press Play to resume"));
      player.addEventListener("failure", e => problem(e.detail));
      screen.style.visibility = "hidden";
      error.textContent = "Opening loop…";
      error.hidden = false;
      for (const c of pane.querySelectorAll("button,select")) c.disabled = true;
    } else item.play();
  }

  function dispose() {
    controller.abort();
    for (const p of players) p.player.unload();
  }

  async function openLoops() {
    try {
      await Promise.all(players.map(async p => {
        const { player, clip } = p;
        player.setSound(1, true);
        // Let a pending VLC open return its session ID so closing early can release it.
        if (source.parent) await player.load({ parent: source.parent, frames: source.frames });
        else await player.load(source.url, source.frames);
        if (signal.aborted) { player.unload(); return; }
        player.setLoop(clip);
        p.setSpeed();
        await player.goto(clip.a);
      }));
      if (signal.aborted) return;
      if (source.parent) {
        const group = players.map(p => p.player);
        const ids = group.map(p => p.id).join(",");
        group[0].read(ids, signal, () => {}, group).catch(() => {
          if (!signal.aborted) {
            players.forEach(p => p.problem("VLC disconnected. Reopen the loops."));
            dispose();
          }
        });
      }
      ready = true;
      for (const p of players) {
        p.error.hidden = true;
        p.screen.style.visibility = "";
        if (source.parent) p.player.cv.hidden = false;
        for (const c of p.pane.querySelectorAll("button,select")) c.disabled = false;
        if (wanted) p.play();
      }
    } catch (e) {
      if (!signal.aborted) {
        players.forEach(p => p.problem("Could not open loops. " + e.message));
        dispose();
      }
    }
  }
  if (source) openLoops();
  return {
    play() { wanted = true; players.forEach(p => p.play()); },
    pause() { wanted = false; players.forEach(p => p.player.pause()); },
    restart() { wanted = true; players.forEach(p => p.play(true)); },
    close() {
      dispose();
      container.replaceChildren();
      players.length = 0;
    }
  };
}
