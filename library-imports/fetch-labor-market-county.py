#!/usr/bin/env python3
"""Stage the county labour market in 2024 (LAUS + QCEW) as one BLO library dataset.

Two BLS sources, merged on 5-digit county GEOID:

1. LAUS county annual averages, 2024 and 2023 (for a one-year change):
     https://www.bls.gov/lau/laucnty24.txt   (as briefed)
     https://www.bls.gov/lau/laucnty23.txt
   **Deviation from the brief, found while fetching:** the `.txt` fixed-width
   files no longer exist at those paths (bls.gov now 404s them from a real
   browser, not just blocks them). `https://www.bls.gov/lau/tables.htm`
   lists the same annual county tables only as `.xlsx` now:
     https://www.bls.gov/lau/laucnty24.xlsx
     https://www.bls.gov/lau/laucnty23.xlsx
   Used those instead. Columns are identical to the historic .txt layout
   (LAUS code, state FIPS, county FIPS, county name/state, year, labor force,
   employed, unemployed, unemployment rate) — openpyxl reads the numbers as
   native numbers, so there is no comma-formatted text to parse.

   bls.gov sits behind Akamai Bot Manager. A plain `urllib`/`curl` GET with a
   browser User-Agent still gets a hard 403 "Access Denied" page (the WAF
   challenge is JS-based, not header-based) — confirmed against both the old
   .txt path and the new .xlsx path. `data.bls.gov` (QCEW, below) is NOT
   behind the same gate and fetches fine with a plain UA. The two LAUS files
   were fetched with a real, JS-executing browser (Playwright) and are cached
   under download/bls/; this script reads the cache and does not re-attempt
   a bot-walled download.

   The file's own footer states "May 19, 2026" as its release/revision date
   — used as `dates.published` below, per the instruction to use a stated
   date rather than invent one. (Both the 2024 and 2023 files carry that same
   stamp, which reads as a joint revision pass rather than two separate
   original release dates; recorded as the dataset's one `published` value.)

2. QCEW 2024 annual, industry code 10 ("Total, all industries"), county rows:
     https://data.bls.gov/cew/data/api/2024/a/industry/10.csv
   Fetches fine with a plain browser UA (not Akamai-gated).

   QCEW agglvl_code at the county level: 70 = county total, ALL ownerships
   combined (own_code 0 — one row per county, 3,275 rows including the
   territories and each state's "Unknown or Undefined" bucket); 71 = county
   total broken out BY ownership sector (own_code 1/2/3/5 = federal/state/
   local/private — up to four rows per county). The brief asks for "the
   all-ownership total", which is **agglvl_code 70, own_code 0** — the single
   row per county that already sums every ownership sector, not a component
   of it.

Merge: LAUS is the base (3,221 counties — the labor-force universe this
dataset's primary value, the unemployment rate, comes from). QCEW is left-
joined onto it by GEOID. QCEW's own county universe is 3,224 rows at
agglvl 70 (after dropping the 51 "unknown/undefined" area_fips-ending-999
rows, which have no geometry) — 3 more than LAUS, all three being the US
Virgin Islands (area_fips 78010/78020/78030), which LAUS does not cover and
which the map's county geometry does not draw either. Those three QCEW-only
rows are correctly left out rather than added as LAUS-less rows.

Connecticut: as of the 2024 vintage, BOTH sources now report Connecticut by
its nine planning regions (09110-09190) rather than the eight historical
counties (09001-09015) the map's county geometry still draws — LAUS made the
same switch QCEW made earlier. So Connecticut draws entirely blank in this
layer: the map's 8 CT polygons have no matching row, and this file's 9 CT
rows have no matching polygon. (Previously-staged QCEW-only datasets noted
this gap for QCEW alone; it is now true of LAUS too.)

Blank is not zero: QCEW suppresses some county/industry/ownership
combinations (disclosure_code 'N') and writes 0 there. At agglvl 70 own_code
0 (the all-industries, all-ownership county total) for 2024, BLS suppressed
*zero* of the 3,275 rows — summing every industry and ownership sector into
one county total leaves nothing small enough to disclose-protect. The
suppression-blanking code path is kept anyway (future vintages, or a
different industry code, may not be so lucky) and this script prints the
count it found.
"""
import csv
import datetime
import json
import os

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
BLS_DIR = os.path.join(HERE, "bls")
LAUS_24 = os.path.join(BLS_DIR, "laucnty24.xlsx")
LAUS_23 = os.path.join(BLS_DIR, "laucnty23.xlsx")
QCEW_10 = os.path.join(BLS_DIR, "qcew-10-2024-annual.csv")
DEST = f"{STAGING_ROOT}/wave4/library/datasets/labor-market-county"

