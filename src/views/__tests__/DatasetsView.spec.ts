import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

/**
 * /datasets (P6-3): every dataset-shaped thing in one list.
 *
 * Only the catalog request is faked. The registry, the taxonomy, the
 * organization vocabulary and all the grouping are the real code — which is
 * the point: the page's job is to merge four kinds of thing into one set of
 * rows and put them under the right headings.
 */
vi.mock('@/lib/libraryCatalog', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/libraryCatalog')>()),
  fetchCatalog: vi.fn(),
}))

// P7-1: the working sets are a second request beside the catalog. Faked for
// the same reason — the page's job is the arithmetic over them, not the fetch.
vi.mock('@/lib/workingSets', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/workingSets')>()),
  fetchWorkingSets: vi.fn(),
}))

/**
 * DP-A9 made the role matter on this page: the editorial backlog ("no answers
 * line", "answers unverified") is an editor's worklist, not a reader's. Most
 * of this file is about the queues, so the default here is an ADMIN; the one
 * test that is about a member sets `role` itself.
 */
const auth = vi.hoisted(() => ({ role: 'admin' as 'admin' | 'internal' }))
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: { value: { username: 'maria', role: auth.role } } }),
  registerLogoutHook: vi.fn(),
}))

import { fetchCatalog, type CatalogEntry, type Coverage } from '@/lib/libraryCatalog'
import { fetchWorkingSets, NO_WORKING_SET_LABEL, type WorkingSetSummary } from '@/lib/workingSets'
import { publicLayers } from '@/lib/publicLayers'
import { browseReturnHref, readBrowseReturn, rememberBrowseReturn } from '@/lib/browse'
import DatasetsView from '../DatasetsView.vue'
import { readStyles, mediaBlock, ruleFor } from '@/testing/sfcStyles'

const mockedCatalog = vi.mocked(fetchCatalog)
const mockedSets = vi.mocked(fetchWorkingSets)

const GROUP_KEY = 'blo:datasets-group'

const e = (over: Partial<CatalogEntry>): CatalogEntry => ({
  slug: 'x',
  kind: 'dataset',
  title: 'X',
  category: '',
  status: 'published',
  tags: [],
  meta: {},
  files: [],
  bytes: 0,
  ...over,
})

const tele = (slug: string, title: string, coverage?: Coverage): CatalogEntry =>
  e({
    slug,
    title,
    category: 'land',
    organization: 'tele',
    organizationLabel: 'TELE (Yale / UMass)',
    shape: 'records',
    shapeLabel: 'Records without a location',
    ...(coverage ? { coverage } : {}),
  })

const CATALOG: CatalogEntry[] = [
  // Held, and drawn on the map: one row with two badges, never two rows.
  e({
    slug: 'epa-sites',
    title: 'EPA sites in the delta',
    category: 'environment',
    organization: 'epa',
    organizationLabel: 'US EPA',
    shape: 'points',
    shapeLabel: 'Sites and points',
    coverage: { scope: 'national', states: [], label: 'National' },
    meta: { layer: { geometry: 'point' }, description: 'Every site the EPA lists.' },
    readiness: { as: 'dataset', placeReport: 'runs', notes: [] },
  }),
  // Indexed, not held.
  e({
    slug: 'epa-superfund-npl',
    kind: 'source',
    title: 'Superfund NPL sites',
    category: 'environment',
    organization: 'epa',
    organizationLabel: 'US EPA',
    shape: 'areas',
    shapeLabel: 'Areas and boundaries',
    coverage: { scope: 'national', states: [], label: 'National' },
    meta: { source: { provider: 'US EPA' } },
    readiness: { as: 'source', placeReport: 'runs', notes: ['not copied here'] },
  }),
  // P6-19: three one-state tables, one table covering three states at once,
  // two nationwide rows, and three nobody could place.
  tele('tele-georgia', 'TELE landowner profiles — Georgia', { scope: 'state', states: ['GA'], label: 'Georgia' }),
  tele('tele-alabama', 'TELE landowner profiles — Alabama', { scope: 'state', states: ['AL'], label: 'Alabama' }),
  tele('tele-mississippi', 'TELE landowner profiles — Mississippi', { scope: 'state', states: ['MS'], label: 'Mississippi' }),
  e({
    slug: 'memphis-gardens',
    title: 'Community gardens',
    category: 'land',
    organization: 'Memphis Horticulture Society',
    organizationLabel: 'Memphis Horticulture Society',
    shape: 'points',
    shapeLabel: 'Sites and points',
    // The real reading of the real Memphis directory: a regional table whose
    // rows cross three state lines.
    coverage: { scope: 'multi-state', states: ['GA', 'MS', 'TN'], label: 'Georgia, Mississippi and Tennessee' },
  }),
  e({
    slug: 'nced-easements',
    title: 'Conservation easements',
    category: 'land',
    organization: 'nced',
    organizationLabel: 'NCED partnership',
    shape: 'areas',
    shapeLabel: 'Areas and boundaries',
    coverage: { scope: 'national', states: [], label: 'National' },
  }),
  // Nobody has said who published these two.
  e({ slug: 'land-notes-a', title: 'Parcel notes A', category: 'land', shape: 'records', shapeLabel: 'Records without a location' }),
  e({ slug: 'land-notes-b', title: 'Parcel notes B', category: 'land', shape: 'records', shapeLabel: 'Records without a location' }),
  // No topic either.
  e({ slug: 'mystery-table', title: 'A table nobody filed', shape: 'records', shapeLabel: 'Records without a location' }),
  // Neither of these is a dataset, and neither may appear.
  e({ slug: 'home', kind: 'wiki', title: 'Start here' }),
  e({ slug: 'an-idea', kind: 'note', title: 'An idea', category: 'ideas' }),
  // Archived rows are hidden from every list, so they are hidden here too.
  e({ slug: 'old-table', title: 'Superseded table', status: 'archived', organization: 'epa', organizationLabel: 'US EPA' }),
]

let router: Router
/** Mounts the page and, unless told otherwise, opens the filter fold — four
 *  of the six rows are behind "More filters" (UX audit 2026-11-27), and most
 *  of these tests are about what the rows do. */
async function mountAt(url = '/datasets', options: { fold?: 'open' | 'closed' } = {}) {
  const { fold = 'open' } = options
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  await router.replace(url)
  await router.isReady()
  const w = mount(DatasetsView, { global: { plugins: [router] } })
  await flushPromises()
  if (fold === 'open') {
    const more = w.find('[data-testid="more-filters"]')
    if (more.exists() && more.attributes('aria-expanded') !== 'true') {
      await more.trigger('click')
      await flushPromises()
    }
  }
  return w
}

const openDetails = async (w: Wrapper) => {
  await w.get('[data-testid="details-toggle"]').trigger('click')
  await flushPromises()
}

type Wrapper = Awaited<ReturnType<typeof mountAt>>

const groupLines = (w: Wrapper) =>
  w.findAll('[data-testid="browse-group"]').map(g => `${g.get('[data-testid="group-label"]').text()} ${g.get('[data-testid="group-count"]').text()}`)

const rowTitles = (w: Wrapper) => w.findAll('[data-testid="dataset-row"]').map(r => r.get('.row-title').text())

/**
 * P7-1 fixtures. The Memphis set is the workbook's shape in miniature: an
 * anchoring sites table, a source that answers, a source whose last fetch
 * failed, and one member the library no longer has.
 */
const workingSet = (over: Partial<WorkingSetSummary>): WorkingSetSummary => ({
  slug: 'memphis-redevelopment',
  name: 'Memphis redevelopment',
  purpose: 'What bears on siting',
  description: '',
  datasets: [],
  layers: [],
  sites: null,
  derivedCount: 0,
  savedBy: 'maria',
  savedAt: '2026-10-05T10:00:00Z',
  updatedAt: '2026-10-05T10:00:00Z',
  views: [],
  ...over,
})

const SETS: WorkingSetSummary[] = [
  workingSet({ datasets: ['epa-sites', 'epa-superfund-npl', 'gone-away'], sites: 'epa-sites' }),
  workingSet({
    slug: 'transmission-corridors',
    name: 'Transmission corridors',
    purpose: '',
    datasets: ['epa-superfund-npl'],
  }),
]

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  auth.role = 'admin'
  mockedCatalog.mockResolvedValue(CATALOG)
  mockedSets.mockResolvedValue(SETS)
})

describe('grouping (P6-3)', () => {
  it('groups by organization by default, by count then name, with the unfiled group last', async () => {
    const w = await mountAt('/datasets?topic=land')
    expect(groupLines(w)).toEqual([
      'TELE (Yale / UMass) · 3 datasets',
      'Memphis Horticulture Society · 1 dataset',
      'NCED partnership · 1 dataset',
      // Two of them, and still last: "nobody said" is housekeeping, not a publisher.
      'No publisher · 2 datasets',
    ])
  })

  it('heads an unknown publisher’s group with the words somebody wrote', async () => {
    const w = await mountAt('/datasets?topic=land')
    expect(groupLines(w)).toContain('Memphis Horticulture Society · 1 dataset')
  })

  it('regroups by topic', async () => {
    const w = await mountAt('/datasets?readiness=held&group=topic')
    expect(groupLines(w)).toEqual(['Land · 7 datasets', 'Environment · 1 dataset', 'No topic · 1 dataset'])
  })

  it('regroups by type', async () => {
    const w = await mountAt('/datasets?readiness=held&group=type')
    expect(groupLines(w)).toEqual([
      'Records without a location · 6 datasets',
      'Sites and points · 2 datasets',
      'Areas and boundaries · 1 dataset',
    ])
  })

  it('pressing a grouping changes the list and puts it in the URL', async () => {
    const w = await mountAt('/datasets?readiness=held')
    await w.get('[data-testid="group-select"]').setValue('type')
    await flushPromises()
    expect(router.currentRoute.value.query.group).toBe('type')
    expect(groupLines(w)[0]).toBe('Records without a location · 6 datasets')
  })
})

