// The data tables: the heating, cooling, cost, and circulation numbers the side panel used to write as paragraphs.
// It only reads those results. It does not recalculate them, and it does not pause or rebuild the model.
import { $ } from "../core/dom.js?v=16";
import { state } from "../core/state.js?v=16";
import { onFrame } from "../view/scene.js?v=19";
import { getMassInfo } from "../mass/model3dm.js?v=21";
import { compass } from "../site/sun.js?v=19";
import { getCostResult } from "../erosion/cost/index.js?v=25";
import { getCoolingResult } from "../erosion/exterior/index.js?v=25";
import { COOLED_AT } from "../erosion/exterior/coolingView.js?v=16";
import { getCirculationState } from "../erosion/circulation/index.js?v=26";
import { getFloorSheetFacts } from "../floorplans/index.js?v=26";

const STATUS = { current: "Current", calculating: "Calculating", "out-of-date": "Out of date", "not-calculated": "Not calculated" };

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const fmt = (v, d = 0) => (v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
const money = (v, currency) => {
  if (v == null || !Number.isFinite(v)) return "—";
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: v >= 100 ? 0 : 2 }).format(v); } catch { return `${currency} ${fmt(v, 0)}`; }
};
const pct = (v) => (v == null || !Number.isFinite(v) ? "—" : fmt(100 * v, 0));

function status(name) {
  const node = el("p", `data-status ${name || "not-calculated"}`, STATUS[name] || STATUS["not-calculated"]);
  return node;
}

function section(title, stateName) {
  const node = el("section", "data-section");
  const head = el("div", "data-head");
  head.append(el("h2", null, title), status(stateName));
  node.append(head);
  return node;
}

function note(text) {
  return text ? el("p", "data-note", text) : null;
}

function table(headers, rows) {
  const wrap = el("div", "data-scroll");
  const t = el("table", "data");
  const thead = document.createElement("thead");
  const hr = document.createElement("tr");
  headers.forEach((h) => hr.append(el("th", h.num ? "num" : "", h.text)));
  thead.append(hr);
  const body = document.createElement("tbody");
  for (const row of rows) {
    if (row.group) {
      const tr = document.createElement("tr");
      const cell = el("th", "data-group", row.group);
      cell.colSpan = headers.length;
      tr.append(cell);
      body.append(tr);
      continue;
    }
    const tr = document.createElement("tr");
    row.cells.forEach((cell, i) => tr.append(el("td", headers[i].num ? "num" : "", cell)));
    body.append(tr);
  }
  t.append(thead, body);
  wrap.append(t);
  return wrap;
}

function bars(title, unit, groups) {
  const box = el("figure", "data-chart");
  box.append(el("figcaption", null, title));
  const max = Math.max(0, ...groups.flatMap((g) => g.series.map((s) => s.value)).filter((v) => Number.isFinite(v)));
  for (const g of groups) {
    const block = el("div", "bar-group");
    block.append(el("p", "bar-metric", g.label));
    for (const s of g.series) {
      const line = el("div", "bar-line");
      line.append(el("span", "bar-series", s.name));
      const track = el("span", "bar-track");
      const bar = el("span", `bar ${s.tone}`);
      bar.style.width = max > 0 && Number.isFinite(s.value) ? `${(100 * s.value) / max}%` : "0%";
      track.append(bar);
      line.append(track, el("span", "bar-val", `${s.text} ${unit}`));
      block.append(line);
    }
    box.append(block);
  }
  box.append(el("p", "bar-scale", max > 0 ? `Bar length is relative to ${fmt(max, 0)} ${unit}, the larger value in this chart.` : "No comparable values yet."));
  return box;
}

function hbars(rows) {
  const box = el("figure", "data-chart");
  box.append(el("figcaption", null, "Average cooling score by floor"));
  const values = rows.map((r) => r.value).filter((v) => Number.isFinite(v));
  const max = Math.max(100, ...values, 0);
  for (const r of rows) {
    const line = el("div", "bar-line");
    line.append(el("span", "bar-series", r.label));
    const track = el("span", "bar-track");
    const bar = el("span", "bar design");
    bar.style.width = Number.isFinite(r.value) ? `${(100 * r.value) / max}%` : "0%";
    track.append(bar);
    line.append(track, el("span", "bar-val", Number.isFinite(r.value) ? `${fmt(r.value, 0)}%` : "—"));
    box.append(line);
  }
  box.append(el("p", "bar-scale", `Scale: 0% to ${fmt(max, 0)}%. 100% is the cooling beside a tunnel carrying the open wind. The score can be higher.`));
  return box;
}

