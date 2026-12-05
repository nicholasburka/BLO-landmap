import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { newDb } from 'pg-mem'
import type { Pool as PgPool } from 'pg'
import type { S3Client } from '@aws-sdk/client-s3'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FakeS3 } from '../testutils/fakeS3.js'

/**
 * P5-41 answer generation. The model is `fakeModelClient` returning scripted
 * turns, so the tool loop, the query validation, the deep links and the token
 * accounting are all asserted without spending a token or touching the
 * network.
 *
 * P16-2: a turn here is OURS — text, a tool call, a stop reason — and the
 * assertions read the `ModelRequest` Ask sent, which is the same whichever
 * provider serves it.
 */

process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'test-key-not-real'

const { initLibraryDb, closeLibraryDb } = await import('./libraryDb.js')
const { initLibraryBucket, closeLibraryBucket } = await import('./libraryBucket.js')
const { reindexCatalog } = await import('./libraryCatalog.js')
const { buildKbIndex, clearKbIndex } = await import('./kbSearch.js')
const {
  askKb,
  AskModelError,
  runQueryDataset,
  groupByColumn,
  sourcesFor,
  tableHref,
  mapHref,
  MAX_TOOL_ROUNDS,
  MAX_PLACE_FETCHES,
  MAX_LINK_INSPECTIONS,
  runInspectLink,
  INSPECT_LINK_TOOL,
  PLACE_SAMPLE_ROWS,
  runFetchForPlace,
  placeHref,
  placeChunk,
  askTools,
  MAX_WEB_CALLS,
  runWebSearch,
  runFetchPage,
  addressKey,
  GivenAddresses,
  GROUNDED_ADDRESS_TOOLS,
  UNGROUNDED_ADDRESS_RESULT,
} = await import('./askKb.js')

const {
  fakeModelClient,
  rejectingModelClient,
  textTurn,
  textAndToolTurn,
  toolTurn,
  badArgumentsTurn,
  toolResultsOf,
  userTextOf,
} = await import('../testutils/fakeModelClient.js')

type KbIndexType = Awaited<ReturnType<typeof buildKbIndex>>

function memPool(): PgPool {
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
  return new Pool() as unknown as PgPool
}

// --- Scripted model turns --------------------------------------------------

/** The query tool, which most of these cases call. Named here because the
 *  shared builder takes the tool's name and these turns all take the same one. */
function queryTurn(input: Record<string, unknown>, id = 't1') {
  return toolTurn('query_dataset', input, id)
}

const ORGS_CSV = [
  'Organization,HQ State,Tier',
  'Black Farmer Fund,NY,Tier 1',
  'Southwest Georgia Project,GA,Tier 1',
  'Truly Living Well,GA,Tier 2',
  'Land Loss Prevention,NC,',
].join('\n')

let fake: FakeS3
let dataDir: string
let index: KbIndexType

beforeEach(async () => {
  clearKbIndex()
  expect(await initLibraryDb(memPool())).toBe(true)
  fake = new FakeS3()
  dataDir = mkdtempSync(join(tmpdir(), 'blo-askkb-test-'))
  await initLibraryBucket({ client: fake as unknown as S3Client, bucket: 'test-bucket', dataDir })

  fake.seed('library/datasets/organizations/organizations.csv', ORGS_CSV)
  fake.seed(
    'library/datasets/organizations/meta.json',
    JSON.stringify({
      title: 'Organizations',
      category: 'network',
      status: 'published',
      tags: ['network'],
      description: 'Organizations doing land work, one row each.',
      layer: {
        geometry: 'point',
        name: 'Organizations (HQ)',
        description: '',
        source: 'staff',
        year: 2026,
        latKey: '_lat',
        lngKey: '_lng',
        labelKey: 'Organization',
      },
    }),
  )
  fake.seed('library/wiki/funding-strategy.md', '# Funding strategy\n\n## Year two\n\nYear two moves to stewardship.\n')
  await reindexCatalog()
  index = await buildKbIndex()
})

afterEach(async () => {
  clearKbIndex()
  await closeLibraryBucket()
  await closeLibraryDb()
  rmSync(dataDir, { recursive: true, force: true })
})

// --- Configuration ---------------------------------------------------------

describe('model configuration', () => {
  afterEach(() => {
    delete process.env.LIBRARY_ASK_MODEL
    delete process.env.LIBRARY_ASK_MAX_TOKENS
  })

  /** The variables themselves are `modelConfig.test.ts`'s subject; what
   *  matters here is that THIS loop asks the `library_ask` route. */
  it('asks what LIBRARY_ASK_MODEL names, capped by LIBRARY_ASK_MAX_TOKENS', async () => {
    process.env.LIBRARY_ASK_MODEL = 'claude-haiku-4-5'
    process.env.LIBRARY_ASK_MAX_TOKENS = '400'
    const { client, calls } = fakeModelClient(textTurn('Short.'))
    const result = await askKb({ question: 'what does the library hold?', client, index })
    expect(calls[0]).toMatchObject({ model: 'claude-haiku-4-5', maxTokens: 400 })
    expect(result.served).toMatchObject({ model: 'claude-haiku-4-5', provider: 'anthropic' })
  })

  it('takes a model for one question, which is how the eval runs several in a process', async () => {
    const { client, calls } = fakeModelClient(textTurn('Short.'))
    const result = await askKb({
      question: 'what does the library hold?',
      client,
      index,
      model: 'coop:tinfoil/deepseek-v4-1-flash',
    })
    // The prefix is configuration: the wire gets the canonical id, and the
    // provenance record keeps both halves.
    expect(calls[0].model).toBe('tinfoil/deepseek-v4-1-flash')
    expect(result.served).toMatchObject({ model: 'tinfoil/deepseek-v4-1-flash', provider: 'coop' })
  })
})

// --- Deep links ------------------------------------------------------------

describe('deep links', () => {
  it('builds a table link the explorer understands — tab=data plus buildRowsQuery filter JSON', () => {
    const href = tableHref('organizations', [{ column: 'HQ State', op: 'eq', value: 'GA' }])
    expect(href).toBe('/library/organizations?tab=data&filter=%5B%7B%22column%22%3A%22HQ+State%22%2C%22op%22%3A%22eq%22%2C%22value%22%3A%22GA%22%7D%5D')
    const parsed = new URLSearchParams(href.split('?')[1])
    expect(parsed.get('tab')).toBe('data')
    expect(JSON.parse(parsed.get('filter')!)).toEqual([{ column: 'HQ State', op: 'eq', value: 'GA' }])
  })

  it('omits the filter param when there are no filters', () => {
    expect(tableHref('organizations', [])).toBe('/library/organizations?tab=data')
  })

  it('builds the map link from the internal layer id', () => {
    expect(mapHref('internal-organizations')).toBe('/?layers=internal-organizations')
  })
})

