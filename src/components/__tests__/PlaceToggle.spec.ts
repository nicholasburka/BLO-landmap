import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'

/**
 * "Add to Places in <set>" (PP-A2): the control, and each of the five places
 * it sits. The session and the network are faked; the store is real, because
 * a control that says one thing while the store holds another is the bug.
 */
const { userRef, settled, internalFetch } = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    userRef: ref<{ username: string; role: string } | null>(null),
    settled: ref(true),
    internalFetch: vi.fn(),
  }
})
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: userRef, internalAuthSettled: settled, internalAuthReady: Promise.resolve() }),
  registerLogoutHook: vi.fn(),
}))
vi.mock('@/lib/apiBase', () => ({ API_URL: 'http://api.test', internalFetch }))

import { MAX_COMPARE_COUNTIES, clearShortlist, shortlist } from '@/lib/compare'
import { LAYER_REGISTRY } from '@/config/layerRegistry'
import { resetCurrentSetForTests } from '@/composables/useCurrentSet'
import { loadPlaces, resetPlacesForTests } from '@/lib/selections'
import { placesServer } from '@/testing/placesServer'
import PlaceToggle from '../PlaceToggle.vue'
import CountyModal from '../CountyModal.vue'
import CountyRail from '../CountyRail.vue'
import CountyTable from '../CountyTable.vue'
import SetCountyDrawer from '../SetCountyDrawer.vue'
import SetCountyTable from '../SetCountyTable.vue'

const SHELBY = '47157'
const DESOTO = '28033'

let server: ReturnType<typeof placesServer>

async function logIn(current: string | null = 'memphis') {
  userRef.value = { username: 'maria', role: 'internal' }
  server.current = current
  await loadPlaces()
}

const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
})
const global = { plugins: [router] }
const toggle = (props: Record<string, unknown> = {}) => mount(PlaceToggle, { props: { geoId: SHELBY, ...props } })