function facts(lines) {
  const list = el("dl", "data-facts");
  for (const [k, v] of lines) {
    list.append(el("dt", null, k), el("dd", null, v));
  }
  return list;
}

function costSection(cost) {
  const node = section("Heating, cooling & cost", cost.status);
  const say = note(cost.note);
  if (say) node.append(say);
  node.append(el("p", "data-heating", "Heating results not available."));
  const r = cost.result;
  if (!r) return node;
  const cur = r.currency;
  const designThermal = r.thermal - r.savedThermal;
  const designElectric = r.electric - r.savedKWh;
  const designBill = r.bill - r.saved;
  node.append(facts([
    ["Saved each year", `${money(r.saved, cur)} (${fmt(r.savedKWh)} kWh of electricity, ${pct(r.share)} of the air-conditioning bill)`],
    ["Prices", `${cur}, ${r.region}${r.price != null ? `, ${money(r.price, cur)} per kWh` : ""}`],
    ["Floor area", `${fmt(r.area)} m² on ${r.storeys} storeys`],
    ...(r.totals || []).map((x) => [`Saved over ${x.years} years`, `${money(x.saved, cur)} (the price is taken to rise ${fmt(100 * r.priceGrowth, 0)}% a year)`]),
  ]));
  const cell = (v, d = 0) => fmt(v, d);
  const diff = (base, design) => (base == null || design == null ? "—" : cell(base - design));
  node.append(table(
    [{ text: "Metric" }, { text: "Baseline", num: true }, { text: "With current design", num: true }, { text: "Difference", num: true }, { text: "Unit" }],
    [
      { group: "Thermal energy" },
      { cells: ["Cooling", cell(r.thermal), cell(designThermal), diff(r.thermal, designThermal), "kWh/year"] },
      { cells: ["Sensible cooling", cell(r.sensible), "—", "—", "kWh/year"] },
      { cells: ["Latent cooling (drying the air)", cell(r.latent), "—", "—", "kWh/year"] },
      { cells: ["Cooling per floor area", cell(r.intensity, 1), "—", "—", "kWh/m²·year"] },
      { group: "Electrical consumption" },
      { cells: ["Air-conditioning electricity", cell(r.electric), cell(designElectric), diff(r.electric, designElectric), "kWh/year"] },
      { group: "Peak power" },
      { cells: ["Peak cooling", cell(r.peakW / 1000), "—", "—", "kW"] },
      { group: "Cost" },
      { cells: ["Annual electricity cost", money(r.bill, cur), money(designBill, cur), money(r.bill - designBill, cur), `${cur}/year`] },
      { cells: ["Annual cost per floor area", money(r.area ? r.bill / r.area : null, cur), "—", "—", `${cur}/m²·year`] },
    ],
  ));
  node.append(el("p", "data-note", "Difference is the baseline minus the current design, where both are calculated. A positive difference is a reduction. Sensible and latent cooling are parts of the baseline cooling, not a second total."));
  node.append(el("p", "data-note", `Of the cooling saved: cool outside air ${fmt(r.vent)} kWh, and the breeze ${fmt(r.breeze)} kWh. These are the two parts of the cooling difference. Night cooling is ${fmt(r.night)} kWh of that same difference, from opening the tunnels at night. It is not added again.`));
  const energy = bars("Energy: baseline and current design", "kWh/year", [
    { label: "Cooling", series: [{ name: "Baseline", value: r.thermal, text: cell(r.thermal), tone: "baseline" }, { name: "Current design", value: designThermal, text: cell(designThermal), tone: "design" }] },
    { label: "Electricity", series: [{ name: "Baseline", value: r.electric, text: cell(r.electric), tone: "baseline" }, { name: "Current design", value: designElectric, text: cell(designElectric), tone: "design" }] },
  ]);
  const cash = bars(`Annual cost: baseline and current design`, cur + "/year", [
    { label: "Electricity cost", series: [{ name: "Baseline", value: r.bill, text: money(r.bill, cur), tone: "baseline" }, { name: "Current design", value: designBill, text: money(designBill, cur), tone: "design" }] },
  ]);
  node.append(energy, cash);
  const c = r.comfort;
  node.append(el("h3", null, "Comfort"));
  if (c?.occupied) {
    node.append(facts([
      ["Working hours comfortable without air conditioning", `${pct((c.still + c.breeze) / c.occupied)} (${pct(c.breeze / c.occupied)} of them from the breeze)`],
      ["Too humid", pct(c.humid / c.occupied)],
      ["Too cool, needing heating", `${pct(c.cold / c.occupied)} of working hours. This is a comfort share, not heating energy.`],
    ]));
    const floors = (r.comfortFloors || []).map((f, s) => f?.occupied
      ? { cells: [`Floor ${s + 1}`, pct((f.still + f.breeze) / f.occupied), pct(f.breeze / f.occupied), pct(f.humid / f.occupied), pct(f.cold / f.occupied)] }
      : { cells: [`Floor ${s + 1}`, "—", "—", "—", "—"] });
    if (floors.length) node.append(table(
      [{ text: "Floor" }, { text: "Comfortable (%)", num: true }, { text: "From the breeze (%)", num: true }, { text: "Too humid (%)", num: true }, { text: "Too cool, needing heating (%)", num: true }],
      floors,
    ));
  } else node.append(el("p", "data-note", "Comfort results not available."));
  node.append(el("h3", null, "Assumptions & method"));
  const method = [
    ["Site", `${r.lat.toFixed(2)}, ${r.lon.toFixed(2)}: ${r.region}, prices in ${cur}`],
    ["Building", `${fmt(r.area)} m² of floor on ${r.storeys} storeys; ${fmt(r.walls)} m² of wall (${fmt(r.windows)} m² of it glass), ${fmt(r.roof)} m² of roof`],
    ["Climate", `${fmt(r.climateHours)} hours a year above ${fmt(r.climateBase, 0)} °C (${r.weatherYear}), mean ${fmt(r.climateMean, 1)} °C`],
    ["Wind at the building", `${r.terrain} (buildings cover ${pct(r.cover)} of the ground within 150 m): ×${fmt(r.heights[0], 2)} of the 10 m wind at floor 1, ×${fmt(r.heights[r.heights.length - 1], 2)} at floor ${r.heights.length}`],
    ["Airflow check", `wind from ${compass(r.airflow.from)}, per m/s: potential flow ${fmt(r.airflow.potential, 1)} m³/s, opening pressures ${fmt(r.airflow.orifice, 1)} m³/s${r.airflow.orifice < r.airflow.potential ? " (the lower is used)" : ""}; rising warm air ${fmt(r.airflow.stack5, 1)} m³/s at 5 K warmer inside`],
    ["Tunnels open", `${fmt(r.open)} hours a year (${fmt(r.openNight)} of them at night), ${fmt(r.flow, 1)} m³/s of air on average`],
  ];
  if (r.calibrated) method.push(["Calibrated", `cooling need × ${r.calibrated.need}, tunnel airflow × ${r.calibrated.air}`]);
  node.append(facts(method));
  if (r.missing?.length) node.append(el("p", "data-warn", `No ${r.missing.join(" or ")} data for this site yet: reload the page to fetch it. Until then it is left out.`));
  const list = el("ul", "data-method");
  for (const line of r.assumptions || []) list.append(el("li", null, line));
  node.append(list);
  return node;
}

