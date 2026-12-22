#!/usr/bin/env python3
"""Stage NCES Common Core of Data (CCD) public schools and enrollment, by
county, as a library dataset: how many public schools a county has and
what share of their students are Black.

Source: NCES CCD Public School Universe Survey, school year 2024-25 (the
most recent year with BOTH a Directory and a Membership file released as of
2026-12-09 — https://nces.ed.gov/ccd/files.asp, confirmed via its own
`datatables/api/File` JSON endpoint, since the files.asp page itself is an
Angular app with no file links in its static HTML):

  * Directory   (ccd_sch_029): one row per school — status, type, charter.
    https://nces.ed.gov/ccd/Data/zip/ccd_sch_029_2425_w_1a_073025.zip
  * Membership  (ccd_sch_052): one row per school x grade x race x sex x
    category, ~29M rows, 192 MB zipped / 2.3 GB unzipped — streamed from
    inside the zip, NEVER extracted or loaded whole.
    https://nces.ed.gov/ccd/Data/zip/ccd_sch_052_2425_l_1a_073025.zip
  * Staff       (ccd_sch_059): one row per school, FTE teachers.
    https://nces.ed.gov/ccd/Data/zip/ccd_sch_059_2425_l_1a_073025.zip
  * EDGE school geocode (NCESSCH -> county FIPS): the Directory file carries
    no county column in this vintage (confirmed by reading its header —
    the brief's expectation of a `CNTY` column on ccd_sch_029 does not hold
    for 2024-25). NCES's own county assignment for CCD schools lives in the
    separate EDGE geocode product instead.
    https://nces.ed.gov/programs/edge/data/EDGE_GEOCODE_PUBLICSCH_2425.zip

A School Characteristics file (ccd_sch_129) is also released for 2024-25,
but it carries no Title I field in this vintage either (SHARED_TIME,
NSLP_STATUS, VIRTUAL only — checked against 2023-24's file too, same three
columns) — NCES has dropped TITLEI_STATUS from the school-characteristics
file. `title_i_schools` / `title_i_share_pct` are therefore NOT in this
dataset; see knownGaps in the dataset manifest.

Membership row grain (checked directly against the file, not assumed from
the brief): CCD ships several TOTAL_INDICATOR categories per school, because
states report at different levels of detail and NCES backfills the rest.
The two used here are NCES's own DERIVED, cross-state-comparable totals
(not a sum of the raw per-grade rows, which would double NCES's own
donor-ratio imputations for states that report thinner categories):

  * "Derived - Education Unit Total minus Adult Education Count"
    one row per school, GRADE/RACE_ETHNICITY/SEX all "No Category Codes" —
    total K-12 students, adult-education enrollees excluded. This is
    `students`.
  * "Derived - Subtotal by Race/Ethnicity and Sex minus Adult Education
    Count" — one row per school x race x sex (GRADE collapsed), adult
    education excluded. Summed over sex for each race of interest.

CT caveat: the EDGE geocode file's CNTY column carries Connecticut's 9
post-2022 planning regions (09110-09190), not the 8 legacy counties
`public/datasets/geographic/counties.geojson` (cb_2017) uses. The two do
not nest cleanly (a planning region can draw towns that used to sit in
different legacy counties), and nothing in this file carries the town
needed to remap correctly — CCD's own MCITY is a postal city, not the
legal CT town. Per the brief's own fallback: Connecticut's 8 counties are
left BLANK here on every column, rather than guessed. Every other state is
unaffected.

Cleaning:
* A school counts toward `public_schools` when its Directory SY_STATUS_TEXT
  is Open, New, or Reopened (NCES's own "operational this year" set) —
  Closed / Inactive / Future / "Changed Boundary/Agency" / Added schools are
  excluded, matching "keep ALL operational public schools" in the brief.
* `regular_schools` is the same operational set restricted to
  SCH_TYPE_TEXT == "Regular School"; `charter_schools` to CHARTER_TEXT ==
  "Yes" (CHARTER_TEXT also takes "No" and "Not applicable" — e.g. special
  education / CTE schools where the field does not apply).
* A county with zero operational schools is 0 on every COUNT column and
  BLANK on every PERCENTAGE/RATIO column (a share or a ratio of nothing is
  not zero) — see the brief's blank-vs-zero rule.
* `black_share_of_enrollment_pct` / `white_share_pct` / `hispanic_share_pct`
  are BLANK whenever the county's `students` < 100 (small-sample floor, same
  shape as the ACS housing script's `black_households < 50` rule) — not just
  when `students` is 0.
* `students_per_teacher` is BLANK when `fte_teachers` is 0 or missing (a
  school with no reported FTE contributes nothing to the county's teacher
  sum rather than a false zero; a county whose sum is still 0 blanks the
  ratio rather than reporting infinity-shaped data).
* GEOID is the school's 5-digit county FIPS from the EDGE geocode file,
  already zero-padded; schools with no geocode match, or whose county FIPS
  is not one of the 3,220 GEOIDs in counties.geojson (every Connecticut
  school, by construction — see the CT caveat), are excluded from the
  county rollup and counted separately in the run's own report.
* Race is as the school reported it to CCD ("Black or African American",
  "White", "Hispanic/Latino" are CCD's own category labels) and a residual
  share of students nationally is reported in categories not summed here
  ("Two or more races", "Not specified") — see knownGaps.
* A handful of the derived rows (3,592 of 1.59M, checked directly) carry a
  blank STUDENT_COUNT — DMS_FLAG "Missing", "Suppressed" or "Not reported" —
  and are added as 0 rather than dropped, a small undercount against the
  alternative of dropping the school's race breakdown entirely.

Report-only sanity check: the script's own national Black-share-of-
enrollment figure, printed at the end, sums only the counties actually
written to the CSV — so it excludes Connecticut's ~500K students along with
everything else about Connecticut (see the CT caveat above).

Nothing is pushed here. Downloads are cached on disk under ./ccd/ next to
this script and never re-fetched once present and non-empty.
"""
import csv
import io
import json
import os
import subprocess
import sys
import time
import urllib.error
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
CACHE_DIR = os.path.join(HERE, "ccd")
DEST = (
    f"{STAGING_ROOT}/wave6/public-schools-county/"
    "library/datasets/public-schools-county"
)
COUNTIES_GEOJSON = (
    f"{REPO_ROOT}/public/datasets/geographic/counties.geojson"
)
UA = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 "
        "(KHTML, like Gecko) BLO-National-Map/1.0 (library ingest; contact nick@claimant.us)"
    )
}
SCHOOL_YEAR = "2024-2025"

