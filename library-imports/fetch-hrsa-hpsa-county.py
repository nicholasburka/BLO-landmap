#!/usr/bin/env python3
"""Roll up HRSA's Health Professional Shortage Area (HPSA) designations to
the county (P16-24-style `rows` block, county layer).

Source: HRSA Data Warehouse downloads (https://data.hrsa.gov/data/download,
"Shortage Areas" section), the three per-discipline "All HPSAs" exports —
Primary Care, Dental Health, Mental Health. Each is a FACT table: one row per
HPSA **component** (the sub-area — a census tract, county subdivision, or
whole county — that makes up one HPSA designation), not one row per county.
Downloaded once into download/hrsa/ (cached; re-run skips files already on
disk) from:
  https://data.hrsa.gov/DataDownload/DD_Files/BCD_HPSA_FCT_DET_PC.csv
  https://data.hrsa.gov/DataDownload/DD_Files/BCD_HPSA_FCT_DET_DH.csv
  https://data.hrsa.gov/DataDownload/DD_Files/BCD_HPSA_FCT_DET_MH.csv
The download page states "Last Updated: 12/8/2026, Refresh Cycle: Daily" —
verified against each file's own HTTP Last-Modified header (all three:
2026-12-08). This is a live, continuously-refreshed roster, not an annual
edition: there is no separate "published" date to record beyond the day
pulled.

## Counting rule — how a partial-county or population-group HPSA is counted

An HPSA is one of three `Designation Type`s: **Geographic HPSA** (an area —
whole county, county subdivision, or a set of census tracts; "High Needs
Geographic HPSA" is the same, with an additional need flag), **HPSA
Population** (a population group — low-income, migrant, Medicaid-eligible —
WITHIN a geography), or a **Facility** HPSA (Rural Health Clinic, FQHC,
tribal health org). Whichever kind it is, every component ROW the file
carries already names the one county that component sits in via `Common
State County FIPS Code` — so "does HPSA X touch county Y" is answered by
"does any of X's component rows carry county Y's FIPS", with no special-casing
needed for partial-county vs whole-county vs population-group: they are all
"this component is in this county" facts at the row level.

So the rollup, per county, over rows with `HPSA Status == 'Designated'` only
(Withdrawn and Proposed For Withdrawal are excluded — a county is not
short-staffed because a shortage was once proposed and later lifted):
  - `*_hpsa_score`  = MAX(HPSA Score) across every Designated row (any
    Designation Type) whose FIPS is that county — the worst (highest)
    shortage touching the county, whether the touching HPSA is a tiny
    population-group carve-out or the whole county.
  - `primary_care_hpsa_count` = COUNT(DISTINCT HPSA ID) — distinct
    DESIGNATIONS touching the county, not component rows: one HPSA split
    across 40 census tracts inside one county is ONE designation, and
    counting rows would have inflated it 40x.
  - `hpsa_any` = 1 if the county has any Designated row in ANY of the three
    files, else blank (never 0 — DATA-AND-DEPLOY.md Sec5: "blank is not
    zero"; a county we have not shown a designation for is UNSCREENED by
    this rollup for that discipline, not screened-and-clean).

**Every score/count field is blank, not zero, where the county has no
Designated row for that discipline.** A HPSA score of 0 is not observed in
this data (see below) but the principle matters regardless: absence here
means "no shortage designation found", not "measured at the floor".

## Rows this rollup cannot place on a county, and why that is fine

630 Primary Care rows (similarly: 253 Dental, 203 Mental Health) carry no
usable county FIPS. Checked rather than assumed: of those, only ~52-53 per
file are even `Designated` (the rest are Withdrawn/Proposed, already
excluded) — and every single one of those Designated/unmappable rows is a
Compact-of-Free-Association Pacific entity (Marshall Islands, Republic of
Palau, Federated States of Micronesia) plus, in Primary Care, one brand-new
(designated 2026-12-05) tribal facility HRSA has not yet geocoded. None of
these has a county polygon on this map (see src/config/stateFips.ts: the 50
states + DC + AS/GU/MP/PR/VI — not the freely-associated Pacific states), so
excluding them loses nothing this map could have drawn. The CT/AK rows that
also carry the FIPS placeholder 'XX' are ALL Withdrawn, not Designated, so
Connecticut's switch away from county government (its FIPS are mid-transition
to Planning Regions) costs this rollup nothing either.

## The master county roster

Rolled up against EVERY county in the already-staged FEMA NRI roster
(wave1/library/datasets/fema-nri-county/fema-nri-2025.csv, 3,232 counties
and county equivalents, the same GEOID set the map's county polygons use —
including Connecticut's 9 post-2022 Planning Regions) rather than only the
counties that happen to have a Designated HPSA touching them. A county with
no row in the HRSA files reports every field blank: "no HPSA designation
found", never a silently-dropped county. 3,087 of the 3,232 (96%) carry
`hpsa_any` — mental health HPSAs alone touch 2,848 counties (88%); this is a
genuinely widespread designation, not a rollup bug (checked against HRSA's
own published national shortage-area statistics before trusting it).


Writes library-staging/wave4/library/datasets/health-shortage-areas-county/
{health-shortage-areas-county.csv, meta.json}. Nothing is pushed here.
"""
import os
import csv, os, time, urllib.request
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "hrsa")
DEST = f"{STAGING_ROOT}/wave4/library/datasets/health-shortage-areas-county"
ROSTER = f"{STAGING_ROOT}/wave1/library/datasets/fema-nri-county/fema-nri-2025.csv"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}
FETCHED = "2026-12-08"  # HRSA's own "Last Updated" on the download page, confirmed by each file's Last-Modified header

