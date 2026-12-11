import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

import { mapboxStubModule, lastStubMap, resetMapboxStub } from '@/testing/mapboxStub'

vi.mock('mapbox-gl', () => mapboxStubModule())
vi.mock('@mapbox/mapbox-gl-geocoder', () => ({
  default: class {
    on() {
      return this
    }
    clear() {}
  },
}))

/**
 * The public map's SCRATCH, and the rule it lives under (DP-B4).
 *
 * **A URL always wins.** A reader who opened a shared link is arriving at
 * that link's map; quietly replacing it with their own half-finished one
 * would be the product ignoring the thing they clicked. That is the whole of
 * this file: `Map.vue` checks its own address bar before it restores, and
 * the check has to see every key that can describe a map — `?layers=`,
 * `?view=`, `?set=`, `?focus=`, `?fit=`, `?at=` — not just the obvious one.
 *
 * `Map.spec.ts` is the rest of this component's chrome. Kept apart because
 * this one has to fake the two profile routes, which that one deliberately
 * does not.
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
async function authRef() {
  return (await auth).internalUser
}

const api = vi.hoisted(() => ({ internalFetch: vi.fn() }))
vi.mock('@/lib/apiBase', () => ({
  internalFetch: api.internalFetch,
  setInternalCsrfToken: vi.fn(),
  API_URL: '',
}))

vi.mock('@/lib/workingSets', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/workingSets')>()),
  fetchScratch: vi.fn(),
  saveScratch: vi.fn(),
  clearScratch: vi.fn(),
  fetchProfilePrefs: vi.fn(),
  fetchWorkingSetRows: vi.fn(),
}))

import MapComponent from '../Map.vue'
import { resetCountyDataCache } from '@/composables/useMapData'
import { clearInternalLayerCache } from '@/lib/internalLayers'
import { clearStateOutlines } from '@/lib/stateGeometry'
import { resetWelcomeSession, WELCOME_KEY } from '@/lib/welcome'
import { resetCurrentSetForTests } from '@/composables/useCurrentSet'
import {
  fetchProfilePrefs,
  fetchScratch,
  fetchWorkingSetRows,
  saveScratch,
  type SetFraming,
} from '@/lib/workingSets'
import DATASETS from '@/config/datasetsManifest.generated.json'

const mockedFetchScratch = vi.mocked(fetchScratch)
const mockedSaveScratch = vi.mocked(saveScratch)
const mockedPrefs = vi.mocked(fetchProfilePrefs)
const mockedRows = vi.mocked(fetchWorkingSetRows)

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
    polygon('28033', 'DeSoto', '06', -90.1, 34.8),
  ],
}

const county = (name: string, state: string, pct: number, pop: number) => ({
  countyName: name,
  stateName: state,
  pct_Black: pct,
  pct_nhBlack: pct,
  totalPopulation: pop,
  diversityIndex: 0.5,
})

const BUNDLE = {
  version: 1,
  diversity: {
    '13121': county('Fulton County', 'Georgia', 44.5, 1_066_710),
    '28033': county('DeSoto County', 'Mississippi', 28.1, 185_314),
  },
  lifeExpectancy: {},
  contamination: {},
  combinedScores: {},
  combinedScoresV2: {
    '13121': { blo_score_v2: 3.9 },
    '28033': { blo_score_v2: 2.7 },
  },
  economic: {},
  housing: {},
  equity: {},
  transportation: {},
}

/** A stored scratch: one public measure, weighed, framed on Memphis. */
const STORED: SetFraming = {
  layers: [{ layerId: 'pct_Black', weight: 8, direction: 'higher_better' }],
  filters: [],
  limit: 25,
  regionStates: [],
  viewport: { center: [-90.05, 35.15], zoom: 8 },
}

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

let router: Router

async function settle() {
  for (let i = 0; i < 8; i++) await flushPromises()
  await nextTick()
  await flushPromises()
}

