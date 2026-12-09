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

## Wave 2 — pushed 2026-12-08 (10 files over two pushes; production reindexed, 120 entries)

| Dataset | Source | Layer | Rows | Notes |
|---|---|---|---|---|
| `building-permits-county` | (no source entry; `lineage.from` = the Census file) | county, units permitted per 1,000 residents (index) + units, single-family, 5+, value, change vs 2023 | 3,028 | Census BPS `co2024a.txt`, imputed series; value fields are whole dollars (checked against the national total); denominator = NRI county population; absent = no reportable permits, not zero |
| `protected-land-county` | padus-protected-areas | county, percent of land in GAP 1–3 + federal/state/local acres | 3,220 (3,211 valued) | PAD-US 4.1 county vector analysis (CSV, 2025-03-31); matched by name (no FIPS in the file); 8 CT counties + Valdez-Cordova blank (boundary vintage); nine coastal counties exceed 100 % because marine protected areas count against land area |
| `national-park-units` | (no source entry) | points, 437 unit centroids | 437 | NPS Land Resources Division service, last edit 2026-11-20; organization `usfws` as the nearest DOI id (no NPS id in the vocabulary) |

| `soil-productivity-nccpi-county` | usda-nccpi-soil-productivity | county, NCCPI 3.0 (0–1, acreage-weighted) | 3,142 (3,131 valued) | one Soil Data Access SQL per state (51), survey areas → counties through SDA's own `laoverlap` table (no name parsing); 2,393 single / 353 combined / 385 partial surveys; the per-crop submodels exist for only ~12 states and were left out; `published` blank on purpose (a continuously refreshed mirror; snapshot 2026-10-26). Pushed 2026-12-08 (3 files; production 120 entries). Grundy County, Iowa tops it at 0.902 |

Wave 2 is complete: four datasets, two of them with a source entry linked
both ways.

Two defects found and fixed while checking wave 1 on the map (commits
09d6659, b6205de, 894129d): count and currency layers now use a log colour
ramp (five producers against a maximum of 451 painted basemap grey); applying
a scored query turns the county fill back on after a bare first paint; and the
county layer re-applies colours when it is added on load, so a pane whose
values arrived before the style no longer sits selected, loaded and invisible.

## Wave 2 — research (2026-12-08)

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

## Wave 4 — seven of eight pushed 2026-12-08 (17 files; production 128 entries)

| Dataset | Source | Layer | Rows | Notes |
|---|---|---|---|---|
| `acs-housing-tenure-county` | census-acs (key) | county, Black homeownership rate + 9 measures (tenure, Black household share, renter/owner cost burden, vacancy, rent, home value, incomes) | 3,222 | ACS 2020–2024 (published 2026-01-29, not the announced Dec date); Black rate blank under 50 Black households; 9 CT planning-region rows will not draw |
| `labor-market-county` | ac2ab072… (QCEW, `also`) | county, unemployment rate (fixed 0–15 ramp) + labour force, jobs, weekly wage, establishments, change since 2023 | 3,221 | LAUS now xlsx-only behind a bot wall (fetched by browser, cached); QCEW industry 10, agglvl 70; published 2026-05-19 from the file footer |
| `disaster-declarations-county` | (OpenFEMA, no source entry) | county, major disasters since 2000 + totals, emergencies, six hazard types | 3,239 | once per disaster; statewide designations kept apart; three FIPS remaps; eastern Kentucky tops |
| `broadband-county` | (FCC BDC API, credentials) | county, share of locations at 100/20 + 25/3, 1000/100, fiber | 3,232 | as of 2026-06-30, published 2026-11-24; "Any Terrestrial" = fixed excluding satellite; FCC notice in the licence line (internal app) |
| `hospitals` | (HIFLD archive) | points, 7,966 open hospitals | 7,966 | HIFLD Open deactivated 2025-08-26; the Data Rescue Project's final pull re-hosted on ArcGIS; data vintage 2024-05-14; `#0f766e` |
| `health-shortage-areas-county` | (HRSA, daily files) | county, primary-care HPSA score + dental, mental health, count | 3,087 with a designation | max score of designations touching the county; dental runs 0–26 |
| `regulated-sites-county` | epa-brownfields-acres | county, sites per 10,000 residents + Superfund, brownfields, USTs, ECHO facilities and significant violations, power plants, data centers | 3,220 | eight grouped requests nationally; ECHO carries a derived county FIPS; UST from EPA's own county roll-up (no Puerto Rico); zero vs blank decided per column |

