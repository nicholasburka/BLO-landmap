#!/usr/bin/env python3
"""Assemble the paged transmission download into one layer, and profile it.

Two jobs, deliberately together: the profile is what tells us whether the
assembled file is honest, so it runs over the same objects we write rather
than over a re-read of them.
"""
import json, glob, os, collections

HERE = os.path.dirname(os.path.abspath(__file__))
OUT  = os.path.join(HERE, "transmission-lines.geojson")

# HIFLD's "unknown" sentinels. Left in place they read as real voltages and
# would silently poison any filter or choropleth built on VOLTAGE.
SENTINELS = {-999999, -999999.0, -99999, 999999}

KEEP = ["ID", "TYPE", "STATUS", "OWNER", "VOLTAGE", "VOLT_CLASS",
        "SOURCE", "SOURCEDATE", "VAL_DATE", "VAL_METHOD", "INFERRED",
        "SUB_1", "SUB_2", "NAICS_DESC"]

feats, vertices, parts = [], 0, 0
voltage_sentinel = 0
voltages, statuses, classes, owners = [], collections.Counter(), collections.Counter(), collections.Counter()
dates, bad_geom = [], 0

for p in sorted(glob.glob(os.path.join(HERE, "transmission-pages", "*.json"))):
    for f in json.load(open(p)):
        g = f.get("geometry") or {}
        coords = g.get("coordinates")
        if not coords:
            bad_geom += 1
            continue
        # LineString -> [[x,y]...]; MultiLineString -> [[[x,y]...]...]
        if g.get("type") == "LineString":
            segs = [coords]
        else:
            segs = coords
        parts += len(segs)
        vertices += sum(len(s) for s in segs)

        a = f.get("properties") or {}
        v = a.get("VOLTAGE")
        if isinstance(v, (int, float)):
            if v in SENTINELS or v < 0:
                voltage_sentinel += 1
                v = None
            else:
                voltages.append(v)
        props = {k: a.get(k) for k in KEEP if a.get(k) not in (None, "", " ")}
        if v is None:
            props.pop("VOLTAGE", None)
        else:
            props["VOLTAGE"] = v
        statuses[a.get("STATUS") or "(blank)"] += 1
        classes[a.get("VOLT_CLASS") or "(blank)"] += 1
        owners[a.get("OWNER") or "(blank)"] += 1
        d = a.get("SOURCEDATE") or a.get("VAL_DATE")
        if d: dates.append(d)

        feats.append({"type": "Feature", "geometry": g, "properties": props})

with open(OUT, "w") as f:
    json.dump({"type": "FeatureCollection", "features": feats}, f)

mb = os.path.getsize(OUT) / 1e6
print(f"features written : {len(feats):,}")
print(f"dropped, no geom : {bad_geom}")
print(f"line parts       : {parts:,}")
print(f"vertices         : {vertices:,}   (avg {vertices/max(len(feats),1):.1f}/feature)")
print(f"output           : {mb:.1f} MB  → {os.path.basename(OUT)}")
print()
print(f"VOLTAGE sentinels nulled : {voltage_sentinel:,}  ({voltage_sentinel/len(feats)*100:.1f}%)")
if voltages:
    voltages.sort()
    print(f"VOLTAGE real range       : {voltages[0]:g} – {voltages[-1]:g} kV   (median {voltages[len(voltages)//2]:g})")
print()
print("STATUS      :", dict(statuses.most_common(5)))
print("VOLT_CLASS  :", dict(classes.most_common(8)))
print("top owners  :", dict(owners.most_common(4)))
if dates:
    ds = sorted(d for d in dates if isinstance(d, str))
    nums = sorted(d for d in dates if isinstance(d, (int, float)))
    if nums:
        import datetime
        lo = datetime.datetime.utcfromtimestamp(nums[0]/1000).date()
        hi = datetime.datetime.utcfromtimestamp(nums[-1]/1000).date()
        print(f"dates (epoch ms) : {lo} – {hi}   on {len(nums):,} features")
    if ds:
        print(f"dates (text)     : {ds[0]} – {ds[-1]}   on {len(ds):,} features")
