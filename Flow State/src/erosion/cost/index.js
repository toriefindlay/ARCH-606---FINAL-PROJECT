// Mounts the cost savings panel: once the wind tunnels are finished, works out what they save against air conditioning, hour by hour over the site's year
// of weather (hourly.js: an hourly thermal model of the building, the tunnels' airflow and the comfort of the breeze), and prices it with the electricity
// price of the site's region (rules.js). Read-only: it changes nothing in the model.
//
// The hourly estimate needs the airflow for every wind, not only the one the tunnels were grown for: once the tunnels are finished, the potential flow is
// solved on their voxels for 8 wind directions in turn (in the background, a few seconds each), and every tube's air speed, the air each floor feels and
// the pressure on every opening are read for each. That is done again only when the tunnels change.
import { $ } from "../../core/dom.js";
import { state } from "../../core/state.js";
import { onFrame } from "../../view/scene.js";
import { getFinishedTunnels } from "../exterior/index.js";
import { STOREY, REACH } from "../exterior/tunnels.js";
import { solveFlow } from "../exterior/voxelFlow.js";
import { requestWind, getCoolingHours, getHourlyWeather, downwind } from "../../site/wind.js";
import { compass } from "../../site/sun.js";
import { regionOf, estimate, ASSUMPTIONS } from "./rules.js";
import { HOURLY, ENVELOPE, terrainOf, heightFactor, windAirflow, stackPaths, stackFlow, envelopeOf, simulateYear } from "./hourly.js";
import { mountPanel, settings, show } from "./panel.js";

const DIRS = [0, 45, 90, 135, 180, 225, 270, 315]; // the winds solved for, by the direction they come from
const COVER_RADIUS = 150; // m round the pin within which the map's buildings set the terrain (how much they slow the wind)

let lastKey = "";
// the airflow for each wind: { key, dirs: [{ from, perStorey, potential, orifice, floors }], stack, done } for one finished network; `run`: the key being worked out
let air = null, run = "";
let built = null, builtKey = ""; // { env, terrain, cover, heights } for the current network and site
let year = null, yearKey = ""; // simulateYear() for the current network and weather

const money = (v, currency) => {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: v >= 100 ? 0 : 2 }).format(v); } catch { return `${currency} ${v.toFixed(0)}`; }
};
const num = (v, d = 0) => v.toLocaleString(undefined, { maximumFractionDigits: d });
const pct = (v) => `${(100 * v).toFixed(0)}%`;

// How much of the ground within COVER_RADIUS of the pin the map's buildings cover (0 to 1).
function buildingCover() {
  const r2 = COVER_RADIUS * COVER_RADIUS;
  let area = 0;
  for (const b of state.features?.buildings ?? []) {
    const pts = b.outer;
    if (!pts?.length) continue;
    let cx = 0, cy = 0, s = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      s += p.x * q.y - q.x * p.y;
      cx += p.x; cy += p.y;
    }
    if ((cx / pts.length) ** 2 + (cy / pts.length) ** 2 <= r2) area += Math.abs(s) / 2;
  }
  return Math.min(1, area / (Math.PI * r2));
}

// Solves the 8 winds one after another. Gives up quietly if the tunnels change meanwhile (the next frame starts again for the new ones).
async function solveWinds(t, key) {
  run = key;
  const { nodes, edges } = t.network(), storeys = t.storeys;
  const storeyOf = (y) => Math.max(0, Math.min(storeys - 1, Math.floor(y / STOREY)));
  air = { key, dirs: [], stack: stackPaths(nodes, edges), done: false };
  for (const from of DIRS) {
    const dir = downwind(from);
    const flow = await solveFlow(t.vox, { dir, maxIter: 300 });
    if (run !== key) return;
    const speeds = t.tubeSpeeds(flow);
    const wind = windAirflow({ nodes, edges, speeds, cpOf: (nd) => t.wallCp(nd, dir), storeyOf, storeys });
    air.dirs.push({ from, ...wind, floors: t.floorAir(speeds) });
    lastKey = ""; // (show the progress)
  }
  air.done = true;
  lastKey = "";
}

