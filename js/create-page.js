// The game maker. Place, select, move, resize, turn and color parts; play-test in place; save to Firestore.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import {
  initPage, db, $, el, doc, getDoc, getDocs, addDoc, updateDoc, deleteDoc, collection, serverTimestamp, toMs,
} from "./common.js";
import {
  parseGame, defaultGame, makePartMesh, cleanName, cleanToolRefs, toolRefOf, applyPart, needsNewMesh, setupScene, newId, cleanPart,
  KINDS, SHAPES, MATERIALS, MAX_PARTS, partBounds, worldSize, UNIT_EDGES, partQuat, partAngles, setPartAngles, isBlock, cleanNpc, quatAngles, setOutlines, setHints,
} from "./world.js";
import { createPlayer } from "./player-controller.js";
import { loadShop, cosmeticsFor, HAT_MODELS, FACE_MODELS, itemThumb } from "./cosmetics.js";
import { BODY_PARTS, cleanAvatar } from "./defaults.js";
import { TOOLS } from "./tools.js";
import { createToolSystem } from "./tool-system.js";
import { createPhysics, loadPhysics, assemblies } from "./physics.js";
import "./ui-select.js";
import { partThumb } from "./editor-thumbs.js";
import { takeImport } from "./game-import.js";
import { createScriptUI } from "./editor-scripts.js";
import { createScriptRuntime } from "./script-runtime.js";
import { resolveToolScripts, modelScripts } from "./toolbox-scripts.js";

const r2 = (n) => Math.round(n * 100) / 100;
const CLIPBOARD_KEY = "brickhub-clipboard";

const PRESETS = {
  block: { label: "Block", size: [4, 1, 4], color: "#a3a2a5", kind: "normal" },
  wall: { label: "Wall", size: [1, 6, 8], color: "#a3a2a5", kind: "normal" },
  wedge: { label: "Wedge", size: [4, 4, 8], color: "#a3a2a5", kind: "normal", shape: "wedge" },
  kill: { label: "Kill brick", size: [4, 1, 4], color: "#ff3b30", kind: "kill", material: "neon" },
  bounce: { label: "Bounce pad", size: [4, 1, 4], color: "#34c759", kind: "bounce" },
  ice: { label: "Ice", size: [8, 1, 8], color: "#a8e0ff", kind: "normal", material: "ice" },
  mover: { label: "Moving platform", size: [6, 1, 6], color: "#da8541", kind: "normal", move: { by: [0, 0, 16], time: 3 } },
  spinner: { label: "Spinning bar", size: [24, 1, 1], color: "#ff3b30", kind: "kill", material: "neon", spin: 90 },
  ball: { label: "Ball", size: [4, 4, 4], color: "#4f8cff", kind: "normal", shape: "ball" },
  cylinder: { label: "Cylinder", size: [4, 4, 4], color: "#a3a2a5", kind: "normal", shape: "cylinder" },
  checkpoint: { label: "Checkpoint", size: [6, 1, 6], color: "#4f8cff", kind: "checkpoint", material: "neon" },
  win: { label: "Win pad", size: [6, 1, 6], color: "#ffd60a", kind: "win", material: "neon" },
  spawn: { label: "Spawn", size: [6, 1, 6], color: "#d9d9d9", kind: "spawn" },
  npc: { label: "NPC", size: [4, 5.2, 2], color: "#c4281c", kind: "npc" },
  seat: { label: "Seat", size: [2, 1, 2], color: "#7c5c46", kind: "seat" },
  ...Object.fromEntries(Object.entries(TOOLS).map(([k, t]) => [`tool-${k}`, { label: t.label, size: [3, 3, 3], color: "#ffffff", kind: "tool", tool: k }])),
};
const KIND_LABEL = { ...KINDS, normal: "Block" };
const PRESET_DESC = {
  block: "A flat brick to build with", wall: "Tall and thin", wedge: "A ramp to walk up",
  ball: "Round. Rolls when loose", cylinder: "Round pillar; Tilt lays it down", ice: "Slippery floor",
  mover: "Slides back and forth", spinner: "Spins and kills on touch", kill: "Touching it kills you",
  bounce: "Launches players up", checkpoint: "Respawn here after dying", win: "Touch to finish the game",
  spawn: "Where players start", npc: "A character your scripts control", seat: "Touch to sit; Space to get up",
};
const TABS = {
  parts: ["block", "wall", "wedge", "ball", "cylinder", "ice"],
  gameplay: ["spawn", "checkpoint", "win", "kill", "bounce", "seat", "npc", "mover", "spinner"],
  tools: Object.keys(TOOLS).map((k) => `tool-${k}`),
};
const KIND_INFO = {
  normal: ["Plain part, nothing special", "#a3a2a5"], spawn: ["Players start here", "#d9d9d9"],
  checkpoint: ["Respawn here after dying", "#4f8cff"], kill: ["Kills players who touch it", "#ff3b30"],
  win: ["Finishes the game on touch", "#ffd60a"], bounce: ["Launches players upward", "#34c759"],
  seat: ["Players sit on it and ride along", "#7c5c46"],
  tool: ["A pickup tool players can grab", "#ffffff"],
  npc: ["A character that scripts control", "#c4281c"],
};
const SHAPE_DESC = { box: "Regular brick", wedge: "Slope; Turn changes its direction", ball: "Always round on every side", cylinder: "Round pillar; Tilt lays it down" };
const MATERIAL_COLOR = { plastic: "#a3a2a5", neon: "#ff3b30", glass: "#6e99ca", ice: "#a8e0ff" };
const MATERIAL_DESC = { plastic: "Smooth, the default look", neon: "Glows; ignores shadows", glass: "Shiny and see-through", ice: "Slippery to walk on" };
const TOOL_DESC = { rocket: "Fires a rocket that explodes", sword: "Melee swings, 25 damage", medkit: "Heals 40 HP", rifle: "Bolt-action, 60 damage (headshot 100)", smg: "Automatic, 12 damage per shot" };
const SNAP_OPTS = [["0", "Off", "Move freely"], ["0.5", "0.5 studs", "Fine placement"], ["1", "1 stud", "Default"], ["2", "2 studs", "Coarse"], ["4", "4 studs", "Very coarse"]];
const ANGLE_OPTS = [["0", "Off", "Rotate freely"], ["5", "5°", "Fine"], ["15", "15°", "Default"], ["45", "45°", "Diagonals"], ["90", "90°", "Quarter turns"]];
const QUICK_COLORS = ["#a3a2a5", "#f2f3f3", "#1b2a35", "#c4281c", "#da8541", "#f5cd30", "#4b974b", "#0d69ac",
  "#6e99ca", "#b480ff", "#ff66cc", "#7c5c46", "#a8e0ff", "#34c759", "#ff3b30", "#ffd60a"];
// The game's own scripts (not toolbox ones), as saved in the "scripts" field.
const scriptJson = (list) => JSON.stringify(list.filter((x) => !x.locked).map(({ id, name, parent, source }) => ({ id, name, parent, source })));
// { name: amount } with safe names and whole amounts.
function cleanRewards(r) {
  const out = {};
  if (r && typeof r === "object") for (const [k, v] of Object.entries(r).slice(0, 20)) {
    if (/^[A-Za-z0-9_]{1,20}$/.test(k) && Number.isInteger(v) && v >= 1 && v <= 100000) out[k] = v;
  }
  return out;
}
const partLabel = (p, welded) => (p.name ? `${p.name} · ` : "") + partLabelBase(p, welded);
const partLabelBase = (p, welded) => {
  if (p.kind === "npc") return "🧍 NPC";
  if (p.kind === "tool") return `${TOOLS[p.tool]?.icon || ""} ${TOOLS[p.tool]?.label || "Tool"}`;
  return baseLabel(p) + (p.anchored ? "" : " · loose") + (p.collide === false ? " · no collide" : "")
    + (p.transparency ? ` · ${Math.round(p.transparency * 100)}% clear` : "") + (welded?.has(p.id) ? " 🔗" : "");
};
const baseLabel = (p) => {
  const shapeName = { wedge: "Wedge", ball: "Ball", cylinder: "Cylinder" }[p.shape];
  const name = shapeName ? (p.kind === "normal" ? shapeName : `${shapeName} · ${KINDS[p.kind]}`) : KIND_LABEL[p.kind];
  return `${name} ${p.size.join("×")}${p.move ? " ↔" : ""}${p.spin ? " ⟳" : ""}`;
};