describe('remembering the grouping (P6-3)', () => {
  it('remembers a grouping that was pressed, and opens that way next time', async () => {
    const first = await mountAt('/datasets')
    await first.get('[data-testid="group-select"]').setValue('topic')
    await flushPromises()
    expect(localStorage.getItem(GROUP_KEY)).toBe('topic')

    const again = await mountAt('/datasets?readiness=held')
    expect(groupLines(again)[0]).toBe('Land · 7 datasets')
  })

  it('lets a link win over what this browser remembers, without changing it', async () => {
    localStorage.setItem(GROUP_KEY, 'type')
    const w = await mountAt('/datasets?readiness=held&group=topic')
    expect(groupLines(w)[0]).toBe('Land · 7 datasets')
    expect(localStorage.getItem(GROUP_KEY)).toBe('type')
  })

  it('does not fall over when storage refuses to answer', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const w = await mountAt('/datasets?topic=land')
    expect(groupLines(w)[0]).toBe('TELE (Yale / UMass) · 3 datasets')
    vi.restoreAllMocks()
  })
})

describe('the filters, each as a URL key (P6-3)', () => {
  it('q matches every word, in any field', async () => {
    const w = await mountAt('/datasets?q=georgia+landowner')
    expect(rowTitles(w)).toEqual(['TELE landowner profiles — Georgia'])
  })

  it('readiness=held shows what we hold', async () => {
    const w = await mountAt('/datasets?readiness=held')
    expect(rowTitles(w)).toContain('EPA sites in the delta')
    expect(rowTitles(w)).not.toContain('Superfund NPL sites')
  })

  it('readiness=indexed shows what we only point at', async () => {
    const w = await mountAt('/datasets?readiness=indexed')
    expect(rowTitles(w)).toEqual(['Superfund NPL sites'])
  })

  it('readiness=layers shows the public map registry only — an archive dataset that is drawn stays under "Our archive" (audit 2026-11-27, rule B)', async () => {
    const w = await mountAt('/datasets?readiness=layers')
    const titles = rowTitles(w)
    for (const layer of publicLayers()) expect(titles).toContain(layer.name)
    expect(titles).not.toContain('EPA sites in the delta')
    expect(titles).not.toContain('Superfund NPL sites')
  })

  it('the three "Where it lives" counts are disjoint, so they sum to the list', async () => {
    const w = await mountAt('/datasets')
    const counts = w.findAll('[data-testid="readiness-chips"] .chip-count').map(c => Number(c.text()))
    expect(counts).toHaveLength(3)
    expect(counts.reduce((a, b) => a + b, 0)).toBe(rowTitles(w).length)
  })

  it('every filter row says what it filters and resets with one word (audit 2026-11-27, rule A)', async () => {
    const w = await mountAt('/datasets')
    const headings = w.findAll('[data-testid="chips-heading"]').map(h => h.text())
    expect(headings.slice(0, 5)).toEqual(['Where it lives', 'Topic', 'Publisher', 'Type', 'Geography'])
    for (const row of w.findAll('[data-testid="filter-chips"]')) expect(row.get('[data-chip=""]').text()).toBe('All')
    expect(w.findAll('[data-testid="readiness-chips"] [data-chip]').map(c => c.text().replace(/\s*\d+$/, ''))).toEqual([
      'All',
      'Our archive',
      'External source',
      'Public map',
    ])
    // The grouping menu uses the same words as the rows.
    expect(w.get('[data-testid="group-select"] option[value="organization"]').text()).toBe('Publisher')
  })

  it('shows two rows and keeps four behind one control, which a link to a hidden row opens (structural change 1)', async () => {
    const closed = await mountAt('/datasets', { fold: 'closed' })
    expect(closed.findAll('[data-testid="chips-heading"]').map(h => h.text())).toEqual(['Where it lives', 'Topic'])
    expect(closed.find('[data-testid="more-filters-rows"]').exists()).toBe(false)
    const more = closed.get('[data-testid="more-filters"]')
    expect(more.text()).toMatch(/^More filters \([45]\)$/)
    expect(more.attributes('aria-expanded')).toBe('false')
    await more.trigger('click')
    expect(more.text()).toBe('Fewer filters')
    expect(closed.find('[data-testid="organization-chips"]').exists()).toBe(true)

    // Arriving with a publisher chosen: the row that holds it is on the page.
    const arrived = await mountAt('/datasets?organization=tele', { fold: 'closed' })
    expect(arrived.find('[data-testid="more-filters-rows"]').exists()).toBe(true)
    expect(arrived.get('[data-testid="organization-chips"] [data-chip="tele"]').attributes('aria-pressed')).toBe('true')
  })

  it('says how many, how they are grouped, and every filter in force as something you can take off', async () => {
    const w = await mountAt('/datasets?topic=environment&readiness=held', { fold: 'closed' })
    expect(w.get('[data-testid="result-count"]').text()).toBe(`${rowTitles(w).length} ${rowTitles(w).length === 1 ? 'dataset' : 'datasets'}`)
    expect(w.findAll('[data-testid^="active-filter-"]').map(p => p.text().replace(/\s*✕$/, ''))).toEqual(['Our archive', 'Environment'])
    await w.get('[data-testid="active-filter-topic"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.topic).toBeUndefined()
    expect(w.find('[data-testid="active-filter-topic"]').exists()).toBe(false)
    await w.get('[data-testid="clear-filters"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid^="active-filter-"]').exists()).toBe(false)
  })

  it('keeps readiness and gap lines behind "Show details", and on in a queue (Nick, 2026-11-27)', async () => {
    const w = await mountAt('/datasets?q=delta')
    expect(w.find('[data-testid="row-line"]').exists()).toBe(false)
    expect(w.find('[data-testid="row-needs-a-look"]').exists()).toBe(false)
    const toggle = w.get('[data-testid="details-toggle"]')
    expect(toggle.text()).toBe('Show details')
    await toggle.trigger('click')
    expect(toggle.text()).toBe('Hide details')
    expect(w.get('[data-testid="row-line"]').text()).toBe('A table in our archive. Place reports include it.')
    const queue = await mountAt('/datasets?attention=needs-a-look')
    expect(queue.get('[data-testid="details-toggle"]').attributes('aria-pressed')).toBe('true')
  })

  it('offers the empty bucket only while it is the chosen value (finding 6)', async () => {
    const plain = await mountAt('/datasets')
    expect(plain.find('[data-testid="organization-chips"] [data-chip="none"]').exists()).toBe(false)
    expect(plain.find('[data-testid="coverage-chips"] [data-chip="none"]').exists()).toBe(false)
    const chosen = await mountAt('/datasets?organization=none')
    const none = chosen.get('[data-testid="organization-chips"] [data-chip="none"]')
    expect(none.attributes('aria-pressed')).toBe('true')
    expect(none.text()).toMatch(/^No publisher \d+$/)
  })

  it('organization narrows to one publisher, and `none` to the ones with no publisher', async () => {
    const one = await mountAt('/datasets?organization=tele')
    expect(rowTitles(one)).toHaveLength(3)
    const missing = await mountAt('/datasets?organization=none')
    expect(rowTitles(missing).sort()).toEqual(['A table nobody filed', 'Parcel notes A', 'Parcel notes B'])
  })

  it('topic and type narrow the list', async () => {
    const byTopic = await mountAt('/datasets?topic=environment&readiness=held')
    expect(rowTitles(byTopic)).toEqual(['EPA sites in the delta'])
    const byType = await mountAt('/datasets?type=areas')
    expect(rowTitles(byType).sort()).toEqual(['Conservation easements', 'Superfund NPL sites'])
  })

  it('writes a pressed chip into the URL, so the narrowed list is a link', async () => {
    const w = await mountAt('/datasets')
    await w.get('[data-testid="organization-chips"] [data-chip="tele"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.organization).toBe('tele')
    expect(rowTitles(w)).toHaveLength(3)
  })
})

describe('the rows (P6-3)', () => {
  it('shows an archive dataset once, badged "Our archive" AND "Map", with its type, topic and verdict', async () => {
    const w = await mountAt('/datasets?q=delta')
    const rows = w.findAll('[data-testid="dataset-row"]')
    expect(rows).toHaveLength(1)
    const row = rows[0]
    expect(row.get('[data-testid="row-badge"]').text()).toBe('Our archive')
    expect(row.get('[data-testid="row-layer-badge"]').text()).toBe('Map')
    expect(row.get('[data-testid="row-type"]').text()).toBe('Sites and points')
    expect(row.get('[data-testid="row-topic"]').text()).toBe('Environment')
    expect(row.get('[data-testid="row-organization"]').text()).toBe('US EPA')
    await openDetails(w)
    expect(row.get('[data-testid="row-line"]').text()).toBe('A table in our archive. Place reports include it.')
    expect(row.attributes('href')).toBe('/library/epa-sites')
  })

  it('badges an indexed source as an External source and says it is not copied here', async () => {
    const w = await mountAt('/datasets?readiness=indexed')
    const row = w.get('[data-testid="dataset-row"]')
    expect(row.get('[data-testid="row-badge"]').text()).toBe('External source')
    expect(row.find('[data-testid="row-layer-badge"]').exists()).toBe(false)
    await openDetails(w)
    expect(row.get('[data-testid="row-line"]').text()).toContain('An external source, looked up when asked.')
  })

  it('lists a public map layer as a row of its own, with its publisher and its about page', async () => {
    const w = await mountAt('/datasets?q=contamination')
    const rows = w.findAll('[data-testid="dataset-row"]')
    expect(rows.length).toBeGreaterThan(0)
    const layer = rows.find(r => r.get('[data-testid="row-badge"]').text() === 'Public map')!
    expect(layer.get('[data-testid="row-type"]').text()).toBe('Statistics by county or tract')
    expect(layer.get('[data-testid="row-organization"]').text()).toBe('US EPA')
    expect(layer.attributes('href')).toBe('/layers/contamination')
  })

  it('leaves out anything that is not a dataset, and anything archived', async () => {
    const w = await mountAt('/datasets')
    const titles = rowTitles(w)
    expect(titles).not.toContain('Start here')
    expect(titles).not.toContain('An idea')
    expect(titles).not.toContain('Superseded table')
  })
})

// DW-1: the pane's library list nests a dataset's measures under it; this
// row carries the same count, after the Type segment, as "+N measures".
describe('"+N measures" on the row (DW-1)', () => {
  const MEASURED: CatalogEntry[] = [
    e({
      slug: 'cejst',
      title: 'CEJST county burden',
      category: 'environment',
      shape: 'areas',
      shapeLabel: 'Areas and boundaries',
      measureCount: 9,
      meta: { layer: { geometry: 'county' } },
    }),
    e({
      slug: 'no-measures',
      title: 'A table with nothing nested',
      category: 'environment',
      shape: 'records',
      shapeLabel: 'Records without a location',
    }),
  ]

  beforeEach(() => mockedCatalog.mockResolvedValue(MEASURED))

  it('shows "+N measures" right after the Type segment when the dataset has measures', async () => {
    const w = await mountAt('/datasets')
    const row = w.findAll('[data-testid="dataset-row"]').find(r => r.text().includes('CEJST county burden'))!
    const meta = row.get('.row-meta-line')
    expect(meta.get('[data-testid="row-measures"]').text()).toBe('+9 measures')
    // No publisher and no coverage on this fixture, so the meta line is
    // exactly Type, then measures, then Topic — measures sits right after
    // the Type segment, as the ticket asks.
    expect(meta.findAll('span').map(s => s.attributes('data-testid'))).toEqual(['row-type', 'row-measures', 'row-topic'])
  })

  it('says nothing on a row with no measures, rather than "+0 measures"', async () => {
    const w = await mountAt('/datasets')
    const row = w.findAll('[data-testid="dataset-row"]').find(r => r.text().includes('A table with nothing nested'))!
    expect(row.find('[data-testid="row-measures"]').exists()).toBe(false)
  })
})

describe('the page’s states (P6-3)', () => {
  it('shows a skeleton while the catalog is on its way', async () => {
    let release = (_: CatalogEntry[]) => {}
    mockedCatalog.mockReturnValue(new Promise(resolve => (release = resolve)) as never)
    const w = await mountAt('/datasets')
    expect(w.find('[data-testid="datasets-loading"]').exists()).toBe(true)
    release(CATALOG)
    await flushPromises()
    expect(w.find('[data-testid="datasets-loading"]').exists()).toBe(false)
  })

  it('says so when a filter matches nothing, and offers to clear it', async () => {
    const w = await mountAt('/datasets?q=nothing-matches-this')
    expect(w.get('[data-testid="datasets-empty"]').text()).toContain('Nothing matches these filters')
    await w.get('[data-testid="datasets-empty"] .link-btn').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.q).toBeUndefined()
  })

  it('says so when the catalog will not load', async () => {
    mockedCatalog.mockRejectedValue(new Error('nope'))
    const w = await mountAt('/datasets')
    expect(w.get('[data-testid="datasets-error"]').text()).toContain('did not load')
  })
})

