// BrickScript: a small Lua-like language for BrickHub games.
//
// Safety: scripts can only touch values made by the language itself (numbers, strings, tables,
// functions) and "host objects" (players, parts) whose properties are an explicit allow-list.
// No JavaScript object is ever indexed by a name a script chose. Scripts can't run forever
// either: each run gets a step budget and must wait() to keep going.

// ── Errors ──
export class ScriptError extends Error {
  constructor(message, line = 0, col = 0) {
    super(message);
    this.line = line;
    this.col = col;
  }
}

// ── Values ──
// nil = null, booleans, numbers, strings, BTable, BFunction (script function),
// Native (built-in function), Host (player/part/...: get/set through an allow-list).
export class BTable {
  constructor() { this.map = new Map(); }
  static key(k) { return typeof k === "number" && Number.isInteger(k) ? k : k; }
  get(k) { const v = this.map.get(k); return v === undefined ? null : v; }
  set(k, v) {
    if (k === null || (typeof k === "number" && Number.isNaN(k))) throw new ScriptError("A table key can't be nil");
    if (v === null) this.map.delete(k);
    else {
      if (!this.map.has(k) && this.map.size >= MAX_TABLE) throw new ScriptError(`Tables can hold at most ${MAX_TABLE} things`);
      this.map.set(k, v);
    }
  }
  get length() { let n = 0; while (this.map.has(n + 1)) n++; return n; }
  static list(items) { const t = new BTable(); items.forEach((v, i) => { if (v !== null && v !== undefined) t.map.set(i + 1, v); }); return t; }
  static from(obj) { const t = new BTable(); for (const [k, v] of Object.entries(obj)) if (v !== null && v !== undefined) t.map.set(k, v); return t; }
}
export class BFunction {
  constructor(name, params, body, scope, script) { this.name = name; this.params = params; this.body = body; this.scope = scope; this.script = script; }
}
export class Native {
  // fn(args, ctx) → value, or a Yield to pause the script (wait).
  constructor(name, fn) { this.name = name; this.fn = fn; }
}
export class Host {
  // kind: "player" / "part" ...; get(key) → value or undefined (unknown); set(key, value) → true/false.
  constructor(kind, get, set = () => false, id = null) { this.kind = kind; this.get = get; this.set = set; this.id = id; }
}
// Pause the script: for some seconds, or until until() is true (then the call gives result()).
export class Yield { constructor(seconds, until = null, result = null) { this.seconds = seconds; this.until = until; this.result = result; } }

const MAX_TABLE = 10000;
const MAX_STRING = 20000;
const MAX_DEPTH = 120;

export function typeName(v) {
  if (v === null || v === undefined) return "nil";
  if (typeof v === "boolean") return "boolean";
  if (typeof v === "number") return "number";
  if (typeof v === "string") return "string";
  if (v instanceof BTable) return "table";
  if (v instanceof BFunction || v instanceof Native) return "function";
  if (v instanceof Host) return v.kind;
  return "value";
}
export function toStr(v) {
  if (v === null || v === undefined) return "nil";
  if (typeof v === "number") {
    if (Number.isInteger(v)) return String(v);
    return String(Number(v.toPrecision(10)));
  }
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (v instanceof BTable) {
    const parts = [];
    let i = 0;
    for (const [k, val] of v.map) {
      if (i++ >= 20) { parts.push("…"); break; }
      parts.push(typeof k === "number" ? toStr(val) : `${toStr(k)} = ${toStr(val)}`);
    }
    return `{${parts.join(", ")}}`;
  }
  if (v instanceof BFunction) return `function ${v.name || ""}`.trim();
  if (v instanceof Native) return `function ${v.name}`;
  if (v instanceof Host) { const n = v.get("name"); return n != null ? `${v.kind} ${n}` : v.kind; }
  return "?";
}
// Things with a text() (teams) also equal their name: player.team == "Red".
function same(a, b) {
  if (a === b || (a == null && b == null)) return true;
  if (typeof b === "string" && a instanceof Host && a.text) return a.text().toLowerCase() === b.toLowerCase();
  if (typeof a === "string" && b instanceof Host && b.text) return b.text().toLowerCase() === a.toLowerCase();
  return false;
}
const truthy = (v) => v !== null && v !== undefined && v !== false;

