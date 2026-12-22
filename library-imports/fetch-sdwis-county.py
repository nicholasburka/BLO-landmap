#!/usr/bin/env python3
"""Stage a national county roll-up of health-based drinking-water violations
from EPA's Safe Drinking Water Information System (SDWIS), as served through
ECHO's quarterly national download.

ONE bulk download, not thousands of queries. https://echo.epa.gov/tools/data-downloads
("Drinking Water Data Downloads") publishes the whole of SDWIS as it stands in
ECHO:

  * `SDWA_latest_downloads.zip` — the "SDWIS Dataset", 558,010,511 bytes,
    Last-Modified Tue 14 Oct 2026 01:15:30 GMT, 11 CSVs totalling 5.15 GB
    uncompressed. Refreshed quarterly; ECHO's own About-the-Data refresh table
    states the SDWIS pull that built this copy ran **2026-10-07**, next
    2027-01-13. Every CSV in it carries ONE snapshot, `SUBMISSIONYEARQUARTER =
    2026Q3` (confirmed by counting distinct values over all 15,550,611
    violation rows, all 434,757 system rows and all 579,080 geographic-area
    rows — there is no second quarter to deduplicate away).
  * `SDWA_system_search_download.zip` — the "Drinking Water System Search
    Dataset", 34,972,222 bytes, one 219 MB CSV, same page and same quarterly
    SDWIS refresh. Used for exactly ONE column, `SERIOUS_VIOLATOR`
    (ECHO's "Enforcement Priority" flag), which the bulk SDWIS dataset does
    not carry. Its PWSID universe is identical to the bulk file's — 434,757
    rows, 434,757 distinct PWSIDs, 49,342 of them active CWS, every one with
    SERIOUS_VIOLATOR populated — so that column has no coverage hole.

The two zips are fetched once into download/sdwis/ and never re-fetched. The
4.1 GB violations CSV is **streamed out of the zip** (`zipfile.open`, row by
row through `csv.DictReader`) — it is never extracted and never loaded. The
per-system aggregates the three big scans produce are cached as small JSON
under download/sdwis/cache/, keyed by the window, so a re-run reads disk.

## Universe

Active community water systems: `PWS_TYPE_CODE = CWS` and
`PWS_ACTIVITY_CODE = A` in SDWA_PUB_WATER_SYSTEMS.csv — 49,342 systems of the
434,757 rows in the file (the rest are non-community systems, which serve
campgrounds, schools and offices rather than residents, and inactive systems).

## Window

Health-based violations (`IS_HEALTH_BASED_IND = Y`: MCL, MRDL and treatment
technique) whose **compliance period begins** (`COMPL_PER_BEGIN_DATE`) on or
after 2023-01-01 and on or before 2026-12-09 — the last three full calendar
years plus the current year to date. Every health-based row in the file
carries a COMPL_PER_BEGIN_DATE (0 missing of 566,840 distinct health-based
violations), so nothing is dropped for want of a date.

`COMPL_PER_BEGIN_DATE` and not `NON_COMPL_PER_BEGIN_DATE`: the brief asks for
a compliance period, and the two differ in this file.

The violations CSV is denormalised by enforcement action — one row per
violation × enforcement action — so violations are counted over DISTINCT
(PWSID, VIOLATION_ID) pairs, never over rows. Counting rows would have
inflated the national total roughly 3×.

## County attribution — an intersects join, stated as such

SDWA_GEOGRAPHIC_AREAS.csv names the counties a system serves: rows with
`AREA_TYPE_CODE = CN`, one per county. A system serving several counties gets
a row for each, and this script attributes the system — and therefore its
whole `POPULATION_SERVED_COUNT` — to EVERY county it names. That is an
intersects join, exactly like a point-in-many-polygons rollup: 48,603 systems
touch one county, 176 touch two or more (max 11). So `population_served`
summed over counties exceeds the national population, and is the right number
per county and the wrong number as a national total.

GEOID comes from a FIPS join, not a name match. Every CN row carries
`ANSI_ENTITY_CODE`, the 3-digit county code (`STATE_SERVED` is blank on all
412,350 of them, so the state has to come from elsewhere). The state is tried
in three spellings — the PWSID's own 2-character prefix, the system's
`STATE_CODE`, its `PRIMACY_AGENCY_CODE` — each mapped to a 2-digit ANSI state
code through SDWA_REF_ANSI_AREAS.csv's own postal→ANSI pairs (57 postal codes,
no postal code maps to two ANSI states). A candidate is accepted when
(ANSI state, entity) exists in SDWA_REF_ANSI_AREAS **and** that row's
ANSI_NAME folds equal to the row's own COUNTY_SERVED — 48,694 of 49,273 CN
rows resolve that way, a further 387 on the code alone (COUNTY_SERVED blank or
spelled differently), 192 do not resolve at all:
  * 90 are American Samoa, Guam, the Northern Marianas and the US Virgin
    Islands — real counties in SDWIS, absent from counties.geojson, out of
    scope here rather than unmatched;
  * 102 are tribal and EPA-direct-implementation systems whose CN row carries
    a blank COUNTY_SERVED and an ANSI_ENTITY_CODE that is not a valid county
    code in any of its candidate states (Navajo Nation, EPA Regions 6/9/10,
    and two rows coded to Nevada's abolished Ormsby County 32025). Left
    unresolved on purpose: there is no county name to match and no honest
    guess to make.

SDWA_REF_ANSI_AREAS turns out to be on the SAME county vintage as
counties.geojson — the 8 legacy Connecticut counties (09001..09015), not the
2022 planning regions, and Valdez-Cordova 02261 — so the join needs no vintage
bridge, only three renames the reference file has not caught up with:
02270→02158 (Wade Hampton → Kusilvak), 46113→46102 (Shannon → Oglala Lakota)
and 51515→51019 (Bedford city VA, a town inside Bedford County since 2013).

563 active CWS have no CN row in SDWA_GEOGRAPHIC_AREAS at all. Most are
reported, not patched: their city or ZIP rows would need a second, weaker
matcher to place them (118 are EPA Region 8 tribal systems, 77 the US Virgin
Islands, 76 Region 9, 73 Region 6, 42 Navajo Nation, 35 the Northern
Marianas).

**Virginia is the one exception, and it is a deliberate one.** Virginia's
SDWIS county coding never uses an independent-city entity code — zero of the
1,005 CN rows for Virginia's active community water systems carry a code ≥ 500
— so all 38 of Virginia's independent cities would read BLANK, i.e. "no
community water system on record", for Norfolk, Richmond city, Virginia Beach
and Newport News. That is simply false, and it is 2.77 million people.

The recovery is Virginia's own PWSID convention: `VA` + one region digit +
the **3-digit county/city FIPS code** + 3 digits (VA3710100 = NORFOLK, CITY OF
→ 51710; VA3810900 = VIRGINIA BEACH → 51810; VA6059501 = FAIRFAX COUNTY WATER
AUTHORITY → 51059). It is validated here against the 1,005 Virginia CN rows
that DO exist: for 1,002 of them (99.7%) the PWSID's own code is one of the
counties the row set names. The three that disagree are a system registered in
Roanoke County serving Botetourt, and two carrying codes for independent
cities that have since reverted to towns.

So: for a Virginia system with NO county row, the county is taken from its
PWSID, which recovers 50 of the 51 such systems. The fallback is
state-scoped, applies ONLY where SDWA_GEOGRAPHIC_AREAS says nothing, and never
overrides or adds to the source's own county coding. It is counted separately
in the run report so it can be reviewed as the inference it is.

## Blank is not zero — the rule applied to each column

A county with **no active community water system on record** is BLANK on every
column. Not zero: the households there are on private wells, which SDWIS
cannot see, or their systems were never reported. 3,164 of the 3,220 GEOIDs in
counties.geojson have at least one; 56 are blank.

Inside the universe of counties that DO have a system, the violations file is
a complete national enumeration of the 2026Q3 snapshot, so an absent violation
is a real, computed zero:
  * `cws_count`, `population_served` — the counts themselves; blank only when
    the county has no system.
  * `systems_with_health_violations`, `health_violations`,
    `unresolved_health_violations`, `population_on_violating_systems`,
    `share_systems_with_health_violations_pct` — 0 where the county's systems
    were cited for nothing in the window.
  * `share_population_on_violating_systems_pct` — 0 likewise, but BLANK when
    the county's systems report a combined population served of 0 (no
    denominator to divide by; 2 counties).
  * `lead_action_level_exceedances` — 0 only when at least one of the county's
    systems reported a lead 90th-percentile result (CONTAMINANT_CODE PB90) in
    the window, and none of those results exceeded the 15 ppb action level.
    When NONE of its systems reported a PB90 sample in the window the column
    is BLANK: nothing was measured there, which is not the same as nothing was
    found. (All 900,486 PB90 rows are in mg/L; the action level is 0.015 mg/L.
    Results are deduplicated on (PWSID, SAMPLE_ID, SAR_ID).)
  * `systems_with_serious_violator_status` — 0 where none of the county's
    systems carries ECHO's Enforcement Priority flag. Never blank inside the
    universe: the system-search file covers every active CWS.

## Direction of the measures

Everything that counts a violation, an exceedance or a flagged system is
`lower_better`, and so is every share. `cws_count` and `population_served` are
`higher_better` — they are the denominators, and more residents on a
monitored, regulated public system is the better state of the world than the
same residents on unmonitored private wells (the very households SDWIS cannot
see). They are context, not harm, and the colour ramp should not read "big
counties are bad".

## Sanity check against EPA's own published numbers

Two of the columns here can be checked against figures EPA computes itself, in
the companion system-search file, over its own windows:

  * ECHO's `HEALTH_FLAG` ("Health-Based Violations": violations of an MCL, an
    MRDL or a treatment technique, counted for the latest official quarter
    plus anything newly reported since) flags **2,737 active CWS, 5.5%**.
    Rolling this script's own `unresolved_health_violations` up nationally
    gives **2,471 systems, 5.0%** — the residual being unresolved violations
    whose compliance period began before 2023, which ECHO's current-status
    flag still catches and this window does not. The two agree.
  * The cited-anytime figure is necessarily much larger — **9,494 systems,
    19.2%**, and 12.3% of the population served — because it counts the
    roughly three in four health-based violations in the window that were
    cited and then resolved. That is the number this dataset is about, and it
    is not comparable to ECHO's current-status flag.
  * ECHO defines a lead action level exceedance as "the count of occurrences
    when 90th percentile sample concentrations of lead exceeded the lead
    action level of 0.015 mg/L", which is this script's rule verbatim. ECHO's
    `PB_ALE` over five years: 1,889 occurrences at 1,454 systems. This
    script's over the four-year window: 1,145 at 909 systems.

Nothing is pushed here.
"""
import csv
import datetime
import json
import os
import re
import time
import unicodedata
import urllib.request
import zipfile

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
CACHE = os.path.join(HERE, "sdwis")
AGG = os.path.join(CACHE, "cache")
NATL_MAP = f"{REPO_ROOT}"
COUNTIES_GEOJSON = f"{NATL_MAP}/public/datasets/geographic/counties.geojson"
DEST = f"{STAGING_ROOT}/wave6/drinking-water-county/library/datasets/drinking-water-county"
OUT_CSV = "sdwis-violations-county.csv"

