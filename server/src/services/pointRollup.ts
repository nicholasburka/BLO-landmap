import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Papa from 'papaparse'
import { getFile, isBucketEnabled, putFile } from './libraryBucket.js'
import { stateFipsFor } from './taxonomy.js'
import type { Coverage } from './coverage.js'

/**
 * Counting a point layer's features into counties, on the server (RU-1/RU-2).
 *
 * The browser has done this since P9-7 (`src/lib/pointRollup.ts`): a point
 * layer answers *where things are*, a county layer answers *how many are
 * here*, and the second is the one an index can weigh. That number lived in
 * one tab, was display-only, and the assistant could not see it. This is the
 * same arithmetic moved to where a layer is published from, so a roll-up is a
 * MEASURE of the point dataset — `internal-<slug>~count` and friends — rather
 * than a thing the client works out again on every load.
 *
 * Three rules shape the whole module:
 *
 *  1. **Computed at reindex, never on request.** The pass is point-in-polygon
 *     over 3,220 counties; a values request reads a cached JSON object and
 *     nothing else. The cache is keyed by the dataset file's own hash, so a
 *     reindex that finds the file unchanged does no work at all.
 *  2. **Blank is not zero** (Nick, 2026-12-09: *"important that blank is
 *     not zero"*). Inside a layer's declared coverage, a county with no
 *     feature is a real 0. Outside it — and everywhere, when the dataset
 *     declares no coverage at all — the county is ABSENT from `values`, so a
 *     Memphis layer does not read "0 gardens" in Oregon. `coveredCounties`
 *     is the one place that rule lives.
 *  3. **No new dependency and no geometry service.** The county rings are the
 *     ones the repo already ships for the public map (`placeFetch.ts` reads
 *     the same file for its centroids); the ray-cast and the degree grid are
 *     the client's, ported, so an address lookup and a rolled-up point agree
 *     about which county they are in.
 *
 * It deliberately knows nothing about layer blocks. `internalLayers.ts` owns
 * the manifest and calls in here with rows already turned into features —
 * which is also what keeps the two modules a one-way import.
 */

// --- GEOIDs -------------------------------------------------------------------

/**
 * 5-digit county FIPS from the common spellings: 1001 → 01001,
 * 0500000US01001 → 01001, 47157.0 → 47157.
 *
 * Lives here rather than in `internalLayers.ts` (which re-exports it for the
 * callers that have always imported it from there) because this module is the
 * one that may not import that one, and a roll-up keyed off a declared FIPS
 * column has to forgive exactly the spellings every other county join
 * forgives. P7-5: the trailing `.0` is what a spreadsheet does to an id it
 * decided was a number — a leading zero a tool dropped is not a different
 * county. A fraction that is not zeros is a real fraction and still not an id.
 */
export function normalizeGeoId(cell: string): string | null {
  const t = (cell ?? '').trim().replace(/\.0+$/, '')
  const affgeoid = /US(\d{5})$/.exec(t)
  if (affgeoid) return affgeoid[1]
  if (/^\d{1,5}$/.test(t)) return t.padStart(5, '0')
  return null
}

// --- County geometry ----------------------------------------------------------

type Ring = readonly (readonly number[])[]

