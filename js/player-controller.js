// Movement, physics, camera and part behaviours for one local player.
// Used by both play.html and the editor's Play-test mode.
//
// Collision is "boxes that don't rotate" (fast and simple), plus three special cases:
//  - wedges: the top follows the slope, so you can walk up them
//  - moving parts: still boxes, they just change position each frame and carry you
//  - spinning parts: rotated rectangles; they shove you and you can ride on top
import * as THREE from "three";
import { buildAvatar } from "./avatar-model.js";
import { partBounds, slopeOf } from "./world.js";

// Roblox-ish numbers (studs and seconds)
const HALF = 1;        // player half-width (x/z)
const HEIGHT = 5.2;    // player height
const SPEED = 16;
const JUMP = 50;
const GRAVITY = 196.2;
const BOUNCE = 110;
const STEP_UP = 1.05;  // walk up ledges this tall without jumping
const SNAP_DOWN = 0.6; // stick to the ground when walking down slopes
const ICE_GRIP = 1.6;  // lower = slipperier

// timeSource: optional function returning seconds; multiplayer passes the server clock so
// moving/spinning parts line up for everyone in the game.
// onDeath(cause): if given, dying hands control to the caller (the HP/tool system), which calls
// revive() when it's time to come back. Without it, the player just respawns straight away.
export function createPlayer({ scene, camera, canvas, sun, game, meshes = [], avatarColors, cosmetics, onWin, onDie, onCheckpoint, onDeath, timeSource }) {
  const listen = new AbortController();
  const opts = { signal: listen.signal };

  const meshById = new Map(meshes.map((m) => [m.userData.partId, m]));
  const parts = game.parts.filter((p) => p.kind !== "tool").map((p) => {
    const q = { ...p, pos: [...p.pos], base: [...p.pos], mesh: meshById.get(p.id), delta: [0, 0, 0] };
    q.angle0 = (p.rot * Math.PI) / 2;
    q.angle = q.angle0;
    q.dAngle = 0;
    q.slope = p.shape === "wedge" && !p.spin ? slopeOf(p.rot) : null;
    Object.assign(q, partBounds(q));
    return q;
  });
  const solids = parts.filter((p) => !p.spin);     // axis-aligned boxes / wedges
  const spinners = parts.filter((p) => p.spin);     // rotated rectangles
  const animated = parts.filter((p) => p.move || p.spin);
  const triggers = parts.filter((p) => ["kill", "win", "checkpoint"].includes(p.kind));
  const spawn = parts.find((p) => p.kind === "spawn");
  const voidY = Math.min(0, ...parts.map((p) => p.min[1] + Math.min(0, p.move?.by[1] || 0))) - 80;

  const avatar = buildAvatar(avatarColors, cosmetics);
  scene.add(avatar.group);
  const pos = new THREE.Vector3();
  const vel = new THREE.Vector3();
  let grounded = false, ground = null;
  let facing = 0, facingTarget = 0, walkPhase = 0, walkAmt = 0;
  let startTime = performance.now(), won = false, checkpoint = null;
  let clock = timeSource ? timeSource() : 0; // drives moving/spinning parts
  let movingInput = false;
  let dead = false;
  let leftClickLook = true; // tools switch this off so left-click can use the tool
  let rKeyRespawns = true;  // guns switch this off so R can reload

  function respawn() {
    const at = checkpoint || spawn;
    if (at) pos.set(at.pos[0], at.max[1] + 0.01, at.pos[2]);
    else pos.set(0, 30, 0);
    vel.set(0, 0, 0);
    ground = null;
  }
  function die(cause) {
    if (dead) return;
    if (!onDeath) { onDie?.(); respawn(); return; }
    dead = true;
    vel.set(0, 0, 0);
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

  // ── Shapes ──
  // Height of a solid's top under the player's footprint (wedges: the highest point under you).
  function topAt(p, x, z) {
    if (!p.slope) return p.max[1];
    const { axis, dir } = p.slope;
    const edge = (axis === 0 ? x : z) + dir * HALF;
    const lo = p.min[axis], hi = p.max[axis];
    const t = Math.min(1, Math.max(0, dir > 0 ? (edge - lo) / (hi - lo) : (hi - edge) / (hi - lo)));
    return p.min[1] + t * (p.max[1] - p.min[1]);
  }
  const overlapsXZ = (p, x, z, pad = 0) =>
    x + HALF + pad > p.min[0] && x - HALF - pad < p.max[0] &&
    z + HALF + pad > p.min[2] && z - HALF - pad < p.max[2];
  // Does the player's box at (x,y,z) overlap solid p? (x,z = center of feet, y = feet)
  const hits = (p, x, y, z, pad = 0) =>
    overlapsXZ(p, x, z, pad) && y + HEIGHT + pad > p.min[1] && y - pad < topAt(p, x, z);
  const blockedAt = (x, y, z) => solids.some((p) => hits(p, x, y, z));

  // Spinner: the player's center in the part's own (unrotated) frame, and how far outside the rectangle it is.
  function spinnerLocal(p) {
    const c = Math.cos(p.angle), s = Math.sin(p.angle);
    const dx = pos.x - p.pos[0], dz = pos.z - p.pos[2];
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    const hx = p.size[0] / 2, hz = p.size[2] / 2;
    const ox = lx - Math.min(hx, Math.max(-hx, lx)), oz = lz - Math.min(hz, Math.max(-hz, lz));
    return { lx, lz, hx, hz, ox, oz, dist: Math.hypot(ox, oz), c, s };
  }
  const spinnerTop = (p) => p.pos[1] + p.size[1] / 2;
  const spinnerBottom = (p) => p.pos[1] - p.size[1] / 2;
  function touchesSpinner(p, pad = 0) {
    if (pos.y + HEIGHT + pad <= spinnerBottom(p) || pos.y - pad >= spinnerTop(p)) return false;
    return spinnerLocal(p).dist < HALF + pad;
  }

  // ── Movement against solids ──
  function moveHorizontal(axis, d, canStep) {
    if (!d) return;
    const key = axis === 0 ? "x" : "z";
    pos[key] += d;
    for (const p of solids) {
      if (!hits(p, pos.x, pos.y, pos.z)) continue;
      const top = topAt(p, pos.x, pos.z);
      const rise = top - pos.y;
      if (canStep && rise > 0 && rise <= STEP_UP && !blockedAt(pos.x, top + 0.001, pos.z)) {
        pos.y = top + 0.001;
        continue;
      }
      pos[key] = d > 0 ? p.min[axis] - HALF : p.max[axis] + HALF;
    }
  }

  function land(p, y) {
    pos.y = y;
    if (p.kind === "bounce") { vel.y = BOUNCE; return; }
    vel.y = 0;
    grounded = true;
    ground = p;
  }

  function moveVertical(d) {
    if (!d) return;
    pos.y += d;
    for (const p of solids) {
      if (!hits(p, pos.x, pos.y, pos.z)) continue;
      if (d < 0) land(p, topAt(p, pos.x, pos.z));
      else { pos.y = p.min[1] - HEIGHT; vel.y = 0; }
    }
  }

  // Walking down a slope or off a tiny ledge: stay stuck to the ground instead of hopping.
  function snapDown() {
    let best = -Infinity, bestPart = null;
    for (const p of solids) {
      if (p.kind === "bounce" || !overlapsXZ(p, pos.x, pos.z)) continue;
      const t = topAt(p, pos.x, pos.z);
      if (t <= pos.y + 1e-6 && t >= pos.y - SNAP_DOWN && t > best) { best = t; bestPart = p; }
    }
    if (bestPart) land(bestPart, best);
  }

  function collideSpinner(p) {
    const top = spinnerTop(p);
    if (pos.y + HEIGHT <= spinnerBottom(p) || pos.y >= top) return;
    const L = spinnerLocal(p);
    if (L.dist >= HALF) return;
    if (vel.y <= 0 && pos.y > top - 0.6) { land(p, top); return; } // standing on it
    // Shove the player out of the rectangle (in its own frame), then turn that back into world space.
    let px, pz;
    if (L.dist > 1e-6) {
      const push = HALF - L.dist;
      px = (L.ox / L.dist) * push;
      pz = (L.oz / L.dist) * push;
    } else if (L.hx - Math.abs(L.lx) < L.hz - Math.abs(L.lz)) {
      px = Math.sign(L.lx || 1) * (L.hx - Math.abs(L.lx) + HALF); pz = 0;
    } else {
      px = 0; pz = Math.sign(L.lz || 1) * (L.hz - Math.abs(L.lz) + HALF);
    }
    pos.x += px * L.c + pz * L.s;
    pos.z += -px * L.s + pz * L.c;
  }

  // Moving solids that drive into the player push them out the shortest way.
  function pushOutOf(p) {
    const top = topAt(p, pos.x, pos.z);
    const options = [
      [0, p.min[0] - HALF - pos.x], [0, p.max[0] + HALF - pos.x],
      [2, p.min[2] - HALF - pos.z], [2, p.max[2] + HALF - pos.z],
      [1, p.min[1] - HEIGHT - pos.y], [1, top - pos.y],
    ];
    const [axis, amount] = options.reduce((a, b) => (Math.abs(b[1]) < Math.abs(a[1]) ? b : a));
    pos.setComponent(axis, pos.getComponent(axis) + amount);
    if (axis === 1 && amount > 0) land(p, pos.y);
  }

  function animateParts(dt) {
    clock = timeSource ? timeSource() : clock + dt;
    for (const p of animated) {
      if (p.move) {
        const f = (1 - Math.cos((Math.PI * clock) / p.move.time)) / 2; // 0 → 1 → 0, smoothly
        const next = p.base.map((v, i) => v + p.move.by[i] * f);
        p.delta = next.map((v, i) => v - p.pos[i]);
        p.pos = next;
        Object.assign(p, partBounds(p));
      }
      if (p.spin) {
        const next = p.angle0 + (p.spin * Math.PI / 180) * clock;
        p.dAngle = next - p.angle;
        p.angle = next;
      }
      if (p.mesh) {
        p.mesh.position.set(...p.pos);
        p.mesh.rotation.y = p.angle;
      }
    }
  }

  // ── Input ──
  const keys = new Set();
  const isKey = (...codes) => codes.some((c) => keys.has(c));
  addEventListener("keydown", (e) => {
    if (e.target.closest?.("textarea, select, input:not([type=checkbox]):not([type=color]):not([type=button])")) return;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    keys.add(e.code);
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
    animateParts(dt);
    if (dead) { updateCamera(); return; } // frozen in place until revived

    // Ride whatever we're standing on.
    if (ground && grounded) {
      pos.x += ground.delta?.[0] || 0;
      pos.y += ground.delta?.[1] || 0;
      pos.z += ground.delta?.[2] || 0;
      if (ground.dAngle) {
        const a = -ground.dAngle; // three.js turns +Y counter-clockwise seen from above
        const dx = pos.x - ground.pos[0], dz = pos.z - ground.pos[2];
        pos.x = ground.pos[0] + dx * Math.cos(a) - dz * Math.sin(a);
        pos.z = ground.pos[2] + dx * Math.sin(a) + dz * Math.cos(a);
        facing += ground.dAngle;
        facingTarget += ground.dAngle;
      }
    }
    for (const p of solids) if (p.move && p !== ground && hits(p, pos.x, pos.y, pos.z)) pushOutOf(p);

    // Movement is relative to where the camera looks.
    const mz = (isKey("KeyW", "ArrowUp") ? 1 : 0) - (isKey("KeyS", "ArrowDown") ? 1 : 0);
    const mx = (isKey("KeyD", "ArrowRight") ? 1 : 0) - (isKey("KeyA", "ArrowLeft") ? 1 : 0);
    let vx = -Math.sin(yaw) * mz + Math.cos(yaw) * mx;
    let vz = -Math.cos(yaw) * mz - Math.sin(yaw) * mx;
    const len = Math.hypot(vx, vz);
    const moving = len > 0;
    movingInput = moving;
    if (moving) {
      vx = (vx / len) * SPEED;
      vz = (vz / len) * SPEED;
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
    if (keys.has("Space") && grounded) { vel.y = JUMP; grounded = false; ground = null; }

    // Small sub-steps so fast falls don't pass through thin parts.
    const n = Math.max(1, Math.ceil(dt / 0.01));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const canStep = grounded;
      grounded = false;
      vel.y = Math.max(vel.y - GRAVITY * h, -150);
      moveHorizontal(0, vel.x * h, canStep);
      moveHorizontal(2, vel.z * h, canStep);
      moveVertical(vel.y * h);
      for (const p of spinners) collideSpinner(p);
      if (canStep && !grounded && vel.y <= 0) snapDown();
    }
    if (!grounded) ground = null;

    for (const p of triggers) {
      const touching = p.spin ? touchesSpinner(p, 0.05) : hits(p, pos.x, pos.y, pos.z, 0.05);
      if (!touching) continue;
      if (p.kind === "kill") { die("brick"); break; }
      if (p.kind === "win" && !won) { won = true; onWin?.(elapsed()); }
      if (p.kind === "checkpoint" && checkpoint !== p) { checkpoint = p; onCheckpoint?.(); }
    }
    if (pos.y < voidY) die("fall");
    if (dead) { updateCamera(); return; }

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
  const glassIds = new Set(game.parts.filter((p) => p.material === "glass").map((p) => p.id));
  const blockers = meshes.filter((m) => !glassIds.has(m.userData.partId) && !m.userData.isTool);
  function updateCamera() {
    target.set(pos.x, pos.y + 4.5, pos.z);
    dir.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    let d = dist;
    ray.set(target, dir);
    ray.far = dist;
    const hit = ray.intersectObjects(blockers, false)[0];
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
    get won() { return won; },
    get grounded() { return grounded; },
    get ground() { return ground; },
    get checkpoint() { return checkpoint; },
    get facing() { return facing; },
    get moving() { return movingInput; },
    get dead() { return dead; },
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
      listen.abort();
      scene.remove(avatar.group);
    },
  };
}
