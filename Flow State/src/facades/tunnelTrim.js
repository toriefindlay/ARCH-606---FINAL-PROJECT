// Cuts the triangular facade around the wind-tunnel mouths.
//
// The panels are built whole, sails and frames included, and the mouths are only folded open. This takes the tubes that
// actually cut the building — each edge of the finished network that opens on a wall — and extends that tube, along its own
// direction, out through the panels. Every panel triangle that meets one is clipped to the outside of it, and the piece that
// remains keeps its colour. Triangles clear of every mouth are copied through unchanged. The outlines are rebuilt afterwards
// from whatever is left, so no old line is left crossing a hole.

const WALL_OUT = 1.2; // metres the wall node sits outside the face (tunnels.js)
const STEP = 0.07; // metres between samples of a mouth's curve

const mouthCutters = (tunnels, size) => {
  const net = tunnels?.network?.();
  if (!net) return [];
  const stand = 0.4 + size; // how far the sails and their frames can stand off the wall
  const cuts = [];
  for (const e of net.edges) {
    if (!(e.r > 0.05)) continue;
    for (const wall of [e.a, e.b]) {
      if (!wall?.wall || wall.wx === undefined) continue;
      const inner = wall === e.a ? e.b : e.a;
      let dx = wall.x - inner.x, dy = wall.y - inner.y, dz = wall.z - inner.z;
      const span = Math.hypot(dx, dy, dz);
      if (span < 1e-4) continue;
      dx /= span; dy /= span; dz /= span;
      // The tube runs from the inner node out through the wall node. If that points back into the wall, follow it the other way.
      let ax = inner.x, ay = inner.y, az = inner.z;
      if (dx * wall.wx + dz * wall.wz < 0) { dx = -dx; dy = -dy; dz = -dz; ax = wall.x; ay = wall.y; az = wall.z; }
      const along = Math.max(0.12, dx * wall.wx + dz * wall.wz);
      const fore = Math.max(0.5, (stand - WALL_OUT) / along + 0.5);
      const back = dx * (wall.x - ax) + dy * (wall.y - ay) + dz * (wall.z - az);
      const length = Math.max(0, back) + fore;
      ax -= dx * Math.max(0, -back); ay -= dy * Math.max(0, -back); az -= dz * Math.max(0, -back);
      const r = e.r;
      const x1 = ax + dx * length, y1 = ay + dy * length, z1 = az + dz * length;
      cuts.push({
        ax, ay, az, dx, dy, dz, length, r,
        minX: Math.min(ax, x1) - r, maxX: Math.max(ax, x1) + r,
        minY: Math.min(ay, y1) - r, maxY: Math.max(ay, y1) + r,
        minZ: Math.min(az, z1) - r, maxZ: Math.max(az, z1) + r,
      });
    }
  }
  return cuts;
};

const misses = (tri, c) => {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const p of tri) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
    minZ = Math.min(minZ, p[2]); maxZ = Math.max(maxZ, p[2]);
  }
  return maxX < c.minX || minX > c.maxX || maxY < c.minY || minY > c.maxY || maxZ < c.minZ || minZ > c.maxZ;
};

const insideTube = (p, c) => {
  const vx = p[0] - c.ax, vy = p[1] - c.ay, vz = p[2] - c.az;
  const t = vx * c.dx + vy * c.dy + vz * c.dz;
  if (t < -1e-3 || t > c.length + 1e-3) return false;
  const rx = vx - c.dx * t, ry = vy - c.dy * t, rz = vz - c.dz * t;
  return rx * rx + ry * ry + rz * rz < c.r * c.r;
};

/* ---------- clipping one triangle to the outside of a convex curve, in its own plane ---------- */

const left = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const area = (poly) => {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a[0] * b[1] - a[1] * b[0]; }
  return s * 0.5;
};
const dedupe = (poly) => {
  const out = [];
  for (const p of poly) if (!out.length || Math.abs(p[0] - out[out.length - 1][0]) > 1e-7 || Math.abs(p[1] - out[out.length - 1][1]) > 1e-7) out.push(p);
  if (out.length > 2 && Math.abs(out[0][0] - out[out.length - 1][0]) <= 1e-7 && Math.abs(out[0][1] - out[out.length - 1][1]) <= 1e-7) out.pop();
  return out;
};
const orient = (poly) => { const q = dedupe(poly); return area(q) < 0 ? q.reverse() : q; };
const inside = (p, poly) => { for (let i = 0; i < poly.length; i++) if (left(poly[i], poly[(i + 1) % poly.length], p) < -1e-8) return false; return true; };
const strictlyInside = (p, poly) => { for (let i = 0; i < poly.length; i++) if (left(poly[i], poly[(i + 1) % poly.length], p) <= 1e-6) return false; return true; };

