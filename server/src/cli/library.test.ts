import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newDb } from 'pg-mem'
import type { Pool as PgPool } from 'pg'

process.env.SESSION_HMAC_SECRET =
  process.env.SESSION_HMAC_SECRET || 'test-secret-0123456789abcdef0123456789abcdef'

const { initLibraryDb, closeLibraryDb, libraryQuery } = await import('../services/libraryDb.js')
const { initLibraryBucket, closeLibraryBucket } = await import('../services/libraryBucket.js')
const { getCatalogEntry } = await import('../services/libraryCatalog.js')
const { pullLibrary, pushLibrary, statusLibrary, remoteReindex, remoteReindexTarget } = await import('./library.js')
const { runDates, FEDERAL_DATES } = await import('./dates.js')
const { FakeS3 } = await import('../testutils/fakeS3.js')

/**
 * The pull/push CLI (P5-13). Each test models one or more "CLI runs": a run
 * always starts with a FRESH temp mirror (exactly what main() does), so the
 * bucket service's mirror-first getFile can never serve stale bytes.
 */

function memPool(): PgPool {
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
  return new Pool() as unknown as PgPool
}

let fake: InstanceType<typeof FakeS3>
let localDir: string
const tempDirs: string[] = []

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** Start a fresh "CLI run": re-init the bucket service with a new mirror. */
async function freshRun(): Promise<void> {
  await closeLibraryBucket()
  const mirror = await tempDir('blo-cli-mirror-')
  expect(
    await initLibraryBucket({ client: fake as never, bucket: 'test-bucket', dataDir: mirror }),
  ).toBe(true)
}

async function writeLocal(relKey: string, body: string): Promise<string> {
  const path = join(localDir, relKey)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, body)
  return path
}

beforeEach(async () => {
  expect(await initLibraryDb(memPool())).toBe(true)
  fake = new FakeS3()
  localDir = await tempDir('blo-cli-local-')
  await freshRun()
})

afterEach(async () => {
  await closeLibraryDb()
  await closeLibraryBucket()
  await Promise.all(tempDirs.splice(0).map(d => rm(d, { recursive: true, force: true })))
})

describe('pullLibrary', () => {
  it('downloads the whole library tree into the local folder', async () => {
    fake.seed('library/incoming/u1/data.csv', 'a,b\n1,2\n')
    fake.seed('library/incoming/u1/meta.json', '{"title":"Raw drop"}')
    fake.seed('library/datasets/tn-heirs/data.csv', 'fips,share\n47001,0.4\n')

    const result = await pullLibrary(localDir)

    expect(result.downloaded.sort()).toEqual([
      'library/datasets/tn-heirs/data.csv',
      'library/incoming/u1/data.csv',
      'library/incoming/u1/meta.json',
    ])
    expect(await readFile(join(localDir, 'library/incoming/u1/data.csv'), 'utf8')).toBe('a,b\n1,2\n')
    expect(await readFile(join(localDir, 'library/datasets/tn-heirs/data.csv'), 'utf8')).toBe(
      'fips,share\n47001,0.4\n',
    )
  })

  it('is idempotent: a second pull downloads nothing', async () => {
    fake.seed('library/datasets/d1/data.csv', 'x\n')
    fake.seed('library/datasets/d1/meta.json', '{"title":"D1"}')
    await pullLibrary(localDir)

    await freshRun()
    const again = await pullLibrary(localDir)
    expect(again.downloaded).toEqual([])
    expect(again.skipped).toBe(2)
  })

  it('re-downloads size-changed files AND same-size meta.json edits', async () => {
    fake.seed('library/datasets/d1/data.csv', 'v1\n')
    fake.seed('library/datasets/d1/meta.json', '{"status":"aa"}')
    await pullLibrary(localDir)

    // Remote moves on: data grows, meta.json changes at the SAME byte length.
    fake.seed('library/datasets/d1/data.csv', 'v2 longer\n')
    fake.seed('library/datasets/d1/meta.json', '{"status":"bb"}')

    await freshRun()
    const result = await pullLibrary(localDir)
    expect(result.downloaded.sort()).toEqual([
      'library/datasets/d1/data.csv',
      'library/datasets/d1/meta.json',
    ])
    expect(await readFile(join(localDir, 'library/datasets/d1/meta.json'), 'utf8')).toBe(
      '{"status":"bb"}',
    )
  })

  it('reports local strays without deleting them unless prune is set', async () => {
    fake.seed('library/datasets/d1/data.csv', 'x\n')
    const strayPath = await writeLocal('library/datasets/gone/data.csv', 'old\n')

    const result = await pullLibrary(localDir)
    expect(result.localStrays).toEqual(['library/datasets/gone/data.csv'])
    expect(result.pruned).toEqual([])
    await expect(stat(strayPath)).resolves.toBeTruthy() // still there

    await freshRun()
    const pruned = await pullLibrary(localDir, { prune: true })
    expect(pruned.pruned).toEqual(['library/datasets/gone/data.csv'])
    await expect(stat(strayPath)).rejects.toThrow()
  })
})

