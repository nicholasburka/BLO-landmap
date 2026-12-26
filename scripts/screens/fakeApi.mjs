/**
 * An in-memory stand-in for the API, installed with Playwright's `page.route`.
 *
 * A route that is not here is NOT quietly answered: it gets a 501 and is
 * reported in `unmocked`, because a page drawn from a missing answer can look
 * like a page with nothing in it.
 */
import { USER, layerPayload, library } from './fixtures.mjs'

const REPLY = Symbol('reply')
const reply = (status, body) => ({ [REPLY]: true, status, body })
const notFound = () => reply(404, { error: 'not found' })

const count = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`

/** `setRow` in server/src/routes/workingSets.ts. Selections are the detail
 *  route's alone. */
function setRow(set) {
  const { columns, selections, ...rest } = set
  return {
    ...rest,
    description: ['Working set', set.purpose, count(set.datasets.length, 'dataset'), count(set.layers.length, 'layer'),
      count(columns.length, 'derived column')].join(' · '),
    datasetCount: set.datasets.length,
    layerCount: set.layers.length,
    derivedCount: columns.length,
    views: [],
  }
}

function setDetail(db, set) {
  const held = set.datasets.map(slug => db.catalog.find(e => e.slug === slug))
  return {
    ...setRow(set),
    ...(set.selections ? { selections: set.selections } : {}),
    members: held.filter(Boolean).map(({ slug, kind, title, status, readiness }) => ({ slug, kind, title, status, readiness })),
    missing: set.datasets.filter((_, i) => !held[i]),
  }
}

/** [method, path pattern, handler({ db, params, query, body })]. First match wins. */
const ROUTES = [
  ['GET', '/api/me', () => USER],
  ['POST', '/api/session', () => ({ token: 'screens-token' })],

  ['GET', '/api/profile/prefs', ({ db }) => ({ prefs: db.prefs })],
  ['PUT', '/api/profile/prefs', ({ db, body }) => {
    db.prefs = { ...db.prefs, ...body }
    return { prefs: db.prefs }
  }],
  ['GET', '/api/profile/scratch/:surface', ({ db, params }) => ({ scratch: db.scratch[params.surface] ?? null })],
  ['PUT', '/api/profile/scratch/:surface', ({ db, params, body }) => {
    db.scratch[params.surface] = { surface: params.surface, state: body.state, updatedAt: new Date().toISOString() }
    return { scratch: db.scratch[params.surface] }
  }],
  ['DELETE', '/api/profile/scratch/:surface', ({ db, params }) => {
    delete db.scratch[params.surface]
    return reply(204)
  }],

  ['GET', '/api/working-sets', ({ db, query }) => {
    const status = query.get('status')
    return { sets: db.sets.filter(s => (status ? s.status === status : s.status !== 'archived')).map(setRow) }
  }],

  ['PUT', '/api/working-sets/:slug/selections/:id', ({ db, params, body }) =>
    editSelection(db, params, held => {
      const name = body.name == null ? (held?.name ?? 'Marked places') : String(body.name).trim()
      if (!name) return refuse('A selection needs a name.')
      if (body.places != null && !isPlaces(body.places)) return refuse(NOT_PLACES('places'))
      return { name, places: body.places == null ? (held?.places ?? []) : [...new Set(body.places)] }
    })],
  ['PATCH', '/api/working-sets/:slug/selections/:id', ({ db, params, body }) =>
    editSelection(db, params, held => {
      if (!held && params.id !== 'places') return noSelection(params.id)
      const asked = ['add', 'remove', 'order'].filter(field => body[field] != null)
      const bad = asked.find(field => !isPlaces(body[field]))
      if (bad) return refuse(NOT_PLACES(bad))
      if (!asked.length) return refuse('Say which places to add, remove or reorder.')
      // Remove, then add on the end, then order; an order drops nothing.
      const kept = new Set((held?.places ?? []).filter(p => !body.remove?.includes(p)))
      for (const place of body.add ?? []) kept.add(place)
      const first = (body.order ?? []).filter(p => kept.has(p))
      return { name: held?.name ?? 'Marked places', places: [...new Set([...first, ...kept])] }
    })],
  ['DELETE', '/api/working-sets/:slug/selections/:id', ({ db, params }) => {
    const set = findSet(db, params.slug)
    if (!set) return notFound()
    if (!set.selections?.some(s => s.id === params.id)) return noSelection(params.id)
    set.selections = set.selections.filter(s => s.id !== params.id)
    if (!set.selections.length) delete set.selections
    return { slug: set.slug, removed: params.id }
  }],

  ['GET', '/api/working-sets/:slug/columns', ({ db, params }) => {
    const set = findSet(db, params.slug)
    return set ? { slug: set.slug, name: set.name, columns: set.columns, unreadable: [] } : notFound()
  }],
  ['GET', '/api/working-sets/:slug', ({ db, params }) => {
    const set = findSet(db, params.slug)
    return set ? setDetail(db, set) : notFound()
  }],
  ['PUT', '/api/working-sets/:slug', ({ db, params, body }) => {
    const set = findSet(db, params.slug)
    if (!set) return notFound()
    Object.assign(set, body, { updatedAt: new Date().toISOString() })
    return setRow(set)
  }],

  ['GET', '/api/layers/internal', ({ db }) => ({ layers: db.manifest })],
  ['GET', '/api/layers/internal/:slug', ({ params }) => layerPayload(params.slug) ?? notFound()],

  ['GET', '/api/library/catalog', ({ db, query }) => {
    const kind = query.get('kind')
    return { entries: db.catalog.filter(e => !kind || e.kind === kind), archivedCount: 0 }
  }],
  ['GET', '/api/library/catalog/:slug', ({ db, params }) => {
    const entry = db.catalog.find(e => e.slug === params.slug)
    return entry ? { entry } : notFound()
  }],
  // Nobody has run a place report in this library.
  ['GET', '/api/library/place/reports', () => ({ reports: [] })],
  ['GET', '/api/views', ({ db }) => ({ views: db.views })],
]

function findSet(db, slug) {
  return db.sets.find(s => s.slug === slug)
}

const refuse = error => reply(400, { error })
const noSelection = id => reply(404, { error: `This set has no selection called “${id}”.` })
const isPlaces = value => Array.isArray(value) && value.every(v => typeof v === 'string' && /^\d{5}$/.test(v))
const NOT_PLACES = field => `${field} must be a list of 5-digit county GEOIDs.`

/** `putSelection`/`patchSelection` in server/src/services/workingSetMeta.ts,
 *  without the size caps: 201 when made, 200 when changed or already so. */
function editSelection(db, { slug, id }, change) {
  const set = findSet(db, slug)
  if (!set) return notFound()
  const held = set.selections?.find(s => s.id === id)
  const next = change(held)
  if (next[REPLY]) return next
  const selection = { live: false, ...held, id, ...next, savedAt: new Date().toISOString() }
  set.selections = held ? set.selections.map(s => (s === held ? selection : s)) : [...(set.selections ?? []), selection]
  return reply(held ? 200 : 201, { slug, selection })
}

function match(pattern, path) {
  const want = pattern.split('/')
  const got = path.split('/')
  if (want.length !== got.length) return null
  const params = {}
  for (let i = 0; i < want.length; i++) {
    if (want[i].startsWith(':')) params[want[i].slice(1)] = decodeURIComponent(got[i])
    else if (want[i] !== got[i]) return null
  }
  return params
}

/**
 * @param page      Playwright page
 * @param unmocked  a Set that collects "METHOD /path" for every call with no route
 * @param seed      changes the library before the page reads it
 */
export async function installFakeApi(page, unmocked, seed = () => {}) {
  const db = library()
  seed(db)
  // On the path, not a glob: `**/api/**` would also catch Vite serving a
  // source file from a folder called api.
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? url.origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'content-type,x-csrf-token,x-share-key,authorization',
      'access-control-allow-methods': 'GET,PUT,POST,PATCH,DELETE',
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    for (const [method, pattern, handler] of ROUTES) {
      const params = method === request.method() && match(pattern, url.pathname)
      if (!params) continue
      const body = request.postData() ? request.postDataJSON() : {}
      const out = handler({ db, params, query: url.searchParams, body })
      const { status, body: json } = out?.[REPLY] ? out : { status: 200, body: out }
      return route.fulfill({
        status,
        headers: cors,
        ...(json === undefined ? {} : { contentType: 'application/json', body: JSON.stringify(json) }),
      })
    }
    unmocked.add(`${request.method()} ${url.pathname}${url.search}`)
    return route.fulfill({ status: 501, headers: cors, contentType: 'application/json', body: '{"error":"not mocked"}' })
  })
}