function coolingSection(cool) {
  const node = section("Cooling by floor", cool.status);
  const say = note(cool.note);
  if (say) node.append(say);
  const r = cool.result;
  if (!r) return node;
  const wind = r.wind
    ? `${r.wind.label}, from ${r.wind.from.toFixed(0)}°${r.wind.meanTemp != null ? `, ${fmt(r.wind.meanTemp, 0)} °C` : ""}`
    : "—";
  node.append(facts([
    ["Building", r.massings > 1 ? `${r.building}. Cooling is calculated for the whole mass as one structure, not separately for each massing.` : r.building],
    ["Wind", wind],
    ["Tunnel air", `${fmt(r.tunnelAir, 2)}× the open wind`],
    ["Average cooling", pct(r.mean)],
    ["Evenness", `${pct(r.evenness)} (the weakest floor's cooled area over the strongest)`],
  ]));
  const rows = r.avg.map((v, i) => ({
    cells: [r.building, `Floor ${i + 1}`, pct(v), pct(r.coverage[i])],
    value: 100 * v,
    label: `Floor ${i + 1}`,
  }));
  node.append(hbars(rows));
  const split = el("div", "data-split");
  split.append(table(
    [{ text: "Building" }, { text: "Floor" }, { text: "Average cooling score (%)", num: true }, { text: `Cooled by moving air within ${r.reach} m (%)`, num: true }],
    rows,
  ));
  const defs = el("aside", "data-defs");
  defs.append(
    el("h3", null, "Thresholds"),
    el("p", null, `Average cooling score: the mean cooling on that floor. 100% is as much as right beside a tunnel carrying the open wind. It is not an energy saving, and it is not capped at 100%.`),
    el("p", null, `Cooled by moving air within ${r.reach} m: the share of the floor counted as cooled. ${COOLED_AT}% cooling and above counts as fully cooled; less counts in proportion. This is not the cooling score, and it is not an energy saving.`),
    el("p", null, "The colour legend for the model stays with the cooling view in the side panel."),
  );
  split.append(defs);
  node.append(split);
  return node;
}

