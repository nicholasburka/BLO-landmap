import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * What a dataset tells the model about itself (P16-18), how many rows it may
 * ask for (P16-19), and reading a long thing in parts (P16-20).
 *
 * The postmortem's turn queried the organizations table eight times — a
 * guessed column (`name`, when the column is `Organization`), a guessed value
 * (`Tier = "1"`, when the value is `"Tier 1"`), then four one-word slices
 * capped at 20 rows. Every one of those is a thing the tool could have said
 * and did not, so what is asserted here is the SAYING: a query that matches
 * nothing hands back the header and the values it actually holds, a
 * misspelled column is an error that names the real ones, and a long read
 * says how far it got and where to carry on from.
 *
 * The catalog and the bucket are faked rather than stood up — this file is
 * about the shape of the answer. `routes/mcp.test.ts` runs the same handlers
 * over the wire against a real one.
 */

const getCatalogEntry = vi.fn()
const getWikiPage = vi.fn()
const getFile = vi.fn()
/** The whole catalog, for the two answers computed over it: a held layer's
 *  category (CH-1) and the slugs a bad `get_entry` suggests (CH-5). */
const searchCatalog = vi.fn(async () => [] as any[])
const searchCatalogPage = vi.fn(async () => ({ entries: [] as any[], total: 0 }))
/** The held layer manifest (CH-1/CH-2/CH-3) and one layer's county numbers. */
const listInternalLayers = vi.fn(async () => [] as any[])
const readInternalLayerValues = vi.fn(async (_slug: string) => ({}) as any)

vi.mock('./libraryCatalog.js', () => ({
  searchCatalog: (...args: unknown[]) => searchCatalog(...(args as [])),
  searchCatalogPage: (...args: unknown[]) => searchCatalogPage(...(args as [])),
  getCatalogEntry: (...args: unknown[]) => getCatalogEntry(...args),
  getSavedView: vi.fn(async () => null),
  getWikiPage: (...args: unknown[]) => getWikiPage(...args),
  onReindex: vi.fn(),
}))

/** The manifest reader is faked; the id grammar it exports (`internal-`, `~`,
 *  the split) is real, because the tools under test depend on those being the
 *  same rule the layer service applies. */
vi.mock('./internalLayers.js', async importOriginal => ({
  ...(await importOriginal<typeof import('./internalLayers.js')>()),
  listInternalLayers: (...args: unknown[]) => listInternalLayers(...(args as [])),
  readInternalLayerValues: (...args: unknown[]) => readInternalLayerValues(...(args as [string])),
}))

vi.mock('./libraryDb.js', async importOriginal => ({
  ...(await importOriginal<typeof import('./libraryDb.js')>()),
  isLibraryEnabled: () => true,
}))

vi.mock('./libraryBucket.js', async importOriginal => ({
  ...(await importOriginal<typeof import('./libraryBucket.js')>()),
  isBucketEnabled: () => true,
  getFile: (...args: unknown[]) => getFile(...args),
}))

/** `queryDataset` asks for the kb index only to name the known tables in a
 *  bad-slug refusal; an empty one is the whole of what it needs. */
vi.mock('./kbSearch.js', async importOriginal => ({
  ...(await importOriginal<typeof import('./kbSearch.js')>()),
  getKbIndex: async () => ({
    chunks: [],
    df: new Map(),
    avgLength: 0,
    builtAt: new Date(0).toISOString(),
    schemaBySlug: new Map(),
    entryBySlug: new Map(),
    counts: {},
  }),
}))

const {
  queryDataset,
  getEntry,
  readDocument,
  readPage,
  listLayers,
  getLayer,
  countyValues,
  searchLibrary,
  SEARCH_HIT_MEASURES_MAX,
  nearestSlugs,
  editDistance,
  MCP_TOOLS,
  QUERY_LIMIT_MAX,
  DOCUMENT_MAX_CHARS,
  McpToolError,
} = await import('./mcpTools.js')
const { clearTabularCache } = await import('./libraryTabular.js')

// --- The fake table ---------------------------------------------------------------

/** The organizations table in miniature: the real spellings of the two
 *  columns the postmortem's turn got wrong, and the real Tier values. */
const ORGANIZATIONS_CSV = [
  '#,Organization,Tier,HQ City,HQ State',
  '1,Black Farmer Fund,Tier 1,New York,NY',
  '2,Federation of Southern Cooperatives,Tier 1,East Point,GA',
  '3,Land Loss Prevention Project,Tier 2,Durham,NC',
  '4,Black Family Land Trust,Tier 3,Raleigh,NC',
  '5,A quiet one,Unverified,,',
  '',
].join('\n')

function seedDataset(csv = ORGANIZATIONS_CSV, slug = 'organizations'): void {
  const bytes = Buffer.from(csv, 'utf8')
  getCatalogEntry.mockImplementation(async (asked: string) =>
    asked === slug
      ? {
          slug,
          kind: 'dataset',
          title: 'Network organizations',
          category: 'orgs',
          status: 'published',
          tags: [],
          meta: {},
          files: [{ key: `library/datasets/${slug}/${slug}.csv`, size: bytes.byteLength }],
          bytes: bytes.byteLength,
          updatedAt: '2026-11-28T00:00:00.000Z',
        }
      : null,
  )
  getFile.mockImplementation(async () => bytes)
}

beforeEach(() => {
  getCatalogEntry.mockReset()
  getWikiPage.mockReset()
  getFile.mockReset()
  searchCatalog.mockReset()
  searchCatalog.mockImplementation(async () => [])
  searchCatalogPage.mockReset()
  searchCatalogPage.mockImplementation(async () => ({ entries: [], total: 0 }))
  listInternalLayers.mockReset()
  listInternalLayers.mockImplementation(async () => [])
  readInternalLayerValues.mockReset()
  clearTabularCache()
})

// --- The held layers (CH-1) --------------------------------------------------------

/**
 * A manifest entry as `listInternalLayers` returns one. Spelled out here
 * rather than built by the layer service, so this file states exactly which
 * fields `list_layers` is promising to carry.
 */
