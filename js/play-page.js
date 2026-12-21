// The game player page: loads a game and hands it to the player controller.
import { initPage, db, $, doc, getDoc, updateDoc, increment, submitReport } from "./common.js";
import { parseGame, makePartMesh, setupScene } from "./world.js";
import { createPlayer } from "./player-controller.js";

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

  const game = parseGame(meta.data);
  const canvas = $("view");
  canvas.style.touchAction = "none";
  const { renderer, scene, camera, sun } = setupScene(canvas, game.sky, { shadowSize: 70 });
  const meshes = game.parts.map(makePartMesh);
  scene.add(...meshes);

  const player = createPlayer({
    scene, camera, canvas, sun, game, meshes,
    avatarColors: profile.avatar,
    onDie: () => flash("Oof!"),
    onCheckpoint: () => flash("Checkpoint!"),
    onWin: (t) => {
      $("winTime").textContent = `Time: ${t.toFixed(2)}s`;
      $("winBox").classList.remove("hidden");
    },
  });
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
    if (!player.won) $("timer").textContent = `${player.elapsed().toFixed(1)}s`;
    renderer.render(scene, camera);
  });
  window.__game = player; // handy for debugging in the console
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
