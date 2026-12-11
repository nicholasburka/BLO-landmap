import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { z } from 'zod'
import { newDb } from 'pg-mem'
import type { Pool as PgPool } from 'pg'
import type { S3Client } from '@aws-sdk/client-s3'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

/**
 * P5-52: the MCP write tools, exercised directly.
 *
 * The wire (scope gate, audit rows, annotations) is covered in
 * routes/mcp.test.ts; this file is about what each tool DOES — the validators
 * it shares with the app's own forms, the caps, the conflict handling, and
 * the attribution that lands in the audit log.
 *
 * Real pg-mem, real FakeS3, real services: a note written here is a note the
 * catalog can find, not a mock's return value.
 */

process.env.SESSION_HMAC_SECRET = process.env.SESSION_HMAC_SECRET || 'test-secret-0123456789abcdef0123456789abcdef'

const { initLibraryDb, closeLibraryDb, libraryQuery } = await import('./libraryDb.js')
const { initLibraryBucket, closeLibraryBucket } = await import('./libraryBucket.js')
const { FakeS3 } = await import('../testutils/fakeS3.js')
const { reindexCatalog, getCatalogEntry, getWikiPage, getSavedView, upsertWikiPage } =
  await import('./libraryCatalog.js')
const { resetLinkFetchQueue, whenQueueIdle } = await import('./linkFetchQueue.js')
const { viaLabel, recentActivity } = await import('./libraryActivity.js')
const { McpToolError, PUBLIC_LAYERS } = await import('./mcpTools.js')
const {
  MCP_WRITE_TOOLS,
  CHAT_ONLY_WRITE_TOOLS,
  WRITE_BODY_MAX,
  WRITE_TITLE_MAX,
  WRITE_TAGS_MAX,
  WRITE_TAG_MAX,
  splitTags,
  appendHeading,
  appendedMarkdown,
  setAppendRaceHook,
} = await import('./mcpWriteTools.js')
const { getWorkingSet } = await import('./libraryWorkingSets.js')

const CTX = { user: { id: 1, username: 'maria', role: 'internal' as const }, via: 'ChatGPT' }

const tool = (name: string) => {
  const found = MCP_WRITE_TOOLS.find(t => t.name === name)
  if (!found) throw new Error(`no write tool named ${name}`)
  return found
}
/** Call a tool the way the endpoint does, minus the JSON-RPC round trip. */
const run = (name: string, args: unknown = {}, ctx = CTX) => tool(name).run(args as never, ctx)

/** The JSON Schema clients actually see, as a parser — so the caps can be
 *  asserted where they are enforced (the SDK validates before `run` is hit). */
const schema = (name: string) => z.object(tool(name).inputSchema)

let fake: InstanceType<typeof FakeS3>
let dataDir: string

function memPool(): PgPool {
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
  return new Pool() as unknown as PgPool
}

async function auditRows(action?: string) {
  // Entity audit rows are fire-and-forget; let them land.
  await new Promise(resolve => setTimeout(resolve, 30))
  const { rows } = await libraryQuery(
    action
      ? `SELECT actor, action, target, detail FROM library_audit WHERE action = $1 ORDER BY id`
      : `SELECT actor, action, target, detail FROM library_audit ORDER BY id`,
    action ? [action] : [],
  )
  return rows as { actor: string; action: string; target: string | null; detail: any }[]
}

beforeEach(async () => {
  expect(await initLibraryDb(memPool())).toBe(true)
  fake = new FakeS3()
  dataDir = mkdtempSync(join(tmpdir(), 'blo-mcp-write-test-'))
  await initLibraryBucket({ client: fake as unknown as S3Client, bucket: 'test-bucket', dataDir })
  resetLinkFetchQueue()
  setAppendRaceHook(null)

  fake.seed('library/wiki/land-loss.md', '# Land loss\n\nPartition sales are the mechanism most often named.\n')
  fake.seed('library/wiki/home.md', '# Home\n\nStart here.\n')
  fake.seed('library/datasets/orgs/data.csv', 'Name,HQ State,Tier\nAcme,GA,Tier 1\nBeta,TN,Tier 2\n')
  fake.seed(
    'library/datasets/orgs/meta.json',
    JSON.stringify({ title: 'Organizations', category: 'orgs', status: 'published', tags: [] }),
  )
  await reindexCatalog()
})

afterEach(async () => {
  setAppendRaceHook(null)
  await whenQueueIdle()
  resetLinkFetchQueue()
  await closeLibraryBucket()
  await closeLibraryDb()
  rmSync(dataDir, { recursive: true, force: true })
})

// --- create_note --------------------------------------------------------------

describe('create_note', () => {
  it('writes a note the catalog can find, with the UI form default status', async () => {
    const result = (await run('create_note', {
      title: 'Shelby follow-up',
      body: 'Call the assessor about the 2019 partition sales.',
      tags: [' shelby ', ''],
    })) as any
    expect(result).toMatchObject({ slug: 'shelby-follow-up', href: '/library/shelby-follow-up' })

    const entry = await getCatalogEntry('shelby-follow-up')
    expect(entry?.kind).toBe('note')
    expect(entry?.meta.body).toContain('partition sales')
    // No category given → 'ideas', which the note service opens as 'open'.
    expect(entry?.category).toBe('ideas')
    expect(entry?.status).toBe('open')
    // Blank tags are dropped, the rest trimmed — the form's own rule.
    expect(entry?.tags).toEqual(['shelby'])
  })

  it('files into a named category, which changes the status the same way the form does', async () => {
    const result = (await run('create_note', {
      title: 'Heirs property definitions',
      body: 'Working definitions used across the pages.',
      category: 'research',
    })) as any
    expect(result.status).toBe('needs-review')
    expect((await getCatalogEntry(result.slug))?.category).toBe('research')
  })

  it('refuses an empty title or body, and a title with nothing sluggable in it', async () => {
    await expect(run('create_note', { title: '   ', body: 'x' })).rejects.toThrow(/needs a title/i)
    await expect(run('create_note', { title: 'ok', body: '   ' })).rejects.toThrow(/at least a sentence/i)
    await expect(run('create_note', { title: '???', body: 'x' })).rejects.toThrow(/letters or numbers/i)
  })

  it('records library.note with the actor and the assistant it came through', async () => {
    await run('create_note', { title: 'Attribution check', body: 'A note.' })
    const rows = await auditRows('library.note')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ actor: 'maria', target: 'attribution-check' })
    expect(rows[0].detail.via).toBe('ChatGPT')
  })
})

