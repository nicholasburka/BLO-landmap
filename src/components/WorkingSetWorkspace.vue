<script setup lang="ts">
/**
 * Two interfaces over one working set (P7-2, spec §F.1).
 *
 * Nick (2026-10-03): a working set *"can be mapped or explored in terms of data
 * (two interfaces to the same compound data object)"*. P7-1 built the object;
 * this is the surface, and the whole design is in which half owns what:
 *
 *  - **The working set is the data** — its members, its anchor, and the derived
 *    columns P7-5 computes onto it. Loaded ONCE, here.
 *  - **The set is also the framing now** (P11-1/P11-2) — this component takes
 *    a SET SLUG and reads everything off the set, which is the other way round
 *    from how it started. It used to take a `SavedView` and find the set on
 *    it, and that indirection was the bug: a set with no view had no way to
 *    be opened at all, and the Explore flow made sets with no view. A set
 *    still may carry views; they are saved framings of it, not the way in.
 *  - **The interface is neither.** It is a query key, so switching is a
 *    `router.replace` on the path you are already on: nothing navigates,
 *    nothing unmounts that holds data, and nothing is fetched twice. A deep
 *    link to either interface opens there.
 *
 * **The data half is kept mounted behind `v-show`, deliberately.** The map
 * draws the subset the table is showing (`query.only`, P6-10), so the rows have
 * to survive a switch — tear the table down and the map would have to ask the
 * server for the same rows again to know what it is drawing, which is exactly
 * the duplication this ticket exists to remove. The map pane is the other way
 * round (`v-if`, as `useMapPane` requires): a reader who never opens it never
 * downloads a county file, and a hidden WebGL context is never left running.
 *
 * **Neither interface computes anything.** `fetchWorkingSetColumns` is called
 * once; the table sorts those values and the map reports them over the counties
 * it is drawing, from the same `Map`s. That is what makes a number in a story
 * citable: there is one of it.
 *
 * Reuses rather than rebuilds, as the ticket asks. The data half is
 * `DatasetView` — the explorer, with its search, filters, sort, summaries and
 * CSV — pointed at the set's anchor by a prop. The map half is P6-14's
 * `useShowOnMap` + `MapPane`, which is six lines. `MapCanvas` is untouched.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import DatasetView, { type DatasetHostMap } from '@/views/DatasetView.vue'
import MapPane from '@/components/MapPane.vue'
import { MAX_DEEP_LINK_FIT, MAX_ORIGIN_TITLE_LENGTH, type MapFocus } from '@/lib/mapDeepLinks'
import type { MapFitRequest } from '@/components/MapCanvas.vue'
import SetCountyTable, { type SetColumnControls } from '@/components/SetCountyTable.vue'
import SetDatasetList from '@/components/SetDatasetList.vue'
import SetLifecycleControls from '@/components/SetLifecycleControls.vue'
import SetLayerList from '@/components/SetLayerList.vue'
import SetPlaces from '@/components/SetPlaces.vue'
import PlaceToggle from '@/components/PlaceToggle.vue'
import PlaceUndo from '@/components/PlaceUndo.vue'
import MarkedKey from '@/components/MarkedKey.vue'
import LensLegend from '@/components/LensLegend.vue'
import IndexCompareCard from '@/components/IndexCompareCard.vue'
import LayerAnalysisCard from '@/components/LayerAnalysisCard.vue'
import IndexWeightEditor from '@/components/IndexWeightEditor.vue'
import { useSetPlaces } from '@/composables/useSetPlaces'
import { useShowOnMap } from '@/composables/useShowOnMap'
import { useAuth } from '@/composables/useAuth'
import { LAYER_REGISTRY } from '@/config/layerRegistry'
import { isTopic } from '@/config/taxonomy'
import { contextCell } from '@/lib/countyJoin'
import { getCountyByGeoId, initCountyLookup } from '@/lib/countyLookup'
import { PLACE_HOME } from '@/lib/selections'
import { compareUrl } from '@/lib/compare'
import { compareIndices, shiftLineOf } from '@/lib/indexCompare'
import { isInternalLayerId } from '@/lib/internalLayers'
import { defaultRollupOf } from '@/lib/rollupMeasures'
import { computeScores, rawLayerValues } from '@/composables/usePersonalizedScore'
import { friendlyError } from '@/lib/errors'
import { clearIndexDraft, readIndexDraft, writeIndexDraft } from '@/lib/indexDraft'
import { invalidateInternalManifest } from '@/lib/internalLayers'
import { DEFAULT_SET_TAB, SET_OPEN_KEY, SET_TAB_KEY, parseSetTab, type SetTab } from '@/lib/views'
import {
  calculatedPhrase,
  columnsHeading,
  derivedFreshnessBadge,
  derivedFreshnessLine,
  derivedRange,
  derivedRangeLine,
  derivedTableColumns,
  fetchWorkingSet,
  fetchWorkingSetColumns,
  renameWorkingSetColumn,
  removeWorkingSetColumn,
  rerunDerivedColumn,
  runComposite,
  workingSetDatasetsHref,
  workingSetHref,
  workingSetPlaceHref,
  type CompositeTerm,
  type DerivedColumn,
  type WeightTerm,
  // DP-B2: the detail carries its standing, and — for its owner — a draft's
  // share link. `WorkingSetDetail` on its own is the set's members; this is
  // that plus what can be DONE to it.
  type WorkingSetDetailRow,
  holdsLine,
  // DP-D1: who may hold the table as a dataset — the same owner-or-admin rule
  // the lifecycle controls draw their verbs from.
  mayManageSet,
  setWorkspaceHref,
  statusOf,
  type HeldDataset,
} from '@/lib/workingSets'
import type { ScoringQueryLayer } from '@/types/mapTypes'
import { MAP_CONFIG } from '@/config/constants'
import { NO_DATA_SENTENCE } from '@/lib/noData'
import { scoredLayerIdsOf } from '@/composables/useMapState'

const props = defineProps<{
  /** The working set this is. Everything else is read off it. */
  slug: string
}>()

const route = useRoute()
const router = useRouter()

/** How long after the last slider change the draft is written (P9-6a). The
 *  same pause `PageEditor` leaves before autosaving page text. */
const AUTOSAVE_MS = 500

const set = ref<WorkingSetDetailRow | null>(null)
const columns = ref<DerivedColumn[]>([])
/** Columns the set names that could not be opened — said out loud rather than
 *  folded away, because it is a thing to go and fix (P6-23). */
const unreadable = ref<string[]>([])
const loading = ref(true)
const error = ref('')
const setGone = ref(false)

// --- Which interface -------------------------------------------------------

/** PP-A4: the counties the set holds. Up here because the tab counts them and
 *  "Only marked places" filters two other tabs by them. */
const setPlaces = useSetPlaces(set)
const { places, name: placesName, others: otherSelections, error: placesError, removed: placeRemoved } = setPlaces

/** The tabs, in the order a reader meets them: what it looks like, what it
 *  says, which counties it is about, what it is made of. */
const tabs = computed<{ id: SetTab; label: string }[]>(() => [
  { id: 'map', label: 'Map' },
  { id: 'counties', label: 'Counties' },
  { id: 'places', label: places.value.length ? `Marked places ${places.value.length.toLocaleString()}` : 'Marked places' },
  { id: 'datasets', label: 'Datasets' },
])

const iface = computed<SetTab>(() => parseSetTab(route.query[SET_TAB_KEY]))

/**
 * Switch tab (P11-4).
 *
 * **`push`, not `replace`.** It was `replace` with the reasoning that two
 * interfaces over one object are not a navigation — sound for two tabs, and
 * it cost the reader the Back button: Back from the Data tab left the
 * workspace entirely rather than returning to the map. With three tabs and a
 * dataset to drill into, Back has to walk them.
 *
 * Every other query key is untouched, so the explorer's filters survive a
 * look at the map and come back with it.
 */
function show(next: SetTab): void {
  if (next === iface.value) return
  const query: Record<string, string | string[] | null> = { ...route.query } as Record<
    string,
    string | string[] | null
  >
  if (next === DEFAULT_SET_TAB) delete query[SET_TAB_KEY]
  else query[SET_TAB_KEY] = next
  void router.push({ query })
}

// --- The data half ---------------------------------------------------------

/**
 * Which table the data interface shows.
 *
 * The set's anchor — the held dataset the set is *about* — then its first held
 * member, so a set with no anchor still gets a table to explore.
 *
 * A saved TABLE view's own dataset used to win here. P11-2 drops that: the
 * workspace no longer arrives through a view, and the preference was already
 * noted as agreeing with the anchor in practice, because the promote action
 * puts a table view's dataset into the set it makes.
 */
const anchor = computed(() => {
  if (set.value?.sites) return set.value.sites
  return set.value?.members.find(member => member.kind === 'dataset')?.slug ?? ''
})

/** The set's derived columns as joined table columns. ONE conversion, shared:
 *  the table's prop and the map's readout below read these same `Map`s. */
const joined = computed(() => derivedTableColumns(columns.value))

/** What the table is showing, lifted out of it (P7-2's `shown` emit) so the
 *  map can draw this subset without asking for the rows again. */
const shown = ref<{ geoIds: string[]; rows: number; total: number; loading: boolean }>({
  geoIds: [],
  rows: 0,
  total: 0,
  loading: true,
})

/**
 * Whether the table has settled at least once.
 *
 * A ONE-WAY latch, and both halves of that matter. It has to be set before the
 * map opens, because an empty `only` means "the whole layer" — opening sooner
 * would paint all 3,142 counties and snap to the subset a moment later, and
 * the repaint lands in the middle of the Mapbox style load. And it must never
 * go back, or every filter would tear the canvas down and build it again.
 */
const subsetSettled = ref(false)

function onShown(payload: { geoIds: string[]; rows: number; total: number; loading: boolean }): void {
  shown.value = payload
  if (!payload.loading) subsetSettled.value = true
}

// --- PP-A4: "Only marked places" ----------------------------------------------------

const onlyPlaces = ref(false)

/** On, and with something to narrow to: an emptied list filters nothing,
 *  since an empty `only` means the whole layer. */
const placesFilter = computed(() => onlyPlaces.value && places.value.length > 0)

/** The counties the map draws as the answer. The places win over an open
 *  dataset's rows: they are what the reader asked for by name. */
const drawnOnly = computed(() => (placesFilter.value ? places.value : shown.value.geoIds))

const placesPhrase = computed(() => {
  const n = places.value.length
  return `the ${n === 1 ? '' : `${n.toLocaleString()} `}marked ${n === 1 ? 'place' : 'places'}`
})

/** Which of the set's datasets is open inside the Datasets tab (P11-6), or
 *  '' when the tab is showing its list. */
const openDataset = computed(() => {
  const raw = route.query[SET_OPEN_KEY]
  const slug = Array.isArray(raw) ? raw[0] : raw
  return typeof slug === 'string' ? slug : ''
})

/**
 * Closing a dataset puts the map back on the whole layer.
 *
 * Without this the subset outlives the table that produced it: close the
 * explorer and the map keeps drawing the rows it last filtered to, with
 * nothing on screen to say why only eighteen counties are painted.
 */
watch(openDataset, slug => {
  if (slug) return
  shown.value = { geoIds: [], rows: 0, total: 0, loading: false }
})

// --- The map half (P6-14, six lines of it) ---------------------------------

/**
 * P9-6a: the formula being tried out, or null.
 *
 * The weight editor is a sandbox and this is the sandbox's contents: a live
 * formula that exists only on this page until somebody names a version and
 * saves it. Held HERE rather than in the editor because the map has to draw it
 * and the autosave has to keep it — the editor owns the sliders, the page owns
 * what they currently mean.
 */
const previewTerms = ref<CompositeTerm[] | null>(null)

