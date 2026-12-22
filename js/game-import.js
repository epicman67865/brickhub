// Importing a game from JSON (Mod page → Import). The Mod page reads and checks the file, then
// hands it to the editor through this tab's session storage.
import { parseGame, MAX_PARTS } from "./world.js";

const key = (uid) => `bh-import-${uid}`;

// text → { title, description, game, notes }. Throws an Error with a readable message.
// Accepts a game ({ parts, welds, ... }, optionally with title/description), or a saved game
// document from the database (where data and scripts are JSON strings).
export function readGameFile(text, fileName = "") {
  let raw;
  try { raw = JSON.parse(text); } catch { throw new Error("That isn't valid JSON. Is it the right file, and all of it?"); }
  const meta = raw && typeof raw === "object" ? raw : {};
  const unpack = (v) => { try { return typeof v === "string" ? JSON.parse(v) : v; } catch { return null; } };
  let g = meta;
  if (!Array.isArray(g.parts) && meta.data) {
    g = unpack(meta.data) || {};
    if (meta.scripts) g = { ...g, scripts: unpack(meta.scripts) || [] };
  }
  if (!Array.isArray(g.parts) || !g.parts.length) throw new Error("That JSON doesn't have a BrickHub game in it (no parts found).");
  const game = parseGame(g);
  const notes = [];
  if (g.parts.length > MAX_PARTS) notes.push(`It has ${g.parts.length} parts, but games hold ${MAX_PARTS}. The rest were left out.`);
  if (game.scripts.length) notes.push("It has scripts. If someone else made this file, read them before saving.");
  const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const title = str(meta.title, 60) || str(fileName.replace(/\.json$/i, "").replace(/[-_]+/g, " "), 60) || "Imported game";
  return { title, description: str(meta.description, 500), game, notes };
}

export function stashImport(uid, { title, description, game }) {
  sessionStorage.setItem(key(uid), JSON.stringify({ title, description, ...game }));
  localStorage.removeItem(`bh-draft-${uid}-import`); // a backup from an earlier import
}
export function takeImport(uid) {
  try {
    const text = sessionStorage.getItem(key(uid));
    return text ? readGameFile(text) : null; // kept until the tab closes, so a refresh works
  } catch { return null; }
}
