#!/usr/bin/env python3
"""Stage USGS PAD-US protected/public land as a county choropleth layer.

Source: the PAD-US 4.1 "Vector Analysis and Summary Statistics" ScienceBase
item (6759b69fd34edfeb8710a3ea, https://www.sciencebase.gov/catalog/item/
6759b69fd34edfeb8710a3ea) — Publication Date 2025-03-31 per the item's own
`dates` block. That item's "Summary Statistics Tabular Data CSV Format" file
(PADUS4_1SummaryStatistics_TabularData_CSV.zip.zip, 4,086,817 bytes) unzips
to one CSV per boundary extent (state, county, congressional district,
ecoregion, ...); this script uses only
PADUS4_1VectorAnalysis_Uni_Counties_Clip_CENSUS2022.csv (52,196 data rows,
~7.7 MB).

This supersedes the older "PAD-US 2.1 Statistics by County" Excel workbook
the brief suggested as a fallback (~9 MB, PAD-US 2.1 vintage, 2021): PAD-US
4.1 is the current version and ships a CSV directly, so there was no reason
to prefer the Excel file or the older version.

The chosen CSV is a per-(county × public-access × GAP-status × IUCN-category
× managing-type × managing-name) breakdown — 52,196 rows for ~3,235 county
names — NOT a flat one-row-per-county summary, and it carries no "percent
protected" column and no county FIPS. This script aggregates it to one row
per county and matches counties by NAME, because:

* `BndryID` on this extent is the 2-digit STATE FIPS repeated on every row
  for that state (confirmed: all 133 Virginia rows carry BndryID "51") — it
  is not a county identifier, despite the column sitting next to
  `BndryName`. There is no FIPS column for counties on this file at all.
* `BndryName` is "<name> <suffix>, <ST>" (e.g. "Richmond County, VA",
  "Richmond city, VA", "St. Charles Parish, LA") — the suffix (County,
  Parish, Borough, Census Area, Municipality, City and Borough, or bare
  lowercase "city" for an independent city) is Census's own LSAD-equivalent
  wording, kept here for disambiguation.

Matching (against public/datasets/geographic/counties.geojson's
STATEFP+NAME+LSAD — NAME there carries NO suffix at all, not even "city",
confirmed on Baltimore/Richmond/St. Louis's county-vs-city pairs and on
Carson City NV's literal "Carson City" NAME with LSAD "00"):

1. Split `BndryName` on the final comma into a name part and a 2-letter
   postal code; the 51 state/DC codes map to a FIPS state code, anything
   else (VI, GU, PR, AS, MP — US Virgin Islands "St. John Island, VI" and
   similar) is out of this layer's scope (counties.geojson is the 50 states
   + DC only) and is counted, not silently dropped.
2. Try the name part UNSTRIPPED first (handles "Carson City" matching NAME
   "Carson City" directly — stripping "city" there would wrongly look for a
   bare "Carson", which is a different county in Texas).
3. Then try it with a trailing suffix token stripped (County, Parish,
   Borough, Census Area, Municipality, City and Borough, or lowercase
   "city"), against an index built by folding accents and case (handles
   "Dona Ana" ~ "Doña Ana", NM).
4. Either stage may hit more than one candidate in the same state — e.g.
   "Baltimore" is both a county (LSAD 06) and an independent city (LSAD 25)
   in Maryland, same for Richmond VA and St. Louis MO/MN. The BndryName
   suffix says which: "city" (lowercase) picks the LSAD-25 candidate,
   everything else picks a non-25 one.
5. Anything left over is reported as unmatched, not guessed at.

Aggregation, per matched county:
* `protected_acres` / `protected_pct`: PAD-US's own GAP Status Code is "how
  strongly biodiversity is protected" (1-3 = a permanent protection mandate
  of varying intensity; 4 = in the inventory — often multiple-use public
  land — with NO known permanent-protection mandate). This layer reports
  GAP 1-3 only, which is the brief's suggested definition and the more
  common one for "how much of this county is protected" — a GAP-4 national
  forest parcel open to timber sale or mineral leasing is not what most
  readers mean by "protected." `county_acres` (and so `protected_pct`)
  comes from counties.geojson's own `ALAND` (the Census TIGER boundary this
  PAD-US release itself clips to, per the ScienceBase item's abstract) —
  not from a total-acres column, because this county CSV extent has none.
* `federal_acres` / `state_acres` / `local_acres`: the same GAP-1-3 acres,
  split by this file's own `MngTp_Desc` ("Federal", "State", "Local
  Government"). A judgment call: "Regional Agency Special District" (parks
  / water / conservation special districts — a distinct MngTp_Desc value
  here) is NOT folded into `local_acres`; it is simply not one of the four
  requested columns.
* `private_easement_acres`: NOT in this file and so not in this CSV at all.
  The "Combined Fee, Designation, Easement" vector analysis this county
  extent was built from was explicitly flattened/de-overlapped (see the
  ScienceBase item body) before this CSV was produced, which collapses the
  original Fee vs. Easement distinction — there is no column here that
  separates them. Noted in the manifest's `knownGaps` rather than shipping
  an all-blank column.
* A county absent from the file entirely (no BndryName row at all) gets
  `protected_acres = 0` / `protected_pct = 0` — a real computed zero (no
  PAD-US polygon anywhere intersects it), not a missing measurement. Only a
  name that could not be RESOLVED to a GEOID is reported as unmatched.

Nothing is pushed here.
"""
import csv
import io
import json
import os
import time
import unicodedata
import urllib.request
import zipfile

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


