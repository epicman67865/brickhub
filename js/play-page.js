// The game player page: loads a game, runs the local player, joins multiplayer + chat.
import { initPage, db, $, el, doc, getDoc, setDoc, updateDoc, increment, submitReport, getProfile, claimReward, waitText, CURRENCY } from "./common.js";
import { loadShop, cosmeticsFor } from "./cosmetics.js";
import { parseGame, makePartMesh, setupScene, setOutlines, cleanToolRefs } from "./world.js";
import { createPlayer } from "./player-controller.js";
import { joinRoom } from "./multiplayer.js";
import { CHAT_MAX } from "./realtime.js";
import { createToolSystem } from "./tool-system.js";
import { createScriptRuntime } from "./script-runtime.js";
import { resolveToolScripts } from "./toolbox-scripts.js";
import { createPhysics, loadPhysics } from "./physics.js";
import { createPhysicsSync } from "./net-physics.js";
import { TOOLS } from "./tools.js";
import { isMuted, setMuted } from "./sounds.js";

const NAME_COLORS = ["#ff8a80", "#ffd180", "#ffff8d", "#b9f6ca", "#84ffff", "#82b1ff", "#b388ff", "#ff80ab", "#ccff90", "#a7ffeb"];
const nameColor = (name) => NAME_COLORS[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % NAME_COLORS.length];