FILES = {
    "directory": "https://nces.ed.gov/ccd/Data/zip/ccd_sch_029_2425_w_1a_073025.zip",
    "membership": "https://nces.ed.gov/ccd/Data/zip/ccd_sch_052_2425_l_1a_073025.zip",
    "staff": "https://nces.ed.gov/ccd/Data/zip/ccd_sch_059_2425_l_1a_073025.zip",
    "geocode": "https://nces.ed.gov/programs/edge/data/EDGE_GEOCODE_PUBLICSCH_2425.zip",
}

OPERATIONAL_STATUSES = {"Open", "New", "Reopened"}

# Derived, cross-state-comparable TOTAL_INDICATOR rows (see module docstring).
TI_TOTAL_EX_ADULT = "Derived - Education Unit Total minus Adult Education Count"
TI_RACE_SEX_EX_ADULT = "Derived - Subtotal by Race/Ethnicity and Sex minus Adult Education Count"

RACE_COLUMNS = {
    "Black or African American": "black_students",
    "White": "white_students",
    "Hispanic/Latino": "hispanic_students",
}

# 50 states + DC + Puerto Rico - matches counties.geojson's own coverage
# (confirmed directly: STATEFP 72 carries PR's 78 municipios).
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
STATE_FIPS_TO_NAME = {
    "01": "Alabama", "02": "Alaska", "04": "Arizona", "05": "Arkansas", "06": "California",
    "08": "Colorado", "09": "Connecticut", "10": "Delaware", "11": "District of Columbia",
    "12": "Florida", "13": "Georgia", "15": "Hawaii", "16": "Idaho", "17": "Illinois",
    "18": "Indiana", "19": "Iowa", "20": "Kansas", "21": "Kentucky", "22": "Louisiana",
    "23": "Maine", "24": "Maryland", "25": "Massachusetts", "26": "Michigan", "27": "Minnesota",
    "28": "Mississippi", "29": "Missouri", "30": "Montana", "31": "Nebraska", "32": "Nevada",
    "33": "New Hampshire", "34": "New Jersey", "35": "New Mexico", "36": "New York",
    "37": "North Carolina", "38": "North Dakota", "39": "Ohio", "40": "Oklahoma", "41": "Oregon",
    "42": "Pennsylvania", "44": "Rhode Island", "45": "South Carolina", "46": "South Dakota",
    "47": "Tennessee", "48": "Texas", "49": "Utah", "50": "Vermont", "51": "Virginia",
    "53": "Washington", "54": "West Virginia", "55": "Wisconsin", "56": "Wyoming",
    "72": "Puerto Rico",
}


