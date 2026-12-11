import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { newDb } from 'pg-mem'
import type { Pool as PgPool } from 'pg'
import type { S3Client } from '@aws-sdk/client-s3'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FakeS3 } from '../testutils/fakeS3.js'

/**
 * Working sets (P7-1).
 *
 * The real catalog, the real bucket and the real report service; only the
 * per-source fetch, the county reader and the model are injected. That keeps
 * the thing this file is judged on real — **a place report run inside a
 * working set asks that set's sources and no others**, which is the entire
 * reason the object exists.
 */

process.env.SESSION_HMAC_SECRET = process.env.SESSION_HMAC_SECRET || 'test-secret-0123456789abcdef0123456789abcdef'

const { initLibraryDb, closeLibraryDb } = await import('./libraryDb.js')
const { initLibraryBucket, closeLibraryBucket } = await import('./libraryBucket.js')
const { reindexCatalog, getCatalogEntry, searchCatalog, createSavedView, getSavedView, setViewWorkingSet } =
  await import('./libraryCatalog.js')
const {
  archiveWorkingSet,
  createWorkingSet,
  deleteDraft,
  getWorkingSet,
  listDrafts,
  listWorkingSets,
  publishWorkingSet,
  restoreWorkingSet,
  undeleteDraft,
  unpublishWorkingSet,
  updateWorkingSet,
  workingSetMemberSlugs,
  workingSetMembers,
} = await import('./libraryWorkingSets.js')
const {
  DRAFTS_PREFIX,
  describeWorkingSet,
  draftKey,
  draftTrashPrefix,
  readWorkingSet,
  workingSetKey,
  workingSetManifest,
  WORKING_SET_KIND,
} = await import('./workingSetMeta.js')
const { clearCountyIndex, runPlaceReport, PlaceScopeError } = await import('./placeReport.js')
const { placeReportIndexSettled } = await import('./placeReportIndex.js')
const { ATLANTA } = await import('../testutils/fixtures/place/index.js')

type FetchResult = import('./placeFetch.js').FetchForPlaceResult
type SlicePlace = import('./placeFetch.js').SlicePlace

function memPool(): PgPool {
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
  return new Pool() as unknown as PgPool
}

// --- A library with four sources and one held table --------------------------
// Four is enough to make "and no others" mean something: the set below names
// two of them, so a scoped run that asked three would fail this suite.

function arcgisSource(provider: string, title: string) {
  return {
    title,
    status: 'published',
    category: 'environment',
    source: {
      provider,
      access: [{ type: 'arcgis', url: `https://services.arcgis.com/x/rest/services/${title}/FeatureServer/0` }],
      placeQuery: { by: ['point', 'county'], radiusMiles: 5, fipsField: 'STCOFIPS' },
      updateCadence: 'weekly',
    },
  }
}

const SITES_META = {
  title: 'Memphis candidate sites',
  status: 'published',
  category: 'land',
}
const SITES_CSV = ['Name,GEOID,lat,lng', 'Old Rail Yard,47157,35.1495,-90.0490'].join('\n')

let fake: FakeS3
let dataDir: string

async function seedLibrary(): Promise<void> {
  fake.seed('library/sources/epa-superfund-npl/meta.json', JSON.stringify(arcgisSource('US EPA', 'NPL')))
  fake.seed('library/sources/epa-brownfields/meta.json', JSON.stringify(arcgisSource('US EPA', 'ACRES')))
  fake.seed('library/sources/fema-nri/meta.json', JSON.stringify(arcgisSource('FEMA', 'NRI')))
  fake.seed('library/sources/tn-transmission/meta.json', JSON.stringify(arcgisSource('EIA', 'Transmission')))
  fake.seed('library/datasets/memphis-sites/meta.json', JSON.stringify(SITES_META))
  fake.seed('library/datasets/memphis-sites/sites.csv', SITES_CSV)
  await reindexCatalog()
}

beforeEach(async () => {
  expect(await initLibraryDb(memPool())).toBe(true)
  fake = new FakeS3()
  dataDir = mkdtempSync(join(tmpdir(), 'blo-working-sets-'))
  await initLibraryBucket({ client: fake as unknown as S3Client, bucket: 'test-bucket', dataDir })
  clearCountyIndex()
  await seedLibrary()
})

afterEach(async () => {
  await placeReportIndexSettled()
  await closeLibraryBucket()
  await closeLibraryDb()
  rmSync(dataDir, { recursive: true, force: true })
})

const POINT_PLACE: SlicePlace = { label: 'Atlanta', lat: ATLANTA.lat, lng: ATLANTA.lng, geoid: '13121', radiusMiles: 5 }

function fetchResult(slug: string, count: number): FetchResult {
  return {
    slug,
    rows: Array.from({ length: count }, (_, i) => ({ Site_Name: `Site ${i + 1}` })),
    columns: ['Site_Name'],
    count,
    truncated: false,
    fetchedAt: new Date().toISOString(),
    cacheKey: 'p33.7490_-84.3880_r5',
    cached: false,
    adapter: 'arcgis',
    place: POINT_PLACE,
  }
}

function fakeFetcher() {
  const calls: string[] = []
  const fn = vi.fn(async (input: { slug: string }) => {
    calls.push(input.slug)
    return fetchResult(input.slug, 1)
  })
  return { fn: fn as any, calls }
}

