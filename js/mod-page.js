// Mod tools. The buttons only work because firestore.rules lets mods do these exact things.
import { banEverywhere } from "./realtime.js";
import { HAT_MODELS, FACE_MODELS, STARTER_ITEMS, itemThumb, itemColors } from "./cosmetics.js";
import {
  initPage, db, $, el, fill, collection, getDocs, doc, deleteDoc, fmtDate, toMs, updateDoc, setDoc,
  serverTimestamp, getProfile, fmtBux, CURRENCY,  setRemoved,
} from "./common.js";

import { readGameFile, stashImport } from "./game-import.js";

const { profile: me } = await initPage();
const main = $("main");

if (me.role !== "mod") {
  main.replaceChildren(el("h1", {}, "Mods only"), el("p", { class: "muted" }, "You don't have access to this page."));
} else {
  const tabs = { reports: showReports, users: showUsers, games: showGames, toolbox: showToolbox, shop: showShop, import: showImport };
  const body = el("div");
  const tabBar = el("div", { class: "row tabs" });
  const open = async (name) => {
    for (const b of tabBar.children) b.className = b.dataset.tab === name ? "small" : "secondary small";
    body.replaceChildren(el("p", { class: "muted" }, "Loading…"));
    try { await tabs[name](body); } catch (err) { body.replaceChildren(el("p", { class: "error" }, err.message)); }
  };
  for (const name of Object.keys(tabs)) {
    tabBar.append(el("button", { "data-tab": name, onclick: () => open(name) }, name[0].toUpperCase() + name.slice(1)));
  }
  main.replaceChildren(el("h1", {}, "Moderation"), tabBar, body);
  open("reports");

  // Run an action, then redraw the current tab.
  const act = (fn, redraw, confirmText) => async () => {
    if (confirmText && !confirm(confirmText)) return;
    try { await fn(); await redraw(); } catch (err) { alert(err.message); }
  };

  async function showReports(target) {
    const redraw = () => showReports(target);
    const reports = (await getDocs(collection(db, "reports"))).docs
      .map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
    if (!reports.length) return target.replaceChildren(el("p", { class: "muted" }, "No open reports. 🎉"));
    target.replaceChildren(table(["When", "From", "About", "Reason", ""], reports.map((r) => [
      fmtDate(r.createdAt),
      r.reporterName,
      r.targetType === "game"
        ? el("a", { href: `play.html?id=${encodeURIComponent(r.targetId)}`, target: "_blank" }, r.targetLabel)
        : el("a", { href: `profile.html?u=${encodeURIComponent(r.targetLabel)}` }, "player " + r.targetLabel),
      r.reason,
      el("div", { class: "row" },
        r.targetType === "game"
          ? el("button", { class: "danger small", onclick: act(() => setRemoved(r.targetId, true), redraw, "Remove this game from the site?") }, "Remove game")
          : el("button", { class: "danger small", onclick: act(() => banEverywhere(r.targetId, true), redraw, `Ban ${r.targetLabel}?`) }, "Ban"),
        el("button", { class: "secondary small", onclick: act(() => deleteDoc(doc(db, "reports", r.id)), redraw) }, "Dismiss")),
    ])));
  }

  async function showUsers(target) {
    const redraw = () => showUsers(target);
    const users = (await getDocs(collection(db, "profiles"))).docs
      .map((d) => ({ uid: d.id, ...d.data() })).sort((a, b) => a.usernameLower.localeCompare(b.usernameLower));
    // Give or take Brickbux (re-reads the balance first so two mods don't overwrite each other).
    const giveBux = (u) => async () => {
      const raw = prompt(`How many ${CURRENCY} to give ${u.username}? (Use a minus sign to take some away.)`, "10");
      if (raw == null) return;
      const amount = Math.trunc(Number(raw));
      if (!Number.isFinite(amount) || !amount) return alert("Enter a whole number, like 25 or -10.");
      try {
        const fresh = await getProfile(u.uid);
        await updateDoc(doc(db, "profiles", u.uid), { bux: Math.max(0, Math.min(1e9, fresh.bux + amount)) });
        await redraw();
      } catch (err) { alert(err.message); }
    };
    // Scripter: may add scripts to games (mods always can).
    const scripterCell = (u) => u.role === "mod"
      ? el("span", { class: "muted small", title: "Mods can always script" }, "✓ (mod)")
      : el("button", {
        class: u.scripter ? "small" : "secondary small",
        title: u.scripter ? "Click to take away scripting" : "Click to let them write scripts",
        onclick: act(() => updateDoc(doc(db, "profiles", u.uid), { scripter: !u.scripter }), redraw,
          u.scripter ? `Take scripting away from ${u.username}? (Their games keep their scripts.)` : null),
      }, u.scripter ? "✓ Scripter" : "Make Scripter");
    target.replaceChildren(table(["Player", "Role", "Scripting", "Joined", CURRENCY, "Status", ""], users.map((u) => [
      el("a", { href: `profile.html?u=${encodeURIComponent(u.username)}` }, u.username),
      u.role,
      scripterCell(u),
      fmtDate(u.createdAt),
      el("span", { class: "row" }, fmtBux(u.bux), el("button", { class: "secondary small", onclick: giveBux(u) }, "Give / take")),
      u.banned ? el("span", { class: "badge danger" }, "Banned") : "OK",
      u.role === "mod" ? el("span", { class: "muted small" }, "—")
        : el("button", {
          class: u.banned ? "small" : "danger small",
          onclick: act(() => banEverywhere(u.uid, !u.banned), redraw, `${u.banned ? "Unban" : "Ban"} ${u.username}?`),
        }, u.banned ? "Unban" : "Ban"),
    ])));
  }

  // Open a game from a JSON file in the editor, as a new game that isn't saved yet.
  async function showImport(target) {
    const file = el("input", { type: "file", accept: ".json,application/json" });
    const paste = el("textarea", { rows: 5, placeholder: "…or paste the JSON here" });
    const result = el("div");
    const check = (text, fileName = "") => {
      if (!text.trim()) { result.replaceChildren(); return; }
      try {
        const imp = readGameFile(text, fileName);
        const { parts, welds, scripts } = imp.game;
        result.replaceChildren(el("div", { class: "card" },
          el("h3", {}, imp.title),
          el("p", { class: "muted" }, `${parts.length} parts · ${welds.length} welds · ${scripts.length} scripts`),
          ...imp.notes.map((n) => el("p", { class: "small" }, `⚠ ${n}`)),
          ...scripts.map((s) => el("details", { class: "code-peek" },
            el("summary", {}, `📜 ${s.name}`), el("pre", { class: "doc-code" }, el("code", {}, s.source)))),
          el("button", {
            onclick: () => {
              try { stashImport(me.uid, imp); location.href = "create.html?import=1"; }
              catch { alert("This game is too big for the browser to pass to the editor."); }
            },
          }, "Open in editor")));
      } catch (err) { result.replaceChildren(el("p", { class: "error" }, err.message)); }
    };
    file.onchange = async () => { const f = file.files[0]; if (f) { paste.value = ""; check(await f.text(), f.name); } };
    paste.oninput = () => { file.value = ""; check(paste.value); };
    target.replaceChildren(
      el("p", { class: "muted" }, "Open a game from a JSON file. It opens in the editor as a new game: name it, change what you like, then Save. Nothing is saved until you do."),
      file, paste, result);
  }

  // Toolbox models with scripts: read the code, delete bad ones. Deleting a model also stops its
  // scripts in every game that placed it (games only keep references to toolbox scripts).
  async function showToolbox(target) {
    const redraw = () => showToolbox(target);
    const models = (await getDocs(collection(db, "models"))).docs
      .map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
    const scriptsOf = (m) => { try { const l = JSON.parse(m.scripts || "[]"); return Array.isArray(l) ? l : []; } catch { return []; } };
    const scripted = models.filter((m) => scriptsOf(m).length);
    target.replaceChildren(
      el("p", { class: "muted" }, `${models.length} toolbox models, ${scripted.length} with scripts. Deleting a scripted model also switches its scripts off in every game that uses it.`),
      table(["Model", "By", "Made", "Scripts", ""], scripted.map((m) => [
        m.name,
        el("a", { href: `profile.html?u=${encodeURIComponent(m.ownerName)}` }, m.ownerName),
        fmtDate(m.createdAt),
        el("div", {}, ...scriptsOf(m).map((s) => el("details", { class: "code-peek" },
          el("summary", {}, `📜 ${String(s?.name || "Script").slice(0, 40)}`),
          el("pre", { class: "doc-code" }, el("code", {}, String(s?.source || "").slice(0, 20000)))))),
        el("button", {
          class: "danger small",
          onclick: act(() => deleteDoc(doc(db, "models", m.id)), redraw, `Delete "${m.name}" from the toolbox? Its scripts will stop working in every game that placed it.`),
        }, "Delete"),
      ])));
  }

  async function showGames(target) {
    const redraw = () => showGames(target);
    const games = (await getDocs(collection(db, "games"))).docs
      .map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
    target.replaceChildren(table(["Game", "Creator", "Plays", "Status", ""], games.map((g) => [
      el("a", { href: `play.html?id=${encodeURIComponent(g.id)}`, target: "_blank" }, g.title),
      el("a", { href: `profile.html?u=${encodeURIComponent(g.ownerName)}` }, g.ownerName),
      g.plays || 0,
      g.removed ? el("span", { class: "badge danger" }, "Removed") : "Live",
      el("div", { class: "row" },
        el("button", {
          class: g.removed ? "small" : "danger small",
          onclick: act(() => setRemoved(g.id, !g.removed), redraw),
        }, g.removed ? "Restore" : "Remove"),
        el("button", {
          class: "danger small",
          onclick: act(() => deleteDoc(doc(db, "games", g.id)), redraw, `Permanently delete "${g.title}"?`),
        }, "Delete")),
    ])));
  }
}

