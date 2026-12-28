#!/usr/bin/env python3
"""Stage EPA AQS pre-generated Air Quality Index (AQI) days by county, for
the most recently COMPLETE calendar year.

Source: EPA Air Quality System (AQS) "pre-generated data files"
(https://aqs.epa.gov/aqsweb/airdata/download_files.html) —
`annual_aqi_by_county_<year>.zip`, one row per monitored county per year:
Days with AQI, the six AQI category day-counts (Good through Hazardous),
Max/90th-percentile/Median AQI, and a day-count per dominant pollutant
(CO/NO2/Ozone/PM2.5/PM10). The page itself says "updated twice per year: once
in June to capture the complete data for the prior year and once in December
to capture the data for the summer (ozone season)" — so the CURRENT year's
file is always a part-year snapshot until the following June.

## Picking the year: don't trust the filename, read the data

The brief is explicit: use the latest COMPLETE year. Rather than hand-pick a
year and hope, this script downloads the current year and the two before it
and picks the newest one whose median `Days with AQI` across counties is
>= 350 (a county can run a few days short of 365/366 for routine instrument
maintenance; a true partial year is nowhere close). Checked 2026-12-09:

    year   rows   median Days with AQI   max
    2024    997   364                    366
    2025    985   364                    365
    2026    827    90                    152   <- current year, obviously partial

2025 is both the newest year with a near-complete median and consistent with
the page's own cadence (its June 2026 refresh would have made 2025 the most
recent complete year; the December refresh adds ozone-season granularity to
the CURRENT year, not a new complete one). So this script selects 2025 as of
this run; it will select 2026 on its own, honestly, once a future run sees
that year's median clear the threshold.

## The join: annual file has NO fips, by design — and the obvious crosswalk is wrong for two states

`annual_aqi_by_county_<year>.csv` keys rows by `State`/`County` NAME, not
FIPS. The brief offers two ways to get FIPS: the daily file (which carries
State Code/County Code) or the Census Gazetteer. This script uses a third,
smaller file from the SAME AQS page's "Site and Monitor Descriptions"
section — `aqs_sites.zip` -> `aqs_sites.csv`, ~1MB, one row per monitoring
site, carrying `State Code`/`County Code` AND `State Name`/`County Name`
spelled exactly the way AQS spells them everywhere else on this page. Build
(State Name, County Name) -> (State Code, County Code) from it (checked:
zero collisions — every name pair in the 2026-12-09 pull resolves to exactly
one FIPS pair) and look up every row of the annual file against it. This
avoids two real traps the Census Gazetteer would walk straight into:

1. **Connecticut switched from 8 counties to 9 "planning regions" as
   county-equivalents in 2022.** The 2023 Census Gazetteer carries the NEW
   9 regions (FIPS 09110-09190) — completely different codes from the OLD 8
   counties (09001-09015). AQS still reports Connecticut by its traditional
   8 county names (checked: Fairfield, Hartford, Litchfield, Middlesex, New
   Haven, New London, Tolland, Windham — no "planning region" names anywhere
   in the pull), and so does `aqs_sites.csv` (County Code 001-015). This
   repo's own `counties.geojson` (cb_2017) is drawn on the OLD 8 counties
   too, so the sites-file join lines up with the map; a Gazetteer join would
   silently produce 9 FIPS codes this map has no geometry for and drop all 8
   real ones as "unmatched".

2. **Virginia's "Charles City County" prints as bare `Charles` in the
   annual file** — a truncation bug in AQS's own output, not a real county
   named "Charles" (Virginia has none). `aqs_sites.csv` resolves it
   unambiguously to County Code 036 = Charles City County, FIPS 51036.
   A Gazetteer name-match would have flagged this as a failure needing a
   hand fix; the sites file already knows the answer.

(Alaska did split one census area — old Valdez-Cordova, FIPS 02261 — into
Chugach + Copper River in 2019; the 2023 Gazetteer carries the split, this
map's cb_2017 geometry still carries the old single area. Checked: no AQS
county name in the pull falls in that area for the selected year, so it
does not actually bite here — noted for the next person who re-runs this
after a future year adds a monitor there.)

Two (State Name, County Name) pairs resolve to real FIPS codes that are NOT
in this map's 3,220-county universe (`public/datasets/geographic/
counties.geojson`, which includes Puerto Rico's 78 municipios but not the
Virgin Islands) and are dropped, not written as a false "no data" row for a
county that was never asked about:

  - `Country Of Mexico` / `SONORA` — a border air-quality monitor AQS tracks
    on the Mexican side for binational reporting; not a US county at all.
  - `Virgin Islands` / `St John` — a real US county-equivalent (FIPS 78020)
    that this map's basemap does not draw.

## county_name / state: this repo's own canonical list, not AQS's free text

As FEMA's disaster-declarations script also does: `county_name`/`state` are
taken from `public/datasets/geographic/county-lookup.json` (3,142 standard
counties) by GEOID, not from AQS's own spelling — which would otherwise
print Puerto Rico's Mayagüez as "Mayagnez" (an AQS encoding artifact) and
Maryland's independent city as "Baltimore (City)" rather than "Baltimore
city". `county-lookup.json` has no Puerto Rico rows, so the 8 PR municipios
with a 2025 monitor fall back to the Census Gazetteer's own NAME column
(stripped of its " Municipio" suffix), which does carry accented PR names
correctly.

## Blank is not zero (this is the dominant feature of this layer)

A county absent from the annual file has NO monitor — EPA/state/local/tribal
monitors are sited in populated and/or already-polluted places, so roughly
two thirds of the 3,220-county universe will be blank here, and that is
"unmonitored", never "clean". A county PRESENT in the file is a true
measurement: `very_unhealthy_days: 0` on a monitored county is a real zero,
not a gap. This script never writes a row for an unmonitored county and
never fills a monitored county's columns with 0 for anything the source did
not report (every monitored county has non-null counts for every requested
column — checked across all 983 rows written).

## unhealthy_or_worse_days / share_days_unhealthy_or_worse_pct

`unhealthy_or_worse_days` = Unhealthy for Sensitive Groups + Unhealthy + Very
Unhealthy + Hazardous days — the PRIMARY column, because "sensitive groups"
(children, elderly, anyone with asthma or heart/lung disease — exactly the
population a livability map should weight) is the first AQI threshold at
which air quality is actionable for someone. `share_days_unhealthy_or_worse_pct`
divides that by `Days with AQI` (not 365), because a county monitored only
40 days a year and unhealthy on 10 of them is a 25% share, not an 2.7% share
against a denominator it was never measured against the rest of.

A county's single AQI reading on a given day is already its WORST monitor's
reading that day (how AQS/EPA define a county-day AQI) — one bad monitor in
an otherwise-clean county can carry the whole county's day. And a monitoring
network sized for a bad wildfire-smoke year will show it: 2025's counts
reflect whatever smoke, ozone, and industrial-emission days actually
occurred that year, not a long-run average.
"""
import csv
import io
import json
import os
import time
import urllib.request
import zipfile
from collections import defaultdict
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


HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "aqs")
DEST = f"{STAGING_ROOT}/wave6/air-quality-county/library/datasets/air-quality-county"
COUNTY_LOOKUP_PATH = f"{REPO_ROOT}/public/datasets/geographic/county-lookup.json"
COUNTIES_GEOJSON_PATH = f"{REPO_ROOT}/public/datasets/geographic/counties.geojson"
GAZETTEER_PATH = f"{STAGING_ROOT}/download/census-gazetteer/2023_Gaz_counties_national.txt"

BASE = "https://aqs.epa.gov/aqsweb/airdata"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest; contact: nick@claimant.us)"}
CANDIDATE_YEARS_BACK = 3  # current year and the two before it
COMPLETE_YEAR_MEDIAN_THRESHOLD = 350  # out of 365/366 -- see docstring


def fetch(url, tries=5):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
                return r.read()
        except Exception:
            if n == tries - 1:
                raise
            time.sleep(2 ** n)


def cached_zip_csv(zip_name, csv_name):
    """Download-and-cache one AQS zip, return its one CSV's rows as text."""
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, zip_name)
    if not (os.path.exists(path) and os.path.getsize(path) > 0):
        data = fetch(f"{BASE}/{zip_name}")
        with open(path, "wb") as fh:
            fh.write(data)
        time.sleep(0.4)
    with zipfile.ZipFile(path) as z:
        with z.open(csv_name) as fh:
            return io.TextIOWrapper(fh, encoding="utf-8-sig").read()