const segHit = (a, b, c, d) => {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-14) return null;
  const qpx = c[0] - a[0], qpy = c[1] - a[1];
  const t = (qpx * sy - qpy * sx) / den, u = (qpx * ry - qpy * rx) / den;
  if (t < -1e-8 || t > 1 + 1e-8 || u < -1e-8 || u > 1 + 1e-8) return null;
  const tt = Math.min(1, Math.max(0, t)), uu = Math.min(1, Math.max(0, u));
  return [tt, uu, [a[0] + tt * rx, a[1] + tt * ry]];
};
const lineHit = (a, b, c, d) => {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-14) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den;
  if (t < -1e-8 || t > 1 + 1e-8) return null;
  const tt = Math.min(1, Math.max(0, t));
  return [a[0] + tt * rx, a[1] + tt * ry];
};

const pointInTri = (p, a, b, c) => left(a, b, p) > 1e-10 && left(b, c, p) > 1e-10 && left(c, a, p) > 1e-10;

const earClip = (poly) => {
  const ring = orient(poly);
  if (ring.length < 3 || Math.abs(area(ring)) < 1e-12) return [];
  if (ring.length === 3) return [ring];
  const idx = ring.map((_, i) => i), tris = [];
  const limit = idx.length * idx.length + 4;
  let guard = 0;
  while (idx.length > 3 && guard < limit) {
    guard++;
    let cut = false;
    const n = idx.length;
    for (let i = 0; i < n; i++) {
      const ia = idx[(i + n - 1) % n], ib = idx[i], ic = idx[(i + 1) % n];
      const a = ring[ia], b = ring[ib], c = ring[ic];
      if (left(a, b, c) <= 1e-12) continue;
      let blocked = false;
      for (let j = 0; j < n; j++) {
        const k = idx[j];
        if (k === ia || k === ib || k === ic) continue;
        if (pointInTri(ring[k], a, b, c)) { blocked = true; break; }
      }
      if (blocked) continue;
      tris.push([a, b, c]);
      idx.splice(i, 1);
      cut = true;
      break;
    }
    if (!cut) break;
  }
  if (idx.length === 3) {
    const a = ring[idx[0]], b = ring[idx[1]], c = ring[idx[2]];
    if (left(a, b, c) > 1e-12) tris.push([a, b, c]);
  }
  return tris.filter((t) => Math.abs(area(t)) > 1e-10);
};

const hitsOf = (subject, clip) => {
  const hs = subject.map(() => []), hc = clip.map(() => []);
  for (let i = 0; i < subject.length; i++) {
    const a = subject[i], b = subject[(i + 1) % subject.length];
    for (let j = 0; j < clip.length; j++) {
      const hit = segHit(a, b, clip[j], clip[(j + 1) % clip.length]);
      if (!hit) continue;
      const [t, u, p] = hit;
      if (t <= 1e-7 || t >= 1 - 1e-7 || u >= 1 - 1e-7) continue;
      hs[i].push([t, u, j, p]);
      hc[j].push([u, i, t, p]);
    }
  }
  for (const h of hs) h.sort((p, q) => p[0] - q[0]);
  for (const h of hc) h.sort((p, q) => p[0] - q[0]);
  return [hs, hc];
};

const clipBack = (j, u, clip, hc, contour) => {
  const m = clip.length;
  for (let step = 0; step < m + 2; step++) {
    let best = null;
    for (const h of hc[j]) if (h[0] < u - 1e-8 && (!best || h[0] > best[0])) best = h;
    if (best) { contour.push(best[3]); return [best[1], best[2]]; }
    contour.push(clip[j]);
    j = (j - 1 + m) % m;
    u = 1;
  }
  return null;
};

