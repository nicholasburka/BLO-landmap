import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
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
 * The profile routes (DP-B4, DP-B5), against the real `createApp()` — the
 * session guard, the CSRF header, and the one fact the whole feature rests
 * on: **a request can only ever reach its own profile.** There is no user id
 * in any path here, so the scoping is not a check that could be forgotten —
 * it is the shape of the route. These tests are what says so out loud.
 *
 * The other half is the current-set pref being a pointer somebody can
 * actually follow: a set this reader cannot read is refused, because a bar
 * that says "Working in …" about a set it can never load is worse than one
 * that says nothing.
 */

process.env.SESSION_HMAC_SECRET =
  process.env.SESSION_HMAC_SECRET || 'test-secret-0123456789abcdef0123456789abcdef'

const { createApp } = await import('../app.js')
const { initLibraryDb, closeLibraryDb, libraryQuery } = await import('../services/libraryDb.js')
const { initLibraryBucket, closeLibraryBucket } = await import('../services/libraryBucket.js')
const { reindexCatalog } = await import('../services/libraryCatalog.js')
const { SESSION_COOKIE } = await import('../services/internalSessions.js')
const { PROFILE_DOC_MAX_BYTES } = await import('../services/profilePrefs.js')

let passwordHash: string
beforeAll(async () => {
  passwordHash = await argon2.hash('profile-pass-123', { timeCost: 2, memoryCost: 2048, parallelism: 1 })
})

function memPool(): PgPool {
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
  return new Pool() as unknown as PgPool
}

const app = createApp()
let fake: FakeS3
let dataDir: string

/** A framing the real validator accepts. */
const FRAMING = {
  layers: [{ layerId: 'combined_scores_v2', weight: 5 }],
  filters: [],
  limit: null,
  regionStates: [],
  viewport: { center: [-90.05, 35.15] as [number, number], zoom: 8 },
}

beforeEach(async () => {
  expect(await initLibraryDb(memPool())).toBe(true)
  for (const name of ['maria', 'sam']) {
    await libraryQuery(
      `INSERT INTO library_users (username, password_hash, role) VALUES ($1, $2, 'internal')`,
      [name, passwordHash],
    )
  }
  fake = new FakeS3()
  dataDir = mkdtempSync(join(tmpdir(), 'blo-profile-route-'))
  await initLibraryBucket({ client: fake as unknown as S3Client, bucket: 'test-bucket', dataDir })
  await reindexCatalog()
})

afterEach(async () => {
  await closeLibraryBucket()
  await closeLibraryDb()
  rmSync(dataDir, { recursive: true, force: true })
})

let loginIp = 0
type Auth = { cookie: string; csrf: string }
async function login(username = 'maria'): Promise<Auth> {
  const res = await request(app)
    .post('/api/login')
    .set('X-Forwarded-For', `10.97.0.${++loginIp}`)
    .send({ username, password: 'profile-pass-123' })
  expect(res.status).toBe(200)
  const setCookie: string[] = ([] as string[]).concat(res.headers['set-cookie'] ?? [])
  const cookie = setCookie.find(c => c.startsWith(`${SESSION_COOKIE}=`))
  if (!cookie) throw new Error('no session cookie set')
  return { cookie: cookie.split(';')[0], csrf: res.body.csrfToken }
}

const get = (auth: Auth, path: string) => request(app).get(path).set('Cookie', auth.cookie)
const put = (auth: Auth, path: string, body: unknown) =>
  request(app).put(path).set('Cookie', auth.cookie).set('X-CSRF-Token', auth.csrf).send(body as object)
const del = (auth: Auth, path: string) =>
  request(app).delete(path).set('Cookie', auth.cookie).set('X-CSRF-Token', auth.csrf)

/** A draft owned by whoever is logged in, which is what "work in this set"
 *  points at most of the time (DP-B1: a new set is a draft). */
async function makeDraft(auth: Auth, name = 'Infrastructure access'): Promise<string> {
  const res = await request(app)
    .post('/api/working-sets')
    .set('Cookie', auth.cookie)
    .set('X-CSRF-Token', auth.csrf)
    .send({ name, purpose: 'What bears on siting' })
  expect(res.status).toBe(201)
  return res.body.slug as string
}

describe('the guard', () => {
  it('refuses an anonymous read with a bare 401', async () => {
    const res = await request(app).get('/api/profile/prefs')
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ error: 'unauthorized' })
  })

  it('refuses an anonymous write the same way — prefs and scratch both', async () => {
    expect((await request(app).put('/api/profile/prefs').send({ currentSet: null })).status).toBe(401)
    expect((await request(app).get('/api/profile/scratch/map')).status).toBe(401)
    expect((await request(app).put('/api/profile/scratch/map').send({ state: FRAMING })).status).toBe(401)
    expect((await request(app).delete('/api/profile/scratch/map')).status).toBe(401)
  })

  it('refuses a logged-in write with no CSRF header', async () => {
    const auth = await login()
    const res = await request(app).put('/api/profile/prefs').set('Cookie', auth.cookie).send({ currentSet: null })
    expect(res.status).toBe(403)
  })
})

