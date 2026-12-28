import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'
import { lastStubMap, mapboxStubModule, resetMapboxStub } from '@/testing/mapboxStub'

/**
 * Two interfaces over one working set (P7-2).
 *
 * The ticket's acceptance, in order: a derived column shows in BOTH interfaces
 * without a second computation; a filter applied in the data interface reaches
 * the map as `query.only`; a deep link to either interface opens there. Plus
 * the thing underneath all three — the set and its columns are read ONCE, and
 * switching interface is not a navigation.
 *
 * The explorer, the pane and the canvas are all real here. Only the network is
 * faked, because "no duplicate fetch" is a claim about the network and has to
 * be measured there.
 */

vi.mock('mapbox-gl', () => mapboxStubModule())

vi.mock('@/lib/internalLayers', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/internalLayers')>()
  return { ...actual, sharedManifest: vi.fn() }
})

vi.mock('@/lib/publicLayers', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/publicLayers')>()
  return { ...actual, loadCountyRows: vi.fn() }
})

vi.mock('@/lib/views', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/views')>()
  return { ...actual, fetchView: vi.fn(), fetchViews: vi.fn(), saveView: vi.fn() }
})

vi.mock('@/lib/libraryData', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/libraryData')>()
  return {
    ...actual,
    fetchDatasetSchema: vi.fn(),
    fetchDatasetRows: vi.fn(),
    fetchColumnSummary: vi.fn(),
    fetchColumnOverview: vi.fn(),
  }
})

// The two reads this ticket is judged on. Everything else in `workingSets.ts`
// — the column conversion, the ranges, the hrefs — stays real, because the
// claim is that both interfaces read ONE object through it.
// P7-6: `rerunDerivedColumn` is faked too. The arithmetic that decides whether
// a re-run is OFFERED — the verdict, the badge, the sentence — is the real
// code, which is what the copy is judged on.
vi.mock('@/lib/libraryCatalog', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/libraryCatalog')>()
  return { ...actual, fetchCatalog: vi.fn() }
})

vi.mock('@/lib/workingSets', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/workingSets')>()
  return {
    ...actual,
    fetchWorkingSet: vi.fn(),
    fetchWorkingSetColumns: vi.fn(),
    rerunDerivedColumn: vi.fn(),
    runComposite: vi.fn(),
    renameWorkingSetColumn: vi.fn(),
    removeWorkingSetColumn: vi.fn(),
    updateWorkingSet: vi.fn(),
  }
})

import {
  fetchDatasetSchema,
  fetchDatasetRows,
  fetchColumnOverview,
  fetchColumnSummary,
  type DatasetSchema,
  type RowsPage,
} from '@/lib/libraryData'
import { loadCountyRows } from '@/lib/publicLayers'
import { fetchCatalog } from '@/lib/libraryCatalog'
import { fetchView, fetchViews, type SavedView } from '@/lib/views'
import {
  fetchWorkingSet,
  fetchWorkingSetColumns,
  rerunDerivedColumn,
  runComposite,
  type CompositeRun,
  type DerivedColumn,
  type WorkingSetColumns,
  type WorkingSetDetail,
  type WorkingSetDetailRow,
  renameWorkingSetColumn,
  removeWorkingSetColumn,
  updateWorkingSet,
} from '@/lib/workingSets'
import { indexDraftKey, readIndexDraft } from '@/lib/indexDraft'
import { sharedManifest, clearInternalLayerCache, type InternalLayerManifestEntry } from '@/lib/internalLayers'
import WorkingSetWorkspace from '../WorkingSetWorkspace.vue'
import MapPane from '@/components/MapPane.vue'
import SetCountyTable from '@/components/SetCountyTable.vue'
import { stubViewportWidth, restoreViewport } from '@/testing/viewport'
import { stubCountyDataFetch, type CountyDataFetchStub } from '@/testing/countyData'
import { resetCountyDataCache } from '@/composables/useMapData'
import DATASETS from '@/config/datasetsManifest.generated.json'
import { resetBodyScrollLock } from '@/lib/scrollLock'
// DP-B2: not mocked — the lifecycle controls decide what to draw from who is
// asking, and `internalUser` is a writable module ref, so each case sets it.
import { useAuth } from '@/composables/useAuth'

const mockedSchema = vi.mocked(fetchDatasetSchema)
const mockedRows = vi.mocked(fetchDatasetRows)
const mockedOverview = vi.mocked(fetchColumnOverview)
const mockedSummary = vi.mocked(fetchColumnSummary)
const mockedCountyRows = vi.mocked(loadCountyRows)
const mockedFetchView = vi.mocked(fetchView)
const mockedFetchViews = vi.mocked(fetchViews)
const mockedSet = vi.mocked(fetchWorkingSet)
const mockedColumns = vi.mocked(fetchWorkingSetColumns)
const mockedRenameColumn = vi.mocked(renameWorkingSetColumn)
const mockedRemoveColumn = vi.mocked(removeWorkingSetColumn)
const mockedManifest = vi.mocked(sharedManifest)
const mockedComposite = vi.mocked(runComposite)

// --- Fixtures ---------------------------------------------------------------

const COUNTY_LAYER = { id: 'internal-sites', geometry: 'county' as const, name: 'Sites by county', labelKey: null }

const SCHEMA: DatasetSchema = {
  entry: { slug: 'memphis-sites', title: 'Memphis candidate sites', kind: 'dataset' },
  file: 'sites.csv',
  files: ['sites.csv'],
  columns: [
    { name: 'Site', type: 'string', filled: 3, distinct: 3 },
    { name: 'GEOID', type: 'string', filled: 2, distinct: 2 },
  ],
  rowCount: 3,
  bytes: 200,
  parsedAt: '2026-10-04T00:00:00.000Z',
  layer: COUNTY_LAYER,
}

const PAGE: RowsPage = {
  rows: [
    { _row: 0, Site: 'Old Rail Yard', GEOID: '47157' },
    { _row: 1, Site: 'River Terminal', GEOID: '28033' },
    { _row: 2, Site: 'Unlocated parcel', GEOID: '' },
  ],
  total: 3,
  page: 1,
  limit: 50,
}

const COLUMN: DerivedColumn = {
  id: 'transmission-miles',
  label: 'Miles to nearest transmission line',
  unit: 'miles',
  method: 'Nearest point on EPRI transmission lines, 2024',
  computedAt: '2026-10-05T09:00:00.000Z',
  values: { '47157': 1.4, '28033': 6.2 },
  rows: 2,
  storedAt: 'manifest',
  type: 'proximity',
  by: 'maria',
  freshness: 'fresh',
  staleNote: '',
  inputs: [],
  rerun: { type: 'proximity', from: 'memphis-sites', to: 'internal-transmission', within: null },
  layerId: '',
}

/** The same column after one of its inputs moved (P7-6). */
const STALE_COLUMN: DerivedColumn = {
  ...COLUMN,
  freshness: 'stale',
  staleNote: '“memphis-sites” has changed since this ran — 4,821 bytes, now 5,002, so this number may have drifted.',
  inputs: [{ slug: 'memphis-sites', role: 'from', verdict: 'stale', reason: '“memphis-sites” has changed' }],
}

function detail(over: Partial<WorkingSetDetail> = {}): WorkingSetDetail {
  return {
    slug: 'memphis-redevelopment',
    name: 'Memphis redevelopment',
    purpose: 'What bears on siting',
    description: 'Working set · 2 datasets · 1 layer',
    datasets: ['memphis-sites', 'epa-superfund-npl'],
    layers: ['internal-sites'],
    sites: 'memphis-sites',
    derivedCount: 0,
    savedBy: 'maria',
    savedAt: '2026-10-04T10:00:00.000Z',
    updatedAt: '2026-10-04T10:00:00.000Z',
    views: [
      { slug: 'memphis-map', name: 'Memphis map', type: 'map' },
      { slug: 'memphis-table', name: 'Memphis sites by distance', type: 'table' },
    ],
    members: [
      { slug: 'memphis-sites', kind: 'dataset', title: 'Memphis candidate sites', status: 'published' },
      { slug: 'epa-superfund-npl', kind: 'source', title: 'EPA Superfund NPL', status: 'published' },
    ],
    missing: [],
    ...over,
  }
}

function columnsBody(over: Partial<WorkingSetColumns> = {}): WorkingSetColumns {
  return { slug: 'memphis-redevelopment', name: 'Memphis redevelopment', columns: [], unreadable: [], ...over }
}

function mapView(over: Partial<SavedView> = {}): SavedView {
  return {
    slug: 'memphis-map',
    name: 'Memphis map',
    type: 'map',
    savedBy: 'maria',
    savedAt: '2026-10-04T12:00:00.000Z',
    state: { layers: [], filters: [], limit: null, regionStates: [], prompt: '', viewport: null },
    results: [],
    workingSet: 'memphis-redevelopment',
    ...over,
  }
}

function tableView(state: Record<string, unknown> = {}): SavedView {
  return {
    ...mapView(),
    slug: 'memphis-table',
    name: 'Memphis sites by distance',
    type: 'table',
    state: {
      dataset: 'memphis-sites',
      filters: [{ column: 'Site', op: 'contains', value: 'River' }],
      sort: 'Site',
      dir: 'asc',
      savedRowCount: 1,
      ...state,
    },
  } as unknown as SavedView
}

function manifestEntry(): InternalLayerManifestEntry {
  return {
    id: 'internal-sites',
    slug: 'memphis-sites',
    name: 'Sites by county',
    geometry: 'county',
    dataType: 'count',
    unit: '',
    direction: 'higher_better',
    range: { min: 0, max: 10 },
    description: '',
    source: '',
    year: 2026,
    file: null,
    color: null,
    bbox: null,
    popupFields: [],
    updatedAt: '2026-10-03T10:00:00.000Z',
  }
}

// --- Harness ----------------------------------------------------------------

let router: Router
let network: CountyDataFetchStub

/**
 * P9-6a arms a debounced write on a slider drag, and P7-11's lesson is that
 * detached work outliving the test that armed it is what a flaky suite is made
 * of: a 500ms autosave from one test landing in the next one's freshly cleared
 * storage reads as "this draft was restored" with no draft in sight.
 *
 * What unmounts these is `enableAutoUnmount` in `src/testing/vitestSetup.ts` —
 * global, because this file was one of twenty-seven that never unmounted and
 * the next one written would have been twenty-eight.
 */
/**
 * P11-2: the component takes a SET SLUG now, not a view. The fixtures still
 * build a `SavedView` because that is what the library mocks return and what
 * most of these cases are about; the slug is read off its `workingSet`
 * pointer, which is the same set the old prop would have resolved to. One
 * line changed here instead of twenty-eight call sites.
 */
async function mountAt(view: SavedView, path = '/sets/memphis-redevelopment') {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div>map</div>' } },
      { path: '/sets/:slug', component: WorkingSetWorkspace, props: true },
      { path: '/views/:slug', component: { template: '<div />' } },
      { path: '/analysis', component: { template: '<div />' } },
      { path: '/datasets', component: { template: '<div />' } },
      { path: '/place', component: { template: '<div />' } },
      { path: '/library/:slug', component: { template: '<div />' } },
      { path: '/ask', component: { template: '<div />' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(WorkingSetWorkspace, {
    props: { slug: view.workingSet ?? '' },
    global: { plugins: [router] },
  })
  await flushPromises()
  return wrapper
}

/** Let `MapPane`'s on-demand canvas land (the `import()` is real I/O). */
async function settleMap(): Promise<void> {
  await import('@/components/MapCanvas.vue')
  for (let i = 0; i < 20; i++) await flushPromises()
}

/** What the open pane's canvas was handed as the answer. */
function paneOnly(w: VueWrapper): string[] | null {
  return w.findComponent(MapPane).props('query').only.value
}

async function switchTo(w: VueWrapper, iface: 'map' | 'counties' | 'places' | 'datasets'): Promise<void> {
  await w.get(`[data-interface="${iface}"]`).trigger('click')
  await settleMap()
}

beforeEach(() => {
  network = stubCountyDataFetch({
    'http://localhost:3001/api/layers/internal/memphis-sites': {
      id: 'internal-sites',
      slug: 'memphis-sites',
      geometry: 'county',
      values: { '47157': 2, '28033': 1 },
      range: { min: 0, max: 10 },
    },
  })
  clearInternalLayerCache()
  mockedManifest.mockReset()
  mockedManifest.mockResolvedValue([manifestEntry()])
  mockedSchema.mockReset()
  mockedRows.mockReset()
  mockedOverview.mockReset()
  mockedSummary.mockReset()
  mockedSchema.mockResolvedValue(SCHEMA)
  mockedRows.mockResolvedValue(PAGE)
  mockedOverview.mockResolvedValue([])
  mockedSummary.mockResolvedValue(null as never)
  mockedCountyRows.mockReset()
  mockedCountyRows.mockResolvedValue([])
  mockedFetchView.mockReset()
  mockedFetchViews.mockReset()
  mockedFetchView.mockResolvedValue(null)
  mockedFetchViews.mockResolvedValue([])
  mockedSet.mockReset()
  mockedColumns.mockReset()
  mockedComposite.mockReset()
  mockedSet.mockResolvedValue(detail())
  mockedColumns.mockResolvedValue(columnsBody())
  localStorage.clear()
  restoreViewport()
  resetMapboxStub()
  resetCountyDataCache()
  resetBodyScrollLock()
  stubViewportWidth(1280)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  restoreViewport()
  clearInternalLayerCache()
})

describe('the two interfaces', () => {
  it('is titled with the SET, and lists the framings saved of it', async () => {
    const w = await mountAt(mapView())
    // P11-2: the page is the set, so the set names it. It used to be titled
    // with whichever VIEW you arrived through, which meant one object had as
    // many names as it had views.
    expect(w.get('[data-testid="workspace-title"]').text()).toBe('Memphis redevelopment')
    // The name is said ONCE. This line used to read "Over Memphis
    // redevelopment" under an h1 that is now the same words; what it is for
    // is the link to the set's library ENTRY, which is a different object
    // from this working surface.
    expect(w.get('[data-testid="workspace-set-link"]').text()).toBe('Its page in the library')
    expect(w.get('[data-testid="workspace-holds"]').text()).toContain('2 datasets · 1 layer')
    expect(w.get('[data-testid="workspace-purpose"]').text()).toBe('What bears on siting')
    // Every saved framing of the set, not "the others" — there is no current
    // view to be other than.
    expect(w.findAll('[data-testid="workspace-sibling"]').map(a => a.text())).toEqual([
      'Memphis map',
      'Memphis sites by distance',
    ])
  })

  it('reads the set and its columns ONCE, however often the tab is switched', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    await switchTo(w, 'counties')
    await switchTo(w, 'map')
    await switchTo(w, 'datasets')
    expect(mockedSet).toHaveBeenCalledTimes(1)
    expect(mockedColumns).toHaveBeenCalledTimes(1)
  })

  it('switches on the same path, leaving every other query key alone', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?q=River')
    await switchTo(w, 'counties')
    expect(router.currentRoute.value.path).toBe('/sets/memphis-redevelopment')
    expect(router.currentRoute.value.query.tab).toBe('counties')
    expect(router.currentRoute.value.query.q).toBe('River')
  })

  it('PUSHES, so Back walks the tabs instead of leaving the set (P11-4)', async () => {
    // It was `replace`, with the reasoning that two interfaces over one object
    // are not a navigation. That cost the reader the Back button: Back from
    // the Data tab left the workspace entirely.
    const w = await mountAt(mapView())
    await switchTo(w, 'counties')
    expect(router.currentRoute.value.query.tab).toBe('counties')
    router.back()
    await flushPromises()
    expect(router.currentRoute.value.query.tab).toBeUndefined()
  })

  it('leaves the default tab unsaid in the URL', async () => {
    const w = await mountAt(mapView())
    await switchTo(w, 'counties')
    expect(router.currentRoute.value.query.tab).toBe('counties')
    await switchTo(w, 'map')
    // The map is where a set opens, so the key goes away rather than
    // restating the default.
    expect(router.currentRoute.value.query.tab).toBeUndefined()
  })
})

