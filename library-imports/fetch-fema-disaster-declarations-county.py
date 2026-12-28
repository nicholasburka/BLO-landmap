#!/usr/bin/env python3
"""Stage FEMA disaster declarations since 2000, rolled up from declaration/
designated-area rows to county.

Source: OpenFEMA `DisasterDeclarationsSummaries` v2
(https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries), filtered to
`declarationDate ge '2000-01-01T00:00:00.000z'`. The dataset-level metadata
(`https://www.fema.gov/api/open/v1/DataSets?$filter=name eq
'DisasterDeclarationsSummaries'`) reports `lastDataSetRefresh` — used below as
`dates.published`, since the per-row data carries no single publish date of
its own (it is continuously updated, `accrualPeriodicity: R/PT20M`).

Paged with $top=1000/$skip into download/openfema/pages/ (52 pages, 51,019
rows for the 2000-2026 filter, checked 2026-12-08). $select pulls only
disasterNumber, declarationType, incidentType, declarationDate,
fipsStateCode, fipsCountyCode, designatedArea, state.

## Three structural facts checked against the full pull before writing this

1. **declarationType and incidentType are constant per disasterNumber.**
   Checked all 3,555 distinct disasterNumbers in the pull: zero carry more
   than one declarationType or incidentType value. So a disaster's type can
   be read off any one of its designated-area rows.

2. **A county can have more than one row for the same disasterNumber.**
   82 (GEOID, disasterNumber) pairs repeat — not duplicate data, but FEMA
   designating sub-county areas separately within one county (worst case:
   Maine's COVID-19 emergency, EM-3444, designates 25 separate unorganized
   townships inside Franklin County, FIPS 23007, each its own row). The brief
   is explicit: count a county once per disasterNumber. This script dedupes
   on (GEOID, disasterNumber) before counting anything.

3. **fipsCountyCode '000' means statewide** ("If the designation is made for
   the entire state, this value will be 000 as multiple (all) counties
   cannot be entered" — OpenFEMA field dictionary). 1,155 of 51,019 rows carry
   it. These are NOT folded into every county in the state as if each county
   were separately declared — that would fabricate 1,155 x (counties in that
   state) measured events out of 1,155 real ones. They are counted once per
   (state, disasterNumber) and carried as a single state-level column,
   `statewide_declarations_in_state`, duplicated onto every county row in
   that state for context. NEMIS also files Tribal Nation declarations as
   state-level rows (the dataset description says so explicitly), so this
   bucket also holds those.

## county_name: the canonical county list, not the free-text designatedArea

`designatedArea` is usually "Smith (County)" but also "Bristol
(County)(in (P)MSA 1120,...)", "St. Croix (Island) (County-equivalent)",
"Kiowa (Township of)" — and, for the Maine townships case above, the
sub-county row's designatedArea is a township name ("Perkins (Township of)"),
not the county name at all. Regex-cleaning that string per row is unreliable
for exactly the rows where it matters most.

Instead this script resolves GEOID against this repo's own
`public/datasets/geographic/county-lookup.json` (3,142 standard US counties,
the same list the map draws) and takes `county_name` from its `baseName` /
`state` from its `stateAbbr`. Only for GEOIDs outside that list — US
territories, and a handful of Alaska Regional Educational Attendance Areas
that never were a single census county-equivalent — does it fall back to
cleaning `designatedArea` (everything before the first "(").

Three FIPS codes in the 2000-2026 window were retired by the Census Bureau
mid-period and are remapped to their current code before lookup (both
directions checked: the old code is absent from county-lookup.json, the new
code is present):
- `46113` Shannon County, SD -> `46102` Oglala Lakota County (renamed 2015)
- `51515` Bedford city, VA -> `51019` Bedford County (city merged into the
  county 2013)
- `02270` Wade Hampton Census Area, AK -> `02158` Kusilvak Census Area
  (renamed 2015)

Two Alaska codes are NOT remapped because there is no clean 1:1 crosswalk:
`02201` (Southeast Islands Regional Educational Attendance Area) and `02280`
(Chatham REAA) are school-district boundaries FEMA sometimes uses for remote
Alaska designations; they do not correspond to one current census area or
borough. They are carried under their raw FEMA codes with designatedArea-
derived names and will not draw on the map's current county geometry — see
knownGaps.

## incidentType -> the six hazard columns

The brief asks for six named columns (hurricane, flood, severe_storm,
wildfire, tornado, winter_storm) out of 26 distinct incidentType strings
observed in the pull. Severe Storm/Hurricane/Flood/Fire/Tornado map one to
one. The rest is a judgment call, recorded here so it is a decision and not
a guess:

    hurricane     <- Hurricane, Typhoon, Tropical Storm, Tropical Depression
    flood         <- Flood
    severe_storm  <- Severe Storm, Coastal Storm, Straight-Line Winds
    wildfire      <- Fire
    tornado       <- Tornado
    winter_storm  <- Winter Storm, Snowstorm, Severe Ice Storm, Freezing

Typhoon is the Pacific-basin name for the same storm system as a hurricane
(same wind-speed thresholds, different ocean), so it is folded in; Tropical
Storm/Depression are the same cyclone system below hurricane-force wind
speed, folded in for the same reason. Coastal Storm and Straight-Line Winds
are FEMA's categories for non-tropical severe local weather (nor'easters,
derecho wind damage), folded into severe_storm as the closest of the six.
Freezing (citrus-belt freeze events) is folded into winter_storm as the
closest cold-weather category.

Twelve incidentType values are NOT folded into any of the six columns —
Biological (7,857 rows, mostly COVID-19), Other, Earthquake, Mud/Landslide,
Dam/Levee Break, Chemical, Tsunami, Explosion, Terrorist, Volcanic Eruption,
Drought, Toxic Substances — because none of the six named buckets fit them
and the brief did not ask for a seventh "other hazard" column. These
disasters still count in `declarations_total` and in
major_disasters/emergencies/fire_management; they just do not add to a named
hazard column. The six hazard columns and the three declarationType columns
are two different partitions of the same 51,019 rows — they do not need to
sum to the same total, and don't.

## Absence

A county with zero declarations since 2000 is not in the output file at all.
That is deliberate: 2000-2026 is 26 years in which some non-trivial share of
US counties will have avoided every category FEMA declares against, and a
fabricated `declarations_total: 0` row would say "we checked and this county
is disaster-free," which this file cannot support — it was never visited by
a declaration, which is a different, weaker claim than "measured zero risk."
The map should draw these counties blank.
"""
import os
import csv, json, os, time, urllib.parse, urllib.request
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
PAGES = os.path.join(HERE, "openfema", "pages")
DEST = f"{STAGING_ROOT}/wave4/library/datasets/disaster-declarations-county"
COUNTY_LOOKUP_PATH = f"{REPO_ROOT}/public/datasets/geographic/county-lookup.json"

