#!/usr/bin/env python3
"""Stage grid interconnection-queue pressure and federal energy-community
designations as a county choropleth layer, with two measure families from two
federal sources.

SOURCE 1 — LBNL "Queued Up" interconnection queues
---------------------------------------------------
Lawrence Berkeley National Laboratory's Queued Up: Characteristics of Power
Plants Seeking Transmission Interconnection, **2026 Edition** (data through
2025). https://emp.lbl.gov/queues — the page itself sits behind a Cloudflare
bot challenge that blocks a plain HTTP client (confirmed: a browser-UA GET to
https://emp.lbl.gov/queues returns 403 with `cf-mitigated: challenge`), but the
page's own static attachment does NOT: a direct GET to the file below returns
200 with no challenge. The page text (recovered via the Wayback Machine's
2026-12-08 snapshot, since web.archive.org's own copy of a Cloudflare-gated
page is unchallenged) names the file as "last updated in May, 2026, and
features interconnection data through the end of 2025":

    https://emp.lbl.gov/sites/default/files/2026-05/LBNL_Ix_Queue_Data_File_thru2025.xlsx
    (confirmed via HTTP HEAD: Last-Modified Thu, 07 May 2026 18:14:31 GMT,
    15,571,236 bytes)

Compiled by LBNL in partnership with GridTracker from all 7 ISOs/RTOs
(CAISO, ERCOT, ISO-NE, MISO, NYISO, PJM, SPP) plus 50 non-ISO utilities
grouped into "West" and "Southeast" balancing areas (see the file's own
"01. Balancing Areas" sheet) — "~98% of the currently installed U.S. electric
generating capacity" per the page text. Licensed CC BY 4.0 (LBNL & GridTracker).

The "03. Complete Queue Data" sheet is one row per interconnection request
(38,201 rows, all statuses). This script keeps q_status == "active" only, per
the brief. Unlike older Queued Up editions, THIS file already carries a
standardized `fips_code` column (5-digit county FIPS, as a number — lost its
leading zero, zero-padded back here) alongside the raw `county`/`state` text,
so a county/state name-match is only a FALLBACK for the small residue of rows
`fips_code` leaves blank, used here via the Census Gazetteer (2023_Gaz_counties
_national.txt, cached at ../census-gazetteer/ from an earlier ingest) exactly
as the brief directs. For the 2026-edition active rows, that fallback resolves
NOTHING new (see RESULTS below) — every active row with a placeable county
already carries a usable fips_code — but the code path is real, not a stub,
because a future edition could regress to name-only.

One hand-fix: fips_code 46113 (South Dakota's Shannon County, renamed Oglala
Lakota County in 2015 with new FIPS 46102) appears on one active row.
counties.geojson only knows 46102. Mapped by hand; everything else in the
active rows either carries a fips_code already in our county universe, or
carries no placeable county at all (84 active rows with neither fips nor a
usable county name — mostly aggregator/TBD interconnection points — plus 4
Mexico-sited CAISO border rows ("Tecate", "Tijuana", "Baja California" — out
of scope, not a US county) and one "Anderson, IN" row that is not a county
name in Indiana at all and so fails the Gazetteer match honestly).

Coverage: counties.geojson's 3,220 GEOIDs are the 50 states + DC + Puerto
Rico (52 jurisdictions; confirmed: STATEFP '72' carries 78 PR municipios).
AK, HI and PR carry ZERO rows of ANY status anywhere in the full LBNL file
(none has an ISO or a named balancing-area utility in this dataset) —
confirmed by scanning the whole "state" column, not assumed (a few rows carry
a Canadian province or "MX" for a Mexico-sited CAISO border request; neither
is a US state and neither changes this). Their 29 + 5 + 78 = 112 counties are
left BLANK on every LBNL-derived column (queued_mw and all its measures), not
computed as 0: this is "outside the data's coverage," which is a different
fact from "zero projects here." Every other state (48 + DC) has at least one
row somewhere in the file, so a county there with no active project in it is
a real, computed 0.

SOURCE 2 — DOE/NETL/IRS Inflation Reduction Act energy-community designations
-------------------------------------------------------------------------------
https://energycommunities.gov/energy-community-tax-credit-bonus/ — the IWG's
own site — no longer resolves (confirmed with three independent resolvers:
the sandbox's local resolver, Google DNS-over-HTTPS, and Cloudflare
DNS-over-HTTPS all return an empty/NXDOMAIN-shaped answer for
energycommunities.gov; other .gov domains, e.g. energy.gov and irs.gov,
resolve fine from the same network, so this is the one domain, not a general
block). The underlying data is still live on NETL's Energy Data eXchange
(the energycommunities.gov page itself named EDX as the download host):
https://edx.netl.doe.gov/dataset/ira-energy-community-data-layers (CKAN;
fetched via its public `package_show` API, since the page's own resource list
is loaded by JS the fetcher cannot run). Package metadata_modified
2024-06-07 — the EDX page text (recovered the same way) states the next
update ("2025 Annual Statistical Area Category and Coal Closure Category
Update") was expected "likely ... in May 2025"; nothing newer is on EDX as of
this fetch (checked via `package_search`), so v2024_1 — reflecting 2023
unemployment-rate data and in effect "as of June 7, 2024" per NETL's own
wording — is the most current federal publication found. Designation year
used throughout: **2024** (both layers).

Two zips, both CC BY (NETL's own license field) / public domain (US federal
government work):
  - MSA_NMSA_EC_FFE_v2024_1.zip → MSA_NonMSA_EnergyCommunities_FossilFuelEmp_
    v2024_1.csv: one row per county that meets the 0.17% fossil-fuel-
    employment (FFE) threshold (ALL 1,949 rows have ffe_qual_status=="Yes" —
    this file is pre-filtered to FFE-qualifying counties only), carrying
    `ec_qual_status` — whether the county's MSA/non-MSA ALSO clears the
    unemployment-rate test and so is an energy community this year. Already
    keyed by `geoid_county_2020` (5-digit county FIPS) — no name-matching
    needed.
  - Coal_Closures_EnergyComm_v2024_1.zip → IRA_EnergyComm_CTracts_
    CoalClosures_v2024_1.csv: one row per US census tract (85,528 rows) with
    Mine_Closure / Generator_Closure / Adjacent_to_Closure each "Yes", "No" or
    "#N/A" (not evaluated — far from any relevant coal mine or generator).
    Every evaluated tract (4,325 of them) has at least one "Yes": NETL only
    evaluates tracts with some chance of qualifying, so there is no
    "evaluated but qualifies on none of the three" case to adjudicate.

Per the brief, `energy_community` is the STATISTICAL-AREA flag only
(ec_qual_status=="Yes"); the coal-closure count is its own measure
(`coal_closure_tracts`); `energy_community_kind` folds both into one ordinal
(0 none, 1 statistical-area only, 2 coal-closure only, 3 both) because a
county-level layer cannot show the popup text a tract-level coal layer would
carry. All three are populated for EVERY county, AK/HI included — this
designation list is independent of grid-queue coverage and is complete.

One hand-fix here too: both source files use 2020 census-tract/county
geography, which splits Alaska's old "Valdez-Cordova Census Area" (02261 —
what counties.geojson, cb_2017 vintage, still carries) into "Chugach Census
Area" (02063) and "Copper River Census Area" (02066) — the same AK boundary
seam fetch-padus-county-stats.py hit. Both halves are folded back onto 02261:
energy_community = 1 if EITHER half qualifies; coal_closure_tracts = the sum
of qualifying tracts across both. Everything else absent from
counties.geojson's 3,220 GEOIDs is a real US territory (AS/GU/MP/PR/VI —
FIPS state prefixes 60/66/69/72/78) genuinely out of scope, not a name-match
failure, and is counted separately rather than reported as "unmatched."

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
from datetime import datetime

import openpyxl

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
CACHE_DIR = os.path.join(HERE, "energy")
GAZETTEER_PATH = os.path.join(HERE, "census-gazetteer", "2023_Gaz_counties_national.txt")
COUNTIES_GEOJSON = f"{REPO_ROOT}/public/datasets/geographic/counties.geojson"
DEST = f"{STAGING_ROOT}/wave6/energy-pressure-county/library/datasets/energy-pressure-county"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest; research@claimant.us)"}
FETCHED = "2026-12-09"

LBNL_XLSX_URL = "https://emp.lbl.gov/sites/default/files/2026-05/LBNL_Ix_Queue_Data_File_thru2025.xlsx"
LBNL_XLSX_PATH = os.path.join(CACHE_DIR, "LBNL_Ix_Queue_Data_File_thru2025.xlsx")
LBNL_PUBLISHED = "2026-05-07"  # file's own Last-Modified date

MSA_ZIP_URL = (
    "https://edx.netl.doe.gov/storage/f/edx/2024/06/2024-06-07T01:36:36.743668/"
    "13454403-ef6b-479b-b720-d5e3eaefbb91/MSA_NMSA_EC_FFE_v2024_1.zip"
)
MSA_ZIP_PATH = os.path.join(CACHE_DIR, "MSA_NMSA_EC_FFE_v2024_1.zip")
MSA_CSV_NAME = "MSA_NonMSA_EnergyCommunities_FossilFuelEmp_v2024_1.csv"

COAL_ZIP_URL = (
    "https://edx.netl.doe.gov/storage/f/edx/2024/06/2024-06-07T01:34:50.394202/"
    "4006c9da-f99c-4731-97b2-633cc1578994/Coal_Closures_EnergyComm_v2024_1.zip"
)
COAL_ZIP_PATH = os.path.join(CACHE_DIR, "Coal_Closures_EnergyComm_v2024_1.zip")
COAL_CSV_NAME = "IRA_EnergyComm_CTracts_CoalClosures_v2024_1.csv"
ENERGY_COMMUNITY_PUBLISHED = "2024-06-07"  # NETL package metadata_modified

# South Dakota's Shannon County was renamed Oglala Lakota County in 2015, FIPS
# 46113 -> 46102. counties.geojson only knows 46102; LBNL's fips_code column
# still carries one active row under the retired code.
LBNL_FIPS_FIX = {"46113": "46102"}

# 2020-vintage Alaska census-area split (see docstring) folded back onto the
# pre-2019 undivided county counties.geojson still carries.
AK_MERGE_2020 = {"02063": "02261", "02066": "02261"}

# US territory FIPS state prefixes that are genuinely OUTSIDE
# counties.geojson's universe (American Samoa, Guam, Northern Mariana
# Islands, US Virgin Islands) — not a match failure. Puerto Rico (72) is
# deliberately NOT here: counties.geojson's 3,220 GEOIDs include PR's 78
# municipios (STATEFP '72'), so a '72' row belongs in valid_geoids already;
# one that is not would be a real mismatch worth seeing as "unmatched",
# not swallowed here as "out of scope."
TERRITORY_STATE_PREFIXES = {"60", "66", "69", "78"}

STATE_FIPS = {
    "AL": "01", "AK": "02", "AZ": "04", "AR": "05", "CA": "06", "CO": "08", "CT": "09",
    "DE": "10", "DC": "11", "FL": "12", "GA": "13", "HI": "15", "ID": "16", "IL": "17",
    "IN": "18", "IA": "19", "KS": "20", "KY": "21", "LA": "22", "ME": "23", "MD": "24",
    "MA": "25", "MI": "26", "MN": "27", "MS": "28", "MO": "29", "MT": "30", "NE": "31",
    "NV": "32", "NH": "33", "NJ": "34", "NM": "35", "NY": "36", "NC": "37", "ND": "38",
    "OH": "39", "OK": "40", "OR": "41", "PA": "42", "RI": "44", "SC": "45", "SD": "46",
    "TN": "47", "TX": "48", "UT": "49", "VT": "50", "VA": "51", "WA": "53", "WV": "54",
    "WI": "55", "WY": "56",
}
FIPS_TO_USPS = {v: k for k, v in STATE_FIPS.items()}
FIPS_TO_USPS["72"] = "PR"  # not in STATE_FIPS (that dict is the 50 states + DC only), but
                           # counties.geojson carries PR's 78 municipios under STATEFP 72.

SUFFIXES = [
    " City and Borough", " Census Area", " Borough", " Municipality",
    " Parish", " County", " city",
]


def fold(s: str) -> str:
    """Accent-, case- and 'St.'-vs-'Saint'-insensitive compare key."""
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = s.lower().strip()
    s = s.replace("st. ", "saint ").replace("st ", "saint ")
    return " ".join(s.split())


def strip_suffix(name: str) -> str:
    for suf in SUFFIXES:
        if name.endswith(suf):
            return name[: -len(suf)]
    return name


def fetch(url: str, path: str, label: str) -> None:
    if os.path.exists(path) and os.path.getsize(path) > 0:
        print(f"cached {label}: {path} ({os.path.getsize(path):,} bytes)")
        return
    print(f"downloading {label} ...", flush=True)
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=180) as r:
        data = r.read()
    with open(path, "wb") as fh:
        fh.write(data)
    time.sleep(0.5)
    print(f"cached {label}: {path} ({os.path.getsize(path):,} bytes)")


def extract_member(zip_path: str, member_suffix: str, out_name: str) -> str:
    out_path = os.path.join(CACHE_DIR, out_name)
    if os.path.exists(out_path) and os.path.getsize(out_path) > 0:
        return out_path
    with zipfile.ZipFile(zip_path) as z:
        names = [n for n in z.namelist() if n.endswith(member_suffix)]
        if not names:
            raise RuntimeError(f"{member_suffix} not found in {zip_path}")
        with z.open(names[0]) as src, open(out_path, "wb") as dst:
            dst.write(src.read())
    return out_path


os.makedirs(CACHE_DIR, exist_ok=True)

# --- 1. fetch everything -----------------------------------------------------
fetch(LBNL_XLSX_URL, LBNL_XLSX_PATH, "LBNL Queued Up 2026 Edition data file")
fetch(MSA_ZIP_URL, MSA_ZIP_PATH, "NETL MSA/non-MSA energy-community v2024_1 zip")
fetch(COAL_ZIP_URL, COAL_ZIP_PATH, "NETL coal-closure energy-community v2024_1 zip")
msa_csv_path = extract_member(MSA_ZIP_PATH, MSA_CSV_NAME, MSA_CSV_NAME)
coal_csv_path = extract_member(COAL_ZIP_PATH, COAL_CSV_NAME, COAL_CSV_NAME)

# --- 2. county universe + Gazetteer fallback index --------------------------
with open(COUNTIES_GEOJSON) as fh:
    counties = json.load(fh)["features"]
valid_geoids = {f["properties"]["GEOID"] for f in counties}
by_geoid = {f["properties"]["GEOID"]: f["properties"] for f in counties}
print(f"county universe: {len(counties):,} GEOIDs")

gaz_index: dict[tuple[str, str], list[str]] = {}
with open(GAZETTEER_PATH, encoding="utf-8") as fh:
    reader = csv.DictReader(fh, delimiter="\t")
    for row in reader:
        usps = row["USPS"].strip()
        geoid = row["GEOID"].strip()
        name = row["NAME"].strip()
        for candidate in (name, strip_suffix(name)):
            gaz_index.setdefault((usps, fold(candidate)), []).append(geoid)
print(f"Gazetteer index: {len(gaz_index):,} (state, name) keys")


def gazetteer_match(county: str, state: str) -> str | None:
    """County/state text -> GEOID via the Gazetteer, falling back to a
    suffix-stripped compare. Returns None (not raises) on no match or a
    match that lands outside counties.geojson's own GEOID set (e.g. a
    Gazetteer-only region)."""
    if not county or not state:
        return None
    usps = state.strip().upper()
    for candidate in (county.strip(), strip_suffix(county.strip())):
        hits = gaz_index.get((usps, fold(candidate)))
        if hits and len(hits) == 1 and hits[0] in valid_geoids:
            return hits[0]
    return None


def resolve_geoid(fips_code, county, state) -> tuple[str | None, str]:
    """-> (GEOID or None, reason). Tries fips_code first (LBNL's own
    standardized column), then the Gazetteer name-match fallback."""
    if fips_code not in (None, ""):
        fips_str = str(int(fips_code)).zfill(5)
        fips_str = LBNL_FIPS_FIX.get(fips_str, fips_str)
        if fips_str in valid_geoids:
            return fips_str, "fips"
        if fips_str[:2] in TERRITORY_STATE_PREFIXES:
            return None, "out_of_scope"
        return None, "fips_not_in_universe"
    matched = gazetteer_match(county or "", state or "")
    if matched:
        return matched, "name_match"
    if not county:
        return None, "blank"
    return None, "unmatched"


# --- 3. LBNL "Complete Queue Data" ------------------------------------------
wb = openpyxl.load_workbook(LBNL_XLSX_PATH, read_only=True, data_only=True)
ws = wb["03. Complete Queue Data"]
rows_iter = ws.iter_rows(min_row=2, values_only=True)
header = next(ws.iter_rows(min_row=2, max_row=2, values_only=True))
idx = {name: i for i, name in enumerate(header)}

TYPE_BUCKET = {
    "Solar": "solar",
    "Wind": "wind",
    "Offshore Wind": "wind",
    "Battery": "storage",
    "Other Storage": "storage",
    "Gas": "gas",
}


def bucket_of(type_name: str | None) -> str:
    if not type_name:
        return "other"
    return TYPE_BUCKET.get(type_name, "other")


# States with at least one row of ANY status anywhere in the file — the
# data's own coverage footprint. Computed from the data, not assumed.
all_rows = list(rows_iter)
covered_usps = {row[idx["state"]].strip().upper() for row in all_rows if row[idx["state"]]}
covered_statefp = {STATE_FIPS[u] for u in covered_usps if u in STATE_FIPS}
uncovered_statefp = {f["properties"]["STATEFP"] for f in counties} - covered_statefp
blank_geoids = {g for g, p in by_geoid.items() if p["STATEFP"] in uncovered_statefp}
print(f"LBNL file covers states: {sorted(covered_usps)}")
print(f"states with zero rows (blanked, not zeroed): {sorted(FIPS_TO_USPS.get(s, s) for s in uncovered_statefp)}")
print(f"counties blanked for coverage: {len(blank_geoids)}")

active = [r for r in all_rows if r[idx["q_status"]] == "active"]
print(f"active requests: {len(active):,} of {len(all_rows):,} total rows")

agg: dict[str, dict] = {}
unplaced_count = 0
unplaced_mw = 0.0
unplaced_reasons: dict[str, int] = {}
name_match_hits = 0

# A capacity below zero is a source-data error (11 of 8,513 active rows carry
# a negative mw_1, e.g. Williams County OH's single request at -22 MW). It is
# read as 0 here: a county total below zero cannot sit on the map's log ramp,
# and "no capacity" is the only honest reading of a negative nameplate. The
# count is printed so the omission is measured, not silent.
negative_mw_rows = 0


def mw_or_zero(value) -> float:
    global negative_mw_rows
    if value is None:
        return 0.0
    if value < 0:
        negative_mw_rows += 1
        return 0.0
    return float(value)


for row in active:
    geoid, reason = resolve_geoid(row[idx["fips_code"]], row[idx["county"]], row[idx["state"]])
    mw_total = sum(mw_or_zero(row[idx[f"mw_{n}"]]) for n in (1, 2, 3))
    if geoid is None:
        if reason == "out_of_scope":
            continue  # a real place, just not in our 50-states-plus-DC county universe
        unplaced_count += 1
        unplaced_mw += mw_total
        unplaced_reasons[reason] = unplaced_reasons.get(reason, 0) + 1
        continue
    if reason == "name_match":
        name_match_hits += 1
    b = agg.setdefault(geoid, {
        "projects": 0, "mw": 0.0, "solar": 0.0, "wind": 0.0, "storage": 0.0,
        "gas": 0.0, "other": 0.0, "years": [],
    })
    b["projects"] += 1
    b["mw"] += mw_total
    for n in (1, 2, 3):
        t = row[idx[f"type_{n}"]]
        m = mw_or_zero(row[idx[f"mw_{n}"]])
        if t and m:
            b[bucket_of(t)] += m
    qy = row[idx["q_year"]]
    if qy:
        b["years"].append(int(qy))

print(f"active requests placed to a county: {sum(b['projects'] for b in agg.values()):,}")
print(f"active requests UNPLACED: {unplaced_count:,} ({unplaced_mw:,.0f} MW) — reasons: {unplaced_reasons}")
print(f"of which resolved via Gazetteer name-match fallback: {name_match_hits}")
print(f"negative source capacities read as 0: {negative_mw_rows}")

# Operational-since-2020 capacity: a separate pass over "operational" rows
# (not filtered to active, since by definition an operational project is no
# longer active), same GEOID resolution, same out-of-scope/unplaced handling.
operational_2020 = [
    r for r in all_rows
    if r[idx["q_status"]] == "operational" and r[idx["on_date"]] is not None and r[idx["on_date"]].year >= 2020
]
op_agg: dict[str, float] = {}
op_unplaced_mw = 0.0
for row in operational_2020:
    geoid, reason = resolve_geoid(row[idx["fips_code"]], row[idx["county"]], row[idx["state"]])
    mw_total = sum(mw_or_zero(row[idx[f"mw_{n}"]]) for n in (1, 2, 3))
    if geoid is None:
        if reason != "out_of_scope":
            op_unplaced_mw += mw_total
        continue
    op_agg[geoid] = op_agg.get(geoid, 0.0) + mw_total
print(f"operational-since-2020 rows: {len(operational_2020):,}, placed MW: {sum(op_agg.values()):,.0f}, unplaced MW: {op_unplaced_mw:,.0f}")

# --- 4. energy-community designations ---------------------------------------
with open(msa_csv_path, encoding="utf-8-sig") as fh:
    msa_rows = list(csv.DictReader(fh))

ec_yes: set[str] = set()
ec_out_of_scope = 0
ec_unmatched = []
for r in msa_rows:
    geoid = r["geoid_county_2020"].strip()
    geoid = AK_MERGE_2020.get(geoid, geoid)
    is_yes = r["ec_qual_status"].strip().lower() == "yes"
    if geoid in valid_geoids:
        if is_yes:
            ec_yes.add(geoid)
    elif geoid[:2] in TERRITORY_STATE_PREFIXES:
        ec_out_of_scope += 1
    else:
        ec_unmatched.append(geoid)

with open(coal_csv_path, encoding="latin-1") as fh:
    coal_rows = list(csv.DictReader(fh))

coal_count: dict[str, int] = {}
coal_out_of_scope = 0
coal_unmatched = []
for r in coal_rows:
    qualifies = "Yes" in (r["Mine_Closure"], r["Generator_Closure"], r["Adjacent_to_Closure"])
    if not qualifies:
        continue
    geoid = r["geoid_county_2020"].strip()
    geoid = AK_MERGE_2020.get(geoid, geoid)
    if geoid in valid_geoids:
        coal_count[geoid] = coal_count.get(geoid, 0) + 1
    elif geoid[:2] in TERRITORY_STATE_PREFIXES:
        coal_out_of_scope += 1
    else:
        coal_unmatched.append(geoid)

print(f"energy-community statistical-area qualifiers: {len(ec_yes):,} counties "
      f"(territory rows out of scope: {ec_out_of_scope}, unmatched: {len(set(ec_unmatched))})")
print(f"coal-closure qualifying tracts: {sum(coal_count.values()):,} across {len(coal_count):,} counties "
      f"(territory rows out of scope: {coal_out_of_scope}, unmatched: {len(set(coal_unmatched))})")

# --- 5. assemble one row per county -----------------------------------------
FIELDS = [
    "GEOID", "COUNTY", "STATEFP",
    "queued_mw", "queued_projects",
    "queued_solar_mw", "queued_wind_mw", "queued_storage_mw", "queued_gas_mw", "queued_other_mw",
    "oldest_active_queue_year", "operational_since_2020_mw",
    "energy_community", "coal_closure_tracts", "energy_community_kind",
]
rows_out = []
for geoid in sorted(by_geoid):
    p = by_geoid[geoid]
    blanked = geoid in blank_geoids
    b = agg.get(geoid)
    projects = b["projects"] if b else 0

    ec = 1 if geoid in ec_yes else 0
    coal = coal_count.get(geoid, 0)
    kind = (1 if ec else 0) + (2 if coal else 0)

    row = {
        "GEOID": geoid,
        "COUNTY": p["NAME"],
        "STATEFP": p["STATEFP"],
        "energy_community": ec,
        "coal_closure_tracts": coal,
        "energy_community_kind": kind,
    }
    if blanked:
        row.update({k: "" for k in (
            "queued_mw", "queued_projects", "queued_solar_mw", "queued_wind_mw",
            "queued_storage_mw", "queued_gas_mw", "queued_other_mw",
            "oldest_active_queue_year", "operational_since_2020_mw",
        )})
    else:
        row.update({
            "queued_mw": round(b["mw"], 1) if b else 0,
            "queued_projects": projects,
            "queued_solar_mw": round(b["solar"], 1) if b else 0,
            "queued_wind_mw": round(b["wind"], 1) if b else 0,
            "queued_storage_mw": round(b["storage"], 1) if b else 0,
            "queued_gas_mw": round(b["gas"], 1) if b else 0,
            "queued_other_mw": round(b["other"], 1) if b else 0,
            # No sensible "oldest year" with zero active projects — blank, not 0.
            "oldest_active_queue_year": min(b["years"]) if (b and b["years"]) else "",
            "operational_since_2020_mw": round(op_agg.get(geoid, 0.0), 1),
        })
    rows_out.append(row)

os.makedirs(DEST, exist_ok=True)
CSV_NAME = "interconnection-queue-county.csv"
with open(os.path.join(DEST, CSV_NAME), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=FIELDS)
    w.writeheader()
    w.writerows(rows_out)
print(f"rows written: {len(rows_out):,} -> {os.path.join(DEST, CSV_NAME)}")

top5 = sorted(
    (r for r in rows_out if r["queued_mw"] != ""),
    key=lambda r: r["queued_mw"], reverse=True,
)[:5]
print("top 5 counties by queued_mw:")
for r in top5:
    print(f"  {r['COUNTY']} ({r['GEOID']}): {r['queued_mw']:,.0f} MW, {r['queued_projects']} projects")

# --- 6. meta.json -------------------------------------------------------------
meta = {
    "title": "Grid interconnection-queue pressure and energy-community designations by county",
    "source": "LBNL Queued Up 2026 Edition (interconnection queues) + DOE/NETL/IRS IRA energy-community data layers v2024_1",
    "organization": "lbnl",
    "category": "energy",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2025", "published": LBNL_PUBLISHED, "fetched": FETCHED},
    "tags": ["energy", "renewable-energy", "grid", "transmission", "interconnection", "tax-credit", "site-selection"],
    "meta": {
        "description": (
            "How much proposed generation and storage is sitting in a county's interconnection queue "
            "(LBNL's Queued Up, 2026 Edition, active requests only, across all 7 ISOs/RTOs plus 50 "
            "non-ISO utilities) and whether that county carries a federal 'energy community' designation "
            "(DOE/NETL/IRS, Inflation Reduction Act bonus tax-credit areas, 2024 vintage). "
            f"{sum(b['projects'] for b in agg.values()):,} active requests placed to a county; "
            f"{unplaced_count:,} could not be placed ({unplaced_mw:,.0f} MW, mostly rows with no county "
            "recorded at all) and are excluded rather than spread. Alaska, Hawaii and Puerto Rico have "
            "zero rows of any status in the LBNL file — no ISO or named utility there — so their 112 "
            "counties are blank, not zero, on every interconnection-queue column; they still carry a real "
            "energy-community designation, which is a separate, complete federal list."
        ),
        "whatItAnswers": (
            "Is the grid already under pressure to build in this county, and would a project here "
            "qualify for the IRA's energy-community bonus tax credit."
        ),
    },
    "lineage": {
        "from": [LBNL_XLSX_URL, MSA_ZIP_URL, COAL_ZIP_URL],
        "source": "lbnl-queued-up",
        "script": "library-staging/download/fetch-energy-pressure-county.py",
        "cleaning": (
            "LBNL 'Queued Up' 2026 Edition, '03. Complete Queue Data' sheet (38,201 rows, all statuses); "
            "kept q_status=='active' only (8,513 rows). Counties resolved by this file's own `fips_code` "
            "column first (zero-padded to 5 digits; one hand fix, 46113 -> 46102, South Dakota's Shannon "
            "County renamed Oglala Lakota County in 2015), falling back to a county/state name-match "
            "against the 2023 Census Gazetteer (St./Saint folded, County/Parish/Borough/Census Area/"
            "Municipality/'City and Borough'/city suffixes stripped) for rows missing fips_code — which "
            "resolved nothing further for this edition's active rows: every placeable active row already "
            "carried a usable fips_code, and the handful without one (84 blank, 4 Mexico-sited CAISO "
            "border requests, 1 'Anderson, IN' that is not an Indiana county name) genuinely cannot be "
            "placed. queued_mw/queued_projects and the five per-resource MW measures "
            "(queued_solar_mw/queued_wind_mw/queued_storage_mw/queued_gas_mw/queued_other_mw, bucketed "
            "from type_1/2/3 + mw_1/2/3: Solar->solar; Wind and Offshore Wind->wind; Battery and Other "
            "Storage->storage; Gas->gas; everything else (Hydro, Coal, Nuclear, Geothermal, Diesel, Oil, "
            "Hydrogen, Other)->other) sum active rows placed to a county; oldest_active_queue_year is the "
            "minimum q_year among them, left BLANK (not 0) when a covered county has zero active "
            "projects, since there is no 'oldest' of nothing. operational_since_2020_mw is a separate "
            "sum over q_status=='operational' rows with on_date in or after 2020, same GEOID resolution. "
            "COVERAGE: a state is 'in the LBNL file' if ANY row of ANY status anywhere in the full "
            "38,201-row sheet carries it (computed from the data, not assumed) — true for every state "
            "plus DC except Alaska and Hawaii (and Puerto Rico, which the LBNL file never mentions at "
            "all), all three of which have zero rows of any kind. Every LBNL-derived column is BLANK for "
            "AK/HI/PR's 112 counties (outside the data's own coverage), and a real computed 0 everywhere "
            "else a covered county has no active project. "
            "energy_community/coal_closure_tracts/energy_community_kind come from the DOE/NETL source "
            "'doe-energy-communities' (NETL EDX package ira-energy-community-data-layers, v2024_1, 2024 "
            "designation year): energy_community is 1 when the county's row in "
            "MSA_NonMSA_EnergyCommunities_FossilFuelEmp_v2024_1.csv has ec_qual_status=='Yes' (clears "
            "BOTH the 0.17% fossil-fuel-employment threshold AND the unemployment-rate test), 0 "
            "otherwise, INCLUDING a county absent from that file (which is pre-filtered to "
            "FFE-threshold-qualifying counties only, so absence means the FFE test already failed). "
            "coal_closure_tracts counts census tracts in "
            "IRA_EnergyComm_CTracts_CoalClosures_v2024_1.csv with Mine_Closure, Generator_Closure or "
            "Adjacent_to_Closure == 'Yes' (every evaluated tract has at least one Yes; '#N/A' means not "
            "evaluated, i.e. nowhere near a relevant coal mine or generator). energy_community_kind folds "
            "both into one ordinal: 0 none, 1 statistical-area only, 2 coal-closure only, 3 both. Both "
            "DOE files key directly by 5-digit county FIPS (geoid_county_2020) — no name-matching needed "
            "— except Alaska's 2020-vintage split of the old Valdez-Cordova Census Area (02261, what "
            "counties.geojson still carries) into Chugach (02063) and Copper River (02066): both folded "
            "back onto 02261 (energy_community = either qualifies; coal_closure_tracts = both summed). "
            "US territory rows (AS/GU/MP/PR/VI, FIPS state prefixes 60/66/69/72/78) are real places "
            "outside counties.geojson's 50-states-plus-DC universe and are counted separately, not "
            "reported as a match failure."
        ),
        "licence": (
            "LBNL Queued Up data: CC BY 4.0 (The Regents of the University of California, through LBNL, "
            "& GridTracker). DOE/NETL IRA energy-community data layers: Creative Commons Attribution "
            "(NETL's own license field) / US federal government work."
        ),
        "knownGaps": (
            "Interconnection-queue requests are speculative: most historically withdraw (LBNL's own "
            "report: only 13% of capacity requesting interconnection 2000-2020 had reached commercial "
            "operation by end of 2025; 75% had withdrawn). Capacity is nameplate, not expected output. "
            "A multi-county project is attributed to only the first-listed county (LBNL's own "
            "convention, not this script's). County attribution is weaker in some ISOs — ERCOT alone is "
            f"missing county on {854} of its {3757} rows (all statuses) — though that is a property of "
            "the source file, not a defect introduced here. Alaska, Hawaii and Puerto Rico are entirely "
            "outside this edition's queue coverage (blank, not zero) but DO carry a real "
            "energy-community designation (a separate, independent federal list). The energy-community "
            "designation is a snapshot: "
            "NETL's own v2024_1 release notes it stays in effect only until the next annual update is "
            "published (expected, per NETL, around May 2025 as of this release) — as of this fetch "
            "(2026-12-09), energycommunities.gov itself no longer resolves at the DNS level and no newer "
            "designation-year release was found on NETL's EDX catalog, so 2024 remains the vintage used "
            "here; it should be re-checked whenever a newer release surfaces. 11 active rows (all "
            "project_type=='Generation'; type_1 Other x7, Wind x3, Solar x1) carry a NEGATIVE mw_1 in "
            "the source file itself — e.g. Williams County, OH (39171) has exactly one active request, "
            "-22 MW. A negative nameplate is a source error and is read as 0 MW here (the request still "
            "counts as a project), so no county total falls below zero; the script prints how many rows "
            "that touched."
        ),
    },
    "layer": {
        "geometry": "county",
        "file": CSV_NAME,
        "geoKey": "GEOID",
        "valueKey": "queued_mw",
        "dataType": "count",
        "unit": "MW",
        "direction": "higher_better",
        "range": None,
        "name": "Proposed generation and storage in the interconnection queue",
        "description": (
            "Active nameplate capacity (MW) seeking grid interconnection in this county, summed across "
            "every resource type, per LBNL's Queued Up (2026 Edition). This is pressure, not a judgment: "
            "it measures how much the grid wants to build here, not whether that is good or bad for the "
            "county. Blank where the county is outside this edition's ISO/utility coverage (Alaska, "
            "Hawaii, Puerto Rico); 0 is a real count of zero active requests in a covered county."
        ),
        "source": "LBNL Queued Up 2026 Edition, '03. Complete Queue Data'",
        "year": 2025,
    },
    "measures": [
        {"valueKey": "queued_projects", "name": "Active interconnection requests",
         "description": "Count of active interconnection requests (any resource type) with a project in this county.",
         "unit": "projects", "direction": "higher_better", "dataType": "count", "range": None},
        {"valueKey": "queued_solar_mw", "name": "Active queued solar capacity",
         "description": "Active nameplate solar capacity (MW) in this county's interconnection queue.",
         "unit": "MW", "direction": "higher_better", "dataType": "count", "range": None},
        {"valueKey": "queued_wind_mw", "name": "Active queued wind capacity",
         "description": "Active nameplate wind capacity (MW, onshore + offshore) in this county's interconnection queue.",
         "unit": "MW", "direction": "higher_better", "dataType": "count", "range": None},
        {"valueKey": "queued_storage_mw", "name": "Active queued storage capacity",
         "description": "Active nameplate battery/other storage capacity (MW) in this county's interconnection queue.",
         "unit": "MW", "direction": "higher_better", "dataType": "count", "range": None},
        {"valueKey": "queued_gas_mw", "name": "Active queued gas capacity",
         "description": "Active nameplate natural-gas capacity (MW) in this county's interconnection queue.",
         "unit": "MW", "direction": "higher_better", "dataType": "count", "range": None},
        {"valueKey": "queued_other_mw", "name": "Active queued other-resource capacity",
         "description": "Active nameplate capacity (MW) for hydro, coal, nuclear, geothermal, diesel, oil, hydrogen and unclassified 'Other' resources.",
         "unit": "MW", "direction": "higher_better", "dataType": "count", "range": None},
        {"valueKey": "oldest_active_queue_year", "name": "Oldest active queue entry",
         "description": "The earliest interconnection-request year still active in this county's queue. Blank when the county has no active requests.",
         "unit": "year", "direction": "higher_better", "dataType": "years", "range": None},
        {"valueKey": "operational_since_2020_mw", "name": "Capacity reaching operation since 2020",
         "description": "Nameplate capacity (MW) that entered this county's queue and has since reached commercial operation in or after 2020.",
         "unit": "MW", "direction": "higher_better", "dataType": "count", "range": None},
        {"valueKey": "energy_community", "name": "Energy-community statistical area (IRA bonus credit)",
         "description": "1 if the county lies in an MSA/non-MSA that clears both the fossil-fuel-employment and unemployment-rate tests for the IRA energy-community bonus tax credit (2024 designation year), else 0. Complete for every county.",
         "unit": "flag (0/1)", "direction": "higher_better", "dataType": "ordinal", "range": {"min": 0, "max": 1}},
        {"valueKey": "coal_closure_tracts", "name": "Qualifying coal-closure census tracts",
         "description": "Count of census tracts in this county that qualify as an energy community via a coal mine closure (since 1999), coal-fired generator retirement (since 2009), or direct adjacency to one.",
         "unit": "tracts", "direction": "higher_better", "dataType": "count", "range": None},
        {"valueKey": "energy_community_kind", "name": "Energy-community designation type",
         "description": "0 none, 1 statistical-area only, 2 coal-closure tracts only, 3 both.",
         "unit": "category", "direction": "higher_better", "dataType": "ordinal", "range": {"min": 0, "max": 3}},
    ],
    "rows": {
        "titleColumn": "COUNTY",
        "searchColumns": ["COUNTY"],
        "keyColumn": "GEOID",
    },
}
with open(os.path.join(DEST, "meta.json"), "w") as fh:
    json.dump(meta, fh, indent=2, ensure_ascii=False)
print("staged:", DEST)
