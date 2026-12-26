import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

/**
 * "Save as an index", from the map (DP-D2 / review move 4).
 *
 * A reader can weigh three layers against each other on the public map and
 * watch the ranking re-rank live, and then has nothing to keep it with. The
 * route that keeps one has existed since P9-6a; what was missing was the verb
 * where the weights are. So these tests pin the four things that make it the
 * same object the set page writes: the gate (two or more scored layers), the
 * set it names, the TERMS — which must be the map's live weights and
 * directions and not a form's idea of them — and the sentence it answers
 * with, "Draw it" included.
 *
 * Only the two routes are faked. The map is a real `useMapState()` and the
 * current set is the real `useCurrentSet`, so "what is scored on this map"
 * cannot drift between this control and the legend it sits under.
 */

vi.mock('@/lib/apiBase', () => ({
  internalFetch: vi.fn(),
  setInternalCsrfToken: vi.fn(),
  API_URL: '',
}))

vi.mock('@/lib/workingSets', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/workingSets')>()),
  fetchProfilePrefs: vi.fn(),
  fetchWorkingSetRows: vi.fn(),
  setCurrentSet: vi.fn(),
  updateWorkingSet: vi.fn(),
  createWorkingSet: vi.fn(),
  runComposite: vi.fn(),
}))

const userRef = ref<{ username: string; role: 'admin' | 'internal' } | null>({
  username: 'maria',
  role: 'internal',
})
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: userRef }),
  registerLogoutHook: vi.fn(),
}))

import {
  createWorkingSet,
  fetchProfilePrefs,
  fetchWorkingSetRows,
  runComposite,
  setCurrentSet,
  updateWorkingSet,
  type CompositeRun,
  type WorkingSetRow,
} from '@/lib/workingSets'
import { internalFetch } from '@/lib/apiBase'
import { resetCurrentSetForTests, useCurrentSet } from '@/composables/useCurrentSet'
import { useMapState, type MapState } from '@/composables/useMapState'
import { registerInternalLayers, unregisterInternalLayers, type InternalLayerManifestEntry } from '@/lib/internalLayers'
import SaveAsIndexControl from '../SaveAsIndexControl.vue'

const mockedPrefs = vi.mocked(fetchProfilePrefs)
const mockedRows = vi.mocked(fetchWorkingSetRows)
const mockedChoose = vi.mocked(setCurrentSet)
const mockedUpdate = vi.mocked(updateWorkingSet)
const mockedCreate = vi.mocked(createWorkingSet)
const mockedComposite = vi.mocked(runComposite)

function row(over: Partial<WorkingSetRow> = {}): WorkingSetRow {
  return {
    slug: 'infrastructure-access',
    name: 'Infrastructure access',
    purpose: '',
    description: '',
    datasets: [],
    layers: [],
    sites: null,
    derivedCount: 0,
    savedBy: 'maria',
    savedAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    views: [],
    status: 'draft',
    owner: 'maria',
    ...over,
  } as WorkingSetRow
}

function run(over: Partial<CompositeRun> = {}): CompositeRun {
  return {
    set: 'infrastructure-access',
    column: 'broadband-hospitals-and-water',
    label: 'Broadband, hospitals and water',
    terms: [],
    scales: [],
    missing: 'penalise',
    reused: false,
    served: 'computed',
    freshness: 'fresh',
    staleNote: '',
    counties: 3142,
    complete: 3100,
    partial: 42,
    layerId: 'internal-infrastructure-access~broadband-hospitals-and-water',
    method: 'weighted',
    computedAt: '2026-12-11T00:00:00.000Z',
    ...over,
  } as CompositeRun
}

/** Three held county layers, so the map has something to weigh. Nothing
 *  internal is written into the component itself (the bundle-leak gate
 *  forbids it), so every name here arrives the way the app's do: off a
 *  manifest the map was handed. */
