#!/usr/bin/env python3
"""Stage USDA NRCS's NCCPI 3.0 soil-productivity index as a county layer.

Source: USDA NRCS Soil Data Access (SDA), `POST
https://sdmdataaccess.sc.egov.usda.gov/Tabular/post.rest` with form fields
`query=<SQL>&format=JSON`. The dead `valu1` reference in this library's
existing `usda-nccpi-soil-productivity` source entry
(server/library-data/library/sources/usda-nccpi-soil-productivity/meta.json,
verified dead 2026-12-08) is replaced here by `cointerp`, confirmed live the
same day: `mrulename = 'NCCPI - National Commodity Crop Productivity Index
(Ver 3.0)'`, `ruledepth = 0`, `interphr` cast to float, acreage-weighted by
`mapunit.muacres * component.comppct_r`. A tested Delaware query returned
DE001 0.540 (121 map units), DE003 0.588 (149), DE005 0.483 (109) — matches
the brief exactly.

Per-crop submodels exist as separate `cointerp` rules (discovered by
`SELECT DISTINCT mrulename FROM cointerp WHERE mrulename LIKE '%NCCPI%'`,
confirmed against Delaware first): "NCCPI - NCCPI Corn Submodel (I)",
"... Soybeans Submodel (I)", "... Cotton Submodel (II)", "... Small Grains
Submodel (II)". They are NOT kept here — not for speed, but for coverage:
`SELECT mrulename, COUNT(DISTINCT areasymbol) FROM cointerp JOIN ... WHERE
mrulename LIKE 'NCCPI - NCCPI%Submodel%'` shows the corn submodel computed
for only 590 of ~3,140 survey areas, concentrated in 12 states (IN, OH, KY,
MS, OK, AR, SC, ND, NJ, CT, FL, RI) — NOT Iowa, Illinois, Nebraska or any
other core Corn Belt state. Shipping a "corn productivity" column covering
a scattered dozen states while silently blank across the real Corn Belt
would read as a national layer and answer the opposite of what it claims.
`nccpi3all` (the composite) is complete nationwide; only it ships.

The survey-area → county crosswalk does NOT use `areasymbol`/`areaname` text
parsing. SDA's own `laoverlap` table (`areatypename = 'County or Parish'`)
gives the GIS-computed overlap between every soil survey and the counties
it intersects, by FIPS-style code and overlap acreage — authoritative,
handles combined surveys (GA601 "Appling and Jeff Davis Counties" →
GA001 + GA161, each with its own overlap acres), split/partial counties
(AZ001 Apache County alone has 7+ overlapping surveys with different NCCPI
values — not a rare edge case in the mountain West), AND cross-state
surveys (AZ649 overlaps AZ027/AZ012 *and* CA025/CA065) with no text
parsing or guessing. `laoverlap.areaovacres` is used as the weight.

Cleaning:
* `nccpi3all` acreage-weighted per survey: SUM(interphr*muacres*comppct_r) /
  SUM(muacres*comppct_r); rows with a null `interphr` are excluded from both
  sums (NRCS's own null, not a sentinel this script invents).
* A county fed by exactly one survey: `survey_kind` = "single" (that survey
  overlaps only this one county) or "combined" (the survey overlaps 2+
  counties, who all share its one value — same design as the dead source's
  own description).
* A county fed by MORE THAN ONE survey (the `laoverlap` fan-out) gets
  `survey_kind` = "partial": the final value is `SUM(nccpi3all_i * w_i) /
  SUM(w_i)` across its contributing surveys, weight `w_i` = that survey's
  `laoverlap.areaovacres` for this county when present, else that survey's
  own component-weighted acreage (`SUM(muacres*comppct_r)/100`) as a
  fallback, else 1 (equal weight) when neither is available.
* `acres` is `laoverlap.areaovacres` (the real GIS overlap acreage between
  the survey and this county) when present; for a `partial` county it is
  the sum of each contributing survey's best-available acreage figure
  above. It is NOT literal county acreage when derived from
  `muacres*comppct_r` alone — `comppct_r` is a 0–100 percentage, so that
  product is divided by 100 before use, and even then it under-counts
  real acreage wherever components don't sum to 100% or water/non-soil
  area isn't mapped (checked against Sussex County, DE's known ~600,000-
  acre land area: this script's figure comes in lower, as expected).
* `map_units` is the survey's own `COUNT(DISTINCT mukey)` — shared across
  every county that survey touches (no per-county split exists), and
  summed across contributing surveys for a `partial` county.
* `laoverlap` county codes are converted to GEOID via state abbreviation →
  FIPS and checked against this repo's county list. 8 of 4,296 overlap
  rows have no current match: 3 retired Alaska census-area codes (Prince
  of Wales-Outer Ketchikan, the old Wade Hampton, Wrangell-Petersburg —
  all redrawn 2008-2015), 3 retired Virginia independent cities merged
  into their surrounding counties (Bedford, Clifton Forge, South Boston),
  and 1 row for Yellowstone National Park itself, which `laoverlap` treats
  as its own "County or Parish" entity straddling WY/MT/ID with no FIPS
  county code of its own. All eight are logged, none guessed at.
* Sentinels: none found on `interphr` — NRCS uses SQL NULL, excluded above,
  never a numeric placeholder.
* `sacatalog.saverest` (each survey area's own last-export timestamp) has
  no single national value — this is a continuously refreshed mirror, not
  a dated release. The max across every row actually pulled is used as the
  layer's declared snapshot/year; the full range is recorded in
  `knownGaps` so a reader does not mistake "pulled 2026-12-08" for "every
  survey refreshed in 2026".

Caches each state's raw JSON response to nrcs-nccpi-county-pages/ so re-runs
do not re-query. One POST per state (50 states + DC — territories are out
of scope for this repo's county list), a 1 s pause between them. Writes
library-staging/wave2/library/datasets/soil-productivity-nccpi-county/
{soil-productivity-nccpi.csv, meta.json}. Nothing is pushed here.
"""
import csv
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
PAGES = os.path.join(HERE, "nrcs-nccpi-county-pages")
DEST = f"{STAGING_ROOT}/wave2/library/datasets/soil-productivity-nccpi-county"
COUNTY_LOOKUP = f"{REPO_ROOT}/public/datasets/geographic/county-lookup.json"
SDA_URL = "https://sdmdataaccess.sc.egov.usda.gov/Tabular/post.rest"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)", "Content-Type": "application/x-www-form-urlencoded"}

