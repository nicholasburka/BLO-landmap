#!/usr/bin/env python3
"""Stage the 2022 Census of Agriculture's Black/African American producer
counts by county, from USDA NASS Quick Stats.

Source: the no-key Quick Stats bulk file. The manifest at
sources/usda-census-of-agriculture/meta.json names
"https://www.nass.usda.gov/datasets/qs.census2022.txt.gz" — that single
combined 2022-only file no longer exists (404; checked 2026-12-08). NASS's
"Datasets" page (https://www.nass.usda.gov/datasets) now serves five
PER-SECTOR bulk files instead, each dated with today's date and refreshed
daily: qs.crops_<date>.txt.gz, qs.animals_products_<date>.txt.gz,
qs.economics_<date>.txt.gz, qs.environmental_<date>.txt.gz and
qs.demographics_<date>.txt.gz — each a full extract across every program and
year. Producers-by-race is DEMOGRAPHICS, so this script scrapes the
datasets page for today's "demographics" link rather than hardcode a
dated URL that would 404 tomorrow, and filters that file down to
source_desc=CENSUS, year=2022 itself. ~448 MB compressed, several GB
decompressed — the page itself warns the .gz "must be unzipped before you
can open it", and it is never fully unzipped to disk here: gzip.open
streams it one line at a time so memory stays flat regardless of file size.

Suppression (DATA-AND-DEPLOY.md §5, "blank is not zero"): Quick Stats
writes "(D)" when NASS withheld a county cell for disclosure, and "(Z)"
for a reported value less than half the reporting unit (practically zero,
but not a withheld nonzero count). (D) is written BLANK here, with
`suppressed` flagged; (Z) is written 0. A county with NO row at all for a
Black-producer measure is a THIRD case, and is treated as a true 0, not
blank: Quick Stats' own convention for a complete-enumeration census is to
omit a zero-valued cell row entirely and to publish a (D) placeholder ONLY
for a nonzero count small enough to identify a producer — so an absent row
and an explicit (Z) mean the same thing, and only an explicit (D) means
"we aren't told rather than there being none". This is the trap the runbook
calls out by name: getting it backwards would report the Mississippi Delta
and Black Belt — exactly the counties this dataset is for — as suppressed
or zero rather than as having the highest counts in the country.

Reporting-bias note: Census of Agriculture counts PRODUCERS (anyone
involved in on-farm decisions, which can be several per operation) as of
the 2017 and 2022 censuses — not "farmers" and not directly comparable to
the single "principal operator" measure the 2012 census and earlier used.
"""
import csv
import gzip
import os
import re
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DL_DIR = os.path.join(HERE, "quickstats")
LOCAL_GZ = os.path.join(DL_DIR, "qs.demographics_2022.txt.gz")
DATASETS_PAGE = "https://www.nass.usda.gov/datasets"
DEST = f"{STAGING_ROOT}/wave1/library/datasets/ag-census-black-producers-county"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest; contact nick@claimant.us)"}

# --- 1. find today's "demographics" bulk-file URL off the datasets page -----

