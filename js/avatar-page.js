import { initPage, db, $, el, doc, updateDoc } from "./common.js";
import { BODY_PARTS, PALETTE, DEFAULT_AVATAR } from "./defaults.js";
import { makePreview } from "./avatar-model.js";
import { loadShop, cosmeticsFor, itemThumb, DEFAULT_FACE } from "./cosmetics.js";

const { user, profile } = await initPage();

let colors = { ...profile.avatar };
const shop = await loadShop();
let equipped = { ...profile.equipped };
let selected = "torso";
const inputs = {};
const rows = {};

const preview = makePreview($("preview"), colors, {
  onPick: (part) => selectPart(part),
  cosmetics: cosmeticsFor({ equipped }, shop),
});

// Hat / face pickers: "None" plus everything you own.
function renderWear() {
  for (const type of ["hat", "face"]) {
    const owned = profile.owned.map((id) => shop.get(id)).filter((i) => i && i.type === type);
    const choice = (id, label, src) => el("button", {
      class: "wear-choice" + (equipped[type] === id ? " on" : ""), title: label,
      onclick: () => {
        equipped[type] = id;
        preview.avatar.setCosmetics(cosmeticsFor({ equipped }, shop));
        $("status").textContent = "Unsaved changes";
        renderWear();
      },
    }, src ? el("img", { src, alt: "" }) : el("span", {}, "None"), el("small", {}, label));
    $(type === "hat" ? "hats" : "faces").replaceChildren(
      choice("", type === "hat" ? "No hat" : "Default", type === "face" ? itemThumb(DEFAULT_FACE) : null),
      ...owned.map((i) => choice(i.id, i.name, itemThumb(i))));
  }
}
renderWear();

function selectPart(part) {
  selected = part;
  for (const [k, row] of Object.entries(rows)) row.classList.toggle("selected", k === part);
}

function setColor(part, hex) {
  colors[part] = hex;
  preview.avatar.setColor(part, hex);
  inputs[part].value = hex;
  $("status").textContent = "Unsaved changes";
}

for (const [key, label] of BODY_PARTS) {
  inputs[key] = el("input", { type: "color", value: colors[key], oninput: (e) => setColor(key, e.target.value) });
  rows[key] = el("div", { class: "part-row", onclick: () => selectPart(key) }, el("span", {}, label), inputs[key]);
  $("parts").append(rows[key]);
}
selectPart(selected);

for (const c of PALETTE) {
  $("palette").append(el("button", {
    class: "swatch", title: c, style: `background:${c}`,
    onclick: () => setColor(selected, c),
  }));
}

$("allBtn").onclick = () => { for (const [k] of BODY_PARTS) setColor(k, colors[selected]); };
$("resetBtn").onclick = () => { for (const [k] of BODY_PARTS) setColor(k, DEFAULT_AVATAR[k]); };
$("saveBtn").onclick = async () => {
  $("saveBtn").disabled = true;
  try {
    await updateDoc(doc(db, "profiles", user.uid), { avatar: colors, equipped });
    $("status").textContent = "Saved ✓";
  } catch (err) {
    $("status").textContent = "Save failed: " + err.message;
  }
  $("saveBtn").disabled = false;
};
