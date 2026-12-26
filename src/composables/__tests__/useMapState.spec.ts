import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/apiBase', () => ({
  internalFetch: vi.fn(),
  setInternalCsrfToken: vi.fn(),
  API_URL: '',
}))

import { nextTick } from 'vue'
import { useMapState } from '../useMapState'
import {
  DEMOGRAPHIC_LAYERS,
  CONTAMINATION_LAYERS,
  ECONOMIC_LAYERS,
} from '@/config/layerConfig'
import { LAYER_REGISTRY } from '@/config/layerRegistry'
import {
  clearInternalLayerCache,
  featureLayersFrom,
  registerInternalLayers,
  unregisterInternalLayers,
  type InternalLayerManifestEntry,
} from '@/lib/internalLayers'
import { internalFetch } from '@/lib/apiBase'

/**
 * P6-10. Two maps can be alive in one session now — the public map, the chat
 * page's pane, and (next) a submap opened inside a page that is showing its
 * own filtered rows. Everything in this file is about the two of them not
 * lying to each other, which is what the module-level state used to do.
 */

const ENTRY: InternalLayerManifestEntry = {
  id: 'internal-target-index',
  slug: 'target-index',
  name: 'Target index',
  geometry: 'county',
  dataType: 'index',
  unit: '',
  direction: 'higher_better',
  range: { min: 0, max: 1 },
  description: 'Where to look first.',
  source: '',
  year: 2026,
  file: null,
  color: null,
  popupFields: [],
  bbox: null,
  updatedAt: '2026-09-23T10:00:00.000Z',
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  unregisterInternalLayers()
})

describe('useMapState — one map, one answer', () => {
  it('gives each instance its own layer definitions, so neither can report the other\'s', () => {
    const a = useMapState()
    const b = useMapState()

    a.toggleDemographicLayer('pct_Black')

    expect(a.layers.demographic.value).toContain('pct_Black')
    expect(b.layers.demographic.value).not.toContain('pct_Black')
    expect(a.layers.definitions.demographic.find(l => l.id === 'pct_Black')?.visible).toBe(true)
    expect(b.layers.definitions.demographic.find(l => l.id === 'pct_Black')?.visible).toBe(false)
  })

  it('never writes `visible` or `status` back onto the shared config arrays', () => {
    const state = useMapState()

    state.toggleEconomicLayer('avg_weekly_wage')
    state.layers.definitions.contamination[0].status = 'loaded'
    state.layers.definitions.contamination[0].visible = true

    expect(ECONOMIC_LAYERS.find(l => l.id === 'avg_weekly_wage')?.visible).toBe(false)
    expect(CONTAMINATION_LAYERS.every(l => l.visible === false)).toBe(true)
    expect(CONTAMINATION_LAYERS.every(l => l.status === undefined)).toBe(true)
    // The BLO default is still the default for the next map to be built.
    expect(DEMOGRAPHIC_LAYERS.find(l => l.id === 'combined_scores_v2')?.visible).toBe(true)
  })

  it('names the layers when several are scored, and never calls them the BLO Livability Index', () => {
    const { layers, query } = useMapState()
    const score = (...ids: string[]) => query.apply({ layers: ids.map(layerId => ({ layerId, weight: 5 })) } as never)
    score('pct_Black', 'life_expectancy')
    expect(layers.activeName.value).toBe('Percent Black + Life Expectancy')
    score('pct_Black', 'life_expectancy', 'median_home_value', 'commute_time')
    expect(layers.activeName.value).toBe('Percent Black + Life Expectancy + 2 more')
  })

  it('starts on the BLO Livability Index, whichever instance it is', () => {
    const a = useMapState()
    a.toggleDemographicLayer('combined_scores_v2') // a turns it off
    const b = useMapState()

    expect(a.layers.demographic.value).toEqual([])
    expect(b.layers.demographic.value).toEqual(['combined_scores_v2'])
    expect(b.layers.activeName.value).toBe('BLO Livability Index')
  })

  it('holds its internal layer registration under its own name', () => {
    const a = useMapState()
    const b = useMapState()
    registerInternalLayers([ENTRY], a.instanceId)
    registerInternalLayers([ENTRY], b.instanceId)

    // One map going away (a route change, a pane closing) must not take the
    // definition the other is still scoring against.
    a.teardownInternalLayers(false)
    expect(LAYER_REGISTRY['internal-target-index']).toBeDefined()

    b.teardownInternalLayers(false)
    expect(LAYER_REGISTRY['internal-target-index']).toBeUndefined()
  })

  it('tells every canvas drawing it to repaint, and stops when one unsubscribes', () => {
    const state = useMapState()
    const first = vi.fn()
    const second = vi.fn()
    const release = state.onRepaint(first)
    state.onRepaint(second)

    state.toggleHousingLayer('median_home_value')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)

    release()
    state.toggleHousingLayer('median_home_value')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
  })
})

