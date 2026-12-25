# Places and pages: a set holds where as well as what, and a page tells it

Status: **draft for review, nothing built.** Written 2026-12-25 from a
conversation with Nick about what breaks the library's flow. Ticket ids below
(`PP-…`) are proposals; sizes are rough.

## The problem

A set holds *what to look at* — datasets, layers, an index — and nothing about
*where*. The moment a reader narrows to particular counties, the work leaves
the set: the place report is a separate page that ignores the set's held
layers (RF-3 had to add a "you will leave this page" confirm), "Add this
county" to a set is still open from the data plane review because "a set has
no places list", and the chat has no "these counties" to act on.

Two uses have to be served by one design, and neither may shape it alone:

- **Site discovery and selection** — narrow from the country to a handful of
  counties and say why.
- **Data storytelling** — "the top 5 counties for X", with a map and a
  paragraph each.

Nick, 2026-12-25: county specificity "needs to be generalizable and not limit
uses"; per-place notes are the wrong vehicle; "we need to fuse in artfully the
page idea from the library that is vastly underutilized."

## What exists today (checked 2026-12-25)

Three things were checked before writing this. More is built than the problem
statement suggests; it is the joins that are missing.

1. **A shortlist and a comparison already exist (P5-55), outside sets.**
   - `src/lib/compare.ts`: `shortlist` is a list of GEOIDs in the browser's
     `localStorage` (`blo:shortlist`) — per device, per browser, cleared on
     logout, capped at 12 counties and 12 layers.
   - "Add to shortlist" is offered in `CountyModal.vue` and `CountyTable.vue`
     (the county table's column shows for logged-in readers only). It is
     **not** offered in the
     county rail, the set's county table or the set's county drawer.
   - `/compare` (`CompareView.vue`) shows those counties as rows and chosen
     layers as columns, marks best and worst per layer, exports CSV, and saves
     as a `type: 'compare'` view with a note per county (500 characters).
   - It is reached from the county modal, the Analysis page and a badge in the
     library nav. Nothing on a set page leads to it, and a comparison knows
     nothing of the set it came from.
2. **Pages can already embed three kinds of thing** (`src/lib/wikiEmbeds.ts`):
   - ` ```view:<slug>``` ` — a saved view as a card: a map view's name and top
     five results; a table view re-run; a comparison re-read with today's
     numbers and its notes.
   - ` ```map:<slug>``` ` — the same saved view as a live map canvas,
     including a view that presents a set.
   - ` ```entry:<slug>``` ` — a catalog card.
   So a "top 5" card and a live map in a page exist today, through a saved
   view. What does not exist is an embed of *a set's places*.
3. **Backlinks exist for catalog entries, not for counties** (P5-37,
   `libraryCatalog.ts`): at reindex each page's links and embeds are read, and
   every entry gets `mentionedBy` — its "Mentioned in" list. A county is not a
   catalog entry, so nothing records which pages are about a county.

Also relevant: a set's stored document (`workingSetMeta.ts`) has `datasets`,
`layers`, `sites`, `derived`, `framing` — no places. The chat can already
propose page edits (`append_to_page`, `update_page`, `create_note`) and set
edits, all through the propose-and-confirm card.

## Decisions

- **One primitive: a selection.** A named, ordered list of places on a set.
  No status vocabulary, no workflow. Site selection and storytelling are two
  ways of using it.
- **A selection says how it was made.** Hand-picked, or a rule — and a rule is
  the map's existing query state (layers, weights, directions, filters, state
  restriction, limit) saved under a name.
- **Live or frozen.** A rule-based selection either follows the data or keeps
  the places it had on the day it was saved, and says which.
- **Words live in pages, not in note fields.** A selection carries no prose.
  The reasoning for a place is a section of a page, with citations.
- **Counties first.** Everything is keyed by 5-digit GEOID. Points, radii and
  drawn areas are out of scope here.
- **Absorb the shortlist, do not build beside it.** The device-local shortlist
  becomes the current set's default selection; `/compare` becomes a view of a
  selection.

## Phase A — a set holds places

- **PP-A1 Selections on the set document.** `selections: [{ id, name, places:
  GEOID[], rule?, live: boolean, savedAt }]` in `WorkingSetDoc`, validated and
  capped server-side; drafts and published sets alike. A set with none reads
  as before. *(M)*
