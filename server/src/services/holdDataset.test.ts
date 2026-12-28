import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { newDb } from 'pg-mem'
import type { Pool as PgPool } from 'pg'
import type { S3Client } from '@aws-sdk/client-s3'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FakeS3 } from '../testutils/fakeS3.js'

/**
 * Hold a set's county table as a dataset (DP-D1).
 *
 * The real catalog, the real bucket, the real tabular reader and the real
 * layer manifest, like the composite suite: what is judged here is the seam
 * between them, so nothing is injected. The fixture is a set of two held
 * county layers about water, a public registry layer, a point layer (whose
 * `~count` roll-up is the column the table shows) and one stored index — so
 * every kind of column the table can have is in play, and the filing rule has
 * a majority to find.
 */

process.env.SESSION_HMAC_SECRET = process.env.SESSION_HMAC_SECRET || 'test-secret-0123456789abcdef0123456789abcdef'

const { initLibraryDb, closeLibraryDb, libraryQuery } = await import('./libraryDb.js')
const { initLibraryBucket, closeLibraryBucket, getFile } = await import('./libraryBucket.js')
const { reindexCatalog, getCatalogEntry } = await import('./libraryCatalog.js')
const { createWorkingSet, putDerivedColumns } = await import('./libraryWorkingSets.js')
const { clearTabularCache } = await import('./libraryTabular.js')
const { clearInternalLayerBounds, listInternalLayers, readInternalLayerValues } = await import('./internalLayers.js')
const { clearAnalysisInputMemo } = await import('./analysisInputs.js')
const { clearPublicLayerCache } = await import('./publicLayerValues.js')
const { HoldError, dominantTopic, holdSetAsDataset } = await import('./holdDataset.js')

function memPool(): PgPool {
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
  return new Pool() as unknown as PgPool
}

// --- The fixture -------------------------------------------------------------

/** A held county layer. Five counties, one of them a counted ZERO — the fact
 *  the file has to keep apart from a blank. */
const WELLS_CSV = [
  'GEOID,violations',
  '47157,3',
  '28033,0',
  '13121,12',
  '01001,5',
  '04019,7',
].join('\n')

/** A second held county layer, missing two of the five above — so "blank is
 *  not zero" has a blank to write. */
const LEAD_CSV = ['GEOID,lead_pct', '47157,4.5', '13121,1.25', '01001,0'].join('\n')

function countyMeta(title: string, file: string, valueKey: string, category: string, over: Record<string, unknown> = {}) {
  return {
    title,
    status: 'published',
    category,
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
    ...over,
  }
}

/** A point layer with a declared county column, so its roll-up is counted off
 *  the column rather than off a point-in-polygon pass. */
const PLANTS_META = {
  title: 'Treatment plants',
  status: 'published',
  category: 'infrastructure',
  dates: { covers: '2021' },
  layer: {
    geometry: 'point',
    name: 'Treatment plants',
    file: 'plants.csv',
    latKey: 'lat',
    lngKey: 'lng',
    labelKey: 'name',
    popupFields: [],
    rollup: { countyKey: 'GEOID', noun: 'plants' },
  },
}

const PLANTS_CSV = [
  'name,lat,lng,GEOID',
  'Shelby Works,35.06,-90.15,47157',
  'Memphis North,35.2,-90.0,47157',
  'Fulton Plant,33.75,-84.39,13121',
].join('\n')

let fake: FakeS3
let dataDir: string

async function seedLibrary(): Promise<void> {
  fake.seed('library/datasets/wells/meta.json', JSON.stringify(countyMeta('Well violations', 'wells.csv', 'violations', 'water')))
  fake.seed('library/datasets/wells/wells.csv', WELLS_CSV)
  fake.seed(
    'library/datasets/lead/meta.json',
    JSON.stringify(countyMeta('Lead exceedances', 'lead.csv', 'lead_pct', 'water', { dates: { covers: '2019/2021' } })),
  )
  fake.seed('library/datasets/lead/lead.csv', LEAD_CSV)
  fake.seed('library/datasets/plants/meta.json', JSON.stringify(PLANTS_META))
  fake.seed('library/datasets/plants/plants.csv', PLANTS_CSV)
  await reindexCatalog()
}

/** A PUBLISHED set naming both held county layers, the point layer and a
 *  public registry layer. */
async function aSet(over: Record<string, unknown> = {}): Promise<string> {
  const made = await createWorkingSet({
    name: 'Drinking water pressure',
    purpose: 'Where the water systems are worst',
    whatItAnswers: 'Which counties have the worst drinking water',
    datasets: ['wells', 'lead', 'plants'],
    layers: ['internal-wells', 'internal-lead', 'internal-plants'],
    savedBy: 'maria',
    savedById: 1,
    status: 'published' as const,
    ...over,
  })
  if (made.error) throw new Error(made.error)
  return made.slug
}

