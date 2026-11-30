import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { $ } from "../core/dom.js?v=16";
import { on } from "../core/events.js?v=16";
import { registerPersist } from "../core/persist.js?v=16";

export const renderer = new THREE.WebGLRenderer({ canvas: $("scene"), antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setClearColor(0x000000, 0);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

export const scene = new THREE.Scene();
export const SKY = new THREE.Color(0xffffff);
scene.background = null;

export const camera = new THREE.PerspectiveCamera(45, 1, 1, 6000);
camera.position.set(400, 350, 400);

export const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI - 0.02; // past the horizon: the camera can go under the ground
controls.autoRotateSpeed = 0.5; // one revolution in 120 s, from the elapsed seconds passed to update()

export const hemiLight = new THREE.HemisphereLight(0xffffff, 0xc8c8c8, 1.05);
export const sunLight = new THREE.DirectionalLight(0xffffff, 1.65);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
scene.add(hemiLight, sunLight, sunLight.target);

const stage = $("stage");
function resize() {
  const w = Math.floor(stage?.clientWidth || innerWidth);
  const h = Math.floor(stage?.clientHeight || innerHeight);
  if (w < 2 || h < 2) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);
if (stage) new ResizeObserver(resize).observe(stage);
resize();

// Modules register per-frame work here: fn(dtSeconds, timeMs).
const frameHandlers = [];
export const onFrame = (fn) => frameHandlers.push(fn);

// While the render view (render/) is open it covers the working view, which then rests.
let paused = false;
export const setPaused = (on) => (paused = on);

// Slow orbit is the existing auto-rotate. A click in the model switches it off. A scroll still
// only holds it, then continues after a quiet moment if the checkbox is still on.
let orbitWanted = false;
let orbitHold = false;
let resumeAt = 0;
let controlsWereOff = false;
const ORBIT_RESUME_MS = 3000;

export function setSlowOrbit(on) {
  orbitWanted = !!on;
  const box = $("orbit");
  if (box && box.checked !== orbitWanted) box.checked = orbitWanted;
  if (orbitWanted && !orbitHold) resumeAt = performance.now();
  controls.autoRotate = orbitWanted && controls.enabled && !orbitHold && performance.now() >= resumeAt;
}

renderer.domElement.addEventListener("pointerdown", () => setSlowOrbit(false), true);
controls.addEventListener("start", () => {
  orbitHold = true;
  controls.autoRotate = false;
});
controls.addEventListener("end", () => {
  orbitHold = false;
  resumeAt = performance.now() + ORBIT_RESUME_MS;
  controls.autoRotate = false;
});
on("site:cleared", () => setSlowOrbit(false));

let lastT = 0;
renderer.setAnimationLoop((t) => {
  if (paused) return;
  const dt = Math.min((t - lastT) / 1000, 0.1);
  lastT = t;
  if (!controls.enabled) {
    controlsWereOff = true;
    controls.autoRotate = false;
  } else if (controlsWereOff) {
    controlsWereOff = false;
    orbitHold = false;
    resumeAt = t + ORBIT_RESUME_MS;
    controls.autoRotate = false;
  } else if (orbitWanted && !orbitHold && t >= resumeAt) {
    controls.autoRotate = true;
  } else if (!orbitWanted) {
    controls.autoRotate = false;
  }
  controls.update(dt);
  for (const fn of frameHandlers) fn(dt, t);
  renderer.render(scene, camera);
});

const _fitBox = new THREE.Box3();
const _fitBuildings = new THREE.Box3();
const _fitCenter = new THREE.Vector3();
const _fitCorner = new THREE.Vector3();
const _fitDir = new THREE.Vector3();
const ELEVATION = THREE.MathUtils.degToRad(40);
const FRAME_LIMIT = 0.9; // the subject stays inside about 90% of the canvas: a 10% margin

// Furthest the box corners sit from the view centre, in normalised device coordinates.
function boxExtent() {
  let extent = 0;
  const { min, max } = _fitBox;
  for (let i = 0; i < 8; i++) {
    _fitCorner.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z);
    _fitCorner.project(camera);
    extent = Math.max(extent, Math.abs(_fitCorner.x), Math.abs(_fitCorner.y));
  }
  return extent;
}

// Look from `azimuth` at a fixed 40° above the horizon, `dist` from the target.
function aimAt(center, dist, azimuth) {
  _fitDir.set(Math.cos(ELEVATION) * Math.sin(azimuth), Math.sin(ELEVATION), Math.cos(ELEVATION) * Math.cos(azimuth));
  camera.position.copy(center).addScaledVector(_fitDir, dist);
  camera.lookAt(center);
  camera.updateMatrixWorld();
}

// Once, when a site has just been built: the context circle and the full height of its buildings.
// Sun paths, the compass, manipulation handles and the pin are not part of that, and neither are
// road or path segments past the requested radius. The distance fits the widest turn of the orbit,
// measured against the stage (the header and sidebar are outside it).
export function frameCamera(radius, buildings) {
  resize();
  _fitBox.set(new THREE.Vector3(-radius, 0, -radius), new THREE.Vector3(radius, 0, radius));
  if (buildings) {
    _fitBuildings.setFromObject(buildings);
    if (!_fitBuildings.isEmpty()) _fitBox.union(_fitBuildings);
  }
  const center = _fitBox.getCenter(_fitCenter);
  const reach = Math.max(_fitBox.getSize(_fitCorner).length() * 0.5, 1);
  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(camera.aspect, 0.2));
  let hi = (reach / Math.sin((Math.min(vFov, hFov) / 2) * FRAME_LIMIT)) * 1.25;
  let lo = Math.max(reach * 0.02, 1);

  camera.near = 0.5;
  camera.far = hi + reach * 12;
  camera.updateProjectionMatrix();
  controls.target.copy(center);

  const fits = (dist) => {
    for (let i = 0; i < 8; i++) {
      aimAt(center, dist, (i / 8) * Math.PI * 2);
      if (boxExtent() > FRAME_LIMIT) return false;
    }
    return true;
  };
  while (!fits(hi) && hi < reach * 80) hi *= 1.5;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) hi = mid;
    else lo = mid;
  }

  const dist = hi;
  aimAt(center, dist, Math.PI / 4);
  camera.near = Math.max(0.5, dist / 400);
  camera.far = dist + reach * 10;
  camera.updateProjectionMatrix();
  controls.minDistance = Math.max(20, reach * 0.08);
  controls.maxDistance = Math.max(dist * 4, dist + 1);
  controls.update(0);

  // The context fog is sized for a camera sitting inside the site. This view sits further
  // back, so the fog has to start beyond the model or the whole thing dissolves into the sky.
  if (scene.fog) {
    scene.fog.color.copy(SKY);
    scene.fog.near = dist + reach * 0.85;
    scene.fog.far = dist + reach * 2.6;
  }
}

registerPersist("camera", {
  capture: () => ({ pos: camera.position.toArray(), target: controls.target.toArray(), orbit: orbitWanted }),
  restore: (s) => {
    const spin = controls.autoRotate;
    controls.autoRotate = false;
    camera.position.fromArray(s.pos);
    controls.target.fromArray(s.target);
    controls.update(0);
    if (typeof s.orbit === "boolean") setSlowOrbit(s.orbit);
    else controls.autoRotate = spin;
  },
});
