# The library map: a workspace that expands in place

Written 2026-12-05 from Nick's review of the data-center layer on the map.
Status: **approved 2026-12-05** (Nick: "start on it and take care of all of this"); passes A–C in progress, see Done.

## What Nick saw

On `/library/data-centers-fractracker?tab=data`, clicking a record and then
"Show on map" left the library for the full-screen public map. There, nothing
offered a way back; the bottom-left panel said "SHOWING BLO Livability Index"
over a view whose subject was the data centers; and the Ask bar knew nothing
about what was on screen.

## What Nick decided

- **The public map at `/` is the front page of the mapping site.** It owns the
  whole window. Once logged in, "Show on map" must not route there.
- **Inside the library the map is a pane that expands in place and minimizes
  back.** Expanded, it is still a library page: the site header (Library ·
  Search · Chat · New) and the Datasets · Docs · Analysis strip stay, and the
  pane fills the content area under them. Minimize is the way back; the host
  page and its state are untouched.
- **A point-only view starts without the BLO Livability Index** — points on the
  bare basemap. The index stays available to switch on, and so do the other
  layers the library can draw.
- **Such a view is the beginning of an exploratory working set.** The pane leads
  toward saving and continuing it as a set, not toward the public map.
- **Ask and chat take their context from whatever map is on screen** — layers on,
  focused record, county open, viewport, and the page it was opened from.
- The headline names what the person asked for. "BLO Livability Index" appears
  only when the index is actually drawn.

## What the code does today (research 2026-12-05)

- In-place panes exist since P6-14: `MapPane.vue` (197 lines, header + Close +
  `MapCanvas` + an `overlay` slot), `useMapPane.ts` (open/close, the 1024px
  breakpoint), `useShowOnMap.ts` (layers → `useMapState` apply). Hosts:
  `DatasetView` (header button only), `CompareView`, `LayerAboutView`,
  `ChatView`; `ExploreMapPane.vue` adds a `SetLayerList` in the overlay slot
  and a "create working set" form. **No expand/fullscreen concept exists.**
- Still hard-navigating to `/`: `DatasetView.vue:1462-1469` (row drawer),
  `LibraryEntryView.vue:1086-1091, 1560`, `PlaceView.vue:560, 624`.
- Every `useMapState()` starts with `selectedDemographicLayers =
  ['combined_scores_v2']` and `resetQueryScoring()` restores it; `useShowOnMap`
  routes a point layer to `points` and applies an empty scoring list, which
  resets to the index — so every pane for a point layer draws the index under
  it. `resetQueryScoring` is shared by the chat tool and saved-view replay:
  **the default must not change; the pane must ask for a bare start explicitly.**
- `LensHeader` decides "Showing …" vs "Active query …" from scored county layers
  only; point layers never register. `Lens*` are prop-only, no injects — they
  can mount in the pane's overlay slot. `LayerControls` (780 lines) is embed-only
  and lists the index, Internal (from `/api/layers/internal`), the public
  categories; `SetLayerList` is the light sibling the explore pane already uses.
- Context: the public map's Ask bar posts `context: { activeFilters }` only;
  the library chat posts a `PaneContext` (layers, filters, states, limit,
  county) only while its own pane is open; `chatSituation.renderPaneContext`
  resolves ids server-side and caps counts. No viewport or focused-entity field
  anywhere. `MapLayerState.activeEntity` holds the focused feature; the focused
  county is `Map.vue`-local.
- Constraints: `MapPane` mounts/unmounts via `v-if` only (never `v-show`);
  `layers`/`query` identity must not change for a canvas's lifetime;
  `window.__bloMap` is the public map's alone; the bundle-leak gate forbids
  internal names inlined in `dist/`; one `mapboxgl.Map` per host.

## Tickets

### MW-1 — Expand and minimize in place
- `MapPane.vue`: `expanded` prop + `expand`/`minimize` emits; header gains
  **Expand** / **Minimize** (`.blo-act`), `Esc` minimizes. Expanding is a class
  change on the mounted pane — never a remount — and the canvas resizes
  (ResizeObserver in `MapCanvas`, or `map.resize()` on the toggle).