function heldLayer(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'internal-broadband-county',
    slug: 'broadband-county',
    geometry: 'county',
    name: 'Fixed broadband at 100/20 Mbps',
    valueKey: 'pct_locations_100_20',
    dataType: 'percentage',
    unit: '%',
    direction: 'higher_better',
    range: { min: 0, max: 100 },
    description: 'Share of serviceable locations with a 100/20 Mbps offer.',
    source: 'FCC Broadband Data Collection',
    organization: 'fcc',
    organizationLabel: 'FCC',
    year: 2024,
    dates: { covers: '2024-06', published: '2024-11', fetched: '2026-01-04' },
    file: 'broadband.csv',
    color: null,
    popupFields: [],
    detailFields: [],
    width: null,
    bbox: null,
    updatedAt: '2026-01-04T00:00:00.000Z',
    ...over,
  }
}

/** The four shapes `list_layers` has to tell apart: a county table, one of
 *  its measures, a point layer, and a roll-up of that point layer (RU-2,
 *  whose `origin` this file must pass through without knowing it). */
const HELD = [
  // DP-C1: `broadband-county` carries a topic, the orphan measure below
  // carries none (nobody has filed its owner yet), and the two hospital
  // entries share one — a measure/roll-up inheriting its parent's topic is
  // `listInternalLayers`' job, not this file's; here it is just three
  // entries that happen to agree or not, exactly as `listInternalLayers`
  // would hand them over.
  heldLayer({ topic: 'housing' }),
  heldLayer({
    id: 'internal-public-schools-county~students_per_teacher',
    slug: 'public-schools-county~students_per_teacher',
    name: 'Students per teacher',
    valueKey: 'students_per_teacher',
    dataType: 'index',
    unit: 'students per teacher',
    direction: 'lower_better',
    range: { min: 8, max: 30 },
    description: 'Enrolment divided by full-time-equivalent teachers.',
    parent: 'internal-public-schools-county',
    origin: 'dataset',
    topic: null,
  }),
  heldLayer({
    id: 'internal-hospitals',
    slug: 'hospitals',
    geometry: 'point',
    name: 'Hospitals (HIFLD)',
    valueKey: null,
    dataType: 'count',
    unit: '',
    range: null,
    description: 'Every staffed hospital HIFLD lists, with beds and ownership.',
    popupFields: ['NAME', 'BEDS'],
    color: '#aa3377',
    topic: 'health',
  }),
  heldLayer({
    id: 'internal-hospitals~per_10k',
    slug: 'hospitals~per_10k',
    geometry: 'county',
    name: 'Hospitals per 10,000 residents',
    valueKey: 'per_10k',
    dataType: 'index',
    unit: 'per 10,000 residents',
    description: 'Hospitals counted into the county, over ACS population.',
    parent: 'internal-hospitals',
    origin: 'rollup',
    topic: 'health',
  }),
]

