/**
 * The state one map on the page holds (P6-10).
 *
 * Extracted from `Map.vue` so there can be more than one map in a session:
 * the public map at `/`, the chat page's pane, and — the direction this is
 * heading — a "Show on map" submap opened inside whatever page you are
 * reading, framed on that page's own filtered rows.
 *
 * Everything here used to live in `Map.vue`'s setup, and two of the pieces
 * lived at *module* scope, which is what made a second map impossible:
 *
 *  - `layer.visible` / `layer.status` were written onto the shared arrays in
 *    `config/layerConfig.ts` (through `reactive(DEMOGRAPHIC_LAYERS)` and
 *    friends), so map B would believe a layer was loaded that only existed on
 *    map A's style — and a contamination row would read "loaded" against a
 *    style with nothing on it. Each instance now gets its own copies; the
 *    config arrays are definitions again and are never mutated.
 *  - `registerInternalLayers` deregistered everything on the way in and
 *    `unregisterInternalLayers` on the way out, so one map unmounting pulled
 *    the internal definitions out from under the other. Registration is now
 *    held per owner (`instanceId`), and the last holder is what releases it.
 *
 * Deliberately shared, because sharing them is right: the two promise caches
 * in `useMapData` (one download of each county file per session), the
 * manifest / values / points caches in `lib/internalLayers`, and
 * `lib/countyLookup`.
 *
 * What is *not* here: anything that touches a `mapboxgl.Map` (that is
 * `MapCanvas.vue`) and anything that is public-map chrome — the Lens, the
 * rails, the walkthrough, saved views, deep links (that stays in `Map.vue`).
 */
import { ref, reactive, computed, type Ref, type ComputedRef } from 'vue'
import {
  DEMOGRAPHIC_LAYERS,
  CONTAMINATION_LAYERS,
  ECONOMIC_LAYERS,
  HOUSING_LAYERS,
  EQUITY_LAYERS,
  TRANSPORTATION_LAYERS,
  type ContaminationLayer,
  type DemographicLayer,
  type EconomicLayer,
  type HousingLayer,
  type EquityLayer,
  type TransportationLayer,
} from '@/config/layerConfig'
import { DEV_MODE_DEMOGRAPHICS_ONLY, debugLog } from '@/config/constants'
import { LAYER_REGISTRY, type LayerDefinition } from '@/config/layerRegistry'
import { stateCodeFor, stateCodeForFips } from '@/config/stateFips'
// DP-A9.1: the one owner of what a county is called — the suffix its LSAD
// dictates, the places we hold no polygon for, and the "<name>, <ST>" label.
import { countyLabelFor, countyNameFor, type CountyFeatureName } from '@/lib/countyNames'
import type { ScoringQuery, ScoringFilter } from '@/types/mapTypes'
import { scoredTitle } from '@/lib/lensHeader'
import { useMapData } from '@/composables/useMapData'
import { usePersonalizedScore, type DataMaps } from '@/composables/usePersonalizedScore'
import {
  sharedManifest,
  fetchInternalLayerValues,
  registerInternalLayers,
  unregisterInternalLayers,
  applyLayerRange,
  clearInternalLayerCache,
  isInternalLayerId,
  slugFromLayerId,
  featureLayersFrom,
  type InternalFeatureLayer,
  type InternalFeatureCollection,
} from '@/lib/internalLayers'
import { defaultRollupOf, parentIdOf, rollupsOf, type RollupLike } from '@/lib/rollupMeasures'
// DP-D3: the same national figure the public map's rail colours a stat
// against, so one county reads alike in the rail and in the pane.
import { NATIONAL_AVERAGES } from '@/config/nationalAverages'
import { countyValueOf, hasCountyValue } from '@/lib/noData'
import type { EntityRef } from '@/lib/entityRail'
import type { QueryStateInput, RankedCountyInfo } from '@/lib/mapTools'
// Type only — DP-B4's framing builders below answer "this map, as the thing a
// set carries and a scratch stores". Erased at build time.
import type { SetFraming } from '@/lib/workingSets'
import type { MapFocus } from '@/lib/mapDeepLinks'

/** The scoring engine's own return shape, so the facade below does not
 *  re-declare types that belong to it. */
type ScoreEngine = ReturnType<typeof usePersonalizedScore>

/** The county data store one page reads. Both caches inside it are shared, so
 *  a second instance costs a second set of refs over the same parsed objects. */
export type MapDataStore = ReturnType<typeof useMapData>

/** Per-instance copies of the layer definitions. `visible` and `status` are
 *  runtime state, not configuration, and must not be shared between maps. */
export interface MapLayerDefinitions {
  demographic: DemographicLayer[]
  economic: EconomicLayer[]
  housing: HousingLayer[]
  equity: EquityLayer[]
  transportation: TransportationLayer[]
  contamination: ContaminationLayer[]
}

/** Switching one layer on or off, whoever asks: a Lens checkbox, a deep
 *  link, the chat's `show_layer`, a host page opening a submap. */
export interface MapLayerToggles {
  demographic: (layerId: string) => void
  economic: (layerId: string) => void
  housing: (layerId: string) => void
  equity: (layerId: string) => void
  transportation: (layerId: string) => void
  internal: (layerId: string) => void
  points: (layerId: string) => void
  contaminationChoropleth: () => void
  /**
   * RU-3: the ONE checkbox on a drawn layer's row, in whichever view the row
   * is showing — the overlay, or its county roll-up.
   *
   * Not a third selection: it writes to `points` or to `internal` exactly as
   * the two toggles above do. What it adds is that the row has one control
   * for "show me this dataset" and a separate control for "as what", which is
   * Nick's shape for it (*"i like the switch on the row"*). A layer with no
   * roll-ups behaves identically to `points`.
   */
  drawnRow: (layerId: string) => void
  /** RU-3: Points | By county, for one drawn layer's row. */
  drawnRowView: (layerId: string, view: DrawnRowView) => void
}

/** RU-3: which of a drawn layer's two views its row is showing. */
export type DrawnRowView = 'points' | 'county'

/** RU-3: a drawn layer's row, as every list that draws one needs it. */
export interface DrawnRowState {
  /** `'points'` (the overlay) or `'county'` (a roll-up choropleth). */
  view: DrawnRowView
  /** Is anything of this layer drawn — the overlay or one of its roll-ups. */
  on: boolean
  /** The layer's roll-up measure ids, in manifest order. Empty means the
   *  row gets no switch: there is no county view to switch to. */
  rollups: string[]
  /** The GEOID the overlay is narrowed to, or '' for the whole layer. */
  county: string
}

/**
 * Which layers one map is showing, and how to change it. A plain object of
 * refs (the shape `useLibraryChat` returns), so a host can destructure it back
 * to the refs it wants and `MapCanvas` can read and write it through one prop.
 *
 * Build it with `useMapState()`: it must be the same object for the life of
 * the canvas, which an inline object literal in a template would not be.
 */