def load_annual(year):
    text = cached_zip_csv(f"annual_aqi_by_county_{year}.zip", f"annual_aqi_by_county_{year}.csv")
    return list(csv.DictReader(io.StringIO(text)))


def pick_year():
    """Latest year whose median `Days with AQI` clears the complete-year bar."""
    now_year = datetime.now(timezone.utc).year
    checked = []
    for year in range(now_year, now_year - CANDIDATE_YEARS_BACK - 1, -1):
        try:
            rows = load_annual(year)
        except Exception as e:
            checked.append((year, None, None, f"fetch failed: {e}"))
            continue
        if not rows:
            checked.append((year, 0, None, "no rows"))
            continue
        days = sorted(int(r["Days with AQI"]) for r in rows)
        median = days[len(days) // 2]
        checked.append((year, len(rows), median, "complete" if median >= COMPLETE_YEAR_MEDIAN_THRESHOLD else "partial"))
        if median >= COMPLETE_YEAR_MEDIAN_THRESHOLD:
            return year, checked
    raise SystemExit(f"no complete year found among {checked}")


def load_sites_crosswalk():
    """(State Name, County Name) -> 5-digit GEOID, from AQS's own site list."""
    text = cached_zip_csv("aqs_sites.zip", "aqs_sites.csv")
    sites = list(csv.DictReader(io.StringIO(text)))
    crosswalk = {}
    collisions = []
    for row in sites:
        sn = row["State Name"].strip()
        cn = row["County Name"].strip()
        sc = row["State Code"].strip()
        cc = row["County Code"].strip()
        if not (sn and cn and sc and cc):
            continue
        geoid = sc.zfill(2) + cc.zfill(3)
        key = (sn, cn)
        if key in crosswalk and crosswalk[key] != geoid:
            collisions.append((key, crosswalk[key], geoid))
        crosswalk[key] = geoid
    if collisions:
        raise SystemExit(f"aqs_sites.csv is not a clean 1:1 name->FIPS crosswalk: {collisions}")
    return crosswalk


def load_county_universe():
    geo = json.load(open(COUNTIES_GEOJSON_PATH))
    return {f["properties"]["GEOID"] for f in geo["features"]}


def load_name_lookup():
    """GEOID -> (county_name, state). Primary: this repo's 3,142-county
    canonical list (by GEOID, same as the FEMA script). Fallback for GEOIDs
    it does not carry (Puerto Rico's 72xxx municipios): the Census
    Gazetteer's own NAME column, " Municipio" suffix stripped, state "PR"."""
    lookup = {}
    for r in json.load(open(COUNTY_LOOKUP_PATH)):
        lookup[r["geoId"]] = (r["baseName"], r["stateAbbr"])
    with open(GAZETTEER_PATH, encoding="utf-8") as f:
        header = f.readline().rstrip("\n").split("\t")
        for line in f:
            parts = line.rstrip("\n").split("\t")
            row = dict(zip(header, parts))
            if row["USPS"] != "PR":
                continue
            geoid = row["GEOID"]
            if geoid in lookup:
                continue
            name = row["NAME"].strip()
            if name.endswith(" Municipio"):
                name = name[: -len(" Municipio")]
            lookup[geoid] = (name, "PR")
    return lookup


def main():
    year, year_checks = pick_year()
    print("Year candidates checked (newest first):")
    for y, n, median, verdict in year_checks:
        print(f"  {y}: {n} rows, median Days with AQI {median} -> {verdict}")
    print(f"\nSelected year: {year} (latest with median Days with AQI >= {COMPLETE_YEAR_MEDIAN_THRESHOLD})")

    rows = load_annual(year)
    crosswalk = load_sites_crosswalk()
    universe = load_county_universe()
    names = load_name_lookup()

    unmatched_names = []
    dropped_outside_universe = []
    counties = {}
    for r in rows:
        state, county = r["State"].strip(), r["County"].strip()
        geoid = crosswalk.get((state, county))
        if geoid is None:
            unmatched_names.append((state, county))
            continue
        if geoid not in universe:
            dropped_outside_universe.append((state, county, geoid))
            continue
        county_name, out_state = names.get(geoid, (county, state[:2].upper()))
        days_with_aqi = int(r["Days with AQI"])
        usg = int(r["Unhealthy for Sensitive Groups Days"])
        unhealthy = int(r["Unhealthy Days"])
        very_unhealthy = int(r["Very Unhealthy Days"])
        hazardous = int(r["Hazardous Days"])
        unhealthy_or_worse = usg + unhealthy + very_unhealthy + hazardous
        counties[geoid] = {
            "GEOID": geoid,
            "county_name": county_name,
            "state": out_state,
            "year": year,
            "days_with_aqi": days_with_aqi,
            "good_days": int(r["Good Days"]),
            "moderate_days": int(r["Moderate Days"]),
            "usg_days": usg,
            "unhealthy_days": unhealthy,
            "very_unhealthy_days": very_unhealthy,
            "hazardous_days": hazardous,
            "unhealthy_or_worse_days": unhealthy_or_worse,
            "share_days_unhealthy_or_worse_pct": round(100 * unhealthy_or_worse / days_with_aqi, 1) if days_with_aqi else 0.0,
            "max_aqi": int(r["Max AQI"]),
            "median_aqi": int(r["Median AQI"]),
            "pm25_days": int(r["Days PM2.5"]),
            "ozone_days": int(r["Days Ozone"]),
        }

    print(f"\nAnnual-file rows: {len(rows)}")
    print(f"Name-match failures (not resolved by aqs_sites.csv): {len(unmatched_names)}")
    for u in unmatched_names:
        print("  ", u)
    print(f"Resolved FIPS outside this map's {len(universe):,}-county universe (dropped): {len(dropped_outside_universe)}")
    for d in dropped_outside_universe:
        print("  ", d)

    monitored = len(counties)
    blank = len(universe) - monitored
    print(f"\nCounties with a monitor (written to the file): {monitored:,}")
    print(f"Counties with no monitor (blank on the map): {blank:,} ({100*blank/len(universe):.1f}% of {len(universe):,})")

    out_rows = sorted(counties.values(), key=lambda c: c["GEOID"])
    top5 = sorted(out_rows, key=lambda c: -c["unhealthy_or_worse_days"])[:5]
    print("\nTop 5 counties by unhealthy-or-worse AQI days:")
    for c in top5:
        print(f"  {c['county_name']}, {c['state']} ({c['GEOID']}): {c['unhealthy_or_worse_days']} days "
              f"(of {c['days_with_aqi']} monitored, max AQI {c['max_aqi']})")

    OUT = ["GEOID", "county_name", "state", "year", "days_with_aqi", "good_days", "moderate_days",
           "usg_days", "unhealthy_days", "very_unhealthy_days", "hazardous_days",
           "unhealthy_or_worse_days", "share_days_unhealthy_or_worse_pct", "max_aqi", "median_aqi",
           "pm25_days", "ozone_days"]

    os.makedirs(DEST, exist_ok=True)
    csv_name = f"aqi-days-{year}-county.csv"
    with open(os.path.join(DEST, csv_name), "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=OUT)
        w.writeheader()
        w.writerows(out_rows)

    fetched_today = datetime.now(timezone.utc).date().isoformat()
    meta = {
        "title": f"Air quality index days by county (EPA AQS, {year})",
        "source": f"EPA Air Quality System (AQS) pre-generated annual AQI file, annual_aqi_by_county_{year}.zip, pulled {fetched_today}",
        "organization": "epa",
        "category": "environment",
        "status": "published",
        "coverage": {"scope": "national"},
        "dates": {"covers": str(year), "fetched": fetched_today},
        "tags": ["air", "air-quality", "aqi", "environmental-risk", "public-health",
                 "wildfire-smoke", "ozone", "particulates", "site-selection"],
        "meta": {
            "description": (
                f"How many days each monitored county spent in each EPA Air Quality Index category in "
                f"{year}, from AQS's own annual pre-generated file: Good, Moderate, Unhealthy for "
                f"Sensitive Groups, Unhealthy, Very Unhealthy and Hazardous day-counts, the primary "
                f"count and share of days at Unhealthy-for-Sensitive-Groups or worse, the year's max "
                f"and median AQI, and how many days the reading was driven by PM2.5 or by ozone. "
                f"{monitored:,} of {len(universe):,} counties and county-equivalents had a monitor "
                f"reporting in {year} and are populated here; the other {blank:,} ({100*blank/len(universe):.0f}%) "
                f"have NO row at all, which is a true blank for 'no monitor here', never a 0 for 'clean "
                f"air' — see lineage.knownGaps. A monitored county's own 0s (e.g. zero Hazardous Days) "
                f"are real measured zeros."
            ),
            "whatItAnswers": "How many days this county's air quality was unhealthy or worse in the most recent complete year, and which pollutant usually drove it.",
        },
        "lineage": {
            "from": f"{BASE}/annual_aqi_by_county_{year}.zip",
            "source": "epa-aqs-air-quality",
            "script": "library-staging/download/fetch-aqs-aqi-county.py",
            "cleaning": (
                f"{year} chosen over the current year because AQS's pre-generated files update twice a "
                f"year (June: complete prior year; December: ozone-season refresh of the current year) "
                f"and the current year's file is a part-year snapshot until the following June — checked "
                f"by median 'Days with AQI' across counties, not by date alone (see script docstring for "
                f"the numbers). The annual file keys rows by State/County NAME, not FIPS; GEOID was "
                f"resolved via AQS's own aqs_sites.csv (State Name/County Name -> State Code/County "
                f"Code), not the Census Gazetteer, because Connecticut's 2022 switch from 8 counties to "
                f"9 planning-region FIPS codes means the Gazetteer's current CT codes do not match this "
                f"map's cb_2017 county geometry or AQS's own (still 8-county) naming — the sites file "
                f"resolves CT correctly because AQS itself still codes it by the old 8 counties. The "
                f"same sites file also resolved a literal AQS output bug (Virginia's 'Charles City "
                f"County' prints as bare 'Charles' in the annual file) to its real FIPS, 51036, with no "
                f"hand fix needed. Two resolved FIPS were dropped as outside this map's 3,220-county "
                f"universe: a 'Country Of Mexico'/SONORA binational border monitor (not a US county) "
                f"and 'Virgin Islands'/St John (FIPS 78020, a real county-equivalent this map's basemap "
                f"does not draw). county_name/state come from this repo's own "
                f"public/datasets/geographic/county-lookup.json by GEOID (3,142 counties), not from "
                f"AQS's free text, which otherwise prints Puerto Rico's Mayagüez as 'Mayagnez' (an AQS "
                f"encoding artifact) and Baltimore's independent city as 'Baltimore (City)'; the 8 "
                f"Puerto Rico municipios with a {year} monitor fall back to the Census Gazetteer's NAME "
                f"column (county-lookup.json carries no Puerto Rico rows). unhealthy_or_worse_days sums "
                f"Unhealthy-for-Sensitive-Groups + Unhealthy + Very Unhealthy + Hazardous days; "
                f"share_days_unhealthy_or_worse_pct divides that by the county's own Days-with-AQI, not "
                f"by 365, so a county monitored only part of the year is not penalized against days it "
                f"was never measured on."
            ),
            "licence": "public domain",
            "knownGaps": (
                "BLANK MEANS NO MONITOR, NOT CLEAN AIR — this is the dominant feature of this layer. "
                f"Roughly {100*blank/len(universe):.0f}% of the {len(universe):,}-county universe has no "
                "row here because EPA/state/local/tribal monitors are sited in populated and/or already-"
                "polluted places; the two thirds of counties with no monitor at all skew rural and are "
                "invisible on this map, not exonerated by it. A county's AQI on a given day is its WORST "
                "monitor's reading that day, so one poorly-sited monitor can carry an otherwise-clean "
                "county's whole record. Wildfire smoke is a large, year-specific swing factor: a county's "
                f"{year} counts reflect that year's actual fire season, not a long-run average, and a "
                "quiet fire year elsewhere can make a chronically-industrial county look relatively "
                "better by comparison even with no change in its own baseline pollution. days_with_aqi "
                "under 365/366 means only part of the year had a reporting monitor (routine instrument "
                "downtime, a monitor installed or decommissioned mid-year, or a late-reporting agency); "
                "every other count in that row is still real, just over fewer days. pm25_days/ozone_days "
                "say which pollutant the day's AQI was KEYED to, not whether that day was unhealthy — a "
                "Good day can still be a 'PM2.5 day'. The real-time counterpart of this dataset is "
                "AirNow (source 'airnow-air-quality' in this library) — hourly current/forecast AQI by "
                "reporting area or point, versus this file's county-year rollup of history. max_aqi is "
                "published as-is, with no cap or smoothing, and a handful of counties carry values that "
                "look implausible at a glance against the traditional 0-500 AQI scale (8 counties in "
                f"{year} exceed 500, led by El Paso, TX at 2,122) — EPA's 2024 PM2.5 breakpoint update "
                "allows the AQI formula to extrapolate past 500 for extreme short-duration events (dust "
                "storms, wildfire smoke infiltration), so a single-day spike at one monitor can carry a "
                "county's whole-year max; it is not a data-entry error in this script, but it is also "
                "not evidence of a year-round condition, and should be checked against the daily file "
                "before being quoted on its own."
            ),
        },
        "layer": {
            "geometry": "county",
            "file": csv_name,
            "geoKey": "GEOID",
            "valueKey": "unhealthy_or_worse_days",
            "dataType": "count",
            "unit": "days",
            "direction": "lower_better",
            "range": None,
            "name": f"Unhealthy-or-worse air quality days ({year}, EPA AQS)",
            "description": (
                f"Days in {year} this county's air quality reached Unhealthy for Sensitive Groups or "
                f"worse on the EPA Air Quality Index. Roughly two thirds of counties have no monitor."
            ),
            "source": f"EPA AQS annual pre-generated file, {year}",
            "year": year,
        },
        "measures": [
            {"valueKey": "days_with_aqi", "name": "Days with an AQI reading", "unit": "days",
             "direction": "higher_better", "dataType": "count",
             "description": "How many days of the year had any AQI reading at all — the denominator for the share column, and a coverage/confidence flag on its own: under 365/366 means part-year monitoring."},
            {"valueKey": "good_days", "name": "Good AQI days", "unit": "days",
             "direction": "higher_better", "dataType": "count"},
            {"valueKey": "moderate_days", "name": "Moderate AQI days", "unit": "days",
             "direction": "lower_better", "dataType": "count"},
            {"valueKey": "usg_days", "name": "Unhealthy for Sensitive Groups days", "unit": "days",
             "direction": "lower_better", "dataType": "count"},
            {"valueKey": "unhealthy_days", "name": "Unhealthy days", "unit": "days",
             "direction": "lower_better", "dataType": "count"},
            {"valueKey": "very_unhealthy_days", "name": "Very Unhealthy days", "unit": "days",
             "direction": "lower_better", "dataType": "count"},
            {"valueKey": "hazardous_days", "name": "Hazardous days", "unit": "days",
             "direction": "lower_better", "dataType": "count"},
            {"valueKey": "share_days_unhealthy_or_worse_pct", "name": "Share of monitored days unhealthy or worse",
             "unit": "% of monitored days", "direction": "lower_better", "dataType": "percentage"},
            {"valueKey": "max_aqi", "name": "Highest AQI reading of the year", "unit": "AQI",
             "direction": "lower_better", "dataType": "index"},
            {"valueKey": "median_aqi", "name": "Median AQI reading", "unit": "AQI",
             "direction": "lower_better", "dataType": "index"},
            {"valueKey": "pm25_days", "name": "Days AQI was driven by PM2.5", "unit": "days",
             "direction": "higher_better", "dataType": "count",
             "description": "Which pollutant the day's AQI reading was keyed to, not whether that day was unhealthy — a Good day can still be a PM2.5 day. Direction is a formality; this is composition, not a quality judgment."},
            {"valueKey": "ozone_days", "name": "Days AQI was driven by ozone", "unit": "days",
             "direction": "higher_better", "dataType": "count",
             "description": "Which pollutant the day's AQI reading was keyed to, not whether that day was unhealthy. Direction is a formality; this is composition, not a quality judgment."},
        ],
        "rows": {
            "titleColumn": "county_name",
            "searchColumns": ["county_name", "state"],
            "keyColumn": "GEOID",
        },
    }
    # What a gap means, on every column that comes from the same monitors.
    # Evidence: "Blank is not zero" in the docstring. Only a monitored county
    # gets a row, and its 0s are measured.
    for block in [meta["layer"], *meta["measures"]]:
        block["missing"] = {
            "zero": "value",
            "absent": "no_data",
            "note": "A county with no number has no air monitor, which does not mean clean air.",
        }

    json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
    print("\nstaged:", DEST)
    print("files written:", csv_name, "meta.json")


if __name__ == "__main__":
    main()