/** A county reduced to what a containment test needs. */
export interface CountyShape {
  geoId: string
  rings: Ring[]
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/**
 * Every county, as shapes bucketed by whole degree.
 *
 * `geoIds` is the universe a `national` coverage means — all 3,220 of them,
 * sorted — and the list `coveredCounties` filters for a states-listed layer.
 * The grid is the prefilter: a point tests against the handful of counties in
 * its own degree cell instead of all 3,220, which is the difference between
 * seconds and minutes over a 20,000-point layer.
 */
export interface CountyIndex {
  geoIds: string[]
  grid: Map<string, CountyShape[]>
}

/** What this module needs of a county feature — the GEOID and the rings. */
export interface CountyGeoFeature {
  properties?: { GEOID?: unknown } | null
  geometry?: { type?: string; coordinates?: unknown } | null
}

const EMPTY_INDEX: CountyIndex = { geoIds: [], grid: new Map() }

function ringsOf(feature: CountyGeoFeature): Ring[] {
  const geometry = feature.geometry
  if (!geometry) return []
  if (geometry.type === 'Polygon') return (geometry.coordinates as Ring[]) ?? []
  if (geometry.type === 'MultiPolygon') return ((geometry.coordinates as Ring[][]) ?? []).flat()
  return []
}

/** Build the index from county features — the repo's file, or a fixture. */
export function buildCountyIndex(features: Iterable<CountyGeoFeature>): CountyIndex {
  const grid = new Map<string, CountyShape[]>()
  const geoIds: string[] = []
  for (const feature of features) {
    const raw = feature.properties?.GEOID
    const geoId = typeof raw === 'string' || typeof raw === 'number' ? normalizeGeoId(String(raw)) : null
    if (!geoId) continue
    const rings = ringsOf(feature).filter(r => Array.isArray(r) && r.length >= 3)
    if (!rings.length) continue
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const ring of rings) {
      for (const vertex of ring) {
        const x = vertex[0]
        const y = vertex[1]
        if (typeof x !== 'number' || typeof y !== 'number') continue
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) continue
    geoIds.push(geoId)
    const shape: CountyShape = { geoId, rings, minX, minY, maxX, maxY }
    for (let cx = Math.floor(minX); cx <= Math.floor(maxX); cx++) {
      for (let cy = Math.floor(minY); cy <= Math.floor(maxY); cy++) {
        const key = `${cx}:${cy}`
        const cell = grid.get(key)
        if (cell) cell.push(shape)
        else grid.set(key, [shape])
      }
    }
  }
  geoIds.sort()
  return { geoIds, grid }
}

/**
 * Is the point inside the ring? Ray casting, counting crossings of a
 * half-open edge so a point exactly on a shared boundary lands in exactly one
 * of the two counties rather than both or neither. The client's own test,
 * character for character, so the two cannot disagree.
 */
function inRing(x: number, y: number, ring: Ring): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0]
    const yi = ring[i][1]
    const xj = ring[j][0]
    const yj = ring[j][1]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/**
 * Inside the county, holes excluded.
 *
 * A polygon's first ring is its outline and the rest are holes, but a
 * MultiPolygon flattened here loses which is which — so the parity rule is
 * used instead: an odd number of containing rings is inside, an even number
 * (outline plus hole) is out. That is the same answer for both shapes.
 */
function inShape(x: number, y: number, shape: CountyShape): boolean {
  if (x < shape.minX || x > shape.maxX || y < shape.minY || y > shape.maxY) return false
  let crossings = 0
  for (const ring of shape.rings) if (inRing(x, y, ring)) crossings++
  return crossings % 2 === 1
}

/**
 * The county a point is in, or null for one that is in none — offshore, a bad
 * coordinate, or a territory the geometry does not carry.
 *
 * `hint` is the county the previous point landed in. A line's vertices run in
 * order and a point file is usually sorted by place, so testing the last hit
 * first turns most of the grid lookups into one successful containment test.
 */
export function countyOfPoint(
  index: CountyIndex,
  lng: number,
  lat: number,
  hint?: CountyShape | null,
): CountyShape | null {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
  if (hint && inShape(lng, lat, hint)) return hint
  const candidates = index.grid.get(`${Math.floor(lng)}:${Math.floor(lat)}`)
  if (!candidates) return null
  for (const shape of candidates) if (inShape(lng, lat, shape)) return shape
  return null
}

// --- The two files on disk ----------------------------------------------------

/** The map's own county geometry — the file `placeFetch.ts` reads for its
 *  centroids, read once and reduced to shapes. */
const COUNTY_GEOMETRY_FILE = '../../../public/datasets/geographic/counties.geojson'

/**
 * Where a county population comes from, and the only place it does.
 *
 * The public map's own demographic input, which the build folds into
 * `county-data.<hash>.json` — read here from the stable CSV path rather than
 * the content-hashed build output, which changes name on every build. Named in
 * every `per_10k` measure's description, because a denominator nobody can see
 * is a number nobody can check.
 */
