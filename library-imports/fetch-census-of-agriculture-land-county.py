#!/usr/bin/env python3
"""Stage the 2022 Census of Agriculture's farmland value, land in farms,
tenure of land and farm-structure measures by county, from USDA NASS Quick Stats.

Sibling: fetch-census-of-agriculture-black-producers.py — same bulk-file
mechanics and the same suppression rules; read its docstring first.

Source: the no-key Quick Stats bulk files on https://www.nass.usda.gov/datasets.
As of 2026-12-08 NASS serves five PER-SECTOR files, each dated with the day's
date and refreshed daily: qs.crops_<date>.txt.gz, qs.animals_products_<date>,
qs.economics_<date>, qs.environmental_<date>, qs.demographics_<date>. Each is a
full extract across every program and year (12.5 million rows in economics),
filtered here to source_desc=CENSUS, agg_level_desc=COUNTY, year=2022.

Farmland value, land in farms, tenure of land and the area-operated size
classes live in the ECONOMICS sector (commodities AG LAND and FARM OPERATIONS,
group FARMS & LAND & ASSETS) — not demographics. The 585 MB file is streamed
through gzip one line at a time and never unzipped to disk; the ~476k rows
that survive the filter are cached beside it (econ_county_2022_land.tsv) so a
re-run takes seconds.

Vocabulary was read off the file itself (176 distinct short_desc / domain /
domaincat combinations for these two commodities at county level — see
econ_combos.tsv), not assumed. Three traps found there:
  * "AG LAND - ACRES" has NO TOTAL-domain county row for 2022, only an
    IRRIGATION STATUS breakdown, so land in farms comes from
    "FARM OPERATIONS - ACRES OPERATED" (TOTAL) — the same quantity.
  * The AREA OPERATED domain mixes a fine 12-class scheme with coarser
    roll-ups ((50 TO 179), (180 TO 499), (1,000 OR MORE)) that overlap it;
    the 500-acre-plus share sums only (500 TO 999), (1,000 TO 1,999) and
    (2,000 OR MORE).
  * Mean and median farm size are two short_descs that differ only by a
    trailing ", MEDIAN".

Suppression (DATA-AND-DEPLOY.md §5, "blank is not zero"): "(D)" (withheld for
disclosure) is written BLANK with `suppressed`=Y; "(Z)" (less than half the
unit) is written 0. The county universe is every county with a
"FARM OPERATIONS - NUMBER OF OPERATIONS" TOTAL row (3,078 for 2022). Inside
that universe a county with no row at all for an ADDITIVE acreage or
operations count is a true 0 (NASS omits zero cells from a complete
enumeration rather than suppressing them — the sibling script's argument),
while a missing per-acre value, share or average is left BLANK, because those
are not additive. NASS's "combined counties" disclosure buckets (county_code
998/999) are dropped: no single-county GEOID. Derived shares are blank whenever
a component is blank.
"""
import csv
import gzip
import json
import os
import re
import statistics
import time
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
DL_DIR = os.path.join(HERE, "quickstats")
LOCAL_GZ = os.path.join(DL_DIR, "qs.economics_2022.txt.gz")
CACHE_TSV = os.path.join(DL_DIR, "econ_county_2022_land.tsv")
COMBOS_TSV = os.path.join(DL_DIR, "econ_combos.tsv")
URLS_JSON = os.path.join(DL_DIR, "land-county-urls.json")
DATASETS_PAGE = "https://www.nass.usda.gov/datasets"
DEST = f"{STAGING_ROOT}/wave4/library/datasets/ag-census-land-county"
CSV_NAME = "ag-census-2022-land-county.csv"
UA = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/120.0 Safari/537.36 BLO-National-Map/1.0 "
        "(library ingest; contact nick@claimant.us)"
    )
}

# --- 1. the bulk file: find, download with resume, cache the county rows ----


