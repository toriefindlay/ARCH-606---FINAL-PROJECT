// Shortcuts under the statistics row. Each one drives the same setting as its sidebar switch.
import { settings, syncControls } from "../erosion/exterior/panel.js?v=19";
import { settings as circulationSettings, syncControls as syncCirculation } from "../erosion/circulation/panel.js?v=17";
import { getMassFrames } from "../mass/model3dm.js?v=23";
import { onFrame, setSlowOrbit } from "../view/scene.js?v=20";
import { on } from "../core/events.js?v=16";

const $ = (id) => document.getElementById(id);
const bar = $("quick");
const buttons = {
  xray: $("qa-xray"),
  tunnels: $("qa-tunnels"),
  circulation: $("qa-circulation"),
  structure: $("qa-structure"),
  facade: $("qa-facade"),
  air: $("qa-air"),
  cooling: $("qa-cooling"),
  orbit: $("qa-orbit"),
};
const labels = {
  xray: "X-ray",
  tunnels: "Wind tunnels",
  circulation: "Circulation",
  structure: "Structure",
  facade: "Facade",
  air: "Air flow",
  cooling: "Cooling",
  orbit: "Orbit",
};

// The solver writes these lines itself. They are the busy signal, not a second simulation.
const WORKING = /wearing the tunnels|tuning the best|refining the tunnels|working out the airflow|loading wind|reading the mass|planning the|shaping the tunnel|cutting the tunnel/i;

function note(id) {
  return $(id)?.textContent?.trim() ?? "";
}

// The facade choice is the selected treatment in the Facades panel. "none" draws nothing.
function facadeStyle() {
  return document.querySelector("#facade-styles [aria-checked='true']")?.dataset.facade ?? "none";
}

let lastFacade = ""; // the last treatment that was not None, so turning the shortcut off can come back
function rememberFacade() {
  const style = facadeStyle();
  if (style && style !== "none") lastFacade = style;
}

function facadeButton(id) {
  return document.querySelector(`#facade-styles [data-facade="${id}"]`);
}

// No treatment has been chosen yet: open the Facades panel and ask, without picking one.
function askForFacade() {
  const panel = $("facades-panel");
  const details = panel?.closest("details");
  if (details) details.open = true;
  if (panel && !$("facade-choose")) {
    const prompt = document.createElement("p");
    prompt.id = "facade-choose";
    prompt.className = "hint";
    prompt.textContent = "Choose a facade treatment.";
    panel.insertBefore(prompt, panel.firstChild);
  }
  const prompt = $("facade-choose");
  if (prompt) prompt.hidden = false;
  details?.scrollIntoView({ block: "nearest" });
  facadeButton("triangle")?.focus();
}

function availability() {
  const mass = getMassFrames().length > 0;
  const model = mass ? "" : "Import a model first.";
  const style = facadeStyle();
  return {
    xray: { on: settings.xray, reason: model, busy: false },
    tunnels: { on: settings.erodeTunnels, reason: model, busy: settings.erodeTunnels && WORKING.test(note("tunnel-note")) },
    circulation: { on: circulationSettings.enabled, reason: "", busy: WORKING.test(note("circ-note")) },
    structure: { on: !!$("structure-enabled")?.checked, reason: model, busy: WORKING.test(note("structure-note")) },
    facade: { on: style !== "none", reason: "", busy: style !== "none" && WORKING.test(note("facade-note")) },
    air: { on: settings.windParticles, reason: model, busy: settings.windParticles && WORKING.test(note("particle-note")) },
    cooling: { on: settings.coolingData, reason: settings.xray ? "" : "Turn on X-ray to show the cooling data.", busy: false },
    orbit: { on: !!$("orbit")?.checked, reason: "", busy: false },
  };
}

function setAttr(el, name, value) {
  if (value == null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function paint(btn, label, { on, reason, busy }) {
  setAttr(btn, "aria-pressed", on ? "true" : "false");
  setAttr(btn, "aria-disabled", reason ? "true" : null);
  setAttr(btn, "aria-busy", busy ? "true" : null);
  if (reason) btn.dataset.reason = reason;
  else delete btn.dataset.reason;
  setAttr(btn, "aria-label", reason ? `${label}. ${reason}` : busy ? `${label}. Working.` : null);
}

function refresh() {
  rememberFacade();
  const prompt = $("facade-choose");
  if (prompt && facadeStyle() !== "none") prompt.hidden = true;
  const now = availability();
  for (const key of Object.keys(buttons)) paint(buttons[key], labels[key], now[key]);
}

const toggle = {
  xray: () => { settings.xray = !settings.xray; syncControls(); },
  tunnels: () => { settings.erodeTunnels = !settings.erodeTunnels; syncControls(); },
  circulation: () => { circulationSettings.enabled = !circulationSettings.enabled; syncCirculation(); },
  structure: () => {
    const box = $("structure-enabled");
    box.checked = !box.checked;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  },
  facade: () => {
    const style = facadeStyle();
    if (style !== "none") {
      lastFacade = style;
      facadeButton("none")?.click();
      return;
    }
    if (lastFacade) {
      facadeButton(lastFacade)?.click();
      return;
    }
    askForFacade();
  },
  air: () => { settings.windParticles = !settings.windParticles; syncControls(); },
  cooling: () => { settings.coolingData = !settings.coolingData; syncControls(); },
  orbit: () => setSlowOrbit(!$("orbit").checked),
};

for (const key of Object.keys(buttons)) {
  buttons[key].addEventListener("click", () => {
    if (buttons[key].getAttribute("aria-disabled") === "true") return;
    toggle[key]();
    refresh();
  });
}

document.addEventListener("change", (e) => {
  const id = e.target?.id;
  if (id === "xray" || id === "erode-tunnels" || id === "circ-enabled" || id === "structure-enabled" || id === "wind-particles" || id === "cooling-data" || id === "orbit") refresh();
});
document.addEventListener("click", (e) => {
  if (e.target?.closest?.("#facade-styles [data-facade]")) refresh();
});

on("site:cleared", () => {
  lastFacade = "";
  const prompt = $("facade-choose");
  if (prompt) prompt.hidden = true;
});

if (document.fonts?.load) {
  document.fonts.load('18px "VT323"').then(() => {
    if (document.fonts.check('18px "VT323"')) bar.classList.add("has-vt323");
  }).catch(() => {});
}

onFrame(refresh);
refresh();
