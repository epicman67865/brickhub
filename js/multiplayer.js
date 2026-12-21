// Multiplayer for one game: shows other players, sends ours, and handles chat.
//
// Realtime Database layout (see database.rules.json):
//   rooms/{gameId}/info/{uid}  { n: name, a: avatar colors }   — set once when you join
//   rooms/{gameId}/pos/{uid}   { x, y, z, r, m, j }             — ~8 times a second while you move
//   rooms/{gameId}/chat/{id}   { u: uid, n: name, m: text, t: time }
//   online/{gameId}/{uid}      true                            — for "N playing" on the games list
// Everything of yours is removed automatically when you leave or lose connection.
import * as THREE from "three";
import {
  rtdb, ref, set, get, update as dbUpdate, remove, push, onValue, onChildAdded, onChildChanged, onChildRemoved,
  onDisconnect, serverTimestamp, query, limitToLast, cleanChatText,
} from "./realtime.js";
import { el } from "./common.js";
import { buildAvatar } from "./avatar-model.js";
import { BODY_PARTS, cleanAvatar, safeColor } from "./defaults.js";

const SEND_EVERY = 0.125;     // seconds between position updates
const LABEL_RANGE = 150;      // hide name tags further away than this
const BUBBLE_TIME = 6000;     // ms a chat bubble stays over someone's head

const r2 = (n) => Math.round(n * 100) / 100;
const num = (v, lim = 100000) => (Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0);
const avatarString = (a) => BODY_PARTS.map(([k]) => a[k]).join("");
function parseAvatarString(s) {
  const out = {};
  BODY_PARTS.forEach(([k], i) => { out[k] = safeColor(String(s || "").slice(i * 7, i * 7 + 7)); });
  return cleanAvatar(out);
}

// cosmeticsOf(uid) → Promise<{hat, face}>: looked up from Firestore, so nobody can fake what they wear.
export function joinRoom({ gameId, profile, scene, camera, canvas, labels, cosmeticsOf, onChat, onChatRemoved, onPeople, onJoinLeave, onStatus }) {
  const uid = profile.uid;
  const base = `rooms/${gameId}`;
  const infoRef = ref(rtdb, `${base}/info/${uid}`);
  const posRef = ref(rtdb, `${base}/pos/${uid}`);
  const onlineRef = ref(rtdb, `online/${gameId}/${uid}`);
  const stops = [];
  const remotes = new Map();
  let offset = 0, connected = false, player = null, everConnected = false;
  let sendTimer = 0, lastSent = null;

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
      await set(infoRef, { n: profile.username, a: avatarString(profile.avatar) });
      await set(onlineRef, true);
      lastSent = null;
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
    labels.append(tag, bubble);
    r = {
      id, avatar, tag, bubble, name: "", has: false,
      pos: new THREE.Vector3(), target: new THREE.Vector3(), vel: new THREE.Vector3(),
      facing: 0, targetFacing: 0, moving: 0, air: 0, lastAt: 0, phase: 0, walk: 0, bubbleUntil: 0,
    };
    remotes.set(id, r);
    return r;
  }
  function setInfo(id, v) {
    const r = ensureRemote(id);
    r.name = cleanChatText(v?.n, 20) || "?";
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
  }
  function removeRemote(id) {
    const r = remotes.get(id);
    if (!r) return;
    scene.remove(r.avatar.group);
    r.tag.remove();
    r.bubble.remove();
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
  stops.push(onChildAdded(infoList, (s) => {
    if (s.key === uid) return;
    setInfo(s.key, s.val());
    alreadyHere.then((set) => { if (!set.has(s.key) && remotes.has(s.key)) onJoinLeave?.(remotes.get(s.key).name, true); });
  }));
  stops.push(onChildChanged(infoList, (s) => { if (s.key !== uid) setInfo(s.key, s.val()); }));
  stops.push(onChildRemoved(infoList, (s) => {
    if (s.key === uid) return;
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
    const state = { x: r2(p.x), y: r2(p.y), z: r2(p.z), r: r2(player.facing), m: player.moving ? 1 : 0, j: player.grounded ? 0 : 1 };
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
      r.avatar.animate(r.phase, r.walk, r.air && r.vel.y > 5);
      placeLabel(r.tag, r.pos, 6.3);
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
    for (const id of [...remotes.keys()]) removeRemote(id);
    selfBubble.remove();
  }

  return {
    update, sendChat, deleteChat, leave,
    serverTime: () => serverNow() / 1000,
    attachPlayer(p) { player = p; },
    get connected() { return connected; },
  };
}
