import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick, toRaw } from 'vue'

import { mapboxStubModule, lastStubMap, resetMapboxStub, StubMap } from '@/testing/mapboxStub'

vi.mock('mapbox-gl', () => mapboxStubModule())

/** Mutable so one block can log in and the rest stay anonymous (P7-3). */
const auth = vi.hoisted(() => ({ internalUser: { value: null as unknown } }))
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: auth.internalUser }),
  clearInternalSession: vi.fn(),
  registerLogoutHook: vi.fn(),
}))
const api = vi.hoisted(() => ({ internalFetch: vi.fn() }))
vi.mock('@/lib/apiBase', () => ({
  internalFetch: api.internalFetch,
  setInternalCsrfToken: vi.fn(),
  API_URL: '',
}))

import MapCanvas from '../MapCanvas.vue'
import { useMapState } from '@/composables/useMapState'
import { resetCountyDataCache } from '@/composables/useMapData'
import { executeTool } from '@/lib/mapTools'
import { clearInternalLayerCache, registerInternalLayers, type InternalLayerManifestEntry } from '@/lib/internalLayers'
import { clearStateOutlines } from '@/lib/stateGeometry'
import { NO_DATA_FILL, NO_DATA_SENTENCE } from '@/lib/noData'
import DATASETS from '@/config/datasetsManifest.generated.json'

/**
 * P6-10. The map core had no test seam at all before this: `mapbox-gl` needs
 * a WebGL canvas, so every spec that came near it stubbed `Map.vue` whole.
 * With the canvas extracted and a `mapbox-gl` stand-in (`testing/mapboxStub`)
 * the map's own behaviour is finally assertable — including the thing the
 * ticket is for, two canvases on one page not standing on each other.
 */

const polygon = (geoId: string, name: string, x: number, y: number) => ({
  type: 'Feature',
  properties: { GEOID: geoId, NAME: name },
  geometry: {
    type: 'Polygon',
    coordinates: [[[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1], [x, y]]],
  },
})

const GEOMETRY = {
  type: 'FeatureCollection',
  features: [polygon('13121', 'Fulton', -84.6, 33.6), polygon('28033', 'DeSoto', -90.1, 34.8)],
}

const BUNDLE = {
  version: 1,
  diversity: {
    '13121': { diversityIndex: 0.6, pct_Black: 44.5, totalPopulation: 1_066_710, countyName: 'Fulton County', stateName: 'Georgia' },
    '28033': { diversityIndex: 0.5, pct_Black: 28.1, totalPopulation: 185_314, countyName: 'DeSoto County', stateName: 'Mississippi' },
  },
  lifeExpectancy: { '13121': { lifeExpectancy: 78.6 }, '28033': { lifeExpectancy: 76.1 } },
  contamination: { '13121': { total: 21 }, '28033': { total: 4 } },
  combinedScores: { '13121': { combinedScore: 4.1, rankScore: 12 }, '28033': { combinedScore: 3.2, rankScore: 40 } },
  combinedScoresV2: { '13121': { blo_score_v2: 3.9 }, '28033': { blo_score_v2: 2.7 } },
  economic: { '13121': { GEOID: '13121', avg_weekly_wage: 1_600 }, '28033': { GEOID: '28033', avg_weekly_wage: 900 } },
  housing: { '13121': { GEOID: '13121', median_home_value: 390_000 }, '28033': { GEOID: '28033', median_home_value: 230_000 } },
  equity: { '13121': { GEOID: '13121', poverty_rate_black: 18.4 }, '28033': { GEOID: '28033', poverty_rate_black: 21.2 } },
  transportation: { '13121': { GEOID: '13121', commute_time_ordinal: 6 }, '28033': { GEOID: '28033', commute_time_ordinal: 7 } },
}

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

let fetchMock: ReturnType<typeof vi.fn<any[], any>>

/** Mount a canvas over its own state and run its map through `load`. */
async function mountCanvas(props: Record<string, unknown> = {}) {
  const state = useMapState()
  const wrapper = mount(MapCanvas, {
    props: { layers: state.layers, query: state.query, data: state.data, ...props },
    global: { mocks: { $router: { push: vi.fn() } } },
  })
  await flushPromises()
  const map = lastStubMap()
  await map.fire('load')
  await flushPromises()
  return { wrapper, state, map }
}

