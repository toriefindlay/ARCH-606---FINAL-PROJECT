// RULES (cost savings, hour by hour): pure functions, no DOM and no three.js. Goes through the site's year of hourly weather and works out what the wind
// tunnels save against air conditioning.
//
// The building (step 4 of the cooling plan): one thermal zone, the ISO 13790 hourly "5R1C" model (a resistance-capacitance network: air, surfaces, a
// thermal mass, the outside), with walls by orientation, windows, roof and floor measured from the massing, sun from the hourly radiation, and heat from
// people, lights and equipment on a schedule. It is run twice over the year:
//   - the reference: sealed, air-conditioned to the setpoint on working hours. Its cooling need is the bill.
//   - the tunnel building, with no air conditioning: the tunnels open when outside air can cool it (at night too, which cools the thermal mass) or when
//     the breeze can keep people comfortable. Its indoor temperature is judged against ASHRAE 55's adaptive comfort limit, raised by the air speed
//     people feel on each floor. On each working hour, the reference's cooling is saved for the part of the floor that is comfortable this way.
//
// Humidity and night cooling (step 5): the reference also pays to dry the air (the moisture of the fresh air and of people); the tunnel building's
// humidity follows the outside air's, and a working hour too humid inside saves nothing. The tunnels also open at night when outside is cooler, which
// cools the thermal mass for the next day; running the year again with them shut at night measures what that is worth.
//
// Checking (step 6): the cooling need and the airflow can be scaled by factors found by comparing with a full simulation (calib), and every hour can be
// exported (record) for that comparison. See VALIDATION.md and tests/hourly-checks.html.
//
// The airflow (step 3): the 10 m wind is brought to each floor's height with the ASHRAE wind profile for the site's terrain; the tunnels' wind-driven
// flow is the potential flow, capped by an estimate from the pressure difference across the openings; and air rising through tunnels that link floors
// (the stack effect) adds to it, combined as sqrt(wind^2 + stack^2).
//
// Every number here is an assumption, listed in the panel.

export const HOURLY = {
  setpoint: 26, // °C: the reference's cooling setpoint (working hours)
  minDelta: 1, // K: outside air is let in to cool once it is at least this much cooler than inside
  ventMinIndoor: 20, // °C: ...and only while inside is warmer than this (no overcooling at night)
  rho: 1.2, // kg/m3, air
  cp: 1005, // J/(kg K), air
  cd: 0.6, // discharge coefficient of the openings
  occupied: [8, 18], // local solar hours when people are in
  setRH: 0.5, // the reference keeps the air at this relative humidity at the setpoint (about 0.0105 kg of water per kg of dry air at 26 °C)
  humidMax: 0.012, // kg/kg: above this humidity inside (a dew point of about 17 °C) people need the air dried, so no air conditioning is saved
  hfg: 2.45e6, // J/kg: heat to condense water out of the air
};

// Humidity ratio (kg of water per kg of dry air) at sea-level pressure from the dew point (°C), by the Magnus formula for the vapour pressure.
const vapour = (t) => 610.94 * Math.exp((17.625 * t) / (t + 243.04)); // Pa, saturated over water
export const humidityRatio = (dewPoint) => { const p = vapour(dewPoint); return (0.622 * p) / (101325 - p); };
// ...and from a temperature and relative humidity (0 to 1).
export const humidityRatioAt = (t, rh) => { const p = rh * vapour(t); return (0.622 * p) / (101325 - p); };