// --- Group-by --------------------------------------------------------------

describe('groupByColumn', () => {
  const rows = [
    { _row: 0, State: 'GA' },
    { _row: 1, State: 'GA' },
    { _row: 2, State: 'NY' },
    { _row: 3, State: '  ' },
  ]

  it('counts rows per value, biggest first, with blanks named', () => {
    expect(groupByColumn(rows, 'State')).toEqual({
      groups: [
        { value: 'GA', count: 2 },
        { value: '(blank)', count: 1 },
        { value: 'NY', count: 1 },
      ],
      counted: 4,
      distinct: 3,
      truncated: false,
    })
  })

  it('caps the number of groups but still reports how many distinct values there were', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ _row: i, State: `S${i}` }))
    const result = groupByColumn(many, 'State', 5)
    expect(result.groups).toHaveLength(5)
    expect(result.distinct).toBe(40)
  })
})

// --- The tool --------------------------------------------------------------

describe('runQueryDataset', () => {
  it('runs a validated filter and returns a card with both deep links', async () => {
    const outcome = await runQueryDataset({ slug: 'organizations', filters: [{ column: 'HQ State', op: 'eq', value: 'GA' }] }, index)
    expect('error' in outcome).toBe(false)
    if ('error' in outcome) return
    expect(outcome.card.rowCount).toBe(2)
    expect(outcome.card.filters).toEqual([{ column: 'HQ State', op: 'eq', value: 'GA' }])
    expect(outcome.card.href).toContain('tab=data')
    expect(outcome.card.mapHref).toBe('/?layers=internal-organizations')
    expect(outcome.text).toContain('2 rows match')
    expect(outcome.text).toContain('Southwest Georgia Project')
  })

  it('groups by a column and returns counts only', async () => {
    const outcome = await runQueryDataset({ slug: 'organizations', groupBy: 'HQ State' }, index)
    if ('error' in outcome) throw new Error(outcome.error)
    expect(outcome.card.groupBy).toBe('HQ State')
    expect(outcome.card.groups).toEqual([
      { value: 'GA', count: 2 },
      { value: 'NC', count: 1 },
      { value: 'NY', count: 1 },
    ])
    expect(outcome.text).toContain('GA: 2')
  })

  it('refuses an unknown slug with an error string, not a crash, and names the tables it has', async () => {
    const outcome = await runQueryDataset({ slug: 'not-a-dataset' }, index)
    expect(outcome).toEqual({ error: expect.stringContaining('Cannot query "not-a-dataset"') })
    expect((outcome as { error: string }).error).toContain('organizations')
  })

  it('refuses an unknown filter column and lists the real ones', async () => {
    const outcome = await runQueryDataset({ slug: 'organizations', filters: [{ column: 'State', op: 'eq', value: 'GA' }] }, index)
    expect(outcome).toEqual({ error: expect.stringContaining('unknown column: State') })
    expect((outcome as { error: string }).error).toContain('HQ State')
  })

  it('refuses an unknown groupBy column', async () => {
    const outcome = await runQueryDataset({ slug: 'organizations', groupBy: 'Region' }, index)
    expect(outcome).toEqual({ error: expect.stringContaining('unknown column: Region') })
  })

  it('refuses an unsupported operator', async () => {
    const outcome = await runQueryDataset({ slug: 'organizations', filters: [{ column: 'Tier', op: 'regex', value: '.*' }] }, index)
    expect(outcome).toEqual({ error: expect.stringContaining('filter op must be one of') })
  })

  it('refuses a call with no slug', async () => {
    expect(await runQueryDataset({}, index)).toEqual({ error: expect.stringContaining('needs a "slug"') })
    expect(await runQueryDataset(null, index)).toEqual({ error: expect.stringContaining('needs a "slug"') })
  })
})

// --- Sources ---------------------------------------------------------------

describe('sourcesFor', () => {
  const chunks = [
    { slug: 'a', kind: 'wiki', title: 'A', href: '/wiki/a', text: 'alpha' },
    { slug: 'b', kind: 'dataset', title: 'B', heading: 'Cols', href: '/library/b', text: 'beta' },
    { slug: 'c', kind: 'note', title: 'C', href: '/library/c', text: 'gamma' },
    { slug: 'd', kind: 'note', title: 'D', href: '/library/d', text: 'delta' },
  ] as unknown as Parameters<typeof sourcesFor>[0]

  it('returns only the excerpts the answer cited, keeping their numbers so [n] resolves', () => {
    const sources = sourcesFor(chunks, 'Yes [2], and also [4].')
    expect(sources.map(s => s.n)).toEqual([2, 4])
    expect(sources[0].title).toBe('B › Cols')
    expect(sources[0].href).toBe('/library/b')
    expect(sources.every(s => s.cited)).toBe(true)
  })

  it('falls back to the top three as leads when the answer cites nothing', () => {
    const sources = sourcesFor(chunks, 'The library does not cover that.')
    expect(sources.map(s => s.n)).toEqual([1, 2, 3])
    expect(sources.every(s => s.cited)).toBe(false)
  })

  it('cites a document page as "Title \u203a p. N" and keeps its deep link verbatim (P5-46)', () => {
    const pageChunk = [
      {
        slug: 'plan',
        kind: 'document',
        title: 'Strategic plan',
        heading: 'p. 12',
        href: '/library/plan?tab=files&view=Five_Year_Plan.pdf#page=12',
        text: 'The acquisition budget runs to five million dollars.',
      },
    ] as unknown as Parameters<typeof sourcesFor>[0]
    const [source] = sourcesFor(pageChunk, 'Five million [1].')
    expect(source.title).toBe('Strategic plan \u203a p. 12')
    // The page anchor is what makes the citation openable — it must survive.
    expect(source.href).toBe('/library/plan?tab=files&view=Five_Year_Plan.pdf#page=12')
    expect(source.kind).toBe('document')
  })
})

// --- The loop --------------------------------------------------------------