STATE_FIPS_TO_ABBR = {
    "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT",
    "10": "DE", "11": "DC", "12": "FL", "13": "GA", "15": "HI", "16": "ID", "17": "IL",
    "18": "IN", "19": "IA", "20": "KS", "21": "KY", "22": "LA", "23": "ME", "24": "MD",
    "25": "MA", "26": "MI", "27": "MN", "28": "MS", "29": "MO", "30": "MT", "31": "NE",
    "32": "NV", "33": "NH", "34": "NJ", "35": "NM", "36": "NY", "37": "NC", "38": "ND",
    "39": "OH", "40": "OK", "41": "OR", "42": "PA", "44": "RI", "45": "SC", "46": "SD",
    "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA", "54": "WV",
    "55": "WI", "56": "WY", "72": "PR",
}


def load_laus(path, sheet):
    for p in (path,):
        if not (os.path.exists(p) and os.path.getsize(p) > 0):
            raise SystemExit(
                f"missing cached file {p} — bls.gov/lau is Akamai-gated (plain urllib/curl gets a "
                "403 even with a browser User-Agent); fetch laucnty24.xlsx / laucnty23.xlsx with a "
                "real JS-executing browser and cache them under download/bls/ first."
            )
    wb = openpyxl.load_workbook(path, data_only=True)
    ws = wb[sheet]
    rows = [r for r in ws.iter_rows(min_row=3, values_only=True) if r[0] and str(r[0]).startswith("CN")]
    # The last non-empty row's first cell is the file's own release/revision
    # stamp (e.g. "May 19, 2026"), right under a "SOURCE:  BLS, LAUS" row.
    all_first_cells = [r[0] for r in ws.iter_rows(min_row=1, values_only=True) if r[0] not in (None, "")]
    footer_date = str(all_first_cells[-1]).strip() if all_first_cells else None
    return rows, footer_date


def split_name(raw, state_fips):
    raw = raw.strip()
    if "," in raw:
        county_name, state_alpha = raw.rsplit(",", 1)
        return county_name.strip(), state_alpha.strip()
    # e.g. "District of Columbia" — no state suffix in the source text
    return raw, STATE_FIPS_TO_ABBR.get(state_fips, "")


laus24_rows, published_24 = load_laus(LAUS_24, "laucnty24")
laus23_rows, published_23 = load_laus(LAUS_23, "laucnty23")
print(f"LAUS 2024: {len(laus24_rows):,} county rows | file-stated date: {published_24}")
print(f"LAUS 2023: {len(laus23_rows):,} county rows | file-stated date: {published_23}")

# Both files carry the same stamp — one joint revision pass, not two distinct
# original release dates. Use whichever the 2024 file states (the dataset's
# primary vintage); fall back to leaving `published` unset if it ever can't
# be parsed, rather than guessing.
published_iso = None
if published_24:
    try:
        published_iso = datetime.datetime.strptime(published_24, "%B %d, %Y").date().isoformat()
    except ValueError:
        pass
print(f"dates.published resolved to: {published_iso!r} (from the LAUS file's own footer stamp)")

rate23_by_geoid = {}
for r in laus23_rows:
    state_fips, county_fips, _name, _year, _lf, _emp, _unemp, rate = r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8]
    rate23_by_geoid[state_fips + county_fips] = float(rate)

if not os.path.exists(QCEW_10):
    raise SystemExit(f"missing {QCEW_10} — fetch https://data.bls.gov/cew/data/api/2024/a/industry/10.csv")
qrows = list(csv.DictReader(open(QCEW_10, newline="")))
qcounty = [
    r for r in qrows
    if r["agglvl_code"] == "70" and r["own_code"] == "0" and not r["area_fips"].endswith("999")
]
print(f"QCEW industry 10, agglvl 70 (county, all ownerships): {len(qcounty):,} rows")
qcew_by_geoid = {}
suppressed = 0
for r in qcounty:
    sup = r["disclosure_code"].strip().upper() == "N"
    suppressed += sup
    blank = lambda v: "" if sup else v
    qcew_by_geoid[r["area_fips"]] = {
        "qcew_establishments": r["annual_avg_estabs"],
        "qcew_employment": blank(r["annual_avg_emplvl"]),
        "qcew_avg_weekly_wage": blank(r["annual_avg_wkly_wage"]),
        "qcew_total_wages": blank(r["total_annual_wages"]),
        "suppressed": "Y" if sup else "",
    }
