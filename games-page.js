import { initPage, db, $, el, collection, getDocs, query, where, gameCard, toMs } from "./common.js";

const { profile } = await initPage();

let games = [];
try {
  const snap = await getDocs(query(collection(db, "games"), where("removed", "==", false)));
  games = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
} catch (err) {
  $("list").replaceChildren(el("p", { class: "error" }, "Couldn't load games: " + err.message));
}

function render() {
  const q = $("search").value.trim().toLowerCase();
  const sort = $("sort").value;
  const shown = games
    .filter((g) => !q || g.title.toLowerCase().includes(q) || g.ownerName.toLowerCase().includes(q))
    .sort((a, b) =>
      sort === "plays" ? (b.plays || 0) - (a.plays || 0)
      : sort === "updated" ? toMs(b.updatedAt) - toMs(a.updatedAt)
      : toMs(b.createdAt) - toMs(a.createdAt));
  $("list").replaceChildren(...(shown.length
    ? shown.map((g) => gameCard(g, profile))
    : [el("p", { class: "muted" }, games.length ? "No games match that search." : "No games yet. Make the first one!")]));
}

$("search").oninput = render;
$("sort").onchange = render;
render();
