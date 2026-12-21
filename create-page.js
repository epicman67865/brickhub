// The game maker: place, move, resize and color parts, then save to Firestore.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import {
  initPage, db, $, el, doc, getDoc, addDoc, updateDoc, deleteDoc, collection, serverTimestamp,
} from "./common.js";
import { parseGame, defaultGame, makePartMesh, applyPart, setupScene, newId, KINDS, MAX_PARTS } from "./world.js";

const r2 = (n) => Math.round(n * 100) / 100;

const PRESETS = {
  block: { size: [4, 1, 4], color: "#a3a2a5", kind: "normal" },
  wall: { size: [1, 6, 8], color: "#a3a2a5", kind: "normal" },
  kill: { size: [4, 1, 4], color: "#ff3b30", kind: "kill" },
  bounce: { size: [4, 1, 4], color: "#34c759", kind: "bounce" },
  win: { size: [6, 1, 6], color: "#ffd60a", kind: "win" },
  spawn: { size: [6, 1, 6], color: "#d9d9d9", kind: "spawn" },
};

async function main() {
  const { user, profile } = await initPage();
  let gameId = new URLSearchParams(location.search).get("id");
  let game;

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
  } else {
    game = defaultGame();
    $("deleteBtn").hidden = true;
  }
  if (profile.banned) $("saveBtn").disabled = $("testBtn").disabled = true;

  // ── Scene ──
  const canvas = $("view");
  const { renderer, scene, camera } = setupScene(canvas, game.sky, { shadowSize: 160 });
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
  tc.setTranslationSnap(1);
  tc.setScaleSnap(1);
  tc.addEventListener("dragging-changed", (e) => { orbit.enabled = !e.value; });
  tc.addEventListener("mouseDown", () => pushUndo());
  tc.addEventListener("objectChange", () => syncFromMesh());

  // ── State ──
  const meshes = new Map();
  let selectedId = null;
  let dirty = false;
  const partById = (id) => game.parts.find((p) => p.id === id);

  const setStatus = (t) => { $("status").textContent = t; };
  function markDirty() { dirty = true; setStatus("Unsaved changes"); }
  function updateCount() { $("count").textContent = `${game.parts.length} / ${MAX_PARTS} parts`; }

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
  function rebuild() {
    tc.detach();
    for (const id of [...meshes.keys()]) removeMesh(id);
    for (const p of game.parts) addMesh(p);
    scene.background.set(game.sky);
    $("sky").value = game.sky;
    select(partById(selectedId) ? selectedId : null);
    updateCount();
  }

  function select(id) {
    selectedId = id;
    const m = id ? meshes.get(id) : null;
    if (m) tc.attach(m); else tc.detach();
    renderPanel();
  }

  function renderPanel() {
    const p = partById(selectedId);
    $("partPanel").hidden = !p;
    $("noSel").hidden = !!p;
    if (!p) return;
    ["x", "y", "z"].forEach((a, i) => {
      $("pos" + a).value = p.pos[i];
      $("size" + a).value = p.size[i];
    });
    $("color").value = p.color;
    $("kind").value = p.kind;
  }

  // Gizmo moved/resized the mesh → copy back into the part data.
  function syncFromMesh() {
    const p = partById(selectedId), m = meshes.get(selectedId);
    if (!p || !m) return;
    p.pos = [r2(m.position.x), r2(m.position.y), r2(m.position.z)];
    p.size = [m.scale.x, m.scale.y, m.scale.z].map((s) => Math.min(2048, Math.max(0.2, r2(Math.abs(s)))));
    m.scale.set(...p.size);
    markDirty();
    renderPanel();
  }

  // Side panel edited → copy into the part data and mesh.
  function applyPanel() {
    const p = partById(selectedId);
    if (!p) return;
    const read = (id, fallback) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : fallback; };
    p.pos = ["x", "y", "z"].map((a, i) => r2(read("pos" + a, p.pos[i])));
    p.size = ["x", "y", "z"].map((a, i) => Math.min(2048, Math.max(0.2, r2(read("size" + a, p.size[i])))));
    p.color = $("color").value;
    p.kind = $("kind").value;
    applyPart(meshes.get(p.id), p);
    markDirty();
    renderPanel();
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
  function addPart(presetName) {
    if (game.parts.length >= MAX_PARTS) return alert(`Max ${MAX_PARTS} parts per game.`);
    pushUndo();
    const pre = PRESETS[presetName];
    const sel = partById(selectedId);
    const pos = sel
      ? [sel.pos[0], r2(sel.pos[1] + sel.size[1] / 2 + pre.size[1] / 2), sel.pos[2]] // stack on top of selection
      : [Math.round(orbit.target.x), pre.size[1] / 2, Math.round(orbit.target.z)];
    const p = { id: newId(), pos, size: [...pre.size], color: pre.color, kind: pre.kind };
    game.parts.push(p);
    addMesh(p);
    select(p.id);
    markDirty();
    updateCount();
  }

  function duplicate() {
    const src = partById(selectedId);
    if (!src) return;
    if (game.parts.length >= MAX_PARTS) return alert(`Max ${MAX_PARTS} parts per game.`);
    pushUndo();
    const p = { ...src, id: newId(), pos: [r2(src.pos[0] + src.size[0]), src.pos[1], src.pos[2]], size: [...src.size] };
    game.parts.push(p);
    addMesh(p);
    select(p.id);
    markDirty();
    updateCount();
  }

  function deleteSelected() {
    if (!partById(selectedId)) return;
    pushUndo();
    game.parts = game.parts.filter((p) => p.id !== selectedId);
    removeMesh(selectedId);
    select(null);
    markDirty();
    updateCount();
  }

  function setMode(mode) {
    tc.setMode(mode);
    $("moveBtn").className = mode === "translate" ? "small" : "secondary small";
    $("scaleBtn").className = mode === "scale" ? "small" : "secondary small";
  }

  function focusSelected() {
    const p = partById(selectedId);
    if (!p) return;
    orbit.target.set(...p.pos);
    orbit.update();
  }

  // ── Save / test / delete ──
  async function save() {
    if (profile.banned) return false;
    const title = $("title").value.trim().slice(0, 60);
    const description = $("desc").value.trim().slice(0, 500);
    if (!title) { alert("Give your game a title first."); return false; }
    const data = JSON.stringify(game);
    if (data.length > 900000) { alert("This game is too big to save. Remove some parts."); return false; }
    setStatus("Saving…");
    try {
      if (gameId) {
        await updateDoc(doc(db, "games", gameId), { title, description, data, updatedAt: serverTimestamp() });
      } else {
        const ref = await addDoc(collection(db, "games"), {
          ownerUid: user.uid, ownerName: profile.username, title, description, data,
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
  for (const [k, label] of Object.entries(KINDS)) $("kind").append(el("option", { value: k }, label));
  document.querySelectorAll("[data-add]").forEach((b) => { b.onclick = () => addPart(b.dataset.add); });
  $("dupBtn").onclick = duplicate;
  $("delPartBtn").onclick = deleteSelected;
  $("moveBtn").onclick = () => setMode("translate");
  $("scaleBtn").onclick = () => setMode("scale");
  $("snap").onchange = () => {
    const v = parseFloat($("snap").value) || null;
    tc.setTranslationSnap(v);
    tc.setScaleSnap(v);
  };
  $("gridToggle").onchange = () => { grid.visible = $("gridToggle").checked; };
  $("sky").value = game.sky;
  $("sky").oninput = () => { game.sky = $("sky").value; scene.background.set(game.sky); markDirty(); };
  $("partPanel").addEventListener("focusin", pushUndo);
  $("partPanel").addEventListener("change", applyPanel);
  $("color").addEventListener("input", applyPanel);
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

  // Click to select (but not after dragging the camera or using the gizmo)
  const ray = new THREE.Raycaster();
  let downAt = null;
  canvas.addEventListener("pointerdown", (e) => { downAt = [e.clientX, e.clientY]; });
  canvas.addEventListener("pointerup", (e) => {
    if (!downAt || e.button !== 0) return;
    const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]);
    downAt = null;
    if (moved > 4 || tc.dragging || tc.axis) return;
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObjects([...meshes.values()], false)[0];
    select(hit ? hit.object.userData.partId : null);
  });

  addEventListener("keydown", (e) => {
    if (e.target.closest?.("input, textarea, select")) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === "z") { e.preventDefault(); undo(); }
    else if (mod && k === "d") { e.preventDefault(); duplicate(); }
    else if (mod && k === "s") { e.preventDefault(); save(); }
    else if (mod) return;
    else if (k === "delete" || k === "backspace") { e.preventDefault(); deleteSelected(); }
    else if (k === "1") setMode("translate");
    else if (k === "2") setMode("scale");
    else if (k === "escape") select(null);
    else if (k === "f") focusSelected();
  });

  addEventListener("beforeunload", (e) => {
    if (dirty) { e.preventDefault(); e.returnValue = ""; }
  });

  rebuild();
  setStatus(gameId ? "Loaded" : "New game (not saved yet)");
  renderer.setAnimationLoop(() => renderer.render(scene, camera));
  window.__editor = { get game() { return game; }, select, addPart }; // debugging
}

main();
