/* Loop Bench — remembers your videos and their loops (IndexedDB, on this device only).
   videos: one record per video: its name, its loops, and where the video itself is
   blobs:  a copy of the video, only where the browser can't remember a link to the file (phones)
   kv:     small settings */
const DB = "loopbench", VERSION = 1, MAX = 60;
let dbp = null;

function db() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const rq = indexedDB.open(DB, VERSION);
    rq.onupgradeneeded = () => {
      const d = rq.result;
      d.createObjectStore("videos", { keyPath: "id" }); d.createObjectStore("blobs"); d.createObjectStore("kv");
    };
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => { dbp = null; reject(rq.error); };
    rq.onblocked = () => { dbp = null; reject(new Error("storage is busy in another Loop Bench window")); };
  });
  return dbp;
}
async function run(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    let out; const rq = fn(tx.objectStore(store));
    if (rq) rq.onsuccess = () => { out = rq.result; };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("not enough space"));
  });
}
export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const get = (id) => run("videos", "readonly", (s) => s.get(id));
export const put = (rec) => run("videos", "readwrite", (s) => s.put(rec));
export const getBlob = (id) => run("blobs", "readonly", (s) => s.get(id));
export const kvGet = (k) => run("kv", "readonly", (s) => s.get(k));
export const kvSet = (k, v) => run("kv", "readwrite", (s) => s.put(v, k));
export async function list() {
  return ((await run("videos", "readonly", (s) => s.getAll())) || []).sort((a, b) => (b.used || 0) - (a.used || 0));
}
export async function remove(id) {
  await run("videos", "readwrite", (s) => s.delete(id));
  await run("blobs", "readwrite", (s) => s.delete(id));
}
/** The record of a video opened before, found again by its name, size and date. */
export async function find(file) {
  return (await list()).find((r) => r.name === file.name && r.size === file.size && (!r.modified || !file.lastModified || r.modified === file.lastModified)) || null;
}
/** Keep a copy of the video if there's comfortably room for it, dropping the oldest copies first. */
export async function keepCopy(id, file) {
  try { if (navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* not available */ }
  for (;;) {
    let room = Infinity;
    try { const e = await navigator.storage.estimate(); room = (e.quota || 0) - (e.usage || 0); } catch (e) { /* unknown */ }
    if (file.size < room * 0.8) break;
    const old = (await list()).filter((r) => r.id !== id && r.source && r.source.type === "copy").pop();
    if (!old) return false;
    await run("blobs", "readwrite", (s) => s.delete(old.id));
    await put({ ...old, source: { type: "none" } });
  }
  await run("blobs", "readwrite", (s) => s.put(file, id));
  return true;
}
/** Forget the oldest videos that have no loops, then the oldest of all, past the limit. */
export async function prune(keep) {
  const all = await list();
  let extra = all.length - MAX;
  for (const r of [...all.filter((r) => !(r.loops || []).length).reverse(), ...all.filter((r) => (r.loops || []).length).reverse()]) {
    if (extra <= 0) break;
    if (r.id !== keep) { await remove(r.id); extra--; }
  }
}
