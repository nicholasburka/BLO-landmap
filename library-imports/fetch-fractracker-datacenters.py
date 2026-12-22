#!/usr/bin/env python3
"""Stage FracTracker's U.S. Data Centers Tracker as a point layer.

Source: the public ArcGIS feature layer behind FracTracker's tracker
(experience 5a4d072ad01449bba5698a80103fb909 → web map DC_Main → layer
"Data Center Summary"). 1,733 facilities on 2026-12-05; the layer was last
edited 2026-11-16. The UVA Data Center Ecosystem Tracker's facility inventory
is built from the same database.

Pages the layer (maxRecordCount 1000) into fractracker-datacenters-pages/,
then writes library-staging/industrial/library/datasets/data-centers-fractracker/
{data-centers.csv, meta.json}. Nothing is pushed here.

Cleaning, all visible in the file the map draws:
* 'Unknown' and blanks become empty cells (the runbook's sentinel rule).
* Two spellings of one size class ("Mega Campus"/"Mega campus") and of one
  answer ("yes"/"Yes") are folded together.
* Coordinates come from the attributes (lat/long, complete on every row) and
  are cross-checked against the geometry; a disagreement over 0.01° is reported.
"""
import os
import csv, json, os, time, urllib.parse, urllib.request

# --- portable roots (2026-12-21) -------------------------------------------
# These scripts used to hardcode one laptop's paths. REPO_ROOT is the checkout
# this file sits in; STAGING_ROOT is the scratch workspace beside it, where
# source downloads are cached and dataset trees are staged before a push.
# Override either with BLO_REPO / BLO_STAGING when the layout differs.
_HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.environ.get("BLO_REPO") or os.path.dirname(_HERE)
STAGING_ROOT = os.environ.get("BLO_STAGING") or os.path.join(
    os.path.dirname(os.path.dirname(REPO_ROOT)), "library-staging"
)
# ---------------------------------------------------------------------------


BASE = ("https://services.arcgis.com/jDGuO8tYggdCCnUJ/arcgis/rest/services/"
        "data_centers_v4_agol_all/FeatureServer/0")
PAGE = 1000
HERE = os.path.dirname(os.path.abspath(__file__))
PAGES = os.path.join(HERE, "fractracker-datacenters-pages")
DEST = f"{STAGING_ROOT}/industrial/library/datasets/data-centers-fractracker"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}
SENT = {"", "UNKNOWN", "NOT AVAILABLE", "N/A", "NA", "NULL", "NONE"}

def get(url, tries=4):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
                return json.loads(r.read().decode())
        except Exception:
            if n == tries - 1: raise
            time.sleep(2 ** n)

os.makedirs(PAGES, exist_ok=True)
total = get(f"{BASE}/query?where=1%3D1&returnCountOnly=true&f=json")["count"]
print(f"facilities on the service: {total:,}", flush=True)
offset, feats = 0, []
while offset < total:
    path = os.path.join(PAGES, f"p{offset:05d}.json")
    if not (os.path.exists(path) and os.path.getsize(path) > 0):
        q = urllib.parse.urlencode({"where": "1=1", "outFields": "*", "outSR": 4326, "returnGeometry": "true",
                                    "resultOffset": offset, "resultRecordCount": PAGE, "f": "json"})
        json.dump(get(f"{BASE}/query?{q}").get("features") or [], open(path, "w"))
    feats += json.load(open(path)); offset += PAGE
print(f"fetched: {len(feats):,}")

def clean(v):
    if v is None: return ""
    s = str(v).strip()
    return "" if s.upper() in SENT else s

SIZE = {"mega campus (>1,000 mw)": "Mega campus (>1,000 MW)"}
COLS = ["facility_id", "facility_name", "status", "operator_name", "tenant", "purpose", "sizerank", "mw", "mw_low",
        "mw_high", "power_source", "dedicated_power_plant", "number_of_generators", "cooling_source", "cooling_type",
        "facility_size_sqft", "property_size_acres", "project_cost", "expected_date_online", "community_pushback",
        "resistance_status", "nda", "address", "city", "county", "state", "zip", "location_confidence", "lat", "lng"]