| `ag-census-land-county` | usda-census-of-agriculture (`also`) | county, farmland value per acre (currency, log ramp) + 11 measures: total value, share of county land in farms, land in farms, farms, mean and median farm size, farmland owned by its operators, farms of 500 acres or more, cropland, pastureland, woodland | 3,078 | economics bulk file (12.5 M rows) streamed and cached; vocabulary read off the file (`AG LAND - ACRES` has no TOTAL county row; size-class roll-ups overlap); owned + rented = land in farms exactly; share of land in farms tops out at 110 (NASS's own base) |

Pushed 2026-12-08 as the eighth dataset (3 files; production 129 entries).
Publisher vocabulary gained `fcc`, `hrsa`, `hifld` (b48fd07).

## Shaded state maps (2026-12-08, fa50739)

A state block may carry `valueKey`/`dataType`/`unit`/`direction`/`range`; the
route then returns `{ geometry: 'state', values, count, skipped, range }` keyed
by state FIPS and the client paints a `state-choropleth` fill under the county
fill from the dissolved county polygons it already holds, same ramp as a county
layer. Shaded state layers stay out of the county index, weights and the
working-set composite; measures publish as `internal-<slug>~<column>`. A shaded
state layer trades its popup for the shade (popupFields stay declared, so it can
come back as its own ticket). The AEI tracker's primary is now `enacted` (shades
all 44 states); AEI's projected homes per year, blank in 37 states, is a
measure. Source manifests also now keep `replication.also` and
`replication.replicatedAt` (677abd6) instead of dropping them with a warning on
every reindex. Server half live after the next `railway up`.

## Wave 5 (2026-12-08, in progress)

| Dataset | Source | Layer | Rows | Notes |
|---|---|---|---|---|
| `heirs-property-act-state` | uniform-law-commission-uphpa (new) | shaded state, years in force of the Uniform Partition of Heirs Property Act (0 where not enacted — a true zero) + `enacted`; popup carries year, effective date, citation, version, notes | 52 (50 + DC + USVI) | 27 jurisdictions enacted 2011–2026; CA/DC/MD/VA widened it to all partitions, IA narrowed it; NC and KY 2026 bills confirmed NOT enacted; MN ch. 558A excluded (no buyout, no in-kind preference). ULC's page is a Power BI embed, so the table is hand-transcribed from one official page per row, cached; the script re-checks the ULC HTML each run. Pushed as wave5a (3 files; production 131). The `years` data type formats a calendar year as "2012.0 yrs", so `year_enacted` is popup-only until a calendar-year type exists. |
| `wetlands-county` | usfws-national-wetlands-inventory (`partial` → `replicated`) | county, wetland share of county land (vegetated classes; open water separate) + 9 measures | 3,220 | No county table exists anywhere (EnviroAtlas is HUC-12; NRI county figures unpublished; NLCD needs raster work). Built from the NWI REST layer's `outStatistics` sum of ACRES grouped by WETLAND_TYPE per county polygon, one polite request per county (1.2 s pause, cached, resumable, `--assemble`). Intersects, not clip: a polygon straddling a line counts in full on both sides, so coastal shares exceed 100 (San Francisco's open water 843 %). Pushed 2026-12-08 (3,220 rows, 0 failed; production 132). Median wetland share 3 %, three counties over 100; the open-water columns stay in the file but are not drawn (a county on a Great Lake reads 48,000 %). Vintage 1977/2026, service dated 2026-09-25. |

The public map's resting headline names a shaded state layer that is the only
thing on (6bfe99e); the pane already did through its scored list. Shaded state
layers pop up as well as shade (5dae19a): the valued-state payload carries its
rows (`features`, unlocated, only when the block names popup or detail
columns; measures inherit them), the client joins them to the shared fill by
`_state`, hover lifts the fill, click opens the P7-9 popup and no longer
inspects the county under it. Checked in a real browser on the AEI deep link.

## Wave 6 (chosen 2026-12-09) and the wave after

Every row of the coverage memo's ranked list has shipped. Against the gaps
that remain, Nick chose for wave 6 the datasets a map reviewer reads at a
glance and that need the least analysis: HMDA mortgage lending by race,
drinking-water violations, air quality, flood history, public schools,
energy pressure (interconnection queue and energy communities). Staged under
`library-staging/wave6/<slug>/` (one tree per dataset, pushed independently).

