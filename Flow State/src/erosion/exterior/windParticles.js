// VIEW (exterior erosion): a sparse set of arrows for the wind, drifting through and round the finished wind tunnels,
// or, while there are none, round and between the massings as placed (then the extra streams run through the gaps between them).
//
// The particles follow the airflow of the tunnels (voxelFlow.js: a velocity in every open voxel, relative to the wind far
// away), so they enter the openings, speed up inside the tunnels and part round the outside of the mass. The voxel grid is
// coarser than the tubes, and a bore that does not reach the outside air is opened on a copy of that grid for the particles
// only: the tunnels' own voxels, and the cooling solved from them, are left as they are. The flow is solved
// for the wind of the chosen time of year (its direction; its mean speed scales the particles). Changing the time of year
// solves the flow for the new wind in the background and then fades the old field into the new one, so the particles bend
// round smoothly instead of jumping. Every particle is still stepped. Only a stable subset is drawn, as a small arrow
// along its own velocity, with a fading tail of the path it has already travelled.
//
// Smoothness comes from: a gentle blur of the voxel velocities, trilinear sampling, midpoint (RK2) steps, and a fade in/out at
// birth and death. Everything is in world metres, in the same frame as the tunnels (it is added under layers.model).
import * as THREE from "three";
import { solveFlow, tick, AIR, MASS } from "./voxelFlow.js?v=16";
import { downwind } from "../../site/wind.js?v=23";
import { camera, renderer } from "../../view/scene.js?v=20";

const STREAM_COUNT = 36000; // particles in the streams: through the tunnels (or gaps) and the open wind aimed at the massings
const SURROUND_COUNT = 18000; // more particles, spread evenly over the open wind on all sides of the massings
const COUNT = STREAM_COUNT + SURROUND_COUNT;
// how far past the outermost massing the surrounding particles reach on each side: this part of the massings' overall width, within these (metres)
const SURROUND_PART = 0.35, SURROUND_MIN = 18, SURROUND_MAX = 32;
const MOUTH_SHARE = 0.55; // of the stream particles: released upstream of a windward opening, so the through-flow can be read
const TUBE_SHARE = 0.25; // of the stream particles: started in the passage air and traced back upwind (the rest are open wind aimed at the mass)
const GAP_SHARE = 0.5; // the same for the air in the gaps, while there are no tunnels
const GAP_REACH = 30; // metres: air with mass this near on two opposite sides is in a gap
const PRIME_STEPS = 6; // steps used to place a particle mid-flow on the first frame (the motion this produces stays as it was)
const PRIME_DT = 0.07;
const FADE_IN = 0.8, FADE_OUT = 1.2; // seconds
const BLEND_SECONDS = 1.6; // how long the old season's flow takes to turn into the new one
// Drawn arrows: the same indices every frame, so a faster playback does not thin them out. Three times the old cap of 400.
const SHOW_CAP = 1200;
const SHOW_COUNT = Math.min(SHOW_CAP, Math.round(COUNT * 0.1));
const SHOW_STRIDE = Math.floor(COUNT / SHOW_COUNT);
const STILL = 0.03; // below this share of the open wind the air is treated as still (no arrow, no invented direction)
// Half a second of where each drawn arrow has been. Sampled by elapsed time, not by frame count.
const TAIL_SECONDS = 0.5;
const TAIL_SAMPLES = 16;
const TAIL_DT = TAIL_SECONDS / (TAIL_SAMPLES - 1);
const SEG = TAIL_SAMPLES; // one segment per stored sample, plus the live head
const TAIL_PX = 40; // longest tail on screen, in CSS pixels
const TAIL_WIDTH = 1.5; // CSS pixels
const HEAD_ALPHA = 0.75;
const BLACK = "vec3(0.09411765, 0.09411765, 0.09411765)"; // #181818, written as the screen colour (this shader does no conversion)
const RED = "vec3(0.94901961, 0.23137255, 0.23137255)"; // #F23B3B

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (t) => t * t * (3 - 2 * t);

// One flat arrowhead in screen pixels: tip forward, about 5.5px long and 4.3px wide. +y in this frame is the velocity.
// DOT is the same kind of mark, small and used only when the reference wind is zero, so it does not read as a direction.
const ARROW = [0, 4.0, -2.15, -1.6, 2.15, -1.6];
const DOT = [0, 1.15, -1.0, -0.65, 1.0, -0.65];
const ARROW_VERT = `
attribute vec2 aOffset; attribute vec3 aHeading; attribute float aAlpha; attribute float aRel;
uniform vec2 uResolution; varying float vA; varying float vRel;
void main() {
  vA = aAlpha; vRel = aRel;
  if (aAlpha <= 0.001) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vec4 ahead = projectionMatrix * modelViewMatrix * vec4(position + aHeading, 1.0);
  vec2 dir = ahead.xy / ahead.w - clip.xy / clip.w;
  float len = length(dir);
  if (len < 1e-5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  dir /= len;
  vec2 side = vec2(-dir.y, dir.x);
  vec2 px = dir * aOffset.y + side * aOffset.x;
  gl_Position = vec4(clip.xy + (px * 2.0 / uResolution) * clip.w, clip.z, clip.w);
}`;
// A tail segment is a screen-space quad. aEnd is 0 at the newer point and 1 at the older one; aSide is -1 or 1.
// Do not declare position, projectionMatrix or modelViewMatrix here: ShaderMaterial already does, and a second
// position declaration stops the tail program compiling, which is why the tails were never drawn.
const QUAD = [[0, -1], [0, 1], [1, 1], [0, -1], [1, 1], [1, -1]];
const LINE_VERT = `
attribute vec3 aFrom; attribute vec3 aTo; attribute float aEnd; attribute float aSide;
attribute float aA0; attribute float aA1; attribute float aR0; attribute float aR1;
uniform vec2 uResolution; uniform float uWidth;
varying float vA; varying float vRel;
void main() {
  vA = mix(aA0, aA1, aEnd);
  vRel = mix(aR0, aR1, aEnd);
  if (length(position) > 1e10) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; } // keep the position attribute live
  vec4 c0 = projectionMatrix * modelViewMatrix * vec4(aFrom, 1.0);
  vec4 c1 = projectionMatrix * modelViewMatrix * vec4(aTo, 1.0);
  if (c0.w <= 0.0 || c1.w <= 0.0 || max(aA0, aA1) <= 0.001) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 dir = c1.xy / c1.w - c0.xy / c0.w;
  float len = length(dir);
  if (len < 1e-6) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 nrm = vec2(-dir.y, dir.x) / len;
  vec4 clip = aEnd < 0.5 ? c0 : c1;
  vec2 px = nrm * aSide * (uWidth * 0.5);
  gl_Position = vec4(clip.xy + (px * 2.0 / uResolution) * clip.w, clip.z, clip.w);
}`;
const FRAG = `
varying float vA; varying float vRel;
void main() {
  float t = clamp(vRel - 1.0, 0.0, 1.0);
  gl_FragColor = vec4(mix(${BLACK}, ${RED}, t), vA);
}`;
const drawn = (vert, uniforms) => new THREE.ShaderMaterial({
  vertexShader: vert, fragmentShader: FRAG, transparent: true, depthTest: true, depthWrite: false, side: THREE.DoubleSide,
  uniforms,
});