describe('pushLibrary', () => {
  it('uploads new local files and leaves the local copies in place', async () => {
    const dataPath = await writeLocal('library/datasets/tn-heirs/data.csv', 'fips,share\n47001,0.4\n')
    await writeLocal(
      'library/datasets/tn-heirs/meta.json',
      JSON.stringify({ title: 'TN heirs', status: 'published' }),
    )

    const result = await pushLibrary(localDir)
    expect(result.uploaded.sort()).toEqual([
      'library/datasets/tn-heirs/data.csv',
      'library/datasets/tn-heirs/meta.json',
    ])
    expect(fake.objects.get('library/datasets/tn-heirs/data.csv')?.toString()).toBe(
      'fips,share\n47001,0.4\n',
    )
    // keepSource: push must never move/delete the dev's working files.
    await expect(stat(dataPath)).resolves.toBeTruthy()
  })

  it('is idempotent, but pushes same-size meta.json edits', async () => {
    await writeLocal('library/datasets/d1/data.csv', 'x\n')
    await writeLocal('library/datasets/d1/meta.json', '{"status":"aa"}')
    await pushLibrary(localDir)

    await freshRun()
    const again = await pushLibrary(localDir)
    expect(again.uploaded).toEqual([])
    expect(again.skipped).toBe(2)

    // Same-length status flip still syncs (content compare on manifests).
    await writeLocal('library/datasets/d1/meta.json', '{"status":"bb"}')
    await freshRun()
    const third = await pushLibrary(localDir)
    expect(third.uploaded).toEqual(['library/datasets/d1/meta.json'])
    expect(fake.objects.get('library/datasets/d1/meta.json')?.toString()).toBe('{"status":"bb"}')
  })

  it('skips unsafe filenames with a warning instead of uploading them', async () => {
    await writeLocal('library/datasets/d1/bad name.csv', 'x\n')
    await writeLocal('library/datasets/d1/good.csv', 'x\n')

    const result = await pushLibrary(localDir)
    expect(result.uploaded).toEqual(['library/datasets/d1/good.csv'])
    expect(result.warnings.some(w => /bad name\.csv/.test(w))).toBe(true)
    expect(fake.objects.has('library/datasets/d1/bad name.csv')).toBe(false)
  })

  it('warns on malformed meta.json and unknown statuses but still uploads (files are the truth)', async () => {
    await writeLocal('library/datasets/d1/meta.json', 'not json {')
    await writeLocal('library/datasets/d2/meta.json', '{"status":"totally-done"}')

    const result = await pushLibrary(localDir)
    expect(result.uploaded.sort()).toEqual([
      'library/datasets/d1/meta.json',
      'library/datasets/d2/meta.json',
    ])
    expect(result.warnings.some(w => /d1\/meta\.json/.test(w) && /json/i.test(w))).toBe(true)
    expect(
      result.warnings.some(w => /totally-done/.test(w) && /published/.test(w)),
    ).toBe(true)
  })

  it('reindexes after upload: the published dataset (with lineage) is in the catalog, audited', async () => {
    await writeLocal('library/datasets/tn-heirs/data.csv', 'fips,share\n47001,0.4\n')
    await writeLocal(
      'library/datasets/tn-heirs/meta.json',
      JSON.stringify({
        title: 'TN heirs property',
        category: 'land',
        status: 'published',
        tags: ['tennessee'],
        lineage: { from: 'u1', cleaning: 'normalized FIPS, dropped empty rows' },
      }),
    )

    const result = await pushLibrary(localDir)
    expect(result.indexed).toBe(1)

    const entry = await getCatalogEntry('tn-heirs')
    expect(entry?.kind).toBe('dataset')
    expect(entry?.status).toBe('published')
    expect(entry?.title).toBe('TN heirs property')
    expect((entry?.meta as any)?.lineage?.cleaning).toMatch(/normalized FIPS/)

    const audit = (await libraryQuery(`SELECT actor, action FROM library_audit`)).rows
    expect(audit).toEqual([{ actor: 'cli', action: 'library.push' }])
  })

  it('reports remote strays without deleting unless the delete flag is set', async () => {
    fake.seed('library/datasets/old/data.csv', 'x\n')
    await writeLocal('library/datasets/new/data.csv', 'y\n')

    const result = await pushLibrary(localDir)
    expect(result.remoteStrays).toEqual(['library/datasets/old/data.csv'])
    expect(result.deleted).toEqual([])
    expect(fake.objects.has('library/datasets/old/data.csv')).toBe(true)

    await freshRun()
    const destructive = await pushLibrary(localDir, { delete: true })
    expect(destructive.deleted).toEqual(['library/datasets/old/data.csv'])
    expect(fake.objects.has('library/datasets/old/data.csv')).toBe(false)
  })

  // Uploads land in library/incoming/ between a teammate's drop and the
  // dev's next pull, so a --delete run from a stale folder would silently
  // destroy work nobody has seen yet.
  it('keeps incoming/ strays on --delete unless --delete-incoming is given too', async () => {
    fake.seed('library/incoming/fresh-drop/data.csv', 'x\n')
    fake.seed('library/incoming/fresh-drop/meta.json', '{"title":"drop"}')
    fake.seed('library/datasets/old/data.csv', 'x\n')
    await writeLocal('library/datasets/new/data.csv', 'y\n')

    const guarded = await pushLibrary(localDir, { delete: true })
    expect(guarded.deleted).toEqual(['library/datasets/old/data.csv'])
    expect(guarded.skippedIncoming).toEqual([
      'library/incoming/fresh-drop/data.csv',
      'library/incoming/fresh-drop/meta.json',
    ])
    expect(guarded.warnings.some(w => /--delete-incoming/.test(w))).toBe(true)
    expect(fake.objects.has('library/incoming/fresh-drop/data.csv')).toBe(true)

    await freshRun()
    const deliberate = await pushLibrary(localDir, { delete: true, deleteIncoming: true })
    expect(deliberate.deleted).toEqual([
      'library/incoming/fresh-drop/data.csv',
      'library/incoming/fresh-drop/meta.json',
    ])
    expect(deliberate.skippedIncoming).toEqual([])
    expect(fake.objects.has('library/incoming/fresh-drop/data.csv')).toBe(false)
  })

  // Editor droppings and the geocoder's resume cache are working files of the
  // local folder, not library content — pushing them publishes noise (and, in
  // the cache's case, a large file nobody asked for).
  it('ignores dotfiles and .geocode-cache.json in the local tree', async () => {
    await writeLocal('library/datasets/d1/data.csv', 'x\n')
    await writeLocal('library/datasets/d1/.DS_Store', 'junk')
    await writeLocal('library/datasets/d1/.hidden.csv', 'junk')
    await writeLocal('library/datasets/d1/addresses.geocode-cache.json', '{}')

    const result = await pushLibrary(localDir)
    expect(result.uploaded).toEqual(['library/datasets/d1/data.csv'])
    expect(result.warnings).toEqual([])
    expect([...fake.objects.keys()]).toEqual(['library/datasets/d1/data.csv'])
  })

  it('warns "pushed but not reindexed" when the catalog DB is unavailable', async () => {
    await closeLibraryDb()
    await writeLocal('library/datasets/d1/data.csv', 'x\n')

    const result = await pushLibrary(localDir)
    expect(result.uploaded).toEqual(['library/datasets/d1/data.csv'])
    expect(result.indexed).toBeNull()
    expect(result.warnings.some(w => /not reindexed/i.test(w))).toBe(true)
  })

  it('errors clearly when there is no local library/ tree to push', async () => {
    await expect(pushLibrary(localDir)).rejects.toThrow(/nothing to push/i)
  })
})

