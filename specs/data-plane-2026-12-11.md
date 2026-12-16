# The data plane: one loop, one current set, one layer browser

Design review and decisions: https://claude.ai/code/artifact/6dac9e8a-17ce-487b-bd62-cd190e5c78b2
(four code reviews, two live walkthroughs, 2026-12-11). Nick: "sounds perfect,
lets do it." Principles that still hold: the public map is the front page; one
map engine; one home per set; a set holds measures, a view draws some of them;
blank is not zero; Go / Show / Write control grammar.

## Phase A — stop the bleeding

- **DP-A1 Adoption on the set page.** `updateWorkingSet` adopts `internal-<slug>`
  for every dataset that draws and drops it when the dataset leaves, server-side,
  so the page's Add/Remove and the chat agree; the header's layer count follows.
- **DP-A2 Remove confirms and undoes.** Removing a dataset asks once and offers
  Undo for a minute; nothing destructive on a single click.
- **DP-A3 Staleness tells the truth.** A derived column must not report a live
  layer as "no longer in the library"; the set page must not flash seven
  "not in the library any more" rows while the manifest loads (a loading state,
  not raw ids).
- **DP-A4 The county table is alive.** Row click opens the county rail in the
  pane (DW-6) with place report and show-on-map; a column header opens that
  layer's controls (weigh, draw, rename, remove) so the index's controls live
  where its column is; Download CSV with the set's name and method in the
  header; blanks stay `—`.
- **DP-A5 Back strips keep the query.** "← Datasets" returns to the finder with
  its query, facets and scroll; the set's open-in-place pattern is the model.
- **DP-A6 The map writes its URL.** Layers, weights, directions, filters, limit
  and viewport, debounced; Back and copy-link work; the back strip appears on
  every hop.
- **DP-A7 Deep links are honoured or refused aloud.** `~measure` ids, `?set=`,
  `?view=` restore what they name or say what they could not.
- **DP-A8 Chat set tools add and remove.** `add_working_set_datasets` and
  `remove_working_set_datasets` beside the replace; the proposal card renders
  the diff ("adds Drinking water to Infrastructure access; keeps 6"), never
  "change X to hold 1 datasets"; grammar for one.
- **DP-A9 Bugs from the walkthroughs.** Territories named, not FIPS (60020 →
  American Samoa); Louisiana parishes not "Borough"; Walk through respects the
  state filter; "View full details" reflects the layers that are on (or goes);
  a stat's source is a link; the rail must not cover the zoom controls; the
  headline's "+2" renders; the roll-up tooltip line keeps its label; one hover
  popup, not two; "all N in County" carries the count and filters the points
  to that county (the drill-through), it does not flip to By county; "Open
  record" opens the row by id; the row drawer does not clip above the map;
  "Show on map" from a row pans; the Data-from facet has a "not stated"
  bucket; the welcome dialog does not replay; no "Log in" flash; the chat page
  shows a spinner, not a blank.

## Phase B — one current set, private by default

- **DP-B1 Lifecycle backend.** `status: draft | published | archived` on a set;
  a draft lives under `library/drafts/<userId>/<slug>/` and the reindex walks
  past it like `derived/`; routes: create (draft by default), publish (requires
  purpose and whatItAnswers; duplicate check against published sets), unpublish,
  archive, restore, delete-draft (owner only, undo for a day); list = published
  + the caller's drafts; the catalog filters archived sets as it does datasets.
  A draft is kept until its owner archives or deletes it — no expiry, no
  combing (Nick, 2026-12-11); scratch is one rolling document per surface per
  profile, overwritten in place, so nothing accumulates.
- **DP-B2 Publish, Archive, Restore in the UI** on the set page as Write controls
  with their forms; Share copies the link and says who can see it.
- **DP-B3 Your work.** The hub's first section: drafts and scratch newest-edit
  first with status pill, holds, edited, verbs; Published sets for the team
  below; Recent analyses as today. No stale chips, no nudges to delete.
- **DP-B4 Scratch per surface.** The public map and each pane keep one
  auto-saved scratch per profile, overwritten in place; the current-set bar reads
  "Scratch · 3 layers · Save as draft"; Show on map and a weighting update it.
- **DP-B5 The current-set bar and Add to set.** Choosing a set (or Start a set
  from this) sets a profile preference; the bar shows on the finder, the
  dataset page, panes and the logged-in public map with Open set and Add to
  <set> on finder cards, the dataset header, the row drawer, every layer row,
  the county rail. Adding adopts (DP-A1).
- **DP-B6 Sets in the nav; multi-select in the finder** with one "Add N to <set>".
- **DP-B7 Migration.** The five sets and two views: each owner publishes or
  archives; nothing is deleted.
- **DP-B8 The chat makes drafts.** `create_working_set` creates a draft owned by
  the user; set tools list published + own drafts; publishing is its own
  proposal.

## Phase C — one layer browser, by subject

