#!/usr/bin/env python3
import os
import json, os, sys, time, urllib.request, urllib.error, urllib.parse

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


ENV_PATH = f"{REPO_ROOT}/server/.env"

def read_env(path):
    out = {}
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out

env = read_env(ENV_PATH)
USERNAME = env.get("FCC_USERNAME")
API_KEY = env.get("FCC_API_KEY")

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36")

AS_OF = "2026-06-30"
sc = "Summary by Geography Type - Other Geographies"

for attempt in range(3):
    time.sleep(3)
    q = urllib.parse.urlencode({"category": "Summary", "subcategory": sc})
    url = f"https://broadbandmap.fcc.gov/api/public/map/downloads/listAvailabilityData/{AS_OF}?{q}"
    req = urllib.request.Request(url, headers={
        "username": USERNAME,
        "hash_value": API_KEY,
        "User-Agent": UA,
        "Accept": "application/json",
    })
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            body = r.read().decode()
            d = json.loads(body)
            print(f"attempt {attempt} -> status {r.status}, result_count={d.get('result_count')}")
            if d.get('result_count'):
                path = f"{STAGING_ROOT}/download/fcc/list-availability-2026-06-30-other-geographies.json"
                with open(path, "w") as fh:
                    fh.write(body)
                print("cached", path)
    except urllib.error.HTTPError as e:
        body = e.read().decode(errors="replace")
        print(f"attempt {attempt} -> HTTPError {e.code}: {body[:300]}")
    except urllib.error.URLError as e:
        print(f"attempt {attempt} -> URLError {e}")
