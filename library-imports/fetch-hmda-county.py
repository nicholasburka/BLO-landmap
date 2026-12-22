#!/usr/bin/env python3
"""Stage home-purchase mortgage outcomes by county and race (HMDA) as a held
copy for the BLO library.

Source: the CFPB/FFIEC HMDA Data Browser API
(https://ffiec.cfpb.gov/documentation/api/data-browser/), loan-level
"Data Subset as CSV" endpoint. Public HMDA data, no key, no auth.

WHY NOT `view/aggregations`
--------------------------
The brief's first choice was the aggregation endpoint. Two hard limits rule
it out, both confirmed against the live service:

  1. It refuses more than two categorical filters:
       ...?years=2025&states=DC&actions_taken=1,3&races=...&loan_purposes=1
       -> {"errorType":"provide-two-or-less-filter-criteria"}
     This dataset needs loan_purposes AND actions_taken AND races at a
     minimum, and really also lien status, construction method, occupancy
     and unit count. Three or more is simply not available.
  2. It does not group by geography. `counties=11001,24031` returns ONE set
     of aggregation rows covering both counties summed, grouped only by the
     filter values. So even per-county requests (~3,220 of them) would still
     have been capped at two filters.

So this uses the loan-level CSV route instead: apply the two most
volume-reducing filters server-side (`actions_taken=1,3`,
`loan_purposes=1`), then apply every remaining filter and the county/race
grouping locally while streaming. `view/csv` 301-redirects to a
pre-generated file on files.ffiec.cfpb.gov, so CFPB does the heavy lifting
once and caches it on their side too.

REQUESTS
--------
One request per state, 52 of them: the 50 states + DC + Puerto Rico, which
is exactly the set of STATEFP values present in the library's county
universe. (HMDA also reports Guam and the US Virgin Islands — 138 and 199
home-purchase records in 2025 — but cb_2017 counties.geojson has no geometry
for them, so they are not fetched and not represented.) American Samoa and
the Northern Mariana Islands have zero 2025 records.

Each response is streamed to a gzipped on-disk cache under hmda-pages/, so a
re-run costs the service nothing. ~4.2 M rows / ~1.6 GB uncompressed
nationally; nothing is ever held in memory beyond one CSV row plus the small
per-county accumulators.

YEAR
----
2025 is the latest and it is complete. `view/nationwide/aggregations` for
home purchase, actions 1+3, gives:
    2023  3,452,630 originated / 639,352 denied
    2024  3,534,113 originated / 623,942 denied
    2025  3,592,033 originated / 607,818 denied
2025 is the same order as the two closed years, not a part-year stub, and
the Data Browser serves it from its `snapshot` dataset (the annual final
release), not a dynamic mid-year file. The API rejects 2026.

dates.published is 2026-06-23. No Data Browser API endpoint exposes a release
date, and the Last-Modified on a generated filtered-query file is when that
query was cached, not when the data was published. The date comes instead
from the HMDA site's own production announcement banner, carried in its
front-end config (https://ffiec.cfpb.gov/assets/index-*.js, the `prod`
block): "On June 23, 2026, the 2025 national loan-level datasets, disclosure
reports, and MSA/MD aggregate reports were released".

FILTERS
-------
Server-side (the two the API allows):
  actions_taken=1,3   originated (1) and denied (3) — the two outcomes the
                      denial rate is built from. HMDA's other action codes
                      (2 approved-not-accepted, 4 withdrawn, 5 incomplete,
                      6 purchased, 7/8 preapproval) are excluded, so
                      "applications" in this dataset means
                      originated + denied, NOT HMDA's full application
                      universe. Said again in meta lineage.cleaning.
  loan_purposes=1     home purchase (not refinance 31/32, not home
                      improvement 2, not other 4, not n/a 5).

Local, from the loan-level columns:
  lien_status == 1              first lien
  construction_method == 1      site-built (not manufactured)
  total_units in 1,2,3,4        1-4 unit (not multifamily)
  occupancy_type == 1           principal residence (not second home 2,
                                not investment 3)

Race comes from `derived_race`, HMDA's own roll-up of the five applicant
race fields: "Black or African American" and "White" are single-race
categories — an applicant recorded as Black and also another race lands in
"2 or more minority races" or "Joint", not in either column here. The base
(`all_originations`) is every derived_race value including
"Race Not Available".

COUNTY UNIVERSE
---------------
The 3,220 GEOIDs in public/datasets/geographic/counties.geojson (cb_2017).
All 3,220 rows are written. Three reconciliations between HMDA 2025 county
codes and that 2017 vintage:

  * CONNECTICUT IS BLANK. HMDA 2025 reports CT only under the nine new
    planning regions (09110-09190) — in `county_code` and in the
    `census_tract` prefix alike; no legacy county code appears anywhere in
    the file. Planning regions were assembled from towns drawn from
    different legacy counties, so the mapping back to the 8 legacy CT
    counties in counties.geojson is many-to-many and no simple crosswalk
    exists. Per the brief, CT's 8 counties are written BLANK on every
    numeric column — unavailable, not zero. 30,914 in-scope CT records are
    dropped.
  * ALASKA: 02261 Valdez-Cordova (still one county in cb_2017) was split in
    2019 into 02063 Chugach and 02066 Copper River. HMDA uses the new codes;
    they are summed back into 02261. This is additive and exact for counts;
    the median loan amount is a median over the pooled records.
  * Records with county_code "NA" (no county reported) are dropped — they
    cannot be placed.

ZERO vs BLANK
-------------
HMDA is a census of covered lenders, so a county with no record is a true
0 for counts: no covered lender originated or denied an in-scope
home-purchase loan there. Rates over an empty or tiny base are BLANK.
Connecticut is BLANK on everything. Exact per-column rules are in
meta lineage.cleaning.
"""
import csv
import gzip
import json
import os
import statistics
import sys
import time
import urllib.error
import urllib.request
from collections import defaultdict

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
CACHE = os.path.join(HERE, "hmda-pages")
DEST = (f"{STAGING_ROOT}/wave6/mortgage-lending-county"
        "/library/datasets/mortgage-lending-county")
