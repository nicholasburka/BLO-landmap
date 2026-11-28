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

vi.mock('./libraryCatalog.js', () => ({
  searchCatalog: vi.fn(async () => []),
  searchCatalogPage: vi.fn(async () => ({ entries: [], total: 0 })),
  getCatalogEntry: (...args: unknown[]) => getCatalogEntry(...args),
  getSavedView: vi.fn(async () => null),
  getWikiPage: (...args: unknown[]) => getWikiPage(...args),
  onReindex: vi.fn(),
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
  clearTabularCache()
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