print(f"QCEW suppressed at this aggregation (disclosure_code N): {suppressed}")
usvi_only = sorted(set(qcew_by_geoid) - {r[1] + r[2] for r in laus24_rows})
print(f"QCEW-only GEOIDs not in LAUS (expected: USVI, not in map geometry): {usvi_only}")

OUT_FIELDS = [
    "GEOID", "state_alpha", "county_name", "labor_force", "employed", "unemployed",
    "unemployment_rate", "unemployment_rate_change_pts", "qcew_establishments",
    "qcew_employment", "qcew_avg_weekly_wage", "qcew_total_wages", "year",
]
out_rows = []
missing_qcew = 0
missing_change = 0
for r in laus24_rows:
    _code, state_fips, county_fips, name, _year, labor_force, employed, unemployed, rate = r
    geoid = state_fips + county_fips
    county_name, state_alpha = split_name(name, state_fips)
    rate = round(float(rate), 1)
    rate23 = rate23_by_geoid.get(geoid)
    change = round(rate - rate23, 1) if rate23 is not None else None
    if change is None:
        missing_change += 1
    q = qcew_by_geoid.get(geoid)
    if q is None:
        missing_qcew += 1
        q = {"qcew_establishments": "", "qcew_employment": "", "qcew_avg_weekly_wage": "", "qcew_total_wages": ""}
    out_rows.append({
        "GEOID": geoid,
        "state_alpha": state_alpha,
        "county_name": county_name,
        "labor_force": int(labor_force),
        "employed": int(employed),
        "unemployed": int(unemployed),
        "unemployment_rate": f"{rate:.1f}",
        "unemployment_rate_change_pts": f"{change:+.1f}" if change is not None else "",
        "qcew_establishments": q["qcew_establishments"],
        "qcew_employment": q["qcew_employment"],
        "qcew_avg_weekly_wage": q["qcew_avg_weekly_wage"],
        "qcew_total_wages": q["qcew_total_wages"],
        "year": 2024,
    })
out_rows.sort(key=lambda r: r["GEOID"])
print(f"merged rows: {len(out_rows):,} | missing QCEW match: {missing_qcew} | missing 2023 for change: {missing_change}")

ct_rows = [r for r in out_rows if r["GEOID"].startswith("09")]
print(f"Connecticut rows (planning regions, draw blank — map geometry still has the 8 old counties): {len(ct_rows)}")