// --- append_to_page -----------------------------------------------------------

describe('append_to_page', () => {
  it('adds a section under a heading and leaves everything above it alone', async () => {
    const result = (await run('append_to_page', {
      slug: 'land-loss',
      markdown: 'Tax sales are the second mechanism.',
      heading: 'Tax sales',
    })) as any
    expect(result).toMatchObject({ slug: 'land-loss', heading: 'Tax sales', href: '/wiki/land-loss' })
    expect(result.updatedAt).toBeTruthy()

    const page = await getWikiPage('land-loss')
    expect(page?.markdown).toContain('Partition sales are the mechanism most often named.')
    expect(page?.markdown).toContain('## Tax sales\n\nTax sales are the second mechanism.')
    // The title still comes from the first "# " line, so the page keeps its name.
    expect(page?.title).toBe('Land loss')
  })

  it('names the assistant in the heading when the caller gives none', async () => {
    await run('append_to_page', { slug: 'land-loss', markdown: 'Another paragraph.' })
    expect((await getWikiPage('land-loss'))?.markdown).toContain('## From ChatGPT')
  })

  it('refuses a page that does not exist, and points at the tool that would make one', async () => {
    await expect(run('append_to_page', { slug: 'nope', markdown: 'x' })).rejects.toThrow(/No wiki page.*create: true/s)
  })

  it('refuses the home page unless the caller says so out loud', async () => {
    await expect(run('append_to_page', { slug: 'home', markdown: 'x' })).rejects.toThrow(/front page/i)
    expect((await getWikiPage('home'))?.markdown).not.toContain('x')

    await run('append_to_page', { slug: 'home', markdown: 'Approved addition.', allowHome: true })
    expect((await getWikiPage('home'))?.markdown).toContain('Approved addition.')
  })

  it('retries once when somebody saves the page mid-append, and keeps both edits', async () => {
    let fired = false
    setAppendRaceHook(async () => {
      if (fired) return
      fired = true
      await upsertWikiPage('land-loss', '# Land loss\n\nSomeone else rewrote this while we composed.\n')
    })
    await run('append_to_page', { slug: 'land-loss', markdown: 'The assistant paragraph.', heading: 'Notes' })

    const page = await getWikiPage('land-loss')
    // The retry appended to the OTHER writer's text rather than over it.
    expect(page?.markdown).toContain('Someone else rewrote this while we composed.')
    expect(page?.markdown).toContain('## Notes\n\nThe assistant paragraph.')
    expect(page?.markdown).not.toContain('Partition sales are the mechanism most often named.')
  })

  it('gives up after a second collision rather than looping', async () => {
    let n = 0
    setAppendRaceHook(async () => {
      await upsertWikiPage('land-loss', `# Land loss\n\nEdit ${++n}.\n`)
    })
    await expect(run('append_to_page', { slug: 'land-loss', markdown: 'x' })).rejects.toThrow(/changed twice/i)
    expect(n).toBe(2)
    expect((await getWikiPage('land-loss'))?.markdown).not.toContain('x')
  })

  it('records wiki.update with the assistant it came through', async () => {
    await run('append_to_page', { slug: 'land-loss', markdown: 'A paragraph.' })
    const rows = await auditRows('wiki.update')
    expect(rows[0]).toMatchObject({ actor: 'maria', target: 'land-loss' })
    expect(rows[0].detail.via).toBe('ChatGPT')
    expect(rows[0].detail.heading).toBe('From ChatGPT')
  })
})

// --- update_page ---------------------------------------------------------------

describe('update_page', () => {
  it('replaces the page whole and hands back the new baseline', async () => {
    const before = await getCatalogEntry('land-loss')
    const result = (await run('update_page', {
      slug: 'land-loss',
      markdown: '# Land loss\n\nRewritten in one pass.\n',
      expectedUpdatedAt: before?.updatedAt,
    })) as any
    expect(result).toMatchObject({ slug: 'land-loss', title: 'Land loss', created: false })
    expect((await getWikiPage('land-loss'))?.markdown).toBe('# Land loss\n\nRewritten in one pass.')
    expect(result.updatedAt).toBeTruthy()
  })

  it('refuses a stale baseline instead of overwriting somebody', async () => {
    const stale = new Date(Date.now() - 60_000).toISOString()
    await expect(
      run('update_page', { slug: 'land-loss', markdown: '# Land loss\n\nMine.\n', expectedUpdatedAt: stale }),
    ).rejects.toThrow(/changed after you read it/i)
    // Nothing was written.
    expect((await getWikiPage('land-loss'))?.markdown).toContain('Partition sales')
  })

  it('refuses a baseline that is not a timestamp at all', async () => {
    await expect(
      run('update_page', { slug: 'land-loss', markdown: '# x\n\ny\n', expectedUpdatedAt: 'yesterday' }),
    ).rejects.toThrow(/ISO timestamp/i)
  })

  it('creates a missing page only when asked, and audits the creation as such', async () => {
    await expect(run('update_page', { slug: 'new-page', markdown: '# New page\n\nBody.\n' })).rejects.toThrow(
      /create: true/,
    )
    expect(await getWikiPage('new-page')).toBeNull()

    const created = (await run('update_page', {
      slug: 'new-page',
      markdown: '# New page\n\nBody.\n',
      create: true,
    })) as any
    expect(created.created).toBe(true)
    expect((await getWikiPage('new-page'))?.title).toBe('New page')
    const rows = await auditRows('wiki.create')
    expect(rows[0]).toMatchObject({ target: 'new-page' })
    expect(rows[0].detail.via).toBe('ChatGPT')
  })

  it('refuses a slug that is not a slug, and the home page without permission', async () => {
    await expect(run('update_page', { slug: 'Not A Slug', markdown: '# x\n\ny\n' })).rejects.toThrow(/lowercase/i)
    await expect(run('update_page', { slug: 'home', markdown: '# Home\n\nMine now.\n' })).rejects.toThrow(/front page/i)
    expect((await getWikiPage('home'))?.markdown).toContain('Start here.')
  })

  it('refuses a slug held by something that is not a page', async () => {
    await expect(run('update_page', { slug: 'orgs', markdown: '# Orgs\n\nx\n', create: true })).rejects.toThrow(
      /not a wiki page/i,
    )
  })
})

// --- drop_link -------------------------------------------------------------------