describe('statusLibrary', () => {
  it('diffs both directions without writing anything', async () => {
    fake.seed('library/datasets/both/data.csv', 'same\n')
    fake.seed('library/datasets/both/other.csv', 'remote version\n')
    fake.seed('library/datasets/remote-only/data.csv', 'x\n')
    await writeLocal('library/datasets/both/data.csv', 'same\n')
    await writeLocal('library/datasets/both/other.csv', 'local!\n') // size differs
    await writeLocal('library/datasets/local-only/data.csv', 'y\n')

    const callsBefore = fake.calls.length
    const result = await statusLibrary(localDir)
    expect(result.changed).toEqual(['library/datasets/both/other.csv'])
    expect(result.remoteOnly).toEqual(['library/datasets/remote-only/data.csv'])
    expect(result.localOnly).toEqual(['library/datasets/local-only/data.csv'])

    // Read-only: nothing was uploaded, deleted, or downloaded.
    const newCalls = fake.calls.slice(callsBefore)
    expect(newCalls.every(c => c.startsWith('ListObjectsV2Command'))).toBe(true)
    expect(fake.objects.get('library/datasets/both/other.csv')?.toString()).toBe('remote version\n')
  })
})

/**
 * DW-7: `npm run library -- dates`. Pure local file work, like retag — every
 * case runs straight against `runDates(localDir, …)` over the `localDir`
 * this file already gives every test, with no bucket and no DB.
 */
