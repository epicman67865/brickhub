// The game maker. Place, select, move, resize, turn and color parts; play-test in place; save to Firestore.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import {
  initPage, db, $, el, doc, getDoc, addDoc, updateDoc, deleteDoc, collection, serverTimestamp,
} from "./common.js";
import {
  parseGame, defaultGame, makePartMesh, applyPart, needsNewMesh, setupScene, newId, cleanPart,
  KINDS, SHAPES, MATERIALS, MAX_PARTS, partBounds, worldSize,
} from "./world.js";
import { createPlayer } from "./player-controller.js";
import { loadShop, cosmeticsFor } from "./cosmetics.js";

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
  checkpoint: { label: "Checkpoint", size: [6, 1, 6], color: "#4f8cff", kind: "checkpoint", material: "neon" },
  win: { label: "Win pad", size: [6, 1, 6], color: "#ffd60a", kind: "win", material: "neon" },
  spawn: { label: "Spawn", size: [6, 1, 6], color: "#d9d9d9", kind: "spawn" },
};
const KIND_LABEL = { ...KINDS, normal: "Block" };
const partLabel = (p) => {
  const name = p.shape === "wedge" ? (p.kind === "normal" ? "Wedge" : `Wedge · ${KINDS[p.kind]}`) : KIND_LABEL[p.kind];
  return `${name} ${p.size.join("×")}${p.move ? " ↔" : ""}${p.spin ? " ⟳" : ""}`;
};

