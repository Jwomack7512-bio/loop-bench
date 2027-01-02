/* Loop Bench — the window: opening videos, loops, speeds, saving. */
import { setupLibrary } from "./clips.js";
import { FrameTimes } from "./frames.js";
import { VlcPlayer } from "./vlc.js";
import { Player } from "./player.js";
import { Timeline } from "./timeline.js";
import * as Lib from "./library.js";
import { abilities, join, saveClip } from "./clip.js";

const VERSION = "1.5";
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const icon = (n) => `<svg><use href="#i-${n}"/></svg>`;

/* ================================================================== format */
function fmt(t, dec = 2) {
  const p = 10 ** dec; t = Math.floor(Math.max(0, t || 0) * p + 1e-4) / p;
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t - h * 3600 - m * 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + (s < 10 ? "0" : "") + s.toFixed(dec);
}
const secs = (t) => (t < 10 ? +t.toFixed(t < 1 ? 2 : 1) : Math.round(t)) + " s";
const howLong = (t) => (t < 60 ? secs(t) : `${Math.floor(t / 60)} min ${Math.round(t % 60)} s`);
const HOLDS = { 250: "¼ s", 500: "½ s", 1000: "1 s", 2000: "2 s" };
const speedText = (x) => (x.hold ? `each frame ${HOLDS[x.hold] || x.hold + " ms"}` : Math.round(x.rate * 100) + "%");
const stripExt = (n) => String(n || "").replace(/\.[^./\\]{1,5}$/, "");
const safeName = (s, fb) => String(s || "").replace(/"/g, "'").replace(/: /g, " - ").replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 110) || fb;
function when(ts) {
  const d = new Date(ts), now = new Date(), mins = Math.round((now - d) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return mins + " min ago";
  if (d.toDateString() === now.toDateString()) return "today";
  const y = new Date(now); y.setDate(now.getDate() - 1);
  return d.toDateString() === y.toDateString() ? "yesterday" : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/* =================================================================== prefs */
const PREFS = Object.assign({ theme: "dark", muted: false, hold: 500 }, (() => { try { return JSON.parse(localStorage.getItem("loopbench.prefs") || "{}"); } catch (e) { return {}; } })());
const savePrefs = () => { try { localStorage.setItem("loopbench.prefs", JSON.stringify(PREFS)); } catch (e) { /* private window */ } };

/* ================================================================== helper */
const helper = { token: document.querySelector('meta[name="loop-bench-helper"]').content, status: null };
helper.on = !!helper.token && /^https?:$/.test(location.protocol);
const CLIENT = Math.random().toString(36).slice(2, 12);

async function api(path, opt = {}) {
  const headers = { "X-LB-Token": helper.token };
  let body = opt.body;
  if (opt.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opt.json); }
  let r;
  try { r = await fetch(path, { method: body !== undefined ? "POST" : "GET", headers, body, signal: opt.signal }); }
  catch (e) { if (e.name === "AbortError") throw e; throw new Error("Loop Bench's helper isn't answering. Close this window and start Loop Bench again."); }
  let data = {};
  try { data = await r.json(); } catch (e) { /* empty */ }
  if (r.status === 403) throw new Error("Loop Bench was restarted. Press Ctrl+R to reconnect; your loops are saved.");
  if (!r.ok || data.error) throw new Error(data.error || "HTTP " + r.status);
  return data;
}
async function pollJob(id, onUpdate, cancelled) {
  let sent = false;
  for (;;) {
    await sleep(350);
    if (cancelled() && !sent) { sent = true; api(`/api/job/${id}/cancel`, { json: {} }).catch(() => {}); }
    const j = await api("/api/job/" + id);
    onUpdate(j);
    if (j.state !== "running") return j;
  }
}
async function refreshHelper() {
  if (!helper.on) return;
  const el = $("statusHelper");
  try {
    helper.status = await api("/api/status");
    const y = helper.status.ytdlp && helper.status.js_runtime;
    el.className = "helper " + (y ? "on" : ""); el.textContent = y ? "YouTube ready" : "YouTube not set up yet";
    el.title = y ? `yt-dlp ${helper.status.ytdlp.version || ""}` : "Paste a link to set it up";
  } catch (e) { el.className = "helper warn"; el.textContent = "Helper not responding"; }
}

/* =================================================================== state */
const S = {
  rec: null,                 // the library record of the open video
  src: null, url: null,      // what the file reader gets (File or address), and what the players get
  frames: null, loops: [], cur: null, last: null, mark: null, temp: null,
  whole: { rate: 1, hold: 0 }, mirror: false, rounds: 0, can: { clips: false, sound: false },
};
const loopNow = () => S.loops.find((l) => l.id === S.cur) || null;
const speedNow = () => loopNow() || S.whole;
$("pic").innerHTML = '<div id="flip" style="position:absolute;inset:0"></div>';
const browserPlayer = new Player($("flip"));
const vlcPlayer = new VlcPlayer($("flip"), api, helper.token);
let player = browserPlayer;
let clipView;
const comparison = new Set();
function updateComparison() {
  const ids = [...comparison], n = ids.length;
  $("compareBar").hidden = !S.frames || S.loops.length < 2;
  $("clearCompare").hidden = n === 0;
  $("compareCount").textContent = n === 0 ? "Pick 2–6" : n === 1 ? "Pick 1 more" : n + " of 6";
  $("compareLoops").disabled = n < 2;
  for (const button of $("loops").querySelectorAll(".compare-pick")) {
    const index = ids.indexOf(button.closest("li").dataset.id);
    button.setAttribute("aria-checked", index >= 0);
    button.textContent = index >= 0 ? index + 1 : "";
    button.disabled = n >= 6 && index < 0;
    button.title = button.disabled ? "Deselect a loop to choose another" : "Select for side-by-side playback";
  }
}
$("clearCompare").onclick = () => { comparison.clear(); updateComparison(); };
$("compareLoops").onclick = () => {
  if (!S.frames || comparison.size < 2) return;
  const loops = [...comparison].map(id => ({ ...S.loops.find(l => l.id === id), mirror: S.mirror }));
  clipView.compare(loops, player === vlcPlayer
    ? { parent: player.id, frames: S.frames, api, token: helper.token }
    : { url: S.url, frames: S.frames });
};
const selectedUrl = id => "/api/selected?id=" + encodeURIComponent(id) + "&token=" + encodeURIComponent(helper.token);
const useVlc = () => helper.on && (helper.status?.vlc || document.querySelector('[name="loop-bench-helper"]').dataset.vlc) && typeof VideoFrame !== "undefined";
async function openVlc(what, signal) {
  busyText("Opening with VLC", what.file && !what.selected ? "Reading the original file locally" : "Loading the first frame");
  player.unload();
  player = vlcPlayer;
  S.frames = null;
  try {
    await player.load(what, signal);
    S.frames = player.frames;
    await adopt(what);
    unbusy();
    status("Opened with VLC · Frame positions use the reported frame rate.");
    return true;
  } catch (e) {
    player.unload(); player = browserPlayer;
    if (e.name === "AbortError" || signal.aborted) throw new DOMException("Cancelled", "AbortError");
    console.warn("VLC playback unavailable", e.message);
    return false;
  }
}

/* ---------------------------------------------------------------- undo/redo */
const hist = { undo: [], redo: [] };
const snapshot = () => JSON.stringify({ loops: S.loops, cur: S.cur, mark: S.mark });
function record(before) { hist.undo.push(before); if (hist.undo.length > 200) hist.undo.shift(); hist.redo.length = 0; }
async function travel(from, to, word) {
  if (!from.length || !S.frames) return;
  to.push(snapshot());
  const o = JSON.parse(from.pop()), was = player.playing;
  player.pause();
  S.loops = o.loops; S.mark = o.mark; S.cur = o.cur;
  applyLoop(); sync(); save();
  if (S.cur && loopNow()) await player.goto(loopNow().a);
  if (was) player.play();
  status(word);
}
const undo = () => travel(hist.undo, hist.redo, "Undone");
const redo = () => travel(hist.redo, hist.undo, "Redone");

/* ========================================================== status and busy */
let actTimer = 0;
function status(msg, kind, act) {
  $("statusMsg").textContent = msg; $("statusMsg").title = msg;
  $("statusMsg").className = "msg" + (kind ? " " + kind : "");
  const b = $("statusAct"); b.hidden = !act; clearTimeout(actTimer);
  if (act) { b.textContent = act.label; b.onclick = act.run; }
}
const BUSY = { ctl: null };
function busy(title, detail, cancel) {
  BUSY.ctl = new AbortController();
  $("busy").hidden = false; $("busyCancel").hidden = !cancel; $("busyCancel").disabled = false;
  busyText(title, detail || ""); busyBar(null);
  return BUSY.ctl.signal;
}
function busyText(title, detail) { if (title != null) $("busyTitle").textContent = title; if (detail != null) $("busyDetail").textContent = detail; }
function busyBar(p) { const i = $("busyBar"); i.parentElement.classList.toggle("indet", p == null); if (p != null) i.style.width = clamp(p * 100, 0, 100) + "%"; }
const unbusy = () => { $("busy").hidden = true; };
$("busyCancel").onclick = () => { $("busyCancel").disabled = true; busyText(null, "Cancelling…"); BUSY.ctl.abort(); };
function ask({ title, body, hint = "", yes = "OK", no = "Not now" }) {
  $("askTitle").textContent = title; $("askBody").innerHTML = body; $("askHint").textContent = hint;
  $("askYes").textContent = yes; $("askNo").textContent = no;
  const d = $("dlgAsk"); d.returnValue = ""; d.showModal();
  return new Promise((r) => d.addEventListener("close", () => r(d.returnValue === "yes"), { once: true }));
}

/* ========================================================== opening a video */
const pathUrl = (p) => `/api/video?path=${encodeURIComponent(p)}&token=${encodeURIComponent(helper.token)}`;

/** what: { file } or { path }, plus name, handle, rec (a library record to continue), url (where it came from) */
async function openVideo(what) {
  const signal = busy("Opening", what.name || (what.file && what.file.name) || "", true);
  player.pause();
  await saveNow();
  if (helper.on && !helper.status && !useVlc()) await refreshHelper();
  const src = what.file || (what.selected ? selectedUrl(what.selected) : pathUrl(what.path));
  const url = what.file ? URL.createObjectURL(what.file) : src;
  const name = what.name || what.file?.name || "";
  const direct = useVlc() && /\.(mkv|avi|wmv|mpg|mpeg|ts|mts|m2ts|vob|flv|asf|divx|mxf)$/i.test(name);
  if (S.url?.startsWith("blob:")) URL.revokeObjectURL(S.url);
  S.frames = null; S.url = url; S.src = src;
  player.unload(); player = browserPlayer;
  try {
    if (direct && await openVlc(what, signal)) return;
    let frames = null, unread = null;
    try { frames = await FrameTimes.read(src.startsWith ? new URL(src, location.href).href : src, { signal, onProgress: (p) => { busyText(null, "Reading the frames"); busyBar(p); } }); }
    catch (e) { if (e.name === "AbortError") throw e; unread = e; }
    try { await player.load(url, frames); }
    catch (e) {
      if (!direct && useVlc() && e.code === "unplayable" && await openVlc(what, signal)) return;
      throw e;
    }
    S.frames = player.frames;
    await adopt(what);
    unbusy();
    if (unread) status("This file doesn't say when its frames are shown, so stepping may skip or repeat a frame.", "warn");
  } catch (e) {
    unbusy();
    closeVideo();
    if (e.name === "AbortError") { status("Cancelled"); return; }
    if (e.code === "unplayable") return cantPlay(what);
    status("Couldn't open that video: " + e.message, "warn");
  }
}
async function adopt(what) {
  const file = what.file, f = S.frames;
  const fingerprint = file || (what.selected && { name: what.name, size: what.size, lastModified: what.modified });
  let rec = what.rec || (fingerprint && (await Lib.find(fingerprint).catch(() => null)));
  if (!rec) rec = { id: Lib.newId(), name: file ? file.name : what.name, title: what.title || stripExt(file ? file.name : what.name), size: file ? file.size : what.size || 0, modified: file ? file.lastModified : what.modified || 0, loops: [], added: Date.now() };
  if (what.link) rec.link = what.link;
  if (what.selected) rec.source = { type: "selected", id: what.selected };
  else if (what.path) rec.source = { type: "path", path: what.path };
  else if (what.handle) rec.source = { type: "handle", handle: what.handle };
  rec.duration = f.end;
  comparison.clear();
  S.rec = rec;
  S.loops = (rec.loops || []).map((l) => ({ ...l, a: f.clamp(l.a), b: f.clamp(l.b) }));
  S.cur = null; S.last = null; S.mark = null; S.temp = null; S.rounds = 0;
  S.whole = rec.whole || { rate: 1, hold: 0 };
  S.mirror = !!rec.mirror;
  hist.undo.length = hist.redo.length = 0;
  $("app").classList.remove("empty");
  resetView(); fitStage(); applyLook();
  player.setSound(1, PREFS.muted);
  if (rec.cur && S.loops.some((l) => l.id === rec.cur)) S.cur = rec.cur;
  applyLoop(); sync();
  await player.goto(S.cur ? loopNow().a : f.clamp(rec.pos || 0));
  document.title = rec.title + " — Loop Bench";
  status(S.loops.length ? `Welcome back. ${S.loops.length} ${S.loops.length === 1 ? "loop" : "loops"} saved for this video.` : "Play to the part you're learning, then press Start here and End here.");
  rec.thumb = rec.thumb || (await thumbnail());
  await saveNow();
  if (file && !what.handle && player !== vlcPlayer && (!rec.source || rec.source.type === "none")) {      // phones: keep a copy
    const kept = await Lib.keepCopy(rec.id, file).catch(() => false);
    rec.source = { type: kept ? "copy" : "none" };
    await saveNow();
  }
  Lib.prune(rec.id).catch(() => {});
}
function closeVideo() {
  player.unload();
  S.rec = S.frames = S.src = null; S.loops = []; S.cur = S.mark = null;
  $("app").classList.add("empty"); document.title = "Loop Bench"; sync(); renderRecent();
}
async function thumbnail() {
  try {
    const v = player === vlcPlayer ? player.cv : player.spare, c = document.createElement("canvas"); c.width = 128; c.height = 76;
    if (player !== vlcPlayer) await player.park(1 - player.k, Math.floor(S.frames.length * 0.3));
    const s = Math.max(c.width / v.videoWidth, c.height / v.videoHeight), w = v.videoWidth * s, h = v.videoHeight * s;
    c.getContext("2d").drawImage(v, (c.width - w) / 2, (c.height - h) / 2, w, h);
    return c.toDataURL("image/jpeg", 0.7);
  } catch (e) { return ""; }
}

/* ------------------------------------------------- videos that don't play */
async function cantPlay(what) {
  const name = what.name || (what.file && what.file.name) || "This video";
  if (!helper.on || (!what.file && !what.selected)) {
    status(`“${name}” is in a format this ${helper.on ? "app" : "device"} can't play. Save it as MP4 (H.264) and try again.`, "warn");
    return;
  }
  await refreshHelper();
  const have = helper.status && helper.status.converter;
  const ok = await ask({
    title: "This video needs converting first", yes: have ? "Convert" : "Download and convert (119 MB)",
    body: `“${esc(name)}” is in a format Windows can't play here. Loop Bench can make a copy that works. Your original stays as it is.`,
    hint: have ? "" : "The first time, this downloads ffmpeg, a free video converter, from gyan.dev.",
  });
  if (!ok) { status("Not converted"); return; }
  const signal = busy("Getting the video ready", name, true);
  try {
    const original = what.file || await (await fetch(selectedUrl(what.selected), { signal })).blob();
    const job = await api("/api/convert?name=" + encodeURIComponent(name), { body: original, signal });
    const fin = await pollJob(job.id, (j) => { busyText(j.phase, j.detail); busyBar(j.percent != null ? j.percent / 100 : null); }, () => signal.aborted);
    unbusy();
    if (fin.state === "cancelled") { status("Cancelled"); return; }
    if (fin.state !== "done") throw new Error(fin.error);
    await openVideo({ path: fin.result.path, name: fin.result.name, size: fin.result.size, title: stripExt(name) });
  } catch (e) {
    unbusy();
    status(e.name === "AbortError" ? "Cancelled" : "Couldn't convert it: " + e.message, e.name === "AbortError" ? "" : "warn");
  }
}

/* ------------------------------------------------------- choosing a file */
async function pick() {
  if (useVlc()) {
    try {
      const chosen = await api("/api/select-video", { body: "" });
      if (chosen.selected) await openVideo(chosen);
      return;
    } catch (e) { console.warn("Using the browser file picker", e.message); }
  }
  if (window.showOpenFilePicker) {
    try {
      const [h] = await showOpenFilePicker({ types: [{ description: "Videos", accept: { "video/*": [".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".wmv", ".mpg", ".mpeg", ".ts", ".3gp"] } }] });
      return openVideo({ file: await h.getFile(), handle: h });
    } catch (e) { if (e.name === "AbortError") return; }
  }
  $("filePick").value = ""; $("filePick").click();
}
$("filePick").onchange = () => { const f = $("filePick").files[0]; if (f) openVideo({ file: f }); };

async function openRec(rec) {
  if ($("dlgRecent").open) $("dlgRecent").close();
  const src = rec.source || { type: "none" };
  try {
    if (src.type === "selected" && helper.on) {
      const response = await fetch(selectedUrl(src.id), { headers: { Range: "bytes=0-0" } });
      if (response.ok) return await openVideo({ selected: src.id, name: rec.name, size: rec.size, rec });
    }
    if (src.type === "path" && helper.on) return await openVideo({ path: src.path, name: rec.name, rec });
    if (src.type === "handle") {
      const o = { mode: "read" };
      if ((await src.handle.queryPermission(o)) !== "granted" && (await src.handle.requestPermission(o)) !== "granted") { status("Loop Bench needs your OK to open that file again."); return; }
      return await openVideo({ file: await src.handle.getFile(), handle: src.handle, rec });
    }
    if (src.type === "copy") {
      const file = await Lib.getBlob(rec.id);
      if (file) return await openVideo({ file, name: rec.name, rec });
    }
  } catch (e) { /* moved or deleted: ask for it below */ }
  const ok = await ask({ title: "Where is this video?", body: `“${esc(rec.title)}” has moved, or this device didn't keep a copy. Choose the file again and your loops come back.`, yes: "Choose the file" });
  if (!ok) return;
  if (window.showOpenFilePicker) {
    try { const [h] = await showOpenFilePicker(); return openVideo({ file: await h.getFile(), handle: h, rec }); } catch (e) { return; }
  }
  $("filePick").value = ""; $("filePick").click();
}

/* ================================================================= YouTube */
async function setupYtdlp() {
  const need = helper.status.needs, mb = (need.ytdlp ? 25 : 0) + (need.js ? 45 : 0);
  const parts = [need.ytdlp && "<b>yt-dlp</b>, a free downloader", need.js && "<b>Deno</b>, which it needs to read YouTube pages"].filter(Boolean);
  if (!(await ask({ title: "Set up YouTube videos", body: `The first time, Loop Bench downloads ${parts.join(" and ")} from their official pages on GitHub.`, hint: "Only download videos you have the right to use.", yes: `Download (${mb} MB)` }))) return false;
  const signal = busy("Setting up YouTube", "", true);
  try {
    const job = await api("/api/setup/ytdlp", { json: {} });
    const fin = await pollJob(job.id, (j) => { busyText(j.phase, j.detail); busyBar(j.percent != null ? j.percent / 100 : null); }, () => signal.aborted);
    await refreshHelper();
    if (fin.state !== "done") throw new Error(fin.error || "cancelled");
    return true;
  } catch (e) { status("YouTube isn't set up: " + e.message, "warn"); return false; } finally { unbusy(); }
}
async function fetchUrl(raw) {
  let url = String(raw || "").trim();
  if (!url) { $("urlInput").focus(); return; }
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  if (!helper.status) await refreshHelper();
  if (!helper.status) { status("Loop Bench's helper isn't answering. Close this window and start Loop Bench again.", "warn"); return; }
  if ((!helper.status.ytdlp || !helper.status.js_runtime) && !(await setupYtdlp())) return;
  player.pause();
  const signal = busy("Getting the video", "Looking it up…", true), key = CLIENT + Date.now().toString(36);
  let used = [];
  try {
    const job = await api("/api/fetch", { json: { url } });
    const fin = await pollJob(job.id, (j) => { busyText(j.phase, j.detail || (j.percent != null ? Math.round(j.percent) + "%" : "")); busyBar(j.percent != null ? j.percent / 100 : null); }, () => signal.aborted);
    if (fin.state === "cancelled") throw new DOMException("", "AbortError");
    if (fin.state !== "done") throw new Error(fin.error || "the download failed");
    const r = fin.result; used = r.parts.map((p) => p.name);
    const pic = r.parts.find((p) => p.picture) || r.parts[0], snd = r.parts.find((p) => p.sound && p !== pic) || pic;
    const link = (p) => new URL(`/api/media/${encodeURIComponent(p.name)}?token=${encodeURIComponent(helper.token)}`, location.href).href;
    busyText("Putting picture and sound together", r.title); busyBar(0);
    await join({ picture: link(pic), sound: link(snd) }, (pos, data) => api(`/api/write?id=${key.toLowerCase()}&pos=${pos}`, { body: data }), (p) => busyBar(p), signal);
    const done = await api("/api/write/done", { json: { id: key.toLowerCase(), name: r.title, used } });
    $("urlInput").value = "";
    await openVideo({ path: done.path, name: done.name, size: done.size, title: r.title, link: r.webpage_url });
  } catch (e) {
    unbusy();
    api("/api/write/done", { json: { id: key.toLowerCase(), discard: true, used } }).catch(() => {});
    if (e.name === "AbortError") { status("Cancelled"); return; }
    const msg = String(e.message || e).replace(/^\[[^\]]+\]\s*/, "");
    status("Couldn't get that video: " + msg, "warn", /helper|restarted/i.test(msg) ? null : { label: "Update the downloader", run: updateYtdlp });
  }
}
async function updateYtdlp() {
  const signal = busy("Updating the YouTube downloader", "", true);
  try {
    const job = await api("/api/setup/update", { json: {} });
    const fin = await pollJob(job.id, (j) => busyText(null, j.detail), () => signal.aborted);
    status(fin.state === "done" ? "The YouTube downloader is up to date (" + fin.result.version + ")" : "Update failed: " + fin.error, fin.state === "done" ? "" : "warn");
    refreshHelper();
  } catch (e) { status("Update failed: " + e.message, "warn"); } finally { unbusy(); }
}

/* =================================================================== loops */
function applyLoop() {
  const l = loopNow(), s = speedNow();
  if (!l) S.cur = null;
  player.setSpeed(s.rate, s.hold); player.setLoop(l);
}
async function chooseLoop(id, play = true) {
  const l = S.loops.find((x) => x.id === id); if (!l) return;
  player.pause();
  S.cur = id; S.last = id; S.mark = null; S.rounds = 0;
  applyLoop(); sync();
  await player.goto(l.a);
  if (play) player.play();
  save();
}
/** Back to the whole video, carrying on from here. */
function leaveLoop() {
  if (!S.cur) { if (S.last) chooseLoop(S.last); return; }
  const was = player.playing;
  player.pause();
  S.last = S.cur; S.cur = null;
  applyLoop(); sync(); save();
  if (was) player.play();
  status("Playing the whole video. Press Start here and End here to make another loop.");
}
function makeLoop(a, b, before = snapshot()) {
  const f = S.frames; a = f.clamp(Math.min(a, b)); b = f.clamp(Math.max(a, b));
  let n = S.loops.length + 1; while (S.loops.some((l) => l.name === "Loop " + n)) n++;
  const l = { id: Lib.newId(), name: "Loop " + n, a, b, rate: S.whole.rate, hold: S.whole.hold };
  record(before);
  S.loops.push(l); S.loops.sort((x, y) => x.a - y.a || x.b - y.b); S.mark = null;
  chooseLoop(l.id);
  status(`Looping ${b - a + 1} ${b === a ? "frame" : "frames"} (${secs(f.span(a, b))}). Drag the orange ends to adjust it.`);
}
async function markIn() {
  if (!S.frames) return;
  const l = loopNow(), i = player.pos, before = snapshot();
  if (!l) { record(before); S.mark = i; sync(); status("Start marked. Play on to where the loop should end, then press End here."); return; }
  const len = l.b - l.a; record(before);
  l.a = i; if (i > l.b) l.b = S.frames.clamp(i + len);
  await reloop();
}
async function markOut() {
  if (!S.frames) return;
  const l = loopNow(), i = player.pos, before = snapshot();
  if (!l) {
    if (S.mark == null) { status("First press Start here, at the frame where the loop should begin.", "warn"); return; }
    return makeLoop(S.mark, i, before);
  }
  const len = l.b - l.a; record(before);
  l.b = i; if (i < l.a) l.a = S.frames.clamp(i - len);
  await reloop();
}
async function reloop() {
  const was = player.playing; player.pause(); applyLoop(); sync(); save();
  if (was) { await player.goto(loopNow().a); player.play(); }
}
function removeLoop(id) {
  const i = S.loops.findIndex((l) => l.id === id); if (i < 0) return;
  record(snapshot());
  const [l] = S.loops.splice(i, 1);
  if (S.cur === id) { player.pause(); S.cur = null; applyLoop(); }
  if (S.last === id) S.last = null;
  sync(); save(); status(`Removed “${l.name}”`, "", { label: "Undo", run: undo });
}
function setSpeed(rate, hold = 0) {
  if (!S.frames) return;
  Object.assign(speedNow(), { rate, hold });
  player.setSpeed(rate, hold); sync(); save();
}

/* ================================================================ drawing */
const tl = new Timeline($("tl"), (() => {
  let was = false, before = null;
  return {
    start() { was = player.playing; before = snapshot(); player.pause(); },
    seek(i, done) { player.goto(i).then(() => { if (done && was) player.play(); }); if (done) save(); },
    edge(which, i, done) {
      const l = loopNow(); if (!l) return;
      if (l[which] !== i) { l[which] = i; player.setLoop(l); player.goto(i); sync(); }
      if (done) {
        if (before !== snapshot()) { record(before); save(); sync(); }
        S.rounds = 0;
        if (was) player.goto(l.a).then(() => player.play());
      }
    },
    make(a, b, done) {
      if (done) { S.temp = null; makeLoop(a, b, before); return; }
      const t = S.temp, moved = !t ? b : t.a !== a ? a : b;
      S.temp = { id: "temp", a, b }; player.setLoop(null); player.goto(moved); syncTimeline();
    },
    hover() {},
  };
})());
const syncTimeline = () => tl.set({ frames: S.frames, loops: S.loops, cur: S.temp || loopNow(), mark: S.mark });

function sync() {
  const l = loopNow(), s = speedNow(), have = !!S.frames;
  syncTimeline(); syncPos();
  $("btnUndo").disabled = !hist.undo.length; $("btnRedo").disabled = $("menuRedo").disabled = !hist.redo.length;
  $("btnLeave").hidden = !l;
  $("btnOut").classList.toggle("wait", S.mark != null && !l);
  for (const b of $("speeds").children) {
    const on = b.dataset.hold ? !!s.hold : !s.hold && +b.dataset.rate === s.rate;
    b.classList.toggle("on", on); b.setAttribute("aria-checked", on);
  }
  $("holdWrap").hidden = !s.hold; if (s.hold) $("optHold").value = s.hold;
  clipView?.sync();
  $("btnSave").disabled = !l; $("btnSave").title = l ? "Save this loop as its own video (S)" : "Choose a loop first";
  syncBadge(); syncSound();
  // the list
  const ul = $("loops");
  if (ul.querySelector("input")) return;                    // someone is typing a name
  if (S.loops.length < 2) comparison.clear();
  for (const id of comparison) if (!S.loops.some(loop => loop.id === id)) comparison.delete(id);
  ul.innerHTML = !have ? "" : `<li class="whole${l ? "" : " on"}" data-id="">${icon("film")}<div class="linfo"><b>Whole video</b><span>${fmt(S.frames.end, 0)}${S.whole.rate !== 1 || S.whole.hold ? " · " + speedText(S.whole) : ""}</span></div></li>` +
    S.loops.map((x) => `<li data-id="${x.id}" class="${x === l ? "on" : ""}">${S.loops.length > 1
      ? '<button class="compare-pick" role="checkbox" aria-label="Compare ' + esc(x.name) + '"></button>'
      : icon("loop")}<div class="linfo"><b>${esc(x.name)}</b><span>${fmt(S.frames.start(x.a), 1)} · ${secs(S.frames.span(x.a, x.b))} · ${speedText(x)}</span></div>` +
      `<button class="mini" data-do="name" title="Rename" aria-label="Rename ${esc(x.name)}">${icon("pen")}</button><button class="mini del" data-do="del" title="Remove this loop" aria-label="Remove ${esc(x.name)}">${icon("trash")}</button></li>`).join("");
  updateComparison();
  $("loopHint").innerHTML = !S.loops.length ? "No loops yet. Play or drag to where the part you're learning begins and press <b>Start here</b>. Then go to where it ends and press <b>End here</b>." : l ? "To make another loop, press <b>Leave loop</b> first." : "";
}
function syncPos() {
  const f = S.frames; tl.setPos(player.pos);
  if (!f) { $("lcdTime").textContent = "0:00.00"; $("lcdFrame").textContent = ""; return; }
  const l = loopNow(), i = player.pos;
  $("lcdTime").textContent = fmt(f.start(i));
  $("lcdFrame").textContent = l && i >= l.a && i <= l.b ? `frame ${i - l.a + 1} of ${l.b - l.a + 1}` : `frame ${i + 1}`;
}
function syncBadge() {
  const l = loopNow(), b = $("badge"); b.hidden = !l; if (!l) return;
  b.textContent = `↻ ${l.name} · ${speedText(l)}${S.rounds ? ` · ${S.rounds + 1}×` : ""}`;
}
function syncSound() {
  const s = speedNow(), slow = s.hold || s.rate < 0.5, b = $("btnSound");
  b.setAttribute("aria-pressed", PREFS.muted); b.innerHTML = icon(PREFS.muted || slow ? "mute" : "sound");
  b.title = PREFS.muted ? "Sound is off" : slow ? "There's no sound below half speed" : "Sound is on";
}
function syncPlay() {
  $("btnPlay").innerHTML = icon(player.playing ? "pause" : "play"); $("btnPlay").setAttribute("aria-label", player.playing ? "Pause" : "Play");
}
vlcPlayer.addEventListener("failure", e => { closeVideo(); status(e.detail, "warn"); });
addEventListener("pagehide", () => vlcPlayer.unload());
for (const player of [browserPlayer, vlcPlayer]) {
player.addEventListener("frame", syncPos);
player.addEventListener("state", () => { syncPlay(); if (!player.playing) save(); });
player.addEventListener("again", () => { S.rounds++; syncBadge(); });
player.addEventListener("blocked", () => status("Press play to start"));
}

$("loops").onclick = (e) => {
  const li = e.target.closest("li"); if (!li || e.target.matches("input")) return;
  const act = e.target.closest("[data-do]"), id = li.dataset.id;
  if (e.target.closest(".compare-pick")) {
    if (comparison.has(id)) comparison.delete(id);
    else if (comparison.size < 6) comparison.add(id);
    updateComparison();
    return;
  }
  if (act && act.dataset.do === "del") return removeLoop(id);
  if (act && act.dataset.do === "name") return rename(li, id);
  if (!id) { if (S.cur) leaveLoop(); return; }
  chooseLoop(id);
};
function rename(li, id) {
  const l = S.loops.find((x) => x.id === id), b = li.querySelector("b"), inp = document.createElement("input");
  inp.value = l.name; inp.maxLength = 80; b.replaceWith(inp); inp.focus(); inp.select();
  let done = false;
  const end = (keep) => {
    if (done) return; done = true;
    const v = inp.value.trim(); inp.remove();
    if (keep && v && v !== l.name) { record(snapshot()); l.name = v; save(); }
    sync();
  };
  inp.onblur = () => end(true);
  inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") { e.preventDefault(); end(true); } else if (e.key === "Escape") end(false); };
}

/* ================================================= looking at the picture */
const view = { z: 1, x: 0, y: 0 }, stage = $("stage");
function applyLook() {
  $("flip").style.transform = S.mirror ? "scaleX(-1)" : "";
  $("btnMirror").setAttribute("aria-pressed", S.mirror);
  const W = stage.clientWidth, H = stage.clientHeight;
  view.z = clamp(view.z, 1, 8);
  view.x = clamp(view.x, W - W * view.z, 0); view.y = clamp(view.y, H - H * view.z, 0);
  $("pic").style.transform = view.z === 1 ? "" : `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
  stage.classList.toggle("zoomed", view.z > 1);
  stage.style.touchAction = view.z > 1 ? "none" : "pan-y";
  $("btnZoomFit").textContent = view.z === 1 ? "Fit" : view.z.toFixed(1) + "×"; $("btnZoomOut").disabled = view.z === 1; $("btnZoomIn").disabled = view.z >= 8;
}
function zoomAt(k, px, py) {
  const z = clamp(view.z * k, 1, 8), r = z / view.z;
  if (px == null) { px = stage.clientWidth / 2; py = stage.clientHeight / 2; }
  view.x = px - (px - view.x) * r; view.y = py - (py - view.y) * r; view.z = z; applyLook();
}
function resetView() { Object.assign(view, { z: 1, x: 0, y: 0 }); applyLook(); }
function fitStage() {
  const v = player.main; if (!v.videoWidth) return;
  document.documentElement.style.setProperty("--stage-h", Math.round((innerWidth * v.videoHeight) / v.videoWidth) + "px");
}
{
  const pts = new Map(); let moved = 0, pinch = null;
  const at = (e) => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const mine = (e) => S.frames && !e.target.closest(".zoombox, .welcome, .busy");
  stage.addEventListener("wheel", (e) => { if (!mine(e)) return; e.preventDefault(); const p = at(e); zoomAt(Math.exp(-e.deltaY * 0.0016), p.x, p.y); }, { passive: false });
  stage.addEventListener("pointerdown", (e) => { if (!mine(e) || e.button) return; pts.set(e.pointerId, at(e)); if (pts.size === 1) moved = 0; stage.setPointerCapture(e.pointerId); if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) }; moved = 99; } });
  stage.addEventListener("pointermove", (e) => {
    const o = pts.get(e.pointerId); if (!o) return;
    const p = at(e); pts.set(e.pointerId, p); moved += Math.hypot(p.x - o.x, p.y - o.y);
    if (pts.size === 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      view.x += (p.x - o.x) / 2; view.y += (p.y - o.y) / 2;
      zoomAt(d / pinch.d, (a.x + b.x) / 2, (a.y + b.y) / 2); pinch.d = d;
    } else if (view.z > 1 && moved > 4) { stage.classList.add("pan"); view.x += p.x - o.x; view.y += p.y - o.y; applyLook(); }
  });
  const up = (e) => { if (!pts.delete(e.pointerId)) return; stage.classList.remove("pan"); if (!pts.size && moved <= 5 && e.type === "pointerup") player.toggle(); };
  stage.addEventListener("pointerup", up); stage.addEventListener("pointercancel", up);
  document.addEventListener("gesturestart", (e) => e.preventDefault());        // iPhone: pinch the picture, not the page
}
$("btnZoomIn").onclick = () => zoomAt(1.4); $("btnZoomOut").onclick = () => zoomAt(1 / 1.4); $("btnZoomFit").onclick = resetView;
new ResizeObserver(() => { fitStage(); applyLook(); }).observe(stage);

/* ================================================================ controls */
let stepping = false;
async function step(dir) { if (stepping || !S.frames) return; stepping = true; try { await player.step(dir); } finally { stepping = false; } }
for (const [id, dir] of [["btnBack", -1], ["btnFwd", 1]]) {
  const b = $(id); let held = 0;
  b.addEventListener("pointerdown", async (e) => {
    if (e.button) return;
    const me = ++held; b.setPointerCapture(e.pointerId);
    await step(dir); await sleep(330);
    while (me === held) { const t = performance.now(); await step(dir); await sleep(Math.max(0, 70 - (performance.now() - t))); }
  });
  for (const t of ["pointerup", "pointercancel", "lostpointercapture"]) b.addEventListener(t, () => { held++; });
  b.addEventListener("click", (e) => { if (e.detail === 0) step(dir); });       // keyboard and screen readers
  b.addEventListener("contextmenu", (e) => e.preventDefault());
}
$("btnPlay").onclick = () => player.toggle();
$("btnIn").onclick = markIn; $("btnOut").onclick = markOut; $("btnLeave").onclick = leaveLoop;
$("speeds").onclick = (e) => { const b = e.target.closest("button"); if (b) b.dataset.hold ? setSpeed(1, PREFS.hold) : setSpeed(+b.dataset.rate); };
$("optHold").onchange = () => { PREFS.hold = +$("optHold").value; savePrefs(); setSpeed(1, PREFS.hold); $("optHold").blur(); };
function mirror() { if (!S.frames) return; S.mirror = !S.mirror; applyLook(); save(); }
$("btnMirror").onclick = mirror;
$("btnSound").onclick = () => { PREFS.muted = !PREFS.muted; savePrefs(); player.setSound(1, PREFS.muted); syncSound(); };
$("btnOpen").onclick = $("wOpen").onclick = pick;
$("btnUndo").onclick = undo; $("btnRedo").onclick = redo;
$("urlForm").onsubmit = (e) => { e.preventDefault(); $("urlInput").blur(); fetchUrl($("urlInput").value); };

/* ================================================================== saving */
let saveTimer = 0;
const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 500); };
async function saveNow() {
  clearTimeout(saveTimer);
  if (!S.rec || !S.frames) return;
  Object.assign(S.rec, { loops: S.loops, cur: S.cur, whole: S.whole, mirror: S.mirror, pos: player.pos, used: Date.now() });
  try { await Lib.put(S.rec); } catch (e) { status("Couldn't remember this video: " + e.message, "warn"); }
}
addEventListener("pagehide", saveNow);
document.addEventListener("visibilitychange", () => { if (document.hidden) saveNow(); });

const SPEEDS = [[1, 0], [0.75, 0], [0.5, 0], [0.25, 0], [0.1, 0], [1, 250], [1, 500], [1, 1000], [1, 2000]];
let saving = null, ready = null;
function openSave() {
  const l = loopNow(); if (!l) { status(S.frames ? "Choose or make a loop first, then save it." : "Open a video first."); return; }
  if (!S.can.clips && player !== vlcPlayer) { status("This browser can't save videos. Try the newest Edge or Chrome, or iOS 16.4 or later.", "warn"); return; }
  player.pause();
  $("saveSpeed").innerHTML = SPEEDS.map(([r, h]) => `<option value="${r},${h}">${h ? `Frame by frame, ${HOLDS[h]} each` : Math.round(r * 100) + "%"}</option>`).join("");
  $("saveSpeed").value = `${l.hold ? 1 : l.rate},${l.hold || 0}`;
  $("saveWhat").textContent = `“${l.name}” from ${S.rec.title}: ${l.b - l.a + 1} frames, ${secs(S.frames.span(l.a, l.b))} at normal speed.`;
  ready = null; nameClip(); saveNote(); $("saveBar").hidden = true; $("saveGo").disabled = false;
  $("dlgSave").showModal();
}
const saveChoice = () => { const [rate, hold] = $("saveSpeed").value.split(",").map(Number); return { rate, hold, repeats: +$("saveTimes").value }; };
function nameClip() { const l = loopNow(), c = saveChoice(); $("saveName").value = safeName(`${S.rec.title.slice(0, 70)} - ${l.name} (${c.hold ? "frame by frame" : Math.round(c.rate * 100) + "%"})`, "loop").replace("%", " percent"); }
function saveNote() {
  const l = loopNow(), c = saveChoice(), f = S.frames, len = (c.hold ? ((l.b - l.a + 1) * c.hold) / 1000 : f.span(l.a, l.b) / c.rate) * c.repeats;
  const sound = c.rate === 1 && !c.hold && (player === vlcPlayer || S.can.sound) && f.info.hasAudio, long = len > 1200;
  $("saveNote").className = "note" + (long ? " warn" : "");
  $("saveNote").textContent = long ? `That would be ${howLong(len)} long. Choose fewer repeats; 20 minutes is the most.` : `The video will be ${howLong(len)} long, ${sound ? "with sound" : "without sound"}${S.mirror ? ", mirrored" : ""}.`;
  $("saveGo").disabled = long; $("saveGo").textContent = "Save"; ready = null;
}
$("saveSpeed").onchange = () => { nameClip(); saveNote(); }; $("saveTimes").onchange = saveNote;
$("saveName").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); $("saveGo").click(); } };
$("saveCancel").onclick = () => { if (saving) saving.abort(); $("dlgSave").close(); };
$("dlgSave").addEventListener("close", () => { if (saving) saving.abort(); });
$("btnSave").onclick = openSave;
$("saveGo").onclick = async () => {
  if (ready) return hand(ready);                              // phone: second tap opens the share sheet
  if (saving) return;
  const l = loopNow(), c = saveChoice(), name = safeName($("saveName").value, "loop") + ".mp4", ctl = (saving = new AbortController());
  const lock = (on) => { for (const id of ["saveGo", "saveName", "saveSpeed", "saveTimes"]) $(id).disabled = on; };
  lock(true); $("saveBar").hidden = false; const bar = $("saveBar").firstElementChild; bar.style.width = 0;
  $("saveNote").className = "note"; $("saveNote").textContent = "Saving…";
  try {
    if (player === vlcPlayer) {
      if (!helper.status?.converter) await refreshHelper();
      const installConverter = !helper.status?.converter;
      if (installConverter && !await ask({
        title: "Download FFmpeg to save clips?",
        body: "Loop Bench uses FFmpeg to save the selected part as an MP4. You can keep playing the original without it.",
        hint: "One-time download of about 120 MB from gyan.dev.",
        yes: "Download and save",
      })) {
        $("saveBar").hidden = true;
        saveNote();
        return;
      }
      const job = await api("/api/vlc/export?id=" + player.id, { json: {
        installConverter,
        name, start: S.frames.start(l.a), end: S.frames.stop(l.b), count: l.b - l.a + 1, ...c, mirror: S.mirror,
      } });
      const fin = await pollJob(job.id, j => {
        bar.style.width = (j.percent || 0) + "%";
        $("saveNote").textContent = j.phase;
      }, () => ctl.signal.aborted);
      if (fin.state !== "done") throw Error(fin.error || "Cancelled");
      if (installConverter) refreshHelper();
      const r = fin.result;
      saving = null; $("dlgSave").close();
      status(`Saved “${r.name}”`, "", { label: "Show in folder", run: () => api("/api/open-folder", { json: { path: r.path } }).catch(e => status(e.message, "warn")) });
      return;
    }
    const blob = await saveClip({ src: typeof S.src === "string" ? new URL(S.src, location.href).href : S.src, frames: S.frames, a: l.a, b: l.b, ...c, mirror: S.mirror, sound: true, title: l.name }, (p) => { bar.style.width = p * 100 + "%"; }, ctl.signal);
    if (helper.on) {
      const r = await api("/api/save?name=" + encodeURIComponent(name), { body: blob });
      saving = null; $("dlgSave").close();
      status(`Saved “${r.name}”`, "", { label: "Show in folder", run: () => api("/api/open-folder", { json: { path: r.path } }).catch((e) => status(e.message, "warn")) });
    } else {
      saving = null;
      const file = new File([blob], name, { type: "video/mp4" });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && matchMedia("(pointer: coarse)").matches) {
        ready = file; $("saveNote").className = "note ok"; $("saveNote").textContent = "It's ready. Tap the button to choose where it goes."; $("saveGo").textContent = "Save or share…";
      } else { hand(file); }
    }
  } catch (e) {
    if (e.name !== "AbortError" && !ctl.signal.aborted) { $("saveNote").className = "note warn"; $("saveNote").textContent = "Couldn't save it: " + e.message; }
    else status("Not saved");
  } finally { saving = null; lock(false); $("saveBar").hidden = true; }
};
async function hand(file) {
  if (ready) { try { await navigator.share({ files: [file] }); } catch (e) { if (e.name === "AbortError") return; ready = null; return hand(file); } }
  else {
    const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  ready = null; $("dlgSave").close(); status(`Saved “${file.name}”`);
}

/* ============================================================== my videos */
function videoItem(r) {
  const n = (r.loops || []).length;
  return `<li class="hitem" data-id="${r.id}" tabindex="0">${r.thumb ? `<img src="${esc(r.thumb)}" alt="">` : '<span class="noimg"></span>'}<div class="hinfo"><b>${esc(r.title)}</b><span>${fmt(r.duration, 0)} · ${n ? n + (n === 1 ? " loop" : " loops") : "no loops yet"} · ${when(r.used)}</span></div><button class="mini del" data-do="del" title="Take it off this list (the video file stays)" aria-label="Remove ${esc(r.title)} from the list">${icon("trash")}</button></li>`;
}
async function renderRecent() {
  let all = []; try { all = await Lib.list(); } catch (e) { /* storage is off */ }
  $("recent").hidden = !all.length; $("recentList").innerHTML = all.slice(0, 5).map(videoItem).join("");
  $("recentAll").innerHTML = all.map(videoItem).join(""); $("recentEmpty").hidden = !!all.length;
}
for (const id of ["recentList", "recentAll"]) {
  const go = async (e) => {
    const li = e.target.closest("li"); if (!li) return;
    e.preventDefault();
    const rec = await Lib.get(li.dataset.id);
    if (!e.target.closest("[data-do=del]")) { if (rec) openRec(rec); return; }
    const n = rec && rec.loops ? rec.loops.length : 0;
    if (n && !(await ask({ title: "Take this video off the list?", body: `“${esc(rec.title)}” has ${n} ${n === 1 ? "loop" : "loops"}, which will be forgotten. The video file itself isn't touched.`, yes: "Remove", no: "Keep" }))) return;
    if (S.rec && S.rec.id === li.dataset.id) closeVideo();
    await Lib.remove(li.dataset.id); renderRecent();
  };
  $(id).addEventListener("click", go);
  $(id).addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("li")) go(e); });
}
async function showRecent() { await saveNow(); await renderRecent(); $("dlgRecent").showModal(); }
$("btnRecent").onclick = showRecent;

/* =================================================================== menu */
const menu = $("menu"), closeMenu = () => { menu.hidden = true; $("btnMenu").setAttribute("aria-expanded", "false"); };
$("btnMenu").onclick = (e) => {
  e.stopPropagation(); if (!menu.hidden) return closeMenu();
  for (const el of menu.querySelectorAll("[data-needs]")) el.dataset.needs === "helper" ? (el.hidden = !helper.on) : (el.disabled = !loopNow());
  menu.hidden = false; $("btnMenu").setAttribute("aria-expanded", "true");
};
document.addEventListener("click", (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });
const THEMES = { dark: "Dark", light: "Light" };
function applyTheme(t) { document.documentElement.dataset.theme = THEMES[t] ? t : "dark"; $("themeName").textContent = THEMES[t] || "Dark"; tl.redraw(); }
menu.onclick = async (e) => {
  const b = e.target.closest("button"); if (!b) return; closeMenu();
  const c = b.dataset.cmd;
  if (c === "save") openSave();
  else if (c === "redo") redo();
  else if (c === "theme") { PREFS.theme = PREFS.theme === "dark" ? "light" : "dark"; savePrefs(); applyTheme(PREFS.theme); }
  else if (c === "keys") $("dlgKeys").showModal();
  else if (c === "about") $("dlgAbout").showModal();
  else if (c === "update-ytdlp") { await refreshHelper(); helper.status && helper.status.ytdlp ? updateYtdlp() : setupYtdlp(); }
  else if (c === "open-folder") api("/api/open-folder", { json: {} }).catch((err) => status(err.message, "warn"));
  else if (c === "choose-folder") { try { const r = await api("/api/choose-folder", { json: {} }); if (r.changed) status("New videos are saved to " + r.output_dir); } catch (err) { status(err.message, "warn"); } }
};

/* =============================================================== keyboard */
addEventListener("keydown", (e) => {
  if ($("clipsDialog").open || (e.key === " " && document.activeElement?.matches(".compare-pick, #compareLoops, #clearCompare"))) return;
  const el = document.activeElement, typing = el && (el.matches("input:not([type=file]), textarea, select"));
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.ctrlKey || e.metaKey) {
    if (k === "o") { e.preventDefault(); pick(); } else if (k === "h") { e.preventDefault(); if (!$("dlgRecent").open) showRecent(); }
    else if (!typing && k === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); } else if (!typing && k === "y") { e.preventDefault(); redo(); }
    return;
  }
  if (typing || e.altKey || document.querySelector("dialog[open]") || !$("busy").hidden) return;
  if (k === "?") { $("dlgKeys").showModal(); return; }
  if (!S.frames) return;
  const f = S.frames, l = loopNow();
  const jump = (dt) => { const was = player.playing; player.goto(f.at(clamp(f.start(player.pos) + dt, 0, f.end))).then(() => was && !player.playing && player.play()); };
  const hop = (d) => { if (!S.loops.length) return; const i = S.loops.indexOf(l); chooseLoop(S.loops[i < 0 ? (d > 0 ? 0 : S.loops.length - 1) : clamp(i + d, 0, S.loops.length - 1)].id); };
  const act = {
    " ": () => { if (el && el.matches("button")) el.blur(); if (!e.repeat) player.toggle(); },
    ArrowLeft: () => (e.shiftKey ? jump(-1) : step(-1)), ArrowRight: () => (e.shiftKey ? jump(1) : step(1)),
    ArrowUp: () => hop(-1), ArrowDown: () => hop(1),
    Home: () => player.goto(l ? l.a : 0), End: () => player.goto(l ? l.b : f.length - 1),
    "[": markIn, "]": markOut, l: leaveLoop, m: mirror, s: openSave, f: () => setSpeed(1, PREFS.hold),
    1: () => setSpeed(1), 2: () => setSpeed(0.75), 3: () => setSpeed(0.5), 4: () => setSpeed(0.25), 5: () => setSpeed(0.1),
    "+": () => zoomAt(1.25), "=": () => zoomAt(1.25), "-": () => zoomAt(0.8), 0: resetView, Delete: () => l && removeLoop(l.id),
  }[k];
  if (act) { e.preventDefault(); act(); }
});

/* ============================================================ drag and drop */
let depth = 0;
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; $("dropHint").hidden = false; } });
addEventListener("dragleave", (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; $("dropHint").hidden = true; } });
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", async (e) => {
  e.preventDefault(); depth = 0; $("dropHint").hidden = true;
  if ($("clipsDialog").open) return;
  const it = e.dataTransfer.items[0], file = e.dataTransfer.files[0];
  if (!file) { const t = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain"); if (helper.on && /^https?:/.test(t)) fetchUrl(t.split("\n")[0]); return; }
  const h = it && it.getAsFileSystemHandle ? await it.getAsFileSystemHandle().catch(() => null) : null;
  openVideo({ file, handle: h && h.kind === "file" ? h : null });
});

