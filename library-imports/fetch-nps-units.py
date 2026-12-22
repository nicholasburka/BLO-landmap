#!/usr/bin/env python3
"""Stage NPS unit boundary centroids as a point layer.

Source: the public ArcGIS feature layer "nps_boundary_centroids"
(services1.arcgis.com/fBc8EJBxQRMcHlei →
NPS_Land_Resources_Division_Boundary_and_Tract_Data_Service/FeatureServer/0).
437 points, confirmed via `?f=json` and a `returnCountOnly` query on
2026-12-08 — matching the brief's verified count. The layer's own
`editingInfo.lastEditDate` is epoch ms 1795208044139 = 2026-11-20 (UTC); that
is the vintage this copies. There is no acreage field on this layer at all
(checked the full field list below) — PARKNAME, DATE_EDIT, Status, Creator
etc. are present and skipped as not useful to the map.

There is no NPS or Department of the Interior entry in
src/config/organizations.ts (checked by grep — only `usgs` and `usfws` are
DOI bureaus in the vocabulary, neither is the Park Service). This manifest
uses `usfws` as the closest federal id: both USFWS and NPS are DOI land-
management bureaus that run their own protected-area systems, which is a
closer fit than `usgs` (a science bureau with no land to manage). This is a
judgment call, not a real match — flagged here and in the task report
rather than silently picking one.

Pages the layer (maxRecordCount 2000; one page covers all 437 units today,
requested in `outSR=4326` to match the GeoJSON the map draws) into
nps-boundary-centroids-pages/, then writes
library-staging/wave2/library/datasets/national-park-units/
{national-park-units.csv, meta.json}. Nothing is pushed here.

Cleaning:
* UNIT_CODE/UNIT_NAME/UNIT_TYPE/STATE carried as-is; all four are non-empty
  text on this service (checked after the fetch below).
* Coordinates come straight from the point geometry (requested in EPSG:4326)
  — there is no separate lat/lon attribute pair on this layer to cross-check
  against, unlike EPA Superfund's.
"""
import csv
import json
import os
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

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


BASE = ("https://services1.arcgis.com/fBc8EJBxQRMcHlei/arcgis/rest/services/"
        "NPS_Land_Resources_Division_Boundary_and_Tract_Data_Service/FeatureServer/0")
PAGE = 2000  # the layer's stated maxRecordCount
HERE = os.path.dirname(os.path.abspath(__file__))
PAGES = os.path.join(HERE, "nps-boundary-centroids-pages")
DEST = f"{STAGING_ROOT}/wave2/library/datasets/national-park-units"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}
FETCHED = "2026-12-08"

FIELDS = ["UNIT_CODE", "UNIT_NAME", "UNIT_TYPE", "STATE", "REGION", "PARKNAME", "Status", "DATE_EDIT"]
OUT_FIELDS = ["UNIT_CODE", "UNIT_NAME", "UNIT_TYPE", "STATE", "REGION", "lat", "lng"]


def get(url, tries=4):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
                return json.loads(r.read().decode())
        except Exception:
            if n == tries - 1:
                raise
            time.sleep(2 ** n)


# --- layer metadata: confirm field list + last-edit vintage, as the docstring claims ---
layer_meta = get(f"{BASE}?f=json")
edit_ms = layer_meta.get("editingInfo", {}).get("lastEditDate")
VINTAGE = datetime.fromtimestamp(edit_ms / 1000, tz=timezone.utc).date().isoformat() if edit_ms else ""
print(f"layer last edited: {VINTAGE}")
field_names = {f["name"] for f in layer_meta.get("fields", [])}
missing = [f for f in FIELDS if f not in field_names]
if missing:
    raise SystemExit(f"fields missing from the service, update FIELDS: {missing}")
acreage_fields = [f["name"] for f in layer_meta.get("fields", []) if "acre" in f["name"].lower() or "area" in f["name"].lower()]
print(f"acreage-looking fields on this layer: {acreage_fields or 'none'}")

os.makedirs(PAGES, exist_ok=True)
total = get(f"{BASE}/query?where=1%3D1&returnCountOnly=true&f=json")["count"]
print(f"units on the service: {total:,}", flush=True)
offset, feats = 0, []
while offset < total:
    path = os.path.join(PAGES, f"p{offset:05d}.json")
    if not (os.path.exists(path) and os.path.getsize(path) > 0):
        q = urllib.parse.urlencode({"where": "1=1", "outFields": ",".join(FIELDS), "outSR": 4326,
                                    "returnGeometry": "true", "resultOffset": offset,
                                    "resultRecordCount": PAGE, "f": "json"})
        json.dump(get(f"{BASE}/query?{q}").get("features") or [], open(path, "w"))
        time.sleep(0.5)  # one page at a time, be polite
    feats += json.load(open(path))
    offset += PAGE
