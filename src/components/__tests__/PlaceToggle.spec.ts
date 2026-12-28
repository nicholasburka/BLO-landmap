import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { ref } from 'vue'

/**
 * "Mark this county" (PP-A2): the control, and each of the five places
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
import { PLACE_HOME, loadPlaces, resetPlacesForTests } from '@/lib/selections'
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
/** What the button says at rest, without what it says under the mouse. */
const rest = (w: { get: (s: string) => { text: () => string } }) => w.get('.place-toggle-rest').text()
const toggle = (props: Record<string, unknown> = {}) => mount(PlaceToggle, { global, props: { geoId: SHELBY, ...props } })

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
    expect(button.text()).toBe('Mark this county')
    expect(button.attributes('aria-label')).toBe('Mark this county in Memphis')
    expect(button.attributes('aria-pressed')).toBe('false')
    // Outlined: a fill is for what costs something to take back.
    expect(button.classes()).not.toContain('blo-act--write')
    const where = w.get('[data-testid="place-toggle-where"]')
    expect(where.text()).toBe('in Memphis')
    expect(where.attributes('href')).toBe('/sets/memphis?tab=places')

    await button.trigger('click')
    expect(rest(w)).toBe('Marked ✓')
    expect(w.get('.place-toggle-out').text()).toBe('Unmark')
    expect(button.attributes('aria-pressed')).toBe('true')
    await flushPromises()
    expect(server.held.memphis).toEqual([SHELBY])

    await button.trigger('click')
    await flushPromises()
    expect(button.text()).toBe('Mark this county')
    expect(server.held.memphis).toEqual([])
    expect(shortlist.value).toEqual([])
  })

  it('unmarks with no question, and Undo puts it back where it was, for a minute', async () => {
    server.held.memphis = [DESOTO, SHELBY, '28143']
    await logIn()
    vi.useFakeTimers()
    const w = toggle({ name: 'Shelby County, TN' })
    await w.get('button').trigger('click')
    await flushPromises()
    expect(server.held.memphis).toEqual([DESOTO, '28143'])
    expect(w.get('[data-testid="place-toggle-removed"]').text()).toContain('Unmarked Shelby County, TN')
    // The rail moving to another county does not offer it there.
    await w.setProps({ geoId: '13121' })
    expect(w.find('[data-testid="place-toggle-removed"]').exists()).toBe(false)
    await w.setProps({ geoId: SHELBY })

    await w.get('[data-testid="place-toggle-removed-undo"]').trigger('click')
    await flushPromises()
    expect(server.held.memphis).toEqual([DESOTO, SHELBY, '28143'])
    expect(w.find('[data-testid="place-toggle-removed"]').exists()).toBe(false)

    await w.get('button').trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(w.find('[data-testid="place-toggle-removed"]').exists()).toBe(false)
    vi.useRealTimers()
  })

  it('says Marked, not Unmark, until the mouse that marked it has left', async () => {
    await logIn()
    const w = toggle()
    await w.get('button').trigger('click')
    expect(w.get('button').classes()).toContain('place-toggle-btn--fresh')
    await w.get('button').trigger('mouseleave')
    expect(w.get('button').classes()).not.toContain('place-toggle-btn--fresh')
  })

  it('on a set’s own page writes to that set, and names none', async () => {
    await logIn()
    const marked = ref<string[]>([])
    const home = {
      canEdit: true,
      has: (id: string) => marked.value.includes(id),
      mark: vi.fn(async (id: string) => (marked.value = [id])),
      unmark: vi.fn(async () => (marked.value = [])),
    }
    const at = (canEdit: boolean) =>
      mount(PlaceToggle, {
        props: { geoId: SHELBY, name: 'Shelby County, TN' },
        global: { ...global, provide: { [PLACE_HOME as symbol]: { ...home, canEdit } } },
      })
    const w = at(true)
    expect(w.get('button').attributes('aria-label')).toBe('Mark Shelby County, TN')
    expect(w.find('[data-testid="place-toggle-where"]').exists()).toBe(false)
    // A reader who may not change it is offered nothing, and still told.
    expect(at(false).text()).toBe('')
    await w.get('button').trigger('click')
    expect(home.mark).toHaveBeenCalledWith(SHELBY)
    expect(rest(w)).toBe('Marked ✓')
    expect(at(false).text()).toBe('Marked ✓')
    expect(at(false).find('button').exists()).toBe(false)
    await w.get('button').trigger('click')
    expect(home.unmark).toHaveBeenCalledWith(SHELBY, 'Shelby County, TN')
    expect(server.held.memphis).toBeUndefined()
  })

  it('says why a press failed, goes back to the truth, and forgets it on the next county', async () => {
    await logIn()
    const w = toggle()
    server.failNext = true
    await w.get('button').trigger('click')
    await flushPromises()
    expect(w.get('button').attributes('aria-pressed')).toBe('false')
    expect(w.get('[role="alert"]').text()).toBe('That could not be marked in Memphis.')

    await w.setProps({ geoId: DESOTO })
    expect(w.find('[role="alert"]').exists()).toBe(false)
  })

  it('names no list until it knows which one it is', async () => {
    userRef.value = { username: 'maria', role: 'internal' }
    server.current = 'memphis'
    const w = toggle()
    expect(w.get('button').text()).toBe('Mark this county')
    expect(w.find('[data-testid="place-toggle-where"]').exists()).toBe(false)
    // Pressing it already works: the store finds the set first.
    await w.get('button').trigger('click')
    await vi.waitFor(() => expect(rest(w)).toBe('Marked ✓'))
    expect(server.held.memphis).toEqual([SHELBY])
    expect(shortlist.value).toEqual([])
  })

  it('with no current set is the shortlist, full at twelve and still able to take one out', async () => {
    await logIn(null)
    const w = toggle()
    expect(w.get('button').text()).toBe('Add to shortlist')
    expect(w.get('button').classes()).not.toContain('blo-act--write')
    // It is easy to take for the team's, so it says whose it is: in a line
    // where there is room, and on hover where there is not.
    expect(w.get('[data-testid="place-toggle-hint"]').text()).toBe('Kept in this browser only.')
    const small = toggle({ compact: true, name: 'Shelby County, TN' })
    expect(small.find('[data-testid="place-toggle-hint"]').exists()).toBe(false)
    expect(small.get('button').attributes('title')).toBe(
      'Add to shortlist: Shelby County, TN. Kept in this browser only.',
    )
    await w.get('button').trigger('click')
    expect(rest(w)).toBe('On shortlist')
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
    expect(w.get('button').text()).toBe('Mark')
    expect(w.get('button').attributes('aria-label')).toBe('Mark Shelby County, TN in Memphis')
    await w.get('button').trigger('click')
    expect(rest(w)).toBe('Marked ✓')
    expect(w.get('button').attributes('aria-label')).toBe('Marked in Memphis: Shelby County, TN. Press to unmark')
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

  it('the layer’s table names the set over the column, and the set’s own does not', async () => {
    await logIn()
    expect(layerTable().get('[data-testid="county-place-head"]').text()).toBe('Marked in Memphis')
    expect(setTable().get('[data-testid="county-place-head"]').text()).toBe('Marked')
  })

  it('pressing it in a set’s row does not open the row, and neither control is inside the other', async () => {
    await logIn()
    const w = setTable()
    const button = w.findAll('[data-testid="county-place"]')[1]
    await button.trigger('click')
    await flushPromises()
    expect(server.held.memphis).toEqual([SHELBY])
    expect(button.element.parentElement!.closest('button, [role="button"], [tabindex]')).toBeNull()
    expect(w.findComponent(SetCountyDrawer).exists()).toBe(false)
  })

  it('the modal’s link counts the set’s places, and says when a comparison holds fewer', async () => {
    server.held.memphis = Array.from({ length: 40 }, (_, i) => String(20000 + i))
    await logIn()
    expect(modal().get('[data-testid="modal-compare-link"]').text()).toBe('Compare 12 of 40 marked places, not including this one →')
  })
})

describe('the mark in a table', () => {
  it('says "Mark", with a flag for a narrow window, and never a plus', async () => {
    await logIn()
    const w = toggle({ icon: true, name: 'Shelby County, TN' })
    const button = w.get('button')
    expect(button.text()).toBe('Mark')
    expect(button.text()).not.toContain('+')
    expect(button.find('.place-toggle-mark').exists()).toBe(true)
    expect(button.attributes('aria-label')).toBe('Mark Shelby County, TN in Memphis')
  })
})