# Browser-like UA with a contact, same shape the other fetchers in this folder use.
UA = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0 Safari/537.36 "
        "BLO-National-Map/1.0 (library ingest; nick@claimant.us)"
    )
}
PAUSE = 1.0  # seconds between requests

DOWNLOADS = "https://echo.epa.gov/tools/data-downloads"
SDWIS_ZIP_URL = "https://echo.epa.gov/files/echodownloads/SDWA_latest_downloads.zip"
SEARCH_ZIP_URL = "https://echo.epa.gov/files/echodownloads/SDWA_system_search_download.zip"
SDWIS_ZIP = os.path.join(CACHE, "SDWA_latest_downloads.zip")
SEARCH_ZIP = os.path.join(CACHE, "SDWA_system_search_download.zip")

# The window, stated as exact dates (see docstring).
WINDOW_FROM = datetime.date(2023, 1, 1)
WINDOW_TO = datetime.date(2026, 12, 9)
FETCHED = "2026-12-09"
SDWIS_REFRESH = "2026-10-07"  # ECHO's About-the-Data refresh table
ZIP_BUILT = "2026-10-14"  # Last-Modified on SDWA_latest_downloads.zip

LEAD_ACTION_LEVEL_MGL = 0.015  # 15 ppb

# Reference-file county codes that counties.geojson spells differently.
GEOID_ALIASES = {
    "02270": "02158",  # Wade Hampton Census Area → Kusilvak
    "46113": "46102",  # Shannon County SD → Oglala Lakota
    "51515": "51019",  # Bedford city VA → Bedford County (town since 2013)
    # Nevada codes two systems to Ormsby County (32025), consolidated with
    # Carson City in 1969 — confirmed by reading them: CARSON CITY PUBLIC
    # WORKS (59,000 served) and TERRACE GARDEN APARTMENTS, both Carson City.
    "32025": "32510",
}