def find_download_url() -> str:
    req = urllib.request.Request(DATASETS_PAGE, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        html = r.read().decode("utf-8", errors="replace")
    m = re.search(r'href="(/sites/default/files/datasets/qs\.economics_\d{8}\.txt\.gz)"', html)
    if not m:
        raise RuntimeError(
            f"could not find a qs.economics_<date>.txt.gz link on {DATASETS_PAGE} — "
            "NASS may have reshuffled the datasets page again; inspect it by hand."
        )
    return "https://www.nass.usda.gov" + m.group(1)


def download_with_resume(url: str, dest: str) -> None:
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    have = os.path.getsize(dest) if os.path.exists(dest) else 0
    head = urllib.request.Request(url, headers=UA, method="HEAD")
    with urllib.request.urlopen(head, timeout=60) as r:
        total = int(r.headers.get("Content-Length") or 0)
    if total and have == total:
        print(f"found existing download: {dest} ({have:,} bytes) — reusing")
        return
    headers = dict(UA)
    if have and total and have < total:
        headers["Range"] = f"bytes={have}-"
        print(f"resuming at {have:,}/{total:,} bytes")
    else:
        have = 0
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=120) as r, open(dest, "ab" if have else "wb") as fh:
        done = have
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            fh.write(chunk)
            done += len(chunk)
            if done % (50 << 20) < (1 << 20):
                print(f"  {done:,}/{total:,} bytes")
    print(f"downloaded {dest} ({os.path.getsize(dest):,} bytes)")


def ensure_cache() -> str:
    """Return the URL the cached rows came from, fetching and filtering if needed."""
    urls = json.load(open(URLS_JSON)) if os.path.exists(URLS_JSON) else {}
    if os.path.exists(CACHE_TSV) and os.path.getsize(CACHE_TSV) > 0 and urls.get("economics_url"):
        print(f"using cached county rows: {CACHE_TSV}")
        return urls["economics_url"]
    url = urls.get("economics_url") or find_download_url()
    download_with_resume(url, LOCAL_GZ)
    urls["economics_url"] = url
    json.dump(urls, open(URLS_JSON, "w"), indent=2)
    print("filtering the bulk file to 2022 census county rows for AG LAND / FARM OPERATIONS …")
    t0 = time.time()
    n = kept = 0
    combos: dict = {}
    with gzip.open(LOCAL_GZ, "rt", encoding="utf-8", errors="replace") as f, open(CACHE_TSV, "w", encoding="utf-8") as o:
        o.write(next(f))
        for line in f:
            n += 1
            if not line.startswith("CENSUS\t"):
                continue
            if "\tCOUNTY\t" not in line or "\t2022\t" not in line:
                continue
            r = line.rstrip("\n").split("\t")
            if len(r) < 38 or r[12] != "COUNTY" or r[30] != "2022" or r[3] not in ("AG LAND", "FARM OPERATIONS"):
                continue
            o.write(line)
            kept += 1
            key = (r[9], r[10], r[11])
            combos[key] = combos.get(key, 0) + 1
    with open(COMBOS_TSV, "w", encoding="utf-8") as o:
        for key, count in sorted(combos.items(), key=lambda kv: -kv[1]):
            o.write(f"{count}\t{key[0]}\t{key[1]}\t{key[2]}\n")
    print(f"  scanned {n:,} rows, kept {kept:,} ({len(combos)} vocabulary combinations) in {time.time() - t0:,.0f}s")
    return url


# --- 2. vocabulary -----------------------------------------------------------