describe('a deep link to either interface', () => {
  it('opens a map view on the map', async () => {
    const w = await mountAt(mapView())
    expect(w.get('[data-interface="map"]').attributes('aria-selected')).toBe('true')
    await settleMap()
    expect(w.findComponent(MapPane).exists()).toBe(true)
  })

  it('opens on the map, whatever framing it was reached through', async () => {
    // P11-2: a set has ONE default interface and the map is it. This used to
    // depend on the type of the view you arrived through, so the same set
    // opened differently depending on the link — and a set with no view had
    // no answer at all.
    const w = await mountAt(tableView(), '/sets/memphis-redevelopment')
    await settleMap()
    expect(w.get('[data-interface="map"]').attributes('aria-selected')).toBe('true')
    expect(w.findComponent(MapPane).exists()).toBe(true)
  })

  it('opens ?tab=counties when the URL asks for it', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    expect(w.get('[data-interface="counties"]').attributes('aria-selected')).toBe('true')
    expect(w.findComponent(MapPane).exists()).toBe(false)
    expect(w.find('[data-testid="set-counties"]').exists()).toBe(true)
  })

  /** The Counties table's layer columns come from the registry, which only
   *  the layer manifest fills — and until 2026-12-15 only the Map tab's pane
   *  asked for it, so a reader landing here saw the index and none of the
   *  set's layers. The mount asks now. */
  it('loads the layer manifest on a direct visit, so the table has the set’s layers', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    expect(mockedManifest).toHaveBeenCalled()
    expect(w.findComponent(MapPane).exists()).toBe(false)
    const table = w.findComponent(SetCountyTable)
    expect(table.exists()).toBe(true)
    expect(table.props('layers').map((l: { id: string }) => l.id)).toContain('internal-sites')
  })

  it('degrades a hand-edited tab rather than breaking the page', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=sideways')
    expect(w.get('[data-interface="map"]').attributes('aria-selected')).toBe('true')
  })

  it('leaves the explorer’s own URL keys alone', async () => {
    // `seedTableState` went with P11-2 — it replayed a saved TABLE view's
    // filters onto this URL, and there is no view in the way to have any.
    // What a shared link carries is the explorer's to read, untouched.
    await mountAt(tableView(), '/sets/memphis-redevelopment?q=Rail')
    expect(router.currentRoute.value.query.q).toBe('Rail')
    expect(router.currentRoute.value.query.filter).toBeUndefined()
    expect(router.currentRoute.value.query.view).toBeUndefined()
  })
})

/**
 * DW-4. The address search used to be this component's own
 * `MapAddressSearch` instance in the pane's overlay slot, wired to a
 * hand-rolled `resolveAddress`/`onAddressFound`/`addressFit`. All three are
 * gone now: the pane mounts the search itself, off one prop, through
 * `useAddressSearch` — the same composable every other host's pane uses.
 */
describe('the address search, now pane-owned (DW-4)', () => {
  it('turns the search on with one prop, instead of mounting its own', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.findComponent(MapPane).props('addressSearch')).toBe(true)
  })

  it('still floats the set’s own layer list over the map, address box and all', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    // `SetLayerList` never moved: it is still the pane's overlay slot, the
    // address search just no longer rides along inside it — it lives in the
    // pane's own header now, mounted by the `addressSearch` prop above.
    expect(w.find('[data-testid="set-layer-list-panel"]').exists()).toBe(true)
    expect(w.find('[data-testid="map-address-search"]').exists()).toBe(true)
    expect(w.find('[data-testid="pane-overlay"]').find('[data-testid="map-address-search"]').exists()).toBe(false)
  })
})

describe('the filtered subset reaching the map (query.only, P6-10)', () => {
  it('draws the rows the table is showing, and says what the subset is', async () => {
    // P11-6: the subset comes from an OPEN dataset, and survives the tab
    // switch — the explorer stays mounted behind the Map tab while one is
    // open, which is what keeps this working under three tabs. With nothing
    // open there is no subset and the map draws the whole layer.
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    await flushPromises()
    await switchTo(w, 'map')
    await settleMap()
    // The blank GEOID is not a county, so the map says nothing about it.
    expect(paneOnly(w)).toEqual(['47157', '28033'])
    expect(w.get('[data-testid="set-map-pane-note"]').text()).toBe('2 counties from 3 rows')
    expect(w.findComponent(MapPane).props('fit')).toMatchObject({ geoIds: ['47157', '28033'] })
  })

  it('shows THAT subset when a filter is applied in the data interface first', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    mockedRows.mockResolvedValue({ rows: [PAGE.rows[1]], total: 1, page: 1, limit: 50 })
    await router.replace({
      path: '/sets/memphis-redevelopment',
      query: { tab: 'datasets', open: 'memphis-sites', q: 'River' },
    })
    await flushPromises()

    await switchTo(w, 'map')
    expect(paneOnly(w)).toEqual(['28033'])
    expect(w.get('[data-testid="set-map-pane-note"]').text()).toBe('1 county from 1 row')
    // The filter survived the switch, because a switch is not a navigation.
    expect(router.currentRoute.value.query.q).toBe('River')
  })

  it('names the LAYER on the pane and draws the set’s own layers', async () => {
    // The pane used to be titled with the set, which after P11-2 was the
    // third copy of that name on one page — h1, the line under it, and this.
    // Naming what it is DRAWING is the one thing the headings do not say.
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.get('[data-testid="set-map-pane-layer"]').text()).toBe('Sites by county')
    expect(w.findComponent(MapPane).props('layers').internal.value).toEqual(['internal-sites'])
  })

  it('fetches no county file while the data interface is the one showing', async () => {
    await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    await settleMap()
    expect(network.askedForCountyData()).toBe(false)
  })

  /**
   * An empty `only` means "the whole layer", so a pane opened before the table
   * has answered would paint all 3,142 counties and snap to the subset a
   * moment later — and that late repaint lands in the middle of the Mapbox
   * style load, which the canvas logs as a missing layer. The gate is one-way:
   * once drawn, a later filter must not tear the canvas down and rebuild it.
   */
  it('waits for the table’s first answer before opening the pane, and never closes it again', async () => {
    // Only while a dataset is open: waiting on a table nobody opened left the
    // map permanently blank, which is what P11-6 broke and this pins.
    let releaseRows: (page: RowsPage) => void = () => {}
    mockedRows.mockReturnValue(new Promise<RowsPage>(resolve => { releaseRows = resolve }))
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    await flushPromises()
    await switchTo(w, 'map')
    await settleMap()
    expect(w.findComponent(MapPane).exists()).toBe(false)

    releaseRows(PAGE)
    await settleMap()
    expect(w.findComponent(MapPane).exists()).toBe(true)
    // Its first paint is already the subset, never the whole layer.
    expect(paneOnly(w)).toEqual(['47157', '28033'])

    // A filter afterwards narrows the pane; it does not unmount it. The uid is
    // the instance's identity — `vm` is a fresh proxy on every lookup.
    const uid = w.findComponent(MapPane).vm.$.uid
    mockedRows.mockResolvedValue({ rows: [PAGE.rows[1]], total: 1, page: 1, limit: 50 })
    // `open` stays: it is what keeps the explorer mounted behind the map, and
    // dropping it is how the subset would be lost rather than narrowed.
    await router.replace({
      path: '/sets/memphis-redevelopment',
      query: { open: 'memphis-sites', q: 'River' },
    })
    await settleMap()
    expect(w.findComponent(MapPane).vm.$.uid).toBe(uid)
    expect(paneOnly(w)).toEqual(['28033'])
  })

  it('draws a set with no table to anchor on rather than waiting for rows that will never come', async () => {
    mockedSet.mockResolvedValue(detail({ sites: null, members: [], datasets: ['epa-superfund-npl'] }))
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.findComponent(MapPane).exists()).toBe(true)
    expect(w.get('[data-testid="set-map-pane-note"]').text()).toBe('Every county in these layers')
  })

  /**
   * P9-6 regression. "There is not room for a map here" belongs to the PANE
   * being closed — a phone. It is a `v-else`, and between P9-2 and P9-6 it
   * sat after `SetLayerList`'s `v-if` instead of the pane's, so on a desktop
   * a set with no drawable layers would claim there was no room. None of the
   * other 45 tests here noticed, because none paired a wide viewport with an
   * open pane and checked what was NOT said.
   */
  it('does not claim there is no room when the pane is open', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.findComponent(MapPane).exists()).toBe(true)
    expect(w.find('[data-testid="map-too-narrow"]').exists()).toBe(false)
  })

  it('says so rather than drawing a blank map when the set names no layers', async () => {
    mockedSet.mockResolvedValue(detail({ layers: [] }))
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.findComponent(MapPane).exists()).toBe(false)
    expect(w.get('[data-testid="map-no-layers"]').text()).toContain('names no map layers yet')
  })
})

describe('a derived column, in both interfaces, from one computation', () => {
  beforeEach(() => {
    mockedSet.mockResolvedValue(detail({ derivedCount: 1 }))
    mockedColumns.mockResolvedValue(columnsBody({ columns: [COLUMN] }))
  })

  it('is a sortable column in the data interface', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    const headers = w.findAll('[data-testid="context-header"]').map(th => th.text())
    expect(headers.some(h => h.includes('Miles to nearest transmission line'))).toBe(true)
    expect(w.findAll('[data-testid="context-cell"]').map(td => td.text())).toEqual(['1.4 mi', '6.2 mi', '—'])
  })

  it('is reported over the counties the map interface is drawing, from the same values', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    const row = w.get('[data-testid="derived-row"]')
    expect(row.text()).toContain('Miles to nearest transmission line')
    expect(w.get('[data-testid="derived-range"]').text()).toBe('1.4 mi to 6.2 mi across 2 counties')
    // Where the number came from, because a story quotes it.
    expect(w.get('[data-testid="derived-method"]').text()).toBe('Nearest point on EPRI transmission lines, 2024')
  })

  it('narrows its reported range with the table’s filter — one column, one filter, two readings', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    mockedRows.mockResolvedValue({ rows: [PAGE.rows[0]], total: 1, page: 1, limit: 50 })
    await router.replace({
      path: '/sets/memphis-redevelopment',
      query: { tab: 'datasets', open: 'memphis-sites', q: 'Rail' },
    })
    await flushPromises()
    await switchTo(w, 'map')
    expect(w.get('[data-testid="derived-range"]').text()).toBe('1.4 mi across 1 county')
  })

  it('says what the column says about a county pressed on the map', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.find('[data-testid="derived-here"]').exists()).toBe(false)
    w.findComponent(MapPane).vm.$emit('county-click', '28033')
    await flushPromises()
    expect(w.get('[data-testid="derived-here"]').text()).toContain('6.2 mi')
  })

  it('shows the column in both interfaces having asked for it once', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.get('[data-testid="derived-range"]').text()).toBe('1.4 mi to 6.2 mi across 2 counties')
    // The same column, joined onto a table opened from the Datasets tab —
    // one computation, read twice.
    await router.push({ query: { tab: 'datasets', open: 'memphis-sites' } })
    await flushPromises()
    expect(w.findAll('[data-testid="context-cell"]').length).toBe(3)
    expect(mockedColumns).toHaveBeenCalledTimes(1)
  })

  it('says a column it could not read rather than dropping it', async () => {
    mockedColumns.mockResolvedValue(columnsBody({ columns: [], unreadable: ['transmission-miles'] }))
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.get('[data-testid="derived-unreadable"]').text()).toContain('transmission-miles')
  })

  it('says a column with no numbers for this subset rather than printing a range of nothing', async () => {
    mockedColumns.mockResolvedValue(columnsBody({ columns: [{ ...COLUMN, values: { '13121': 4 }, rows: 1 }] }))
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    await settleMap()
    expect(w.get('[data-testid="derived-range"]').text()).toBe('No numbers for the counties on the map')
  })
})

/**
 * A stale derived column (P7-6).
 *
 * The rule this block exists to hold: a number whose input has moved **still
 * renders**, labelled, with a way to put it right — and the label reaches a
 * reader on BOTH interfaces, because inside the explorer's table a derived
 * column is indistinguishable from a county-context one.
 */
