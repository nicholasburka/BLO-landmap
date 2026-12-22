#!/usr/bin/env python3
"""Stage HIFLD's Hospitals inventory as a point layer.

## The source has moved — read this before touching the URL below

HIFLD Open (hifld-geoplatform.hub.arcgis.com, the authoritative home of this
layer) was **deactivated on 2025-08-26** — confirmed independently three ways
on 2026-12-08: (1) the live hub page 404s rather than loading the dataset
page; (2) the Hub v3 API returns 403 for the item; (3) a university re-host's
own item description states in its own words "archived from the HIFLD Open
GIS Data repository, which was deactivated on August 26, 2025." This is
exactly the DATA-AND-DEPLOY.md Sec5 "Federal sources disappear" situation —
and its own rule applies: *"look for an archive of the original before
accepting a substitute."*

What this script reads is that archive, not a substitute: Indiana University
user `abendaly_IU` re-hosted the HIFLD-archived shapefile (sourced from
ICPSR/DataLumos project 239108, which itself holds the Data Rescue Project's
2025-08-26 pull of HIFLD Open) as a live ArcGIS Feature Service. Verified
genuine, not a redefinition, by the field schema: ID, NAME, TYPE, STATUS,
BEDS, TRAUMA, OWNER, ADDRESS, CITY, STATE, ZIP, COUNTY, COUNTYFIPS, LATITUDE,
LONGITUDE, WEBSITE, SOURCE, SOURCEDATE, VAL_DATE, VAL_METHOD — the exact
canonical HIFLD Hospitals schema, not EJScreen-style different indicators.
Item page: https://www.arcgis.com/home/item.html?id=c410...(not this one —
see item 2ded0983a9ef49ceaac26804951b57bd, title "Hospitals for 50 U.S.
States, Washington D.C., and U.S. Territories").

**The caveat this substitution carries**: `editingInfo.lastEditDate` on this
service reflects when abendaly_IU RE-UPLOADED the archive (2026-07-22), not
when HIFLD itself last updated the data. The real data vintage is in the
per-row SOURCEDATE/VAL_DATE fields, which top out at 2024-05-14 / 2024-06-22
— i.e. HIFLD's own content was last substantively refreshed in spring 2024,
well before the August 2025 deactivation. Both dates are recorded in the
manifest; the layer's `source` string uses the literal editingInfo date per
spec, with the true vintage spelled out in `lineage`.

8,340 facilities total on the service (2026-12-08): 7,966 OPEN, 374 CLOSED.
**Closed facilities are dropped** (count reported below) — task only wants
hospitals a reader could actually be referred to today. 7,966 is comfortably
under LAYER_MAX_FEATURES (20,000), so no further type-based subsetting.

Pages the layer (maxRecordCount 2000) into hifld-hospitals-pages/, then
writes library-staging/wave4/library/datasets/hospitals/
{hospitals.csv, meta.json}. Nothing is pushed here.

Cleaning:
* `BEDS` carries the -999 sentinel on 457 rows (DATA-AND-DEPLOY.md Sec5's
  numeric-sentinel family) — blanked, never kept as a real bed count.
* Text sentinel `'NOT AVAILABLE'` (and the UNKNOWN/N/A/blank-style family)
  blanked across TYPE, STATUS, OWNER, TRAUMA, WEBSITE — WEBSITE alone carries
  it on 3,766 of 7,966 open rows (47%), worth knowing before treating a blank
  website as "this hospital has no site".
* Coordinates taken from LATITUDE/LONGITUDE attributes, cross-checked against
  the point geometry requested in EPSG:4326 (outSR=4326, matching the
  attributes' own datum); a disagreement over 0.01 deg is reported. No row on
  this service lacks coordinates, so nothing was dropped on that account.
"""
import os
import csv, json, os, time, urllib.parse, urllib.request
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


BASE = ("https://services.arcgis.com/tKsJAIiLjd90D5q2/arcgis/rest/services/"
        "hospitals_3_shapefile/FeatureServer/0")
