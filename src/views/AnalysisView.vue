<script setup lang="ts">
/**
 * The analysis page (P6-4): the tools, and what has been run with them.
 *
 * Two halves, in that order, because the page answers two questions a
 * researcher arrives with — "what can I do here?" and "what did we already
 * find out?".
 *
 * **The tools** are four cards with a one-line description and a Start.
 * Two of them are pages of their own (`/place`, `/compare`). The other two
 * are not pages at all, so each links to the nearest real door:
 *
 *  - *Explore a dataset* is a tab on an entry, not a route, so it opens the
 *    datasets browser narrowed to the tables we actually hold — pick one and
 *    its Data tab is the explorer. The card says so, rather than leaving the
 *    reader on a list wondering.
 *  - *Show on map* opens a pane on THIS page (P9-12), listing every layer we
 *    can draw with all of them off, and turns whatever the reader switches on
 *    into a working set. It used to navigate to `/`, which meant the
 *    combination somebody built was lost to this page the moment they built
 *    it. The link to `/` survives as the narrow-window fallback.
 *
 * **Recent analyses** merges the two places an analysis is kept — saved views
 * (catalog documents) and cached place reports (the server's index) — into
 * one list, newest first, each opening in a single press. See `lib/analyses`.
 *
 * P7-1 puts **working sets** between the two, because that is where they sit
 * in the work: a set is what an analysis runs *against*, so it belongs above
 * the record of what has been run and below the tools that run it. Each set
 * shows how far its sourcing has got and the views that present it — several
 * is the normal case, which is the whole reason a set and a view are two
 * objects.
 *
 * The **promote** control lives here and nowhere else. A curated set comes
 * into being because somebody decided an ad-hoc view matters, never because a
 * migration guessed from a layer list (spec §F.1), so it is a deliberate
 * press with a name attached.
 *
 * P7-5 adds the first of spec §F.5's tool cards that **operate on a working
 * set rather than on the whole library**: *Measure proximity* and, since P7-8,
 * *Create a combined ranking*. Each sits on the
 * set's own row because that is what it is scoped to — a set is what an
 * analysis runs against — and what it writes is a derived column on that set,
 * which the map pane and the data table both then show without a second
 * computation (P7-2). The four cards above it still operate on the library.
 */
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import ExploreMapPane from '@/components/ExploreMapPane.vue'
import YourWork from '@/components/YourWork.vue'
import { recentAnalyses, type Analysis } from '@/lib/analyses'
import { fetchPlaceReports, type PlaceReportRow } from '@/lib/placeReport'
import { fetchViews, type SavedViewSummary } from '@/lib/views'
import { relativeTime } from '@/lib/kb'
import { fetchCatalog, type CatalogEntry } from '@/lib/libraryCatalog'
import {
  setWorkspaceHref,
  fetchWorkingSets,
  compositeLine,
  compositeServedLine,
  compositeTermLine,
  indexableLayersOf,
  measurableLayersOf,
  exceptionParts,
  holdsLine,
  promoteViewToWorkingSet,
  proximityLine,
  proximityServedLine,
  runComposite,
  runProximity,
  workingSetDatasetsHref,
  workingSetHref,
  workingSetPlaceHref,
  workingSetProgress,
  // DP-B3: a draft belongs in Your work and not in the team's list, and the
  // team's list says who owns each set and when it last moved.
  ownerLine,
  statusOf,
  type CompositeRun,
  type CompositeTerm,
  type ProximityRun,
  type WorkingSetRow,
  type WorkingSetSummary,
} from '@/lib/workingSets'
import { friendlyError } from '@/lib/errors'
// The public registry's static half — names, units and declared directions for
// the county layers an index can weigh. Type and data only: this page mounts no
// map, so nothing of the drawing pipeline comes with it.
import { LAYER_REGISTRY } from '@/config/layerRegistry'

interface Tool {
  id: string
  name: string
  description: string
  href: string
  /**
   * P9-13: the label on the control, naming where it goes.
   *
   * Every one of these used to read "Start" — four identical labels on four
   * different behaviours, two landing on a tool, one on a filtered list and
   * one opening a pane in place. The `hint` line under each card existed to
   * compensate, which is the tell that the label was doing no work.
   *
   * P11-7: required now. Every tool in this list can be started, because the
   * ones that could not are no longer in it — `needsSet` and `opensPane`
   * went with them.
   */
  start: string
}

/**
 * The tools that run over the WHOLE library (P11-7).
 *
 * This list had six entries, three of which could not be started — they need
 * a working set, and said so in their own copy. P9-14 added them so a reader
 * would know they exist, which was right; making them cards was not, because
 * a card you cannot press is an advertisement. They are a sentence under the
 * set list now, and they work on the set page where they always did.
 *
 * "Show on map" also left: it is how a working set gets MADE, so it sits with
 * the sets rather than here.
 */
const LIBRARY_TOOLS: Tool[] = [
  {
    id: 'place',
    name: 'Place report',
    description: 'One address or county, and every source in our archive or pointed at that covers it.',
    href: '/place',
    start: 'Run a place report',
  },
  {
    id: 'compare',
    name: 'Compare',
    description: 'A handful of candidate counties side by side, across the layers that matter.',
    href: '/compare',
    start: 'Open the comparison',
  },
  {
    id: 'explore',
    name: 'Explore a dataset',
    description: 'Filter, sort and summarise a table in our archive, with the county context beside it.',
    href: '/datasets?readiness=held',
    start: 'Browse our archive',
  },
]

/** How many rows "recent" means. Long enough to be a memory, short enough to
 *  read without scrolling past the tools. */
