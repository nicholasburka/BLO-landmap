# Review fixes, 2026-12-19

Four fixes from Nick's walk through the library on 2026-12-19. One ticket each,
one agent each, disjoint files. Ticket format follows the ticketing skill.

---

# [BUG] RF-1 · "Knowledge Base" is capitalised as a name

**Type:** Bug · **Priority:** P2 · **Size:** XS · **Dependencies:** None

## Summary
The site title reads "BLO Knowledge base" inside the library. It is the name
of a thing and should read "BLO Knowledge Base" everywhere it is printed.

## Requirements
- [ ] Every user-visible occurrence of "Knowledge base" becomes "Knowledge
      Base" (site title in `src/App.vue`, any nav/menu label, any copy in
      `src/components/InternalMobileStyles.vue` comments can stay).
- [ ] No change to routes, ids, slugs or storage keys.

## Acceptance Criteria
**Given** a logged-in reader on any `/kb`, `/datasets`, `/sets` or
`/library/*` page, **when** the header renders, **then** the title reads
"BLO Knowledge Base".
**Given** the public map, **then** the title still reads "U.S. Livability
Index".

## Files
- `src/App.vue` — `siteTitle`
- `src/__tests__/App.spec.ts` and any spec asserting the old string.

## Definition of Done
- [ ] `grep -rn "Knowledge base" src` returns only comments.
- [ ] `npm run type-check`; App spec passes.

---

# [FEATURE] RF-2 · The archive at a glance explains itself

**Type:** Feature · **Priority:** P1 · **Size:** S · **Dependencies:** None

## Summary
The spread grid at the top of the finder (DP-C6) is an interesting addition
but does not say what it is. Nick: the geometry columns need the words
"Dataset types:" ahead of them; "County" is clipped by the column to its
left; each type should have a small icon so the columns read at a glance;
"Vintage" is not clear, in meaning or in what it does.

## Requirements
- [ ] A one-line caption above the grid: "Held datasets by subject. Columns
      are dataset types; the bar is the years the data covers. Press a count
      to see those datasets." (or equivalent in the finder's voice).
- [ ] The column header group reads **Dataset types:** before the four type
      headers; each type header carries a small inline icon (county: a filled
      square outline, points: a dot, lines: a short stroke, state: a larger
      outline), the label beside it, and a `title`/`aria-label` with the
      type's one-line meaning ("one number per county", "individual sites",
      "pipelines and transmission", "one number per state").
- [ ] The "County" header is no longer clipped: the first column's sticky
      corner must not overlay it (see `.spread-corner`/grid template), and
      the header row has room for the icon and label at the narrowest
      desktop width.
- [ ] "Vintage" becomes **Data years**, with a `title`/`aria-label` on the
      header ("How many of the row's datasets cover each period, oldest to
      newest; grey is not stated") and a tiny legend under the grid (segment
      colours → "older · recent · not stated" or the Covers facet's own
      bucket labels). Hovering a bar still names the buckets with counts.
      Clicking a bar segment applies that row's topic plus that Covers bucket
      (the finder already has the `covers` facet).
- [ ] Icons are inline SVG, theme-aware (currentColor), no new dependency.

## Acceptance Criteria
**Given** the finder with no search or filter, **when** it renders, **then**
the grid shows the caption, "Dataset types:" before the four headers with
icons, "Data years" as the last header, and no header text is clipped at
1024 px.
**Given** a reader hovers "Data years", **then** the title explains the bar.
**Given** a reader presses a bar segment for Water · 2025, **then** the
finder applies topic=water and covers=2025 and the result count equals the
segment's count.

## Files
- `src/components/ArchiveSpread.vue`, `src/lib/archiveSpread.ts` (labels,
  type meanings), `src/views/DatasetsView.vue` (the new `select-vintage`
  event → covers facet), specs.

## Definition of Done
- [ ] Specs for caption, header labels/icons, the vintage segment click.
- [ ] `npm run type-check`; `DatasetsView.spec` and `archiveSpread.spec` pass.

---

# [FEATURE] RF-3 · Place report asks before it takes you away

**Type:** Feature · **Priority:** P1 · **Size:** S · **Dependencies:** None

## Summary
"Place report →" is the main affordance when a reader clicks a county inside a
dataset, a set or the map, and it navigates to `/place`, losing the dataset or
set the reader was working in. Nick: confirm first — "Place report will take
you to the data comparison tool for ___ County, ___, and you will lose
progress here. Continue?" — and the report itself reads as out of date.

## Requirements
- [ ] One shared confirm (`LeaveForPlaceReport.vue`, a small modal or inline
      confirm in the Go/Show/Write grammar) used by the three sites:
      `CountyRail.vue` (public map and the pane), `SetCountyDrawer.vue` (set
      page), `CountyModal.vue`. Copy: "Place report opens the data comparison
      tool for **<County>, <ST>**. You will leave this page; unsaved changes
      here are lost. **Continue** · Stay". Enter confirms, Escape stays,
      focus returns to the control.
- [ ] Continue navigates with `from=<current fullPath>&fromTitle=<page
      title>` so the place report's back strip returns to exactly where the
      reader was (the public map's rail already carries `from`; the set
      drawer and the modal do not).
