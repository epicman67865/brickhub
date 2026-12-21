// Game data format + turning it into a three.js scene. Shared by the maker and the player.
//
// A game is saved as JSON like:
// { "version": 1, "sky": "#87ceeb",
//   "parts": [ { "id": "ab12", "pos": [x,y,z], "size": [w,h,d], "color": "#hex", "kind": "normal", "locked": false } ] }
// pos is the CENTER of the box. Units are "studs"; the avatar is 5.2 studs tall.
// "locked" only matters in the editor: locked parts can't be clicked or box-selected.
import * as THREE from "three";
import { safeColor } from "./defaults.js";

export const KINDS = {
  normal: "Normal",
  spawn: "Spawn point",
  kill: "Kill brick",
  win: "Win pad",
  bounce: "Bounce pad",
};
export const MAX_PARTS = 2000;

export const newId = () => Math.random().toString(36).slice(2, 10);

export function defaultGame() {
  return {
    version: 1,
    sky: "#87ceeb",
    parts: [
      { id: newId(), pos: [0, -0.5, 0], size: [128, 1, 128], color: "#5b9a3c", kind: "normal", locked: true },
      { id: newId(), pos: [0, 0.5, 0], size: [6, 1, 6], color: "#d9d9d9", kind: "spawn" },
    ],
  };
}

const num = (n, fallback = 0) => (Number.isFinite(+n) ? +n : fallback);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

// Never trust saved data blindly: clean it up into a valid game.
export function parseGame(raw) {
  let g;
  try { g = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { g = null; }
  if (!g || !Array.isArray(g.parts)) return defaultGame();
  return {
    version: 1,
    sky: safeColor(g.sky, "#87ceeb"),
    parts: g.parts.slice(0, MAX_PARTS).filter((p) => p && typeof p === "object").map((p) => ({
      id: String(p.id || newId()).slice(0, 20),
      pos: [0, 1, 2].map((i) => clamp(num(p.pos?.[i]), -10000, 10000)),
      size: [0, 1, 2].map((i) => clamp(num(p.size?.[i], 4), 0.2, 2048)),
      color: safeColor(p.color, "#a3a2a5"),
      kind: KINDS[p.kind] ? p.kind : "normal",
      locked: p.locked === true,
    })),
  };
}

export function partBounds(p) {
  return {
    min: [0, 1, 2].map((i) => p.pos[i] - p.size[i] / 2),
    max: [0, 1, 2].map((i) => p.pos[i] + p.size[i] / 2),
  };
}

const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const UNIT_EDGES = new THREE.EdgesGeometry(UNIT_BOX);
const EDGE_MAT = new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3 });

// Each part is a 1x1x1 box scaled to its size, so the resize gizmo maps straight onto "size".
export function makePartMesh(part) {
  const mesh = new THREE.Mesh(UNIT_BOX, new THREE.MeshLambertMaterial({ color: part.color }));
  mesh.add(new THREE.LineSegments(UNIT_EDGES, EDGE_MAT));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.partId = part.id;
  applyPart(mesh, part);
  return mesh;
}

export function applyPart(mesh, part) {
  mesh.position.set(...part.pos);
  mesh.scale.set(...part.size);
  mesh.material.color.set(part.color);
}

export function setupScene(canvas, sky, { shadowSize = 80 } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(safeColor(sky, "#87ceeb"));

  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 3000);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x50586a, 2.0));
  const sun = new THREE.DirectionalLight(0xffffff, 2.6);
  sun.position.set(60, 120, 40);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -shadowSize, right: shadowSize, top: shadowSize, bottom: -shadowSize, near: 1, far: 500 });
  sun.shadow.bias = -0.0005;
  scene.add(sun, sun.target);

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  return { renderer, scene, camera, sun };
}
