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
 * Working sets API (P7-1), against the real `createApp()` — auth guard, CSRF,
 * audit wiring.
 *
 * What this file is judged on is the object model holding at the edge: a set
 * cannot name something the library does not have, a set holds no framing
 * however hard a caller pushes it in, a view with no set is untouched, and the
 * promote action makes exactly one set and points the view at it.
 */

process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'test-key-not-real'
process.env.SESSION_HMAC_SECRET =
  process.env.SESSION_HMAC_SECRET || 'test-secret-0123456789abcdef0123456789abcdef'

const { createApp } = await import('../app.js')
const { initLibraryDb, closeLibraryDb, libraryQuery } = await import('../services/libraryDb.js')
const { initLibraryBucket, closeLibraryBucket } = await import('../services/libraryBucket.js')
const { reindexCatalog } = await import('../services/libraryCatalog.js')
const { SESSION_COOKIE } = await import('../services/internalSessions.js')
const { clearTabularCache } = await import('../services/libraryTabular.js')
const { clearAnalysisInputMemo, fingerprintOf } = await import('../services/analysisInputs.js')
const { getWorkingSetTool, listWorkingSetsTool } = await import('../services/mcpTools.js')

let passwordHash: string
beforeAll(async () => {
  passwordHash = await argon2.hash('sets-pass-123', { timeCost: 2, memoryCost: 2048, parallelism: 1 })
})

function memPool(): PgPool {
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
  return new Pool() as unknown as PgPool
}

const app = createApp()
let fake: FakeS3
let dataDir: string

const SOURCE_META = {
  title: 'EPA Superfund NPL sites',
  status: 'published',
  category: 'environment',
  source: {
    provider: 'US EPA',
    access: [{ type: 'arcgis', url: 'https://services.arcgis.com/x/rest/services/NPL/FeatureServer/0' }],
    placeQuery: { by: ['point', 'county'], radiusMiles: 5 },
  },
}
const SITES_META = { title: 'Memphis candidate sites', status: 'published', category: 'land' }
const SITES_CSV = ['Name,GEOID', 'Old Rail Yard,47157'].join('\n')
const DOC_META = { title: 'A workbook PDF', status: 'published', category: 'land' }

beforeEach(async () => {
  clearTabularCache()
  clearAnalysisInputMemo()
  expect(await initLibraryDb(memPool())).toBe(true)
  await libraryQuery(
    `INSERT INTO library_users (username, password_hash, role) VALUES ('maria', $1, 'internal')`,
    [passwordHash],
  )
  // DP-B1: a second internal user and an admin, because the draft scoping is
  // the half of the lifecycle that cannot be tested with one account.
  await libraryQuery(
    `INSERT INTO library_users (username, password_hash, role) VALUES ('sam', $1, 'internal')`,
    [passwordHash],
  )
  await libraryQuery(
    `INSERT INTO library_users (username, password_hash, role) VALUES ('ada', $1, 'admin')`,
    [passwordHash],
  )
  fake = new FakeS3()
  dataDir = mkdtempSync(join(tmpdir(), 'blo-working-sets-route-'))
  await initLibraryBucket({ client: fake as unknown as S3Client, bucket: 'test-bucket', dataDir })
  fake.seed('library/sources/epa-superfund-npl/meta.json', JSON.stringify(SOURCE_META))
  fake.seed('library/datasets/memphis-sites/meta.json', JSON.stringify(SITES_META))
  fake.seed('library/datasets/memphis-sites/sites.csv', SITES_CSV)
  fake.seed('library/documents/the-workbook/meta.json', JSON.stringify(DOC_META))
  fake.seed('library/documents/the-workbook/book.txt', 'notes')
  await reindexCatalog()
})

afterEach(async () => {
  await closeLibraryBucket()
  await closeLibraryDb()
  rmSync(dataDir, { recursive: true, force: true })
})

let loginIp = 0
async function login(username = 'maria'): Promise<{ cookie: string; csrf: string }> {
  const res = await request(app)
    .post('/api/login')
    .set('X-Forwarded-For', `10.98.0.${++loginIp}`)
    .send({ username, password: 'sets-pass-123' })
  expect(res.status).toBe(200)
  const setCookie: string[] = ([] as string[]).concat(res.headers['set-cookie'] ?? [])
  const cookie = setCookie.find(c => c.startsWith(`${SESSION_COOKIE}=`))
  if (!cookie) throw new Error('no session cookie set')
  return { cookie: cookie.split(';')[0], csrf: res.body.csrfToken }
}

function post(auth: { cookie: string; csrf: string }, path: string, body: unknown) {
  return request(app).post(path).set('Cookie', auth.cookie).set('X-CSRF-Token', auth.csrf).send(body as object)
}
function put(auth: { cookie: string; csrf: string }, path: string, body: unknown) {
  return request(app).put(path).set('Cookie', auth.cookie).set('X-CSRF-Token', auth.csrf).send(body as object)
}
function get(auth: { cookie: string; csrf: string }, path: string) {
  return request(app).get(path).set('Cookie', auth.cookie)
}
function del(auth: { cookie: string; csrf: string }, path: string) {
  return request(app).delete(path).set('Cookie', auth.cookie).set('X-CSRF-Token', auth.csrf)
}

async function makeSet(auth: { cookie: string; csrf: string }, over: Record<string, unknown> = {}) {
  const res = await post(auth, '/api/working-sets', {
    name: 'Memphis redevelopment',
    purpose: 'What bears on siting',
    datasets: ['epa-superfund-npl'],
    sites: 'memphis-sites',
    ...over,
  })
  expect(res.status).toBe(201)
  return res.body.slug as string
}

/**
 * A set in the LIBRARY (DP-B1).
 *
 * `POST /api/working-sets` makes a draft now, and a draft is deliberately not
 * a catalog row — so anything that needs a row (a view pointing at it, a
 * place report scoped by name, an MCP read with no session behind it) needs
 * the set published first, and says so by calling this.
 */
async function makePublishedSet(auth: { cookie: string; csrf: string }, over: Record<string, unknown> = {}) {
  const slug = await makeSet(auth, over)
  const published = await post(auth, `/api/working-sets/${slug}/publish`, {
    purpose: 'What bears on siting',
    whatItAnswers: 'Which parcels are clear enough to redevelop',
    force: true,
  })
  expect(published.status).toBe(200)
  return slug
}

describe('the working-set routes', () => {
  it('needs a session', async () => {
    expect((await request(app).get('/api/working-sets')).status).toBe(401)
    expect((await request(app).post('/api/working-sets').send({ name: 'x' })).status).toBe(401)
  })

  it('creates a set, lists it, and reads it back with its members resolved', async () => {
    const auth = await login()
    const slug = await makeSet(auth)

    const list = await get(auth, '/api/working-sets')
    expect(list.status).toBe(200)
    expect(list.body.sets).toHaveLength(1)
    expect(list.body.sets[0]).toMatchObject({
      slug,
      name: 'Memphis redevelopment',
      purpose: 'What bears on siting',
      sites: 'memphis-sites',
      derivedCount: 0,
      savedBy: 'maria',
      views: [],
    })

    const one = await get(auth, `/api/working-sets/${slug}`)
    expect(one.status).toBe(200)
    expect(one.body.members.map((m: any) => [m.slug, m.kind])).toEqual([
      ['memphis-sites', 'dataset'],
      ['epa-superfund-npl', 'source'],
    ])
    expect(one.body.missing).toEqual([])
    // The readiness verdict rides along — the progress a set tracks is the
    // attention state of its own members, not a second vocabulary.
    expect(one.body.members[1].readiness.placeReport).toBe('runs')
  })

  it('refuses a member the library does not have, naming it', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets', { name: 'Bad set', datasets: ['never-ingested'] })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('never-ingested')
  })

  it('refuses a member that is not a dataset or a source', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets', { name: 'Bad set', datasets: ['the-workbook'] })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('not a dataset or a source')
  })

  it('refuses an anchor we do not hold — a pointer has no rows to anchor on', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets', { name: 'Bad anchor', sites: 'epa-superfund-npl' })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('anchored on have to be a dataset we hold')
  })

  it('refuses a layer that does not exist', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets', { name: 'Bad layer', layers: ['no_such_layer'] })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('no layer called')
  })

  it('takes a real registry layer id', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { layers: ['combined_scores_v2'] })
    const one = await get(auth, `/api/working-sets/${slug}`)
    expect(one.body.layers).toEqual(['combined_scores_v2'])
  })

  it('refuses a name with nothing in it', async () => {
    const auth = await login()
    expect((await post(auth, '/api/working-sets', { name: '  ' })).status).toBe(400)
    expect((await post(auth, '/api/working-sets', { name: '—' })).status).toBe(400)
  })

  /** Was §F.1's load-bearing line: a set held no framing at all. P11-1 gives
   *  a set ONE framing, through a validated `framing` key — and this case is
   *  what still stands under it. Loose framing fields at the top level are
   *  not a framing and never become one, so a caller cannot half-write a map
   *  state by scattering keys at the set. */
  it('stores no framing offered as loose top-level fields', async () => {
    const auth = await login()
    const slug = await makeSet(auth, {
      viewport: { center: [-90, 35], zoom: 9 },
      sort: 'distance',
      palette: 'viridis',
      filters: [{ column: 'x', op: 'eq', value: 'y' }],
      limit: 20,
      prompt: 'show me the brownfields',
    })
    const one = await get(auth, `/api/working-sets/${slug}`)
    for (const framing of ['viewport', 'sort', 'palette', 'filters', 'limit', 'prompt']) {
      expect(one.body[framing]).toBeUndefined()
    }
  })

  it('edits the fields it is given and leaves the rest', async () => {
    const auth = await login()
    const slug = await makeSet(auth)
    const res = await put(auth, `/api/working-sets/${slug}`, { purpose: 'Narrowed to Shelby County' })
    expect(res.status).toBe(200)
    expect(res.body.purpose).toBe('Narrowed to Shelby County')
    expect(res.body.datasets).toEqual(['memphis-sites', 'epa-superfund-npl'])
    expect(res.body.name).toBe('Memphis redevelopment')
  })

  it('an edit to something that is not a set is a 404, not a new set', async () => {
    const auth = await login()
    expect((await put(auth, '/api/working-sets/memphis-sites', { purpose: 'x' })).status).toBe(404)
    expect((await put(auth, '/api/working-sets/nothing-here', { purpose: 'x' })).status).toBe(404)
    expect((await get(auth, '/api/working-sets')).body.sets).toHaveLength(0)
  })

  it('records who made it', async () => {
    const auth = await login()
    const slug = await makeSet(auth)
    const { rows } = await libraryQuery(
      `SELECT actor, action, target FROM library_audit WHERE action = 'workingset.create'`,
    )
    expect(rows).toEqual([{ actor: 'maria', action: 'workingset.create', target: slug }])
  })
})

