// Things scripts put on the screen (text, buttons, bars, timers), and sounds that keep playing.
// The script host keeps a record of each; they're saved in the room as ui/{id} = JSON, and every
// player's game draws the ones meant for them. Text is always shown as plain text.
import * as THREE from "three";
import { el } from "./common.js";
import { safeColor } from "./defaults.js";
import { loop, LOOP_NAMES } from "./sounds.js";

export const PLACES = ["topleft", "top", "topright", "left", "center", "right", "bottomleft", "bottom", "bottomright"];
const MAX_THINGS = 200, SEND_EVERY = 0.1;
const fin = (v, lo, hi, d) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d);

// record: { k: kind, to: null | [uids] | "team id", at: place | [x%, y%], txt, c, bg, ts, w, h, hide,
//           v, m (bar), end | left (timer: server seconds), n, p, vol, pit (sound: name, part id) }
export function createScriptUi({ room, me, hudRoot, camera, partById, myTeamId, onPress }) {
  const recs = new Map();   // id → record
  const drawn = new Map();  // id → { el, ... } on our screen
  const clock = () => (room ? room.serverTime() : performance.now() / 1000);
  const root = el("div", { class: "sgui" });
  const spots = Object.fromEntries(PLACES.map((p) => [p, el("div", { class: `sgui-spot sgui-${p}` })]));
  root.append(...Object.values(spots));
  hudRoot.append(root);
  let host = false, timer = 0;
  const dirty = new Set();

  const forMe = (r) => r.to == null || (Array.isArray(r.to) ? r.to.includes(me) : r.to === myTeamId());
  const mmss = (s) => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const leftOf = (r) => (r.end != null ? Math.max(0, r.end - clock()) : r.left || 0);

  function erase(id) {
    const d = drawn.get(id);
    if (!d) return;
    d.el?.remove();
    d.sound?.stop();
    drawn.delete(id);
  }
  function draw(id) {
    const r = recs.get(id);
    if (!r || r.hide || !forMe(r)) { erase(id); return; }
    let d = drawn.get(id);
    if (r.k === "sound") {
      if (d && d.name !== r.n) { erase(id); d = null; }
      if (!d) drawn.set(id, { name: r.n, sound: loop(r.n) });
      return;
    }
    if (!d) {
      const node = el(r.k === "button" ? "button" : "div", { class: `sgui-item sgui-${r.k}` });
      d = { el: node, label: el("span", { class: "sgui-label" }) };
      if (r.k === "bar") node.append(d.fill = el("div", { class: "sgui-fill" }));
      node.append(d.label);
      if (r.k === "button") {
        let last = 0;
        node.type = "button";
        node.addEventListener("click", () => { node.blur(); if (performance.now() - last < 120) return; last = performance.now(); onPress(id); });
      }
      drawn.set(id, d);
    }
    const s = d.el.style;
    const free = Array.isArray(r.at);
    const parent = free ? root : spots[r.at] || spots.top;
    if (d.el.parentNode !== parent) parent.append(d.el);
    d.el.classList.toggle("free", free);
    s.left = free ? `${fin(r.at[0], 0, 100, 50)}%` : "";
    s.top = free ? `${fin(r.at[1], 0, 100, 50)}%` : "";
    s.order = Math.round(fin(r.o, -1000, 1000, 0));
    s.color = r.c ? safeColor(r.c, "#ffffff") : "";
    if (r.k === "bar") { d.fill.style.background = safeColor(r.c, "#3fb950"); s.color = ""; }
    s.background = r.bg === "none" ? "none" : r.bg ? safeColor(r.bg, "#16181e") : "";
    s.boxShadow = r.bg === "none" ? "none" : "";
    s.fontSize = `${fin(r.ts, 8, 96, r.k === "bar" ? 13 : 18)}px`;
    s.width = r.w ? `${fin(r.w, 10, 1200, 200)}px` : "";
    s.height = r.h ? `${fin(r.h, 6, 800, 40)}px` : "";
    if (r.k === "bar") d.fill.style.width = `${fin((100 * r.v) / (r.m || 1), 0, 100, 0)}%`;
    writeText(d, r);
  }
  function writeText(d, r) {
    const text = String(r.txt ?? "").slice(0, 500);
    const t = r.k === "timer" ? (text ? `${text} ${mmss(leftOf(r))}` : mmss(leftOf(r))) : text;
    if (d.text !== t) { d.text = t; d.label.textContent = t; }
  }

  if (room) {
    room.watchList("ui", (id, v) => {
      if (host || typeof v !== "string") return;
      try { const r = JSON.parse(v); if (r && typeof r === "object") { recs.set(id, r); draw(id); } } catch { /* ignore */ }
    }, (id) => { if (host) return; recs.delete(id); erase(id); });
  }

  // How loud something is from where we are: { volume, pan }.
  const v = new THREE.Vector3(), side = new THREE.Vector3();
  function hear(pos, volume) {
    if (!pos) return { volume, pan: 0 };
    v.set(...pos).sub(camera.position);
    const d = v.length();
    const pan = d > 1 ? v.normalize().dot(side.set(1, 0, 0).applyQuaternion(camera.quaternion)) * 0.7 : 0;
    return { volume: d > 300 ? 0 : volume / (1 + (d / 35) ** 2), pan };
  }

  let team = null, tick = 0;
  function update(dt, isHost, listBox) {
    host = isHost;
    if (myTeamId() !== team) { team = myTeamId(); for (const id of recs.keys()) draw(id); }
    for (const [id, d] of drawn) {
      const r = recs.get(id);
      if (!r) { erase(id); continue; }
      if (r.k === "timer") writeText(d, r);
      if (d.sound) {
        const p = r.p ? partById(r.p) : null;
        const h = r.p && (!p || p.gone || p.entry.removed) ? { volume: 0, pan: 0 } : hear(p?.pos, fin(r.vol, 0, 2, 1));
        d.sound.set(h.volume, r.pit, h.pan);
      }
    }
    if ((tick += dt) > 0.3) { tick = 0; spots.topright.style.top = listBox && !listBox.hidden ? `${listBox.offsetTop + listBox.offsetHeight + 8}px` : ""; }
    if (host && (timer += dt) > SEND_EVERY) { timer = 0; flush(); }
  }
  function flush() {
    if (room && dirty.size) {
      const out = {};
      for (const id of dirty) out[`ui/${id}`] = recs.has(id) ? JSON.stringify(recs.get(id)) : null;
      room.write(out);
    }
    dirty.clear();
  }

  return {
    update, hear, clock, leftOf, recs,
    full: () => recs.size >= MAX_THINGS, max: MAX_THINGS,
    add(rec) { const id = "u" + Math.random().toString(36).slice(2, 10); recs.set(id, rec); dirty.add(id); draw(id); return id; },
    change(id) { if (recs.has(id)) { dirty.add(id); draw(id); } },
    remove(id) { recs.delete(id); dirty.add(id); erase(id); },
    // Scripts (re)start: nothing of theirs is on screen.
    clear() { for (const id of [...drawn.keys()]) erase(id); recs.clear(); dirty.clear(); room?.write({ ui: null }); },
    dispose() { for (const id of [...drawn.keys()]) erase(id); root.remove(); },
  };
}
export { LOOP_NAMES };