// ── Tokens ──
export const KEYWORDS = new Set(["and", "break", "do", "else", "elseif", "end", "false", "for", "function", "if", "in",
  "local", "nil", "not", "on", "or", "return", "then", "true", "while", "repeat", "until", "continue"]);
const OPS = ["...", "..", "==", "~=", "!=", "<=", ">=", "+=", "-=", "*=", "/=", "+", "-", "*", "/", "%", "^", "#",
  "<", ">", "=", "(", ")", "{", "}", "[", "]", ";", ":", ",", "."];

export function tokenize(src) {
  const toks = [];
  let i = 0, line = 1, lineStart = 0;
  const err = (msg) => { throw new ScriptError(msg, line, i - lineStart + 1); };
  while (i < src.length) {
    const c = src[i];
    if (c === "\n") { i++; line++; lineStart = i; continue; }
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    if (src.startsWith("--", i)) {
      if (src.startsWith("--[[", i)) {
        const end = src.indexOf("]]", i + 4);
        const stop = end < 0 ? src.length : end + 2;
        for (let j = i; j < stop; j++) if (src[j] === "\n") { line++; lineStart = j + 1; }
        i = stop;
      } else { while (i < src.length && src[i] !== "\n") i++; }
      continue;
    }
    const col = i - lineStart + 1;
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] || ""))) {
      const m = /^(0x[0-9a-fA-F]+|[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?)/.exec(src.slice(i));
      toks.push({ t: "num", v: Number(m[0]), line, col });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
      toks.push({ t: KEYWORDS.has(m[0]) ? "kw" : "name", v: m[0], line, col });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      let s = "";
      i++;
      while (true) {
        if (i >= src.length || src[i] === "\n") err("This text is missing its closing quote");
        const ch = src[i];
        if (ch === c) { i++; break; }
        if (ch === "\\") {
          const n = src[i + 1];
          s += n === "n" ? "\n" : n === "t" ? "\t" : n === undefined ? "" : n;
          i += 2;
          continue;
        }
        s += ch;
        i++;
      }
      toks.push({ t: "str", v: s, line, col });
      continue;
    }
    if (src.startsWith("[[", i)) {
      const end = src.indexOf("]]", i + 2);
      if (end < 0) err("This text is missing its closing ]]");
      const s = src.slice(i + 2, end);
      for (const ch of s) if (ch === "\n") line++;
      toks.push({ t: "str", v: s.replace(/^\n/, ""), line, col });
      i = end + 2;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) err(`Unexpected character "${c}"`);
    toks.push({ t: "op", v: op, line, col });
    i += op.length;
  }
  toks.push({ t: "eof", v: "", line, col: i - lineStart + 1 });
  return toks;
}

// ── Parser ──
const BINARY = { or: 1, and: 2, "<": 3, ">": 3, "<=": 3, ">=": 3, "==": 3, "~=": 3, "!=": 3, "..": 5, "+": 6, "-": 6, "*": 7, "/": 7, "%": 7, "^": 10 };
const RIGHT = { "..": true, "^": true };
const UNARY_PRI = 8;