export interface MapLayerState {
  demographic: Ref<string[]>
  economic: Ref<string[]>
  housing: Ref<string[]>
  equity: Ref<string[]>
  transportation: Ref<string[]>
  /** P5-18 internal county layers (scorable) and P5-24 point overlays. */
  internal: Ref<string[]>
  points: Ref<string[]>
  /** The county-level contamination comparison, not the site overlays. */
  contaminationChoropleth: Ref<boolean>
  /** "All Individual Sites" — mirrors the per-site rows. */
  allContaminationSites: Ref<boolean>
  diversityChoropleth: Ref<boolean>
  definitions: MapLayerDefinitions
  internalDefinitions: Ref<LayerDefinition[]>
  pointDefinitions: Ref<InternalFeatureLayer[]>
  internalValues: Ref<Record<string, Record<string, number>>>
  /**
   * A shaded state layer's numbers, keyed by layer id then by 2-digit state
   * FIPS (Nick, 2026-12-08).
   *
   * Its own store and NOT a few more keys in `internalValues`, which is the
   * one decision in here worth reading twice. `internalValues` is one of the
   * `DataMaps` the county scoring engine reads, and `getAllGeoIds` unions
   * every key of every layer in it to decide which counties exist — so a
   * state layer's `"13"` would have entered the ranking as a county, and the
   * engine's missing-data penalty would have divided every real county's
   * composite by a term that can never have a value. Separate stores cannot
   * do either.
   */
  stateValues: Ref<Record<string, Record<string, number>>>
  pointData: Ref<Record<string, InternalFeatureCollection>>
  /**
   * RU-3: each drawn layer's row — its view, its checkbox, its roll-ups and
   * the county its points are narrowed to.
   *
   * Derived, not stored: the VIEW is read off the selection (a selected `~`
   * child of a drawn layer is the county view) and only falls back to the
   * remembered choice when nothing of the layer is on. That is what makes a
   * saved view and `applyQueryState` round-trip the view for free — the
   * roll-up id in the selection says it.
   */
  drawnRows: ComputedRef<Record<string, DrawnRowState>>
  /** RU-3: the county each drawn overlay is narrowed to, by layer id. The
   *  canvas watches this; the chip beside the legend clears it. */
  pointCountyFilters: Ref<Record<string, string>>
  /** RU-3: "Shelby County, TN" for a GEOID — what the chip and the point
   *  popup's reverse link name a county. The GEOID itself when nothing
   *  loaded knows it. */
  countyLabel: (geoId: string) => string
  /**
   * DP-D3: one layer's raw number for one county, from whichever store holds
   * it — the library's values, or the prebuilt county file.
   *
   * On the facade rather than only on the outer `useMapState()` return
   * because a PANE is handed `layers` and `query` and nothing else (that is
   * what `PaneLens` reads), and the county rail inside a pane has to be able
   * to say what this county's numbers are. `countyStatsOf` below is the only
   * caller, and the public map's own rail reads the identical function off
   * the outer object.
   */
  rawValue: (layerId: string, geoId: string) => unknown
  /**
   * The drawn areas that what is shaded says nothing about, by GEOID: the one
   * layer, or a score none of whose layers has a value there. The canvas
   * hatches them, the legend counts them and the tooltip says so.
   */
  noData: ComputedRef<ReadonlySet<string>>
  /**
   * DP-D2: re-read the library's layer manifest into this map.
   *
   * An index saved from the map is a layer that did not exist a moment ago,
   * and `toggle.internal` refuses an id the manifest does not carry — so
   * "Show on map" has to reload before it can draw. Same two steps the set
   * page's own save already takes (`invalidateInternalManifest`, then this).
   */
  reload: () => Promise<void>
  /** RU-3: the drill-through. Switch this layer's row to Points, narrow the
   *  overlay to one county, and leave the framing to the canvas. */
  showPointsInCounty: (pointLayerId: string, geoId: string) => void
  /** RU-3: the reverse link — switch the row to its county roll-up. */
  showCountyRollup: (pointLayerId: string) => void
  /** RU-3: drop the county filter, from the chip. */
  clearPointCountyFilter: (pointLayerId: string) => void
  activeEntity: Ref<EntityRef | null>
  /**
   * MW-5: where the map is looking, written by `MapCanvas` on `load` and on
   * every `moveend` — never by a host. `null` until the canvas has mounted
   * and told it once; a host saving a working set reads this rather than
   * reaching for the `mapboxgl.Map` it does not hold.
   */
  viewport: Ref<{ center: [number, number]; zoom: number } | null>
  /** Every selected layer that takes part in scoring. */
  all: ComputedRef<string[]>
  /** What to call what is on screen — the Lens header and the pane header. */
  activeName: ComputedRef<string>
  toggle: MapLayerToggles
}

/** What one map is ranking, filtering and framing. */
export interface MapQueryState {
  weights: Ref<Record<string, number>>
  directions: Ref<Record<string, string>>
  filters: Ref<ScoringFilter[]>
  limit: Ref<number | null>
  /** Two-letter state codes the query is restricted to (the chat's region axis). */
  regionStates: Ref<string[]>
  /**
   * Render exactly these counties as the answer: the GEOIDs of a page's own
   * filtered or selected rows. Null (the public map) means "whatever the
   * query ranks". This is the one thing a `?layers=…&fit=…` deep link cannot
   * say, and the reason a submap pane can show a page's filtered data where a
   * link to `/` cannot.
   */
  only: Ref<string[] | null>
  scoring: ComputedRef<ScoringQuery>
  scores: ScoreEngine['scores']
  ranked: ScoreEngine['rankedCounties']
  /** `ranked` after `only` and `limit`. */
  limitedRanked: ComputedRef<ScoreEngine['rankedCounties']['value']>
  /** The counties drawn as the answer: dimmed-against, outlined, framed. */
  topNGeoIds: ComputedRef<Set<string>>
  /** Replace the whole query in one call (the `set_query_state` tool). */
  apply: (input: MapQueryInput) => void
  /** MW-4: points on a bare basemap, with nothing scored under them. */
  applyBare: (input: BareMapInput) => void
  /** Back to the BLO Livability Index default. */
  reset: () => void
  /** The ranked answer as the chat narrates it, region filter applied. */
  topRanked: (limit: number) => RankedCountyInfo[]
  /** Tell every map drawing this state to re-read it. */
  repaint: () => void
  /** Subscribe a canvas to repaints; the returned function unsubscribes. */
  onRepaint: (hook: () => void) => () => void
}

/**
 * A query to apply, where leaving a field out means "don't touch it" —
 * `QueryStateInput` requires `filters` and `regionStates`, and the prompt's
 * own result distinguishes "the model said nothing about filters" from "the
 * model cleared them". Every `QueryStateInput` is a valid one of these.
 */
export type MapQueryInput = Omit<QueryStateInput, 'filters' | 'regionStates'> & {
  filters?: ScoringFilter[]
  regionStates?: string[]
}

/**
 * MW-4: a view that is only drawn geometry — points, lines, states — and no
 * choropleth at all.
 *
 * Separate from `MapQueryInput` because it is not a query: there is nothing
 * ranked, nothing weighted and nothing filtered, and the whole request is
 * "these overlays, on the basemap". `apply({ layers: [] })` cannot say it —
 * an empty layer list is the `set_query_state` tool's "clear the scoring
 * query", which means *back to the default index*.
 */
export interface BareMapInput {
  /** Drawn overlay layer ids — point, line or state geometry. */
  points: string[]
  /** Contamination site overlays by id ("All Individual Sites" and friends),
   *  which are drawn layers too and are not part of any score. */
  sites?: string[]
}

/** What a caller can ask for up front — one object, all optional. */
export interface MapStateInit {
  /** Public, internal county and internal point layer ids, in any mix. */
  layers?: string[]
  filters?: ScoringFilter[]
  limit?: number | null
  regionStates?: string[]
  only?: string[] | null
  /** Share one county-data store with the page that owns this state. */
  data?: MapDataStore
}

let instanceCount = 0