| Dataset | Source | Layer | Rows | Notes |
|---|---|---|---|---|
| `air-quality-county` | epa-aqs-air-quality (new) | county, unhealthy-or-worse AQI days 2025 + 12 measures (good/moderate/USG/unhealthy/very/hazardous days, share, max and median AQI, PM2.5 and ozone days) | 983 monitored; 2,237 blank (no monitor, not clean) | AQS pre-generated annual file keys by NAME; joined through AQS's own `aqs_sites.csv`, which still codes Connecticut by its eight legacy counties, so zero hand fixes. 2025 is the last complete year (median 364 days); 2026 was half a year. Eight counties exceed AQI 500 under EPA's 2024 PM2.5 breakpoints (El Paso 2,122), published as-is. Pushed 2026-12-09 (3 files). |
| `mortgage-lending-county` | cfpb-hmda (new) | county, Black home-purchase denial rate 2025 + 8 measures (White rate, Black/White ratio, Black share of originations, Black applications/originations/denials, all originations, Black median loan) | 847 with a Black rate (20-application floor); 2,365 blank; CT blank | The Data Browser's aggregation endpoint takes two filters and cannot group by county, so the loan-level `view/csv` was streamed once per state (52 requests, cached, 4.2 M rows → 3.1 M in scope: first lien, site-built 1–4 unit, owner-occupied, actions originated/denied). National Black 17.3 % vs White 7.4 %, ratio 2.33, in line with CFPB. HMDA 2025 codes Connecticut only by planning region (many-to-many to legacy counties), so CT is blank. Pushed 2026-12-09 (3 files). |
| `flood-history-county` | fema-nfip-claims (new) | county, NFIP claims since 2000 + 9 measures (last 10 years, dollars paid, worst year, years with claims, share outside the mapped flood zone, NRI inland and coastal flood scores, inland expected annual loss) | 3,220 (0 is a true zero); NRI blank for CT and Valdez-Cordova | OpenFEMA renamed the set to `NfipClaims` v3 (2.73 M rows, refreshed 2026-11-16), streamed once. No housing-unit denominator exists in the repo, so the primary is the plain count rather than a rate. NRI v1.20 renamed riverine to inland (`IFLD_*`); taken from FEMA's county CSV since the ArcGIS service lacks the field. Harris, Orleans, Jefferson lead. Pushed 2026-12-09 (3 files). |
| `energy-pressure-county` | lbnl-queued-up + doe-energy-communities (both new) | county, active queued MW in the interconnection queues (2026 edition, data through 2025) + 10 measures (projects, solar/wind/storage/gas/other MW, operational since 2020, energy-community flag and kind, coal-closure tracts) | 3,108 (AK, HI, PR blank — no queue rows) | LBNL's page is behind a Cloudflare challenge; the xlsx attachment is not. The file's own `fips_code` placed 8,424 of 8,513 active requests (89 unplaced, 20 GW). Negative nameplates (21 values in the source) read as 0 so no county falls off the log ramp. energycommunities.gov no longer resolves; DOE/NETL v2024_1 came from EDX (900 statistical-area counties, 4,325 coal-closure tracts in 818 counties). Maricopa, Kern, Fresno, Clark, Los Angeles lead. `oldest_active_queue_year` stays in the file but is not a measure (the `years` type prints "2012.0 yrs"). Pushed 2026-12-09 (4 files). |
| `drinking-water-county` | epa-sdwis-drinking-water (`indexed` → `replicated`) | county, share of people on public water served by a system with a health-based violation 2023–2026 + 9 measures (share of systems, people on violating systems, violations, unresolved, systems, lead action-level exceedances, serious violators, systems, population served) | 3,199 (21 blank: no community system on record) | ECHO's SDWIS bulk zip (558 MB, SDWIS pull 2026-10-07), the 4.1 GB violations CSV streamed from the zip; violations counted over distinct (PWSID, VIOLATION_ID) since the file is denormalised by enforcement action (rows would triple the count). Systems serving several counties count in each. Virginia codes no independent cities in its county rows, so 50 systems were placed through Virginia's own PWSID convention (validated 99.7 % against the rows that exist). National: 5.0 % of systems carry an unresolved health violation vs ECHO's 5.5 % flag. Tribal and EPA-direct systems (511) sit in no county. Pushed 2026-12-09 (3 files). |
| `public-schools-county` | nces-common-core-of-data (new) | county, Black share of public-school enrollment 2024–25 + 9 measures (schools, regular, charter, students, Black students, White and Hispanic shares, FTE teachers, students per teacher) | 3,212 (CT blank: CCD geocodes by planning region) | NCES's files page is an Angular app; the file list came from its `datatables/api/File` endpoint. The 2024–25 Directory carries no county column, so county came from the EDGE geocode file; the 2.3 GB Membership file is Deflate64 and was streamed through `unzip -p`. No Title I field exists in the characteristics file, so that measure was dropped, not fabricated. National Black share 14.8 % vs NCES's ≈15 %. Statewide virtual charters distort small counties (Pecos TX reads 109 students per teacher). Pushed 2026-12-09 (3 files). |