describe('a set and the views that present it', () => {
  async function saveView(auth: { cookie: string; csrf: string }, name: string, workingSet?: string) {
    const res = await post(auth, '/api/views', {
      name,
      state: { layers: [{ layerId: 'combined_scores_v2', weight: 1 }], viewport: { center: [-90, 35], zoom: 8 } },
      results: [],
      ...(workingSet ? { workingSet } : {}),
    })
    expect(res.status).toBe(201)
    return res.body.slug as string
  }

  it('carries several views, and `?workingSet=` is the list of them', async () => {
    const auth = await login()
    const slug = await makePublishedSet(auth)
    const framed = await saveView(auth, 'Memphis cluster', slug)
    const sorted = await saveView(auth, 'Memphis by distance', slug)
    await saveView(auth, 'Something else entirely')

    const list = await get(auth, `/api/views?workingSet=${slug}`)
    expect(list.body.views.map((v: any) => v.slug).sort()).toEqual([framed, sorted].sort())

    // And the set's own row knows, without a read per document.
    const sets = await get(auth, '/api/working-sets')
    expect(sets.body.sets[0].views.map((v: any) => v.name)).toEqual(['Memphis by distance', 'Memphis cluster'])
  })

  /**
   * Spec §F.1, approved and not negotiable: no backfill. An existing view
   * keeps a null pointer and behaves exactly as it does today — ad-hoc, not
   * legacy — and shows no broken or empty working-set affordance.
   */
  it('leaves an ad-hoc view exactly as it was', async () => {
    const auth = await login()
    const adhoc = await saveView(auth, 'Just exploring')
    const doc = await get(auth, `/api/views/${adhoc}`)
    expect(doc.status).toBe(200)
    expect(doc.body.workingSet).toBeUndefined()
    expect(doc.body.state.viewport).toEqual({ center: [-90, 35], zoom: 8 })

    const list = await get(auth, '/api/views')
    expect(list.body.views.find((v: any) => v.slug === adhoc).workingSet).toBe('')
    // And it is not in any set's list of views.
    expect((await get(auth, '/api/views?workingSet=anything')).body.views).toEqual([])
  })

  it('refuses to save a view pointing at a set that does not exist', async () => {
    const auth = await login()
    const res = await post(auth, '/api/views', {
      name: 'Pointing nowhere',
      state: {},
      results: [],
      workingSet: 'no-such-set',
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('no working set called')
  })

  it('points an existing view at a set, and un-points it again', async () => {
    const auth = await login()
    const slug = await makePublishedSet(auth)
    const adhoc = await saveView(auth, 'Just exploring')

    const pointed = await put(auth, `/api/views/${adhoc}/working-set`, { workingSet: slug })
    expect(pointed.status).toBe(200)
    expect((await get(auth, `/api/views/${adhoc}`)).body.workingSet).toBe(slug)

    const cleared = await put(auth, `/api/views/${adhoc}/working-set`, { workingSet: null })
    expect(cleared.status).toBe(200)
    expect((await get(auth, `/api/views/${adhoc}`)).body.workingSet).toBeUndefined()
  })

  it('a pointer on something that is not a view is a 404', async () => {
    const auth = await login()
    const slug = await makePublishedSet(auth)
    expect((await put(auth, `/api/views/memphis-sites/working-set`, { workingSet: slug })).status).toBe(404)
  })
})

describe('making a working set from a view', () => {
  async function saveMapView(auth: { cookie: string; csrf: string }, name: string) {
    const res = await post(auth, '/api/views', {
      name,
      state: {
        layers: [{ layerId: 'combined_scores_v2', weight: 1 }],
        pointLayers: [{ id: 'internal-memphis-sites', name: 'Memphis candidate sites' }],
        viewport: { center: [-90, 35], zoom: 8 },
        prompt: 'brownfields near transmission',
      },
      results: [],
    })
    expect(res.status).toBe(201)
    return res.body.slug as string
  }

  it('creates the set, points the view at it, and says what it took', async () => {
    const auth = await login()
    const view = await saveMapView(auth, 'Memphis exploring')

    const res = await post(auth, `/api/working-sets/from-view/${view}`, {})
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ fromView: view, name: 'Memphis exploring' })
    // The layers the view DRAWS become the set's layers; the internal layer id
    // names a held dataset, so the set gains a real member rather than only an
    // id. Everything else the view stored is framing and stays behind.
    expect(res.body.took.layers.sort()).toEqual(['combined_scores_v2', 'internal-memphis-sites'])
    expect(res.body.took.datasets).toEqual(['memphis-sites'])

    expect((await get(auth, `/api/views/${view}`)).body.workingSet).toBe(res.body.slug)
    const set = await get(auth, `/api/working-sets/${res.body.slug}`)
    expect(set.body.fromView).toBe(view)
    expect(set.body.viewport).toBeUndefined()
    expect(set.body.prompt).toBeUndefined()
  })

  it('takes a name when one is given', async () => {
    const auth = await login()
    const view = await saveMapView(auth, 'Memphis exploring')
    const res = await post(auth, `/api/working-sets/from-view/${view}`, {
      name: 'Memphis redevelopment',
      purpose: 'Which parcels can be redeveloped',
    })
    expect(res.status).toBe(201)
    expect(res.body.slug).toBe('memphis-redevelopment')
    expect((await get(auth, `/api/working-sets/${res.body.slug}`)).body.purpose).toBe(
      'Which parcels can be redeveloped',
    )
  })

  it('refuses a second set from the same view rather than leaving two claiming it', async () => {
    const auth = await login()
    const view = await saveMapView(auth, 'Memphis exploring')
    const first = await post(auth, `/api/working-sets/from-view/${view}`, {})
    expect(first.status).toBe(201)
    const again = await post(auth, `/api/working-sets/from-view/${view}`, {})
    expect(again.status).toBe(409)
    expect(again.body.workingSet).toBe(first.body.slug)
    expect((await get(auth, '/api/working-sets')).body.sets).toHaveLength(1)
  })

  it('a view that is not there is a 404 and makes nothing', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets/from-view/no-such-view', {})
    expect(res.status).toBe(404)
    expect((await get(auth, '/api/working-sets')).body.sets).toEqual([])
  })

  it('records the promotion as its own action', async () => {
    const auth = await login()
    const view = await saveMapView(auth, 'Memphis exploring')
    await post(auth, `/api/working-sets/from-view/${view}`, {})
    const { rows } = await libraryQuery(`SELECT action FROM library_audit WHERE action = 'workingset.promote'`)
    expect(rows).toHaveLength(1)
  })
})

describe('the place report, scoped to a set', () => {
  it('refuses a scope that is not a working set, with words rather than a code', async () => {
    const auth = await login()
    const res = await post(auth, '/api/library/place/report', { geoid: '13121', workingSet: 'no-such-set' })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('no working set called')
  })

  it('refuses a scope that is not even a slug before it reaches the library', async () => {
    const auth = await login()
    const res = await post(auth, '/api/library/place/report', { geoid: '13121', workingSet: 'Not A Slug!' })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('not the name of a working set')
  })

  it('refuses a set that names nothing yet, rather than answering "nothing found"', async () => {
    const auth = await login()
    // Published, because a place report scoped by name asks the LIBRARY's
    // sets — `workingSetMemberSlugs` has no reach into anybody's drafts.
    const slug = await makePublishedSet(auth, { name: 'Empty so far', datasets: [], sites: null })
    const res = await post(auth, '/api/library/place/report', { geoid: '13121', workingSet: slug })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('names no datasets yet')
  })
})

/**
 * The derived columns (P7-2).
 *
 * `derived` is never written through a route — P7-5 writes it — so these seed a
 * manifest and reindex, which also checks the thing P7-1 promised: the columns
 * survive a rebuild from the bucket alone, and a route-written row and a
 * rebuilt one are the same row.
 *
 * What this block is judged on is that there is ONE read path for a stored
 * column, and that it is honest about a column it cannot open.
 */
describe('a working set’s derived columns', () => {
  const SET_SLUG = 'memphis-redevelopment'

  function manifest(derived: unknown[]): string {
    return JSON.stringify({
      title: 'Memphis redevelopment',
      category: 'working-sets',
      status: 'published',
      purpose: 'What bears on siting',
      datasets: ['memphis-sites', 'epa-superfund-npl'],
      layers: [],
      sites: 'memphis-sites',
      derived,
      savedBy: 'maria',
      savedById: null,
      savedAt: '2026-10-04T10:00:00.000Z',
    })
  }

  const COLUMN = {
    id: 'transmission-miles',
    label: 'Miles to nearest transmission line',
    unit: 'miles',
    method: 'Nearest point on EPRI transmission lines, 2024',
    computedAt: '2026-10-05T09:00:00.000Z',
  }

  async function seed(derived: unknown[]): Promise<void> {
    fake.seed(`library/working-sets/${SET_SLUG}/meta.json`, manifest(derived))
    await reindexCatalog()
  }

  it('needs a session', async () => {
    expect((await request(app).get(`/api/working-sets/${SET_SLUG}/columns`)).status).toBe(401)
  })

  it('serves a column stored on the manifest, keyed by county', async () => {
    const auth = await login()
    await seed([{ ...COLUMN, values: { '47157': 1.4, '28033': 6.2 } }])

    const res = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(res.status).toBe(200)
    expect(res.body.slug).toBe(SET_SLUG)
    expect(res.body.unreadable).toEqual([])
    expect(res.body.columns).toHaveLength(1)
    expect(res.body.columns[0]).toMatchObject({
      id: 'transmission-miles',
      label: 'Miles to nearest transmission line',
      unit: 'miles',
      method: 'Nearest point on EPRI transmission lines, 2024',
      computedAt: '2026-10-05T09:00:00.000Z',
      values: { '47157': 1.4, '28033': 6.2 },
      rows: 2,
      storedAt: 'manifest',
    })
  })

  it('serves a column stored as a FILE beside the manifest — the reason a set is a directory', async () => {
    const auth = await login()
    fake.seed(
      `library/working-sets/${SET_SLUG}/derived/transmission-miles.json`,
      JSON.stringify({ '47157': 1.4, '1001': 9 }),
    )
    await seed([{ ...COLUMN, file: 'derived/transmission-miles.json' }])

    const res = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(res.status).toBe(200)
    expect(res.body.columns[0].values).toEqual({ '47157': 1.4, '01001': 9 })
    expect(res.body.columns[0].rows).toBe(2)
    expect(res.body.columns[0].storedAt).toBe(
      `library/working-sets/${SET_SLUG}/derived/transmission-miles.json`,
    )
    expect(res.body.unreadable).toEqual([])
  })

  it('reports a column it cannot open rather than dropping it', async () => {
    const auth = await login()
    await seed([{ ...COLUMN, file: 'derived/never-written.json' }])

    const res = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(res.status).toBe(200)
    expect(res.body.unreadable).toEqual(['transmission-miles'])
    // Still listed, with its name and a count of 0 — P6-23's rule.
    expect(res.body.columns[0].label).toBe('Miles to nearest transmission line')
    expect(res.body.columns[0].rows).toBe(0)
  })

  it('refuses a column pointing outside the set’s own directory', async () => {
    const auth = await login()
    await seed([{ ...COLUMN, file: '../../documents/the-workbook/book.txt' }])

    const res = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(res.status).toBe(200)
    expect(res.body.unreadable).toEqual(['transmission-miles'])
    expect(res.body.columns[0].rows).toBe(0)
  })

  it('answers with no columns for a set that has none, which is every set today', async () => {
    const auth = await login()
    const slug = await makeSet(auth)
    const res = await get(auth, `/api/working-sets/${slug}/columns`)
    expect(res.status).toBe(200)
    expect(res.body.columns).toEqual([])
    expect(res.body.unreadable).toEqual([])
  })

  it('404s for a slug that is not a working set', async () => {
    const auth = await login()
    expect((await get(auth, '/api/working-sets/no-such-set/columns')).status).toBe(404)
    // A real entry of another kind is still not a set.
    expect((await get(auth, '/api/working-sets/memphis-sites/columns')).status).toBe(404)
  })

  it('counts the same columns the list row counts — one object, two readings', async () => {
    const auth = await login()
    await seed([
      { ...COLUMN, values: { '47157': 1.4 } },
      { id: 'brownfields-5mi', label: 'Brownfields within 5 miles', unit: 'count', values: { '47157': 3 } },
    ])

    const list = await get(auth, '/api/working-sets')
    const row = list.body.sets.find((s: any) => s.slug === SET_SLUG)
    const columns = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(row.derivedCount).toBe(2)
    expect(columns.body.columns).toHaveLength(row.derivedCount)
  })

  it('keeps the columns through an EDIT of the set — adding a dataset must not discard a number', async () => {
    const auth = await login()
    await seed([{ ...COLUMN, values: { '47157': 1.4 } }])

    const edited = await put(auth, `/api/working-sets/${SET_SLUG}`, {
      datasets: ['memphis-sites', 'epa-superfund-npl', 'the-workbook'].slice(0, 2),
    })
    expect(edited.status).toBe(200)
    const res = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(res.body.columns[0].values).toEqual({ '47157': 1.4 })
  })
})

