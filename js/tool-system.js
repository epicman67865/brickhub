// Tools, health and death for the local player.
//  - Tool pickups float in the world. Walk into one to put it in your hotbar (keys 1-9 equip,
//    Backspace drops). In multiplayer, the Realtime Database decides who holds each pickup.
//  - Left-click uses the equipped tool. Guns raycast from the camera through the mouse.
//  - 100 HP, slow regeneration, a break-apart death, and a short respawn wait.
// Works without multiplayer too (room = null), e.g. in the editor's play-test.
import * as THREE from "three";
import { TOOLS, buildToolModel, spawnTracer, toolTip } from "./tools.js";
import { shatter } from "./avatar-model.js";
import { el } from "./common.js";
import { createExplosions } from "./explosions.js";

const MAX_HP = 100;
const REGEN_DELAY = 5;        // seconds without damage before healing starts
const REGEN_RATE = 4;         // HP per second
const PICKUP_RANGE = 2.8;
const SPAWN_PROTECTION = 2;   // seconds
const RESPAWN_WAIT = { killed: 4, reset: 2, fall: 1.5, brick: 1.5, script: 2 };

export function createToolSystem({ scene, camera, canvas, player, game, meshes, room = null, hudRoot, physics = null, sync = null }) {
  let onDied = null, onSpawn = null; // scripts listen here
  let npcs = null;                   // set by the script system: { boxes(), hit(id, damage, weapon) }
  const targets = () => [...(room ? room.hitboxes() : []), ...(npcs ? npcs.boxes() : [])];
  const strike = (uid, dmg, type) => (uid.startsWith("npc:") ? npcs?.hit(uid.slice(4), dmg, type) : room?.sendHit(uid, dmg, type).catch(() => {}));
  let canHurt = () => true;          // teams: can this player hurt us (and we them)?
  const listen = new AbortController();
  const opts = { signal: listen.signal };
  const me = room ? room.uid : "local";
  const nowS = () => performance.now() / 1000;

  // ── Pickups in the world ──
  const items = new Map(); // part id → { id, type, home, at, holder, group }
  function addPickup(id, type, pos, extra = {}) {
    const p = { id, tool: type, pos };
    const group = new THREE.Group();
    const model = buildToolModel(p.tool);
    model.scale.setScalar(0.75);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.1, 0.07, 8, 32), new THREE.MeshBasicMaterial({ color: TOOLS[p.tool].color }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -1.3;
    group.add(model, ring);
    scene.add(group);
    items.set(p.id, { id: p.id, type: p.tool, home: [...p.pos], at: [...p.pos], holder: null, group, model, ...extra });
  }
  for (const p of game.parts) if (p.kind === "tool" && TOOLS[p.tool]) addPickup(p.id, p.tool, p.pos);
  const pickupMeshes = meshes.filter((m) => m.userData.isTool);
  for (const m of pickupMeshes) m.visible = false;
  // Bullets pass through no-collide parts (scripts can switch that on and off, so this is checked live).
  const solidMeshes = meshes.filter((m) => !m.userData.isTool);
  const solid = (h) => h.object.visible !== false && h.object.userData.collide !== false;

  function applyToolState(state) {
    // Weapons NPCs dropped: they only exist in the room.
    for (const [id, s] of Object.entries(state)) if (!items.has(id) && TOOLS[s?.k] && Number.isFinite(s.x)) addPickup(id, s.k, [s.x, s.y, s.z], { loot: true });
    for (const it of [...items.values()]) {
      if (it.loot && !state[it.id] && !pending.has(it.id)) { removeFromPack(it.id); scene.remove(it.group); items.delete(it.id); continue; }
      if (it.gift) continue; // given by a script: only ever in one hotbar
      const s = state[it.id];
      it.holder = s?.h || null;
      it.at = s && Number.isFinite(s.x) ? [s.x, s.y, s.z] : [...it.home];
      // Someone else has it now (or it was reset): it's not in our hotbar any more.
      if (it.holder !== me && pack.includes(it.id) && !pending.has(it.id)) removeFromPack(it.id);
    }
  }

  // ── Hotbar ──
  const pack = [];
  const pending = new Set();
  const noPickupUntil = {};
  const ammo = {};
  let equipped = null, readyAt = 0, reloadUntil = 0, triggerDown = false;
  let actions = 0, aim = [0, 0, 0];
  const typeOf = (id) => items.get(id)?.type;
  const aims = (type) => ["gun", "launcher"].includes(TOOLS[type]?.kind); // aimed with the mouse, has ammo

  function equip(id) {
    equipped = id && pack.includes(id) ? id : null;
    const type = typeOf(equipped);
    player.avatar.setHeld(type || null);
    player.leftClickLook = !equipped;
    player.rKeyRespawns = !aims(type);
    canvas.style.cursor = aims(type) ? "crosshair" : "";
    showWarhead();
    reloadUntil = 0;
    triggerDown = false;
    renderHud();
  }
  function addToPack(id) {
    if (pack.includes(id)) return;
    pack.push(id);
    const def = TOOLS[typeOf(id)];
    if (def.mag && ammo[id] == null) ammo[id] = def.mag;
    if (!equipped) equip(id); else renderHud();
  }
  function removeFromPack(id) {
    const i = pack.indexOf(id);
    if (i < 0) return;
    pack.splice(i, 1);
    if (equipped === id) equip(null); else renderHud();
  }

  async function claim(id) {
    pending.add(id);
    let ok = true;
    if (room) ok = await room.claimTool(id).catch(() => false);
    else items.get(id).holder = me;
    pending.delete(id);
    if (!ok) { noPickupUntil[id] = nowS() + 1; return; }
    if (dead) { drop(id, null); return; }
    items.get(id).holder = me;
    addToPack(id);
  }
  // at: [x,y,z] to leave it there, or null to send it back to where the game placed it.
  function drop(id, at) {
    removeFromPack(id);
    const it = items.get(id);
    if (it.gift) { items.delete(id); return; } // script-given tools just disappear
    noPickupUntil[id] = nowS() + 1.5;
    if (it.loot && !at) { scene.remove(it.group); items.delete(id); }
    if (room) room.dropTool(id, at, it.loot ? it.type : null).catch(() => {});
    it.holder = null;
    it.at = at || [...it.home];
  }
  function dropEquipped() {
    if (!equipped) return;
    const f = player.facing, p = player.pos;
    drop(equipped, [p.x + Math.sin(f) * 3.5, p.y + 1.5, p.z + Math.cos(f) * 3.5]);
  }

  // ── Health ──
  let hp = MAX_HP, dead = false, lastDamageAt = -1e9, protectUntil = 0, lastHitBy = null;

  function receiveHit(h) {
    const t = nowS();
    if (dead || t < protectUntil || !(h.d > 0) || !canHurt(h.from)) return;
    hp -= h.d;
    lastDamageAt = t;
    lastHitBy = { uid: h.from, name: h.n, w: h.w, at: t };
    hurtFlash();
    if (hp <= 0) { hp = 0; player.kill("killed"); }
  }

  // Called by the player controller when we die (from damage, a kill brick, falling, or R to reset).
  function handleDeath(cause) {
    dead = true;
    hp = 0;
    triggerDown = false;
    shatter(player.avatar, scene);
    const p = player.pos;
    const here = cause === "fall" ? null : [p.x, p.y + 1.5, p.z];
    pack.slice().forEach((id, i) => drop(id, here && [here[0] + (i % 3 - 1) * 2.5, here[1], here[2] + Math.floor(i / 3) * 2.5]));
    equip(null);
    const killer = cause === "killed" && lastHitBy && nowS() - lastHitBy.at < 10 ? lastHitBy : null;
    if (killer && room) room.postFeed(killer.name, killer.w).catch(() => {});
    hud.deathSub.textContent = killer?.self ? "You blew yourself up" : killer?.w === "blast" && !killer.uid ? "You got blown up" : killer?.w === "blast" ? `${killer.name} blew you up`
      : killer ? `${killer.name} got you${TOOLS[killer.w] ? ` with the ${TOOLS[killer.w].label}` : ""}`
      : cause === "fall" ? "You fell out of the world" : cause === "brick" ? "Watch out for kill bricks!" : "";
    // Who gets the credit, and how: a tool name, "blast", "script", "fall", "killbrick" or "reset".
    onDied?.(killer && !killer.self ? killer.uid || "" : "", killer ? killer.w : { fall: "fall", brick: "killbrick", reset: "reset" }[cause] || "script");
    hud.death.classList.add("show");
    setTimeout(revive, (RESPAWN_WAIT[cause] || 2) * 1000);
  }
  function revive() {
    if (disposed) return;
    hp = MAX_HP;
    dead = false;
    lastHitBy = null;
    protectUntil = nowS() + SPAWN_PROTECTION;
    player.revive();
    hud.death.classList.remove("show");
    onSpawn?.();
    renderHud();
  }

  // ── Using tools ──
  const mouse = new THREE.Vector2();
  const ray = new THREE.Raycaster();
  canvas.addEventListener("pointermove", (e) => {
    const r = canvas.getBoundingClientRect();
    mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    hud.marker.style.left = e.clientX - (hudRoot === document.body ? 0 : hudRoot.getBoundingClientRect().left) + "px";
    hud.marker.style.top = e.clientY - (hudRoot === document.body ? 0 : hudRoot.getBoundingClientRect().top) + "px";
  }, opts);
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !equipped || dead) return;
    triggerDown = true;
    use();
  }, opts);
  addEventListener("pointerup", () => { triggerDown = false; }, opts);

  addEventListener("keydown", (e) => {
    if (e.target.closest?.("textarea, select, input:not([type=checkbox]):not([type=color]):not([type=button])")) return;
    if (dead) return;
    const slot = /^Digit([1-9])$/.exec(e.code);
    if (slot) {
      const id = pack[Number(slot[1]) - 1];
      if (id) equip(equipped === id ? null : id);
    } else if (e.code === "Backspace") {
      e.preventDefault();
      dropEquipped();
    } else if (e.code === "KeyR" && equipped && aims(typeOf(equipped))) {
      startReload();
    }
  }, opts);

  function aimRay(spread = 0) {
    ray.setFromCamera(mouse, camera);
    if (spread) {
      ray.ray.direction.x += (Math.random() - 0.5) * 2 * spread;
      ray.ray.direction.y += (Math.random() - 0.5) * 2 * spread;
      ray.ray.direction.z += (Math.random() - 0.5) * 2 * spread;
      ray.ray.direction.normalize();
    }
    const d = ray.ray.direction;
    player.faceDirection(d.x, d.z); // turn to face where you're aiming
    return ray;
  }

  function startReload() {
    const id = equipped, def = TOOLS[typeOf(id)];
    if (!def?.mag || ammo[id] >= def.mag || reloadUntil > nowS()) return;
    reloadUntil = nowS() + def.reload;
    setTimeout(() => { if (equipped === id && reloadUntil && nowS() >= reloadUntil - 0.05) { ammo[id] = def.mag; reloadUntil = 0; showWarhead(); renderHud(); } }, def.reload * 1000);
    renderHud();
  }

  function use() {
    const id = equipped, type = typeOf(id), def = TOOLS[type];
    const t = nowS();
    if (!def || t < readyAt || dead) return;
    if (aims(type)) {
      if (reloadUntil > t) return;
      if (!(ammo[id] > 0)) { startReload(); return; }
    }
    if (def.kind === "heal") {
      if (hp >= MAX_HP) { toast("Already at full health"); return; }
      readyAt = t + def.cooldown;
      hp = Math.min(MAX_HP, hp + def.heal);
      player.avatar.swing();
      actions++;
      toast(`+${def.heal} ❤`);
      renderHud();
      return;
    }
    readyAt = t + def.cooldown;
    actions++;
    if (def.kind === "melee") { player.avatar.swing(); swingSword(def, type); }
    else if (def.kind === "launcher") { player.avatar.recoil(); launch(id, def, type); }
    else { player.avatar.recoil(); shoot(id, def, type); }
    renderHud();
  }

  function swingSword(def, type) {
    const r = aimRay();
    const fwd = new THREE.Vector3(r.ray.direction.x, 0, r.ray.direction.z).normalize();
    const p = player.pos;
    let best = null;
    for (const target of targets()) {
      if (!canHurt(target.uid)) continue;
      const to = new THREE.Vector3(target.pos.x - p.x, 0, target.pos.z - p.z);
      const d = to.length();
      if (d > def.range || Math.abs(target.pos.y - p.y) > 5) continue;
      if (d > 1 && to.normalize().dot(fwd) < 0.35) continue; // must be in front of you
      if (!best || d < best.d) best = { ...target, d };
    }
    aim = toolTip(player.avatar, type).toArray().map((v) => Math.round(v * 100) / 100);
    if (best) {
      strike(best.uid, def.damage, type);
      hitMarker(false);
    }
  }

  function shoot(id, def, type) {
    ammo[id]--;
    const r = aimRay(def.spread);
    let end = null;
    let hitTarget = null;
    const wall = r.intersectObjects(solidMeshes, false).find(solid);
    const maxD = wall ? wall.distance : def.range;
    const pt = new THREE.Vector3();
    for (const target of targets()) {
      if (!r.ray.intersectBox(target.box, pt)) continue;
      const d = pt.distanceTo(r.ray.origin);
      if (d < maxD && (!hitTarget || d < hitTarget.d)) hitTarget = { ...target, d, point: pt.clone() };
    }
    if (hitTarget) {
      const head = hitTarget.point.y >= hitTarget.headY;
      end = hitTarget.point;
      const dmg = head && def.headshot ? def.headshot : def.damage;
      if (canHurt(hitTarget.uid)) {
        strike(hitTarget.uid, dmg, type);
        hitMarker(head && !!def.headshot);
      }
    } else {
      end = wall ? wall.point : r.ray.origin.clone().addScaledVector(r.ray.direction, def.range);
    }
    spawnTracer(scene, toolTip(player.avatar, type), end);
    aim = end.toArray().map((v) => Math.round(v * 100) / 100);
    if (ammo[id] <= 0) setTimeout(startReload, 250);
  }

  // ── Rocket launcher ──
  const explosions = physics ? createExplosions({
    scene, camera, physics, player, sync, room, solidMeshes, targets, onExplode: (b) => npcs?.blast(b),
    onSelfBlast: (b) => receiveBlast(b),
  }) : null;
  function launch(id, def, type) {
    if (!explosions) return;
    ammo[id]--;
    const r = aimRay();
    // Aim at whatever is under the mouse, from the launcher's tip.
    let target = null;
    for (const h of r.intersectObjects(solidMeshes, false)) if (solid(h)) { target = h.point; break; }
    const pt = new THREE.Vector3();
    for (const tb of targets()) {
      if (r.ray.intersectBox(tb.box, pt) && (!target || pt.distanceTo(r.ray.origin) < target.distanceTo(r.ray.origin))) target = pt.clone();
    }
    if (!target) target = r.ray.origin.clone().addScaledVector(r.ray.direction, def.range);
    const from = toolTip(player.avatar, type);
    const dir = target.clone().sub(from);
    if (dir.length() < 3 || dir.dot(r.ray.direction) <= 0) dir.copy(r.ray.direction); // target right in front of us
    dir.normalize();
    explosions.fire(from.addScaledVector(dir, 0.5), dir);
    aim = target.toArray().map((v) => Math.round(v * 100) / 100);
    showWarhead();
    if (ammo[id] <= 0) setTimeout(startReload, 300);
  }
  // The warhead sits on the launcher only while it's loaded.
  function showWarhead() {
    const loaded = !equipped || !(TOOLS[typeOf(equipped)]?.mag) || ammo[equipped] > 0;
    player.avatar.handMount.traverse((o) => { if (o.userData.warhead) o.visible = loaded; });
  }
  // Explosion damage we worked out ourselves (see explosions.js).
  function receiveBlast(b) {
    const t = nowS();
    if (dead || t < protectUntil || !(b.d > 0) || (!b.self && b.from && !canHurt(b.from))) return;
    hp -= b.d;
    lastDamageAt = t;
    lastHitBy = { uid: b.from, name: b.n, w: b.w, at: t, self: b.self };
    hurtFlash();
    if (hp <= 0) { hp = 0; player.kill("killed"); }
  }
  // Late joiners: break the welds that already broke before we got here.
  if (physics && room) {
    room.brokenWelds().then((list) => {
      if (disposed || !list.length) return;
      { const made = physics.breakWelds(list); sync?.adopt(made); }
    }).catch(() => {});
  }

  // ── HUD ──
  const hud = {};
  hud.root = el("div", { class: "tool-hud" },
    hud.ammo = el("div", { class: "ammo" }),
    el("div", { class: "hp" }, hud.hpFill = el("div", { class: "hp-fill" }), hud.hpText = el("span", { class: "hp-text" })),
    hud.bar = el("div", { class: "hotbar" }));
  hud.vignette = el("div", { class: "vignette" });
  hud.death = el("div", { class: "death" }, el("div", { class: "death-title" }, "💀 You died"), hud.deathSub = el("div", { class: "death-sub" }));
  hud.marker = el("div", { class: "hitmarker" }, "✕");
  hud.toast = el("div", { class: "tool-toast" });
  hudRoot.append(hud.root, hud.vignette, hud.death, hud.marker, hud.toast);

  let shownHp = -1;
  function renderHp() {
    const v = Math.ceil(hp);
    if (v === shownHp) return;
    shownHp = v;
    hud.hpFill.style.width = `${v}%`;
    hud.hpFill.style.background = v > 50 ? "#3fb950" : v > 25 ? "#f5c518" : "#e5484d";
    hud.hpText.textContent = `❤ ${v}`;
  }
  function renderHud() {
    renderHp();
    hud.bar.replaceChildren(...pack.map((id, i) => {
      const type = typeOf(id), def = TOOLS[type];
      return el("button", {
        class: "slot" + (equipped === id ? " on" : ""), title: `${def.label} (${i + 1})`,
        onclick: () => equip(equipped === id ? null : id),
      }, el("span", { class: "slot-key" }, i + 1), el("span", { class: "slot-icon" }, def.icon), el("span", { class: "slot-name" }, def.label.split(" ").pop()));
    }));
    const type = typeOf(equipped), def = TOOLS[type];
    hud.ammo.textContent = def?.mag ? (reloadUntil > nowS() ? "Reloading…" : `${ammo[equipped]} / ${def.mag}`) : "";
    hud.ammo.hidden = !def?.mag;
  }
  let toastTimer;
  function toast(text) {
    hud.toast.textContent = text;
    hud.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => hud.toast.classList.remove("show"), 1200);
  }
  function hitMarker(big) {
    hud.marker.classList.remove("show", "big");
    void hud.marker.offsetWidth; // restart the animation
    hud.marker.classList.add("show");
    if (big) hud.marker.classList.add("big");
  }
  function hurtFlash() {
    hud.vignette.classList.remove("show");
    void hud.vignette.offsetWidth;
    hud.vignette.classList.add("show");
  }

  // Shared pickup state and incoming hits (registered once everything above exists).
  if (room) {
    room.watchTools(applyToolState);
    room.onHit(receiveHit);
  }

  // What other players need to know about us (sent with our position).
  if (room) {
    room.setLocalState(() => ({
      t: typeOf(equipped) || "", c: actions, ax: aim[0], ay: aim[1], az: aim[2], h: Math.ceil(hp), d: dead ? 1 : 0, s: player.seated ? 1 : 0,
      k: pack.map(typeOf).join(",").slice(0, 100),
    }));
  }

  // ── Every frame ──
  let disposed = false;
  function update(dt) {
    const t = nowS();
    // Pickups float, spin, and hide while someone holds them.
    for (const it of items.values()) {
      if (it.gift) continue;
      it.group.visible = !it.holder;
      if (!it.group.visible) continue;
      it.group.position.set(it.at[0], it.at[1] + Math.sin(t * 2 + it.home[0]) * 0.25, it.at[2]);
      it.model.rotation.y = t * 1.5;
    }
    if (!dead) {
      const p = player.pos;
      for (const it of items.values()) {
        if (it.gift || it.holder || pending.has(it.id) || pack.length >= 9 || t < (noPickupUntil[it.id] || 0)) continue;
        if (Math.hypot(it.at[0] - p.x, it.at[2] - p.z) < PICKUP_RANGE && it.at[1] - p.y > -2 && it.at[1] - p.y < 6) claim(it.id);
      }
      if (hp < MAX_HP && t - lastDamageAt > REGEN_DELAY) hp = Math.min(MAX_HP, hp + REGEN_RATE * dt);
      if (triggerDown && equipped && TOOLS[typeOf(equipped)].auto) use();
      // Spawn protection: blink.
      player.avatar.group.visible = t >= protectUntil || Math.floor(t * 10) % 2 === 0;
    }
    if (reloadUntil && t >= reloadUntil) renderHud();
    explosions?.update(dt);
    renderHp();
  }

  function dispose() {
    disposed = true;
    listen.abort();
    explosions?.dispose();
    for (const it of items.values()) if (it.group) scene.remove(it.group);
    for (const m of pickupMeshes) m.visible = true;
    player.avatar.setHeld(null);
    canvas.style.cursor = "";
    for (const n of [hud.root, hud.vignette, hud.death, hud.marker, hud.toast]) n.remove();
  }

  renderHud();
  // ── For scripts ──
  let giftN = 0;
  const scriptApi = {
    // Cloned parts coming and going: bullets and rockets need to know about them.
    addMesh(m) { solidMeshes.push(m); },
    removeMesh(m) { const i = solidMeshes.indexOf(m); if (i >= 0) solidMeshes.splice(i, 1); },
    set onDied(f) { onDied = f; }, set onSpawn(f) { onSpawn = f; },
    get dead() { return dead; },
    set canHurt(f) { canHurt = f; }, set npcs(x) { npcs = x; },
    // by: { uid, name } of the player who gets the credit (optional).
    damage(n, by = null, w = "script") {
      if (dead || !(n > 0) || nowS() < protectUntil || (by && !canHurt(by.uid))) return;
      hp -= n;
      lastDamageAt = nowS();
      if (by) lastHitBy = { uid: by.uid, name: by.name, w, at: nowS(), self: by.uid === me };
      hurtFlash();
      if (hp <= 0) { hp = 0; player.kill(by ? "killed" : "script"); }
    },
    heal(n) { if (!dead && n > 0) { hp = Math.min(MAX_HP, hp + n); renderHud(); } },
    setHealth(n) {
      if (dead || !Number.isFinite(n)) return;
      hp = Math.max(0, Math.min(MAX_HP, n));
      if (hp <= 0) player.kill("script"); else renderHud();
    },
    kill(by = null) {
      if (dead) return;
      hp = 0;
      if (by) lastHitBy = { uid: by.uid, name: by.name, w: "script", at: nowS(), self: by.uid === me };
      player.kill(by ? "killed" : "script");
    },
    give(type) {
      if (!TOOLS[type] || dead) return false;
      const id = `gift-${++giftN}`;
      items.set(id, { id, type, gift: true, holder: me, home: null, at: null });
      addToPack(id);
      return true;
    },
    take(type) { for (const id of pack.slice()) if (!type || typeOf(id) === type) drop(id, null); },
    has: (type) => pack.some((id) => typeOf(id) === type),
    // Leave a weapon on the ground for a minute (NPCs that drop theirs). Only the script host calls this.
    dropLoot(type, at) {
      const id = `loot${Math.random().toString(36).slice(2, 9)}`, pos = at.map((v) => Math.round(v * 100) / 100);
      if (room) room.write({ [`tools/${id}`]: { x: pos[0], y: pos[1], z: pos[2], k: type } }); else addPickup(id, type, pos, { loot: true });
      setTimeout(() => {
        const it = items.get(id);
        if (disposed || !it || it.holder || pack.includes(id)) return;
        if (room) room.write({ [`tools/${id}`]: null }); else { scene.remove(it.group); items.delete(id); }
      }, 60000);
    },
    get items() { return items; },
    get tool() { return equipped ? typeOf(equipped) : null; },
  };

  return { update, dispose, handleDeath, scriptApi, get hp() { return hp; }, get pack() { return pack; }, get equipped() { return equipped; }, equip, use, drop: dropEquipped, explosions };
}