- **DP-C1 Topic on every held layer** (manifest entry `topic` from the dataset's
  category/tags by the finder's rule; measures and roll-ups inherit).
- **DP-C2 The layer browser component:** search, the 14 topic groups, geometry
  and vintage chips, DW-1 nesting, public layers as a sub-filter named with the
  taxonomy's words.
- **DP-C3 Used in four places:** public map Layers tab, pane Lens, set page Add,
  New working set picker; the same facets in the finder.
- **DP-C4 Public categories on the taxonomy** (People is People everywhere).
- **DP-C5 Saved views leave the layer list.**
- **DP-C6 The spread visual** (datasets by topic × geometry × vintage) fronts
  the browser.
- **DP-C7 Counts reconcile; "what it answers" is required to publish a dataset;**
  editorial backlog shows to editors, not readers.

## Phase D — hold and index

- **DP-D1 Hold as dataset.** The county table or one column becomes a held
  dataset with lineage naming the set, terms and weights; it draws, files under
  its topic, feeds the chat, and can be a term elsewhere.
- **DP-D2 Save as an index from the map** onto the current set.
- **DP-D3 The county rail in the pane** (if not finished in DP-A4).
- **DP-D4 A place report reopens the pane with the score it came from.**

## Phase A shipped 2026-12-11

f7ead19 (set page), cb16eae (finder and dataset page), f73ce2d (lifecycle
backend and chat tools), a0cd644 (public map). Browser pass on the loop: a
finder card lands on the table and the back link keeps `?q=`; the county
drawer opens with the index value, Place report and Show on map; CSV and
column controls are on the Counties tab; Remove asks first; the `~per_10k`
deep link restores both layers; `?set=` restores the whole set; "Copy link
to this map" is in the Lens. Deviations: the set uses an in-flow
`SetCountyDrawer` rather than the public map's fixed `CountyRail` (DW-6 /
DP-D3 stays open); "Add this county" to a set is deferred — a set has no
places list yet; `WorkingSetWorkspace`'s `/?set=` link still carries no
`from=`.

## Phase B shipped 2026-12-11

One commit after phase A (B1 current set, Add to set, scratch; B2 lifecycle
controls, Your work, /sets, nav). Deviations: Your work sits on /analysis and
/sets, not /kb (one table, not three); a draft has Open · Publish · Delete
(Archive is for published sets); the twin line uses real counts; prefs refuse
an unreadable set with 409 so a 404 still means "no route in this build";
panes write a scratch but do not restore one (a pane is opened on something).
Needs `railway up`: profile routes, lifecycle routes, chat tools.

## Phase C shipped 2026-12-11

8bec47f (topic on every held layer; `list_layers` filters by it), 7bea60b
(an Infrastructure topic; energy pressure and broadband retagged and pushed),
36a59df (finder: "18 mention water · 6 are about it", Relevance order, the
archive at a glance), 10ebcba (LayerBrowser in the public map's Layers tab,
the pane, the set page's Add and the New working set picker; public
categories on the taxonomy's labels; saved views out of every layer list; a
Not filed group last). Deviations: topic rides `BrowserLayer`, not
`RowLayer`; the New working set picker lives in `ExploreMapPane`; a geometry
facet exists in the finder's URL and the spread's cells but has no chip row
yet; the spread counts everything that draws, public layers included, so a
cell's count equals what clicking it shows.

## Phase D shipped 2026-12-15

394c4f6 (Save as an index from the map; CountyRail inline in the pane, fed
from the pane's own state through one shared reader of a county's numbers;
the place report reopens the pane with the score it came from, carried in
`?from=`), the hold commit (DP-D1: a published set's county table held as a
dataset that draws and files under its topic), and RU-6 (68 measure
descriptions on 10 held tables, pushed 2026-12-12). Deviations: Save as an
index adopts any term layer the set lacks before posting (the route refuses
unknown terms); a draft set cannot be held — publish first; the composite's
"column exists" case is a 400, shown as its sentence. Still open from the
review: "Add this county" to a set (a set has no places list), the geometry
chip row in the finder, and the `listInternalLayers()` cold-start cost.
Needs `railway up`: profile, lifecycle, hold and chat-tool routes, topics.

## Tracks for phase A (2026-12-11), by file ownership

1. Server + chat: DP-A1 (server half), DP-A8, DP-B1, DP-B8 — libraryWorkingSets,
   routes/workingSets, libraryCatalog (walk past drafts, archived), reindex,
   mcpWriteTools/mcpTools, the chat proposal card.
2. Set page: DP-A1 (UI), DP-A2, DP-A3, DP-A4 — WorkingSetWorkspace,
   SetDatasetList, SetCountyTable, LayerAnalysisCard, MapPane mounting of the
   rail (not CountyRail's internals).
3. Public map: DP-A6, DP-A7, map items of DP-A9 — Map, MapCanvas, CountyRail,
   CountyModal, RankingPanel, LensHeader, mapDeepLinks, useMapState's URL
   writing, county naming (`countyLabel`, territories, parishes).
4. Finder and dataset page: DP-A5, their items of DP-A9 — DatasetsView,
   DatasetView, LibraryEntryView, browse.ts, MapBackStrip use.