function entranceName(mode, i) {
  if (mode === "main") return i ? `Exit ${i + 1}` : "Main entrance";
  return `Entrance ${i + 1}`;
}

function circulationSection(circ, sheets) {
  const node = section("Circulation & floor space", circ.status);
  const say = note(circ.note);
  if (say) node.append(say);
  const plan = circ.plan;
  if (!plan) {
    node.append(el("p", "data-note", "Usable area in square metres is not calculated."));
    return node;
  }
  const parts = plan.parts?.length ? plan.parts : [plan];
  const many = parts.length > 1;
  const warnings = many
    ? parts.flatMap((p, n) => (p.warnings || []).map((text) => `Structure ${n + 1}: ${text}`))
    : (plan.warnings || []);
  if (warnings.length) {
    const banner = el("div", "data-warn");
    banner.append(el("p", null, "Some floors could not be planned as asked."));
    const list = document.createElement("ul");
    for (const w of warnings) list.append(el("li", null, w));
    banner.append(list);
    node.append(banner);
  }
  const mode = circ.mode === "main" ? "Main cores: 2 stairs and a lift" : "Scattered stairs";
  node.append(el("p", "data-note", `${many ? `${parts.length} structures, each planned on its own, numbered west to east. ` : ""}${mode}.`));
  const sheetByLevel = new Map((sheets.sheets || []).map((s) => [s.level, s.area]));
  const floorRows = [];
  const entranceRows = [];
  parts.forEach((part, n) => {
    const building = many ? `Structure ${n + 1}` : (getMassInfo()?.count === 1 ? getMassInfo().name : "Whole structure");
    const st = part.stats || {};
    const joined = st.length ? st.reachableLength / st.length : null;
    const stairs = (part.cores || []).filter((c) => c.kind !== "lift");
    const lifts = (part.cores || []).filter((c) => c.kind === "lift");
    node.append(facts([
      ["Building", building],
      ["Hallway length", `${fmt(st.length)} m on ${st.floorsServed ?? "—"} of ${part.storeys} floors`],
      ["Hallway joined to an exit", `${pct(joined)} of hallway length. This is not an average of the per-floor reach.`],
      ["Stair cores", fmt(stairs.length)],
      ["Lift cores", fmt(lifts.length)],
      ["Storeys with room for a floor", fmt(st.usable)],
    ]));
    for (let s = 0; s < (part.storeys || 0); s++) {
      const floor = part.floors?.[s];
      const area = !many && sheets.status === "current" ? sheetByLevel.get(s + 1) : null;
      const stairCount = floor ? stairs.filter((c) => s >= c.s0 && s <= c.s1).length : null;
      floorRows.push({
        cells: [
          building,
          `Floor ${s + 1}`,
          floor && area != null ? fmt(area) : "—",
          floor ? fmt(floor.area) : "—",
          "—",
          floor ? fmt(floor.length) : "—",
          floor ? pct(floor.served) : "—",
          floor ? fmt(stairCount) : "—",
        ],
        area: floor && area != null ? area : null,
        circ: floor ? floor.area : null,
        length: floor ? floor.length : null,
      });
    }
    (part.entrances || []).forEach((e, i) => entranceRows.push({
      cells: [building, entranceName(part.mode || circ.mode, i), "Ground", e.street != null ? fmt(e.street) : "—"],
    }));
  });
  const total = (key) => (floorRows.every((row) => row[key] != null && Number.isFinite(row[key])) && floorRows.length ? fmt(floorRows.reduce((s, row) => s + row[key], 0)) : "—");
  if (floorRows.length) floorRows.push({ cells: ["Total", "", total("area"), total("circ"), "—", total("length"), "—", "—"] });
  node.append(table(
    [
      { text: "Building" }, { text: "Floor" }, { text: "Floor area (m²)", num: true }, { text: "Circulation area (m²)", num: true },
      { text: "Usable area (m²)", num: true }, { text: "Hallway length (m)", num: true }, { text: "Within reach (%)", num: true }, { text: "Stair cores", num: true },
    ],
    floorRows.length ? floorRows : [{ cells: ["—", "—", "—", "—", "—", "—", "—", "—"] }],
  ));
  const defs = el("aside", "data-defs");
  defs.append(
    el("h3", null, "What the columns are"),
    el("p", null, "Floor area is the massing's floor on the drawn floor plan. It is shown per floor only when there is one structure and the floor plans have been drawn. With several structures it is not split between them."),
    el("p", null, "Circulation area is the hallway footprint already measured on that floor. It is not inferred from the hallway length."),
    el("p", null, "Usable area in square metres is not calculated. Storeys with room, above, is a count of storeys, not an area."),
    el("p", null, "Within reach is the walkable floor within the plan's reach of a hallway, as a share of that floor. It is not summed or averaged. Hallway joined to an exit is the share of hallway length with a route to an entrance."),
    el("p", null, "Stair cores are the cores that serve that floor. A core on several floors is listed on each, so the column is not totalled. The count above is the number of cores."),
    el("p", null, "A total is shown only when every floor in that column has a value."),
  );
  node.append(defs);
  if (many && sheets.status === "current" && sheets.sheets.length) {
    node.append(el("h3", null, "Whole mass floor area"));
    node.append(el("p", "data-note", "Measured for the whole mass on the floor plans, not for each structure."));
    const levels = sheets.sheets.map((s) => s.level);
    const complete = levels.length && levels.every((level, i) => level === i + 1);
    const areaRows = sheets.sheets.map((s) => ({ cells: [`Floor ${s.level}`, fmt(s.area)], area: s.area }));
    if (complete) areaRows.push({ cells: ["Total", fmt(areaRows.reduce((sum, row) => sum + row.area, 0))] });
    node.append(table([{ text: "Floor" }, { text: "Floor area (m²)", num: true }], areaRows));
  }
  node.append(el("h3", null, "Entrances"));
  node.append(table(
    [{ text: "Building" }, { text: "Entrance" }, { text: "Floor" }, { text: "Distance to street or path (m)", num: true }],
    entranceRows.length ? entranceRows : [{ cells: ["—", "—", "—", "—"] }],
  ));
  return node;
}

