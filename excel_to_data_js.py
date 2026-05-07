#!/usr/bin/env python3
"""
excel_to_data_js.py
───────────────────
Converts the advisor's housesNumber.xlsx into the dashboard's data.js format.

Input layout (single sheet, 10 rows × 94 columns):
    Row 0:  TractID | "beta values for s_1:" + 30 β samples
                   | "beta values for s_2:" + 30 β samples
                   | "beta values for s_3:" + 30 β samples
    Rows 1-9: tract code (e.g. 1703.00) + 31 s1 values + 31 s2 + 31 s3

The 31 raw β samples (0, 3.333, 6.667, ..., 100) are truncated to integers
(0, 3, 6, 10, 13, ..., 100), all distinct.  Between sample points the value
is held constant — step-function semantics — so the resulting 101-entry
series fills cleanly with no gaps.

Run from the project folder:
    python excel_to_data_js.py

Requires: pip install pandas openpyxl
"""

import json
import os
import sys
import pandas as pd

# ── Config ────────────────────────────────────────────────
EXCEL_FILE  = 'housesNumber.xlsx'
GEOMETRY    = 'geometry.json'
OUTPUT      = 'data.js'

P           = 100   # max β value; fixed by the data source
NUM_STATES  = 3     # s1, s2, s3

# ─────────────────────────────────────────────────────────
script_dir = os.path.dirname(os.path.abspath(__file__))

excel_path = os.path.join(script_dir, EXCEL_FILE)
geo_path   = os.path.join(script_dir, GEOMETRY)
out_path   = os.path.join(script_dir, OUTPUT)

if not os.path.exists(excel_path):
    sys.exit(f"ERROR: {EXCEL_FILE} not found in project folder.")
if not os.path.exists(geo_path):
    sys.exit(f"ERROR: {GEOMETRY} not found.  Run run_once_get_geometry_mankato.py first.")

# ── Read raw Excel without header inference ──────────────
df = pd.read_excel(excel_path, header=None)
print(f"Loaded {EXCEL_FILE}: {df.shape[0]} rows × {df.shape[1]} columns")

# ── Locate the three column blocks ───────────────────────
# Row 0 contains "beta values for s_1:" / s_2 / s_3 labels at the start
# of each block, followed by 30 β values.  Each block is 31 columns wide.
header_row = df.iloc[0]
block_starts = {}

for col_idx, val in enumerate(header_row):
    if isinstance(val, str):
        for s in ('s_1', 's_2', 's_3'):
            if s in val:
                block_starts[s] = col_idx
                break

for s in ('s_1', 's_2', 's_3'):
    if s not in block_starts:
        sys.exit(f"ERROR: could not find '{s}' header in row 0 of {EXCEL_FILE}")

print(f"Block starts: s_1=col {block_starts['s_1']}, "
      f"s_2=col {block_starts['s_2']}, s_3=col {block_starts['s_3']}")

# ── Extract raw β samples & truncate to integers ─────────
# β samples are 31 values in columns [block_start .. block_start+30].
# The header cell holds the "beta values for s_X:" label but the FIRST β
# value (0) is implicit there — actual β values are at cols [start+1 .. start+30],
# only 30 numbers, BUT the first data column also represents β=0.
# Looking at the header row: col block_start IS the s1 label; col block_start+1
# is β=0; col block_start+30 is β=100.  So 30 numeric headers, but inspection
# shows there are actually 31 β samples per block (label + 30 numbers, where
# the label cell aligns with β=0 in the data row).
#
# Simplest correct read: the data row has 31 numeric values per block
# at columns [block_start .. block_start+30].  The β values for those 31
# columns are 0, 3.333, ..., 100.

raw_betas = [i * (P / 30) for i in range(31)]   # 0, 3.333, ..., 100
int_betas = [int(b) for b in raw_betas]
assert len(set(int_betas)) == 31, "Truncated β values must be distinct"

# ── Load valid GEOIDs from geometry.json ─────────────────
with open(geo_path) as f:
    geo = json.load(f)

geoid_by_tract_code = {}   # '170300' → '27013170300'
for feat in geo['features']:
    props = feat['properties']
    tract_code = props.get('TRACTCE')   # e.g. '170300'
    geoid      = props.get('GEOID')     # e.g. '27013170300'
    if tract_code and geoid:
        geoid_by_tract_code[tract_code] = geoid

print(f"Loaded {len(geoid_by_tract_code)} GEOIDs from {GEOMETRY}")

# ── Walk data rows ───────────────────────────────────────
tracts = {}
unmatched = []

for row_idx in range(1, df.shape[0]):
    row = df.iloc[row_idx]

    # Tract code — e.g. 1703.00.  Convert to 6-digit zero-padded census format.
    raw_id = row.iloc[0]
    if pd.isna(raw_id):
        continue

    # Skip header rows or any non-numeric tract identifier
    try:
        raw_id_float = float(raw_id)
    except (ValueError, TypeError):
        continue

    # 1703.00 → '170300';  1711.01 → '171101'
    tract_code = f"{raw_id_float:.2f}".replace('.', '').zfill(6)

    if tract_code not in geoid_by_tract_code:
        unmatched.append(str(raw_id))
        continue

    geoid = geoid_by_tract_code[tract_code]

    # Pull 31 values per state from the corresponding block
    s1_vals = [int(row.iloc[block_starts['s_1'] + i]) for i in range(31)]
    s2_vals = [int(row.iloc[block_starts['s_2'] + i]) for i in range(31)]
    s3_vals = [int(row.iloc[block_starts['s_3'] + i]) for i in range(31)]

    # Build sample lookup: int_beta → [s1, s2, s3]
    sample_at = {
        int_betas[i]: [s1_vals[i], s2_vals[i], s3_vals[i]]
        for i in range(31)
    }

    # Fill all integer β from 0 to P with step-function carry-forward.
    # If β is between two samples, hold the value of the most recent sample.
    series = []
    last = [0, 0, 0]
    for b in range(P + 1):
        if b in sample_at:
            last = sample_at[b]
        series.append(list(last))

    tracts[geoid] = series
    print(f"  {raw_id} → {geoid}  "
          f"(s1 max={max(s1_vals)}, s2 max={max(s2_vals)}, s3 max={max(s3_vals)})")

# ── Warn on unmatched tracts ─────────────────────────────
if unmatched:
    print(f"\n⚠ {len(unmatched)} tract(s) in Excel did not match any GEOID:")
    for u in unmatched:
        print(f"    {u}")

# ── Write data.js ────────────────────────────────────────
state_fips  = geo['features'][0]['properties'].get('STATEFP',  '')
county_fips = geo['features'][0]['properties'].get('COUNTYFP', '')

sim_data = {
    'meta': {
        'P':           P,
        'vintage':     '2020',
        'state_fips':  state_fips,
        'county_fips': county_fips,
        'num_states':  NUM_STATES,
        'source':      EXCEL_FILE,
    },
    'tracts': tracts,
}

with open(out_path, 'w') as f:
    f.write('/**\n')
    f.write(f' * data.js — Generated by excel_to_data_js.py from {EXCEL_FILE}\n')
    f.write(f' * {len(tracts)} tracts | P={P} | states=s1..s{NUM_STATES}\n')
    f.write(' */\n\n')
    f.write('window.SIM_DATA = ')
    json.dump(sim_data, f, separators=(',', ':'))
    f.write(';\n')

print(f"\nWrote {len(tracts)} tracts to {OUTPUT}")
