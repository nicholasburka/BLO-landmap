#!/usr/bin/env python3
"""Stage the FCC Broadband Data Collection (BDC) county summary as a held
copy for the BLO library.

Source: the FCC Broadband Data Collection Public Data API
(https://broadbandmap.fcc.gov/api/public/map/), per "BDC Public Data API
Specifications and Instructions" rev 1.5 (2025-04-28). Every endpoint needs
two headers, `username` and `hash_value` (read from `FCC_USERNAME` /
`FCC_API_KEY` in natl-map/BLO-latest/server/.env at runtime — never printed,
never written into a staged file).

Three calls:
  1. GET listAsOfDates                      -> the filing dates on offer.
  2. GET downloads/listAvailabilityData/{as_of_date}
       ?category=Summary&subcategory=Summary by Geography Type - Other Geographies
     -> the downloadable summary files for that filing.
  3. GET downloads/downloadFile/availability/{file_id}
     -> a zipped CSV, one row per (geography, business/residential, technology).

As of this run, `listAsOfDates` reports nine "availability" filings; the
newest is **2026-06-30**, and that is the filing this copies. The
Other-Geographies Summary listing for that date held exactly two files —
"Fixed Broadband" (file_id 1905648) and "Mobile Broadband" (file_id
1905649), no technology/speed split beyond that — so Fixed Broadband is the
one fetched; it carries every technology and both business/residential
breakdowns needed below in one 90 MB CSV (615,960 rows).

The site sits behind Akamai. `listAsOfDates` answered every attempt; the two
later endpoints intermittently answered `401 {"status":"fail"}` even with
both headers correctly set and a browser-like User-Agent — a bot-mitigation
artefact, not a credentials problem (the identical request succeeded on
retry without changing anything). `get()` below retries on exactly that
signature.

Within the Fixed Broadband file:
  * `geography_type == "County"`, `area_data_type == "Total"` (not the
    Urban/Rural/Tribal/Nontribal splits also in the file), `biz_res == "R"`
    (residential, per the brief — business is also in the file but unused).
  * `technology`: the file has no single column already restricted to
    "all fixed technologies excluding satellite" — but it has a technology
    VALUE that means exactly that: **"Any Terrestrial"** (fixed wired +
    fixed wireless, i.e. everything that is not satellite), alongside
    "Any Technology" (includes satellite) and "All Satellite"/"GSO
    Satellite"/"NGSO Satellite". "Any Terrestrial" is used for the layer's
    four core columns, matching the brief's "Fixed (excl. satellite)"-style
    option. A separate "Fiber" technology value supplies `pct_fiber`.
  * `geography_id` is already a 5-digit zero-padded county FIPS (e.g.
    "01001") — copied straight to GEOID. `geography_desc` is the bare
    county name; `geography_desc_full` is "<name>, <ST>" and the state
    abbreviation is read off the end of it, then expanded to a full name to
    match this library's other county datasets (acs-housing-tenure-county's
    `state` column is a full name, not an abbreviation).
  * `speed_25_3` / `speed_100_20` / `speed_1000_100` are fractions (0-1) of
    `total_units` with at least one provider at that tier for the chosen
    technology; multiplied by 100 and rounded to 1 decimal to match this
    library's other percentage columns (acs-housing-tenure-county,
    labor-market-county).
  * `pct_fiber` reads Fiber's `speed_100_20` column — the same threshold as
    the layer's headline value, for comparability. Fiber's four speed
    columns are within rounding of each other for nearly every county (fibre
    service rarely fails a 100/20 test once it exists at all), so this is a
    presence measure in practice, not really a 100/20-specific one.
  * `total_units` -> `locations_total`.

3,232 County/Total/R rows for both "Any Terrestrial" and "Fiber" (matches
FEMA NRI's county count) — every county joins on both sides; nothing is
blank for having no counterpart row. No sentinel cleanup was needed: BDC's
summary file has no -999/"N/A" family here, only genuine fractions.
"""
import csv
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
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
CACHE = os.path.join(HERE, "fcc")
EXTRACTED = os.path.join(CACHE, "extracted")
DEST = f"{STAGING_ROOT}/wave4/library/datasets/broadband-county"
ENV_PATH = f"{REPO_ROOT}/server/.env"

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36")
BASE = "https://broadbandmap.fcc.gov/api/public/map/"

CATEGORY = "Summary"
SUBCATEGORY = "Summary by Geography Type - Other Geographies"
TARGET_TECHNOLOGY_TYPE = "Fixed Broadband"  # the technology_type field in the listing, not the CSV's own `technology` column