TOTAL = ("TOTAL", "NOT SPECIFIED")
WANTED = {
    ("AG LAND, INCL BUILDINGS - ASSET VALUE, MEASURED IN $ / ACRE",) + TOTAL: "farmland_value_per_acre",
    ("AG LAND, INCL BUILDINGS - ASSET VALUE, MEASURED IN $",) + TOTAL: "farmland_value_total",
    ("FARM OPERATIONS - AREA OPERATED, MEASURED IN PCT OF TOTAL LAND",) + TOTAL: "land_in_farms_pct",
    ("FARM OPERATIONS - ACRES OPERATED",) + TOTAL: "land_in_farms_acres",
    ("FARM OPERATIONS - NUMBER OF OPERATIONS",) + TOTAL: "farms",
    ("FARM OPERATIONS - AREA OPERATED, MEASURED IN ACRES / OPERATION",) + TOTAL: "avg_farm_size_acres",
    ("FARM OPERATIONS - AREA OPERATED, MEASURED IN ACRES / OPERATION, MEDIAN",) + TOTAL: "median_farm_size_acres",
    ("AG LAND, OWNED, IN FARMS - ACRES",) + TOTAL: "owned_acres",
    ("AG LAND, RENTED FROM OTHERS, IN FARMS - ACRES",) + TOTAL: "rented_acres",
    ("AG LAND, CROPLAND - ACRES",) + TOTAL: "cropland_acres",
    ("AG LAND, PASTURELAND - ACRES",) + TOTAL: "pastureland_acres",
    ("AG LAND, WOODLAND - ACRES",) + TOTAL: "woodland_acres",
    ("FARM OPERATIONS - NUMBER OF OPERATIONS", "AREA OPERATED", "AREA OPERATED: (500 TO 999 ACRES)"): "farms_500_999",
    ("FARM OPERATIONS - NUMBER OF OPERATIONS", "AREA OPERATED", "AREA OPERATED: (1,000 TO 1,999 ACRES)"): "farms_1000_1999",
    ("FARM OPERATIONS - NUMBER OF OPERATIONS", "AREA OPERATED", "AREA OPERATED: (2,000 OR MORE ACRES)"): "farms_2000_plus",
}
# Absent inside the county universe → 0 (additive counts NASS omits when zero).
ADDITIVE = {
    "land_in_farms_acres", "farms", "owned_acres", "rented_acres", "cropland_acres",
    "pastureland_acres", "woodland_acres", "farms_500_999", "farms_1000_1999", "farms_2000_plus",
}
# Absent → blank (not additive; NASS publishes these for every reporting county).
NON_ADDITIVE = set(WANTED.values()) - ADDITIVE


def parse_value(raw: str):
    """(value, suppressed). (D) → (None, True); (Z) → (0, False); other tokens → (None, False)."""
    s = raw.strip()
    if s == "(D)":
        return None, True
    if s == "(Z)":
        return 0, False
    s = s.replace(",", "")
    try:
        v = float(s)
    except ValueError:
        return None, False
    return int(v) if v.is_integer() else v, False


# --- 3. read the county rows -------------------------------------------------

economics_url = ensure_cache()

counties: dict = {}
other_tokens: dict = {}
dropped_combined = 0
with open(CACHE_TSV, encoding="utf-8") as fh:
    header = next(fh).rstrip("\n").split("\t")
    idx = {name: i for i, name in enumerate(header)}

    def col(row, name):
        return row[idx[name]]

    for line in fh:
        row = line.rstrip("\n").split("\t")
        if len(row) < len(header):
            continue
        key = (col(row, "SHORT_DESC"), col(row, "DOMAIN_DESC"), col(row, "DOMAINCAT_DESC"))
        field = WANTED.get(key)
        if not field:
            continue
        county_code = col(row, "COUNTY_CODE").strip()
        if county_code in ("998", "999") or not county_code:
            dropped_combined += 1
            continue
        geoid = col(row, "STATE_FIPS_CODE").strip().zfill(2) + county_code.zfill(3)
        rec = counties.setdefault(geoid, {
            "state_alpha": col(row, "STATE_ALPHA"),
            "county_name": col(row, "COUNTY_NAME"),
            "values": {},
            "suppressed": set(),
        })
        raw = col(row, "VALUE")
        value, suppressed = parse_value(raw)
        if value is None and not suppressed:
            other_tokens[raw.strip()] = other_tokens.get(raw.strip(), 0) + 1
        if field in rec["values"]:
            continue  # first row wins; NASS publishes one TOTAL row per county
        rec["values"][field] = value
        if suppressed:
            rec["suppressed"].add(field)