// ── Shop editor ──
async function showShop(target) {
  const redraw = () => showShop(target);
  const items = (await getDocs(collection(db, "shop"))).docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => a.type.localeCompare(b.type) || a.price - b.price);
  const editorBox = el("div");
  const openEditor = (item) => { editorBox.replaceChildren(itemEditor(item, async () => { editorBox.replaceChildren(); await redraw(); })); editorBox.scrollIntoView({ behavior: "smooth" }); };
  const missingStarters = STARTER_ITEMS.filter((s) => !items.some((i) => i.type === s.type && i.model === s.model && i.name === s.name));
  fill(target, 
    el("div", { class: "row" },
      el("button", { onclick: () => openEditor(null) }, "＋ New item"),
      missingStarters.length
        ? el("button", {
          class: "secondary",
          onclick: async () => {
            if (!confirm(`Add ${missingStarters.length} starter items (10 hats, 10 faces) to the shop?`)) return;
            try {
              for (const s of missingStarters) await setDoc(doc(collection(db, "shop")), { ...s, onSale: true, createdAt: serverTimestamp() });
              await redraw();
            } catch (err) { alert(err.message); }
          },
        }, `Add starter items (${missingStarters.length})`)
        : null),
    editorBox,
    items.length ? table(["", "Name", "Type", "Price", "On sale", ""], items.map((i) => [
      el("img", { src: itemThumb(i), class: "mini-thumb", alt: "" }),
      i.name,
      i.type === "hat" ? `Hat · ${HAT_MODELS[i.model]?.label || i.model}` : `Face · ${FACE_MODELS[i.model]?.label || i.model}`,
      fmtBux(i.price),
      i.onSale ? "Yes" : el("span", { class: "muted" }, "Hidden"),
      el("div", { class: "row" },
        el("button", { class: "secondary small", onclick: () => openEditor(i) }, "Edit"),
        el("button", {
          class: "danger small",
          onclick: async () => {
            if (!confirm(`Delete "${i.name}"? Anyone who owns it will lose it.`)) return;
            try { await deleteDoc(doc(db, "shop", i.id)); await redraw(); } catch (err) { alert(err.message); }
          },
        }, "Delete")),
    ])) : el("p", { class: "muted" }, "No items yet."),
  );
}

