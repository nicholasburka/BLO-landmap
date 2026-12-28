# UX audit — information density, labels and hierarchy across the knowledge base

2026-11-27, `main` at `73bffbc` (after phase 15). Prompted by Nick's note that
"Everything / Held / Indexed / Map layers" is incredibly confusing and the filter
block on `/datasets` is vast. Chrome via Playwright at 1440×900 and 414×844,
logged in as an admin against the local library: 98 catalog entries (14
datasets, 40 sources, 11 pages, 22 documents, 4 notes, 2 to file, 3 working
sets, 2 views) plus the 15 public map layers. Every logged-in page was walked;
screenshots are `docs/ux-audit/ux-2026-11-27-*.png`.

"Dense", "clear" and "intuitive" are not measurable, so I measured what
produces them: page height in screens, interactive elements in total and above
the fold, the y-position of the first piece of content, chips per row, the
distribution of font size/weight pairs, and the exact words on every control.
The last three audits of these pages were 2026-10-07 (`ux-audit-phase6-7.md`),
2026-10-09 (`ux-audit-navigation.md`, `ux-review-coherence.md`) and 2026-10-14
(`ux-audit-p11.md`, `ux-audit-type-system.md`). Where a finding below was
already made, the earlier audit is named and what happened to it is stated.

## What held

- **The chip pattern is good and this audit does not touch it.** Counts on
  every chip, the heaviest eight shown with the rest folded, the active chip
  always visible, a count that is the list it opens. The October navigation
  audit called `/datasets` "the most consistent surface in the app" and that
  is still true of its *rows*: every row is a link, every filter is a button.
- **One control vocabulary is visibly in place.** The only filled control on
  `/analysis` is "New working set"; the set page's actions are text links in
  the action role; the welcome overlay's doors are unfilled. "Fill means
  consequence" survived six weeks.
- **`/search` already has the answer to the labelling problem.** Its facet rows
  carry a visible eyebrow label (KIND · ORGANIZATION · TOPIC · TYPE) and no reset
  chip. It is the clearest filter block in the product and it is one screen
  away from the least clear one.
- **`/new`, `/chat`, `/account` and `/chat-context` are the right density** for
  what they are. `/new` fits one screen with no heading; chat is a
  conversation and a map and nothing else.
- **The phone floor holds everywhere measured**: no horizontal scroll, targets
  ≥44px, body text ≥14px.

## The numbers

Desktop is 1440×900 unless marked. "Above fold" counts links, buttons, inputs
and tabs whose top is inside the first 900px, including the two nav strips.

| Page | Height | Interactive (above fold) | First content at y | Notes |
|---|---|---|---|---|
| `/kb` | 2,316px · 2.6 screens | 62 (29) | "Recently edited" at **882** | phone: 4.9 screens, Recently edited 1.9 screens down |
| `/datasets` | **10,843px · 12 screens** | **155 (64)** | first group at **678**, first row ≈ 720 | 47 chips + 4 group buttons by default; **94 chips** expanded, and then the filters end at y = 900 and the first group starts at 910 |
| `/datasets` phone | **15,901px · 18.8 screens** | — | first group at **1,367 = 1.62 screens** | 43 chips before any dataset |
| `/docs` | 5,662px · 6.3 screens | 80 (41) | first group at 490 | 17 chips + 3 group buttons, in the *opposite* order to `/datasets` |
| `/analysis` | 2,388px | 42 (27) | first set at ≈ 450 | no filters; fine |
| `/search?q=flood` | 1,134px | 36 (34) | results at 466 | 13 chips in 4 *labelled* rows |
| `/new` | 900px | 26 (26) | — | one screen |
| `/chat` | 900px | 26 (26) | — | one screen |
| `/sets/<slug>` Map | 2,384px | 66 (38) | map at ≈ 530 | header card + 3 tabs + "On this page" strip + 11-layer panel |
| `/sets/<slug>` Counties | 8,989px | 38 | table at 470 | 16 columns, three of them test saves |
| `/library/<dataset>` Overview | 1,108px | 28 (23) | — | "Quick actions" at **984**, below the Lineage JSON |
| `/library/<dataset>` Data | 1,265px | **91 (87)** | — | 27 sortable columns + 6 peer toolbar buttons |
| `/library/<document>` | 1,080px | 28 (25) | — | excerpt, lineage, actions |
| `/library/<wiki page>` | 900px | 20 (20) | — | **138 characters** of content |
| `/layers/:id` | 3,109px | 75 (26) | table at 715 | 50 × "Add to shortlist" |
| `/chat-context` | 8,829px | 48 (18) | — | a debug page; density is the point |