BASE = "https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries"
DATASETS_META_URL = "https://www.fema.gov/api/open/v1/DataSets?$filter=name%20eq%20%27DisasterDeclarationsSummaries%27"
FIELDS = ["disasterNumber", "declarationType", "incidentType", "declarationDate",
          "fipsStateCode", "fipsCountyCode", "designatedArea", "state"]
FILTER = "declarationDate ge '2000-01-01T00:00:00.000z'"
PAGE = 1000
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}

# Census Bureau boundary changes within the 2000-2026 window (see docstring).
FIPS_REMAP = {"46113": "46102", "51515": "51019", "02270": "02158"}

# incidentType -> one of the six hazard columns, or None (not in any of the six).
HAZARD_MAP = {
    "Hurricane": "hurricane", "Typhoon": "hurricane",
    "Tropical Storm": "hurricane", "Tropical Depression": "hurricane",
    "Flood": "flood",
    "Severe Storm": "severe_storm", "Coastal Storm": "severe_storm",
    "Straight-Line Winds": "severe_storm",
    "Fire": "wildfire",
    "Tornado": "tornado",
    "Winter Storm": "winter_storm", "Snowstorm": "winter_storm",
    "Severe Ice Storm": "winter_storm", "Freezing": "winter_storm",
}
HAZARD_COLS = ["hurricane", "flood", "severe_storm", "wildfire", "tornado", "winter_storm"]
DECL_TYPE_COL = {"DR": "major_disasters", "EM": "emergencies", "FM": "fire_management"}


def get(url, tries=5):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
                return json.loads(r.read().decode())
        except Exception:
            if n == tries - 1: raise
            time.sleep(2 ** n)