function itemEditor(item, done) {
  const isNew = !item;
  const it = item ? { ...item, colors: itemColors(item) } : { name: "", type: "hat", model: "tophat", colors: ["#222222", "#ffffff", "#888888"], price: 25, onSale: true };
  const name = el("input", { value: it.name, maxlength: 40, placeholder: "Item name" });
  const type = el("select", {}, el("option", { value: "hat" }, "Hat"), el("option", { value: "face" }, "Face"));
  type.value = it.type;
  const model = el("select");
  const colorInputs = [0, 1, 2].map((i) => el("input", { type: "color", value: it.colors[i] }));
  const colorBox = el("div", { class: "row" });
  const price = el("input", { type: "number", min: 0, max: 1000000, step: 1, value: it.price });
  const onSale = el("input", { type: "checkbox" });
  onSale.checked = it.onSale !== false;
  const img = el("img", { class: "shop-thumb" });
  const models = () => (type.value === "hat" ? HAT_MODELS : FACE_MODELS);
  function fillModels() {
    model.replaceChildren(...Object.entries(models()).map(([k, m]) => el("option", { value: k }, m.label)));
    model.value = models()[it.model] ? it.model : Object.keys(models())[0];
  }
  function update() {
    const count = models()[model.value]?.colors || 1;
    colorBox.replaceChildren(...colorInputs.slice(0, count));
    img.src = itemThumb({ type: type.value, model: model.value, colors: colorInputs.slice(0, count).map((c) => c.value) });
  }
  type.onchange = () => { fillModels(); update(); };
  model.onchange = update;
  colorInputs.forEach((c) => { c.oninput = update; });
  fillModels();
  update();

  async function save() {
    const count = models()[model.value]?.colors || 1;
    const data = {
      name: name.value.trim().slice(0, 40),
      type: type.value,
      model: model.value,
      colors: colorInputs.slice(0, count).map((c) => c.value),
      price: Math.max(0, Math.min(1000000, Math.trunc(Number(price.value) || 0))),
      onSale: onSale.checked,
      createdAt: item?.createdAt || serverTimestamp(),
    };
    if (!data.name) return alert("Give the item a name.");
    try {
      await setDoc(isNew ? doc(collection(db, "shop")) : doc(db, "shop", item.id), data);
      await done();
    } catch (err) { alert(err.message); }
  }

  return el("div", { class: "card item-editor" },
    el("h3", {}, isNew ? "New item" : `Edit "${item.name}"`),
    el("div", { class: "item-editor-grid" },
      img,
      el("div", {},
        el("label", {}, "Name", name),
        el("div", { class: "two-col" }, el("label", {}, "Type", type), el("label", {}, "Design", model)),
        el("label", {}, "Colors", colorBox),
        el("div", { class: "two-col" },
          el("label", {}, `Price (${CURRENCY})`, price),
          el("label", { class: "inline" }, onSale, "On sale")),
        el("div", { class: "row" },
          el("button", { onclick: save }, isNew ? "Add to shop" : "Save"),
          el("button", { class: "secondary", onclick: () => done() }, "Cancel")))));
}

function table(headers, rows) {
  return el("table", {},
    el("thead", {}, el("tr", {}, ...headers.map((h) => el("th", {}, h)))),
    el("tbody", {}, ...rows.map((cells) => el("tr", {}, ...cells.map((c) => el("td", {}, c))))));
}