/* ================================================================= starting */
/** Keep the window on screen: Edge remembers sizes from bigger displays. */
function fitWindow() {
  const s = screen, w = outerWidth, h = outerHeight, al = s.availLeft || 0, at = s.availTop || 0;
  if (!s.availWidth || !w || (w <= s.availWidth + 24 && h <= s.availHeight + 24 && screenY + h <= at + s.availHeight + 24 && screenX + w <= al + s.availWidth + 24)) return;
  try {
    const nw = Math.min(w, s.availWidth), nh = Math.min(h, s.availHeight);
    resizeTo(nw, nh); moveTo(clamp(screenX, al, al + s.availWidth - nw), clamp(screenY, at, at + s.availHeight - nh));
  } catch (e) { /* not allowed here */ }
}
applyTheme(PREFS.theme); $("aboutVersion").textContent = VERSION; sync(); renderRecent();
abilities().then((c) => { S.can = c; });
clipView = setupLibrary({
  desktop: helper.on,
  api, pollJob, status, fmt, token: helper.token,
  pauseEditor: () => player.pause(),
  selection() {
    const loop = loopNow();
    if (!loop || !S.frames || !S.rec) return null;
    const options = {
      name: /^Loop [0-9]+$/.test(loop.name) ? S.rec.title + " · " + loop.name : loop.name || S.rec.title,
      start: S.frames.start(loop.a), end: S.frames.stop(loop.b),
      count: loop.b - loop.a + 1, speed: loop.rate || 1, mirror: S.mirror,
    };
    if (player === vlcPlayer) options.session = player.id;
    else if (S.src instanceof Blob) return { file: S.src, options };
    else if (S.rec.source?.type === "selected") options.selected = S.rec.source.id;
    else options.path = S.rec.source?.path;
    return { options };
  },
});
if (helper.on) {
  $("urlForm").hidden = false;
  $("welcomeText").textContent = "Drop a video anywhere in this window, or paste a YouTube link above. Then pick the part you're learning, and it loops until you stop it.";
  fitWindow(); refreshHelper();
  const ping = () => api("/api/ping", { json: { client: CLIENT } }).catch(() => {});
  ping(); setInterval(ping, 20000);
  addEventListener("pagehide", () => { try { navigator.sendBeacon(`/api/bye?client=${CLIENT}&token=${encodeURIComponent(helper.token)}`, new Blob([])); } catch (e) { /* closing */ } });
} else if (matchMedia("(pointer: coarse)").matches) {
  $("welcomeText").textContent = "Choose a video from your phone. Then pick the part you're learning, and it loops until you stop it.";
}
if (!helper.on && "serviceWorker" in navigator && (location.protocol === "https:" || new URLSearchParams(location.search).has("sw"))) navigator.serviceWorker.register("sw.js").catch(() => {});
window.LoopBench = { S, get player() { return player; }, openVideo, tl, Lib };      // for the tests
