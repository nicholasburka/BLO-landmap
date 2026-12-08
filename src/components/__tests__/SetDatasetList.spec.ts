import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

/**
 * What a working set is made of (P11-6), and MW-2's fix to it: the dataset
 * explorer this opens had its own "Show on map" gated into silence whenever a
 * host passed it `host-map` — a bare boolean said "there is a map already"
 * with nothing wired to show for it. `hostMap` here is now the host's own
 * pane, handed through, so that button (and a row's) drive it instead.
 *
 * Only the network is faked: the schema/rows a dataset reads to open, and the
 * catalog the "Add a dataset…" picker reads. Everything about opening,
 * closing, adding and removing a member is the real component.
 */
vi.mock('@/lib/libraryData', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/libraryData')>()
  return { ...actual, fetchDatasetSchema: vi.fn(), fetchDatasetRows: vi.fn() }
})

vi.mock('@/lib/libraryCatalog', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/libraryCatalog')>()
  return { ...actual, fetchCatalog: vi.fn() }
})

vi.mock('@/lib/workingSets', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/workingSets')>()
  return { ...actual, updateWorkingSet: vi.fn() }
})

import { fetchDatasetSchema, fetchDatasetRows, type DatasetSchema, type RowsPage } from '@/lib/libraryData'
import { fetchCatalog } from '@/lib/libraryCatalog'
import { updateWorkingSet, type WorkingSetMember } from '@/lib/workingSets'
import SetDatasetList from '../SetDatasetList.vue'
import DatasetView, { type DatasetHostMap } from '@/views/DatasetView.vue'
import MapPane from '@/components/MapPane.vue'
import { stubViewportWidth, restoreViewport } from '@/testing/viewport'

const mockedSchema = vi.mocked(fetchDatasetSchema)
const mockedRows = vi.mocked(fetchDatasetRows)
const mockedCatalog = vi.mocked(fetchCatalog)
const mockedUpdate = vi.mocked(updateWorkingSet)

const MEMBERS: WorkingSetMember[] = [
  { slug: 'memphis-sites', kind: 'dataset', title: 'Memphis candidate sites', status: 'published' },
  { slug: 'epa-superfund-npl', kind: 'source', title: 'EPA Superfund NPL sites', status: 'published' },
]

const POINT_SCHEMA: DatasetSchema = {
  entry: { slug: 'memphis-sites', title: 'Memphis candidate sites', kind: 'dataset' },
  layer: { id: 'internal-memphis-sites', geometry: 'point', name: 'Candidate sites', labelKey: 'Name' },
  file: 'sites.csv',
  files: ['sites.csv'],
  columns: [{ name: 'Name', type: 'string', filled: 2, distinct: 2 }],
  rowCount: 2,
  bytes: 100,
  parsedAt: '2026-10-03T10:00:00.000Z',
}

const POINT_PAGE: RowsPage = {
  rows: [
    { _row: 0, Name: 'Shelby Yard' },
    { _row: 1, Name: 'Frayser Depot' },
  ],
  total: 2,
  page: 1,
  limit: 50,
}

let router: Router

