// NPCs: characters that scripts control.
//
// The script host moves them (same kind of character movement as players, plus pathfinding) and
// decides what happens to them. Everyone else only draws them. In the room:
//   npcs/{id} = JSON of what it is: { r: design part id, n: name, c, h, f, g: tag, m: max health, t: team, w: tool, s: seat }
//   npos/{id} = "x,y,z,facing,flags,health,attacks,ax,ay,az" ~8 times a second while it does something
// flags: 1 moving, 2 in the air, 4 dead.
import * as THREE from "three";
import RAPIER from "rapier";
import { buildAvatar, shatter } from "./avatar-model.js";
import { GRAVITY } from "./physics.js";
import { createPathfinder } from "./pathfind.js";
import { cleanNpc, cleanName, partAngles, newId, NPC_SIZE } from "./world.js";
import { BODY_PARTS } from "./defaults.js";
import { TOOLS, spawnTracer, toolTip } from "./tools.js";
import { el } from "./common.js";

export const MAX_NPCS = 60;
const HALF = 0.75, HEIGHT = 5.2, BOUNCE = 110, SEND_EVERY = 0.12, LABEL_RANGE = 130;
const DOWN = { x: 0, y: -1, z: 0 };
const NO_TURN = { x: 0, y: 0, z: 0, w: 1 };
const r2 = (n) => Math.round(n * 100) / 100;
const DEG = 180 / Math.PI;
const short = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// hooks (all optional): onTouch(npc, uid or null, on) players · onPart(npc, part, on) · onHurt(npc, amount, by, how)
// onDied(npc, by, how) · onRevived(npc) · onGone(npc) · onNew(npc). by: "" or a player's / "npc:.." id.
export function createNpcs({ scene, game, physics, room, sync, player, camera, canvas, hudRoot, teamColor, canHurt, playersNow, hooks }) {
  const { world } = physics;
  const all = new Map();        // id → npc
  const paths = createPathfinder(physics);
  const design = new Map(game.parts.filter((p) => p.kind === "npc").map((p) => [p.id, p]));
  const labels = el("div", { class: "labels npc-labels" });
  hudRoot.append(labels);
  const body = new RAPIER.Cuboid(HALF, HEIGHT / 2, HALF), reachBox = new RAPIER.Cuboid(HALF + 0.12, HEIGHT / 2 + 0.08, HALF + 0.12);
  const kcc = world.createCharacterController(0.03);
  kcc.enableAutostep(1.65, 0.2, false);
  kcc.enableSnapToGround(0.6);
  kcc.setMaxSlopeClimbAngle((80 * Math.PI) / 180);
  kcc.setMinSlopeSlideAngle((80 * Math.PI) / 180);
  kcc.setApplyImpulsesToDynamicBodies(true);
  kcc.setCharacterMass(50);
  const solid = (c) => { const p = physics.partOf(c); return !!p && p.collide !== false; };
  let host = false, ready = !room, started = false, sendTimer = 0;
  const changed = new Set(), gone = [];

  // ── Making and removing ──
  // rec: { r, n, c, h, f, g, m, t }
  function create(id, rec, at = null) {
    const look = cleanNpc({ colors: rec.c, hat: rec.h, face: rec.f });
    const avatar = buildAvatar(look.colors, look);
    avatar.group.visible = false;
    scene.add(avatar.group);
    const n = {
      id, root: rec.r || null, kind: "npc", name: cleanName(rec.n) || "NPC", look, tagOn: rec.g !== false, team: rec.t || "",
      maxHp: rec.m || 100, hp: rec.m || 100, dead: false, avatar,
      pos: new THREE.Vector3(), vel: new THREE.Vector3(), target: new THREE.Vector3(), knock: new THREE.Vector3(), facing: 0, facingTo: 0,
      grounded: false, ground: null, moving: false, air: false, phase: Math.random() * 6, walk: 0, has: false, lastAt: 0, touching: new Set(), near: new Set(),
      speed: 12, jumpPower: 50, respawn: 5, anchored: false, home: [0, 0, 0], homeFacing: 0, order: null, tool: TOOLS[rec.w] ? rec.w : "", drop: false, aim: 0.5, quick: 1, power: null, ammo: 0, readyAt: 0, acts: 0, actAt: [0, 0, 0],
      seat: typeof rec.s === "string" ? rec.s : null, throttle: 0, steer: 0, fight: null, drive: null, back: null, standing: null, idle: 0, lastHit: null,
      tag: el("div", { class: "name-tag" }), bubble: el("div", { class: "bubble" }), bar: el("div", { class: "hp-mini" }, el("div")), bubbleUntil: 0,
    };
    labels.append(n.tag, n.bubble, n.bar);
    all.set(id, n);
    avatar.setHeld(n.tool || null);
    drawTag(n);
    if (at) place(n, at);
    return n;
  }
  function drawTag(n) {
    n.tag.textContent = n.name;
    n.tag.hidden = !n.tagOn;
    n.tag.style.color = teamColor(n.team) || "";
  }
  function restyle(n) {
    for (const [k] of BODY_PARTS) n.avatar.setColor(k, n.look.colors[k]);
    n.avatar.setCosmetics(n.look);
  }
  function drop(id) {
    const n = all.get(id);
    if (!n) return;
    n.gone = true;
    endOrder(n, false);
    if (n.collider) { world.removeCollider(n.collider, false); n.collider = null; }
    scene.remove(n.avatar.group);
    n.tag.remove(); n.bubble.remove(); n.bar.remove();
    all.delete(id);
    hooks.onGone?.(n);
  }
  const recordOf = (n) => ({ r: n.root || "", n: n.name, c: n.look.colors, h: n.look.hat, f: n.look.face, ...(n.tagOn ? {} : { g: false }), m: n.maxHp, ...(n.team ? { t: n.team } : {}), ...(n.tool ? { w: n.tool } : {}), ...(n.seat ? { s: n.seat } : {}) });
  function place(n, [x, y, z], facing = null) {
    n.pos.set(x, y, z);
    n.target.copy(n.pos);
    n.vel.set(0, 0, 0);
    n.knock.set(0, 0, 0);
    n.grounded = false;
    n.ground = null;
    n.idle = 0;
    if (facing != null) n.facing = n.facingTo = facing;
    n.has = true;
    n.avatar.group.visible = !n.dead;
  }

  // From a design part (or a clone of one). pos: where its middle goes.
  function fromPart(p, id, pos = p.pos) {
    const c = p.npc, n = create(id, { r: p.id, n: p.name || "NPC", c: c.colors, h: c.hat, f: c.face, g: c.tag, m: c.health, t: p.team });
    Object.assign(n, { speed: c.speed, jumpPower: c.jump, respawn: c.respawn, tool: c.tool, drop: c.drop, aim: c.aim, groupName: p.groupName ?? game.groups?.[p.group]?.name ?? null });
    n.avatar.setHeld(n.tool || null);
    n.home = [pos[0], pos[1] - NPC_SIZE[1] / 2, pos[2]];
    n.homeFacing = partAngles(p)[1] / DEG;
    place(n, n.home, n.homeFacing);
    return n;
  }
  // ── For scripts (on the host) ──
  function make(settings, pos) { // settings: like a design part
    const n = fromPart(settings, "n" + newId(), pos);
    n.root = settings.root ?? (design.has(settings.id) ? settings.id : null);
    touch(n);
    hooks.onNew?.(n);
    return n;
  }
  function destroy(n) {
    if (n.gone) return;
    gone.push(n.id);
    changed.delete(n);
    drop(n.id);
  }
  const touch = (n) => { changed.add(n); n.dirty = true; };

  // ── Room ──
  if (room) {
    room.roomReady.then(() => { ready = true; });
    room.watchList("npcs", (id, v) => {
      if (host || id === "on") { if (id === "on") started = true; return; }
      let rec = null;
      try { rec = JSON.parse(v); } catch { return; }
      if (!rec || !/^[a-z0-9]{1,20}$/.test(id) || (!all.has(id) && all.size > MAX_NPCS * 2)) return;
      const old = all.get(id);
      if (!old) { const n = create(id, rec); const w = waiting.get(id); if (w) hear(n, w); return; }
      old.name = cleanName(rec.n) || "NPC";
      old.tagOn = rec.g !== false;
      old.team = typeof rec.t === "string" ? rec.t : "";
      old.maxHp = Number(rec.m) || 100;
      old.tool = TOOLS[rec.w] ? rec.w : "";
      old.avatar.setHeld(old.tool || null);
      old.seat = typeof rec.s === "string" ? rec.s : null;
      old.look = cleanNpc({ colors: rec.c, hat: rec.h, face: rec.f });
      restyle(old);
      drawTag(old);
    }, (id) => { if (!host) drop(id); });
    room.watchList("npos", (id, v) => {
      if (host) return;
      const n = all.get(id);
      waiting.set(id, v);
      if (n) hear(n, v);
    }, (id) => waiting.delete(id));
  }
  const waiting = new Map(); // id → last position heard (a record can arrive after its position)
  function hear(n, v) {
    const f = String(v).split(",").map(Number);
    if (f.length < 6 || !f.every(Number.isFinite)) return;
    const now = performance.now(), dt = (now - n.lastAt) / 1000, t = new THREE.Vector3(f[0], f[1], f[2]);
    if (!n.has || t.distanceTo(n.target) > 25) { n.pos.copy(t); n.vel.set(0, 0, 0); n.has = true; n.facing = f[3]; } else if (dt > 0.02 && dt < 1) n.vel.copy(t).sub(n.target).divideScalar(dt).clampLength(0, 200);
    n.target.copy(t);
    n.lastAt = now;
    n.facingTo = f[3];
    n.moving = !!(f[4] & 1);
    n.air = !!(f[4] & 2);
    n.hp = f[5];
    const dead = !!(f[4] & 4);
    if (f.length >= 10 && f[6] !== n.acts) { const seen = n.actsKnown; n.acts = f[6]; n.actAt = f.slice(7, 10); n.actsKnown = true; if (seen && !dead) showAct(n); }
    if (dead && !n.dead && n.avatar.group.visible) shatter(n.avatar, scene);
    if (!dead && n.dead) n.pos.copy(t);
    n.dead = dead;
    n.avatar.group.visible = !dead;
  }
  // We run the scripts now. resume: take over from another player (keep what's here); else start fresh.
  function start(resume) {
    host = true;
    if (resume && started) {
      for (const n of [...all.values()]) {
        const p = design.get(n.id);
        if (!p) { gone.push(n.id); drop(n.id); continue; } // made by the old scripts
        Object.assign(n, { speed: p.npc.speed, jumpPower: p.npc.jump, respawn: p.npc.respawn, drop: p.npc.drop, aim: p.npc.aim, seat: null, home: [p.pos[0], p.pos[1] - NPC_SIZE[1] / 2, p.pos[2]], homeFacing: partAngles(p)[1] / DEG });
        n.vel.set(0, 0, 0);
        n.pos.copy(n.target);
        if (n.dead) n.backAt = performance.now() + 1000 * Math.max(0, n.respawn);
        touch(n);
      }
    } else {
      for (const p of design.values()) touch(fromPart(p, p.id));
      if (room && design.size) room.write({ "npcs/on": "1" });
    }
    started = true;
  }

  // ── Orders: where it wants to go ──
  // order: { goal() → { pos, near, stop } or null when it's gone, follow, done(ok) }
  function endOrder(n, ok) {
    const o = n.order;
    n.order = null;
    n.moving = false;
    if (!o) return;
    if (o.job) o.job.cancelled = true;
    o.done?.(ok);
  }
  function giveOrder(n, goal, { follow = false, done = null, onStuck = null } = {}) {
    endOrder(n, false);
    n.order = { goal, follow, done, onStuck, path: null, at: 0, job: null, asked: 0, slow: 0, tries: 0, last: n.pos.clone() };
    n.idle = 0;
  }
  // Decides this frame's walking direction: { x, z, jump } (unit direction) or null to stand still.
  function steer(n, dt) {
    // Too close to whoever it's fighting: step back (if there's floor behind it).
    if (n.back && n.grounded) {
      const dx = n.pos.x - n.back[0], dz = n.pos.z - n.back[2], d = Math.hypot(dx, dz) || 1, now = performance.now();
      if (now - (n.backLook || 0) > 200) { n.backLook = now; n.backOk = paths.clear(n.pos.toArray(), [n.pos.x + (dx / d) * 3, n.pos.y, n.pos.z + (dz / d) * 3]); }
      if (n.backOk) return { x: dx / d, z: dz / d, pace: 0.8 };
    }
    const o = n.order;
    if (!o) return null;
    const g = o.goal();
    if (!g) { endOrder(n, false); return null; }
    const now = performance.now(), here = n.pos.toArray();
    if (g.near(...here)) {
      if (!o.follow) { endOrder(n, true); return null; }
      n.facingTo = Math.atan2(g.pos[0] - here[0], g.pos[2] - here[2]);
      o.path = null; o.slow = 0; o.tries = 0;
      return null;
    }
    // A finished search
    if (o.job?.done) { o.path = o.job.path; o.partial = !o.job.ok; o.at = 0; o.job = null;
      // We may have walked on while it was looking: start from the closest spot.
      let best = Infinity;
      o.path.slice(0, 14).forEach((p, i) => { const d = Math.hypot(p.x - here[0], (p.y - here[1]) * 2, p.z - here[2]); if (d < best && !p.jump) { best = d; o.at = i; } });
    }
    // Need a (new) way there? When we have none, when the target moved, or every so often.
    const moved = o.to ? Math.hypot(g.pos[0] - o.to[0], g.pos[1] - o.to[1], g.pos[2] - o.to[2]) : Infinity;
    const stale = now - o.asked > (o.partial ? 1500 : 4000);
    if (!o.job && n.grounded && (!o.path || moved > 2.5 || stale || o.at >= o.path.length) && now - o.asked > (o.path ? 300 : 120)) {
      o.asked = now;
      o.to = g.pos;
      if (paths.clear(here, g.pos)) { o.path = [{ x: g.pos[0], y: g.pos[1], z: g.pos[2], jump: false }]; o.at = 0; o.partial = false; }
      else o.job = paths.find(here, g, { speed: n.speed, jump: n.jumpPower });
    }
    // Getting nowhere?
    o.slow += dt;
    if (o.slow > 1) {
      const got = n.pos.distanceTo(o.last);
      o.last.copy(n.pos);
      o.slow = 0;
      if (o.path && got < Math.min(1, n.speed * 0.15)) {
        o.tries++;
        o.path = null;
        o.asked = 0;
        if (o.tries === 3 || o.tries % 10 === 0) o.onStuck?.();
        if (o.tries >= 6 && !o.follow) { endOrder(n, false); return null; }
        if (n.grounded) return { x: Math.sin(n.facing), z: Math.cos(n.facing), jump: true };
      } else if (got > 2) o.tries = 0;
    }
    if (!o.path) {
      // Still looking for a way: head in the right direction meanwhile, if that's safe.
      if (!o.job || now - o.asked < 200 || !n.grounded) return null;
      const dx = g.pos[0] - here[0], dz = g.pos[2] - here[2], d = Math.hypot(dx, dz);
      if (d < 6) return null;
      if (now - (o.peeked || 0) > 250) { o.peeked = now; o.ahead = paths.clear(here, [here[0] + (dx / d) * 5, here[1], here[2] + (dz / d) * 5]); }
      return o.ahead ? { x: dx / d, z: dz / d } : null;
    }
    // Skip ahead when we can walk straight to a later spot.
    let p = o.path[o.at];
    if (p && n.grounded && !p.jump && now - (o.looked || 0) > 150) {
      o.looked = now;
      let far = o.at;
      while (far + 1 < o.path.length && far < o.at + 7 && !o.path[far + 1].jump) far++;
      for (; far > o.at; far--) if (paths.clear(here, [o.path[far].x, o.path[far].y, o.path[far].z], 1.7)) { o.at = far; p = o.path[far]; break; }
    }
    if (!p) { // end of the way: as close as it gets
      if (o.partial && !o.follow) { o.ends = (o.ends || 0) + 1; if (o.ends > 2) { o.onStuck?.(); endOrder(n, false); } }
      return null;
    }
    const dx = p.x - here[0], dz = p.z - here[2], d = Math.hypot(dx, dz);
    if (d < (p.jump || o.path[o.at + 1]?.jump ? 0.35 : 0.6) && Math.abs(p.y - here[1]) < 2.2 && (n.grounded || !p.jump)) { o.at++; return o.at < o.path.length ? steer(n, 0) : null; }
    if (d < 0.05) return null;
    // Jumps: take off right away, and slow down in the air so we land on the spot.
    const jump = p.jump && n.grounded && p !== o.jumped;
    if (jump) o.jumped = p;
    let pace = 1;
    if (!n.grounded && p.jump) pace = Math.min(1, (d * 5) / Math.max(1, n.speed) + 0.05);
    return { x: dx / d, z: dz / d, jump, pace };
  }

  // ── Moving one NPC for one frame (host) ──
  function move(n, dt) {
    if (n.dead) { if (n.backAt && performance.now() >= n.backAt) revive(n); return; }
    if (!n.collider) {
      n.collider = world.createCollider(RAPIER.ColliderDesc.roundCuboid(HALF - 0.1, HEIGHT / 2 - 0.1, HALF - 0.1, 0.1).setCollisionGroups(0x00020000));
    }
    let busy = false;
    if (n.seat) { n.moving = false; n.grounded = true; n.ground = null; touches(n, true); return; } // (placed on the seat in update)
    if (n.anchored) { n.moving = false; n.vel.set(0, 0, 0); return; }
    if (n.ground && n.grounded) {
      if (n.ground.gone || n.ground.entry.removed) { n.ground = null; n.grounded = false; busy = true; } else {
        const m = physics.carry(n.ground, n.pos);
        if (m) { n.pos.copy(m.point); n.facing += m.turn; n.facingTo += m.turn; busy = true; }
      }
    }
    for (const p of movers) if (shove(n, p)) busy = true;
    const go = steer(n, dt);
    if (n.gone || n.dead) return;
    n.moving = !!go;
    if (go || n.jumpNow || !n.grounded || n.knock.lengthSq() > 0.01) busy = true;
    // Standing still on solid ground: only check now and then.
    if (!busy && n.idle > 0.3) { n.idle += dt; n.skip = (n.skip || 0) + 1; if (n.skip % 8) { touches(n, true); return; } }
    n.idle = busy ? 0 : n.idle + dt;
    let vx = 0, vz = 0;
    if (go) {
      vx = go.x * n.speed * (go.pace ?? 1); vz = go.z * n.speed * (go.pace ?? 1);
      if (!n.faceAt) n.facingTo = Math.atan2(go.x, go.z);
    }
    if (n.grounded && n.ground?.material === "ice") { const k = Math.min(1, dt * 1.6); vx = n.vel.x + (vx - n.vel.x) * k; vz = n.vel.z + (vz - n.vel.z) * k; }
    n.vel.x = vx; n.vel.z = vz;
    if ((go?.jump || n.jumpNow) && n.grounded) { n.vel.y = n.jumpPower; n.grounded = false; n.ground = null; }
    n.jumpNow = false;
    if (n.grounded && n.vel.y <= 0) n.vel.y = 0; else n.vel.y = Math.max(n.vel.y - GRAVITY * dt, -150);
    const want = { x: (vx + n.knock.x) * dt, y: n.vel.y * dt, z: (vz + n.knock.z) * dt };
    n.collider.setTranslation({ x: n.pos.x, y: n.pos.y + HEIGHT / 2, z: n.pos.z });
    kcc.computeColliderMovement(n.collider, want, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, solid);
    const m = kcc.computedMovement();
    n.pos.x += m.x; n.pos.y += m.y; n.pos.z += m.z;
    n.grounded = kcc.computedGrounded();
    if (want.y > 0 && m.y < want.y * 0.5) n.vel.y = Math.min(n.vel.y, 0);
    if (n.grounded && n.vel.y < 0) n.vel.y = 0;
    n.ground = null;
    // What's right below? (Also lifts us out if the movement let us sink in a little.)
    if (n.vel.y <= 0) {
      const h = physics.raycast(v.set(n.pos.x, n.pos.y + 1.6, n.pos.z), DOWN, 2.3);
      if (h && h.normal.y > 0.5 && h.distance > 0.01) {
        if (h.point.y > n.pos.y + 0.005) { n.pos.y = h.point.y; n.grounded = true; n.vel.y = 0; }
        if (n.grounded) n.ground = h.part;
      }
    }
    if (n.grounded) {
      if (!n.ground) for (let i = 0; i < kcc.numComputedCollisions() && !n.ground; i++) { const c = kcc.computedCollision(i); if (c.normal1.y > 0.5) n.ground = physics.partOf(c.collider); }
    }
    // Pushing a loose thing: it has to be simulated here for that.
    if (sync) for (let i = 0; i < kcc.numComputedCollisions(); i++) { const p = physics.partOf(kcc.computedCollision(i).collider); if (p?.entry.netId && !p.entry.removed && !p.entry.owned) sync.claim(p.entry); }
    if (n.knock.lengthSq() > 0.01) n.knock.multiplyScalar(Math.exp(-dt * (n.grounded ? 7 : 0.6))); else n.knock.set(0, 0, 0);
    if (n.grounded && n.ground?.kind === "bounce") { n.vel.y = BOUNCE; n.grounded = false; n.ground = null; }
    if (n.pos.y < physics.voidY) { die(n, "", "fall"); return; }
    touches(n, false);
  }
  // Moving things push it out of the way.
  function shove(n, p) {
    if (p === n.ground || p.gone || p.entry.removed || p.collide === false) return false;
    const a = n.pos;
    if (a.x + HALF < p.min[0] || a.x - HALF > p.max[0] || a.z + HALF < p.min[2] || a.z - HALF > p.max[2] || a.y + HEIGHT < p.min[1] || a.y > p.max[1]) return false;
    const c = p.collider.contactShape(body, { x: a.x, y: a.y + HEIGHT / 2, z: a.z }, NO_TURN, 0);
    if (!c || c.distance >= -0.01 || c.normal1.y < -0.6) return false;
    a.x -= c.normal1.x * c.distance; a.y -= Math.max(0, c.normal1.y) * c.distance; a.z -= c.normal1.z * c.distance;
    // Something fast ran into it: it goes flying.
    if (p.entry.type === "dynamic") { const v = physics.getVel(p.entry), s = v.length(); if (s > 15 && s < 400) { n.knock.set(v.x, 0, v.z).multiplyScalar(1.1); n.vel.y = Math.max(n.vel.y, Math.min(60, s * 0.6)); n.grounded = false; } }
    return true;
  }
  let movers = [];
  function touches(n, quick) {
    // Players
    for (const p of playersNow()) {
      const d = p.pos, on = !p.dead && Math.abs(d.x - n.pos.x) < 1.9 && Math.abs(d.z - n.pos.z) < 1.9 && Math.abs(d.y - n.pos.y) < 5;
      if (on !== n.near.has(p.uid)) { if (on) n.near.add(p.uid); else n.near.delete(p.uid); hooks.onTouch?.(n, p.uid, on); if (n.gone || n.dead) return; }
    }
    if (quick) return;
    const now = new Set();
    let kill = false;
    world.intersectionsWithShape({ x: n.pos.x, y: n.pos.y + HEIGHT / 2, z: n.pos.z }, NO_TURN, reachBox, (c) => {
      const p = physics.partOf(c);
      if (p) { now.add(p); if (p.kind === "kill") kill = true; }
      return true;
    });
    const was = n.touching;
    n.touching = now;
    for (const p of now) if (!was.has(p)) hooks.onPart?.(n, p, true);
    for (const p of was) if (!now.has(p)) hooks.onPart?.(n, p, false);
    if (kill && !n.gone) die(n, "", "killbrick");
  }

  // ── Health ──
  function hurt(n, amount, by = "", how = "script") {
    if (!host || n.dead || n.gone || !(amount > 0) || (by && by !== `npc:${n.id}` && !canHurt(by, n))) return;
    n.hp = Math.max(0, n.hp - amount);
    n.dirty = true;
    hooks.onHurt?.(n, amount, by, how);
    if (n.hp <= 0 && !n.dead && !n.gone) die(n, by, how);
  }
  function die(n, by, how) {
    if (n.dead || n.gone) return;
    n.dead = true;
    n.hp = 0;
    n.dirty = true;
    endOrder(n, false);
    n.faceAt = null;
    if (n.avatar.group.visible) shatter(n.avatar, scene);
    n.avatar.group.visible = false;
    for (const uid of n.near) hooks.onTouch?.(n, uid, false);
    n.near.clear();
    n.touching = new Set();
    n.fight = null; n.back = null;
    hooks.onDying?.(n);
    n.backAt = performance.now() + 1000 * (n.respawn < 0 ? 4 : n.respawn);
    hooks.onDied?.(n, by, how);
  }
  function revive(n) {
    n.backAt = 0;
    if (n.respawn < 0) { destroy(n); return; }
    n.dead = false;
    n.hp = n.maxHp;
    place(n, n.home, n.homeFacing);
    n.dirty = true;
    hooks.onRevived?.(n);
    n.standing?.();
  }
  // Explosions: damage and a push, for everyone near.
  function blast(at, R, dmg, by, how, direct) {
    if (!host) return;
    for (const n of [...all.values()]) {
      if (n.dead) continue;
      const mid = n.pos.clone(); mid.y += 2.6;
      const d = Math.max(0, mid.distanceTo(at) - 1.2);
      if (d >= R && direct !== `npc:${n.id}`) continue;
      const f = direct === `npc:${n.id}` ? 1 : 1 - d / R, away = mid.sub(at);
      if (away.lengthSq() < 0.01) away.set(0, 1, 0);
      away.normalize();
      if (!n.anchored && !n.seat) { n.knock.add(new THREE.Vector3(away.x, 0, away.z).multiplyScalar(90 * f)); n.vel.y = Math.max(n.vel.y, 45 * f + away.y * 40 * f); n.grounded = false; n.idle = 0; }
      hurt(n, dmg(f), by, how);
    }
  }

  // ── Every frame ──
  const v = new THREE.Vector3();
  function label(e, n, up, show) {
    v.copy(n.pos); v.y += up;
    const far = camera.position.distanceTo(v) > LABEL_RANGE;
    v.project(camera);
    show = show && !far && v.z < 1;
    e.style.visibility = show ? "visible" : "hidden";
    if (show) e.style.transform = `translate(${(((v.x + 1) / 2) * canvas.clientWidth).toFixed(1)}px, ${(((1 - v.y) / 2) * canvas.clientHeight).toFixed(1)}px) translate(-50%, -100%)`;
  }
  function update(dt, isHost) {
    if (!isHost && host) host = false;
    if (!all.size && !gone.length) { if (room && host && changed.size === 0) return; if (!room) return; }
    const now = performance.now();
    dt = Math.min(dt, 0.1);
    if (host) {
      movers = physics.live.filter((p) => p.move || p.spin || (p.entry.type === "dynamic" && !p.entry.rested && !p.entry.removed));
      for (const p of physics.movedParts()) if (!movers.includes(p)) movers.push(p);
      paths.update(Math.max(4, Math.min(15, dt * 250))); // about a quarter of the time, at most
      const steps = dt > 0.05 ? 2 : 1; // slow computers: smaller steps, so nobody runs through walls
      for (let s = 0; s < steps; s++) for (const n of [...all.values()]) if (!n.gone) move(n, dt / steps);
      spread();
    }
    for (const n of all.values()) {
      if (!host && n.has) {
        const ahead = n.moving || n.air ? Math.min((now - n.lastAt) / 1000, 0.2) : 0;
        n.pos.lerp(v.copy(n.target).addScaledVector(n.vel, ahead), Math.min(1, dt * 14));
      }
      if (n.faceAt) { const p = n.faceAt(); if (p) n.facingTo = Math.atan2(p[0] - n.pos.x, p[2] - n.pos.z); else n.faceAt = null; }
      if (n.seat) sitPose(n);
      n.facing += short(n.facingTo - n.facing) * Math.min(1, dt * 12);
      n.air = host ? !n.grounded && Math.abs(n.vel.y) > 5 : n.air;
      n.walk += ((n.moving && !n.air ? 1 : 0) - n.walk) * Math.min(1, dt * 10);
      n.phase += dt * 11 * Math.max(0.5, Math.min(2.5, n.speed / 16));
      n.avatar.group.position.copy(n.pos);
      n.avatar.group.rotation.y = n.facing;
      if (!n.dead) n.avatar.animate(n.phase, n.seat ? 0 : n.walk, !n.seat && n.air && n.vel.y > 5, !!n.seat);
      const hurtNow = !n.dead && n.hp < n.maxHp, talking = now < n.bubbleUntil && !n.dead;
      label(n.tag, n, 6.3, n.tagOn && !n.dead && n.has);
      label(n.bar, n, 5.75, hurtNow && n.has);
      if (hurtNow) { const k = (100 * n.hp) / n.maxHp; n.bar.firstChild.style.width = `${k}%`; n.bar.firstChild.style.background = k > 50 ? "#3fb950" : k > 25 ? "#f5c518" : "#e5484d"; }
      n.bubble.classList.toggle("show", talking);
      if (talking) label(n.bubble, n, 7.6, true);
      const tc = teamColor(n.team) || "";
      if (n.tc !== tc) { n.tc = tc; n.tag.style.color = tc; }
    }
    if (host && room && ready && (sendTimer += dt) > SEND_EVERY) { sendTimer = 0; send(); }
  }
  // On top of its seat, facing the seat's front (everyone works this out from the seat itself).
  const sq = new THREE.Quaternion(), su = new THREE.Vector3(), sf = new THREE.Vector3();
  function sitPose(n) {
    const p = physics.partById(n.seat);
    if (!p || p.entry.removed) return;
    sq.copy(p.entry.curQuat).multiply(p.localQuat);
    su.set(0, 1, 0).applyQuaternion(sq); sf.set(0, 0, 1).applyQuaternion(sq);
    n.pos.set(...p.pos).addScaledVector(su, p.size[1] / 2 - 2);
    if (Math.hypot(sf.x, sf.z) > 0.1) n.facingTo = Math.atan2(sf.x, sf.z);
    n.facing = n.facingTo;
  }
  // A swing, shot or punch, as everyone sees it.
  function showAct(n) {
    const kind = TOOLS[n.tool]?.kind;
    if (kind === "gun" || kind === "launcher") {
      n.avatar.recoil();
      if (kind === "gun") { n.avatar.group.position.copy(n.pos); n.avatar.group.rotation.y = n.facing; spawnTracer(scene, toolTip(n.avatar, n.tool), new THREE.Vector3(...n.actAt)); }
    } else n.avatar.swing();
  }
  // NPCs don't stand inside each other.
  function spread() {
    const list = [...all.values()].filter((n) => !n.dead && !n.anchored && !n.seat);
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j], dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
      if (Math.abs(dx) > 1.9 || Math.abs(dz) > 1.9 || Math.abs(a.pos.y - b.pos.y) > 4) continue;
      const d = Math.hypot(dx, dz) || 0.01, push = Math.max(0, 1.9 - d) * 4;
      const x = d > 0.02 ? dx / d : Math.sin(i * 7 + j), z = d > 0.02 ? dz / d : Math.cos(i * 7 + j);
      for (const [n, s] of [[a, -1], [b, 1]]) if (n.grounded) { n.knock.x += (x * s * push - n.knock.x) * 0.3; n.knock.z += (z * s * push - n.knock.z) * 0.3; }
    }
  }
  function send() {
    const out = {};
    for (const n of changed) if (!n.gone) out[`npcs/${n.id}`] = JSON.stringify(recordOf(n));
    changed.clear();
    for (const id of gone.splice(0)) { out[`npcs/${id}`] = null; out[`npos/${id}`] = null; }
    for (const n of all.values()) {
      const s = [r2(n.pos.x), r2(n.pos.y), r2(n.pos.z), r2(n.facingTo), (n.moving ? 1 : 0) | (n.air ? 2 : 0) | (n.dead ? 4 : 0), Math.ceil(n.hp), n.acts, ...n.actAt].join(",");
      if (s !== n.sent || n.dirty) { n.sent = s; n.dirty = false; out[`npos/${n.id}`] = s; }
    }
    if (Object.keys(out).length) room.write(out);
  }

  return {
    all, paths, start, update, make, revive, showAct, destroy, place, giveOrder, endOrder, hurt, die, blast, touch, restyle, drawTag, design,
    get: (id) => all.get(id), get started() { return started; },
    say(id, text) { const n = all.get(id); if (!n) return; n.bubble.textContent = String(text).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/g, " ").slice(0, 200); n.bubbleUntil = text ? performance.now() + 3000 + Math.min(6000, String(text).length * 60) : 0; },
    // For tools and rockets: what they can hit.
    boxes: () => [...all.values()].filter((n) => n.has && !n.dead).map((n) => ({
      uid: `npc:${n.id}`, name: n.name, pos: n.pos.clone(), headY: n.pos.y + 4,
      box: new THREE.Box3(new THREE.Vector3(n.pos.x - 1.1, n.pos.y, n.pos.z - 1.1), new THREE.Vector3(n.pos.x + 1.1, n.pos.y + 5.3, n.pos.z + 1.1)),
    })),
    dispose() { for (const id of [...all.keys()]) drop(id); labels.remove(); },
  };
}