// The solved flow with its velocities blurred over the neighbouring open voxels (a 3x3x3 mean), which removes the stair-steps of the grid.
async function buildField(vox, flow, alive) {
  const { nx, nz, ny } = vox, nxz = nx * nz, n = nxz * ny, { open } = flow;
  const vx = new Float32Array(n), vy = new Float32Array(n), vz = new Float32Array(n);
  for (let l = 0; l < ny; l++) {
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const k = (l * nz + j) * nx + i;
        if (!open[k]) continue;
        let sx = 0, sy = 0, sz = 0, m = 0;
        for (let dl = -1; dl <= 1; dl++) {
          const ll = l + dl;
          if (ll < 0 || ll >= ny) continue;
          for (let dj = -1; dj <= 1; dj++) {
            const jj = j + dj;
            if (jj < 0 || jj >= nz) continue;
            for (let di = -1; di <= 1; di++) {
              const ii = i + di;
              if (ii < 0 || ii >= nx) continue;
              const q = (ll * nz + jj) * nx + ii;
              if (!open[q]) continue;
              const w = dl === 0 && dj === 0 && di === 0 ? 2 : 1;
              sx += w * flow.vx[q]; sy += w * flow.vy[q]; sz += w * flow.vz[q]; m += w;
            }
          }
        }
        vx[k] = sx / m; vy[k] = sy / m; vz[k] = sz / m;
      }
    }
    if (l % 6 === 5) { await tick(); if (!alive()) return null; }
  }
  return { vx, vy, vz, open, dir: flow.dir, maxSpeed: flow.maxSpeed };
}

// The tunnel air: open voxels inside the mass (below its top, in its footprint) that have solid on at least three sides, with the
// air speed in each, so that particles can be started in proportion to the air the tunnels carry.
function addTunnelCells(t, field) {
  const { vox, massBox: mb } = t, { nx, nz, ny, c, x0, z0, yc } = vox, nxz = nx * nz, open = field.open;
  const cells = [], speeds = [];
  let fastest = 0;
  for (let l = 1; l < ny && yc[l] < mb.top; l++) {
    for (let j = 1; j < nz - 1; j++) {
      const z = z0 + (j + 0.5) * c;
      if (z < mb.z0 || z > mb.z1) continue;
      for (let i = 1; i < nx - 1; i++) {
        const x = x0 + (i + 0.5) * c, k = (l * nz + j) * nx + i;
        if (x < mb.x0 || x > mb.x1 || !open[k]) continue;
        const solid = (open[k - 1] ? 0 : 1) + (open[k + 1] ? 0 : 1) + (open[k - nx] ? 0 : 1) + (open[k + nx] ? 0 : 1) + (open[k - nxz] ? 0 : 1) + (l < ny - 1 && !open[k + nxz] ? 1 : 0);
        if (solid < 3) continue;
        const s = Math.hypot(field.vx[k], field.vy[k], field.vz[k]);
        if (s < 0.03) continue; // dead air: no stream there
        cells.push(k); speeds.push(s);
        if (s > fastest) fastest = s;
      }
    }
  }
  field.cells = Int32Array.from(cells);
  field.cellSpeed = Float32Array.from(speeds);
  field.fastest = fastest || 1;
}

// The gap air (no tunnels yet): open voxels below the top of the massings with mass within GAP_REACH on two opposite sides
// (east and west, or north and south), so between two massings, or in a courtyard. Kept in the same list as the tunnel cells,
// to start particles in the same way.
function addGapCells(t, field) {
  const { vox, massBox: mb } = t, { nx, nz, ny, c, x0, z0, yc, cells: kinds } = vox, nxz = nx * nz, open = field.open;
  const far = Math.ceil(GAP_REACH / c);
  const cells = [];
  for (let l = 0; l < ny && yc[l] < mb.top; l++) {
    for (let j = 1; j < nz - 1; j++) {
      const z = z0 + (j + 0.5) * c;
      if (z < mb.z0 || z > mb.z1) continue;
      for (let i = 1; i < nx - 1; i++) {
        const x = x0 + (i + 0.5) * c, k = (l * nz + j) * nx + i;
        if (x < mb.x0 || x > mb.x1 || !open[k]) continue;
        // is there mass within reach, going `step` voxels at a time, with `room` voxels to the edge of the box?
        const walled = (step, room) => {
          for (let n = 1; n <= Math.min(far, room); n++) if (kinds[k + n * step] === MASS) return true;
          return false;
        };
        const between = (walled(-1, i) && walled(1, nx - 1 - i)) || (walled(-nx, j) && walled(nx, nz - 1 - j));
        if (between && Math.hypot(field.vx[k], field.vy[k], field.vz[k]) >= 0.03) cells.push(k);
      }
    }
  }
  field.cells = Int32Array.from(cells);
}