describe('phone layout (P5-60 guards)', () => {
  const phone = mediaBlock(readStyles('src/views/DatasetsView.vue'), 640)

  it('folds the filters behind one button, and says how many are on', async () => {
    const w = await mountAt('/datasets?readiness=held')
    const toggle = w.get('[data-testid="phone-filters"]')
    expect(toggle.text()).toBe('Filters (1 on)')
    // The class is what a phone hides by; a wide window ignores it.
    expect(w.get('#datasets-filters').classes()).toContain('blo-filters--closed')
    await toggle.trigger('click')
    expect(w.get('#datasets-filters').classes()).not.toContain('blo-filters--closed')
    expect(toggle.attributes('aria-expanded')).toBe('true')
  })

  it('gives the search box a thumb-sized target that does not zoom iOS', () => {
    expect(ruleFor(phone, '.search-input')).toContain('min-height: 44px')
    expect(ruleFor(phone, '.search-input')).toContain('font-size: 16px')
  })
})

describe('one attention queue, opened from the landing (P6-5)', () => {
  it('answers the publisher queue with the datasets that name nobody the vocabulary knows', async () => {
    const w = await mountAt('/datasets?attention=no-organization')
    // Memphis Horticulture Society is a real publisher but not a vocabulary
    // id, so it is on the queue too — somebody has to add the alias, which is
    // exactly what the row is for. (Rows keep the page's own grouping order.)
    expect(rowTitles(w)).toEqual(['Community gardens', 'Parcel notes A', 'Parcel notes B', 'A table nobody filed'])
    expect(w.get('[data-testid="datasets-queue-note"]').text()).toContain('Datasets with no publisher')
  })

  it('answers the topic queue with the datasets that say nothing about what they are', async () => {
    const w = await mountAt('/datasets?attention=uncategorised')
    expect(rowTitles(w)).toEqual(['A table nobody filed'])
  })

  it('never puts a registry layer on a queue — it has no manifest to be missing anything', async () => {
    const w = await mountAt('/datasets?attention=no-organization')
    expect(rowTitles(w).some(title => publicLayers().some(layer => layer.name === title))).toBe(false)
  })

  it('shows nothing, and names no queue, for a key nobody has heard of', async () => {
    const w = await mountAt('/datasets?attention=not-a-queue')
    expect(rowTitles(w)).toEqual([])
    expect(w.find('[data-testid="datasets-queue-note"]').exists()).toBe(false)
  })

  it('leaves the queue behind when the reader asks to see everything', async () => {
    const w = await mountAt('/datasets?attention=uncategorised')
    await w.get('[data-testid="datasets-queue-note"] button').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.attention).toBeUndefined()
    expect(rowTitles(w).length).toBeGreaterThan(5)
  })

  it('shows no queue note at all on the plain page', async () => {
    const w = await mountAt('/datasets')
    expect(w.find('[data-testid="datasets-queue-note"]').exists()).toBe(false)
  })
})

/**
 * P6-33: one row in place of four. The count being distinct ENTRIES rather
 * than summed gaps is the case this browser shows most clearly — a dataset
 * with no publisher and no coverage was two rows of work and is one.
 */
describe('the needs-a-look queue (P6-33, P6-34)', () => {
  it('lists each entry once however many of its fields are blank', async () => {
    const rolled = await mountAt('/datasets?attention=needs-a-look')
    const titles = rowTitles(rolled)
    expect(new Set(titles).size).toBe(titles.length)
    const parts = new Set<string>()
    for (const key of ['uncategorised', 'no-organization', 'no-coverage', 'no-answers-line', 'no-summary', 'unverified']) {
      for (const title of rowTitles(await mountAt(`/datasets?attention=${key}`))) parts.add(title)
    }
    // P6-23's invariant: the list a row opens is exactly the set its count
    // came from.
    expect([...titles].sort()).toEqual([...parts].sort())
    expect(rolled.get('[data-testid="datasets-queue-note"]').text()).toContain('Needs a look')
  })

  it('names the fields on the row, so the collapse loses nothing', async () => {
    const w = await mountAt('/datasets?attention=needs-a-look')
    const lines = w.findAll('[data-testid="row-needs-a-look"]').map(p => p.text())
    // "A table nobody filed" is missing all six — one row, six fields named.
    expect(lines).toContain('no topic · no publisher · no coverage · no answers line · no period covered · no published date')
    expect(w.findAll('[data-testid="needs-a-look-field"]').length).toBeGreaterThan(0)
  })

  it('never offers the actions on a public map layer, which has no manifest', async () => {
    const w = await mountAt('/datasets?attention=needs-a-look')
    expect(rowTitles(w).some(title => publicLayers().some(layer => layer.name === title))).toBe(false)
  })

  it('keeps the deciding off the plain browse page', async () => {
    const plain = await mountAt('/datasets')
    expect(plain.find('[data-testid="needs-a-look-field"]').exists()).toBe(false)
  })

  it('accounts for the rows that live in the other browser (P6-23)', async () => {
    // The landing links a queue to ONE browser, by majority, and the roll-up
    // mixes kinds — so the list has to say where the rest went rather than
    // quietly showing fewer rows than the panel counted.
    mockedCatalog.mockResolvedValue([
      e({ slug: 'landholders', kind: 'dataset', title: 'Landholders', status: 'published' }),
      e({ slug: 'memo', kind: 'document', title: 'A memo', status: 'published' }),
      e({ slug: 'note', kind: 'note', title: 'A note', status: 'open' }),
    ])
    const w = await mountAt('/datasets?attention=needs-a-look')
    expect(rowTitles(w)).toEqual(['Landholders'])
    const elsewhere = w.get('[data-testid="datasets-queue-elsewhere"]')
    expect(elsewhere.text()).toContain('2 more are in the docs browser')
    expect(elsewhere.attributes('href')).toBe('/docs?attention=needs-a-look')
  })

  it('says nothing about another browser on a queue that does not span one', async () => {
    // `no-coverage` asks only `dataset` and `source` (PUBLISHED_KINDS), and both
    // of those live here — so there is no elsewhere to point at. NOT
    // `uncategorised`, which asks documents, notes and incoming too
    // (TOPICABLE_KINDS) and therefore really does span the two browsers.
    const w = await mountAt('/datasets?attention=no-coverage')
    expect(w.find('[data-testid="datasets-queue-elsewhere"]').exists()).toBe(false)
  })
})

