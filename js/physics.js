// Physics for play mode, using the Rapier engine. Nothing here runs while editing.
//  - Anchored parts are fixed in place.
//  - Moving/spinning parts are driven along their path (and carry anything welded to them).
//  - Unanchored parts (and everything welded to them) are real rigid bodies: they fall, tumble,
//    stack, and get pushed by players. Welded parts form one body.
import * as THREE from "three";
import RAPIER from "rapier";
import { partBounds, partQuat } from "./world.js";

let ready = null;
// Start loading early (the engine is a few MB); safe to call many times.
export const loadPhysics = () => (ready ||= RAPIER.init().then(() => RAPIER));

export const GRAVITY = 196.2;   // studs/s², same as Roblox
const STEP = 1 / 60;
// Collision groups: no-collide parts are in their own group that touches nothing (they still
// count for weight when welded, and still trigger kill/win/checkpoint when a player touches them).
const GHOST_GROUPS = 0x00020000;
const WEDGE = [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5];
const yawQuat = (a) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), a);

// Group parts into welded objects (tool pickups aren't physical).
export function assemblies(game) {
  const parts = game.parts.filter((p) => p.kind !== "tool");
  const parent = new Map(parts.map((p) => [p.id, p.id]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  for (const [a, b] of game.welds || []) {
    if (!parent.has(a) || !parent.has(b)) continue;
    parent.set(find(a), find(b));
  }
  const groups = new Map();
  for (const p of parts) {
    const r = find(p.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(p);
  }
  return [...groups.values()];
}

export async function createPhysics(game, meshes, { timeSource } = {}) {
  await loadPhysics();
  const world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = STEP;
  const meshById = new Map(meshes.map((m) => [m.userData.partId, m]));
  const byCollider = new Map(); // collider handle → live part
  const bodies = [];            // every non-fixed body: { type, body, members, origin, mover, prev*, cur* }
  const live = [];              // live copies of every physical part (position kept up to date)

  const netMap = new Map();      // loose object name → its current entry (changes when welds break)
  const identity = new THREE.Quaternion();

  function colliderDesc(p) {
    let cd = null;
    if (p.shape === "wedge") cd = RAPIER.ColliderDesc.convexHull(new Float32Array(WEDGE.map((v, i) => v * p.size[i % 3])));
    else if (p.shape === "ball") cd = RAPIER.ColliderDesc.ball(p.size[0] / 2);
    else if (p.shape === "cylinder") cd = RAPIER.ColliderDesc.cylinder(p.size[1] / 2, p.size[0] / 2);
    if (!cd) cd = RAPIER.ColliderDesc.cuboid(p.size[0] / 2, p.size[1] / 2, p.size[2] / 2);
    if (p.collide === false) cd.setCollisionGroups(GHOST_GROUPS);
    return cd.setFriction(p.material === "ice" ? 0.02 : 0.6).setDensity(1);
  }

  // One body for a set of welded parts. type: fixed / kinematic / dynamic.
  function makeEntry(type, origin, bodyQuat, mover, parts) {
    const desc = type === "fixed" ? RAPIER.RigidBodyDesc.fixed()
      : type === "kinematic" ? RAPIER.RigidBodyDesc.kinematicPositionBased()
      : RAPIER.RigidBodyDesc.dynamic().setCcdEnabled(true).setLinearDamping(0.05)
        // Round things get some rolling resistance so they eventually stop instead of rolling forever.
        .setAngularDamping(parts.some((p) => p.shape === "ball" || p.shape === "cylinder") ? 1.5 : 0.3);
    desc.setTranslation(...origin);
    desc.setRotation({ x: bodyQuat.x, y: bodyQuat.y, z: bodyQuat.z, w: bodyQuat.w });
    const body = world.createRigidBody(desc);
    const entry = {
      type, body, origin, mover, members: [],
      // Multiplayer: loose objects are named by their first part's id (same for everyone),
      // simulated here when "owned", otherwise driven toward the owner's broadcast ("net").
      netId: type === "dynamic" ? parts.map((p) => p.id).sort()[0] : null, owned: true, net: null,
      prevPos: new THREE.Vector3(...origin), prevQuat: bodyQuat.clone(),
      curPos: new THREE.Vector3(...origin), curQuat: bodyQuat.clone(), removed: false,
    };
    if (type !== "fixed") bodies.push(entry);
    if (entry.netId) netMap.set(entry.netId, entry);
    return entry;
  }
  // Put a part on a body, given where the part is in the world.
  const invQ = new THREE.Quaternion();
  function attach(entry, lp, worldPos, worldQuat) {
    invQ.copy(entry.curQuat).invert();
    lp.localPos = worldPos.clone().sub(entry.curPos).applyQuaternion(invQ);
    lp.localQuat = invQ.clone().multiply(worldQuat);
    const cd = colliderDesc(lp)
      .setTranslation(lp.localPos.x, lp.localPos.y, lp.localPos.z)
      .setRotation({ x: lp.localQuat.x, y: lp.localQuat.y, z: lp.localQuat.z, w: lp.localQuat.w });
    lp.collider = world.createCollider(cd, entry.body);
    lp.entry = entry;
    byCollider.set(lp.collider.handle, lp);
    entry.members.push(lp);
  }
  const typeOf = (parts, mover) => (mover ? "kinematic" : parts.some((p) => p.anchored !== false) ? "fixed" : "dynamic");

  for (const group of assemblies(game)) {
    const mover = group.find((p) => p.move || p.spin);
    // Moving objects turn around the moving part; loose objects use the middle of their parts.
    const origin = mover ? [...mover.pos] : [0, 1, 2].map((i) => group.reduce((s, p) => s + p.pos[i], 0) / group.length);
    const entry = makeEntry(typeOf(group, mover), origin, identity, mover, group);
    for (const p of group) {
      const lp = {
        ...structuredClone(p), mesh: meshById.get(p.id),
        base: [...p.pos], angle: (p.rot * Math.PI) / 2, delta: [0, 0, 0], dAngle: 0,
      };
      attach(entry, lp, new THREE.Vector3(...p.pos), partQuat(p));
      Object.assign(lp, partBounds(lp));
      live.push(lp);
    }
  }

  // ── Breaking welds (explosions) ──
  // Weld i is game.welds[i] (same list for everyone, so a list of numbers says which broke).
  const welds = (game.welds || []).map(([a, b]) => [a, b]);
  const broken = new Set();
  const liveById = new Map(live.map((p) => [p.id, p]));
  function breakWelds(list) {
    const hit = new Set();
    for (const i of list) {
      if (broken.has(i) || !welds[i]) continue;
      broken.add(i);
      for (const id of welds[i]) { const lp = liveById.get(id); if (lp && !lp.entry.removed) hit.add(lp.entry); }
    }
    const created = [];
    for (const e of hit) created.push(...split(e));
    return created;
  }
  // Re-group an object's parts by the welds still holding them; give each piece its own body.
  function split(e, force = false) {
    const ids = new Set(e.members.map((p) => p.id));
    const parent = new Map([...ids].map((id) => [id, id]));
    const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    welds.forEach(([a, b], i) => { if (!broken.has(i) && ids.has(a) && ids.has(b)) parent.set(find(a), find(b)); });
    const comps = new Map();
    for (const lp of e.members) {
      const r = find(lp.id);
      if (!comps.has(r)) comps.set(r, []);
      comps.get(r).push(lp);
    }
    if (comps.size < 2 && !force) return [];
    // Where every part is right now, and how fast the object was going.
    const where = new Map(e.members.map((lp) => [lp, {
      pos: lp.localPos.clone().applyQuaternion(e.curQuat).add(e.curPos),
      quat: e.curQuat.clone().multiply(lp.localQuat),
    }]));
    const lin = e.type === "dynamic" ? e.body.linvel() : { x: 0, y: 0, z: 0 };
    const ang = e.type === "dynamic" ? e.body.angvel() : { x: 0, y: 0, z: 0 };
    const wasNet = e.net, wasOwned = e.owned;
    retire(e);
    const created = [];
    for (const parts of comps.values()) {
      const mover = e.mover && parts.includes(e.mover) ? e.mover : null;
      const type = typeOf(parts, mover);
      let entry;
      if (type === "kinematic") {
        // Still on its track: rebuild from the design layout around the moving part.
        entry = makeEntry(type, e.origin, identity, mover, parts);
        for (const lp of parts) attach(entry, lp, new THREE.Vector3(...lp.base), partQuat(lp));
      } else {
        const c = [0, 1, 2].map((i) => parts.reduce((s, lp) => s + where.get(lp).pos.getComponent(i), 0) / parts.length);
        entry = makeEntry(type, c, type === "fixed" ? identity : e.curQuat, null, parts);
        for (const lp of parts) attach(entry, lp, where.get(lp).pos, where.get(lp).quat);
        if (type === "dynamic") {
          if (e.upright) setUpright(entry, true);
          entry.body.setLinvel(lin, true);
          entry.body.setAngvel(ang, true);
          entry.owned = wasOwned;
          if (!wasOwned) { // keep following the owner until told otherwise
            entry.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
            if (wasNet && entry.netId === e.netId) entry.net = wasNet;
          }
        }
      }
      created.push(entry);
    }
    return created;
  }
  function retire(e) {
    e.removed = true;
    e.split = true;
    for (const lp of e.members) byCollider.delete(lp.collider.handle);
    world.removeRigidBody(e.body);
  }

  const voidY = Math.min(0, ...live.map((p) => p.min[1] + Math.min(0, p.move?.by[1] || 0))) - 80;
  let clock = timeSource ? timeSource() : 0, acc = 0;

  // Where a driven (moving/spinning) object should be at time t.
  function drive(entry, t) {
    const m = entry.mover;
    const pos = new THREE.Vector3(...entry.origin);
    if (m.move) {
      const f = (1 - Math.cos((Math.PI * t) / m.move.time)) / 2; // 0 → 1 → 0, smoothly
      pos.x += m.move.by[0] * f; pos.y += m.move.by[1] * f; pos.z += m.move.by[2] * f;
    }
    const q = m.spin ? yawQuat((m.spin * Math.PI / 180) * t) : new THREE.Quaternion();
    entry.body.setNextKinematicTranslation(pos);
    entry.body.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
  }

  const tmpV = new THREE.Vector3();
  function readBody(entry, pos, quat) {
    const t = entry.body.translation(), r = entry.body.rotation();
    pos.set(t.x, t.y, t.z);
    quat.set(r.x, r.y, r.z, r.w);
  }

  // Advance physics by dt (fixed 60 Hz steps), then move the meshes to match.
  function step(dt) {
    for (const e of bodies) { e.prevPos.copy(e.curPos); e.prevQuat.copy(e.curQuat); }
    // Anchored things a script moved since last frame: report that move once (so riders come along).
    for (const e of scriptMoved) {
      e.prevPos.copy(e.curPos).sub(e.pending);
      if (e.pending.lengthSq() === 0) scriptMoved.delete(e);
      e.pending.set(0, 0, 0);
    }
    const target = timeSource ? timeSource() : clock + dt;
    acc += Math.min(dt, 0.1);
    const n = Math.min(6, Math.floor(acc / STEP));
    acc -= n * STEP;
    for (let i = 0; i < n; i++) {
      const t = target - (n - 1 - i) * STEP;
      for (const e of bodies) if (e.type === "kinematic" && !e.removed) drive(e, t);
      for (const e of bodies) if (e.type === "dynamic" && !e.owned && e.net && !e.removed) follow(e);
      world.step();
    }
    clock = target;
    for (const e of bodies) {
      if (e.removed) continue;
      readBody(e, e.curPos, e.curQuat);
      if (e.type === "dynamic" && e.owned && e.curPos.y < voidY) { remove(e); e.fellOut = true; continue; } // fell out of the world
      const yaw = new THREE.Euler().setFromQuaternion(e.curQuat, "YXZ").y;
      for (const p of e.members) {
        tmpV.copy(p.localPos).applyQuaternion(e.curQuat).add(e.curPos);
        const old = p.pos;
        p.pos = [tmpV.x, tmpV.y, tmpV.z];
        p.delta = p.pos.map((v, i) => v - old[i]);
        const a = (p.rot * Math.PI) / 2 + yaw;
        p.dAngle = a - p.angle;
        p.angle = a;
        Object.assign(p, partBounds(p));
        if (p.mesh) {
          p.mesh.position.copy(tmpV);
          p.mesh.quaternion.copy(e.curQuat).multiply(p.localQuat);
        }
      }
    }
  }

  // Not ours: glide toward where the owner says it is (a little ahead along its velocity).
  const followPos = new THREE.Vector3(), followQuat = new THREE.Quaternion(), nowPos = new THREE.Vector3(), nowQuat = new THREE.Quaternion();
  function follow(e) {
    const n = e.net;
    const ahead = n.sleeping ? 0 : Math.min((performance.now() - n.at) / 1000, 0.2);
    followPos.copy(n.pos).addScaledVector(n.vel, ahead);
    readBody(e, nowPos, nowQuat);
    if (nowPos.distanceTo(followPos) > 25) nowPos.copy(followPos); // far off: just jump there
    else nowPos.lerp(followPos, 0.25);
    nowQuat.slerp(n.quat, 0.25);
    e.body.setNextKinematicTranslation(nowPos);
    e.body.setNextKinematicRotation({ x: nowQuat.x, y: nowQuat.y, z: nowQuat.z, w: nowQuat.w });
  }
  // Switch a loose object between simulated-here (owned) and following-the-owner.
  function setOwned(e, owned) {
    if (e.removed || e.owned === owned) return;
    e.owned = owned;
    const { Dynamic, KinematicPositionBased } = RAPIER.RigidBodyType;
    e.body.setBodyType(owned ? Dynamic : KinematicPositionBased, true);
    if (owned && e.net) { // pick up exactly where the last owner left it
      e.body.setTranslation(e.net.pos, true);
      e.body.setRotation({ x: e.net.quat.x, y: e.net.quat.y, z: e.net.quat.z, w: e.net.quat.w }, true);
      e.body.setLinvel(e.net.sleeping ? { x: 0, y: 0, z: 0 } : e.net.vel, true);
      e.body.setAngvel(e.net.sleeping ? { x: 0, y: 0, z: 0 } : e.net.ang, true);
      if (e.net.sleeping) e.body.sleep();
    }
  }
  function setNet(e, v) {
    e.net = {
      pos: new THREE.Vector3(v.x, v.y, v.z), quat: new THREE.Quaternion(v.qx, v.qy, v.qz, v.qw).normalize(),
      vel: new THREE.Vector3(v.vx || 0, v.vy || 0, v.vz || 0), ang: { x: v.ax || 0, y: v.ay || 0, z: v.az || 0 },
      sleeping: !!v.s, at: performance.now(),
    };
  }
  const r3 = (n) => Math.round(n * 1000) / 1000;
  function readState(e) {
    const t = e.body.translation(), q = e.body.rotation(), v = e.body.linvel(), a = e.body.angvel();
    return {
      x: r3(t.x), y: r3(t.y), z: r3(t.z), qx: r3(q.x), qy: r3(q.y), qz: r3(q.z), qw: r3(q.w),
      vx: r3(v.x), vy: r3(v.y), vz: r3(v.z), ax: r3(a.x), ay: r3(a.y), az: r3(a.z), s: e.body.isSleeping() ? 1 : 0,
    };
  }

  function remove(e) {
    if (e.removed) return;
    e.removed = true;
    for (const p of e.members) {
      byCollider.delete(p.collider.handle);
      if (p.mesh) p.mesh.visible = false;
    }
    world.removeRigidBody(e.body);
  }

  // How the object under someone moved this frame: maps a point from last frame to now.
  function carry(part, point) {
    const e = part?.entry;
    if (!e || e.removed || (e.type === "fixed" && !scriptMoved.has(e))) return null;
    const local = point.clone().sub(e.prevPos).applyQuaternion(e.prevQuat.clone().invert());
    const moved = local.applyQuaternion(e.curQuat).add(e.curPos);
    const turn = new THREE.Euler().setFromQuaternion(e.curQuat.clone().multiply(e.prevQuat.clone().invert()), "YXZ").y;
    return { point: moved, turn };
  }

  // ── Changes made by scripts ──
  const scriptMoved = new Set();
  // Recompute where an object's parts are right now (after we moved its body by hand).
  function placeMembers(e) {
    readBody(e, e.curPos, e.curQuat);
    e.prevPos.copy(e.curPos);
    e.prevQuat.copy(e.curQuat);
    for (const p of e.members) {
      tmpV.copy(p.localPos).applyQuaternion(e.curQuat).add(e.curPos);
      p.pos = [tmpV.x, tmpV.y, tmpV.z];
      Object.assign(p, partBounds(p));
      if (p.mesh) {
        p.mesh.position.copy(tmpV);
        p.mesh.quaternion.copy(e.curQuat).multiply(p.localQuat);
      }
    }
  }
  // Move a part (and everything welded to it) so the part ends up at `to`.
  function movePart(p, to) {
    const e = p.entry;
    if (e.removed) return;
    const d = [0, 1, 2].map((i) => to[i] - p.pos[i]);
    if (e.type === "kinematic") { // moving/spinning: shift its whole track
      e.origin = e.origin.map((v, i) => v + d[i]);
      for (const m of e.members) m.base = m.base.map((v, i) => v + d[i]);
      return;
    }
    const t = e.body.translation();
    e.body.setTranslation({ x: t.x + d[0], y: t.y + d[1], z: t.z + d[2] }, true);
    if (e.type === "dynamic") { e.body.setLinvel({ x: 0, y: 0, z: 0 }, true); e.body.setAngvel({ x: 0, y: 0, z: 0 }, true); }
    placeMembers(e);
    if (e.type === "fixed") {
      (e.pending ||= new THREE.Vector3()).add(new THREE.Vector3(...d));
      scriptMoved.add(e);
    }
  }
  function resizePart(p, size) {
    const e = p.entry;
    if (e.removed) return;
    byCollider.delete(p.collider.handle);
    world.removeCollider(p.collider, true);
    p.size = size;
    const cd = colliderDesc(p)
      .setTranslation(p.localPos.x, p.localPos.y, p.localPos.z)
      .setRotation({ x: p.localQuat.x, y: p.localQuat.y, z: p.localQuat.z, w: p.localQuat.w });
    p.collider = world.createCollider(cd, e.body);
    byCollider.set(p.collider.handle, p);
    Object.assign(p, partBounds(p));
    if (e.type === "dynamic") e.body.wakeUp();
  }
  // Motion of a loose object (velocity in studs/s, turning in radians/s).
  const v3 = (o) => new THREE.Vector3(o.x, o.y, o.z);
  const getVel = (e) => (e.removed ? new THREE.Vector3() : v3(e.body.linvel()));
  const getAngVel = (e) => (e.removed ? new THREE.Vector3() : v3(e.body.angvel()));
  function setVel(e, v) { if (!e.removed) e.body.setLinvel({ x: v[0], y: v[1], z: v[2] }, true); }
  function setAngVel(e, v) { if (!e.removed) e.body.setAngvel({ x: v[0], y: v[1], z: v[2] }, true); }
  // Keep it from tipping over (it can still turn left/right).
  function setUpright(e, on) {
    e.upright = on;
    if (e.removed) return;
    e.body.setEnabledRotations(!on, true, !on, true);
    if (on) { const a = e.body.angvel(); e.body.setAngvel({ x: 0, y: a.y, z: 0 }, true); }
  }
  // Which way a part faces right now (its own +X / +Y / +Z).
  function dirOf(p, axis) {
    const q = p.entry.curQuat.clone().multiply(p.localQuat);
    return new THREE.Vector3(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0).applyQuaternion(q);
  }
  // Parts that fell out of the world have no body any more: touching it would crash the engine,
  // so changes to them are just remembered (the part is gone anyway).
  function setCollide(p, on) {
    p.collide = on;
    if (!p.entry.removed) p.collider.setCollisionGroups(on ? 0xffffffff : GHOST_GROUPS);
  }
  // Anchor / unanchor: rebuild its object (fixed if anything in it is anchored, else loose).
  function setAnchored(p, on) {
    if (p.anchored === on || p.entry.removed) return [];
    p.anchored = on;
    return split(p.entry, true);
  }

  function resetMeshes() {
    for (const p of live) if (p.mesh) p.mesh.visible = true;
  }

  return {
    RAPIER, world, live, voidY, step, carry, resetMeshes,
    netObjects: () => bodies.filter((e) => e.type === "dynamic" && !e.split),
    byNetId: (id) => netMap.get(id), breakWelds, brokenWelds: () => [...broken], welds,
    setOwned, setNet, readState, remove, movePart, resizePart, setCollide, setAnchored,
    getVel, getAngVel, setVel, setAngVel, setUpright, dirOf,
    partOf: (collider) => (collider ? byCollider.get(collider.handle) : null),
    dispose() { world.free(); },
  };
}