/** Which index's formula is open for editing, by column id. '' is none. */
const editing = ref('')

/** The preview as the canvas takes it. Null whenever there is nothing to
 *  preview, which is the state every page but this one is always in. */
const previewQuery = computed<ScoringQueryLayer[] | null>(() => {
  const terms = previewTerms.value
  if (!terms || !terms.length) return null
  return terms.map(term => ({ layerId: term.layer, weight: term.weight, direction: term.direction }))
})

/**
 * P7-8: the derived index the map is drawing instead of the set's own layers,
 * or `''` for the set's layers.
 *
 * It has to be *instead of*, not *as well as*. The pane hands every layer it
 * names to the Lens at equal weight, so a set with three layers is already
 * painting a three-way composite of them — adding a saved index as a fourth
 * term would dilute the very thing somebody asked to look at, and the
 * choropleth would no longer be the number the column says it is. So drawing
 * an index is a switch, and the control says which state it is in.
 */
const drawnIndex = ref('')

/** The layers the SET names: it is the data, and what to draw is a question
 *  about the data. The view contributes the framing around them. */
const drawsLayers = computed(
  () => (set.value?.layers.length ?? 0) > 0 || !!drawnIndex.value || !!previewQuery.value,
)

/**
 * What the map is drawing, in one list — and it is a list of ONE thing at a
 * time by design.
 *
 * A preview beats a drawn index beats the set's own layers, because each of
 * those is a different claim about what the choropleth means and two of them
 * at once is two choropleths arguing. P9-6a's rule: dragging a weight replaces
 * the saved index on the map, and the layer list below says that it has.
 */
const drawnLayerIds = computed(() => {
  const preview = previewQuery.value
  if (preview) return preview.map(term => term.layerId)
  if (drawnIndex.value) return [drawnIndex.value]
  const framed = framingTerms.value
  if (framed) return framed.map(term => term.layerId)
  return set.value?.layers ?? []
})

/**
 * The set's own stored framing, as scoring terms (P11-1/P11-2).
 *
 * This is what the `framing` field is FOR: a set that has been weighed opens
 * on that weighting instead of on an unweighted average of everything it
 * names. Null when the set has never been framed — every set made before
 * P11-1 — and then the layers draw at equal weight exactly as they did.
 *
 * It sits below a preview and below a drawn index for the same reason those
 * two are ordered: each is a different claim about what the choropleth means,
 * and the more deliberate, more recent one wins.
 */
const framingTerms = computed<ScoringQueryLayer[] | null>(() => {
  const layers = set.value?.framing?.layers
  if (!layers?.length) return null
  return layers.map(term => ({
    layerId: term.layerId,
    weight: term.weight,
    ...(term.direction === 'higher_better' || term.direction === 'lower_better'
      ? { direction: term.direction }
      : {}),
  }))
})

/** The layers the set names, in its own order — what the list offers to
 *  toggle. A drawn index stands alone, the way it draws alone. */
const setLayerIds = computed(() => drawnLayerIds.value)

/**
 * MW-1: expanded, as `?map=full` on this page's own route.
 *
 * `replace`, not `push` — expanding is not a place you navigated to — and
 * every other query key (`interface`, `open`, the derived-column editor)
 * survives it, the same way `show()` above preserves everything but the tab.
 */
const mapRoute = {
  isFull: () => route.query.map === 'full',
  setFull: (full: boolean) => {
    const query: Record<string, string> = {}
    for (const [key, value] of Object.entries(route.query)) {
      if (key !== 'map' && typeof value === 'string') query[key] = value
    }
    if (full) query.map = 'full'
    void router.replace({ query })
  },
}

const map = useShowOnMap({
  layers: () => drawnLayerIds.value,
  // Equal weight unless a formula is being tried out, or the set carries one
  // of its own — the two cases a page here has an opinion about how much each
  // layer counts. A live preview beats the stored framing, the way it beats
  // everything else.
  weights: () => previewQuery.value ?? framingTerms.value,
  only: () => drawnOnly.value,
}, { route: mapRoute })

/**
 * MW-2: a record from the Datasets tab, waiting to be focused once the Map
 * tab's own `watch` below opens the pane.
 *
 * `map.open({ focus })` right here would race that watcher: switching tabs is
 * an async route change, and the watcher's own `map.open()` — fired once
 * `iface` catches up — runs AFTER this and would clear the focus it just set
 * (opening with no options means "show the layer", not "show me that row
 * again"). Stashing it here and reading it from inside the watcher is what
 * keeps the open and the focus the same call.
 */
const pendingFocus = ref<MapFocus | null>(null)

/** MW-2: a row's "Show on map", from whichever tab it was clicked on. */
function showOnMapFocused(focus: MapFocus | null): void {
  if (iface.value === 'map') {
    // Already here — nothing will re-run `map.open()`, so this is the one.
    map.open(focus ? { focus } : undefined)
    return
  }
  pendingFocus.value = focus
  show('map')
}

/** MW-2: handed to the embedded dataset explorer so its own "Show on map" —
 *  the toolbar button and the row drawer's — drives this pane instead of a
 *  second one. */
const datasetHostMap: DatasetHostMap = {
  canOpen: map.canOpen,
  open: options => showOnMapFocused(options?.focus ?? null),
}

/**
 * Draw one index on its own, or go back to the set's layers.
 *
 * Nothing is fetched here: the id came back on the column, the layer is in the
 * internal manifest, and `useShowOnMap` resolves it through exactly the path
 * every other internal county layer takes — which is why an index drawing
 * needed no new drawing code at all.
 */
function drawIndex(layerId: string): void {
  drawnIndex.value = drawnIndex.value === layerId ? '' : layerId
}

/**
 * A column dropping out from under the switch — a re-run that renamed it, a
 * set edited elsewhere — must not leave the map drawing a layer that is no
 * longer there.
 *
 * Scoped to a DERIVED column's own layer, which is `internal-<set>~<column>`
 * and nothing else. DP-A4 sends a raw layer column down this same switch
 * ("Draw on the map" on a layer's header), and that id does not answer to the
 * set's column list — clearing it on the next `reloadColumns()` would undraw a
 * layer nobody touched.
 */
watch(columns, list => {
  const derivedPrefix = `internal-${props.slug}~`
  if (
    drawnIndex.value.startsWith(derivedPrefix) &&
    !list.some(column => column.layerId === drawnIndex.value)
  ) {
    drawnIndex.value = ''
  }
  if (editing.value && !list.some(column => column.id === editing.value)) closeEditor()
})

// --- P9-6a: weighing an index differently ----------------------------------

/**
 * The formula the editor shows: the saved one, with whatever has been dragged
 * since laid over it.
 *
 * It has to be a COMPUTED rather than a one-shot seed, because the editor now
 * lives inside the map pane (where the thing it repaints is) and the pane is
 * `v-if`'d — so switching to the data interface and back unmounts and remounts
 * it. Reading the live formula means it comes back as it was left instead of
 * snapping to what is saved.
 *
 * The round trip this creates is harmless and the one trap in it is handled: a
 * term dragged to ZERO is absent from the live formula (zero means out), so
 * "absent while a formula is live" reads as 0 rather than falling back to the
 * saved weight and springing the slider back under the cursor.
 */
const editorBase = ref<CompositeTerm[]>([])

const editorTerms = computed<WeightTerm[]>(() => {
  const live = previewTerms.value
  return editorBase.value.map(row => {
    const term = live?.find(x => x.layer === row.layer)
    return {
      layer: row.layer,
      name: layerName(row.layer),
      weight: live ? (term ? term.weight : 0) : row.weight,
      direction: term ? term.direction : row.direction,
    }
  })
})

/** Shown when the sliders opened on an autosaved draft rather than on the
 *  saved formula, because weights nobody can account for are worse than none. */
const draftRestored = ref(false)

const savingIndex = ref(false)
const indexError = ref('')

/** P9-6c: the column whose editor is being opened. `openEditor` awaits the
 *  layer manifest so the rows can carry names instead of ids, and on a cold
 *  pane that is over a second — long enough to press the button twice and
 *  close what never opened, which is what happened in the audit. */
const openingEditor = ref('')

const editingColumn = computed(() => columns.value.find(column => column.id === editing.value) ?? null)

/**
 * What the drag just did, in counties (P9-6c).
 *
 * The canvas answers this badly through no fault of its own: dropping a whole
 * term out of an eleven-term index repaints about a tenth of the map at a
 * maximum channel delta of 20 out of 255 — a real change nobody can see. The
 * numbers are emphatic where the colours are not, and they are already here:
 * the live scores are in the scoring engine and the saved ones are on the
 * column, so this costs a rank sort and nothing else (§E).
 *
 * Ranks, not scores, because the live engine and the stored composite are not
 * on the same scale — and "how far did counties move" is a question about
 * order anyway.
 */
const previewShift = computed(() => {
  const base = editorBase.value
  const live = previewQuery.value
  if (!base.length || !live) return ''
  // The baseline is the SAVED formula run through this same engine — not the
  // stored column, which the server computed with its own normalisation and
  // missing-data rule. Comparing against that measured the gap between two
  // engines and read "half the counties moved 305 places" with nothing
  // changed. Here, identical weights give an identical ranking, as they must.
  const saved = scoresOf(
    base.map(term => ({ layerId: term.layer, weight: term.weight, direction: term.direction })),
  )
  const now = scoresOf(live)
  if (!Object.keys(saved).length || !Object.keys(now).length) return ''
  return shiftLineOf(compareIndices(saved, now))
})

/**
 * P9-7: the set's own layers, named, for the free analyses.
 *
 * The SET's layers rather than whatever is drawn: a reader asking how
 * contamination spreads out does not want the question to depend on which
 * checkbox is ticked.
 *
 * A county layer is offered as itself. A DRAWN layer is offered as its
 * per-county roll-up — `internal-<slug>~count`, which RU-1/RU-2 compute at
 * reindex and publish as a measure of the same dataset. The client used to
 * count the points itself (`countPointsByCounty`); RU-4 deleted that, because
 * a number in one browser is a number the assistant cannot see, cannot index
 * and cannot be asked about. The measure is the same number everywhere.
 *
 * A line layer is offered now too, which it was not: "how many lines are in
 * this county" was refused here because containment is the wrong test for a
 * corridor — and the server answers the right one (lines TOUCHING the county),
 * so the count is declared rather than guessed. Miles within the county is
 * RU-8.
 */
/**
 * Is this id a COUNTY layer — one an index can actually weigh?
 *
 * `!!LAYER_REGISTRY[id]` used to be the whole test, and it was right while
 * every registry definition was county-shaped. A shaded state layer is a
 * definition too now (Nick, 2026-12-08) and carries one number per state, so
 * the index builder refuses it by name — which makes counting it here the
 * exact defect the comment in `couldWeigh` was written about: a reader sent
 * to a control that will say no.
 */
function isCountyLayerId(layerId: string): boolean {
  const def = LAYER_REGISTRY[layerId]
  return !!def && def.geometry !== 'state'
}

const analysableLayers = computed(() => {
  const ids = set.value?.layers ?? []
  const county = ids
    .filter(isCountyLayerId)
    .map(id => ({ id, name: layerName(id), topic: topicForLayer(id) }))
  const held = new Set(county.map(choice => choice.id))
  const definitions = map.state.layers.internalDefinitions.value
  const rolled = map.state.layers.pointDefinitions.value
    .filter(def => ids.includes(def.id))
    .flatMap(def => {
      const rollup = defaultRollupOf(definitions, def.id)
      // A set may already name the measure itself, in which case it is
      // above and offering it twice would be two columns of one number.
      return rollup && !held.has(rollup.id)
        ? [{ id: rollup.id, name: rollup.name, topic: topicForLayer(rollup.id) }]
        : []
    })
  return [...county, ...rolled]
})

