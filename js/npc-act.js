// What NPCs can do besides walking: use weapons, fight, sit in seats and drive.
// Runs on the script host. (Drawing swings and tracers is in npc.js, for everyone.)
//
// Driving knows nothing about particular vehicles: an NPC in a seat just holds throttle and steer,
// like a player holding WASD, and whatever script the vehicle has does the rest.
import * as THREE from "three";
import { TOOLS } from "./tools.js";
import { createPathfinder } from "./pathfind.js";

const FIST = { label: "Fists", kind: "melee", damage: 10, cooldown: 0.9, range: 4 };
const KEEP = { smg: 22, rifle: 45, rocket: 40, medkit: 0 }; // how far away they like to fight from
const ROCKET_SAFE = 18; // studs: closer than this they'd blow themselves up
const short = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const t = () => performance.now() / 1000;

// hooks: bodies() → [{ uid, pos (feet), dead }] everyone who can be hit · hit(uid, damage, npc, weapon)
// fireRocket(from, dir, npc) · seatHolder(id) → uid or null · onSit(npc, part) · onGetUp(npc, part)
export function createNpcActions({ npcs, physics, hooks }) {
  const defOf = (n) => (n.tool ? TOOLS[n.tool] : FIST);
  const mouth = (n) => new THREE.Vector3(n.pos.x, n.pos.y + 3.9, n.pos.z);

  // Parts an NPC looks and shoots straight past: the vehicle it's sitting in.
  function ownParts(n) {
    const seat = n.seat && physics.partById(n.seat);
    return seat ? vehicleParts(seat) : null;
  }
  function vehicleParts(seat) {
    const out = new Set(seat.entry.members);
    if (seat.group) for (const p of physics.live) if (p.group === seat.group) { out.add(p); for (const m of p.entry.members || []) if (p.entry.type === "dynamic") out.add(m); }
    return out;
  }

  // ── Weapons ──
  function equip(n, type) {
    n.tool = type || "";
    n.ammo = TOOLS[type]?.mag || 0;
    n.readyAt = t() + 0.25;
    n.avatar.setHeld(n.tool || null);
    npcs.touch(n);
  }
  // One swing, shot or rocket at a spot. Gives true if it went off.
  function attack(n, at) {
    const def = defOf(n), now = t();
    if (n.dead || n.gone || now < (n.readyAt || 0)) return false;
    if (def.kind === "heal") {
      if (n.hp >= n.maxHp) return false;
      n.readyAt = now + def.cooldown / n.quick;
      n.hp = Math.min(n.maxHp, n.hp + def.heal);
      act(n, [n.pos.x, n.pos.y, n.pos.z]);
      return true;
    }
    const from = mouth(n), to = new THREE.Vector3(...at), dir = to.clone().sub(from), dist = dir.length();
    if (dist < 0.01) return false;
    dir.divideScalar(dist);
    if (def.kind === "launcher" && dist < ROCKET_SAFE) return false;
    if (!n.seat) n.facingTo = Math.atan2(dir.x, dir.z);
    n.readyAt = now + def.cooldown / n.quick;
    if (def.mag) {
      if (n.ammo <= 0) n.ammo = def.mag;
      if (--n.ammo <= 0) n.readyAt = now + def.reload / n.quick; // that was the last one: reload
    }
    const damage = n.power ?? def.damage;
    // Whoever rides in the same vehicle is never in the way.
    const own = ownParts(n), withUs = (b) => { const s = own && (b.seat ? b.seat() : null), p = s && physics.partById(s); return !!p && own.has(p); };
    if (def.kind === "melee") {
      act(n, at);
      let best = null;
      for (const b of hooks.bodies()) {
        if (b.dead || b.uid === `npc:${n.id}` || withUs(b)) continue;
        const dx = b.pos.x - n.pos.x, dz = b.pos.z - n.pos.z, d = Math.hypot(dx, dz);
        if (d > def.range || Math.abs(b.pos.y - n.pos.y) > 5 || (d > 1 && (dx * dir.x + dz * dir.z) / d < 0.4)) continue;
        if (!best || d < best.d) best = { uid: b.uid, d };
      }
      if (best) hooks.hit(best.uid, damage, n, n.tool || "punch");
      return true;
    }
    // Aim is never perfect: anywhere in a cone around the target. A miss flies on and hits whatever is there.
    const off = (1 - n.aim) * 0.24 * Math.sqrt(Math.random()) + (def.spread || 0), turn = Math.random() * Math.PI * 2;
    const side = new THREE.Vector3(-dir.z, 0, dir.x), up = new THREE.Vector3(0, 1, 0);
    if (side.lengthSq() < 0.01) side.set(1, 0, 0);
    dir.addScaledVector(side.normalize(), Math.cos(turn) * off).addScaledVector(up, Math.sin(turn) * off).normalize();
    if (def.kind === "launcher") {
      act(n, at);
      hooks.fireRocket(from.addScaledVector(dir, 3), dir, n);
      return true;
    }
    const wall = physics.raycast(from, dir, def.range, own);
    let reach = wall ? wall.distance : def.range, who = null;
    for (const b of hooks.bodies()) {
      if (b.dead || b.uid === `npc:${n.id}` || withUs(b)) continue;
      const d = rayBody(from, dir, b.pos);
      if (d != null && d < reach) { reach = d; who = b.uid; }
    }
    act(n, from.clone().addScaledVector(dir, reach).toArray());
    if (who) hooks.hit(who, damage, n, n.tool);
    return true;
  }
  // Something for everyone to see: counted, and sent along with its position.
  function act(n, at) {
    n.acts = (n.acts || 0) + 1;
    n.actAt = at.map((v) => Math.round(v * 10) / 10);
    n.dirty = true;
    npcs.showAct(n);
  }

  // ── Fighting: a standing order ──
  // find() → { key, pos: feet, mid, visible, thing } or null · loose: keep looking when there's nobody
  function fight(n, find, { distance = null, loose = false } = {}) {
    stopFight(n);
    n.fight = { find, distance, loose, target: null, key: null, reactAt: 0 };
  }
  function stopFight(n) {
    if (!n.fight) return;
    n.fight = null;
    n.faceAt = null;
    n.back = null;
    npcs.endOrder(n, false);
  }
  function fightTick(n) {
    const f = n.fight, a = f.find();
    f.target = a?.thing || null;
    if (!a) {
      f.key = null;
      if (n.order?.fighting) npcs.endOrder(n, false);
      n.back = null; n.faceAt = null;
      if (!f.loose) n.fight = null;
      return;
    }
    if (a.key !== f.key) { f.key = a.key; f.reactAt = t() + 0.35 + Math.random() * 0.45; if (n.order?.fighting) npcs.endOrder(n, false); }
    const def = defOf(n), dist = Math.hypot(a.pos[0] - n.pos.x, a.pos[2] - n.pos.z), high = Math.abs(a.pos[1] - n.pos.y);
    const melee = def.kind === "melee", want = f.distance ?? (melee ? def.range * 0.6 : KEEP[n.tool] ?? 30);
    const reach = melee ? def.range : def.range || 0;
    f.now = a;
    if (!n.seat) {
      n.faceAt = () => (n.fight === f && f.now ? f.now.pos : null);
      const inPlace = dist < want && (melee ? high < 4.5 : a.visible);
      n.back = !melee && (n.tool === "rocket" ? dist < ROCKET_SAFE + 4 : dist < want * 0.35) ? a.pos : null;
      if (!inPlace && !n.order?.fighting) {
        npcs.giveOrder(n, () => (n.fight === f && f.now ? { pos: f.now.pos, near: (x, y, z) => { const g = f.now; return Math.hypot(g.pos[0] - x, g.pos[2] - z) < want * 0.95 && (melee ? Math.abs(g.pos[1] - y) < 4.5 : g.visible); } } : null), { follow: true });
        n.order.fighting = true;
      }
    }
    if (def.kind === "heal") { if (n.hp < n.maxHp * 0.6) attack(n, a.mid); return; }
    if (t() < f.reactAt || (!melee && !a.visible) || Math.hypot(dist, high) > reach + (melee ? 0.3 : 0)) return;
    if (!n.seat && Math.abs(short(Math.atan2(a.pos[0] - n.pos.x, a.pos[2] - n.pos.z) - n.facing)) > 0.7) return; // turn first
    attack(n, a.mid);
  }

  // ── Seats ──
  const inSeat = (id) => { for (const n of npcs.all.values()) if (n.seat === id && !n.dead) return n; return null; };
  const seatFree = (id) => !inSeat(id) && !hooks.seatHolder(id);
  function sit(n, seat) {
    if (n.dead || n.gone || seat.gone || seat.entry.removed || !seatFree(seat.id)) return false;
    if (n.seat) getUp(n);
    npcs.endOrder(n, false);
    n.back = null;
    n.seat = seat.id;
    n.throttle = n.steer = 0;
    n.vel.set(0, 0, 0); n.knock.set(0, 0, 0);
    npcs.touch(n);
    hooks.onSit(n, seat);
    return true;
  }
  function getUp(n) {
    if (!n.seat) return;
    const id = n.seat, seat = physics.partById(id);
    endDrive(n, false);
    n.seat = null;
    n.throttle = n.steer = 0;
    n.idle = 0;
    n.grounded = false;
    n.ground = null;
    if (seat && !seat.entry.removed) n.pos.set(seat.pos[0], seat.max[1] + 0.1, seat.pos[2]);
    n.vel.set(0, n.dead ? 0 : 30, 0);
    npcs.touch(n);
    hooks.onGetUp(n, id);
  }

  // ── Driving ──
  const finders = new Map(); // vehicle size → pathfinder
  function drive(n, goal, { arrive = null, speed = 1, done = null } = {}) {
    endDrive(n, false);
    const seat = physics.partById(n.seat);
    if (!seat) { done?.(false); return; }
    // How big is it? Measured along the seat's own directions.
    const fwd = physics.dirOf(seat, 2), parts = vehicleParts(seat), yaw = Math.atan2(fwd.x, fwd.z), c = Math.cos(yaw), s = Math.sin(yaw);
    let side = 1, front = 1, back = 1, low = Infinity, high = -Infinity;
    for (const p of parts) {
      if (p.collide === false || p.entry.removed) continue;
      for (const x of [p.min[0], p.max[0]]) for (const z of [p.min[2], p.max[2]]) {
        const dx = x - seat.pos[0], dz = z - seat.pos[2];
        side = Math.max(side, Math.abs(dx * c - dz * s));
        front = Math.max(front, dx * s + dz * c); back = Math.max(back, -(dx * s + dz * c));
      }
      low = Math.min(low, p.min[1]); high = Math.max(high, p.max[1]);
    }
    side = Math.min(side, 12);
    // Two ways to look for a route: with room to turn, and (if there's none) one it only just fits through.
    const height = Math.max(4, Math.ceil(high - low)), finderFor = (h) => {
      const half = Math.ceil(h * 2) / 2, key = `${half} ${height}`;
      if (!finders.has(key)) finders.set(key, createPathfinder(physics, { cell: Math.max(2, Math.min(4, half * 0.8)), half, height, step: 1.3, drop: 3, danger: half + 0.6 }));
      return finders.get(key);
    };
    const roomy = finderFor(Math.max(side, (front + back) * 0.35) + 1.5), tight = finderFor(Math.min(side, (front + back) / 2) + 0.4);
    n.drive = {
      goal, done, finder: roomy, front, roomy, tight, parts, seat, speed, drop: seat.pos[1] - low, arrive: arrive ?? Math.max(front, back) + 3, look: Math.max(8, front + 4), pace: 0, was: [...seat.pos],
      path: null, at: 0, job: null, asked: 0, to: null, slowAt: t() + 2, last: seat.pos, backUntil: 0, tries: 0,
    };
  }
  function endDrive(n, ok) {
    const d = n.drive;
    if (!d) return;
    n.drive = null;
    n.throttle = n.steer = 0;
    if (d.job) d.job.cancelled = true;
    d.done?.(ok);
  }
  function driveTick(n, dt) {
    const d = n.drive, seat = d.seat, g = d.goal();
    if (!g || seat.gone || seat.entry.removed || n.seat !== seat.id) { endDrive(n, false); return; }
    const now = t(), here = [seat.pos[0], seat.pos[1] - d.drop, seat.pos[2]], left = Math.hypot(g.pos[0] - here[0], g.pos[2] - here[2]);
    if (left < d.arrive) { endDrive(n, true); return; }
    d.finder.skip = d.parts;
    d.pace += (Math.hypot(seat.pos[0] - d.was[0], seat.pos[2] - d.was[2]) / Math.max(dt, 0.001) - d.pace) * Math.min(1, dt * 8); // how fast it's going
    d.was = [...seat.pos];
    if (d.job?.done) {
      d.path = d.job.path?.length ? d.job.path : null;
      d.at = 0;
      d.job = null;
      if (!d.path) { // no way through: try the other size, and if that fails too, back up a bit
        if (d.finder === d.roomy && d.tight !== d.roomy) { d.finder = d.tight; d.asked = 0; } else { d.finder = d.roomy; d.slowAt = 0; d.failed = true; }
      } else d.finder = d.roomy;
    }
    const moved = d.to ? Math.hypot(g.pos[0] - d.to[0], g.pos[2] - d.to[2]) : Infinity;
    if (!d.job && (!d.path || moved > 8 || now - d.asked > 5) && now - d.asked > 0.6) {
      d.asked = now;
      d.to = g.pos;
      if (d.finder.clear(here, g.pos, 2)) { d.path = [{ x: g.pos[0], z: g.pos[2] }]; d.at = 0; }
      else d.job = d.finder.find([here[0], here[1] + 0.3, here[2]], { pos: g.pos, near: (x, y, z) => Math.hypot(g.pos[0] - x, g.pos[2] - z) < d.arrive * 0.8 }, { speed: 0, jump: 0, skip: d.parts });
    }
    // Getting nowhere: back up a bit, then try again.
    if (now > d.slowAt) {
      const got = Math.hypot(seat.pos[0] - d.last[0], seat.pos[2] - d.last[2]);
      d.last = [...seat.pos];
      d.slowAt = now + 2;
      if ((d.failed || (got < 1.5 && d.path)) && now > d.backUntil) {
        d.failed = false;
        d.tries++;
        if (d.tries > 8) { endDrive(n, false); return; }
        d.backUntil = now + 1.3;
        d.slowAt = now + 3.5;
        d.backSteer = Math.random() < 0.5 ? -1 : 1;
        d.path = null;
      } else if (got > 6) d.tries = 0;
    }
    if (now < d.backUntil) { n.throttle = -1; n.steer = d.backSteer; return; }
    if (!d.path) { n.throttle = n.steer = 0; return; }
    // Head for the next spot, or the one after it as soon as it can go straight there (no cutting corners).
    while (d.at < d.path.length - 1) {
      const a = d.path[d.at], b = d.path[d.at + 1], away = Math.hypot(a.x - here[0], a.z - here[2]);
      if (away > d.look * 1.6 || (away > 2.5 && !d.finder.clear(here, [b.x, here[1], b.z], 2))) break;
      d.at++;
    }
    const p = d.path[d.at] || { x: g.pos[0], z: g.pos[2] };
    const fwd = physics.dirOf(seat, 2), off = short(Math.atan2(p.x - here[0], p.z - here[2]) - Math.atan2(fwd.x, fwd.z)); // + = to its left
    keys(n, "steer", Math.abs(off) < 0.03 ? 0 : Math.max(-1, Math.min(1, -off * 2.2)));
    // Slow down for bends and near the end: let go of W while it's faster than that.
    const turn = Math.abs(off), most = Math.min(turn < 0.2 ? Infinity : turn < 0.5 ? 16 : turn < 1 ? 7 : 3.5, left < d.arrive + 14 ? 16 : Infinity);
    keys(n, "throttle", d.pace < most ? d.speed : 0);
    // An edge right in front: back off instead of driving over it.
    const ahead = d.front + 1 + d.pace * 0.4;
    if (!d.finder.floor(here[0] + fwd.x * ahead, here[2] + fwd.z * ahead, here[1] + 3, 14)) n.throttle = d.pace > 3 ? -1 : 0;
  }

  // Keys are either down or up, and vehicle scripts may count on that (steer == 1). So "a little to the
  // left" becomes quick taps: down for as much of the time as it takes.
  function keys(n, k, want) {
    const d = n.drive, e = (d.owed ||= {}), sum = want + (e[k] || 0), out = Math.abs(sum) < 0.5 ? 0 : Math.sign(sum);
    e[k] = want === 0 ? 0 : sum - out;
    n[k] = out;
  }

  // Every frame, on the host.
  function update(dt) {
    for (const f of finders.values()) f.update(Math.max(2, Math.min(8, dt * 120)));
    for (const n of [...npcs.all.values()]) {
      if (n.gone || n.dead) continue;
      if (n.seat) {
        const seat = physics.partById(n.seat), holder = hooks.seatHolder(n.seat);
        if (!seat || seat.entry.removed || holder) { getUp(n); continue; } // (whoever sat down first keeps it)
      }
      if (n.drive) driveTick(n, dt);
      if (n.fight) fightTick(n);
    }
  }
  return { equip, attack, fight, stopFight, sit, getUp, inSeat, seatFree, drive, endDrive, update, ownParts, vehicleParts };
}

// Where a ray enters someone's body: distance or null.
function rayBody(o, d, p) {
  const lo = [p.x - 1.1, p.y, p.z - 1.1], hi = [p.x + 1.1, p.y + 5.2, p.z + 1.1], from = [o.x, o.y, o.z], dir = [d.x, d.y, d.z];
  let a = 0, b = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dir[i]) < 1e-9) { if (from[i] < lo[i] || from[i] > hi[i]) return null; continue; }
    let x = (lo[i] - from[i]) / dir[i], y = (hi[i] - from[i]) / dir[i];
    if (x > y) [x, y] = [y, x];
    a = Math.max(a, x); b = Math.min(b, y);
    if (a > b) return null;
  }
  return a;
}