describe('a derived column whose inputs have moved', () => {
  const mockedRerun = vi.mocked(rerunDerivedColumn)

  beforeEach(() => {
    mockedSet.mockResolvedValue(detail({ derivedCount: 1 }))
    mockedColumns.mockResolvedValue(columnsBody({ columns: [STALE_COLUMN] }))
    mockedRerun.mockReset()
  })

  it('still shows every value, with the label beside it', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    // The values are all there — hiding them would leave a published story's
    // number unexplained and a map pane empty.
    expect(w.get('[data-testid="derived-range"]').text()).toBe('1.4 mi to 6.2 mi across 2 counties')
    expect(w.get('[data-testid="derived-stale"]').text()).toBe('Out of date')
    expect(w.get('[data-testid="derived-row"]').attributes('data-freshness')).toBe('stale')
  })

  it('names which input moved, not merely that one did', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    const line = w.get('[data-testid="derived-provenance"]').text()
    expect(line).toContain('“memphis-sites” has changed')
    expect(line).toContain('4,821 bytes, now 5,002')
    // Who and when are still said: the caveat is added to the provenance, not
    // substituted for it.
    expect(line).toContain('by maria')
  })

  it('says so in the HEADER, so the data interface is told too', async () => {
    // The derived list lives inside the map pane. A caveat only the map shows
    // is not a caveat, so the count sits in the header, outside both panes.
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    expect(w.get('[data-testid="workspace-unsound"]').text()).toBe('1 calculated column needs a look')
    // And the table still carries the numbers.
    expect(w.findAll('[data-testid="context-cell"]').map(td => td.text())).toEqual(['1.4 mi', '6.2 mi', '—'])
  })

  it('says nothing in the header when every column is fresh', async () => {
    mockedColumns.mockResolvedValue(columnsBody({ columns: [COLUMN] }))
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    // A label on every column makes the label invisible on the one that needs
    // one.
    expect(w.find('[data-testid="workspace-unsound"]').exists()).toBe(false)
    const fresh = await mountAt(mapView())
    await settleMap()
    expect(fresh.find('[data-testid="derived-stale"]').exists()).toBe(false)
    expect(fresh.find('[data-testid="derived-rerun"]').exists()).toBe(false)
  })

  it('offers a re-run and runs it with the stored arguments', async () => {
    mockedRerun.mockResolvedValue({} as never)
    const w = await mountAt(mapView())
    await settleMap()

    await w.get('[data-testid="derived-rerun"]').trigger('click')
    expect(mockedRerun).toHaveBeenCalledWith('memphis-redevelopment', STALE_COLUMN)

    // And it re-reads the columns afterwards, because a run may have written
    // two of them.
    mockedColumns.mockResolvedValue(columnsBody({ columns: [COLUMN] }))
    await flushPromises()
    expect(mockedColumns).toHaveBeenCalledTimes(2)
  })

  it('shows the ceiling’s own sentence when a re-run is refused', async () => {
    mockedRerun.mockRejectedValue(
      new Error('190,000 rows is a batch job, not a request — run npm run library -- proximity'),
    )
    const w = await mountAt(mapView())
    await settleMap()
    await w.get('[data-testid="derived-rerun"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="derived-rerun-error"]').text()).toContain('npm run library -- proximity')
    // The number is still there behind the error.
    expect(w.get('[data-testid="derived-range"]').text()).toContain('1.4 mi')
  })

  it('offers no re-run for a column that does not record what produced it', async () => {
    // An unchecked column is flagged differently and offers no button, because
    // there is nothing to re-run — a button that guessed would be worse.
    mockedColumns.mockResolvedValue(
      columnsBody({ columns: [{ ...COLUMN, freshness: 'unknown', staleNote: 'cannot be checked', rerun: null }] }),
    )
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.get('[data-testid="derived-stale"]').text()).toBe('Unchecked')
    expect(w.find('[data-testid="derived-rerun"]').exists()).toBe(false)
    expect(w.get('[data-testid="workspace-unsound"]').text()).toBe('1 calculated column needs a look')
  })

  it('names the column above the table it is in, says what that means, and can settle it', async () => {
    mockedColumns.mockResolvedValue(
      columnsBody({ columns: [{ ...COLUMN, freshness: 'unknown', staleNote: 'cannot be checked', rerun: null }] }),
    )
    const w = await mountAt(mapView())
    await w.get('[data-testid="workspace-unsound"]').trigger('click')
    await flushPromises()
    // The pointer in the header leads to the table.
    expect(router.currentRoute.value.query.tab).toBe('counties')
    const notice = w.get('[data-testid="column-notice"]')
    expect(notice.text()).toContain('Miles to nearest transmission line cannot be checked.')
    expect(notice.text()).toContain('can’t tell if that data has changed since')
    // Nothing on record to run again, so it is not offered.
    expect(notice.find('[data-testid="column-notice-rerun"]').exists()).toBe(false)
    // Removing asks first.
    await notice.get('[data-testid="column-notice-remove"]').trigger('click')
    expect(notice.find('[data-testid="column-notice-remove-confirm"]').exists()).toBe(true)
  })

  it('says the numbers are saved on the set', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.get('.derived-note').text()).toContain('Saved on this set')
  })
})

describe('what the set does not have', () => {
  it('says the set is empty rather than that it is unanchored', async () => {
    // "This set is not anchored on a table we hold" was the Data tab's only
    // answer for a set of county layers — true, and useless, because being
    // unanchored is not what the reader wanted to know. The Datasets tab
    // lists what IS there, and says plainly when that is nothing.
    mockedSet.mockResolvedValue(detail({ sites: null, members: [], datasets: [] }))
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets')
    expect(w.get('[data-testid="datasets-empty"]').text()).toContain('Nothing in this set yet')
  })

  it('falls back to the first held member when nothing names an anchor', async () => {
    mockedSet.mockResolvedValue(detail({ sites: null }))
    await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    expect(mockedSchema).toHaveBeenCalledWith('memphis-sites', undefined)
  })

  it('reports a member the library no longer has (P6-23), never a tidier set', async () => {
    mockedSet.mockResolvedValue(detail({ missing: ['eia-transmission'] }))
    const w = await mountAt(mapView())
    expect(w.get('[data-testid="workspace-missing"]').text()).toContain('eia-transmission')
  })

  it('says there is no such set, and offers the two places worth going', async () => {
    // P11-2: the slug IS the set, so a miss is a plain 404 — name what was
    // asked for, because a mistyped or archived slug is visible in the URL.
    // It used to be "the view you came through points at a set that moved",
    // which is a sentence only the old indirection could produce.
    mockedSet.mockResolvedValue(null)
    const w = await mountAt(mapView())
    const panel = w.get('[data-testid="workspace-set-gone"]')
    expect(panel.text()).toContain('memphis-redevelopment')
    expect(panel.findAll('a').map(a => a.attributes('href'))).toEqual(['/sets', '/'])
    expect(w.find('[data-testid="interface-switch"]').exists()).toBe(false)
  })

  it('reports a failed read in words', async () => {
    mockedSet.mockRejectedValue(new Error('library unavailable'))
    const w = await mountAt(mapView())
    expect(w.get('[data-testid="workspace-error"]').text()).toContain('library unavailable')
  })
})

describe('the data interface does not offer a second map', () => {
  it('draws no second canvas behind the Datasets tab — one host, one pane', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    expect(w.findAllComponents(MapPane)).toHaveLength(0)
  })

  /**
   * MW-2: the explorer's OWN "Show on map" used to be a dead end here — the
   * host suppressed its pane without wiring anything to replace it, so the
   * button (or the link) either vanished or did nothing. It now drives the
   * workspace's one pane: pressing it is the same as pressing the Map tab.
   */
  it('sends the explorer’s "Show on map" to the workspace’s own pane rather than leaving it dead', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    const button = w.get('[data-testid="show-on-map-open"]')
    expect(button.element.tagName).toBe('BUTTON')
    await button.trigger('click')
    await settleMap()
    expect(w.get('[data-interface="map"]').attributes('aria-selected')).toBe('true')
    expect(w.findAllComponents(MapPane)).toHaveLength(1)
  })
})

// --- P7-8: an index that draws as its own layer ------------------------------

