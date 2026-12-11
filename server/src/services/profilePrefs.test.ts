import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { newDb } from 'pg-mem'
import type { Pool as PgPool } from 'pg'
import type { S3Client } from '@aws-sdk/client-s3'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FakeS3 } from '../testutils/fakeS3.js'

/**
 * The profile store (DP-B4, DP-B5).
 *
 * What this file is judged on is the two invariants the whole design rests
 * on: ONE document per surface per profile, overwritten in place — so
 * nothing accumulates and nothing has to be combed — and a profile document
 * is NOT part of the library, so a reindex walks past it and no scratch can
 * turn up in a search, a facet or a list.
 */

process.env.SESSION_HMAC_SECRET =
  process.env.SESSION_HMAC_SECRET || 'test-secret-0123456789abcdef0123456789abcdef'

const { initLibraryDb, closeLibraryDb } = await import('./libraryDb.js')
const { initLibraryBucket, closeLibraryBucket } = await import('./libraryBucket.js')
const { reindexCatalog, searchCatalog } = await import('./libraryCatalog.js')
const {
  PROFILE_DOC_MAX_BYTES,
  PROFILE_PREFIX,
  SCRATCH_SURFACES,
  clearScratch,
  isScratchSurface,
  readProfilePrefs,
  readScratch,
  writeProfilePrefs,
  writeScratch,
} = await import('./profilePrefs.js')

function memPool(): PgPool {
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
  return new Pool() as unknown as PgPool
}

let fake: FakeS3
let dataDir: string

/** A framing the real validator accepts: one public county layer, weighed. */
const FRAMING = {
  layers: [{ layerId: 'combined_scores_v2', weight: 5 }],
  filters: [],
  limit: null,
  regionStates: [],
  viewport: { center: [-90.05, 35.15] as [number, number], zoom: 8 },
}

beforeEach(async () => {
  expect(await initLibraryDb(memPool())).toBe(true)
  fake = new FakeS3()
  dataDir = mkdtempSync(join(tmpdir(), 'blo-profile-prefs-'))
  await initLibraryBucket({ client: fake as unknown as S3Client, bucket: 'test-bucket', dataDir })
})

afterEach(async () => {
  await closeLibraryBucket()
  await closeLibraryDb()
  rmSync(dataDir, { recursive: true, force: true })
})

describe('surfaces', () => {
  it('names exactly the two maps a reader works in', () => {
    expect([...SCRATCH_SURFACES]).toEqual(['map', 'pane'])
  })

  it('refuses anything else, including a path segment that looks like one', () => {
    expect(isScratchSurface('map')).toBe(true)
    expect(isScratchSurface('pane')).toBe(true)
    expect(isScratchSurface('maps')).toBe(false)
    expect(isScratchSurface('../prefs')).toBe(false)
    expect(isScratchSurface(7)).toBe(false)
  })
})

describe('prefs', () => {
  it('has no current set until somebody chooses one', async () => {
    expect(await readProfilePrefs(1)).toEqual({ currentSet: null })
  })

  it('stores a choice and reads it back', async () => {
    const written = await writeProfilePrefs(1, { currentSet: 'infrastructure-access' })
    expect(written).toEqual({ prefs: { currentSet: 'infrastructure-access' } })
    expect(await readProfilePrefs(1)).toEqual({ currentSet: 'infrastructure-access' })
  })

  it('is PER PROFILE: one reader’s choice is invisible to another', async () => {
    await writeProfilePrefs(1, { currentSet: 'infrastructure-access' })
    await writeProfilePrefs(2, { currentSet: 'memphis-redevelopment' })
    expect((await readProfilePrefs(1)).currentSet).toBe('infrastructure-access')
    expect((await readProfilePrefs(2)).currentSet).toBe('memphis-redevelopment')
  })

  it('null is "not working in a set", not a refusal', async () => {
    await writeProfilePrefs(1, { currentSet: 'infrastructure-access' })
    expect(await writeProfilePrefs(1, { currentSet: null })).toEqual({ prefs: { currentSet: null } })
    expect((await readProfilePrefs(1)).currentSet).toBeNull()
  })

  it('refuses something that is not a slug', async () => {
    const result = await writeProfilePrefs(1, { currentSet: '../../etc/passwd' as string })
    expect('error' in result && result.error).toMatch(/slug/)
    expect((await readProfilePrefs(1)).currentSet).toBeNull()
  })

  it('overwrites IN PLACE — one document, however many times it changes', async () => {
    for (const slug of ['one', 'two', 'three']) await writeProfilePrefs(1, { currentSet: slug })
    const keys = [...fake.objects.keys()].filter(k => k.startsWith(`${PROFILE_PREFIX}1/`))
    expect(keys).toEqual([`${PROFILE_PREFIX}1/prefs.json`])
    expect((await readProfilePrefs(1)).currentSet).toBe('three')
  })

  it('reads a hand-broken document as "no preference" rather than throwing', async () => {
    fake.seed(`${PROFILE_PREFIX}1/prefs.json`, 'not json at all')
    expect(await readProfilePrefs(1)).toEqual({ currentSet: null })
  })
})

