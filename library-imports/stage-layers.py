#!/usr/bin/env python3
"""Assemble each mappable download into a staged library dataset.

One directory per layer under library-staging/push/library/datasets/, each a
GeoJSON plus a meta.json. Nothing is pushed; `library push` is a separate,
deliberate step.

Three things done here rather than left to the viewer:

* **Sentinels are blanked.** HIFLD writes 'NOT AVAILABLE' and -999999 for
  unknown. Left alone they render in popups as though they were facts.
* **A label column is synthesised where the source has none.** `labelKey` is
  one column, and a transmission line's identity is really voltage + owner.
* **Subsets are applied here, visibly**, so the staged file IS what the map
  draws — no hidden filtering between file and layer.
"""
import os
import json, glob, os, collections, datetime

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
DEST = f"{STAGING_ROOT}/push/library/datasets"

SENT_NUM = {-999999, -99999, -9999, 999999}
SENT_TXT = {"NOT AVAILABLE", "NOT APPLICABLE", "UNKNOWN", "N/A", "NA"}

def clean(v):
    if v is None: return ""
    if isinstance(v, (int, float)):
        return "" if v in SENT_NUM else v
    s = str(v).strip()
    return "" if s.upper() in SENT_TXT or s == "" else s

def epoch_year(v):
    try: return datetime.datetime.utcfromtimestamp(float(v)/1000).year
    except Exception: return None

def load(slug):
    out = []
    for p in sorted(glob.glob(os.path.join(HERE, f"{slug}-pages", "*.json"))):
        out += json.load(open(p))
    return out

def write(name, feats, meta, year_field=None, year_kind="epoch"):
    d = os.path.join(DEST, name)
    os.makedirs(d, exist_ok=True)
    # drop features the projector could not draw anyway, and say how many
    kept = [f for f in feats if (f.get("geometry") or {}).get("coordinates")]
    dropped = len(feats) - len(kept)
    for f in kept:
        f["properties"] = {k: clean(v) for k, v in (f.get("properties") or {}).items()}
    years = []
    if year_field:
        for f in kept:
            v = f["properties"].get(year_field)
            y = epoch_year(v) if year_kind == "epoch" else (int(v) if str(v).strip().isdigit() else None)
            if y and 1900 < y < 2100: years.append(y)
    if years:
        meta["layer"]["year"] = max(years)
        meta.setdefault("lineage", {})["observed_dates"] = (
            f"{year_field} spans {min(years)}–{max(years)}; layer.year is the newest")
    path = os.path.join(d, meta["layer"]["file"])
    json.dump({"type": "FeatureCollection", "features": kept}, open(path, "w"))
    if dropped:
        meta["notes"] = (meta.get("notes", "") +
            f"\n\n{dropped} source feature(s) had no geometry and were dropped at staging "
            f"rather than left for the projector to count as skipped.").strip()
    json.dump(meta, open(os.path.join(d, "meta.json"), "w"), indent=2)
    mb = os.path.getsize(path) / 1e6
    print(f"  {name:<30} {len(kept):>7,} features  {mb:>6.1f} MB"
          + (f"  (-{dropped} no-geom)" if dropped else ""))

FED = "U.S. federal open data via ArcGIS (Federal_User_Community / HIFLD)"

def base(title, desc, tags, category, answers, source=FED):
    return {
        "title": title, "source": source, "organization": "federal",
        "category": category, "status": "needs-review",
        "coverage": {"scope": "national"}, "tags": tags,
        "meta": {"description": desc, "whatItAnswers": answers},
        "lineage": {
            "from": source,
            "script": "library-staging/download/fetch-arcgis.py then stage-layers.py",
            "cleaning": "Sentinel values blanked: numeric -999999 family and text "
                        "'NOT AVAILABLE'/'UNKNOWN'/'N/A'. These are absence wearing the "
                        "costume of a value and would otherwise render in popups as facts.",
        },
    }

print("staging mappable layers →", DEST)

# ---- transmission, 345 kV and above ------------------------------------------
tl = [f for f in load("transmission")
      if (f.get("properties") or {}).get("VOLT_CLASS") in {"345", "500", "735 AND ABOVE", "DC"}]