describe('prefs', () => {
  it('starts with no current set', async () => {
    const auth = await login()
    const res = await get(auth, '/api/profile/prefs')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ prefs: { currentSet: null } })
  })

  it('stores a choice and hands it back on the next read', async () => {
    const auth = await login()
    const slug = await makeDraft(auth)
    const written = await put(auth, '/api/profile/prefs', { currentSet: slug })
    expect(written.status).toBe(200)
    expect(written.body.prefs.currentSet).toBe(slug)
    expect((await get(auth, '/api/profile/prefs')).body.prefs.currentSet).toBe(slug)
  })

  it('clears with null', async () => {
    const auth = await login()
    const slug = await makeDraft(auth)
    await put(auth, '/api/profile/prefs', { currentSet: slug })
    expect((await put(auth, '/api/profile/prefs', { currentSet: null })).body.prefs.currentSet).toBeNull()
  })

  it('is PER USER — maria’s choice is not sam’s', async () => {
    const maria = await login('maria')
    const sam = await login('sam')
    const slug = await makeDraft(maria)
    await put(maria, '/api/profile/prefs', { currentSet: slug })
    expect((await get(sam, '/api/profile/prefs')).body.prefs.currentSet).toBeNull()
  })

  it('refuses a set this reader cannot read — including somebody else’s draft', async () => {
    const maria = await login('maria')
    const sam = await login('sam')
    const hers = await makeDraft(maria)
    const res = await put(sam, '/api/profile/prefs', { currentSet: hers })
    // 409 and not 404: the client reads a 404 from this route as "no prefs
    // route in this build" and falls silent, so the two must not collide.
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(hers)
    expect((await get(sam, '/api/profile/prefs')).body.prefs.currentSet).toBeNull()
  })

  it('refuses a body that names nothing, rather than silently doing nothing', async () => {
    const auth = await login()
    const res = await put(auth, '/api/profile/prefs', {})
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/currentSet/)
  })

  it('refuses a currentSet that is not a slug', async () => {
    const auth = await login()
    expect((await put(auth, '/api/profile/prefs', { currentSet: 42 })).status).toBe(400)
    expect((await put(auth, '/api/profile/prefs', { currentSet: '../secrets' })).status).toBe(400)
  })
})

describe('scratch', () => {
  it('is null for a surface nobody has worked on — an answer, not a 404', async () => {
    const auth = await login()
    const res = await get(auth, '/api/profile/scratch/map')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ scratch: null })
  })

  it('round-trips a map state, with the time it was written', async () => {
    const auth = await login()
    const written = await put(auth, '/api/profile/scratch/map', { state: FRAMING })
    expect(written.status).toBe(200)
    expect(written.body.scratch.surface).toBe('map')
    const read = await get(auth, '/api/profile/scratch/map')
    expect(read.body.scratch.state.layers).toEqual([{ layerId: 'combined_scores_v2', weight: 5 }])
    expect(read.body.scratch.state.viewport).toEqual({ center: [-90.05, 35.15], zoom: 8 })
    expect(Date.parse(read.body.scratch.updatedAt)).toBeGreaterThan(0)
  })

  it('overwrites IN PLACE — twenty debounced saves leave one document', async () => {
    const auth = await login()
    for (let i = 1; i <= 20; i++) await put(auth, '/api/profile/scratch/map', { state: { ...FRAMING, limit: i } })
    const keys = [...fake.objects.keys()].filter(k => k.includes('/scratch/'))
    expect(keys).toHaveLength(1)
    expect((await get(auth, '/api/profile/scratch/map')).body.scratch.state.limit).toBe(20)
  })

  it('keeps the surfaces apart', async () => {
    const auth = await login()
    await put(auth, '/api/profile/scratch/map', { state: FRAMING })
    await put(auth, '/api/profile/scratch/pane', { state: { ...FRAMING, limit: 10 } })
    expect((await get(auth, '/api/profile/scratch/map')).body.scratch.state.limit).toBeNull()
    expect((await get(auth, '/api/profile/scratch/pane')).body.scratch.state.limit).toBe(10)
  })

  it('is per user', async () => {
    const maria = await login('maria')
    const sam = await login('sam')
    await put(maria, '/api/profile/scratch/map', { state: FRAMING })
    expect((await get(sam, '/api/profile/scratch/map')).body).toEqual({ scratch: null })
  })

  it('names the two surfaces when asked for a third', async () => {
    const auth = await login()
    const res = await get(auth, '/api/profile/scratch/desk')
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/map, pane/)
  })

  it('refuses a state nothing can draw', async () => {
    const auth = await login()
    const res = await put(auth, '/api/profile/scratch/map', {
      state: { ...FRAMING, layers: [{ layerId: 'not-a-layer', weight: 5 }] },
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/unknown layer/)
  })

  it('caps the size', async () => {
    const auth = await login()
    const res = await put(auth, '/api/profile/scratch/map', {
      // Over the store's 32 kB and under the app's own 64 kB body limit, so
      // this exercises THIS cap and not `express.json`'s.
      state: { ...FRAMING, regionStates: Array.from({ length: 9000 }, () => 'TN') },
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(String(PROFILE_DOC_MAX_BYTES))
  })

  it('clears — what "Save as draft" does once the draft exists', async () => {
    const auth = await login()
    await put(auth, '/api/profile/scratch/map', { state: FRAMING })
    const cleared = await del(auth, '/api/profile/scratch/map')
    expect(cleared.status).toBe(200)
    expect(cleared.body).toEqual({ cleared: 'map' })
    expect((await get(auth, '/api/profile/scratch/map')).body).toEqual({ scratch: null })
  })
})