const trace = (subject, clip) => {
  const [hs, hc] = hitsOf(subject, clip);
  const start = subject.findIndex((p) => !inside(p, clip));
  if (start < 0) return [];
  const contour = [];
  let edge = start, from = 0, started = false;
  for (let step = 0; step < 80; step++) {
    if (from <= 1e-9 && started && edge === start && contour.length > 2) break;
    if (from <= 1e-9) { contour.push(subject[edge]); started = true; }
    const nxt = hs[edge].find((h) => h[0] > from + 1e-8);
    if (!nxt) { edge = (edge + 1) % subject.length; from = 0; continue; }
    contour.push(nxt[3]);
    const back = clipBack(nxt[2], nxt[1], clip, hc, contour);
    if (!back) return [];
    [edge, from] = back;
  }
  return dedupe(contour);
};

const overlaps = (tri, clip) => {
  if (tri.some((p) => inside(p, clip)) || clip.some((p) => inside(p, tri))) return true;
  for (let i = 0; i < tri.length; i++) for (let j = 0; j < clip.length; j++) if (segHit(tri[i], tri[(i + 1) % tri.length], clip[j], clip[(j + 1) % clip.length])) return true;
  return false;
};

const bite = (tri, clip) => {
  const contour = trace(tri, clip);
  return contour.length < 3 ? [] : earClip(contour);
};

// null: the triangle is clear of the curve. []: it lies wholly inside. Otherwise the pieces outside it.
const subtract = (tri, clip) => {
  const T = orient(tri), C = orient(clip);
  if (C.length < 3 || !overlaps(T, C)) return null;
  if (T.every((p) => inside(p, C))) return [];
  if (!T.some((p) => inside(p, C)) && C.every((p) => strictlyInside(p, T))) {
    const c = [0, 0];
    for (const p of C) { c[0] += p[0]; c[1] += p[1]; }
    c[0] /= C.length; c[1] /= C.length;
    const out = [];
    for (let i = 0; i < 3; i++) {
      const piece = orient([c, T[i], T[(i + 1) % 3]]);
      if (Math.abs(area(piece)) < 1e-12) continue;
      out.push(...bite(piece, C));
    }
    return out;
  }
  return bite(T, C);
};

const clipHalf = (poly, a, b) => {
  if (!poly.length) return [];
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const pin = left(a, b, p) >= -1e-9, qin = left(a, b, q) >= -1e-9;
    if (pin && qin) out.push(q);
    else if (pin && !qin) { const hit = lineHit(p, q, a, b); if (hit) out.push(hit); }
    else if (qin) { const hit = lineHit(p, q, a, b); if (hit) out.push(hit); out.push(q); }
  }
  return out;
};

const clipToBox = (poly, minX, minY, maxX, maxY) => {
  const box = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]];
  let cur = orient(poly);
  for (let i = 0; i < 4; i++) {
    cur = dedupe(clipHalf(cur, box[i], box[(i + 1) % 4]));
    if (cur.length < 3) return [];
  }
  return orient(cur);
};

const v = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const L = len(a) || 1; return [a[0] / L, a[1] / L, a[2] / L]; };
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];

const thetaIntervals = (tC, amp, length) => {
  if (amp < 1e-8) return tC >= -1e-6 && tC <= length + 1e-6 ? [[0, Math.PI * 2]] : [];
  const cMin = Math.max(-1, -tC / amp), cMax = Math.min(1, (length - tC) / amp);
  if (cMin > cMax + 1e-8) return [];
  if (cMin <= -1 + 1e-8 && cMax >= 1 - 1e-8) return [[0, Math.PI * 2]];
  const aMax = Math.acos(Math.max(-1, Math.min(1, cMax))), aMin = Math.acos(Math.max(-1, Math.min(1, cMin)));
  if (aMin - aMax <= 1e-6) return [];
  return [[aMax, aMin], [Math.PI * 2 - aMin, Math.PI * 2 - aMax]];
};