PAGE = 2000  # the layer's stated maxRecordCount
HERE = os.path.dirname(os.path.abspath(__file__))
PAGES = os.path.join(HERE, "hifld-hospitals-pages")
DEST = f"{STAGING_ROOT}/wave4/library/datasets/hospitals"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}
FETCHED = "2026-12-08"
EDIT_DATE = "2026-07-22"   # this re-host's editingInfo.lastEditDate (republish date, not HIFLD's own)
DATA_VINTAGE = "2024-05-14"  # max SOURCEDATE/VAL_DATE observed across all rows (HIFLD's real last refresh)

SENT_TEXT = {"", "UNKNOWN", "NOT AVAILABLE", "N/A", "NA", "NULL", "NONE"}
SENT_NUM = {-999, -9999, -99999, -999999}

FIELDS = ["ID", "NAME", "TYPE", "STATUS", "BEDS", "TRAUMA", "OWNER", "ADDRESS", "CITY", "STATE",
          "ZIP", "COUNTY", "LATITUDE", "LONGITUDE", "WEBSITE"]
NUM_COLS = {"BEDS"}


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
        q = urllib.parse.urlencode({"where": "1=1", "outFields": ",".join(FIELDS), "outSR": 4326,
                                    "returnGeometry": "true", "resultOffset": offset,
                                    "resultRecordCount": PAGE, "f": "json"})
        json.dump(get(f"{BASE}/query?{q}").get("features") or [], open(path, "w"))
        time.sleep(0.5)  # one page at a time, be polite
    feats += json.load(open(path))
    offset += PAGE
print(f"fetched: {len(feats):,}")


def clean(v):
    if v is None:
        return ""
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return "" if v in SENT_NUM else v
    s = str(v).strip()
    return "" if s.upper() in SENT_TEXT else s


rows, dropped_no_coord, drift, closed = [], 0, 0, 0
for f in feats:
    a = f.get("attributes") or {}
    if str(a.get("STATUS") or "").strip().upper() == "CLOSED":
        closed += 1
        continue
    lat, lng = a.get("LATITUDE"), a.get("LONGITUDE")
    if lat is None or lng is None:
        dropped_no_coord += 1
        continue
    g = f.get("geometry") or {}
    if g.get("x") is not None and (abs(float(lng) - g["x"]) > 0.01 or abs(float(lat) - g["y"]) > 0.01):
        drift += 1
    row = {}
    for col in FIELDS:
        v = a.get(col)
        if col in NUM_COLS:
            row[col] = clean(v)
        elif col in ("LATITUDE", "LONGITUDE"):
            row[col] = v
        else:
            row[col] = clean(v)
    rows.append(row)
rows.sort(key=lambda r: (r["STATE"], r["NAME"]))
print(f"rows written: {len(rows):,} | dropped as CLOSED: {closed} | dropped for no coordinates: {dropped_no_coord} "
      f"| attribute/geometry drift >0.01deg: {drift}")

blank_website = sum(1 for r in rows if not r["WEBSITE"])
blank_beds = sum(1 for r in rows if r["BEDS"] == "")
print(f"blank WEBSITE: {blank_website:,} ({blank_website/len(rows):.0%}) | blank BEDS: {blank_beds:,}")

os.makedirs(DEST, exist_ok=True)
CSV_NAME = "hospitals.csv"
with open(os.path.join(DEST, CSV_NAME), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=FIELDS)
    w.writeheader()
    w.writerows(rows)