const fakeCountyValues = vi.fn(async ({ layerId, geoids }: { layerId: string; geoids: string[] }) => ({
  layerId,
  counties: [{ geoid: geoids[0], value: null }],
}))

const fakeAsk = vi.fn(async () => ({
  answer: 'One site within five miles [1].',
  sources: [],
  queries: [],
  places: [],
  counts: { pages: 0, datasets: 0, documents: 0, notes: 0 },
  toolCalls: 0,
})) as any

function deps() {
  const fetcher = fakeFetcher()
  return { fetcher, deps: { fetchForPlace: fetcher.fn, countyValues: fakeCountyValues, ask: fakeAsk } }
}

/**
 * A PUBLISHED set, which is what this suite is about.
 *
 * DP-B1 made `createWorkingSet` default to a draft, and a draft is
 * deliberately not in the catalog — so every assertion here about a catalog
 * row, a list, or a place report scoped by name is an assertion about a
 * published set and says so. `aDraft` below is the other half.
 */
async function aSet(over: Record<string, unknown> = {}) {
  const made = await createWorkingSet({
    name: 'Memphis redevelopment',
    purpose: 'Which parcels can be redeveloped, and what bears on siting',
    whatItAnswers: 'Which parcels are clear enough to redevelop',
    datasets: ['epa-superfund-npl', 'epa-brownfields'],
    layers: ['combined_scores_v2'],
    sites: 'memphis-sites',
    savedBy: 'maria',
    savedById: 1,
    status: 'published',
    ...over,
  })
  if (made.error) throw new Error(made.error)
  return made
}

/** A draft — the default, owned by whoever asked. */
async function aDraft(over: Record<string, unknown> = {}) {
  const made = await createWorkingSet({
    name: 'Memphis sketch',
    datasets: ['epa-superfund-npl'],
    savedBy: 'maria',
    savedById: 1,
    ...over,
  })
  if (made.error) throw new Error(made.error)
  return made
}

// --- The object ---------------------------------------------------------------

describe('the working set as an object', () => {
  it('is a catalog row of its own kind, bucket-first, with the manifest as its meta', async () => {
    const { slug } = await aSet()
    expect(slug).toBe('memphis-redevelopment')
    expect(fake.objects.has(workingSetKey(slug))).toBe(true)

    const entry = await getCatalogEntry(slug)
    expect(entry?.kind).toBe(WORKING_SET_KIND)
    expect(entry?.title).toBe('Memphis redevelopment')
    expect(entry?.meta.datasets).toEqual(['memphis-sites', 'epa-superfund-npl', 'epa-brownfields'])
    expect(entry?.meta.sites).toBe('memphis-sites')
  })

  /** The load-bearing half of §F.1: a set is the data, a view is the framing.
   *  If a viewport ever lands in here the two objects have collapsed. */
  it('holds no framing — no viewport, no sort, no palette, whatever is offered', async () => {
    const { slug } = await aSet({
      // Deliberately pushed in as if a caller had confused the two objects.
      viewport: { center: [0, 0], zoom: 4 },
      sort: 'distance',
      palette: 'viridis',
      filters: [{ column: 'x', op: 'eq', value: 'y' }],
    } as Record<string, unknown>)
    const entry = await getCatalogEntry(slug)
    for (const framing of ['viewport', 'sort', 'palette', 'filters', 'limit', 'regionStates', 'prompt']) {
      expect(entry?.meta[framing]).toBeUndefined()
    }
  })

  it('anchors on a sites dataset, which is a member by definition', async () => {
    const { slug } = await aSet({ datasets: ['epa-superfund-npl'], sites: 'memphis-sites' })
    const set = await getWorkingSet(slug)
    expect(set?.sites).toBe('memphis-sites')
    expect(set?.datasets).toContain('memphis-sites')
  })

  it('survives a reindex unchanged — the bucket is the truth', async () => {
    const { slug } = await aSet()
    const before = await getWorkingSet(slug)
    await reindexCatalog()
    const after = await getWorkingSet(slug)
    // `updatedAt` is derived from the bucket object rather than stored, so it
    // is the one field a rebuild is allowed to re-read.
    expect({ ...after, updatedAt: '' }).toEqual({ ...before, updatedAt: '' })
  })

  it('names what the library no longer has rather than quietly shrinking', async () => {
    const { slug } = await aSet({ datasets: ['epa-superfund-npl', 'never-ingested'], sites: null })
    const set = await getWorkingSet(slug)
    const { entries, missing } = await workingSetMembers(set!)
    expect(entries.map(e => e.slug)).toEqual(['epa-superfund-npl'])
    expect(missing).toEqual(['never-ingested'])
  })

  it('lists its sets, and a non-set slug reads as no set at all', async () => {
    await aSet()
    await createWorkingSet({ name: 'Transmission corridors', datasets: ['tn-transmission'], savedBy: 'maria', savedById: 1, status: 'published' })
    expect((await listWorkingSets()).map(s => s.slug).sort()).toEqual(['memphis-redevelopment', 'transmission-corridors'])
    // A held dataset's slug is not a working set, even though it is a row.
    expect(await getWorkingSet('memphis-sites')).toBeNull()
    expect(await workingSetMemberSlugs('memphis-sites')).toBeNull()
  })

  it('auto-suffixes a repeated name instead of overwriting the first set', async () => {
    const first = await aSet()
    const second = await aSet()
    expect(first.slug).toBe('memphis-redevelopment')
    expect(second.slug).toBe('memphis-redevelopment-2')
  })

  it('refuses a name with no letters or digits in it', async () => {
    expect(await createWorkingSet({ name: '—', savedBy: 'maria', savedById: 1 })).toEqual({ error: 'bad-name' })
  })
})