describe('publisher roll-up (P6-25)', () => {
  const usda = (slug: string, title: string, organization: string, organizationLabel: string): CatalogEntry =>
    e({ slug, title, category: 'land', organization, organizationLabel, shape: 'records', shapeLabel: 'Records without a location' })

  const SUB_UNITS: CatalogEntry[] = [
    usda('nass-a', 'Cropland layer', 'usda-nass', 'USDA · NASS'),
    usda('nass-b', 'Census of agriculture', 'usda-nass', 'USDA · NASS'),
    usda('nrcs-a', 'Soil survey', 'usda-nrcs', 'USDA · NRCS'),
    usda('fs-a', 'Heirs property research', 'usda-fs', 'USDA · Forest Service'),
  ]

  beforeEach(() => mockedCatalog.mockResolvedValue(SUB_UNITS))

  it('files every sub-unit under one USDA heading, counted as their sum', async () => {
    const w = await mountAt('/datasets?topic=land')
    expect(groupLines(w)).toEqual(['USDA · 4 datasets'])
  })

  it('still names the sub-unit on the row', async () => {
    const w = await mountAt('/datasets?topic=land')
    expect(w.findAll('[data-testid="row-organization"]').map(r => r.text())).toEqual([
      'USDA · NASS',
      'USDA · NASS',
      'USDA · NRCS',
      'USDA · Forest Service',
    ])
  })

  it('offers one USDA chip, and filtering by it keeps every sub-unit', async () => {
    const w = await mountAt('/datasets?topic=land')
    const chips = w.get('[data-testid="organization-chips"]').findAll('[data-chip]')
    expect(chips.map(c => c.attributes('data-chip'))).toEqual(['', 'usda'])
    expect(chips[1].text()).toBe('USDA 4')
    const filtered = await mountAt('/datasets?topic=land&organization=usda')
    expect(rowTitles(filtered)).toHaveLength(4)
  })

  it('leaves a publisher with no parent exactly where it was', async () => {
    mockedCatalog.mockResolvedValue([...SUB_UNITS, tele('tele-a', 'Landowner profiles')])
    const w = await mountAt('/datasets?topic=land')
    expect(groupLines(w)).toEqual(['USDA · 4 datasets', 'TELE (Yale / UMass) · 1 dataset'])
  })
})

describe('a chosen chip survives a combination that matches nothing (P6-22)', () => {
  it('keeps the publisher chip, at zero, when the query excludes every one of its rows', async () => {
    // The audit's repro: pick US EPA, then search for a word only a BLO row has.
    const w = await mountAt('/datasets?organization=epa&q=nobody')
    const chips = w.get('[data-testid="organization-chips"]').findAll('[data-chip]')
    const epa = chips.find(c => c.attributes('data-chip') === 'epa')
    expect(epa, 'the chip you pressed must still be there to un-press').toBeTruthy()
    expect(epa!.text()).toBe('US EPA 0')
    expect(epa!.attributes('aria-pressed')).toBe('true')
  })

  // The sibling counts are not a contradiction, they are the way out: "EPA 0,
  // BLO 3" reads as "nothing here, but three next door". That only works once
  // the 0 is visible — which is the whole of this fix.
  it('keeps the other publishers countable, so the empty state has an exit', async () => {
    const w = await mountAt('/datasets?organization=epa&q=nobody')
    expect(rowTitles(w)).toHaveLength(0)
    const chips = w.get('[data-testid="organization-chips"]').findAll('[data-chip]:not([data-chip=""])')
    expect(chips.find(c => c.attributes('data-chip') === 'epa')!.text()).toBe('US EPA 0')
    // The exits that remain now the gap chip is not offered (finding 6, UX
    // audit 2026-11-27): the empty state's own Clear, and the result line's.
    expect(w.get('[data-testid="datasets-empty"]').text()).toContain('Clear filters')
    expect(w.find('[data-testid="clear-filters"]').exists()).toBe(true)
  })
})

/**
 * P6-19. The question the page could not answer: what do we hold for Georgia?
 *
 * The fixture is the real library's shape in miniature — nationwide rows, one
 * table per state, one table whose rows cross three state lines, and three
 * nobody could place — plus the fifteen public layers, every one of which is
 * a county value for the whole country.
 */
describe('coverage, as a chip row and a grouping (P6-19)', () => {
  const chips = (w: Wrapper) =>
    w
      .get('[data-testid="coverage-chips"]')
      .findAll('[data-chip]')
      .map(c => ({ value: c.attributes('data-chip'), text: c.text() }))

  it('offers National and the states actually present, count-ordered, with the gap last', async () => {
    const w = await mountAt()
    expect(chips(w)).toEqual([
      { value: '', text: 'All' },
      // 15 registry layers + the two EPA rows + the easements.
      { value: 'national', text: 'National 18' },
      // Georgia and Mississippi are each named by a one-state table AND by the
      // Memphis directory; Alabama and Tennessee by one row each.
      { value: 'GA', text: 'Georgia 2' },
      { value: 'MS', text: 'Mississippi 2' },
      { value: 'AL', text: 'Alabama 1' },
      { value: 'TN', text: 'Tennessee 1' },
      // The gap ("No coverage 3") is not offered unless chosen — finding 6.
    ])
  })

  it('answers "what do we hold for Georgia?" — including a table that covers it among others', async () => {
    const w = await mountAt('/datasets?coverage=GA')
    expect(rowTitles(w).sort()).toEqual(['Community gardens', 'TELE landowner profiles — Georgia'])
  })

  it('does not put a nationwide dataset under any single state', async () => {
    const w = await mountAt('/datasets?coverage=GA')
    expect(rowTitles(w)).not.toContain('EPA sites in the delta')
    expect(rowTitles(w)).not.toContain('Conservation easements')
    // It is under National, where it belongs, with every registry layer.
    const national = await mountAt('/datasets?coverage=national')
    expect(rowTitles(national)).toContain('EPA sites in the delta')
    expect(rowTitles(national)).toHaveLength(18)
  })

  it('lists the ones nothing could place, rather than calling them national', async () => {
    const w = await mountAt('/datasets?coverage=none')
    expect(rowTitles(w).sort()).toEqual(['A table nobody filed', 'Parcel notes A', 'Parcel notes B'])
    // And the same set through the attention queue the landing counts.
    const queue = await mountAt('/datasets?attention=no-coverage')
    expect(rowTitles(queue).sort()).toEqual(['A table nobody filed', 'Parcel notes A', 'Parcel notes B'])
  })

  it('makes the list, the group counts and the facet counts agree under a state filter', async () => {
    const w = await mountAt('/datasets?coverage=GA&group=geography')
    // Two rows, two groups of one, and the chip says two.
    expect(rowTitles(w)).toHaveLength(2)
    expect(groupLines(w)).toEqual(['Georgia · 1 dataset', 'Several states · 1 dataset'])
    const ga = chips(w).find(c => c.value === 'GA')
    expect(ga!.text).toBe('Georgia 2')
  })

  it('groups by geography under one heading per row, naming the state when one names it', async () => {
    const w = await mountAt('/datasets?group=geography')
    expect(groupLines(w)).toEqual([
      'National · 18 datasets',
      // A row covering three states is headed once, not three times — a
      // heading has to total the list.
      'Alabama · 1 dataset',
      'Georgia · 1 dataset',
      'Mississippi · 1 dataset',
      'Several states · 1 dataset',
      'No coverage · 3 datasets',
    ])
  })

  it('offers Geography as the fourth grouping, and remembers it when pressed', async () => {
    const w = await mountAt()
    await w.get('[data-testid="group-select"]').setValue('geography')
    await flushPromises()
    expect(router.currentRoute.value.query.group).toBe('geography')
    expect(localStorage.getItem(GROUP_KEY)).toBe('geography')
  })

  it('honours the `state=` spelling a link from the chat or MCP uses', async () => {
    const w = await mountAt('/datasets?state=GA')
    expect(rowTitles(w)).toHaveLength(2)
    // Reading a link does not rewrite it, exactly as every other filter here
    // behaves — but the page's own key is what a chip press writes.
    await w.get('[data-testid="coverage-chips"] [data-chip="AL"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.coverage).toBe('AL')
    expect(rowTitles(w)).toEqual(['TELE landowner profiles — Alabama'])
  })

  it('narrows by a scope word the chips do not offer, which is what MCP sends', async () => {
    const w = await mountAt('/datasets?coverage=multi-state')
    expect(rowTitles(w)).toEqual(['Community gardens'])
  })

  it('keeps the chosen state chip at zero when the combination matches nothing (P6-22)', async () => {
    const w = await mountAt('/datasets?coverage=AL&q=nobody')
    expect(rowTitles(w)).toHaveLength(0)
    const al = chips(w).find(c => c.value === 'AL')
    expect(al, 'the chip you pressed must still be there to un-press').toBeTruthy()
    expect(al!.text).toBe('Alabama 0')
  })

  it('is cleared by Clear filters, like every other chip', async () => {
    const w = await mountAt('/datasets?coverage=AL&q=nobody')
    expect(w.get('[data-testid="datasets-empty"]').text()).toContain('Nothing matches these filters')
    await w.get('[data-testid="datasets-empty"] .link-btn').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.coverage).toBeUndefined()
    expect(rowTitles(w).length).toBeGreaterThan(2)
  })

  it('finds a state by typing its name, including through a multi-state table', async () => {
    const w = await mountAt('/datasets?q=tennessee')
    // Nothing in this title says Tennessee — the coverage reading does.
    expect(rowTitles(w)).toEqual(['Community gardens'])
  })
})

/**
 * P7-1. The question the page could not answer: *which datasets is this
 * project still missing?*
 *
 * A working set is "these datasets, together, for this purpose", so narrowing
 * to one turns this list into that project's sourcing checklist — and the
 * progress line counts the set's own member list, which is exactly what the
 * chip opened.
 */