// The building fabric and its use (a typical modern office).
export const ENVELOPE = {
  wwr: 0.4, // window share of the walls
  uWall: 0.35, uWin: 1.8, uRoof: 0.25, uGround: 0.3, // W/(m2 K)
  groundFactor: 0.5, // the ground is milder than the air: the floor's loss counts at half
  g: 0.4, // solar heat let through the glass (frame included)
  shade: 0.7, // what blinds and reveals leave of the sun on the glass
  absorb: 0.6, rse: 0.04, // sun absorbed on opaque walls and roof, and their outer surface resistance (m2 K/W)
  groundRefl: 0.2, // albedo of the ground, for the sun reflected onto walls
  gainsOn: 20, gainsOff: 2, // W/m2 of floor from people, lights and equipment, in and out of working hours
  latentOn: 4, // W/m2 of floor on working hours: the moisture people give off (as the heat to condense it)
  freshAir: 0.0005, // m3/s per m2 of floor on working hours (about 0.5 l/s/m2)
  infiltration: 0.2, // air changes an hour through the fabric
  cm: 165000, // J/K per m2 of floor: thermal mass (ISO 13790 "medium")
};

// ASHRAE Fundamentals wind profile: U(z) = U_met (delta_met / z_met)^a_met (z / delta)^a, with the reanalysis taken as a 10 m reading in open country.
export const TERRAIN = [
  { name: "city centre", cover: 0.3, a: 0.33, delta: 460 },
  { name: "urban or suburban", cover: 0.1, a: 0.22, delta: 370 },
  { name: "open country", cover: 0, a: 0.14, delta: 270 },
];
export const terrainOf = (cover) => TERRAIN.find((t) => cover >= t.cover) ?? TERRAIN[TERRAIN.length - 1];
export const heightFactor = (z, terrain) => Math.pow(270 / 10, 0.14) * Math.pow(Math.max(2, z) / terrain.delta, terrain.a);

// ASHRAE 55 adaptive model: the upper limit of the 80% acceptability band for a prevailing mean outdoor temperature (valid 10 to 33.5 °C; clamped).
export const adaptiveUpper = (tpma) => 0.31 * Math.min(33.5, Math.max(10, tpma)) + 17.8 + 3.5;

// ASHRAE 55: how much higher the upper limit goes with the average air speed people feel (m/s -> K), for operative temperatures above 25 °C.
export const AIR_SPEED_BONUS = [[0.3, 0], [0.6, 1.2], [0.9, 1.8], [1.2, 2.2]];
const MAX_BONUS = AIR_SPEED_BONUS[AIR_SPEED_BONUS.length - 1][1];

// The air speed (m/s) needed to stay comfortable `dT` kelvin above the still-air limit: 0 if not above it, Infinity if no breeze allowed for will do.
export function requiredSpeed(dT) {
  if (dT <= 0) return 0;
  const t = AIR_SPEED_BONUS;
  if (dT > MAX_BONUS) return Infinity;
  for (let i = 1; i < t.length; i++) {
    const [v0, b0] = t[i - 1], [v1, b1] = t[i];
    if (dT <= b1) return v0 + ((dT - b0) / (b1 - b0)) * (v1 - v0);
  }
  return Infinity;
}

// The prevailing mean outdoor temperature for every day: the mean of the 7 days before it (wrapping round the year for the first week).
export function prevailingMeans(temp) {
  const days = Math.floor(temp.length / 24);
  const daily = new Float64Array(days);
  for (let d = 0; d < days; d++) {
    let s = 0, n = 0;
    for (let h = 0; h < 24; h++) { const t = temp[d * 24 + h]; if (t != null) { s += t; n++; } }
    daily[d] = n ? s / n : NaN;
  }
  const out = new Float64Array(days);
  for (let d = 0; d < days; d++) {
    let s = 0, n = 0;
    for (let k = 1; k <= 7; k++) { const v = daily[(d - k + days) % days]; if (!Number.isNaN(v)) { s += v; n++; } }
    out[d] = n ? s / n : 20;
  }
  return out;
}

// The share of a storey's floor (floorAir() of one storey) where the relative air speed is at least `rel`.
export function shareAtLeast(f, rel) {
  if (!f.total) return 0;
  if (rel <= 0) return 1;
  let lo = 0, hi = f.vals.length; // first index whose value is below rel
  while (lo < hi) { const m = (lo + hi) >> 1; if (f.vals[m] >= rel) lo = m + 1; else hi = m; }
  return lo ? f.cum[lo - 1] / f.total : 0;
}

