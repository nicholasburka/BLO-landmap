#!/usr/bin/env python3
"""Stage a national county roll-up of EPA-regulated/contaminated sites,
plus five of BLO's own held point layers, as one library dataset.

This is a roll-up of counts, not a feature pull. The three live EPA
ArcGIS services behind it are each queried with `groupByFieldsForStatistics`
(`outStatistics=[{count}]`) — one row per group, never one row per site — so
a ~2.3M-row national service costs the same handful of requests as a 64k-row
one. Every raw response is cached under download/epa-rollups/ before any
cleaning happens, so a re-run reads disk, not the network.

Services (field names confirmed against each layer's own `?f=json` before
writing this; `supportsStatistics` and `supportsPaginationOnAggregatedQueries`
confirmed True on all three):

* `epa-brownfields-acres` → Cleanups_in_my_Community_Sites/FeatureServer/0
  (64,471 points). Grouped by STATE_CODE + COUNTY_NAME (no FIPS on this
  layer) — 2 pages of up to 2,000 groups each (3,319 raw groups).
* `epa-echo-facilities` → ECHO_All_Media_Facilities/FeatureServer/0
  (2,306,411 points — 2,291,885 with curr_sv_flag='0', 14,526 with '1',
  confirmed by querying the flag's own distribution before use). Grouped by
  `fac_derived_stcty_fips`, which is ALREADY a 5-digit county FIPS on this
  layer (confirmed: Connecticut rows carry the legacy 09001.. 09015 codes,
  not the 2022 planning-region codes — the same vintage this file's own
  GEOID column uses, so no name matching is needed here at all). Two grouped
  queries: one `where=1=1` for the total, one `where=curr_sv_flag='1'` for
  significant violations. 2 pages each.
* `epa-ust-finder` → US_Underground_Storage_Tank_2019/FeatureServer. Layer 0
  (738k facility points) is NOT what this script groups: the service
  publishes its own pre-aggregated county rollup as layer 4
  ("Facilities_by_County", 3,142 rows — EPA's own per-county Facility_Count,
  already summed). Reading that instead of re-deriving the same sum from
  738k raw rows is the more respectful request, not a deviation from the
  brief's intent (one grouped-statistics-shaped answer either way) — fewer
  requests, same number, and it is EPA's own aggregation rather than ours.

Both state/county-named sources (brownfields, UST) are matched to GEOID with
the SAME matcher fetch-padus-county-stats.py built: fold (NFKD accent strip
+ lowercase), try the name unstripped first, then with a trailing
County/Parish/Borough/Census Area/Municipality/City/city suffix stripped,
disambiguate a same-state multi-match (Baltimore, Richmond VA, St. Louis
MO — each a county AND an independent city) by whether the suffix word was
"city". Two things these sources need beyond PAD-US's matcher:
  1. BOTH EPA sources also carry noticeable text mess in the join columns —
     a "county" literally already appended ("Baltimore County" in UST,
     "MIDDLESEX COUNTY" in brownfields), a period dropped ("ST LOUIS"), or
     "Saint" spelled out ("SAINT LOUIS CITY") — so periods are folded away
     too (padus kept them; these sources need the extra fold) and a
     leading/standalone "saint" token is normalised to "st" before matching.
  2. The brownfields layer's STATE_CODE is sometimes simply wrong for its
     COUNTY_NAME (e.g. "RED WILLOW" — a Nebraska county — tagged STATE_CODE
     "CT"). These fail to resolve honestly (no Connecticut county named Red
     Willow exists) and are counted as unmatched, not patched: EPA's error,
     not this script's to silently fix.

counties.geojson carries 3,220 features — the 50 states + DC + Puerto Rico's
78 municipios (STATEFP 72), confirmed directly here because the PAD-US
script's comment ("VI/GU/PR/AS/MP are out of scope on purpose") no longer
holds for the file as it stands today.

Zero vs. blank, decided and documented per column (never guessed per county
beyond the two vintage/coverage carve-outs below):
* `echo_facilities` / `echo_significant_violations`: the grouped query is
  `where=1=1` / `where=curr_sv_flag='1'` with no state filter at all, and
  ECHO is confirmed to cover Puerto Rico (6,836 PR-state facilities) on the
  SAME legacy-FIPS vintage counties.geojson uses. True national coverage →
  every county absent from the matched rows is a real computed 0.
* `brownfield_sites`: the grouped query is likewise `where=1=1` and the
  layer is confirmed to carry a PR state code with real rows. True national
  coverage → absent means 0, including every PR municipio.
* `ust_facilities`: the Facilities_by_County layer enumerates exactly 51
  "states" (50 + DC) and ZERO Puerto Rico rows (confirmed: layer 0 also
  returns a 0 count for State='PR'/'Puerto Rico'). The service simply does
  not cover PR — so PR's 78 GEOIDs are BLANK for this column, not 0; every
  other county gets the matched count or a true 0 (the 3,142 rows is an
  exact 1:1 count against the 3,142 non-PR counties in counties.geojson,
  i.e. this is a complete enumeration of the 50+DC domain).
* `superfund_sites` / `power_plants` / `data_centers` / `coal_mines` /
  `landfill_gas_projects`: BLO's own already-held point files, rolled up by
  point-in-county over counties.geojson itself (exhaustive by construction —
  every point is tested against every county, nothing is state-scoped) → 0
  is a real computed zero everywhere a point did not land, including PR.
  `coal-mines.geojson` already carries a GEOID property (derived at
  ingestion from MINE_STATE+FIPS_COUNT, documented in its own meta.json) —
  used directly, no point-in-polygon needed for that one file.

Connecticut is the one county-identity problem no matching fixes: FEMA NRI
(the population source for the per-10k-residents measure) was republished
on the 2022 CT planning-region GEOIDs (09110..09190), not the legacy county
GEOIDs (09001..09015) counties.geojson still draws. The two vintages share
no GEOID at all, so `sites_per_10k_residents` is BLANK for CT's 8 counties
— there is no population to divide by, not a measurement failure. The
service counts for CT's 8 legacy counties are NOT blanked (brownfields,
ECHO and UST Finder's own county text all resolve to the legacy vintage
directly, matching counties.geojson) — only the per-capita measure is
blocked, by the missing denominator alone.

Point-in-polygon: a Python port of src/lib/pointRollup.ts's ray-cast
(half-open edge rule, even-odd ring parity so a MultiPolygon's holes still
cancel correctly without needing to know which ring is which), bucketed by
whole-degree grid cell for speed. Same algorithm, not just the same idea,
so a point counted here would land in the same county the map's own rollup
would put it in.

Nothing is pushed here.
"""
import csv
import json
import math
import os
import re
import time
import unicodedata
import urllib.parse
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
CACHE = os.path.join(HERE, "epa-rollups")
NATL_MAP = f"{REPO_ROOT}"
COUNTIES_GEOJSON = f"{NATL_MAP}/public/datasets/geographic/counties.geojson"
OWN_DATASETS = f"{NATL_MAP}/server/library-data/library/datasets"
FEMA_POP_CSV = f"{STAGING_ROOT}/wave1/library/datasets/fema-nri-county/fema-nri-2025.csv"
DEST = f"{STAGING_ROOT}/wave4/library/datasets/regulated-sites-county"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}
FETCHED = "2026-12-08"