def fetch_pages():
    os.makedirs(PAGES, exist_ok=True)
    q0 = urllib.parse.urlencode({"$filter": FILTER, "$top": 1, "$inlinecount": "allpages"})
    total = get(f"{BASE}?{q0}")["metadata"]["count"]
    print(f"records matching filter: {total:,}", flush=True)
    offset, rows = 0, []
    while offset < total:
        path = os.path.join(PAGES, f"p{offset:06d}.json")
        if not (os.path.exists(path) and os.path.getsize(path) > 0):
            q = urllib.parse.urlencode({
                "$filter": FILTER, "$select": ",".join(FIELDS),
                "$top": PAGE, "$skip": offset,
                "$orderby": "disasterNumber,fipsStateCode,fipsCountyCode",
            })
            feats = get(f"{BASE}?{q}").get("DisasterDeclarationsSummaries") or []
            json.dump(feats, open(path, "w"))
            time.sleep(0.4)
        else:
            feats = json.load(open(path))
        rows += feats
        offset += PAGE
    print(f"fetched: {len(rows):,}")
    return rows


def dataset_published():
    """The dataset-level `lastDataSetRefresh` from OpenFEMA's own metadata API."""
    path = os.path.join(HERE, "openfema", "dataset-metadata.json")
    if os.path.exists(path):
        d = json.load(open(path))
    else:
        d = get(DATASETS_META_URL)
        json.dump(d, open(path, "w"), indent=2)
    rows = d.get("DataSets") or []
    ts = rows[0]["lastDataSetRefresh"] if rows else None
    return ts[:10] if ts else None  # YYYY-MM-DD


def clean_area_name(designated_area):
    """Fallback county_name for GEOIDs outside the canonical county list:
    everything before the first '(' ("Bristol (County)(in ...)" -> "Bristol";
    "St. Croix (Island) (County-equivalent)" -> "St. Croix")."""
    name = (designated_area or "").split("(", 1)[0].strip()
    return name or (designated_area or "").strip()