describe('runDates (DW-7)', () => {
  it('(a) fills dates.covers from layer.year when nothing states one', async () => {
    await writeLocal(
      'library/datasets/solar-pv/meta.json',
      JSON.stringify({ title: 'Solar PV', layer: { year: 2021 } }),
    )

    const report = await runDates(localDir)
    const row = report.rows.find(r => r.slug === 'solar-pv')
    expect(row).toMatchObject({ statedCovers: '', layerYear: '2021', writeCovers: '2021' })
    // `published` stays unresolved (no lineage/description text at all) —
    // that is always "needs a human", never silently left as a bare "ok".
    expect(row?.status).toBe('needs a human')

    const applied = await runDates(localDir, { apply: true })
    expect(applied.applied).toEqual(['library/datasets/solar-pv/meta.json'])
    const written = JSON.parse(await readFile(join(localDir, 'library/datasets/solar-pv/meta.json'), 'utf8'))
    expect(written.dates).toEqual({ covers: '2021' })
    expect(written.title).toBe('Solar PV') // everything else survives the rewrite
  })

  it('(b) never overwrites a stated covers that differs from layer.year — reports the mismatch instead', async () => {
    const path = await writeLocal(
      'library/datasets/wind/meta.json',
      JSON.stringify({ title: 'Wind', dates: { covers: '2019' }, layer: { year: 2021 } }),
    )
    const before = await readFile(path, 'utf8')

    const report = await runDates(localDir, { apply: true })
    const row = report.rows.find(r => r.slug === 'wind')
    expect(row).toMatchObject({ statedCovers: '2019', layerYear: '2021', writeCovers: '' })

    expect(await readFile(path, 'utf8')).toBe(before) // untouched
  })

  it('(c) fills dates.fetched from the newest source.replication slice', async () => {
    await writeLocal(
      'library/sources/epa-echo/meta.json',
      JSON.stringify({
        title: 'EPA ECHO',
        source: {
          replication: {
            status: 'partial',
            slices: [{ fetchedAt: '2026-09-15T22:47:36.967Z' }, { fetchedAt: '2026-12-05T12:28:49.875Z' }],
          },
        },
      }),
    )

    const result = await runDates(localDir, { apply: true })
    const row = result.rows.find(r => r.slug === 'epa-echo')
    expect(row?.writeFetched).toBe('2026-12-05')
    const written = JSON.parse(await readFile(join(localDir, 'library/sources/epa-echo/meta.json'), 'utf8'))
    expect(written.dates).toEqual({ fetched: '2026-12-05' })
  })

  it('(d) "Archived November 2022 data" names the data\'s vintage, not a publish date — published is NOT written', async () => {
    // The real cejst-county-burden manifest's own layer.description reads
    // exactly this — the phrase that forced the "nothing may trail the
    // date" rule in dates.ts.
    const path = await writeLocal(
      'library/datasets/cejst-like/meta.json',
      JSON.stringify({ title: 'CEJST-like', lineage: { from: 'Archived November 2022 data' }, layer: { year: 2022 } }),
    )

    const result = await runDates(localDir, { apply: true })
    const row = result.rows.find(r => r.slug === 'cejst-like')
    expect(row?.writePublished).toBe('')
    expect(row?.needsHuman.some(reason => /published/.test(reason))).toBe(true)
    expect(row?.status).toBe('needs a human')

    const written = JSON.parse(await readFile(path, 'utf8'))
    expect(written.dates.covers).toBe('2022') // covers still fills from layer.year
    expect(written.dates.published).toBeUndefined()
  })

  it('(e) a recognised federal slug is filled from the checked table, not the generic rule', async () => {
    await writeLocal(
      'library/datasets/cejst-county-burden/meta.json',
      JSON.stringify({ title: 'CEJST', layer: { year: 2022 } }),
    )

    const result = await runDates(localDir, { apply: true })
    const row = result.rows.find(r => r.slug === 'cejst-county-burden')
    expect(row?.writeCovers).toBe(FEDERAL_DATES['cejst-county-burden'].covers)
    expect(row?.writePublished).toBe(FEDERAL_DATES['cejst-county-burden'].published)

    const written = JSON.parse(await readFile(join(localDir, 'library/datasets/cejst-county-burden/meta.json'), 'utf8'))
    expect(written.dates).toEqual({ covers: '2022', published: '2022-11-22' })
  })

  it('(f) report mode (no --apply) writes nothing — file bytes are identical', async () => {
    const path = await writeLocal(
      'library/datasets/report-only/meta.json',
      JSON.stringify({ title: 'Report only', layer: { year: 2020 } }),
    )
    const before = await readFile(path, 'utf8')

    const result = await runDates(localDir)
    expect(result.applied).toEqual([])
    expect(result.rows.find(r => r.slug === 'report-only')?.writeCovers).toBe('2020')

    expect(await readFile(path, 'utf8')).toBe(before)
  })

  it('a non-federal HIFLD-style slug fills covers from layer.year but published stays "needs a human" (DW-7 bullet 4)', async () => {
    // transmission-345kv's real lineage has an `observed_dates` note that
    // names no publish/release/archive action at all — just confirms
    // layer.year is already the newest date seen.
    await writeLocal(
      'library/datasets/transmission-345kv/meta.json',
      JSON.stringify({
        title: 'Transmission lines (345 kV+)',
        lineage: { observed_dates: 'SOURCEDATE spans 2005–2024; layer.year is the newest' },
        layer: { year: 2024 },
      }),
    )
    const result = await runDates(localDir, { apply: true })
    const row = result.rows.find(r => r.slug === 'transmission-345kv')
    expect(row?.writeCovers).toBe('2024')
    expect(row?.writePublished).toBe('')
    expect(row?.status).toBe('needs a human')

    const written = JSON.parse(await readFile(join(localDir, 'library/datasets/transmission-345kv/meta.json'), 'utf8'))
    expect(written.dates).toEqual({ covers: '2024' })
  })

  it('qcew-manufacturing-county (federal, but no published entry) reports it as checked, not missed', async () => {
    await writeLocal(
      'library/datasets/qcew-manufacturing-county/meta.json',
      JSON.stringify({ title: 'QCEW', dates: { covers: '2024', fetched: '2026-12-05' } }),
    )
    const result = await runDates(localDir)
    const row = result.rows.find(r => r.slug === 'qcew-manufacturing-county')
    expect(row?.status).toBe('needs a human')
    expect(row?.needsHuman.some(reason => /checked and left out deliberately/.test(reason))).toBe(true)
  })

  it('walks datasets AND sources, and only those two kinds', async () => {
    await writeLocal('library/datasets/d1/meta.json', JSON.stringify({ title: 'D1' }))
    await writeLocal('library/sources/s1/meta.json', JSON.stringify({ title: 'S1' }))
    await writeLocal('library/notes/n1/meta.json', JSON.stringify({ title: 'N1' }))
    await writeLocal('library/documents/doc1/meta.json', JSON.stringify({ title: 'Doc1' }))

    const result = await runDates(localDir)
    expect(result.rows.map(r => r.slug).sort()).toEqual(['d1', 's1'])
  })
})

