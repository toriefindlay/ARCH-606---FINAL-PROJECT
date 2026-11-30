// Site-orientation cube. World axes, used everywhere in this project: x = east, y = up, z = -north.
// The cube only moves the existing camera. It does not touch the site, and it draws inside the frame loop.
import * as THREE from "three";
import { camera, controls, renderer, onFrame, setSlowOrbit } from "../view/scene.js?v=20";
import { state, layers } from "../core/state.js?v=16";
import { getMassInfo, getMassFrames, getBuildingFit } from "../mass/model3dm.js?v=23";

const DURATION = 400;
const MARGIN = 0.9; // the subject stays inside 90% of the canvas: about a 10% margin
const POLE = 1e-4; // a hair south of straight down, so orbit controls keep a valid up axis
const EL = THREE.MathUtils.degToRad(35);
const DIAG = Math.cos(EL) * Math.SQRT1_2;
const SIN = Math.sin(EL);
const NS = "http://www.w3.org/2000/svg";

// Where the camera sits, relative to the orbit target. North is -z.
const VIEWS = {
  top: new THREE.Vector3(0, 1, 0),
  n: new THREE.Vector3(0, 0, -1),
  e: new THREE.Vector3(1, 0, 0),
  s: new THREE.Vector3(0, 0, 1),
  w: new THREE.Vector3(-1, 0, 0),
  ne: new THREE.Vector3(DIAG, SIN, -DIAG),
  nw: new THREE.Vector3(-DIAG, SIN, -DIAG),
  se: new THREE.Vector3(DIAG, SIN, DIAG),
  sw: new THREE.Vector3(-DIAG, SIN, DIAG),
};

const FACES = [
  { id: "top", label: "TOP", view: "top", fill: "#F5FF00", ink: "#181818", hot: "#181818", normal: [0, 1, 0], quad: [[-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1]], tip: "Top view — looking down, north at the top." },
  { id: "n", label: "N", view: "n", fill: "#2455FF", ink: "#FFFFFF", hot: "#F5FF00", normal: [0, 0, -1], quad: [[-1, 1, -1], [1, 1, -1], [1, -1, -1], [-1, -1, -1]], tip: "North view — looking south." },
  { id: "e", label: "E", view: "e", fill: "#F23B3B", ink: "#181818", hot: "#181818", normal: [1, 0, 0], quad: [[1, 1, -1], [1, 1, 1], [1, -1, 1], [1, -1, -1]], tip: "East view — looking west." },
  { id: "s", label: "S", view: "s", fill: "#2455FF", ink: "#FFFFFF", hot: "#F5FF00", normal: [0, 0, 1], quad: [[1, 1, 1], [-1, 1, 1], [-1, -1, 1], [1, -1, 1]], tip: "South view — looking north." },
  { id: "w", label: "W", view: "w", fill: "#F23B3B", ink: "#181818", hot: "#181818", normal: [-1, 0, 0], quad: [[-1, 1, 1], [-1, 1, -1], [-1, -1, -1], [-1, -1, 1]], tip: "West view — looking east." },
  { id: "bottom", label: "", view: null, fill: "#B8B8B8", ink: "#181818", hot: "#181818", normal: [0, -1, 0], quad: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]], tip: "" },
];

const CORNERS = [
  { id: "ne", at: [1, 1, -1], faces: ["top", "n", "e"], tip: "Northeast view — looking southwest." },
  { id: "nw", at: [-1, 1, -1], faces: ["top", "n", "w"], tip: "Northwest view — looking southeast." },
  { id: "se", at: [1, 1, 1], faces: ["top", "s", "e"], tip: "Southeast view — looking northwest." },
  { id: "sw", at: [-1, 1, 1], faces: ["top", "s", "w"], tip: "Southwest view — looking northeast." },
];

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _p = new THREE.Vector3();
const _corners = FACES.map(() => [0, 1, 2, 3].map(() => new THREE.Vector3()));
const _screen = FACES.map(() => [0, 1, 2, 3].map(() => ({ x: 0, y: 0, z: 0 })));
let cubeHover = false;
let cubeKey = "";
const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();

