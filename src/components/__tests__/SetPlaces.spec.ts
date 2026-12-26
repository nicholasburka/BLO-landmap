import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterLinkStub, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, ref } from 'vue'

/**
 * The Marked places tab (PP-A4), over the state the page keeps for it.
 *
 * The real `useSetPlaces` and the real API client are under it; only the
 * network and the session are faked, because what is on trial is what is sent,
 * in what order, and what is on screen when the answer is no.
 */
const { internalFetch, userRef, currentSetMock } = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    internalFetch: vi.fn(),
    userRef: ref<{ username: string; role: string } | null>(null),
    currentSetMock: { current: ref<any>(null) },
  }
})
vi.mock('@/lib/apiBase', () => ({ API_URL: 'http://api.test', internalFetch }))
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: userRef, internalAuthSettled: ref(true), internalAuthReady: Promise.resolve() }),
  registerLogoutHook: () => {},
}))
vi.mock('@/composables/useCurrentSet', () => ({
  useCurrentSet: () => ({
    current: currentSetMock.current,
    ready: ref(true),
    currentSlug: computed(() => currentSetMock.current.value?.slug ?? null),
    sets: ref([{}]),
    load: async () => {},
  }),
}))

import SetPlaces from '../SetPlaces.vue'
import { useSetPlaces } from '@/composables/useSetPlaces'
import { setCountyData } from '@/lib/countyLookup'
import { addPlace, loadPlaces, resetPlacesForTests, type Selection } from '@/lib/selections'

const SHELBY = '47157'
const DESOTO = '28033'
const TUNICA = '28143'

const county = (geoId: string, baseName: string, stateName: string, stateAbbr: string) => ({
  geoId, name: `${baseName} County`, baseName, stateName, stateAbbr,
})

function selection(over: Partial<Selection> = {}): Selection {
  return { id: 'places', name: 'Places', places: [SHELBY, DESOTO, TUNICA], live: false, savedAt: '', ...over }
}

/** A server with one set on it, and a refusal to give when told to. */
let stored: Selection
let refusal: string | null
let sent: { method: string; path: string; body: any }[]

const answer = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => body })

beforeEach(() => {
  setCountyData([
    county(SHELBY, 'Shelby', 'Tennessee', 'TN'),
    county(DESOTO, 'DeSoto', 'Mississippi', 'MS'),
    county(TUNICA, 'Tunica', 'Mississippi', 'MS'),
  ])
  resetPlacesForTests()
  userRef.value = null
  currentSetMock.current.value = null
  localStorage.clear()
  stored = selection()
  refusal = null
  sent = []
  internalFetch.mockReset()
  internalFetch.mockImplementation(async (path: string, init: any = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined
    if (!init.method) return answer({ slug: 'memphis', selections: [stored] })
    sent.push({ method: init.method, path, body })
    if (refusal) return answer({ error: refusal }, false)
    const kept = new Set(stored.places.filter(p => !body.remove?.includes(p)))
    for (const p of body.add ?? []) kept.add(p)
    const first = (body.order ?? []).filter((p: string) => kept.has(p))
    stored = { ...stored, name: body.name ?? stored.name, places: [...new Set<string>([...first, ...kept])] }
    return answer({ slug: 'memphis', selection: stored })
  })
})
afterEach(() => {
  vi.useRealTimers()
})

const values = new Map([[SHELBY, { geoId: SHELBY, county: '', state: '', value: 71.2, display: '71.2' }]])

function mountPlaces(over: { selections?: Selection[]; canEdit?: boolean; hasMap?: boolean } = {}): VueWrapper<any> {
  const set = ref({ slug: 'memphis', selections: over.selections ?? [stored] })
  const Host = defineComponent({
    setup() {
      const held = useSetPlaces(set)
      return () =>
        h(SetPlaces, {
          setSlug: 'memphis',
          name: held.name.value,
          places: held.places.value,
          others: held.others.value,
          error: held.error.value,
          canEdit: over.canEdit ?? true,
          access: 'Everyone on the team can see and change these.',
          compareHref: `/compare?counties=${held.places.value.join(',')}`,
          hasMap: over.hasMap ?? true,
          removed: held.removed.value,
          only: false,
          index: { label: 'Readiness', values },
          layers: [{ id: 'flood', name: 'Flood risk' }],
          valuesFor: () => ({ values: { [SHELBY]: 3 } }),
          columns: [{ id: 'derived:readiness', name: 'Readiness', values }],
          change: held.change,
          rename: held.rename,
          unmark: held.unmark,
          undo: held.undo,
        })
    },
  })
  return mount(Host, { attachTo: document.body, global: { stubs: { RouterLink: RouterLinkStub } } })
}

const names = (w: VueWrapper<any>) => w.findAll('.p-county').map(n => n.text())
const button = (w: VueWrapper<any>, label: string) => w.get(`button[aria-label="${label}"]`)

