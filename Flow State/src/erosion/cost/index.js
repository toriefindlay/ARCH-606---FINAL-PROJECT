// Mounts the cost savings panel: once the wind tunnels are finished, works out what their cooling saves against air conditioning, hour by hour over the
// site's year of weather (hourly.js), and prices it with the electricity price of the site's region (rules.js). Read-only: it changes nothing in the model.
//
// The hourly estimate needs the airflow for every wind, not only the one the tunnels were grown for: once the tunnels are finished, the potential flow is
// solved on their voxels for 8 wind directions in turn (in the background, a few seconds each), and every tube's air speed and the air each floor feels
// are read from each. That is done again only when the tunnels change.
import { $ } from "../../core/dom.js";
import { state } from "../../core/state.js";
import { onFrame } from "../../view/scene.js";
import { getFinishedTunnels } from "../exterior/index.js";
import { STOREY, REACH } from "../exterior/tunnels.js";
import { solveFlow } from "../exterior/voxelFlow.js";
import { requestWind, getCoolingHours, getHourlyWeather, downwind } from "../../site/wind.js";
import { compass } from "../../site/sun.js";
import { regionOf, floorArea, estimate, ASSUMPTIONS } from "./rules.js";
import { HOURLY, airflowPerWind, simulateYear } from "./hourly.js";
import { mountPanel, settings, show } from "./panel.js";

const DIRS = [0, 45, 90, 135, 180, 225, 270, 315]; // the winds solved for, by the direction they come from

let lastKey = "";
let area = 0, areaKey = "";
// the airflow for each wind: { key, dirs: [{ flow, floors }], done } for one finished network; `run` is the key being worked out
let air = null, run = "";
let year = null, yearKey = ""; // simulateYear() for the current network and weather

const money = (v, currency) => {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: v >= 100 ? 0 : 2 }).format(v); } catch { return `${currency} ${v.toFixed(0)}`; }
};
const num = (v, d = 0) => v.toLocaleString(undefined, { maximumFractionDigits: d });
const pct = (v) => `${(100 * v).toFixed(0)}%`;

