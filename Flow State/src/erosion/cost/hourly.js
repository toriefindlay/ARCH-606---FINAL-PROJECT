// RULES (cost savings, hour by hour): pure functions, no DOM and no three.js. Goes through the site's year of hourly weather and works out, for each hour,
// how much of the building's cooling the wind tunnels can do, in two ways:
//
//  1. Cool outside air. When it is cooler outside than the cooling setpoint, the air the wind drives through the tunnels carries heat out:
//     heat = rho * cp * airflow * (setpoint - outside temperature), up to what the building needs cooled that hour.
//  2. A breeze people can feel. On warm hours, moving air lets people stay comfortable at higher temperatures (ASHRAE 55's adaptive comfort model and
//     its allowance for elevated air speed). Where a floor's air moves fast enough, nobody there needs air conditioning that hour.
//
// The airflow comes from potential-flow solves for 8 wind directions on the finished tunnels (index.js); each hour uses the two directions either
// side of its own wind, in proportion. Every number here is an assumption, listed in the panel.

export const HOURLY = {
  setpoint: 26, // °C: the cooling setpoint; outside air at least `minDelta` cooler than this is used to cool
  minDelta: 1, // K
  rho: 1.2, // kg/m3, air
  cp: 1005, // J/(kg K), air
  cd: 0.6, // discharge coefficient of the openings: potential flow has no friction or contraction, so real openings pass about this share of it
  gainRise: 1.0, // K: how much warmer it is inside than outside on a ventilated hour (people, lights, equipment)
  occupied: [8, 18], // local solar hours when people are in (for the comfort hours)
};

// ASHRAE 55 adaptive model: the upper limit of the 80% acceptability band for a prevailing mean outdoor temperature (valid 10 to 33.5 °C; clamped).
export const adaptiveUpper = (tpma) => 0.31 * Math.min(33.5, Math.max(10, tpma)) + 17.8 + 3.5;

// ASHRAE 55: how much higher the upper limit goes with the average air speed people feel (m/s -> K), for operative temperatures above 25 °C.
export const AIR_SPEED_BONUS = [[0.3, 0], [0.6, 1.2], [0.9, 1.8], [1.2, 2.2]];

// The air speed (m/s) needed to stay comfortable `dT` kelvin above the still-air limit: 0 if not above it, Infinity if no breeze allowed for will do.
export function requiredSpeed(dT) {
  if (dT <= 0) return 0;
  const t = AIR_SPEED_BONUS;
  if (dT > t[t.length - 1][1]) return Infinity;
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

// The airflow (m3/s for each m/s of open wind) through the tunnels for one wind: half the sum over the openings of area x air speed (as much air goes
// out as comes in), times the discharge coefficient. edges: network().edges; speeds: tubeSpeeds() for that wind.
export function airflowPerWind(edges, speeds, a = HOURLY) {
  let sum = 0;
  edges.forEach((e, i) => { if (e.a.wall || e.b.wall) sum += Math.PI * e.r * e.r * (speeds[i] ?? 0); });
  return (a.cd * sum) / 2;
}

// The year, hour by hour.
//   weather: getHourlyWeather() ({ temp, speed, dir }), lon: the site's longitude (for local solar time),
//   area: m2 of floor, load: { intercept, perCdh, base } (the cooling the building asks for, as in rules.js, spread over the hours),
//   dirs: for each of the 8 directions the wind comes FROM (0, 45, ... 315 degrees): { flow (airflowPerWind), floors (floorAir per storey) }.
// Returns { load, vent, breeze, saved } in kWh of cooling a year (saved = vent + breeze, never more than load; each hour counts towards the one
// that does more that hour), and per storey
// { occupied, base, tunnels }: the working hours of the year, and how many of them are comfortable without air conditioning without the tunnels'
// breeze and with it.
export function simulateYear({ weather, lon, area, load, dirs, a = HOURLY }) {
  const { temp, speed, dir } = weather;
  const n = temp.length, tpma = prevailingMeans(temp);
  const storeys = dirs[0].floors.length;
  const weights = dirs[0].floors.map((f) => f.total), wsum = weights.reduce((s, w) => s + w, 0) || 1;
  const comfort = Array.from({ length: storeys }, () => ({ occupied: 0, base: 0, tunnels: 0 }));
  const shift = lon / 15; // hours: local solar time = GMT + longitude / 15
  let total = 0, vent = 0, breeze = 0, saved = 0;
  const fr = new Float64Array(storeys);

  for (let i = 0; i < n; i++) {
    const T = temp[i];
    if (T == null) continue;
    const U = speed[i] ?? 0, from = dir[i] ?? 0;
    const L = area * (load.intercept / 8760 + load.perCdh * Math.max(0, T - load.base)); // kWh of cooling asked for this hour
    total += L;

    // the two solved directions either side of this hour's wind
    const x = (((from % 360) + 360) % 360) / 45, i0 = Math.floor(x) % 8, i1 = (i0 + 1) % 8, f = x - Math.floor(x);
    const d0 = dirs[i0], d1 = dirs[i1];

    // 1. cool outside air through the tunnels
    let ventKWh = 0;
    if (T <= a.setpoint - a.minDelta && U > 0) {
      const Q = U * (d0.flow * (1 - f) + d1.flow * f); // m3/s
      ventKWh = Math.min(L, (a.rho * a.cp * Q * (a.setpoint - T)) / 1000); // W for an hour -> Wh; /1000 -> kWh
    }

    // 2. the breeze, on working hours
    let breezeShare = 0;
    const local = (((i % 24) + shift) % 24 + 24) % 24;
    if (local >= a.occupied[0] && local < a.occupied[1]) {
      const Top = T + a.gainRise, dT = Top - adaptiveUpper(tpma[Math.floor(i / 24)] ?? 20);
      const need = Top > 25 ? requiredSpeed(dT) : dT > 0 ? Infinity : 0;
      for (let s = 0; s < storeys; s++) {
        let share;
        if (need === 0) share = 1;
        else if (need === Infinity || U < 0.1) share = 0;
        else share = shareAtLeast(d0.floors[s], need / U) * (1 - f) + shareAtLeast(d1.floors[s], need / U) * f;
        fr[s] = share;
        const c = comfort[s];
        c.occupied++;
        if (need === 0) c.base++;
        c.tunnels += share;
      }
      if (need > 0 && need < Infinity) {
        for (let s = 0; s < storeys; s++) breezeShare += (fr[s] * weights[s]) / wsum;
      }
    }

    // (the same hour's cooling is not counted twice: the hour goes to whichever does more, so vent + breeze = saved)
    const breezeKWh = L * breezeShare;
    if (ventKWh >= breezeKWh) vent += ventKWh; else breeze += breezeKWh;
    saved += Math.max(ventKWh, breezeKWh);
  }
  return { load: total, vent, breeze, saved, comfort };
}