FILES = {
    "primary_care": ("BCD_HPSA_FCT_DET_PC", "primary_care_hpsa_score", "primary_care_hpsa_count"),
    "dental": ("BCD_HPSA_FCT_DET_DH", "dental_hpsa_score", None),
    "mental_health": ("BCD_HPSA_FCT_DET_MH", "mental_health_hpsa_score", None),
}

# The 50 states + DC + the 5 inhabited territories the map's county polygons
# cover (src/config/stateFips.ts) — excludes the Compact-of-Free-Association
# Pacific entities (Marshall Islands 68, Palau 70, Micronesia 64) that HRSA's
# geography table also carries but which have no county on this map, and the
# 'XX'/'Not Determined' placeholder HRSA uses when it cannot geocode a row.
VALID_STATE_FIPS = {
    '01','02','04','05','06','08','09','10','11','12','13','15','16','17','18','19',
    '20','21','22','23','24','25','26','27','28','29','30','31','32','33','34','35',
    '36','37','38','39','40','41','42','44','45','46','47','48','49','50','51','53',
    '54','55','56','60','66','69','72','78',
}


def download(name: str) -> str:
    path = os.path.join(CACHE, f"{name}.csv")
    if not (os.path.exists(path) and os.path.getsize(path) > 0):
        os.makedirs(CACHE, exist_ok=True)
        url = f"https://data.hrsa.gov/DataDownload/DD_Files/{name}.csv"
        print(f"downloading {url}")
        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=300) as r, open(path, "wb") as out:
            out.write(r.read())
        time.sleep(1)  # one file at a time, be polite
    return path


def read_rows(path: str):
    with open(path, newline="", encoding="utf-8-sig") as fh:
        for row in csv.DictReader(fh):
            yield row


# county -> discipline -> {"score": float, "ids": set()}
by_county = defaultdict(lambda: defaultdict(lambda: {"score": None, "ids": set()}))
skipped_unmappable_designated = {}
file_counts = {}  # key -> (total rows, designated, non-designated)

for key, (fname, score_col, count_col) in FILES.items():
    path = download(fname)
    rows = list(read_rows(path))
    designated = [r for r in rows if r["HPSA Status"] == "Designated"]
    file_counts[key] = (len(rows), len(designated), len(rows) - len(designated))
    unmappable = 0
    for r in designated:
        fips = (r.get("Common State County FIPS Code") or "").strip()
        if len(fips) != 5 or fips[:2] not in VALID_STATE_FIPS:
            unmappable += 1
            continue
        try:
            score = float(r["HPSA Score"])
        except (TypeError, ValueError):
            continue
        bucket = by_county[fips][key]
        bucket["score"] = score if bucket["score"] is None else max(bucket["score"], score)
        bucket["ids"].add(r["HPSA ID"])
    skipped_unmappable_designated[key] = unmappable
    print(f"{key}: {len(rows):,} rows | {len(designated):,} Designated | "
          f"{unmappable} Designated rows had no mappable county FIPS | "
          f"{len({f for f in by_county if key in by_county[f]}):,} counties touched")

# --- master roster ----------------------------------------------------------

roster = []
with open(ROSTER, newline="") as fh:
    for r in csv.DictReader(fh):
        county = r["COUNTY"].strip()
        kind = r["COUNTYTYPE"].strip()
        name = f"{county} {kind}".strip() if kind else county
        roster.append({"GEOID": r["GEOID"], "county_name": name, "state": r["STATEABBRV"]})