describe('list_layers lists the held layers too (CH-1)', () => {
  beforeEach(() => {
    listInternalLayers.mockImplementation(async () => HELD)
    searchCatalog.mockImplementation(async () => [
      { slug: 'broadband-county', title: 'Broadband availability', category: 'infrastructure', tags: [], meta: {} },
      { slug: 'hospitals', title: 'Hospitals (HIFLD)', category: 'health', tags: [], meta: {} },
    ])
  })

  it('puts the public layers first and counts both halves', async () => {
    const list = (await listLayers()) as any
    expect(list.publicLayers).toBeGreaterThan(0)
    expect(list.heldLayers).toBe(HELD.length)
    expect(list.count).toBe(list.publicLayers + list.heldLayers)
    expect(list.layers.slice(0, list.publicLayers).every((l: any) => l.held === undefined)).toBe(true)
    // The two measures nest under the layers they belong to, so four held ids
    // are three lines — and `heldLayers` counts the ids, not the lines.
    expect(list.layers.slice(list.publicLayers).map((l: any) => l.id)).toEqual([
      'internal-broadband-county',
      'internal-public-schools-county~students_per_teacher',
      'internal-hospitals',
    ])
  })

  it('marks a county layer, a measure and a roll-up scoreable, and a point layer not', async () => {
    const list = (await listLayers()) as any
    const byId = new Map(list.layers.map((l: any) => [l.id, l]))

    expect(byId.get('internal-broadband-county')).toMatchObject({ geometry: 'county', scoreable: true })
    // Its parent is not in this manifest, so the measure stands on its own
    // line rather than disappearing with an owner that does not exist.
    expect(byId.get('internal-public-schools-county~students_per_teacher')).toMatchObject({
      scoreable: true,
      parent: 'internal-public-schools-county',
      origin: 'dataset',
    })
    // RU-2's roll-up: a measure of a POINT dataset that is itself a county
    // layer. `origin` is passed through as written, and `get_layer` resolves
    // the id even though the list nests it under the hospitals line.
    expect((await getLayer({ id: 'internal-hospitals~per_10k' })) as any).toMatchObject({
      scoreable: true,
      parent: 'internal-hospitals',
      origin: 'rollup',
    })

    const points = byId.get('internal-hospitals') as any
    expect(points.scoreable).toBe(false)
    expect(points.notScoreable).toMatch(/count it by county first or measure distance/)
    expect(list.scoreableLayers).toBe(list.publicLayers + 3)
    expect(list.layers.find((l: any) => l.id === 'internal-broadband-county').description).toBeUndefined()
  })

  it('carries the filing, the dates and the unit a weighting decision needs', async () => {
    const list = (await listLayers()) as any
    const broadband = list.layers.find((l: any) => l.id === 'internal-broadband-county')
    expect(broadband).toMatchObject({
      name: 'Fixed broadband at 100/20 Mbps',
      category: 'infrastructure',
      unit: '%',
      direction: 'higher_better',
      range: { min: 0, max: 100 },
      source: 'FCC Broadband Data Collection',
    })
    expect(broadband.dates).toEqual({ covers: '2024-06', published: '2024-11', fetched: '2026-01-04' })
    // A measure's category comes from the dataset it belongs to, not from a
    // row of its own: there is no catalog row called `hospitals~per_10k`.
    expect(((await getLayer({ id: 'internal-hospitals~per_10k' })) as any).category).toBe('health')
  })

  it('leaves out a date nobody wrote rather than sending it empty', async () => {
    listInternalLayers.mockImplementation(async () => [
      heldLayer({ dates: { covers: '2024', published: '', fetched: '' } }),
    ])
    const list = (await listLayers()) as any
    expect(list.layers.find((l: any) => l.id === 'internal-broadband-county').dates).toEqual({ covers: '2024' })
    // `held` and `dataset` are on get_layer, not on the list line: in the
    // list the `internal-` prefix already says held and the href already ends
    // in the dataset's slug, and those characters are held county tables.
    expect(list.layers[list.publicLayers].held).toBeUndefined()
    expect((await getLayer({ id: 'internal-broadband-county' })) as any).toMatchObject({
      held: true,
      dataset: 'broadband-county',
      dataType: 'percentage',
    })
  })

  it('leaves every description to get_layer, so the list fits the clip', async () => {
    listInternalLayers.mockImplementation(async () => [heldLayer({ description: 'x'.repeat(400) })])
    const list = (await listLayers()) as any
    // Measured on the real library: with descriptions the list is 30,000
    // characters against the loop's 12,000-character clip and the model reads
    // eight held layers; without them it reads twenty-one, which is every
    // held COUNTY table — the thing the transcript could not find. Both
    // halves are terse for the same reason.
    expect(list.layers.find((l: any) => l.id === 'internal-broadband-county').description).toBeUndefined()
    expect(list.layers[0].description).toBeUndefined()
    expect((await getLayer({ id: 'internal-broadband-county' })) as any).toMatchObject({
      description: 'x'.repeat(400),
    })
    expect((await getLayer({ id: list.layers[0].id })) as any).toMatchObject({
      description: expect.any(String),
      mapHref: expect.stringContaining('/?layers='),
    })
  })

  it('nests a dataset’s measures under it rather than listing them beside it', async () => {
    const list = (await listLayers()) as any
    const hospitals = list.layers.find((l: any) => l.id === 'internal-hospitals')
    // The list says HOW MANY; get_layer on the line's id names each one. 110
    // of the library's 162 ids are measures, and naming them in the list cost
    // nearly half the chat loop's 12,000-character result budget.
    expect(hospitals.measures).toBe(1)
    expect(list.layers.some((l: any) => l.id === 'internal-hospitals~per_10k')).toBe(false)
    expect(((await getLayer({ id: 'internal-hospitals' })) as any).measures).toEqual({
      'internal-hospitals~per_10k': 'Hospitals per 10,000 residents',
    })
    // …and `count` still means every id the session can reach.
    expect(list.count).toBe(list.publicLayers + list.heldLayers)
    expect(list.nestedMeasures).toBe(1)
  })

  it('counts the geometries as scalars, which is what the chat actually reads', async () => {
    const list = (await listLayers()) as any
    expect(list.countyLayers).toBe(3)
    expect(list.pointLayers).toBe(1)
    expect(list.scoreableLayers).toBe(list.publicLayers + 3)
    // An object would be silently dropped from the rendered header line.
    expect(typeof list.countyLayers).toBe('number')
  })

  it('narrows to one geometry, and says it narrowed', async () => {
    const points = (await listLayers({ geometry: 'point' })) as any
    expect(points.publicLayers).toBe(0)
    expect(points.layers.map((l: any) => l.id)).toEqual(['internal-hospitals'])
    expect(points.filtered).toBe('geometry=point')
    // The totals still describe the whole library, so a narrowed call cannot
    // be read as "this is all there is".
    expect(points.heldLayers).toBe(HELD.length)

    const scoreable = (await listLayers({ scoreable: true })) as any
    expect(scoreable.layers.every((l: any) => l.scoreable === true)).toBe(true)
    expect(scoreable.layers.some((l: any) => l.id === 'internal-hospitals')).toBe(false)
  })

  it('lists the county layers before the point and line ones', async () => {
    const list = (await listLayers()) as any
    const heldIds = list.layers.slice(list.publicLayers).map((l: any) => l.id)
    // A clipped result has to lose what matters least: the transcript's
    // failure was not finding a scoreable county table.
    expect(heldIds.indexOf('internal-hospitals')).toBe(heldIds.length - 1)
  })

  it('still lists the public layers when the held manifest cannot be read', async () => {
    listInternalLayers.mockImplementation(async () => {
      throw new Error('the library is down')
    })
    const list = (await listLayers()) as any
    expect(list.heldLayers).toBe(0)
    expect(list.publicLayers).toBe(list.count)
  })

  it('resolves a held id through get_layer, and names both id shapes when it cannot', async () => {
    const measure = (await getLayer({ id: 'internal-public-schools-county~students_per_teacher' })) as any
    expect(measure).toMatchObject({ name: 'Students per teacher', scoreable: true, direction: 'lower_better' })

    const points = (await getLayer({ id: 'internal-hospitals' })) as any
    expect(points).toMatchObject({ geometry: 'point', scoreable: false })

    await expect(getLayer({ id: 'internal-nope' })).rejects.toThrow(/internal-<slug>~<column>/)
  })

  // RF-4: the transcript asked for a column it remembered and was told only
  // the shape of an id, which it already had right.
  describe('answers an unknown id with real ones (RF-4)', () => {
    const measure = (column: string, name: string) =>
      heldLayer({
        id: `internal-broadband-county~${column}`,
        slug: `broadband-county~${column}`,
        name,
        valueKey: column,
        parent: 'internal-broadband-county',
        origin: 'dataset',
      })
    const refusal = async (id: string): Promise<string> =>
      getLayer({ id }).then(
        () => '',
        err => (err as Error).message,
      )

    beforeEach(() => {
      listInternalLayers.mockImplementation(async () => [
        ...HELD,
        measure('pct_locations_25_3', 'Fixed broadband at 25/3 Mbps'),
        measure('pct_fiber', 'Fiber availability'),
        heldLayer({ id: 'internal-energy-burden~index', slug: 'energy-burden~index', name: 'Energy burden', origin: 'working-set' }),
      ])
    })

    it('names the dataset’s measures, by id and name, for a measure it does not have', async () => {
      const said = await refusal('internal-broadband-county~pct_made_up')
      expect(said).toMatch(/No map layer with the id "internal-broadband-county~pct_made_up"/)
      expect(said).toContain(
        'broadband-county has: ~pct_locations_25_3 (Fixed broadband at 25/3 Mbps), ~pct_fiber (Fiber availability)',
      )
      expect(said).not.toContain('per_10k')
      // The same without the prefix, which is how the ticket writes it.
      expect(await refusal('broadband-county~pct_made_up')).toContain('broadband-county has: ~pct_locations_25_3')
    })

    it('says so when the column asked for is the dataset’s own layer — the transcript’s id', async () => {
      const said = await refusal('internal-broadband-county~pct_locations_100_20')
      expect(said).toContain('use "internal-broadband-county" (Fixed broadband at 100/20 Mbps)')
      expect(said).toContain('~pct_locations_25_3')
    })

    it('names a working set’s index columns, and says when a dataset has no measures', async () => {
      expect(await refusal('internal-energy-burden~score')).toContain('energy-burden has: ~index (Energy burden)')
      listInternalLayers.mockImplementation(async () => [heldLayer()])
      expect(await refusal('internal-broadband-county~x')).toContain('broadband-county has no other measures')
    })

    it('names the nearest held ids for a slug nobody holds, three at most', async () => {
      expect(await refusal('internal-hospitals-hifld')).toMatch(/nearest held ids are "internal-hospitals"/)
      expect(await refusal('internal-broadband~pct_fiber')).toMatch(/nearest held ids are "internal-broadband-county"/)
      listInternalLayers.mockImplementation(async () =>
        ['a', 'b', 'c', 'd', 'e'].map(x => heldLayer({ id: `internal-schools-${x}`, slug: `schools-${x}`, name: x })),
      )
      const nearest = /nearest held ids are ([^.]*)\./.exec(await refusal('internal-schools'))![1]
      expect(nearest.split(', ')).toHaveLength(3)
    })

    it('gives county_values the same answer', async () => {
      await expect(
        countyValues({ layerId: 'internal-broadband-county~pct_made_up', geoids: ['47157'] }),
      ).rejects.toThrow(/broadband-county has: ~pct_locations_25_3/)
    })
  })

  it('says it in list_layers’ own description, so the id shapes are told as well as shown', () => {
    const description = toolNamed('list_layers').description
    expect(description).toContain('internal-<slug>')
    expect(description).toContain('internal-<slug>~<column>')
    expect(description).toContain('scoreable')
  })

  // DP-C1: every held layer carries the subject it was filed under (or none,
  // when nobody has), and both tools say so — the list as well as the record.
  describe('topic (DP-C1)', () => {
    it('carries the topic on list_layers’ own line, and leaves it off an entry with none', async () => {
      const list = (await listLayers()) as any
      expect(list.layers.find((l: any) => l.id === 'internal-broadband-county').topic).toBe('housing')
      expect(list.layers.find((l: any) => l.id === 'internal-hospitals').topic).toBe('health')
      expect(
        list.layers.find((l: any) => l.id === 'internal-public-schools-county~students_per_teacher').topic,
      ).toBeUndefined()
    })

    it('carries the topic on get_layer too, including a measure’s inherited one', async () => {
      expect(((await getLayer({ id: 'internal-broadband-county' })) as any).topic).toBe('housing')
      expect(((await getLayer({ id: 'internal-hospitals~per_10k' })) as any).topic).toBe('health')
    })

    it('filters to one subject, across the public registry and the held layers alike', async () => {
      const health = (await listLayers({ topic: 'health' })) as any
      expect(health.filtered).toBe('topic=health')
      // The public registry's own "health" category (`life_expectancy`),
      // plus the one held line that carries the topic — `hospitals` nests
      // its roll-up under it, so sharing the topic is one line, not two —
      // and neither `broadband-county` (topic housing) nor the orphan
      // measure (no topic at all) is among them.
      expect(health.publicLayers).toBe(1)
      expect(health.layers.map((l: any) => l.id)).toEqual(['life_expectancy', 'internal-hospitals'])
    })

    it('says it in list_layers’ own description and schema, pointing at list_topics', () => {
      const description = toolNamed('list_layers').description
      expect(description).toContain('topic')
      expect(description).toContain('list_topics')
    })
  })
})