export function parse(src) {
  const toks = tokenize(src);
  let pos = 0;
  const peek = (o = 0) => toks[pos + o];
  const next = () => toks[pos++];
  const is = (t, v) => { const k = peek(); return k.t === t && (v === undefined || k.v === v); };
  const isOp = (v) => is("op", v);
  const isKw = (v) => is("kw", v);
  const desc = (k) => (k.t === "eof" ? "the end of the script" : k.t === "str" ? "some text" : `"${k.v}"`);
  const fail = (msg, k = peek()) => { throw new ScriptError(msg, k.line, k.col); };
  const expectOp = (v, why) => { if (!isOp(v)) fail(why || `Expected "${v}" but found ${desc(peek())}`); return next(); };
  const expectKw = (v, why) => { if (!isKw(v)) fail(why || `Expected "${v}" but found ${desc(peek())}`); return next(); };
  const expectName = (why) => { if (!is("name")) fail(why || `Expected a name but found ${desc(peek())}`); return next().v; };

  function block(enders, opener) {
    const body = [];
    while (!(peek().t === "kw" && enders.includes(peek().v))) {
      if (peek().t === "eof") {
        if (opener) fail(`"${opener.v}" on line ${opener.line} is missing its "end"`, opener);
        break;
      }
      if (isOp(";")) { next(); continue; }
      body.push(statement(!!opener));
    }
    return body;
  }

  function funcBody(name, startTok) {
    expectOp("(", `Expected "(" after the function name`);
    const params = [];
    if (!isOp(")")) {
      do { params.push(expectName("Expected a parameter name")); } while (isOp(",") && next());
    }
    expectOp(")", `Expected ")" to close the parameter list`);
    const body = block(["end"], startTok);
    expectKw("end");
    return { type: "Function", name, params, body, line: startTok.line };
  }

  function statement(nested) {
    const k = peek();
    const line = k.line;
    if (k.t === "kw") {
      switch (k.v) {
        case "local": {
          next();
          if (isKw("function")) {
            const ft = next();
            const name = expectName("Expected a function name");
            return { type: "Local", names: [name], values: [funcBody(name, ft)], line, fn: true };
          }
          const names = [expectName("Expected a variable name after \"local\"")];
          while (isOp(",")) { next(); names.push(expectName()); }
          const values = [];
          if (isOp("=")) { next(); values.push(expr()); while (isOp(",")) { next(); values.push(expr()); } }
          return { type: "Local", names, values, line };
        }
        case "function": {
          const ft = next();
          let target = { type: "Name", name: expectName("Expected a function name"), line };
          let name = target.name;
          while (isOp(".") || isOp(":")) {
            next();
            const key = expectName();
            name += "." + key;
            target = { type: "Index", obj: target, key: { type: "Str", v: key, line }, line };
          }
          return { type: "Assign", targets: [target], values: [funcBody(name, ft)], line };
        }
        case "on": {
          const ot = next();
          if (nested) fail(`"on" handlers go at the top of the script, not inside other code`, ot);
          const event = expectName("Expected an event name after \"on\", like: on touch(player)");
          const f = funcBody(event, ot);
          return { type: "On", event, params: f.params, body: f.body, line };
        }
        case "if": {
          const it = next();
          const clauses = [];
          let cond = expr();
          expectKw("then", `Expected "then" after the if condition`);
          let body = block(["elseif", "else", "end"], it);
          clauses.push({ cond, body });
          let orelse = null;
          while (true) {
            if (isKw("elseif")) { next(); cond = expr(); expectKw("then", `Expected "then" after the elseif condition`); body = block(["elseif", "else", "end"], it); clauses.push({ cond, body }); continue; }
            if (isKw("else")) { next(); orelse = block(["end"], it); }
            break;
          }
          expectKw("end", `"if" on line ${it.line} is missing its "end"`);
          return { type: "If", clauses, orelse, line };
        }
        case "while": {
          const wt = next();
          const cond = expr();
          expectKw("do", `Expected "do" after the while condition`);
          const body = block(["end"], wt);
          expectKw("end");
          return { type: "While", cond, body, line };
        }
        case "repeat": {
          const rt = next();
          const body = block(["until"], rt);
          expectKw("until", `"repeat" on line ${rt.line} is missing its "until"`);
          const cond = expr();
          return { type: "Repeat", cond, body, line };
        }
        case "for": {
          const ft = next();
          const n1 = expectName("Expected a loop variable name");
          if (isOp("=")) {
            next();
            const from = expr();
            expectOp(",", `Expected "," between the start and end of the loop`);
            const to = expr();
            let stepE = null;
            if (isOp(",")) { next(); stepE = expr(); }
            expectKw("do", `Expected "do" to start the loop`);
            const body = block(["end"], ft);
            expectKw("end");
            return { type: "ForNum", name: n1, from, to, step: stepE, body, line };
          }
          const names = [n1];
          if (isOp(",")) { next(); names.push(expectName()); }
          expectKw("in", `Expected "=" or "in" after the loop variable`);
          const list = expr();
          expectKw("do", `Expected "do" to start the loop`);
          const body = block(["end"], ft);
          expectKw("end");
          return { type: "ForIn", names, list, body, line };
        }
        case "return": {
          next();
          const value = (peek().t === "eof" || (peek().t === "kw" && ["end", "else", "elseif", "until"].includes(peek().v)) || isOp(";")) ? null : expr();
          return { type: "Return", value, line };
        }
        case "break": next(); return { type: "Break", line };
        case "continue": next(); return { type: "Continue", line };
        case "do": {
          const dt = next();
          const body = block(["end"], dt);
          expectKw("end");
          return { type: "Do", body, line };
        }
        default:
          fail(`Didn't expect "${k.v}" here`);
      }
    }
    // Assignment or call.
    const e = suffixed();
    if (isOp("=") || isOp(",")) {
      const targets = [e];
      while (isOp(",")) { next(); targets.push(suffixed()); }
      for (const t of targets) if (t.type !== "Name" && t.type !== "Index") fail("You can only set variables or properties", k);
      expectOp("=");
      const values = [expr()];
      while (isOp(",")) { next(); values.push(expr()); }
      return { type: "Assign", targets, values, line };
    }
    for (const op of ["+=", "-=", "*=", "/="]) {
      if (isOp(op)) {
        if (e.type !== "Name" && e.type !== "Index") fail("You can only change variables or properties", k);
        next();
        const v = expr();
        return { type: "Assign", targets: [e], values: [{ type: "Bin", op: op[0], a: e, b: v, line }], line };
      }
    }
    if (e.type !== "Call") fail(`This line doesn't do anything. Did you mean to call a function or set a variable?`, k);
    return { type: "ExprStat", expr: e, line };
  }

  function primary() {
    const k = peek();
    if (k.t === "name") { next(); return { type: "Name", name: k.v, line: k.line, col: k.col }; }
    if (isOp("(")) { next(); const e = expr(); expectOp(")", `Expected ")"`); return { type: "Paren", e, line: k.line }; }
    fail(`Expected a value but found ${desc(k)}`);
  }
  function suffixed() {
    let e = primary();
    while (true) {
      const k = peek();
      if (isOp(".") || isOp(":")) {
        next();
        const key = expectName(`Expected a name after "${k.v}"`);
        e = { type: "Index", obj: e, key: { type: "Str", v: key, line: k.line }, line: k.line, col: k.col };
      } else if (isOp("[")) {
        next();
        const key = expr();
        expectOp("]");
        e = { type: "Index", obj: e, key, line: k.line };
      } else if (isOp("(")) {
        next();
        const args = [];
        if (!isOp(")")) { do { args.push(expr()); } while (isOp(",") && next()); }
        expectOp(")", `Expected ")" to close the function call`);
        e = { type: "Call", fn: e, args, line: k.line, col: k.col };
      } else if (is("str")) {
        e = { type: "Call", fn: e, args: [{ type: "Str", v: next().v, line: k.line }], line: k.line };
      } else return e;
    }
  }
  function simple() {
    const k = peek();
    if (k.t === "num") { next(); return { type: "Num", v: k.v, line: k.line }; }
    if (k.t === "str") { next(); return { type: "Str", v: k.v, line: k.line }; }
    if (k.t === "kw") {
      if (k.v === "nil") { next(); return { type: "Nil", line: k.line }; }
      if (k.v === "true") { next(); return { type: "Bool", v: true, line: k.line }; }
      if (k.v === "false") { next(); return { type: "Bool", v: false, line: k.line }; }
      if (k.v === "function") { const ft = next(); return funcBody(null, ft); }
    }
    if (isOp("{")) return table();
    return suffixed();
  }
  function table() {
    const k = next();
    const items = [];
    let n = 1;
    while (!isOp("}")) {
      if (isOp("[")) {
        next();
        const key = expr();
        expectOp("]");
        expectOp("=");
        items.push({ key, value: expr() });
      } else if (is("name") && peek(1).t === "op" && peek(1).v === "=") {
        const key = next().v;
        next();
        items.push({ key: { type: "Str", v: key }, value: expr() });
      } else {
        items.push({ key: { type: "Num", v: n++ }, value: expr() });
      }
      if (isOp(",") || isOp(";")) { next(); continue; }
      if (!isOp("}")) fail(`Expected "," or "}" in the table`);
    }
    next();
    return { type: "Table", items, line: k.line };
  }
  function expr(limit = 0) {
    let e;
    const k = peek();
    if ((k.t === "kw" && k.v === "not") || (k.t === "op" && (k.v === "-" || k.v === "#"))) {
      next();
      e = { type: "Un", op: k.v, e: expr(UNARY_PRI), line: k.line };
    } else e = simple();
    while (true) {
      const o = peek();
      const op = o.t === "op" || (o.t === "kw" && (o.v === "and" || o.v === "or")) ? o.v : null;
      const pri = op && BINARY[op];
      if (!pri || pri <= limit) break;
      next();
      const b = expr(RIGHT[op] ? pri - 1 : pri);
      e = { type: "Bin", op: op === "!=" ? "~=" : op, a: e, b, line: o.line };
    }
    return e;
  }

  const body = block([], null);
  if (peek().t !== "eof") fail(`Didn't expect ${desc(peek())} here (is there an extra "end"?)`);
  return { type: "Chunk", body };
}

