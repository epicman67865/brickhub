// Game data format + turning it into a three.js scene. Shared by the maker and the player.
//
// A game is saved as JSON like:
// { "version": 2, "sky": "#87ceeb",
//   "parts": [ { "id": "ab12", "pos": [x,y,z], "size": [w,h,d], "color": "#hex", "kind": "normal",
//                "shape": "box", "rot": 0, "material": "plastic", "locked": false,
//                "move": { "by": [0,0,12], "time": 2 },   ← optional: slides back and forth
//                "spin": 90 } ] }                          ← optional: degrees per second around Y
// pos is the CENTER of the part. size is in the part's own (unturned) frame.
// rot = quarter turns around Y (0-3); wedges use it to face their slope, boxes just swap sizes instead.
// "ang" (optional) = [x, y, z] degrees, for any other angle. When it's there it is the whole
// orientation (rot and tilt are 0). Order: turn (y), then tip (x), then roll (z).
// Units are "studs"; the avatar is 5.2 studs tall.
// "locked" only matters in the editor: locked parts can't be clicked or box-selected.
// "anchored" (default true): anchored parts never move. Unanchored ones fall, tumble and can be
// pushed in play mode (never while editing). Parts linked by welds (game.welds = [[idA, idB], ...])
// move together as one object; if any part of a welded object is anchored, the whole thing is.
// kind "tool" = a tool pickup; "tool" says which (sword, medkit, rifle, smg). Pickups aren't solid.
// "group" (optional) = id of a group in game.groups ({ id: { name } }); grouped parts select together.
import * as THREE from "three";
import { buildAvatar } from "./avatar-model.js";
import { HAT_MODELS, FACE_MODELS } from "./cosmetics.js";
import { BODY_PARTS, safeColor } from "./defaults.js";
import { TOOLS, buildToolModel } from "./tools.js";

export const KINDS = {
  normal: "Normal",
  spawn: "Spawn point",
  checkpoint: "Checkpoint",
  kill: "Kill brick",
  win: "Win pad",
  bounce: "Bounce pad",
  seat: "Seat",
  tool: "Tool pickup",
  npc: "NPC",
};
export const SHAPES = { box: "Block", wedge: "Wedge (ramp)", ball: "Ball", cylinder: "Cylinder" };
export const MATERIALS = { plastic: "Plastic", neon: "Neon (glows)", glass: "Glass (see-through)", ice: "Ice (slippery)" };
export const MAX_PARTS = 2000;

// Things in game.parts that aren't solid blocks: they never go into the physics world as parts.
export const isBlock = (p) => p.kind !== "tool" && p.kind !== "npc";
export const NPC_SIZE = [4, 5.2, 2];
export const NPC_COLORS = { head: "#f5cd30", torso: "#c4281c", leftArm: "#f5cd30", rightArm: "#f5cd30", leftLeg: "#2c2c2e", rightLeg: "#2c2c2e" };
// What an NPC looks like and how it starts out. Hats and faces: { model, colors: [..] } or null.
// respawn: seconds until it comes back after dying (-1 = never).
const cleanWear = (w, models, plain) => (w && typeof w === "object" && Object.hasOwn(models, w.model)
  ? { model: w.model, colors: [0, 1].slice(0, models[w.model].colors || 1).map((i) => safeColor(w.colors?.[i], plain[i])) } : null);
export function cleanNpc(n) {
  n = n && typeof n === "object" ? n : {};
  const colors = {};
  for (const [k] of BODY_PARTS) colors[k] = safeColor(n.colors?.[k], NPC_COLORS[k]);
  return {
    colors, hat: cleanWear(n.hat, HAT_MODELS, ["#222222", "#c4281c"]), face: cleanWear(n.face, FACE_MODELS, ["#1a1a1a", "#111111"]),
    tag: n.tag !== false, health: Math.round(clamp(num(n.health, 100), 1, 100000)), speed: clamp(num(n.speed, 12), 0, 200),
    jump: clamp(num(n.jump, 50), 0, 300),
    // tool: what it holds; drop: leaves it behind when it dies; aim: 0 (hopeless) to 1 (never misses)
    tool: Object.hasOwn(TOOLS, n.tool) ? n.tool : "", drop: n.drop === true, aim: clamp(num(n.aim, 0.5), 0, 1), respawn: n.respawn === -1 ? -1 : clamp(num(n.respawn, 5), 0, 3600),
  };
}
export const newId = () => Math.random().toString(36).slice(2, 10);