- **PP-A2 Add and remove wherever a county appears.** One control — "Add to
  <selection>" / "In <selection>" — in the county rail, the set's county table
  and drawer, the public map's county table and the county modal. It writes to
  the reader's current set (DP-B5), or to a scratch selection when there is
  none. *(M)*
- **PP-A3 The shortlist moves in.** `blo:shortlist` is read once into the
  current set's default selection and retired; the nav badge counts the
  current set's places. The 12-county cap becomes a cap on what `/compare`
  draws, not on what a selection holds. *(S)*
- **PP-A4 The set page shows its places.** A Places tab beside Counties: each
  selection as an ordered list with rank, the set's index value, Show on map,
  reorder and remove; "Only these" filters the county table and the map. *(M)*

## Phase B — selections from a rule

- **PP-B1 Save a ranking as a selection.** From the map and from the set's
  county table: "Save these N as a selection" stores the query state as the
  rule and the current result as the places. *(S)*
- **PP-B2 Live and frozen.** A live selection re-runs its rule on read and
  says "as of <date>"; a frozen one keeps its places and says when a refresh
  would change them ("2 of 5 would differ today"). One switch, both ways. *(M)*
- **PP-B3 Compare reads a selection.** `/compare?set=<slug>&selection=<id>`
  opens the selection's places against the set's layers; a saved comparison
  records the selection it came from. *(S)*

## Phase C — pages tell it

- **PP-C1 Embed a selection.** ` ```selection:<set>/<id>``` ` renders the
  ranked list with the rule in one line and the as-of date, plus the live map
  beside it when asked for. Bounded like the other embeds; hydrated the same
  way. *(M)*
- **PP-C2 "Write this up".** On a selection: creates a page with the embed at
  the top and a heading per place, each heading anchored to its county, and
  opens it in the editor. The set links to the page as its write-up; the page
  links back. *(S)*
- **PP-C3 Pages about a county.** A page that embeds a selection, or carries a
  county anchor, is indexed against those GEOIDs at reindex (the P5-37 pass,
  extended). The county rail, the place report and the set's county drawer
  list "Written about this county". *(M)*
- **PP-C4 Comparison notes become page sections.** A saved comparison's notes
  stay readable, but new prose is written on the page; "Write this up" on a
  comparison carries existing notes into the page's sections. *(S)*

## Phase D — the chat and the place report

- **PP-D1 Chat tools for selections.** `list_selections`, `get_selection`
  (reads); `save_selection`, `add_places`, `remove_places` (writes, proposed
  and confirmed like the set tools). The situation block names the selection
  on screen, so "these counties" has a referent. *(M)*
- **PP-D2 The chat drafts the write-up.** Given a selection, it proposes the
  PP-C2 page with a paragraph per place drawn from the set's layers, through
  the existing page-write card. *(S)*
- **PP-D3 The place report reads the set.** Opened from a set, the report
  shows the set's held layers for that county first and outside sources
  second, in place — which lets the RF-3 confirm go where nothing is lost. *(L)*

## Order and what each phase buys

A alone closes the dead end: a county can be kept, and the shortlist is the
team's rather than one browser's. B makes "top 5 for X" a saved, reproducible
thing. C is the storytelling half and the one that puts pages to work. D is
the largest and depends on all three.

## Risks

- **Staleness.** A frozen selection built on a ranking goes out of date when a
  layer is refreshed or reweighted. PP-B2 has to say so on the selection, not
  leave it to be discovered.
- **Sensitivity.** A list of counties under consideration for land is more
  sensitive than a list of datasets. Drafts are private already; a published
  set's selections are visible to the whole team. Decide whether a selection
  can stay private on a published set.
- **Migration.** Saved comparisons and the device-local shortlist exist today.
  PP-A3 and PP-C4 must not lose either.
- **Reindex cost.** PP-C3 adds a per-page scan for county anchors to a pass
  that already reads every page.

## Open questions for Nick

1. One default selection per set, or several from the start? (Storytelling
   wants "top 5" and "bottom 5"; site selection wants a long and a short list.)
2. Should a published set's selections be public to the team, or can one be
   kept private?
3. Is the set's write-up one page, or may a set have several?
4. Does "Written about this county" belong on the public map for logged-in
   readers, or only inside the library?
5. PP-D3 changes what the place report is. Do it here, or as its own spec?