describe('the list', () => {
  it('ranks the counties by name, each with the index value', async () => {
    const w = mountPlaces()
    await flushPromises()
    expect(names(w)).toEqual(['Shelby County, TN', 'DeSoto County, MS', 'Tunica County, MS'])
    expect(w.findAll('[data-testid="place-rank"]').map(r => r.text())).toEqual(['1', '2', '3'])
    const index = w.findAll('[data-testid="place-index"]').map(r => r.text())
    expect(index[0]).toContain('71.2')
    expect(index[1]).toContain('—')
    expect(w.get('ol').attributes('aria-label')).toBe('Marked places')
  })

  it('opens a county in place, with the set’s numbers, and walks the list', async () => {
    const w = mountPlaces()
    await flushPromises()
    await button(w, 'Open Shelby County, TN').trigger('click')
    expect(w.get('[data-testid="set-county-cell-flood"]').text()).toBe('3')
    expect(w.get('[data-testid="set-county-drawer-position"]').text()).toContain('row 1 of 3')
    await w.get('[data-testid="set-county-next"]').trigger('click')
    expect(w.get('[data-testid="set-county-drawer-name"]').text()).toBe('DeSoto County, MS')
  })

  it('asks for the map on one county', async () => {
    const w = mountPlaces()
    await flushPromises()
    await button(w, 'Show DeSoto County, MS on map').trigger('click')
    expect(w.findComponent(SetPlaces).emitted('show-on-map')).toEqual([[DESOTO]])
  })

  it('names the set’s other selections and offers nothing on them', async () => {
    const w = mountPlaces({ selections: [stored, selection({ id: 'b', name: 'Runners-up', places: [TUNICA] })] })
    await flushPromises()
    expect(w.get('[data-testid="places-other"]').text()).toBe('Runners-up — 1 county')
    expect(w.find('[data-testid="places-others"] button').exists()).toBe(false)
  })

  it('offers a reader who may not edit nothing to press but the reading', async () => {
    const w = mountPlaces({ canEdit: false })
    await flushPromises()
    for (const id of ['places-rename', 'place-up', 'place-down', 'place-remove']) {
      expect(w.find(`[data-testid="${id}"]`).exists()).toBe(false)
    }
    expect(w.findAll('[data-testid="place-show-on-map"]')).toHaveLength(3)
  })
})

