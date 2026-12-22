// save() and load() for scripts: a little box of data for each player in each game.
//
// Everyone brings their own box: when you join, your game reads it from the database and puts it in
// the room (saves/{uid} = { r: true, d: { key: JSON } }). The script host reads and changes it there,
// and your game writes the changes back to the database. So nobody can touch your saves in other games.
const STORE_EVERY = 6000;  // ms between database writes
export const MAX_KEYS = 100, MAX_VALUE = 4000, MAX_TOTAL = 40000;

// store: { read() → { key: json } , write(data) } for our own box; backup: a localStorage key.
export function createSaves({ room, me, store, backup, enabled, onError }) {
  const boxes = new Map(); // uid → { ready, failed, d: { key: json } }
  if (!enabled) return { box: () => null, set() {}, flush() {}, dispose() {}, enabled: false };

  // ── Our own box ──
  let mine = null, storeTimer = null, lastStore = 0, unsaved = false;
  const keep = () => { try { localStorage.setItem(backup, JSON.stringify({ at: Date.now(), d: mine })); } catch { /* full */ } };
  async function writeBack() {
    storeTimer = null;
    if (!unsaved || !mine) return;
    unsaved = false;
    lastStore = Date.now();
    try {
      await store.write(mine);
      if (!unsaved) try { localStorage.removeItem(backup); } catch { /* ignore */ }
    } catch (err) {
      console.warn("Couldn't store saves:", err);
      onError?.("Couldn't store a player's saves in the database. Are the newest Firestore rules published?");
    }
  }
  function changed() {
    unsaved = true;
    keep(); // if the page closes before it's stored, the next visit picks it up from here
    if (!storeTimer) storeTimer = setTimeout(writeBack, Math.max(0, lastStore + STORE_EVERY - Date.now()));
  }
  const onHide = () => { if (document.visibilityState === "hidden") writeBack(); };
  document.addEventListener("visibilitychange", onHide);

  (async () => {
    let d = null;
    try {
      const got = await store.read(); // { d, at }
      d = got.d;
      const b = JSON.parse(localStorage.getItem(backup) || "null");
      if (b?.d && b.at > (got.at || 0)) { d = b.d; unsaved = true; }
    } catch (err) { console.warn("Couldn't read saves:", err); }
    mine = d || {};
    if (!room) { boxes.set(me, { ready: !!d, failed: !d, d: mine }); return; }
    await room.roomReady;
    room.removeOnLeave(`saves/${me}`);
    const publish = () => room.write({ [`saves/${me}`]: d ? { r: true, ...(Object.keys(mine).length ? { d: mine } : {}) } : { r: false } });
    await publish();
    room.onReconnect(publish);
    if (unsaved) changed();
  })();

  const clean = (d) => {
    const out = {};
    for (const [k, v] of Object.entries(d && typeof d === "object" ? d : {}).slice(0, MAX_KEYS)) if (typeof v === "string" && v.length <= MAX_VALUE) out[k] = v;
    return out;
  };
  if (room) {
    room.watchList("saves", (uid, v) => {
      if (typeof v?.r !== "boolean") return;
      const d = clean(v.d);
      boxes.set(uid, { ready: v.r, failed: !v.r, d: Object.fromEntries(Object.entries({ ...d, ...(queue.get(uid) || {}) }).filter(([, x]) => x != null)) });
      if (uid === me && v.r && mine && JSON.stringify(sorted(d)) !== JSON.stringify(sorted(mine))) { mine = d; changed(); }
    }, (uid) => boxes.delete(uid));
  }

  // ── For the script host ──
  const queue = new Map(); // uid → { key: json or null } not sent yet
  let timer = 0;
  function set(uid, key, json) {
    const b = boxes.get(uid);
    if (!b?.ready) return;
    if (json == null) delete b.d[key]; else b.d[key] = json;
    if (!room) { mine = b.d; changed(); return; }
    if (!queue.has(uid)) queue.set(uid, {});
    queue.get(uid)[key] = json ?? null;
  }
  function flush(dt) {
    if ((timer += dt) < 0.4 || !queue.size) return;
    timer = 0;
    const out = {};
    for (const [uid, q] of queue) if (boxes.has(uid)) for (const [k, v] of Object.entries(q)) out[`saves/${uid}/d/${k}`] = v;
    queue.clear();
    if (Object.keys(out).length) room.write(out);
  }
  return {
    enabled: true, box: (uid) => boxes.get(uid) || null, set, flush,
    dispose() { document.removeEventListener("visibilitychange", onHide); clearTimeout(storeTimer); writeBack(); },
  };
}
const sorted = (d) => Object.fromEntries(Object.entries(d).filter(([, v]) => v != null).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