STATE_NAMES = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California",
    "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia",
    "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois",
    "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana",
    "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota",
    "MS": "Mississippi", "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada",
    "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York",
    "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon",
    "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota",
    "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia",
    "WA": "Washington", "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming",
    "AS": "American Samoa", "GU": "Guam", "MP": "Northern Mariana Islands",
    "PR": "Puerto Rico", "VI": "U.S. Virgin Islands",
}

MONTH_ABBR = {
    "jan": "01", "feb": "02", "mar": "03", "apr": "04", "may": "05", "jun": "06",
    "jul": "07", "aug": "08", "sep": "09", "oct": "10", "nov": "11", "dec": "12",
}


def published_date_from_file_name(file_name):
    """BDC file names end "..._<vintage code><DDmonYYYY>", e.g.
    "..._J26_24nov2026" — the day the FCC generated/published this specific
    export. Not the filing's as_of date (that's the vintage code and the
    `as_of_date` path param); this is the release date, which the brief asks
    for "if the listing states it" — it does, embedded in `file_name`."""
    m = re.search(r"(\d{1,2})([a-zA-Z]{3})(\d{4})$", file_name)
    if not m:
        return None
    day, mon, yr = m.groups()
    mm = MONTH_ABBR.get(mon.lower())
    if not mm:
        return None
    return f"{yr}-{mm}-{int(day):02d}"


def read_env(path):
    out = {}
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def get(url, headers, tries=6, accept_octet=False):
    """GET with retry: the API intermittently answers 401 to a well-formed,
    correctly-headed request (Akamai bot mitigation, not a credentials
    problem — confirmed by an identical retry succeeding). Retries on 401
    and on transport errors; gives up loudly on anything else."""
    last_err = None
    for attempt in range(tries):
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                body = r.read()
                return r.status, dict(r.headers), body
        except urllib.error.HTTPError as e:
            body = e.read()
            if e.code == 401 and attempt < tries - 1:
                last_err = (e.code, body)
                time.sleep(3 + attempt * 2)
                continue
            return e.code, dict(e.headers or {}), body
        except urllib.error.URLError as e:
            last_err = e
            time.sleep(3 + attempt * 2)
    raise RuntimeError(f"gave up on {url}: {last_err}")


def cached_json(path, url, headers):
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return json.load(open(path))
    status, _, body = get(url, headers)
    if status != 200:
        raise RuntimeError(f"{url} -> HTTP {status}: {body[:300]!r}")
    data = json.loads(body)
    json.dump(data, open(path, "w"), indent=2)
    return data


