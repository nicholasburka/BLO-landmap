import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'

/**
 * Selections, client half (PP-A1).
 *
 * The network and the session are faked; the current set (`useCurrentSet`),
 * the shortlist (`compare.ts`) and everything between them are real, because
 * what is on trial is which of the two homes a place goes to and that neither
 * ever loses one.
 */

const { userRef, settled, hooks, internalFetch } = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    userRef: ref<{ username: string; role: string } | null>(null),
    settled: ref(true),
    hooks: [] as (() => void)[],
    internalFetch: vi.fn(),
  }
})
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: userRef, internalAuthSettled: settled, internalAuthReady: Promise.resolve() }),
  registerLogoutHook: (hook: () => void) => hooks.push(hook),
}))
vi.mock('@/lib/apiBase', () => ({ API_URL: 'http://api.test', internalFetch }))

import { MAX_COMPARE_COUNTIES, SHORTLIST_KEY, clearShortlist, shortlist } from '@/lib/compare'
import { resetCurrentSetForTests, useCurrentSet } from '@/composables/useCurrentSet'
import { forkWorkingSet, type WorkingSetRow } from '@/lib/workingSets'
import {
  addPlace,
  adoptScratch,
  deleteSelection,
  isPlaced,
  loadPlaces,
  patchSelection,
  places,
  placesCount,
  placesError,
  placesLabel,
  placesReady,
  placesSet,
  removePlace,
  resetPlacesForTests,
  saveSelection,
  selectionOf,
} from '@/lib/selections'

const SHELBY = '47157'
const DESOTO = '28033'
const TUNICA = '28143'

// --- A small server ----------------------------------------------------------

const held = ref<Record<string, string[]>>({})
let current: string | null
let calls: { method: string; path: string; body?: any }[]
/** When set, the next selection write answers this instead. */
let refusal: { status: number; error?: string } | null
/** When set, selection writes wait on it. */
let gate: Promise<void> | null

const row = (slug: string, name: string, status = 'draft') => ({
  slug,
  name,
  status,
  datasets: [],
  layers: [],
  sites: null,
})
let rows: ReturnType<typeof row>[]

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const selection = (list: string[], name = 'Places') => ({ id: 'places', name, places: list, live: false, savedAt: 'now' })
const writesSent = () => calls.filter(c => c.path.includes('/selections/'))

async function server(path: string, init: RequestInit = {}): Promise<Response> {
  const method = init.method ?? 'GET'
  const body = init.body ? JSON.parse(String(init.body)) : undefined
  calls.push({ method, path, ...(body ? { body } : {}) })
  if (path === '/api/profile/prefs') {
    if (method === 'PUT') current = body.currentSet
    return json(200, { prefs: { currentSet: current } })
  }
  if (path === '/api/working-sets') return json(200, { sets: rows })
  const [, slug = '', id] = /^\/api\/working-sets\/([^/]+)(?:\/selections\/(.+))?$/.exec(path) ?? []
  if (!id) {
    const list = held.value[slug]
    return json(200, { ...row(slug, slug), ...(list ? { selections: [selection(list)] } : {}) })
  }
  if (gate) await gate
  if (refusal) {
    const { status, error } = refusal
    refusal = null
    return error ? json(status, { error }) : new Response('<html>', { status })
  }
  if (method === 'DELETE') {
    delete held.value[slug]
    return json(200, { slug, removed: id })
  }
  const before = held.value[slug] ?? []
  const next =
    method === 'PUT'
      ? (body.places ?? before)
      : [...new Set([...before.filter(p => !body.remove?.includes(p)), ...(body.add ?? [])])]
  held.value[slug] = next
  return json(200, { slug, selection: selection(next, body.name) })
}

function logIn(set: string | null = 'memphis') {
  userRef.value = { username: 'maria', role: 'internal' }
  current = set
}

beforeEach(async () => {
  userRef.value = null
  settled.value = true
  await flushPromises()
  resetPlacesForTests()
  resetCurrentSetForTests()
  clearShortlist()
  localStorage.clear()
  held.value = {}
  current = null
  rows = [row('memphis', 'Memphis'), row('delta', 'Delta', 'published')]
  calls = []
  refusal = null
  gate = null
  internalFetch.mockReset().mockImplementation(server)
})

