#!/usr/bin/env python3
"""Stage HUD's Qualified Opportunity Zones, rolled up from tract to county.

Source: the public ArcGIS feature layer behind HUD's Opportunity Zones
item (ArcGIS item ef143299845841f8abb95969c01f88b5 → layer 13 of
Opportunity_Zones/FeatureServer — note the layer id is 13, not 0; HUD's
layer ids on this service are not sequential). The item's description
states "Date of Coverage: 12/2019"; designations themselves were made
under Revenue Procedure 2018-16 and the item was created 2018-12-03, so
this stages 2018 as the designation year and 2019-12 as the service's own
coverage date (the item's 2026-02-24 "modified" timestamp is a metadata
touch, not a new round of designations — QOZ designations have been
static since 2018).

Queries with returnGeometry=false and outFields=GEOID10,STATE,COUNTY,
STUSAB,STATE_NAME,Rural. Pages the layer (maxRecordCount 2000, 8,765
designated tracts) into hud-oz-county-pages/, aggregates tracts to
counties, then writes
library-staging/wave1/library/datasets/opportunity-zones-county/
{opportunity-zones-2018.csv, meta.json}. Nothing is pushed here.

Aggregation:
* GEOID = STATE (2-digit) + COUNTY (3-digit), both already zero-padded on
  this service (checked against GEOID10's first five characters before
  writing this — zero mismatches in a sample).
* designated_tracts = count of tract rows for that county.
* rural_tracts = count where Rural == "Y" (the layer's only two values
  are "Y" and "N" — checked with returnDistinctValues before writing
  this; no blank/unknown case to handle).
* state = the county's STUSAB (postal abbreviation).

Every county that appears in this layer has at least one designated
tract, by construction — there is nothing to filter. A county with NO
designated tract is simply ABSENT from the output: it is not zero
designated tracts, it is zero rows, and fabricating a 0-tract row for
every other US county was deliberately not done (the brief is explicit
that absence must stay absence, since the map should draw it blank, not
as a zero-value county indistinguishable from "we checked and it's
zero" — see knownGaps below and the layer description).
"""
import os
import csv, json, os, time, urllib.parse, urllib.request
from collections import defaultdict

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


BASE = "https://services.arcgis.com/VTyQ9soqVukalItT/ArcGIS/rest/services/Opportunity_Zones/FeatureServer/13"
PAGE = 2000  # the layer's stated maxRecordCount
HERE = os.path.dirname(os.path.abspath(__file__))
PAGES = os.path.join(HERE, "hud-oz-county-pages")
DEST = f"{STAGING_ROOT}/wave1/library/datasets/opportunity-zones-county"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}
FIELDS = ["GEOID10", "STATE", "COUNTY", "STUSAB", "STATE_NAME", "Rural"]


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
print(f"designated tracts on the service: {total:,}", flush=True)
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

counties = {}  # GEOID -> {designated, rural, state}
dropped_no_geo, unexpected_rural = 0, 0
for f in feats:
    a = f.get("attributes") or {}
    state, county = (a.get("STATE") or "").strip(), (a.get("COUNTY") or "").strip()
    if not state or not county:
        dropped_no_geo += 1
        continue
    geoid = state.zfill(2) + county.zfill(3)
    rural_raw = (a.get("Rural") or "").strip().upper()
    if rural_raw not in ("Y", "N"):
        unexpected_rural += 1
    c = counties.setdefault(geoid, {"designated": 0, "rural": 0, "state": (a.get("STUSAB") or "").strip()})
    c["designated"] += 1
    if rural_raw == "Y":
        c["rural"] += 1
print(f"dropped (no state/county): {dropped_no_geo} | rows with unexpected Rural value: {unexpected_rural}")

OUT = ["GEOID", "state", "designated_tracts", "rural_tracts"]
rows = [{"GEOID": g, "state": v["state"], "designated_tracts": v["designated"], "rural_tracts": v["rural"]}
        for g, v in counties.items()]