HERE = os.path.dirname(os.path.abspath(__file__))
CACHE_DIR = os.path.join(HERE, "padus")
ZIP_PATH = os.path.join(CACHE_DIR, "padus4_1-summary-stats-csv.zip")
EXTRACT_DIR = os.path.join(CACHE_DIR, "extracted")
COUNTY_CSV = os.path.join(EXTRACT_DIR, "PADUS4_1VectorAnalysis_Uni_Counties_Clip_CENSUS2022.csv")
COUNTIES_GEOJSON = f"{REPO_ROOT}/public/datasets/geographic/counties.geojson"
DEST = f"{STAGING_ROOT}/wave2/library/datasets/protected-land-county"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}

# The ScienceBase item's file-get URL for
# "PADUS4_1SummaryStatistics_TabularData_CSV.zip.zip" (4,086,817 bytes),
# fixed by its on-disk content hash, not by name — ScienceBase serves files
# this way.
SCIENCEBASE_ITEM = "https://www.sciencebase.gov/catalog/item/6759b69fd34edfeb8710a3ea"
ZIP_URL = (
    "https://www.sciencebase.gov/catalog/file/get/6759b69fd34edfeb8710a3ea"
    "?f=__disk__29%2F74%2F0b%2F29740bfde5519713b02c6190b07c47e965ce5d23"
)
FETCHED = "2026-12-08"
PUBLISHED = "2025-03-31"  # ScienceBase item's own "Publication Date"

# --- 1. cache the zip on disk; be polite, one request -----------------------
os.makedirs(CACHE_DIR, exist_ok=True)
if not (os.path.exists(ZIP_PATH) and os.path.getsize(ZIP_PATH) > 0):
    print("downloading PAD-US 4.1 county statistics zip ...", flush=True)
    with urllib.request.urlopen(urllib.request.Request(ZIP_URL, headers=UA), timeout=180) as r:
        data = r.read()
    with open(ZIP_PATH, "wb") as fh:
        fh.write(data)
    time.sleep(0.5)
print(f"cached zip: {ZIP_PATH} ({os.path.getsize(ZIP_PATH):,} bytes)")

