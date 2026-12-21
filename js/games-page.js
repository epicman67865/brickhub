import { initPage, db, $, el, collection, getDocs, query, where, gameCard, toMs } from "./common.js";
import { rtdb, ref, onValue } from "./realtime.js";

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
      sort === "live" ? (playing[b.id] || 0) - (playing[a.id] || 0) || toMs(b.updatedAt) - toMs(a.updatedAt)
      : sort === "plays" ? (b.plays || 0) - (a.plays || 0)
      : sort === "updated" ? toMs(b.updatedAt) - toMs(a.updatedAt)
      : toMs(b.createdAt) - toMs(a.createdAt));
  $("list").replaceChildren(...(shown.length
    ? shown.map((g) => gameCard(g, profile, playing[g.id] || 0))
    : [el("p", { class: "muted" }, games.length ? "No games match that search." : "No games yet. Make the first one!")]));
}

// Live "N playing" counts from the Realtime Database (sorting by "Playing now" uses them too).
let playing = {};
onValue(ref(rtdb, "online"), (snap) => {
  playing = {};
  snap.forEach((g) => { playing[g.key] = g.size; });
  render();
}, () => { /* multiplayer not set up: just no counts */ });

$("search").oninput = render;
$("sort").onchange = render;
render();