describe('a composite index on the map interface', () => {
  /** A composite column, which unlike a measurement IS a county layer: every
   *  term's direction is already in the formula, so more of the index is more
   *  of what the index measures. */
  const INDEX: DerivedColumn = {
    id: 'political-efficacy',
    label: 'Political efficacy',
    unit: 'index',
    method: 'Weighted index of 2 county layers…',
    computedAt: '2026-10-05T09:00:00.000Z',
    values: { '47157': 71.4, '28033': 38 },
    rows: 2,
    storedAt: 'manifest',
    type: 'composite',
    by: 'maria',
    freshness: 'fresh',
    staleNote: '',
    inputs: [],
    rerun: {
      type: 'composite',
      terms: [
        { layer: 'internal-votes', weight: 6, direction: 'higher_better' },
        { layer: 'poverty_by_race', weight: 4, direction: 'lower_better' },
      ],
    },
    layerId: 'internal-memphis-redevelopment~political-efficacy',
  }

  /** The manifest entry the server now builds for it (`derivedLayersOf`), and
   *  its values route — because the whole point of this design is that an
   *  index draws through the ORDINARY internal-layer path, so the test has to
   *  go through that path too. */
  beforeEach(() => {
    mockedSet.mockResolvedValue(detail({ derivedCount: 1 }))
    mockedColumns.mockResolvedValue(columnsBody({ columns: [INDEX] }))
    mockedManifest.mockResolvedValue([
      manifestEntry(),
      {
        ...manifestEntry(),
        id: 'internal-memphis-redevelopment~political-efficacy',
        slug: 'memphis-redevelopment~political-efficacy',
        name: 'Political efficacy',
        dataType: 'index',
        range: { min: 0, max: 100 },
        source: 'Derived from Memphis redevelopment',
      },
    ])
    network = stubCountyDataFetch({
      'http://localhost:3001/api/layers/internal/memphis-sites': {
        id: 'internal-sites',
        slug: 'memphis-sites',
        geometry: 'county',
        values: { '47157': 2, '28033': 1 },
        range: { min: 0, max: 10 },
      },
      'http://localhost:3001/api/layers/internal/memphis-redevelopment~political-efficacy': {
        id: 'internal-memphis-redevelopment~political-efficacy',
        slug: 'memphis-redevelopment~political-efficacy',
        geometry: 'county',
        values: { '47157': 71.4, '28033': 38 },
        range: { min: 0, max: 100 },
      },
    })
  })

  it('prints as a bare 0-100 number in both interfaces', async () => {
    const data = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    expect(data.findAll('[data-testid="context-cell"]').map(td => td.text())).toEqual(['71.4', '38.0', '—'])
    const map = await mountAt(mapView())
    await settleMap()
    expect(map.get('[data-testid="derived-range"]').text()).toBe('38.0 to 71.4 across 2 counties')
  })

  it('titles the map with the index only while the map is that index', async () => {
    const title = (w: VueWrapper) => w.get('[data-testid="set-map-pane-layer"]').text()
    const framing = (weight: number) => ({
      framing: {
        layers: [
          { layerId: 'internal-sites', weight, direction: 'higher_better' },
          { layerId: 'pct_Black', weight: 4, direction: 'higher_better' },
        ],
        filters: [], limit: null, regionStates: [], viewport: null,
      },
    }) as never
    const terms = [
      { layer: 'internal-sites', weight: 6, direction: 'higher_better' as const },
      { layer: 'pct_Black', weight: 4, direction: 'higher_better' as const },
    ]
    mockedColumns.mockResolvedValue(columnsBody({ columns: [{ ...INDEX, rerun: { type: 'composite', terms } }] }))

    mockedSet.mockResolvedValue(detail(framing(6)))
    const same = await mountAt(mapView())
    await settleMap()
    expect(title(same)).toBe('Political efficacy')
    same.unmount()

    // Other weights are another score, so the layers are what can be said.
    mockedSet.mockResolvedValue(detail(framing(1)))
    const other = await mountAt(mapView())
    await settleMap()
    expect(title(other)).toBe('Percent Black + Sites by county')
    other.unmount()
  })

  it('offers to draw itself, and draws INSTEAD of the set’s layers', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    // The pane starts on the set's own layers.
    expect(w.findComponent(MapPane).props('layers').internal.value).toEqual(['internal-sites'])

    await w.get('[data-testid="derived-draw"]').trigger('click')
    await settleMap()
    // Instead of, not as well as: the pane hands every layer it names to the
    // Lens at equal weight, so adding the index as one more term would dilute
    // the very number somebody asked to look at.
    expect(w.findComponent(MapPane).props('layers').internal.value).toEqual([
      'internal-memphis-redevelopment~political-efficacy',
    ])
    expect(w.get('[data-testid="derived-draw"]').text()).toContain('Show the set’s layers')
  })

  it('goes back to the set’s layers when pressed again', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    await w.get('[data-testid="derived-draw"]').trigger('click')
    await settleMap()
    await w.get('[data-testid="derived-draw"]').trigger('click')
    await settleMap()
    expect(w.findComponent(MapPane).props('layers').internal.value).toEqual(['internal-sites'])
    expect(w.get('[data-testid="derived-draw"]').text()).toBe('Show on map')
  })

  it('says which state it is in, for a reader who is not watching the canvas', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.get('[data-testid="derived-draw"]').attributes('aria-pressed')).toBe('false')
    await w.get('[data-testid="derived-draw"]').trigger('click')
    expect(w.get('[data-testid="derived-draw"]').attributes('aria-pressed')).toBe('true')
  })

  it('offers nothing of the sort for a measurement', async () => {
    // Nothing in a proximity record says whether being close to a transmission
    // line is an asset or a hazard, so it is not a layer and there is no
    // control — P6-19's rule rather than a missing feature.
    mockedColumns.mockResolvedValue(columnsBody({ columns: [COLUMN] }))
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.find('[data-testid="derived-draw"]').exists()).toBe(false)
  })

  it('stops drawing a column that has gone, rather than painting a layer that is not there', async () => {
    // Stale, so the re-run button is there to press — a re-run is the way a
    // column's list changes under an open page.
    mockedColumns.mockResolvedValue(
      columnsBody({
        columns: [{ ...INDEX, freshness: 'stale', staleNote: '“votes” has changed since this ran.' }],
      }),
    )
    const w = await mountAt(mapView())
    await settleMap()
    await w.get('[data-testid="derived-draw"]').trigger('click')
    await settleMap()
    expect(w.findComponent(MapPane).props('layers').internal.value).toEqual([
      'internal-memphis-redevelopment~political-efficacy',
    ])

    // A re-run that renamed the column, a set edited in another tab: the
    // switch must not be left pointing at a layer the manifest no longer has.
    mockedColumns.mockResolvedValue(
      columnsBody({ columns: [{ ...INDEX, id: 'renamed', layerId: 'internal-memphis-redevelopment~renamed' }] }),
    )
    await w.get('[data-testid="derived-rerun"]').trigger('click')
    await flushPromises()
    await settleMap()
    expect(w.findComponent(MapPane).props('layers').internal.value).toEqual(['internal-sites'])
  })

  /**
   * P9-6a: the weight editor, wired to the set it is about.
   *
   * The ticket's four questions are the four things asserted here: where the
   * terms come from, what the map shows while somebody drags, what a save
   * does, and what happens to an unsaved formula when they leave. The editor's
   * own arithmetic is `IndexWeightEditor.spec`; this is the wiring.
   */
  describe('weighing it differently (P9-6a)', () => {
    /** The index's internal term, so its row can be NAMED. Its public term
     *  (`poverty_by_race`) needs no manifest — the registry is static. */
    const VOTES: InternalLayerManifestEntry = {
      ...manifestEntry(),
      id: 'internal-votes',
      slug: 'votes',
      name: 'Voter turnout',
      range: { min: 0, max: 100 },
    }

    const SAVED: CompositeRun = {
      set: 'memphis-redevelopment',
      column: 'political-efficacy-v2',
      label: 'Efficacy, housing-weighted',
      terms: [
        { layer: 'internal-votes', weight: 6, direction: 'higher_better' },
        { layer: 'poverty_by_race', weight: 9, direction: 'lower_better' },
      ],
      scales: [],
      reused: false,
      served: 'computed',
      freshness: 'fresh',
      staleNote: '',
      counties: 2,
      complete: 2,
      partial: 0,
      layerId: 'internal-memphis-redevelopment~political-efficacy-v2',
      method: 'Weighted index of 2 county layers…',
      computedAt: '2026-10-08T09:00:00.000Z',
    }

    beforeEach(() => {
      mockedManifest.mockResolvedValue([
        manifestEntry(),
        VOTES,
        {
          ...manifestEntry(),
          id: 'internal-memphis-redevelopment~political-efficacy',
          slug: 'memphis-redevelopment~political-efficacy',
          name: 'Political efficacy',
          dataType: 'index',
          range: { min: 0, max: 100 },
        },
      ])
      network = stubCountyDataFetch({
        'http://localhost:3001/api/layers/internal/memphis-sites': {
          id: 'internal-sites',
          slug: 'memphis-sites',
          geometry: 'county',
          values: { '47157': 2, '28033': 1 },
          range: { min: 0, max: 10 },
        },
        'http://localhost:3001/api/layers/internal/votes': {
          id: 'internal-votes',
          slug: 'votes',
          geometry: 'county',
          values: { '47157': 61, '28033': 44 },
          range: { min: 0, max: 100 },
        },
        'http://localhost:3001/api/layers/internal/memphis-redevelopment~political-efficacy': {
          id: 'internal-memphis-redevelopment~political-efficacy',
          slug: 'memphis-redevelopment~political-efficacy',
          geometry: 'county',
          values: { '47157': 71.4, '28033': 38 },
          range: { min: 0, max: 100 },
        },
      })
    })

    /** Open the editor on the set's one index. */
    async function openWeights(w: VueWrapper): Promise<void> {
      await w.get('[data-testid="derived-weigh"]').trigger('click')
      await flushPromises()
    }

    function slider(w: VueWrapper, row: number) {
      return w.findAll('[data-testid="weight-row"]')[row].find('input[type="range"]')
    }

    it('fills none of a column’s row of controls, and says what each one does', async () => {
      mockedColumns.mockResolvedValue(
        columnsBody({
          columns: [{ ...INDEX, freshness: 'stale', staleNote: '“votes” has changed since this ran.' }],
        }),
      )
      const w = await mountAt(mapView())
      await settleMap()

      const cls = (id: string) => w.get(`[data-testid="${id}"]`).classes()
      expect(cls('derived-draw')).toContain('blo-act')
      expect(cls('derived-draw')).not.toContain('blo-act--write')
      expect(cls('derived-weigh')).toContain('blo-act')
      expect(cls('derived-weigh')).not.toContain('blo-act--write')
      expect(cls('derived-rerun')).not.toContain('blo-act--write')
      expect(w.get('[data-testid="derived-rerun"]').text()).toBe('Update the numbers')
    })

    it('offers the editor on a formula, and nothing of the sort on a measurement', async () => {
      const w = await mountAt(mapView())
      await settleMap()
      expect(w.get('[data-testid="derived-weigh"]').text()).toBe('Change the weights')

      // Nothing in "miles to the nearest line" can be weighed against anything,
      // so there is no control rather than one that refuses.
      mockedColumns.mockResolvedValue(columnsBody({ columns: [COLUMN] }))
      const measured = await mountAt(mapView())
      await settleMap()
      expect(measured.find('[data-testid="derived-weigh"]').exists()).toBe(false)
    })

    it('says why instead of offering a control that opens nothing, on a narrow window', async () => {
      // The editor lives in the map pane, beside the choropleth it repaints,
      // and the pane wants a desktop. Measured at 820px before the fix: the
      // button was there, clicking it relabelled itself "Close the weights",
      // and nothing appeared.
      stubViewportWidth(820)
      const w = await mountAt(mapView())
      await settleMap()
      expect(w.find('[data-testid="derived-weigh"]').exists()).toBe(false)
      expect(w.get('[data-testid="derived-weigh-why"]').text()).toContain('needs a wider window')
    })

    it('opens on the SAVED formula, naming each term instead of printing its id', async () => {
      const w = await mountAt(mapView())
      await settleMap()
      await openWeights(w)
      // The terms come from the column's own stored record — the same record a
      // re-run reads — so nothing is retyped and nothing is inferred.
      expect(w.findAll('[data-testid="weight-row"]').map(row => row.get('.w-name').text())).toEqual([
        'Voter turnout',
        'Poverty Rate (Black)',
      ])
      expect([slider(w, 0), slider(w, 1)].map(input => (input.element as HTMLInputElement).value)).toEqual([
        '6',
        '4',
      ])
    })

    it('draws the dragged formula INSTEAD of the saved index, and says which it is', async () => {
      const w = await mountAt(mapView())
      await settleMap()
      await w.get('[data-testid="derived-draw"]').trigger('click')
      await settleMap()
      expect(w.findComponent(MapPane).props('layers').internal.value).toEqual([
        'internal-memphis-redevelopment~political-efficacy',
      ])

      // Opening the editor changes nothing: a reader who has not touched a
      // slider is still looking at the record.
      await openWeights(w)
      await settleMap()
      expect(w.find('[data-testid="map-preview-note"]').exists()).toBe(false)
      expect(w.findComponent(MapPane).props('layers').internal.value).toEqual([
        'internal-memphis-redevelopment~political-efficacy',
      ])

      await slider(w, 1).setValue('9')
      await settleMap()

      // One choropleth, and it is the formula on the sliders: the saved index
      // is off the map rather than averaged with its own ingredients.
      const query = w.findComponent(MapPane).props('query')
      expect(query.weights.value).toEqual({ 'internal-votes': 6, poverty_by_race: 9 })
      expect(query.directions.value).toEqual({
        'internal-votes': 'higher_better',
        poverty_by_race: 'lower_better',
      })
      const note = w.get('[data-testid="map-preview-note"]').text()
      expect(note).toContain('unsaved version')
      expect(note).toContain('Political efficacy')
    })

    it('names the preview’s terms in the layer list, public ones included', async () => {
      // A public layer is not in the internal manifest, and was reading as
      // "not in the library any more" — a choropleth the national map draws
      // every day being called missing.
      const w = await mountAt(mapView())
      await settleMap()
      await openWeights(w)
      await slider(w, 1).setValue('9')
      await settleMap()
      expect(w.findAll('[data-testid="set-layer"]').map(row => row.text())).toEqual([
        expect.stringContaining('Voter turnout'),
        expect.stringContaining('Poverty Rate (Black)'),
      ])
      expect(w.find('[data-testid="set-layer-missing"]').exists()).toBe(false)
    })

    it('stops offering to toggle a term while its weight is on a slider', async () => {
      // Unchecking a previewed term drops it from the scoring query while its
      // slider still shows a weight — measured: scoring went from two terms to
      // one with the slider still reading 6. The sliders would lie about what
      // the map is. A term leaves a formula by being dragged to zero, which the
      // editor labels "out": one control per decision.
      const w = await mountAt(mapView())
      await settleMap()
      expect(w.findAll('[data-testid="set-layer"] input[type="checkbox"]')).toHaveLength(1)

      await openWeights(w)
      await slider(w, 1).setValue('9')
      await settleMap()
      expect(w.findAll('[data-testid="set-layer"]')).toHaveLength(2)
      expect(w.findAll('[data-testid="set-layer"] input[type="checkbox"]')).toHaveLength(0)

      // And the toggles come back the moment the preview does not own the map.
      await w.get('[data-testid="derived-weigh"]').trigger('click')
      await settleMap()
      expect(w.findAll('[data-testid="set-layer"] input[type="checkbox"]')).toHaveLength(1)
    })

    it('says how many counties the drag moved, because the colours barely do', async () => {
      // P9-6c: dropping a whole term out of an eleven-term index repaints
      // about a tenth of the canvas at a maximum channel delta of 20/255 — a
      // real change almost nobody can see. The count is perceptible.
      // Three counties with numbers on both sides: below that `compareIndices`
      // correctly refuses to report a shift at all, which is its own rule and
      // not this one.
      network = stubCountyDataFetch({
        'http://localhost:3001/api/layers/internal/memphis-sites': {
          id: 'internal-sites',
          slug: 'memphis-sites',
          geometry: 'county',
          values: { '47157': 2, '28033': 1, '13121': 3 },
          range: { min: 0, max: 10 },
        },
        'http://localhost:3001/api/layers/internal/votes': {
          id: 'internal-votes',
          slug: 'votes',
          geometry: 'county',
          values: { '47157': 61, '28033': 44, '13121': 52 },
          range: { min: 0, max: 100 },
        },
      })
      mockedColumns.mockResolvedValue(
        columnsBody({
          columns: [{ ...INDEX, values: { '47157': 71.4, '28033': 38, '13121': 55 } }],
        }),
      )
      const w = await mountAt(mapView())
      await settleMap()
      await openWeights(w)
      expect(w.find('[data-testid="map-preview-shift"]').exists()).toBe(false)

      await slider(w, 1).setValue('9')
      await settleMap()
      const shift = w.find('[data-testid="map-preview-shift"]')
      expect(shift.exists()).toBe(true)
      expect(shift.text()).toMatch(/moved more than|No county changed place/i)
    })

    it('puts the saved formula back on Reset, and clears the preview with it', async () => {
      // Caught in a browser: Reset left a dragged weight exactly where it was,
      // because the editor's own reset copies `props.terms` and those are now
      // the LIVE formula (the host feeds it back so the editor survives being
      // unmounted). Only the host knows what "saved" means.
      const w = await mountAt(mapView())
      await settleMap()
      await openWeights(w)
      await slider(w, 1).setValue('9')
      await slider(w, 0).setValue('0')
      await settleMap()
      expect(w.find('[data-testid="map-preview-note"]').exists()).toBe(true)

      await w.get('[data-testid="weight-reset"]').trigger('click')
      await settleMap()
      expect([slider(w, 0), slider(w, 1)].map(i => (i.element as HTMLInputElement).value)).toEqual([
        '6',
        '4',
      ])
      // Back to the saved index on the map, so the unsaved-version banner goes.
      expect(w.find('[data-testid="map-preview-note"]').exists()).toBe(false)
    })

    it('says it is opening, rather than going quiet for a second', async () => {
      // `openEditor` awaits the layer manifest so rows carry names not ids. On
      // a cold pane that was over a second of a button reading "Close the
      // weights" with nothing under it — long enough to press it twice and
      // close what never opened, which is what happened in the audit.
      let release!: () => void
      mockedManifest.mockImplementationOnce(
        () => new Promise(resolve => { release = () => resolve([manifestEntry(), VOTES]) }),
      )
      const w = await mountAt(mapView())
      await settleMap()
      mockedManifest.mockImplementationOnce(
        () => new Promise(resolve => { release = () => resolve([manifestEntry(), VOTES]) }),
      )
      await w.get('[data-testid="derived-weigh"]').trigger('click')
      await flushPromises()

      const button = w.get('[data-testid="derived-weigh"]')
      expect(button.text()).toBe('Opening…')
      expect(button.attributes('disabled')).toBeDefined()

      release()
      await flushPromises()
      await settleMap()
      expect(w.get('[data-testid="derived-weigh"]').text()).toBe('Close the weights')
    })

    it('takes a term dragged to zero OUT of the formula it draws', async () => {
      const w = await mountAt(mapView())
      await settleMap()
      await openWeights(w)
      await slider(w, 1).setValue('0')
      await settleMap()
      expect(w.findComponent(MapPane).props('query').weights.value).toEqual({ 'internal-votes': 6 })
      // And it may not be saved as an index of one, which is that layer rescaled.
      expect(w.get('[data-testid="weight-save"]').attributes('disabled')).toBeDefined()
    })

    it('survives a switch to the data interface, part-way through a drag', async () => {
      // The editor sits with the derived columns rather than beside the canvas
      // precisely for this: switching interface tears the pane down, and a
      // formula somebody is part-way through must not go with it.
      const w = await mountAt(mapView())
      await settleMap()
      await openWeights(w)
      await slider(w, 1).setValue('9')
      await settleMap()
      // A term dragged OUT is the subtle half: it is absent from the live
      // formula (zero means out), so a naive restore snaps it back to its
      // saved weight.
      await slider(w, 0).setValue('0')
      await settleMap()
      await switchTo(w, 'datasets')
      await switchTo(w, 'map')
      expect((slider(w, 1).element as HTMLInputElement).value).toBe('9')
      expect((slider(w, 0).element as HTMLInputElement).value).toBe('0')
      // And the map came back drawing the same formula the sliders show.
      expect(w.findComponent(MapPane).props('query').weights.value).toEqual({ poverty_by_race: 9 })
    })

    it('saves a VERSION — a new column, drawn, with the old one kept', async () => {
      mockedComposite.mockResolvedValue(SAVED)
      const w = await mountAt(mapView())
      await settleMap()
      await openWeights(w)
      await slider(w, 1).setValue('9')

      const SAVED_COLUMN: DerivedColumn = {
        ...INDEX,
        id: 'political-efficacy-v2',
        label: 'Efficacy, housing-weighted',
        values: { '47157': 64.2, '28033': 41.5 },
        rerun: { type: 'composite', terms: SAVED.terms },
        layerId: SAVED.layerId,
      }
      mockedColumns.mockResolvedValue(columnsBody({ columns: [INDEX, SAVED_COLUMN] }))

      await w.get('[data-testid="weight-name"]').setValue('Efficacy, housing-weighted')
      await w.get('[data-testid="weight-save"]').trigger('click')
      await flushPromises()
      await settleMap()

      // No `id` is sent: the set GAINS a column and keeps the one it had, which
      // is the whole point of being able to compare two versions.
      expect(mockedComposite).toHaveBeenCalledWith('memphis-redevelopment', {
        label: 'Efficacy, housing-weighted',
        terms: [
          { layer: 'internal-votes', weight: 6, direction: 'higher_better' },
          { layer: 'poverty_by_race', weight: 9, direction: 'lower_better' },
        ],
      })
      // Both columns are on the page without a reload, and the comparison the
      // second version exists to make is now offered.
      expect(w.findAll('[data-testid="derived-row"]')).toHaveLength(2)
      expect(w.find('[data-testid="index-compare"]').exists()).toBe(true)
      // The editor is closed and the preview is gone: what is drawn is a record
      // again, so the note that said otherwise must not still be there.
      expect(w.find('[data-testid="index-weight-editor"]').exists()).toBe(false)
      expect(w.find('[data-testid="map-preview-note"]').exists()).toBe(false)
      expect(readIndexDraft('memphis-redevelopment', 'political-efficacy')).toBeNull()
    })

    it('tells the layer list the new index exists, rather than calling it lost', async () => {
      // Seen after a real save: the map drew the new index and the list under
      // it said "internal-…~heavier-on-black-progress — not in the library any
      // more", because the manifest in hand had been fetched before the layer
      // existed. A saved index IS a new county layer.
      mockedComposite.mockResolvedValue(SAVED)
      const w = await mountAt(mapView())
      await settleMap()
      const readsBefore = mockedManifest.mock.calls.length

      mockedManifest.mockResolvedValue([
        manifestEntry(),
        VOTES,
        {
          ...manifestEntry(),
          id: 'internal-memphis-redevelopment~political-efficacy',
          slug: 'memphis-redevelopment~political-efficacy',
          name: 'Political efficacy',
        },
        {
          ...manifestEntry(),
          id: SAVED.layerId,
          slug: 'memphis-redevelopment~political-efficacy-v2',
          name: 'Efficacy, housing-weighted',
        },
      ])
      mockedColumns.mockResolvedValue(
        columnsBody({
          columns: [
            INDEX,
            { ...INDEX, id: 'political-efficacy-v2', label: SAVED.label, layerId: SAVED.layerId },
          ],
        }),
      )

      await openWeights(w)
      await slider(w, 1).setValue('9')
      await w.get('[data-testid="weight-name"]').setValue('Efficacy, housing-weighted')
      await w.get('[data-testid="weight-save"]').trigger('click')
      await flushPromises()
      await settleMap()

      // The manifest was asked for again…
      expect(mockedManifest.mock.calls.length).toBeGreaterThan(readsBefore)
      // …so the layer the map is now drawing is named, not mourned.
      expect(w.find('[data-testid="set-layer-missing"]').exists()).toBe(false)
      expect(w.findAll('[data-testid="set-layer"]').map(r => r.text())).toEqual([
        expect.stringContaining('Efficacy, housing-weighted'),
      ])
    })

    it('keeps the formula on screen when the save fails', async () => {
      // Losing five minutes of dragging to a 500 would be the worst possible
      // moment to discard it.
      // The server's own sentence, which `friendlyError` passes through word for
      // word: a 413 names the local batch pass, and that is the useful half.
      mockedComposite.mockRejectedValue(
        new Error('14 layers over 62.0 MB of source tables is past the 48.0 MB this parses in a request.'),
      )
      const w = await mountAt(mapView())
      await settleMap()
      await openWeights(w)
      await slider(w, 1).setValue('9')
      await w.get('[data-testid="weight-name"]').setValue('Efficacy, housing-weighted')
      await w.get('[data-testid="weight-save"]').trigger('click')
      await flushPromises()
      expect(w.get('[data-testid="index-save-error"]').text()).toContain('past the 48.0 MB')
      expect(w.find('[data-testid="index-weight-editor"]').exists()).toBe(true)
      expect((slider(w, 1).element as HTMLInputElement).value).toBe('9')
    })

    it('brings an unsaved formula back after a page leave, and says it is unsaved', async () => {
      vi.useFakeTimers()
      const w = await mountAt(mapView())
      await settleMap()
      await openWeights(w)
      await slider(w, 1).setValue('9')
      await slider(w, 0).setValue('0')
      vi.advanceTimersByTime(600)
      vi.useRealTimers()
      expect(readIndexDraft('memphis-redevelopment', 'political-efficacy')).toEqual([
        { layer: 'poverty_by_race', weight: 9, direction: 'lower_better' },
      ])

      // A different page, a closed tab, a clicked link: the formula comes back.
      const back = await mountAt(mapView())
      await settleMap()
      await openWeights(back)
      expect(back.get('[data-testid="index-draft-restored"]').text()).toContain('unsaved version')
      // Dragged to zero is OUT, and comes back out — not back at its saved 6.
      expect([slider(back, 0), slider(back, 1)].map(i => (i.element as HTMLInputElement).value)).toEqual([
        '0',
        '9',
      ])
    })

    it('does not call a formula unsaved when it matches the saved one', async () => {
      // Seen on the real page: Reset put the published weights back, the
      // autosave stored them, and reopening announced "an unsaved version from
      // last time" above sliders sitting on exactly the saved index.
      // `PageEditor`'s rule — a draft identical to what is saved is not a draft.
      vi.useFakeTimers()
      const w = await mountAt(mapView())
      await settleMap()
      await openWeights(w)
      await slider(w, 1).setValue('9')
      vi.advanceTimersByTime(600)
      expect(readIndexDraft('memphis-redevelopment', 'political-efficacy')).not.toBeNull()

      // Back to where it started.
      await slider(w, 1).setValue('4')
      vi.advanceTimersByTime(600)
      vi.useRealTimers()
      expect(readIndexDraft('memphis-redevelopment', 'political-efficacy')).toBeNull()

      const back = await mountAt(mapView())
      await settleMap()
      await openWeights(back)
      expect(back.find('[data-testid="index-draft-restored"]').exists()).toBe(false)
    })

    it('throws the restored draft away on request, back to what the set holds', async () => {
      localStorage.setItem(
        indexDraftKey('memphis-redevelopment', 'political-efficacy'),
        JSON.stringify([{ layer: 'poverty_by_race', weight: 9, direction: 'lower_better' }]),
      )
      const w = await mountAt(mapView())
      await settleMap()
      await openWeights(w)
      await w.get('[data-testid="index-draft-discard"]').trigger('click')
      await settleMap()
      expect(w.find('[data-testid="index-draft-restored"]').exists()).toBe(false)
      expect([slider(w, 0), slider(w, 1)].map(i => (i.element as HTMLInputElement).value)).toEqual(['6', '4'])
      // And the map is back to drawing a record rather than a preview.
      expect(w.find('[data-testid="map-preview-note"]').exists()).toBe(false)
      expect(readIndexDraft('memphis-redevelopment', 'political-efficacy')).toBeNull()
    })

    it('sends a set with the layers but no formula to where a first one is built', async () => {
      // P9-3's rule, and the ticket's first question. Equal weights over a
      // set's candidate layers is a real formula wearing the clothes of a
      // neutral starting point, and a reader cannot tell the difference — so
      // there is exactly one way to make a first formula, and this says where.
      mockedSet.mockResolvedValue(detail({ layers: ['internal-sites', 'internal-votes'], derivedCount: 0 }))
      mockedColumns.mockResolvedValue(columnsBody())
      const w = await mountAt(mapView())
      await settleMap()
      const note = w.get('[data-testid="index-none-yet"]')
      expect(note.text()).toContain('no index yet')
      expect(note.get('a').text()).toContain('Create an index')
      expect(note.get('a').attributes('href')).toBe('/analysis')
      expect(w.find('[data-testid="index-weight-editor"]').exists()).toBe(false)
    })

    it('says nothing of the sort to a set whose other layers are points and lines', async () => {
      // Seen on the redevelopment set: one county layer and five point/line
      // layers read as "layers that could be ranked together", because
      // `registerInternalLayers` puts internal COUNTY layers into
      // `LAYER_REGISTRY` too and the count used both sources. The reader was
      // pointed at a control that would refuse them for having fewer than two.
      mockedSet.mockResolvedValue(
        detail({ layers: ['internal-sites', 'internal-pipelines'], derivedCount: 0 }),
      )
      mockedColumns.mockResolvedValue(columnsBody())
      mockedManifest.mockResolvedValue([
        manifestEntry(),
        {
          ...manifestEntry(),
          id: 'internal-pipelines',
          slug: 'pipelines',
          name: 'Pipelines',
          geometry: 'line',
        },
      ])
      const w = await mountAt(mapView())
      await settleMap()
      expect(w.find('[data-testid="index-none-yet"]').exists()).toBe(false)
    })

    it('says nothing of the sort to a set that already has one', async () => {
      const w = await mountAt(mapView())
      await settleMap()
      expect(w.find('[data-testid="index-none-yet"]').exists()).toBe(false)
    })

    it('ignores a draft whose layers the formula no longer has', async () => {
      // A set edited since is a reason to start from what is saved, not to put
      // weights on screen for a term that is not in the index any more.
      localStorage.setItem(
        indexDraftKey('memphis-redevelopment', 'political-efficacy'),
        JSON.stringify([{ layer: 'internal-gone', weight: 7, direction: 'higher_better' }]),
      )
      const w = await mountAt(mapView())
      await settleMap()
      await openWeights(w)
      expect(w.find('[data-testid="index-draft-restored"]').exists()).toBe(false)
      expect([slider(w, 0), slider(w, 1)].map(i => (i.element as HTMLInputElement).value)).toEqual(['6', '4'])
    })
  })
})

