# Checking the cooling estimate

The Cost savings panel's numbers come from a simplified hourly model (`src/erosion/cost/hourly.js`). This guide covers two levels of checking it:

1. **The arithmetic.** Open `tests/hourly-checks.html` through the local server, at `http://127.0.0.1:8000/tests/hourly-checks.html`. It runs 35 checks against hand calculations, published values (ASHRAE wind profiles and adaptive comfort, psychrometric tables) and an independent steady-state solution of the ISO 13790 network. Run it after any change to `hourly.js`. All checks should pass.
2. **The physics.** Run the same building in a full simulation, compare the results, and enter the ratio as a calibration factor under **Cost savings → Check and calibrate**. The factors are saved with the site. The rest of this guide covers this level.

None of this has been done yet for a real Flow State building, so until it is, treat the panel's numbers as uncalibrated.

---

## What to export from Flow State

1. Open the site, let the tunnels finish, and wait for the Cost savings panel to show its estimate.
2. **Check and calibrate → Export hourly results** downloads two files.
   - `…csv`: one row per hour (hour 0 = 1 January 00:00 GMT). It holds the weather used, the reference building's sensible and latent cooling (W), whether the tunnels were open and how much air they passed, the tunnel building's indoor temperatures and humidity, the comfort limit, and the saving.
   - `…json`: the building as the model saw it (floor area, walls by orientation, roof), every assumption (`envelope`, `hourly`), the wind terrain and height factors, the tunnels' airflow per wind direction, and the yearly totals.
3. **Export to Rhino (.3dm)** gives the massing and the tunnels as meshes.

---

## Check 1: the cooling need (EnergyPlus through Honeybee)

This compares the **reference building's** yearly cooling, the sealed, air-conditioned one that sets the bill.

**Tools.** Install [Ladybug Tools](https://www.ladybug.tools/) for Rhino 8 and Grasshopper. The free Pollination installer includes EnergyPlus and OpenStudio.

**Weather.** Use the exact same weather. Build an EPW from the exported CSV in a GhPython component (ladybug-core):

```python
from ladybug.epw import EPW
import csv

rows = list(csv.DictReader(open(csv_path)))
epw = EPW.from_missing_values()
epw.location.latitude, epw.location.longitude = lat, lon
epw.location.time_zone = tz  # hours from GMT, e.g. -5 for New York
shift = -int(tz)  # EPW hours are local standard time; the CSV is GMT
col = lambda name: [float(rows[(i + shift) % 8760][name] or 0) for i in range(8760)]
epw.dry_bulb_temperature.values = col("outside_C")
epw.dew_point_temperature.values = col("dew_point_C")
epw.wind_speed.values = col("wind_10m_ms")
epw.wind_direction.values = col("wind_from_deg")
epw.global_horizontal_radiation.values = col("ghi_Wm2")
epw.direct_normal_radiation.values = col("dni_Wm2")
epw.diffuse_horizontal_radiation.values = col("dhi_Wm2")
epw.save(epw_path)
```

**Model.** Match the `building`, `envelope` and `hourly` sections of the JSON:

| Flow State | Honeybee |
| --- | --- |
| Massing, one zone per storey | *HB Room from Solid* on the massing, split at the storey height (4.27 m) |
| 40% glazing | *HB Apertures by Ratio*, 0.4 on every wall |
| U-values (walls 0.35, windows 1.8, roof 0.25, ground 0.3) and glass g = 0.4 | *HB Opaque Construction* / *HB Window Construction* with those values; blinds can be approximated by lowering the SHGC to 0.4 × 0.7 = 0.28 |
| 20 W/m² gains, 8:00–18:00 every day; 2 W/m² otherwise | *HB Program* with lighting + equipment + people adding to 20 W/m², on a schedule matching those hours (local solar time ≈ local standard time ± the longitude offset) |
| Fresh air 0.5 l/s·m², leakage 0.2 ach | *HB Ventilation* 0.0005 m³/s·m²; *HB Infiltration* matched to 0.2 ach |
| Air conditioning to 26 °C on working hours, drying to 50% RH | *HB Ideal Air System*: cooling setpoint 26 °C on that schedule (no heating), dehumidification setpoint 50% |
| Medium thermal mass | A concrete floor slab and internal mass, or the closest default construction set |

**Compare.** Run *HB Annual Loads* or a full simulation and read the yearly ideal-air **sensible + latent cooling** (kWh). Flow State's figure is `results.coolingKWh` in the JSON, or the sum of `ref_sensible_W + ref_latent_W` in the CSV divided by 1000.

> **Cooling need factor** = EnergyPlus cooling ÷ Flow State cooling

Also plot both hourly profiles for a hot week. If the totals match but the peaks are shifted in time, the thermal mass differs. If summer and winter disagree in different directions, check the glazing and the sun.

---

## Check 2: the tunnels' airflow (CFD)

This compares the air through the tunnels for one wind direction.

**Tools.** Eddy3D (built on OpenFOAM, a Grasshopper plugin) or Butterfly (Ladybug Tools).

**Model.** Import the exported .3dm and use the **Massing** and **Wind tunnels** layers. Subtract the tunnels from the massing so the tunnels are open passages, and add the neighbouring buildings if the site has close neighbours. Set the inlet wind profile for the terrain in `wind.terrain` (power-law exponent 0.14, 0.22 or 0.33) at a reference speed, e.g. 5 m/s at 10 m. Use the direction that drives the most air in `tunnels.perDirection`.

**Compare.** Measure the volume flow through each tunnel opening in CFD and sum the inflows (Q<sub>CFD</sub>, m³/s). Flow State's equivalent is

> Q<sub>FS</sub> = 5 m/s × Σ over storeys (heightFactor × usedPerStorey)

for that direction, using `wind.heightFactors` and `tunnels.perDirection[…].usedPerStorey` from the JSON.

> **Tunnel airflow factor** = Q<sub>CFD</sub> ÷ Q<sub>FS</sub>

Repeat for two or three directions if you can, and use the average. A factor well below 1 is expected: potential flow has no friction or separation, and the 0.6 discharge coefficient only partly accounts for that.

---

## Check 3 (optional): comfort hours

For the free-running tunnel building, run Honeybee with the tunnels as openings (*HB Window Opening* with the airflow network), no air conditioning, and the same EPW. Then count working hours within the ASHRAE 55 adaptive limits with *LB Adaptive Comfort*. Compare the result with the panel's "working hours comfortable without air conditioning" before the breeze, i.e. the still-air share. The breeze allowance has no direct EnergyPlus equivalent.

---

## Enter the factors

Under **Cost savings → Check and calibrate**, set **Cooling need ×** and **Tunnel airflow ×**. The panel then shows a *Calibrated* line, and every number in it uses the factors. Record what you found here, so the next person knows which buildings the factors came from:

| Date | Site | Massing | Cooling need × | Tunnel airflow × | Notes |
| --- | --- | --- | --- | --- | --- |
| | | | | | |