const RECENT_LIMIT = 12

/** P9-12: whether the in-page map is open. */
const exploring = ref(false)

const views = ref<SavedViewSummary[]>([])
const reports = ref<PlaceReportRow[]>([])
/** DP-B3: the rows carry their standing now, so this list can leave the
 *  caller's own drafts to Your work above it. */
const sets = ref<WorkingSetRow[]>([])
const entries = ref<CatalogEntry[]>([])
const loading = ref(true)

/** P7-1: the promote control's state. One name, one view, one press. */
const promoteFrom = ref('')
const promoteName = ref('')
const promoting = ref(false)
const promoteError = ref('')
const promoted = ref('')

/**
 * The views that present no set.
 *
 * These are the promotable ones, and they are **ad-hoc, not legacy** — saving
 * the map after exploring is a reasonable thing to do and must not require
 * naming a dataset collection first. Most views are here permanently and that
 * is fine; the control is for the one that turns out to matter.
 */
const adHocViews = computed(() => views.value.filter(view => !view.workingSet))

/**
 * Each PUBLISHED set with the sentence that says how far its sourcing has got
 * (DP-B3).
 *
 * Drafts are left out because they are one person's and that person has a
 * section of their own above this one — a draft in both lists would be the
 * same row twice, and a draft in this one would read as the team's.
 *
 * A row with no `status` at all is a published set: the list route has
 * returned published sets since P7-1, and reading a missing field as "draft"
 * would hide the team's library behind a label it never asked for.
 */
const setRows = computed(() =>
  sets.value
    .filter(set => statusOf(set) !== 'draft')
    .map(set => ({
      set,
      holds: holdsLine(set),
      who: ownerLine(set),
      exceptions: exceptionParts(workingSetProgress(set, entries.value)).join(' · '),
    })),
)

/**
 * UX audit 2026-11-27: a set is ONE line until you open it. Three sets took
 * three screens of purpose, framings, actions and refusals; the name and what
 * it holds is what a reader scans, and the rest is one press away. Per visit,
 * not in the URL — and a row with a form open stays open.
 */
const openSets = ref(new Set<string>())
function isOpen(slug: string): boolean {
  return openSets.value.has(slug) || indexFor.value === slug || proximityFor.value === slug
}
function toggleSet(slug: string): void {
  const next = new Set(openSets.value)
  if (next.has(slug)) next.delete(slug)
  else next.add(slug)
  openSets.value = next
}

const analyses = computed<Analysis[]>(() => recentAnalyses(views.value, reports.value, RECENT_LIMIT))

/**
 * Each half loads on its own. A library with no place reports yet — or a
 * bucket that is briefly unhappy — must still show the saved views, and the
 * other way round: neither half is worth an error page over.
 */
async function load(): Promise<void> {
  loading.value = true
  const [savedViews, savedReports, savedSets, catalog] = await Promise.allSettled([
    fetchViews(),
    fetchPlaceReports(RECENT_LIMIT),
    fetchWorkingSets(),
    // Cached app-wide (P5-89), so this usually costs no request at all. It is
    // what turns a set's member list into "9 of 11 held".
    fetchCatalog({ archived: true }),
  ])
  views.value = savedViews.status === 'fulfilled' ? savedViews.value : []
  reports.value = savedReports.status === 'fulfilled' ? savedReports.value : []
  sets.value = savedSets.status === 'fulfilled' ? savedSets.value : []
  entries.value = catalog.status === 'fulfilled' ? catalog.value : []
  loading.value = false
}

onMounted(load)

/**
 * "Make a working set from this view" (spec §F.1).
 *
 * What it takes from the view is the layers the view draws — and, for a table
 * view or an internal point layer, the dataset underneath. Everything else a
 * view stores is framing. The set it makes is therefore a **starting point**,
 * which the confirmation says out loud rather than implying the set is
 * finished: the next step is adding the sources that make it an analysis.
 */
async function promote(): Promise<void> {
  if (!promoteFrom.value || promoting.value) return
  promoting.value = true
  promoteError.value = ''
  promoted.value = ''
  try {
    const made = await promoteViewToWorkingSet(promoteFrom.value, {
      ...(promoteName.value.trim() ? { name: promoteName.value.trim() } : {}),
    })
    promoted.value = made.slug
    promoteFrom.value = ''
    promoteName.value = ''
    await load()
  } catch (err: unknown) {
    promoteError.value = friendlyError(err, 'The working set could not be made. Try again in a moment.')
  } finally {
    promoting.value = false
  }
}

/**
 * P7-5: *Measure proximity* — the first analysis scoped to a set (spec §F.5).
 *
 * One form, reused by whichever set's row is open, because two sets are never
 * being measured at once and a form per row would be a form per row.
 */
const proximityFor = ref('')
const proximityTo = ref('')
/** A string OR a number: `v-model` on an `<input type="number">` casts what
 *  was typed, so this holds `''` before anybody types and `5` after. Read
 *  through `Number()` rather than trimmed — a `.trim()` here threw a
 *  TypeError the moment a radius was entered, which the spec caught. */
const proximityWithin = ref<string | number>('')
const measuring = ref(false)
const proximityError = ref('')
const proximityRun = ref<ProximityRun | null>(null)

/** The layers a set can actually be measured against — point and line only,
 *  read off the catalog this page already loaded. A county layer holds values
 *  rather than features, so it is not offered. */
function measurableLayers(set: WorkingSetSummary) {
  return measurableLayersOf(set, entries.value)
}