def download_cached(url: str, name: str) -> str:
    """Download `url` to ./ccd/<name> once; reuse a non-empty cache hit forever."""
    os.makedirs(CACHE_DIR, exist_ok=True)
    path = os.path.join(CACHE_DIR, name)
    if os.path.exists(path) and os.path.getsize(path) > 0:
        print(f"  cached: {name} ({os.path.getsize(path):,} bytes)")
        return path
    tries = 4
    last_err = None
    for n in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=600) as r, open(path, "wb") as out:
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    out.write(chunk)
            break
        except Exception as e:  # noqa: BLE001
            last_err = e
            if os.path.exists(path):
                os.remove(path)
            if n == tries - 1:
                raise RuntimeError(f"download of {url} failed: {e}") from last_err
            time.sleep(2 ** n)
    time.sleep(0.5)  # polite pause between NCES requests
    print(f"  downloaded: {name} ({os.path.getsize(path):,} bytes)")
    return path


def member_matching(zip_path: str, suffix: str) -> str:
    """The one member of a zip whose name ends with `suffix` (case-insensitive).
    Listing names never touches decompression, so this works even for the
    Deflate64 members below that `zipfile.open()` itself cannot read."""
    names = zipfile.ZipFile(zip_path).namelist()
    (member,) = [n for n in names if n.lower().endswith(suffix.lower())]
    return member


def stream_zip_member(zip_path: str, member: str):
    """`member` inside `zip_path`, as a text-mode stream — piped straight out
    of the archive via the system `unzip`, never written to disk a second
    time. NCES's CCD zips (confirmed on the 2.3 GB membership file: `unzip
    -v` reports method "Def64N", i.e. Deflate64) use a compression method
    Python's own `zipfile` module cannot decompress at all
    (`NotImplementedError: That compression method is not supported`) —
    `unzip` has no such limit, so piping through it is not an optimization,
    it is the only way this reads at all. Returns (file object, Popen) —
    callers must close the file object, which also waits for the process."""
    proc = subprocess.Popen(
        ["unzip", "-p", zip_path, member],
        stdout=subprocess.PIPE,
    )
    return io.TextIOWrapper(proc.stdout, encoding="utf-8", newline=""), proc


def csv_in_zip(zip_path: str):
    """The one CSV member of a CCD zip, streamed via `stream_zip_member` —
    constant memory, one pass, no second multi-gigabyte copy left on disk."""
    member = member_matching(zip_path, ".csv")
    fh, _proc = stream_zip_member(zip_path, member)
    return fh


# Census LSAD code -> the suffix it adds to a bare NAME. "" means NAME is
# already the full legal name (DC) or the suffix is lowercase and follows
# the name with no comma (independent cities: "Virginia Beach city").
LSAD_SUFFIX = {
    "00": "",            # District of Columbia
    "03": " City and Borough",   # Alaska: Juneau, Sitka, Wrangell, Yakutat
    "04": " Borough",            # Alaska boroughs
    "05": " Census Area",        # Alaska census areas
    "06": " County",             # the standard case, ~3,007 of 3,220
    "12": " Municipality",       # Alaska: Anchorage, and similar
    "13": " Municipio",          # Puerto Rico, 78
    "15": " Parish",             # Louisiana, 64
    "25": " city",                # independent cities (lowercase, no comma)
}


def county_universe() -> dict[str, dict]:
    """GEOID -> {name, state} for every one of counties.geojson's 3,220
    features — the authoritative county universe and the only place county
    names/states come from (no second, possibly-drifted lookup file)."""
    with open(COUNTIES_GEOJSON, encoding="utf-8") as fh:
        gj = json.load(fh)
    out: dict[str, dict] = {}
    for f in gj["features"]:
        p = f["properties"]
        geoid = p["GEOID"]
        suffix = LSAD_SUFFIX.get(p["LSAD"], " County")
        out[geoid] = {
            "name": f"{p['NAME']}{suffix}",
            "state": STATE_FIPS_TO_NAME.get(p["STATEFP"], ""),
        }
    return out


# --- per-school reference tables (Directory, geocode, Staff) ----------------


