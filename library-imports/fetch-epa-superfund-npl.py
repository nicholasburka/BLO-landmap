#!/usr/bin/env python3
"""Stage EPA's Superfund National Priorities List (NPL) sites as a point layer.

Source: sources/epa-superfund-npl/meta.json, source.access[0] — the public
ArcGIS feature layer "Superfund National Priorities List (NPL) Sites with
Status Information" (services.arcgis.com/cJ9YHowT8TU7DUyn). There is also a
boundaries access entry on the same source (FAC_Superfund_Site_Boundaries) —
ignored here: it is polygons, and DATA-AND-DEPLOY.md Sec4 says polygons
cannot be ingested as a layer.

1,840 sites on 2026-12-08. The layer carries no description, but
`editingInfo.lastEditDate` on the layer root is 2026-09-30 (checked via
.../FeatureServer/0?f=json) — that is the vintage this copies.

Pages the layer (maxRecordCount 2000, confirmed via ?f=json; one page covers
every site today) into epa-superfund-npl-pages/, then writes
library-staging/wave1/library/datasets/superfund-npl-sites/
{superfund-npl-sites.csv, meta.json}. Nothing is pushed here.

Cleaning, all visible in the file the map draws:
* Dates arrive as text "MM/DD/YYYY" on this service (checked against the
  three spellings DATA-AND-DEPLOY.md Sec5 warns about: epoch ms, bare year,
  text) and are normalised to YYYY-MM-DD; epoch 0 and the 1899-12-30/
  1970-01-01 absent-date placeholders are blanked, not kept as real dates.
* Site_Progress_Profile and Site_Listing_Narrative arrive as full HTML
  anchor tags (`<a href="...">label</a>`); the href URL is pulled out so the
  manifest carries a link, not markup.
* 'Unknown'/'N/A'/blank-style text sentinels and the -999/-9999/-99999/
  -999999 numeric sentinel family become empty cells.
* Coordinates come from the Latitude/Longitude attributes and are
  cross-checked against the point geometry (requested in EPSG:4326 to match);
  a disagreement over 0.01 deg is reported, and a row with no coordinates at
  all is dropped rather than drawn at (0,0).
"""
import os
import csv, html, json, os, re, time, urllib.parse, urllib.request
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


BASE = ("https://services.arcgis.com/cJ9YHowT8TU7DUyn/arcgis/rest/services/"
        "Superfund_National_Priorities_List_(NPL)_Sites_with_Status_Information/FeatureServer/0")
PAGE = 2000  # the layer's stated maxRecordCount
HERE = os.path.dirname(os.path.abspath(__file__))
PAGES = os.path.join(HERE, "epa-superfund-npl-pages")
DEST = f"{STAGING_ROOT}/wave1/library/datasets/superfund-npl-sites"
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}
FETCHED = "2026-12-08"
VINTAGE = "2026-09-30"  # layer's editingInfo.lastEditDate, converted from epoch ms

SENT_TEXT = {"", "UNKNOWN", "NOT AVAILABLE", "N/A", "NA", "NULL", "NONE"}
SENT_NUM = {-999, -9999, -99999, -999999}
ABSENT_DATES = {"1899-12-30", "1970-01-01"}

FIELDS = ["Site_Name", "Site_EPA_ID", "Site_Score", "Region_ID", "State", "City", "County", "Status",
          "Latitude", "Longitude", "Proposed_Date", "Listing_Date", "Construction_Completion_Date",
          "Deletion_Date", "Site_Progress_Profile", "Site_Listing_Narrative"]
DATE_COLS = {"Proposed_Date", "Listing_Date", "Construction_Completion_Date", "Deletion_Date"}
URL_COLS = {"Site_Progress_Profile", "Site_Listing_Narrative"}


def get(url, tries=4):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
                return json.loads(r.read().decode())
        except Exception:
            if n == tries - 1: raise
            time.sleep(2 ** n)


os.makedirs(PAGES, exist_ok=True)
total = get(f"{BASE}/query?where=1%3D1&returnCountOnly=true&f=json")["count"]
print(f"sites on the service: {total:,}", flush=True)
offset, feats = 0, []
while offset < total:
    path = os.path.join(PAGES, f"p{offset:05d}.json")
    if not (os.path.exists(path) and os.path.getsize(path) > 0):
        q = urllib.parse.urlencode({"where": "1=1", "outFields": ",".join(FIELDS), "outSR": 4326,
                                    "returnGeometry": "true", "resultOffset": offset,
                                    "resultRecordCount": PAGE, "f": "json"})
        json.dump(get(f"{BASE}/query?{q}").get("features") or [], open(path, "w"))
        time.sleep(0.5)  # one page at a time, be polite
    feats += json.load(open(path))
    offset += PAGE
print(f"fetched: {len(feats):,}")

HREF_RE = re.compile(r'href="([^"]+)"')


def extract_url(cell):
    if not cell:
        return ""
    m = HREF_RE.search(str(cell))
    return m.group(1) if m else html.unescape(str(cell)).strip()


def clean(v):
    if v is None:
        return ""
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return "" if v in SENT_NUM else v
    s = str(v).strip()
    return "" if s.upper() in SENT_TEXT else s