// --- P7-5: proximity between two layers -------------------------------------

/**
 * Whether a stored column still stands (P7-6).
 *
 * Seeded onto a manifest, like the block above, because a result is a stored
 * document and the question is what a READER is told about it. The thing this
 * block is judged on: a stale column comes back with its values and a sentence,
 * never hidden and never silently refreshed, and it carries the arguments a
 * re-run needs so the offer can be made where the number is read.
 */
describe('a derived column says whether it still stands (P7-6)', () => {
  const SET_SLUG = 'memphis-redevelopment'

  function manifest(derived: unknown[]): string {
    return JSON.stringify({
      title: 'Memphis redevelopment',
      category: 'working-sets',
      status: 'published',
      purpose: 'What bears on siting',
      datasets: ['memphis-sites', 'epa-superfund-npl'],
      layers: [],
      sites: 'memphis-sites',
      derived,
      savedBy: 'maria',
      savedById: null,
      savedAt: '2026-10-04T10:00:00.000Z',
    })
  }

  /** A column as P7-6 writes one, over the fixture's own sites table. */
  function column(over: Record<string, unknown> = {}, inputs?: unknown) {
    return {
      id: 'transmission-miles',
      label: 'Miles to nearest transmission line',
      unit: 'miles',
      method: 'Great-circle miles from 1 row to the nearest of 2 features',
      computedAt: '2026-10-05T09:00:00.000Z',
      values: { '47157': 1.4 },
      analysis: {
        type: 'proximity',
        from: 'memphis-sites',
        to: 'internal-transmission',
        within: 10,
        columns: ['transmission-miles'],
        rowsFile: 'derived/transmission-miles.rows.json',
        rows: 1,
        measured: 1,
        targets: 2,
        by: 'maria',
        at: '2026-10-05T09:00:00.000Z',
        inputs,
      },
      ...over,
    }
  }

  async function seed(derived: unknown[]): Promise<void> {
    fake.seed(`library/working-sets/${SET_SLUG}/meta.json`, manifest(derived))
    await reindexCatalog()
  }

  /** The version of the fixture's sites table as it actually stands. */
  function sitesInput(over: Record<string, unknown> = {}) {
    return {
      slug: 'memphis-sites',
      role: 'from',
      file: 'sites.csv',
      bytes: Buffer.byteLength(SITES_CSV),
      keys: '',
      content: fingerprintOf(SITES_CSV),
      at: '',
      ...over,
    }
  }

  it('says FRESH, with no note, when the input is byte-identical', async () => {
    const auth = await login()
    await seed([column({}, [sitesInput()])])

    const res = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(res.status).toBe(200)
    expect(res.body.columns[0]).toMatchObject({ freshness: 'fresh', staleNote: '', type: 'proximity', by: 'maria' })
    expect(res.body.columns[0].inputs).toEqual([
      { slug: 'memphis-sites', role: 'from', verdict: 'fresh', reason: '' },
    ])
  })

  it('says STALE and STILL SERVES THE VALUES when the input has changed', async () => {
    const auth = await login()
    await seed([column({}, [sitesInput({ content: 'ffffffffffffffff' })])])

    const res = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(res.status).toBe(200)
    const col = res.body.columns[0]
    expect(col.freshness).toBe('stale')
    expect(col.staleNote).toContain('“memphis-sites”')
    expect(col.staleNote).toContain('may have drifted')
    // The load-bearing half: labelled, not withheld. A published story quoting
    // 1.4 miles must still find 1.4 miles here, with the caveat beside it.
    expect(col.values).toEqual({ '47157': 1.4 })
    expect(col.rows).toBe(1)
    expect(res.body.unreadable).toEqual([])
  })

  it('offers the re-run, with the arguments the stored record already holds', async () => {
    const auth = await login()
    await seed([column({}, [sitesInput({ bytes: 1 })])])

    const res = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(res.body.columns[0].rerun).toEqual({
      type: 'proximity',
      from: 'memphis-sites',
      to: 'internal-transmission',
      within: 10,
    })
  })

  it('says UNKNOWN for a column written before versions were recorded', async () => {
    const auth = await login()
    await seed([column()])

    const res = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(res.body.columns[0].freshness).toBe('unknown')
    expect(res.body.columns[0].staleNote).toContain('before its inputs were recorded')
    expect(res.body.columns[0].values).toEqual({ '47157': 1.4 })
  })

  it('says UNKNOWN, and offers no re-run, for a column with no analysis at all', async () => {
    const auth = await login()
    await seed([{ id: 'hand-written', label: 'By hand', unit: '', values: { '47157': 2 } }])

    const res = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(res.body.columns[0]).toMatchObject({ freshness: 'unknown', type: '', by: '', rerun: null })
    expect(res.body.columns[0].values).toEqual({ '47157': 2 })
  })

  it('is STALE when the input has left the library, naming it', async () => {
    const auth = await login()
    await seed([column({}, [sitesInput({ slug: 'archived-away' })])])

    const res = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(res.body.columns[0].freshness).toBe('stale')
    expect(res.body.columns[0].staleNote).toContain('no longer in the library')
  })

  it('checks one run once, however many columns it wrote', async () => {
    const auth = await login()
    // Two columns, one analysis — the distance and the count. Asking the same
    // question of the bucket twice per page load is the cost this avoids.
    const analysis = column({}, [sitesInput()]).analysis
    await seed([
      { ...column({}, [sitesInput()]) },
      { ...column({ id: 'transmission-within-10mi', unit: 'count', values: { '47157': 1 } }, [sitesInput()]), analysis },
    ])

    const res = await get(auth, `/api/working-sets/${SET_SLUG}/columns`)
    expect(res.body.columns).toHaveLength(2)
    expect(res.body.columns.map((c: any) => c.freshness)).toEqual(['fresh', 'fresh'])
  })
})

describe('POST /api/working-sets/:slug/proximity', () => {
  /** A point table and a line layer, which is the spec's headline case:
   *  "distance from site to development", "brownfields in connection to
   *  transmission lines". Two Memphis rows in one county, one unlocated. */
  const PROX_SITES_CSV = [
    'name,lat,lng,GEOID',
    'xAI supercomputer,35.060080,-90.152192,47157',
    'TVA Allen Plant,35.065000,-90.140000,47157',
    'Coherent Richmond,37.540700,-77.436000,51760',
    'MP Materials Fort Worth,,,',
  ].join('\n')

  const PROX_SITES_META = {
    title: 'Redevelopment sites',
    status: 'published',
    category: 'land',
    layer: {
      geometry: 'point',
      name: 'Redevelopment sites',
      file: 'sites.csv',
      latKey: 'lat',
      lngKey: 'lng',
      labelKey: 'name',
      popupFields: [],
    },
  }

  const LINES_META = {
    title: 'Transmission lines',
    status: 'published',
    category: 'network',
    layer: {
      geometry: 'line',
      name: 'Transmission lines',
      file: 'lines.geojson',
      pathKey: '_path',
      labelKey: 'NAME',
      popupFields: ['OWNER'],
      color: '#2b6cb0',
    },
  }

  const LINES_GEOJSON = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { NAME: 'Allen–Southaven 500kV', OWNER: 'TVA' },
        geometry: { type: 'LineString', coordinates: [[-90.1, 34.9], [-90.1, 35.3]] },
      },
    ],
  })

  async function seedProximity(): Promise<void> {
    fake.seed('library/datasets/redevelopment-sites/meta.json', JSON.stringify(PROX_SITES_META))
    fake.seed('library/datasets/redevelopment-sites/sites.csv', PROX_SITES_CSV)
    fake.seed('library/datasets/transmission/meta.json', JSON.stringify(LINES_META))
    fake.seed('library/datasets/transmission/lines.geojson', LINES_GEOJSON)
    await reindexCatalog()
    clearTabularCache()
  }

  async function proximitySet(auth: { cookie: string; csrf: string }): Promise<string> {
    await seedProximity()
    return makeSet(auth, {
      datasets: ['transmission'],
      layers: ['internal-transmission'],
      sites: 'redevelopment-sites',
    })
  }

  it('writes a column both interfaces read, from one computation', async () => {
    const auth = await login()
    const slug = await proximitySet(auth)

    const res = await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ reused: false, from: 'redevelopment-sites', to: 'internal-transmission' })
    expect(res.body.columns).toEqual([
      { id: 'miles-to-transmission', label: 'Miles to nearest Transmission lines', unit: 'miles', counties: 2 },
    ])
    expect(res.body.stats).toMatchObject({ rows: 4, measured: 3, withoutPoint: 1, counties: 2 })

    // The same column, through the ONE read P7-2 built for both interfaces.
    const columns = await get(auth, `/api/working-sets/${slug}/columns`)
    expect(columns.body.columns).toHaveLength(1)
    expect(columns.body.columns[0].unit).toBe('miles')
    expect(Object.keys(columns.body.columns[0].values).sort()).toEqual(['47157', '51760'])
    expect(columns.body.columns[0].rows).toBe(2)
    expect(columns.body.unreadable).toEqual([])
  })

  it('counts features within n miles as a second column', async () => {
    const auth = await login()
    const slug = await proximitySet(auth)

    const res = await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission', within: 5 })
    expect(res.status).toBe(200)
    expect(res.body.columns.map((c: any) => c.id)).toEqual([
      'miles-to-transmission',
      'miles-to-transmission-within-5mi',
    ])

    const columns = await get(auth, `/api/working-sets/${slug}/columns`)
    expect(columns.body.columns.map((c: any) => c.unit)).toEqual(['miles', 'count'])
    expect(columns.body.columns[1].values['47157']).toBe(1)
    // Richmond reaches nothing: zero is the finding, not a missing value.
    expect(columns.body.columns[1].values['51760']).toBe(0)
  })

  it('reuses an unchanged run and says so', async () => {
    const auth = await login()
    const slug = await proximitySet(auth)

    const first = await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })
    const second = await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })
    expect(second.status).toBe(200)
    expect(second.body.reused).toBe(true)
    expect(second.body.computedAt).toBe(first.body.computedAt)
    expect(second.body.perRow).toEqual(first.body.perRow)
  })

  it('says in the response WHICH it did — served or computed (P7-6)', async () => {
    const auth = await login()
    const slug = await proximitySet(auth)

    const first = await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })
    expect(first.body).toMatchObject({ served: 'computed', freshness: 'fresh', staleNote: '' })

    // The claim the owner cares about, in the response rather than inferred:
    // this one cost nothing.
    const second = await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })
    expect(second.body).toMatchObject({ served: 'stored', freshness: 'fresh', staleNote: '' })
  })

  it('recomputes a stale result and carries the reason back (P7-6)', async () => {
    const auth = await login()
    const slug = await proximitySet(auth)
    await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })

    // One more site in the table that was measured.
    fake.seed(
      'library/datasets/redevelopment-sites/sites.csv',
      `${PROX_SITES_CSV}\nNew Site,35.07,-90.11,47157`,
    )
    await reindexCatalog()
    clearTabularCache()
    clearAnalysisInputMemo()

    const res = await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })
    expect(res.status).toBe(200)
    expect(res.body.served).toBe('computed')
    expect(res.body.staleNote).toContain('“redevelopment-sites” has changed')
    expect(res.body.stats.rows).toBe(5)
  })

  it('audits a computation and not a serve, and says why it recomputed (P7-6)', async () => {
    const auth = await login()
    const slug = await proximitySet(auth)

    await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })
    await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })
    const after = await libraryQuery(
      `SELECT detail FROM library_audit WHERE action = 'workingset.proximity' ORDER BY id`,
    )
    // One row, not two: a serve is not an event.
    expect(after.rows).toHaveLength(1)
    expect(after.rows[0].detail.recomputedBecause).toBeUndefined()

    fake.seed('library/datasets/redevelopment-sites/sites.csv', `${PROX_SITES_CSV}\nNew Site,35.07,-90.11,47157`)
    await reindexCatalog()
    clearTabularCache()
    clearAnalysisInputMemo()
    await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })

    const forced = await libraryQuery(
      `SELECT detail FROM library_audit WHERE action = 'workingset.proximity' ORDER BY id`,
    )
    expect(forced.rows).toHaveLength(2)
    expect(forced.rows[1].detail.recomputedBecause).toContain('“redevelopment-sites” has changed')
  })

  it('serves the per-row numbers back, which is what a story quotes', async () => {
    const auth = await login()
    const slug = await proximitySet(auth)
    await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })

    const res = await get(auth, `/api/working-sets/${slug}/proximity`)
    expect(res.status).toBe(200)
    expect(res.body.analyses).toHaveLength(1)
    expect(res.body.analyses[0].analysis).toMatchObject({
      type: 'proximity',
      from: 'redevelopment-sites',
      to: 'internal-transmission',
      by: 'maria',
    })
    const xai = res.body.analyses[0].rows.find((r: any) => r.label === 'xAI supercomputer')
    expect(xai.nearest).toBe('Allen–Southaven 500kV')
    expect(xai.miles).toBeCloseTo(2.95, 1)
  })

  it('audits the run, and does NOT audit a reuse — nothing happened', async () => {
    const auth = await login()
    const slug = await proximitySet(auth)
    await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })
    await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })

    const { rows } = await libraryQuery<{ action: string; target: string }>(
      `SELECT action, target FROM library_audit WHERE action = 'workingset.proximity'`,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].target).toBe(slug)
  })

  it('refuses a layer the set does not name, with a sentence', async () => {
    const auth = await login()
    await seedProximity()
    const slug = await makeSet(auth, { datasets: ['epa-superfund-npl'], sites: 'redevelopment-sites', layers: [] })

    const res = await post(auth, `/api/working-sets/${slug}/proximity`, { to: 'internal-transmission' })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('is not a layer this working set names')
  })

  it('refuses an unknown set by name, rather than 404 with nothing to read', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets/no-such-set/proximity', { to: 'internal-transmission' })
    expect(res.status).toBe(404)
    expect(res.body.error).toBe('There is no working set called “no-such-set”.')
  })

  it('refuses past the ceiling with a 413 naming the local pass', async () => {
    const auth = await login()
    await seedProximity()
    const header = 'name,lat,lng,GEOID\n'
    const rows = Array.from(
      { length: 6_000 },
      (_, i) => `Brownfield ${i},${35 + (i % 90) / 1000},${-90 - (i % 90) / 1000},47157`,
    ).join('\n')
    fake.seed(
      'library/datasets/brownfields/meta.json',
      JSON.stringify({ title: 'Brownfields', status: 'published', category: 'land' }),
    )
    fake.seed('library/datasets/brownfields/b.csv', header + rows)
    await reindexCatalog()
    clearTabularCache()
    const slug = await makeSet(auth, {
      datasets: ['transmission', 'brownfields'],
      layers: ['internal-transmission'],
      sites: 'redevelopment-sites',
    })

    const res = await post(auth, `/api/working-sets/${slug}/proximity`, {
      from: 'brownfields',
      to: 'internal-transmission',
    })
    expect(res.status).toBe(413)
    expect(res.body.error).toContain('6,000 rows is a batch job, not a request')
    expect(res.body.error).toContain('npm run library -- proximity')

    // Nothing was written, and nothing was audited.
    const columns = await get(auth, `/api/working-sets/${slug}/columns`)
    expect(columns.body.columns).toEqual([])
  })

  it('needs a session, like every other working-set route', async () => {
    const res = await request(app)
      .post('/api/working-sets/memphis-redevelopment/proximity')
      .send({ to: 'internal-transmission' })
    expect(res.status).toBe(401)
  })

  it('needs the CSRF token', async () => {
    const auth = await login()
    const slug = await proximitySet(auth)
    const res = await request(app)
      .post(`/api/working-sets/${slug}/proximity`)
      .set('Cookie', auth.cookie)
      .send({ to: 'internal-transmission' })
    expect(res.status).toBe(403)
  })
})

