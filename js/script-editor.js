// The code editor for scripts: colors, autofill, hover help and errors as you type.
// CodeMirror is only downloaded the first time a script is opened.
import { parse, tokenize, KEYWORDS, ScriptError } from "./script-lang.js";
import { COLOR_NAMES } from "./defaults.js";
import { SOUND_NAMES, LOOP_NAMES } from "./sounds.js";
import { PLACES } from "./script-ui.js";
import { HAT_MODELS, FACE_MODELS } from "./cosmetics.js";
import { EVENTS, FUNCTIONS, PLAYER_PROPS, PART_PROPS, VECTOR_PROPS, HIT_PROPS, NPC_PROPS, TEAM_PROPS, GAME_PROPS, UI_PROPS, VALUES, TOOL_NAMES, signature } from "./script-api.js";

let cmPromise = null;
const loadCM = () => (cmPromise ||= import("./vendor/codemirror.js?v=6.0.2-2"));

// Words a script might call that it defined itself (so "unknown function" warnings skip them).
function definedNames(src) {
  const names = new Set();
  for (const m of src.matchAll(/\b(?:local\s+function|function|local)\s+([A-Za-z_][A-Za-z0-9_]*(?:\s*,\s*[A-Za-z_][A-Za-z0-9_]*)*)/g)) {
    for (const n of m[1].split(",")) names.add(n.trim());
  }
  for (const m of src.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*=[^=]/g)) names.add(m[1]);
  for (const m of src.matchAll(/\bfor\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s*,\s*([A-Za-z_][A-Za-z0-9_]*))?/g)) { names.add(m[1]); if (m[2]) names.add(m[2]); }
  for (const m of src.matchAll(/\b(?:function|on)\s*[A-Za-z_.:]*\s*\(([^)]*)\)/g)) for (const n of m[1].split(",")) if (n.trim()) names.add(n.trim());
  return names;
}
// Closest known name, for "did you mean".
function closest(word, list) {
  let best = null, bestD = 3;
  for (const w of list) {
    const d = editDistance(word, w);
    if (d < bestD) { bestD = d; best = w; }
  }
  return best;
}
function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return dp[a.length][b.length];
}

// Problems in a script: syntax errors, unknown events, and calls to things that don't exist.
// Things to do with an NPC, for after a dot.
const NPC_DO = Object.fromEntries(Object.entries(FUNCTIONS).filter(([, f]) => f.npc).map(([k, f]) => [k, { type: `(${f.args.join(", ")})`, set: true, desc: f.desc }]));
// Can this loop body stop the loop? (break or return, not counting breaks of loops inside it)
function canLeave(body, inner = false) {
  return (body || []).some((st) => st.type === "Return" || (st.type === "Break" && !inner)
    || (st.type === "If" && ((st.clauses || []).some((c) => canLeave(c.body, inner)) || canLeave(st.orelse, inner)))
    || (st.type === "Do" && canLeave(st.body, inner))
    || (["While", "Repeat", "ForNum", "ForIn"].includes(st.type) && canLeave(st.body, true)));
}
export function checkScript(src, { inPart, inNpc = false }) {
  const out = [];
  let chunk;
  try { chunk = parse(src); } catch (e) {
    if (e instanceof ScriptError) out.push({ line: e.line, col: e.col, severity: "error", message: e.message });
    return out;
  }
  let endless = 0; // line of a "while true do" that never ends
  for (const st of chunk.body) {
    if (st.type === "While" && st.cond?.type === "Bool" && st.cond.v && !canLeave(st.body)) endless ||= st.line;
    if (st.type !== "On") continue;
    if (endless) out.push({ line: st.line, severity: "warning", message: `This never gets set up: the "while true do" loop on line ${endless} goes on forever, so the script never gets down here. Move this above the loop.` });
    const ev = EVENTS[st.event];
    if (!ev) {
      const guess = closest(st.event, Object.keys(EVENTS));
      out.push({ line: st.line, severity: "error", message: `There's no "${st.event}" event.${guess ? ` Did you mean "${guess}"?` : ""}` });
    } else if (ev.where === "npc" && !inNpc) {
      out.push({ line: st.line, severity: "error", message: `"on ${st.event}" is meant for a script inside an NPC. Drag this script onto an NPC in the Explorer.` });
    } else if (ev.where === "part" && !inPart) {
      out.push({ line: st.line, severity: "error", message: `"on ${st.event}" only works in a script inside a part. Drag this script onto a part in the Explorer.` });
    }
  }
  // Calls to names nobody defined.
  const own = new Set(definedNames(src));
  const known = new Set([...Object.keys(FUNCTIONS), ...Object.keys(VALUES), ...definedNames(src)]);
  let toks = [];
  try { toks = tokenize(src); } catch { /* already reported */ }
  for (let i = 0; i < toks.length - 1; i++) {
    const t = toks[i], n = toks[i + 1];
    const prev = toks[i - 1];
    if (t.t !== "name" || n.t !== "op" || n.v !== "(") continue;
    if (prev && prev.t === "op" && (prev.v === "." || prev.v === ":")) continue;
    if (prev && prev.t === "kw" && (prev.v === "function" || prev.v === "on")) continue;
    if (FUNCTIONS[t.v]?.npc && !FUNCTIONS[t.v].any && !inNpc && !own.has(t.v)) out.push({ line: t.line, col: t.col, len: t.v.length, severity: "warning", message: `${t.v}() is meant for a script inside an NPC. Drag this script onto one, or say which NPC first, like find("Bob").${t.v}(…)` });
    if (known.has(t.v)) continue;
    const guess = closest(t.v, Object.keys(FUNCTIONS));
    out.push({ line: t.line, col: t.col, len: t.v.length, severity: "warning", message: `"${t.v}" isn't a built-in function and isn't defined in this script.${guess ? ` Did you mean "${guess}"?` : ""}` });
  }
  return out;
}

