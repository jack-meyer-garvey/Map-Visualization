# run_once_get_geometry.py
# Run from your project folder: python run_once_get_geometry.py
# Requires: pip install pyshp requests

import requests, zipfile, io, json, shapefile

print("Downloading Census shapefile...")
url = "https://www2.census.gov/geo/tiger/GENZ2020/shp/cb_2020_06_tract_500k.zip"
r = requests.get(url)
r.raise_for_status()

print("Extracting...")
z = zipfile.ZipFile(io.BytesIO(r.content))
z.extractall("_tmp_census")

print("Converting to GeoJSON, filtering to San Diego County...")
sf = shapefile.Reader("_tmp_census/cb_2020_06_tract_500k.shp")
fields = [f[0] for f in sf.fields[1:]]

features = []
for rec in sf.shapeRecords():
    props = dict(zip(fields, rec.record))
    if props.get("COUNTYFP") != "073":
        continue
    geom = rec.shape.__geo_interface__
    features.append({"type": "Feature", "properties": props, "geometry": geom})

geojson = {"type": "FeatureCollection", "features": features}

with open("geometry.json", "w") as f:
    json.dump(geojson, f)

print(f"Done. geometry.json written ({len(features)} San Diego tracts).")