const MANIFEST: InternalLayerManifestEntry[] = [
  {
    id: 'internal-broadband',
    slug: 'broadband',
    name: 'Broadband',
    geometry: 'county',
    dataType: 'percentage',
    unit: '%',
    direction: 'higher_better',
    range: { min: 0, max: 100 },
    description: '',
    source: 'FCC',
    year: 2026,
    file: null,
    color: null,
    popupFields: [],
    bbox: null,
    updatedAt: null,
    topic: 'network',
  },
  {
    id: 'internal-hospitals',
    slug: 'hospitals',
    name: 'Hospitals',
    geometry: 'county',
    dataType: 'count',
    unit: '',
    direction: 'higher_better',
    range: { min: 0, max: 40 },
    description: '',
    source: 'HIFLD',
    year: 2026,
    file: null,
    color: null,
    popupFields: [],
    bbox: null,
    updatedAt: null,
    topic: 'health',
  },
  {
    id: 'internal-water',
    slug: 'water',
    name: 'Water violations',
    geometry: 'county',
    dataType: 'count',
    unit: '',
    direction: 'lower_better',
    range: { min: 0, max: 60 },
    description: '',
    source: 'EPA',
    year: 2026,
    file: null,
    color: null,
    popupFields: [],
    bbox: null,
    updatedAt: null,
    topic: 'water',
  },
]

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', component: { template: '<div />' } },
    { path: '/sets/:slug', component: { template: '<div />' } },
  ],
})

let state: MapState

beforeEach(async () => {
  vi.clearAllMocks()
  resetCurrentSetForTests()
  unregisterInternalLayers()
  userRef.value = { username: 'maria', role: 'internal' }
  mockedPrefs.mockResolvedValue({ currentSet: 'infrastructure-access' })
  mockedRows.mockResolvedValue([row()])
  mockedChoose.mockResolvedValue('saved')
  mockedUpdate.mockResolvedValue(row())
  mockedComposite.mockResolvedValue(run())
  state = useMapState()
  state.layers.internalDefinitions.value = registerInternalLayers(MANIFEST, state.instanceId)
  await router.push('/')
  await router.isReady()
})

/**
 * Weigh these layers on the map, the way a reader does it: the row's own
 * checkbox and then its slider.
 *
 * Through `toggleInternalLayer` rather than by assigning the selection, so
 * the first press clears the precomputed index exactly as it does in the app
 * — a map with a weighting on it is not also drawing the default index, and a
 * test that assigned the array would be saving a set the app never makes.
 */
function weigh(terms: { id: string; weight?: number; direction?: string }[]): void {
  for (const term of terms) {
    state.toggleInternalLayer(term.id)
    if (term.weight != null) state.updateLayerWeight(term.id, term.weight)
    if (term.direction) state.updateLayerDirection(term.id, term.direction)
  }
}

async function control() {
  await useCurrentSet().load()
  const w = mount(SaveAsIndexControl, {
    props: { layers: state.layers, query: state.query },
    global: { plugins: [router] },
  })
  await flushPromises()
  return w
}

describe('when there is no index to save', () => {
  it('renders nothing with one scored layer — over one layer an index is that layer rescaled', async () => {
    weigh([{ id: 'internal-broadband' }])
    const w = await control()
    expect(w.find('[data-testid="save-as-index"]').exists()).toBe(false)
  })

  it('renders nothing for a reader with no session, whatever is on the map', async () => {
    weigh([{ id: 'internal-broadband' }, { id: 'internal-hospitals' }])
    userRef.value = null
    const w = await control()
    expect(w.find('[data-testid="save-as-index"]').exists()).toBe(false)
  })

  it('appears as soon as a second layer is weighed', async () => {
    weigh([{ id: 'internal-broadband' }])
    const w = await control()
    expect(w.find('[data-testid="save-as-index"]').exists()).toBe(false)

    // One more checkbox, and there is a score to keep.
    weigh([{ id: 'internal-hospitals' }])
    await flushPromises()
    expect(w.find('[data-testid="save-as-index"]').exists()).toBe(true)
  })
})

