// Mounts the cost savings panel: once the wind tunnels are finished, works out what they save against air conditioning, hour by hour over the site's year
// of weather (hourly.js: an hourly thermal model of the building, the tunnels' airflow and the comfort of the breeze), and prices it with the electricity
// price of the site's region (rules.js). Read-only: it changes nothing in the model.
//
// The hourly estimate needs the airflow for every wind, not only the one the tunnels were grown for: once the tunnels are finished, the potential flow is
// solved on their voxels for 8 wind directions in turn (in the background, a few seconds each), and every tube's air speed, the air each floor feels and
// the pressure on every opening are read for each. That is done again only when the tunnels change.
import { $ } from "../../core/dom.js?v=16";
import { state } from "../../core/state.js?v=16";
import { on } from "../../core/events.js?v=16";
import { registerPersist } from "../../core/persist.js?v=16";
import { onFrame } from "../../view/scene.js?v=20";
import { getFinishedTunnels } from "../exterior/index.js?v=28";
import { STOREY, REACH } from "../exterior/tunnels.js?v=16";
import { solveFlow } from "../exterior/voxelFlow.js?v=16";
import { requestWind, getCoolingHours, getHourlyWeather, downwind } from "../../site/wind.js?v=23";
import { compass } from "../../site/sun.js?v=20";
import { regionOf, estimate, ASSUMPTIONS } from "./rules.js?v=16";
import { HOURLY, ENVELOPE, HOUR_COLUMNS, terrainOf, heightFactor, windAirflow, stackPaths, stackFlow, envelopeOf, simulateYear } from "./hourly.js?v=16";
import { mountPanel, settings, show, syncCalib } from "./panel.js?v=17";

const DIRS = [0, 45, 90, 135, 180, 225, 270, 315]; // the winds solved for, by the direction they come from
const COVER_RADIUS = 150; // m round the pin within which the map's buildings set the terrain (how much they slow the wind)

let lastKey = "";
// the airflow for each wind: { key, dirs: [{ from, perStorey, potential, orifice, floors }], stack, done } for one finished network; `run`: the key being worked out
let air = null, run = "";
let built = null, builtKey = ""; // { env, terrain, cover, heights } for the current network and site
let year = null, noNight = null, yearKey = ""; // simulateYear() for the current network and weather, and again with the tunnels shut at night
let inputs = null; // what the last estimate was worked out from, for the export
let published = { status: "not-calculated", note: "Open a site and place a mass first.", result: null };

// The same estimate the panel used to write as paragraphs, kept as numbers for the data tables.
export const getCostResult = () => published;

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

function publish(status, note, result) {
  published = { status, note, result: status === "current" ? result : status === "out-of-date" ? (result ?? published.result) : null };
  show({ note, html: "", assumptions: "", currency: result?.currency ?? published.result?.currency ?? "", price: result?.price ?? null });
}