// --- P7-8: a weighted index over the set's layers ----------------------------

describe('POST /api/working-sets/:slug/composite', () => {
  /** Two county layers with a real spread and a deliberate gap: the workbook's
   *  political efficacy question in miniature. */
  const VOTES_CSV = ['GEOID,registered_pct', '47157,61.4', '51760,72.8', '04019,44.1', '13121,80.2'].join('\n')
  const TURNOUT_CSV = ['GEOID,turnout_pct', '47157,48.2', '51760,66.0', '13121,70.9'].join('\n')

  function countyMeta(title: string, file: string, valueKey: string) {
    return {
      title,
      status: 'published',
      category: 'equity',
      layer: {
        geometry: 'county',
        name: title,
        file,
        geoKey: 'GEOID',
        valueKey,
        dataType: 'percentage',
        unit: '%',
        direction: 'higher_better',
      },
    }
  }

  const TERMS = [
    { layer: 'internal-votes', weight: 6, direction: 'higher_better' },
    { layer: 'internal-turnout', weight: 4, direction: 'higher_better' },
  ]

  async function indexSet(auth: { cookie: string; csrf: string }): Promise<string> {
    fake.seed('library/datasets/votes/meta.json', JSON.stringify(countyMeta('Black voter registration', 'votes.csv', 'registered_pct')))
    fake.seed('library/datasets/votes/votes.csv', VOTES_CSV)
    fake.seed('library/datasets/turnout/meta.json', JSON.stringify(countyMeta('Local election turnout', 'turnout.csv', 'turnout_pct')))
    fake.seed('library/datasets/turnout/turnout.csv', TURNOUT_CSV)
    await reindexCatalog()
    clearTabularCache()
    clearAnalysisInputMemo()
    return makeSet(auth, {
      datasets: ['votes', 'turnout'],
      layers: ['internal-votes', 'internal-turnout'],
    })
  }

  it('writes one column both interfaces read, and says what it is a layer of', async () => {
    const auth = await login()
    const slug = await indexSet(auth)

    const res = await post(auth, `/api/working-sets/${slug}/composite`, {
      label: 'Political efficacy',
      terms: TERMS,
    })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      set: slug,
      column: 'political-efficacy',
      label: 'Political efficacy',
      served: 'computed',
      freshness: 'fresh',
      counties: 4,
      complete: 3,
      partial: 1,
      layerId: `internal-${slug}~political-efficacy`,
    })
    // The formula comes back canonical, and the scale each term used with it.
    expect(res.body.terms.map((t: any) => t.layer)).toEqual(['internal-turnout', 'internal-votes'])
    expect(res.body.scales).toHaveLength(2)

    // And it is immediately on the one reader both interfaces use.
    const columns = await get(auth, `/api/working-sets/${slug}/columns`)
    expect(columns.body.columns).toHaveLength(1)
    expect(columns.body.columns[0]).toMatchObject({
      id: 'political-efficacy',
      unit: 'index',
      type: 'composite',
      by: 'maria',
      freshness: 'fresh',
      layerId: `internal-${slug}~political-efficacy`,
    })
    expect(columns.body.columns[0].values['13121']).toBe(100)
  })

  it('offers a re-run whose arguments are the saved formula — P7-6’s widened rerunOf', async () => {
    const auth = await login()
    const slug = await indexSet(auth)
    await post(auth, `/api/working-sets/${slug}/composite`, { label: 'Political efficacy', terms: TERMS })

    const columns = await get(auth, `/api/working-sets/${slug}/columns`)
    // P7-6 shipped `rerun: null` for anything that was not proximity-shaped.
    expect(columns.body.columns[0].rerun).toEqual({
      type: 'composite',
      terms: [
        { layer: 'internal-turnout', weight: 4, direction: 'higher_better' },
        { layer: 'internal-votes', weight: 6, direction: 'higher_better' },
      ],
    })

    // And pressing it reproduces the same numbers.
    const before = columns.body.columns[0].values
    const again = await post(auth, `/api/working-sets/${slug}/composite`, {
      label: 'Political efficacy',
      id: 'political-efficacy',
      terms: columns.body.columns[0].rerun.terms,
      recompute: true,
    })
    expect(again.status).toBe(200)
    const after = await get(auth, `/api/working-sets/${slug}/columns`)
    expect(after.body.columns[0].values).toEqual(before)
  })

  it('serves the stored index on a second ask, and audits only the computation', async () => {
    const auth = await login()
    const slug = await indexSet(auth)
    const first = await post(auth, `/api/working-sets/${slug}/composite`, { label: 'Political efficacy', terms: TERMS })
    // The same formula typed in the other order is the same formula.
    const second = await post(auth, `/api/working-sets/${slug}/composite`, {
      label: 'Political efficacy',
      terms: [...TERMS].reverse(),
    })
    expect(first.body.served).toBe('computed')
    expect(second.body.served).toBe('stored')
    expect(second.body.reused).toBe(true)

    const rows = await libraryQuery(`SELECT detail FROM library_audit WHERE action = 'workingset.composite' ORDER BY id`)
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0].detail).toMatchObject({
      column: 'political-efficacy',
      label: 'Political efficacy',
      counties: 4,
    })
    expect(rows.rows[0].detail.terms).toEqual(['internal-turnout:4:higher_better', 'internal-votes:6:higher_better'])
  })

  it('lists the set’s indices with their formulas and their standing', async () => {
    const auth = await login()
    const slug = await indexSet(auth)
    await post(auth, `/api/working-sets/${slug}/composite`, { label: 'Political efficacy', terms: TERMS })

    const res = await get(auth, `/api/working-sets/${slug}/composite`)
    expect(res.status).toBe(200)
    expect(res.body.indices).toHaveLength(1)
    expect(res.body.indices[0]).toMatchObject({ column: 'political-efficacy', label: 'Political efficacy' })
    expect(res.body.indices[0].analysis.scales).toHaveLength(2)
    expect(res.body.indices[0].freshness.verdict).toBe('fresh')
    expect((await get(auth, '/api/working-sets/no-such-set/composite')).status).toBe(404)
  })

  it('relays the definition’s own refusal as a 400, writing nothing', async () => {
    const auth = await login()
    const slug = await indexSet(auth)
    const res = await post(auth, `/api/working-sets/${slug}/composite`, {
      label: 'Political efficacy',
      terms: [{ layer: 'internal-votes', weight: 1, direction: 'higher_better' }],
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('An index needs at least 2 layers')
    expect((await get(auth, `/api/working-sets/${slug}/columns`)).body.columns).toEqual([])
  })

  it('relays the ceiling as a 413 naming the local pass, writing nothing', async () => {
    const auth = await login()
    const slug = await indexSet(auth)
    process.env.COMPOSITE_BYTES_BUDGET = '10'
    try {
      const res = await post(auth, `/api/working-sets/${slug}/composite`, { label: 'Political efficacy', terms: TERMS })
      expect(res.status).toBe(413)
      expect(res.body.error).toContain('npm run library -- index')
      expect(res.body.error).toContain('The layer count alone cannot see this')
    } finally {
      delete process.env.COMPOSITE_BYTES_BUDGET
    }
    expect((await get(auth, `/api/working-sets/${slug}/columns`)).body.columns).toEqual([])
  })

  it('refuses a set that does not exist with a sentence, not a bare 404', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets/no-such-set/composite', { label: 'x', terms: TERMS })
    expect(res.status).toBe(404)
    expect(res.body.error).toBe('There is no working set called “no-such-set”.')
  })

  it('needs a session, like every other working-set route', async () => {
    const res = await request(app)
      .post('/api/working-sets/memphis-redevelopment/composite')
      .send({ label: 'x', terms: TERMS })
    expect(res.status).toBe(401)
  })

  it('needs the CSRF token', async () => {
    const auth = await login()
    const slug = await indexSet(auth)
    const res = await request(app)
      .post(`/api/working-sets/${slug}/composite`)
      .set('Cookie', auth.cookie)
      .send({ label: 'x', terms: TERMS })
    expect(res.status).toBe(403)
  })
})

