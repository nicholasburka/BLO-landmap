#!/usr/bin/env python3
"""Build the ag-census-land-county dataset from the already-downloaded Quick
Stats bulk files (fetch-census-of-agriculture-land-county.py fetched them).

Pattern: fetch-census-of-agriculture-black-producers.py — same suppression
rules, same GEOID construction, same "absent row = true 0 for a
complete-enumeration census, (D) = withheld nonzero" convention. That
convention is NASS's own publishing behavior for ANY Census of Agriculture
short_desc/domain/domaincat combination, not just the demographics race
breakdown the black-producers script used it for — confirmed here by cross-
checking the ECONOMICS file's own AREA OPERATED size-class rows the same way.

Vocabulary (confirmed by streaming the ECONOMICS bulk file and listing every
distinct (short_desc, domain_desc, domaincat_desc) combination whose
short_desc contains "AG LAND" or "FARM OPERATIONS", agg_level_desc=COUNTY,
year=2022, source_desc=CENSUS — see econ_combos.tsv next to this script):

  farmland_value_per_acre  "AG LAND, INCL BUILDINGS - ASSET VALUE, MEASURED
                            IN $ / ACRE" (domain TOTAL/NOT SPECIFIED)
  land_in_farms_acres      "FARM OPERATIONS - ACRES OPERATED" (TOTAL) — NOT
                            "AG LAND - ACRES": that short_desc exists in this
                            file ONLY under an IRRIGATION STATUS domain, never
                            under TOTAL, so it cannot serve as the county's
                            all-farms total. "FARM OPERATIONS - ACRES OPERATED"
                            IS the task's land-in-farms figure (USDA's own
                            "land in farms" is operator-reported acres
                            operated) and has a TOTAL/NOT SPECIFIED row.
  farms                    "FARM OPERATIONS - NUMBER OF OPERATIONS" (TOTAL)
  cropland_acres           "AG LAND, CROPLAND - ACRES" (TOTAL)
  avg_farm_size_acres      "FARM OPERATIONS - AREA OPERATED, MEASURED IN
                            ACRES / OPERATION" (TOTAL) — the MEAN; a
                            ", MEDIAN" variant of the same short_desc also
                            exists and is NOT used here.
  farms_500_acres_plus_pct computed, see below.
  total_producers          "PRODUCERS - NUMBER OF PRODUCERS" (TOTAL) — from
                            the DEMOGRAPHICS file already on disk (same item
                            the black-producers script used as its own
                            denominator), not the economics file.

farms_500_acres_plus_pct: "FARM OPERATIONS - NUMBER OF OPERATIONS" crossed
with DOMAIN_DESC="AREA OPERATED" carries TWO overlapping classification
schemes in the same file — a standard 12-class breakdown (1.0-9.9 ACRES up
through 2,000 OR MORE ACRES) and a handful of coarser rollup bins ("50 TO 179
ACRES", "180 TO 499 ACRES", "1,000 OR MORE ACRES") that double-cover parts of
the fine scheme. Summing both would double-count. This script uses ONLY the
three fine, non-overlapping classes that are >=500 acres and sum to exactly
"500 acres or more" with no overlap:
    "AREA OPERATED: (500 TO 999 ACRES)"
    "AREA OPERATED: (1,000 TO 1,999 ACRES)"
    "AREA OPERATED: (2,000 OR MORE ACRES)"
— deliberately excluding "AREA OPERATED: (1,000 OR MORE ACRES)" (the coarse
rollup of the last two) and the sub-500 rollups ("50 TO 179", "180 TO 499"),
none of which contribute to this numerator anyway. Denominator is the same
county's "farms" value (FARM OPERATIONS - NUMBER OF OPERATIONS, TOTAL).

Suppression: "(D)" -> blank + flagged per measure in a `suppressed` column
(semicolon-joined measure names, not just Y/N — several measures can be
withheld independently). "(Z)" -> 0. An absent row -> 0 (true zero; NASS's own
convention for a complete-enumeration census — see module docstring). For
farms_500_acres_plus_pct specifically: if the farms denominator OR any of the
three >=500-acre size-class rows is (D), the percentage itself is blanked and
flagged suppressed (an undercount from treating a withheld class as 0 would
be worse than no number); an ABSENT size-class row still counts as 0 per the
general convention.
"""
import csv
import gzip
import json
import os
import time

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
ECON_GZ = os.path.join(DL_DIR, "qs.economics_2022.txt.gz")
DEMO_GZ = os.path.join(DL_DIR, "qs.demographics_2022.txt.gz")
DEST = f"{STAGING_ROOT}/wave4/library/datasets/ag-census-land-county"
with open(os.path.join(DL_DIR, "land-county-urls.json")) as fh:
    URLS = json.load(fh)