describe('editing a set', () => {
  it('replaces the named fields and leaves the rest alone', async () => {
    const { slug } = await aSet()
    const updated = await updateWorkingSet(slug, { datasets: ['epa-superfund-npl', 'fema-nri', 'tn-transmission'] })
    // The anchor leads: a set is "these sites, and what bears on them".
    expect(updated?.datasets).toEqual(['memphis-sites', 'epa-superfund-npl', 'fema-nri', 'tn-transmission'])
    // Untouched fields are still there, and the anchor came back with them.
    expect(updated?.purpose).toContain('redeveloped')
    expect(updated?.layers).toEqual(['combined_scores_v2'])
    expect(updated?.savedBy).toBe('maria')
  })

  /**
   * P7-6 keys a stored analysis result on its inputs. Adding a twelfth dataset
   * must not silently discard a proximity column somebody is already quoting,
   * so an edit never touches `derived` — which is also the whole reason the
   * field is declared in P7-1 rather than invented later.
   */
  it('never touches the derived columns analysis wrote onto the set', async () => {
    const { slug } = await aSet()
    const key = workingSetKey(slug)
    const manifest = JSON.parse(fake.objects.get(key)!.toString('utf8'))
    fake.seed(
      key,
      JSON.stringify({ ...manifest, derived: [{ id: 'miles-to-transmission', computedBy: 'proximity' }] }),
    )
    await reindexCatalog()
    expect((await getWorkingSet(slug))?.derived).toHaveLength(1)

    const updated = await updateWorkingSet(slug, { purpose: 'narrowed to two counties' })
    expect(updated?.derived).toEqual([{ id: 'miles-to-transmission', computedBy: 'proximity' }])
    expect(updated?.purpose).toBe('narrowed to two counties')
    // And the count reaches the sentence the catalog shows.
    expect(describeWorkingSet(updated!)).toContain('1 derived column')
  })

  it('reads a hand-edited manifest tolerantly instead of throwing', async () => {
    const doc = readWorkingSet(
      { title: '  ', datasets: ['a', 'a', 42, ' b '], layers: 'not-a-list', sites: 'c', purpose: 7 },
      'fallback-slug',
    )
    expect(doc.title).toBe('fallback-slug')
    expect(doc.datasets).toEqual(['c', 'a', 'b'])
    expect(doc.layers).toEqual([])
    expect(doc.purpose).toBe('')
  })

  it('an update to a slug that is not a set is a miss, not a new set', async () => {
    expect(await updateWorkingSet('memphis-sites', { purpose: 'x' })).toBeNull()
    expect(await updateWorkingSet('nothing-here', { purpose: 'x' })).toBeNull()
    expect((await searchCatalog({ kind: WORKING_SET_KIND })).length).toBe(0)
  })

  it('describes itself by counting, with the purpose leading', async () => {
    const { slug } = await aSet()
    const line = describeWorkingSet((await getWorkingSet(slug))!)
    expect(line).toBe(
      'Working set · Which parcels can be redeveloped, and what bears on siting · 3 datasets · 1 layer · anchored on memphis-sites',
    )
  })

  it('writes a manifest a reindex can rebuild the row from, and nothing more', async () => {
    const doc = readWorkingSet((await getCatalogEntry((await aSet()).slug))!.meta, 'memphis-redevelopment')
    expect(Object.keys(workingSetManifest(doc)).sort()).toEqual([
      'category',
      'datasets',
      'description',
      'layers',
      'purpose',
      'savedAt',
      'savedBy',
      'savedById',
      'sites',
      'status',
      'tags',
      'title',
      // DP-B1: what a published set says it answers. `status` was already
      // here and was the literal `'published'`; it is the set's own standing
      // now, which is what lets the catalog's archived filter see a set.
      'whatItAnswers',
    ])
  })
})

// --- A set and its views ------------------------------------------------------