// ── Interpreter ──
class Scope {
  constructor(parent) { this.parent = parent; this.vars = new Map(); }
  find(name) { let s = this; while (s) { if (s.vars.has(name)) return s; s = s.parent; } return null; }
}
const BREAK = { signal: "break" }, CONTINUE = { signal: "continue" };

// ctx: { steps, budget, depth, line, script } shared per running thread.
export class Interpreter {
  constructor({ globals, budget = 300000 }) {
    this.root = new Scope(null);
    for (const [k, v] of Object.entries(globals)) this.root.vars.set(k, v);
    this.budget = budget;
  }

  // Each script gets its own globals (its top-level variables), on top of the built-ins.
  newGlobals() { return new Scope(this.root); }

  // Run a whole script: top-level code. Returns a generator (a "thread").
  *runChunk(chunk, scope, ctx) {
    yield* this.execBlock(chunk.body, scope, ctx);
  }
  // Call a script or built-in function from outside (events): a new thread.
  *callFunction(fn, args, ctx) {
    return yield* this.call(fn, args, ctx, 0);
  }

  tick(ctx, node) {
    if (node?.line) ctx.line = node.line;
    if (++ctx.steps > this.budget) {
      throw new ScriptError("This script ran too long without a wait(). Add wait() inside long or endless loops.", ctx.line);
    }
  }

