/**
 * Dynamic Scoring Engine
 *
 * Computes a weighted composite score per county given a set of layers
 * with weights and optional direction overrides. Handles missing data
 * via proportional weight redistribution.
 */

import { computed, type Ref, type ComputedRef } from 'vue'
import { LAYER_REGISTRY, getLayer } from '@/config/layerRegistry'
import { countyValueOf } from '@/lib/noData'
import type {
  ScoringQuery,
  ScoringFilter,
  CountyScore,
  ScoredComponent,
  DiversityData,
  LifeExpectancyDataMap,
  ContaminationDataMap,
  EconomicDataMap,
  HousingDataMap,
  EquityDataMap,
  TransportationDataMap,
} from '@/types/mapTypes'

/**
 * All loaded data maps, passed in from useMapData refs.
 */
export interface DataMaps {
  diversityData: Ref<DiversityData>
  lifeExpectancyData: Ref<LifeExpectancyDataMap>
  countyContaminationCounts: ContaminationDataMap
  economicData: Ref<EconomicDataMap>
  housingData: Ref<HousingDataMap>
  equityData: Ref<EquityDataMap>
  transportationData: Ref<TransportationDataMap>
  /** P5-18: internal library layers, keyed by layer id → { GEOID → value }.
   *  Registered at runtime after login; empty (and unused) on the public map. */
  internalLayerValues: Ref<Record<string, Record<string, number>>>
  /**
   * The counties the map draws, when the caller knows them. The scoring runs
   * over every code any file mentions, and those are not one vintage: most
   * files carry Connecticut's nine planning regions, the outlines and the
   * site counts its eight old counties. A layer that says "a county I leave
   * out is a real 0" means the counties of its own vintage, which is the
   * outlines'. Without this set the rule is not applied at all — an absent
   * county stays no data, which is the reading that cannot flatter a score.
   */
  knownCounties?: { readonly value: ReadonlySet<string> }
}

/**
 * A county's value in a layer, as the LAYER means it — which is not always
 * what the file holds. A layer may say that a county it leaves out is a real
 * 0 (the site counts list only counties with a site) or that a stored 0 is no
 * figure at all (nobody's weekly wage is $0); `countyValueOf` applies that
 * rule, the same one the map's "No data" state reads, so a county is never
 * hatched on the map and scored as the worst in the ranking.
 */
function getRawValue(
  geoId: string,
  layerId: string,
  dataKey: string,
  dataMaps: DataMaps
): number | undefined {
  const known = dataMaps.knownCounties?.value
  // A held layer whose numbers have not landed (or did not load) is not a
  // layer with nothing in it: no county of it is absent yet.
  const landed = !layerId.startsWith('internal-') || !!dataMaps.internalLayerValues.value[layerId]
  const inCoverage = landed && !!known && known.size > 0 && known.has(geoId)
  const value = countyValueOf(layerId, storedValue(geoId, layerId, dataKey, dataMaps), inCoverage, geoId)
  return typeof value === 'number' ? value : undefined
}

/**
 * What the data map holds for a layer and a county: the number, or undefined
 * if the county or field is not there. Not yet read through the layer's rule.
 */
function storedValue(
  geoId: string,
  layerId: string,
  dataKey: string,
  dataMaps: DataMaps
): number | undefined {
  // Internal layers (P5-18) carry their own { GEOID → number } map; the
  // registry id prefix is the routing key, not a dataKey lookup.
  if (layerId.startsWith('internal-')) {
    const v = dataMaps.internalLayerValues.value[layerId]?.[geoId]
    return typeof v === 'number' && !isNaN(v) ? v : undefined
  }

  let record: Record<string, any> | undefined

  switch (layerId) {
    case 'diversity_index':
    case 'pct_Black':
      record = dataMaps.diversityData.value[geoId]
      break
    case 'life_expectancy':
      record = dataMaps.lifeExpectancyData.value[geoId]
      break
    case 'contamination': {
      const contam = dataMaps.countyContaminationCounts[geoId]
      if (contam == null) return undefined
      if (typeof contam === 'number') return contam
      return (contam as any).total
    }
    case 'avg_weekly_wage':
    case 'median_income_by_race':
      record = dataMaps.economicData.value[geoId]
      break
    case 'median_home_value':
    case 'median_property_tax':
    case 'homeownership_by_race':
      record = dataMaps.housingData.value[geoId]
      break
    case 'poverty_by_race':
    case 'black_progress_index':
      record = dataMaps.equityData.value[geoId]
      break
    case 'commute_time':
    case 'drove_alone':
    case 'public_transit':
      record = dataMaps.transportationData.value[geoId]
      break
    default:
      return undefined
  }

  if (!record) return undefined

  const val = record[dataKey]
  if (val == null) return undefined

  const num = typeof val === 'string' ? parseFloat(val) : val
  return typeof num === 'number' && !isNaN(num) ? num : undefined
}

