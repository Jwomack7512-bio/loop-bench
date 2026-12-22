// Runs the browser tests in headless Edge (or Chrome).
//   node tests/run.js                 everything
//   node tests/run.js steps loop      just these
// Tests that check behaviour run side by side; ones that measure time run alone afterwards,
// so that they aren't slowed down by the others. Each test has its own address, and so its own storage.
"use strict";
const { spawn, spawnSync } = require("child_process");
const fs = require("fs"), http = require("http"), os = require("os"), path = require("path");
const ROOT = path.dirname(__dirname);
const exe = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((p) => fs.existsSync(p));
if (!exe) { console.error("No Edge or Chrome found"); process.exit(2); }

const all = fs.readdirSync(__dirname).filter((f) => /^t_.*\.js$/.test(f)).map((f) => f.slice(2, -3));
const args = process.argv.slice(2);
const pick = args.filter((a) => !a.startsWith("--"));
const names = pick.length ? pick : all;
const AT_ONCE = 3, LIMIT = 90e3;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".mp4": "video/mp4", ".webm": "video/webm", ".webmanifest": "application/manifest+json", ".png": "image/png" };

let unplugged = false;
const server = http.createServer((req, res) => {
  let rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
  // the app a second time under its own address, which the offline test can unplug
  if (rel === "/unplug") { unplugged = true; return res.end("ok"); }
  if (rel.startsWith("/phone/")) { if (unplugged) return res.destroy(); rel = "/app/" + (rel.slice(7) || "index.html"); }
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
  const size = fs.statSync(file).size, type = MIME[path.extname(file)] || "application/octet-stream";
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
  const a = m ? +m[1] : 0, b = m && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  const head = { "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": b - a + 1, "Cache-Control": "no-store" };
  if (m) head["Content-Range"] = `bytes ${a}-${b}/${size}`;
  res.writeHead(m ? 206 : 200, head);
  fs.createReadStream(file, { start: a, end: b }).on("error", () => res.destroy()).pipe(res);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let port = 0, proc = null, profile = "";
async function startBrowser() {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "lb-test-"));
  proc = spawn(exe, ["--headless=new", "--no-first-run", "--no-default-browser-check", "--mute-audio", "--disable-sync", "--disable-extensions",
    "--disable-component-update", "--edge-skip-compat-layer-relaunch",
    // each test is its own page: none of them may be put to sleep for being in the background
    "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-background-networking", "--autoplay-policy=no-user-gesture-required",
    "--window-size=1280,800", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" });
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 300 && !port; i++) { await sleep(150); try { port = +fs.readFileSync(portFile, "utf8").split("\n")[0]; } catch (e) { /* not yet */ } }
  if (!port) throw new Error("the browser didn't start");
}
async function stopBrowser() {
  if (!proc) return;
  // ask it to quit, so that all its processes go; make sure if it doesn't
  const gone = new Promise((r) => (proc.exitCode !== null ? r(true) : proc.once("exit", () => r(true))));
  try {
    const ws = new WebSocket((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
  } catch (e) { /* it isn't answering */ }
  if (!(await Promise.race([gone, sleep(5000)]))) spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
  proc = null;
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.log("(couldn't remove " + profile + ")"); }
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => stopBrowser().finally(() => process.exit(1)));

async function runOne(name) {
  const t0 = Date.now();
  let ws = null, page = null;
  try {
    page = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let id = 0; const wait = new Map(), errors = [], shots = [];
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id) { const w = wait.get(d.id); wait.delete(d.id); w && w(d.result || {}); }
      else if (d.method === "Page.screencastFrame") { shots.push(d.params.data); send("Page.screencastFrameAck", { sessionId: d.params.sessionId }); }
      else if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    };
    const send = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.navigate", { url: `http://${name.replace("_", "-")}.localhost:${server.address().port}/tests/page.html?t=${name}` });
    let out = null, casting = false;
    while (Date.now() - t0 < LIMIT && !out) {
      await sleep(casting ? 60 : 150);
      const cap = (await send("Runtime.evaluate", { expression: "!!window.__cap", returnByValue: true })).result?.value;
      if (cap && !casting) {
        shots.length = 0; casting = true;
        await send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 640, maxHeight: 400, everyNthFrame: 1 });
        await send("Runtime.evaluate", { expression: "window.__capOn = true" });
      } else if (!cap && casting) {
        casting = false;
        await send("Page.stopScreencast");
        await send("Runtime.evaluate", { expression: `window.__shots = ${JSON.stringify(shots)}; window.__capOn = false` });
      }
      const v = (await send("Runtime.evaluate", { expression: "window.__done ? JSON.stringify(window.__out) : ''", returnByValue: true })).result;
      if (v && v.value) out = JSON.parse(v.value);
    }
    if (!out) {
      const v = (await send("Runtime.evaluate", { expression: "JSON.stringify(window.__out || null)", returnByValue: true })).result;
      out = JSON.parse((v && v.value) || "null") || { lines: [] };
      out.fail = (out.fail || 0) + 1; out.lines.push("FAIL  ran out of time");
    }
    // keep pictures that couldn't be read, to look at
    const odd = JSON.parse((await send("Runtime.evaluate", { expression: "JSON.stringify((window.__odd || []).slice(0, 6))", returnByValue: true })).result?.value || "[]");
    for (const o of odd) { const f = path.join(os.tmpdir(), `lb-odd-${name}-${o.nr}.jpg`); fs.writeFileSync(f, Buffer.from(o.img, "base64")); out.lines.push(`      unreadable capture ${o.nr} of ${o.of}: ${f}`); }
    for (const e of errors) { out.fail++; out.lines.push("FAIL  page error: " + e); }
    out.secs = (Date.now() - t0) / 1000;
    return out;
  } catch (e) {
    return { fail: 1, pass: 0, lines: ["FAIL  " + (e.stack || e)], secs: (Date.now() - t0) / 1000 };
  } finally {
    try { ws && ws.close(); } catch (e) { /* closed */ }
    if (page) await fetch(`http://127.0.0.1:${port}/json/close/${page.id}`).catch(() => {});
  }
}

server.listen(0, "127.0.0.1", async () => {
  let bad = 0;
  const report = (name, r) => { bad += r.fail; console.log(`\n== ${name}: ${r.pass || 0} passed, ${r.fail} failed (${r.secs.toFixed(1)} s)`); for (const l of r.lines) console.log("   " + l); };
  const timed = names.filter((n) => n.startsWith("time_")), rest = names.filter((n) => !n.startsWith("time_"));
  await startBrowser();
  // tests that record the screen are heavy: one of those at a time, next to the others
  const records = (n) => /onScreen\(|watchLoops\(/.test(fs.readFileSync(path.join(__dirname, `t_${n}.js`), "utf8"));
  const lane = async (queue) => { while (queue.length) { const n = queue.shift(); report(n, await runOne(n)); } };
  const light = rest.filter((n) => !records(n));
  await Promise.all([lane(rest.filter(records)), ...Array.from({ length: AT_ONCE - 1 }, () => lane(light))]);
  for (const n of timed) report(n, await runOne(n));
  console.log(bad ? `\n${bad} FAILED` : "\nALL PASSED");
  await stopBrowser();
  server.close(); server.closeAllConnections && server.closeAllConnections();
  process.exitCode = bad ? 1 : 0;
});
