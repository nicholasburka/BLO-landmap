import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { S3Client } from '@aws-sdk/client-s3'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FakeS3 } from '../testutils/fakeS3.js'

/**
 * RU-1/RU-2: counting a point layer's features into counties.
 *
 * The geometry, the cache and the "blank is not zero" rule, tested over two
 * counties rather than 3,220 — the repo's real county file is the fixture this
 * module normally reads, and a square is enough to prove a ray cast.
 */
const {
  buildCountyIndex,
  computeRollup,
  countyOfPoint,
  coveredCounties,
  isRollupCurrent,
  parseRollupMeasure,
  refreshRollup,
  readRollupDoc,
  rollupFileHash,
  rollupKey,
  rollupMeasureKey,
  rollupMeasureName,
  rollupMeasureUnit,
  rollupNoun,
  rollupValues,
  clearRollupCache,
  useCountyDataForTests,
  POLYGON_KEY,
} = await import('./pointRollup.js')
const { initLibraryBucket, closeLibraryBucket } = await import('./libraryBucket.js')
const { isDerivedKey } = await import('./textExtract.js')

/** A county as the geometry file carries one: GEOID plus rings. */
function county(geoId: string, [x0, y0]: [number, number], [x1, y1]: [number, number]) {
  return {
    properties: { GEOID: geoId },
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
          [x0, y0],
        ],
      ],
    },
  }
}

/** Two Tennessee counties side by side and one in Oregon, so a "coverage"
 *  can mean something. */
const SHELBY = county('47157', [0, 0], [1, 1])
const TIPTON = county('47167', [1, 0], [2, 1])
const BENTON = county('41005', [10, 10], [11, 11])
const INDEX = buildCountyIndex([SHELBY, TIPTON, BENTON])
const UNIVERSE = INDEX.geoIds

function point(lng: number, lat: number, values: (number | null)[] = []) {
  return { geoid: null, coordinates: [[lng, lat] as [number, number]], values }
}

describe('the county index', () => {
  it('reduces features to shapes and keeps every GEOID as the universe', () => {
    expect(UNIVERSE).toEqual(['41005', '47157', '47167'])
  })

  it('places a point in exactly one county, and a shared boundary in one of them', () => {
    expect(countyOfPoint(INDEX, 0.5, 0.5)?.geoId).toBe('47157')
    expect(countyOfPoint(INDEX, 1.5, 0.5)?.geoId).toBe('47167')
    // The half-open edge rule: a point on the shared edge is in one county,
    // never both and never neither.
    expect(countyOfPoint(INDEX, 1, 0.5)?.geoId).toBe('47167')
  })

  it('places nothing that is in no county, and nothing that is not a number', () => {
    expect(countyOfPoint(INDEX, 50, 50)).toBeNull()
    expect(countyOfPoint(INDEX, Number.NaN, 0.5)).toBeNull()
  })

  it('skips features with no GEOID and no rings rather than indexing junk', () => {
    const index = buildCountyIndex([
      { properties: {}, geometry: SHELBY.geometry },
      { properties: { GEOID: '47157' }, geometry: null },
      SHELBY,
    ])
    expect(index.geoIds).toEqual(['47157'])
  })

  it('forgives the GEOID spellings a county join forgives', () => {
    // 1001 → 01001, as a number, which is what a geometry file written by a
    // spreadsheet carries.
    const index = buildCountyIndex([{ properties: { GEOID: 1001 }, geometry: SHELBY.geometry }])
    expect(index.geoIds).toEqual(['01001'])
  })
})

describe('computeRollup — the polygon path', () => {
  it('counts points into counties and counts what it could not place', () => {
    const data = computeRollup([point(0.5, 0.5), point(0.25, 0.25), point(1.5, 0.5), point(50, 50)], { index: INDEX })
    expect(data.countyKey).toBe(POLYGON_KEY)
    expect(data.counts).toEqual({ '47157': 2, '47167': 1 })
    expect(data.unplaced).toBe(1)
  })

  it('counts a LINE once in every county it touches', () => {
    const line = {
      geoid: null,
      coordinates: [
        [0.5, 0.5],
        [0.9, 0.5],
        [1.5, 0.5],
      ] as [number, number][],
      values: [],
    }
    const data = computeRollup([line], { index: INDEX })
    expect(data.counts).toEqual({ '47157': 1, '47167': 1 })
  })

  it('refuses to count when there is no county geometry, rather than calling everything unplaced', () => {
    // A cache of zeros would publish the claim that there are no hospitals
    // anywhere, which is worse than having no roll-up at all.
    expect(() => computeRollup([point(0.5, 0.5)], { index: null })).toThrow(/no county geometry/)
  })
})

