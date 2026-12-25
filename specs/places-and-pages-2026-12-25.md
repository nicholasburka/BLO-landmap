# Places and pages: a set holds where as well as what, and a page tells it

Status: **draft v0.2, nothing built.** Written 2026-12-25 from a conversation
with Nick about what breaks the library's flow; v0.2 folds in his answers to
the first draft's questions (see "Decided 2026-12-25"). Ticket ids below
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

### Decided 2026-12-25 (Nick, on the first draft)

- **A selection is exactly as private as its set.** A draft's selections are
  its owner's (and the share link's); a published set's are the team's. No
  separate privacy on a selection to start.
- **Several selections in the data, one in the interface to start.** Nick is
  ambivalent, so the cheap-to-change half is the one that stays small: the
  stored shape is a list from day one (no migration later), and the first
  interface shows one default selection per set. A second selection becomes
  an interface ticket, not a format change.
- **Pages are independent of sets.** A page is not owned by a set. A page may
  attach to several sets, a set may be attached to and embedded in several
  pages, and a page may attach to none. The relation is many-to-many and is
  read from what a page embeds and links, the way "Mentioned in" already is —
  there is no "the set's write-up" pointer.
- **The national map, logged in, reflects the whole library — without
  overwhelming.** This is larger than one ticket and is recorded here as a
  principle: for a logged-in reader the public map is the library's front
  surface, so what the library knows about a place (its selections, the pages
  written about it, a comparison it sits in) is reachable from that place on
  the map, disclosed on demand and never as default chrome. PP-C3 is the
  first instance of it; PP-E1 stubs the rest.
- **The place report is stubbed here, redesigned elsewhere.** This spec
  carries the smallest change that stops the detour (PP-D3); what the report
  checks and how it is laid out gets its own spec.
- **Compare is part of the flow, not a destination.** A comparison is a way
  of looking at a selection and should appear wherever a selection does —
  the set page, the map pane, a page — rather than only at `/compare`
  (Phase B′).

## Phase A — a set holds places

- **PP-A1 Selections on the set document.** `selections: [{ id, name, places:
  GEOID[], rule?, live: boolean, savedAt }]` in `WorkingSetDoc`, validated and
  capped server-side; drafts and published sets alike, read and written under
  the set's own access rule and no other. A list from the start; the first
  interface creates and shows one, named "Places". A set with none reads as
  before. *(M)*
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

## Phase B′ — compare, in the flow

Today a comparison is a separate page reached from three places, fed by a
browser-local list, and ignorant of sets. It should be what a selection looks
like when the question is "which of these?".

- **PP-B3 Compare reads a selection.** `/compare?set=<slug>&selection=<id>`
  opens the selection's places against the set's layers; a saved comparison
  records the set and selection it came from. The old `?counties=&layers=`
  links keep working. *(S)*
- **PP-B4 Compare in place on the set page.** The Places tab has two
  readings of the same selection — List and Compare — and Compare is the
  existing table (best and worst per layer, CSV) mounted there, not a
  navigation. Columns default to the set's layers; choosing others does not
  change the set. *(M)*
- **PP-B5 Compare from the map.** With a selection on screen, the pane and
  the public map (logged in) offer "Compare these" and open the same table
  beside the map, with row hover lighting the county. Past the comparison's
  cap it says how many it is showing and why. *(M)*
- **PP-B6 One embed, both readings.** The selection embed (PP-C1) takes
  `as=list|compare`; the existing `view:` embed of a saved comparison keeps
  rendering. No second comparison format. *(S)*

## Phase C — pages tell it

- **PP-C1 Embed a selection.** ` ```selection:<set>/<id>``` ` renders the
  ranked list with the rule in one line and the as-of date, plus the live map
  beside it when asked for. Bounded like the other embeds; hydrated the same
  way. *(M)*