describe('drop_link', () => {
  it('files a link into the incoming queue and queues the fetch', async () => {
    const result = (await run('drop_link', {
      url: 'https://data.census.gov/table/ACSDT5Y2022.B25003',
      note: 'Tenure by county.',
    })) as any
    expect(result).toMatchObject({ kind: 'incoming', status: 'needs-cataloging', fetch: 'queued' })
    expect(result.href).toBe(`/library/${result.slug}`)

    const entry = await getCatalogEntry(result.slug)
    expect(entry?.meta.url).toBe('https://data.census.gov/table/ACSDT5Y2022.B25003')
    expect(entry?.meta.note).toBe('Tenure by county.')
    expect(entry?.meta.linkedBy).toBe('maria')
    // A title makes it a filed drop rather than a quick one — same rule as the form.
    const titled = (await run('drop_link', { url: 'https://example.org/data', title: 'Example data' })) as any
    expect(titled.status).toBe('needs-review')
    expect(titled.title).toBe('Example data')
  })

  it('refuses anything that is not a public http(s) link', async () => {
    for (const url of ['javascript:alert(1)', 'http://127.0.0.1/admin', 'http://user:pw@example.org/', 'not a url']) {
      await expect(run('drop_link', { url }), url).rejects.toThrow(/public http\(s\) URL/i)
    }
  })

  it('records a data source from a source block, and never downloads it', async () => {
    const result = (await run('drop_link', {
      url: 'https://echo.epa.gov/tools/web-services',
      title: 'ECHO facility search',
      isSource: { provider: 'EPA', geography: 'point', access: [{ type: 'rest', url: 'https://echo.epa.gov/api' }] },
    })) as any
    expect(result).toMatchObject({ kind: 'source', fetch: 'skipped' })
    const entry = await getCatalogEntry(result.slug)
    expect((entry?.meta.source as any).provider).toBe('EPA')
    expect(entry?.meta.fetch).toBeUndefined()
  })

  it('refuses a source block with no provider — the one field we cannot guess', async () => {
    await expect(run('drop_link', { url: 'https://example.org/x', isSource: { geography: 'county' } })).rejects.toThrow(
      /needs a provider/i,
    )
  })

  it('records library.link with the assistant it came through', async () => {
    const result = (await run('drop_link', { url: 'https://example.org/data.csv' })) as any
    const rows = await auditRows('library.link')
    expect(rows[0]).toMatchObject({ actor: 'maria', target: result.slug })
    expect(rows[0].detail.via).toBe('ChatGPT')
  })
})

// --- save_view --------------------------------------------------------------------

describe('save_view (map)', () => {
  const layerId = PUBLIC_LAYERS[0].id

  it('saves a map view against the real layer registry and links to the map', async () => {
    const result = (await run('save_view', {
      name: 'Delta counties',
      type: 'map',
      state: { layers: [{ layerId, weight: 2 }], regionStates: ['tn', 'MS'], limit: 25 },
    })) as any
    expect(result).toMatchObject({ slug: 'delta-counties', type: 'map', href: '/?view=delta-counties' })

    const view = await getSavedView('delta-counties')
    expect(view?.type).toBe('map')
    expect(view?.state.layers).toEqual([{ layerId, weight: 2 }])
    // Codes are normalised so a view saved from a chat matches one saved from the map.
    expect(view?.state.regionStates).toEqual(['TN', 'MS'])
    expect(view?.state.limit).toBe(25)
    expect(view?.savedBy).toBe('maria')
    // An assistant has no screen, so there is no snapshot to store.
    expect(view?.results).toEqual([])
  })

  it('refuses a layer id, weight, filter or region the map could not use', async () => {
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ layers: [] }, /at least one layer/i],
      [{ layers: [{ layerId: 'made_up', weight: 1 }] }, /unknown layer/i],
      [{ layers: [{ layerId, weight: 0 }] }, /positive number/i],
      [{ layers: [{ layerId, weight: 1 }], filters: [{ layerId: 'nope', operator: 'greater_than', value: 1 }] }, /unknown layer in a filter/i],
      [{ layers: [{ layerId, weight: 1 }], filters: [{ layerId, operator: 'roughly', value: 1 }] }, /filter operator/i],
      [{ layers: [{ layerId, weight: 1 }], filters: [{ layerId, operator: 'between', value: 1 }] }, /numeric max/i],
      [{ layers: [{ layerId, weight: 1 }], regionStates: ['Tennessee'] }, /two-letter state code/i],
    ]
    for (const [state, message] of bad) {
      await expect(run('save_view', { name: 'x', type: 'map', state }), JSON.stringify(state)).rejects.toThrow(message)
    }
  })

  it('carries the contamination overlays a view opens with (P5-78)', async () => {
    await run('save_view', {
      name: 'Superfund shortlist',
      type: 'map',
      state: { layers: [{ layerId, weight: 1 }], siteLayers: ['superfund_sites', 'superfund_sites'] },
    })
    const view = await getSavedView('superfund-shortlist')
    expect(view?.state.siteLayers).toEqual(['superfund_sites'])
  })

  it('refuses a site layer that is not one of the five, rather than dropping it silently', async () => {
    await expect(
      run('save_view', {
        name: 'x',
        type: 'map',
        state: { layers: [{ layerId, weight: 1 }], siteLayers: ['lead_pipes'] },
      }),
    ).rejects.toThrow(/unknown site layer/i)
  })

  it('records view.create with the assistant it came through', async () => {
    await run('save_view', { name: 'Audited view', type: 'map', state: { layers: [{ layerId, weight: 1 }] } })
    const rows = await auditRows('view.create')
    expect(rows[0]).toMatchObject({ actor: 'maria', target: 'audited-view' })
    expect(rows[0].detail).toMatchObject({ type: 'map', resultCount: 0, via: 'ChatGPT' })
  })
})