describe('scratch', () => {
  it('is null for a surface this reader has never worked on', async () => {
    expect(await readScratch(1, 'map')).toBeNull()
  })

  it('stores a map state and reads it back with the time it was written', async () => {
    const written = await writeScratch(1, 'map', FRAMING)
    expect('scratch' in written).toBe(true)
    const read = await readScratch(1, 'map')
    expect(read?.surface).toBe('map')
    expect(read?.state.layers).toEqual([{ layerId: 'combined_scores_v2', weight: 5 }])
    expect(read?.state.viewport).toEqual({ center: [-90.05, 35.15], zoom: 8 })
    expect(Date.parse(read?.updatedAt ?? '')).toBeGreaterThan(0)
  })

  it('keeps ONE document per surface, overwritten — three saves, one object', async () => {
    await writeScratch(1, 'map', FRAMING)
    await writeScratch(1, 'map', { ...FRAMING, limit: 25 })
    await writeScratch(1, 'map', { ...FRAMING, limit: 50 })
    const keys = [...fake.objects.keys()].filter(k => k.includes('/scratch/'))
    expect(keys).toEqual([`${PROFILE_PREFIX}1/scratch/map.json`])
    expect((await readScratch(1, 'map'))?.state.limit).toBe(50)
  })

  it('keeps the two surfaces apart', async () => {
    await writeScratch(1, 'map', FRAMING)
    await writeScratch(1, 'pane', { ...FRAMING, limit: 10 })
    expect((await readScratch(1, 'map'))?.state.limit).toBeNull()
    expect((await readScratch(1, 'pane'))?.state.limit).toBe(10)
  })

  it('is per profile', async () => {
    await writeScratch(1, 'map', FRAMING)
    expect(await readScratch(2, 'map')).toBeNull()
  })

  it('refuses a body that is not a map state', async () => {
    expect('error' in (await writeScratch(1, 'map', 'hello'))).toBe(true)
    expect('error' in (await writeScratch(1, 'map', [1, 2, 3]))).toBe(true)
    expect(await readScratch(1, 'map')).toBeNull()
  })

  it('refuses a layer id nothing can draw, by the one framing validator', async () => {
    const result = await writeScratch(1, 'map', { ...FRAMING, layers: [{ layerId: 'not-a-layer', weight: 5 }] })
    expect('error' in result && result.error).toMatch(/unknown layer/)
    expect(await readScratch(1, 'map')).toBeNull()
  })

  it('caps the size — an auto-saving write path is not storage', async () => {
    const huge = { ...FRAMING, regionStates: Array.from({ length: 20000 }, () => 'TN') }
    const result = await writeScratch(1, 'map', huge)
    expect('error' in result && result.error).toMatch(String(PROFILE_DOC_MAX_BYTES))
    expect(await readScratch(1, 'map')).toBeNull()
  })

  it('clears, and clearing one that is already gone is not an error', async () => {
    await writeScratch(1, 'map', FRAMING)
    await clearScratch(1, 'map')
    expect(await readScratch(1, 'map')).toBeNull()
    await expect(clearScratch(1, 'map')).resolves.toBeUndefined()
  })
})

describe('a profile document is not part of the library', () => {
  it('a reindex walks past it — no catalog row, nothing for a search to exclude', async () => {
    await writeProfilePrefs(1, { currentSet: 'infrastructure-access' })
    await writeScratch(1, 'map', FRAMING)
    await writeScratch(1, 'pane', FRAMING)
    await reindexCatalog()
    const rows = await searchCatalog({})
    expect(rows).toEqual([])
  })
})