describe('with a current set', () => {
  beforeEach(() => {
    weigh([
      { id: 'internal-broadband', weight: 8 },
      { id: 'internal-hospitals', weight: 3 },
      { id: 'internal-water', weight: 5, direction: 'lower_better' },
    ])
  })

  it('names the set the index would go on', async () => {
    const w = await control()
    expect(w.get('[data-testid="save-as-index"]').text()).toBe('Save as an index on Infrastructure access')
  })

  it('prefills the name from the layers on the map', async () => {
    const w = await control()
    await w.get('[data-testid="save-as-index"]').trigger('click')
    const input = w.get('[data-testid="save-as-index-name"]').element as HTMLInputElement
    expect(input.value).toBe('Broadband, Hospitals and Water violations')
  })

  it('posts the map’s own weights and directions as the index’s terms', async () => {
    const w = await control()
    await w.get('[data-testid="save-as-index"]').trigger('click')
    await w.get('[data-testid="save-as-index-form"]').trigger('submit')
    await flushPromises()

    expect(mockedComposite).toHaveBeenCalledTimes(1)
    const [slug, input] = mockedComposite.mock.calls[0]
    expect(slug).toBe('infrastructure-access')
    expect(input.label).toBe('Broadband, Hospitals and Water violations')
    expect(input.terms).toEqual([
      { layer: 'internal-broadband', weight: 8, direction: 'higher_better' },
      { layer: 'internal-hospitals', weight: 3, direction: 'higher_better' },
      { layer: 'internal-water', weight: 5, direction: 'lower_better' },
    ])
  })

  it('adds the terms to the set first, because the route refuses one it does not name', async () => {
    const w = await control()
    await w.get('[data-testid="save-as-index"]').trigger('click')
    await w.get('[data-testid="save-as-index-form"]').trigger('submit')
    await flushPromises()

    // One PUT, through the one writer — which is also what adopts the dataset
    // behind each layer (DP-A1).
    expect(mockedUpdate).toHaveBeenCalledTimes(1)
    const [, fields] = mockedUpdate.mock.calls[0]
    expect(fields.layers).toEqual(['internal-broadband', 'internal-hospitals', 'internal-water'])
    // And the index is saved after, not instead.
    expect(mockedComposite).toHaveBeenCalledTimes(1)
  })

  it('does not add what the set already holds', async () => {
    mockedRows.mockResolvedValue([
      row({ layers: ['internal-broadband', 'internal-hospitals', 'internal-water'] }),
    ])
    const w = await control()
    await w.get('[data-testid="save-as-index"]').trigger('click')
    await w.get('[data-testid="save-as-index-form"]').trigger('submit')
    await flushPromises()

    expect(mockedUpdate).not.toHaveBeenCalled()
    expect(mockedComposite).toHaveBeenCalledTimes(1)
  })

  it('says what it saved, where it saved it, and offers both ways on', async () => {
    const w = await control()
    await w.get('[data-testid="save-as-index"]').trigger('click')
    await w.get('[data-testid="save-as-index-form"]').trigger('submit')
    await flushPromises()

    const done = w.get('[data-testid="save-as-index-done"]')
    expect(done.text()).toContain('Saved as Broadband, hospitals and water on Infrastructure access')
    expect(w.get('[data-testid="save-as-index-open"]').text()).toBe('Open set')
    expect(w.get('[data-testid="save-as-index-open"]').attributes('href')).toBe('/sets/infrastructure-access')
    expect(w.get('[data-testid="save-as-index-draw"]').text()).toBe('Show on map')
    // The form is gone: the press has become a thing, not a form still open.
    expect(w.find('[data-testid="save-as-index-form"]').exists()).toBe(false)
  })

  it('draws the column the server named, never an id built in the browser', async () => {
    const w = await control()
    await w.get('[data-testid="save-as-index"]').trigger('click')
    await w.get('[data-testid="save-as-index-form"]').trigger('submit')
    await flushPromises()

    // The layer did not exist a moment ago, and `toggle.internal` refuses an
    // id the manifest does not carry — so "Draw it" re-reads the manifest
    // first. Serving it from the route is the whole of what makes the press
    // work, and the reason the two steps are in this order.
    vi.mocked(internalFetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        layers: [
          ...MANIFEST,
          {
            ...MANIFEST[0],
            id: 'internal-infrastructure-access~broadband-hospitals-and-water',
            slug: 'infrastructure-access',
            name: 'Broadband, hospitals and water',
            dataType: 'index',
          },
        ],
      }),
    } as unknown as Response)

    await w.get('[data-testid="save-as-index-draw"]').trigger('click')
    await flushPromises()

    expect(state.layers.internal.value).toContain(
      'internal-infrastructure-access~broadband-hospitals-and-water',
    )
  })

  it('says that filters are not in the index, and leaves them out of the terms', async () => {
    state.updateLayerFilter('internal-broadband', {
      layerId: 'internal-broadband',
      operator: 'greater_than',
      value: 50,
    })
    const w = await control()
    await w.get('[data-testid="save-as-index"]').trigger('click')
    expect(w.get('[data-testid="save-as-index-filters"]').text()).toBe('Filters are not saved in an index.')

    await w.get('[data-testid="save-as-index-form"]').trigger('submit')
    await flushPromises()
    const [, input] = mockedComposite.mock.calls[0]
    expect(Object.keys(input)).toEqual(['label', 'terms'])
  })

  it('says nothing about filters when none are set', async () => {
    const w = await control()
    await w.get('[data-testid="save-as-index"]').trigger('click')
    expect(w.find('[data-testid="save-as-index-filters"]').exists()).toBe(false)
  })

  it('shows a refusal as the sentence the route wrote', async () => {
    mockedComposite.mockRejectedValue(
      new Error(
        'This set already has a composite column called "broadband-hospitals-and-water". Give the index another name, or pass a different "id" — replacing it would change what that header means.',
      ),
    )
    const w = await control()
    await w.get('[data-testid="save-as-index"]').trigger('click')
    await w.get('[data-testid="save-as-index-form"]').trigger('submit')
    await flushPromises()

    const err = w.get('[data-testid="save-as-index-error"]')
    expect(err.attributes('role')).toBe('alert')
    expect(err.text()).toContain('already has a composite column')
    // The form stays open over the name that was refused, so the reader can
    // change it rather than start again.
    expect(w.find('[data-testid="save-as-index-form"]').exists()).toBe(true)
    expect(w.find('[data-testid="save-as-index-done"]').exists()).toBe(false)
  })
})