DATE_RE = re.compile(r"^(\d{2})/(\d{2})/(\d{4})$")


def normalize_date(v):
    """Dates come in three spellings (DATA-AND-DEPLOY.md Sec5): epoch
    milliseconds, bare integer year, or text. This service writes text
    MM/DD/YYYY; normalise that (and epoch, defensively) to YYYY-MM-DD, and
    blank the absent-date placeholders rather than keep them as real dates."""
    if v is None:
        return ""
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        if v == 0:
            return ""
        try:
            d = datetime.fromtimestamp(v / 1000, tz=timezone.utc).date().isoformat()
        except (OverflowError, OSError, ValueError):
            return ""
        return "" if d in ABSENT_DATES else d
    s = str(v).strip()
    if not s or s.upper() in SENT_TEXT:
        return ""
    m = DATE_RE.match(s)
    if m:
        mm, dd, yyyy = m.groups()
        iso = f"{yyyy}-{mm}-{dd}"
        return "" if iso in ABSENT_DATES else iso
    if re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return "" if s in ABSENT_DATES else s
    return s  # unrecognised spelling: kept rather than silently dropped


rows, dropped, drift = [], 0, 0
for f in feats:
    a = f.get("attributes") or {}
    lat, lng = a.get("Latitude"), a.get("Longitude")
    if lat is None or lng is None:
        dropped += 1
        continue
    g = f.get("geometry") or {}
    if g.get("x") is not None and (abs(float(lng) - g["x"]) > 0.01 or abs(float(lat) - g["y"]) > 0.01):
        drift += 1
    row = {}
    for col in FIELDS:
        v = a.get(col)
        if col in DATE_COLS:
            row[col] = normalize_date(v)
        elif col in URL_COLS:
            row[col] = extract_url(v)
        elif col in ("Latitude", "Longitude"):
            row[col] = v
        else:
            row[col] = clean(v)
    rows.append(row)
rows.sort(key=lambda r: (r["State"], r["Site_Name"]))
print(f"rows written: {len(rows):,} | dropped for no coordinates: {dropped} | attribute/geometry drift >0.01deg: {drift}")

os.makedirs(DEST, exist_ok=True)
CSV_NAME = "superfund-npl-sites.csv"
with open(os.path.join(DEST, CSV_NAME), "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=FIELDS)
    w.writeheader()
    w.writerows(rows)

statuses = sorted({r["Status"] for r in rows if r["Status"]})
meta = {
    "title": "Superfund National Priorities List sites (EPA)",
    "organization": "epa",
    "category": "environment",
    "status": "published",
    "coverage": {"scope": "national"},
    "dates": {"covers": "2026", "published": VINTAGE, "fetched": FETCHED},
    "tags": ["environmental-risk", "contamination", "water", "site-selection"],
    "meta": {
        "description": (f"{len(rows):,} sites on, proposed for, or deleted from EPA's National Priorities "
                        "List — the roster of the nation's most seriously contaminated hazardous-waste sites "
                        "— with hazard ranking score, EPA region, listing/construction-completion/deletion "
                        "dates, and links to EPA's own site profile and listing narrative. "
                        f"Status values: {', '.join(statuses)}."),
        "whatItAnswers": ("Which Superfund NPL sites exist near a place, how contaminated EPA scored them "
                          "(hazard ranking score), whether they are still proposed, listed, or already "
                          "deleted after cleanup, and when each milestone happened."),
    },
    "lineage": {
        "from": BASE,
        "source": "epa-superfund-npl",
        "script": "library-staging/download/fetch-epa-superfund-npl.py",
        "cleaning": ("Dates normalised from this service's MM/DD/YYYY text to YYYY-MM-DD (epoch ms and the "
                     "1899-12-30/1970-01-01 absent-date placeholders handled defensively, though not observed "
                     "on this service); Site_Progress_Profile and Site_Listing_Narrative's HTML anchor tags "
                     "reduced to their href URL; 'Unknown'/'N/A'/blank-style text and the -999 family of "
                     "numeric sentinels blanked; coordinates taken from the Latitude/Longitude attributes and "
                     f"cross-checked against the point geometry (requested in EPSG:4326). {dropped} rows had "
                     "no coordinates and were dropped."),
        "licence": "public domain",
    },
    "layer": {
        "geometry": "point",
        "file": CSV_NAME,
        "latKey": "Latitude",
        "lngKey": "Longitude",
        "labelKey": "Site_Name",
        "popupFields": ["Status", "Listing_Date", "Site_Score", "City", "County", "State"],
        "color": "#8c3a3a",
        "name": "Superfund NPL sites (EPA)",
        "description": ("EPA's National Priorities List: the most seriously contaminated hazardous-waste "
                        "sites in the country, tracked from proposed listing through final listing to "
                        "deletion once cleanup is complete."),
        "source": f"EPA Superfund National Priorities List, service layer last edited {VINTAGE}",
        "year": 2026,
    },
    "rows": {
        "titleColumn": "Site_Name",
        "searchColumns": ["Site_Name", "City", "County", "State", "Status"],
        "keyColumn": "Site_EPA_ID",
    },
}
json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
print("staged:", DEST)
