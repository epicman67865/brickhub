// Parts that scripts make, destroy, weld and animate while playing.
//
// Only the script host decides; everyone else gets told and builds exactly the same thing:
//  - a clone is sent as a short record ("copy design part X here, turned like this"), and its
//    parts' ids come from the record's id, so later changes to them match up for everyone.
//  - records stay in the room until the clone is destroyed, so late joiners see it too.
import * as THREE from "three";
import { cleanPart, makePartMesh, setOutlines, partBounds, partAngles, quatAngles } from "./world.js";

export const MAX_CLONED = 1000;     // cloned parts alive at once
const MAX_RECORD = 58000;           // characters in one clone's record
const r3 = (n) => Math.round(n * 1000) / 1000;
const b36 = (n) => n.toString(36);
const newKey = (first) => first + Math.random().toString(36).slice(2, 10);
// Settings a clone copies from the part it was made from (if they differ from the design).
const COPIED = ["name", "color", "transparency", "collide", "anchored", "size", "material", "shape", "kind", "spin", "move"];

export function createScriptWorld({ scene, game, physics, player, tools, sync = null, room = null, fail, onNew, onGone }) {
  const design = new Map(game.parts.filter((p) => p.kind !== "tool").map((p) => [p.id, p]));
  const groupNames = new Map(Object.entries(game.groups || {}).map(([id, g]) => [id, g.name])); // clones add theirs
  const clones = new Map();   // clone id → Set of its part ids still alive
  const allIds = new Map();   // clone id → every part id it had
  const partState = new Map();// part id → latest shared changes (also for parts that aren't here yet)
  let alive = 0;

  // ── What we tell everyone (sent once per frame, all together) ──
  let ops = null;
  const op = () => (ops ||= { clones: {}, dropped: [], gone: [], joints: {}, broke: [], forget: [] });
  function flush() {
    if (ops && room) room.sendWorldChanges(ops);
    ops = null;
  }

  // ── Building a clone from its record ──
  // record: { p: [[designId or "", x, y, z, rx, ry, rz, changes or 0], ...], w: [[i, j], ...], g: group name }
  function build(cid, rec) {
    if (rec.g) groupNames.set(cid, String(rec.g).slice(0, 40));
    const list = rec.p.map(([src, x, y, z, rx, ry, rz, spec], i) => {
      const part = cleanPart({
        ...(design.get(src) || {}), ...(spec && typeof spec === "object" ? spec : {}),
        id: `${cid}p${b36(i)}`, pos: [x, y, z], rot: 0, tilt: 0, ang: [rx, ry, rz], group: rec.g ? cid : undefined, locked: false,
      });
      const mesh = makePartMesh(part);
      setOutlines([mesh], game.outlines !== false);
      scene.add(mesh);
      return { part, mesh, src, spec };
    }).filter((x) => x.part.kind !== "tool");
    const ids = new Set(list.map((x) => x.part.id));
    const welds = (rec.w || []).map(([i, j], n) => ({ id: `${cid}w${b36(n)}`, a: `${cid}p${b36(i)}`, b: `${cid}p${b36(j)}` })).filter((w) => ids.has(w.a) && ids.has(w.b));
    const { parts, created } = physics.addParts(list, welds);
    parts.forEach((lp, i) => {
      lp.root = list[i].src || null;
      lp.clone = cid;
      player.addPart(lp);
      if (lp.mesh) tools.scriptApi.addMesh(lp.mesh);
    });
    clones.set(cid, new Set(ids));
    allIds.set(cid, [...ids]);
    alive += parts.length;
    sync?.adopt(created);
    onNew?.(parts);
    return { parts, created };
  }

  function removeLocal(lps) {
    lps = lps.filter((p) => p && !p.gone);
    if (!lps.length) return;
    for (const p of lps) {
      onGone?.(p);
      player.removePart(p);
      if (p.mesh) tools.scriptApi.removeMesh(p.mesh);
      if (p.clone) { clones.get(p.clone)?.delete(p.id); alive--; }
    }
    const made = physics.removeParts(lps);
    for (const p of lps) if (p.clone && p.mesh) { scene.remove(p.mesh); p.mesh.material.dispose(); }
    sync?.adopt(made);
  }
  function dropClone(cid) {
    const left = [...(clones.get(cid) || [])].map((id) => physics.partById(id));
    removeLocal(left);
    clones.delete(cid);
    allIds.delete(cid);
    groupNames.delete(cid);
  }

  // ── For the script host ──
  function changesOf(lp) {
    const base = lp.root ? design.get(lp.root) : lp.clone ? null : design.get(lp.id);
    const spec = {};
    for (const k of COPIED) {
      const now = lp[k];
      if (JSON.stringify(now) !== JSON.stringify(base?.[k])) spec[k] = now === undefined ? null : now;
    }
    return { src: lp.root || (lp.clone ? "" : lp.id), spec: Object.keys(spec).length ? spec : 0 };
  }
  const fromLive = (lp) => {
    const onTrack = lp.entry.type === "kinematic";
    return { ...changesOf(lp), pos: onTrack ? lp.base : lp.pos, ang: quatAngles(onTrack ? lp.baseQuat : lp.wq), size: lp.size, shape: lp.shape };
  };
  const fromDesign = (p) => ({ src: p.id, spec: 0, pos: p.pos, ang: partAngles(p), size: p.size, shape: p.shape });

  // By name: a group or part as it was designed (so it works even after the original was destroyed).
  function designNamed(name) {
    const gid = Object.keys(game.groups || {}).find((g) => game.groups[g].name === name);
    const parts = gid ? [...design.values()].filter((p) => p.group === gid) : [];
    if (parts.length) return { items: parts.map(fromDesign), ids: parts.map((p) => p.id), welds: game.welds || [], group: name };
    const one = [...design.values()].find((p) => p.name === name);
    return one ? { items: [fromDesign(one)], ids: [one.id], welds: [], group: null } : null;
  }
  const liveSource = (lps, group = null) => ({ items: lps.map(fromLive), ids: lps.map((p) => p.id), welds: physics.weldList().map((w) => [w.a, w.b]), group });

  function make({ items, ids, welds, group }, center) {
    if (!items.length) fail("There's nothing to clone there");
    if (alive + items.length > MAX_CLONED) fail(`There can be ${MAX_CLONED} cloned parts at once (there are ${alive} now). Destroy some first.`);
    let off = [0, 0, 0];
    if (center) {
      const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
      for (const it of items) {
        const b = partBounds({ pos: it.pos, size: it.size, shape: it.shape, ang: it.ang });
        for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], b.min[i]); hi[i] = Math.max(hi[i], b.max[i]); }
      }
      off = center.map((v, i) => v - (lo[i] + hi[i]) / 2);
    }
    const index = new Map(ids.map((id, i) => [id, i]));
    const rec = {
      p: items.map((it) => [it.src, ...it.pos.map((v, i) => r3(v + off[i])), ...it.ang, it.spec]),
      w: welds.filter(([a, b]) => index.has(a) && index.has(b)).map(([a, b]) => [index.get(a), index.get(b)]),
    };
    if (group) rec.g = group;
    const text = JSON.stringify(rec);
    if (text.length > MAX_RECORD) fail("That's too big to clone in one go. Clone it in smaller pieces.");
    const cid = newKey("c");
    op().clones[cid] = text;
    const made = build(cid, JSON.parse(text)); // from the text, so it's exactly what everyone else gets
    for (const e of made.created) if (e.netId && sync) sync.claim(e, true);
    return made.parts;
  }

  function destroy(lps) {
    lps = [...new Set(lps)].filter((p) => p && !p.gone);
    if (!lps.length) return;
    const cids = new Set(lps.map((p) => p.clone).filter(Boolean));
    for (const p of lps) op().gone.push(p.id);
    removeLocal(lps);
    for (const cid of cids) if (!clones.get(cid)?.size) { // the whole clone is gone: forget it completely
      op().forget.push(...(allIds.get(cid) || []));
      if (op().clones[cid]) delete op().clones[cid]; else op().dropped.push(cid);
      dropClone(cid);
    }
  }

  // ── Welds made by scripts ──
  const joints = new Map(); // weld id → "a,b,…pose" we haven't been able to apply yet
  const poseOf = (a, b) => {
    const inv = a.wq.clone().invert();
    const p = new THREE.Vector3(...b.pos).sub(new THREE.Vector3(...a.pos)).applyQuaternion(inv), q = inv.multiply(b.wq);
    return [p.x, p.y, p.z, q.x, q.y, q.z, q.w].map((n) => Math.round(n * 1e4) / 1e4);
  };
  function weld(a, b) {
    for (const p of [a, b]) if (p.entry.type === "dynamic" && sync && sync.ownerOf(p.entry.netId) !== room.uid) sync.claim(p.entry, true);
    const id = newKey("w");
    op().joints[id] = [a.id, b.id, ...poseOf(a, b)].join(",");
    const made = physics.addWeld(id, a.id, b.id);
    sync?.adopt(made);
    for (const e of made) if (e.netId && sync) sync.claim(e, true);
  }
  function applyJoint(id, v) {
    const f = String(v).split(","), a = physics.partById(f[0]), b = physics.partById(f[1]), n = f.slice(2).map(Number);
    if (!a || !b) return false;
    // Put the two where the host had them before they're stuck together.
    if (n.length === 7 && n.every(Number.isFinite) && a.entry !== b.entry && !a.entry.removed && !b.entry.removed) {
      const rel = new THREE.Quaternion(n[3], n[4], n[5], n[6]).normalize(), p = new THREE.Vector3(n[0], n[1], n[2]);
      if (b.entry.type === "dynamic") {
        const at = p.applyQuaternion(a.wq).add(new THREE.Vector3(...a.pos));
        physics.movePart(b, at.toArray(), a.wq.clone().multiply(rel));
      } else if (a.entry.type === "dynamic") {
        const qa = b.wq.clone().multiply(rel.clone().invert());
        physics.movePart(a, new THREE.Vector3(...b.pos).sub(p.applyQuaternion(qa)).toArray(), qa);
      }
    }
    const made = physics.addWeld(id, a.id, b.id);
    sync?.adopt(made); // (never inline: with no sync, the call itself would be skipped)
    return true;
  }
  function unweld(ids) {
    if (!ids.length) return;
    for (const id of ids) if (op().joints[id]) delete op().joints[id]; else op().broke.push(id);
    const made = physics.breakWelds(ids);
    sync?.adopt(made); // (never inline: with no sync, the call itself would be skipped)
  }

  // ── Hearing about it from the host ──
  const goneIds = new Set();
  let applyState = null; // (lp, changes) → from the runtime
  function retryJoints() { for (const [id, v] of joints) if (applyJoint(id, v)) joints.delete(id); }
  room?.watchWorldChanges({
    clone(cid, text) {
      if (clones.has(cid) || !/^c[a-z0-9]{1,12}$/.test(cid)) return;
      let rec = null;
      try { rec = JSON.parse(text); } catch { rec = null; }
      if (!Array.isArray(rec?.p) || rec.p.length > MAX_CLONED || alive + rec.p.length > MAX_CLONED * 2 || !rec.p.every(Array.isArray)) return;
      const { parts } = build(cid, rec);
      removeLocal(parts.filter((p) => goneIds.has(p.id)));
      for (const p of parts) if (!p.gone && partState.has(p.id)) applyState?.(p, partState.get(p.id));
      retryJoints();
    },
    drop(cid) { if (clones.has(cid)) dropClone(cid); },
    gone(id) { goneIds.add(id); const p = physics.partById(id); if (p) removeLocal([p]); },
    joint(id, v) { if (physics.weldList().some((w) => w.id === id) || physics.brokenWelds().includes(id)) return; if (!applyJoint(id, v)) joints.set(id, v); },
  });

  // ── Tweens: gliding settings to new values ──
  const EASE = {
    linear: (t) => t,
    smooth: (t) => t * t * (3 - 2 * t),
    in: (t) => t * t,
    out: (t) => 1 - (1 - t) * (1 - t),
    bounce: (t) => { const n = 7.5625, d = 2.75; if (t < 1 / d) return n * t * t; if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75; if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375; return n * (t -= 2.625 / d) * t + 0.984375; },
  };
  let tweens = [];
  // goals: { prop: { from, to, mix(k) → value } }; set(prop, value); done()
  function tween(p, goals, seconds, style, set, done, t) {
    for (const o of tweens) if (o.p === p) for (const k of Object.keys(goals)) delete o.goals[k]; // newest wins
    tweens.push({ p, goals, seconds: Math.max(0.001, seconds), ease: EASE[style], set, done, start: t });
  }
  const stopTween = (p) => { tweens = tweens.filter((o) => o.p !== p); };
  function updateTweens(t) {
    for (const o of tweens.slice()) {
      if (o.p.gone) { o.over = true; continue; }
      const k = Math.min(1, (t - o.start) / o.seconds), e = k >= 1 ? 1 : o.ease(k);
      for (const [prop, g] of Object.entries(o.goals)) o.set(prop, g.mix(e));
      if (k >= 1) { o.over = true; if (o.done) o.done(); }
    }
    tweens = tweens.filter((o) => !o.over);
  }

  // Clones that fell out of the world are finished.
  let sweepTimer = 0;
  function sweep(dt) {
    if ((sweepTimer += dt) < 1) return;
    sweepTimer = 0;
    for (const ids of [...clones.values()]) {
      const lps = [...ids].map((id) => physics.partById(id));
      if (lps.length && lps.every((p) => p?.entry.removed)) destroy(lps);
    }
  }
  // A new script host starts the scripts over, so what the old ones made goes away.
  function reset() {
    tweens = [];
    for (const cid of [...clones.keys()]) dropClone(cid);
    ops = null;
    room?.clearClones();
  }
  function dispose() {
    tweens = [];
    for (const ids of clones.values()) for (const id of ids) { const m = physics.partById(id)?.mesh; if (m) { scene.remove(m); m.material.dispose(); } }
    clones.clear();
  }

  return {
    designNamed, liveSource, make, destroy, weld, unweld, tween, stopTween, updateTweens, sweep, flush, reset, dispose, partState,
    styles: Object.keys(EASE), groupName: (p) => (p.group ? groupNames.get(p.group) || null : null),
    isDesign: (id) => design.has(id),
    set applyState(f) { applyState = f; },
    get alive() { return alive; },
  };
}