  *execBlock(body, scope, ctx) {
    for (const st of body) {
      const r = yield* this.exec(st, scope, ctx);
      if (r) return r;
    }
    return null;
  }

  *exec(st, scope, ctx) {
    this.tick(ctx, st);
    switch (st.type) {
      case "Local": {
        if (st.fn) { // local function f: visible inside itself (recursion)
          scope.vars.set(st.names[0], null);
          scope.vars.set(st.names[0], this.makeFunction(st.values[0], scope, ctx));
          return null;
        }
        const vals = [];
        for (const v of st.values) vals.push(yield* this.eval(v, scope, ctx));
        st.names.forEach((n, i) => scope.vars.set(n, vals[i] ?? null));
        return null;
      }
      case "Assign": {
        const vals = [];
        for (const v of st.values) vals.push(yield* this.eval(v, scope, ctx));
        for (let i = 0; i < st.targets.length; i++) yield* this.assign(st.targets[i], vals[i] ?? null, scope, ctx);
        return null;
      }
      case "ExprStat": yield* this.eval(st.expr, scope, ctx); return null;
      case "If": {
        for (const c of st.clauses) {
          if (truthy(yield* this.eval(c.cond, scope, ctx))) return yield* this.execBlock(c.body, new Scope(scope), ctx);
        }
        if (st.orelse) return yield* this.execBlock(st.orelse, new Scope(scope), ctx);
        return null;
      }
      case "While": {
        while (truthy(yield* this.eval(st.cond, scope, ctx))) {
          this.tick(ctx, st);
          const r = yield* this.execBlock(st.body, new Scope(scope), ctx);
          if (r === BREAK) break;
          if (r && r !== CONTINUE) return r;
        }
        return null;
      }
      case "Repeat": {
        while (true) {
          this.tick(ctx, st);
          const inner = new Scope(scope);
          const r = yield* this.execBlock(st.body, inner, ctx);
          if (r === BREAK) break;
          if (r && r !== CONTINUE) return r;
          if (truthy(yield* this.eval(st.cond, inner, ctx))) break;
        }
        return null;
      }
      case "ForNum": {
        const from = this.num(yield* this.eval(st.from, scope, ctx), "for loop start", ctx);
        const to = this.num(yield* this.eval(st.to, scope, ctx), "for loop end", ctx);
        const step = st.step ? this.num(yield* this.eval(st.step, scope, ctx), "for loop step", ctx) : 1;
        if (step === 0) throw new ScriptError("A for loop step can't be 0", st.line);
        for (let i = from; step > 0 ? i <= to : i >= to; i += step) {
          this.tick(ctx, st);
          const inner = new Scope(scope);
          inner.vars.set(st.name, i);
          const r = yield* this.execBlock(st.body, inner, ctx);
          if (r === BREAK) break;
          if (r && r !== CONTINUE) return r;
        }
        return null;
      }
      case "ForIn": {
        const list = yield* this.eval(st.list, scope, ctx);
        if (!(list instanceof BTable)) throw new ScriptError(`"for ... in" needs a list or table, but got ${typeName(list)}`, st.line);
        // One name: the values of a list in order. Two names: every key and value.
        let entries;
        if (st.names.length === 1) {
          const n = list.length;
          entries = [];
          for (let i = 1; i <= n; i++) entries.push([i, list.map.get(i)]);
          if (!n) entries = [...list.map.entries()];
        } else entries = [...list.map.entries()];
        for (const [k, v] of entries) {
          this.tick(ctx, st);
          const inner = new Scope(scope);
          if (st.names.length === 1) inner.vars.set(st.names[0], v);
          else { inner.vars.set(st.names[0], k); inner.vars.set(st.names[1], v); }
          const r = yield* this.execBlock(st.body, inner, ctx);
          if (r === BREAK) break;
          if (r && r !== CONTINUE) return r;
        }
        return null;
      }
      case "Return": return { signal: "return", value: st.value ? yield* this.eval(st.value, scope, ctx) : null };
      case "Break": return BREAK;
      case "Continue": return CONTINUE;
      case "Do": return yield* this.execBlock(st.body, new Scope(scope), ctx);
      case "On": {
        const handler = this.makeFunction({ type: "Function", name: st.event, params: st.params, body: st.body, line: st.line }, scope, ctx);
        ctx.onEvent?.(st.event, handler, st.line);
        return null;
      }
      default: throw new ScriptError("Unknown statement", st.line);
    }
  }