describe('save_view (table)', () => {
  it('reuses the views route validator, so a saved query is checked against the real columns', async () => {
    const result = (await run('save_view', {
      name: 'Georgia orgs',
      type: 'table',
      state: { dataset: 'orgs', filters: [{ column: 'HQ State', op: 'eq', value: 'GA' }], summary: { groupBy: 'Tier' } },
    })) as any
    expect(result).toMatchObject({ slug: 'georgia-orgs', type: 'table', href: '/views/georgia-orgs' })

    const view = await getSavedView('georgia-orgs')
    expect(view?.type).toBe('table')
    // parseTableState stamps the dataset title and normalises the filters.
    expect(view?.state.datasetTitle).toBe('Organizations')
    expect(view?.state.filters).toEqual([{ column: 'HQ State', op: 'eq', value: 'GA' }])
    expect(view?.state.summary).toEqual({ groupBy: 'Tier' })
  })

  it("passes the route validator's refusals straight through", async () => {
    await expect(run('save_view', { name: 'x', type: 'table', state: {} })).rejects.toThrow(/needs a dataset/i)
    await expect(
      run('save_view', { name: 'x', type: 'table', state: { dataset: 'orgs', sort: 'Nope' } }),
    ).rejects.toThrow(/unknown column/i)
    await expect(run('save_view', { name: 'x', type: 'table', state: { dataset: 'ghost' } })).rejects.toThrow(
      /not found/i,
    )
  })

  it('refuses a name with nothing sluggable in it', async () => {
    await expect(run('save_view', { name: '   ', type: 'map', state: {} })).rejects.toThrow(/needs a name/i)
  })
})

// --- Caps, shapes and posture --------------------------------------------------------

describe('the write tool table', () => {
  it('caps bodies, titles and tags in the schema clients are validated against', () => {
    const note = schema('create_note')
    expect(note.safeParse({ title: 'x', body: 'a'.repeat(WRITE_BODY_MAX + 1) }).success).toBe(false)
    expect(note.safeParse({ title: 'x'.repeat(WRITE_TITLE_MAX + 1), body: 'y' }).success).toBe(false)
    expect(note.safeParse({ title: 'x', body: 'y', tags: Array(WRITE_TAGS_MAX + 1).fill('t') }).success).toBe(false)
    expect(note.safeParse({ title: 'x', body: 'y', tags: ['a', 'b'] }).success).toBe(true)

    // P16-27: and a comma-separated STRING is a tag list too — 17 of the
    // 2026-11-28 run's 168 attempts lost their note to this one refusal.
    expect(note.safeParse({ title: 'x', body: 'y', tags: 'land, title, heirs' })).toMatchObject({
      success: true,
      data: { tags: ['land', 'title', 'heirs'] },
    })

    for (const name of ['append_to_page', 'update_page']) {
      expect(
        schema(name).safeParse({ slug: 'land-loss', markdown: 'm'.repeat(WRITE_BODY_MAX + 1) }).success,
        name,
      ).toBe(false)
    }
    // A source block must name its provider before it ever reaches the parser.
    expect(schema('drop_link').safeParse({ url: 'https://a.example', isSource: {} }).success).toBe(false)
    expect(schema('drop_link').safeParse({ url: 'https://a.example', isSource: { provider: 'EPA' } }).success).toBe(true)
    // save_view only accepts the two types that exist.
    expect(schema('save_view').safeParse({ name: 'n', type: 'compare', state: {} }).success).toBe(false)
  })

  it('is exactly the thirteen tools, all marked as writes, none of them deletes', () => {
    expect(MCP_WRITE_TOOLS.map(t => t.name).sort()).toEqual(
      // P7-5's `measure_proximity` was the sixth and the first write that is
      // an ANALYSIS rather than a filing — the spec's own reason for the
      // analysis being server-side is that chat has to be able to ask for it.
      // P7-8's `build_index` is the seventh and the second analysis, which is
      // §F.5's "Build an index" card reaching chat as well as the page.
      // P10-5's `rename_column` is the eighth. It edits a header and nothing
      // else — no recompute, no id change — so it sits inside the no-delete
      // rule below rather than against it. Its sibling `remove_column` does
      // NOT: it is in `CHAT_ONLY_WRITE_TOOLS`, because MCP never deletes.
      // P14-6's `create_working_set` and `set_working_set_datasets` are the
      // ninth and tenth, and they go to MCP rather than staying chat-only:
      // making a set deletes nothing, and changing what one HOLDS deletes
      // nothing from the library either — it changes which of it the set
      // names. Without them "build a set and index it" died at step one,
      // because every analysis write takes a set that already exists.
      // DP-A8's `add_working_set_datasets` and `remove_working_set_datasets`
      // are the eleventh and twelfth, and DP-B8's `publish_working_set` the
      // thirteenth. The three of them are the walkthrough's "add drinking
      // water to the infrastructure set", which came out of the only tool
      // there was as *Change "energy" to hold 1 datasets* — a replace, with
      // the other six silently gone.
      [
        'add_working_set_datasets',
        'append_to_page',
        'build_index',
        'create_note',
        'create_working_set',
        'drop_link',
        'measure_proximity',
        'publish_working_set',
        'remove_working_set_datasets',
        'rename_column',
        'save_view',
        'set_working_set_datasets',
        'update_page',
      ].sort(),
    )
    for (const t of MCP_WRITE_TOOLS) {
      expect(t.write, t.name).toBe(true)
      expect(t.description.length, t.name).toBeGreaterThan(40)
      expect(t.name, 'no delete tool exists').not.toMatch(/delete|purge|unpublish|archive/)
      // `remove_working_set_datasets` is the ONE `remove` allowed here, and
      // the exception is about what the word means rather than the word. It
      // removes a dataset from a SET's member list; the dataset stays in the
      // library, stays in every other set that names it, and its files are
      // untouched. `set_working_set_datasets` could already drop a member —
      // this one just does it without replacing the rest. The guarantee
      // `docs/MCP.md` makes is that MCP never deletes library CONTENT, and
      // `remove_column`, which does, is still chat-only below.
      if (t.name !== 'remove_working_set_datasets') {
        expect(t.name, 'no delete tool exists').not.toMatch(/remove/)
      }
    }
    // Only a whole-page replace is idempotent; the rest add a thing per call.
    // Replacing a list with the same list leaves the same set, so
    // `set_working_set_datasets` joins the whole-page replace — and so do
    // DP-A8's add and remove, which is the whole point of them: "add drinking
    // water" said twice means the same thing both times.
    expect(MCP_WRITE_TOOLS.filter(t => t.idempotent).map(t => t.name).sort()).toEqual([
      'add_working_set_datasets',
      'remove_working_set_datasets',
      'set_working_set_datasets',
      'update_page',
    ])
  })

  it('tells a model what a served result is, and to relay the caveat (P7-6)', async () => {
    // The description is the model's only instruction, so the two things it
    // must not get wrong are said in it: asking twice costs nothing, and a
    // number whose input has moved is never quoted bare.
    const description = MCP_WRITE_TOOLS.find(t => t.name === 'measure_proximity')!.description
    expect(description).toContain('"served": "stored"')
    expect(description).toContain('staleNote')
    expect(description).toMatch(/computes nothing/i)
  })

  it('tells a model that an index needs its directions stated, not guessed (P7-8)', async () => {
    const tool = MCP_WRITE_TOOLS.find(t => t.name === 'build_index')!
    // The one thing a model must not do here is default a direction: an index
    // whose directions were guessed is a confident wrong number, not an error.
    expect((tool.inputSchema as any).layers).toBeDefined()
    expect(tool.description).toContain('"served": "stored"')
    expect(tool.description).toContain('staleNote')
    expect(tool.description).toMatch(/weights are RELATIVE/)
    expect(tool.description).toMatch(/must be a COUNTY layer/)
    expect(tool.description).toMatch(/refuses for size, the sentence names a local batch pass/)
  })

  it('turns an expected refusal into an McpToolError, which is what crosses the wire', async () => {
    await expect(run('append_to_page', { slug: 'ghost', markdown: 'x' })).rejects.toBeInstanceOf(McpToolError)
  })
})