let anim = null;
let rows = [];
let cornerBtns = [];

const root = document.getElementById("site-view");
const svg = document.getElementById("sv-svg");
const hits = root?.querySelector(".sv-hits");
const fitButton = document.getElementById("sv-fit");
const buildingButton = document.getElementById("sv-building");
const buildingNote = document.getElementById("sv-note");
const FACADE_REACH = 6; // metres a facade, frame or tunnel may stand outside the mass and still belong to it

if (root && svg && hits && fitButton && buildingButton) {
  rows = FACES.map((face) => {
    const poly = document.createElementNS(NS, "polygon");
    poly.setAttribute("fill", face.fill);
    poly.setAttribute("stroke", "#181818");
    poly.setAttribute("stroke-width", "1");
    poly.setAttribute("stroke-linejoin", "miter");
    poly.setAttribute("vector-effect", "non-scaling-stroke");
    const text = document.createElementNS(NS, "text");
    text.setAttribute("text-anchor", "middle");
    text.setAttribute("dominant-baseline", "central");
    text.setAttribute("fill", face.ink);
    text.textContent = face.label;
    svg.append(poly, text);
    let button = null;
    if (face.view) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "sv-hit";
      button.title = face.tip;
      button.setAttribute("aria-label", face.tip);
      button.addEventListener("click", () => look(face.view));
      hits.append(button);
    }
    return { face, poly, text, button };
  });

  cornerBtns = CORNERS.map((corner) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sv-corner";
    button.title = corner.tip;
    button.setAttribute("aria-label", corner.tip);
    button.addEventListener("click", () => look(corner.id));
    hits.append(button);
    return { corner, button };
  });

  fitButton.addEventListener("click", fitSite);
  buildingButton.addEventListener("click", fitBuilding);
  for (const type of ["pointerdown", "click", "wheel"]) root.addEventListener(type, (e) => e.stopPropagation());
  root.addEventListener("pointerenter", () => { cubeHover = true; cubeKey = ""; });
  root.addEventListener("pointerleave", () => { cubeHover = false; cubeKey = ""; });
  root.addEventListener("pointermove", () => { if (cubeHover) cubeKey = ""; });
  root.addEventListener("focusin", () => { cubeKey = ""; });
  root.addEventListener("focusout", () => { cubeKey = ""; });
  controls.addEventListener("start", () => { anim = null; });
  renderer.domElement.addEventListener("wheel", () => { anim = null; }, { passive: true });
  onFrame(() => { step(); draw(); syncBuilding(); });
  draw();
}

function reduced() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function haltOrbit() {
  setSlowOrbit(false);
  document.getElementById("orbit")?.dispatchEvent(new Event("change", { bubbles: true }));
}

// Straight down has no unique screen-up while the camera up axis is world up.
// Sit a hair to the south so north stays at the top of the screen and the controls stay valid.
function stableDir(dir) {
  const d = _v.copy(dir).normalize();
  if (d.y > 1 - 1e-6) d.set(0, Math.cos(POLE), Math.sin(POLE)).normalize();
  return d.clone();
}

function place(dir, dist, target) {
  const d = stableDir(dir);
  camera.up.set(0, 1, 0);
  controls.target.copy(target);
  camera.position.copy(target).addScaledVector(d, Math.max(dist, 0.5));
  camera.lookAt(target);
}