async function mountList(props: Record<string, unknown> = {}, path = '/sets/memphis-redevelopment') {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/sets/:slug', component: { template: '<div />' } }, { path: '/library/:slug', component: { template: '<div />' } }],
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(SetDatasetList, {
    props: { members: MEMBERS, missing: [], setName: 'Memphis redevelopment', slug: 'memphis-redevelopment', ...props },
    global: { plugins: [router] },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  mockedSchema.mockReset()
  mockedRows.mockReset()
  mockedCatalog.mockReset()
  mockedUpdate.mockReset()
  mockedSchema.mockResolvedValue(POINT_SCHEMA)
  mockedRows.mockResolvedValue(POINT_PAGE)
  mockedCatalog.mockResolvedValue([])
  restoreViewport()
  stubViewportWidth(1280)
})

describe('the list', () => {
  it('shows what the set holds, and what it names but no longer has', async () => {
    const w = await mountList({ missing: ['vanished-dataset'] })
    const rows = w.findAll('[data-testid="dataset-row"]')
    expect(rows.map(r => r.text())).toEqual([
      expect.stringContaining('Memphis candidate sites'),
      expect.stringContaining('EPA Superfund NPL sites'),
    ])
    expect(w.find('[data-testid="dataset-missing"]').text()).toContain('vanished-dataset')
  })

  it('opens a member dataset in place, with `&open=` on the URL, and closes back to the list', async () => {
    const w = await mountList()
    await w.get('[data-testid="dataset-open-memphis-sites"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.open).toBe('memphis-sites')
    expect(w.findComponent(DatasetView).exists()).toBe(true)

    await w.get('[data-testid="dataset-close"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.open).toBeUndefined()
    expect(w.findComponent(DatasetView).exists()).toBe(false)
  })

  it('offers no "Where it lives" open control for a source it only indexes', async () => {
    const w = await mountList()
    expect(w.find('[data-testid="dataset-open-epa-superfund-npl"]').exists()).toBe(false)
    expect(w.get('[data-testid="dataset-source"]').attributes('href')).toBe('/library/epa-superfund-npl')
  })

  it('adds a dataset by sending the whole membership', async () => {
    mockedCatalog.mockResolvedValue([
      { slug: 'new-dataset', kind: 'dataset', title: 'New dataset' } as never,
    ])
    mockedUpdate.mockResolvedValue(undefined as never)
    const w = await mountList()
    await w.get('[data-testid="dataset-add-open"]').trigger('click')
    await flushPromises()
    await w.get('[data-testid="dataset-add-pick"]').setValue('new-dataset')
    await w.get('[data-testid="dataset-add"]').trigger('click')
    await flushPromises()
    expect(mockedUpdate).toHaveBeenCalledWith('memphis-redevelopment', {
      datasets: ['memphis-sites', 'epa-superfund-npl', 'new-dataset'],
    })
    expect(w.emitted('changed')).toHaveLength(1)
  })

  it('removes a member by sending what is left', async () => {
    mockedUpdate.mockResolvedValue(undefined as never)
    const w = await mountList()
    await w.get('[data-testid="dataset-remove-memphis-sites"]').trigger('click')
    await flushPromises()
    expect(mockedUpdate).toHaveBeenCalledWith('memphis-redevelopment', { datasets: ['epa-superfund-npl'] })
  })
})

/**
 * MW-2: `hostMap` passed through to the opened dataset so its own "Show on
 * map" — the toolbar button and a row's — drives the HOST's pane rather than
 * going dead (no `hostMap` at all would have been the old silent `true`).
 */
describe('handing the host’s pane to the dataset it opens (MW-2)', () => {
  async function openDataset(hostMap?: DatasetHostMap) {
    const w = await mountList(hostMap ? { hostMap } : {}, '/sets/memphis-redevelopment?open=memphis-sites')
    return w
  }

  it('offers no pane of its own, with nothing handed down — the pre-MW-2 default', async () => {
    const w = await openDataset()
    expect(w.find('[data-testid="show-on-map-open"]').exists()).toBe(false)
    expect(w.find('[data-testid="show-on-map"]').exists()).toBe(false)
    expect(w.findComponent(MapPane).exists()).toBe(false)
  })

  it('sends the toolbar button to the host’s pane', async () => {
    const hostOpen = vi.fn()
    const w = await openDataset({ canOpen: ref(true), open: hostOpen })
    expect(w.findComponent(MapPane).exists()).toBe(false)
    const button = w.get('[data-testid="show-on-map-open"]')
    await button.trigger('click')
    expect(hostOpen).toHaveBeenCalledWith()
  })

  it('sends a row’s "Show on map", focused on that record, to the host’s pane', async () => {
    const hostOpen = vi.fn()
    const w = await openDataset({ canOpen: ref(true), open: hostOpen })
    await w.findAll('tbody tr')[0].trigger('click')
    // DW-2: opening a row writes `?row=`, so the drawer arrives with the
    // navigation rather than with the click.
    await flushPromises()
    const button = w.get('[data-testid="row-show-on-map"]')
    expect(button.element.tagName).toBe('BUTTON')
    await button.trigger('click')
    expect(hostOpen).toHaveBeenCalledWith({ focus: { layerId: 'internal-memphis-sites', label: 'Shelby Yard' } })
  })

  it('keeps the phone deep link when the host’s pane is not open to it either', async () => {
    const hostOpen = vi.fn()
    const w = await openDataset({ canOpen: ref(false), open: hostOpen })
    const link = w.get('[data-testid="show-on-map"]')
    expect(link.element.tagName).toBe('A')
  })
})