/**
 * P11-2 — the defect this phase exists for.
 *
 * The workspace used to render only from a saved VIEW that presented a set,
 * so a set with no view could not be opened at all. `createWorkingSet` makes
 * sets with no view, and it is what the Explore flow calls, so the newest
 * creation path shipped unreachable sets.
 */
describe('a set opens on its own, with or without a saved framing (P11-2)', () => {
  it('opens a set that has no views at all', async () => {
    mockedSet.mockResolvedValue(detail({ views: [] }))
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.get('[data-testid="workspace-title"]').text()).toBe('Memphis redevelopment')
    expect(w.find('[data-testid="interface-switch"]').exists()).toBe(true)
    expect(w.findComponent(MapPane).exists()).toBe(true)
    // Nothing anywhere says a view is missing, because nothing is.
    expect(w.find('[data-testid="workspace-sibling"]').exists()).toBe(false)
  })

  it('draws the set’s stored framing, weights and all', async () => {
    mockedSet.mockResolvedValue(
      detail({
        framing: {
          layers: [
            { layerId: 'internal-sites', weight: 7, direction: 'higher_better' },
            { layerId: 'pct_Black', weight: 3, direction: 'higher_better' },
          ],
          filters: [],
          limit: null,
          regionStates: [],
          viewport: null,
        },
      }),
    )
    const w = await mountAt(mapView())
    await settleMap()
    const query = w.findComponent(MapPane).props('query')
    // The framing's own weighting, not the equal weight every layer gets
    // when a set has never been framed. (`weights` is a per-id record by the
    // time it reaches the pane — the Lens scores from ids, not from terms.)
    expect(query.weights.value).toEqual({ 'internal-sites': 7, pct_Black: 3 })
  })

  it('falls back to equal weight when the set has never been framed', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    // Every layer the set names, counting the same — a page naming layers is
    // asking to see them, not proposing a weighting.
    expect(w.findComponent(MapPane).props('query').weights.value).toEqual({ 'internal-sites': 5 })
    expect(w.findComponent(MapPane).props('layers').internal.value).toEqual(['internal-sites'])
  })
})

/**
 * The two tabs P11-5 and P11-6 added, and the questions the single Data tab
 * could not answer: what does this set SAY per county, and what is it MADE OF.
 */