function openProximity(set: WorkingSetSummary): void {
  const open = proximityFor.value === set.slug
  proximityFor.value = open ? '' : set.slug
  proximityTo.value = open ? '' : (measurableLayers(set)[0]?.id ?? '')
  proximityWithin.value = ''
  proximityError.value = ''
  proximityRun.value = null
}

async function measure(): Promise<void> {
  if (!proximityFor.value || !proximityTo.value || measuring.value) return
  measuring.value = true
  proximityError.value = ''
  proximityRun.value = null
  try {
    const within = Number(proximityWithin.value)
    proximityRun.value = await runProximity(proximityFor.value, {
      to: proximityTo.value,
      ...(Number.isFinite(within) && within > 0 ? { within } : {}),
    })
    // The set's derived count changed, so the row under the form is stale.
    await load()
  } catch (err: unknown) {
    // The ceiling's refusal names the local batch pass, so it is shown as
    // written rather than replaced with "something went wrong".
    proximityError.value = friendlyError(err, 'The measurement could not be run. Try again in a moment.')
  } finally {
    measuring.value = false
  }
}

/**
 * P7-8: *Create a combined ranking* — spec §F.5's second set-scoped tool card,
 * and §F.3's whole feature.
 *
 * P9-6a renamed it from "Build an index" (Nick, 2026-10-08). "Build" and
 * "index" together read like a commitment — a thing you had better get right
 * first time — when what this actually is is the start of an experiment whose
 * weights are draggable the moment it exists. The word "index" stays in
 * parentheses because it is what the result is called everywhere else.
 *
 * One form, reused by whichever set's row is open, the same way the proximity
 * form is: two sets are never being indexed at once.
 *
 * The formula is a row per county layer the set names, because that is the
 * list the server will accept and an option that can only ever be refused is
 * not an option. **The direction is pre-filled from the layer's declared one
 * and is a visible control**, which is a different thing from the server
 * defaulting it: what a person leaves in that box is what gets saved, so the
 * stored formula never depends on a manifest field somebody can later edit.
 */
const indexFor = ref('')
const indexName = ref('')
/** Layer id → whether it is in the formula, how much it counts, which end is
 *  good. Keyed by layer so toggling one off and on again keeps its weight. */
const indexTerms = ref<Record<string, { on: boolean; weight: number; direction: 'higher_better' | 'lower_better' }>>({})
const indexing = ref(false)
const indexError = ref('')
const indexRun = ref<CompositeRun | null>(null)

/** The layers an index can weigh: county layers only — internal ones off the
 *  catalog this page already loaded, public ones off the static registry. */
/**
 * What this set cannot do yet, and why (P9-3's rule, P12-1's placement).
 *
 * Both halves used to be `<span>`s inside the action row, which made the one
 * thing a reader could NOT press the largest text in it. They are one quiet
 * line under the row now. Said as plain sentences rather than as
 * "Verb — needs X": the verb is not a control here, and writing it like one
 * is what made them read as broken links.
 */
function unavailableIn(set: WorkingSetSummary): string[] {
  const out: string[] = []
  if (measurableLayers(set).length && !set.sites) {
    out.push('Measuring proximity needs an anchor table — the rows to measure from.')
  }
  if (indexableLayers(set).length < 2) {
    out.push('A combined ranking needs two or more county layers to weigh against each other.')
  }
  return out
}

function indexableLayers(set: WorkingSetSummary) {
  return indexableLayersOf(set, entries.value, LAYER_REGISTRY)
}

/** The formula as the server takes it, in the order the rows are shown; the
 *  server stores it canonically, so this order is only what was typed. */
const indexFormula = computed<CompositeTerm[]>(() =>
  Object.entries(indexTerms.value)
    .filter(([, term]) => term.on && term.weight > 0)
    .map(([layer, term]) => ({ layer, weight: term.weight, direction: term.direction })),
)

/** Names for the result's term lines, so a reader sees "Black poverty rate"
 *  and not `poverty_by_race`. */
const indexNames = computed<Record<string, string>>(() => {
  const set = sets.value.find(s => s.slug === indexFor.value)
  if (!set) return {}
  return Object.fromEntries(indexableLayers(set).map(layer => [layer.id, layer.name]))
})

function openIndex(set: WorkingSetSummary): void {
  const open = indexFor.value === set.slug
  indexFor.value = open ? '' : set.slug
  indexName.value = ''
  indexError.value = ''
  indexRun.value = null
  indexTerms.value = open
    ? {}
    : Object.fromEntries(
        // Nothing pre-selected: an index is a claim about what matters, and a
        // form that arrives with every layer ticked invites somebody to press
        // Build without having made it.
        indexableLayers(set).map(layer => [layer.id, { on: false, weight: 5, direction: layer.direction }]),
      )
}

async function buildIndex(): Promise<void> {
  if (!indexFor.value || indexFormula.value.length < 2 || !indexName.value.trim() || indexing.value) return
  indexing.value = true
  indexError.value = ''
  indexRun.value = null
  try {
    indexRun.value = await runComposite(indexFor.value, {
      label: indexName.value.trim(),
      terms: indexFormula.value,
    })
    // The set's derived count changed, so the row under the form is stale.
    await load()
  } catch (err: unknown) {
    // The ceiling's refusal names the local batch pass, and a flat layer's
    // names the layer — both are shown as written rather than replaced with
    // "something went wrong".
    indexError.value = friendlyError(err, 'The index could not be built. Try again in a moment.')
  } finally {
    indexing.value = false
  }
}