async function main() {
  const { user, profile } = await initPage();
  let gameId = new URLSearchParams(location.search).get("id");
  let game, thumb = null, shop = new Map();
  loadShop().then((s) => { shop = s; });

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
    $("title").value = d.title;
    $("desc").value = d.description || "";
    game = parseGame(d.data);
    if (typeof d.thumb === "string" && d.thumb.startsWith("data:image/jpeg;base64,")) thumb = d.thumb;
  } else {
    game = defaultGame();
    $("deleteBtn").hidden = true;
  }
  if (profile.banned) $("saveBtn").disabled = $("testBtn").disabled = true;

  // ── Scene ──
  const canvas = $("view");
  const viewport = $("viewport");
  canvas.style.touchAction = "none";
  const { renderer, scene, camera, sun } = setupScene(canvas, game.sky, { shadowSize: 160 });
  camera.position.set(28, 22, 28);
  const orbit = new OrbitControls(camera, canvas);
  orbit.target.set(0, 0, 0);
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
  let placing = null;             // preset name while in place mode
  let ghost = null;               // see-through preview while placing
  let player = null;              // player controller while play-testing
  let dirty = false;
  const partById = (id) => game.parts.find((p) => p.id === id);
  const selectedParts = () => game.parts.filter((p) => sel.has(p.id));
  const snapValue = () => parseFloat($("snap").value) || 0;
  const snapTo = (v) => { const s = snapValue(); return s ? r2(Math.round(v / s) * s) : r2(v); };

  const setStatus = (t) => { $("status").textContent = t; };
  function markDirty() { dirty = true; setStatus("Unsaved changes"); }
  function updateCount() { $("count").textContent = `${game.parts.length} / ${MAX_PARTS} parts`; }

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
    const m = makePartMesh(p);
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
    setSelection([...sel]);
    updateCount();
  }

  // ── Selection ──
  function setSelection(ids) {
    sel = new Set(ids.filter((id) => meshes.has(id)));
    attachGizmo();
    renderPanel();
    scheduleList();
  }
  function toggleSelected(id) {
    const next = new Set(sel);
    next.has(id) ? next.delete(id) : next.add(id);
    setSelection([...next]);
  }

  function attachGizmo() {
    if (player || placing || sel.size === 0) { tc.detach(); return; }
    if (sel.size === 1 && mode === "scale") { tc.detach(); return; } // resize handles take over
    if (sel.size === 1) {
      tc.attach(meshes.get([...sel][0]));
      tc.setMode("translate");
      tc.setTranslationSnap(snapValue() || null);
    } else {
      // Several parts: put a handle in the middle and move them all by the same amount.
      pivot.position.set(...boundsOf(selectedParts()).center);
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
    dragStart = { pivot: pivot.position.clone(), pos: new Map(selectedParts().map((p) => [p.id, [...p.pos]])) };
  });
  tc.addEventListener("mouseUp", () => { dragStart = null; scheduleList(); });
  tc.addEventListener("objectChange", () => {
    if (sel.size === 1) {
      const p = selectedParts()[0], m = meshes.get(p.id);
      p.pos = [r2(m.position.x), r2(m.position.y), r2(m.position.z)];
      p.size = [m.scale.x, m.scale.y, m.scale.z].map((s) => Math.min(2048, Math.max(0.2, r2(Math.abs(s)))));
      m.scale.set(...p.size);
    } else if (dragStart) {
      const s = snapValue();
      const delta = pivot.position.clone().sub(dragStart.pivot).toArray().map((d) => (s ? Math.round(d / s) * s : d));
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
    $("selInfo").textContent = single ? partLabel(first) : `${parts.length} parts selected`;
    if (single) {
      ["x", "y", "z"].forEach((a, i) => {
        $("pos" + a).value = first.pos[i];
        $("size" + a).value = first.size[i];
      });
    }
    $("color").value = first.color;
    $("kind").value = parts.every((p) => p.kind === first.kind) ? first.kind : "";
    $("lockBox").checked = parts.every((p) => p.locked);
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
    p.size = ["x", "y", "z"].map((a, i) => Math.min(2048, Math.max(0.2, r2(read("size" + a, p.size[i])))));
    applyPart(meshes.get(p.id), p);
    markDirty();
    renderPanel();
    scheduleList();
  }
  function applyToSelected(fn) {
    for (const p of selectedParts()) { fn(p); refreshMesh(p); }
    attachGizmo();
    markDirty();
    renderPanel();
    scheduleList();
  }
  function readMove() {
    const by = ["x", "y", "z"].map((a) => r2(parseFloat($("move" + a).value) || 0));
    const time = Math.min(60, Math.max(0.2, parseFloat($("moveTime").value) || 2));
    return by.some((v) => v) ? { by, time } : null;
  }

  // ── Undo ──
  const undoStack = [];
  function pushUndo() {
    const s = JSON.stringify(game);
    if (undoStack[undoStack.length - 1] !== s) undoStack.push(s);
    if (undoStack.length > 100) undoStack.shift();
  }
  function undo() {
    const s = undoStack.pop();
    if (!s) return;
    game = JSON.parse(s);
    rebuild();
    markDirty();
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
  const cloneParts = (parts, offset) => parts.map((p) => ({
    ...p, id: newId(), pos: p.pos.map((v, i) => r2(v + offset[i])), size: [...p.size],
  }));

  function duplicate() {
    const parts = selectedParts();
    if (!parts.length) return;
    pushUndo();
    insertParts(cloneParts(parts, copyOffset(parts)));
  }

  function deleteSelected() {
    if (!sel.size) return;
    pushUndo();
    game.parts = game.parts.filter((p) => !sel.has(p.id));
    for (const id of sel) removeMesh(id);
    setSelection([]);
    markDirty();
    updateCount();
  }

  function copy() {
    const parts = selectedParts();
    if (!parts.length) return false;
    localStorage.setItem(CLIPBOARD_KEY, JSON.stringify({ from: gameId || "new", parts }));
    setStatus(`Copied ${parts.length} part${parts.length > 1 ? "s" : ""}`);
    return true;
  }
  function paste() {
    let clip;
    try { clip = JSON.parse(localStorage.getItem(CLIPBOARD_KEY)); } catch { clip = null; }
    if (!clip?.parts?.length) return;
    const parts = parseGame({ parts: clip.parts }).parts;
    pushUndo();
    // Same game: paste next to the originals. Another game: paste at the same spot.
    const offset = clip.from === (gameId || "new") ? copyOffset(parts) : [0, 0, 0];
    insertParts(cloneParts(parts, offset));
  }

  // Turn 90° around Y (R) or tip over around X (T). A group also swings around its middle.
  // Boxes just swap their sizes; wedges turn for real (rot), so their slope faces a new way.
  function rotateSelection(axis) {
    let parts = selectedParts();
    if (!parts.length) return;
    if (axis === "x" && parts.some((p) => p.shape === "wedge")) {
      setStatus("Wedges can only be turned, not tilted");
      parts = parts.filter((p) => p.shape !== "wedge");
      if (!parts.length) return;
    }
    pushUndo();
    const c = boundsOf(parts).center;
    for (const p of parts) {
      if (axis === "y") {
        // Same direction three.js uses for +90° around Y: +X goes to -Z.
        const dx = p.pos[0] - c[0], dz = p.pos[2] - c[2];
        p.pos[0] = r2(c[0] + dz);
        p.pos[2] = r2(c[2] - dx);
        if (p.shape === "wedge") p.rot = (p.rot + 1) % 4;
        else [p.size[0], p.size[2]] = [p.size[2], p.size[0]];
        if (p.move) p.move.by = [p.move.by[2], p.move.by[1], -p.move.by[0]];
      } else {
        const dy = p.pos[1] - c[1], dz = p.pos[2] - c[2];
        p.pos[1] = r2(c[1] - dz);
        p.pos[2] = r2(c[2] + dy);
        [p.size[1], p.size[2]] = [p.size[2], p.size[1]];
        if (p.move) p.move.by = [p.move.by[0], -p.move.by[2], p.move.by[1]];
      }
      applyPart(meshes.get(p.id), p);
    }
    attachGizmo();
    markDirty();
    renderPanel();
    scheduleList();
  }

  function setMode(m) {
    mode = m;
    attachGizmo();
    $("moveBtn").className = m === "translate" ? "small" : "secondary small";
    $("scaleBtn").className = m === "scale" ? "small" : "secondary small";
  }

  function focusSelection() {
    const parts = selectedParts();
    if (!parts.length) return;
    orbit.target.set(...boundsOf(parts).center);
    orbit.update();
  }

  // ── Place mode ──
  function startPlacing(name) {
    stopPlacing();
    placing = name;
    const pre = PRESETS[name];
    ghost = makePartMesh(cleanPart({ ...pre, id: "ghost", pos: [0, -1000, 0] }));
    ghost.material.transparent = true;
    ghost.material.opacity = 0.55;
    ghost.material.depthWrite = false;
    ghost.castShadow = false;
    ghost.visible = false;
    scene.add(ghost);
    $("placeHint").textContent = `Placing ${pre.label} — click to place · Esc to stop`;
    $("placeHint").hidden = false;
    document.querySelectorAll("[data-add]").forEach((b) => {
      b.className = b.dataset.add === name ? "small" : "secondary small";
    });
    attachGizmo();
  }
  function stopPlacing() {
    if (!placing) return;
    placing = null;
    scene.remove(ghost);
    ghost.material.dispose();
    ghost = null;
    $("placeHint").hidden = true;
    document.querySelectorAll("[data-add]").forEach((b) => { b.className = "secondary small"; });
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
    const size = worldSize(cleanPart(PRESETS[placing]));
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

  function placeAt(pos) {
    const pre = PRESETS[placing];
    pushUndo();
    const p = cleanPart({ ...pre, id: newId(), pos });
    game.parts.length >= MAX_PARTS ? alert(`Max ${MAX_PARTS} parts per game.`) : insertParts([p]);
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
    if (axis === 1) return new THREE.Vector3(0, 1, 0);
    const t = (p.rot * Math.PI) / 2;
    return axis === 0 ? new THREE.Vector3(Math.cos(t), 0, -Math.sin(t)) : new THREE.Vector3(Math.sin(t), 0, Math.cos(t));
  }
  const tmpV = new THREE.Vector3();
  function updateHandles() {
    const p = sel.size === 1 && mode === "scale" && !player && !placing ? selectedParts()[0] : null;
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
  canvas.addEventListener("pointerleave", () => { if (ghost) ghost.visible = false; });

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
        setSelection([...sel, ...inBox]);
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
    if (e.shiftKey) { if (id) toggleSelected(id); }
    else setSelection(id ? [id] : []);
  });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  // ── Parts list ──
  let listQueued = false;
  function scheduleList() {
    if (listQueued) return;
    listQueued = true;
    requestAnimationFrame(() => { listQueued = false; renderList(); });
  }
  function renderList() {
    if ($("partsPanel").classList.contains("collapsed")) return;
    $("partsList").replaceChildren(...game.parts.map((p) => el("div", {
      class: "part-item" + (sel.has(p.id) ? " sel" : ""),
      onclick: (e) => (e.shiftKey || e.ctrlKey || e.metaKey ? toggleSelected(p.id) : setSelection([p.id])),
      ondblclick: () => { setSelection([p.id]); focusSelection(); },
    },
    el("span", { class: "sw", style: `background:${p.color}` }),
    el("span", { class: "lbl" }, partLabel(p)),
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
    }, p.locked ? "🔒" : "🔓"))));
    $("partsList").querySelector(".sel")?.scrollIntoView({ block: "nearest" });
  }
  $("partsToggle").onclick = () => {
    $("partsPanel").classList.toggle("collapsed");
    $("partsToggle").textContent = $("partsPanel").classList.contains("collapsed") ? "⇤" : "⇥";
    scheduleList();
  };

  // ── Play-test ──
  let savedCam = null;
  let flashTimer;
  function flash(text, ms = 800) {
    $("flash").textContent = text;
    $("flash").classList.add("show");
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => $("flash").classList.remove("show"), ms);
  }
  function startPlay() {
    if (player) return;
    stopPlacing();
    document.activeElement?.blur();
    savedCam = { pos: camera.position.clone(), target: orbit.target.clone() };
    orbit.enabled = false;
    grid.visible = false;
    player = createPlayer({
      scene, camera, canvas, sun, game,
      meshes: [...meshes.values()],
      avatarColors: profile.avatar,
      cosmetics: cosmeticsFor(profile, shop),
      onDie: () => flash("Oof!"),
      onWin: (t) => flash(`You win! ${t.toFixed(2)}s`, 2500),
      onCheckpoint: () => flash("Checkpoint!"),
    });
    updateEndGhosts();
    attachGizmo();
    document.body.classList.add("playing");
    $("playBtn").textContent = "■ Stop (Esc)";
    $("playHud").hidden = false;
  }
  function stopPlay() {
    if (!player) return;
    player.dispose();
    player = null;
    for (const p of game.parts) applyPart(meshes.get(p.id), p); // put moved/spun parts back
    camera.position.copy(savedCam.pos);
    orbit.target.copy(savedCam.target);
    orbit.enabled = true;
    orbit.update();
    sun.position.set(60, 120, 40);
    sun.target.position.set(0, 0, 0);
    grid.visible = $("gridToggle").checked;
    document.body.classList.remove("playing");
    $("playBtn").textContent = "▶ Play test (P)";
    $("playHud").hidden = true;
    attachGizmo();
    updateEndGhosts();
  }

  // ── Thumbnail: a 16:9 snapshot of the current view, without editor helpers ──
  function captureThumb() {
    const helpers = [grid, tc, endGhosts, handles, ghost].filter(Boolean);
    const was = helpers.map((h) => h.visible);
    helpers.forEach((h) => { h.visible = false; });
    renderer.render(scene, camera);
    const src = renderer.domElement;
    const W = 480, H = 270;
    let sw = src.width, sh = Math.round(src.width * 9 / 16);
    if (sh > src.height) { sh = src.height; sw = Math.round(src.height * 16 / 9); }
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    c.getContext("2d").drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, W, H);
    helpers.forEach((h, i) => { h.visible = was[i]; });
    let q = 0.75;
    thumb = c.toDataURL("image/jpeg", q);
    while (thumb.length > 110000 && q > 0.3) { q -= 0.1; thumb = c.toDataURL("image/jpeg", q); }
    showThumb();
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
    const data = JSON.stringify(game);
    if (data.length > 900000) { alert("This game is too big to save. Remove some parts."); return false; }
    if (!thumb && !player) captureThumb();
    setStatus("Saving…");
    try {
      if (gameId) {
        await updateDoc(doc(db, "games", gameId), { title, description, data, ...(thumb ? { thumb } : {}), updatedAt: serverTimestamp() });
      } else {
        const ref = await addDoc(collection(db, "games"), {
          ownerUid: user.uid, ownerName: profile.username, title, description, data, ...(thumb ? { thumb } : {}),
          removed: false, plays: 0, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
        });
        gameId = ref.id;
        history.replaceState(null, "", `create.html?id=${gameId}`);
        $("deleteBtn").hidden = false;
      }
      dirty = false;
      setStatus("Saved ✓");
      return true;
    } catch (err) {
      console.error(err);
      setStatus("Save failed: " + err.message);
      return false;
    }
  }

  // ── Wire up the UI ──
  $("kind").append(el("option", { value: "", disabled: true }, "(mixed)"));
  for (const [k, label] of Object.entries(KINDS)) $("kind").append(el("option", { value: k }, label));
  for (const [id, list] of [["shape", SHAPES], ["material", MATERIALS]]) {
    $(id).append(el("option", { value: "", disabled: true }, "(mixed)"));
    for (const [k, label] of Object.entries(list)) $(id).append(el("option", { value: k }, label));
  }
  document.querySelectorAll("[data-add]").forEach((b) => {
    b.onclick = () => (placing === b.dataset.add ? stopPlacing() : startPlacing(b.dataset.add));
  });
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
  $("gridToggle").onchange = () => { grid.visible = $("gridToggle").checked; };
  $("sky").value = game.sky;
  $("sky").oninput = () => { game.sky = $("sky").value; scene.background.set(game.sky); markDirty(); };
  $("selPanel").addEventListener("focusin", pushUndo);
  $("xyzFields").addEventListener("change", applyXYZ);
  $("color").addEventListener("input", () => applyToSelected((p) => { p.color = $("color").value; }));
  $("kind").addEventListener("change", () => applyToSelected((p) => { p.kind = $("kind").value; }));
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
  $("title").oninput = $("desc").oninput = markDirty;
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
    if (e.target.closest?.("textarea, select, input:not([type=checkbox]):not([type=color]):not([type=button])")) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod) {
      if (k === "z") { e.preventDefault(); undo(); }
      else if (k === "d") { e.preventDefault(); duplicate(); }
      else if (k === "s") { e.preventDefault(); save(); }
      else if (k === "c") { if (copy()) e.preventDefault(); }
      else if (k === "x") { if (copy()) { e.preventDefault(); deleteSelected(); } }
      else if (k === "v") { e.preventDefault(); paste(); }
      else if (k === "a") { e.preventDefault(); setSelection(game.parts.filter((p) => !p.locked).map((p) => p.id)); }
      return;
    }
    if (k === "delete" || k === "backspace") { e.preventDefault(); deleteSelected(); }
    else if (k === "1") setMode("translate");
    else if (k === "2") setMode("scale");
    else if (k === "r") rotateSelection("y");
    else if (k === "t") rotateSelection("x");
    else if (k === "f") focusSelection();
    else if (k === "p") startPlay();
    else if (k === "escape") { if (placing) stopPlacing(); else setSelection([]); }
  });

  addEventListener("beforeunload", (e) => {
    if (dirty) { e.preventDefault(); e.returnValue = ""; }
  });

  rebuild();
  setStatus(gameId ? "Loaded" : "New game (not saved yet)");
  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    updateHandles();
    if (player) {
      player.update(dt);
      if (!player.won) $("playTimer").textContent = `${player.elapsed().toFixed(1)}s`;
    }
    renderer.render(scene, camera);
  });
  window.__editor = { // handy for debugging in the console
    get game() { return game; }, get sel() { return sel; }, get player() { return player; },
    get handles() { return handles; }, camera,
    setSelection, startPlacing, startPlay, stopPlay, rotateSelection, copy, paste, insertParts,
  };
}

main();