export function useMapState(init: MapStateInit = {}) {
  /** Who this instance is, for the registry's per-owner registration. */
  const instanceId = `map-${++instanceCount}`

  const data = init.data ?? useMapData()
  const {
    countiesData,
    diversityData,
    lifeExpectancyData,
    countyContaminationCounts,
    combinedScoresV2Data,
    economicData,
    housingData,
    equityData,
    transportationData,
  } = data

  // --- The layer definitions, per instance -------------------------------
  // A shallow copy per layer: `visible` and `status` are this map's answer
  // about this map's style. The exported arrays stay definitions.
  const copy = <T,>(layers: T[]): T[] => layers.map(layer => ({ ...layer }))
  const definitions: MapLayerDefinitions = {
    demographic: reactive(copy(DEMOGRAPHIC_LAYERS)),
    economic: reactive(copy(ECONOMIC_LAYERS)),
    housing: reactive(copy(HOUSING_LAYERS)),
    equity: reactive(copy(EQUITY_LAYERS)),
    transportation: reactive(copy(TRANSPORTATION_LAYERS)),
    contamination: DEV_MODE_DEMOGRAPHICS_ONLY ? [] : reactive(copy(CONTAMINATION_LAYERS)),
  }
  const demographicLayers = definitions.demographic
  const economicLayers = definitions.economic
  const housingLayers = definitions.housing
  const equityLayers = definitions.equity
  const transportationLayers = definitions.transportation
  const contaminationLayers = definitions.contamination

  // --- Selection ---------------------------------------------------------
  const selectedDemographicLayers = ref<string[]>(['combined_scores_v2'])
  const selectedEconomicLayers = ref<string[]>([])
  const selectedHousingLayers = ref<string[]>([])
  const selectedEquityLayers = ref<string[]>([])
  const selectedTransportationLayers = ref<string[]>([])
  // P5-18: internal library layers. Populated only while an internal user is
  // logged in (see `loadInternalLayers`); the public map never holds a
  // definition, a value, or a selection.
  const internalLayers = ref<LayerDefinition[]>([])
  const selectedInternalLayers = ref<string[]>([])
  const internalLayerValues = ref<Record<string, Record<string, number>>>({})
  /** Shaded state layers' numbers, by layer id then 2-digit state FIPS. Kept
   *  apart from the county values on purpose — see `MapLayerState.stateValues`. */
  const internalStateValues = ref<Record<string, Record<string, number>>>({})
  // P5-24: internal point layers — overlays with their own map sources; never
  // part of the scoring query.
  const internalFeatureLayers = ref<InternalFeatureLayer[]>([])
  const selectedInternalFeatureLayers = ref<string[]>([])
  /** Fetched feature collections per toggled point layer (feeds the entity rail). */
  const internalFeatureData = ref<Record<string, InternalFeatureCollection>>({})
  /**
   * RU-3: which view each drawn layer's row was last in, and which roll-up it
   * picked — per layer id, in THIS map's state and nowhere else.
   *
   * Not localStorage: it is a fact about one map on one page, the same as
   * which layers are on, and a reader who opens a second map must not find it
   * remembering the first one's choices. It is only consulted when nothing of
   * the layer is drawn — see `drawnRowViewOf` — so it can never disagree with
   * what is on the canvas.
   */
  const drawnRowViews = ref<Record<string, DrawnRowView>>({})
  const drawnRowPicks = ref<Record<string, string>>({})
  /** RU-3: the county each drawn overlay is narrowed to, by layer id. */
  const pointCountyFilters = ref<Record<string, string>>({})
  /** P5-28: the entity highlighted in the rail (marker click ↔ row click). */
  const activeEntity = ref<EntityRef | null>(null)
  /** MW-5: the canvas's own viewport — see `MapLayerState.viewport`. */
  const viewport = ref<{ center: [number, number]; zoom: number } | null>(null)

  const showContaminationChoropleth = ref(false)
  const showContaminationLayers = ref(false)
  const showDiversityChoropleth = ref(true) // Start with true since BLO layer is pre-selected

  const layerWeights = ref<Record<string, number>>({})
  const layerDirections = ref<Record<string, string>>({})
  const activeFilters = ref<ScoringFilter[]>(init.filters ? [...init.filters] : [])
  const activeLimit = ref<number | null>(init.limit ?? null)
  const regionStates = ref<string[]>(init.regionStates ? [...init.regionStates] : [])
  const only = ref<string[] | null>(init.only ?? null)

  // --- Repainting and host reactions -------------------------------------
  // There is no bus and no store: a mutator says "the layers changed" and
  // whoever is drawing them hears it. `MapCanvas` subscribes with `onRepaint`
  // (so a toggle repaints as synchronously as it did when both lived in one
  // component), and the public chrome subscribes with `onQueryApplied` for
  // the things only it cares about — leaving a walkthrough, opening the
  // ranking panel.
  const repaintHooks = new Set<() => void>()
  const queryHooks = new Set<(input: MapQueryInput) => void>()

  /** Tell every map drawing this state to re-read it. */
  const repaint = (): void => {
    for (const hook of repaintHooks) hook()
  }

  /** Subscribe a canvas; returns the unsubscribe for its unmount. */
  const onRepaint = (hook: () => void): (() => void) => {
    repaintHooks.add(hook)
    return () => repaintHooks.delete(hook)
  }

  /** Subscribe a host to "the query was replaced by a tool or a page". */
  const onQueryApplied = (hook: (input: MapQueryInput) => void): (() => void) => {
    queryHooks.add(hook)
    return () => queryHooks.delete(hook)
  }

  // --- Derivations -------------------------------------------------------

  // Computed property to track ALL selected layers across categories
  /**
   * Is this selected library layer a STATE layer (Nick, 2026-12-08)?
   *
   * A shaded state layer rides in `selectedInternalLayers` beside the county
   * ones, because to a reader it is the same kind of thing — one shaded
   * library layer with a legend — and every list, headline and legend reads
   * that array. What it is NOT is a term in a county score: it has one number
   * per state, so no county has a value for it, and the scoring engine's
   * missing-data penalty divides by the total declared weight. Weighing it
   * would quietly halve every county's composite.
   */
  const isStateLayerId = (layerId: string): boolean =>
    internalLayers.value.some(l => l.id === layerId && l.geometry === 'state')

  const allSelectedLayers = computed(() => {
    const layers = [
      ...selectedDemographicLayers.value,
      ...selectedEconomicLayers.value,
      ...selectedHousingLayers.value,
      ...selectedEquityLayers.value,
      ...selectedTransportationLayers.value,
      // Shaded state layers are deliberately not here — see `isStateLayerId`.
      ...selectedInternalLayers.value.filter(id => !isStateLayerId(id)),
    ].filter(layerId =>
      // Exclude BLO combined scores from multi-layer computation
      layerId !== 'combined_scores' && layerId !== 'combined_scores_v2'
    )

    // Add contamination if the choropleth is showing
    if (showContaminationChoropleth.value) {
      layers.push('contamination')
    }

    return layers
  })

  // Build reactive scoring query from selected layers + weights + directions
  const scoringQuery = computed<ScoringQuery>(() => {
    return allSelectedLayers.value.map(layerId => {
      const reg = LAYER_REGISTRY[layerId]
      return {
        layerId,
        weight: layerWeights.value[layerId] ?? 5,
        direction: (layerDirections.value[layerId] as 'higher_better' | 'lower_better') ?? reg?.direction ?? 'higher_better',
      }
    })
  })

  /** Phase 4d: name shown in the Lens header (and the pane's header) when no
   *  query is active. Reflects whatever single layer is rendering by default.
   *
   *  A shaded state layer is in no scoring query (`isStateLayerId`), so with
   *  only one on this used to fall through to "BLO Livability Index" over a
   *  map whose counties were not even drawn (2026-12-08). What is on screen
   *  then is the state wash, so it is named — in selection order, like the
   *  drawn overlays MW-4 names — and the index only when nothing else is.
   *  Several scored layers are named, not called the index they are not. */
  const activeLayerName = computed(() => {
    if (allSelectedLayers.value.length === 0) {
      const states = selectedInternalLayers.value
        .filter(isStateLayerId)
        .map(id => internalLayers.value.find(l => l.id === id)?.name ?? id)
      if (states.length) return states.join(' · ')
      return showContaminationChoropleth.value ? 'Contamination' : 'BLO Livability Index'
    }
    if (allSelectedLayers.value.length === 1) {
      return LAYER_REGISTRY[allSelectedLayers.value[0]]?.name ?? allSelectedLayers.value[0]
    }
    // Two or more are a score of their own, and never the BLO Livability Index.
    return scoredTitle(allSelectedLayers.value.map(id => LAYER_REGISTRY[id]?.name ?? id))
  })

  /**
   * Every county polygon's properties, by GEOID (DP-A9.1).
   *
   * The name lookup used to walk all 3,220 features on every call, and the
   * ranking panel calls it once per visible row while the rail calls it
   * again — so drawing one leaderboard was tens of thousands of linear
   * scans. One index, rebuilt only when the county file changes.
   */
  const countyFeatureProps = computed<Map<string, Record<string, unknown>>>(() => {
    const index = new Map<string, Record<string, unknown>>()
    for (const feature of countiesData.value?.features ?? []) {
      const props = (feature as any)?.properties
      const geoId = props?.GEOID
      if (typeof geoId === 'string') index.set(geoId, props)
    }
    return index
  })

  /**
   * The counties this map can actually DRAW (DP-A9.1).
   *
   * Empty until the county file lands, which callers must read as "not known
   * yet" and not as "nothing is drawable" — see `rankedCounties` below.
   */
  const drawnGeoIds = computed<Set<string>>(() => new Set(countyFeatureProps.value.keys()))

  // Initialize scoring engine
  const dataMaps: DataMaps = {
    diversityData,
    lifeExpectancyData,
    countyContaminationCounts,
    economicData,
    housingData,
    equityData,
    transportationData,
    internalLayerValues,
    knownCounties: drawnGeoIds,
  }

  const {
    scores: personalizedScores,
    rankedCounties: scoredCounties,
    filteredOutCountyIds,
  } = usePersonalizedScore(scoringQuery, dataMaps, activeFilters)

  /**
   * The ranking, minus every county this map cannot draw (DP-A9.1).
   *
   * The scoring engine's universe is the union of the keys of every dataset,
   * and three groups of those keys have no polygon in the shipped county
   * file: the territories' districts (the contamination dataset covers 62 of
   * them), the two Alaska census areas created after the file's vintage, and
   * Connecticut's nine planning regions — which sit in the data ALONGSIDE
   * the eight counties they replaced, so Connecticut was counted twice. Plus
   * one junk key (`combinedScores.statistics`) that was being ranked as a
   * place.
   *
   * "Territories with no geometry should not appear in the ranking at all
   * unless they are drawn" — and the rule generalises: a row a reader cannot
   * click through to on the map is not an answer, it is a FIPS code at the
   * bottom of a leaderboard. Which is exactly how it looked.
   *
   * Passes everything through while the county file is still in flight: an
   * empty index means "not known yet", and emptying the ranking during the
   * first two seconds would be a worse bug than the one being fixed.
   */
  const rankedCounties = computed(() => {
    const drawable = drawnGeoIds.value
    if (drawable.size === 0) return scoredCounties.value
    return scoredCounties.value.filter(c => drawable.has(c.geoId))
  })

  /** The county numbers this map scores from. Exposed so a page can score a
   *  DIFFERENT query against the same data without disturbing this one — the
   *  weight editor's baseline (P9-6c). */
  const scoringData = dataMaps

  /** Ranked counties after the explicit subset and the display limit. */
  const limitedRankedCounties = computed(() => {
    const subset = only.value ? new Set(only.value) : null
    const rows = subset ? rankedCounties.value.filter(c => subset.has(c.geoId)) : rankedCounties.value
    const limit = activeLimit.value
    if (limit == null) return rows
    return rows.slice(0, limit)
  })

  /** Phase 4c: GEOIDs of the top-N counties when a limit is active. Drives
   *  choropleth dim logic (non-top-N counties render at reduced alpha) and
   *  the walkthrough overlays (set outline + numbered markers).
   *  Empty when nothing narrows the map — the choropleth renders normally.
   *  P6-10: an explicit `only` subset is itself the answer, with or without
   *  a scoring query, so it short-circuits the limit. */
  const topNGeoIds = computed<Set<string>>(() => {
    if (only.value) return new Set(only.value)
    if (activeLimit.value == null) return new Set()
    if (allSelectedLayers.value.length < 1) return new Set()
    return new Set(limitedRankedCounties.value.map(c => c.geoId))
  })

  // --- Reading values ----------------------------------------------------

  /**
   * The county's name, from the one place that knows how to build one
   * (`lib/countyNames`): a dataset's own full name, else the polygon's
   * `NAME` plus whatever suffix its `LSAD` dictates — Parish in Louisiana,
   * Municipio in Puerto Rico — else the table of places we hold no polygon
   * for, else the GEOID.
   *
   * The polygon branch is why this is not just `countyNameFor(geoId)`: the
   * geometry ships "Acadia" and "15", never "Acadia Parish".
   */
  const getCountyName = (geoId: string): string => {
    const fromData =
      diversityData.value[geoId]?.countyName ||
      economicData.value[geoId]?.county_name ||
      housingData.value[geoId]?.county_name ||
      null
    return countyNameFor(geoId, fromData, countyFeatureProps.value.get(geoId) as CountyFeatureName | undefined)
  }

  /** Resolve a state name from diversityData (which carries STNAME). */
  const getStateName = (geoId: string): string => {
    return diversityData.value[geoId]?.stateName || ''
  }

  /** Look up the raw value for a layer in the appropriate data map.
   *  Mirrors `getRawLayerValue` from the tooltip closure but takes geoId
   *  as a parameter so it can be used outside that closure (e.g. by
   *  CountyRail). Returns undefined when the layer or county is missing. */
  const getRawLayerValueFor = (layerId: string, geoId: string): any => {
    const reg = LAYER_REGISTRY[layerId]
    if (!reg) return undefined
    if (isInternalLayerId(layerId)) return internalLayerValues.value[layerId]?.[geoId]
    const key = reg.dataKey
    switch (layerId) {
      case 'combined_scores_v2':
        return combinedScoresV2Data.value[geoId]?.blo_score_v2
      case 'diversity_index':
        return diversityData.value[geoId]?.diversityIndex
      case 'pct_Black':
        return diversityData.value[geoId]?.pct_Black
      case 'life_expectancy':
        return lifeExpectancyData.value[geoId]?.lifeExpectancy
      case 'contamination': {
        const c = countyContaminationCounts[geoId] as any
        return typeof c === 'number' ? c : c?.total
      }
      case 'avg_weekly_wage':
      case 'median_income_by_race':
        return (economicData.value[geoId] as any)?.[key]
      case 'median_home_value':
      case 'median_property_tax':
      case 'homeownership_by_race':
        return (housingData.value[geoId] as any)?.[key]
      case 'poverty_by_race':
      case 'black_progress_index':
        return (equityData.value[geoId] as any)?.[key]
      case 'commute_time':
      case 'drove_alone':
      case 'public_transit':
        return (transportationData.value[geoId] as any)?.[key]
      default:
        return undefined
    }
  }

  /** See `MapLayerState.noData`. */
  const noDataGeoIds = computed<ReadonlySet<string>>(() => {
    const none: ReadonlySet<string> = new Set()
    const scored = allSelectedLayers.value
    let isBlank: (geoId: string) => boolean
    if (scored.length >= 2) {
      // A library layer still on its way is not a layer with nothing in it.
      if (scored.some(id => isInternalLayerId(id) && !internalLayerValues.value[id])) return none
      const scores = personalizedScores.value
      isBlank = geoId => {
        const county = scores.get(geoId)
        return !county || (county.score === null && !county.filteredOut)
      }
    } else {
      // The index is drawn from its own column and is in no scoring query.
      const layerId = scored[0] ?? selectedDemographicLayers.value[0]
      if (!layerId) return none
      isBlank = geoId => !hasCountyValue(layerId, getRawLayerValueFor(layerId, geoId), geoId)
    }
    const blank = [...drawnGeoIds.value].filter(isBlank)
    // Nothing anywhere is a file that has not landed, not a map with no data.
    return blank.length === drawnGeoIds.value.size ? none : new Set(blank)
  })

  /** The 2-letter state code for a GEOID. The GEOID's own FIPS prefix answers
   *  it outright (P6-19's one state table); `diversityData`'s STNAME is the
   *  fallback for a geo id that is not a county code. */
  const stateAbbrFromGeo = (geoId: string): string => {
    const fromFips = stateCodeForFips(String(geoId).padStart(5, '0').slice(0, 2))
    if (fromFips) return fromFips
    const name = getStateName(geoId)
    return stateCodeFor(name) || name.substring(0, 2).toUpperCase()
  }

  /**
   * The top ranked counties as the chat's `set_query_state` narrates them.
   * Applies the region filter the same way the ranking panel does, so the
   * tool_result and the panel cannot disagree (`rankedCounties` itself has no
   * region concept).
   */
  const topRankedCounties = (limit: number): RankedCountyInfo[] => {
    const region = regionStates.value.length > 0
      ? new Set(regionStates.value.map(s => s.toUpperCase()))
      : null
    const eligible = region
      ? rankedCounties.value.filter(c => region.has(stateAbbrFromGeo(c.geoId).toUpperCase()))
      : rankedCounties.value
    return eligible.slice(0, limit).map((c, i) => ({
      rank: i + 1,
      geoId: c.geoId,
      name: getCountyName(c.geoId),
      state: diversityData.value[c.geoId]?.stateName || '',
      score: c.score ?? 0,
    }))
  }

  // --- Mutators ----------------------------------------------------------

  const updateLayerWeight = (layerId: string, weight: number) => {
    layerWeights.value = { ...layerWeights.value, [layerId]: weight }
  }

  const updateLayerDirection = (layerId: string, direction: string) => {
    layerDirections.value = { ...layerDirections.value, [layerId]: direction }
  }

  /** Phase 4b: manual threshold filter edit from LayerControls.
   *  Replaces any existing filter for this layer; null removes it. */
  const updateLayerFilter = (layerId: string, filter: ScoringFilter | null) => {
    const others = activeFilters.value.filter(f => f.layerId !== layerId)
    activeFilters.value = filter ? [...others, filter] : others
  }

  /** Clear threshold filters without changing the scoring query or selected layers */
  const clearActiveFilters = () => {
    activeFilters.value = []
  }

  /** Clear BLO precomputed layer when user selects a different layer */
  const clearBLO = () => {
    const bloIdx = selectedDemographicLayers.value.indexOf('combined_scores_v2')
    if (bloIdx !== -1) selectedDemographicLayers.value.splice(bloIdx, 1)
    const bloLayer = demographicLayers.find(l => l.id === 'combined_scores_v2')
    if (bloLayer) bloLayer.visible = false
  }

  /** Check if BLO composite is the only selected layer (precomputed mode) */
  const isBLOPrecomputedMode = () => {
    return selectedDemographicLayers.value.length === 1 &&
      selectedDemographicLayers.value[0] === 'combined_scores_v2' &&
      selectedEconomicLayers.value.length === 0 &&
      selectedHousingLayers.value.length === 0 &&
      selectedEquityLayers.value.length === 0 &&
      selectedTransportationLayers.value.length === 0 &&
      !showContaminationChoropleth.value
  }

  const toggleDemographicLayer = (layerId: string) => {
    debugLog('TOGGLING ' + layerId)
    const layer = demographicLayers.find((l) => l.id === layerId)
    if (!layer) return

    if (layerId === 'combined_scores' || layerId === 'combined_scores_v2') {
      // BLO toggle: simple on/off for precomputed view
      if (selectedDemographicLayers.value.includes(layerId)) {
        selectedDemographicLayers.value = selectedDemographicLayers.value.filter(id => id !== layerId)
        layer.visible = false
      } else {
        selectedDemographicLayers.value.push(layerId)
        layer.visible = true
      }
    } else {
      const currentIndex = selectedDemographicLayers.value.indexOf(layerId)

      if (currentIndex === -1) {
        if (isBLOPrecomputedMode()) clearBLO()
        selectedDemographicLayers.value.push(layerId)
        layer.visible = true
      } else {
        selectedDemographicLayers.value.splice(currentIndex, 1)
        layer.visible = false
      }
    }

    showDiversityChoropleth.value = selectedDemographicLayers.value.length > 0
    repaint()
  }

  /** The four categories that behave identically: on unless already on, and
   *  BLO's precomputed view steps aside for the first of them. */
  const toggleCategoryLayer = (
    defs: { id: string; visible: boolean }[],
    selected: Ref<string[]>,
    layerId: string,
  ) => {
    const layer = defs.find((l) => l.id === layerId)
    if (!layer) return

    const currentIndex = selected.value.indexOf(layerId)

    if (currentIndex === -1) {
      if (isBLOPrecomputedMode()) clearBLO()
      selected.value.push(layerId)
      layer.visible = true
    } else {
      selected.value.splice(currentIndex, 1)
      layer.visible = false
    }

    showDiversityChoropleth.value = selected.value.length > 0 || selectedDemographicLayers.value.length > 0
    repaint()
  }

  const toggleEconomicLayer = (layerId: string) =>
    toggleCategoryLayer(economicLayers, selectedEconomicLayers, layerId)
  const toggleHousingLayer = (layerId: string) =>
    toggleCategoryLayer(housingLayers, selectedHousingLayers, layerId)
  const toggleEquityLayer = (layerId: string) =>
    toggleCategoryLayer(equityLayers, selectedEquityLayers, layerId)
  const toggleTransportationLayer = (layerId: string) =>
    toggleCategoryLayer(transportationLayers, selectedTransportationLayers, layerId)

  const toggleContaminationChoropleth = () => {
    if (!showContaminationChoropleth.value && isBLOPrecomputedMode()) {
      // Was expandBLOPreset() — that function became clearBLO() in the
      // "simplify BLO toggle" commit (5d2cb3f) and this call site was missed,
      // leaving a runtime ReferenceError. Matches the other toggle handlers.
      clearBLO()
    }
    showContaminationChoropleth.value = !showContaminationChoropleth.value
    repaint()
  }

  /**
   * Reset the scoring query back to the BLO Livability Index default:
   * selected layers, weights, directions, filters and limit. The public
   * map's own reset (`clearActiveQuery`) adds its chrome to this.
   */
  const resetQueryScoring = () => {
    selectedDemographicLayers.value = ['combined_scores_v2']
    selectedEconomicLayers.value = []
    selectedHousingLayers.value = []
    selectedEquityLayers.value = []
    selectedTransportationLayers.value = []
    selectedInternalLayers.value = []
    showContaminationChoropleth.value = false
    demographicLayers.forEach(l => { l.visible = l.id === 'combined_scores_v2' })
    economicLayers.forEach(l => { l.visible = false })
    housingLayers.forEach(l => { l.visible = false })
    equityLayers.forEach(l => { l.visible = false })
    transportationLayers.forEach(l => { l.visible = false })
    layerWeights.value = {}
    layerDirections.value = {}
    activeFilters.value = []
    activeLimit.value = null
    regionStates.value = []
    only.value = null
    showDiversityChoropleth.value = true
  }

  /**
   * Apply a whole query state in one call — the `set_query_state` tool, a
   * saved view's replay, and (soon) a page handing its own filtered rows to a
   * submap all land here. Nothing merges with what was showing: the input is
   * the desired state.
   */
  const applyQueryState = (input: MapQueryInput): void => {
    // Empty layers = explicit clear of the scoring query (set_query_state
    // tool contract: "Empty array clears scoring"). Reset to the BLO
    // default, but still honour filters/limit/region from the same call so a
    // region-only follow-up composes instead of silently no-oping.
    if (!input.layers || input.layers.length === 0) {
      resetQueryScoring()
      if (input.filters !== undefined) activeFilters.value = [...input.filters]
      activeLimit.value = typeof input.limit === 'number' ? input.limit : null
      if (input.regionStates !== undefined) regionStates.value = [...input.regionStates]
      if (input.only !== undefined) only.value = input.only ? [...input.only] : null
      repaint()
      for (const hook of queryHooks) hook(input)
      return
    }

    // Clear everything
    selectedDemographicLayers.value = []
    selectedEconomicLayers.value = []
    selectedHousingLayers.value = []
    selectedEquityLayers.value = []
    selectedTransportationLayers.value = []
    selectedInternalLayers.value = []
    showContaminationChoropleth.value = false
    demographicLayers.forEach(l => { l.visible = false })
    economicLayers.forEach(l => { l.visible = false })
    housingLayers.forEach(l => { l.visible = false })
    equityLayers.forEach(l => { l.visible = false })
    transportationLayers.forEach(l => { l.visible = false })

    const newWeights: Record<string, number> = {}
    const newDirections: Record<string, string> = {}

    for (const layer of input.layers) {
      newWeights[layer.layerId] = layer.weight
      // Cast: direction can be undefined (UI-selected layers in a snapshot
      // replay). Storing undefined here is pre-existing behavior — every
      // consumer reads with `?? registry default`, so it's indistinguishable
      // from the key being absent.
      newDirections[layer.layerId] = layer.direction as string

      // Route to the correct category array
      const demoLayer = demographicLayers.find(l => l.id === layer.layerId)
      if (demoLayer) {
        selectedDemographicLayers.value.push(layer.layerId)
        demoLayer.visible = true
        continue
      }
      const econLayer = economicLayers.find(l => l.id === layer.layerId)
      if (econLayer) {
        selectedEconomicLayers.value.push(layer.layerId)
        econLayer.visible = true
        continue
      }
      const housLayer = housingLayers.find(l => l.id === layer.layerId)
      if (housLayer) {
        selectedHousingLayers.value.push(layer.layerId)
        housLayer.visible = true
        continue
      }
      const eqLayer = equityLayers.find(l => l.id === layer.layerId)
      if (eqLayer) {
        selectedEquityLayers.value.push(layer.layerId)
        eqLayer.visible = true
        continue
      }
      const transLayer = transportationLayers.find(l => l.id === layer.layerId)
      if (transLayer) {
        selectedTransportationLayers.value.push(layer.layerId)
        transLayer.visible = true
        continue
      }
      if (layer.layerId === 'contamination') {
        showContaminationChoropleth.value = true
        continue
      }
      // P5-18: internal layers route by id prefix; unknown ids (logged out, or
      // a layer that no longer exists) are dropped silently.
      if (isInternalLayerId(layer.layerId) && internalLayers.value.some(l => l.id === layer.layerId)) {
        selectedInternalLayers.value.push(layer.layerId)
        void ensureInternalLayerValues(layer.layerId)
      }
    }

    layerWeights.value = newWeights
    layerDirections.value = newDirections

    // Phase 4a: apply filters and limit from the response.
    // Phase 4b: distinguish "the caller didn't touch filters" (undefined →
    // preserve) from "explicitly cleared" (empty array → clear).
    if (input.filters !== undefined) {
      activeFilters.value = [...input.filters]
    }
    activeLimit.value = typeof input.limit === 'number' ? input.limit : null
    if (input.regionStates !== undefined) regionStates.value = [...input.regionStates]
    if (input.only !== undefined) only.value = input.only ? [...input.only] : null

    showDiversityChoropleth.value = true
    // A scored selection means the county fill must show. A pane that opened
    // bare (`applyBare` turned the fill off) and then received its real layer
    // once the manifest arrived stayed invisible without this (2026-12-08).
    showDiversityChoropleth.value = true
    repaint()
    for (const hook of queryHooks) hook(input)
  }

  // --- Internal layers (P5-18 / P5-24) -----------------------------------
  // Manifest → runtime registry entries while logged in; values fetched lazily
  // on first toggle (or on saved-view restore); everything torn down on logout
  // so the public map is byte-identical to today.

  /**
   * One shaded layer's numbers, fetched once and filed by geography.
   *
   * The same route and the same loader for both — a county layer's values
   * come back keyed by GEOID, a state layer's by 2-digit FIPS, and the
   * payload's own `geometry` says which. The STORE is what differs, and it
   * has to (see `MapLayerState.stateValues`).
   */
  const ensureInternalLayerValues = async (layerId: string): Promise<void> => {
    const state = isStateLayerId(layerId)
    const store = state ? internalStateValues : internalLayerValues
    if (store.value[layerId]) return
    try {
      const loaded = await fetchInternalLayerValues(slugFromLayerId(layerId))
      // Still logged in and still registered? (logout may have raced the fetch)
      if (!internalLayers.value.some(l => l.id === layerId)) return
      applyLayerRange(layerId, loaded.range)
      store.value = { ...store.value, [layerId]: loaded.values }
      repaint()
    } catch (err) {
      console.warn('[layers] internal layer values failed:', err instanceof Error ? err.message : err)
    }
  }

  const toggleInternalLayer = (layerId: string) => {
    if (!internalLayers.value.some(l => l.id === layerId)) return
    const idx = selectedInternalLayers.value.indexOf(layerId)
    if (idx === -1) {
      if (isBLOPrecomputedMode()) clearBLO()
      selectedInternalLayers.value.push(layerId)
      void ensureInternalLayerValues(layerId)
      // RU-3: a roll-up going on IS the choice of which roll-up, wherever it
      // was pressed — the nested row under the point layer, the chat's
      // `show_layer`, a deep link. Recording it here rather than in the row
      // is what makes the nested rows act as that choice without any list
      // knowing it is making one.
      rememberRollupPick(layerId)
    } else {
      selectedInternalLayers.value.splice(idx, 1)
    }
    // The one line its sibling toggles always had. Without it a county layer
    // switched on from a pane that opened bare (`applyBare` turns the
    // choropleth off) loads its values and stays invisible (2026-12-08).
    showDiversityChoropleth.value = allSelectedLayers.value.length > 0 || selectedDemographicLayers.value.length > 0
    repaint()
  }

  // --- RU-3: one row, two views -----------------------------------------
  //
  // A point layer answers *where things are*; its roll-up answers *how many
  // are here*. They are two readings of ONE dataset, so they are one row with
  // one checkbox and a switch, not two rows a reader has to know are related.
  // Everything below writes to the two selections that already exist.

  /** This drawn layer's roll-up measures, in manifest order. */
  const rollupsForLayer = (layerId: string): LayerDefinition[] =>
    rollupsOf(internalLayers.value as RollupLike[], layerId) as LayerDefinition[]

  /** Its roll-ups that are selected right now. */
  const selectedRollupsOf = (layerId: string): string[] => {
    const rollups = new Set(rollupsForLayer(layerId).map(def => def.id))
    return selectedInternalLayers.value.filter(id => rollups.has(id))
  }

  /**
   * Which view the row shows.
   *
   * Read off what is DRAWN first, so the control can never contradict the
   * canvas: a selected roll-up of this layer is the county view (which is
   * exactly the rule that makes `applyQueryState` and a saved view round-trip
   * it), the overlay is the points view, and only with neither on does the
   * remembered choice decide what the checkbox would turn on.
   */
  const drawnRowViewOf = (layerId: string): DrawnRowView => {
    if (selectedRollupsOf(layerId).length > 0) return 'county'
    if (selectedInternalFeatureLayers.value.includes(layerId)) return 'points'
    return drawnRowViews.value[layerId] ?? 'points'
  }

  /** The roll-up the county view would draw: the one last picked, else the
   *  count, else the layer's first. Null for a layer with no roll-ups. */
  const pickedRollupOf = (layerId: string): string | null => {
    const rollups = rollupsForLayer(layerId)
    const picked = drawnRowPicks.value[layerId]
    if (picked && rollups.some(def => def.id === picked)) return picked
    return defaultRollupOf(rollups as RollupLike[], layerId)?.id ?? null
  }

  /** A roll-up just went on: remember it, and that this row is in the county
   *  view. A no-op for every id that is not one. */
  const rememberRollupPick = (layerId: string): void => {
    const def = internalLayers.value.find(l => l.id === layerId)
    const parent = def?.parent
    if (!parent || def?.origin !== 'rollup') return
    drawnRowPicks.value = { ...drawnRowPicks.value, [parent]: layerId }
    drawnRowViews.value = { ...drawnRowViews.value, [parent]: 'county' }
  }

  /** RU-3: drop the county narrowing on one overlay. */
  const clearPointCountyFilter = (pointLayerId: string): void => {
    if (!(pointLayerId in pointCountyFilters.value)) return
    const { [pointLayerId]: _dropped, ...rest } = pointCountyFilters.value
    pointCountyFilters.value = rest
    repaint()
  }

  /**
   * Points | By county.
   *
   * The two views are exclusive THROUGH THIS CONTROL and only through it:
   * pressing one takes the other down, so a reader cannot be left with a
   * choropleth under the dots they thought they had switched away from. A
   * nested roll-up row checked while the overlay is on is a different act —
   * two layers, deliberately — and is left alone.
   *
   * With nothing of the layer drawn this only remembers, because there is no
   * view to switch: the checkbox is what turns the row on, and it will open
   * in whichever view was chosen here.
   */
  const setDrawnRowView = (layerId: string, view: DrawnRowView): void => {
    if (!internalFeatureLayers.value.some(l => l.id === layerId)) return
    const selectedRollups = selectedRollupsOf(layerId)
    const pointsOn = selectedInternalFeatureLayers.value.includes(layerId)
    drawnRowViews.value = { ...drawnRowViews.value, [layerId]: view }
    if (!pointsOn && selectedRollups.length === 0) return
    if (view === 'county') {
      const pick = pickedRollupOf(layerId)
      // A layer with no roll-up has no county view to offer, and taking its
      // points away to show nothing would be worse than refusing.
      if (!pick) return
      if (pointsOn) toggleInternalFeatureLayer(layerId)
      clearPointCountyFilter(layerId)
      if (!selectedInternalLayers.value.includes(pick)) toggleInternalLayer(pick)
      return
    }
    for (const id of selectedRollups) toggleInternalLayer(id)
    if (!pointsOn) toggleInternalFeatureLayer(layerId)
  }

  /** The row's one checkbox: off takes down whatever this layer has drawn and
   *  remembers the view it was in; on draws it in that view again. */
  const toggleDrawnRow = (layerId: string): void => {
    if (!internalFeatureLayers.value.some(l => l.id === layerId)) return
    const selectedRollups = selectedRollupsOf(layerId)
    const pointsOn = selectedInternalFeatureLayers.value.includes(layerId)
    if (pointsOn || selectedRollups.length > 0) {
      drawnRowViews.value = {
        ...drawnRowViews.value,
        [layerId]: selectedRollups.length > 0 ? 'county' : 'points',
      }
      for (const id of selectedRollups) toggleInternalLayer(id)
      if (pointsOn) toggleInternalFeatureLayer(layerId)
      clearPointCountyFilter(layerId)
      return
    }
    if (drawnRowViewOf(layerId) === 'county') {
      const pick = pickedRollupOf(layerId)
      if (pick) {
        toggleInternalLayer(pick)
        return
      }
    }
    toggleInternalFeatureLayer(layerId)
  }

  /**
   * RU-3's drill-through: the county tooltip's "show them".
   *
   * Switch the row to its points and narrow them to the county that was
   * clicked. The FRAMING is the canvas's — it holds the polygons — so this is
   * only the selection half, which is also why a test can assert it without a
   * map.
   */
  const showPointsInCounty = (pointLayerId: string, geoId: string): void => {
    if (!geoId || !internalFeatureLayers.value.some(l => l.id === pointLayerId)) return
    setDrawnRowView(pointLayerId, 'points')
    if (!selectedInternalFeatureLayers.value.includes(pointLayerId)) {
      toggleInternalFeatureLayer(pointLayerId)
    }
    pointCountyFilters.value = { ...pointCountyFilters.value, [pointLayerId]: geoId }
    repaint()
  }

  /** The reverse link, from a point's popup: show this dataset by county. */
  const showCountyRollup = (pointLayerId: string): void => {
    if (!internalFeatureLayers.value.some(l => l.id === pointLayerId)) return
    setDrawnRowView(pointLayerId, 'county')
    const pick = pickedRollupOf(pointLayerId)
    if (pick && !selectedInternalLayers.value.includes(pick)) toggleInternalLayer(pick)
    clearPointCountyFilter(pointLayerId)
  }

  /** Every drawn layer's row, derived — see `MapLayerState.drawnRows`. */
  const drawnRows = computed<Record<string, DrawnRowState>>(() => {
    const out: Record<string, DrawnRowState> = {}
    for (const layer of internalFeatureLayers.value) {
      const rollups = rollupsForLayer(layer.id).map(def => def.id)
      out[layer.id] = {
        view: drawnRowViewOf(layer.id),
        on:
          selectedInternalFeatureLayers.value.includes(layer.id) ||
          rollups.some(id => selectedInternalLayers.value.includes(id)),
        rollups,
        county: pointCountyFilters.value[layer.id] ?? '',
      }
    }
    return out
  })

  /** "Shelby County, TN" — the words the chip, the popup, the ranking row,
   *  the rail and the county table all use (DP-A9.1). */
  const countyLabel = (geoId: string): string => countyLabelFor(geoId, getCountyName(geoId))

  /** Switch a point overlay on or off. The map side of it — the source, the
   *  clusters, the popup — is `MapCanvas`, which watches this selection. */
  const toggleInternalFeatureLayer = (layerId: string) => {
    if (!internalFeatureLayers.value.some(l => l.id === layerId)) return
    const idx = selectedInternalFeatureLayers.value.indexOf(layerId)
    if (idx === -1) {
      selectedInternalFeatureLayers.value.push(layerId)
    } else {
      selectedInternalFeatureLayers.value.splice(idx, 1)
      const { [layerId]: _dropped, ...rest } = internalFeatureData.value
      internalFeatureData.value = rest
      if (activeEntity.value?.layerId === layerId) activeEntity.value = null
    }
  }

  /** Make exactly these point layers active (saved-view restore). */
  const setInternalFeatureLayers = (ids: string[]) => {
    const wanted = ids.filter(id => internalFeatureLayers.value.some(l => l.id === id))
    for (const id of [...selectedInternalFeatureLayers.value]) {
      if (!wanted.includes(id)) toggleInternalFeatureLayer(id)
    }
    for (const id of wanted) {
      if (!selectedInternalFeatureLayers.value.includes(id)) toggleInternalFeatureLayer(id)
    }
  }

  /**
   * MW-4: start bare — these overlays, on the basemap, and nothing scored.
   *
   * Nick's decision: *a point-only view starts without the BLO Livability
   * Index*. The index stays one switch away, and so do the library's other
   * layers; what it must not be is the thing already drawn under a reader's
   * points, which is what every pane for a point layer did.
   *
   * The reason this is its own function, and the one rule it must keep:
   * **`resetQueryScoring` is not touched.** That function restores the public
   * map's default and is shared by the chat's `set_query_state` tool and
   * saved-view replay, where "no layers" really does mean "back to the
   * index". Changing it to clear instead would have made a pane's problem
   * into a lie told to two other callers — so the default stays, and a pane
   * asks for a bare start explicitly.
   *
   * `sites` marks contamination site overlays visible. A canvas puts the
   * visible ones on its style when it mounts (each one fetches its own
   * GeoJSON), which is precisely the moment a bare start happens; switching
   * one on under a canvas that is already up stays `toggleContaminationLayer`
   * on the canvas, as it always was.
   */
  const applyBare = (input: BareMapInput): void => {
    selectedDemographicLayers.value = []
    selectedEconomicLayers.value = []
    selectedHousingLayers.value = []
    selectedEquityLayers.value = []
    selectedTransportationLayers.value = []
    selectedInternalLayers.value = []
    demographicLayers.forEach(l => { l.visible = false })
    economicLayers.forEach(l => { l.visible = false })
    housingLayers.forEach(l => { l.visible = false })
    equityLayers.forEach(l => { l.visible = false })
    transportationLayers.forEach(l => { l.visible = false })
    showContaminationChoropleth.value = false
    // The flag the canvas reads as "the reader wants a choropleth". Nothing
    // is scored, so there is nothing for one to show.
    showDiversityChoropleth.value = false
    layerWeights.value = {}
    layerDirections.value = {}
    activeFilters.value = []
    activeLimit.value = null
    regionStates.value = []
    only.value = null
    const sites = input.sites ?? []
    for (const layer of contaminationLayers) layer.visible = sites.includes(layer.id)
    // RU-3: a whole-state replacement must not leave an overlay narrowed to a
    // county nobody in this request mentioned.
    pointCountyFilters.value = {}
    setInternalFeatureLayers(input.points)
    repaint()
  }

  /** Wait (up to 10 s) for a point layer's features to land after it was
   *  switched on. Callers that need the data — the deep link's frame, the
   *  chat tool's fly-to, a `?focus=` label — all go through here. */
  const waitForPointData = async (layerId: string): Promise<InternalFeatureCollection | null> => {
    for (let i = 0; i < 50 && !internalFeatureData.value[layerId]; i++) {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    return internalFeatureData.value[layerId] ?? null
  }

  const loadInternalLayers = async (): Promise<void> => {
    try {
      const manifest = await sharedManifest()
      internalLayers.value = registerInternalLayers(manifest, instanceId)
      internalFeatureLayers.value = featureLayersFrom(manifest)
    } catch (err) {
      console.warn('[layers] internal layer manifest failed:', err instanceof Error ? err.message : err)
      internalLayers.value = []
    }
  }

  /**
   * Logout, or this map going away. `clearCache` is false when only this
   * instance is leaving: the manifest and values caches are shared, and
   * another map in the page may still be reading them.
   */
  const teardownInternalLayers = (clearCache = true) => {
    const hadSelection = selectedInternalLayers.value.length > 0
    selectedInternalFeatureLayers.value = []
    internalFeatureLayers.value = []
    internalFeatureData.value = {}
    // RU-3: the row's remembered view is a fact about layers this session can
    // see, and nothing internal may outlive the session.
    drawnRowViews.value = {}
    drawnRowPicks.value = {}
    pointCountyFilters.value = {}
    activeEntity.value = null
    selectedInternalLayers.value = []
    internalLayers.value = []
    internalLayerValues.value = {}
    internalStateValues.value = {}
    unregisterInternalLayers(instanceId)
    if (clearCache) clearInternalLayerCache()
    if (hadSelection) repaint()
  }

  // --- The two facades a canvas takes as props ---------------------------

  const layers: MapLayerState = {
    demographic: selectedDemographicLayers,
    economic: selectedEconomicLayers,
    housing: selectedHousingLayers,
    equity: selectedEquityLayers,
    transportation: selectedTransportationLayers,
    internal: selectedInternalLayers,
    points: selectedInternalFeatureLayers,
    contaminationChoropleth: showContaminationChoropleth,
    allContaminationSites: showContaminationLayers,
    diversityChoropleth: showDiversityChoropleth,
    definitions,
    internalDefinitions: internalLayers,
    pointDefinitions: internalFeatureLayers,
    internalValues: internalLayerValues,
    stateValues: internalStateValues,
    pointData: internalFeatureData,
    drawnRows,
    pointCountyFilters,
    countyLabel,
    rawValue: getRawLayerValueFor,
    noData: noDataGeoIds,
    reload: loadInternalLayers,
    showPointsInCounty,
    showCountyRollup,
    clearPointCountyFilter,
    activeEntity,
    viewport,
    all: allSelectedLayers,
    activeName: activeLayerName,
    toggle: {
      demographic: toggleDemographicLayer,
      economic: toggleEconomicLayer,
      housing: toggleHousingLayer,
      equity: toggleEquityLayer,
      transportation: toggleTransportationLayer,
      internal: toggleInternalLayer,
      points: toggleInternalFeatureLayer,
      contaminationChoropleth: toggleContaminationChoropleth,
      drawnRow: toggleDrawnRow,
      drawnRowView: setDrawnRowView,
    },
  }

  const query: MapQueryState = {
    weights: layerWeights,
    directions: layerDirections,
    filters: activeFilters,
    limit: activeLimit,
    regionStates,
    only,
    scoring: scoringQuery,
    scores: personalizedScores,
    ranked: rankedCounties,
    limitedRanked: limitedRankedCounties,
    topNGeoIds,
    apply: applyQueryState,
    applyBare,
    reset: resetQueryScoring,
    topRanked: topRankedCounties,
    repaint,
    onRepaint,
  }

  // Anything a caller named up front is applied through the same path a tool
  // takes, so there is one definition of "show these layers".
  if (init.layers && init.layers.length > 0) {
    applyQueryState({
      layers: init.layers.map(layerId => ({ layerId, weight: 5 })),
      filters: activeFilters.value,
      limit: activeLimit.value,
      regionStates: regionStates.value,
      only: only.value,
    })
  }

  return {
    instanceId,
    data,
    layers,
    query,
    scoringData,
    // Reading
    getCountyName,
    getStateName,
    /** DP-A9.1: the counties this map can draw. Empty means the county file
     *  has not landed yet, never "none". */
    drawnGeoIds,
    getRawLayerValueFor,
    stateAbbrFromGeo,
    topRankedCounties,
    filteredOutCountyIds,
    // Writing
    repaint,
    onRepaint,
    onQueryApplied,
    applyQueryState,
    applyBare,
    resetQueryScoring,
    clearActiveFilters,
    updateLayerWeight,
    updateLayerDirection,
    updateLayerFilter,
    toggleDemographicLayer,
    toggleEconomicLayer,
    toggleHousingLayer,
    toggleEquityLayer,
    toggleTransportationLayer,
    toggleContaminationChoropleth,
    toggleInternalLayer,
    toggleInternalFeatureLayer,
    toggleDrawnRow,
    setDrawnRowView,
    showPointsInCounty,
    showCountyRollup,
    clearPointCountyFilter,
    setInternalFeatureLayers,
    waitForPointData,
    ensureInternalLayerValues,
    loadInternalLayers,
    teardownInternalLayers,
  }
}

export type MapState = ReturnType<typeof useMapState>


// --- DP-B4: a map, as a framing --------------------------------------------

/**
 * Everything DRAWN on this map, in the order a reader would read it off the
 * screen: the scored county layers, the drawn overlays, then the
 * contamination site layers that are on.
 *
 * Deliberately NOT `query.scoring.value`: that computed excludes the
 * precomputed BLO index, because the index is not part of a WEIGHTED FORMULA
 * — it is drawn straight from its own column. But it is still drawn, and
 * "everything drawn" is what a saved framing and a scratch are both about.
 */
export function scoredLayerIdsOf(layers: MapLayerState): string[] {
  const ids = [
    ...layers.demographic.value,
    ...layers.economic.value,
    ...layers.housing.value,
    ...layers.equity.value,
    ...layers.transportation.value,
    ...layers.internal.value,
  ]
  if (layers.contaminationChoropleth.value) ids.push('contamination')
  return ids
}

/** The contamination site overlays that are on — drawn, never scored. */
export function siteLayerIdsOf(layers: MapLayerState): string[] {
  return layers.definitions.contamination.filter(l => l.visible).map(l => l.id)
}

/** Everything drawn: scored, then the point/line/state overlays, then the
 *  site layers. The list a set would hold if this map became one. */
export function drawnLayerIdsOf(layers: MapLayerState): string[] {
  return [...scoredLayerIdsOf(layers), ...layers.points.value, ...siteLayerIdsOf(layers)]
}

/**
 * A drawn layer's own name: the library's manifest first (county, then
 * point/line/state), then the contamination site's own name, then the public
 * registry. The order `PaneLens` reads a name in.
 */
export function layerNameOf(layers: MapLayerState, id: string): string {
  return (
    layers.internalDefinitions.value.find(d => d.id === id)?.name ??
    layers.pointDefinitions.value.find(d => d.id === id)?.name ??
    layers.definitions.contamination.find(d => d.id === id)?.name ??
    LAYER_REGISTRY[id]?.name ??
    id
  )
}

/**
 * This map, as the framing a set carries and a scratch stores (DP-B4).
 *
 * ONE builder, because there are now three callers and they must not
 * disagree about what "this map" means: `SaveAsSetControl` (Save as working
 * set), `useScratch` (the 2-second autosave), and the current-set bar's
 * "Start a set from this page". It was inline in the first of those until
 * the second arrived.
 *
 * `framing.layers` can be empty and that is legitimate — MW-4's bare start
 * means a map can be showing only points with nothing scored, which is
 * exactly what `parseFraming` was relaxed for, server-side.
 */
export function framingOf(
  layers: MapLayerState,
  query: MapQueryState,
  focus: MapFocus | null = null,
): SetFraming {
  const scoring = new Map(query.scoring.value.map(l => [l.layerId, l]))
  const pointIds = [...layers.points.value]
  return {
    layers: scoredLayerIdsOf(layers).map(layerId => {
      // The index carries no weight of its own, since it never entered the
      // formula: a nominal 5 and its registry direction, the same fallback
      // the scoring engine gives any layer nobody has weighed.
      const live = scoring.get(layerId)
      const weight = live?.weight ?? 5
      const direction = live?.direction ?? LAYER_REGISTRY[layerId]?.direction
      return { layerId, weight, ...(direction ? { direction } : {}) }
    }),
    filters: query.filters.value.map(f => ({ ...f })),
    limit: query.limit.value,
    regionStates: [...query.regionStates.value],
    pointLayers: pointIds.map(id => ({ id, name: layerNameOf(layers, id) })),
    siteLayers: siteLayerIdsOf(layers),
    viewport: layers.viewport.value,
    focus,
  }
}


// --- DP-D3: one county, as the rail reads it -------------------------------

/** A row of `CountyRail`'s `stats` — one measure of one county. */
export interface CountyStat {
  layerId: string
  name: string
  value: string
  delta: 'good' | 'bad' | 'neutral'
  tooltip: string
  sourceHref?: string
  sourceLabel?: string
}

/** The score line of `CountyRail`, for one county on one map. */
export interface CountyScore {
  score: number | null
  /** 100 for a weighted composite, 5 for the precomputed index. */
  scale: 5 | 100
  rank: { rank: number; total: number } | null
}

/**
 * Where a number came from, as somewhere a reader can go (DP-A9.4).
 *
 * A roll-up measure (`internal-hospitals~per_10k`) belongs to its PARENT
 * dataset: the measure has no page of its own, and the dataset is what the
 * reader is actually asking about.
 */
function statSourceOf(layerId: string, source: string): { href: string; label: string } | null {
  if (isInternalLayerId(layerId)) {
    const slug = slugFromLayerId(parentIdOf(layerId))
    return slug ? { href: `/library/${encodeURIComponent(slug)}`, label: source || 'View the dataset' } : null
  }
  if (!LAYER_REGISTRY[layerId]) return null
  return { href: `/layers/${encodeURIComponent(layerId)}`, label: source || 'About this measure' }
}

/**
 * This county's numbers, one row per scored layer on this map (DP-D3).
 *
 * The rail is a dumb panel: every surface that shows one has to hand it
 * `stats`, and the public map built them inline. A pane is handed `layers`
 * and `query` and nothing else, so this is the SAME reading as a free
 * function over the facade — which is what lets the rail mount inside
 * `MapPane` without the host page assembling eight formatted strings.
 *
 * `layers.all` and not `scoredLayerIdsOf`: the precomputed index is not a
 * measure of this county, it is the whole score, and it has its own line
 * above (`countyScoreOf`). A shaded state layer is excluded for the same
 * reason it is excluded from the query — it has no county value to show.
 *
 * Blank is not zero: a layer with no value for this county says "No data"
 * rather than being dropped, so a reader can see that the map is drawing a
 * layer this county is not in.
 */
export function countyStatsOf(
  layers: MapLayerState,
  geoId: string,
  /** The layers to read, when a surface means something other than "what is
   *  scored": the public map's inspect mode falls back to a default snapshot
   *  so a casual click on a resting map still says something. */
  ids: readonly string[] = layers.all.value,
): CountyStat[] {
  if (!geoId) return []
  return ids.map(layerId => {
    const reg = LAYER_REGISTRY[layerId]
    // The stores answer `unknown` — a number for every layer that has one,
    // and a string for the handful that are categorical (commute time).
    // Read as the layer means it, so an absent county that counts as 0 is
    // compared and printed as the 0 it is, once the layer's numbers are here.
    const landed = !isInternalLayerId(layerId) || !!layers.internalValues.value[layerId]
    const raw = countyValueOf(layerId, layers.rawValue(layerId, geoId), landed, geoId)
    const avg = NATIONAL_AVERAGES[layerId]?.value
    const direction = reg?.direction
    let delta: 'good' | 'bad' | 'neutral' = 'neutral'
    if (typeof raw === 'number' && typeof avg === 'number' && avg > 0 && direction) {
      const ratio = raw / avg
      if (Math.abs(ratio - 1) < 0.02) delta = 'neutral'
      else if (direction === 'higher_better') delta = raw > avg ? 'good' : 'bad'
      else delta = raw < avg ? 'good' : 'bad'
    }
    const source = reg?.source ?? ''
    const sourceLine = source ? `Source: ${source}${reg?.year ? ` (${reg.year})` : ''}` : ''
    const link = statSourceOf(layerId, source)
    return {
      layerId,
      name: layerNameOf(layers, layerId),
      value: raw === undefined ? 'No data' : (reg?.formatValue(raw) ?? '—'),
      delta,
      tooltip: [reg?.description, reg?.missing?.note, sourceLine].filter(Boolean).join('\n'),
      ...(link ? { sourceHref: link.href, sourceLabel: link.label } : {}),
    }
  })
}

/**
 * This county's score on this map, and where it ranks (DP-D3).
 *
 * Two readings, the same split the public map's rail makes: two or more
 * scored layers is a weighted composite out of 100, ranked within what this
 * map ranks; anything less is the precomputed index out of 5 when the index
 * is what is drawn, and otherwise no score at all — a map drawing one layer
 * has that layer's own number in `stats`, and inventing a score for it would
 * be a second answer to the same question.
 */
export function countyScoreOf(
  layers: MapLayerState,
  query: MapQueryState,
  geoId: string,
): CountyScore {
  const none: CountyScore = { score: null, scale: 5, rank: null }
  if (!geoId) return none
  if (layers.all.value.length >= 2) {
    const score = query.scores.value.get(geoId)?.score ?? null
    const at = query.ranked.value.findIndex(county => county.geoId === geoId)
    return {
      score,
      scale: 100,
      rank: at === -1 ? null : { rank: at + 1, total: query.ranked.value.length },
    }
  }
  if (!layers.demographic.value.includes('combined_scores_v2')) return none
  const index = layers.rawValue('combined_scores_v2', geoId)
  return { score: typeof index === 'number' ? index : null, scale: 5, rank: null }
}