BROWNFIELDS_BASE = "https://services.arcgis.com/cJ9YHowT8TU7DUyn/arcgis/rest/services/Cleanups_in_my_Community_Sites/FeatureServer/0"
ECHO_BASE = "https://services.arcgis.com/cJ9YHowT8TU7DUyn/arcgis/rest/services/ECHO_All_Media_Facilities/FeatureServer/0"
UST_COUNTY_BASE = "https://services.arcgis.com/cJ9YHowT8TU7DUyn/arcgis/rest/services/US_Underground_Storage_Tank_2019/FeatureServer/4"


def get(url, tries=4):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
                return json.loads(r.read().decode())
        except Exception:
            if n == tries - 1:
                raise
            time.sleep(2 ** n)


def fetch_grouped(base, where, group_fields, cache_stub, order_by):
    """Page a groupByFieldsForStatistics count query via resultOffset.
    Caches the merged feature list to epa-rollups/<cache_stub>.json and each
    raw page to epa-rollups/<cache_stub>_pNNN.json. Returns the merged list."""
    merged_path = os.path.join(CACHE, f"{cache_stub}.json")
    if os.path.exists(merged_path) and os.path.getsize(merged_path) > 0:
        return json.load(open(merged_path))
    feats, offset, page_n = [], 0, 0
    while True:
        page_path = os.path.join(CACHE, f"{cache_stub}_p{page_n:03d}.json")
        if os.path.exists(page_path) and os.path.getsize(page_path) > 0:
            batch = json.load(open(page_path))
            exceeded = len(batch) >= 2000  # can't recover the real flag from a cached page; 2000 is every service's page cap here
        else:
            qs = {
                "where": where,
                "returnGeometry": "false",
                "groupByFieldsForStatistics": group_fields,
                "outStatistics": json.dumps([{"statisticType": "count", "onStatisticField": "OBJECTID", "outStatisticFieldName": "n"}]),
                "orderByFields": order_by,
                "resultOffset": offset,
                "f": "json",
            }
            d = get(f"{base}/query?{urllib.parse.urlencode(qs)}")
            if "error" in d:
                raise RuntimeError(f"{cache_stub} page {page_n}: {d['error']}")
            batch = d.get("features") or []
            json.dump(batch, open(page_path, "w"))
            exceeded = bool(d.get("exceededTransferLimit"))
            time.sleep(0.5)  # one page at a time, be polite
        feats += batch
        page_n += 1
        if not exceeded or not batch:
            break
        offset += len(batch)
    json.dump(feats, open(merged_path, "w"))
    return feats


