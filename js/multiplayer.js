// Multiplayer for one game: shows other players, sends ours, and handles chat.
//
// Realtime Database layout (see database.rules.json):
//   rooms/{gameId}/info/{uid}  { n: name, a: avatar colors }   — set once when you join
//   rooms/{gameId}/pos/{uid}   { x, y, z, r, m, j }             — ~8 times a second while you move
//   rooms/{gameId}/chat/{id}   { u: uid, n: name, m: text, t: time }
//   online/{gameId}/{uid}      true                            — for "N playing" on the games list
//   rooms/{gameId}/tools/{id}  { h: uid } held, or { x, y, z } dropped, or absent = at its spot
//   rooms/{gameId}/hits/{uid}/{id}  { f, n, w, d, t }          — damage sent to a player
//   rooms/{gameId}/feed/{id}   { k, v, w, t }                  — "killer took out victim" messages
//   rooms/{gameId}/objs/{id}   { o: owner, x,y,z, qx..qw, vx.., ax.., s }  — loose objects (see net-physics.js)
// Everything of yours is removed automatically when you leave or lose connection.
import * as THREE from "three";
import {
  rtdb, ref, set, get, update as dbUpdate, remove, push, onValue, onChildAdded, onChildChanged, onChildRemoved,
  onDisconnect, serverTimestamp, query, limitToLast, cleanChatText, runTransaction,
} from "./realtime.js";
import { TOOLS, spawnTracer, toolTip } from "./tools.js";
import { el } from "./common.js";
import { buildAvatar, shatter } from "./avatar-model.js";
import { BODY_PARTS, cleanAvatar, safeColor } from "./defaults.js";

const SEND_EVERY = 0.125;     // seconds between position updates
const LABEL_RANGE = 150;      // hide name tags further away than this
const BUBBLE_TIME = 6000;     // ms a chat bubble stays over someone's head

const WELD_ID = /^[a-z0-9]{1,20}$/;
const r2 = (n) => Math.round(n * 100) / 100;
const r3 = (n) => Math.round(n * 1000) / 1000;
const num = (v, lim = 100000) => (Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0);
const avatarString = (a) => BODY_PARTS.map(([k]) => a[k]).join("");
function parseAvatarString(s) {
  const out = {};
  BODY_PARTS.forEach(([k], i) => { out[k] = safeColor(String(s || "").slice(i * 7, i * 7 + 7)); });
  return cleanAvatar(out);
}