describe('a set carries its own framing (P11-1)', () => {
  const FRAMING = {
    layers: [{ layerId: 'combined_scores_v2', weight: 3, direction: 'higher_better' }],
    regionStates: ['MS'],
    viewport: { center: [-90.1, 32.3], zoom: 6 },
  }

  it('stores a framing and hands it back on the set itself', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { framing: FRAMING })
    const one = await get(auth, `/api/working-sets/${slug}`)
    expect(one.body.framing.layers).toEqual([
      { layerId: 'combined_scores_v2', weight: 3, direction: 'higher_better' },
    ])
    // The viewport is the half a view keeps and MCP never had: where the map
    // was is part of a framing, which is the point of the whole field.
    expect(one.body.framing.viewport).toEqual({ center: [-90.1, 32.3], zoom: 6 })
    expect(one.body.framing.regionStates).toEqual(['MS'])
  })

  it('keeps no prompt — a set is a resting state, not a question', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { framing: { ...FRAMING, prompt: 'where are the brownfields' } })
    const one = await get(auth, `/api/working-sets/${slug}`)
    expect(one.body.framing.prompt).toBeUndefined()
  })

  it('refuses a framing naming a layer the map does not have', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets', {
      name: 'Bad framing',
      framing: { layers: [{ layerId: 'not_a_layer', weight: 1 }] },
    })
    expect(res.status).toBe(400)
    // The same vocabulary a saved view's state is refused in — one validator.
    expect(res.body.error).toMatch(/unknown layer: not_a_layer/)
  })

  it('refuses a framing that is not a map state at all', async () => {
    const auth = await login()
    for (const framing of ['a string', 42, []]) {
      const res = await post(auth, '/api/working-sets', { name: `Bad ${String(framing)}`, framing })
      expect(res.status, JSON.stringify(framing)).toBe(400)
    }
  })

  it('leaves the framing alone on an edit that does not mention it', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { framing: FRAMING })
    await put(auth, `/api/working-sets/${slug}`, { purpose: 'Narrowed' })
    const one = await get(auth, `/api/working-sets/${slug}`)
    expect(one.body.framing.layers).toHaveLength(1)
    expect(one.body.purpose).toBe('Narrowed')
  })

  it('clears the framing when an edit sends null', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { framing: FRAMING })
    const res = await put(auth, `/api/working-sets/${slug}`, { framing: null })
    expect(res.status).toBe(200)
    const one = await get(auth, `/api/working-sets/${slug}`)
    expect(one.body.framing).toBeUndefined()
  })

  it('keeps the framing off the LIST, the way derived columns are counted', async () => {
    const auth = await login()
    await makeSet(auth, { framing: FRAMING })
    const list = await get(auth, '/api/working-sets')
    expect(list.body.sets.length).toBeGreaterThan(0)
    for (const row of list.body.sets) {
      expect(row.framing).toBeUndefined()
    }
  })
})

/**
 * MW-5. Two gaps §F noted and this ticket closes: a framing had no field for
 * the record a pane's view started on, and the validator above refused the
 * one case "Save as working set" exists for — a point-only pane with nothing
 * scored (MW-4's bare start).
 */
describe('a framing remembers the record it started on (MW-5)', () => {
  const FRAMING = {
    layers: [{ layerId: 'combined_scores_v2', weight: 3, direction: 'higher_better' }],
    regionStates: ['MS'],
    viewport: { center: [-90.1, 32.3], zoom: 6 },
  }
  const FOCUS = { layerId: 'internal-sites', label: 'Old Rail Yard' }

  it('stores a focus and hands it back on the set itself', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { framing: { ...FRAMING, focus: FOCUS } })
    const one = await get(auth, `/api/working-sets/${slug}`)
    expect(one.body.framing.focus).toEqual(FOCUS)
  })

  it('carries no focus when the framing names none', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { framing: FRAMING })
    const one = await get(auth, `/api/working-sets/${slug}`)
    expect(one.body.framing.focus).toBeUndefined()
  })

  it('treats an explicit null the same as none at all', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { framing: { ...FRAMING, focus: null } })
    const one = await get(auth, `/api/working-sets/${slug}`)
    expect(one.body.framing.focus).toBeUndefined()
  })

  it('refuses a focus missing a label', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets', {
      name: 'Bad focus',
      framing: { ...FRAMING, focus: { layerId: 'internal-sites' } },
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/focus\.label must be a string/)
  })

  it('refuses a focus whose layerId is not a string', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets', {
      name: 'Bad focus',
      framing: { ...FRAMING, focus: { layerId: 42, label: 'Old Rail Yard' } },
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/focus\.layerId must be a string/)
  })

  it('refuses a label over 160 characters', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets', {
      name: 'Bad focus',
      framing: { ...FRAMING, focus: { layerId: 'internal-sites', label: 'x'.repeat(161) } },
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/focus\.label: at most 160 characters/)
  })

  it('round-trips a focus through an edit, same as the rest of a framing', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { framing: { ...FRAMING, focus: FOCUS } })
    const moved = { layerId: 'internal-sites', label: 'New Rail Yard' }
    await put(auth, `/api/working-sets/${slug}`, { framing: { ...FRAMING, focus: moved } })
    const one = await get(auth, `/api/working-sets/${slug}`)
    expect(one.body.framing.focus).toEqual(moved)
  })

  /**
   * The scenario this whole ticket is for: a pane opened on a point layer
   * with the index off (MW-4) has nothing scored at all. The validator above
   * refused that before MW-5 — "a map view needs at least one layer" — which
   * would have 400'd on exactly the view "Save as working set" exists to
   * capture.
   */
  it('accepts a framing with nothing scored — the bare point-only pane (MW-4)', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { framing: { layers: [], regionStates: [], focus: FOCUS } })
    const one = await get(auth, `/api/working-sets/${slug}`)
    expect(one.body.framing.layers).toEqual([])
    expect(one.body.framing.focus).toEqual(FOCUS)
  })

  it('still refuses a framing that is not a map state at all, with nothing scored or not', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets', { name: 'Still bad', framing: { regionStates: 'MS' } })
    expect(res.status).toBe(400)
  })
})

/**
 * P10-5 — a derived column can be changed, not only added.
 *
 * Modification was add-only on every surface: the same formula returned the
 * stored column, a different one made a NEW one, and nothing could rename or
 * delete. A conversation that iterated on a formula left dead columns behind
 * it against a cap of 24 — dev carries two from exactly that.
 */
describe('changing a derived column (P10-5)', () => {
  const VOTES_CSV = ['GEOID,registered_pct', '47157,61.4', '51760,72.8', '04019,44.1', '13121,80.2'].join('\n')
  const TURNOUT_CSV = ['GEOID,turnout_pct', '47157,48.2', '51760,66.0', '13121,70.9'].join('\n')

  function countyMeta(title: string, file: string, valueKey: string) {
    return {
      title,
      status: 'published',
      category: 'equity',
      layer: { geometry: 'county', name: title, file, geoKey: 'GEOID', valueKey, unit: 'percent', direction: 'higher_better' },
    }
  }

  const TERMS = [
    { layer: 'internal-votes', weight: 6, direction: 'higher_better' },
    { layer: 'internal-turnout', weight: 4, direction: 'higher_better' },
  ]

  async function setWithIndex(auth: { cookie: string; csrf: string }): Promise<string> {
    fake.seed('library/datasets/votes/meta.json', JSON.stringify(countyMeta('Black voter registration', 'votes.csv', 'registered_pct')))
    fake.seed('library/datasets/votes/votes.csv', VOTES_CSV)
    fake.seed('library/datasets/turnout/meta.json', JSON.stringify(countyMeta('Local election turnout', 'turnout.csv', 'turnout_pct')))
    fake.seed('library/datasets/turnout/turnout.csv', TURNOUT_CSV)
    await reindexCatalog()
    clearTabularCache()
    clearAnalysisInputMemo()
    const slug = await makeSet(auth, { datasets: ['votes', 'turnout'], layers: ['internal-votes', 'internal-turnout'] })
    const made = await post(auth, `/api/working-sets/${slug}/composite`, { label: 'Political efficacy', terms: TERMS })
    expect(made.status).toBe(200)
    return slug
  }

  it('RE-WEIGHTS in place when the same id is given new terms', async () => {
    // This needed no new route and never did — but it is true only while
    // reuse matches on the TERMS and `putDerivedColumns` replaces by id, so
    // it is pinned here rather than assumed.
    const auth = await login()
    const slug = await setWithIndex(auth)
    const before = await get(auth, `/api/working-sets/${slug}/columns`)
    const was = before.body.columns[0].values['47157']

    const again = await post(auth, `/api/working-sets/${slug}/composite`, {
      id: 'political-efficacy',
      label: 'Political efficacy',
      terms: [
        { layer: 'internal-votes', weight: 1, direction: 'higher_better' },
        { layer: 'internal-turnout', weight: 9, direction: 'higher_better' },
      ],
    })
    expect(again.status).toBe(200)
    expect(again.body.served).toBe('computed')
    expect(again.body.column).toBe('political-efficacy')

    const after = await get(auth, `/api/working-sets/${slug}/columns`)
    // One column, not two: a re-weighting replaces rather than accumulates.
    expect(after.body.columns).toHaveLength(1)
    expect(after.body.columns[0].values['47157']).not.toBe(was)
  })

  it('renames a column without recomputing it', async () => {
    const auth = await login()
    const slug = await setWithIndex(auth)
    const before = await get(auth, `/api/working-sets/${slug}/columns`)
    const values = before.body.columns[0].values
    const computedAt = before.body.columns[0].computedAt

    const res = await request(app)
      .patch(`/api/working-sets/${slug}/columns/political-efficacy`)
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf)
      .send({ label: 'Civic participation' })
    expect(res.status).toBe(200)

    const after = await get(auth, `/api/working-sets/${slug}/columns`)
    expect(after.body.columns[0].label).toBe('Civic participation')
    // The id is untouched: the layer `internal-<set>~<id>` is built from it
    // and a saved framing names that.
    expect(after.body.columns[0].id).toBe('political-efficacy')
    // And nothing was recomputed — the numbers and the stamp are the same.
    expect(after.body.columns[0].values).toEqual(values)
    expect(after.body.columns[0].computedAt).toBe(computedAt)
  })

  it('removes a column, and says so in the audit log', async () => {
    const auth = await login()
    const slug = await setWithIndex(auth)
    const res = await request(app)
      .delete(`/api/working-sets/${slug}/columns/political-efficacy`)
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf)
    expect(res.status).toBe(200)

    const after = await get(auth, `/api/working-sets/${slug}/columns`)
    expect(after.body.columns).toHaveLength(0)

    const rows = await libraryQuery(`SELECT detail FROM library_audit WHERE action = 'workingset.column.remove'`)
    expect(rows.rows).toHaveLength(1)
    expect((rows.rows[0] as any).detail).toMatchObject({ column: 'political-efficacy' })
  })

  it('refuses a column the set does not have, by name', async () => {
    const auth = await login()
    const slug = await setWithIndex(auth)
    for (const res of [
      await request(app).patch(`/api/working-sets/${slug}/columns/not-a-column`).set('Cookie', auth.cookie).set('X-CSRF-Token', auth.csrf).send({ label: 'x' }),
      await request(app).delete(`/api/working-sets/${slug}/columns/not-a-column`).set('Cookie', auth.cookie).set('X-CSRF-Token', auth.csrf),
    ]) {
      expect(res.status).toBe(404)
      expect(res.body.error).toContain('not-a-column')
    }
  })

  it('refuses a rename with no name', async () => {
    const auth = await login()
    const slug = await setWithIndex(auth)
    const res = await request(app)
      .patch(`/api/working-sets/${slug}/columns/political-efficacy`)
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf)
      .send({ label: '   ' })
    expect(res.status).toBe(400)
  })
})

