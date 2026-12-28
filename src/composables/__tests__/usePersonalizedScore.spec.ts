import { describe, it, expect, afterEach } from 'vitest'
import { ref } from 'vue'
import { usePersonalizedScore, computeScores, rawLayerValues, type DataMaps } from '../usePersonalizedScore'
import { registerInternalLayers, unregisterInternalLayers, applyLayerRange } from '@/lib/internalLayers'
import type { ScoringFilter, ScoringQuery } from '@/types/mapTypes'
import { LAYER_REGISTRY, type MissingValues } from '@/config/layerRegistry'

/** P5-18: an internal layer registered at runtime scores like any public
 *  layer — values come from its own { GEOID → number } map, and its GEOIDs
 *  join the county universe even when no public map is loaded. */
function maps(internal: Record<string, Record<string, number>>, pctBlack: Record<string, number> = {}): DataMaps {
  return {
    diversityData: ref(
      Object.fromEntries(Object.entries(pctBlack).map(([g, v]) => [g, { [LAYER_REGISTRY.pct_Black.dataKey]: v }])) as any,
    ),
    lifeExpectancyData: ref({} as any),
    countyContaminationCounts: {} as any,
    economicData: ref({} as any),
    housingData: ref({} as any),
    equityData: ref({} as any),
    transportationData: ref({} as any),
    internalLayerValues: ref(internal),
  }
}

afterEach(() => unregisterInternalLayers())

describe('usePersonalizedScore with internal layers', () => {
  it('ranks counties by an internal layer alone', () => {
    registerInternalLayers([
      { id: 'internal-t', slug: 't', geometry: 'county', name: 'T', dataType: 'index', unit: '', direction: 'higher_better', range: null, description: '', source: '', year: '', file: null, color: null, popupFields: [], bbox: null, updatedAt: null },
    ])
    applyLayerRange('internal-t', { min: 0, max: 100 })
    const query = ref<ScoringQuery>([{ layerId: 'internal-t', weight: 5, direction: 'higher_better' }])
    const { rankedCounties, scores } = usePersonalizedScore(query, maps({ 'internal-t': { '01001': 10, '01003': 90, '01005': 50 } }))
    expect(rankedCounties.value.map(c => c.geoId)).toEqual(['01003', '01005', '01001'])
    expect(scores.value.get('01003')?.score).toBeGreaterThan(scores.value.get('01001')?.score ?? 0)
  })

  it('respects lower_better and combines with a public layer', () => {
    registerInternalLayers([
      { id: 'internal-t', slug: 't', geometry: 'county', name: 'T', dataType: 'index', unit: '', direction: 'lower_better', range: { min: 0, max: 100 }, description: '', source: '', year: '', file: null, color: null, popupFields: [], bbox: null, updatedAt: null },
    ])
    const query = ref<ScoringQuery>([
      { layerId: 'internal-t', weight: 5, direction: 'lower_better' },
      { layerId: 'pct_Black', weight: 5, direction: 'higher_better' },
    ])
    const { rankedCounties, scores } = usePersonalizedScore(
      query,
      maps({ 'internal-t': { '01001': 10, '01003': 90 } }, { '01001': 40, '01003': 40 }),
    )
    // equal pct_Black → the internal layer decides; lower_better favours 01001
    expect(rankedCounties.value[0].geoId).toBe('01001')
    expect(scores.value.get('01001')?.components.map(c => c.layerId).sort()).toEqual(['internal-t', 'pct_Black'])
  })

  it('reports the internal layer as missing for counties it does not cover', () => {
    registerInternalLayers([
      { id: 'internal-t', slug: 't', geometry: 'county', name: 'T', dataType: 'index', unit: '', direction: 'higher_better', range: { min: 0, max: 100 }, description: '', source: '', year: '', file: null, color: null, popupFields: [], bbox: null, updatedAt: null },
    ])
    const query = ref<ScoringQuery>([{ layerId: 'internal-t', weight: 5, direction: 'higher_better' }])
    const { scores } = usePersonalizedScore(query, maps({ 'internal-t': { '01001': 10 } }, { '01001': 1, '01003': 1 }))
    expect(scores.value.get('01003')?.missingLayers).toEqual(['internal-t'])
    expect(scores.value.get('01003')?.score).toBeNull()
  })

  it('an unregistered internal id contributes nothing (logged-out replay of a saved view)', () => {
    const query = ref<ScoringQuery>([{ layerId: 'internal-ghost', weight: 5, direction: 'higher_better' }])
    const { rankedCounties } = usePersonalizedScore(query, maps({}, { '01001': 1 }))
    expect(rankedCounties.value).toEqual([])
  })
})