/** One stored index on the set, with the formula a held dataset's lineage has
 *  to be able to print. */
async function withIndex(slug: string): Promise<void> {
  await putDerivedColumns(slug, [
    {
      id: 'water-stress',
      label: 'Water stress',
      unit: 'index',
      method: 'Weighted index of 2 county layers, each min–max normalised over its own counties.',
      values: { '47157': 88.5, '13121': 41, '01001': 0 },
      analysis: {
        type: 'composite',
        terms: [
          { layer: 'internal-wells', weight: 7, direction: 'lower_better' },
          { layer: 'internal-lead', weight: 3, direction: 'higher_better' },
        ],
        by: 'maria',
      },
    },
  ])
}

/** The written CSV, split into lines. */
async function heldCsv(slug: string): Promise<string[]> {
  const body = await getFile(`library/datasets/${slug}/${slug}.csv`, { fresh: true })
  return body.toString('utf8').trimEnd().split('\n')
}

async function heldManifest(slug: string): Promise<Record<string, any>> {
  const body = await getFile(`library/datasets/${slug}/meta.json`, { fresh: true })
  return JSON.parse(body.toString('utf8'))
}

beforeEach(async () => {
  expect(await initLibraryDb(memPool())).toBe(true)
  fake = new FakeS3()
  dataDir = mkdtempSync(join(tmpdir(), 'blo-hold-'))
  await initLibraryBucket({ client: fake as unknown as S3Client, bucket: 'test-bucket', dataDir })
  clearTabularCache()
  clearInternalLayerBounds()
  clearAnalysisInputMemo()
  clearPublicLayerCache()
  await seedLibrary()
})

afterEach(async () => {
  await closeLibraryBucket()
  await closeLibraryDb()
  rmSync(dataDir, { recursive: true, force: true })
})