/**
 * P10-2 — the tool that stops `build_index` guessing.
 *
 * Both surfaces could FIND a set and WRITE columns onto it, and neither could
 * read what was in one. So `build_index` told the model to source layer ids
 * from `list_layers` — the whole library's — and then said "Must be one the
 * working set names" and hoped.
 */
describe('get_working_set (P10-2)', () => {
  it('says what the set holds, with the geometry of each layer', async () => {
    const auth = await login()
    // Published: `get_working_set` with no session behind it reads the
    // library's sets, not anybody's drafts (DP-B1).
    const slug = await makePublishedSet(auth)
    const got = (await getWorkingSetTool({ slug })) as any
    expect(got.slug).toBe(slug)
    expect(got.datasets).toContain('epa-superfund-npl')
    // The held table the set is ABOUT — what proximity measures FROM, and
    // why `measure_proximity` refuses without it.
    expect(got.sites).toBe('memphis-sites')
    // Every layer carries its geometry, which is the half that matters: a
    // county layer can be weighed into an index and a point layer cannot,
    // and that is exactly the distinction `build_index` had no way to see.
    for (const layer of got.layers) expect(layer).toHaveProperty('geometry')
    expect(got).toHaveProperty('countyLayers')
    expect(got.href).toContain(`/sets/${slug}`)
  })

  it('lists derived columns as metadata, never as values', async () => {
    const auth = await login()
    const slug = await makePublishedSet(auth)
    const got = (await getWorkingSetTool({ slug })) as any
    expect(Array.isArray(got.derivedColumns)).toBe(true)
    // A proximity column over 190,000 rows must never ride in a tool result.
    for (const column of got.derivedColumns) {
      expect(column).not.toHaveProperty('values')
      expect(column).toHaveProperty('layerId')
    }
  })

  it('refuses a slug that names nothing, by name', async () => {
    await expect(getWorkingSetTool({ slug: 'not-a-set' })).rejects.toThrow(/not-a-set/)
  })
})

/**
 * DP-B1 — the lifecycle at the edge.
 *
 * What this block is judged on is the thing the whole ticket is for: a set
 * somebody saves is **theirs**, not the team's, until they say otherwise. So
 * the first test is that a create answers `draft`, the second is that a
 * colleague cannot read it, and the rest is the eight moves between the three
 * standings.
 */
describe('the set lifecycle (DP-B1)', () => {
  const SAYS = {
    purpose: 'What bears on siting in Memphis',
    whatItAnswers: 'Which parcels are clear enough to redevelop',
  }

  it('creates a DRAFT, and says so, with a share link', async () => {
    const auth = await login()
    const res = await post(auth, '/api/working-sets', { name: 'Memphis sketch' })
    expect(res.status).toBe(201)
    expect(res.body.status).toBe('draft')
    expect(res.body.shareKey).toMatch(/^[0-9a-f]{32}$/)
    expect(res.body.shareHref).toBe(`/sets/${res.body.slug}?share=${res.body.shareKey}`)
  })

  it('shows the owner their draft and the team’s published sets, and a colleague only the published ones', async () => {
    const maria = await login()
    const sam = await login('sam')
    const published = await makePublishedSet(maria)
    const draft = await makeSet(maria, { name: 'Memphis sketch' })

    const mine = await get(maria, '/api/working-sets')
    expect(mine.status).toBe(200)
    expect(mine.body.sets.map((s: any) => s.slug).sort()).toEqual([draft, published].sort())
    const row = mine.body.sets.find((s: any) => s.slug === draft)
    expect(row.status).toBe('draft')
    expect(row.owner).toBe('maria')
    expect(row.updatedAt).toBeTruthy()
    // The anchor is a member by definition, so the source plus `memphis-sites`.
    expect(row.datasetCount).toBe(2)
    // Nick, 2026-12-11: no combing and no expiry. A draft is kept as long as
    // the person who saved it keeps it, so no row claims one is stale.
    expect(row).not.toHaveProperty('stale')

    const theirs = await get(sam, '/api/working-sets')
    expect(theirs.body.sets.map((s: any) => s.slug)).toEqual([published])
  })

  it('filters the list by status, and refuses a status that is not one', async () => {
    const auth = await login()
    const published = await makePublishedSet(auth)
    const draft = await makeSet(auth, { name: 'Memphis sketch' })
    expect((await get(auth, '/api/working-sets?status=draft')).body.sets.map((s: any) => s.slug)).toEqual([draft])
    expect((await get(auth, '/api/working-sets?status=published')).body.sets.map((s: any) => s.slug)).toEqual([
      published,
    ])
    const bad = await get(auth, '/api/working-sets?status=whenever')
    expect(bad.status).toBe(400)
    expect(bad.body.error).toContain('draft, published, archived')
  })

  it('reads a draft back for its owner, for a share link, and for nobody else', async () => {
    const maria = await login()
    const sam = await login('sam')
    const slug = await makeSet(maria, { name: 'Memphis sketch' })
    const detail = await get(maria, `/api/working-sets/${slug}`)
    expect(detail.status).toBe(200)
    expect(detail.body.status).toBe('draft')
    const key = detail.body.shareKey
    expect(key).toMatch(/^[0-9a-f]{32}$/)

    expect((await get(sam, `/api/working-sets/${slug}`)).status).toBe(404)
    expect((await get(sam, `/api/working-sets/${slug}?share=${key}`)).status).toBe(200)
    expect(
      (await request(app).get(`/api/working-sets/${slug}`).set('Cookie', sam.cookie).set('X-Share-Key', key)).status,
    ).toBe(200)
    expect((await get(sam, `/api/working-sets/${slug}?share=${key.slice(0, 31)}0`)).status).toBe(404)
    // A reader on the link does not get handed the key to pass on.
    expect((await get(sam, `/api/working-sets/${slug}?share=${key}`)).body.shareKey).toBeUndefined()
  })

  it('keeps a draft’s columns, composite and edit working for its owner', async () => {
    const maria = await login()
    const sam = await login('sam')
    const slug = await makeSet(maria, { name: 'Memphis sketch' })
    expect((await get(maria, `/api/working-sets/${slug}/columns`)).status).toBe(200)
    expect((await get(maria, `/api/working-sets/${slug}/proximity`)).status).toBe(200)
    expect((await get(maria, `/api/working-sets/${slug}/composite`)).status).toBe(200)
    expect((await put(maria, `/api/working-sets/${slug}`, { purpose: 'Edited' })).status).toBe(200)
    // And none of them for a colleague.
    expect((await get(sam, `/api/working-sets/${slug}/columns`)).status).toBe(404)
    expect((await put(sam, `/api/working-sets/${slug}`, { purpose: 'Nope' })).status).toBe(404)
  })

  it('refuses to publish without a purpose and without what it answers', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { name: 'Memphis sketch', purpose: '' })
    const noPurpose = await post(auth, `/api/working-sets/${slug}/publish`, { whatItAnswers: 'x' })
    expect(noPurpose.status).toBe(400)
    expect(noPurpose.body.error).toContain('what this set is for')
    const noAnswers = await post(auth, `/api/working-sets/${slug}/publish`, { purpose: 'x' })
    expect(noAnswers.status).toBe(400)
    expect(noAnswers.body.error).toContain('what questions this set answers')
    // Still a draft.
    expect((await get(auth, `/api/working-sets/${slug}`)).body.status).toBe('draft')
  })

  it('publishes, and the set turns up in the library for everybody', async () => {
    const maria = await login()
    const sam = await login('sam')
    const slug = await makeSet(maria, { name: 'Memphis sketch' })
    const done = await post(maria, `/api/working-sets/${slug}/publish`, SAYS)
    expect(done.status).toBe(200)
    expect(done.body.status).toBe('published')
    expect(done.body.whatItAnswers).toBe(SAYS.whatItAnswers)
    expect((await get(sam, '/api/working-sets')).body.sets.map((s: any) => s.slug)).toEqual([slug])
    const rows = await libraryQuery(`SELECT target FROM library_audit WHERE action = 'workingset.publish'`)
    expect(rows.rows.map((r: any) => r.target)).toEqual([slug])
  })

  it('refuses a duplicate with the slug of the set that already holds it, unless forced', async () => {
    const auth = await login()
    const first = await makePublishedSet(auth, { name: 'Infrastructure access' })
    const twin = await makeSet(auth, { name: 'Infrastructure access rebuilt' })
    const clash = await post(auth, `/api/working-sets/${twin}/publish`, SAYS)
    expect(clash.status).toBe(409)
    expect(clash.body.workingSet).toBe(first)
    expect(clash.body.error).toContain('already holds exactly these')
    const forced = await post(auth, `/api/working-sets/${twin}/publish`, { ...SAYS, force: true })
    expect(forced.status).toBe(200)
  })

  it('unpublishes back to a draft, out of the team’s list, with a new share link', async () => {
    const maria = await login()
    const sam = await login('sam')
    const slug = await makePublishedSet(maria)
    const back = await post(maria, `/api/working-sets/${slug}/unpublish`, {})
    expect(back.status).toBe(200)
    expect(back.body.status).toBe('draft')
    expect(back.body.shareKey).toMatch(/^[0-9a-f]{32}$/)
    expect((await get(sam, '/api/working-sets')).body.sets).toEqual([])
    expect((await get(maria, `/api/working-sets/${slug}`)).body.status).toBe('draft')
  })

  it('lets an admin unpublish somebody else’s set, and not a colleague', async () => {
    const maria = await login()
    const sam = await login('sam')
    const ada = await login('ada')
    const slug = await makePublishedSet(maria)
    expect((await post(sam, `/api/working-sets/${slug}/unpublish`, {})).status).toBe(403)
    expect((await post(ada, `/api/working-sets/${slug}/unpublish`, {})).status).toBe(200)
  })

  it('archives out of the lists, keeps the link working, and restores', async () => {
    const auth = await login()
    const slug = await makePublishedSet(auth)
    expect((await post(auth, `/api/working-sets/${slug}/archive`, {})).status).toBe(200)
    expect((await get(auth, '/api/working-sets')).body.sets).toEqual([])
    // The link still works — archiving puts a set away, it does not break
    // what points at it.
    const still = await get(auth, `/api/working-sets/${slug}`)
    expect(still.status).toBe(200)
    expect(still.body.status).toBe('archived')
    expect((await get(auth, '/api/working-sets?status=archived')).body.sets.map((s: any) => s.slug)).toEqual([slug])

    expect((await post(auth, `/api/working-sets/${slug}/restore`, {})).status).toBe(200)
    expect((await get(auth, '/api/working-sets')).body.sets.map((s: any) => s.slug)).toEqual([slug])
  })

  it('refuses to archive a draft, and to restore what is not archived', async () => {
    const auth = await login()
    const draft = await makeSet(auth, { name: 'Memphis sketch' })
    expect((await post(auth, `/api/working-sets/${draft}/archive`, {})).status).toBe(409)
    const published = await makePublishedSet(auth, { name: 'Another one' })
    expect((await post(auth, `/api/working-sets/${published}/restore`, {})).status).toBe(409)
  })

  it('deletes a draft with an undo, and brings it back', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { name: 'Memphis sketch' })
    const gone = await del(auth, `/api/working-sets/${slug}`)
    expect(gone.status).toBe(200)
    expect(gone.body.deleted).toBe(true)
    expect(gone.body.undo).toBe(`/api/working-sets/${slug}/undelete`)
    expect(gone.body.undoDays).toBe(1)
    expect((await get(auth, `/api/working-sets/${slug}`)).status).toBe(404)

    const back = await post(auth, gone.body.undo, {})
    expect(back.status).toBe(200)
    expect(back.body.status).toBe('draft')
    expect((await get(auth, `/api/working-sets/${slug}`)).status).toBe(200)
  })

  it('never deletes a published set — it says to archive it', async () => {
    const auth = await login()
    const slug = await makePublishedSet(auth)
    const res = await del(auth, `/api/working-sets/${slug}`)
    expect(res.status).toBe(409)
    expect(res.body.error).toContain('archive it instead')
    expect((await get(auth, `/api/working-sets/${slug}`)).status).toBe(200)
  })

  it('is not a colleague’s draft to delete', async () => {
    const maria = await login()
    const sam = await login('sam')
    const slug = await makeSet(maria, { name: 'Memphis sketch' })
    expect((await del(sam, `/api/working-sets/${slug}`)).status).toBe(404)
    expect((await get(maria, `/api/working-sets/${slug}`)).status).toBe(200)
  })

  it('needs a session and a CSRF token for every move', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { name: 'Memphis sketch' })
    for (const path of ['publish', 'unpublish', 'archive', 'restore', 'undelete']) {
      expect((await request(app).post(`/api/working-sets/${slug}/${path}`).send({})).status).toBe(401)
      expect(
        (await request(app).post(`/api/working-sets/${slug}/${path}`).set('Cookie', auth.cookie).send({})).status,
      ).toBe(403)
    }
    expect((await request(app).delete(`/api/working-sets/${slug}`)).status).toBe(401)
    expect((await request(app).delete(`/api/working-sets/${slug}`).set('Cookie', auth.cookie)).status).toBe(403)
  })
})