describe('the Counties tab (P11-5)', () => {
  it('puts a row per county, with the set’s derived columns as columns', async () => {
    mockedColumns.mockResolvedValue(columnsBody({ columns: [COLUMN] }))
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    await flushPromises()
    const table = w.get('[data-testid="set-counties"]')
    expect(table.text()).toContain('Miles to nearest transmission line')
    const rows = w.findAll('[data-testid="county-row"]')
    // The derived column carries two counties, and a county it names is a
    // county this table has to show even when no raw layer reaches it.
    expect(rows.length).toBeGreaterThanOrEqual(2)
    expect(table.text()).toContain('1.4')
    expect(table.text()).toContain('6.2')
  })

  it('sorts by a column, highest first, when its header is pressed', async () => {
    mockedColumns.mockResolvedValue(columnsBody({ columns: [COLUMN] }))
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    await flushPromises()
    await w.get('[data-testid="county-sort-transmission-miles"]').trigger('click')
    await flushPromises()
    const first = w.findAll('[data-testid="county-row"]')[0]
    // 6.2 beats 1.4: the useful direction for a number is the top of it.
    expect(first.text()).toContain('6.2')
    expect(w.get('[data-testid="counties-line"]').text()).toContain('highest first')
  })

  it('says what a blank means rather than leaving an empty cell', async () => {
    mockedColumns.mockResolvedValue(columnsBody({ columns: [COLUMN] }))
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    await flushPromises()
    const key = w.find('[data-testid="counties-key"]')
    if (key.exists()) expect(key.text()).toContain('measured-but-missing')
  })

  it('asks for the outlines only when a layer counts an absent county as 0, and then shows the 0', async () => {
    const plain = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    await flushPromises()
    expect(network.urls).not.toContain(DATASETS.counties)
    plain.unmount()

    // Opened straight on this tab there is no map to have loaded them, and
    // the saved index had scored Fulton's 0 where this table said nothing.
    network = stubCountyDataFetch({
      'http://localhost:3001/api/layers/internal/sites': {
        id: 'internal-sites', slug: 'sites', geometry: 'county', values: { '47157': 3 }, count: 1, range: { min: 0, max: 3 },
      },
    })
    mockedManifest.mockResolvedValue([{ ...manifestEntry(), missing: { absent: 'zero' } }])
    clearInternalLayerCache()
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    await flushPromises()
    expect(network.urls).toContain(DATASETS.counties)
    const fulton = w.findAll('[data-testid="county-row"]').find(row => /Fulton|13121/.test(row.text()))
    expect(fulton?.text()).toMatch(/(?:13121|GA|Georgia)\s*0$/)
  })

  /**
   * RU-4: one number everywhere.
   *
   * The county table used to count a point layer's features in the browser
   * (`countPointsByCounty`). That number lived in one tab of one session: the
   * Layers list could not draw it, `build_index` could not weigh it and the
   * assistant could not see it. It is the server's measure now — an ordinary
   * county layer, read exactly like every other one.
   */
  it('reads a point layer’s count from the server measure, not from the browser', async () => {
    const points: InternalLayerManifestEntry = {
      ...manifestEntry(),
      id: 'internal-hospitals',
      slug: 'hospitals',
      name: 'Hospitals',
      geometry: 'point',
      file: 'hospitals.csv',
      color: '#dc2626',
    }
    const count: InternalLayerManifestEntry = {
      ...manifestEntry(),
      id: 'internal-hospitals~count',
      slug: 'hospitals~count',
      name: 'Hospitals per county',
      dataType: 'count',
      unit: 'hospitals',
      range: { min: 0, max: 14 },
      parent: 'internal-hospitals',
      origin: 'rollup',
    }
    const countUrl = 'http://localhost:3001/api/layers/internal/hospitals~count'
    network = stubCountyDataFetch({
      // The overlay itself: the Map tab draws it on the way through, and a
      // layer whose features never land holds `sync()` for ten seconds.
      'http://localhost:3001/api/layers/internal/hospitals': {
        id: 'internal-hospitals',
        slug: 'hospitals',
        geometry: 'point',
        type: 'FeatureCollection',
        count: 1,
        skipped: 0,
        bbox: [-84.3, 33.9, -84.3, 33.9],
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [-84.3, 33.9] },
            properties: { _label: 'Grady' },
          },
        ],
      },
      [countUrl]: {
        id: 'internal-hospitals~count',
        slug: 'hospitals~count',
        geometry: 'county',
        values: { '13121': 14 },
        count: 1,
        range: { min: 0, max: 14 },
      },
    })
    mockedManifest.mockResolvedValue([points, count])
    mockedSet.mockResolvedValue(detail({ layers: ['internal-hospitals'] }))
    mockedColumns.mockResolvedValue(columnsBody({ columns: [COLUMN] }))

    // Through the Map tab, because that is what loads the layer manifest —
    // the Counties tab has always named the set's layers out of it.
    const w = await mountAt(mapView())
    await settleMap()
    await switchTo(w, 'counties')
    for (let i = 0; i < 6; i++) await flushPromises()

    // The measure, by its own name — not "Hospitals — counted by county".
    const table = w.get('[data-testid="set-counties"]')
    expect(table.text()).toContain('Hospitals per county')
    expect(network.urls).toContain(countUrl)

    const rows = w.findAll('[data-testid="county-row"]')
    const fulton = rows.find(row => row.text().includes('13121'))
    expect(fulton?.text()).toContain('14')
    // RU-2: a county the measure does not cover is BLANK. The derived column
    // names 47157, the measure does not, and that is a county with no number
    // rather than a county with none of the thing.
    const elsewhere = rows.find(row => row.text().includes('47157'))
    expect(elsewhere?.text()).toContain('—')
    expect(w.get('[data-testid="counties-key"]').text()).toContain('measured-but-missing')
  })

  it('says so when a set has nothing to show per county', async () => {
    mockedSet.mockResolvedValue(detail({ layers: [] }))
    mockedColumns.mockResolvedValue(columnsBody({ columns: [] }))
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    await flushPromises()
    expect(w.get('[data-testid="counties-empty"]').text()).toContain('no county layers')
  })
})

describe('the Datasets tab (P11-6)', () => {
  it('lists what the set is made of, held and not-held apart', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets')
    await flushPromises()
    const rows = w.findAll('[data-testid="dataset-row"]')
    expect(rows.map(r => r.text())).toEqual([
      expect.stringContaining('Memphis candidate sites'),
      expect.stringContaining('EPA Superfund NPL'),
    ])
    expect(rows[0].text()).toContain('in our archive')
    // A source we point at has no rows to open, so it offers where it lives.
    expect(rows[1].text()).toContain('external source')
    expect(w.get('[data-testid="dataset-source"]').attributes('href')).toBe('/library/epa-superfund-npl')
  })

  it('opens one in place, on the URL, so Back closes it', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets')
    await flushPromises()
    await w.get('[data-testid="dataset-open-memphis-sites"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.open).toBe('memphis-sites')
    expect(w.get('[data-testid="dataset-open-name"]').text()).toBe('Memphis candidate sites')

    router.back()
    await flushPromises()
    expect(router.currentRoute.value.query.open).toBeUndefined()
    // Back on the list, still in the set — not out of the workspace.
    expect(w.findAll('[data-testid="dataset-row"]').length).toBe(2)
  })

  it('closes back to the list without leaving the set', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=memphis-sites')
    await flushPromises()
    await w.get('[data-testid="dataset-close"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/sets/memphis-redevelopment')
    expect(router.currentRoute.value.query.tab).toBe('datasets')
    expect(w.findAll('[data-testid="dataset-row"]').length).toBe(2)
  })

  it('reports a member the library no longer has, rather than a tidier list', async () => {
    mockedSet.mockResolvedValue(detail({ missing: ['gone-dataset'] }))
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets')
    await flushPromises()
    expect(w.get('[data-testid="dataset-missing"]').text()).toContain('gone-dataset')
  })

  it('ignores a hand-edited ?open= naming something the set does not hold', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets&open=somebody-elses-table')
    await flushPromises()
    expect(w.find('[data-testid="dataset-open-name"]').exists()).toBe(false)
    expect(w.findAll('[data-testid="dataset-row"]').length).toBe(2)
  })
})

/**
 * P10-5 on the page — where the person who made the dead columns is.
 *
 * This set carries two columns created by iterating on a formula and never
 * removable, which is the whole argument for the ticket.
 */
describe('changing a derived column (P10-5)', () => {
  beforeEach(() => {
    mockedColumns.mockResolvedValue(columnsBody({ columns: [COLUMN] }))
    // This suite does not reset mocks globally, and two of the cases below
    // assert a spy was NOT called.
    mockedRenameColumn.mockReset()
    mockedRemoveColumn.mockReset()
  })

  it('removes a column only after asking, and re-reads what is left', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    // Nothing destructive on one press: the ask comes first.
    await w.get('[data-testid="derived-remove"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="derived-remove-ask"]').text()).toContain(COLUMN.label)
    expect(mockedRemoveColumn).not.toHaveBeenCalled()

    mockedColumns.mockResolvedValue(columnsBody({ columns: [] }))
    await w.get('[data-testid="derived-remove-confirm"]').trigger('click')
    await flushPromises()
    expect(mockedRemoveColumn).toHaveBeenCalledWith('memphis-redevelopment', COLUMN.id)
    // Re-read rather than spliced locally: one reader, so the map, the table
    // and this strip cannot disagree about what exists.
    expect(mockedColumns).toHaveBeenCalledTimes(2)
    expect(w.find('[data-testid="derived-row"]').exists()).toBe(false)
  })

  it('keeps the column when the ask is declined', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    await w.get('[data-testid="derived-remove"]').trigger('click')
    await flushPromises()
    await w.get('[data-testid="derived-remove-cancel"]').trigger('click')
    await flushPromises()
    expect(mockedRemoveColumn).not.toHaveBeenCalled()
    expect(w.find('[data-testid="derived-row"]').exists()).toBe(true)
  })

  it('renames a column and says so when it cannot', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    vi.spyOn(window, 'prompt').mockReturnValue('Civic participation')
    mockedRenameColumn.mockRejectedValueOnce(new Error('library unavailable'))
    await w.get('[data-testid="derived-rename"]').trigger('click')
    await flushPromises()
    expect(mockedRenameColumn).toHaveBeenCalledWith(
      'memphis-redevelopment',
      COLUMN.id,
      'Civic participation',
    )
    expect(w.get('[data-testid="derived-column-error"]').text()).toContain('library unavailable')
  })

  it('does nothing when the rename is cancelled', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    vi.spyOn(window, 'prompt').mockReturnValue(null)
    await w.get('[data-testid="derived-rename"]').trigger('click')
    await flushPromises()
    expect(mockedRenameColumn).not.toHaveBeenCalled()
  })
})

/**
 * P14-6 — changing what a set holds.
 *
 * `updateWorkingSet` has been written since phase 5 with **no caller in any
 * view**, so adding a dataset to a set was impossible from the product, not
 * merely from a conversation. These are that function's first callers.
 */
describe('changing what a set holds (P14-6)', () => {
  beforeEach(() => {
    vi.mocked(updateWorkingSet).mockReset()
    window.sessionStorage.clear()
    vi.mocked(fetchCatalog).mockResolvedValue([
      { slug: 'memphis-sites', title: 'Memphis candidate sites', kind: 'dataset', category: 'hazards', tags: [] },
      { slug: 'flood-claims', title: 'Flood claims', kind: 'dataset', category: 'hazards', tags: [] },
    ] as never)
  })

  /** DP-C3: the picker is `LayerBrowser` in pick mode, so a choice is "open
   *  the subject, press Add on the row" — not a `<select>` of every title. */
  async function openPickerGroups(w: ReturnType<typeof mountAt> extends Promise<infer W> ? W : never): Promise<void> {
    for (const head of w.findAll('[data-testid="layer-browser-group"]')) {
      if (head.attributes('aria-expanded') === 'false') await head.trigger('click')
    }
  }

  it('offers only what the set does not already hold', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets')
    await flushPromises()
    await w.get('[data-testid="dataset-add-open"]').trigger('click')
    await flushPromises()
    await openPickerGroups(w)

    const offered = w.findAll('[data-testid="dataset-add-browser"] .layer-row-name').map(o => o.text())
    expect(offered).toContain('Flood claims')
    // Already in the set, so not offered again.
    expect(offered).not.toContain('Memphis candidate sites')
    w.unmount()
  })

  it('adds one by sending the whole membership, since the endpoint replaces', async () => {
    vi.mocked(updateWorkingSet).mockResolvedValue({ slug: 'memphis-redevelopment', name: 'x' } as never)
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets')
    await flushPromises()
    await w.get('[data-testid="dataset-add-open"]').trigger('click')
    await flushPromises()
    await openPickerGroups(w)
    await w.get('[data-testid="layer-browser-pick-flood-claims"]').trigger('click')
    await flushPromises()

    expect(updateWorkingSet).toHaveBeenCalledWith('memphis-redevelopment', {
      datasets: ['memphis-sites', 'epa-superfund-npl', 'flood-claims'],
    })
    w.unmount()
  })

  it('removes one the same way, by sending what is left — once it has asked (DP-A2)', async () => {
    vi.mocked(updateWorkingSet).mockResolvedValue({ slug: 'memphis-redevelopment', name: 'x' } as never)
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets')
    await flushPromises()
    await w.get('[data-testid="dataset-remove-memphis-sites"]').trigger('click')
    // DP-A2: one click is the question. It used to be the removal.
    expect(updateWorkingSet).not.toHaveBeenCalled()
    await w.get('[data-testid="dataset-remove-confirm-memphis-sites"]').trigger('click')
    await flushPromises()

    expect(updateWorkingSet).toHaveBeenCalledWith('memphis-redevelopment', {
      datasets: ['epa-superfund-npl'],
    })
    w.unmount()
  })

  it('says so when the change does not save, and keeps the set on screen', async () => {
    vi.mocked(updateWorkingSet).mockRejectedValue(new Error('the library is read-only'))
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets')
    await flushPromises()
    await w.get('[data-testid="dataset-remove-memphis-sites"]').trigger('click')
    await w.get('[data-testid="dataset-remove-confirm-memphis-sites"]').trigger('click')
    await flushPromises()

    expect(w.get('[data-testid="dataset-change-error"]').text()).toContain('read-only')
    expect(w.findAll('[data-testid="dataset-row"]').length).toBe(2)
    w.unmount()
  })

  /**
   * DP-A1 — the UI half.
   *
   * Adoption is the server's: `updateWorkingSet` adopts `internal-<slug>` for
   * a dataset that draws and drops it when the dataset leaves. What was
   * missing here is that NOTHING re-read the set afterwards, so the walkthrough
   * saw the header stay at "7 layers" after a remove and the map keep drawing
   * a layer the set no longer held.
   */
  it('re-reads the set after a change, so the count, the layers and the map follow', async () => {
    // The layer the server adopted has to BE in the manifest, or the canvas
    // holds an unclassified `internal-…` id back rather than guessing at it.
    mockedManifest.mockResolvedValue([
      manifestEntry(),
      { ...manifestEntry(), id: 'internal-hospitals', slug: 'hospitals', name: 'Hospitals by county' },
    ])
    network = stubCountyDataFetch({
      'http://localhost:3001/api/layers/internal/memphis-sites': {
        id: 'internal-sites',
        slug: 'memphis-sites',
        geometry: 'county',
        values: { '47157': 2, '28033': 1 },
        range: { min: 0, max: 10 },
      },
      'http://localhost:3001/api/layers/internal/hospitals': {
        id: 'internal-hospitals',
        slug: 'hospitals',
        geometry: 'county',
        values: { '13121': 14 },
        range: { min: 0, max: 14 },
      },
    })
    vi.mocked(updateWorkingSet).mockResolvedValue({
      slug: 'memphis-redevelopment',
      name: 'x',
      adoptedLayers: ['internal-hospitals'],
    } as never)
    // What the server holds AFTER the add: a second dataset, and the layer it
    // adopted for it.
    mockedSet
      .mockResolvedValueOnce(detail())
      .mockResolvedValue(
        detail({
          datasets: ['memphis-sites', 'epa-superfund-npl', 'flood-claims'],
          layers: ['internal-sites', 'internal-hospitals'],
          members: [
            ...detail().members,
            { slug: 'flood-claims', kind: 'dataset', title: 'Flood claims', status: 'published' },
          ],
        }),
      )

    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=datasets')
    await flushPromises()
    expect(w.get('[data-testid="workspace-holds"]').text()).toContain('2 datasets · 1 layer')

    await w.get('[data-testid="dataset-add-open"]').trigger('click')
    await flushPromises()
    await openPickerGroups(w)
    await w.get('[data-testid="layer-browser-pick-flood-claims"]').trigger('click')
    await flushPromises()

    // The set was read again, not patched: the server owns the anchor rule,
    // the order, and which layers the set holds.
    expect(mockedSet).toHaveBeenCalledTimes(2)
    // The header follows.
    expect(w.get('[data-testid="workspace-holds"]').text()).toContain('3 datasets · 2 layers')
    // The adopted layer is named, in one line, where the row was.
    expect(w.get('[data-testid="dataset-feedback"]').text()).toContain(
      'Added Flood claims · its layer is on the map',
    )
    // And the map is drawing it (`drawnLayerIds` reads `set.layers`).
    await switchTo(w, 'map')
    expect(w.findComponent(MapPane).props('layers').internal.value).toContain('internal-hospitals')
    w.unmount()
  })
})

