// Blocky 3D character built from boxes. Feet at y=0, faces +Z, 5.2 studs tall.
import * as THREE from "three";
import { cleanAvatar } from "./defaults.js";

export function buildAvatar(colors) {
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

  // Simple face
  const faceMat = new THREE.MeshBasicMaterial({ color: 0x1a1a1a });
  for (const x of [-0.25, 0.25]) {
    const eye = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.24, 0.02), faceMat);
    eye.position.set(x, 0.15, 0.61);
    eye.userData.part = "head";
    head.add(eye);
  }
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.08, 0.02), faceMat);
  mouth.position.set(0, -0.22, 0.61);
  mouth.userData.part = "head";
  head.add(mouth);

  return {
    group,
    meshes,
    setColor(part, hex) { meshes[part]?.material.color.set(hex); },
    // phase advances while walking; amount 0..1 blends the swing in/out.
    animate(phase, amount, airborne = false) {
      const s = Math.sin(phase) * 0.9 * amount;
      leftHip.rotation.x = s;
      rightHip.rotation.x = -s;
      const armLift = airborne ? -2.6 : 0;
      leftShoulder.rotation.x = airborne ? armLift : -s;
      rightShoulder.rotation.x = airborne ? armLift : s;
    },
  };
}

// A small self-contained 3D viewer for the avatar (profile + avatar editor).
export function makePreview(canvas, colors, { onPick } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445066, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.4);
  sun.position.set(4, 8, 6);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
  camera.position.set(0, 3.2, 12);
  camera.lookAt(0, 2.6, 0);

  const avatar = buildAvatar(colors);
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