/**
 * Normalize a value to [0, 1] using min-max scaling.
 * Clamps to [0, 1] if value is outside range.
 */
function normalize(value: number, min: number, max: number): number {
  if (max === min) return 0
  return Math.max(0, Math.min(1, (value - min) / (max - min)))
}

/**
 * Evaluate a single filter against a county.
 * Returns false (filter failed) if the county's value doesn't match.
 * Missing data is treated as filter-failed (conservative: we can't confirm it passes).
 */
function passesFilter(
  geoId: string,
  filter: ScoringFilter,
  dataMaps: DataMaps
): boolean {
  const def = LAYER_REGISTRY[filter.layerId]
  if (!def) return true // unknown filter layer → skip it

  const value = getRawValue(geoId, filter.layerId, def.dataKey, dataMaps)
  if (value === undefined) return false // missing data → fail filter

  switch (filter.operator) {
    case 'greater_than':
      return value > filter.value
    case 'less_than':
      return value < filter.value
    case 'between': {
      const max = filter.max ?? Number.POSITIVE_INFINITY
      return value >= filter.value && value <= max
    }
    default:
      return true
  }
}

/**
 * Collect all unique GEOIDs across all data maps.
 */
/**
 * One layer's RAW numbers, county by county (P9-7).
 *
 * The free analyses describe a layer in its own units — a poverty rate in
 * percent, a wage in dollars — so they need the values before normalisation,
 * which is the one thing `computeScores` deliberately throws away. Same
 * accessor the scorer uses, so a layer cannot describe itself one way and
 * score another.
 */
export function rawLayerValues(layerId: string, dataMaps: DataMaps): Record<string, number> {
  const def = LAYER_REGISTRY[layerId]
  if (!def && !layerId.startsWith('internal-')) return {}
  const out: Record<string, number> = {}
  for (const geoId of getAllGeoIds(dataMaps)) {
    const value = getRawValue(geoId, layerId, def?.dataKey ?? '', dataMaps)
    if (typeof value === 'number' && Number.isFinite(value)) out[geoId] = value
  }
  return out
}

function getAllGeoIds(dataMaps: DataMaps): Set<string> {
  const ids = new Set<string>()
  for (const id of Object.keys(dataMaps.diversityData.value)) ids.add(id)
  for (const id of Object.keys(dataMaps.lifeExpectancyData.value)) ids.add(id)
  for (const id of Object.keys(dataMaps.countyContaminationCounts)) ids.add(id)
  for (const id of Object.keys(dataMaps.economicData.value)) ids.add(id)
  for (const id of Object.keys(dataMaps.housingData.value)) ids.add(id)
  for (const id of Object.keys(dataMaps.equityData.value)) ids.add(id)
  for (const id of Object.keys(dataMaps.transportationData.value)) ids.add(id)
  for (const layer of Object.values(dataMaps.internalLayerValues.value)) {
    for (const id of Object.keys(layer)) ids.add(id)
  }
  // A county the map draws and no file mentions still has a value in a layer
  // that reads absence as 0 — 24 Puerto Rico municipios have no listed site
  // and are in no other file. Leaving them out hatched the places with no
  // sites beside coloured neighbours that have some.
  for (const id of dataMaps.knownCounties?.value ?? []) ids.add(id)
  return ids
}

/**
 * Score all counties against a scoring query, optionally applying filters.
 * Filtered-out counties get score=null and filteredOut=true.
 */
/**
 * Score every county against one query, with no reactivity and no map.
 *
 * Exported for P9-6c: the weight editor needs the SAVED formula's scores to
 * say how far a drag moved things, and the only honest baseline is one this
 * same function produced. Comparing a live score against the server-side
 * stored composite measured the difference between two scoring engines, which
 * swamped the edit — it read "half the counties moved 305 places" when nothing
 * had been changed at all.
 */
