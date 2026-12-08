# The dataset workbench: rows, context and the map as one surface

Written 2026-12-08 from Nick's review of the map workspace (shipped 2026-12-05,
`specs/map-workspace-2026-12-05.md`). Status: **approved 2026-12-08** (Nick: group the pane list; all three passes in
order). Pass 1 fixes shipped the same day.

## What Nick asked for

1. Streamline the dataset viewer: fluid movement between individual rows, the
   dataset's context, and the map.
2. The inline map should allow searching by location, borrowed from the main
   map.
3. Unify the interface components under the main map and the inline map so
   features move between them (the "land search" button as a future example).
4. The pane's "Layers" control gives no sign that it expands or collapses, and
   should show context about each layer like the main interface does.
5. Display defects on "Show on map": CEJST's "Disadvantaged population share"
   draws nothing; "power lines" fails; "Climate change burden" and "Share in a
   historically redlined tract" show nothing when toggled.
6. The pane lists many more layers than the Datasets page shows under "Our
   archive".
7. Every data layer should carry the year (month/day when available) of the
   data, and datasets should be filterable by recency.

## What the research found (2026-12-08, three read-only passes + live repro)

**Defects (5) and (6)** — two regressions from the 2026-12-05 pass and one
real list mismatch:
- `toggleInternalLayer` never set `showDiversityChoropleth`, unlike every
  sibling toggle. A pane that opened bare (`applyBare` turns the choropleth
  off) then loaded a county layer's values and painted it `visibility: none`.
  Cause of CEJST and both CEJST measures "showing nothing".
- `useShowOnMap.open()` only ran the synchronous `apply()`; the manifest fetch
  lived in a watcher that did not fire for a Map tab opened on a fresh load.
  Live: `/library/cejst-county-burden?tab=map` → "Nothing drawn yet", zero
  `/api/layers/*` requests. Cause of "power lines fails" and of the first
  encounter with any layer through the Map tab.
- `/api/layers/internal` publishes one entry per dataset layer, one per
  `measures[]` item (CEJST alone: 10), and one per working-set composite
  column ("Livability index v2", test saves). The Datasets page lists catalog
  entries of kind dataset/source only. The pane counted 27 things; "Our
  archive" counts 14 datasets.
- Not defects: the 20,000-feature / 500,000-vertex caps (the shipped
  transmission file is 3,477 lines / 331,344 vertices) and CEJST's blank
  redlining values (blank ≠ 0 %, documented).

**Components (2, 3, 4)**:
- Location search exists three times: `PromptInput`'s inline place strip
  (browser → Mapbox geocoding), an unused `MapboxGeocoder` instance in
  `Map.vue`, and `MapAddressSearch.vue` (server-proxied `/api/geocode/suggest`,
  session-cached, prop `resolve`, emits `found`) mounted only by
  `WorkingSetWorkspace`'s pane. `PaneLens` has none.
- Every main-map surface is prop-only with no injects (`Lens`, `LensHeader`,
  `LensLegend`, `LensLayers`/`LayerControls`, `EntityRail`, `CountyRail`,
  `PromptInput`, `MapBackStrip`); each is mounted only in `Map.vue`
  (2,551 lines, no spec of its own). The pane re-implements the headline,
  legend and layer rows more thinly (`PaneLens`, `SetLayerList`: swatch, name,
  geometry only; `LayerControls` rows add description, source, About/Data
  links, direction and weight; nobody renders the year).
- "Land search" is `CountyRail`'s "Find land for sale" (RentCast listings for
  the inspected county), wired by `Map.vue` through `usePropertyListings`; the
  pane has no `CountyRail`.
- The pane's Layers toggle is a static "Layers" label with only
  `aria-expanded` changing; the nested public-layers toggle two rows down
  flips its label ("Public layers" / "Hide public layers").
- Dataset viewer: table → row drawer (`?row=` keyed by `meta.rows.keyColumn`)
  → `map.open({ focus })` is one-way; a marker click on the pane never reaches
  the table (`activeEntity` is read only by `EntityRail`/`Map.vue`); no
  previous/next row; switching Data ↔ Map unmounts the table (filters survive
  in the URL, scroll and the open drawer do not). `EntityRail` is already the
  generic record navigator (search, cap 500, active highlight) and mounts
  nowhere but the public map.