Font census (visible text leaves, size/weight, most common first):
`/datasets` 12px/400 ×261, 12px/600 ×150, 13px/400 ×77, 15px/600 ×69 — the
browser is four-fifths caption-size type. `/kb` 12px/400 ×42, 15px/600 ×16,
13px/600 ×15. `/docs` 12px/400 ×153. The 17px item role and the 14px body role
barely appear on the browsers at all.

## 1. The Datasets page spent its first screen on 47 chips, and nothing said what any row meant

Seven control rows — search, Group by, kind, publisher, topic, shape,
coverage, working set — stacked between y = 283 and y = 668 before the first
dataset. The only visible word naming a row is "Group by"; every other row's
label is `aria-label` only (`FilterChips.vue:75`), so a sighted reader infers
the axis from its reset chip, and three of the six reset chips do not name an
axis: **Everything**, **Anywhere**, **Every dataset**. The other three use
three different shapes for the same control (All publishers · All topics · All
types), and `/docs` adds a fourth (Any purpose).

The October audit (§9, graded Moderate) measured this block at 320px and
proposed labelling the rows and putting the weak facets behind "More filters".
It was never ticketed. Seven weeks on the block is 310px folded, 540px
expanded, and on a phone a reader scrolls 1.6 screens of chips before the
first row.

**Direction:** label the rows the way `/search` already does; show two rows by
default; fold the rest behind one disclosure; move Group by beside the result
count. See the approach below.

## 2. "Held / Indexed / Map layers" named three storage mechanisms, and two of them overlapped

What the code does (`DatasetsView.vue:177-181, 214-317`, `libraryCatalog.ts:687-693`):

| Chip | Predicate | Count | In plain words |
|---|---|---|---|
| Held | catalog `kind === 'dataset'` | 14 | a table whose bytes are in our bucket |
| Indexed | catalog `kind === 'source'` | 40 | a card that points at a dataset somebody else holds, fetched on demand |
| Map layers | the 15 public-map registry layers (not catalog entries at all) **plus any Held dataset with a published `layer` block** | 27 = 15 + 12 | things the map can draw |

So 12 of the 14 Held rows are also Map layers; the three counts sum to 81
against a list of 69 (the October audit's §8, "the counts do not reconcile",
still open); the badge on the rows the Indexed chip opens says **Source**, not
Indexed; the help recipe says "Filter by readiness" and the aria label says
"Filter by what we hold", and neither phrase is on the page. Nick's reading was
Held ≈ saved in our archive, Indexed ≈ external data, Map layers ≈ unclear. The
code agrees with the first two exactly. The product already has the right
sentence for the distinction, on `/new`: *"a dataset we point at rather than
hold."*

**Direction:** make the axis single-valued and name it. Three disjoint
buckets whose counts sum to the list — 14 + 40 + 15 = 69 — under a visible row
label, with "drawable" demoted to the row badge it already is:

| | Row label | Chips | Row badge |
|---|---|---|---|
| Recommended | WHERE IT LIVES | Our archive 14 · External source 40 · Public map 15 | same words, singular |
| Nick's wording | WHERE IT LIVES | In our archive 14 · External data 40 · Public map layer 15 | Archive · External · Map |

"External data API" is too narrow: of the 40 sources, several are downloads,
portals and pages ("a download we cannot slice by place"). "Source" alone is
the word search and ⌘K already use, so **External source** keeps the badge,
the search group and the chip on one word. The 12 drawable archive datasets
keep the second "Map" badge they have today; that is an attribute, not a bucket.

## 3. Group by duplicated four filter rows under different names, in a different order on each browser

Organization / Topic / Type / Geography (Group by) are the same four axes as
All publishers / All topics / All types / Anywhere (filters). One concept, two
names, twice on the same screen: Organization vs publishers, Geography vs
Anywhere. `/datasets` puts Group by above the chips; `/docs` puts it below. A
grouping is a presentation choice about the result list, not a filter.

