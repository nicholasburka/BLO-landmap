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

beforeEach(() => {
  // DP-C2: the browser remembers which groups a reader opened, per surface
  // and per session — and a test is a session.
  window.sessionStorage.clear()
})

const mockedSchema = vi.mocked(fetchDatasetSchema)
const mockedRows = vi.mocked(fetchDatasetRows)
const mockedCatalog = vi.mocked(fetchCatalog)
const mockedUpdate = vi.mocked(updateWorkingSet)

/**
 * DP-C3: the Add picker is `LayerBrowser` in pick mode, so adding a dataset
 * is "open its subject, press Add on its row" rather than "choose from a
 * `<select>` of every title in the library, then press a second button".
 */
async function pickOpen(w: ReturnType<typeof mount>): Promise<void> {
  for (const head of w.findAll('[data-testid="layer-browser-group"]')) {
    if (head.attributes('aria-expanded') === 'false') await head.trigger('click')
  }
}

async function pick(w: ReturnType<typeof mount>, slug: string): Promise<void> {
  await pickOpen(w)
  await w.get(`[data-testid="layer-browser-pick-${slug}"]`).trigger('click')
}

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

/** What the PUT answers with: the set's summary, plus what DP-A1 did to its
 *  layers. Both layer fields are optional on the wire, which is the case the
 *  copy has to survive. */
function update(over: { adoptedLayers?: string[]; removedLayers?: string[] } = {}) {
  return {
    slug: 'memphis-redevelopment',
    name: 'Memphis redevelopment',
    datasets: ['memphis-sites', 'epa-superfund-npl'],
    layers: [],
    ...over,
  } as never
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
      { slug: 'new-dataset', kind: 'dataset', title: 'New dataset', category: 'water', tags: [] } as never,
    ])
    mockedUpdate.mockResolvedValue(undefined as never)
    const w = await mountList()
    await w.get('[data-testid="dataset-add-open"]').trigger('click')
    await flushPromises()
    await pick(w, 'new-dataset')
    await flushPromises()
    expect(mockedUpdate).toHaveBeenCalledWith('memphis-redevelopment', {
      datasets: ['memphis-sites', 'epa-superfund-npl', 'new-dataset'],
    })
    expect(w.emitted('changed')).toHaveLength(1)
  })

  it('removes a member by sending what is left — after it has asked', async () => {
    mockedUpdate.mockResolvedValue(update())
    const w = await mountList()
    // DP-A2: the first press is the question, not the removal.
    await w.get('[data-testid="dataset-remove-memphis-sites"]').trigger('click')
    expect(mockedUpdate).not.toHaveBeenCalled()
    await w.get('[data-testid="dataset-remove-confirm-memphis-sites"]').trigger('click')
    await flushPromises()
    expect(mockedUpdate).toHaveBeenCalledWith('memphis-redevelopment', { datasets: ['epa-superfund-npl'] })
  })
})

/**
 * DP-A1/DP-A2 — a change to the membership is a change to the map.
 *
 * `updateWorkingSet` adopts `internal-<slug>` for a dataset that draws and
 * drops it when the dataset leaves. The walkthrough's three complaints, in
 * order: adding never added the layer, removing left the layer drawing, and
 * the header stayed at "7 layers". The first two are the server's; what is
 * here is the half a reader sees — the change is announced, and the one that
 * takes a layer off the map asks first and can be taken back.
 */