async function main() {
  const { user, profile } = await initPage();
  // Scripters (and mods) can write scripts. Everyone else can look at them, not change them.
  const canScript = profile.role === "mod" || profile.scripter === true;
  let gameId = new URLSearchParams(location.search).get("id");
  let game, thumb = null, shop = new Map();
  let savedScripts = "[]"; // the scripts as last saved (so we only send them when they change)
  let savedTools = "[]";   // the toolbox script references as last saved
  let lastUpdated = null;  // when the game was last saved (to compare with a backup draft)
  let rewards = {}, savedRewards = "{}"; // Brickbux rewards (mods only): { name: amount }
  // Mod page → Import: a game from a JSON file, opened as a new unsaved game.
  const importing = !gameId && profile.role === "mod" && new URLSearchParams(location.search).has("import");
  let imported = null;
  let fillWear = null; // fills the NPC hat and face menus
  loadShop().then((s) => { shop = s; fillWear?.(); });

  if (gameId) {
    let snap = null;
    try { snap = await getDoc(doc(db, "games", gameId)); } catch { /* not allowed */ }
    if (!snap?.exists() || snap.data().ownerUid !== user.uid) {
      $("editor").replaceWith(el("main", {}, el("h1", {}, "Can't edit this game"),
        el("p", { class: "muted" }, "It doesn't exist, or it isn't yours."),
        el("a", { class: "btn", href: "create.html" }, "Make a new game")));
      return;
    }
    const d = snap.data();
    lastUpdated = d.updatedAt;
    $("title").value = d.title;
    $("desc").value = d.description || "";
    let raw = null;
    try { raw = JSON.parse(d.data); } catch { raw = null; }
    if (raw && typeof d.scripts === "string") { try { raw.scripts = JSON.parse(d.scripts); } catch { raw.scripts = []; } }
    game = parseGame(raw || d.data);
    savedScripts = typeof d.scripts === "string" ? scriptJson(game.scripts) : "[]";
    // Toolbox scripts (locked): load their code from the toolbox.
    let refs = [];
    try { refs = cleanToolRefs(JSON.parse(d.toolScripts || "[]"), new Set(game.parts.map((p) => p.id))); } catch { refs = []; }
    savedTools = JSON.stringify(refs);
    if (refs.length) game.scripts.push(...await resolveToolScripts(refs));
    rewards = cleanRewards(d.rewards);
    savedRewards = JSON.stringify(rewards);
    if (typeof d.thumb === "string" && d.thumb.startsWith("data:image/jpeg;base64,")) thumb = d.thumb;
  } else {
    imported = importing ? takeImport(user.uid) : null;
    game = imported ? imported.game : defaultGame();
    if (imported) { $("title").value = imported.title; $("desc").value = imported.description; }
    $("deleteBtn").hidden = true;
  }
  if (profile.banned) $("saveBtn").disabled = $("testBtn").disabled = true;

  // ── Drafts: unsaved work is backed up in this browser, in case the page crashes or closes ──
  const newDraft = importing ? "import" : null; // imports don't touch the backup of another new game
  const draftKey = (id) => `bh-draft-${user.uid}-${id || newDraft || "new"}`;
  let recovered = false;
  try {
    const draft = JSON.parse(localStorage.getItem(draftKey(gameId)) || "null");
    const savedAt = gameId ? toMs(lastUpdated) : 0;
    if (draft && draft.at > savedAt + 1000 && draft.game?.parts?.length) {
      const when = new Date(draft.at).toLocaleString();
      if (confirm(`You have unsaved changes to this game from ${when}. Bring them back?`)) {
        game = parseGame(draft.game);
        if (typeof draft.title === "string") $("title").value = draft.title.slice(0, 60);
        if (typeof draft.desc === "string") $("desc").value = draft.desc.slice(0, 500);
        if (draft.rewards && profile.role === "mod") rewards = cleanRewards(draft.rewards);
        recovered = true;
      } else localStorage.removeItem(draftKey(gameId));
    }
  } catch { /* a broken draft: ignore it */ }
  function saveDraft() {
    try {
      localStorage.setItem(draftKey(gameId), JSON.stringify({
        at: Date.now(), title: $("title").value, desc: $("desc").value, game, rewards,
      }));
    } catch { /* browser storage full: skip */ }
  }
  const clearDraft = (id) => { try { localStorage.removeItem(draftKey(id)); } catch { /* ignore */ } };

  // ── Scene ──
  const canvas = $("view");
  const viewport = $("viewport");
  canvas.style.touchAction = "none";
  const { renderer, scene, camera, sun } = setupScene(canvas, game.sky, { shadowSize: 160 });
  camera.position.set(28, 22, 28);
  const orbit = new OrbitControls(camera, canvas);
  orbit.target.set(0, 0, 0);
  if (importing) { // imported games can be huge: start far enough back to see all of it
    const main = game.parts.filter((p) => !p.locked).map(partBounds);
    if (main.length) {
      const lo = [0, 1, 2].map((i) => Math.min(...main.map((b) => b.min[i])));
      const hi = [0, 1, 2].map((i) => Math.max(...main.map((b) => b.max[i])));
      const c = lo.map((v, i) => (v + hi[i]) / 2);
      const r = Math.min(2500, Math.max(40, ...hi.map((v, i) => v - lo[i])));
      orbit.target.set(...c);
      camera.position.set(c[0] + r * 0.55, c[1] + r * 0.12, c[2] + r * 0.72);
    }
  }
  orbit.update();

  const grid = new THREE.GridHelper(512, 128, 0x000000, 0x000000);
  grid.material.transparent = true;
  grid.material.opacity = 0.15;
  grid.position.y = 0.02;
  scene.add(grid);

  const tc = new TransformControls(camera, canvas);
  scene.add(tc);
  const pivot = new THREE.Object3D(); // gizmo handle when several parts are selected
  scene.add(pivot);

  // ── State ──
  const meshes = new Map();       // part id → mesh
  let sel = new Set();            // selected part ids
  let mode = "translate";
  let placing = null;             // { key, label, parts, size, groupName } while placing
  let ghost = null;               // see-through preview while placing
  let player = null;              // player controller while play-testing
  let dirty = false;
  const partById = (id) => game.parts.find((p) => p.id === id);
  const selectedParts = () => game.parts.filter((p) => sel.has(p.id));
  const snapValue = () => parseFloat($("snap").value) || 0;
  const snapTo = (v) => { const s = snapValue(); return s ? r2(Math.round(v / s) * s) : r2(v); };

  const setStatus = (t) => { $("status").textContent = t; };
  function markDirty() { dirty = true; setStatus("Unsaved changes"); }

  // ── Scripts (Explorer rows, tabs, code editor, Output) ──
  const scriptUI = createScriptUI({
    getGame: () => game, getRewards: () => rewards, canScript, isMod: profile.role === "mod",
    markDirty, pushUndo: () => pushUndo(), scheduleList: () => scheduleList(), selectedParts, setStatus,
    partTitle: (id) => { const p = partById(id); return p ? (p.name ? `"${p.name}"` : baseLabel(p)) : "a part"; },
  });
  // Scripts follow their part when it's deleted (gone) or copied (copied too).
  function pruneScripts() {
    const ids = new Set(game.parts.map((p) => p.id));
    const before = game.scripts.length;
    game.scripts = game.scripts.filter((x) => !x.parent || ids.has(x.parent));
    if (game.scripts.length !== before) scriptUI.refresh();
  }
  function copyScripts(srcParts, clones, scripts = game.scripts) {
    const map = new Map(srcParts.map((p, i) => [p.id, clones[i].id]));
    for (const x of scripts) if (map.has(x.parent)) game.scripts.push({ ...structuredClone(x), id: newId(), parent: map.get(x.parent) });
  }
  // Non-scripters can't bring scripts in (from the toolbox or another game's clipboard).
  function scriptsAllowed(list, from) {
    if (!list?.length) return [];
    if (canScript) return list;
    const ok = list.filter((x) => x.locked); // toolbox scripts are fine: they're only references
    if (ok.length < list.length) setStatus(`Some scripts in ${from} were left out (only Scripters can add their own scripts)`);
    return ok;
  }
  const LOOSE_LIMIT = 50;
  function updateCount() {
    // Loose objects (welded ones count once) are synced in multiplayer, so keep them reasonable.
    const loose = assemblies(game).filter((g) => !g.some((p) => p.anchored || p.move || p.spin)).length;
    $("count").textContent = `${game.parts.length} / ${MAX_PARTS} parts · ${loose} loose object${loose === 1 ? "" : "s"}`;
    $("count").classList.toggle("warn", loose > LOOSE_LIMIT);
    $("count").title = loose > LOOSE_LIMIT ? `Over ${LOOSE_LIMIT} loose objects can lag multiplayer and use up the free data limit. Anchor or weld some together.` : "";
  }

  function boundsOf(parts) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of parts) {
      const b = partBounds(p);
      for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], b.min[i]); max[i] = Math.max(max[i], b.max[i]); }
    }
    return { min, max, center: [0, 1, 2].map((i) => (min[i] + max[i]) / 2), size: [0, 1, 2].map((i) => max[i] - min[i]) };
  }

  // ── Meshes ──
  function addMesh(p) {
    const m = makePartMesh(p, { minOpacity: 0.12, hints: !player }); // invisible parts stay faintly visible while editing
    scene.add(m);
    meshes.set(p.id, m);
  }
  function removeMesh(id) {
    const m = meshes.get(id);
    if (!m) return;
    if (tc.object === m) tc.detach();
    scene.remove(m);
    m.material.dispose();
    meshes.delete(id);
  }
  // Shape/material changes need a brand-new mesh.
  function refreshMesh(p) {
    const m = meshes.get(p.id);
    if (m && !needsNewMesh(m, p)) { applyPart(m, p); return; }
    removeMesh(p.id);
    addMesh(p);
  }

  // ── Selection outlines ──
  // Selected parts get a blue outline; a group or multi-selection also gets one box around
  // everything. Hovering shows a faint white preview of what a click would select.
  const OUTLINE_GEO = Object.fromEntries(Object.entries(UNIT_EDGES).map(([k, g]) => [k, new LineSegmentsGeometry().fromEdgesGeometry(g)]));
  const lineMat = (color, linewidth, opacity) => new LineMaterial({ color, linewidth, transparent: true, opacity, depthTest: false });
  const selMat = lineMat(0x4f8cff, 2.5, 1), selBoxMat = lineMat(0x9ad9ff, 3, 0.95);
  const hoverMat = lineMat(0xffffff, 2, 0.6), hoverBoxMat = lineMat(0xffffff, 2.5, 0.5);
  const outlineMats = [selMat, selBoxMat, hoverMat, hoverBoxMat];
  const selBox = new LineSegments2(OUTLINE_GEO.box, selBoxMat);
  const hoverBox = new LineSegments2(OUTLINE_GEO.box, hoverBoxMat);
  for (const b of [selBox, hoverBox]) { b.renderOrder = 997; b.visible = false; scene.add(b); }
  const outlined = new Set(); // outline objects currently attached to part meshes

  function addOutline(p, material) {
    const m = meshes.get(p.id);
    if (!m) return;
    const o = new LineSegments2(OUTLINE_GEO[p.shape] || OUTLINE_GEO.box, material);
    o.scale.set(...p.size.map((s) => 1 + 0.12 / s)); // a hair bigger than the part
    o.renderOrder = 998;
    m.add(o);
    outlined.add(o);
  }
  function clearOutlines(material) {
    for (const o of [...outlined]) if (o.material === material) { o.parent?.remove(o); outlined.delete(o); }
  }
  function fitBox(boxObj, parts) {
    boxObj.visible = parts.length > 1;
    if (!boxObj.visible) return;
    const b = boundsOf(parts);
    boxObj.position.set(...b.center);
    boxObj.scale.set(...b.size.map((s) => s + 0.5));
  }
  function refreshOutlines() {
    clearOutlines(selMat);
    const parts = selectedParts();
    for (const p of parts.slice(0, 400)) addOutline(p, selMat);
    fitBox(selBox, parts);
    setHover([]);
  }
  let hoverIds = [];
  function setHover(ids) {
    ids = ids.filter((id) => !sel.has(id));
    if (ids.join() === hoverIds.join()) return;
    hoverIds = ids;
    clearOutlines(hoverMat);
    const parts = ids.map(partById).filter(Boolean);
    for (const p of parts.slice(0, 200)) addOutline(p, hoverMat);
    fitBox(hoverBox, parts);
  }
  function showOutlines(on) {
    for (const m of outlineMats) m.visible = on;
  }

  // See-through copies showing where moving parts travel to.
  const endGhosts = new THREE.Group();
  scene.add(endGhosts);
  function updateEndGhosts() {
    for (const g of [...endGhosts.children]) { endGhosts.remove(g); g.material.dispose(); }
    if (player) return;
    for (const p of selectedParts().filter((q) => q.move).slice(0, 30)) {
      const g = makePartMesh({ ...p, pos: p.pos.map((v, i) => v + p.move.by[i]) });
      g.material.transparent = true;
      g.material.opacity = 0.3;
      g.material.depthWrite = false;
      g.castShadow = false;
      g.raycast = () => {};
      endGhosts.add(g);
    }
  }

  function rebuild() {
    tc.detach();
    for (const id of [...meshes.keys()]) removeMesh(id);
    for (const p of game.parts) addMesh(p);
    scene.background.set(game.sky);
    $("sky").value = game.sky;
    $("outlinesBox").checked = game.outlines !== false;
    setSelection([...sel]);
    updateCount();
  }

  // ── Selection ──
  const groupOf = (id) => partById(id)?.group || null;
  // Clicking a grouped part selects its whole group (Alt+click picks just that part).
  function withGroups(ids) {
    const groups = new Set(ids.map(groupOf).filter(Boolean));
    if (!groups.size) return ids;
    return [...new Set([...ids, ...game.parts.filter((p) => groups.has(p.group)).map((p) => p.id)])];
  }
  function setSelection(ids) {
    sel = new Set(ids.filter((id) => meshes.has(id)));
    attachGizmo();
    renderPanel();
    scheduleList();
    refreshOutlines();
  }
  function toggleSelected(id, single = false) {
    const ids = single ? [id] : withGroups([id]);
    const next = new Set(sel);
    const allIn = ids.every((i) => next.has(i));
    for (const i of ids) allIn ? next.delete(i) : next.add(i);
    setSelection([...next]);
  }
  // The group id if the selection is exactly one whole group, else null.
  function selectedGroup() {
    const parts = selectedParts();
    const g = parts[0]?.group;
    if (!g || !parts.every((p) => p.group === g)) return null;
    return game.parts.filter((p) => p.group === g).length === parts.length ? g : null;
  }

  function attachGizmo() {
    if (player || placing || sel.size === 0) { tc.detach(); return; }
    if (sel.size === 1 && mode === "scale") { tc.detach(); return; } // resize handles take over
    if (mode === "weld") { tc.detach(); return; }
    const local = $("localAxes").checked;
    tc.setSpace(local ? "local" : "world");
    pivot.quaternion.identity();
    if (mode === "rotate") {
      // Rings around the middle; everything selected turns together.
      const parts = selectedParts();
      if (parts.length === 1) pivot.position.set(...parts[0].pos); else pivot.position.set(...boundsOf(parts).center);
      if (local) pivot.quaternion.copy(partQuat(parts[0]));
      tc.attach(pivot);
      tc.setMode("rotate");
      tc.setRotationSnap((parseFloat($("angleSnap").value) || 0) * Math.PI / 180 || null);
    } else if (sel.size === 1) {
      tc.attach(meshes.get([...sel][0]));
      tc.setMode("translate");
      tc.setTranslationSnap(snapValue() || null);
    } else {
      // Several parts: put a handle in the middle and move them all by the same amount.
      pivot.position.set(...boundsOf(selectedParts()).center);
      if (local) pivot.quaternion.copy(partQuat(selectedParts()[0]));
      tc.attach(pivot);
      tc.setMode("translate");
      tc.setTranslationSnap(null);
    }
    tc.setScaleSnap(snapValue() || null);
  }

  let dragStart = null;
  tc.addEventListener("dragging-changed", (e) => { orbit.enabled = !e.value; });
  tc.addEventListener("mouseDown", () => {
    pushUndo();
    dragStart = { pivot: pivot.position.clone(), quat: pivot.quaternion.clone(), parts: structuredClone(selectedParts()), pos: new Map(selectedParts().map((p) => [p.id, [...p.pos]])) };
  });
  tc.addEventListener("mouseUp", () => { const turned = mode === "rotate"; dragStart = null; scheduleList(); if (turned) { attachGizmo(); refreshOutlines(); } });
  tc.addEventListener("objectChange", () => {
    if (mode === "rotate") {
      if (!dragStart) return;
      const turn = pivot.quaternion.clone().multiply(dragStart.quat.clone().invert());
      for (const from of dragStart.parts) {
        const p = partById(from.id);
        if (p) { turnPart(p, from, turn, dragStart.pivot); applyPart(meshes.get(p.id), p); }
      }
      if (sel.size > 1) refreshOutlines();
    } else if (sel.size === 1) {
      const p = selectedParts()[0], m = meshes.get(p.id);
      p.pos = [r2(m.position.x), r2(m.position.y), r2(m.position.z)];
      p.size = [m.scale.x, m.scale.y, m.scale.z].map((s) => Math.min(2048, Math.max(0.2, r2(Math.abs(s)))));
      m.scale.set(...p.size);
    } else if (dragStart) {
      const s = snapValue();
      const step = (v) => (s ? Math.round(v / s) * s : v);
      const moved = pivot.position.clone().sub(dragStart.pivot).applyQuaternion(dragStart.quat.clone().invert()); // along the gizmo's own axes
      const delta = moved.set(step(moved.x), step(moved.y), step(moved.z)).applyQuaternion(dragStart.quat).toArray();
      for (const p of selectedParts()) {
        const start = dragStart.pos.get(p.id);
        p.pos = start.map((v, i) => r2(v + delta[i]));
        meshes.get(p.id).position.set(...p.pos);
      }
    }
    markDirty();
    renderPanel();
  });

  // ── Side panel ──
  function renderPanel() {
    updateEndGhosts();
    const parts = selectedParts();
    $("selPanel").hidden = !parts.length;
    $("noSel").hidden = !!parts.length;
    if (!parts.length) return;
    const first = parts[0];
    const single = parts.length === 1;
    $("xyzFields").hidden = !single;
    const g = selectedGroup();
    $("selInfo").textContent = single && !g ? partLabel(first, weldedIds())
      : g ? `📦 ${game.groups[g]?.name || "Group"} · ${parts.length} part${parts.length > 1 ? "s" : ""}`
      : `${parts.length} parts selected`;
    $("groupBtn").hidden = parts.length < 2 || !!g;
    $("renameBtn").hidden = !g;
    $("ungroupBtn").hidden = !parts.some((p) => p.group);
    if (single) {
      ["x", "y", "z"].forEach((a, i) => {
        $("pos" + a).value = first.pos[i];
        $("size" + a).value = first.size[i];
        $("rot" + a).value = partAngles(first)[i];
        $("rot" + a).disabled = first.kind === "tool" || (first.kind === "npc" && a !== "y");
        $("size" + a).disabled = !isBlock(first);
      });
    }
    $("partName").disabled = !single;
    $("partName").placeholder = single ? "Give it a name (for scripts)" : "Select one part to name it";
    if (document.activeElement !== $("partName")) $("partName").value = single ? first.name || "" : "";
    $("color").value = first.color;
    $("kind").value = parts.every((p) => p.kind === first.kind) ? first.kind : "";
    $("lockBox").checked = parts.every((p) => p.locked);
    const collideCount = parts.filter((p) => p.collide !== false).length;
    $("collideBox").checked = collideCount === parts.length;
    $("collideBox").indeterminate = collideCount > 0 && collideCount < parts.length;
    $("transparency").value = Math.round((first.transparency || 0) * 100);
    $("transparencyVal").textContent = `${Math.round((first.transparency || 0) * 100)}%`;
    const anchoredCount = parts.filter((p) => p.anchored).length;
    $("anchorBox").checked = anchoredCount === parts.length;
    $("anchorBox").indeterminate = anchoredCount > 0 && anchoredCount < parts.length;
    const nWelds = game.welds.filter(([a, b]) => sel.has(a) || sel.has(b)).length;
    $("weldInfo").textContent = nWelds ? `🔗 ${nWelds} weld${nWelds > 1 ? "s" : ""}` : "";
    $("unweldBtn").hidden = !nWelds;
    $("weldBtn").hidden = parts.length < 2;
    const allTools = parts.every((p) => p.kind === "tool");
    $("toolField").hidden = !allTools;
    renderNpc(parts);
    const allSpawns = !!game.teams?.length && parts.every((p) => p.kind === "spawn");
    $("teamField").hidden = !allSpawns;
    if (allSpawns) {
      fillMenu("spawnTeam", opt("", "Anyone", "", "Players without their own spawn"), ...game.teams.map((t) => opt(t.id, t.name, t.color, "Only this team")));
      $("spawnTeam").value = parts.every((p) => p.team === first.team) ? first.team || "" : "";
    }
    if (allTools) $("toolType").value = parts.every((p) => p.tool === first.tool) ? first.tool : "";
    $("shape").value = parts.every((p) => p.shape === first.shape) ? first.shape : "";
    $("material").value = parts.every((p) => p.material === first.material) ? first.material : "";
    const mover = parts.find((p) => p.move);
    $("moveBox").checked = !!mover;
    $("moveFields").hidden = !mover;
    if (mover) {
      ["x", "y", "z"].forEach((a, i) => { $("move" + a).value = mover.move.by[i]; });
      $("moveTime").value = mover.move.time;
    }
    $("spin").value = first.spin || 0;
  }

  function applyXYZ() {
    if (sel.size !== 1) return;
    const p = selectedParts()[0];
    const read = (id, fallback) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : fallback; };
    p.pos = ["x", "y", "z"].map((a, i) => r2(read("pos" + a, p.pos[i])));
    const before = [...p.size];
    p.size = ["x", "y", "z"].map((a, i) => Math.min(2048, Math.max(0.2, r2(read("size" + a, p.size[i])))));
    keepRound(p, p.size.findIndex((v, i) => v !== before[i]));
    const was = partAngles(p), ang = ["x", "y", "z"].map((a, i) => read("rot" + a, was[i]));
    if (p.kind !== "tool" && ang.some((v, i) => v !== was[i])) setPartAngles(p, p.kind === "npc" ? [0, ang[1], 0] : ang);
    if (p.kind === "npc") p.size = before;
    applyPart(meshes.get(p.id), p);
    attachGizmo();
    markDirty();
    renderPanel();
    scheduleList();
    refreshOutlines();
  }
  // Balls stay round (all sizes equal); cylinders stay round across (x = z).
  function keepRound(p, changedAxis) {
    if (changedAxis < 0) return;
    const v = p.size[changedAxis];
    if (p.shape === "ball") p.size = [v, v, v];
    if (p.shape === "cylinder" && changedAxis !== 1) p.size[0] = p.size[2] = v;
  }
  function applyToSelected(fn) {
    for (const p of selectedParts()) { fn(p); refreshMesh(p); }
    attachGizmo();
    markDirty();
    renderPanel();
    scheduleList();
    refreshOutlines();
  }
  function readMove() {
    const by = ["x", "y", "z"].map((a) => r2(parseFloat($("move" + a).value) || 0));
    const time = Math.min(60, Math.max(0.2, parseFloat($("moveTime").value) || 2));
    return by.some((v) => v) ? { by, time } : null;
  }

  // ── Undo ──
  const undoStack = [], redoStack = [];
  function pushUndo() {
    const s = JSON.stringify(game);
    if (undoStack[undoStack.length - 1] !== s) { undoStack.push(s); redoStack.length = 0; }
    if (undoStack.length > 100) undoStack.shift();
  }
  // Undo/redo bring back parts and which scripts exist, but never the text typed in a script
  // (the code editor has its own undo for that).
  function restore(snapshot) {
    const text = new Map(game.scripts.map((x) => [x.id, x.source]));
    game = JSON.parse(snapshot);
    for (const x of game.scripts || []) if (text.has(x.id)) x.source = text.get(x.id);
    game.scripts ||= [];
    rebuild();
    scriptUI?.refresh();
    markDirty();
  }
  function undo() {
    let s = undoStack.pop();
    const now = JSON.stringify(game);
    while (s === now) s = undoStack.pop(); // skip snapshots identical to now (e.g. focus without a change)
    if (!s) return;
    redoStack.push(now);
    restore(s);
  }
  function redo() {
    const s = redoStack.pop();
    if (!s) return;
    undoStack.push(JSON.stringify(game));
    restore(s);
  }

  // ── Part actions ──
  function insertParts(newParts) {
    if (game.parts.length + newParts.length > MAX_PARTS) {
      alert(`Max ${MAX_PARTS} parts per game.`);
      return false;
    }
    for (const p of newParts) { game.parts.push(p); addMesh(p); }
    setSelection(newParts.map((p) => p.id));
    markDirty();
    updateCount();
    return true;
  }

  function copyOffset(parts) {
    // Next to the originals, along X.
    return [r2(boundsOf(parts).size[0]), 0, 0];
  }
  // Copies get new ids; copied groups become new groups (same name) so they stay separate.
  function cloneParts(parts, offset, groupNames = game.groups) {
    const remap = {};
    return parts.map((p) => {
      const q = structuredClone(p);
      q.id = newId();
      q.pos = p.pos.map((v, i) => r2(v + offset[i]));
      if (p.group) {
        if (!remap[p.group]) {
          remap[p.group] = newId();
          game.groups[remap[p.group]] = { name: groupNames?.[p.group]?.name || "Group" };
        }
        q.group = remap[p.group];
      }
      return q;
    });
  }
  // Forget groups with no parts left; make sure every used group has a name.
  function pruneGroups() {
    const used = new Set(game.parts.map((p) => p.group).filter(Boolean));
    for (const g of Object.keys(game.groups)) if (!used.has(g)) delete game.groups[g];
    for (const g of used) game.groups[g] ||= { name: "Group" };
  }
  function afterGroupChange() {
    pruneGroups();
    markDirty();
    renderPanel();
    scheduleList();
    refreshOutlines();
  }
  function groupSelection() {
    const parts = selectedParts();
    if (parts.length < 2) { setStatus("Select 2 or more parts to group them"); return; }
    pushUndo();
    const gid = newId();
    let n = Object.keys(game.groups).length + 1;
    const names = new Set(Object.values(game.groups).map((g) => g.name));
    while (names.has(`Group ${n}`)) n++;
    game.groups[gid] = { name: `Group ${n}` };
    for (const p of parts) p.group = gid;
    afterGroupChange();
  }
  function ungroupSelection() {
    const parts = selectedParts().filter((p) => p.group);
    if (!parts.length) return;
    pushUndo();
    for (const p of parts) delete p.group;
    afterGroupChange();
  }
  function renameGroup(gid) {
    const name = prompt("Group name:", game.groups[gid]?.name || "Group");
    if (name == null || !name.trim()) return;
    pushUndo();
    game.groups[gid] = { name: name.trim().slice(0, 40) };
    afterGroupChange();
  }

  // Copy the welds that connect parts inside a copied set onto the copies.
  function copyWelds(srcParts, clones, welds = game.welds) {
    const map = new Map(srcParts.map((p, i) => [p.id, clones[i].id]));
    for (const [a, b] of welds) if (map.has(a) && map.has(b)) addWeld(map.get(a), map.get(b));
  }
  function duplicate() {
    const parts = selectedParts();
    if (!parts.length) return;
    pushUndo();
    const clones = cloneParts(parts, copyOffset(parts));
    if (insertParts(clones)) { copyWelds(parts, clones); copyScripts(parts, clones, scriptsAllowed(game.scripts, "these parts")); scheduleList(); }
  }

  function deleteSelected() {
    if (!sel.size) return;
    pushUndo();
    game.parts = game.parts.filter((p) => !sel.has(p.id));
    for (const id of sel) removeMesh(id);
    pruneGroups();
    pruneWelds();
    pruneScripts();
    setSelection([]);
    markDirty();
    updateCount();
  }

  function copy() {
    const parts = selectedParts();
    if (!parts.length) return false;
    const groups = Object.fromEntries(parts.filter((p) => p.group).map((p) => [p.group, game.groups[p.group]]));
    const ids = new Set(parts.map((p) => p.id));
    const welds = game.welds.filter(([a, b]) => ids.has(a) && ids.has(b));
    const scripts = game.scripts.filter((x) => ids.has(x.parent));
    localStorage.setItem(CLIPBOARD_KEY, JSON.stringify({ from: gameId || "new", parts, groups, welds, scripts }));
    setStatus(`Copied ${parts.length} part${parts.length > 1 ? "s" : ""}`);
    return true;
  }
  function paste() {
    let clip;
    try { clip = JSON.parse(localStorage.getItem(CLIPBOARD_KEY)); } catch { clip = null; }
    if (!clip?.parts?.length) return;
    const parsed = parseGame({ parts: clip.parts, groups: clip.groups, welds: clip.welds, scripts: clip.scripts });
    const parts = parsed.parts;
    pushUndo();
    // Same game: paste next to the originals. Another game: paste at the same spot.
    const offset = clip.from === (gameId || "new") ? copyOffset(parts) : [0, 0, 0];
    const clones = cloneParts(parts, offset, parsed.groups);
    if (insertParts(clones)) { copyWelds(parts, clones, parsed.welds); copyScripts(parts, clones, scriptsAllowed(parsed.scripts, "what you pasted")); scheduleList(); }
  }

  // Turn 90° around Y (R) or tip over around X (T). A group also swings around its middle.
  // Boxes just swap their sizes; wedges turn for real (rot), so their slope faces a new way.
  // Turn a part by a quaternion around a point. from: how the part was before (can be itself).
  const r3 = (n) => Math.round(n * 1000) / 1000;
  function turnPart(p, from, turn, center) {
    const at = new THREE.Vector3(...from.pos).sub(center).applyQuaternion(turn).add(center);
    p.pos = [r3(at.x), r3(at.y), r3(at.z)];
    if (from.move) p.move.by = new THREE.Vector3(...from.move.by).applyQuaternion(turn).toArray().map(r2);
    if (p.kind === "npc") { // always upright: only turn left and right
      const f = new THREE.Vector3(0, 0, 1).applyQuaternion(partQuat(from)).applyQuaternion(turn);
      if (Math.hypot(f.x, f.z) > 0.1) setPartAngles(p, [0, (Math.atan2(f.x, f.z) * 180) / Math.PI, 0]);
    } else if (p.kind !== "tool") setPartAngles(p, quatAngles(turn.clone().multiply(partQuat(from))));
  }
  function rotateSelection(axis) {
    const parts = selectedParts();
    if (!parts.length) return;
    pushUndo();
    const c = boundsOf(parts).center;
    const quarter = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(axis === "x" ? 1 : 0, axis === "y" ? 1 : 0, 0), Math.PI / 2);
    for (const p of parts) {
      // Freely rotated parts (and tipping a wedge) really turn; straight boxes just swap sizes.
      if (p.kind === "npc" && axis === "x") turnPart(p, structuredClone(p), new THREE.Quaternion(), new THREE.Vector3(...c));
      else if (p.ang || p.kind === "npc" || (axis === "x" && p.shape === "wedge")) turnPart(p, structuredClone(p), quarter, new THREE.Vector3(...c));
      else if (axis === "y") {
        // Same direction three.js uses for +90° around Y: +X goes to -Z.
        const dx = p.pos[0] - c[0], dz = p.pos[2] - c[2];
        p.pos[0] = r2(c[0] + dz);
        p.pos[2] = r2(c[2] - dx);
        if (p.shape === "wedge" || p.kind === "seat" || (p.shape === "cylinder" && p.tilt)) p.rot = (p.rot + 1) % 4;
        else if (p.shape === "box") [p.size[0], p.size[2]] = [p.size[2], p.size[0]];
        if (p.move) p.move.by = [p.move.by[2], p.move.by[1], -p.move.by[0]];
      } else {
        const dy = p.pos[1] - c[1], dz = p.pos[2] - c[2];
        p.pos[1] = r2(c[1] - dz);
        p.pos[2] = r2(c[2] + dy);
        if (p.shape === "cylinder") { if (p.tilt) delete p.tilt; else p.tilt = 1; } // lay down / stand up
        else if (p.shape === "box") [p.size[1], p.size[2]] = [p.size[2], p.size[1]];
        if (p.move) p.move.by = [p.move.by[0], -p.move.by[2], p.move.by[1]];
      }
      applyPart(meshes.get(p.id), p);
    }
    attachGizmo();
    markDirty();
    renderPanel();
    scheduleList();
    refreshOutlines();
  }

  function setMode(m) {
    mode = m;
    weldFrom = null;
    attachGizmo();
    $("moveBtn").classList.toggle("on", m === "translate");
    $("scaleBtn").classList.toggle("on", m === "scale");
    $("rotateToolBtn").classList.toggle("on", m === "rotate");
    $("weldToolBtn").classList.toggle("on", m === "weld");
    $("placeHint").hidden = m !== "weld";
    if (m === "weld") $("placeHint").textContent = "Weld tool: click a part, then the part to weld it to · Esc to stop";
  }

  // ── Welds ──
  const weldKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  function addWeld(a, b) {
    if (a === b || game.welds.some(([x, y]) => weldKey(x, y) === weldKey(a, b))) return false;
    game.welds.push([a, b]);
    return true;
  }
  function pruneWelds() {
    const ids = new Set(game.parts.map((p) => p.id));
    game.welds = game.welds.filter(([a, b]) => ids.has(a) && ids.has(b));
  }
  const weldedIds = () => new Set(game.welds.flat());
  const anchoredWarning = (n) => `${n === 1 ? "One of these parts is" : `${n} of these parts are`} anchored. ` +
    "Welded parts move as one object, so the whole thing will stay anchored in place. Weld anyway?";
  function afterWeldChange(msg) {
    updateCount();
    markDirty();
    renderPanel();
    scheduleList();
    if (msg) setStatus(msg);
  }
  // Weld every selected part together, each to its nearest neighbour (tidy weld lines).
  function weldSelected() {
    const parts = selectedParts().filter(isBlock);
    if (parts.length < 2) { setStatus("Select 2 or more parts to weld"); return; }
    const anchored = parts.filter((p) => p.anchored).length;
    if (anchored && !confirm(anchoredWarning(anchored))) return;
    pushUndo();
    const dist = (a, b) => Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]);
    const done = [parts[0]], left = parts.slice(1);
    while (left.length) {
      let best = null;
      for (const a of done) for (const b of left) { const d = dist(a, b); if (!best || d < best.d) best = { a, b, d }; }
      addWeld(best.a.id, best.b.id);
      done.push(best.b);
      left.splice(left.indexOf(best.b), 1);
    }
    afterWeldChange(`Welded ${parts.length} parts together`);
  }
  function unweldSelected() {
    const before = game.welds.length;
    const kept = game.welds.filter(([a, b]) => !sel.has(a) && !sel.has(b));
    if (kept.length === before) { setStatus("No welds on the selected parts"); return; }
    pushUndo();
    game.welds = kept;
    afterWeldChange(`Removed ${before - kept.length} weld${before - kept.length > 1 ? "s" : ""}`);
  }
  // Weld tool: first click picks a part, second click welds (or unwelds) it to the first.
  let weldFrom = null;
  function weldToolClick(id) {
    const p = partById(id);
    if (!p || !isBlock(p)) return;
    if (!weldFrom || weldFrom === id) {
      weldFrom = weldFrom === id ? null : id;
      setSelection(weldFrom ? [weldFrom] : []);
      $("placeHint").textContent = weldFrom ? "Now click the part to weld it to · Esc to cancel" : "Weld tool: click a part, then the part to weld it to · Esc to stop";
      return;
    }
    const a = partById(weldFrom);
    pushUndo();
    if (game.welds.some(([x, y]) => weldKey(x, y) === weldKey(a.id, id))) {
      game.welds = game.welds.filter(([x, y]) => weldKey(x, y) !== weldKey(a.id, id));
      afterWeldChange("Weld removed");
    } else {
      addWeld(a.id, id);
      afterWeldChange(a.anchored || p.anchored
        ? "Welded. One of them is anchored, so they'll both stay in place."
        : "Welded");
    }
    weldFrom = null;
    setSelection([a.id, id]);
    $("placeHint").textContent = "Weld tool: click a part, then the part to weld it to · Esc to stop";
  }

  // Orange lines between welded parts: for the selection, or all of them in the weld tool.
  const weldLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xff9f1a, depthTest: false, transparent: true }));
  const weldDots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0xff9f1a, size: 7, sizeAttenuation: false, depthTest: false }));
  weldLines.renderOrder = weldDots.renderOrder = 999;
  scene.add(weldLines, weldDots);
  let weldSig = "";
  function updateWeldMarkers() {
    const showAll = mode === "weld" || $("showWelds").checked;
    const list = player ? [] : game.welds.filter(([a, b]) => showAll || sel.has(a) || sel.has(b));
    const byId = new Map(game.parts.map((p) => [p.id, p]));
    const line = [], dots = [];
    for (const [a, b] of list) {
      const pa = byId.get(a)?.pos, pb = byId.get(b)?.pos;
      if (!pa || !pb) continue;
      line.push(...pa, ...pb);
      dots.push((pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2);
    }
    const sig = line.join(",");
    if (sig === weldSig) return; // nothing changed: don't rebuild
    weldSig = sig;
    weldLines.geometry.setAttribute("position", new THREE.Float32BufferAttribute(line, 3));
    weldDots.geometry.setAttribute("position", new THREE.Float32BufferAttribute(dots, 3));
    weldLines.visible = weldDots.visible = line.length > 0;
  }


  function focusSelection() {
    const parts = selectedParts();
    if (!parts.length) return;
    orbit.target.set(...boundsOf(parts).center);
    orbit.update();
  }

  // ── Place mode ──
  // A placing spec holds parts centred on (0,0,0), their overall size, and (for toolbox
  // models) a group name, so the same code places single presets and whole models.
  function presetSpec(name) {
    const p = cleanPart({ ...PRESETS[name], id: "x", pos: [0, 0, 0] });
    return { key: name, label: PRESETS[name].label, parts: [p], size: worldSize(p) };
  }
  function startPlacing(spec) {
    stopPlacing();
    placing = spec;
    ghost = new THREE.Group();
    for (const p of spec.parts) {
      const m = makePartMesh(p, { hints: true });
      m.material.transparent = true;
      m.material.opacity = 0.55;
      m.material.depthWrite = false;
      m.castShadow = false;
      ghost.add(m);
    }
    ghost.visible = false;
    scene.add(ghost);
    $("placeHint").textContent = `Placing ${spec.label} — click to place · Esc to stop`;
    $("placeHint").hidden = false;
    document.querySelectorAll("[data-add]").forEach((b) => b.classList.toggle("on", b.dataset.add === spec.key));
    setHover([]);
    attachGizmo();
  }
  function stopPlacing() {
    if (!placing) return;
    placing = null;
    scene.remove(ghost);
    for (const m of ghost.children) m.material.dispose();
    ghost = null;
    $("placeHint").hidden = true;
    document.querySelectorAll("[data-add]").forEach((b) => b.classList.remove("on"));
    attachGizmo();
  }

  const ray = new THREE.Raycaster();
  function rayFromEvent(e) {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  }
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  // Where the ghost should go: against whatever face the mouse is over, else on the ground.
  function placementAt(e) {
    rayFromEvent(e);
    const size = placing.size;
    const hit = ray.intersectObjects([...meshes.values()], false)[0];
    if (hit) {
      const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
      const axis = Math.abs(n.x) > 0.5 ? 0 : Math.abs(n.y) > 0.5 ? 1 : 2;
      const sign = Math.sign(n.getComponent(axis));
      const pt = hit.point.toArray();
      return pt.map((v, i) => (i === axis ? r2(v + (sign * size[i]) / 2) : snapTo(v)));
    }
    const pt = new THREE.Vector3();
    if (!ray.ray.intersectPlane(ground, pt)) return null;
    return [snapTo(pt.x), size[1] / 2, snapTo(pt.z)];
  }

  function placeAt(center) {
    if (game.parts.length + placing.parts.length > MAX_PARTS) { alert(`Max ${MAX_PARTS} parts per game.`); return; }
    pushUndo();
    const gid = placing.groupName ? newId() : null;
    if (gid) game.groups[gid] = { name: placing.groupName };
    const clones = placing.parts.map((p) => cleanPart({
      ...structuredClone(p), id: newId(), pos: p.pos.map((v, i) => r2(v + center[i])), ...(gid ? { group: gid } : {}),
    }));
    if (insertParts(clones)) {
      if (placing.welds) copyWelds(placing.parts, clones, placing.welds);
      if (placing.scripts?.length) { copyScripts(placing.parts, clones, scriptsAllowed(placing.scripts, "this model")); scheduleList(); }
    }
  }

  // ── Resize handles: one ball per face; dragging one moves only that face ──
  const handles = new THREE.Group();
  scene.add(handles);
  const handleGeo = new THREE.SphereGeometry(1, 16, 12);
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [1, -1]) {
      const m = new THREE.Mesh(handleGeo, new THREE.MeshBasicMaterial({
        color: [0xff5a5a, 0x4cd964, 0x4f8cff][axis], depthTest: false, transparent: true, opacity: 0.9,
      }));
      m.renderOrder = 999;
      m.userData = { axis, sign };
      handles.add(m);
    }
  }
  handles.visible = false;
  // World direction of a part's own X/Y/Z axis (wedges can be turned).
  function axisDir(p, axis) {
    return new THREE.Vector3(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0).applyQuaternion(partQuat(p));
  }
  const tmpV = new THREE.Vector3();
  function updateHandles() {
    let p = sel.size === 1 && mode === "scale" && !player && !placing ? selectedParts()[0] : null;
    if (p && !isBlock(p)) p = null; // pickups and NPCs are a fixed size
    handles.visible = !!p;
    if (!p) return;
    for (const h of handles.children) {
      const { axis, sign } = h.userData;
      tmpV.copy(axisDir(p, axis)).multiplyScalar((sign * p.size[axis]) / 2).add(new THREE.Vector3(...p.pos));
      h.position.copy(tmpV);
      h.scale.setScalar(camera.position.distanceTo(tmpV) * 0.016);
    }
  }

  let resizeDrag = null;
  viewport.addEventListener("pointerdown", (e) => {
    if (!handles.visible || e.button !== 0 || e.target !== canvas) return;
    rayFromEvent(e);
    const hit = ray.intersectObjects(handles.children, false)[0];
    if (!hit) return;
    orbit.enabled = false; // capture phase: switch the camera off before it sees this click
    pushUndo();
    const p = selectedParts()[0];
    const { axis, sign } = hit.object.userData;
    const dir = axisDir(p, axis).multiplyScalar(sign); // outward from the face being pulled
    const facePoint = hit.object.position.clone();
    const view = new THREE.Vector3().subVectors(facePoint, camera.position);
    const normal = new THREE.Vector3().crossVectors(dir, new THREE.Vector3().crossVectors(view, dir)).normalize();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, facePoint);
    const start = new THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, start)) { orbit.enabled = true; return; }
    resizeDrag = { p, axis, dir, plane, start, startPos: [...p.pos], startSize: p.size[axis] };
  }, true);
  addEventListener("pointermove", (e) => {
    if (!resizeDrag) return;
    rayFromEvent(e);
    const pt = new THREE.Vector3();
    if (!ray.ray.intersectPlane(resizeDrag.plane, pt)) return;
    const { p, axis, dir, start, startPos, startSize } = resizeDrag;
    const s = snapValue();
    let size = startSize + pt.sub(start).dot(dir);
    if (s) size = Math.round(size / s) * s;
    size = r2(Math.min(2048, Math.max(s || 0.2, 0.2, size)));
    const grow = size - startSize;
    p.size[axis] = size;
    keepRound(p, axis);
    p.pos = startPos.map((v, i) => r2(v + (dir.getComponent(i) * grow) / 2)); // opposite face stays put
    applyPart(meshes.get(p.id), p);
    markDirty();
    renderPanel();
  });
  addEventListener("pointerup", () => {
    if (!resizeDrag) return;
    resizeDrag = null;
    downAt = null; // not a click
    orbit.enabled = true;
    scheduleList();
  });

  // ── Mouse in the world ──
  const pickPart = (e) => {
    rayFromEvent(e);
    for (const hit of ray.intersectObjects([...meshes.values()], false)) {
      const p = partById(hit.object.userData.partId);
      if (p && !p.locked) return p.id;
    }
    return null;
  };

  let downAt = null;
  let box = null; // Shift+drag selection rectangle

  // Capture phase so Shift+drag can switch the camera off before OrbitControls sees it.
  viewport.addEventListener("pointerdown", (e) => {
    if (player || e.target !== canvas) return;
    downAt = [e.clientX, e.clientY];
    if (e.shiftKey && e.button === 0 && !placing && !tc.axis) {
      orbit.enabled = false;
      box = { x0: e.clientX, y0: e.clientY };
    }
  }, true);

  canvas.addEventListener("pointermove", (e) => {
    if (player) return;
    if (!placing && !box && !resizeDrag && e.buttons === 0) {
      const id = pickPart(e);
      setHover(id ? (e.altKey || mode === "weld" ? [id] : withGroups([id])) : []);
    }
    if (placing) {
      const pos = placementAt(e);
      ghost.visible = !!pos;
      if (pos) ghost.position.set(...pos);
    }
    if (box) {
      const r = viewport.getBoundingClientRect();
      Object.assign($("boxSel").style, {
        left: Math.min(box.x0, e.clientX) - r.left + "px", top: Math.min(box.y0, e.clientY) - r.top + "px",
        width: Math.abs(e.clientX - box.x0) + "px", height: Math.abs(e.clientY - box.y0) + "px",
      });
      $("boxSel").hidden = Math.hypot(e.clientX - box.x0, e.clientY - box.y0) < 4;
    }
  });
  canvas.addEventListener("pointerleave", () => { if (ghost) ghost.visible = false; setHover([]); });

  addEventListener("pointerup", (e) => {
    if (player || !downAt) return;
    const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]);
    downAt = null;

    if (box) {
      const b = box;
      box = null;
      orbit.enabled = true;
      $("boxSel").hidden = true;
      if (moved >= 4) {
        const r = canvas.getBoundingClientRect();
        const x1 = Math.min(b.x0, e.clientX), x2 = Math.max(b.x0, e.clientX);
        const y1 = Math.min(b.y0, e.clientY), y2 = Math.max(b.y0, e.clientY);
        const v = new THREE.Vector3();
        const inBox = game.parts.filter((p) => {
          if (p.locked) return false;
          v.set(...p.pos).project(camera);
          if (v.z > 1) return false; // behind the camera
          const sx = r.left + ((v.x + 1) / 2) * r.width, sy = r.top + ((1 - v.y) / 2) * r.height;
          return sx >= x1 && sx <= x2 && sy >= y1 && sy <= y2;
        }).map((p) => p.id);
        setSelection(withGroups([...sel, ...inBox]));
        return;
      }
    }

    if (e.target !== canvas || moved > 4 || tc.dragging || tc.axis) return;
    if (e.button === 2 && placing) { stopPlacing(); return; }
    if (e.button !== 0) return;
    if (placing) {
      const pos = placementAt(e);
      if (pos) placeAt(pos);
      return;
    }
    const id = pickPart(e);
    if (mode === "weld") { if (id) weldToolClick(id); else { weldFrom = null; setSelection([]); } return; }
    if (e.shiftKey) { if (id) toggleSelected(id, e.altKey); }
    else setSelection(id ? (e.altKey ? [id] : withGroups([id])) : []);
  });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  // ── Parts list ──
  let listQueued = false;
  function scheduleList() {
    if (listQueued) return;
    listQueued = true;
    requestAnimationFrame(() => { listQueued = false; renderList(); });
  }
  const collapsedGroups = new Set();
  let welded = new Set();
  function renderList() {
    welded = weldedIds();
    const q = $("explorerSearch").value.trim().toLowerCase();
    if (q) {
      const hits = game.parts.filter((p) => partLabel(p, welded).toLowerCase().includes(q)
        || (p.group && (game.groups[p.group]?.name || "").toLowerCase().includes(q)));
      const out = [...hits.map((p) => partRow(p, false)), ...scriptUI.searchRows(q)];
      $("partsList").replaceChildren(...(out.length ? out : [el("p", { class: "muted small" }, "No matches.")]));
      return;
    }
    const rows = [...scriptUI.worldRows()];
    const seen = new Set();
    for (const p of game.parts) {
      if (!p.group) { rows.push(partRow(p, false), ...scriptUI.rowsFor(p.id, false)); continue; }
      if (seen.has(p.group)) continue;
      seen.add(p.group);
      const gid = p.group;
      const members = game.parts.filter((q) => q.group === gid);
      const ids = members.map((q) => q.id);
      const open = !collapsedGroups.has(gid);
      rows.push(el("div", {
        class: "part-item group-row" + (ids.every((i) => sel.has(i)) ? " sel" : ""),
        title: "Click to select · double-click to rename",
        onclick: (e) => {
          if (e.shiftKey || e.ctrlKey || e.metaKey) {
            const allIn = ids.every((i) => sel.has(i));
            setSelection(allIn ? [...sel].filter((i) => !ids.includes(i)) : [...sel, ...ids]);
          } else setSelection(ids);
        },
        ondblclick: () => renameGroup(gid),
      },
      el("button", {
        class: "twisty", title: open ? "Collapse" : "Expand",
        onclick: (e) => { e.stopPropagation(); open ? collapsedGroups.add(gid) : collapsedGroups.delete(gid); scheduleList(); },
      }, open ? "▾" : "▸"),
      el("span", { class: "lbl" }, `📦 ${game.groups[gid]?.name || "Group"}`),
      el("span", { class: "muted" }, members.length)));
      if (open) for (const q of members) rows.push(partRow(q, true), ...scriptUI.rowsFor(q.id, true));
    }
    $("partsList").replaceChildren(...rows);
    $("partsList").querySelector(".sel")?.scrollIntoView({ block: "nearest" });
  }
  // In the list, clicking a part inside a group selects just that part.
  function partRow(p, inGroup) {
    const row = partRowEl(p, inGroup);
    scriptUI.makeDropTarget(row, p.id);
    return row;
  }
  function partRowEl(p, inGroup) {
    return el("div", {
      class: "part-item" + (inGroup ? " in-group" : "") + (sel.has(p.id) ? " sel" : ""),
      onclick: (e) => (e.shiftKey || e.ctrlKey || e.metaKey ? toggleSelected(p.id, true) : setSelection([p.id])),
      ondblclick: () => { setSelection([p.id]); focusSelection(); },
    },
    el("span", { class: "sw", style: `background:${p.color}` }),
    el("span", { class: "lbl" }, partLabel(p, welded)),
    el("button", {
      class: "lk" + (p.locked ? " on" : ""),
      title: p.locked ? "Locked — click to unlock" : "Click to lock",
      onclick: (e) => {
        e.stopPropagation();
        pushUndo();
        p.locked = !p.locked;
        markDirty();
        renderPanel();
        scheduleList();
      },
    }, p.locked ? "🔒" : "🔓"));
  }
  $("explorerSearch").addEventListener("input", scheduleList);
  $("partName").addEventListener("input", () => {
    const p = selectedParts();
    if (p.length !== 1) return;
    const clean = cleanName($("partName").value);
    if ((p[0].name || "") === clean) return;
    if (clean) p[0].name = clean; else delete p[0].name;
    markDirty();
    scheduleList();
  });
  $("partName").addEventListener("change", () => { $("partName").value = selectedParts()[0]?.name || ""; renderPanel(); });

  // ── Play-test ──
  let savedCam = null;
  let tools = null;
  let runtime = null; // scripts while play-testing
  let flashTimer;
  function flash(text, ms = 800) {
    $("flash").textContent = text;
    $("flash").classList.add("show");
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => $("flash").classList.remove("show"), ms);
  }
  let physics = null, starting = false;
  async function startPlay() {
    if (player || starting) return;
    starting = true;
    stopPlacing();
    document.activeElement?.blur();
    $("playBtn").textContent = "Starting…";
    try {
      physics = await createPhysics(game, [...meshes.values()]);
    } catch (err) {
      console.error(err);
      alert("Couldn't start the physics engine. Check your connection and try again.");
      $("playBtn").textContent = "▶ Play test";
      starting = false;
      return;
    }
    starting = false;
    savedCam = { pos: camera.position.clone(), target: orbit.target.clone() };
    orbit.enabled = false;
    grid.visible = false;
    player = createPlayer({
      scene, camera, canvas, sun, physics,
      meshes: [...meshes.values()],
      avatarColors: profile.avatar,
      cosmetics: cosmeticsFor(profile, shop),
      onDeath: (cause) => tools?.handleDeath(cause),
      onWin: (t) => flash(`You win! ${t.toFixed(2)}s`, 2500),
      onCheckpoint: () => flash("Checkpoint!"),
    });
    tools = createToolSystem({ scene, camera, canvas, player, game, meshes: [...meshes.values()], room: null, hudRoot: viewport, physics });
    scriptUI.showWorld();
    scriptUI.clearOutput();
    if (game.scripts.length) scriptUI.addOutput({ kind: "info", text: `Running ${game.scripts.length} script${game.scripts.length > 1 ? "s" : ""}…` });
    runtime = createScriptRuntime({
      game, scene, physics, player, tools, camera, canvas, hudRoot: viewport, shop, myName: profile.username,
      onOutput: (o) => scriptUI.addOutput(o),
      saveBackup: `bh-playtest-backup-${gameId || "new"}`,
      saveStore: { // play tests keep their own saves in this browser
        read: async () => ({ d: JSON.parse(localStorage.getItem(`bh-playtest-saves-${gameId || "new"}`) || "{}"), at: 0 }),
        write: async (d) => localStorage.setItem(`bh-playtest-saves-${gameId || "new"}`, JSON.stringify(d)),
      },
      rewards, rewardsOn: profile.role === "mod",
      onReward: (name, amount) => {
        runtime?.notify(`Play test: you'd get ${amount} Brickbux for "${name}" (once a day)`, 3);
        scriptUI.addOutput({ kind: "info", text: `reward "${name}": ${amount} Brickbux (not given in play test)` });
      },
    });
    setOutlines([...meshes.values()], game.outlines !== false);
    setHints([...meshes.values()], false);
    updateEndGhosts();
    attachGizmo();
    setHover([]);
    showOutlines(false);
    document.body.classList.add("playing");
    $("playBtn").textContent = "■ Stop (Esc)";
    $("playHud").hidden = false;
  }
  function stopPlay() {
    if (!player) return;
    // Each step on its own: even if the game crashed, we always get back to editing.
    const safely = (f) => { try { f(); } catch (err) { console.warn("While stopping the play test:", err); } };
    safely(() => runtime?.dispose());
    runtime = null;
    safely(() => tools?.dispose());
    tools = null;
    safely(() => player.dispose());
    player = null;
    safely(() => physics.resetMeshes());
    safely(() => physics.dispose());
    physics = null;
    setOutlines([...meshes.values()], true);
    setHints([...meshes.values()], true);
    for (const p of game.parts) { const m = meshes.get(p.id); m.visible = true; applyPart(m, p); } // put moved/fallen parts back
    camera.position.copy(savedCam.pos);
    orbit.target.copy(savedCam.target);
    orbit.enabled = true;
    orbit.update();
    sun.position.set(60, 120, 40);
    sun.target.position.set(0, 0, 0);
    grid.visible = $("gridToggle").checked;
    document.body.classList.remove("playing");
    $("playBtn").textContent = "▶ Play test";
    $("playHud").hidden = true;
    attachGizmo();
    updateEndGhosts();
    showOutlines(true);
  }

  // ── Snapshots: a 16:9 picture without editor helpers ──
  // only: show just these part ids; frame: aim the camera at these bounds (for toolbox models).
  function captureView(W, H, maxLen, { only, frame } = {}) {
    const helpers = [grid, tc, endGhosts, handles, ghost, selBox, hoverBox].filter(Boolean);
    const was = helpers.map((h) => h.visible);
    helpers.forEach((h) => { h.visible = false; });
    showOutlines(false);
    setHints([...meshes.values()], false);
    const hidden = [];
    if (only) for (const [id, m] of meshes) if (!only.has(id) && m.visible) { m.visible = false; hidden.push(m); }
    const savedPos = camera.position.clone();
    if (frame) {
      const r = Math.max(...frame.size) * 0.8 + 2;
      camera.position.set(frame.center[0] + r * 1.25, frame.center[1] + r * 0.9, frame.center[2] + r * 1.25);
      camera.lookAt(...frame.center);
    }
    renderer.render(scene, camera);
    const src = renderer.domElement;
    let sw = src.width, sh = Math.round(src.width * 9 / 16);
    if (sh > src.height) { sh = src.height; sw = Math.round(src.height * 16 / 9); }
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    c.getContext("2d").drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, W, H);
    if (frame) { camera.position.copy(savedPos); orbit.update(); }
    for (const m of hidden) m.visible = true;
    helpers.forEach((h, i) => { h.visible = was[i]; });
    showOutlines(true);
    setHints([...meshes.values()], true);
    let q = 0.75;
    let url = c.toDataURL("image/jpeg", q);
    while (url.length > maxLen && q > 0.3) { q -= 0.1; url = c.toDataURL("image/jpeg", q); }
    return url;
  }
  function captureThumb() {
    thumb = captureView(480, 270, 110000);
    showThumb();
  }

  // ── Toolbox: shared models anyone can place ──
  let models = null;
  const toolSearch = el("input", { placeholder: "Search models…", class: "tool-search", oninput: () => renderToolbox() });
  async function loadModels() {
    $("toolbox").replaceChildren(el("p", { class: "muted small" }, "Loading…"));
    try {
      const s = await getDocs(collection(db, "models"));
      models = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
    } catch (err) { models = []; console.warn(err); }
    renderToolbox();
  }
  function renderToolbox() {
    if (!models) { loadModels(); return; }
    const q = toolSearch.value.trim().toLowerCase();
    const shown = models.filter((m) => !q || m.name.toLowerCase().includes(q) || m.ownerName.toLowerCase().includes(q));
    const okThumb = (t) => typeof t === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(t);
    $("toolbox").replaceChildren(toolSearch, ...(shown.length ? shown.map((m) => el("div", { class: "model-card" },
      okThumb(m.thumb) ? el("img", { src: m.thumb, alt: "" }) : el("div", { class: "model-noimg" }, "📦"),
      el("div", { class: "model-name" }, m.name),
      el("div", { class: "muted" }, `by ${m.ownerName} · ${m.parts} parts`, m.scripts ? el("span", { class: "badge script-badge", title: "Has scripts (they come in locked)" }, "📜 scripted") : null),
      el("div", { class: "row" },
        el("button", { class: "small", onclick: () => placeModel(m) }, "Place"),
        m.ownerUid === user.uid || profile.role === "mod"
          ? el("button", {
            class: "danger small",
            onclick: async () => {
              if (!confirm(`Delete "${m.name}" from the toolbox? (Copies already placed in games stay.)`)) return;
              try { await deleteDoc(doc(db, "models", m.id)); models = models.filter((x) => x.id !== m.id); renderToolbox(); }
              catch (err) { alert(err.message); }
            },
          }, "Delete")
          : null))) : [el("p", { class: "muted small" }, models.length ? "No matches." : "Nothing here yet. Select some parts and click \"Save to toolbox\".")]));
  }
  function placeModel(m) {
    const parsed = parseGame(m.data);
    const parts = parsed.parts.map((p) => { delete p.group; return p; });
    if (!parts.length) return;
    const b = boundsOf(parts);
    for (const p of parts) p.pos = p.pos.map((v, i) => r2(v - b.center[i]));
    // The model's scripts come in locked: they keep pointing at the toolbox copy.
    const ids = new Set(parsed.parts.map((p) => p.id));
    const scripts = modelScripts(m).map((s, idx) => (s && ids.has(s.parent) && typeof s.source === "string" ? {
      id: newId(), name: cleanName(s.name) || "Script", parent: s.parent, source: s.source.slice(0, 20000),
      locked: true, model: m.id, idx, modelName: m.name, author: m.ownerName,
    } : null)).filter(Boolean);
    startPlacing({ key: `model:${m.id}`, label: m.name, parts, size: b.size, groupName: m.name.slice(0, 40), welds: parsed.welds, scripts });
  }
  async function saveModel() {
    if (profile.banned) return;
    const parts = selectedParts();
    if (!parts.length) return;
    const g = selectedGroup();
    const name = prompt("Name for this model (everyone will be able to use it):", g ? game.groups[g].name : "My build");
    if (name == null || !name.trim()) return;
    const b = boundsOf(parts);
    const rel = parts.map((p) => {
      const q = structuredClone(p);
      q.pos = p.pos.map((v, i) => r2(v - b.center[i]));
      delete q.group;
      q.locked = false;
      return q;
    });
    const ids = new Set(parts.map((p) => p.id));
    const data = JSON.stringify({ version: 2, parts: rel, welds: game.welds.filter(([a, b]) => ids.has(a) && ids.has(b)) });
    const sharedScripts = canScript ? game.scripts.filter((x) => ids.has(x.parent)).map(({ id, name, parent, source }) => ({ id, name, parent, source })) : [];
    if (!canScript && game.scripts.some((x) => ids.has(x.parent))) setStatus("Saved without its scripts (only Scripters can share scripts)");
    if (data.length > 390000) { alert("That's too big for the toolbox. Try a smaller selection."); return; }
    const modelThumb = captureView(320, 180, 55000, { only: new Set(parts.map((p) => p.id)), frame: b });
    try {
      await addDoc(collection(db, "models"), {
        ownerUid: user.uid, ownerName: profile.username, name: name.trim().slice(0, 40),
        data, thumb: modelThumb, parts: parts.length, createdAt: serverTimestamp(),
        ...(sharedScripts.length ? { scripts: JSON.stringify(sharedScripts) } : {}),
      });
      setStatus("Saved to the toolbox ✓");
      models = null;
      if (currentTab === "models") renderToolbox();
    } catch (err) { alert("Couldn't save the model: " + err.message); }
  }
  let currentTab = "parts";
  function showTab(which) {
    currentTab = which;
    document.querySelectorAll(".ip-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === which));
    document.querySelectorAll("[data-pane]").forEach((d) => { d.hidden = d.dataset.pane !== which; });
    if (which === "models") renderToolbox();
  }
  // Insert tiles with a little 3D picture each.
  function buildTiles() {
    for (const [tab, keys] of Object.entries(TABS)) {
      const pane = document.querySelector(`[data-pane="${tab}"]`);
      pane.replaceChildren(...keys.map((key) => {
        const pre = PRESETS[key];
        const desc = pre.kind === "tool" ? TOOL_DESC[pre.tool] || "Players pick it up by touching it" : PRESET_DESC[key];
        return el("button", {
          class: "tile", "data-add": key, title: desc,
          onclick: () => (placing?.key === key ? stopPlacing() : startPlacing(presetSpec(key))),
        }, el("img", { src: partThumb(pre.kind === "tool" ? { kind: "tool", tool: pre.tool } : pre), alt: "" }),
        el("b", {}, pre.label), el("small", {}, desc));
      }));
    }
  }
  function showThumb() {
    $("thumbPreview").hidden = !thumb;
    $("noThumb").hidden = !!thumb;
    if (thumb) $("thumbPreview").src = thumb;
  }

  // ── Save / delete ──
  async function save() {
    if (profile.banned) return false;
    const title = $("title").value.trim().slice(0, 60);
    const description = $("desc").value.trim().slice(0, 500);
    if (!title) { alert("Give your game a title first."); return false; }
    const { scripts: scriptList, ...world } = game;
    const data = JSON.stringify(world);
    if (data.length > 900000) { alert("This game is too big to save. Remove some parts."); return false; }
    const scripts = scriptJson(scriptList || []);
    const toolScripts = JSON.stringify((scriptList || []).filter((x) => x.locked).map(toolRefOf));
    if (scripts.length > 290000) { alert("The scripts are too big to save. Make them shorter or use fewer."); return false; }
    if (!thumb && !player) captureThumb();
    setStatus("Saving…");
    try {
      if (gameId) {
        // Only Scripters may change scripts: leave the field alone if we can't (or nothing changed).
        const scriptChange = canScript && scripts !== savedScripts ? { scripts } : {};
        const rewardJson = JSON.stringify(rewards);
        const rewardChange = profile.role === "mod" && rewardJson !== savedRewards ? { rewards } : {};
        const toolChange = toolScripts !== savedTools ? { toolScripts } : {};
        await updateDoc(doc(db, "games", gameId), { title, description, data, ...scriptChange, ...toolChange, ...rewardChange, ...(thumb ? { thumb } : {}), updatedAt: serverTimestamp() });
        if (scriptChange.scripts) savedScripts = scripts;
        if (toolChange.toolScripts) savedTools = toolScripts;
        if (rewardChange.rewards) savedRewards = rewardJson;
      } else {
        const ref = await addDoc(collection(db, "games"), {
          ownerUid: user.uid, ownerName: profile.username, title, description, data, ...(thumb ? { thumb } : {}),
          ...(canScript && scripts !== "[]" ? { scripts } : {}),
          ...(toolScripts !== "[]" ? { toolScripts } : {}),
          ...(profile.role === "mod" && Object.keys(rewards).length ? { rewards } : {}),
          removed: false, plays: 0, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
        });
        gameId = ref.id;
        savedScripts = canScript ? scripts : "[]";
        savedTools = toolScripts;
        savedRewards = profile.role === "mod" ? JSON.stringify(rewards) : "{}";
        history.replaceState(null, "", `create.html?id=${gameId}`);
        $("deleteBtn").hidden = false;
      }
      dirty = false;
      clearDraft(gameId);
      clearDraft(null);
      setStatus("Saved ✓");
      return true;
    } catch (err) {
      console.error(err);
      setStatus("Save failed: " + err.message);
      return false;
    }
  }

  // ── Wire up the UI ──
  const opt = (value, label, icon, desc) => el("option", { value, "data-icon": icon || "", "data-desc": desc || "" }, label);
  // Swap a dropdown's choices. (Not replaceChildren: that would throw away its button too.)
  function fillMenu(id, ...choices) { $(id).querySelectorAll("option").forEach((o) => o.remove()); $(id).append(...choices); }
  const mixed = () => el("option", { value: "", disabled: true }, "Mixed");
  $("kind").append(mixed(), ...Object.entries(KINDS).map(([k, label]) => opt(k, label, KIND_INFO[k]?.[1], KIND_INFO[k]?.[0])));
  $("shape").append(mixed(), ...Object.entries(SHAPES).map(([k, label]) => opt(k, label,
    partThumb({ shape: k, size: k === "wedge" ? [4, 4, 6] : [4, 4, 4], color: "#8fa3bf" }, 72), SHAPE_DESC[k])));
  $("material").append(mixed(), ...Object.entries(MATERIALS).map(([k, label]) => opt(k, label,
    partThumb({ size: [4, 3, 4], color: MATERIAL_COLOR[k] || "#a3a2a5", material: k }, 72), MATERIAL_DESC[k])));
  $("snap").append(...SNAP_OPTS.map(([v, label, desc]) => opt(v, label, "", desc)));
  $("snap").value = "1";
  $("angleSnap").append(...ANGLE_OPTS.map(([v, label, desc]) => opt(v, label, "", desc)));
  $("angleSnap").value = "15";
  $("quickColors").append(...QUICK_COLORS.map((c) => el("button", {
    style: `background:${c}`, title: c,
    onclick: () => { pushUndo(); $("color").value = c; applyToSelected((p) => { p.color = c; }); },
  })));
  buildTiles();
  document.querySelectorAll(".ip-tabs button").forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
  $("groupBtn").onclick = groupSelection;
  $("weldBtn").onclick = weldSelected;
  $("unweldBtn").onclick = unweldSelected;
  $("weldToolBtn").onclick = () => setMode(mode === "weld" ? "translate" : "weld");
  $("anchorBox").addEventListener("change", () => { applyToSelected((p) => { p.anchored = $("anchorBox").checked; }); updateCount(); });
  $("collideBox").addEventListener("change", () => applyToSelected((p) => { p.collide = $("collideBox").checked; }));
  $("transparency").addEventListener("input", () => {
    const t = Math.round(Number($("transparency").value)) / 100;
    $("transparencyVal").textContent = `${Math.round(t * 100)}%`;
    for (const p of selectedParts()) { p.transparency = t; applyPart(meshes.get(p.id), p); }
    markDirty();
  });
  $("transparency").addEventListener("change", () => scheduleList());
  $("outlinesBox").checked = game.outlines !== false;
  $("outlinesBox").onchange = () => { game.outlines = $("outlinesBox").checked; markDirty(); };
  $("ungroupBtn").onclick = ungroupSelection;
  $("renameBtn").onclick = () => { const g = selectedGroup(); if (g) renameGroup(g); };
  $("saveModelBtn").onclick = saveModel;
  $("undoBtn").onclick = undo;
  $("redoBtn").onclick = redo;
  if (profile.banned) $("saveModelBtn").hidden = true;
  $("playBtn").onclick = () => (player ? stopPlay() : startPlay());
  $("thumbBtn").onclick = () => { captureThumb(); markDirty(); setStatus("Thumbnail updated: save to keep it"); };
  showThumb();
  $("stopBtn").onclick = stopPlay;
  $("dupBtn").onclick = duplicate;
  $("delPartBtn").onclick = deleteSelected;
  $("moveBtn").onclick = () => setMode("translate");
  $("scaleBtn").onclick = () => setMode("scale");
  $("rotBtn").onclick = () => rotateSelection("y");
  $("tiltBtn").onclick = () => rotateSelection("x");
  $("snap").onchange = attachGizmo;
  $("angleSnap").onchange = attachGizmo;
  $("localAxes").onchange = attachGizmo;
  $("rotateToolBtn").onclick = () => setMode("rotate");
  $("gridToggle").onchange = () => { grid.visible = $("gridToggle").checked; };
  $("sky").value = game.sky;
  $("sky").oninput = () => { game.sky = $("sky").value; scene.background.set(game.sky); markDirty(); };
  $("selPanel").addEventListener("focusin", pushUndo);
  $("xyzFields").addEventListener("change", applyXYZ);
  $("color").addEventListener("input", () => applyToSelected((p) => { p.color = $("color").value; }));
  $("kind").addEventListener("change", () => applyToSelected((p) => {
    p.kind = $("kind").value;
    if (p.kind === "npc") Object.assign(p, cleanPart({ ...p, npc: p.npc || {} })); else if (p.npc) { delete p.npc; delete p.team; }
    if (p.kind === "tool") Object.assign(p, cleanPart({ ...p, tool: p.tool || "sword" })); // fixed size, no motion
    else delete p.tool;
  }));
  // ── NPC settings ──
  const LIMBS = { leftArm: "L arm", rightArm: "R arm", leftLeg: "L leg", rightLeg: "R leg", head: "Head", torso: "Torso" };
  $("npcColors").append(...["head", "torso", "leftArm", "rightArm", "leftLeg", "rightLeg"].map((k) => el("label", {}, el("input", { type: "color", "data-limb": k, oninput: (e) => editNpc((n) => { n.colors[k] = e.target.value; }) }), LIMBS[k])));
  // Hats and faces: every design, plus everything in the shop. Free for NPCs.
  const wearLists = { hat: [], face: [] };
  fillWear = () => {
    for (const type of ["hat", "face"]) {
      const models = type === "hat" ? HAT_MODELS : FACE_MODELS;
      const list = [{ key: "", label: type === "hat" ? "No hat" : "Normal face", wear: null },
        ...[...shop.values()].filter((i) => i.type === type && Object.hasOwn(models, i.model)).map((i) => ({ key: `shop:${i.id}`, label: i.name, desc: "From the shop", wear: { model: i.model, colors: i.colors } })),
        ...Object.entries(models).map(([m, d]) => ({ key: m, label: d.label, desc: "Pick your own colors", wear: { model: m, colors: null } }))];
      for (const x of list) if (x.wear) x.wear = cleanNpc({ [type]: { model: x.wear.model, colors: x.wear.colors || undefined } })[type];
      wearLists[type] = list;
      fillMenu(type === "hat" ? "npcHat" : "npcFace", ...list.map((x) => opt(x.key, x.label, x.wear ? itemThumb({ type, ...x.wear }) : "", x.desc || "")));
    }
  };
  fillWear();
  for (const type of ["hat", "face"]) {
    $(type === "hat" ? "npcHat" : "npcFace").addEventListener("change", (e) => { const v = $(type === "hat" ? "npcHat" : "npcFace").value; editNpc((n) => { n[type] = structuredClone(wearLists[type].find((x) => x.key === v)?.wear ?? null); }); });
    for (const i of [0, 1]) $(`${type}Color${i}`).addEventListener("input", (e) => editNpc((n) => { if (n[type]) n[type].colors[i] = e.target.value; }));
  }
  function editNpc(fn) { applyToSelected((p) => { if (p.kind !== "npc") return; fn(p.npc); p.npc = cleanNpc(p.npc); p.color = p.npc.colors.torso; }); }
  for (const [id, k] of [["npcHealth", "health"], ["npcSpeed", "speed"], ["npcJump", "jump"], ["npcRespawn", "respawn"]]) $(id).addEventListener("change", () => editNpc((n) => { const v = parseFloat($(id).value); if (Number.isFinite(v)) n[k] = Math.max(0, v); }));
  $("npcTag").addEventListener("change", () => editNpc((n) => { n.tag = $("npcTag").checked; }));
  $("npcBack").addEventListener("change", () => editNpc((n) => { n.respawn = $("npcBack").checked ? 5 : -1; }));
  fillMenu("npcTool", opt("", "Nothing", "", "Bare hands"), ...Object.entries(TOOLS).map(([k, t]) => opt(k, t.label, partThumb({ kind: "tool", tool: k }, 72), "")));
  $("npcTool").addEventListener("change", () => { const v = $("npcTool").value; editNpc((n) => { n.tool = v; }); });
  $("npcAim").addEventListener("input", () => { $("npcAimVal").textContent = `${$("npcAim").value}%`; });
  $("npcAim").addEventListener("change", () => editNpc((n) => { n.aim = $("npcAim").value / 100; }));
  $("npcDrop").addEventListener("change", () => editNpc((n) => { n.drop = $("npcDrop").checked; }));
  $("npcMe").onclick = () => { pushUndo(); const mine = cosmeticsFor(profile, shop); editNpc((n) => { n.colors = cleanAvatar(profile.avatar); n.hat = mine.hat; n.face = mine.face; }); };
  $("npcTeam").addEventListener("change", () => applyToSelected((p) => { const v = $("npcTeam").value; if (p.kind === "npc" && v) p.team = v; else delete p.team; }));
  function renderNpc(parts) {
    const all = parts.every((p) => p.kind === "npc"), some = parts.some((p) => p.kind === "npc");
    $("npcSec").hidden = !all;
    for (const id of ["lookSec", "motionSec"]) $(id).hidden = all;
    for (const id of ["anchorBox", "collideBox"]) $(id).closest("label").hidden = some;
    if (!all) return;
    const p = parts[0], n = p.npc;
    document.querySelectorAll("#npcColors input").forEach((i) => { i.value = n.colors[i.dataset.limb]; });
    for (const type of ["hat", "face"]) {
      const w = n[type], same = (a) => JSON.stringify(a) === JSON.stringify(w);
      $(type === "hat" ? "npcHat" : "npcFace").value = !w ? "" : (wearLists[type].find((x) => x.wear && same(x.wear)) || { key: w.model }).key;
      $(`${type}Colors`).hidden = !w;
      for (const i of [0, 1]) { $(`${type}Color${i}`).hidden = !w?.colors[i]; if (w?.colors[i]) $(`${type}Color${i}`).value = w.colors[i]; }
    }
    $("npcHealth").value = n.health; $("npcSpeed").value = n.speed; $("npcJump").value = n.jump;
    $("npcTag").checked = n.tag;
    $("npcTool").value = n.tool;
    $("npcAim").value = Math.round(n.aim * 100); $("npcAimVal").textContent = `${Math.round(n.aim * 100)}%`;
    $("npcDrop").checked = n.drop; $("npcDropRow").hidden = !n.tool; $("npcAimRow").hidden = !["rifle", "smg", "rocket"].includes(n.tool);
    $("npcBack").checked = n.respawn >= 0;
    $("npcRespawnRow").hidden = n.respawn < 0;
    $("npcRespawn").value = Math.max(0, n.respawn);
    $("npcTeamRow").hidden = !game.teams?.length;
    fillMenu("npcTeam", opt("", "No team", "", ""), ...(game.teams || []).map((t) => opt(t.id, t.name, t.color, "")));
    $("npcTeam").value = p.team || "";
  }
  $("toolType").append(mixed(), ...Object.entries(TOOLS).map(([k, t]) => opt(k, t.label, partThumb({ kind: "tool", tool: k }, 72), TOOL_DESC[k] || "")));
  $("toolType").addEventListener("change", () => applyToSelected((p) => { if (p.kind === "tool") p.tool = $("toolType").value; }));
  $("lockBox").addEventListener("change", () => applyToSelected((p) => { p.locked = $("lockBox").checked; }));
  $("shape").addEventListener("change", () => applyToSelected((p) => { p.shape = $("shape").value; }));
  $("material").addEventListener("change", () => applyToSelected((p) => { p.material = $("material").value; }));
  $("moveBox").addEventListener("change", () => {
    if ($("moveBox").checked) {
      if (!readMove()) { $("movex").value = 0; $("movey").value = 0; $("movez").value = 16; $("moveTime").value = 3; }
      const move = readMove();
      applyToSelected((p) => { p.move = { by: [...move.by], time: move.time }; });
    } else applyToSelected((p) => { delete p.move; });
  });
  $("moveFields").addEventListener("change", () => {
    const move = readMove();
    applyToSelected((p) => { if (move) p.move = { by: [...move.by], time: move.time }; else delete p.move; });
  });
  $("spin").addEventListener("change", () => {
    const spin = Math.min(720, Math.max(-720, parseFloat($("spin").value) || 0));
    applyToSelected((p) => { if (spin) p.spin = spin; else delete p.spin; });
  });
  const showTitle = () => { $("gameTitleLabel").textContent = $("title").value.trim() || "Untitled game"; };
  $("title").oninput = () => { showTitle(); markDirty(); };
  $("desc").oninput = markDirty;
  showTitle();
  $("settingsBtn").onclick = () => { renderRewards(); renderTeams(); $("settingsDlg").showModal(); };
  // ── Teams ──
  const TEAM_COLORS = [["Red", "#e5322d"], ["Blue", "#1f6fe5"], ["Green", "#2fa84f"], ["Yellow", "#ffd60a"], ["Purple", "#8e44c9"], ["Orange", "#ff8c1a"], ["Pink", "#ff8ac4"], ["Teal", "#1aa6a6"]];
  function setTeams(list) {
    if (list.length) { game.teams = list; if (game.teamJoin !== "none" && !list.some((t) => t.id === game.teamJoin)) game.teamJoin = "smallest"; }
    else { delete game.teams; delete game.teamJoin; }
    for (const p of game.parts) if (p.team && !list.some((t) => t.id === p.team)) delete p.team;
    markDirty();
    renderTeams();
    renderPanel();
  }
  function renderTeams() {
    const teams = game.teams || [];
    $("teamRows").replaceChildren(...teams.map((t) => el("div", { class: "reward-row" },
      el("input", { value: t.name, maxlength: 40, title: "Team name", onchange: (e) => { pushUndo(); t.name = cleanName(e.target.value) || t.name; markDirty(); renderTeams(); renderPanel(); } }),
      el("input", { type: "color", value: t.color, title: "Team color", onchange: (e) => { pushUndo(); t.color = e.target.value; markDirty(); } }),
      el("button", { type: "button", class: "chip-btn", title: "Remove", onclick: () => { pushUndo(); setTeams(teams.filter((x) => x !== t)); } }, "✕"))));
    $("addTeam").hidden = teams.length >= 20;
    $("teamOpts").hidden = !teams.length;
    $("teamJoin").replaceChildren(opt("smallest", "The smallest team", "", "Keeps teams even"), ...teams.map((t) => opt(t.id, t.name, t.color, "Always this team")), opt("none", "No team", "", "Scripts decide"));
    $("teamJoin").value = game.teamJoin || "smallest";
    $("teamDamage").checked = game.teamDamage !== false;
    $("playerListBox").checked = game.playerList !== false;
  }
  $("addTeam").onclick = () => {
    pushUndo();
    const teams = game.teams || [];
    const [name, color] = TEAM_COLORS.find(([n]) => !teams.some((t) => t.name === n)) || [`Team ${teams.length + 1}`, "#8a8f98"];
    setTeams([...teams, { id: newId(), name, color }]);
  };
  $("teamJoin").addEventListener("change", () => { pushUndo(); game.teamJoin = $("teamJoin").value; markDirty(); });
  $("teamDamage").onchange = () => { if ($("teamDamage").checked) delete game.teamDamage; else game.teamDamage = false; markDirty(); };
  $("playerListBox").onchange = () => { if ($("playerListBox").checked) delete game.playerList; else game.playerList = false; markDirty(); };
  $("spawnTeam").addEventListener("change", () => applyToSelected((p) => { const v = $("spawnTeam").value; if (p.kind === "spawn" && v) p.team = v; else delete p.team; }));
  // ── Brickbux rewards (mods) ──
  $("rewardsBox").hidden = profile.role !== "mod";
  function renderRewards() {
    $("rewardRows").replaceChildren(...Object.entries(rewards).map(([name, amount]) => el("div", { class: "reward-row" },
      el("input", {
        value: name, maxlength: 20, placeholder: "name", title: "Letters, numbers and _ only",
        onchange: (e) => {
          const n = e.target.value.replace(/[^A-Za-z0-9_]/g, "").slice(0, 20);
          if (!n || (n !== name && n in rewards)) { e.target.value = name; return; }
          const next = {};
          for (const [k, v] of Object.entries(rewards)) next[k === name ? n : k] = v;
          rewards = next;
          markDirty();
          renderRewards();
        },
      }),
      el("input", {
        type: "number", min: 1, max: 100000, step: 1, value: amount, title: "Brickbux",
        onchange: (e) => { rewards[name] = Math.max(1, Math.min(100000, Math.round(Number(e.target.value) || 1))); e.target.value = rewards[name]; markDirty(); },
      }),
      el("span", { class: "muted small" }, "Brickbux"),
      el("button", { type: "button", class: "chip-btn", title: "Remove", onclick: () => { delete rewards[name]; markDirty(); renderRewards(); } }, "✕"))));
    if (!Object.keys(rewards).length) $("rewardRows").append(el("p", { class: "muted small" }, "No rewards yet."));
  }
  $("addReward").onclick = () => {
    if (Object.keys(rewards).length >= 20) return;
    let n = 1;
    while (`reward${n}` in rewards) n++;
    rewards[`reward${n}`] = 10;
    markDirty();
    renderRewards();
  };
  $("helpBtn").onclick = () => $("helpDlg").showModal();
  $("saveBtn").onclick = save;
  $("testBtn").onclick = async () => {
    const tab = window.open("", "_blank"); // open now so popup blockers allow it
    if (await save()) tab.location = `play.html?id=${gameId}`;
    else tab?.close();
  };
  $("deleteBtn").onclick = async () => {
    if (!gameId || !confirm("Delete this game forever? This can't be undone.")) return;
    try {
      await deleteDoc(doc(db, "games", gameId));
      dirty = false;
      location.href = "games.html";
    } catch (err) { alert("Delete failed: " + err.message); }
  };

  addEventListener("keydown", (e) => {
    if (player) {
      if (e.key === "Escape" || (e.key.toLowerCase() === "p" && !e.target.closest?.("textarea, select, input:not([type=checkbox]):not([type=color]):not([type=button])"))) stopPlay();
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (scriptUI.active && mod && e.key.toLowerCase() === "s") { e.preventDefault(); save(); return; } // save works while coding too
    if (e.target.closest?.("textarea, select, input:not([type=checkbox]):not([type=color]):not([type=button]), .cm-editor, .code-pane")) return;
    if (document.querySelector("dialog[open]")) return;
    if (scriptUI.active) return; // looking at a script: the 3D shortcuts are off
    const k = e.key.toLowerCase();
    if (mod) {
      if (k === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (k === "y") { e.preventDefault(); redo(); }
      else if (k === "d") { e.preventDefault(); duplicate(); }
      else if (k === "s") { e.preventDefault(); save(); }
      else if (k === "c") { if (copy()) e.preventDefault(); }
      else if (k === "x") { if (copy()) { e.preventDefault(); deleteSelected(); } }
      else if (k === "v") { e.preventDefault(); paste(); }
      else if (k === "a") { e.preventDefault(); setSelection(game.parts.filter((p) => !p.locked).map((p) => p.id)); }
      else if (k === "g") { e.preventDefault(); e.shiftKey ? ungroupSelection() : groupSelection(); }
      return;
    }
    if (k === "delete" || k === "backspace") { e.preventDefault(); deleteSelected(); }
    else if (k === "1") setMode("translate");
    else if (k === "2") setMode("scale");
    else if (k === "3") setMode(mode === "weld" ? "translate" : "weld");
    else if (k === "4") setMode("rotate");
    else if (k === "l") { $("localAxes").checked = !$("localAxes").checked; attachGizmo(); }
    else if (k === "r") rotateSelection("y");
    else if (k === "t") rotateSelection("x");
    else if (k === "f") focusSelection();
    else if (k === "p") startPlay();
    else if (e.key === "?") $("helpDlg").showModal();
    else if (k === "escape") {
      if (placing) stopPlacing();
      else if (mode === "weld") { if (weldFrom) { weldFrom = null; setSelection([]); } else setMode("translate"); }
      else setSelection([]);
    }
  });

  // ── Fly camera: WASD / arrows move, Q/E down/up, Shift faster ──
  const flyKeys = new Set();
  const FLY_CODES = { KeyW: 1, KeyA: 1, KeyS: 1, KeyD: 1, KeyQ: 1, KeyE: 1, ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1 };
  addEventListener("keydown", (e) => {
    if (player || e.ctrlKey || e.metaKey || e.altKey || !FLY_CODES[e.code] || scriptUI.active) return;
    if (e.target.closest?.("textarea, select, input:not([type=checkbox]):not([type=color]):not([type=button]), .cm-editor")) return;
    if (document.querySelector("dialog[open]")) return;
    if (e.code.startsWith("Arrow")) {
      if (e.target.closest?.("bh-select, input[type=range]")) return; // arrows choose in a focused dropdown/slider
      e.preventDefault(); // don't scroll the panels
    }
    flyKeys.add(e.code);
  }, true);
  addEventListener("keyup", (e) => flyKeys.delete(e.code));
  addEventListener("blur", () => flyKeys.clear());
  const flyVel = new THREE.Vector3();
  function fly(dt) {
    const want = new THREE.Vector3();
    if (!player && flyKeys.size) {
      const fwd = new THREE.Vector3();
      camera.getWorldDirection(fwd);
      const flat = new THREE.Vector3(fwd.x, 0, fwd.z);
      if (flat.lengthSq() < 1e-6) flat.set(0, 0, -1).applyQuaternion(camera.quaternion).setY(0);
      flat.normalize();
      const right = new THREE.Vector3().crossVectors(flat, new THREE.Vector3(0, 1, 0)).normalize();
      const has = (...c) => c.some((x) => flyKeys.has(x));
      if (has("KeyW", "ArrowUp")) want.add(fwd);
      if (has("KeyS", "ArrowDown")) want.sub(fwd);
      if (has("KeyD", "ArrowRight")) want.add(right);
      if (has("KeyA", "ArrowLeft")) want.sub(right);
      if (has("KeyE")) want.y += 1;
      if (has("KeyQ")) want.y -= 1;
      if (want.lengthSq()) want.normalize();
      // Faster when far from what you're looking at, and with Shift.
      const dist = camera.position.distanceTo(orbit.target);
      want.multiplyScalar(Math.min(160, Math.max(20, dist * 1.1)) * (flyShift ? 3 : 1));
    }
    flyVel.lerp(want, 1 - Math.exp(-dt * 12)); // smooth start and stop
    if (flyVel.lengthSq() < 0.01) { flyVel.set(0, 0, 0); return; }
    const step = flyVel.clone().multiplyScalar(dt);
    camera.position.add(step);
    orbit.target.add(step);
    orbit.update();
  }
  let flyShift = false;
  addEventListener("keydown", (e) => { if (e.key === "Shift") flyShift = true; });
  addEventListener("keyup", (e) => { if (e.key === "Shift") flyShift = false; });

  setInterval(() => { if (dirty && !player) saveDraft(); }, 10000);
  addEventListener("pagehide", () => { if (dirty) saveDraft(); });

  addEventListener("beforeunload", (e) => {
    if (dirty) { e.preventDefault(); e.returnValue = ""; }
  });

  rebuild();
  loadPhysics().catch(() => {}); // download the physics engine in the background for play-test
  setStatus(gameId ? "Loaded" : "New game (not saved yet)");
  if (recovered) { markDirty(); setStatus("Recovered your unsaved changes (not saved yet)"); }
  else if (imported) { markDirty(); setStatus("Imported (not saved yet)"); }
  else if (importing) setStatus("Nothing to import. Use Mod page → Import");
  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    fly(dt);
    updateHandles();
    updateWeldMarkers();
    for (const m of outlineMats) m.resolution.set(canvas.clientWidth, canvas.clientHeight);
    if (selBox.visible) fitBox(selBox, selectedParts()); // follows the parts while dragging
    if (player) {
      try {
        player.update(dt);
        tools?.update(dt);
        runtime?.update(dt);
      } catch (err) {
        // Something broke inside the game: stop the test, keep the build.
        console.error(err);
        scriptUI.addOutput({ kind: "error", text: `The play test crashed and was stopped (${err?.message || err}). Your build is fine.` });
        stopPlay();
        flash("Play test crashed — stopped it. Your build is safe.", 3000);
      }
    }
    if (player) {
      if (!player.won) $("playTimer").textContent = `${player.elapsed().toFixed(1)}s`;
    }
    renderer.render(scene, camera);
  });
  window.__editor = { // handy for debugging in the console
    gizmo: tc,
    get game() { return game; }, get sel() { return sel; }, get player() { return player; },
    get handles() { return handles; }, get tools() { return tools; }, get physics() { return physics; }, camera, groupSelection, ungroupSelection, saveModel, placeModel,
    get selectedGroup() { return selectedGroup(); },
    setSelection, startPlacing, startPlay, stopPlay, rotateSelection, copy, paste, insertParts, undo, redo, orbit,
    scriptUI, get runtime() { return runtime; }, save,
  };
}

main();