def parse_directory(zip_path: str) -> dict[str, dict]:
    """NCESSCH -> {operational, regular, charter}. One row per school."""
    out: dict[str, dict] = {}
    with csv_in_zip(zip_path) as fh:
        for row in csv.DictReader(fh):
            out[row["NCESSCH"]] = {
                "operational": row["SY_STATUS_TEXT"] in OPERATIONAL_STATUSES,
                "regular": row["SCH_TYPE_TEXT"] == "Regular School",
                "charter": row["CHARTER_TEXT"] == "Yes",
            }
    return out


def parse_geocode(zip_path: str, geoids: set[str]) -> tuple[dict[str, str], int, int]:
    """NCESSCH -> 5-digit county GEOID, restricted to counties.geojson's own
    3,220 GEOIDs. Returns (map, matched_outside_ct, dropped_ct). The EDGE
    file is pipe-delimited with NO header row — see the module docstring for
    the fixed column layout this was confirmed against by hand."""
    out: dict[str, str] = {}
    dropped_ct = 0
    with zipfile.ZipFile(zip_path) as zf:
        (member,) = [n for n in zf.namelist() if n.upper().endswith(".TXT")]
        with io.TextIOWrapper(zf.open(member, "r"), encoding="utf-8", newline="") as fh:
            for line in fh:
                parts = line.rstrip("\n").split("|")
                if len(parts) < 11:
                    continue
                ncessch, cnty = parts[0], parts[9].strip()
                if cnty.startswith("09") and cnty not in geoids:
                    dropped_ct += 1
                    continue
                if cnty in geoids:
                    out[ncessch] = cnty
    return out, len(out), dropped_ct


def parse_staff(zip_path: str) -> dict[str, float]:
    """NCESSCH -> FTE teachers. Blank TEACHERS is skipped (missing, not 0)."""
    out: dict[str, float] = {}
    with csv_in_zip(zip_path) as fh:
        for row in csv.DictReader(fh):
            v = row["TEACHERS"].strip()
            if not v:
                continue
            try:
                out[row["NCESSCH"]] = float(v)
            except ValueError:
                continue
    return out


# --- membership (streamed, never loaded whole) ------------------------------


def stream_membership(zip_path: str) -> dict[str, dict]:
    """NCESSCH -> {students, black_students, white_students,
    hispanic_students}, from the two NCES-derived, cross-state-comparable
    TOTAL_INDICATOR rows (adult education excluded from both — see the
    module docstring). One pass over the 2.3 GB CSV, streamed from inside
    the zip; nothing here is ever materialized as a Python list of rows."""
    out: dict[str, dict] = {}
    n = 0
    with csv_in_zip(zip_path) as fh:
        for row in csv.DictReader(fh):
            n += 1
            if n % 5_000_000 == 0:
                print(f"    membership: {n:,} rows streamed")
            ti = row["TOTAL_INDICATOR"]
            if ti == TI_TOTAL_EX_ADULT:
                rec = out.setdefault(row["NCESSCH"], {})
                rec["students"] = rec.get("students", 0) + (int(row["STUDENT_COUNT"]) if row["STUDENT_COUNT"] else 0)
            elif ti == TI_RACE_SEX_EX_ADULT:
                col = RACE_COLUMNS.get(row["RACE_ETHNICITY"])
                if col is None:
                    continue
                rec = out.setdefault(row["NCESSCH"], {})
                rec[col] = rec.get(col, 0) + (int(row["STUDENT_COUNT"]) if row["STUDENT_COUNT"] else 0)
    print(f"    membership: {n:,} rows total")
    return out


# --- aggregation -------------------------------------------------------------