describe('holdSetAsDataset (DP-D1)', () => {
  it('writes the 0 a layer counts an absent county as, and blanks the 0 that is no figure', async () => {
    const meta = countyMeta('Well violations', 'wells.csv', 'violations', 'water', { coverage: { counties: ['47157', '47167'] } })
    ;(meta as any).layer.missing = { absent: 'zero' }
    fake.seed('library/datasets/wells/meta.json', JSON.stringify(meta))
    fake.seed('library/datasets/wells/wells.csv', 'GEOID,violations\n47157,9\n')
    const lead = countyMeta('Lead exceedances', 'lead.csv', 'lead_pct', 'water')
    ;(lead as any).layer.missing = { zero: 'not_reported' }
    fake.seed('library/datasets/lead/meta.json', JSON.stringify(lead))
    fake.seed('library/datasets/lead/lead.csv', 'GEOID,lead_pct\n47157,0\n47167,5\n')
    await reindexCatalog()

    const slug = await aSet({ datasets: ['wells', 'lead'], layers: ['internal-wells', 'internal-lead'] })
    const held = await holdSetAsDataset({ set: slug, name: 'Read by the rule', whatItAnswers: 'x', columns: 'all', primary: 'internal-wells', by: 'maria', byId: 1 } as any)
    const rows = await heldCsv(held.dataset)
    expect(rows.find(r => r.startsWith('47157'))).toMatch(/,9,$/)
    expect(rows.find(r => r.startsWith('47167'))).toMatch(/,0,5$/)
  })

  it('writes a dataset whose manifest says where it came from and how', async () => {
    const slug = await aSet()
    await withIndex(slug)

    const held = await holdSetAsDataset({
      set: slug,
      name: 'Water pressure by county',
      whatItAnswers: 'Which counties have the worst drinking water, in one table',
      columns: 'all',
      primary: 'water-stress',
      by: 'maria',
      byId: 1,
    })

    expect(held).toMatchObject({
      dataset: 'water-pressure-by-county',
      href: '/library/water-pressure-by-county',
      title: 'Water pressure by county',
      layerId: 'internal-water-pressure-by-county',
      primary: 'water_stress',
    })
    // Four columns: two county layers, the point layer's `~count` roll-up,
    // and the index.
    expect(held.columns).toBe(4)
    expect(held.rows).toBe(5)

    const meta = await heldManifest(held.dataset)
    expect(meta.title).toBe('Water pressure by county')
    expect(meta.organization).toBe('blo')
    expect(meta.status).toBe('published')
    // Three of the four columns are about water; the filing follows them.
    expect(meta.category).toBe('water')
    expect(meta.source).toContain('set:' + slug)
    expect(meta.whatItAnswers).toBe('Which counties have the worst drinking water, in one table')
    expect(meta.description).toContain('5 counties')
    expect(meta.tags).toEqual(['infrastructure', 'water'])
    expect(meta.coverage.scope).toBe('multi-state')

    // The span of the inputs' covers, outer edges kept.
    expect(meta.dates.covers).toBe('2019/2023')
    expect(meta.dates.published).toBe(new Date().toISOString().slice(0, 10))
    expect(meta.dates.fetched).toBe(meta.dates.published)

    expect(meta.lineage.source).toBe(`set:${slug}`)
    expect(meta.lineage.from).toBe(`/sets/${slug}`)
    expect(meta.lineage.licence).toContain('each input keeps its own licence')
    expect(meta.lineage.knownGaps).toContain('blank')
    // The cleaning note names every column, the method sentence, and the
    // formula with its weights and directions.
    expect(meta.lineage.cleaning).toContain('water_stress (Water stress)')
    expect(meta.lineage.cleaning).toContain('well_violations (Well violations)')
    expect(meta.lineage.cleaning).toContain('min–max normalised')
    expect(meta.lineage.cleaning).toContain('internal-wells ×7 lower is better')
    expect(meta.lineage.cleaning).toContain('internal-lead ×3 higher is better')

    // An index primary: 0-100, higher is better, drawn as an index.
    expect(meta.layer).toMatchObject({
      geometry: 'county',
      file: 'water-pressure-by-county.csv',
      geoKey: 'GEOID',
      valueKey: 'water_stress',
      dataType: 'index',
      unit: 'index',
      direction: 'higher_better',
      range: { min: 0, max: 100 },
    })

    // The rest are measures — each with its OWN scale stated, so none of them
    // inherits the index's 0-100.
    expect(meta.measures).toHaveLength(3)
    expect(meta.measures.map((m: any) => m.valueKey)).toEqual([
      'well_violations',
      'lead_exceedances',
      'plants_per_county',
    ])
    for (const measure of meta.measures) expect(measure.range).toBeNull()
    expect(meta.measures[0]).toMatchObject({ name: 'Well violations', direction: 'lower_better', dataType: 'count' })
  })

  it('writes the whole table, blank for missing and 0 for counted-absent', async () => {
    const slug = await aSet()
    const held = await holdSetAsDataset({
      set: slug,
      name: 'Water table',
      whatItAnswers: 'What the set says per county',
      columns: 'all',
      primary: 'internal-wells',
      by: 'maria',
      byId: 1,
    })
    const lines = await heldCsv(held.dataset)

    // Header: the three geography columns, then the drawn column first.
    expect(lines[0]).toBe('GEOID,county_name,state,well_violations,lead_exceedances,plants_per_county')
    // Every row, sorted by GEOID — not the 250 the screen renders.
    expect(lines).toHaveLength(6)
    expect(lines.slice(1).map(l => l.split(',')[0])).toEqual(['01001', '04019', '13121', '28033', '47157'])
    // The county is named from the map's own lookup.
    expect(lines[1]).toContain('Autauga County,AL')
    // 28033 has a counted 0 in wells, no lead reading at all, and no plants.
    const desoto = lines.find(l => l.startsWith('28033'))!
    expect(desoto.split(',').slice(3)).toEqual(['0', '', ''])
    // 47157 has all three, the roll-up counted by the server.
    const shelby = lines.find(l => l.startsWith('47157'))!
    expect(shelby.split(',').slice(3)).toEqual(['3', '4.5', '2'])
    // A real 0 in a percentage column survives as a 0.
    expect(lines.find(l => l.startsWith('01001'))!.split(',')[4]).toBe('0')
  })

  it('draws as a county layer the moment it is written', async () => {
    const slug = await aSet()
    const held = await holdSetAsDataset({
      set: slug,
      name: 'Water table',
      whatItAnswers: 'What the set says per county',
      columns: 'all',
      primary: 'internal-wells',
    })

    const entry = await getCatalogEntry(held.dataset)
    expect(entry?.kind).toBe('dataset')
    expect(entry?.category).toBe('water')

    const layers = await listInternalLayers()
    const own = layers.find(l => l.id === held.layerId)
    expect(own).toMatchObject({ geometry: 'county', topic: 'water', organization: 'blo' })
    // And its other columns are measures of it, nested under it (DW-1).
    expect(layers.filter(l => l.parent === held.layerId).map(l => l.valueKey)).toEqual([
      'lead_exceedances',
      'plants_per_county',
    ])

    const values = await readInternalLayerValues(held.dataset)
    expect(values.geometry).toBe('county')
    expect((values as { values: Record<string, number> }).values['47157']).toBe(3)
  })

  it('holds one column alone — the index, as its own dataset', async () => {
    const slug = await aSet()
    await withIndex(slug)
    const held = await holdSetAsDataset({
      set: slug,
      name: 'Water stress index',
      whatItAnswers: 'One score per county',
      columns: ['water-stress'],
      primary: 'water-stress',
    })
    expect(held.columns).toBe(1)
    expect(held.rows).toBe(3)

    const meta = await heldManifest(held.dataset)
    // No majority among the layer columns, because there are none: a lone
    // index is a composite.
    expect(meta.category).toBe('composite')
    expect(meta.measures).toBeUndefined()
    expect(meta.layer.name).toBe('Water stress (Water stress index)')
    const lines = await heldCsv(held.dataset)
    expect(lines[0]).toBe('GEOID,county_name,state,water_stress')
    expect(lines).toHaveLength(4)
  })

  it('refuses a draft, saying to publish the set first', async () => {
    const slug = await aSet({ status: 'draft' as const })
    await expect(
      holdSetAsDataset({ set: slug, name: 'Water table', whatItAnswers: 'x', columns: 'all', primary: 'internal-wells' }),
    ).rejects.toMatchObject({ status: 409, message: expect.stringContaining('publish it first') })
    expect(await getCatalogEntry('water-table')).toBeNull()
  })

  it('refuses a name the library already has, naming what holds it', async () => {
    const slug = await aSet()
    await expect(
      holdSetAsDataset({ set: slug, name: 'Wells', whatItAnswers: 'x', columns: 'all', primary: 'internal-wells' }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('“Well violations” is already in the library at “wells”'),
    })
  })

  it('refuses a column the table does not have, and a primary outside the choice', async () => {
    const slug = await aSet()
    await expect(
      holdSetAsDataset({ set: slug, name: 'A', whatItAnswers: 'x', columns: ['internal-nope'], primary: 'internal-nope' }),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining('is not a county column of this set') })

    await expect(
      holdSetAsDataset({ set: slug, name: 'A', whatItAnswers: 'x', columns: ['internal-wells'], primary: 'internal-lead' }),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining('cannot be the one the map draws') })
  })

  it('needs a name and a what-it-answers', async () => {
    const slug = await aSet()
    await expect(
      holdSetAsDataset({ set: slug, name: '   ', whatItAnswers: 'x', columns: 'all', primary: 'internal-wells' }),
    ).rejects.toMatchObject({ status: 400, message: 'Give the dataset a name.' })
    await expect(
      holdSetAsDataset({ set: slug, name: 'A table', whatItAnswers: '', columns: 'all', primary: 'internal-wells' }),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining('what this dataset answers') })
  })

  it('404s a set that is not there', async () => {
    await expect(
      holdSetAsDataset({ set: 'no-such-set', name: 'A', whatItAnswers: 'x', columns: 'all', primary: 'x' }),
    ).rejects.toBeInstanceOf(HoldError)
  })

  it('refuses a set with no county columns at all', async () => {
    const slug = await aSet({ datasets: [], layers: [] })
    await expect(
      holdSetAsDataset({ set: slug, name: 'A', whatItAnswers: 'x', columns: 'all', primary: 'x' }),
    ).rejects.toMatchObject({ status: 409, message: expect.stringContaining('no county columns yet') })
  })
})