function slerpDir(a, b, t) {
  const dot = Math.min(1, Math.max(-1, a.dot(b)));
  if (dot > 0.9995) return b.clone();
  if (dot < -0.9995) {
    const axis = Math.abs(a.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const side = new THREE.Vector3().crossVectors(a, axis).normalize();
    return t < 0.5 ? slerpDir(a, side, t * 2) : slerpDir(side, b, t * 2 - 1);
  }
  const theta = Math.acos(dot);
  const s = Math.sin(theta);
  return a.clone().multiplyScalar(Math.sin((1 - t) * theta) / s).addScaledVector(b, Math.sin(t * theta) / s).normalize();
}

function look(name) {
  const view = VIEWS[name];
  if (!view) return;
  haltOrbit();
  const target = controls.target.clone();
  const offset = camera.position.clone().sub(target);
  const dist = Math.max(offset.length(), 1);
  begin(offset.normalize(), stableDir(view), dist, dist, target, target, null, null);
}

function begin(from, to, dist0, dist1, target0, target1, zoom0, zoom1) {
  const goal = { from: from.clone(), to: to.clone(), dist0, dist1, target0: target0.clone(), target1: target1.clone(), zoom0, zoom1, t0: performance.now() };
  const already = from.dot(to) > 0.9995 && Math.abs(dist0 - dist1) < 0.5 && target0.distanceTo(target1) < 0.5 && zoom0 == null;
  if (reduced() || already) {
    anim = null;
    place(to, dist1, target1);
    if (zoom1 != null && camera.isOrthographicCamera) {
      camera.zoom = zoom1;
      camera.updateProjectionMatrix();
    }
    return;
  }
  anim = goal;
}

function step() {
  if (!anim) return;
  if (document.getElementById("orbit")?.checked) { anim = null; return; }
  const snap = reduced();
  const u = snap ? 1 : Math.min(1, (performance.now() - anim.t0) / DURATION);
  const k = u * u * (3 - 2 * u);
  const dir = slerpDir(anim.from, anim.to, k);
  const dist = anim.dist0 + (anim.dist1 - anim.dist0) * k;
  place(dir, dist, anim.target0.clone().lerp(anim.target1, k));
  if (anim.zoom1 != null && camera.isOrthographicCamera) {
    camera.zoom = anim.zoom0 + (anim.zoom1 - anim.zoom0) * k;
    camera.updateProjectionMatrix();
  }
  if (u >= 1) anim = null;
}

function toCamera(x, y, z, out) {
  return out.set(x, y, z).applyQuaternion(_q);
}

function draw() {
  if (!svg || !rows.length) return;
  const w = svg.clientWidth;
  const h = svg.clientHeight;
  if (w < 8 || h < 8) return;
  _q.copy(camera.quaternion).invert();
  const key = `${w}|${h}|${_q.x.toFixed(4)}|${_q.y.toFixed(4)}|${_q.z.toFixed(4)}|${_q.w.toFixed(4)}`;
  if (key === cubeKey) return;
  cubeKey = key;
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);

  const cam = rows.map((row, i) => row.face.quad.map(([x, y, z], k) => toCamera(x, y, z, _corners[i][k])));
  let reach = 0;
  for (const quad of cam) for (const p of quad) reach = Math.max(reach, Math.abs(p.x), Math.abs(p.y));
  const scale = Math.min(90, w - 22, h - 22) / 2 / (reach || 1);
  const cx = w / 2;
  const cy = h / 2;
  const screen = cam.map((quad, i) => quad.map((p, k) => {
    const s = _screen[i][k];
    s.x = cx + p.x * scale;
    s.y = cy - p.y * scale;
    s.z = p.z;
    return s;
  }));

  const facing = {};
  const order = rows.map((row, i) => {
    toCamera(row.face.normal[0], row.face.normal[1], row.face.normal[2], _n);
    facing[row.face.id] = _n.z > 0.08;
    const depth = screen[i].reduce((sum, p) => sum + p.z, 0) / 4;
    return { i, depth };
  }).sort((a, b) => b.depth - a.depth);

  const focused = order.filter(({ i }) => rows[i].button?.matches(":focus-visible"));
  const paint = order.filter(({ i }) => !rows[i].button?.matches(":focus-visible")).concat(focused);

  for (const item of paint) {
    const row = rows[item.i];
    const quad = screen[item.i];
    const front = facing[row.face.id];
    const hot = !!(row.button && ((cubeHover && row.button.matches(":hover")) || row.button.matches(":focus-visible")));
    const show = front || hot;
    row.poly.style.display = show ? "" : "none";
    if (show) row.poly.setAttribute("points", quad.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" "));
    row.poly.setAttribute("stroke", hot ? row.face.hot : "#181818");
    row.poly.setAttribute("stroke-width", hot ? "3" : "1");
    placeLabel(row, quad, front);
    placeHit(row.button, quad, front);
  }

  for (const { corner, button } of cornerBtns) {
    const visible = corner.faces.some((id) => facing[id]);
    toCamera(corner.at[0], corner.at[1], corner.at[2], _p);
    button.style.left = `${cx + _p.x * scale}px`;
    button.style.top = `${cy - _p.y * scale}px`;
    const on = visible || button.matches(":focus-visible");
    button.style.opacity = on ? "1" : "0";
    button.style.pointerEvents = visible ? "auto" : "none";
  }
}