os.makedirs(EXTRACT_DIR, exist_ok=True)
if not os.path.exists(COUNTY_CSV):
    with zipfile.ZipFile(ZIP_PATH) as z:
        z.extractall(EXTRACT_DIR)
print(f"county CSV: {COUNTY_CSV} ({os.path.getsize(COUNTY_CSV):,} bytes)")

# --- 2. read the county breakdown CSV ---------------------------------------
with open(COUNTY_CSV, encoding="utf-8-sig", newline="") as fh:
    padus_rows = list(csv.DictReader(fh))
print(f"PAD-US county breakdown rows: {len(padus_rows):,}")

STATE_FIPS = {
    "AL": "01", "AK": "02", "AZ": "04", "AR": "05", "CA": "06", "CO": "08", "CT": "09",
    "DE": "10", "DC": "11", "FL": "12", "GA": "13", "HI": "15", "ID": "16", "IL": "17",
    "IN": "18", "IA": "19", "KS": "20", "KY": "21", "LA": "22", "ME": "23", "MD": "24",
    "MA": "25", "MI": "26", "MN": "27", "MS": "28", "MO": "29", "MT": "30", "NE": "31",
    "NV": "32", "NH": "33", "NJ": "34", "NM": "35", "NY": "36", "NC": "37", "ND": "38",
    "OH": "39", "OK": "40", "OR": "41", "PA": "42", "RI": "44", "SC": "45", "SD": "46",
    "TN": "47", "TX": "48", "UT": "49", "VT": "50", "VA": "51", "WA": "53", "WV": "54",
    "WI": "55", "WY": "56",
}  # 50 states + DC only — matches counties.geojson's coverage. VI/GU/PR/AS/MP are
   # out of scope on purpose (US territories, not in our county list).

SUFFIXES = [
    " City and Borough", " Census Area", " Borough", " Municipality",
    " Parish", " County", " city",
]


def fold(s: str) -> str:
    """Accent- and case-insensitive compare key (keeps apostrophes/periods —
    'Prince George' (VA) and "Prince George's" (MD) are different counties)."""
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    return " ".join(s.lower().split())


def strip_suffix(name: str) -> tuple[str, str | None]:
    for suf in SUFFIXES:
        if name.endswith(suf):
            return name[: -len(suf)], suf.strip()
    return name, None


# --- 3. index counties.geojson by (STATEFP, folded NAME) -------------------
with open(COUNTIES_GEOJSON) as fh:
    counties = json.load(fh)["features"]

by_state_name: dict[tuple[str, str], list[dict]] = {}
by_geoid: dict[str, dict] = {}
for feat in counties:
    p = feat["properties"]
    by_geoid[p["GEOID"]] = p
    by_state_name.setdefault((p["STATEFP"], fold(p["NAME"])), []).append(p)

print(f"counties.geojson features: {len(counties):,}")


def resolve(bndry_name: str) -> tuple[str | None, str]:
    """BndryName -> (GEOID or None, reason). Tries unstripped, then
    suffix-stripped; disambiguates a multi-candidate hit with the suffix
    word ('city' -> LSAD 25, anything else -> not 25)."""
    if "," not in bndry_name:
        return None, "no state suffix"
    name_part, _, postal = bndry_name.rpartition(",")
    name_part = name_part.strip()
    postal = postal.strip()
    state_fips = STATE_FIPS.get(postal)
    if not state_fips:
        return None, f"out of scope ({postal})"

    stripped, suffix_word = strip_suffix(name_part)
    for candidate_name, hint in ((name_part, None), (stripped, suffix_word)):
        matches = by_state_name.get((state_fips, fold(candidate_name)), [])
        if len(matches) == 1:
            return matches[0]["GEOID"], "ok"
        if len(matches) > 1:
            if hint == "city":
                picked = [m for m in matches if m["LSAD"] == "25"]
            elif hint is not None:
                picked = [m for m in matches if m["LSAD"] != "25"]
            else:
                picked = matches
            if len(picked) == 1:
                return picked[0]["GEOID"], "ok (disambiguated)"
    return None, "no match"