- [ ] The place report page (`PlaceView.vue`) shows the back strip when
      `from` is present ("← Back to <title>").
- [ ] "Out of date": when the report's cached result for the county is older
      than 7 days, the header says "Checked <date> · Run again" with Run again
      prominent; the staleness rule and copy live in one place.
- [ ] A ⌘/Ctrl-click (new tab) on the link bypasses the confirm — nothing is
      lost in a new tab.

## Acceptance Criteria
**Given** a county rail open on a dataset page, **when** the reader presses
Place report, **then** a confirm names the county and state and nothing has
navigated; **when** they press Continue, **then** `/place?geoid=…&from=…`
opens and its back strip returns to the dataset page with its tab and query.
**Given** the set page's county drawer, **when** Continue is pressed, **then**
the report is scoped to the set (existing `&set=`) and the back strip returns
to the set's Counties tab.
**Given** a cached report older than 7 days, **then** the header says when it
was checked and offers Run again.

## Files
- new `src/components/LeaveForPlaceReport.vue` (+ spec); `CountyRail.vue`,
  `SetCountyDrawer.vue`, `CountyModal.vue`, `MapPane.vue` (`placeHref` →
  also pass the county label), `src/views/PlaceView.vue` (back strip,
  staleness line), their specs.

## Out of scope
Changing what the place report checks (it runs sources on demand and ignores
held layers — a separate ticket).

---

# [BUG] RF-4 · The chat keeps the thread

**Type:** Bug · **Priority:** P0 · **Size:** M · **Dependencies:** None

## Summary
Transcript, 2026-12-19: "which counties have the best infrastructure?" → the
assistant ranked by broadband alone and OFFERED a combined index. "lets see the
combined index" → it reset the map to the public BLO Livability Index. "no i
meant, the combined index of the broadband and grid" → it invented a measure
id (`internal-broadband-county~pct_locations_100_20`), failed, then combined
two layers. Nick: the prompt may be too confusing, or too many tools and
datasets in context; the model should consider what the person means and ask
when unsure.

## Requirements
- [ ] **Offers bind.** New rule in `buildChatSystemPrompt`: when the reader's
      message accepts or refers to something the assistant offered in its
      previous turn ("yes", "let's see it", "the combined index", "do that"),
      it means that thing. Do it; never substitute a library object that
      shares a word with it. The previous assistant turn is in the history;
      the rule should say to re-read it.
- [ ] **Ask when two readings differ.** New rule: when a request could mean
      two different things in this library (a word that names both a public
      layer and a held one; "index" in a conversation about specific layers
      vs the BLO Livability Index), and the conversation does not settle it,
      say the two in one sentence and ask which — one question, then act.
      Never ask when one reading is clearly what the conversation has been
      about.
- [ ] **Never invent an id.** `get_layer` on an unknown `<slug>~<column>` id
      answers with the dataset's actual measure ids and names ("broadband-county
      has: ~pct_locations_25_3 …"); an unknown `internal-<slug>` answers with
      the three nearest held ids. The prompt says ids come from list_layers or
      a tool result, never from a column name the model remembers.
- [ ] **A smaller layer context.** `renderInternalLayersContext` lists each
      DATASET once (its own layer line) with "+N measures: id, id, …" on the
      same line (ids only), and roll-ups folded into their parent's line as
      "by county: ~count, ~per_10k"; point/line/state layers one line each. It
      names `list_layers(topic=…)` as the way to see the rest. Target: under
      half the current line count for the live mirror; report before/after
      chars.
- [ ] **Eval cases** (`server/eval/chat/cases/`): (a) offer → "lets see the
      combined index" → expects `build_index`/`set_query_state` over the two
      offered layers and forbids `set_query_state` to the public index; (b)
      "no i meant the combined index of broadband and grid" after a wrong
      turn → expects the two held ids and forbids any `~` id not in the
      manifest; (c) an ambiguous "show me the index" with no prior context →
      expects a one-sentence clarifying question and no map write.

## Acceptance Criteria
**Given** the assistant offered a combined index in its last turn, **when**
the reader says "lets see the combined index", **then** it builds or draws
that index over the layers it named and does not reset the map.
**Given** `get_layer('internal-broadband-county~pct_locations_100_20')`,
**then** the error lists broadband-county's real measure ids.
**Given** the live mirror, **then** the layer context is under half its
current lines and every dataset still appears once with its measure ids.

## Files
- `server/src/services/chatLoop.ts` (two rules; `isFollowUp` already reuses
  excerpts — leave it), `server/src/services/mcpTools.ts` (`noSuchLayer` →
  suggestions), `server/src/prompt/internalLayersContext.ts` (+ test),
  `server/eval/chat/cases/*.json`, `server/src/services/chatLoop.test.ts`,
  `server/src/services/mcpTools.test.ts`.

## Definition of Done
- [ ] Server `npx tsc --noEmit -p .`; the four suites; the full server suite
      once (known failure: eval/chat/harness timing).
- [ ] `npm run eval:chat` is Nick's to run; report the cases added.
