#!/usr/bin/env python3
"""Stage BLS QCEW manufacturing by county (2024 annual averages) as a county layer.

Source: the QCEW open-data file for the manufacturing supersector, QCEW code
1013 (= NAICS 31-33), all areas, 2024 annual:
  https://data.bls.gov/cew/data/api/2024/a/industry/1013.csv
(QCEW's industry files take QCEW codes — 1013, or a 3-digit NAICS like 311 —
not "31-33".) The file carries every aggregation level; this keeps county rows
(agglvl_code 73) for private ownership (own_code 5).

Blank is not zero: where BLS suppressed a county (disclosure_code N) it writes
0 for employment and wages. Those cells are left EMPTY here, so a suppressed
county falls out of the choropleth instead of reading as "no manufacturing".
The establishment count is published even when the rest is suppressed, and
is kept.

The layer value is the employment LOCATION QUOTIENT (lq_annual_avg_emplvl):
the county's manufacturing share of private jobs relative to the national
share — 1.0 is the national average. A raw employment count would be a
population map (the runbook's reporting-bias trap); the LQ says how much the
county's economy leans on manufacturing.

Connecticut: BLS reports 2024 by the nine planning regions (09110-09190), not
the eight historical counties the map's geometry still uses, so Connecticut
draws blank in this layer. Noted in the manifest rather than invented.
"""
import os
import csv, os, urllib.request

URL = "https://data.bls.gov/cew/data/api/2024/a/industry/1013.csv"
HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(HERE, "qcew-1013-2024-annual.csv")
DEST = f"{STAGING_ROOT}/industrial/library/datasets/qcew-manufacturing-county"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}

if not (os.path.exists(RAW) and os.path.getsize(RAW) > 0):
    with urllib.request.urlopen(urllib.request.Request(URL, headers=UA), timeout=180) as r:
        open(RAW, "wb").write(r.read())
rows = list(csv.DictReader(open(RAW, newline="")))
# agglvl 73 also carries each state's "Unknown or Undefined" bucket (area_fips ending 999);
# those are not counties and have no geometry, so they are dropped.
county = [r for r in rows if r["agglvl_code"] == "73" and r["own_code"] == "5"
          and not r["area_fips"].endswith("999")]
print(f"file rows: {len(rows):,} | county private rows: {len(county):,}")

OUT = ["GEOID", "establishments", "employment", "avg_weekly_wage", "avg_annual_pay", "total_annual_wages",
       "employment_lq", "employment_change_pct", "suppressed", "year"]
out, suppressed = [], 0
for r in county:
    sup = r["disclosure_code"].strip().upper() == "N"
    suppressed += sup
    blank = lambda v: "" if sup else v
    out.append({
        "GEOID": r["area_fips"].zfill(5),
        "establishments": r["annual_avg_estabs"],
        "employment": blank(r["annual_avg_emplvl"]),
        "avg_weekly_wage": blank(r["annual_avg_wkly_wage"]),
        "avg_annual_pay": blank(r["avg_annual_pay"]),
        "total_annual_wages": blank(r["total_annual_wages"]),
        "employment_lq": blank(r["lq_annual_avg_emplvl"]),
        "employment_change_pct": blank(r["oty_annual_avg_emplvl_pct_chg"]),
        "suppressed": "Y" if sup else "",
        "year": r["year"],
    })
out.sort(key=lambda r: r["GEOID"])
ct_regions = sum(1 for r in out if r["GEOID"].startswith("09"))
lqs = [float(r["employment_lq"]) for r in out if r["employment_lq"]]
print(f"suppressed: {suppressed} | CT rows (planning regions): {ct_regions} | LQ range: {min(lqs):.2f}–{max(lqs):.2f}")

os.makedirs(DEST, exist_ok=True)
with open(os.path.join(DEST, "qcew-manufacturing-2024.csv"), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=OUT); w.writeheader(); w.writerows(out)

meta = {
    "title": "Manufacturing employment and wages by county (QCEW 2024)",
    "source": "US Bureau of Labor Statistics, Quarterly Census of Employment and Wages — 2024 annual averages, private ownership, supersector 1013 (NAICS 31-33); downloaded 2026-12-05",
    "organization": "bls",
    "category": "economic",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2024", "fetched": "2026-12-05"},
    "tags": ["manufacturing", "jobs", "wages", "industrial", "qcew"],
    "meta": {
        "description": (f"Manufacturing in every county for 2024: establishments, average employment, average weekly wage, "
                        f"average annual pay, total wages, the employment location quotient and the year-over-year employment "
                        f"change. {len(out):,} counties (incl. Puerto Rico and the Virgin Islands); {suppressed} are suppressed by "
                        "BLS and carry establishments only, with the rest left blank rather than zero. Connecticut is reported by "
                        "planning region, which the map's county geometry does not draw. Subsectors (NAICS 311-339) come from the "
                        "same endpoint with the 3-digit code in place of 1013."),
        "whatItAnswers": ("How much manufacturing a county has — how many plants, how many jobs, what they pay — and how much more "
                          "or less its economy leans on manufacturing than the country as a whole."),
    },
    "lineage": {
        "from": URL,
        "script": "library-staging/download/fetch-qcew-manufacturing.py",
        "cleaning": ("Kept agglvl_code 73 (county) and own_code 5 (private); dropped each state's 'Unknown or Undefined' bucket (area_fips ending 999). Suppressed counties (disclosure_code N) have "
                     "employment, wages, LQ and change blanked; BLS writes 0 there, and 0 is not what it means. "
                     "GEOID is area_fips, five digits."),
        "licence": "Public domain (US federal government work).",
        "knownGaps": "Connecticut (09110-09190 planning regions vs the map's 09001-09015 counties) draws blank.",
    },
    "layer": {
        "geometry": "county",
        "file": "qcew-manufacturing-2024.csv",
        "geoKey": "GEOID",
        "valueKey": "employment_lq",
        "dataType": "index",
        "unit": "× national share",
        "direction": "higher_better",
        "range": None,
        "name": "Manufacturing concentration (QCEW 2024)",
        "description": "How much a county's private jobs lean on manufacturing relative to the country: 1.0 is the national share, 2.0 is twice it. Suppressed counties are blank, not zero.",
        "source": "BLS QCEW, 2024 annual averages, private ownership, NAICS 31-33",
        "year": 2024,
    },
    "rows": {
        "titleColumn": "GEOID",
        "searchColumns": ["GEOID"],
        "keyColumn": "GEOID",
    },
}
import json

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

json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
print("staged:", DEST)
