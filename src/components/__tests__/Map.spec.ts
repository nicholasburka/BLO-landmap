import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

import { mapboxStubModule, lastStubMap, resetMapboxStub } from '@/testing/mapboxStub'

vi.mock('mapbox-gl', () => mapboxStubModule())
vi.mock('@mapbox/mapbox-gl-geocoder', () => ({
  default: class {
    on() { return this }
    clear() {}
  },
}))

/**
 * A REAL ref, not a `{ value }` stand-in: `Map.vue` passes `internalUser`
 * straight to `watch`, which needs the ref contract to fire at all — and the
 * whole internal half of this file (the manifest, `~measure` ids, a working
 * set) hangs off that one watcher.
 */
const auth = vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { internalUser: ref<{ username: string; role: string } | null>(null) }
})
vi.mock('@/composables/useAuth', async () => {
  const { ref } = await import('vue')
  const { internalUser } = await auth
  return {
    useAuth: () => ({ internalUser, internalAuthSettled: ref(true) }),
    clearInternalSession: vi.fn(),
    registerLogoutHook: vi.fn(),
  }
})

/** The auth ref, for a test that signs somebody in. */
async function authRef() {
  return (await auth).internalUser
}

const api = vi.hoisted(() => ({ internalFetch: vi.fn() }))
vi.mock('@/lib/apiBase', () => ({
  internalFetch: api.internalFetch,
  setInternalCsrfToken: vi.fn(),
  API_URL: '',
}))

import Map from '../Map.vue'
import { resetCountyDataCache } from '@/composables/useMapData'
import { clearInternalLayerCache } from '@/lib/internalLayers'
// DP-D4: the report's own reader, so the two halves of the hop are asserted
// against one definition of "the score in the way back".
import { carriedScore } from '@/composables/useShowOnMap'
import { clearStateOutlines } from '@/lib/stateGeometry'
import { resetWelcomeSession, WELCOME_KEY } from '@/lib/welcome'
import { loadPlaces, resetPlacesForTests } from '@/lib/selections'
import { resetCurrentSetForTests } from '@/composables/useCurrentSet'
import DATASETS from '@/config/datasetsManifest.generated.json'

/**
 * DP-A6 / DP-A7 / DP-A9 — the public map's chrome.
 *
 * `Map.vue` had no spec at all before this: `App.spec.ts` stubs it whole and
 * `MapCanvas.spec.ts` covers the canvas underneath it. So the things this
 * component alone decides — what the URL says, what a link restores, which
 * counties a walkthrough tours — were only ever checked by hand, which is
 * how a walkthrough came to tour 3,233 counties while the panel beside it
 * said 82.
 */

/** A county polygon as the shipped geometry carries one: a bare `NAME` plus
 *  the Census `LSAD` code that decides the suffix. */
const polygon = (geoId: string, name: string, lsad: string, x: number, y: number) => ({
  type: 'Feature',
  properties: { GEOID: geoId, NAME: name, LSAD: lsad },
  geometry: {
    type: 'Polygon',
    coordinates: [[[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1], [x, y]]],
  },
})

const GEOMETRY = {
  type: 'FeatureCollection',
  features: [
    polygon('13121', 'Fulton', '06', -84.6, 33.6),
    polygon('13089', 'DeKalb', '06', -84.2, 33.7),
    polygon('28033', 'DeSoto', '06', -90.1, 34.8),
    polygon('22001', 'Acadia', '15', -92.4, 30.2),
  ],
}

/**
 * One diversity row. `pct_nhBlack` is the column the scoring engine reads
 * (`LAYER_REGISTRY.pct_Black.dataKey`) and `pct_Black` is the one the
 * tooltip and the rail read — the real bundle carries both, and a fixture
 * with only the second scores every county `null`.
 */
const county = (name: string, state: string, pct: number, pop: number) => ({
  countyName: name, stateName: state,
  pct_Black: pct, pct_nhBlack: pct,
  totalPopulation: pop, diversityIndex: 0.5,
})