function placeLabel(row, quad, front) {
  const text = row.text;
  const box = bounds(quad);
  const wide = row.face.label.length > 1;
  if (!row.face.label || !front || polygonArea(quad) < 480 || box.w < (wide ? 36 : 14) || box.h < 14) {
    text.style.display = "none";
    return;
  }
  const c = centroid(quad);
  text.style.display = "";
  text.setAttribute("x", c.x.toFixed(2));
  text.setAttribute("y", c.y.toFixed(2));
  text.removeAttribute("transform");
}

function placeHit(button, quad, front) {
  if (!button) return;
  const focused = button.matches(":focus-visible");
  const box = bounds(quad);
  const inset = insetQuad(quad, 12);
  const live = front && polygonArea(inset) > 80;
  button.style.left = `${box.x}px`;
  button.style.top = `${box.y}px`;
  button.style.width = `${Math.max(box.w, 1)}px`;
  button.style.height = `${Math.max(box.h, 1)}px`;
  button.style.opacity = live || focused ? "1" : "0";
  button.style.pointerEvents = live ? "auto" : "none";
  const clip = inset.map((p) => `${(p.x - box.x).toFixed(2)}px ${(p.y - box.y).toFixed(2)}px`).join(", ");
  button.style.clipPath = `polygon(${clip})`;
}

function centroid(pts) {
  let x = 0, y = 0;
  for (const p of pts) { x += p.x; y += p.y; }
  return { x: x / pts.length, y: y / pts.length };
}