  *assign(t, v, scope, ctx) {
    if (t.type === "Name") {
      const s = scope.find(t.name);
      // Using a built-in's name for your own variable is fine: it's yours from then on.
      (s && s !== this.root ? s : ctx.globals).vars.set(t.name, v);
      return;
    }
    const obj = yield* this.eval(t.obj, scope, ctx);
    const key = yield* this.eval(t.key, scope, ctx);
    if (obj instanceof BTable) { obj.set(key, v); return; }
    if (obj instanceof Host) {
      if (typeof key !== "string") throw new ScriptError(`Can't set that on a ${obj.kind}`, t.line);
      let ok;
      try { ok = obj.set(key, v); } catch (e) { throw e instanceof ScriptError ? new ScriptError(e.message, t.line) : e; }
      if (!ok) throw new ScriptError(`Can't set "${key}" on a ${obj.kind}`, t.line);
      return;
    }
    throw new ScriptError(`Tried to set "${toStr(key)}" on ${typeName(obj)}${t.obj.type === "Name" ? ` (is "${t.obj.name}" spelled right?)` : ""}`, t.line);
  }

  makeFunction(f, scope, ctx) { return new BFunction(f.name, f.params, f.body, scope, ctx.script); }

  num(v, what, ctx) {
    if (typeof v !== "number") throw new ScriptError(`The ${what} must be a number, not ${typeName(v)}`, ctx.line);
    return v;
  }