export function defaultGame() {
  return {
    version: 2,
    sky: "#87ceeb",
    parts: [
      { id: newId(), pos: [0, -0.5, 0], size: [128, 1, 128], color: "#5b9a3c", kind: "normal", locked: true },
      { id: newId(), pos: [0, 0.5, 0], size: [6, 1, 6], color: "#d9d9d9", kind: "spawn" },
    ].map(cleanPart),
    groups: {},
    welds: [], scripts: [],
    outlines: true,
  };
}

const num = (n, fallback = 0) => (Number.isFinite(+n) ? +n : fallback);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export function cleanPart(p) {
  const part = {
    id: String(p.id || newId()).slice(0, 20),
    pos: [0, 1, 2].map((i) => clamp(num(p.pos?.[i]), -10000, 10000)),
    size: [0, 1, 2].map((i) => clamp(num(p.size?.[i], 4), 0.2, 2048)),
    color: safeColor(p.color, "#a3a2a5"),
    kind: KINDS[p.kind] ? p.kind : "normal",
    shape: SHAPES[p.shape] ? p.shape : "box",
    rot: ((Math.round(num(p.rot)) % 4) + 4) % 4,
    material: MATERIALS[p.material] ? p.material : "plastic",
    locked: p.locked === true,
    anchored: p.anchored !== false, // older games had no setting: everything stays anchored
    collide: p.collide !== false,   // false: players and other parts pass through (touch still counts)
    transparency: Math.round(clamp(num(p.transparency), 0, 1) * 100) / 100, // 0 solid … 1 invisible
  };
  // Balls are always round; cylinders are round across (x = z). tilt lays a cylinder on its side.
  if (part.shape === "ball") part.size = [0, 1, 2].map(() => Math.max(...part.size));
  if (part.shape === "cylinder") { part.size[2] = part.size[0]; if (p.tilt) part.tilt = 1; }
  if (Array.isArray(p.ang) && part.kind !== "tool") {
    const ang = cleanAngles(p.ang);
    if (ang) { part.ang = ang; part.rot = 0; delete part.tilt; }
  }
  if (typeof p.group === "string" && /^[a-z0-9]{1,20}$/.test(p.group)) part.group = p.group;
  const name = cleanName(p.name);
  if (name) part.name = name;
  if (part.kind === "spawn" && typeof p.team === "string" && /^[a-z0-9]{1,20}$/.test(p.team)) part.team = p.team; // only for this team
  if (part.kind === "npc") {
    part.npc = cleanNpc(p.npc);
    part.size = [...NPC_SIZE];
    part.shape = "box";
    part.material = "plastic";
    part.color = part.npc.colors.torso;
    const turn = part.ang ? part.ang[1] : [0, 90, 180, -90][part.rot];
    setPartAngles(part, [0, turn, 0]); // always upright
    if (typeof p.team === "string" && /^[a-z0-9]{1,20}$/.test(p.team)) part.team = p.team;
    return part;
  }
  if (part.kind === "tool") {
    part.tool = TOOLS[p.tool] ? p.tool : "sword";
    part.size = [3, 3, 3];
    delete part.move;
    delete part.spin;
  }
  if (p.move) {
    const by = [0, 1, 2].map((i) => clamp(num(p.move.by?.[i]), -1000, 1000));
    if (by.some((v) => v !== 0)) part.move = { by, time: clamp(num(p.move.time, 2), 0.2, 60) };
  }
  const spin = clamp(num(p.spin), -720, 720);
  if (spin) part.spin = spin;
  return part;
}