const BUNDLE = {
  version: 1,
  diversity: {
    '13121': county('Fulton County', 'Georgia', 44.5, 1_066_710),
    '13089': county('DeKalb County', 'Georgia', 54.3, 764_382),
    '28033': county('DeSoto County', 'Mississippi', 28.1, 185_314),
    '22001': county('Acadia Parish', 'Louisiana', 20.1, 57_576),
  },
  lifeExpectancy: {},
  contamination: {},
  combinedScores: {},
  combinedScoresV2: {
    '13121': { blo_score_v2: 3.9 },
    '13089': { blo_score_v2: 3.5 },
    '28033': { blo_score_v2: 2.7 },
    '22001': { blo_score_v2: 2.1 },
  },
  economic: {},
  housing: {
    '13121': { GEOID: '13121', median_home_value: 390_000 },
    '13089': { GEOID: '13089', median_home_value: 320_000 },
    '28033': { GEOID: '28033', median_home_value: 230_000 },
    '22001': { GEOID: '22001', median_home_value: 140_000 },
  },
  equity: {},
  transportation: {},
}

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

let router: Router

/** Mount the public map at a URL and run its canvas through `load`. */
async function mountMap(path = '/') {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  router.push(path)
  await router.isReady()
  const wrapper = mount(Map, {
    global: {
      plugins: [router],
      stubs: {
        // The chat input mints a session and renders a composer; this file is
        // about the map's own chrome.
        PromptInput: { template: '<div class="prompt-stub" />', methods: { seed() {} } },
      },
    },
  })
  await flushPromises()
  const map = lastStubMap()
  await map.fire('load')
  await settle()
  return { wrapper, map }
}

async function settle() {
  for (let i = 0; i < 8; i++) await flushPromises()
  await nextTick()
  await flushPromises()
}

beforeEach(() => {
  resetMapboxStub()
  resetCountyDataCache()
  localStorage.clear()
  resetWelcomeSession()
  // The welcome overlay would otherwise cover everything and trap focus.
  localStorage.setItem(WELCOME_KEY, '1')
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === DATASETS.countyData) return ok(BUNDLE)
    if (url === DATASETS.counties) return ok(GEOMETRY)
    if (String(url).includes('county-lookup')) return ok([])
    if (String(url).includes('national_averages')) return ok({})
    return ok({})
  }))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  void authRef().then(user => { user.value = null })
  api.internalFetch.mockReset()
  clearInternalLayerCache()
  clearStateOutlines()
  delete (window as unknown as { __bloMap?: unknown }).__bloMap
})

/**
 * `Map.vue` is a `<script setup>` component, which exposes nothing on its
 * public instance type — its setup state is reachable at runtime through
 * Vue Test Utils' proxy but is invisible to TypeScript. One named cast here
 * rather than a `defineExpose` block in production code whose only reader
 * would be this file.
 */
type MapVm = Record<string, any>
const vmOf = (w: { vm: unknown }): MapVm => w.vm as MapVm

/** The query the address bar is showing, as a plain object. */
function urlQuery(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(router.currentRoute.value.query).map(([k, v]) => [k, String(v)]),
  )
}

/** The debounce on the viewport write is 300ms; this clears it. */
const afterViewportDebounce = () => new Promise(resolve => setTimeout(resolve, 360))

describe('Map — it mounts', () => {
  it('builds a canvas and paints the counties', async () => {
    const { wrapper, map } = await mountMap()
    expect(map.getLayer('county-choropleth')).toBeTruthy()
    wrapper.unmount()
  })
})

/**
 * DP-A6 — the map writes its URL.
 *
 * `?layers=` was the whole of what a map could say about itself, so a reader
 * who weighted five measures, filtered two, kept the top ten and zoomed into
 * the Delta could copy an address that restored which layers were on and
 * nothing else: the answer was not in the link.
 */