/**
 * DP-C1's subject for one layer id, from whichever manifest describes it.
 *
 * A held layer (and a roll-up, which inherits its parent's) carries `topic`
 * on the layer manifest; a public registry layer's `category` already speaks
 * the taxonomy's vocabulary (DP-C4). Null when nobody has filed it — the same
 * meaning the field has everywhere else. Read by the hold form, which says
 * what the new dataset will be filed under before it is written.
 */
function topicForLayer(layerId: string): string | null {
  const definition = map.state.layers.internalDefinitions.value.find(def => def.id === layerId)
  if (definition) return definition.topic ?? null
  const category = LAYER_REGISTRY[layerId]?.category ?? ''
  return isTopic(category) ? category : null
}

/**
 * RU-4: the measures this page reads, loaded.
 *
 * A roll-up is an ordinary county layer, so its numbers arrive the way every
 * other library layer's do — `ensureInternalLayerValues`, promise-cached,
 * once per session. It is a WATCHER and not a call inside `analysisValues`
 * because that getter runs inside two computeds, and a fetch started from
 * inside a computed is a reactive write during evaluation — which is how an
 * earlier draft of the analysis card hung the page.
 */
watch(
  analysableLayers,
  layers => {
    for (const layer of layers) {
      if (isInternalLayerId(layer.id)) void map.state.ensureInternalLayerValues(layer.id)
    }
  },
  { immediate: true },
)



/** Every county the map could draw, so coverage is measured against the
 *  country and not against the layer's own keys. */
const analysisUniverse = computed(() => {
  const ids = new Set<string>()
  for (const layer of analysableLayers.value) {
    for (const geoId of Object.keys(rawLayerValues(layer.id, map.state.scoringData))) ids.add(geoId)
  }
  return [...ids]
})

/**
 * One layer's numbers, for the table and the free analyses.
 *
 * RU-4: a roll-up is read exactly like every other county layer, because it
 * IS one. Nothing here counts anything, and a county that is absent from a
 * measure's values stays absent — blank, not zero. A county inside the
 * layer's coverage with none of the thing arrives from the server as a real
 * 0, which is a different fact and must read differently (Nick, 2026-12-09:
 * *"important that blank is not zero"*).
 *
 * `loading` is "the measure has not landed yet", which is not the same as
 * "this county has no number": the column shows `…` and fills in. The values
 * are requested by the watcher above, not from here.
 */
function analysisValues(layerId: string): {
  values: Record<string, number>
  note?: string
  loading?: boolean
} {
  if (isInternalLayerId(layerId)) {
    if (!map.state.layers.internalValues.value[layerId]) return { values: {}, loading: true }
    return { values: rawLayerValues(layerId, map.state.scoringData) }
  }
  const values = rawLayerValues(layerId, map.state.scoringData)
  return { values, loading: countyFile.value === 'loading' && !Object.keys(values).length }
}

/**
 * The public layers' numbers, for the tabs that read them without a map.
 *
 * They all live in one built file, which only the map used to ask for: a
 * direct link to the Counties tab said `—` ("nobody measured it") in every
 * public column until somebody had looked at the Map tab. The same loader and
 * the same store, promise-cached, so the map costs nothing more afterwards.
 * Only for a set that holds a public layer: the file is 3.6 MB.
 */
const countyFile = ref<'' | 'loading' | 'ready' | 'failed'>('')

async function loadCountyFile(): Promise<void> {
  countyFile.value = 'loading'
  try {
    await map.state.data.loadCountyData()
    countyFile.value = 'ready'
  } catch {
    countyFile.value = 'failed'
  }
}

watch(
  () =>
    (iface.value === 'counties' || iface.value === 'places') &&
    analysableLayers.value.some(layer => !isInternalLayerId(layer.id)),
  needed => {
    if (needed && !countyFile.value) void loadCountyFile()
  },
  { immediate: true },
)

/**
 * Which counties the map draws, for a layer that counts an absent county as 0.
 *
 * That reading stops at the drawn counties, and only the Map tab asked for the
 * outlines: opened straight on Counties, the table said nothing where the
 * saved index had scored a 0. Asked for only when a layer needs it, and shared
 * with the map (`fetchCountiesGeoJSON`), so the map costs nothing more after.
 */
watch(
  () => iface.value !== 'map' && analysableLayers.value.some(layer => LAYER_REGISTRY[layer.id]?.missing?.absent === 'zero'),
  needed => {
    if (needed && !map.state.data.countiesData.value) {
      map.state.data.loadCountiesGeoJSON().catch(() => {
        /* the absent counties stay blank, which is what they were */
      })
    }
  },
  { immediate: true },
)

/** One query, scored against the data this map already holds. */
function scoresOf(query: ScoringQueryLayer[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [geoId, county] of computeScores(query, map.state.scoringData, [])) {
    if (county.score !== null && !county.filteredOut) out[geoId] = county.score
  }
  return out
}

/**
 * A set that could carry an index but has none yet (P9-3's rule, P9-6a's
 * first question).
 *
 * It is NOT offered sliders. Equal weights over a set's candidate layers is a
 * real formula wearing the clothes of a neutral starting point, and a reader
 * cannot tell the difference. So there is exactly one way to make a first
 * formula — "Create a combined ranking" on the Analysis page — and this says where it is
 * rather than leaving a capability to be discovered. Said only when the set
 * could actually carry one: a reason a reader cannot act on is worse than
 * silence.
 */
const couldWeigh = computed(() => {
  if (columns.value.some(column => column.rerun?.type === 'composite')) return false
  // ONE source, because `registerInternalLayers` injects every internal COUNTY
  // layer into `LAYER_REGISTRY` as well. Counting the manifest and the registry
  // separately counted each of those twice, which told the redevelopment set —
  // one county layer and five point and line layers — that it had "layers that
  // could be ranked together", and sent the reader to a control that would
  // refuse them for having fewer than two. A point layer has features, not
  // values; nothing in the registry has features, so this is the whole test.
  const indexable = (set.value?.layers ?? []).filter(isCountyLayerId)
  return indexable.length >= 2
})

/** A layer id is not a thing to put beside a slider. Internal names come off
 *  the manifest the pane already loaded, public ones off the static registry,
 *  so naming a term costs no request. */
function layerName(layerId: string): string {
  const internal = map.state.layers.internalDefinitions.value.find(def => def.id === layerId)
  if (internal) return internal.name
  return LAYER_REGISTRY[layerId]?.name || layerId
}

/**
 * Open (or close) the weight editor on one index's formula.
 *
 * The terms come from the column's own stored formula — the same record a
 * re-run reads — so nothing is retyped and nothing is inferred from a layer
 * manifest that somebody may since have edited. A set with no index is not
 * offered this at all: equal weights over its candidate layers would be a real
 * formula presented as a neutral starting point, which it is not. That path is
 * "Create a combined ranking" on the Analysis page, so there is exactly one way
 * to make a first formula.
 *
 * Awaits the manifest before seeding, so the rows open with names rather than
 * with ids that fill in a moment later. It is cached and shared; when the pane
 * is already open this costs nothing.
 */
async function openEditor(column: DerivedColumn): Promise<void> {
  if (editing.value === column.id) {
    closeEditor()
    return
  }
  if (openingEditor.value || column.rerun?.type !== 'composite' || !set.value) return
  const saved = column.rerun.terms
  indexError.value = ''
  openingEditor.value = column.id
  try {
    await map.state.loadInternalLayers()
  } finally {
    openingEditor.value = ''
  }
  // A draft is only usable if it is still about this formula's layers; a set
  // edited since is a reason to start from what is saved.
  const draft = readIndexDraft(set.value.slug, column.id)
  const known = draft && draft.every(term => saved.some(row => row.layer === term.layer))
  // A draft worth announcing is one that still fits this formula's layers AND
  // actually differs from it. One left behind by a Reset is neither.
  const usable = known && draft && !sameFormula(draft, saved) ? draft : null
  if (draft && !usable) clearIndexDraft(set.value.slug, column.id)
  editorBase.value = saved.map(row => ({ ...row }))
  draftRestored.value = !!usable
  // A restored draft draws at once: sliders saying one thing while the map
  // shows another is the single worst state this feature could be in.
  previewTerms.value = usable
  editing.value = column.id
}

function closeEditor(): void {
  editing.value = ''
  editorBase.value = []
  previewTerms.value = null
  draftRestored.value = false
  indexError.value = ''
}

/**
 * Two formulas that would score every county identically.
 *
 * Used to keep a draft that merely *equals* the saved index from announcing
 * itself as unsaved work — `PageEditor`'s rule ("a draft identical to the saved
 * page is not a draft"), which this did not have until the real page showed
 * "These weights are an unsaved version from last time" above sliders sitting
 * on exactly the published weights. Order is not part of a formula, so both
 * sides are compared by layer.
 */
function sameFormula(a: readonly CompositeTerm[], b: readonly CompositeTerm[]): boolean {
  const live = a.filter(term => term.weight > 0)
  const saved = b.filter(term => term.weight > 0)
  if (live.length !== saved.length) return false
  return live.every(term => {
    const other = saved.find(x => x.layer === term.layer)
    return !!other && other.weight === term.weight && other.direction === term.direction
  })
}

/** The live formula, on every drag. Nothing is written to the set. */
function onScore(terms: ScoringQueryLayer[]): void {
  previewTerms.value = terms.map(term => ({
    layer: term.layerId,
    weight: term.weight,
    direction: term.direction === 'lower_better' ? 'lower_better' : 'higher_better',
  }))
}

/**
 * Autosave, so a formula somebody spent five minutes on does not die with a
 * clicked link (`PageEditor`'s answer to unfinished page text). Debounced:
 * dragging a slider fires a change per pixel and none of them is worth a
 * synchronous write.
 */
let autosave: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(autosave))
watch([previewTerms, editing], ([terms, columnId]) => {
  const slug = set.value?.slug
  if (!slug || !columnId) return
  clearTimeout(autosave)
  autosave = setTimeout(() => {
    // Dragging a weight back to where it started is not unsaved work.
    if (terms && terms.length && !sameFormula(terms, editorBase.value)) {
      writeIndexDraft(slug, columnId, terms)
    } else {
      clearIndexDraft(slug, columnId)
    }
  }, AUTOSAVE_MS)
})

/** Throw the restored draft away and go back to what the set holds. */
function discardDraft(): void {
  const column = editingColumn.value
  if (!set.value || column?.rerun?.type !== 'composite') return
  // The last drag may still have a write pending. Without this it lands after
  // the clear and the draft is back, which is how a discarded version comes
  // haunting the next time somebody opens the sliders.
  clearTimeout(autosave)
  clearIndexDraft(set.value.slug, column.id)
  editorBase.value = column.rerun.terms.map(row => ({ ...row }))
  draftRestored.value = false
  previewTerms.value = null
}

/**
 * Save the previewed formula as a new index on the set.
 *
 * A version, never an overwrite: no `id` is sent, so the set gains a column
 * and keeps the one it had — which is the whole point of being able to compare
 * two versions (`IndexCompareCard`). The columns are then read again rather
 * than patched in place, for the reason a re-run does the same: one source of
 * truth re-read beats several patched by hand. The new column becomes what the
 * map draws, because somebody who just saved a version is looking at it.
 */
