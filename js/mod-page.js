// Mod tools. The buttons only work because firestore.rules lets mods do these exact things.
import { banEverywhere } from "./realtime.js";
import {
  initPage, db, $, el, collection, getDocs, doc, deleteDoc, fmtDate, toMs,  setRemoved,
} from "./common.js";

const { profile: me } = await initPage();
const main = $("main");

if (me.role !== "mod") {
  main.replaceChildren(el("h1", {}, "Mods only"), el("p", { class: "muted" }, "You don't have access to this page."));
} else {
  const tabs = { reports: showReports, users: showUsers, games: showGames };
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
    target.replaceChildren(table(["Player", "Role", "Joined", "Status", ""], users.map((u) => [
      el("a", { href: `profile.html?u=${encodeURIComponent(u.username)}` }, u.username),
      u.role,
      fmtDate(u.createdAt),
      u.banned ? el("span", { class: "badge danger" }, "Banned") : "OK",
      u.role === "mod" ? el("span", { class: "muted small" }, "—")
        : el("button", {
          class: u.banned ? "small" : "danger small",
          onclick: act(() => banEverywhere(u.uid, !u.banned), redraw, `${u.banned ? "Unban" : "Ban"} ${u.username}?`),
        }, u.banned ? "Unban" : "Ban"),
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

function table(headers, rows) {
  return el("table", {},
    el("thead", {}, el("tr", {}, ...headers.map((h) => el("th", {}, h)))),
    el("tbody", {}, ...rows.map((cells) => el("tr", {}, ...cells.map((c) => el("td", {}, c))))));
}