function frame() {
  const site = state.site, t = getFinishedTunnels();
  if (!site) { lastKey = ""; return show({ note: "Open a site and place a mass first." }); }
  if (!t) { lastKey = ""; run = ""; return show({ note: "Waiting for the wind tunnels to finish (turn them on under Passive cooling)." }); }
  requestWind();
  const climate = getCoolingHours(ASSUMPTIONS.base), weather = getHourlyWeather();
  if (!climate || !weather) { lastKey = ""; return show({ note: "Loading the site's weather…" }); }

  const netKey = `${t.id}|${t.version}|${t.vox.version}`;
  if (run !== netKey) solveWinds(t, netKey);
  const done = air?.key === netKey && air.done;
  const region = regionOf(site.lat, site.lon);
  const price = settings.price ?? region.price;
  const key = `${netKey}|${air?.dirs.length ?? 0}|${done}|${site.lat}|${site.lon}|${price}|${climate.year}`;
  if (key === lastKey) return;
  lastKey = key;

  if (!done) {
    const n = air?.key === netKey ? air.dirs.length : 0;
    return show({ note: `Working out the airflow through the tunnels for every wind: ${n} of ${DIRS.length} directions done (from ${compass(DIRS[Math.min(n, DIRS.length - 1)])} next)…`, price, currency: region.currency });
  }
  // (the building and the year are worked out when the tunnels change, not when only the price does)
  const bk = `${netKey}|${site.lat}|${site.lon}`;
  if (builtKey !== bk) {
    builtKey = bk;
    const cover = buildingCover(), terrain = terrainOf(cover);
    built = {
      env: envelopeOf(t.heightAt, t.massBox, STOREY, t.storeys),
      cover, terrain,
      heights: Array.from({ length: t.storeys }, (_, s) => heightFactor((s + 0.5) * STOREY, terrain)),
    };
  }
  const { env, cover, terrain, heights } = built;
  if (!env.floorArea) return show({ note: "The mass has no floor area to cool." });
  const yk = `${bk}|${climate.year}`;
  if (yearKey !== yk) {
    yearKey = yk;
    year = simulateYear({ weather, lat: site.lat, lon: site.lon, env, dirs: air.dirs, stack: air.stack, heights });
  }

  const r = estimate({ thermal: year.load, savedThermal: year.saved, price });
  const cur = region.currency, h = HOURLY, E = ENVELOPE, area = env.floorArea;
  const thermal = r.thermal || 1;
  // the airflow check, for the wind that drives the most air through the tunnels
  const main = air.dirs.reduce((best, d) => (d.potential > best.potential ? d : best), air.dirs[0]);
  const stack5 = stackFlow(air.stack, 26, 21);
  const noSun = !weather.ghi;

  const rows = [
    ["Site", `${site.lat.toFixed(2)}, ${site.lon.toFixed(2)}: ${region.name}, prices in ${cur}`],
    ["Building", `${num(area)} m² of floor on ${t.storeys} storeys; ${num(year.zone.walls)} m² of wall (${num(year.zone.windows)} m² of it glass), ${num(year.zone.roof)} m² of roof`],
    ["Climate", `${num(climate.hours)} hours a year above ${ASSUMPTIONS.base} °C (${climate.year}), mean ${climate.mean.toFixed(1)} °C`],
    ["Wind at the building", `${terrain.name} (buildings cover ${pct(cover)} of the ground within ${COVER_RADIUS} m): ×${heights[0].toFixed(2)} of the 10 m wind at floor 1, ×${heights[heights.length - 1].toFixed(2)} at floor ${heights.length}`],
    ["Airflow check", `wind from ${compass(main.from)}, per m/s: potential flow ${main.potential.toFixed(1)} m³/s, opening pressures ${main.orifice.toFixed(1)} m³/s${main.orifice < main.potential ? " (the lower is used)" : ""}; rising warm air ${stack5.toFixed(1)} m³/s at 5 K warmer inside`],
    ["Cooling needed", `${num(year.load)} kWh a year with air conditioning (${num(year.load / area, 1)} kWh/m², peak ${num(year.peak / 1000)} kW)`],
    ["Air-conditioning bill", `${num(r.electric)} kWh of electricity, ${money(r.bill, cur)} a year (${money(r.bill / area, cur)} per m²)`],
    ["Tunnels open", `${num(year.open)} hours a year, ${year.flow.toFixed(1)} m³/s of air on average`],
    ["Saved by cool outside air", `${pct(year.vent / thermal)} of the cooling (${num(year.vent)} kWh): working hours the building stays comfortable on the tunnels alone`],
    ["Saved by the breeze", `${pct(year.breeze / thermal)} (${num(year.breeze)} kWh): warm hours when the moving air keeps people comfortable`],
  ];
  const all = year.comfort.reduce((s, c) => ({ occupied: s.occupied + c.occupied, still: s.still + c.still, breeze: s.breeze + c.breeze, cold: s.cold + c.cold }), { occupied: 0, still: 0, breeze: 0, cold: 0 });
  const comfortLine = all.occupied
    ? `<div style="margin-top:6px"><b>Working hours comfortable without air conditioning</b>: ${pct((all.still + all.breeze) / all.occupied)} (${pct(all.breeze / all.occupied)} of them thanks to the breeze); ${pct(all.cold / all.occupied)} too cool, needing heating</div>` +
      `<details style="margin:2px 0 0"><summary style="cursor:pointer;font-size:12px">By floor</summary>` +
      year.comfort.map((c, s) => c.occupied ? `<div>Floor ${s + 1}: ${pct((c.still + c.breeze) / c.occupied)} (breeze ${pct(c.breeze / c.occupied)})</div>` : "").join("") +
      `</details>`
    : "";
  const html =
    rows.map(([k, v]) => `<div><b>${k}</b>: ${v}</div>`).join("") +
    comfortLine +
    `<div style="margin-top:6px;font-size:15px"><b>Saved each year: ${money(r.saved, cur)}</b> (${num(r.savedKWh)} kWh of electricity, ${pct(r.share)} of the bill)</div>` +
    r.totals.map((x) => `<div><b>Over ${x.years} years</b>: ${money(x.saved, cur)}</div>`).join("") +
    (noSun ? `<div class="note">No sunshine data for this site yet: reload the page to fetch it. Until then the sun is left out.</div>` : "");
  const a = ASSUMPTIONS;
  const assumptions =
    `<ul style="margin:4px 0 0 16px;padding:0">` +
    `<li>Worked out hour by hour over ${climate.year}'s weather: temperature, wind and sunshine from hourly reanalysis (regional, not measured on site).</li>` +
    `<li>Building: one thermal zone (ISO 13790 hourly model) with the walls, roof and floor measured from the massing, ${pct(E.wwr)} of the walls glazed. U-values (W/m²K): walls ${E.uWall}, windows ${E.uWin}, roof ${E.uRoof}, ground floor ${E.uGround}. Glass lets through ${E.g} of the sun, blinds ${pct(E.shade)} of that. Medium thermal mass.</li>` +
    `<li>Use: ${E.gainsOn} W/m² from people, lights and equipment ${h.occupied[0]}:00 to ${h.occupied[1]}:00 local solar time every day (${E.gainsOff} W/m² otherwise), fresh air ${E.freshAir * 1000} l/s per m² then, ${E.infiltration} air changes an hour of leakage.</li>` +
    `<li>Reference: sealed and air-conditioned to ${h.setpoint} °C on working hours. Its cooling, at ${a.cop} kWh of cooling per kWh of electricity, is the bill.</li>` +
    `<li>Tunnel building, no air conditioning: the tunnels open when outside air is at least ${h.minDelta} K cooler than inside (and inside is above ${h.ventMinIndoor} °C), at night too, so the structure is cooled for the next day; and on working hours when outside is no warmer than the breeze can make comfortable.</li>` +
    `<li>Comfort: ASHRAE 55's adaptive limit (80% acceptable, from the mean of the previous 7 days), raised by up to 2.2 K by the air speed people feel. That air speed fades from the tube's own speed beside it to nothing ${REACH} m away (further for wider tubes). A working hour saves the reference's cooling for the share of the floor that is comfortable.</li>` +
    `<li>Airflow: the potential flow solved for 8 wind directions (each hour uses the two either side of its wind), the openings passing ${h.cd} of it, capped by the flow the pressure difference across the openings can drive. Wind is brought to each floor's height with the ASHRAE profile for the terrain. Warm air rising through tunnels that link floors adds to it (combined as the square root of the sum of squares).</li>` +
    `<li>The electricity price is a rough typical commercial price for the region, taken to rise ${(100 * a.priceGrowth).toFixed(0)}% a year in the long totals; type your own above.</li>` +
    `<li>Not counted: humidity (in humid climates the savings are too high), heating, the cost of building the tunnels, fans, dampers, maintenance, the floor the tunnels take up, or shading by neighbouring buildings. Walls turned to the grid are measured as steps, so a little too long.</li></ul>`;
  show({ html, assumptions, currency: cur, price, note: "" });
}

export function mountCost() {
  mountPanel($("cost-panel"), { onPrice: () => { lastKey = ""; } });
  onFrame(frame);
}