// Solves the 8 winds one after another. Gives up quietly if the tunnels change meanwhile (the next frame starts again for the new ones).
async function solveWinds(t, key) {
  run = key;
  const edges = t.network().edges, dirs = [];
  air = { key, dirs, done: false };
  for (const from of DIRS) {
    const flow = await solveFlow(t.vox, { dir: downwind(from), maxIter: 300 });
    if (run !== key) return;
    const speeds = t.tubeSpeeds(flow);
    dirs.push({ from, flow: airflowPerWind(edges, speeds), floors: t.floorAir(speeds) });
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
  // (the floor area and the year are worked out when the tunnels change, not when only the price does)
  if (areaKey !== netKey) { areaKey = netKey; area = floorArea(t.heightAt, t.massBox, STOREY, t.storeys); }
  if (!area) return show({ note: "The mass has no floor area to cool." });
  const yk = `${netKey}|${climate.year}|${site.lon}`;
  if (yearKey !== yk) {
    yearKey = yk;
    year = simulateYear({ weather, lon: site.lon, area, load: ASSUMPTIONS, dirs: air.dirs });
  }

  const r = estimate({ area, savedThermal: year.saved, climate, price });
  const cur = region.currency, a = ASSUMPTIONS, h = HOURLY;
  const thermal = r.thermal || 1; // (the same yearly cooling the bill is worked out from)
  const rows = [
    ["Site", `${site.lat.toFixed(2)}, ${site.lon.toFixed(2)}: ${region.name}, prices in ${cur}`],
    ["Building", `${num(area)} m² of floor on ${t.storeys} storeys`],
    ["Climate", `${num(climate.hours)} hours a year above ${a.base} °C (${climate.year}), mean ${climate.mean.toFixed(1)} °C`],
    ["Air-conditioning bill", `${num(r.electric)} kWh a year, ${money(r.bill, cur)} (${money(r.bill / area, cur)} per m²)`],
    ["Cooled by outside air", `${pct(year.vent / thermal)} of the year's cooling (${num(year.vent)} kWh): hours when it is cooler outside than ${h.setpoint} °C`],
    ["Cooled by the breeze", `${pct(year.breeze / thermal)} (${num(year.breeze)} kWh): warm hours when the moving air keeps people comfortable`],
  ];
  const all = year.comfort.reduce((s, c) => ({ occupied: s.occupied + c.occupied, base: s.base + c.base, tunnels: s.tunnels + c.tunnels }), { occupied: 0, base: 0, tunnels: 0 });
  const comfortLine = all.occupied
    ? `<div style="margin-top:6px"><b>Comfortable working hours without air conditioning</b>: ${pct(all.tunnels / all.occupied)} with the tunnels, ${pct(all.base / all.occupied)} without</div>` +
      `<details style="margin:2px 0 0"><summary style="cursor:pointer;font-size:12px">By floor</summary>` +
      year.comfort.map((c, s) => c.occupied ? `<div>Floor ${s + 1}: ${pct(c.tunnels / c.occupied)} (${num(c.tunnels - c.base)} more hours than without)</div>` : "").join("") +
      `</details>`
    : "";
  const html =
    rows.map(([k, v]) => `<div><b>${k}</b>: ${v}</div>`).join("") +
    comfortLine +
    `<div style="margin-top:6px;font-size:15px"><b>Saved each year: ${money(r.saved, cur)}</b> (${num(r.savedKWh)} kWh of electricity, ${pct(r.share)} of the bill)</div>` +
    r.totals.map((x) => `<div><b>Over ${x.years} years</b>: ${money(x.saved, cur)}</div>`).join("");
  const assumptions =
    `<ul style="margin:4px 0 0 16px;padding:0">` +
    `<li>Worked out hour by hour over ${climate.year}'s weather (hourly reanalysis at 10 m, regional, not measured on site).</li>` +
    `<li>Cooling asked for: ${a.intercept} kWh/m² a year plus ${a.perCdh} kWh/m² for every degree-hour above ${a.base} °C, spread over the hours.</li>` +
    `<li>Airflow: the potential flow through the tunnels solved for 8 wind directions, each hour using the two either side of its wind. The air through the openings is scaled by ${h.cd} for the friction and contraction potential flow leaves out. The wind is taken at its 10 m speed at every height.</li>` +
    `<li>Outside air cools only when it is at least ${h.minDelta} K below the ${h.setpoint} °C setpoint, carrying away air density × heat capacity × airflow × the difference, up to that hour's need. Humidity is not counted, so in humid climates this is too high.</li>` +
    `<li>Breeze: ASHRAE 55's adaptive comfort limit (80% acceptable, from the mean of the previous 7 days), raised by up to 2.2 K by the air speed people feel (0.6 m/s: 1.2 K, 0.9: 1.8 K, 1.2: 2.2 K). Inside is taken as ${h.gainRise} K warmer than outside. The air speed on a floor fades from the tube's speed beside it to nothing ${REACH} m away (further for wider tubes), as in the cooling data.</li>` +
    `<li>Comfort is counted on working hours (${h.occupied[0]}:00 to ${h.occupied[1]}:00 local solar time, every day). A breeze hour counts the cooling of the share of the floor that is comfortable. An hour counts once, for whichever of the two does more.</li>` +
    `<li>Air conditioning makes ${a.cop} kWh of cooling per kWh of electricity. The price is a rough typical commercial price for the region, taken to rise ${(100 * a.priceGrowth).toFixed(0)}% a year in the long totals; type your own above.</li>` +
    `<li>Not counted: the cost of building the tunnels, fans, dampers, maintenance, the floor the tunnels take up, sun on the walls, or night cooling of the structure.</li></ul>`;
  show({ html, assumptions, currency: cur, price, note: "" });
}

export function mountCost() {
  mountPanel($("cost-panel"), { onPrice: () => { lastKey = ""; } });
  onFrame(frame);
}