describe('changing it', () => {
  it('moves at once, sends the order to this set, and keeps the keyboard on the row', async () => {
    const w = mountPlaces()
    await flushPromises()
    const up = button(w, 'Move Tunica County, MS up')
    ;(up.element as HTMLElement).focus()
    await up.trigger('click')
    expect(names(w)).toEqual(['Shelby County, TN', 'Tunica County, MS', 'DeSoto County, MS'])
    await flushPromises()
    expect(sent).toEqual([
      {
        method: 'PATCH',
        path: '/api/working-sets/memphis/selections/places',
        body: { order: [SHELBY, TUNICA, DESOTO] },
      },
    ])
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Tunica County, MS up')
    expect(w.get('[data-testid="places-feedback"]').text()).toBe('Moved Tunica County, MS to 2 of 3.')

    await button(w, 'Move Tunica County, MS up').trigger('click')
    await flushPromises()
    // At the top its Up is spent, so the focus goes to the one that is not.
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Tunica County, MS down')
  })

  it('sends two quick moves in the order they were made', async () => {
    const w = mountPlaces()
    await flushPromises()
    await button(w, 'Move Tunica County, MS up').trigger('click')
    await button(w, 'Move Tunica County, MS up').trigger('click')
    await flushPromises()
    expect(sent.map(s => s.body.order)).toEqual([[SHELBY, TUNICA, DESOTO], [TUNICA, SHELBY, DESOTO]])
    expect(names(w)[0]).toBe('Tunica County, MS')
  })

  it('puts a refused move back and says the server’s sentence', async () => {
    refusal = 'This set is being changed by somebody else.'
    const w = mountPlaces()
    await flushPromises()
    await button(w, 'Move Shelby County, TN down').trigger('click')
    expect(names(w)[0]).toBe('DeSoto County, MS')
    await flushPromises()
    expect(names(w)[0]).toBe('Shelby County, TN')
    expect(w.get('[data-testid="places-error"]').text()).toBe(refusal)
    expect(w.find('[data-testid="places-feedback"]').exists()).toBe(false)
  })

  it('unmarks at once, and Undo puts it back where it was with the keyboard on it', async () => {
    const w = mountPlaces()
    await flushPromises()
    const unmark = button(w, 'Unmark DeSoto County, MS')
    ;(unmark.element as HTMLElement).focus()
    await unmark.trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="places-removed"]').text()).toContain('Unmarked DeSoto County, MS')
    expect(document.activeElement?.getAttribute('data-testid')).toBe('places-removed-undo')
    expect(sent[0].body).toEqual({ remove: [DESOTO] })
    expect(names(w)).toEqual(['Shelby County, TN', 'Tunica County, MS'])

    await w.get('[data-testid="places-removed-undo"]').trigger('click')
    await flushPromises()
    expect(sent[1].body).toEqual({ add: [DESOTO], order: [SHELBY, DESOTO, TUNICA] })
    expect(names(w)).toEqual(['Shelby County, TN', 'DeSoto County, MS', 'Tunica County, MS'])
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Unmark DeSoto County, MS')
  })

  it('undoes two in turn, each to its own place', async () => {
    const w = mountPlaces()
    await flushPromises()
    for (const name of ['Shelby County, TN', 'DeSoto County, MS']) {
      await button(w, `Unmark ${name}`).trigger('click')
      await flushPromises()
    }
    expect(names(w)).toEqual(['Tunica County, MS'])
    for (const _ of [1, 2]) {
      await w.get('[data-testid="places-removed-undo"]').trigger('click')
      await flushPromises()
    }
    expect(names(w)).toEqual(['Shelby County, TN', 'DeSoto County, MS', 'Tunica County, MS'])
    expect(w.find('[data-testid="places-removed"]').exists()).toBe(false)
  })

  it('still offers an Undo that was refused', async () => {
    const w = mountPlaces()
    await flushPromises()
    await button(w, 'Unmark DeSoto County, MS').trigger('click')
    await flushPromises()
    refusal = 'Not now.'
    await w.get('[data-testid="places-removed-undo"]').trigger('click')
    await flushPromises()
    expect(names(w)).toHaveLength(2)
    expect(w.get('[data-testid="places-error"]').text()).toBe('Not now.')
    expect(w.find('[data-testid="places-removed-undo"]').exists()).toBe(true)
  })

  it('lets the Undo go after a minute', async () => {
    const w = mountPlaces()
    await flushPromises()
    vi.useFakeTimers()
    await w.findAll('[data-testid="place-remove"]')[0].trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="places-removed-undo"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(w.find('[data-testid="places-removed"]').exists()).toBe(false)
  })

  it('renames in place, and a refused name comes back open on what was typed', async () => {
    // Hidden while this is the only list: there is nothing to tell it from.
    const alone = mountPlaces()
    await flushPromises()
    expect(alone.find('[data-testid="places-rename"]').exists()).toBe(false)

    const w = mountPlaces({ selections: [stored, { ...selection(), id: 'other', name: 'Runners-up' }] })
    await flushPromises()
    await w.get('[data-testid="places-rename"]').trigger('click')
    await w.get('[data-testid="places-name-input"]').setValue('Finalists')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(sent[0]).toMatchObject({ method: 'PUT', body: { name: 'Finalists' } })
    expect(sent[0].body).not.toHaveProperty('places')
    expect(w.get('[data-testid="places-name"]').text()).toBe('Finalists')

    refusal = 'A selection needs a name.'
    await w.get('[data-testid="places-rename"]').trigger('click')
    await w.get('[data-testid="places-name-input"]').setValue('Other')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect((w.get('[data-testid="places-name-input"]').element as HTMLInputElement).value).toBe('Other')
    expect(w.get('[data-testid="places-error"]').text()).toBe(refusal)
    await w.get('[data-testid="places-name-cancel"]').trigger('click')
    expect(w.get('[data-testid="places-name"]').text()).toBe('Finalists')
  })
})

describe('empty, and in step with the rest of the app', () => {
  it('says what marking is for, and goes to where it is done', async () => {
    const w = mountPlaces({ selections: [] })
    await flushPromises()
    expect(w.get('[data-testid="places-empty"]').text()).toContain('Mark the counties you want to keep an eye on')
    await w.get('[data-testid="places-go-counties"]').trigger('click')
    await w.get('[data-testid="places-go-map"]').trigger('click')
    expect(w.findComponent(SetPlaces).emitted('go')).toEqual([['counties'], ['map']])
  })

  it('does not send a phone to a map it cannot draw, nor a reader to a control they lack', async () => {
    const phone = mountPlaces({ selections: [], hasMap: false })
    expect(phone.find('[data-testid="places-go-map"]').exists()).toBe(false)
    const reader = mountPlaces({ selections: [], canEdit: false })
    expect(reader.get('[data-testid="places-empty"]').text()).toBe('No county is marked in this set.')
  })

  it('calls a selection stored under the old default name by the new one', () => {
    const w = mountPlaces({ selections: [selection({ name: 'Places' })] })
    expect(w.get('[data-testid="places-name"]').text()).toBe('Marked places')
  })

  it('shows a county added elsewhere when this is the current set', async () => {
    userRef.value = { username: 'maria', role: 'internal' }
    currentSetMock.current.value = { slug: 'memphis', name: 'Memphis', status: 'published' }
    stored = selection({ places: [SHELBY] })
    const w = mountPlaces()
    await loadPlaces()
    await addPlace(TUNICA)
    await flushPromises()
    expect(names(w)).toEqual(['Shelby County, TN', 'Tunica County, MS'])
  })
})
