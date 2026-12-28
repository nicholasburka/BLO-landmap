#!/usr/bin/env python3
"""Stage Census BPS housing units permitted by county (2024 annual) as a county layer.

Source: the Census Bureau's Building Permits Survey (BPS) county ANNUAL
ASCII files, directory listing at https://www2.census.gov/econ/bps/County/:
  https://www2.census.gov/econ/bps/County/co2024a.txt  (2024, modified 2025-05-01)
  https://www2.census.gov/econ/bps/County/co2023a.txt  (2023, modified 2024-04-25 — prior-year comparison only)
Layout per the Bureau's own "County ASCII Documentation" (cntyasc.pdf,
Documentation/ in the same tree, dated 2022-02-09): two header lines, then
one row per reporting county, comma-delimited, 30 fields:

  1 Survey Date (YYYY for annual)
  2 FIPS State code (2-digit)
  3 FIPS County code (3-digit)
  4 Census region code (1-4)
  5 Census division code (1-9)
  6 Alpha county name
  7-18  Estimates WITH imputation — Bldgs,Units,Value for 1-unit, 2-units,
        3-4 units, 5+ units, in that order (12 fields)
  19-30 Reported ONLY (same 4-class, 3-field layout) — respondents alone,
        no imputation for nonrespondents

"Estimates with imputation" is BLS/Census's INTENDED total: reported data
for responding permit offices plus a statistical estimate standing in for
offices that did not report that period. "Reported only" undercounts
wherever response was incomplete and is not comparable county to county
(a county with 100% response looks identical on both; one with partial
response reads artificially low on "reported only"). This script uses the
imputed series throughout — fields 7-18 — never the "rep" fields 19-30.

County coverage is NOT universal: the file holds 3,028 of the roughly
3,232 US counties/equivalents (fema-nri-2025.csv's count) — 51 state/DC
FIPS codes, no island areas (those are a separate Census series). A
county with NO row in this file issued no reportable permits in a BPS
permit-issuing jurisdiction, OR has no permit office BPS tracks — this
script does not fabricate a zero row for it. A county WITH a row and all
zeros (e.g. Bullock County, AL, GEOID 01011, reports 0 across every size
class) is a true reported zero, not an absence.

Valuation check: the documentation does not state the Valuation field's
unit. Verified empirically instead of assumed: summed over all counties
and all four imputed classes, co2024a.txt's value fields total
$384,618,395,676 against 1,478,000 total imputed units — about $260,229
per unit. That per-unit figure is a plausible single construction-cost
valuation; multiplying by 1,000 (the usual BPS "data in thousands of
dollars" convention, which does NOT hold for this particular bulk file)
would imply ~$260 million per housing unit, which is absurd. The national
total of 1.478M units also matches the Census Bureau's own published 2024
annual total. Conclusion: this file's Valuation fields are already whole
US dollars. No ×1,000 conversion is applied. (This overrides the generic
assumption that federal permit-value fields are reported in thousands —
checked here, not assumed.)

Per-capita: units_per_1000 joins GEOID to the POPULATION column of
wave1/library/datasets/fema-nri-county/fema-nri-2025.csv (FEMA National
Risk Index, Dec 2025 vintage) — the nearest held county population figure
in the library. Blank wherever a BPS county has no match in that file
(it never happens the other way: every BPS GEOID checked is in the NRI
file).
"""
import csv
import json
import os
import urllib.request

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
BPS_DIR = os.path.join(HERE, "bps")
URL_2024 = "https://www2.census.gov/econ/bps/County/co2024a.txt"
URL_2023 = "https://www2.census.gov/econ/bps/County/co2023a.txt"
RAW_2024 = os.path.join(BPS_DIR, "co2024a.txt")
RAW_2023 = os.path.join(BPS_DIR, "co2023a.txt")
NRI_CSV = f"{STAGING_ROOT}/wave1/library/datasets/fema-nri-county/fema-nri-2025.csv"
DEST = f"{STAGING_ROOT}/wave2/library/datasets/building-permits-county"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}