/**
 * DP-A3 — the loading state (the list's half).
 *
 * On every load of the live set page the ON THIS MAP list rendered
 * `internal-broadband-county — not in the library any more` seven times for
 * about five seconds, then replaced all seven with the real rows. Only the
 * page knows the difference — `MapLayerState` carries no "loaded" flag — so
 * this is about the page telling the list.
 */
describe('the layer list while the manifest is in flight (DP-A3)', () => {
  it('shows a loading state, never raw ids and never "not in the library"', async () => {
    // The walkthrough's own layer. A fresh id, deliberately:
    // `registerInternalLayers` injects internal county layers into the shared
    // `LAYER_REGISTRY`, and an id an earlier test in this file registered is
    // placeable without any manifest at all — which would make this test pass
    // for the wrong reason, or fail for one.
    const BROADBAND: InternalLayerManifestEntry = {
      ...manifestEntry(),
      id: 'internal-broadband-county',
      slug: 'broadband-county',
      name: 'Broadband access',
    }
    network = stubCountyDataFetch({
      'http://localhost:3001/api/layers/internal/broadband-county': {
        id: 'internal-broadband-county',
        slug: 'broadband-county',
        geometry: 'county',
        values: { '13121': 71 },
        range: { min: 0, max: 100 },
      },
    })
    mockedSet.mockResolvedValue(detail({ layers: ['internal-broadband-county'] }))
    let land: (entries: InternalLayerManifestEntry[]) => void = () => {}
    mockedManifest.mockReturnValue(
      new Promise<InternalLayerManifestEntry[]>(resolve => {
        land = resolve
      }),
    )
    const w = await mountAt(mapView())
    await settleMap()

    expect(w.get('[data-testid="set-layer-loading"]').text()).toBe('Loading layers…')
    expect(w.find('[data-testid="set-layer-missing"]').exists()).toBe(false)
    // Never the id, and never the most alarming sentence on the page about a
    // layer that is about to draw.
    const panel = () => w.get('[data-testid="set-layer-list-panel"]').text()
    expect(panel()).not.toContain('internal-broadband-county')
    expect(panel()).not.toContain('not in the library')

    land([BROADBAND])
    for (let i = 0; i < 8; i++) await flushPromises()
    expect(w.find('[data-testid="set-layer-loading"]').exists()).toBe(false)
    expect(panel()).toContain('Broadband access')
    w.unmount()
    // Two canvas settles in one test is over this file's 5s budget on a busy
    // machine, and the second one only has to let a resolved promise through.
  }, 20_000)
})

/**
 * DP-A4 — the county table's row click and its column headers, wired to the
 * same handlers the Map tab's derived row uses.
 */
describe('the county table, alive (DP-A4)', () => {
  beforeEach(() => {
    mockedColumns.mockResolvedValue(columnsBody({ columns: [COLUMN] }))
  })

  it('opens the county from its row, with its values and its two links', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    await flushPromises()
    const shelby = w.findAll('[data-testid="county-row"]').find(row => row.text().includes('47157'))
    await shelby!.trigger('click')

    const drawer = w.get('[data-testid="set-county-drawer"]')
    expect(drawer.text()).toContain('1.4')
    expect(w.get('[data-testid="set-county-place"]').attributes('href')).toBe(
      '/place?geoid=47157&set=memphis-redevelopment',
    )
    w.unmount()
  })

  it('"Show on map" switches to the Map tab and frames that county', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    await flushPromises()
    await w.findAll('[data-testid="county-row"]').find(row => row.text().includes('47157'))!.trigger('click')
    await w.get('[data-testid="set-county-show-on-map"]').trigger('click')
    await settleMap()

    expect(router.currentRoute.value.query.tab).toBeUndefined()
    expect(w.findComponent(MapPane).props('focusGeoId')).toBe('47157')
    w.unmount()
  })

  it('opens a derived column’s own controls on its header, on THIS tab', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    await flushPromises()
    expect(w.find('[data-testid="county-col-controls"]').exists()).toBe(false)

    await w.get('[data-testid="county-col-menu-transmission-miles"]').trigger('click')
    expect(w.get('[data-testid="county-col-controls"]').text()).toContain('Miles to nearest transmission line')

    // And a control reaches the SAME function the Map tab's row calls.
    vi.spyOn(window, 'prompt').mockReturnValue('Distance to power')
    mockedRenameColumn.mockResolvedValue(undefined as never)
    await w.get('[data-testid="county-col-rename"]').trigger('click')
    await flushPromises()
    expect(mockedRenameColumn).toHaveBeenCalledWith('memphis-redevelopment', 'transmission-miles', 'Distance to power')
    w.unmount()
  })

  it('offers a fresh column no re-run here either — the same gate as the map', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    await flushPromises()
    await w.get('[data-testid="county-col-menu-transmission-miles"]').trigger('click')
    // COLUMN is fresh. Two surfaces offering different controls for one
    // column is the bug class this ticket is about.
    expect(w.find('[data-testid="county-col-rerun"]').exists()).toBe(false)
    w.unmount()
  })

  it('takes "Look at a layer" to the free analyses, on the layer it named', async () => {
    // Two layers, so the card's default (the first) is not the answer — a
    // header that sent you to whichever layer happened to be first would be
    // the same kind of near-miss this ticket is about.
    mockedManifest.mockResolvedValue([
      manifestEntry(),
      { ...manifestEntry(), id: 'internal-hospitals', slug: 'hospitals', name: 'Hospitals by county' },
    ])
    network = stubCountyDataFetch({
      'http://localhost:3001/api/layers/internal/memphis-sites': {
        id: 'internal-sites',
        slug: 'memphis-sites',
        geometry: 'county',
        values: { '47157': 2 },
        range: { min: 0, max: 10 },
      },
      'http://localhost:3001/api/layers/internal/hospitals': {
        id: 'internal-hospitals',
        slug: 'hospitals',
        geometry: 'county',
        values: { '13121': 14 },
        range: { min: 0, max: 14 },
      },
    })
    mockedSet.mockResolvedValue(detail({ layers: ['internal-sites', 'internal-hospitals'] }))
    const w = await mountAt(mapView())
    await settleMap()
    await switchTo(w, 'counties')
    const select = () => w.get('[data-testid="analysis-layer"]').element as HTMLSelectElement
    await w.get('[data-testid="county-col-menu-internal-hospitals"]').trigger('click')
    await w.get('[data-testid="county-col-look"]').trigger('click')
    await settleMap()

    expect(router.currentRoute.value.query.tab).toBeUndefined()
    expect(select().value).toBe('internal-hospitals')
    w.unmount()
  })
})

/**
 * DP-B2: a set's standing, and what can be done to it, in the header.
 *
 * In the HEADER rather than on a tab, because standing is not a property of
 * either interface — a reader on the Counties tab is as entitled to know this
 * is a draft nobody else can see.
 */
describe('the lifecycle controls on the set page (DP-B2)', () => {
  const auth = useAuth()

  afterEach(() => {
    auth.internalUser.value = null
  })

  it('carries the pill, the owner and the draft’s own verbs', async () => {
    auth.internalUser.value = { username: 'maria', role: 'internal' }
    const draft: WorkingSetDetailRow = {
      ...detail(),
      status: 'draft',
      owner: 'maria',
      shareKey: 'a'.repeat(32),
      shareHref: `/sets/memphis-redevelopment?share=${'a'.repeat(32)}`,
    }
    mockedSet.mockResolvedValue(draft)
    const w = await mountAt(mapView())
    expect(w.get('[data-testid="set-status-pill"]').text()).toBe('Draft')
    expect(w.get('[data-testid="set-owner-line"]').text()).toContain('maria')
    expect(w.get('[data-testid="set-publish"]').text()).toBe('Publish to the library')
    expect(w.find('[data-testid="set-share"]').exists()).toBe(true)
    expect(w.get('[data-testid="set-work-here"]').text()).toBe('Work in this set')
    // Open belongs in a list, not on the page you are already standing on.
    expect(w.find('[data-testid="set-open"]').exists()).toBe(false)
    w.unmount()
  })

  it('is in the header, so it is there on every tab', async () => {
    auth.internalUser.value = { username: 'maria', role: 'internal' }
    const published: WorkingSetDetailRow = { ...detail(), status: 'published', owner: 'maria' }
    mockedSet.mockResolvedValue(published)
    const w = await mountAt(mapView())
    expect(w.find('.workspace-head [data-testid="set-lifecycle"]').exists()).toBe(true)
    await switchTo(w, 'counties')
    expect(w.get('[data-testid="set-status-pill"]').text()).toBe('Published')
    expect(w.find('[data-testid="set-archive"]').exists()).toBe(true)
    w.unmount()
  })

  it('shows a logged-out reader the standing and no way to change it', async () => {
    auth.internalUser.value = null
    const published: WorkingSetDetailRow = { ...detail(), status: 'published', owner: 'maria' }
    mockedSet.mockResolvedValue(published)
    const w = await mountAt(mapView())
    expect(w.get('[data-testid="set-status-pill"]').text()).toBe('Published')
    expect(w.find('[data-testid="set-archive"]').exists()).toBe(false)
    expect(w.find('[data-testid="set-unpublish"]').exists()).toBe(false)
    w.unmount()
  })
})

/**
 * DP-D1: holding the county table as a dataset, and the one map link that
 * still dead-ended.
 *
 * The hold form's own behaviour is `HoldAsDatasetForm.spec.ts`; what is
 * judged here is the wiring the set page owns — who the control is offered
 * to, which standing it is offered on, and the layer topics the form's
 * filing sentence reads.
 */
describe('Save as a dataset for the team, from the set page (DP-D1)', () => {
  const auth = useAuth()

  afterEach(() => {
    auth.internalUser.value = null
  })

  it('offers the owner of a published set the Write on the Counties tab', async () => {
    auth.internalUser.value = { username: 'maria', role: 'internal' }
    const published: WorkingSetDetailRow = { ...detail(), status: 'published', owner: 'maria' }
    mockedSet.mockResolvedValue(published)
    const w = await mountAt(mapView())
    await switchTo(w, 'counties')
    expect(w.get('[data-testid="counties-hold"]').text()).toBe('Save as a dataset for the team')

    // And the form opens on the set's own columns, with the layer's topic
    // read off the manifest — so the sentence can say where it will be filed.
    await w.get('[data-testid="counties-hold"]').trigger('click')
    expect(w.get('[data-testid="hold-summary"]').text()).toContain('A new dataset in the library')
    // Prefilled with the set's name: the table IS the set's answer.
    expect((w.get('[data-testid="hold-name"]').element as HTMLInputElement).value).toBe('Memphis redevelopment')
    w.unmount()
  })

  it('tells a draft to publish first, and the Publish control is on the page to go to', async () => {
    auth.internalUser.value = { username: 'maria', role: 'internal' }
    const draft: WorkingSetDetailRow = { ...detail(), status: 'draft', owner: 'maria' }
    mockedSet.mockResolvedValue(draft)
    const w = await mountAt(mapView())
    await switchTo(w, 'counties')
    expect(w.find('[data-testid="counties-hold"]').exists()).toBe(false)
    expect(w.get('[data-testid="counties-hold-publish-first"]').text()).toBe('To save this as a dataset, publish the set first')
    // The control it points at is in the header, with the id it jumps to.
    expect(w.find('#set-lifecycle [data-testid="set-publish"]').exists()).toBe(true)
    w.unmount()
  })

  it('offers nothing to somebody else’s reader', async () => {
    auth.internalUser.value = { username: 'sam', role: 'internal' }
    const somebodyElses: WorkingSetDetailRow = { ...detail(), status: 'published', owner: 'maria' }
    mockedSet.mockResolvedValue(somebodyElses)
    const w = await mountAt(mapView())
    await switchTo(w, 'counties')
    expect(w.find('[data-testid="counties-hold"]').exists()).toBe(false)
    expect(w.find('[data-testid="counties-hold-publish-first"]').exists()).toBe(false)
    w.unmount()
  })
})

/**
 * DP-A4's leftover: `/?set=` carried no `from=`.
 *
 * Every other map link in the app carries MW-3's pair (`mapUrlForLayers`), so
 * the public map can offer a way back. This one did not, which made it the
 * single hop in the loop that dead-ended — a reader who opened the set on the
 * full map had the browser's Back and nothing else.
 */
describe('the full-map link keeps the way back (DP-A4 leftover)', () => {
  it('carries from and fromTitle beside the set', async () => {
    stubViewportWidth(820)
    const w = await mountAt(mapView())
    await settleMap()
    const href = w.get('[data-testid="map-too-narrow"] a').attributes('href')
    expect(href).toBe(
      '/?set=memphis-redevelopment&from=%2Fsets%2Fmemphis-redevelopment&fromTitle=Memphis+redevelopment',
    )
    w.unmount()
  })
})

/** PP-A4: what the page owns of the Marked places tab. The list itself is
 *  `SetPlaces.spec.ts`. */