describe('useMapState — applying a query', () => {
  it('routes layer ids to their categories and sets weights and directions', () => {
    const state = useMapState()
    state.query.apply({
      layers: [
        { layerId: 'pct_Black', weight: 7, direction: 'higher_better' },
        { layerId: 'median_home_value', weight: 3, direction: 'lower_better' },
      ],
      filters: [],
      limit: 5,
      regionStates: ['GA'],
    })

    expect(state.layers.demographic.value).toEqual(['pct_Black'])
    expect(state.layers.housing.value).toEqual(['median_home_value'])
    expect(state.query.weights.value).toEqual({ pct_Black: 7, median_home_value: 3 })
    expect(state.query.limit.value).toBe(5)
    expect(state.query.regionStates.value).toEqual(['GA'])
    expect(state.layers.all.value).toEqual(['pct_Black', 'median_home_value'])
  })

  it('tells "the caller said nothing" apart from "the caller cleared it"', () => {
    const state = useMapState()
    state.query.apply({
      layers: [{ layerId: 'pct_Black', weight: 5 }],
      filters: [{ layerId: 'pct_Black', operator: 'greater_than', value: 20 }],
      limit: 10,
      regionStates: ['GA'],
    })

    // No filters mentioned: the ones on screen stay on screen.
    state.query.apply({ layers: [{ layerId: 'pct_Black', weight: 5 }], limit: 10 })
    expect(state.query.filters.value).toHaveLength(1)
    expect(state.query.regionStates.value).toEqual(['GA'])

    // An empty array is an instruction.
    state.query.apply({ layers: [{ layerId: 'pct_Black', weight: 5 }], filters: [], regionStates: [], limit: null })
    expect(state.query.filters.value).toEqual([])
    expect(state.query.regionStates.value).toEqual([])
    expect(state.query.limit.value).toBeNull()
  })

  it('an empty layer list is a reset, and still honours what came with it', () => {
    const state = useMapState()
    state.toggleDemographicLayer('pct_Black')
    state.query.apply({
      layers: [],
      filters: [{ layerId: 'pct_Black', operator: 'less_than', value: 5 }],
      limit: 3,
      regionStates: ['MS'],
    })

    expect(state.layers.demographic.value).toEqual(['combined_scores_v2'])
    expect(state.query.filters.value).toHaveLength(1)
    expect(state.query.limit.value).toBe(3)
    expect(state.query.regionStates.value).toEqual(['MS'])
  })

  it('tells the host when a query was applied, and what it was', () => {
    const state = useMapState()
    const applied: unknown[] = []
    state.onQueryApplied(input => applied.push(input))

    state.query.apply({ layers: [{ layerId: 'pct_Black', weight: 5 }], filters: [], limit: null, regionStates: [] })
    expect(applied).toHaveLength(1)

    state.query.apply({ layers: [], filters: [], limit: null, regionStates: [] })
    expect(applied).toHaveLength(2)
  })
})

describe('useMapState — a page\'s own filtered rows (P6-10)', () => {
  it('takes an explicit subset as the answer, with or without a scoring query', () => {
    const state = useMapState({ layers: ['pct_Black'], only: ['13121', '13089'] })

    expect(state.layers.demographic.value).toEqual(['pct_Black'])
    expect(state.query.only.value).toEqual(['13121', '13089'])
    // A subset is the answer whether or not a limit was set, which is what a
    // page handing over its filtered rows needs: dim everything else.
    expect([...state.query.topNGeoIds.value]).toEqual(['13121', '13089'])
  })

  it('needs no limit and no scoring to frame a subset', () => {
    const state = useMapState({ only: ['01001'] })
    expect(state.query.limit.value).toBeNull()
    expect([...state.query.topNGeoIds.value]).toEqual(['01001'])
  })

  it('leaves the public map exactly as it was: no subset, no dimming', () => {
    const state = useMapState()
    expect(state.query.only.value).toBeNull()
    expect(state.query.topNGeoIds.value.size).toBe(0)

    // …and a limit alone still needs a scoring query, as before.
    state.query.limit.value = 5
    expect(state.query.topNGeoIds.value.size).toBe(0)
  })

  it('clears the subset on a reset', () => {
    const state = useMapState({ only: ['01001'] })
    state.resetQueryScoring()
    expect(state.query.only.value).toBeNull()
  })
})

