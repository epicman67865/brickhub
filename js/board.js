// Teams, stats and the player list, in every game (with or without scripts).
//
// The script host decides who's on which team and what their stats are; everyone else is told.
// In the room: board/meta = JSON { teams, join, ff, cols, list } once scripts change something,
// board/p/{uid} = JSON { t: team id or "", s: { stat: value } }.
import { el } from "./common.js";
import { safeColor } from "./defaults.js";
import { cleanTeams, newId } from "./world.js";

const SEND_EVERY = 0.15;
export const MAX_STATS = 6;
const cleanStat = (n) => String(n).replace(/[^\p{L}\p{N} _\-!?'%$#]/gu, "").trim().slice(0, 16);

// onMyTeam(first): our own team changed. isPresent(uid). myName: our name.
export function createBoard({ room, game, me, myName, hudRoot, onMyTeam }) {
  let teams = cleanTeams(game.teams);
  let join = game.teamJoin || "smallest";      // "smallest", "none" or a team's id
  let friendlyFire = game.teamDamage !== false; // can teammates hurt each other?
  let cols = [];                                // stat columns, in order
  let listOn = game.playerList !== false;
  const entries = new Map();                    // uid → { t, s }
  let metaDirty = false, timer = 0, drawn = "", drawTimer = 1, myTeam;
  const dirty = new Set();
  let host = false, ready = !room, folk = [];   // folk: [{ uid, name }] everyone here

  const teamById = (id) => (id ? teams.find((t) => t.id === id) || null : null);
  const teamOf = (uid) => teamById(entries.get(uid)?.t);

  const declared = new Set(); // stats from showstats()
  if (room) {
    room.roomReady.then(() => { ready = true; });
    room.watchValue("board/meta", (v) => {
      if (host || typeof v !== "string") return;
      try {
        const m = JSON.parse(v);
        teams = cleanTeams(m.teams);
        join = String(m.join || "smallest");
        friendlyFire = m.ff !== false;
        cols = (Array.isArray(m.cols) ? m.cols : []).map(cleanStat).filter(Boolean).slice(0, MAX_STATS);
        listOn = m.list !== false;
        checkMine();
      } catch { /* ignore */ }
    });
    room.watchList("board/p", (uid, v) => {
      if (host && entries.has(uid)) return; // we decide
      try {
        const e = JSON.parse(v), s = {};
        for (const [k, x] of Object.entries(e.s || {}).slice(0, 20)) if (["number", "string", "boolean"].includes(typeof x)) s[cleanStat(k)] = typeof x === "string" ? x.slice(0, 30) : x;
        entries.set(uid, { t: typeof e.t === "string" ? e.t : "", s });
        if (uid === me) checkMine();
      } catch { /* ignore */ }
    }, (uid) => {
      if (host && room.isPresent(uid) && entries.has(uid)) { dirty.add(uid); return; } // (a short disconnect)
      entries.delete(uid);
    });
    room.removeOnLeave(`board/p/${me}`);
  }

  function checkMine() {
    const t = teamOf(me)?.id || "";
    if (t === myTeam || !entries.has(me)) return;
    const first = myTeam === undefined;
    myTeam = t;
    onMyTeam?.(first);
  }

  // ── For the script host ──
  const changed = []; // [uid, new team, old team] for "on teamchange"
  function entry(uid) {
    if (!entries.has(uid)) entries.set(uid, { t: "", s: {} });
    return entries.get(uid);
  }
  function setTeam(uid, team) {
    const e = entry(uid), old = teamById(e.t);
    if (e.t === (team?.id || "")) return;
    e.t = team?.id || "";
    dirty.add(uid);
    changed.push([uid, team || null, old]);
    if (uid === me) checkMine();
  }
  function setStat(uid, name, v) {
    const k = cleanStat(name), e = entry(uid);
    if (!k) return "Stat names need letters or numbers";
    if (v === null) delete e.s[k];
    else {
      if (!cols.includes(k)) {
        if (cols.length >= MAX_STATS) return `The player list can show at most ${MAX_STATS} stats`;
        cols.push(k);
        metaDirty = true;
      }
      if (e.s[k] === v) return null;
      e.s[k] = v;
    }
    dirty.add(uid);
    return null;
  }
  const getStat = (uid, name) => { const k = cleanStat(name), s = entries.get(uid)?.s; return s && k in s ? s[k] : declared.has(k) ? 0 : null; };
  function showStats(names) {
    const list = names.map(cleanStat).filter(Boolean).slice(0, MAX_STATS);
    declared.clear();
    for (const n of list) declared.add(n);
    cols = list;
    metaDirty = true;
  }
  function smallest() {
    let best = null, n = Infinity;
    for (const t of teams) {
      const c = folk.filter((p) => entries.get(p.uid)?.t === t.id).length;
      if (c < n) { n = c; best = t; }
    }
    return best;
  }
  function assignNew() {
    for (const p of folk) {
      if (entries.has(p.uid)) continue;
      const t = join === "none" ? null : teamById(join) || smallest();
      entries.set(p.uid, { t: t?.id || "", s: {} });
      dirty.add(p.uid);
      if (p.uid === me) checkMine();
    }
    // Stats from showstats() start at 0 for everyone.
    if (declared.size) for (const p of folk) { const s = entry(p.uid).s; for (const k of declared) if (!(k in s)) { s[k] = 0; dirty.add(p.uid); } }
  }
  function flush() {
    if (!room) { metaDirty = false; dirty.clear(); return; }
    const out = {};
    if (metaDirty) out["board/meta"] = JSON.stringify({ teams, join, ff: friendlyFire, cols, list: listOn });
    for (const uid of dirty) if (room.isPresent(uid)) out[`board/p/${uid}`] = JSON.stringify(entries.get(uid) || { t: "", s: {} });
    metaDirty = false;
    dirty.clear();
    if (Object.keys(out).length) room.write(out);
  }

  // ── The list on screen ──
  const box = el("div", { class: "player-list" });
  let open = true;
  hudRoot.append(box);
  const listen = new AbortController();
  addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || e.ctrlKey || e.altKey || e.target.closest?.("textarea, input, dialog")) return;
    e.preventDefault();
    open = !open;
    drawTimer = 1;
  }, { signal: listen.signal });
  const show = (v) => (v == null ? "" : typeof v === "number" ? (Number.isInteger(v) ? v.toLocaleString("en-US") : String(Math.round(v * 100) / 100)) : v === true ? "✓" : v === false ? "✗" : v);
  function draw() {
    const rows = folk.map((p) => ({ ...p, t: teamOf(p.uid)?.id || "", s: entries.get(p.uid)?.s || {} }));
    const key = JSON.stringify([open, listOn, teams, cols, rows]);
    if (key === drawn) return;
    drawn = key;
    box.hidden = !open || !listOn;
    if (box.hidden) return;
    const val = (r) => { const v = r.s[cols[0]]; return typeof v === "number" ? v : -Infinity; };
    rows.sort((a, b) => (cols.length ? val(b) - val(a) || 0 : 0) || a.name.localeCompare(b.name));
    const line = (r) => el("div", { class: "pl-row" + (r.uid === me ? " me" : "") },
      el("span", { class: "pl-name" }, r.name), ...cols.map((c) => el("span", { class: "pl-stat" }, show(r.s[c]))));
    const kids = [el("div", { class: "pl-row pl-head" }, el("span", { class: "pl-name" }, `Players (${rows.length})`), ...cols.map((c) => el("span", { class: "pl-stat" }, c)))];
    for (const t of teams) {
      const mine = rows.filter((r) => r.t === t.id);
      kids.push(el("div", { class: "pl-team", style: `background:${t.color}; color:${dark(t.color) ? "#fff" : "#111"}` }, el("span", {}, t.name), el("span", {}, mine.length)), ...mine.map(line));
    }
    const rest = rows.filter((r) => !r.t);
    if (teams.length && rest.length) kids.push(el("div", { class: "pl-team pl-none" }, el("span", {}, "No team"), el("span", {}, rest.length)));
    kids.push(...rest.map(line));
    box.style.setProperty("--cols", cols.length);
    box.replaceChildren(...kids);
  }

  // people: everyone else here, [{ uid, name }].
  function update(dt, isHost, people) {
    if (isHost && !host) for (const uid of entries.keys()) dirty.add(uid);
    host = isHost;
    folk = [{ uid: me, name: myName }, ...people];
    if (host && ready) {
      assignNew();
      for (const uid of [...entries.keys()]) if (uid !== me && !folk.some((p) => p.uid === uid) && !(room && room.isPresent(uid))) { entries.delete(uid); room?.write({ [`board/p/${uid}`]: null }); }
      if ((timer += dt) > SEND_EVERY) { timer = 0; flush(); }
    }
    if ((drawTimer += dt) > 0.25) {
      drawTimer = 0;
      draw();
      room?.setTagColors((uid) => teamOf(uid)?.color || "");
    }
  }

  return {
    update, teamOf, teamById, setTeam, setStat, getStat, showStats, box,
    statNames: (uid) => Object.keys(entries.get(uid)?.s || {}),
    get teams() { return teams; },
    takeChanges: () => changed.splice(0),
    // Damage from a teammate only counts if the game allows it.
    canHurt: (uid) => friendlyFire || uid === me || !teamOf(me) || teamOf(uid) !== teamOf(me),
    addTeam(name, color) {
      const old = teams.find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (old) { if (color) old.color = color; metaDirty = true; return old; }
      if (teams.length >= 20) return null;
      const t = { id: newId(), name, color: color || "#888888" };
      teams.push(t);
      metaDirty = true;
      return t;
    },
    removeTeam(t) {
      for (const [uid, e] of entries) if (e.t === t.id) setTeam(uid, null);
      teams = teams.filter((x) => x !== t);
      if (join === t.id) join = "smallest";
      metaDirty = true;
    },
    editTeam(t, props) { Object.assign(t, props); metaDirty = true; },
    get join() { return join; }, set join(v) { join = v; metaDirty = true; },
    get friendlyFire() { return friendlyFire; }, set friendlyFire(v) { friendlyFire = v; metaDirty = true; },
    get listOn() { return listOn; }, set listOn(v) { listOn = v; metaDirty = true; },
    dispose() { listen.abort(); box.remove(); },
  };
}
const dark = (c) => { const n = parseInt(safeColor(c).slice(1), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 < 150; };