**Direction:** one `Group by` control on the result-count line ("69 datasets,
grouped by Publisher"), same place on both browsers, using the row labels'
words. The four buttons go.

## 4. The landing page put the two things people come back for below the fold

`/kb` opens with the initiative hero (260px) and the "Getting started — 3 of 6"
checklist (340px). "Recently edited", the section the October design made the
point of the page, starts at y = 882 on a 900px screen and 1.9 screens down on
a phone. The hierarchy inverts on the way: the checklist heading is 15px/700,
heavier than the real section headings at 16px/400, and the hero's h2 is
22px/400, the biggest type on the page over the least actionable element.
"Most recent items" prints raw ids — `working-sets`, `views`, `strategy` —
where `/docs` prints "Strategy" (`KnowledgeBaseView.vue:210, 234`;
`categoryLabel()` exists and is not called).

**Direction:** Recently edited first, Pinned second, tiles third. The hero
collapses to a one-line banner with "Read the initiative hub" after the first
visit; the checklist hides itself at four of six or on "Hide this", both
restorable from Help. Section headings take the 11px section role so the
hierarchy reads top-down. Labels through `categoryLabel` / `kindLabel`.

## 5. A dataset row said each fact twice and left out the one that is a filter

A row today: title · **Source** badge · chips *Sites and points* · *Environment*
· publisher · "Ready as: a data source · Place report: runs" · *answers
unverified · no period covered · no published date*. The badge and the
readiness line say the same thing. The gap line is admin housekeeping shown to
every reader on 26 of the rows. Coverage — a filter row *and* a grouping — is
not on the row at all. The title is 15px/600, below the 17px item role that
phase 12 assigned to "the thing a row is about"; the page is four-fifths 12px
type. Each card is ~130px, which is why the list is twelve screens long.

**Direction:** title at the item role; one meta line *Publisher · Shape ·
Covers · year*; one badge at most (the kind, or Map); readiness and gap lines
move to the entry page, with a "Show housekeeping" toggle for admins who are
triaging. Card ≈ 80px; the page ≈ 7 screens.

## 6. A third of the docs lived in a group called "No purpose", and gaps were offered as filters

`/docs` groups: To file 2 · Outreach 12 · Research 10 · Strategy 4 · **No
purpose 11**; its topic row leads *Land 19 … No topic 14*. On `/datasets`: No
coverage 2, No organization, In no working set 65. Every empty value in the
vocabulary is rendered as a chip beside the real values, so the catalogue's
gaps become navigation. The admin queue already owns these: the "Needs a look"
breakdown on `/kb` links to each one through `?attention=`.

**Direction:** empty-value chips leave the browsers' filter rows; the
"No purpose" group heading becomes "Unfiled" at the end of the list; the
queue keeps the links.

## 7. One concept carried several names across pages

| Concept | Names in use | Where |
|---|---|---|
| who published it | Publisher · Organization | `/datasets` chips vs Group by, `/search`, URL key |
| a pointer to data held elsewhere | Indexed · Source · Sources · Data sources | `/datasets` chip, row badge, `/search` group, ⌘K group |
| the shape of the data | Type · Shape | every surface vs the field and the server |
| a written page | Pages · page · wiki | `/docs` chip, row badge, entry badge |
| the product | BLO Knowledge base · Library · Knowledge base · the library | header h1, nav, `/kb` h1, copy — open since 2026-10-09, declared out of scope by phase 15 |
| the kind row | Filter by what we hold · Filter by readiness · (nothing visible) | aria, help recipe, page |
| drawable | Map layers · Map layer | chip vs badge |

**Direction:** one glossary — concept → the word — in `config/taxonomy.ts`,
and a test that reads the browsers' chips, badges, search groups, help recipes
and tile sub-lines and fails on any other word. Proposed words: Publisher,
External source, Shape, Page, Library. The header h1 is the product name and
can stay "BLO Knowledge base" if that is the brand; then "Library" should not
be the nav word for the same place.

## 8. The entry page led with provenance and put its actions last

The dataset entry's Overview: title, badges, meta, tabs, the answers line, the
description, then a **Lineage** box of from/script/cleaning/enriched with raw
JSON in it, and only then — at y = 984, below the fold — "Quick actions: Read ·
Browse data · Show on map". The page's actions are the last thing on it. A
page entry (`/library/library-guide`) renders 138 characters: title, "wiki",
"published", three tabs including "Mentions 0", and two links to the content.
The reader came to read the guide and got a door to a door.

**Direction:** actions directly under the title, in the action role; Lineage
behind a "Where it came from" disclosure; tabs with a zero count hidden
(`tabCount` already exists); a page or single-file document renders inline on
Overview — the `DocumentViewer` the Files tab uses is already there.

## 9. Smaller things, noted

- **Set header counts.** "0 datasets · 11 layers · 4 derived columns" and a
  "Nothing in this set yet" badge on a set that draws eleven layers. The badge
  counts datasets only. Say "11 layers" and drop the badge when layers > 0.
- **Counties tab carries test data as columns**: "Heavier on Black Progress
  (test save…)", "No property tax term (test save 2)", "income + home value".
  Data hygiene, not UI, but it is what the reader sees. Delete the three.
- **`/new` Link form** mixes a native `<select>` ("No category"), chip-styled
  tag suggestions and a free-text "Tags (comma-separated)" input in 80px —
  three control looks for one job. Use `.blo-select` and make the tag chips
  the only tag control.
- **Entry Data tab** has six peer toolbar buttons (Summaries · Columns · Schema
  · Add county context · Download filtered CSV · Save view) and two stacked
  text inputs ("Ask about this data…", "Search all columns…"). The explorer is
  a tool and density is expected; the toolbar wants a primary/secondary split.
- **Orange collides with itself.** `base.css` reserves orange for the Ask
  input; the entry page uses it for "TOPIC UNVERIFIED", and P9-8 says warning
  colour is for *wrong*, not *unconfirmed*. Pick one.
- **`/layers/:id` "Show on map"** is a filled green control that navigates;
  the rule says fill is for writes. A survivor of the P9-17 sweep.
- **Account h2s at 18.4px** are off the phase 12 scale (known, "reported, not
  swept").
- **Two `<h1>`s on every internal page** (site title, then page title). Open
  since October, twice declined; left alone again here but it is a one-line
  change if wanted.

## Not proposed, and why

- **Emoji on the filter rows.** Nick floated it as a way to tell rows apart.
  The reason rows are hard to tell apart is that they have no label, and a
  visible word fixes that at zero cost to the type system. Emoji render
  differently on every OS, carry colour that competes with the green-is-action
  and orange-is-Ask rules, and do not scale with the seven-step type scale. If
  a glyph is wanted after the labels land, the KbNav strip's 14px line icons
  are the precedent; use those, in the ink colour.
- **Touching the chip component's folding, counts or active-chip rule.** They
  are the part that works.
- **`/chat-context`.** It is a debug page; its length is its job.
- **A full 15px type sweep.** Recorded in the type audit as a decision; not
  reopened. The row-title change in finding 5 is the only size this audit moves.

## The proposed approach

Not nine fixes. **Two rules, one vocabulary, then four structural changes.**

### Rule A — a filter row says what it filters

Every chip row carries a visible eyebrow label in the section role (11px/700
uppercase), as `/search` does today, and the reset chip is the same word on
every row: **All**. Same rows, same order, on `/datasets` and `/docs`:

```
WHERE IT LIVES   All · Our archive 14 · External source 40 · Public map 15
TOPIC            All · Environment 23 · Land 7 · …
— More filters (4) —
PUBLISHER        All · US EPA 15 · USDA 7 · …
SHAPE            All · Statistics by county or tract 26 · Sites and points 25 · …
COVERS           All · National 59 · Georgia 4 · …
WORKING SET      All · Redevelopment dashboard 4
```

(`/docs`: PURPOSE · TOPIC, then KIND behind the fold.)

### Rule B — a bucket is exclusive, or it is a badge

Any row whose chips can both be true of one item is not a filter row. The kind
row becomes three disjoint buckets (finding 2); coverage, which is genuinely
multi-valued, keeps its row but its heading explains it once ("a four-state
table is under each state"). Drawable is a badge.

### The vocabulary

One glossary in `config/taxonomy.ts`, one test: Publisher · Topic · Shape ·
Covers · Working set · Where it lives (Our archive / External source / Public
map) · Page · Document · Note · Library. Help recipes, tile sub-lines, badges,
search groups and ⌘K groups read from it.

### Structural 1 — two rows and a disclosure

Default: WHERE IT LIVES and TOPIC visible; the other four behind "More filters
(4)", a Show control that remembers its state per person and never in the URL.
Any active filter is always visible, as a removable pill on a summary line
above the list: *"23 datasets · Environment · US EPA · Clear"*. Expected:
filter block 310px → ≈ 120px; first row at ≈ y = 430 on desktop and inside the
first screen on a phone.

### Structural 2 — Group by moves to the result line

"69 datasets, grouped by **Publisher ▾**" — a `.blo-select`, same words as the
row labels, same place on both browsers. The four buttons and their second
vocabulary go.

### Structural 3 — the landing leads with what changed

Recently edited · Pinned · tiles · a one-line initiative banner · the
checklist only while it is useful · Most recent · admin panels. Section
headings in the section role. Labels through the label functions.

### Structural 4 — the entry page shows the thing

Actions under the title; Lineage behind a disclosure; zero tabs hidden; pages
and single-file documents rendered inline on Overview.

### Sequencing

| # | Change | Size | Pays for itself |
|---|---|---|---|
| 1 | Kind row: three disjoint buckets, new words, badges to match, help and tile copy (finding 2, Rule B) | S | immediately — it is the thing that was reported, and it closes October's §8 |
| 2 | Visible row labels, "All" reset, same order on both browsers, glossary + label test (findings 1, 3, 7; Rule A) | S | same day — removes the inference every reader makes |
| 3 | "More filters" disclosure + active-filter summary; Group by to the result line (Structural 1, 2) | M | the one that changes the first screen |
| 4 | Empty-value chips out of the browsers (finding 6) | S | with 3 |
| 5 | Row diet: item-size title, one meta line, one badge, housekeeping to the entry page (finding 5) | S–M | halves the page length |
| 6 | Landing order and labels (finding 4, Structural 3) | M | — |
| 7 | Entry page: actions up, lineage down, inline document, zero tabs hidden (finding 8, Structural 4) | M | — |
| 8 | Set header wording; three test columns deleted; `/new` controls; orange rule (finding 9) | S | — |

1 and 2 are a day together and should land first; 3 to 5 are the second pass;
6 to 8 are a third. Each lands with a re-measure of the table above.

## Decisions this needs

1. **The three kind words.** Recommended: *Our archive · External source ·
   Public map* under the row label *Where it lives*. Alternative (Nick's):
   *In our archive · External data · Public map layer*.
2. **Row label words**, especially *Shape* (vs the current *Type*) and *Covers*
   (vs *Geography* / *Anywhere*).
3. **Which two rows stay visible** by default on `/datasets`: *Where it lives*
   + *Topic* is the recommendation; *Publisher* is the other candidate.
4. **Where housekeeping goes**: the entry page only, or the entry page plus an
   admin toggle on the browser.
5. **Glyphs on row labels**: none (recommended), or the KbNav line icons.

## Gates

No code changed in this audit, so no suite was run. Nothing was written to the
library: the walk was read-only, and the only files added are the screenshots
and this document.

## Decisions taken 2026-11-27

Nick, same day: (1) the three words as recommended — *Our archive · External
source · Public map* under *Where it lives*; (2) *Type* and *Geography*, not
Shape and Covers; (3) *Where it lives* + *Topic* stay visible by default;
(4) readiness and gap lines are **inspectable metadata, not shown on page
load** — they need an interaction or an expansion to see; (5) no glyphs.

## Done 2026-11-27 — pass 1 (sequencing items 1 and 2)

What landed, against the plan:

- **`src/config/browseLabels.ts`** is the glossary: the row headings, the one
  reset word, the three places a dataset can live, and the `Map` badge.
  `browseLabels.spec.ts` pins the words and checks the badge, the search
  group and the help recipes read from them.
- **The "Where it lives" row is three disjoint buckets.** `matchesReadiness`
  no longer folds a drawable archive dataset into the public-map chip; its
  second badge says `Map`. Counts went 14 · 40 · 27 (sum 81) → **14 · 40 · 15
  (sum 69, the list)**. October's §8 is closed. The URL key and ids
  (`?readiness=held|indexed|layers`) did not change.
- **Every filter row has a visible heading** in the section role, and resets
  with `All`. `FilterChips` grew an optional `heading`; the chips wrap in their
  own column so a second line sits under the first chip, not under the word.
  `GroupControl`'s "Group by" took the same voice and column. Both browsers
  run Group by → rows in the same order; the group buttons use the rows'
  words (`Publisher`, not `Organization`).
- **One word for a pointer at somebody else's data.** `SOURCE_BADGE` is
  `External source`; the search page's group is `External sources`; ⌘K's
  group is `External sources` (was `Data sources`). Help recipes, the landing
  tile's sub-line and the Analysis card's "Browse our archive" use the new
  words.

Deviations: none from the approved wording. The aria label on the kind row
reads "Filter by where it lives" (was "Filter by what we hold").

Re-measured after pass 1 (same viewport, same library):

| | Before | After pass 1 |
|---|---|---|
| `/datasets` kind counts | 14 · 40 · 27 = 81 | 14 · 40 · 15 = 69 |
| `/datasets` chips visible by default | 43 (+4 group) | 43 (+4 group) |
| `/datasets` first group heading, desktop | y = 678 | y = 678 |
| `/datasets` first group heading, phone | 1.62 screens | 1.72 screens |
| Rows with a visible heading | 1 of 7 | 7 of 7 |

The first-screen geometry is **unchanged by design** — pass 1 is words and
labels; the headings cost nothing on desktop (a 112px column beside the
chips) and a line per row on the phone, which pass 2's disclosure (two rows
visible, four behind "More filters") takes back with interest. Screenshots: `ux-2026-11-27-02d-datasets-after-pass1.png`,
`13b-datasets-phone-after-pass1.png`, `03b-docs-after-pass1.png`.

### Gates, pass 1

Client 2,516 / 2,516 across 120 files (4 new in `browseLabels.spec.ts`, 2 new
in `FilterChips.spec.ts`, 2 new in `DatasetsView.spec.ts`). `npm run build`
clean (type-check runs inside it); bundle-leak gate passed, 70 files, 10
canaries; entry bundle 547.21 kB. Server code untouched, so its suite was not
re-run. No Cypress spec names any of the changed words. Verified in Chrome at
1440×900 and 414×844: headings on every row, `All` on every row, counts
14 · 40 · 15, badges `Our archive` / `External source` / `Public map` / `Map`,
no horizontal overflow on the phone, no console errors.

## Done 2026-11-27 — pass 2a (Nick's three, from the Analysis screenshot, plus chat)

Pass 1 went to production at 12:3x (Netlify built `38d3426`; the live index
bundle carries "External sources"). Nick then sent the Analysis page's set
rows with three asks, and a fourth while this was in progress.

- **A working set is one line until opened.** `▸ energy  6 layers` — the
  name (a Go, to the set's page), what it holds, and a disclosure. Purpose,
  saved framings, the action row, the gated-tool reasons and the proximity
  and ranking forms are inside; a row with a form open stays open. Three
  sets went from three screens to three lines (37px each). The badge now
  counts layers as well as datasets — `holdsLine` in `lib/workingSets.ts`,
  shared with the set page's header, so "0 datasets · 11 layers" and
  "Nothing in this set yet" over eleven layers are both gone; a set with
  nothing says `Empty`.
- **"Check a place" is "Place report"** — the page's own heading, the tool
  card (`Run a place report`), the set rows, the set page's scoped actions,
  the Datasets set-note, the entry page, the help recipe and the first-run
  hint. The product already called the output a place report; the entry
  label was the odd one out.
- **The strip no longer moves.** `KbNav` is rendered once by `App.vue`,
  under the header, at the header's own padding — x = 20 on every page,
  where it had been 16, 40, 270, 310 or 380 depending on the page. The
  thirteen per-page renders are gone. Two paths were missing from the
  shell's internal-path regex (`/sets`, `/chat-context`), which is why a
  set's page and "What chat is given" wore the public site title; both are
  in now, and the strip lights Analysis on a set and Chat on chat-context.
- **Chat ran off the right edge with the map pane open.** `.chat-view` is a
  flex item of `<main>` with no `min-width: 0`, so at 1280px its width was
  its content's min-content (1312px): the page scrolled sideways and the
  pane's edge, zoom controls and close button were off screen. Fixed with
  `min-width: 0` on the view, a zero flex basis on the conversation column
  (so the two fixed columns keep their width rather than being squeezed to
  their floors), and shrinkable floors (12rem / 18rem) on the thread list
  and the pane. Measured after: 1280 → 240 · 552 · 416 with no overflow;
  1440 → 240 · 584 · 416; 1100 → 240 · 372 · 416.

Screenshots: `04b-analysis-after.png`, `04c-analysis-after-open.png`,
`07c-chat-1280-map.png` (before), `07d-chat-1280-map-after.png`.

### Gates, pass 2a

Client 2,521 / 2,521 across 120 files (new: one-line rows, layer counts,
the shell's strip on eleven paths and absent on four, `holdsLine` /
`exceptionParts`). Type-check clean; `build-only` clean; bundle-leak gate
passed, 68 files, 10 canaries; entry bundle 550.73 kB (+3.5 kB: `KbNav` and
its icon moved into the shell's chunk). Verified in Chrome at 1440, 1280,
1100 and 414.

## Done 2026-11-27 — pass 2 (sequencing items 3, 4 and 5)

Pass 2a went to production (`4180638`; the live index bundle carries the
shell's strip). Then the three items that change the first screen.

- **Two rows and a fold (structural change 1).** `/datasets` shows *Where it
  lives* and *Topic*; Publisher, Type, Geography and Working set are behind
  one Show control, "More filters (4)". `/docs` shows Purpose and Topic with
  Kind behind "More filters (1)". The fold is per visit, not in the URL, and a
  link that arrives with a hidden row's filter set opens it, so what narrowed
  the list is never out of sight.
- **A result line (structural change 2).** "69 datasets · Grouped by
  [Publisher ▾] · Show details", then every chip filter in force as a
  removable pill and a Clear. `GroupBy` (a `.blo-select`) replaces
  `GroupControl`'s four buttons, which repeated four row headings under other
  names; P6-3's reason for buttons — the words should be readable without a
  menu — is met by the row headings now. `GroupControl.vue` is deleted.
- **Gaps are not navigation (finding 6).** `FilterChips` no longer offers the
  empty-value bucket — No topic, No coverage, No organization, No purpose, In
  no working set — unless it is the chosen value, in which case it is shown
  pressed so a link to it can be seen and cleared. The group headings keep
  their honest names ("No purpose · 11 items"); only the chips went. The
  P6-22 "empty state has an exit" test, whose exit had been the gap chip, now
  asserts the exits that remain: the empty state's Clear and the result
  line's.
- **The row diet (finding 5, Nick's decision 4).** Title at the item role;
  one meta line, *Publisher · Type · Topic · Geography*, in plain meta type —
  coverage is on the row for the first time; one kind badge, plus `Map` when
  an archive dataset can be drawn. The readiness line and the gap line are
  behind "Show details" (off on every page load; on automatically in a
  `?attention=` queue, where they are the point). Docs keep their description
  line, which is content, and put only the gap line behind the toggle.

Deviations from the plan: the group headings for empty values were left as
they are rather than renamed "Unfiled" — "No coverage" is accurate and the
rename only ever fitted the docs case; and the `Map` badge stays as a second
badge on a drawable archive dataset, because "can I put this on the map" is a
question the row should answer without opening it.

Re-measured (same viewport, same library, fold closed as a reader finds it):

| | Audit | After pass 1 | After pass 2 |
|---|---|---|---|
| `/datasets` page height, desktop | 10,843px · 12 screens | 10,843px | **6,959px · 7.7 screens** |
| `/datasets` chips on the page | 43 (+4 group) | 43 (+4 group) | **14** |
| `/datasets` interactive elements above the fold | 64 | 64 | **37** |
| `/datasets` first group heading, desktop | y = 678 | y = 678 | **y = 489** |
| `/datasets` first row, desktop | ≈ y = 720 | ≈ 720 | **y = 522; five rows above the fold** |
| `/datasets` row height | ≈ 130px | ≈ 130px | **69px** |
| `/datasets` phone: first row | 1.62 screens down | 1.72 | **1.03** |
| `/datasets` phone: page | 18.8 screens | 19.3 | **12.6** |
| `/docs` page height | 5,662px | 5,662px | **5,163px** |
| `/docs` chips on the page | 17 (+3 group) | 17 (+3 group) | **10** |
| Empty-value chips offered | 5 | 5 | **0** (unless chosen) |

Screenshots: `02e-datasets-after-pass2.png`, `02f-…-more.png` (fold open),
`02g-…-filtered.png` (pills), `03c-docs-after-pass2.png`,
`13c-datasets-phone-after-pass2.png`.

### Gates, pass 2

Client 2,526 / 2,526 across 120 files (`GroupBy.spec.ts` replaces
`GroupControl.spec.ts`; new tests for the fold, the result line and pills, the
details toggle, and the empty bucket offered only when chosen). Type-check,
`build-only` and the bundle-leak gate clean; entry bundle 550.83 kB. Verified
in Chrome at 1440 and 414: fold closed on arrival and open from a link,
pills clear what they name, no horizontal overflow, no console errors.

## Done 2026-11-27 — pass 3 (sequencing items 6 and 7)

Pass 2 went to production (`e4449c7`; the live Datasets chunk carries
"More filters"). Then the landing and the entry page.

- **The landing leads with what changed (finding 4).** On a first visit the
  initiative hero is whole. From the second visit it is one line — the name,
  "Read the initiative hub →", and a `Details` control that brings the whole
  panel back for the visit — remembered per browser, like the checklist. The
  getting-started checklist moved below "Most recent items": a first day's
  list should not push the team's last edits off everyone else's first
  screen. The three block headings take the section role (11px/700
  uppercase) so the hierarchy reads top-down, and "Most recent items" names
  a category in the vocabulary's words (`Strategy`, not `strategy`) and says
  nothing for an id the vocabulary has no word for (`working-sets`, `views`)
  — the kind beside it already said so.
- **The entry page shows its actions first (finding 8).** Read · Browse data
  · Show on map · Files (N) sit under the title and meta row, on every tab;
  the "Quick actions" block at the foot of the Overview is gone. Lineage is a
  `<details>` disclosure, closed by default. A tab with nothing behind it is
  not offered: "Mentions 0" and "Files 0" no longer render, so a page entry
  with one file shows Overview · Files 1.

Not done from finding 8: rendering a page or single-file document inline on
the Overview. The Docs browser already sends a page to `/wiki/<slug>`, where
it renders, so the entry page is a provenance view that few readers reach;
and inline PDF/RTF rendering is the Files tab's job. Left as it is.

Re-measured (1440×900, return visit):

| | Audit | After pass 3 |
|---|---|---|
| `/kb` "Recently edited" top | y = 882 | **y = 316** |
| `/kb` page height | 2,316px | 2,081px |
| `/kb` block headings | 16px/400 (lighter than the checklist's 15px/700) | 11px/700 section role |
| `/kb` raw ids in "Most recent" | `strategy`, `working-sets`, `views` | `Strategy`; none for the rest |
| Entry page: actions | y = 984, below the fold, after Lineage | **y = 268, under the title** |
| Entry page: Lineage | open, with raw JSON | folded |
| `/library/library-guide` tabs | Overview · Mentions 0 · Files 1 | Overview · Files 1 |

Screenshots: `01d-kb-home-after-pass3.png`, `09c-entry-dataset-after-pass3.png`.

### Gates, pass 3

Client 2,530 / 2,530 across 120 files (new: the whole hero on a first visit
and one line from the second, the checklist after the blocks, section-role
headings and category words, an empty tab not offered). Type-check,
`build-only` and the bundle-leak gate clean; entry bundle 550.83 kB.
Verified in Chrome at 1440: first and second visits to `/kb`, a dataset entry
and a page entry.

## Done 2026-11-27 — pass 4 (finding 9, the small things)

Pass 3 went to production (`5c35c23`; the live landing chunk carries the
compact hero). Then finding 9, item by item.

- **`/new`: one field look.** `TaxonomyFields` renders a fragment, so the
  drop forms' scoped field styles never reached its `<select>` and tags
  input — which is why they were the two native-looking controls on a form
  of styled ones. They take the same field now (and the select is a
  `.blo-select`); the tags input comes first and the suggested chips follow
  it under a "Suggested" label, so the three controls read as one job.
- **Orange no longer collides with itself.** The "TOPIC UNVERIFIED" badge was
  filled orange; orange is the Ask accent (`base.css`) and warning colour is
  for a value that is wrong, not one nobody has confirmed (P9-8). It is a
  dashed ink outline now — the same mark the browsers use for a gap —
  which still cannot be mistaken for "published" (P6-34). The word
  "unverified" in the Needs-a-look rows takes weight and a dashed underline
  instead of orange, for the same reason. Where orange stays (Clear, an
  error), the literal fallback is the token's value.
- **`/layers/:id` "Show on map"** is `.blo-act .blo-act--lg`: it opens a pane
  or navigates, and fill means consequence (P9-15). The `.primary-action`
  rules are deleted.
- **Account** headings sit on the phase 12 scale: the page title at 1.7rem
  like every other, the card headings at the 20px section step (were 1.5rem
  and 1.15rem).
- **One `<h1>` per page.** Open since the 2026-10-09 coherence review and
  declined twice. The site's name in the header is an `<h1>` only where the
  page has no heading of its own — the public map and `/new`, whose chooser
  is its heading by design — and a `<p>` with the same look everywhere else,
  About and login included. The logged-out header on the map is
  byte-identical to the P5-60 baseline, which is still asserted.
- **The explorer toolbar** is two groups rather than eight peers: ways of
  looking at the table (Summaries · Columns · Schema · Add county context)
  and ways of taking it with you (the downloads · Save view · Clear all),
  set apart; on a phone the groups dissolve back into the one scrolling row.

Not done: the three test-save columns on the Livability set's Counties tab
are data in the real library, not code, and whether they go is Nick's call.
The public map's `CountyRail` stays as decided in October.

Screenshots: `06b-new-after-pass4.png`, `15b-entry-document-after-pass4.png`,
`12b-layer-page-after-pass4.png`, `09d-entry-data-tab-after-pass4.png`.

### Gates, pass 4

Client 2,546 / 2,546 across 121 files (new: one h1 per page across the
shell's routes). Type-check, `build-only` and the bundle-leak gate clean;
entry bundle 551.23 kB. Verified in Chrome at 1440: `/new`, a document
entry's badge, `/layers/pct_Black`, `/account`, the Data tab's toolbar, and
the h1 count on `/`, `/new`, `/login` and four library pages.

## Note, 2026-12-28: what changed on the owner's review

- Two page layouts, in `base.css` only: a 920px reading column and a full-width workspace (`.blo-page`, `.blo-page-reading`, `.blo-page-workspace`). No view sets its own width.
- `/datasets`: search first, the subject grid behind "Browse by subject" (remembered per browser, and no longer scrolling inside a box), one line of topics. The first card moved from y = 742 to y = 431 at 1440×900. On a phone the filters are behind one "Filters" button; `/docs` does the same.
- A set's heading is three lines and its tabs moved from y = 492 to y = 304 at 1440×900.
- The current-set line shares the title's row on `/datasets` and dataset pages (`slim`).
- A dataset's Overview opens on what it answers, then period, area, publisher, dates and source, then its measures. Its chips are one line of text, and "Ready as: …" is a sentence.
