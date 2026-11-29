// Intro splash: the Flow State logo animation, drawn live on a canvas.
// A classic (non-module) script so it starts straight away, before three.js and the app modules load.
//
// The logo slides in from the left and pauses in the middle, its stipple dots drifting slowly around
// the sphere. It stays paused until the page has finished loading (window "load": all module scripts
// have run), then slides off to the right and the splash fades to the start screen.
//
// The same motion as logo/flow_state_logo_animation.mp4. Assets in assets/intro/ come from
// `python logo/make_logo_animation.py --web "Flow State/assets/intro"`: sphere.png, dots.png (all the
// stipple dots on one sheet) and intro.json (layout and the flow tables, see make_logo_animation.py).
(() => {
  const BASE = "assets/intro/";
  const MIN_HOLD = 1.0;   // s: the pause always shows at least this long
  const FADE_MS = 700;    // must match the #intro transition in style.css
  const TIP = 610;        // logo px from the sphere centre to the tip of the stipple

  const intro = document.getElementById("intro");
  const canvas = document.getElementById("intro-canvas");
  if (!intro || !canvas) return;
  const ctx = canvas.getContext("2d");
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  let data = null, sphereImg = null, dotsImg = null;
  let t0 = null;          // performance.now() when the animation started
  let pageLoaded = false;
  let loadedAt = null;    // s on the intro clock when the page finished loading
  let failed = false;
  let finished = false;

  const finish = () => {
    if (finished) return;
    finished = true;
    intro.classList.add("done");
    setTimeout(() => intro.remove(), FADE_MS + 100);
  };

  addEventListener("load", () => {
    pageLoaded = true;
    loadedAt = t0 === null ? 0 : (performance.now() - t0) / 1000;
    if (failed || still) finish();
  }, { once: true });

  // ---- helpers ---------------------------------------------------------------------------------
  const easeOutCubic = (u) => 1 - (1 - u) ** 3;

  // linear interpolation on increasing xs (like numpy.interp)
  const interp = (x, xs, ys) => {
    const n = xs.length;
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= x) lo = mid; else hi = mid;
    }
    const f = (x - xs[lo]) / (xs[hi] - xs[lo]);
    return ys[lo] + f * (ys[hi] - ys[lo]);
  };

  // outer edge of the stipple at angle th (periodic)
  const TAU = Math.PI * 2;
  const rout = (th) => {
    const xs = data.flow.routX, ys = data.flow.rout, n = xs.length;
    th = ((th % TAU) + TAU) % TAU;
    if (th < xs[0] || th > xs[n - 1]) {
      const a = xs[n - 1], b = xs[0] + TAU;
      const x = th < xs[0] ? th + TAU : th;
      return ys[n - 1] + ((x - a) / (b - a)) * (ys[0] - ys[n - 1]);
    }
    return interp(th, xs, ys);
  };

  // ---- layout & motion (mirrors sphere_state / flow_phase in make_logo_animation.py) ----------
  const layout = () => {
    const vw = innerWidth, vh = innerHeight, S = data.scale;
    // same size relative to the screen as in the clip; narrower on portrait screens so it fits
    const L = Math.min(S * vh / 1080, 0.92 * vw / (2 * TIP + 30));
    const cx = vw / 2, cy = vh / 2;
    const xStart = -(TIP * L + 40);
    return { vw, vh, L, cx, cy, xStart, exitDist: vw + TIP * L + 40 - cx };
  };

  const exitStart = () => {
    if (loadedAt === null) return Infinity;
    return Math.max(data.timing.enter + MIN_HOLD, loadedAt);
  };

  const sphereX = (t, lay) => {
    const { enter, exit } = data.timing;
    if (t < enter) return lay.xStart + (lay.cx - lay.xStart) * easeOutCubic(Math.max(t, 0) / enter);
    const t1 = exitStart();
    if (t < t1) return lay.cx;
    const u = Math.min((t - t1) / exit, 1);
    // small anticipation, then accelerate off to the right
    const back = u < 0.28 ? 30 * (lay.L / data.scale) * Math.sin(Math.PI * Math.min(u / 0.28, 1)) : 0;
    const e = u > 0.12 ? (u - 0.12) / 0.88 : 0;
    return lay.cx - back + lay.exitDist * e ** 2.6;
  };

  const holdDrift = (t) => {
    const { holdDrift: v, driftRamp: D } = data.flow;
    const tau = t - data.timing.enter;
    if (tau <= 0) return 0;
    if (tau < D) { const u = tau / D; return v * D * (u ** 3 - u ** 4 / 2); }
    return v * (D / 2 + tau - D);
  };

  const flowPhase = (t, x, lay) => {
    const revs = data.flow.enterRevs;
    const perPx = revs / (lay.cx - lay.xStart);
    const base = t < exitStart() ? (x - lay.xStart) * perPx : revs + (x - lay.cx) * perPx;
    return base + holdDrift(t);
  };

  // ---- drawing ---------------------------------------------------------------------------------
  const draw = (t) => {
    const lay = layout();
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(lay.vw * dpr), h = Math.round(lay.vh * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, lay.vw, lay.vh);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const L = lay.L, x = sphereX(t, lay), cy = lay.cy;
    const s = data.sphere;
    ctx.drawImage(sphereImg, x + s.x * L, cy + s.y * L, s.w * L, s.h * L);

    const f = data.flow, R = data.R;
    const ph = flowPhase(t, x, lay);
    const frac = ph - Math.floor(ph);
    for (const d of data.dots) {
      const [sx, sy, dw, dh, u0, rho0, p1, p2, f1, f2] = d;
      let u = u0 - f.dir * frac + f.wobbleU * Math.sin(TAU * f1 * t + p1);
      u -= Math.floor(u);
      const th = interp(u, f.cdf, f.edges);
      const rho = rho0 + f.wobbleRho * Math.sin(TAU * f2 * t + p2);
      const r = R + rho * (rout(th) - R);
      const px = x + r * Math.cos(th) * L, py = cy + r * Math.sin(th) * L;
      ctx.drawImage(dotsImg, sx, sy, dw, dh, px - dw * L / 2, py - dh * L / 2, dw * L, dh * L);
    }
  };

  const frame = () => {
    if (finished) return;
    const t = (performance.now() - t0) / 1000;
    draw(t);
    if (t >= exitStart() + data.timing.exit + data.timing.tail) finish();
    else requestAnimationFrame(frame);
  };

  // ---- start -----------------------------------------------------------------------------------
  const loadImage = (src) => new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src;
  });

  Promise.all([
    fetch(BASE + "intro.json").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
    loadImage(BASE + "sphere.png"),
    loadImage(BASE + "dots.png"),
  ]).then(([json, sph, dots]) => {
    data = json; sphereImg = sph; dotsImg = dots;
    if (finished) return;
    if (still) {
      // no motion: the logo at rest in the middle until the page is ready
      const show = () => !finished && draw(data.timing.enter);
      show();
      addEventListener("resize", show);
      return;
    }
    t0 = performance.now();
    if (pageLoaded) loadedAt = 0;
    requestAnimationFrame(frame);
  }).catch(() => {
    failed = true;
    if (pageLoaded) finish();
  });
})();
