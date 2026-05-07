# Data Format Specification

This document describes the exact format required for `data.js`, the file that connects the MATLAB/Python simulation pipeline to the visualization dashboard.

---

## What to produce

A JavaScript file named `data.js` that assigns a single object to `window.SIM_DATA`.

---

## Schema

```javascript
window.SIM_DATA = {

  meta: {
    P:           <integer>,   // Maximum β value. The slider will range 0 → P.
    vintage:     "2020",      // Census boundary year. Must be "2020".
    state_fips:  "27",        // Minnesota.
    county_fips: "013",       // Blue Earth County (contains Mankato).
    num_states:  3,           // s1, s2, s3.
  },

  tracts: {
    "<GEOID>": [              // Key: 11-digit Census GEOID string (see below)
      [s1, s2, s3],           // β = 0
      [s1, s2, s3],           // β = 1
      [s1, s2, s3],           // β = 2
      ...                     // one entry per β step
      [s1, s2, s3],           // β = P
    ],
    "<GEOID>": [ ... ],
    ...
  }

};
```

---

## Rules

**Array length:** Each GEOID's array must have exactly `P + 1` entries (indices 0 through P inclusive).

**State values:** Each entry is `[s1, s2, s3]` — three numbers, always present. Use `0` for inactive states. Values are treated as raw numbers and displayed as-is on the map.

**Inactive tracts:** A tract where all three values are `0` at a given β is rendered as transparent (basemap shows through). You do not need to include tracts that are always inactive — simply omit their GEOID from the `tracts` dictionary.

**File format:** The file must assign to `window.SIM_DATA` (not `module.exports`, not a plain JSON file). This is so it can be loaded as a `<script>` tag without a fetch request.

---

## GEOID

GEOID is the Census Bureau's permanent 11-digit tract identifier. It is the join key between your data and the map geometry. **Do not use OBJECTID** — that is an ArcGIS row number that changes between data sources.

```
GEOID = State FIPS (2) + County FIPS (3) + Tract code (6)

Example:  "27013170300"
           27      → Minnesota
             013   → Blue Earth County
                170300 → Census Tract 1703.00
```

All Mankato tracts in this project begin with `27013`. The tract code is always 6 digits, zero-padded.

| Tract name | GEOID |
|---|---|
| 1703.00 | `27013170300` |
| 1704.00 | `27013170400` |
| 1705.00 | `27013170500` |
| 1706.00 | `27013170600` |
| 1707.00 | `27013170700` |
| 1708.00 | `27013170800` |
| 1711.01 | `27013171101` |
| 1712.02 | `27013171202` |
| 1716.00 | `27013171600` |

**In Python**, ensure GEOIDs are output as zero-padded strings, not integers:
```python
# tract codes with decimal: 1703.00 → "170300"; 1711.01 → "171101"
geoid = f"27013{tract_code_str.replace('.', '').zfill(6)}"
```

The full list of valid GEOIDs can also be obtained from `geometry.json` (already in the project folder):
```python
import json
with open("geometry.json") as f:
    geo = json.load(f)
valid_geoids = [feat["properties"]["GEOID"] for feat in geo["features"]]
```

---

## Minimal example

```javascript
window.SIM_DATA = {
  meta: { P: 10, vintage: "2020", state_fips: "27", county_fips: "013", num_states: 3 },
  tracts: {
    "27013170300": [
      [0,0,0],   // β=0  inactive
      [0,0,0],   // β=1
      [0,0,0],   // β=2
      [0,0,0],   // β=3
      [0,0,0],   // β=4
      [3,0,0],   // β=5  s1 activates
      [3,0,0],   // β=6
      [3,0,0],   // β=7
      [3,2,0],   // β=8  s2 also activates → multi-state
      [3,2,0],   // β=9
      [3,2,0],   // β=10
    ],
  },
};
```