// The velocity of field f at a world point (trilinear between the open voxel centres around it), written to out = [vx, vy, vz].
// False if the point is not in open air.
function sample(vox, f, x, y, z, out) {
  const { nx, nz, ny, c, x0, z0, yc } = vox;
  const k0 = vox.at(x, y, z);
  if (k0 < 0 || !f.open[k0]) return false;
  const fx = (x - x0) / c - 0.5, fz = (z - z0) / c - 0.5;
  const i0 = Math.floor(fx), j0 = Math.floor(fz), tx = fx - i0, tz = fz - j0;
  const l = vox.layerAt(y);
  let l0 = y >= yc[l] ? l : l - 1, l1 = l0 + 1, ty = 0;
  if (l0 < 0) l0 = l1 = 0;
  else if (l1 >= ny) l0 = l1 = ny - 1;
  else ty = (y - yc[l0]) / (yc[l1] - yc[l0]);
  let ax = 0, ay = 0, az = 0, m = 0;
  for (let dl = 0; dl < 2; dl++) {
    const wl = dl ? ty : 1 - ty, ll = dl ? l1 : l0;
    if (wl <= 0) continue;
    for (let dj = 0; dj < 2; dj++) {
      const jj = j0 + dj;
      if (jj < 0 || jj >= nz) continue;
      const wj = wl * (dj ? tz : 1 - tz);
      for (let di = 0; di < 2; di++) {
        const ii = i0 + di;
        if (ii < 0 || ii >= nx) continue;
        const q = (ll * nz + jj) * nx + ii;
        if (!f.open[q]) continue;
        const w = wj * (di ? tx : 1 - tx);
        ax += w * f.vx[q]; ay += w * f.vy[q]; az += w * f.vz[q]; m += w;
      }
    }
  }
  if (m < 1e-6) return false;
  out[0] = ax / m; out[1] = ay / m; out[2] = az / m;
  return true;
}

// The drawn tunnels are the network's tubes. The voxel grid the cooling solve uses is coarser than those tubes, so a bore
// often never reaches the outside air: the flood stops at a solid cell and the potential flow goes round the mass. This
// marks, on a copy of the cells, every voxel the tube actually passes through (and every cell whose centre lies inside the
// tube). The roof layer and the ground layer stay solid, and so does every neighbouring building. Nothing here writes
// the tunnels' own voxels, so the cooling solve is unchanged.
function markPassages(vox, cells, edges) {
  const { nx, nz, ny, c, x0, z0, yc } = vox, nxz = nx * nz, placed = vox.cells;
  let added = 0;
  const openCell = (k) => {
    if (k < 0 || cells[k] !== MASS) return;
    const l = (k / nxz) | 0;
    if (l <= 0 || l + 1 >= ny || placed[k + nxz] !== MASS) return; // ground and roof stay closed
    cells[k] = AIR;
    added++;
  };
  for (const e of edges) {
    const r = e.r;
    if (!(r > 0.05) || !e.a || !e.b) continue;
    const ax = e.a.x, ay = e.a.y, az = e.a.z, bx = e.b.x, by = e.b.y, bz = e.b.z;
    const sx = bx - ax, sy = by - ay, sz = bz - az, len = Math.hypot(sx, sy, sz);
    if (len < 1e-3) continue;
    const n = Math.max(1, Math.ceil(len / (c * 0.45)));
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      openCell(vox.at(ax + sx * u, ay + sy * u, az + sz * u));
    }
    const i0 = Math.floor((Math.min(ax, bx) - r - x0) / c), i1 = Math.floor((Math.max(ax, bx) + r - x0) / c);
    const j0 = Math.floor((Math.min(az, bz) - r - z0) / c), j1 = Math.floor((Math.max(az, bz) + r - z0) / c);
    const l0 = vox.layerAt(Math.max(0, Math.min(ay, by) - r)), l1 = vox.layerAt(Math.max(ay, by) + r);
    if (l0 < 0) continue;
    const len2 = len * len, lhi = l1 < 0 ? ny - 1 : l1;
    for (let l = Math.max(1, l0); l <= lhi; l++) {
      const y = yc[l];
      for (let j = Math.max(0, j0); j <= Math.min(nz - 1, j1); j++) {
        const z = z0 + (j + 0.5) * c;
        for (let i = Math.max(0, i0); i <= Math.min(nx - 1, i1); i++) {
          const x = x0 + (i + 0.5) * c;
          const u = Math.max(0, Math.min(1, ((x - ax) * sx + (y - ay) * sy + (z - az) * sz) / len2));
          if (Math.hypot(x - (ax + sx * u), y - (ay + sy * u), z - (az + sz * u)) <= r) openCell((l * nz + j) * nx + i);
        }
      }
    }
  }
  return added;
}

// A copy of the voxel grid whose passages are open, or null when the tunnels' own cells already contain every tube.
// solveFlow only reads `cells`, so the copy never changes the grid the cooling numbers come from.
function passageVox(t) {
  if (t.uncarved || !t.network) return null;
  const edges = t.network().edges;
  if (!edges?.length) return null;
  const cells = new Uint8Array(t.vox.cells);
  return markPassages(t.vox, cells, edges) ? { ...t.vox, cells } : null;
}

// Openings the wind blows into: the outward normal points against the downwind direction. Weighted later by area.
function windwardMouths(t, dir) {
  const list = t.openings?.() ?? [], [ux, uz] = dir, mouths = [];
  for (const o of list) if (o.r > 0.05 && o.nx * ux + o.nz * uz < -0.15) mouths.push(o);
  return mouths;
}