async function mountMap(path = '/') {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  router.push(path)
  await router.isReady()
  const wrapper = mount(MapComponent, {
    global: {
      plugins: [router],
      stubs: {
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

beforeEach(async () => {
  resetMapboxStub()
  resetCountyDataCache()
  resetCurrentSetForTests()
  localStorage.clear()
  resetWelcomeSession()
  localStorage.setItem(WELCOME_KEY, '1')
  mockedFetchScratch.mockResolvedValue(null)
  mockedSaveScratch.mockResolvedValue(true)
  mockedPrefs.mockResolvedValue({ currentSet: null })
  mockedRows.mockResolvedValue([])
  ;(await authRef()).value = { username: 'maria', role: 'internal' }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === DATASETS.countyData) return ok(BUNDLE)
      if (url === DATASETS.counties) return ok(GEOMETRY)
      if (String(url).includes('county-lookup')) return ok([])
      if (String(url).includes('national_averages')) return ok({})
      return ok({})
    }),
  )
  api.internalFetch.mockResolvedValue(ok({ layers: [] }))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  ;(await authRef()).value = null
  api.internalFetch.mockReset()
  clearInternalLayerCache()
  clearStateOutlines()
  delete (window as unknown as { __bloMap?: unknown }).__bloMap
})

describe('restoring a scratch on a bare /', () => {
  it('asks for it, and puts what it finds back on the map', async () => {
    mockedFetchScratch.mockResolvedValue({
      surface: 'map',
      state: STORED,
      updatedAt: '2026-12-10T09:00:00.000Z',
    })
    const { wrapper } = await mountMap('/')
    expect(mockedFetchScratch).toHaveBeenCalledWith('map')
    // Asserted on the MAP and not on the address bar: the URL writer is
    // armed after the restore and debounces the frame, so the state is the
    // fact and the query is a consequence of it.
    const vm = wrapper.vm as unknown as Record<string, any>
    expect(vm.selectedDemographicLayers).toContain('pct_Black')
    // The weighing and the limit came back too, not just which layer was on.
    expect(vm.layerWeights.pct_Black).toBe(8)
    expect(vm.activeLimit).toBe(25)
    wrapper.unmount()
  })

  it('does nothing at all when there is no scratch', async () => {
    const { wrapper } = await mountMap('/')
    expect(mockedFetchScratch).toHaveBeenCalledWith('map')
    const vm = wrapper.vm as unknown as Record<string, any>
    // The resting map: its own index and nothing else.
    expect(vm.selectedDemographicLayers).toEqual(['combined_scores_v2'])
    expect(vm.activeLimit).toBeNull()
    wrapper.unmount()
  })

  it('asks for nothing when nobody is logged in — a scratch is per profile', async () => {
    ;(await authRef()).value = null
    const { wrapper } = await mountMap('/')
    expect(mockedFetchScratch).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('a URL always wins', () => {
  beforeEach(() => {
    mockedFetchScratch.mockResolvedValue({
      surface: 'map',
      state: STORED,
      updatedAt: '2026-12-10T09:00:00.000Z',
    })
  })

  /** Every key that can describe a map. A scratch restore must stand down
   *  for each of them, which is why they are a table and not three tests. */
  for (const link of ['?layers=diversity_index', '?view=a-saved-view', '?set=some-set', '?at=-90,35,8']) {
    it(`stands down for ${link}`, async () => {
      const { wrapper } = await mountMap(`/${link}`)
      expect(mockedFetchScratch).not.toHaveBeenCalled()
      wrapper.unmount()
    })
  }

  it('restores on a URL that only says where the reader CAME FROM', async () => {
    // `?from=` is the Back strip's, not the map's (MW-3) — it says nothing
    // about what is drawn, so it must not block a restore.
    const { wrapper } = await mountMap('/?from=%2Flibrary%2Fx&fromTitle=X')
    expect(mockedFetchScratch).toHaveBeenCalledWith('map')
    wrapper.unmount()
  })
})

describe('writing it', () => {
  it('writes nothing for a map nobody has touched', async () => {
    const { wrapper } = await mountMap('/')
    await new Promise(resolve => setTimeout(resolve, 2400))
    expect(mockedSaveScratch).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('writes the map once the reader has changed it', async () => {
    const { wrapper } = await mountMap('/')
    const vm = wrapper.vm as unknown as Record<string, any>
    vm.toggleDemographicLayer('pct_Black')
    await settle()
    await new Promise(resolve => setTimeout(resolve, 2400))
    expect(mockedSaveScratch).toHaveBeenCalled()
    const [surface, framing] = mockedSaveScratch.mock.calls[0] as [string, SetFraming]
    expect(surface).toBe('map')
    expect(framing.layers.map(l => l.layerId)).toContain('pct_Black')
    wrapper.unmount()
  })
})