/* ---------- the tunnels' airflow ---------- */

// The tube networks that are joined to each other, and their openings: [{ openings: [{ node, area, edge }] }]. nodes, edges: network().
function components(nodes, edges) {
  const id = new Map(nodes.map((n, i) => [n, i])), parent = nodes.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (const e of edges) parent[find(id.get(e.a))] = find(id.get(e.b));
  const groups = new Map();
  edges.forEach((e, ei) => {
    const w = e.a.wall ? e.a : e.b.wall ? e.b : null;
    if (!w) return;
    const root = find(id.get(w));
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push({ node: w, area: Math.PI * e.r * e.r, edge: ei });
  });
  return [...groups.values()].map((openings) => ({ openings }));
}

// Two groups of openings in series: the effective area of air passing in through one and out through the other.
const series = (a, b) => (a > 0 && b > 0 ? 1 / Math.sqrt(1 / (a * a) + 1 / (b * b)) : 0);

// The wind-driven airflow for one wind (m3/s for each m/s of wind at the openings' height), from a potential-flow solve (speeds: tubeSpeeds()) and
// checked against the pressure on the openings (cpOf(node): wallCp() for that wind).
//   potential: half the sum over the openings of area x air speed (as much goes out as comes in), times the discharge coefficient;
//   orifice: for every joined network, cd x the effective area of its windward and leeward openings in series x sqrt(their pressure difference).
// Returns { perStorey (the potential flow's, scaled down to the orifice estimate where that is lower), potential, orifice }.
export function windAirflow({ nodes, edges, speeds, cpOf, storeyOf, storeys, a = HOURLY }) {
  const perStorey = new Float64Array(storeys);
  let potential = 0, orifice = 0;
  for (const { openings } of components(nodes, edges)) {
    const withCp = openings.map((o) => ({ ...o, cp: cpOf(o.node) })).filter((o) => o.cp != null);
    for (const o of openings) {
      const q = (a.cd * o.area * (speeds[o.edge] ?? 0)) / 2;
      potential += q;
      perStorey[storeyOf(o.node.y)] += q;
    }
    if (withCp.length < 2) continue;
    const mean = withCp.reduce((s, o) => s + o.cp * o.area, 0) / withCp.reduce((s, o) => s + o.area, 0);
    const inlet = withCp.filter((o) => o.cp >= mean), outlet = withCp.filter((o) => o.cp < mean);
    const ain = inlet.reduce((s, o) => s + o.area, 0), aout = outlet.reduce((s, o) => s + o.area, 0);
    if (!ain || !aout) continue;
    const cpIn = inlet.reduce((s, o) => s + o.cp * o.area, 0) / ain, cpOut = outlet.reduce((s, o) => s + o.cp * o.area, 0) / aout;
    orifice += a.cd * series(ain, aout) * Math.sqrt(Math.max(0, cpIn - cpOut));
  }
  const scale = potential > 0 ? Math.min(1, orifice / potential) : 0;
  for (let s = 0; s < storeys; s++) perStorey[s] *= scale;
  return { perStorey, potential, orifice };
}

// The paths warm air can rise through: every joined network with openings at different heights, as { aeff, dh } (the effective area of its lower and
// upper openings in series, and the height between them).
export function stackPaths(nodes, edges) {
  const out = [];
  for (const { openings } of components(nodes, edges)) {
    if (openings.length < 2) continue;
    const mean = openings.reduce((s, o) => s + o.node.y, 0) / openings.length;
    const low = openings.filter((o) => o.node.y < mean - 0.5), high = openings.filter((o) => o.node.y > mean + 0.5);
    if (!low.length || !high.length) continue;
    const yLow = low.reduce((s, o) => s + o.node.y, 0) / low.length, yHigh = high.reduce((s, o) => s + o.node.y, 0) / high.length;
    const aeff = series(low.reduce((s, o) => s + o.area, 0), high.reduce((s, o) => s + o.area, 0));
    if (yHigh - yLow >= 1 && aeff > 0) out.push({ aeff, dh: yHigh - yLow });
  }
  return out;
}