export function computeScores(
  query: ScoringQuery,
  dataMaps: DataMaps,
  filters: ScoringFilter[] = []
): Map<string, CountyScore> {
  const results = new Map<string, CountyScore>()

  if (query.length === 0) return results

  // Pre-resolve layer definitions
  const layers = query
    .filter((q) => q.weight > 0)
    .map((q) => {
      const def = LAYER_REGISTRY[q.layerId]
      if (!def) return null
      return { query: q, def }
    })
    .filter(Boolean) as { query: ScoringQuery[number]; def: (typeof LAYER_REGISTRY)[string] }[]

  if (layers.length === 0) return results

  const geoIds = getAllGeoIds(dataMaps)

  for (const geoId of geoIds) {
    // Apply filters first — any failure excludes the county from scoring
    if (filters.length > 0) {
      const allPass = filters.every((f) => passesFilter(geoId, f, dataMaps))
      if (!allPass) {
        results.set(geoId, {
          geoId,
          score: null,
          components: [],
          missingLayers: [],
          filteredOut: true,
        })
        continue
      }
    }

    const components: ScoredComponent[] = []
    const missingLayers: string[] = []
    let weightedSum = 0
    let availableWeight = 0

    for (const { query: q, def } of layers) {
      const rawValue = getRawValue(geoId, q.layerId, def.dataKey, dataMaps)

      if (rawValue === undefined) {
        missingLayers.push(q.layerId)
        continue
      }

      let normalizedValue = normalize(rawValue, def.range.min, def.range.max)

      // Apply direction: if lower_better, invert so lower raw = higher score
      const direction = q.direction || def.direction || 'higher_better'
      if (direction === 'lower_better') {
        normalizedValue = 1 - normalizedValue
      }

      weightedSum += normalizedValue * q.weight
      availableWeight += q.weight

      components.push({
        layerId: q.layerId,
        rawValue,
        normalizedValue,
        weight: q.weight,
        direction,
      })
    }

    // Skip counties with no available data at all
    if (availableWeight === 0) {
      results.set(geoId, {
        geoId,
        score: null,
        components: [],
        missingLayers: layers.map((l) => l.query.layerId),
      })
      continue
    }

    // Penalize missing data: divide by the TOTAL declared weight, not just
    // the available portion. A county missing one of two equally-weighted
    // layers maxes out at ~50% — its single available layer can no longer
    // pump the composite to 100%. This keeps incomplete counties in the
    // ranking (so the user can still see them) but pushes them down where
    // they belong instead of letting them tie complete-data counties at the top.
    const totalDeclaredWeight = layers.reduce((sum, l) => sum + l.query.weight, 0)
    const score = (weightedSum / totalDeclaredWeight) * 100

    results.set(geoId, { geoId, score, components, missingLayers })
  }

  return results
}

/**
 * Composable for dynamic personalized scoring.
 *
 * @param query - Reactive scoring query (layers + weights + directions)
 * @param dataMaps - All loaded data maps from useMapData
 * @param filters - Optional reactive filters applied before scoring
 */
export function usePersonalizedScore(
  query: Ref<ScoringQuery>,
  dataMaps: DataMaps,
  filters?: Ref<ScoringFilter[]>
) {
  const scores: ComputedRef<Map<string, CountyScore>> = computed(() => {
    return computeScores(query.value, dataMaps, filters?.value || [])
  })

  const rankedCounties: ComputedRef<CountyScore[]> = computed(() => {
    const ranked: CountyScore[] = []
    for (const cs of scores.value.values()) {
      if (cs.score !== null && !cs.filteredOut) ranked.push(cs)
    }
    // Sort by score (descending), then by population (descending) as a
    // tiebreaker so single-layer queries with many tied 100s (e.g.
    // "highest Black poverty rate" — small counties commonly hit 100%)
    // don't return an arbitrary order. Larger counties surface first
    // since they're more journalistically representative and less
    // dominated by small-sample noise. Final fallback: GEOID for
    // deterministic ordering when all else ties.
    ranked.sort((a, b) => {
      const ds = (b.score as number) - (a.score as number)
      if (Math.abs(ds) > 1e-9) return ds
      const popA = dataMaps.diversityData.value[a.geoId]?.totalPopulation ?? 0
      const popB = dataMaps.diversityData.value[b.geoId]?.totalPopulation ?? 0
      if (popA !== popB) return popB - popA
      return a.geoId.localeCompare(b.geoId)
    })
    return ranked
  })

  /** GEOIDs of counties excluded by filters (for choropleth styling) */
  const filteredOutCountyIds: ComputedRef<Set<string>> = computed(() => {
    const ids = new Set<string>()
    for (const cs of scores.value.values()) {
      if (cs.filteredOut) ids.add(cs.geoId)
    }
    return ids
  })

  return {
    scores,
    rankedCounties,
    filteredOutCountyIds,
  }
}