/**
 * "who · when", or just when.
 *
 * P6-27: this line used to print `analysis.by || 'someone'`, which invented a
 * person. Nine of eleven rows read "someone · Sep 15" — not because nobody
 * ran them, but because the index's rebuild was overwriting the name the live
 * write had stored (fixed in `services/placeReportIndex.ts`). For the rows
 * already de-attributed the name is gone for good, and the honest way to say
 * so is to say nothing: a date with no name reads as a date, while "someone"
 * reads as a fact about a person.
 */
function whoAndWhen(analysis: Analysis): string {
  return [analysis.by, relativeTime(analysis.at)].filter(Boolean).join(' · ')
}
</script>

<template>
  <div class="analysis-view">
    <div class="analysis-panel">
      <header class="analysis-header">
        <h1>Analysis</h1>
        <p class="blo-type-body blo-type-body--measure lede">The working sets you analyse against, and the tools that run over the whole
          library.</p>
      </header>

      <!-- DP-B3: YOUR work first. Everything made here starts as a draft and
           a draft has no catalog row, so before this section there was no
           list anywhere that could show a person their own unfinished work.
           It is first because it is theirs. -->
      <YourWork @changed="load" />

      <!-- P11-7: then the team's SETS.
           This page opened with six tool cards and put the sets below them —
           but five of the six need a set and said so in their own copy
           ("Inside a working set — open one below"). The page led with things
           you could not use yet, on an object you had not chosen. -->
      <section class="sets" data-testid="working-sets">
        <h2 class="blo-type-section section-head">Published sets</h2>
        <p class="blo-type-body blo-type-body--measure section-lede">
          A named set of datasets and the sites they bear on, published for the team. A place report run inside one
          asks that set's sources and no others.
        </p>

        <!-- P11-7: P9-14 made these three their own cards so a reader would
             know they exist. They cannot be STARTED from here — every one of
             them needs a set — so they are a line naming what a set opens
             into, and the sets are directly below it. -->
        <p class="blo-type-body blo-type-body--measure set-inside" data-testid="set-inside">
          Open a set to weigh an index differently, look at how a layer covers the country, or find an
          address in its data.
        </p>

        <p v-if="loading" class="state-note" data-testid="sets-loading">Looking for published sets…</p>
        <p v-else-if="setRows.length === 0" class="state-note empty" data-testid="sets-empty">
          No published sets yet. Save a view you keep coming back to, then make a working set from it.
        </p>
        <ul v-else class="set-list">
          <li v-for="row in setRows" :key="row.set.slug" class="set-row" :class="{ open: isOpen(row.set.slug) }" data-testid="set-row">
            <div class="row-title-line">
              <!-- A Show control: it changes this screen and nothing stored. -->
              <button
                type="button"
                class="set-toggle"
                :aria-expanded="isOpen(row.set.slug)"
                :aria-controls="`set-details-${row.set.slug}`"
                :aria-label="`${isOpen(row.set.slug) ? 'Hide' : 'Show'} details for ${row.set.name}`"
                data-testid="set-toggle"
                @click="toggleSet(row.set.slug)"
              >
                <span class="set-caret" aria-hidden="true">▸</span>
              </button>
              <RouterLink :to="setWorkspaceHref(row.set.slug)" class="blo-type-item row-title" data-testid="set-title">
                {{ row.set.name }}
              </RouterLink>
              <span class="badge kind-set" data-testid="set-progress">{{ row.holds }}</span>
              <!-- DP-B3: whose set this is and when it last moved. On the
                   collapsed line because "is anybody still working on this?"
                   is part of scanning a team's list, not a detail. -->
              <span v-if="row.who" class="blo-type-meta set-who" data-testid="set-who">{{ row.who }}</span>
            </div>
            <div v-if="isOpen(row.set.slug)" :id="`set-details-${row.set.slug}`" class="set-details" data-testid="set-details">
            <p v-if="row.exceptions" class="blo-type-meta set-exceptions" data-testid="set-exceptions">{{ row.exceptions }}</p>
            <p v-if="row.set.purpose" class="blo-type-body blo-type-body--measure row-line" data-testid="set-purpose">{{ row.set.purpose }}</p>
            <!-- P11-2: saved framings of the set, when somebody kept one. No
                 longer the way IN — the title is — so a set with none says
                 nothing rather than announcing an absence as a dead end. -->
            <p v-if="row.set.views.length" class="blo-type-meta set-views" data-testid="set-views">
              <template v-if="row.set.views.length">
                <span class="set-views-label">{{ row.set.views.length === 1 ? 'Saved framing' : 'Saved framings' }}:</span>
                <RouterLink
                  v-for="view in row.set.views"
                  :key="view.slug"
                  :to="`/views/${view.slug}`"
                  class="set-view-link"
                  data-testid="set-view-link"
                >
                  {{ view.name }}
                </RouterLink>
              </template>
            </p>
            <!-- P12-1: a ROW of controls, not a sentence. The middots were
                 what let two links, a button and a refusal read as one
                 paragraph — and the refusal was the largest text in it. -->
            <p class="blo-actions set-actions">
              <RouterLink
                :to="workingSetPlaceHref(row.set.slug)"
                class="blo-type-action"
                data-testid="set-place"
              >Place report</RouterLink>
              <RouterLink
                :to="workingSetDatasetsHref(row.set.slug)"
                class="blo-type-action"
                data-testid="set-datasets"
              >Its datasets</RouterLink>
              <!-- P7-5, spec §F.5: a tool that operates on THIS set. It needs
                   both halves of the question — rows to measure FROM and a
                   feature layer to measure TO. -->
              <button
                v-if="measurableLayers(row.set).length && row.set.sites"
                type="button"
                class="blo-act"
                data-testid="set-proximity"
                @click="openProximity(row.set)"
              >
                {{ proximityFor === row.set.slug ? 'Close' : 'Measure proximity' }}
              </button>
              <!-- P7-8, spec §F.5: over ONE layer an index is that layer
                   rescaled, which the server refuses. -->
              <button
                v-if="indexableLayers(row.set).length >= 2"
                type="button"
                class="blo-act"
                data-testid="set-index"
                @click="openIndex(row.set)"
              >
                {{ indexFor === row.set.slug ? 'Close' : 'Create a combined ranking' }}
              </button>
            </p>

            <!-- P9-3's rule holds — a gated capability says WHY rather than
                 vanishing — but P12-1 moves it out of the action row and into
                 the quietest type on the page. It was a 13.8px span wedged
                 between two 13px links: the one thing you could not press was
                 the largest thing in the row. -->
            <p
              v-if="unavailableIn(row.set).length"
              class="blo-type-unavailable set-unavailable"
              data-testid="set-unavailable"
            >{{ unavailableIn(row.set).join(' ') }}</p>

            <form
              v-if="indexFor === row.set.slug"
              class="proximity"
              data-testid="index-form"
              @submit.prevent="buildIndex"
            >
              <p class="proximity-lede">
                One score per county over this set's layers, so they can be ranked together — written onto the set
                as a column the map and the table both read, and drawn as a layer of its own. Nothing here is
                final: the weights can be dragged around afterwards on the set's map, and every version you like
                can be kept beside this one.
              </p>
              <div class="proximity-row">
                <label class="proximity-label" :for="`index-name-${row.set.slug}`">Call it</label>
                <input
                  :id="`index-name-${row.set.slug}`"
                  v-model="indexName"
                  class="index-name"
                  type="text"
                  maxlength="120"
                  placeholder="Political efficacy"
                  data-testid="index-name"
                />
              </div>
              <ul class="index-terms">
                <li v-for="layer in indexableLayers(row.set)" :key="layer.id" class="index-term" data-testid="index-term">
                  <label class="index-term-on">
                    <input
                      v-model="indexTerms[layer.id].on"
                      type="checkbox"
                      :data-testid="`index-on-${layer.id}`"
                    />
                    <span class="index-term-name">{{ layer.name }}</span>
                  </label>
                  <template v-if="indexTerms[layer.id].on">
                    <label class="proximity-label" :for="`index-w-${row.set.slug}-${layer.id}`">counts</label>
                    <input
                      :id="`index-w-${row.set.slug}-${layer.id}`"
                      v-model.number="indexTerms[layer.id].weight"
                      class="index-weight"
                      type="number"
                      min="1"
                      max="100"
                      step="1"
                      :data-testid="`index-weight-${layer.id}`"
                    />
                    <!-- Pre-filled from what the layer declares, and left
                         editable: what a person leaves here is what gets
                         saved, so the stored formula never depends on a
                         manifest field somebody can edit later. -->
                    <select
                      v-model="indexTerms[layer.id].direction"
                      class="blo-select"
                      :aria-label="`Which end of ${layer.name} is better`"
                      :data-testid="`index-direction-${layer.id}`"
                    >
                      <option value="higher_better">higher is better</option>
                      <option value="lower_better">lower is better</option>
                    </select>
                  </template>
                </li>
              </ul>
              <div class="proximity-row">
                <button
                  type="submit"
                  class="blo-act blo-act--write blo-act--lg"
                  :disabled="indexFormula.length < 2 || !indexName.trim() || indexing"
                  data-testid="index-submit"
                >
                  {{ indexing ? 'Creating…' : 'Create' }}
                </button>
                <span class="index-hint" data-testid="index-hint">
                  {{
                    indexFormula.length < 2
                      ? 'Pick at least two layers — over one layer an index is that layer rescaled.'
                      : `${indexFormula.length} layers. Weights are relative, so 6 and 4 is the same index as 3 and 2.`
                  }}
                </span>
              </div>

              <div v-if="indexRun" class="proximity-result" data-testid="index-result">
                <p class="proximity-done" :data-served="indexRun.served">
                  <span data-testid="index-served">{{ compositeServedLine(indexRun) }}</span>
                  <span class="proximity-counts" data-testid="index-counts">{{ compositeLine(indexRun) }}</span>
                </p>
                <!-- What each layer's 0 and 100 meant. An index whose scales
                     are unstated is a number nobody can check, and `method`
                     is one line where this is the whole record. -->
                <ul class="proximity-columns">
                  <li v-for="scale in indexRun.scales" :key="scale.layer" data-testid="index-scale">
                    {{ compositeTermLine(scale, indexNames[scale.layer]) }}
                  </li>
                </ul>
                <p class="proximity-where" data-testid="index-layer">
                  It draws as its own county layer, <code>{{ indexRun.layerId }}</code
                  >.
                </p>
                <p v-if="row.set.views.length" class="proximity-where">
                  Open it on
                  <RouterLink
                    v-for="view in row.set.views"
                    :key="view.slug"
                    :to="`/views/${view.slug}`"
                    class="set-view-link"
                    >{{ view.name }}</RouterLink
                  >
                </p>
                <p v-else class="proximity-where" data-testid="index-no-views">
                  Save a view of this set to see the column on a map or in a table.
                </p>
              </div>
              <p v-if="indexError" class="promote-note error" data-testid="index-error">{{ indexError }}</p>
            </form>

            <form
              v-if="proximityFor === row.set.slug"
              class="proximity"
              data-testid="proximity-form"
              @submit.prevent="measure"
            >
              <p class="proximity-lede">
                For each of <strong>{{ row.set.sites }}</strong>'s rows, the distance to the nearest feature — written
                onto this set as a column the map and the table both read.
              </p>
              <div class="proximity-row">
                <label class="proximity-label" :for="`prox-to-${row.set.slug}`">Measure to</label>
                <select :id="`prox-to-${row.set.slug}`" v-model="proximityTo" class="blo-select" data-testid="proximity-to">
                  <option v-for="layer in measurableLayers(row.set)" :key="layer.id" :value="layer.id">
                    {{ layer.name }}
                  </option>
                </select>
                <label class="proximity-label" :for="`prox-within-${row.set.slug}`">and count within</label>
                <input
                  :id="`prox-within-${row.set.slug}`"
                  v-model="proximityWithin"
                  class="proximity-within"
                  type="number"
                  min="0.1"
                  max="500"
                  step="0.5"
                  placeholder="miles"
                  data-testid="proximity-within"
                />
                <button type="submit" class="blo-act blo-act--write blo-act--lg" :disabled="!proximityTo || measuring" data-testid="proximity-submit">
                  {{ measuring ? 'Measuring…' : 'Measure' }}
                </button>
              </div>

              <div v-if="proximityRun" class="proximity-result" data-testid="proximity-result">
                <p class="proximity-done" :data-served="proximityRun.served">
                  <!-- P7-6: three outcomes, not two. "Nothing recomputed" is
                       the feature and is said; "measured AGAIN, because the
                       sites table changed" is the one a reader must not read
                       as a first run, since the number just moved. -->
                  <span data-testid="proximity-served">{{ proximityServedLine(proximityRun) }}</span>
                  <span class="proximity-counts" data-testid="proximity-counts">{{ proximityLine(proximityRun) }}</span>
                </p>
                <ul class="proximity-columns">
                  <li v-for="column in proximityRun.columns" :key="column.id" data-testid="proximity-column">
                    {{ column.label }} — {{ column.counties }}
                    {{ column.counties === 1 ? 'county' : 'counties' }}
                  </li>
                </ul>
                <p v-if="row.set.views.length" class="proximity-where">
                  Open it on
                  <RouterLink
                    v-for="view in row.set.views"
                    :key="view.slug"
                    :to="`/views/${view.slug}`"
                    class="set-view-link"
                    >{{ view.name }}</RouterLink
                  >
                </p>
                <p v-else class="proximity-where" data-testid="proximity-no-views">
                  Save a view of this set to see the column on a map or in a table.
                </p>
              </div>
              <p v-if="proximityError" class="promote-note error" data-testid="proximity-error">{{ proximityError }}</p>
            </form>
            </div>
          </li>
        </ul>

        <!-- The promote action. Deliberate, named, and only ever offered for a
             view that presents no set — there is no backfill and will not be
             one (spec §F.1). -->
        <form v-if="adHocViews.length" class="promote" data-testid="promote-form" @submit.prevent="promote">
          <label class="promote-label" for="promote-view">Make a working set from a saved view</label>
          <div class="promote-row">
            <select id="promote-view" v-model="promoteFrom" class="blo-select promote-select" data-testid="promote-view">
              <option value="">Choose a view…</option>
              <option v-for="view in adHocViews" :key="view.slug" :value="view.slug">{{ view.name }}</option>
            </select>
            <input
              v-model="promoteName"
              class="promote-name"
              type="text"
              placeholder="Name it (or keep the view's name)"
              data-testid="promote-name"
            />
            <button type="submit" class="blo-act blo-act--write blo-act--lg" :disabled="!promoteFrom || promoting" data-testid="promote-submit">
              {{ promoting ? 'Making…' : 'Make a working set' }}
            </button>
          </div>
          <p v-if="promoted" class="promote-note" data-testid="promote-done">
            Made from the view's layers — add the sources that bear on it to finish it.
            <RouterLink :to="workingSetDatasetsHref(promoted)">Add datasets</RouterLink>
          </p>
          <p v-if="promoteError" class="promote-note error" data-testid="promote-error">{{ promoteError }}</p>
        </form>

        <!-- P9-12/P11-7: the other way a set comes into being — turn layers
             on, keep the combination. It opens in place, because what a
             reader switches on is the thing worth keeping and navigating away
             loses it. Here rather than in the tool strip because making a set
             is a thing you do to this list, not a tool over the library. -->
        <p class="sets-new">
          <button
            type="button"
            class="blo-act blo-act--write blo-act--lg"
            data-testid="tool-start"
            :aria-expanded="exploring"
            @click="exploring = !exploring"
          >
            {{ exploring ? 'Close the map' : 'New working set' }}
          </button>
          <span class="blo-type-meta sets-new-why" data-testid="sets-new-why">Draw any of our layers together, and keep
            the combination. It is saved as a draft only you can see, until you publish it.</span>
        </p>
        <ExploreMapPane v-if="exploring" @close="exploring = false" />
      </section>

      <!-- P11-7: the three that genuinely run over the whole library. The
           three that need a set are not cards any more — they are on the set
           page, named in one line under the list above, because a card you
           cannot start is not a tool, it is an advertisement. -->
      <section class="tools" data-testid="library-tools">
        <h2 class="blo-type-section section-head">Across the whole library</h2>
        <ul class="tool-cards" data-testid="tool-cards">
          <li
            v-for="tool in LIBRARY_TOOLS"
            :key="tool.id"
            class="tool-card"
            :data-tool="tool.id"
            data-testid="tool-card"
          >
            <h3 class="blo-type-item tool-name">{{ tool.name }}</h3>
            <p class="blo-type-body tool-description">{{ tool.description }}</p>
            <RouterLink :to="tool.href" class="blo-act blo-act--lg tool-start" data-testid="tool-start">{{
              tool.start
            }}</RouterLink>
          </li>
        </ul>
      </section>

      <section class="recent">
        <h2 class="blo-type-section section-head">Recent analyses</h2>
        <p v-if="loading" class="state-note" data-testid="analyses-loading">Looking for what has been run…</p>
        <p v-else-if="analyses.length === 0" class="state-note empty" data-testid="analyses-empty">
          Nothing has been run yet. Run a place report or save a view and it will appear here.
        </p>
        <ul v-else class="analysis-list">
          <li v-for="analysis in analyses" :key="analysis.key">
            <component
              :is="analysis.href ? 'RouterLink' : 'div'"
              :to="analysis.href || undefined"
              class="analysis-row"
              data-testid="analysis-row"
            >
              <div class="row-title-line">
                <span class="row-title">{{ analysis.title }}</span>
                <span class="badge" :class="`kind-${analysis.kind}`" data-testid="analysis-kind">{{ analysis.kindLabel }}</span>
              </div>
              <div class="row-meta-line">
                <span v-if="analysis.line" class="row-line" data-testid="analysis-line">{{ analysis.line }}</span>
                <span v-if="whoAndWhen(analysis)" class="row-who" data-testid="analysis-who">{{ whoAndWhen(analysis) }}</span>
              </div>
            </component>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