describe('appended markdown', () => {
  it('separates the new section without growing a gap on repeated appends', () => {
    expect(appendedMarkdown('# Page\n\nBody.\n\n\n', 'Notes', '  New text.  ')).toBe(
      '# Page\n\nBody.\n\n## Notes\n\nNew text.\n',
    )
  })

  it('falls back to naming the assistant', () => {
    expect(appendHeading('  Tax sales ', 'ChatGPT')).toBe('Tax sales')
    expect(appendHeading(undefined, 'ChatGPT')).toBe('From ChatGPT')
    expect(appendHeading('   ', 'Claude Desktop — laptop')).toBe('From Claude Desktop — laptop')
  })
})

// --- Attribution on the activity feed -------------------------------------------------

describe('the activity feed', () => {
  it('says which assistant a write came through, and stays unchanged for browser work', async () => {
    await run('create_note', { title: 'From the assistant', body: 'Body.' })
    // A note written in the browser records no `via`.
    const { createNoteEntry } = await import('./libraryCatalog.js')
    const { writeAudit } = await import('./libraryDb.js')
    const made = await createNoteEntry({
      title: 'From the browser',
      body: 'Body.',
      category: 'ideas',
      tags: [],
      createdBy: 'maria',
      createdById: 1,
    })
    await writeAudit({ userId: 1, actor: 'maria', action: 'library.note', target: 'from-the-browser', detail: {} })
    expect(made.error).toBeUndefined()

    await new Promise(resolve => setTimeout(resolve, 30))
    const rows = await recentActivity(10)
    const verbs = Object.fromEntries(rows.map(r => [r.target?.slug, r.verb]))
    expect(verbs['from-the-assistant']).toBe('wrote the note via ChatGPT')
    expect(verbs['from-the-browser']).toBe('wrote the note')
  })

  it('keeps a token name from rewriting the rest of the line', () => {
    expect(viaLabel({ via: 'ChatGPT' })).toBe('ChatGPT')
    expect(viaLabel({})).toBeNull()
    expect(viaLabel({ via: '   ' })).toBeNull()
    expect(viaLabel({ via: 42 })).toBeNull()
    // Newlines and bidi overrides come out; a long name is clipped.
    expect(viaLabel({ via: 'Chat\nGPT‮' })).toBe('ChatGPT')
    expect(viaLabel({ via: 'x'.repeat(100) })).toHaveLength(61)
  })
})

/** P5-59: the plan is an admin decision, on every surface. */
describe('drop_link and the ingest plan', () => {
  const ADMIN = { user: { id: 2, username: 'nick', role: 'admin' as const }, via: 'ChatGPT' }

  it('records a plan the admin gave', async () => {
    const result = (await run(
      'drop_link',
      { url: 'https://hazards.fema.gov/downloads/nri.csv', plan: 'replicate', planMode: 'manual' },
      ADMIN as never,
    )) as any
    expect(result.plan).toBe('replicate')
    const entry = await getCatalogEntry(result.slug)
    expect(entry!.meta.ingest).toMatchObject({ plan: 'replicate', mode: 'manual', decidedBy: 'nick' })
  })

  it('ignores a researcher\u2019s plan and says so, rather than obeying or failing', async () => {
    const result = (await run('drop_link', { url: 'https://hazards.fema.gov/downloads/nri.csv', plan: 'replicate' })) as any
    expect(result.plan).toBeUndefined()
    expect(result.planIgnored).toMatch(/only an admin/i)
    const entry = await getCatalogEntry(result.slug)
    expect(entry!.meta.ingest).toBeUndefined()
  })

  it('a drop with no plan gets none, which is the state the queue lists', async () => {
    const result = (await run('drop_link', { url: 'https://hazards.fema.gov/downloads/nri.csv' })) as any
    expect(result.plan).toBeUndefined()
    expect(result.planIgnored).toBeUndefined()
  })
})

/**
 * P10-5 over the tool surface. The routes are covered in
 * routes/workingSets.test.ts; what matters here is that both chats can reach
 * them and that a wrong name is refused with something a model can act on.
 */
describe('rename_column and remove_column (P10-5)', () => {
  it('puts the RENAME on MCP and keeps the DELETE off it', () => {
    // The divergence is deliberate and is the one place phase 10's parity
    // rule does not hold. MCP has a stated guarantee that it never deletes
    // (docs/MCP.md) because its token is handed to third-party assistants;
    // the in-app chat is first-party, session-authed, and confirms.
    expect(MCP_WRITE_TOOLS.map(t => t.name)).toContain('rename_column')
    expect(MCP_WRITE_TOOLS.map(t => t.name)).not.toContain('remove_column')
    expect(CHAT_ONLY_WRITE_TOOLS.map(t => t.name)).toEqual(['remove_column'])
    for (const t of CHAT_ONLY_WRITE_TOOLS) expect(t.write, t.name).toBe(true)
  })

  it('validates a rename before the handler is reached', () => {
    expect(schema('rename_column').safeParse({ workingSet: 'a', column: 'b', name: 'New name' }).success).toBe(true)
    expect(schema('rename_column').safeParse({ workingSet: 'a', column: 'b', name: '' }).success).toBe(false)
  })

  it('refuses a set that does not exist, by name', async () => {
    await expect(run('rename_column', { workingSet: 'nope', column: 'x', name: 'y' })).rejects.toThrow(/nope/)
  })
})

/**
 * P14-6 — a working set can be made, and changed.
 *
 * The gap was not only chat's: `PUT /api/working-sets/:slug` has been
 * implemented the whole time and `updateWorkingSet` had no caller in any
 * view, so adding a dataset to a set was impossible from the product. And
 * every analysis write — build_index, measure_proximity — takes a set that
 * already exists, so "build me a set for the Delta and index it" died at
 * step one.
 */
