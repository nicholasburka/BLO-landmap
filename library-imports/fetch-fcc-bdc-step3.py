#!/usr/bin/env python3
import os
import json, os, sys, time, urllib.request, urllib.error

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

FILE_ID = 1905648
CACHE_DIR = f"{STAGING_ROOT}/download/fcc"
os.makedirs(CACHE_DIR, exist_ok=True)
OUT_ZIP = os.path.join(CACHE_DIR, f"availability-{FILE_ID}.zip")

url = f"https://broadbandmap.fcc.gov/api/public/map/downloads/downloadFile/availability/{FILE_ID}"

for attempt in range(6):
    req = urllib.request.Request(url, headers={
        "username": USERNAME,
        "hash_value": API_KEY,
        "User-Agent": UA,
        "Accept": "application/octet-stream, application/zip, */*",
    })
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            status = r.status
            ctype = r.headers.get("Content-Type")
            body = r.read()
            print(f"attempt {attempt} -> status {status}, content-type {ctype}, bytes {len(body)}")
            with open(OUT_ZIP, "wb") as fh:
                fh.write(body)
            print("saved to", OUT_ZIP)
            break
    except urllib.error.HTTPError as e:
        b = e.read().decode(errors="replace")
        print(f"attempt {attempt} -> HTTPError {e.code}: {b[:300]}")
        time.sleep(4)
    except urllib.error.URLError as e:
        print(f"attempt {attempt} -> URLError {e}")
        time.sleep(4)
