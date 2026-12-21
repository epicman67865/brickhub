// profile.html          → searchable list of all players
// profile.html?u=name   → one player's page
import { banEverywhere } from "./realtime.js";
import {
  initPage, db, $, el, fill, collection, getDocs, query, where, miniFig, fmtDate, toMs,
  gameCard, submitReport, normalizeProfile, 
} from "./common.js";
import { makePreview } from "./avatar-model.js";
import { loadShop, cosmeticsFor } from "./cosmetics.js";
import { friendStatus, sendRequest, acceptRequest, declineRequest, cancelRequest, unfriend, listFriends } from "./friends.js";

const { user, profile: me } = await initPage();
const main = $("main");
const u = new URLSearchParams(location.search).get("u");

const badges = (p) => [
  p.role === "mod" ? el("span", { class: "badge mod" }, "Mod") : null,
  p.banned ? el("span", { class: "badge danger" }, "Banned") : null,
];

if (!u) await showList(); else await showPlayer(u);

async function showList() {
  document.title = "Players · " + document.title.split(" · ").pop();
  const snap = await getDocs(collection(db, "profiles"));
  const players = snap.docs.map((d) => ({ uid: d.id, ...d.data() }))
    .sort((a, b) => a.usernameLower.localeCompare(b.usernameLower));
  const search = el("input", { placeholder: "Look up a player…", autofocus: true });
  const list = el("div", { class: "player-list" });
  const render = () => {
    const q = search.value.trim().toLowerCase();
    const shown = players.filter((p) => p.usernameLower.includes(q));
    list.replaceChildren(...(shown.length ? shown.map((p) =>
      el("a", { class: "card player-row", href: `profile.html?u=${encodeURIComponent(p.username)}` },
        miniFig(p.avatar), el("strong", {}, p.username), ...badges(p),
        el("span", { class: "muted small spacer-left" }, "joined " + fmtDate(p.createdAt))))
      : [el("p", { class: "muted" }, "Nobody by that name.")]));
  };
  search.oninput = render;
  search.onkeydown = (e) => {
    if (e.key === "Enter") {
      const exact = players.find((p) => p.usernameLower === search.value.trim().toLowerCase());
      if (exact) location.href = `profile.html?u=${encodeURIComponent(exact.username)}`;
    }
  };
  main.replaceChildren(el("h1", {}, `Players (${players.length})`), search, list);
  render();
}

async function showPlayer(name) {
  const snap = await getDocs(query(collection(db, "profiles"), where("usernameLower", "==", name.toLowerCase())));
  if (snap.empty) {
    main.replaceChildren(el("h1", {}, "Player not found"),
      el("p", { class: "muted" }, `Nobody is called "${name}".`), el("a", { href: "profile.html" }, "← All players"));
    return;
  }
  const d = snap.docs[0];
  const p = normalizeProfile(d.id, d.data());
  const isSelf = p.uid === user.uid;
  document.title = `${p.username} · ${document.title.split(" · ").pop()}`;

  // Own page shows your removed games too; others only see live ones.
  const gq = isSelf
    ? query(collection(db, "games"), where("ownerUid", "==", p.uid))
    : query(collection(db, "games"), where("ownerUid", "==", p.uid), where("removed", "==", false));
  const games = (await getDocs(gq)).docs.map((g) => ({ id: g.id, ...g.data() }))
    .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
  const totalPlays = games.reduce((s, g) => s + (g.plays || 0), 0);

  const [shop, friends, status] = await Promise.all([
    loadShop(), listFriends(p.uid).catch(() => []), isSelf ? "self" : friendStatus(me, p.uid).catch(() => "none"),
  ]);
  const friendAct = (fn) => async () => { try { await fn(); location.reload(); } catch (err) { alert(err.message); } };
  const friendButton = {
    self: null,
    none: el("button", { onclick: friendAct(() => sendRequest(me, p)) }, "＋ Add friend"),
    sent: el("button", { class: "secondary", onclick: friendAct(() => cancelRequest(me, p.uid)) }, "Request sent (cancel)"),
    incoming: el("span", { class: "row" },
      el("button", { onclick: friendAct(() => acceptRequest(me, { from: p.uid, fromName: p.username })) }, "Accept friend request"),
      el("button", { class: "secondary", onclick: friendAct(() => declineRequest(me, p.uid)) }, "Decline")),
    friends: el("button", { class: "secondary", onclick: () => confirm(`Unfriend ${p.username}?`) && friendAct(() => unfriend(me, p.uid))() }, "✓ Friends"),
  }[status];
  const canvas = el("canvas", { class: "avatar-canvas" });
  const actions = el("div", { class: "row" },
    isSelf ? el("a", { class: "btn", href: "avatar.html" }, "Edit avatar") : null,
    friendButton,
    !isSelf ? el("button", { class: "secondary", onclick: () => submitReport(me, "user", p.uid, p.username) }, "Report") : null,
    me.role === "mod" && !isSelf && p.role !== "mod"
      ? el("button", {
        class: p.banned ? "" : "danger",
        onclick: async () => {
          if (!confirm(`${p.banned ? "Unban" : "Ban"} ${p.username}?`)) return;
          try { await banEverywhere(p.uid, !p.banned); location.reload(); } catch (err) { alert(err.message); }
        },
      }, p.banned ? "Unban" : "Ban")
      : null);

  fill(main, 
    el("a", { href: "profile.html", class: "small" }, "← All players"),
    el("div", { class: "profile-top" },
      el("div", { class: "card avatar-card" }, canvas),
      el("div", {},
        el("h1", {}, p.username, " ", ...badges(p)),
        el("p", { class: "muted" }, `Joined ${fmtDate(p.createdAt)} · ${games.length} games · ${totalPlays} total plays`),
        actions)),
    el("h2", {}, `Friends (${friends.length})`),
    friends.length
      ? el("div", { class: "row" }, ...friends.map((f) => el("a", { class: "chip", href: `profile.html?u=${encodeURIComponent(f.name)}` }, f.name)))
      : el("p", { class: "muted" }, "No friends yet."),
    el("h2", {}, isSelf ? "Your games" : `Games by ${p.username}`),
    el("div", { class: "grid" }, ...(games.length ? games.map((g) => gameCard(g, me)) : [el("p", { class: "muted" }, "No games yet.")])),
  );
  makePreview(canvas, p.avatar, { cosmetics: cosmeticsFor(p, shop) });
}