async function main() {
  const { profile } = await initPage({ nav: false });
  const id = new URLSearchParams(location.search).get("id");

  let meta = null;
  try {
    const snap = id ? await getDoc(doc(db, "games", id)) : null;
    if (snap?.exists()) meta = snap.data();
  } catch { /* permission denied = removed game */ }
  if (!meta) {
    $("loading").querySelector(".card").textContent = "This game doesn't exist or was removed.";
    return;
  }

  document.title = `${meta.title} · ${document.title}`;
  $("gTitle").textContent = meta.title;
  $("gBy").textContent = `by ${meta.ownerName}`;
  $("reportBtn").onclick = () => submitReport(profile, "game", id, `the game "${meta.title}"`);
  updateDoc(doc(db, "games", id), { plays: increment(1) }).catch(() => {});

  loadPhysics().catch(() => {}); // start downloading the engine right away
  const shop = await loadShop();
  let raw = null;
  try { raw = JSON.parse(meta.data); } catch { raw = null; }
  if (raw && typeof meta.scripts === "string") { try { raw.scripts = JSON.parse(meta.scripts); } catch { raw.scripts = []; } }
  const game = parseGame(raw || meta.data);
  // Toolbox scripts: their code comes from the toolbox (so deleted models stop working everywhere).
  let toolRefs = [];
  try { toolRefs = cleanToolRefs(JSON.parse(meta.toolScripts || "[]"), new Set(game.parts.map((p) => p.id))); } catch { toolRefs = []; }
  if (toolRefs.length) game.scripts.push(...await resolveToolScripts(toolRefs));
  const canvas = $("view");
  canvas.style.touchAction = "none";
  const { renderer, scene, camera, sun } = setupScene(canvas, game.sky, { shadowSize: 70 });
  const meshes = game.parts.map((p) => makePartMesh(p));
  scene.add(...meshes);
  if (game.outlines === false) setOutlines(meshes, false); // the game's "Block outlines" setting

  let player = null, room = null, tools = null, runtime = null;

  // ── Chat UI ──
  const chat = $("chat"), log = $("chatLog"), input = $("chatInput");
  const isMod = profile.role === "mod";
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 40;

  function addLine(line) {
    const stick = nearBottom();
    log.append(line);
    while (log.children.length > 100) log.firstChild.remove();
    if (stick) log.scrollTop = log.scrollHeight;
    setTimeout(() => line.classList.add("faded"), 15000); // fades out unless chat is open
  }
  const systemLine = (text) => addLine(el("div", { class: "chat-line system" }, el("span", { class: "msg" }, text)));

  function chatLine(msg) {
    // Everything is inserted as plain text (textContent), never as HTML.
    const acts = el("span", { class: "acts" },
      msg.uid !== profile.uid
        ? el("button", {
          title: "Report this message",
          onclick: () => submitReport(profile, "user", msg.uid, msg.name, `Chat in "${meta.title}": "${msg.text}"`),
        }, "⚑")
        : null,
      isMod
        ? el("button", {
          title: "Delete message (mod)",
          onclick: () => room.deleteChat(msg.id).catch(() => systemLine("Couldn't delete: is your account in the Realtime Database mods list?")),
        }, "✕")
        : null);
    return el("div", { class: "chat-line", "data-id": msg.id },
      el("span", { class: "msg" }, el("span", { class: "who", style: `color:${nameColor(msg.name)}` }, msg.name + ":"), msg.text),
      acts);
  }

  if (profile.banned) {
    input.disabled = true;
    input.placeholder = "Chat is off for banned accounts";
  }
  const openChat = () => { if (!input.disabled) input.focus(); };
  const idleHint = input.placeholder;
  input.addEventListener("focus", () => {
    chat.classList.add("open");
    input.placeholder = "Type a message… (Enter to send, Esc to close)";
    player?.clearKeys();
    log.scrollTop = log.scrollHeight;
  });
  input.addEventListener("blur", () => { chat.classList.remove("open"); input.placeholder = idleHint; });
  input.addEventListener("input", () => {
    const left = CHAT_MAX - input.value.length;
    $("chatCount").textContent = left <= 40 ? left : "";
  });
  input.addEventListener("keydown", async (e) => {
    e.stopPropagation();
    if (e.key === "Escape") { input.blur(); return; }
    if (e.key !== "Enter") return;
    e.preventDefault();
    const text = input.value;
    if (!text.trim()) { input.blur(); return; }
    const res = await room.sendChat(text);
    if (res.ok) runtime?.chat(text);
    if (res.ok) { input.value = ""; $("chatCount").textContent = ""; input.blur(); }
    else if (res.reason === "fast") systemLine("Slow down: one message per second.");
    else if (res.reason === "denied") systemLine("Message not sent. Chat may be off for your account, or multiplayer is offline.");
  });
  addEventListener("keydown", (e) => {
    if (document.activeElement === input) return;
    if (e.key === "Enter" || e.key === "/") { e.preventDefault(); openChat(); }
  });
  canvas.addEventListener("pointerdown", () => input.blur());

  // ── Multiplayer ──
  room = joinRoom({
    gameId: id, profile, scene, camera, canvas,
    labels: $("labels"),
    cosmeticsOf: async (uid) => cosmeticsFor(await getProfile(uid), shop),
    onChat: (msg) => addLine(chatLine(msg)),
    onChatRemoved: (msgId) => log.querySelector(`[data-id="${CSS.escape(msgId)}"]`)?.remove(),
    onPeople: (names) => {
      $("people").textContent = `👥 ${names.length} here`;
      $("people").title = names.join(", ");
    },
    onJoinLeave: (name, joined) => systemLine(`${name} ${joined ? "joined" : "left"}`),
    onFeed: ({ killer, victim, weapon }) => systemLine(killer === victim ? `💥 ${victim} blew themselves up`
      : weapon === "rocket" ? `💥 ${killer} blew up ${victim}` : `${TOOLS[weapon]?.icon || "💥"} ${killer} took out ${victim}`),
    onStatus: (state, err) => {
      if (state === "reconnecting") $("people").textContent = "Reconnecting…";
      if (state === "offline" || state === "error") {
        $("people").textContent = "Solo (multiplayer offline)";
        $("people").title = err ? `Error: ${err.message}` : "Couldn't reach the Realtime Database";
      }
    },
  });
  addEventListener("pagehide", () => room.leave());

  // Physics world: anchored parts fixed, moving parts on the server clock (so they line up for
  // everyone), loose parts simulated.
  let physics;
  try {
    physics = await createPhysics(game, meshes, { timeSource: room.serverTime });
  } catch (err) {
    console.error(err);
    $("loading").querySelector(".card").textContent = "Couldn't start the physics engine. Check your connection and reload.";
    return;
  }
  player = createPlayer({
    scene, camera, canvas, sun, physics, meshes, seats: room.seats,
    avatarColors: profile.avatar,
    cosmetics: cosmeticsFor(profile, shop),
    onDeath: (cause) => tools.handleDeath(cause),
    onCheckpoint: () => flash("Checkpoint!"),
    onWin: (t) => {
      $("winTime").textContent = `Time: ${t.toFixed(2)}s`;
      $("winBox").classList.remove("hidden");
    },
  });
  room.attachPlayer(player);
  const physicsSync = createPhysicsSync({ physics, room, player }); // loose objects match for everyone
  // HP, tools and death (pickups are shared through the room).
  tools = createToolSystem({ scene, camera, canvas, player, game, meshes, room, hudRoot: document.body, physics, sync: physicsSync });
  // Scripts. Errors and print() go to an Output panel only the owner and mods can open.
  const canSeeOutput = profile.role === "mod" || meta.ownerUid === profile.uid;
  const outLines = [];
  $("outputBtn").hidden = !canSeeOutput || !game.scripts.length;
  $("outputBtn").onclick = () => { $("playOutput").hidden = !$("playOutput").hidden; };
  $("playOutClose").onclick = () => { $("playOutput").hidden = true; };
  // Brickbux rewards: only in games made by a mod (the database rules check this too).
  const rewards = {};
  if (meta.rewards && typeof meta.rewards === "object") {
    for (const [k, v] of Object.entries(meta.rewards)) if (/^[A-Za-z0-9_]{1,20}$/.test(k) && Number.isInteger(v) && v > 0) rewards[k] = v;
  }
  const owner = Object.keys(rewards).length ? await getProfile(meta.ownerUid).catch(() => null) : null;
  const rewardBusy = new Set();
  async function giveReward(name, amount) {
    if (rewardBusy.has(name)) return;
    rewardBusy.add(name);
    const res = await claimReward(profile, id, name, amount);
    rewardBusy.delete(name);
    if (res.ok) runtime.notify(`+${amount} ${CURRENCY}!`, 3);
    else if (res.waitMs) runtime.notify(`You already got this reward today. Back in ${waitText(res.waitMs)}.`, 3);
    else runtime.notify("Couldn't give the reward right now.", 3);
  }
  runtime = createScriptRuntime({
    game, scene, physics, player, tools, camera, canvas, hudRoot: document.body, shop, myName: profile.username, sync: physicsSync,
    room, ownerUid: meta.ownerUid,
    // save()/load(): each player's own box for this game.
    saveBackup: `bh-saves-${id}-${profile.uid}`,
    saveStore: {
      async read() {
        const snap = await getDoc(doc(db, "saves", `${profile.uid}_${id}`));
        return snap.exists() ? { d: JSON.parse(snap.data().data), at: snap.data().at } : { d: {}, at: 0 };
      },
      write: (d) => setDoc(doc(db, "saves", `${profile.uid}_${id}`), { uid: profile.uid, game: id, data: JSON.stringify(d), at: Date.now() }),
    },
    rewards, rewardsOn: owner?.role === "mod", onReward: giveReward,
    onOutput: (o) => {
      if (o.kind === "error") console.warn(`[script ${o.script}:${o.line}] ${o.text}`);
      if (!canSeeOutput) return;
      outLines.push(o);
      if (outLines.length > 300) outLines.shift();
      $("playOutList").replaceChildren(...outLines.map((x) => el("div", { class: `out-line ${x.kind}` },
        x.script ? el("span", { class: "src" }, `[${x.script}${x.line ? `:${x.line}` : ""}]`) : null, x.text)));
      $("playOutList").scrollTop = $("playOutList").scrollHeight;
      if (o.kind === "error") $("outputBtn").classList.add("has-error");
    },
  });
  const soundIcon = () => { $("soundBtn").textContent = isMuted() ? "🔇" : "🔊"; };
  $("soundBtn").onclick = (e) => { setMuted(!isMuted()); soundIcon(); e.currentTarget.blur(); };
  soundIcon();
  $("againBtn").onclick = () => {
    $("winBox").classList.add("hidden");
    player.restart();
  };

  $("loading").remove();
  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    try {
      player.update(dt);
      tools.update(dt);
      runtime.update(dt);
      physicsSync.update(dt); // after the scripts, so what we send includes what they just did
      room.update(dt);
    } catch (err) {
      // Something broke inside the game: stop, and offer to rejoin (instead of freezing).
      console.error(err);
      renderer.setAnimationLoop(null);
      document.body.append(el("div", { class: "crash-box" },
        el("div", { class: "card" }, el("h2", {}, "Something went wrong"),
          el("p", { class: "muted" }, "The game hit an error and stopped. Rejoining usually fixes it."),
          el("div", { class: "row" }, el("button", { onclick: () => location.reload() }, "Rejoin"), el("a", { class: "btn secondary", href: "games.html" }, "Leave")))));
      return;
    }
    if (!player.won) $("timer").textContent = `${player.elapsed().toFixed(1)}s`;
    renderer.render(scene, camera);
  });
  window.__game = player; // handy for debugging in the console
  window.__camera = camera;
  window.__room = room;
  window.__tools = tools;
  window.__phys = physics;
  window.__scripts = runtime;
}

let flashTimer;
function flash(text) {
  const f = $("flash");
  f.textContent = text;
  f.classList.add("show");
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => f.classList.remove("show"), 700);
}

main();