describe('derived text is the server\'s, not the dev folder\'s (P5-46)', () => {
  const DERIVED = 'library/derived/plan/Five_Year_Plan.pdf.txt.json'

  it('pull never downloads library/derived/ and never calls it a stray', async () => {
    fake.seed('library/documents/plan/Five_Year_Plan.pdf', '%PDF-1.4 pretend\n')
    fake.seed('library/documents/plan/meta.json', '{"title":"Plan"}')
    fake.seed(DERIVED, JSON.stringify({ pages: [{ n: 1, text: 'pretend' }], chars: 7 }))

    const result = await pullLibrary(localDir)
    expect(result.downloaded).toEqual([
      'library/documents/plan/Five_Year_Plan.pdf',
      'library/documents/plan/meta.json',
    ])
    await expect(stat(join(localDir, DERIVED))).rejects.toThrow()
    expect(result.localStrays).toEqual([])
  })

  it('status ignores derived objects instead of reporting them as remote-only', async () => {
    fake.seed('library/documents/plan/meta.json', '{"title":"Plan"}')
    fake.seed(DERIVED, '{"pages":[]}')
    await writeLocal('library/documents/plan/meta.json', '{"title":"Plan"}')

    const result = await statusLibrary(localDir)
    expect(result.remoteOnly).toEqual([])
    expect(result.changed).toEqual([])
    expect(result.localOnly).toEqual([])
  })

  it('push --delete leaves derived objects alone — they are not strays', async () => {
    fake.seed(DERIVED, '{"pages":[]}')
    await writeLocal('library/documents/plan/meta.json', '{"title":"Plan"}')
    await freshRun()

    const result = await pushLibrary(localDir, { delete: true })
    expect(result.remoteStrays).toEqual([])
    expect(result.deleted).toEqual([])
    expect(fake.objects.has(DERIVED)).toBe(true)
  })
})

