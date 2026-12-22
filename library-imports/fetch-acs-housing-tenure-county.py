#!/usr/bin/env python3
"""Stage ACS 5-year housing tenure, cost burden and income by race as a
county-level library dataset.

Source: the Census Data API, 2024 5-year American Community Survey
(2020-2024 period estimates): https://api.census.gov/data/2024/acs/acs5 .
2025 5-year estimates are not yet published as of 2026-12-08, so this is
the current vintage.

The API accepts `for=county:*` as one national request per table group
(~3,222 rows: 50 states + DC, with Connecticut's 9 planning regions
replacing its 8 legacy counties since the 2023 vintage, plus Puerto Rico's
78 municipios, which the 5-year product — unlike the 1-year — includes).
Requests are grouped by table (well under the 50-variable cap) so each
group is one cache file and the whole run is 7 HTTP calls, not 1 and not
27.

Tables: B25003/B25003B (tenure, all / Black alone householder), B25002
(occupancy status), B25064 (median gross rent), B25077 (median home
value), B25070 (gross rent as % of income), B25091 (mortgage status by
cost burden), B19013/B19013B (median household income, all / Black
alone), B19001/B19001B (households by income bracket, all / Black alone
— used here only for their universe totals, i.e. household counts).

Cleaning:
* ACS sentinel family: any numeric value <= -222222222 (covers
  -666666666 "median could not be computed", -333333333, -222222222 and
  JSON null) is blanked, never treated as a real negative number or as
  zero. Applied to every E-suffixed cell before any arithmetic, so a
  computed rate with a sentinel input is blanked rather than wrong.
* Margins of error (M-suffixed) are not fetched at all — out of the
  table per the brief, since every rate here already carries its own
  small-sample risk flagged in meta.knownGaps instead of a parallel
  column.
* GEOID = state FIPS (2-digit) + county FIPS (3-digit) from the API's own
  `state`/`county` columns, not parsed out of NAME.
* state / county_name parsed from NAME by splitting on the last ", " —
  e.g. "Autauga County, Alabama" -> county_name "Autauga County", state
  "Alabama". Works unchanged for Connecticut's planning regions
  ("Capitol Planning Region, Connecticut") and Puerto Rico's municipios
  ("Adjuntas Municipio, Puerto Rico").
* black_homeownership_rate_pct is blanked whenever black_households < 50
  (B19001B_001E), not just when the ACS sentinel fires on the tenure
  table directly — a double floor, because a county can clear the tenure
  table's own sample threshold on a handful of Black households and still
  report a rate with an enormous margin of error. Noted in
  meta.lineage.knownGaps.
* renter_cost_burden_pct's denominator is B25070_001E minus B25070_011E
  ("not computed"), not B25070_001E alone — a household ACS could not
  rate does not belong in a rate's denominator.
* owner_cost_burden_pct is "with a mortgage" only (B25091), summing the
  30-34.9/35-39.9/40-49.9/50+ cells (008E-011E) over the mortgaged-units
  total (002E). Free-and-clear owners carry no cost-burden table in ACS
  and are out of scope for this column by construction, not by omission.

Nothing is pushed here. CENSUS_API_KEY is read from server/.env at
runtime and is never printed or written to any staged file.
"""
import csv
import json
import os
import re
import time
import urllib.error
import urllib.parse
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
CACHE_DIR = os.path.join(HERE, "acs")
ENV_PATH = f"{REPO_ROOT}/server/.env"
DEST = f"{STAGING_ROOT}/wave4/library/datasets/acs-housing-tenure-county"
BASE = "https://api.census.gov/data/2024/acs/acs5"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest; contact nick@claimant.us)"}
YEAR = 2024

# One group per source table, each far under the 50-variable cap.
GROUPS = {
    "tenure": ["B25003_001E", "B25003_002E", "B25003_003E",
               "B25003B_001E", "B25003B_002E", "B25003B_003E"],
    "occupancy": ["B25002_001E", "B25002_002E", "B25002_003E"],
    "rent-value": ["B25064_001E", "B25077_001E"],
    "renter-burden": ["B25070_001E", "B25070_007E", "B25070_008E", "B25070_009E", "B25070_010E", "B25070_011E"],
    "owner-burden": ["B25091_002E", "B25091_008E", "B25091_009E", "B25091_010E", "B25091_011E"],
    "income": ["B19013_001E", "B19013B_001E"],
    "households-by-race": ["B19001_001E", "B19001B_001E"],
}


