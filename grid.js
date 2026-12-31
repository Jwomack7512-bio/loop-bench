// A single native decoder per standalone clip. The editor keeps its own player.
const svg = name => '<svg aria-hidden="true"><use href="#i-' + name + '"/></svg>';

export function playGrid(container, clips) {
  if (!clips.length || clips.length > 6) throw new RangeError("Choose one to six clips");
  container.replaceChildren();
  container.dataset.count = clips.length;
  const players = [];
  function listen(target) {
    // Mute first so two tracks can never overlap, even for a frame.
    for (const p of players) {
      p.video.muted = true;
      p.sound.innerHTML = svg("mute");
      p.sound.setAttribute("aria-pressed", "false");
    }
    if (target) {
      target.video.muted = false;
      target.sound.innerHTML = svg("sound");
      target.sound.setAttribute("aria-pressed", "true");
    }
  }
  for (const clip of clips) {
    const pane = document.createElement("section");
    pane.className = "clip-pane";
    pane.setAttribute("aria-label", clip.name);
    pane.innerHTML = `
      <div class="clip-screen"><video playsinline muted loop></video><span role="alert" hidden></span></div>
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
    const video = el("video"), toggle = el(".toggle"), speed = el("select"), sound = el(".sound");
    const label = el("strong"), error = el("[role=alert]");
    label.textContent = label.title = clip.name;
    const item = {video, sound};
    players.push(item);
    function sync() {
      const action = video.paused ? "Play" : "Pause";
      toggle.title = action;
      toggle.setAttribute("aria-label", action);
      toggle.innerHTML = svg(action.toLowerCase());
    }
    function problem(message) {
      error.textContent = message;
      error.hidden = false;
      sync();
    }
    item.play = () => {
      error.hidden = true;
      video.play().catch(e => {
        if (e.name !== "AbortError" && pane.isConnected)
          problem(video.error ? "Clip unavailable" : "Press Play to resume");
      });
    };
    item.restart = () => { video.currentTime = 0; item.play(); };
    toggle.onclick = () => video.paused ? item.play() : video.pause();
    video.onclick = toggle.onclick;
    video.onplay = video.onpause = sync;
    video.onerror = () => problem("Clip unavailable");
    el(".restart").onclick = item.restart;
    speed.onchange = () => { video.playbackRate = Number(speed.value); };
    sound.onclick = () => listen(video.muted ? item : null);
    if (clip.mirror) video.style.transform = "scaleX(-1)";
    if ([0.1, 0.5, 0.75, 1].includes(clip.rate)) speed.value = String(clip.rate);
    video.defaultPlaybackRate = Number(speed.value);
    video.muted = true;
    video.src = clip.url;
    container.append(pane);
    sync();
    item.play();
  }
  return {
    play() { players.forEach(p => p.play()); },
    pause() { players.forEach(p => p.video.pause()); },
    restart() { players.forEach(p => p.restart()); },
    close() {
      for (const {video} of players) {
        video.onplay = video.onpause = video.onerror = null;
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
      container.replaceChildren();
      players.length = 0;
    }
  };
}
