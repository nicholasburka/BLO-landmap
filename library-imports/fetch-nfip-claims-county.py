#!/usr/bin/env python3
"""Stage FEMA NFIP flood insurance claims history by county (2000-present)
plus FEMA National Risk Index riverine and coastal flood scores, as one
county layer: flood-history-county.

## Claims source: OpenFEMA NfipClaims v3, not "FimaNfipClaims v2"

The task brief named "FimaNfipClaims v2"
(https://www.fema.gov/openfema-data-page/fima-nfip-claims-v2); that page and
dataset name no longer resolve. OpenFEMA's current DataSets catalog (checked
2026-12-09) carries the same claims-transaction data renamed to `NfipClaims`
v3 (https://www.fema.gov/openfema-data-page/nfip-redacted-claims-v3),
2,731,064 rows, `lastDataSetRefresh` 2026-11-16T19:24:11Z — used below as
`dates.published`. The bulk CSV
(https://www.fema.gov/about/reports-and-data/openfema/v3/NfipClaimsV3.csv,
~1.07 GiB) is downloaded once to download/nfip/, cached on disk, and
streamed line by line with the csv module — never loaded whole.

Fields read: countyCode, yearOfLoss, dateOfLoss, amountPaidOnBuildingClaim,
amountPaidOnContentsClaim, ratedFloodZone, floodZoneCurrent. occupancyType
and causeOfDamage are in the brief's field list but no requested per-county
column uses either, so neither is read. yearOfLoss and dateOfLoss are never
null across the whole file (checked via the live API before writing this).

## Three remap checks run against the live API before writing this

The brief warned to remap Connecticut's nine 2022 planning regions
(09110-09190) and Alaska's newer boundaries to the legacy GEOIDs
counties.geojson draws, "the way fetch-fema-disaster-declarations-county.py
did." That script's own remap table turns out to hold only three entries,
none of them Connecticut — and five OTHER wave scripts
(fetch-acs-housing-tenure-county.py, fetch-qcew-manufacturing.py,
fetch-labor-market-county.py, fetch-padus-county-stats.py,
fetch-nwi-wetlands-county.py) independently hit this exact problem and all
concluded there is no clean 1:1 crosswalk — Connecticut's 9 regions do not
partition along the 8 old county lines — and left it unmapped rather than
guess an allocation. Checked whether any of that applies to NFIP claims:

1. **Connecticut needs no remap.** `state eq 'CT' and yearOfLoss ge 2000`
   returns every row (5,000+ checked) under the eight legacy codes
   09001-09015 and zero under 09110-09190. NFIP's own system of record still
   files Connecticut claims by the old counties.
2. **Alaska needs no remap either.** Valdez-Cordova AK (02261) split into
   Chugach (02063) and Copper River (02066) in 2019 — another gap those same
   five scripts leave unmatched. Querying 02063/02066/02261 together returns
   only 02261 (8 rows, all of them). counties.geojson already carries 02261.
3. **The three codes fetch-fema-disaster-declarations-county.py DOES remap
   matter here only partially.** 46113 (Shannon County SD) and 51515
   (Bedford city VA) carry zero NFIP claims; 02270 (Wade Hampton Census Area
   AK, renamed Kusilvak 02158 in 2015) carries 2. FIPS_REMAP below is that
   script's table, unchanged — it just only has one live effect here.

So this script carries the same three-entry FIPS_REMAP as the disaster
declarations script and nothing more. 62,426 claims (2.3% of the file)
carry a null countyCode outright (more common on pre-1990s claims), and
3,732 rows are coded to US Virgin Islands, Guam, American Samoa or the
Northern Mariana Islands, none of which have geometry in counties.geojson's
3,220-county universe (50 states + DC + Puerto Rico's 78 municipios, cb_2017
vintage — Puerto Rico's own 72xxx codes ARE in that universe and resolve
normally). Both buckets are excluded from the per-county rollup and counted
in knownGaps, never folded into 0 or into a neighboring county.

## Blank vs zero

OpenFEMA's NfipClaims is FEMA's complete record of paid NFIP claims
transactions, so within the resolvable 2000+ window a county with no claim
row is a real `claims_since_2000: 0`, written into the file — unlike the
disaster-declarations script's deliberately different absence convention.
Every county in the 3,220-county universe gets a row.

NRI riverine/coastal fields are the opposite: a county with no coastal
exposure is BLANK (the hazard does not apply there), never 0 — same
convention fetch-fema-nri-county.py already uses for this source.

## claims_per_1000_housing_units: dropped, not blanked

No housing-unit count exists anywhere in this repo to use as a denominator.
server/library-data/library/datasets/acs-housing-tenure-county's own CSV
carries `households` (occupied units only — a different, smaller universe
than total housing units, since it excludes vacant and seasonal homes that
can still carry an NFIP policy), checked and rejected. Every other library
CSV header was checked for a housing_units-shaped column: none. The Census
Gazetteer carries no housing count. counties.geojson's properties are TIGER
geometry metadata (STATEFP/COUNTYFP/ALAND/AWATER) with nothing about
housing. Rather than fabricate a denominator, the primary measure is
`claims_since_2000`, a plain count, per the brief's own fallback
instruction.

## NRI: "riverine" is now called "Inland Flooding" (IFLD, not RFLD)

The brief asked for RFLD_* fields from NRI_Table_Counties.zip, since the
ArcGIS service fetch-fema-nri-county.py already uses has no riverine field
at all (checked again here: still true, confirmed against that service's
own 467-field schema). The bulk file
(https://www.fema.gov/about/reports-and-data/openfema/nri/v120/NRI_Table_Counties.zip,
v1.20, December 2025) has no RFLD_* field either — checked against its own
465-column header and NRIDataDictionary.csv. Its NRI_HazardInfo.csv lists
the current 18 hazards, and the one in RFLD's old slot is now "Inland
Flooding", prefix IFLD: the same modeled hazard (expected annual loss from
river/stream flooding, as opposed to CFLD's storm-surge/coastal model),
renamed by FEMA at some point after the brief's source documentation was
written. riverine_flood_risk_score reads IFLD_RISKS,
riverine_expected_annual_loss_usd reads IFLD_EALT. coastal_flood_risk_score
reads CFLD_RISKS, unchanged from the existing fema-nri-county dataset.

## NRI's county table itself uses different CT/AK boundaries — left blank

Section "Three remap checks" above is about the CLAIMS file, which (checked)
needs no Connecticut or Alaska remap. NRI_Table_Counties.csv is a separate
story: unlike the claims file, IT publishes Connecticut under the nine 2022
planning regions (09110-09190, not 09001-09015) and Alaska under the 2019
Chugach/Copper River split (02063/02066, not 02261) — checked by diffing its
3,232 STCOFIPS values against the 3,220-GEOID universe. Nine legacy GEOIDs
(the eight Connecticut counties plus Valdez-Cordova, 02261) have no match in
NRI's table as a result. This script does not reapportion NRI's index
scores or dollar loss onto those nine GEOIDs — an index score cannot be
summed across the two Alaska successor areas without inventing a
methodology FEMA never published, and Connecticut's nine regions do not
partition the eight old counties at all (same conclusion the five sibling
scripts reached for their own sources, cited above). `ensure_nri()` simply
has no entry for these nine GEOIDs, so `nri.get(geoid, {})` falls through to
"" for all three NRI measures there — blank, not a fabricated reapportionment.
"""
import csv
import json
import os
import time
import urllib.request
import zipfile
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
NFIP_DIR = os.path.join(HERE, "nfip")
DEST = f"{STAGING_ROOT}/wave6/flood-history-county/library/datasets/flood-history-county"
COUNTIES_GEOJSON = f"{REPO_ROOT}/public/datasets/geographic/counties.geojson"

