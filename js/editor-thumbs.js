// Little 3D pictures of parts, shapes, materials and tools for the editor's tiles and dropdowns.
// One shared off-screen renderer; pictures are cached.
import * as THREE from "three";
import { makePartMesh, cleanPart } from "./world.js";
import { buildToolModel } from "./tools.js";

let renderer = null;
const cache = new Map();

export function partThumb(spec, size = 96) {
  const key = JSON.stringify([spec, size]);
  if (cache.has(key)) return cache.get(key);
  if (!renderer) {
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    } catch { return ""; }
  }
  renderer.setSize(size, size);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x4a5266, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.4);
  sun.position.set(3, 6, 4);
  scene.add(sun);

  let obj;
  if (spec.kind === "tool") {
    obj = buildToolModel(spec.tool);
    obj.rotation.y = -Math.PI / 4;
  } else {
    obj = makePartMesh(cleanPart({ ...spec, id: "thumb", pos: [0, 0, 0] }), { hints: true });
  }
  scene.add(obj);
  const box = new THREE.Box3().setFromObject(obj);
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(0.5, box.getSize(new THREE.Vector3()).length() / 2);
  const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 1000);
  camera.position.copy(center).add(new THREE.Vector3(1, 0.85, 1.25).normalize().multiplyScalar(radius * 3.4));
  camera.lookAt(center);
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL("image/png");
  obj.traverse((o) => { if (o.material && o.material !== obj.material && !o.userData.hint) o.material.dispose?.(); });
  if (obj.material) obj.material.dispose();
  cache.set(key, url);
  return url;
}