// The stack flow (m3/s) through those paths with the inside at tin and the outside at tout (°C): cd A sqrt(2 g dH (tin - tout) / Tin).
export function stackFlow(paths, tin, tout, a = HOURLY) {
  const dT = tin - tout;
  if (dT <= 0) return 0;
  let q = 0;
  for (const p of paths) q += a.cd * p.aeff * Math.sqrt((2 * 9.81 * p.dh * dT) / (tin + 273.15));
  return q;
}

/* ---------- the building ---------- */

// The building's fabric from its height map (heightAt(x, z), over box { x0, x1, z0, z1 }), in 1 m cells, one storey at a time: floor area, footprint,
// roof, and walls by the way they face (N, E, S, W; world x = east, z = south). Walls turned to the grid are counted as steps, so a little too long.
export function envelopeOf(heightAt, box, storey, storeys) {
  const nx = Math.ceil(box.x1 - box.x0), nz = Math.ceil(box.z1 - box.z0);
  const h = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) h[j * nx + i] = heightAt(box.x0 + i + 0.5, box.z0 + j + 0.5);
  const env = { floorArea: 0, footprint: 0, roof: 0, walls: { N: 0, E: 0, S: 0, W: 0 }, volume: 0 };
  for (let s = 0; s < storeys; s++) {
    const lvl = (s + 0.5) * storey, up = (s + 1.5) * storey;
    const inAt = (i, j) => i >= 0 && j >= 0 && i < nx && j < nz && h[j * nx + i] >= lvl;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      if (!inAt(i, j)) continue;
      env.floorArea += 1;
      if (s === 0) env.footprint += 1;
      if (!(s + 1 < storeys && h[j * nx + i] >= up)) env.roof += 1;
      if (!inAt(i + 1, j)) env.walls.E += storey;
      if (!inAt(i - 1, j)) env.walls.W += storey;
      if (!inAt(i, j + 1)) env.walls.S += storey;
      if (!inAt(i, j - 1)) env.walls.N += storey;
    }
  }
  env.volume = env.floorArea * storey;
  return env;
}

const RAD = Math.PI / 180;
const FACING = { N: 0, E: 90, S: 180, W: 270 }; // azimuth of each wall's outward normal, degrees clockwise from north

// The sun (same geometry as site/sun.js): altitude and azimuth (from north, clockwise) in radians.
function sunAt(lat, doy, solarHour) {
  const decl = 23.44 * RAD * Math.sin((2 * Math.PI * (284 + doy)) / 365);
  const H = (solarHour - 12) * 15 * RAD, phi = lat * RAD;
  const alt = Math.asin(Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(H));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(decl) * Math.cos(phi)) + Math.PI;
  return { alt, az };
}

// The 5R1C zone (ISO 13790 annex C) for a fabric from envelopeOf().
function zoneOf(env, E) {
  const Af = env.floorArea, Am = 2.5 * Af, At = 4.5 * Af;
  const wallTotal = env.walls.N + env.walls.E + env.walls.S + env.walls.W;
  const Awin = E.wwr * wallTotal, Aop = wallTotal - Awin;
  const Htrop = E.uWall * Aop + E.uRoof * env.roof + E.uGround * E.groundFactor * env.footprint;
  const Htrms = 9.1 * Am;
  return {
    Af, Am, At, Cm: E.cm * Af, Awin, Aop, wallTotal,
    Htrw: E.uWin * Awin, Htris: 3.45 * At, Htrms,
    Htrem: Htrms > Htrop * 1.01 ? (Htrop * Htrms) / (Htrms - Htrop) : 1e6,
  };
}