describe('making and changing a working set (P14-6)', () => {
  it('makes one, and hands back where it lives', async () => {
    const made: any = await run('create_working_set', {
      name: 'Delta counties',
      purpose: 'Land loss in the Mississippi Delta.',
      datasets: ['organizations', 'heirs-property-research'],
    })
    expect(made.slug).toBe('delta-counties')
    expect(made.href).toBe('/sets/delta-counties')

    const set = await getWorkingSet('delta-counties')
    expect(set?.datasets).toEqual(['organizations', 'heirs-property-research'])
    expect(set?.purpose).toContain('Mississippi Delta')
  })

  it('never overwrites a set that is already there', async () => {
    const first: any = await run('create_working_set', { name: 'Delta counties', datasets: ['organizations'] })
    const second: any = await run('create_working_set', { name: 'Delta counties', datasets: [] })
    expect(second.slug).not.toBe(first.slug)
    // Two people naming a set the same thing get two sets.
    expect(second.slug).toMatch(/^delta-counties-\d$/)
    expect((await getWorkingSet(first.slug))?.datasets).toEqual(['organizations'])
  })

  it('refuses a name with nothing in it', async () => {
    await expect(run('create_working_set', { name: '—' })).rejects.toThrow(/letters or numbers/)
  })

  it('replaces what a set holds, and says what moved', async () => {
    await run('create_working_set', { name: 'Delta counties', datasets: ['organizations', 'flood-claims'] })
    const changed: any = await run('set_working_set_datasets', {
      workingSet: 'delta-counties',
      datasets: ['organizations', 'heirs-property-research'],
    })
    expect(changed.added).toEqual(['heirs-property-research'])
    expect(changed.removed).toEqual(['flood-claims'])
    expect((await getWorkingSet('delta-counties'))?.datasets).toEqual([
      'organizations',
      'heirs-property-research',
    ])
  })

  it('is a 404 for a set that is not there', async () => {
    await expect(
      run('set_working_set_datasets', { workingSet: 'not-a-set', datasets: [] }),
    ).rejects.toThrow(/No working set/)
  })

  it('leaves the derived columns alone', async () => {
    // P7-6 keys a stored result on its inputs: an eleventh dataset must not
    // throw away an index somebody is already quoting.
    await run('create_working_set', { name: 'Delta counties', datasets: ['organizations'] })
    const before = await getWorkingSet('delta-counties')
    await run('set_working_set_datasets', { workingSet: 'delta-counties', datasets: ['organizations', 'flood-claims'] })
    const after = await getWorkingSet('delta-counties')
    expect(after?.derived).toEqual(before?.derived)
  })
})

/**
 * CH-3 — a working set adopts its datasets' layers.
 *
 * The set the transcript made named four datasets and held ZERO layers, so
 * `build_index` had nothing to run on and the map showed nothing. Real
 * datasets with real layer blocks here, through a real reindex: adoption has
 * to agree with `listInternalLayers` or it would hand `build_index` an id the
 * layer service does not serve.
 */
describe('a working set adopts a dataset’s layer (CH-3)', () => {
  /** Two drawable datasets and one that draws nothing — the three cases
   *  adoption has to tell apart. */
  async function seedDrawableDatasets(): Promise<void> {
    fake.seed('library/datasets/broadband-county/broadband.csv', 'GEOID,pct\n47157,88.2\n01001,71.0\n')
    fake.seed(
      'library/datasets/broadband-county/meta.json',
      JSON.stringify({
        title: 'Broadband availability',
        category: 'infrastructure',
        status: 'published',
        tags: [],
        layer: { geometry: 'county', geoKey: 'GEOID', valueKey: 'pct', name: 'Fixed broadband at 100/20' },
      }),
    )
    fake.seed('library/datasets/hospitals/hospitals.csv', 'NAME,lat,lng\nBaptist,35.1,-90.0\n')
    fake.seed(
      'library/datasets/hospitals/meta.json',
      JSON.stringify({
        title: 'Hospitals (HIFLD)',
        category: 'health',
        status: 'published',
        tags: [],
        layer: { geometry: 'point', latKey: 'lat', lngKey: 'lng', labelKey: 'NAME', name: 'Hospitals (HIFLD)' },
      }),
    )
    await reindexCatalog()
  }

  beforeEach(seedDrawableDatasets)

  it('brings in a layer for every dataset that draws, and says which', async () => {
    const made: any = await run('create_working_set', {
      name: 'Infrastructure',
      datasets: ['broadband-county', 'hospitals', 'orgs'],
    })
    // `orgs` has no layer block, so nothing is invented for it.
    expect(made.adoptedLayers).toEqual(['internal-broadband-county', 'internal-hospitals'])
    expect((await getWorkingSet(made.slug))?.layers).toEqual([
      'internal-broadband-county',
      'internal-hospitals',
    ])
  })

  it('adopts nothing when the caller decided the layers itself', async () => {
    const made: any = await run('create_working_set', {
      name: 'Infrastructure',
      datasets: ['broadband-county', 'hospitals'],
      layers: ['pct_Black'],
    })
    expect(made.adoptedLayers).toEqual([])
    expect((await getWorkingSet(made.slug))?.layers).toEqual(['pct_Black'])
  })

  it('takes a layer in with a dataset that is added', async () => {
    const made: any = await run('create_working_set', { name: 'Infrastructure', datasets: ['broadband-county'] })
    const changed: any = await run('set_working_set_datasets', {
      workingSet: made.slug,
      datasets: ['broadband-county', 'hospitals'],
    })
    expect(changed.adoptedLayers).toEqual(['internal-hospitals'])
    expect(changed.removedLayers).toEqual([])
    expect(changed.layers).toEqual(['internal-broadband-county', 'internal-hospitals'])
  })

  it('lets a layer go out with the dataset it came in with', async () => {
    const made: any = await run('create_working_set', {
      name: 'Infrastructure',
      datasets: ['broadband-county', 'hospitals'],
    })
    const changed: any = await run('set_working_set_datasets', {
      workingSet: made.slug,
      datasets: ['broadband-county'],
    })
    expect(changed.removedLayers).toEqual(['internal-hospitals'])
    expect(changed.adoptedLayers).toEqual([])
    expect((await getWorkingSet(made.slug))?.layers).toEqual(['internal-broadband-county'])
  })

  it('never removes a layer the caller added by hand', async () => {
    // The honest rule: `internal-<slug>` leaves only when `<slug>` just left
    // the datasets. `pct_Black` and a held layer whose dataset was never a
    // member are both somebody's choice, and neither is traceable to a
    // dataset that departed.
    const made: any = await run('create_working_set', {
      name: 'Infrastructure',
      datasets: ['broadband-county'],
      layers: ['pct_Black', 'internal-hospitals'],
    })
    const changed: any = await run('set_working_set_datasets', {
      workingSet: made.slug,
      datasets: ['orgs'],
    })
    expect(changed.removedLayers).toEqual([])
    expect(changed.layers).toEqual(['pct_Black', 'internal-hospitals'])
  })

  it('adopts a dataset’s own layer and never its measures', async () => {
    fake.seed(
      'library/datasets/broadband-county/meta.json',
      JSON.stringify({
        title: 'Broadband availability',
        category: 'infrastructure',
        status: 'published',
        tags: [],
        layer: {
          geometry: 'county',
          geoKey: 'GEOID',
          valueKey: 'pct',
          name: 'Fixed broadband at 100/20',
          measures: [{ valueKey: 'pct', name: 'Same column, as a measure' }],
        },
      }),
    )
    await reindexCatalog()
    const made: any = await run('create_working_set', { name: 'Infrastructure', datasets: ['broadband-county'] })
    // The measure is reachable through list_layers and build_index takes it;
    // a set that silently grew a second layer per column would be a layer
    // list nobody chose.
    expect(made.adoptedLayers).toEqual(['internal-broadband-county'])
  })

  it('records what it adopted on the audit row', async () => {
    const made: any = await run('create_working_set', { name: 'Infrastructure', datasets: ['broadband-county'] })
    const rows = await auditRows('workingset.create')
    expect(rows.at(-1)?.target).toBe(made.slug)
    expect(rows.at(-1)?.detail.adoptedLayers).toEqual(['internal-broadband-county'])
  })

  it('says so in both tool descriptions', () => {
    expect(tool('create_working_set').description).toMatch(/adoptedLayers/)
    expect(tool('create_working_set').description).toMatch(/LEAVE "layers" OUT/)
    expect(tool('set_working_set_datasets').description).toMatch(/removedLayers/)
  })
})