# FIPS state code -> USPS postal abbreviation (src/config/stateFips.ts, the
# app's own one table for this, so this script's "state" column agrees with
# every other layer in the library).
STATE_ABBR = {
    "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT",
    "10": "DE", "11": "DC", "12": "FL", "13": "GA", "15": "HI", "16": "ID", "17": "IL",
    "18": "IN", "19": "IA", "20": "KS", "21": "KY", "22": "LA", "23": "ME", "24": "MD",
    "25": "MA", "26": "MI", "27": "MN", "28": "MS", "29": "MO", "30": "MT", "31": "NE",
    "32": "NV", "33": "NH", "34": "NJ", "35": "NM", "36": "NY", "37": "NC", "38": "ND",
    "39": "OH", "40": "OK", "41": "OR", "42": "PA", "44": "RI", "45": "SC", "46": "SD",
    "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA", "54": "WV",
    "55": "WI", "56": "WY", "60": "AS", "66": "GU", "69": "MP", "72": "PR", "78": "VI",
}


def fetch(url: str, dest: str) -> None:
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
        open(dest, "wb").write(r.read())


def load_county_rows(path: str) -> list[dict]:
    """Parse one BPS county annual file: 2 header lines + a blank line, then data."""
    with open(path, newline="") as fh:
        rows = list(csv.reader(fh))
    data = rows[3:]  # rows[2] is the blank/space separator line
    out = []
    for r in data:
        r = [c.strip() for c in r]
        if len(r) != 30:
            continue  # defensive: every real data row in this file is 30 fields
        state_fips, county_fips = r[1], r[2]
        geoid = state_fips.zfill(2) + county_fips.zfill(3)

        def n(i: int) -> int:
            return int(r[i]) if r[i] else 0

        out.append({
            "GEOID": geoid,
            "state_fips": state_fips,
            "county_name": r[5],
            "buildings_total": n(6) + n(9) + n(12) + n(15),
            "units_1": n(7),
            "units_2": n(10),
            "units_34": n(13),
            "units_5plus": n(16),
            "units_total": n(7) + n(10) + n(13) + n(16),
            "value_total_usd": n(8) + n(11) + n(14) + n(17),
        })
    return out


# --- fetch -------------------------------------------------------------------
fetch(URL_2024, RAW_2024)
fetch(URL_2023, RAW_2023)

rows_2024 = load_county_rows(RAW_2024)
rows_2023 = load_county_rows(RAW_2023)
print(f"2024 county rows: {len(rows_2024):,} | 2023 county rows: {len(rows_2023):,}")

units_2023_by_geoid = {r["GEOID"]: r["units_total"] for r in rows_2023}

# --- population join (FEMA NRI, for units_per_1000) ---------------------------
population_by_geoid: dict[str, int] = {}
with open(NRI_CSV, newline="") as fh:
    for r in csv.DictReader(fh):
        pop = r.get("POPULATION", "").strip()
        if pop:
            population_by_geoid[r["GEOID"]] = int(pop)

# --- build output rows ---------------------------------------------------------
OUT_FIELDS = [
    "GEOID", "county_name", "state", "units_total", "units_1", "units_5plus",
    "buildings_total", "value_total_usd", "population", "units_per_1000", "units_change_pct",
]
out_rows = []
missing_population = 0
missing_2023 = 0
for r in rows_2024:
    geoid = r["GEOID"]
    pop = population_by_geoid.get(geoid)
    if pop:
        units_per_1000 = round(r["units_total"] / pop * 1000, 3)
    else:
        units_per_1000 = ""
        missing_population += 1

    units_2023 = units_2023_by_geoid.get(geoid)
    if units_2023:  # present AND > 0 — a zero base makes "% change" undefined
        units_change_pct = round((r["units_total"] - units_2023) / units_2023 * 100, 2)
    else:
        units_change_pct = ""
        missing_2023 += 1

    out_rows.append({
        "GEOID": geoid,
        "county_name": r["county_name"],
        "state": STATE_ABBR.get(r["state_fips"], ""),
        "units_total": r["units_total"],
        "units_1": r["units_1"],
        "units_5plus": r["units_5plus"],
        "buildings_total": r["buildings_total"],
        "value_total_usd": r["value_total_usd"],
        "population": pop if pop else "",
        "units_per_1000": units_per_1000,
        "units_change_pct": units_change_pct,
    })

out_rows.sort(key=lambda r: r["GEOID"])
print(f"counties missing a population match (units_per_1000 blank): {missing_population}")
print(f"counties with no (or zero-base) 2023 row (units_change_pct blank): {missing_2023}")