os.makedirs(DEST, exist_ok=True)
csv_path = os.path.join(DEST, "labor-market-2024.csv")
with open(csv_path, "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=OUT_FIELDS)
    w.writeheader()
    w.writerows(out_rows)
print("wrote:", csv_path)

meta = {
    "title": "Labour market by county (BLS, 2024)",
    "source": (
        "BLS Local Area Unemployment Statistics, county annual averages 2024; "
        "BLS QCEW 2024 annual, all industries"
    ),
    "organization": "bls",
    "category": "economic",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {
        "covers": "2024",
        **({"published": published_iso} if published_iso else {}),
        "fetched": "2026-12-08",
    },
    "tags": ["unemployment", "jobs", "wages", "labor-force", "laus", "qcew"],
    "meta": {
        "description": (
            f"Every county's 2024 labour force, employment, unemployment and unemployment rate from BLS LAUS, "
            f"joined to that county's QCEW job count, establishment count, average weekly wage and total wages "
            f"across all industries and ownerships. {len(out_rows):,} counties; the unemployment-rate change "
            "is versus the 2023 annual average. Connecticut is reported by the nine BLS planning regions in "
            "both sources and draws blank, because the map's county geometry still carries the eight historical "
            "Connecticut counties."
        ),
        "whatItAnswers": (
            "How tight or slack a county's labour market was in 2024 — its unemployment rate and whether that "
            "improved or worsened over the year — alongside how many jobs, establishments and what pay QCEW "
            "counts there across every industry."
        ),
    },
    "lineage": {
        "from": (
            "https://www.bls.gov/lau/laucnty24.xlsx (and laucnty23.xlsx for the one-year change); "
            "https://data.bls.gov/cew/data/api/2024/a/industry/10.csv"
        ),
        "script": "library-staging/download/fetch-labor-market-county.py",
        "cleaning": (
            "LAUS: the annual county average table, 3,221 county rows for 2024 and 2023 alike; GEOID is state "
            "FIPS + county FIPS. QCEW: kept agglvl_code 70 (county, ALL ownerships combined, own_code 0) rather "
            "than 71 (county by ownership sector) — 70 is the single row per county that already sums every "
            "ownership; dropped each state's 'Unknown or Undefined' bucket (area_fips ending 999). Suppressed "
            "QCEW cells (disclosure_code N) are blanked rather than written as BLS's 0 — none were suppressed "
            "at this all-industries, all-ownership aggregation for 2024. QCEW's 3 Virgin Islands rows "
            "(area_fips 78010/78020/78030) have no LAUS counterpart and are excluded; LAUS is the base."
        ),
        "licence": "public domain",
        "knownGaps": (
            "Connecticut: both LAUS and QCEW report 2024 by the nine BLS planning regions (09110-09190), not "
            "the eight historical counties (09001-09015) the map's county geometry still draws, so Connecticut "
            "is blank in this layer. LAUS's unemployment rate is model-based for small counties, so very small "
            "counties can carry more sampling noise than their displayed precision suggests. QCEW's county "
            "total still excludes self-employment, most agricultural workers, and jobs not covered by state "
            "unemployment insurance."
        ),
        "source": "ac2ab072-5af0-4b81-b609-82636915020d",
    },
    "layer": {
        "geometry": "county",
        "file": "labor-market-2024.csv",
        "geoKey": "GEOID",
        "valueKey": "unemployment_rate",
        "dataType": "percentage",
        "unit": "%",
        "direction": "lower_better",
        "range": {"min": 0, "max": 15},
        "name": "Unemployment rate (2024)",
        "description": (
            "County annual average unemployment rate for 2024 (BLS LAUS). A fixed 0-15% ramp keeps counties "
            "comparable across vintages of this layer rather than rescaling to whatever year's extremes; rates "
            "above 15% (rare — a handful of counties in most years) saturate at the top of the ramp instead of "
            "stretching it for everyone else."
        ),
        "source": "BLS Local Area Unemployment Statistics, county annual averages 2024",
        "year": 2024,
    },
    # Each measure sets its own `range: null` explicitly (not just omits it):
    # `parseMeasures` inherits the PRIMARY layer's range whenever a measure's
    # own `range` key is absent (`item.range === undefined`), and the primary
    # here is pinned to a fixed 0-15 percentage ramp. A `null` is a real value
    # (not "unset"), so it stops that inheritance and leaves each measure to
    # auto-range off its own data — appropriate since wages, job counts and
    # establishment counts have nothing to do with a 0-15% scale.
    "measures": [
        {
            "valueKey": "labor_force",
            "name": "Labor force",
            "unit": "people",
            "direction": "higher_better",
            "dataType": "count",
            "range": None,
        },
        {
            "valueKey": "qcew_employment",
            "name": "Jobs (QCEW, all industries)",
            "unit": "jobs",
            "direction": "higher_better",
            "dataType": "count",
            "range": None,
        },
        {
            "valueKey": "qcew_avg_weekly_wage",
            "name": "Average weekly wage",
            "unit": "$",
            "direction": "higher_better",
            "dataType": "currency",
            "range": None,
        },
        {
            "valueKey": "qcew_establishments",
            "name": "Establishments",
            "unit": "establishments",
            "direction": "higher_better",
            "dataType": "count",
            "range": None,
        },
        {
            "valueKey": "unemployment_rate_change_pts",
            "name": "Change in unemployment rate since 2023",
            "unit": "pts",
            "direction": "lower_better",
            "dataType": "index",
            "range": None,
        },
    ],
    "rows": {
        "titleColumn": "county_name",
        "searchColumns": ["county_name", "state_alpha"],
        "keyColumn": "GEOID",
    },
}
with open(os.path.join(DEST, "meta.json"), "w") as fh:
    json.dump(meta, fh, indent=2, ensure_ascii=False)
print("staged:", DEST)