CSV_FIELD_LIMIT = 10_000_000


def download(url, path, tries=4):
    """Fetch once into the on-disk cache. Exponential backoff, ≥1 s pause."""
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return path
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".part"
    for n in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=600) as r, open(tmp, "wb") as fh:
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    fh.write(chunk)
            os.replace(tmp, path)
            time.sleep(PAUSE)
            return path
        except Exception:
            if os.path.exists(tmp):
                os.remove(tmp)
            if n == tries - 1:
                raise
            time.sleep(2 ** n + PAUSE)


def rows_of(zip_path, member):
    """Stream one CSV member of a zip through DictReader. Never extracts."""
    csv.field_size_limit(CSV_FIELD_LIMIT)
    with zipfile.ZipFile(zip_path) as z, z.open(member) as f:
        import io

        yield from csv.DictReader(io.TextIOWrapper(f, encoding="utf-8", errors="replace", newline=""))


def cached(stub, build):
    """Memoise an expensive scan's small result as JSON under sdwis/cache/."""
    os.makedirs(AGG, exist_ok=True)
    path = os.path.join(AGG, f"{stub}.json")
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return json.load(open(path))
    value = build()
    with open(path, "w") as fh:
        json.dump(value, fh)
    return value


def mdy(value):
    """MM/DD/YYYY → date, or None."""
    text = (value or "").strip()
    if not text:
        return None
    try:
        month, day, year = text.split("/")
        return datetime.date(int(year), int(month), int(day))
    except Exception:
        return None