  *eval(e, scope, ctx) {
    switch (e.type) {
      case "Num": return e.v;
      case "Str": return e.v;
      case "Nil": return null;
      case "Bool": return e.v;
      case "Paren": return yield* this.eval(e.e, scope, ctx);
      case "Function": return this.makeFunction(e, scope, ctx);
      case "Name": {
        const s = scope.find(e.name);
        if (s) return s.vars.get(e.name);
        return ctx.globals.vars.has(e.name) ? ctx.globals.vars.get(e.name) : null;
      }
      case "Index": {
        const obj = yield* this.eval(e.obj, scope, ctx);
        const key = yield* this.eval(e.key, scope, ctx);
        return this.index(obj, key, e, ctx);
      }
      case "Call": return yield* this.evalCall(e, scope, ctx);
      case "Table": {
        const t = new BTable();
        for (const it of e.items) {
          const k = yield* this.eval(it.key, scope, ctx);
          t.set(k, yield* this.eval(it.value, scope, ctx));
        }
        return t;
      }
      case "Un": {
        const v = yield* this.eval(e.e, scope, ctx);
        if (e.op === "not") return !truthy(v);
        if (e.op === "-") { if (typeof v !== "number") throw new ScriptError(`Can't make ${typeName(v)} negative`, e.line); return -v; }
        if (typeof v === "string") return v.length;
        if (v instanceof BTable) return v.length;
        throw new ScriptError(`Can't get the length (#) of ${typeName(v)}`, e.line);
      }
      case "Bin": {
        if (e.op === "and") { const a = yield* this.eval(e.a, scope, ctx); return truthy(a) ? yield* this.eval(e.b, scope, ctx) : a; }
        if (e.op === "or") { const a = yield* this.eval(e.a, scope, ctx); return truthy(a) ? a : yield* this.eval(e.b, scope, ctx); }
        const a = yield* this.eval(e.a, scope, ctx);
        const b = yield* this.eval(e.b, scope, ctx);
        return this.binop(e.op, a, b, e);
      }
      default: throw new ScriptError("Unknown expression", e.line);
    }
  }

  index(obj, key, e, ctx) {
    if (obj instanceof BTable) return obj.get(key);
    if (obj instanceof Host) {
      const v = typeof key === "string" ? obj.get(key) : undefined;
      if (v === undefined) throw new ScriptError(`A ${obj.kind} doesn't have "${toStr(key)}"`, e.line);
      return v;
    }
    if (typeof obj === "string" && key === "length") return obj.length;
    const what = e.obj?.type === "Name" ? `"${e.obj.name}"` : "that";
    throw new ScriptError(`Tried to get "${toStr(key)}" from ${what}, but it's ${typeName(obj)}${obj === null ? " (does it exist? is the name right?)" : ""}`, e.line);
  }