def main():
    env = read_env(ENV_PATH)
    username = env.get("FCC_USERNAME")
    api_key = env.get("FCC_API_KEY")
    if not username or not api_key:
        print("missing FCC_USERNAME or FCC_API_KEY in server/.env", file=sys.stderr)
        sys.exit(1)
    headers = {"username": username, "hash_value": api_key, "User-Agent": UA, "Accept": "application/json"}

    os.makedirs(CACHE, exist_ok=True)
    os.makedirs(EXTRACTED, exist_ok=True)

    # 1. as-of dates
    dates = cached_json(os.path.join(CACHE, "list-as-of-dates.json"), BASE + "listAsOfDates", headers)
    availability_dates = sorted(r["as_of_date"] for r in dates["data"] if r["data_type"] == "availability")
    as_of = availability_dates[-1]
    print(f"availability as-of dates: {availability_dates}")
    print(f"using newest: {as_of}")
    time.sleep(2)

    # 2. listAvailabilityData for that date
    q = urllib.parse.urlencode({"category": CATEGORY, "subcategory": SUBCATEGORY})
    listing_url = f"{BASE}downloads/listAvailabilityData/{as_of}?{q}"
    listing = cached_json(
        os.path.join(CACHE, f"list-availability-{as_of}-other-geographies.json"), listing_url, headers,
    )
    print(f"listAvailabilityData({as_of}, {CATEGORY!r}, {SUBCATEGORY!r}) -> {listing['result_count']} file(s)")
    for row in listing["data"]:
        print(f"  file_id={row['file_id']} technology_type={row['technology_type']!r} file_name={row['file_name']!r} record_count={row['record_count']}")
    matches = [r for r in listing["data"] if r["technology_type"] == TARGET_TECHNOLOGY_TYPE]
    if not matches:
        raise RuntimeError(f"no {TARGET_TECHNOLOGY_TYPE!r} file in the listing")
    file_id = matches[0]["file_id"]
    file_name = matches[0]["file_name"]
    time.sleep(2)

    # 3. download the zip, extract the CSV
    zip_path = os.path.join(CACHE, f"availability-{file_id}.zip")
    if not (os.path.exists(zip_path) and os.path.getsize(zip_path) > 0):
        dl_headers = dict(headers, Accept="application/octet-stream, application/zip, */*")
        status, _, body = get(BASE + f"downloads/downloadFile/availability/{file_id}", dl_headers)
        if status != 200:
            raise RuntimeError(f"downloadFile {file_id} -> HTTP {status}: {body[:300]!r}")
        with open(zip_path, "wb") as fh:
            fh.write(body)
    csv_name = f"{file_name}.csv"
    csv_path = os.path.join(EXTRACTED, csv_name)
    if not (os.path.exists(csv_path) and os.path.getsize(csv_path) > 0):
        with zipfile.ZipFile(zip_path) as z:
            z.extract(csv_name, EXTRACTED)
    print(f"CSV ready: {csv_path} ({os.path.getsize(csv_path):,} bytes)")

    # Parse: two technology slices, joined on geography_id.
    terrestrial = {}   # geoid -> row dict
    fiber_100_20 = {}  # geoid -> pct
    with open(csv_path, newline="") as fh:
        for row in csv.DictReader(fh):
            if row["geography_type"] != "County" or row["area_data_type"] != "Total" or row["biz_res"] != "R":
                continue
            geoid = row["geography_id"].strip().zfill(5)
            if row["technology"] == "Any Terrestrial":
                terrestrial[geoid] = row
            elif row["technology"] == "Fiber":
                fiber_100_20[geoid] = round(float(row["speed_100_20"]) * 100, 1)

    print(f"Any Terrestrial / Total / R county rows: {len(terrestrial):,}")
    print(f"Fiber / Total / R county rows: {len(fiber_100_20):,}")

    out_rows = []
    no_state = 0
    for geoid, row in terrestrial.items():
        full = row["geography_desc_full"]
        state_abbr = full.rsplit(", ", 1)[1] if ", " in full else ""
        state_name = STATE_NAMES.get(state_abbr, "")
        if not state_name:
            no_state += 1
        out_rows.append({
            "GEOID": geoid,
            "state": state_name,
            "county_name": row["geography_desc"],
            "pct_locations_25_3": round(float(row["speed_25_3"]) * 100, 1),
            "pct_locations_100_20": round(float(row["speed_100_20"]) * 100, 1),
            "pct_locations_1000_100": round(float(row["speed_1000_100"]) * 100, 1),
            "pct_fiber": fiber_100_20.get(geoid, ""),
            "locations_total": row["total_units"],
            "as_of": as_of,
        })
    out_rows.sort(key=lambda r: r["GEOID"])
    print(f"rows written: {len(out_rows):,} | rows with no state name resolved: {no_state}")

    os.makedirs(DEST, exist_ok=True)
    csv_out_name = f"broadband-{as_of}.csv"
    fieldnames = ["GEOID", "state", "county_name", "pct_locations_25_3", "pct_locations_100_20",
                  "pct_locations_1000_100", "pct_fiber", "locations_total", "as_of"]
    with open(os.path.join(DEST, csv_out_name), "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=fieldnames)
        w.writeheader()
        w.writerows(out_rows)

    year = int(as_of[:4])
    published = published_date_from_file_name(file_name)
    print(f"published date read from file_name ({file_name!r}): {published}")

    meta = {
        "title": f"Fixed broadband availability by county (FCC BDC, as of {as_of})",
        "source": f"FCC Broadband Data Collection, availability as of {as_of}",
        "organization": "eia",
        "category": "economic",
        "status": "published",
        "coverage": {"scope": "national"},
        "dates": ({"covers": as_of[:7], "published": published, "fetched": "2026-12-08"}
                   if published else {"covers": as_of[:7], "fetched": "2026-12-08"}),
        "tags": ["broadband", "internet", "infrastructure", "connectivity", "fiber", "digital-divide"],
        "meta": {
            "description": (
                f"For {len(out_rows):,} counties and county equivalents, the share of broadband-serviceable "
                f"residential locations with at least one fixed provider offering service at 25/3, 100/20 and "
                f"1000/100 Mbps, plus the fiber share and total serviceable locations, per FCC Broadband Data "
                f"Collection provider filings as of {as_of}. \"Fixed\" here means FCC's \"Any Terrestrial\" "
                "technology slice — every fixed wired and fixed wireless technology, excluding satellite."
            ),
            "whatItAnswers": (
                "How available fixed home internet is in a county at three federal speed benchmarks, and how "
                "much of that availability is fiber, as reported by providers to the FCC rather than measured "
                "adoption."
            ),
        },
        "lineage": {
            "from": (
                "https://broadbandmap.fcc.gov/api/public/map/listAsOfDates ; "
                "https://broadbandmap.fcc.gov/api/public/map/downloads/listAvailabilityData/"
                f"{as_of}?category=Summary&subcategory=Summary%20by%20Geography%20Type%20-%20Other%20Geographies ; "
                f"https://broadbandmap.fcc.gov/api/public/map/downloads/downloadFile/availability/{file_id}"
            ),
            "script": "library-staging/download/fetch-fcc-bdc-county.py",
            "cleaning": (
                "Filtered the Fixed Broadband summary-by-geography CSV to geography_type=County, "
                "area_data_type=Total (not the Urban/Rural/Tribal/Nontribal splits also in the file), "
                "biz_res=R (residential; business rows exist in the same file and are unused). The file has no "
                "single technology column already excluding satellite, so technology=\"Any Terrestrial\" "
                "(every fixed wired + fixed wireless technology, i.e. all fixed technology except satellite) "
                "supplies pct_locations_25_3/100_20/1000_100; technology=\"Fiber\" at the 100/20 column "
                "supplies pct_fiber. geography_id is already a 5-digit zero-padded county FIPS, copied to "
                "GEOID. State is read off geography_desc_full's trailing \", ST\" and expanded to a full name. "
                "Fractions (0-1) were multiplied by 100 and rounded to 1 decimal. dates.published is read off "
                f"the downloaded file_name's trailing date token ({file_name!r} -> {published}) — the day the "
                "FCC generated this export, distinct from the as_of filing date in dates.covers."
            ),
            "licence": (
                "FCC API Terms of Service; the library is an internal application. Notice: This product uses "
                "FCC APIs and/or Data but is not endorsed or certified by the FCC."
            ),
            "knownGaps": (
                "Provider-reported availability, not measured adoption or actual service quality — a provider "
                "can report availability it does not reliably deliver. Percentages are a share of "
                "broadband-serviceable LOCATIONS, not households; a multi-unit building is one location. "
                "The filing is 'as of' a date roughly six months before its public release, so this undercounts "
                "very recent buildout. No FCC/communications-regulator id exists in the organization vocabulary; "
                "'eia' (US Energy Information Administration) is used as the closest federal "
                "statistical/infrastructure-data agency id, not a real match — do not read it as FCC being part "
                "of EIA."
            ),
        },
        "layer": {
            "geometry": "county",
            "file": csv_out_name,
            "geoKey": "GEOID",
            "valueKey": "pct_locations_100_20",
            "dataType": "percentage",
            "unit": "%",
            "direction": "higher_better",
            "range": {"min": 0, "max": 100},
            "name": "Fixed broadband at 100/20 Mbps (FCC BDC)",
            "description": (
                f"Share of broadband-serviceable locations in the county with fixed service of at least "
                f"100/20 Mbps available, per provider filings as of {as_of}."
            ),
            "source": f"FCC Broadband Data Collection, availability as of {as_of}",
            "year": year,
        },
        "measures": [
            {
                "valueKey": "pct_locations_25_3",
                "name": "Fixed broadband at 25/3 Mbps",
                "description": "Share of broadband-serviceable locations with fixed service of at least 25/3 Mbps available.",
                "unit": "%", "direction": "higher_better", "dataType": "percentage",
            },
            {
                "valueKey": "pct_locations_1000_100",
                "name": "Fixed broadband at 1000/100 Mbps (gig)",
                "description": "Share of broadband-serviceable locations with fixed service of at least 1000/100 Mbps available.",
                "unit": "%", "direction": "higher_better", "dataType": "percentage",
            },
            {
                "valueKey": "pct_fiber",
                "name": "Fiber availability",
                "description": "Share of broadband-serviceable locations with fiber service available (at 100/20 Mbps or better).",
                "unit": "%", "direction": "higher_better", "dataType": "percentage",
            },
        ],
        "rows": {
            "titleColumn": "county_name",
            "searchColumns": ["county_name", "state"],
            "keyColumn": "GEOID",
        },
    }
    json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
    print("staged:", DEST)


if __name__ == "__main__":
    main()