SRC_DEST = (f"{STAGING_ROOT}/wave6/mortgage-lending-county"
            "/library/sources/cfpb-hmda")
COUNTIES_GEOJSON = (f"{REPO_ROOT}/public/datasets"
                    "/geographic/counties.geojson")

YEAR = 2025
FETCHED = "2026-12-09"
PUBLISHED = "2026-06-23"  # HMDA prod announcement: 2025 datasets released 2026-06-23
REPLICATED_AT = "2026-12-09"
MIN_APPLICATIONS = 20  # the small-cell floor; see blanking rules below

BASE = "https://ffiec.cfpb.gov/v2/data-browser-api/view/csv"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 "
      "(BLO library staging; nick@claimant.us)")
PAUSE = 1.5  # between requests, >= 1 s per house style

BLACK = "Black or African American"
WHITE = "White"

# CT planning regions: present in HMDA 2025, absent from cb_2017. Dropped.
CT_PLANNING_REGIONS = {"09110", "09120", "09130", "09140", "09150",
                       "09160", "09170", "09180", "09190"}
# 2019 Alaska split, summed back to the cb_2017 county.
COUNTY_REMAP = {"02063": "02261", "02066": "02261"}

STATES = {
    "01": ("AL", "Alabama"), "02": ("AK", "Alaska"), "04": ("AZ", "Arizona"),
    "05": ("AR", "Arkansas"), "06": ("CA", "California"), "08": ("CO", "Colorado"),
    "09": ("CT", "Connecticut"), "10": ("DE", "Delaware"),
    "11": ("DC", "District of Columbia"), "12": ("FL", "Florida"),
    "13": ("GA", "Georgia"), "15": ("HI", "Hawaii"), "16": ("ID", "Idaho"),
    "17": ("IL", "Illinois"), "18": ("IN", "Indiana"), "19": ("IA", "Iowa"),
    "20": ("KS", "Kansas"), "21": ("KY", "Kentucky"), "22": ("LA", "Louisiana"),
    "23": ("ME", "Maine"), "24": ("MD", "Maryland"), "25": ("MA", "Massachusetts"),
    "26": ("MI", "Michigan"), "27": ("MN", "Minnesota"), "28": ("MS", "Mississippi"),
    "29": ("MO", "Missouri"), "30": ("MT", "Montana"), "31": ("NE", "Nebraska"),
    "32": ("NV", "Nevada"), "33": ("NH", "New Hampshire"), "34": ("NJ", "New Jersey"),
    "35": ("NM", "New Mexico"), "36": ("NY", "New York"),
    "37": ("NC", "North Carolina"), "38": ("ND", "North Dakota"), "39": ("OH", "Ohio"),
    "40": ("OK", "Oklahoma"), "41": ("OR", "Oregon"), "42": ("PA", "Pennsylvania"),
    "44": ("RI", "Rhode Island"), "45": ("SC", "South Carolina"),
    "46": ("SD", "South Dakota"), "47": ("TN", "Tennessee"), "48": ("TX", "Texas"),
    "49": ("UT", "Utah"), "50": ("VT", "Vermont"), "51": ("VA", "Virginia"),
    "53": ("WA", "Washington"), "54": ("WV", "West Virginia"),
    "55": ("WI", "Wisconsin"), "56": ("WY", "Wyoming"), "72": ("PR", "Puerto Rico"),
}