// ── Syntax colors ──
function brickLanguage(StreamLanguage, tags) {
  return StreamLanguage.define({
    tokenTable: { builtin: tags.standard(tags.variableName), special: tags.special(tags.variableName), event: tags.labelName },
    name: "brickscript",
    startState: () => ({ comment: false, str: null }),
    token(stream, state) {
      if (state.comment) {
        if (stream.skipTo("]]")) { stream.next(); stream.next(); state.comment = false; } else stream.skipToEnd();
        return "comment";
      }
      if (state.str) {
        if (stream.skipTo("]]")) { stream.next(); stream.next(); state.str = null; } else stream.skipToEnd();
        return "string";
      }
      if (stream.eatSpace()) return null;
      if (stream.match("--[[")) { state.comment = true; return "comment"; }
      if (stream.match("--")) { stream.skipToEnd(); return "comment"; }
      if (stream.match("[[")) { state.str = true; return "string"; }
      const q = stream.peek();
      if (q === '"' || q === "'") {
        stream.next();
        let esc = false, ch;
        while ((ch = stream.next()) != null) { if (ch === q && !esc) break; esc = !esc && ch === "\\"; }
        return "string";
      }
      if (stream.match(/^(0x[0-9a-f]+|[0-9]*\.?[0-9]+(e[+-]?[0-9]+)?)/i)) return "number";
      const w = stream.match(/^[A-Za-z_][A-Za-z0-9_]*/);
      if (w) {
        const word = w[0];
        if (word === "true" || word === "false" || word === "nil") return "atom";
        if (KEYWORDS.has(word)) return "keyword";
        if (FUNCTIONS[word]) return "builtin";
        if (VALUES[word]) return "special";
        if (EVENTS[word] && /\bon\s+$/.test(stream.string.slice(0, stream.start))) return "event";
        return "variableName";
      }
      if (stream.match(/^(\.\.|==|~=|!=|<=|>=|\+=|-=|\*=|\/=|[-+*/%^#<>=])/)) return "operator";
      stream.next();
      return "punctuation";
    },
    languageData: { commentTokens: { line: "--" }, indentOnInput: /^\s*(end|else|elseif|until)$/ },
  });
}

// ── Autofill ──
function completions(ctx, getInfo, snippetCompletion) {
  const info = getInfo();
  const line = ctx.state.doc.lineAt(ctx.pos);
  const before = line.text.slice(0, ctx.pos - line.from);

  // Inside a string: part names for find("…"), tool names for give(…, "…").
  const setM = /\.\s*(\w+)\s*(?:=|==|~=|!=)\s*(["'])([^"']*)$/.exec(before);
  if (setM && ["color", "background", "team", "jointeam", "position", "hat", "face", "tool", "headcolor", "torsocolor", "armcolor", "legcolor"].includes(setM[1])) {
    const list = /team/.test(setM[1]) ? [...(info.teamNames || []), ...(setM[1] === "jointeam" ? ["smallest"] : [])] : setM[1] === "position" ? PLACES : setM[1] === "tool" ? TOOL_NAMES : setM[1] === "hat" ? Object.keys(HAT_MODELS) : setM[1] === "face" ? Object.keys(FACE_MODELS) : Object.keys(COLOR_NAMES);
    return { from: ctx.pos - setM[3].length, options: list.map((n) => ({ label: n, type: "text", detail: setM[1] })), validFor: /^[^"']*$/ };
  }
  const strM = /(\w+)\s*\(([^()]*?)(["'])([^"']*)$/.exec(before);
  if (strM) {
    const fn = strM[1];
    const from = ctx.pos - strM[4].length;
    if (["nearest", "findnear", "follow", "walkto", "headto", "look", "npcs", "cansee", "fight", "attack", "sit", "driveto"].includes(fn)) {
      return { from, options: [...(fn === "npcs" ? [] : ["player", "npc", "part"].map((n) => ({ label: n, type: "keyword", detail: "nearest of these" }))), ...(info.npcNames || []).map((n) => ({ label: n, type: "text", detail: "NPC" })), ...(fn === "npcs" ? [] : info.partNames.map((n) => ({ label: n, type: "text", detail: "part" })))], validFor: /^[^"']*$/ };
    }
    if (/^(hat|face)$/.test(/(\w+)\s*=\s*$/.exec(strM[2])?.[1] || "")) {
      const m = /hat\s*=\s*$/.test(strM[2]) ? HAT_MODELS : FACE_MODELS;
      return { from, options: Object.entries(m).map(([k, d]) => ({ label: k, type: "text", detail: d.label })), validFor: /^\w*$/ };
    }
    if (fn === "find" || fn === "findall") {
      return { from, options: info.partNames.map((n) => ({ label: n, type: "text", detail: "part" })), validFor: /^[^"']*$/ };
    }
    if (fn === "clone" || fn === "destroy") {
      return { from, options: [...(info.groupNames || []).map((n) => ({ label: n, type: "text", detail: "group" })), ...info.partNames.map((n) => ({ label: n, type: "text", detail: "part" }))], validFor: /^[^"']*$/ };
    }
    if (["team", "players", "removeteam"].includes(fn)) return { from, options: (info.teamNames || []).map((n) => ({ label: n, type: "text", detail: "team" })), validFor: /^[^"']*$/ };
    if (fn === "sound") return { from, options: SOUND_NAMES.map((n) => ({ label: n, type: "text", detail: "sound" })), validFor: /^\w*$/ };
    if (fn === "newsound" && /sound\s*=\s*$/.test(strM[2])) return { from, options: LOOP_NAMES.map((n) => ({ label: n, type: "text", detail: "looping sound" })), validFor: /^\w*$/ };
    if (/^new(text|button|bar|timer)$/.test(fn) && /position\s*=\s*$/.test(strM[2])) return { from, options: PLACES.map((n) => ({ label: n, type: "text", detail: "place" })), validFor: /^\w*$/ };
    if (/color\s*=\s*$/.test(strM[2]) || fn === "newteam") return { from, options: Object.keys(COLOR_NAMES).map((n) => ({ label: n, type: "text", detail: "color" })), validFor: /^\w*$/ };
    if (fn === "reward") {
      return { from, options: (info.rewards || []).map((n) => ({ label: n, type: "text", detail: "reward" })), validFor: /^\w*$/ };
    }
    if (fn === "give" || fn === "take" || fn === "has" || fn === "equip") {
      return { from, options: TOOL_NAMES.map((n) => ({ label: n, type: "text", detail: "tool" })), validFor: /^\w*$/ };
    }
    return null;
  }
  // After "on ": events.
  const onM = /^\s*on\s+(\w*)$/.exec(before);
  if (onM) {
    return {
      from: ctx.pos - onM[1].length,
      options: Object.entries(EVENTS).filter(([, e]) => e.where === "any" || (e.where === "npc" ? info.inNpc : info.inPart)).map(([name, e]) =>
        snippetCompletion(`${name}(${e.args.join(", ")})\n\t\${}\nend`, { label: name, type: "event", detail: `(${e.args.join(", ")})`, info: e.desc })),
      validFor: /^\w*$/,
    };
  }
  // After a dot: properties.
  const dotM = /([A-Za-z_][A-Za-z0-9_]*)[.:](\w*)$/.exec(before);
  if (dotM) {
    const obj = dotM[1].toLowerCase();
    let sets;
    if (obj === "script") sets = [[{ name: { type: "text", desc: "This script's name." } }, "script"]];
    else if (obj === "data" || obj === "shared" || obj === "stats") return null;
    else if (/npc|zombie|guard|enemy|boss|villager|bob/.test(obj) || info.npcNames?.some((n) => n.toLowerCase() === obj)) sets = [[{ ...NPC_PROPS, ...NPC_DO }, "npc"]];
    else if (obj === "game") sets = [[GAME_PROPS, "game"]];
    else if (/team/.test(obj)) sets = [[TEAM_PROPS, "team"]];
    else if (/button|label|timer|bar$|^text|score|engine|sound/.test(obj)) sets = [[UI_PROPS, "screen"]];
    // whatever the scripter put in it
    else if (/^hit$|^ray|result/.test(obj)) sets = [[HIT_PROPS, "raycast"]];
    else if (/player|killer|^p$|^plr$|^who/.test(obj)) sets = [[PLAYER_PROPS, "player"]];
    else if (/pos|size|vec|rotation|forward|^v$/.test(obj)) sets = [[VECTOR_PROPS, "vector"]];
    else if (/part|door|brick|block|platform|seat|car|kart|cart|vehicle|boat|other|bullet|ball|clone|^b$/.test(obj) || info.partNames.some((n) => n.toLowerCase() === obj)) sets = [[PART_PROPS, "part"]];
    else sets = [[PART_PROPS, "part"], [PLAYER_PROPS, "player"], [VECTOR_PROPS, "vector"]];
    const seen = new Set();
    const options = [];
    for (const [props, kind] of sets) for (const [name, p] of Object.entries(props)) {
      if (seen.has(name)) continue;
      seen.add(name);
      options.push({ label: name, type: "property", detail: `${kind} · ${p.type}${p.set ? "" : " · read-only"}`, info: p.desc });
    }
    return { from: ctx.pos - dotM[2].length, options, validFor: /^\w*$/ };
  }
  // A word: functions, values, keywords, names from this script.
  const word = ctx.matchBefore(/[A-Za-z_][A-Za-z0-9_]*/);
  if (!word && !ctx.explicit) return null;
  const from = word ? word.from : ctx.pos;
  const options = [];
  for (const [name, f] of Object.entries(FUNCTIONS)) {
    if (f.mod && !info.isMod) continue;
    const args = f.args.filter((a) => a !== "...");
    options.push(snippetCompletion(`${name}(${args.map((a) => `\${${a}}`).join(", ")})`, {
      label: name, type: "function", detail: `(${f.args.join(", ")})`, info: f.desc, boost: 1,
    }));
  }
  for (const [name, v] of Object.entries(VALUES)) {
    if (name === "part" && !info.inPart) continue;
    if (name === "npc" && !info.inNpc) continue;
    options.push({ label: name, type: "variable", info: v.desc, boost: 2 });
  }
  for (const k of ["if", "while", "for", "function", "local", "return", "end", "then", "else", "elseif", "do", "and", "or", "not", "true", "false", "nil", "break", "repeat", "until", "in"]) {
    options.push({ label: k, type: "keyword" });
  }
  options.push(
    snippetCompletion("if ${condition} then\n\t${}\nend", { label: "if … end", type: "keyword", detail: "block" }),
    snippetCompletion("for i = 1, ${10} do\n\t${}\nend", { label: "for i = …", type: "keyword", detail: "loop" }),
    snippetCompletion("for ${item} in ${list} do\n\t${}\nend", { label: "for … in", type: "keyword", detail: "loop" }),
    snippetCompletion("while true do\n\t${}\n\twait(1)\nend", { label: "while true … wait", type: "keyword", detail: "loop" }),
    snippetCompletion("function ${name}(${})\n\t\nend", { label: "function … end", type: "keyword", detail: "block" }),
  );
  if (/^\s*\w*$/.test(before)) {
    options.push(snippetCompletion("on ${touch}(${player})\n\t${}\nend", { label: "on …", type: "keyword", detail: "event", boost: 3 }));
  }
  const doc = ctx.state.doc.toString();
  for (const n of definedNames(doc)) {
    if (word && n === word.text) continue;
    if (!FUNCTIONS[n] && !KEYWORDS.has(n)) options.push({ label: n, type: "variable", detail: "in this script" });
  }
  return { from, options, validFor: /^\w*$/ };
}

// ── Hover help ──
function hoverHelp(view, pos) {
  const { from, to, text } = view.state.doc.lineAt(pos);
  let s = pos - from, e = pos - from;
  while (s > 0 && /\w/.test(text[s - 1])) s--;
  while (e < text.length && /\w/.test(text[e])) e++;
  if (s === e) return null;
  const word = text.slice(s, e);
  const before = text.slice(0, s);
  let title = null, body = null;
  if (/[.:]$/.test(before)) {
    const p = PLAYER_PROPS[word] || PART_PROPS[word] || VECTOR_PROPS[word];
    if (!p) return null;
    const owners = [PLAYER_PROPS[word] && "player", PART_PROPS[word] && "part", VECTOR_PROPS[word] && "vector"].filter(Boolean).join(" / ");
    title = `${owners}.${word}`;
    body = p.desc + (p.set ? "" : " (read-only)");
  } else if (FUNCTIONS[word]) {
    title = signature(word);
    body = FUNCTIONS[word].desc;
  } else if (/\bon\s+$/.test(before) && EVENTS[word]) {
    title = `on ${word}(${EVENTS[word].args.join(", ")})`;
    body = EVENTS[word].desc + (EVENTS[word].where === "part" ? " (Only in scripts inside a part.)" : "");
  } else if (VALUES[word]) {
    title = word;
    body = VALUES[word].desc;
  } else return null;
  return {
    pos: from + s, end: from + e, above: true,
    create() {
      const dom = document.createElement("div");
      dom.className = "cm-help";
      const b = document.createElement("b");
      b.textContent = title;
      const p = document.createElement("div");
      p.textContent = body;
      dom.append(b, p);
      return { dom };
    },
  };
}

// Indent after lines that open a block (then, do, function, on …), and line up end/else with it.
const OPENS = /(\b(then|do|else|repeat)\s*$)|(^\s*(local\s+)?function\b)|(^\s*on\s+\w+)|(\bfunction\s*\([^)]*\)\s*$)|(\{\s*$)/;
const CLOSES = /^\s*(end\b|else\b|elseif\b|until\b|\})/;
function smartIndent(cx, pos) {
  const doc = cx.state.doc;
  // On Enter the new line doesn't exist yet: the text before the cursor is the "line above".
  const cur = cx.lineAt(pos, -1);
  let prev = cur.from < pos && cur.text.trim() ? cur.text : null;
  let n = doc.lineAt(cur.from).number - 1;
  while (prev == null && n >= 1) { const l = doc.line(n); if (l.text.trim()) { prev = l.text; break; } n--; }
  if (prev == null) return 0;
  const strip = prev.replace(/--.*$/, "").replace(/"[^"]*"|'[^']*'/g, '""');
  let indent = /^\s*/.exec(prev)[0].replace(/\t/g, "  ").length;
  const selfClosed = /\bend\s*\)?\s*$/.test(strip) && !/^\s*end\b/.test(strip);
  if (OPENS.test(strip) && !selfClosed) indent += 2;
  if (CLOSES.test(cx.textAfterPos(pos))) indent -= 2;
  return Math.max(0, indent);
}

// info: () => ({ partNames, inPart, isMod })
export async function createCodeEditor(parent, { source, onChange, info, readOnly = false }) {
  const CM = await loadCM();
  const {
    EditorView, EditorState, keymap, hoverTooltip, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection,
    StreamLanguage, syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching, indentUnit, indentService,
    autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap, snippetCompletion,
    linter, lintGutter, lintKeymap, defaultKeymap, history, historyKeymap, indentWithTab, searchKeymap, highlightSelectionMatches, tags,
  } = CM;
  const style = HighlightStyle.define([
    { tag: tags.keyword, color: "#ff7ab2", fontWeight: "600" },
    { tag: tags.comment, color: "#7f8c98", fontStyle: "italic" },
    { tag: tags.string, color: "#ffa07a" },
    { tag: tags.number, color: "#d9c97c" },
    { tag: tags.atom, color: "#c792ea" },
    { tag: tags.standard(tags.variableName), color: "#6cc4ff" },
    { tag: tags.special(tags.variableName), color: "#c792ea" },
    { tag: tags.labelName, color: "#7ee08a" },
    { tag: tags.operator, color: "#c9d1d9" },
    { tag: tags.variableName, color: "#e6edf3" },
    { tag: tags.punctuation, color: "#9aa4b2" },
  ]);
  const lang = brickLanguage(StreamLanguage, tags);

  const theme = EditorView.theme({
    "&": { height: "100%", fontSize: "14px", backgroundColor: "#16181d", color: "#e6edf3" },
    ".cm-content": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", caretColor: "#fff", padding: "8px 0" },
    ".cm-gutters": { backgroundColor: "#16181d", color: "#5c6573", border: "none" },
    ".cm-activeLine": { backgroundColor: "#1d2129" },
    ".cm-activeLineGutter": { backgroundColor: "#1d2129", color: "#aab3c0" },
    "&.cm-focused .cm-cursor": { borderLeftColor: "#fff" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "#2b4a80 !important" },
    ".cm-tooltip": { backgroundColor: "#232731", border: "1px solid #3a4152", color: "#e6edf3", borderRadius: "8px" },
    ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "#2b4a80", color: "#fff" },
    ".cm-completionDetail": { color: "#8b95a5", fontStyle: "normal", marginLeft: "8px" },
    ".cm-completionInfo": { maxWidth: "320px", padding: "6px 10px" },
    ".cm-diagnostic": { padding: "4px 8px" },
    ".cm-matchingBracket": { backgroundColor: "#2f3644", outline: "1px solid #4f8cff" },
  }, { dark: true });

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: source,
      extensions: [
        lineNumbers(), highlightActiveLineGutter(), highlightActiveLine(), drawSelection(), history(),
        indentOnInput(), bracketMatching(), closeBrackets(), highlightSelectionMatches(), indentUnit.of("  "),
        lang, syntaxHighlighting(style), theme, lintGutter(), indentService.of(smartIndent),
        EditorState.readOnly.of(readOnly),
        autocompletion({ override: [(ctx) => completions(ctx, info, snippetCompletion)], activateOnTyping: true, icons: true }),
        hoverTooltip(hoverHelp, { hoverTime: 350 }),
        linter((v) => {
          const src = v.state.doc.toString();
          return checkScript(src, { inPart: info().inPart, inNpc: info().inNpc }).map((d) => {
            const line = v.state.doc.line(Math.max(1, Math.min(v.state.doc.lines, d.line || 1)));
            const from = d.col ? Math.min(line.to, line.from + d.col - 1) : line.from;
            const to = d.len ? Math.min(line.to, from + d.len) : line.to;
            return { from, to: Math.max(to, from), severity: d.severity, message: d.message };
          });
        }, { delay: 400 }),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, ...lintKeymap, indentWithTab]),
        EditorView.updateListener.of((u) => { if (u.docChanged) onChange?.(u.state.doc.toString()); }),
      ],
    }),
  });
  return {
    view,
    get value() { return view.state.doc.toString(); },
    focus: () => view.focus(),
    goToLine(n) {
      const line = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, n)));
      view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
      view.focus();
    },
    destroy: () => view.destroy(),
  };
}