ECON_URL = URLS["economics_url"]

# --- vocabulary --------------------------------------------------------------

TOTAL = ("TOTAL", "NOT SPECIFIED")

ECON_SIMPLE = {
    # short_desc -> (field, required domain/domaincat)
    "AG LAND, INCL BUILDINGS - ASSET VALUE, MEASURED IN $ / ACRE": ("farmland_value_per_acre", TOTAL),
    "FARM OPERATIONS - ACRES OPERATED": ("land_in_farms_acres", TOTAL),
    "FARM OPERATIONS - NUMBER OF OPERATIONS": ("farms", TOTAL),
    "AG LAND, CROPLAND - ACRES": ("cropland_acres", TOTAL),
    "FARM OPERATIONS - AREA OPERATED, MEASURED IN ACRES / OPERATION": ("avg_farm_size_acres", TOTAL),
}
SIZE_CLASS_SHORT_DESC = "FARM OPERATIONS - NUMBER OF OPERATIONS"
SIZE_CLASS_DOMAIN = "AREA OPERATED"
SIZE_CLASSES_500_PLUS = {
    "AREA OPERATED: (500 TO 999 ACRES)",
    "AREA OPERATED: (1,000 TO 1,999 ACRES)",
    "AREA OPERATED: (2,000 OR MORE ACRES)",
}

DEMO_SHORT_DESC = "PRODUCERS - NUMBER OF PRODUCERS"
DEMO_DOMAIN = TOTAL

MEASURE_FIELDS = [
    "farmland_value_per_acre", "land_in_farms_acres", "farms", "cropland_acres",
    "avg_farm_size_acres", "farms_500_acres_plus_pct", "total_producers",
]


def clean_value(raw: str):
    """"(D)" -> (None, suppressed). "(Z)" -> (0, not suppressed).
    Anything else: strip thousands separators and parse as a number."""
    v = raw.strip()
    if v == "(D)":
        return None, True
    if v in ("(Z)", "(NA)", "(X)", ""):
        return (0 if v == "(Z)" else None), False
    return float(v.replace(",", "").replace("$", "")), False


def titlecase_place(name: str) -> str:
    t = name.strip().title()
    for word in ("Of", "And", "The"):
        import re
        t = re.sub(rf"\b{word}\b", word.lower(), t)
    return t


def geoid_of(row_state_fips: str, row_county_code: str, row_county_name: str):
    county_code_raw = row_county_code.strip()
    if county_code_raw in ("998", "999") or "COMBINED" in row_county_name.upper():
        return None
    return row_state_fips.strip().zfill(2) + county_code_raw.zfill(3)


# --- 1. stream the ECONOMICS file --------------------------------------------