OUT_FIELDS = ["GEOID", "county_name", "state", "primary_care_hpsa_score", "dental_hpsa_score",
              "mental_health_hpsa_score", "primary_care_hpsa_count", "hpsa_any"]

out_rows = []
any_count = 0
for c in roster:
    geoid = c["GEOID"]
    rec = {"GEOID": geoid, "county_name": c["county_name"], "state": c["state"]}
    pc = by_county.get(geoid, {}).get("primary_care")
    dh = by_county.get(geoid, {}).get("dental")
    mh = by_county.get(geoid, {}).get("mental_health")
    rec["primary_care_hpsa_score"] = pc["score"] if pc and pc["score"] is not None else ""
    rec["dental_hpsa_score"] = dh["score"] if dh and dh["score"] is not None else ""
    rec["mental_health_hpsa_score"] = mh["score"] if mh and mh["score"] is not None else ""
    rec["primary_care_hpsa_count"] = len(pc["ids"]) if pc and pc["ids"] else ""
    has_any = bool(pc and pc["score"] is not None) or bool(dh and dh["score"] is not None) or bool(mh and mh["score"] is not None)
    rec["hpsa_any"] = 1 if has_any else ""
    if has_any:
        any_count += 1
    out_rows.append(rec)

out_rows.sort(key=lambda r: r["GEOID"])
print(f"\ncounties in roster: {len(roster):,} | counties with any designation: {any_count:,} "
      f"({any_count/len(roster):.0%})")

os.makedirs(DEST, exist_ok=True)
CSV_NAME = "health-shortage-areas-county.csv"
with open(os.path.join(DEST, CSV_NAME), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=OUT_FIELDS)
    w.writeheader()
    w.writerows(out_rows)