for f in tl:
    p = f["properties"]
    vc, ow = clean(p.get("VOLT_CLASS")), clean(p.get("OWNER"))
    p["name"] = " — ".join(x for x in [f"{vc} kV" if vc else "", ow] if x) or f"Line {p.get('ID','')}"
m = base("Electric transmission lines, 345 kV and above",
    "High-voltage transmission backbone: every line HIFLD classifies at 345 kV or above, "
    "3,477 of 94,619 national lines. The national layer is held for batch analysis but "
    "cannot be drawn — 94,619 features and 2,852,404 vertices against caps of 20,000 and 500,000.",
    ["transmission","energy","grid","siting"], "energy",
    "Answers: where the high-voltage transmission backbone runs, and how far a site is from it.")
m["layer"] = {"geometry":"line","file":"transmission-345kv.geojson","name":"Transmission lines (345 kV+)",
    "description":"HIFLD transmission lines classified at 345 kV or above.",
    "source":"HIFLD US Electric Power Transmission Lines (Archive)","year":2024,
    "pathKey":"_path","labelKey":"name","popupFields":["VOLT_CLASS","OWNER","STATUS","TYPE","SUB_1","SUB_2"],
    "color":"#b45309","width":2}
m["notes"] = ("SUBSET, AND THE SUBSET IS NOT 'every line at 345 kV or above'. VOLT_CLASS is "
    "blank/'NOT AVAILABLE' on 8,822 of the 94,619 national lines (9%), so any high-voltage line "
    "that was never classified is excluded. This layer is 'CLASSIFIED at 345 kV or above'.\n\n"
    "VOLTAGE carried HIFLD's -999999 sentinel on 14,248 national features (15%) — blanked here.")
write("transmission-345kv", tl, m, "SOURCEDATE")

# ---- natural gas, interstate -------------------------------------------------
ng = [f for f in load("pipelines-natgas")
      if (f.get("properties") or {}).get("TYPEPIPE") == "Interstate"]
for f in ng:
    p = f["properties"]
    p["name"] = clean(p.get("Operator")) or "Interstate gas pipeline"
m = base("Natural gas interstate pipelines",
    "The interstate natural-gas transmission network — 17,996 of 32,892 national gas pipelines. "
    "Intrastate lines (14,896) are excluded to fit the layer cap; interstate is the backbone, "
    "which is what large-load siting follows.",
    ["pipelines","natural-gas","energy","siting"], "energy",
    "Answers: where interstate natural-gas pipelines run, and how far a site is from gas supply.")
m["layer"] = {"geometry":"line","file":"pipelines-natgas-interstate.geojson",
    "name":"Natural gas pipelines (interstate)",
    "description":"Interstate natural-gas transmission pipelines.",
    "source":"HIFLD Natural Gas Interstate and Intrastate Pipelines","year":2024,
    "pathKey":"_path","labelKey":"name","popupFields":["Operator","Status","TYPEPIPE"],
    "color":"#0369a1","width":1.5}
m["notes"] = ("SUBSET: TYPEPIPE = 'Interstate' only (17,996 of 32,892). Intrastate excluded to "
    "clear the 20,000 feature cap. TVA Allen was converted from coal to natural gas, which is "
    "why this layer matters to the Memphis cluster specifically.")
write("pipelines-natgas-interstate", ng, m)

# ---- the three small pipeline families ---------------------------------------
for slug, title, colour, desc, ans in [
    ("pipelines-petroleum", "Petroleum product pipelines", "#7c2d12",
     "Refined petroleum product pipelines — 329 nationally. Relevant to refinery sites: the "
     "Memphis cluster includes the Valero refinery.",
     "Answers: where refined petroleum product pipelines run, and how far a site is from one."),
    ("pipelines-crude", "Crude oil trunk pipelines", "#44403c",
     "Crude oil trunk pipelines — 236 nationally.",
     "Answers: where crude oil trunk pipelines run, and how far a site is from one."),
    ("pipelines-hgl", "Hydrocarbon gas liquids pipelines", "#4d7c0f",
     "Hydrocarbon gas liquids (NGL) pipelines — 133 nationally.",
     "Answers: where hydrocarbon gas liquids pipelines run, and how far a site is from one."),
]:
    fs = load(slug)
    for f in fs:
        p = f["properties"]
        p["name"] = clean(p.get("Pipename")) or clean(p.get("Opername")) or title
    m = base(title, desc, ["pipelines","energy","extraction","siting"], "energy", ans)
    m["layer"] = {"geometry":"line","file":f"{slug}.geojson","name":title,
        "description":desc.split(".")[0] + ".","source":FED,"year":2024,
        "pathKey":"_path","labelKey":"name","popupFields":["Pipename","Opername"],
        "color":colour,"width":1.5}
    write(slug, fs, m)

