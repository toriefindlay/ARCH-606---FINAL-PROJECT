// Shortcuts under the statistics row. Each one drives the same setting as its sidebar switch.
import { settings, syncControls } from "../erosion/exterior/panel.js?v=17";
import { settings as circulationSettings, syncControls as syncCirculation } from "../erosion/circulation/panel.js?v=16";
import { getMassInfo } from "../mass/model3dm.js?v=21";
import { onFrame, setSlowOrbit } from "../view/scene.js?v=19";

const $ = (id) => document.getElementById(id);
const bar = $("quick");
const buttons = {
  xray: $("qa-xray"),
  tunnels: $("qa-tunnels"),
  circulation: $("qa-circulation"),
  air: $("qa-air"),
  cooling: $("qa-cooling"),
  orbit: $("qa-orbit"),
};
const labels = {
  xray: "X-ray",
  tunnels: "Wind tunnels",
  circulation: "Circulation",
  air: "Air flow",
  cooling: "Cooling",
  orbit: "Orbit",
};

// The solver writes these lines itself. They are the busy signal, not a second simulation.
const WORKING = /wearing the tunnels|tuning the best|refining the tunnels|working out the airflow|loading wind|reading the mass|planning the/i;

function note(id) {
  return $(id)?.textContent?.trim() ?? "";
}

function availability() {
  const mass = !!getMassInfo();
  const model = mass ? "" : "Import a model first.";
  return {
    xray: { on: settings.xray, reason: model, busy: false },
    tunnels: { on: settings.erodeTunnels, reason: model, busy: settings.erodeTunnels && WORKING.test(note("tunnel-note")) },
    circulation: { on: circulationSettings.enabled, reason: "", busy: WORKING.test(note("circ-note")) },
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
  const now = availability();
  for (const key of Object.keys(buttons)) paint(buttons[key], labels[key], now[key]);
}

const toggle = {
  xray: () => { settings.xray = !settings.xray; syncControls(); },
  tunnels: () => { settings.erodeTunnels = !settings.erodeTunnels; syncControls(); },
  circulation: () => { circulationSettings.enabled = !circulationSettings.enabled; syncCirculation(); },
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
  if (id === "xray" || id === "erode-tunnels" || id === "circ-enabled" || id === "wind-particles" || id === "cooling-data" || id === "orbit") refresh();
});

if (document.fonts?.load) {
  document.fonts.load('18px "VT323"').then(() => {
    if (document.fonts.check('18px "VT323"')) bar.classList.add("has-vt323");
  }).catch(() => {});
}

onFrame(refresh);
refresh();