rows, drift, dropped = [], 0, 0
for f in feats:
    a = f.get("attributes") or {}
    lat, lng = clean(a.get("lat")), clean(a.get("long"))
    if not lat or not lng:
        dropped += 1; continue
    g = f.get("geometry") or {}
    if g.get("x") is not None and (abs(float(lng) - g["x"]) > 0.01 or abs(float(lat) - g["y"]) > 0.01):
        drift += 1
    r = {c: clean(a.get(c)) for c in COLS if c not in ("lat", "lng")}
    r["lat"], r["lng"] = lat, lng
    r["sizerank"] = SIZE.get(r["sizerank"].lower(), r["sizerank"])
    r["community_pushback"] = r["community_pushback"].capitalize() if r["community_pushback"] else ""
    rows.append(r)
rows.sort(key=lambda r: (r["state"], r["facility_name"]))
print(f"rows written: {len(rows):,} | dropped for no coordinates: {dropped} | attribute/geometry drift >0.01°: {drift}")

os.makedirs(DEST, exist_ok=True)
with open(os.path.join(DEST, "data-centers.csv"), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=COLS); w.writeheader(); w.writerows(rows)

statuses = sorted({r["status"] for r in rows if r["status"]})
meta = {
    "title": "Data centers in the United States (FracTracker)",
    "source": "FracTracker Alliance, U.S. Data Centers Tracker (2026) — ArcGIS layer data_centers_v4_agol_all, last edited 2026-11-16, copied 2026-12-05",
    "organization": "FracTracker Alliance",
    "category": "environment",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2026", "published": "2026-11-16", "fetched": "2026-12-05"},
    "tags": ["data-centers", "energy", "industrial", "site-selection", "water"],
    "meta": {
        "description": (f"{len(rows):,} data-center facilities as points — operating, under construction, proposed, "
                        "expanding, suspended and cancelled — with operator, tenant, reported megawatts and size class, "
                        "power and cooling source, acreage, expected online date and whether the community is organizing "
                        "against it. Copied from FracTracker's public ArcGIS layer; the UVA Data Center Ecosystem Tracker "
                        "draws its facility inventory from the same database. Status values: " + ", ".join(statuses) + "."),
        "whatItAnswers": ("Which data centers are operating, under construction or proposed near a place, who runs them, "
                          "how much power they are reported to draw, and whether there is organized community opposition."),
    },
    "lineage": {
        "from": "https://services.arcgis.com/jDGuO8tYggdCCnUJ/arcgis/rest/services/data_centers_v4_agol_all/FeatureServer/0",
        "script": "library-staging/download/fetch-fractracker-datacenters.py",
        "cleaning": ("'Unknown' and blanks are empty cells; 'Mega Campus'/'Mega campus' and 'yes'/'Yes' folded together; "
                     "coordinates from the layer's lat/long attributes, cross-checked against the point geometry. "
                     f"{dropped} rows had no coordinates and were dropped."),
        "licence": "Not stated on the ArcGIS item. Internal use behind login; confirm reuse terms with FracTracker before any public layer.",
    },
    "layer": {
        "geometry": "point",
        "file": "data-centers.csv",
        "latKey": "lat",
        "lngKey": "lng",
        "labelKey": "facility_name",
        "popupFields": ["status", "operator_name", "sizerank", "mw", "power_source", "expected_date_online",
                        "community_pushback", "city", "state"],
        "color": "#2f6fdd",
        "name": "Data centers (FracTracker)",
        "description": "Every data center FracTracker tracks — operating, under construction or proposed — with operator, reported megawatts, power source and whether the community is pushing back.",
        "source": "FracTracker Alliance, U.S. Data Centers Tracker, 2026",
        "year": 2026,
    },
    "rows": {
        "titleColumn": "facility_name",
        "searchColumns": ["facility_name", "operator_name", "tenant", "city", "county", "state", "status"],
        "keyColumn": "facility_id",
    },
}
json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
print("staged:", DEST)