describe('computeRollup — the declared-column path', () => {
  const features = [
    { geoid: '47157', coordinates: [], values: [10] },
    { geoid: '47157', coordinates: [], values: [null] },
    { geoid: '47167', coordinates: [], values: [null] },
    { geoid: null, coordinates: [], values: [5] },
  ]

  it('takes the county from the column and never looks at the geometry', () => {
    const data = computeRollup(features, { countyKey: 'GEOID', sumColumns: ['BEDS'], index: null })
    expect(data.countyKey).toBe('GEOID')
    expect(data.counts).toEqual({ '47157': 2, '47167': 1 })
    expect(data.unplaced).toBe(1)
  })

  it('sums only the features that carried a number, so "all blank" stays distinguishable from 0', () => {
    const data = computeRollup(features, { countyKey: 'GEOID', sumColumns: ['BEDS'], index: null })
    expect(data.sums.BEDS).toEqual({ '47157': 10 })
    // 47167 has a feature and no number: absent, NOT zero.
    expect(data.sums.BEDS['47167']).toBeUndefined()
  })
})

describe('the coverage rule — blank is not zero', () => {
  it('national means every county there is', () => {
    expect(coveredCounties({ scope: 'national', states: [], label: 'National' }, UNIVERSE)).toEqual(UNIVERSE)
  })

  it('states-listed means the counties in those states, however the states were written', () => {
    expect(coveredCounties({ scope: 'state', states: ['TN'], label: 'Tennessee' }, UNIVERSE)).toEqual(['47157', '47167'])
    expect(coveredCounties({ scope: 'state', states: ['Tennessee'], label: 'Tennessee' }, UNIVERSE)).toEqual(['47157', '47167'])
    expect(coveredCounties({ scope: 'state', states: ['47'], label: 'Tennessee' }, UNIVERSE)).toEqual(['47157', '47167'])
  })

  it('a named county list is more precise than the states around it, and wins', () => {
    const coverage = { scope: 'multi-state' as const, states: ['OR', 'TN'], counties: ['47157'], label: '2 states' }
    expect(coveredCounties(coverage, UNIVERSE)).toEqual(['47157'])
  })

  it('declares nothing for a local layer and for no coverage at all', () => {
    expect(coveredCounties({ scope: 'local', states: [], label: 'Local area' }, UNIVERSE)).toBeNull()
    expect(coveredCounties(null, UNIVERSE)).toBeNull()
    expect(coveredCounties(undefined, UNIVERSE)).toBeNull()
  })
})

