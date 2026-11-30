import { state } from "./core/state.js?v=16";
import { captureAll } from "./core/persist.js?v=16";
import { putSite, getSite, listSites, removeSite } from "./core/storage.js?v=16";
import { on } from "./core/events.js?v=16";
import { $ } from "./core/dom.js?v=16";
import { getMassFile } from "./mass/model3dm.js?v=23";
import { tunnelSaveStatus } from "./erosion/exterior/index.js?v=28";
import { generate, clearSite } from "./pipeline.js?v=22";

// Saved sites: the Save button, the start screen's "Saved sites" list, and the "← Sites" button.

export async function saveCurrent() {
  const { site, siteGroup, data } = state;
  if (!siteGroup || !site || !data) return;
  const name = $("save-name").value.trim() || `Site ${site.lat.toFixed(4)}, ${site.lon.toFixed(4)}`;
  const id = state.saveRef?.id ?? Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const meta = { id, name, lat: site.lat, lon: site.lon, radius: site.radius, savedAt: Date.now(), state: captureAll() };
  try {
    await putSite(meta, data, getMassFile());
    state.saveRef = { id, name };
    const tunnels = { saved: " The wind tunnels are saved with it.", unfinished: " The wind tunnels aren't finished, so they aren't in it: save again once they are.", none: "" }[tunnelSaveStatus()];
    $("save-status").textContent = `Saved ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.${tunnels} Find it on the start screen.`;
  } catch (e) {
    console.error(e);
    $("save-status").textContent = "Couldn't save (browser storage unavailable or full).";
  }
}

export async function renderSaved() {
  const box = $("saved");
  const ul = $("saved-list");
  let sites = [];
  try {
    sites = await listSites();
  } catch { /* storage unavailable: just show no saved sites */ }
  box.classList.toggle("hidden", !sites.length);
  ul.innerHTML = "";

  for (const s of sites) {
    const li = document.createElement("li");
    const open = document.createElement("button");
    open.type = "button";
    open.className = "open";
    const title = document.createElement("b");
    title.textContent = s.name;
    const sub = document.createElement("span");
    sub.textContent = `${s.lat.toFixed(4)}, ${s.lon.toFixed(4)} · ${s.radius} m · ${new Date(s.savedAt).toLocaleDateString()}`;
    open.append(title, sub);
    open.addEventListener("click", async () => {
      try {
        const rec = await getSite(s.id);
        generate(rec.lat, rec.lon, rec.radius, rec);
      } catch (e) {
        $("form-error").textContent = e.message;
      }
    });

    const del = document.createElement("button");
    del.type = "button";
    del.className = "del";
    del.textContent = "✕";
    del.title = "Delete saved site";
    del.addEventListener("click", async () => {
      if (!confirm(`Delete "${s.name}"? This can't be undone.`)) return;
      await removeSite(s.id);
      renderSaved();
    });
    li.append(open, del);
    ul.append(li);
  }
}

$("save-name").addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });
$("save-site").addEventListener("click", saveCurrent);

$("new-site").addEventListener("click", async () => {
  if (state.saveRef) await saveCurrent(); // a saved site keeps its changes when you leave it
  $("hud").classList.add("hidden");
  $("start").classList.remove("hidden");
  clearSite();
  state.saveRef = null;
  state.data = null;
  renderSaved();
});

on("site:ready", ({ site, saved }) => {
  $("save-name").value = saved?.name ?? `Site ${site.lat.toFixed(4)}, ${site.lon.toFixed(4)}`;
  $("save-status").textContent = saved ? "Loaded saved site." : "Not saved yet.";
  $("site-readout").textContent = `${site.lat.toFixed(5)}   ${site.lon.toFixed(5)}   ·   ${site.radius} m`;
});

renderSaved();
