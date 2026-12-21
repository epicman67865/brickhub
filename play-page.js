// The game player: loads a game, drops your avatar in, runs simple box physics.
import * as THREE from "three";
import { initPage, db, $, doc, getDoc, updateDoc, increment, submitReport } from "./common.js";
import { parseGame, makePartMesh, setupScene, partBounds } from "./world.js";
import { buildAvatar } from "./avatar-model.js";

// Roblox-ish numbers (studs and seconds)
const HALF = 1;        // player half-width (x/z)
const HEIGHT = 5.2;    // player height
const SPEED = 16;
const JUMP = 50;
const GRAVITY = 196.2;
const BOUNCE = 110;
const STEP_UP = 1.05;  // walk up ledges this tall without jumping

async function main() {
  const { profile } = await initPage({ nav: false });
  const id = new URLSearchParams(location.search).get("id");

  let meta = null;
  try {
    const snap = id ? await getDoc(doc(db, "games", id)) : null;
    if (snap?.exists()) meta = snap.data();
  } catch { /* permission denied = removed game */ }
  if (!meta) {
    $("loading").querySelector(".card").textContent = "This game doesn't exist or was removed.";
    return;
  }

  document.title = `${meta.title} · ${document.title}`;
  $("gTitle").textContent = meta.title;
  $("gBy").textContent = `by ${meta.ownerName}`;
  $("reportBtn").onclick = () => submitReport(profile, "game", id, `the game "${meta.title}"`);
  updateDoc(doc(db, "games", id), { plays: increment(1) }).catch(() => {});

  // ── World ──
  const game = parseGame(meta.data);
  const canvas = $("view");
  const { renderer, scene, camera, sun } = setupScene(canvas, game.sky, { shadowSize: 70 });
  const parts = game.parts.map((p) => ({ ...p, ...partBounds(p) }));
  for (const p of game.parts) scene.add(makePartMesh(p));
  const triggers = parts.filter((p) => p.kind === "kill" || p.kind === "win");
  const spawn = parts.find((p) => p.kind === "spawn");
  const voidY = Math.min(0, ...parts.map((p) => p.min[1])) - 80;

  // ── Player ──
  const avatar = buildAvatar(profile.avatar);
  scene.add(avatar.group);
  const pos = new THREE.Vector3();
  const vel = new THREE.Vector3();
  let grounded = false, facing = 0, facingTarget = 0, walkPhase = 0, walkAmt = 0;
  let startTime = performance.now(), won = false;

  function respawn() {
    if (spawn) pos.set(spawn.pos[0], spawn.max[1] + 0.01, spawn.pos[2]);
    else pos.set(0, 30, 0);
    vel.set(0, 0, 0);
  }
  function die() { flash("Oof!"); respawn(); }
  function win() {
    won = true;
    $("winTime").textContent = `Time: ${((performance.now() - startTime) / 1000).toFixed(2)}s`;
    $("winBox").classList.remove("hidden");
  }
  function restart() {
    $("winBox").classList.add("hidden");
    won = false;
    startTime = performance.now();
    respawn();
  }
  $("againBtn").onclick = restart;

  // Does the player's box at (x,y,z) overlap part p? (x,z = center of feet, y = feet)
  const hits = (p, x, y, z, pad = 0) =>
    x + HALF + pad > p.min[0] && x - HALF - pad < p.max[0] &&
    y + HEIGHT + pad > p.min[1] && y - pad < p.max[1] &&
    z + HALF + pad > p.min[2] && z - HALF - pad < p.max[2];
  const blockedAt = (x, y, z) => parts.some((p) => hits(p, x, y, z));

  function moveHorizontal(axis, d, canStep) {
    if (!d) return;
    const key = axis === 0 ? "x" : "z";
    pos[key] += d;
    for (const p of parts) {
      if (!hits(p, pos.x, pos.y, pos.z)) continue;
      const rise = p.max[1] - pos.y;
      if (canStep && rise > 0 && rise <= STEP_UP && !blockedAt(pos.x, p.max[1] + 0.001, pos.z)) {
        pos.y = p.max[1] + 0.001;
        continue;
      }
      pos[key] = d > 0 ? p.min[axis] - HALF : p.max[axis] + HALF;
    }
  }

  function moveVertical(d) {
    if (!d) return;
    pos.y += d;
    for (const p of parts) {
      if (!hits(p, pos.x, pos.y, pos.z)) continue;
      if (d < 0) {
        pos.y = p.max[1];
        if (p.kind === "bounce") vel.y = BOUNCE;
        else { vel.y = 0; grounded = true; }
      } else {
        pos.y = p.min[1] - HEIGHT;
        vel.y = 0;
      }
    }
  }

  // ── Input ──
  const keys = new Set();
  const isKey = (...codes) => codes.some((c) => keys.has(c));
  addEventListener("keydown", (e) => {
    if (e.target.closest?.("input, textarea")) return;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    keys.add(e.code);
    if (e.code === "KeyR") respawn();
  });
  addEventListener("keyup", (e) => keys.delete(e.code));
  addEventListener("blur", () => keys.clear());

  // ── Camera (drag to orbit, scroll to zoom) ──
  let yaw = 0, pitch = 0.35, dist = 22, dragging = false, lx = 0, ly = 0;
  canvas.style.touchAction = "none";
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("pointerdown", (e) => {
    dragging = true; lx = e.clientX; ly = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    yaw -= (e.clientX - lx) * 0.006;
    pitch = Math.min(1.45, Math.max(-0.3, pitch + (e.clientY - ly) * 0.006));
    lx = e.clientX; ly = e.clientY;
  });
  canvas.addEventListener("pointerup", () => { dragging = false; });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    dist = Math.min(90, Math.max(8, dist * (e.deltaY > 0 ? 1.1 : 0.9)));
  }, { passive: false });

  function step(dt) {
    // Movement is relative to where the camera looks.
    const mz = (isKey("KeyW", "ArrowUp") ? 1 : 0) - (isKey("KeyS", "ArrowDown") ? 1 : 0);
    const mx = (isKey("KeyD", "ArrowRight") ? 1 : 0) - (isKey("KeyA", "ArrowLeft") ? 1 : 0);
    let vx = -Math.sin(yaw) * mz + Math.cos(yaw) * mx;
    let vz = -Math.cos(yaw) * mz - Math.sin(yaw) * mx;
    const len = Math.hypot(vx, vz);
    const moving = len > 0;
    if (moving) {
      vx = (vx / len) * SPEED;
      vz = (vz / len) * SPEED;
      facingTarget = Math.atan2(vx, vz);
    }
    vel.x = vx;
    vel.z = vz;
    if (keys.has("Space") && grounded) { vel.y = JUMP; grounded = false; }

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
    }

    for (const p of triggers) {
      if (!hits(p, pos.x, pos.y, pos.z, 0.05)) continue;
      if (p.kind === "kill") { die(); break; }
      if (p.kind === "win" && !won) win();
    }
    if (pos.y < voidY) die();

    // Avatar pose
    let diff = facingTarget - facing;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    facing += diff * Math.min(1, dt * 14);
    walkAmt += ((moving && grounded ? 1 : 0) - walkAmt) * Math.min(1, dt * 10);
    walkPhase += dt * 11;
    avatar.group.position.copy(pos);
    avatar.group.rotation.y = facing;
    avatar.animate(walkPhase, walkAmt, !grounded && vel.y > 5);

    if (!won) $("timer").textContent = `${((performance.now() - startTime) / 1000).toFixed(1)}s`;
  }

  function updateCamera() {
    const tx = pos.x, ty = pos.y + 4.5, tz = pos.z;
    camera.position.set(
      tx + Math.sin(yaw) * Math.cos(pitch) * dist,
      ty + Math.sin(pitch) * dist,
      tz + Math.cos(yaw) * Math.cos(pitch) * dist,
    );
    camera.lookAt(tx, ty, tz);
    // Keep the shadow area centred on the player.
    sun.position.set(pos.x + 40, pos.y + 90, pos.z + 30);
    sun.target.position.copy(pos);
  }

  respawn();
  $("loading").remove();
  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    step(dt);
    updateCamera();
    renderer.render(scene, camera);
  });
  window.__game = { pos, vel, keys, step, get grounded() { return grounded; } }; // handy for debugging in the console
}

let flashTimer;
function flash(text) {
  const f = $("flash");
  f.textContent = text;
  f.classList.add("show");
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => f.classList.remove("show"), 700);
}

main();