// One hour of the zone: the mass temperature it starts from, the outside, the gains (W), the ventilation (W/K) and the cooling (W, negative).
function step(z, tmPrev, te, phiInt, phiSol, hve, phiHC) {
  const share = 0.5 * phiInt + phiSol;
  const phiIa = 0.5 * phiInt, phiM = (z.Am / z.At) * share, phiSt = (1 - z.Am / z.At - z.Htrw / (9.1 * z.At)) * share;
  const h1 = 1 / (1 / hve + 1 / z.Htris), h2 = h1 + z.Htrw, h3 = 1 / (1 / h2 + 1 / z.Htrms);
  const phiMtot = phiM + z.Htrem * te + (h3 * (phiSt + z.Htrw * te + h1 * ((phiIa + phiHC) / hve + te))) / h2;
  const c = z.Cm / 3600, hh = 0.5 * (h3 + z.Htrem);
  const tmT = (tmPrev * (c - hh) + phiMtot) / (c + hh);
  const tm = 0.5 * (tmT + tmPrev);
  const ts = (z.Htrms * tm + phiSt + z.Htrw * te + h1 * (te + (phiIa + phiHC) / hve)) / (z.Htrms + z.Htrw + h1);
  const tair = (z.Htris * ts + hve * te + phiIa + phiHC) / (z.Htris + hve);
  return { tmT, tair, top: 0.3 * tair + 0.7 * ts };
}

// One hour with cooling to `set` if it is needed (ISO 13790 C.4: two trial steps give the cooling that holds the air at the setpoint).
function cooledStep(z, tmPrev, te, phiInt, phiSol, hve, set) {
  const s0 = step(z, tmPrev, te, phiInt, phiSol, hve, 0);
  if (s0.tair <= set) return { ...s0, need: 0 };
  const p10 = -10 * z.Af, s10 = step(z, tmPrev, te, phiInt, phiSol, hve, p10);
  const phi = (p10 * (set - s0.tair)) / (s10.tair - s0.tair);
  return { ...step(z, tmPrev, te, phiInt, phiSol, hve, phi), need: -phi };
}

/* ---------- the year ---------- */

// weather: getHourlyWeather() ({ temp, speed, dir, ghi, dhi, dni }); lat, lon: the site; env: envelopeOf();
// dirs: for each of the 8 directions the wind comes FROM (0, 45, ... 315 degrees): { perStorey (windAirflow), floors (floorAir per storey) };
// stack: stackPaths(); heights: per storey, the wind at its height over the 10 m reading (heightFactor).
// Returns, in kWh of cooling a year: load (the reference's), vent (saved on hours the tunnel building is comfortable without any breeze), breeze (saved
// thanks to the air speed), saved (both); peak (W, the reference's largest hour); open (hours a year the tunnels are open); flow (their mean airflow
// when open, m3/s); and per storey { occupied, still, breeze, cold }: working hours, those comfortable without air conditioning in still air, the
// share-weighted hours the breeze adds, and those too cold (heating is not modelled).
//   nightVent: false keeps the tunnels shut outside working hours (to measure what cooling the structure at night is worth);
//   calib: { need, air }: multipliers on the cooling the building needs and on the tunnels' airflow, set after checking against another tool (step 6);
//   record: true also returns `hours`, one row an hour (see HOUR_COLUMNS), for export.
// Also returns sensible and latent (kWh, the reference's cooling split into heat and moisture) and per storey `humid`: working hours too humid.
export const HOUR_COLUMNS = ["hour", "local_solar_hour", "outside_C", "dew_point_C", "wind_10m_ms", "wind_from_deg", "ghi_Wm2", "dni_Wm2", "dhi_Wm2",
  "ref_sensible_W", "ref_latent_W", "tunnels_open", "tunnel_air_m3s", "free_air_C", "free_operative_C", "free_humidity_kgkg", "comfort_limit_C", "comfortable_share", "saved_kWh"];