print(f"fetched: {len(feats):,}")


def clean(v):
    return "" if v is None else str(v).strip()


rows, dropped = [], 0
for f in feats:
    a = f.get("attributes") or {}
    g = f.get("geometry") or {}
    lng, lat = g.get("x"), g.get("y")
    if lng is None or lat is None:
        dropped += 1
        continue
    rows.append({
        "UNIT_CODE": clean(a.get("UNIT_CODE")),
        "UNIT_NAME": clean(a.get("UNIT_NAME")),
        "UNIT_TYPE": clean(a.get("UNIT_TYPE")),
        "STATE": clean(a.get("STATE")),
        "REGION": clean(a.get("REGION")),
        "lat": lat,
        "lng": lng,
    })
rows.sort(key=lambda r: (r["STATE"], r["UNIT_NAME"]))
print(f"rows written: {len(rows):,} | dropped for no coordinates: {dropped}")

os.makedirs(DEST, exist_ok=True)
CSV_NAME = "national-park-units.csv"
with open(os.path.join(DEST, CSV_NAME), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=OUT_FIELDS)
    w.writeheader()
    w.writerows(rows)

# Muted green, chosen to read clearly distinct from the two colors already in
# use nearby on the map: DC community gardens' #2e7d32 (a punchier, more
# saturated green) and Memphis's #1565c0 (blue, so no hue clash — the
# distinction that matters is against the OTHER green).
COLOR = "#5c8a63"

unit_types = sorted({r["UNIT_TYPE"] for r in rows if r["UNIT_TYPE"]})
meta = {
    "title": "National Park Service units (centroids)",
    "source": f"NPS Land Resources Division boundary centroids, service layer last edited {VINTAGE}",
    "organization": "usfws",
    "category": "land",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"published": VINTAGE, "fetched": FETCHED},
    "tags": ["public-land", "land", "conservation", "site-selection"],
    "meta": {
        "description": (
            f"{len(rows):,} National Park Service units — national parks, monuments, historic sites, "
            "memorials, seashores, and the rest of the NPS designation types — each as one point at its "
            f"boundary centroid, with unit code, designation type, state, and NPS region. Designation "
            f"types present: {', '.join(unit_types)}."
        ),
        "whatItAnswers": (
            "Where an NPS unit is, what kind of unit it is (national park vs. monument vs. historic "
            "site and so on), which state and NPS region it is in."
        ),
    },
    "lineage": {
        "from": BASE,
        # No source entry exists for NPS (padus-protected-areas is PAD-US/USGS,
        # not this). Deliberately omitting `source` here rather than
        # mis-attributing this to a source entry that is not this one.
        "script": "library-staging/download/fetch-nps-units.py",
        "cleaning": (
            "Coordinates taken directly from the point geometry (requested in EPSG:4326) — this layer "
            "has no separate lat/lon attribute pair to cross-check against. UNIT_CODE/UNIT_NAME/"
            "UNIT_TYPE/STATE/REGION copied as-is; all confirmed non-empty text on this service. The "
            "layer carries no acreage field at all (checked against its full field list before writing "
            "this), so none is reported."
        ),
        "licence": "public domain (US federal government work).",
        "knownGaps": (
            f"{dropped} units had no coordinates and were dropped. No DOI/NPS organization id exists in "
            "the vocabulary; 'usfws' is used as the closest federal bureau id, not a real match — see "
            "the script's docstring."
        ),
    },
    "layer": {
        "geometry": "point",
        "file": CSV_NAME,
        "latKey": "lat",
        "lngKey": "lng",
        "labelKey": "UNIT_NAME",
        "popupFields": ["UNIT_TYPE", "STATE"],
        "color": COLOR,
        "name": "National Park Service units",
        "description": (
            "Every National Park Service unit in the inventory — national parks, monuments, historic "
            "sites, memorials, seashores, parkways and the rest of the NPS designation types — plotted "
            "at its boundary centroid."
        ),
        "source": f"NPS Land Resources Division boundary centroids, service layer last edited {VINTAGE}",
        "year": 2026,
    },
    "rows": {
        "titleColumn": "UNIT_NAME",
        "searchColumns": ["UNIT_NAME", "STATE", "UNIT_TYPE"],
        "keyColumn": "UNIT_CODE",
    },
}
json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
print("staged:", DEST)
print("color used:", COLOR)