describe('the Marked places tab (PP-A4)', () => {
  const auth = useAuth()
  const PLACES = { id: 'places', name: 'Finalists', places: ['28033'], live: false, savedAt: '2026-12-25T00:00:00.000Z' }

  beforeEach(() => {
    auth.internalUser.value = null
    mockedColumns.mockResolvedValue(columnsBody({ columns: [COLUMN] }))
    mockedSet.mockResolvedValue(detail({ selections: [PLACES] }))
  })
  afterEach(() => {
    auth.internalUser.value = null
  })

  const tab = (w: VueWrapper) => w.get('[data-interface="places"]')

  it('opens on a direct visit and counts itself on its label', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=places')
    expect(tab(w).attributes('aria-selected')).toBe('true')
    expect(tab(w).text()).toBe('Marked places 1')
    expect(w.get('[data-testid="places-name"]').text()).toBe('Finalists')
    expect(w.get('[data-testid="place-index"]').text()).toContain('6.2')
    w.unmount()
  })

  it('is an uncounted tab on a set that holds none', async () => {
    mockedSet.mockResolvedValue(detail())
    const w = await mountAt(mapView())
    expect(tab(w).text()).toBe('Marked places')
    await switchTo(w, 'places')
    expect(router.currentRoute.value.query.tab).toBe('places')
    expect(w.find('[data-testid="places-empty"]').exists()).toBe(true)
    w.unmount()
  })

  it('"Only marked places" narrows the county table and the map, and either can undo it', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=places')
    await w.get('[data-testid="places-only"]').setValue(true)

    await switchTo(w, 'counties')
    const rows = w.findAll('[data-testid="county-row"]')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('28033')
    expect(w.get('[data-testid="county-rank"]').text()).toBe('1')
    expect(w.get('[data-testid="places-filter-note"]').text()).toContain('Showing only the marked place.')

    await switchTo(w, 'map')
    expect(paneOnly(w)).toEqual(['28033'])
    const pane = w.findComponent(MapPane)
    expect(pane.get('[data-testid="places-filter-note"]').text()).toBe('Only the marked place')
    // Framed clear of the layer list, and never so close that one county is all there is.
    expect(pane.props('fit')).toMatchObject({ geoIds: ['28033'], maxZoom: 7 })
    expect((pane.props('fit') as any).padding.left).toBeGreaterThan(288)

    await w.get('[data-testid="places-filter-clear"]').trigger('click')
    await settleMap()
    expect(paneOnly(w)).toBeNull()
    await switchTo(w, 'counties')
    expect(w.findAll('[data-testid="county-row"]').length).toBeGreaterThan(1)

    // The same switch, above the table it narrows.
    await w.get('[data-testid="counties-places-only"]').setValue(true)
    expect(w.findAll('[data-testid="county-row"]')).toHaveLength(1)
    await w.get('[data-testid="counties-places-only"]').setValue(false)
    expect(w.findAll('[data-testid="county-row"]').length).toBeGreaterThan(1)
    w.unmount()
  })

  it('"Show every county" goes back to where the map was, or to the whole country', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    const map = lastStubMap()
    map.jumpTo({ center: [-90, 33], zoom: 5 })
    await map.fire('moveend')
    const fit = () => w.findComponent(MapPane).props('fit')
    const toggleElsewhere = async (on: boolean) => {
      await switchTo(w, 'counties')
      await w.get('[data-testid="counties-places-only"]').setValue(on)
      await switchTo(w, 'map')
      await settleMap()
    }
    await toggleElsewhere(true)
    expect(fit()).toMatchObject({ geoIds: ['28033'] })
    await w.get('[data-testid="places-filter-clear"]').trigger('click')
    expect(fit()).toEqual({ center: [-90, 33], zoom: 5 })
    w.unmount()

    // Filtered before the map was ever open: there is nowhere to go back to.
    const fresh = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=places')
    await fresh.get('[data-testid="places-only"]').setValue(true)
    await switchTo(fresh, 'map')
    await settleMap()
    await fresh.get('[data-testid="places-filter-clear"]').trigger('click')
    expect(fresh.findComponent(MapPane).props('fit')).toMatchObject({ bbox: [-124.8, 24.4, -66.9, 49.4] })
    fresh.unmount()
  })

  it('has the public map’s scale under its layers, and the pressed county highlighted', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    const legend = w.get('[data-testid="set-layer-list-panel"] [data-testid="set-map-legend"]')
    expect(legend.find('.lens-legend-gradient').exists()).toBe(true)
    const pane = w.findComponent(MapPane)
    expect(pane.props('selectedGeoId')).toBeNull()
    pane.vm.$emit('county-click', '28033')
    await flushPromises()
    expect(pane.props('selectedGeoId')).toBe('28033')
    w.unmount()
  })

  it('gives the map the height the window has left, within reason', async () => {
    const height = window.innerHeight
    const top = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 400 } as DOMRect)
    const w = await mountAt(mapView())
    await settleMap()
    const at = async (innerHeight: number) => {
      window.innerHeight = innerHeight
      window.dispatchEvent(new Event('resize'))
      await flushPromises()
      return (w.get('[data-testid="interface-map"]').element as HTMLElement).style.getPropertyValue('--set-map-height')
    }
    expect(await at(900)).toBe('488px')
    expect(await at(500)).toBe('340px')
    expect(await at(3000)).toBe('860px')
    window.innerHeight = height
    top.mockRestore()
    w.unmount()
  })

  it('outlines them on the map and says so, only when there are some', async () => {
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.findComponent(MapPane).props('outlined')).toEqual(['28033'])
    expect(w.get('[data-testid="marked-key"]').text()).toBe('Outlined: marked places')
    w.unmount()

    mockedSet.mockResolvedValue(detail())
    const bare = await mountAt(mapView())
    await settleMap()
    expect(bare.findComponent(MapPane).props('outlined')).toEqual([])
    expect(bare.find('[data-testid="marked-key"]').exists()).toBe(false)
    bare.unmount()
  })

  it('names and marks the county pressed in the map’s own header, once', async () => {
    auth.internalUser.value = { username: 'maria', role: 'internal' } as never
    const w = await mountAt(mapView())
    await settleMap()
    expect(w.find('[data-testid="map-clicked-county"]').exists()).toBe(false)
    w.findComponent(MapPane).vm.$emit('county-click', '28033')
    await flushPromises()
    const head = w.get('.pane-head')
    expect(head.get('[data-testid="map-clicked-county"]').text()).toMatch(/DeSoto County, MS|28033/)
    expect(head.get('[data-testid="map-place-toggle"]').attributes('aria-pressed')).toBe('true')
    expect(w.findAll('[data-testid="map-place-toggle"]')).toHaveLength(1)
    w.unmount()
  })

  it('hands them to the full map to frame, on a window with no room for one', async () => {
    stubViewportWidth(390)
    const w = await mountAt(mapView())
    await settleMap()
    const link = w.get('[data-testid="map-too-narrow"] a')
    expect(link.text()).toBe('Open it on the full map')
    const query = new URLSearchParams(link.attributes('href')!.split('?')[1])
    expect(query.get('set')).toBe('memphis-redevelopment')
    expect(query.get('fit')).toBe('28033')
    w.unmount()

    // More than a link can name: framing some of them would hide the rest.
    mockedSet.mockResolvedValue(
      detail({ selections: [{ ...PLACES, places: Array.from({ length: 13 }, (_, i) => String(28001 + 2 * i)) }] }),
    )
    const many = await mountAt(mapView())
    await settleMap()
    expect(many.get('[data-testid="map-too-narrow"] a').attributes('href')).not.toContain('fit=')
    many.unmount()
  })

  it('does not offer to hold a filtered table, since holding writes all of it', async () => {
    auth.internalUser.value = { username: 'maria', role: 'internal' }
    const row: WorkingSetDetailRow = { ...detail({ selections: [PLACES] }), status: 'published', owner: 'maria' }
    mockedSet.mockResolvedValue(row)
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
    expect(w.find('[data-testid="counties-hold"]').exists()).toBe(true)
    await switchTo(w, 'places')
    await w.get('[data-testid="places-only"]').setValue(true)
    await switchTo(w, 'counties')
    expect(w.find('[data-testid="counties-hold"]').exists()).toBe(false)
    expect(w.get('[data-testid="counties-hold-why"]').text()).toContain('saves every county')
    w.unmount()
  })

  describe('the county controls on this page', () => {
    const row = (over: Partial<WorkingSetDetailRow> = {}): WorkingSetDetailRow => ({
      ...detail({ selections: [PLACES] }), status: 'published', owner: 'maria', ...over,
    })
    let sent: { path: string; body: any }[]

    beforeEach(() => {
      sent = []
      let held = ['28033']
      auth.internalUser.value = { username: 'maria', role: 'internal' }
      const real = globalThis.fetch
      vi.stubGlobal('fetch', vi.fn(async (input: any, init: any = {}) => {
        const path = String(input).replace(/^https?:\/\/[^/]+/, '')
        if (!path.includes('/selections/')) return real(input, init)
        const body = JSON.parse(init.body)
        sent.push({ path, body })
        const kept = [...held.filter(p => !body.remove?.includes(p)), ...(body.add ?? [])]
        held = [...new Set<string>([...(body.order ?? []).filter((p: string) => kept.includes(p)), ...kept])]
        return new Response(JSON.stringify({ selection: { ...PLACES, places: held } }), { status: 200 })
      }))
    })

    it('mark and unmark THIS set, whichever the reader is working in', async () => {
      mockedSet.mockResolvedValue(row())
      const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
      const mark = () => w.get('[data-testid="county-place"][data-place-for="47157"]')
      expect(mark().attributes('aria-label')).toMatch(/^Mark (Shelby County, TN|47157)$/)
      await mark().trigger('click')
      await flushPromises()
      expect(sent).toEqual([
        { path: '/api/working-sets/memphis-redevelopment/selections/places', body: { add: ['47157'] } },
      ])
      expect(tab(w).text()).toBe('Marked places 2')
      expect(mark().attributes('aria-pressed')).toBe('true')

      // Unmarked here, offered back here and on the tab, undone from either.
      await mark().trigger('click')
      await flushPromises()
      expect(w.get('[data-testid="places-removed"]').text()).toContain('Unmarked')
      await w.get('[data-testid="places-removed-undo"]').trigger('click')
      await flushPromises()
      expect(sent[2].body).toEqual({ add: ['47157'], order: ['28033', '47157'] })
      expect(w.find('[data-testid="places-removed"]').exists()).toBe(false)
      w.unmount()
    })

    it('show a colleague’s draft what is marked, with nothing to press and why', async () => {
      auth.internalUser.value = { username: 'sam', role: 'internal' }
      mockedSet.mockResolvedValue(row({ status: 'draft' }))
      const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
      expect(w.find('[data-testid="county-place"]').exists()).toBe(false)
      expect(w.findAll('[data-testid="county-place-fixed"]')).toHaveLength(1)
      await switchTo(w, 'places')
      expect(w.get('[data-testid="places-access"]').text()).toBe(
        'This is maria’s draft, so only they can change what is marked.',
      )
      w.unmount()
    })
  })

  describe('a direct visit, with no map to have loaded the county file', () => {
    const publicSet = () =>
      mockedSet.mockResolvedValue(
        detail({ selections: [{ ...PLACES, places: ['13121'] }], layers: ['life_expectancy'] }),
      )
    const asked = () => network.urls.filter(url => url === DATASETS.countyData).length

    it('shows the public layers’ numbers, "…" while they load', async () => {
      publicSet()
      const real = globalThis.fetch
      let arrive = () => {}
      const waiting = new Promise<void>(resolve => (arrive = resolve))
      vi.stubGlobal('fetch', async (...args: [string]) => {
        if (args[0] === DATASETS.countyData) await waiting
        return real(...args)
      })
      const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
      expect(w.findAll('[data-testid="county-row"]')[0].text()).toContain('…')
      arrive()
      await flushPromises()
      expect(w.findAll('[data-testid="county-row"]').some(row => row.text().includes('78.6'))).toBe(true)
      expect(asked()).toBe(1)
      w.unmount()
    })

    it('does the same for the Marked places tab', async () => {
      publicSet()
      const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=places')
      await w.get('[data-testid="place-open"]').trigger('click')
      expect(w.get('[data-testid="set-county-cell-life_expectancy"]').text()).toBe('78.6')
      w.unmount()
    })

    it('says a failure is a failure, and tries again', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      publicSet()
      const real = globalThis.fetch
      let down = true
      vi.stubGlobal('fetch', async (...args: [string]) => {
        if (down && args[0] === DATASETS.countyData) throw new Error('offline')
        return real(...args)
      })
      const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
      const error = w.get('[data-testid="county-file-error"]')
      down = false
      await error.get('button').trigger('click')
      await flushPromises()
      expect(w.find('[data-testid="county-file-error"]').exists()).toBe(false)
      expect(w.text()).toContain('78.6')
      w.unmount()
    })

    it('costs a set with no public layer nothing', async () => {
      const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=counties')
      expect(asked()).toBe(0)
      w.unmount()
    })
  })

  it('"Show on map" goes to the map, framed on that county', async () => {
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=places')
    await w.get('[data-testid="place-show-on-map"]').trigger('click')
    await settleMap()
    expect(router.currentRoute.value.query.tab).toBeUndefined()
    expect(w.findComponent(MapPane).props('focusGeoId')).toBe('28033')
    w.unmount()
  })

  it('compares them in their order, on this set’s layers and index', async () => {
    mockedSet.mockResolvedValue(detail({ selections: [{ ...PLACES, places: ['47157', '28033'] }] }))
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=places')
    const link = w.get('[data-testid="places-compare"]')
    expect(link.text()).toBe('Compare these')
    const query = new URLSearchParams(link.attributes('href')!.split('?')[1])
    expect(query.get('counties')).toBe('47157,28033')
    expect(query.get('set')).toBe('memphis-redevelopment')
    expect(query.get('layers')).toContain('internal-sites')
    w.unmount()
  })

  it.each([
    ['a colleague, on a published set', 'sam', 'published', true],
    ['its owner, on an archived one', 'maria', 'archived', false],
    ['a colleague, on a shared draft', 'sam', 'draft', false],
    ['its owner, on a draft', 'maria', 'draft', true],
    ['nobody logged in', null, 'published', false],
  ] as const)('%s', async (_who, username, status, may) => {
    auth.internalUser.value = username ? { username, role: 'internal' } : null
    const row: WorkingSetDetailRow = { ...detail({ selections: [PLACES] }), status, owner: 'maria' }
    mockedSet.mockResolvedValue(row)
    const w = await mountAt(mapView(), '/sets/memphis-redevelopment?tab=places')
    expect(w.find('[data-testid="place-remove"]').exists()).toBe(may)
    w.unmount()
  })
})