describe('askKb', () => {
  it('answers from excerpts alone when the model calls no tool', async () => {
    const { client, calls } = fakeModelClient(textTurn('Year two moves to stewardship [1].'))
    const result = await askKb({ question: 'what does the funding strategy say about year two?', client, index })
    expect(calls).toHaveLength(1)
    expect(result.answer).toBe('Year two moves to stewardship [1].')
    expect(result.queries).toEqual([])
    expect(result.toolCalls).toBe(0)
    expect(result.sources[0].slug).toBe('funding-strategy')
    expect(result.usedTokens).toBe(120)
  })

  it('sums cacheRead and reasoning across rounds, undefined when no round reported them (P16-4)', async () => {
    const { client } = fakeModelClient(
      queryTurn({ slug: 'organizations', filters: [{ column: 'HQ State', op: 'eq', value: 'GA' }] }),
      { ...textTurn('Two organizations are based in Georgia [1].'), usage: { input: 900, output: 50, cacheRead: 300, reasoning: 20 } },
    )
    const result = await askKb({ question: 'how many organizations are in Georgia?', client, index })
    expect(result.usage.input).toBe(result.inputTokens)
    expect(result.usage.output).toBe(result.outputTokens)
    expect(result.usage.cacheRead).toBe(300)
    expect(result.usage.reasoning).toBe(20)
  })

  it('leaves cacheRead and reasoning undefined when no round reported either', async () => {
    const { client } = fakeModelClient(textTurn('Year two moves to stewardship [1].'))
    const result = await askKb({ question: 'what does the funding strategy say about year two?', client, index })
    expect(result.usage).toEqual({ input: result.inputTokens, output: result.outputTokens })
    expect(result.usage.cacheRead).toBeUndefined()
    expect(result.usage.reasoning).toBeUndefined()
  })

  it('marks a failed model call as AskModelError, keeping the original error (P5-75)', async () => {
    // The route has to tell "the model could not be called" (503, and an admin
    // is told which of the four reasons) apart from a bug in our retrieval.
    const sdk: any = new Error('rate_limit_error')
    sdk.status = 429
    const { client } = rejectingModelClient(sdk)
    await expect(askKb({ question: 'what does the funding strategy say?', client, index })).rejects.toBeInstanceOf(
      AskModelError,
    )
    await expect(askKb({ question: 'what does the funding strategy say?', client, index })).rejects.toMatchObject({
      modelError: sdk,
      message: 'rate_limit_error',
    })
  })

  it('runs the tool, feeds the result back, and returns the query card with its links', async () => {
    const { client, calls } = fakeModelClient(
      queryTurn({ slug: 'organizations', filters: [{ column: 'HQ State', op: 'eq', value: 'GA' }] }),
      textTurn('Two organizations are based in Georgia [1].'),
    )
    const result = await askKb({ question: 'how many organizations are in Georgia?', client, index })

    expect(calls).toHaveLength(2)
    const first = calls[0]
    expect(first.model).toBe('claude-sonnet-5')
    expect(first.maxTokens).toBe(1_500)
    expect(first.tools?.map(tool => tool.name)).toEqual(askTools().map(tool => tool.name))

    // Round two carries the assistant turn with its call, then ONE message of
    // tool results — parallel calls must never be split across messages.
    const second = calls[1]
    expect(second.messages).toHaveLength(3)
    expect(second.messages[1]).toMatchObject({ role: 'assistant', toolCalls: [{ id: 't1', name: 'query_dataset' }] })
    expect(second.messages[2].role).toBe('tool_results')
    const [returned] = toolResultsOf(second)
    expect(returned).toMatchObject({ toolCallId: 't1' })
    expect(returned.content).toContain('2 rows match')

    expect(result.answer).toBe('Two organizations are based in Georgia [1].')
    expect(result.toolCalls).toBe(1)
    expect(result.queries).toHaveLength(1)
    expect(result.queries[0]).toMatchObject({
      slug: 'organizations',
      rowCount: 2,
      filters: [{ column: 'HQ State', op: 'eq', value: 'GA' }],
      mapHref: '/?layers=internal-organizations',
    })
    expect(result.usedTokens).toBe(350)
  })

  it('keeps the words and the call when one round sends both', async () => {
    // P16-0 measured an open model answering and calling in the same message;
    // Claude does it too. Both have to survive the round trip, or the model
    // sees a call it never made attached to nothing it said.
    const { client, calls } = fakeModelClient(
      textAndToolTurn('Let me count them.', 'query_dataset', { slug: 'organizations' }, 't1'),
      textTurn('Four organizations in all [1].'),
    )
    const result = await askKb({ question: 'how many organizations are there?', client, index })

    expect(result.answer).toBe('Four organizations in all [1].')
    expect(result.toolCalls).toBe(1)
    expect(calls[1].messages[1]).toEqual({
      role: 'assistant',
      text: 'Let me count them.',
      toolCalls: [{ id: 't1', name: 'query_dataset', input: { slug: 'organizations' } }],
    })
  })

  it('hands a rejected query back to the model as a tool error and records no card', async () => {
    const { client } = fakeModelClient(
      queryTurn({ slug: 'organizations', filters: [{ column: 'State', op: 'eq', value: 'GA' }] }),
      textTurn('The table has no State column [1].'),
    )
    const result = await askKb({ question: 'how many in Georgia?', client, index })
    expect(result.queries).toEqual([])
    expect(result.toolCalls).toBe(1)
    expect(result.answer).toContain('no State column')
  })

  it('stops after three tool rounds and withdraws the tools so the last turn must be prose', async () => {
    const turns = Array.from({ length: MAX_TOOL_ROUNDS }, (_, i) => queryTurn({ slug: 'organizations' }, `t${i}`))
    const { client, calls } = fakeModelClient(...turns, textTurn('Four organizations in all [1].'))
    const result = await askKb({ question: 'how many organizations are there?', client, index })
    expect(calls).toHaveLength(MAX_TOOL_ROUNDS + 1)
    expect(calls.at(-1)!.tools).toBeUndefined()
    expect(result.toolCalls).toBe(MAX_TOOL_ROUNDS)
    expect(result.answer).toBe('Four organizations in all [1].')
  })

  it('pins the hinted dataset into the prompt, and ignores a hint the catalog does not know', async () => {
    const { client, calls } = fakeModelClient(textTurn('It has four rows [1].'))
    await askKb({ question: 'what is in here?', dataset: 'organizations', client, index })
    expect(userTextOf(calls[0])).toContain('Organizations')
    expect(userTextOf(calls[0])).toContain('slug `organizations`')

    const bogus = fakeModelClient(textTurn('No idea [1].'))
    await askKb({ question: 'what is in here?', dataset: 'made-up-slug', client: bogus.client, index })
    expect(userTextOf(bogus.calls[0])).not.toContain('made-up-slug')
  })

  /**
   * MW-6 — the Ask box takes its context from the map beside it.
   *
   * The same `PaneContext` the library chat and the public map post, through
   * the same renderer. It rides in the USER turn rather than the system
   * prompt because the system prompt here is deliberately static and caches
   * across asks (`prompt/askPrompt.ts`); a block that changes every turn up
   * there would cost the cache to say the same thing a line lower down.
   */
  it('renders the map beside the Ask box into the user turn (MW-6)', async () => {
    const { client, calls } = fakeModelClient(textTurn('Four of them [1].'))
    await askKb({
      question: 'how many are near here?',
      client,
      index,
      view: {
        layers: [{ id: 'pct_Black' }],
        entity: { layerId: 'pct_Black', label: 'Orange Mound' },
        county: { geoId: '47157' },
        viewport: { center: [-90.049, 35.1495], zoom: 11 },
      },
    })
    const sent = userTextOf(calls[0])
    expect(sent).toContain('## What they are looking at')
    expect(sent).toContain('Percent Black')
    expect(sent).toContain('They have "Orange Mound" open (Percent Black).')
    expect(sent).toContain('They have Shelby County, TN (47157) open.')
    expect(sent).toContain('They are looking at the area around Shelby County, TN.')
    // Before the question it disambiguates, and the system prompt stays the
    // static, cacheable one.
    expect(sent.indexOf('## What they are looking at')).toBeLessThan(sent.indexOf('## Question'))
    expect(String(calls[0].system)).not.toContain('What they are looking at')
  })

  it('carries no block when the Ask box has no map beside it (MW-6)', async () => {
    const { client, calls } = fakeModelClient(textTurn('Four of them [1].'))
    await askKb({ question: 'how many are there?', client, index })
    expect(userTextOf(calls[0])).not.toContain('What they are looking at')
  })

  it('says the library has nothing rather than inventing an answer, when nothing matches', async () => {
    const { client } = fakeModelClient(textTurn(''))
    const result = await askKb({ question: 'photosynthesis chlorophyll', client, index })
    expect(result.sources).toEqual([])
    expect(result.answer).toContain('does not have anything on that yet')
  })

  it('falls back to a plain message when the model returns no text at all', async () => {
    const { client } = fakeModelClient(textTurn(''))
    const result = await askKb({ question: 'year two funding strategy', client, index })
    expect(result.answer).toContain('could not put an answer together')
  })
})

