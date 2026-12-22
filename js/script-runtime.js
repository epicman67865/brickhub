// Runs a game's scripts while playing (in the real game and in the editor's play-test).
//
// Multiplayer: one player is the "script host" (whoever has been in the game longest). Only the
// host runs script code. Everyone else tells the host what they did (touched a part, clicked,
// won, died, chatted), and the host sends back what should happen: part changes go to everyone
// (and are saved in the room for people who join later), player effects go to that player.
// If the host leaves, the next player takes over and the scripts start again from the top.
import * as THREE from "three";
import { parse, Interpreter, Native, Host, BTable, Yield, ScriptError, toStr, typeName, asVec, makeVec, collectEvents } from "./script-lang.js";
import { EVENTS, FUNCTIONS } from "./script-api.js";
import { applyPart, cleanName, cleanPart, quatAngles, anglesQuat, partAngles, KINDS, SHAPES, MATERIALS, distToPart, cleanNpc, NPC_COLORS } from "./world.js";
import { createScriptWorld } from "./script-world.js";
import { safeColor, COLOR_NAMES } from "./defaults.js";
import { createBoard } from "./board.js";
import { createNpcs, MAX_NPCS } from "./npc.js";
import { createNpcActions } from "./npc-act.js";
import { HAT_MODELS, FACE_MODELS } from "./cosmetics.js";
import { createScriptUi, PLACES } from "./script-ui.js";
import { createSaves, MAX_KEYS, MAX_VALUE, MAX_TOTAL } from "./saves.js";
import { play, SOUND_NAMES, LOOP_NAMES } from "./sounds.js";
import { TOOLS } from "./tools.js";
import { el } from "./common.js";

const MAX_THREADS = 1000;
const MAX_CLONES_PER_SECOND = 500;
const CLICK_RANGE = 40;
const SEND_EVERY = 0.1; // seconds between batches of part changes

