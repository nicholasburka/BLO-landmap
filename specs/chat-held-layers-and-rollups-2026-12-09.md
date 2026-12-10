# The assistant and the held layers; point layers as county layers

Tickets from the 2026-12-09 transcript ("which counties have the best
infrastructure?"), where the assistant held four scoreable county tables and
said none were scoreable. Causes are in the tool layer, not the model.

## Agent (CH)

- **CH-1 `list_layers` lists the held layers.** Today it returns the 15
  public layers only. Add every held layer the session may see: county tables
  and their measures (`internal-<slug>`, `internal-<slug>~<column>`), shaded
  state layers, and point/line layers with their geometry, each with name,
  unit, direction, range, dates and `scoreable: true|false`. `get_layer` and
  `county_values` resolve the same ids. Acceptance: the transcript's question
  ends in `build_index` over `internal-broadband-county`,
  `internal-public-schools-county~students_per_teacher`,
  `internal-energy-pressure-county` without a human naming an id.
- **CH-2 Search hits say what draws.** A dataset hit carries `layerId`,
  `geometry` and the measure ids, so "opened the dataset" and "can score it"
  are one step. A row hit carries its table's `layerId`.
- **CH-3 A working set adopts a dataset's layer.** `create_working_set` and
  `set_working_set_datasets` add `internal-<slug>` for every dataset that
  draws, unless the caller passes layers explicitly; `get_working_set` then
  reports them. The set the transcript made would have had four layers, not
  zero.
- **CH-4 Follow-ups do not re-retrieve.** `selectContext` runs on every user
  message; "try it" fetched landowner-engagement PDFs, rule 1 ("answer from
  the excerpts") made the model refuse to act, and rule 2 ("cite what you
  used") pinned a TELE citation on every bullet of the next answer. A short
  or deictic message (under ~6 words, or matching yes/go ahead/try it/do
  that) reuses the previous turn's excerpts; the rules gain "a tool result
  needs no citation; cite nothing rather than something unrelated"; the
  page hides "Where this came from" when nothing was cited.
- **CH-5 A failed `get_entry` suggests slugs.** "No library entry with the
  slug X" adds the three nearest catalog slugs by prefix and edit distance
  (`hospitals-hifld` → `hospitals`; `ccd-schools-2024-2025-county` →
  `public-schools-county`).
- **CH-6 Eval cases.** (a) the composite question above, expecting
  `get_working_set` → `build_index` over held ids and a ranked answer; (b)
  "try it" as the follow-up to a proposal, expecting the proposed action and
  no TELE citation; (c) a point layer in the set and an access question,
  expecting `measure_proximity` rather than a caveat. Run `npm run eval:chat`
  before and after CH-1..5 and record the deltas here.

## Data (RU): one dataset, two views

The client already counts points into counties (`src/lib/pointRollup.ts`,
P9-7) for a working set's county table; the number is display-only, lives in
the browser, is not a layer, and the assistant cannot see it. Promote it.

- **RU-1 Roll-ups are computed at reindex, on the server.** For every point
  layer: county per feature from a declared `rollup.countyKey` column when the
  manifest names one (hospitals, coal mines, organizations, redevelopment
  sites and Memphis already carry a GEOID or FIPS), else point-in-polygon
  against the county geometry the server already loads for place lookups.
  Cached under `library/derived/rollups/<slug>.json` keyed by the file's hash,
  rebuilt only when the file changes. Line layers: count of lines touching
  the county in v1; miles within the county (clip) is RU-8.
- **RU-2 Roll-ups publish as measures of the same dataset.** `internal-<slug>~count`
  (dataType count, unit from the manifest's noun: "hospitals"),
  `~per_10k` (per 10,000 residents, denominator the ACS population already
  held), `~per_100sqmi` (ALAND from the geometry), and `~sum_<col>` for each
  numeric column the manifest lists under `rollup.sum` (beds, MW, acres).
  `parent: internal-<slug>`, `origin: 'rollup'`, so the Layers list nests them
  under the point layer exactly as measures nest under a county table, and
  `list_layers` (CH-1), `county_values` and `build_index` see them. Blank is
  not zero: a county with no point is 0 inside the layer's coverage
  (`coverage.states`, or national) and blank outside it, so a Memphis layer
  does not read "0 gardens" in Oregon.
- **RU-3 The switch.** A point layer's row gets a two-state control, Points |
  By county. "By county" paints `~count` (or whichever roll-up the reader
  picks from the nested list) and keeps the row's one checkbox; the legend
  reads the measure; the county tooltip reads "14 hospitals · show them", and
  that click zooms to the county and filters the points to it. Points carry
  `_geoid` from load (the client's `countyAt`), so the filter is free. The
  reverse: a point popup links "all N in <county>" → the county view.
- **RU-4 One number everywhere.** The working set's county table reads the
  server measure and the client count path is deleted; `countyAt` stays for
  address search and `_geoid` tagging.
- **RU-5 Infrastructure access, published.** Once RU-2 lands: a working set
  with broadband 100/20, hospitals per 10,000, drinking-water violation
  share, unhealthy-air days, students per teacher and queued MW, with its
  index stored, so "which counties have the best infrastructure" has an
  answer on the shelf.
- **RU-6 Measure descriptions** on every held table (pressure vs
  availability, higher vs lower), so the assistant's caveats come from the
  manifest.
- **RU-7 Connecticut geometry** (see archive-waves spec): the 2023 boundary
  file, a town-weighted crosswalk for the nine legacy-keyed tables and two
  public CSVs, and the twelve fetch-script remaps reversed. Roll-ups inherit
  it for free.
- **RU-8 Line miles per county** (clip, not touch) for pipelines and
  transmission.

## Done 2026-12-09

- CH-1/2/3/5 (adca52b), CH-4 (362b557), CH-6 cases composite-infrastructure,
  access-proximity, follow-up-try-it. Live check on the local stack: the
  transcript's question now ends in a drawn map over broadband, hospitals per
  10,000, students per teacher and queue pressure, with build_index proposed.
- RU-1/2 (bfa939b): 27 roll-up measures across the 16 point/line layers;
  manifests carry `layer.rollup` (noun, direction, sum, countyKey) — pushed,
  so they light up on the next deploy. RU-3/4 (c96ea20) browser-checked:
  switch, "14 hospitals · show them", drill-through, chip, filter.
- RU-5: the set from Nick's transcript now holds six datasets and seven
  layers and a stored "Infrastructure access index" (broadband 100/20 ×3,
  hospitals per 10,000 ×2, drinking-water violation share ×2 lower, students
  per teacher ×1 lower, 345 kV lines touching ×1) — 3,233 counties, in the
  bucket. Per-capita terms favour small Plains counties; weights are Nick's
  to tune. The composite resolves a `~` term through its owner (53cee90).
- Found in the browser: layer frames spanning Guam to Maine put the map on
  the Atlantic world view. Frames are now of the continental US: a layer
  with anything in the lower 48 is framed on that part, and Alaska, Hawaii
  and the territories are drawn but not framed (5e43c09; Nick: "mostly
  continental"). A single Hawaii feature still frames Hawaii. The county
  chip drops the publisher parenthetical.
- Open: RU-6 measure descriptions, RU-7 Connecticut geometry, RU-8 line
  miles; `listInternalLayers()` first call is 18 s with 219 layers (warm
  the cache at boot); the set editor's own add-dataset does not adopt a layer
  (server-side adoption only reaches the chat tools).

## Parked UI notes (Nick, 2026-12-09)

- A visual of the spread of held datasets by theme, geometry and vintage.
- The Layers list shows the archive's layers by default; the public map's
  layers are a sub-filter.