/**
 * MW-4. A bare start: drawn geometry on the basemap, with nothing scored
 * under it.
 *
 * The defect it replaces was a category error rather than an oversight.
 * `apply({ layers: [] })` is the `set_query_state` tool's documented "empty
 * array clears scoring", and clearing scoring means *back to the BLO
 * Livability Index* — correct for the tool and for saved-view replay, and the
 * reason every pane opened on a point layer drew the index beneath it. So the
 * default could not be changed; a pane had to be able to ask for something
 * else, and that is this.
 */
describe('useMapState — a scored query after a bare start (2026-12-08)', () => {
  it('turns the choropleth back on when the real layer arrives after a bare first paint', () => {
    const state = useMapState()
    state.query.applyBare({ points: [] })
    expect(state.layers.diversityChoropleth.value).toBe(false)

    // The Map tab's first apply runs before the manifest; the second runs after.
    state.applyQueryState({ layers: [{ layerId: 'pct_Black', weight: 5 }], filters: [], regionStates: [], limit: null })
    expect(state.layers.demographic.value).toEqual(['pct_Black'])
    expect(state.layers.diversityChoropleth.value).toBe(true)
  })
})

describe('useMapState — a county layer switched on after a bare start (2026-12-08)', () => {
  it('brings the choropleth back, and takes it down again with the last one', () => {
    const state = useMapState()
    state.layers.internalDefinitions.value = registerInternalLayers([ENTRY], state.instanceId)
    state.query.applyBare({ points: [] })
    expect(state.layers.diversityChoropleth.value).toBe(false)

    // The pane's Layers list calls exactly this; before the fix the values
    // loaded and the county fill stayed `visibility: none`.
    state.layers.toggle.internal('internal-target-index')
    expect(state.layers.internal.value).toEqual(['internal-target-index'])
    expect(state.layers.diversityChoropleth.value).toBe(true)

    state.layers.toggle.internal('internal-target-index')
    expect(state.layers.internal.value).toEqual([])
    expect(state.layers.diversityChoropleth.value).toBe(false)
  })
})

/**
 * Shaded state maps (Nick, 2026-12-08).
 *
 * A shaded state layer is selected exactly like a county layer and then drawn
 * on a different polygon. These are the two halves of that sentence: the
 * toggle and the selection list are shared, and the VALUES are not.
 */