describe('rollupValues — what a county reads', () => {
  const doc = {
    fileHash: 'h',
    computedAt: '2026-12-09T00:00:00.000Z',
    countyKey: POLYGON_KEY,
    counts: { '47157': 3, '47167': 1 },
    sums: { BEDS: { '47157': 15 } },
    unplaced: 1,
  }
  const populations = new Map([
    ['47157', 100_000],
    ['41005', 50_000],
  ])

  it('is 0 inside the coverage and ABSENT outside it', () => {
    const { values, range } = rollupValues(doc, { kind: 'count' }, { covered: UNIVERSE, populations })
    expect(values).toEqual({ '41005': 0, '47157': 3, '47167': 1 })
    expect(range).toEqual({ min: 0, max: 3 })
    const tn = rollupValues(doc, { kind: 'count' }, { covered: ['47157', '47167'], populations })
    expect(tn.values).toEqual({ '47157': 3, '47167': 1 })
    expect('41005' in tn.values).toBe(false)
  })

  it('names only the counties that got a feature when the coverage is undeclared', () => {
    const { values } = rollupValues(doc, { kind: 'count' }, { covered: null, populations })
    expect(values).toEqual({ '47157': 3, '47167': 1 })
  })

  it('leaves per_10k blank where the population is unknown', () => {
    const { values } = rollupValues(doc, { kind: 'per_10k' }, { covered: UNIVERSE, populations })
    expect(values['47157']).toBeCloseTo(0.3, 10)
    expect(values['41005']).toBe(0)
    // Tipton has a feature and no population: a rate with no denominator is
    // not a zero.
    expect('47167' in values).toBe(false)
  })

  it('leaves per_10k blank everywhere when there is no population file at all', () => {
    const { values, range } = rollupValues(doc, { kind: 'per_10k' }, { covered: UNIVERSE, populations: null })
    expect(values).toEqual({})
    expect(range).toBeNull()
  })

  it('suppresses a sum where every feature left the column blank, and keeps the real 0', () => {
    const { values } = rollupValues(doc, { kind: 'sum', column: 'BEDS' }, { covered: UNIVERSE, populations })
    expect(values['47157']).toBe(15)
    // No features at all, inside the coverage: nothing there is 0 beds.
    expect(values['41005']).toBe(0)
    // One feature, no bed count recorded: unknown.
    expect('47167' in values).toBe(false)
  })

  it('suppresses the same sum entirely when the coverage is undeclared', () => {
    const { values } = rollupValues(doc, { kind: 'sum', column: 'BEDS' }, { covered: null, populations })
    expect(values).toEqual({ '47157': 15 })
  })

  it('reports a one-wide range when every county agrees, and null when nothing does', () => {
    const flat = { ...doc, counts: { '47157': 2, '47167': 2 } }
    expect(rollupValues(flat, { kind: 'count' }, { covered: null, populations }).range).toEqual({ min: 2, max: 3 })
    expect(rollupValues({ ...doc, counts: {} }, { kind: 'count' }, { covered: null, populations }).range).toBeNull()
  })
})

describe('the measure ids', () => {
  it('reads the three suffixes and nothing else', () => {
    expect(parseRollupMeasure('count')).toEqual({ kind: 'count' })
    expect(parseRollupMeasure('per_10k')).toEqual({ kind: 'per_10k' })
    expect(parseRollupMeasure('sum_BEDS')).toEqual({ kind: 'sum', column: 'BEDS' })
    // A declared measure of a county table keeps its own meaning.
    expect(parseRollupMeasure('pct_pop_energy')).toBeNull()
    expect(parseRollupMeasure('sum_')).toBeNull()
  })

  it('round-trips a measure to the suffix it is published under', () => {
    expect(rollupMeasureKey({ kind: 'count' })).toBe('count')
    expect(rollupMeasureKey({ kind: 'per_10k' })).toBe('per_10k')
    expect(rollupMeasureKey({ kind: 'sum', column: 'BEDS' })).toBe('sum_BEDS')
  })
})

describe('what a roll-up is called', () => {
  it('names the three measures the way the ticket does', () => {
    const noun = rollupNoun('Hospitals (HIFLD)')
    expect(noun).toEqual({ singular: 'Hospital', plural: 'Hospitals' })
    expect(rollupMeasureName({ kind: 'count' }, noun)).toBe('Hospitals per county')
    expect(rollupMeasureName({ kind: 'per_10k' }, noun)).toBe('Hospitals per 10,000 residents')
    expect(rollupMeasureName({ kind: 'sum', column: 'BEDS' }, noun)).toBe('Hospital beds per county')
    expect(rollupMeasureUnit({ kind: 'count' }, noun)).toBe('hospitals')
    expect(rollupMeasureUnit({ kind: 'sum', column: 'BEDS' }, noun)).toBe('beds')
  })

  it('takes the leading noun phrase of a title, without its source or its qualifiers', () => {
    expect(rollupNoun('Coal mines, surface and underground').plural).toBe('Coal mines')
    expect(rollupNoun('Data centers in the United States (FracTracker)').plural).toBe('Data centers')
    expect(rollupNoun('Memphis green resources').plural).toBe('Memphis green resources')
    expect(rollupNoun('Crude oil trunk pipelines').plural).toBe('Crude oil trunk pipelines')
  })

  it('prefers the manifest\'s own noun, and pluralises a singular one', () => {
    expect(rollupNoun('Superfund National Priorities List sites (EPA)', 'Superfund site')).toEqual({
      singular: 'Superfund site',
      plural: 'Superfund sites',
    })
  })
})

