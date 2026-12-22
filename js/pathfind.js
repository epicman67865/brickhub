// Finding a way for NPCs, by feeling around in the real physics world (so doors that open, bridges
// that move and walls that scripts make are all noticed).
//
// The ground is searched in a grid of spots, 1.5 studs apart, each with its own height, so stairs,
// floors above each other and ramps all work. From a spot you can walk, step up, jump up, drop
// down, or jump over a gap. Long searches are spread over many frames.
import RAPIER from "rapier";

// What moves: a person, unless told otherwise. cell: distance between spots, half: half its width,
// step: how much it climbs between two spots, drop: how far down it dares to go.
const PERSON = { cell: 1.5, half: 0.72, height: 5.2, step: 1.6, drop: 45, danger: 1.35 };
const GRAVITY = 196.2;
const MAX_NODES = 5000;      // give up (and go as close as possible) after this many spots
const CACHE_MS = 2500;       // how long we trust what we felt
const NO_TURN = { x: 0, y: 0, z: 0, w: 1 }, DOWN = { x: 0, y: -1, z: 0 };
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

export function createPathfinder(physics, size = {}) {
  const { cell: CELL, half: HALF, height: HEIGHT, step: STEP, drop: DROP, danger: DANGER } = { ...PERSON, ...size };
  const LIFT = STEP - 0.25; // bodies are checked from this high up, so small steps don't count as walls
  const { world } = physics;
  let plate, body, sweeper, wide, dangers = physics.live.some((p) => p.kind === "kill");
  const shapes = () => {
    plate ||= new RAPIER.Cuboid(HALF, 0.05, HALF);
    body ||= new RAPIER.Cuboid(HALF, (HEIGHT - 0.5) / 2, HALF);
    wide ||= new RAPIER.Cuboid(DANGER, 2.6, DANGER);
    sweeper ||= new RAPIER.Cuboid(HALF - 0.05, Math.max(0.3, (Math.max(3.5, HEIGHT - 0.35) - LIFT) / 2), HALF - 0.05);
  };
  let cachedFor = null;
  let skip = null; // parts to look straight through (a vehicle's own)
  const solid = (c) => { const p = physics.partOf(c); return !!p && p.collide !== false && !skip?.has(p); };
  const inside = (shape, x, y, z) => !!world.intersectionWithShape({ x, y, z }, NO_TURN, shape, undefined, undefined, undefined, undefined, solid);

  // The floor below (x, top, z): { y, part } | "blocked" (a wall or low ceiling is there) | null (nothing).
  function floor(x, z, top, depth) {
    shapes();
    const h = world.castShape({ x, y: top, z }, NO_TURN, DOWN, plate, 0, depth, true, undefined, undefined, undefined, undefined, solid);
    if (!h) return null;
    const d = h.time_of_impact ?? h.toi;
    if (d < 1e-4) return "blocked";
    const y = top - d - 0.05, part = physics.partOf(h.collider);
    if (part?.kind === "kill") return "danger";
    // Keep a little away from kill bricks.
    if (dangers && world.intersectionWithShape({ x, y: y + 2.4, z }, NO_TURN, wide, undefined, undefined, undefined, undefined, (c) => physics.partOf(c)?.kind === "kill" && !skip?.has(physics.partOf(c)))) return "danger";
    if (inside(body, x, y + 0.45 + (HEIGHT - 0.5) / 2, z)) return "blocked";
    return { y, part };
  }
  // Can a body slide straight from a to b, with its feet about 1.3 above `y`?
  function open(ax, az, bx, bz, y) {
    shapes();
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
    if (len < 1e-6) return true;
    return !world.castShape({ x: ax, y: y + LIFT + Math.max(0.3, (Math.max(3.5, HEIGHT - 0.35) - LIFT) / 2), z: az }, NO_TURN, { x: dx / len, y: 0, z: dz / len }, sweeper, 0, len, true, undefined, undefined, undefined, undefined, solid);
  }

  let cache = new Map(), cacheAt = 0;
  // From a spot at height y, what's at grid cell (i, k)?
  function feel(i, k, y, jumpUp) {
    const key = `${i},${k},${Math.round(y * 4)},${jumpUp > STEP ? 1 : 0}`;
    const got = cache.get(key);
    if (got !== undefined) return got;
    const x = i * CELL, z = k * CELL;
    let r = floor(x, z, y + STEP, DROP + STEP), jump = false;
    if (r === "blocked" && jumpUp > STEP) { r = floor(x, z, y + jumpUp, jumpUp + 0.5); jump = true; }
    const out = r && typeof r === "object" ? { y: r.y, jump } : r;
    cache.set(key, out);
    return out;
  }

  // Straight there without searching? (No jumps or big drops on the way.)
  function clear(a, b, maxDown = 2.5) {
    const len = Math.hypot(b[0] - a[0], b[2] - a[2]), n = Math.max(1, Math.ceil(len / 1.2));
    if (n > 60) return false;
    let y = a[1], px = a[0], pz = a[2];
    for (let s = 1; s <= n; s++) {
      const x = a[0] + ((b[0] - a[0]) * s) / n, z = a[2] + ((b[2] - a[2]) * s) / n;
      const f = floor(x, z, y + STEP, STEP + maxDown);
      if (!f || typeof f === "string" || !open(px, pz, x, z, Math.max(y, f.y))) return false;
      y = f.y; px = x; pz = z;
    }
    return Math.abs(y - b[1]) < 3;
  }

  // ── Searches ──
  const routes = new Map(); // place → { at, spots: spot → the rest of the way }
  const jobs = [], stats = []; // stats: [spots looked at, ms, found] of recent searches
  // goal: { pos: [x, y, z], near(x, y, z) → true when that's close enough }. can: { speed, jump }.
  // Returns a job: { done, ok, path: [{ x, y, z, jump }] }. ok = false: the path only gets close.
  function find(from, goal, can) {
    const job = {
      done: false, ok: false, path: [], goal, from, skip: can.skip || null,
      jumpUp: Math.min(20, (can.jump * can.jump) / (2 * GRAVITY) - 0.6), reach: can.speed * ((2 * can.jump) / GRAVITY) * 0.85,
      nodes: new Map(), heap: [], count: 0, best: null, cancelled: false,
      where: [...goal.pos.map((v) => Math.round(v / 4)), Math.round(can.speed / 4), Math.round(can.jump / 10)].join(),
    };
    const i = Math.round(from[0] / CELL), k = Math.round(from[2] / CELL);
    skip = job.skip;
    // Start from the closest spot we can actually stand on.
    let start = null;
    for (const [di, dk] of [[0, 0], ...DIRS]) {
      const f = floor((i + di) * CELL, (k + dk) * CELL, from[1] + STEP, STEP + 8);
      if (f && typeof f === "object" && (!start || (di === 0 && dk === 0))) { start = { i: i + di, k: k + dk, y: f.y }; if (!di && !dk) break; }
    }
    if (!start) { job.done = true; return job; }
    add(job, null, start.i, start.k, start.y, 0, false);
    jobs.push(job);
    return job;
  }
  const h = (job, x, y, z) => { const p = job.goal.pos; return Math.hypot(p[0] - x, (p[1] - y) * 0.8, p[2] - z); };
  function add(job, parent, i, k, y, g, jump) {
    const key = `${i},${k},${Math.round(y * 2)}`, old = job.nodes.get(key);
    if (old && old.g <= g + 1e-6) return;
    const x = i * CELL, z = k * CELL, n = { key, i, k, x, y, z, g, h: h(job, x, y, z), parent, jump, closed: false };
    n.f = g + n.h * 1.35; // (a bit greedy: much faster, and still a good way)
    if (old) old.closed = true;
    job.nodes.set(key, n);
    push(job.heap, n);
    if (!job.best || n.h < job.best.h) job.best = n;
  }
  function expand(job, n) {
    for (const [di, dk] of DIRS) {
      const i = n.i + di, k = n.k + dk, x = i * CELL, z = k * CELL, flat = CELL * Math.hypot(di, dk);
      const at = feel(i, k, n.y, job.jumpUp);
      if (at && typeof at === "object") {
        if (at.y > n.y + STEP + 0.01 && !at.jump) continue;
        const top = Math.max(n.y, at.y);
        if (at.jump && (at.y - n.y > job.jumpUp || (di && dk))) continue; // jump up straight on, not at a corner
        if (di && dk) { const a = feel(i, n.k, n.y, 0), b = feel(n.i, k, n.y, 0); if (!a || !b || a === "blocked" || b === "blocked" || a === "danger" || b === "danger") continue; }
        if (!open(n.x, n.z, x, z, at.jump ? at.y - 0.8 : top)) continue;
        const down = Math.max(0, n.y - at.y);
        add(job, n, i, k, at.y, n.g + Math.hypot(flat, at.y - n.y) + (at.jump ? 3 : 0) + (down > STEP ? down * 0.3 + 1 : 0), at.jump);
        if (down <= 4) continue;
      } else if (at === "blocked") continue;
      // Nothing there (or lava, or a long way down): maybe jump across.
      for (let s = 2; s * flat <= job.reach && s <= 7; s++) {
        const far = feel(n.i + di * s, n.k + dk * s, n.y, 0);
        if (!far || typeof far === "string") { if (far === "blocked") break; continue; }
        if (n.y - far.y > 4 || far.y - n.y > 1.5) continue;
        if (open(n.x, n.z, n.x + di * s * CELL, n.z + dk * s * CELL, n.y + 1.2)) add(job, n, n.i + di * s, n.k + dk * s, far.y, n.g + s * flat + 5, true);
        break;
      }
    }
  }
  function finish(job, end, ok) {
    job.done = true;
    stats.push([job.count, Math.round(job.ms * 10) / 10, ok]);
    if (stats.length > 50) stats.shift();
    job.ok = ok;
    const out = [];
    for (let n = end; n?.parent; n = n.parent) out.push({ x: n.x, y: n.y, z: n.z, jump: n.jump, key: n.key });
    job.path = out.reverse();
    if (end?.joins) job.path.push(...end.joins);
    // Others going to the same place can join this way when they come across it.
    if (ok) {
      if (!routes.has(job.where) || performance.now() - routes.get(job.where).at > CACHE_MS) routes.set(job.where, { at: performance.now(), spots: new Map() });
      const r = routes.get(job.where);
      job.path.forEach((p, i) => { if (!r.spots.has(p.key)) r.spots.set(p.key, job.path.slice(i + 1)); });
      if (routes.size > 40) routes.delete(routes.keys().next().value);
    }
    job.nodes = job.heap = null;
  }
  // Work on searches for a few milliseconds.
  function update(ms = 3) {
    if (!jobs.length) return;
    const before = skip;
    const start = performance.now();
    if (start - cacheAt > CACHE_MS || cache.size > 60000) { cache = new Map(); cacheAt = start; dangers = physics.live.some((p) => p.kind === "kill"); }
    while (jobs.length && performance.now() - start < ms) {
      const job = jobs[0], began = performance.now();
      if (job.cancelled) { jobs.shift(); continue; }
      skip = job.skip;
      if (cachedFor !== skip) { cache = new Map(); cachedFor = skip; } // (another vehicle: what counts as in the way is different)
      const known = routes.get(job.where), way = known && began - known.at < CACHE_MS ? known.spots : null;
      for (let c = 0; c < 12 && !job.done; c++) {
        let n = pop(job.heap);
        while (n?.closed) n = pop(job.heap);
        if (!n || ++job.count > MAX_NODES) { finish(job, job.best, false); break; }
        n.closed = true;
        if (job.goal.near(n.x, n.y, n.z)) { finish(job, n, true); break; }
        if (way?.has(n.key)) { n.joins = way.get(n.key); finish(job, n, true); break; }
        expand(job, n);
      }
      job.ms = (job.ms || 0) + performance.now() - began;
      if (job.done) jobs.shift();
    }
    skip = before;
  }
  return { find, clear, floor, update, stats, set skip(x) { skip = x; }, cell: CELL, get busy() { return jobs.length; } };
}

// A small binary heap, smallest f first.
function push(a, n) {
  let i = a.push(n) - 1;
  while (i) { const p = (i - 1) >> 1; if (a[p].f <= n.f) break; a[i] = a[p]; i = p; }
  a[i] = n;
}
function pop(a) {
  if (!a.length) return null;
  const top = a[0], n = a.pop();
  if (a.length) {
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= a.length) break;
      if (c + 1 < a.length && a[c + 1].f < a[c].f) c++;
      if (a[c].f >= n.f) break;
      a[i] = a[c]; i = c;
    }
    a[i] = n;
  }
  return top;
}