function bounds(pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function insetQuad(pts, amount) {
  const c = centroid(pts);
  return pts.map((p) => {
    const dx = c.x - p.x, dy = c.y - p.y;
    const len = Math.hypot(dx, dy);
    if (len <= amount) return { x: c.x, y: c.y };
    return { x: p.x + (dx / len) * amount, y: p.y + (dy / len) * amount };
  });
}

function polygonArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

function isUnder(object, root) {
  for (let n = object; n; n = n.parent) if (n === root) return true;
  return false;
}

function isHelper(object) {
  for (let n = object; n; n = n.parent) if (n.userData?.part) return true;
  return false;
}

// Particles, the cooling-floor overlay, and the on-top manipulation drawing.
// Circulation uses a higher render order than the mass and must stay in the fit.
function isOverlay(object) {
  const m = object.material;
  if (!m) return false;
  if (m.isShaderMaterial || m.depthTest === false) return true;
  return object.renderOrder === 6 && !!m.map;
}

// Distance outside a massing's own footprint, in the ground plane. 0 when the point is inside it.
function outsideFrame(point, frame) {
  const dx = point.x - frame.x, dz = point.z - frame.z;
  const c = Math.cos(frame.turn), s = Math.sin(frame.turn);
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  return Math.hypot(Math.max(Math.abs(lx) - frame.halfX, 0), Math.max(Math.abs(lz) - frame.halfZ, 0));
}

function nearestFrame(frames, point) {
  let best = -1, dist = Infinity;
  for (let i = 0; i < frames.length; i++) {
    const d = outsideFrame(point, frames[i]);
    if (d < dist) { dist = d; best = i; }
  }
  return dist <= FACADE_REACH ? best : -1;
}

// The selected massing, plus the facade, structure, tunnels and circulation that sit on it.
// Context, particles, sun paths, the cooling overlay and the manipulation handles are left out.
function buildingPoints(fit) {
  const placement = fit.placement;
  placement.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(placement);
  if (box.isEmpty()) return [];
  const frames = getMassFrames();
  const root = layers.model;
  const massRoot = getMassInfo()?.object;
  if (root && frames.length) {
    root.updateWorldMatrix(true, true);
    root.traverse((o) => {
      if (!o.visible || isUnder(o, placement)) return;
      if (massRoot && isUnder(o, massRoot)) return;
      if (isHelper(o) || isOverlay(o)) return;
      const attr = o.geometry?.attributes?.position;
      if (!attr || !(o.isMesh || o.isLine || o.isLineSegments)) return;
      for (let i = 0; i < attr.count; i++) {
        _p.fromBufferAttribute(attr, i).applyMatrix4(o.matrixWorld);
        if (!Number.isFinite(_p.x) || nearestFrame(frames, _p) !== fit.index) continue;
        box.expandByPoint(_p);
      }
    });
  }
  const { min, max } = box;
  const points = [];
  for (let i = 0; i < 8; i++) points.push(new THREE.Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z));
  return points;
}

function syncBuilding() {
  if (!buildingButton) return;
  const fit = getBuildingFit();
  const empty = fit.kind === "empty";
  buildingButton.disabled = empty;
  const label = empty ? "Import a building first." : "Fit building — frame the selected imported building, keeping this direction.";
  if (buildingButton.title !== label) {
    buildingButton.title = label;
    buildingButton.setAttribute("aria-label", label);
  }
  if (fit.kind !== "choose" && buildingNote?.textContent) buildingNote.textContent = "";
}

function fitBuilding() {
  const fit = getBuildingFit();
  if (fit.kind === "empty") return;
  if (fit.kind === "choose") {
    if (buildingNote) buildingNote.textContent = "Select a building first.";
    return;
  }
  if (buildingNote) buildingNote.textContent = "";
  const points = buildingPoints(fit);
  if (points.length < 2) return;
  haltOrbit();
  frameTo(points);
}

function fitSite() {
  haltOrbit();
  const points = fitPoints();
  if (points.length < 2) return;
  frameTo(points);
}

function frameTo(points) {
  _box.makeEmpty();
  for (const p of points) _box.expandByPoint(p);
  const center = _box.getCenter(_center).clone();
  const reach = Math.max(_box.getSize(_size).length() * 0.5, 1);
  const offset = camera.position.clone().sub(controls.target);
  const dir = offset.lengthSq() > 1e-8 ? offset.normalize() : new THREE.Vector3(1, 1, 1).normalize();
  const fromDist = Math.max(camera.position.distanceTo(controls.target), 1);
  const aimed = stableDir(dir);
  if (camera.isOrthographicCamera) {
    const zoom1 = orthoZoom(center, aimed, fromDist, points);
    begin(dir, aimed, fromDist, fromDist, controls.target, center, camera.zoom, zoom1);
    return;
  }
  const dist = fitDistance(center, aimed, points, reach);
  controls.minDistance = Math.min(controls.minDistance, Math.max(0.5, dist * 0.2));
  controls.maxDistance = Math.max(controls.maxDistance, dist * 4);
  const span = Math.max(fromDist, dist);
  camera.near = Math.max(0.5, Math.min(fromDist, dist) / 400);
  camera.far = span + reach * 12;
  camera.updateProjectionMatrix();
  begin(dir, aimed, fromDist, dist, controls.target, center, null, null);
}