// --- P5-57: fetch_for_place ---------------------------------------------------

const { setPlaceFetchDefaults, resetPlaceFetchDefaults } = await import('./placeFetch.js')
const { resetRateLimits } = await import('./placeHttp.js')
const { ARCGIS_GEOJSON, jsonResponse, publicLookup } = await import('../testutils/fixtures/place/index.js')

const NPL_SOURCE = {
  title: 'EPA Superfund NPL sites',
  status: 'published',
  category: 'environment',
  source: {
    provider: 'US EPA',
    access: [{ type: 'arcgis', url: 'https://services.arcgis.com/x/arcgis/rest/services/NPL/FeatureServer/0' }],
    placeQuery: { by: ['point', 'county'], radiusMiles: 5, fipsField: 'STCOFIPS' },
    updateCadence: 'weekly',
  },
}

/** Seed a source entry (and optionally a manual-only one) and rebuild the index. */
async function withSources(): Promise<KbIndexType> {
  fake.seed('library/sources/epa-superfund-npl/meta.json', JSON.stringify(NPL_SOURCE))
  fake.seed(
    'library/sources/georgia-epd-ust/meta.json',
    JSON.stringify({ title: 'Georgia EPD USTs', status: 'published', source: { provider: 'Georgia EPD', access: [{ type: 'manual' }] } }),
  )
  clearKbIndex()
  await reindexCatalog()
  return buildKbIndex()
}

function placeToolTurn(input: Record<string, unknown>, id = 'p1') {
  return toolTurn('fetch_for_place', input, id)
}

describe('runFetchForPlace (P5-57)', () => {
  beforeEach(() => {
    resetRateLimits()
    setPlaceFetchDefaults({ fetchImpl: (async () => jsonResponse(ARCGIS_GEOJSON)) as any, lookup: publicLookup as any })
  })
  afterEach(() => resetPlaceFetchDefaults())

  it('fetches a source for a county and hands back the count, rows and deep link', async () => {
    const withSource = await withSources()
    const outcome = await runFetchForPlace({ source: 'epa-superfund-npl', geoid: '13121' }, withSource)
    expect('error' in outcome).toBe(false)
    if ('error' in outcome) return
    expect(outcome.card).toMatchObject({ slug: 'epa-superfund-npl', count: 3, adapter: 'arcgis', cacheKey: 'g13121' })
    expect(outcome.text).toContain('3 rows for Fulton County, GA')
    expect(outcome.text).toContain('Site_Name: Lakewood Landfill')
    expect(outcome.text).toContain(placeHref('epa-superfund-npl', 'g13121'))
    expect(placeHref('epa-superfund-npl', 'g13121')).toBe('/library/epa-superfund-npl?place=g13121')
  })

  it('names the sources it does know when handed one it does not', async () => {
    const withSource = await withSources()
    const outcome = await runFetchForPlace({ source: 'epa-nope', geoid: '13121' }, withSource)
    expect(outcome).toEqual({ error: expect.stringContaining('epa-superfund-npl') })
  })

  it('sends the model to query_dataset when it points the tool at a dataset', async () => {
    const withSource = await withSources()
    expect(await runFetchForPlace({ source: 'organizations', geoid: '13121' }, withSource)).toEqual({
      error: expect.stringContaining('query_dataset'),
    })
  })

  it('explains a spreadsheets-only source rather than erroring at the model', async () => {
    const withSource = await withSources()
    const outcome = await runFetchForPlace({ source: 'georgia-epd-ust', geoid: '13121' }, withSource)
    // Not an error: "open it by hand" IS the answer, and the model relays it.
    expect('error' in outcome).toBe(false)
    if ('error' in outcome) return
    expect(outcome.text).toContain('by hand')
    expect(outcome.card).toBeUndefined()
  })

  it('needs a place, and says which three ways there are to give one', async () => {
    const withSource = await withSources()
    expect(await runFetchForPlace({ source: 'epa-superfund-npl' }, withSource)).toEqual({
      error: expect.stringContaining('address, a point, or a 5-digit county geoid'),
    })
    expect(await runFetchForPlace({}, withSource)).toEqual({ error: expect.stringContaining('"source"') })
  })

  it('turns an agency that will not answer into words, not a crash', async () => {
    const withSource = await withSources()
    setPlaceFetchDefaults({ fetchImpl: (async () => new Response('nope', { status: 503 })) as any, lookup: publicLookup as any })
    expect(await runFetchForPlace({ source: 'epa-superfund-npl', geoid: '13121' }, withSource)).toEqual({
      error: expect.stringContaining('refused'),
    })
  })
})