describe('the API', () => {
  it('sends each call where it goes and hands back the selection', async () => {
    expect((await saveSelection('a b', 'top-5', { name: 'Top', places: [SHELBY] })).places).toEqual([SHELBY])
    await patchSelection('m', 'places', { add: [DESOTO], order: [DESOTO] })
    await deleteSelection('m', 'places')
    expect(calls).toEqual([
      { method: 'PUT', path: '/api/working-sets/a%20b/selections/top-5', body: { name: 'Top', places: [SHELBY] } },
      { method: 'PATCH', path: '/api/working-sets/m/selections/places', body: { add: [DESOTO], order: [DESOTO] } },
      { method: 'DELETE', path: '/api/working-sets/m/selections/places' },
    ])
  })

  it('throws the server’s sentence, or its own with the status', async () => {
    refusal = { status: 400, error: 'A selection holds at most 1000 places.' }
    await expect(patchSelection('m', 'places', {})).rejects.toThrow('A selection holds at most 1000 places.')
    refusal = { status: 502 }
    await expect(saveSelection('m', 'places', {})).rejects.toThrow('That selection could not be saved (502)')
  })

  it('finds a selection on a fetched set', () => {
    expect(selectionOf({ selections: [selection([SHELBY])] })?.places).toEqual([SHELBY])
    expect(selectionOf({}, 'places')).toBeNull()
    expect(selectionOf(null)).toBeNull()
  })

  it('a fork names its parent, so its places come along', async () => {
    await forkWorkingSet(row('memphis', 'Memphis') as unknown as WorkingSetRow)
    expect(calls[0]).toMatchObject({ method: 'POST', body: { selectionsFrom: 'memphis' } })
  })
})

describe('with nowhere but this device', () => {
  it('logged out: writes the shortlist and asks the server nothing', async () => {
    await loadPlaces()
    // No await: a control on screen changes on the press.
    void addPlace(SHELBY)
    expect(shortlist.value).toEqual([SHELBY])
    expect(isPlaced(SHELBY)).toBe(true)
    expect(placesCount.value).toBe(1)
    expect(placesLabel()).toBe('Add to shortlist')
    expect(placesLabel(true)).toBe('On shortlist')
    void removePlace(SHELBY)
    expect(places.value).toEqual([])
    expect(calls).toEqual([])
    expect(placesReady.value).toBe(true)
  })

  it('logged in with no current set: the shortlist again', async () => {
    logIn(null)
    await addPlace(SHELBY)
    expect(shortlist.value).toEqual([SHELBY])
    expect(writesSent()).toEqual([])
  })

  it('a current set this reader cannot see is no current set', async () => {
    logIn('somebody-elses')
    await addPlace(SHELBY)
    expect(shortlist.value).toEqual([SHELBY])
  })

  it('says when the shortlist is full, and what is not a county', async () => {
    for (let i = 0; i < MAX_COMPARE_COUNTIES; i++) await addPlace(String(10001 + i))
    expect(await addPlace(SHELBY)).toMatchObject({ ok: false, error: expect.stringContaining('12 counties') })
    expect(placesError.value).toContain('12 counties')
    expect(await addPlace('Shelby')).toMatchObject({ ok: false })
  })
})