meta = {
    "title": "Health professional shortage areas by county (HRSA)",
    # HRSA/HHS are not in src/config/organizations.ts (grepped, absent). No
    # existing id is a reasonable federal-agency proxy for a health agency
    # (the closest entries — EPA, USGS, FEMA, USDA, HUD — are all unrelated
    # departments), so a free string is used rather than forcing a false
    # match; it stays its own group (organizationFor() has nothing to match
    # it to). The vocabulary was NOT edited.
    "organization": "HRSA",
    "category": "health",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": FETCHED, "fetched": FETCHED},
    "tags": ["health-shortage", "access-to-care", "hpsa", "primary-care", "dental", "mental-health", "site-selection"],
    "meta": {
        "description": ("HRSA's Health Professional Shortage Area (HPSA) designations rolled up to the "
                        f"{len(roster):,} counties and county equivalents the map draws: {any_count:,} "
                        f"({any_count/len(roster):.0%}) carry at least one active designation in primary care, "
                        "dental, or mental health. Each score is the worst (highest) HPSA score of any "
                        "Designated HPSA touching the county, 0-25 for primary care and mental health, 0-26 "
                        "for dental — higher means a more severe shortage. Blank means no Designated HPSA "
                        "was found for that discipline in that county, not a shortage score of zero."),
        "whatItAnswers": ("How short-staffed a county is on primary care, dental, and mental-health providers, "
                          "by HRSA's own designation and severity score — useful both as a standalone "
                          "indicator and as context for siting any health-access intervention."),
    },
    "lineage": {
        "from": ["https://data.hrsa.gov/DataDownload/DD_Files/BCD_HPSA_FCT_DET_PC.csv",
                 "https://data.hrsa.gov/DataDownload/DD_Files/BCD_HPSA_FCT_DET_DH.csv",
                 "https://data.hrsa.gov/DataDownload/DD_Files/BCD_HPSA_FCT_DET_MH.csv"],
        "script": "library-staging/download/fetch-hrsa-hpsa-county.py",
        "cleaning": ("Kept only HPSA Status == 'Designated' (Withdrawn and Proposed For Withdrawal excluded — "
                     f"PC {file_counts['primary_care'][2]:,} of {file_counts['primary_care'][0]:,} rows excluded, "
                     f"DH {file_counts['dental'][2]:,} of {file_counts['dental'][0]:,}, "
                     f"MH {file_counts['mental_health'][2]:,} of {file_counts['mental_health'][0]:,}). "
                     "Each file is one row per HPSA COMPONENT (census tract, county "
                     "subdivision, or whole county), not per county: every Designated component row's "
                     "'Common State County FIPS Code' says which county it touches, so a geographic, "
                     "population-group, or facility HPSA is counted on the county it names regardless of "
                     "which type it is — no row needed special-casing. Per county: *_hpsa_score is the MAX "
                     "HPSA Score across Designated rows touching it; primary_care_hpsa_count is the count of "
                     "DISTINCT HPSA IDs (not rows — one designation split across many census tracts is one "
                     "designation); hpsa_any is 1 if any discipline has a Designated row, else blank. Rolled "
                     "up against every county in the already-staged FEMA NRI roster (3,232 counties, the same "
                     "GEOID set the map draws), not only counties with a hit — absent means genuinely no "
                     "Designated HPSA found, not a dropped row."),
        "licence": "Public domain (U.S. federal government work) — HRSA Data Warehouse open data.",
        "knownGaps": (f"{sum(skipped_unmappable_designated.values())} Designated rows across the three files "
                      "carry no usable county FIPS and are excluded; checked individually rather than assumed "
                      "harmless — every one is a Compact-of-Free-Association Pacific entity (Marshall Islands, "
                      "Republic of Palau, Federated States of Micronesia), which has no county polygon on this "
                      "map, plus one newly Designated (2026-12-05) tribal facility HRSA has not yet geocoded. "
                      "Dental HPSA scores run 0-26, one point above the 0-25 scale primary care and mental "
                      "health use (76 Designated dental components score 26) — the measure's range reflects "
                      "the real 0-26 scale rather than forcing the other two disciplines' ceiling onto it. "
                      "A geographic HPSA spanning multiple counties contributes its full score to EACH county "
                      "it touches, which is correct for 'how short-staffed is this county' but means the same "
                      "designation is not double-subtracted if someone instead wants a national count of "
                      "distinct HPSAs. Three county-equivalent FIPS that ARE Designated-HPSA-touched in all "
                      "three files (60030 Rose Island AS, 60040 Swains Island AS, 69085 Northern Islands "
                      "Municipality MP) are not in the FEMA NRI roster this rollup joins against (those "
                      "minor, near-zero-population island areas carry no FEMA risk score either) — their "
                      "designations exist in the source data but have no row in this file to attach to."),
    },
    "layer": {
        "geometry": "county",
        "file": CSV_NAME,
        "geoKey": "GEOID",
        "valueKey": "primary_care_hpsa_score",
        "dataType": "index",
        "unit": "HPSA score",
        "direction": "lower_better",
        "range": {"min": 0, "max": 25},
        "name": "Primary care shortage score (HRSA HPSA)",
        "description": ("HRSA's Health Professional Shortage Area score for primary care, 0-25: the worst "
                        "(highest) score of any Designated primary-care HPSA touching the county. Higher "
                        "means a more severe shortage."),
        "source": f"HRSA Data Warehouse, HPSA designations, {FETCHED}",
        "year": 2026,
    },
    "measures": [
        {"valueKey": "dental_hpsa_score", "name": "Dental shortage score (HRSA HPSA)",
         "description": ("HRSA's Health Professional Shortage Area score for dental care, 0-26 (one point "
                         "above the primary-care/mental-health scale — dental's own ceiling). Higher means a "
                         "more severe shortage."),
         "unit": "HPSA score", "direction": "lower_better", "dataType": "index", "range": {"min": 0, "max": 26}},
        {"valueKey": "mental_health_hpsa_score", "name": "Mental health shortage score (HRSA HPSA)",
         "description": ("HRSA's Health Professional Shortage Area score for mental health, 0-25. Higher means "
                         "a more severe shortage."),
         "unit": "HPSA score", "direction": "lower_better", "dataType": "index", "range": {"min": 0, "max": 25}},
        {"valueKey": "primary_care_hpsa_count", "name": "Primary care shortage areas (count)",
         "description": "Number of distinct Designated primary-care HPSAs touching the county.",
         "unit": "", "direction": "lower_better", "dataType": "count"},
    ],
    "rows": {
        "titleColumn": "county_name",
        "searchColumns": ["county_name", "state"],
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

# What a gap means. Evidence: the docstring's rule that every score and count is
# blank, not zero, where HRSA has no Designated row, because a county we have
# not shown a designation for is unscreened and not in the clear.
for block in [meta["layer"], *meta["measures"]]:
    block["missing"] = {
        "zero": "value",
        "absent": "no_data",
        "note": "A county with no number has no designated shortage area of this kind on record. That is not a score of 0.",
    }

json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
print("staged:", DEST)