def fetch_state(state_abbr, tries=6):
    """Stream one state's filtered LAR to a gzipped cache file.

    `view/csv` 301-redirects to a pre-generated file on
    files.ffiec.cfpb.gov; urllib follows that. Retries with exponential
    backoff on 429 and 5xx, which is what the service uses when it wants us
    to slow down. Anything else fails loudly rather than silently staging a
    partial state."""
    path = os.path.join(CACHE, f"lar-{YEAR}-{state_abbr}.csv.gz")
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return path, True
    url = (f"{BASE}?years={YEAR}&states={state_abbr}"
           "&actions_taken=1,3&loan_purposes=1")
    tmp = path + ".part"
    for attempt in range(tries):
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/csv"})
        try:
            with urllib.request.urlopen(req, timeout=900) as r:
                if r.status != 200:
                    raise RuntimeError(f"{state_abbr} -> HTTP {r.status}")
                with gzip.open(tmp, "wb") as out:
                    while True:
                        chunk = r.read(1 << 20)
                        if not chunk:
                            break
                        out.write(chunk)
            os.replace(tmp, path)
            return path, False
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < tries - 1:
                wait = 5 * (2 ** attempt)
                print(f"  {state_abbr}: HTTP {e.code}, backing off {wait}s", flush=True)
                time.sleep(wait)
                continue
            raise RuntimeError(
                f"{state_abbr} -> HTTP {e.code}: {e.read()[:300]!r}. "
                "Stopping rather than hammering the service.") from e
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt < tries - 1:
                wait = 5 * (2 ** attempt)
                print(f"  {state_abbr}: {e}, backing off {wait}s", flush=True)
                time.sleep(wait)
                continue
            raise
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)
    raise RuntimeError(f"gave up on {state_abbr}")


def load_universe():
    with open(COUNTIES_GEOJSON) as fh:
        gj = json.load(fh)
    universe = {}
    for feat in gj["features"]:
        p = feat["properties"]
        geoid = str(p["GEOID"]).zfill(5)
        _, state_name = STATES[geoid[:2]]
        universe[geoid] = {"county_name": p["NAME"], "state": state_name}
    return universe