describe('dominantTopic (the filing rule)', () => {
  it('takes a strict majority and nothing less', () => {
    expect(dominantTopic(['water', 'water', 'housing'])).toBe('water')
    expect(dominantTopic(['water', 'housing'])).toBe('composite')
    expect(dominantTopic(['water', 'water', 'housing', 'housing'])).toBe('composite')
    expect(dominantTopic([null, null])).toBe('composite')
    expect(dominantTopic([])).toBe('composite')
    expect(dominantTopic(['water', null, null])).toBe('water')
    // A word that is not a topic is not a vote.
    expect(dominantTopic(['water', 'not-a-topic', 'not-a-topic'])).toBe('water')
  })
})

describe('the audit trail of a hold', () => {
  it('leaves the set exactly as it was', async () => {
    const slug = await aSet()
    await withIndex(slug)
    const before = await getCatalogEntry(slug)
    await holdSetAsDataset({
      set: slug,
      name: 'Water table',
      whatItAnswers: 'x',
      columns: 'all',
      primary: 'internal-wells',
    })
    const after = await getCatalogEntry(slug)
    expect(after?.meta.layers).toEqual(before?.meta.layers)
    expect(after?.meta.datasets).toEqual(before?.meta.datasets)
    expect((after?.meta.derived as unknown[]).length).toBe(1)
    // Nothing of the hold is written onto the set, in the audit log or out.
    const rows = await libraryQuery(`SELECT action FROM library_audit`)
    expect(rows.rows).toEqual([])
  })
})
