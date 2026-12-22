#!/usr/bin/env python3
"""Page the HIFLD transmission-lines FeatureServer down to one GeoJSON.

Written as a resumable pass: each page lands as its own file, so an
interrupted run costs one page and not the whole 94,619 features. The
assemble step is separate and reads whatever pages are on disk.
"""
import json, os, sys, time, urllib.request, urllib.error

BASE = ("https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/"
        "US_Electric_Power_Transmission_Lines/FeatureServer/0")
PAGE = 2000
OUT = os.path.dirname(os.path.abspath(__file__))
PAGES = os.path.join(OUT, "transmission-pages")
os.makedirs(PAGES, exist_ok=True)

def get(url, tries=4):
    for n in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=180) as r:
                return json.loads(r.read().decode())
        except Exception as e:
            if n == tries - 1:
                raise
            # transient: back off rather than hammering a federal service
            time.sleep(2 ** n)

total = get(f"{BASE}/query?where=1%3D1&returnCountOnly=true&f=json")["count"]
print(f"total features: {total}", flush=True)

offset, pages, fetched = 0, 0, 0
while offset < total:
    path = os.path.join(PAGES, f"p{offset:06d}.json")
    if os.path.exists(path) and os.path.getsize(path) > 0:
        offset += PAGE; pages += 1
        continue
    url = (f"{BASE}/query?where=1%3D1&outFields=*&outSR=4326&f=geojson"
           f"&resultOffset={offset}&resultRecordCount={PAGE}")
    d = get(url)
    feats = d.get("features") or []
    with open(path, "w") as f:
        json.dump(feats, f)
    fetched += len(feats)
    offset += PAGE; pages += 1
    print(f"  page {pages}: +{len(feats)} (offset {offset}/{total})", flush=True)
    if not feats:
        print("  empty page — stopping", flush=True)
        break

print(f"pages on disk: {pages}, fetched this run: {fetched}", flush=True)
