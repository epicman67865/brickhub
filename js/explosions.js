// Rockets and explosions.
//  - Rockets fly straight. Only the shooter's screen decides what a rocket hits; everyone else
//    draws it flying and then gets told where it blew up.
//  - An explosion hurts and knocks back players in range (each player works out their own),
//    throws loose objects (the shooter pushes them and takes them over for a moment), and breaks
//    welds in range so welded builds come apart. Anchored parts never move.
import * as THREE from "three";
import { buildRocket, TOOLS } from "./tools.js";
import { distToPart } from "./world.js";

export const BLAST = {
  radius: 14,        // studs
  damage: 100,       // at the middle; falls off to minDamage at the edge
  minDamage: 10,
  selfScale: 0.5,    // your own rockets hurt you half as much (rocket jumps!)
  push: 100,         // studs/s given to loose objects at the middle
  playerPush: 110,   // studs/s given to players at the middle
};

const UP = new THREE.Vector3(0, 1, 0);
const FWD = new THREE.Vector3(0, 0, 1);

export function createExplosions({ scene, camera, physics, player, sync = null, room = null, solidMeshes, onSelfBlast, targets = () => [], onExplode = null }) {
  const me = room ? room.uid : "local";
  const myName = room ? room.name : "You";
  const rockets = [];
  const effects = [];   // running visual effects: { update(t) → false when done }
  let shake = 0;

  // One reusable light for flashes (adding lights later makes three.js recompile shaders = stutter).
  const flashLight = new THREE.PointLight(0xffa040, 0, 80, 1.5);
  scene.add(flashLight);


  // ── Rockets ──
  function spawnRocket({ id, from, name, origin, dir, local, credit = null }) {
    const mesh = buildRocket();
    mesh.quaternion.setFromUnitVectors(FWD, dir);
    mesh.position.copy(origin);
    scene.add(mesh);
    const rk = { id, from, name, pos: origin.clone(), dir: dir.clone(), mesh, local, credit, age: 0, puff: 0, def: TOOLS.rocket };
    rockets.push(rk);
    return rk;
  }
  function dropRocket(rk) {
    const i = rockets.indexOf(rk);
    if (i >= 0) rockets.splice(i, 1);
    scene.remove(rk.mesh);
    rk.mesh.traverse((o) => { o.geometry?.dispose(); });
  }

  // Fire one of ours. credit: { uid, name } when it's really an NPC's (we only simulate it).
  function fire(origin, dir, credit = null) {
    const id = room ? room.fireRocket(origin, dir, credit) : `local-${Math.random().toString(36).slice(2)}`;
    spawnRocket({ id, from: me, name: credit?.name || myName, origin, dir, local: true, credit });
  }

  // Someone else's: start it where it would be by now.
  function remoteFire(r) {
    if (rockets.some((x) => x.id === r.id)) return;
    const def = TOOLS.rocket;
    const late = Math.max(0, room.serverTime() - r.t);
    if (late > def.range / def.speed) return;
    const rk = spawnRocket({ id: r.id, from: r.from, name: r.name, origin: r.o.clone().addScaledVector(r.d, def.speed * late), dir: r.d, local: false, credit: r.credit });
    rk.age = late;
  }
  function remoteBoom(b) {
    const rk = rockets.find((x) => x.id === b.id);
    if (rk) dropRocket(rk);
    explode(b.at, { by: b.from, name: b.name, welds: b.welds, direct: b.direct, credit: b.credit });
  }
  if (room) room.watchRockets(remoteFire, remoteBoom);

  const ray = new THREE.Raycaster();
  const seg = new THREE.Vector3(), hitPt = new THREE.Vector3();
  function flyRocket(rk, dt) {
    const step = rk.def.speed * dt;
    rk.age += dt;
    if (rk.local) {
      // What's between here and where it'll be this frame?
      ray.set(rk.pos, rk.dir);
      ray.far = step;
      let best = null;
      for (const h of ray.intersectObjects(solidMeshes, false)) {
        if (!h.object.visible || h.object.userData.collide === false) continue; // fell out of the world / no-collide
        best = { d: h.distance, point: h.point };
        break;
      }
      const boxes = targets();
      if (rk.credit && !player.dead) { const p = player.pos; boxes.push({ uid: me, box: new THREE.Box3(new THREE.Vector3(p.x - 1.1, p.y, p.z - 1.1), new THREE.Vector3(p.x + 1.1, p.y + 5.3, p.z + 1.1)) }); }
      for (const target of boxes) {
        if (target.uid === rk.credit?.uid) continue; // not whoever fired it
        if (!ray.ray.intersectBox(target.box, hitPt)) continue;
        const d = hitPt.distanceTo(rk.pos);
        if (d <= step && (!best || d < best.d)) best = { d, point: hitPt.clone(), uid: target.uid };
      }
      if (best) {
        const at = best.point.clone().addScaledVector(rk.dir, -0.4); // just in front of the surface
        dropRocket(rk);
        const welds = explode(at, { by: me, name: rk.name, direct: best.uid || null, credit: rk.credit });
        if (room) room.explodeRocket(rk.id, at, welds, best.uid || null);
        return;
      }
    }
    rk.pos.addScaledVector(rk.dir, step);
    rk.mesh.position.copy(rk.pos);
    // Smoke trail.
    rk.puff += dt;
    while (rk.puff > 0.025) {
      rk.puff -= 0.025;
      smokePuff(rk.pos.clone().addScaledVector(rk.dir, -1.3), 0.35, 0.9, 0xd8d8d8, seg.set(0, 2, 0));
    }
    const life = rk.def.range / rk.def.speed;
    if (rk.age > life + (rk.local ? 0 : 1.5)) {
      dropRocket(rk);
      // Ours ran out of range: it just blows up in the air.
      if (rk.local) {
        const welds = explode(rk.pos.clone(), { by: me, name: rk.name, credit: rk.credit });
        if (room) room.explodeRocket(rk.id, rk.pos, welds, null);
      }
    }
  }

  // ── The explosion itself ──
  // by/name: who fired it. welds: which welds broke (null = work it out, we fired it).
  // Returns the welds that broke (to tell everyone).
  // credit: { uid, name } when a script's explosion was some player's doing.
  function explode(at, { by, name, welds = null, direct = null, weapon = "rocket", credit = null }) {
    const R = BLAST.radius;
    effect(at);
    const dist = at.distanceTo(camera.position);
    shake = Math.max(shake, Math.max(0, 1.4 * (1 - dist / 90)));

    // Break welds near the blast.
    if (!welds) {
      const near = new Map();
      const isNear = (id) => { if (!near.has(id)) { const p = physics.partById(id); near.set(id, !!p && !p.entry.removed && distToPart(p, at) < R); } return near.get(id); };
      welds = physics.weldList().filter((w) => isNear(w.a) || isNear(w.b)).map((w) => w.id);
    }
    const created = physics.breakWelds(welds);
    sync?.adopt(created);

    // Throw loose objects. The shooter pushes them (and owns them for now); everyone agrees on that.
    for (const e of physics.netObjects()) {
      if (e.removed) continue;
      let near = Infinity, nearPart = null;
      for (const p of e.members) { const d = distToPart(p, at); if (d < near) { near = d; nearPart = p; } }
      if (near >= R) continue;
      if (sync) sync.assign(e, room.isPresent(by) ? by : room.hostUid());
      if (!e.owned) continue;
      const f = 1 - near / R;
      const c = e.body.translation();
      const dir = new THREE.Vector3(c.x - at.x, c.y - at.y, c.z - at.z);
      if (dir.lengthSq() < 0.01) dir.set(0, 1, 0);
      dir.normalize().addScaledVector(UP, 0.35).normalize();
      const m = e.body.mass();
      const imp = dir.multiplyScalar(BLAST.push * f * m);
      // Push at the part nearest the blast so it spins a bit, like it got hit on that side.
      const pp = nearPart.pos;
      const hitAt = { x: c.x + (pp[0] - c.x) * 0.5, y: c.y + (pp[1] - c.y) * 0.5, z: c.z + (pp[2] - c.z) * 0.5 };
      e.body.wakeUp();
      e.body.applyImpulseAtPoint({ x: imp.x, y: imp.y, z: imp.z }, hitAt, true);
      sync?.send(e);
    }

    onExplode?.({ at, radius: R, damage: (f) => Math.round(BLAST.minDamage + (BLAST.damage - BLAST.minDamage) * f), by: credit?.uid || (by === "game" ? "" : by), weapon, direct });

    // Us: damage and knockback.
    if (!player.dead) {
      const center = player.pos.clone().add(new THREE.Vector3(0, 2.6, 0));
      const d = Math.max(0, center.distanceTo(at) - 1.2); // measure to the body, not its middle
      if (d < R || direct === me) {
        const f = direct === me ? 1 : 1 - d / R;
        let dmg = direct === me ? BLAST.damage : Math.round(BLAST.minDamage + (BLAST.damage - BLAST.minDamage) * f);
        if (by === me && !credit) dmg = Math.round(dmg * BLAST.selfScale);
        const away = center.clone().sub(at);
        if (away.lengthSq() < 0.01) away.set(0, 1, 0);
        away.normalize();
        player.impulse(away.multiplyScalar(BLAST.playerPush * f).add(new THREE.Vector3(0, 45 * f, 0)));
        onSelfBlast?.({ d: dmg, n: credit?.name || (by === me ? myName : name), from: credit?.uid || (by === "game" ? "" : by), self: credit ? credit.uid === me : by === me, w: weapon });
      }
    }
    return welds;
  }

  // ── Visuals ──
  const sphereGeo = new THREE.SphereGeometry(1, 16, 12);
  const debrisGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
  const ringGeo = new THREE.RingGeometry(0.85, 1, 40);
  function addEffect(obj, dur, tick) {
    scene.add(obj);
    effects.push({ obj, dur, t: 0, tick });
  }
  function smokePuff(pos, size, dur, color, drift) {
    const m = new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, depthWrite: false }));
    m.position.copy(pos);
    m.scale.setScalar(size);
    const v = drift.clone();
    addEffect(m, dur, (k, dt) => {
      m.position.addScaledVector(v, dt);
      m.scale.setScalar(size * (1 + k * 2.5));
      m.material.opacity = 0.55 * (1 - k);
    });
  }
  function effect(at) {
    const R = BLAST.radius;
    // Fireball, bright core, then smoke.
    const fire = new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ color: 0xff7a1a, transparent: true, depthWrite: false }));
    fire.position.copy(at);
    addEffect(fire, 0.45, (k) => { fire.scale.setScalar(1 + R * 0.7 * Math.sqrt(k)); fire.material.opacity = 1 - k; fire.material.color.setHSL(0.08 - k * 0.06, 1, 0.55 - k * 0.2); });
    const core = new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ color: 0xfff2b0, transparent: true, depthWrite: false }));
    core.position.copy(at);
    addEffect(core, 0.2, (k) => { core.scale.setScalar(1 + R * 0.4 * k); core.material.opacity = 1 - k; });
    // Shockwave ring.
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffe0a0, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
    ring.position.copy(at);
    ring.rotation.x = -Math.PI / 2;
    addEffect(ring, 0.35, (k) => { ring.scale.setScalar(1 + R * 1.3 * k); ring.material.opacity = 0.8 * (1 - k); });
    for (let i = 0; i < 9; i++) {
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).normalize();
      smokePuff(at.clone().addScaledVector(dir, R * 0.25 * Math.random()), 1.6 + Math.random() * 1.5, 1.6 + Math.random() * 0.8,
        new THREE.Color().setHSL(0, 0, 0.18 + Math.random() * 0.2).getHex(), dir.multiplyScalar(4 + Math.random() * 6).add(new THREE.Vector3(0, 3, 0)));
    }
    // Debris.
    const debrisMat = new THREE.MeshLambertMaterial({ color: 0x3a3330 });
    for (let i = 0; i < 14; i++) {
      const d = new THREE.Mesh(debrisGeo, debrisMat);
      d.position.copy(at);
      d.scale.setScalar(0.5 + Math.random());
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9 + 0.3, Math.random() - 0.5).normalize().multiplyScalar(30 + Math.random() * 40);
      const spin = new THREE.Vector3(Math.random(), Math.random(), Math.random()).multiplyScalar(12);
      addEffect(d, 1.3, (k, dt) => {
        v.y -= 120 * dt;
        d.position.addScaledVector(v, dt);
        d.rotation.x += spin.x * dt; d.rotation.y += spin.y * dt;
        if (k > 0.99) d.material = debrisMat; // shared material: nothing to dispose
      });
    }
    // Flash of light.
    flashLight.position.copy(at);
    flashLight.intensity = 400;
  }

  // ── Every frame ──
  function update(dt) {
    for (const rk of [...rockets]) flyRocket(rk, dt);
    for (let i = effects.length - 1; i >= 0; i--) {
      const fx = effects[i];
      fx.t += dt;
      const k = Math.min(1, fx.t / fx.dur);
      fx.tick(k, dt);
      if (k >= 1) {
        scene.remove(fx.obj);
        if (fx.obj.material && fx.obj.material.transparent) fx.obj.material.dispose();
        effects.splice(i, 1);
      }
    }
    flashLight.intensity *= Math.exp(-dt * 14);
    if (shake > 0.01) {
      camera.position.add(new THREE.Vector3((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake));
      shake *= Math.exp(-dt * 7);
    } else shake = 0;
  }

  function dispose() {
    for (const rk of [...rockets]) dropRocket(rk);
    for (const fx of effects) scene.remove(fx.obj);
    effects.length = 0;
    scene.remove(flashLight);
  }

  // An explosion made by a script (nobody fired it).
  function blast(at, credit = null) { return explode(at, { by: "game", name: "An explosion", weapon: "blast", credit }); }

  return { fire, explode, blast, update, dispose, get rockets() { return rockets; } };
}