universe = {g: r for g, r in counties.items() if "farms" in r["values"]}
print(f"counties with any wanted row: {len(counties):,}; universe (has a farms TOTAL row): {len(universe):,}")
print(f"dropped {dropped_combined} 'combined counties' rows (county_code 998/999)")
if other_tokens:
    print(f"non-numeric tokens other than (D)/(Z), written blank: {other_tokens}")

# --- 4. assemble ------------------------------------------------------------

OUT_FIELDS = [
    "GEOID", "state_alpha", "county_name",
    "farmland_value_per_acre", "farmland_value_total",
    "land_in_farms_pct", "land_in_farms_acres", "farms",
    "avg_farm_size_acres", "median_farm_size_acres",
    "farmland_owned_pct", "owned_acres", "rented_acres",
    "farms_500_acres_plus_pct", "cropland_acres", "pastureland_acres", "woodland_acres",
    "suppressed", "year",
]


def fmt(v):
    if v is None:
        return ""
    return int(v) if float(v).is_integer() else round(v, 2)


out_rows = []
suppressed_counts = {f: 0 for f in WANTED.values()}
absent_filled = {f: 0 for f in ADDITIVE}
tenure_ratio = []
for geoid, rec in sorted(universe.items()):
    v = dict(rec["values"])
    for field in ADDITIVE:
        if field not in v:
            v[field] = 0
            absent_filled[field] += 1
    for field in NON_ADDITIVE:
        v.setdefault(field, None)
    for field in rec["suppressed"]:
        suppressed_counts[field] += 1

    owned, rented, land = v["owned_acres"], v["rented_acres"], v["land_in_farms_acres"]
    owned_pct = round(owned / (owned + rented) * 100, 2) if owned is not None and rented is not None and (owned + rented) > 0 else None
    if owned is not None and rented is not None and land:
        tenure_ratio.append((owned + rented) / land)

    classes = [v["farms_500_999"], v["farms_1000_1999"], v["farms_2000_plus"]]
    farms = v["farms"]
    big_pct = round(sum(classes) / farms * 100, 2) if all(c is not None for c in classes) and farms else None

    out_rows.append({
        "GEOID": geoid,
        "state_alpha": rec["state_alpha"],
        "county_name": rec["county_name"],
        "farmland_value_per_acre": fmt(v["farmland_value_per_acre"]),
        "farmland_value_total": fmt(v["farmland_value_total"]),
        "land_in_farms_pct": fmt(v["land_in_farms_pct"]),
        "land_in_farms_acres": fmt(land),
        "farms": fmt(farms),
        "avg_farm_size_acres": fmt(v["avg_farm_size_acres"]),
        "median_farm_size_acres": fmt(v["median_farm_size_acres"]),
        "farmland_owned_pct": fmt(owned_pct),
        "owned_acres": fmt(owned),
        "rented_acres": fmt(rented),
        "farms_500_acres_plus_pct": fmt(big_pct),
        "cropland_acres": fmt(v["cropland_acres"]),
        "pastureland_acres": fmt(v["pastureland_acres"]),
        "woodland_acres": fmt(v["woodland_acres"]),
        "suppressed": "Y" if rec["suppressed"] else "",
        "year": 2022,
    })

# --- 5. write the CSV --------------------------------------------------------