describe('county_values on a held layer (CH-1)', () => {
  beforeEach(() => {
    listInternalLayers.mockImplementation(async () => HELD)
  })

  it('reads a measure’s numbers through the layer service, by its slug', async () => {
    readInternalLayerValues.mockImplementation(async () => ({
      id: 'internal-public-schools-county~students_per_teacher',
      slug: 'public-schools-county~students_per_teacher',
      geometry: 'county',
      values: { '47157': 15.4, '01001': 17.1 },
      count: 2,
      range: { min: 15.4, max: 17.1 },
    }))
    const result = (await countyValues({
      layerId: 'internal-public-schools-county~students_per_teacher',
      geoids: ['47157', '1001', '99999'],
    })) as any

    // The bare slug, not the `internal-` id: that is what the layer service
    // takes, and routing it wrong would 404 every measure.
    expect(readInternalLayerValues).toHaveBeenCalledWith('public-schools-county~students_per_teacher')
    expect(result).toMatchObject({
      layerId: 'internal-public-schools-county~students_per_teacher',
      layer: 'Students per teacher',
      unit: 'students per teacher',
      direction: 'lower_better',
      held: true,
      found: 2,
    })
    // `1001` is padded the way the public files are read, and a county with no
    // number is null rather than missing.
    expect(result.counties).toEqual([
      { geoid: '47157', value: 15.4 },
      { geoid: '01001', value: 17.1 },
      { geoid: '99999', value: null },
    ])
  })

  it('refuses a point layer with what to do instead', async () => {
    await expect(countyValues({ layerId: 'internal-hospitals', geoids: ['47157'] })).rejects.toThrow(
      /no value per county.*count it by county first or measure distance/s,
    )
    expect(readInternalLayerValues).not.toHaveBeenCalled()
  })

  it('refuses an id neither half of the list holds', async () => {
    await expect(countyValues({ layerId: 'internal-ghost', geoids: ['47157'] })).rejects.toThrow(
      /No map layer with the id "internal-ghost"/,
    )
  })
})