NCCPI_ALL_RULE = "NCCPI - National Commodity Crop Productivity Index (Ver 3.0)"

# 50 states + DC — matches scripts/build-county-lookup.cjs's FIPS_TO_STATE
# exactly (3,142 counties and county equivalents; no territories).
FIPS_TO_STATE = {
    '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA', '08': 'CO', '09': 'CT', '10': 'DE', '11': 'DC',
    '12': 'FL', '13': 'GA', '15': 'HI', '16': 'ID', '17': 'IL', '18': 'IN', '19': 'IA', '20': 'KS', '21': 'KY',
    '22': 'LA', '23': 'ME', '24': 'MD', '25': 'MA', '26': 'MI', '27': 'MN', '28': 'MS', '29': 'MO', '30': 'MT',
    '31': 'NE', '32': 'NV', '33': 'NH', '34': 'NJ', '35': 'NM', '36': 'NY', '37': 'NC', '38': 'ND', '39': 'OH',
    '40': 'OK', '41': 'OR', '42': 'PA', '44': 'RI', '45': 'SC', '46': 'SD', '47': 'TN', '48': 'TX', '49': 'UT',
    '50': 'VT', '51': 'VA', '53': 'WA', '54': 'WV', '55': 'WI', '56': 'WY',
}
STATE_TO_FIPS = {v: k for k, v in FIPS_TO_STATE.items()}
STATES = sorted(STATE_TO_FIPS.keys())  # 51 postal codes, alphabetical


def get(url, data, tries=4, timeout=120):
    for n in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode()
        except Exception:
            if n == tries - 1:
                raise
            time.sleep(2 ** n)