SUFFIXES = [
    "city and borough",
    "census area",
    "borough",
    "municipality",
    "municipio",
    "parish",
    "county",
    "city",
    "town",
]


def fold(name):
    """Accent-, case-, period- and suffix-insensitive compare key, for the one
    place a name is used: confirming that a (state, entity) FIPS pair really is
    the county the row says it serves."""
    text = unicodedata.normalize("NFKD", name or "")
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = text.replace(".", "").replace("-", " ").lower()
    text = re.sub(r"\bsaint\b", "st", text)
    text = " ".join(text.split())
    for suffix in SUFFIXES:
        if text.endswith(" " + suffix):
            text = text[: -(len(suffix) + 1)]
            break
    return text


# --- the five reads -------------------------------------------------------


def read_counties():
    features = json.load(open(COUNTIES_GEOJSON))["features"]
    return {f["properties"]["GEOID"]: f["properties"] for f in features}


def read_ansi():
    """(ANSI state, entity) → name, plus postal → ANSI state."""
    by_pair, postal = {}, {}
    for row in rows_of(SDWIS_ZIP, "SDWA_REF_ANSI_AREAS.csv"):
        state, entity = row["ANSI_STATE_CODE"], row["ANSI_ENTITY_CODE"]
        by_pair[(state, entity)] = row["ANSI_NAME"]
        postal.setdefault(row["STATE_CODE"], state)
    return by_pair, postal


def read_systems():
    """PWSID → {pop, state_code, primacy} for ACTIVE COMMUNITY water systems."""
    def build():
        systems = {}
        for row in rows_of(SDWIS_ZIP, "SDWA_PUB_WATER_SYSTEMS.csv"):
            if row["PWS_TYPE_CODE"] != "CWS" or row["PWS_ACTIVITY_CODE"] != "A":
                continue
            try:
                pop = int(row["POPULATION_SERVED_COUNT"] or 0)
            except ValueError:
                pop = 0
            systems[row["PWSID"]] = {
                "pop": pop,
                "state": row["STATE_CODE"].strip(),
                "primacy": row["PRIMACY_AGENCY_CODE"].strip(),
            }
        return systems

    return cached("active_cws", build)