def main() -> None:
    print(f"School year: {SCHOOL_YEAR}")
    geoids = county_universe()
    print(f"County universe: {len(geoids):,} GEOIDs (counties.geojson)")

    print("Downloading/caching CCD files...")
    paths = {name: download_cached(url, os.path.basename(url)) for name, url in FILES.items()}

    print("Parsing Directory (school status/type/charter)...")
    directory = parse_directory(paths["directory"])
    print(f"  {len(directory):,} schools in directory")

    print("Parsing EDGE geocode (NCESSCH -> county GEOID)...")
    geocode, matched, dropped_ct = parse_geocode(paths["geocode"], geoids)
    print(f"  {matched:,} schools matched to a counties.geojson GEOID; {dropped_ct:,} dropped (Connecticut planning regions)")

    print("Parsing Staff (FTE teachers)...")
    staff = parse_staff(paths["staff"])
    print(f"  {len(staff):,} schools with a staff record")

    print("Streaming Membership (enrollment by race, this is the big one)...")
    membership = stream_membership(paths["membership"])
    print(f"  {len(membership):,} schools with an enrollment record")

    counties: dict[str, dict] = {
        geoid: {
            "public_schools": 0, "regular_schools": 0, "charter_schools": 0,
            "students": 0, "black_students": 0, "white_students": 0, "hispanic_students": 0,
            "fte_teachers": 0.0, "has_teacher_data": False,
        }
        for geoid in geoids
    }

    skipped_no_geo = 0
    skipped_not_operational = 0
    for ncessch, dirrec in directory.items():
        if not dirrec["operational"]:
            skipped_not_operational += 1
            continue
        geoid = geocode.get(ncessch)
        if geoid is None:
            skipped_no_geo += 1
            continue
        c = counties[geoid]
        c["public_schools"] += 1
        if dirrec["regular"]:
            c["regular_schools"] += 1
        if dirrec["charter"]:
            c["charter_schools"] += 1
        mem = membership.get(ncessch, {})
        c["students"] += mem.get("students", 0)
        c["black_students"] += mem.get("black_students", 0)
        c["white_students"] += mem.get("white_students", 0)
        c["hispanic_students"] += mem.get("hispanic_students", 0)
        fte = staff.get(ncessch)
        if fte is not None:
            c["fte_teachers"] += fte
            c["has_teacher_data"] = True

    print(f"  operational schools skipped (no county match, mostly Connecticut): {skipped_no_geo:,}")
    print(f"  schools skipped (not operational this year): {skipped_not_operational:,}")

    # --- write CSV -----------------------------------------------------------
    os.makedirs(DEST, exist_ok=True)
    columns = [
        "GEOID", "county_name", "state", "school_year", "public_schools", "regular_schools",
        "charter_schools", "students", "black_students", "black_share_of_enrollment_pct",
        "white_share_pct", "hispanic_share_pct", "fte_teachers", "students_per_teacher",
    ]
    rows_out = []
    with_schools = 0
    ct_blank = 0
    national_students = 0
    national_black = 0

    for geoid in sorted(geoids):
        c = counties[geoid]
        state_fips = geoid[:2]
        is_ct = state_fips == "09"
        county_name, state = geoids[geoid]["name"], geoids[geoid]["state"]
        if is_ct:
            ct_blank += 1
            rows_out.append({
                "GEOID": geoid, "county_name": county_name, "state": state,
                "school_year": SCHOOL_YEAR, "public_schools": "", "regular_schools": "",
                "charter_schools": "", "students": "", "black_students": "",
                "black_share_of_enrollment_pct": "", "white_share_pct": "", "hispanic_share_pct": "",
                "fte_teachers": "", "students_per_teacher": "",
            })
            continue

        students = c["students"]
        black = c["black_students"]
        white = c["white_students"]
        hisp = c["hispanic_students"]
        has_schools = c["public_schools"] > 0
        if has_schools:
            with_schools += 1
            national_students += students
            national_black += black

        def pct(numer: int, denom: int):
            if denom < 100:
                return ""
            return round(numer / denom * 100, 1)

        fte_sum = c["fte_teachers"]
        students_per_teacher = "" if fte_sum <= 0 else round(students / fte_sum, 1)

        rows_out.append({
            "GEOID": geoid,
            "county_name": county_name,
            "state": state,
            "school_year": SCHOOL_YEAR,
            "public_schools": c["public_schools"],
            "regular_schools": c["regular_schools"],
            "charter_schools": c["charter_schools"],
            "students": students if has_schools else 0,
            "black_students": black if has_schools else 0,
            "black_share_of_enrollment_pct": pct(black, students) if has_schools else "",
            "white_share_pct": pct(white, students) if has_schools else "",
            "hispanic_share_pct": pct(hisp, students) if has_schools else "",
            "fte_teachers": round(fte_sum, 1) if has_schools and c["has_teacher_data"] else "",
            "students_per_teacher": students_per_teacher if has_schools else "",
        })

    csv_name = "ccd-schools-2024-2025-county.csv"
    out_path = os.path.join(DEST, csv_name)
    with open(out_path, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=columns)
        w.writeheader()
        w.writerows(rows_out)
    print(f"\nStaged CSV: {out_path}")

    print(f"\nCounties with at least one operational public school: {with_schools:,} / {len(geoids):,}")
    print(f"Connecticut counties left blank (planning-region mismatch): {ct_blank}")
    if national_students:
        print(f"National Black share of enrollment (sanity check): {national_black / national_students * 100:.1f}% "
              f"({national_black:,} / {national_students:,})")


if __name__ == "__main__":
    main()
