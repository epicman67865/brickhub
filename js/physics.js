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

  for (const group of assemblies(game)) {
    const mover = group.find((p) => p.move || p.spin);
    const anchored = group.some((p) => p.anchored !== false);
    const type = mover ? "kinematic" : anchored ? "fixed" : "dynamic";
    // Moving objects turn around the moving part; loose objects use the middle of their parts.
    const origin = mover ? [...mover.pos] : [0, 1, 2].map((i) => group.reduce((s, p) => s + p.pos[i], 0) / group.length);
    const desc = type === "fixed" ? RAPIER.RigidBodyDesc.fixed()
      : type === "kinematic" ? RAPIER.RigidBodyDesc.kinematicPositionBased()
      : RAPIER.RigidBodyDesc.dynamic().setCcdEnabled(true).setLinearDamping(0.05)
        // Round things get some rolling resistance so they eventually stop instead of rolling forever.
        .setAngularDamping(group.some((p) => p.shape === "ball" || p.shape === "cylinder") ? 1.5 : 0.3);
    desc.setTranslation(...origin);
    const body = world.createRigidBody(desc);
    const entry = {
      type, body, origin, mover, members: [],
      // Multiplayer: loose objects are named by their first part's id (same for everyone),
      // simulated here when "owned", otherwise driven toward the owner's broadcast ("net").
      netId: type === "dynamic" ? group.map((p) => p.id).sort()[0] : null, owned: true, net: null,
      prevPos: new THREE.Vector3(...origin), prevQuat: new THREE.Quaternion(),
      curPos: new THREE.Vector3(...origin), curQuat: new THREE.Quaternion(), removed: false,
    };
    for (const p of group) {
      const localPos = new THREE.Vector3(p.pos[0] - origin[0], p.pos[1] - origin[1], p.pos[2] - origin[2]);
      const localQuat = partQuat(p);
      let cd = null;
      if (p.shape === "wedge") cd = RAPIER.ColliderDesc.convexHull(new Float32Array(WEDGE.map((v, i) => v * p.size[i % 3])));
      else if (p.shape === "ball") cd = RAPIER.ColliderDesc.ball(p.size[0] / 2);
      else if (p.shape === "cylinder") cd = RAPIER.ColliderDesc.cylinder(p.size[1] / 2, p.size[0] / 2);
      if (!cd) cd = RAPIER.ColliderDesc.cuboid(p.size[0] / 2, p.size[1] / 2, p.size[2] / 2);
      if (p.collide === false) cd.setCollisionGroups(GHOST_GROUPS);
      cd.setTranslation(localPos.x, localPos.y, localPos.z)
        .setRotation({ x: localQuat.x, y: localQuat.y, z: localQuat.z, w: localQuat.w })
        .setFriction(p.material === "ice" ? 0.02 : 0.6)
        .setDensity(1);
      const collider = world.createCollider(cd, body);
      const lp = {
        ...structuredClone(p), entry, collider, localPos, localQuat, mesh: meshById.get(p.id),
        base: [...p.pos], angle: (p.rot * Math.PI) / 2, delta: [0, 0, 0], dAngle: 0,
      };
      Object.assign(lp, partBounds(lp));
      byCollider.set(collider.handle, lp);
      live.push(lp);
      entry.members.push(lp);
    }
    if (type !== "fixed") bodies.push(entry);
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
    if (!e || e.type === "fixed" || e.removed) return null;
    const local = point.clone().sub(e.prevPos).applyQuaternion(e.prevQuat.clone().invert());
    const moved = local.applyQuaternion(e.curQuat).add(e.curPos);
    const turn = new THREE.Euler().setFromQuaternion(e.curQuat.clone().multiply(e.prevQuat.clone().invert()), "YXZ").y;
    return { point: moved, turn };
  }

  function resetMeshes() {
    for (const p of live) if (p.mesh) p.mesh.visible = true;
  }

  return {
    RAPIER, world, live, voidY, step, carry, resetMeshes,
    netObjects: () => bodies.filter((e) => e.type === "dynamic"),
    setOwned, setNet, readState, remove,
    partOf: (collider) => (collider ? byCollider.get(collider.handle) : null),
    dispose() { world.free(); },
  };
}