// --- CH-2: a search hit says what draws --------------------------------------------

describe('search_library says what an entry draws (CH-2)', () => {
  beforeEach(() => {
    listInternalLayers.mockImplementation(async () => HELD)
  })

  function entryRow(slug: string, title: string): Record<string, unknown> {
    return {
      slug,
      kind: 'dataset',
      title,
      category: 'infrastructure',
      status: 'published',
      tags: [],
      organization: '',
      shape: '',
      coverage: null,
      meta: {},
      files: [],
      bytes: 0,
      readiness: {},
      supersededBy: null,
      supersedes: [],
      updatedAt: '2026-01-04T00:00:00.000Z',
    }
  }

  it('carries layerId, geometry and the measure ids on a dataset that draws', async () => {
    searchCatalogPage.mockImplementation(async () => ({
      entries: [entryRow('broadband-county', 'Broadband availability'), entryRow('hospitals', 'Hospitals (HIFLD)')],
      total: 2,
    }))
    const result = (await searchLibrary({ query: 'broadband hospitals' })) as any
    const byId = new Map(result.results.map((r: any) => [r.slug, r]))

    expect(byId.get('broadband-county')).toMatchObject({
      layerId: 'internal-broadband-county',
      geometry: 'county',
    })
    // The point layer's roll-up is a MEASURE of the hospitals dataset, so the
    // hit that opens hospitals also says it can be scored by county.
    expect(byId.get('hospitals')).toMatchObject({
      layerId: 'internal-hospitals',
      geometry: 'point',
      // A flat map, not a list of objects: `reference.ts` sends a hit carrying
      // a list of objects back as whole-page JSON, which is what the compact
      // search rendering exists to avoid.
      measures: { 'internal-hospitals~per_10k': 'Hospitals per 10,000 residents' },
    })
  })

  it('leaves the fields absent — not null — on an entry that draws nothing', async () => {
    searchCatalogPage.mockImplementation(async () => ({
      entries: [entryRow('funding-strategy', 'Funding strategy')],
      total: 1,
    }))
    const result = (await searchLibrary({ query: 'funding' })) as any
    expect('layerId' in result.results[0]).toBe(false)
    expect('geometry' in result.results[0]).toBe(false)
    expect('measures' in result.results[0]).toBe(false)
  })

  it('says how many more there are when a dataset has a lot of measures', async () => {
    const many = Array.from({ length: 22 }, (_, i) =>
      heldLayer({
        id: `internal-cejst-county-burden~pct_${i}`,
        slug: `cejst-county-burden~pct_${i}`,
        name: `Burden ${i}`,
        parent: 'internal-cejst-county-burden',
        origin: 'dataset',
      }),
    )
    listInternalLayers.mockImplementation(async () => [
      heldLayer({ id: 'internal-cejst-county-burden', slug: 'cejst-county-burden', name: 'CEJST burden' }),
      ...many,
    ])
    searchCatalogPage.mockImplementation(async () => ({
      entries: [entryRow('cejst-county-burden', 'CEJST county burden')],
      total: 1,
    }))
    const result = (await searchLibrary({ query: 'cejst' })) as any
    expect(Object.keys(result.results[0].measures)).toHaveLength(SEARCH_HIT_MEASURES_MAX)
    expect(result.results[0].measuresTotal).toBe(22)
  })

  it('names it in search_library’s own description', () => {
    const description = toolNamed('search_library').description
    expect(description).toContain('layerId')
    expect(description).toContain('measures')
    expect(description).toContain('measuresTotal')
  })
})

// --- CH-5: a failed get_entry suggests slugs ---------------------------------------

describe('a get_entry that does not resolve suggests slugs (CH-5)', () => {
  const CATALOG = [
    { slug: 'hospitals', title: 'Hospitals (HIFLD)' },
    { slug: 'public-schools-county', title: 'Public schools by county (CCD)' },
    { slug: 'energy-pressure-county', title: 'Energy pressure — interconnection queue by county' },
    { slug: 'broadband-county', title: 'Broadband availability' },
    { slug: 'organizations', title: 'Network organizations' },
    { slug: 'heirs-property-act-state', title: 'Heirs property act by state' },
  ]

  it.each([
    ['hospitals-hifld', 'hospitals'],
    ['ccd-schools-2024-2025-county', 'public-schools-county'],
    ['interconnection-queue-county', 'energy-pressure-county'],
  ])('puts %s nearest to %s', (asked, nearest) => {
    expect(nearestSlugs(asked, CATALOG)[0]).toBe(nearest)
  })

  it('names at most three, and never the slug that was asked for', () => {
    expect(nearestSlugs('county', CATALOG).length).toBeLessThanOrEqual(3)
    expect(nearestSlugs('hospitals', CATALOG)).not.toContain('hospitals')
  })

  it('suggests nothing rather than three unrelated names', () => {
    expect(nearestSlugs('zzzqqq-nothing-like-it', CATALOG)).toEqual([])
  })

  it('measures an edit distance without a dependency', () => {
    expect(editDistance('hospitals', 'hospitals')).toBe(0)
    expect(editDistance('hospital', 'hospitals')).toBe(1)
    expect(editDistance('', 'abc')).toBe(3)
    expect(editDistance('kitten', 'sitting')).toBe(3)
  })

  it('writes the three into the refusal the model reads', async () => {
    searchCatalog.mockImplementation(async () => CATALOG.map(row => ({ ...row, kind: 'dataset', tags: [], meta: {} })))
    getCatalogEntry.mockImplementation(async () => null)
    await expect(getEntry({ slug: 'hospitals-hifld' })).rejects.toThrow(
      /No library entry with the slug "hospitals-hifld"\. The nearest slugs the library holds are "hospitals"/,
    )
  })

  it('falls back to search_library when nothing is close', async () => {
    searchCatalog.mockImplementation(async () => CATALOG.map(row => ({ ...row, kind: 'dataset', tags: [], meta: {} })))
    getCatalogEntry.mockImplementation(async () => null)
    await expect(getEntry({ slug: 'zzzqqq-nothing-like-it' })).rejects.toThrow(/Call search_library/)
  })
})