describe('in a working set, as a chip row and a progress line (P7-1)', () => {
  const chips = (w: Wrapper) =>
    w
      .get('[data-testid="working-set-chips"]')
      .findAll('[data-chip]')
      .map(c => ({ value: c.attributes('data-chip'), text: c.text() }))

  it('offers a chip per set, plus the datasets no set names', async () => {
    const w = await mountAt('/datasets')
    expect(chips(w)).toEqual([
      { value: '', text: 'All' },
      // Counted by VALUE, so a dataset in two sets adds one to each.
      { value: 'memphis-redevelopment', text: 'Memphis redevelopment 2' },
      { value: 'transmission-corridors', text: 'Transmission corridors 1' },
      // "In no working set 23" is a gap, offered only while chosen (finding 6).
    ])
    const chosen = await mountAt('/datasets?workingSet=none')
    expect(chosen.get('[data-testid="working-set-chips"] [data-chip="none"]').text()).toBe(`${NO_WORKING_SET_LABEL} 23`)
  })

  it('narrows to one set’s members', async () => {
    const w = await mountAt('/datasets?workingSet=memphis-redevelopment')
    expect(rowTitles(w)).toEqual(['EPA sites in the delta', 'Superfund NPL sites'])
  })

  it('narrows to the datasets no set names', async () => {
    const w = await mountAt('/datasets?workingSet=none')
    expect(rowTitles(w)).not.toContain('EPA sites in the delta')
    expect(rowTitles(w)).toContain('A table nobody filed')
  })

  it('says how far the set’s sourcing has got, counting what it NAMES', async () => {
    const w = await mountAt('/datasets?workingSet=memphis-redevelopment')
    const note = w.get('[data-testid="working-set-note"]')
    expect(note.text()).toContain('Memphis redevelopment')
    expect(note.text()).toContain('What bears on siting')
    // Three named, one of which the library no longer has. P12-1: the COUNT
    // leads — "1 of 3 held" put a ratio first whose halves are the same
    // number on every healthy set. The exception still earns its clause, and
    // the denominator stays 3, which is P6-23's rule and the honest number.
    expect(w.get('[data-testid="working-set-progress"]').text()).toBe(
      '3 datasets · 1 no longer in the library',
    )
  })

  it('offers a place report scoped to the set — the whole point of the object', async () => {
    const w = await mountAt('/datasets?workingSet=memphis-redevelopment')
    expect(w.get('[data-testid="working-set-place"]').attributes('href')).toBe('/place?set=memphis-redevelopment')
  })

  it('says nothing about a set when the page is not narrowed to one', async () => {
    const w = await mountAt('/datasets')
    expect(w.find('[data-testid="working-set-note"]').exists()).toBe(false)
  })

  it('keeps the chosen set chip at zero when the combination matches nothing (P6-22)', async () => {
    const w = await mountAt('/datasets?workingSet=memphis-redevelopment&q=nobody')
    expect(rowTitles(w)).toHaveLength(0)
    const chosen = chips(w).find(c => c.value === 'memphis-redevelopment')
    expect(chosen, 'the chip you pressed must still be there to un-press').toBeTruthy()
    expect(chosen!.text).toBe('Memphis redevelopment 0')
  })

  it('is cleared by Clear filters, like every other chip', async () => {
    const w = await mountAt('/datasets?workingSet=memphis-redevelopment&q=nobody')
    await w.get('[data-testid="datasets-empty"] .link-btn').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.workingSet).toBeUndefined()
  })

  /** A chip row offering nothing but "Every dataset" is a control that does
   *  nothing — and it is what every library looks like before the first set. */
  it('draws no chip row at all when there are no working sets', async () => {
    mockedSets.mockResolvedValue([])
    const w = await mountAt('/datasets')
    expect(w.find('[data-testid="working-set-chips"]').exists()).toBe(false)
    expect(rowTitles(w).length).toBeGreaterThan(5)
  })

  /** The catalog IS this page; the sets are one filter row on it. */
  it('still lists every dataset when the working sets could not be loaded', async () => {
    mockedSets.mockRejectedValue(new Error('bucket unhappy'))
    const w = await mountAt('/datasets')
    expect(w.find('[data-testid="datasets-error"]').exists()).toBe(false)
    expect(w.find('[data-testid="working-set-chips"]').exists()).toBe(false)
    expect(rowTitles(w).length).toBeGreaterThan(5)
  })
})

/**
 * DW-8: "Data from 2019–2023" / "As of October 2026" on the row, after
 * Geography — nothing when the entry carries no date signal at all.
 */
describe('"Data from …" on the row (DW-8)', () => {
  const DATED: CatalogEntry[] = [
    // The real shape: an archived federal dataset whose only date is the
    // period it covers (DW-7's "CEJST 2022").
    e({
      slug: 'cejst',
      title: 'CEJST county burden',
      category: 'environment',
      shape: 'areas',
      shapeLabel: 'Areas and boundaries',
      dates: { covers: '2022' },
    }),
    // A living inventory: no period, a release date instead.
    e({
      slug: 'power-plants',
      title: 'Power plant inventory',
      category: 'environment',
      shape: 'points',
      shapeLabel: 'Sites and points',
      dates: { published: '2024-06' },
    }),
    // Nothing has been tagged yet.
    e({ slug: 'untagged', title: 'A table with no date yet', category: 'environment', shape: 'records', shapeLabel: 'Records without a location' }),
  ]

  beforeEach(() => mockedCatalog.mockResolvedValue(DATED))

  it('shows "Data from <year>" for a row whose date is a period it covers', async () => {
    const w = await mountAt('/datasets')
    const row = w.findAll('[data-testid="dataset-row"]').find(r => r.text().includes('CEJST county burden'))!
    expect(row.get('[data-testid="row-when"]').text()).toBe('Data from 2022')
  })

  it('falls back to "Published <when>" for a row with a release date and no covers period', async () => {
    const w = await mountAt('/datasets')
    const row = w.findAll('[data-testid="dataset-row"]').find(r => r.text().includes('Power plant inventory'))!
    expect(row.get('[data-testid="row-when"]').text()).toBe('Published June 2024')
  })

  it('shows nothing for a row with no date signal at all', async () => {
    const w = await mountAt('/datasets')
    const row = w.findAll('[data-testid="dataset-row"]').find(r => r.text().includes('A table with no date yet'))!
    expect(row.find('[data-testid="row-when"]').exists()).toBe(false)
  })

  it('shows "Data from <year>" for a public map layer, from its declared vintage', async () => {
    const w = await mountAt('/datasets?readiness=layers')
    const layer = publicLayers().find(l => typeof l.year === 'number')!
    const row = w.findAll('[data-testid="dataset-row"]').find(r => r.text().includes(layer.name))!
    expect(row.get('[data-testid="row-when"]').text()).toBe(`Data from ${layer.year}`)
  })
})

/**
 * DW-9: a Covers row behind "More filters", bucketed by the END year of
 * `when` — this year and the two before it on their own, five-year bands
 * down to 2020, then Older, then (DP-A9) "Not stated" for a row with no date
 * at all, which is a value of its own and not a hidden gap bucket.
 * Pinned to today (2026-12-08) with a fixed clock, per the test-suite's own
 * rule that a date-bucketed test must not be tied to the day it runs.
 */
