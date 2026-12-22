// The editor's script features: scripts in the Explorer (inside parts or in the world),
// script tabs above the 3D view, the code editor, and the Output panel.
import { $, el } from "./common.js";
import { newId, cleanName } from "./world.js";
import { createCodeEditor, checkScript } from "./script-editor.js";

const PART_TEMPLATE = `-- This script is inside a part. "part" means that part.

on touch(player)
  -- runs when a player touches the part

end
`;
const WORLD_TEMPLATE = `-- This script runs once when the game starts.
-- Use "on" to react to things, like: on join(player) ... end

print("Hello from " .. script.name .. "!")
`;

export function createScriptUI({ getGame, getRewards = () => ({}), canScript, isMod, markDirty, pushUndo, scheduleList, selectedParts, partTitle, setStatus }) {
  const tabs = [];        // open script ids
  let active = null;      // open script id, or null = the 3D world
  let editor = null;      // the code editor for the active script
  let editorFor = null;
  const byId = (id) => getGame().scripts.find((s) => s.id === id);
  const isNpcId = (id) => !!id && getGame().parts.some((p) => p.id === id && p.kind === "npc");
  const partNames = () => [...new Set(getGame().parts.map((p) => p.name).filter(Boolean))].sort();

  // ── Explorer rows ──
  let dragging = null;
  // Toolbox scripts are locked: nobody edits, renames or moves them (Scripters can make an editable copy).
  const editable = (s) => canScript && !s.locked;
  function scriptRow(s, extraClass = "") {
    const problems = s.missing ? 0 : checkScript(s.source, { inPart: !!s.parent, inNpc: isNpcId(s.parent) }).filter((d) => d.severity === "error").length;
    const row = el("div", {
      class: `part-item script-row ${extraClass}${active === s.id ? " open" : ""}${s.locked ? " locked" : ""}`,
      draggable: editable(s) ? "true" : "false",
      title: s.locked ? `From the toolbox ("${s.modelName}"${s.author ? ` by ${s.author}` : ""}). Locked: it can't be changed or moved.`
        : (canScript ? "Click to open · double-click to rename · drag onto a part to move it there" : "Click to view") + (problems ? " · has errors" : ""),
      onclick: () => open(s.id),
      ondblclick: () => { if (editable(s)) rename(s.id); },
    }, el("span", { class: "lbl" }, (s.locked ? "🔒 " : "") + s.name + (s.missing ? " (removed from toolbox)" : "") + (problems ? " ⚠" : "")));
    row.addEventListener("dragstart", (e) => {
      dragging = s.id;
      e.dataTransfer.setData("text/plain", s.name);
      e.dataTransfer.effectAllowed = "move";
    });
    row.addEventListener("dragend", () => { dragging = null; document.querySelectorAll(".drop-ok").forEach((x) => x.classList.remove("drop-ok")); });
    return row;
  }
  function rowsFor(partId, inGroup) {
    return getGame().scripts.filter((s) => s.parent === partId).map((s) => scriptRow(s, `child${inGroup ? " in-group" : ""}`));
  }
  function searchRows(q) {
    return getGame().scripts.filter((s) => s.name.toLowerCase().includes(q)).map((s) => scriptRow(s));
  }
  function worldRows() {
    const list = getGame().scripts.filter((s) => !s.parent);
    if (!list.length && !canScript) return [];
    const head = el("div", { class: "world-scripts" }, list.length ? "Scripts in the world" : "World (drop scripts here)");
    makeDropTarget(head, null);
    return [head, ...list.map((s) => scriptRow(s))];
  }
  // Part rows (and the World header) accept dragged scripts.
  function makeDropTarget(row, partId) {
    if (!canScript) return;
    row.addEventListener("dragover", (e) => {
      if (!dragging) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      row.classList.add("drop-ok");
    });
    row.addEventListener("dragleave", () => row.classList.remove("drop-ok"));
    row.addEventListener("drop", (e) => {
      if (!dragging) return;
      e.preventDefault();
      row.classList.remove("drop-ok");
      move(dragging, partId);
      dragging = null;
    });
  }

  // ── Changes ──
  function add() {
    if (!canScript) return;
    const sel = selectedParts();
    const parent = sel.length === 1 ? sel[0].id : null;
    pushUndo();
    const game = getGame();
    let n = game.scripts.length + 1;
    const names = new Set(game.scripts.map((s) => s.name));
    while (names.has(`Script${n}`)) n++;
    const s = { id: newId(), name: `Script${n}`, parent, source: parent ? PART_TEMPLATE : WORLD_TEMPLATE };
    game.scripts.push(s);
    markDirty();
    scheduleList();
    open(s.id);
    setStatus(parent ? "Added a script inside the part" : "Added a script to the world");
  }
  function rename(id) {
    const s = byId(id);
    if (!s || !editable(s)) return;
    const name = prompt("Script name:", s.name);
    if (name == null) return;
    const clean = cleanName(name);
    if (!clean) return;
    pushUndo();
    s.name = clean;
    markDirty();
    scheduleList();
    renderTabs();
  }
  function move(id, partId) {
    const s = byId(id);
    if (!s || s.parent === partId || !editable(s)) return;
    pushUndo();
    s.parent = partId;
    markDirty();
    scheduleList();
    renderTabs();
    setStatus(partId ? `Moved "${s.name}" into ${partTitle(partId)}` : `Moved "${s.name}" to the world`);
  }
  function remove(id) {
    const s = byId(id);
    if (!s || !(canScript || s.locked)) return; // anyone can delete a toolbox script from their game
    if (!confirm(`Delete the script "${s.name}"? (Ctrl+Z undoes it.)`)) return;
    pushUndo();
    const game = getGame();
    game.scripts = game.scripts.filter((x) => x.id !== id);
    close(id);
    markDirty();
    scheduleList();
  }

  // ── Tabs ──
  function renderTabs() {
    const game = getGame();
    for (let i = tabs.length - 1; i >= 0; i--) if (!byId(tabs[i])) tabs.splice(i, 1);
    if (active && !byId(active)) active = null;
    const btns = tabs.map((id) => {
      const s = byId(id);
      const bad = checkScript(s.source, { inPart: !!s.parent, inNpc: isNpcId(s.parent) }).some((d) => d.severity === "error");
      return el("button", {
        class: `doc-tab${active === id ? " on" : ""}${bad ? " err" : ""}`,
        onclick: () => open(id),
        onauxclick: (e) => { if (e.button === 1) close(id); },
      }, el("span", { class: "tab-name" }, `📜 ${s.name}`), el("span", {
        class: "x", title: "Close",
        onclick: (e) => { e.stopPropagation(); close(id); },
      }, "✕"));
    });
    $("worldTab").classList.toggle("on", !active);
    $("docTabs").replaceChildren($("worldTab"), ...btns);
    void game;
  }
  function showWorld() {
    active = null;
    $("viewport").hidden = false;
    $("codePane").hidden = true;
    renderTabs();
    scheduleList();
    window.dispatchEvent(new Event("resize")); // the 3D view may have been hidden
  }
  async function open(id, line = 0) {
    const s = byId(id);
    if (!s) return;
    if (!tabs.includes(id)) tabs.push(id);
    active = id;
    $("viewport").hidden = true;
    $("codePane").hidden = false;
    $("scriptName").value = s.name;
    $("scriptName").disabled = !editable(s);
    $("scriptDelete").hidden = !(canScript || s.locked);
    $("scriptRO").hidden = canScript || s.locked;
    $("scriptLocked").hidden = !s.locked;
    $("scriptLocked").textContent = s.locked ? (s.missing ? "🔒 This toolbox script was removed by its author or a mod: it won't run"
      : `🔒 From the toolbox: "${s.modelName}"${s.author ? ` by ${s.author}` : ""}`) : "";
    $("scriptUnlock").hidden = !(s.locked && canScript && !s.missing);
    $("scriptWhere").textContent = s.parent ? `inside ${partTitle(s.parent)}` : "in the world";
    renderTabs();
    scheduleList();
    if (editorFor !== id) {
      editor?.destroy();
      editor = null;
      editorFor = id;
      $("codeHost").replaceChildren(el("div", { class: "code-loading muted" }, "Loading the code editor…"));
      try {
        const ed = await createCodeEditor($("codeHost"), {
          source: s.source,
          readOnly: !editable(s),
          info: () => ({ partNames: partNames(), teamNames: (getGame().teams || []).map((t) => t.name), groupNames: [...new Set(Object.values(getGame().groups || {}).map((g) => g.name).filter(Boolean))], inPart: !!byId(id)?.parent, inNpc: isNpcId(byId(id)?.parent), npcNames: [...new Set(getGame().parts.filter((p) => p.kind === "npc").map((p) => p.name || "NPC"))], isMod, rewards: Object.keys(getRewards()) }),
          onChange: (src) => {
            const cur = byId(id);
            if (!cur) return;
            cur.source = src;
            markDirty();
            clearTimeout(open.t);
            open.t = setTimeout(() => { renderTabs(); scheduleList(); }, 600);
          },
        });
        if (editorFor !== id) { ed.destroy(); return; } // switched away while loading
        $("codeHost").querySelector(".code-loading")?.remove();
        editor = ed;
      } catch (err) {
        console.error(err);
        $("codeHost").replaceChildren(el("div", { class: "code-loading" }, "Couldn't load the code editor. Check your connection and reopen the script."));
        editorFor = null;
        return;
      }
    }
    if (line) editor.goToLine(line); else editor.focus();
  }
  function close(id) {
    const i = tabs.indexOf(id);
    if (i >= 0) tabs.splice(i, 1);
    if (editorFor === id) { editor?.destroy(); editor = null; editorFor = null; }
    if (active === id) {
      const next = tabs[Math.min(i, tabs.length - 1)];
      if (next) open(next); else showWorld();
    } else renderTabs();
  }
  // After undo/redo: scripts may have come back or gone away.
  function refresh() {
    if (editorFor && !byId(editorFor)) { editor?.destroy(); editor = null; editorFor = null; }
    if (active && !byId(active)) showWorld();
    else if (active) $("scriptWhere").textContent = byId(active).parent ? `inside ${partTitle(byId(active).parent)}` : "in the world";
    renderTabs();
  }

  $("worldTab").onclick = showWorld;
  $("addScriptBtn").onclick = add;
  $("addScriptBtn").hidden = !canScript;
  $("scriptDelete").onclick = () => active && remove(active);
  // Scripters: turn a toolbox script into a normal one they can change.
  $("scriptUnlock").onclick = () => {
    const s = byId(active);
    if (!s?.locked || !canScript) return;
    if (!confirm(`Make "${s.name}" an editable copy? It'll stop following the toolbox version.`)) return;
    pushUndo();
    for (const k of ["locked", "model", "idx", "modelName", "author", "missing"]) delete s[k];
    markDirty();
    scheduleList();
    editorFor = null; // reopen it editable
    open(s.id);
  };
  $("scriptName").addEventListener("change", () => {
    const s = byId(active);
    const clean = cleanName($("scriptName").value);
    if (!s || !clean || clean === s.name) { $("scriptName").value = s?.name || ""; return; }
    pushUndo();
    s.name = clean;
    $("scriptName").value = clean;
    markDirty();
    scheduleList();
    renderTabs();
  });

  // ── Output ──
  const lines = [];
  function showOutput(on) {
    $("outputPanel").hidden = !on;
    $("showOutput").checked = on;
    window.dispatchEvent(new Event("resize"));
  }
  function renderOutput() {
    const list = $("outList");
    const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
    list.replaceChildren(...lines.map((o) => el("div", { class: `out-line ${o.kind}` },
      o.script ? el("span", {
        class: "src", title: "Open the script at this line",
        onclick: () => { const s = getGame().scripts.find((x) => x.name === o.script); if (s) open(s.id, o.line); },
      }, `[${o.script}${o.line ? `:${o.line}` : ""}]`) : null,
      o.text)));
    $("outCount").textContent = lines.length ? `${lines.length} line${lines.length > 1 ? "s" : ""}` : "";
    if (atBottom) list.scrollTop = list.scrollHeight;
  }
  let outQueued = false;
  function addOutput(o) {
    lines.push(o);
    if (lines.length > 500) lines.splice(0, lines.length - 500);
    if (o.kind === "error" && $("outputPanel").hidden) showOutput(true);
    if (!outQueued) { outQueued = true; requestAnimationFrame(() => { outQueued = false; renderOutput(); }); }
  }
  function clearOutput() { lines.length = 0; renderOutput(); }
  $("outClear").onclick = clearOutput;
  $("outClose").onclick = () => showOutput(false);
  $("showOutput").onchange = () => showOutput($("showOutput").checked);

  return {
    rowsFor, worldRows, searchRows, makeDropTarget, add, open, close, showWorld, refresh, renderTabs,
    addOutput, clearOutput, showOutput,
    get active() { return active; },
  };
}