const COUNTY_POPULATION_FILE = '../../../public/datasets/demographics/county_pctBlack_diversity_index_with_stats.csv'

/** The population column in that file, and the vintage DATA_SOURCES.md
 *  records for it. */
export const POPULATION_SOURCE = 'US Census Bureau county population estimates, 2023 vintage'

let indexCache: Promise<CountyIndex> | null = null
let universeCache: string[] | null = null
let populationCache: Promise<Map<string, number>> | null = null
let fixture: { index?: CountyIndex; populations?: Map<string, number> } | null = null
let warnedGeometry = false
let warnedPopulation = false

/**
 * Test seam: stand in for the two files this module reads off the repo's
 * public tree, so a suite can assert the coverage rule over two counties
 * instead of 3,220. `null` restores the real ones.
 */
export function useCountyDataForTests(data: { index?: CountyIndex; populations?: Map<string, number> } | null): void {
  fixture = data
  indexCache = null
  universeCache = null
  populationCache = null
}

async function readRepoFile(relative: string): Promise<string> {
  return fs.readFile(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')
}

/**
 * The county index, read once.
 *
 * An EMPTY index when the geometry is not beside the server (a deployment
 * without the repo's public tree) — and the callers treat that as "cannot
 * place a point" rather than "no points are in any county", because writing a
 * cache of zeros would publish the claim that there are no hospitals anywhere.
 */
export async function countyIndex(): Promise<CountyIndex> {
  if (fixture?.index) return fixture.index
  if (!indexCache) {
    indexCache = (async () => {
      try {
        const collection = JSON.parse(await readRepoFile(COUNTY_GEOMETRY_FILE)) as { features?: CountyGeoFeature[] }
        const index = buildCountyIndex(collection.features ?? [])
        universeCache = index.geoIds
        return index
      } catch (err) {
        if (!warnedGeometry) {
          warnedGeometry = true
          console.warn(`[rollups] no county geometry beside the server — point roll-ups cannot be computed: ${(err as Error)?.message || err}`)
        }
        return EMPTY_INDEX
      }
    })()
  }
  return indexCache
}

/**
 * Every county there is, as GEOIDs — what `national` coverage means, and all
 * a reader of the cache needs.
 *
 * Split from `countyIndex` because the rings are big: 3,220 counties of
 * boundary retain tens of megabytes, which is a fair price during the reindex
 * pass that tests points against them and a poor one for a long-lived API
 * process that only ever wants the list of ids. So the pass calls
 * `releaseCountyIndex()` when it is done and the universe stays behind.
 */
export async function countyUniverse(): Promise<string[]> {
  if (fixture?.index) return fixture.index.geoIds
  if (universeCache) return universeCache
  const ids = (await countyIndex()).geoIds
  // Read for the list and then let the rings go: this is the call a manifest
  // build and a values request make, and neither of them tests a point
  // against anything. A pass that is running meanwhile pays one reload.
  releaseCountyIndex()
  return ids
}

/** Drop the county rings, keeping the universe. Called at the end of a
 *  roll-up pass, and by tests. */
export function releaseCountyIndex(): void {
  indexCache = null
}

/** Total population per county GEOID. Empty when the file is not there, which
 *  leaves every `per_10k` blank rather than inventing a denominator. */
export async function countyPopulations(): Promise<Map<string, number>> {
  if (fixture?.populations) return fixture.populations
  if (!populationCache) {
    populationCache = (async () => {
      const out = new Map<string, number>()
      try {
        const parsed = Papa.parse<Record<string, string>>(await readRepoFile(COUNTY_POPULATION_FILE), {
          header: true,
          skipEmptyLines: 'greedy',
        })
        for (const row of parsed.data) {
          const geoId = normalizeGeoId(String(row?.GEOID ?? ''))
          const population = Number(String(row?.total_population ?? '').trim())
          if (!geoId || !Number.isFinite(population) || population <= 0) continue
          out.set(geoId, population)
        }
      } catch (err) {
        if (!warnedPopulation) {
          warnedPopulation = true
          console.warn(`[rollups] no county population file beside the server — per_10k measures will be blank: ${(err as Error)?.message || err}`)
        }
      }
      return out
    })()
  }
  return populationCache
}

// --- The cached document ------------------------------------------------------

/**
 * Where a roll-up is cached: `library/derived/rollups/<slug>.json`.
 *
 * Under `library/derived/`, with the place-report index and the extracted
 * document text, which is the prefix that means "a by-product this server
 * rebuilds", and it buys three behaviours for free. Reindex walks past it (it
 * is not a catalog kind prefix); `syncMirror` keeps it, because the mirror
 * prunes only what the BUCKET does not hold and these are written
 * bucket-first; and the sync CLI's `listRemote` filters the whole prefix out,
 * so `library pull` does not fill a dev's folder with machine-written JSON and
 * `push --delete` does not delete it as a stray.
 */
export const ROLLUP_PREFIX = 'library/derived/rollups/'

export function rollupKey(slug: string): string {
  return `${ROLLUP_PREFIX}${slug}.json`
}

/** `countyKey` when the counties came from the geometry, not from a column. */
export const POLYGON_KEY = 'polygon'

export interface RollupDoc {
  /** sha256 of the dataset file the counts were computed from. */
  fileHash: string
  computedAt: string
  /** The declared FIPS column the counties came from, or `polygon`. */
  countyKey: string
  /** GEOID → features in it. A county with none is ABSENT here; whether that
   *  reads as 0 or as blank is the coverage rule's business, not the cache's. */
  counts: Record<string, number>
  /** column → GEOID → sum. A county is present only when at least one of its
   *  features carried a NUMBER in that column, which is what makes "every
   *  feature left it blank" distinguishable from "they sum to zero". */
  sums: Record<string, Record<string, number>>
  /** Features that landed in no county at all. Counted, never dropped. */
  unplaced: number
}

function isDoc(value: unknown): value is RollupDoc {
  if (!value || typeof value !== 'object') return false
  const doc = value as Partial<RollupDoc>
  return typeof doc.fileHash === 'string' && !!doc.counts && typeof doc.counts === 'object'
}

/** The in-process memo. A values request and a manifest build both read the
 *  same object, and the manifest reads one per point layer. */
const docCache = new Map<string, RollupDoc | null>()

/** Forget every remembered document. Called when a refresh writes one, and by
 *  tests. */
export function clearRollupCache(): void {
  docCache.clear()
}

/** The cached roll-up for a slug, or null when there is none to read. */
export async function readRollupDoc(slug: string): Promise<RollupDoc | null> {
  if (docCache.has(slug)) return docCache.get(slug) ?? null
  if (!isBucketEnabled()) return null
  let doc: RollupDoc | null = null
  try {
    const parsed = JSON.parse((await getFile(rollupKey(slug))).toString('utf8'))
    // `sums` and `unplaced` defaulted rather than required: a document is
    // readable the moment it has counts, and a hand-deleted key is not a
    // reason to lose the layer's measures.
    doc = isDoc(parsed) ? { ...parsed, sums: parsed.sums ?? {}, unplaced: parsed.unplaced ?? 0 } : null
  } catch {
    // No cache yet, or an unreadable one: the layer simply publishes no
    // roll-up measures until the next reindex writes one.
    doc = null
  }
  docCache.set(slug, doc)
  return doc
}

// --- The pass -----------------------------------------------------------------

/**
 * One feature, as the roll-up sees it.
 *
 * `geoid` is the already-normalised value of the manifest's declared
 * `rollup.countyKey` column, and is read only when one is declared.
 * `coordinates` is one point for a point layer and every vertex for a line.
 * `values` is parallel to `sumColumns` — `null` for a blank cell, which is the
 * distinction the whole "blank is not zero" rule rests on.
 */
export interface RollupFeature {
  geoid: string | null
  coordinates: readonly (readonly [number, number])[]
  values: readonly (number | null)[]
}

export type RollupData = Pick<RollupDoc, 'countyKey' | 'counts' | 'sums' | 'unplaced'>

/**
 * Count features into counties.
 *
 * A point lands in one county. A LINE is counted in every county it touches,
 * once each — v1 is "does this line pass through here", measured at the
 * vertices, which is what makes "how many transmission lines cross this
 * county" answerable today; miles WITHIN the county (a real clip) is RU-8, and
 * is why a line layer publishes no `per_10k`.
 *
 * Two consequences of measuring a line at its vertices, both deliberate and
 * both RU-8's to fix: a long straight segment that crosses a small county
 * without a vertex inside it is missed, and a `sum` column on a line layer is
 * added to every county the line touches rather than apportioned along it. No
 * line layer declares `rollup.sum` today, and a manifest that wants one should
 * wait for the clip.
 */
export function computeRollup(
  features: Iterable<RollupFeature>,
  opts: { countyKey?: string | null; sumColumns?: readonly string[]; index?: CountyIndex | null },
): RollupData {
  const countyKey = opts.countyKey?.trim() || null
  const sumColumns = opts.sumColumns ?? []
  const index = opts.index ?? EMPTY_INDEX
  if (!countyKey && !index.geoIds.length) {
    throw new Error('no county geometry: a roll-up cannot be computed by point-in-polygon here')
  }
  const counts: Record<string, number> = {}
  const sums: Record<string, Record<string, number>> = {}
  for (const column of sumColumns) sums[column] = {}
  let unplaced = 0
  let hint: CountyShape | null = null

  for (const feature of features) {
    let hits: string[]
    if (countyKey) {
      hits = feature.geoid ? [feature.geoid] : []
    } else {
      const found = new Set<string>()
      for (const [lng, lat] of feature.coordinates) {
        const shape = countyOfPoint(index, lng, lat, hint)
        if (!shape) continue
        hint = shape
        found.add(shape.geoId)
      }
      hits = [...found]
    }
    if (!hits.length) {
      unplaced++
      continue
    }
    for (const geoId of hits) {
      counts[geoId] = (counts[geoId] ?? 0) + 1
      for (const [i, column] of sumColumns.entries()) {
        const value = feature.values[i]
        if (value === null || value === undefined || !Number.isFinite(value)) continue
        sums[column][geoId] = (sums[column][geoId] ?? 0) + value
      }
    }
  }
  return { countyKey: countyKey ?? POLYGON_KEY, counts, sums, unplaced }
}

/** The dataset file's identity, and the only thing a recompute is gated on. */
export function rollupFileHash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Is a cached document still the answer for this file and this config? */
export function isRollupCurrent(
  doc: RollupDoc | null,
  fileHash: string,
  countyKey: string,
  sumColumns: readonly string[],
): boolean {
  if (!doc || doc.fileHash !== fileHash || doc.countyKey !== countyKey) return false
  const cached = Object.keys(doc.sums ?? {}).sort()
  const wanted = [...sumColumns].sort()
  return cached.length === wanted.length && cached.every((c, i) => c === wanted[i])
}

/**
 * The roll-up for one dataset, recomputed only when its file (or its declared
 * roll-up config) has changed.
 *
 * `features` is a thunk so a short-circuit costs nothing: the rows are walked
 * only once the hash says they must be. The write is bucket-first, like every
 * other library write, and the in-process memo is dropped so the next manifest
 * build reads what was just stored.
 */
export async function refreshRollup(
  slug: string,
  input: {
    bytes: Buffer
    countyKey?: string | null
    sumColumns?: readonly string[]
    features: () => Iterable<RollupFeature>
  },
): Promise<{ doc: RollupDoc; recomputed: boolean }> {
  const countyKey = input.countyKey?.trim() || null
  const sumColumns = input.sumColumns ?? []
  const fileHash = rollupFileHash(input.bytes)
  const existing = await readRollupDoc(slug)
  if (isRollupCurrent(existing, fileHash, countyKey ?? POLYGON_KEY, sumColumns)) {
    return { doc: existing as RollupDoc, recomputed: false }
  }
  const index = countyKey ? null : await countyIndex()
  const data = computeRollup(input.features(), { countyKey, sumColumns, index })
  const doc: RollupDoc = { fileHash, computedAt: new Date().toISOString(), ...data }
  if (isBucketEnabled()) await putFile(rollupKey(slug), JSON.stringify(doc), 'application/json')
  docCache.set(slug, doc)
  return { doc, recomputed: true }
}

// --- Blank is not zero --------------------------------------------------------

/**
 * The counties a layer's numbers may speak for (RU-2).
 *
 * *"Important that blank is not zero"* (Nick, 2026-12-09). Inside a layer's
 * coverage, a county with no feature is a 0 a reader can rank and an index can
 * weigh. Outside it, the same county is a county we know nothing about, and
 * drawing it as 0 would be a claim — "no hospitals in Oregon" from a Memphis
 * directory. So this returns the universe a layer is allowed to fill in:
 *
 *  - `coverage.scope: national` → every county (3,220);
 *  - `coverage.counties` → exactly those, when the coverage names few enough
 *    of them to list (`COUNTY_DETAIL_MAX`). The most precise thing a manifest
 *    can say, so it wins over the states around them: a Memphis directory
 *    whose coverage was derived from ten GEOIDs across four states speaks for
 *    those ten counties, not for all of Tennessee;
 *  - `coverage.states` → every county whose GEOID begins with one of those
 *    states' FIPS, whatever spelling the manifest used (`TN`, `Tennessee`,
 *    `47` all reach the same prefix);
 *  - anything else, including a local layer whose coverage came out as plain
 *    `local` (Memphis, DC) → **null**, meaning "declare nothing": only the
 *    counties that actually received a feature appear, and the measure's
 *    description says the absent ones are unknown rather than zero.
 *
 * Conservative on purpose. A dataset whose ground nobody has worked out is
 * exactly the one that must not answer for the whole country, which is the
 * same rule `coverage.ts` follows when it declines to call an unplaceable
 * table national.
 */
export function coveredCounties(coverage: Coverage | null | undefined, universe: readonly string[]): string[] | null {
  if (!coverage || typeof coverage !== 'object') return null
  if (coverage.scope === 'national') return [...universe]
  const counties = Array.isArray(coverage.counties)
    ? coverage.counties.map(c => normalizeGeoId(String(c))).filter((c): c is string => !!c)
    : []
  if (counties.length) {
    const named = new Set(counties)
    return universe.filter(geoId => named.has(geoId))
  }
  const states = Array.isArray(coverage.states) ? coverage.states : []
  const fips = new Set(states.map(s => stateFipsFor(String(s))).filter(Boolean))
  if (!fips.size) return null
  return universe.filter(geoId => fips.has(geoId.slice(0, 2)))
}

// --- The measures -------------------------------------------------------------

export const ROLLUP_COUNT = 'count'
export const ROLLUP_PER_10K = 'per_10k'
export const ROLLUP_SUM_PREFIX = 'sum_'

export type RollupMeasure =
  | { kind: 'count' }
  | { kind: 'per_10k' }
  | { kind: 'sum'; column: string }

/** The measure a `~<column>` suffix names, or null when it names none of
 *  them — in which case the slug is one of the manifest's own measures. */
export function parseRollupMeasure(column: string): RollupMeasure | null {
  if (column === ROLLUP_COUNT) return { kind: 'count' }
  if (column === ROLLUP_PER_10K) return { kind: 'per_10k' }
  if (column.startsWith(ROLLUP_SUM_PREFIX) && column.length > ROLLUP_SUM_PREFIX.length) {
    return { kind: 'sum', column: column.slice(ROLLUP_SUM_PREFIX.length) }
  }
  return null
}

/** The `~` suffix a measure is published under. */
export function rollupMeasureKey(measure: RollupMeasure): string {
  if (measure.kind === 'count') return ROLLUP_COUNT
  if (measure.kind === 'per_10k') return ROLLUP_PER_10K
  return `${ROLLUP_SUM_PREFIX}${measure.column}`
}

/** `projectCountyValues`' own convention, so a roll-up's legend is drawn on
 *  the same kind of scale as every other measure's: the observed spread, a
 *  one-wide band when every county agrees, and null when there is nothing. */
function rangeOf(values: Record<string, number>): { min: number; max: number } | null {
  let min = Infinity
  let max = -Infinity
  let count = 0
  for (const v of Object.values(values)) {
    count++
    if (v < min) min = v
    if (v > max) max = v
  }
  if (!count) return null
  return min < max ? { min, max } : { min, max: min + 1 }
}

/**
 * One measure's county values, out of the cache and nothing else.
 *
 * `covered` is `coveredCounties`' answer: a list means "these counties may
 * read 0", null means "only the counties that got a feature exist at all".
 * Three ways a county can be blank, and they are all deliberate:
 *
 *  - it is outside the declared coverage (absent from `covered`);
 *  - `per_10k` and we do not know its population — a rate with no
 *    denominator is not a zero;
 *  - `sum_<col>` and every feature there left that column empty. Zero
 *    features inside the coverage still sums to 0 (there is nothing there to
 *    have a value), but two hospitals with no bed count recorded is
 *    unknown — which is the distinction `RollupDoc.sums` is shaped to keep.
 */
export function rollupValues(
  doc: RollupDoc,
  measure: RollupMeasure,
  ctx: { covered: readonly string[] | null; populations?: Map<string, number> | null },
): { values: Record<string, number>; range: { min: number; max: number } | null } {
  const counts = doc.counts ?? {}
  const geoIds = ctx.covered ?? Object.keys(counts)
  const values: Record<string, number> = {}
  const sums = measure.kind === 'sum' ? doc.sums?.[measure.column] ?? {} : {}
  for (const geoId of geoIds) {
    const count = counts[geoId] ?? 0
    if (measure.kind === 'count') {
      values[geoId] = count
      continue
    }
    if (measure.kind === 'per_10k') {
      const population = ctx.populations?.get(geoId)
      if (!population || !Number.isFinite(population)) continue
      values[geoId] = (count / population) * 10_000
      continue
    }
    const sum = sums[geoId]
    if (sum !== undefined) {
      values[geoId] = sum
      continue
    }
    // No summed value. Nothing there at all is a real 0; features whose
    // column was blank throughout is unknown, and stays out of the payload.
    if (count === 0 && ctx.covered) values[geoId] = 0
  }
  return { values, range: rangeOf(values) }
}

// --- What a measure is called -------------------------------------------------

export interface RollupNoun {
  singular: string
  plural: string
}

/** Words a noun phrase stops at: everything after them qualifies the place or
 *  the publisher rather than naming the thing counted. */
const PHRASE_TAIL = /\s+(?:in|of|for|by|with|from|at|on|and|per)\s+/i

function looksPlural(word: string): boolean {
  return /s$/i.test(word) && !/(?:ss|us|is)$/i.test(word)
}

function singularWord(word: string): string {
  if (/ies$/i.test(word)) return `${word.slice(0, -3)}y`
  if (/(?:ses|xes|zes|ches|shes)$/i.test(word)) return word.slice(0, -2)
  return looksPlural(word) ? word.slice(0, -1) : word
}

function pluralWord(word: string): string {
  if (looksPlural(word)) return word
  if (/(?:s|x|z|ch|sh)$/i.test(word)) return `${word}es`
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`
  return `${word}s`
}

function replaceLastWord(phrase: string, fn: (word: string) => string): string {
  const words = phrase.split(/\s+/)
  words[words.length - 1] = fn(words[words.length - 1])
  return words.join(' ')
}

/**
 * The noun a roll-up is named with: "hospitals", "coal mines".
 *
 * `layer.rollup.noun` when the manifest says one. Otherwise the leading noun
 * phrase of the dataset's title — the title with its parenthetical source
 * dropped, cut at the first comma and at the first preposition, which turns
 * "Hospitals (HIFLD)" into "Hospitals", "Coal mines, surface and underground"
 * into "Coal mines" and "Data centers in the United States (FracTracker)"
 * into "Data centers". A long title ("Superfund National Priorities List
 * sites") survives whole rather than being truncated to something that is no
 * longer the thing counted; declaring `rollup.noun` is how a manifest shortens
 * it.
 */
export function rollupNoun(title: string, declared?: string | null): RollupNoun {
  const stated = (declared ?? '').trim()
  const base =
    stated ||
    (title ?? '')
      .replace(/\([^)]*\)/g, ' ')
      .split(/[,;:]/)[0]
      .split(PHRASE_TAIL)[0]
      .trim()
      .replace(/\s+/g, ' ')
  const phrase = base || 'features'
  return { singular: replaceLastWord(phrase, singularWord), plural: replaceLastWord(phrase, pluralWord) }
}

/** A column as words: `BEDS` → "beds", `queued_mw` → "queued mw". An
 *  initialism keeps its capitals; a word that was written in prose keeps its
 *  own case, because the manifest's author knew what it was. */
export function columnWords(column: string): string {
  const words = column.replace(/[_-]+/g, ' ').trim().split(/\s+/)
  return words.map(w => (/^[A-Z0-9]+$/.test(w) && w.length > 1 ? w.toLowerCase() : w)).join(' ')
}

function lowerPhrase(phrase: string): string {
  return phrase
    .split(/\s+/)
    .map(w => (/^[A-Z0-9]{2,}$/.test(w) ? w : w.toLowerCase()))
    .join(' ')
}

function capitalize(phrase: string): string {
  return phrase ? phrase[0].toUpperCase() + phrase.slice(1) : phrase
}

/** "Hospitals per county", "Hospitals per 10,000 residents", "Hospital beds
 *  per county". */
export function rollupMeasureName(measure: RollupMeasure, noun: RollupNoun): string {
  if (measure.kind === 'count') return `${capitalize(noun.plural)} per county`
  if (measure.kind === 'per_10k') return `${capitalize(noun.plural)} per 10,000 residents`
  return `${capitalize(`${noun.singular} ${columnWords(measure.column)}`)} per county`
}

/** The legend's words for one of these numbers. */
export function rollupMeasureUnit(measure: RollupMeasure, noun: RollupNoun): string {
  if (measure.kind === 'count') return lowerPhrase(noun.plural)
  if (measure.kind === 'per_10k') return `per 10,000 residents`
  return lowerPhrase(columnWords(measure.column))
}

/** The sentence a reader (and the assistant) gets instead of having to guess
 *  how the number was made. */
export function rollupMeasureDescription(
  measure: RollupMeasure,
  noun: RollupNoun,
  info: { geometry: 'point' | 'line'; countyKey: string; coverageDeclared: boolean; unplaced?: number },
): string {
  const things = lowerPhrase(noun.plural)
  const how =
    info.countyKey === POLYGON_KEY
      ? info.geometry === 'line'
        ? 'by testing each line\'s vertices against the county boundaries'
        : 'by point-in-polygon against the county boundaries'
      : `from the dataset's own "${info.countyKey}" column`
  const parts: string[] = []
  if (measure.kind === 'count') {
    const counted =
      info.geometry === 'line'
        ? `How many ${things} touch each county, counted at reindex ${how}`
        : `How many of this dataset's ${things} fall in each county, counted at reindex ${how}`
    parts.push(`${counted}.`)
  } else if (measure.kind === 'per_10k') {
    parts.push(
      `The county's ${things} divided by its population and multiplied by 10,000 — population from ${POPULATION_SOURCE} — blank where the population is unknown.`,
    )
  } else {
    const column = columnWords(measure.column)
    parts.push(
      `"${measure.column}" summed over this dataset's ${things} in each county at reindex; a county whose ${things} all leave ${column} blank is blank, not 0.`,
    )
  }
  parts.push(
    info.coverageDeclared
      ? 'Inside the layer\'s declared coverage a county with none is 0; counties outside it are blank.'
      : 'Coverage undeclared; absent counties are unknown, not zero.',
  )
  if (info.unplaced) {
    parts.push(`${info.unplaced.toLocaleString()} ${info.unplaced === 1 ? 'feature' : 'features'} fell in no county.`)
  }
  return parts.join(' ')
}
