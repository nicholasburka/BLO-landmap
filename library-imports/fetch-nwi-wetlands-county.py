#!/usr/bin/env python3
"""Roll the USFWS National Wetlands Inventory up to a wetland share per county.

Source: the NWI's own public ArcGIS map service, layer 0 ("Wetlands"),
https://fwspublicservices.wim.usgs.gov/wetlandsmapservice/rest/services/
Wetlands/MapServer/0 — the same service the library's
`usfws-national-wetlands-inventory` source entry already lists under
`access[type=arcgis]`, and the same one the map's Replicate action hits for a
point. This script replicates it at county granularity.

The layer's REST metadata, read 2026-12-08:

    currentVersion   11.5          capabilities      Map,Query,Data
    geometryType     esriGeometryPolygon             maxRecordCount 500
    supportsStatistics true        supportsDistinct  true
    service SR       wkid 102100 / latestWkid 3857 (Web Mercator)
    fields           OBJECTID, Shape, Shape_Length, Shape_Area, GlobalID,
                     ATTRIBUTE, WETLAND_TYPE, QAQC_CODE, ACRES
    layer /metadata  <Esri><CreaDate>20260925</CreaDate>  (the only date the
                     service states anywhere; service/layer `description`,
                     `copyrightText` and `documentInfo` are all empty)

`maxRecordCount` 500 is irrelevant here: we never ask for features. Every
county is ONE request that asks the server to do the arithmetic —
`outStatistics` sum(ACRES) with `groupByFieldsForStatistics=WETLAND_TYPE`
and `returnGeometry=false` — so the answer is at most ten small rows no
matter how many wetland polygons the county holds (North Slope AK returns
eight rows summarising 765,697 polygons).

WETLAND_TYPE's real vocabulary, from the layer itself
(`returnDistinctValues=true` over `where=1=1`, one 44-second full scan on
2026-12-08 — do not repeat it, the ten values are frozen in WETLAND, WATER
and UNCLASSIFIED below):

    Freshwater Emergent Wetland        Lake
    Freshwater Forested/Shrub Wetland  Riverine
    Freshwater Pond                    Estuarine and Marine Deepwater
    Estuarine and Marine Wetland       Other
                                       Lacustrine
                                       NA

Note the last three. "Other", "Lacustrine" and "NA" are NOT in the brief's
expected list and are counted in NEITHER published total — they are summed
separately into the run log so the omission is measured rather than
guessed at. "Other" is the only one of the three that is common (Harris TX:
18,375 acres over 459 polygons).

WHAT COUNTS AS WETLAND HERE

`wetland_pct`, the primary measure, is the four VEGETATED/wetland classes
only — Freshwater Emergent, Freshwater Forested/Shrub, Freshwater Pond and
Estuarine and Marine Wetland. Open water is deliberately NOT wetland in
this layer: Lake, Riverine and Estuarine and Marine Deepwater are reported
beside it as `open_water_acres` / `open_water_pct` and never folded in. The
reason is that the primary measure is meant to read as "how much of this
county is soggy ground" — land whose development runs into a Clean Water
Act Section 404 problem — and a county's share of open bay or river
channel answers a different question. Freshwater Pond stays on the wetland
side because NWI's Palustrine pond class is small, vegetated-fringe water
inside the wetland complex, not open water.

GEOMETRY AND THE DENOMINATOR

County polygons come from the repo's own Mapbox source,
`public/datasets/geographic/counties.geojson` (cb_2017_us_county_20m, 3,220
features, `crs` urn:ogc:def:crs:OGC:1.3:CRS84 → `inSR=4326`), NOT from a
fresh TIGER download: it is the geometry the client actually draws, so a
row here lands on exactly the shape the reader sees. It is the 20m
generalised cartographic boundary, which keeps the POST bodies tiny (mean
17 vertices per county, max 377 for Aleutians West AK, so ~1-8 KB of
geometry) at the cost of a coarse county edge — see knownGaps.

The denominator is county LAND area (`ALAND`, m²) from the Census 2023
Gazetteer counties file, cached under census-gazetteer/. Land, not land +
water, because the measure is a share of the county's ground. 3,211 of the
3,220 GEOIDs match the 2023 Gazetteer; the nine that do not are the eight
legacy Connecticut counties (09001-09015, which Census replaced with nine
planning regions 09110-09190 in 2023) and Valdez-Cordova AK (02261, split
into Chugach 02063 and Copper River 02066 in 2019). Those nine fall back to
the geojson feature's OWN `ALAND`, which is the 2017 TIGER figure for the
same 2017 boundary we queried with — internally consistent, just older. The
eleven Gazetteer GEOIDs with no geometry in the repo's file get no row at
all; they cannot be queried and they are not on the map.

INTERSECTS, NOT CLIP

`spatialRel=esriSpatialRelIntersects` with the server summing whole
polygons' `ACRES` means a wetland polygon straddling a county line is
counted IN FULL on BOTH sides, and an offshore polygon that merely touches
the county is counted in full too. This is what makes coastal shares
explode: San Francisco County returns 253,119 acres of Estuarine and Marine
Deepwater against 29,886 acres of county land (843%), because two enormous
bay polygons touch the shoreline. It barely moves the primary measure there
(0.97%) but it does push `wetland_pct` past 100 in the marsh counties —
Monroe FL is the extreme. The service has no server-side clip for a
statistics query; getting a true clipped figure means downloading the
state geodatabases and intersecting locally, which is the multi-gigabyte
job this roll-up exists to avoid.

BLANK IS NOT ZERO

Three outcomes per county, kept distinct in the CSV:

* the service answers with rows                  -> the numbers
* the service answers with NO rows, and other
  counties in the same state DID return rows     -> 0 (NWI is a complete
  inventory where it is mapped, so an empty answer inside a mapped state is
  a real absence of wetland, not a gap)
* the query failed after 6 attempts, or the
  county's whole state returned nothing anywhere  -> BLANK, and
  `fetch_failed=Y` for the failure case only

BEING A GOOD CITIZEN

One request per county, 3,220 of them, each 2-3 seconds (27s for North
Slope AK). A browser-like UA carrying nick@claimant.us, a 1.2s pause
between requests, exponential backoff (2/4/8/16/32/64s) on 429, 5xx and
timeouts, and an on-disk cache of one JSON per GEOID under
nwi-county-pages/ so the run is resumable and a re-run costs the service
nothing. The script aborts itself if the service looks strained — 10
consecutive hard failures, or a mean latency over the last 20 requests
above 60s — rather than hammering it.

USAGE

    python3 fetch-nwi-wetlands-county.py --sample 20   # stratified probe
    python3 fetch-nwi-wetlands-county.py               # full run, resumable
    python3 fetch-nwi-wetlands-county.py --assemble     # cache -> CSV + meta

`--assemble` reads ONLY the cache and writes the staged CSV and meta.json,
so the last stage can be re-run later, after a fix, or after a second pass
has filled in failures, without touching the network at all.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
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


# --------------------------------------------------------------------------
# Paths
# --------------------------------------------------------------------------

REPO = f"{REPO_ROOT}"
STAGING = f"{STAGING_ROOT}"
DOWNLOAD = os.path.join(STAGING, "download")

COUNTIES_GEOJSON = os.path.join(REPO, "public/datasets/geographic/counties.geojson")
CACHE_DIR = os.path.join(DOWNLOAD, "nwi-county-pages")
GAZ_DIR = os.path.join(DOWNLOAD, "census-gazetteer")
GAZ_TXT = os.path.join(GAZ_DIR, "2023_Gaz_counties_national.txt")
GAZ_ZIP_URL = (
    "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/"
    "2023_Gazetteer/2023_Gaz_counties_national.zip"
)

OUT_DIR = os.path.join(STAGING, "wave5/library/datasets/wetlands-county")
OUT_CSV_NAME = "nwi-wetlands-by-county.csv"
OUT_CSV = os.path.join(OUT_DIR, OUT_CSV_NAME)
OUT_META = os.path.join(OUT_DIR, "meta.json")

SOURCE_SLUG = "usfws-national-wetlands-inventory"
LIVE_SOURCE_META = os.path.join(REPO, "server/library-data/library", "sources", SOURCE_SLUG, "meta.json")
OUT_SOURCE_META = os.path.join(STAGING, "wave5/library/sources", SOURCE_SLUG, "meta.json")

# --------------------------------------------------------------------------
# Service
# --------------------------------------------------------------------------

QUERY_URL = (
    "https://fwspublicservices.wim.usgs.gov/wetlandsmapservice/rest/services/"
    "Wetlands/MapServer/0/query"
)
LAYER_URL = QUERY_URL[: -len("/query")]
USER_AGENT = "BLO-National-Map/1.0 (library ingest; contact nick@claimant.us)"

PAUSE_SECONDS = 1.2
MAX_ATTEMPTS = 6
READ_TIMEOUT = 240
STRAIN_CONSECUTIVE_FAILURES = 10
STRAIN_MEAN_LATENCY = 60.0
STRAIN_WINDOW = 20

FETCHED_DATE = "2026-12-08"
SERVICE_METADATA_DATE = "2026-09-25"  # layer /metadata <Esri><CreaDate>20260925

# WETLAND_TYPE vocabulary, frozen from the layer's own returnDistinctValues.
WETLAND = {
    "Freshwater Emergent Wetland": "freshwater_emergent_acres",
    "Freshwater Forested/Shrub Wetland": "freshwater_forested_shrub_acres",
    "Freshwater Pond": "freshwater_pond_acres",
    "Estuarine and Marine Wetland": "estuarine_wetland_acres",
}
FRESHWATER = [
    "freshwater_emergent_acres",
    "freshwater_forested_shrub_acres",
    "freshwater_pond_acres",
]
WATER = ["Lake", "Riverine", "Estuarine and Marine Deepwater"]
UNCLASSIFIED = ["Other", "Lacustrine", "NA"]
ALL_TYPES = list(WETLAND) + WATER + UNCLASSIFIED

SQ_M_PER_ACRE = 4046.8564224

COLUMNS = [
    "GEOID",
    "county_name",
    "state",
    "wetland_pct",
    "wetland_acres",
    "freshwater_emergent_acres",
    "freshwater_forested_shrub_acres",
    "freshwater_pond_acres",
    "estuarine_wetland_acres",
    "open_water_acres",
    "freshwater_wetland_pct",
    "estuarine_wetland_pct",
    "open_water_pct",
    "fetch_failed",
]


def log(msg: str) -> None:
    print(f"[{datetime.now().strftime('%H:%M:%S')}] {msg}", flush=True)


# --------------------------------------------------------------------------
# Inputs
# --------------------------------------------------------------------------


def load_counties() -> list[dict]:
    """The repo's own county geometry, sorted by GEOID so a stratified
    sample spreads across states."""
    with open(COUNTIES_GEOJSON, encoding="utf-8") as fh:
        fc = json.load(fh)
    out = []
    for feat in fc["features"]:
        p = feat["properties"]
        out.append(
            {
                "geoid": p["GEOID"],
                "statefp": p["STATEFP"],
                "name": p["NAME"],
                "aland_geojson": int(p["ALAND"]),
                "geometry": feat["geometry"],
            }
        )
    out.sort(key=lambda c: c["geoid"])
    return out


def ensure_gazetteer() -> None:
    if os.path.exists(GAZ_TXT):
        return
    os.makedirs(GAZ_DIR, exist_ok=True)
    zip_path = os.path.join(GAZ_DIR, "2023_Gaz_counties_national.zip")
    log(f"downloading {GAZ_ZIP_URL}")
    req = urllib.request.Request(GAZ_ZIP_URL, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=120) as resp, open(zip_path, "wb") as fh:
        fh.write(resp.read())
    import zipfile

    with zipfile.ZipFile(zip_path) as zf:
        zf.extractall(GAZ_DIR)
    log(f"gazetteer cached at {GAZ_TXT}")


def load_gazetteer() -> dict[str, dict]:
    """GEOID -> {name, usps, aland}. The file is tab separated with trailing
    padding spaces on every header and value, hence the strip()."""
    ensure_gazetteer()
    out: dict[str, dict] = {}
    with open(GAZ_TXT, encoding="latin-1") as fh:
        for row in csv.DictReader(fh, delimiter="\t"):
            clean = {(k or "").strip(): (v or "").strip() for k, v in row.items()}
            if not clean.get("GEOID"):
                continue
            out[clean["GEOID"]] = {
                "name": clean["NAME"],
                "usps": clean["USPS"],
                "aland": int(clean["ALAND"]),
            }
    return out


# --------------------------------------------------------------------------
# Geometry -> Esri JSON
# --------------------------------------------------------------------------


def _shoelace(ring: list[list[float]]) -> float:
    total = 0.0
    for i in range(len(ring) - 1):
        total += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
    return total / 2.0


def esri_polygon(geom: dict) -> dict:
    """GeoJSON Polygon/MultiPolygon -> an Esri polygon, all rings flattened
    into one `rings` array.

    Ring winding is normalised to Esri's convention (exterior clockwise,
    holes counter-clockwise) even though a side-by-side test on 2026-12-08
    showed this service returns identical sums either way — only 12 of the
    3,220 counties have an interior ring at all (the Virginia counties with
    independent cities carved out of them), and being correct about those
    12 costs nothing.
    """
    polys = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]
    rings: list[list[list[float]]] = []
    for poly in polys:
        for index, ring in enumerate(poly):
            pts = [[float(x), float(y)] for x, y in ring]
            if pts[0] != pts[-1]:
                pts.append(pts[0])
            want_clockwise = index == 0
            is_clockwise = _shoelace(pts) < 0
            if want_clockwise != is_clockwise:
                pts.reverse()
            rings.append(pts)
    return {"rings": rings, "spatialReference": {"wkid": 4326}}


# --------------------------------------------------------------------------
# Fetch
# --------------------------------------------------------------------------


class Strained(RuntimeError):
    """The service is clearly struggling. Stop; do not hammer it."""


def post_stats(geom: dict) -> tuple[dict, float, int]:
    """One county, one request. Returns (parsed json, elapsed, attempts)."""
    body = urllib.parse.urlencode(
        {
            "geometry": json.dumps(esri_polygon(geom)),
            "geometryType": "esriGeometryPolygon",
            "inSR": "4326",
            "spatialRel": "esriSpatialRelIntersects",
            "where": "1=1",
            "returnGeometry": "false",
            "outStatistics": json.dumps(
                [
                    {
                        "statisticType": "sum",
                        "onStatisticField": "ACRES",
                        "outStatisticFieldName": "acres",
                    },
                    {
                        "statisticType": "count",
                        "onStatisticField": "OBJECTID",
                        "outStatisticFieldName": "polygons",
                    },
                ]
            ),
            "groupByFieldsForStatistics": "WETLAND_TYPE",
            "f": "json",
        }
    ).encode()

    last_error = ""
    for attempt in range(1, MAX_ATTEMPTS + 1):
        started = time.time()
        try:
            req = urllib.request.Request(
                QUERY_URL,
                data=body,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "application/json",
                    "Content-Type": "application/x-www-form-urlencoded",
                },
            )
            with urllib.request.urlopen(req, timeout=READ_TIMEOUT) as resp:
                raw = resp.read()
            elapsed = time.time() - started
            parsed = json.loads(raw)
            if "error" in parsed:
                # ArcGIS reports its own failures inside a 200 body.
                err = parsed["error"]
                code = err.get("code", 0)
                last_error = f"arcgis {code}: {err.get('message', '')} {err.get('details', '')}".strip()
                if code and code < 500 and code != 429:
                    return {"__error__": last_error}, elapsed, attempt
            else:
                return parsed, elapsed, attempt
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
            code = getattr(exc, "code", None)
            last_error = f"{type(exc).__name__} {code or ''} {exc}".strip()
            if code is not None and code not in (408, 429) and code < 500:
                return {"__error__": last_error}, time.time() - started, attempt

        if attempt < MAX_ATTEMPTS:
            back = 2**attempt
            log(f"    retry {attempt}/{MAX_ATTEMPTS - 1} in {back}s — {last_error[:160]}")
            time.sleep(back)

    return {"__error__": last_error or "exhausted retries"}, 0.0, MAX_ATTEMPTS


def cache_path(geoid: str) -> str:
    return os.path.join(CACHE_DIR, f"{geoid}.json")


def read_cache(geoid: str) -> dict | None:
    path = cache_path(geoid)
    if not os.path.exists(path):
        return None
    try:
        with open(path, encoding="utf-8") as fh:
            entry = json.load(fh)
    except (json.JSONDecodeError, OSError):
        return None
    return entry if entry.get("status") in ("ok", "failed") else None


def write_cache(entry: dict) -> None:
    os.makedirs(CACHE_DIR, exist_ok=True)
    tmp = cache_path(entry["geoid"]) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(entry, fh, indent=1, sort_keys=True)
    os.replace(tmp, cache_path(entry["geoid"]))


def fetch_county(county: dict) -> dict:
    parsed, elapsed, attempts = post_stats(county["geometry"])
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    if "__error__" in parsed:
        return {
            "geoid": county["geoid"],
            "status": "failed",
            "error": parsed["__error__"][:500],
            "attempts": attempts,
            "elapsedSec": round(elapsed, 2),
            "fetchedAt": now,
        }
    groups: dict[str, dict] = {}
    unknown: list[str] = []
    for feat in parsed.get("features", []):
        attrs = feat.get("attributes", {})
        wtype = attrs.get("WETLAND_TYPE")
        if wtype is None:
            wtype = "NA"
        if wtype not in ALL_TYPES:
            unknown.append(wtype)
        groups[wtype] = {
            "acres": float(attrs.get("acres") or 0.0),
            "polygons": int(attrs.get("polygons") or 0),
        }
    entry = {
        "geoid": county["geoid"],
        "status": "ok",
        "groups": groups,
        "attempts": attempts,
        "elapsedSec": round(elapsed, 2),
        "fetchedAt": now,
    }
    if unknown:
        entry["unknownTypes"] = sorted(set(unknown))
    return entry


def run_fetch(counties: list[dict], refetch_failed: bool) -> None:
    latencies: list[float] = []
    consecutive_failures = 0
    todo = []
    for county in counties:
        cached = read_cache(county["geoid"])
        if cached is None or (refetch_failed and cached["status"] == "failed"):
            todo.append(county)
    log(f"{len(counties)} counties in scope, {len(counties) - len(todo)} already cached, {len(todo)} to fetch")

    started_all = time.time()
    for index, county in enumerate(todo, start=1):
        entry = fetch_county(county)
        write_cache(entry)
        if entry["status"] == "ok":
            consecutive_failures = 0
            latencies.append(entry["elapsedSec"])
            acres = sum(g["acres"] for g in entry["groups"].values())
            log(
                f"{index}/{len(todo)} {county['geoid']} {county['name']}: "
                f"{len(entry['groups'])} groups, {acres:,.0f} acres, {entry['elapsedSec']:.1f}s"
            )
        else:
            consecutive_failures += 1
            log(f"{index}/{len(todo)} {county['geoid']} {county['name']}: FAILED — {entry['error'][:200]}")

        if consecutive_failures >= STRAIN_CONSECUTIVE_FAILURES:
            raise Strained(
                f"{consecutive_failures} consecutive failures — stopping rather than hammering the service. "
                f"Cache is intact; re-run to resume."
            )
        window = latencies[-STRAIN_WINDOW:]
        if len(window) == STRAIN_WINDOW and statistics.fmean(window) > STRAIN_MEAN_LATENCY:
            raise Strained(
                f"mean latency over the last {STRAIN_WINDOW} requests is {statistics.fmean(window):.0f}s "
                f"(> {STRAIN_MEAN_LATENCY:.0f}s) — the service is strained; stopping. Cache is intact."
            )

        if index < len(todo):
            time.sleep(PAUSE_SECONDS)

    elapsed = time.time() - started_all
    if todo:
        log(
            f"fetched {len(todo)} counties in {elapsed / 60:.1f} min "
            f"({elapsed / len(todo):.1f}s each including the {PAUSE_SECONDS}s pause); "
            f"median service latency {statistics.median(latencies) if latencies else 0:.1f}s"
        )


# --------------------------------------------------------------------------
# Assemble
# --------------------------------------------------------------------------


def pct(numerator: float, denominator_acres: float) -> str:
    if denominator_acres <= 0:
        return ""
    return f"{numerator / denominator_acres * 100:.2f}"


def assemble() -> dict:
    counties = load_counties()
    gaz = load_gazetteer()

    # Which states have NWI coverage at all? Decided from the answers
    # themselves: a state is mapped if any of its counties came back with a
    # non-empty group list. A county with no rows inside a mapped state is a
    # real zero; a county inside a state that returned nothing anywhere stays
    # blank, because we cannot tell absence from a hole in the inventory.
    entries: dict[str, dict] = {}
    state_has_rows: dict[str, bool] = {}
    for county in counties:
        entry = read_cache(county["geoid"])
        if entry is not None:
            entries[county["geoid"]] = entry
            if entry["status"] == "ok" and entry["groups"]:
                state_has_rows[county["statefp"]] = True

    stats = {
        "rows": 0,
        "with_values": 0,
        "zero_rows_in_mapped_state": 0,
        "blank_uncovered_state": 0,
        "fetch_failed": 0,
        "missing_from_cache": 0,
        "aland_from_geojson": [],
        "over_100_pct": 0,
        "unclassified_acres": {name: 0.0 for name in UNCLASSIFIED},
        "unknown_types": set(),
        "wetland_pct_values": [],
    }

    rows = []
    for county in counties:
        geoid = county["geoid"]
        gaz_row = gaz.get(geoid)
        if gaz_row is not None:
            county_name = gaz_row["name"]
            state = gaz_row["usps"]
            aland_m2 = gaz_row["aland"]
        else:
            # Boundary vintages differ (CT planning regions, Valdez-Cordova
            # AK). Use the 2017 ALAND that belongs to the 2017 polygon we
            # actually queried with.
            county_name = county["name"]
            state = STATE_USPS.get(county["statefp"], "")
            aland_m2 = county["aland_geojson"]
            stats["aland_from_geojson"].append(geoid)
        aland_acres = aland_m2 / SQ_M_PER_ACRE

        row = {c: "" for c in COLUMNS}
        row["GEOID"] = geoid
        row["county_name"] = county_name
        row["state"] = state

        entry = entries.get(geoid)
        if entry is None:
            stats["missing_from_cache"] += 1
            row["fetch_failed"] = "Y"
            rows.append(row)
            stats["rows"] += 1
            continue
        if entry["status"] == "failed":
            stats["fetch_failed"] += 1
            row["fetch_failed"] = "Y"
            rows.append(row)
            stats["rows"] += 1
            continue

        groups = entry["groups"]
        for name in entry.get("unknownTypes", []):
            stats["unknown_types"].add(name)
        if not groups and not state_has_rows.get(county["statefp"]):
            stats["blank_uncovered_state"] += 1
            rows.append(row)
            stats["rows"] += 1
            continue
        if not groups:
            stats["zero_rows_in_mapped_state"] += 1

        acres_by_column = {col: 0.0 for col in WETLAND.values()}
        for wtype, column in WETLAND.items():
            acres_by_column[column] = float(groups.get(wtype, {}).get("acres", 0.0))
        open_water = sum(float(groups.get(w, {}).get("acres", 0.0)) for w in WATER)
        for name in UNCLASSIFIED:
            stats["unclassified_acres"][name] += float(groups.get(name, {}).get("acres", 0.0))

        wetland_acres = sum(acres_by_column.values())
        freshwater_acres = sum(acres_by_column[c] for c in FRESHWATER)
        estuarine_acres = acres_by_column["estuarine_wetland_acres"]

        for column, value in acres_by_column.items():
            row[column] = f"{value:.1f}"
        row["wetland_acres"] = f"{wetland_acres:.1f}"
        row["open_water_acres"] = f"{open_water:.1f}"
        row["wetland_pct"] = pct(wetland_acres, aland_acres)
        row["freshwater_wetland_pct"] = pct(freshwater_acres, aland_acres)
        row["estuarine_wetland_pct"] = pct(estuarine_acres, aland_acres)
        row["open_water_pct"] = pct(open_water, aland_acres)

        if row["wetland_pct"]:
            value = float(row["wetland_pct"])
            stats["wetland_pct_values"].append(value)
            if value > 100:
                stats["over_100_pct"] += 1
        stats["with_values"] += 1
        stats["rows"] += 1
        rows.append(row)

    os.makedirs(OUT_DIR, exist_ok=True)
    with open(OUT_CSV, "w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=COLUMNS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)

    stats["unknown_types"] = sorted(stats["unknown_types"])
    write_meta(stats)
    write_source_meta()
    report(stats)
    return stats


STATE_USPS: dict[str, str] = {}


def build_state_usps(gaz: dict[str, dict]) -> None:
    for geoid, row in gaz.items():
        STATE_USPS.setdefault(geoid[:2], row["usps"])


def report(stats: dict) -> None:
    values = stats["wetland_pct_values"]
    log(f"wrote {OUT_CSV} — {stats['rows']} rows")
    log(f"  wetland_pct present on {stats['with_values']}, blank on {stats['rows'] - stats['with_values']}")
    if values:
        log(
            f"  wetland_pct min {min(values):.2f} max {max(values):.2f} "
            f"median {statistics.median(values):.2f} mean {statistics.fmean(values):.2f}"
        )
    log(f"  counties over 100% (intersects, not clip): {stats['over_100_pct']}")
    log(f"  zero-row counties inside a mapped state, written as 0: {stats['zero_rows_in_mapped_state']}")
    log(f"  blank because their whole state returned nothing: {stats['blank_uncovered_state']}")
    log(f"  fetch_failed=Y: {stats['fetch_failed']} failed, {stats['missing_from_cache']} never fetched")
    log(f"  ALAND fell back to the 2017 geojson for: {stats['aland_from_geojson']}")
    log(
        "  acres in groups counted in NEITHER total: "
        + ", ".join(f"{k} {v:,.0f}" for k, v in stats["unclassified_acres"].items())
    )
    if stats["unknown_types"]:
        log(f"  !! WETLAND_TYPE values not in the frozen vocabulary: {stats['unknown_types']}")


# --------------------------------------------------------------------------
# Manifests
# --------------------------------------------------------------------------


def write_meta(stats: dict) -> None:
    blank = stats["rows"] - stats["with_values"]
    failed = stats["fetch_failed"] + stats["missing_from_cache"]
    unclassified_total = sum(stats["unclassified_acres"].values())
    meta = {
        "title": "Wetland extent by county (National Wetlands Inventory)",
        "source": (
            "USFWS National Wetlands Inventory, Wetlands map service layer 0 "
            f"({LAYER_URL}); server-side sum(ACRES) grouped by WETLAND_TYPE, "
            "one query per county; queried 2026-12-08"
        ),
        "organization": "usfws",
        "category": "land",
        "status": "published",
        "coverage": {"scope": "national"},
        "dates": {
            "covers": "1977/2026",
            "published": SERVICE_METADATA_DATE,
            "fetched": FETCHED_DATE,
        },
        "tags": [
            "wetlands",
            "water",
            "land",
            "flood",
            "permitting",
            "buildable-land",
            "conservation",
            "site-selection",
        ],
        "meta": {
            "description": (
                "How much of each county is mapped wetland, from the US Fish and Wildlife Service's "
                "National Wetlands Inventory — the screening map that decides whether a tract's stated "
                "acreage is acreage you can build on. The primary measure, wetland_pct, is the four "
                "VEGETATED wetland classes only: Freshwater Emergent, Freshwater Forested/Shrub, "
                "Freshwater Pond and Estuarine and Marine Wetland, as a share of the county's land area. "
                "Open water is NOT counted as wetland here — Lake, Riverine and Estuarine and Marine "
                "Deepwater are reported separately as open_water_acres and open_water_pct and are never "
                "folded into the wetland figures, because a county's share of open bay or river channel "
                "answers a different question from how much of its ground is soggy. Built by asking the "
                "NWI's own ArcGIS service to sum polygon acreage inside each county boundary, one query "
                f"per county for all {stats['rows']} counties the map draws. {stats['with_values']} counties "
                f"carry values; {blank} are blank, of which {failed} are counties whose query failed after "
                "six attempts (fetch_failed=Y). Blank is not zero: a county the service answered with no "
                "rows at all, inside a state that is mapped, is written as 0, because NWI is a complete "
                f"inventory where it has been mapped ({stats['zero_rows_in_mapped_state']} counties). "
                "Because the query intersects rather than clips, shares can exceed 100 near coasts and "
                "along big rivers — see lineage.knownGaps before reading any coastal county."
            ),
            "whatItAnswers": (
                "What share of a county is mapped wetland, how those acres split between freshwater and "
                "estuarine wetland, and how much open water the county holds — the first read on how much "
                "of the land in a county is encumbered by Clean Water Act Section 404 permitting."
            ),
        },
        "lineage": {
            "from": LAYER_URL,
            "source": SOURCE_SLUG,
            "script": "library-staging/download/fetch-nwi-wetlands-county.py",
            "cleaning": (
                "One POST per county to the Wetlands layer's /query endpoint: the county polygon as "
                "esriGeometryPolygon with inSR=4326, spatialRel=esriSpatialRelIntersects, "
                "returnGeometry=false, outStatistics=[sum(ACRES), count(OBJECTID)] and "
                "groupByFieldsForStatistics=WETLAND_TYPE — so the server does the arithmetic and the "
                "answer is at most ten rows per county regardless of polygon count (North Slope AK "
                "summarises 765,697 polygons in eight rows). County polygons are the repo's own Mapbox "
                "source, public/datasets/geographic/counties.geojson (cb_2017_us_county_20m, 3,220 "
                "features, CRS84 lon/lat), not a fresh TIGER download, so a row lands on exactly the "
                "shape the client draws; GeoJSON rings are flattened into one Esri `rings` array with "
                "winding normalised to exterior-clockwise. WETLAND_TYPE's vocabulary was read from the "
                "layer itself (returnDistinctValues) and has ten values; wetland_acres sums the four "
                "vegetated classes, open_water_acres sums Lake + Riverine + Estuarine and Marine "
                "Deepwater, and the remaining three values — Other, Lacustrine and NA — are in NEITHER "
                f"total ({unclassified_total:,.0f} acres nationally, almost all of it 'Other'). The "
                "denominator for every share is county LAND area (ALAND, m²) from the Census 2023 "
                "Gazetteer counties file, converted at 4046.8564224 m² per acre; the nine GEOIDs the 2023 "
                "Gazetteer no longer carries (the eight legacy Connecticut counties Census replaced with "
                "planning regions, and Valdez-Cordova AK) fall back to the 2017 ALAND on the geojson "
                "feature we queried with. Acres are rounded to 0.1, shares to 0.01. Nothing is modelled, "
                "interpolated or smoothed: every number is the service's own sum over its own polygons."
            ),
            "licence": "public domain",
            "knownGaps": (
                "NWI mapping vintage varies by county, from the 1970s to the 2020s: the inventory was "
                "built project by project off aerial photography of whatever year that project flew, and "
                "the service exposes no per-polygon date, so a wetland share for one county can rest on "
                "1980s imagery while its neighbour rests on 2020s imagery. Do not read small differences "
                "between adjacent counties as change over time. "
                "The query INTERSECTS the county boundary rather than clipping to it, and the service "
                "sums each matched polygon's full ACRES — so a wetland polygon straddling a county line "
                "is counted IN FULL on BOTH sides, and an offshore polygon that merely touches the "
                f"shoreline is counted in full as well. {stats['over_100_pct']} counties therefore report "
                "a wetland share above 100% of their land area, all of them coastal marsh counties, and "
                "open_water_pct is wildly inflated on any county touching a bay or a Great Lake (San "
                "Francisco County returns 253,119 acres of Estuarine and Marine Deepwater against 29,886 "
                "acres of land, 843%, from two enormous bay polygons). Coastal and riverfront figures are "
                "upper bounds; inland counties away from a big water body are close to exact. A true "
                "clipped figure needs the state geodatabases intersected locally, which is a "
                "multi-gigabyte job this roll-up exists to avoid. "
                "County boundaries are the 20m generalised cartographic version, so the county edge is "
                "coarse by up to a kilometre in places — a second, smaller source of error in the same "
                "direction as the straddling problem. "
                "The inventory is a screening map, not a jurisdictional determination: a formal wetland "
                "delineation by a consultant is still required before any Section 404 permit, and NWI "
                "systematically under-maps small, forested and farmed wetlands that aerial photography "
                "cannot see. Eleven Gazetteer GEOIDs have no geometry in the repo's county file (the "
                "nine Connecticut planning regions and the two boroughs Valdez-Cordova AK was split "
                "into) and get no row, because they cannot be queried and are not on the map. "
                "Puerto Rico's municipios are queried and present. "
                "The acreage is of mapped wetland, not of wetland in any ownership — pair it with the "
                "parcel and tenure sources to ask whose land it encumbers."
            ),
        },
        "layer": {
            "geometry": "county",
            "file": OUT_CSV_NAME,
            "geoKey": "GEOID",
            "valueKey": "wetland_pct",
            "dataType": "percentage",
            "unit": "% of county land",
            "direction": "higher_better",
            "range": None,
            "name": "Mapped wetland (National Wetlands Inventory)",
            "description": (
                "Share of the county's land area that is mapped as vegetated wetland by the National "
                "Wetlands Inventory — Freshwater Emergent, Freshwater Forested/Shrub, Freshwater Pond "
                "and Estuarine and Marine Wetland. Open water (lakes, rivers, estuarine deepwater) is "
                "excluded. Read it both ways: wetland is habitat, flood storage and carbon, and it is "
                "also the part of a tract that a Section 404 permit stands between you and building on. "
                "Coastal counties can exceed 100% because the query counts polygons that cross the "
                "county line in full."
            ),
            "source": "USFWS National Wetlands Inventory, Wetlands map service layer 0, county roll-up",
            "year": 2026,
        },
        "measures": [
            {
                "valueKey": "wetland_acres",
                "name": "Mapped wetland",
                "unit": "acres",
                "direction": "higher_better",
                "dataType": "count",
            },
            {
                "valueKey": "freshwater_wetland_pct",
                "name": "Freshwater wetland",
                "unit": "% of county land",
                "direction": "higher_better",
                "dataType": "percentage",
            },
            {
                "valueKey": "estuarine_wetland_pct",
                "name": "Estuarine and marine wetland",
                "unit": "% of county land",
                "direction": "higher_better",
                "dataType": "percentage",
            },
            {
                "valueKey": "open_water_pct",
                "name": "Open water (not counted as wetland)",
                "unit": "% of county land",
                "direction": "higher_better",
                "dataType": "percentage",
            },
            {
                "valueKey": "freshwater_emergent_acres",
                "name": "Freshwater emergent wetland (marsh)",
                "unit": "acres",
                "direction": "higher_better",
                "dataType": "count",
            },
            {
                "valueKey": "freshwater_forested_shrub_acres",
                "name": "Freshwater forested/shrub wetland (swamp)",
                "unit": "acres",
                "direction": "higher_better",
                "dataType": "count",
            },
            {
                "valueKey": "freshwater_pond_acres",
                "name": "Freshwater pond",
                "unit": "acres",
                "direction": "higher_better",
                "dataType": "count",
            },
            {
                "valueKey": "estuarine_wetland_acres",
                "name": "Estuarine and marine wetland",
                "unit": "acres",
                "direction": "higher_better",
                "dataType": "count",
            },
            {
                "valueKey": "open_water_acres",
                "name": "Open water — lake, riverine and estuarine deepwater",
                "unit": "acres",
                "direction": "higher_better",
                "dataType": "count",
            },
        ],
    }
    with open(OUT_META, "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    log(f"wrote {OUT_META}")


def write_source_meta() -> None:
    """The source entry this dataset replicates, with its replication block
    flipped from partial to replicated. Its `slices` are place-level
    replications the map's own Replicate action recorded and are kept
    untouched."""
    with open(LIVE_SOURCE_META, encoding="utf-8") as fh:
        meta = json.load(fh)
    replication = meta["source"].get("replication", {})
    replication["status"] = "replicated"
    replication["dataset"] = "wetlands-county"
    replication["replicatedAt"] = FETCHED_DATE
    meta["source"]["replication"] = replication
    os.makedirs(os.path.dirname(OUT_SOURCE_META), exist_ok=True)
    with open(OUT_SOURCE_META, "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    log(f"wrote {OUT_SOURCE_META} (replication.status=replicated, {len(replication.get('slices', []))} slices kept)")


# --------------------------------------------------------------------------


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--assemble", action="store_true", help="build CSV + meta.json from the cache; no network")
    ap.add_argument("--sample", type=int, default=0, help="fetch a stratified sample of N counties, then stop")
    ap.add_argument("--only", default="", help="comma separated GEOIDs")
    ap.add_argument("--refetch-failed", action="store_true", help="retry counties cached as failed")
    ap.add_argument("--no-assemble", action="store_true", help="fetch only; skip the assemble stage")
    args = ap.parse_args()

    gaz = load_gazetteer()
    build_state_usps(gaz)

    if args.assemble:
        assemble()
        return 0

    counties = load_counties()
    if args.only:
        wanted = {g.strip() for g in args.only.split(",") if g.strip()}
        counties = [c for c in counties if c["geoid"] in wanted]
    elif args.sample:
        step = max(1, len(counties) // args.sample)
        counties = counties[::step][: args.sample]

    try:
        run_fetch(counties, refetch_failed=args.refetch_failed)
    except Strained as exc:
        log(f"STOPPING: {exc}")
        return 2

    if args.sample or args.only:
        log("sample/only run complete — cache written, not assembling")
        return 0
    if args.no_assemble:
        return 0
    assemble()
    return 0


if __name__ == "__main__":
    sys.exit(main())
