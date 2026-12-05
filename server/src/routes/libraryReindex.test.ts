import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import request from 'supertest'
import argon2 from 'argon2'
import { newDb } from 'pg-mem'
import type { Pool as PgPool } from 'pg'
import type { S3Client } from '@aws-sdk/client-s3'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FakeS3 } from '../testutils/fakeS3.js'

/**
 * RI-1: the reindex run — async start, status route, token auth.
 *
 * Its own file because two of its cases need a process that has never run a
 * reindex (`{ run: null }`) and a process whose LIBRARY_REINDEX_TOKEN moves,
 * and because vitest gives every test file its own process and module
 * registry. The sync path's own regression lives where it always did, in
 * libraryCatalog.test.ts and the thirteen suites that reindex as setup.
 *
 * Nothing here sleeps: the background run is awaited through
 * `awaitReindex()`, which is the same handle the harness drains with.
 */

process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'test-key-not-real'
process.env.SESSION_HMAC_SECRET =
  process.env.SESSION_HMAC_SECRET || 'test-secret-0123456789abcdef0123456789abcdef'

const { createApp } = await import('../app.js')
const { initLibraryDb, closeLibraryDb, libraryQuery } = await import('../services/libraryDb.js')
const { initLibraryBucket, closeLibraryBucket } = await import('../services/libraryBucket.js')
const { SESSION_COOKIE } = await import('../services/internalSessions.js')
const { awaitReindex, resetReindexRun, startReindex } = await import('../services/reindexRun.js')

const TOKEN = 'reindex-token-0123456789abcdefghijklmnop'

let passwordHash: string
beforeAll(async () => {
  // Minimum-cost hash (see libraryCatalog.test.ts): verify cost comes from
  // the hash's own params, so this changes nothing about production wiring.
  passwordHash = await argon2.hash('reindex-pass-123', { timeCost: 2, memoryCost: 2048, parallelism: 1 })
})

function memPool(): PgPool {
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
  return new Pool() as unknown as PgPool
}

const app = createApp()
let fake: FakeS3
let dataDir: string

beforeEach(async () => {
  await resetReindexRun()
  delete process.env.LIBRARY_REINDEX_TOKEN
  expect(await initLibraryDb(memPool())).toBe(true)
  await libraryQuery(
    `INSERT INTO library_users (username, password_hash, role) VALUES ('maria', $1, 'internal')`,
    [passwordHash],
  )
  fake = new FakeS3()
  dataDir = mkdtempSync(join(tmpdir(), 'blo-reindex-test-'))
  await initLibraryBucket({ client: fake as unknown as S3Client, bucket: 'test-bucket', dataDir })
  fake.seed('library/datasets/tn-heirs/data.csv', 'fips,share\n47157,0.31\n')
  fake.seed(
    'library/datasets/tn-heirs/meta.json',
    JSON.stringify({ title: 'TN heirs', category: 'land', status: 'published', tags: [] }),
  )
})

afterEach(async () => {
  await awaitReindex()
  delete process.env.LIBRARY_REINDEX_TOKEN
  await closeLibraryBucket()
  await closeLibraryDb()
  rmSync(dataDir, { recursive: true, force: true })
})

// The login limiter is 10/hr per IP; a unique X-Forwarded-For per login keeps
// each case in its own bucket without touching production wiring.
let loginIp = 0
async function login(): Promise<{ cookie: string; csrf: string }> {
  const res = await request(app)
    .post('/api/login')
    .set('X-Forwarded-For', `10.96.0.${++loginIp}`)
    .send({ username: 'maria', password: 'reindex-pass-123' })
  expect(res.status).toBe(200)
  const setCookie: string[] = ([] as string[]).concat(res.headers['set-cookie'] ?? [])
  const cookie = setCookie.find(c => c.startsWith(`${SESSION_COOKIE}=`))
  if (!cookie) throw new Error('no session cookie set')
  return { cookie: cookie.split(';')[0], csrf: res.body.csrfToken }
}

async function auditRows(): Promise<{ actor: string; user_id: number | null; detail: Record<string, unknown> }[]> {
  const { rows } = await libraryQuery(
    `SELECT actor, user_id, detail FROM library_audit WHERE action = 'catalog.reindex' ORDER BY id`,
  )
  return rows
}

describe('the status route on a process that has never reindexed', () => {
  it('answers 200 { run: null } rather than inventing a run', async () => {
    const { cookie } = await login()
    const res = await request(app).get('/api/library/reindex').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ run: null })
  })
})

describe('the synchronous path (unchanged)', () => {
  it('still answers 200 { indexed, collisions } and audits async: false', async () => {
    const auth = await login()
    const res = await request(app)
      .post('/api/library/reindex')
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ indexed: 1, collisions: 0 })

    const rows = await auditRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].actor).toBe('maria')
    expect(rows[0].detail).toMatchObject({ indexed: 1, async: false })
  })

  it('500s when the run fails, and says so once on the console', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const auth = await login()
    fake.failNext = true
    const res = await request(app)
      .post('/api/library/reindex')
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf)
    expect(res.status).toBe(500)
    expect(error.mock.calls.filter(c => String(c[0]).includes('reindex failed'))).toHaveLength(1)
    error.mockRestore()
  })
})

