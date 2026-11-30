import { $ } from "../../core/dom.js?v=16";
import { on } from "../../core/events.js?v=16";
import { registerCutProvider, collectCuts } from "../combine.js?v=21";
import { provideCuts } from "./rules.js?v=16";
import { renderPreview } from "./view.js?v=16";
import { mountPanel } from "./panel.js?v=21";
import { mountSpacesView } from "./spacesView.js?v=19";

export function mountInterior() {
  registerCutProvider("interior", provideCuts);
  const panel = $("interior-panel"); // (the Interior erosion section has been taken out of the page: no controls to add spaces)
  if (panel) mountPanel(panel);
  mountSpacesView(); // the occupied spaces (spaces.js) as spheres in the scene
  on("cuts:changed", () => renderPreview(collectCuts().filter((c) => c.source === "interior")));
}