describe('a set and the views that present it', () => {
  async function view(name: string, workingSet?: string) {
    const made = await createSavedView({
      name,
      type: 'map',
      state: { layers: [{ layerId: 'combined_scores_v2', weight: 1 }], viewport: { center: [-90, 35], zoom: 8 } },
      results: [],
      savedBy: 'maria',
      savedById: 1,
      ...(workingSet ? { workingSet } : {}),
    })
    if (made.error) throw new Error(made.error)
    return made.slug
  }

  it('carries more than one view, each pointing at the same set', async () => {
    const { slug } = await aSet()
    const framed = await view('Memphis cluster', slug)
    const sorted = await view('Memphis by distance', slug)

    expect((await getSavedView(framed))?.workingSet).toBe(slug)
    expect((await getSavedView(sorted))?.workingSet).toBe(slug)

    const presenting = (await searchCatalog({ kind: 'view' })).filter(v => v.meta.workingSet === slug)
    expect(presenting.map(v => v.slug).sort()).toEqual([sorted, framed].sort())

    // Two framings, one set — and so one answer about what the rows are.
    const sets = await Promise.all(presenting.map(v => workingSetMemberSlugs(String(v.meta.workingSet))))
    expect(sets[0]).toEqual(sets[1])
  })

  /**
   * Spec §F.1, approved and not negotiable: an existing view keeps a null
   * pointer and behaves exactly as it does today. Ad-hoc, not legacy.
   */
  it('leaves an ad-hoc view with no pointer at all — not an empty one', async () => {
    const adhoc = await view('Just exploring')
    const doc = await getSavedView(adhoc)
    expect(doc?.workingSet).toBeUndefined()
    expect('workingSet' in JSON.parse(fake.objects.get(`library/views/${adhoc}.json`)!.toString('utf8'))).toBe(false)
    // The row says '' — a stated absence that matches no set, the same way a
    // map view's `dataset` is ''.
    expect((await getCatalogEntry(adhoc))?.meta.workingSet).toBe('')
  })

  it('promotes an ad-hoc view: the set is created and the view points at it', async () => {
    const adhoc = await view('Just exploring')
    const made = await createWorkingSet({
      name: 'Promoted from exploring',
      layers: ['combined_scores_v2'],
      fromView: adhoc,
      savedBy: 'maria',
      savedById: 1,
      status: 'published',
    })
    if (made.error) throw new Error(made.error)
    const pointed = await setViewWorkingSet(adhoc, made.slug)
    expect(pointed.error).toBeUndefined()

    expect((await getSavedView(adhoc))?.workingSet).toBe(made.slug)
    expect((await getWorkingSet(made.slug))?.fromView).toBe(adhoc)
    // The view's own state is untouched by being promoted.
    expect((await getSavedView(adhoc))?.state.viewport).toEqual({ center: [-90, 35], zoom: 8 })
  })

  it('un-points a view back to exactly the document it was before', async () => {
    const { slug } = await aSet()
    const pointed = await view('Memphis cluster', slug)
    await setViewWorkingSet(pointed, null)
    const raw = JSON.parse(fake.objects.get(`library/views/${pointed}.json`)!.toString('utf8'))
    expect('workingSet' in raw).toBe(false)
    expect((await getCatalogEntry(pointed))?.meta.workingSet).toBe('')
  })

  it('pointing something that is not a view is a miss', async () => {
    const { slug } = await aSet()
    expect(await setViewWorkingSet('memphis-sites', slug)).toEqual({ error: 'not-found' })
  })

  it('survives a reindex: the pointer is in the document, not only the row', async () => {
    const { slug } = await aSet()
    const pointed = await view('Memphis cluster', slug)
    await reindexCatalog()
    expect((await getCatalogEntry(pointed))?.meta.workingSet).toBe(slug)
    expect((await getSavedView(pointed))?.workingSet).toBe(slug)
  })
})

// --- The reason the object exists --------------------------------------------

describe('a place report run inside a working set', () => {
  /**
   * THE acceptance test. `applicableSources` filters candidates with
   * `fitsPlace` and nothing else — a question about *where*, never about
   * *what was asked*. Four sources fit this place; the set names two.
   */
  it('asks that set’s sources and no others', async () => {
    const { slug } = await aSet()
    const { fetcher, deps: d } = deps()

    const { report } = await runPlaceReport({ point: ATLANTA, geoid: '13121', workingSet: slug, deps: d })

    expect(fetcher.calls.sort()).toEqual(['epa-brownfields', 'epa-superfund-npl'])
    expect(report.sections.map(s => s.slug).sort()).toEqual(['epa-brownfields', 'epa-superfund-npl'])
    // The held table and the anchor are in the set but are not sources, so
    // they are not asked — a set of five does not become five agency requests.
    expect(fetcher.calls).not.toContain('memphis-sites')
  })

  it('and the same place unscoped still asks all of them', async () => {
    const { slug } = await aSet()
    const scoped = deps()
    await runPlaceReport({ point: ATLANTA, geoid: '13121', workingSet: slug, deps: scoped.deps })
    const everything = deps()
    const { report } = await runPlaceReport({ point: ATLANTA, geoid: '13121', deps: everything.deps })
    expect(everything.fetcher.calls).toHaveLength(4)
    expect(report.sections).toHaveLength(4)
    expect(scoped.fetcher.calls).toHaveLength(2)
  })

  it('refuses a set that does not exist rather than running all of them', async () => {
    const { fetcher, deps: d } = deps()
    await expect(
      runPlaceReport({ point: ATLANTA, geoid: '13121', workingSet: 'no-such-set', deps: d }),
    ).rejects.toThrow(PlaceScopeError)
    expect(fetcher.calls).toEqual([])
  })

  it('refuses a set that names nothing yet, rather than reporting "nothing found"', async () => {
    const made = await createWorkingSet({ name: 'Empty so far', savedBy: 'maria', savedById: 1, status: 'published' })
    if (made.error) throw new Error(made.error)
    const { fetcher, deps: d } = deps()
    await expect(
      runPlaceReport({ point: ATLANTA, geoid: '13121', workingSet: made.slug, deps: d }),
    ).rejects.toThrow(/names no datasets yet/)
    expect(fetcher.calls).toEqual([])
  })

  it('narrows within a set rather than reaching outside it', async () => {
    const { slug } = await aSet()
    const { fetcher, deps: d } = deps()
    await runPlaceReport({
      point: ATLANTA,
      geoid: '13121',
      workingSet: slug,
      // `fema-nri` is not in the set, so naming it cannot add it.
      sources: ['epa-superfund-npl', 'fema-nri'],
      deps: d,
    })
    expect(fetcher.calls).toEqual(['epa-superfund-npl'])
  })

  /**
   * The existing rule, unchanged and deliberately so: a scoped report is a
   * different document and must never be served as, or saved over, the full
   * one. Storing a scoped result under its own key is P7-6's job, where it is
   * keyed on inputs rather than on a clock.
   */
  it('is neither served from nor saved to the whole-place cache', async () => {
    const { slug } = await aSet()
    await runPlaceReport({ point: ATLANTA, geoid: '13121', workingSet: slug, deps: deps().deps })
    expect(fake.objects.has('library/derived/place/p33.7490_-84.3880_r5.json')).toBe(false)
  })
})

