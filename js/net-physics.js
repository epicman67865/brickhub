// Keeps loose (unanchored) objects in the same place for everyone in a multiplayer game.
//
// Each loose object has one owner who simulates it and broadcasts where it is (~10 times a second,
// only while it's moving). Everyone else's copy follows that broadcast. Touching an object
// (pushing it, standing on it) makes you its owner, so it reacts instantly for you. Objects nobody
// has touched, or whose owner left, belong to the "host" (see multiplayer.js).
const SEND_EVERY = 0.1;      // seconds between broadcasts of a moving object
const RECLAIM_AFTER = 400;   // ms: don't grab an object someone else claimed this recently

export function createPhysicsSync({ physics, room, player }) {
  const me = room.uid;
  // The list of objects changes when explosions break welds (one object becomes several).
  let objs = physics.netObjects();
  const state = new Map();  // id → { o, at } latest known owner (from the database or our own claim)
  const latest = new Map(); // id → last broadcast, kept for objects we don't have yet (not split here yet)
  const sentAsleep = new Set();
  let timer = 0;
  let ready = false; // until we know who's in the game, just simulate locally and say nothing
  room.roomReady.then(() => { ready = true; });

  function apply(e, v) {
    if (v.g) { physics.remove(e); return; } // fell out of the world on the owner's screen
    if (v.o !== me && Number.isFinite(v.x)) physics.setNet(e, v);
  }
  room.watchObjects((id, v) => {
    if (!v) { state.delete(id); latest.delete(id); return; }
    latest.set(id, v);
    state.set(id, { o: v.o, at: performance.now() });
    const e = physics.byNetId(id);
    if (e && !e.removed) apply(e, v);
  });

  const ownerOf = (id) => {
    const o = state.get(id)?.o;
    return o && room.isPresent(o) ? o : room.hostUid();
  };

  function send(e) {
    room.sendObject(e.netId, physics.readState(e)).catch(() => {});
  }
  function claim(e, force = false) {
    const s = state.get(e.netId);
    if (!force && s && s.o !== me && room.isPresent(s.o) && performance.now() - s.at < RECLAIM_AFTER) return;
    state.set(e.netId, { o: me, at: performance.now() });
    physics.setOwned(e, true);
    sentAsleep.delete(e.netId);
    send(e);
  }
  // Explosions: everyone agrees the person who fired owns what it hit (they push it).
  function assign(e, uid) {
    state.set(e.netId, { o: uid, at: performance.now() });
    physics.setOwned(e, uid === me);
    sentAsleep.delete(e.netId);
  }
  // New pieces after welds broke: catch up on anything already said about them.
  function adopt(entries) {
    objs = physics.netObjects();
    for (const e of entries) {
      if (!e.netId || e.removed) continue;
      const v = latest.get(e.netId);
      if (v) apply(e, v);
    }
  }

  function update(dt) {
    if (!ready) return;
    // Pushing (walking into) or standing on a loose object makes it ours. Just being bumped by
    // someone else's object doesn't, so two people don't fight over it.
    for (const p of player.touched) {
      if (!p.entry?.netId || p.entry.removed || ownerOf(p.entry.netId) === me) continue;
      if (player.moving || p === player.ground) claim(p.entry);
    }

    // Simulate what we own; follow everything else.
    for (const e of objs) if (!e.removed) physics.setOwned(e, ownerOf(e.netId) === me);

    timer += dt;
    if (timer < SEND_EVERY) return;
    timer = 0;
    for (const e of objs) {
      if (!e.owned) continue;
      if (e.removed) {
        if (e.fellOut && !e.sentGone) { e.sentGone = true; room.sendObject(e.netId, { g: 1 }).catch(() => {}); }
        continue;
      }
      const asleep = e.body.isSleeping();
      if (asleep && sentAsleep.has(e.netId)) continue; // resting: nothing new to say
      if (asleep) sentAsleep.add(e.netId); else sentAsleep.delete(e.netId);
      send(e);
    }
  }

  return { update, ownerOf, claim, assign, adopt, send, get ready() { return ready; } };
}