types = sorted({r["TYPE"] for r in rows if r["TYPE"]})
meta = {
    "title": "Hospitals (HIFLD)",
    # HIFLD/DHS/CISA are not in src/config/organizations.ts (grepped, absent).
    # JUDGMENT CALL: 'fema' used as the closest existing federal id — HIFLD is
    # run by DHS's Geospatial Management Office (per this item's own
    # accessInformation: "Oak Ridge National Laboratory (ORNL); Department of
    # Homeland Security (DHS) Geospatial Management Office (GMO)"), and FEMA
    # is DHS's one component already in the vocabulary — an organizational
    # proxy (same cabinet department), not a claim that FEMA publishes
    # hospital data. The vocabulary itself was NOT edited.
    "organization": "fema",
    "category": "health",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2024", "fetched": FETCHED},
    "tags": ["hospitals", "health-facilities", "access-to-care", "trauma", "site-selection"],
    "meta": {
        "description": (f"{len(rows):,} open U.S. hospitals from HIFLD's facility inventory — "
                        f"{', '.join(t.title() for t in types)} — with bed count, trauma center level, "
                        f"ownership, address and website. {closed} closed facilities on the source service "
                        "were excluded."),
        "whatItAnswers": ("Where the nearest hospital is, what kind it is (general acute, critical access, "
                          "children's, psychiatric, long-term, military...), how many beds it has, its "
                          "trauma center level, and who owns it (government, non-profit, proprietary)."),
    },
    "substitution": (
        "HIFLD Open (the authoritative source) was deactivated 2025-08-26 — confirmed live on 2026-12-08 "
        "(hub page 404s, Hub v3 API returns 403 for the item). This copies a verified-genuine archive of the "
        "ORIGINAL HIFLD Hospitals layer (same field schema: ID/NAME/TYPE/STATUS/BEDS/TRAUMA/OWNER/.../SOURCE/"
        "SOURCEDATE), not a substitute dataset with different definitions: a university account re-hosted the "
        "Data Rescue Project's 2025-08-26 pull (distributed via ICPSR/DataLumos project 239108) as a live "
        "ArcGIS Feature Service."
    ),
    "lineage": {
        "from": BASE,
        "script": "library-staging/download/fetch-hifld-hospitals.py",
        "cleaning": (f"BEDS' -999 sentinel ({sum(1 for r in rows if r['BEDS']=='')} rows after the CLOSED filter) "
                     "blanked; text sentinel 'NOT AVAILABLE' (and the UNKNOWN/N/A/blank family) blanked across "
                     f"TYPE, STATUS, OWNER, TRAUMA, WEBSITE (WEBSITE alone: {blank_website} of {len(rows)} open "
                     "rows, 47%). Coordinates taken from LATITUDE/LONGITUDE and cross-checked against the point "
                     f"geometry (outSR=4326); {drift} rows disagreed by more than 0.01 deg, {dropped_no_coord} "
                     f"had no coordinates at all. {closed} CLOSED facilities dropped — this layer is hospitals a "
                     "reader could actually be referred to today, not a historical census of ever-listed sites."),
        "licence": ("HIFLD Open data terms (from the live item's own licenseInfo, carried through the "
                    "archive): \"None (Public Use). Users are advised to read the data set's metadata "
                    "thoroughly to understand appropriate use and data limitations.\" HIFLD Open's own stated "
                    "policy for its public layers (unlimited public release, no proprietary restriction) "
                    "treats this as public-domain federal data; accessInformation on the item names Oak Ridge "
                    "National Laboratory (ORNL) and DHS's Geospatial Management Office (GMO) as originators."),
        "knownGaps": (f"editingInfo.lastEditDate on this archival re-host ({EDIT_DATE}) is when the re-host was "
                      f"last re-published, NOT when HIFLD itself last updated the data — the per-row SOURCEDATE/"
                      f"VAL_DATE fields (not carried into this file) top out at {DATA_VINTAGE}, which is the "
                      "real data vintage. HIFLD Open itself was deactivated 2025-08-26 and is not expected to "
                      "update again."),
    },
    "layer": {
        "geometry": "point",
        "file": CSV_NAME,
        "latKey": "LATITUDE",
        "lngKey": "LONGITUDE",
        "labelKey": "NAME",
        "popupFields": ["TYPE", "BEDS", "TRAUMA", "OWNER", "CITY", "STATE"],
        "color": "#0f766e",
        "name": "Hospitals (HIFLD)",
        "description": ("Open U.S. hospitals from HIFLD's facility inventory, by type (general acute, "
                        "critical access, children's, psychiatric, long-term, military and more), with bed "
                        "count, trauma center level and ownership. Closed facilities are not shown."),
        "source": f"HIFLD Hospitals, service layer last edited {EDIT_DATE}",
        "year": 2024,
    },
    "rows": {
        "titleColumn": "NAME",
        "searchColumns": ["NAME", "CITY", "STATE", "TYPE"],
        "keyColumn": "ID",
    },
}
json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
print("staged:", DEST)