describe('the Ask loop with fetch_for_place (P5-57)', () => {
  beforeEach(() => {
    resetRateLimits()
    setPlaceFetchDefaults({ fetchImpl: (async () => jsonResponse(ARCGIS_GEOJSON)) as any, lookup: publicLookup as any })
  })
  afterEach(() => resetPlaceFetchDefaults())

  it('runs the fetch, cites the source entry, and returns the slice as a card', async () => {
    const withSource = await withSources()
    const { client } = fakeModelClient(
      placeToolTurn({ source: 'epa-superfund-npl', geoid: '13121' }),
      textTurn('Three NPL sites sit in Fulton County. [1]'),
    )
    const result = await askKb({ question: 'any Superfund sites in Fulton County?', client, index: withSource })
    expect(result.places).toHaveLength(1)
    expect(result.places[0]).toMatchObject({ slug: 'epa-superfund-npl', count: 3, place: 'Fulton County, GA' })
    expect(result.toolCalls).toBe(1)
    // The source we actually read is in the list whether or not it was cited.
    expect(result.sources.some(s => s.slug === 'epa-superfund-npl' && s.kind === 'source')).toBe(true)
  })

  it('allows one fetch per question and tells the model to answer with what it has', async () => {
    const withSource = await withSources()
    const { client } = fakeModelClient(
      placeToolTurn({ source: 'epa-superfund-npl', geoid: '13121' }, 'p1'),
      placeToolTurn({ source: 'epa-superfund-npl', geoid: '47157' }, 'p2'),
      textTurn('Three sites. [1]'),
    )
    const result = await askKb({ question: 'superfund near two counties?', client, index: withSource })
    expect(result.places).toHaveLength(1)
    expect(MAX_PLACE_FETCHES).toBe(1)
    expect(result.toolCalls).toBe(2) // the refused one still counted as a call
  })

  it('shows the model at most twenty rows of a slice', () => {
    expect(PLACE_SAMPLE_ROWS).toBe(20)
  })
})

// --- Place context (P5-58) ---------------------------------------------------

describe('askKb with placeContext (P5-58)', () => {
  const FINDINGS = [
    {
      slug: 'epa-superfund-npl',
      title: 'EPA Superfund NPL sites',
      href: '/library/epa-superfund-npl?place=g13121',
      text: 'US EPA — 3 results within 5 miles of 123 Peach St.',
    },
    {
      slug: 'county:13121',
      title: 'Fulton County, Georgia — county numbers',
      href: '/compare?counties=13121&layers=pct_Black',
      text: 'Percent Black: 44.5% (higher better)',
    },
  ]

  it('numbers the findings first, ahead of everything retrieval found', async () => {
    const { client, calls } = fakeModelClient(textTurn('Three sites are within five miles [1], in a county that is 44.5% Black [2].'))
    const result = await askKb({
      question: 'What are the environmental and land risks for 123 Peach St? Answer as a short report.',
      client,
      index,
      placeContext: FINDINGS,
    })
    const sent = userTextOf(calls[0])
    expect(sent).toContain('[1] EPA Superfund NPL sites (place)')
    expect(sent).toContain('[2] Fulton County, Georgia — county numbers (place)')
    expect(sent).toContain('3 results within 5 miles')
    // Citations resolve to the report's own sections, with the hrefs the page
    // uses for its anchors.
    expect(result.sources.slice(0, 2)).toEqual([
      expect.objectContaining({ n: 1, slug: 'epa-superfund-npl', href: '/library/epa-superfund-npl?place=g13121', cited: true }),
      expect.objectContaining({ n: 2, slug: 'county:13121', href: '/compare?counties=13121&layers=pct_Black', cited: true }),
    ])
  })

  it('turns the tool loop off: the report already ran every fetch', async () => {
    const { client, calls } = fakeModelClient(
      // A model that tried to query anyway would get a second round without
      // placeContext; with the tools withdrawn it never gets the chance.
      queryTurn({ slug: 'organizations' }),
      textTurn('Never reached.'),
    )
    await askKb({ question: 'risks?', client, index, placeContext: FINDINGS })
    expect(calls).toHaveLength(1)
    expect(calls[0].tools).toBeUndefined()
  })

  it('leaves the ordinary ask alone — tools are still offered without it', async () => {
    delete process.env.BRAVE_SEARCH_API_KEY
    const { client, calls } = fakeModelClient(textTurn('Year two moves to stewardship [1].'))
    await askKb({ question: 'what does the funding strategy say about year two?', client, index })
    // Four without a Brave key; the fifth is `web_search` (P16-6).
    expect(calls[0].tools).toHaveLength(4)
  })

  it('still counts what retrieval read, so the page can say so', async () => {
    const { client } = fakeModelClient(textTurn('Nothing much [1].'))
    const result = await askKb({ question: 'risks near the farm?', client, index, placeContext: FINDINGS })
    expect(result.counts).toBeDefined()
    expect(result.toolCalls).toBe(0)
  })
})

describe('placeChunk', () => {
  it('makes a finding look exactly like a retrieved excerpt, kind "place"', () => {
    const chunk = placeChunk({ slug: 'x', title: 'T', href: '/h', text: 'body' }, 0)
    expect(chunk).toMatchObject({ slug: 'x', kind: 'place', title: 'T', href: '/h', text: 'body', layerId: null })
    // Never scored: it was given, not retrieved.
    expect(chunk.tf.size).toBe(0)
    expect(chunk.titleTerms.size).toBe(0)
  })
})

// --- Looking at a link (P5-59) -----------------------------------------------

const { setInspectDefaults, resetInspectDefaults } = await import('./linkInspect.js')
const inspectFixtures = await import('../testutils/fixtures/inspect/index.js')

/** A turn that calls inspect_link. */
function inspectToolTurn(input: Record<string, unknown>, id = 'i1') {
  return toolTurn('inspect_link', input, id)
}