async function saveIndex(input: { label: string; terms: WeightTerm[] }): Promise<void> {
  if (savingIndex.value || !set.value) return
  const columnId = editing.value
  savingIndex.value = true
  indexError.value = ''
  try {
    const run = await runComposite(set.value.slug, {
      label: input.label,
      terms: input.terms.map(term => ({
        layer: term.layer,
        weight: term.weight,
        direction: term.direction,
      })),
    })
    const stored = await fetchWorkingSetColumns(set.value.slug)
    columns.value = stored.columns
    unreadable.value = stored.unreadable
    // The saved index IS a new county layer, and the manifest in hand was
    // fetched before it existed — so the layer list called the thing the map
    // had just started drawing "not in the library any more".
    invalidateInternalManifest()
    await map.state.loadInternalLayers()
    // Same race as `discardDraft`, and worse here: a pending write landing
    // after the save would make the next visit announce an unsaved version of
    // a formula that is now saved.
    clearTimeout(autosave)
    clearIndexDraft(set.value.slug, columnId)
    closeEditor()
    if (run.layerId) drawnIndex.value = run.layerId
  } catch (err) {
    // A 413 is the on-demand ceiling and its sentence names the local batch
    // pass, so it is shown rather than reworded.
    indexError.value = friendlyError(err, 'That index could not be saved.')
  } finally {
    savingIndex.value = false
  }
}

/**
 * The pane follows the interface. Opening it is what loads the county files,
 * so a reader who stays on the table never pays for them; closing it on the
 * way out is what stops a hidden map holding a WebGL context.
 *
 * It waits for the table's first answer ONLY while a dataset is open.
 *
 * P11-6 broke the old rule, which was "wait for the table, because the data
 * half is mounted all along". It is not any more: the Datasets tab opens on a
 * LIST, and the explorer mounts only when a reader opens one of them. Waiting
 * on a table nobody opened left the map permanently un-drawn — the map tab of
 * every anchored set went blank, which is how this was caught.
 *
 * With nothing open there is no subset to wait for, and an empty `only` means
 * the whole layer, which is the right answer.
 */
const readyToDraw = computed(
  () => drawsLayers.value && (!openDataset.value || subsetSettled.value),
)

watch(
  [iface, readyToDraw],
  () => {
    if (iface.value === 'map' && readyToDraw.value) {
      // MW-2: a row's "Show on map" set this just before switching tabs; the
      // open it is waiting for is this one.
      const focus = pendingFocus.value
      pendingFocus.value = null
      map.open(focus ? { focus } : undefined)
    } else {
      map.close()
    }
  },
  { immediate: true },
)

/**
 * DP-A3: has the layer manifest arrived?
 *
 * `MapLayerState` carries no "loaded" flag, and the page that awaits the
 * manifest is the only thing that knows — so this is where the answer lives,
 * and `SetLayerList` is told rather than guessing. Without it an id the
 * manifest has not described yet is indistinguishable from one the library has
 * lost, which is why the ON THIS MAP list rendered
 * `internal-broadband-county — not in the library any more` seven times for
 * about five seconds on every load of this page.
 *
 * Gated on the pane being OPEN, not on mount: the manifest fetch belongs to
 * the map, and a reader who deep-links to the Counties tab should not pay for
 * one. `loadInternalLayers` is promise-cached and `useShowOnMap.sync()` has
 * usually already called it, so this costs a second `await` on a settled
 * promise.
 */
const manifestReady = ref(false)
watch(
  map.isOpen,
  async open => {
    if (!open || manifestReady.value) return
    try {
      await map.state.loadInternalLayers()
    } finally {
      // Either way the manifest is as arrived as it is going to get: a failed
      // load must not leave the list in a permanent loading state (it logs and
      // empties the definitions, and then "lost" is the honest word).
      manifestReady.value = true
    }
  },
  { immediate: true },
)

/** A county pressed on the map, so the readout can say what this column says
 *  about that one. Reset when the subset moves under it. */
const clickedGeoId = ref<string | null>(null)

/**
 * DP-A4: the county a row click asked the map to frame.
 *
 * Separate from `map.focus`, which is MW-2's *record* in a point layer — a row
 * of a dataset, named by its label. This is a county polygon, which the canvas
 * takes as `focusGeoId`, and the two are different gestures over different
 * geometry.
 */
const focusCounty = ref<string | null>(null)

// The filter frames the places itself, so an earlier "Show on map" is done with.
watch(onlyPlaces, on => {
  if (on) focusCounty.value = null
})

/**
 * What the map frames. The marked places, when they are the whole of it: clear
 * of the layer list over the bottom-left corner, and never so close that one
 * county fills the map with nothing around it to say where it is.
 */
/** Room for the layer list on the left, whatever the map is framing. */
const HOME_FRAME = { padding: { top: 16, right: 60, bottom: 16, left: 310 } }
const PLACES_FRAME = { padding: { top: 50, right: 70, bottom: 50, left: 320 }, maxZoom: 7 }

/**
 * Where "Show every county" goes back to: where the map was when the filter
 * went on, or, if it had not been open yet, the whole country. Held only until
 * something else asks to be framed or the map closes, so it is a way back and
 * never a standing instruction.
 */
const beforeFilter = ref<MapFitRequest | null>(null)
let heldView: MapFitRequest | null = null
watch(placesFilter, on => {
  if (on) {
    heldView = map.state.layers.viewport.value
    beforeFilter.value = null
  } else {
    beforeFilter.value = heldView ?? { bbox: MAP_CONFIG.HOME_BOUNDS, padding: HOME_FRAME.padding, maxZoom: MAP_CONFIG.DEFAULT_ZOOM }
  }
})
watch([map.isOpen, map.focus, focusCounty], ([open], [was]) => {
  if ((was && !open) || map.focus.value || focusCounty.value) beforeFilter.value = null
})
const paneFit = computed<MapFitRequest | null>(() =>
  placesFilter.value && !map.focus.value
    ? { geoIds: places.value, ...PLACES_FRAME }
    : beforeFilter.value ?? map.fit.value,
)

/**
 * How tall the map is: what the window has left below the heading, so the
 * whole of it and the panel over it are on screen without scrolling. Never so
 * short that it is not a map, nor taller than the country is wide.
 */
const MAP_HEIGHT = { min: 340, max: 860, below: 12 }
const mapHeight = ref(560)
const mapSection = ref<HTMLElement | null>(null)
const workspaceHead = ref<HTMLElement | null>(null)

function measureMap(): void {
  if (!mapSection.value || iface.value !== 'map') return
  const top = mapSection.value.getBoundingClientRect().top + window.scrollY
  const left = window.innerHeight - top - MAP_HEIGHT.below
  mapHeight.value = Math.round(Math.min(MAP_HEIGHT.max, Math.max(MAP_HEIGHT.min, left)))
}

const headSizes = new ResizeObserver(measureMap)
watch([workspaceHead, mapSection, iface], ([head]) => {
  headSizes.disconnect()
  if (head) headSizes.observe(head)
  measureMap()
}, { flush: 'post' })
onMounted(() => window.addEventListener('resize', measureMap))
onBeforeUnmount(() => {
  headSizes.disconnect()
  window.removeEventListener('resize', measureMap)
})

/** DP-A4: which layer the free analyses should open on, set by "Look at a
 *  layer" on that layer's own column header. */
const analysisFocus = ref('')
watch(
  () => drawnOnly.value.join(','),
  () => {
    clickedGeoId.value = null
  },
)

/**
 * The fidelity claim, said out loud.
 *
 * A filtered table hands the map its own rows, which is the one thing a URL
 * cannot say (P6-10). What it hands over is the page you are looking at, as
 * every "show on map" in this codebase does, so the note says which number is
 * which rather than letting the reader assume the map is drawing all 1,900
 * matches.
 */
const paneNote = computed(() => {
  if (placesFilter.value) return `Only ${placesPhrase.value}`
  const { geoIds, rows, total } = shown.value
  if (!geoIds.length) return 'Every county in these layers'
  const counties = `${geoIds.length.toLocaleString()} ${geoIds.length === 1 ? 'county' : 'counties'}`
  const from = `${rows.toLocaleString()} ${rows === 1 ? 'row' : 'rows'}`
  const matched = total > rows ? ` of ${total.toLocaleString()} matching` : ''
  return `${counties} from ${from}${matched}`
})

/**
 * The pane's title, when what is drawn IS one of the set's indexes: its name.
 * Read off the query the map is scoring, so unticking a layer or moving a
 * weight stops the claim. '' leaves the pane to name the layers.
 */
const paneTitle = computed(() => {
  const drawn = map.state.query.scoring.value.map(term => ({
    layer: term.layerId,
    weight: term.weight,
    direction: term.direction ?? 'higher_better',
  }))
  const index = columns.value.find(
    column => column.rerun?.type === 'composite' && sameFormula(drawn, column.rerun.terms),
  )
  if (index) return index.label
  return previewQuery.value && editingColumn.value ? `${editingColumn.value.label}, unsaved weights` : ''
})

/**
 * The MAP's reading of a derived column.
 *
 * The canvas draws registry layers, so a derived column is not something it can
 * paint without the layer pipeline. What the map can say honestly — and from
 * the same values the table is sorting — is the column's spread across the
 * counties it is actually drawing, and what it says about the one you pressed.
 */
const mapColumns = computed(() =>
  columns.value.map((column, index) => {
    const range = derivedRange(column, drawnOnly.value)
    const values = joined.value[index]?.values
    return {
      id: column.id,
      label: column.label,
      line: range ? derivedRangeLine(column, range) : 'No numbers for the counties on the map',
      here: clickedGeoId.value ? contextCell(values, clickedGeoId.value) : '',
      method: column.method,
      stored: column.storedAt,
      // P7-6: what this number's standing is, and whether it can be fixed from
      // here. A stale column keeps every value above and gains these.
      freshness: column.freshness,
      badge: derivedFreshnessBadge(column),
      provenance: derivedFreshnessLine(column),
      canRerun: !!column.rerun,
      // P7-8: a composite index IS a county layer, so it can be put on the
      // map. A measurement is not one — nothing in a proximity record says
      // which end of "miles away" is good — and `layerId` is `''` for it, so
      // no control is offered that cannot do what it says.
      layerId: column.layerId,
      drawing: !!column.layerId && drawnIndex.value === column.layerId,
      // P9-6a: a formula is editable, a measurement is not — there is nothing
      // in "miles to the nearest line" to weigh against anything.
      //
      // And only where the editor can actually appear. It lives in the map
      // pane, beside the choropleth it repaints, and the pane wants a desktop
      // — so on a narrower window this button opened nothing and relabelled
      // itself "Close the weights", which is a dead control wearing the
      // clothes of a working one. P9-3's rule: say why instead.
      isIndex: column.rerun?.type === 'composite',
      canWeigh: column.rerun?.type === 'composite' && map.canOpen.value,
      weighing: editing.value === column.id,
      opening: openingEditor.value === column.id,
      column,
    }
  }),
)

/**
 * The columns whose inputs have moved, or cannot be checked (P7-6).
 *
 * Counted into one line in the HEADER, which sits outside both interface
 * panes — so the caveat reaches a reader on the data interface too, where the
 * derived values are indistinguishable from county-context columns once they
 * are inside the explorer's table. "Stale must be visible, never silent"
 * cannot be half a feature that only holds on the map.
 */
const unsound = computed(() => columns.value.filter(c => c.freshness !== 'fresh'))

const unsoundLine = computed(() => {
  const stale = unsound.value.filter(c => c.freshness === 'stale')
  const unchecked = unsound.value.filter(c => c.freshness === 'unknown')
  const parts: string[] = []
  if (stale.length) {
    parts.push(
      `${calculatedPhrase(stale)} ${stale.length === 1 ? 'is' : 'are'} out of date: ` +
        `${stale.map(c => c.label).join(', ')}.`,
    )
  }
  if (unchecked.length) {
    parts.push(
      `${unchecked.length === 1 ? 'One column does' : `${unchecked.length} columns do`} not record what ` +
        `${unchecked.length === 1 ? 'it was' : 'they were'} measured from, so ` +
        `${unchecked.length === 1 ? 'it cannot' : 'they cannot'} be checked.`,
    )
  }
  // Named on the map interface, where each one also carries its own sentence
  // and its own re-run.
  if (stale.length) parts.push('The numbers still show. The Map tab says what changed.')
  return parts.join(' ')
})