print(f"streaming {ECON_GZ} …")
start = time.time()
counties: dict[str, dict] = {}
rows_scanned = 0
with gzip.open(ECON_GZ, "rt", encoding="utf-8", errors="replace", newline="") as fh:
    reader = csv.reader(fh, delimiter="\t")
    header = [h.strip().upper() for h in next(reader)]
    idx = {name: i for i, name in enumerate(header)}

    def col(row, name):
        return row[idx[name]]

    for row in reader:
        rows_scanned += 1
        if rows_scanned % 5_000_000 == 0:
            print(f"  scanned {rows_scanned:,} rows, {time.time() - start:.0f}s", flush=True)
        if col(row, "AGG_LEVEL_DESC") != "COUNTY":
            continue
        if col(row, "YEAR") != "2022":
            continue
        if col(row, "SOURCE_DESC") != "CENSUS":
            continue
        short_desc = col(row, "SHORT_DESC")
        domain_desc = col(row, "DOMAIN_DESC")
        domaincat_desc = col(row, "DOMAINCAT_DESC")

        is_simple = short_desc in ECON_SIMPLE and (domain_desc, domaincat_desc) == ECON_SIMPLE[short_desc][1]
        is_size_class = (
            short_desc == SIZE_CLASS_SHORT_DESC
            and domain_desc == SIZE_CLASS_DOMAIN
            and domaincat_desc in SIZE_CLASSES_500_PLUS
        )
        if not (is_simple or is_size_class):
            continue

        geoid = geoid_of(col(row, "STATE_FIPS_CODE"), col(row, "COUNTY_CODE"), col(row, "COUNTY_NAME"))
        if geoid is None:
            continue
        value, suppressed = clean_value(col(row, "VALUE"))

        rec = counties.setdefault(geoid, {
            "GEOID": geoid,
            "state_alpha": col(row, "STATE_ALPHA").strip(),
            "county_name": titlecase_place(col(row, "COUNTY_NAME")),
            "farmland_value_per_acre": 0, "land_in_farms_acres": 0, "farms": 0,
            "cropland_acres": 0, "avg_farm_size_acres": 0, "total_producers": 0,
            "size_class_500_999": 0, "size_class_1000_1999": 0, "size_class_2000_plus": 0,
            "suppressed_fields": set(),
            "size_class_suppressed": set(),
        })

        if is_simple:
            field = ECON_SIMPLE[short_desc][0]
            rec[field] = value
            if suppressed:
                rec["suppressed_fields"].add(field)
        else:
            slot = {
                "AREA OPERATED: (500 TO 999 ACRES)": "size_class_500_999",
                "AREA OPERATED: (1,000 TO 1,999 ACRES)": "size_class_1000_1999",
                "AREA OPERATED: (2,000 OR MORE ACRES)": "size_class_2000_plus",
            }[domaincat_desc]
            rec[slot] = value
            if suppressed:
                rec["size_class_suppressed"].add(domaincat_desc)

econ_elapsed = time.time() - start
print(f"economics: scanned {rows_scanned:,} rows in {econ_elapsed:.0f}s; {len(counties):,} counties touched")

# --- 2. stream the DEMOGRAPHICS file for total_producers --------------------

print(f"\nstreaming {DEMO_GZ} for total_producers …")
start = time.time()
demo_rows_scanned = 0
demo_touched = 0
with gzip.open(DEMO_GZ, "rt", encoding="utf-8", errors="replace", newline="") as fh:
    reader = csv.reader(fh, delimiter="\t")
    header = [h.strip().upper() for h in next(reader)]
    idx = {name: i for i, name in enumerate(header)}

    def col(row, name):
        return row[idx[name]]

    for row in reader:
        demo_rows_scanned += 1
        if demo_rows_scanned % 5_000_000 == 0:
            print(f"  scanned {demo_rows_scanned:,} rows, {time.time() - start:.0f}s", flush=True)
        if col(row, "AGG_LEVEL_DESC") != "COUNTY":
            continue
        if col(row, "YEAR") != "2022":
            continue
        if col(row, "SOURCE_DESC") != "CENSUS":
            continue
        if col(row, "SHORT_DESC") != DEMO_SHORT_DESC:
            continue
        if (col(row, "DOMAIN_DESC"), col(row, "DOMAINCAT_DESC")) != DEMO_DOMAIN:
            continue

        geoid = geoid_of(col(row, "STATE_FIPS_CODE"), col(row, "COUNTY_CODE"), col(row, "COUNTY_NAME"))
        if geoid is None:
            continue
        value, suppressed = clean_value(col(row, "VALUE"))

        rec = counties.setdefault(geoid, {
            "GEOID": geoid,
            "state_alpha": col(row, "STATE_ALPHA").strip(),
            "county_name": titlecase_place(col(row, "COUNTY_NAME")),
            "farmland_value_per_acre": 0, "land_in_farms_acres": 0, "farms": 0,
            "cropland_acres": 0, "avg_farm_size_acres": 0, "total_producers": 0,
            "size_class_500_999": 0, "size_class_1000_1999": 0, "size_class_2000_plus": 0,
            "suppressed_fields": set(),
            "size_class_suppressed": set(),
        })
        demo_touched += 1
        rec["total_producers"] = value
        if suppressed:
            rec["suppressed_fields"].add("total_producers")