# ---- power plants ------------------------------------------------------------
pp = load("power-plants")
m = base("Power plants",
    "Every US electric generating plant with its primary fuel and nameplate capacity, plus "
    "per-fuel megawatt columns (coal, gas, nuclear, hydro, solar, wind, battery). 13,446 plants. "
    "The workbook's Memphis cluster includes TVA Allen, converted from coal to natural gas.",
    ["power-plants","energy","generation","siting"], "energy",
    "Answers: where electricity is generated, by what fuel, and at what capacity — and how far "
    "a site is from generation.")
m["layer"] = {"geometry":"point","file":"power-plants.geojson","name":"Power plants",
    "description":"US electric generating plants by primary fuel and capacity.",
    "source":"HIFLD Power Plants in the U.S.","year":2024,
    "latKey":"_lat","lngKey":"_lng","labelKey":"Plant_Name",
    "popupFields":["Utility_Na","PrimSource","tech_desc","Total_MW","sector_nam","City","County","State"],
    "color":"#dc2626"}
m["notes"] = ("Carries County and State as text, so it is county-joinable after a name match — "
    "but no FIPS column, so a GEOID needs deriving before it can feed a county analysis.\n\n"
    "Per-fuel MW columns (Coal_MW, NG_MW, Nuclear_MW, Solar_MW, Wind_MW, Bat_MW...) are in the "
    "file and readable through the rows API, but cannot be map layers: a manifest declares one "
    "`meta.layer`.")
write("power-plants", pp, m, "Period", "year")

# ---- coal mines -------------------------------------------------------------
cm = load("coal-mines")
for f in cm:
    p = f["properties"]
    st, co = p.get("MINE_STATE"), p.get("FIPS_COUNT")
    try:
        p["GEOID"] = f"{int(st):02d}{int(co):03d}"   # derivation, not a geocode
    except Exception:
        p["GEOID"] = ""
m = base("Coal mines, surface and underground",
    "Active US coal mines with type and annual production in short tons — 560 nationally, "
    "concentrated in WV (166), PA (116), KY (112) and VA (43). Kentucky and Virginia both hold "
    "redevelopment sites.",
    ["coal","mining","extraction","energy"], "land",
    "Answers: where coal is mined, by what method and at what tonnage, and how far a site is "
    "from active extraction.")
m["layer"] = {"geometry":"point","file":"coal-mines.geojson","name":"Coal mines",
    "description":"Active US surface and underground coal mines with annual production.",
    "source":"HIFLD Surface and Underground Coal Mines in the U.S.","year":2024,
    "latKey":"_lat","lngKey":"_lng","labelKey":"MINE_NAME",
    "popupFields":["MINE_TYPE","state","MINE_COUNT","PRODUCTION","PHYSICAL_U","MSHA_ID"],
    "color":"#1c1917"}
m["lineage"]["enriched"] = [{
    "field": "GEOID",
    "method": "derived by construction from MINE_STATE (state FIPS) + FIPS_COUNT (county FIPS), "
              "zero-padded. No lookup and no inference — exact, so it applies and never queues.",
    "date": "2026-10-06"}]
m["notes"] = ("Field names in the source are misleading and kept as-is: MINE_COUNT holds the "
    "county NAME, FIPS_COUNT holds the county FIPS code. PRODUCTION is annual short tons; "
    "PHYSICAL_U names the unit rather than assuming it.")
write("coal-mines", cm, m, "PERIOD", "year")