describe('the Covers facet (DW-9)', () => {
  const DATED: CatalogEntry[] = [
    e({ slug: 'this-year', title: 'This year’s survey', category: 'environment', dates: { covers: '2026' } }),
    e({ slug: 'last-year', title: 'Last year’s survey', category: 'environment', dates: { covers: '2025' } }),
    e({ slug: 'two-back', title: 'Two years back', category: 'environment', dates: { covers: '2024' } }),
    e({ slug: 'cejst', title: 'CEJST county burden', category: 'environment', dates: { covers: '2022' } }),
    e({ slug: 'in-the-band', title: 'An older table', category: 'environment', dates: { covers: '2021/2023' } }),
    e({ slug: 'ancient', title: 'An ancient table', category: 'environment', dates: { covers: '2015' } }),
    e({ slug: 'untagged', title: 'A table with no date yet', category: 'environment' }),
  ]

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-08T12:00:00Z'))
    mockedCatalog.mockResolvedValue(DATED)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('offers this year, the two before it, one band down to 2020, Older, and Not stated — for today (2026-12-08)', async () => {
    const w = await mountAt('/datasets?readiness=held')
    const labels = w.get('[data-testid="covers-chips"]').findAll('[data-chip]').map(c => c.text().replace(/\s*\d+$/, ''))
    expect(labels).toEqual(['All', '2026', '2025', '2024', '2020–2023', 'Older', 'Not stated'])
  })

  it('counts each bucket off the rows in it, including a zero for a bucket nothing is in', async () => {
    const w = await mountAt('/datasets?readiness=held')
    const counts = Object.fromEntries(
      w.get('[data-testid="covers-chips"]').findAll('[data-chip]').map(c => [c.attributes('data-chip'), c.text().match(/(\d+)$/)?.[1]]),
    )
    expect(counts['2026']).toBe('1')
    expect(counts['2025']).toBe('1')
    expect(counts['2024']).toBe('1')
    // 2022 and 2021/2023 (end year 2023) both land in the 2020–2023 band.
    expect(counts['2020-2023']).toBe('2')
    expect(counts['older']).toBe('1')
  })

  it('narrows the list to the chosen bucket', async () => {
    const w = await mountAt('/datasets?readiness=held&covers=2020-2023')
    expect(rowTitles(w).sort()).toEqual(['An older table', 'CEJST county burden'])
  })

  /**
   * DP-A9. This row's empty bucket is NOT the other rows' "gap in the
   * catalogue": a dataset with no covers date is the common case, so hiding
   * the bucket until it was chosen left eleven of eighteen "water" rows in no
   * bucket a reader could see. It is offered like any other value, and its
   * URL value is unchanged.
   */
  it('offers Not stated as a value of its own, not a hidden gap bucket', async () => {
    const plain = await mountAt('/datasets?readiness=held')
    const none = plain.get('[data-testid="covers-chips"] [data-chip="none"]')
    expect(none.text()).toBe('Not stated 1')
    // Still `covers=none` in the URL, and still "the rows with no value".
    const chosen = await mountAt('/datasets?readiness=held&covers=none')
    expect(rowTitles(chosen)).toEqual(['A table with no date yet'])
    expect(chosen.get('[data-testid="covers-chips"] [data-chip="none"]').attributes('aria-pressed')).toBe('true')
    expect(chosen.get('[data-testid="active-filter-covers"]').text()).toBe('Not stated ✕')
  })

  it('partitions the result: the bucket counts sum to the result count', async () => {
    const w = await mountAt('/datasets?readiness=held')
    const counts = w
      .get('[data-testid="covers-chips"]')
      .findAll('[data-chip]')
      .filter(c => c.attributes('data-chip') !== '')
      .map(c => Number(c.text().match(/(\d+)$/)?.[1] ?? 0))
    const total = Number(w.get('[data-testid="result-count"]').text().match(/^(\d+)/)![1])
    expect(counts.reduce((sum, n) => sum + n, 0)).toBe(total)
    expect(total).toBe(DATED.length)
  })

  it('buckets an interval on its END year, as DW-9 intended', async () => {
    // `2021/2023` is a 2023 table — a period's end is the more recent fact
    // about it, and the one worth grouping on.
    const w = await mountAt('/datasets?readiness=held&covers=2020-2023')
    expect(rowTitles(w)).toContain('An older table')
    // And not under its start year's band, which for this clock is "Older".
    const older = await mountAt('/datasets?readiness=held&covers=older')
    expect(rowTitles(older)).toEqual(['An ancient table'])
  })

  it('is removable as a pill, and cleared by Clear filters', async () => {
    const w = await mountAt('/datasets?readiness=held&covers=2026')
    expect(w.get('[data-testid="active-filter-covers"]').text()).toBe('2026 ✕')
    await w.get('[data-testid="active-filter-covers"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.covers).toBeUndefined()
  })

  it('opens the fold when a link names the covers bucket (structural change 1)', async () => {
    const closed = await mountAt('/datasets?covers=2026', { fold: 'closed' })
    expect(closed.find('[data-testid="more-filters-rows"]').exists()).toBe(true)
    expect(closed.get('[data-testid="covers-chips"] [data-chip="2026"]').attributes('aria-pressed')).toBe('true')
  })

  it('has the heading right after Geography, the visible rows unchanged', async () => {
    const w = await mountAt('/datasets')
    const headings = w.findAll('[data-testid="chips-heading"]').map(h => h.text())
    expect(headings.slice(0, 5)).toEqual(['Where it lives', 'Topic', 'Publisher', 'Type', 'Geography'])
    expect(headings[5]).toBe('Data from')
  })
})

/**
 * DW-9: "Newest data first" — client-side, before grouping, a stable sort on
 * `coversYear` descending with unknown last and ties keeping catalog order.
 */
describe('ordering by newest data (DW-9)', () => {
  const DATED: CatalogEntry[] = [
    e({ slug: 'cejst', title: 'CEJST county burden', category: 'environment', dates: { covers: '2022' } }),
    e({ slug: 'this-year', title: 'This year’s survey', category: 'environment', dates: { covers: '2026' } }),
    e({ slug: 'untagged', title: 'A table with no date yet', category: 'environment' }),
    e({ slug: 'last-year', title: 'Last year’s survey', category: 'environment', dates: { covers: '2025' } }),
  ]

  beforeEach(() => mockedCatalog.mockResolvedValue(DATED))

  it('defaults to catalog order, with no order= in the URL', async () => {
    const w = await mountAt('/datasets?readiness=held')
    // DP-C7: "Catalog order" keeps a real id now (it has to, to survive a
    // search where the DEFAULT is Relevance instead) — but a plain visit
    // with no search still opens on it, and still writes no `order=`.
    expect((w.get('[data-testid="order-select"]').element as HTMLSelectElement).value).toBe('catalog')
    expect(rowTitles(w)).toEqual(DATED.map(entry => entry.title))
    expect(router.currentRoute.value.query.order).toBeUndefined()
  })

  it('sorts newest data first, unknown last, and writes order=newest', async () => {
    const w = await mountAt('/datasets?readiness=held')
    await w.get('[data-testid="order-select"]').setValue('newest')
    await flushPromises()
    expect(router.currentRoute.value.query.order).toBe('newest')
    expect(rowTitles(w)).toEqual([
      'This year’s survey',
      'Last year’s survey',
      'CEJST county burden',
      'A table with no date yet',
    ])
  })

  it('keeps catalog order for rows that tie — same year, or both unknown', async () => {
    mockedCatalog.mockResolvedValue([
      e({ slug: 'tied-a', title: 'Tied A', category: 'environment', dates: { covers: '2020' } }),
      e({ slug: 'tied-b', title: 'Tied B', category: 'environment', dates: { covers: '2020' } }),
      e({ slug: 'unknown-a', title: 'Unknown A', category: 'environment' }),
      e({ slug: 'unknown-b', title: 'Unknown B', category: 'environment' }),
    ])
    const w = await mountAt('/datasets?readiness=held&order=newest')
    expect(rowTitles(w)).toEqual(['Tied A', 'Tied B', 'Unknown A', 'Unknown B'])
  })

  it('opens reading "newest" from a link, without remembering it for next time', async () => {
    const w = await mountAt('/datasets?readiness=held&order=newest')
    expect((w.get('[data-testid="order-select"]').element as HTMLSelectElement).value).toBe('newest')
    const again = await mountAt('/datasets?readiness=held')
    expect((again.get('[data-testid="order-select"]').element as HTMLSelectElement).value).toBe('catalog')
  })
})

/**
 * DP-C7: "ordering gains Relevance (default while a search is active: title
 * hits first, then description, then tags/columns)" — so an 18-hit search
 * is no longer read in whatever order the catalog happens to list it, with
 * no separate control to find. Grouping by publisher stays exactly the
 * choice it always was.
 */
describe('ordering by relevance while searching (DP-C7)', () => {
  const SEARCH: CatalogEntry[] = [
    // The query only answers in its description.
    e({ slug: 'parcels', title: 'Parcel records', category: 'land', meta: { description: 'Includes water rights.' } }),
    // The query is right there in the title.
    e({ slug: 'wells', title: 'Water wells', category: 'environment' }),
    // The query answers in a tag only.
    e({ slug: 'budget', title: 'County budget lines', category: 'strategy', tags: ['water'] }),
  ]

  beforeEach(() => mockedCatalog.mockResolvedValue(SEARCH))

  it('defaults to Relevance — title hits first — the instant a search is active, with no order= written', async () => {
    const w = await mountAt('/datasets?q=water')
    expect((w.get('[data-testid="order-select"]').element as HTMLSelectElement).value).toBe('relevance')
    expect(router.currentRoute.value.query.order).toBeUndefined()
    expect(rowTitles(w)).toEqual(['Water wells', 'Parcel records', 'County budget lines'])
  })

  it('keeps grouping by publisher available as a choice, unaffected by the default order', async () => {
    const w = await mountAt('/datasets?q=water&group=organization')
    // Still grouped — Relevance only changed the ORDER inside/between groups.
    expect(w.findAll('[data-testid="browse-group"]').length).toBeGreaterThan(0)
    expect((w.get('[data-testid="group-select"]').element as HTMLSelectElement).value).toBe('organization')
  })

  it('an explicit pick survives — including explicitly going back to Catalog order while still searching', async () => {
    const w = await mountAt('/datasets?q=water')
    await w.get('[data-testid="order-select"]').setValue('catalog')
    await flushPromises()
    expect(router.currentRoute.value.query.order).toBe('catalog')
    expect(rowTitles(w)).toEqual(SEARCH.map(entry => entry.title))
    // Still true after the route round-trips the explicit choice back in.
    expect((w.get('[data-testid="order-select"]').element as HTMLSelectElement).value).toBe('catalog')
  })

  it('reverts to the Relevance default once the search is cleared and the pick was never explicit', async () => {
    const w = await mountAt('/datasets?q=water')
    expect((w.get('[data-testid="order-select"]').element as HTMLSelectElement).value).toBe('relevance')
    await w.get('[data-testid="datasets-search"]').setValue('')
    await flushPromises()
    expect((w.get('[data-testid="order-select"]').element as HTMLSelectElement).value).toBe('catalog')
  })
})

/**
 * DP-C6: the archive spread fronts the browser. `land` and `water` are used
 * here on purpose — neither is one of the public map's own categories
 * (`topicForLayerCategory` names none for them), so the real layer registry
 * this page also lists (`publicLayers()`, never mocked) cannot add to
 * either cell and the counts below are exact.
 */
describe('the archive spread (DP-C6)', () => {
  const SPREAD_CATALOG: CatalogEntry[] = [
    e({ slug: 'land-plots', title: 'Land plots by county', category: 'land', meta: { layer: { geometry: 'county' } } }),
    e({ slug: 'land-sites', title: 'Land sites', category: 'land', meta: { layer: { geometry: 'point' } } }),
    e({ slug: 'water-wells', title: 'Water well locations', category: 'water', meta: { layer: { geometry: 'point' } } }),
    // Filed under Water, but drawn nowhere — must not count in any cell.
    e({ slug: 'water-notes', title: 'Water notes', category: 'water' }),
  ]

  beforeEach(() => mockedCatalog.mockResolvedValue(SPREAD_CATALOG))

  // The grid is behind "Browse by subject"; these are about the grid.
  const GRID_KEY = 'blo:datasets-subjects'
  beforeEach(() => localStorage.setItem(GRID_KEY, 'open'))
  afterEach(() => localStorage.removeItem(GRID_KEY))

  it('is one press away, and this browser remembers whether it is open', async () => {
    localStorage.removeItem(GRID_KEY)
    const w = await mountAt('/datasets')
    const toggle = w.get('[data-testid="spread-toggle"]')
    expect(toggle.text()).toContain('Browse by subject')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(w.find('[data-testid="spread-grid"]').exists()).toBe(false)
    await toggle.trigger('click')
    expect(w.find('[data-testid="spread-grid"]').exists()).toBe(true)
    w.unmount()
    const again = await mountAt('/datasets')
    expect(again.find('[data-testid="spread-grid"]').exists()).toBe(true)
    await again.get('[data-testid="spread-toggle"]').trigger('click')
    expect(localStorage.getItem(GRID_KEY)).toBe('closed')
  })

  it('shows every subject at once: nothing scrolls out of sight inside the grid', () => {
    expect(ruleFor(readStyles('src/components/ArchiveSpread.vue'), '.spread-scroll')).not.toContain('max-height')
  })

  it('shows the full grid with nothing filtered, its cell counts matching the rows that draw', async () => {
    const w = await mountAt('/datasets')
    expect(w.find('[data-testid="spread-grid"]').exists()).toBe(true)
    expect(w.get('[data-testid="spread-cell-land-county"]').text().trim()).toBe('1')
    expect(w.get('[data-testid="spread-cell-land-point"]').text().trim()).toBe('1')
    expect(w.get('[data-testid="spread-cell-water-county"]').text().trim()).toBe('0')
    expect(w.get('[data-testid="spread-cell-water-point"]').text().trim()).toBe('1')
  })

  it('gets out of the list’s way the instant a search or a filter is active', async () => {
    const w = await mountAt('/datasets?q=land')
    expect(w.find('[data-testid="spread-grid"]').exists()).toBe(false)
    expect(w.get('[data-testid="spread-toggle"]').text()).toContain('Browse by subject')
  })

  it('a press on the collapsed line peeks at the grid without touching the filter', async () => {
    const w = await mountAt('/datasets?q=land')
    await w.get('[data-testid="spread-toggle"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="spread-grid"]').exists()).toBe(true)
    expect(router.currentRoute.value.query.q).toBe('land')
  })

  it('clicking a cell applies the topic AND the geometry, and the resulting count matches the cell', async () => {
    const w = await mountAt('/datasets')
    await w.get('[data-testid="spread-cell-water-point"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.topic).toBe('water')
    expect(router.currentRoute.value.query.geometry).toBe('point')
    expect(w.get('[data-testid="result-count"]').text()).toBe('1 dataset')
    expect(rowTitles(w)).toEqual(['Water well locations'])
  })

  it('clicking a topic label applies only the topic, leaving geometry open', async () => {
    const w = await mountAt('/datasets')
    await w.get('[data-testid="spread-topic-land"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.topic).toBe('land')
    expect(router.currentRoute.value.query.geometry).toBeUndefined()
    expect(rowTitles(w).sort()).toEqual(['Land plots by county', 'Land sites'])
  })

  it('is a removable pill once a cell has narrowed the geometry', async () => {
    const w = await mountAt('/datasets')
    await w.get('[data-testid="spread-cell-water-point"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="active-filter-geometry"]').text()).toBe('Points ✕')
    await w.get('[data-testid="active-filter-geometry"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.geometry).toBeUndefined()
  })

  it('says what it is: a caption, "Dataset types:", and an icon and a meaning on each type (RF-2)', async () => {
    const w = await mountAt('/datasets')
    expect(w.get('[data-testid="spread-caption"]').text()).toContain('Columns are dataset types; the bar is the years covered.')
    const heads = w.get('.spread-grid').findAll('.spread-corner, .spread-head')
    expect(heads.map(h => h.text())).toEqual(['Dataset types:', 'County', 'Points', 'Lines', 'State', 'Data years'])
    const county = w.get('[data-testid="spread-head-county"]')
    expect(county.attributes('title')).toBe('one number per county')
    expect(county.attributes('aria-label')).toBe('County: one number per county')
    for (const id of ['county', 'point', 'line', 'state']) {
      expect(w.get(`[data-testid="spread-head-${id}"] svg`).attributes('stroke')).toBe('currentColor')
    }
  })

  describe('the data-years bar (RF-2)', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-08T12:00:00Z'))
      mockedCatalog.mockResolvedValue([
        e({ slug: 'wells', title: 'Wells', category: 'water', dates: { covers: '2025' }, meta: { layer: { geometry: 'point' } } }),
        // Drawn nowhere, and still one of the subject's 2025 datasets.
        e({ slug: 'notes', title: 'Water notes', category: 'water', dates: { covers: '2025' } }),
        e({ slug: 'mains', title: 'Water mains', category: 'water', dates: { covers: '2015' }, meta: { layer: { geometry: 'line' } } }),
        e({ slug: 'undated', title: 'Undated water', category: 'water' }),
        e({ slug: 'plots', title: 'Plots', category: 'land', dates: { covers: '2025' } }),
      ])
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('explains itself on the header, in the legend and on hover', async () => {
      const w = await mountAt('/datasets')
      expect(w.get('[data-testid="spread-head-years"]').attributes('title')).toContain('oldest to newest; grey is not stated')
      expect(w.findAll('.spread-legend-item').map(i => i.text())).toEqual(['Older', '2020–2023', '2024', '2025', '2026', 'Not stated'])
      expect(w.get('[data-testid="spread-vintage-water"]').attributes('title')).toBe('Older: 1 · 2025: 2 · Not stated: 1')
      // Nothing in a period, nothing to press.
      expect(w.find('[data-testid="spread-vintage-water-2026"]').exists()).toBe(false)
    })

    it('a segment applies the topic AND the period, and opens exactly as many as it counted', async () => {
      const w = await mountAt('/datasets')
      const segment = w.get('[data-testid="spread-vintage-water-2025"]')
      expect(segment.attributes('aria-label')).toMatch(/data years 2025: 2 datasets$/)
      await segment.trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.query).toMatchObject({ topic: 'water', covers: '2025' })
      expect(w.get('[data-testid="result-count"]').text()).toBe('2 datasets')
      expect(rowTitles(w).sort()).toEqual(['Water notes', 'Wells'])
    })

    it('the grey segment opens the rows with no data years', async () => {
      const w = await mountAt('/datasets')
      await w.get('[data-testid="spread-vintage-water-none"]').trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.query).toMatchObject({ topic: 'water', covers: 'none' })
      expect(rowTitles(w)).toEqual(['Undated water'])
    })
  })
})

