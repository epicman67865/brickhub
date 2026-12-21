// Tool definitions and their 3D models.
// Models are built in "tool space": +Z points forward (where the tool aims), +Y is up, and the
// grip (where the hand holds it) is at the origin.
import * as THREE from "three";

export const TOOLS = {
  sword: { label: "Sword", icon: "⚔️", kind: "melee", damage: 25, cooldown: 0.5, range: 7.5, color: "#c9d1d9" },
  medkit: { label: "Medkit", icon: "🩹", kind: "heal", heal: 40, cooldown: 5, color: "#ff3b30" },
  rifle: { label: "Bolt-action rifle", icon: "🎯", kind: "gun", damage: 60, headshot: 100, cooldown: 1.3, mag: 5, reload: 2.6, spread: 0, range: 800, color: "#8a5a35" },
  smg: { label: "SMG", icon: "🔫", kind: "gun", damage: 12, cooldown: 0.1, mag: 30, reload: 2, spread: 0.022, range: 300, auto: true, color: "#3a3f4a" },
};
export const TOOL_TYPES = Object.keys(TOOLS);

const lam = (c) => new THREE.MeshLambertMaterial({ color: c });
const shiny = (c) => new THREE.MeshPhongMaterial({ color: c, shininess: 90, specular: 0xffffff });
function box(w, h, d, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}
function cyl(r, len, mat, x = 0, y = 0, z = 0) { // along Z
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 12), mat);
  m.rotation.x = Math.PI / 2;
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}

const BUILDERS = {
  sword: () => [
    box(0.22, 0.22, 0.8, lam("#5a3a22"), 0, 0, -0.05),          // handle
    box(0.3, 0.3, 0.2, lam("#c9a227"), 0, 0, -0.5),              // pommel
    box(1.0, 0.16, 0.18, lam("#c9a227"), 0, 0, 0.42),            // guard
    box(0.16, 0.07, 2.9, shiny("#d6dde6"), 0, 0, 1.95),          // blade
    box(0.1, 0.071, 0.4, shiny("#d6dde6"), 0, 0, 3.55),          // tip
  ],
  medkit: () => [
    box(1.1, 0.8, 0.7, lam("#f4f4f4"), 0, 0.25, 0.3),
    box(0.5, 0.14, 0.12, lam("#e02020"), 0, 0.25, 0.66),          // cross on the front
    box(0.14, 0.5, 0.12, lam("#e02020"), 0, 0.25, 0.66),
    box(0.5, 0.1, 0.12, lam("#999999"), 0, 0.72, 0.3),            // handle
  ],
  rifle: () => [
    box(0.24, 0.3, 2.4, lam("#8a5a35"), 0, 0, 0.6),               // wooden body
    box(0.22, 0.5, 0.8, lam("#8a5a35"), 0, -0.2, -0.85),          // stock
    cyl(0.06, 1.6, lam("#2a2a2a"), 0, 0.08, 2.5),                 // barrel
    cyl(0.11, 1.0, lam("#1b1b1b"), 0, 0.33, 0.7),                 // scope
    box(0.06, 0.06, 0.25, lam("#555555"), 0.17, 0.12, 0.1),       // bolt handle
  ],
  smg: () => [
    box(0.28, 0.4, 1.4, lam("#3a3f4a"), 0, 0.05, 0.45),           // body
    cyl(0.05, 0.5, lam("#1e1e1e"), 0, 0.12, 1.35),                // barrel
    box(0.18, 0.7, 0.26, lam("#24272e"), 0, -0.45, 0.55),         // magazine
    box(0.2, 0.45, 0.24, lam("#24272e"), 0, -0.3, -0.05),         // grip
    box(0.22, 0.22, 0.5, lam("#24272e"), 0, 0.05, -0.45),         // short stock
  ],
};

// Length from grip to muzzle / blade tip, for tracers and reach.
export const TIP = { sword: 3.7, medkit: 0.7, rifle: 3.3, smg: 1.6 };

export function buildToolModel(type) {
  const g = new THREE.Group();
  for (const m of (BUILDERS[type] || BUILDERS.sword)()) g.add(m);
  g.userData.toolType = type;
  return g;
}

// A quick bright line from a gun to whatever it hit, fading out. Used for your shots and others'.
export function spawnTracer(scene, from, to, color = 0xfff3a0) {
  const geo = new THREE.BufferGeometry().setFromPoints([from.clone(), to.clone()]);
  const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 });
  const line = new THREE.Line(geo, mat);
  scene.add(line);
  const flash = new THREE.Mesh(new THREE.SphereGeometry(0.25, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffe066 }));
  flash.position.copy(from);
  scene.add(flash);
  const start = performance.now();
  (function fade(now) {
    const t = (now - start) / 140;
    mat.opacity = 0.9 * (1 - t);
    flash.visible = t < 0.4;
    if (t < 1) requestAnimationFrame(fade);
    else { scene.remove(line, flash); geo.dispose(); mat.dispose(); flash.geometry.dispose(); flash.material.dispose(); }
  })(start);
}

// World position of the tip of whatever an avatar holds (muzzle / blade tip).
export function toolTip(avatar, type) {
  avatar.group.updateMatrixWorld(true);
  return avatar.handMount.localToWorld(new THREE.Vector3(0, 0, TIP[type] || 1));
}