export function simulateYear({ weather, lat, lon, env, dirs, stack, heights, nightVent = true, calib = { need: 1, air: 1 }, record = false, a = HOURLY, E = ENVELOPE }) {
  const { temp, speed, dir } = weather;
  const ghi = weather.ghi ?? [], dhi = weather.dhi ?? [], dni = weather.dni ?? [], dew = weather.dew ?? [];
  const n = temp.length, tpma = prevailingMeans(temp);
  const z = zoneOf(env, E);
  const storeys = dirs[0].floors.length;
  const weights = dirs[0].floors.map((f) => f.total), wsum = weights.reduce((s, w) => s + w, 0) || 1;
  const shift = lon / 15; // hours: local solar time = GMT + longitude / 15
  const qInf = (E.infiltration * env.volume) / 3600, qFresh = E.freshAir * z.Af; // m3/s
  const hInf = a.rho * a.cp * qInf, hFresh = a.rho * a.cp * qFresh;
  const wSet = humidityRatioAt(a.setpoint, a.setRH), moisture = (E.latentOn * z.Af) / a.hfg; // kg/s of water from people on working hours
  const kNeed = calib.need ?? 1, kAir = calib.air ?? 1;
  const firstT = temp.find((t) => t != null) ?? 20;
  let tmRef = firstT + 2, tmFree = firstT + 2, tairFree = firstT + 2, tePrev = firstT;
  let out = null;

  for (let pass = 0; pass < 2; pass++) { // (the first pass only warms the building up to a realistic start)
    out = {
      load: 0, sensible: 0, latent: 0, vent: 0, breeze: 0, saved: 0, peak: 0, open: 0, openNight: 0, flow: 0,
      comfort: Array.from({ length: storeys }, () => ({ occupied: 0, still: 0, breeze: 0, cold: 0, humid: 0 })),
      hours: record && pass === 1 ? [] : null,
    };
    for (let i = 0; i < n; i++) {
      const te = temp[i] ?? tePrev;
      tePrev = te;
      const U = speed[i] ?? 0, from = dir[i] ?? 0;
      const local = ((((i % 24) + shift) % 24) + 24) % 24;
      const occ = local >= a.occupied[0] && local < a.occupied[1];
      const wOut = dew[i] != null ? humidityRatio(dew[i]) : null; // (no humidity data: humidity is left out)

      // sun: radiation is the mean of the hour before the time stamp, so the sun is placed at the middle of that hour
      let phiSol = 0;
      const G = ghi[i] ?? 0;
      if (G > 0) {
        const s = sunAt(lat, Math.floor(i / 24) + 1, (((local - 0.5) % 24) + 24) % 24);
        const Db = dni[i] ?? 0, Dd = dhi[i] ?? G;
        for (const side of ["N", "E", "S", "W"]) {
          const area = env.walls[side];
          if (!area) continue;
          const cosI = Math.max(0, Math.cos(s.alt) * Math.cos(s.az - FACING[side] * RAD));
          const I = Db * cosI + Dd * 0.5 + G * E.groundRefl * 0.5; // W/m2 on the wall
          phiSol += E.wwr * area * E.g * E.shade * I + E.absorb * E.rse * E.uWall * (1 - E.wwr) * area * I;
        }
        phiSol += E.absorb * E.rse * E.uRoof * env.roof * G;
      }
      const phiInt = z.Af * (occ ? E.gainsOn : E.gainsOff);

      // the reference: sealed, cooled to the setpoint on working hours, and dried: the moisture brought in by the fresh air and leaks
      // (above the setpoint's humidity) and given off by people is condensed out by the air conditioning
      const ref = cooledStep(z, tmRef, te, phiInt, phiSol, hInf + (occ ? hFresh : 0), occ ? a.setpoint : 999);
      tmRef = ref.tmT;
      const latentW = occ ? Math.max(0, a.rho * (qInf + qFresh) * a.hfg * ((wOut ?? wSet) - wSet)) + E.latentOn * z.Af : 0;
      const needW = (ref.need + latentW) * kNeed;
      const needKWh = needW / 1000;
      out.load += needKWh;
      out.sensible += (ref.need * kNeed) / 1000;
      out.latent += (latentW * kNeed) / 1000;
      out.peak = Math.max(out.peak, needW);

      // the tunnel building, no air conditioning: are the tunnels open this hour, and how much air do they pass?
      const upper = adaptiveUpper(tpma[Math.floor(i / 24)] ?? 20);
      const coolUseful = (occ || nightVent) && te < tairFree - a.minDelta && tairFree > a.ventMinIndoor;
      const breezeUseful = occ && te <= upper + MAX_BONUS;
      const open = coolUseful || breezeUseful;
      const x = (((from % 360) + 360) % 360) / 45, i0 = Math.floor(x) % 8, i1 = (i0 + 1) % 8, f = x - Math.floor(x);
      let Q = 0;
      if (open) {
        let qw = 0;
        for (let s = 0; s < storeys; s++) qw += U * heights[s] * (dirs[i0].perStorey[s] * (1 - f) + dirs[i1].perStorey[s] * f);
        Q = Math.hypot(qw, stackFlow(stack, tairFree, te, a)) * kAir;
        out.open++;
        if (!occ) out.openNight++;
        out.flow += Q;
      }
      const qAll = qInf + (occ ? qFresh : 0) + Q; // m3/s of outside air through the building this hour
      const free = step(z, tmFree, te, phiInt, phiSol, a.rho * a.cp * qAll, 0);
      tmFree = free.tmT;
      tairFree = free.tair;
      // the humidity inside: the outside air's, plus what people give off, carried away by the air passing through
      const wIn = wOut == null ? null : wOut + (occ ? moisture : 0) / (a.rho * qAll);

      let comfortable = 0; // area-weighted share of the floor that needs no air conditioning
      if (occ) {
        const humid = wIn != null && wIn > a.humidMax; // too humid: the air conditioning is needed to dry the air, whatever the temperature
        const dT = free.top - upper, cold = free.top < upper - 7; // (the 80% band is 7 K wide: below it, it is heating that is wanted)
        const need = dT <= 0 ? 0 : free.top > 25 ? requiredSpeed(dT) : Infinity;
        for (let s = 0; s < storeys; s++) {
          const c = out.comfort[s];
          c.occupied++;
          let share = 0;
          if (humid) c.humid++;
          else if (need === 0) { share = 1; if (cold) c.cold++; else c.still++; }
          else if (open && need < Infinity && U * heights[s] * kAir > 0.1) {
            const rel = need / (U * heights[s] * kAir);
            share = shareAtLeast(dirs[i0].floors[s], rel) * (1 - f) + shareAtLeast(dirs[i1].floors[s], rel) * f;
            c.breeze += share;
          }
          comfortable += (share * weights[s]) / wsum;
        }
        const savedKWh = needKWh * comfortable;
        out.saved += savedKWh;
        if (need === 0) out.vent += savedKWh; else out.breeze += savedKWh;
      }
      if (out.hours) {
        out.hours.push([i, +local.toFixed(2), +te.toFixed(2), dew[i] ?? "", U, from, G, dni[i] ?? "", dhi[i] ?? "", Math.round(ref.need * kNeed), Math.round(latentW * kNeed), open ? 1 : 0,
          +Q.toFixed(3), +free.tair.toFixed(2), +free.top.toFixed(2), wIn == null ? "" : +wIn.toFixed(5), +upper.toFixed(2), +comfortable.toFixed(3), +(needKWh * comfortable).toFixed(3)]);
      }
    }
  }
  out.flow = out.open ? out.flow / out.open : 0;
  out.zone = { walls: z.wallTotal, windows: z.Awin, roof: env.roof, floor: z.Af };
  return out;
}
