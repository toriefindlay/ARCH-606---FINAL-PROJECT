import { setSlowOrbit } from "../view/scene.js?v=19";
import { layers } from "../core/state.js?v=16";
import { on, emit } from "../core/events.js?v=16";
import { $ } from "../core/dom.js?v=16";
import { registerPersist } from "../core/persist.js?v=16";

// The side panel's shared parts: layer toggles, orbit toggle, context statistics.
// Each feature module (sun, wind, draw, mass, erosion) owns its own panel section.

const layerBoxes = () => document.querySelectorAll("[data-layer]");

layerBoxes().forEach((box) =>
  box.addEventListener("change", () => {
    const name = box.dataset.layer;
    if (layers[name]) layers[name].visible = box.checked;
    emit("layer:toggled", { name, visible: box.checked });
  })
);

$("orbit").addEventListener("change", (e) => setSlowOrbit(e.target.checked));

on("site:ready", ({ features }) => {
  layerBoxes().forEach((b) => (b.checked = layers[b.dataset.layer]?.visible ?? true));
  $("stats").innerHTML =
    `<div><span>Buildings</span><b>${features.counts.buildings}</b></div>` +
    `<div><span>Roads</span><b>${features.counts.roads}</b></div>` +
    `<div><span>Paths</span><b>${features.counts.paths}</b></div>` +
    `<div class="green"><span>Green / water</span><b>${features.counts.green}</b></div>`;
});

registerPersist("layers", {
  capture: () => Object.fromEntries([...layerBoxes()].map((b) => [b.dataset.layer, b.checked])),
  restore: (saved) => {
    layerBoxes().forEach((b) => {
      const name = b.dataset.layer;
      if (saved[name] === undefined) return;
      b.checked = saved[name];
      if (layers[name]) layers[name].visible = saved[name];
      emit("layer:toggled", { name, visible: saved[name] });
    });
  },
});