// --- P16-18: a dataset tells the model what it holds -------------------------------

describe('query_dataset on a query that matches nothing (P16-18)', () => {
  it('hands back the table’s columns and the values it actually holds', async () => {
    seedDataset()
    const result = (await queryDataset({
      slug: 'organizations',
      filters: [{ column: 'Tier', op: 'eq', value: '1' }],
    })) as Record<string, unknown>

    expect(result.rowCount).toBe(0)
    expect(result.columns).toEqual(['#', 'Organization', 'Tier', 'HQ City', 'HQ State'])
    expect(result.valuesSeen).toEqual({ Tier: ['Tier 1', 'Tier 2', 'Tier 3', 'Unverified'] })
  })

  it('reports values for every column the filters named, blanks skipped', async () => {
    seedDataset()
    const result = (await queryDataset({
      slug: 'organizations',
      filters: [
        { column: 'HQ State', op: 'eq', value: 'Georgia' },
        { column: 'Tier', op: 'eq', value: 'top' },
      ],
    })) as Record<string, unknown>

    expect(result.rowCount).toBe(0)
    expect(result.valuesSeen).toEqual({
      'HQ State': ['NY', 'GA', 'NC'],
      Tier: ['Tier 1', 'Tier 2', 'Tier 3', 'Unverified'],
    })
  })

  it('says nothing about values when no filter named a column', async () => {
    seedDataset('#,Organization\n')
    const result = (await queryDataset({ slug: 'organizations' })) as Record<string, unknown>
    expect(result.rowCount).toBe(0)
    expect(result.columns).toEqual(['#', 'Organization'])
    expect(result.valuesSeen).toBeUndefined()
  })

  it('carries the columns on a group-by that matched nothing too', async () => {
    seedDataset()
    const result = (await queryDataset({
      slug: 'organizations',
      groupBy: 'Tier',
      filters: [{ column: 'HQ State', op: 'eq', value: 'ZZ' }],
    })) as Record<string, unknown>
    expect(result.rowCount).toBe(0)
    expect(result.columns).toEqual(['#', 'Organization', 'Tier', 'HQ City', 'HQ State'])
    expect(result.valuesSeen).toEqual({ 'HQ State': ['NY', 'GA', 'NC'] })
  })

  it('leaves a query that DID match exactly as it was', async () => {
    seedDataset()
    const result = (await queryDataset({
      slug: 'organizations',
      filters: [{ column: 'Tier', op: 'eq', value: 'Tier 1' }],
    })) as Record<string, unknown>
    expect(result.rowCount).toBe(2)
    expect(result.valuesSeen).toBeUndefined()
  })
})

describe('query_dataset on a column that does not exist (P16-18)', () => {
  it('refuses, and names the real columns — never a 0-row success', async () => {
    seedDataset()
    const err = await queryDataset({
      slug: 'organizations',
      filters: [{ column: 'name', op: 'contains', value: 'Land Loss' }],
    }).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(McpToolError)
    const message = (err as Error).message
    expect(message).toMatch(/unknown column: name/)
    expect(message).toContain('Organization')
    expect(message).toContain('Tier')
    expect(message).toContain('HQ State')
  })

  it('refuses a groupBy on a column that does not exist the same way', async () => {
    seedDataset()
    const err = await queryDataset({ slug: 'organizations', groupBy: 'state' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(McpToolError)
    expect((err as Error).message).toMatch(/unknown column: state/)
    expect((err as Error).message).toContain('HQ State')
  })
})

describe('get_entry on a dataset (P16-18)', () => {
  it('lists the dataset’s columns beside its files', async () => {
    seedDataset()
    const entry = (await getEntry({ slug: 'organizations' })) as Record<string, unknown>
    expect(entry.columns).toEqual(['#', 'Organization', 'Tier', 'HQ City', 'HQ State'])
    expect((entry.files as { file: string }[]).map(f => f.file)).toEqual(['organizations.csv'])
  })

  it('says nothing about columns for an entry with no table in it', async () => {
    getCatalogEntry.mockImplementation(async () => ({
      slug: 'field-notes',
      kind: 'document',
      title: 'Field notes',
      category: 'land',
      status: 'published',
      tags: [],
      meta: {},
      files: [{ key: 'library/documents/field-notes/notes.pdf', size: 10 }],
      bytes: 10,
      updatedAt: '2026-11-28T00:00:00.000Z',
    }))
    const entry = (await getEntry({ slug: 'field-notes' })) as Record<string, unknown>
    expect(entry.columns).toBeUndefined()
  })
})

// --- The descriptions -------------------------------------------------------------

const toolNamed = (name: string) => MCP_TOOLS.find(tool => tool.name === name)!

describe('the query_dataset description (P16-18)', () => {
  const description = () => toolNamed('query_dataset').description

  it('tells the model how to find a column name or a value it does not know', () => {
    expect(description()).toContain(
      'If you do not know a column’s name or values, query once with no filters and read the columns back, or group by the column.',
    )
  })

  it('names the organizations columns and its Tier values outright', () => {
    const text = description()
    for (const column of ['Organization', 'Tier', 'HQ City', 'HQ State', 'GEOID', 'Website', 'EIN']) {
      expect(text, column).toContain(column)
    }
    for (const tier of ['Tier 1', 'Tier 2', 'Tier 3', 'Unverified']) {
      expect(text, tier).toContain(tier)
    }
  })

  it('matches the real organizations header, so the description cannot go stale unnoticed', async () => {
    const { readFileSync, existsSync } = await import('node:fs')
    const path = new URL('../../library-data/library/datasets/organizations/organizations.csv', import.meta.url)
    // The mirror is gitignored, so a fresh clone skips rather than fails.
    if (!existsSync(path)) return
    const { parseTabular } = await import('./libraryTabular.js')
    const parsed = parseTabular(readFileSync(path), 'organizations.csv')
    const text = description()
    for (const column of parsed.columns.map(c => c.name)) {
      expect(text, `the description does not name the column "${column}"`).toContain(column)
    }
    const tiers = new Set(parsed.rows.map(row => row.Tier).filter(Boolean))
    for (const tier of tiers) expect(text, `the description does not name the Tier value "${tier}"`).toContain(tier)
  })
})

// --- P16-19: the row limit ---------------------------------------------------------

describe('query_dataset.limit (P16-19)', () => {
  const limit = () => toolNamed('query_dataset').inputSchema.limit as { safeParse: (v: unknown) => { success: boolean } }

  it('accepts 50 and refuses 51', () => {
    expect(QUERY_LIMIT_MAX).toBe(50)
    expect(limit().safeParse(50).success).toBe(true)
    expect(limit().safeParse(51).success).toBe(false)
    expect(limit().safeParse(1).success).toBe(true)
    expect(limit().safeParse(0).success).toBe(false)
  })

  it('returns as many rows as were asked for, not eight', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => `${i + 1},Org ${i + 1},Tier 1,Durham,NC`)
    seedDataset(`#,Organization,Tier,HQ City,HQ State\n${rows.join('\n')}\n`)
    const result = (await queryDataset({ slug: 'organizations', limit: 30 })) as Record<string, unknown>
    expect(result.rowCount).toBe(40)
    expect(result.rows).toHaveLength(30)
    expect((result.rows as Record<string, unknown>[])[29]).toMatchObject({ Organization: 'Org 30' })
  })

  it('defaults to eight', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => `${i + 1},Org ${i + 1},Tier 1,Durham,NC`)
    seedDataset(`#,Organization,Tier,HQ City,HQ State\n${rows.join('\n')}\n`)
    const result = (await queryDataset({ slug: 'organizations' })) as Record<string, unknown>
    expect(result.rows).toHaveLength(8)
  })
})