/**
 * DP-A8 — add and remove, beside the replace.
 *
 * The live walkthrough: "add drinking water to the infrastructure set" came
 * out as a REPLACE, because the replace was the only tool there was — the set
 * went from seven datasets to one and the card said *Change "energy" to hold
 * 1 datasets*. These two are the tools that sentence should have used.
 */
describe('adding and removing a working set’s datasets (DP-A8)', () => {
  async function infrastructure() {
    const made: any = await run('create_working_set', {
      name: 'Infrastructure access',
      datasets: ['organizations', 'orgs'],
      layers: [],
    })
    return made.slug as string
  }

  it('adds, keeping everything the set already held', async () => {
    const slug = await infrastructure()
    const res: any = await run('add_working_set_datasets', {
      workingSet: slug,
      datasets: ['heirs-property-research'],
    })
    expect(res.added).toEqual(['heirs-property-research'])
    expect(res.removed).toEqual([])
    expect(res.datasets).toEqual(['organizations', 'orgs', 'heirs-property-research'])
    // `keeps` is the number the proposal card reads: what survives the change.
    expect(res.keeps).toBe(2)
    expect(res.was).toBe(2)
    expect(res.now).toBe(3)
  })

  it('removes, keeping everything else', async () => {
    const slug = await infrastructure()
    const res: any = await run('remove_working_set_datasets', { workingSet: slug, datasets: ['orgs'] })
    expect(res.removed).toEqual(['orgs'])
    expect(res.added).toEqual([])
    expect(res.datasets).toEqual(['organizations'])
    expect(res.keeps).toBe(1)
  })

  /** "Add drinking water" is a thing a person says twice. A tool that
   *  appended a duplicate, or refused, would make the second asking worse
   *  than the first. */
  it('is idempotent both ways', async () => {
    const slug = await infrastructure()
    const added: any = await run('add_working_set_datasets', { workingSet: slug, datasets: ['orgs'] })
    expect(added.added).toEqual([])
    expect(added.datasets).toEqual(['organizations', 'orgs'])
    const removed: any = await run('remove_working_set_datasets', {
      workingSet: slug,
      datasets: ['heirs-property-research'],
    })
    expect(removed.removed).toEqual([])
    expect(removed.datasets).toEqual(['organizations', 'orgs'])
  })

  it('is a 404 by name for a set that is not there', async () => {
    await expect(run('add_working_set_datasets', { workingSet: 'nope', datasets: ['orgs'] })).rejects.toThrow(
      /No working set/,
    )
    await expect(run('remove_working_set_datasets', { workingSet: 'nope', datasets: ['orgs'] })).rejects.toThrow(
      /No working set/,
    )
  })

  it('leaves the derived columns alone', async () => {
    const slug = await infrastructure()
    const before = await getWorkingSet(slug)
    await run('add_working_set_datasets', { workingSet: slug, datasets: ['heirs-property-research'] })
    expect((await getWorkingSet(slug))?.derived).toEqual(before?.derived)
  })

  it('records what moved on the audit row', async () => {
    const slug = await infrastructure()
    await run('add_working_set_datasets', { workingSet: slug, datasets: ['heirs-property-research'] })
    expect((await auditRows('workingset.datasets.add')).at(-1)?.detail.added).toEqual([
      'heirs-property-research',
    ])
    await run('remove_working_set_datasets', { workingSet: slug, datasets: ['orgs'] })
    expect((await auditRows('workingset.datasets.remove')).at(-1)?.detail.removed).toEqual(['orgs'])
  })

  it('needs at least one slug, before the handler is reached', () => {
    expect(schema('add_working_set_datasets').safeParse({ workingSet: 'a', datasets: [] }).success).toBe(false)
    expect(schema('remove_working_set_datasets').safeParse({ workingSet: 'a', datasets: [] }).success).toBe(false)
    expect(schema('add_working_set_datasets').safeParse({ workingSet: 'a', datasets: ['b'] }).success).toBe(true)
  })

  /** The description is the model's only instruction, and the walkthrough's
   *  mistake was a model reaching for a replace to do an add. */
  it('says REPLACES in the replace tool’s description, and points at these two', () => {
    const replace = tool('set_working_set_datasets').description
    expect(replace).toMatch(/^REPLACES/)
    expect(replace).toContain('add_working_set_datasets')
    expect(replace).toContain('remove_working_set_datasets')
    expect(tool('add_working_set_datasets').description).toMatch(/keeping everything it already holds/)
    expect(tool('remove_working_set_datasets').description).toMatch(/Nothing is deleted from the library/)
  })
})

