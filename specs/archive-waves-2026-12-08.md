# Bringing external sources into the archive, in waves

Nick, 2026-12-08: "choose 15–25 of our external sources and try to query
(respectfully) national data. Start with a wave of 3–5 so we can thoroughly
make sure we import them well, they will be mappable, we have good metadata,
we upgrade their status from external source to our archive."

## How a source becomes "Our archive"

Research (2026-12-08): readiness keeps a source row `as: 'source'` forever; a
held copy is always a NEW dataset row. The library's Replicate action records
the link as `source.replication = { status: 'replicated', dataset }` on the
source. Hand-made imports now also write `lineage.source = <source slug>` on
the dataset. Catalog rows carry `replicatedTo` / `replicatedFrom`
(commit 28fb036); the Datasets page lists the held copy and drops the
replicated source from "External source"; the entry page says "Replicated
from …" / "Held copy: …"; the global search skips a source when its copy is in
the same results. The two earlier imports (FracTracker, QCEW) were linked the
same way in this wave.

## The pattern

One Python script per source in `/Users/mac/Desktop/BLO/library-staging/download/`
(ArcGIS paging at the service's `maxRecordCount`, an on-disk page cache so
re-runs never re-fetch, one request at a time with a pause, a real User-Agent,
`returnGeometry=false` for county tables, sentinel blanking, category folding,
lat/lng cross-checked against geometry), writing
`library-staging/<wave>/library/datasets/<slug>/{file, meta.json}` with: title,
organization, category, status published, coverage national, `dates`
{covers, published, fetched}, tags, `meta.description`/`whatItAnswers`,
`lineage` {from, source, script, cleaning, licence, knownGaps}, one `layer`
block, `measures` for county tables, `rows` {titleColumn, searchColumns,
keyColumn}. Validation before the push: the server's own parser
(`parseLayerBlock`, `parseMeasures`, `parseRowSearch`, `projectCountyValues` /
`projectPointFeatures` via `npx tsx -e`), `npm run library -- dates --dir`,
then `status` read line by line, then `push`, which reindexes production
itself. The local stack cannot index a hand-copied folder (its reindex syncs
the mirror from the bucket first), so the map check happens after the push.

## Wave 1 — pushed 2026-12-08 (19 files; production reindexed, 116 entries)

| Dataset | Source | Layer | Rows | Notes |
|---|---|---|---|---|
| `fema-nri-county` | fema-national-risk-index | county, RISK_SCORE 0–100 + 10 measures (EAL, SOVI, RESL, coastal flood, hurricane, tornado, wildfire, drought, heat wave, earthquake) | 3,232 (88 blank composite) | NRI 1.20 (Dec 2025). The county service has no riverine-flood fields; "Insufficient Data" / "Data Unavailable" blanked |
| `superfund-npl-sites` | epa-superfund-npl | points, Site_Name | 1,840 | status, listing date, score; dates normalised; `#8c3a3a` |
| `landfill-gas-projects-lmop` | epa-lmop-landfills | points, built label | 651 | union of the Direct/Electricity/Upgraded project layers — projects, not every landfill; `published` left to a human; `#7c6a3f` |
| `opportunity-zones-county` | hud-opportunity-zones | county, designated tracts (count) | 2,153 | tract polygons aggregated by county; absent = no designated tract, drawn blank not zero; share not computed (the layer carries only designated tracts) |
| `ag-census-black-producers-county` | usda-census-of-agriculture | county, Black producers (count) + operations, acres, share | 3,078 | no-key bulk file (470 MB); `(D)` blank, `(Z)` zero; published 2024-02-13 |

Checks after the push (local stack synced from the bucket): 45 internal
layers listed (measures nest under their parent), values served for every
county layer (NRI 3,144 / OZ 2,153 / Ag 3,078), features for both point layers
with `_key`, and `replicatedFrom`/`replicatedTo` on the paired rows.

## Wave 2 — in progress 2026-12-08

Research verdicts: soil feasible now (Soil Data Access per-state SQL, NCCPI
3.0 via `cointerp`, acreage-weighted per survey area → counties, combined
surveys flagged); parks feasible now (USGS PAD-US statistics by county + NPS
unit centroids, 437 points); ease of building feasible now at county level
(Census Building Permits Survey county annual 2024, units permitted and per
1,000 residents) with the policy datasets (Wharton, National Zoning Atlas,
FEMA BCAT, AEI state tracker) held for wave 3 pending licence or geometry;
flood zones: no new source (NFHL stays place-level; NRI coastal only);
wetlands: wait (no open county-level extent; EPA EnviroAtlas is per HUC-12).

Staging tree `library-staging/wave2`: `soil-productivity-nccpi-county`,
`protected-land-county`, `national-park-units`, `building-permits-county`.

## Not yet, and why

- Hundreds of thousands of points (ECHO 2.3 M, UST 738 k, ATTAINS 534 k,
  Brownfields 64 k) need per-county aggregation queries, not a pull.
- Polygons and rasters (NFHL, NWI, PAD-US geometry, SSURGO, NCED, NHD) cannot
  draw; county summaries are the route where one exists.
- Keyed APIs: Census ACS, NASS Quick Stats REST, AirNow, EIA; commercial:
  Regrid. Manual only: PHMSA NPMS, FSA offices. State-only: AL/GA/NC entries.