os.makedirs(DEST, exist_ok=True)
csv_path = os.path.join(DEST, CSV_NAME)
with open(csv_path, "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=OUT_FIELDS)
    w.writeheader()
    w.writerows(out_rows)
written_header = open(csv_path).readline().strip().split(",")
for required in OUT_FIELDS:
    assert required in written_header, f"CSV header is missing {required!r}"

# --- 6. diagnostics ----------------------------------------------------------

print(f"\nrows written: {len(out_rows):,}")
print("suppressed (D) per field:", {k: n for k, n in suppressed_counts.items() if n})
print("absent-as-zero fills per additive field:", {k: n for k, n in absent_filled.items() if n})
for field in ("farmland_value_per_acre", "land_in_farms_pct", "farmland_owned_pct", "farms_500_acres_plus_pct", "median_farm_size_acres"):
    vals = [r[field] for r in out_rows if r[field] != ""]
    print(f"  {field}: {len(vals):,} values, min {min(vals):,} max {max(vals):,} median {statistics.median(vals):,}")
if tenure_ratio:
    print(f"  (owned + rented) / land in farms: median {statistics.median(tenure_ratio):.3f}, "
          f"p10 {sorted(tenure_ratio)[len(tenure_ratio)//10]:.3f}, p90 {sorted(tenure_ratio)[len(tenure_ratio)*9//10]:.3f}")
top = sorted((r for r in out_rows if r["farmland_value_per_acre"] != ""), key=lambda r: -r["farmland_value_per_acre"])[:5]
print("  top $/acre:", [(r["county_name"], r["state_alpha"], r["farmland_value_per_acre"]) for r in top])
suppressed_any = sum(1 for r in out_rows if r["suppressed"])
print(f"  counties with any suppressed measure: {suppressed_any:,}")

# --- 7. manifest -------------------------------------------------------------

meta = {
    "title": "Farmland value, land in farms and farm structure by county (Census of Agriculture 2022)",
    "source": f"USDA NASS Census of Agriculture 2022, Quick Stats economics bulk file ({economics_url}); downloaded 2026-12-08",
    "organization": "usda-nass",
    "category": "agriculture",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2022", "published": "2024-02-13", "fetched": "2026-12-08"},
    "tags": ["agriculture", "farms", "farmland", "land-value", "land-tenure", "land", "rural"],
    "meta": {
        "description": (
            "The 2022 Census of Agriculture's county picture of farmland as an asset: the average value of farmland and "
            "buildings per acre and in total, the share of the county's land that is in farms, land in farms and the "
            "number of farms, mean and median farm size, the share of farmland owned by the people who farm it (versus "
            "rented from others), the share of farms operating 500 acres or more, and cropland, pastureland and woodland "
            f"acres. {len(out_rows):,} counties report; counties NASS withheld for disclosure are BLANK on that measure, not "
            f"zero — {suppressed_any:,} counties have at least one suppressed measure. A county with no row at all for an "
            "additive count inside the reporting universe is a true 0 (NASS omits zero cells from a complete enumeration); "
            "a missing per-acre value, share or average stays blank. See lineage.cleaning."
        ),
        "whatItAnswers": (
            "What farmland costs and is worth county by county, how much of a county is farmed, how big farms are, "
            "and how much of the farmland is owned by its operators rather than rented in."
        ),
    },
    "lineage": {
        "from": economics_url,
        "source": "usda-census-of-agriculture",
        "script": "library-staging/download/fetch-census-of-agriculture-land-county.py",
        "cleaning": (
            "Filtered to source_desc=CENSUS, agg_level_desc=COUNTY, year=2022, commodity_desc in {AG LAND, FARM OPERATIONS}; "
            "the 15 short_desc / domain_desc / domaincat_desc combinations used are listed in the script's WANTED table, taken "
            "from the file's own vocabulary (econ_combos.tsv). Land in farms is 'FARM OPERATIONS - ACRES OPERATED' (TOTAL) "
            "because 'AG LAND - ACRES' has no TOTAL-domain county row for 2022. GEOID = state_fips_code + county_code, zero-"
            "padded to 5; NASS's 'combined counties' buckets (county_code 998/999) dropped. Suppression: '(D)' is written BLANK "
            "with suppressed=Y; '(Z)' is 0; inside the universe of counties with a farms TOTAL row, an absent additive count "
            "(acres, operations, size classes) is 0 and an absent per-acre value, share or average is blank. "
            "farmland_owned_pct = owned_acres / (owned_acres + rented_acres) × 100 — the share of land in farms that its "
            "operators own rather than rent from others; land rented to others is outside both terms. "
            "farms_500_acres_plus_pct = (farms in the 500–999, 1,000–1,999 and 2,000-or-more acre classes) / farms × 100, "
            "using only the fine size classes — the overlapping roll-ups NASS also publishes ((50 TO 179), (180 TO 499), "
            "(1,000 OR MORE)) are not summed. Both shares are blank when any component is suppressed. Values are as "
            "published (dollars, acres, operations, percent); no deflation or smoothing."
        ),
        "licence": "public domain",
        "knownGaps": (
            "Farmland value per acre is NASS's estimate of the market value of land and buildings, averaged over all land in "
            "farms — it is not a transaction price and it blends cropland, pasture and woodland. Suppression hits the "
            "acreage of small counties. NASS's share of total land in farms can exceed 100 (a handful of counties reach 110) because "
            "its land-area base differs from the census's farm acreage; it is published as-is. Alaska boroughs and census areas "
            "and the Virginia independent cities NASS folds into neighbouring counties are absent. The census counts land "
            "operated as farms; land held by heirs or absentee owners and not farmed is not here — pair with the parcel and "
            "tenure sources for that."
        ),
    },
    "layer": {
        "geometry": "county",
        "file": CSV_NAME,
        "geoKey": "GEOID",
        "valueKey": "farmland_value_per_acre",
        "dataType": "currency",
        "unit": "$ per acre",
        "direction": "higher_better",
        "range": None,
        "name": "Farmland value per acre (Census of Agriculture 2022)",
        "description": (
            "Average estimated market value of farmland and buildings per acre of land in farms, by county, 2022 Census of "
            "Agriculture. Read it both ways: high values are wealth held by today's owners, low values are land that is "
            "still affordable to acquire. Suppressed counties are blank, not zero."
        ),
        "source": "USDA NASS Census of Agriculture 2022, county level",
        "year": 2022,
    },
    "measures": [
        {"valueKey": "farmland_value_total", "name": "Total value of farmland and buildings", "unit": "$", "direction": "higher_better", "dataType": "currency"},
        {"valueKey": "land_in_farms_pct", "name": "Share of county land in farms", "unit": "% of land area", "direction": "higher_better", "dataType": "percentage"},
        {"valueKey": "land_in_farms_acres", "name": "Land in farms", "unit": "acres", "direction": "higher_better", "dataType": "count"},
        {"valueKey": "farms", "name": "Farms", "unit": "farms", "direction": "higher_better", "dataType": "count"},
        {"valueKey": "avg_farm_size_acres", "name": "Average farm size", "unit": "acres per farm", "direction": "higher_better", "dataType": "count"},
        {"valueKey": "median_farm_size_acres", "name": "Median farm size", "unit": "acres per farm", "direction": "higher_better", "dataType": "count"},
        {"valueKey": "farmland_owned_pct", "name": "Farmland owned by its operators", "unit": "% of land in farms", "direction": "higher_better", "dataType": "percentage"},
        {"valueKey": "farms_500_acres_plus_pct", "name": "Farms of 500 acres or more", "unit": "% of farms", "direction": "lower_better", "dataType": "percentage"},
        {"valueKey": "cropland_acres", "name": "Cropland", "unit": "acres", "direction": "higher_better", "dataType": "count"},
        {"valueKey": "pastureland_acres", "name": "Pastureland", "unit": "acres", "direction": "higher_better", "dataType": "count"},
        {"valueKey": "woodland_acres", "name": "Woodland in farms", "unit": "acres", "direction": "higher_better", "dataType": "count"},
    ],
}
with open(os.path.join(DEST, "meta.json"), "w", encoding="utf-8") as fh:
    json.dump(meta, fh, indent=2, ensure_ascii=False)
    fh.write("\n")
print(f"\nwrote {csv_path} and meta.json")
