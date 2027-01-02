import { playGrid } from "./grid.js";

const $ = id => document.getElementById(id);

export function setupLibrary({ desktop, api, token, pollJob, pauseEditor, selection, status, fmt }) {
  const dialog = $("clipsDialog"), picker = $("clipPicker"), stage = $("clipStage");
  const list = $("clipList"), play = $("playClips"), add = $("addClip");
  const selected = new Map();
  let grid, revision = 0, busy = false;
  const asset = (id, file) => "/api/clips/" + encodeURIComponent(id) + "/" + file + "?token=" + encodeURIComponent(token);
  let comparing = false;
  $("openClips").hidden = add.hidden = !desktop;
  const change = $("changeClips");
  const changeText = change.lastChild;

  function update() {
    const n = selected.size;
    $("clipCount").textContent = n === 6 ? "6 selected · Deselect a clip to choose another" : n + " of 6 selected";
    play.disabled = !n;
    play.textContent = n < 2 ? "Play clip" : "Play together";
    for (const card of list.children) {
      const index = [...selected.keys()].indexOf(card.dataset.id);
      card.setAttribute("aria-pressed", index >= 0);
      card.querySelector("b").textContent = index < 0 ? "" : index + 1;
      card.disabled = card.dataset.missing === "true" || (n === 6 && index < 0);
    }
  }

  async function load() {
    const request = ++revision;
    const note = $("clipNote");
    note.textContent = "Loading clips…";
    play.disabled = true;
    try {
      const { clips } = await api("/api/clips");
      if (!dialog.open || request !== revision) return;
      list.replaceChildren();
      note.textContent = clips.length ? "" : "Select a loop in the editor and click Add to Library to save your first clip.";
      const valid = new Set(clips.filter(c => !c.missing).map(c => c.id));
      for (const key of selected.keys()) if (!valid.has(key)) selected.delete(key);
      for (const clip of clips) {
        const card = document.createElement("button");
        card.className = "clip-card";
        card.dataset.id = clip.id;
        card.dataset.missing = clip.missing;
        card.innerHTML = '<img alt="" loading="lazy"><b aria-hidden="true"></b><strong></strong><small></small>';
        const img = card.querySelector("img");
        img.src = asset(clip.id, "poster.jpg");
        if (clip.mirror) img.style.transform = "scaleX(-1)";
        card.querySelector("strong").textContent = card.title = clip.name;
        card.querySelector("small").textContent = clip.missing ? "File missing" : fmt(clip.duration, 1);
        card.onclick = () => {
          if (selected.has(clip.id)) selected.delete(clip.id);
          else if (selected.size < 6) selected.set(clip.id, { ...clip, url: asset(clip.id, "clip.mp4") });
          update();
        };
        list.append(card);
      }
      update();
    } catch (err) { if (request === revision) note.textContent = err.message; }
  }

  function open() {
    if (dialog.open) return;
    pauseEditor();
    selected.clear();
    list.replaceChildren();
    update();
    dialog.showModal();
    load();
  }
  function show(clips, source) {
    comparing = !!source;
    changeText.textContent = comparing ? "Change loops" : "Change clips";
    dialog.setAttribute("aria-label", comparing ? "Side-by-side loops" : "Clip Library");
    picker.hidden = true;
    stage.hidden = false;
    dialog.classList.add("playing");
    grid = playGrid($("clipGrid"), clips, source);
    $("pauseGrid").focus();
  }
  function back() {
    grid?.close();
    grid = null;
    comparing = false;
    dialog.setAttribute("aria-label", "Clip Library");
    stage.hidden = true;
    picker.hidden = false;
    dialog.classList.remove("playing");
  }
  $("openClips").onclick = open;
  function close() {
    revision++;
    back();
    dialog.close();
  }
  $("closeClips").onclick = $("closeGrid").onclick = close;
  dialog.onclose = () => { if (!dialog.open && grid) back(); };
  dialog.oncancel = e => { if (grid && !comparing) { e.preventDefault(); back(); play.focus(); } };
  change.onclick = () => { if (comparing) return close(); back(); play.focus(); };
  $("clearClips").onclick = () => { selected.clear(); update(); };
  play.onclick = () => {
    if (!selected.size) return;
    show([...selected.values()]);
  };
  $("playGrid").onclick = () => grid.play();
  $("pauseGrid").onclick = () => grid.pause();
  $("restartGrid").onclick = () => grid.restart();
  window.addEventListener("pagehide", () => { if (dialog.open) close(); });

  add.onclick = async () => {
    if (busy) return;
    const clip = selection();
    if (!clip) return;
    const { file, options } = clip;
    const controller = new AbortController();
    busy = true;
    add.disabled = true;
    $("cancelClip").hidden = false;
    $("cancelClip").onclick = () => controller.abort();
    try {
      add.textContent = "Saving clip…";
      const job = file
        ? await api("/api/clips?upload=" + encodeURIComponent(JSON.stringify(options)), { body: file, signal: controller.signal })
        : await api("/api/clips", { json: options });
      const result = await pollJob(job.id, j => {
        if (j.percent != null) add.textContent = "Saving clip · " + Math.round(j.percent) + "%";
      }, () => controller.signal.aborted);
      if (result.state === "cancelled") return status("Clip save cancelled");
      if (result.state !== "done") throw new Error(result.error || "Save interrupted");
      status("Added “" + result.result.name + "” to the library", "", { label: "Clip Library", run: open });
      if (dialog.open) load();
    } catch (err) {
      if (err.name === "AbortError") status("Clip save cancelled");
      else status("Couldn't save clip: " + err.message, "warn");
    } finally {
      add.textContent = "Add to Library";
      busy = false;
      add.disabled = !selection();
      $("cancelClip").hidden = true;
    }
  };
  return {
    sync() { add.disabled = !desktop || busy || !selection(); },
    compare(loops, source) {
      if (dialog.open) return;
      pauseEditor();
      dialog.showModal();
      show(loops, source);
    },
  };
}