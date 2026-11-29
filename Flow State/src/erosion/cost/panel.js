// CONTROLLER (cost savings): the panel in the side panel. `el` is the empty #cost-panel container in index.html. It only shows numbers (index.js works them out),
// and holds one control: the electricity price, which starts at the region's typical price and can be typed over.
// price: null for the region's own price. needScale, airScale: calibration factors on the cooling the building needs and on the tunnels' airflow,
// 1 unless set after checking against a full simulation (see VALIDATION.md).
export const settings = { price: null, needScale: 1, airScale: 1 };

const $ = (id) => document.getElementById(id);
let mounted = false;

export function mountPanel(el, { onPrice = () => {}, onCalib = () => {}, onExport = () => {} } = {}) {
  el.innerHTML = `
    <p class="hint" style="margin-top:0">What the wind tunnels' passive cooling would save against paying for air conditioning, for this building's size, and the climate, currency and electricity price of the site. An estimate: the assumptions are listed below.</p>
    <p id="cost-note" class="hint"></p>
    <div id="cost-result" class="stats"></div>
    <label title="Electricity price for commercial buildings, in the site's currency, per kWh. It starts at a rough typical price for the region: type your own to use it instead.">Electricity price <output id="cost-price-cur"></output> per kWh
      <input type="number" id="cost-price" min="0" step="0.01">
    </label>
    <button type="button" class="tool" id="cost-price-reset" style="width:100%;margin-bottom:8px">Use the region's typical price</button>
    <details id="cost-assumptions" style="margin:0 0 8px">
      <summary style="cursor:pointer;font-weight:600;font-size:13px">Assumptions</summary>
      <div id="cost-assumptions-body" class="hint"></div>
    </details>
    <details id="cost-check" style="margin:0 0 8px">
      <summary style="cursor:pointer;font-weight:600;font-size:13px">Check and calibrate</summary>
      <p class="hint" style="margin-top:4px">Export every hour of the estimate and the building it was worked out for, run the same building in a full simulation (EnergyPlus through Honeybee, see VALIDATION.md), then scale this estimate to match. The factors are saved with the site.</p>
      <button type="button" class="tool" id="cost-export" style="width:100%;margin-bottom:8px">Export hourly results (.csv + .json)</button>
      <label title="Multiplies the cooling the building needs, each hour. Set it to the full simulation's yearly cooling divided by this one's.">Cooling need ×
        <input type="number" id="cost-need" min="0.2" max="5" step="0.01" value="1">
      </label>
      <label title="Multiplies the airflow through the tunnels and the air speed people feel. Set it from a CFD run or measurements of the tunnels' airflow.">Tunnel airflow ×
        <input type="number" id="cost-air" min="0.1" max="5" step="0.01" value="1">
      </label>
      <button type="button" class="tool" id="cost-calib-reset" style="width:100%">Reset both to 1</button>
    </details>`;
  mounted = true;
  $("cost-price").addEventListener("input", (e) => {
    const v = e.target.valueAsNumber;
    settings.price = Number.isFinite(v) && v > 0 ? v : null;
    onPrice();
  });
  $("cost-price-reset").addEventListener("click", () => { settings.price = null; onPrice(); });
  const factor = (id, key) => $(id).addEventListener("input", (e) => {
    const v = e.target.valueAsNumber;
    settings[key] = Number.isFinite(v) && v > 0 ? v : 1;
    onCalib();
  });
  factor("cost-need", "needScale");
  factor("cost-air", "airScale");
  $("cost-calib-reset").addEventListener("click", () => { settings.needScale = settings.airScale = 1; syncCalib(); onCalib(); });
  $("cost-export").addEventListener("click", () => onExport());
}

// Puts the calibration factors into their fields (after a saved site restores them, or a reset).
export function syncCalib() {
  if (!mounted) return;
  $("cost-need").value = String(settings.needScale);
  $("cost-air").value = String(settings.airScale);
}

// Shows what index.js worked out: { note, html, assumptions, currency, price (what the field should show) }.
export function show({ note = "", html = "", assumptions = "", currency = "", price = null } = {}) {
  if (!mounted) return;
  const set = (id, key, v) => { const e = $(id); if (e[key] !== v) e[key] = v; };
  set("cost-note", "textContent", note);
  set("cost-result", "innerHTML", html);
  set("cost-assumptions-body", "innerHTML", assumptions);
  set("cost-price-cur", "textContent", currency);
  const field = $("cost-price");
  if (price != null && document.activeElement !== field) field.value = String(Math.round(price * 1000) / 1000);
}