def read_counties_served(systems, ansi_pairs, postal_to_ansi, counties):
    """PWSID → [GEOID]. The intersects join described in the docstring."""
    def build():
        served, report = {}, {"name_checked": 0, "code_only": 0, "renamed": 0, "out_of_scope": {}, "unresolved": {}}
        for row in rows_of(SDWIS_ZIP, "SDWA_GEOGRAPHIC_AREAS.csv"):
            if row["AREA_TYPE_CODE"] != "CN":
                continue
            pwsid = row["PWSID"]
            system = systems.get(pwsid)
            if not system:
                continue
            entity = row["ANSI_ENTITY_CODE"].strip().zfill(3)
            county_served = row["COUNTY_SERVED"].strip()
            candidates = []
            for spelling in (pwsid[:2], system["state"], system["primacy"]):
                code = postal_to_ansi.get(spelling)
                if code and code not in candidates:
                    candidates.append(code)
            hit, how = None, None
            for code in candidates:
                name = ansi_pairs.get((code, entity))
                if name and fold(name) == fold(county_served):
                    hit, how = code + entity, "name_checked"
                    break
            if not hit:
                for code in candidates:
                    if (code, entity) in ansi_pairs:
                        hit, how = code + entity, "code_only"
                        break
            if not hit:
                # A county code the reference file itself no longer carries,
                # because the county was renamed or consolidated away. Only
                # the hand-checked GEOID_ALIASES entries qualify.
                for code in candidates:
                    alias = GEOID_ALIASES.get(code + entity)
                    if alias and alias in counties:
                        hit, how = code + entity, "renamed"
                        break
            if not hit:
                key = f"{pwsid[:2]}/{system['state']}/{system['primacy']}/{entity}/{county_served}"
                report["unresolved"][key] = report["unresolved"].get(key, 0) + 1
                continue
            geoid = GEOID_ALIASES.get(hit, hit)
            if geoid not in counties:
                report["out_of_scope"][hit] = report["out_of_scope"].get(hit, 0) + 1
                continue
            report[how] += 1
            served.setdefault(pwsid, [])
            if geoid not in served[pwsid]:
                served[pwsid].append(geoid)
        # Virginia's independent cities: a narrow, state-scoped, validated
        # fallback for systems with NO county row at all (see docstring).
        report["va_pwsid_fallback"] = 0
        report["va_pwsid_unresolved"] = []
        for pwsid in systems:
            if not pwsid.startswith("VA") or pwsid in served:
                continue
            entity = pwsid[3:6]
            geoid = GEOID_ALIASES.get("51" + entity, "51" + entity)
            if ("51", entity) in ansi_pairs and geoid in counties:
                served[pwsid] = [geoid]
                report["va_pwsid_fallback"] += 1
            else:
                report["va_pwsid_unresolved"].append(pwsid)
        for pwsid in served:
            served[pwsid].sort()
        return {"served": served, "report": report}

    return cached("counties_served", build)


def read_violations(systems):
    """PWSID → {violations, unresolved} over the window. One pass of 4.1 GB."""
    def build():
        seen, status_of, conflicts = set(), {}, set()
        rows = 0
        for row in rows_of(SDWIS_ZIP, "SDWA_VIOLATIONS_ENFORCEMENT.csv"):
            rows += 1
            if row["IS_HEALTH_BASED_IND"] != "Y":
                continue
            pwsid = row["PWSID"]
            if pwsid not in systems:
                continue
            begin = mdy(row["COMPL_PER_BEGIN_DATE"])
            if begin is None or not (WINDOW_FROM <= begin <= WINDOW_TO):
                continue
            key = (pwsid, row["VIOLATION_ID"])
            seen.add(key)
            status = row["VIOLATION_STATUS"].strip()
            # Rows of one violation should share its status (the file is
            # denormalised by enforcement action, not by status). Keep the
            # first seen and COUNT any disagreement rather than silently
            # picking one.
            if key in status_of:
                if status_of[key] != status:
                    conflicts.add(key)
            else:
                status_of[key] = status
        per_system = {}
        for (pwsid, _vid), status in status_of.items():
            bucket = per_system.setdefault(pwsid, {"violations": 0, "unresolved": 0})
            bucket["violations"] += 1
            if status not in ("Resolved", "Archived"):
                bucket["unresolved"] += 1
        return {
            "per_system": per_system,
            "rows_scanned": rows,
            "distinct_violations": len(seen),
            "status_conflicts": len(conflicts),
        }

    return cached("health_violations_window", build)