export function createWindParticles() {
  const px = new Float32Array(COUNT), py = new Float32Array(COUNT), pz = new Float32Array(COUNT);
  const age = new Float32Array(COUNT), life = new Float32Array(COUNT);
  const speedNow = new Float32Array(COUNT);
  // Recent world positions of the drawn arrows only. Each slot is a ring of TAIL_SAMPLES (x, y, z, relative speed, time).
  const hx = new Float32Array(SHOW_COUNT * TAIL_SAMPLES), hy = new Float32Array(SHOW_COUNT * TAIL_SAMPLES), hz = new Float32Array(SHOW_COUNT * TAIL_SAMPLES);
  const hr = new Float32Array(SHOW_COUNT * TAIL_SAMPLES), ht = new Float32Array(SHOW_COUNT * TAIL_SAMPLES);
  const hCount = new Uint16Array(SHOW_COUNT), hWrite = new Uint16Array(SHOW_COUNT);
  let tailNow = 0, shownScenario = "";

  let group = null, lineGeo = null, lineMat = null, arrowGeo = null, arrowMat = null, parent = null;
  let curVox = null, curVersion = -1, token = 0, busy = false, seeded = false;
  const cache = new Map(); // wind direction -> blurred field
  let fieldA = null, fieldB = null, speedA = 1, speedB = 1, blend = 1, wantedKey = "";
  const v1 = [0, 0, 0], v2 = [0, 0, 0], tmp = [0, 0, 0], r1 = [0, 0, 0], r2 = [0, 0, 0];
  const scratch = new THREE.Vector3();
  const sx = new Float32Array(SEG + 1), sy = new Float32Array(SEG + 1), szN = new Float32Array(SEG + 1);
  const chainX = new Float32Array(SEG + 1), chainY = new Float32Array(SEG + 1), chainZ = new Float32Array(SEG + 1);
  const chainR = new Float32Array(SEG + 1), chainD = new Float32Array(SEG + 1);
  const wipeTails = () => { hCount.fill(0); hWrite.fill(0); };
  const wipeOne = (s) => { hCount[s] = 0; hWrite[s] = 0; };
  const pushSample = (s, x, y, z, rel) => {
    const o = s * TAIL_SAMPLES + hWrite[s];
    hx[o] = x; hy[o] = y; hz[o] = z; hr[o] = rel; ht[o] = tailNow;
    hWrite[s] = (hWrite[s] + 1) % TAIL_SAMPLES;
    if (hCount[s] < TAIL_SAMPLES) hCount[s]++;
  };
  const newestTime = (s) => hCount[s] ? ht[s * TAIL_SAMPLES + (hWrite[s] + TAIL_SAMPLES - 1) % TAIL_SAMPLES] : -1e9;

  const dispose = () => {
    if (group) {
      group.parent?.remove(group);
      lineGeo.dispose(); arrowGeo.dispose();
      for (const o of group.children) o.material.dispose();
    }
    group = lineGeo = lineMat = arrowGeo = arrowMat = parent = null;
  };
  const reset = () => {
    token++;
    busy = false;
    seeded = false;
    cache.clear();
    fieldA = fieldB = null;
    blend = 1;
    wantedKey = "";
    curVox = null;
    curVersion = -1;
    tailNow = 0;
    shownScenario = "";
    wipeTails();
  };
  const clear = () => { reset(); dispose(); };

  const build = (to) => {
    dispose();
    lineGeo = new THREE.BufferGeometry();
    const segVerts = SHOW_COUNT * SEG * 6;
    const from = new Float32Array(segVerts * 3), dest = new Float32Array(segVerts * 3);
    const end = new Float32Array(segVerts), side = new Float32Array(segVerts);
    for (let s = 0; s < SHOW_COUNT * SEG; s++) for (let v = 0; v < 6; v++) { end[s * 6 + v] = QUAD[v][0]; side[s * 6 + v] = QUAD[v][1]; }
    lineGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(segVerts * 3), 3));
    lineGeo.setAttribute("aFrom", new THREE.BufferAttribute(from, 3));
    lineGeo.setAttribute("aTo", new THREE.BufferAttribute(dest, 3));
    lineGeo.setAttribute("aEnd", new THREE.BufferAttribute(end, 1));
    lineGeo.setAttribute("aSide", new THREE.BufferAttribute(side, 1));
    lineGeo.setAttribute("aA0", new THREE.BufferAttribute(new Float32Array(segVerts), 1));
    lineGeo.setAttribute("aA1", new THREE.BufferAttribute(new Float32Array(segVerts), 1));
    lineGeo.setAttribute("aR0", new THREE.BufferAttribute(new Float32Array(segVerts), 1));
    lineGeo.setAttribute("aR1", new THREE.BufferAttribute(new Float32Array(segVerts), 1));
    arrowGeo = new THREE.BufferGeometry();
    const aPos = new Float32Array(SHOW_COUNT * 9), aHead = new Float32Array(SHOW_COUNT * 9), aOff = new Float32Array(SHOW_COUNT * 6), aAl = new Float32Array(SHOW_COUNT * 3);
    for (let s = 0; s < SHOW_COUNT; s++) for (let v = 0; v < 3; v++) { aOff[(s * 3 + v) * 2] = ARROW[v * 2]; aOff[(s * 3 + v) * 2 + 1] = ARROW[v * 2 + 1]; }
    arrowGeo.setAttribute("position", new THREE.BufferAttribute(aPos, 3));
    arrowGeo.setAttribute("aHeading", new THREE.BufferAttribute(aHead, 3));
    arrowGeo.setAttribute("aOffset", new THREE.BufferAttribute(aOff, 2));
    arrowGeo.setAttribute("aAlpha", new THREE.BufferAttribute(aAl, 1));
    arrowGeo.setAttribute("aRel", new THREE.BufferAttribute(new Float32Array(SHOW_COUNT * 3), 1));
    arrowMat = drawn(ARROW_VERT, { uResolution: { value: new THREE.Vector2(1, 1) } });
    lineMat = drawn(LINE_VERT, { uResolution: { value: new THREE.Vector2(1, 1) }, uWidth: { value: TAIL_WIDTH } });
    const lines = new THREE.Mesh(lineGeo, lineMat);
    const arrows = new THREE.Mesh(arrowGeo, arrowMat);
    lines.frustumCulled = arrows.frustumCulled = false;
    lines.renderOrder = arrows.renderOrder = 6;
    group = new THREE.Group();
    group.add(lines, arrows);
    parent = to;
    parent.add(group);
  };

  // Solves (or takes) the airflow for a wind direction and blurs it into a field, in the background.
  const ensure = async (key, dir, t) => {
    busy = true;
    const mine = token, alive = () => mine === token;
    try {
      // The stored solve is the one the cooling uses. Where its voxels leave a tube sealed, solve again on a copy
      // that opens those tubes, and keep that result for the particles only.
      const stored = t.flow && !t.stale?.(dir) ? t.flow : null;
      const opened = passageVox(t);
      const flow = opened ? await solveFlow(opened, { dir, previous: stored }) : stored || await solveFlow(t.vox, { dir });
      if (!alive() || !flow) return;
      const field = await buildField(t.vox, flow, alive);
      if (field && alive()) {
        (t.uncarved ? addGapCells : addTunnelCells)(t, field);
        field.mouths = t.uncarved ? [] : windwardMouths(t, field.dir);
        cache.set(key, field);
      }
    } catch (e) {
      console.error("Wind particles: the airflow could not be solved:", e);
      if (alive()) cache.set(key, null); // do not retry until something changes
    } finally {
      if (alive()) busy = false;
    }
  };

  // A particle born in the tunnel air (more where the tunnels carry more) and traced back upwind along the flow, so that a dense
  // stream runs in through the opening and out of the far side.
  const bt = [0, 0, 0];
  const inAir = (vox, x, y, z) => {
    const k = vox.at(x, y, z);
    if (k < 0) return false;
    if (fieldB?.open[k]) return true;
    return blend < 1 && !!fieldA?.open[k];
  };
  // Released in the incoming air in front of a windward opening, spread across that opening's disk and height,
  // then traced a short way further upwind. The flow carries it in; it is not moved to the exit.
  const mouthSeed = (i, t, pathSpeed, R) => {
    const mouths = fieldB.mouths;
    if (!mouths?.length) return false;
    const { vox } = t, { c } = vox;
    let area = 0;
    for (const o of mouths) area += o.r * o.r;
    let pick = Math.random() * area, mouth = mouths[0];
    for (const o of mouths) { pick -= o.r * o.r; if (pick <= 0) { mouth = o; break; } }
    const ang = Math.random() * Math.PI * 2, rad = mouth.r * Math.sqrt(Math.random()) * 0.85;
    const tx = -mouth.nz, tz = mouth.nx;
    let x = mouth.x + mouth.nx * (1.4 + Math.random() * 9) + tx * Math.cos(ang) * rad;
    let y = Math.max(0.4, mouth.y + Math.sin(ang) * rad);
    let z = mouth.z + mouth.nz * (1.4 + Math.random() * 9) + tz * Math.cos(ang) * rad;
    if (!inAir(vox, x, y, z)) {
      x = mouth.x + mouth.nx * 2; y = Math.max(0.4, mouth.y); z = mouth.z + mouth.nz * 2;
      if (!inAir(vox, x, y, z)) return false;
    }
    const step = 0.6 * c;
    let back = 0;
    for (let n = 0; n < 36 && back < 16; n++) {
      if (!velocity(vox, x, y, z, bt)) break;
      const m = Math.hypot(bt[0], bt[1], bt[2]);
      if (m < 1e-6) break;
      const ex = x - (bt[0] / m) * step, ey = Math.max(0.4, y - (bt[1] / m) * step), ez = z - (bt[2] / m) * step;
      if (!inAir(vox, ex, ey, ez)) break;
      x = ex; y = ey; z = ez; back += step;
    }
    px[i] = x; py[i] = y; pz[i] = z;
    life[i] = clamp((1.6 * (back + 2 * R + 28)) / Math.max(pathSpeed, 0.1), 6, 70) * (0.85 + Math.random() * 0.3);
    age[i] = 0;
    return true;
  };
  const tunnelSeed = (i, t, pathSpeed, R) => {
    const f = fieldB, { vox } = t, { nx, nz, c, x0, z0, ye, dz } = vox, nxz = nx * nz;
    if (!f?.cells?.length) return false;
    const q = (Math.random() * f.cells.length) | 0; // every tunnel cell is equally likely, so a slow tunnel gets as many particles per metre as a fast one
    const k = f.cells[q], l = Math.floor(k / nxz), j = Math.floor((k - l * nxz) / nx), ci = k - l * nxz - j * nx;
    let x = x0 + (ci + Math.random()) * c, z = z0 + (j + Math.random()) * c, y = ye[l] + Math.random() * dz[l];
    const step = 0.6 * c, limit = 160;
    let back = 0;
    for (let n = 0; n < limit; n++) {
      if (!velocity(vox, x, y, z, bt)) break;
      const m = Math.hypot(bt[0], bt[1], bt[2]);
      if (m < 1e-6) break;
      const ex = x - (bt[0] / m) * step, ey = y - (bt[1] / m) * step, ez = z - (bt[2] / m) * step;
      if (!inAir(vox, ex, ey, ez)) break;
      x = ex; y = ey; z = ez; back += step;
    }
    px[i] = x; py[i] = y; pz[i] = z;
    life[i] = clamp((1.5 * (back + 2 * R + 20)) / Math.max(pathSpeed, 0.1), 5, 60) * (0.8 + Math.random() * 0.4);
    age[i] = 0;
    return true;
  };

  // A surrounding particle: born anywhere in a field laid along the wind, from well upwind of the massings to well downwind,
  // and reaching a clear margin past the outermost one on both sides, every part of it equally likely. So however the massings
  // are placed and wherever the wind comes from, there is open wind drifting past all their sides. (massBox holds them all.)
  const surroundSeed = (i, t, dir, pathSpeed) => {
    const { vox, massBox: mb } = t, [ux, uz] = dir;
    const cx = (mb.x0 + mb.x1) / 2, cz = (mb.z0 + mb.z1) / 2, w = mb.x1 - mb.x0, d = mb.z1 - mb.z0;
    const margin = clamp(SURROUND_PART * Math.max(w, d), SURROUND_MIN, SURROUND_MAX);
    const along = (Math.abs(ux) * w + Math.abs(uz) * d) / 2 + margin * 1.5, across = (Math.abs(uz) * w + Math.abs(ux) * d) / 2 + margin;
    for (let attempt = 0; attempt < 12; attempt++) {
      const a = (Math.random() * 2 - 1) * along, b = (Math.random() * 2 - 1) * across;
      const x = cx + ux * a - uz * b, z = cz + uz * a + ux * b, y = 0.3 + Math.random() * mb.top * 1.05;
      if (!inAir(vox, x, y, z) || !velocity(vox, x, y, z, bt)) continue; // (inside a solid, or off the edge of the airflow's box)
      px[i] = x; py[i] = y; pz[i] = z;
      // a short life, so that they stay spread evenly instead of drifting off or being swept into lines
      life[i] = clamp(margin / Math.max(pathSpeed, 0.1), 5, 14) * (0.7 + Math.random() * 0.6);
      age[i] = 0;
      return;
    }
    age[i] = life[i] = 1e9; // nowhere to start (drawn invisible): try again next frame
  };

  // Where particles are born: upwind of the mass, spread across it, mostly low.
  const spawn = (i, t, dir, pathSpeed) => {
    if (i >= STREAM_COUNT) return surroundSeed(i, t, dir, pathSpeed);
    const { vox, massBox: mb } = t;
    const cx = (mb.x0 + mb.x1) / 2, cz = (mb.z0 + mb.z1) / 2, R = Math.hypot(mb.x1 - mb.x0, mb.z1 - mb.z0) / 2;
    const [ux, uz] = dir, hMax = mb.top * 1.05;
    const reach = R * 1.5 + 12;
    const roll = Math.random();
    if (!t.uncarved && roll < MOUTH_SHARE && mouthSeed(i, t, pathSpeed, R)) return;
    if (roll < (t.uncarved ? GAP_SHARE : MOUTH_SHARE + TUBE_SHARE) && tunnelSeed(i, t, pathSpeed, R)) return;
    // The stream is aimed at the mass: as wide as the mass looks from upwind, and as high as it is, so most particles meet the tunnels.
    const half = (Math.abs(uz) * (mb.x1 - mb.x0) + Math.abs(ux) * (mb.z1 - mb.z0)) / 2 * 1.05 + 3;
    for (let attempt = 0; attempt < 12; attempt++) {
      const a = -reach + Math.random() * 4, b = (Math.random() * 2 - 1) * half;
      const x = cx + ux * a - uz * b, z = cz + uz * a + ux * b, y = 0.3 + Math.random() * hMax;
      if (!inAir(vox, x, y, z)) continue;
      px[i] = x; py[i] = y; pz[i] = z;
      life[i] = clamp((1.7 * (2 * reach)) / Math.max(pathSpeed, 0.1), 5, 45) * (0.7 + Math.random() * 0.6);
      age[i] = 0;
      return;
    }
    age[i] = life[i] = 1e9; // nowhere to start (drawn invisible): try again next frame
  };

  const velocity = (vox, x, y, z, out) => {
    const okB = sample(vox, fieldB, x, y, z, v1);
    if (blend >= 1 || !fieldA) { if (okB) { out[0] = v1[0] * speedB; out[1] = v1[1] * speedB; out[2] = v1[2] * speedB; } return okB; }
    const okA = sample(vox, fieldA, x, y, z, v2);
    if (!okA && !okB) return false;
    const e = smooth(blend);
    const ax = okA ? v2[0] * speedA : v1[0] * speedB, ay = okA ? v2[1] * speedA : v1[1] * speedB, az = okA ? v2[2] * speedA : v1[2] * speedB;
    const bx = okB ? v1[0] * speedB : ax, by = okB ? v1[1] * speedB : ay, bz = okB ? v1[2] * speedB : az;
    out[0] = ax + (bx - ax) * e; out[1] = ay + (by - ay) * e; out[2] = az + (bz - az) * e;
    return true;
  };

  // One RK2 step that stays in open air. Null if the step would enter a solid or leave the grid: the midpoint is tested
  // as well as the end, and the step itself is kept shorter than a voxel, so a fast particle cannot skip a wall
  // or jump over an opening.
  const stepAt = (vox, x, y, z, h) => {
    if (!velocity(vox, x, y, z, tmp)) return null;
    const a0 = tmp[0], a1 = tmp[1], a2 = tmp[2];
    if (!velocity(vox, x + a0 * h * 0.5, y + a1 * h * 0.5, z + a2 * h * 0.5, tmp)) return null;
    const nx = x + tmp[0] * h, ny = Math.max(0.05, y + tmp[1] * h), nz = z + tmp[2] * h;
    if (!inAir(vox, nx, ny, nz)) return null;
    return [nx, ny, nz, Math.hypot(tmp[0], tmp[1], tmp[2])];
  };

  // Carries particle i on by `seconds` without drawing it, in steps of at most half a voxel. False if it leaves the open air.
  const advance = (i, vox, seconds) => {
    let x = px[i], y = py[i], z = pz[i], left = seconds;
    while (left > 1e-6) {
      if (!velocity(vox, x, y, z, tmp)) return false;
      const h = Math.min(left, (0.45 * vox.c) / Math.max(Math.hypot(tmp[0], tmp[1], tmp[2]), 1e-3));
      const moved = stepAt(vox, x, y, z, h);
      if (!moved) return false;
      x = moved[0]; y = moved[1]; z = moved[2]; left -= h;
      speedNow[i] = moved[3] / Math.max(1e-6, speedB);
    }
    px[i] = x; py[i] = y; pz[i] = z;
    return true;
  };

  // Local speed divided by the reference open wind (the flow is solved for a free stream of 1), before the playback multiplier.
  const relativeSpeed = (vox, x, y, z) => {
    const okB = sample(vox, fieldB, x, y, z, r1);
    if (blend >= 1 || !fieldA) return okB ? Math.hypot(r1[0], r1[1], r1[2]) : 0;
    const okA = sample(vox, fieldA, x, y, z, r2);
    if (!okA && !okB) return 0;
    const e = smooth(blend);
    const ax = okA ? r2[0] : r1[0], ay = okA ? r2[1] : r1[1], az = okA ? r2[2] : r1[2];
    const bx = okB ? r1[0] : ax, by = okB ? r1[1] : ay, bz = okB ? r1[2] : az;
    return Math.hypot(ax + (bx - ax) * e, ay + (by - ay) * e, az + (bz - az) * e);
  };

  // A particle for the first frame, already in mid-flow: born as usual, then carried to a random point of its life with its
  // trail drawn out behind it. So the particles look from the start as they do once they have been running for a while,
  // instead of fading in upwind and taking a minute to arrive.
  const prime = (i, t, dir, pathSpeed) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      spawn(i, t, dir, pathSpeed);
      if (age[i] > 1e8) return;
      const reached = Math.random() * life[i], tail = Math.min(reached, PRIME_STEPS * PRIME_DT);
      if (!advance(i, t.vox, reached - tail)) continue; // it would have left the air before then: try another
      let whole = true;
      for (let p = 0; p < PRIME_STEPS && whole; p++) whole = advance(i, t.vox, tail / PRIME_STEPS);
      if (!whole) continue;
      age[i] = reached;
      return;
    }
    spawn(i, t, dir, pathSpeed); // (a short-lived spot: it starts from its birth)
  };

  return {
    clear,
    // t: the tunnels (tunnels.js), done, or the uncarved massings ({ uncarved: true, done: true, vox, massBox }). wind: { from, mean } the time of year. dt: seconds. pace: scene speed relative to the real wind.
    // Returns a line for the panel ("" when it is simply running).
    update(to, t, wind, { dt = 0, pace = 2 } = {}) {
      if (!to || !t?.done || !wind) { clear(); return ""; }
      const vox = t.vox;
      if (vox !== curVox || vox.version !== curVersion) { reset(); curVox = vox; curVersion = vox.version; }
      if (!group || parent !== to) build(to);

      const dir = downwind(wind.from), key = `${dir[0].toFixed(4)},${dir[1].toFixed(4)}`;
      const U = Math.max(wind.mean || 3, 0.5);
      if (!cache.has(key) && !busy) ensure(key, dir, t);
      const wanted = cache.get(key);
      if (wanted && wanted !== fieldB) { // a new time of year is ready: fade into it
        fieldA = fieldB; speedA = speedB;
        fieldB = wanted; blend = fieldA ? 0 : 1; wantedKey = key;
      }
      if (!fieldB) {
        if (group) group.visible = false; // a reset or a new solve: nothing on screen until the new field is ready
        return cache.get(key) === null ? "The airflow for the particles could not be solved (see the console)." : "Solving the airflow for the particles…";
      }
      speedB = U * pace;
      if (blend < 1) { blend = Math.min(1, blend + dt / BLEND_SECONDS); if (blend >= 1) fieldA = null; }

      const bdir = fieldB.dir, e = blend < 1 ? smooth(blend) : 1;
      const mixDir = fieldA ? [fieldA.dir[0] + (bdir[0] - fieldA.dir[0]) * e, fieldA.dir[1] + (bdir[1] - fieldA.dir[1]) * e] : bdir;
      const mixLen = Math.hypot(mixDir[0], mixDir[1]) || 1, sdir = [mixDir[0] / mixLen, mixDir[1] / mixLen];
      const typical = speedB * 1.1;
      if (!seeded) { for (let i = 0; i < COUNT; i++) prime(i, t, sdir, typical); seeded = true; }

      // Steps stay shorter than half a voxel even when the playback is fast, so a particle cannot skip an opening or cross a wall.
      const top = (fieldB.maxSpeed || 2) * Math.max(speedB, fieldA ? speedA : 0);
      const steps = clamp(Math.ceil((top * dt) / (0.45 * vox.c)), 1, 16), h = dt / steps;

      for (let i = 0; i < COUNT; i++) {
        age[i] += dt;
        let x = px[i], y = py[i], z = pz[i], dead = age[i] >= life[i];
        if (!dead) {
          for (let s = 0; s < steps && !dead; s++) {
            const moved = stepAt(vox, x, y, z, h);
            if (!moved) { dead = true; break; }
            x = moved[0]; y = moved[1]; z = moved[2];
            speedNow[i] = moved[3] / Math.max(1e-6, speedB);
          }
        }
        if (dead) { spawn(i, t, sdir, typical); x = px[i]; y = py[i]; z = pz[i]; speedNow[i] = 0; }
        else { px[i] = x; py[i] = y; pz[i] = z; }
      }

      // The same particles every frame (every SHOW_STRIDE-th one). Speed does not decide who is drawn.
      group.visible = true;
      group.updateWorldMatrix(true, false);
      const viewW = renderer.domElement.clientWidth || 1, viewH = renderer.domElement.clientHeight || 1;
      arrowMat.uniforms.uResolution.value.set(viewW, viewH);
      lineMat.uniforms.uResolution.value.set(viewW, viewH);
      const ap = arrowGeo.attributes.position.array, ah = arrowGeo.attributes.aHeading.array, aa = arrowGeo.attributes.aAlpha.array;
      const lf = lineGeo.attributes.aFrom.array, lt = lineGeo.attributes.aTo.array, l0 = lineGeo.attributes.aA0.array, l1 = lineGeo.attributes.aA1.array;
      tailNow += dt;
      if (wantedKey !== shownScenario) { shownScenario = wantedKey; wipeTails(); }
      const referenceOk = Number(wind.mean) > 1e-3;
      const fadePace = Math.max(pace, 0.5) / 0.5; // a faster playback fades over the same distance, not a longer invisible stretch
      const fadeIn = FADE_IN / fadePace, fadeOut = FADE_OUT / fadePace;
      const jump = (Math.max(fieldB.maxSpeed || 1, 1) * Math.max(speedB, 0.1) * Math.max(TAIL_DT, dt)) * 12;
      const ar = arrowGeo.attributes.aRel.array, aOff = arrowGeo.attributes.aOffset.array;
      const shape = referenceOk ? ARROW : DOT;
      for (let s = 0; s < SHOW_COUNT; s++) for (let v = 0; v < 3; v++) { aOff[(s * 3 + v) * 2] = shape[v * 2]; aOff[(s * 3 + v) * 2 + 1] = shape[v * 2 + 1]; }
      const lr0 = lineGeo.attributes.aR0.array, lr1 = lineGeo.attributes.aR1.array;
      const project = (wx, wy, wz, p) => {
        scratch.set(wx, wy, wz);
        group.localToWorld(scratch);
        scratch.project(camera);
        sx[p] = (scratch.x * 0.5 + 0.5) * viewW;
        sy[p] = (-scratch.y * 0.5 + 0.5) * viewH;
        szN[p] = scratch.z;
      };
      for (let s = 0; s < SHOW_COUNT; s++) {
        const i = s * SHOW_STRIDE;
        const x = px[i], y = py[i], z = pz[i];
        const alive = age[i] < 1e8;
        const fade = alive ? clamp(Math.min(age[i] / fadeIn, (life[i] - age[i]) / fadeOut), 0, 1) : 0;
        if (!alive || age[i] === 0) wipeOne(s); // a respawn, a wrap or a failed birth: do not join the old path
        let rel = 0, hx0 = 0, hy0 = 1, hz0 = 0, headA = 0;
        if (alive && referenceOk) {
          rel = relativeSpeed(vox, x, y, z);
          const moving = velocity(vox, x, y, z, tmp);
          const spd = Math.hypot(tmp[0], tmp[1], tmp[2]);
          if (moving && spd >= STILL * Math.max(speedB, 1e-6)) {
            const inv = 1 / spd;
            hx0 = tmp[0] * inv; hy0 = tmp[1] * inv; hz0 = tmp[2] * inv;
            headA = fade * HEAD_ALPHA;
          }
        } else if (alive) headA = fade * HEAD_ALPHA; // zero reference: a stationary mark, world-up, and no tail
        if (alive && (hCount[s] === 0 || tailNow - newestTime(s) >= TAIL_DT - 1e-4)) pushSample(s, x, y, z, rel);
        for (let v = 0; v < 3; v++) {
          const o = (s * 3 + v) * 3;
          ap[o] = x; ap[o + 1] = y; ap[o + 2] = z;
          ah[o] = hx0; ah[o + 1] = hy0; ah[o + 2] = hz0;
          aa[s * 3 + v] = headA;
          ar[s * 3 + v] = rel;
        }
        let n = 0;
        if (referenceOk && alive && fade > 0) {
          project(x, y, z, 0);
          if (szN[0] >= -1 && szN[0] <= 1) {
            chainX[0] = x; chainY[0] = y; chainZ[0] = z; chainR[0] = rel; chainD[0] = 0;
            n = 1;
            let acc = 0, prevX = x, prevY = y, prevZ = z, prevR = rel;
            for (let k = 0; k < hCount[s] && acc < TAIL_PX; k++) {
              const idx = (hWrite[s] + TAIL_SAMPLES - 1 - k) % TAIL_SAMPLES;
              const o = s * TAIL_SAMPLES + idx;
              if (tailNow - ht[o] > TAIL_SECONDS + 1e-3) break;
              const qx = hx[o], qy = hy[o], qz = hz[o], qr = hr[o];
              const dx = qx - prevX, dy = qy - prevY, dz = qz - prevZ;
              if (Math.hypot(dx, dy, dz) > jump) break; // a missed reset: never join two unrelated positions
              project(qx, qy, qz, n);
              if (szN[n] < -1 || szN[n] > 1) break;
              const pix = Math.hypot(sx[n] - sx[n - 1], sy[n] - sy[n - 1]);
              if (acc + pix <= TAIL_PX || pix < 1e-3) {
                chainX[n] = qx; chainY[n] = qy; chainZ[n] = qz; chainR[n] = qr; chainD[n] = acc + pix;
                n += 1; acc += pix;
              } else {
                const u = (TAIL_PX - acc) / pix;
                chainX[n] = prevX + dx * u; chainY[n] = prevY + dy * u; chainZ[n] = prevZ + dz * u;
                chainR[n] = prevR + (qr - prevR) * u; chainD[n] = TAIL_PX;
                n += 1; acc = TAIL_PX;
              }
              prevX = qx; prevY = qy; prevZ = qz; prevR = qr;
            }
          }
        }
        const total = n > 1 ? chainD[n - 1] : 0;
        for (let k = 0; k < SEG; k++) {
          const on = k < n - 1 && total > 0.4;
          const ax = on ? chainX[k] : x, ay = on ? chainY[k] : y, az = on ? chainZ[k] : z;
          const bx = on ? chainX[k + 1] : x, by = on ? chainY[k + 1] : y, bz = on ? chainZ[k + 1] : z;
          const span = total > 1e-4 ? total : 1;
          const a0 = on ? fade * HEAD_ALPHA * (1 - chainD[k] / span) : 0;
          const a1 = on ? fade * HEAD_ALPHA * (1 - chainD[k + 1] / span) : 0;
          const r0 = on ? chainR[k] : rel, r1v = on ? chainR[k + 1] : rel;
          for (let v = 0; v < 6; v++) {
            const o = ((s * SEG + k) * 6 + v) * 3, vi = (s * SEG + k) * 6 + v;
            lf[o] = ax; lf[o + 1] = ay; lf[o + 2] = az;
            lt[o] = bx; lt[o + 1] = by; lt[o + 2] = bz;
            l0[vi] = a0; l1[vi] = a1; lr0[vi] = r0; lr1[vi] = r1v;
          }
        }
      }
      lineGeo.attributes.aFrom.needsUpdate = lineGeo.attributes.aTo.needsUpdate = true;
      lineGeo.attributes.aA0.needsUpdate = lineGeo.attributes.aA1.needsUpdate = true;
      lineGeo.attributes.aR0.needsUpdate = lineGeo.attributes.aR1.needsUpdate = true;
      arrowGeo.attributes.position.needsUpdate = arrowGeo.attributes.aHeading.needsUpdate = true;
      arrowGeo.attributes.aAlpha.needsUpdate = arrowGeo.attributes.aOffset.needsUpdate = arrowGeo.attributes.aRel.needsUpdate = true;
      return blend < 1 ? "Turning the wind to the new time of year…" : "";
    },
  };
}