  binop(op, a, b, e) {
    switch (op) {
      case "==": return same(a, b);
      case "~=": return !same(a, b);
      case "..": {
        if (a instanceof Host && a.text) a = a.text();
        if (b instanceof Host && b.text) b = b.text();
        const ok = (v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean" || v === null;
        if (!ok(a) || !ok(b)) throw new ScriptError(`Can't join ${typeName(ok(a) ? b : a)} with ".." (use tostring)`, e.line);
        const s = toStr(a) + toStr(b);
        if (s.length > MAX_STRING) throw new ScriptError(`Text can be at most ${MAX_STRING} letters long`, e.line);
        return s;
      }
      case "<": case ">": case "<=": case ">=": {
        if (!((typeof a === "number" && typeof b === "number") || (typeof a === "string" && typeof b === "string"))) {
          throw new ScriptError(`Can't compare ${typeName(a)} with ${typeName(b)}`, e.line);
        }
        return op === "<" ? a < b : op === ">" ? a > b : op === "<=" ? a <= b : a >= b;
      }
    }
    // Math (vectors {x,y,z} work with + - and * / by a number).
    if (typeof a === "number" && typeof b === "number") {
      switch (op) {
        case "+": return a + b;
        case "-": return a - b;
        case "*": return a * b;
        case "/": return a / b;
        case "%": return a - Math.floor(a / b) * b;
        case "^": return a ** b;
      }
    }
    const va = asVec(a), vb = asVec(b);
    if (va && vb && (op === "+" || op === "-")) return makeVec(va.map((v, i) => (op === "+" ? v + vb[i] : v - vb[i])));
    if (va && typeof b === "number" && (op === "*" || op === "/")) return makeVec(va.map((v) => (op === "*" ? v * b : v / b)));
    if (vb && typeof a === "number" && op === "*") return makeVec(vb.map((v) => v * a));
    const hint = op === "+" && (typeof a === "string" || typeof b === "string") ? ' (to join text use "..")' : "";
    throw new ScriptError(`Can't do ${typeName(a)} ${op} ${typeName(b)}${hint}`, e.line);
  }

  *evalCall(e, scope, ctx) {
    const fn = yield* this.eval(e.fn, scope, ctx);
    const args = [];
    for (const a of e.args) args.push(yield* this.eval(a, scope, ctx));
    if (!(fn instanceof BFunction) && !(fn instanceof Native)) {
      const name = e.fn.type === "Name" ? e.fn.name : e.fn.type === "Index" && e.fn.key.type === "Str" ? e.fn.key.v : null;
      throw new ScriptError(name ? `"${name}" isn't a function${fn === null ? " (is it spelled right?)" : ""}` : `Tried to call ${typeName(fn)}`, e.line);
    }
    ctx.line = e.line;
    return yield* this.call(fn, args, ctx, e.line);
  }

  *call(fn, args, ctx, line) {
    if (fn instanceof Native) {
      let r;
      try { r = fn.fn(args, ctx); } catch (err) {
        if (err instanceof ScriptError) throw new ScriptError(err.message, err.line || line || ctx.line);
        throw err;
      }
      if (r instanceof Yield) {
        ctx.steps = 0;
        r = yield r; // paused here; resumed with a value (or nothing)
        ctx.steps = 0;
      }
      return r === undefined ? null : r;
    }
    if (++ctx.depth > MAX_DEPTH) throw new ScriptError("Too many functions calling each other (endless recursion?)", line || ctx.line);
    try {
      const inner = new Scope(fn.scope);
      fn.params.forEach((p, i) => inner.vars.set(p, args[i] ?? null));
      const r = yield* this.execBlock(fn.body, inner, ctx);
      return r && r.signal === "return" ? r.value : null;
    } finally {
      ctx.depth--;
    }
  }
}

// Vectors are tables with x, y, z.
export function asVec(v) {
  if (!(v instanceof BTable)) return null;
  const x = v.get("x"), y = v.get("y"), z = v.get("z");
  return typeof x === "number" && typeof y === "number" && typeof z === "number" ? [x, y, z] : null;
}
export function makeVec([x, y, z]) {
  const t = new BTable();
  t.map.set("x", x); t.map.set("y", y); t.map.set("z", z);
  return t;
}

// Every event name used in a script, for checking (with lines).
export function collectEvents(chunk) {
  return chunk.body.filter((s) => s.type === "On").map((s) => ({ event: s.event, line: s.line, params: s.params }));
}