function orthoZoom(center, dir, dist, points) {
  const saved = { pos: camera.position.clone(), quat: camera.quaternion.clone(), up: camera.up.clone(), zoom: camera.zoom };
  try {
    camera.position.copy(center).addScaledVector(dir, dist);
    camera.up.set(0, 1, 0);
    camera.lookAt(center);
    camera.updateMatrixWorld();
    let extent = 0;
    for (const p of points) {
      _p.copy(p).project(camera);
      extent = Math.max(extent, Math.abs(_p.x), Math.abs(_p.y));
    }
    return extent > 1e-4 ? Math.max(0.01, saved.zoom * (MARGIN / extent)) : saved.zoom;
  } finally {
    camera.up.copy(saved.up);
    camera.position.copy(saved.pos);
    camera.quaternion.copy(saved.quat);
    camera.zoom = saved.zoom;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
}

// The context circle, the full height of buildings inside it, and the imported massings.
// Roads, paths, the sun, particles, the compass and the manipulation handles are left out.
function fitPoints() {
  const points = [];
  const radius = state.site?.radius;
  if (radius > 0) {
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      points.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
    }
    for (const building of state.features?.buildings || []) {
      const outer = building.outer;
      if (!outer?.length) continue;
      let cx = 0, cy = 0;
      for (const p of outer) { cx += p.x; cy += p.y; }
      cx /= outer.length;
      cy /= outer.length;
      let inside = cx * cx + cy * cy <= radius * radius;
      if (!inside) {
        for (const p of outer) if (p.x * p.x + p.y * p.y <= radius * radius) { inside = true; break; }
      }
      if (!inside) continue;
      const height = Math.max(building.height || 0, 0);
      for (const p of outer) {
        points.push(new THREE.Vector3(p.x, 0, -p.y));
        points.push(new THREE.Vector3(p.x, height, -p.y));
      }
    }
  }
  const mass = getMassInfo();
  if (mass && !mass.bounds.isEmpty()) {
    const { min, max } = mass.bounds;
    for (let i = 0; i < 8; i++) points.push(new THREE.Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z));
  }
  return points;
}

function fitDistance(center, dir, points, reach) {
  const saved = {
    pos: camera.position.clone(),
    quat: camera.quaternion.clone(),
    up: camera.up.clone(),
    near: camera.near,
    far: camera.far,
    aspect: camera.aspect,
    zoom: camera.zoom,
  };
  const canvas = renderer.domElement;
  const w = canvas.clientWidth || 1;
  const h = Math.max(canvas.clientHeight || 1, 1);
  try {
    if (camera.isPerspectiveCamera) camera.aspect = w / h;
    const fits = (dist) => {
      camera.near = Math.max(0.01, dist / 1000);
      camera.far = dist + reach * 16;
      camera.updateProjectionMatrix();
      camera.position.copy(center).addScaledVector(dir, dist);
      camera.up.set(0, 1, 0);
      camera.lookAt(center);
      camera.updateMatrixWorld();
      let extent = 0;
      for (const p of points) {
        _p.copy(p).project(camera);
        if (!Number.isFinite(_p.x) || _p.z < -1 || _p.z > 1) return Infinity;
        extent = Math.max(extent, Math.abs(_p.x), Math.abs(_p.y));
      }
      return extent;
    };
    let lo = Math.max(reach * 0.02, 0.5);
    let hi = Math.max(reach * 3, lo + 1);
    let guard = 0;
    while (fits(hi) > MARGIN && hi < reach * 400 && guard++ < 16) hi *= 1.7;
    for (let i = 0; i < 22; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid) <= MARGIN) hi = mid;
      else lo = mid;
    }
    return hi;
  } finally {
    camera.up.copy(saved.up);
    camera.position.copy(saved.pos);
    camera.quaternion.copy(saved.quat);
    camera.near = saved.near;
    camera.far = saved.far;
    camera.aspect = saved.aspect;
    camera.zoom = saved.zoom;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
}