/**
 * DP-A1 — the layer list follows the member list, through the route.
 *
 * The page's Add/Remove calls `PUT /api/working-sets/:slug` with `datasets`
 * and nothing else, so this is the shape the set page actually sends.
 */
describe('adoption through the edit route (DP-A1)', () => {
  beforeEach(async () => {
    fake.seed('library/datasets/broadband/b.csv', 'GEOID,pct\n47157,88.2\n')
    fake.seed(
      'library/datasets/broadband/meta.json',
      JSON.stringify({
        title: 'Broadband availability',
        status: 'published',
        category: 'infrastructure',
        layer: { geometry: 'county', geoKey: 'GEOID', valueKey: 'pct', name: 'Fixed broadband' },
      }),
    )
    fake.seed('library/datasets/water/w.csv', 'GEOID,viol\n47157,3\n')
    fake.seed(
      'library/datasets/water/meta.json',
      JSON.stringify({
        title: 'Drinking water quality',
        status: 'published',
        category: 'environment',
        layer: { geometry: 'county', geoKey: 'GEOID', valueKey: 'viol', name: 'Water violations' },
      }),
    )
    await reindexCatalog()
  })

  it('adopts on add and lets go on remove, and reports both', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { name: 'Infrastructure access', datasets: ['broadband'], sites: null })
    expect((await get(auth, `/api/working-sets/${slug}`)).body.layers).toEqual(['internal-broadband'])

    const added = await put(auth, `/api/working-sets/${slug}`, { datasets: ['broadband', 'water'] })
    expect(added.status).toBe(200)
    expect(added.body.adoptedLayers).toEqual(['internal-water'])
    expect(added.body.layers).toEqual(['internal-broadband', 'internal-water'])

    const removed = await put(auth, `/api/working-sets/${slug}`, { datasets: ['water'] })
    expect(removed.body.removedLayers).toEqual(['internal-broadband'])
    expect(removed.body.layers).toEqual(['internal-water'])

    const rows = await libraryQuery(`SELECT detail FROM library_audit WHERE action = 'workingset.update' ORDER BY id`)
    expect(rows.rows[0].detail.adoptedLayers).toEqual(['internal-water'])
    expect(rows.rows[1].detail.removedLayers).toEqual(['internal-broadband'])
  })

  it('leaves an explicit layer list exactly as sent', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { name: 'Infrastructure access', datasets: ['broadband'], sites: null })
    const res = await put(auth, `/api/working-sets/${slug}`, {
      datasets: ['broadband', 'water'],
      layers: ['combined_scores_v2'],
    })
    expect(res.body.layers).toEqual(['combined_scores_v2'])
    expect(res.body.adoptedLayers).toEqual([])
  })
})

/**
 * DP-B8 — the read side of the lifecycle, as the chat sees it.
 *
 * `search_library` cannot find a draft however it is asked: being outside the
 * catalog is what makes a draft private. So these two are the only reads that
 * can answer "what have I got", and they have to be scoped to the caller or
 * the privacy is nominal.
 */
describe('the chat reads the lifecycle (DP-B8)', () => {
  const MARIA = { user: { id: 1, username: 'maria', role: 'internal' as const }, via: 'chat' }
  const SAM = { user: { id: 2, username: 'sam', role: 'internal' as const }, via: 'chat' }

  it('lists published sets plus the caller’s own drafts, each with its status', async () => {
    const auth = await login()
    const published = await makePublishedSet(auth, { name: 'Published one' })
    const draft = await makeSet(auth, { name: 'My sketch' })

    const mine = (await listWorkingSetsTool({}, MARIA as never)) as any
    expect(mine.sets.map((s: any) => s.slug).sort()).toEqual([draft, published].sort())
    expect(mine.sets.find((s: any) => s.slug === draft).status).toBe('draft')
    expect(mine.sets.find((s: any) => s.slug === published).status).toBe('published')
    expect(mine.count).toBe(2)
    // Counts, not member lists: a set of eleven cannot list them in a row.
    expect(mine.sets[0].datasets).toEqual(expect.any(Number))

    const theirs = (await listWorkingSetsTool({}, SAM as never)) as any
    expect(theirs.sets.map((s: any) => s.slug)).toEqual([published])
  })

  it('filters by status, and refuses one that is not a status', async () => {
    const auth = await login()
    const published = await makePublishedSet(auth, { name: 'Published one' })
    const draft = await makeSet(auth, { name: 'My sketch' })
    expect(((await listWorkingSetsTool({ status: 'draft' }, MARIA as never)) as any).sets.map((s: any) => s.slug))
      .toEqual([draft])
    expect(
      ((await listWorkingSetsTool({ status: 'published' }, MARIA as never)) as any).sets.map((s: any) => s.slug),
    ).toEqual([published])
    await expect(listWorkingSetsTool({ status: 'whenever' }, MARIA as never)).rejects.toThrow(/draft, published/)
  })

  it('leaves archived sets out unless asked for', async () => {
    const auth = await login()
    const slug = await makePublishedSet(auth)
    await post(auth, `/api/working-sets/${slug}/archive`, {})
    expect(((await listWorkingSetsTool({}, MARIA as never)) as any).sets).toEqual([])
    expect(
      ((await listWorkingSetsTool({ status: 'archived' }, MARIA as never)) as any).sets.map((s: any) => s.slug),
    ).toEqual([slug])
  })

  it('reads a draft back for its owner, says it is one, and not for anybody else', async () => {
    const auth = await login()
    const slug = await makeSet(auth, { name: 'My sketch' })
    const got = (await getWorkingSetTool({ slug }, MARIA as never)) as any
    expect(got.status).toBe('draft')
    expect(got.note).toMatch(/DRAFT/)
    await expect(getWorkingSetTool({ slug }, SAM as never)).rejects.toThrow(/No working set/)
  })

  it('says a published set is published, with no draft note', async () => {
    const auth = await login()
    const slug = await makePublishedSet(auth)
    const got = (await getWorkingSetTool({ slug }, SAM as never)) as any
    expect(got.status).toBe('published')
    expect(got.note).toBeUndefined()
    expect(got.whatItAnswers).toBeTruthy()
  })
})

// --- DP-D1: hold the county table as a dataset -------------------------------

describe('POST /api/working-sets/:slug/hold', () => {
  const WELLS_CSV = ['GEOID,violations', '47157,3', '28033,0', '13121,12'].join('\n')
  const LEAD_CSV = ['GEOID,lead_pct', '47157,4.5', '13121,1.25'].join('\n')

  function countyMeta(title: string, file: string, valueKey: string) {
    return {
      title,
      status: 'published',
      category: 'water',
      dates: { covers: '2023' },
      layer: {
        geometry: 'county',
        name: title,
        file,
        geoKey: 'GEOID',
        valueKey,
        dataType: 'count',
        unit: 'violations',
        direction: 'lower_better',
      },
    }
  }

  /** A PUBLISHED set of two county layers — holding is offered on a published
   *  set alone, so every happy-path test here starts from one. */
  async function waterSet(auth: { cookie: string; csrf: string }, over: Record<string, unknown> = {}) {
    fake.seed('library/datasets/wells/meta.json', JSON.stringify(countyMeta('Well violations', 'wells.csv', 'violations')))
    fake.seed('library/datasets/wells/wells.csv', WELLS_CSV)
    fake.seed('library/datasets/lead/meta.json', JSON.stringify(countyMeta('Lead exceedances', 'lead.csv', 'lead_pct')))
    fake.seed('library/datasets/lead/lead.csv', LEAD_CSV)
    await reindexCatalog()
    clearTabularCache()
    clearAnalysisInputMemo()
    return makePublishedSet(auth, {
      name: 'Drinking water pressure',
      datasets: ['wells', 'lead'],
      layers: ['internal-wells', 'internal-lead'],
      sites: null,
      ...over,
    })
  }

  const BODY = {
    name: 'Water pressure by county',
    whatItAnswers: 'Which counties have the worst drinking water',
    columns: 'all',
    primary: 'internal-wells',
  }

  it('writes the dataset, files it, and says where it lives', async () => {
    const auth = await login()
    const slug = await waterSet(auth)

    const res = await post(auth, `/api/working-sets/${slug}/hold`, BODY)
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({
      dataset: 'water-pressure-by-county',
      href: '/library/water-pressure-by-county',
      rows: 3,
      columns: 2,
      category: 'water',
      layerId: 'internal-water-pressure-by-county',
    })

    // It is in the library, as a dataset, with the set in its lineage.
    const entry = await get(auth, '/api/library/catalog/water-pressure-by-county')
    expect(entry.status).toBe(200)
    expect(entry.body.entry.kind).toBe('dataset')
    expect(entry.body.entry.meta.lineage.source).toBe(`set:${slug}`)

    // And it DRAWS: the layer manifest the map reads carries it as a county
    // layer under its topic, without a full reindex.
    const layers = await get(auth, '/api/layers/internal')
    const own = layers.body.layers.find((l: any) => l.id === 'internal-water-pressure-by-county')
    expect(own).toMatchObject({ geometry: 'county', topic: 'water' })

    // The audit row, as the composite leaves one.
    const rows = await libraryQuery(`SELECT target, detail FROM library_audit WHERE action = 'workingset.hold'`)
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0].target).toBe(slug)
    expect(rows.rows[0].detail).toMatchObject({
      dataset: 'water-pressure-by-county',
      rows: 3,
      columns: 2,
      primary: 'well_violations',
    })
  })

  it('refuses a draft with a 409 that says to publish it first', async () => {
    const auth = await login()
    await waterSet(auth, { name: 'Published twin' })
    const draft = await makeSet(auth, {
      name: 'My sketch',
      datasets: ['wells'],
      layers: ['internal-wells'],
      sites: null,
    })
    const res = await post(auth, `/api/working-sets/${draft}/hold`, BODY)
    expect(res.status).toBe(409)
    expect(res.body.error).toContain('publish it first')
    // Nothing was written and nothing audited.
    expect((await get(auth, '/api/library/catalog/water-pressure-by-county')).status).toBe(404)
    expect((await libraryQuery(`SELECT id FROM library_audit WHERE action = 'workingset.hold'`)).rows).toEqual([])
  })

  it('refuses a name the library already holds, naming it', async () => {
    const auth = await login()
    const slug = await waterSet(auth)
    const res = await post(auth, `/api/working-sets/${slug}/hold`, { ...BODY, name: 'Wells' })
    expect(res.status).toBe(409)
    expect(res.body.error).toContain('“Well violations” is already in the library at “wells”')
  })

  it('refuses a column the table does not have', async () => {
    const auth = await login()
    const slug = await waterSet(auth)
    const res = await post(auth, `/api/working-sets/${slug}/hold`, {
      ...BODY,
      columns: ['internal-nope'],
      primary: 'internal-nope',
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('is not a county column of this set')
  })

  it('is the owner’s or an admin’s, and nobody else’s', async () => {
    const maria = await login()
    const slug = await waterSet(maria)

    const sam = await login('sam')
    const refused = await post(sam, `/api/working-sets/${slug}/hold`, BODY)
    expect(refused.status).toBe(403)
    expect(refused.body.error).toContain('not yours')

    const ada = await login('ada')
    const allowed = await post(ada, `/api/working-sets/${slug}/hold`, { ...BODY, name: 'Admin’s copy' })
    expect(allowed.status).toBe(201)
  })

  it('404s a set that is not there, and needs a session and the CSRF token', async () => {
    const auth = await login()
    expect((await post(auth, '/api/working-sets/no-such-set/hold', BODY)).status).toBe(404)
    expect((await request(app).post('/api/working-sets/x/hold').send(BODY)).status).toBe(401)
    const slug = await waterSet(auth)
    const noCsrf = await request(app).post(`/api/working-sets/${slug}/hold`).set('Cookie', auth.cookie).send(BODY)
    expect(noCsrf.status).toBe(403)
  })
})