top_per_1000 = sorted((r for r in out_rows if r["units_per_1000"] != ""), key=lambda r: -r["units_per_1000"])[:5]
top_total = sorted(out_rows, key=lambda r: -r["units_total"])[:5]
print("\nTop 5 by units_per_1000:")
for r in top_per_1000:
    print(f"  {r['county_name'].strip()}, {r['state']} ({r['GEOID']}): {r['units_per_1000']} per 1,000 "
          f"(units_total={r['units_total']:,}, pop={r['population']:,})")
print("\nTop 5 by units_total:")
for r in top_total:
    print(f"  {r['county_name'].strip()}, {r['state']} ({r['GEOID']}): {r['units_total']:,} units")

# --- write CSV -----------------------------------------------------------------
os.makedirs(DEST, exist_ok=True)
with open(os.path.join(DEST, "building-permits-2024.csv"), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=OUT_FIELDS)
    w.writeheader()
    w.writerows(out_rows)

# --- meta.json -------------------------------------------------------------------
meta = {
    "title": "Housing units permitted by county (Census Building Permits Survey, 2024)",
    "source": "US Census Bureau Building Permits Survey, county annual 2024 (co2024a.txt); downloaded 2026-12-08",
    "organization": "census",
    "category": "housing",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2024", "published": "2025-05-01", "fetched": "2026-12-08"},
    "tags": ["housing", "building-permits", "new-construction", "supply", "census"],
    "meta": {
        "description": (
            f"New privately-owned housing units authorized by building permits, by county, 2024 — the "
            "Census Bureau's Building Permits Survey (BPS), estimates WITH imputation (reported data for "
            "responding permit offices plus a statistical estimate for nonrespondents; never the file's "
            "separate 'reported only' series, which undercounts wherever response was incomplete). "
            f"{len(out_rows):,} counties and county-equivalents reported in 2024 (of roughly 3,232 total). "
            "A county with NO row here issued no reportable permits through a BPS-tracked permit office, or "
            "has no such office at all — absence means unknown/none, never a fabricated zero. A county WITH "
            "a row and all-zero fields is a genuine reported zero. units_per_1000 divides units_total by "
            "county population from this library's FEMA National Risk Index copy (fema-nri-2025.csv, "
            "December 2025 vintage) and is blank for any county missing a population match. units_change_pct "
            "compares 2024 to the matching 2023 annual file and is blank where 2023 has no row or a zero base. "
            "This is a revealed-outcome measure of how much housing actually gets built, not a measure of "
            "zoning or permitting-process stringency — a county could have permissive rules and still show "
            "low units_per_1000 for reasons having nothing to do with its regulations (slack demand, land "
            "constraints, capital availability)."
        ),
        "whatItAnswers": (
            "How much new housing is actually getting built in a county, relative to its population, in 2024 "
            "— and whether that is accelerating or slowing compared to 2023."
        ),
    },
    "lineage": {
        "from": URL_2024,
        "script": "library-staging/download/fetch-building-permits-county.py",
        "cleaning": (
            "Parsed the two-header-line, comma-delimited county annual ASCII layout documented in the "
            "Bureau's own cntyasc.pdf (Documentation/ in the same tree): fields 7-18 are 'estimates with "
            "imputation' (Bldgs,Units,Value × 1-unit,2-units,3-4 units,5+ units); fields 19-30 are the "
            "parallel 'reported only' series and are NOT used — imputation is the Bureau's own intended "
            "total, and 'reported only' is not comparable across counties with different response rates. "
            "units_total/buildings_total/value_total_usd sum the four size classes from the IMPUTED series "
            "only. GEOID = 2-digit state FIPS + 3-digit county FIPS, both already zero-padded in the source "
            "file. Value fields are left as the file's raw dollar figures: verified (not assumed) that they "
            "are already whole US dollars, not thousands — national 2024 totals of 1,478,000 units and "
            "$384,618,395,676 in value imply ~$260,229 per unit, a plausible construction valuation; the "
            "usual BPS 'thousands of dollars' convention would put that at ~$260 million per unit, which is "
            "not credible, and 1.478M units matches the Bureau's own published 2024 national total. No file "
            "row is fabricated for a county absent from the source: 3,028 of ~3,232 US counties reported in "
            "2024. units_per_1000 = units_total / POPULATION (from this library's fema-nri-2025.csv, joined "
            "on GEOID) × 1000, blank where no population match. units_change_pct = (2024 units_total − 2023 "
            "units_total) / 2023 units_total × 100, computed only where the county has a 2023 row with a "
            "nonzero units_total (a zero 2023 base makes percent change undefined, true for 250 counties); "
            "blank otherwise. (One GEOID, 35017/Grant County NM, is in the 2023 file but has no 2024 row at "
            "all — a coverage gap, not a units_change_pct case, since it never appears in this output.)"
        ),
        "licence": "public domain (US federal government work).",
        "knownGaps": (
            "Non-reporting: 2024 holds 3,028 of ~3,232 US counties/equivalents — a missing county issued no "
            "permits through a tracked office or has none, not a true zero. Imputed vs. reported: all sums "
            "use the Bureau's imputed ('estimates with imputation') series; the file's parallel 'reported "
            "only' columns are not used and are not comparable county to county. Population denominator: "
            "units_per_1000 uses this library's FEMA NRI county population (December 2025 vintage), not a "
            "same-year Census population estimate — blank for any county with no match in that file. "
            "units_change_pct is blank for any county without both a 2024 and a nonzero 2023 row (250 "
            "counties, all a zero 2023 base), and is volatile for small counties where a handful of permits "
            "swings the percentage sharply. Five counties (statistical 'balance of state'/unorganized-"
            "territory GEOIDs in ME, MI, MT, NM, OR — not real single jurisdictions) have no match in the "
            "population file and so carry blank units_per_1000."
        ),
    },
    "layer": {
        "geometry": "county",
        "file": "building-permits-2024.csv",
        "geoKey": "GEOID",
        "valueKey": "units_per_1000",
        "dataType": "index",
        "unit": "units per 1,000 residents",
        "direction": "higher_better",
        "range": None,
        "name": "Housing units permitted per 1,000 residents (2024)",
        "description": (
            "New housing units authorized by building permits in 2024, per 1,000 county residents — how much "
            "housing actually gets built, not a score of how permissive local regulation is. A revealed-"
            "outcome measure: demand, land and capital all drive it as much as the rules do."
        ),
        "source": "US Census Bureau Building Permits Survey, county annual 2024",
        "year": 2024,
    },
    "measures": [
        {
            "valueKey": "units_total",
            "name": "Housing units permitted (2024)",
            "unit": "units",
            "direction": "higher_better",
            "dataType": "count",
        },
        {
            "valueKey": "units_1",
            "name": "Single-family units permitted",
            "unit": "units",
            "direction": "higher_better",
            "dataType": "count",
        },
        {
            "valueKey": "units_5plus",
            "name": "Units in 5+ unit buildings permitted",
            "unit": "units",
            "direction": "higher_better",
            "dataType": "count",
        },
        {
            "valueKey": "value_total_usd",
            "name": "Permit value (USD)",
            "unit": "USD",
            "direction": "higher_better",
            "dataType": "currency",
        },
        {
            "valueKey": "units_change_pct",
            "name": "Change in units permitted vs. 2023",
            "unit": "% change vs. 2023",
            "direction": "higher_better",
            "dataType": "percentage",
        },
    ],
    "rows": {
        "titleColumn": "county_name",
        "searchColumns": ["county_name", "state"],
        "keyColumn": "GEOID",
    },
}
# What a gap means. Evidence: the docstring's "County coverage is NOT
# universal". A county with no row either issued nothing or has no permit office
# the survey tracks, and the file cannot say which; a row of zeros is a reported
# zero. Not on units_change_pct, which is also blank wherever 2023 was 0.
for block in [meta["layer"], *meta["measures"]]:
    if block["valueKey"] != "units_change_pct":
        block["missing"] = {
            "zero": "value",
            "absent": "no_data",
            "note": "A county with no number did not report: it issued no permits, or the survey tracks no permit office there.",
        }

with open(os.path.join(DEST, "meta.json"), "w") as fh:
    json.dump(meta, fh, indent=2, ensure_ascii=False)
    fh.write("\n")
print("\nstaged:", DEST)