CLAIMS_CSV_URL = "https://www.fema.gov/about/reports-and-data/openfema/v3/NfipClaimsV3.csv"
CLAIMS_DATASET_META_URL = "https://www.fema.gov/api/open/v1/DataSets?$filter=name%20eq%20%27NfipClaims%27"
NRI_ZIP_URL = "https://www.fema.gov/about/reports-and-data/openfema/nri/v120/NRI_Table_Counties.zip"

CLAIMS_CSV_PATH = os.path.join(NFIP_DIR, "NfipClaimsV3.csv")
NRI_ZIP_PATH = os.path.join(NFIP_DIR, "NRI_Table_Counties.zip")
NRI_CSV_PATH = os.path.join(NFIP_DIR, "NRI_Table_Counties.csv")
CLAIMS_META_PATH = os.path.join(NFIP_DIR, "meta", "dataset-metadata.json")

UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest; nick@claimant.us)"}
START_YEAR = 2000

# Census Bureau boundary changes within the window — the one entry of the
# three (see docstring) that actually touches a claim in this dataset.
FIPS_REMAP = {"46113": "46102", "51515": "51019", "02270": "02158"}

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


def get_json(url, tries=5):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
                return json.loads(r.read().decode())
        except Exception:
            if n == tries - 1:
                raise
            time.sleep(2 ** n)