<style scoped>
.analysis-view {
  flex-grow: 1;
  display: flex;
  justify-content: center;
  padding: 32px 20px 60px;
  background-color: var(--blo-cream);
  /* P5-60, the page-overflow fix — see DatasetsView for the long version. */
  min-width: 0;
}

.analysis-panel {
  width: 100%;
  max-width: 820px;
  min-width: 0;
}

.analysis-header h1 {
  margin: 0 0 6px;
  font-family: var(--blo-font-display);
  font-size: 1.7rem;
  font-weight: 500;
  color: var(--blo-ink);
}

.lede {
  margin: 0 0 18px;
}

.tool-cards {
  list-style: none;
  margin: 0 0 28px;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

/* --- Working sets (P7-1) -------------------------------------------------- */

/* DP-B3: Your work sits above the team's list with the same gap between the
   two that every other pair of sections on this page has. */
.your-work {
  margin-bottom: 28px;
}

.sets {
  margin-bottom: 28px;
}

/* Whose set, and when it last moved. Quiet: it is context on a line a reader
   is scanning for a name. */
.set-who {
  color: var(--blo-stone);
}

.section-lede {
  margin: 0 0 10px;
}

.set-list {
  list-style: none;
  margin: 0 0 14px;
  padding: 0;
}

.set-row {
  padding: 6px 0;
  border-top: 1px solid var(--blo-cream-divider);
}

/* The disclosure. A quiet control: the caret turns, nothing else changes. */
.set-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: none;
  color: var(--blo-stone);
  cursor: pointer;
}