- **PP-C2 "Write about this".** On a selection or a set: creates a page with
  the embed at the top and a heading per place, each heading anchored to its
  county, and opens it in the editor. Nothing is stored on the set: the page
  embeds the selection, and that embed is the attachment. Running it again
  makes another page; a set may have many and a page may embed selections
  from several sets. *(S)*
- **PP-C2b Embed a set.** ` ```set:<slug>``` ` renders a set as a card — its
  title, what it answers, its layers and its selections, "Open set →" — so a
  page can attach to a set without embedding one particular selection.
  Bounded and hydrated like the other embeds. *(S)*
- **PP-C2c A set lists its pages, a page lists its sets.** The reindex pass
  that computes `mentionedBy` (P5-37) also reads `set:` and `selection:`
  embeds; the set page shows "Pages about this set" and a page's header shows
  the sets it draws on. Both lists are derived, so attaching and detaching is
  editing the page. *(S)*
- **PP-C3 Pages about a county.** A page that embeds a selection, or carries a
  county anchor, is indexed against those GEOIDs at reindex (the same pass,
  extended). The county rail, the place report and the set's county drawer
  list "Written about this county" — on the public map too, for a logged-in
  reader, collapsed to a count until opened. *(M)*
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
- **PP-D3 The place report reads the set (stub).** Opened from a set, the
  report gains one section above its sources — "In <set>": the set's held
  layers and index value for that county, read from the set's county table —
  and keeps the set in its back strip. Nothing else about the report changes
  here: which sources it runs, its layout and whether it opens in place are a
  separate spec, to be written before this ticket grows. *(S)*

## Phase E — the national map reflects the library (stub)

- **PP-E1 What the library knows about this place.** For a logged-in reader,
  a county on the public map discloses, on demand: the selections it is in
  (by set), the pages written about it (PP-C3), and "Compare with…" against
  the current selection. One collapsed line in the county rail — "In 2
  selections · 3 pages" — that opens the list; nothing added to the map's
  default chrome, nothing shown to a logged-out reader. To be specified with
  the map's own density rules (`specs/ux-audit-density-2026-11-27.md`) before
  it is built. *(M, after C)*

## Order and what each phase buys

A alone closes the dead end: a county can be kept, and the shortlist is the
team's rather than one browser's. B makes "top 5 for X" a saved, reproducible
thing, and B′ makes comparing a reading of it rather than a trip. C is the
storytelling half and the one that puts pages to work. D depends on all
three; D3 is deliberately a stub. E is a principle with one stub ticket.

## Risks

- **Staleness.** A frozen selection built on a ranking goes out of date when a
  layer is refreshed or reweighted. PP-B2 has to say so on the selection, not
  leave it to be discovered.
- **Sensitivity.** A list of counties under consideration for land is more
  sensitive than a list of datasets. Decided: a selection follows its set, so
  the way to keep one private is to keep the set a draft. Worth revisiting if
  teams start publishing sets to share layers while wanting the places held
  back.
- **A page that embeds a draft's selection.** Pages are the team's; a draft
  set is one person's. The embed must render "a private selection" to a
  reader without access, never its places.
- **Overwhelm.** PP-E1 and PP-C3 add library content to the public map for
  logged-in readers. Both are disclosed on demand; if either needs more than
  one line of chrome to be found, that is the signal to stop and redesign.
- **Migration.** Saved comparisons and the device-local shortlist exist today.
  PP-A3 and PP-C4 must not lose either.
- **Reindex cost.** PP-C3 adds a per-page scan for county anchors to a pass
  that already reads every page.

## Open questions

1. PP-B4 and PP-B5 mount the comparison in two more places. Does `/compare`
   stay as a standalone page for links and saved comparisons, or redirect
   into a set once every comparison has one?
2. A comparison is capped at 12 counties and 12 layers; a selection is not.
   When a selection is larger, does Compare take the first 12 by rank, or ask?
3. PP-C2 "Write about this" on a set with several selections: one page with
   every selection, or ask which?
4. The place report's own spec (after PP-D3): in place inside the set, or
   still its own page?