/**
 * What a blank and a zero MEAN is the layer's to say (`LayerDefinition.missing`),
 * and the scoring reads the same rule the map's "No data" state does.
 */
describe('scoring reads each layer’s own rule for blanks and zeros', () => {
  const SHELBY = '47157' // has sites
  const KIDDER = '38043' // Kidder County, ND: drawn, and in the site file not at all
  const CT_REGION = '09110' // a 2022 planning region: no file of the old vintage has it
  const wage = LAYER_REGISTRY.avg_weekly_wage.dataKey

  function world(known?: string[]): DataMaps {
    return {
      ...maps({}, { [SHELBY]: 54, [KIDDER]: 1, [CT_REGION]: 12 }),
      countyContaminationCounts: { [SHELBY]: { total: 250 } } as any,
      economicData: ref({ [SHELBY]: { [wage]: 1100 }, [KIDDER]: { [wage]: 0 } } as any),
      ...(known ? { knownCounties: { value: new Set(known) } } : {}),
    }
  }
  const sites: ScoringQuery = [{ layerId: 'contamination', weight: 5, direction: 'lower_better' }]

  it('scores a county the site file leaves out as having no sites — the best mark, not a gap', () => {
    const scores = computeScores(sites, world([SHELBY, KIDDER]))
    const kidder = scores.get(KIDDER)!
    expect(kidder.missingLayers).toEqual([])
    expect(kidder.components[0]).toMatchObject({ rawValue: 0, normalizedValue: 1 })
    expect(kidder.score).toBe(100)
    expect(scores.get(SHELBY)!.score).toBeLessThan(100)
  })

  it('does not extend that to a code the file’s counties never included', () => {
    const scores = computeScores(sites, world([SHELBY, KIDDER]))
    expect(scores.get(CT_REGION)!.score).toBeNull()
    expect(scores.get(CT_REGION)!.missingLayers).toEqual(['contamination'])
  })

  it('applies no "absent means 0" at all when nobody says which counties are known', () => {
    const scores = computeScores(sites, world())
    expect(scores.get(KIDDER)!.score).toBeNull()
  })

  it('scores a drawn county that is in no file at all, when a layer reads its absence as 0', () => {
    const NOWHERE = '72001' // drawn, and mentioned by no data file
    const scores = computeScores(sites, world([SHELBY, KIDDER, NOWHERE]))
    expect(scores.get(NOWHERE)!.score).toBe(100)
    // …and it is still no data for a layer that says nothing about it.
    const black = computeScores([{ layerId: 'pct_Black', weight: 5, direction: 'higher_better' }], world([SHELBY, KIDDER, NOWHERE]))
    expect(black.get(NOWHERE)!.score).toBeNull()
  })

  it('treats a $0 weekly wage as no figure: no score from wage alone, and a gap in a combined one', () => {
    const alone = computeScores([{ layerId: 'avg_weekly_wage', weight: 5, direction: 'higher_better' }], world([SHELBY, KIDDER]))
    expect(alone.get(KIDDER)!.score).toBeNull()
    expect(alone.get(SHELBY)!.score).not.toBeNull()
    const both = computeScores(
      [
        { layerId: 'avg_weekly_wage', weight: 5, direction: 'higher_better' },
        { layerId: 'pct_Black', weight: 5, direction: 'higher_better' },
      ],
      world([SHELBY, KIDDER]),
    )
    expect(both.get(KIDDER)!.missingLayers).toEqual(['avg_weekly_wage'])
  })

  it('lets a filter on the site count keep a county with no sites', () => {
    const scores = computeScores(
      [{ layerId: 'pct_Black', weight: 5, direction: 'higher_better' }],
      world([SHELBY, KIDDER]),
      [{ layerId: 'contamination', operator: 'less_than', value: 5 }],
    )
    expect(scores.get(KIDDER)!.filteredOut).toBeUndefined()
    expect(scores.get(SHELBY)!.filteredOut).toBe(true)
  })
})

