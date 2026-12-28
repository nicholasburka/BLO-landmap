import { describe, it, expect, beforeEach } from 'vitest'
import { useAddressSearch } from '@/composables/useAddressSearch'
import { useMapState, type MapState } from '@/composables/useMapState'
import type { CountyFeature } from '@/types/mapTypes'

/**
 * DW-4. Lifted out of `WorkingSetWorkspace`'s `resolveAddress` /
 * `onAddressFound`, so any pane can mount the search without copying it.
 *
 * Two counties, both unit squares so the ray-casting math is obvious: County
 * A sits at [0,0]-[1,1], County B at [2,0]-[3,1], with open water between and
 * around them.
 */
const COUNTY_A: CountyFeature = {
  type: 'Feature',
  properties: { GEOID: '11111', NAME: 'Alpha' },
  geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] },
}
const COUNTY_B: CountyFeature = {
  type: 'Feature',
  properties: { GEOID: '22222', NAME: 'Bravo' },
  geometry: { type: 'Polygon', coordinates: [[[2, 0], [3, 0], [3, 1], [2, 1], [2, 0]]] },
}

let state: MapState

beforeEach(() => {
  state = useMapState()
  state.data.countiesData.value = {
    type: 'FeatureCollection',
    features: [COUNTY_A, COUNTY_B],
  } as never
})

describe('useAddressSearch (DW-4)', () => {
  it('places a point in the county whose polygon holds it', () => {
    const search = useAddressSearch(state)
    expect(search.resolve([0.5, 0.5])).toMatchObject({ geoId: '11111', countyLabel: 'Alpha' })
    expect(search.resolve([2.5, 0.5])).toMatchObject({ geoId: '22222', countyLabel: 'Bravo' })
  })

  it('says plainly when a point is in no county this pane draws', () => {
    const search = useAddressSearch(state)
    expect(search.resolve([10, 10])).toEqual({ geoId: null, countyLabel: '', values: [] })
  })

  it('reads what the pane currently has switched on, not every layer that exists', () => {
    state.data.economicData.value = { '11111': { avg_weekly_wage: 950 } as never }
    state.layers.economic.value = ['avg_weekly_wage']

    const search = useAddressSearch(state)
    const result = search.resolve([0.5, 0.5])
    expect(result.values).toEqual([{ id: 'avg_weekly_wage', name: 'Average Weekly Wage', value: 950 }])
  })

  it('says a switched-on layer has no number here, rather than omitting it', () => {
    state.layers.economic.value = ['avg_weekly_wage']
    const search = useAddressSearch(state)
    // County B has no economicData entry at all.
    const result = search.resolve([2.5, 0.5])
    expect(result.values).toEqual([{ id: 'avg_weekly_wage', name: 'Average Weekly Wage', value: null }])
  })

  it('flies to the point either way — found a county or not', () => {
    const search = useAddressSearch(state)
    search.resolve([0.5, 0.5])
    expect(search.fit.value).toEqual({ center: [0.5, 0.5], zoom: 9, duration: 800 })

    search.resolve([10, 10])
    expect(search.fit.value).toEqual({ center: [10, 10], zoom: 9, duration: 800 })
  })

  it('exposes the hit so a host can pass its GEOID to focusGeoId', () => {
    const search = useAddressSearch(state)
    search.resolve([0.5, 0.5])
    expect(search.found.value).toEqual({ center: [0.5, 0.5], geoId: '11111' })
    expect(search.label.value).toBe('Alpha')
  })

  it('clears the hit, the fit and the label together', () => {
    const search = useAddressSearch(state)
    search.resolve([0.5, 0.5])
    search.clear()
    expect(search.fit.value).toBeNull()
    expect(search.found.value).toBeNull()
    expect(search.label.value).toBe('')
  })

  it('never resolves a county without a data store — there is nothing to test the point against', () => {
    const search = useAddressSearch({ layers: state.layers, query: state.query })
    const result = search.resolve([0.5, 0.5])
    expect(result).toEqual({ geoId: null, countyLabel: '', values: [] })
    // The map still flies to where the reader typed, even with nothing to say about it.
    expect(search.fit.value).toEqual({ center: [0.5, 0.5], zoom: 9, duration: 800 })
  })
})

describe('an absent county in a layer that counts it as 0', () => {
  it('answers 0 at the address, as the map does', () => {
    state.data.countyContaminationCounts['22222'] = { total: 4 } as never
    state.layers.contaminationChoropleth.value = true
    const result = useAddressSearch(state).resolve([0.5, 0.5])
    expect(result.values).toMatchObject([{ id: 'contamination', value: 0 }])
  })
})