describe('askKb can look at a link (P5-59)', () => {
  afterEach(() => resetInspectDefaults())

  function fixtureNetwork(): void {
    setInspectDefaults({
      fetchImpl: (async (input: any) =>
        String(input).includes('returnCountOnly')
          ? inspectFixtures.jsonProbe({ count: 1337 })
          : inspectFixtures.jsonProbe(inspectFixtures.ARCGIS_LAYER)) as unknown as typeof fetch,
      lookup: inspectFixtures.publicLookup,
    })
  }

  it('hands the model the classification, the columns and the plan', async () => {
    fixtureNetwork()
    const outcome = await runInspectLink({
      url: 'https://services1.arcgis.com/ab/arcgis/rest/services/NPL_Sites/FeatureServer/0',
    })
    expect('text' in outcome).toBe(true)
    if (!('text' in outcome)) return
    expect(outcome.text).toContain('ArcGIS point layer')
    expect(outcome.text).toContain('STCOFIPS')
    expect(outcome.text).toContain('fetch-on-demand')
  })

  it('returns a readable error rather than throwing', async () => {
    expect(await runInspectLink({})).toEqual({ error: 'Give a public http(s) URL to look at.' })
    setInspectDefaults({ fetchImpl: (async () => { throw new Error('nope') }) as unknown as typeof fetch, lookup: inspectFixtures.publicLookup })
    const outcome = await runInspectLink({ url: 'https://gone.example/x.csv' })
    // An unreachable link is an ANSWER, not a tool failure.
    expect('text' in outcome).toBe(true)
  })

  it('allows one link per question and says so on the second', async () => {
    fixtureNetwork()
    const url = 'https://services1.arcgis.com/ab/arcgis/rest/services/NPL_Sites/FeatureServer/0'
    const { client } = fakeModelClient(
      inspectToolTurn({ url }, 'i1'),
      inspectToolTurn({ url }, 'i2'),
      textTurn('It is an ArcGIS point layer. [1]'),
    )
    // P16-25: the address is in the question, which is where a person asking
    // about a link puts it.
    const result = await askKb({ question: `what is this link? ${url}`, client, index: await withSources() })
    expect(MAX_LINK_INSPECTIONS).toBe(1)
    // Both calls counted; the second was refused rather than run.
    expect(result.toolCalls).toBe(2)
  })

  it('is offered to the model alongside the other tools', () => {
    expect(INSPECT_LINK_TOOL.name).toBe('inspect_link')
    expect(INSPECT_LINK_TOOL.description).toMatch(/creates nothing/i)
  })
})

// --- Search and fetch (P16-9) ------------------------------------------------

const { clearSearchCache } = await import('./webSearch.js')
const { wrapPageForModel } = await import('./webFetch.js')

/**
 * P16-9 — Ask reaches the web.
 *
 * The same two tools the conversation gets, under Ask's own discipline: one
 * question, two outside calls between them, and tools withdrawn on the last
 * round so a question always ends in prose. The network is injected — what
 * Brave and a page actually return is `webSearch.test.ts`'s and
 * `webFetch.test.ts`'s — so nothing here leaves the machine.
 */