/**
 * DP-B1: a draft working set is one person's, not the dev folder's.
 *
 * The same rule as derived text and, for push, a stronger reason: a draft
 * changes while somebody is using the product, so a `push --delete` from any
 * dev's folder would delete every draft on the host as a stray.
 */
describe("a draft working set is nobody's to sync (DP-B1)", () => {
  const DRAFT = 'library/drafts/7/memphis-sketch/meta.json'

  it('pull never downloads library/drafts/ and never calls it a stray', async () => {
    fake.seed('library/documents/plan/meta.json', '{"title":"Plan"}')
    fake.seed(DRAFT, JSON.stringify({ title: 'Memphis sketch', status: 'draft' }))

    const result = await pullLibrary(localDir)
    expect(result.downloaded).toEqual(['library/documents/plan/meta.json'])
    await expect(stat(join(localDir, DRAFT))).rejects.toThrow()
    expect(result.localStrays).toEqual([])
  })

  it('status ignores drafts instead of reporting them as remote-only', async () => {
    fake.seed('library/documents/plan/meta.json', '{"title":"Plan"}')
    fake.seed(DRAFT, '{"title":"Memphis sketch"}')
    await writeLocal('library/documents/plan/meta.json', '{"title":"Plan"}')

    const result = await statusLibrary(localDir)
    expect(result.remoteOnly).toEqual([])
    expect(result.changed).toEqual([])
    expect(result.localOnly).toEqual([])
  })

  it('push --delete leaves drafts alone — they are not strays', async () => {
    fake.seed(DRAFT, '{"title":"Memphis sketch"}')
    await writeLocal('library/documents/plan/meta.json', '{"title":"Plan"}')
    await freshRun()

    const result = await pushLibrary(localDir, { delete: true })
    expect(result.remoteStrays).toEqual([])
    expect(result.deleted).toEqual([])
    expect(fake.objects.has(DRAFT)).toBe(true)
  })

  /** And the other direction: a local drafts folder is never uploaded. A pull
   *  never makes one, so it can only be a leftover or a hand-made folder —
   *  and pushing it would publish somebody's unfinished work. */
  it('push never uploads a local drafts folder', async () => {
    await writeLocal(DRAFT, '{"title":"Hand-made"}')
    await writeLocal('library/documents/plan/meta.json', '{"title":"Plan"}')
    await freshRun()

    const result = await pushLibrary(localDir, {})
    expect(result.uploaded).toEqual(['library/documents/plan/meta.json'])
    expect(fake.objects.has(DRAFT)).toBe(false)
  })
})