def fetch_all_rows(base, out_fields, cache_stub, order_by):
    """Page a plain (non-grouped) query of a small layer, same caching shape."""
    merged_path = os.path.join(CACHE, f"{cache_stub}.json")
    if os.path.exists(merged_path) and os.path.getsize(merged_path) > 0:
        return json.load(open(merged_path))
    feats, offset, page_n = [], 0, 0
    while True:
        page_path = os.path.join(CACHE, f"{cache_stub}_p{page_n:03d}.json")
        if os.path.exists(page_path) and os.path.getsize(page_path) > 0:
            batch = json.load(open(page_path))
        else:
            qs = {
                "where": "1=1",
                "outFields": out_fields,
                "returnGeometry": "false",
                "orderByFields": order_by,
                "resultOffset": offset,
                "resultRecordCount": 2000,
                "f": "json",
            }
            d = get(f"{base}/query?{urllib.parse.urlencode(qs)}")
            if "error" in d:
                raise RuntimeError(f"{cache_stub} page {page_n}: {d['error']}")
            batch = d.get("features") or []
            json.dump(batch, open(page_path, "w"))
            time.sleep(0.5)
        feats += batch
        page_n += 1
        if len(batch) < 2000:
            break
        offset += len(batch)
    json.dump(feats, open(merged_path, "w"))
    return feats


# --- county name matcher (adapted from fetch-padus-county-stats.py) --------

STATE_FIPS = {
    "AL": "01", "AK": "02", "AZ": "04", "AR": "05", "CA": "06", "CO": "08", "CT": "09",
    "DE": "10", "DC": "11", "FL": "12", "GA": "13", "HI": "15", "ID": "16", "IL": "17",
    "IN": "18", "IA": "19", "KS": "20", "KY": "21", "LA": "22", "ME": "23", "MD": "24",
    "MA": "25", "MI": "26", "MN": "27", "MS": "28", "MO": "29", "MT": "30", "NE": "31",
    "NV": "32", "NH": "33", "NJ": "34", "NM": "35", "NY": "36", "NC": "37", "ND": "38",
    "OH": "39", "OK": "40", "OR": "41", "PA": "42", "RI": "44", "SC": "45", "SD": "46",
    "TN": "47", "TX": "48", "UT": "49", "VT": "50", "VA": "51", "WA": "53", "WV": "54",
    "WI": "55", "WY": "56", "PR": "72",
}  # 50 states + DC + Puerto Rico — matches counties.geojson's actual coverage
   # (3,220 features, confirmed directly: STATEFP 72 carries PR's 78 municipios).
   # AS/GU/MP/VI/AP/UM and a blank code are genuinely out of scope (not in the file).