def read_api_key() -> str:
    with open(ENV_PATH, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, _, v = line.partition("=")
            if k.strip() == "CENSUS_API_KEY":
                return v.strip().strip('"').strip("'")
    raise RuntimeError("CENSUS_API_KEY not found in server/.env")


def fetch_group(name: str, variables: list[str], key: str) -> list[list[str]]:
    cache_path = os.path.join(CACHE_DIR, f"group-{name}.json")
    if os.path.exists(cache_path) and os.path.getsize(cache_path) > 0:
        return json.load(open(cache_path))
    get = "NAME," + ",".join(variables)
    q = urllib.parse.urlencode({"get": get, "for": "county:*", "key": key})
    url = f"{BASE}?{q}"
    tries = 4
    last_err = None
    for n in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=120) as r:
                data = json.loads(r.read().decode())
            break
        except Exception as e:  # noqa: BLE001
            last_err = e
            if n == tries - 1:
                raise RuntimeError(f"group {name} failed: {e}") from last_err
            time.sleep(2 ** n)
    os.makedirs(CACHE_DIR, exist_ok=True)
    json.dump(data, open(cache_path, "w"))
    time.sleep(0.5)  # one group at a time, be polite
    return data


def num(v):
    """ACS sentinel-aware numeric parse. None for null/blank/non-numeric/sentinel."""
    if v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if f <= -222222222:
        return None
    return f


def fmt_num(v):
    """Render a clean cell: '' for missing, integer-looking for whole numbers."""
    if v is None:
        return ""
    if float(v).is_integer():
        return str(int(round(v)))
    return f"{v:.1f}"


def pct(numer, denom):
    if numer is None or denom is None or denom <= 0:
        return None
    return round(numer / denom * 100, 1)


