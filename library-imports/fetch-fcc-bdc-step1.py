#!/usr/bin/env python3
import os
import json, os, sys, urllib.request, urllib.error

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
if not USERNAME or not API_KEY:
    print("missing FCC_USERNAME or FCC_API_KEY in server/.env", file=sys.stderr)
    sys.exit(1)

BASE_CANDIDATES = [
    "https://broadbandmap.fcc.gov/api/public/map/listAsOfDates",
    "https://broadbandmap.fcc.gov/api/public/map/listAsOfDates/",
]

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36")

CACHE_DIR = f"{STAGING_ROOT}/download/fcc"
os.makedirs(CACHE_DIR, exist_ok=True)

for i, url in enumerate(BASE_CANDIDATES):
    req = urllib.request.Request(url, headers={
        "username": USERNAME,
        "hash_value": API_KEY,
        "User-Agent": UA,
        "Accept": "application/json",
    })
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            status = r.status
            body = r.read().decode()
            print(f"URL: {url} -> status {status}, body length {len(body)}")
            path = os.path.join(CACHE_DIR, f"list-as-of-dates{'-trailing' if url.endswith('/') else ''}.json")
            with open(path, "w") as fh:
                fh.write(body)
            print("cached to", path)
    except urllib.error.HTTPError as e:
        body = e.read().decode(errors="replace")
        print(f"URL: {url} -> HTTPError {e.code}: {body[:500]}")
    except urllib.error.URLError as e:
        print(f"URL: {url} -> URLError {e}")
