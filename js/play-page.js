// The game player page: loads a game, runs the local player, joins multiplayer + chat.
import { initPage, db, $, el, doc, getDoc, updateDoc, increment, submitReport, getProfile } from "./common.js";
import { loadShop, cosmeticsFor } from "./cosmetics.js";
import { parseGame, makePartMesh, setupScene, setOutlines } from "./world.js";
import { createPlayer } from "./player-controller.js";
import { joinRoom } from "./multiplayer.js";
import { CHAT_MAX } from "./realtime.js";
import { createToolSystem } from "./tool-system.js";
import { createPhysics, loadPhysics } from "./physics.js";
import { createPhysicsSync } from "./net-physics.js";
import { TOOLS } from "./tools.js";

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
  const game = parseGame(meta.data);
  const canvas = $("view");
  canvas.style.touchAction = "none";
  const { renderer, scene, camera, sun } = setupScene(canvas, game.sky, { shadowSize: 70 });
  const meshes = game.parts.map((p) => makePartMesh(p));
  scene.add(...meshes);
  if (game.outlines === false) setOutlines(meshes, false); // the game's "Block outlines" setting

  let player = null, room = null, tools = null;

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
  $("againBtn").onclick = () => {
    $("winBox").classList.add("hidden");
    player.restart();
  };

  $("loading").remove();
  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    player.update(dt);
    physicsSync.update(dt);
    tools.update(dt);
    room.update(dt);
    if (!player.won) $("timer").textContent = `${player.elapsed().toFixed(1)}s`;
    renderer.render(scene, camera);
  });
  window.__game = player; // handy for debugging in the console
  window.__room = room;
  window.__tools = tools;
  window.__phys = physics;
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