// rewards: { name: amount } (from the game's settings); rewardsOn: the game's owner is a mod.
// onReward(name, amount): give us that reward (claimed for real in the game, previewed in play-test).
export function createScriptRuntime({ game, scene, physics, player, tools, camera, canvas, hudRoot, myName = "You", onOutput, sync = null, room = null, ownerUid = null,
  rewards = {}, rewardsOn = false, onReward = null, saveStore = null, saveBackup = "bh-saves", shop = null }) {
  const me = room ? room.uid : "local";
  const start = performance.now() / 1000;
  const now = () => performance.now() / 1000 - start;
  let isHost = !room; // offline / play-test: always
  let running = false;

  // Output: shown here; if we're the host and the game's owner is someone else, sent to them too.
  let outBudget = 10;
  const output = (kind, text, script = null, line = 0) => {
    const o = { kind, text, script: script?.name || null, line };
    onOutput?.(o);
    if (room && isHost && ownerUid && ownerUid !== me && room.isPresent(ownerUid) && outBudget > 0) {
      outBudget--;
      room.sendCommand(ownerUid, "out", [kind, String(text).slice(0, 250), o.script, line]);
    }
  };

  // ── Parsed scripts (everyone parses: clients need to know which parts react to touch/click) ──
  const scripts = [];
  for (const s of game.scripts || []) {
    const script = { ...s, handlers: {}, globals: null };
    if (s.missing) { script.chunk = null; script.events = new Set(); scripts.push(script); continue; }
    try { script.chunk = parse(s.source); } catch (e) {
      script.chunk = null;
      script.parseError = e;
    }
    script.events = script.chunk ? new Set(collectEvents(script.chunk).map((x) => x.event)) : new Set();
    scripts.push(script);
  }
  const partsWith = (...events) => new Set(scripts.filter((s) => s.parent && events.some((e) => s.events.has(e))).map((s) => s.parent));
  const touchers = partsWith("touch", "untouch");
  const clickable = partsWith("click");
  const allCode = scripts.map((s) => (s.chunk ? s.source : "")).join("\n");

  // ── Parts as scripts see them ──
  const byId = { get: (id) => physics.partById(id) };
  const inSet = (set, lp) => !!lp && set.has(lp.root || lp.id); // clones react like what they were cloned from
  const freeData = new Map(); // part or player id → its own table (part.data, player.data)
  function dataOf(id) {
    if (!freeData.has(id)) freeData.set(id, new BTable());
    return freeData.get(id);
  }
  const partHosts = new Map();
  function partHost(lp) {
    if (!lp) return null;
    let h = partHosts.get(lp.id);
    if (!h) {
      h = new Host("part", (k) => partGet(lp, k), (k, v) => partSet(lp, k, v), lp.id);
      partHosts.set(lp.id, h);
    }
    return h;
  }
  function partGet(p, k) {
    switch (k) {
      case "name": return p.name || "";
      case "color": return p.color;
      case "transparency": return p.transparency || 0;
      case "collide": return p.collide !== false;
      case "anchored": return p.anchored !== false;
      case "position": return makeVec(p.pos.map(r3));
      case "size": return makeVec(p.size.map(r3));
      case "rotation": return makeVec(quatAngles(p.wq));
      case "exists": return !p.gone && !p.entry.removed;
      case "data": return dataOf(p.id);
      case "welded": return p.entry.members.length > 1;
      case "attached": return BTable.list(p.entry.members.filter((m) => m !== p).map(partHost));
      case "group": return world.groupName(p);
      case "material": return p.material;
      case "team": return p.kind === "spawn" ? teamHost(board.teamById(p.team)) : undefined;
      case "kind": return p.kind;
      case "shape": return p.shape;
      case "velocity": return makeVec(p.entry.type === "dynamic" && !p.entry.removed ? physics.getVel(p.entry).toArray().map(r3) : [0, 0, 0]);
      case "rotvelocity": return makeVec(p.entry.type === "dynamic" && !p.entry.removed ? physics.getAngVel(p.entry).toArray().map((n) => r3(n * DEG)) : [0, 0, 0]);
      case "forward": return makeVec(physics.dirOf(p, 2).toArray().map(r3));
      case "right": return makeVec(physics.dirOf(p, 0).toArray().map((n) => r3(-n)));
      case "up": return makeVec(physics.dirOf(p, 1).toArray().map(r3));
      case "upright": return !!p.entry.upright;
      // Seats
      case "throttle": return p.kind === "seat" ? seatInputOf(p.id).throttle : undefined;
      case "steer": return p.kind === "seat" ? seatInputOf(p.id).steer : undefined;
      case "driver": { if (p.kind !== "seat") return undefined; const u = seatInputOf(p.id).uid; return bodyHost(u); }
      default: return undefined;
    }
  }
  // Loose things: the script host simulates whatever a script drives (so it can steer it).
  function looseEntry(p, what) {
    const e = p.entry;
    if (e.removed) throw new ScriptError(`That part is gone (fell out of the world)`);
    if (e.type !== "dynamic") throw new ScriptError(`${what} only works on loose parts. Set anchored = false first (or weld it to a loose part).`);
    if (sync && sync.ownerOf(e.netId) !== me) sync.claim(e, true);
    return e;
  }
  // Change the look without moving it (physics owns where it is).
  function restyle(p) {
    const m = p.mesh;
    if (!m) return;
    const pos = m.position.clone(), q = m.quaternion.clone();
    applyPart(m, p);
    m.position.copy(pos);
    m.quaternion.copy(q);
  }
  // Put a part somewhere and/or turn it (null = leave as it is), and let everyone know.
  function place(p, to, quat) {
    if (p.gone || p.entry.removed) return;
    if (p.entry.type === "dynamic" && sync && sync.ownerOf(p.entry.netId) !== me) sync.claim(p.entry, true); // loose: object sync tells everyone
    const made = physics.movePart(p, to, quat);
    sync?.adopt(made);
    if (p.entry.type !== "dynamic") queuePose(p, !!to, !!quat);
  }
  function queuePose(p, pos, rot) {
    if (pos) queue(p, { px: r3(p.pos[0]), py: r3(p.pos[1]), pz: r3(p.pos[2]) });
    if (rot) { const a = quatAngles(p.wq); queue(p, { rx: a[0], ry: a[1], rz: a[2] }); }
  }
  function setSize(p, s) {
    s = s.map((n) => Math.max(0.2, Math.min(2048, n)));
    if (p.shape === "ball") s = [s[0], s[0], s[0]];
    if (p.shape === "cylinder") s = [s[0], s[1], s[0]];
    physics.resizePart(p, s);
    restyle(p);
    queue(p, { sx: r3(s[0]), sy: r3(s[1]), sz: r3(s[2]) });
  }
  function needColor(v, what = "a color") {
    const name = String(need(v, "string", what)).toLowerCase();
    const c = Object.hasOwn(COLOR_NAMES, name.replace(/[ _-]/g, "")) ? COLOR_NAMES[name.replace(/[ _-]/g, "")] : safeColor(name, null);
    if (!c) throw new ScriptError(`"${toStr(v)}" isn't a color. Use a name like "red", "#ff0000" or rgb(255, 0, 0)`);
    return c;
  }
  // Part changes the host has made since the last send: id → { c, tr, co, an, n, px.., sx.. }.
  const outgoing = {};
  const queue = (p, props) => { if (room) Object.assign(outgoing[p.id] ||= {}, props); };
  function partSet(p, k, v) {
    if (p.gone && k in PART_SETTABLE) return true; // destroyed: nothing left to change
    switch (k) {
      case "name": p.name = cleanName(String(need(v, "string", "a part's name"))); queue(p, { n: p.name }); return true;
      case "team": {
        if (p.kind !== "spawn") throw new ScriptError("Only spawn points have a team");
        const t = v == null ? null : needTeam(v, "team");
        p.team = t?.id; queue(p, { tm: t?.id || "" }); return true;
      }
      case "color": { const c = needColor(v); p.color = c; restyle(p); queue(p, { c }); return true; }
      case "transparency": p.transparency = clamp01(need(v, "number", "transparency")); restyle(p); queue(p, { tr: r3(p.transparency) }); return true;
      case "collide": physics.setCollide(p, !!need(v, "boolean", "collide")); restyle(p); queue(p, { co: p.collide }); return true;
      case "anchored": {
        const on = !!need(v, "boolean", "anchored");
        { const made = physics.setAnchored(p, on); sync?.adopt(made); }
        queue(p, { an: on });
        if (p.entry.type === "fixed" && !p.entry.removed) queuePose(p, true, true); // it stops right here for everyone
        return true;
      }
      case "position": place(p, needVec(v, "position"), null); return true;
      case "rotation": place(p, null, anglesQuat(needVec(v, "rotation"))); return true;
      case "velocity": physics.setVel(looseEntry(p, "velocity"), needVec(v, "velocity")); return true;
      case "rotvelocity": physics.setAngVel(looseEntry(p, "rotvelocity"), needVec(v, "rotvelocity").map((n) => n / DEG)); return true;
      case "upright": physics.setUpright(looseEntry(p, "upright"), !!need(v, "boolean", "upright")); return true;
      case "size": setSize(p, needVec(v, "size")); return true;
      default: return false;
    }
  }

  // ── Players as scripts see them ──
  let peopleNow = new Map(); // uid → room.people() entry (other players)
  const speeds = new Map(), jumps = new Map(); // what we told other players (scripts can read them back)
  const playerHosts = new Map();
  function playerHost(uid) {
    let h = playerHosts.get(uid);
    if (h) return h;
    const self = uid === me;
    h = new Host("player", (k) => {
      if (k === "data") return dataOf(uid);
      if (k === "kind") return "player";
      if (k === "exists") return uid === me || peopleNow.has(uid);
      if (k === "team") return teamHost(board.teamOf(uid));
      if (k === "stats") return statsOf(uid);
      if (self) {
        switch (k) {
          case "name": return myName;
          case "health": return Math.ceil(tools.hp);
          case "speed": return player.walkSpeed;
          case "jump": return player.jumpPower;
          case "position": return makeVec(player.pos.toArray().map(r3));
          case "tool": return tools.scriptApi.tool;
          case "seated": return player.seated;
          case "alive": return !tools.scriptApi.dead;
          default: return undefined;
        }
      }
      const r = peopleNow.get(uid);
      switch (k) {
        case "name": return r?.name ?? h.lastName ?? "";
        case "health": return r ? Math.ceil(r.hp) : 0;
        case "speed": return speeds.get(uid) ?? 16;
        case "jump": return jumps.get(uid) ?? 50;
        case "position": return r ? makeVec(r.pos.toArray().map(r3)) : null;
        case "tool": return r?.tool || null;
        case "seated": return !!r?.seated;
        case "alive": return !!r && !r.dead;
        default: return undefined;
      }
    }, (k, v) => {
      switch (k) {
        case "health": act(uid, "sethp", [need(v, "number", "health")]); return true;
        case "speed": { const n = need(v, "number", "speed"); speeds.set(uid, n); act(uid, "speed", [n]); return true; }
        case "jump": { const n = need(v, "number", "jump"); jumps.set(uid, n); act(uid, "jump", [n]); return true; }
        case "position": act(uid, "tp", needVec(v, "position")); return true;
        case "team": board.setTeam(uid, v == null ? null : needTeam(v, "team")); return true;
        default: return false;
      }
    }, uid);
    playerHosts.set(uid, h);
    return h;
  }
  // Do something to a player: right here if it's us, otherwise tell their game.
  function act(uid, c, args) {
    if (uid === me) applyCommand(c, args);
    else if (room && peopleNow.has(uid)) room.sendCommand(uid, c, args);
  }
  // Something the script host asked our game to do to us (or to everyone).
  function applyCommand(c, args, from = me) {
    const n = (i, d = 0) => (typeof args[i] === "number" && Number.isFinite(args[i]) ? args[i] : d);
    const api = tools.scriptApi;
    switch (c) {
      case "kill": api.kill(creditArg(args[0], args[1])); break;
      case "damage": api.damage(n(0), creditArg(args[1], args[2]), /^[a-z]{1,12}$/.test(args[3]) ? args[3] : "script"); break;
      case "npcsay": npcs.say(String(args[0]), String(args[1] ?? "")); break;
      case "snd": {
        const h = typeof args[1] === "number" ? ui.hear([n(1), n(2), n(3)], n(4, 1)) : { volume: n(4, 1), pan: 0 };
        play(String(args[0]), { volume: h.volume, pan: h.pan, pitch: n(5, 1) });
        break;
      }
      case "heal": api.heal(n(0)); break;
      case "sethp": api.setHealth(n(0, 100)); break;
      case "win": player.win(); break;
      case "respawn": if (!api.dead) player.respawn(); break;
      case "tp": player.teleport(n(0), n(1), n(2)); break;
      case "give": if (TOOLS[args[0]]) api.give(args[0]); break;
      case "take": api.take(TOOLS[args[0]] ? args[0] : null); break;
      case "speed": player.walkSpeed = n(0, 16); break;
      case "jump": player.jumpPower = n(0, 50); break;
      case "msg": showMessage(String(args[0] ?? ""), n(1, 3)); break;
      case "boom": if (from !== me) tools.explosions?.explode(new THREE.Vector3(n(0), n(1), n(2)), { by: "game", name: "An explosion", weapon: "blast", welds: Array.isArray(args[3]) ? args[3].map(String).filter((id) => /^[a-z0-9]{1,20}$/.test(id)) : [], credit: creditArg(args[4], args[5]) }); break;
      case "reward": {
        const name = String(args[0] ?? "");
        if (Number.isInteger(rewards[name])) onReward?.(name, rewards[name]);
        break;
      }
      case "out": onOutput?.({ kind: args[0] === "error" ? "error" : "print", text: String(args[1] ?? ""), script: typeof args[2] === "string" ? args[2] : null, line: n(3) }); break;
    }
  }
  // Players and NPCs both have health: gives { npc } or { uid }.
  function needBody(v, fn) {
    if (v instanceof Host && v.kind === "npc") return { npc: needNpc(v, fn) };
    if (!isPlayer(v)) throw new ScriptError(`${fn}() needs a player or NPC first, but got ${typeName(v)}`);
    return { uid: v.id };
  }
  const isPlayer = (v) => v instanceof Host && v.kind === "player";
  function needPlayer(v, fn) {
    if (!isPlayer(v)) throw new ScriptError(`${fn}() needs a player first, but got ${typeName(v)}`);
    return v.id;
  }
  function needPart(v, fn) {
    if (!(v instanceof Host && v.kind === "part")) throw new ScriptError(`${fn}() needs a part, but got ${typeName(v)}`);
    const lp = byId.get(v.id);
    if (!lp) throw new ScriptError(`${fn}(): that part was destroyed`);
    return lp;
  }
  function need(v, type, what) {
    if (typeof v !== type) throw new ScriptError(`${what} must be ${type === "number" ? "a number" : type === "boolean" ? "true or false" : "text"}, not ${typeName(v)}`);
    if (type === "number" && !Number.isFinite(v)) throw new ScriptError(`${what} must be a real number`);
    return v;
  }
  function needVec(v, what) {
    const a = asVec(v);
    if (!a || !a.every(Number.isFinite)) throw new ScriptError(`${what} must be a vector, like vector(0, 10, 0)`);
    return a;
  }
  function feetOf(uid) {
    if (uid === me) return player.pos.toArray();
    const r = peopleNow.get(uid);
    return r ? r.pos.toArray() : null;
  }
  // Where something is: a part, a player (their middle) or a vector.
  function whereOf(v, fn) {
    if (v instanceof Host && v.kind === "part") return [...needPart(v, fn).pos];
    if (isPlayer(v)) {
      const f = feetOf(v.id);
      if (!f) throw new ScriptError(`${fn}(): that player has left`);
      return [f[0], f[1] + 2.6, f[2]];
    }
    if (v instanceof Host && v.kind === "npc") { const n = needNpc(v, fn); return [n.pos.x, n.pos.y + 2.6, n.pos.z]; }
    const a = asVec(v);
    if (a) return a;
    throw new ScriptError(`${fn}() needs a part, a player, an NPC or a vector, but got ${typeName(v)}`);
  }
  const num = (v, fn, what = "number") => {
    if (typeof v !== "number" || !Number.isFinite(v)) throw new ScriptError(`${fn}() needs a ${what}, but got ${typeName(v)}`);
    return v;
  };

  // ── On-screen messages ──
  const msgBox = el("div", { class: "script-msg" });
  hudRoot.append(msgBox);
  let msgTimer = null;
  function showMessage(text, seconds) {
    msgBox.textContent = String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").slice(0, 300);
    msgBox.classList.add("show");
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => msgBox.classList.remove("show"), Math.max(0.5, Math.min(60, seconds)) * 1000);
  }

  // ── Teams, stats and the player list ──
  const board = createBoard({
    room, game, me, myName, hudRoot,
    onMyTeam: (first) => {
      const t = board.teamOf(me);
      if (first && !t) return;
      player.clearCheckpoint(); // each team starts from its own spawn points
      if (first && physics.live.some((p) => p.kind === "spawn" && p.team === t.id) && !tools.scriptApi.dead) player.respawn();
    },
  });
  player.spawnFor = () => {
    const all = physics.live.filter((p) => p.kind === "spawn" && !p.gone && !p.entry.removed), t = board.teamOf(me);
    const own = t ? all.filter((p) => p.team === t.id) : [];
    return own.length ? own[Math.floor(Math.random() * own.length)] : all.find((p) => !board.teamById(p.team)) || null;
  };
  const teamHosts = new Map();
  function teamHost(t) {
    if (!t) return null;
    let h = teamHosts.get(t.id);
    if (h) return h;
    const id = t.id, now_ = () => board.teamById(id) || t;
    h = new Host("team", (k) => {
      switch (k) {
        case "name": return now_().name;
        case "color": return now_().color;
        case "players": return BTable.list(everyone().filter((u) => board.teamOf(u)?.id === id).map(playerHost));
        case "size": return everyone().filter((u) => board.teamOf(u)?.id === id).length;
        case "autojoin": return board.join === id;
        case "exists": return !!board.teamById(id);
        case "data": return dataOf(`team ${id}`);
        default: return undefined;
      }
    }, (k, v) => {
      switch (k) {
        case "name": board.editTeam(now_(), { name: cleanName(String(need(v, "string", "a team's name"))) || "Team" }); return true;
        case "color": board.editTeam(now_(), { color: needColor(v) }); return true;
        case "autojoin": if (need(v, "boolean", "autojoin")) board.join = id; else if (board.join === id) board.join = "smallest"; return true;
        default: return false;
      }
    }, id);
    h.text = () => now_().name;
    teamHosts.set(id, h);
    return h;
  }
  const everyone = () => [me, ...peopleNow.keys()];
  function needTeam(v, fn) {
    if (v instanceof Host && v.kind === "team") { const t = board.teamById(v.id); if (!t) throw new ScriptError("That team was removed"); return t; }
    if (typeof v !== "string") throw new ScriptError(`${fn} needs a team or a team's name, but got ${typeName(v)}`);
    const t = board.teams.find((x) => x.name.toLowerCase() === v.toLowerCase());
    if (!t) throw new ScriptError(`There's no team called "${v}". ${board.teams.length ? `Teams: ${board.teams.map((x) => `"${x.name}"`).join(", ")}` : "Add teams in Game settings, or with newteam()."}`);
    return t;
  }
  const statTables = new Map();
  function statsOf(uid) {
    if (!statTables.has(uid)) statTables.set(uid, new StatTable(board, uid));
    return statTables.get(uid);
  }
  const gameHost = new Host("game", (k) => {
    switch (k) {
      case "jointeam": return board.join === "smallest" ? "smallest" : board.join === "none" ? null : teamHost(board.teamById(board.join));
      case "friendlyfire": return board.friendlyFire;
      case "playerlist": return board.listOn;
      default: return undefined;
    }
  }, (k, v) => {
    switch (k) {
      case "jointeam": board.join = v == null ? "none" : v === "smallest" ? "smallest" : needTeam(v, "jointeam").id; return true;
      case "friendlyfire": board.friendlyFire = need(v, "boolean", "friendlyfire"); return true;
      case "playerlist": board.listOn = need(v, "boolean", "playerlist"); return true;
      default: return false;
    }
  });

  // ── Saves ──
  const saves = createSaves({
    room, me, store: saveStore, backup: saveBackup, enabled: !!saveStore && /\b(save|load)\s*\(/.test(allCode),
    onError: (text) => output("error", text),
  });
  // Plain values ↔ JSON. Lists stay lists; other tables become { "$": [[key, value], ...] }.
  function pack(v, depth = 0) {
    if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return v;
    if (!(v instanceof BTable)) throw new ScriptError(`Can't save a ${typeName(v)}. You can save numbers, text, true/false, and tables of those.`);
    if (depth > 8) throw new ScriptError("That table is too deep to save (does it contain itself?)");
    const n = v.length;
    if (n === v.map.size) return Array.from({ length: n }, (_, i) => pack(v.get(i + 1), depth + 1));
    return { $: [...v.map].map(([k, x]) => { if (typeof k !== "string" && typeof k !== "number") throw new ScriptError("Saved tables can only use text or numbers as keys"); return [k, pack(x, depth + 1)]; }) };
  }
  function unpack(j, depth = 0) {
    if (typeof j === "number" || typeof j === "string" || typeof j === "boolean") return j;
    if (!j || typeof j !== "object" || depth > 10) return null;
    if (Array.isArray(j)) return BTable.list(j.map((x) => unpack(x, depth + 1)));
    const t = new BTable();
    for (const e of Array.isArray(j.$) ? j.$ : []) if (Array.isArray(e) && (typeof e[0] === "string" || typeof e[0] === "number")) { const x = unpack(e[1], depth + 1); if (x !== null) t.map.set(e[0], x); }
    return t;
  }
  function saveKey(k) {
    k = String(need(k, "string", "the name to save under"));
    if (!/^[A-Za-z0-9_ -]{1,30}$/.test(k)) throw new ScriptError("Save names can use letters, numbers, spaces, - and _ (up to 30)");
    return k;
  }
  // Wait until a player's saves have arrived, then go on.
  function withBox(uid, fn, then) {
    const who = playerHost(uid).get("name"), since = now();
    const settled = () => {
      const b = saves.box(uid);
      if (uid !== me && !peopleNow.has(uid)) throw new ScriptError(`${fn}(): ${who || "that player"} left`);
      if (b?.failed || (!b && now() - since > 20)) throw new ScriptError(`${fn}(): couldn't read ${who}'s saves. (Are the newest Firebase rules published?)`);
      return !!b?.ready;
    };
    return settled() ? then(saves.box(uid)) : new Yield(0, settled, () => then(saves.box(uid)));
  }

  // ── Things on the screen ──
  const ui = createScriptUi({
    room, me, hudRoot, camera, partById: (id) => physics.partById(id), myTeamId: () => board.teamOf(me)?.id || "",
    onPress: (id) => local("press", null, id),
  });
  const uiInfo = new Map(); // id → { host, script, who, onpress, ondone, ended }
  const UI_KINDS = { text: 1, button: 1, bar: 1, timer: 1, sound: 1 };
  function audience(v) {
    if (v == null) return null;
    if (isPlayer(v)) return [v.id];
    if (isNpc(v)) return []; // NPCs have no screen: nobody sees it (so vehicle scripts also work with an NPC driving)
    if (v instanceof BTable) return [...v.map.values()].filter((p) => !isNpc(p)).map((p) => needPlayer(p, "player list"));
    return needTeam(v, "player").id;
  }
  function uiHost(id) {
    const info = uiInfo.get(id);
    if (info.host) return info.host;
    const rec = () => ui.recs.get(id);
    const only = (kind, k) => { if (rec().k !== kind) throw new ScriptError(`A ${rec().k} doesn't have "${k}"`); };
    const fnOrNil = (v, k) => { if (v != null && typeName(v) !== "function") throw new ScriptError(`${k} must be a function`); return v; };
    const range = (v, k, lo, hi) => Math.max(lo, Math.min(hi, need(v, "number", k)));
    return (info.host = new Host(rec().k, (k) => {
      const q = rec();
      if (k === "exists") return !!q;
      if (k === "data") return dataOf(id);
      if (!q) return null;
      switch (k) {
        case "text": return q.txt ?? "";
        case "color": return q.c ?? (q.k === "bar" ? "#3fb950" : "#ffffff");
        case "background": return q.bg ?? null;
        case "textsize": return q.ts ?? 18;
        case "width": return q.w ?? null;
        case "height": return q.h ?? null;
        case "visible": case "playing": return !q.hide;
        case "player": return info.who ?? null;
        case "position": return Array.isArray(q.at) ? makeVec([...q.at, 0]) : q.at;
        case "order": return q.o ?? 0;
        case "value": return q.k === "bar" ? q.v : undefined;
        case "max": return q.k === "bar" ? q.m : undefined;
        case "seconds": return q.k === "timer" ? r3(ui.leftOf(q)) : undefined;
        case "running": return q.k === "timer" ? q.end != null : undefined;
        case "onpress": return q.k === "button" ? info.onpress ?? null : undefined;
        case "ondone": return q.k === "timer" ? info.ondone ?? null : undefined;
        case "sound": return q.k === "sound" ? q.n : undefined;
        case "volume": return q.k === "sound" ? q.vol ?? 1 : undefined;
        case "pitch": return q.k === "sound" ? q.pit ?? 1 : undefined;
        case "part": return q.k === "sound" ? partHost(byId.get(q.p)) : undefined;
        default: return undefined;
      }
    }, (k, v) => {
      const q = rec();
      if (k === "data" || k === "exists") return false;
      if (!q) return true; // destroyed: nothing left to change
      const before = JSON.stringify(q);
      switch (k) {
        case "text": q.txt = (v instanceof Host && v.text ? v.text() : toStr(v ?? "")).slice(0, 500); break;
        case "color": q.c = needColor(v); break;
        case "background": q.bg = v == null || v === "none" ? "none" : needColor(v); break;
        case "textsize": q.ts = range(v, k, 8, 96); break;
        case "width": q.w = range(v, k, 10, 1200); break;
        case "height": q.h = range(v, k, 6, 800); break;
        case "visible": case "playing": q.hide = !need(v, "boolean", k); break;
        case "player": q.to = audience(v); info.who = v ?? null; break;
        case "position": {
          const a = v instanceof BTable ? [v.get("x"), v.get("y")] : null;
          if (a && a.every((n) => typeof n === "number")) q.at = a.map((n) => Math.max(0, Math.min(100, n)));
          else q.at = oneOf(typeof v === "string" ? v.toLowerCase().replace(/[ _-]/g, "") : v, PLACES, "place on the screen");
          break;
        }
        case "x": case "y": { const a = Array.isArray(q.at) ? q.at : [50, 50]; a[k === "x" ? 0 : 1] = range(v, k, 0, 100); q.at = [...a]; break; }
        case "order": q.o = range(v, k, -1000, 1000); break;
        case "value": only("bar", k); q.v = need(v, "number", k); break;
        case "max": only("bar", k); q.m = Math.max(0.0001, need(v, "number", k)); break;
        case "seconds": only("timer", k); { const n = range(v, k, 0, 360000), going = q.end != null || info.ended; if (going) { q.end = r3(ui.clock() + n); delete q.left; } else q.left = n; info.ended = false; } break;
        case "running": only("timer", k); {
          const left = ui.leftOf(q);
          if (need(v, "boolean", k)) { q.end = r3(ui.clock() + left); delete q.left; } else { q.left = r3(left); delete q.end; }
          info.ended = false;
        } break;
        case "onpress": only("button", k); info.onpress = fnOrNil(v, k); break;
        case "ondone": only("timer", k); info.ondone = fnOrNil(v, k); break;
        case "sound": only("sound", k); q.n = oneOf(v, LOOP_NAMES, "looping sound"); break;
        case "volume": only("sound", k); q.vol = range(v, k, 0, 2); break;
        case "pitch": only("sound", k); q.pit = range(v, k, 0.25, 4); break;
        case "part": only("sound", k); if (v == null) delete q.p; else q.p = needPart(v, "newsound").id; break;
        default: return false;
      }
      if (JSON.stringify(q) !== before) ui.change(id);
      return true;
    }, id));
  }
  function newUi(rec, t, ctx, what) {
    if (t != null && !(t instanceof BTable)) throw new ScriptError(`${what}() needs settings in curly brackets, like ${what}({ ${rec.k === "sound" ? 'sound = "engine"' : 'text = "Hello"'} })`);
    if (ui.full()) throw new ScriptError(`There can be ${ui.max} things on screen at once. Destroy some first.`);
    const id = ui.add(rec);
    uiInfo.set(id, { script: ctx.script });
    const h = uiHost(id);
    try {
      for (const [k, v] of t ? t.map : []) if (typeof k !== "string" || !h.set(k, v)) throw new ScriptError(`${what}() doesn't know "${toStr(k)}"`);
    } catch (e) { dropUi(id); throw e; }
    return h;
  }
  function dropUi(id) { ui.remove(id); uiInfo.delete(id); freeData.delete(id); }
  function runFor(script, fn, args) { // call a script's function on its own thread
    if (!running || !fn || (script.parent && !parentOf(script.parent))) return;
    const c = ctxFor(script);
    spawn(interp.callFunction(fn, args, c), c);
  }
  function pressed(uid, id) {
    const q = ui.recs.get(id), info = uiInfo.get(id);
    if (!q || !info || q.k !== "button" || q.hide) return;
    if (!(q.to == null || (Array.isArray(q.to) ? q.to.includes(uid) : board.teamOf(uid)?.id === q.to))) return; // not their button
    runFor(info.script, info.onpress, [playerHost(uid), uiHost(id)]);
    fire("press", [playerHost(uid), uiHost(id)]);
  }
  function runTimers() {
    for (const [id, info] of uiInfo) {
      const q = ui.recs.get(id);
      if (q?.k !== "timer" || q.end == null || ui.clock() < q.end) continue;
      q.left = 0;
      delete q.end;
      info.ended = true;
      ui.change(id);
      runFor(info.script, info.ondone, [uiHost(id)]);
    }
  }

  // ── Keys ──
  // ── NPCs ──
  const npcId = (uid) => (typeof uid === "string" && uid.startsWith("npc:") ? uid.slice(4) : null);
  const teamIdOf = (uid) => (npcId(uid) ? npcs.get(npcId(uid))?.team || "" : board.teamOf(uid)?.id || "");
  const wantsPartTouch = scripts.some((x) => x.events.has("npctouch") || x.events.has("npcleave"));
  const npcs = createNpcs({
    scene, game, physics, room, sync, player, camera, canvas, hudRoot,
    teamColor: (id) => board.teamById(id)?.color,
    canHurt: (by, n) => board.friendlyFire || !n.team || teamIdOf(by) !== n.team,
    playersNow: () => [{ uid: me, pos: player.pos, dead: tools.scriptApi.dead }, ...peopleNow.values()],
    hooks: {
      onTouch: (n, uid, on) => fire(on ? "touch" : "untouch", [playerHost(uid)], n.id),
      onPart: (n, p, on) => { if (wantsPartTouch) fire(on ? "npctouch" : "npcleave", [npcHost(n)], p.id); },
      onHurt: (n, amount, by, how) => fire("hurt", [r3(amount), bodyHost(by), how], n.id),
      onDied: (n, by, how) => { fire("killed", [bodyHost(by), how], n.id); fire("npcdied", [npcHost(n), bodyHost(by), how]); },
      onRevived: (n) => fire("revived", [], n.id),
      onDying: (n) => {
        letGo(n);
        npcAct.getUp(n);
        if (n.drop && n.tool) tools.scriptApi.dropLoot(n.tool, [n.pos.x, n.pos.y + 1.6, n.pos.z]);
      },
      onGone: (n) => { letGo(n); forget(n.id); npcHosts.delete(n.id); },
      onNew: (n) => addScriptsOf(n),
    },
  });
  // Weapons, fighting, seats and driving.
  const npcAct = createNpcActions({ npcs, physics, hooks: {
    bodies: () => [{ uid: me, pos: player.pos, dead: tools.scriptApi.dead, seat: () => seatOf(me) }, ...[...peopleNow.values()].map((p) => ({ uid: p.uid, pos: p.pos, dead: p.dead, seat: () => seatOf(p.uid) })), ...[...npcs.all.values()].map((n) => ({ uid: `npc:${n.id}`, pos: n.pos, dead: n.dead, seat: () => n.seat }))],
    hit: (uid, dmg, n, how) => {
      if (npcId(uid)) { const x = npcs.get(npcId(uid)); if (x) npcs.hurt(x, dmg, `npc:${n.id}`, how); } else act(uid, "damage", [dmg, `npc:${n.id}`, n.name, how]);
    },
    fireRocket: (from, dir, n) => tools.explosions?.fire(from, dir, { uid: `npc:${n.id}`, name: n.name }),
    seatHolder: (id) => (player.seat?.id === id ? me : room?.seats?.holder?.(id) || null),
    onSit: (n, seat) => fire("sit", [npcHost(n)], seat.id),
    onGetUp: (n, id) => { letGo(n); fire("getup", [npcHost(n)], id); },
  } });
  player.seatBlocked = (id) => !!npcAct.inSeat(id);
  // Keys an NPC holds (presskey, holdkey), just like a player's.
  let keyTimers = []; // { n, k, at }
  function npcKey(n, k, down) {
    const uid = `npc:${n.id}`;
    if (!!heldKeys.get(uid)?.has(k) !== down) gotKey(uid, down ? "key" : "keyup", k);
  }
  function letGo(n) {
    keyTimers = keyTimers.filter((x) => x.n !== n);
    for (const k of [...(heldKeys.get(`npc:${n.id}`) || [])]) npcKey(n, k, false);
    heldKeys.delete(`npc:${n.id}`);
  }
  const keyOf = (k, fn) => { const s = String(need(k, "string", `${fn}()'s key`)).toLowerCase(); if (!s || s.length > 6) throw new ScriptError(`${fn}() needs a key, like "f" or "space"`); return s; };
  tools.scriptApi.npcs = {
    boxes: () => npcs.boxes().filter((b) => canHitNpc(npcs.get(npcId(b.uid)))),
    hit: (id, dmg, w) => { if (isHost) { const n = npcs.get(id); if (n) npcs.hurt(n, dmg, me, w); } else room?.sendScriptEvent("npchit", id, `${dmg},${w}`); },
    blast: (b) => npcs.blast(b.at, b.radius, b.damage, b.by, b.weapon, b.direct),
  };
  const canHitNpc = (n) => !!n && (board.friendlyFire || !n.team || n.team !== board.teamOf(me)?.id);
  tools.scriptApi.canHurt = (uid) => (npcId(uid) ? board.friendlyFire || !board.teamOf(me) || teamIdOf(uid) !== board.teamOf(me).id : board.canHurt(uid));
  // Whoever did it: a player, an NPC or nil.
  function bodyHost(uid) {
    if (npcId(uid)) return npcHost(npcs.get(npcId(uid)));
    return uid && (uid === me || peopleNow.has(uid)) ? playerHost(uid) : null;
  }
  const parentOf = (id) => byId.get(id) || npcs.get(id) || null; // what a script sits in
  const isNpc = (v) => v instanceof Host && v.kind === "npc";
  function needNpc(v, fn) {
    const n = isNpc(v) ? npcs.get(v.id) : null;
    if (!n) throw new ScriptError(isNpc(v) ? `${fn}(): that NPC was destroyed` : `${fn}() needs an NPC, but got ${typeName(v)}`);
    return n;
  }
  // The NPC a command is for: the one this script is in.
  function selfNpc(ctx, fn) {
    const n = ctx.script?.parent ? npcs.get(ctx.script.parent) : null;
    if (!n) throw new ScriptError(`${fn}() is meant for a script inside an NPC. Move this script into one, or say which NPC first, like find("Bob").${fn}(...)`);
    return n;
  }
  const npcHosts = new Map();
  const LIMBS = { headcolor: ["head"], torsocolor: ["torso"], armcolor: ["leftArm", "rightArm"], legcolor: ["leftLeg", "rightLeg"], color: Object.keys(NPC_COLORS) };
  function npcHost(n) {
    if (!n) return null;
    let h = npcHosts.get(n.id);
    if (h) return h;
    const free = new ZeroTable();
    const methods = {};
    h = new Host("npc", (k) => {
      if (Object.hasOwn(NPC_DO, k)) return (methods[k] ||= new Native(k, (args, ctx) => { if (n.gone) throw new ScriptError(`${k}(): that NPC was destroyed`); return NPC_DO[k](n, args, ctx); }));
      switch (k) {
        case "name": return n.name;
        case "nametag": return n.tagOn;
        case "group": return n.groupName;
        case "health": return Math.ceil(n.hp);
        case "tool": return n.tool || null;
        case "target": return n.fight?.target || null;
        case "accuracy": return r3(n.aim * 100);
        case "attackdamage": return n.power ?? TOOLS[n.tool]?.damage ?? (n.tool ? null : 10);
        case "attackspeed": return n.quick;
        case "dropstool": return n.drop;
        case "ready": return !n.dead && performance.now() / 1000 >= n.readyAt;
        case "seat": { const p = n.seat && byId.get(n.seat); return p ? partHost(p) : null; }
        case "throttle": return n.throttle;
        case "steer": return n.steer;
        case "driving": return !!n.drive;
        case "maxhealth": return n.maxHp;
        case "speed": return n.speed;
        case "jumppower": return n.jumpPower;
        case "position": return makeVec(n.pos.toArray().map(r3));
        case "velocity": return makeVec(n.vel.toArray().map(r3));
        case "forward": return makeVec([r3(Math.sin(n.facing)), 0, r3(Math.cos(n.facing))]);
        case "facing": return r3(n.facing * DEG);
        case "home": return makeVec(n.home.map(r3));
        case "alive": return !n.dead && !n.gone;
        case "exists": return !n.gone;
        case "moving": return n.moving;
        case "grounded": return n.grounded;
        case "anchored": return n.anchored;
        case "respawntime": return n.respawn < 0 ? null : n.respawn;
        case "team": return teamHost(board.teamById(n.team));
        case "color": case "torsocolor": return n.look.colors.torso;
        case "headcolor": return n.look.colors.head;
        case "armcolor": return n.look.colors.leftArm;
        case "legcolor": return n.look.colors.leftLeg;
        case "hat": return n.look.hat?.model || null;
        case "face": return n.look.face?.model || null;
        case "data": return dataOf(n.id);
        case "stats": return free;
        case "kind": return "npc";
        default: return undefined;
      }
    }, (k, v) => {
      if (n.gone) return !Object.hasOwn(NPC_DO, k);
      const range = (lo, hi) => Math.max(lo, Math.min(hi, need(v, "number", k)));
      switch (k) {
        case "name": n.name = cleanName(String(need(v, "string", "an NPC's name"))) || "NPC"; break;
        case "nametag": n.tagOn = need(v, "boolean", k); break;
        case "health": { const hp = range(0, 100000); if (n.dead) return true; if (hp <= 0) npcs.die(n, "", "script"); else { n.hp = Math.min(n.maxHp, hp); n.dirty = true; } return true; }
        case "maxhealth": n.maxHp = range(1, 100000); n.hp = n.dead ? 0 : Math.min(n.hp, n.maxHp); n.dirty = true; break;
        case "tool": npcAct.equip(n, v == null ? "" : toolOf(v, "tool")); return true;
        case "accuracy": n.aim = range(0, 100) / 100; return true;
        case "attackdamage": n.power = v == null ? null : range(0, 100000); return true;
        case "attackspeed": n.quick = range(0.05, 20); return true;
        case "dropstool": n.drop = need(v, "boolean", k); return true;
        case "seat": if (v == null) npcAct.getUp(n); else npcAct.sit(n, needSeat(v, "seat")); return true;
        case "throttle": case "steer": if (n.drive) npcAct.endDrive(n, false); n[k] = n.seat ? range(-1, 1) : 0; return true;
        case "speed": n.speed = range(0, 200); return true;
        case "jumppower": n.jumpPower = range(0, 300); return true;
        case "position": npcs.place(n, needVec(v, "position")); n.dirty = true; return true;
        case "velocity": { const a = needVec(v, "velocity"); n.knock.set(a[0], 0, a[2]); n.vel.y = a[1]; if (a[1] > 0) { n.grounded = false; n.ground = null; } n.idle = 0; return true; }
        case "facing": n.faceAt = null; n.facingTo = need(v, "number", k) / DEG; return true;
        case "home": n.home = needVec(v, "home"); return true;
        case "anchored": n.anchored = need(v, "boolean", k); return true;
        case "respawntime": n.respawn = v == null ? -1 : range(0, 3600); return true;
        case "team": n.team = v == null ? "" : needTeam(v, "team").id; break;
        case "color": case "headcolor": case "torsocolor": case "armcolor": case "legcolor": { const c = needColor(v); for (const b of LIMBS[k]) n.look.colors[b] = c; npcs.restyle(n); break; }
        case "hat": n.look.hat = wearOf(v, "hat"); npcs.restyle(n); break;
        case "face": n.look.face = wearOf(v, "face"); npcs.restyle(n); break;
        default: return false;
      }
      npcs.drawTag(n);
      npcs.touch(n);
      return true;
    }, n.id);
    npcHosts.set(n.id, h);
    return h;
  }
  // A hat or face: "tophat", a shop item's name, { "tophat", "red", "gold" }, or nil for none.
  function wearOf(v, type) {
    if (v == null) return null;
    const models = type === "hat" ? HAT_MODELS : FACE_MODELS;
    const list = v instanceof BTable ? [1, 2, 3].map((i) => v.get(i)) : [v];
    const name = String(need(list[0], "string", type)).toLowerCase().replace(/[ _-]/g, "");
    const colors = list.slice(1).filter((c) => c != null).map((c) => needColor(c));
    const item = [...(shop?.values?.() || [])].find((x) => x.type === type && String(x.name).toLowerCase().replace(/[ _-]/g, "") === name);
    const model = item?.model || Object.keys(models).find((m) => m === name || models[m].label.toLowerCase().replace(/[ _-]/g, "") === name);
    if (!model) throw new ScriptError(`There's no ${type} called "${toStr(list[0])}". Try: ${Object.keys(models).map((m) => `"${m}"`).join(", ")}, or the name of anything in the shop`);
    return cleanNpc({ [type]: { model, colors: colors.length ? colors : item?.colors } })[type];
  }

  // ── Finding things: "player", "npc", "part", any name, a team, a list of those, or a function ──
  const feet = (h) => (isNpc(h) ? npcs.get(h.id)?.pos.toArray() : isPlayer(h) ? feetOf(h.id) : byId.get(h.id)?.pos) || null;
  const isThing = (h) => h instanceof Host && ["player", "npc", "part"].includes(h.kind);
  function candidates(what, ctx) {
    if (isThing(what)) return [what];
    if (what instanceof Host && what.kind === "team") return [...everyone().filter((u) => board.teamOf(u)?.id === what.id).map(playerHost), ...[...npcs.all.values()].filter((n) => n.team === what.id).map(npcHost)];
    if (what instanceof BTable) return [...new Set([...what.map.values()].flatMap((x) => candidates(x, ctx)))];
    const live = () => physics.live.filter((p) => !p.entry.removed && p.name !== "").map(partHost);
    if (typeName(what) === "function") return [...everyone().map(playerHost), ...[...npcs.all.values()].map(npcHost), ...physics.live.filter((p) => !p.entry.removed).map(partHost)].filter((h) => truthy(callNow(what, [h], ctx)));
    const w = String(need(what, "string", "what to look for")), low = w.toLowerCase();
    if (low === "player" || low === "players") return everyone().map(playerHost);
    if (low === "npc" || low === "npcs") return [...npcs.all.values()].map(npcHost);
    if (["part", "parts", "brick", "bricks", "block", "blocks"].includes(low)) return physics.live.filter((p) => !p.entry.removed).map(partHost);
    const same = (n) => typeof n === "string" && n.toLowerCase() === low;
    const found = [...[...npcs.all.values()].filter((n) => same(n.name) || same(n.groupName)).map(npcHost), ...everyone().filter((u) => same(playerHost(u).get("name"))).map(playerHost),
      ...live().filter((h) => { const p = byId.get(h.id); return same(p.name) || same(world.groupName(p)); })];
    if (found.length) return found;
    const t = board.teams.find((x) => same(x.name));
    return t ? candidates(teamHost(t), ctx) : [];
  }
  const truthy = (v) => v !== null && v !== undefined && v !== false;
  const aliveNow = (h) => (h.kind === "part" ? !!byId.get(h.id) && !byId.get(h.id).entry.removed : !!h.get("alive"));
  // opts: range, visible, team, enemy, dead, filter(thing). Nearest first.
  function search(what, opts, ctx, self) {
    const o = opts instanceof BTable ? opts : new BTable();
    for (const k of o.map.keys()) if (!["range", "visible", "team", "enemy", "dead", "filter", "from"].includes(k)) throw new ScriptError(`There's no "${toStr(k)}" setting here. Settings: range, visible, team, enemy, dead, filter, from`);
    const range = typeof opts === "number" ? opts : o.get("range") ?? Infinity;
    const from = o.get("from") != null ? whereOf(o.get("from"), "from") : self ? [self.pos.x, self.pos.y + 2.6, self.pos.z] : ctx.script?.parent && byId.get(ctx.script.parent) ? [...byId.get(ctx.script.parent).pos] : null;
    if (!from) throw new ScriptError("Nearest to what? In a world script, say where from, like nearest(\"player\", { from = find(\"Tower\") })");
    const mine = self ? `${self.id}` : ctx.script?.parent, team = o.get("team") != null ? needTeam(o.get("team"), "team").id : null, enemy = truthy(o.get("enemy"));
    const filter = o.get("filter"), at = new THREE.Vector3(...from);
    const out = [];
    for (const h of candidates(what, ctx)) {
      if (h.id === mine || (!truthy(o.get("dead")) && !aliveNow(h))) continue;
      const lp = h.kind === "part" ? byId.get(h.id) : null, w = lp ? null : whereOf(h, "nearest");
      const d = lp ? distToPart(lp, at) : Math.hypot(w[0] - from[0], w[1] - from[1], w[2] - from[2]);
      if (d > range) continue;
      const t = h.kind === "part" ? "" : h.kind === "npc" ? npcs.get(h.id).team : board.teamOf(h.id)?.id || "";
      if (team && t !== team) continue;
      if (enemy && t && self?.team === t) continue;
      out.push([d, h]);
    }
    out.sort((a, b) => a[0] - b[0]);
    const res = [];
    for (const [, h] of out) {
      if (truthy(o.get("visible")) && !canSee(self, from, h, Infinity, 360)) continue;
      if (filter != null && !truthy(callNow(needFn(filter, "filter"), [h], ctx))) continue;
      res.push(h);
      if (search.one) break;
    }
    return res;
  }
  const firstOf = (what, opts, ctx, self) => { search.one = true; try { return search(what, opts, ctx, self)[0] || null; } finally { search.one = false; } };
  function canSee(self, from, h, range, angle) {
    const eye = self ? [self.pos.x, self.pos.y + 4.6, self.pos.z] : from, to = whereOf(h, "cansee");
    const d = [to[0] - eye[0], to[1] - eye[1], to[2] - eye[2]], len = Math.hypot(...d);
    if (len > range) return false;
    if (self && angle < 360) { const flat = Math.hypot(d[0], d[2]); if (flat > 0.1 && (d[0] * Math.sin(self.facing) + d[2] * Math.cos(self.facing)) / flat < Math.cos((angle / 2) / DEG)) return false; }
    if (len < 0.1) return true;
    const skip = new Set((self && npcAct.ownParts(self)) || []);
    const rides = isNpc(h) ? npcs.get(h.id)?.seat : isPlayer(h) ? seatOf(h.id) : null, ride = rides && byId.get(rides);
    if (ride) for (const m of npcAct.vehicleParts(ride)) skip.add(m); // whatever it's riding in doesn't hide it
    if (h.kind === "part") { const lp = byId.get(h.id); if (lp) for (const m of [lp, ...lp.entry.members]) skip.add(m); }
    const hit = physics.raycast(new THREE.Vector3(...eye), new THREE.Vector3(...d).divideScalar(len), len, skip);
    return !hit;
  }

  // Where an NPC should go: { pos, near(x, y, z) }, asked again every frame (targets move).
  function goalFor(what, stop, ctx, n, keep) {
    let h = what, asked = 0;
    const loose = !(isThing(what) || asVec(what)); // a name, list or function: whoever is nearest, again and again
    return () => {
      if (loose && (now() - asked > 0.6 || !asked || (h !== what && h && !aliveNow(h)))) { asked = now() || 0.001; h = firstOf(what, null, ctxFor(ctx.script), n); }
      const here = [n.pos.x, n.pos.y, n.pos.z];
      if (!h) return keep ? { pos: here, near: () => true } : null;
      const v = asVec(h);
      if (v) { const r = Math.max(0.7, stop ?? 0.7); return { pos: v, near: (x, y, z) => Math.hypot(x - v[0], z - v[2]) < r && Math.abs(y - v[1]) < 3.5 }; }
      if (h.kind === "part") {
        const p = byId.get(h.id);
        if (!p || p.entry.removed) return null;
        const tiny = Math.max(0.1, 1.1 - Math.min(p.size[0], p.size[2]) / 2);
        return { pos: [p.pos[0], p.max[1], p.pos[2]], near: (x, y, z) => {
          const dx = Math.max(p.min[0] - x, 0, x - p.max[0]), dz = Math.max(p.min[2] - z, 0, z - p.max[2]);
          const d = Math.hypot(dx, dz), low = p.max[1] - y < 1.7; // something to step onto: stand on it. Otherwise: next to it.
          return d < (stop ?? (low ? tiny : 1.6)) && y < p.max[1] + 1.5 && y + 5.2 > p.min[1] - 1;
        } };
      }
      const f = feet(h);
      if (!f) return null;
      if (!aliveNow(h)) return keep ? { pos: here, near: () => true } : null;
      const r = stop ?? (keep ? 1.6 : 3);
      return { pos: [...f], near: (x, y, z) => Math.hypot(x - f[0], z - f[2]) < r && Math.abs(y - f[1]) < 4.5 };
    };
  }
  const checkWhere = (v, fn) => { if (v == null) throw new ScriptError(`${fn}() needs somewhere to go: a position, part, player, NPC or a name (it got nil)`); if (!(isThing(v) || asVec(v) || typeof v === "string" || v instanceof BTable || typeName(v) === "function" || v instanceof Host && v.kind === "team")) throw new ScriptError(`${fn}() can't go to ${typeName(v)}`); return v; };
  const stopOf = (v, fn) => (v == null ? null : Math.max(0, num(v, fn, "number for how close to get")));
  function walk(n, args, ctx, fn) {
    if (n.dead) return { over: true, busy: true };
    const st = { over: false, ok: false };
    n.keep = null;
    if (n.fight?.target || n.seat) { checkWhere(args[0], fn); st.over = true; st.busy = true; return st; } // busy fighting, or sitting down
    npcs.giveOrder(n, goalFor(checkWhere(args[0], fn), stopOf(args[1], fn), ctx, n, false), { done: (ok) => { st.over = true; st.ok = ok; }, onStuck: () => fire("stuck", [], n.id) });
    return st;
  }
  const waitFor = (st) => (st.busy ? new Yield(0.5, null, () => false) : st.over ? st.ok : new Yield(0, () => st.over, () => st.ok));
  // Everything an NPC can do. In its own scripts: walkto(x). From others: find("Bob").walkto(x).
  const NPC_DO = {
    walkto: (n, args, ctx) => waitFor(walk(n, args, ctx, "walkto")),
    headto: (n, args, ctx) => { walk(n, args, ctx, "headto"); },
    follow: (n, args, ctx) => {
      if (n.dead) return;
      const goal = goalFor(checkWhere(args[0], "follow"), stopOf(args[1], "follow"), ctx, n, true);
      n.keep = () => npcs.giveOrder(n, goal, { follow: true, onStuck: () => fire("stuck", [], n.id) }); // (also after a fight)
      if (!n.fight?.target && !n.seat) n.keep();
    },
    // Weapons
    equip: (n, [t]) => { npcAct.equip(n, t == null ? "" : toolOf(t, "equip")); },
    attack: (n, [v], ctx) => {
      if (v == null) return npcAct.attack(n, [n.pos.x + Math.sin(n.facing) * 30, n.pos.y + 3.9, n.pos.z + Math.cos(n.facing) * 30]);
      if (!isThing(v) && !asVec(v)) v = firstOf(checkWhere(v, "attack"), null, ctx, n);
      return !!v && npcAct.attack(n, whereOf(v, "attack"));
    },
    fight: (n, [what, opts], ctx) => {
      if (n.dead) return;
      if (what == null) throw new ScriptError('fight() needs someone to fight: a player, an NPC, a name, a list or a function, like fight("player"). (It got nil)');
      const o = new BTable();
      if (opts instanceof BTable) for (const [k, v] of opts.map) o.set(k, v); else if (opts != null) o.set("range", num(opts, "fight", "number for how far away it notices them"));
      const distance = o.get("distance") == null ? null : Math.max(0, num(o.get("distance"), "fight", "number for the distance"));
      o.set("distance", null);
      const one = isThing(what), script = ctx.script;
      if (!one) { checkWhere(what, "fight"); if (o.get("enemy") == null) o.set("enemy", true); search("zzz", o, ctx, n); } // (complains about wrong settings right away)
      let h = one ? what : null, asked = 0, told = null, seen = false, looked = 0;
      const start = () => npcAct.fight(n, () => {
        if (!one && (now() - asked > 0.5 || (h && !aliveNow(h)))) { asked = now(); h = firstOf(what, o, ctxFor(script), n); }
        if (!h || !aliveNow(h)) { told = null; return null; }
        if (h !== told) { told = h; looked = 0; fire("spot", [h], n.id); if (!h || !aliveNow(h) || n.dead) return null; }
        const f = feet(h);
        if (!f) return null;
        if (now() - looked > 0.15) { looked = now(); seen = canSee(n, null, h, Infinity, 360); }
        const mid = whereOf(h, "fight");
        return { key: h.id, thing: h, pos: [...f], mid: [mid[0], mid[1] + (h.kind === "part" ? 0 : 0.4), mid[2]], visible: seen };
      }, { distance, loose: !one });
      start();
      n.standing = one ? null : start; // back to it after coming back to life
    },
    // Seats and driving
    sit: (n, [what], ctx) => {
      if (n.dead) return new Yield(0.5, null, () => false);
      let seat = what == null ? null : seatIn(what, ctx, n);
      if (what == null) {
        const free = physics.live.filter((p) => p.kind === "seat" && !p.entry.removed && (npcAct.seatFree(p.id) || p.id === n.seat)).map((p) => [Math.hypot(p.pos[0] - n.pos.x, p.pos[1] - n.pos.y, p.pos[2] - n.pos.z), p]).filter(([d]) => d < 100).sort((a, b) => a[0] - b[0]);
        seat = free[0]?.[1];
      }
      if (!seat) return new Yield(0.5, null, () => false);
      if (n.seat === seat.id) return true;
      const close = (p, x, y, z) => Math.hypot(p.pos[0] - x, p.pos[2] - z) < 9 && Math.abs(p.pos[1] - y) < 12;
      if (close(seat, ...n.pos.toArray())) return npcAct.sit(n, seat) || new Yield(0.5, null, () => false);
      if (n.seat) npcAct.getUp(n);
      const st = { over: false, ok: false };
      n.keep = null;
      if (n.fight?.target) return new Yield(0.5, null, () => false);
      npcs.giveOrder(n, () => (seat.gone || seat.entry.removed || !npcAct.seatFree(seat.id) ? null : { pos: [seat.pos[0], seat.min[1], seat.pos[2]], near: (x, y, z) => close(seat, x, y, z) }), { done: (ok) => { st.over = true; st.ok = ok; } });
      return new Yield(0, () => st.over, () => st.ok && npcAct.sit(n, seat));
    },
    getup: (n) => { npcAct.getUp(n); },
    driveto: (n, [where, opts], ctx) => {
      checkWhere(where, "driveto");
      if (!n.seat) {
        if (!n.toldSeat) { n.toldSeat = true; output("info", `driveto(): ${n.name} isn't sitting in a seat, so it can't drive. Use sit() first.`, ctx.script, ctx.line); }
        return new Yield(0.5, null, () => false);
      }
      const o = opts instanceof BTable ? opts : new BTable(), st = { over: false, ok: false };
      for (const k of o.map.keys()) if (k !== "distance" && k !== "speed") throw new ScriptError(`driveto() doesn't know "${toStr(k)}". Settings: distance, speed`);
      const arrive = opts instanceof BTable ? stopOf(o.get("distance"), "driveto") : stopOf(opts, "driveto");
      const speed = o.get("speed") == null ? 1 : Math.max(0.05, Math.min(1, num(o.get("speed"), "driveto", "number for the speed, from 0 to 1")));
      npcAct.drive(n, goalFor(where, null, ctx, n, false), { arrive, speed, done: (ok) => { st.over = true; st.ok = ok; } });
      return waitFor(st);
    },
    presskey: (n, [k, s]) => {
      const key = keyOf(k, "presskey"), secs = s == null ? 0.1 : Math.max(0, Math.min(60, num(s, "presskey", "number of seconds")));
      if (n.dead) return;
      npcKey(n, key, true);
      keyTimers = keyTimers.filter((x) => x.n !== n || x.k !== key);
      keyTimers.push({ n, k: key, at: now() + secs });
    },
    holdkey: (n, [k, on]) => {
      const key = keyOf(k, "holdkey");
      keyTimers = keyTimers.filter((x) => x.n !== n || x.k !== key);
      if (!n.dead) npcKey(n, key, on == null || on === true);
    },
    wander: (n, args, ctx) => {
      const radius = args[0] == null ? 25 : Math.max(1, num(args[0], "wander", "number for how far"));
      for (let i = 0; i < 12; i++) {
        const a = Math.random() * Math.PI * 2, d = radius * Math.sqrt(Math.random()), x = n.home[0] + Math.sin(a) * d, z = n.home[2] + Math.cos(a) * d;
        const f = npcs.paths.floor(x, z, n.home[1] + 6, 20);
        if (f && typeof f === "object") return waitFor(walk(n, [makeVec([x, f.y, z])], ctx, "wander"));
      }
      return new Yield(0.5, null, () => false);
    },
    stop: (n) => { n.keep = null; n.standing = null; npcAct.stopFight(n); npcAct.endDrive(n, false); n.throttle = n.steer = 0; npcs.endOrder(n, false); },
    jump: (n) => { n.jumpNow = true; n.idle = 0; },
    look: (n, [v]) => {
      if (v == null) { n.faceAt = null; return; }
      if (typeof v === "string") v = firstOf(v, null, ctxFor({ globals: null }), n);
      if (v == null) return;
      whereOf(v, "look");
      n.faceAt = () => { if (asVec(v)) return asVec(v); const f = feet(v); return f && aliveNow(v) ? f : null; };
    },
    say: (n, [text]) => { const t = toStr(text ?? "").slice(0, 200); npcs.say(n.id, t); room?.sendCommand("*", "npcsay", [n.id, t]); },
    cansee: (n, [h, range, angle]) => {
      if (h == null) return false;
      if (!isThing(h) && !asVec(h)) h = firstOf(h, null, ctxFor({ globals: null }), n);
      return !!h && (asVec(h) ? true : aliveNow(h)) && canSee(n, null, h, range == null ? 150 : num(range, "cansee", "number for how far"), angle == null ? 360 : num(angle, "cansee", "number for how wide it can see, in degrees"));
    },
    nearest: (n, [what, opts], ctx) => firstOf(what, opts, ctx, n),
    findnear: (n, [what, opts], ctx) => BTable.list(search(what, opts, ctx, n)),
  };
  function toolOf(v, fn) {
    const t = typeof v === "string" ? v.toLowerCase().replace(/[ _-]/g, "") : null;
    if (!t || !Object.hasOwn(TOOLS, t)) throw new ScriptError(`${fn} needs a tool's name: ${Object.keys(TOOLS).map((k) => `"${k}"`).join(", ")} (or nil for bare hands), but got ${typeof v === "string" ? `"${v}"` : typeName(v)}`);
    return t;
  }
  // Which seat someone's in (seat id), as far as we know.
  function seatOf(uid) {
    if (uid === me) return player.seat?.id || null;
    for (const p of physics.live) if (p.kind === "seat" && room?.seats?.holder?.(p.id) === uid) return p.id;
    return null;
  }
  function needSeat(v, fn) {
    const p = needPart(v, fn);
    if (p.kind !== "seat") throw new ScriptError(`${fn}() needs a seat, but "${p.name || "that part"}" is a normal part. Pick a part whose Type is Seat`);
    return p;
  }
  // A seat, the name of one (or of a group with seats in it), or a list: the nearest free one.
  function seatIn(what, ctx, n) {
    if (what instanceof Host && what.kind === "part") return needSeat(what, "sit");
    const all = candidates(what, ctx).filter((h) => h.kind === "part").map((h) => byId.get(h.id)).filter((p) => p?.kind === "seat" && !p.entry.removed);
    if (!all.length) {
      if (typeof what === "string" && n.toldNoSeat !== what) { n.toldNoSeat = what; output("info", `sit(): there's no seat called "${what}" right now.`, ctx.script, ctx.line); }
      return null;
    }
    const far = (p) => Math.hypot(p.pos[0] - n.pos.x, p.pos[1] - n.pos.y, p.pos[2] - n.pos.z);
    return all.filter((p) => p.id === n.seat || npcAct.seatFree(p.id)).sort((a, b) => far(a) - far(b))[0] || null;
  }
  // Make an NPC from settings (newnpc) or a copy (clone). where: its feet, a part to stand on, or a player.
  function standAt(v, fn) {
    if (v instanceof Host && v.kind === "part") { const p = needPart(v, fn); return [p.pos[0], p.max[1] + 0.05, p.pos[2]]; }
    if (isPlayer(v) || isNpc(v)) return [...(feet(v) || [0, 5, 0])];
    return needVec(v, `${fn}'s place`);
  }
  function makeNpc(settings, at) {
    if (npcs.all.size >= MAX_NPCS) throw new ScriptError(`There can be ${MAX_NPCS} NPCs at once. Destroy some first (or set respawntime = nil so dead ones go away).`);
    cloneBudget(5);
    return npcs.make(settings, [at[0], at[1] + 2.6, at[2]]);
  }
  const settingsOf = (n) => ({ kind: "npc", id: "", root: n.root, name: n.name, team: n.team, groupName: n.groupName, ang: [0, n.facing * DEG, 0], npc: cleanNpc({ ...n.look, tag: n.tagOn, health: n.maxHp, speed: n.speed, jump: n.jumpPower, respawn: n.respawn, tool: n.tool, drop: n.drop, aim: n.aim }) });
  const designNpcs = (name) => {
    const low = name.toLowerCase(), list = [...npcs.design.values()];
    const gid = Object.keys(game.groups || {}).find((g) => game.groups[g].name.toLowerCase() === low);
    const grouped = gid ? list.filter((p) => p.group === gid) : [];
    return grouped.length ? { list: grouped, group: true } : { list: list.filter((p) => (p.name || "NPC").toLowerCase() === low).slice(0, 1), group: false };
  };

  const heldKeys = new Map(); // uid → Set of key names (on the script host)
  const usesKeys = scripts.some((s) => s.events.has("key") || s.events.has("keyup")) || /\bkeydown\s*\(/.test(allCode);
  const myKeys = new Set();
  const MOVE_KEYS = ["w", "a", "s", "d", "up", "down", "left", "right", "space"]; // only sent if a script mentions them
  function keyName(e) {
    const c = e.code || "";
    if (/^Key[A-Z]$/.test(c)) return c.slice(3).toLowerCase();
    if (/^(Digit|Numpad)[0-9]$/.test(c)) return c.slice(-1);
    return { Space: "space", ShiftLeft: "shift", ShiftRight: "shift", ControlLeft: "ctrl", ControlRight: "ctrl", ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
      Comma: ",", Period: ".", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Minus: "-", Equal: "=", Backquote: "`" }[c] || null;
  }
  const mentioned = (k) => allCode.includes(`"${k}"`) || allCode.includes(`'${k}'`);
  function keyEvent(kind, k) {
    if (isHost) gotKey(me, kind, k);
    else room?.sendScriptEvent(kind, null, k);
  }
  function gotKey(uid, kind, k) {
    if (!heldKeys.has(uid)) heldKeys.set(uid, new Set());
    if (kind === "key") heldKeys.get(uid).add(k); else heldKeys.get(uid).delete(k);
    fire(kind, [bodyHost(uid), k]);
  }

  // ── Signals and background tasks ──
  let signals = [], listeners = []; // [name, args] waiting for the next frame; { name, fn, script }
  function task(ctx, make) {
    const c = ctxFor(ctx.script);
    if (threads.length >= MAX_THREADS) throw new ScriptError(`Too many things running at once (over ${MAX_THREADS})`);
    const th = { gen: make(c), ctx: c, wakeAt: 0, waitedFrom: now(), dead: false };
    threads.push(th);
    return new Host("task", (k) => (k === "running" ? !th.dead : undefined), () => false, th);
  }
  function needFn(v, fn) { if (typeName(v) !== "function") throw new ScriptError(`${fn}() needs a function, but got ${typeName(v)}`); return v; }
  // Run a script function to the end right now (for sort): it can't wait.
  function callNow(fn, args, ctx) {
    const g = interp.callFunction(fn, args, ctx), n = g.next();
    if (!n.done) throw new ScriptError("You can't wait() in there");
    return n.value;
  }
  const creditOf = (v, fn) => { if (v == null) return []; if (isNpc(v)) return [`npc:${v.id}`, v.get("name")]; const uid = needPlayer(v, fn); return [uid, playerHost(uid).get("name")]; };

  // ── Things scripts make, destroy, weld and animate ──
  const world = createScriptWorld({
    scene, game, physics, player, tools, sync, room,
    fail: (msg) => { throw new ScriptError(msg); },
    onNew: (lps) => { if (isHost) for (const lp of lps) addScriptsOf(lp); },
    onGone: (lp) => forget(lp.id),
  });
  // A part or NPC is gone for good: its scripts end with it.
  function forget(id) {
      for (const th of threads) if (th.ctx.script?.parent === id) th.dead = true;
      for (let i = scripts.length - 1; i >= 0; i--) if (scripts[i].parent === id) { scripts[i].handlers = {}; if (scripts[i].cloned) scripts.splice(i, 1); }
      partHosts.delete(id);
      freeData.delete(id);
      glide.delete(id);
      delete outgoing[id];
  }
  world.applyState = (lp, v) => { if (!isHost) applyPartState(lp.id, v); };
  let doomed = []; // destroy(part, seconds): { at, lps }
  let newScripts = []; // scripts inside fresh clones: they start on the next frame
  function addScriptsOf(lp) {
    if (!lp.root) return;
    for (const s of game.scripts || []) {
      if (s.parent !== lp.root) continue;
      const base = scripts.find((x) => x.id === s.id && !x.cloned);
      if (!base?.chunk) continue;
      const copy = { ...base, parent: lp.id, handlers: {}, globals: null, cloned: true };
      scripts.push(copy);
      if (running) newScripts.push(copy);
    }
  }
  const soundTimes = []; // when recent sounds played
  const cloneTimes = []; // [time, how many]
  function cloneBudget(n) {
    while (cloneTimes.length && cloneTimes[0][0] < now() - 1) cloneTimes.shift();
    if (cloneTimes.length && cloneTimes.reduce((t, x) => t + x[1], 0) + n > MAX_CLONES_PER_SECOND) throw new ScriptError(`That's too many new parts at once (over ${MAX_CLONES_PER_SECOND} a second). Put a wait() between them.`);
    cloneTimes.push([now(), n]);
  }
  function needParts(t, fn) {
    if (!t.map.size) throw new ScriptError(`${fn}() got an empty list`);
    return [...t.map.values()].map((h) => needPart(h, fn));
  }
  function oneOf(v, list, what) {
    if (!list.includes(v)) throw new ScriptError(`There's no ${what} "${toStr(v)}". Choose one of: ${list.map((x) => `"${x}"`).join(", ")}`);
    return v;
  }
  // The turn that makes a part's front point along a direction.
  function facing(d) {
    if (!Math.hypot(...d)) return null;
    const up = Math.hypot(d[0], d[2]) < 1e-6 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(...d), new THREE.Vector3(), up));
  }
  function nameList(hosts) {
    const t = new PartList();
    hosts.forEach((h, i) => { t.map.set(i + 1, h); const n = h.get("name"); if (n && !t.names.has(n)) t.names.set(n, h); });
    return t;
  }
  // A cloned group: a list of its parts that you can also ask by name (tank.Seat).
  function partList(lps) {
    const t = new PartList();
    lps.forEach((lp, i) => { t.map.set(i + 1, partHost(lp)); if (lp.name && !t.names.has(lp.name)) t.names.set(lp.name, partHost(lp)); });
    return t;
  }

  // ── Built-in functions ──
  let shared = new BTable();
  const N = (name, fn) => new Native(name, fn);
  const builtins = {
    pi: Math.PI,
    // Players
    game: gameHost,
    kill: N("kill", ([p, by]) => {
      const b = needBody(p, "kill"), c = creditOf(by, "kill");
      if (b.npc) npcs.die(b.npc, c[0] || "", "script"); else act(b.uid, "kill", c);
    }),
    damage: N("damage", ([p, n, by]) => {
      const b = needBody(p, "damage"), c = creditOf(by, "damage"), much = num(n, "damage", "number of health to take away");
      if (b.npc) npcs.hurt(b.npc, much, c[0] || "", "script"); else act(b.uid, "damage", [much, ...c]);
    }),
    heal: N("heal", ([p, n]) => {
      const b = needBody(p, "heal"), much = num(n, "heal", "number of health to give");
      if (!b.npc) act(b.uid, "heal", [much]); else if (!b.npc.dead && much > 0) { b.npc.hp = Math.min(b.npc.maxHp, b.npc.hp + much); b.npc.dirty = true; }
    }),
    win: N("win", ([p]) => { if (!isNpc(p)) act(needPlayer(p, "win"), "win", []); }),
    respawn: N("respawn", ([p]) => {
      const b = needBody(p, "respawn");
      if (!b.npc) act(b.uid, "respawn", []);
      else if (b.npc.dead) { const never = b.npc.respawn < 0; if (never) b.npc.respawn = 0; npcs.revive(b.npc); if (never) b.npc.respawn = -1; }
      else { npcs.endOrder(b.npc, false); npcs.place(b.npc, b.npc.home, b.npc.homeFacing); b.npc.dirty = true; }
    }),
    teleport: N("teleport", ([p, where]) => {
      if (isNpc(p)) { const n = needNpc(p, "teleport"); npcs.place(n, standAt(where, "teleport")); n.dirty = true; return; }
      if (isPlayer(where) || isNpc(where)) where = makeVec(standAt(where, "teleport"));
      const uid = needPlayer(p, "teleport");
      if (where instanceof Host && where.kind === "part") {
        const lp = needPart(where, "teleport");
        act(uid, "tp", [r3(lp.pos[0]), r3(lp.max[1] + 0.05), r3(lp.pos[2])]);
      } else act(uid, "tp", needVec(where, "teleport's second thing").map(r3));
    }),
    give: N("give", ([p, t]) => {
      if (isNpc(p)) { npcAct.equip(needNpc(p, "give"), toolOf(t, "give()")); return; }
      const uid = needPlayer(p, "give");
      if (!TOOLS[t]) throw new ScriptError(`give() needs a tool name: ${Object.keys(TOOLS).map((k) => `"${k}"`).join(", ")}`);
      act(uid, "give", [t]);
    }),
    take: N("take", ([p, t]) => { if (isNpc(p)) { const n = needNpc(p, "take"); if (t == null || t === n.tool) npcAct.equip(n, ""); } else act(needPlayer(p, "take"), "take", [t ?? null]); }),
    has: N("has", ([p, t]) => {
      if (isNpc(p)) return needNpc(p, "has").tool === t;
      const uid = needPlayer(p, "has");
      return uid === me ? tools.scriptApi.has(t) : (peopleNow.get(uid)?.pack || []).includes(t);
    }),
    players: N("players", ([t]) => {
      const id = t == null ? null : needTeam(t, "players()").id;
      return BTable.list(everyone().filter((u) => !id || board.teamOf(u)?.id === id).map(playerHost));
    }),
    keydown: N("keydown", ([p, k]) => heldKeys.get(isNpc(p) ? `npc:${p.id}` : needPlayer(p, "keydown"))?.has(String(need(k, "string", "the key")).toLowerCase()) || false),
    // Teams and stats
    team: N("team", ([n]) => teamHost(board.teams.find((x) => x.name.toLowerCase() === String(need(n, "string", "team()'s name")).toLowerCase()))),
    teams: N("teams", () => BTable.list(board.teams.map(teamHost))),
    newteam: N("newteam", ([n, c]) => {
      const name = cleanName(String(need(n, "string", "a team's name")));
      if (!name) throw new ScriptError("A team needs a name with letters or numbers");
      const t = board.addTeam(name, c == null ? null : needColor(c));
      if (!t) throw new ScriptError("There can be 20 teams at most");
      return teamHost(t);
    }),
    removeteam: N("removeteam", ([t]) => board.removeTeam(needTeam(t, "removeteam()"))),
    showstats: N("showstats", (names) => {
      const list = names[0] instanceof BTable ? [...names[0].map.values()] : names;
      board.showStats(list.map((n) => String(need(n, "string", "a stat's name"))));
    }),
    // Saving
    save: N("save", ([p, k, v]) => {
      const uid = needPlayer(p, "save"), key = saveKey(k), json = v == null ? null : JSON.stringify(pack(v));
      if (json && json.length > MAX_VALUE) throw new ScriptError("That's too much to save under one name. Split it up.");
      return withBox(uid, "save", (b) => {
        if (json) {
          if (!(key in b.d) && Object.keys(b.d).length >= MAX_KEYS) throw new ScriptError(`Each player can have ${MAX_KEYS} saved things in a game`);
          if (Object.values(b.d).reduce((t, x) => t + x.length, 0) + json.length > MAX_TOTAL) throw new ScriptError("This player's saves are full");
        }
        if ((b.d[key] ?? null) !== json) saves.set(uid, key, json);
        return null;
      });
    }),
    load: N("load", ([p, k, d]) => {
      const uid = needPlayer(p, "load"), key = saveKey(k);
      return withBox(uid, "load", (b) => { let v = null; try { v = b.d[key] == null ? null : unpack(JSON.parse(b.d[key])); } catch { v = null; } return v ?? d ?? null; });
    }),
    // On the screen
    newtext: N("newtext", ([t], ctx) => newUi({ k: "text", to: null, at: "top" }, t, ctx, "newtext")),
    newbutton: N("newbutton", ([t], ctx) => newUi({ k: "button", to: null, at: "bottom" }, t, ctx, "newbutton")),
    newbar: N("newbar", ([t], ctx) => newUi({ k: "bar", to: null, at: "top", v: 100, m: 100 }, t, ctx, "newbar")),
    newtimer: N("newtimer", ([t], ctx) => {
      const h = newUi({ k: "timer", to: null, at: "top", left: 60 }, t, ctx, "newtimer");
      if (!(t instanceof BTable) || t.get("running") !== false) h.set("running", true);
      return h;
    }),
    // Sounds
    sound: N("sound", ([name, where, opts]) => {
      oneOf(name, SOUND_NAMES, "sound");
      if (opts == null && where instanceof BTable && !asVec(where) && (where.get("volume") != null || where.get("pitch") != null)) { opts = where; where = null; }
      const o = (k, d, lo, hi) => { const v = opts instanceof BTable ? opts.get(k) : null; return v == null ? d : r3(Math.max(lo, Math.min(hi, num(v, "sound", `number for ${k}`)))); };
      const vol = o("volume", 1, 0, 2), pit = o("pitch", 1, 0.25, 4);
      while (soundTimes.length && soundTimes[0] < now() - 1) soundTimes.shift();
      if (soundTimes.length > 30) return; // enough noise for one second
      soundTimes.push(now());
      let to = null, at = [null, null, null];
      if (where instanceof Host && where.kind === "part" || asVec(where)) at = whereOf(where, "sound").map(r3);
      else if (where != null) { const a = audience(where); to = Array.isArray(a) ? a : everyone().filter((u) => board.teamOf(u)?.id === a); }
      const args = [name, ...at, vol, pit];
      if (to) for (const u of to) act(u, "snd", args);
      else { applyCommand("snd", args); room?.sendCommand("*", "snd", args); }
    }),
    newsound: N("newsound", ([t], ctx) => {
      if (!(t instanceof BTable) || t.get("sound") == null) throw new ScriptError(`newsound() needs a sound, like newsound({ sound = "engine", part = part }). Looping sounds: ${LOOP_NAMES.map((n) => `"${n}"`).join(", ")}`);
      return newUi({ k: "sound", to: null, n: LOOP_NAMES[0] }, t, ctx, "newsound");
    }),
    // Between scripts, and in the background
    signal: N("signal", ([name, ...args]) => {
      if (signals.length >= 1000) throw new ScriptError("Too many signals at once. Is a signal sending itself?");
      signals.push([String(need(name, "string", "a signal's name")), args]);
    }),
    onsignal: N("onsignal", ([name, fn], ctx) => { listeners.push({ name: String(need(name, "string", "a signal's name")), fn: needFn(fn, "onsignal"), script: ctx.script }); }),
    run: N("run", ([fn, ...args], ctx) => { needFn(fn, "run"); return task(ctx, (c) => interp.callFunction(fn, args, c)); }),
    after: N("after", ([s, fn, ...args], ctx) => {
      num(s, "after", "number of seconds"); needFn(fn, "after");
      return task(ctx, function* (c) { yield new Yield(Math.max(0, s)); yield* interp.callFunction(fn, args, c); });
    }),
    every: N("every", ([s, fn, ...args], ctx) => {
      num(s, "every", "number of seconds"); needFn(fn, "every");
      return task(ctx, function* (c) { while (true) { yield new Yield(Math.max(0, s)); if ((yield* interp.callFunction(fn, args, c)) === false) return; } });
    }),
    cancel: N("cancel", ([t]) => { if (t == null) return; if (!(t instanceof Host && t.kind === "task")) throw new ScriptError("cancel() needs what run(), after() or every() gave you"); t.id.dead = true; }),
    // Messages
    print: N("print", (args, ctx) => { output("print", args.map(toStr).join(" ").slice(0, 2000), ctx.script, ctx.line); }),
    message: N("message", ([p, text, s]) => isNpc(p) ? undefined : act(needPlayer(p, "message"), "msg", [toStr(text).slice(0, 300), typeof s === "number" ? s : 3])),
    announce: N("announce", ([text, s]) => {
      const args = [toStr(text).slice(0, 300), typeof s === "number" ? s : 3];
      applyCommand("msg", args);
      if (room) room.sendCommand("*", "msg", args);
    }),
    // Parts
    find: N("find", ([name]) => {
      name = String(need(name, "string", "find()'s name"));
      return partHost(physics.live.find((p) => p.name === name)) || npcHost([...npcs.all.values()].find((n) => n.name === name)) || null;
    }),
    findall: N("findall", ([name]) => {
      name = String(need(name, "string", "findall()'s name"));
      return BTable.list([...physics.live.filter((p) => p.name === name).map(partHost), ...[...npcs.all.values()].filter((n) => n.name === name).map(npcHost)]);
    }),
    explode: N("explode", ([where, by]) => {
      const credit = creditOf(by, "explode");
      const at = whereOf(where, "explode");
      if (!tools.explosions) return;
      const welds = tools.explosions.blast(new THREE.Vector3(...at), creditArg(...credit)) || [];
      if (room) {
        let few = welds.slice(0, 60); // (commands are short: the rest arrives as broken welds)
        while (few.join("','").length > 300) few = few.slice(0, -5);
        room.sendCommand("*", "boom", [...at.map(r3), few, ...credit]);
        room.breakWeldsShared(welds);
      }
    }),
    breakwelds: N("breakwelds", ([p]) => { world.unweld(physics.weldsOn(needPart(p, "breakwelds").id).map((w) => w.id)); }),
    // Making, removing and joining parts
    clone: N("clone", ([what, where]) => {
      if (isNpc(what)) { const n = needNpc(what, "clone"); return npcHost(makeNpc(settingsOf(n), where == null ? n.pos.toArray() : standAt(where, "clone"))); }
      const people = typeof what === "string" ? designNpcs(what) : { list: [] };
      const at = where == null ? null : people.list.length && !world.designNamed(what) ? standAt(where, "clone") : whereOf(where, "clone");
      let src;
      if (typeof what === "string") {
        src = world.designNamed(what);
        if (!src && people.list.length) { // only NPCs
          const a = people.list[0], off = at ? [at[0] - a.pos[0], at[1] - (a.pos[1] - 2.6), at[2] - a.pos[2]] : [0, 0, 0];
          const made = people.list.map((p) => npcHost(makeNpc(p, [p.pos[0] + off[0], p.pos[1] - 2.6 + off[1], p.pos[2] + off[2]])));
          if (!people.group) return made[0];
          return nameList(made);
        }
        if (!src) { // not in the original game: maybe a script made it
          const inGroup = physics.live.filter((p) => world.groupName(p) === what), one = physics.live.find((p) => p.name === what);
          const live = [...npcs.all.values()].find((n) => n.name === what);
          if (!inGroup.length && !one && live) return npcHost(makeNpc(settingsOf(live), where == null ? live.pos.toArray() : standAt(where, "clone")));
          if (!inGroup.length && !one) throw new ScriptError(`clone(): there's no part or group called "${what}"`);
          src = inGroup.length ? world.liveSource(inGroup, what) : world.liveSource([one]);
        }
      } else if (what instanceof BTable) {
        const lps = needParts(what, "clone");
        src = world.liveSource(lps, lps.every((p) => p.group === lps[0].group) ? world.groupName(lps[0]) : null);
      } else src = world.liveSource([needPart(what, "clone")]);
      cloneBudget(src.items.length);
      const first = [...src.items[0].pos], parts = world.make(src, at);
      if (people.group && people.list.length) { // a group with NPCs in it: they come along
        const off = [0, 1, 2].map((i) => parts[0].pos[i] - first[i]), list = partList(parts);
        for (const p of people.list) { const h = npcHost(makeNpc(p, [p.pos[0] + off[0], p.pos[1] - 2.6 + off[1], p.pos[2] + off[2]])); list.map.set(list.map.size + 1, h); if (!list.names.has(h.get("name"))) list.names.set(h.get("name"), h); }
        return list;
      }
      return what instanceof BTable || src.group ? partList(parts) : partHost(parts[0]);
    }),
    newpart: N("newpart", ([t]) => {
      if (t != null && !(t instanceof BTable)) throw new ScriptError('newpart() needs settings in curly brackets, like newpart({ size = vector(4, 1, 4), color = "#ff0000" })');
      const spec = { size: [4, 1, 4] };
      let pos = [0, 10, 0], ang = [0, 0, 0];
      for (const [k, v] of t ? t.map : []) {
        switch (k) {
          case "name": spec.name = cleanName(String(need(v, "string", "a part's name"))); break;
          case "color": spec.color = needColor(v); break;
          case "transparency": spec.transparency = clamp01(need(v, "number", "transparency")); break;
          case "collide": case "anchored": spec[k] = need(v, "boolean", k); break;
          case "position": pos = whereOf(v, "newpart"); break;
          case "rotation": ang = needVec(v, "rotation"); break;
          case "size": spec.size = needVec(v, "size"); break;
          case "shape": spec.shape = oneOf(v, Object.keys(SHAPES), "shape"); break;
          case "material": spec.material = oneOf(v, Object.keys(MATERIALS), "material"); break;
          case "kind": spec.kind = oneOf(v, Object.keys(KINDS).filter((x) => x !== "tool" && x !== "npc"), "kind"); break;
          default: throw new ScriptError(`newpart() doesn't know "${toStr(k)}". It takes: name, position, rotation, size, color, transparency, collide, anchored, shape, material, kind`);
        }
      }
      cloneBudget(1);
      const p = cleanPart({ ...spec, id: "x", pos, ang });
      return partHost(world.make({ items: [{ src: "", spec, pos: p.pos, ang: partAngles(p), size: p.size, shape: p.shape }], ids: ["x"], welds: [], group: null }, null)[0]);
    }),
    newnpc: N("newnpc", ([t]) => {
      if (t != null && !(t instanceof BTable)) throw new ScriptError('newnpc() needs settings in curly brackets, like newnpc({ name = "Bob", position = vector(0, 0, 0) })');
      let at = [0, 5, 0];
      const later = [];
      for (const [k, v] of t ? t.map : []) { if (k === "position") at = standAt(v, "newnpc"); else later.push([k, v]); }
      const h = npcHost(makeNpc({ kind: "npc", id: "", name: "NPC", npc: cleanNpc({}), ang: [0, 0, 0] }, at)), n = npcs.get(h.id);
      try {
        for (const [k, v] of later) if (typeof k !== "string" || Object.hasOwn(NPC_DO, k) || !h.set(k, v)) throw new ScriptError(`newnpc() doesn't know "${toStr(k)}". It takes: name, position, facing, color, headcolor, torsocolor, armcolor, legcolor, hat, face, maxhealth, health, speed, jumppower, respawntime, nametag, team, tool, accuracy, attackdamage, attackspeed, dropstool`);
        if (t && t.get("maxhealth") != null && t.get("health") == null) n.hp = n.maxHp;
        if (t && t.get("facing") != null) { n.facing = n.facingTo; n.homeFacing = n.facing; }
      } catch (e) { npcs.destroy(n); throw e; }
      return h;
    }),
    npcs: N("npcs", ([name]) => BTable.list([...npcs.all.values()].filter((n) => name == null || n.name.toLowerCase() === String(need(name, "string", "npcs()'s name")).toLowerCase()).map(npcHost))),
    destroy: N("destroy", ([what, delay]) => {
      if (isPlayer(what)) throw new ScriptError("destroy() is for parts. To kill a player, use kill(player)");
      if (what == null) throw new ScriptError("destroy() needs a part, but got nil (nothing)");
      const list = what instanceof BTable ? [...what.map.values()] : [what];
      if (list.length && list.every((h) => h instanceof Host && UI_KINDS[h.kind])) { // things on screen
        const ids = list.map((h) => h.id);
        if (typeof delay === "number" && delay > 0) doomed.push({ at: now() + delay, lps: [], ids });
        else ids.forEach(dropUi);
        return;
      }
      // NPCs in there
      const people = typeof what === "string" ? [...npcs.all.values()].filter((n) => n.name === what || n.groupName === what) : list.filter(isNpc).map((h) => npcs.get(h.id)).filter(Boolean);
      if (people.length) {
        if (typeof delay === "number" && delay > 0) doomed.push({ at: now() + delay, lps: [], people }); else people.forEach((n) => npcs.destroy(n));
        if (typeof what !== "string") { const rest = list.filter((h) => !isNpc(h)); if (!rest.length) return; what = BTable.list(rest); }
      } else if (list.some(isNpc)) { if (list.every(isNpc)) return; what = BTable.list(list.filter((h) => !isNpc(h))); }
      let lps;
      if (typeof what === "string") lps = physics.live.filter((p) => p.name === what || world.groupName(p) === what);
      else lps = (what instanceof BTable ? [...what.map.values()] : [what]).map((h) => {
        if (!(h instanceof Host && h.kind === "part")) throw new ScriptError(`destroy() needs a part, a list of parts or a name, but got ${typeName(h)}`);
        return byId.get(h.id); // (already destroyed: fine)
      }).filter(Boolean);
      if (typeof delay === "number" && delay > 0) doomed.push({ at: now() + delay, lps });
      else world.destroy(lps);
    }),
    weld: N("weld", ([a, b]) => {
      const list = a instanceof BTable ? needParts(a, "weld") : [needPart(a, "weld")];
      if (b != null) list.push(...(b instanceof BTable ? needParts(b, "weld") : [needPart(b, "weld")]));
      if (list.length < 2) throw new ScriptError("weld() needs two parts (or a list of parts)");
      for (const p of list.slice(1)) {
        if (p === list[0] || physics.weldsOn(p.id).some((w) => w.a === list[0].id || w.b === list[0].id)) continue;
        if (p.entry.removed || list[0].entry.removed) throw new ScriptError("weld(): that part fell out of the world");
        world.weld(list[0], p);
      }
    }),
    unweld: N("unweld", ([a, b]) => {
      const p = needPart(a, "unweld"), q = b == null ? null : needPart(b, "unweld");
      world.unweld(physics.weldsOn(p.id).filter((w) => !q || w.a === q.id || w.b === q.id).map((w) => w.id));
    }),
    // Animation
    tween: N("tween", ([what, goals, seconds, style, fn], ctx) => {
      const lps = what instanceof BTable ? needParts(what, "tween") : [needPart(what, "tween")];
      if (!(goals instanceof BTable)) throw new ScriptError("tween() needs what to change in curly brackets, like tween(part, { position = vector(0, 10, 0) }, 2)");
      num(seconds, "tween", "number of seconds");
      if (typeof style !== "string" && style != null) { fn = style; style = null; }
      style = style == null ? "smooth" : oneOf(style, world.styles, "tween style");
      if (fn != null && typeName(fn) !== "function") throw new ScriptError("tween()'s last thing must be a function to run when it's done");
      const mid = [0, 1, 2].map((i) => lps.reduce((t, p) => t + p.pos[i], 0) / (lps.length || 1));
      const seen = new Set();
      lps.forEach((p, n) => {
        const g = {};
        for (const [k, v] of goals.map) {
          if (k === "position") { // a list keeps its layout: its middle goes there
            if (seen.has(p.entry)) continue; // (welded together: moving one moves all)
            if (p.entry.members.length > 1) seen.add(p.entry);
            const to = whereOf(v, "tween").map((x, i) => x + (lps.length > 1 ? p.pos[i] - mid[i] : 0)), from = [...p.pos];
            g.position = { mix: (e) => from.map((x, i) => x + (to[i] - x) * e) };
          } else if (k === "size") {
            const to = needVec(v, "size"), from = [...p.size];
            g.size = { mix: (e) => from.map((x, i) => x + (to[i] - x) * e) };
          } else if (k === "transparency") {
            const to = clamp01(need(v, "number", "transparency")), from = p.transparency || 0;
            g.transparency = { mix: (e) => from + (to - from) * e };
          } else if (k === "color") {
            const a = new THREE.Color(p.color), b = new THREE.Color(needColor(v)), c = new THREE.Color();
            g.color = { mix: (e) => "#" + c.lerpColors(a, b, e).getHexString() };
          } else if (k === "rotation") {
            const to = needVec(v, "rotation"), from = quatAngles(p.wq);
            // Full turns (adding 360 or more) really spin; anything less takes the shortest way round.
            if (to.some((x, i) => Math.abs(x - from[i]) >= 359.9)) g.rotation = { mix: (e) => anglesQuat(from.map((x, i) => x + (to[i] - x) * e)) };
            else { const a = p.wq.clone(), b = anglesQuat(to); g.rotation = { mix: (e) => a.clone().slerp(b, e) }; }
          } else throw new ScriptError(`tween() can change position, rotation, size, color and transparency, not "${toStr(k)}"`);
        }
        const done = fn && n === 0 ? () => { const c = ctxFor(ctx.script); spawn(interp.callFunction(fn, [], c), c); } : null;
        world.tween(p, g, seconds, style, (prop, v) => {
          if (prop === "position") place(p, v, null);
          else if (prop === "rotation") place(p, null, v);
          else if (prop === "size") setSize(p, v);
          else if (prop === "transparency") { p.transparency = v; restyle(p); queue(p, { tr: r3(v) }); }
          else { p.color = v; restyle(p); queue(p, { c: v }); }
        }, done, now());
      });
    }),
    stoptween: N("stoptween", ([what]) => { for (const p of what instanceof BTable ? needParts(what, "stoptween") : [needPart(what, "stoptween")]) world.stopTween(p); }),
    lookat: N("lookat", ([p, where]) => {
      const lp = needPart(p, "lookat"), to = whereOf(where, "lookat");
      const q = facing(to.map((v, i) => v - lp.pos[i]));
      if (q) place(lp, null, q);
    }),
    angles: N("angles", ([dir]) => { const q = facing(needVec(dir, "angles()'s direction")); return makeVec(q ? quatAngles(q) : [0, 0, 0]); }),
    // Looking around
    raycast: N("raycast", ([from, dir, dist, ignore]) => {
      const a = whereOf(from, "raycast");
      const d = dir instanceof Host ? whereOf(dir, "raycast").map((v, i) => v - a[i]) : needVec(dir, "raycast()'s direction");
      const len = Math.hypot(...d);
      if (!len) return null;
      const u = d.map((v) => v / len), max = dist == null ? 200 : Math.max(0, Math.min(2000, num(dist, "raycast", "number for the distance")));
      // Skip: whatever it starts from, and anything we're told to ignore (with everything welded to it).
      const skip = new Set(), skipPeople = new Set();
      const leave = (v) => {
        if (v instanceof BTable) for (const x of v.map.values()) leave(x);
        else if (isPlayer(v)) skipPeople.add(v.id);
        else if (isNpc(v)) skipPeople.add(`npc:${v.id}`);
        else if (v instanceof Host && v.kind === "part") { const lp = byId.get(v.id); if (lp) { skip.add(lp); for (const m of lp.entry.members) skip.add(m); } }
      };
      leave(from); leave(ignore);
      const hit = physics.raycast(new THREE.Vector3(...a), new THREE.Vector3(...u), max, skip);
      let best = hit ? { part: partHost(hit.part), distance: hit.distance, normal: hit.normal.toArray() } : null;
      for (const uid of [me, ...peopleNow.keys()]) {
        if (skipPeople.has(uid) || (uid === me ? tools.scriptApi.dead : peopleNow.get(uid)?.dead)) continue;
        const f = feetOf(uid);
        const h = f && rayBox(a, u, [f[0] - 1.1, f[1], f[2] - 1.1], [f[0] + 1.1, f[1] + 5.2, f[2] + 1.1], best ? best.distance : max);
        if (h) best = { player: playerHost(uid), distance: h.t, normal: h.n };
      }
      for (const n of npcs.all.values()) {
        if (n.dead || skipPeople.has(`npc:${n.id}`)) continue;
        const f = n.pos, h = rayBox(a, u, [f.x - 1.1, f.y, f.z - 1.1], [f.x + 1.1, f.y + 5.2, f.z + 1.1], best ? best.distance : max);
        if (h) best = { npc: npcHost(n), distance: h.t, normal: h.n };
      }
      if (!best) return null;
      return BTable.from({ part: best.part, player: best.player, npc: best.npc, distance: r3(best.distance), normal: makeVec(best.normal.map(r3)), position: makeVec(a.map((v, i) => r3(v + u[i] * best.distance))) });
    }),
    partsnear: N("partsnear", ([where, radius]) => {
      const at = whereOf(where, "partsnear"), r = num(radius, "partsnear", "number for how far"), self = where instanceof Host ? where.id : null;
      return BTable.list(physics.live.filter((p) => p.id !== self && !p.entry.removed && distToPart(p, new THREE.Vector3(...at)) <= r).map(partHost));
    }),
    push: N("push", ([p, v]) => {
      const lp = needPart(p, "push");
      const e = looseEntry(lp, "push()");
      const add = needVec(v, "push()'s second thing");
      const cur = physics.getVel(e);
      physics.setVel(e, [cur.x + add[0], cur.y + add[1], cur.z + add[2]]);
    }),
    length: N("length", ([v]) => { const a = needVec(v, "length()'s vector"); return Math.hypot(...a); }),
    vector: N("vector", ([x, y, z]) => makeVec([num(x ?? 0, "vector", "number for x"), num(y ?? 0, "vector", "number for y"), num(z ?? 0, "vector", "number for z")])),
    distance: N("distance", ([a, b]) => {
      const pa = whereOf(a, "distance"), pb = whereOf(b, "distance");
      return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
    }),
    normalize: N("normalize", ([v]) => { const a = needVec(v, "normalize()'s vector"), l = Math.hypot(...a); return makeVec(l ? a.map((n) => n / l) : [0, 0, 0]); }),
    dot: N("dot", ([a, b]) => { const x = needVec(a, "dot()'s first thing"), y = needVec(b, "dot()'s second thing"); return x[0] * y[0] + x[1] * y[1] + x[2] * y[2]; }),
    // Time
    wait: N("wait", ([s]) => new Yield(typeof s === "number" && s > 0 ? Math.min(s, 3600) : 0)),
    time: N("time", () => r3(now())),
    // Math
    random: N("random", ([a, b]) => {
      if (a == null) return Math.random();
      if (b == null) { b = a; a = 1; }
      a = Math.ceil(num(a, "random")); b = Math.floor(num(b, "random"));
      return a + Math.floor(Math.random() * (b - a + 1));
    }),
    round: N("round", ([n, d]) => { const f = 10 ** (typeof d === "number" ? Math.max(0, Math.min(8, d)) : 0); return Math.round(num(n, "round") * f) / f; }),
    floor: N("floor", ([n]) => Math.floor(num(n, "floor"))),
    ceil: N("ceil", ([n]) => Math.ceil(num(n, "ceil"))),
    abs: N("abs", ([n]) => Math.abs(num(n, "abs"))),
    min: N("min", (a) => Math.min(...a.map((n) => num(n, "min")))),
    max: N("max", (a) => Math.max(...a.map((n) => num(n, "max")))),
    clamp: N("clamp", ([n, lo, hi]) => Math.max(num(lo, "clamp"), Math.min(num(hi, "clamp"), num(n, "clamp")))),
    sqrt: N("sqrt", ([n]) => Math.sqrt(num(n, "sqrt"))),
    sin: N("sin", ([n]) => Math.sin(num(n, "sin"))),
    cos: N("cos", ([n]) => Math.cos(num(n, "cos"))),
    tan: N("tan", ([n]) => Math.tan(num(n, "tan"))),
    atan2: N("atan2", ([y, x]) => Math.atan2(num(y, "atan2"), num(x, "atan2"))),
    sign: N("sign", ([n]) => Math.sign(num(n, "sign"))),
    lerp: N("lerp", ([a, b, t]) => {
      const k = num(t, "lerp", "number for how far along");
      if (typeof a === "number") return a + (num(b, "lerp") - a) * k;
      const x = needVec(a, "lerp()'s first thing"), y = needVec(b, "lerp()'s second thing");
      return makeVec(x.map((v, i) => v + (y[i] - v) * k));
    }),
    // Text
    tostring: N("tostring", ([v]) => toStr(v)),
    tonumber: N("tonumber", ([v]) => { const n = typeof v === "number" ? v : Number(String(v ?? "").trim()); return v !== "" && Number.isFinite(n) ? n : null; }),
    upper: N("upper", ([s]) => toStr(s).toUpperCase()),
    lower: N("lower", ([s]) => toStr(s).toLowerCase()),
    sub: N("sub", ([s, i, j]) => {
      s = toStr(s);
      const a = typeof i === "number" ? (i < 0 ? s.length + i : i - 1) : 0;
      const b = typeof j === "number" ? (j < 0 ? s.length + j + 1 : j) : s.length;
      return s.slice(Math.max(0, a), Math.max(0, b));
    }),
    split: N("split", ([s, sep]) => BTable.list(toStr(s).split(typeof sep === "string" ? sep : " ").slice(0, 5000))),
    join: N("join", ([t, sep]) => {
      if (!(t instanceof BTable)) throw new ScriptError("join() needs a list");
      const out = [];
      for (let i = 1; i <= t.length; i++) out.push(toStr(t.get(i)));
      return out.join(typeof sep === "string" ? sep : "").slice(0, 20000);
    }),
    // Colors
    rgb: N("rgb", (a) => "#" + [0, 1, 2].map((i) => Math.round(Math.max(0, Math.min(255, num(a[i] ?? 0, "rgb")))).toString(16).padStart(2, "0")).join("")),
    hsv: N("hsv", ([h, s, v]) => {
      h = (((num(h, "hsv") % 360) + 360) % 360) / 60; s = clamp01(s == null ? 1 : num(s, "hsv")); v = clamp01(v == null ? 1 : num(v, "hsv"));
      return "#" + [5, 3, 1].map((n) => { const k = (n + h) % 6; return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))).toString(16).padStart(2, "0"); }).join("");
    }),
    // Lists
    sort: N("sort", ([t, how, dir], ctx) => {
      if (!(t instanceof BTable)) throw new ScriptError("sort() needs a list first");
      const items = Array.from({ length: t.length }, (_, i) => t.get(i + 1));
      if (how === "up" || how === "down") { dir = how; how = null; }
      const flip = dir === "down" ? -1 : 1;
      const cmp = (a, b) => (typeof a === typeof b && (typeof a === "number" || typeof a === "string") ? (a < b ? -1 : a > b ? 1 : 0) : a == null ? (b == null ? 0 : 1) : b == null ? -1 : 0);
      const key = (x) => (typeof how !== "string" ? x : x instanceof BTable || x instanceof Host ? x.get(how) : null);
      if (how != null && typeof how !== "string") {
        needFn(how, "sort");
        const first = (a, b) => { const v = callNow(how, [a, b], ctx); return v !== null && v !== false; };
        items.sort((a, b) => (first(a, b) ? -1 : first(b, a) ? 1 : 0));
      } else {
        if (how == null && items.some((x) => typeof x !== "number" && typeof x !== "string")) throw new ScriptError('To sort a list of tables, players or parts, say what to sort by: sort(list, "name") or sort(list, function(a, b) return a.score > b.score end)');
        items.sort((a, b) => flip * cmp(key(a), key(b)));
      }
      items.forEach((x, i) => t.map.set(i + 1, x));
      return t;
    }),
    shuffle: N("shuffle", ([t]) => {
      if (!(t instanceof BTable)) throw new ScriptError("shuffle() needs a list");
      for (let i = t.length; i > 1; i--) { const j = 1 + Math.floor(Math.random() * i), a = t.get(i); t.map.set(i, t.get(j)); t.map.set(j, a); }
      return t;
    }),
    keys: N("keys", ([t]) => { if (!(t instanceof BTable)) throw new ScriptError("keys() needs a table"); return BTable.list([...t.map.keys()]); }),
    indexof: N("indexof", ([t, v]) => {
      if (typeof t === "string") { const i = t.indexOf(toStr(v)); return i < 0 ? null : i + 1; }
      if (!(t instanceof BTable)) throw new ScriptError("indexof() needs a list or text first");
      for (const [k, x] of t.map) if (x === v) return k;
      return null;
    }),
    insert: N("insert", ([t, v]) => {
      if (!(t instanceof BTable)) throw new ScriptError("insert() needs a list first");
      t.set(t.length + 1, v ?? null);
    }),
    remove: N("remove", ([t, i]) => {
      if (!(t instanceof BTable)) throw new ScriptError("remove() needs a list first");
      const n = t.length;
      const at = typeof i === "number" ? i : n;
      if (at < 1 || at > n) return null;
      const v = t.get(at);
      for (let k = at; k < n; k++) t.set(k, t.get(k + 1));
      t.set(n, null);
      return v;
    }),
    count: N("count", ([t]) => (t instanceof BTable ? t.map.size : typeof t === "string" ? t.length : 0)),
    contains: N("contains", ([t, v]) => {
      if (typeof t === "string") return t.includes(toStr(v));
      if (t instanceof BTable) { for (const x of t.map.values()) if (x === v) return true; return false; }
      return false;
    }),
    reward: N("reward", ([p, name]) => {
      const uid = needPlayer(p, "reward");
      if (!rewardsOn) throw new ScriptError("reward() only works in games made by a mod");
      if (typeof name !== "string" || !Number.isInteger(rewards[name])) {
        const list = Object.keys(rewards);
        throw new ScriptError(list.length ? `There's no reward called "${toStr(name)}". This game has: ${list.map((n) => `"${n}"`).join(", ")}` : "This game has no rewards yet. Add some in Game settings.");
      }
      act(uid, "reward", [name]);
    }),
    pick: N("pick", ([t]) => {
      if (!(t instanceof BTable)) throw new ScriptError("pick() needs a list");
      const n = t.length;
      return n ? t.get(1 + Math.floor(Math.random() * n)) : null;
    }),
  };
  for (const [k, f] of Object.entries(NPC_DO)) {
    builtins[k] = N(k, (args, ctx) => {
      // nearest() and findnear() also work in other scripts, measured from the part they're in.
      if (k === "nearest" || k === "findnear") return f(ctx.script?.parent ? npcs.get(ctx.script.parent) || null : null, args, ctx);
      return f(selfNpc(ctx, k), args, ctx);
    });
  }
  for (const k of Object.keys(FUNCTIONS)) if (!builtins[k]) console.warn("script builtin missing:", k);

  // ── Running scripts (host only) ──
  let interp = null;
  const threads = [];
  function ctxFor(script, top = false) {
    return {
      steps: 0, depth: 0, line: 0, script, globals: script.globals,
      onEvent: top ? (event, fn, line) => {
        const ev = EVENTS[event];
        if (!ev) throw new ScriptError(`There's no "${event}" event. Events: ${Object.keys(EVENTS).join(", ")}`, line);
        if (ev.where === "npc" && !npcs.get(script.parent)) throw new ScriptError(`"on ${event}" is meant for a script inside an NPC`, line);
        if (ev.where === "part" && !script.parent) throw new ScriptError(`"on ${event}" only works in a script inside a part`, line);
        (script.handlers[event] ||= []).push(fn);
      } : null,
    };
  }
  function resume(th, value) {
    th.ctx.steps = 0;
    let r;
    const { result } = th;
    th.until = th.result = null;
    try { r = th.gen.next(result ? result() : value); } catch (e) {
      th.dead = true;
      if (e instanceof ScriptError) output("error", e.message, th.ctx.script, e.line || th.ctx.line);
      else {
        console.error(e);
        output("error", "Something went wrong inside the game (" + (e?.message || e) + ")", th.ctx.script, th.ctx.line);
        // The physics engine itself crashed: it can't be used any more, so let the game stop cleanly.
        if (typeof WebAssembly !== "undefined" && e instanceof WebAssembly.RuntimeError) throw e;
      }
      return;
    }
    if (r.done) { th.dead = true; return; }
    if (r.value instanceof Yield) { th.until = r.value.until; th.result = r.value.result; }
    th.wakeAt = now() + (r.value instanceof Yield ? r.value.seconds : 0);
    th.waitedFrom = now();
  }
  function spawn(gen, ctx) {
    if (threads.length >= MAX_THREADS) {
      output("error", `Too many scripts waiting at once (over ${MAX_THREADS}). Is something starting loops over and over?`, ctx.script);
      return;
    }
    const th = { gen, ctx, wakeAt: 0, dead: false };
    resume(th);
    if (!th.dead) threads.push(th);
  }
  function fire(event, args, onlyParent = null) {
    if (!running) return;
    for (const s of scripts.slice()) {
      if (onlyParent && s.parent !== onlyParent) continue;
      for (const fn of s.handlers[event] || []) { const ctx = ctxFor(s); spawn(interp.callFunction(fn, args, ctx), ctx); }
    }
  }
  let resuming = false; // taking over from another player
  let present = new Set(); // who we've fired "join" for
  function startScripts() {
    running = true;
    shared = new BTable();
    interp = new Interpreter({ globals: { ...builtins, shared } });
    freeData.clear();
    doomed = [];
    newScripts = [];
    signals = [];
    listeners = [];
    heldKeys.clear();
    keyTimers = [];
    uiInfo.clear();
    ui.clear();
    npcs.start(resuming);
    for (const s of scripts) prepare(s);
    for (const s of scripts.slice()) begin(s);
    present = new Set(); // join fires for everyone here on the next frame
  }
  // Give a script its own variables, and get its part ready for its events.
  function prepare(s) {
    s.handlers = {};
    if (s.missing) { output("info", `"${s.name}" isn't running: its toolbox model was deleted.`, s); return; }
    if (!s.chunk) { output("error", s.parseError.message, s, s.parseError.line); return; }
    s.globals = interp.newGlobals();
    s.globals.vars.set("script", BTable.from({ name: s.name }));
    const lp = s.parent ? byId.get(s.parent) : null, n = s.parent ? npcs.get(s.parent) : null;
    s.globals.vars.set("part", lp ? partHost(lp) : npcHost(n));
    if (n) s.globals.vars.set("npc", npcHost(n));
    if (lp && s.events.has("hit")) physics.watchHit(lp);
  }
  function begin(s) {
    if (!s.chunk || (s.parent && !parentOf(s.parent))) return; // (its part was destroyed)
    const ctx = ctxFor(s, true);
    spawn(interp.runChunk(s.chunk, s.globals, ctx), ctx);
  }
  function stopScripts() {
    running = false;
    threads.length = 0;
    newScripts = [];
    doomed = [];
    for (let i = scripts.length - 1; i >= 0; i--) { scripts[i].handlers = {}; if (scripts[i].cloned) scripts.splice(i, 1); }
  }

  // ── Seats: who's driving, and which keys they hold ──
  const seatInputs = new Map(); // seat id → { uid, throttle, steer } (from other players' games)
  let seatQueue = []; // key changes from other players, waiting for their frame: [seat id, input]
  function dropSeatInput(id) { seatInputs.delete(id); seatQueue = seatQueue.filter((q) => q[0] !== id); }
  function nextSeatInputs() {
    const done = new Set();
    seatQueue = seatQueue.filter(([id, v]) => { if (done.has(id)) return true; done.add(id); seatInputs.set(id, v); return false; });
  }
  function seatInputOf(id) {
    if (player.seat?.id === id) return { uid: me, ...player.seatInput };
    const r = seatInputs.get(id);
    const n = npcAct.inSeat(id), holder = room?.seats?.holder?.(id);
    if (n && !holder) return { uid: `npc:${n.id}`, throttle: n.throttle, steer: n.steer };
    if (r && (!holder || holder === r.uid) && peopleNow.has(r.uid)) return r;
    return { uid: holder && holder !== me ? holder : null, throttle: 0, steer: 0 };
  }
  let mySeat = null, lastInput = "", inputTimer = 0;
  function trackSeat(dt) {
    const id = player.seat?.id || null;
    if (id !== mySeat) {
      if (mySeat) { local("getup", mySeat); if (!isHost) room?.sendScriptEvent("seat", mySeat, "x"); }
      mySeat = id;
      lastInput = "";
      if (id) local("sit", id);
    }
    if (!id || isHost || !room) return;
    // Tell the script host which keys we're holding (when they change, and now and then).
    const inp = player.seatInput;
    const s = `${inp.throttle},${inp.steer}`;
    inputTimer += dt;
    if (s !== lastInput || inputTimer > 1) { lastInput = s; inputTimer = 0; room.sendScriptEvent("seat", id, s); }
  }

  // ── Events ──
  // Something happened to us: the host runs it here, everyone else tells the host.
  function local(event, part = null, text = null) {
    if (event === "press" && isHost) { pressed(me, text); return; }
    if (isHost) fire(event, text != null ? [playerHost(me), text] : [playerHost(me)], part);
    else room?.sendScriptEvent(event, part, text);
  }
  player.hooks.touch = (lp) => { if (inSet(touchers, lp)) local("touch", lp.id); };
  player.hooks.untouch = (lp) => { if (inSet(touchers, lp)) local("untouch", lp.id); };
  const bumps = []; // "on hit", from the physics step: handled on our next update
  physics.onHit((p, other, speed) => { if (running && bumps.length < 200) bumps.push([p, other, speed]); });
  tools.scriptApi.onDied = (by, how) => (isHost ? playerDied(me, by, how) : local("died", null, `${by}|${how}`));
  function playerDied(uid, by, how) {
    fire("died", [playerHost(uid), by !== uid ? bodyHost(by) : null, /^[a-z]{1,12}$/.test(how) ? how : "script"]);
  }
  tools.scriptApi.onSpawn = () => local("spawn");
  let wasWon = player.won;
  if (room) {
    // Host: events from other players.
    room.watchScriptEvents((ev) => {
      if (!isHost || ev.uid === me || !peopleNow.has(ev.uid)) return;
      const p = playerHost(ev.uid);
      if (ev.event === "seat" && ev.part) {
        if (ev.text === "x") { dropSeatInput(ev.part); return; }
        const [t, st] = String(ev.text || "").split(",").map(Number);
        // One change per frame, so a quick tap that arrives all at once still gets noticed.
        if (seatQueue.length < 100) seatQueue.push([ev.part, { uid: ev.uid, throttle: Math.sign(t) || 0, steer: Math.sign(st) || 0 }]);
        return;
      }
      if (ev.event === "sit" || ev.event === "getup") {
        if (ev.part) fire(ev.event, [p], ev.part);
        if (ev.event === "getup" && seatInputs.get(ev.part)?.uid === ev.uid) dropSeatInput(ev.part);
        return;
      }
      if (ev.event === "touch" || ev.event === "untouch" || ev.event === "click") {
        if (ev.part && inSet(ev.event === "click" ? clickable : touchers, parentOf(ev.part))) fire(ev.event, [p], ev.part);
      } else if (ev.event === "key" || ev.event === "keyup") { if (ev.text && ev.text.length <= 6) gotKey(ev.uid, ev.event, ev.text); }
      else if (ev.event === "npchit") {
        const n = npcs.get(ev.part), [d, w] = String(ev.text || "").split(",");
        if (n && TOOLS[w] && Number(d) > 0 && Number(d) <= 100) npcs.hurt(n, Number(d), ev.uid, w);
      } else if (ev.event === "press") pressed(ev.uid, ev.text || "");
      else if (ev.event === "died") playerDied(ev.uid, ...String(ev.text || "|script").split("|"));
      else if (ev.event === "chat") fire("chat", [p, ev.text || ""]);
      else if (["spawn", "win"].includes(ev.event)) fire(ev.event, [p]);
    });
    // Everyone: what the host asks of us.
    room.watchCommands((cmd) => {
      if (cmd.from === me && cmd.c !== "out") return; // we already did it
      applyCommand(cmd.c, cmd.args, cmd.from);
    });
    // Everyone but the host: part changes (also brings late joiners up to date).
    room.watchPartState((id, v) => { world.partState.set(id, v); if (!isHost) applyPartState(id, v); });
    room.watchBroken((list) => { const made = physics.breakWelds(list); sync?.adopt(made); });
  }
  // Moving parts glide to where the host put them.
  const glide = new Map(); // part id → where it's going: { to: [x, y, z], quat, size }
  function applyPartState(id, v) {
    const p = byId.get(id);
    if (!p) return;
    let look = false;
    if (typeof v.c === "string" && /^#[0-9a-f]{6}$/.test(v.c) && v.c !== p.color) { p.color = v.c; look = true; }
    if (typeof v.tr === "number" && v.tr !== (p.transparency || 0)) { p.transparency = clamp01(v.tr); look = true; }
    if (typeof v.co === "boolean" && v.co !== (p.collide !== false)) { physics.setCollide(p, v.co); look = true; }
    if (typeof v.an === "boolean" && v.an !== (p.anchored !== false)) { const made = physics.setAnchored(p, v.an); sync?.adopt(made); }
    if (typeof v.tm === "string" && p.kind === "spawn") p.team = v.tm || undefined;
    if (typeof v.n === "string") p.name = cleanName(v.n);
    if ([v.sx, v.sy, v.sz].every(Number.isFinite)) {
      const s = [v.sx, v.sy, v.sz];
      if (s.some((n, i) => Math.abs(n - p.size[i]) > 1e-3)) glide.set(id, { ...glide.get(id), size: s.map((n) => Math.max(0.2, Math.min(2048, n))) });
    }
    if (p.entry.type !== "dynamic") {
      if ([v.px, v.py, v.pz].every(Number.isFinite)) glide.set(id, { ...glide.get(id), to: [v.px, v.py, v.pz] });
      if ([v.rx, v.ry, v.rz].every(Number.isFinite)) glide.set(id, { ...glide.get(id), quat: anglesQuat([v.rx, v.ry, v.rz]) });
    }
    if (look) restyle(p);
  }
  function glideParts(dt) {
    const k = 1 - Math.exp(-dt * 18);
    for (const [id, g] of glide) {
      const p = byId.get(id);
      if (!p || p.entry.removed) { glide.delete(id); continue; }
      if (g.size) {
        const off = Math.max(...g.size.map((v, i) => Math.abs(v - p.size[i])));
        physics.resizePart(p, off < 0.02 ? g.size : p.size.map((v, i) => v + (g.size[i] - v) * k));
        restyle(p);
        if (off < 0.02) delete g.size;
      }
      let to = null, quat = null;
      if (g.to && p.entry.type !== "dynamic") {
        const d = Math.hypot(...g.to.map((v, i) => v - p.pos[i]));
        if (d > 0.01) to = d > 30 || d < 0.03 ? g.to : p.pos.map((v, i) => v + (g.to[i] - v) * k);
      }
      if (g.quat && p.entry.type !== "dynamic") {
        const a = p.wq.angleTo(g.quat);
        if (a > 0.002) quat = a < 0.006 ? g.quat : p.wq.clone().slerp(g.quat, k);
      }
      if (to || quat) { const made = physics.movePart(p, to, quat); sync?.adopt(made); }
      else if (!g.size) glide.delete(id);
    }
  }

  // Clicking parts that have "on click".
  const ray = new THREE.Raycaster();
  const mouse = new THREE.Vector2();
  let mouseIn = false, hoverDirty = false, downAt = null, hovering = false;
  const listen = new AbortController();
  const opts = { signal: listen.signal };
  function pickClickable() {
    if (!clickable.size) return null;
    ray.setFromCamera(mouse, camera);
    const meshes = [];
    for (const p of physics.live) if (inSet(clickable, p) && p.mesh?.visible) meshes.push(p.mesh);
    const hit = ray.intersectObjects(meshes, false)[0];
    // NPCs you can click
    let who = null, whoAt = hit ? hit.distance : Infinity;
    for (const b of npcs.boxes()) {
      const n = npcs.get(npcId(b.uid)), at = inSet(clickable, n) && ray.ray.intersectBox(b.box, new THREE.Vector3());
      if (at && at.distanceTo(ray.ray.origin) < whoAt && player.pos.distanceTo(n.pos) < CLICK_RANGE) { who = n; whoAt = at.distanceTo(ray.ray.origin); }
    }
    if (who) return who;
    if (!hit) return null;
    const lp = physics.live.find((p) => p.mesh === hit.object);
    if (!lp || player.pos.distanceTo(new THREE.Vector3(...lp.pos)) > CLICK_RANGE + Math.max(...lp.size) / 2) return null;
    return lp;
  }
  canvas.addEventListener("pointermove", (e) => {
    const r = canvas.getBoundingClientRect();
    mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    mouseIn = true;
    hoverDirty = true;
  }, opts);
  canvas.addEventListener("pointerleave", () => { mouseIn = false; hoverDirty = true; }, opts);
  canvas.addEventListener("pointerdown", (e) => { if (e.button === 0) downAt = [e.clientX, e.clientY]; }, opts);
  canvas.addEventListener("pointerup", (e) => {
    if (e.button !== 0 || !downAt) return;
    const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]);
    downAt = null;
    if (moved > 6 || tools.scriptApi.dead) return; // that was a camera drag
    const lp = pickClickable();
    if (lp) local("click", lp.id);
  }, opts);

  if (usesKeys) {
    const typing = (e) => e.target.closest?.("textarea, select, input:not([type=checkbox]):not([type=color]):not([type=button])");
    addEventListener("keydown", (e) => {
      const k = keyName(e);
      if (!k || e.repeat || typing(e) || ((e.ctrlKey || e.metaKey) && k !== "ctrl") || (MOVE_KEYS.includes(k) && !mentioned(k))) return;
      if (myKeys.has(k)) return;
      myKeys.add(k);
      keyEvent("key", k);
    }, opts);
    addEventListener("keyup", (e) => { const k = keyName(e); if (k && myKeys.delete(k)) keyEvent("keyup", k); }, opts);
    addEventListener("blur", () => { for (const k of myKeys) keyEvent("keyup", k); myKeys.clear(); }, opts);
  }

  // ── Every frame ──
  let sendTimer = 0, outTimer = 0, ready = !room, decided = false;
  room?.roomReady.then(() => { ready = true; });
  function update(dt = 1 / 60) {
    if (room) peopleNow = new Map(room.people().map((p) => [p.uid, p]));
    outTimer += dt;
    if (outTimer > 1) { outTimer = 0; outBudget = 10; }

    // Who runs the scripts?
    if (ready) {
      const host = room ? room.scriptHost() : me;
      const nowHost = host === me;
      if (host != null && nowHost !== isHost) {
        isHost = nowHost;
        if (isHost) { glide.clear(); resuming = decided; if (decided) world.reset(); if (decided) output("info", "You're running this game's scripts now (the last player running them left)."); }
      }
      if (host != null) decided = true;
      if (isHost && !running) startScripts();
      if (!isHost && running) stopScripts();
    }

    board.update(dt, isHost, [...peopleNow.values()]); // teams first, so "on join" already knows them
    if (running) {
      for (const [uid, t, old] of board.takeChanges()) fire("teamchange", [playerHost(uid), teamHost(t), teamHost(old)]);
      // join / leave
      const here = new Set([me, ...peopleNow.keys()]);
      for (const u of here) if (!present.has(u)) { present.add(u); fire("join", [playerHost(u)]); }
      for (const u of [...present]) if (!here.has(u)) {
        present.delete(u);
        const h = playerHosts.get(u);
        if (h) { h.lastName = h.get("name"); fire("leave", [h]); }
        heldKeys.delete(u);
        for (const [id, q] of ui.recs) if (Array.isArray(q.to) && q.to.includes(u)) { q.to = q.to.filter((x) => x !== u); if (q.to.length) ui.change(id); else dropUi(id); }
      }
    }
    trackSeat(dt);
    if (player.won && !wasWon) local("win");
    wasWon = player.won;

    if (running) {
      const t = now();
      nextSeatInputs();
      for (const s of newScripts.splice(0)) if (parentOf(s.parent)) { prepare(s); begin(s); }
      if (doomed.length) { const due = doomed.filter((d) => d.at <= t); doomed = doomed.filter((d) => d.at > t); for (const d of due) { world.destroy(d.lps); d.ids?.forEach(dropUi); d.people?.forEach((n) => npcs.destroy(n)); } }
      world.updateTweens(t);
      for (const [p, other, speed] of bumps.splice(0)) if (!p.gone && !other.gone) fire("hit", [partHost(other), r3(speed)], p.id);
      runTimers();
      for (const k of keyTimers.filter((x) => x.at <= t)) { keyTimers = keyTimers.filter((x) => x !== k); npcKey(k.n, k.k, false); }
      npcAct.update(dt);
      for (const n of npcs.all.values()) if (n.keep && !n.order && !n.dead && !n.seat && !n.fight?.target) n.keep();
      for (const [name, args] of signals.splice(0)) {
        fire("signal", [name, ...args]);
        for (const l of listeners.slice()) if (l.name === name) runFor(l.script, l.fn, args);
      }
      for (const th of threads.slice()) {
        if (th.dead || th.wakeAt > t) continue;
        if (th.until) { // waiting for something (like saves to arrive)
          let go = true;
          try { go = th.until(); } catch (e) { th.result = () => { throw e; }; }
          if (!go) continue;
        }
        resume(th, r3(t - th.waitedFrom));
      }
      for (let i = threads.length - 1; i >= 0; i--) if (threads[i].dead) threads.splice(i, 1);
      sendTimer += dt;
      if (room && sendTimer >= SEND_EVERY) {
        sendTimer = 0;
        if (Object.keys(outgoing).length) {
          room.sendPartState(outgoing);
          for (const k of Object.keys(outgoing)) delete outgoing[k];
        }
      }
      world.sweep(dt);
      world.flush();
      saves.flush(dt);
    } else glideParts(dt);
    npcs.update(dt, isHost && running);
    ui.update(dt, isHost, board.box);

    if (hoverDirty && clickable.size) {
      hoverDirty = false;
      const over = mouseIn && !!pickClickable();
      if (over !== hovering) {
        hovering = over;
        canvas.classList.toggle("can-click", over);
      }
    }
  }

  function chat(text) { local("chat", null, String(text).slice(0, 200)); }

  function dispose() {
    listen.abort();
    stopScripts();
    physics.onHit(null);
    world.dispose();
    npcs.dispose();
    player.seatBlocked = null;
    tools.scriptApi.npcs = null;
    ui.dispose();
    board.dispose();
    saves.dispose();
    player.spawnFor = null;
    player.hooks.touch = player.hooks.untouch = null;
    tools.scriptApi.onDied = tools.scriptApi.onSpawn = null;
    canvas.classList.remove("can-click");
    clearTimeout(msgTimer);
    msgBox.remove();
  }

  return {
    update, chat, dispose, scripts, notify: (text, s = 3) => showMessage(text, s),
    get threads() { return threads.length; },
    get cloned() { return world.alive; }, board, ui, saves, npcs,
    get isHost() { return isHost; },
    get running() { return running; },
  };
}

