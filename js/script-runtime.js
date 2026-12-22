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
import { applyPart, cleanName } from "./world.js";
import { safeColor } from "./defaults.js";
import { TOOLS } from "./tools.js";
import { el } from "./common.js";

const MAX_THREADS = 400;
const CLICK_RANGE = 40;
const SEND_EVERY = 0.1; // seconds between batches of part changes

// rewards: { name: amount } (from the game's settings); rewardsOn: the game's owner is a mod.
// onReward(name, amount): give us that reward (claimed for real in the game, previewed in play-test).
export function createScriptRuntime({ game, physics, player, tools, camera, canvas, hudRoot, myName = "You", onOutput, sync = null, room = null, ownerUid = null,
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
  let byId = new Map(physics.live.map((p) => [p.id, p]));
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
  // Part changes the host has made since the last send: id → { c, tr, co, an, n, px.., sx.. }.
  const outgoing = {};
  const queue = (p, props) => { if (room) Object.assign(outgoing[p.id] ||= {}, props); };
  function partSet(p, k, v) {
    switch (k) {
      case "name": p.name = cleanName(String(need(v, "string", "a part's name"))); queue(p, { n: p.name }); return true;
      case "color": {
        const c = safeColor(String(need(v, "string", "a color")).toLowerCase(), null);
        if (!c) throw new ScriptError(`Colors look like "#ff0000", not "${toStr(v)}"`);
        p.color = c; restyle(p); queue(p, { c }); return true;
      }
      case "transparency": p.transparency = clamp01(need(v, "number", "transparency")); restyle(p); queue(p, { tr: r3(p.transparency) }); return true;
      case "collide": physics.setCollide(p, !!need(v, "boolean", "collide")); restyle(p); queue(p, { co: p.collide }); return true;
      case "anchored": {
        const on = !!need(v, "boolean", "anchored");
        { const made = physics.setAnchored(p, on); sync?.adopt(made); }
        queue(p, { an: on });
        return true;
      }
      case "position": {
        const to = needVec(v, "position");
        if (p.entry.type === "dynamic") { // loose: take it over and move it; object sync tells everyone
          sync?.claim(p.entry, true);
          physics.movePart(p, to);
          sync?.send(p.entry);
        } else {
          physics.movePart(p, to);
          queue(p, { px: r3(to[0]), py: r3(to[1]), pz: r3(to[2]) });
        }
        return true;
      }
      case "velocity": physics.setVel(looseEntry(p, "velocity"), needVec(v, "velocity")); return true;
      case "rotvelocity": physics.setAngVel(looseEntry(p, "rotvelocity"), needVec(v, "rotvelocity").map((n) => n / DEG)); return true;
      case "upright": physics.setUpright(looseEntry(p, "upright"), !!need(v, "boolean", "upright")); return true;
      case "size": {
        let s = needVec(v, "size").map((n) => Math.max(0.2, Math.min(2048, n)));
        if (p.shape === "ball") s = [s[0], s[0], s[0]];
        if (p.shape === "cylinder") s = [s[0], s[1], s[0]];
        physics.resizePart(p, s);
        restyle(p);
        queue(p, { sx: r3(s[0]), sy: r3(s[1]), sz: r3(s[2]) });
        return true;
      }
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
      case "boom": if (from !== me) tools.explosions?.explode(new THREE.Vector3(n(0), n(1), n(2)), { by: "game", name: "An explosion", weapon: "blast", welds: Array.isArray(args[3]) ? args[3].filter(Number.isInteger) : [] }); break;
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
    return byId.get(v.id);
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
    if (v instanceof Host && v.kind === "part") return [...byId.get(v.id).pos];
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
        const lp = byId.get(where.id);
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
        room.sendCommand("*", "boom", [...at.map(r3), welds.slice(0, 60)]);
        room.breakWeldsShared(welds);
      }
    }),
    breakwelds: N("breakwelds", ([p]) => {
      const lp = needPart(p, "breakwelds");
      const list = [];
      physics.welds.forEach(([a, b], i) => { if (a === lp.id || b === lp.id) list.push(i); });
      { const made = physics.breakWelds(list); sync?.adopt(made); }
      room?.breakWeldsShared(list);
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
    for (const s of scripts) {
      if (onlyParent && s.parent !== onlyParent) continue;
      for (const fn of s.handlers[event] || []) { const ctx = ctxFor(s); spawn(interp.callFunction(fn, args, ctx), ctx); }
    }
  }
  let present = new Set(); // who we've fired "join" for
  function startScripts() {
    running = true;
    shared = new BTable();
    interp = new Interpreter({ globals: { ...builtins, shared } });
    for (const s of scripts) {
      s.handlers = {};
      if (s.missing) { output("info", `"${s.name}" isn't running: its toolbox model was deleted.`, s); continue; }
      if (!s.chunk) { output("error", s.parseError.message, s, s.parseError.line); continue; }
      s.globals = interp.newGlobals();
      s.globals.vars.set("script", BTable.from({ name: s.name }));
      s.globals.vars.set("part", s.parent ? partHost(byId.get(s.parent)) : null);
    }
    for (const s of scripts) if (s.chunk) { const ctx = ctxFor(s, true); spawn(interp.runChunk(s.chunk, s.globals, ctx), ctx); }
    present = new Set(); // join fires for everyone here on the next frame
  }
  function stopScripts() {
    running = false;
    threads.length = 0;
    for (const s of scripts) s.handlers = {};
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
  player.hooks.touch = (lp) => { if (touchers.has(lp.id)) local("touch", lp.id); };
  player.hooks.untouch = (lp) => { if (touchers.has(lp.id)) local("untouch", lp.id); };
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
        if (ev.part && (ev.event === "click" ? clickable : touchers).has(ev.part)) fire(ev.event, [p], ev.part);
      } else if (ev.event === "chat") fire("chat", [p, ev.text || ""]);
      else if (["died", "spawn", "win"].includes(ev.event)) fire(ev.event, [p]);
    });
    // Everyone: what the host asks of us.
    room.watchCommands((cmd) => {
      if (cmd.from === me && cmd.c !== "out") return; // we already did it
      applyCommand(cmd.c, cmd.args, cmd.from);
    });
    // Everyone but the host: part changes (also brings late joiners up to date).
    room.watchPartState((id, v) => { if (!isHost) applyPartState(id, v); });
    room.watchBroken((list) => { const made = physics.breakWelds(list); sync?.adopt(made); });
  }
  // Moving parts glide to where the host put them.
  const glide = new Map(); // part id → target [x, y, z]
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
      if (s.some((n, i) => Math.abs(n - p.size[i]) > 1e-3)) { physics.resizePart(p, s.map((n) => Math.max(0.2, Math.min(2048, n)))); look = true; }
    }
    if ([v.px, v.py, v.pz].every(Number.isFinite) && p.entry.type !== "dynamic") glide.set(id, [v.px, v.py, v.pz]);
    if (look) restyle(p);
  }
  function glideParts(dt) {
    for (const [id, to] of glide) {
      const p = byId.get(id);
      if (!p || p.entry.removed) { glide.delete(id); continue; }
      const d = Math.hypot(to[0] - p.pos[0], to[1] - p.pos[1], to[2] - p.pos[2]);
      if (d < 0.01) { glide.delete(id); continue; }
      const k = d > 30 ? 1 : 1 - Math.exp(-dt * 18);
      physics.movePart(p, p.pos.map((v, i) => v + (to[i] - v) * k));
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
    for (const id of clickable) { const p = byId.get(id); if (p?.mesh?.visible) meshes.push(p.mesh); }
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
    byId = new Map(physics.live.map((p) => [p.id, p]));
    if (room) peopleNow = new Map(room.people().map((p) => [p.uid, p]));
    outTimer += dt;
    if (outTimer > 1) { outTimer = 0; outBudget = 10; }

    // Who runs the scripts?
    if (ready) {
      const host = room ? room.scriptHost() : me;
      const nowHost = host === me;
      if (host != null && nowHost !== isHost) {
        isHost = nowHost;
        if (isHost) { glide.clear(); if (decided) output("info", "You're running this game's scripts now (the last player running them left)."); }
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
    player.hooks.touch = player.hooks.untouch = null;
    tools.scriptApi.onDied = tools.scriptApi.onSpawn = null;
    canvas.classList.remove("can-click");
    clearTimeout(msgTimer);
    msgBox.remove();
  }

  return {
    update, chat, dispose, scripts, notify: (text, s = 3) => showMessage(text, s),
    get threads() { return threads.length; },
    get isHost() { return isHost; },
    get running() { return running; },
  };
}

const r3 = (n) => Math.round(n * 1000) / 1000;
const DEG = 180 / Math.PI;
const clamp01 = (n) => Math.max(0, Math.min(1, n));
