# Spatial Simulation Dashboard — Architecture

**Project:** Compartmental Model Visualization Tool
**Geography:** San Diego County, CA — 2020 Census Tract Boundaries

---

## File Structure

```
project/
├── index.html         Application shell and layout
├── style.css          Visual theme and state color palette
├── script.js          All runtime logic: load, render, update, interact
├── data.js            Simulation payload (replace with real data when available)
└── geometry.json      Pre-downloaded census tract boundaries (see below)
```

No build step, no server required beyond a local static file server (e.g. VS Code Live Server).

---

## Geometry (`geometry.json`)

The map boundaries are sourced from the US Census Bureau's 2020 cartographic boundary shapefile, downloaded once and stored locally. This avoids CORS restrictions when serving the project locally and removes any runtime dependency on external APIs.

**How to regenerate `geometry.json`:**
Run `run_once_get_geometry.py` from the project folder. This downloads the California shapefile from the Census Bureau, filters to San Diego County (COUNTYFP `073`), and writes `geometry.json`. The script requires `pip install pyshp requests`.

The file contains 736 GeoJSON features. Each feature's `GEOID` property is an 11-digit string (e.g. `"06073009800"`) that serves as the join key between geometry and simulation data.

---

## Simulation Data (`data.js`)

The file exports a single object `window.SIM_DATA`. The `tracts` dictionary maps each GEOID to an array of state values indexed by β. See `DATA_FORMAT.md` for the full schema and backend requirements.

In prototype mode this file contains a small number of hardcoded test tracts. When real data is available, this file is replaced entirely — no other file changes.

---

## ID Alignment: GEOID vs OBJECTID

All join logic uses **GEOID**, not OBJECTID. OBJECTID is an ArcGIS row number that changes between servers and export operations. GEOID is the Census Bureau's permanent tract identifier and is consistent across TIGERweb, the SANDAG portal, shapefiles, and `geometry.json`. The backend pipeline must output GEOIDs as keys in `data.js`.

GEOID structure: `State FIPS (2) + County FIPS (3) + Tract code (6)` = 11 digits.
All San Diego 2020 tracts begin with `06073`.

---

## Rendering Pipeline

1. **Boot** — `script.js` validates `window.SIM_DATA` and sets the slider range from `meta.P`.
2. **Fetch** — `geometry.json` is loaded via `fetch('./geometry.json')` and filtered to `COUNTYFP === '073'`.
3. **Render** — D3 v7 projects GeoJSON features as SVG `<path>` elements using `d3.geoMercator`.
4. **Update** — on every slider tick, `updateMap(beta)` reads `simData[GEOID][beta]` for each tract and sets its SVG fill.

### State Colors

| State | Color  | Hex       |
|-------|--------|-----------|
| s1    | Red    | `#e05252` |
| s2    | Green  | `#52c97a` |
| s3    | Blue   | `#5287e0` |
| s4    | Yellow | `#e0c652` |

When a single state is active the tract fills with that state's solid color. When multiple states are active the tract fills with a diagonal stripe pattern combining those state colors. All 11 possible multi-state combinations have pre-defined SVG `<pattern>` elements in the SVG `<defs>`.

---

## Performance Notes

- `updateMap` runs in ~0.5ms per slider tick for 736 tracts — no throttling needed.
- Total load time is ~60ms (dominated by render at ~30ms).
- The main lever for further performance improvement would be pre-filtering `geometry.json` to only San Diego tracts at generation time, removing the client-side filter step entirely. This is minor given current timings.