/**
 * DP-B8 — the chat makes drafts, and publishing is its own proposal.
 *
 * An assistant that could publish into the team's library on its own would be
 * the one write on this surface nobody asked for.
 */
describe('the chat makes drafts and publishes them (DP-B8)', () => {
  it('creates a DRAFT and says so in the result the model reads', async () => {
    const made: any = await run('create_working_set', { name: 'Delta sketch', datasets: ['orgs'] })
    expect(made.status).toBe('draft')
    expect(made.note).toMatch(/DRAFT/)
    expect(await getCatalogEntry(made.slug)).toBeNull()
    expect((await getWorkingSet(made.slug))?.status).toBe('draft')
  })

  it('says so in the description too', () => {
    expect(tool('create_working_set').description).toMatch(/DRAFT/)
    expect(tool('create_working_set').description).toContain('publish_working_set')
  })

  it('publishes with a purpose and what it answers, and refuses without either', async () => {
    const made: any = await run('create_working_set', { name: 'Delta sketch', datasets: ['orgs'] })
    await expect(
      run('publish_working_set', { workingSet: made.slug, purpose: 'x', whatItAnswers: '' }),
    ).rejects.toThrow(/what questions this set answers/)
    const done: any = await run('publish_working_set', {
      workingSet: made.slug,
      purpose: 'Where the Delta’s organizations are',
      whatItAnswers: 'Which counties have an organization working in them',
    })
    expect(done.status).toBe('published')
    expect((await getCatalogEntry(made.slug))?.status).toBe('published')
    expect((await auditRows('workingset.publish')).at(-1)?.target).toBe(made.slug)
  })

  it('refuses a duplicate by naming the set that already holds it', async () => {
    const first: any = await run('create_working_set', { name: 'First', datasets: ['orgs'], layers: [] })
    await run('publish_working_set', { workingSet: first.slug, purpose: 'a', whatItAnswers: 'b' })
    const twin: any = await run('create_working_set', { name: 'Second', datasets: ['orgs'], layers: [] })
    await expect(
      run('publish_working_set', { workingSet: twin.slug, purpose: 'a', whatItAnswers: 'b' }),
    ).rejects.toThrow(/First.*already holds/)
    const forced: any = await run('publish_working_set', {
      workingSet: twin.slug,
      purpose: 'a',
      whatItAnswers: 'b',
      force: true,
    })
    expect(forced.status).toBe('published')
  })

  it('cannot see or publish somebody else’s draft', async () => {
    const made: any = await run('create_working_set', { name: 'Delta sketch', datasets: ['orgs'] })
    const sam = { user: { id: 2, username: 'sam', role: 'internal' as const }, via: 'ChatGPT' }
    await expect(run('add_working_set_datasets', { workingSet: made.slug, datasets: ['organizations'] }, sam))
      .rejects.toThrow(/No working set/)
    await expect(
      run('publish_working_set', { workingSet: made.slug, purpose: 'a', whatItAnswers: 'b' }, sam),
    ).rejects.toThrow(/No working set/)
  })

  it('requires both lines before the handler is reached', () => {
    const publish = schema('publish_working_set')
    expect(publish.safeParse({ workingSet: 'a', purpose: 'x', whatItAnswers: 'y' }).success).toBe(true)
    expect(publish.safeParse({ workingSet: 'a', purpose: 'x' }).success).toBe(false)
    expect(publish.safeParse({ workingSet: 'a', whatItAnswers: 'y' }).success).toBe(false)
  })
})

/**
 * P16-27 — `tags` takes the string the model passes.
 *
 * `create_note` was refused 17 times in 168 attempts on the 2026-11-28 eval
 * run, nearly always for `tags: "heirs-property, mississippi, gap"`: one
 * comma-separated string where the schema wanted an array. A refusal there
 * costs the person the whole note, so the string is split rather than
 * refused — and the per-tag and per-note limits are untouched.
 */
describe('tags, however they arrive (P16-27)', () => {
  it('splits a comma-separated string, and leaves an array alone', () => {
    expect(splitTags('heirs-property, mississippi, gap')).toEqual(['heirs-property', 'mississippi', 'gap'])
    expect(splitTags(['land', 'title'])).toEqual(['land', 'title'])
    // An array whose entries are themselves comma-separated is the same
    // mistake one level in, and normalises the same way.
    expect(splitTags(['data-gap, homeownership', 'county'])).toEqual(['data-gap', 'homeownership', 'county'])
    // Empty entries are dropped rather than refusing the call around them.
    expect(splitTags('land,, title,')).toEqual(['land', 'title'])
    expect(splitTags('')).toEqual([])
  })

  it('keeps the limits it always had', () => {
    const note = schema('create_note')
    const long = 'x'.repeat(WRITE_TAG_MAX + 1)
    expect(note.safeParse({ title: 'x', body: 'y', tags: long }).success).toBe(false)
    expect(note.safeParse({ title: 'x', body: 'y', tags: [long] }).success).toBe(false)
    // 20 tags as one string is 20 tags, and 21 is still too many.
    const many = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`).join(', ')
    expect(note.safeParse({ title: 'x', body: 'y', tags: many(WRITE_TAGS_MAX) }).success).toBe(true)
    expect(note.safeParse({ title: 'x', body: 'y', tags: many(WRITE_TAGS_MAX + 1) }).success).toBe(false)
  })

  it('says so in the description the model reads', () => {
    const tags = (tool('create_note').inputSchema as Record<string, { description?: string }>).tags
    expect(tags.description).toMatch(/comma-separated string/)
  })

  it('stores the split tags on the note it writes', async () => {
    // The endpoint validates against the schema and then calls `run`, so the
    // handler is handed the array the schema made — the same two steps here.
    const args = schema('create_note').parse({
      title: 'Gap: Alaska allotments',
      body: 'Nothing in the library covers Native allotment title work.',
      tags: 'alaska, allotments, data-gap',
    })
    const result = (await run('create_note', args)) as { slug: string }
    const entry = await getCatalogEntry(result.slug)
    expect(entry?.tags).toEqual(['alaska', 'allotments', 'data-gap'])
  })
})