// The finite cylinder, where the panel's plane cuts it, as a polygon just outside the true curve.
const section = (c, origin, U, V, N, box) => {
  const D = [c.dx, c.dy, c.dz], A = [c.ax, c.ay, c.az];
  const h = dot(D, N);
  const pts = [];
  if (Math.abs(h) > 1e-4) {
    const C = add(A, mul(D, dot(v(origin, A), N) / h));
    const majorVec = v(D, mul(N, h)), majorLen = len(majorVec);
    const majorDir = majorLen > 1e-8 ? mul(majorVec, 1 / majorLen) : U;
    const minorDir = norm(cross(N, majorDir));
    const majorR = c.r / Math.abs(h), minorR = c.r;
    const tC = dot(v(C, A), D), amp = majorR * (majorLen > 1e-8 ? majorLen : 0);
    for (const [t0, t1] of thetaIntervals(tC, amp, c.length)) {
      const span = t1 - t0;
      const steps = Math.max(2, Math.min(720, Math.ceil(span * Math.max(majorR, minorR) / STEP)));
      const bulge = 1 / Math.cos(span / steps / 2); // the straight samples sit just outside the curve, so nothing is left inside the tube
      for (let i = 0; i <= steps; i++) {
        const th = t0 + span * i / steps;
        pts.push(add(C, add(mul(majorDir, majorR * bulge * Math.cos(th)), mul(minorDir, minorR * bulge * Math.sin(th)))));
      }
    }
  } else {
    const dist = dot(v(A, origin), N);
    if (Math.abs(dist) >= c.r - 1e-8) return [];
    const half = Math.sqrt(Math.max(0, c.r * c.r - dist * dist)), side = norm(cross(N, D));
    const s0 = v(A, mul(N, dist)), s1 = add(s0, mul(D, c.length));
    pts.push(add(s0, mul(side, half)), add(s1, mul(side, half)), v(s1, mul(side, half)), v(s0, mul(side, half)));
  }
  const poly = pts.map((p) => { const d = v(p, origin); return [dot(d, U), dot(d, V)]; });
  return poly.length < 3 ? [] : clipToBox(poly, box[0], box[1], box[2], box[3]);
};

const basisOf = (p0, p1, p2) => {
  const e1 = v(p1, p0), e2 = v(p2, p0), N = cross(e1, e2), nL = len(N);
  if (nL < 1e-10) return null;
  const n = mul(N, 1 / nL), U = norm(e1);
  return [p0, U, cross(n, U), n];
};
const to2 = (b, p) => { const d = v(p, b[0]); return [dot(d, b[1]), dot(d, b[2])]; };
const to3 = (b, q) => add(b[0], add(mul(b[1], q[0]), mul(b[2], q[1])));

// The pieces of one panel triangle that sit outside one tube. null when the tube misses it.
const clipAgainst = (tri, c) => {
  if (misses(tri, c)) return null;
  const b = basisOf(tri[0], tri[1], tri[2]);
  if (!b) return tri.some((p) => insideTube(p, c)) ? [] : null;
  const tri2 = [to2(b, tri[0]), to2(b, tri[1]), to2(b, tri[2])];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of tri2) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  const curve = section(c, b[0], b[1], b[2], b[3], [minX - 0.05, minY - 0.05, maxX + 0.05, maxY + 0.05]);
  if (curve.length < 3) return null;
  const parts = subtract(tri2, curve);
  if (!parts) return null;
  return parts.map((t) => t.map((q) => to3(b, q)));
};

// Rewrites the panel buffer in place. Triangles away from every mouth keep the coordinates they were built with.
export function trimTriangleOpenings(data, tunnels, size) {
  const cuts = mouthCutters(tunnels, size);
  if (!cuts.length || data.position.length < 9) return;
  const srcP = data.position, srcC = data.color, position = [], color = [];
  const count = srcP.length / 9;
  let warned = false;
  for (let i = 0; i < count; i++) {
    const base = i * 9;
    const tri = [[srcP[base], srcP[base + 1], srcP[base + 2]], [srcP[base + 3], srcP[base + 4], srcP[base + 5]], [srcP[base + 6], srcP[base + 7], srcP[base + 8]]];
    const col = srcC.slice(base, base + 9);
    if (cuts.every((c) => misses(tri, c))) {
      for (let k = 0; k < 9; k++) { position.push(srcP[base + k]); color.push(col[k]); }
      continue;
    }
    try {
      let pieces = [tri];
      for (const c of cuts) {
        const next = [];
        for (const piece of pieces) {
          const clipped = clipAgainst(piece, c);
          if (clipped) next.push(...clipped);
          else next.push(piece);
        }
        pieces = next;
        if (!pieces.length) break;
      }
      if (pieces.length === 1 && pieces[0] === tri) {
        for (let k = 0; k < 9; k++) { position.push(srcP[base + k]); color.push(col[k]); }
      } else {
        for (const piece of pieces) {
          for (const p of piece) position.push(p[0], p[1], p[2]);
          color.push(...col);
        }
      }
    } catch (e) {
      if (!warned) { console.warn("A panel could not be cut around a tunnel mouth:", e); warned = true; }
      for (let k = 0; k < 9; k++) { position.push(srcP[base + k]); color.push(col[k]); }
    }
  }
  data.position = position;
  data.color = color;
}
