import { initPage, db, $, el, doc, updateDoc } from "./common.js";
import { BODY_PARTS, PALETTE, DEFAULT_AVATAR } from "./defaults.js";
import { makePreview } from "./avatar-model.js";

const { user, profile } = await initPage();

let colors = { ...profile.avatar };
let selected = "torso";
const inputs = {};
const rows = {};

const preview = makePreview($("preview"), colors, { onPick: (part) => selectPart(part) });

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
    await updateDoc(doc(db, "profiles", user.uid), { avatar: colors });
    $("status").textContent = "Saved ✓";
  } catch (err) {
    $("status").textContent = "Save failed: " + err.message;
  }
  $("saveBtn").disabled = false;
};