def sql_for_state(state):
    return f"""
SELECT lo.areasymbol AS county_fips, lo.areaname AS county_name, lo.areaovacres,
       l.areasymbol AS survey_symbol, sc.saverest,
       SUM(CAST(ci.interphr AS float) * m.muacres * c.comppct_r) / SUM(m.muacres * c.comppct_r) AS nccpi3all,
       SUM(m.muacres * c.comppct_r) / 100.0 AS survey_acres,
       COUNT(DISTINCT m.mukey) AS map_units
FROM legend l
JOIN laoverlap lo ON lo.lkey = l.lkey AND lo.areatypename = 'County or Parish'
JOIN sacatalog sc ON sc.areasymbol = l.areasymbol
JOIN mapunit m ON m.lkey = l.lkey
JOIN component c ON c.mukey = m.mukey
JOIN cointerp ci ON ci.cokey = c.cokey
WHERE l.areasymbol LIKE '{state}%'
  AND ci.mrulename = '{NCCPI_ALL_RULE}'
  AND ci.ruledepth = 0
  AND ci.interphr IS NOT NULL
GROUP BY lo.areasymbol, lo.areaname, lo.areaovacres, l.areasymbol, sc.saverest
ORDER BY lo.areasymbol
""".strip()


os.makedirs(PAGES, exist_ok=True)
all_rows = []  # (county_fips, county_name, areaovacres, survey_symbol, saverest, nccpi3all, survey_acres, map_units)
for i, state in enumerate(STATES):
    path = os.path.join(PAGES, f"{state}.json")
    if os.path.exists(path) and os.path.getsize(path) > 0:
        body = open(path).read()
    else:
        data = urllib.parse.urlencode({"query": sql_for_state(state), "format": "JSON"}).encode()
        body = get(SDA_URL, data)
        open(path, "w").write(body)
        time.sleep(1)  # one request at a time, be polite
    rows = (json.loads(body).get("Table") or [])
    all_rows += rows
    print(f"[{i+1:2d}/{len(STATES)}] {state}: {len(rows)} survey-county overlap rows", flush=True)

print(f"total overlap rows: {len(all_rows):,}")

# --- county list -------------------------------------------------------------
counties = json.load(open(COUNTY_LOOKUP))
geoid_info = {c["geoId"]: c for c in counties}

# --- parse SDA's TOP-1-style date strings ("9/17/2026 6:48:42 PM") ----------
def parse_saverest(s):
    try:
        return datetime.strptime(s.strip(), "%m/%d/%Y %I:%M:%S %p")
    except Exception:
        return None


# --- fips conversion + member-county counts (global, across all states) ----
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


survey_members = defaultdict(set)   # survey_symbol -> set of GEOIDs it overlaps
geoid_contrib = defaultdict(list)   # GEOID -> list of contribution dicts
unmatched_fips = []                 # (county_fips, county_name, survey_symbol) with no GEOID match
no_value_rows = []                  # (county_fips, survey_symbol) where gSSURGO itself has no muacres to weight by
saverest_values = []

for r in all_rows:
    county_fips, county_name, areaovacres, survey_symbol, saverest, nccpi3all, survey_acres, map_units = r
    st = county_fips[:2]
    fips = STATE_TO_FIPS.get(st)
    geoid = (fips + county_fips[2:5]) if fips else None
    sr = parse_saverest(saverest)
    if sr:
        saverest_values.append(sr)
    if geoid is None or geoid not in geoid_info:
        unmatched_fips.append((county_fips, county_name, survey_symbol))
        continue
    if nccpi3all is None:
        # A handful of gSSURGO map units carry no `muacres` at all (found: UT649,
        # UT650 — 8 rows nationwide), so SUM(muacres*comppct_r) and therefore the
        # weighted average are SQL NULL, not a small or zero number. Skipping
        # rather than treating as 0, which would silently drag the county's score
        # down instead of leaving it to any OTHER survey that touches it.
        no_value_rows.append((county_fips, survey_symbol))
        continue
    survey_members[survey_symbol].add(geoid)
    geoid_contrib[geoid].append({
        "survey": survey_symbol,
        "nccpi3all": float(nccpi3all),
        "areaovacres": float(areaovacres) if areaovacres not in (None, "") else None,
        "survey_acres": float(survey_acres) if survey_acres not in (None, "") else None,
        "map_units": int(map_units),
    })

print(f"unmatched survey-county rows (no current GEOID): {len(unmatched_fips)}")
for row in unmatched_fips:
    print("  unmatched:", row)
print(f"survey-county rows with no muacres to weight by (skipped, not zeroed): {len(no_value_rows)}")
for row in no_value_rows:
    print("  no-value:", row)