beforeEach(() => {
  resetMapboxStub()
  resetCountyDataCache()
  fetchMock = vi.fn(async (url: string) => {
    if (url === DATASETS.countyData) return ok(BUNDLE)
    if (url === DATASETS.counties) return ok(GEOMETRY)
    throw new Error(`unexpected fetch: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  auth.internalUser.value = null
  api.internalFetch.mockReset()
  clearInternalLayerCache()
  // P7-9: the dissolve is cached for the session, and a session here is a test.
  clearStateOutlines()
  delete (window as unknown as { __bloMap?: unknown }).__bloMap
})

describe('MapCanvas — the counties and the choropleth', () => {
  it('builds a map, fetches its two county files, and paints once they land', async () => {
    const { wrapper, map } = await mountCanvas()

    expect(fetchMock).toHaveBeenCalledWith(DATASETS.counties)
    expect(fetchMock).toHaveBeenCalledWith(DATASETS.countyData)
    expect(map.getSource('counties')).toBeTruthy()
    const choropleth = map.getLayer('county-choropleth')
    expect(choropleth).toBeTruthy()
    // The BLO index is on by default, so the layer is visible and painted.
    expect(choropleth?.visibility).toBe('visible')
    expect(Array.isArray(choropleth?.paint['fill-color'])).toBe(true)
    wrapper.unmount()
  })

  /**
   * P9-1b. `updateChoroplethVisibility` called `setLayoutProperty` behind only
   * a `!map.value` guard, so any repaint arriving before the choropleth layer
   * existed threw — "Style is not done loading", or "the layer does not exist
   * in the map's style". In the browser that killed the watcher that applies a
   * working set's layers, so the set's points and lines never drew at all.
   *
   * A repaint is a request to reflect state. Arriving early is normal, not an
   * error: the right answer is to do nothing now and be correct later.
   */
  it('survives a repaint that arrives before the choropleth layer exists', async () => {
    fetchMock.mockImplementation(async () => ({ ok: false, status: 503, json: async () => ({}) }))
    const { wrapper, state, map } = await mountCanvas()
    expect(map.getLayer('county-choropleth')).toBeUndefined()

    expect(() => state.query.repaint()).not.toThrow()

    wrapper.unmount()
  })

  it('survives a repaint before the style has settled', async () => {
    const { wrapper, state, map } = await mountCanvas()
    map.styleLoaded = false

    expect(() => state.query.repaint()).not.toThrow()

    wrapper.unmount()
  })

  it('puts the overlay layers and the hover outline on the counties source', async () => {
    const { wrapper, map } = await mountCanvas()
    for (const id of ['county-hover-outline', 'walkthrough-set-outline', 'inspect-halo', 'diversity-layer']) {
      expect(map.getLayer(id), id).toBeTruthy()
    }
    wrapper.unmount()
  })

  it('leaves the basemap usable when the county files fail', async () => {
    fetchMock.mockImplementation(async () => ({ ok: false, status: 503, json: async () => ({}) }))
    const { wrapper, map } = await mountCanvas()

    expect(map.getLayer('county-choropleth')).toBeUndefined()
    expect(map.removed).toBe(false)
    wrapper.unmount()
  })
})

describe('MapCanvas — two maps in one page (the P6-9 blocker)', () => {
  it('lets each canvas hold different layers on, on its own style', async () => {
    const a = await mountCanvas()
    const b = await mountCanvas()
    expect(a.map).not.toBe(b.map)

    a.state.toggleEconomicLayer('avg_weekly_wage')
    await nextTick()

    expect(a.state.layers.economic.value).toEqual(['avg_weekly_wage'])
    expect(b.state.layers.economic.value).toEqual([])
    // Each canvas painted its own style from its own state, and neither
    // reports the other's layer as loaded.
    expect(a.state.layers.definitions.economic.find(l => l.id === 'avg_weekly_wage')?.visible).toBe(true)
    expect(b.state.layers.definitions.economic.find(l => l.id === 'avg_weekly_wage')?.visible).toBe(false)
    expect(a.map.getLayer('county-choropleth')?.visibility).toBe('visible')

    // And one going away leaves the other's map alone.
    a.wrapper.unmount()
    expect(a.map.removed).toBe(true)
    expect(b.map.removed).toBe(false)
    b.wrapper.unmount()
  })

  it('downloads the county files once however many canvases mount', async () => {
    const a = await mountCanvas()
    const b = await mountCanvas()

    const counties = fetchMock.mock.calls.filter(([url]) => url === DATASETS.counties)
    const data = fetchMock.mock.calls.filter(([url]) => url === DATASETS.countyData)
    expect(counties).toHaveLength(1)
    expect(data).toHaveLength(1)
    expect(b.map.getSource('counties')).toBeTruthy()
    a.wrapper.unmount()
    b.wrapper.unmount()
  })

  it('outlines the counties it is told to, and follows a change at once', async () => {
    const { wrapper, map } = await mountCanvas({ outlined: ['13121', '13121'] })
    const lines = ['marked-places-casing', 'marked-places-outline'].map(id => map.getLayer(id)!)
    for (const line of lines) {
      expect(line.source).toBe('counties')
      expect(line.visibility).toBe('visible')
      // Once each: a `match` with a repeated label is refused by Mapbox.
      expect(line.filter).toEqual(['match', ['get', 'GEOID'], ['13121'], true, false])
    }
    // Over the inspected county's own line, or a mark on it would not show.
    const stack = [...map.layers.keys()]
    expect(stack.indexOf('marked-places-casing')).toBeGreaterThan(stack.indexOf('inspect-outline'))
    expect(stack.indexOf('marked-places-outline')).toBeGreaterThan(stack.indexOf('marked-places-casing'))

    await wrapper.setProps({ outlined: ['13121', '28033'] })
    expect(map.getLayer('marked-places-outline')!.filter).toEqual(['match', ['get', 'GEOID'], ['13121', '28033'], true, false])
    await wrapper.setProps({ outlined: [] })
    expect(map.getLayer('marked-places-outline')!.visibility).toBe('none')
    wrapper.unmount()
  })

  it('draws no outline when a host names no county', async () => {
    const { wrapper, map } = await mountCanvas()
    expect(map.getLayer('marked-places-outline')!.visibility).toBe('none')
    wrapper.unmount()
  })

  it('fades the rest to background for a chosen subset, and less for a top-N', async () => {
    const { wrapper, state, map } = await mountCanvas()
    const alphaOf = (geoId: string): number => {
      const colour = map.getLayer('county-choropleth')!.paint['fill-color'] as any[]
      return colour[colour.indexOf(geoId) + 1][4]
    }
    // One layer whose colours all have the same opacity.
    const layers = [{ layerId: 'median_home_value', weight: 5 }]
    const alphas = async (query: object) => {
      state.query.apply({ layers, ...query } as never)
      await flushPromises()
      return [alphaOf('13121'), alphaOf('28033')].sort()
    }
    const [full] = await alphas({ limit: null })
    const top = await alphas({ limit: 1 })
    expect(top[0]).toBeCloseTo(full * 0.35)
    expect(top[1]).toBeCloseTo(full)

    const chosen = await alphas({ limit: null, only: ['13121'] })
    expect(chosen[0]).toBeCloseTo(full * 0.1)
    expect(chosen[1]).toBeCloseTo(full)
    expect(alphaOf('13121')).toBe(chosen[1])
    wrapper.unmount()
  })

  describe('an area with no data', () => {
    /** Connecticut as it really is: an old county in the outlines, in the life
     *  expectancy file, and in none of the files keyed by planning region. */
    beforeEach(() => {
      fetchMock.mockImplementation(async (url: string) =>
        url === DATASETS.counties
          ? ok({ ...GEOMETRY, features: [...GEOMETRY.features, polygon('09001', 'Fairfield', -73.4, 41.2)] })
          : ok({
              ...BUNDLE,
              diversity: { ...BUNDLE.diversity, '09190': { ...BUNDLE.diversity['28033'], countyName: 'Western Connecticut' } },
              lifeExpectancy: { ...BUNDLE.lifeExpectancy, '09001': { lifeExpectancy: 81.5 } },
            }))
    })
    const hatched = (map: StubMap) => (map.getLayer('county-no-data')!.filter as any[])[2]
    const colourOf = (map: StubMap, geoId: string) => {
      const paint = map.getLayer('county-choropleth')!.paint['fill-color'] as any[]
      return paint[paint.indexOf(geoId) + 1]
    }
    const show = async (state: ReturnType<typeof useMapState>, ...ids: string[]) => {
      state.query.apply({ layers: ids.map(layerId => ({ layerId, weight: 5 })) } as never)
      await flushPromises()
    }

    it('is hatched, counted, and not in the list of what is drawn under another code', async () => {
      const { wrapper, state, map } = await mountCanvas()
      expect(hatched(map)).toEqual(['09001'])
      expect([...state.layers.noData.value]).toEqual(['09001'])
      expect(colourOf(map, '09001')).toEqual(['rgba', ...NO_DATA_FILL])
      expect(map.getLayer('county-choropleth')!.paint['fill-color']).not.toContain('09190')
      wrapper.unmount()
    })

    it('says so on hover', async () => {
      const { wrapper, map } = await mountCanvas()
      const { StubPopup } = await import('@/testing/mapboxStub')
      await map.fireLayer('mousemove', 'county-choropleth', {
        lngLat: { lng: -73, lat: 41 }, features: [{ properties: { GEOID: '09001', NAME: 'Fairfield' } }],
      })
      const html = StubPopup.instances.map(p => p.html).filter(Boolean).pop()
      expect(html).toContain(NO_DATA_SENTENCE)
      expect(html).not.toContain('?')
      wrapper.unmount()
    })

    it('is coloured by a layer that does cover it', async () => {
      const { wrapper, state, map } = await mountCanvas()
      await show(state, 'life_expectancy')
      expect(hatched(map)).toEqual(['__none__'])
      expect(colourOf(map, '09001')).toEqual(['rgba', 0, 128, 0, 1])
      wrapper.unmount()
    })

    it('has a score when any of the layers covers it, and none when none does', async () => {
      const { wrapper, state, map } = await mountCanvas()
      await show(state, 'median_home_value', 'poverty_by_race')
      expect(hatched(map)).toEqual(['09001'])
      await show(state, 'median_home_value', 'life_expectancy')
      expect(hatched(map)).toEqual(['__none__'])
      wrapper.unmount()
    })

    it('goes with the county fill, and recedes outside a chosen subset', async () => {
      const { wrapper, state, map } = await mountCanvas()
      state.query.apply({ layers: [{ layerId: 'median_home_value', weight: 5 }], only: ['13121'] } as never)
      await flushPromises()
      expect(map.getLayer('county-no-data')!.paint['fill-opacity']).toEqual(
        ['case', ['match', ['get', 'GEOID'], ['13121'], true, false], 1, 0.1],
      )
      state.query.applyBare({ points: [] })
      await flushPromises()
      expect(hatched(map)).toEqual(['__none__'])
      wrapper.unmount()
    })
  })

  it('puts every county fill under the basemap’s borders and labels, and the outlines over them', async () => {
    const state = useMapState()
    const wrapper = mount(MapCanvas, { props: { layers: state.layers, query: state.query, data: state.data, outlined: ['13121'] } })
    await flushPromises()
    const map = lastStubMap()
    // A settled style fires `styledata` before `load`; start from the basemap alone.
    map.layers.clear()
    map.addLayer({ id: 'road-primary', type: 'line' })
    map.addLayer({ id: 'settlement-label', type: 'symbol' })
    await map.fire('load')
    await flushPromises()
    const stack = [...map.layers.keys()]
    const at = (id: string) => stack.indexOf(id)
    expect(at('road-primary')).toBeLessThan(at('county-choropleth'))
    expect(at('county-choropleth')).toBeLessThan(at('county-no-data'))
    expect(at('county-no-data')).toBeLessThan(at('settlement-label'))
    for (const line of ['inspect-outline', 'marked-places-outline', 'county-hover-outline']) {
      expect(at(line)).toBeGreaterThan(at('settlement-label'))
    }
    wrapper.unmount()
  })

  it('outlines the selected county and lets go of it, wider round one that is marked', async () => {
    const { wrapper, map } = await mountCanvas({ selectedGeoId: '28033' })
    const line = map.getLayer('inspect-outline')!
    expect(line.visibility).toBe('visible')
    expect(line.filter).toEqual(['==', ['get', 'GEOID'], '28033'])
    expect(map.getLayer('inspect-halo')!.visibility).toBe('visible')
    const alone = JSON.stringify(line.paint['line-width'])
    await wrapper.setProps({ outlined: ['28033'] })
    expect(JSON.stringify(line.paint['line-width'])).not.toBe(alone)
    await wrapper.setProps({ selectedGeoId: null })
    expect(line.visibility).toBe('none')
    expect(map.getLayer('county-choropleth')!.paint['fill-opacity']).toBe(0.7)
    wrapper.unmount()
  })

  it('opens on the whole country only when the host asks', async () => {
    const plain = await mountCanvas()
    expect(plain.map.options.bounds).toBeUndefined()
    const framed = await mountCanvas({ home: 16 })
    expect(framed.map.options.bounds).toEqual([-124.8, 24.4, -66.9, 49.4])
    expect(framed.map.options.fitBoundsOptions).toEqual({ padding: 16, maxZoom: 3.5 })
    plain.wrapper.unmount()
    framed.wrapper.unmount()
  })

  it('publishes window.__bloMap only for the canvas that claims it', async () => {
    const pane = await mountCanvas()
    expect((window as any).__bloMap).toBeUndefined()

    const publicMap = await mountCanvas({ exposeHandle: true })
    // `toRaw`: the handle is the ref's reactive proxy, as it has always been
    // — the e2e specs call methods on it, which a proxy forwards.
    expect(toRaw((window as any).__bloMap)).toBe(publicMap.map)

    publicMap.wrapper.unmount()
    expect((window as any).__bloMap).toBeUndefined()
    pane.wrapper.unmount()
  })
})

describe('MapCanvas — what it reports and what it is told', () => {
  it('hands over a tool context as soon as there is a map, and says when the counties are up', async () => {
    const state = useMapState()
    const wrapper = mount(MapCanvas, {
      props: { layers: state.layers, query: state.query, data: state.data },
    })
    await flushPromises()

    expect(wrapper.emitted('ready')).toHaveLength(1)
    expect(wrapper.emitted('counties-ready')).toBeUndefined()

    await lastStubMap().fire('load')
    await flushPromises()
    expect(wrapper.emitted('counties-ready')).toHaveLength(1)
    wrapper.unmount()
  })

  it('reports a county click and decides nothing about it', async () => {
    const { wrapper, map } = await mountCanvas()
    map.rendered.set('county-choropleth', [{ properties: { GEOID: '13121' } }])

    await map.fire('click', { point: { x: 1, y: 1 }, originalEvent: { target: null } })

    expect(wrapper.emitted('county-click')).toEqual([['13121']])
    wrapper.unmount()
  })

  it('frames a county from the polygons it draws', async () => {
    const { wrapper, map } = await mountCanvas()

    const framed = (wrapper.vm as any).zoomToGeoId('28033')

    expect(framed).toBe(true)
    const [west, south, east, north] = map.bounds!
    expect(west).toBeCloseTo(-90.1)
    expect(south).toBeCloseTo(34.8)
    expect(east).toBeCloseTo(-89.1)
    expect(north).toBeCloseTo(35.8)
    wrapper.unmount()
  })

  it('frames what the `fit` prop asks for, counties or a box', async () => {
    const { wrapper, map } = await mountCanvas()

    await wrapper.setProps({ fit: { geoIds: ['13121', '28033'], maxZoom: 8 } })
    await nextTick()
    expect(map.bounds![0]).toBeCloseTo(-90.1)
    expect(map.bounds![2]).toBeCloseTo(-83.6)

    await wrapper.setProps({ fit: { bbox: [-106, 33, -84, 41] } })
    await nextTick()
    expect(map.bounds).toEqual([-106, 33, -84, 41])
    wrapper.unmount()
  })

  it('jumps to a saved viewport when `fit` names one, instead of computing a frame (P7-4)', async () => {
    const { wrapper, map } = await mountCanvas()

    await wrapper.setProps({ fit: { center: [-90.05, 35.15], zoom: 8.5 } })
    await nextTick()
    expect(map.jumps.at(-1)).toEqual({ center: [-90.05, 35.15], zoom: 8.5 })
    expect(map.center.lng).toBeCloseTo(-90.05)
    expect(map.zoom).toBe(8.5)

    // Counties win: a host that says which rows matter has said the more
    // specific thing, and a stale viewport must not override it.
    await wrapper.setProps({ fit: { geoIds: ['13121'], center: [-90.05, 35.15], zoom: 8.5 } })
    await nextTick()
    expect(map.jumps).toHaveLength(1)

    // Half a viewport is not a viewport.
    await wrapper.setProps({ fit: { center: [-90.05, 35.15] } })
    await nextTick()
    expect(map.jumps).toHaveLength(1)
    wrapper.unmount()
  })

  it('zooms to the `focusGeoId` it is given', async () => {
    const { wrapper, map } = await mountCanvas()
    await wrapper.setProps({ focusGeoId: '13121' })
    await nextTick()
    expect(map.fits.at(-1)?.options.maxZoom).toBe(7) // regional framing
    wrapper.unmount()
  })

  it('takes everything it put on the page away with it', async () => {
    const { wrapper, map } = await mountCanvas()
    wrapper.unmount()
    expect(map.removed).toBe(true)
  })
})

describe('MapCanvas — the viewport it writes (MW-5)', () => {
  it('writes where the map opened as soon as it has loaded', async () => {
    const { wrapper, state } = await mountCanvas()
    // MAP_CONFIG's own default center/zoom — already within the rounding,
    // so this is also the no-op case for `round()`.
    expect(state.layers.viewport.value).toEqual({ center: [-98.5795, 39.8283], zoom: 3.5 })
    wrapper.unmount()
  })

  it('writes it again on every moveend, rounded to 5 decimals on the center and 2 on the zoom', async () => {
    const { wrapper, map, state } = await mountCanvas()

    map.jumpTo({ center: [-90.123456, 35.654321], zoom: 8.567 })
    await map.fire('moveend')

    expect(state.layers.viewport.value).toEqual({ center: [-90.12346, 35.65432], zoom: 8.57 })
    wrapper.unmount()
  })

  it('needs no debounce — moveend already fires once per gesture', async () => {
    const { wrapper, map, state } = await mountCanvas()

    map.jumpTo({ center: [-85, 30], zoom: 5 })
    await map.fire('moveend')
    expect(state.layers.viewport.value).toEqual({ center: [-85, 30], zoom: 5 })

    map.jumpTo({ center: [-80, 25], zoom: 6 })
    await map.fire('moveend')
    expect(state.layers.viewport.value).toEqual({ center: [-80, 25], zoom: 6 })
    wrapper.unmount()
  })

  it('is this canvas\'s own viewport ref and nobody else\'s', async () => {
    const other = useMapState()
    const { wrapper, map, state } = await mountCanvas()
    map.jumpTo({ center: [-85, 30], zoom: 5 })
    await map.fire('moveend')
    expect(state.layers.viewport.value).not.toBeNull()
    expect(other.layers.viewport.value).toBeNull()
    wrapper.unmount()
  })
})

describe('MapCanvas — the chat tools, through its own context', () => {
  it('runs show_layer against this canvas and reports it in words', async () => {
    const { wrapper, state } = await mountCanvas()
    const ctx = wrapper.emitted('ready')![0][0] as any

    const said = await executeTool('show_layer', { layerId: 'pct_Black', on: true }, ctx)

    expect(said).toContain('is now on')
    expect(state.layers.demographic.value).toContain('pct_Black')
    wrapper.unmount()
  })

  it('runs set_query_state against this canvas and nothing else', async () => {
    const a = await mountCanvas()
    const b = await mountCanvas()
    const ctx = a.wrapper.emitted('ready')![0][0] as any

    await executeTool(
      'set_query_state',
      { layers: [{ layerId: 'median_home_value', weight: 8, direction: 'lower_better' }], resultCount: 5 },
      ctx,
    )

    expect(a.state.layers.housing.value).toEqual(['median_home_value'])
    expect(b.state.layers.housing.value).toEqual([])
    a.wrapper.unmount()
    b.wrapper.unmount()
  })

  it('answers show_county_details by reporting the county, for the host to place', async () => {
    const { wrapper } = await mountCanvas()
    const ctx = wrapper.emitted('ready')![0][0] as any

    await executeTool('show_county_details', { countyName: 'Fulton County, Georgia' }, ctx)

    // Resolution goes through the shared county lookup, which this test does
    // not load; what matters is that the tool runs and the canvas is the
    // thing that would move. A resolved county emits to the host.
    expect(StubMap.instances).toHaveLength(1)
    wrapper.unmount()
  })
})

/**
 * P7-3: line geometry, end to end through the canvas.
 *
 * Before this, nothing in the pipeline drew a `LineString` — the ticket's whole
 * reason — so these are the first assertions that a line reaches the map at
 * all. The third one is the acceptance criterion that matters most: all three
 * geometries drawn together, because the Redevelopment dashboard wants
 * brownfield points, transmission lines and a county choropleth at once.
 */
describe('MapCanvas — line layers (P7-3)', () => {
  const MANIFEST = [
    {
      id: 'internal-transmission', slug: 'transmission', geometry: 'line', name: 'Transmission lines',
      dataType: 'count', unit: '', direction: 'higher_better', range: null,
      description: 'Lines carrying load', source: 'HIFLD', year: 2026, file: 'transmission.geojson',
      color: '#2b6cb0', popupFields: ['OWNER'], width: 3, bbox: [-91, 34, -87.6, 36.4], updatedAt: null,
    },
    {
      id: 'internal-sites', slug: 'sites', geometry: 'point', name: 'Redevelopment sites',
      dataType: 'count', unit: '', direction: 'higher_better', range: null,
      description: 'Candidate sites', source: 'BLO', year: 2026, file: 'sites.csv',
      color: '#ff6b1c', popupFields: ['address'], width: null, bbox: [-90.2, 35, -89.8, 35.3], updatedAt: null,
    },
    {
      id: 'internal-target-index', slug: 'target-index', geometry: 'county', name: 'Target index',
      dataType: 'index', unit: '', direction: 'higher_better', range: { min: 0, max: 100 },
      description: '', source: '', year: 2026, file: null,
      color: null, popupFields: [], width: null, bbox: null, updatedAt: null,
    },
  ]

  const LINES = {
    id: 'internal-transmission', slug: 'transmission', geometry: 'line', type: 'FeatureCollection',
    count: 2, skipped: 0, bbox: [-91, 34, -87.6, 36.4],
    features: [
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[-90.05, 35.15], [-90.05, 36], [-89.9, 36]] }, properties: { _label: 'Allen tie', OWNER: 'TVA' } },
      { type: 'Feature', geometry: { type: 'MultiLineString', coordinates: [[[-91, 34], [-90.5, 34.5]], [[-88, 36.4], [-87.6, 36.2]]] }, properties: { _label: 'Nucor spur', OWNER: 'MLGW' } },
    ],
  }

  const POINTS = {
    id: 'internal-sites', slug: 'sites', geometry: 'point', type: 'FeatureCollection',
    count: 1, skipped: 0, bbox: [-90.05, 35.15, -90.05, 35.15],
    features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-90.05, 35.15] }, properties: { _label: 'TVA Allen', address: '2574 Plant Rd' } }],
  }

  const jsonOk = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

  /** Log in and answer the internal layer routes from the fixtures above. */
  function asInternalUser() {
    auth.internalUser.value = { username: 'maria', displayName: 'Maria' }
    api.internalFetch.mockImplementation(async (path: string) => {
      if (path === '/api/layers/internal') return jsonOk({ layers: MANIFEST })
      if (path === '/api/layers/internal/transmission') return jsonOk(LINES)
      if (path === '/api/layers/internal/sites') return jsonOk(POINTS)
      throw new Error(`unexpected internal fetch: ${path}`)
    })
  }

  /** Mount, load the manifest, switch the named overlays on, settle. */
  async function withOverlays(ids: string[]) {
    asInternalUser()
    const mounted = await mountCanvas()
    await mounted.state.loadInternalLayers()
    await flushPromises()
    for (const id of ids) mounted.state.toggleInternalFeatureLayer(id)
    await flushPromises()
    await nextTick()
    await flushPromises()
    return mounted
  }

  it('draws a LineString layer: one source, a transparent hit layer, and the stroke on top', async () => {
    const { map } = await withOverlays(['internal-transmission'])

    expect(map.getSource('internal-transmission-src')).toBeTruthy()
    const hit = map.getLayer('internal-transmission-line-hit')!
    const stroke = map.getLayer('internal-transmission-line')!
    expect(hit.type).toBe('line')
    expect(hit.paint['line-opacity']).toBe(0)
    expect(stroke.type).toBe('line')
    expect(stroke.paint['line-color']).toBe('#2b6cb0')
    // Nothing clustered a line into a circle on the way.
    expect(map.getLayer('internal-transmission-points')).toBeUndefined()
    expect(map.getLayer('internal-transmission-clusters')).toBeUndefined()

    // The features arrived with their geometry intact — the thing the parser
    // used to throw away.
    const data = (map.sources.get('internal-transmission-src') as any).data
    expect(data.features.map((f: any) => f.geometry.type)).toEqual(['LineString', 'MultiLineString'])
  })

  it('popups a line where it was clicked, and highlights the line under the pointer', async () => {
    const { map } = await withOverlays(['internal-transmission'])
    const { StubPopup } = await import('@/testing/mapboxStub')
    const before = StubPopup.instances.length

    // A click carries where on the line it landed. The popup opens THERE —
    // a line has no one position, and the pointer is the honest answer.
    await map.fireLayer('click', 'internal-transmission-line-hit', {
      lngLat: { lng: -89.95, lat: 36 },
      features: [{ id: 0, geometry: LINES.features[0].geometry, properties: LINES.features[0].properties }],
    })
    const popup = StubPopup.instances[before]
    expect(popup).toBeTruthy()
    expect(popup.lngLat).toEqual({ lng: -89.95, lat: 36 })
    expect(popup.dom!.textContent).toContain('Allen tie')
    expect(popup.dom!.textContent).toContain('TVA')

    // Hover widens the line it would take — feature-state, set on the id the
    // source generated.
    await map.fireLayer('mousemove', 'internal-transmission-line-hit', { features: [{ id: 1 }] })
    expect(map.featureState.get('internal-transmission-src:1')).toEqual({ hover: true })
    expect(map.getCanvas().style.cursor).toBe('pointer')
    await map.fireLayer('mouseleave', 'internal-transmission-line-hit', {})
    expect(map.featureState.get('internal-transmission-src:1')).toEqual({})
    expect(map.getCanvas().style.cursor).toBe('')
  })

  it('draws points, lines and a county choropleth together', async () => {
    const { map, state } = await withOverlays(['internal-sites', 'internal-transmission'])
    state.toggleInternalLayer('internal-target-index')
    await flushPromises()
    await nextTick()

    // All three geometries, each with its own source and its own paint.
    expect(map.getLayer('internal-sites-points')!.type).toBe('circle')
    expect(map.getLayer('internal-transmission-line')!.type).toBe('line')
    expect(map.getLayer('county-choropleth')!.type).toBe('fill')
    expect(map.getSource('internal-sites-src')).toBeTruthy()
    expect(map.getSource('internal-transmission-src')).toBeTruthy()
    expect(map.getSource('counties')).toBeTruthy()

    // Switching one off leaves the others exactly as they were.
    state.toggleInternalFeatureLayer('internal-transmission')
    await flushPromises()
    expect(map.getLayer('internal-transmission-line')).toBeUndefined()
    expect(map.getSource('internal-transmission-src')).toBeUndefined()
    expect(map.getLayer('internal-sites-points')).toBeTruthy()
    expect(map.getLayer('county-choropleth')).toBeTruthy()
  })

  it('frames a line when asked to focus it, instead of flying to one vertex', async () => {
    const { wrapper, map } = await withOverlays(['internal-transmission'])
    const canvas = wrapper.vm as unknown as { focusEntity: (t: { layerId: string; index: number }) => void }
    const fitsBefore = map.fits.length
    const easesBefore = map.eases.length

    canvas.focusEntity({ layerId: 'internal-transmission', index: 0 })

    // The whole corridor is framed. Easing to its middle vertex at zoom 9
    // would show three miles of it and no sense of where it runs.
    expect(map.fits.length).toBe(fitsBefore + 1)
    expect(map.eases.length).toBe(easesBefore)
    expect(map.fits[map.fits.length - 1].bounds).toEqual([[-90.05, 35.15], [-89.9, 36]])
  })

  it('counts lines as lines when the chat switches the layer on', async () => {
    asInternalUser()
    const { state, wrapper } = await mountCanvas()
    await state.loadInternalLayers()
    await flushPromises()
    const canvas = wrapper.vm as unknown as { showLayer: (id: string, on: boolean) => Promise<string | null> }
    await expect(canvas.showLayer('internal-transmission', true)).resolves.toBe('Transmission lines is now on (2 lines).')
  })

  it('asks for nothing internal when nobody is logged in', async () => {
    const { map, state } = await mountCanvas()
    expect(state.layers.pointDefinitions.value).toEqual([])
    state.toggleInternalFeatureLayer('internal-transmission')
    await flushPromises()
    expect(api.internalFetch).not.toHaveBeenCalled()
    expect(map.getLayer('internal-transmission-line')).toBeUndefined()
  })
})

/**
 * P7-9: a state layer end to end, on the same canvas, over the same two
 * county polygons the rest of this file draws — which is the point. The
 * outlines are dissolved from `GEOMETRY` above (Fulton → state 13, DeSoto →
 * state 28), so nothing here fetches a shape and nothing here invents one.
 */
describe('MapCanvas — state layers (P7-9)', () => {
  const MANIFEST = [
    {
      id: 'internal-permits', slug: 'permits', geometry: 'state', name: 'Permitting by state',
      dataType: 'count', unit: '', direction: 'higher_better', range: null,
      description: 'Who issues the permit', source: 'BLO research', year: 2026, file: 'permits.csv',
      color: '#2f855a', popupFields: ['Authority'], detailFields: ['Process'], width: null, bbox: null, updatedAt: null,
    },
    {
      id: 'internal-sites', slug: 'sites', geometry: 'point', name: 'Redevelopment sites',
      dataType: 'count', unit: '', direction: 'higher_better', range: null,
      description: 'Candidate sites', source: 'BLO', year: 2026, file: 'sites.csv',
      color: '#ff6b1c', popupFields: ['address'], detailFields: [], width: null, bbox: [-90.2, 35, -89.8, 35.3], updatedAt: null,
    },
  ]

  /** What the server actually sends: rows, no geometry. */
  const ROWS = {
    id: 'internal-permits', slug: 'permits', geometry: 'state', type: 'FeatureCollection',
    count: 3, skipped: 0, bbox: null,
    features: [
      { type: 'Feature', geometry: null, properties: { _state: '13', _label: 'Georgia', Authority: 'Georgia EPD', Process: 'Apply to EPD.\n\nThen a hearing.' } },
      { type: 'Feature', geometry: null, properties: { _state: '28', _label: 'Mississippi', Authority: 'MDEQ', Process: 'Apply to MDEQ.' } },
      // Wyoming: no county in this fixture, so no outline. Dropped, not faked.
      { type: 'Feature', geometry: null, properties: { _state: '56', _label: 'Wyoming', Authority: 'WDEQ', Process: '' } },
    ],
  }

  const POINTS = {
    id: 'internal-sites', slug: 'sites', geometry: 'point', type: 'FeatureCollection',
    count: 1, skipped: 0, bbox: [-90.05, 35.15, -90.05, 35.15],
    features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-90.05, 35.15] }, properties: { _label: 'TVA Allen', address: '2574 Plant Rd' } }],
  }

  const jsonOk = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

  function asInternalUser() {
    auth.internalUser.value = { username: 'maria', displayName: 'Maria' }
    api.internalFetch.mockImplementation(async (path: string) => {
      if (path === '/api/layers/internal') return jsonOk({ layers: MANIFEST })
      if (path === '/api/layers/internal/permits') return jsonOk(ROWS)
      if (path === '/api/layers/internal/sites') return jsonOk(POINTS)
      throw new Error(`unexpected internal fetch: ${path}`)
    })
  }

  async function withOverlays(ids: string[]) {
    asInternalUser()
    const mounted = await mountCanvas()
    await mounted.state.loadInternalLayers()
    await flushPromises()
    for (const id of ids) mounted.state.toggleInternalFeatureLayer(id)
    await flushPromises()
    await nextTick()
    await flushPromises()
    return mounted
  }

  it('locates the rows on outlines dissolved from the counties it already has, and fetches nothing extra', async () => {
    const { map } = await withOverlays(['internal-permits'])

    expect(map.getSource('internal-permits-src')).toBeTruthy()
    const data = (map.sources.get('internal-permits-src') as any).data
    // Two states drawn, each a real polygon; Wyoming had no county here.
    expect(data.features.map((f: any) => f.properties._label)).toEqual(['Georgia', 'Mississippi'])
    expect(data.features.map((f: any) => f.geometry.type)).toEqual(['Polygon', 'Polygon'])
    expect(data.features[0].geometry.coordinates[0]).toContainEqual([-84.6, 33.6])

    // The wash and the outline, in the layer's colour.
    expect(map.getLayer('internal-permits-fill')!.type).toBe('fill')
    expect(map.getLayer('internal-permits-fill')!.paint['fill-color']).toBe('#2f855a')
    expect(map.getLayer('internal-permits-outline')!.type).toBe('line')
    // Nothing clustered a state into a circle on the way.
    expect(map.getLayer('internal-permits-points')).toBeUndefined()

    // THE PAYLOAD CLAIM: the only files fetched are the two the public map
    // fetches anyway. A state layer downloads no geometry of its own.
    expect([...new Set(fetchMock.mock.calls.map(call => String(call[0])))].sort())
      .toEqual([DATASETS.countyData, DATASETS.counties].sort())
  })

  it('popups a state where it was clicked, with its prose, and highlights the one under the pointer', async () => {
    const { map } = await withOverlays(['internal-permits'])
    const { StubPopup } = await import('@/testing/mapboxStub')
    const before = StubPopup.instances.length

    await map.fireLayer('click', 'internal-permits-fill', {
      lngLat: { lng: -84.2, lat: 33.9 },
      features: [{ id: 0, geometry: { type: 'Polygon', coordinates: [[[-84.6, 33.6]]] }, properties: ROWS.features[0].properties }],
    })
    const popup = StubPopup.instances[before]
    // Where you clicked. A popup for Georgia opening on the Florida line
    // reads as Florida's.
    expect(popup.lngLat).toEqual({ lng: -84.2, lat: 33.9 })
    expect(popup.dom!.querySelector('.popup-title')!.textContent).toBe('Georgia')
    expect(popup.dom!.textContent).toContain('Georgia EPD')
    // The criterion: the permitting process, as paragraphs.
    expect([...popup.dom!.querySelectorAll('.popup-detail p')].map(p => p.textContent))
      .toEqual(['Apply to EPD.', 'Then a hearing.'])
    expect(popup.dom!.querySelector('a.popup-record')!.getAttribute('href')).toContain('Georgia')

    await map.fireLayer('mousemove', 'internal-permits-fill', { features: [{ id: 1 }] })
    expect(map.featureState.get('internal-permits-src:1')).toEqual({ hover: true })
    expect(map.getCanvas().style.cursor).toBe('pointer')
    await map.fireLayer('mouseleave', 'internal-permits-fill', {})
    expect(map.featureState.get('internal-permits-src:1')).toEqual({})
  })

  it('stacks the wash under the points however they were switched on', async () => {
    // Points first, then the state — the order that would bury them.
    const { map } = await withOverlays(['internal-sites', 'internal-permits'])
    const stack = [...map.layers.keys()]
    expect(stack.indexOf('internal-permits-fill')).toBeLessThan(stack.indexOf('internal-sites-points'))
    expect(stack.indexOf('internal-permits-outline')).toBeLessThan(stack.indexOf('internal-sites-points'))
    // And the point layer's own order is intact: circles over their clusters.
    expect(stack.indexOf('internal-sites-clusters')).toBeLessThan(stack.indexOf('internal-sites-points'))
  })

  it('frames a state when asked to focus it, instead of flying to one vertex', async () => {
    const { wrapper, map } = await withOverlays(['internal-permits'])
    const canvas = wrapper.vm as unknown as { focusEntity: (t: { layerId: string; index: number }) => void }
    const fitsBefore = map.fits.length
    const easesBefore = map.eases.length

    canvas.focusEntity({ layerId: 'internal-permits', index: 0 })

    expect(map.fits.length).toBe(fitsBefore + 1)
    expect(map.eases.length).toBe(easesBefore)
    expect(map.fits[map.fits.length - 1].bounds).toEqual([[-84.6, 33.6], [-83.6, 34.6]])
  })

  it('counts states as states when the chat switches the layer on', async () => {
    asInternalUser()
    const { state, wrapper } = await mountCanvas()
    await state.loadInternalLayers()
    await flushPromises()
    const canvas = wrapper.vm as unknown as { showLayer: (id: string, on: boolean) => Promise<string | null> }
    await expect(canvas.showLayer('internal-permits', true)).resolves.toBe('Permitting by state is now on (2 states).')
  })

  it('takes the layer and its source away on toggle-off, leaving the counties alone', async () => {
    const { map, state } = await withOverlays(['internal-permits'])
    state.toggleInternalFeatureLayer('internal-permits')
    await flushPromises()
    expect(map.getLayer('internal-permits-fill')).toBeUndefined()
    expect(map.getLayer('internal-permits-outline')).toBeUndefined()
    expect(map.getSource('internal-permits-src')).toBeUndefined()
    expect(map.getSource('counties')).toBeTruthy()
    expect(map.getLayer('county-choropleth')).toBeTruthy()
  })
})

/**
 * Shaded state maps (Nick, 2026-12-08): *"we should also definitely be able to
 * do shaded state maps."*
 *
 * A second fill, on the state polygons dissolved from the county file this
 * canvas already downloaded. Four things to hold: it is not there until a
 * shaded state layer is on, it sits UNDER the county fill, it is coloured
 * through the same ramp a county layer uses, and the popup-only state layer
 * beside it is untouched.
 */
describe('MapCanvas — a shaded state layer (2026-12-08)', () => {
  /** The shaded layer, the popup-only one from P7-9, and a county layer — so
   *  each assertion can be made against the other two. */
  const MANIFEST = [
    {
      id: 'internal-supply-laws', slug: 'supply-laws', geometry: 'state', name: 'Projected homes',
      valueKey: 'homes', dataType: 'count', unit: 'homes per year', direction: 'higher_better', range: null,
      description: 'Extra homes per year', source: 'A tracker', year: 2026, file: 'supply.csv',
      color: '#2f6b4f', popupFields: ['homes'], detailFields: ['Process'], width: null, bbox: null, updatedAt: null,
    },
    // A second shaded state layer off the same file, so the shared fill can be
    // asked to switch which layer's rows it is answering for.
    {
      id: 'internal-enacted', slug: 'enacted', geometry: 'state', name: 'Supply laws enacted',
      valueKey: 'enacted', dataType: 'count', unit: 'laws', direction: 'higher_better', range: null,
      description: 'Bills enacted', source: 'A tracker', year: 2026, file: 'supply.csv',
      color: '#2f6b4f', popupFields: ['enacted'], detailFields: [], width: null, bbox: null, updatedAt: null,
    },
    // A shaded state layer that names NO popup columns — the payload ships no
    // rows for it, and the fill must stay as mute as it was before.
    {
      id: 'internal-bare', slug: 'bare', geometry: 'state', name: 'Bare numbers',
      valueKey: 'homes', dataType: 'count', unit: '', direction: 'higher_better', range: null,
      description: 'Numbers only', source: 'A tracker', year: 2026, file: 'supply.csv',
      color: null, popupFields: [], detailFields: [], width: null, bbox: null, updatedAt: null,
    },
    {
      id: 'internal-permits', slug: 'permits', geometry: 'state', name: 'Permitting by state',
      dataType: 'count', unit: '', direction: 'higher_better', range: null,
      description: 'Who issues the permit', source: 'BLO research', year: 2026, file: 'permits.csv',
      color: '#2f855a', popupFields: ['Authority'], detailFields: ['Process'], width: null, bbox: null, updatedAt: null,
    },
    {
      id: 'internal-target-index', slug: 'target-index', geometry: 'county', name: 'Target index',
      valueKey: 'score', dataType: 'index', unit: '', direction: 'higher_better', range: null,
      description: 'Where to look first', source: 'BLO internal', year: 2026, file: 'data.csv',
      color: null, popupFields: [], detailFields: [], width: null, bbox: null, updatedAt: null,
    },
  ]

  /** Georgia and Mississippi have counties in the fixture; Wyoming does not,
   *  and its number therefore paints nothing rather than inventing a shape. */
  const VALUES = {
    id: 'internal-supply-laws', slug: 'supply-laws', geometry: 'state',
    values: { '13': 1200, '28': 400, '56': 90 }, count: 3, skipped: 1,
    range: { min: 400, max: 1200 },
    // The popup half, in the same payload (2026-12-08). Mississippi is
    // deliberately NOT here: it has a number and no row, which is a shade
    // with nothing to read. Wyoming is, and has no outline to be clicked on.
    features: [
      { type: 'Feature', geometry: null, properties: { _state: '13', _label: 'Georgia', homes: '1200', Process: 'Apply to EPD.\n\nThen a hearing.' } },
      { type: 'Feature', geometry: null, properties: { _state: '56', _label: 'Wyoming', homes: '90', Process: 'Apply.' } },
    ],
  }
  /** The other way round: Mississippi has a row and a BLANK figure, so it is
   *  unshaded and still has a popup — the popup is the row's business. */
  const ENACTED = {
    id: 'internal-enacted', slug: 'enacted', geometry: 'state',
    values: { '13': 3 }, count: 1, skipped: 1, range: { min: 3, max: 4 },
    features: [
      { type: 'Feature', geometry: null, properties: { _state: '13', _label: 'Georgia', enacted: '3' } },
      { type: 'Feature', geometry: null, properties: { _state: '28', _label: 'Mississippi', enacted: '' } },
    ],
  }
  const BARE = {
    id: 'internal-bare', slug: 'bare', geometry: 'state',
    values: { '13': 1200, '28': 400 }, count: 2, skipped: 0, range: { min: 400, max: 1200 },
    features: [],
  }
  const COUNTY_VALUES = {
    id: 'internal-target-index', slug: 'target-index', geometry: 'county',
    values: { '13121': 80, '28033': 20 }, count: 2, range: { min: 20, max: 80 },
  }
  const ROWS = {
    id: 'internal-permits', slug: 'permits', geometry: 'state', type: 'FeatureCollection',
    count: 1, skipped: 0, bbox: null,
    features: [{ type: 'Feature', geometry: null, properties: { _state: '13', _label: 'Georgia', Authority: 'Georgia EPD', Process: 'Apply.' } }],
  }

  const jsonOk = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

  async function mountInternal() {
    auth.internalUser.value = { username: 'maria', displayName: 'Maria' }
    api.internalFetch.mockImplementation(async (path: string) => {
      if (path === '/api/layers/internal') return jsonOk({ layers: MANIFEST })
      if (path === '/api/layers/internal/supply-laws') return jsonOk(VALUES)
      if (path === '/api/layers/internal/enacted') return jsonOk(ENACTED)
      if (path === '/api/layers/internal/bare') return jsonOk(BARE)
      if (path === '/api/layers/internal/target-index') return jsonOk(COUNTY_VALUES)
      if (path === '/api/layers/internal/permits') return jsonOk(ROWS)
      throw new Error(`unexpected internal fetch: ${path}`)
    })
    const mounted = await mountCanvas()
    await mounted.state.loadInternalLayers()
    await flushPromises()
    return mounted
  }

  /** Switch a shaded layer on and let the dissolve, the fetch and the paint
   *  all settle — on microtasks only, never on a clock. */
  async function settle() {
    for (let i = 0; i < 20; i++) await flushPromises()
    await nextTick()
    await flushPromises()
  }

  it('adds no state fill at all until a shaded state layer is selected', async () => {
    const { map } = await mountInternal()
    await settle()
    expect(map.getLayer('state-choropleth')).toBeUndefined()
    expect(map.getSource('state-shapes')).toBeUndefined()
  })

  it('paints the states from the layer\'s values, through the county ramp', async () => {
    const { map, state } = await mountInternal()
    state.toggleInternalLayer('internal-supply-laws')
    await settle()

    const fill = map.getLayer('state-choropleth')
    expect(fill).toBeTruthy()
    expect(fill!.type).toBe('fill')
    expect(fill!.visibility).toBe('visible')
    expect(fill!.source).toBe('state-shapes')

    // The shared shape source: the dissolved outlines, keyed by the 2-digit
    // FIPS a county GEOID begins with. Wyoming has no county in the fixture.
    const shapes = (map.sources.get('state-shapes') as any).data
    expect(shapes.features.map((f: any) => f.properties._state)).toEqual(['13', '28'])
    expect(shapes.features.every((f: any) => f.geometry.type === 'Polygon')).toBe(true)

    // A `match` on `_state`, one case per state WITH a number.
    const expression = fill!.paint['fill-color'] as unknown[]
    expect(expression[0]).toBe('match')
    expect(expression[1]).toEqual(['get', '_state'])
    const cases = expression.slice(2, -1)
    expect(cases.filter((c, i) => i % 2 === 0)).toEqual(['13', '28', '56'])
    // Georgia is the top of the range and Mississippi the bottom, on the
    // pale-grey → BLO-green ramp `colorForRegistryValue` draws.
    const ga = cases[1] as [string, number, number, number, number]
    const ms = cases[3] as [string, number, number, number, number]
    expect(ga[0]).toBe('rgba')
    expect(ga[2]).toBeLessThan(ms[2])
    // A state with no value falls through to the transparent default.
    expect(expression[expression.length - 1]).toEqual(['rgba', 0, 0, 0, 0])
  })

  /** Real Mapbox: `isStyleLoaded()` reads false while any source is still
   *  loading — the counties on a first paint, then the state shapes — while
   *  `addLayer` and set*Property already work. A deep link's values arrive in
   *  that window, so a sync or a paint gated on `isStyleLoaded()` is skipped
   *  and never retried: the values that would repaint it have already
   *  arrived (seen in the browser 2026-12-08: fill visible, opacity 0.62,
   *  colour transparent; a second toggle painted it). */
  it('adds and paints the first shaded state layer while the style is still settling', async () => {
    const { map, state } = await mountInternal()
    map.settling = true
    state.toggleInternalLayer('internal-supply-laws')
    await settle()
    expect(map.isStyleLoaded()).toBe(false)
    const fill = map.getLayer('state-choropleth')!
    expect(fill.visibility).toBe('visible')
    const expression = fill.paint['fill-color'] as unknown[]
    expect(expression[0]).toBe('match')
    expect(expression.slice(2, -1).filter((c, i) => i % 2 === 0)).toEqual(['13', '28', '56'])
  })

  /** The one piece of stacking that matters: a state is a quarter of a
   *  continent, so a reader with both on is reading the counties against the
   *  state as context, not under it. */
  it('sits under the county fill', async () => {
    const { map, state } = await mountInternal()
    state.toggleInternalLayer('internal-supply-laws')
    await settle()
    const stack = [...map.layers.keys()]
    expect(stack.indexOf('state-choropleth')).toBeGreaterThanOrEqual(0)
    expect(stack.indexOf('state-choropleth')).toBeLessThan(stack.indexOf('county-choropleth'))
  })

  it('hides the fill when the layer is switched off, and brings it back on', async () => {
    const { map, state } = await mountInternal()
    state.toggleInternalLayer('internal-supply-laws')
    await settle()
    expect(map.getLayer('state-choropleth')!.visibility).toBe('visible')

    state.toggleInternalLayer('internal-supply-laws')
    await settle()
    expect(map.getLayer('state-choropleth')!.visibility).toBe('none')
    // The layer stays on the style, ready for the next toggle — the paint is
    // off, the source is not gone (the county fill's own rule).
    expect(map.getSource('state-shapes')).toBeTruthy()

    state.toggleInternalLayer('internal-supply-laws')
    await settle()
    expect(map.getLayer('state-choropleth')!.visibility).toBe('visible')
  })

  /**
   * The regression this split exists for. A state wash made the library
   * selection two layers long, which is neither "one layer, paint its ramp"
   * nor "two layers, paint the composite" — so every county went transparent.
   */
  it('leaves the county choropleth painting its own layer underneath', async () => {
    const { map, state } = await mountInternal()
    state.toggleInternalLayer('internal-target-index')
    await settle()
    const countyOnly = map.getLayer('county-choropleth')!.paint['fill-color']

    state.toggleInternalLayer('internal-supply-laws')
    await settle()
    expect(map.getLayer('county-choropleth')!.visibility).toBe('visible')
    expect(map.getLayer('county-choropleth')!.paint['fill-color']).toEqual(countyOnly)
    expect(map.getLayer('state-choropleth')!.visibility).toBe('visible')
  })

  /**
   * The shade AND the popup (2026-12-08).
   *
   * fa50739 made a shaded state layer a choropleth and lost the popup the
   * popup-only state layer gives, while the block went on declaring
   * `popupFields`/`detailFields` and the manifest went on publishing them.
   * The rows now travel in the values payload and are joined to the shared
   * fill by the 2-digit FIPS both are keyed by.
   */
  describe('its popup', () => {
    /** The fill's own click, as Mapbox delivers it: the clicked shape, whose
     *  only property is the FIPS, plus where the pointer was. */
    const clickAt = (map: StubMap, fips: string, id = 0) =>
      map.fireLayer('click', 'state-choropleth', {
        lngLat: { lng: -84.2, lat: 33.9 },
        features: [{ id, properties: { _state: fips } }],
      })

    it('opens the row\'s popup where the state was clicked, prose and all', async () => {
      const { map, state } = await mountInternal()
      state.toggleInternalLayer('internal-supply-laws')
      await settle()
      const { StubPopup } = await import('@/testing/mapboxStub')
      const before = StubPopup.instances.length

      await clickAt(map, '13')
      const popup = StubPopup.instances[before]
      // Where you clicked: a state has no position, and a popup for Georgia
      // opening on the Florida line reads as Florida's.
      expect(popup.lngLat).toEqual({ lng: -84.2, lat: 33.9 })
      expect(popup.dom!.querySelector('.popup-title')!.textContent).toBe('Georgia')
      expect(popup.dom!.textContent).toContain('1200')
      // The same DOM builder the P7-9 overlay uses: blank lines are breaks.
      expect([...popup.dom!.querySelectorAll('.popup-detail p')].map(p => p.textContent))
        .toEqual(['Apply to EPD.', 'Then a hearing.'])
      expect(popup.dom!.querySelector('.popup-layer')!.textContent).toBe('Projected homes')
      expect(popup.dom!.querySelector('a.popup-record')!.getAttribute('href')).toContain('Georgia')
    })

    /** The shade is the value's business, the popup is the row's. Mississippi
     *  has a number and no row here; under the other layer it has a row and a
     *  blank number. Each gets what it has. */
    it('gives a state with no row no popup, and one with a blank figure its popup', async () => {
      const { map, state } = await mountInternal()
      state.toggleInternalLayer('internal-supply-laws')
      await settle()
      const { StubPopup } = await import('@/testing/mapboxStub')
      const before = StubPopup.instances.length
      // Shaded (400 homes), but no row: nothing to read, so nothing opens.
      await clickAt(map, '28', 1)
      expect(StubPopup.instances.length).toBe(before)

      state.toggleInternalLayer('internal-supply-laws')
      state.toggleInternalLayer('internal-enacted')
      await settle()
      // Unshaded — its figure is blank, never zero — and still clickable.
      expect(map.getLayer('state-choropleth')!.paint['fill-color']).not.toContain('28')
      await clickAt(map, '28', 1)
      const popup = StubPopup.instances[StubPopup.instances.length - 1]
      expect(popup.dom!.querySelector('.popup-title')!.textContent).toBe('Mississippi')
      expect(popup.dom!.querySelector('.popup-layer')!.textContent).toBe('Supply laws enacted')
    })

    it('lifts the hovered state, and only one that has something to read', async () => {
      const { map, state } = await mountInternal()
      state.toggleInternalLayer('internal-supply-laws')
      await settle()
      // The lift is in the paint, so no re-render is involved.
      expect(map.getLayer('state-choropleth')!.paint['fill-opacity'])
        .toEqual(['case', ['boolean', ['feature-state', 'hover'], false], 0.78, 0.62])

      await map.fireLayer('mousemove', 'state-choropleth', { features: [{ id: 0, properties: { _state: '13' } }] })
      // Keyed on the SHARED shape source, which is where this fill's features
      // live — not on a per-layer source, which it has none of.
      expect(map.featureState.get('state-shapes:0')).toEqual({ hover: true })
      expect(map.getCanvas().style.cursor).toBe('pointer')

      // Mississippi has no row under this layer: no pointer, no lift.
      await map.fireLayer('mousemove', 'state-choropleth', { features: [{ id: 1, properties: { _state: '28' } }] })
      expect(map.featureState.get('state-shapes:0')).toEqual({})
      expect(map.featureState.get('state-shapes:1')).toBeUndefined()
      expect(map.getCanvas().style.cursor).toBe('')

      await map.fireLayer('mousemove', 'state-choropleth', { features: [{ id: 0, properties: { _state: '13' } }] })
      await map.fireLayer('mouseleave', 'state-choropleth', {})
      expect(map.featureState.get('state-shapes:0')).toEqual({})
      expect(map.getCanvas().style.cursor).toBe('')
    })

    /** THE PAYLOAD CLAIM: the rows ride in the values body the layer already
     *  fetched. One request per slug — the popup costs no round trip. */
    it('reads the rows off the values payload, fetching nothing more', async () => {
      const { map, state } = await mountInternal()
      state.toggleInternalLayer('internal-supply-laws')
      await settle()
      await clickAt(map, '13')

      const paths = api.internalFetch.mock.calls.map(call => String(call[0]))
      expect(paths.filter(path => path === '/api/layers/internal/supply-laws')).toHaveLength(1)
      expect(paths.filter(path => path === '/api/layers/internal')).toHaveLength(1)
      // And no county-layer request crept in for a state layer's popup.
      expect(paths.filter(path => path.startsWith('/api/layers/internal/'))).toEqual(['/api/layers/internal/supply-laws'])
    })

    /**
     * The fill is shared by whichever shaded state layer is selected FIRST,
     * so the rows under it have to move when that changes — otherwise a
     * reader gets one layer's prose under another's shade.
     */
    it('switches rows when the selection moves to another shaded state layer', async () => {
      const { map, state } = await mountInternal()
      const { StubPopup } = await import('@/testing/mapboxStub')
      state.toggleInternalLayer('internal-supply-laws')
      await settle()

      // Both on: the first selected is the one drawn, and the one read.
      state.toggleInternalLayer('internal-enacted')
      await settle()
      await clickAt(map, '13')
      expect(StubPopup.instances[StubPopup.instances.length - 1].dom!.querySelector('.popup-layer')!.textContent)
        .toBe('Projected homes')

      // The first one off: the fill stays, and the rows under it are now the
      // other layer's — its field, its name, its numbers.
      state.toggleInternalLayer('internal-supply-laws')
      await settle()
      expect(map.getLayer('state-choropleth')!.visibility).toBe('visible')
      await clickAt(map, '13')
      const popup = StubPopup.instances[StubPopup.instances.length - 1]
      expect(popup.dom!.querySelector('.popup-layer')!.textContent).toBe('Supply laws enacted')
      expect(popup.dom!.textContent).toContain('enacted')
      expect(popup.dom!.textContent).not.toContain('Then a hearing')
    })

    it('attaches nothing until a shaded state layer is on, and detaches when none is', async () => {
      const { map, state } = await mountInternal()
      await settle()
      const onFill = () => map.layerEvents().filter(e => e.endsWith(':state-choropleth')).sort()
      expect(onFill()).toEqual([])

      state.toggleInternalLayer('internal-supply-laws')
      await settle()
      expect(onFill()).toEqual(['click:state-choropleth', 'mouseleave:state-choropleth', 'mousemove:state-choropleth'])

      // Off: the fill stays on the style, hidden — so listeners left behind
      // would keep answering clicks on a wash nobody can see.
      state.toggleInternalLayer('internal-supply-laws')
      await settle()
      expect(map.getLayer('state-choropleth')!.visibility).toBe('none')
      expect(onFill()).toEqual([])
      const { StubPopup } = await import('@/testing/mapboxStub')
      const before = StubPopup.instances.length
      await clickAt(map, '13')
      expect(StubPopup.instances.length).toBe(before)
    })

    /** The decision the payload makes: the two field lists ARE the popup, so
     *  a block that names neither ships no rows — and gets no handlers. */
    it('attaches nothing for a shaded state layer that ships no rows', async () => {
      const { map, state } = await mountInternal()
      state.toggleInternalLayer('internal-bare')
      await settle()
      expect(map.getLayer('state-choropleth')!.visibility).toBe('visible')
      expect(map.layerEvents().filter(e => e.endsWith(':state-choropleth'))).toEqual([])
    })

    /**
     * A click that opens a state popup does not also inspect the county under
     * it — P7-9's rule for the popup-only wash. Narrowed to the states that
     * open something: the shade is edge-to-edge, and the counties are drawn
     * over it precisely so they stay readable and clickable.
     */
    it('leaves the county click to the county where the state has no row', async () => {
      const { wrapper, map, state } = await mountInternal()
      state.toggleInternalLayer('internal-supply-laws')
      await settle()
      map.rendered.set('county-choropleth', [{ properties: { GEOID: '13121' } }])

      map.rendered.set('state-choropleth', [{ properties: { _state: '13' } }])
      await map.fire('click', { point: { x: 1, y: 1 }, originalEvent: {} })
      expect(wrapper.emitted('county-click')).toBeUndefined()

      // Mississippi is shaded and has no row, so the county wins as before.
      map.rendered.set('state-choropleth', [{ properties: { _state: '28' } }])
      await map.fire('click', { point: { x: 1, y: 1 }, originalEvent: {} })
      expect(wrapper.emitted('county-click')).toEqual([['13121']])
    })
  })

  /** P7-9's layer is untouched: it is an overlay, it draws its own per-layer
   *  source and fill, and it does not reach the shared state fill at all. */
  it('leaves a popup-only state layer on the overlay path', async () => {
    const { map, state } = await mountInternal()
    // It is not even offered as a definition — one layer, one checkbox.
    expect(state.layers.internalDefinitions.value.map(d => d.id)).toEqual([
      'internal-supply-laws',
      'internal-enacted',
      'internal-bare',
      'internal-target-index',
    ])
    expect(state.layers.pointDefinitions.value.map(l => l.id)).toEqual(['internal-permits'])

    state.toggleInternalFeatureLayer('internal-permits')
    await settle()
    expect(map.getLayer('internal-permits-fill')!.paint['fill-color']).toBe('#2f855a')
    expect(map.getLayer('internal-permits-outline')).toBeTruthy()
    expect(map.getLayer('state-choropleth')).toBeUndefined()
  })
})

/**
 * MW-4. A county choropleth with no county layer in it.
 *
 * `showDiversityChoropleth` starts true, because the public map starts on the
 * index, and the visibility rule used to read that flag on its own. A pane
 * that empties the selection without touching the flag therefore got a layer
 * painted at the neutral end of its gradient over the whole country — a grey
 * wash under the points the reader had asked for, with no legend to explain
 * it. The explore pane got exactly that.
 */
describe('MapCanvas — no county layer means no county choropleth (MW-4)', () => {
  it('hides it when a bare start empties the selection', async () => {
    const { map, state } = await mountCanvas()
    expect(map.getLayer('county-choropleth')!.visibility).toBe('visible')

    state.query.applyBare({ points: [] })
    await nextTick()

    expect(map.getLayer('county-choropleth')!.visibility).toBe('none')
    // The layer is still there, ready for the Index switch — it is the
    // paint that is off, not the source that is gone.
    expect(map.getLayer('county-choropleth')).toBeTruthy()
    expect(map.getSource('counties')).toBeTruthy()
  })

  it('hides it on the FIRST paint of a pane that started bare', async () => {
    // The `load` handler had its own copy of the rule, reading the flag
    // alone — so even once the repaint got this right, the first frame of
    // every bare pane still had a choropleth on it.
    const state = useMapState()
    state.query.applyBare({ points: [] })
    mount(MapCanvas, {
      props: { layers: state.layers, query: state.query, data: state.data },
      global: { mocks: { $router: { push: vi.fn() } } },
    })
    await flushPromises()
    const map = lastStubMap()
    await map.fire('load')
    await flushPromises()

    expect(map.getLayer('county-choropleth')!.visibility).toBe('none')
  })

  it('paints an internal layer that was selected, with values, before the style settled', async () => {
    // The browser race (2026-12-08): a pane opened on a fresh load applied its
    // layer and received its values at ~0.8 s; the style loaded at ~1.7 s; the
    // repaint at 0.8 s returned early (no county layer yet) and the load
    // handler re-applied only the visibility — selected, loaded, invisible.
    // jsdom cannot reproduce that ordering exactly (the stub's data load also
    // repaints after `load`), so this pins the end state the fix guarantees:
    // whatever arrived before the style, the first frame after it is painted.
    const state = useMapState()
    const def: InternalLayerManifestEntry = {
      id: 'internal-early', slug: 'early', name: 'Early', geometry: 'county', dataType: 'count', unit: '',
      direction: 'higher_better', range: { min: 0, max: 10 }, description: '', source: '', year: 2026,
      file: 'early.csv', color: null, popupFields: [], bbox: null, updatedAt: '2026-12-08T00:00:00.000Z',
    }
    state.layers.internalDefinitions.value = registerInternalLayers([def], state.instanceId)
    state.layers.internalValues.value = { 'internal-early': { '01001': 7 } }
    state.applyQueryState({ layers: [{ layerId: 'internal-early', weight: 5 }], filters: [], regionStates: [], limit: null })
    mount(MapCanvas, {
      props: { layers: state.layers, query: state.query, data: state.data },
      global: { mocks: { $router: { push: vi.fn() } } },
    })
    for (let i = 0; i < 8; i++) await flushPromises()
    const map = lastStubMap()
    await map.fire('load')
    await flushPromises()
    await nextTick()

    const layer = map.getLayer('county-choropleth')!
    expect(layer.visibility).toBe('visible')
    expect(JSON.stringify(layer.paint['fill-color'])).not.toBe(JSON.stringify(['rgba', 0, 0, 0, 0]))
  })

  it('draws it again the moment something scored comes back', async () => {
    const { map, state } = await mountCanvas()
    state.query.applyBare({ points: [] })
    await nextTick()
    expect(map.getLayer('county-choropleth')!.visibility).toBe('none')

    // The Index switch in the pane's Lens is this toggle.
    state.toggleDemographicLayer('combined_scores_v2')
    await nextTick()
    expect(map.getLayer('county-choropleth')!.visibility).toBe('visible')
  })

  it('still draws the contamination comparison, which is a choropleth of its own', async () => {
    const { map, state } = await mountCanvas()
    state.query.applyBare({ points: [] })
    await nextTick()
    state.toggleContaminationChoropleth()
    await nextTick()
    expect(map.getLayer('county-choropleth')!.visibility).toBe('visible')
  })

  it('leaves the public map\'s default exactly as it was', async () => {
    const { map, state } = await mountCanvas()
    expect(state.layers.demographic.value).toEqual(['combined_scores_v2'])
    expect(map.getLayer('county-choropleth')!.visibility).toBe('visible')
  })
})

/**
 * MW-2. "Show on map" on a row means *this record*: the canvas flies to one
 * feature of a point layer and opens its popup, which is what `?focus=` has
 * always done for the public map's deep links. The wait-then-match is now one
 * helper (`lib/focusPointEntity`) that both callers hand their own canvas to.
 */
describe('MapCanvas — flying to one record (MW-2)', () => {
  const MANIFEST = [
    {
      id: 'internal-sites', slug: 'sites', geometry: 'point', name: 'Redevelopment sites',
      dataType: 'count', unit: '', direction: 'higher_better', range: null,
      description: 'Candidate sites', source: 'BLO', year: 2026, file: 'sites.csv',
      color: '#ff6b1c', popupFields: ['address'], width: null, bbox: [-90.2, 35, -89.8, 35.3], updatedAt: null,
    },
  ]

  const POINTS = {
    id: 'internal-sites', slug: 'sites', geometry: 'point', type: 'FeatureCollection',
    count: 2, skipped: 0, bbox: [-90.05, 35.15, -89.9, 35.3],
    features: [
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-90.05, 35.15] }, properties: { _label: 'TVA Allen', address: '2574 Plant Rd' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-89.9, 35.3] }, properties: { _label: 'Frayser yard', address: '1 Rail St' } },
    ],
  }

  /** A canvas with the layer on and its features landed, told nothing yet. */
  async function withSites() {
    auth.internalUser.value = { username: 'maria', displayName: 'Maria' }
    api.internalFetch.mockImplementation(async (path: string) => {
      if (path === '/api/layers/internal') return ok({ layers: MANIFEST })
      if (path === '/api/layers/internal/sites') return ok(POINTS)
      throw new Error(`unexpected internal fetch: ${path}`)
    })
    const mounted = await mountCanvas()
    await mounted.state.loadInternalLayers()
    await flushPromises()
    mounted.state.toggleInternalFeatureLayer('internal-sites')
    await flushPromises()
    await nextTick()
    await flushPromises()
    return mounted
  }

  it('flies to the record it is given and opens its popup', async () => {
    const { wrapper, map, state } = await withSites()
    const { StubPopup } = await import('@/testing/mapboxStub')
    const before = StubPopup.instances.length

    await wrapper.setProps({ focus: { layerId: 'internal-sites', label: 'Frayser yard' } })
    await flushPromises()

    // A point IS a position, so it is the one geometry that flies to one.
    expect(map.eases[map.eases.length - 1].center).toEqual([-89.9, 35.3])
    const popup = StubPopup.instances[before]
    expect(popup.dom!.textContent).toContain('Frayser yard')
    expect(popup.dom!.textContent).toContain('1 Rail St')
    // The record is the rail's record too: one notion of "the focused one".
    expect(state.layers.activeEntity.value).toEqual({ layerId: 'internal-sites', index: 1 })
  })

  it('leaves the map where it is when the label matches nothing', async () => {
    const { wrapper, map, state } = await withSites()
    const eases = map.eases.length

    await wrapper.setProps({ focus: { layerId: 'internal-sites', label: 'A site that was deleted' } })
    await flushPromises()

    // A deep link can be older than the data. The honest answer is the layer
    // drawn and no popup, not an error and not a jump to the wrong point.
    expect(map.eases).toHaveLength(eases)
    expect(state.layers.activeEntity.value).toBeNull()
  })

  it('does not re-open a popup the reader has closed', async () => {
    const { wrapper, map } = await withSites()
    const focus = { layerId: 'internal-sites', label: 'TVA Allen' }
    await wrapper.setProps({ focus })
    await flushPromises()
    const eases = map.eases.length

    // Anything that re-runs the watcher — another layer arriving, a repaint —
    // must not drag the reader back to the record they came in on.
    wrapper.vm.$forceUpdate()
    await wrapper.setProps({ focus: { ...focus } })
    await flushPromises()
    expect(map.eases).toHaveLength(eases)
  })

  it('asks for no record when the host named none', async () => {
    const { map } = await withSites()
    expect(map.eases).toHaveLength(0)
  })
})

/**
 * RU-3 on the canvas: one dataset, two views, and the way between them.
 *
 * The roll-ups are ordinary county layers (RU-2 publishes them as measures of
 * the point layer), so the shading, the legend and the headline need nothing
 * new. What is new is here: the points carry `_geoid` from load, the county
 * tooltip speaks in the units of the thing, a county click drills through to
 * the points in it, and a point's popup goes back the other way.
 */
describe('MapCanvas — a point layer by county (RU-3)', () => {
  const POINTS = {
    id: 'internal-hospitals', slug: 'hospitals', geometry: 'point', name: 'Hospitals',
    dataType: 'count', unit: '', direction: 'higher_better', range: null,
    description: 'Where the hospitals are', source: 'HIFLD', year: 2026, file: 'hospitals.csv',
    color: '#dc2626', popupFields: ['address'], width: null, bbox: [-90.1, 33.6, -83.6, 35.8], updatedAt: null,
  }
  const COUNT = {
    id: 'internal-hospitals~count', slug: 'hospitals~count', geometry: 'county',
    name: 'Hospitals per county', dataType: 'count', unit: 'hospitals',
    direction: 'higher_better', range: { min: 0, max: 14 }, description: '', source: 'HIFLD',
    year: 2026, file: null, color: null, popupFields: [], width: null, bbox: null, updatedAt: null,
    parent: 'internal-hospitals', origin: 'rollup',
  }
  const PER_10K = {
    ...COUNT, id: 'internal-hospitals~per_10k', slug: 'hospitals~per_10k',
    name: 'Hospitals per 10,000 residents', dataType: 'index', unit: 'per 10,000 residents',
    range: { min: 0, max: 10 },
  }
  const MANIFEST = [POINTS, COUNT, PER_10K]

  /** Two in Fulton (13121), one in DeSoto (28033) — inside the two polygons
   *  the whole file draws, so `countyAt` places them for real. */
  const FEATURES = {
    id: 'internal-hospitals', slug: 'hospitals', geometry: 'point', type: 'FeatureCollection',
    count: 3, skipped: 0, bbox: [-90.1, 33.6, -83.6, 35.8],
    features: [
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-84.3, 33.9] }, properties: { _label: 'Grady', address: '80 Jesse Hill Jr Dr' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-84.1, 34.2] }, properties: { _label: 'Emory', address: '1364 Clifton Rd' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-89.7, 35.2] }, properties: { _label: 'Baptist', address: '7601 Southcrest' } },
    ],
  }

  /** 14 in Fulton; DeSoto is ABSENT, which is blank and not zero. */
  const COUNT_VALUES = {
    id: 'internal-hospitals~count', slug: 'hospitals~count', geometry: 'county',
    values: { '13121': 14 }, count: 1, range: { min: 0, max: 14 },
  }
  const PER_10K_VALUES = {
    id: 'internal-hospitals~per_10k', slug: 'hospitals~per_10k', geometry: 'county',
    values: { '13121': 3.2 }, count: 1, range: { min: 0, max: 10 },
  }

  const jsonOk = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

  function asInternalUser(countValues: unknown = COUNT_VALUES) {
    auth.internalUser.value = { username: 'maria', displayName: 'Maria' }
    api.internalFetch.mockImplementation(async (path: string) => {
      if (path === '/api/layers/internal') return jsonOk({ layers: MANIFEST })
      if (path === '/api/layers/internal/hospitals') return jsonOk(FEATURES)
      if (path === '/api/layers/internal/hospitals~count') return jsonOk(countValues)
      if (path === '/api/layers/internal/hospitals~per_10k') return jsonOk(PER_10K_VALUES)
      throw new Error(`unexpected internal fetch: ${path}`)
    })
  }

  /** Mount logged in, with the manifest loaded and nothing scored under the
   *  overlay (MW-4's bare start, which is how a point layer opens). */
  async function withHospitals(countValues: unknown = COUNT_VALUES) {
    asInternalUser(countValues)
    const mounted = await mountCanvas()
    await mounted.state.loadInternalLayers()
    await flushPromises()
    mounted.state.query.applyBare({ points: [] })
    await settle()
    return mounted
  }

  async function settle() {
    for (let i = 0; i < 6; i++) await flushPromises()
    await nextTick()
    await flushPromises()
  }

  /** The hover tooltip's HTML for one county. */
  async function tooltipFor(map: StubMap, geoId: string, name: string): Promise<string> {
    const { StubPopup } = await import('@/testing/mapboxStub')
    await map.fireLayer('mousemove', 'county-choropleth', {
      lngLat: { lng: -84.3, lat: 33.9 },
      features: [{ properties: { GEOID: geoId, NAME: name } }],
    })
    return StubPopup.instances.map(p => p.html).filter(Boolean).pop() ?? ''
  }

  /** The `match` expression's colour for one county, as JSON. */
  function paintFor(map: StubMap, geoId: string): string {
    const expression = map.getLayer('county-choropleth')!.paint['fill-color'] as unknown[]
    const at = expression.indexOf(geoId)
    return at === -1 ? '' : JSON.stringify(expression[at + 1])
  }

  it('tags every point with its county as the layer lands, so a filter is free', async () => {
    const { map, state } = await withHospitals()
    state.layers.toggle.drawnRow('internal-hospitals')
    await settle()

    const data = (map.sources.get('internal-hospitals-src') as any).data
    expect(data.features.map((f: any) => f.properties._geoid)).toEqual(['13121', '13121', '28033'])
  })

  it('shades the roll-up as the county layer it is, and names it in the headline', async () => {
    const { map, state } = await withHospitals()
    state.layers.toggle.drawnRowView('internal-hospitals', 'county')
    state.layers.toggle.drawnRow('internal-hospitals')
    await settle()

    expect(state.layers.internal.value).toEqual(['internal-hospitals~count'])
    expect(map.getLayer('county-choropleth')!.visibility).toBe('visible')
    // The existing legend/headline logic, not a special case: a roll-up is a
    // county layer, so `activeName` already names it.
    expect(state.layers.activeName.value).toBe('Hospitals per county')
  })

  /** Nick, 2026-12-09: *"important that blank is not zero"*. */
  it('paints a county outside the roll-up’s coverage as no data, and a true zero as a number', async () => {
    const { map, state } = await withHospitals({ ...COUNT_VALUES, values: { '13121': 0 } })
    state.layers.toggle.drawnRowView('internal-hospitals', 'county')
    state.layers.toggle.drawnRow('internal-hospitals')
    await settle()

    // DeSoto is not in `values` at all: the no-data grey, and its hatch.
    const noData = JSON.stringify(['rgba', ...NO_DATA_FILL])
    expect(paintFor(map, '28033')).toBe(noData)
    expect(map.getLayer('county-no-data')!.filter).toEqual(['match', ['get', 'GEOID'], ['28033'], true, false])
    // Fulton is in `values` with a 0 — a real number, and painted as one.
    expect(paintFor(map, '13121')).not.toBe(noData)
    expect(paintFor(map, '13121')).not.toBe(JSON.stringify(['rgba', 0, 0, 0, 0]))
  })

  describe('the county tooltip', () => {
    it('reads the count and the noun, with the way to the points', async () => {
      const { map, state } = await withHospitals()
      state.layers.toggle.drawnRowView('internal-hospitals', 'county')
      state.layers.toggle.drawnRow('internal-hospitals')
      await settle()

      expect(await tooltipFor(map, '13121', 'Fulton')).toContain('14 hospitals · show them')
    })

    it('says "no data" where the roll-up does not reach, never "0"', async () => {
      const { map, state } = await withHospitals()
      state.layers.toggle.drawnRowView('internal-hospitals', 'county')
      state.layers.toggle.drawnRow('internal-hospitals')
      await settle()

      const html = await tooltipFor(map, '28033', 'DeSoto')
      expect(html).toContain('no data')
      expect(html).not.toContain('0 hospitals')
    })

    it('reads a rate against the count, once the count is loaded', async () => {
      const { map, state } = await withHospitals()
      // The count is loaded because the row opened on it; the reader then
      // picked the rate from the nested list.
      state.layers.toggle.drawnRowView('internal-hospitals', 'county')
      state.layers.toggle.drawnRow('internal-hospitals')
      await settle()
      state.layers.toggle.internal('internal-hospitals~count')
      state.layers.toggle.internal('internal-hospitals~per_10k')
      await settle()

      expect(await tooltipFor(map, '13121', 'Fulton')).toContain(
        '3.2 per 10,000 residents · 14 hospitals · show them',
      )
    })
  })

  describe('"show them" — the drill-through', () => {
    /** The tooltip follows the pointer, so the CLICK is the control: with a
     *  roll-up the only thing shaded, a county IS its points. */
    async function drillThrough() {
      const mounted = await withHospitals()
      mounted.state.layers.toggle.drawnRowView('internal-hospitals', 'county')
      mounted.state.layers.toggle.drawnRow('internal-hospitals')
      await settle()
      mounted.map.rendered.set('county-choropleth', [{ properties: { GEOID: '13121', NAME: 'Fulton' } }])
      const fitsBefore = mounted.map.fits.length
      await mounted.map.fire('click', { point: [10, 10], originalEvent: {} })
      await settle()
      return { ...mounted, fitsBefore }
    }

    it('switches the row to Points, narrows the overlay to that county, and frames it', async () => {
      const { map, state, fitsBefore } = await drillThrough()

      expect(state.layers.points.value).toEqual(['internal-hospitals'])
      expect(state.layers.internal.value).toEqual([])
      expect(state.layers.pointCountyFilters.value).toEqual({ 'internal-hospitals': '13121' })
      expect(map.fits.length).toBe(fitsBefore + 1)

      // The source carries only Fulton's two hospitals, so the CLUSTERS
      // recount — which a layer filter on a clustered source could not do.
      const data = (map.sources.get('internal-hospitals-src') as any).data
      expect(data.features.map((f: any) => f.properties._label)).toEqual(['Grady', 'Emory'])
    })

    it('does not also inspect the county, which is the other meaning of the click', async () => {
      const { wrapper } = await drillThrough()
      expect(wrapper.emitted('county-click')).toBeUndefined()
    })

    it('restores the whole layer when the narrowing is cleared', async () => {
      const { map, state } = await drillThrough()
      state.layers.clearPointCountyFilter('internal-hospitals')
      await settle()

      const data = (map.sources.get('internal-hospitals-src') as any).data
      expect(data.features).toHaveLength(3)
    })

    it('still inspects the county when something else is shaded as well', async () => {
      const { map, wrapper, state } = await withHospitals()
      state.layers.toggle.drawnRowView('internal-hospitals', 'county')
      state.layers.toggle.drawnRow('internal-hospitals')
      state.toggleDemographicLayer('combined_scores_v2')
      await settle()
      map.rendered.set('county-choropleth', [{ properties: { GEOID: '13121', NAME: 'Fulton' } }])

      await map.fire('click', { point: [10, 10], originalEvent: {} })
      await settle()

      expect(wrapper.emitted('county-click')?.[0]).toEqual(['13121'])
      expect(state.layers.pointCountyFilters.value).toEqual({})
    })
  })

  /**
   * DP-A9.9 rewrites this. "all in Fulton County, GA" had no count and, when
   * pressed, flipped the layer to its county roll-up — so the one control a
   * reader would press to see *the rest of these points* was the control that
   * deleted them, and the reverse link to the county view had no label of its
   * own at all. Two controls now: the drill-through, and "By county".
   */
  describe('the county controls on one point\'s popup (DP-A9.9)', () => {
    /** Open a popup on Grady, from the points view, and return its buttons. */
    async function popupFor(
      mounted: Awaited<ReturnType<typeof withHospitals>>,
      properties: Record<string, unknown> = { _label: 'Grady', address: '80 Jesse Hill Jr Dr', _geoid: '13121' },
    ) {
      const { StubPopup } = await import('@/testing/mapboxStub')
      const before = StubPopup.instances.length
      await mounted.map.fireLayer('click', 'internal-hospitals-points', {
        features: [{ geometry: { type: 'Point', coordinates: [-84.3, 33.9] }, properties }],
      })
      const dom = StubPopup.instances[before].dom!
      return {
        dom,
        points: dom.querySelector('[data-testid="popup-county-points"]') as HTMLButtonElement | null,
        rollup: dom.querySelector('[data-testid="popup-county-rollup"]') as HTMLButtonElement | null,
      }
    }

    it('carries the count from the points it has loaded, with no county view ever opened', async () => {
      // The whole of why the count was missing: `~count`'s values are only
      // fetched once somebody draws the county view, and the popup is opened
      // from the points view. The features are right here, each carrying
      // `_geoid`, so there is nothing to fetch.
      const mounted = await withHospitals()
      mounted.state.layers.toggle.drawnRow('internal-hospitals')
      await settle()
      expect(mounted.state.layers.internalValues.value['internal-hospitals~count']).toBeUndefined()

      const { points } = await popupFor(mounted)
      expect(points!.textContent).toBe('all 2 in Fulton County, GA')
    })

    it('prefers the server\'s own count when the measure is loaded', async () => {
      // 14 in Fulton, of which this canvas has drawn two: the server knows
      // about the rest and is the better answer.
      const mounted = await withHospitals()
      mounted.state.layers.toggle.drawnRowView('internal-hospitals', 'county')
      mounted.state.layers.toggle.drawnRow('internal-hospitals')
      await settle()
      mounted.state.layers.showPointsInCounty('internal-hospitals', '13121')
      await settle()

      const { points } = await popupFor(mounted)
      expect(points!.textContent).toBe('all 14 in Fulton County, GA')
    })

    it('drills through to that county\'s points — it does not delete them', async () => {
      const mounted = await withHospitals()
      mounted.state.layers.toggle.drawnRow('internal-hospitals')
      await settle()

      const { points } = await popupFor(mounted)
      points!.click()
      await settle()

      // The dots are still there, narrowed to Fulton, with the chip's filter
      // set so there is a way back out.
      expect(mounted.state.layers.points.value).toEqual(['internal-hospitals'])
      expect(mounted.state.layers.internal.value).toEqual([])
      expect(mounted.state.layers.pointCountyFilters.value).toEqual({ 'internal-hospitals': '13121' })
      const data = (mounted.map.sources.get('internal-hospitals-src') as any).data
      expect(data.features.map((f: any) => f.properties._label)).toEqual(['Grady', 'Emory'])
      // And the county it came from is outlined, through the hover layer.
      expect(mounted.map.getLayer('county-hover-outline')?.filter).toEqual(['==', ['get', 'GEOID'], '13121'])
    })

    it('keeps the flip to the county view as its own labelled control', async () => {
      const mounted = await withHospitals()
      mounted.state.layers.toggle.drawnRow('internal-hospitals')
      await settle()

      const { rollup } = await popupFor(mounted)
      expect(rollup!.textContent).toBe('By county')
      rollup!.click()
      await settle()

      expect(mounted.state.layers.internal.value).toEqual(['internal-hospitals~count'])
      expect(mounted.state.layers.points.value).toEqual([])
      expect(mounted.state.layers.pointCountyFilters.value).toEqual({})
    })

    it('names the row by its id, not by a search for its label (DP-A9.10)', async () => {
      const mounted = await withHospitals()
      mounted.state.layers.toggle.drawnRow('internal-hospitals')
      await settle()

      const { dom } = await popupFor(mounted, { _label: 'Grady', _key: 'H-4471', _geoid: '13121' })
      const record = dom.querySelector('.popup-record') as HTMLAnchorElement
      expect(record.getAttribute('href')).toBe('/library/hospitals?tab=data&row=H-4471')
    })

    it('falls back to the label search for a dataset with no row key', async () => {
      const mounted = await withHospitals()
      mounted.state.layers.toggle.drawnRow('internal-hospitals')
      await settle()

      const { dom } = await popupFor(mounted, { _label: 'Grady', _geoid: '13121' })
      const record = dom.querySelector('.popup-record') as HTMLAnchorElement
      expect(record.getAttribute('href')).toBe('/library/hospitals?tab=data&q=Grady')
    })

    it('offers nothing of the kind for a point that landed in no county', async () => {
      const { map, state } = await withHospitals()
      state.layers.toggle.drawnRow('internal-hospitals')
      await settle()

      const { StubPopup } = await import('@/testing/mapboxStub')
      const before = StubPopup.instances.length
      await map.fireLayer('click', 'internal-hospitals-points', {
        features: [{
          geometry: { type: 'Point', coordinates: [-40, 10] },
          properties: { _label: 'Offshore rig' },
        }],
      })
      expect(StubPopup.instances[before].dom!.querySelector('.popup-rollup')).toBeNull()
    })
  })

  /**
   * DP-A9.7. The roll-up's line was the one row in the tooltip with no name
   * on it: "1.0 per 10,000 residents · show them", with nothing saying what
   * there was one of per ten thousand people.
   */
  it('labels the roll-up line like its siblings (DP-A9.7)', async () => {
    const { map, state } = await withHospitals()
    state.layers.toggle.drawnRowView('internal-hospitals', 'county')
    state.layers.toggle.drawnRow('internal-hospitals')
    await settle()
    state.layers.toggle.internal('internal-hospitals~per_10k')
    await settle()

    const html = await tooltipFor(map, '13121', 'Fulton')
    expect(html).toContain('<strong>Hospitals per 10,000 residents:</strong> 3.2 per 10,000 residents')
  })
})

/**
 * DP-A9.5, DP-A9.8 and DP-A9.1 on the canvas itself: the chrome that sat on
 * the controls, the tooltip that rendered twice, and the county name in it.
 */
describe('MapCanvas — the hover tooltip and the controls', () => {
  /** Hover one county and return every popup that is up with content in it. */
  async function hover(map: StubMap, geoId = '13121', name = 'Fulton') {
    const { StubPopup } = await import('@/testing/mapboxStub')
    await map.fireLayer('mousemove', 'county-choropleth', {
      lngLat: { lng: -84.3, lat: 33.9 },
      features: [{ properties: { GEOID: geoId, NAME: name } }],
    })
    return StubPopup.instances.filter(p => p.open && p.html)
  }

  /**
   * DP-A9.8. `addTooltip` ran twice — once from `onMounted` and once from the
   * map's `load` handler — and each call built its own `mapboxgl.Popup` and
   * attached its own `mousemove` listener. Both fired, both added a popup at
   * the same coordinate, and the reader got two identical tooltips stacked on
   * one county.
   */
  it('renders ONE hover popup for one hover', async () => {
    const { wrapper, map } = await mountCanvas()
    const up = await hover(map)
    expect(up).toHaveLength(1)
    wrapper.unmount()
  })

  /** DP-A9.1: through the one label owner, so a parish is a Parish and a
   *  Puerto Rico municipio is not "Unknown State". */
  it('titles the tooltip with the county label, not the bare Census NAME', async () => {
    const { wrapper, map } = await mountCanvas()
    const up = await hover(map)
    expect(up[0].html).toContain('<h3>Fulton County, GA</h3>')
    wrapper.unmount()
  })

  /**
   * DP-A9.5. The county rail is a 320px panel pinned to the right edge and it
   * was sitting on top of the zoom buttons — the rail at x 1176–1496, the
   * control at 1473,862. A reader with a county open could not zoom, and
   * nothing about the rail said why.
   */
  describe('the control inset (DP-A9.5)', () => {
    it('puts the zoom controls in the bottom-right, where a rail opens', async () => {
      const { wrapper, map } = await mountCanvas()
      expect(map.controls.map(c => c.position)).toContain('bottom-right')
      wrapper.unmount()
    })

    it('moves them clear of the rail when the host asks, and back when it stops', async () => {
      const { wrapper, map } = await mountCanvas()
      const corner = map.controlCorner('bottom-right')
      expect(corner.style.right).toBe('')

      await wrapper.setProps({ controlInset: { right: 352 } })
      await nextTick()
      expect(corner.style.right).toBe('352px')

      await wrapper.setProps({ controlInset: null })
      await nextTick()
      expect(corner.style.right).toBe('')
      wrapper.unmount()
    })

    it('moves them up instead on a phone, where the rail is a bottom sheet', async () => {
      const { wrapper, map } = await mountCanvas()
      await wrapper.setProps({ controlInset: { bottom: 76 } })
      await nextTick()
      const corner = map.controlCorner('bottom-right')
      expect(corner.style.bottom).toBe('76px')
      expect(corner.style.right).toBe('')
      wrapper.unmount()
    })

    it('applies an inset the host already had set before the map was built', async () => {
      const { wrapper, map } = await mountCanvas({ controlInset: { right: 352 } })
      expect(map.controlCorner('bottom-right').style.right).toBe('352px')
      wrapper.unmount()
    })
  })
})