.set-toggle:hover {
  color: var(--blo-ink);
  background: rgba(17, 17, 17, 0.05);
}

.set-caret {
  display: inline-block;
  font-size: 11px;
  transition: transform 120ms ease;
}

.set-row.open .set-caret {
  transform: rotate(90deg);
}

/* Everything that is not the name: indented under it, so the open row reads
   as a row with its details, not as a second row. */
.set-details {
  padding: 2px 0 6px 32px;
}

.set-exceptions {
  margin: 0 0 4px;
}

/* P12-1: `.blo-type-item` owns size, weight and colour. What is left is the
   one thing a link needs here — the title is the set's name, so it carries
   no underline until it is hovered. */
.set-row .row-title {
  text-decoration: none;
}

.set-row .row-title:hover {
  text-decoration: underline;
}

.badge.kind-set {
  font-variant-numeric: tabular-nums;
}

.set-views {
  margin: 4px 0 0;
}

.set-actions {
  margin: 8px 0 0;
}

/* P12-1: the quiet line under the row. */
.set-unavailable {
  margin: 5px 0 0;
}

.set-views-label {
  margin-right: 4px;
}

.set-view-link:not(:last-child)::after {
  content: ',';
  color: var(--blo-stone);
}

/* A saved framing is a link to a framing, so it is an action — not the
   bordered panel it briefly became when the rule it shared a selector with
   was removed out from under it. */