// cosmeticsOf(uid) → Promise<{hat, face}>: looked up from Firestore, so nobody can fake what they wear.
export function joinRoom({ gameId, profile, scene, camera, canvas, labels, cosmeticsOf, onChat, onChatRemoved, onPeople, onJoinLeave, onStatus, onFeed }) {
  const uid = profile.uid;
  const base = `rooms/${gameId}`;
  const infoRef = ref(rtdb, `${base}/info/${uid}`);
  const posRef = ref(rtdb, `${base}/pos/${uid}`);
  const onlineRef = ref(rtdb, `online/${gameId}/${uid}`);
  const stops = [];
  const remotes = new Map();
  let offset = 0, connected = false, player = null, everConnected = false;
  let sendTimer = 0, lastSent = null;
  const mineToRemove = []; // room data of ours that goes away when we leave
  const onBack = [];       // run after reconnecting

  const serverNow = () => Date.now() + offset;

  // ── Our presence ──
  stops.push(onValue(ref(rtdb, ".info/serverTimeOffset"), (s) => { offset = s.val() || 0; }));
  // Firebase reports "not connected" first, then "connected" a moment later, so only treat
  // "not connected" as a problem after we've been connected, or if it takes too long.
  const giveUp = setTimeout(() => { if (!everConnected) onStatus?.("offline"); }, 10000);
  stops.push(() => clearTimeout(giveUp));
  stops.push(onValue(ref(rtdb, ".info/connected"), async (snap) => {
    connected = snap.val() === true;
    if (!connected) { if (everConnected) onStatus?.("reconnecting"); return; }
    try {
      // Register clean-up first, so we never leave a ghost behind.
      await onDisconnect(infoRef).remove();
      await onDisconnect(posRef).remove();
      await onDisconnect(onlineRef).remove();
      await set(infoRef, { n: profile.username, a: avatarString(profile.avatar), j: serverTimestamp() });
      await set(onlineRef, true);
      lastSent = null;
      // Back after a short disconnect: the server cleaned up after us, so put our things back.
      if (everConnected) {
        for (const r of mineToRemove) onDisconnect(r).remove().catch(() => {});
        for (const f of onBack) f();
      }
      everConnected = true;
      onStatus?.("online");
      peopleChanged();
    } catch (err) {
      console.warn("Multiplayer unavailable:", err);
      connected = false;
      onStatus?.("error", err);
    }
  }));

  // ── Other players ──
  const labelV = new THREE.Vector3();
  function ensureRemote(id) {
    let r = remotes.get(id);
    if (r) return r;
    const avatar = buildAvatar({});
    avatar.group.visible = false; // until we know where they are
    scene.add(avatar.group);
    const tag = el("div", { class: "name-tag" });
    const bubble = el("div", { class: "bubble" });
    const hpBar = el("div", { class: "hp-mini" }, el("div"));
    labels.append(tag, bubble, hpBar);
    r = {
      id, avatar, tag, bubble, hpBar, name: "", has: false,
      pos: new THREE.Vector3(), target: new THREE.Vector3(), vel: new THREE.Vector3(),
      facing: 0, targetFacing: 0, moving: 0, air: 0, lastAt: 0, phase: 0, walk: 0, bubbleUntil: 0,
      tool: "", actions: null, hp: 100, dead: false,
    };
    remotes.set(id, r);
    return r;
  }
  function setInfo(id, v) {
    const r = ensureRemote(id);
    r.name = cleanChatText(v?.n, 20) || "?";
    r.joined = Number.isFinite(v?.j) ? v.j : null; // when they joined (server clock): picks the script host
    r.tag.textContent = r.name;
    const colors = parseAvatarString(v?.a);
    for (const [k] of BODY_PARTS) r.avatar.setColor(k, colors[k]);
    if (cosmeticsOf) cosmeticsOf(id).then((c) => { if (remotes.get(id) === r) r.avatar.setCosmetics(c); }).catch(() => {});
    peopleChanged();
  }
  function setPos(id, v) {
    if (!v) return;
    const r = ensureRemote(id);
    const now = performance.now();
    const t = new THREE.Vector3(num(v.x), num(v.y), num(v.z));
    if (!r.has || t.distanceTo(r.target) > 30) { // first sighting or a teleport/respawn: jump there
      r.pos.copy(t);
      r.vel.set(0, 0, 0);
      r.has = true;
      r.avatar.group.visible = true;
    } else {
      const dt = (now - r.lastAt) / 1000;
      if (dt > 0.02 && dt < 1) r.vel.copy(t).sub(r.target).divideScalar(dt).clampLength(0, 200);
    }
    r.target.copy(t);
    r.lastAt = now;
    r.targetFacing = num(v.r, 100);
    r.moving = v.m ? 1 : 0;
    r.air = v.j ? 1 : 0;
    // Tools / health / death
    r.tool = TOOLS[v.t] ? v.t : "";
    r.avatar.setHeld(r.tool || null);
    r.hp = Math.max(0, Math.min(100, num(v.h ?? 100)));
    const dead = v.d === 1;
    if (dead && !r.dead) shatter(r.avatar, scene);
    if (!dead && r.dead) { r.avatar.group.visible = true; r.pos.copy(t); }
    r.dead = dead;
    r.sitting = v.s === 1;
    r.pack = typeof v.k === "string" ? v.k.split(",").filter((x) => TOOLS[x]).slice(0, 9) : [];
    const c = num(v.c);
    if (r.actions !== null && c !== r.actions && !dead && r.tool) {
      const kind = TOOLS[r.tool].kind;
      if (kind === "launcher") r.avatar.recoil(); // the rocket itself arrives separately
      else if (kind === "gun") {
        r.avatar.recoil();
        r.avatar.group.updateMatrixWorld(true);
        spawnTracer(scene, toolTip(r.avatar, r.tool), new THREE.Vector3(num(v.ax), num(v.ay), num(v.az)));
      } else r.avatar.swing();
    }
    r.actions = c;
  }
  function removeRemote(id) {
    const r = remotes.get(id);
    if (!r) return;
    scene.remove(r.avatar.group);
    r.tag.remove();
    r.bubble.remove();
    r.hpBar.remove();
    remotes.delete(id);
    peopleChanged();
  }
  function peopleChanged() {
    const names = [profile.username, ...[...remotes.values()].map((r) => r.name).filter(Boolean)];
    onPeople?.(names);
  }

  const infoList = ref(rtdb, `${base}/info`);
  const posList = ref(rtdb, `${base}/pos`);
  // Only announce people who arrive after us, not the ones already here.
  const alreadyHere = get(infoList).then((s) => new Set(Object.keys(s.val() || {}))).catch(() => new Set());
  // First one into an empty game: put loose objects and dropped tools back where the game has them.
  const knownHere = new Set(); // who was here when we arrived (until their details load)
  const roomReady = alreadyHere.then(async (set) => {
    for (const u of set) if (u !== uid) knownHere.add(u);
    if (knownHere.size) return;
    await Promise.all(["objs", "tools", "rockets", "broken", "seats", "sp", "sev", "cmd", "clones", "gone", "joints", "board", "ui", "saves", "npcs", "npos"].map((k) => remove(ref(rtdb, `${base}/${k}`)).catch(() => {})));
  });
  stops.push(onChildAdded(infoList, (s) => {
    if (s.key === uid) return;
    setInfo(s.key, s.val());
    alreadyHere.then((set) => { if (!set.has(s.key) && remotes.has(s.key)) onJoinLeave?.(remotes.get(s.key).name, true); });
  }));
  stops.push(onChildChanged(infoList, (s) => { if (s.key !== uid) setInfo(s.key, s.val()); }));
  stops.push(onChildRemoved(infoList, (s) => {
    if (s.key === uid) return;
    knownHere.delete(s.key);
    const name = remotes.get(s.key)?.name;
    removeRemote(s.key);
    if (name) onJoinLeave?.(name, false);
  }));
  stops.push(onChildAdded(posList, (s) => { if (s.key !== uid) setPos(s.key, s.val()); }));
  stops.push(onChildChanged(posList, (s) => { if (s.key !== uid) setPos(s.key, s.val()); }));

  // ── Chat ──
  const selfBubble = el("div", { class: "bubble" });
  labels.append(selfBubble);
  let selfBubbleUntil = 0;
  const chatQuery = query(ref(rtdb, `${base}/chat`), limitToLast(50));
  stops.push(onChildAdded(chatQuery, (s) => {
    const v = s.val() || {};
    const msg = {
      id: s.key,
      uid: String(v.u || ""),
      name: cleanChatText(v.n, 20) || "?",
      text: cleanChatText(v.m),
      t: num(v.t, 1e15),
    };
    if (!msg.text) return;
    onChat?.(msg);
    if (msg.t > serverNow() - 8000) { // fresh message: show a bubble over the sender
      if (msg.uid === uid) { selfBubble.textContent = msg.text; selfBubbleUntil = performance.now() + BUBBLE_TIME; }
      else if (remotes.has(msg.uid)) {
        const r = remotes.get(msg.uid);
        r.bubble.textContent = msg.text;
        r.bubbleUntil = performance.now() + BUBBLE_TIME;
      }
    }
  }));
  stops.push(onChildRemoved(chatQuery, (s) => onChatRemoved?.(s.key)));

  let lastChatAt = 0;
  async function sendChat(raw) {
    const text = cleanChatText(raw);
    if (!text) return { ok: false, reason: "empty" };
    if (performance.now() - lastChatAt < 1100) return { ok: false, reason: "fast" };
    lastChatAt = performance.now();
    const key = push(ref(rtdb, `${base}/chat`)).key;
    try {
      // Both writes happen together; the database rules use lastChat to allow 1 message per second.
      await dbUpdate(ref(rtdb), {
        [`${base}/chat/${key}`]: { u: uid, n: profile.username, m: text, t: serverTimestamp() },
        [`lastChat/${uid}`]: serverTimestamp(),
      });
      return { ok: true };
    } catch (err) {
      console.warn("Chat send failed:", err);
      return { ok: false, reason: "denied" };
    }
  }
  const deleteChat = (id) => remove(ref(rtdb, `${base}/chat/${id}`));

  // ── Every frame ──
  function sendPosition(dt) {
    sendTimer += dt;
    if (!connected || !player || sendTimer < SEND_EVERY) return;
    sendTimer = 0;
    const p = player.pos;
    const state = { x: r2(p.x), y: r2(p.y), z: r2(p.z), r: r2(player.facing), m: player.moving ? 1 : 0, j: player.grounded ? 0 : 1, ...(localState?.() || {}) };
    const key = JSON.stringify(state);
    if (key === lastSent) return; // standing still: send nothing
    lastSent = key;
    set(posRef, state).catch(() => {});
  }

  function placeLabel(elm, worldPos, height) {
    labelV.copy(worldPos);
    labelV.y += height;
    const far = camera.position.distanceTo(labelV) > LABEL_RANGE;
    labelV.project(camera);
    const show = !far && labelV.z < 1;
    elm.style.visibility = show ? "visible" : "hidden";
    if (!show) return;
    const x = ((labelV.x + 1) / 2) * canvas.clientWidth;
    const y = ((1 - labelV.y) / 2) * canvas.clientHeight;
    elm.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
  }

  function update(dt) {
    sendPosition(dt);
    const now = performance.now();
    for (const r of remotes.values()) {
      if (!r.has) continue;
      // Aim a little ahead along their last known velocity, then ease toward it: smooth at 8 updates/sec.
      const ahead = r.moving || r.air ? Math.min((now - r.lastAt) / 1000, 0.2) : 0;
      const goal = r.target.clone().addScaledVector(r.vel, ahead);
      r.pos.lerp(goal, Math.min(1, dt * 14));
      let d = r.targetFacing - r.facing;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      r.facing += d * Math.min(1, dt * 12);
      r.walk += ((r.moving && !r.air ? 1 : 0) - r.walk) * Math.min(1, dt * 10);
      r.phase += dt * 11;
      r.avatar.group.position.copy(r.pos);
      r.avatar.group.rotation.y = r.facing;
      if (!r.dead) r.avatar.animate(r.phase, r.sitting ? 0 : r.walk, !r.sitting && r.air && r.vel.y > 5, r.sitting);
      placeLabel(r.tag, r.pos, 6.3);
      const showHp = !r.dead && r.hp < 100;
      r.hpBar.style.visibility = showHp ? "visible" : "hidden";
      if (showHp) {
        placeLabel(r.hpBar, r.pos, 5.75);
        r.hpBar.firstChild.style.width = `${r.hp}%`;
        r.hpBar.firstChild.style.background = r.hp > 50 ? "#3fb950" : r.hp > 25 ? "#f5c518" : "#e5484d";
      }
      const talking = now < r.bubbleUntil;
      r.bubble.classList.toggle("show", talking);
      if (talking) placeLabel(r.bubble, r.pos, 7.6);
    }
    const selfTalking = now < selfBubbleUntil && player;
    selfBubble.classList.toggle("show", !!selfTalking);
    if (selfTalking) placeLabel(selfBubble, player.pos, 6.6);
  }

  function leave() {
    for (const stop of stops) stop();
    remove(infoRef).catch(() => {});
    remove(posRef).catch(() => {});
    remove(onlineRef).catch(() => {});
    for (const r of mineToRemove) remove(r).catch(() => {});
    for (const id of [...remotes.keys()]) removeRemote(id);
    selfBubble.remove();
  }

  // ── Tools, hits, kill feed ──
  let localState = null;
  const toolsRef = (id) => ref(rtdb, `${base}/tools/${id}`);
  function watchTools(cb) {
    stops.push(onValue(ref(rtdb, `${base}/tools`), (s) => cb(s.val() || {}), () => {}));
  }
  // Grab a pickup. Only works if nobody (who's still here) holds it.
  async function claimTool(id) {
    const r = toolsRef(id);
    const res = await runTransaction(r, (cur) => {
      if (cur && cur.h && cur.h !== uid && remotes.has(cur.h)) return; // someone has it: give up
      return { h: uid, ...(cur?.k ? { k: cur.k } : {}) }; // (k: a weapon an NPC dropped)
    });
    if (!res.committed || res.snapshot.val()?.h !== uid) return false;
    await onDisconnect(r).remove(); // if we leave, it goes back to its spot
    return true;
  }
  async function dropTool(id, at, k = null) {
    const r = toolsRef(id);
    await onDisconnect(r).cancel();
    if (at) await set(r, { x: r2(at[0]), y: r2(at[1]), z: r2(at[2]), ...(k ? { k } : {}) });
    else await remove(r);
  }
  function hitboxes() {
    const out = [];
    for (const r of remotes.values()) {
      if (!r.has || r.dead) continue;
      const p = r.pos;
      out.push({
        uid: r.id, name: r.name, pos: p.clone(), headY: p.y + 4,
        box: new THREE.Box3(new THREE.Vector3(p.x - 1.1, p.y, p.z - 1.1), new THREE.Vector3(p.x + 1.1, p.y + 5.3, p.z + 1.1)),
      });
    }
    return out;
  }
  // Damage goes straight to the victim's inbox; the database rules check the numbers and the rate.
  function sendHit(victim, d, w) {
    const key = push(ref(rtdb, `${base}/hits/${victim}`)).key;
    return dbUpdate(ref(rtdb), {
      [`${base}/hits/${victim}/${key}`]: { f: uid, n: profile.username, w, d, t: serverTimestamp() },
      [`lastHit/${uid}`]: serverTimestamp(),
    });
  }
  function onHit(cb) {
    const inbox = `${base}/hits/${uid}`;
    remove(ref(rtdb, inbox)).catch(() => {}).finally(() => { // ignore anything left from before
      const seen = new Set();
      stops.push(onChildAdded(ref(rtdb, inbox), (s) => {
        if (seen.has(s.key)) return; // never count the same hit twice
        seen.add(s.key);
        const v = s.val() || {};
        remove(ref(rtdb, `${inbox}/${s.key}`)).catch(() => {});
        if (v.f === uid) return;
        cb({ from: String(v.f || ""), n: cleanChatText(v.n, 20) || "Someone", w: TOOLS[v.w] ? v.w : "", d: num(v.d, 1000) });
      }));
    });
  }
  function postFeed(killerName, weapon) {
    return set(push(ref(rtdb, `${base}/feed`)), { k: String(killerName).slice(0, 20), v: profile.username, w: weapon, t: serverTimestamp() });
  }
  stops.push(onChildAdded(query(ref(rtdb, `${base}/feed`), limitToLast(5)), (s) => {
    const v = s.val() || {};
    if (!(num(v.t, 1e15) > serverNow() - 10000)) return; // only fresh ones
    onFeed?.({ killer: cleanChatText(v.k, 20) || "?", victim: cleanChatText(v.v, 20) || "?", weapon: TOOLS[v.w] ? v.w : "" });
  }));

  // ── Loose objects ──
  // Everyone here, by uid; the "host" (lowest uid) looks after objects nobody else owns.
  const isPresent = (u) => u === uid || remotes.has(u) || knownHere.has(u);
  const hostUid = () => [...new Set([uid, ...knownHere, ...[...remotes.values()].filter((r) => r.name).map((r) => r.id)])].sort()[0];
  function watchObjects(cb) {
    roomReady.then(() => {
      const objs = ref(rtdb, `${base}/objs`);
      stops.push(onChildAdded(objs, (s) => cb(s.key, s.val())));
      stops.push(onChildChanged(objs, (s) => cb(s.key, s.val())));
      stops.push(onChildRemoved(objs, (s) => cb(s.key, null)));
    });
  }
  // ── Seats: one person each ──
  const seatHolders = new Map(); // seat part id → uid
  stops.push(onValue(ref(rtdb, `${base}/seats`), (s) => {
    seatHolders.clear();
    for (const [id, v] of Object.entries(s.val() || {})) if (typeof v?.h === "string") seatHolders.set(id, v.h);
  }, () => {}));
  const seats = {
    taken: (id) => { const h = seatHolders.get(id); return !!h && h !== uid && remotes.has(h); },
    holder: (id) => { const h = seatHolders.get(id); return h && (h === uid || remotes.has(h)) ? h : null; },
    async claim(id) {
      const r = ref(rtdb, `${base}/seats/${id}`);
      const res = await runTransaction(r, (cur) => {
        if (cur && cur.h && cur.h !== uid && remotes.has(cur.h)) return; // someone's sitting there
        return { h: uid };
      });
      if (!res.committed || res.snapshot.val()?.h !== uid) return false;
      await onDisconnect(r).remove();
      return true;
    },
    release(id) {
      const r = ref(rtdb, `${base}/seats/${id}`);
      if (seatHolders.get(id) !== uid) return; // not ours (any more)
      seatHolders.delete(id);
      onDisconnect(r).cancel().catch(() => {});
      remove(r).catch(() => {});
    },
  };

  // ── Rockets and explosions ──
  // The shooter writes the rocket when it's fired (everyone draws it flying), then adds where it
  // blew up and which welds broke. Each player works out their own damage and knockback from that.
  function fireRocket(o, d, credit = null) {
    const r = push(ref(rtdb, `${base}/rockets`));
    set(r, { f: uid, n: profile.username, ox: r2(o.x), oy: r2(o.y), oz: r2(o.z), dx: r3(d.x), dy: r3(d.y), dz: r3(d.z), t: serverTimestamp(), ...(credit ? { c: `${credit.uid}|${credit.name}`.slice(0, 60) } : {}) }).catch(() => {});
    onDisconnect(r).remove().catch(() => {});
    return r.key;
  }
  function explodeRocket(id, at, weldList, direct) {
    const r = ref(rtdb, `${base}/rockets/${id}`);
    let w = weldList.join(",");
    if (w.length > 1500) w = w.slice(0, w.lastIndexOf(",", 1500)); // the rest arrives through "broken"
    const upd = { [`${base}/rockets/${id}/x`]: r2(at.x), [`${base}/rockets/${id}/y`]: r2(at.y), [`${base}/rockets/${id}/z`]: r2(at.z), [`${base}/rockets/${id}/w`]: w };
    if (direct) upd[`${base}/rockets/${id}/h`] = direct;
    for (const i of weldList) upd[`${base}/broken/${i}`] = true; // remembered for people who join later
    dbUpdate(ref(rtdb), upd).catch(() => {});
    setTimeout(() => remove(r).catch(() => {}), 5000);
  }
  function watchRockets(onFire, onBoom) {
    roomReady.then(() => {
      const list = ref(rtdb, `${base}/rockets`);
      const seen = new Set(), boomed = new Set();
      const handle = (s) => {
        const v = s.val() || {};
        if (v.f === uid) return; // our own: already handled here
        const t = Number.isFinite(v.t) ? v.t : 0;
        const fresh = t > serverNow() - 6000;
        if (!fresh) return;
        const [cu, cn] = typeof v.c === "string" ? v.c.split("|") : [];
        const rocket = {
          credit: /^npc:[a-z0-9]{1,20}$/.test(cu || "") ? { uid: cu, name: cleanChatText(cn, 40) || "NPC" } : null,
          id: s.key, from: String(v.f || ""), name: cleanChatText(v.n, 20) || "Someone",
          o: new THREE.Vector3(num(v.ox), num(v.oy), num(v.oz)), d: new THREE.Vector3(num(v.dx), num(v.dy), num(v.dz)).normalize(),
          t: t / 1000,
        };
        if (!seen.has(s.key)) { seen.add(s.key); onFire(rocket); }
        if (Number.isFinite(v.x) && !boomed.has(s.key)) {
          boomed.add(s.key);
          const welds = String(v.w || "").split(",").filter((id) => WELD_ID.test(id));
          onBoom({ ...rocket, at: new THREE.Vector3(num(v.x), num(v.y), num(v.z)), welds, direct: typeof v.h === "string" ? v.h : null });
        }
      };
      stops.push(onChildAdded(list, handle));
      stops.push(onChildChanged(list, handle));
    });
  }
  async function brokenWelds() {
    await roomReady;
    const s = await get(ref(rtdb, `${base}/broken`)).catch(() => null);
    return Object.keys(s?.val() || {}).filter((id) => WELD_ID.test(id));
  }

  // ── Scripts ──
  // One player runs the game's scripts: whoever has been here longest (by the server's clock,
  // so everyone agrees). Others report what they do to it, and it sends back what should happen.
  let myJoined = null;
  stops.push(onValue(infoRef, (s) => { const j = s.val()?.j; myJoined = Number.isFinite(j) ? j : null; }));
  function scriptHost() {
    if (myJoined == null) return null;
    const cands = [[myJoined, uid]];
    for (const u of knownHere) { const r = remotes.get(u); if (!r || r.joined == null) return null; } // still loading who's here
    for (const r of remotes.values()) if (r.name && r.joined != null) cands.push([r.joined, r.id]);
    cands.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1));
    return cands[0][1];
  }
  // Everyone else here, as scripts see them.
  function people() {
    return [...remotes.values()].filter((r) => r.name && r.has).map((r) => ({
      uid: r.id, name: r.name, pos: r.target, hp: r.hp, dead: r.dead, tool: r.tool || null, seated: !!r.sitting, pack: r.pack || [],
    }));
  }
  const sevList = ref(rtdb, `${base}/sev`), cmdList = ref(rtdb, `${base}/cmd`);
  const fresh = (v) => Number.isFinite(v?.t) && v.t > serverNow() - 8000;
  // A player → the script host: "I touched part X", "I won" ...
  function sendScriptEvent(e, p = null, m = null) {
    const r = push(sevList);
    const v = { u: uid, e: String(e).slice(0, 10), t: serverTimestamp() };
    if (p) v.p = String(p).slice(0, 20);
    if (m != null) v.m = String(m).slice(0, 200);
    set(r, v).catch(() => {});
    setTimeout(() => remove(r).catch(() => {}), 8000);
  }
  function watchScriptEvents(cb) {
    const seen = new Set();
    stops.push(onChildAdded(query(sevList, limitToLast(100)), (s) => {
      const v = s.val();
      if (seen.has(s.key) || !fresh(v) || typeof v.u !== "string" || typeof v.e !== "string") return;
      seen.add(s.key);
      cb({ uid: v.u, event: v.e, part: typeof v.p === "string" ? v.p : null, text: typeof v.m === "string" ? cleanChatText(v.m, 200) : null });
    }));
  }
  // The script host → one player (or "*" = everyone): "take 20 damage", "show this message" ...
  function sendCommand(to, c, args = []) {
    const r = push(cmdList);
    set(r, { to: String(to), f: uid, c: String(c).slice(0, 12), a: JSON.stringify(args).slice(0, 2000), t: serverTimestamp() }).catch(() => {});
    setTimeout(() => remove(r).catch(() => {}), 8000);
  }
  function watchCommands(cb) {
    const seen = new Set();
    stops.push(onChildAdded(query(cmdList, limitToLast(100)), (s) => {
      const v = s.val();
      if (seen.has(s.key) || !fresh(v) || (v.to !== uid && v.to !== "*")) return;
      seen.add(s.key);
      let args = [];
      try { args = JSON.parse(v.a); } catch { args = []; }
      cb({ c: String(v.c), args: Array.isArray(args) ? args : [], from: typeof v.f === "string" ? v.f : "" });
    }));
  }
  // Part changes made by scripts, saved in the room so people who join later see them too.
  function sendPartState(changes) {
    const upd = {};
    for (const [id, props] of Object.entries(changes)) for (const [k, v] of Object.entries(props)) upd[`${base}/sp/${id}/${k}`] = v;
    if (Object.keys(upd).length) dbUpdate(ref(rtdb), upd).catch(() => {});
  }
  function watchPartState(cb) {
    roomReady.then(() => {
      const list = ref(rtdb, `${base}/sp`);
      stops.push(onChildAdded(list, (s) => cb(s.key, s.val() || {})));
      stops.push(onChildChanged(list, (s) => cb(s.key, s.val() || {})));
    });
  }
  // Welds broken by anyone (rockets, script explosions, breakwelds): apply as they happen.
  function watchBroken(cb) {
    roomReady.then(() => {
      stops.push(onChildAdded(ref(rtdb, `${base}/broken`), (s) => {
        if (WELD_ID.test(s.key)) cb([s.key]);
      }));
    });
  }
  function breakWeldsShared(list) {
    const upd = {};
    for (const i of list.slice(0, 2000)) upd[`${base}/broken/${i}`] = true;
    if (Object.keys(upd).length) dbUpdate(ref(rtdb), upd).catch(() => {});
  }

  // ── Parts made, destroyed and welded by scripts ──
  // clones/{id}: JSON of the new parts · gone/{part}: true · joints/{weld}: "partA,partB,…how B sits on A".
  // All kept in the room, so people who join later build the same world. Sent as one update, so a
  // clone and what happened to it can't arrive in the wrong order.
  function sendWorldChanges({ clones = {}, dropped = [], gone = [], joints = {}, broke = [], forget = [] }) {
    const upd = {};
    for (const [id, rec] of Object.entries(clones)) upd[`${base}/clones/${id}`] = rec;
    for (const id of dropped) upd[`${base}/clones/${id}`] = null;
    for (const id of gone) upd[`${base}/gone/${id}`] = true;
    for (const [id, v] of Object.entries(joints)) upd[`${base}/joints/${id}`] = v;
    for (const id of broke) upd[`${base}/broken/${id}`] = true;
    // Everything else we knew about parts that no longer exist.
    for (const id of forget) { upd[`${base}/sp/${id}`] = null; upd[`${base}/objs/${id}`] = null; upd[`${base}/gone/${id}`] = null; }
    if (Object.keys(upd).length) dbUpdate(ref(rtdb), upd).catch((err) => console.warn("Couldn't share a script's changes:", err.message));
  }
  // on: { clone(id, record), drop(id), gone(partId), joint(id, value) }
  function watchWorldChanges(on) {
    roomReady.then(() => {
      const at = (k) => ref(rtdb, `${base}/${k}`);
      stops.push(onChildAdded(at("clones"), (s) => on.clone(s.key, s.val())));
      stops.push(onChildRemoved(at("clones"), (s) => on.drop(s.key)));
      stops.push(onChildAdded(at("gone"), (s) => on.gone(s.key)));
      stops.push(onChildAdded(at("joints"), (s) => on.joint(s.key, s.val())));
    });
  }
  // ── Shared notes: teams, stats, screen things, saves (see board.js, script-ui.js, saves.js) ──
  // Paths are inside the room; null deletes.
  function write(changes) {
    const upd = {};
    for (const [k, v] of Object.entries(changes)) upd[`${base}/${k}`] = v;
    return dbUpdate(ref(rtdb), upd).catch((err) => console.warn("Couldn't share:", Object.keys(changes)[0], err.message));
  }
  function watchList(path, onSet, onGone) {
    roomReady.then(() => {
      const list = ref(rtdb, `${base}/${path}`);
      stops.push(onChildAdded(list, (s) => onSet(s.key, s.val()), () => {}));
      stops.push(onChildChanged(list, (s) => onSet(s.key, s.val()), () => {}));
      stops.push(onChildRemoved(list, (s) => onGone?.(s.key), () => {}));
    });
  }
  function watchValue(path, cb) { roomReady.then(() => stops.push(onValue(ref(rtdb, `${base}/${path}`), (s) => cb(s.val()), () => {}))); }
  function removeOnLeave(path) {
    const r = ref(rtdb, `${base}/${path}`);
    mineToRemove.push(r);
    onDisconnect(r).remove().catch(() => {});
  }
  // Name tags in team colors. colorOf(uid) → "#rrggbb" or "".
  function setTagColors(colorOf) {
    for (const r of remotes.values()) { const c = colorOf(r.id); if (r.tagColor !== c) { r.tagColor = c; r.tag.style.color = c; } }
  }

  const clearClones = () => remove(ref(rtdb, `${base}/clones`)).catch(() => {});

  const sendObject = (id, state) => set(ref(rtdb, `${base}/objs/${id}`), { ...state, o: uid });

  return {
    uid,
    isPresent, hostUid, watchObjects, sendObject, roomReady,
    watchTools, claimTool, dropTool, hitboxes, sendHit, onHit, postFeed,
    fireRocket, explodeRocket, watchRockets, brokenWelds, name: profile.username, seats,
    scriptHost, people, sendScriptEvent, watchScriptEvents, sendCommand, watchCommands,
    sendWorldChanges, watchWorldChanges, clearClones,
    write, watchList, watchValue, removeOnLeave, onReconnect: (f) => onBack.push(f), setTagColors,
    sendPartState, watchPartState, watchBroken, breakWeldsShared,
    setLocalState(fn) { localState = fn; },
    update, sendChat, deleteChat, leave,
    serverTime: () => serverNow() / 1000,
    attachPlayer(p) { player = p; },
    get connected() { return connected; },
  };
}
