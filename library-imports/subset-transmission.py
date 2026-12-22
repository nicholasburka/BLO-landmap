#!/usr/bin/env python3
"""Cut display subsets from the national transmission layer.

The national file is the ANALYSIS input: 2.85M vertices, 5.7x over
LAYER_MAX_VERTICES, and 11 sites x 2.85M = 31M segment tests, over P7-5's
20M budget. It can only ever run through the local CLI.

What the map SHIPS has to fit the caps, so this cuts candidate subsets and
reports exact vertex counts for each — no estimates, because the caps refuse
on the real number.
"""
import json, os, collections

HERE = os.path.dirname(os.path.abspath(__file__))
src = json.load(open(os.path.join(HERE, "transmission-lines.geojson")))
feats = src["features"]

MAX_FEATURES, MAX_VERTICES = 20_000, 500_000

def vcount(f):
    g = f["geometry"]; c = g["coordinates"]
    return len(c) if g["type"] == "LineString" else sum(len(p) for p in c)

# Cumulative, highest voltage class first — siting follows the backbone.
TIERS = [
    ("735 AND ABOVE", ["735 AND ABOVE"]),
    ("500 kV and above", ["735 AND ABOVE", "500", "DC"]),
    ("345 kV and above", ["735 AND ABOVE", "500", "DC", "345"]),
    ("220 kV and above", ["735 AND ABOVE", "500", "DC", "345", "220-287"]),
    ("100 kV and above", ["735 AND ABOVE", "500", "DC", "345", "220-287", "100-161"]),
]

print(f"{'subset':<22} {'features':>9} {'vertices':>11}  fits caps")
print("-" * 60)
chosen = None
for label, classes in TIERS:
    keep = [f for f in feats if f["properties"].get("VOLT_CLASS") in classes]
    v = sum(vcount(f) for f in keep)
    ok = len(keep) <= MAX_FEATURES and v <= MAX_VERTICES
    print(f"{label:<22} {len(keep):>9,} {v:>11,}  {'yes' if ok else 'NO'}")
    if ok:
        chosen = (label, classes, keep, v)

print(f"\n{'national (analysis input)':<22} {len(feats):>9,} {sum(vcount(f) for f in feats):>11,}  NO")

if chosen:
    label, classes, keep, v = chosen
    out = os.path.join(HERE, "transmission-lines-display.geojson")
    json.dump({"type": "FeatureCollection", "features": keep}, open(out, "w"))
    mb = os.path.getsize(out) / 1e6
    print(f"\nwrote widest subset that fits: {label}")
    print(f"  {len(keep):,} features, {v:,} vertices, {mb:.1f} MB")
    print(f"  → {os.path.basename(out)}")
    st = collections.Counter(f["properties"].get("STATUS", "(blank)") for f in keep)
    print(f"  status: {dict(st.most_common(4))}")