beforeEach(async () => {
  userRef.value = null
  await flushPromises()
  resetPlacesForTests()
  resetCurrentSetForTests()
  clearShortlist()
  localStorage.clear()
  server = placesServer()
  internalFetch.mockReset().mockImplementation(server.serve)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('PlaceToggle', () => {
  it('is nothing at all to a logged-out reader', () => {
    expect(toggle().html()).toBe('<!--v-if-->')
  })

  it('adds to the current set and takes out again, saying which set', async () => {
    await logIn()
    const w = toggle()
    const button = w.get('button')
    expect(button.text()).toBe('Add to Places in Memphis')
    expect(button.attributes('aria-pressed')).toBe('false')
    expect(button.classes()).toContain('blo-act--write')

    await button.trigger('click')
    expect(button.text()).toBe('In Places in Memphis')
    expect(button.attributes('aria-pressed')).toBe('true')
    await flushPromises()
    expect(server.held.memphis).toEqual([SHELBY])

    await button.trigger('click')
    await flushPromises()
    expect(button.text()).toBe('Add to Places in Memphis')
    expect(server.held.memphis).toEqual([])
    expect(shortlist.value).toEqual([])
  })

  it('says why a press failed, goes back to the truth, and forgets it on the next county', async () => {
    await logIn()
    const w = toggle()
    server.failNext = true
    await w.get('button').trigger('click')
    await flushPromises()
    expect(w.get('button').attributes('aria-pressed')).toBe('false')
    expect(w.get('[role="alert"]').text()).toBe('That could not be added to Memphis.')

    await w.setProps({ geoId: DESOTO })
    expect(w.find('[role="alert"]').exists()).toBe(false)
  })

  it('names no list until it knows which one it is', async () => {
    userRef.value = { username: 'maria', role: 'internal' }
    server.current = 'memphis'
    const w = toggle()
    expect(w.get('button').text()).toBe('Add')
    // Pressing it already works: the store finds the set first.
    await w.get('button').trigger('click')
    await vi.waitFor(() => expect(w.get('button').text()).toBe('In Places in Memphis'))
    expect(server.held.memphis).toEqual([SHELBY])
    expect(shortlist.value).toEqual([])
  })

  it('with no current set is the shortlist, full at twelve and still able to take one out', async () => {
    await logIn(null)
    const w = toggle()
    expect(w.get('button').text()).toBe('Add to shortlist')
    expect(w.get('button').classes()).not.toContain('blo-act--write')
    await w.get('button').trigger('click')
    expect(w.get('button').text()).toBe('On shortlist')
    expect(shortlist.value).toEqual([SHELBY])

    shortlist.value = [SHELBY, ...Array.from({ length: MAX_COMPARE_COUNTIES - 1 }, (_, i) => String(20000 + i))]
    const other = toggle({ geoId: DESOTO })
    expect(other.get('button').text()).toBe('Shortlist full')
    expect(other.get('button').attributes('disabled')).toBeDefined()
    expect(w.get('button').attributes('disabled')).toBeUndefined()
  })

  it('in a row is one word, with the whole sentence as its name', async () => {
    await logIn()
    const w = toggle({ compact: true, name: 'Shelby County, TN' })
    expect(w.get('button').text()).toBe('Add')
    expect(w.get('button').attributes('aria-label')).toBe('Add to Places in Memphis: Shelby County, TN')
    await w.get('button').trigger('click')
    expect(w.get('button').text()).toBe('In ✓')
    expect(w.get('button').attributes('aria-label')).toBe('In Places in Memphis: Shelby County, TN')
  })
})

describe('where it sits', () => {
  const rail = () =>
    mount(CountyRail, {
      global,
      props: {
        visible: true,
        mode: 'inspect',
        countyName: 'Shelby County',
        stateName: 'Tennessee',
        score: null,
        stats: [],
        currentGeoId: SHELBY,
      },
    })
  const drawer = () =>
    mount(SetCountyDrawer, {
      global,
      props: {
        geoId: SHELBY,
        name: 'Shelby County, TN',
        stateName: 'Tennessee',
        cells: [],
        index: 0,
        total: 1,
        sortLabel: 'name',
        placeHref: '/place',
      },
    })
  const modal = () =>
    mount(CountyModal, { global, props: { show: true, countyId: SHELBY, countyName: 'Shelby County' } })
  const setTable = () =>
    mount(SetCountyTable, {
      global,
      props: {
        layers: [{ id: 'x', name: 'X' }],
        columns: [],
        valuesFor: () => ({ values: { [SHELBY]: 2, [DESOTO]: 1 } }),
        universe: [SHELBY, DESOTO],
      },
    })
  const layerTable = () =>
    mount(CountyTable, {
      global,
      props: {
        layer: LAYER_REGISTRY.median_home_value,
        loading: false,
        rows: [{ geoId: SHELBY, county: 'Shelby County', state: 'Tennessee', value: 1, display: '$1' }],
      },
    })

  it.each([
    ['the rail', rail],
    ['the drawer', drawer],
    ['the modal', modal],
    ['the set table', setTable],
    ['the layer table', layerTable],
  ])('%s shows it to a logged-in reader only', async (_, make) => {
    const w = make()
    expect(w.find('.place-toggle').exists()).toBe(false)
    expect(w.find('[data-testid="county-place-head"]').exists()).toBe(false)
    await logIn()
    expect(w.find('.place-toggle').exists()).toBe(true)
  })

  it('both tables name the set over the column', async () => {
    await logIn()
    for (const w of [setTable(), layerTable()]) {
      expect(w.get('[data-testid="county-place-head"]').text()).toBe('Places in Memphis')
    }
  })

  it('pressing it in a set’s row, by mouse or key, does not open the row', async () => {
    await logIn()
    const w = setTable()
    const button = w.findAll('[data-testid="county-place"]')[1]
    await button.trigger('click')
    await flushPromises()
    expect(server.held.memphis).toEqual([SHELBY])
    for (const key of ['Enter', ' ']) {
      const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      button.element.dispatchEvent(press)
      // The row prevents these, which would stop the button being pressed.
      expect(press.defaultPrevented).toBe(false)
    }
    await flushPromises()
    expect(w.findComponent(SetCountyDrawer).exists()).toBe(false)
  })

  it('the modal’s link counts the set’s places, and says when a comparison holds fewer', async () => {
    server.held.memphis = Array.from({ length: 40 }, (_, i) => String(20000 + i))
    await logIn()
    expect(modal().get('[data-testid="modal-compare-link"]').text()).toBe('Compare 12 of 40 counties →')
  })
})