// --- DP-A1: the layers follow the datasets, server-side ------------------------

/**
 * DP-A1 — adoption lives in `updateWorkingSet`.
 *
 * It lived in the chat tool and nowhere else, so the set page's Add/Remove
 * left a set holding a table nothing drew: the header's layer count and the
 * map disagreed with the member list in the same view. Real datasets with
 * real layer blocks here, through a real reindex, because adoption has to
 * agree with `listInternalLayers` or it hands `build_index` an id the layer
 * service does not serve.
 */
describe('a set adopts and lets go of its datasets’ layers (DP-A1)', () => {
  beforeEach(async () => {
    fake.seed('library/datasets/broadband-county/broadband.csv', 'GEOID,pct\n47157,88.2\n01001,71.0\n')
    fake.seed(
      'library/datasets/broadband-county/meta.json',
      JSON.stringify({
        title: 'Broadband availability',
        category: 'infrastructure',
        status: 'published',
        layer: {
          geometry: 'county',
          geoKey: 'GEOID',
          valueKey: 'pct',
          name: 'Fixed broadband at 100/20',
          measures: [{ valueKey: 'pct', name: 'Same column, as a measure' }],
        },
      }),
    )
    fake.seed('library/datasets/drinking-water/water.csv', 'GEOID,viol\n47157,3\n')
    fake.seed(
      'library/datasets/drinking-water/meta.json',
      JSON.stringify({
        title: 'Drinking water quality',
        category: 'environment',
        status: 'published',
        layer: { geometry: 'county', geoKey: 'GEOID', valueKey: 'viol', name: 'Drinking water violations' },
      }),
    )
    await reindexCatalog()
  })

  async function infrastructure() {
    const made = await createWorkingSet({
      name: 'Infrastructure access',
      datasets: ['broadband-county'],
      savedBy: 'maria',
      savedById: 1,
      status: 'published',
    })
    if (made.error) throw new Error(made.error)
    return made.slug
  }

  it('brings a newly added dataset’s own layer in, and says which', async () => {
    const slug = await infrastructure()
    const after = await updateWorkingSet(slug, { datasets: ['broadband-county', 'drinking-water'] })
    expect(after?.adoptedLayers).toEqual(['internal-drinking-water'])
    expect(after?.removedLayers).toEqual([])
    expect(after?.layers).toEqual(['internal-broadband-county', 'internal-drinking-water'])
  })

  /** Only the PRIMARY layer. A dataset's measures are reachable through the
   *  layer list and `build_index` takes any of them; adopting them all would
   *  be a layer list nobody chose. */
  it('adopts a dataset’s own layer and never its measures', async () => {
    const made = await createWorkingSet({
      name: 'Just broadband',
      datasets: ['broadband-county'],
      savedBy: 'maria',
      savedById: 1,
      status: 'published',
    })
    if (made.error) throw new Error(made.error)
    expect(made.adoptedLayers).toEqual(['internal-broadband-county'])
  })

  it('takes a removed dataset’s layer out, and its measures with it', async () => {
    const slug = await infrastructure()
    await updateWorkingSet(slug, {
      datasets: ['broadband-county', 'drinking-water'],
    })
    // A measure the person weighed into something, added by hand.
    await updateWorkingSet(slug, {
      layers: ['internal-broadband-county', 'internal-broadband-county~pct', 'internal-drinking-water'],
    })
    const after = await updateWorkingSet(slug, { datasets: ['drinking-water'] })
    expect(after?.removedLayers).toEqual(['internal-broadband-county', 'internal-broadband-county~pct'])
    expect(after?.layers).toEqual(['internal-drinking-water'])
  })

  /** The honest rule: a layer is let go only when its own dataset just left.
   *  A public layer somebody chose is not traceable to a dataset at all, so
   *  there is no evidence it was ever adopted — and guessing would silently
   *  delete somebody's choice. */
  it('never touches a layer whose dataset is still there, or one with no dataset', async () => {
    const slug = await infrastructure()
    await updateWorkingSet(slug, { layers: ['internal-broadband-county', 'combined_scores_v2'] })
    const after = await updateWorkingSet(slug, { datasets: ['broadband-county', 'drinking-water'] })
    expect(after?.layers).toEqual([
      'internal-broadband-county',
      'combined_scores_v2',
      'internal-drinking-water',
    ])
    expect(after?.removedLayers).toEqual([])
  })

  /** Passing `layers` is a decision about what the set draws. A server that
   *  added to it would be overruling the person who made it. */
  it('honours an explicit layers update as authoritative, adopting nothing', async () => {
    const slug = await infrastructure()
    const after = await updateWorkingSet(slug, {
      datasets: ['broadband-county', 'drinking-water'],
      layers: ['combined_scores_v2'],
    })
    expect(after?.layers).toEqual(['combined_scores_v2'])
    expect(after?.adoptedLayers).toEqual([])
    expect(after?.removedLayers).toEqual([])
  })

  it('adopts nothing when the datasets did not change', async () => {
    const slug = await infrastructure()
    const after = await updateWorkingSet(slug, { purpose: 'Just a new sentence' })
    expect(after?.adoptedLayers).toEqual([])
    expect(after?.layers).toEqual(['internal-broadband-county'])
  })

  /** A dataset with no layer block draws nothing, and nothing is invented
   *  for it — `epa-superfund-npl` is a source we only point at. */
  it('invents no layer for a dataset that does not draw', async () => {
    const slug = await infrastructure()
    const after = await updateWorkingSet(slug, { datasets: ['broadband-county', 'epa-superfund-npl'] })
    expect(after?.adoptedLayers).toEqual([])
  })
})