def download_resumable(url, path, min_bytes=1_000_000):
    """On-disk cache: a prior complete download is reused as-is. FEMA's
    Akamai NetStorage endpoints for these two files ignore a Range header
    (confirmed: a Range request gets back a full 200, not 206/416, and
    sending one through urllib — unlike curl — gets a 403 from whatever
    bot-detection sits in front), so there is no byte-range resume to do;
    a missing or short file is simply fetched again in full."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if os.path.exists(path) and os.path.getsize(path) >= min_bytes:
        return os.path.getsize(path)
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
        with open(path, "wb") as fh:
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                fh.write(chunk)
    size = os.path.getsize(path)
    if size < min_bytes:
        raise RuntimeError(f"{path} is only {size} bytes — download likely failed")
    return size


def claims_dataset_published():
    if os.path.exists(CLAIMS_META_PATH):
        d = json.load(open(CLAIMS_META_PATH))
    else:
        d = get_json(CLAIMS_DATASET_META_URL)
        os.makedirs(os.path.dirname(CLAIMS_META_PATH), exist_ok=True)
        json.dump(d, open(CLAIMS_META_PATH, "w"), indent=2)
    row = (d.get("DataSets") or [None])[0]
    ts = row["lastDataSetRefresh"] if row else None
    return ts[:10] if ts else None


def load_county_universe():
    geo = json.load(open(COUNTIES_GEOJSON))
    universe = {}
    for feat in geo["features"]:
        p = feat["properties"]
        geoid = p["GEOID"]
        universe[geoid] = {
            "county_name": p["NAME"],
            "state": STATE_FIPS_TO_ABBR.get(p["STATEFP"], ""),
        }
    return universe


def ensure_nri():
    if not os.path.exists(NRI_CSV_PATH):
        download_resumable(NRI_ZIP_URL, NRI_ZIP_PATH, min_bytes=1_000_000)
        with zipfile.ZipFile(NRI_ZIP_PATH) as z:
            z.extract("NRI_Table_Counties.csv", NFIP_DIR)
    nri = {}
    blank_composite = 0
    with open(NRI_CSV_PATH, encoding="utf-8-sig") as fh:
        for row in csv.DictReader(fh):
            geoid = row["STCOFIPS"].strip().zfill(5)
            if not row["RISK_SCORE"].strip():
                blank_composite += 1
            nri[geoid] = {
                "riverine_flood_risk_score": row["IFLD_RISKS"].strip(),
                "coastal_flood_risk_score": row["CFLD_RISKS"].strip(),
                "riverine_expected_annual_loss_usd": row["IFLD_EALT"].strip(),
            }
    print(f"NRI county rows: {len(nri):,} | blank composite RISK_SCORE (context only): {blank_composite}")
    return nri


def zone_is_sfha(zone):
    """A/V-prefixed zones (A, AE, AO, AH, AR, A99, AHB, AOB, V, VE, ...) are
    Special Flood Hazard Areas; B/C/D/X and X500 are not."""
    z = (zone or "").strip().upper()
    if not z:
        return None
    return z[0] in ("A", "V")


def stream_claims(universe):
    counties = defaultdict(lambda: {
        "claims_since_2000": 0,
        "total_paid_usd": 0.0,
        "by_year": defaultdict(lambda: {"claims": 0, "paid_usd": 0.0}),
        "zone_known": 0,
        "zone_outside_sfha": 0,
    })
    total_rows = 0
    pre2000_rows = 0
    null_county_rows = 0
    unresolvable_geoid_rows = 0
    remapped_rows = 0
    max_year_of_loss = 0

    with open(CLAIMS_CSV_PATH, newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            total_rows += 1
            year = int(row["yearOfLoss"])
            if year > max_year_of_loss:
                max_year_of_loss = year
            if year < START_YEAR:
                pre2000_rows += 1
                continue

            raw_code = (row["countyCode"] or "").strip()
            if not raw_code:
                null_county_rows += 1
                continue
            geoid = raw_code.zfill(5)
            if geoid in FIPS_REMAP:
                geoid = FIPS_REMAP[geoid]
                remapped_rows += 1
            if geoid not in universe:
                unresolvable_geoid_rows += 1
                continue

            building = float(row["amountPaidOnBuildingClaim"] or 0)
            contents = float(row["amountPaidOnContentsClaim"] or 0)
            paid = building + contents

            c = counties[geoid]
            c["claims_since_2000"] += 1
            c["total_paid_usd"] += paid
            yc = c["by_year"][year]
            yc["claims"] += 1
            yc["paid_usd"] += paid

            zone = (row["ratedFloodZone"] or row["floodZoneCurrent"] or "").strip()
            sfha = zone_is_sfha(zone)
            if sfha is not None:
                c["zone_known"] += 1
                if not sfha:
                    c["zone_outside_sfha"] += 1

    print(f"claims rows read: {total_rows:,}")
    print(f"pre-{START_YEAR} rows (excluded): {pre2000_rows:,}")
    print(f"null countyCode rows (excluded, {START_YEAR}+): {null_county_rows:,}")
    print(f"unresolvable GEOID rows (territories without county geometry, excluded, {START_YEAR}+): {unresolvable_geoid_rows:,}")
    print(f"rows remapped via FIPS_REMAP: {remapped_rows:,}")
    print(f"max yearOfLoss in file: {max_year_of_loss}")
    return counties, max_year_of_loss, total_rows, pre2000_rows, null_county_rows, unresolvable_geoid_rows


def main():
    os.makedirs(NFIP_DIR, exist_ok=True)
    published = claims_dataset_published()
    print(f"OpenFEMA NfipClaims lastDataSetRefresh: {published}")

    print("ensuring claims CSV is downloaded...")
    size = download_resumable(CLAIMS_CSV_URL, CLAIMS_CSV_PATH, min_bytes=500_000_000)
    print(f"claims CSV on disk: {size:,} bytes")

    universe = load_county_universe()
    print(f"county universe (counties.geojson): {len(universe):,}")

    nri = ensure_nri()

    counties, max_year, total_rows, pre2000, null_county, unresolvable = stream_claims(universe)

    last10_start = max_year - 9

    out_rows = []
    for geoid, info in universe.items():
        c = counties.get(geoid)
        row = {"GEOID": geoid, "state": info["state"], "county_name": info["county_name"]}

        if c is None:
            row["claims_since_2000"] = 0
            row["claims_last_10_years"] = 0
            row["total_paid_usd"] = 0
            row["paid_last_10_years_usd"] = 0
            row["worst_year"] = ""
            row["worst_year_claims"] = ""
            row["years_with_claims"] = 0
            row["share_claims_outside_sfha_pct"] = ""
        else:
            row["claims_since_2000"] = c["claims_since_2000"]
            row["total_paid_usd"] = round(c["total_paid_usd"], 2)
            last10_claims = sum(yc["claims"] for y, yc in c["by_year"].items() if y >= last10_start)
            last10_paid = sum(yc["paid_usd"] for y, yc in c["by_year"].items() if y >= last10_start)
            row["claims_last_10_years"] = last10_claims
            row["paid_last_10_years_usd"] = round(last10_paid, 2)
            worst_year, worst_year_claims = min(
                ((y, yc["claims"]) for y, yc in c["by_year"].items()),
                key=lambda item: (-item[1], item[0]),
            )
            row["worst_year"] = worst_year
            row["worst_year_claims"] = worst_year_claims
            row["years_with_claims"] = len(c["by_year"])
            if c["claims_since_2000"] and c["zone_known"] / c["claims_since_2000"] >= 0.5:
                row["share_claims_outside_sfha_pct"] = round(
                    100 * c["zone_outside_sfha"] / c["zone_known"], 1
                )
            else:
                row["share_claims_outside_sfha_pct"] = ""

        n = nri.get(geoid, {})
        row["riverine_flood_risk_score"] = n.get("riverine_flood_risk_score", "")
        row["coastal_flood_risk_score"] = n.get("coastal_flood_risk_score", "")
        row["riverine_expected_annual_loss_usd"] = n.get("riverine_expected_annual_loss_usd", "")
        out_rows.append(row)

    out_rows.sort(key=lambda r: r["GEOID"])
    counties_with_claims = sum(1 for r in out_rows if r["claims_since_2000"] > 0)
    print(f"\ncounties in output: {len(out_rows):,} | counties with >=1 claim since {START_YEAR}: {counties_with_claims:,}")

    top5 = sorted(out_rows, key=lambda r: -r["claims_since_2000"])[:5]
    print(f"\nTop 5 counties by claims_since_2000:")
    for r in top5:
        print(f"  {r['county_name']}, {r['state']} ({r['GEOID']}): {r['claims_since_2000']:,} claims, "
              f"${r['total_paid_usd']:,.0f} paid")

    OUT_COLS = [
        "GEOID", "state", "county_name",
        "claims_since_2000", "claims_last_10_years",
        "total_paid_usd", "paid_last_10_years_usd",
        "worst_year", "worst_year_claims", "years_with_claims",
        "share_claims_outside_sfha_pct",
        "riverine_flood_risk_score", "coastal_flood_risk_score", "riverine_expected_annual_loss_usd",
    ]
    os.makedirs(DEST, exist_ok=True)
    CSV_NAME = "nfip-claims-county.csv"
    with open(os.path.join(DEST, CSV_NAME), "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=OUT_COLS)
        w.writeheader()
        w.writerows(out_rows)

    fetched_today = datetime.now(timezone.utc).date().isoformat()
    dates_block = {"covers": f"{START_YEAR}/{max_year}", "fetched": fetched_today}
    if published:
        dates_block["published"] = published

    meta = {
        "title": f"Flood insurance claims history by county (FEMA NFIP, {START_YEAR}-{max_year})",
        "source": f"FEMA OpenFEMA NfipClaims v3, pulled {fetched_today}; FEMA National Risk Index v1.20 (December 2025)",
        "organization": "fema",
        "category": "hazards",
        "status": "published",
        "coverage": {"scope": "national"},
        "dates": dates_block,
        "tags": ["flood", "flood-insurance", "nfip", "hazards", "fema", "climate-risk", "insurance",
                 "resilience", "site-selection"],
        "meta": {
            "description": (
                f"Every county's history of paid National Flood Insurance Program (NFIP) claims from "
                f"{START_YEAR} to {max_year} — count, dollars paid, the worst single year, and the share "
                f"of claims that landed outside the FEMA-mapped Special Flood Hazard Area (the 'it floods "
                f"where the map says it won't' measure) — alongside FEMA's modeled riverine (now called "
                f"'Inland Flooding') and coastal flood risk scores and expected annual loss from the "
                f"National Risk Index. OpenFEMA's claims file is FEMA's complete record of paid NFIP "
                f"claims, so a county with no claim row genuinely has zero — that is written as 0, not "
                f"left blank. The NRI risk scores are the opposite: a county where a hazard does not "
                f"apply is blank, never 0. {counties_with_claims:,} of {len(out_rows):,} counties have at "
                f"least one claim since {START_YEAR}."
            ),
            "whatItAnswers": (
                "How often this county has filed a paid flood insurance claim, how much it has cost, "
                "whether the flooding happened inside or outside the zone FEMA's flood maps predicted, "
                "and how FEMA's own risk model scores the county for future riverine and coastal flooding."
            ),
        },
        "lineage": {
            "from": "https://www.fema.gov/openfema-data-page/nfip-redacted-claims-v3",
            "source": "fema-nfip-claims",
            "script": "library-staging/download/fetch-nfip-claims-county.py",
            "cleaning": (
                f"Streamed the {total_rows:,}-row NfipClaims v3 bulk CSV (never loaded whole). Kept claims "
                f"with yearOfLoss >= {START_YEAR} ({pre2000:,} earlier rows excluded; the file runs back to "
                f"1978). countyCode was remapped through the same 3-entry FIPS_REMAP as "
                f"fetch-fema-disaster-declarations-county.py (46113->46102 Shannon County SD, 51515->51019 "
                f"Bedford city VA, 02270->02158 Wade Hampton AK->Kusilvak) — checked against the live data "
                f"first and confirmed only the Wade Hampton entry actually has claims (2 rows). Checked and "
                f"confirmed NO remap is needed for Connecticut's 2022 planning regions or Alaska's 2019 "
                f"Chugach/Copper River split, unlike several other wave scripts that face this problem with "
                f"other sources: NFIP still files every Connecticut and Alaska claim under the legacy codes "
                f"counties.geojson already carries. {null_county:,} rows ({START_YEAR}+) with no countyCode "
                f"at all, and {unresolvable:,} rows coded to US Virgin Islands/Guam/American Samoa/Northern "
                f"Mariana Islands (no geometry in the 3,220-county universe), were excluded from every "
                f"county's count — not folded into 0 or into a neighboring county. total_paid_usd sums "
                f"amountPaidOnBuildingClaim + amountPaidOnContentsClaim per claim, treating a blank "
                f"component as $0 (a claim can have coverage, and a payment, on only one of the two); "
                f"dollars are nominal, not inflation-adjusted. claims_last_10_years / "
                f"paid_last_10_years_usd use the file's own last 10 calendar years of loss "
                f"({last10_start}-{max_year}), not the pull date. worst_year is the yearOfLoss with the "
                f"most claims (ties broken to the earlier year). share_claims_outside_sfha_pct reads "
                f"ratedFloodZone, falling back to floodZoneCurrent when ratedFloodZone is blank; a zone "
                f"starting 'A' or 'V' (AE, AO, VE, A99, ...) is inside the Special Flood Hazard Area, 'B'/"
                f"'C'/'D'/'X' is outside; the measure is left blank for a county where fewer than half its "
                f"claims carry either zone field, rather than compute a share off an unrepresentative "
                f"handful. The NRI riverine field is named RFLD_* in the brief and in FEMA's older "
                f"documentation; the current v1.20 bulk county table (December 2025) renamed this hazard "
                f"'Inland Flooding' (prefix IFLD) — riverine_flood_risk_score reads IFLD_RISKS and "
                f"riverine_expected_annual_loss_usd reads IFLD_EALT; coastal_flood_risk_score reads "
                f"CFLD_RISKS, unchanged from the existing fema-nri-county dataset. NRI blanks ('Insufficient "
                f"Data', 'Not Applicable', empty cells) are left blank, never zeroed — a blank coastal score "
                f"on an interior county means the hazard does not apply, not that FEMA failed to measure "
                f"it. Separately, NRI_Table_Counties.csv itself keys Connecticut to the 2022 planning "
                f"regions (09110-09190) and Alaska to the 2019 Chugach/Copper River split (02063/02066) "
                f"rather than the legacy codes the claims file and counties.geojson use, so the eight "
                f"legacy Connecticut counties and Valdez-Cordova, AK (02261) have no NRI match at all — all "
                f"three NRI measures are blank for those 9 GEOIDs, not reapportioned from the new "
                f"boundaries, because an index score cannot be summed across a boundary split and "
                f"Connecticut's regions do not partition the old counties 1:1. claims_per_1000_housing_units, "
                f"the brief's first-choice primary measure, was dropped: "
                f"no county dataset in this repo (ACS housing tenure, the Census Gazetteer, or "
                f"counties.geojson's own TIGER properties) carries a total-housing-units column to divide "
                f"by, so the primary measure is the plain count claims_since_2000 instead."
            ),
            "licence": "public domain (OpenFEMA; FEMA National Risk Index)",
            "knownGaps": (
                "NFIP claims count INSURED losses only — uninsured flood damage is invisible here, and "
                "NFIP take-up is lowest in exactly the places coverage is not mandated (outside a mapped "
                "Special Flood Hazard Area, or wherever a community has opted out of the program), so a low "
                "claims count can mean low flood exposure OR low insurance penetration, and this file cannot "
                "tell the two apart. A claim is filed at the property, so a county's count tracks how many "
                "insured buildings it has as much as how often it floods — a dense, heavily-insured county "
                "will out-count a sparsely-insured one even at equal flood frequency. Dollars are nominal "
                "(not inflation-adjusted), so comparing a 2005 flood year to a 2025 one understates how much "
                "worse the later one really was in real terms. "
                f"{null_county:,} claims with no countyCode and claims from US Virgin Islands, Guam, "
                "American Samoa and the Northern Mariana Islands (no geometry in this map's 3,220-county "
                "universe) are excluded from every county total — this file's national claim count is "
                "therefore lower than OpenFEMA's own total. share_claims_outside_sfha_pct is blank for any "
                "county where the flood-zone field is missing on more than half its claims, which is common "
                "on older claims. The NRI riverine (Inland Flooding) and coastal scores are FEMA's MODELED "
                "risk, built from historical hazard frequency and exposed building value — they are not "
                "derived from this file's own claims history, and the two can disagree (a county can have a "
                "long claims history and a moderate model score, or vice versa, if its insured-building mix "
                "or modeled hazard frequency differs from its raw claim count). The three NRI measures are "
                "blank for all eight legacy Connecticut counties and for Valdez-Cordova, AK (02261): NRI's "
                "own county table publishes Connecticut under its 2022 planning regions and this corner of "
                "Alaska under its 2019 Chugach/Copper River split, neither of which maps cleanly onto the "
                "legacy boundaries this file and the map otherwise use, and nothing here guesses a "
                "reapportionment."
            ),
        },
        "layer": {
            "geometry": "county",
            "file": CSV_NAME,
            "geoKey": "GEOID",
            "valueKey": "claims_since_2000",
            "dataType": "count",
            "unit": "claims",
            "direction": "lower_better",
            "range": None,
            "name": f"Flood insurance claims since {START_YEAR} (NFIP)",
            "description": (
                f"Number of paid NFIP flood insurance claims filed in this county from {START_YEAR} to "
                f"{max_year}. A county with no claims shows 0 — OpenFEMA's claims file is FEMA's complete "
                f"record of paid claims, so absence here is a measured zero, not a gap."
            ),
            "source": "FEMA OpenFEMA NfipClaims v3",
            "year": max_year,
        },
        "measures": [
            {"valueKey": "claims_last_10_years", "name": f"Flood insurance claims, last 10 years ({last10_start}-{max_year})",
             "description": f"Paid NFIP claims filed from {last10_start} to {max_year}.",
             "unit": "claims", "direction": "lower_better", "dataType": "count"},
            {"valueKey": "total_paid_usd", "name": f"Total NFIP claims paid since {START_YEAR}",
             "description": f"Building plus contents claim payments, {START_YEAR}-{max_year}, nominal dollars.",
             "unit": "$", "direction": "lower_better", "dataType": "currency"},
            {"valueKey": "paid_last_10_years_usd", "name": f"NFIP claims paid, last 10 years ({last10_start}-{max_year})",
             "description": "Building plus contents claim payments over the most recent 10 years of loss, nominal dollars.",
             "unit": "$", "direction": "lower_better", "dataType": "currency"},
            {"valueKey": "worst_year_claims", "name": "Claims in the worst single year",
             "description": ("How many claims were filed in this county's single worst year of loss since "
                              f"{START_YEAR} (see worst_year for which year). Blank for a county with no "
                              "claims since 2000 — there is no worst year to report."),
             "unit": "claims", "direction": "lower_better", "dataType": "count"},
            {"valueKey": "years_with_claims", "name": f"Years with at least one claim since {START_YEAR}",
             "description": (f"Distinct calendar years since {START_YEAR} in which this county had at "
                              "least one paid claim — a real 0 for a county with no claims at all."),
             "unit": "years", "direction": "lower_better", "dataType": "count"},
            {"valueKey": "share_claims_outside_sfha_pct", "name": "Claims outside the mapped flood zone",
             "description": ("Share of claims (with a known flood zone) whose zone is NOT an A/V Special "
                              "Flood Hazard Area zone — flooding where FEMA's regulatory map said it "
                              "wouldn't. Blank where the zone field is missing on more than half a county's "
                              "claims."),
             "unit": "% of claims with a known zone", "direction": "lower_better", "dataType": "percentage"},
            {"valueKey": "riverine_flood_risk_score", "name": "Riverine (inland) flood risk score",
             "description": ("FEMA National Risk Index Inland Flooding hazard-type risk score, 0-100 "
                              "(FEMA's older documentation calls this hazard 'Riverine Flooding'; the "
                              "current release renamed it)."),
             "unit": "", "direction": "lower_better", "dataType": "index"},
            {"valueKey": "coastal_flood_risk_score", "name": "Coastal flood risk score",
             "description": "FEMA National Risk Index Coastal Flooding hazard-type risk score, 0-100.",
             "unit": "", "direction": "lower_better", "dataType": "index"},
            {"valueKey": "riverine_expected_annual_loss_usd", "name": "Riverine (inland) flood expected annual loss",
             "description": "FEMA National Risk Index modeled expected annual dollar loss from inland/riverine flooding.",
             "unit": "$", "direction": "lower_better", "dataType": "currency"},
        ],
        "rows": {
            "titleColumn": "county_name",
            "searchColumns": ["county_name", "state"],
            "keyColumn": "GEOID",
        },
    }
    json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
    print("\nstaged:", DEST)


if __name__ == "__main__":
    main()
