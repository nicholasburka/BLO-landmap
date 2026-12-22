#!/usr/bin/env python3
"""Stage EPA LMOP's landfill gas energy PROJECTS (not every landfill) as a
point layer.

Source: sources/epa-lmop-landfills/meta.json, source.access[0]'s service
(geodata.epa.gov/.../AgSTAR/EPA_AgSTAR_LMOP/MapServer), which carries three
layers of landfill-gas-to-energy projects: 0 Direct (direct use), 1
Electricity, 2 Upgraded LFG (pipeline-quality gas). This is NOT the full
~2,600-landfill LMOP universe the source's workbook download covers — only
landfills with an operating energy project, which is why both the dataset
title and description say "landfill gas energy projects", not "landfills".

133 + 481 + 37 = 651 projects on 2026-12-08. The service exposes no
dataset-level edit date (checked .../MapServer/<n>?f=json -> editingInfo is
null on all three layers); its own description says these are
"currently operate[ing]" projects, so there is no single frozen vintage to
cite beyond today's copy and the source manifest's "two to three times a
year" update cadence (recorded, not invented, per DATA-AND-DEPLOY.md Sec3's
warning against turning a cadence into a fake single publish date).

Pages all three layers (maxRecordCount 1000 each, confirmed via ?f=json; one
page covers each today) into epa-lmop-projects-pages/, adds a readable
`project_category` column per layer, unions them, and dedupes any row that
is an EXACT duplicate (same lmopProjID AND every other kept field identical)
-- found NONE on 2026-12-08: the ~30 lmopProjIDs that repeat within a layer
turned out to be distinct physical landfills miscoded with the same id (own
address, own city, own waste-in-place), so they are kept as separate rows,
not folded together. Then writes
library-staging/wave1/library/datasets/landfill-gas-projects-lmop/
{landfill-gas-projects-lmop.csv, meta.json}. Nothing is pushed here.

There is no landfill-name field on this service. `label` is built as
`<Landfill_Owner_Org or Physical_Address or "Landfill"> (<City>, <State>)`.

Cleaning:
* 'Unknown' and blanks become empty cells (found on Ownership_Type).
* Coordinates come from the Latitude/Longitude attributes and are
  cross-checked against the point geometry (requested in EPSG:4326); a
  disagreement over 0.01 deg is reported, and a row with no coordinates is
  dropped rather than drawn at (0,0).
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


HOST = "https://geodata.epa.gov/arcgis/rest/services/AgSTAR/EPA_AgSTAR_LMOP/MapServer"
LAYERS = [(0, "direct use"), (1, "electricity"), (2, "upgraded gas")]
PAGE = 1000  # the layer's stated maxRecordCount
HERE = os.path.dirname(os.path.abspath(__file__))
PAGES = os.path.join(HERE, "epa-lmop-projects-pages")
DEST = f"{STAGING_ROOT}/wave1/library/datasets/landfill-gas-projects-lmop"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}
FETCHED = "2026-12-08"

SENT_TEXT = {"", "UNKNOWN", "NOT AVAILABLE", "N/A", "NA", "NULL", "NONE"}
SENT_NUM = {-999, -9999, -99999, -999999}

FIELDS = ["lmopProjID", "Current_Proj_Status", "Landfill_Owner_Org", "Ownership_Type", "Physical_Address",
          "City", "County", "State", "Zip_Code", "Latitude", "Longitude", "Year_Landfill_Opened",
          "Landfill_Closure_Yr", "Current_Landfill_Stat", "LFG_Collection_Sys", "Waste_Place",
          "LFG_Collected", "Project_Type_Cat"]
OUT_COLS = ["label", "project_category"] + [c for c in FIELDS if c != "lmopProjID"] + ["lmopProjID"]


def get(url, tries=4):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
                return json.loads(r.read().decode())
        except Exception:
            if n == tries - 1: raise
            time.sleep(2 ** n)


def clean(v):
    if v is None:
        return ""
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return "" if v in SENT_NUM else v
    s = str(v).strip()
    return "" if s.upper() in SENT_TEXT else s


os.makedirs(PAGES, exist_ok=True)
all_feats = []  # (feature, project_category)
for layer_id, category in LAYERS:
    base = f"{HOST}/{layer_id}"
    total = get(f"{base}/query?where=1%3D1&returnCountOnly=true&f=json")["count"]
    print(f"layer {layer_id} ({category}): {total:,} on the service", flush=True)
    offset, feats = 0, []
    while offset < total:
        path = os.path.join(PAGES, f"layer{layer_id}-p{offset:05d}.json")
        if not (os.path.exists(path) and os.path.getsize(path) > 0):
            q = urllib.parse.urlencode({"where": "1=1", "outFields": ",".join(FIELDS), "outSR": 4326,
                                        "returnGeometry": "true", "resultOffset": offset,
                                        "resultRecordCount": PAGE, "f": "json"})
            json.dump(get(f"{base}/query?{q}").get("features") or [], open(path, "w"))
            time.sleep(0.5)  # one page at a time, be polite
        feats += json.load(open(path))
        offset += PAGE
    print(f"  fetched: {len(feats):,}")
    all_feats += [(f, category) for f in feats]
print(f"union across all three layers: {len(all_feats):,}")

rows, dropped, drift, seen = [], 0, 0, set()
for f, category in all_feats:
    a = f.get("attributes") or {}
    lat, lng = a.get("Latitude"), a.get("Longitude")
    if lat is None or lng is None:
        dropped += 1
        continue
    g = f.get("geometry") or {}
    if g.get("x") is not None and (abs(float(lng) - g["x"]) > 0.01 or abs(float(lat) - g["y"]) > 0.01):
        drift += 1

    row = {col: clean(a.get(col)) for col in FIELDS if col not in ("lmopProjID", "Latitude", "Longitude")}
    row["lmopProjID"] = a.get("lmopProjID")
    row["Latitude"], row["Longitude"] = lat, lng
    row["project_category"] = category

    owner = row.get("Landfill_Owner_Org") or row.get("Physical_Address") or "Landfill"
    row["label"] = f"{owner} ({row.get('City','')}, {row.get('State','')})"

    key = tuple(row.get(c) for c in OUT_COLS)  # EXACT duplicate = every kept field matches
    if key in seen:
        continue
    seen.add(key)
    rows.append(row)

exact_dupes = len(all_feats) - dropped - len(rows)
rows.sort(key=lambda r: (r["State"], r["label"]))
print(f"rows written: {len(rows):,} | dropped for no coordinates: {dropped} | "
      f"exact duplicates removed: {exact_dupes} | attribute/geometry drift >0.01deg: {drift}")

os.makedirs(DEST, exist_ok=True)
CSV_NAME = "landfill-gas-projects-lmop.csv"
with open(os.path.join(DEST, CSV_NAME), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=OUT_COLS)
    w.writeheader()
    w.writerows(rows)

by_cat = {c: sum(1 for r in rows if r["project_category"] == c) for _, c in LAYERS}
meta = {
    "title": "Landfill gas energy projects (EPA LMOP)",
    "organization": "epa",
    "category": "environment",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2026", "fetched": FETCHED},
    "tags": ["environmental-risk", "air", "methane", "site-selection"],
    "meta": {
        "description": (f"{len(rows):,} landfill gas (LFG) energy projects currently operating in the United "
                        "States — direct use, electricity generation, and upgraded (pipeline-quality) gas — "
                        f"as points: {by_cat.get('direct use',0):,} direct use, "
                        f"{by_cat.get('electricity',0):,} electricity, {by_cat.get('upgraded gas',0):,} "
                        "upgraded gas. This is EPA LMOP's map service of landfills that already have an "
                        "operating energy project, NOT the full ~2,600-landfill LMOP universe (the agency's "
                        "separate workbook download covers every tracked landfill, with or without a "
                        "project). Each row carries the landfill's waste-in-place, open/closure years, "
                        "whether it collects landfill gas, and the ownership of the landfill itself."),
        "whatItAnswers": ("Where landfill-gas-to-energy projects operate, what kind (direct use, electricity, "
                          "or upgraded pipeline gas), who owns the landfill, whether the landfill is open or "
                          "closed, and how much waste is in place."),
    },
    "lineage": {
        "from": HOST,
        "source": "epa-lmop-landfills",
        "script": "library-staging/download/fetch-epa-lmop-projects.py",
        "cleaning": ("Layers 0/1/2 (Direct/Electricity/Upgraded LFG) paged separately, each tagged with a "
                     "readable project_category (direct use/electricity/upgraded gas) from Project_Type_Cat, "
                     "then unioned. There is no landfill-name field on this service, so `label` is built as "
                     "<Landfill_Owner_Org or Physical_Address, falling back to \"Landfill\"> (<City>, "
                     "<State>). Exact full-row duplicates are dropped; rows sharing an lmopProjID but "
                     "differing in any other field (observed on this service -- the id is not unique) are "
                     "kept, since they are distinct physical landfills miscoded with the same project id. "
                     "'Unknown' and blanks are empty cells. Coordinates taken from the Latitude/Longitude "
                     "attributes and cross-checked against the point geometry (requested in EPSG:4326). "
                     f"{dropped} rows had no coordinates and were dropped."),
        "licence": "public domain",
    },
    "layer": {
        "geometry": "point",
        "file": CSV_NAME,
        "latKey": "Latitude",
        "lngKey": "Longitude",
        "labelKey": "label",
        "popupFields": ["project_category", "Current_Proj_Status", "Current_Landfill_Stat",
                        "Landfill_Owner_Org", "City", "State"],
        "color": "#7c6a3f",
        "name": "Landfill gas energy projects (EPA LMOP)",
        "description": ("Landfills in the United States with an operating landfill gas energy project -- "
                        "direct use, electricity, or upgraded pipeline-quality gas -- not every landfill EPA "
                        "LMOP tracks."),
        "source": "EPA Landfill Methane Outreach Program, map service copied 2026-12-08 (project database "
                  "updated two to three times a year per the source manifest; no single service edit date "
                  "is exposed)",
        "year": 2026,
    },
    "rows": {
        "titleColumn": "label",
        "searchColumns": ["label", "City", "State", "Landfill_Owner_Org"],
        "keyColumn": "lmopProjID",
    },
}
json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
print("staged:", DEST)