def read_lead(systems):
    """PWSID → {sampled, exceedances} for lead 90th-percentile results."""
    def build():
        sampled, exceed = {}, {}
        seen = set()
        for row in rows_of(SDWIS_ZIP, "SDWA_LCR_SAMPLES.csv"):
            if row["CONTAMINANT_CODE"] != "PB90":
                continue
            pwsid = row["PWSID"]
            if pwsid not in systems:
                continue
            end = mdy(row["SAMPLING_END_DATE"])
            if end is None or not (WINDOW_FROM <= end <= WINDOW_TO):
                continue
            key = (pwsid, row["SAMPLE_ID"], row["SAR_ID"])
            if key in seen:
                continue
            seen.add(key)
            sampled[pwsid] = sampled.get(pwsid, 0) + 1
            unit = (row["UNIT_OF_MEASURE"] or "").strip().lower()
            try:
                value = float(row["SAMPLE_MEASURE"])
            except (TypeError, ValueError):
                continue
            if unit in ("mg/l", ""):
                mgl = value
            elif unit in ("ug/l", "ppb"):
                mgl = value / 1000.0
            else:
                continue  # an unknown unit is not silently rescaled
            if mgl > LEAD_ACTION_LEVEL_MGL:
                exceed[pwsid] = exceed.get(pwsid, 0) + 1
        return {"sampled": sampled, "exceedances": exceed}

    return cached("lead_window", build)


def read_serious(systems):
    """PWSID → True when ECHO flags the system an Enforcement Priority."""
    def build():
        flagged = []
        covered = 0
        for row in rows_of(SEARCH_ZIP, "SDWA_SYSTEM_SEARCH.csv"):
            pwsid = row["PWSID"]
            if pwsid not in systems:
                continue
            covered += 1
            if (row.get("SERIOUS_VIOLATOR") or "").strip().lower() in ("yes", "y"):
                flagged.append(pwsid)
        return {"flagged": sorted(flagged), "covered": covered}

    return cached("serious_violator", build)


FIELDS = [
    "GEOID",
    "county_name",
    "state",
    "cws_count",
    "population_served",
    "systems_with_health_violations",
    "share_systems_with_health_violations_pct",
    "population_on_violating_systems",
    "share_population_on_violating_systems_pct",
    "health_violations",
    "unresolved_health_violations",
    "lead_action_level_exceedances",
    "systems_with_serious_violator_status",
]