rows.sort(key=lambda r: r["GEOID"])
all_rural = sum(1 for r in rows if r["rural_tracts"] == r["designated_tracts"])
print(f"counties with >=1 designated tract: {len(rows):,} | counties entirely rural: {all_rural:,} | "
      f"total designated tracts: {sum(r['designated_tracts'] for r in rows):,}")

os.makedirs(DEST, exist_ok=True)
CSV_NAME = "opportunity-zones-2018.csv"
with open(os.path.join(DEST, CSV_NAME), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=OUT)
    w.writeheader()
    w.writerows(rows)

meta = {
    "title": "Qualified Opportunity Zones by county (HUD)",
    "source": "HUD / Treasury Qualified Opportunity Zones, 2018 designations",
    "organization": "hud",
    "category": "economic",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2018", "published": "2019-12", "fetched": "2026-12-08"},
    "tags": ["opportunity-zones", "tax-incentive", "investment", "economic-development", "hud", "site-selection"],
    "meta": {
        "description": (f"How many 2010-census tracts in each of {len(rows):,} counties were designated a "
                        "Qualified Opportunity Zone in 2018 — a federal capital-gains tax incentive for "
                        "investment in those tracts — and how many of a county's designated tracts are rural. "
                        "A county absent from this file has no designated tract at all; it is not zero, it is "
                        "not in the source layer, and the map draws it blank rather than inventing a zero row. "
                        "This counts tracts only — the share of a county's tracts that are designated is not "
                        "computed, because the layer carries the designated tracts and not each county's total "
                        "tract count."),
        "whatItAnswers": ("How many Qualified Opportunity Zone tracts a county has, and how many of them are "
                          "rural — a marker of where a capital-gains tax incentive can bring investment to the "
                          "table, and where the Treasury already classified rural tracts as distressed enough "
                          "to designate."),
    },
    "lineage": {
        "from": "https://services.arcgis.com/VTyQ9soqVukalItT/ArcGIS/rest/services/Opportunity_Zones/FeatureServer/13",
        "source": "hud-opportunity-zones",
        "script": "library-staging/download/fetch-hud-opportunity-zones-county.py",
        "cleaning": ("GEOID = STATE (2-digit) + COUNTY (3-digit), both already zero-padded on this service "
                     "(checked against GEOID10's first five characters). Rolled up from tract to county by "
                     "counting: designated_tracts is the tract count per county, rural_tracts counts Rural == "
                     "\"Y\" (the field's only two values are \"Y\"/\"N\", confirmed with returnDistinctValues). "
                     "No zero rows were fabricated for counties absent from the layer."),
        "licence": "public domain (US federal government work).",
        "knownGaps": ("Absence means zero designated tracts, not a measured zero: a county missing from this "
                      "file simply has no QOZ tract, and the map should draw it blank. The share of a county's "
                      "own tracts that are designated is NOT computed here — the layer carries only the "
                      "designated tracts, not a county's total tract count, so there is no denominator to "
                      "divide by without pulling in the full 2010 tract gazetteer separately."),
    },
    "layer": {
        "geometry": "county",
        "file": CSV_NAME,
        "geoKey": "GEOID",
        "valueKey": "designated_tracts",
        "dataType": "count",
        "unit": "tracts",
        "direction": "higher_better",
        "range": None,
        "name": "Opportunity Zone tracts (HUD)",
        "description": ("Number of census tracts in a county designated a Qualified Opportunity Zone in 2018 — "
                        "more designated tracts means more investment-eligible area and more exposure to the "
                        "federal capital-gains incentive."),
        "source": "HUD / Treasury Qualified Opportunity Zones, 2018 designations",
        "year": 2018,
        # The docstring decides this: a county with no designated tract stays
        # absent and draws blank. The layer lists every designated tract in the
        # country, so `"absent": "zero"` would be just as true to the source;
        # changing the word here is the whole of that decision.
        "missing": {
            "zero": "value",
            "absent": "no_data",
            "note": "A county with no number has no designated tract.",
        },
    },
    "rows": {
        "titleColumn": "GEOID",
        "searchColumns": ["GEOID", "state"],
        "keyColumn": "GEOID",
    },
}
json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
print("staged:", DEST)