describe('useMapState — a shaded state layer (2026-12-08)', () => {
  const SHADED: InternalLayerManifestEntry = {
    ...ENTRY,
    id: 'internal-supply-laws',
    slug: 'supply-laws',
    name: 'Projected homes from enacted supply laws',
    geometry: 'state',
    valueKey: 'homes',
    dataType: 'count',
    unit: 'homes per year',
    range: null,
    file: 'supply.csv',
  }

  function shadedState() {
    const state = useMapState()
    state.layers.internalDefinitions.value = registerInternalLayers([ENTRY, SHADED], state.instanceId)
    state.layers.pointDefinitions.value = featureLayersFrom([ENTRY, SHADED])
    return state
  }

  beforeEach(() => {
    clearInternalLayerCache()
    vi.mocked(internalFetch).mockReset()
  })

  it('is a definition and not an overlay, so one layer is one checkbox', () => {
    const state = shadedState()
    expect(state.layers.internalDefinitions.value.map(d => d.id)).toEqual([
      'internal-target-index',
      'internal-supply-laws',
    ])
    expect(state.layers.internalDefinitions.value[1].geometry).toBe('state')
    expect(state.layers.pointDefinitions.value).toEqual([])
  })

  it('toggles through the county path — the same list and the same fill flag', () => {
    const state = shadedState()
    state.query.applyBare({ points: [] })

    state.layers.toggle.internal('internal-supply-laws')
    expect(state.layers.internal.value).toEqual(['internal-supply-laws'])

    state.layers.toggle.internal('internal-supply-laws')
    expect(state.layers.internal.value).toEqual([])
  })

  /**
   * The one thing a state layer must NOT join: the county score.
   *
   * It has one number per state, so no county has a value for it, and the
   * engine divides by the TOTAL declared weight — weighing it would quietly
   * halve every county's composite. `all` is the scoring query's own list.
   */
  it('stays out of the county scoring query, while a county layer joins it', () => {
    const state = shadedState()
    state.layers.toggle.internal('internal-supply-laws')
    expect(state.layers.all.value).toEqual([])

    state.layers.toggle.internal('internal-target-index')
    expect(state.layers.internal.value).toEqual(['internal-supply-laws', 'internal-target-index'])
    expect(state.layers.all.value).toEqual(['internal-target-index'])
  })

  /** The public map's resting headline is `activeName`. A shaded state layer
   *  is in no scoring query, so with only one on it used to read "BLO
   *  Livability Index" over counties that were not drawn (2026-12-08). */
  it('names itself in the resting headline when it is the only thing on', () => {
    const state = shadedState()
    expect(state.layers.activeName.value).toBe('BLO Livability Index')
    state.layers.toggle.internal('internal-supply-laws')
    expect(state.layers.activeName.value).toBe('Projected homes from enacted supply laws')
    state.layers.toggle.internal('internal-supply-laws')
    expect(state.layers.activeName.value).toBe('BLO Livability Index')
  })

  /**
   * And the reason the stores are separate: `getAllGeoIds` unions every key of
   * every layer in `internalValues` to decide which counties exist, so a
   * state FIPS in there would enter the county ranking as a county.
   */
  it('files its numbers in stateValues, never in the county values the engine reads', async () => {
    const state = shadedState()
    vi.mocked(internalFetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'internal-supply-laws',
          slug: 'supply-laws',
          geometry: 'state',
          values: { '13': 1200, '47': 400 },
          count: 2,
          skipped: 2,
          range: { min: 400, max: 1200 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    await state.ensureInternalLayerValues('internal-supply-laws')
    await nextTick()

    expect(state.layers.stateValues.value['internal-supply-laws']).toEqual({ '13': 1200, '47': 400 })
    expect(state.layers.internalValues.value).toEqual({})
    // The range the data reported, applied to the definition so the ramp has
    // a scale — exactly as a county layer's is.
    expect(LAYER_REGISTRY['internal-supply-laws'].range).toEqual({ min: 400, max: 1200 })
  })

  it('drops its numbers on teardown, with everything else internal', async () => {
    const state = shadedState()
    state.layers.stateValues.value = { 'internal-supply-laws': { '13': 1200 } }
    state.teardownInternalLayers()
    expect(state.layers.stateValues.value).toEqual({})
    expect(state.layers.internal.value).toEqual([])
  })
})

describe('useMapState — a bare start (MW-4)', () => {
  const POINT: InternalLayerManifestEntry = { ...ENTRY, id: 'internal-sites', slug: 'sites', name: 'Sites', geometry: 'point', file: 'sites.csv' }

  /** A state whose manifest knows one point layer, so it can be selected. */
  async function withPointLayer() {
    const state = useMapState()
    state.layers.pointDefinitions.value = featureLayersFrom([POINT])
    return state
  }

  it('empties every scoring selection and takes the choropleth down', async () => {
    const state = await withPointLayer()
    state.applyQueryState({ layers: [{ layerId: 'pct_Black', weight: 5 }], filters: [], regionStates: [], limit: null })
    expect(state.layers.demographic.value).toEqual(['pct_Black'])

    state.query.applyBare({ points: ['internal-sites'] })

    expect(state.layers.demographic.value).toEqual([])
    expect(state.layers.economic.value).toEqual([])
    expect(state.layers.housing.value).toEqual([])
    expect(state.layers.equity.value).toEqual([])
    expect(state.layers.transportation.value).toEqual([])
    expect(state.layers.internal.value).toEqual([])
    expect(state.layers.contaminationChoropleth.value).toBe(false)
    // The flag the canvas reads as "the reader wants a choropleth". Nothing
    // is scored, so there is nothing for one to show.
    expect(state.layers.diversityChoropleth.value).toBe(false)
    expect(state.query.scoring.value).toEqual([])
  })

  it('draws exactly the overlays it was given', async () => {
    const state = await withPointLayer()
    state.query.applyBare({ points: ['internal-sites'] })
    expect(state.layers.points.value).toEqual(['internal-sites'])

    // And it is "exactly these", not "these as well".
    state.query.applyBare({ points: [] })
    expect(state.layers.points.value).toEqual([])
  })

  it('clears the weights, filters, limit, region and subset with them', async () => {
    const state = await withPointLayer()
    state.applyQueryState({
      layers: [{ layerId: 'pct_Black', weight: 9 }],
      filters: [{ layerId: 'pct_Black', operator: 'greater_than', value: 20 }],
      regionStates: ['GA'],
      limit: 10,
      only: ['13121'],
    })

    state.query.applyBare({ points: ['internal-sites'] })

    expect(state.query.weights.value).toEqual({})
    expect(state.query.directions.value).toEqual({})
    expect(state.query.filters.value).toEqual([])
    expect(state.query.limit.value).toBeNull()
    expect(state.query.regionStates.value).toEqual([])
    expect(state.query.only.value).toBeNull()
  })

  it('leaves `visible` false on every scored definition, so no panel disagrees', async () => {
    const state = await withPointLayer()
    state.toggleDemographicLayer('pct_Black')
    expect(state.layers.definitions.demographic.find(l => l.id === 'pct_Black')?.visible).toBe(true)

    state.query.applyBare({ points: [] })
    expect(state.layers.definitions.demographic.every(l => !l.visible)).toBe(true)
  })

  it('repaints, because what is drawn has changed', async () => {
    const state = await withPointLayer()
    const painted = vi.fn()
    state.onRepaint(painted)
    state.query.applyBare({ points: ['internal-sites'] })
    expect(painted).toHaveBeenCalled()
  })

  /**
   * The rule the ticket turns on. `resetQueryScoring` is the public map's
   * default, shared by the chat tool and by saved-view replay — a pane's
   * problem must not become a lie told to either of them.
   */
  it('does not touch what `resetQueryScoring` means', async () => {
    const state = await withPointLayer()
    state.query.applyBare({ points: ['internal-sites'] })
    expect(state.layers.demographic.value).toEqual([])

    state.resetQueryScoring()
    expect(state.layers.demographic.value).toEqual(['combined_scores_v2'])
    expect(state.layers.diversityChoropleth.value).toBe(true)

    // And the tool's own contract — "an empty layer list clears scoring" —
    // still resets to the index rather than to a bare map.
    state.query.applyBare({ points: ['internal-sites'] })
    state.applyQueryState({ layers: [], filters: [], regionStates: [], limit: null })
    expect(state.layers.demographic.value).toEqual(['combined_scores_v2'])
    expect(state.layers.diversityChoropleth.value).toBe(true)
  })

  it('is this map\'s bare start and nobody else\'s', async () => {
    const a = await withPointLayer()
    const b = useMapState()
    a.query.applyBare({ points: [] })
    expect(a.layers.diversityChoropleth.value).toBe(false)
    expect(b.layers.diversityChoropleth.value).toBe(true)
    expect(b.layers.demographic.value).toEqual(['combined_scores_v2'])
  })
})

describe('useMapState — the viewport a canvas writes (MW-5)', () => {
  it('starts null — nobody has told it where the map is yet', () => {
    const state = useMapState()
    expect(state.layers.viewport.value).toBeNull()
  })

  it('is a plain ref a host can read and a canvas can write, with no mutator of its own', () => {
    const state = useMapState()
    // There is no `setViewport` — `MapCanvas` is the only writer, directly
    // through the ref, same as `activeEntity`.
    state.layers.viewport.value = { center: [-90.1, 35.2], zoom: 8.5 }
    expect(state.layers.viewport.value).toEqual({ center: [-90.1, 35.2], zoom: 8.5 })
  })

  it('is this map\'s own viewport and nobody else\'s', () => {
    const a = useMapState()
    const b = useMapState()
    a.layers.viewport.value = { center: [-90.1, 35.2], zoom: 8.5 }
    expect(b.layers.viewport.value).toBeNull()
  })
})

/**
 * RU-3: one row, two views.
 *
 * A point layer answers *where things are*; the roll-up measures RU-2
 * publishes beside it answer *how many are here*. They are two readings of
 * one dataset, so the row has one checkbox and a switch — and the switch
 * writes to the two selections that already exist, which is what everything
 * below is checking. Nothing here needs a map: the selection is the decision,
 * and the canvas only draws it.
 */
describe('useMapState — Points | By county (RU-3)', () => {
  const POINTS: InternalLayerManifestEntry = {
    ...ENTRY,
    id: 'internal-hospitals',
    slug: 'hospitals',
    name: 'Hospitals',
    geometry: 'point',
    file: 'hospitals.csv',
    color: '#dc2626',
  }
  const COUNT: InternalLayerManifestEntry = {
    ...ENTRY,
    id: 'internal-hospitals~count',
    slug: 'hospitals~count',
    name: 'Hospitals per county',
    dataType: 'count',
    unit: 'hospitals',
    parent: 'internal-hospitals',
    origin: 'rollup',
  }
  const PER_10K: InternalLayerManifestEntry = {
    ...COUNT,
    id: 'internal-hospitals~per_10k',
    slug: 'hospitals~per_10k',
    name: 'Hospitals per 10,000 residents',
    dataType: 'index',
    unit: 'per 10,000 residents',
  }
  /** A point layer the server publishes no roll-up for — no county view. */
  const LINES: InternalLayerManifestEntry = {
    ...ENTRY,
    id: 'internal-transmission',
    slug: 'transmission',
    name: 'Transmission lines',
    geometry: 'line',
    file: 'transmission.geojson',
  }

  const MANIFEST = [ENTRY, POINTS, COUNT, PER_10K, LINES]

  function withRollups() {
    const state = useMapState()
    state.layers.internalDefinitions.value = registerInternalLayers(MANIFEST, state.instanceId)
    state.layers.pointDefinitions.value = featureLayersFrom(MANIFEST)
    state.query.applyBare({ points: [] })
    return state
  }

  beforeEach(() => {
    clearInternalLayerCache()
    vi.mocked(internalFetch).mockReset()
    vi.mocked(internalFetch).mockRejectedValue(new Error('no values in this block'))
  })

  it('offers the switch for a drawn layer with roll-ups, and to nothing else', () => {
    const state = withRollups()
    const rows = state.layers.drawnRows.value
    expect(rows['internal-hospitals'].rollups).toEqual([
      'internal-hospitals~count',
      'internal-hospitals~per_10k',
    ])
    // A drawn layer the server publishes no roll-up for has no county view,
    // and a county layer is not a drawn row at all.
    expect(rows['internal-transmission'].rollups).toEqual([])
    expect(rows['internal-target-index']).toBeUndefined()
    // Nothing is drawn yet, and the row opens on its points.
    expect(rows['internal-hospitals'].on).toBe(false)
    expect(rows['internal-hospitals'].view).toBe('points')
  })

  it('draws the overlay through the row’s one checkbox, as it always did', () => {
    const state = withRollups()
    state.layers.toggle.drawnRow('internal-hospitals')
    expect(state.layers.points.value).toEqual(['internal-hospitals'])
    expect(state.layers.internal.value).toEqual([])
    expect(state.layers.drawnRows.value['internal-hospitals'].on).toBe(true)
  })

  it('By county selects ~count and takes the overlay down', () => {
    const state = withRollups()
    state.layers.toggle.drawnRow('internal-hospitals')

    state.layers.toggle.drawnRowView('internal-hospitals', 'county')

    expect(state.layers.internal.value).toEqual(['internal-hospitals~count'])
    // Switching views must not leave both on.
    expect(state.layers.points.value).toEqual([])
    const row = state.layers.drawnRows.value['internal-hospitals']
    expect(row.view).toBe('county')
    expect(row.on).toBe(true)
  })

  it('Points takes the roll-up down again — one row, one thing drawn', () => {
    const state = withRollups()
    state.layers.toggle.drawnRow('internal-hospitals')
    state.layers.toggle.drawnRowView('internal-hospitals', 'county')

    state.layers.toggle.drawnRowView('internal-hospitals', 'points')

    expect(state.layers.points.value).toEqual(['internal-hospitals'])
    expect(state.layers.internal.value).toEqual([])
  })

  /** The nested rows under the parent are the choice of WHICH roll-up, and
   *  nothing in a list has to know it is making that choice. */
  it('a nested roll-up row chooses the view, and which roll-up it is', () => {
    const state = withRollups()
    state.layers.toggle.internal('internal-hospitals~per_10k')

    expect(state.layers.drawnRows.value['internal-hospitals'].view).toBe('county')

    // Off and on again returns to the roll-up that was picked, not to ~count.
    state.layers.toggle.drawnRow('internal-hospitals')
    expect(state.layers.internal.value).toEqual([])
    state.layers.toggle.drawnRow('internal-hospitals')
    expect(state.layers.internal.value).toEqual(['internal-hospitals~per_10k'])
  })

  /** Explicitly checking a roll-up while the points are on is two layers,
   *  deliberately — a county layer under a point layer, like any other. */
  it('leaves both on when the reader checks a roll-up under a drawn overlay', () => {
    const state = withRollups()
    state.layers.toggle.drawnRow('internal-hospitals')
    state.layers.toggle.internal('internal-hospitals~count')

    expect(state.layers.points.value).toEqual(['internal-hospitals'])
    expect(state.layers.internal.value).toEqual(['internal-hospitals~count'])
  })

  it('remembers the view across the checkbox going off and on', () => {
    const state = withRollups()
    state.layers.toggle.drawnRow('internal-hospitals')
    state.layers.toggle.drawnRowView('internal-hospitals', 'county')

    state.layers.toggle.drawnRow('internal-hospitals')
    expect(state.layers.internal.value).toEqual([])
    expect(state.layers.points.value).toEqual([])
    expect(state.layers.drawnRows.value['internal-hospitals'].view).toBe('county')

    state.layers.toggle.drawnRow('internal-hospitals')
    expect(state.layers.internal.value).toEqual(['internal-hospitals~count'])
    expect(state.layers.points.value).toEqual([])
  })

  it('remembers a choice made while the row is off, without drawing anything', () => {
    const state = withRollups()
    state.layers.toggle.drawnRowView('internal-hospitals', 'county')

    expect(state.layers.internal.value).toEqual([])
    expect(state.layers.points.value).toEqual([])

    state.layers.toggle.drawnRow('internal-hospitals')
    expect(state.layers.internal.value).toEqual(['internal-hospitals~count'])
  })

  it('refuses a county view for a drawn layer that has no roll-up', () => {
    const state = withRollups()
    state.layers.toggle.drawnRow('internal-transmission')
    state.layers.toggle.drawnRowView('internal-transmission', 'county')
    // Its lines stay: taking them away to draw nothing would be worse.
    expect(state.layers.points.value).toEqual(['internal-transmission'])
    expect(state.layers.internal.value).toEqual([])
  })

  /** The roll-up id in the selection IS the view, which is why a saved view
   *  and the `set_query_state` tool round-trip it with nothing added. */
  it('shows By county after applyQueryState names a roll-up', () => {
    const state = withRollups()
    state.applyQueryState({ layers: [{ layerId: 'internal-hospitals~count', weight: 5 }], limit: null })

    expect(state.layers.internal.value).toEqual(['internal-hospitals~count'])
    expect(state.layers.drawnRows.value['internal-hospitals'].view).toBe('county')
    expect(state.layers.drawnRows.value['internal-hospitals'].on).toBe(true)
  })

  it('shows Points again after applyQueryState names the county layer instead', () => {
    const state = withRollups()
    state.applyQueryState({ layers: [{ layerId: 'internal-hospitals~count', weight: 5 }], limit: null })
    state.applyQueryState({ layers: [{ layerId: 'internal-target-index', weight: 5 }], limit: null })

    expect(state.layers.drawnRows.value['internal-hospitals'].view).toBe('points')
    expect(state.layers.drawnRows.value['internal-hospitals'].on).toBe(false)
  })

  describe('the drill-through and its chip', () => {
    it('switches the row to Points and narrows the overlay to one county', () => {
      const state = withRollups()
      state.layers.toggle.drawnRowView('internal-hospitals', 'county')
      state.layers.toggle.drawnRow('internal-hospitals')
      expect(state.layers.internal.value).toEqual(['internal-hospitals~count'])

      state.layers.showPointsInCounty('internal-hospitals', '47157')

      expect(state.layers.points.value).toEqual(['internal-hospitals'])
      expect(state.layers.internal.value).toEqual([])
      expect(state.layers.pointCountyFilters.value).toEqual({ 'internal-hospitals': '47157' })
      expect(state.layers.drawnRows.value['internal-hospitals'].county).toBe('47157')
    })

    it('clears the narrowing, which is what the chip does', () => {
      const state = withRollups()
      state.layers.showPointsInCounty('internal-hospitals', '47157')
      state.layers.clearPointCountyFilter('internal-hospitals')
      expect(state.layers.pointCountyFilters.value).toEqual({})
      // The points themselves stay on: clearing a filter is not switching a
      // layer off.
      expect(state.layers.points.value).toEqual(['internal-hospitals'])
    })

    it('drops the narrowing when the row goes off, so it cannot come back unseen', () => {
      const state = withRollups()
      state.layers.showPointsInCounty('internal-hospitals', '47157')
      state.layers.toggle.drawnRow('internal-hospitals')
      expect(state.layers.pointCountyFilters.value).toEqual({})
    })

    it('goes back to the county view from a point, and drops the narrowing', () => {
      const state = withRollups()
      state.layers.showPointsInCounty('internal-hospitals', '47157')

      state.layers.showCountyRollup('internal-hospitals')

      expect(state.layers.internal.value).toEqual(['internal-hospitals~count'])
      expect(state.layers.points.value).toEqual([])
      expect(state.layers.pointCountyFilters.value).toEqual({})
    })

    it('forgets every remembered view and narrowing on teardown', () => {
      const state = withRollups()
      state.layers.showPointsInCounty('internal-hospitals', '47157')
      state.teardownInternalLayers()
      expect(state.layers.pointCountyFilters.value).toEqual({})
      expect(state.layers.drawnRows.value).toEqual({})
    })
  })
})

/**
 * DP-A9.1 — what a county is called, and which counties are ranked at all.
 *
 * Both halves came off one screen in the live walkthrough: the bottom of the
 * leaderboard was a column of raw FIPS codes (60020, 69100, 72xxx), and the
 * set page's table said "Acadia Borough, LA" for a Louisiana parish. The
 * names now come from `lib/countyNames`; the ranking now refuses a county it
 * cannot draw.
 */
describe('useMapState — county names and the ranked universe (DP-A9.1)', () => {
  /** A county polygon as the shipped geometry carries one: a bare `NAME` and
   *  the Census `LSAD` code that says which suffix it takes. */
  const polygon = (geoId: string, name: string, lsad: string) => ({
    type: 'Feature',
    properties: { GEOID: geoId, NAME: name, LSAD: lsad },
    geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
  })

  /** A state whose county file holds these polygons and whose datasets hold
   *  these rows — the two are deliberately allowed to disagree. */
  function stateWith(options: {
    features?: ReturnType<typeof polygon>[]
    diversity?: Record<string, unknown>
    contamination?: Record<string, unknown>
  }) {
    const state = useMapState()
    state.data.countiesData.value = {
      type: 'FeatureCollection',
      features: options.features ?? [],
    } as never
    if (options.diversity) state.data.diversityData.value = options.diversity as never
    if (options.contamination) {
      for (const [geoId, value] of Object.entries(options.contamination)) {
        ;(state.data.countyContaminationCounts as Record<string, unknown>)[geoId] = value
      }
    }
    return state
  }

  it('reads a Louisiana parish as a Parish', () => {
    const state = stateWith({ features: [polygon('22001', 'Acadia', '15')] })
    expect(state.getCountyName('22001')).toBe('Acadia Parish')
    expect(state.layers.countyLabel('22001')).toBe('Acadia Parish, LA')
  })

  it('reads Puerto Rico as Municipio and Virginia\'s cities in lower case', () => {
    const state = stateWith({
      features: [polygon('72003', 'Aguada', '13'), polygon('51680', 'Lynchburg', '25')],
    })
    expect(state.layers.countyLabel('72003')).toBe('Aguada Municipio, PR')
    expect(state.layers.countyLabel('51680')).toBe('Lynchburg city, VA')
  })

  it('prefers the full name a dataset ships over anything it would build', () => {
    const state = stateWith({
      features: [polygon('13121', 'Fulton', '06')],
      diversity: { '13121': { countyName: 'Fulton County', stateName: 'Georgia' } },
    })
    expect(state.layers.countyLabel('13121')).toBe('Fulton County, GA')
  })

  it('names a territory district we hold no polygon for', () => {
    const state = stateWith({ features: [] })
    expect(state.layers.countyLabel('60010')).toBe('Eastern District, AS')
    expect(state.layers.countyLabel('69100')).toBe('Rota, MP')
  })

  it('does not rank a county it cannot draw', () => {
    // The contamination dataset covers 62 territory districts that have no
    // polygon in the shipped county file, so they entered the ranking and
    // came out as FIPS codes at the bottom of the leaderboard. Plus
    // `combinedScores.statistics`, a junk key that was ranked as a place.
    const state = stateWith({
      features: [polygon('13121', 'Fulton', '06')],
      contamination: { '13121': { total: 21 }, '60010': { total: 1 }, statistics: {} },
    })
    state.toggleContaminationChoropleth()
    expect(state.query.ranked.value.map(c => c.geoId)).toEqual(['13121'])
  })

  it('lets everything through while the county file is still in flight', () => {
    // An empty geometry index means "not known yet". Emptying the ranking for
    // the first two seconds of every visit would be a worse bug than the one
    // being fixed.
    const state = useMapState()
    ;(state.data.countyContaminationCounts as Record<string, unknown>)['13121'] = { total: 21 }
    state.toggleContaminationChoropleth()
    expect(state.drawnGeoIds.value.size).toBe(0)
    expect(state.query.ranked.value.map(c => c.geoId)).toEqual(['13121'])
  })

  it('indexes the polygons once rather than scanning them per name', () => {
    const state = stateWith({ features: [polygon('13121', 'Fulton', '06')] })
    expect(state.drawnGeoIds.value.has('13121')).toBe(true)
    expect(state.drawnGeoIds.value.has('60010')).toBe(false)
  })
})