.set-view-link {
  font-size: var(--blo-text-meta);
  font-weight: 500;
  color: var(--blo-green-deep);
  text-decoration: none;
  border-bottom: 1px solid color-mix(in srgb, var(--blo-green-deep) 32%, transparent);
}

.set-view-link:hover {
  border-bottom-color: var(--blo-green-deep);
}

.set-view-link:not(:last-child) {
  margin-right: 10px;
}

.promote {
  padding: 10px 12px;
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider);
  border-radius: 6px;
}

.promote-label {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
  color: var(--blo-ink);
}

.promote-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* Layout only. `.promote-name` is a text input and keeps its own look; the
   select beside it takes `.blo-select`, which is the same look by design. */
.promote-select,
.promote-name {
  flex: 1 1 180px;
  min-width: 0;
}

.promote-name {
  padding: 6px 8px;
  font-family: inherit;
  font-size: 13px;
  color: var(--blo-ink);
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider);
  border-radius: 6px;
}

.promote-note {
  margin: 8px 0 0;
  font-size: 13px;
  color: var(--blo-stone);
}

.promote-note.error {
  color: #9b2c2c;
}

.tool-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 16px;
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider);
  border-radius: var(--blo-radius-panel);
  min-width: 0;
}

.tool-name {
  margin: 0;
}

