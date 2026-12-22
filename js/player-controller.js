// Movement, camera and part behaviours for one local player, on top of the physics world
// (js/physics.js). Used by both play.html and the editor's Play-test mode.
//
// The player is a box moved by Rapier's character controller: it walks up small ledges and
// ramps, sticks to the ground going down slopes, rides moving/spinning/loose objects, and pushes
// loose objects out of the way. Kill/win/checkpoint/bounce parts are found by touching them.
import * as THREE from "three";
import { buildAvatar } from "./avatar-model.js";
import { GRAVITY } from "./physics.js";

// Roblox-ish numbers (studs and seconds)
const HALF = 1;        // player half-width (x/z)
const HEIGHT = 5.2;    // player height
const SPEED = 16; // defaults; scripts can change them per player
const JUMP = 50;
const BOUNCE = 110;
const STEP_UP = 1.1;   // walk up ledges this tall without jumping
const SNAP_DOWN = 0.6; // stick to the ground when walking down slopes
const ICE_GRIP = 1.6;  // lower = slipperier
const SKIN = 0.03;     // tiny gap the controller keeps from surfaces

// physics: from createPhysics(). It's stepped here, once per frame, before the player moves.
// onDeath(cause): if given, dying hands control to the caller (the HP/tool system), which calls
// revive() when it's time to come back. Without it, the player just respawns straight away.
// seats (multiplayer, optional): { claim(id) → Promise<bool>, release(id), taken(id) → bool } so
// only one person sits in each seat.
export function createPlayer({ scene, camera, canvas, sun, physics, meshes = [], avatarColors, cosmetics, onWin, onDie, onCheckpoint, onDeath, seats = null }) {
  const { RAPIER, world } = physics;
  const listen = new AbortController();
  const opts = { signal: listen.signal };

  const spawn = physics.live.find((p) => p.kind === "spawn");
  const spinners = physics.live.filter((p) => p.spin);
  const pushers = physics.live.filter((p) => p.move && !p.spin);

  // The player's collision box (slightly rounded so it doesn't snag on seams between parts).
  const collider = world.createCollider(RAPIER.ColliderDesc.roundCuboid(HALF - 0.1, HEIGHT / 2 - 0.1, HALF - 0.1, 0.1));
  const kcc = world.createCharacterController(SKIN);
  kcc.enableAutostep(STEP_UP, 0.2, false);
  kcc.enableSnapToGround(SNAP_DOWN);
  kcc.setMaxSlopeClimbAngle((80 * Math.PI) / 180);
  kcc.setMinSlopeSlideAngle((80 * Math.PI) / 180);
  kcc.setApplyImpulsesToDynamicBodies(true);
  kcc.setCharacterMass(50);
  // Things we can bump into: not ourselves, and not parts set to "no collide".
  const notMe = (c) => c.handle !== collider.handle && physics.partOf(c)?.collide !== false;
  const touchShape = new RAPIER.Cuboid(HALF + 0.06, HEIGHT / 2 + 0.06, HALF + 0.06);
  const bodyShape = new RAPIER.Cuboid(HALF, HEIGHT / 2, HALF);
  const noTurn = { x: 0, y: 0, z: 0, w: 1 };

  const avatar = buildAvatar(avatarColors, cosmetics);
  scene.add(avatar.group);
  const pos = new THREE.Vector3(); // feet
  const vel = new THREE.Vector3();
  const knock = new THREE.Vector3(); // sideways push from explosions; fades out (fast on the ground)
  let grounded = false, ground = null;
  let knockAir = 0; // just got launched: don't count as on the ground for a moment
  const groundNormal = new THREE.Vector3(0, 1, 0);
  let touched = []; // parts we bumped into or stood on this frame (multiplayer uses it for ownership)
  let facing = 0, facingTarget = 0, walkPhase = 0, walkAmt = 0;
  let startTime = performance.now(), won = false, checkpoint = null;
  let walkSpeed = SPEED, jumpPower = JUMP;
  const hooks = { touch: null, untouch: null }; // scripts: a part started/stopped touching us
  let touchingNow = new Set();
  function doWin() { if (!won) { won = true; onWin?.(elapsed()); } }
  // Tell scripts which parts we started / stopped touching this frame.
  function reportTouches(set) {
    for (const p of set) if (!touchingNow.has(p)) hooks.touch?.(p);
    for (const p of touchingNow) if (!set.has(p)) hooks.untouch?.(p);
    touchingNow = set;
  }
  let movingInput = false;
  let dead = false;
  let leftClickLook = true; // tools switch this off so left-click can use the tool
  let seatBlocked = null;   // is an NPC in this seat?
  let spawnFor = null;      // teams: () → the spawn point for us right now, or null
  let rKeyRespawns = true;  // guns switch this off so R can reload
  let seat = null;          // the seat part we're sitting in
  let seatToken = 0;        // which sit-down a claim answer belongs to
  const noSitUntil = new Map(); // seat → time we may sit in it again (after jumping off)
  let noSitAny = 0;
  let jumpPressed = false;
  let lastSeat = null;      // the seat we last got out of: it won't take us back until we step off it

  const center = () => ({ x: pos.x, y: pos.y + HEIGHT / 2 + SKIN, z: pos.z });
  const syncCollider = () => collider.setTranslation(center());

  function respawn() {
    leaveSeat();
    const at = checkpoint || (spawnFor && spawnFor()) || spawn;
    if (at) pos.set(at.pos[0], at.max[1] + 0.05, at.pos[2]);
    else pos.set(0, 30, 0);
    vel.set(0, 0, 0); knock.set(0, 0, 0);
    ground = null;
    grounded = false;
    syncCollider();
  }
  function die(cause) {
    if (dead) return;
    if (!onDeath) { onDie?.(); respawn(); return; }
    dead = true;
    leaveSeat();
    reportTouches(new Set());
    vel.set(0, 0, 0); knock.set(0, 0, 0);
    keys.clear();
    onDeath(cause);
  }
  function revive() {
    dead = false;
    respawn();
    avatar.group.visible = true;
  }
  function restart() {
    won = false;
    checkpoint = null;
    startTime = performance.now();
    respawn();
  }

  // Spinning parts sweep into the player: shove them out (the part's rectangle, in its own frame).
  function shoveFromSpinner(p) {
    const top = p.pos[1] + p.size[1] / 2, bottom = p.pos[1] - p.size[1] / 2;
    if (pos.y + HEIGHT <= bottom || pos.y >= top - 0.3) return; // standing on it is fine
    const c = Math.cos(p.angle), s = Math.sin(p.angle);
    const dx = pos.x - p.pos[0], dz = pos.z - p.pos[2];
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    const hx = p.size[0] / 2, hz = p.size[2] / 2;
    const ox = lx - Math.min(hx, Math.max(-hx, lx)), oz = lz - Math.min(hz, Math.max(-hz, lz));
    const d = Math.hypot(ox, oz);
    if (d >= HALF) return;
    let px, pz;
    if (d > 1e-6) { px = (ox / d) * (HALF - d); pz = (oz / d) * (HALF - d); }
    else if (hx - Math.abs(lx) < hz - Math.abs(lz)) { px = Math.sign(lx || 1) * (hx - Math.abs(lx) + HALF); pz = 0; }
    else { px = 0; pz = Math.sign(lz || 1) * (hz - Math.abs(lz) + HALF); }
    pos.x += px * c + pz * s;
    pos.z += -px * s + pz * c;
  }
  // Something moved into us (any shape, any angle): the shortest way out. Being lifted counts too.
  function shoveOut(p) {
    if (p.entry.removed || p.collide === false) return;
    if (pos.x + HALF < p.min[0] || pos.x - HALF > p.max[0] || pos.z + HALF < p.min[2] || pos.z - HALF > p.max[2]) return;
    if (pos.y + HEIGHT < p.min[1] || pos.y > p.max[1]) return;
    const c = p.collider.contactShape(bodyShape, center(), noTurn, 0);
    if (!c || c.distance >= -0.01) return;
    const n = c.normal1, out = -c.distance;
    if (n.y < -0.6) return; // it's above us: don't push us into the floor
    pos.x += n.x * out; pos.y += Math.max(0, n.y) * out; pos.z += n.z * out;
  }
  // A moving platform driving into the player from the side pushes them along.
  function shoveFromMover(p) {
    if (p === ground) return;
    if (pos.x + HALF <= p.min[0] || pos.x - HALF >= p.max[0] || pos.z + HALF <= p.min[2] || pos.z - HALF >= p.max[2]) return;
    if (pos.y + HEIGHT <= p.min[1] || pos.y >= p.max[1] - 0.3) return;
    const options = [[0, p.min[0] - HALF - pos.x], [0, p.max[0] + HALF - pos.x], [2, p.min[2] - HALF - pos.z], [2, p.max[2] + HALF - pos.z]];
    const [axis, amount] = options.reduce((a, b) => (Math.abs(b[1]) < Math.abs(a[1]) ? b : a));
    pos.setComponent(axis, pos.getComponent(axis) + amount);
  }

  // ── Seats ──
  // Touching a seat sits you in it: you're stuck to it (riding along if it's on a loose cart)
  // until you press Space. Our collision box is switched off while seated so we don't shove the cart.
  const SIT_HIP = 2; // feet are this far below the seat top while sitting (leg length)
  const seatQuat = new THREE.Quaternion(), seatUp = new THREE.Vector3(), seatFwd = new THREE.Vector3();
  function canSit(p) {
    const t = performance.now();
    if (seat || dead || t < noSitAny || t < (noSitUntil.get(p) || 0)) return false;
    if (p.entry.removed || seats?.taken(p.id) || seatBlocked?.(p.id)) return false;
    return true;
  }
  function sitIn(p) {
    seat = p;
    jumpPressed = false;
    movingInput = false;
    const token = ++seatToken;
    vel.set(0, 0, 0); knock.set(0, 0, 0);
    collider.setEnabled(false);
    grounded = true;
    ground = null;
    touched = [];
    placeOnSeat();
    facing = facingTarget;
    if (seats) seats.claim(p.id).then((ok) => { if (!ok && seat === p && token === seatToken) leaveSeat(); }).catch(() => {});
  }
  function leaveSeat(jump = false) {
    if (!seat) return;
    const p = seat;
    seat = null;
    seatToken++;
    seats?.release(p.id);
    noSitUntil.set(p, performance.now() + 1200);
    lastSeat = p;
    noSitAny = performance.now() + 300;
    collider.setEnabled(true);
    if (jump) {
      pos.addScaledVector(seatUp, 0.5);
      vel.set(0, jumpPower, 0);
      grounded = false;
    }
    ground = null;
    syncCollider();
  }
  // Put us on top of the seat, facing its front (+Z of the part; the backrest is at the back).
  function placeOnSeat() {
    const p = seat;
    seatQuat.copy(p.entry.curQuat).multiply(p.localQuat);
    seatUp.set(0, 1, 0).applyQuaternion(seatQuat);
    seatFwd.set(0, 0, 1).applyQuaternion(seatQuat);
    pos.set(...p.pos).addScaledVector(seatUp, p.size[1] / 2 - SIT_HIP);
    if (Math.hypot(seatFwd.x, seatFwd.z) > 0.1) facingTarget = Math.atan2(seatFwd.x, seatFwd.z);
  }
  function seatedUpdate(dt) {
    if (seat.entry.removed) { leaveSeat(); return; }
    if (jumpPressed) { jumpPressed = false; leaveSeat(true); return; }
    placeOnSeat();
    syncCollider();
    // Kill/win/checkpoint still count while riding.
    let hitKill = false;
    const touchSet = new Set(seat ? [seat] : []);
    world.intersectionsWithShape(center(), noTurn, touchShape, (c) => {
      const p = physics.partOf(c);
      if (p) touchSet.add(p);
      if (!p || p === seat) return true;
      if (p.kind === "kill") { hitKill = true; return false; }
      if (p.kind === "win") doWin();
      if (p.kind === "checkpoint" && checkpoint !== p) { checkpoint = p; onCheckpoint?.(); }
      return true;
    }, undefined, undefined, collider);
    reportTouches(touchSet);
    if (hitKill) { die("brick"); updateCamera(); return; }
    if (pos.y < physics.voidY) { die("fall"); updateCamera(); return; }
    let diff = facingTarget - facing;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    facing += diff * Math.min(1, dt * 14);
    walkAmt = 0;
    avatar.group.position.copy(pos);
    avatar.group.rotation.y = facing;
    avatar.animate(walkPhase, 0, false, true);
    updateCamera();
  }

  // What are we standing on? Check the controller's contacts, then look straight down.
  const downRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  function findGround() {
    groundNormal.set(0, 1, 0);
    for (let i = 0; i < kcc.numComputedCollisions(); i++) {
      const c = kcc.computedCollision(i);
      if (c.collider && c.normal1.y > 0.6 && notMe(c.collider)) {
        groundNormal.set(c.normal1.x, c.normal1.y, c.normal1.z);
        return physics.partOf(c.collider);
      }
    }
    for (const [ox, oz] of [[0, 0], [0.8, 0.8], [-0.8, 0.8], [0.8, -0.8], [-0.8, -0.8]]) {
      downRay.origin = { x: pos.x + ox, y: pos.y + 0.3, z: pos.z + oz };
      const hit = world.castRay(downRay, 0.3 + SNAP_DOWN + 0.1, true, undefined, undefined, collider, undefined, notMe);
      if (hit) return physics.partOf(hit.collider);
    }
    return null;
  }

  // ── Input ──
  const keys = new Set();
  const isKey = (...codes) => codes.some((c) => keys.has(c));
  addEventListener("keydown", (e) => {
    if (e.target.closest?.("textarea, select, input:not([type=checkbox]):not([type=color]):not([type=button])")) return;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    keys.add(e.code);
    if (e.code === "Space" && !e.repeat) jumpPressed = true; // a fresh press (gets you out of a seat)
    if (e.code === "KeyR" && rKeyRespawns && !dead) (onDeath ? die("reset") : respawn());
  }, opts);
  addEventListener("keyup", (e) => keys.delete(e.code), opts);
  addEventListener("blur", () => keys.clear(), opts);

  // ── Camera (drag to orbit, scroll to zoom) ──
  let yaw = 0, pitch = 0.35, dist = 22, dragging = false, lx = 0, ly = 0;
  canvas.addEventListener("contextmenu", (e) => e.preventDefault(), opts);
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button === 0 && !leftClickLook) return; // left-click is for the tool; right-drag still looks
    dragging = true; lx = e.clientX; ly = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  }, opts);
  canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    yaw -= (e.clientX - lx) * 0.006;
    pitch = Math.min(1.45, Math.max(-0.3, pitch + (e.clientY - ly) * 0.006));
    lx = e.clientX; ly = e.clientY;
  }, opts);
  canvas.addEventListener("pointerup", () => { dragging = false; }, opts);
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    dist = Math.min(90, Math.max(8, dist * (e.deltaY > 0 ? 1.1 : 0.9)));
  }, { passive: false, signal: listen.signal });

  function update(dt) {
    physics.step(dt);
    if (dead) { updateCamera(); return; } // frozen in place until revived
    if (seat) { seatedUpdate(dt); if (seat || dead) return; }

    // Ride whatever we're standing on (moving, spinning or loose).
    if (ground && grounded) {
      const moved = physics.carry(ground, pos);
      if (moved) {
        pos.copy(moved.point);
        facing += moved.turn;
        facingTarget += moved.turn;
      }
    }
    for (const p of pushers) p.ang ? shoveOut(p) : shoveFromMover(p);
    for (const p of spinners) p.ang ? shoveOut(p) : shoveFromSpinner(p);
    for (const p of physics.movedParts()) if (p !== ground) shoveOut(p); // moved or turned by a script
    syncCollider();

    // Movement is relative to where the camera looks.
    const mz = (isKey("KeyW", "ArrowUp") ? 1 : 0) - (isKey("KeyS", "ArrowDown") ? 1 : 0);
    const mx = (isKey("KeyD", "ArrowRight") ? 1 : 0) - (isKey("KeyA", "ArrowLeft") ? 1 : 0);
    let vx = -Math.sin(yaw) * mz + Math.cos(yaw) * mx;
    let vz = -Math.cos(yaw) * mz - Math.sin(yaw) * mx;
    const len = Math.hypot(vx, vz);
    const moving = len > 0;
    movingInput = moving;
    if (moving) {
      vx = (vx / len) * walkSpeed;
      vz = (vz / len) * walkSpeed;
      facingTarget = Math.atan2(vx, vz);
    }
    if (grounded && ground?.material === "ice") {
      const k = Math.min(1, dt * ICE_GRIP);
      vel.x += (vx - vel.x) * k;
      vel.z += (vz - vel.z) * k;
    } else {
      vel.x = vx;
      vel.z = vz;
    }
    if (keys.has("Space") && grounded) { vel.y = jumpPower; grounded = false; ground = null; }
    // On the ground, gravity would only drag us back on slopes (snap-to-ground keeps us down).
    if (grounded && vel.y <= 0) vel.y = 0;
    else vel.y = Math.max(vel.y - GRAVITY * dt, -150);

    // Walking uphill: speed up to make up for the slope, so ramps feel like flat ground.
    let boost = 1;
    if (grounded && moving && groundNormal.y < 0.995 && vel.x * groundNormal.x + vel.z * groundNormal.z < 0) {
      boost = 1 / Math.max(0.5, groundNormal.y);
    }
    // Let the character controller slide us along whatever is in the way.
    const want = { x: (vel.x * boost + knock.x) * dt, y: vel.y * dt, z: (vel.z * boost + knock.z) * dt };
    kcc.computeColliderMovement(collider, want, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, notMe);
    const m = kcc.computedMovement();
    pos.x += m.x; pos.y += m.y; pos.z += m.z;
    syncCollider();
    grounded = kcc.computedGrounded();
    if (want.y > 0 && m.y < want.y * 0.5) vel.y = Math.min(vel.y, 0); // bumped our head
    ground = grounded ? findGround() : null;
    touched = [];
    for (let i = 0; i < kcc.numComputedCollisions(); i++) {
      const p = physics.partOf(kcc.computedCollision(i).collider);
      if (p && !touched.includes(p)) touched.push(p);
    }
    if (ground && !touched.includes(ground)) touched.push(ground);
    if (grounded && vel.y < 0) vel.y = 0;
    if (knock.lengthSq() > 0.01) {
      // Hit a wall: lose most of the push. Otherwise slow down (much faster once on the ground).
      const wantH = Math.hypot(want.x, want.z), gotH = Math.hypot(m.x, m.z);
      if (wantH > 0.01 && gotH < wantH * 0.4) knock.multiplyScalar(0.3);
      knock.multiplyScalar(Math.exp(-dt * (grounded && knockAir <= 0 ? 7 : 0.6)));
    } else knock.set(0, 0, 0);
    knockAir -= dt;
    if (grounded && ground?.kind === "bounce") { vel.y = BOUNCE; grounded = false; ground = null; }

    // Touching special parts
    // The seat we got out of only takes us back once we've moved off it (not just jumped up).
    if (lastSeat) {
      const p = lastSeat;
      const over = pos.x > p.min[0] - HALF && pos.x < p.max[0] + HALF && pos.z > p.min[2] - HALF && pos.z < p.max[2] + HALF;
      if (over && !p.entry.removed) noSitUntil.set(p, Math.max(noSitUntil.get(p) || 0, performance.now() + 300));
      else lastSeat = null;
    }
    let hitKill = false, seatHere = null;
    const touchSet = new Set();
    world.intersectionsWithShape(center(), noTurn, touchShape, (c) => {
      const p = physics.partOf(c);
      if (!p) return true;
      touchSet.add(p);
      if (p.kind === "seat" && !seatHere && canSit(p)) seatHere = p;
      if (p.kind === "kill") { hitKill = true; return false; }
      if (p.kind === "win") doWin();
      if (p.kind === "checkpoint" && checkpoint !== p) { checkpoint = p; onCheckpoint?.(); }
      return true;
    }, undefined, undefined, collider);
    reportTouches(touchSet);
    if (hitKill) die("brick");
    else if (pos.y < physics.voidY) die("fall");
    if (dead) { updateCamera(); return; }
    if (seatHere) { sitIn(seatHere); seatedUpdate(0); return; }

    // Avatar pose
    let diff = facingTarget - facing;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    facing += diff * Math.min(1, dt * 14);
    walkAmt += ((moving && grounded ? 1 : 0) - walkAmt) * Math.min(1, dt * 10);
    walkPhase += dt * 11;
    avatar.group.position.copy(pos);
    avatar.group.rotation.y = facing;
    avatar.animate(walkPhase, walkAmt, !grounded && vel.y > 5);

    updateCamera();
  }

  // Camera pulls in when a part is between it and the player (glass doesn't count).
  const ray = new THREE.Raycaster();
  const target = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const blockers = meshes.filter((m) => !m.userData.isTool);
  function updateCamera() {
    target.set(pos.x, pos.y + 4.5, pos.z);
    dir.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    let d = dist;
    ray.set(target, dir);
    ray.far = dist;
    // In a seat, the camera sees through everything welded to it (so enclosed cars still work).
    const own = seat && !seat.entry.removed ? new Set(seat.entry.members.map((m) => m.mesh)) : null;
    const hit = ray.intersectObjects(blockers.filter((b) => b.visible && !b.userData.camPass && !own?.has(b)), false)[0];
    if (hit) d = Math.max(1.5, hit.distance - 0.6);
    camera.position.copy(target).addScaledVector(dir, d);
    camera.lookAt(target);
    if (sun) {
      sun.position.set(pos.x + 40, pos.y + 90, pos.z + 30);
      sun.target.position.copy(pos);
    }
  }

  const elapsed = () => (performance.now() - startTime) / 1000;

  respawn();
  updateCamera();

  return {
    update, respawn, restart, elapsed, pos, vel,
    // Explosions: a shove (studs/s). Sideways part fades; upward part is a launch.
    impulse(v) {
      if (dead) return;
      knock.x += v.x;
      knock.z += v.z;
      if (v.y > 0) { vel.y = Math.max(vel.y, 0) + v.y; grounded = false; ground = null; knockAir = 0.15; }
    },
    get won() { return won; },
    get grounded() { return grounded; },
    get ground() { return ground; },
    get touched() { return touched; },
    get checkpoint() { return checkpoint; }, clearCheckpoint() { checkpoint = null; },
    set spawnFor(f) { spawnFor = f; }, set seatBlocked(f) { seatBlocked = f; },
    get facing() { return facing; },
    get moving() { return movingInput; },
    get dead() { return dead; },
    get seated() { return !!seat; },
    // Parts that appear or disappear while playing (clones).
    addPart(p) {
      if (p.mesh) blockers.push(p.mesh);
      if (p.spin) spinners.push(p); else if (p.move) pushers.push(p);
    },
    removePart(p) {
      for (const [list, x] of [[blockers, p.mesh], [spinners, p], [pushers, p]]) { const i = list.indexOf(x); if (i >= 0) list.splice(i, 1); }
      if (seat === p) leaveSeat();
      if (ground === p) ground = null;
      if (checkpoint === p) checkpoint = { pos: [...p.pos], max: [...p.max] }; // keep respawning where it was
    },
    // Driving: W/S → throttle 1/-1, A/D → steer -1/1 (only while seated).
    get seatInput() {
      if (!seat || dead) return { throttle: 0, steer: 0 };
      return {
        throttle: (isKey("KeyW", "ArrowUp") ? 1 : 0) - (isKey("KeyS", "ArrowDown") ? 1 : 0),
        steer: (isKey("KeyD", "ArrowRight") ? 1 : 0) - (isKey("KeyA", "ArrowLeft") ? 1 : 0),
      };
    },
    hooks,
    win: doWin,
    get walkSpeed() { return walkSpeed; }, set walkSpeed(v) { walkSpeed = Math.max(0, Math.min(500, v)); },
    get jumpPower() { return jumpPower; }, set jumpPower(v) { jumpPower = Math.max(0, Math.min(1000, v)); },
    // Scripts: put us somewhere (gets us out of a seat).
    teleport(x, y, z) {
      if (dead) return;
      if (seat) leaveSeat();
      pos.set(x, y, z);
      vel.set(0, 0, 0); knock.set(0, 0, 0);
      ground = null; grounded = false;
      syncCollider();
    },
    get seat() { return seat; },
    leaveSeat: () => leaveSeat(true),
    get yaw() { return yaw; },
    get avatar() { return avatar; },
    set leftClickLook(v) { leftClickLook = v; if (!v) dragging = false; },
    set rKeyRespawns(v) { rKeyRespawns = v; },
    // Turn the character to face a world direction (used when attacking/shooting).
    faceDirection(dx, dz) { facingTarget = facing = Math.atan2(dx, dz); },
    kill: die,
    revive,
    clearKeys() { keys.clear(); },
    dispose() {
      leaveSeat();
      listen.abort();
      scene.remove(avatar.group);
      world.removeCollider(collider, false);
      world.removeCharacterController(kcc);
    },
  };
}
