import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

/**
 * The finder, as a place you collect things from (DP-B5, DP-B6).
 *
 * `DatasetsView.spec.ts` is about the list — the four kinds of row, the
 * facets, the grouping. This file is about the half DP-B6 adds and nothing
 * else: the bar at the top, one Add per card, and the one press that adds
 * everything ticked. Separate file because the two concerns share no
 * fixtures and this one needs the set routes faked, which that one
 * deliberately does not.
 */

vi.mock('@/lib/libraryCatalog', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/libraryCatalog')>()),
  fetchCatalog: vi.fn(),
}))

vi.mock('@/lib/workingSets', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/workingSets')>()),
  fetchWorkingSets: vi.fn(),
  fetchWorkingSetRows: vi.fn(),
  fetchProfilePrefs: vi.fn(),
  setCurrentSet: vi.fn(),
  clearCurrentSet: vi.fn(),
  updateWorkingSet: vi.fn(),
  createWorkingSet: vi.fn(),
}))

const userRef = ref<{ username: string; role: 'admin' | 'internal' } | null>({
  username: 'maria',
  role: 'internal',
})
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: userRef }),
  registerLogoutHook: vi.fn(),
}))

import { fetchCatalog, type CatalogEntry } from '@/lib/libraryCatalog'
import {
  createWorkingSet,
  fetchProfilePrefs,
  fetchWorkingSetRows,
  fetchWorkingSets,
  setCurrentSet,
  updateWorkingSet,
  type WorkingSetRow,
} from '@/lib/workingSets'
import { resetCurrentSetForTests } from '@/composables/useCurrentSet'
import DatasetsView from '../DatasetsView.vue'

const mockedCatalog = vi.mocked(fetchCatalog)
const mockedSets = vi.mocked(fetchWorkingSets)
const mockedRows = vi.mocked(fetchWorkingSetRows)
const mockedPrefs = vi.mocked(fetchProfilePrefs)
const mockedChoose = vi.mocked(setCurrentSet)
const mockedUpdate = vi.mocked(updateWorkingSet)
const mockedCreate = vi.mocked(createWorkingSet)

const entry = (slug: string, title: string): CatalogEntry => ({
  slug,
  kind: 'dataset',
  title,
  category: 'environment',
  status: 'published',
  tags: [],
  meta: {},
  files: [],
  bytes: 0,
})

const CATALOG = [
  entry('drinking-water', 'Drinking water'),
  entry('lead-pipes', 'Lead pipes'),
  entry('well-depth', 'Well depth'),
]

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

beforeEach(() => {
  vi.clearAllMocks()
  resetCurrentSetForTests()
  userRef.value = { username: 'maria', role: 'internal' }
  mockedCatalog.mockResolvedValue(CATALOG)
  mockedSets.mockResolvedValue([])
  mockedRows.mockResolvedValue([row()])
  mockedPrefs.mockResolvedValue({ currentSet: 'infrastructure-access' })
  mockedChoose.mockResolvedValue('saved')
  mockedUpdate.mockResolvedValue(row())
})

async function finder() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  await router.replace('/datasets')
  await router.isReady()
  const w = mount(DatasetsView, { global: { plugins: [router] } })
  await flushPromises()
  await flushPromises()
  return w
}

/** The card for one dataset, by the testid its Add carries. */
function addOn(w: Awaited<ReturnType<typeof finder>>, slug: string) {
  return w.get(`[data-testid="row-add-to-set-dataset:${slug}-add"]`)
}

/**
 * One card's tick box, by the dataset's TITLE.
 *
 * By title and not by index: this page lists the public map's own layers
 * beside the library's datasets (that is what it is for), so the first tick
 * box on the page belongs to a registry layer and an index would be testing
 * the sort order rather than the selection.
 */
function pickBox(w: Awaited<ReturnType<typeof finder>>, title: string) {
  const box = w
    .findAll('[data-testid="row-pick"]')
    .find(input => input.attributes('aria-label') === `Select ${title}`)
  if (!box) throw new Error(`no tick box for ${title}`)
  return box
}

describe('the bar', () => {
  it('sits at the top of the page, naming the set', async () => {
    const w = await finder()
    expect(w.get('[data-testid="datasets-current-set-name"]').text()).toBe('Infrastructure access')
  })

  it('is absent for a reader with no session', async () => {
    userRef.value = null
    const w = await finder()
    expect(w.find('[data-testid="datasets-current-set"]').exists()).toBe(false)
  })
})

