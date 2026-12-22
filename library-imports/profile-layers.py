#!/usr/bin/env python3
"""Assemble each paged download and judge it against the layer pipeline.

The pipeline takes county | point | line | state — there is no polygon
geometry — and caps a layer at 20,000 features / 500,000 vertices. So the
useful question per download is not "did it come down" but "what can this
become", and that is what this prints.
"""
import json, glob, os, collections, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_FEATURES, MAX_VERTICES = 20_000, 500_000
SUPPORTED = {"Point": "point", "LineString": "line", "MultiLineString": "line"}
# Federal "unknown" wearing the costume of a value.
SENTINEL_NUMS = {-999999, -99999, -9999, 999999}
SENTINEL_TEXT = {"NOT AVAILABLE", "NOT APPLICABLE", "UNKNOWN", "N/A", "NA", ""}

def vcount(g):
    t, c = g.get("type"), g.get("coordinates")
    if c is None: return 0
    if t == "Point": return 1
    if t == "LineString" or t == "MultiPoint": return len(c)
    if t == "MultiLineString" or t == "Polygon": return sum(len(p) for p in c)
    if t == "MultiPolygon": return sum(len(r) for p in c for r in p)
    return 0

for slug in sorted(d.replace("-pages", "") for d in os.listdir(HERE) if d.endswith("-pages")):
    pages = sorted(glob.glob(os.path.join(HERE, f"{slug}-pages", "*.json")))
    if not pages: continue
    feats, types, verts = [], collections.Counter(), 0
    for p in pages:
        for f in json.load(open(p)):
            g = f.get("geometry") or {}
            types[g.get("type") or "(null)"] += 1
            verts += vcount(g)
            feats.append(f)
    if not feats: continue

    print("=" * 66)
    print(f"{slug}   {len(feats):,} features, {verts:,} vertices")
    gtypes = set(types)
    mapped = {SUPPORTED.get(t) for t in gtypes}
    if None in mapped or not mapped:
        print(f"  geometry   : {dict(types)}  →  NOT SUPPORTED by the pipeline")
    else:
        print(f"  geometry   : {dict(types)}  →  '{mapped.pop()}'")
    over_f = len(feats) > MAX_FEATURES
    over_v = verts > MAX_VERTICES
    print(f"  vs caps    : features {'OVER' if over_f else 'ok'} ({len(feats):,}/{MAX_FEATURES:,}), "
          f"vertices {'OVER' if over_v else 'ok'} ({verts:,}/{MAX_VERTICES:,})")

    props = feats[0].get("properties") or {}
    # date-ish fields, and whether they are epoch ms
    for k in props:
        if any(w in k.upper() for w in ("DATE", "YEAR", "_DT", "UPDATED")):
            vals = [ (f.get("properties") or {}).get(k) for f in feats ]
            nums = [v for v in vals if isinstance(v, (int, float)) and v and v > 10**11]
            txt  = [v for v in vals if isinstance(v, str) and v.strip()]
            yrs  = [v for v in vals if isinstance(v, (int, float)) and v and 1800 < v < 2100]
            bits = []
            if nums:
                lo = datetime.datetime.utcfromtimestamp(min(nums)/1000).date()
                hi = datetime.datetime.utcfromtimestamp(max(nums)/1000).date()
                bits.append(f"epoch-ms {lo}..{hi} on {len(nums):,}")
            if yrs: bits.append(f"year {int(min(yrs))}..{int(max(yrs))} on {len(yrs):,}")
            if txt: bits.append(f"text on {len(txt):,}")
            if bits: print(f"  date field : {k}  →  {'; '.join(bits)}")

    # sentinel scan
    hits = []
    for k in props:
        vals = [(f.get("properties") or {}).get(k) for f in feats]
        n = sum(1 for v in vals if (isinstance(v, (int, float)) and v in SENTINEL_NUMS)
                or (isinstance(v, str) and v.strip().upper() in SENTINEL_TEXT))
        if n > len(feats) * 0.02:
            hits.append((k, n))
    if hits:
        hits.sort(key=lambda x: -x[1])
        print("  sentinels  : " + ", ".join(f"{k} {n:,} ({n/len(feats)*100:.0f}%)" for k, n in hits[:6]))

    for key in ("State", "STATE", "state", "t_state", "p_state"):
        if key in props:
            sts = collections.Counter((f.get("properties") or {}).get(key) or "(blank)" for f in feats)
            print(f"  states     : {len(sts)} distinct; top {dict(sts.most_common(4))}")
            break