def main():
    rows = fetch_pages()
    published = dataset_published()
    print(f"OpenFEMA lastDataSetRefresh: {published}")

    lookup = {r["geoId"]: r for r in json.load(open(COUNTY_LOOKUP_PATH))}

    # --- split statewide (000) rows from county-level rows ---
    statewide_rows = [r for r in rows if (r.get("fipsCountyCode") or "").strip() == "000"]
    county_rows = [r for r in rows if (r.get("fipsCountyCode") or "").strip() != "000"]
    print(f"statewide (000) rows: {len(statewide_rows):,} | county-level rows: {len(county_rows):,}")

    # statewide declarations per state, deduped per disasterNumber
    statewide_by_state = defaultdict(set)
    for r in statewide_rows:
        statewide_by_state[r["state"]].add(r["disasterNumber"])
    statewide_counts = {s: len(nums) for s, nums in statewide_by_state.items()}

    # --- dedupe county rows on (GEOID, disasterNumber) before counting anything ---
    seen = {}  # (geoid, disasterNumber) -> row (first one wins; declarationType/
               # incidentType/declarationDate are constant per disasterNumber, checked above)
    raw_name_by_geoid = {}
    dropped_sub_county_dupes = 0
    for r in county_rows:
        fips_state = (r["fipsStateCode"] or "").strip().zfill(2)
        fips_county = (r["fipsCountyCode"] or "").strip().zfill(3)
        geoid = FIPS_REMAP.get(fips_state + fips_county, fips_state + fips_county)
        key = (geoid, r["disasterNumber"])
        if key in seen:
            dropped_sub_county_dupes += 1
            continue
        seen[key] = r
        raw_name_by_geoid.setdefault(geoid, (r["designatedArea"], r["state"]))
    print(f"dropped sub-county duplicate (GEOID, disasterNumber) rows: {dropped_sub_county_dupes:,} "
          f"(same disaster, multiple designated sub-areas in one county)")
    print(f"distinct (GEOID, disasterNumber) pairs after dedup: {len(seen):,}")

    counties = {}  # geoid -> accumulator
    for (geoid, disaster_number), r in seen.items():
        c = counties.setdefault(geoid, {
            "declarations_total": 0, "major_disasters": 0, "emergencies": 0, "fire_management": 0,
            "hurricane": 0, "flood": 0, "severe_storm": 0, "wildfire": 0, "tornado": 0, "winter_storm": 0,
            "last_declaration": None,
        })
        c["declarations_total"] += 1
        decl_col = DECL_TYPE_COL.get(r["declarationType"])
        if decl_col:
            c[decl_col] += 1
        hazard_col = HAZARD_MAP.get(r["incidentType"])
        if hazard_col:
            c[hazard_col] += 1
        date = (r["declarationDate"] or "")[:10]
        if date and (c["last_declaration"] is None or date > c["last_declaration"]):
            c["last_declaration"] = date

    # --- resolve county_name / state: canonical list first, designatedArea fallback ---
    outside_canonical_list = []
    for geoid, c in counties.items():
        canon = lookup.get(geoid)
        raw_area, raw_state = raw_name_by_geoid[geoid]
        if canon:
            c["county_name"] = canon["baseName"]
            c["state"] = canon["stateAbbr"]
        else:
            c["county_name"] = clean_area_name(raw_area)
            c["state"] = raw_state
            outside_canonical_list.append(geoid)
        c["statewide_declarations_in_state"] = statewide_counts.get(c["state"], 0)
    print(f"GEOIDs outside the canonical 3,142-county list (territories + 2 AK REAAs): "
          f"{len(outside_canonical_list):,}")

    max_date = max(c["last_declaration"] for c in counties.values())
    latest_year = int(max_date[:4])
    print(f"latest declaration date in the pull: {max_date}")

    OUT = ["GEOID", "state", "county_name", "declarations_total", "major_disasters", "emergencies",
           "fire_management", "hurricane", "flood", "severe_storm", "wildfire", "tornado",
           "winter_storm", "last_declaration", "statewide_declarations_in_state"]
    out_rows = [{"GEOID": g, **{k: v for k, v in c.items()}} for g, c in counties.items()]
    out_rows.sort(key=lambda r: r["GEOID"])

    top5 = sorted(out_rows, key=lambda r: -r["major_disasters"])[:5]
    print("\nTop 5 counties by major disaster declarations (DR) since 2000:")
    for r in top5:
        print(f"  {r['county_name']}, {r['state']} ({r['GEOID']}): {r['major_disasters']} major disasters, "
              f"{r['declarations_total']} total declarations")

    os.makedirs(DEST, exist_ok=True)
    CSV_NAME = f"disaster-declarations-2000-{latest_year}.csv"
    with open(os.path.join(DEST, CSV_NAME), "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=OUT)
        w.writeheader()
        w.writerows(out_rows)

    fetched_today = datetime.now(timezone.utc).date().isoformat()
    dates_block = {"covers": f"2000/{latest_year}", "fetched": fetched_today}
    if published:
        dates_block["published"] = published

    meta = {
        "title": f"Disaster declarations by county (FEMA, 2000 to {latest_year})",
        "source": f"FEMA OpenFEMA Disaster Declarations Summaries v2, pulled {fetched_today}",
        "organization": "fema",
        "category": "hazards",
        "status": "published",
        "coverage": {"scope": "national"},
        "dates": dates_block,
        "tags": ["disaster-declarations", "fema", "hazards", "resilience", "emergency-management",
                 "climate-risk", "insurance"],
        "meta": {
            "description": (
                f"How many times each of {len(out_rows):,} counties and county equivalents has been "
                f"designated under a federal disaster declaration since 2000, counted once per "
                f"disasterNumber regardless of how many sub-areas within the county FEMA listed "
                f"separately. Splits the {sum(r['declarations_total'] for r in out_rows):,} county-level "
                f"declarations by program (major disaster / emergency / fire management) and, where the "
                f"incident type maps cleanly, by hazard (hurricane, flood, severe storm, wildfire, "
                f"tornado, winter storm — a dozen other incident types, including the COVID-19 "
                f"Biological declarations, are counted in the totals but not in any of the six named "
                f"hazard columns). A county absent from this file has never been declared a disaster "
                f"area since 2000 — that is absence, not a measured zero. Statewide-only declarations "
                f"(FEMA's fipsCountyCode '000', used when an entire state or a Tribal Nation is "
                f"designated rather than individual counties) are counted once per state and carried "
                f"as context on every county row in that state, not folded into any county's own count."
            ),
            "whatItAnswers": "How often this county has been declared a disaster area, and for what",
        },
        "lineage": {
            "from": "https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries",
            "script": "library-staging/download/fetch-fema-disaster-declarations-county.py",
            "cleaning": (
                "Deduped on (GEOID, disasterNumber) before counting anything: FEMA sometimes lists "
                "several sub-county areas under one disaster (worst case, Maine's COVID-19 emergency "
                "EM-3444 lists 25 separate unorganized townships inside one county), and the brief is "
                "to count a county once per disasterNumber. declarationType and incidentType were "
                "checked constant per disasterNumber across all 3,555 distinct disasters in the pull "
                "(zero exceptions), so either can be read off any one row for that disaster. "
                "fipsCountyCode '000' rows (statewide or Tribal Nation designations, per OpenFEMA's "
                "field dictionary) were split out and counted once per (state, disasterNumber), not "
                "folded into every county in that state. incidentType was mapped to the six requested "
                "hazard columns: hurricane <- Hurricane/Typhoon/Tropical Storm/Tropical Depression "
                "(Typhoon is the same storm system as a hurricane, Pacific-basin naming; Tropical "
                "Storm/Depression are the same cyclone below hurricane wind speed); flood <- Flood; "
                "severe_storm <- Severe Storm/Coastal Storm/Straight-Line Winds; wildfire <- Fire; "
                "tornado <- Tornado; winter_storm <- Winter Storm/Snowstorm/Severe Ice Storm/Freezing. "
                "Twelve other incidentType values (Biological, Other, Earthquake, Mud/Landslide, "
                "Dam/Levee Break, Chemical, Tsunami, Explosion, Terrorist, Volcanic Eruption, Drought, "
                "Toxic Substances) count toward declarations_total and the program-type columns only. "
                "county_name/state were taken from this repo's own 3,142-county canonical list "
                "(public/datasets/geographic/county-lookup.json, the same list the map draws) by GEOID, "
                "not parsed from FEMA's free-text designatedArea — designatedArea is unreliable exactly "
                "where it matters (the Maine townships case has no county-level designatedArea row at "
                "all for that disaster). Three FIPS codes retired by the Census Bureau mid-period were "
                "remapped to their current code: 46113 Shannon County SD -> 46102 Oglala Lakota County "
                "(renamed 2015), 51515 Bedford city VA -> 51019 Bedford County (city merged into county "
                "2013), 02270 Wade Hampton Census Area AK -> 02158 Kusilvak Census Area (renamed 2015). "
                "GEOIDs outside the canonical list (US territories, plus two Alaska Regional Educational "
                "Attendance Areas with no clean 1:1 crosswalk to a current census area) fall back to "
                "cleaning designatedArea (everything before the first parenthesis)."
            ),
            "licence": "public domain (OpenFEMA)",
            "knownGaps": (
                "Counties with no declaration since 2000 are absent, not zero — this file does not "
                "carry a 0-declaration row for them, and the map should draw them blank. US territories "
                "(Puerto Rico's municipios, the US Virgin Islands, Guam, the Northern Mariana Islands, "
                "American Samoa) and two discontinued Alaska Regional Educational Attendance Area codes "
                "are present in this file with real declaration counts but have no geometry in the "
                "map's current 3,142-county basemap, so they will not render even though the row exists. "
                "The six hazard columns (hurricane/flood/severe_storm/wildfire/tornado/winter_storm) do "
                "not cover every incidentType FEMA uses — a county's declarations_total can exceed the "
                "sum of its six hazard columns, and that is expected, not a data error. Declaration "
                "volume reflects how often a county's state requested and received a federal declaration "
                "as much as it reflects hazard exposure: declaration practice varies by state and governor, "
                "so this is not a pure hazard-frequency measure."
            ),
        },
        "layer": {
            "geometry": "county",
            "file": CSV_NAME,
            "geoKey": "GEOID",
            "valueKey": "major_disasters",
            "dataType": "count",
            "unit": "declarations",
            "direction": "lower_better",
            "range": None,
            "name": "Major disaster declarations since 2000 (FEMA)",
            "description": (
                f"Number of times a county has been designated under a presidential major disaster "
                f"declaration (FEMA declarationType 'DR'), counted once per disaster, 2000 to "
                f"{latest_year}. Higher counts mean more frequent federally-declared disaster impact."
            ),
            "source": f"FEMA OpenFEMA Disaster Declarations Summaries v2, pulled {fetched_today}",
            "year": latest_year,
            # The docstring's "Absence" section decides this: a county FEMA never
            # named draws blank, and is not a measured 0. A 0 in the file is a
            # county declared for something other than a major disaster.
            "missing": {
                "zero": "value",
                "absent": "no_data",
                "note": (
                    "A county with no number has not been named in any declaration since 2000. "
                    "Statewide declarations are not counted here."
                ),
            },
        },
        "rows": {
            "titleColumn": "county_name",
            "searchColumns": ["county_name", "state"],
            "keyColumn": "GEOID",
        },
    }
    json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
    print("\nstaged:", DEST)
    print(f"counties with >=1 declaration: {len(out_rows):,}")


if __name__ == "__main__":
    main()