function frame() {
  const site = state.site, t = getFinishedTunnels();
  if (!site) { lastKey = ""; return publish("not-calculated", "Open a site and place a mass first.", null); }
  if (!t) { lastKey = ""; run = ""; return publish("not-calculated", "Waiting for the wind tunnels to finish (turn them on under Passive cooling).", null); }
  requestWind();
  const climate = getCoolingHours(ASSUMPTIONS.base), weather = getHourlyWeather();
  if (!climate || !weather) { lastKey = ""; return publish("calculating", "Loading the site's weather…", null); }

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
    const note = `Working out the airflow through the tunnels for every wind: ${n} of ${DIRS.length} directions done (from ${compass(DIRS[Math.min(n, DIRS.length - 1)])} next)…`;
    return publish(published.result ? "out-of-date" : "calculating", note, published.result ? { ...published.result, price, currency: region.currency } : null);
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
  if (!env.floorArea) return publish("not-calculated", "The mass has no floor area to cool.", null);
  const calib = { need: settings.needScale, air: settings.airScale };
  const yk = `${bk}|${climate.year}|${calib.need}|${calib.air}`;
  if (yearKey !== yk) {
    yearKey = yk;
    inputs = { weather, lat: site.lat, lon: site.lon, env, dirs: air.dirs, stack: air.stack, heights, calib, terrain, cover, storeys: t.storeys, year: climate.year };
    year = simulateYear(inputs);
    noNight = simulateYear({ ...inputs, nightVent: false });
  }

  const r = estimate({ thermal: year.load, savedThermal: year.saved, price });
  const cur = region.currency, h = HOURLY, E = ENVELOPE, area = env.floorArea;
  // the airflow check, for the wind that drives the most air through the tunnels
  const main = air.dirs.reduce((best, d) => (d.potential > best.potential ? d : best), air.dirs[0]);
  const stack5 = stackFlow(air.stack, 26, 21);
  const noSun = !weather.ghi, noDew = !weather.dew;
  const night = Math.max(0, year.saved - noNight.saved);
  const calibrated = calib.need !== 1 || calib.air !== 1;

  const savedThermal = r.thermal * r.share;
  const all = year.comfort.reduce((s, c) => ({ occupied: s.occupied + c.occupied, still: s.still + c.still, breeze: s.breeze + c.breeze, cold: s.cold + c.cold, humid: s.humid + c.humid }), { occupied: 0, still: 0, breeze: 0, cold: 0, humid: 0 });
  const a = ASSUMPTIONS;
  const assumptions = [
    `Worked out hour by hour over ${climate.year}'s weather: temperature, wind and sunshine from hourly reanalysis (regional, not measured on site).`,
    `Building: one thermal zone (ISO 13790 hourly model) with the walls, roof and floor measured from the massing, ${pct(E.wwr)} of the walls glazed. U-values (W/m²K): walls ${E.uWall}, windows ${E.uWin}, roof ${E.uRoof}, ground floor ${E.uGround}. Glass lets through ${E.g} of the sun, blinds ${pct(E.shade)} of that. Medium thermal mass.`,
    `Use: ${E.gainsOn} W/m² from people, lights and equipment ${h.occupied[0]}:00 to ${h.occupied[1]}:00 local solar time every day (${E.gainsOff} W/m² otherwise), fresh air ${E.freshAir * 1000} l/s per m² then, ${E.infiltration} air changes an hour of leakage.`,
    `Reference: sealed and air-conditioned to ${h.setpoint} °C on working hours. Its cooling, at ${a.cop} kWh of cooling per kWh of electricity, is the bill.`,
    `Tunnel building, no air conditioning: the tunnels open when outside air is at least ${h.minDelta} K cooler than inside (and inside is above ${h.ventMinIndoor} °C), at night too, so the structure is cooled for the next day; and on working hours when outside is no warmer than the breeze can make comfortable. The night cooling's share is found by running the year again with the tunnels shut at night.`,
    `Humidity: from the hourly dew point. The reference also dries the air it brings in down to ${pct(h.setRH)} relative humidity at ${h.setpoint} °C, and removes the ${E.latentOn} W/m² of moisture people give off. Inside the tunnel building the humidity is the outside air's plus that moisture; a working hour above ${h.humidMax} kg of water per kg of air (a dew point of about 17 °C) needs the air conditioning to dry the air, so saves nothing.`,
    `Comfort: ASHRAE 55's adaptive limit (80% acceptable, from the mean of the previous 7 days), raised by up to 2.2 K by the air speed people feel. That air speed fades from the tube's own speed beside it to nothing ${REACH} m away (further for wider tubes). A working hour saves the reference's cooling for the share of the floor that is comfortable.`,
    `Airflow: the potential flow solved for 8 wind directions (each hour uses the two either side of its wind), the openings passing ${h.cd} of it, capped by the flow the pressure difference across the openings can drive. Wind is brought to each floor's height with the ASHRAE profile for the terrain. Warm air rising through tunnels that link floors adds to it (combined as the square root of the sum of squares).`,
    `The electricity price is a rough typical commercial price for the region, taken to rise ${(100 * a.priceGrowth).toFixed(0)}% a year in the long totals; type your own in the sidebar.`,
    `Checked against hand calculations (tests/hourly-checks.html), not yet against a full simulation: see Check and calibrate and VALIDATION.md.`,
    `Not counted: heating, the cost of building the tunnels, fans, dampers, maintenance, the floor the tunnels take up, or shading by neighbouring buildings. Walls turned to the grid are measured as steps, so a little too long.`,
  ];
  publish("current", "", {
    currency: cur, region: region.name, price, lat: site.lat, lon: site.lon, weatherYear: climate.year,
    area, storeys: t.storeys, walls: year.zone.walls, windows: year.zone.windows, roof: year.zone.roof,
    climateHours: climate.hours, climateBase: ASSUMPTIONS.base, climateMean: climate.mean,
    terrain: terrain.name, cover, heights,
    airflow: { from: main.from, potential: main.potential, orifice: main.orifice, stack5 },
    thermal: r.thermal, savedThermal, sensible: year.sensible, latent: year.latent, intensity: area ? r.thermal / area : null,
    electric: r.electric, savedKWh: r.savedKWh, peakW: year.peak,
    bill: r.bill, saved: r.saved, share: r.share, totals: r.totals, priceGrowth: a.priceGrowth,
    vent: year.vent, breeze: year.breeze, night, open: year.open, openNight: year.openNight, flow: year.flow,
    comfort: all, comfortFloors: year.comfort,
    calibrated: calibrated ? { need: calib.need, air: calib.air } : null,
    assumptions,
    missing: [noSun ? "sunshine" : "", noDew ? "humidity" : ""].filter(Boolean),
  });
}