.tool-description {
  margin: 0;
}


/* P9-14: the reason, in the place the control would have been. Quiet: it is
   an explanation, not a refusal to be argued with. */
.tool-needs {
  align-self: flex-start;
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--blo-stone);
}

/* P9-15: bordered, not filled. This goes somewhere; it does not DO anything,
   and a solid fill outranking every write in the product was the single
   clearest thing the coherence review found. `.blo-act .blo-act--lg` carries
   the look; what stays here is only this card's layout. */
.tool-start {
  align-self: flex-start;
  margin-top: 8px;
  text-decoration: none;
}

/* P11-7: what a set opens into, where the three un-startable cards were. */
.set-inside {
  margin: 0 0 14px;
}

.sets-new {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  margin: 16px 0 0;
}



/* P12-1: `.blo-type-section` owns the type. A section heading is an eyebrow
   now, so the rule under it would cut it off from what it heads — space does
   that job, and more of it above than below. */
.section-head {
  margin: 26px 0 10px;
}

.state-note {
  font-size: 14px;
  color: var(--blo-stone);
}

.analysis-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.analysis-row {
  display: block;
  padding: 12px 14px;
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider);
  border-radius: var(--blo-radius-panel);
  text-decoration: none;
  color: inherit;
  transition: box-shadow 120ms ease;
}

a.analysis-row:hover {
  box-shadow: var(--blo-shadow-panel);
}

.row-title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

/* `.blo-type-item` owns the type. */
.row-title {
  text-decoration: none;
}

.row-meta-line {
  margin-top: 6px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13px;
  color: var(--blo-stone);
}

.badge {
  padding: 1px 8px;
  font-size: 12px;
  border-radius: 999px;
  border: 1px solid var(--blo-cream-divider);
  color: var(--blo-stone);
  background: rgba(17, 17, 17, 0.03);
  font-weight: 600;
}

.badge.kind-place {
  color: #7a4f01;
  border-color: #ffe082;
  background: #fff8e1;
}

.badge.kind-compare {
  color: #00695c;
  border-color: #80cbc4;
  background: #e0f2f1;
}

.badge.kind-map {
  color: #0d47a1;
  border-color: #90caf9;
  background: #e3f2fd;
}

.badge.kind-table {
  color: #4a3b76;
  border-color: #c5b8e6;
  background: #f1edfb;
}

.row-who {
  font-size: var(--blo-text-meta);
  color: var(--blo-stone);
}

.row-line {
  margin: 2px 0 0;
}

/* --- Phone (P5-60) ---------------------------------------------------------
   One card per row, a thumb-sized Start, and nothing that can widen the page. */
@media (max-width: 640px) {
  /* The disclosure is a thumb target on a phone (P5-60 floor). */
  .set-toggle {
    width: 44px;
    height: 44px;
  }

  .set-details {
    padding-left: 0;
  }

  .analysis-view {
    padding: 20px 12px 40px;
  }

  .analysis-view,
  .analysis-panel,
  .analysis-header {
    min-width: 0;
    max-width: 100%;
  }

  .analysis-header h1 {
    font-size: clamp(20px, 6.5vw, 1.7rem);
  }

  .tool-cards {
    grid-template-columns: minmax(0, 1fr);
  }

  .tool-start {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    font-size: 14px;
  }

  .lede,
  .state-note,
  .tool-description,
  .row-meta-line,
  .row-line,
  .row-who {
    font-size: 14px;
  }

  .badge {
    font-size: 13px;
  }
}

/* P7-5: the proximity tool on a set's row. */


.proximity {
  margin: 10px 0 0;
  padding: 12px 14px;
  border: 1px solid rgba(0, 0, 0, 0.1);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.6);
}
.proximity-lede {
  margin: 0 0 10px;
  font-size: 13px;
  line-height: 1.45;
  color: #4a4a44;
}
.proximity-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.proximity-label {
  font-size: 13px;
  color: #4a4a44;
}
.index-name {
  flex: 1 1 14rem;
  min-width: 0;
  padding: 0.3rem 0.5rem;
  font: inherit;
  border: 1px solid var(--blo-border, #d5d8dd);
  border-radius: 4px;
}

.index-terms {
  margin: 0.5rem 0 0.25rem;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.index-term {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}

.index-term-on {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  min-width: 14rem;
  cursor: pointer;
}

.index-term-name {
  font-weight: 500;
}

.index-weight {
  width: 4.5rem;
  padding: 0.25rem 0.4rem;
  font: inherit;
  border: 1px solid var(--blo-border, #d5d8dd);
  border-radius: 4px;
}


.index-hint {
  font-size: var(--blo-text-meta);
  color: var(--blo-muted, #5a6472);
}

.proximity-within {
  width: 92px;
  padding: 6px 8px;
  font: inherit;
  font-size: 13px;
  border: 1px solid rgba(0, 0, 0, 0.18);
  border-radius: 6px;
}
.proximity-result {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
}
.proximity-done {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: #2f6b4f;
}
/* The counts, not the sentence: P7-6 put a second span in this paragraph, and
   a bare `span` selector would strip the headline's own emphasis. The leading
   space is explicit because Vue condenses the whitespace-only text node
   between two elements, which ran "recomputed." into "9 of 11 rows". */
.proximity-counts {
  font-weight: 400;
  color: #4a4a44;
}
.proximity-counts::before {
  content: ' ';
  white-space: pre;
}
.proximity-columns {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: 13px;
  color: #4a4a44;
}
.proximity-where {
  margin: 8px 0 0;
  font-size: 13px;
  color: #4a4a44;
}
</style>