- `useMapPane.ts`: `expanded` ref, `expand()`, `minimize()`; `close()` also
  clears it. Hosts mirror it in the URL as `?map=full` so reload and the back
  button restore it (the route stays the host's).
- Layout: a shared `.map-pane--expanded` rule fixes the pane to the content
  area **below the header and the KbNav strip** (`top` = their combined height
  via a CSS variable `App.vue` already knows), `left:0; right:0; bottom:0`,
  z-index under the header. The host page stays mounted beneath.
- Hosts: `DatasetView`, `LibraryEntryView`, `WorkingSetWorkspace`, `ChatView`,
  `CompareView`, `LayerAboutView`. The header title inside the expanded pane
  reads `<host title> · map`.
- Tests: `MapPane.spec` (expand/minimize/Esc/class), `useMapPane.spec`,
  one host spec per host for `?map=full` round-trip.

### MW-2 — Every library "Show on map" opens the pane, focused on the record
- `useShowOnMap.apply({ layers, focus?: { layerId, label }, fit? })`; `MapPane`
  passes `focus` to `MapCanvas`, which calls `focusEntity` once that layer's
  points are loaded (lift the wait from `Map.vue:applyMapDeepLink` into a
  helper both use).
- Call sites: `DatasetView` row drawer, `LibraryEntryView` (entry-level and the
  Data tab rows), `PlaceView` (gets a pane), `SetDatasetList`. All become
  buttons that open the host's pane; below 1024px they keep the deep link to
  `/` **with an origin** (MW-3).
- Tests: `useShowOnMap.spec` (focus plumbing), the row-drawer and entry specs
  (button, not link, at desktop; link with `from=` on phone).

### MW-3 — A way back on the public map (phones and old links)
- `mapUrlForLayers` / `mapHrefForInternalLayer` accept `{ from: { path,
  title } }` → `&from=<path>&fromTitle=<title>` (path must be same-origin,
  validated on read).
- `Map.vue` renders a **Back to <title>** strip under the Ask bar when present;
  otherwise, when `history.length > 1` and the referrer is the site, a plain
  Back. Logged-out users never see internal titles (the strip reads the title
  from the query, which only library pages write).
- Tests: `mapDeepLinks.spec`, `Map.spec` strip rendering, e2e deep-link case.

### MW-4 — Bare start for point-only views, with the layer list in the pane
- `useMapState.query.applyBare({ points, sites? })`: empties every scoring
  selection and `showDiversityChoropleth=false` **without** touching
  `resetQueryScoring`'s shared default. `MapCanvas.updateChoroplethVisibility`
  hides the county layer when nothing scored is selected (today the explore
  pane gets a transparent-but-visible layer by accident).
- `useShowOnMap.apply` uses `applyBare` when `scorable` is empty.
- Pane overlay (bottom-left, internal users): a compact **Lens** with
  `LensHeader` (headline = the drawn layer names; "BLO Livability Index" only
  when on), `LensLegend` (point layers get a swatch and count), and a Layers
  tab built on `SetLayerList` + an **Index** switch: the library's drawable
  layers (from `/api/layers/internal` — fetched, never inlined), then the
  public categories collapsed. No "Save view"/"What is this?" in the pane.
- `LensHeader`: also react to point layers on the public map (fixes the
  headline for old deep links).
- Tests: `useMapState.spec` (`applyBare`), `MapCanvas.spec` (visibility),
  `LensHeader.spec` (point-layer headline), pane overlay spec.

### MW-5 — Save as a working set from the pane
- Pane header (internal users): **Save as working set** → name field inline →
  `createWorkingSet({ name, layers: drawn ids, framing: { layers, pointLayers,
  viewport } })` → "Saved · Open <name>" stays in the pane. Reuse the form from
  `ExploreMapPane`; `ExploreMapPane` itself becomes a thin host of the same
  control.
- Gap recorded: `SetFraming` has no field for a focused record or a county
  subset; add `framing.focus = { layerId, label }` so a set remembers the
  record the view started from (server schema + `workingSets.ts`).
- Tests: pane spec (form, success line), `workingSets.spec` framing.

### MW-6 — One current-view context for Ask and chat
- Client `useCurrentView(state, pane)` per host: `{ layers, pointLayers,
  filters, states, limit, county, entity: { layerId, label } | null, viewport:
  { center, zoom }, origin: { path, title } }`. `MapCanvas` emits `moveend` →
  `viewport`; `entity` from `MapLayerState.activeEntity` resolved to its label.
- Senders: the public map's Ask bar (`useChat.postChat` → `context.view`),
  the dataset/layer `AskBox` when its host's pane is open (`/ask` gains `view`),
  the library chat unchanged (already sends its pane). Placeholders reflect it:
  "Ask about data centers, or this place" from layer names and the focused
  record; back to the generic line when nothing is on.
- Server: `ClientChatContext.view` and `/api/ask`'s `view` share the
  `PaneContext` type; `chatSituation.renderPaneContext` grows `entity` (label
  only, resolved against the layer's own rows) and `viewport` rendered as
  "looking at the area around <County, ST>" via the county lookup the place
  report already uses. Counts stay capped; nothing from the client is echoed
  unresolved.
- Tests: `useCurrentView.spec`, `useChat.spec` body shape, `chatSituation`
  server tests for entity/viewport lines, `AskBox.spec` placeholder.

## Order and effort

- **Pass A — MW-1, MW-2, MW-4** (the workspace: expand in place, focused pane,
  bare start with the layer list). ~3 days of agent work (Opus for MW-1/4,
  Sonnet for MW-2 call sites).
- **Pass B — MW-3, MW-5** (~1 day).
- **Pass C — MW-6** (~2–3 days, server + client), on its own because it
  defines the shared state and touches two chat routes.

## Assumptions to confirm

1. Expanding writes `?map=full` on the host route (reload/back restore it).
2. The public map keeps accepting `?layers=internal-…` for phones and old
   links, gaining only the Back strip and the point-layer headline.
3. "Save as working set" stays in the pane with a link to the set, rather than
   navigating away.
4. The pane's Layers tab shows the library's drawable layers for internal
   users and nothing internal to anyone else (the public map's rule today).

## Done

### MW-1 — expand and minimize in place (2026-12-05)
`useMapPane`: `expanded`, `expand()`, `minimize()`, optional `route` hook
(`isFull`/`setFull`) read once on mount, written on real changes; `close()`
minimizes. `MapPane`: `expanded`/`focus` props, `expand`/`minimize` emits,
Expand/Minimize control (`<testid>-expand` / `-minimize`), Escape minimizes,
`map.resize()` through the ready ToolContext after the toggle, root class
`.map-pane.map-pane--expanded` fixed to `top: var(--blo-chrome-height)`
(z-index 40, under the search palette). `App.vue` measures the header + KbNav
strip into `--blo-chrome-height` with a ResizeObserver (default `0px` in
base.css). Reference hosts DatasetView and ChatView mirror `?map=full` with
`router.replace`. Expanded title: `<host title> · map`.

### MW-2 — pane half (2026-12-05)
`useShowOnMap(selection, { onClose, route })`: `focus` ref, `open({ focus })`,
bare start when nothing is scorable; `MapCanvas` `focus` prop → `applyFocus`
via the new `src/lib/focusPointEntity.ts` (lifted from `Map.vue`'s deep-link
path, which now calls the same helper). DatasetView's row drawer is a button at
desktop. Remaining hosts: see the pass-A host entry below when it lands.

### MW-3 — a way back on the public map (2026-12-05)
`MapOrigin { path, title }`; `mapUrlForLayers(ids, focus?, fit?, origin?)` →
`from=`/`fromTitle=`; `parseMapDeepLink().origin` accepts only a same-origin
relative path (no `//`, scheme, `://`, backslash, whitespace; 512/120 caps) and
requires a title. `mapHrefForInternalLayer(Id)(…, origin?)`. New
`MapBackStrip.vue` under the Ask bar: `Back to <title>` (RouterLink), or plain
`Back` via `router.back()` when the referrer is the site, nothing for an
anonymous reader on an internal origin. 68 tests; one Cypress case written,
unrun.

### MW-4 — bare start and the pane Lens (2026-12-05)
`query.applyBare({ points, sites? })` empties scoring and `showDiversityChoropleth`
without touching `resetQueryScoring`; `MapCanvas` hides the county choropleth
when nothing scored is selected (the explore pane's transparent-but-visible
layer is gone). New `PaneLens.vue` (props `layers`, `query`): headline of what
is drawn ("BLO Livability Index" only when on), legend (`LensLegend` for scored
layers; swatch + count for point layers), Layers disclosure on `SetLayerList`
with an Index switch, library layers from the fetched manifest, public
categories collapsed. `LensHeader` names point layers on the public map too.
Known transient: while the internal manifest is in flight an internal county
layer's pane paints bare for a tick before its choropleth. Client suite
2,619 → 2,740 after passes MW-1/3/4 together.

### MW-2 — hosts (2026-12-05)
`LibraryEntryView`: the three routes to the map became ONE pane — the
entry-actions strip button (styled like its sibling links), the Data tab's
embedded `DatasetView` through a `hostMap` delegate (`{ canOpen, open }`), and
the Map tab, which now IS the pane (open by default while active, `?map=full`
round-trips, `PaneLens` overlay, saved-views list beneath). A row's "Show on
map" switches to the Map tab with that record's popup open (verified live:
popup within 1 s). `PlaceView` gets a pane drawing the index framed on the
report's county; `WorkingSetWorkspace`, `CompareView`, `LayerAboutView`,
`SetDatasetList`, `GlobalSearch`, wiki entry cards all carry an origin on their
phone fallback links. `PaneLens` takes `focus`.

### MW-5 — save as working set (2026-12-05)
`SaveAsSetControl.vue` at the bottom of `PaneLens` (and now the only form
inside `ExploreMapPane`): `Save as working set` → prefilled name → `Saved ·
Open <name>` (`/sets/<slug>`), never navigates. Framing carries scored +
point + site layers, filters/limit/states, `viewport` and the new
`framing.focus`; the server's `parseFraming` accepts a bare (zero-scored)
framing for exactly this case. `MapLayerState.viewport` written by `MapCanvas`
on load and `moveend`. Verified live from the data-center pane.

### MW-6 — client half (2026-12-05)
`useCurrentView(state, { focus, county, origin })` → `{ view, summary }` and
the pure `buildPaneContext`; `ChatView.paneContext()` now uses it (adds entity
and viewport). The public map's Ask bar sends `context.view`; its placeholder
reads `Ask about <summary>, or any place` except when only the default index
is on (the worked examples stay). `AskBox` sends `view` when its host's pane is
open and answers in place with sources; placeholder `Ask about this data, or
<summary>`. Verified live: `/?layers=internal-data-centers-fractracker&from=…`
shows `Back to <title>`, headline `Showing Data centers (FracTracker) · BLO
Livability Index`, placeholder `Ask about data centers (FracTracker) and BLO
livability index, or any place`.

### Integration fixes found live (2026-12-05)
- Expanded pane was 95px tall: the host column's `align-self: flex-start`
  stops a fixed box with top+bottom from stretching. `.map-pane--expanded` now
  sets `align-self: stretch; flex: none`.
- A bare point view's pane was titled "BLO Livability Index": `MapPane`'s
  title falls back to the drawn point layers when nothing is scored, and the
  entry page passes the layer name.
- `PlaceView` first drew all fifteen report layers at once (a blend and a
  fifteen-name headline); it draws the index only, framed on the county.

Gates at the end of passes A–C: type-check clean; client 2,619 → 2,844;
server 3,423 → 3,463; build + bundle-leak gate clean (71 files, 10 canaries).

### MW-6 — server half (2026-12-05)
`server/src/services/viewContext.ts` owns `PaneContext` (+ `entity`,
`viewport` with validation) and the pure `renderPaneContext`;
`chatSituation.renderSituation(pane, { internal })` resolves ids and drops
internal ones unless `internal: true` (the public map passes
`!!res.locals.internalUser`). Lines: `They have "<label>" open (<layer name>).`
and `They are looking at the area around <County, ST>.` (nearest county
centroid from the shipped geometry, 3° cap; label rendered only when its layer
resolves, control-stripped, 160 chars). `POST /api/chat` takes
`context.view`; `POST /api/library/ask` takes `view` (rendered into the user
turn to keep the cached system prompt). Server suite 3,423 → 3,454.
