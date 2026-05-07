#!/usr/bin/env python3
"""
run_once_get_geometry_mankato.py
─────────────────────────────────
Downloads 2020 Census tract boundaries for Mankato, MN, filters to the
specific tracts requested by the research advisor, and writes geometry.json.

Run once from the project folder:
    python run_once_get_geometry_mankato.py

Requires: pip install pyshp requests
"""

import requests
import zipfile
import io
import json
import os
import shutil
import shapefile

# ── Config ────────────────────────────────────────────────
STATE_FIPS  = '27'   # Minnesota
COUNTY_FIPS = '013'  # Blue Earth County (contains Mankato)

# Tracts requested by the advisor:
#   1703.00 – 1708.00 (six tracts), plus 1711.01, 1712.02, 1716.00
# Census tract codes are 6 digits, so e.g. 1703.00 → '170300', 1711.01 → '171101'.
WANTED_TRACT_CODES = {
    '170300', '170400', '170500', '170600', '170700', '170800',
    '171101', '171202', '171600',
}

# Census 2020 cartographic boundary shapefile for Minnesota
URL = 'https://www2.census.gov/geo/tiger/GENZ2020/shp/cb_2020_27_tract_500k.zip'

# ─────────────────────────────────────────────────────────
script_dir = os.path.dirname(os.path.abspath(__file__))
tmp_dir    = os.path.join(script_dir, '_tmp_census_mn')
out_path   = os.path.join(script_dir, 'geometry.json')

print(f"Downloading Census shapefile for Minnesota...")
r = requests.get(URL)
r.raise_for_status()

print("Extracting...")
z = zipfile.ZipFile(io.BytesIO(r.content))
z.extractall(tmp_dir)

print("Filtering tracts...")
sf = shapefile.Reader(os.path.join(tmp_dir, 'cb_2020_27_tract_500k.shp'))
fields = [f[0] for f in sf.fields[1:]]

features = []
for rec in sf.shapeRecords():
    props = dict(zip(fields, rec.record))

    if props.get('COUNTYFP') != COUNTY_FIPS:
        continue
    if props.get('TRACTCE') not in WANTED_TRACT_CODES:
        continue

    geom = rec.shape.__geo_interface__
    features.append({
        'type':       'Feature',
        'properties': props,
        'geometry':   geom,
    })

geojson = {'type': 'FeatureCollection', 'features': features}

# Close the shapefile reader so Windows releases its file locks before rmtree
sf.close()

with open(out_path, 'w') as f:
    json.dump(geojson, f)

# Report
print(f"\nWrote geometry.json with {len(features)} tracts:")
for feat in features:
    p = feat['properties']
    print(f"  GEOID {p['GEOID']}  Tract {p['NAME']}")

if len(features) != len(WANTED_TRACT_CODES):
    print(f"\n⚠ Expected {len(WANTED_TRACT_CODES)} tracts but got {len(features)}.")
    print("  Some tract codes may have changed in the 2020 vintage —")
    print("  check the FFIEC map at https://geomap.ffiec.gov/ffiecgeomap/")

# Clean up the extracted shapefile folder — geometry.json is all we need
shutil.rmtree(tmp_dir, ignore_errors=True)
print(f"\nCleaned up {tmp_dir}")