describe('askKb can search and read the web (P16-9)', () => {
  const PAGE_URL = 'https://www.farmers.gov/heirs/relending'
  const PAGE_HTML =
    '<html><head><title>Heirs Property Relending Program</title></head><body><article>' +
    '<p>The program is open and the second round of lending began in March 2026.</p>' +
    '</article></body></html>'

  const RESULTS = [
    { title: 'Heirs Property Relending Program', url: PAGE_URL, snippet: 'Loans to resolve ownership.', source: 'farmers.gov' },
    { title: 'A news story', url: 'https://www.wkrg.com/a', snippet: 'Mobile County gets a share.', source: 'wkrg.com' },
  ]

  /** A backend that answers from this array and records what it was asked. */
  function fakeBackend(results = RESULTS) {
    const queries: string[] = []
    return {
      queries,
      backend: {
        async search(query: { query: string }) {
          queries.push(query.query)
          return results
        },
      },
    }
  }

  /** Every host public; literal IPs never reach it (webFetch.test.ts's). */
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }]

  function servesPage(html = PAGE_HTML): { fetcher: typeof fetch; urls: string[] } {
    const urls: string[] = []
    const fetcher = (async (input: string | URL | Request) => {
      urls.push(String(input))
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
    }) as unknown as typeof fetch
    return { fetcher, urls }
  }

  const web = () => ({ backend: fakeBackend().backend, page: { fetcher: servesPage().fetcher, lookup } })

  beforeEach(() => {
    clearSearchCache()
    process.env.BRAVE_SEARCH_API_KEY = 'test-key-not-real'
  })
  afterEach(() => {
    delete process.env.BRAVE_SEARCH_API_KEY
    clearSearchCache()
  })

  it('offers five tools, and withdraws them all on the last round', async () => {
    const { client, calls } = fakeModelClient(textTurn('The library does not cover that.'))
    await askKb({ question: 'what is the status of the relending programme?', client, index })
    // One builder, so the array the model is shown is the array the loop
    // dispatches on — five tools, named once.
    expect(askTools().map(t => t.name)).toEqual([
      'query_dataset',
      'fetch_for_place',
      'inspect_link',
      'web_search',
      'fetch_page',
    ])
    expect(calls[0].tools?.map(t => t.name)).toEqual(askTools().map(t => t.name))

    const looping = fakeModelClient(
      ...Array.from({ length: MAX_TOOL_ROUNDS }, (_, i) => toolTurn('web_search', { query: `anything ${i}` }, `s${i}`)),
    )
    await askKb({ question: 'what is the status?', client: looping.client, index, web: web() })
    expect(looping.calls).toHaveLength(MAX_TOOL_ROUNDS + 1)
    expect(looping.calls[MAX_TOOL_ROUNDS].tools).toBeUndefined()
  })

  it('has no web_search at all without a Brave key, and keeps fetch_page (P16-6)', async () => {
    delete process.env.BRAVE_SEARCH_API_KEY
    const { client, calls } = fakeModelClient(textTurn('The library does not cover that.'))
    await askKb({ question: 'what is the status of the relending programme?', client, index })
    // A capability the server cannot provide is ABSENT from the table rather
    // than described and then refused — the model spends a round and the
    // reader spends seconds on "not configured" otherwise.
    expect(calls[0].tools?.map(t => t.name)).toEqual([
      'query_dataset',
      'fetch_for_place',
      'inspect_link',
      'fetch_page',
    ])
    process.env.BRAVE_SEARCH_API_KEY = 'test-key-not-real'
    expect(askTools()).toHaveLength(5)
  })

  it('searches the web and hands the model the leads', async () => {
    const { queries, backend } = fakeBackend()
    const outcome = await runWebSearch({ query: 'heirs property relending program' }, { backend })
    expect('error' in outcome).toBe(false)
    if ('error' in outcome) return
    expect(queries).toEqual(['heirs property relending program'])
    expect(outcome.text).toContain('Heirs Property Relending Program')
    expect(outcome.text).toContain(PAGE_URL)
    // Leads, said as leads — the snippet is not a checked fact.
    expect(outcome.text).toMatch(/lead/i)
  })

  it('refuses a search it cannot run, as text the model can act on', async () => {
    expect(await runWebSearch({ query: 'ab' }, { backend: fakeBackend().backend })).toEqual({
      error: 'Give a search query of at least 3 characters.',
    })
    delete process.env.BRAVE_SEARCH_API_KEY
    expect(await runWebSearch({ query: 'heirs property' })).toEqual({
      error: 'Web search is not configured on this server.',
    })
  })

  it('reads a page between the delimiters the prompt names', async () => {
    const serving = servesPage()
    const outcome = await runFetchPage({ url: PAGE_URL }, { page: { fetcher: serving.fetcher, lookup } })
    expect('error' in outcome).toBe(false)
    if ('error' in outcome) return
    expect(outcome.text).toContain('--- page: ')
    expect(outcome.text).toContain('--- end of page ---')
    expect(outcome.text).toContain('second round of lending began in March 2026')
    expect(outcome.page).toMatchObject({ url: PAGE_URL, title: 'Heirs Property Relending Program' })
  })

  it('returns a page refusal as a sentence, never a throw', async () => {
    expect(await runFetchPage({})).toEqual({ error: 'Give a public http(s) URL to read.' })
    const outcome = await runFetchPage(
      { url: 'https://nope.example/x' },
      { page: { fetcher: (async () => new Response('', { status: 404 })) as unknown as typeof fetch, lookup } },
    )
    expect(outcome).toEqual({ error: 'Could not read that page — that page is not being served right now.' })
  })

  it('allows two outside calls per question, shared between the two tools', async () => {
    const searching = fakeBackend()
    const serving = servesPage()
    const { client } = fakeModelClient(
      toolTurn('web_search', { query: 'heirs property relending program' }, 's1'),
      toolTurn('fetch_page', { url: PAGE_URL }, 'f1'),
      toolTurn('fetch_page', { url: PAGE_URL }, 'f2'),
      textTurn('The second round began in March 2026 [1].'),
    )
    const result = await askKb({
      question: 'what is the status of the relending programme?',
      client,
      index,
      web: { backend: searching.backend, page: { fetcher: serving.fetcher, lookup } },
    })

    expect(MAX_WEB_CALLS).toBe(2)
    // One search and one read reached the outside world; the second read did
    // not, and the question still ended in prose.
    expect(searching.queries).toHaveLength(1)
    expect(serving.urls).toHaveLength(1)
    expect(result.toolCalls).toBe(3)
    expect(result.answer).toBe('The second round began in March 2026 [1].')
  })

  it('numbers a page it read and lists it as a web source when the answer cites it', async () => {
    const serving = servesPage()
    const calls: import('./modelClient.js').ModelRequest[] = []
    const client: import('./modelClient.js').ModelClient = {
      async complete(request) {
        calls.push({ ...request, messages: [...request.messages] })
        const results = toolResultsOf(request)
        if (!results.length) return toolTurn('fetch_page', { url: PAGE_URL }, 'f1')
        const bracket = /\[(\d{1,2})\]/.exec(results[0].content)
        return textTurn(`The second round began in March 2026 ${bracket?.[0] ?? '[?]'}.`)
      },
    }
    const result = await askKb({
      // P16-25: the model's first act here is a fetch, so the address has to
      // come from the question — a search result would do as well.
      question: `what is the status of the relending programme? ${PAGE_URL}`,
      client,
      index,
      web: { backend: fakeBackend().backend, page: { fetcher: serving.fetcher, lookup } },
    })

    const source = result.sources.find(s => s.kind === 'web')
    expect(source).toMatchObject({
      kind: 'web',
      title: 'Heirs Property Relending Program',
      url: PAGE_URL,
      href: PAGE_URL,
      cited: true,
    })
    expect(result.answer).toContain(`[${source!.n}]`)
  })

  it('refuses a tool it does not have, before saying anything about arguments', async () => {
    const { client, calls } = fakeModelClient(
      toolTurn('delete_everything', { slug: 'organizations' }, 'x1'),
      badArgumentsTurn('web_crawl', 'Unterminated string in JSON'),
      textTurn('I cannot do that [1].'),
    )
    await askKb({ question: 'delete the library', client, index })
    expect(toolResultsOf(calls[1])[0].content).toBe('Unknown tool "delete_everything".')
    // A name Ask does not have is that, whatever was wrong with its arguments.
    expect(toolResultsOf(calls[2])[0].content).toBe('Unknown tool "web_crawl".')
  })

  it('refuses a call whose arguments did not parse, before the shape is checked', async () => {
    const { client, calls } = fakeModelClient(
      badArgumentsTurn('query_dataset', 'Unterminated string in JSON at position 42'),
      textTurn('I could not run that [1].'),
    )
    const result = await askKb({ question: 'how many organizations are in Georgia?', client, index })

    const refusal = toolResultsOf(calls[1])[0]
    expect(refusal.isError).toBe(true)
    expect(refusal.content).toMatch(/Unterminated string in JSON at position 42/)
    // Nothing ran, so there is no query card to show.
    expect(result.queries).toHaveLength(0)
  })
})

/**
 * P16-25 — Ask reads only an address it was given.
 *
 * The same rule as the conversation's loop, in the loop that has three tools
 * instead of twenty: `fetch_page` and `inspect_link` may read an address the
 * question carried, an excerpt carried, or a tool result carried, and nothing
 * else. A remembered address is refused before anybody's server is reached,
 * so it costs neither a second nor one of the two outside calls.
 */
