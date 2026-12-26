import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { mapboxStubModule } from '@/testing/mapboxStub'

/** Bare `/compare` with a current set (PP-A3): its places, the first twelve. */
vi.mock('mapbox-gl', () => mapboxStubModule())
const { userRef, internalFetch } = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { userRef: ref({ username: 'maria', role: 'internal' }), internalFetch: vi.fn() }
})
vi.mock('@/composables/useAuth', async () => {
  const { ref } = await import('vue')
  return {
    useAuth: () => ({ internalUser: userRef, internalAuthSettled: ref(true), internalAuthReady: Promise.resolve() }),
    registerLogoutHook: vi.fn(),
  }
})
vi.mock('@/lib/apiBase', () => ({ API_URL: 'http://api.test', internalFetch }))
vi.mock('@/lib/compare', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/compare')>()),
  loadLayerColumn: vi.fn(async () => ({})),
  loadCompareCounties: vi.fn(async (ids: string[]) => ids.map(geoId => ({ geoId, county: geoId, state: '' }))),
}))

import { clearShortlist, shortlist } from '@/lib/compare'
import { resetCurrentSetForTests } from '@/composables/useCurrentSet'
import { resetPlacesForTests } from '@/lib/selections'
import { placesServer } from '@/testing/placesServer'
import CompareView from '../CompareView.vue'

const FORTY = Array.from({ length: 40 }, (_, i) => String(20000 + i))
let server: ReturnType<typeof placesServer>
let router: Router

async function open(path = '/compare') {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  await router.push(path)
  const w = mount(CompareView, { global: { plugins: [router] } })
  await vi.dynamicImportSettled()
  await vi.waitFor(() => expect(server.calls).toContain('GET /api/working-sets'))
  await flushPromises()
  return w
}
type Wrapper = Awaited<ReturnType<typeof open>>
const chips = (w: Wrapper) => w.findAll('[data-testid="county-chip"]').map(c => c.text().slice(0, 5))
const firstOf = (w: Wrapper) => w.find('[data-testid="compare-first-of"]')

beforeEach(() => {
  resetPlacesForTests()
  resetCurrentSetForTests()
  clearShortlist()
  server = placesServer()
  server.current = 'memphis'
  internalFetch.mockReset().mockImplementation(server.serve)
})

describe('bare /compare', () => {
  it('compares the set’s first twelve in order, and says how many there are', async () => {
    server.held.memphis = FORTY
    const w = await open()
    await vi.waitFor(() => expect(chips(w)).toEqual(FORTY.slice(0, 12)))
    expect(firstOf(w).text()).toBe('Comparing the first 12 of 40 marked places in Memphis.')

    // Choosing a layer makes it a link like any other, and it is still true.
    await w.get('[data-testid="layer-option"] input').setValue(true)
    await flushPromises()
    expect(router.currentRoute.value.query.counties).toBe(FORTY.slice(0, 12).join(','))
    expect(firstOf(w).exists()).toBe(true)
    await w.get('[data-testid="remove-county"]').trigger('click')
    await flushPromises()
    expect(firstOf(w).exists()).toBe(false)
    expect(server.held.memphis).toEqual(FORTY)
  })

  it('takes the set’s layers too, those with a number per county, and names what it compares', async () => {
    server.held.memphis = ['47157', '28033']
    server.layers = ['pct_Black', 'internal-some-points', 'median_home_value']
    const w = await open()
    await vi.waitFor(() => expect(w.findAll('[data-testid="direction-cue"]')).toHaveLength(2))
    expect(w.get('[data-testid="compare-heading"]').text()).toBe('Comparing 2 counties across 2 layers')
    expect(w.get('[data-testid="compare-lede"]').text()).toContain(
      'Comparing the marked places in Memphis. They are in the order they are marked. “Best”',
    )
    expect(w.findAll('[data-testid="compare-row"]').map(row => row.find('.county-cell').text().split(' ')[0])).toEqual([
      '47157',
      '28033',
    ])
    expect(w.text()).not.toContain('shortlist')

    // One layer out, and the rest is a link like any other.
    await w.get('[data-testid="layer-option"] input:checked').setValue(false)
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ counties: '47157,28033' })
    expect(w.findAll('[data-testid="direction-cue"]')).toHaveLength(1)
    await w.get('[data-testid="layer-option"] input:checked').setValue(false)
    await flushPromises()
    expect(w.findAll('[data-testid="layer-option"] input:checked')).toHaveLength(0)
  })

  it('stays empty once the reader has taken the last county out', async () => {
    server.held.memphis = ['47157']
    const w = await open()
    await vi.waitFor(() => expect(chips(w)).toEqual(['47157']))
    expect(firstOf(w).exists()).toBe(false)
    await w.get('[data-testid="remove-county"]').trigger('click')
    await flushPromises()
    expect(chips(w)).toEqual([])
  })

  it('leaves a link that names its counties alone', async () => {
    server.held.memphis = FORTY
    const w = await open('/compare?counties=47157')
    await flushPromises()
    expect(chips(w)).toEqual(['47157'])
    expect(firstOf(w).exists()).toBe(false)
  })

  it('with no current set offers the shortlist, as before', async () => {
    server.current = null
    shortlist.value = ['47157', '28033']
    const w = await open()
    expect(chips(w)).toEqual([])
    expect(w.get('[data-testid="shortlist-waiting"]').text()).toContain('2 counties are on your shortlist, kept in this browser only')
  })
})
