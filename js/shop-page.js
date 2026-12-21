// Avatar shop: buy hats and faces with Brickbux, and wear what you own.
// The purchase is checked by firestore.rules: price must match and you must have enough.
import { initPage, db, $, el, fill, doc, updateDoc, getProfile, fmtBux, CURRENCY } from "./common.js";
import { loadShop, itemThumb } from "./cosmetics.js";

let { profile: me } = await initPage();
const shop = await loadShop();
let tab = "all";

const setNavBux = () => { const b = $("navBux"); if (b) b.textContent = fmtBux(me.bux); };

async function refreshMe() { me = await getProfile(me.uid); setNavBux(); }

async function buy(item) {
  if (!confirm(`Buy ${item.name} for ${item.price} ${CURRENCY}?`)) return;
  try {
    await updateDoc(doc(db, "profiles", me.uid), { bux: me.bux - item.price, owned: [...me.owned, item.id] });
    await refreshMe();
    render(`You bought ${item.name}! Wear it below or on the Avatar page.`);
  } catch (err) {
    await refreshMe();
    render("Purchase didn't go through. Your balance may have changed, so check it and try again.");
    console.warn(err);
  }
}

async function wear(item, on) {
  const equipped = { ...me.equipped, [item.type]: on ? item.id : "" };
  try {
    await updateDoc(doc(db, "profiles", me.uid), { equipped });
    me.equipped = equipped;
    render();
  } catch (err) { alert("Couldn't change that: " + err.message); }
}

function itemCard(item) {
  const owns = me.owned.includes(item.id);
  const wearing = me.equipped[item.type] === item.id;
  const afford = me.bux >= item.price;
  return el("div", { class: "card shop-item" + (wearing ? " wearing" : "") },
    el("img", { class: "shop-thumb", src: itemThumb(item), alt: "" }),
    el("div", { class: "shop-name" }, item.name),
    el("div", { class: "muted small" }, item.type === "hat" ? "Hat" : "Face"),
    owns
      ? el("button", { class: wearing ? "secondary small" : "small", onclick: () => wear(item, !wearing) }, wearing ? "Take off" : "Wear")
      : el("button", {
        class: "small", disabled: !afford, title: afford ? null : `You need ${item.price - me.bux} more`,
        onclick: () => buy(item),
      }, item.price ? fmtBux(item.price) : "Free"));
}

function render(note = "") {
  const items = [...shop.values()]
    .filter((i) => i.onSale || me.owned.includes(i.id))
    .filter((i) => tab === "all" || (tab === "owned" ? me.owned.includes(i.id) : i.type === tab))
    .sort((a, b) => a.type.localeCompare(b.type) || a.price - b.price || a.name.localeCompare(b.name));
  const tabBtn = (id, label) => el("button", { class: tab === id ? "small" : "secondary small", onclick: () => { tab = id; render(); } }, label);
  fill($("main"), 
    el("div", { class: "row between" },
      el("h1", {}, "Avatar Shop"),
      el("div", { class: "balance" }, fmtBux(me.bux), el("span", { class: "muted small" }, ` ${CURRENCY}`))),
    note ? el("p", { class: "notice" }, note) : null,
    el("div", { class: "row tabs" }, tabBtn("all", "All"), tabBtn("hat", "Hats"), tabBtn("face", "Faces"), tabBtn("owned", "Owned")),
    items.length
      ? el("div", { class: "shop-grid" }, ...items.map(itemCard))
      : el("p", { class: "muted" }, shop.size ? "Nothing here yet." : "The shop is empty. A mod can add items from the Mod page."),
    el("p", { class: "muted small" }, `${CURRENCY} are handed out by mods. Ways to earn them in games may come later!`),
  );
}

render();