// --- Re-running one (P7-6) -------------------------------------------------

const rerunning = ref('')
const rerunError = ref('')

// --- P10-5: changing a derived column --------------------------------------

/** The column whose removal is being confirmed, or ''. */
const removing = ref('')
/** The column a rename or a remove is in flight for, or ''. */
const busyColumn = ref('')
const columnError = ref('')

/**
 * Rename a column.
 *
 * A prompt rather than an inline field, deliberately: this is a rare edit on
 * a dense row that already carries five controls, and growing the row by a
 * text input for the once-in-a-while case would cost every reader who is not
 * doing it. If renaming becomes common, it earns the inline field then.
 */
async function startRename(id: string, current: string): Promise<void> {
  const next = window.prompt('What should this be called?', current)
  if (next === null) return
  const label = next.trim()
  if (!label || label === current) return
  columnError.value = ''
  busyColumn.value = id
  try {
    await renameWorkingSetColumn(props.slug, id, label)
    await reloadColumns()
  } catch (err) {
    columnError.value = friendlyError(err, 'That column could not be renamed.')
  } finally {
    busyColumn.value = ''
  }
}

async function removeColumn(id: string): Promise<void> {
  columnError.value = ''
  busyColumn.value = id
  try {
    await removeWorkingSetColumn(props.slug, id)
    // A drawn column that has just been deleted must not keep painting the
    // map — the watcher on `columns` handles that, and this is what feeds it.
    await reloadColumns()
    removing.value = ''
  } catch (err) {
    columnError.value = friendlyError(err, 'That column could not be removed.')
  } finally {
    busyColumn.value = ''
  }
}

/** Re-read the set's columns after an edit. One reader, so the map, the
 *  table and this strip cannot disagree about what exists. */
async function reloadColumns(): Promise<void> {
  const stored = await fetchWorkingSetColumns(props.slug)
  columns.value = stored.columns
  unreadable.value = stored.unreadable
}

/**
 * Measure a stale column again, from where it is read.
 *
 * The arguments come from the column's own stored record, so nothing is
 * retyped and nothing is guessed. On success the whole column set is read
 * again rather than patched in place: the run may have written two columns
 * (a distance and a count), and one source of truth re-read is simpler than
 * two patched by hand.
 */
async function rerun(column: DerivedColumn): Promise<void> {
  if (rerunning.value || !set.value) return
  rerunning.value = column.id
  rerunError.value = ''
  try {
    await rerunDerivedColumn(set.value.slug, column)
    const stored = await fetchWorkingSetColumns(set.value.slug)
    columns.value = stored.columns
    unreadable.value = stored.unreadable
  } catch (err) {
    // A 413 from the ceiling is the interesting case and its sentence names
    // the local batch pass, so it is shown rather than reworded.
    rerunError.value = friendlyError(err, 'That column could not be measured again.')
  } finally {
    rerunning.value = ''
  }
}

// --- DP-A4: the county table's own controls --------------------------------
//
// The table is the other place a column is READ, and every control for a
// column used to live only under the Map tab — so a reader looking at the
// number had to go and find the thing that changes it somewhere else. These
// handlers are deliberately thin: the table emits what was pressed, and the
// SAME functions the Map tab's derived row calls do the work, so the two
// surfaces cannot drift into offering different things.

/** What one derived column can do, read off the Map tab's own row so there is
 *  exactly one answer. Null for a column that has gone. */
function columnControls(id: string): SetColumnControls | null {
  const row = mapColumns.value.find(column => column.id === id)
  if (!row) return null
  return {
    // The same gate the Map tab's button uses: a fresh column has nothing to
    // re-run, and a column that records no analysis cannot say what it would.
    canRerun: row.freshness === 'stale' && row.canRerun,
    rerunning: rerunning.value === id,
    layerId: row.layerId,
    drawing: row.drawing,
    canWeigh: row.canWeigh,
    isIndex: row.isIndex,
    weighing: row.weighing,
    opening: row.opening,
    busy: busyColumn.value === id,
  }
}

function columnById(id: string): DerivedColumn | null {
  return columns.value.find(column => column.id === id) ?? null
}

function rerunFromTable(id: string): void {
  const column = columnById(id)
  if (column) void rerun(column)
}

function renameFromTable(id: string): void {
  const column = columnById(id)
  if (column) void startRename(column.id, column.label)
}

/**
 * Draw one layer, from the column that reports it.
 *
 * `drawnIndex` is the switch for this already — "this one county layer instead
 * of the set's own" — and a roll-up measure goes down it exactly as a
 * composite does, because both are county layers. The tab switch is the half
 * that was missing: pressing "Draw on the map" on the Counties tab with no
 * switch repaints a canvas the reader cannot see.
 */
function drawFromTable(layerId: string): void {
  if (!layerId) return
  drawIndex(layerId)
  show('map')
}

/** The free analyses live in the map pane, so this names the layer and goes
 *  there. `jumpTo` once the tab has actually rendered it. */
async function lookAtFromTable(layerId: string): Promise<void> {
  analysisFocus.value = layerId
  show('map')
  await nextTick()
  jumpTo('set-analysis')
}

/** The weight editor lives in the map pane too — beside the choropleth it
 *  repaints, which is the whole feature (P9-6a). */
function weighFromTable(id: string): void {
  const column = columnById(id)
  if (!column) return
  show('map')
  void openEditor(column)
}

/**
 * DP-A4: one county, on the map, framed.
 *
 * Also sets `clickedGeoId`, so the derived-column readout under the map says
 * what each column says about the county the reader just came from — the
 * number and the map agreeing about which county is which.
 */
function showCountyOnMap(geoId: string): void {
  focusCounty.value = geoId
  clickedGeoId.value = geoId
  if (iface.value === 'map') map.open()
  else show('map')
}

/**
 * P9-14: what is on this page, below the map.
 *
 * Only the things actually rendered, in the order they appear — a contents
 * line that offers something not below it is worse than no contents line.
 *
 * The layer list and the address search are deliberately NOT here, though
 * the audit proposed them: both are overlaid ON the canvas, so they are
 * already in front of a reader looking at the map, and listing them would
 * pad the line with things that need no finding. What needed finding is what
 * sits under 560 pixels of choropleth.
 */
const onThisPage = computed(() => {
  const items: { id: string; name: string }[] = []
  if (!map.isOpen.value) return items
  if (analysableLayers.value.length) items.push({ id: 'set-analysis', name: 'Layer statistics' })
  if (columns.value.filter(column => column.rerun?.type === 'composite').length >= 2) {
    items.push({ id: 'set-compare', name: 'Compare versions' })
  }
  if (mapColumns.value.length) {
    items.push({ id: 'set-derived', name: columnsHeading(columns.value) })
  }
  return items
})

