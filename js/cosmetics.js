// Hats and faces. A shop item is { name, type: "hat"|"face", model, colors: [..], price, onSale }.
// "model" picks one of the ready-made designs below; colors tint it. Mods combine these on the Mod page.
import * as THREE from "three";
import { db, collection, getDocs } from "./common.js";
import { safeColor } from "./defaults.js";

const mat = (c, extra = {}) => new THREE.MeshLambertMaterial({ color: safeColor(c, "#888888"), ...extra });
const glow = (c) => new THREE.MeshBasicMaterial({ color: safeColor(c, "#ffffff") });
function part(geo, material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  m.castShadow = true;
  m.userData.part = "head";
  return m;
}
const cyl = (rt, rb, h, seg = 24, open = false) => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open);

// Hats are built around the head: the head is a 1.2 cube centred at (0,0,0), so its top is at y = 0.6.
export const HAT_MODELS = {
  tophat: { label: "Top hat", colors: 2, build: ([a, b]) => [
    part(cyl(0.9, 0.9, 0.08), mat(a), 0, 0.64),
    part(cyl(0.55, 0.55, 0.9), mat(a), 0, 1.1),
    part(cyl(0.565, 0.565, 0.16), mat(b), 0, 0.77),
  ] },
  cap: { label: "Cap", colors: 2, build: ([a, b]) => [
    (() => { const m = part(new THREE.SphereGeometry(0.68, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat(a), 0, 0.42); m.scale.y = 0.75; return m; })(),
    part(new THREE.BoxGeometry(0.9, 0.06, 0.55), mat(b), 0, 0.5, 0.78),
    part(new THREE.SphereGeometry(0.08, 10, 8), mat(b), 0, 0.94),
  ] },
  crown: { label: "Crown", colors: 2, build: ([a, b]) => [
    part(cyl(0.64, 0.62, 0.34, 24, true), mat(a, { side: THREE.DoubleSide }), 0, 0.76),
    ...[0, 1, 2, 3, 4].map((i) => {
      const t = (i / 5) * Math.PI * 2;
      return part(new THREE.ConeGeometry(0.12, 0.3, 4), mat(a), Math.sin(t) * 0.58, 1.08, Math.cos(t) * 0.58);
    }),
    part(new THREE.OctahedronGeometry(0.11), glow(b), 0, 0.78, 0.65),
  ] },
  cone: { label: "Traffic cone", colors: 2, build: ([a, b]) => [
    part(new THREE.BoxGeometry(1.25, 0.08, 1.25), mat(a), 0, 0.64),
    part(new THREE.ConeGeometry(0.56, 1.3, 24), mat(a), 0, 1.33),
    part(cyl(0.37, 0.43, 0.2), mat(b), 0, 1.18),
  ] },
  beanie: { label: "Beanie", colors: 2, build: ([a, b]) => [
    (() => { const m = part(new THREE.SphereGeometry(0.66, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat(a), 0, 0.42); m.scale.y = 0.85; return m; })(),
    part(cyl(0.67, 0.67, 0.22), mat(b), 0, 0.5),
    part(new THREE.SphereGeometry(0.17, 12, 10), mat(b), 0, 1.02),
  ] },
  halo: { label: "Halo", colors: 1, build: ([a]) => [
    part(new THREE.TorusGeometry(0.45, 0.06, 10, 32), glow(a), 0, 1.05, 0, Math.PI / 2),
  ] },
  horns: { label: "Horns", colors: 1, build: ([a]) => [
    part(new THREE.ConeGeometry(0.13, 0.5, 12), mat(a), 0.38, 0.8, 0.1, 0, 0, -0.4),
    part(new THREE.ConeGeometry(0.13, 0.5, 12), mat(a), -0.38, 0.8, 0.1, 0, 0, 0.4),
  ] },
  headphones: { label: "Headphones", colors: 2, build: ([a, b]) => [
    part(new THREE.TorusGeometry(0.69, 0.07, 8, 24, Math.PI), mat(a), 0, 0.05),
    part(cyl(0.28, 0.28, 0.18), mat(b), 0.7, 0, 0, 0, 0, Math.PI / 2),
    part(cyl(0.28, 0.28, 0.18), mat(b), -0.7, 0, 0, 0, 0, Math.PI / 2),
  ] },
  party: { label: "Party hat", colors: 2, build: ([a, b]) => [
    part(new THREE.ConeGeometry(0.42, 0.95, 24), mat(a), 0, 1.07),
    part(new THREE.SphereGeometry(0.12, 10, 8), mat(b), 0, 1.58),
  ] },
  wizard: { label: "Wizard hat", colors: 2, build: ([a, b]) => [
    part(cyl(0.88, 0.88, 0.06), mat(a), 0, 0.63),
    part(new THREE.ConeGeometry(0.52, 1.45, 24), mat(a), 0, 1.38),
    part(new THREE.OctahedronGeometry(0.12), glow(b), 0.25, 1.1, 0.42),
  ] },
};

// Faces are drawn onto a see-through picture stuck on the front of the head.
// Canvas is 256×256 across the 1.12-stud face: centre (128,128); eyes near y=95, mouth near y=175.
function eyes(g, w = 30, h = 54, y = 95, dx = 57) {
  for (const s of [-1, 1]) { g.beginPath(); g.roundRect(128 + s * dx - w / 2, y - h / 2, w, h, w / 2); g.fill(); }
}
function line(g, pts, width = 12) {
  g.lineWidth = width; g.lineCap = "round"; g.lineJoin = "round";
  g.beginPath(); g.moveTo(...pts[0]); for (const p of pts.slice(1)) g.lineTo(...p); g.stroke();
}
function arc(g, x, y, r, a0, a1, width = 12) {
  g.lineWidth = width; g.lineCap = "round"; g.beginPath(); g.arc(x, y, r, a0, a1); g.stroke();
}
export const FACE_MODELS = {
  smile: { label: "Smile", colors: 1, draw: (g) => { eyes(g); arc(g, 128, 140, 50, 0.25 * Math.PI, 0.75 * Math.PI); } },
  grin: { label: "Big grin", colors: 1, draw: (g) => {
    eyes(g);
    g.beginPath(); g.moveTo(68, 160); g.quadraticCurveTo(128, 238, 188, 160); g.closePath(); g.fill();
  } },
  wink: { label: "Wink", colors: 1, draw: (g) => {
    g.beginPath(); g.roundRect(56, 68, 30, 54, 15); g.fill();
    arc(g, 185, 108, 20, 1.15 * Math.PI, 1.85 * Math.PI);
    arc(g, 128, 140, 50, 0.25 * Math.PI, 0.75 * Math.PI);
  } },
  cool: { label: "Cool shades", colors: 2, draw: (g, [a, b]) => {
    g.fillStyle = b || "#111111";
    g.beginPath(); g.roundRect(40, 74, 76, 44, 12); g.roundRect(140, 74, 76, 44, 12); g.fill();
    g.strokeStyle = b || "#111111"; line(g, [[112, 86], [144, 86]], 10);
    g.fillStyle = "rgba(255,255,255,.35)"; g.fillRect(52, 82, 18, 10); g.fillRect(152, 82, 18, 10);
    g.strokeStyle = a; line(g, [[92, 176], [140, 176], [168, 164]], 12);
  } },
  surprised: { label: "Surprised", colors: 1, draw: (g) => {
    for (const x of [71, 185]) { g.beginPath(); g.arc(x, 92, 22, 0, Math.PI * 2); g.fill(); }
    g.lineWidth = 12; g.beginPath(); g.ellipse(128, 180, 22, 30, 0, 0, Math.PI * 2); g.stroke();
  } },
  angry: { label: "Angry", colors: 1, draw: (g) => {
    eyes(g, 30, 40, 104);
    line(g, [[44, 62], [94, 82]], 14); line(g, [[212, 62], [162, 82]], 14);
    arc(g, 128, 206, 44, 1.25 * Math.PI, 1.75 * Math.PI);
  } },
  sleepy: { label: "Sleepy", colors: 1, draw: (g) => {
    line(g, [[48, 100], [94, 100]]); line(g, [[162, 100], [208, 100]]);
    g.lineWidth = 10; g.beginPath(); g.ellipse(128, 176, 16, 12, 0, 0, Math.PI * 2); g.stroke();
    g.font = "bold 34px sans-serif"; g.fillText("z", 200, 50); g.font = "bold 24px sans-serif"; g.fillText("z", 222, 26);
  } },
  happy: { label: "Happy", colors: 1, draw: (g) => {
    arc(g, 71, 104, 24, 1.1 * Math.PI, 1.9 * Math.PI); arc(g, 185, 104, 24, 1.1 * Math.PI, 1.9 * Math.PI);
    arc(g, 128, 136, 56, 0.2 * Math.PI, 0.8 * Math.PI, 14);
  } },
  derp: { label: "Derp", colors: 1, draw: (g) => {
    g.beginPath(); g.arc(70, 90, 26, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(190, 100, 14, 0, Math.PI * 2); g.fill();
    line(g, [[80, 168], [176, 176]]);
    g.fillStyle = "#e85a71"; g.beginPath(); g.roundRect(130, 172, 34, 40, 16); g.fill();
  } },
  robot: { label: "Robot", colors: 2, draw: (g, [a, b]) => {
    g.fillStyle = b || "#4fd1ff";
    g.fillRect(48, 76, 46, 36); g.fillRect(162, 76, 46, 36);
    g.fillStyle = a; g.fillRect(70, 166, 116, 14);
    for (const x of [92, 116, 140, 164]) g.fillRect(x - 3, 160, 6, 26);
  } },
  cat: { label: "Cat", colors: 1, draw: (g) => {
    eyes(g, 26, 50);
    arc(g, 108, 162, 20, 0, Math.PI, 10); arc(g, 148, 162, 20, 0, Math.PI, 10);
    for (const s of [-1, 1]) { line(g, [[128 + s * 64, 150], [128 + s * 116, 140]], 6); line(g, [[128 + s * 64, 164], [128 + s * 116, 170]], 6); }
  } },
};
export const DEFAULT_FACE = { type: "face", model: "smile", colors: ["#1a1a1a"] };

export function itemColors(item) {
  const list = Array.isArray(item?.colors) ? item.colors : [];
  return [0, 1, 2].map((i) => safeColor(list[i], ["#222222", "#ffffff", "#888888"][i]));
}

export function buildHat(item) {
  const model = HAT_MODELS[item?.model];
  if (!model) return null;
  const g = new THREE.Group();
  for (const m of model.build(itemColors(item))) if (m) g.add(m);
  return g;
}

export function drawFace(item, size = 256) {
  const model = FACE_MODELS[item?.model] || FACE_MODELS.smile;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  g.scale(size / 256, size / 256);
  const colors = itemColors(item?.model ? item : DEFAULT_FACE);
  g.fillStyle = g.strokeStyle = colors[0];
  model.draw(g, colors);
  return c;
}

export function buildFace(item) {
  const tex = new THREE.CanvasTexture(drawFace(item));
  tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1.12, 1.12), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
  m.position.z = 0.602;
  m.userData.part = "head";
  return m;
}

// Shop catalog from Firestore → Map(id → item)
export async function loadShop() {
  try {
    const snap = await getDocs(collection(db, "shop"));
    return new Map(snap.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
  } catch {
    return new Map();
  }
}
export function cosmeticsFor(profile, shop) {
  const eq = profile?.equipped || {};
  return { hat: shop.get(eq.hat) || null, face: shop.get(eq.face) || null };
}

// Small picture of an item on a default head, for the shop and pickers. One shared renderer.
let thumbRenderer = null;
const thumbCache = new Map();
export function itemThumb(item) {
  const key = JSON.stringify([item.type, item.model, item.colors]);
  if (thumbCache.has(key)) return thumbCache.get(key);
  if (!thumbRenderer) {
    try {
      thumbRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      thumbRenderer.setSize(160, 160);
    } catch { return ""; }
  }
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445066, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(3, 5, 6);
  scene.add(sun);
  const head = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 1.2), mat("#f5cd30"));
  head.add(buildFace(item.type === "face" ? item : null));
  if (item.type === "hat") { const h = buildHat(item); if (h) head.add(h); }
  head.rotation.y = -0.45;
  scene.add(head);
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  if (item.type === "hat") { camera.position.set(0, 1.6, 5.6); camera.lookAt(0, 0.55, 0); }
  else { camera.position.set(0, 0.25, 3.7); camera.lookAt(0, 0, 0); }
  thumbRenderer.render(scene, camera);
  const url = thumbRenderer.domElement.toDataURL("image/png");
  thumbCache.set(key, url);
  return url;
}

// Starter catalog a mod can add with one click (Mod page → Shop → "Add starter items").
export const STARTER_ITEMS = [
  { name: "Top Hat", type: "hat", model: "tophat", colors: ["#222222", "#c4281c"], price: 50 },
  { name: "Red Cap", type: "hat", model: "cap", colors: ["#c4281c", "#ffffff"], price: 25 },
  { name: "Golden Crown", type: "hat", model: "crown", colors: ["#f5c518", "#4f8cff"], price: 250 },
  { name: "Traffic Cone", type: "hat", model: "cone", colors: ["#ff7a00", "#ffffff"], price: 40 },
  { name: "Green Beanie", type: "hat", model: "beanie", colors: ["#287f47", "#ffffff"], price: 30 },
  { name: "Halo", type: "hat", model: "halo", colors: ["#fff3a0"], price: 150 },
  { name: "Devil Horns", type: "hat", model: "horns", colors: ["#c4281c"], price: 100 },
  { name: "Headphones", type: "hat", model: "headphones", colors: ["#222222", "#4f8cff"], price: 75 },
  { name: "Party Hat", type: "hat", model: "party", colors: ["#e276d9", "#ffd60a"], price: 20 },
  { name: "Wizard Hat", type: "hat", model: "wizard", colors: ["#5b3fa8", "#ffd60a"], price: 120 },
  { name: "Big Grin", type: "face", model: "grin", colors: ["#1a1a1a"], price: 15 },
  { name: "Wink", type: "face", model: "wink", colors: ["#1a1a1a"], price: 15 },
  { name: "Cool Shades", type: "face", model: "cool", colors: ["#1a1a1a", "#111111"], price: 60 },
  { name: "Surprised", type: "face", model: "surprised", colors: ["#1a1a1a"], price: 10 },
  { name: "Angry", type: "face", model: "angry", colors: ["#1a1a1a"], price: 20 },
  { name: "Sleepy", type: "face", model: "sleepy", colors: ["#1a1a1a"], price: 10 },
  { name: "Happy", type: "face", model: "happy", colors: ["#1a1a1a"], price: 15 },
  { name: "Derp", type: "face", model: "derp", colors: ["#1a1a1a"], price: 25 },
  { name: "Robot", type: "face", model: "robot", colors: ["#1a1a1a", "#4fd1ff"], price: 40 },
  { name: "Cat", type: "face", model: "cat", colors: ["#1a1a1a"], price: 30 },
];