STATE_NAME_TO_FIPS = {
    "Alabama": "01", "Alaska": "02", "Arizona": "04", "Arkansas": "05", "California": "06",
    "Colorado": "08", "Connecticut": "09", "Delaware": "10", "District of Columbia": "11",
    "Florida": "12", "Georgia": "13", "Hawaii": "15", "Idaho": "16", "Illinois": "17",
    "Indiana": "18", "Iowa": "19", "Kansas": "20", "Kentucky": "21", "Louisiana": "22",
    "Maine": "23", "Maryland": "24", "Massachusetts": "25", "Michigan": "26", "Minnesota": "27",
    "Mississippi": "28", "Missouri": "29", "Montana": "30", "Nebraska": "31", "Nevada": "32",
    "New Hampshire": "33", "New Jersey": "34", "New Mexico": "35", "New York": "36",
    "North Carolina": "37", "North Dakota": "38", "Ohio": "39", "Oklahoma": "40", "Oregon": "41",
    "Pennsylvania": "42", "Rhode Island": "44", "South Carolina": "45", "South Dakota": "46",
    "Tennessee": "47", "Texas": "48", "Utah": "49", "Vermont": "50", "Virginia": "51",
    "Washington": "53", "West Virginia": "54", "Wisconsin": "55", "Wyoming": "56",
    "Puerto Rico": "72",
}

SUFFIXES = ["city and borough", "census area", "borough", "municipality", "parish", "county", "city"]

# Narrow, state-scoped abbreviation fixes confirmed by hand against the
# brownfields unmatched list — not a general fuzzy matcher. (FIPS, folded
# abbreviation) -> the folded real name. "HILLS" appeared as a literal
# COUNTY_NAME truncation in both Florida and New Hampshire's Hillsborough
# county rows (24 + 13 records) — no other candidate exists in either state.
NAME_ALIASES = {
    ("12", "hills"): "hillsborough",
    ("33", "hills"): "hillsborough",
}


def unmojibake(s: str) -> str:
    """Repair UTF-8-decoded-as-Latin-1-then-re-encoded text — confirmed on
    UST Finder's "DoÃ±a Ana" (New Mexico), which is "Doña Ana"
    whose UTF-8 bytes for ñ (0xC3 0xB1) were each read back as a separate
    Latin-1 character. The round trip (encode latin-1, decode utf-8) only
    succeeds when the string really is double-encoded this way, so it is
    safe to attempt unconditionally and keep the original on failure."""
    try:
        fixed = s.encode("latin-1").decode("utf-8")
    except (UnicodeDecodeError, UnicodeEncodeError):
        return s
    return fixed if fixed != s else s


def fold(s: str) -> str:
    """Accent-, case-, period- and Saint/St-insensitive compare key. Periods
    are stripped (these EPA sources drop them inconsistently — "ST LOUIS" vs
    "St. Louis") and a standalone "saint" token is normalised to "st" ("SAINT
    LOUIS CITY" vs "St. Louis city") — both extra steps beyond PAD-US's
    fold(), which this diverges from because these sources are messier than
    PAD-US was. Apostrophes are kept, same reason PAD-US kept them (Prince
    George vs Prince George's are different counties)."""
    s = unmojibake(s)
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = s.replace(".", "").replace("-", " ")
    s = re.sub(r"\bsaint\b", "st", s.lower())
    s = " ".join(s.split())
    if s.startswith("city of "):
        s = s[len("city of "):]
    return s


def nospace(folded: str) -> str:
    return folded.replace(" ", "")


def noapos(folded: str) -> str:
    return folded.replace("'", "")


def strip_suffix(folded_name: str):
    for suf in SUFFIXES:
        if folded_name.endswith(" " + suf):
            return folded_name[: -(len(suf) + 1)], suf
    return folded_name, None