Wave 6 complete 2026-12-09: six datasets, production at 143 entries.

Noted for a future wave, in the order the memo ranked them:

- USDA ERS county codes: rural-urban continuum, county typology, persistent
  poverty — half a day, two small files; the rural screening vocabulary.
- ACS second cut: population and percent Black, Black median income and
  poverty, education, age, effective property-tax rate — moves the public
  map's race-specific measures into held, nestable layers.
- Census of Agriculture series 1997–2022 (Black-operated farms and acres,
  land in farms) from the bulk file already on disk; the first
  change-over-time measure, with the 2017 operator→producer break flagged.
  Needs a pipeline notion of a second vintage, or change measures per dataset
  as permits already carry.
- CDC PLACES county health outcomes (uninsured, asthma, diabetes).
- Who works here: certified CDFIs (points) and IRS nonprofits per county
  filtered to housing, agriculture and community development.
- BEA per-capita personal income and transfer share (free key).
- Connecticut planning-region geometry (engineering, not data).
- Still closed without a purchase: Regrid parcels, National Zoning Atlas.
  Crime stays out (no clean county source; it is the chat eval's honestly
  absent topic).

## Checked 2026-12-08: the two policy datasets

- **National Zoning Atlas.** Since 2026 the data is downloaded through Land
  Use Labs, its licensing arm, as paid products (parcel reports $75; Zoning
  API, districts, rasters, slices and "Zoning Tables" — summary statistics
  per geographic unit, CSV — priced per unit). The public map and the Zoning
  Snapshots stay free to view. Coverage is about 11,000 of 33,000
  jurisdictions. Older 2023–2025 state and regional atlases are hosted by
  Mercatus with terms unspecified. Not a free national pull; a county layer
  would be a purchased Zoning Table or a clearly partial layer from the old
  open state files.
- **AEI State Housing Supply Legislative Tracker.** A single-page app whose
  bill table is embedded in its bundle: 328 bills across 44 states (updated
  2026-10-22) with playbook alignment, projected extra homes per year and
  status (92 enacted, 190 failed, 40 pending). No licence or terms are
  stated, only "Source: AEI Housing Center". A state layer (enacted aligned
  bills, projected homes) is technically a scrape of a think tank's table;
  it needs AEI's permission or stays internal-only with attribution.

## Wave 3 (start) — pushed 2026-12-08 (3 files; production 121 entries)

| Dataset | Source | Layer | Rows | Notes |
|---|---|---|---|---|
| `housing-supply-legislation-aei-state` | (no source entry; `lineage.from` = the tracker) | state (popup-only: projected homes per year from enacted laws, enacted, aligned, KISS, tracked, pending, failed) + `bills.csv` (328 bills) | 44 states | Nick: internal-only with clear attribution; licence line says so; organization `aei` added to the vocabulary (65f3ec9). Read from the tracker's embedded table (one escape defect fixed on 222 strings). Six states have no tracked bill and are absent |

Pipeline limitation surfaced: `state` geometry layers carry no `valueKey`
(`StateLayerBlock` has no value/dataType/direction; `parseMeasures` rejects
non-county bases), so a state layer draws dissolved outlines with the numbers
in the popup rather than a shaded map. A shaded state choropleth would be a
small feature (server: value fields on the state block; client: fill the
dissolved state polygons the way counties are filled).

## Coverage assessment and the next wave (2026-12-08)

Published for the team: https://claude.ai/code/artifact/04de6e76-8515-4ef6-85db-173f5f4c85d8
— five personas, a coverage-by-question matrix, strengths, weaknesses and a
ranked next wave: agriculture census second cut (land value, land in farms,
farm sizes, total producers); BLS LAUS unemployment and QCEW all-industry;
FEMA disaster declarations by county; FCC broadband by county; ACS held with a
key; hospitals and shortage areas; county roll-ups of the EPA point sets; the
heirs' property act by state once shading lands; wetlands last. Parcels and
zoning stay purchases.

## Not yet, and why

- Hundreds of thousands of points (ECHO 2.3 M, UST 738 k, ATTAINS 534 k,
  Brownfields 64 k) need per-county aggregation queries, not a pull.
- Polygons and rasters (NFHL, NWI, PAD-US geometry, SSURGO, NCED, NHD) cannot
  draw; county summaries are the route where one exists.
- Keyed APIs: Census ACS, NASS Quick Stats REST, AirNow, EIA; commercial:
  Regrid. Manual only: PHMSA NPMS, FSA offices. State-only: AL/GA/NC entries.