describe('saying what a change did, and taking one back (DP-A1, DP-A2)', () => {
  it('names the dataset and its layer after an add', async () => {
    mockedCatalog.mockResolvedValue([
      { slug: 'drinking-water', kind: 'dataset', title: 'Drinking water', category: 'water', tags: [] } as never,
    ])
    mockedUpdate.mockResolvedValue(update({ adoptedLayers: ['internal-drinking-water'] }))
    const w = await mountList()
    await w.get('[data-testid="dataset-add-open"]').trigger('click')
    await flushPromises()
    await pick(w, 'drinking-water')
    await flushPromises()
    expect(w.get('[data-testid="dataset-feedback"]').text()).toContain(
      'Added Drinking water · its layer is on the map',
    )
  })

  it('counts the layers when a dataset brought more than one', async () => {
    mockedCatalog.mockResolvedValue([
      { slug: 'drinking-water', kind: 'dataset', title: 'Drinking water', category: 'water', tags: [] } as never,
    ])
    mockedUpdate.mockResolvedValue(update({ adoptedLayers: ['internal-a', 'internal-b'] }))
    const w = await mountList()
    await w.get('[data-testid="dataset-add-open"]').trigger('click')
    await flushPromises()
    await pick(w, 'drinking-water')
    await flushPromises()
    expect(w.get('[data-testid="dataset-feedback"]').text()).toContain('its 2 layers are on the map')
  })

  it('claims nothing about layers when the server said nothing about them', async () => {
    mockedCatalog.mockResolvedValue([
      { slug: 'drinking-water', kind: 'dataset', title: 'Drinking water', category: 'water', tags: [] } as never,
    ])
    // A summary from before adoption. "its layer is on the map" about a
    // dataset that draws nothing would be a lie the reader cannot check.
    mockedUpdate.mockResolvedValue(update())
    const w = await mountList()
    await w.get('[data-testid="dataset-add-open"]').trigger('click')
    await flushPromises()
    await pick(w, 'drinking-water')
    await flushPromises()
    expect(w.get('[data-testid="dataset-feedback"]').text().trim()).toBe('Added Drinking water')
  })

  it('asks before a remove, names what survives it, and keeps it when told to', async () => {
    const w = await mountList()
    await w.get('[data-testid="dataset-remove-memphis-sites"]').trigger('click')
    const ask = w.get('[data-testid="dataset-remove-ask-memphis-sites"]').text()
    expect(ask).toContain('Remove “Memphis candidate sites” from this set?')
    expect(ask).toContain('Its layer leaves the map; derived columns stay.')
    // The Write looks like one — it is the press that leaves a mark (P9-13).
    expect(w.get('[data-testid="dataset-remove-confirm-memphis-sites"]').classes()).toContain('blo-act--write')

    await w.get('[data-testid="dataset-remove-cancel-memphis-sites"]').trigger('click')
    expect(mockedUpdate).not.toHaveBeenCalled()
    expect(w.find('[data-testid="dataset-remove-ask-memphis-sites"]').exists()).toBe(false)
  })

  it('offers an Undo that restores the WHOLE previous membership, in order', async () => {
    mockedUpdate.mockResolvedValue(update({ removedLayers: ['internal-memphis-sites'] }))
    const w = await mountList()
    await w.get('[data-testid="dataset-remove-memphis-sites"]').trigger('click')
    await w.get('[data-testid="dataset-remove-confirm-memphis-sites"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="dataset-feedback"]').text()).toContain(
      'Removed Memphis candidate sites · its layer left the map',
    )

    mockedUpdate.mockResolvedValue(update({ adoptedLayers: ['internal-memphis-sites'] }))
    await w.get('[data-testid="dataset-undo"]').trigger('click')
    await flushPromises()
    // The previous list, in its previous ORDER — a re-add would append.
    expect(mockedUpdate).toHaveBeenLastCalledWith('memphis-redevelopment', {
      datasets: ['memphis-sites', 'epa-superfund-npl'],
    })
    expect(w.get('[data-testid="dataset-feedback"]').text()).toContain(
      'Memphis candidate sites is back · its layer is on the map',
    )
    // And the offer is spent.
    expect(w.find('[data-testid="dataset-undo"]').exists()).toBe(false)
  })

  it('withdraws the Undo after a minute', async () => {
    vi.useFakeTimers()
    try {
      mockedUpdate.mockResolvedValue(update({ removedLayers: ['internal-memphis-sites'] }))
      const w = await mountList()
      await w.get('[data-testid="dataset-remove-memphis-sites"]').trigger('click')
      await w.get('[data-testid="dataset-remove-confirm-memphis-sites"]').trigger('click')
      await flushPromises()
      expect(w.find('[data-testid="dataset-undo"]').exists()).toBe(true)
      vi.advanceTimersByTime(60_001)
      await flushPromises()
      expect(w.find('[data-testid="dataset-undo"]').exists()).toBe(false)
      // The line itself stays: what happened is still what happened.
      expect(w.get('[data-testid="dataset-feedback"]').text()).toContain('Removed Memphis candidate sites')
    } finally {
      vi.useRealTimers()
    }
  })

  it('offers no Undo, and claims nothing, when the remove did not save', async () => {
    mockedUpdate.mockRejectedValue(new Error('the library is read-only'))
    const w = await mountList()
    await w.get('[data-testid="dataset-remove-memphis-sites"]').trigger('click')
    await w.get('[data-testid="dataset-remove-confirm-memphis-sites"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="dataset-change-error"]').text()).toContain('read-only')
    expect(w.find('[data-testid="dataset-feedback"]').exists()).toBe(false)
    expect(w.findAll('[data-testid="dataset-row"]').length).toBe(2)
  })

  it('reorders a member by sending the reordered membership', async () => {
    mockedUpdate.mockResolvedValue(update())
    const w = await mountList()
    // Re-adding appends, so without this the only order a reader can get is
    // the order they happened to add things in.
    await w.get('[data-testid="dataset-down-memphis-sites"]').trigger('click')
    await flushPromises()
    expect(mockedUpdate).toHaveBeenCalledWith('memphis-redevelopment', {
      datasets: ['epa-superfund-npl', 'memphis-sites'],
    })
    expect(w.get('[data-testid="dataset-feedback"]').text()).toContain('Moved Memphis candidate sites down')
  })

  it('offers no step past either end', async () => {
    const w = await mountList()
    expect(w.get('[data-testid="dataset-up-memphis-sites"]').attributes('disabled')).toBeDefined()
    expect(w.get('[data-testid="dataset-down-epa-superfund-npl"]').attributes('disabled')).toBeDefined()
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

/**
 * DP-C3 placement 3: the Add picker.
 *
 * It was a bare `<select>` of every dataset title the library holds, in one
 * alphabetical run — no subject, no shape, no vintage, and nothing about a
 * dataset but its name. It is the same browser the map and the pane use now,
 * in pick mode, fed from the catalog (a set can hold a dataset that draws
 * nothing, so the manifest is the wrong source here).
 */
describe('the Add picker is the one layer browser (DP-C3)', () => {
  const CATALOG = [
    { slug: 'drinking-water', kind: 'dataset', title: 'Drinking water', category: 'water', tags: [], shape: 'statistics', shapeLabel: 'Statistics by county or tract', organizationLabel: 'US EPA', dates: { covers: '2024' } },
    { slug: 'orchards', kind: 'dataset', title: 'Orchards', category: 'research', tags: ['farming'], shape: 'points', shapeLabel: 'Sites and points' },
    { slug: 'unfiled-table', kind: 'dataset', title: 'An unfiled table' },
  ] as never[]

  async function openPicker() {
    mockedCatalog.mockResolvedValue(CATALOG)
    const w = await mountList()
    await w.get('[data-testid="dataset-add-open"]').trigger('click')
    await flushPromises()
    return w
  }

  it('offers no `<select>` at all', async () => {
    const w = await openPicker()
    expect(w.find('[data-testid="dataset-add-pick"]').exists()).toBe(false)
    expect(w.find('select').exists()).toBe(false)
    expect(w.find('[data-testid="dataset-add-browser"]').exists()).toBe(true)
  })

  it('files each dataset by its own category and tags, in taxonomy order', async () => {
    const w = await openPicker()
    // `research` is a PURPOSE, not a topic — so Orchards files under the
    // first of its tags that is one, which is the finder's own rule.
    expect(w.findAll('.lb-group-name').map(el => el.text())).toEqual([
      'Water',
      'Agriculture and food',
      'Not filed',
    ])
  })

  it('says what each dataset is — its shape, its vintage and its publisher', async () => {
    const w = await openPicker()
    await pickOpen(w)
    const row = w.findAll('[data-testid="layer-browser-row"]').find(r => r.text().includes('Drinking water'))!
    expect(row.get('.layer-row-shape').text()).toBe('county')
    expect(row.get('[data-testid="layer-row-when"]').text()).toBe('Data from 2024')
    await row.get('[data-testid="layer-row-details"]').trigger('click')
    expect(row.get('[data-testid="layer-row-source"]').text()).toBe('US EPA')
  })

  it('finds a dataset by name without scrolling the library', async () => {
    const w = await openPicker()
    await w.get('[data-testid="layer-browser-search"]').setValue('orchard')
    expect(w.findAll('.lb-group-name').map(el => el.text())).toEqual(['Agriculture and food'])
    expect(w.findAll('[data-testid="layer-browser-row"]')).toHaveLength(1)
  })

  it('offers nothing to add when the set already holds everything', async () => {
    mockedCatalog.mockResolvedValue([
      { slug: 'memphis-sites', kind: 'dataset', title: 'Memphis candidate sites' },
      { slug: 'epa-superfund-npl', kind: 'source', title: 'EPA Superfund NPL sites' },
    ] as never[])
    const w = await mountList()
    await w.get('[data-testid="dataset-add-open"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="dataset-add-exhausted"]').text()).toContain(
      'already holds every dataset',
    )
    expect(w.find('[data-testid="dataset-add-browser"]').exists()).toBe(false)
  })
})