**Dates (7)**: the model exists — `dates { covers, published, fetched }`,
canonical `YYYY[-MM[-DD]]` and `A/B` periods, `normalizeDataDate` for epoch /
bare year / text — and the server folds `covers` from `layer.year` at reindex.
Coverage: 12 of 14 layer-bearing manifests have no `dates` block on disk; 30
of 58 shaped manifests carry no date signal at all; 17 sources know only when
they were fetched. The UI shows dates on the legend ("Data from 2022"), the
layer About page and the entry page; the Datasets rows, `PaneLens` and
`SetLayerList` show none. `DatasetRow` has no date field, so the browser cannot
filter, group or sort by it; the server's `sort=recent` is bytes-moved time.

## Decisions (proposed)

- **One list, two shapes.** The pane lists the library the way the Datasets
  page counts it: one row per dataset, its measures nested and collapsed
  ("9 measures"); working-set composites under their own heading, "Working
  sets"; the Datasets row shows "+9 measures". Nothing is hidden, nothing is
  multiplied.
- **The pane borrows the main map's parts rather than copying them.** One
  layer-row component with two densities; `LensHeader`/`LensLegend` inside the
  pane; `EntityRail` as the record navigator; `MapAddressSearch` through a
  `useAddressSearch(state)` composable any host can mount. `Map.vue` is not
  rewritten; it starts consuming the same pieces.
- **Rows and the map are one selection.** The row drawer, the table highlight,
  the pane's focused record and the record navigator all read and write the
  same `?row=`; moving in any of them moves the others.
- **Dates are written to disk, model-free, and shown everywhere a layer is
  named.** A CLI pass fills `dates.covers` from `layer.year` where it is the
  only signal and records hand-checked publisher dates for the federal
  sources; rows, lens rows and layer rows show "Data from <when>"; the
  Datasets browser gains a Covers facet and a newest-data-first order.
- No emoji, no glyphs; `.blo-act` controls; phase-12 type scale.

## Tickets

### Pass 1 — fixes (shipped 2026-12-08 unless noted)
- **DW-0a** `toggleInternalLayer` sets `showDiversityChoropleth` like its
  siblings. Regression test in `useMapState.spec`.
- **DW-0b** `useShowOnMap.open()` and `expand()` run `sync()`, not just
  `apply()`. Regression test in `useShowOnMap.spec` reproducing the silent
  selection change after a viewport-driven open.