def main():
    key = read_api_key()
    print("API key loaded from server/.env (not shown).")

    tables = {}
    for name, variables in GROUPS.items():
        rows = fetch_group(name, variables, key)
        header, *body = rows
        idx = {col: i for i, col in enumerate(header)}
        for row in body:
            geoid = row[idx["state"]].zfill(2) + row[idx["county"]].zfill(3)
            rec = tables.setdefault(geoid, {"NAME": row[idx["NAME"]]})
            for v in variables:
                rec[v] = row[idx[v]]
        print(f"group {name}: {len(variables)} vars, {len(body):,} rows")

    print(f"counties merged: {len(tables):,}")

    out_rows = []
    blanks = {
        "households": 0, "black_households": 0, "black_household_share_pct": 0,
        "homeownership_rate_pct": 0, "black_homeownership_rate_pct": 0,
        "renter_cost_burden_pct": 0, "owner_cost_burden_pct": 0, "vacancy_rate_pct": 0,
        "median_gross_rent": 0, "median_home_value": 0, "median_household_income": 0,
        "black_median_household_income": 0,
    }
    small_black_suppressed = 0
    ct_planning_region_rows = 0

    for geoid in sorted(tables):
        rec = tables[geoid]
        name = rec["NAME"]
        if ", " in name:
            county_name, state = name.rsplit(", ", 1)
        else:
            county_name, state = name, ""
        if geoid.startswith("09") and int(geoid[2:]) >= 110:
            ct_planning_region_rows += 1

        g = lambda v: num(rec.get(v))  # noqa: E731

        households = g("B19001_001E")
        black_households = g("B19001B_001E")
        black_household_share_pct = pct(black_households, households)

        tenure_total = g("B25003_001E")
        tenure_owner = g("B25003_002E")
        homeownership_rate_pct = pct(tenure_owner, tenure_total)

        black_tenure_total = g("B25003B_001E")
        black_tenure_owner = g("B25003B_002E")
        black_homeownership_rate_pct = pct(black_tenure_owner, black_tenure_total)
        if black_homeownership_rate_pct is not None and (black_households is None or black_households < 50):
            black_homeownership_rate_pct = None
            small_black_suppressed += 1

        rent_total = g("B25070_001E")
        rent_not_computed = g("B25070_011E")
        rent_burdened = None
        if all(x is not None for x in (g("B25070_007E"), g("B25070_008E"), g("B25070_009E"), g("B25070_010E"))):
            rent_burdened = g("B25070_007E") + g("B25070_008E") + g("B25070_009E") + g("B25070_010E")
        rent_denom = None
        if rent_total is not None and rent_not_computed is not None:
            rent_denom = rent_total - rent_not_computed
        renter_cost_burden_pct = pct(rent_burdened, rent_denom)

        mortgage_total = g("B25091_002E")
        owner_burdened = None
        if all(x is not None for x in (g("B25091_008E"), g("B25091_009E"), g("B25091_010E"), g("B25091_011E"))):
            owner_burdened = g("B25091_008E") + g("B25091_009E") + g("B25091_010E") + g("B25091_011E")
        owner_cost_burden_pct = pct(owner_burdened, mortgage_total)

        units_total = g("B25002_001E")
        units_vacant = g("B25002_003E")
        vacancy_rate_pct = pct(units_vacant, units_total)

        median_gross_rent = g("B25064_001E")
        median_home_value = g("B25077_001E")
        median_household_income = g("B19013_001E")
        black_median_household_income = g("B19013B_001E")

        row = {
            "GEOID": geoid,
            "state": state,
            "county_name": county_name,
            "households": fmt_num(households),
            "black_households": fmt_num(black_households),
            "black_household_share_pct": fmt_num(black_household_share_pct),
            "homeownership_rate_pct": fmt_num(homeownership_rate_pct),
            "black_homeownership_rate_pct": fmt_num(black_homeownership_rate_pct),
            "renter_cost_burden_pct": fmt_num(renter_cost_burden_pct),
            "owner_cost_burden_pct": fmt_num(owner_cost_burden_pct),
            "vacancy_rate_pct": fmt_num(vacancy_rate_pct),
            "median_gross_rent": fmt_num(median_gross_rent),
            "median_home_value": fmt_num(median_home_value),
            "median_household_income": fmt_num(median_household_income),
            "black_median_household_income": fmt_num(black_median_household_income),
            "year": str(YEAR),
        }
        out_rows.append(row)

        for col, val in (
            ("households", households), ("black_households", black_households),
            ("black_household_share_pct", black_household_share_pct),
            ("homeownership_rate_pct", homeownership_rate_pct),
            ("black_homeownership_rate_pct", black_homeownership_rate_pct),
            ("renter_cost_burden_pct", renter_cost_burden_pct),
            ("owner_cost_burden_pct", owner_cost_burden_pct),
            ("vacancy_rate_pct", vacancy_rate_pct),
            ("median_gross_rent", median_gross_rent), ("median_home_value", median_home_value),
            ("median_household_income", median_household_income),
            ("black_median_household_income", black_median_household_income),
        ):
            if val is None:
                blanks[col] += 1

    print(f"rows written: {len(out_rows):,}")
    print("blanks per measure:", json.dumps(blanks, indent=2))
    print(f"black_homeownership_rate_pct additionally suppressed for black_households < 50: {small_black_suppressed:,}")
    print(f"Connecticut planning-region rows (GEOID 09110-09190): {ct_planning_region_rows}")

    os.makedirs(DEST, exist_ok=True)
    COLUMNS = ["GEOID", "state", "county_name", "households", "black_households",
               "black_household_share_pct", "homeownership_rate_pct", "black_homeownership_rate_pct",
               "renter_cost_burden_pct", "owner_cost_burden_pct", "vacancy_rate_pct",
               "median_gross_rent", "median_home_value", "median_household_income",
               "black_median_household_income", "year"]
    csv_name = "acs-housing-2020-2024.csv"
    with open(os.path.join(DEST, csv_name), "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=COLUMNS)
        w.writeheader()
        w.writerows(out_rows)
    print("staged CSV:", os.path.join(DEST, csv_name))

    # --- top-5 reports (for the manifest report, not written into the CSV) ---
    def top5(col, *, min_black=False):
        cands = []
        for r in out_rows:
            v = r[col]
            if v == "":
                continue
            if min_black:
                bh = r["black_households"]
                if bh == "" or float(bh) < 50:
                    continue
            cands.append((float(v), r))
        cands.sort(key=lambda t: t[0], reverse=True)
        return cands[:5]

    print("\nTop 5 by black_homeownership_rate_pct (black_households >= 50):")
    for v, r in top5("black_homeownership_rate_pct", min_black=True):
        print(f"  {r['county_name']}, {r['state']} ({r['GEOID']}): {v}% (black_households={r['black_households']})")

    print("\nTop 5 by black_household_share_pct:")
    for v, r in top5("black_household_share_pct"):
        print(f"  {r['county_name']}, {r['state']} ({r['GEOID']}): {v}%")


if __name__ == "__main__":
    main()
