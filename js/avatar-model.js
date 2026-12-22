// Blocky 3D character built from boxes. Feet at y=0, faces +Z, 5.2 studs tall.
import * as THREE from "three";
import { cleanAvatar } from "./defaults.js";
import { buildHat, buildFace } from "./cosmetics.js";
import { buildToolModel } from "./tools.js";

// cosmetics: { hat: shopItem|null, face: shopItem|null }
export function buildAvatar(colors, cosmetics = {}) {
  const c = cleanAvatar(colors);
  const group = new THREE.Group();
  const meshes = {};

  const box = (part, w, h, d) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ color: c[part] }));
    m.castShadow = true;
    m.userData.part = part;
    meshes[part] = m;
    return m;
  };
  // Joints are groups placed at the hip/shoulder so limbs swing from the right spot.
  const joint = (x, y, mesh) => {
    const g = new THREE.Group();
    g.position.set(x, y, 0);
    mesh.position.y = -1;
    g.add(mesh);
    group.add(g);
    return g;
  };

  // The character's left is +X (it faces +Z, toward a default camera).
  const leftHip = joint(0.5, 2, box("leftLeg", 1, 2, 1));
  const rightHip = joint(-0.5, 2, box("rightLeg", 1, 2, 1));
  const leftShoulder = joint(1.5, 4, box("leftArm", 1, 2, 1));
  const rightShoulder = joint(-1.5, 4, box("rightArm", 1, 2, 1));

  const torso = box("torso", 2, 2, 1);
  torso.position.y = 3;
  group.add(torso);

  const head = box("head", 1.2, 1.2, 1.2);
  head.position.y = 4.6;
  group.add(head);

  // Face and hat sit on the head and are swapped by setCosmetics.
  let faceMesh = null, hatGroup = null;
  function setCosmetics(c = {}) {
    if (faceMesh) { head.remove(faceMesh); faceMesh.material.map.dispose(); faceMesh.material.dispose(); }
    if (hatGroup) head.remove(hatGroup);
    faceMesh = buildFace(c.face);
    head.add(faceMesh);
    hatGroup = c.hat ? buildHat(c.hat) : null;
    if (hatGroup) head.add(hatGroup);
  }
  setCosmetics(cosmetics);

  // Held tool: mounted at the right hand. Rotated so the tool's +Z points along the arm,
  // which points forward when the arm is held out.
  const handMount = new THREE.Group();
  handMount.position.set(0, -1, 0);
  handMount.rotation.x = Math.PI / 2;
  meshes.rightArm.add(handMount);
  let held = null, swingAt = -1e9, recoilAt = -1e9;
  function setHeld(type) {
    if (type === held) return;
    handMount.clear();
    held = type || null;
    if (held) handMount.add(buildToolModel(held));
  }

  return {
    group,
    meshes,
    handMount,
    get held() { return held; },
    setHeld,
    swing() { swingAt = performance.now(); },
    recoil() { recoilAt = performance.now(); },
    setColor(part, hex) { meshes[part]?.material.color.set(hex); },
    setCosmetics,
    // phase advances while walking; amount 0..1 blends the swing in/out.
    animate(phase, amount, airborne = false, sitting = false) {
      const s = Math.sin(phase) * 0.9 * amount;
      leftHip.rotation.x = s;
      rightHip.rotation.x = -s;
      const armLift = airborne ? -2.6 : 0;
      leftShoulder.rotation.x = airborne ? armLift : -s;
      rightShoulder.rotation.x = airborne ? armLift : s;
      if (sitting) { // legs straight out in front, arms resting forward
        leftHip.rotation.x = rightHip.rotation.x = -Math.PI / 2;
        leftShoulder.rotation.x = rightShoulder.rotation.x = -0.5;
      }
      if (!held && performance.now() - swingAt < 320) { // a punch
        const k = (performance.now() - swingAt) / 320;
        rightShoulder.rotation.x = -Math.PI / 2 * Math.sin(k * Math.PI) * 1.15;
      }
      if (held) {
        // Arm held out forward; a sword swing lifts it and chops down, guns kick up a little.
        const now = performance.now();
        const sw = Math.min(1, (now - swingAt) / 320);
        const rc = Math.max(0, 1 - (now - recoilAt) / 120);
        rightShoulder.rotation.x = -Math.PI / 2 - (sw < 1 ? Math.sin(sw * Math.PI) * 1.3 : 0) - rc * 0.3;
      }
    },
  };
}

// Break an avatar into flying pieces (the classic "oof"), then remove them.
// Hides the real avatar; whoever owns it shows it again on respawn.
export function shatter(avatar, scene, duration = 2200) {
  const pieces = [];
  const center = new THREE.Vector3();
  avatar.group.getWorldPosition(center);
  const floor = center.y;
  for (const m of Object.values(avatar.meshes)) {
    const copy = m.clone(true);
    m.getWorldPosition(copy.position);
    m.getWorldQuaternion(copy.quaternion);
    scene.add(copy);
    const out = copy.position.clone().sub(center).setY(0).normalize();
    pieces.push({
      obj: copy,
      vel: new THREE.Vector3(out.x * 8 + (Math.random() - 0.5) * 6, 8 + Math.random() * 8, out.z * 8 + (Math.random() - 0.5) * 6),
      spin: new THREE.Vector3(Math.random() * 8 - 4, Math.random() * 8 - 4, Math.random() * 8 - 4),
    });
  }
  avatar.group.visible = false;
  const start = performance.now();
  let last = start;
  (function step(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    for (const p of pieces) {
      p.vel.y -= 60 * dt;
      p.obj.position.addScaledVector(p.vel, dt);
      if (p.obj.position.y < floor + 0.5) { p.obj.position.y = floor + 0.5; p.vel.y *= -0.3; p.vel.x *= 0.7; p.vel.z *= 0.7; p.spin.multiplyScalar(0.7); }
      p.obj.rotation.x += p.spin.x * dt;
      p.obj.rotation.y += p.spin.y * dt;
      p.obj.rotation.z += p.spin.z * dt;
    }
    if (now - start < duration) requestAnimationFrame(step);
    else for (const p of pieces) scene.remove(p.obj);
  })(start);
}

// A small self-contained 3D viewer for the avatar (profile + avatar editor).
export function makePreview(canvas, colors, { onPick, cosmetics } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445066, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.4);
  sun.position.set(4, 8, 6);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
  camera.position.set(0, 3.4, 12.5);
  camera.lookAt(0, 2.9, 0);

  const avatar = buildAvatar(colors, cosmetics);
  scene.add(avatar.group);

  let rotY = 0.5, dragging = false, lastX = 0, downX = 0, downY = 0, idle = 0;
  canvas.style.touchAction = "none";
  canvas.addEventListener("pointerdown", (e) => {
    dragging = true; lastX = downX = e.clientX; downY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    rotY += (e.clientX - lastX) * 0.012;
    lastX = e.clientX;
  });
  canvas.addEventListener("pointerup", (e) => {
    dragging = false; idle = 0;
    if (!onPick || Math.hypot(e.clientX - downX, e.clientY - downY) > 4) return;
    const r = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObject(avatar.group, true)[0];
    if (hit?.object.userData.part) onPick(hit.object.userData.part);
  });

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  renderer.setAnimationLoop(() => {
    if (!dragging && ++idle > 120) rotY += 0.006; // slow spin after a couple seconds idle
    avatar.group.rotation.y = rotY;
    renderer.render(scene, camera);
  });

  return { avatar, renderer, scene, camera };
}
