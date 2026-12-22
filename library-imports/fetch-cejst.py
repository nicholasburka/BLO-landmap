#!/usr/bin/env python3
"""Fetch the archived CEJST tract table — attributes only, no geometry.

The geometry is 73,767 tract polygons, which the layer pipeline cannot take
(no polygon geometry) and which we do not need: CEJST is tabular data keyed
by GEOID10, and the plan is to roll it up to county GEOID, which is a shape
the pipeline already draws. Skipping geometry makes this ~40x smaller.
"""
import json, os, time, urllib.request

BASE = ("https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/"
        "usa_november_2022/FeatureServer/0")
PAGE = 2000
HERE = os.path.dirname(os.path.abspath(__file__))
PAGES = os.path.join(HERE, "cejst-pages")
os.makedirs(PAGES, exist_ok=True)
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}

def get(url, tries=4):
    for n in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.loads(r.read().decode())
        except Exception:
            if n == tries - 1: raise
            time.sleep(2 ** n)

total = get(f"{BASE}/query?where=1%3D1&returnCountOnly=true&f=json")["count"]
print(f"CEJST tracts: {total:,}", flush=True)

offset, got = 0, 0
while offset < total:
    path = os.path.join(PAGES, f"p{offset:06d}.json")
    if os.path.exists(path) and os.path.getsize(path) > 0:
        offset += PAGE; continue
    d = get(f"{BASE}/query?where=1%3D1&outFields=*&returnGeometry=false&f=json"
            f"&resultOffset={offset}&resultRecordCount={PAGE}")
    rows = [f.get("attributes", {}) for f in (d.get("features") or [])]
    json.dump(rows, open(path, "w"))
    got += len(rows); offset += PAGE
    if (offset // PAGE) % 8 == 0: print(f"  {offset:,}/{total:,}", flush=True)
    if not rows:
        print("  empty page — stopping", flush=True); break

print(f"fetched {got:,} tract rows", flush=True)