function siteLine() {
  const site = state.site;
  const name = $("save-name")?.value?.trim() || "Untitled site";
  if (!site) return `${name}. No site open.`;
  return `${name}. ${site.lat.toFixed(5)}, ${site.lon.toFixed(5)}. Radius ${site.radius} m.`;
}

let seen = "";
function paint() {
  const view = $("data-view");
  if (!view || view.classList.contains("hidden")) return;
  const cost = getCostResult();
  const cool = getCoolingResult();
  const circ = getCirculationState();
  const sheets = getFloorSheetFacts();
  const circNote = $("circ-note")?.textContent || "";
  const picture = {
    site: siteLine(),
    cost: { status: cost.status, note: cost.note, result: cost.result },
    cool,
    circ: {
      status: circ.status,
      note: circNote,
      mode: circ.mode,
      plan: circ.plan ? {
        warnings: circ.plan.warnings,
        parts: (circ.plan.parts || [circ.plan]).map((p) => ({
          mode: p.mode, storeys: p.storeys, warnings: p.warnings, stats: p.stats,
          floors: (p.floors || []).map((f) => (f ? { length: f.length, area: f.area, served: f.served } : null)),
          cores: (p.cores || []).map((c) => ({ kind: c.kind, s0: c.s0, s1: c.s1 })),
          entrances: (p.entrances || []).map((e) => ({ street: e.street })),
        })),
      } : null,
    },
    sheets,
  };
  const sig = JSON.stringify(picture);
  if (sig === seen) return;
  const body = $("data-body");
  const top = body.scrollTop;
  const intro = el("p", "data-site", picture.site);
  body.replaceChildren(intro, costSection(picture.cost), coolingSection(picture.cool), circulationSection({ ...picture.circ, plan: circ.plan }, sheets));
  body.scrollTop = top;
  seen = sig;
}

function place() {
  const mast = $("mast"), view = $("data-view");
  if (mast && view) view.style.top = `${mast.getBoundingClientRect().bottom}px`;
}

function open() {
  const view = $("data-view");
  view.classList.remove("hidden");
  $("open-data").setAttribute("aria-pressed", "true");
  seen = "";
  place();
  paint();
}
function close() {
  $("data-view").classList.add("hidden");
  $("open-data").setAttribute("aria-pressed", "false");
}

addEventListener("click", (e) => {
  if (e.target.closest("#open-data")) { $("data-view").classList.contains("hidden") ? open() : close(); return; }
  if (e.target.closest(".data-open")) open();
  else if (e.target.closest("#data-back")) close();
});
onFrame(() => {
  if ($("data-view")?.classList.contains("hidden")) return;
  place();
  paint();
});
addEventListener("resize", place);
