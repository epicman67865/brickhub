// Turns toolbox script references back into scripts, by loading the code from the toolbox.
// Loaded live every time, so if a mod deletes a toolbox model, its scripts stop working everywhere.
import { db, doc, getDoc } from "./common.js";
import { cleanName } from "./world.js";

const modelCache = new Map();
export function loadModel(id) {
  if (!modelCache.has(id)) {
    modelCache.set(id, getDoc(doc(db, "models", id)).then((s) => (s.exists() ? { id, ...s.data() } : null)).catch(() => null));
  }
  return modelCache.get(id);
}
export function modelScripts(m) {
  if (!m || typeof m.scripts !== "string") return [];
  try { const list = JSON.parse(m.scripts); return Array.isArray(list) ? list : []; } catch { return []; }
}

// refs: [{ id, parent, model, idx }] → locked scripts (with their code), ready to run or show.
export async function resolveToolScripts(refs) {
  const out = [];
  for (const r of refs) {
    const m = await loadModel(r.model);
    const src = modelScripts(m)[r.idx];
    const ok = src && typeof src.source === "string";
    out.push({
      id: r.id, parent: r.parent, model: r.model, idx: r.idx, locked: true,
      name: ok ? cleanName(src.name) || "Script" : "Removed script",
      source: ok ? src.source.slice(0, 20000) : "",
      missing: !ok,
      modelName: m?.name || "a deleted toolbox model",
      author: m?.ownerName || "",
    });
  }
  return out;
}