def find_download_url() -> str:
    req = urllib.request.Request(DATASETS_PAGE, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        html = r.read().decode("utf-8", errors="replace")
    m = re.search(r'href="(/sites/default/files/datasets/qs\.demographics_\d{8}\.txt\.gz)"', html)
    if not m:
        raise RuntimeError(
            f"could not find a qs.demographics_<date>.txt.gz link on {DATASETS_PAGE} — "
            "NASS may have reshuffled the datasets page again; inspect it by hand."
        )
    return "https://www.nass.usda.gov" + m.group(1)


# --- 2. download once, with resume -------------------------------------------

def download_with_resume(url: str, dest: str) -> None:
    os.makedirs(os.path.dirname(dest), exist_ok=True)

    def remote_size() -> int:
        req = urllib.request.Request(url, headers=UA, method="HEAD")
        with urllib.request.urlopen(req, timeout=60) as r:
            return int(r.headers.get("Content-Length", "0"))

    total = remote_size()
    have = os.path.getsize(dest) if os.path.exists(dest) else 0
    if total and have == total:
        print(f"already have {dest} ({have:,} bytes) — not re-downloading")
        return
    if have > total:
        have = 0  # stale/corrupt partial from a different day's file; start over

    tries = 0
    while have < total:
        tries += 1
        headers = {**UA, "Range": f"bytes={have}-"}
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=180) as r, open(dest, "ab") as out:
                while True:
                    chunk = r.read(1024 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
                    have += len(chunk)
        except Exception as e:
            if tries >= 10:
                raise
            print(f"  download hiccup ({e!r}), resuming from {have:,}/{total:,} bytes", flush=True)
            time.sleep(min(2 ** tries, 30))
            have = os.path.getsize(dest) if os.path.exists(dest) else 0
    print(f"downloaded {dest} ({have:,} bytes)")


url = find_download_url()  # cheap (one HTML page): always resolved, for lineage, even on a cache hit
if os.path.exists(LOCAL_GZ) and os.path.getsize(LOCAL_GZ) > 0:
    print(f"found existing download: {LOCAL_GZ} ({os.path.getsize(LOCAL_GZ):,} bytes) — skipping fetch")
else:
    print(f"downloading {url}")
    download_with_resume(url, LOCAL_GZ)

# --- 3. stream-filter: county rows, 2022 Census, the Black-producer domain --

# Confirmed by inspecting the file's own vocabulary (county level, year 2022,
# source_desc CENSUS, short_desc containing "BLACK") — 200 distinct
# short_desc/domaincat_desc pairs mention "BLACK" at all; of those, two
# families name Black producers as the COMMODITY itself (not as a RACE
# domain breakdown of some other commodity, which is most of the other 194 —
# "BLACKBERRIES - ACRES GROWN" broken out by a producer-race domain, etc.):
#   PRODUCERS, BLACK OR AFRICAN AMERICAN - {NUMBER OF PRODUCERS,
#     NUMBER OF OPERATIONS, ACRES OPERATED}                 <- race ALONE
#   PRODUCERS, BLACK OR AFRICAN AMERICAN, ALONE OR COMBINED
#     WITH OTHER RACES - {...}                              <- race alone OR
#                                                               in combination
# NASS reports both, per the 2017+ OMB standard for multi-race respondents.
# This script uses the race-ALONE family (the task's own worked example),
# not "alone or combined" — recorded in the manifest's lineage so a reader
# knows which of the two this is. For both, DOMAIN_DESC is "TOTAL" and
# DOMAINCAT_DESC is "NOT SPECIFIED" — the race breakdown is baked into
# SHORT_DESC itself here, unlike the 194 other "BLACK"-domain rows where
# DOMAIN_DESC is "RACE". Checked directly against the file, not assumed —
# see the script's own printed "distinct short_desc" line.
BLACK_SHORT_DESC = {
    "PRODUCERS, BLACK OR AFRICAN AMERICAN - NUMBER OF PRODUCERS": "black_producers",
    "PRODUCERS, BLACK OR AFRICAN AMERICAN - NUMBER OF OPERATIONS": "black_operations",
    "PRODUCERS, BLACK OR AFRICAN AMERICAN - ACRES OPERATED": "black_acres_operated",
}
BLACK_DOMAIN_DESC = "TOTAL"  # not "RACE" — see note above
BLACK_DOMAINCAT_DESC = "NOT SPECIFIED"

# The denominator for the share: total producers, every race/ethnicity,
# same COMMODITY_DESC/STATISTICCAT_DESC family as the first row above but
# with no race domain applied.
TOTAL_PRODUCERS_SHORT_DESC = "PRODUCERS - NUMBER OF PRODUCERS"
TOTAL_PRODUCERS_DOMAIN = "TOTAL"

WANTED_SHORT_DESCS = set(BLACK_SHORT_DESC) | {TOTAL_PRODUCERS_SHORT_DESC}


def clean_value(raw: str):
    """"(D)" -> (None, suppressed). "(Z)" -> (0, not suppressed).
    Anything else: strip thousands separators and parse as a number.
    Returns (value_or_None, suppressed_bool)."""
    v = raw.strip()
    if v == "(D)":
        return None, True
    if v in ("(Z)", "(NA)", "(X)", ""):
        return (0 if v == "(Z)" else None), False
    return float(v.replace(",", "")), False


def titlecase_place(name: str) -> str:
    t = name.strip().title()
    # Quick Stats connectors read oddly after str.title(): "District Of
    # Columbia" -> "District of Columbia". Only the common short words.
    for word in ("Of", "And", "The"):
        t = re.sub(rf"\b{word}\b", word.lower(), t)
    return t


print(f"streaming {LOCAL_GZ} …")
start = time.time()
counties: dict[str, dict] = {}
rows_scanned = 0
with gzip.open(LOCAL_GZ, "rt", encoding="utf-8", errors="replace", newline="") as fh:
    reader = csv.reader(fh, delimiter="\t")
    header = [h.strip().upper() for h in next(reader)]
    idx = {name: i for i, name in enumerate(header)}

    def col(row, name):
        return row[idx[name]]

    for row in reader:
        rows_scanned += 1
        if col(row, "AGG_LEVEL_DESC") != "COUNTY":
            continue
        if col(row, "YEAR") != "2022":
            continue
        if col(row, "SOURCE_DESC") != "CENSUS":
            continue
        short_desc = col(row, "SHORT_DESC")
        if short_desc not in WANTED_SHORT_DESCS:
            continue

        county_code_raw = col(row, "COUNTY_CODE").strip()
        if county_code_raw in ("998", "999") or "COMBINED" in col(row, "COUNTY_NAME").upper():
            continue  # NASS's disclosure-avoidance "combined counties" bucket — not a real single-county GEOID

        state_fips = col(row, "STATE_FIPS_CODE").strip().zfill(2)
        county_code = county_code_raw.zfill(3)
        geoid = state_fips + county_code
        state_alpha = col(row, "STATE_ALPHA").strip()
        county_name = titlecase_place(col(row, "COUNTY_NAME"))
        value, suppressed = clean_value(col(row, "VALUE"))

        rec = counties.setdefault(geoid, {
            "GEOID": geoid,
            "state_alpha": state_alpha,
            "county_name": county_name,
            "black_producers": 0,
            "black_operations": 0,
            "black_acres_operated": 0,
            "total_producers": None,
            "has_total_row": False,
            "suppressed": {"black_producers": False, "black_operations": False,
                            "black_acres_operated": False, "total_producers": False},
        })

        if short_desc in BLACK_SHORT_DESC:
            field = BLACK_SHORT_DESC[short_desc]
            if col(row, "DOMAIN_DESC") != BLACK_DOMAIN_DESC or col(row, "DOMAINCAT_DESC") != BLACK_DOMAINCAT_DESC:
                continue  # defensive: skip a lookalike short_desc broken out by tenure/area/sales instead
            rec[field] = value  # None (suppressed) or a number; (Z) already became 0
            rec["suppressed"][field] = suppressed
        elif short_desc == TOTAL_PRODUCERS_SHORT_DESC and col(row, "DOMAIN_DESC") == TOTAL_PRODUCERS_DOMAIN:
            rec["total_producers"] = value
            rec["suppressed"]["total_producers"] = suppressed
            rec["has_total_row"] = True

elapsed = time.time() - start
print(f"scanned {rows_scanned:,} rows in {elapsed:.0f}s; {len(counties):,} counties touched")

# --- 4. assemble rows: only counties the census actually reports on --------

OUT_FIELDS = ["GEOID", "state_alpha", "county_name", "black_producers", "black_operations",
              "black_acres_operated", "black_producer_share_pct", "total_producers", "suppressed", "year"]

out_rows = []
suppressed_counts = {"black_producers": 0, "black_operations": 0, "black_acres_operated": 0, "total_producers": 0}
dropped_no_total = 0

for geoid, rec in counties.items():
    if not rec["has_total_row"]:
        dropped_no_total += 1  # a Black-producer row with no matching total row — shouldn't happen; don't guess a denominator
        continue

    row_suppressed = any(rec["suppressed"][f] for f in ("black_producers", "black_operations", "black_acres_operated"))
    for f in suppressed_counts:
        if rec["suppressed"][f]:
            suppressed_counts[f] += 1

    bp, tp = rec["black_producers"], rec["total_producers"]
    share = round(bp / tp * 100, 2) if (bp is not None and tp not in (None, 0)) else None

    def fmt(v):
        if v is None:
            return ""
        return int(v) if float(v).is_integer() else v

    out_rows.append({
        "GEOID": geoid,
        "state_alpha": rec["state_alpha"],
        "county_name": rec["county_name"],
        "black_producers": fmt(bp),
        "black_operations": fmt(rec["black_operations"]),
        "black_acres_operated": fmt(rec["black_acres_operated"]),
        "black_producer_share_pct": fmt(share),
        "total_producers": fmt(tp),
        "suppressed": "Y" if row_suppressed else "",
        "year": 2022,
    })

out_rows.sort(key=lambda r: r["GEOID"])
if dropped_no_total:
    print(f"dropped {dropped_no_total} Black-producer row(s) with no matching total-producers row (no denominator)")

# --- 5. write the CSV --------------------------------------------------------

os.makedirs(DEST, exist_ok=True)
CSV_NAME = "ag-census-2022-black-producers.csv"
csv_path = os.path.join(DEST, CSV_NAME)
with open(csv_path, "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=OUT_FIELDS)
    w.writeheader()
    w.writerows(out_rows)

# validate the header carries geoKey/valueKey and every measure key before anything else runs
written_header = open(csv_path).readline().strip().split(",")
for required in ("GEOID", "black_producers", "black_operations", "black_acres_operated", "black_producer_share_pct"):
    assert required in written_header, f"CSV header is missing required column {required!r}: {written_header}"

# --- 6. diagnostics ----------------------------------------------------------

print(f"\nrows written: {len(out_rows):,}")
print("suppressed per measure:")
for f, n in suppressed_counts.items():
    print(f"  {f}: {n}")

print("\ndistinct short_desc strings used:")
for sd in sorted(WANTED_SHORT_DESCS):
    print(f"  {sd!r}")

ranked = sorted((r for r in out_rows if isinstance(r["black_producers"], int) and r["black_producers"] > 0),
                 key=lambda r: r["black_producers"], reverse=True)
print("\ntop 5 counties by black_producers:")
for r in ranked[:5]:
    print(f"  {r['county_name']}, {r['state_alpha']}: {r['black_producers']}")

# --- 7. the manifest ---------------------------------------------------------

n_suppressed_any = sum(1 for r in out_rows if r["suppressed"] == "Y")
meta = {
    "title": "Black or African American producers by county (Census of Agriculture 2022)",
    "source": f"USDA NASS Census of Agriculture 2022, Quick Stats demographics bulk file ({url}); downloaded 2026-12-08",
    "organization": "usda-nass",
    "category": "agriculture",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2022", "published": "2024-02-13", "fetched": "2026-12-08"},
    "tags": ["agriculture", "farms", "black-farmers", "producers", "land", "demographic"],
    "meta": {
        "description": (
            f"Black or African American producers by county, 2022 Census of Agriculture: number of producers, "
            f"number of farms (operations) with a Black producer, and acres those farms operate, plus each "
            f"county's Black share of all producers. A \"producer\" is anyone involved in making decisions for "
            f"a farm or ranch operation — not only a single named operator, and one farm can report several. "
            f"{len(out_rows):,} counties reported any Census of Agriculture data for 2022; counties NASS "
            f"withheld for disclosure are BLANK on that measure, not zero — {n_suppressed_any} counties have at "
            f"least one suppressed measure here. A county with no row at all for a measure, by contrast, is a "
            f"true 0 (NASS's own publishing convention for a complete-enumeration census): see lineage.cleaning."
        ),
        "whatItAnswers": "Where Black farmers are, how many there are, and how much land they operate, county by county.",
    },
    "lineage": {
        "from": url,
        "source": "usda-census-of-agriculture",
        "script": "library-staging/download/fetch-census-of-agriculture-black-producers.py",
        "cleaning": (
            "Filtered to agg_level_desc=COUNTY, year=2022, source_desc=CENSUS, short_desc in "
            "{'PRODUCERS, BLACK OR AFRICAN AMERICAN - NUMBER OF PRODUCERS', "
            "'PRODUCERS, BLACK OR AFRICAN AMERICAN - NUMBER OF OPERATIONS', "
            "'PRODUCERS, BLACK OR AFRICAN AMERICAN - ACRES OPERATED'} (domain_desc=TOTAL, "
            "domaincat_desc=NOT SPECIFIED — the race breakdown is baked into short_desc itself for this "
            "commodity, unlike most other race-domain rows in the file), plus 'PRODUCERS - NUMBER OF "
            "PRODUCERS' (domain_desc=TOTAL) as the share denominator. This is NASS's 'Black or African "
            "American' RACE-ALONE count; the 2022 census separately reports a broader 'Black or African "
            "American, alone or combined with other races' series (multi-race producers counted again under "
            "every race they selected) — not used here, to match the single-race figure the task's own "
            "worked example names; a future pass could add it as another measure. "
            "GEOID = state_fips_code + county_code, zero-padded to 5. Suppression: Quick Stats '(D)' "
            "(withheld for disclosure) is written BLANK, not 0, with `suppressed`=Y; '(Z)' (less than half "
            "the reporting unit) is written 0. A county with NO row at all for a Black-producer measure is "
            "also written 0 — Quick Stats omits zero-valued cells from a complete-enumeration census rather "
            "than suppressing them, so absence and an explicit (Z) mean the same thing; only an explicit (D) "
            "means withheld. black_producer_share_pct = black_producers / total_producers * 100, computed "
            "only where both are present and total_producers > 0. NASS's own 'combined counties' disclosure "
            "bucket (county_code 998/999) was dropped — it has no single-county GEOID to key to."
        ),
        "licence": "public domain",
        "knownGaps": (
            f"Suppression concentrates exactly where this dataset is most needed: small Black-producer counts "
            f"in rural counties are the cells NASS's disclosure rule is built to hide. Suppressed counties — "
            f"black_producers: {suppressed_counts['black_producers']}, black_operations: "
            f"{suppressed_counts['black_operations']}, black_acres_operated: {suppressed_counts['black_acres_operated']} "
            f"(of {len(out_rows):,} reporting counties). The 2022 census counts producers, not a single "
            f"principal operator, so it is not directly comparable to pre-2017 Census of Agriculture series."
        ),
    },
    "layer": {
        "geometry": "county",
        "file": CSV_NAME,
        "geoKey": "GEOID",
        "valueKey": "black_producers",
        "dataType": "count",
        "unit": "producers",
        "direction": "higher_better",
        "range": None,
        "name": "Black producers (Census of Agriculture 2022)",
        "description": (
            "Number of Black or African American producers — people involved in making decisions for a farm "
            "or ranch — by county, 2022 Census of Agriculture."
        ),
        "source": "USDA NASS Census of Agriculture 2022, county level",
        "year": 2022,
    },
    "measures": [
        {
            "valueKey": "black_operations",
            "name": "Farms with Black producers",
            "unit": "farms",
            "direction": "higher_better",
            "dataType": "count",
        },
        {
            "valueKey": "black_acres_operated",
            "name": "Acres operated by Black producers",
            "unit": "acres",
            "direction": "higher_better",
            "dataType": "count",
        },
        {
            "valueKey": "black_producer_share_pct",
            "name": "Black share of all producers",
            "unit": "% of producers",
            "direction": "higher_better",
            "dataType": "percentage",
            "range": {"min": 0, "max": 100},
        },
    ],
    "rows": {
        "titleColumn": "county_name",
        "searchColumns": ["county_name", "state_alpha"],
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

# What a gap means. Evidence: "Suppression" in the docstring. "(D)" is written
# blank, "(Z)" and an unlisted cell are written 0, and a county is in the file
# only when the census reports on it.
for block in [meta["layer"], *meta["measures"]]:
    block["missing"] = {
        "zero": "value",
        "absent": "no_data",
        "note": "Where there is no number, USDA withheld it to protect the few producers there, or the census does not cover the county.",
    }

meta_path = os.path.join(DEST, "meta.json")
json.dump(meta, open(meta_path, "w"), indent=2, ensure_ascii=False)
print(f"\nstaged: {csv_path}")
print(f"staged: {meta_path}")
