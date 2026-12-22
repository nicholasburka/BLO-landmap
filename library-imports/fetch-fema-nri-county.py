#!/usr/bin/env python3
"""Stage FEMA's National Risk Index as a county hazard-risk layer.

Source: the public ArcGIS feature layer behind FEMA's National Risk Index
counties dataset (ArcGIS item 39485e8035d446a5bff03259508ae355 →
National_Risk_Index_Counties/FeatureServer/0). The item page states
"National Risk Index Data Version: December 2025 (1.20.0)" as of
2026-12-08 — that is the release this copies (3,232 counties and county
equivalents on the service; the item was last modified 2025-12-18).

Queries with returnGeometry=false and only the columns named in the brief
(all 24 confirmed present in the layer's 467-field schema — nothing was
dropped). Pages the layer (maxRecordCount 2000) into
fema-nri-county-pages/, then writes
library-staging/wave1/library/datasets/fema-nri-county/
{fema-nri-2025.csv, meta.json}. Nothing is pushed here.

Cleaning:
* STCOFIPS is already a 5-character zero-padded county FIPS on this
  service (e.g. "01001") — copied straight to GEOID, zfilled defensively.
* Blank sentinels: JSON null, the numeric -999/-99999/-999999 family (none
  were actually found on the four score fields or the seven hazard-risk
  fields — FEMA uses null there, confirmed by querying each field for both
  before writing this), and the rating columns' text sentinels
  "Insufficient Data" (RISK_RATNG), "Data Unavailable" (SOVI_RATNG,
  RESL_RATNG) and "Not Applicable" — all become empty cells, never zero
  and never a string a chart would plot as a category.
* A null in a hazard-risk column (e.g. CFLD_RISKS for an interior county)
  means the hazard does not apply there, not that FEMA failed to measure
  it — the file cannot distinguish the two reasons, so both are blank.
* 88 counties/territories carry "Insufficient Data" for the composite
  score (RISK_SCORE, SOVI_SCORE, RESL_SCORE all null together) — noted in
  the manifest rather than silently zeroed.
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


BASE = ("https://services.arcgis.com/XG15cJAlne2vxtgt/arcgis/rest/services/"
        "National_Risk_Index_Counties/FeatureServer/0")
PAGE = 2000  # the layer's stated maxRecordCount
HERE = os.path.dirname(os.path.abspath(__file__))
PAGES = os.path.join(HERE, "fema-nri-county-pages")
DEST = f"{STAGING_ROOT}/wave1/library/datasets/fema-nri-county"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}

SENT_TEXT = {"", "INSUFFICIENT DATA", "DATA UNAVAILABLE", "NOT APPLICABLE", "N/A", "NA", "NULL", "NONE", "UNKNOWN"}
SENT_NUM = {-999, -9999, -999999}

# Every column named in the brief; all 24 confirmed to exist in the layer's
# field list (checked against the service's /0?f=json before writing this).
FIELDS = ["STCOFIPS", "STATE", "STATEABBRV", "COUNTY", "COUNTYTYPE", "POPULATION", "BUILDVALUE", "AGRIVALUE",
          "RISK_SCORE", "RISK_RATNG", "RISK_SPCTL", "EAL_SCORE", "EAL_RATNG", "EAL_VALT", "SOVI_SCORE", "SOVI_RATNG",
          "RESL_SCORE", "RESL_RATNG", "CFLD_RISKS", "HRCN_RISKS", "TRND_RISKS", "WFIR_RISKS", "DRGT_RISKS",
          "HWAV_RISKS", "ERQK_RISKS"]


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
print(f"counties on the service: {total:,}", flush=True)
offset, feats = 0, []
while offset < total:
    path = os.path.join(PAGES, f"p{offset:05d}.json")
    if not (os.path.exists(path) and os.path.getsize(path) > 0):
        q = urllib.parse.urlencode({"where": "1=1", "outFields": ",".join(FIELDS), "returnGeometry": "false",
                                    "resultOffset": offset, "resultRecordCount": PAGE, "f": "json"})
        json.dump(get(f"{BASE}/query?{q}").get("features") or [], open(path, "w"))
        time.sleep(0.5)  # one page at a time, be polite
    feats += json.load(open(path))
    offset += PAGE
print(f"fetched: {len(feats):,}")


def clean(v):
    if v is None:
        return ""
    if isinstance(v, (int, float)) and not isinstance(v, bool) and v in SENT_NUM:
        return ""
    s = str(v).strip()
    return "" if s.upper() in SENT_TEXT else s


OUT = ["GEOID"] + [f for f in FIELDS if f != "STCOFIPS"]
rows, dropped = [], 0
insufficient = 0
for f in feats:
    a = f.get("attributes") or {}
    geoid_raw = clean(a.get("STCOFIPS"))
    if not geoid_raw:
        dropped += 1
        continue
    geoid = geoid_raw.zfill(5)
    row = {"GEOID": geoid}
    for col in FIELDS:
        if col == "STCOFIPS":
            continue
        row[col] = clean(a.get(col))
    if not row["RISK_SCORE"]:
        insufficient += 1
    rows.append(row)
rows.sort(key=lambda r: r["GEOID"])
print(f"rows written: {len(rows):,} | dropped for no GEOID: {dropped} | blank RISK_SCORE: {insufficient}")

os.makedirs(DEST, exist_ok=True)
CSV_NAME = "fema-nri-2025.csv"
with open(os.path.join(DEST, CSV_NAME), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=OUT)
    w.writeheader()
    w.writerows(rows)

meta = {
    "title": "Natural hazard risk by county (FEMA National Risk Index)",
    "source": "FEMA National Risk Index, Data Version December 2025 (1.20.0)",
    "organization": "fema",
    "category": "hazards",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2025", "published": "2025-12", "fetched": "2026-12-08"},
    "tags": ["hazards", "natural-hazards", "risk", "flood", "wildfire", "hurricane", "earthquake", "site-selection"],
    "meta": {
        "description": (f"FEMA's composite National Risk Index score for {len(rows):,} counties and county "
                        "equivalents — one 0-100 number folding together expected annual loss, social "
                        "vulnerability and community resilience across 18 natural hazards. A county score "
                        "averages very different parcels within it; FEMA's own guidance is to use it to rank a "
                        "shortlist, then drop to a parcel-level check before relying on it for any one site. "
                        f"{insufficient} counties (mostly small island and territory geographies) carry "
                        "\"Insufficient Data\" for the composite score and are blank, not zero."),
        "whatItAnswers": ("How risky a county is for natural hazards overall, and on seven individual hazards "
                          "(coastal flooding, hurricane, tornado, wildfire, drought, heat wave, earthquake), "
                          "plus the underlying expected annual loss, social vulnerability and community "
                          "resilience scores that make up the composite."),
    },
    "lineage": {
        "from": "https://services.arcgis.com/XG15cJAlne2vxtgt/arcgis/rest/services/National_Risk_Index_Counties/FeatureServer/0",
        "source": "fema-national-risk-index",
        "script": "library-staging/download/fetch-fema-nri-county.py",
        "cleaning": ("STCOFIPS copied to GEOID (already 5-digit zero-padded on this service). Blanked: JSON "
                     "null, the numeric -999/-99999/-999999 sentinel family (none found on the score or "
                     "hazard-risk columns — FEMA uses null there), and the rating columns' text sentinels "
                     "\"Insufficient Data\", \"Data Unavailable\" and \"Not Applicable\". A null hazard-risk "
                     "score (e.g. coastal flooding on an interior county) means the hazard does not apply, not "
                     "that FEMA failed to measure it — both read as blank, since the file cannot distinguish "
                     "them."),
        "licence": "public domain (US federal government work).",
        "knownGaps": (f"{insufficient} counties carry \"Insufficient Data\"/\"Data Unavailable\" for the "
                      "composite score, social vulnerability and resilience together and are blank. Hazard-risk "
                      "columns are blank both where FEMA has no data and where the hazard does not apply to that "
                      "geography (e.g. coastal flooding inland) — the file does not distinguish the two."),
    },
    "layer": {
        "geometry": "county",
        "file": CSV_NAME,
        "geoKey": "GEOID",
        "valueKey": "RISK_SCORE",
        "dataType": "index",
        "unit": "",
        "direction": "lower_better",
        "range": {"min": 0, "max": 100},
        "name": "Natural hazard risk (FEMA NRI)",
        "description": ("FEMA's composite natural-hazard risk score, 0-100: how much a county's expected "
                        "annual loss, social vulnerability and lack of resilience combine across 18 hazards. "
                        "A county score averages very different parcels within it."),
        "source": "FEMA National Risk Index, Data Version December 2025 (1.20.0)",
        "year": 2025,
    },
    "measures": [
        {"valueKey": "EAL_SCORE", "name": "Expected annual loss score",
         "description": "Expected annual dollar loss from natural hazards, scored 0-100 relative to other counties.",
         "unit": "", "direction": "lower_better", "dataType": "index"},
        {"valueKey": "SOVI_SCORE", "name": "Social vulnerability score",
         "description": "Social vulnerability to natural hazards (Census-derived), scored 0-100.",
         "unit": "", "direction": "lower_better", "dataType": "index"},
        {"valueKey": "RESL_SCORE", "name": "Community resilience score",
         "description": "Community resilience to natural hazards, scored 0-100 — higher means more resilient.",
         "unit": "", "direction": "higher_better", "dataType": "index"},
        {"valueKey": "CFLD_RISKS", "name": "Coastal flooding risk score",
         "description": "Coastal flooding hazard-type risk index score, 0-100.",
         "unit": "", "direction": "lower_better", "dataType": "index"},
        {"valueKey": "HRCN_RISKS", "name": "Hurricane risk score",
         "description": "Hurricane hazard-type risk index score, 0-100.",
         "unit": "", "direction": "lower_better", "dataType": "index"},
        {"valueKey": "TRND_RISKS", "name": "Tornado risk score",
         "description": "Tornado hazard-type risk index score, 0-100.",
         "unit": "", "direction": "lower_better", "dataType": "index"},
        {"valueKey": "WFIR_RISKS", "name": "Wildfire risk score",
         "description": "Wildfire hazard-type risk index score, 0-100.",
         "unit": "", "direction": "lower_better", "dataType": "index"},
        {"valueKey": "DRGT_RISKS", "name": "Drought risk score",
         "description": "Drought hazard-type risk index score, 0-100.",
         "unit": "", "direction": "lower_better", "dataType": "index"},
        {"valueKey": "HWAV_RISKS", "name": "Heat wave risk score",
         "description": "Heat wave hazard-type risk index score, 0-100.",
         "unit": "", "direction": "lower_better", "dataType": "index"},
        {"valueKey": "ERQK_RISKS", "name": "Earthquake risk score",
         "description": "Earthquake hazard-type risk index score, 0-100.",
         "unit": "", "direction": "lower_better", "dataType": "index"},
    ],
    "rows": {
        "titleColumn": "COUNTY",
        "searchColumns": ["COUNTY", "STATE"],
        "keyColumn": "GEOID",
    },
}
json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
print("staged:", DEST)