demo_elapsed = time.time() - start
print(f"demographics: scanned {demo_rows_scanned:,} rows in {demo_elapsed:.0f}s; {demo_touched:,} total_producers rows merged")

# --- 3. assemble rows ---------------------------------------------------------

OUT_FIELDS = [
    "GEOID", "state_alpha", "county_name",
    "farmland_value_per_acre", "land_in_farms_acres", "farms", "total_producers",
    "cropland_acres", "avg_farm_size_acres", "farms_500_acres_plus_pct",
    "suppressed", "year",
]

out_rows = []
suppressed_counts = {f: 0 for f in MEASURE_FIELDS}

for geoid, rec in counties.items():
    suppressed_fields = set(rec["suppressed_fields"])

    farms = rec["farms"]
    farms_suppressed = "farms" in suppressed_fields
    size_classes_any_suppressed = bool(rec["size_class_suppressed"])

    if farms_suppressed or size_classes_any_suppressed or farms in (None, 0):
        if farms_suppressed or size_classes_any_suppressed:
            suppressed_fields.add("farms_500_acres_plus_pct")
        pct = None
    else:
        plus500 = rec["size_class_500_999"] + rec["size_class_1000_1999"] + rec["size_class_2000_plus"]
        pct = round(plus500 / farms * 100, 2)

    for f in MEASURE_FIELDS:
        if f in suppressed_fields:
            suppressed_counts[f] += 1

    def fmt(v):
        if v is None:
            return ""
        return int(v) if float(v).is_integer() else v

    out_rows.append({
        "GEOID": geoid,
        "state_alpha": rec["state_alpha"],
        "county_name": rec["county_name"],
        "farmland_value_per_acre": fmt(rec["farmland_value_per_acre"]),
        "land_in_farms_acres": fmt(rec["land_in_farms_acres"]),
        "farms": fmt(rec["farms"]),
        "total_producers": fmt(rec["total_producers"]),
        "cropland_acres": fmt(rec["cropland_acres"]),
        "avg_farm_size_acres": fmt(rec["avg_farm_size_acres"]),
        "farms_500_acres_plus_pct": fmt(pct),
        "suppressed": ";".join(sorted(f for f in MEASURE_FIELDS if f in suppressed_fields)),
        "year": 2022,
    })

out_rows.sort(key=lambda r: r["GEOID"])

# --- 4. write the CSV ----------------------------------------------------------