# --- 4. aggregate GAP-1-3 acres per county, by managing-entity type ---------
PROTECTED_GAP = {"1", "2", "3"}
agg: dict[str, dict[str, float]] = {}
unmatched: list[tuple[str, str]] = []
out_of_scope = 0

for row in padus_rows:
    geoid, reason = resolve(row["BndryName"])
    if geoid is None:
        if reason.startswith("out of scope"):
            out_of_scope += 1
        else:
            unmatched.append((row["BndryName"], reason))
        continue
    acres = float(row["GIS_AcrsDb"] or 0)
    if row["GAP_Sts"] not in PROTECTED_GAP:
        continue
    bucket = agg.setdefault(geoid, {"protected_acres": 0.0, "federal_acres": 0.0, "state_acres": 0.0, "local_acres": 0.0})
    bucket["protected_acres"] += acres
    mng = row["MngTp_Desc"]
    if mng == "Federal":
        bucket["federal_acres"] += acres
    elif mng == "State":
        bucket["state_acres"] += acres
    elif mng == "Local Government":
        bucket["local_acres"] += acres

unmatched_names = sorted({n for n, _ in unmatched})
print(f"out-of-scope rows (territories, not in counties.geojson): {out_of_scope:,}")
print(f"unmatched county names (not resolved to a GEOID): {len(unmatched_names)}")
for n in unmatched_names[:40]:
    print("  unmatched:", n)
print(f"counties matched with at least one GAP 1-3 row: {len(agg):,} of {len(counties):,}")

ACRES_PER_SQM = 1 / 4046.8564224  # 1 acre = 4046.8564224 m^2; ALAND is m^2 (Census TIGER)

# Boundary-VINTAGE mismatch, not a real zero: counties.geojson carries the
# pre-2022 Connecticut counties and the pre-2019 undivided Alaska
# "Valdez-Cordova" census area. PAD-US 4.1's county extent uses the current
# boundaries — Connecticut's 9 planning regions (which replaced its 8
# counties in 2022) and the already-split Chugach / Copper River census
# areas — so NONE of PAD-US's rows for these places can match our (older)
# GEOIDs by name, confirmed above as 9 of the 11 unmatched names being the
# CT regions and the other 2 being Chugach/Copper River. Reporting these 9
# GEOIDs as 0% protected would be wrong — not "no PAD-US land here", but "we
# cannot join PAD-US's current boundary to our older one" — so they are
# blanked instead, rather than silently computed as a confident zero.
VINTAGE_MISMATCH_GEOIDS = {"09001", "09003", "09005", "09007", "09009", "09011", "09013", "09015", "02261"}

rows_out = []
over_100 = []
for geoid in sorted(by_geoid):
    p = by_geoid[geoid]
    county_acres = p["ALAND"] * ACRES_PER_SQM
    if geoid in VINTAGE_MISMATCH_GEOIDS:
        rows_out.append({
            "GEOID": geoid, "COUNTY": p["NAME"], "STATEFP": p["STATEFP"],
            "protected_pct": "", "protected_acres": "", "federal_acres": "",
            "state_acres": "", "local_acres": "", "county_acres": round(county_acres, 1),
        })
        continue
    bucket = agg.get(geoid, {"protected_acres": 0.0, "federal_acres": 0.0, "state_acres": 0.0, "local_acres": 0.0})
    protected_pct = (bucket["protected_acres"] / county_acres * 100) if county_acres > 0 else ""
    if isinstance(protected_pct, float) and protected_pct > 100:
        over_100.append((geoid, p["NAME"], round(protected_pct, 1)))
    rows_out.append({
        "GEOID": geoid,
        "COUNTY": p["NAME"],
        "STATEFP": p["STATEFP"],
        "protected_pct": round(protected_pct, 2) if protected_pct != "" else "",
        "protected_acres": round(bucket["protected_acres"], 1),
        "federal_acres": round(bucket["federal_acres"], 1),
        "state_acres": round(bucket["state_acres"], 1),
        "local_acres": round(bucket["local_acres"], 1),
        "county_acres": round(county_acres, 1),
    })

