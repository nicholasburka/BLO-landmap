#!/usr/bin/env python3
"""Roll archived CEJST tract indicators up to county GEOID.

Why a rollup at all: CEJST is 73,767 census TRACTS as polygons. The layer
pipeline takes county | point | line | state and has no polygon geometry, and
73,767 features is 3.7x the feature cap either way. But CEJST is really a
table keyed by GEOID10, and county is a shape the map already draws — so the
honest move is to aggregate rather than to centroid-reduce or raise caps.

Three things this gets right, each of which is wrong in the naive version:

1. **Population-weighted, never a plain mean.** A 40-person rural tract and a
   6,000-person urban tract are not one vote each. Every share and percentile
   here is weighted by TPF.
2. **Blank is not zero for redlining.** HRS_ET is ' ' where no HOLC map ever
   covered the tract — roughly 200 cities were mapped, so most of the country
   is blank. Counting blank as "not redlined" would report the rural South as
   free of redlining. Blank tracts leave the denominator instead, and the
   county reports null when nothing in it was ever scored.
3. **The denominators travel with the numbers.** tracts, population and
   redlined_tracts_scored ship as columns, so a reader can see what a share
   is a share OF.

What it loses, and the manifest must say so: within-county variation. A county
at 30% disadvantaged may be one devastated tract beside nine comfortable ones.
County is the resolution the map draws, not the resolution the harm occurs at.
"""
import json, glob, csv, os, collections

HERE = os.path.dirname(os.path.abspath(__file__))

CATEGORIES = {
    "N_WTR": "water_wastewater", "N_WKFC": "workforce", "N_CLT": "climate",
    "N_ENY": "energy", "N_TRN": "transportation", "N_HSG": "housing",
    "N_PLN": "legacy_pollution", "N_HLTH": "health",
}
PERCENTILES = {
    "PM25F_PFS": "pm25", "DSF_PFS": "diesel_pm", "TF_PFS": "traffic",
    "NPL_PFS": "superfund_proximity", "RMP_PFS": "rmp_proximity",
    "TSDF_PFS": "hazwaste_proximity", "EBF_PFS": "energy_burden",
    "HBF_PFS": "housing_burden", "P100_PFS": "poverty_under_100fpl",
    "LLEF_PFS": "low_life_expectancy", "UF_PFS": "unemployment",
    "LMI_PFS": "low_median_income",
}

def num(v):
    if v is None: return None
    s = str(v).strip()
    if s == "" or s.lower() in ("none", "nan"): return None
    try: return float(s)
    except ValueError: return None

def flag(v):
    """0/1 flag; blank/None means 'not determined', not 'no'."""
    if v is None: return None
    s = str(v).strip()
    if s == "": return None
    return 1 if s == "1" else (0 if s == "0" else None)

counties = collections.defaultdict(lambda: {
    "state": "", "county": "", "tracts": 0, "population": 0.0,
    "disadv_pop": 0.0, "disadv_known_pop": 0.0,
    "cat_pop": collections.defaultdict(float), "cat_known": collections.defaultdict(float),
    "red_pop": 0.0, "red_scored_pop": 0.0, "red_scored_tracts": 0,
    "pct_num": collections.defaultdict(float), "pct_den": collections.defaultdict(float),
})

tracts_total = 0
for p in sorted(glob.glob(os.path.join(HERE, "cejst-pages", "*.json"))):
    for r in json.load(open(p)):
        geoid10 = str(r.get("GEOID10") or "").strip()
        if len(geoid10) < 11:
            continue
        tracts_total += 1
        c = counties[geoid10[:5]]
        c["state"] = r.get("SF") or c["state"]
        c["county"] = r.get("CF") or c["county"]
        c["tracts"] += 1
        pop = num(r.get("TPF")) or 0.0
        c["population"] += pop

        d = flag(r.get("SN_C"))
        if d is not None:
            c["disadv_known_pop"] += pop
            if d == 1: c["disadv_pop"] += pop

        for key, name in CATEGORIES.items():
            f = flag(r.get(key))
            if f is not None:
                c["cat_known"][name] += pop
                if f == 1: c["cat_pop"][name] += pop

        # Redlining: blank means never HOLC-mapped. It leaves the denominator.
        h = flag(r.get("HRS_ET"))
        if h is not None:
            c["red_scored_pop"] += pop
            c["red_scored_tracts"] += 1
            if h == 1: c["red_pop"] += pop

        for key, name in PERCENTILES.items():
            v = num(r.get(key))
            if v is not None and pop > 0:
                c["pct_num"][name] += v * pop
                c["pct_den"][name] += pop

def share(n, d):
    return round(n / d * 100, 2) if d > 0 else ""

cols = (["GEOID", "state", "county", "tracts", "population",
         "pct_pop_disadvantaged"]
        + [f"pct_pop_{n}" for n in CATEGORIES.values()]
        + ["pct_pop_redlined", "redlined_tracts_scored"]
        + [f"pctile_{n}" for n in PERCENTILES.values()])

out = os.path.join(HERE, "cejst-by-county.csv")
with open(out, "w", newline="") as fh:
    w = csv.writer(fh)
    w.writerow(cols)
    for geoid in sorted(counties):
        c = counties[geoid]
        row = [geoid, c["state"], c["county"], c["tracts"], int(c["population"]),
               share(c["disadv_pop"], c["disadv_known_pop"])]
        for n in CATEGORIES.values():
            row.append(share(c["cat_pop"][n], c["cat_known"][n]))
        # null, not 0, where no tract in the county was ever HOLC-scored
        row.append(share(c["red_pop"], c["red_scored_pop"]) if c["red_scored_tracts"] else "")
        row.append(c["red_scored_tracts"])
        for n in PERCENTILES.values():
            den = c["pct_den"][n]
            row.append(round(c["pct_num"][n] / den, 4) if den > 0 else "")
        w.writerow(row)

scored = sum(1 for c in counties.values() if c["red_scored_tracts"])
print(f"tracts read      : {tracts_total:,}")
print(f"counties written : {len(counties):,}")
print(f"output           : {os.path.getsize(out)/1000:.0f} KB → {os.path.basename(out)}")
print(f"columns          : {len(cols)}")
print()
print(f"counties with ANY HOLC-scored tract : {scored:,} of {len(counties):,} "
      f"({scored/len(counties)*100:.0f}%) — the rest report blank, not 0%")