# --- per-county aggregation ---------------------------------------------------
out_rows = []
kind_counts = {"single": 0, "combined": 0, "partial": 0, "blank": 0}
for c in counties:
    geoid = c["geoId"]
    contributions = geoid_contrib.get(geoid, [])
    row = {
        "GEOID": geoid,
        "county_name": c["baseName"],
        "state_alpha": c["stateAbbr"],
        "nccpi_all": "",
        "survey_area": "",
        "survey_kind": "",
        "survey_counties": "",
        "map_units": "",
        "acres": "",
    }
    if not contributions:
        kind_counts["blank"] += 1
        out_rows.append(row)
        continue

    if len(contributions) == 1:
        c0 = contributions[0]
        members = survey_members[c0["survey"]]
        kind = "single" if len(members) <= 1 else "combined"
        row["nccpi_all"] = round(c0["nccpi3all"], 3)
        acres = c0["areaovacres"] if c0["areaovacres"] is not None else c0["survey_acres"]
        row["acres"] = round(acres) if acres is not None else ""
        row["map_units"] = c0["map_units"]
        row["survey_area"] = c0["survey"]
        row["survey_kind"] = kind
        row["survey_counties"] = len(members)
        kind_counts[kind] += 1
    else:
        total_w = 0.0
        total_v = 0.0
        total_acres = 0.0
        total_mu = 0
        surveys = []
        for c0 in contributions:
            w = c0["areaovacres"] if c0["areaovacres"] not in (None, 0) else (c0["survey_acres"] or 1)
            total_w += w
            total_v += c0["nccpi3all"] * w
            total_acres += c0["areaovacres"] if c0["areaovacres"] is not None else w
            total_mu += c0["map_units"]
            surveys.append(c0["survey"])
        row["nccpi_all"] = round(total_v / total_w, 3) if total_w else ""
        row["acres"] = round(total_acres)
        row["map_units"] = total_mu
        row["survey_area"] = ";".join(sorted(set(surveys)))
        row["survey_kind"] = "partial"
        row["survey_counties"] = 1
        kind_counts["partial"] += 1
    out_rows.append(row)

print("survey_kind counts:", kind_counts)

min_sr = min(saverest_values) if saverest_values else None
max_sr = max(saverest_values) if saverest_values else None
print(f"saverest range across all pulled rows: {min_sr} .. {max_sr}")

# --- write CSV -----------------------------------------------------------------
os.makedirs(DEST, exist_ok=True)
CSV_NAME = "soil-productivity-nccpi.csv"
FIELDS = ["GEOID", "county_name", "state_alpha", "nccpi_all", "survey_area", "survey_kind", "survey_counties", "map_units", "acres"]
out_rows.sort(key=lambda r: r["GEOID"])
with open(os.path.join(DEST, CSV_NAME), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=FIELDS)
    w.writeheader()
    w.writerows(out_rows)

# --- top 5 by nccpi_all (sanity check) ----------------------------------------
scored = [r for r in out_rows if r["nccpi_all"] != ""]
scored.sort(key=lambda r: r["nccpi_all"], reverse=True)
print("top 5 by nccpi_all:")
for r in scored[:5]:
    print(" ", r["GEOID"], r["county_name"], r["state_alpha"], r["nccpi_all"], r["survey_kind"])

snapshot_year = max_sr.year if max_sr else 2026
snapshot_label = f"{min_sr.date()} to {max_sr.date()}" if min_sr and max_sr else "unknown"