describe('Map — the map writes its URL (DP-A6)', () => {
  it('leaves the front page at `/` until the reader does something', async () => {
    const { wrapper } = await mountMap()
    expect(urlQuery()).toEqual({})
    expect(router.currentRoute.value.fullPath).toBe('/')
    wrapper.unmount()
  })

  it('writes the selection the moment a layer goes on', async () => {
    const { wrapper } = await mountMap()
    vmOf(wrapper).toggleDemographicLayer('pct_Black')
    await settle()
    expect(urlQuery().layers).toBe('pct_Black')

    vmOf(wrapper).toggleHousingLayer('median_home_value')
    await settle()
    expect(urlQuery().layers?.split(',')).toEqual(['pct_Black', 'median_home_value'])
    wrapper.unmount()
  })

  it('writes a drawn overlay and the contamination choropleth too', async () => {
    // `allSelectedLayers` is the SCORING query — it drops the BLO composite
    // and adds a synthetic `contamination` — so a URL built from it could not
    // restore what was on screen.
    const { wrapper } = await mountMap()
    vmOf(wrapper).toggleContaminationChoropleth()
    await settle()
    expect(urlQuery().layers?.split(',')).toContain('contamination')
    wrapper.unmount()
  })

  it('writes weights, directions, filters, the limit and the region', async () => {
    const { wrapper } = await mountMap()
    // The atomic mutator the chat's `set_query_state` tool uses.
    vmOf(wrapper).toolContext.applyQueryState({
      layers: [
        { layerId: 'pct_Black', weight: 8, direction: 'higher_better' },
        { layerId: 'median_home_value', weight: 3, direction: 'lower_better' },
      ],
      filters: [{ layerId: 'pct_Black', operator: 'greater_than', value: 30 }],
      limit: 10,
      regionStates: ['GA', 'MS'],
      explanation: '',
    })
    await settle()

    const query = urlQuery()
    expect(query.layers?.split(',')).toEqual(['pct_Black', 'median_home_value'])
    expect(query.weights).toBe('pct_Black:8,median_home_value:3')
    expect(query.dirs).toBe('pct_Black:h,median_home_value:l')
    expect(query.filters).toBe('pct_Black:gt:30')
    expect(query.limit).toBe('10')
    expect(query.states).toBe('GA,MS')
    wrapper.unmount()
  })

  it('writes the viewport, debounced, and only once the map has moved', async () => {
    const { wrapper, map } = await mountMap()
    // The opening view is what `/` already means; a link to it is not a link.
    await map.fire('moveend')
    await settle()
    await afterViewportDebounce()
    expect(urlQuery().at).toBeUndefined()

    map.center = { lng: -90.1, lat: 34.8 }
    map.zoom = 7
    await map.fire('moveend')
    await settle()
    // Not yet: a pinch fires a run of these.
    expect(urlQuery().at).toBeUndefined()

    await afterViewportDebounce()
    await settle()
    expect(urlQuery().at).toBe('-90.1,34.8,7')
    wrapper.unmount()
  })

  it('replaces rather than pushes, so Back still steps page-to-page', async () => {
    const { wrapper } = await mountMap()
    const push = vi.spyOn(router, 'push')
    const replace = vi.spyOn(router, 'replace')
    vmOf(wrapper).toggleDemographicLayer('pct_Black')
    await settle()
    expect(replace).toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('restores everything it wrote, from the URL alone', async () => {
    const { wrapper } = await mountMap(
      '/?layers=pct_Black,median_home_value' +
      '&weights=pct_Black:8,median_home_value:3' +
      '&dirs=median_home_value:l' +
      '&filters=pct_Black:gt:30' +
      '&limit=10&states=GA,MS&at=-90.1,34.8,7',
    )
    const vm = vmOf(wrapper)
    expect(vm.selectedDemographicLayers).toContain('pct_Black')
    expect(vm.selectedHousingLayers).toContain('median_home_value')
    expect(vm.layerWeights.pct_Black).toBe(8)
    expect(vm.layerDirections.median_home_value).toBe('lower_better')
    expect(vm.activeFilters).toEqual([{ layerId: 'pct_Black', operator: 'greater_than', value: 30 }])
    expect(vm.activeLimit).toBe(10)
    expect(vm.rankingRegionStates).toEqual(['GA', 'MS'])
    const map = lastStubMap()
    expect(map.jumps.at(-1)).toEqual({ center: [-90.1, 34.8], zoom: 7 })
    wrapper.unmount()
  })

  it('does not rewrite the URL while a link is still being applied', async () => {
    // The write drops `view`/`set`/`fit`/`focus` once they have been carried
    // out; dropping one BEFORE it runs means it never runs.
    const { wrapper } = await mountMap('/?layers=pct_Black&fit=13121,28033')
    expect(urlQuery().layers).toBe('pct_Black')
    const map = lastStubMap()
    expect(map.fits.length).toBeGreaterThan(0)
    wrapper.unmount()
  })

  it('keeps `from`/`fromTitle` so the Back strip survives a change', async () => {
    const { wrapper } = await mountMap('/?from=%2Fdatasets&fromTitle=Datasets')
    vmOf(wrapper).toggleDemographicLayer('pct_Black')
    await settle()
    const query = urlQuery()
    expect(query.from).toBe('/datasets')
    expect(query.fromTitle).toBe('Datasets')
    expect(query.layers).toContain('pct_Black')
    wrapper.unmount()
  })
})

/**
 * DP-A7 — a deep link is honoured, or refused out loud.
 *
 * Three failures, all silent. `internal-hospitals~per_10k` was dropped
 * before it ever reached the registry, because the layer-id pattern in
 * `mapDeepLinks` predated roll-up measures and did not allow a `~`.
 * `?set=<slug>` drew nothing unless the set had been FRAMED, which most have
 * not. And a layer a reader may not see simply did not appear, with nothing
 * on the screen admitting it existed.
 */
describe('Map — deep links are honoured or refused aloud (DP-A7)', () => {
  const POINTS = {
    id: 'internal-hospitals', slug: 'hospitals', geometry: 'point', name: 'Hospitals',
    dataType: 'count', unit: '', direction: 'higher_better', range: null,
    description: '', source: 'HIFLD', year: 2026, file: 'hospitals.csv',
    color: '#dc2626', popupFields: [], width: null, bbox: null, updatedAt: null,
  }
  const PER_10K = {
    id: 'internal-hospitals~per_10k', slug: 'hospitals~per_10k', geometry: 'county',
    name: 'Hospitals per 10,000 residents', dataType: 'index', unit: 'per 10,000 residents',
    direction: 'higher_better', range: { min: 0, max: 10 }, description: '', source: 'HIFLD',
    year: 2026, file: null, color: null, popupFields: [], width: null, bbox: null,
    updatedAt: null, parent: 'internal-hospitals', origin: 'rollup',
  }
  const BROADBAND = {
    id: 'internal-broadband-county', slug: 'broadband-county', geometry: 'county',
    name: 'Fixed broadband at 100/20 Mbps (FCC)', dataType: 'percentage', unit: '%',
    direction: 'higher_better', range: { min: 0, max: 100 }, description: '', source: 'FCC',
    year: 2026, file: null, color: null, popupFields: [], width: null, bbox: null, updatedAt: null,
  }
  const MANIFEST = [POINTS, PER_10K, BROADBAND]
  const jsonOk = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

  async function signedIn(extra: Record<string, unknown> = {}) {
    ;(await authRef()).value = { username: 'maria', role: 'internal' }
    api.internalFetch.mockImplementation(async (path: string) => {
      if (path === '/api/layers/internal') return jsonOk({ layers: MANIFEST })
      if (path.startsWith('/api/layers/internal/')) {
        return jsonOk({ id: 'x', slug: 'x', geometry: 'county', values: { '13121': 3.2 }, count: 1, range: { min: 0, max: 10 } })
      }
      const hit = extra[path]
      if (hit) return jsonOk(hit)
      return { ok: false, status: 404, json: async () => ({}) }
    })
  }

  /** The Lens's one line about what a link could not restore. */
  const notice = (wrapper: { find: (s: string) => { exists: () => boolean; text: () => string } }) => {
    const el = wrapper.find('[data-testid="lens-notice"]')
    return el.exists() ? el.text() : ''
  }

  it('restores a dataset AND one of its measures from the same link', async () => {
    await signedIn()
    const { wrapper } = await mountMap('/?layers=internal-broadband-county,internal-hospitals~per_10k')
    expect(vmOf(wrapper).selectedInternalLayers).toEqual(
      expect.arrayContaining(['internal-broadband-county', 'internal-hospitals~per_10k']),
    )
    expect(notice(wrapper)).toBe('')
    wrapper.unmount()
  })

  it('says so once when a link names layers this reader cannot be shown', async () => {
    // Logged out: the two internal ids exist, and this reader has no manifest
    // to resolve them against. Two layers, one sentence.
    const { wrapper } = await mountMap('/?layers=pct_Black,internal-broadband-county,internal-hospitals~per_10k')
    expect(vmOf(wrapper).selectedDemographicLayers).toContain('pct_Black')
    expect(notice(wrapper)).toBe('2 layers in this link are not available to you.')
    wrapper.unmount()
  })

  it('counts one layer as one layer', async () => {
    const { wrapper } = await mountMap('/?layers=pct_Black,internal-broadband-county')
    expect(notice(wrapper)).toBe('1 layer in this link is not available to you.')
    wrapper.unmount()
  })

  it('says nothing when everything in the link was restored', async () => {
    const { wrapper } = await mountMap('/?layers=pct_Black,median_home_value')
    expect(notice(wrapper)).toBe('')
    wrapper.unmount()
  })

  it('draws a set\'s own layers when the set has never been framed', async () => {
    await signedIn({
      '/api/working-sets/infrastructure-access': {
        slug: 'infrastructure-access', name: 'Infrastructure access',
        datasets: [], layers: ['internal-broadband-county', 'pct_Black'], framing: null,
      },
    })
    const { wrapper } = await mountMap('/?set=infrastructure-access')
    expect(vmOf(wrapper).selectedInternalLayers).toContain('internal-broadband-county')
    expect(vmOf(wrapper).selectedDemographicLayers).toContain('pct_Black')
    wrapper.unmount()
  })

  describe('the outline around marked places', () => {
    const set = (slug: string, name: string, places: string[], over = {}) => ({
      slug, name, datasets: [], layers: ['pct_Black'], framing: null, status: 'published',
      selections: [{ id: 'places', name: 'Marked places', places, live: false, savedAt: '' }],
      ...over,
    })
    const MINE = set('mine', 'My set', ['13121'])
    const OTHER = set('other', 'Other set', ['28033'])
    const outlined = (map: ReturnType<typeof lastStubMap>) => {
      const layer = map.getLayer('marked-places-outline')!
      return layer.visibility === 'visible' ? (layer.filter as any[])[2] : []
    }
    const key = (w: { find: (s: string) => any }) => {
      const found = w.find('[data-testid="marked-key"]')
      return found.exists() ? found.text() : null
    }
    const answers = (currentSet: string | null, other: unknown = OTHER) => ({
      '/api/profile/prefs': { prefs: { currentSet } },
      '/api/working-sets/mine': MINE,
      '/api/working-sets/other': other,
      '/api/working-sets': { sets: [MINE, OTHER] },
    })
    beforeEach(() => {
      resetPlacesForTests()
      resetCurrentSetForTests()
    })
    afterEach(() => {
      resetPlacesForTests()
      resetCurrentSetForTests()
    })

    it('is the current set’s, with a key', async () => {
      await signedIn(answers('mine'))
      const { wrapper, map } = await mountMap()
      await loadPlaces()
      await settle()
      expect(outlined(map)).toEqual(['13121'])
      expect(key(wrapper)).toBe('Outlined: marked places')
      wrapper.unmount()
    })

    it('is nothing for a visitor, whose own shortlist is not a set’s', async () => {
      localStorage.setItem('blo:shortlist', JSON.stringify(['13121']))
      const { wrapper, map } = await mountMap()
      await loadPlaces()
      await settle()
      expect(outlined(map)).toEqual([])
      expect(key(wrapper)).toBeNull()
      wrapper.unmount()
    })

    it('is nothing with no current set', async () => {
      await signedIn(answers(null))
      const { wrapper, map } = await mountMap()
      await loadPlaces()
      await settle()
      expect(outlined(map)).toEqual([])
      expect(key(wrapper)).toBeNull()
      wrapper.unmount()
    })

    it.each([
      ['unframed', OTHER],
      ['framed', { ...OTHER, framing: { layers: [{ layerId: 'pct_Black', weight: 5 }], filters: [], limit: null, regionStates: [], viewport: null } }],
    ])('takes in the %s set a link opened, and names both', async (_, other) => {
      await signedIn(answers('mine', other))
      const { wrapper, map } = await mountMap('/?set=other')
      await loadPlaces()
      await settle()
      expect(outlined(map)).toEqual(['13121', '28033'])
      expect(key(wrapper)).toBe('Outlined: marked places in My set and Other set')
      wrapper.unmount()
    })
  })

  it('says so when a set is one this reader may not open', async () => {
    const { wrapper } = await mountMap('/?set=somebody-elses-draft')
    expect(notice(wrapper)).toContain('set')
    wrapper.unmount()
  })
})

/**
 * DP-A9 — the map's own bugs from the live walkthrough.
 */
describe('Map — the walkthrough respects the filter (DP-A9.2)', () => {
  /** A query over four counties: two in Georgia, one in Mississippi, one in
   *  Louisiana. Nothing is limited, which is how the walker came to say
   *  "1 of 3233" beside a panel reading "20 of 82". */
  async function scored(path = '/') {
    const mounted = await mountMap(path)
    vmOf(mounted.wrapper).toolContext.applyQueryState({
      layers: [
        { layerId: 'pct_Black', weight: 5, direction: 'higher_better' },
        { layerId: 'median_home_value', weight: 5, direction: 'lower_better' },
      ],
      filters: [],
      limit: null,
      regionStates: [],
      explanation: '',
    })
    await settle()
    return mounted
  }

  it('tours every ranked county when nothing is filtered', async () => {
    const { wrapper } = await scored()
    expect(vmOf(wrapper).walkthroughCounties.map((c: { geoId: string }) => c.geoId)).toHaveLength(4)
    wrapper.unmount()
  })

  it('tours only the state the dropdown is set to', async () => {
    const { wrapper } = await scored()
    vmOf(wrapper).rankingStateFilter = 'Georgia'
    await settle()
    expect(vmOf(wrapper).walkthroughCounties.map((c: { geoId: string }) => c.geoId).sort()).toEqual(['13089', '13121'])
    wrapper.unmount()
  })

  it('tours only the chat\'s region when one is set', async () => {
    const { wrapper } = await scored()
    vmOf(wrapper).toolContext.applyQueryState({
      layers: [{ layerId: 'pct_Black', weight: 5, direction: 'higher_better' }],
      filters: [],
      limit: null,
      regionStates: ['MS'],
      explanation: '',
    })
    await settle()
    expect(vmOf(wrapper).walkthroughCounties.map((c: { geoId: string }) => c.geoId)).toEqual(['28033'])
    wrapper.unmount()
  })

  it('tours exactly the rows the panel hands over, in the panel\'s order', async () => {
    // The panel knows about its own Top/Bottom toggle; the host does not.
    const { wrapper } = await scored()
    vmOf(wrapper).startWalkthrough(['28033', '13121'])
    await settle()
    expect(vmOf(wrapper).walkthroughCounties.map((c: { geoId: string }) => c.geoId)).toEqual(['28033', '13121'])
    expect(vmOf(wrapper).walkthroughActive).toBe(true)
    wrapper.unmount()
  })

  it('forgets the panel\'s list when the tour ends', async () => {
    const { wrapper } = await scored()
    vmOf(wrapper).startWalkthrough(['28033'])
    await settle()
    vmOf(wrapper).handleRailExit()
    await settle()
    expect(vmOf(wrapper).walkthroughCounties.map((c: { geoId: string }) => c.geoId)).toHaveLength(4)
    wrapper.unmount()
  })
})

/**
 * DP-A9.3 — "View full details" reflects the layers that are on.
 *
 * It was a fixed 26-measure public panel that re-scored the county on a
 * 5-point scale, so a reader who had switched on two measures and weighted
 * them was shown neither of them and a different score than the rail they
 * pressed the button in.
 */
describe('Map — the county detail panel (DP-A9.3)', () => {
  it('leads with the active layers and the rail\'s own score', async () => {
    const { wrapper } = await mountMap()
    vmOf(wrapper).toolContext.applyQueryState({
      layers: [
        { layerId: 'pct_Black', weight: 5, direction: 'higher_better' },
        { layerId: 'median_home_value', weight: 5, direction: 'lower_better' },
      ],
      filters: [],
      limit: null,
      regionStates: [],
      explanation: '',
    })
    await settle()
    vmOf(wrapper).inspectCounty('13121')
    await settle()
    vmOf(wrapper).openWalkthroughDetails()
    await settle()

    const panel = wrapper.find('[data-testid="modal-active"]')
    expect(panel.exists()).toBe(true)
    const rows = wrapper.findAll('[data-testid="modal-active-row"]').map(r => r.text())
    expect(rows.join(' | ')).toContain('Percent Black')
    expect(rows.join(' | ')).toContain('Median Home Value')
    // The same score as the rail, on the rail's own scale.
    const shown = wrapper.find('[data-testid="modal-active-score"]').text()
    expect(shown).toContain(`of ${vmOf(wrapper).walkthroughScoreScale}`)
    expect(shown).toContain(vmOf(wrapper).walkthroughScore.toFixed(1))
    wrapper.unmount()
  })

  it('links each measure to the page that explains it (DP-A9.4)', async () => {
    const { wrapper } = await mountMap()
    vmOf(wrapper).inspectCounty('13121')
    await settle()
    const hrefs = vmOf(wrapper).walkthroughStats.map((s: { sourceHref?: string }) => s.sourceHref)
    expect(hrefs).toContain('/layers/pct_Black')
    expect(hrefs.every((h: string | undefined) => !!h)).toBe(true)
    wrapper.unmount()
  })
})

/**
 * DP-D3/DP-D4 — the rail's place report carries the map it was read on.
 *
 * Walkthrough B, step 11: a reader weights two measures, clicks a county,
 * opens its place report, presses "Show on map" there — and gets the default
 * index back. The weighting is lost at the hop. The fix adds no parameter of
 * its own: since DP-A6 the map's URL already holds the layers, weights and
 * directions, and MW-3's `from=` carries that URL, so the one link both gets
 * the reader to the report and tells it what they were looking at.
 */
describe('Map — the rail\'s place report keeps the score (DP-D4)', () => {
  it('carries this map\'s own URL as the way back, score and all', async () => {
    ;(await authRef()).value = { username: 'maria', role: 'internal' }
    const { wrapper } = await mountMap()
    vmOf(wrapper).toolContext.applyQueryState({
      layers: [
        { layerId: 'pct_Black', weight: 9, direction: 'higher_better' },
        { layerId: 'median_home_value', weight: 2, direction: 'lower_better' },
      ],
      filters: [],
      limit: null,
      regionStates: [],
      explanation: '',
    })
    await settle()
    vmOf(wrapper).inspectCounty('13121')
    await settle()
    await afterViewportDebounce()

    const href = vmOf(wrapper).railPlaceHref as string
    const query = new URLSearchParams(href.slice(href.indexOf('?') + 1))
    expect(href.startsWith('/place?')).toBe(true)
    expect(query.get('geoid')).toBe('13121')
    // A path with nothing to call it renders no "Back to" (`parseMapDeepLink`),
    // so the county's own name goes with it.
    expect(query.get('fromTitle')).toContain('Fulton')

    // And the way back is a map URL the report can read the score out of —
    // asserted through the reader the report itself uses, so the two halves
    // of DP-D4 cannot drift apart.
    expect(carriedScore(query.get('from'))).toEqual({
      layers: ['pct_Black', 'median_home_value'],
      weights: [
        { layerId: 'pct_Black', weight: 9, direction: 'higher_better' },
        { layerId: 'median_home_value', weight: 2, direction: 'lower_better' },
      ],
    })
    wrapper.unmount()
  })

  it('offers a visitor no place report at all: it is the team\'s page', async () => {
    ;(await authRef()).value = null
    const { wrapper } = await mountMap()
    vmOf(wrapper).inspectCounty('13121')
    await settle()
    expect(vmOf(wrapper).railPlaceHref).toBe('')
    wrapper.unmount()
  })

  it('offers no place report with no county inspected', async () => {
    const { wrapper } = await mountMap()
    expect(vmOf(wrapper).railPlaceHref).toBe('')
    expect(wrapper.find('[data-testid="county-rail-place"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

/**
 * DP-A9.12 — one county number, from the data.
 *
 * The welcome overlay said "All 3,144" as a literal string while the rail's
 * rank line counted off the scoring engine, and the ranking panel counted a
 * third thing (3,233: the territories' districts, Connecticut twice and a
 * junk `statistics` key).
 */
describe('Map — one county total (DP-A9.12)', () => {
  it('tells the welcome the number the leaderboard actually has', async () => {
    localStorage.clear()
    resetWelcomeSession()
    const { wrapper } = await mountMap()
    expect(vmOf(wrapper).indexedCountyCount).toBe(4)
    expect(wrapper.find('[data-testid="welcome-county-count"]').text()).toContain('All 4,')
    wrapper.unmount()
  })

  it('is the same number the rail puts under the score', async () => {
    const { wrapper } = await mountMap()
    vmOf(wrapper).inspectCounty('13121')
    await settle()
    expect(vmOf(wrapper).walkthroughRank.total).toBe(vmOf(wrapper).indexedCountyCount)
    wrapper.unmount()
  })
})

/**
 * DP-A9.5 — the rail must not cover the zoom controls.
 *
 * Measured in the browser: the rail at x 1176–1496, the control at 1473,862.
 */
describe('Map — the rail and the zoom controls (DP-A9.5)', () => {
  it('insets the controls while a rail is open, and only while it is', async () => {
    const { wrapper } = await mountMap()
    expect(vmOf(wrapper).mapControlInset).toBeNull()

    vmOf(wrapper).inspectCounty('13121')
    await settle()
    expect(vmOf(wrapper).mapControlInset).toEqual({ right: 352 })

    vmOf(wrapper).handleRailExit()
    await settle()
    expect(vmOf(wrapper).mapControlInset).toBeNull()
    wrapper.unmount()
  })
})

describe('Map — the link notice does not outlive the link (DP-A7)', () => {
  it('goes once the reader has changed the map themselves', async () => {
    const { wrapper } = await mountMap('/?layers=pct_Black,internal-broadband-county')
    expect(wrapper.find('[data-testid="lens-notice"]').exists()).toBe(true)

    vmOf(wrapper).toggleHousingLayer('median_home_value')
    await settle()
    expect(wrapper.find('[data-testid="lens-notice"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