def build_county_index():
    counties = json.load(open(COUNTIES_GEOJSON))["features"]
    by_state_name, by_state_name_nospace, by_state_name_noapos, by_geoid = {}, {}, {}, {}
    for feat in counties:
        p = feat["properties"]
        by_geoid[p["GEOID"]] = p
        folded = fold(p["NAME"])
        by_state_name.setdefault((p["STATEFP"], folded), []).append(p)
        by_state_name_nospace.setdefault((p["STATEFP"], nospace(folded)), []).append(p)
        by_state_name_noapos.setdefault((p["STATEFP"], noapos(folded)), []).append(p)
    return counties, by_state_name, by_state_name_nospace, by_state_name_noapos, by_geoid


def make_resolver(by_state_name, by_state_name_nospace, by_state_name_noapos):
    def resolve(name_part: str, state_fips: str):
        """(name_part, state_fips) -> (GEOID or None, reason)."""
        if not state_fips:
            return None, "out of scope (no state)"
        folded = fold(name_part)
        folded = NAME_ALIASES.get((state_fips, folded), folded)
        stripped, suffix_word = strip_suffix(folded)
        for candidate, hint in ((folded, None), (stripped, suffix_word)):
            if not candidate:
                continue
            matches = by_state_name.get((state_fips, candidate), [])
            if len(matches) == 1:
                return matches[0]["GEOID"], "ok"
            if len(matches) > 1:
                if hint == "city":
                    picked = [m for m in matches if m["LSAD"] == "25"]
                elif hint is not None:
                    picked = [m for m in matches if m["LSAD"] != "25"]
                else:
                    picked = matches
                if len(picked) == 1:
                    return picked[0]["GEOID"], "ok (disambiguated)"
        # Last resort, two independent normalisations tried in turn:
        # internal spaces removed (UST Finder's "La Salle" vs the Census
        # name "LaSalle", Louisiana's only LSAD-15 parish spelled that way),
        # then apostrophes removed (brownfields' "PRINCE GEORGES" / "SAINT
        # MARYS" vs "Prince George's" MD / "St. Mary's" MD — safe because
        # the state is already fixed, so this never risks the VA "Prince
        # George" / MD "Prince George's" collision PAD-US's apostrophe-
        # keeping fold() was written to avoid).
        for index, norm in ((by_state_name_nospace, nospace), (by_state_name_noapos, noapos)):
            for candidate in (norm(folded), norm(stripped)):
                matches = index.get((state_fips, candidate), [])
                if len(matches) == 1:
                    return matches[0]["GEOID"], "ok (normalised)"
        return None, "no match"
    return resolve


# --- point-in-polygon (port of src/lib/pointRollup.ts) ---------------------

def rings_of(feature):
    geom = feature.get("geometry")
    if not geom:
        return []
    if geom["type"] == "Polygon":
        return geom["coordinates"]
    if geom["type"] == "MultiPolygon":
        return [ring for poly in geom["coordinates"] for ring in poly]
    return []


def in_ring(x, y, ring):
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def in_shape(x, y, shape):
    if x < shape["minX"] or x > shape["maxX"] or y < shape["minY"] or y > shape["maxY"]:
        return False
    crossings = sum(1 for ring in shape["rings"] if in_ring(x, y, ring))
    return crossings % 2 == 1


def index_counties(counties):
    grid = {}
    shapes = []
    for feat in counties:
        geoid = feat["properties"]["GEOID"]
        rings = rings_of(feat)
        if not rings:
            continue
        min_x = min_y = math.inf
        max_x = max_y = -math.inf
        for ring in rings:
            for x, y in ring:
                min_x, max_x = min(min_x, x), max(max_x, x)
                min_y, max_y = min(min_y, y), max(max_y, y)
        shape = {"geoid": geoid, "rings": rings, "minX": min_x, "minY": min_y, "maxX": max_x, "maxY": max_y}
        shapes.append(shape)
        for cx in range(math.floor(min_x), math.floor(max_x) + 1):
            for cy in range(math.floor(min_y), math.floor(max_y) + 1):
                grid.setdefault((cx, cy), []).append(shape)
    return grid