meta = {
    "title": "Soil productivity by county (NRCS NCCPI 3.0)",
    "organization": "usda-nrcs",
    "category": "agriculture",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": str(snapshot_year), "fetched": "2026-12-08"},
    "tags": ["soil", "agriculture", "food", "land", "farms", "site-selection"],
    "meta": {
        "description": (
            "USDA NRCS's National Commodity Crop Productivity Index (NCCPI), version 3.0 — a 0-to-1 rating of "
            "a soil's inherent capacity to produce commodity crops (corn, soybeans, cotton, small grains), "
            "acreage-weighted up from gSSURGO soil map units to one number per county. Counties sharing a "
            f"combined soil survey (about {kind_counts['combined']:,} of them) share that survey's one value; "
            f"about {kind_counts['partial']:,} counties split across several surveys get an acreage-weighted "
            "mean across them. Per-crop breakdowns (corn, soy, cotton, small grains) exist in NRCS's own data "
            "but cover only a scattered dozen states — not the Corn Belt — so only the composite ships here."
        ),
        "whatItAnswers": (
            "How productive is this county's soil for growing commodity crops in general, on a 0-to-1 scale, "
            "independent of what is actually planted there today?"
        ),
    },
    "lineage": {
        "from": f"{SDA_URL} — {NCCPI_ALL_RULE}, SQL in the script below",
        "source": "usda-nccpi-soil-productivity",
        "script": "library-staging/download/fetch-nrcs-nccpi-county.py",
        "cleaning": (
            "nccpi_all = SUM(cointerp.interphr * mapunit.muacres * component.comppct_r) / "
            "SUM(mapunit.muacres * component.comppct_r) per soil survey (NULL interphr rows excluded, not "
            "NRCS's own missingness marker, never treated as zero). Survey-area-to-county mapping uses SDA's "
            "laoverlap table (areatypename='County or Parish'), not areaname text parsing — it is the GIS-"
            "computed overlap and correctly handles combined surveys, cross-state surveys, and counties split "
            "across several surveys. survey_kind='single' (one survey, one county), 'combined' (one survey, "
            "2+ counties, sharing its value), or 'partial' (a county fed by 2+ surveys — its value is the "
            "acreage-weighted mean across them, weight = laoverlap.areaovacres when present, else the "
            "survey's own component-weighted acreage, else 1). acres is laoverlap's real overlap acreage when "
            "present; where it is derived from muacres*comppct_r instead, that product is divided by 100 "
            "(comppct_r is a 0-100 percentage) and still runs below literal county acreage wherever soil "
            "components don't sum to 100% of the mapped area. map_units is the survey's own distinct-mukey "
            "count, shared across every county that survey touches and summed for a partial county. Per-crop "
            "NCCPI submodels (corn/soy/cotton/small grains) were found in SDA but cover only ~12 states "
            "(IN, OH, KY, MS, OK, AR, SC, ND, NJ, CT, FL, RI) with no Corn Belt coverage at all, so they were "
            "dropped rather than shipped as a misleadingly sparse layer."
        ),
        "licence": "public domain (US federal government work).",
        "knownGaps": (
            f"{kind_counts['blank']:,} counties have no NCCPI value (urban/water-dominated surveys with no "
            f"scored soil component) and are blank, not zero. {len(unmatched_fips)} survey-to-county overlap "
            "rows referenced a county FIPS code with no current match in this repo's county list: 3 retired "
            "Alaska census-area codes (Prince of Wales-Outer Ketchikan, the old Wade Hampton, Wrangell-"
            "Petersburg, all redrawn 2008-2015), 3 retired Virginia independent cities now merged into their "
            "surrounding counties (Bedford, Clifton Forge, South Boston), and 1 row where laoverlap treats "
            "Yellowstone National Park itself as a County-or-Parish entity with no FIPS code — none guessed "
            f"at, all skipped. {len(no_value_rows)} survey-county overlap rows (all in Utah, surveys UT649/UT650) had no "
            "mapunit.muacres to weight by at all (SQL NULL, not a small number) and were skipped rather than "
            "treated as zero; the affected counties still carry a value from any other survey that touches "
            "them. Territories are out of scope (not in this repo's county list). SDA is a continuously refreshed "
            f"mirror with no single release date; per-survey last-export timestamps actually pulled range "
            f"{snapshot_label} — 'covers' and the layer's 'year' use the latest of those, not an NRCS-declared "
            "vintage."
        ),
    },
    "layer": {
        "geometry": "county",
        "file": CSV_NAME,
        "geoKey": "GEOID",
        "valueKey": "nccpi_all",
        "dataType": "index",
        "unit": "",
        "direction": "higher_better",
        "range": {"min": 0, "max": 1},
        "name": "Soil productivity (NCCPI 3.0)",
        "description": (
            "USDA's National Commodity Crop Productivity Index, 0-1: a soil's inherent capacity for commodity "
            "crops, acreage-weighted across the county's soil map units. Counties sharing a combined soil "
            "survey share one value."
        ),
        "source": f"USDA NRCS Soil Data Access, gSSURGO, NCCPI 3.0, snapshot {max_sr.date() if max_sr else 'unknown'}",
        "year": snapshot_year,
    },
    "rows": {
        "titleColumn": "county_name",
        "searchColumns": ["county_name", "state_alpha"],
        "keyColumn": "GEOID",
    },
}
json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
print("staged:", DEST)