// --- P16-20: the whole of a document, in parts -------------------------------------

describe('read_document — from (P16-20)', () => {
  const body = 'abcdefghij'.repeat(3_000)

  function seedTextFile(text: string, file = 'big.txt'): void {
    const bytes = Buffer.from(text, 'utf8')
    getCatalogEntry.mockImplementation(async () => ({
      slug: 'field-notes',
      kind: 'document',
      title: 'Field notes',
      category: 'land',
      status: 'published',
      tags: [],
      meta: {},
      files: [{ key: `library/documents/field-notes/${file}`, size: bytes.byteLength }],
      bytes: bytes.byteLength,
      updatedAt: '2026-11-28T00:00:00.000Z',
    }))
    getFile.mockImplementation(async () => bytes)
  }

  it('pages a 30,000-character file in three calls with no overlap and no gap', async () => {
    seedTextFile(body)
    const first = (await readDocument({ slug: 'field-notes' })) as Record<string, unknown>
    expect(first).toMatchObject({ from: 0, to: 12_000, total: 30_000, truncated: true, next: 12_000 })

    const second = (await readDocument({ slug: 'field-notes', from: first.next as number })) as Record<string, unknown>
    expect(second).toMatchObject({ from: 12_000, to: 24_000, total: 30_000, truncated: true, next: 24_000 })

    const third = (await readDocument({ slug: 'field-notes', from: second.next as number })) as Record<string, unknown>
    expect(third).toMatchObject({ from: 24_000, to: 30_000, total: 30_000, truncated: false })
    expect(third.next).toBeUndefined()

    expect(`${first.text}${second.text}${third.text}`).toBe(body)
  })

  it('reads a short file whole and says there is no more', async () => {
    seedTextFile('twelve landowners', 'summary.txt')
    const read = (await readDocument({ slug: 'field-notes' })) as Record<string, unknown>
    expect(read).toMatchObject({ text: 'twelve landowners', from: 0, to: 17, total: 17, truncated: false })
    expect(read.next).toBeUndefined()
  })

  it('refuses an offset past the end, naming the total', async () => {
    seedTextFile('twelve landowners', 'summary.txt')
    const err = await readDocument({ slug: 'field-notes', from: 17 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(McpToolError)
    expect((err as Error).message).toMatch(/past the end/i)
    expect((err as Error).message).toContain('17')
  })

  it('keeps the 100,000-character cap as a ceiling on total, and says so', async () => {
    seedTextFile('x'.repeat(DOCUMENT_MAX_CHARS + 500))
    const read = (await readDocument({ slug: 'field-notes' })) as Record<string, unknown>
    expect(read.total).toBe(DOCUMENT_MAX_CHARS)
    expect(read.truncated).toBe(true)
    expect(read.note).toContain(DOCUMENT_MAX_CHARS.toLocaleString())
    expect(read.note).toContain((DOCUMENT_MAX_CHARS + 500).toLocaleString())
    // The last readable window ends at the cap, and offers nothing past it.
    const last = (await readDocument({ slug: 'field-notes', from: 96_000 })) as Record<string, unknown>
    expect(last).toMatchObject({ from: 96_000, to: DOCUMENT_MAX_CHARS, truncated: false })
    expect(last.next).toBeUndefined()
  })
})

describe('read_page — from (P16-20)', () => {
  it('pages a long page and keeps its markdown the markdown', async () => {
    const markdown = 'abcdefghij'.repeat(2_000)
    getWikiPage.mockImplementation(async () => ({ slug: 'land-loss', title: 'Land loss', markdown }))
    const first = (await readPage({ slug: 'land-loss' })) as Record<string, unknown>
    expect(first).toMatchObject({ from: 0, to: 12_000, total: 20_000, truncated: true, next: 12_000 })
    expect(first.markdown).toHaveLength(12_000)

    const second = (await readPage({ slug: 'land-loss', from: 12_000 })) as Record<string, unknown>
    expect(second).toMatchObject({ from: 12_000, to: 20_000, truncated: false })
    expect(`${first.markdown}${second.markdown}`).toBe(markdown)
  })

  it('refuses an offset past the end, naming the total', async () => {
    getWikiPage.mockImplementation(async () => ({ slug: 'land-loss', title: 'Land loss', markdown: 'Partition sales' }))
    const err = await readPage({ slug: 'land-loss', from: 999 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(McpToolError)
    expect((err as Error).message).toMatch(/past the end/i)
    expect((err as Error).message).toContain('15')
  })
})

describe('the reading descriptions (P16-20)', () => {
  it('say when to read whole, that an excerpt is an extract, and how to carry on', () => {
    for (const name of ['read_document', 'read_page']) {
      const { description, inputSchema } = toolNamed(name)
      expect(description, name).toMatch(/extract/i)
      expect(description, `${name} should say how to continue`).toMatch(/\bfrom\b/)
      const from = inputSchema.from as { safeParse: (v: unknown) => { success: boolean } }
      expect(from.safeParse(0).success, name).toBe(true)
      expect(from.safeParse(12_000).success, name).toBe(true)
      expect(from.safeParse(-1).success, name).toBe(false)
      expect(from.safeParse(2.5).success, name).toBe(false)
    }
  })
})

// --- P16-26: every result carries the reference to write ---------------------------

/**
 * One way to refer to a thing.
 *
 * Every result that carries a title and an href also carries `ref` — the
 * `[Title](/path)` line prompt rule 8 asks the model to write when it names
 * the thing. It is built from the RAW path, never from `href`: `href` is
 * `appUrl()`, which is absolute wherever PUBLIC_SITE_URL is set, and a
 * reference always points in-app.
 */
describe('the reference on a result (P16-26)', () => {
  it('is on an entry, a page, a table and a layer', async () => {
    seedDataset()
    const entry = (await getEntry({ slug: 'organizations' })) as Record<string, unknown>
    expect(entry.ref).toBe('[Network organizations](/library/organizations)')

    getWikiPage.mockImplementation(async () => ({ slug: 'land-loss', title: 'Land loss', markdown: 'Partition sales.' }))
    const page = (await readPage({ slug: 'land-loss' })) as Record<string, unknown>
    expect(page.ref).toBe('[Land loss](/wiki/land-loss)')

    const table = (await queryDataset({ slug: 'organizations' })) as Record<string, unknown>
    expect(table.ref).toMatch(/^\[Network organizations\]\(\/library\/organizations/)

    const layers = (await listLayers()) as { layers: Record<string, unknown>[] }
    const first = layers.layers[0]
    expect(first.ref).toBe(`[${first.name}](/layers/${first.id})`)
    expect((await getLayer({ id: first.id as string })) as Record<string, unknown>).toMatchObject({ ref: first.ref })
  })

  it('stays an in-app path when the deployment serves absolute links', async () => {
    const previous = process.env.PUBLIC_SITE_URL
    process.env.PUBLIC_SITE_URL = 'https://blo.example'
    try {
      seedDataset()
      const entry = (await getEntry({ slug: 'organizations' })) as Record<string, unknown>
      expect(entry.href).toBe('https://blo.example/library/organizations')
      expect(entry.ref).toBe('[Network organizations](/library/organizations)')
    } finally {
      if (previous === undefined) delete process.env.PUBLIC_SITE_URL
      else process.env.PUBLIC_SITE_URL = previous
    }
  })

  it('is named in search_library’s own description, so the form is told as well as shown', () => {
    expect(toolNamed('search_library').description).toContain('[Title](/path)')
  })
})

describe('a held layer’s own reading of blanks and zeros (MV-4)', () => {
  const SITES = heldLayer({
    missing: { absent: 'zero', note: 'No row means no site.', within: ['47', '38'] },
  }) as Record<string, any>
  const values = (missing: unknown, stored: Record<string, number>) => {
    listInternalLayers.mockImplementation(async () => [SITES] as any[])
    readInternalLayerValues.mockImplementation(
      async () => ({ id: SITES.id, slug: SITES.slug, geometry: 'county', values: stored, missing }) as any,
    )
  }

  it('answers with the number 0 and the reason, and null outside what the dataset covers', async () => {
    values(SITES.missing, { '47157': 4 })
    const result = (await countyValues({ layerId: SITES.id, geoids: ['47157', '38043', '13121'] })) as any
    expect(result.counties[0]).toEqual({ geoid: '47157', value: 4 })
    expect(result.counties[1]).toEqual({ geoid: '38043', value: 0, note: 'No row means no site.' })
    expect(result.counties[2]).toMatchObject({ value: null, note: expect.stringContaining('does not cover') })
    expect(result.found).toBe(2)
  })

  it('answers null with a note for a stored 0 that is no figure', async () => {
    values({ zero: 'not_reported' }, { '47157': 0 })
    const result = (await countyValues({ layerId: SITES.id, geoids: ['47157'] })) as any
    expect(result.counties[0]).toMatchObject({ value: null, note: expect.stringContaining('no figure') })
  })

  it('says the rule in get_layer and in list_layers, as text a list result can carry', async () => {
    values(SITES.missing, {})
    const said = 'A county not in the file counts as 0, inside the area this dataset covers. No row means no site.'
    expect(await getLayer({ id: SITES.id })).toMatchObject({ missing: said })
    const listed = ((await listLayers({})) as any).layers.find((l: any) => l.id === SITES.id)
    expect(listed.missing).toBe(said)
  })

  it('leaves a rule that only explains a gap out of the list, which has a length to keep', async () => {
    listInternalLayers.mockImplementation(async () => [{ ...SITES, missing: { absent: 'no_data', note: 'No air monitor.' } }] as any[])
    expect(((await listLayers({})) as any).layers.find((l: any) => l.id === SITES.id).missing).toBeUndefined()
    expect(await getLayer({ id: SITES.id })).toMatchObject({ missing: 'A county not in the file has no data. No air monitor.' })
  })
})