// --- DP-B1: the lifecycle ------------------------------------------------------

/**
 * DP-B1 — a set is private until somebody publishes it.
 *
 * Before this, every save landed in the team's library under
 * `library/working-sets/` with a catalog row, so a half-built set made while
 * poking at the map was indistinguishable from a curated one somebody stands
 * behind. The load-bearing claim of the whole ticket is in the first test: a
 * draft has **no catalog row**, so there is nothing for a search, a facet or
 * a list to have to remember to exclude.
 */
describe('a draft working set (DP-B1)', () => {
  const MARIA = { id: 1, role: 'internal' }
  const SAM = { id: 2, role: 'internal' }
  const ADMIN = { id: 9, role: 'admin' }

  it('is the default, and lives in the bucket with no catalog row at all', async () => {
    const made = await aDraft()
    expect(made.status).toBe('draft')
    expect(fake.objects.has(draftKey(1, made.slug))).toBe(true)
    expect(fake.objects.has(workingSetKey(made.slug))).toBe(false)
    expect(await getCatalogEntry(made.slug)).toBeNull()
    // And it is not in the library's own list of sets.
    expect((await listWorkingSets()).map(s => s.slug)).not.toContain(made.slug)
  })

  it('reads back for its owner, and as nothing at all for anybody else', async () => {
    const { slug } = await aDraft()
    expect((await getWorkingSet(slug, { actor: MARIA }))?.title).toBe('Memphis sketch')
    expect(await getWorkingSet(slug, { actor: SAM })).toBeNull()
    // Not a 403 anywhere: whether a colleague has a draft by that name is
    // their business, so it reads as missing.
    expect(await getWorkingSet(slug, { actor: { id: null } })).toBeNull()
  })

  it('reads back for anybody holding its share key, and not for a wrong one', async () => {
    const made = await aDraft()
    const key = made.shareKey!
    expect(key).toMatch(/^[0-9a-f]{32}$/)
    expect((await getWorkingSet(made.slug, { actor: SAM, share: key }))?.title).toBe('Memphis sketch')
    expect(await getWorkingSet(made.slug, { actor: SAM, share: `${key.slice(0, 31)}0` })).toBeNull()
    expect(await getWorkingSet(made.slug, { actor: SAM, share: '' })).toBeNull()
  })

  it('reads back for an admin without one', async () => {
    const { slug } = await aDraft()
    expect((await getWorkingSet(slug, { actor: ADMIN }))?.title).toBe('Memphis sketch')
  })

  it('is listed to its owner beside the published sets, and to nobody else', async () => {
    await aSet()
    const draft = await aDraft()
    const mine = await listWorkingSets({ actor: MARIA })
    expect(mine.map(s => s.slug).sort()).toEqual([draft.slug, 'memphis-redevelopment'].sort())
    expect(mine.find(s => s.slug === draft.slug)?.status).toBe('draft')
    expect((await listWorkingSets({ actor: SAM })).map(s => s.slug)).toEqual(['memphis-redevelopment'])
    expect((await listDrafts(2))).toEqual([])
  })

  it('still takes an edit, and still carries its derived columns', async () => {
    const { slug } = await aDraft()
    const after = await updateWorkingSet(slug, { datasets: ['epa-superfund-npl', 'fema-nri'] })
    expect(after?.datasets).toEqual(['epa-superfund-npl', 'fema-nri'])
    expect(after?.status).toBe('draft')
    // Still in the drafts tree, and still not a row.
    expect(fake.objects.has(draftKey(1, slug))).toBe(true)
    expect(await getCatalogEntry(slug)).toBeNull()
  })

  it('cannot take a published set’s slug, and a published set cannot take a draft’s', async () => {
    const draft = await aDraft({ name: 'Collision' })
    const second = await aDraft({ name: 'Collision' })
    expect(second.slug).toBe(`${draft.slug}-2`)
    const published = await createWorkingSet({
      name: 'Collision',
      savedBy: 'maria',
      savedById: 1,
      status: 'published',
    })
    if (published.error) throw new Error(published.error)
    expect(published.slug).toBe('collision-3')
  })

  it('a reindex walks past the drafts tree and lists only the published sets', async () => {
    await aSet()
    const draft = await aDraft()
    const result = await reindexCatalog()
    expect(result.indexed).toBeGreaterThan(0)
    expect(await getCatalogEntry(draft.slug)).toBeNull()
    expect((await searchCatalog({ kind: WORKING_SET_KIND })).map(r => r.slug)).toEqual([
      'memphis-redevelopment',
    ])
    // The document is still there — walked past, not deleted.
    expect(fake.objects.has(draftKey(1, draft.slug))).toBe(true)
    expect([...fake.objects.keys()].some(k => k.startsWith(DRAFTS_PREFIX))).toBe(true)
  })
})