/**
 * RI-2: the push CLI telling a RUNNING api to reindex.
 *
 * Every case drives a scripted `fetchImpl` with `pollMs: 0`, so the poll loop
 * is exercised without a timer deciding the outcome — the rule from
 * docs/TESTING.md that a test must never sleep its way to a conclusion.
 */

type ReindexState = 'running' | 'done' | 'failed'

function run(state: ReindexState, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'run-1',
    state,
    actor: 'reindex-token',
    startedAt: '2026-12-05T00:00:00.000Z',
    finishedAt: state === 'running' ? null : '2026-12-05T00:00:09.000Z',
    indexed: null,
    collisions: null,
    error: null,
    ...extra,
  }
}

const jsonResponse = (body: unknown, status = 200) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Answers from a scripted sequence and records what it was asked for. */
function scriptedFetch(
  responses: (() => Response)[],
): typeof fetch & { urls: string[]; inits: RequestInit[] } {
  const urls: string[] = []
  const inits: RequestInit[] = []
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    urls.push(String(input))
    inits.push(init ?? {})
    const next = responses.shift()
    if (!next) throw new Error(`scriptedFetch: no response left for ${String(input)}`)
    return next()
  }
  return Object.assign(f as unknown as typeof fetch, { urls, inits })
}

const TARGET = { apiUrl: 'https://blo-map-api-production.up.railway.app', token: 'tok-123' }