os.makedirs(DEST, exist_ok=True)
CSV_NAME = "ag-census-2022-land.csv"
csv_path = os.path.join(DEST, CSV_NAME)
with open(csv_path, "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=OUT_FIELDS)
    w.writeheader()
    w.writerows(out_rows)

written_header = open(csv_path).readline().strip().split(",")
for required in ("GEOID", "farmland_value_per_acre", "land_in_farms_acres", "farms",
                  "total_producers", "cropland_acres", "avg_farm_size_acres", "farms_500_acres_plus_pct"):
    assert required in written_header, f"CSV header missing required column {required!r}: {written_header}"

# --- 5. diagnostics ------------------------------------------------------------

print(f"\nrows written: {len(out_rows):,}")
print("suppressed per measure:")
for f, n in suppressed_counts.items():
    print(f"  {f}: {n}")

print("\nshort_desc strings used:")
for sd, (field, dom) in ECON_SIMPLE.items():
    print(f"  {field}: {sd!r} (domain={dom[0]!r}, domaincat={dom[1]!r})")
print(f"  farms_500_acres_plus_pct numerator: {SIZE_CLASS_SHORT_DESC!r} domain={SIZE_CLASS_DOMAIN!r}, "
      f"domaincat in {sorted(SIZE_CLASSES_500_PLUS)}")
print(f"  total_producers: {DEMO_SHORT_DESC!r} (domain={DEMO_DOMAIN[0]!r}, domaincat={DEMO_DOMAIN[1]!r}) — demographics file")

def top5(field):
    ranked = sorted(
        (r for r in out_rows if isinstance(r[field], (int, float))),
        key=lambda r: r[field], reverse=True,
    )
    return ranked[:5]

print("\ntop 5 counties by farmland_value_per_acre:")
for r in top5("farmland_value_per_acre"):
    print(f"  {r['county_name']}, {r['state_alpha']}: {r['farmland_value_per_acre']}")

print("\ntop 5 counties by land_in_farms_acres:")
for r in top5("land_in_farms_acres"):
    print(f"  {r['county_name']}, {r['state_alpha']}: {r['land_in_farms_acres']:,}")

n_suppressed_any = sum(1 for r in out_rows if r["suppressed"])
print(f"\ncounties with at least one suppressed measure: {n_suppressed_any:,} of {len(out_rows):,}")

# --- 6. the manifest -----------------------------------------------------------

meta = {
    "title": "Farmland and farm structure by county (Census of Agriculture 2022)",
    "organization": "usda-nass",
    "category": "agriculture",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2022", "published": "2024-02-13", "fetched": "2026-12-08"},
    "tags": ["agriculture", "farms", "land", "land-value", "farm-size", "producers"],
    "meta": {
        "description": (
            f"Land and farm structure by county, 2022 Census of Agriculture: the asset value of farmland and "
            f"buildings per acre as operators themselves report it, total acres in farms, number of farms "
            f"(operations), number of producers, cropland acres, average farm size, and the share of farms that "
            f"are 500 acres or larger. {len(out_rows):,} counties reported any of these measures for 2022; "
            f"{n_suppressed_any:,} have at least one measure NASS withheld for disclosure (blank, not zero — "
            f"see lineage.cleaning)."
        ),
        "whatItAnswers": "What farmland is worth here, how much land is in farms, how big the farms are, how many people farm.",
    },
    "lineage": {
        "from": ECON_URL,
        "source": "usda-census-of-agriculture",
        "script": "library-staging/download/fetch-census-of-agriculture-land-county.py, build-ag-census-land-county.py",
        "cleaning": (
            "Filtered to agg_level_desc=COUNTY, year=2022, source_desc=CENSUS. farmland_value_per_acre = "
            "'AG LAND, INCL BUILDINGS - ASSET VALUE, MEASURED IN $ / ACRE' (domain_desc=TOTAL). "
            "land_in_farms_acres = 'FARM OPERATIONS - ACRES OPERATED' (TOTAL) — NOT 'AG LAND - ACRES', which "
            "in this file exists only crossed with an IRRIGATION STATUS domain and has no TOTAL row at county "
            "level for 2022, so cannot serve as the all-farms total; FARM OPERATIONS - ACRES OPERATED is USDA's "
            "own 'land in farms' figure. farms = 'FARM OPERATIONS - NUMBER OF OPERATIONS' (TOTAL). "
            "cropland_acres = 'AG LAND, CROPLAND - ACRES' (TOTAL). avg_farm_size_acres = 'FARM OPERATIONS - AREA "
            "OPERATED, MEASURED IN ACRES / OPERATION' (TOTAL, the mean — a ', MEDIAN' variant of the same "
            "short_desc exists and was not used). total_producers = 'PRODUCERS - NUMBER OF PRODUCERS' (TOTAL), "
            "read from the DEMOGRAPHICS bulk file already staged for ag-census-black-producers-county, not the "
            "economics file. farms_500_acres_plus_pct = 100 * (sum of 'FARM OPERATIONS - NUMBER OF OPERATIONS' "
            "crossed with domain_desc=AREA OPERATED, domaincat_desc in {'AREA OPERATED: (500 TO 999 ACRES)', "
            "'AREA OPERATED: (1,000 TO 1,999 ACRES)', 'AREA OPERATED: (2,000 OR MORE ACRES)'}) / farms. Those "
            "three domaincat classes are the standard 12-class USDA farm-size breakdown's non-overlapping "
            "classes >=500 acres; the same domain also carries coarser ROLLUP classes ('AREA OPERATED: (1,000 "
            "OR MORE ACRES)', '(50 TO 179 ACRES)', '(180 TO 499 ACRES)') that double-cover parts of the fine "
            "scheme and were deliberately excluded from the sum to avoid double-counting. "
            "GEOID = state_fips_code + county_code, zero-padded to 5; NASS's 'combined counties' disclosure "
            "bucket (county_code 998/999) was dropped. Suppression: '(D)' (withheld for disclosure) is written "
            "BLANK on that measure, with `suppressed` listing every withheld measure's name (semicolon-joined, "
            "not just Y/N, since several can be withheld independently); '(Z)' (less than half the reporting "
            "unit) is written 0. A county with NO row at all for a given measure is written 0 — Quick Stats' "
            "own publishing convention for a complete-enumeration census omits zero-valued cells rather than "
            "suppressing them (confirmed for this file's own AREA OPERATED size-class rows the same way the "
            "black-producers script confirmed it for the demographics race breakdown); only an explicit (D) "
            "means withheld. farms_500_acres_plus_pct is blanked and flagged suppressed (rather than silently "
            "undercounted) if the farms denominator OR any of the three >=500-acre size-class rows is itself "
            "(D) — an absent size-class row still counts as 0 under the general convention above."
        ),
        "licence": "public domain",
        "knownGaps": (
            f"Suppressed counties by measure (of {len(out_rows):,} reporting counties): "
            + ", ".join(f"{f}: {suppressed_counts[f]}" for f in MEASURE_FIELDS) + ". "
            "farmland_value_per_acre is the operator's own estimate of what their land and buildings would sell "
            "for — not an assessment, appraisal, or transaction price, and it is a census-wide average across "
            "very different land uses within a county (cropland, pasture, woodland, homesites). "
            "farms_500_acres_plus_pct is computed from size-class rows, not published directly by NASS as a "
            "share; see lineage.cleaning for exactly which classes were summed. total_producers is sourced from "
            "a different Quick Stats sector file (DEMOGRAPHICS) than the other six measures (ECONOMICS) — both "
            "are 2022 Census of Agriculture, same vintage, just different NASS bulk extracts."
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
            "Asset value of land and buildings per acre as reported by operators themselves, 2022 Census of "
            "Agriculture. Suppressed counties are blank, not zero."
        ),
        "source": "USDA NASS Census of Agriculture 2022, county level",
        "year": 2022,
    },
    "measures": [
        {
            "valueKey": "land_in_farms_acres",
            "name": "Land in farms",
            "unit": "acres",
            "direction": "higher_better",
            "dataType": "count",
        },
        {
            "valueKey": "farms",
            "name": "Number of farms",
            "unit": "farms",
            "direction": "higher_better",
            "dataType": "count",
        },
        {
            "valueKey": "total_producers",
            "name": "Number of producers",
            "unit": "producers",
            "direction": "higher_better",
            "dataType": "count",
        },
        {
            "valueKey": "cropland_acres",
            "name": "Cropland acres",
            "unit": "acres",
            "direction": "higher_better",
            "dataType": "count",
        },
        {
            "valueKey": "avg_farm_size_acres",
            "name": "Average farm size",
            "unit": "acres",
            "direction": "higher_better",
            "dataType": "count",
        },
        {
            "valueKey": "farms_500_acres_plus_pct",
            "name": "Farms 500+ acres",
            "unit": "% of farms",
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

meta_path = os.path.join(DEST, "meta.json")
json.dump(meta, open(meta_path, "w"), indent=2, ensure_ascii=False)
print(f"\nstaged: {csv_path}")
print(f"staged: {meta_path}")
