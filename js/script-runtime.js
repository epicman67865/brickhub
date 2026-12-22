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
import { applyPart, cleanName, cleanPart, quatAngles, anglesQuat, partAngles, KINDS, SHAPES, MATERIALS, distToPart } from "./world.js";
import { createScriptWorld } from "./script-world.js";
import { safeColor } from "./defaults.js";
import { TOOLS } from "./tools.js";
import { el } from "./common.js";

const MAX_THREADS = 1000;
const MAX_CLONES_PER_SECOND = 500;
const CLICK_RANGE = 40;
const SEND_EVERY = 0.1; // seconds between batches of part changes

// rewards: { name: amount } (from the game's settings); rewardsOn: the game's owner is a mod.
// onReward(name, amount): give us that reward (claimed for real in the game, previewed in play-test).
export function createScriptRuntime({ game, scene, physics, player, tools, camera, canvas, hudRoot, myName = "You", onOutput, sync = null, room = null, ownerUid = null,
  rewards = {}, rewardsOn = false, onReward = null }) {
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
      case "driver": { if (p.kind !== "seat") return undefined; const u = seatInputOf(p.id).uid; return u ? playerHost(u) : null; }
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
    const c = safeColor(String(need(v, "string", what)).toLowerCase(), null);
    if (!c) throw new ScriptError(`Colors look like "#ff0000", not "${toStr(v)}"`);
    return c;
  }
  // Part changes the host has made since the last send: id → { c, tr, co, an, n, px.., sx.. }.
  const outgoing = {};
  const queue = (p, props) => { if (room) Object.assign(outgoing[p.id] ||= {}, props); };
  function partSet(p, k, v) {
    if (p.gone && k in PART_SETTABLE) return true; // destroyed: nothing left to change
    switch (k) {
      case "name": p.name = cleanName(String(need(v, "string", "a part's name"))); queue(p, { n: p.name }); return true;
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
      case "kill": api.kill(); break;
      case "damage": api.damage(n(0)); break;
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
      case "boom": if (from !== me) tools.explosions?.explode(new THREE.Vector3(n(0), n(1), n(2)), { by: "game", name: "An explosion", weapon: "blast", welds: Array.isArray(args[3]) ? args[3].map(String).filter((id) => /^[a-z0-9]{1,20}$/.test(id)) : [] }); break;
      case "reward": {
        const name = String(args[0] ?? "");
        if (Number.isInteger(rewards[name])) onReward?.(name, rewards[name]);
        break;
      }
      case "out": onOutput?.({ kind: args[0] === "error" ? "error" : "print", text: String(args[1] ?? ""), script: typeof args[2] === "string" ? args[2] : null, line: n(3) }); break;
    }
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
    const a = asVec(v);
    if (a) return a;
    throw new ScriptError(`${fn}() needs a part, a player or a vector, but got ${typeName(v)}`);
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

  // ── Things scripts make, destroy, weld and animate ──
  const world = createScriptWorld({
    scene, game, physics, player, tools, sync, room,
    fail: (msg) => { throw new ScriptError(msg); },
    onNew: (lps) => { if (isHost) for (const lp of lps) addScriptsOf(lp); },
    onGone: (lp) => {
      const id = lp.id;
      for (const th of threads) if (th.ctx.script?.parent === id) th.dead = true; // its scripts end with it
      for (let i = scripts.length - 1; i >= 0; i--) if (scripts[i].parent === id) { scripts[i].handlers = {}; if (scripts[i].cloned) scripts.splice(i, 1); }
      partHosts.delete(id);
      freeData.delete(id);
      glide.delete(id);
      delete outgoing[id];
    },
  });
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
    kill: N("kill", ([p]) => act(needPlayer(p, "kill"), "kill", [])),
    damage: N("damage", ([p, n]) => act(needPlayer(p, "damage"), "damage", [num(n, "damage", "number of health to take away")])),
    heal: N("heal", ([p, n]) => act(needPlayer(p, "heal"), "heal", [num(n, "heal", "number of health to give")])),
    win: N("win", ([p]) => act(needPlayer(p, "win"), "win", [])),
    respawn: N("respawn", ([p]) => act(needPlayer(p, "respawn"), "respawn", [])),
    teleport: N("teleport", ([p, where]) => {
      const uid = needPlayer(p, "teleport");
      if (where instanceof Host && where.kind === "part") {
        const lp = needPart(where, "teleport");
        act(uid, "tp", [r3(lp.pos[0]), r3(lp.max[1] + 0.05), r3(lp.pos[2])]);
      } else act(uid, "tp", needVec(where, "teleport's second thing").map(r3));
    }),
    give: N("give", ([p, t]) => {
      const uid = needPlayer(p, "give");
      if (!TOOLS[t]) throw new ScriptError(`give() needs a tool name: ${Object.keys(TOOLS).map((k) => `"${k}"`).join(", ")}`);
      act(uid, "give", [t]);
    }),
    take: N("take", ([p, t]) => act(needPlayer(p, "take"), "take", [t ?? null])),
    has: N("has", ([p, t]) => {
      const uid = needPlayer(p, "has");
      return uid === me ? tools.scriptApi.has(t) : (peopleNow.get(uid)?.pack || []).includes(t);
    }),
    players: N("players", () => BTable.list([playerHost(me), ...[...peopleNow.keys()].map(playerHost)])),
    // Messages
    print: N("print", (args, ctx) => { output("print", args.map(toStr).join(" ").slice(0, 2000), ctx.script, ctx.line); }),
    message: N("message", ([p, text, s]) => act(needPlayer(p, "message"), "msg", [toStr(text).slice(0, 300), typeof s === "number" ? s : 3])),
    announce: N("announce", ([text, s]) => {
      const args = [toStr(text).slice(0, 300), typeof s === "number" ? s : 3];
      applyCommand("msg", args);
      if (room) room.sendCommand("*", "msg", args);
    }),
    // Parts
    find: N("find", ([name]) => {
      name = String(need(name, "string", "find()'s name"));
      return partHost(physics.live.find((p) => p.name === name)) || null;
    }),
    findall: N("findall", ([name]) => {
      name = String(need(name, "string", "findall()'s name"));
      return BTable.list(physics.live.filter((p) => p.name === name).map(partHost));
    }),
    explode: N("explode", ([where]) => {
      const at = whereOf(where, "explode");
      if (!tools.explosions) return;
      const welds = tools.explosions.blast(new THREE.Vector3(...at)) || [];
      if (room) {
        let few = welds.slice(0, 60); // (commands are short: the rest arrives as broken welds)
        while (few.join("','").length > 300) few = few.slice(0, -5);
        room.sendCommand("*", "boom", [...at.map(r3), few]);
        room.breakWeldsShared(welds);
      }
    }),
    breakwelds: N("breakwelds", ([p]) => { world.unweld(physics.weldsOn(needPart(p, "breakwelds").id).map((w) => w.id)); }),
    // Making, removing and joining parts
    clone: N("clone", ([what, where]) => {
      const at = where == null ? null : whereOf(where, "clone");
      let src;
      if (typeof what === "string") {
        src = world.designNamed(what);
        if (!src) { // not in the original game: maybe a script made it
          const inGroup = physics.live.filter((p) => world.groupName(p) === what), one = physics.live.find((p) => p.name === what);
          if (!inGroup.length && !one) throw new ScriptError(`clone(): there's no part or group called "${what}"`);
          src = inGroup.length ? world.liveSource(inGroup, what) : world.liveSource([one]);
        }
      } else if (what instanceof BTable) {
        const lps = needParts(what, "clone");
        src = world.liveSource(lps, lps.every((p) => p.group === lps[0].group) ? world.groupName(lps[0]) : null);
      } else src = world.liveSource([needPart(what, "clone")]);
      cloneBudget(src.items.length);
      const parts = world.make(src, at);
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
          case "kind": spec.kind = oneOf(v, Object.keys(KINDS).filter((x) => x !== "tool"), "kind"); break;
          default: throw new ScriptError(`newpart() doesn't know "${toStr(k)}". It takes: name, position, rotation, size, color, transparency, collide, anchored, shape, material, kind`);
        }
      }
      cloneBudget(1);
      const p = cleanPart({ ...spec, id: "x", pos, ang });
      return partHost(world.make({ items: [{ src: "", spec, pos: p.pos, ang: partAngles(p), size: p.size, shape: p.shape }], ids: ["x"], welds: [], group: null }, null)[0]);
    }),
    destroy: N("destroy", ([what, delay]) => {
      if (isPlayer(what)) throw new ScriptError("destroy() is for parts. To kill a player, use kill(player)");
      if (what == null) throw new ScriptError("destroy() needs a part, but got nil (nothing)");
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
      if (!best) return null;
      return BTable.from({ part: best.part, player: best.player, distance: r3(best.distance), normal: makeVec(best.normal.map(r3)), position: makeVec(a.map((v, i) => r3(v + u[i] * best.distance))) });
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
    // Lists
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
        if (ev.where === "part" && !script.parent) throw new ScriptError(`"on ${event}" only works in a script inside a part`, line);
        (script.handlers[event] ||= []).push(fn);
      } : null,
    };
  }
  function resume(th, value) {
    th.ctx.steps = 0;
    let r;
    try { r = th.gen.next(value); } catch (e) {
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
  let present = new Set(); // who we've fired "join" for
  function startScripts() {
    running = true;
    shared = new BTable();
    interp = new Interpreter({ globals: { ...builtins, shared } });
    freeData.clear();
    doomed = [];
    newScripts = [];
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
    const lp = s.parent ? byId.get(s.parent) : null;
    s.globals.vars.set("part", partHost(lp));
    if (lp && s.events.has("hit")) physics.watchHit(lp);
  }
  function begin(s) {
    if (!s.chunk || (s.parent && !byId.get(s.parent))) return; // (its part was destroyed)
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
  function seatInputOf(id) {
    if (player.seat?.id === id) return { uid: me, ...player.seatInput };
    const r = seatInputs.get(id);
    const holder = room?.seats?.holder?.(id);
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
    if (isHost) fire(event, text != null ? [playerHost(me), text] : [playerHost(me)], part);
    else room?.sendScriptEvent(event, part, text);
  }
  player.hooks.touch = (lp) => { if (inSet(touchers, lp)) local("touch", lp.id); };
  player.hooks.untouch = (lp) => { if (inSet(touchers, lp)) local("untouch", lp.id); };
  const bumps = []; // "on hit", from the physics step: handled on our next update
  physics.onHit((p, other, speed) => { if (running && bumps.length < 200) bumps.push([p, other, speed]); });
  tools.scriptApi.onDied = () => local("died");
  tools.scriptApi.onSpawn = () => local("spawn");
  let wasWon = player.won;
  if (room) {
    // Host: events from other players.
    room.watchScriptEvents((ev) => {
      if (!isHost || ev.uid === me || !peopleNow.has(ev.uid)) return;
      const p = playerHost(ev.uid);
      if (ev.event === "seat" && ev.part) {
        if (ev.text === "x") { seatInputs.delete(ev.part); return; }
        const [t, st] = String(ev.text || "").split(",").map(Number);
        seatInputs.set(ev.part, { uid: ev.uid, throttle: Math.sign(t) || 0, steer: Math.sign(st) || 0 });
        return;
      }
      if (ev.event === "sit" || ev.event === "getup") {
        if (ev.part) fire(ev.event, [p], ev.part);
        if (ev.event === "getup" && seatInputs.get(ev.part)?.uid === ev.uid) seatInputs.delete(ev.part);
        return;
      }
      if (ev.event === "touch" || ev.event === "untouch" || ev.event === "click") {
        if (ev.part && inSet(ev.event === "click" ? clickable : touchers, byId.get(ev.part))) fire(ev.event, [p], ev.part);
      } else if (ev.event === "chat") fire("chat", [p, ev.text || ""]);
      else if (["died", "spawn", "win"].includes(ev.event)) fire(ev.event, [p]);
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
        if (isHost) { glide.clear(); if (decided) world.reset(); if (decided) output("info", "You're running this game's scripts now (the last player running them left)."); }
      }
      if (host != null) decided = true;
      if (isHost && !running) startScripts();
      if (!isHost && running) stopScripts();
    }

    if (running) {
      // join / leave
      const here = new Set([me, ...peopleNow.keys()]);
      for (const u of here) if (!present.has(u)) { present.add(u); fire("join", [playerHost(u)]); }
      for (const u of [...present]) if (!here.has(u)) {
        present.delete(u);
        const h = playerHosts.get(u);
        if (h) { h.lastName = h.get("name"); fire("leave", [h]); }
      }
    }
    trackSeat(dt);
    if (player.won && !wasWon) local("win");
    wasWon = player.won;

    if (running) {
      const t = now();
      for (const s of newScripts.splice(0)) if (byId.get(s.parent)) { prepare(s); begin(s); }
      if (doomed.length) { const due = doomed.filter((d) => d.at <= t); doomed = doomed.filter((d) => d.at > t); for (const d of due) world.destroy(d.lps); }
      world.updateTweens(t);
      for (const [p, other, speed] of bumps.splice(0)) if (!p.gone && !other.gone) fire("hit", [partHost(other), r3(speed)], p.id);
      for (const th of threads.slice()) {
        if (th.dead || th.wakeAt > t) continue;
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
    } else glideParts(dt);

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
    player.hooks.touch = player.hooks.untouch = null;
    tools.scriptApi.onDied = tools.scriptApi.onSpawn = null;
    canvas.classList.remove("can-click");
    clearTimeout(msgTimer);
    msgBox.remove();
  }

  return {
    update, chat, dispose, scripts, notify: (text, s = 3) => showMessage(text, s),
    get threads() { return threads.length; },
    get cloned() { return world.alive; },
    get isHost() { return isHost; },
    get running() { return running; },
  };
}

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