def main():
    os.makedirs(CACHE, exist_ok=True)
    os.makedirs(DEST, exist_ok=True)
    os.makedirs(SRC_DEST, exist_ok=True)

    universe = load_universe()
    print(f"county universe: {len(universe):,} GEOIDs from cb_2017 counties.geojson")

    # per-county accumulators
    black_orig = defaultdict(int)
    black_den = defaultdict(int)
    white_orig = defaultdict(int)
    white_den = defaultdict(int)
    all_orig = defaultdict(int)
    black_amounts = defaultdict(list)  # origination loan amounts, for the median

    stats = {"rows_read": 0, "in_scope": 0, "ct_dropped": 0,
             "no_county": 0, "off_universe": 0, "requests": 0, "cached": 0}
    off_universe_codes = defaultdict(int)

    abbrs = [v[0] for v in STATES.values()]
    for i, abbr in enumerate(abbrs, 1):
        path, was_cached = fetch_state(abbr)
        stats["requests"] += 0 if was_cached else 1
        stats["cached"] += 1 if was_cached else 0

        n_rows = n_scope = 0
        with gzip.open(path, "rt", newline="", encoding="utf-8", errors="replace") as fh:
            for row in csv.DictReader(fh):
                n_rows += 1
                if (row["lien_status"] != "1"
                        or row["construction_method"] != "1"
                        or row["occupancy_type"] != "1"
                        or row["total_units"] not in ("1", "2", "3", "4")
                        or row["action_taken"] not in ("1", "3")
                        or row["loan_purpose"] != "1"):
                    continue
                cc = (row["county_code"] or "").strip()
                if cc in CT_PLANNING_REGIONS:
                    stats["ct_dropped"] += 1
                    continue
                if not cc or cc == "NA":
                    stats["no_county"] += 1
                    continue
                cc = COUNTY_REMAP.get(cc, cc).zfill(5)
                if cc not in universe:
                    stats["off_universe"] += 1
                    off_universe_codes[cc] += 1
                    continue
                n_scope += 1
                originated = row["action_taken"] == "1"
                race = row["derived_race"]
                if originated:
                    all_orig[cc] += 1
                if race == BLACK:
                    if originated:
                        black_orig[cc] += 1
                        try:
                            black_amounts[cc].append(float(row["loan_amount"]))
                        except (TypeError, ValueError):
                            pass
                    else:
                        black_den[cc] += 1
                elif race == WHITE:
                    if originated:
                        white_orig[cc] += 1
                    else:
                        white_den[cc] += 1

        stats["rows_read"] += n_rows
        stats["in_scope"] += n_scope
        print(f"[{i:2}/{len(abbrs)}] {abbr}: {n_rows:>7,} rows -> {n_scope:>7,} in scope"
              f"{'  (cache)' if was_cached else ''}", flush=True)
        if not was_cached:
            time.sleep(PAUSE)

    print(f"\nrows read: {stats['rows_read']:,} | in scope: {stats['in_scope']:,}")
    print(f"requests made: {stats['requests']} | served from local cache: {stats['cached']}")
    print(f"dropped: CT planning regions {stats['ct_dropped']:,} | "
          f"no county code {stats['no_county']:,} | off-universe {stats['off_universe']:,}")
    if off_universe_codes:
        print("  off-universe county codes:", dict(off_universe_codes))

    def pct(num, den):
        return round(num / den * 100, 1) if den else ""

    rows = []
    ct_blank = 0
    for geoid in sorted(universe):
        info = universe[geoid]
        if geoid.startswith("09"):
            # Connecticut: data exists but cannot be attributed to a cb_2017
            # county. Unavailable, not zero -> every numeric column BLANK.
            ct_blank += 1
            rows.append({
                "GEOID": geoid, "county_name": info["county_name"],
                "state": info["state"], "black_applications": "",
                "black_originations": "", "black_denials": "",
                "black_denial_rate_pct": "", "white_denial_rate_pct": "",
                "denial_ratio_black_white": "",
                "black_share_of_originations_pct": "", "all_originations": "",
                "black_median_loan_amount": "", "year": YEAR,
            })
            continue

        b_o, b_d = black_orig[geoid], black_den[geoid]
        w_o, w_d = white_orig[geoid], white_den[geoid]
        b_apps, w_apps = b_o + b_d, w_o + w_d
        a_o = all_orig[geoid]

        b_rate = pct(b_d, b_apps) if b_apps >= MIN_APPLICATIONS else ""
        w_rate = pct(w_d, w_apps) if w_apps >= MIN_APPLICATIONS else ""
        ratio = (round(b_rate / w_rate, 2)
                 if b_rate != "" and w_rate not in ("", 0) and w_rate > 0 else "")
        median = (int(round(statistics.median(black_amounts[geoid])))
                  if b_apps >= MIN_APPLICATIONS and black_amounts[geoid] else "")

        rows.append({
            "GEOID": geoid, "county_name": info["county_name"], "state": info["state"],
            "black_applications": b_apps, "black_originations": b_o,
            "black_denials": b_d, "black_denial_rate_pct": b_rate,
            "white_denial_rate_pct": w_rate, "denial_ratio_black_white": ratio,
            "black_share_of_originations_pct": pct(b_o, a_o),
            "all_originations": a_o, "black_median_loan_amount": median,
            "year": YEAR,
        })

    with_black_rate = sum(1 for r in rows if r["black_denial_rate_pct"] != "")
    with_white_rate = sum(1 for r in rows if r["white_denial_rate_pct"] != "")
    with_ratio = sum(1 for r in rows if r["denial_ratio_black_white"] != "")
    zero_all = sum(1 for r in rows if r["all_originations"] == 0)
    print(f"\nrows written: {len(rows):,}")
    print(f"  Black denial rate present: {with_black_rate:,} | "
          f"blanked by the {MIN_APPLICATIONS}-application floor: "
          f"{len(rows) - ct_blank - with_black_rate:,} | CT blank: {ct_blank}")
    print(f"  White denial rate present: {with_white_rate:,} | "
          f"denial ratio present: {with_ratio:,}")
    print(f"  counties with 0 in-scope originations (true zero): {zero_all:,}")

    # national sanity check, in scope
    nb_o, nb_d = sum(black_orig.values()), sum(black_den.values())
    nw_o, nw_d = sum(white_orig.values()), sum(white_den.values())
    nat_b = nb_d / (nb_o + nb_d) * 100
    nat_w = nw_d / (nw_o + nw_d) * 100
    print(f"\nnational (in-scope, CT and off-universe excluded):")
    print(f"  Black: {nb_o:,} originated / {nb_d:,} denied -> {nat_b:.1f}% denial rate")
    print(f"  White: {nw_o:,} originated / {nw_d:,} denied -> {nat_w:.1f}% denial rate")
    print(f"  ratio: {nat_b / nat_w:.2f}x | all originations: {sum(all_orig.values()):,}")

    csv_name = f"hmda-{YEAR}-county.csv"
    fieldnames = ["GEOID", "county_name", "state", "black_applications",
                  "black_originations", "black_denials", "black_denial_rate_pct",
                  "white_denial_rate_pct", "denial_ratio_black_white",
                  "black_share_of_originations_pct", "all_originations",
                  "black_median_loan_amount", "year"]
    with open(os.path.join(DEST, csv_name), "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=fieldnames)
        w.writeheader()
        w.writerows(rows)

    write_meta(csv_name, rows, with_black_rate, ct_blank, nat_b, nat_w, stats)
    write_source_meta()
    print("\nstaged:", DEST)
    print("staged:", SRC_DEST)


def write_meta(csv_name, rows, with_black_rate, ct_blank, nat_b, nat_w, stats):
    blanked = len(rows) - ct_blank - with_black_rate
    meta = {
        "title": f"Home-purchase mortgage denials by county and race (HMDA {YEAR})",
        "source": (f"CFPB/FFIEC HMDA Data Browser, {YEAR} snapshot loan-level data "
                   f"(https://ffiec.cfpb.gov/documentation/api/data-browser/); "
                   f"downloaded {FETCHED}"),
        "organization": "cfpb",
        "category": "economic",
        "status": "published",
        "coverage": {"scope": "national"},
        "dates": {"covers": str(YEAR), "published": PUBLISHED, "fetched": FETCHED},
        "tags": ["mortgage", "lending", "credit", "housing", "homeownership",
                 "race", "redlining", "hmda"],
        "meta": {
            "description": (
                f"For every county, how Black and White home-purchase mortgage "
                f"applicants fared in {YEAR} under the Home Mortgage Disclosure Act: "
                f"the number of Black applications, originations and denials, the "
                f"Black and White denial rates, the ratio between them, the Black "
                f"share of all originations, total originations, and the median loan "
                f"amount on Black originations. Restricted to first-lien, site-built, "
                f"1-4 unit, owner-occupied principal-residence home-purchase loans "
                f"that were either originated or denied. {with_black_rate:,} counties "
                f"have a Black denial rate; {blanked:,} are blank because fewer than "
                f"{MIN_APPLICATIONS} Black applications were recorded, and "
                f"Connecticut's {ct_blank} counties are blank because HMDA {YEAR} "
                f"reports Connecticut only under its new planning regions. Blank "
                f"means unavailable, not zero; a county with no covered lending is 0 "
                f"on the counts. See lineage.cleaning."
            ),
            "whatItAnswers": (
                "How much more often Black home-purchase applicants are denied a "
                "mortgage than White applicants in a given county, how much of the "
                "county's home lending goes to Black buyers, and how large those "
                "loans are."
            ),
        },
        "lineage": {
            "from": (
                f"https://ffiec.cfpb.gov/v2/data-browser-api/view/csv"
                f"?years={YEAR}&states=<ST>&actions_taken=1,3&loan_purposes=1 "
                f"(one request per state, 50 states + DC + PR; 301-redirects to "
                f"pre-generated files under "
                f"https://files.ffiec.cfpb.gov/data-browser/datasets/{YEAR}/filtered-queries/snapshot/)"
            ),
            "source": "cfpb-hmda",
            "script": "library-staging/download/fetch-hmda-county.py",
            "cleaning": (
                "The HMDA Data Browser's aggregation endpoint could not serve this: "
                "it rejects more than two categorical filters "
                "(errorType provide-two-or-less-filter-criteria) and it does not "
                "group by geography — passing several counties returns one summed "
                "result. So the loan-level CSV endpoint was used instead, with the "
                "two allowed filters applied server-side (actions_taken=1,3 and "
                "loan_purposes=1) and everything else applied locally while "
                "streaming: lien_status=1 (first lien), construction_method=1 "
                "(site-built), total_units in 1-4, occupancy_type=1 (principal "
                "residence). "
                "Race is HMDA's own derived_race roll-up; \"Black or African "
                "American\" and \"White\" are single-race categories, so an "
                "applicant recorded as Black and another race falls into \"Joint\" "
                "or \"2 or more minority races\" and is in neither column. "
                "all_originations is the base across every derived_race value, "
                "including \"Race Not Available\". "
                "IMPORTANT: because only action codes 1 and 3 were fetched, "
                "black_applications means originated + denied, NOT HMDA's full "
                "application universe — approved-but-not-accepted (2), withdrawn (4) "
                "and incomplete (5) applications are excluded, as are purchased "
                "loans (6) and preapproval actions (7, 8). "
                "PER-COLUMN BLANK/ZERO RULES. black_applications, "
                "black_originations, black_denials and all_originations are true "
                "counts: 0 means no covered lender originated or denied such a loan "
                "in that county, which HMDA, being a census of covered lenders, can "
                "state. black_denial_rate_pct = black_denials / black_applications x "
                f"100, BLANK where black_applications < {MIN_APPLICATIONS}; "
                "white_denial_rate_pct is the same formula and the same "
                f"{MIN_APPLICATIONS}-application floor on White applications. "
                "denial_ratio_black_white = black rate / white rate, BLANK if either "
                "rate is blank or the White rate is 0. black_median_loan_amount is "
                "the median loan_amount over Black ORIGINATIONS only (not denials), "
                f"and carries the same {MIN_APPLICATIONS}-application floor as the "
                "denial rates — this goes beyond the floor the brief specified, and "
                "is applied so that every Black-specific rate and average in the "
                "file shares one small-cell rule; it is blank where there are no "
                "Black originations. black_share_of_originations_pct = "
                "black_originations / all_originations x 100, carrying no floor "
                "(it is a share of the county's own total and is meaningful small), "
                "BLANK only where all_originations is 0. "
                "COUNTY RECONCILIATION to the cb_2017 universe of 3,220 GEOIDs, all "
                f"of which are written. Connecticut: HMDA {YEAR} reports CT only "
                "under the nine new planning regions (09110-09190), in county_code "
                "and in the census_tract prefix alike, with no legacy county code "
                "anywhere in the file; planning regions combine towns from different "
                "legacy counties, so the mapping back to the 8 legacy CT counties is "
                "many-to-many and no simple crosswalk exists — CT's 8 counties are "
                f"BLANK on every numeric column and {stats['ct_dropped']:,} in-scope "
                "CT records are dropped. Alaska: 02261 Valdez-Cordova was split in "
                "2019 into 02063 Chugach and 02066 Copper River; HMDA uses the new "
                "codes and they are summed back into 02261 (exact for counts; the "
                "median is taken over the pooled records). Records with county_code "
                f"\"NA\" are dropped ({stats['no_county']:,}). HMDA also reports Guam "
                "and the US Virgin Islands, but cb_2017 counties.geojson has no "
                "geometry for them so those states were not fetched; American Samoa "
                f"and the Northern Mariana Islands have zero {YEAR} records. "
                "Rates are rounded to 1 decimal, the ratio to 2, the median to whole "
                "dollars. No weighting, deflation or smoothing. "
                f"dates.published ({PUBLISHED}) is not available from any Data "
                "Browser API endpoint, and the Last-Modified header on a generated "
                "filtered-query file is when that query was cached, not when the data "
                "was published; it is taken instead from the HMDA site's own "
                "production announcement banner, carried in its front-end config at "
                "https://ffiec.cfpb.gov/assets/index-*.js: \"On June 23, 2026, the "
                f"{YEAR} national loan-level datasets, disclosure reports, and MSA/MD "
                "aggregate reports were released\"."
            ),
            "licence": (
                "Public domain. HMDA data are published by the CFPB/FFIEC under the "
                "Home Mortgage Disclosure Act; the loan-level public files are "
                "already disclosure-modified by CFPB before release."
            ),
            "knownGaps": (
                "HMDA covers only lenders above the reporting threshold, so small "
                "rural lenders and small-volume depositories are exempt and their "
                "lending is simply absent — which bites hardest in exactly the "
                "sparse rural counties where a Black denial rate would matter most. "
                "Race is applicant-reported and is missing on a large share of "
                "records: \"Race Not Available\" is the second-largest derived_race "
                "category nationally, and those records sit in all_originations but "
                "in neither the Black nor the White column, so the Black share of "
                "originations is a floor rather than a point estimate. Denial rates "
                "here are RAW: they are not adjusted for credit score, income, "
                "debt-to-income, loan-to-value, down payment or property value, all "
                "of which HMDA carries and any of which could explain part of a gap "
                "— a high ratio is a flag to investigate, not evidence of "
                f"discrimination on its own. The {MIN_APPLICATIONS}-application "
                "floor blanks the denial rate in small counties, and because Black "
                "applications are concentrated, it blanks far more counties for the "
                "Black rate than for the White rate. Only originated and denied "
                "applications are counted, so withdrawn and incomplete applications "
                "— which some research finds are themselves racially patterned — are "
                "invisible here. Connecticut is entirely blank (see "
                "lineage.cleaning). Guam and the US Virgin Islands have HMDA data "
                "but no geometry in this library's county layer. Loan amounts are "
                "disclosed by CFPB rounded to the midpoint of the nearest $10,000 "
                "interval, so the median loan amount is granular to about $10,000. "
                "One year only: this is a {YEAR} snapshot, not a trend."
            ).replace("{YEAR}", str(YEAR)),
        },
        "layer": {
            "geometry": "county",
            "file": csv_name,
            "geoKey": "GEOID",
            "valueKey": "black_denial_rate_pct",
            "dataType": "percentage",
            "unit": "% of Black home-purchase applications",
            "direction": "lower_better",
            "range": {"min": 0, "max": 100},
            "name": f"Black home-purchase denial rate (HMDA {YEAR})",
            "description": (
                f"Share of Black applicants' home-purchase mortgage applications "
                f"that were denied rather than originated, {YEAR}, for first-lien, "
                f"site-built, 1-4 unit, owner-occupied loans. Blank where the county "
                f"recorded fewer than {MIN_APPLICATIONS} Black applications, and "
                f"throughout Connecticut. Not adjusted for credit or income."
            ),
            "source": f"CFPB/FFIEC HMDA, {YEAR} snapshot loan-level data",
            "year": YEAR,
        },
        "measures": [
            {
                "valueKey": "white_denial_rate_pct",
                "name": "White home-purchase denial rate",
                "description": ("Share of White applicants' home-purchase applications "
                                f"denied rather than originated. Blank below "
                                f"{MIN_APPLICATIONS} White applications."),
                "unit": "% of White home-purchase applications",
                "direction": "lower_better", "dataType": "percentage",
            },
            {
                "valueKey": "denial_ratio_black_white",
                "name": "Black-to-White denial ratio",
                "description": ("The Black denial rate divided by the White denial rate. "
                                "2.0 means Black applicants are denied twice as often. "
                                "Blank if either rate is blank. Unadjusted for credit "
                                "or income."),
                "unit": "x the White rate",
                "direction": "lower_better", "dataType": "index",
                "range": None
            },
            {
                "valueKey": "black_share_of_originations_pct",
                "name": "Black share of home-purchase originations",
                "description": ("Black applicants' share of all home-purchase loans "
                                "originated in the county. A floor, not a point "
                                "estimate: records with no race reported are in the "
                                "denominator but not the numerator."),
                "unit": "% of originations",
                "direction": "higher_better", "dataType": "percentage",
            },
            {
                "valueKey": "black_originations",
                "name": "Black home-purchase originations",
                "description": "Home-purchase loans originated to Black applicants.",
                "unit": "loans", "direction": "higher_better", "dataType": "count",
                "range": None
            },
            {
                "valueKey": "black_applications",
                "name": "Black home-purchase applications",
                "description": ("Black applicants' home-purchase applications that were "
                                "either originated or denied."),
                "unit": "applications", "direction": "higher_better", "dataType": "count",
                "range": None
            },
            {
                "valueKey": "black_denials",
                "name": "Black home-purchase denials",
                "description": "Home-purchase applications from Black applicants that were denied.",
                "unit": "applications", "direction": "lower_better", "dataType": "count",
                "range": None
            },
            {
                "valueKey": "all_originations",
                "name": "All home-purchase originations",
                "description": ("Home-purchase loans originated in the county to applicants "
                                "of every race, including race not reported."),
                "unit": "loans", "direction": "higher_better", "dataType": "count",
                "range": None
            },
            {
                "valueKey": "black_median_loan_amount",
                "name": "Median loan amount, Black originations",
                "description": ("Median loan amount on home-purchase loans originated to "
                                "Black applicants. CFPB discloses loan amounts rounded to "
                                "the midpoint of the nearest $10,000 interval."),
                "unit": "$", "direction": "higher_better", "dataType": "currency",
                "range": None
            },
        ],
    }
    with open(os.path.join(DEST, "meta.json"), "w") as fh:
        json.dump(meta, fh, indent=2, ensure_ascii=False)


def write_source_meta():
    src = {
        "title": "CFPB/FFIEC Home Mortgage Disclosure Act (HMDA) data",
        "category": "economic",
        "status": "published",
        "tags": ["mortgage", "lending", "credit", "housing", "race", "redlining"],
        "description": (
            "Every home-loan application the nation's covered mortgage lenders "
            "receive, one record each, with the applicant's race and the outcome — "
            "the primary federal evidence base for lending discrimination."
        ),
        "source": {
            "provider": "Consumer Financial Protection Bureau (CFPB) / FFIEC",
            "program": "Home Mortgage Disclosure Act (HMDA) / HMDA Data Browser",
            "homepage": "https://ffiec.cfpb.gov/",
            "geography": "county",
            "coverage": "national",
            "granularity": ["census-tract", "county", "msa", "state", "lender"],
            "topics": ["mortgage lending", "loan denials", "applicant race",
                       "redlining", "home purchase", "refinance", "loan pricing"],
            "fields": [
                {"name": "action_taken",
                 "description": "The outcome: 1 originated, 2 approved not accepted, 3 denied, 4 withdrawn, 5 incomplete, 6 purchased, 7/8 preapproval"},
                {"name": "derived_race",
                 "description": "CFPB's roll-up of the five applicant race fields; 'Black or African American' and 'White' are single-race categories"},
                {"name": "loan_purpose",
                 "description": "1 home purchase, 2 home improvement, 31/32 refinance, 4 other, 5 n/a"},
                {"name": "county_code",
                 "description": "Five-digit county FIPS of the property; Connecticut is reported as planning regions from 2022 onward"},
                {"name": "census_tract",
                 "description": "Eleven-digit 2020 census tract of the property — the finest geography published"},
                {"name": "lien_status / construction_method / occupancy_type / total_units",
                 "description": "The structural filters that isolate first-lien, site-built, owner-occupied 1-4 unit lending"},
                {"name": "loan_amount",
                 "description": "Loan amount, disclosed rounded to the midpoint of the nearest $10,000 interval"},
                {"name": "income / debt_to_income_ratio / applicant_credit_score_type / loan_to_value_ratio",
                 "description": "The underwriting variables a denial-rate gap would need to be adjusted for"},
                {"name": "lei",
                 "description": "Legal Entity Identifier of the reporting lender"},
            ],
            "access": [
                {"type": "rest",
                 "url": "https://ffiec.cfpb.gov/v2/data-browser-api/view/aggregations",
                 "docs": "https://ffiec.cfpb.gov/documentation/api/data-browser/",
                 "auth": "none",
                 "notes": "Counts and loan-amount sums grouped by filter values. Two hard limits: it accepts at most TWO categorical filters, and it does NOT group by geography — several counties come back summed into one result. Useful only for headline checks."},
                {"type": "rest",
                 "url": "https://ffiec.cfpb.gov/v2/data-browser-api/view/csv",
                 "docs": "https://ffiec.cfpb.gov/documentation/api/data-browser/",
                 "auth": "none",
                 "format": "csv",
                 "notes": "Loan-level records for a state, county, MSA/MD or lender, with the same two-filter cap but every LAR column present — so any further filtering and grouping is done locally. 301-redirects to a pre-generated file on files.ffiec.cfpb.gov. This is the route that actually works for county-by-race work. Example: ?years=2025&states=GA&actions_taken=1,3&loan_purposes=1"},
                {"type": "rest",
                 "url": "https://ffiec.cfpb.gov/v2/data-browser-api/view/nationwide/csv",
                 "docs": "https://ffiec.cfpb.gov/documentation/api/data-browser/",
                 "auth": "none",
                 "format": "csv",
                 "notes": "The same loan-level records nationwide in one stream — multi-gigabyte for a broad filter; stream it, never load it."},
                {"type": "download",
                 "url": "https://ffiec.cfpb.gov/data-publication/snapshot-national-loan-level-dataset/",
                 "auth": "none",
                 "format": "csv",
                 "notes": "The annual snapshot national loan-level dataset as bulk files, one per year — the right choice for multi-year work."},
            ],
            "placeQuery": {"by": ["county", "state", "census-tract", "msa"]},
            "license": "public domain",
            "updateCadence": ("annual snapshot, typically released in the year after the "
                              "reporting year, with a dynamic file updated quarterly in between"),
            "lastChecked": FETCHED,
            "relevance": (
                "The denial-rate evidence for the whole initiative. HMDA is the only "
                "national source that pairs a loan outcome with the applicant's race "
                "at county and census-tract resolution, so it is what answers whether "
                "Black buyers in a candidate county can actually get a mortgage — the "
                "credit side of the land-access question that the Census of "
                "Agriculture and the parcel sources answer on the land side. It is "
                "also the series behind the modern redlining literature."
            ),
            "notes": (
                "Raw denial rates are unadjusted for credit score, income, DTI or LTV, "
                "all of which HMDA itself carries — a gap is a flag to investigate, "
                "not proof of discrimination. Lenders below the reporting threshold "
                "are exempt, which thins coverage in rural counties. Race is missing "
                "on a large share of records ('Race Not Available' is the second "
                "largest category nationally). From 2022 the Connecticut rows use the "
                "new planning regions, which do not map cleanly back to the legacy "
                "counties used by cb_2017 geographies."
            ),
            "replication": {
                "status": "replicated",
                "dataset": "mortgage-lending-county",
                "replicatedAt": REPLICATED_AT,
            },
        },
        "whatItAnswers": (
            "Answers whether Black home buyers in a candidate county are denied "
            "mortgages more often than White buyers, how much of the county's home "
            "lending reaches Black buyers, and which lenders do that lending."
        ),
        "dates": {"covers": f"2018/{YEAR}", "published": PUBLISHED},
    }
    with open(os.path.join(SRC_DEST, "meta.json"), "w") as fh:
        json.dump(src, fh, indent=2, ensure_ascii=False)


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as e:
        print(f"\nSTOPPED: {e}", file=sys.stderr)
        sys.exit(1)