describe('a fetch only reads an address the question was given (P16-25)', () => {
  const PAGE_URL = 'https://www.farmers.gov/heirs/relending'
  const FROM_MEMORY = 'https://www.usda.gov/our-agency/about-usda/leadership'
  const PAGE_HTML =
    '<html><head><title>Heirs Property Relending Program</title></head><body><article>' +
    '<p>The second round of lending began in March 2026.</p></article></body></html>'

  const lookup = async () => [{ address: '93.184.216.34', family: 4 }]

  /** A page server recording every address that reached it. */
  function serving(): { fetcher: typeof fetch; urls: string[] } {
    const urls: string[] = []
    const fetcher = (async (input: string | URL | Request) => {
      urls.push(String(input))
      return new Response(PAGE_HTML, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
    }) as unknown as typeof fetch
    return { fetcher, urls }
  }

  /** A search backend whose one hit is the page above. */
  function backendFor(url = PAGE_URL) {
    return {
      async search() {
        return [{ title: 'Heirs Property Relending Program', url, snippet: 'Loans to resolve ownership.', source: 'farmers.gov' }]
      },
    }
  }

  beforeEach(() => {
    clearSearchCache()
    process.env.BRAVE_SEARCH_API_KEY = 'test-key-not-real'
  })
  afterEach(() => {
    delete process.env.BRAVE_SEARCH_API_KEY
    clearSearchCache()
  })

  it('names the two tools the rule covers', () => {
    expect([...GROUNDED_ADDRESS_TOOLS].sort()).toEqual(['fetch_page', 'inspect_link'])
  })

  it('keys an address scheme-insensitively, fragment dropped, trailing slash ignored', () => {
    expect(addressKey('https://x.org/')).toBe(addressKey('http://x.org#frag'))
    expect(addressKey('https://X.ORG/a/b/')).toBe(addressKey('http://x.org/a/b'))
    // A different page is a different key — the query string is part of it.
    expect(addressKey('https://x.org/a?id=2')).not.toBe(addressKey('https://x.org/a?id=3'))
    // Anything that is not an http(s) address has no key, so it can never
    // be in the set and can never pass the check.
    expect(addressKey('file:///etc/passwd')).toBeNull()
    expect(addressKey('farmers.gov')).toBeNull()
    expect(addressKey(undefined)).toBeNull()
  })

  it('finds an address in prose, in markdown and in JSON', () => {
    const given = new GivenAddresses()
    given.remember('See [the programme](https://www.farmers.gov/heirs/relending) and https://x.org/a, which is newer.')
    given.remember('{"url": "https://y.org/b"}')
    expect(given.has(PAGE_URL)).toBe(true)
    // The trailing comma and the closing paren are not part of an address.
    expect(given.has('https://x.org/a')).toBe(true)
    expect(given.has('https://y.org/b')).toBe(true)
    expect(given.has(FROM_MEMORY)).toBe(false)
    expect(given.size).toBe(3)
  })

  it('reads an address a search result carried', async () => {
    const page = serving()
    const { client } = fakeModelClient(
      toolTurn('web_search', { query: 'heirs property relending program' }, 's1'),
      toolTurn('fetch_page', { url: PAGE_URL }, 'f1'),
      textTurn('The second round began in March 2026 [1].'),
    )
    const result = await askKb({
      question: 'what is the status of the relending programme?',
      client,
      index,
      web: { backend: backendFor(), page: { fetcher: page.fetcher, lookup } },
    })
    expect(page.urls).toHaveLength(1)
    expect(result.answer).toBe('The second round began in March 2026 [1].')
  })

  it('refuses one that came from nowhere, with no fetch made', async () => {
    const page = serving()
    const { client, calls } = fakeModelClient(
      toolTurn('fetch_page', { url: FROM_MEMORY }, 'f1'),
      textTurn('I could not read that [1].'),
    )
    const result = await askKb({
      question: 'who is the Secretary of Agriculture?',
      client,
      index,
      web: { backend: backendFor(), page: { fetcher: page.fetcher, lookup } },
    })

    expect(page.urls).toEqual([])
    const refusal = toolResultsOf(calls[1])[0]
    expect(refusal.isError).toBe(true)
    expect(refusal.content).toBe(UNGROUNDED_ADDRESS_RESULT)
    expect(result.sources.some(s => s.kind === 'web')).toBe(false)
  })

  it('reads an address the person pasted into the question', async () => {
    const page = serving()
    const { client } = fakeModelClient(
      toolTurn('fetch_page', { url: PAGE_URL }, 'f1'),
      textTurn('It says the second round began in March 2026 [1].'),
    )
    await askKb({
      question: `read ${PAGE_URL} and tell me whether the programme is open`,
      client,
      index,
      web: { backend: backendFor(), page: { fetcher: page.fetcher, lookup } },
    })
    expect(page.urls).toHaveLength(1)
  })

  it('matches two spellings of one address', async () => {
    const page = serving()
    const { client } = fakeModelClient(
      toolTurn('fetch_page', { url: 'http://WWW.Farmers.gov/heirs/relending#the-programme' }, 'f1'),
      textTurn('It says the second round began in March 2026 [1].'),
    )
    await askKb({
      question: `is the programme open? ${PAGE_URL}/`,
      client,
      index,
      web: { backend: backendFor(), page: { fetcher: page.fetcher, lookup } },
    })
    expect(page.urls).toHaveLength(1)
  })

  it('spends neither of the two outside calls on a refusal', async () => {
    const page = serving()
    const searched = backendFor()
    const { client } = fakeModelClient(
      toolTurn('fetch_page', { url: FROM_MEMORY }, 'f1'),
      toolTurn('web_search', { query: 'heirs property relending program' }, 's1'),
      toolTurn('fetch_page', { url: PAGE_URL }, 'f2'),
      textTurn('The second round began in March 2026 [1].'),
    )
    const result = await askKb({
      question: 'what is the status of the relending programme?',
      client,
      index,
      web: { backend: searched, page: { fetcher: page.fetcher, lookup } },
    })

    // The refused fetch reached nobody and cost nothing: the search and the
    // read that followed it both ran, which is the whole budget.
    expect(page.urls).toHaveLength(1)
    expect(MAX_WEB_CALLS).toBe(2)
    expect(result.answer).toBe('The second round began in March 2026 [1].')
  })

  it('refuses an inspection of an address from nowhere too', async () => {
    const { client, calls } = fakeModelClient(
      toolTurn('inspect_link', { url: `${FROM_MEMORY}/data.csv` }, 'i1'),
      textTurn('I could not look at that [1].'),
    )
    await askKb({ question: 'is there a dataset of USDA leadership?', client, index })
    expect(toolResultsOf(calls[1])[0].content).toBe(UNGROUNDED_ADDRESS_RESULT)
  })
})