describe('with no current set', () => {
  beforeEach(() => {
    mockedPrefs.mockResolvedValue({ currentSet: null })
    mockedRows.mockResolvedValue([])
    mockedCreate.mockResolvedValue({ slug: 'broadband-hospitals', name: 'Broadband · Hospitals', status: 'draft' })
    weigh([{ id: 'internal-broadband', weight: 5 }, { id: 'internal-hospitals', weight: 5 }])
  })

  it('offers to start a set from this map first', async () => {
    const w = await control()
    expect(w.get('[data-testid="save-as-index"]').text()).toBe('Start a set from this map')
  })

  it('makes the draft from the map, then saves the index on it', async () => {
    const w = await control()
    await w.get('[data-testid="save-as-index"]').trigger('click')
    await w.get('[data-testid="save-as-index-form"]').trigger('submit')
    await flushPromises()

    // A DRAFT, from what is drawn, with the map's framing — the same reading
    // "Save as draft" does, not a second idea of what this map is.
    expect(mockedCreate).toHaveBeenCalledTimes(1)
    const made = mockedCreate.mock.calls[0][0] as {
      name: string
      layers: string[]
      framing: { layers: { layerId: string; weight: number }[] }
    }
    expect(made.layers).toEqual(['internal-broadband', 'internal-hospitals'])
    expect(made.framing.layers.map(l => l.layerId)).toEqual(['internal-broadband', 'internal-hospitals'])

    // And then the index, on the slug the server gave back.
    expect(mockedComposite).toHaveBeenCalledTimes(1)
    expect(mockedComposite.mock.calls[0][0]).toBe('broadband-hospitals')

    // The reader is working in it, and the line names it.
    expect(mockedChoose).toHaveBeenCalledWith('broadband-hospitals')
    expect(w.get('[data-testid="save-as-index-done"]').text()).toContain('on Broadband · Hospitals')
  })

  it('does not save an index when the draft could not be made', async () => {
    mockedCreate.mockRejectedValue(new Error('A set called that already exists.'))
    const w = await control()
    await w.get('[data-testid="save-as-index"]').trigger('click')
    await w.get('[data-testid="save-as-index-form"]').trigger('submit')
    await flushPromises()

    expect(mockedComposite).not.toHaveBeenCalled()
    expect(w.get('[data-testid="save-as-index-error"]').text()).toContain('already exists')
  })
})