function jumpTo(id: string): void {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/** DP-D1: whether this reader may hold the table as a dataset. The server
 *  decides for real; this is what decides whether the control is drawn. */
const { internalUser } = useAuth()
const mayHold = computed(() => (set.value ? mayManageSet(set.value, internalUser.value) : false))

/** Where the set stands, through the ONE tolerant reader (`statusOf`): a row
 *  that does not say is published, because that is what every set was before
 *  the lifecycle shipped. Reading `set.status` raw here would have made the
 *  hold control read a pre-DP-B1 set as a draft. */
const setStatus = computed(() => (set.value ? statusOf(set.value) : 'published'))

/**
 * The public map, opened on this set, with the way back to this page.
 *
 * DP-A4 shipped this link carrying `?set=` alone, so the map it opened had no
 * back strip — the one hop in the loop that dead-ended. `from`/`fromTitle`
 * are MW-3's pair and are built exactly as `mapUrlForLayers` builds them:
 * the path is a safe relative one (`/sets/<slug>`) and the title is trimmed
 * to the same cap the parser reads, so the strip renders rather than being
 * dropped for a title that was too long.
 */
const fullMapHref = computed(() => {
  const s = set.value
  if (!s) return '/'
  const params = new URLSearchParams({ set: s.slug })
  params.set('from', setWorkspaceHref(s.slug))
  const title = s.name.trim().slice(0, MAX_ORIGIN_TITLE_LENGTH)
  if (title) params.set('fromTitle', title)
  // Its marked places are outlined there; frame them, when a link can name
  // them all.
  if (places.value.length && places.value.length <= MAX_DEEP_LINK_FIT) params.set('fit', places.value.join())
  return `/?${params.toString()}`
})

/**
 * PP-A4: whether this reader may change the places.
 *
 * The server's answer, from the two facts the page already reads: a published
 * set's places are the team's to edit, a draft's are its owner's, and an
 * archived set is put away. Not `mayManageSet` alone: that is who may publish
 * or archive, and would show a colleague a list they can add to from the map
 * and never take from here.
 */
const mayEditPlaces = computed(() => {
  if (!set.value || !internalUser.value || setStatus.value === 'archived') return false
  return setStatus.value === 'published' || mayManageSet(set.value, internalUser.value)
})

/** Said on the Marked places tab, because the rule is the set's and not the
 *  list's: who can see these, and why a reader may not change them. */
const placesAccess = computed(() => {
  if (!set.value || !internalUser.value) return ''
  if (setStatus.value === 'archived') return 'This set is archived. Restore it to change what is marked.'
  if (setStatus.value === 'published') return 'Everyone on the team can see and change these.'
  if (mayEditPlaces.value) return 'This set is a draft: only you can see these, unless you share its link.'
  return `This is ${set.value.owner || 'somebody else'}’s draft, so only they can change what is marked.`
})

// PP-A2: every county control inside this page writes to THIS set, whichever
// set the reader is working in.
provide(PLACE_HOME, {
  get canEdit() {
    return mayEditPlaces.value
  },
  has: setPlaces.has,
  mark: setPlaces.mark,
  unmark: setPlaces.unmark,
})

/** Undo from the Counties or Map tab, and the keyboard back on the county. */
async function undoUnmark(): Promise<void> {
  const geoId = placeRemoved.value?.geoId
  if (!(await setPlaces.undo())) return
  await nextTick()
  if (document.activeElement !== document.body) return
  document
    .querySelector<HTMLElement>(`[data-testid="interface-${iface.value}"] [data-place-for="${geoId}"]`)
    ?.focus({ preventScroll: true })
}

/** The county pressed on the map, by name, for the line above the map that
 *  marks it. */
/** The lookup is a module cache that throws until it is filled. */
const countyNames = ref(false)
const clickedCounty = computed(() => {
  const geoId = clickedGeoId.value
  if (!geoId) return null
  const known = countyNames.value ? getCountyByGeoId(geoId) : undefined
  return { geoId, name: known ? `${known.name}, ${known.stateAbbr}` : geoId }
})

/** The number beside each place: the index on the map if one is, else the
 *  set's first index, else its first derived column. */
const placesIndex = computed(() => {
  const list = columns.value
  const pick =
    list.find(column => column.layerId && column.layerId === drawnIndex.value) ??
    list.find(column => column.rerun?.type === 'composite' || column.unit === 'index') ??
    list[0]
  return pick ? { label: pick.label, values: joined.value[list.indexOf(pick)]!.values } : null
})

/** These counties side by side, in this order, on what the set can say about
 *  them. Named outright: the set on screen is not always the current one,
 *  which is all a bare `/compare` can open on. */
const compareHref = computed(() =>
  compareUrl({
    counties: places.value,
    layers: [...analysableLayers.value.map(layer => layer.id), ...columns.value.map(column => column.layerId ?? '')],
    set: props.slug,
  }),
)

/** Mounted from the first visit on, so an Undo outlives a look at the map. */
const placesSeen = ref(false)
watch(iface, tab => (placesSeen.value ||= tab === 'places'), { immediate: true })

/** What the county table is handed. Its rows are the universe plus whatever
 *  its columns carry, so narrowing it to the places means narrowing both. */
const tableUniverse = computed(() => (placesFilter.value ? places.value : analysisUniverse.value))
const tableColumns = computed(() =>
  placesFilter.value
    ? columns.value.map(column => ({
        ...column,
        values: Object.fromEntries(
          places.value.filter(geoId => geoId in column.values).map(geoId => [geoId, column.values[geoId]!]),
        ),
      }))
    : columns.value,
)

/** What the set holds, in counts — the same sentence shape its catalog row
 *  uses, so the two cannot disagree. */
const holds = computed(() => {
  const s = set.value
  if (!s) return ''
  // One phrase, shared with the row on /analysis (UX audit 2026-11-27): a
  // set drawing eleven layers used to open with "0 datasets".
  const parts = s.datasets.length || s.layers.length ? [holdsLine(s)] : []
  if (columns.value.length) parts.push(calculatedPhrase(columns.value))
  return parts.join(' · ')
})

/** The saved framings of this set, if anybody kept one. No longer "the OTHER
 *  views" — there is no current view to be other than, because the set is
 *  what you opened. Usually empty, and that is now a normal state. */
const siblingViews = computed(() => set.value?.views ?? [])

// --- Load, once ------------------------------------------------------------

// `seedTableState` went with P11-2. It replayed a saved TABLE view's filters
// onto this URL, and there is no view in the way any more to have any — the
// table tab opens on the set's anchor, and a link carrying its own filters is
// read by the explorer exactly as before.

/**
 * P14-6/DP-A1: the membership changed, so re-read it.
 *
 * Re-read rather than patched, because the server owns the rules: the anchor
 * (`withAnchor`), the order it stores members in, and — since DP-A1 — which
 * LAYERS the set holds, because `updateWorkingSet` adopts `internal-<slug>`
 * for every dataset that draws and drops it when the dataset leaves. That
 * last one is what makes this function the UI half of the ticket: everything
 * downstream of `set.layers` follows for free once it lands —
 * `drawnLayerIds` → `useShowOnMap`'s watcher → the canvas, the ON THIS MAP
 * list, and the header's own "7 layers", which used to stay at seven after a
 * remove because nothing re-read it.
 *
 * The manifest is dropped on the way through: a dataset published since this
 * page loaded has a layer the cached manifest never described, and an id the
 * manifest cannot place is one the layer list calls lost (DP-A3). One fetch,
 * on an action a reader takes by hand a few times a session.
 */
async function reloadSet(): Promise<void> {
  try {
    invalidateInternalManifest()
    const [detail] = await Promise.all([fetchWorkingSet(props.slug), map.state.loadInternalLayers()])
    if (detail) set.value = detail
  } catch (err) {
    error.value = friendlyError(err, 'That change was saved but the set could not be re-read.')
  }
}

onMounted(async () => {
  // P9-11/DW-4: so an address landing in the pane's own search can be named
  // by the county it lands in — `useAddressSearch`'s lookup reads the same
  // module cache. Cached for the session; a failure costs only the name.
  void initCountyLookup().then(
    () => (countyNames.value = true),
    () => {},
  )
  const slug = props.slug
  try {
    // The layer manifest is asked for here and not awaited: `analysableLayers`
    // reads the registry, which only the manifest fills, and until DP-D1's
    // browser pass that fill happened only when the Map tab mounted its pane
    // — a reader landing on ?tab=counties saw the index and none of the
    // set's seven layers (2026-12-15). Not awaited, because the page opens on
    // the set's own two reads and the layer list says "loading" while the
    // manifest is in flight (DP-A3); promise-cached, so the pane's own later
    // call costs nothing. The registry fill re-runs `analysableLayers`
    // through `internalDefinitions`.
    void map.state.loadInternalLayers().catch(() => undefined)
    // Both at once: the set's members and its stored columns are two reads of
    // one object and neither waits on the other.
    const [detail, stored] = await Promise.all([fetchWorkingSet(slug), fetchWorkingSetColumns(slug)])
    if (!detail) {
      setGone.value = true
      return
    }
    set.value = detail
    columns.value = stored.columns
    unreadable.value = stored.unreadable
  } catch (err) {
    error.value = friendlyError(err, 'That set could not be loaded.')
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="set-workspace" data-testid="set-workspace">
    <!-- P9-16: the other surface you could not navigate from. The workspace
         is the densest page in the product and offered exactly one way out. -->
    <RouterLink to="/sets" class="back-link">← Sets</RouterLink>

    <p v-if="loading" class="state-note" data-testid="workspace-loading">Opening the set…</p>
    <p v-else-if="error" class="state-note error" data-testid="workspace-error">{{ error }}</p>

    <!-- P11-2: the slug IS the set now, so this is a plain 404 rather than a
         view pointing at something that moved. Name what was asked for — a
         mistyped or archived slug is the common cause and the reader can see
         it in the URL. -->
    <div v-else-if="setGone" class="state-note" data-testid="workspace-set-gone">
      <p>There is no set called “{{ slug }}”.</p>
      <p class="gone-links">
        <RouterLink to="/sets">Sets</RouterLink>
        ·
        <RouterLink to="/">The map</RouterLink>
      </p>
    </div>

    <template v-else-if="set">
      <header ref="workspaceHead" class="workspace-head">
        <h1 data-testid="workspace-title">{{ set.name }}</h1>
        <!-- P11-2 left this saying "Over <set name>" under an h1 that is now
             the set's own name — the page introduced itself twice. What it is
             for is the LINK (to the set's library entry, which is a different
             thing from this working surface) and the counts. -->
        <p class="blo-type-meta set-line" data-testid="workspace-set">
          <span class="set-holds" data-testid="workspace-holds">{{ holds }}</span>
          ·
          <RouterLink :to="workingSetHref(set.slug)" data-testid="workspace-set-link">Its page in the library</RouterLink>
        </p>
        <p v-if="set.purpose" class="blo-type-body blo-type-body--measure set-purpose" data-testid="workspace-purpose">{{ set.purpose }}</p>
        <!-- DP-B2: what this set IS in the library, and what can be done to
             it. In the header because a set's standing is not a property of
             either interface — a reader on the Counties tab is as entitled to
             know it is a draft nobody else can see. A change re-reads the set
             (`reloadSet`), which is what keeps the pill, the share link and
             the layer list from disagreeing after a publish. -->
        <!-- DP-D1: the id is the target of the Counties tab's "Publish the set
             first", which is the one control that can only be pressed here. -->
        <SetLifecycleControls id="set-lifecycle" :set="set" @changed="reloadSet" @deleted="reloadSet" />
        <!-- P7-6: in the HEADER, which is outside both interface panes, so a
             reader on the data interface is told too. Inside the explorer a
             derived column is indistinguishable from a county-context one, and
             a caveat that only holds on the map is not a caveat. -->
        <p v-if="unsoundLine" class="set-unsound" data-testid="workspace-unsound">{{ unsoundLine }}</p>
        <!-- P11-8/P11-9: the two scoped surfaces, reached FROM the set they
             scope to. The scope is a query key, so these are plain links. -->
        <p class="blo-actions set-scoped" data-testid="workspace-scoped">
          <RouterLink
            :to="workingSetPlaceHref(set.slug)"
            class="blo-type-action"
            data-testid="scoped-place"
          >Place report</RouterLink>
          <RouterLink
            :to="`/search?set=${encodeURIComponent(set.slug)}`"
            class="blo-type-action"
            data-testid="scoped-search"
          >Search in this set</RouterLink>
          <RouterLink
            :to="`/chat?set=${encodeURIComponent(set.slug)}`"
            class="blo-type-action"
            data-testid="scoped-chat"
          >Ask about this set</RouterLink>
        </p>

        <!-- A set may carry saved framings, and all of them read these rows.
             Worth saying here, because it is the reason the set and the view
             are two objects at all. -->
        <p v-if="siblingViews.length" class="blo-type-meta set-siblings" data-testid="workspace-siblings">
          {{ siblingViews.length === 1 ? 'Saved view' : 'Saved views' }} of this set:
          <RouterLink
            v-for="other in siblingViews"
            :key="other.slug"
            :to="`/views/${other.slug}`"
            class="sibling-link"
            data-testid="workspace-sibling"
          >{{ other.name }}</RouterLink>
        </p>
      </header>

      <!-- P11-4: tabs over one object, each a real query change, so
           Back walks them instead of leaving the set. -->
      <div class="tab-row">
      <nav class="tab-bar strip" role="tablist" aria-label="Tabs" data-testid="interface-switch">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          type="button"
          role="tab"
          class="tab-btn"
          :class="{ active: iface === tab.id }"
          :aria-selected="iface === tab.id"
          :data-interface="tab.id"
          @click="show(tab.id)"
        >{{ tab.label }}</button>
      </nav>

      <!-- P9-14: what is on this page, and a way to it.
           Everything built in P9-6a…P9-12 lives below the map, which means a
           reader who has not been told it exists scrolls past a 560px canvas
           to find out. Five hidden features become five visible ones for the
           price of one line. Only what is actually here is listed, so this
           can never offer something that is not below it.
           Beside the tabs, not under them: a row of its own pushed the map
           and everything on it further down the screen. -->
      <nav
        v-if="iface === 'map' && onThisPage.length"
        class="page-contents"
        aria-label="On this page"
        data-testid="page-contents"
      >
        <span class="page-contents-label">On this page:</span>
        <a
          v-for="item in onThisPage"
          :key="item.id"
          :href="`#${item.id}`"
          class="page-contents-link"
          data-testid="page-contents-link"
          @click.prevent="jumpTo(item.id)"
        >{{ item.name }}</a>
      </nav>
      </div>

      <p v-if="set.missing.length" class="state-note warn" data-testid="workspace-missing">
        This set names {{ set.missing.length }}
        {{ set.missing.length === 1 ? 'thing' : 'things' }} the library no longer has:
        {{ set.missing.join(', ') }}.
      </p>

      <!-- PP-A4: above the table it narrows, the switch itself: the one on the
           Marked places tab acts here, and a reader here could not turn it on.
           The map says it in the pane's own note. -->
      <p v-if="places.length && iface === 'counties'" class="state-note places-filter">
        <label class="places-only">
          <input v-model="onlyPlaces" type="checkbox" data-testid="counties-places-only" />
          Only marked places
        </label>
        <span v-if="placesFilter" data-testid="places-filter-note">Showing only {{ placesPhrase }}.</span>
      </p>

      <p v-if="countyFile === 'failed' && (iface === 'counties' || iface === 'places')" class="state-note error" role="alert" data-testid="county-file-error">
        The public layers’ numbers did not load, so their columns are blank.
        <button type="button" class="blo-act" @click="loadCountyFile">Try again</button>
      </p>

      <!-- MAP. `v-if` on the pane, never `v-show`: a reader who stays on the
           table must not download a county file, and a hidden canvas must not
           hold a WebGL context. -->
      <section v-show="iface === 'map'" ref="mapSection" class="interface" :style="{ '--set-map-height': `${mapHeight}px` }" data-testid="interface-map">
        <template v-if="readyToDraw">
          <!-- The pane and everything that reads against it are ONE branch.
               They were siblings until P9-6, which left the `v-else` below
               pairing with whatever happened to precede it rather than with
               the pane — so "there is not room for a map" could show on a
               desktop whenever the set named no layers. -->
          <template v-if="map.isOpen.value">
            <!-- `title` only for an index of the set's: otherwise MapPane names
                 the layers it is drawing, which is the one thing on this page
                 the heading does not already say. It used to be passed `set.name`, which
                 after P11-2 was the third copy of that name on the page. -->
            <MapPane
              class="workspace-pane"
              testid="set-map-pane"
              :layers="map.state.layers"
              :query="map.state.query"
              :data="map.state.data"
              :fit="paneFit"
              :focus="map.focus.value"
              :focus-geo-id="focusCounty"
              :expanded="map.expanded.value"
              :title="paneTitle"
              :note="paneNote"
              :outlined="places"
              :selected-geo-id="clickedGeoId"
              :home="HOME_FRAME.padding"
              :address-search="true"
              label="This set on the map"
              @close="show('counties')"
              @county-click="clickedGeoId = $event"
              @expand="map.expand()"
              @minimize="map.minimize()"
              @address-found="clickedGeoId = $event.geoId"
            >
              <!-- P9-10: the layer list floats ON the map, the way the public
                   map keeps its Lens over the canvas. It used to sit below,
                   so changing what the map drew meant scrolling away from
                   the map. -->
              <template v-if="placesFilter" #note>
                <span data-testid="places-filter-note">{{ paneNote }}</span>
                <button type="button" class="blo-act" data-testid="places-filter-clear" @click="onlyPlaces = false">
                  Show every county
                </button>
              </template>
              <template v-if="clickedCounty" #county>
                <strong data-testid="map-clicked-county">{{ clickedCounty.name }}</strong>
                <span v-if="map.state.layers.noData.value.has(clickedCounty.geoId)" class="blo-type-meta" data-testid="map-clicked-no-data">
                  {{ map.state.layers.all.value.length > 1 ? 'No data for this area in these layers' : NO_DATA_SENTENCE }}
                </span>
                <PlaceToggle :geo-id="clickedCounty.geoId" :name="clickedCounty.name" testid="map-place-toggle" />
              </template>
              <template #overlay>
                <MarkedKey v-if="places.length" class="map-key" />
                <SetLayerList
                  v-if="setLayerIds.length"
                  :layers="map.state.layers"
                  :ids="setLayerIds"
                  :readonly="!!previewQuery"
                  :loading="!manifestReady"
                >
                  <LensLegend
                    v-if="scoredLayerIdsOf(map.state.layers).length"
                    class="map-legend"
                    data-testid="set-map-legend"
                    compact
                    :selected-demographic-layers="map.state.layers.demographic.value"
                    :selected-economic-layers="map.state.layers.economic.value"
                    :selected-housing-layers="map.state.layers.housing.value"
                    :selected-equity-layers="map.state.layers.equity.value"
                    :selected-transportation-layers="map.state.layers.transportation.value"
                    :selected-internal-layers="map.state.layers.internal.value"
                    :show-contamination-choropleth="map.state.layers.contaminationChoropleth.value"
                    :layer-directions="map.state.query.directions.value"
                    :layer-weights="map.state.query.weights.value"
                    :has-active-filters="map.state.query.filters.value.length > 0"
                    :no-data-count="map.state.layers.noData.value.size"
                  />
                </SetLayerList>
              </template>
            </MapPane>
            <!-- P9-2: once a set's layers actually draw (P9-1, P9-1b) the map
                 is two dense national networks and thousands of clustered
                 points with nothing to say what they are. This names them,
                 carries each one's own colour so the list reads against the
                 map, and toggles through the same state the canvas draws from. -->
            <!-- P9-6a: the preview replaced the saved index on the canvas, so
                 the thing naming the map's layers has to say so. A reader must
                 never mistake a preview for the record. -->
            <!-- A live region: somebody dragging a slider must be told the map
                 is now showing something unsaved, not only shown it. -->
            <p v-if="previewQuery" class="preview-note" role="status" data-testid="map-preview-note">
              Showing an unsaved version of
              {{ editingColumn ? '“' + editingColumn.label + '”' : 'this index' }}, weighed below.
              <!-- P9-6c: the colours shift by about 20/255 when a whole term
                   leaves the formula. The count is what a reader can actually
                   perceive, so it goes beside the claim, not in a panel. -->
              <span v-if="previewShift" class="preview-shift" data-testid="map-preview-shift">
                {{ previewShift }}
              </span>
            </p>
            <!-- P9-6a: the active control, so it sits closest to the canvas
                 it repaints — above the layer list, not below it.
                 It was first placed down with the derived columns, which it is
                 *about*, and seeing it rendered killed that idea: on a 900px
                 window the sliders were 1,500px below the map, so you could see
                 the control or the consequence, never both — which is the whole
                 feature. Even directly under the list it was 370px adrift,
                 because eleven layer rows sit between. Surviving an interface
                 switch is handled by seeding from the live formula instead
                 (`editorTerms`), not by placing it where nobody can use it. -->
            <template v-if="editing && editorTerms.length">
              <p v-if="draftRestored" class="draft-note" role="status" data-testid="index-draft-restored">
                These weights are an unsaved version from last time.
                <button type="button" class="link-btn" data-testid="index-draft-discard" @click="discardDraft">
                  Use the saved index instead
                </button>
              </p>
              <IndexWeightEditor
                :terms="editorTerms"
                @score="onScore"
                @reset="previewTerms = null"
                @save="saveIndex"
              />
              <p v-if="savingIndex" class="state-note" data-testid="index-saving">Saving this version…</p>
              <p v-if="indexError" class="state-note error" data-testid="index-save-error">{{ indexError }}</p>
            </template>
            <!-- P9-7: four questions about the set's own layers, answered
                 here over numbers the page already holds. -->
            <div id="set-analysis">
              <LayerAnalysisCard
                :choices="analysableLayers"
                :values-for="analysisValues"
                :universe="analysisUniverse"
                :focus-layer="analysisFocus"
              />
            </div>
            <!-- P9-6: when a set holds more than one index, the useful question
                 is not what either says but what re-weighting did to the order.
                 Both columns' values are already here, so this costs nothing. -->
            <div id="set-compare"><IndexCompareCard :columns="columns" /></div>
          </template>
          <!-- A map beside a page wants a desktop (P6-14). On a phone the deep
               link is still how this view is shared, and still works. -->
          <p v-else class="state-note" data-testid="map-too-narrow">
            There is not room for a map here.
            <RouterLink :to="fullMapHref" class="blo-type-action">Open it on the full map</RouterLink>
            <!-- P9-10/P9-11: the layer list, the address search, the free
                 analyses and the comparison all live with the map and all
                 read the county data it loads, so they go when it goes. They
                 were vanishing in silence, which reads as a broken page
                 rather than a narrow one. -->
            <span class="state-note-aside" data-testid="map-too-narrow-tools">
              Its layers, address search and analyses are there too — they read the
              same county data the map loads.
            </span>
          </p>
        </template>
        <p v-else-if="!drawsLayers" class="state-note" data-testid="map-no-layers">
          This set names no map layers yet, so there is nothing to draw.
          <RouterLink :to="workingSetDatasetsHref(set.slug)">Its datasets</RouterLink>
          ·
          <RouterLink :to="workingSetPlaceHref(set.slug)">Run a place report in it</RouterLink>
        </p>

        <!-- The map's reading of the set's derived columns: the same values the
             table is sorting, over the counties this map is drawing. -->
        <section v-if="mapColumns.length" id="set-derived" class="derived" data-testid="derived-columns">
          <h2 class="blo-type-section derived-heading">{{ columnsHeading(columns) }}</h2>
          <ul class="derived-list">
            <li
              v-for="column in mapColumns"
              :key="column.id"
              class="derived-row"
              :data-freshness="column.freshness"
              data-testid="derived-row"
            >
              <strong class="derived-label">{{ column.label }}</strong>
              <!-- P7-6: the state word last, beside the thing it is about, and
                   never the only thing said — the sentence below names which
                   input moved. -->
              <span v-if="column.badge" class="derived-badge" data-testid="derived-stale">{{ column.badge }}</span>
              <span class="derived-line" data-testid="derived-range">{{ column.line }}</span>
              <span v-if="column.here" class="derived-here" data-testid="derived-here">
                Here: {{ column.here }}
              </span>
              <!-- The re-run, offered where the number is READ rather than on a
                   form elsewhere: the arguments are in the stored record, so
                   there is nothing for a reader to retype. -->
              <!-- P9-13: a WRITE. It recomputes on the server and rewrites
                   the stored column, which is a different kind of thing from
                   the two beside it, and used to look identical to them. -->
              <button
                v-if="column.freshness === 'stale' && column.canRerun"
                type="button"
                class="blo-act"
                :disabled="!!rerunning"
                data-testid="derived-rerun"
                @click="rerun(column.column)"
              >
                {{ rerunning === column.id ? 'Updating…' : 'Update the numbers' }}
              </button>
              <button
                v-if="column.layerId"
                type="button"
                class="blo-act"
                data-testid="derived-draw"
                :aria-pressed="column.drawing"
                @click="drawIndex(column.layerId)"
              >
                {{ column.drawing ? 'Show the set’s layers' : 'Show on map' }}
              </button>
              <!-- P9-6a: offered where the formula is READ, for the same reason
                   the re-run is — the terms are in the stored record, so there
                   is nothing for a reader to retype. -->
              <button
                v-if="column.canWeigh"
                type="button"
                class="blo-act"
                data-testid="derived-weigh"
                :aria-pressed="column.weighing"
                :disabled="column.opening"
                @click="openEditor(column.column)"
              >
                {{
                  column.opening
                    ? 'Opening…'
                    : column.weighing
                      ? 'Close the weights'
                      : 'Change the weights'
                }}
              </button>
              <span v-else-if="column.isIndex" class="derived-why" data-testid="derived-weigh-why">
                Changing the weights needs a wider window, so the map can show what they do
              </span>
              <!-- P10-5: a column could be made and never changed. Iterating
                   on a formula left dead columns behind against a cap of 24,
                   and this set carries two from exactly that. Rename is a
                   header edit — no recompute, the id is untouched because the
                   layer and any saved framing are built from it. Remove is a
                   WRITE and unrecoverable, so it asks first. -->
              <button
                type="button"
                class="blo-act"
                data-testid="derived-rename"
                @click="startRename(column.id, column.label)"
              >Rename</button>
              <button
                v-if="removing !== column.id"
                type="button"
                class="blo-act"
                data-testid="derived-remove"
                @click="removing = column.id"
              >Remove</button>
              <template v-else>
                <span class="blo-type-unavailable" data-testid="derived-remove-ask">
                  Remove “{{ column.label }}” for good?
                </span>
                <button
                  type="button"
                  class="blo-act blo-act--write"
                  :disabled="busyColumn === column.id"
                  data-testid="derived-remove-confirm"
                  @click="removeColumn(column.id)"
                >{{ busyColumn === column.id ? 'Removing…' : 'Remove it' }}</button>
                <button type="button" class="blo-act" data-testid="derived-remove-cancel" @click="removing = ''">
                  Keep it
                </button>
              </template>

              <span class="derived-provenance" data-testid="derived-provenance">{{ column.provenance }}</span>
              <span v-if="column.method" class="derived-method" data-testid="derived-method">{{ column.method }}</span>
            </li>
          </ul>
          <p v-if="rerunError" class="state-note error" data-testid="derived-rerun-error">{{ rerunError }}</p>
          <p v-if="columnError" class="state-note error" data-testid="derived-column-error">{{ columnError }}</p>
          <p class="derived-note">
            Saved on this set. The Counties tab sorts these same numbers.
          </p>

        </section>
        <!-- P9-6a: where a first formula comes from, for a set that has the
             layers to weigh but nothing weighing them yet. -->
        <p v-if="couldWeigh" class="state-note" data-testid="index-none-yet">
          This set has layers that could be scored together, but no index yet.
          <RouterLink to="/analysis">Create an index on the Analysis page</RouterLink>, then change its weights here.
        </p>
        <p v-if="unreadable.length" class="state-note warn" data-testid="derived-unreadable">
          {{ unreadable.length === 1 ? 'One index or calculated column' : `${unreadable.length} indexes or calculated columns` }}
          could not be read: {{ unreadable.join(', ') }}.
        </p>
      </section>

      <!-- DATA. Kept mounted: the map draws the rows this is showing, so they
           have to survive a switch. -->
      <!-- P11-5: what the set says per county. `v-if`, not `v-show`: the
           rollup is real work and a reader on another tab must not pay it. -->
      <section v-if="iface === 'counties'" class="interface" data-testid="interface-counties">
        <!-- DP-A4: the controls for a column live where its column is, and
             they are the SAME controls the Map tab's derived row offers —
             `columnControls` reads that row, so neither surface can grow a
             control the other lacks. The verbs go back to the one set of
             handlers for the same reason. -->
        <SetCountyTable
          :layers="analysableLayers"
          :columns="tableColumns"
          :values-for="analysisValues"
          :universe="tableUniverse"
          :set-name="set.name"
          :set-slug="set.slug"
          :controls-for="columnControls"
          :set-status="setStatus"
          :can-hold="mayHold && !placesFilter"
          :hold-paused="mayHold && placesFilter"
          :ranked="placesFilter ? places : null"
          @rerun="rerunFromTable"
          @weigh="weighFromTable"
          @rename="renameFromTable"
          @remove-column="removeColumn"
          @draw="drawFromTable"
          @look-at="lookAtFromTable"
          @show-on-map="showCountyOnMap"
          @publish-first="jumpTo('set-lifecycle')"
          @held="reloadSet"
        />
        <p v-if="rerunError" class="state-note error" data-testid="counties-rerun-error">{{ rerunError }}</p>
        <p v-if="columnError" class="state-note error" data-testid="counties-column-error">{{ columnError }}</p>
      </section>

      <!-- PP-A4: which counties the set holds, in order. -->
      <section v-if="placesSeen" v-show="iface === 'places'" class="interface" data-testid="interface-places">
        <SetPlaces
          v-model:only="onlyPlaces"
          :set-slug="set.slug"
          :name="placesName"
          :places="places"
          :others="otherSelections"
          :error="placesError"
          :can-edit="mayEditPlaces"
          :access="placesAccess"
          :compare-href="compareHref"
          :has-map="map.canOpen.value && drawsLayers"
          :removed="placeRemoved"
          :index="placesIndex"
          :layers="analysableLayers"
          :values-for="analysisValues"
          :columns="joined"
          :change="setPlaces.change"
          :rename="setPlaces.rename"
          :unmark="setPlaces.unmark"
          :undo="setPlaces.undo"
          @show-on-map="showCountyOnMap"
          @go="show"
        />
      </section>

      <!-- What the last press did, on the two tabs whose controls are rows of
           a table or a map: it stays on screen, however far down the row was.
           The Marked places tab says it for itself. -->
      <div
        v-if="(iface === 'counties' || iface === 'map') && mayEditPlaces && (placeRemoved || placesError)"
        class="places-said"
        :class="{ 'places-said--over': map.expanded.value }"
      >
        <PlaceUndo v-if="placeRemoved" :name="placeRemoved.name" testid="places-removed" @undo="undoUnmark" />
        <span v-if="placesError" class="places-said-error" role="alert" data-testid="places-error">{{ placesError }}</span>
      </div>

      <!-- P11-6: what the set is made of, each one openable in place.
           Mounted while the tab is on OR a dataset is open, and only SHOWN on
           the tab. That is what keeps P6-10 working under three tabs: open a
           dataset, filter it, switch to the map, and the map draws those rows
           — the explorer is still alive behind the tab, feeding `shown`.
           With nothing open it does not mount at all, so a reader who never
           opens a table never pays for one. -->
      <section
        v-if="iface === 'datasets' || openDataset"
        v-show="iface === 'datasets'"
        class="interface"
        data-testid="interface-datasets"
      >
        <SetDatasetList
          :members="set.members"
          :missing="set.missing"
          :set-name="set.name"
          :slug="set.slug"
          :add-first="setStatus === 'published'"
          :extra-columns="joined"
          :host-map="datasetHostMap"
          @shown="onShown"
          @changed="reloadSet"
        />
      </section>
    </template>
  </div>
</template>

<style scoped>
.set-workspace {
  max-width: 1400px;
  margin: 0 auto;
  padding: 20px;
  min-width: 0;
}

.back-link {
  display: inline-block;
  margin-bottom: 12px;
  font-size: 13px;
  color: var(--blo-stone);
  text-decoration: none;
}

.back-link:hover {
  color: var(--blo-ink, #111);
}

/* P9-15: this was 22px Inter — the smallest title in the product, on its
   deepest and densest page. */
.workspace-head h1 {
  margin: 0;
  font-family: var(--blo-font-display);
  font-size: 1.7rem;
  font-weight: 500;
  color: var(--blo-ink, #111);
}

.set-line,
.set-purpose,
.set-scoped {
  margin: 8px 0 0;
}

.set-siblings {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--blo-stone);
}

.set-line a {
  color: inherit;
  font-weight: 600;
}

.sibling-link {
  color: inherit;
}

.sibling-link + .sibling-link::before {
  content: ' · ';
}

/* Same tab bar as the entry hub: this is the same gesture over the same kind
   of object, and it should not look like a different one. */
.tab-bar {
  display: flex;
  gap: 4px;
  flex: 1 1 auto;
  min-width: 0;
}

.tab-row {
  display: flex;
  align-items: center;
  gap: 16px;
  margin: 14px 0 8px;
  border-bottom: 1px solid var(--blo-cream-divider, #e0d9ca);
}

.tab-btn {
  padding: 8px 12px;
  font-size: 13px;
  font-weight: 600;
  color: var(--blo-stone);
  background: none;
  border: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  cursor: pointer;
}

.tab-btn.active {
  color: var(--blo-ink, #111);
  border-bottom-color: var(--blo-green-deep, #1f4332);
}

.interface {
  min-width: 0;
}

/* What the window has left under the tabs (`measureMap`). */
.workspace-pane {
  height: var(--set-map-height);
}

/* A short window: the page's own heading gives the map some room. */
@media (min-width: 1024px) and (max-height: 800px) {
  .set-workspace {
    position: relative;
    padding-top: 10px;
  }

  .back-link {
    margin-bottom: 2px;
  }

  .workspace-head h1 {
    font-size: 1.35rem;
  }

  .workspace-head .set-line {
    margin-top: 2px;
  }

  .workspace-head .set-scoped {
    position: absolute;
    top: 10px;
    right: 20px;
    margin: 0;
  }

  .tab-row {
    margin-top: 6px;
  }
}

.state-note {
  margin: 12px 0;
  font-size: 13px;
  color: var(--blo-stone);
}

.state-note.error {
  color: var(--blo-clay, #a8422c);
}

.state-note.warn {
  color: var(--blo-ink-soft, #5c564e);
}

/* Said to be links by more than the sentence they are in. */
.state-note a {
  color: var(--blo-green-deep, #1f7a2e);
  text-decoration: underline;
}

.state-note a.blo-type-action {
  text-decoration: none;
}

.map-legend {
  flex: none;
  gap: 8px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
}

.map-key {
  flex: none;
  margin-bottom: 6px;
  padding: 5px 10px;
  background: var(--blo-cream, #f7f4ee);
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 6px;
}

.places-only {
  margin-right: 10px;
  cursor: pointer;
}

.places-said {
  position: sticky;
  bottom: 12px;
  z-index: 3;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  width: fit-content;
  max-width: 100%;
  margin: 10px auto 0;
  padding: 6px 12px;
  font-size: var(--blo-text-meta);
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 8px;
  box-shadow: var(--blo-shadow-panel, 0 8px 24px rgba(17, 17, 17, 0.1));
}

/* The expanded map covers the page, and this with it (MapPane's z-index 40). */
.places-said--over {
  position: fixed;
  left: 50%;
  bottom: 28px;
  z-index: 41;
  transform: translateX(-50%);
}

.places-said-error {
  color: var(--blo-orange-deep, #e65100);
}

.gone-links {
  margin: 8px 0 0;
}

.derived {
  margin-top: 14px;
  padding: 12px 14px;
  border: 1px solid var(--blo-cream-divider, #e0d9ca);
  border-radius: 8px;
}

/* P9-15: 0.95rem like the other section headings beside it. At 13px this
   section heading was SMALLER than the card titles next to it, so the most
   substantial block on the page looked like the least. */
/* P12-1: `.blo-type-section` owns the type. */
.derived-heading {
  margin: 0 0 8px;
}

.derived-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.derived-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  padding: 4px 0;
  font-size: 13px;
}

.derived-label {
  color: var(--blo-ink, #111);
}

.derived-line,
.derived-here {
  color: var(--blo-ink-soft, #5c564e);
}

.derived-here {
  font-weight: 600;
}

.derived-method {
  flex: 1 1 100%;
  font-size: 12px;
  color: var(--blo-stone);
}

/* P9-3's shape: a reason reads as a reason, not as a button somebody greyed. */
.derived-why {
  font-size: 12px;
  color: var(--blo-stone);
}

/* P9-14: a quiet line, not a navbar. It is a way to the things under the
   map, and it must not compete with them. */
.page-contents {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 12px;
  flex: 0 0 auto;
  font-size: 12px;
}

.page-contents-label {
  color: var(--blo-stone);
}

.page-contents-link {
  color: var(--blo-green-deep, #1f7a2e);
  text-decoration: none;
}

.page-contents-link:hover {
  text-decoration: underline;
}

.state-note-aside {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--blo-stone);
}

.derived-note {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--blo-stone);
}

/* P9-6a. The preview note and the restored-draft note carry the same orange a
   stale column's badge does — `--blo-orange-deep`, not a new hex — because the
   state is the same kind of state: a number on screen that nobody has committed
   to. Quiet grey would make them decorative, which is exactly the mistake; a
   reader who misses these is reading an unsaved formula as the set's record. */
.preview-shift {
  display: block;
  margin-top: 2px;
  font-variant-numeric: tabular-nums;
}

.preview-note,
.draft-note {
  margin: 8px 0 0;
  padding: 6px 8px;
  border-left: 3px solid var(--blo-orange-deep, #e65100);
  background: var(--blo-orange-soft, rgba(255, 107, 28, 0.1));
  font-size: 12px;
  color: var(--blo-orange-deep, #e65100);
}

.link-btn {
  padding: 0;
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}

/* P7-6: a column whose inputs have moved must never look like one whose have
   not — the same orange P6-34 uses for an unverified value, because the state
   is the same state: a value waiting on a person. Quiet grey would make the
   label decorative. */
.derived-badge {
  padding: 1px 5px;
  border: 1px solid var(--blo-orange-deep, #e65100);
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--blo-orange-deep, #e65100);
}

/* Full width, so the sentence naming what changed drops to its own line under
   the row rather than being truncated into a chip. */
.derived-provenance {
  flex: 1 1 100%;
  font-size: 12px;
  color: var(--blo-stone);
}

.derived-row[data-freshness='stale'] .derived-provenance {
  color: var(--blo-orange-deep, #e65100);
}

/* `.act`'s geometry from NeedsALookNote, which is this codebase's small
   inline action beside a value that needs attention. */

/* The header line — the half a reader on the DATA interface sees, where a
   derived column is indistinguishable from a county-context one. The row-level
   gap line's own styling (DatasetsView, DocsView). */
.set-unsound {
  margin: 4px 0 0;
  font-size: 12px;
  font-style: italic;
  color: var(--blo-orange-deep, #e65100);
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