print(f"counties with protected_pct > 100 (clip/geometry slop against TIGER ALAND): {len(over_100)}")
for g in over_100[:20]:
    print("  >100%:", g)

# --- 5. write staged CSV + meta.json ----------------------------------------
os.makedirs(DEST, exist_ok=True)
CSV_NAME = "protected-land-county.csv"
FIELDS = ["GEOID", "COUNTY", "STATEFP", "protected_pct", "protected_acres",
          "federal_acres", "state_acres", "local_acres", "county_acres"]
with open(os.path.join(DEST, CSV_NAME), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=FIELDS)
    w.writeheader()
    w.writerows(rows_out)
print(f"rows written: {len(rows_out):,}")

meta = {
    "title": "Protected and public land by county (USGS PAD-US)",
    "source": "USGS PAD-US 4.1 statistics by county",
    "organization": "usgs",
    "category": "land",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2025", "published": PUBLISHED, "fetched": FETCHED},
    "tags": ["ownership", "land", "conservation", "public-land", "site-selection"],
    "meta": {
        "description": (
            "What share of each county's land is held in a PAD-US protected area with GAP Status Code "
            "1-3 — a permanent biodiversity-protection mandate of varying intensity — plus the acreage "
            "behind that share split by federal, state and local government management. GAP Status 4 land "
            "(in the PAD-US inventory, often multiple-use public land, but with no known permanent "
            f"protection mandate) is excluded from the percentage. Matched {len(agg):,} of {len(counties):,} "
            "counties against USGS's own county boundary names (the file carries no county FIPS)."
        ),
        "whatItAnswers": (
            "How much of a county is public or protected land, and whether that land is federally, "
            "state-, or locally managed."
        ),
    },
    "lineage": {
        "from": ZIP_URL,
        "source": "padus-protected-areas",
        "script": "library-staging/download/fetch-padus-county-stats.py",
        "cleaning": (
            "PADUS4_1VectorAnalysis_Uni_Counties_Clip_CENSUS2022.csv (52,196 rows, one per county x "
            "public-access x GAP-status x IUCN-category x managing-type x managing-name combination) "
            "aggregated to one row per county. The file carries no county FIPS — its BndryID column is "
            "the 2-digit STATE FIPS repeated on every row for that state — so counties were matched by "
            "name (BndryName's 'Name Suffix, ST' against counties.geojson's STATEFP+NAME), trying the "
            "name unstripped first (for cases like Carson City, NV, whose NAME is literally 'Carson "
            "City'), then with a trailing County/Parish/Borough/Census Area/Municipality/City and "
            "Borough/city suffix stripped, with accents folded (Dona Ana ~ Doña Ana, NM). A name that "
            "resolved to more than one GEOID in its state (Baltimore, Richmond VA, St. Louis MO/MN — "
            "each both a county and an independent city of the same bare name) was disambiguated by "
            "the suffix word: lowercase 'city' picked the independent-city GEOID, anything else picked "
            "the non-city one. protected_pct and protected_acres sum only GAP Status 1-3 rows; "
            "federal_acres/state_acres/local_acres are that same GAP-1-3 acreage split by this file's "
            "own MngTp_Desc ('Federal'/'State'/'Local Government' respectively — 'Regional Agency "
            "Special District', a distinct value in this file, is not folded into local_acres). "
            "county_acres is counties.geojson's own ALAND (the Census TIGER boundary PAD-US itself "
            "clips to) converted from square meters to acres, not a column from this file, which "
            "has none. private_easement_acres is not in this layer at all: the vector analysis this "
            "county extent was built from explicitly flattens/de-overlaps the original PAD-US Fee vs. "
            "Easement categories before producing county statistics, so no column here can separate "
            "them."
        ),
        "licence": "public domain (US federal government work).",
        "knownGaps": (
            f"{len(unmatched_names)} PAD-US county names did not resolve to a GEOID: Connecticut's 9 "
            "current planning regions (PAD-US 4.1's vintage) and Alaska's Chugach/Copper River census "
            "areas, none of which exist in counties.geojson's older vintage (8 Connecticut counties; "
            "an undivided Valdez-Cordova). Those 9 affected GEOIDs (all 8 CT counties plus "
            "Valdez-Cordova, 02261) are left BLANK here rather than computed as 0% — there genuinely is "
            "PAD-US data for those places, it simply cannot be joined to our older boundary by name. "
            "Every other county with no PAD-US row at all gets protected_acres=0/protected_pct=0, which "
            "IS a real computed zero. private_easement_acres is not derivable from this file (see "
            "cleaning) and is not a column in this CSV at all. 9 counties compute to over 100% "
            "protected (Alaska panhandle, the Florida Keys, Honolulu, San Juan WA, Keweenaw MI) because "
            "PAD-US acreage includes protected areas that extend over water — marine protected areas, "
            "Great Lakes islands — while county_acres (TIGER ALAND) is land only; not corrected, since "
            "the acreage figures themselves are PAD-US's own, just divided by a land-only denominator."
        ),
    },
    "layer": {
        "geometry": "county",
        "file": CSV_NAME,
        "geoKey": "GEOID",
        "valueKey": "protected_pct",
        "dataType": "percentage",
        "unit": "%",
        "range": {"min": 0, "max": 100},
        "direction": "higher_better",
        "name": "Protected and public land share (PAD-US)",
        "description": (
            "Percent of a county's land area held in a PAD-US protected area with GAP Status Code 1-3 "
            "(a permanent biodiversity-protection mandate). 'Better' here means more public or "
            "protected land — which is context-dependent: it is an asset for conservation, recreation "
            "and buffer value, and a constraint on what can be developed or farmed."
        ),
        "source": "USGS PAD-US 4.1 statistics by county",
        "year": 2025,
    },
    "measures": [
        {"valueKey": "protected_acres", "name": "Protected acres (GAP 1-3)",
         "description": "Acres in a PAD-US unit with GAP Status Code 1-3 (permanent biodiversity-protection mandate).",
         "unit": "acres", "direction": "higher_better", "dataType": "count", "range": None},
        {"valueKey": "federal_acres", "name": "Federally managed protected acres",
         "description": "GAP Status 1-3 acres managed by a federal agency (MngTp_Desc = Federal).",
         "unit": "acres", "direction": "higher_better", "dataType": "count", "range": None},
        {"valueKey": "state_acres", "name": "State-managed protected acres",
         "description": "GAP Status 1-3 acres managed by a state agency (MngTp_Desc = State).",
         "unit": "acres", "direction": "higher_better", "dataType": "count", "range": None},
        {"valueKey": "local_acres", "name": "Locally managed protected acres",
         "description": "GAP Status 1-3 acres managed by local government (MngTp_Desc = Local Government).",
         "unit": "acres", "direction": "higher_better", "dataType": "count", "range": None},
        {"valueKey": "county_acres", "name": "County land area",
         "description": "Total county land area (Census TIGER ALAND, converted to acres) — the denominator for protected_pct.",
         "unit": "acres", "direction": "higher_better", "dataType": "count", "range": None},
    ],
    "rows": {
        "titleColumn": "COUNTY",
        "searchColumns": ["COUNTY"],
        "keyColumn": "GEOID",
    },
}
json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
print("staged:", DEST)
print("ScienceBase item (citable):", SCIENCEBASE_ITEM)