def count_points_by_county(points, grid):
    """points: iterable of (lng, lat). Returns (counts dict, placed, unplaced)."""
    counts, placed, unplaced = {}, 0, 0
    for x, y in points:
        if x is None or y is None or not math.isfinite(x) or not math.isfinite(y):
            unplaced += 1
            continue
        candidates = grid.get((math.floor(x), math.floor(y)), [])
        hit = next((s for s in candidates if in_shape(x, y, s)), None)
        if not hit:
            unplaced += 1
            continue
        counts[hit["geoid"]] = counts.get(hit["geoid"], 0) + 1
        placed += 1
    return counts, placed, unplaced


def main():
    os.makedirs(CACHE, exist_ok=True)
    counties, by_state_name, by_state_name_nospace, by_state_name_noapos, by_geoid = build_county_index()
    resolve = make_resolver(by_state_name, by_state_name_nospace, by_state_name_noapos)
    grid = index_counties(counties)
    report = []

    # population (for sites_per_10k_residents) — direct GEOID join, CT's 8
    # legacy GEOIDs genuinely absent (FEMA NRI is on the 2022 CT planning
    # regions; see module docstring).
    population = {}
    with open(FEMA_POP_CSV, newline="") as fh:
        for row in csv.DictReader(fh):
            population[row["GEOID"]] = int(row["POPULATION"]) if row["POPULATION"] else None

    # ---- 1. brownfields: grouped STATE_CODE,COUNTY_NAME --------------------
    bf_groups = fetch_grouped(BROWNFIELDS_BASE, "1=1", "STATE_CODE,COUNTY_NAME", "brownfields_state_county", "STATE_CODE,COUNTY_NAME")
    bf_total = sum(g["attributes"]["n"] for g in bf_groups)
    brownfield_sites = {}
    bf_unmatched, bf_out_of_scope, bf_no_county = [], 0, 0
    for g in bf_groups:
        a = g["attributes"]
        code, name, n = a["STATE_CODE"], (a["COUNTY_NAME"] or "").strip(), a["n"]
        if not name or name.upper() == "-- NOT DEFINED --":
            bf_no_county += n
            continue
        fips = STATE_FIPS.get(code)
        if not fips:
            bf_out_of_scope += n
            continue
        geoid, reason = resolve(name, fips)
        if geoid:
            brownfield_sites[geoid] = brownfield_sites.get(geoid, 0) + n
        else:
            bf_unmatched.append((code, name, n, reason))
    report.append(("brownfields (CIMC Sites)", {
        "requests": f"{len([f for f in os.listdir(CACHE) if f.startswith('brownfields_state_county_p')])} grouped pages",
        "total_rows": bf_total,
        "matched_rows": bf_total - sum(u[2] for u in bf_unmatched) - bf_out_of_scope - bf_no_county,
        "unmatched_groups": len(bf_unmatched),
        "unmatched_rows": sum(u[2] for u in bf_unmatched),
        "out_of_scope_rows": bf_out_of_scope,
        "no_county_rows": bf_no_county,
        "counties_matched": len(brownfield_sites),
    }))

    # ---- 2. ECHO: direct FIPS join, two grouped queries --------------------
    echo_total_groups = fetch_grouped(ECHO_BASE, "1=1", "fac_derived_stcty_fips", "echo_total_by_fips", "fac_derived_stcty_fips")
    echo_sv_groups = fetch_grouped(ECHO_BASE, "curr_sv_flag='1'", "fac_derived_stcty_fips", "echo_sv_by_fips", "fac_derived_stcty_fips")
    echo_facilities, echo_significant_violations = {}, {}
    echo_null_fips, echo_bad_fips = 0, []
    for g in echo_total_groups:
        a = g["attributes"]
        fips, n = a["fac_derived_stcty_fips"], a["n"]
        if not fips:
            echo_null_fips += n
            continue
        fips = str(fips).zfill(5)
        if fips in by_geoid:
            echo_facilities[fips] = echo_facilities.get(fips, 0) + n
        else:
            echo_bad_fips.append((fips, n))
    for g in echo_sv_groups:
        a = g["attributes"]
        fips, n = a["fac_derived_stcty_fips"], a["n"]
        if fips and str(fips).zfill(5) in by_geoid:
            fips = str(fips).zfill(5)
            echo_significant_violations[fips] = echo_significant_violations.get(fips, 0) + n
    report.append(("ECHO all-media facilities", {
        "requests": "2 grouped queries (total, significant-violation), paged",
        "total_facilities": sum(g["attributes"]["n"] for g in echo_total_groups),
        "null_fips_facilities": echo_null_fips,
        "bad_fips_groups": echo_bad_fips[:10],
        "counties_matched": len(echo_facilities),
        "counties_with_sv": len(echo_significant_violations),
        "total_sv_facilities": sum(g["attributes"]["n"] for g in echo_sv_groups),
    }))

    # ---- 3. UST Finder: EPA's own Facilities_by_County rollup --------------
    ust_rows = fetch_all_rows(UST_COUNTY_BASE, "County,State,Facility_Count", "ust_facilities_by_county", "State,County")
    ust_facilities = {}
    ust_unmatched = []
    for f in ust_rows:
        a = f["attributes"]
        county, state, n = a["County"], a["State"], a["Facility_Count"] or 0
        fips = STATE_NAME_TO_FIPS.get(state)
        if not fips:
            ust_unmatched.append((county, state, n, "unknown state"))
            continue
        geoid, reason = resolve(county, fips)
        if geoid:
            ust_facilities[geoid] = ust_facilities.get(geoid, 0) + n
        else:
            ust_unmatched.append((county, state, n, reason))
    report.append(("UST Finder (Facilities_by_County rollup)", {
        "requests": "layer 4 (Facilities_by_County), 2 pages (3,142 rows)",
        "rows": len(ust_rows),
        "matched_rows": len(ust_rows) - len(ust_unmatched),
        "unmatched_rows": ust_unmatched,
        "counties_matched": len(ust_facilities),
        "pr_coverage": "none — confirmed 0 PR facilities on layer 0 and no Puerto Rico in layer 4's 51 states",
    }))

    # ---- 4. BLO's own held point layers: point-in-county -------------------
    def rollup_csv(path, lat_key, lng_key):
        pts = []
        with open(path, newline="") as fh:
            for row in csv.DictReader(fh):
                try:
                    pts.append((float(row[lng_key]), float(row[lat_key])))
                except (ValueError, TypeError):
                    pts.append((None, None))
        return count_points_by_county(pts, grid)

    def rollup_geojson_points(path):
        d = json.load(open(path))
        pts = [(f["geometry"]["coordinates"][0], f["geometry"]["coordinates"][1]) for f in d["features"] if f.get("geometry")]
        return count_points_by_county(pts, grid)

    superfund_counts, superfund_placed, superfund_unplaced = rollup_csv(
        f"{OWN_DATASETS}/superfund-npl-sites/superfund-npl-sites.csv", "Latitude", "Longitude")
    datacenter_counts, dc_placed, dc_unplaced = rollup_csv(
        f"{OWN_DATASETS}/data-centers-fractracker/data-centers.csv", "lat", "lng")
    landfill_counts, lf_placed, lf_unplaced = rollup_csv(
        f"{OWN_DATASETS}/landfill-gas-projects-lmop/landfill-gas-projects-lmop.csv", "Latitude", "Longitude")
    powerplant_counts, pp_placed, pp_unplaced = rollup_geojson_points(f"{OWN_DATASETS}/power-plants/power-plants.geojson")

    # coal mines already carry a GEOID (derived at ingestion from state+county FIPS) — use directly
    coal = json.load(open(f"{OWN_DATASETS}/coal-mines/coal-mines.geojson"))
    coal_counts = {}
    for f in coal["features"]:
        g = f["properties"].get("GEOID")
        if g:
            coal_counts[g] = coal_counts.get(g, 0) + 1

    report.append(("BLO-held point layers (point-in-county)", {
        "superfund_sites": {"placed": superfund_placed, "unplaced": superfund_unplaced, "counties": len(superfund_counts)},
        "data_centers": {"placed": dc_placed, "unplaced": dc_unplaced, "counties": len(datacenter_counts)},
        "landfill_gas_projects": {"placed": lf_placed, "unplaced": lf_unplaced, "counties": len(landfill_counts)},
        "power_plants": {"placed": pp_placed, "unplaced": pp_unplaced, "counties": len(powerplant_counts)},
        "coal_mines": {"total_features": len(coal["features"]), "counties": len(coal_counts), "method": "direct GEOID property, no point-in-polygon"},
    }))

    # ---- 5. assemble the county table --------------------------------------
    PR_GEOIDS = {g for g in by_geoid if g.startswith("72")}
    CT_LEGACY_GEOIDS = {g for g in by_geoid if g.startswith("09")}

    rows = []
    for geoid in sorted(by_geoid):
        p = by_geoid[geoid]
        fips_state = geoid[:2]
        state_abbrev = next((code for code, f in STATE_FIPS.items() if f == fips_state), "")

        ust = "" if geoid in PR_GEOIDS else ust_facilities.get(geoid, 0)

        pop = population.get(geoid)
        numerator_parts = [brownfield_sites.get(geoid, 0)]
        if ust != "":
            numerator_parts.append(ust)
        superfund = superfund_counts.get(geoid, 0)
        numerator_parts.append(superfund)
        if pop and ust != "":
            per_10k = round(sum(numerator_parts) / pop * 10000, 3)
        else:
            per_10k = ""

        rows.append({
            "GEOID": geoid,
            "state": state_abbrev,
            "county_name": p["NAME"],
            "superfund_sites": superfund,
            "brownfield_sites": brownfield_sites.get(geoid, 0),
            "ust_facilities": ust,
            "echo_facilities": echo_facilities.get(geoid, 0),
            "echo_significant_violations": echo_significant_violations.get(geoid, 0),
            "power_plants": powerplant_counts.get(geoid, 0),
            "data_centers": datacenter_counts.get(geoid, 0),
            "coal_mines": coal_counts.get(geoid, 0),
            "landfill_gas_projects": landfill_counts.get(geoid, 0),
            "sites_per_10k_residents": per_10k,
        })

    os.makedirs(DEST, exist_ok=True)
    FIELDS = ["GEOID", "state", "county_name", "superfund_sites", "brownfield_sites", "ust_facilities",
              "echo_facilities", "echo_significant_violations", "power_plants", "data_centers", "coal_mines",
              "landfill_gas_projects", "sites_per_10k_residents"]
    with open(os.path.join(DEST, "regulated-sites-county.csv"), "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)

    print(f"wrote {len(rows):,} county rows")
    print()
    for name, info in report:
        print(f"--- {name} ---")
        print(json.dumps(info, indent=2, default=str)[:3000])
        print()

    top5 = sorted((r for r in rows if r["sites_per_10k_residents"] != ""),
                  key=lambda r: -r["sites_per_10k_residents"])[:5]
    print("top 5 counties by sites_per_10k_residents:")
    for r in top5:
        print(f"  {r['county_name']}, {r['state']} ({r['GEOID']}): {r['sites_per_10k_residents']}")

    bf_unmatched_path = os.path.join(CACHE, "brownfields_unmatched.json")
    json.dump(bf_unmatched, open(bf_unmatched_path, "w"), indent=2)
    ust_unmatched_path = os.path.join(CACHE, "ust_unmatched.json")
    json.dump(ust_unmatched, open(ust_unmatched_path, "w"), indent=2)
    echo_bad_fips_path = os.path.join(CACHE, "echo_bad_fips.json")
    json.dump(echo_bad_fips, open(echo_bad_fips_path, "w"), indent=2)
    print()
    print(f"brownfields unmatched written to {bf_unmatched_path} ({len(bf_unmatched)} groups)")
    print(f"UST unmatched written to {ust_unmatched_path} ({len(ust_unmatched)} rows)")
    print(f"ECHO bad-fips groups written to {echo_bad_fips_path} ({len(echo_bad_fips)} groups)")


if __name__ == "__main__":
    main()