describe('POST /api/library/reindex?async=1', () => {
  it('answers 202 at once with a running run, which then finishes with counts', async () => {
    const auth = await login()
    const res = await request(app)
      .post('/api/library/reindex?async=1')
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf)
    expect(res.status).toBe(202)
    expect(res.body.started).toBe(true)
    expect(res.body.run).toMatchObject({ state: 'running', actor: 'maria', indexed: null })
    expect(typeof res.body.run.id).toBe('string')

    await awaitReindex()
    const status = await request(app).get('/api/library/reindex').set('Cookie', auth.cookie)
    expect(status.status).toBe(200)
    expect(status.body.run).toMatchObject({
      id: res.body.run.id,
      state: 'done',
      indexed: 1,
      collisions: 0,
      error: null,
    })
    expect(typeof status.body.run.finishedAt).toBe('string')
  })

  it('a start during a run joins it: started false, same run id, no second walk', async () => {
    const auth = await login()
    // Arm the run directly so the second start is guaranteed to arrive while
    // the first is still walking — a race no test should have to win.
    const first = startReindex('maria')
    expect(first.started).toBe(true)

    const res = await request(app)
      .post('/api/library/reindex?async=1')
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf)
    expect(res.status).toBe(202)
    expect(res.body.started).toBe(false)
    expect(res.body.run.id).toBe(first.run.id)

    await awaitReindex()
    const rows = await auditRows()
    expect(rows.at(-1)!.detail).toMatchObject({ async: true, started: false })
  })

  it('stores a failure on the run instead of throwing out of the background task', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const auth = await login()
    fake.failNext = true
    const res = await request(app)
      .post('/api/library/reindex?async=1')
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf)
    expect(res.status).toBe(202)

    await awaitReindex()
    const status = await request(app).get('/api/library/reindex').set('Cookie', auth.cookie)
    expect(status.body.run).toMatchObject({ state: 'failed', indexed: null })
    expect(status.body.run.error).toMatch(/bucket down/)
    error.mockRestore()
  })
})

describe('the shared machine token', () => {
  it('opens both routes with no cookie and no CSRF header, audited as reindex-token', async () => {
    process.env.LIBRARY_REINDEX_TOKEN = TOKEN

    const started = await request(app)
      .post('/api/library/reindex?async=1')
      .set('Authorization', `Bearer ${TOKEN}`)
      .set('Accept', 'application/json')
    expect(started.status).toBe(202)
    expect(started.body.run).toMatchObject({ state: 'running', actor: 'reindex-token' })

    await awaitReindex()
    const status = await request(app).get('/api/library/reindex').set('Authorization', `Bearer ${TOKEN}`)
    expect(status.status).toBe(200)
    expect(status.body.run).toMatchObject({ state: 'done', indexed: 1 })

    const rows = await auditRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].actor).toBe('reindex-token')
    expect(rows[0].user_id).toBeNull()
  })

  it('also works on the synchronous path (a machine can wait)', async () => {
    process.env.LIBRARY_REINDEX_TOKEN = TOKEN
    const res = await request(app).post('/api/library/reindex').set('Authorization', `Bearer ${TOKEN}`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ indexed: 1, collisions: 0 })
  })

  // The answer must not tell a probing client that a token path exists: every
  // one of these is the session guard's bare 401, same body, same status.
  it('is a bare 401 for a wrong token, a wrong-length token, another scheme, or no token at all', async () => {
    process.env.LIBRARY_REINDEX_TOKEN = TOKEN
    const headers = [
      `Bearer ${TOKEN.slice(0, -1)}x`, // same length, wrong bytes
      'Bearer short', // shorter than the secret: a mismatch, never a throw
      `Bearer ${TOKEN}-and-then-some`, // longer
      `Basic ${Buffer.from(`x:${TOKEN}`).toString('base64')}`, // not Bearer
    ]
    for (const header of headers) {
      for (const res of [
        await request(app).post('/api/library/reindex').set('Authorization', header),
        await request(app).get('/api/library/reindex').set('Authorization', header),
      ]) {
        expect(res.status).toBe(401)
        expect(res.body).toEqual({ error: 'unauthorized' })
      }
    }
  })

  it('is disabled while LIBRARY_REINDEX_TOKEN is unset, even for a well-formed Bearer', async () => {
    expect(process.env.LIBRARY_REINDEX_TOKEN).toBeUndefined()
    const res = await request(app).post('/api/library/reindex').set('Authorization', `Bearer ${TOKEN}`)
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ error: 'unauthorized' })

    process.env.LIBRARY_REINDEX_TOKEN = ''
    const empty = await request(app).post('/api/library/reindex').set('Authorization', 'Bearer ')
    expect(empty.status).toBe(401)
  })

  it('leaves the session path alone: a cookie without CSRF is still 403, not a token hole', async () => {
    process.env.LIBRARY_REINDEX_TOKEN = TOKEN
    const { cookie } = await login()
    const res = await request(app).post('/api/library/reindex').set('Cookie', cookie)
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: 'forbidden' })
  })
})