describe('with a current set', () => {
  it('reads its places once, however many controls ask', async () => {
    logIn()
    held.value = { memphis: [SHELBY] }
    expect(placesReady.value).toBe(false)
    await Promise.all([loadPlaces(), loadPlaces()])
    await loadPlaces()
    expect(places.value).toEqual([SHELBY])
    expect(placesReady.value).toBe(true)
    expect(placesLabel()).toBe('Add to Places in Memphis')
    expect(placesLabel(true)).toBe('In Places in Memphis')
    expect(calls.map(c => c.path).sort()).toEqual([
      '/api/profile/prefs',
      '/api/working-sets',
      '/api/working-sets/memphis',
    ])
  })

  it('adds and removes at once, and leaves the shortlist alone', async () => {
    logIn()
    held.value = { memphis: [SHELBY] }
    await loadPlaces()
    const adding = addPlace(DESOTO)
    expect(places.value).toEqual([SHELBY, DESOTO])
    expect(await adding).toEqual({ ok: true })
    const removing = removePlace(SHELBY)
    expect(places.value).toEqual([DESOTO])
    await removing
    expect(held.value.memphis).toEqual([DESOTO])
    expect(writesSent().map(c => c.body)).toEqual([{ add: [DESOTO] }, { remove: [SHELBY] }])
    expect(shortlist.value).toEqual([])
  })

  it('works out the set for itself when nothing has loaded', async () => {
    logIn()
    expect(await addPlace(SHELBY)).toEqual({ ok: true })
    expect(held.value.memphis).toEqual([SHELBY])
    expect(places.value).toEqual([SHELBY])
  })

  it('sends nothing for a county already there', async () => {
    logIn()
    held.value = { memphis: [SHELBY] }
    await loadPlaces()
    expect(await addPlace(SHELBY)).toEqual({ ok: true })
    expect(await removePlace(DESOTO)).toEqual({ ok: true })
    expect(writesSent()).toEqual([])
  })

  it('takes back only the change that failed, and says so', async () => {
    logIn()
    await loadPlaces()
    let open = () => {}
    gate = new Promise(resolve => (open = resolve))
    refusal = { status: 500 }
    const first = addPlace(SHELBY)
    const second = addPlace(DESOTO)
    expect(places.value).toEqual([SHELBY, DESOTO])
    open()
    expect(await first).toEqual({ ok: false, error: 'That could not be added to Memphis.' })
    expect(await second).toEqual({ ok: true })
    expect(places.value).toEqual([DESOTO])
    expect(placesError.value).toBe('That could not be added to Memphis.')
    await addPlace(TUNICA)
    expect(placesError.value).toBeNull()
  })

  it('sends a quick add and remove in the order they were pressed', async () => {
    logIn()
    await loadPlaces()
    await Promise.all([addPlace(SHELBY), removePlace(SHELBY), addPlace(DESOTO)])
    expect(writesSent().map(c => c.body)).toEqual([{ add: [SHELBY] }, { remove: [SHELBY] }, { add: [DESOTO] }])
    expect(places.value).toEqual([DESOTO])
  })

  it('follows a change of set, and a login that comes later', async () => {
    held.value = { memphis: [SHELBY], delta: [TUNICA] }
    await loadPlaces()
    logIn()
    await vi.waitFor(() => expect(places.value).toEqual([SHELBY]))
    await useCurrentSet().choose('delta')
    await vi.waitFor(() => expect(places.value).toEqual([TUNICA]))
    expect(placesSet.value).toEqual({ slug: 'delta', name: 'Delta' })
  })

  it('hears a write made straight through the API, for this set only', async () => {
    logIn()
    held.value = { memphis: [SHELBY] }
    await loadPlaces()
    await saveSelection('memphis', 'places', { name: 'Finalists', places: [TUNICA, SHELBY] })
    expect(places.value).toEqual([TUNICA, SHELBY])
    expect(placesLabel()).toBe('Add to Finalists in Memphis')
    await saveSelection('delta', 'places', { places: [DESOTO] })
    await saveSelection('memphis', 'top-5', { places: [DESOTO] })
    expect(places.value).toEqual([TUNICA, SHELBY])
    await deleteSelection('memphis', 'places')
    expect(places.value).toEqual([])
  })

  it('forgets everything at logout, and sends nothing still waiting', async () => {
    logIn()
    held.value = { memphis: [SHELBY] }
    await loadPlaces()
    let open = () => {}
    gate = new Promise(resolve => (open = resolve))
    const sent = addPlace(DESOTO)
    const waiting = addPlace(TUNICA)
    await flushPromises()
    userRef.value = null
    for (const hook of hooks) hook()
    expect(places.value).toEqual([])
    open()
    await sent
    expect(await waiting).toMatchObject({ ok: false })
    expect(writesSent()).toHaveLength(1)
    expect(places.value).toEqual([])
  })
})

describe('adoptScratch', () => {
  it('moves the shortlist into the set once, then empties it', async () => {
    await addPlace(SHELBY)
    await addPlace(DESOTO)
    logIn()
    held.value = { memphis: [TUNICA] }
    const [a, b] = await Promise.all([adoptScratch(), adoptScratch()])
    expect(a).toEqual({ moved: 2, setName: 'Memphis' })
    expect(b).toEqual(a)
    expect(held.value.memphis).toEqual([TUNICA, SHELBY, DESOTO])
    expect(places.value).toEqual([TUNICA, SHELBY, DESOTO])
    expect(shortlist.value).toEqual([])
    expect(localStorage.getItem(SHORTLIST_KEY)).toBeNull()
    expect(await adoptScratch()).toEqual({ moved: 0 })
    expect(writesSent()).toHaveLength(1)
  })

  it('does nothing with no set, and nothing with no shortlist', async () => {
    expect(await adoptScratch()).toEqual({ moved: 0 })
    await addPlace(SHELBY)
    expect(await adoptScratch()).toEqual({ moved: 0 })
    logIn(null)
    expect(await adoptScratch()).toEqual({ moved: 0 })
    expect(shortlist.value).toEqual([SHELBY])
  })

  it('keeps every place when the move fails', async () => {
    await addPlace(SHELBY)
    logIn()
    refusal = { status: 500 }
    expect(await adoptScratch()).toEqual({
      moved: 0,
      setName: 'Memphis',
      error: 'Your shortlist could not be moved to Memphis.',
    })
    expect(shortlist.value).toEqual([SHELBY])
    expect(JSON.parse(localStorage.getItem(SHORTLIST_KEY)!)).toEqual([SHELBY])
    expect((await adoptScratch()).moved).toBe(1)
  })

  it('keeps a county another tab added while it was moving', async () => {
    await addPlace(SHELBY)
    logIn()
    let open = () => {}
    gate = new Promise(resolve => (open = resolve))
    const moving = adoptScratch()
    await vi.waitFor(() => expect(writesSent()).toHaveLength(1))
    localStorage.setItem(SHORTLIST_KEY, JSON.stringify([SHELBY, DESOTO]))
    open()
    await moving
    expect(shortlist.value).toEqual([DESOTO])
  })
})