/** A held layer's rule arrives on its manifest entry and is read the same way. */
describe('scoring reads a held layer’s own rule (MV-1, MV-5)', () => {
  const SHELBY = '47157'
  const TIPTON = '47167'
  const KIDDER = '38043'
  const query: ScoringQuery = [{ layerId: 'internal-t', weight: 5, direction: 'lower_better' }]

  function scored(missing: MissingValues | undefined, stored: Record<string, number>, filters: ScoringFilter[] = []) {
    registerInternalLayers([
      { id: 'internal-t', slug: 't', geometry: 'county', name: 'T', dataType: 'count', unit: '', direction: 'lower_better', range: { min: 0, max: 10 }, description: 'Listed sites.', source: '', year: '', file: null, color: null, popupFields: [], bbox: null, updatedAt: null, missing },
    ])
    const world = { ...maps({ 'internal-t': stored }), knownCounties: { value: new Set([SHELBY, TIPTON, KIDDER]) } }
    return { scores: computeScores(query, world, filters), values: rawLayerValues('internal-t', world) }
  }

  it('plain: an absent county is a gap and a 0 is a 0', () => {
    const { scores } = scored(undefined, { [SHELBY]: 0 })
    expect(scores.get(SHELBY)!.score).toBe(100)
    expect(scores.get(KIDDER)).toMatchObject({ score: null, missingLayers: ['internal-t'] })
  })

  it('absent is 0: scored as the best mark, kept by a filter, and in the table’s numbers', () => {
    const filter: ScoringFilter = { layerId: 'internal-t', operator: 'less_than', value: 5 }
    const { scores, values } = scored({ absent: 'zero' }, { [SHELBY]: 8 }, [filter])
    expect(scores.get(KIDDER)!.score).toBe(100)
    expect(scores.get(SHELBY)!.filteredOut).toBe(true)
    expect(values).toEqual({ [SHELBY]: 8, [TIPTON]: 0, [KIDDER]: 0 })
  })

  it('absent is 0 only inside what the dataset covers', () => {
    const { scores, values } = scored({ absent: 'zero', within: ['47'] }, { [SHELBY]: 8 })
    expect(scores.get(TIPTON)!.score).toBe(100)
    expect(scores.get(KIDDER)!.score).toBeNull()
    expect(values).toEqual({ [SHELBY]: 8, [TIPTON]: 0 })
  })

  it('is not a 0 while the layer’s numbers have not arrived, or never do', () => {
    scored({ absent: 'zero' }, {})
    const waiting = { ...maps({}), knownCounties: { value: new Set([SHELBY]) } }
    expect(computeScores(query, waiting).get(SHELBY)!.score).toBeNull()
  })

  it('0 is no figure: a gap, not the lowest value', () => {
    const { scores } = scored({ zero: 'not_reported' }, { [SHELBY]: 0, [TIPTON]: 5 })
    expect(scores.get(SHELBY)).toMatchObject({ score: null, missingLayers: ['internal-t'] })
    expect(scores.get(TIPTON)!.score).toBe(50)
  })
})