/**
 * A source the Replicate action has already copied: the archive dataset is
 * the row to browse, so the source must not also appear, unlinked, under
 * "External source" — see the exclusion in `allRows`.
 */
describe('a replicated source does not show beside its own archive copy', () => {
  const REPLICATED: CatalogEntry[] = [
    e({
      slug: 'epa-npl-copy',
      title: 'EPA NPL sites (copied)',
      category: 'environment',
      shape: 'areas',
      shapeLabel: 'Areas and boundaries',
      replicatedFrom: 'epa-npl',
    }),
    e({
      slug: 'epa-npl',
      kind: 'source',
      title: 'Superfund NPL sites',
      category: 'environment',
      shape: 'areas',
      shapeLabel: 'Areas and boundaries',
      meta: { source: { provider: 'US EPA' } },
      replicatedTo: 'epa-npl-copy',
    }),
    // Indexed, never replicated — the contrast case: this one still shows.
    e({
      slug: 'fema-nfhl',
      kind: 'source',
      title: 'FEMA flood zones',
      category: 'environment',
      shape: 'areas',
      shapeLabel: 'Areas and boundaries',
      meta: { source: { provider: 'FEMA' } },
    }),
  ]

  beforeEach(() => mockedCatalog.mockResolvedValue(REPLICATED))

  it('leaves the replicated source out of the list entirely, while its archive copy and an un-replicated source stay', async () => {
    const w = await mountAt('/datasets')
    const titles = rowTitles(w)
    expect(titles).not.toContain('Superfund NPL sites')
    expect(titles).toContain('EPA NPL sites (copied)')
    expect(titles).toContain('FEMA flood zones')
  })

  it('the "Where it lives" counts follow — one held, one indexed, the replicated source counted in neither', async () => {
    const held = await mountAt('/datasets?readiness=held')
    const indexed = await mountAt('/datasets?readiness=indexed')
    expect(rowTitles(held)).toEqual(['EPA NPL sites (copied)'])
    expect(rowTitles(indexed)).toEqual(['FEMA flood zones'])
    // Not three, not held-and-indexed-both: the chip counts (held, indexed,
    // layers, in that fixed order) agree with the two rows shown above.
    const all = await mountAt('/datasets')
    const counts = all.findAll('[data-testid="readiness-chips"] .chip-count').map(c => Number(c.text()))
    expect(counts[0]).toBe(1) // held
    expect(counts[1]).toBe(1) // indexed
  })
})

/**
 * DP-A9 item 1: a finder card lands where the reader was going.
 *
 * Pressing a dataset put a paragraph in the way and the table a second click
 * further on (live walkthrough, 2026-12-11). A held table's rows ARE the
 * thing; a document's prose is.
 */
describe('where a card lands (DP-A9)', () => {
  const table = (key: string) => [{ key: `library/datasets/x/${key}`, size: 10 }]

  const row = (over: Partial<CatalogEntry>): CatalogEntry =>
    e({ category: 'environment', shape: 'records', shapeLabel: 'Records without a location', ...over })

  const LANDINGS: CatalogEntry[] = [
    row({ slug: 'wells', title: 'Water wells', files: table('wells.csv') }),
    // A dataset whose only file is the reindexer's manifest has no table to
    // open, so the Data tab is not offered and the card must not name it.
    row({ slug: 'no-table', title: 'A dataset with no table', files: table('meta.json') }),
    row({ slug: 'no-files', title: 'A dataset with no files' }),
    row({ slug: 'npl', kind: 'source', title: 'An indexed source', files: table('npl.csv') }),
  ]

  const hrefFor = (w: Wrapper, title: string) =>
    w.findAll('[data-testid="dataset-row"]').find(r => r.text().includes(title))!.attributes('href')

  beforeEach(() => mockedCatalog.mockResolvedValue(LANDINGS))

  it('lands a held table on its Data tab, with Overview a tab away', async () => {
    const w = await mountAt('/datasets')
    expect(hrefFor(w, 'Water wells')).toBe('/library/wells?tab=data')
  })

  it('lands everything else on Overview — a source we only point at, a dataset with no table', async () => {
    const w = await mountAt('/datasets')
    // A source has a table on somebody ELSE's server; "How to get it" is the
    // page, and the Data tab is not offered at all.
    expect(hrefFor(w, 'An indexed source')).toBe('/library/npl')
    expect(hrefFor(w, 'A dataset with no table')).toBe('/library/no-table')
    expect(hrefFor(w, 'A dataset with no files')).toBe('/library/no-files')
  })

  it('makes the whole card the link, not the title text', async () => {
    const w = await mountAt('/datasets')
    const card = w.findAll('[data-testid="dataset-row"]').find(r => r.text().includes('Water wells'))!
    // The card's ROOT is the anchor, so its padding, its badges and its meta
    // line all navigate — and nothing inside it is a second link.
    expect(card.element.tagName).toBe('A')
    expect(card.findAll('a')).toHaveLength(0)
    const meta = card.get('[data-testid="row-type"]')
    expect(meta.element.closest('a')).toBe(card.element)
  })
})