// Never trust saved data blindly: clean it up into a valid game.
// Part and script names: plain letters, numbers, spaces and a few symbols; up to 40 characters.
export function cleanName(n) {
  if (typeof n !== "string") return "";
  return n.replace(/[^\p{L}\p{N} _\-.#!?']/gu, "").trim().slice(0, 40);
}
// Teams: [{ id, name, color }].
export function cleanTeams(list) {
  const out = [], seen = new Set();
  for (const t of Array.isArray(list) ? list.slice(0, 20) : []) {
    if (!t || typeof t.id !== "string" || !/^[a-z0-9]{1,20}$/.test(t.id) || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push({ id: t.id, name: (typeof t.name === "string" && cleanName(t.name)) || "Team", color: safeColor(t.color, "#888888") });
  }
  return out;
}
const MAX_SCRIPTS = 200, MAX_SOURCE = 20000;
// Scripts: [{ id, name, parent (part id or null = in the world), source }]
export function cleanScripts(list, partIds) {
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(list) ? list.slice(0, MAX_SCRIPTS) : []) {
    if (!s || typeof s !== "object" || typeof s.id !== "string" || !/^[a-z0-9]{1,20}$/.test(s.id) || seen.has(s.id)) continue;
    seen.add(s.id);
    if (s.parent != null && !partIds.has(s.parent)) continue; // its part is gone: so is it
    const parent = s.parent ?? null;
    const script = { id: s.id, name: cleanName(s.name) || "Script", parent, source: typeof s.source === "string" ? s.source.slice(0, MAX_SOURCE) : "" };
    // Copied toolbox scripts stay locked (they're saved as references, not code).
    if (s.locked === true && parent && typeof s.model === "string" && /^[A-Za-z0-9]{1,40}$/.test(s.model) && Number.isInteger(s.idx)) {
      Object.assign(script, { locked: true, model: s.model, idx: s.idx, modelName: cleanName(s.modelName) || "toolbox model", author: cleanName(s.author) });
    }
    out.push(script);
  }
  return out;
}

// Toolbox scripts are saved as references, never code: { id, parent, model, idx } means
// "script number idx of toolbox model `model`, inside part `parent`". Anyone may save these;
// the code itself only ever comes from the toolbox, where only Scripters can publish.
export function cleanToolRefs(list, partIds) {
  const out = [];
  const seen = new Set();
  for (const r of Array.isArray(list) ? list.slice(0, MAX_SCRIPTS) : []) {
    if (!r || typeof r !== "object" || typeof r.id !== "string" || !/^[a-z0-9]{1,20}$/.test(r.id) || seen.has(r.id)) continue;
    if (typeof r.parent !== "string" || !partIds.has(r.parent)) continue; // toolbox scripts always live in a part
    if (typeof r.model !== "string" || !/^[A-Za-z0-9]{1,40}$/.test(r.model)) continue;
    if (!Number.isInteger(r.idx) || r.idx < 0 || r.idx >= MAX_SCRIPTS) continue;
    seen.add(r.id);
    out.push({ id: r.id, parent: r.parent, model: r.model, idx: r.idx });
  }
  return out;
}
export const toolRefOf = (s) => ({ id: s.id, parent: s.parent, model: s.model, idx: s.idx });

export function parseGame(raw) {
  let g;
  try { g = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { g = null; }
  if (!g || !Array.isArray(g.parts)) return defaultGame();
  const parts = g.parts.slice(0, MAX_PARTS).filter((p) => p && typeof p === "object").map(cleanPart);
  // Keep only groups that still have parts; give every used group a name.
  const groups = {};
  for (const p of parts) {
    if (!p.group || groups[p.group]) continue;
    const name = g.groups?.[p.group]?.name;
    groups[p.group] = { name: typeof name === "string" && name.trim() ? name.trim().slice(0, 40) : "Group" };
  }
  // Welds: pairs of existing, different parts; no duplicates.
  const ids = new Set(parts.map((p) => p.id));
  const seen = new Set();
  const welds = [];
  for (const w of Array.isArray(g.welds) ? g.welds.slice(0, 8000) : []) {
    if (!Array.isArray(w) || w.length !== 2) continue;
    const [a, b] = w.map(String);
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (a === b || !ids.has(a) || !ids.has(b) || seen.has(key)) continue;
    seen.add(key);
    welds.push([a, b]);
  }
  const teams = cleanTeams(g.teams);
  return {
    version: 2, sky: safeColor(g.sky, "#87ceeb"), outlines: g.outlines !== false,
    // teamJoin: where new players go ("smallest", "none" or a team's id). teamDamage: teammates can hurt each other.
    ...(teams.length ? { teams, teamJoin: g.teamJoin === "none" || teams.some((t) => t.id === g.teamJoin) ? g.teamJoin : "smallest" } : {}),
    ...(g.teamDamage === false ? { teamDamage: false } : {}), ...(g.playerList === false ? { playerList: false } : {}),
    groups, welds, parts, scripts: cleanScripts(g.scripts, ids),
  };
}

// Size along the world axes: a tilted cylinder lies along Z, then a quarter turn swaps X and Z.
export function worldSize(p) {
  const q = p.wq || (p.ang ? partQuat(p) : null); // wq: live physics parts carry how they're turned right now
  if (q) return turnedSize(p, q);
  let s = p.tilt ? [p.size[0], p.size[2], p.size[1]] : p.size;
  if (p.rot % 2) s = [s[2], s[1], s[0]];
  return s;
}
// A part's orientation: tip over (cylinders) around X, then turn around Y.
export const partEuler = (p) => (p.ang ? new THREE.Euler(p.ang[0] * RAD, p.ang[1] * RAD, p.ang[2] * RAD, "YXZ")
  : new THREE.Euler(p.tilt ? Math.PI / 2 : 0, ((p.rot || 0) * Math.PI) / 2, 0, "YXZ"));
export const partQuat = (p) => new THREE.Quaternion().setFromEuler(partEuler(p));

const RAD = Math.PI / 180;
// Degrees rounded and kept within -180..180; null if it isn't turned at all.
function cleanAngles(a) {
  const out = [0, 1, 2].map((i) => {
    let v = num(a[i]) % 360;
    if (v > 180) v -= 360;
    if (v <= -180) v += 360;
    return Math.round(v * 100) / 100 || 0;
  });
  return out.some((v) => v) ? out : null;
}
// Angles in degrees [x, y, z] for a quaternion, and for a part as it's saved.
export function quatAngles(q) {
  const e = new THREE.Euler().setFromQuaternion(q, "YXZ");
  return cleanAngles([e.x / RAD, e.y / RAD, e.z / RAD]) || [0, 0, 0];
}
export const anglesQuat = (a) => new THREE.Quaternion().setFromEuler(new THREE.Euler(a[0] * RAD, a[1] * RAD, a[2] * RAD, "YXZ"));
export const partAngles = (p) => (p.ang ? [...p.ang] : [p.tilt ? 90 : 0, [0, 90, 180, -90][p.rot || 0], 0]);
// Turn a part to exact angles (replaces its quarter turns and tilt).
export function setPartAngles(p, a) {
  const ang = cleanAngles(a);
  p.rot = 0;
  delete p.tilt;
  if (ang) p.ang = ang; else delete p.ang;
}
// How big a turned part is along the world axes.
function turnedSize(p, q) {
  if (p.shape === "ball") return [...p.size];
  const { x, y, z, w } = q, s = p.size;
  const m = [ // rotation matrix, by rows
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]];
  if (p.shape === "cylinder") return m.map((r) => Math.abs(r[1]) * s[1] + Math.sqrt(Math.max(0, 1 - r[1] * r[1])) * s[0]);
  return m.map((r) => Math.abs(r[0]) * s[0] + Math.abs(r[1]) * s[1] + Math.abs(r[2]) * s[2]);
}
// Shortest distance from a point to a part (its box), however it's turned.
const dV = new THREE.Vector3(), dQ = new THREE.Quaternion();
export function distToPart(p, point) {
  dV.set(point.x - p.pos[0], point.y - p.pos[1], point.z - p.pos[2]).applyQuaternion(dQ.copy(p.wq || partQuat(p)).invert());
  return Math.hypot(Math.max(0, Math.abs(dV.x) - p.size[0] / 2), Math.max(0, Math.abs(dV.y) - p.size[1] / 2), Math.max(0, Math.abs(dV.z) - p.size[2] / 2));
}

export function partBounds(p) {
  const s = worldSize(p);
  return {
    min: [0, 1, 2].map((i) => p.pos[i] - s[i] / 2),
    max: [0, 1, 2].map((i) => p.pos[i] + s[i] / 2),
  };
}

// Wedge: tall side at local -Z, sloping down to +Z. Returns which world axis the slope runs along
// and +1/-1 for whether height goes up as that coordinate goes up.
export function slopeOf(rot) {
  return [{ axis: 2, dir: -1 }, { axis: 0, dir: -1 }, { axis: 2, dir: 1 }, { axis: 0, dir: 1 }][rot % 4];
}

function makeWedgeGeometry() {
  const A = [-0.5, -0.5, -0.5], B = [0.5, -0.5, -0.5], C = [0.5, -0.5, 0.5], D = [-0.5, -0.5, 0.5];
  const E = [-0.5, 0.5, -0.5], F = [0.5, 0.5, -0.5];
  const tris = [A, B, C, A, C, D, /* bottom */ A, E, F, A, F, B, /* back */
    E, D, C, E, C, F, /* slope */ A, D, E, /* left */ B, F, C /* right */];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(tris.flat(), 3));
  g.computeVertexNormals();
  return g;
}

// Three circles around a ball, for its selection outline (a sphere has no edges to draw).
function ballRings() {
  const pts = [];
  for (let axis = 0; axis < 3; axis++) {
    for (let i = 0; i < 48; i++) {
      for (const j of [i, i + 1]) {
        const a = (j / 48) * Math.PI * 2, c = Math.cos(a) * 0.5, s = Math.sin(a) * 0.5;
        pts.push(...(axis === 0 ? [0, c, s] : axis === 1 ? [c, 0, s] : [c, s, 0]));
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  return g;
}

const GEOMETRY = {
  box: new THREE.BoxGeometry(1, 1, 1),
  wedge: makeWedgeGeometry(),
  ball: new THREE.SphereGeometry(0.5, 28, 18),
  cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 28),
};
const EDGES = {
  box: new THREE.EdgesGeometry(GEOMETRY.box),
  wedge: new THREE.EdgesGeometry(GEOMETRY.wedge),
  ball: new THREE.BufferGeometry(), // smooth: no dark edge lines
  cylinder: new THREE.EdgesGeometry(GEOMETRY.cylinder, 30), // just the rims
};
const OUTLINES = { ...EDGES, ball: ballRings() };
const EDGE_MAT = new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3 });
const BASE_OPACITY = { glass: 0.35, ice: 0.85 };

function makeMaterial(part) {
  switch (part.material) {
    case "neon": return new THREE.MeshBasicMaterial({ color: part.color });
    case "glass": return new THREE.MeshLambertMaterial({ color: part.color, transparent: true, opacity: 0.35, depthWrite: false });
    case "ice": return new THREE.MeshPhongMaterial({ color: part.color, shininess: 100, specular: 0xffffff, transparent: true, opacity: 0.85 });
    default: return new THREE.MeshLambertMaterial({ color: part.color });
  }
}

// Each part is a unit shape scaled to its size, so the resize gizmo maps straight onto "size".
// minOpacity: the editor passes a little so fully transparent parts can still be seen and clicked.
// hints: editor-only markers (the arrow on seats showing which way you'll face).
export function makePartMesh(part, { minOpacity = 0, hints = false } = {}) {
  if (part.kind === "tool") return makeToolPickupMesh(part);
  if (part.kind === "npc") return makeNpcMesh(part);
  const mesh = new THREE.Mesh(GEOMETRY[part.shape] || GEOMETRY.box, makeMaterial(part));
  const edges = new THREE.LineSegments(EDGES[part.shape] || EDGES.box, EDGE_MAT);
  edges.userData.edge = true;
  mesh.add(edges);
  mesh.receiveShadow = part.material !== "neon";
  mesh.userData.partId = part.id;
  mesh.userData.look = lookOf(part);
  if (hints && part.kind === "seat") {
    const arrow = new THREE.Mesh(SEAT_ARROW, SEAT_ARROW_MAT);
    arrow.position.y = 0.502;
    arrow.userData.hint = true;
    mesh.add(arrow);
  }
  mesh.userData.minOpacity = minOpacity;
  applyPart(mesh, part);
  return mesh;
}

// Hide or show the dark edge lines on part meshes (the game's "Block outlines" setting).
export function setOutlines(meshes, on) {
  for (const m of meshes) for (const c of m.children) if (c.userData.edge) c.visible = on;
}

// Tool pickups: a faint box (so the editor can click/select/outline it) holding the tool model.
function makeToolPickupMesh(part) {
  const mesh = new THREE.Mesh(GEOMETRY.box, new THREE.MeshBasicMaterial({
    color: TOOLS[part.tool]?.color || "#ffffff", transparent: true, opacity: 0.12, depthWrite: false,
  }));
  const model = buildToolModel(part.tool);
  model.scale.setScalar(1 / 3 * 0.75); // undo the 3-stud box scale, then fit inside
  model.rotation.y = Math.PI / 4;
  model.position.z = -0.15;
  mesh.add(model);
  mesh.userData.partId = part.id;
  mesh.userData.look = `tool/${part.tool}`;
  mesh.userData.isTool = true;
  mesh.position.set(...part.pos);
  mesh.scale.set(...part.size);
  return mesh;
}

// Update position/size/turn/color. (Shape or material changes need a new mesh: see needsNewMesh.)
// In the editor an NPC is an invisible box (to click on) with a little person inside.
function makeNpcMesh(part) {
  const mesh = new THREE.Mesh(GEOMETRY.box, new THREE.MeshBasicMaterial());
  mesh.material.visible = false;
  const avatar = buildAvatar(part.npc.colors, part.npc);
  if (part.npc.tool) { avatar.setHeld(part.npc.tool); avatar.animate(0, 0, false); }
  avatar.group.scale.set(...part.size.map((s) => 1 / s));
  avatar.group.position.y = -0.5;
  mesh.add(avatar.group);
  Object.assign(mesh.userData, { partId: part.id, look: lookOf(part), isTool: true, isNpc: true }); // isTool: hidden while playing, not solid
  applyPart(mesh, part);
  return mesh;
}
export function applyPart(mesh, part) {
  if (mesh.userData.isNpc) {
    mesh.position.set(...part.pos);
    mesh.scale.set(...part.size);
    mesh.rotation.copy(partEuler(part));
    return;
  }
  if (mesh.userData.isTool) { mesh.position.set(...part.pos); return; }
  mesh.position.set(...part.pos);
  mesh.scale.set(...part.size);
  mesh.rotation.copy(partEuler(part));
  mesh.material.color.set(part.color);
  // Transparency (on top of glass/ice's own see-through look)
  const opacity = Math.max(mesh.userData.minOpacity || 0, (BASE_OPACITY[part.material] ?? 1) * (1 - (part.transparency || 0)));
  const see = opacity < 0.999;
  const m = mesh.material;
  if (m.transparent !== see || m.opacity !== opacity) {
    m.transparent = see;
    m.opacity = opacity;
    m.depthWrite = !see;
    m.needsUpdate = true;
  }
  const edges = mesh.children.find((c) => c.userData.edge);
  if (edges) {
    if (see && edges.material === EDGE_MAT) edges.material = EDGE_MAT.clone();
    if (edges.material !== EDGE_MAT) edges.material.opacity = 0.3 * opacity;
  }
  mesh.castShadow = opacity > 0.5 && part.material !== "glass";
  mesh.userData.collide = part.collide !== false;
  mesh.userData.invisible = (part.transparency || 0) >= 0.99;
  // The camera doesn't stop at see-through things.
  mesh.userData.camPass = part.material === "glass" || (part.transparency || 0) >= 0.7 || part.collide === false;
}
export const UNIT_EDGES = OUTLINES; // outline shapes, used by the editor's selection outlines
// A flat arrow on top of a seat (unit size; stretched with the part), pointing the way you face (+Z).
const SEAT_ARROW = (() => {
  const s = new THREE.Shape();
  s.moveTo(0, 0.42); s.lineTo(0.3, 0.02); s.lineTo(0.12, 0.02); s.lineTo(0.12, -0.38);
  s.lineTo(-0.12, -0.38); s.lineTo(-0.12, 0.02); s.lineTo(-0.3, 0.02); s.closePath();
  const g = new THREE.ShapeGeometry(s);
  g.rotateX(Math.PI / 2); // lie flat, tip toward +Z
  return g;
})();
const SEAT_ARROW_MAT = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
// Editor markers on/off (hidden while play-testing and in snapshots).
export function setHints(meshes, on) {
  for (const m of meshes) for (const c of m.children) if (c.userData.hint) c.visible = on;
}
const lookOf = (part) => (part.kind === "npc" ? `npc/${JSON.stringify([part.npc?.colors, part.npc?.hat, part.npc?.face, part.npc?.tool])}` : part.kind === "tool" ? `tool/${part.tool}` : `${part.shape}/${part.material}${part.kind === "seat" ? "/seat" : ""}`);
export const needsNewMesh = (mesh, part) => mesh.userData.look !== lookOf(part);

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
