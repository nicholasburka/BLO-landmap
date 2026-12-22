#!/usr/bin/env python3
"""Page any ArcGIS FeatureServer layer down to GeoJSON, resumably.

Generalised out of the transmission pass so the next federal layer is a
command line and not another script. Usage:

    fetch-arcgis.py <slug> <layer-url> [page-size]

Each page lands as its own file under <slug>-pages/, so an interrupted run
costs one page. Re-running skips what is already on disk.
"""
import json, os, sys, time, urllib.request

slug, base = sys.argv[1], sys.argv[2].rstrip("/")
page = int(sys.argv[3]) if len(sys.argv) > 3 else 1000
HERE = os.path.dirname(os.path.abspath(__file__))
pages_dir = os.path.join(HERE, f"{slug}-pages")
os.makedirs(pages_dir, exist_ok=True)

# Some federal ArcGIS hosts 403 urllib's default user agent outright.
UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest; +https://github.com/blo)"}

def get(url, tries=4):
    for n in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.loads(r.read().decode())
        except Exception:
            if n == tries - 1: raise
            time.sleep(2 ** n)

total = get(f"{base}/query?where=1%3D1&returnCountOnly=true&f=json")["count"]
print(f"{slug}: {total:,} features, page size {page}", flush=True)

offset, got, skipped = 0, 0, 0
while offset < total:
    path = os.path.join(pages_dir, f"p{offset:07d}.json")
    if os.path.exists(path) and os.path.getsize(path) > 0:
        offset += page; skipped += 1; continue
    d = get(f"{base}/query?where=1%3D1&outFields=*&outSR=4326&f=geojson"
            f"&resultOffset={offset}&resultRecordCount={page}")
    feats = d.get("features") or []
    json.dump(feats, open(path, "w"))
    got += len(feats); offset += page
    if (offset // page) % 10 == 0:
        print(f"  {offset:,}/{total:,}", flush=True)
    if not feats:
        print("  empty page — stopping", flush=True); break

print(f"{slug}: fetched {got:,}, skipped {skipped} existing pages", flush=True)