describe('publishing a set (DP-B1)', () => {
  const MARIA = { id: 1, role: 'internal' }
  const SAM = { id: 2, role: 'internal' }

  const SAYS = {
    purpose: 'What bears on siting in Memphis',
    whatItAnswers: 'Which parcels are clear enough to redevelop',
  }

  it('needs what it is for and what it answers, by name', async () => {
    const { slug } = await aDraft()
    expect(await publishWorkingSet(slug, { whatItAnswers: 'x', actor: MARIA })).toEqual({ error: 'no-purpose' })
    expect(await publishWorkingSet(slug, { purpose: 'x', actor: MARIA })).toEqual({
      error: 'no-what-it-answers',
    })
    // Nothing moved on a refusal.
    expect(fake.objects.has(draftKey(1, slug))).toBe(true)
    expect(await getCatalogEntry(slug)).toBeNull()
  })

  it('moves the files and makes the catalog row', async () => {
    const { slug } = await aDraft()
    const done = await publishWorkingSet(slug, { ...SAYS, actor: MARIA })
    expect(done.error).toBeUndefined()
    expect(fake.objects.has(workingSetKey(slug))).toBe(true)
    expect(fake.objects.has(draftKey(1, slug))).toBe(false)
    const entry = await getCatalogEntry(slug)
    expect(entry?.kind).toBe(WORKING_SET_KIND)
    expect(entry?.status).toBe('published')
    expect(entry?.meta.whatItAnswers).toBe(SAYS.whatItAnswers)
    // And the share key is gone: a published set needs no secret, and a link
    // handed out while it was a draft must not keep working as one.
    expect((await getWorkingSet(slug))?.shareKey).toBeUndefined()
    expect(entry?.meta.shareKey).toBeUndefined()
  })

  it('refuses a second set holding exactly the same datasets and layers, naming the first', async () => {
    await aSet({ name: 'Already here', status: 'published' })
    const twin = await aDraft({
      name: 'Rebuilt by somebody else',
      datasets: ['epa-superfund-npl', 'epa-brownfields'],
      layers: ['combined_scores_v2'],
      sites: 'memphis-sites',
    })
    const done = await publishWorkingSet(twin.slug, { ...SAYS, actor: MARIA })
    expect(done).toEqual({ error: 'duplicate', slug: 'already-here', title: 'Already here' })
    // Order is not identity: the same members listed differently are the same
    // set, which is the whole point of the check.
    const forced = await publishWorkingSet(twin.slug, { ...SAYS, force: true, actor: MARIA })
    expect(forced.error).toBeUndefined()
  })

  it('is not somebody else’s to publish', async () => {
    const { slug } = await aDraft()
    expect(await publishWorkingSet(slug, { ...SAYS, actor: SAM })).toEqual({ error: 'not-found' })
  })

  it('refuses to publish what is already published', async () => {
    const { slug } = await aSet()
    expect(await publishWorkingSet(slug, { ...SAYS, actor: MARIA })).toEqual({ error: 'not-draft' })
  })

  it('unpublishes back to a draft, row gone, with a NEW share key', async () => {
    const { slug } = await aDraft()
    const published = await publishWorkingSet(slug, { ...SAYS, actor: MARIA })
    expect(published.error).toBeUndefined()
    const back = await unpublishWorkingSet(slug, MARIA)
    expect(back.error).toBeUndefined()
    if (back.error) throw new Error(back.error)
    expect(back.set.status).toBe('draft')
    expect(back.set.shareKey).toMatch(/^[0-9a-f]{32}$/)
    expect(back.set.shareKey).not.toBe((await aDraft({ name: 'other' })).shareKey)
    expect(await getCatalogEntry(slug)).toBeNull()
    expect(fake.objects.has(draftKey(1, slug))).toBe(true)
    expect(fake.objects.has(workingSetKey(slug))).toBe(false)
  })

  it('carries a derived column’s file across the move', async () => {
    const { slug } = await aDraft()
    // A column too big to sit on the manifest lands beside it, which is what
    // P7-1's directory layout exists for — and what a publish that only
    // copied the manifest would leave behind.
    const big: Record<string, number> = {}
    for (let i = 0; i < 4000; i++) big[String(10000 + i)] = i + 0.123456789
    const { putDerivedColumns } = await import('./libraryWorkingSets.js')
    await putDerivedColumns(slug, [
      { id: 'wide', label: 'Wide', unit: '', method: 'test', values: big },
    ])
    expect(fake.objects.has(`library/drafts/1/${slug}/derived/wide.json`)).toBe(true)
    const done = await publishWorkingSet(slug, { ...SAYS, actor: MARIA })
    expect(done.error).toBeUndefined()
    expect(fake.objects.has(`library/working-sets/${slug}/derived/wide.json`)).toBe(true)
    expect(fake.objects.has(`library/drafts/1/${slug}/derived/wide.json`)).toBe(false)
  })
})