// Downloads every hour of the estimate (.csv) and what it was worked out from (.json), for checking against a full simulation (VALIDATION.md).
function exportHourly() {
  if (!inputs) {
    const note = document.getElementById("cost-note");
    if (note) note.textContent = "Nothing to export yet: wait for the estimate to finish.";
    return;
  }
  const rec = simulateYear({ ...inputs, record: true });
  const csv = [HOUR_COLUMNS.join(","), ...rec.hours.map((r) => r.join(","))].join("\n");
  const { env, heights, terrain, cover, storeys, calib, lat, lon, year: y } = inputs;
  const json = {
    note: "Flow State hourly cooling estimate: the building and assumptions it was worked out for. Hour 0 = 1 January 00:00 GMT.",
    site: { lat, lon, weatherYear: y, weather: "Open-Meteo archive (ERA5 reanalysis), hourly" },
    building: { ...env, storeys, storeyHeight: STOREY, zone: rec.zone },
    envelope: ENVELOPE, hourly: HOURLY, costs: ASSUMPTIONS, calibration: calib,
    wind: { terrain: terrain.name, buildingCover: cover, heightFactors: heights },
    tunnels: {
      perDirection: inputs.dirs.map((d) => ({ from: d.from, potentialM3sPerMs: d.potential, orificeM3sPerMs: d.orifice, usedPerStorey: [...d.perStorey] })),
      stackPaths: inputs.stack,
    },
    results: { coolingKWh: rec.load, sensibleKWh: rec.sensible, latentKWh: rec.latent, savedKWh: rec.saved, ventKWh: rec.vent, breezeKWh: rec.breeze, peakW: rec.peak, openHours: rec.open, comfort: rec.comfort },
  };
  const save = (text, type, name) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const base = `flow-state-cooling-${lat.toFixed(3)}_${lon.toFixed(3)}-${y}`;
  save(csv, "text/csv", `${base}.csv`);
  save(JSON.stringify(json, null, 2), "application/json", `${base}.json`);
}

export function mountCost() {
  mountPanel($("cost-panel"), { onPrice: () => { lastKey = ""; }, onCalib: () => { lastKey = ""; }, onExport: exportHourly });
  onFrame(frame);
}

// The calibration factors are saved with a site; a new site starts uncalibrated.
registerPersist("costCalibration", {
  capture: () => ({ need: settings.needScale, air: settings.airScale }),
  restore: (v) => { settings.needScale = v?.need > 0 ? v.need : 1; settings.airScale = v?.air > 0 ? v.air : 1; syncCalib(); lastKey = ""; },
});
on("site:cleared", () => { settings.needScale = settings.airScale = 1; syncCalib(); lastKey = ""; });
