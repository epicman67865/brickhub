import { initPage, db, $, el, fill, collection, getDocs, query, where, doc, getDoc, miniFig } from "./common.js";
import { listFriends, listRequests, acceptRequest, declineRequest, cancelRequest, unfriend, sendRequest } from "./friends.js";
import { rtdb, ref, onValue } from "./realtime.js";

const { profile: me } = await initPage();
const main = $("main");

let friends = [], requests = { incoming: [], outgoing: [] };
let where_ = {};          // friend uid → game id they're playing
const gameTitles = {};    // game id → title
const profiles = {};      // uid → profile (for mini avatars)

async function load() {
  [friends, requests] = await Promise.all([listFriends(me.uid), listRequests(me)]);
  await Promise.all(friends.map(async (f) => {
    if (profiles[f.uid]) return;
    const s = await getDoc(doc(db, "profiles", f.uid)).catch(() => null);
    profiles[f.uid] = s?.exists() ? s.data() : {};
  }));
  render();
}

async function titleOf(gameId) {
  if (gameId in gameTitles) return gameTitles[gameId];
  gameTitles[gameId] = null;
  const s = await getDoc(doc(db, "games", gameId)).catch(() => null);
  gameTitles[gameId] = s?.exists() ? s.data().title : null;
  render();
}

const act = (fn) => async () => {
  try { await fn(); await load(); } catch (err) { alert(err.message); }
};

// The add-friend form is built once so live updates don't wipe what you're typing.
const addInput = el("input", { placeholder: "Username", maxlength: 20 });
const addMsg = el("span", { class: "muted small" });
const addForm = el("form", {
  class: "row",
  onsubmit: async (e) => {
    e.preventDefault();
    const name = addInput.value.trim().toLowerCase();
    if (!name) return;
    const s = await getDocs(query(collection(db, "profiles"), where("usernameLower", "==", name)));
    if (s.empty) { addMsg.textContent = "Nobody by that name."; return; }
    const other = { uid: s.docs[0].id, ...s.docs[0].data() };
    if (other.uid === me.uid) { addMsg.textContent = "That's you!"; return; }
    try { await sendRequest(me, other); addMsg.textContent = `Request sent to ${other.username}.`; addInput.value = ""; await load(); }
    catch (err) { addMsg.textContent = "Couldn't send: " + err.message; }
  },
}, addInput, el("button", { type: "submit" }, "Send request"), addMsg);

const listBox = el("div");
main.replaceChildren(el("h1", {}, "Friends"), el("div", { class: "card" }, el("h3", {}, "Add a friend"), addForm), listBox);

// Live "playing X" from the Realtime Database.
onValue(ref(rtdb, "online"), (snap) => {
  where_ = {};
  snap.forEach((g) => { g.forEach((u) => { where_[u.key] = g.key; }); });
  render();
}, () => {});


function render() {
  const playing = friends.filter((f) => where_[f.uid]);
  const friendRows = friends.map((f) => {
    const gameId = where_[f.uid];
    if (gameId && !(gameId in gameTitles)) titleOf(gameId);
    const title = gameId ? gameTitles[gameId] : null;
    return el("div", { class: "card player-row" },
      miniFig(profiles[f.uid]?.avatar),
      el("a", { href: `profile.html?u=${encodeURIComponent(f.name)}` }, el("strong", {}, f.name)),
      gameId
        ? el("span", { class: "live small" }, "● Playing ", title ? `"${title}"` : "a game")
        : el("span", { class: "muted small" }, "Offline"),
      el("span", { class: "spacer-left row" },
        gameId && title ? el("a", { class: "btn small", href: `play.html?id=${encodeURIComponent(gameId)}` }, "Join") : null,
        el("button", { class: "secondary small", onclick: () => confirm(`Unfriend ${f.name}?`) && act(() => unfriend(me, f.uid))() }, "Unfriend")));
  });

  fill(listBox, 
    requests.incoming.length ? el("h2", {}, `Requests (${requests.incoming.length})`) : null,
    ...requests.incoming.map((r) => el("div", { class: "card player-row" },
      el("a", { href: `profile.html?u=${encodeURIComponent(r.fromName)}` }, el("strong", {}, r.fromName)),
      el("span", { class: "muted small" }, "wants to be friends"),
      el("span", { class: "spacer-left row" },
        el("button", { class: "small", onclick: act(() => acceptRequest(me, r)) }, "Accept"),
        el("button", { class: "secondary small", onclick: act(() => declineRequest(me, r.from)) }, "Decline")))),
    el("h2", {}, `Your friends (${friends.length})`, playing.length ? el("span", { class: "live small" }, ` · ${playing.length} playing now`) : null),
    el("div", { class: "player-list" }, ...(friendRows.length ? friendRows : [el("p", { class: "muted" }, "No friends yet. Send a request above, or from someone's profile.")])),
    requests.outgoing.length ? el("h2", {}, "Sent requests") : null,
    ...requests.outgoing.map((r) => el("div", { class: "card player-row" },
      el("a", { href: `profile.html?u=${encodeURIComponent(r.toName)}` }, el("strong", {}, r.toName)),
      el("span", { class: "muted small" }, "waiting…"),
      el("span", { class: "spacer-left" }, el("button", { class: "secondary small", onclick: act(() => cancelRequest(me, r.to)) }, "Cancel")))),
  );
}

load().catch((err) => main.replaceChildren(el("p", { class: "error" }, "Couldn't load friends: " + err.message)));