describe('remoteReindex', () => {
  it('starts async, polls the status route until done, and returns the run', async () => {
    const fetchImpl = scriptedFetch([
      jsonResponse({ run: run('running'), started: true }, 202),
      jsonResponse({ run: run('running') }),
      jsonResponse({ run: run('done', { indexed: 42, collisions: 1 }) }),
    ])
    const logs: string[] = []

    const result = await remoteReindex({ ...TARGET, fetchImpl, pollMs: 0, log: s => logs.push(s) })

    expect(result).toMatchObject({ id: 'run-1', state: 'done', indexed: 42 })
    expect(fetchImpl.urls).toEqual([
      `${TARGET.apiUrl}/api/library/reindex?async=1`,
      `${TARGET.apiUrl}/api/library/reindex`,
      `${TARGET.apiUrl}/api/library/reindex`,
    ])
    expect(fetchImpl.inits[0].method).toBe('POST')
    expect(fetchImpl.inits[1].method).toBeUndefined() // GET
    for (const init of fetchImpl.inits) {
      expect(init.headers).toEqual({ Authorization: 'Bearer tok-123', Accept: 'application/json' })
    }
    expect(logs.some(l => /reindex/i.test(l))).toBe(true)
  })

  it('strips a trailing slash off LIBRARY_API_URL rather than asking for a double one', async () => {
    const fetchImpl = scriptedFetch([jsonResponse({ run: run('done', { indexed: 3 }) }, 202)])
    const result = await remoteReindex({ ...TARGET, apiUrl: `${TARGET.apiUrl}/`, fetchImpl, pollMs: 0 })
    expect(result.indexed).toBe(3)
    expect(fetchImpl.urls).toEqual([`${TARGET.apiUrl}/api/library/reindex?async=1`])
  })

  it('throws the remote run’s own error when the run failed', async () => {
    const fetchImpl = scriptedFetch([
      jsonResponse({ run: run('running'), started: true }, 202),
      jsonResponse({ run: run('failed', { error: 'library bucket is not initialized' }) }),
    ])
    await expect(remoteReindex({ ...TARGET, fetchImpl, pollMs: 0 })).rejects.toThrow(
      /library bucket is not initialized/,
    )
  })

  it('reports the status and a body excerpt when the request itself is refused', async () => {
    const fetchImpl = scriptedFetch([() => new Response('{"error":"unauthorized"}', { status: 401 })])
    await expect(remoteReindex({ ...TARGET, fetchImpl, pollMs: 0 })).rejects.toThrow(
      'reindex request failed (401): {"error":"unauthorized"}',
    )
  })

  it('caps the excerpt so an HTML error page cannot become the error message', async () => {
    const fetchImpl = scriptedFetch([() => new Response('x'.repeat(5000), { status: 504 })])
    const err = await remoteReindex({ ...TARGET, fetchImpl, pollMs: 0 }).catch((e: Error) => e)
    expect((err as Error).message).toBe(`reindex request failed (504): ${'x'.repeat(200)}`)
  })

  it('refuses a body that is not a run at all (a proxy’s JSON is still not a run)', async () => {
    const fetchImpl = scriptedFetch([
      jsonResponse({ run: run('running') }, 202),
      () => new Response('<html>Gateway Timeout</html>', { status: 200 }),
    ])
    await expect(remoteReindex({ ...TARGET, fetchImpl, pollMs: 0 })).rejects.toThrow(
      /reindex request failed \(200\)/,
    )
  })

  it('gives up with an error naming the timeout, leaving the remote run alone', async () => {
    const fetchImpl = scriptedFetch([
      jsonResponse({ run: run('running'), started: true }, 202),
      jsonResponse({ run: run('running') }),
    ])
    await expect(
      remoteReindex({ ...TARGET, fetchImpl, pollMs: 0, timeoutMs: 0 }),
    ).rejects.toThrow(/did not finish within 0s/)
    expect(fetchImpl.urls).toHaveLength(2) // one start, one poll, then stop
  })
})

describe('remoteReindexTarget', () => {
  const saved = { url: process.env.LIBRARY_API_URL, token: process.env.LIBRARY_REINDEX_TOKEN }
  afterEach(() => {
    process.env.LIBRARY_API_URL = saved.url
    process.env.LIBRARY_REINDEX_TOKEN = saved.token
    if (saved.url === undefined) delete process.env.LIBRARY_API_URL
    if (saved.token === undefined) delete process.env.LIBRARY_REINDEX_TOKEN
  })

  it('needs both variables: a URL with no token cannot get past the route guard', () => {
    process.env.LIBRARY_API_URL = 'https://api.example'
    delete process.env.LIBRARY_REINDEX_TOKEN
    expect(remoteReindexTarget()).toBeNull()

    process.env.LIBRARY_REINDEX_TOKEN = '   '
    expect(remoteReindexTarget()).toBeNull()

    process.env.LIBRARY_REINDEX_TOKEN = 'tok-123'
    expect(remoteReindexTarget()).toEqual({ apiUrl: 'https://api.example', token: 'tok-123' })

    delete process.env.LIBRARY_API_URL
    expect(remoteReindexTarget()).toBeNull()
  })
})