// player.stats: reading and setting goes straight to the player list.
class StatTable extends BTable {
  constructor(board, uid) { super(); this.board = board; this.uid = uid; }
  get map() { return new Map(this.board ? this.board.statNames(this.uid).map((n) => [n, this.board.getStat(this.uid, n)]) : []); }
  set map(v) { /* made on demand */ }
  get(k) { return typeof k === "string" ? this.board.getStat(this.uid, k) : null; }
  set(k, v) {
    if (typeof k !== "string") throw new ScriptError("A stat needs a name, like player.stats.Kills = 0");
    if (v !== null && !["number", "string", "boolean"].includes(typeof v)) throw new ScriptError(`Stats can be numbers, text or true/false, not ${typeName(v)}`);
    const bad = this.board.setStat(this.uid, k, typeof v === "string" ? v.slice(0, 30) : typeof v === "number" ? r3(v) : v);
    if (bad) throw new ScriptError(bad);
  }
}

const creditArg = (uid, name) => (typeof uid === "string" && uid ? { uid, name: String(name || "Someone").slice(0, 20) } : null);
// npc.stats: like a player's, but only for keeping count (missing ones are 0).
class ZeroTable extends BTable { get(k) { return super.get(k) ?? 0; } }
// A list whose parts can also be found by name.
class PartList extends BTable {
  constructor() { super(); this.names = new Map(); }
  get(k) { const v = super.get(k); return v === null && typeof k === "string" ? this.names.get(k) ?? null : v; }
}
const PART_SETTABLE = { name: 1, color: 1, transparency: 1, collide: 1, anchored: 1, position: 1, rotation: 1, size: 1 };
// Where a line enters a box: { t, n } or null.
function rayBox(o, d, lo, hi, max) {
  let t0 = 0, t1 = max, axis = -1;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) { if (o[i] < lo[i] || o[i] > hi[i]) return null; continue; }
    let a = (lo[i] - o[i]) / d[i], b = (hi[i] - o[i]) / d[i];
    if (a > b) [a, b] = [b, a];
    if (a > t0) { t0 = a; axis = i; }
    t1 = Math.min(t1, b);
    if (t0 > t1) return null;
  }
  return { t: t0, n: [0, 1, 2].map((i) => (i === axis ? -Math.sign(d[i]) : 0)) };
}
const r3 = (n) => Math.round(n * 1000) / 1000;
const DEG = 180 / Math.PI;
const clamp01 = (n) => Math.max(0, Math.min(1, n));