- **DW-0c** The pane's Layers control reads "Show layers" / "Hide layers" with
  `aria-expanded` (the nested toggle's pattern). Shipped 2026-12-08.
- **DW-1** Group the pane's library list: dataset rows with nested, collapsed
  measures; "Working sets" heading for composites; the Datasets row carries
  "+N measures". Server: the manifest entry gains `parent` (the dataset's layer
  id) for measure entries and `origin: 'working-set'` for composites so the
  client groups without guessing from ids. _(pending)_

### Pass 2 — the workbench
- **DW-2** Row ↔ map, both ways: a marker click or a navigator pick on the
  pane sets `?row=` (by `keyColumn`/`labelKey`), which opens the drawer and
  scrolls the table; the drawer gets Previous / Next (and ArrowUp/ArrowDown
  while open); with the pane open, focus follows the drawer.
- **DW-3** `EntityRail` mounts in the pane overlay as the record navigator for
  point/line layers (search, "showing the first 500", active row), sharing
  `activeEntity` with the table. On the Map tab it is the row list; on the
  Data tab the table is, and the pane shows only the headline.
- **DW-4** Location search in every pane: `useAddressSearch(state)` (point in
  county over `countiesData`, `fit` to the hit, county inspect when the host
  wants it) extracted from `WorkingSetWorkspace`; `MapAddressSearch` mounts in
  the pane header beside Expand. The public map keeps its place strip; both
  call the same server route.
- **DW-5** One layer row: `LayerRow.vue` (swatch, name, year, geometry;
  expandable description · source · About/Data; direction and weight only when
  scoring) used by `LayerControls` and `SetLayerList`; `PaneLens` adopts
  `LensHeader` + `LensLegend` for the headline and legend. Table and Map tab
  keep the table mounted across the switch (`KeepAlive` on the Data panel) so
  scroll and the drawer survive.
- **DW-6** Noted, not built: `CountyRail` (and its land search) can mount in
  the pane once a host supplies the county inspect state; after DW-4 the pane
  has the county. A separate ticket when Nick wants it.

### Pass 3 — dates and recency
- **DW-7** `npm run library -- dates` (report) and `dates --apply` (writes
  `dates.covers` from `layer.year` into manifests that have no `dates`, never
  overwriting a stated value; records `published`/`covers` for the federal
  sources from a checked table in the CLI: CEJST 2022-11, HIFLD transmission
  2024, EIA pipelines 2024, EIA power plants 2024, MSHA 2023, FracTracker
  2026-11-16, QCEW 2024), then push and reindex. Manifests still without a
  date stay in the "Needs a look" queue as today.
- **DW-8** Show it: Datasets rows add "Data from 2022" / "As of Nov 2026" to
  the meta line (`coversLabel`), `LayerRow` shows the year, the pane's drawn
  rows show it, the layer About page already does. Month/day appear when the
  manifest has them.
- **DW-9** Filter and order: a "Covers" row in More filters (2026 · 2025 ·
  2024 · 2020–2023 · Older · Unknown, from `resolveDates(entry.dates).covers`
  with the period's end year), and "Newest data first" in the Group by control
  (client-side on `covers`, stable within a group). Pins in
  `browseLabels.spec` and `DatasetsView.spec` updated.

## Order and effort

Pass 1: DW-0 shipped; DW-0c + DW-1 ≈ half a day (Sonnet). Pass 2 ≈ 3–4 days
(Opus for DW-2/3/5, Sonnet for DW-4). Pass 3 ≈ 1.5 days (Sonnet, plus a
push + production reindex).

## Done

### DW-1 (2026-12-08)
Manifest entries carry `parent` (measures) and `origin: 'working-set'`
(composites); catalog rows carry `measureCount`. `SetLayerList` `grouped`
mode: dataset rows with nested, collapsed measures ("10 measures" disclosure),
a "Working sets" heading for composites; `PaneLens` uses it for the library
list; Datasets rows read "… · +9 measures · …". Client 2,846 → 2,858.

### DW-2, DW-3 and the kept table (2026-12-08)
The open row IS `?row=`: drawer, `row-selected` highlight, scroll and the
phone deep link's origin all follow it; `setTab` now preserves the query (it
used to drop everything, which is why rows and filters died on the way to the
map). Previous / Next and ArrowUp/ArrowDown in the drawer (ignored inside the
pane, where mapbox pans). Focus follows the drawer for point AND line layers
when the pane is open; a marker click writes `?row=` by the declared key column
when the feature carries it, else by the label (`_label`) against the rows on
screen; one `focusedRowKey` guards the loop. `MapPane` gains a `navigator`
slot (top-right, clear of the zoom controls, hidden below 1024px) and
`EntityRail` an `embedded` prop; the Map tab mounts the rail for point/line
layers, `@select` → `ToolContext.focusEntity` (new, optional). The Data panel
is lazily mounted once and then `v-show`n, so scroll and the drawer survive a
tab switch without downloading county data for readers who never open the
table; `MapPane` keeps its `v-if`. Client 2,858 → 2,887. Follow-up: the
server's point projection could carry the key column as `_key` so rule 1
applies without listing it in `popupFields`.

### DW-4 (2026-12-08)
`useAddressSearch(state)` (point in county over `countiesData`, fit `{ center,
zoom: 9 }`, `found`/`label`) lifted out of `WorkingSetWorkspace`, whose own
wiring is deleted; `MapPane` gains `addressSearch` (the search sits in the
header between the title and Expand, placeholder "Find a place") and emits
`address-found`; every host passes `:address-search="!!internalUser"`.
Verified live: "Memphis, TN" → hits → "Shelby Drive, Memphis…" readout and
the pane frames the county. Client +19 tests.

### DW-5 and the year on rows (2026-12-08)
`LayerRow.vue` is the one row for both lists (`density: 'full' | 'compact'`;
checkbox · swatch · name · year · geometry · Details disclosure with
description, source, About/Data; scoring controls when `showScoring`), fed by
`src/lib/layerRow.ts` normalisers (`toRowLayer`, `toFeatureRowLayer`,
`toRegistryRowLayer`, `toSiteRowLayer`, `rowDatesOf`). `LayerControls` shrank
780 → 525 lines (the ⓘ popup and its positioner are gone); `SetLayerList`
renders through it with `grouped` intact; `PaneLens` adopts `LensHeader`
(two new optional props hide Clear and "What is this?") and keeps
`LensLegend`; `scoringChipsOf`/`pointLayerNamesOf` lifted from `Map.vue` into
`src/lib/lensHeader.ts`; `InternalFeatureLayer` carries `year`/`dates` so drawn
layers can be dated. Live: "Disadvantaged population share (CEJST) · 2022 ·
county · Details", measures nested with their year, "Power plants · 2024 ·
point". Client 2,951 → 2,999.

### DW-8 (browser half) and DW-9 (2026-12-08)
`DatasetRow` gains `when`/`coversYear` (`coversEndYear` helper); rows read
"Data from 2022" / "Data from 2023–2025" after Geography; a "Data from" row in
More filters (today: 2026 · 2025 · 2024 · 2020–2023 · Older; Unknown only when
chosen; `covers=`); "Ordered by" select beside Group by with "Newest data
first" (`order=newest`, stable within a group, unknown last). Live on the local
library: 4 · 5 · 11 · 16 · 1 across the buckets, 37 rows dated. +31 tests.

### Chat: a cut stream recovers (2026-12-08)
Found while Nick's "strongest infrastructure, combined measure" question ran
40.9 s on claude-sonnet-5 (79k in, 3.5k out, status 200): the Netlify `/api/*`
proxy cut the stream at ~28 s after the server had already saved the answer.
`StreamCutError` → "Still answering — the connection dropped, but the answer is
being finished." → poll the saved thread (3 s, 150 s) → render as a streamed
turn; deadline copy "The answer stopped before it finished, and the saved copy
did not arrive. Reload the thread or ask again." +12 tests. Real fix in
progress the same day: `api.blacklandownership.com` CNAME added at GoDaddy;
Netlify `VITE_API_URL` switch + `TRUST_PROXY_HOPS=1` once the certificate is
issued (runbook § 6).

### DW-7 (2026-12-08) — shipped and applied
`npm run library -- dates --dir <tree> [--apply]` (`server/src/cli/dates.ts`):
report never writes; `--apply` writes `covers` from `layer.year`, `fetched`
from replication slices, `published` only from an unambiguous date in the
manifest's own text (a trailing word such as "data" means a vintage, not a
release), plus a hand-checked federal table (CEJST 2022 / 2022-11-22; QCEW
2024; FracTracker 2026 / 2026-11-16 / fetched 2026-12-05). Report on the real
mirror: 58 shaped manifests, 7 ok, 1 will write, 50 need a human for
`published`. Applied to a staged tree of exactly the 31 manifests it touches
(29 written by the CLI + two hand edits: `msha-mines` covers `1970` →
`1970/2026`, `regrid-parcels` published `2026-10` removed as a cadence),
`status` showed Changed = those 31 and nothing else, pushed; the push
reindexed production itself through the token (`remote catalog reindexed (111
entries, 18.7s)`) — the first real use of the 2026-12-05 push→reindex path.
Runbook section "Filling in missing dates before you push".

### DW-0a, DW-0b, DW-0c (2026-12-08)
Both regressions fixed and verified live: a fresh load of
`/library/cejst-county-burden?tab=map` fetches the manifest and values and
draws "Disadvantaged population share (CEJST) · Data from 2022"; toggling a
CEJST measure from a bare pane paints; the Layers control says Show layers /
Hide layers. Client suite 2,844 → 2,846 (+ label pins).