describe('one card at a time', () => {
  it('names the set on every card', async () => {
    const w = await finder()
    expect(addOn(w, 'drinking-water').text()).toBe('Add to Infrastructure access')
  })

  it('adds that one dataset, and says what happened', async () => {
    mockedUpdate.mockResolvedValue({
      ...row({ datasets: ['drinking-water'] }),
      adoptedLayers: ['internal-drinking-water'],
    })
    const w = await finder()
    await addOn(w, 'drinking-water').trigger('click')
    await flushPromises()
    expect(mockedUpdate).toHaveBeenCalledWith('infrastructure-access', {
      datasets: ['drinking-water'],
    })
    expect(w.get('[data-testid="row-add-to-set-dataset:drinking-water-done"]').text()).toBe(
      'Added Drinking water · its layer is on the map',
    )
  })

  it('says "In this set ✓" for a dataset the set already holds', async () => {
    mockedRows.mockResolvedValue([row({ datasets: ['lead-pipes'] })])
    const w = await finder()
    expect(w.get('[data-testid="row-add-to-set-dataset:lead-pipes-in"]').text()).toBe('In this set ✓')
  })

  it('offers no card controls at all with no set to add to', async () => {
    mockedPrefs.mockResolvedValue({ currentSet: null })
    const w = await finder()
    expect(w.find('[data-testid="row-add-to-set-dataset:drinking-water-add"]').exists()).toBe(false)
    expect(w.find('[data-testid="row-pick"]').exists()).toBe(false)
  })
})

describe('several at once (DP-B6)', () => {
  it('shows nothing until something is ticked', async () => {
    const w = await finder()
    expect(w.find('[data-testid="picked-bar"]').exists()).toBe(false)
  })

  it('counts what is ticked, and names the set in one press', async () => {
    const w = await finder()
    // One per row, library datasets and public map layers alike.
    expect(w.findAll('[data-testid="row-pick"]').length).toBeGreaterThanOrEqual(3)
    await pickBox(w, 'Drinking water').setValue(true)
    await pickBox(w, 'Lead pipes').setValue(true)
    await flushPromises()
    expect(w.get('[data-testid="picked-count"]').text()).toBe('2 selected')
    expect(w.get('[data-testid="picked-count"]').attributes('role')).toBe('status')
    expect(w.get('[data-testid="picked-add-add"]').text()).toBe('Add 2 to Infrastructure access')
  })

  it('adds all of them in ONE request, and clears the ticks', async () => {
    mockedUpdate.mockResolvedValue(row({ datasets: ['drinking-water', 'lead-pipes'] }))
    const w = await finder()
    await pickBox(w, 'Drinking water').setValue(true)
    await pickBox(w, 'Lead pipes').setValue(true)
    await flushPromises()
    await w.get('[data-testid="picked-add-add"]').trigger('click')
    await flushPromises()
    expect(mockedUpdate).toHaveBeenCalledTimes(1)
    const [, fields] = mockedUpdate.mock.calls[0]
    expect(fields.datasets).toEqual(['drinking-water', 'lead-pipes'])
    expect(w.find('[data-testid="picked-bar"]').exists()).toBe(false)
  })

  it('Clear drops the ticks without adding anything', async () => {
    const w = await finder()
    await pickBox(w, 'Drinking water').setValue(true)
    await flushPromises()
    await w.get('[data-testid="picked-clear"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="picked-bar"]').exists()).toBe(false)
    expect(mockedUpdate).not.toHaveBeenCalled()
  })

  it('offers no "Start a set from this page" with nothing ticked', async () => {
    mockedPrefs.mockResolvedValue({ currentSet: null })
    const w = await finder()
    expect(w.get('[data-testid="datasets-current-set-none"]').text()).not.toContain('Start a set')
  })

  it('a ticked card with no set chosen is not offered — the tick box needs a set', async () => {
    mockedPrefs.mockResolvedValue({ currentSet: null })
    const w = await finder()
    expect(w.findAll('[data-testid="row-pick"]')).toHaveLength(0)
  })
})

describe('starting a set from the finder', () => {
  it('offers it once something is ticked, and sends exactly those datasets', async () => {
    mockedCreate.mockResolvedValue({ slug: 'new-draft', name: 'Drinking water · Lead pipes', status: 'draft' })
    const w = await finder()
    await pickBox(w, 'Drinking water').setValue(true)
    await pickBox(w, 'Lead pipes').setValue(true)
    await flushPromises()
    // "Change" rather than "Choose", because a set is already current here —
    // the picker is where "start one instead" lives in that state.
    // It is behind the "⋯", on a bar that shares the title's row.
    await w.get('[data-testid="datasets-current-set-more"]').trigger('click')
    await w.get('[data-testid="datasets-current-set-change"]').trigger('click')
    await flushPromises()
    await w.get('[data-testid="datasets-current-set-picker-start"]').trigger('click')
    await flushPromises()
    const [input] = mockedCreate.mock.calls[0]
    expect(input.name).toBe('Drinking water · Lead pipes')
    expect(input.datasets).toEqual(['drinking-water', 'lead-pipes'])
  })
})
