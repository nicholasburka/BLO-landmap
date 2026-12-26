# Marked places and pages: a set holds where as well as what, and a page tells it

Status: **v0.3; Phase A in build from 2026-12-25** (Nick: "We can start building"). Written 2026-12-25 from a conversation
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
- **Compare is a tool, not a page.** A comparison is a functional view of a
  set, or of one selection of a set — something you turn on where you already
  are (the set page, the map pane, a page) rather than somewhere you go
  (Phase B′). Nick, second pass: "more like a tool than its own page."
  `/compare` stays for now, for old links and for a comparison with no set
  behind it; how a standalone comparison comes to belong to a set is
  deliberately left open.
- **A comparison of a large selection takes the top by rank.** A selection
  has no cap and a comparison has 12; Compare shows the first 12 in the
  selection's order and says so, with the rest one step away.
- **"Write about this" follows what is selected.** From one county it starts
  a page about that county. From a selection, or from the counties ticked in
  a list or a comparison, it starts a page about those. The affordance sits
  on the selected or compared counties themselves; there is no question to
  ask about which selection.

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
  change the set. A selection longer than the cap compares its first 12 by
  rank, says "Comparing the top 12 of 40", and lets the reader tick others
  in. *(M)*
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
- **PP-C2 "Write about this".** One action whose subject is whatever is
  selected where it is pressed:
  - on **one county** (rail, drawer, a row): a page about that county — its
    heading anchored to the county, the set's numbers for it embedded when it
    was opened from a set;
  - on **a selection, or the counties ticked** in the Places list or the
    Compare table: a page with that selection (or a new selection of just the
    ticked ones) embedded at the top and a heading per place.
  It opens the editor. Nothing is stored on the set: the page's embeds are
  the attachment, so running it again makes another page and a page may draw
  on several sets. *(M)*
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

## Naming (2026-12-26)

Nick: "the 'places' term isn't that clear, like maybe it needs to be 'this
set's marked places'." The reader-facing noun is **Marked places** and the
verb is **Mark** ("Mark this county" / "Marked ✓" / "Unmark"). The stored id
stays `places`, and this spec's ticket text still says "Places" and
"selection" where it was written before the rename — read "Places" as
"Marked places" throughout. With no current set, the device-local list is
still "the shortlist".

## Phase A as built, and its polish pass (2026-12-26)

Built: PP-A1 to PP-A4, then a usability pass. What the pass settled:

- On a set's own page a county control writes to **that** set; elsewhere it
  writes to the reader's current set and names it, as a link to that list.
- Unmarking is immediate with a 60-second Undo everywhere; no confirm.
- The shortlist moves into a **draft** current set automatically and **asks**
  before moving into a published one ("Everyone on the team can see this
  set").
- In the set's county table the mark is a narrow "Marked" column, County is
  sticky, and the table no longer overflows at 1440px.
- "Only marked places" keeps a Rank column and rank order.
- Bare `/compare` takes the set's layers and index as well as its places.
- A direct visit to the Counties or Marked places tab loads the county file
  itself ("…" while loading) instead of showing "—".

### Intuition gaps still open

Recorded from the polish pass, for Phase B′ and after. Each is a place a
first-time reader is likely to guess wrong.

1. **Two rules for where a mark goes.** On set B's page you mark in B; on the
   map you mark in your current set A. Labels are right; the rule has to be
   learned. Candidate: offer "Work in this set" after the first mark in a set
   that is not current.
2. **The count sits on Analysis.** The nav badge counts marked places but
   reads as "three analyses". Candidate: move it to Sets, or label it
   "Compare 3".
3. **No Compare on the Marked places tab**, though its text says "to compare
   them". PP-B4 fixes this; a plain "Compare these" link could come sooner.
4. **A shortlist kept on this device is easy to lose.** It reappears only on
   `/compare`, where "Add them" moves it into the address and clears it.
5. **Rank is lost on Compare**, which opens A–Z.
6. **"Only marked places" is set on one tab and acts on another**, and resets
   when the page is left.
7. **"+" under "Marked"** has no visible word; touch readers get no tooltip.
8. **Two verbs in the county rail** — "Add to set" (a layer) and "Mark this
   county" (the county) — both put something in the same set.
9. **"Rename" renames the heading, not the tab**, and there is only one list
   to rename. Candidate: hide it until a second selection exists.
10. **"Add to shortlist" does not say it is this browser only**, or that
    choosing a set would share it.
11. **"Mark this county" can fall below the fold** in the rail when many
    layers are on. (On a set's own Map tab it is in the map's header now.)
12. **Phones:** the set header fills the first screen; "Show on map" leads to
    "There is not room for a map here", with a link to the full map that opens
    on the set's layers and marked places; the Undo bar can cover the drawer's
    Previous/Next for a minute.
13. **"Compare 3 marked places" in county details** leaves out the county
    being read.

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

1. How does a standalone comparison come to belong to a set? Candidates: a
   comparison opened without one offers "Keep these as a selection in <current
   set>"; or `/compare` redirects into the current set once the reader has
   one. Nick, second pass: some relationship eventually, shape not yet clear.
   Nothing in phases A–C depends on the answer.
2. The place report and sets. Nick, third pass: the report is probably a
   first-class page of its own, with some relationship to a set still to be
   thought through. So PP-D3 stays the stub it is — one "In <set>" section
   and the back strip — and the report is not moved inside the set.