describe('archiving and restoring a set (DP-B1)', () => {
  const MARIA = { id: 1, role: 'internal' }

  it('hides an archived set from the lists and still opens it by slug', async () => {
    const { slug } = await aSet()
    const done = await archiveWorkingSet(slug, MARIA)
    expect(done.error).toBeUndefined()
    expect((await getCatalogEntry(slug))?.status).toBe('archived')
    expect((await listWorkingSets()).map(s => s.slug)).not.toContain(slug)
    // The row stays, so every link to it keeps working. This is the ONLY
    // answer to "this set is finished with" — a published set is never
    // deleted.
    expect((await getWorkingSet(slug))?.status).toBe('archived')
    expect((await listWorkingSets({ status: 'archived' })).map(s => s.slug)).toEqual([slug])
  })

  it('restores it to the list', async () => {
    const { slug } = await aSet()
    await archiveWorkingSet(slug, MARIA)
    const back = await restoreWorkingSet(slug, MARIA)
    expect(back.error).toBeUndefined()
    expect((await listWorkingSets()).map(s => s.slug)).toContain(slug)
  })

  it('survives a reindex as archived, which is what made `status` the set’s own', async () => {
    const { slug } = await aSet()
    await archiveWorkingSet(slug, MARIA)
    await reindexCatalog()
    expect((await getCatalogEntry(slug))?.status).toBe('archived')
    expect((await listWorkingSets()).map(s => s.slug)).not.toContain(slug)
  })

  it('refuses to archive a draft — there is nothing published to put away', async () => {
    const { slug } = await aDraft()
    expect(await archiveWorkingSet(slug, MARIA)).toEqual({ error: 'not-published' })
  })
})

describe('deleting a draft (DP-B1)', () => {
  const MARIA = { id: 1, role: 'internal' }
  const SAM = { id: 2, role: 'internal' }
  const ADMIN = { id: 9, role: 'admin' }

  it('moves it to the owner’s trash and takes it out of their list', async () => {
    const { slug } = await aDraft()
    const done = await deleteDraft(slug, MARIA)
    expect(done.error).toBeUndefined()
    if (done.error) throw new Error(done.error)
    expect(done.set.deletedAt).toBeTruthy()
    expect(fake.objects.has(draftKey(1, slug))).toBe(false)
    expect(fake.objects.has(`${draftTrashPrefix(1, slug)}meta.json`)).toBe(true)
    expect(await getWorkingSet(slug, { actor: MARIA })).toBeNull()
    expect(await listDrafts(1)).toEqual([])
  })

  it('undoes, within the day', async () => {
    const { slug } = await aDraft()
    await deleteDraft(slug, MARIA)
    const back = await undeleteDraft(slug, MARIA)
    expect(back.error).toBeUndefined()
    expect((await getWorkingSet(slug, { actor: MARIA }))?.title).toBe('Memphis sketch')
    expect(fake.objects.has(`${draftTrashPrefix(1, slug)}meta.json`)).toBe(false)
  })

  it('refuses an undo past the window', async () => {
    const { slug } = await aDraft()
    await deleteDraft(slug, MARIA)
    // Stamped two days ago, by hand — the clock is the only thing this test
    // cannot wait for.
    const key = `${draftTrashPrefix(1, slug)}meta.json`
    const doc = JSON.parse(fake.objects.get(key)!.toString('utf8'))
    doc.deletedAt = new Date(Date.now() - 2 * 86_400_000).toISOString()
    fake.seed(key, JSON.stringify(doc))
    expect(await undeleteDraft(slug, MARIA)).toEqual({ error: 'expired' })
  })

  /** An admin can unpublish or archive somebody's set, because those are
   *  decisions about the team's library. Throwing away their unfinished work
   *  is not one. */
  it('is the owner’s alone — not a colleague’s, not an admin’s', async () => {
    const { slug } = await aDraft()
    expect(await deleteDraft(slug, SAM)).toEqual({ error: 'not-found' })
    expect(await deleteDraft(slug, ADMIN)).toEqual({ error: 'forbidden' })
    expect(fake.objects.has(draftKey(1, slug))).toBe(true)
  })

  it('never deletes a published set', async () => {
    const { slug } = await aSet()
    expect(await deleteDraft(slug, MARIA)).toEqual({ error: 'not-draft' })
    expect(fake.objects.has(workingSetKey(slug))).toBe(true)
  })
})
