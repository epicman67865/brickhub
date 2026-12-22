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
const ZERO = { x: 0, y: 0, z: 0 };
const v3 = (o) => new THREE.Vector3(o.x, o.y, o.z);
const yawOf = (q) => new THREE.Euler().setFromQuaternion(q, "YXZ").y;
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
  const scriptMoved = new Set(); // anchored objects a script moved this frame
  const bodies = [];            // every non-fixed body: { type, body, members, origin, mover, prev*, cur* }
  const live = [];              // live copies of every physical part (position kept up to date)

  // Which contacts count for "on hit": everything except two anchored things next to each other.
  const HIT_TYPES = RAPIER.ActiveCollisionTypes.DEFAULT | RAPIER.ActiveCollisionTypes.KINEMATIC_FIXED | RAPIER.ActiveCollisionTypes.KINEMATIC_KINEMATIC;
  const netMap = new Map();      // loose object name → its current entry (changes when welds break)
  const identity = new THREE.Quaternion();
  const tmpV = new THREE.Vector3();

  function colliderDesc(p) {
    let cd = null;
    if (p.shape === "wedge") cd = RAPIER.ColliderDesc.convexHull(new Float32Array(WEDGE.map((v, i) => v * p.size[i % 3])));
    else if (p.shape === "ball") cd = RAPIER.ColliderDesc.ball(p.size[0] / 2);
    else if (p.shape === "cylinder") cd = RAPIER.ColliderDesc.cylinder(p.size[1] / 2, p.size[0] / 2);
    if (!cd) cd = RAPIER.ColliderDesc.cuboid(p.size[0] / 2, p.size[1] / 2, p.size[2] / 2);
    if (p.collide === false) cd.setCollisionGroups(GHOST_GROUPS);
    if (p.wantsHit) cd.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS).setActiveCollisionTypes(HIT_TYPES);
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
    lp.pos = [worldPos.x, worldPos.y, worldPos.z];
    (lp.wq ||= new THREE.Quaternion()).copy(worldQuat);
    Object.assign(lp, partBounds(lp));
    byCollider.set(lp.collider.handle, lp);
    entry.members.push(lp);
  }
  const typeOf = (parts, mover) => (mover ? "kinematic" : parts.some((p) => p.anchored !== false) ? "fixed" : "dynamic");

  // ── Welds: id → { id, a, b }. The game's own welds are "0", "1", ... (same for everyone);
  // welds made while playing (clones, scripts) get their own ids. ──
  const welds = new Map(), weldsOf = new Map(); // weldsOf: part id → Set of weld ids
  const broken = new Set();
  function recordWeld(id, a, b) {
    id = String(id);
    if (broken.has(id) || welds.has(id)) return false;
    welds.set(id, { id, a, b });
    for (const x of [a, b]) { if (!weldsOf.has(x)) weldsOf.set(x, new Set()); weldsOf.get(x).add(id); }
    return true;
  }
  function forgetWeld(id) {
    const w = welds.get(id);
    if (!w) return;
    welds.delete(id);
    weldsOf.get(w.a)?.delete(id);
    weldsOf.get(w.b)?.delete(id);
  }
  (game.welds || []).forEach(([a, b], i) => recordWeld(i, a, b));

  const liveById = new Map();
  const GONE = { removed: true, type: "gone", members: [], owned: false, curPos: new THREE.Vector3(), curQuat: new THREE.Quaternion() };
  function addLive(p, mesh) {
    const wq = partQuat(p);
    const lp = {
      ...structuredClone(p), mesh, wq,
      // base/baseQuat: the pose it was designed (or cloned) in. Bodies measure their turn from it,
      // so everyone in a multiplayer game describes the same object the same way.
      base: [...p.pos], baseQuat: wq.clone(), angle: yawOf(wq), delta: [0, 0, 0], dAngle: 0, entry: GONE,
    };
    live.push(lp);
    liveById.set(lp.id, lp);
    return lp;
  }

  // Sort parts into objects by the welds between them, and give each object a fresh body.
  // Used for everything: starting up, breaking, welding, anchoring, cloning and destroying.
  // Parts keep where they are and how fast they were going.
  function build(members) {
    const ids = new Set(members.map((p) => p.id));
    const parent = new Map(members.map((p) => [p.id, p.id]));
    const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    for (const p of members) for (const id of weldsOf.get(p.id) || []) { const w = welds.get(id); if (ids.has(w.a) && ids.has(w.b)) parent.set(find(w.a), find(w.b)); }
    const comps = new Map();
    for (const lp of members) { const r = find(lp.id); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(lp); }
    const olds = new Map(); // old entry → how it was moving
    for (const lp of members) if (!olds.has(lp.entry)) {
      const e = lp.entry, dyn = e.type === "dynamic" && !e.removed;
      olds.set(e, { dyn, lin: dyn ? e.body.linvel() : ZERO, ang: dyn ? e.body.angvel() : ZERO });
    }
    for (const e of olds.keys()) if (!e.removed) retire(e);
    const created = [];
    for (const parts of comps.values()) {
      const mover = parts.find((p) => p.entry.mover === p) || parts.find((p) => p.move || p.spin) || null;
      const type = typeOf(parts, mover);
      const was = new Map(parts.map((lp) => [lp.entry, olds.get(lp.entry)]));
      let entry;
      if (type === "kinematic") {
        // Anything joining a moving object: work out where it sits when the mover is at its start.
        const inv = mover.wq.clone().invert();
        for (const lp of parts) if (lp.entry.mover !== mover && lp !== mover && lp.entry !== GONE) {
          const off = new THREE.Vector3(...lp.pos).sub(new THREE.Vector3(...mover.pos)).applyQuaternion(inv).applyQuaternion(mover.baseQuat);
          lp.base = mover.base.map((v, i) => v + off.getComponent(i));
          lp.baseQuat = mover.baseQuat.clone().multiply(inv).multiply(lp.wq);
        }
        entry = makeEntry(type, [...mover.base], identity, mover, parts);
        for (const lp of parts) attach(entry, lp, new THREE.Vector3(...lp.base), lp.baseQuat.clone());
        drive(entry, clock, true);
        placeMembers(entry);
      } else {
        const key = parts.reduce((a, b) => (a.id < b.id ? a : b));
        const turn = key.wq.clone().multiply(key.baseQuat.clone().invert()).normalize();
        const c = [0, 1, 2].map((i) => parts.reduce((t, lp) => t + lp.pos[i], 0) / parts.length);
        const at = parts.map((lp) => [new THREE.Vector3(...lp.pos), lp.wq.clone()]);
        entry = makeEntry(type, c, turn, null, parts);
        parts.forEach((lp, i) => attach(entry, lp, at[i][0], at[i][1]));
        if (type === "dynamic") {
          if ([...was.keys()].some((e) => e.upright)) setUpright(entry, true);
          // Joined objects share their speed (by number of parts).
          const lin = new THREE.Vector3(), ang = new THREE.Vector3();
          let n = 0;
          for (const [e, m] of was) { const k = e === GONE ? 0 : parts.filter((lp) => lp.wasIn === e).length || 1; if (!m.dyn && e !== GONE && was.size > 1) { n += k; continue; } lin.addScaledVector(v3(m.lin), k); ang.addScaledVector(v3(m.ang), k); n += k; }
          if (n) { entry.body.setLinvel(lin.divideScalar(n), true); entry.body.setAngvel(ang.divideScalar(n), true); }
          const followed = [...was.keys()].find((e) => e !== GONE && e.type === "dynamic" && !e.owned);
          if (followed) { // keep following the owner until told otherwise
            entry.owned = false;
            entry.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
            for (const e of was.keys()) if (e.net && e.netId === entry.netId) entry.net = e.net;
          }
        }
      }
      created.push(entry);
    }
    for (const lp of members) delete lp.wasIn;
    return created;
  }
  // Rebuild some existing objects, e.g. after their welds changed.
  function regroup(entries, without = null) {
    const members = [];
    for (const e of new Set(entries)) if (!e.removed) for (const lp of e.members) if (!without?.has(lp)) { lp.wasIn = e; members.push(lp); }
    for (const e of new Set(entries)) if (!e.removed && without && e.members.every((lp) => without.has(lp))) retire(e);
    return members.length ? build(members) : [];
  }

  for (const p of game.parts) if (p.kind !== "tool") addLive(p, meshById.get(p.id));
  let clock = timeSource ? timeSource() : 0, acc = 0;
  build([...live]);

  // Break welds by id. (Ids we don't know yet are remembered: their clone may still be on its way.)
  function breakWelds(list) {
    const hit = new Set();
    for (const raw of list) {
      const id = String(raw);
      if (broken.has(id)) continue;
      broken.add(id);
      const w = welds.get(id);
      if (!w) continue;
      forgetWeld(id);
      const a = liveById.get(w.a), b = liveById.get(w.b);
      if (a && a.entry === b?.entry && !a.entry.removed) hit.add(a.entry);
    }
    // Objects that are still in one piece (other welds hold them) don't need rebuilding.
    return regroup([...hit].filter(cameApart));
  }
  function cameApart(e) {
    const seen = new Set([e.members[0].id]), todo = [e.members[0].id];
    while (todo.length) for (const id of weldsOf.get(todo.pop()) || []) { const w = welds.get(id); for (const x of [w.a, w.b]) if (!seen.has(x) && liveById.get(x)?.entry === e) { seen.add(x); todo.push(x); } }
    return seen.size < e.members.length;
  }
  function addWeld(id, a, b) {
    const pa = liveById.get(a), pb = liveById.get(b);
    if (!pa || !pb || pa === pb || pa.entry.removed || pb.entry.removed || !recordWeld(id, a, b)) return [];
    return pa.entry === pb.entry ? [] : regroup([pa.entry, pb.entry]);
  }
  // New parts while playing (clones). list: [{ part, mesh }], weldList: [{ id, a, b }].
  function addParts(list, weldList = []) {
    const lps = list.map(({ part, mesh }) => addLive(part, mesh));
    for (const w of weldList) recordWeld(w.id, w.a, w.b);
    return { parts: lps, created: build(lps) };
  }
  // Take parts out for good. Whatever they were welded to carries on without them.
  function removeParts(lps) {
    const out = new Set(lps), entries = new Set(lps.map((p) => p.entry));
    for (const p of lps) for (const id of [...(weldsOf.get(p.id) || [])]) forgetWeld(id);
    const created = regroup(entries, out);
    for (const e of entries) if (e.removed) { // (e.g. it fell out of the world earlier)
      const i = bodies.indexOf(e);
      if (i >= 0) bodies.splice(i, 1);
      if (netMap.get(e.netId) === e) netMap.delete(e.netId);
    }
    for (const p of lps) {
      p.entry = GONE;
      p.gone = true;
      if (p.mesh) p.mesh.visible = false;
      liveById.delete(p.id);
      weldsOf.delete(p.id);
    }
    for (let i = live.length - 1; i >= 0; i--) if (out.has(live[i])) live.splice(i, 1);
    return created;
  }
  function retire(e) {
    e.removed = true;
    e.split = true;
    for (const lp of e.members) byCollider.delete(lp.collider.handle);
    world.removeRigidBody(e.body);
    const i = bodies.indexOf(e);
    if (i >= 0) bodies.splice(i, 1);
  }

  const voidY = Math.min(0, ...live.map((p) => p.min[1] + Math.min(0, p.move?.by[1] || 0))) - 80;

  // Where a driven (moving/spinning) object should be at time t.
  function drive(entry, t, now = false) {
    const m = entry.mover;
    const pos = new THREE.Vector3(...entry.origin);
    if (m.move) {
      const f = (1 - Math.cos((Math.PI * t) / m.move.time)) / 2; // 0 → 1 → 0, smoothly
      pos.x += m.move.by[0] * f; pos.y += m.move.by[1] * f; pos.z += m.move.by[2] * f;
    }
    const q = m.spin ? yawQuat((m.spin * Math.PI / 180) * t) : new THREE.Quaternion();
    const r = { x: q.x, y: q.y, z: q.z, w: q.w };
    if (now) { entry.body.setTranslation(pos, true); entry.body.setRotation(r, true); return; }
    entry.body.setNextKinematicTranslation(pos);
    entry.body.setNextKinematicRotation(r);
  }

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
      e.prevPos.copy(e.snap ? e.snap.pos : e.curPos);
      e.prevQuat.copy(e.snap ? e.snap.quat : e.curQuat);
      if (!e.snap || e.removed) scriptMoved.delete(e);
      e.snap = null;
    }
    const target = timeSource ? timeSource() : clock + dt;
    acc += Math.min(dt, 0.1);
    const n = Math.min(6, Math.floor(acc / STEP));
    acc -= n * STEP;
    for (let i = 0; i < n; i++) {
      const t = target - (n - 1 - i) * STEP;
      for (const e of bodies) if (e.type === "kinematic" && !e.removed) drive(e, t);
      for (const e of bodies) if (e.type === "dynamic" && !e.owned && e.net && !e.removed) follow(e);
      if (hitCb) for (const e of bodies) if (e.type === "dynamic" && !e.removed) { const v = e.body.linvel(); (e.vel ||= new THREE.Vector3()).set(v.x, v.y, v.z); }
      world.step(events);
      events.drainCollisionEvents((h1, h2, started) => { if (started && hitCb) hits.push([byCollider.get(h1), byCollider.get(h2)]); });
    }
    clock = target;
    for (const e of bodies) {
      if (e.removed) continue;
      readBody(e, e.curPos, e.curQuat);
      if (e.type === "dynamic" && e.owned && e.curPos.y < voidY) { remove(e); e.fellOut = true; continue; } // fell out of the world
      if (e.type === "dynamic" && e.prevPos.equals(e.curPos) && e.prevQuat.equals(e.curQuat) && e.rested) continue; // hasn't moved
      e.rested = e.prevPos.equals(e.curPos) && e.prevQuat.equals(e.curQuat);
      for (const p of e.members) {
        tmpV.copy(p.localPos).applyQuaternion(e.curQuat).add(e.curPos);
        const old = p.pos;
        p.pos = [tmpV.x, tmpV.y, tmpV.z];
        p.delta = p.pos.map((v, i) => v - old[i]);
        p.wq.copy(e.curQuat).multiply(p.localQuat);
        const a = yawOf(p.wq);
        p.dAngle = a - p.angle;
        p.angle = a;
        Object.assign(p, partBounds(p));
        if (p.mesh) {
          p.mesh.position.copy(tmpV);
          p.mesh.quaternion.copy(p.wq);
        }
      }
    }
    if (hits.length) {
      const now = performance.now();
      for (const [a, b] of hits.splice(0)) {
        if (!a || !b || a.gone || b.gone) continue;
        const key = a.id < b.id ? `${a.id} ${b.id}` : `${b.id} ${a.id}`;
        if (now - (hitAt.get(key) || -1e9) < 100) continue; // bouncing in place: once is enough
        if (hitAt.size > 5000) hitAt.clear();
        hitAt.set(key, now);
        const speed = tmpV.copy(a.entry.vel || ZERO).sub(b.entry.vel || ZERO).length();
        if (a.wantsHit) hitCb(a, b, speed);
        if (b.wantsHit && !b.gone && !a.gone) hitCb(b, a, speed);
      }
    }
  }
  // "on hit" for a part: tell the callback when it bumps into another part, and how fast.
  let hitCb = null;
  const hits = [], hitAt = new Map(), events = new RAPIER.EventQueue(true);
  function watchHit(p) {
    if (p.wantsHit) return;
    p.wantsHit = true;
    if (!p.entry.removed) { p.collider.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS); p.collider.setActiveCollisionTypes(HIT_TYPES); }
  }
  // What a straight line hits first: { part, point, normal, distance } or null.
  function raycast(from, dir, max, skip) {
    const h = world.castRayAndGetNormal(new RAPIER.Ray(from, dir), max, true, undefined, undefined, undefined, undefined,
      (c) => { const p = byCollider.get(c.handle); return !!p && p.collide !== false && !skip?.has(p); });
    if (!h) return null;
    const d = h.timeOfImpact ?? h.toi;
    return { part: byCollider.get(h.collider.handle), distance: d, normal: v3(h.normal), point: v3(dir).multiplyScalar(d).add(v3(from)) };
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
  // Recompute where an object's parts are right now (after we moved its body by hand).
  function placeMembers(e) {
    readBody(e, e.curPos, e.curQuat);
    e.prevPos.copy(e.curPos);
    e.prevQuat.copy(e.curQuat);
    for (const p of e.members) {
      tmpV.copy(p.localPos).applyQuaternion(e.curQuat).add(e.curPos);
      p.pos = [tmpV.x, tmpV.y, tmpV.z];
      p.wq.copy(e.curQuat).multiply(p.localQuat);
      p.angle = yawOf(p.wq);
      Object.assign(p, partBounds(p));
      if (p.mesh) {
        p.mesh.position.copy(tmpV);
        p.mesh.quaternion.copy(p.wq);
      }
    }
    e.rested = false;
  }
  // Move and/or turn a part, and everything welded to it, so the part ends up at `to` facing `quat`
  // (either can be null: leave it as it is).
  function movePart(p, to, quat = null) {
    const e = p.entry;
    if (e.removed) return [];
    const at = new THREE.Vector3(...p.pos), goal = to ? new THREE.Vector3(...to) : at.clone();
    const dq = quat ? quat.clone().multiply(p.wq.clone().invert()).normalize() : null;
    if (e.type === "kinematic") { // moving/spinning: shift its whole track
      if (to) { const d = goal.clone().sub(at); e.origin = e.origin.map((v, i) => v + d.getComponent(i)); for (const m of e.members) m.base = m.base.map((v, i) => v + d.getComponent(i)); }
      if (!dq) return [];
      const c = new THREE.Vector3(...p.base);
      for (const m of e.members) {
        const b = new THREE.Vector3(...m.base).sub(c).applyQuaternion(dq).add(c);
        m.base = [b.x, b.y, b.z];
        m.baseQuat.premultiply(dq);
      }
      return regroup([e]);
    }
    if (e.type === "fixed") {
      e.snap ||= { pos: e.curPos.clone(), quat: e.curQuat.clone() };
      scriptMoved.add(e);
      for (const m of e.members.slice(0, 40)) world.contactPairsWith(m.collider, (c) => c.parent()?.wakeUp()); // things resting on it
    }
    const bp = v3(e.body.translation()).sub(at), bq = new THREE.Quaternion().copy(e.body.rotation());
    if (dq) { bp.applyQuaternion(dq); bq.premultiply(dq).normalize(); }
    bp.add(goal);
    e.body.setTranslation(bp, true);
    if (dq) e.body.setRotation({ x: bq.x, y: bq.y, z: bq.z, w: bq.w }, true);
    if (e.type === "dynamic") {
      if (to) e.body.setLinvel(ZERO, true); // turning keeps its speed, so scripts can steer with it
      e.body.setAngvel(ZERO, true);
    }
    const { prevPos, prevQuat } = e, keep = e.type === "fixed" ? [prevPos.clone(), prevQuat.clone()] : null;
    placeMembers(e);
    if (keep) { prevPos.copy(keep[0]); prevQuat.copy(keep[1]); }
    return [];
  }
  function resizePart(p, size) {
    const e = p.entry;
    p.size = size;
    if (e.removed) return;
    byCollider.delete(p.collider.handle);
    world.removeCollider(p.collider, true);
    const cd = colliderDesc(p)
      .setTranslation(p.localPos.x, p.localPos.y, p.localPos.z)
      .setRotation({ x: p.localQuat.x, y: p.localQuat.y, z: p.localQuat.z, w: p.localQuat.w });
    p.collider = world.createCollider(cd, e.body);
    byCollider.set(p.collider.handle, p);
    Object.assign(p, partBounds(p));
    if (e.type === "dynamic") e.body.wakeUp();
  }
  // Motion of a loose object (velocity in studs/s, turning in radians/s).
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
    return new THREE.Vector3(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0).applyQuaternion(p.wq);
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
    return regroup([p.entry]);
  }

  function resetMeshes() {
    for (const p of live) if (p.mesh) p.mesh.visible = true;
  }

  return {
    RAPIER, world, live, voidY, step, carry, resetMeshes,
    netObjects: () => bodies.filter((e) => e.type === "dynamic" && !e.split),
    byNetId: (id) => netMap.get(id), breakWelds, addWeld, addParts, removeParts, partById: (id) => liveById.get(id),
    weldList: () => [...welds.values()], weldsOn: (id) => [...(weldsOf.get(id) || [])].map((w) => welds.get(w)),
    brokenWelds: () => [...broken], watchHit, onHit(cb) { hitCb = cb; }, raycast,
    // Anchored objects scripts moved just now (they push players out of the way).
    movedParts: () => { const out = []; for (const e of scriptMoved) if (!e.removed) out.push(...e.members); return out; },
    setOwned, setNet, readState, remove, movePart, resizePart, setCollide, setAnchored,
    getVel, getAngVel, setVel, setAngVel, setUpright, dirOf,
    partOf: (collider) => (collider ? byCollider.get(collider.handle) : null),
    dispose() { events.free(); world.free(); },
  };
}