def main():
    os.makedirs(CACHE, exist_ok=True)
    download(SDWIS_ZIP_URL, SDWIS_ZIP)
    download(SEARCH_ZIP_URL, SEARCH_ZIP)

    counties = read_counties()
    ansi_pairs, postal_to_ansi = read_ansi()
    ansi_to_postal = {v: k for k, v in postal_to_ansi.items()}
    systems = read_systems()
    join = read_counties_served(systems, ansi_pairs, postal_to_ansi, counties)
    served, join_report = join["served"], join["report"]
    violations = read_violations(systems)
    lead = read_lead(systems)
    serious = read_serious(systems)
    serious_set = set(serious["flagged"])
    viol_per_system = violations["per_system"]
    lead_sampled, lead_exceed = lead["sampled"], lead["exceedances"]

    # --- fold the systems into counties ----------------------------------
    blank = ""
    agg = {}
    for pwsid, geoids in served.items():
        system = systems[pwsid]
        pop = system["pop"]
        viol = viol_per_system.get(pwsid)
        for geoid in geoids:
            bucket = agg.setdefault(
                geoid,
                {
                    "cws": 0,
                    "pop": 0,
                    "sys_viol": 0,
                    "pop_viol": 0,
                    "viol": 0,
                    "unresolved": 0,
                    "lead_sampled": 0,
                    "lead_exceed": 0,
                    "serious": 0,
                },
            )
            bucket["cws"] += 1
            bucket["pop"] += pop
            if viol and viol["violations"]:
                bucket["sys_viol"] += 1
                bucket["pop_viol"] += pop
                bucket["viol"] += viol["violations"]
                bucket["unresolved"] += viol["unresolved"]
            bucket["lead_sampled"] += lead_sampled.get(pwsid, 0)
            bucket["lead_exceed"] += lead_exceed.get(pwsid, 0)
            if pwsid in serious_set:
                bucket["serious"] += 1

    rows = []
    for geoid in sorted(counties):
        props = counties[geoid]
        state = ansi_to_postal.get(geoid[:2], "")
        bucket = agg.get(geoid)
        if not bucket:
            # No active community water system on record: BLANK, not zero.
            rows.append(
                {
                    "GEOID": geoid,
                    "county_name": props["NAME"],
                    "state": state,
                    **{f: blank for f in FIELDS[3:]},
                }
            )
            continue
        cws, pop = bucket["cws"], bucket["pop"]
        share_systems = round(bucket["sys_viol"] / cws * 100, 2)
        share_pop = round(bucket["pop_viol"] / pop * 100, 2) if pop > 0 else blank
        rows.append(
            {
                "GEOID": geoid,
                "county_name": props["NAME"],
                "state": state,
                "cws_count": cws,
                "population_served": pop,
                "systems_with_health_violations": bucket["sys_viol"],
                "share_systems_with_health_violations_pct": share_systems,
                "population_on_violating_systems": bucket["pop_viol"],
                "share_population_on_violating_systems_pct": share_pop,
                "health_violations": bucket["viol"],
                "unresolved_health_violations": bucket["unresolved"],
                # BLANK when nothing was measured; 0 only when something was.
                "lead_action_level_exceedances": bucket["lead_exceed"] if bucket["lead_sampled"] else blank,
                "systems_with_serious_violator_status": bucket["serious"],
            }
        )

    os.makedirs(DEST, exist_ok=True)
    with open(os.path.join(DEST, OUT_CSV), "w", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)

    # --- report -----------------------------------------------------------
    with_cws = [r for r in rows if r["cws_count"] != blank]
    national_pop = sum(s["pop"] for s in systems.values())
    violating_systems = {p for p, v in viol_per_system.items() if v["violations"]}
    national_pop_viol = sum(systems[p]["pop"] for p in violating_systems)
    print(f"wrote {len(rows):,} county rows → {os.path.join(DEST, OUT_CSV)}")
    print()
    print(f"download     {SDWIS_ZIP_URL}")
    print(f"             {os.path.getsize(SDWIS_ZIP):,} bytes, built {ZIP_BUILT}, SDWIS refresh {SDWIS_REFRESH}")
    print(f"             {SEARCH_ZIP_URL} ({os.path.getsize(SEARCH_ZIP):,} bytes)")
    print(f"window       {WINDOW_FROM} .. {WINDOW_TO} (compliance period begins)")
    print(f"universe     {len(systems):,} active community water systems; {national_pop:,} population served (sums over systems)")
    print(f"violations   {violations['rows_scanned']:,} rows scanned; {violations['distinct_violations']:,} distinct health-based violations in window")
    print(f"             {len(violating_systems):,} systems cited ({len(violating_systems)/len(systems)*100:.1f}% of active CWS)")
    print(f"             national share of population on a cited system: {national_pop_viol/national_pop*100:.1f}%")
    print(f"join         {join_report['name_checked']:,} CN rows resolved name-checked, {join_report['code_only']:,} on the FIPS code alone, {join_report['renamed']:,} via a hand-checked rename")
    print(f"             {sum(join_report['out_of_scope'].values()):,} rows in territories outside counties.geojson: {join_report['out_of_scope']}")
    print(f"             {sum(join_report['unresolved'].values()):,} rows unresolved ({len(join_report['unresolved'])} distinct keys)")
    print(f"             {join_report['va_pwsid_fallback']:,} Virginia systems placed by the PWSID FIPS fallback ({len(join_report['va_pwsid_unresolved'])} left)")
    print(f"             {len(systems) - len(served):,} active CWS placed in no county at all")
    print(f"counties     {len(with_cws):,} with at least one CWS; {len(rows) - len(with_cws):,} BLANK (no system on record)")
    print(f"lead         {len(lead_sampled):,} systems reported a PB90 result in window; {len(lead_exceed):,} over {LEAD_ACTION_LEVEL_MGL} mg/L")
    print(f"serious      {len(serious_set):,} active CWS flagged Enforcement Priority ({serious['covered']:,} of {len(systems):,} covered)")
    print()
    for key, label in (
        ("share_population_on_violating_systems_pct", "share of population on cited systems"),
        ("share_systems_with_health_violations_pct", "share of systems cited"),
    ):
        ranked = sorted((r for r in with_cws if r[key] != blank), key=lambda r: -r[key])[:5]
        print(f"top 5 counties by {label}:")
        for r in ranked:
            print(f"  {r['county_name']}, {r['state']} ({r['GEOID']}): {r[key]}  [{r['cws_count']} systems, {r['population_served']:,} served]")
        print()
    unresolved_path = os.path.join(AGG, "unresolved_county_rows.json")
    json.dump(join_report["unresolved"], open(unresolved_path, "w"), indent=2, sort_keys=True)
    print(f"unresolved county rows written to {unresolved_path}")


if __name__ == "__main__":
    main()