describe('the cache, keyed by the file hash', () => {
  let fake: FakeS3
  let dataDir: string

  beforeEach(async () => {
    clearRollupCache()
    // The three-county fixture stands in for the repo's county file, so a
    // point at 0.5,0.5 lands in Shelby rather than in the Gulf of Guinea.
    useCountyDataForTests({ index: INDEX })
    fake = new FakeS3()
    dataDir = mkdtempSync(join(tmpdir(), 'blo-rollup-test-'))
    await initLibraryBucket({ client: fake as unknown as S3Client, bucket: 'test-bucket', dataDir })
  })

  afterEach(async () => {
    await closeLibraryBucket()
    rmSync(dataDir, { recursive: true, force: true })
    useCountyDataForTests(null)
    clearRollupCache()
  })

  it('writes the document under library/derived/rollups/, which is a derived key', () => {
    expect(rollupKey('hospitals')).toBe('library/derived/rollups/hospitals.json')
    // Which is what keeps it out of `library pull` and out of `push --delete`'s
    // stray list, and what makes reindex walk past it: the sync CLI filters
    // this exact prefix (see `listRemote`), and `syncMirror` keeps it because
    // the bucket holds it.
    expect(isDerivedKey(rollupKey('hospitals'))).toBe(true)
  })

  it('computes once and then short-circuits on the hash, without touching the rows', async () => {
    const bytes = Buffer.from('GEOID\n47157\n')
    let walks = 0
    const features = () => {
      walks++
      return [point(0.5, 0.5)]
    }

    const first = await refreshRollup('clinics', { bytes, features })
    expect(first.recomputed).toBe(true)
    expect(first.doc.fileHash).toBe(rollupFileHash(bytes))
    expect(first.doc.counts).toEqual({ '47157': 1 })
    expect(walks).toBe(1)
    expect(fake.objects.has('library/derived/rollups/clinics.json')).toBe(true)

    clearRollupCache()
    const again = await refreshRollup('clinics', { bytes, features })
    expect(again.recomputed).toBe(false)
    expect(again.doc.computedAt).toBe(first.doc.computedAt)
    // The thunk is the point: an unchanged file is not parsed, let alone
    // tested against 3,220 polygons.
    expect(walks).toBe(1)
  })

  it('recomputes when the file changes, and when the declared config changes', async () => {
    const bytes = Buffer.from('a')
    await refreshRollup('clinics', { bytes, features: () => [point(0.5, 0.5)] })

    const changed = await refreshRollup('clinics', { bytes: Buffer.from('b'), features: () => [point(1.5, 0.5)] })
    expect(changed.recomputed).toBe(true)
    expect(changed.doc.counts).toEqual({ '47167': 1 })

    // Same bytes, a new `rollup.sum` column: the cached document cannot answer
    // for a measure it was not asked to compute.
    const configured = await refreshRollup('clinics', {
      bytes: Buffer.from('b'),
      sumColumns: ['BEDS'],
      features: () => [{ geoid: null, coordinates: [[1.5, 0.5] as [number, number]], values: [4] }],
    })
    expect(configured.recomputed).toBe(true)
    expect(configured.doc.sums).toEqual({ BEDS: { '47167': 4 } })
  })

  it('reads the stored document back, and null when there is none', async () => {
    expect(await readRollupDoc('never-counted')).toBeNull()
    const bytes = Buffer.from('a')
    await refreshRollup('clinics', { bytes, features: () => [point(0.5, 0.5)] })
    clearRollupCache()
    const doc = await readRollupDoc('clinics')
    expect(doc?.counts).toEqual({ '47157': 1 })
  })

  it('is current only for the same file, the same key and the same sum columns', () => {
    const doc = {
      fileHash: 'h1',
      computedAt: 'now',
      countyKey: POLYGON_KEY,
      counts: {},
      sums: { BEDS: {} },
      unplaced: 0,
    }
    expect(isRollupCurrent(doc, 'h1', POLYGON_KEY, ['BEDS'])).toBe(true)
    expect(isRollupCurrent(doc, 'h2', POLYGON_KEY, ['BEDS'])).toBe(false)
    expect(isRollupCurrent(doc, 'h1', 'GEOID', ['BEDS'])).toBe(false)
    expect(isRollupCurrent(doc, 'h1', POLYGON_KEY, [])).toBe(false)
    expect(isRollupCurrent(doc, 'h1', POLYGON_KEY, ['BEDS', 'MW'])).toBe(false)
    expect(isRollupCurrent(null, 'h1', POLYGON_KEY, ['BEDS'])).toBe(false)
  })
})