/**
 * DP-A5: "← Datasets" returns to the finder with its query, its facets, its
 * grouping, its order AND its scroll. The mechanism is `lib/browse`'s per-tab
 * note of where the list was; this is the finder's half of it.
 */
describe('returning to the finder (DP-A5)', () => {
  const FILTERED = '/datasets?q=tele&topic=land&organization=tele&group=topic&order=newest'

  it('writes the whole query down when a row is pressed, and hands it back', async () => {
    const w = await mountAt(FILTERED)
    const card = w.findAll('[data-testid="dataset-row"]').find(r => r.text().includes('Georgia'))!
    await card.trigger('click')
    const place = readBrowseReturn('/datasets')!
    // Every filter, the grouping and the order — the finder's whole state.
    expect(place.path).toContain('q=tele')
    expect(place.path).toContain('topic=land')
    expect(place.path).toContain('organization=tele')
    expect(place.path).toContain('group=topic')
    expect(place.path).toContain('order=newest')
    expect(place.rowKey).toBe('dataset:tele-georgia')
    // And that is exactly where an entry page's back link goes.
    expect(browseReturnHref('/datasets')).toBe(place.path)
  })

  it('remembers how far down the list was, for a row that has since filtered out', async () => {
    Object.defineProperty(window, 'scrollY', { value: 640, configurable: true })
    try {
      const w = await mountAt(FILTERED)
      await w.get('[data-testid="dataset-row"]').trigger('click')
      expect(readBrowseReturn('/datasets')!.scrollY).toBe(640)
    } finally {
      Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    }
  })

  it('puts the pressed card back under the reader’s eye on the way back', async () => {
    const into = await mountAt(FILTERED)
    const card = into.findAll('[data-testid="dataset-row"]').find(r => r.text().includes('Alabama'))!
    await card.trigger('click')
    const place = readBrowseReturn('/datasets')!

    const seen: HTMLElement[] = []
    const real = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function spy(this: HTMLElement) {
      seen.push(this)
    }
    try {
      const back = await mountAt(place.path)
      await flushPromises()
      expect(seen).toHaveLength(1)
      expect(seen[0].dataset.rowKey).toBe('dataset:tele-alabama')
      // The list came back the way it was left.
      expect(back.get('[data-testid="result-count"]').text()).toBe(
        `${rowTitles(back).length} ${rowTitles(back).length === 1 ? 'dataset' : 'datasets'}`,
      )
      expect(router.currentRoute.value.query.q).toBe('tele')
      expect(router.currentRoute.value.query.group).toBe('topic')
    } finally {
      Element.prototype.scrollIntoView = real
    }
  })

  it('scrolls to the remembered offset when the card is no longer on the page', async () => {
    rememberBrowseReturn('/datasets', { path: '/datasets?q=tele', scrollY: 420, rowKey: 'dataset:filtered-away' })
    const scrollTo = vi.fn()
    vi.stubGlobal('scrollTo', scrollTo)
    try {
      await mountAt('/datasets?q=tele')
      await flushPromises()
      expect(scrollTo).toHaveBeenCalledWith(0, 420)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('leaves a fresh visit at the top of its own list', async () => {
    rememberBrowseReturn('/datasets', { path: '/datasets?q=tele', scrollY: 420, rowKey: 'dataset:tele-georgia' })
    const scrollTo = vi.fn()
    vi.stubGlobal('scrollTo', scrollTo)
    const seen: HTMLElement[] = []
    const real = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function spy(this: HTMLElement) {
      seen.push(this)
    }
    try {
      // A colleague's link, or Datasets in the nav: not the URL that was left.
      await mountAt('/datasets?q=epa')
      await flushPromises()
      expect(scrollTo).not.toHaveBeenCalled()
      expect(seen).toEqual([])
    } finally {
      Element.prototype.scrollIntoView = real
      vi.unstubAllGlobals()
    }
  })
})

/**
 * DP-C7 (finishing DP-A9 item 6): the Water topic chip said `6` over a
 * search that said 18, and nothing on the page explained the gap, or let a
 * reader jump straight to the six. The sentence now needs no topic chip
 * chosen first — it reads the plain word itself.
 */
describe('explaining a search (DP-C7)', () => {
  const WATER: CatalogEntry[] = [
    // Filed under the Water topic itself.
    e({ slug: 'wells', title: 'Water wells', category: 'water' }),
    e({ slug: 'quality', title: 'Drinking water quality', category: 'water' }),
    // Filed under Land, but its description mentions water — a hit the
    // Water topic itself does not hold.
    e({ slug: 'parcels', title: 'Parcel records', category: 'land', meta: { description: 'Includes water rights.' } }),
  ]

  beforeEach(() => mockedCatalog.mockResolvedValue(WATER))

  it('says both counts and offers the topic chip the instant the query names one — no chip need be chosen first', async () => {
    const w = await mountAt('/datasets?q=water')
    // No topic filter is applied yet, so every mention still shows.
    expect(w.get('[data-testid="result-count"]').text()).toBe('3 datasets')
    expect(w.get('[data-testid="result-explain"]').text()).toBe('3 mention “water” · 2 are about it')
    const chip = w.get('[data-testid="search-topic-chip"]')
    expect(chip.text()).toBe('Water')
    expect(chip.attributes('aria-pressed')).toBe('false')
  })

  it('says only the mention count when the plain word names no topic', async () => {
    const w = await mountAt('/datasets?q=parcel')
    expect(w.get('[data-testid="result-explain"]').text()).toBe('1 mention “parcel”')
    expect(w.find('[data-testid="search-topic-chip"]').exists()).toBe(false)
  })

  it('never names a topic for a MULTI-word query, even one that contains the topic’s own word', async () => {
    const w = await mountAt('/datasets?q=water+rights')
    expect(w.find('[data-testid="search-topic-chip"]').exists()).toBe(false)
    // Still the plain mention count — "water rights" matches only the one
    // row whose description has both words.
    expect(w.get('[data-testid="result-explain"]').text()).toBe('1 mention “water rights”')
  })

  it('pressing the offered chip applies the topic; pressing again lifts it', async () => {
    const w = await mountAt('/datasets?q=water')
    await w.get('[data-testid="search-topic-chip"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.topic).toBe('water')
    expect(w.get('[data-testid="result-count"]').text()).toBe('2 datasets')
    expect(w.get('[data-testid="search-topic-chip"]').attributes('aria-pressed')).toBe('true')

    await w.get('[data-testid="search-topic-chip"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.topic).toBeUndefined()
  })

  it('says nothing at all when there is no search', async () => {
    const w = await mountAt('/datasets')
    expect(w.find('[data-testid="result-explain"]').exists()).toBe(false)
    expect(w.find('[data-testid="search-topic-chip"]').exists()).toBe(false)
  })

  it('names the field a hit matched in', async () => {
    const w = await mountAt('/datasets?q=water')
    const lines = Object.fromEntries(
      w.findAll('[data-testid="dataset-row"]').map(r => [
        r.get('.row-title').text(),
        r.find('[data-testid="row-matched"]').exists() ? r.get('[data-testid="row-matched"]').text() : '',
      ]),
    )
    // Filed under the Water topic itself now, so "topic" answers too — the
    // row's own category text ("water Water") carries the word as well as
    // its title.
    expect(lines['Water wells']).toBe('matched in: name, topic')
    expect(lines['Parcel records']).toBe('matched in: description')
  })

  it('says nothing about matching when nobody is searching', async () => {
    const w = await mountAt('/datasets')
    expect(w.find('[data-testid="row-matched"]').exists()).toBe(false)
  })
})

/**
 * DP-A9 item 7: the editorial backlog is an editor's worklist. Printed to a
 * member it only says the library is broken — and offers them a button they
 * cannot press.
 */
describe('the editorial backlog is the editor’s (DP-A9)', () => {
  it('shows a member the readiness line and not the gap line', async () => {
    auth.role = 'internal'
    const w = await mountAt('/datasets?q=delta')
    await openDetails(w)
    // What the row can DO is a reader's question, and stays.
    expect(w.get('[data-testid="row-line"]').text()).toContain('A table in our archive.')
    expect(w.find('[data-testid="row-needs-a-look"]').exists()).toBe(false)
  })

  it('never offers a member "not set — Add", even on a queue link', async () => {
    auth.role = 'internal'
    const w = await mountAt('/datasets?attention=needs-a-look')
    expect(w.find('[data-testid="needs-a-look"]').exists()).toBe(false)
    expect(w.find('[data-testid="needs-a-look-field"]').exists()).toBe(false)
    expect(w.find('[data-testid="row-needs-a-look"]').exists()).toBe(false)
    // The queue itself still narrows the list — the rows are real work, and
    // the banner still says which queue is open.
    expect(w.get('[data-testid="datasets-queue-note"]').text()).toContain('Needs a look')
  })

  it('keeps both for an admin', async () => {
    const w = await mountAt('/datasets?attention=needs-a-look')
    expect(w.findAll('[data-testid="row-needs-a-look"]').length).toBeGreaterThan(0)
    expect(w.findAll('[data-testid="needs-a-look-field"]').length).toBeGreaterThan(0)
  })
})