// ---------------------------------------------------------------------------
// PP-A1: a set holds places.
// ---------------------------------------------------------------------------

describe('a set’s selections (PP-A1)', () => {
  type Auth = { cookie: string; csrf: string }
  const SHELBY = '47157'
  const DESOTO = '28033'
  const TUNICA = '28143'

  const at = (slug: string, id = 'places') => `/api/working-sets/${slug}/selections/${id}`
  function patch(auth: Auth, path: string, body: unknown) {
    return request(app).patch(path).set('Cookie', auth.cookie).set('X-CSRF-Token', auth.csrf).send(body as object)
  }
  async function placesOf(auth: Auth, slug: string) {
    return (await get(auth, `/api/working-sets/${slug}`)).body.selections?.map((s: any) => [s.id, s.places])
  }

  it('creates, replaces, patches and removes one', async () => {
    const auth = await login()
    const slug = await makeSet(auth)

    const made = await put(auth, at(slug, 'finalists'), { places: [SHELBY, DESOTO, SHELBY] })
    expect(made.status).toBe(201)
    expect(made.body).toEqual({
      slug,
      selection: {
        id: 'finalists',
        name: 'Marked places',
        places: [SHELBY, DESOTO],
        live: false,
        savedAt: expect.stringMatching(/^\d{4}-/),
      },
    })

    const named = await put(auth, at(slug, 'finalists'), { name: 'Finalists' })
    expect(named.status).toBe(200)
    expect(named.body.selection).toMatchObject({ name: 'Finalists', places: [SHELBY, DESOTO] })

    const patched = await patch(auth, at(slug, 'finalists'), { add: [TUNICA], remove: [SHELBY], order: [TUNICA] })
    expect(patched.status).toBe(200)
    expect(patched.body.selection.places).toEqual([TUNICA, DESOTO])
    expect(await placesOf(auth, slug)).toEqual([['finalists', [TUNICA, DESOTO]]])

    const gone = await del(auth, at(slug, 'finalists'))
    expect(gone.status).toBe(200)
    expect(gone.body).toEqual({ slug, removed: 'finalists' })
    expect((await get(auth, `/api/working-sets/${slug}`)).body).not.toHaveProperty('selections')
    expect((await del(auth, at(slug, 'finalists'))).status).toBe(404)
  })

  it('makes the default selection on the first add, and no other', async () => {
    const auth = await login()
    const slug = await makeSet(auth)
    const first = await patch(auth, at(slug), { add: [SHELBY] })
    expect(first.status).toBe(201)
    expect(first.body.selection).toMatchObject({ id: 'places', name: 'Marked places', places: [SHELBY], live: false })
    const other = await patch(auth, at(slug, 'finalists'), { add: [SHELBY] })
    expect(other.status).toBe(404)
    expect(other.body.error).toContain('no selection called “finalists”')
  })

  it('keeps every county of a burst of adds, on a draft and on a published set', async () => {
    const auth = await login()
    const counties = [SHELBY, DESOTO, TUNICA, '01001', '01003', '01005']
    for (const slug of [await makeSet(auth), await makePublishedSet(auth, { name: 'Published one' })]) {
      const all = await Promise.all(counties.map(c => patch(auth, at(slug), { add: [c] })))
      expect(all.every(r => r.status === 200 || r.status === 201)).toBe(true)
      const [[, places]] = await placesOf(auth, slug)
      expect([...places].sort()).toEqual([...counties].sort())
    }
  })

  it('refuses what cannot go in one, with a sentence, and writes nothing', async () => {
    const auth = await login()
    const slug = await makeSet(auth)
    const bad = await put(auth, at(slug), { places: ['Shelby'] })
    expect(bad.status).toBe(400)
    expect(bad.body.error).toContain('5-digit county GEOID')
    expect((await put(auth, at(slug), { name: 'n'.repeat(81) })).status).toBe(400)
    expect((await put(auth, at(slug, 'Not%20A%20Slug'), {})).status).toBe(400)
    expect((await patch(auth, at(slug), {})).status).toBe(400)
    const many = Array.from({ length: 1001 }, (_, i) => String(10000 + i))
    expect((await patch(auth, at(slug), { add: many })).status).toBe(400)
    expect((await put(auth, at(slug), { places: many.slice(1) })).status).toBe(201)
    expect((await patch(auth, at(slug), { add: ['99999'] })).status).toBe(400)
    const missing = await patch(auth, at('no-such-set'), { add: [SHELBY] })
    expect(missing.status).toBe(404)
    expect(missing.body.error).toContain('no working set called')
  })

  it('is exactly as private as its set', async () => {
    const maria = await login()
    const sam = await login('sam')
    const slug = await makeSet(maria)
    await patch(maria, at(slug), { add: [SHELBY] })
    const key = (await get(maria, `/api/working-sets/${slug}`)).body.shareKey

    // A draft that is not yours is not there, for any of the three.
    expect((await put(sam, at(slug), { places: [] })).status).toBe(404)
    expect((await patch(sam, at(slug), { add: [DESOTO] })).status).toBe(404)
    expect((await del(sam, at(slug))).status).toBe(404)
    expect(await placesOf(maria, slug)).toEqual([['places', [SHELBY]]])

    // The share link opens the selection exactly as far as it opens the set:
    // it already lets its holder edit the set itself.
    const shared = `/api/working-sets/${slug}?share=${key}`
    expect((await get(sam, shared)).body.selections[0].places).toEqual([SHELBY])
    expect((await put(sam, shared, { purpose: 'Edited on the link' })).status).toBe(200)
    expect((await patch(sam, `${at(slug)}?share=${key}`, { add: [DESOTO] })).status).toBe(200)

    // Published, it is the team's.
    await post(maria, `/api/working-sets/${slug}/publish`, { purpose: 'p', whatItAnswers: 'w', force: true })
    expect((await patch(sam, at(slug), { add: [TUNICA] })).body.selection.places).toEqual([SHELBY, DESOTO, TUNICA])
  })

  it('needs a session and a CSRF token', async () => {
    const auth = await login()
    const slug = await makeSet(auth)
    expect((await request(app).patch(at(slug)).send({ add: [SHELBY] })).status).toBe(401)
    expect((await request(app).patch(at(slug)).set('Cookie', auth.cookie).send({ add: [SHELBY] })).status).toBe(403)
  })

  it('audits a change by count, and an edit that changes nothing not at all', async () => {
    const auth = await login()
    const slug = await makeSet(auth)
    await patch(auth, at(slug), { add: [SHELBY] })
    await patch(auth, at(slug), { add: [SHELBY] })
    await del(auth, at(slug))
    const rows = await libraryQuery(
      `SELECT action, target, detail FROM library_audit WHERE action LIKE 'workingset.selection.%' ORDER BY id`,
    )
    expect(rows.rows.map((r: any) => [r.action, r.target, r.detail])).toEqual([
      ['workingset.selection.patch', slug, { selection: 'places', places: 1 }],
      ['workingset.selection.remove', slug, { selection: 'places' }],
    ])
  })

  it('survives the lifecycle, an edit of the set, a reindex and a fork', async () => {
    const auth = await login()
    const sam = await login('sam')
    const slug = await makeSet(auth)
    await patch(auth, at(slug), { add: [SHELBY, DESOTO] })
    const held = [['places', [SHELBY, DESOTO]]]
    const move = (verb: string, body = {}) => post(auth, `/api/working-sets/${slug}/${verb}`, body)

    expect((await put(auth, `/api/working-sets/${slug}`, { purpose: 'Edited' })).status).toBe(200)
    expect(await placesOf(auth, slug)).toEqual(held)
    expect((await move('publish', { whatItAnswers: 'w' })).status).toBe(200)
    expect(await placesOf(sam, slug)).toEqual(held)
    await reindexCatalog()
    expect(await placesOf(auth, slug)).toEqual(held)
    expect((await move('archive')).status).toBe(200)
    expect(await placesOf(auth, slug)).toEqual(held)
    expect((await move('restore')).status).toBe(200)
    expect((await move('unpublish')).status).toBe(200)
    expect(await placesOf(auth, slug)).toEqual(held)
    expect((await del(auth, `/api/working-sets/${slug}`)).status).toBe(200)
    expect((await move('undelete')).status).toBe(200)
    expect(await placesOf(auth, slug)).toEqual(held)

    // Only a set the caller can read can be copied from.
    const fork = { name: 'Fork', selectionsFrom: slug }
    expect((await post(sam, '/api/working-sets', fork)).status).toBe(404)
    const made = await post(auth, '/api/working-sets', fork)
    expect(made.status).toBe(201)
    expect(await placesOf(auth, made.body.slug)).toEqual(held)
  })

  it('writes no key on a set that never had one', async () => {
    const auth = await login()
    const slug = await makePublishedSet(auth)
    expect((await put(auth, `/api/working-sets/${slug}`, { purpose: 'Edited' })).status).toBe(200)
    const stored = JSON.parse(fake.objects.get(`library/working-sets/${slug}/meta.json`)!.toString('utf8'))
    expect(stored).not.toHaveProperty('selections')
    expect((await get(auth, `/api/working-sets/${slug}`)).body).not.toHaveProperty('selections')
  })

  it('preserves a stored rule through an edit of another selection', async () => {
    const auth = await login()
    const slug = await makePublishedSet(auth)
    const key = `library/working-sets/${slug}/meta.json`
    const stored = JSON.parse(fake.objects.get(key)!.toString('utf8'))
    const ruled = {
      id: 'top-5',
      name: 'Top 5',
      places: [TUNICA],
      live: true,
      savedAt: '2026-12-01T00:00:00.000Z',
      rule: { layers: [{ layerId: 'pct_Black', weight: 5 }], limit: 5 },
    }
    fake.seed(key, JSON.stringify({ ...stored, selections: [ruled, 'junk'] }))
    await reindexCatalog()
    await patch(auth, at(slug), { add: [SHELBY] })
    const body = (await get(auth, `/api/working-sets/${slug}`)).body
    expect(body.selections[0]).toEqual(ruled)
    expect(body.selections[1].places).toEqual([SHELBY])
  })
})
