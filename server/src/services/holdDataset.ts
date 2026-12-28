/**
 * Hold a working set's county table as a dataset (DP-D1).
 *
 * The review's Move 3 — *"the table is a first-class object"* — ends here:
 * *"the table, or just the index column, is written as a held dataset with
 * lineage that names the set, the terms and the weights. It then draws as a
 * layer, appears in the finder under the right topic, feeds the chat and can
 * be a term in another set's index."*
 *
 * ## What this writes, and what it does not
 *
 * A dataset, exactly as every other held dataset is one: a CSV and a
 * `meta.json` under `library/datasets/<slug>/`, then the catalog row rebuilt
 * from that manifest (`indexFileBackedEntry`, the same single-entry reindex
 * an upload and a replication use). Nothing special-cases it afterwards —
 * that is the point. The layer manifest finds it because it is a published
 * row with a `layer` block; the finder files it under its `category`; the
 * composite's `~` resolution can take it as a term because it is a county
 * layer like any other.
 *
 * **The set is untouched.** No column is moved, nothing is deleted, and the
 * set keeps drawing what it drew. Holding is a copy with provenance, not a
 * migration — so a reader who holds the same table twice gets two datasets
 * and a 409 on the second if they reuse the name, never a half-rewritten set.
 *
 * ## Three decisions worth defending
 *
 *  - **Published sets only.** A dataset has no private state (phase B gave
 *    one to sets, deliberately not to datasets), so holding a draft would
 *    publish somebody's working copy through the back door. The refusal is a
 *    409 that says to publish the set first.
 *  - **The CSV is the whole table.** Every row, not the 250 the screen
 *    renders, and a blank cell where nobody recorded a number — never a `0`.
 *    `SetCountyTable`'s own file rule (DP-A4), for the same reason: a file
 *    that quietly stopped, or that wrote zeros for absences, would be
 *    plausible and wrong.
 *  - **The lineage says how, not just where from.** `lineage.cleaning` names
 *    every column written and, for each derived one, its method sentence with
 *    the terms, weights and directions it was built from. An index whose
 *    formula is not in the file is a number nobody can check.
 */

import Papa from 'papaparse'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { getFile, putFile } from './libraryBucket.js'
import { getCatalogEntry, indexFileBackedEntry, slugify } from './libraryCatalog.js'
import { coverageFor } from './coverage.js'
import { datesFromManifest } from './dataDates.js'
import { isTopic, stateCodeForFips } from './taxonomy.js'
import {
  INTERNAL_LAYER_ID_PREFIX,
  listInternalLayers,
  readInternalLayerValues,
  type InternalLayerManifestEntry,
  type LayerDataType,
  type LayerDirection,
} from './internalLayers.js'
import { readCountyValues } from './missingValues.js'
import { isPublicLayerId, publicLayerRecord, readPublicCountyLayer } from './publicLayerValues.js'
import { getWorkingSet, workingSetFileKey, type WorkingSet } from './libraryWorkingSets.js'
import { readDerivedColumns, readDerivedValues, type DerivedColumnDoc } from './workingSetColumns.js'

/** Same three statuses the other analysis services raise, for the same
 *  reasons: 404 the set, 400 the request, 409 a state the caller can fix
 *  (a draft, a name already taken). */
export class HoldError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message)
    this.name = 'HoldError'
  }
}

/** The organization id for anything the team itself makes. */
const BLO = 'blo'

/** The topic a held table falls back to when its inputs do not agree on one.
 *  A real taxonomy id, not a placeholder: an index over housing and water IS
 *  a composite, and the layer browser has a group for it. */
const COMPOSITE_TOPIC = 'composite'

/** The CSV's first three columns, which every column key has to avoid. */
const GEO_KEY = 'GEOID'
const NAME_KEY = 'county_name'
const STATE_KEY = 'state'

export interface HoldInput {
  /** The set whose table this is. */
  set: string
  /** What the dataset is called; the slug is derived from it. */
  name: string
  /** Required — the one line a reader of the library needs (DP-C7). */
  whatItAnswers: string
  /** `'all'`, or the table column ids to write. */
  columns: unknown
  /** Which chosen column is the layer's primary. */
  primary: unknown
  by?: string
  byId?: number | null
}

export interface HoldResult {
  /** The new dataset's slug. */
  dataset: string
  href: string
  rows: number
  columns: number
  title: string
  /** The topic it was filed under. */
  category: string
  /** The layer id it draws as, so the caller can offer "Show on map". */
  layerId: string
  /** The column the layer draws, by its name in the file. */
  primary: string
}

/**
 * One column of the set's county table, resolved.
 *
 * The mirror of `SetCountyTable`'s own `Col`: the set's county layers (a
 * point layer through its `~count` roll-up) and then its derived columns.
 * Built here rather than taken from the client because a file the library
 * holds must not depend on what a browser happened to have loaded.
 */
interface HoldColumn {
  /** The table's id: a layer id, or a derived column id. */
  id: string
  /** The name of this column in the file. */
  key: string
  /** What a reader calls it. */
  name: string
  kind: 'layer' | 'derived'
  values: Record<string, number>
  unit: string
  dataType: LayerDataType
  direction: LayerDirection
  /** Pinned only where the column's own scale is declared (an index's 0-100);
   *  null everywhere else, so a reader's legend spans what is there. */
  range: { min: number; max: number } | null
  /** A derived column's method sentence. '' for a layer column. */
  method: string
  /** A derived index's formula, as the lineage prints it. */
  terms: { layer: string; weight: number; direction: string }[]
  /** An index: a 0-100 score this set computed, not a measurement. */
  isIndex: boolean
  /** What this column is ABOUT (DP-C1), or null when nobody has said. */
  topic: string | null
  /** The catalog slug behind it, for the dates span. '' for a public layer
   *  and for a derived column. */
  source: string
}

// --- County names ------------------------------------------------------------

let counties: Map<string, { name: string; state: string }> | null = null

/**
 * The map's own county file, read once.
 *
 * `placeFetch` reads the same file for its own label; this needs the name and
 * the state as two fields rather than as one "Shelby County, TN" string,
 * because they are two columns of the file. Empty when the public tree is not
 * beside the server, and then the GEOID stands alone — the same degradation
 * every other reader of this file makes.
 */
async function countyNames(): Promise<Map<string, { name: string; state: string }>> {
  if (!counties) {
    counties = new Map()
    try {
      const path = fileURLToPath(new URL('../../../public/datasets/geographic/county-lookup.json', import.meta.url))
      const rows = JSON.parse(await readFile(path, 'utf8')) as {
        geoId: string
        name: string
        stateAbbr: string
      }[]
      for (const row of rows) counties.set(row.geoId, { name: row.name, state: row.stateAbbr })
    } catch {
      // Left empty on purpose: a missing lookup costs the two name columns,
      // never the numbers.
    }
  }
  return counties
}

// --- The table ---------------------------------------------------------------

/** Lower-case, underscored, deduplicated — a column name a spreadsheet and a
 *  `valueKey` can both carry. Never one of the three geography columns. */
function columnKeyFor(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'value'
  let key = base
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`
  taken.add(key)
  return key
}

/** The dataType a derived column's unit implies. A derived column declares a
 *  unit for PRINTING and not a type, so this is the one mapping between
 *  them — and `index` is the only one that also pins a scale. */
function dataTypeForUnit(unit: string): LayerDataType {
  if (unit === 'percent') return 'percentage'
  if (unit === 'dollars') return 'currency'
  if (unit === 'index') return 'index'
  return 'count'
}

/**
 * Which end of a derived column's scale is good.
 *
 * An index declares it (`higher_better`, by construction — a composite is
 * built so that high is the thing you are looking for). A distance does too:
 * the proximity analysis exists to find what is NEAR, so fewer miles is
 * better. Anything else gets the block parser's own default rather than a
 * guess dressed up as a fact, and the method sentence in `lineage.cleaning`
 * is what a reader checks it against.
 */
function directionForUnit(unit: string): LayerDirection {
  return unit === 'miles' ? 'lower_better' : 'higher_better'
}

/** The default roll-up of a point or line layer — `<id>~count` when it has
 *  one, else its first measure. The server's half of the client's
 *  `defaultRollupOf`, over the same manifest. */
function rollupOf(
  layers: readonly InternalLayerManifestEntry[],
  parentId: string,
): InternalLayerManifestEntry | null {
  const own = layers.filter(l => l.parent === parentId && l.origin === 'rollup')
  return own.find(l => l.id === `${parentId}~count`) ?? own[0] ?? null
}

/** One held layer's county numbers, or null when it has none to give. */
async function heldLayerValues(id: string): Promise<Record<string, number> | null> {
  const slug = id.slice(INTERNAL_LAYER_ID_PREFIX.length)
  try {
    const read = await readInternalLayerValues(slug)
    if (read.geometry !== 'county') return null
    // The set's table shows the layer's own reading, and this file is that
    // table: a county that counts as 0 is written as a 0, not as a blank.
    return readCountyValues(read.values, read.missing)
  } catch {
    // A layer whose file has gone, or whose roll-up cache was never written,
    // is a column we cannot write — reported by its absence from the table,
    // which is what makes an explicit mention of it a 400 below.
    return null
  }
}

/**
 * The set's county table, column by column (the join `SetCountyTable` draws).
 *
 * A column with no county values at all is NOT in the table: a proximity
 * column is keyed by the rows of a site list, not by counties, and a column
 * of nothing but blanks is not a measurement anybody can hold.
 */
async function tableColumnsOf(set: WorkingSet): Promise<HoldColumn[]> {
  const taken = new Set([GEO_KEY, NAME_KEY, STATE_KEY])
  const out: HoldColumn[] = []

  const held = set.layers.some(id => id.startsWith(INTERNAL_LAYER_ID_PREFIX))
    ? await listInternalLayers()
    : []
  const byId = new Map(held.map(layer => [layer.id, layer]))
  const named = new Set(set.layers)

  for (const id of set.layers) {
    if (isPublicLayerId(id)) {
      const record = publicLayerRecord(id)
      if (!record) continue
      // Swallowed, exactly as a held layer's read is below: a column whose
      // numbers cannot be read is not a column of the table, so `'all'`
      // writes what the table can actually produce and naming it explicitly
      // is the 400 that says it cannot.
      const layer = await readPublicCountyLayer(id).catch(() => null)
      if (!layer || !Object.keys(layer.values).length) continue
      out.push({
        id,
        key: columnKeyFor(layer.name, taken),
        name: layer.name,
        kind: 'layer',
        values: layer.values,
        unit: record.unit ?? '',
        dataType: record.dataType as LayerDataType,
        direction: record.direction as LayerDirection,
        range: null,
        method: '',
        terms: [],
        isIndex: false,
        // The public registry's `category` speaks the taxonomy's vocabulary
        // already (DP-C4), so it is the layer's topic when it is a topic.
        topic: isTopic(record.category ?? '') ? record.category : null,
        source: '',
      })
      continue
    }

    const entry = byId.get(id)
    if (!entry) continue
    // A point or line layer has no county values of its own; its `~count`
    // roll-up is the column the table shows (RU-2), unless the set already
    // names that measure, in which case it is below in its own right.
    const column =
      entry.geometry === 'county'
        ? entry
        : entry.geometry === 'point' || entry.geometry === 'line'
          ? rollupOf(held, id)
          : null
    if (!column || (column.id !== id && named.has(column.id))) continue
    const values = await heldLayerValues(column.id)
    if (!values || !Object.keys(values).length) continue
    out.push({
      id: column.id,
      key: columnKeyFor(column.name, taken),
      name: column.name,
      kind: 'layer',
      values,
      unit: column.unit,
      dataType: column.dataType,
      direction: column.direction,
      // A DECLARED range is a statement about the measure (a percentile's
      // 0-100) and travels with the column. A roll-up's is the observed span
      // of the counting we did, which the new file's own projection computes
      // for itself — pinning it here would freeze today's spread into the
      // manifest as though somebody had declared it.
      range: column.origin === 'rollup' ? null : column.range,
      method: '',
      terms: [],
      isIndex: false,
      topic: column.topic,
      source: column.slug.split('~')[0],
    })
  }

  for (const doc of readDerivedColumns(set.derived)) {
    const values = await derivedValuesOf(set, doc)
    if (!Object.keys(values).length) continue
    const unit = doc.unit ?? ''
    const terms = termsOf(doc)
    const isIndex = doc.analysis?.type === 'composite'
    out.push({
      id: doc.id,
      key: columnKeyFor(doc.label || doc.id, taken),
      name: doc.label || doc.id,
      kind: 'derived',
      values,
      unit: isIndex ? 'index' : unit,
      dataType: isIndex ? 'index' : dataTypeForUnit(unit),
      direction: isIndex ? 'higher_better' : directionForUnit(unit),
      // An index is normalised to 0-100 by construction, so its scale is
      // declared rather than observed — which is what makes two of them
      // comparable on one legend (P9-0's rule).
      range: isIndex ? { min: 0, max: 100 } : null,
      method: doc.method ?? '',
      terms,
      isIndex,
      topic: null,
      source: '',
    })
  }

  return out
}

/** A derived column's stored values, inline or from the file beside the
 *  manifest — the same two shapes `GET …/columns` resolves, without the
 *  freshness verdict, which a file being written now has no use for. */
async function derivedValuesOf(set: WorkingSet, doc: DerivedColumnDoc): Promise<Record<string, number>> {
  if (!doc.file) return readDerivedValues(doc.values)
  const key = workingSetFileKey(set, doc.file)
  if (!key) return {}
  try {
    return readDerivedValues(JSON.parse((await getFile(key)).toString('utf8')))
  } catch {
    throw new HoldError(
      409,
      `The column “${doc.label || doc.id}” could not be read, so it cannot be written into a dataset.`,
    )
  }
}

/** A composite's saved formula, as the lineage prints it. */
function termsOf(doc: DerivedColumnDoc): { layer: string; weight: number; direction: string }[] {
  const raw = doc.analysis?.terms
  if (!Array.isArray(raw)) return []
  const out: { layer: string; weight: number; direction: string }[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const term = item as { layer?: unknown; weight?: unknown; direction?: unknown }
    if (typeof term.layer !== 'string' || typeof term.weight !== 'number') continue
    out.push({
      layer: term.layer,
      weight: term.weight,
      direction: term.direction === 'lower_better' ? 'lower_better' : 'higher_better',
    })
  }
  return out
}

// --- The filing --------------------------------------------------------------

/**
 * The topic a held table is filed under, when its inputs obviously agree.
 *
 * A strict majority of the columns that have a topic at all, because that is
 * what "obvious" can mean without a judgement call: six water layers and one
 * housing layer is a water dataset; three water and three housing is a
 * composite, and saying either word would be picking a side. Mirrored on the
 * client (`dominantTopic` in `src/lib/workingSets.ts`) so the form's sentence
 * says what this will do.
 */
export function dominantTopic(topics: readonly (string | null)[]): string {
  const counts = new Map<string, number>()
  let total = 0
  for (const topic of topics) {
    if (!topic || !isTopic(topic)) continue
    counts.set(topic, (counts.get(topic) ?? 0) + 1)
    total++
  }
  if (!total) return COMPOSITE_TOPIC
  let best = ''
  let most = 0
  for (const [topic, n] of counts) {
    if (n > most) {
      best = topic
      most = n
    }
  }
  return most * 2 > total ? best : COMPOSITE_TOPIC
}

/**
 * The span the inputs cover, as one date or a `from/to` pair.
 *
 * `dates.covers` on a derived table is a claim about its INPUTS — there is no
 * other sense in which a file written today is "from" a year — so this reads
 * each input's own `covers` through the same manifest fold the finder uses
 * and keeps the outer edges. Empty when no input says, which is the honest
 * answer and the one that puts the entry on the needs-a-look row.
 */
async function coversSpanOf(slugs: readonly string[]): Promise<string> {
  const parts: string[] = []
  for (const slug of new Set(slugs.filter(Boolean))) {
    const entry = await getCatalogEntry(slug)
    if (!entry) continue
    const covers = datesFromManifest({ kind: entry.kind, meta: entry.meta, slug }).covers
    if (covers) parts.push(...covers.split('/'))
  }
  if (!parts.length) return ''
  const sorted = [...new Set(parts)].sort()
  const low = sorted[0]
  const high = sorted[sorted.length - 1]
  return low === high ? low : `${low}/${high}`
}

/** What `lineage.cleaning` says: every column written, and for a derived one
 *  how it was made and out of what. The record that makes the number
 *  checkable rather than merely attributed. */
function cleaningNote(chosen: readonly HoldColumn[], primary: HoldColumn): string {
  const parts = [
    `Columns written, in order: ${chosen.map(c => `${c.key} (${c.name})`).join(', ')}. ` +
      `The layer draws ${primary.key}; the rest are measures of the same file.`,
  ]
  for (const column of chosen) {
    if (column.kind !== 'derived') continue
    const formula = column.terms.length
      ? ` Terms: ${column.terms
          .map(t => `${t.layer} ×${t.weight} ${t.direction === 'lower_better' ? 'lower is better' : 'higher is better'}`)
          .join(', ')}.`
      : ''
    parts.push(`${column.key} (${column.name}) is a column of the set.${column.method ? ` ${column.method}` : ''}${formula}`)
  }
  parts.push(
    'A blank cell is a county nobody recorded a number for; a 0 is a number — none of the thing, counted. ' +
      'Nothing was recomputed: each column is the value the set already had.',
  )
  return parts.join(' ')
}

/**
 * Write the set's county table as a held dataset.
 *
 * Bucket first, then the row — the library's one write order, so the next
 * full reindex rebuilds an identical entry from the two files alone.
 */
export async function holdSetAsDataset(input: HoldInput): Promise<HoldResult> {
  const set = await getWorkingSet(input.set)
  if (!set) throw new HoldError(404, `There is no set called “${input.set}”.`)
  // DP-D1: a dataset has no private state, so a draft cannot become one —
  // holding it would publish somebody's working copy sideways.
  if (set.status !== 'published') {
    throw new HoldError(
      409,
      `“${set.title}” is a ${set.status === 'archived' ? 'archived set' : 'draft'} — publish it first, ` +
        'and then its table can be saved as a dataset.',
    )
  }

  const title = typeof input.name === 'string' ? input.name.trim().slice(0, 200) : ''
  if (!title) throw new HoldError(400, 'Give the dataset a name.')
  const whatItAnswers = typeof input.whatItAnswers === 'string' ? input.whatItAnswers.trim().slice(0, 500) : ''
  if (!whatItAnswers) throw new HoldError(400, 'Say what this dataset answers before saving it.')

  const slug = slugify(title)
  if (!slug) throw new HoldError(400, `“${title}” has nothing in it a web address can carry.`)
  const clash = await getCatalogEntry(slug)
  if (clash) {
    throw new HoldError(
      409,
      `“${clash.title}” is already in the library at “${slug}”. Give this one a different name.`,
    )
  }

  const table = await tableColumnsOf(set)
  if (!table.length) {
    throw new HoldError(409, `“${set.title}” has no county columns yet, so there is no table to save.`)
  }

  // Which columns, and which of them the layer draws.
  const asked = input.columns
  let chosen: HoldColumn[]
  if (asked === 'all' || asked === undefined || asked === null) {
    chosen = [...table]
  } else {
    if (!Array.isArray(asked) || !asked.every(id => typeof id === 'string')) {
      throw new HoldError(400, 'columns must be "all" or a list of column ids.')
    }
    const wanted = [...new Set(asked as string[])]
    chosen = []
    for (const id of wanted) {
      const column = table.find(c => c.id === id)
      if (!column) throw new HoldError(400, `“${id}” is not a county column of this set.`)
      chosen.push(column)
    }
    if (!chosen.length) throw new HoldError(400, 'Choose at least one column to save.')
  }

  const primaryId = typeof input.primary === 'string' ? input.primary : ''
  const primary = chosen.find(c => c.id === primaryId)
  if (!primary) {
    throw new HoldError(
      400,
      primaryId
        ? `“${primaryId}” is not one of the columns being saved, so it cannot be the one the map draws.`
        : 'Say which column the map should draw.',
    )
  }
  // The drawn column first, then the rest in the table's own order: the file
  // reads the way the layer does, and `measures` is everything after it.
  const ordered = [primary, ...chosen.filter(c => c.id !== primary.id)]

  // --- the file
  const names = await countyNames()
  const geoIds = new Set<string>()
  for (const column of ordered) for (const geoId of Object.keys(column.values)) geoIds.add(geoId)
  const rows = [...geoIds].sort()
  const fields = [GEO_KEY, NAME_KEY, STATE_KEY, ...ordered.map(c => c.key)]
  const data = rows.map(geoId => {
    const known = names.get(geoId)
    return [
      geoId,
      known?.name ?? '',
      known?.state ?? '',
      // Blank is blank (RU-2): a county the column does not cover gets an
      // empty cell, never a 0, which would be this file inventing a
      // measurement. A true zero arrives as a zero.
      ...ordered.map(column => {
        const value = column.values[geoId]
        return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
      }),
    ]
  })
  const csv = `${Papa.unparse({ fields, data }, { newline: '\n' })}\n`

  // --- the manifest
  const category = dominantTopic(ordered.filter(c => c.kind === 'layer').map(c => c.topic))
  const topics = [...new Set(ordered.map(c => c.topic).filter((t): t is string => !!t))].sort()
  const covers = await coversSpanOf(ordered.map(c => c.source))
  const today = new Date().toISOString().slice(0, 10)
  // The set's working surface, which is where a reader of this dataset goes
  // to see where it came from (`setWorkspaceHref` on the client).
  const setPath = `/sets/${set.slug}`
  const file = `${slug}.csv`
  const states = [...new Set(rows.map(geoId => stateCodeForFips(geoId.slice(0, 2))).filter(Boolean))]

  const meta: Record<string, unknown> = {
    title,
    source: `The set “${set.title}” (set:${set.slug}), saved as a table on ${today}. Each column keeps its own source; see lineage.`,
    organization: BLO,
    category,
    status: 'published',
    ...(coverageFor(states, rows) ? { coverage: coverageFor(states, rows) } : {}),
    dates: { ...(covers ? { covers } : {}), published: today, fetched: today },
    tags: topics,
    // P7-7/DP-C7: `description` and `whatItAnswers` are read at the manifest's
    // TOP level (`fieldValueOf`, `LIST_ROW_META_KEYS`) — that is what puts
    // them on the card, in ⌘K and in `search_library`. The hand-written
    // manifests in the library nest them under a `meta` block, where nothing
    // but the raw-manifest disclosure can see them; a file written by the app
    // should not inherit that.
    description:
      `What the set “${set.title}” says about each county: ${ordered.length} ` +
      `${ordered.length === 1 ? 'column' : 'columns'} over ${rows.length.toLocaleString('en-US')} ` +
      `${rows.length === 1 ? 'county' : 'counties'}. A blank cell is measured-but-missing; a 0 is counted-absent.`,
    whatItAnswers,
    lineage: {
      from: setPath,
      source: `set:${set.slug}`,
      cleaning: cleaningNote(ordered, primary),
      licence: 'Derived from data the library already holds; each input keeps its own licence.',
      knownGaps:
        'Every number is the value the set had when this was written — nothing here re-reads its inputs, ' +
        'so a later change to one of them does not change this file. Counties no input measured are blank.',
    },
    layer: {
      geometry: 'county',
      file,
      geoKey: GEO_KEY,
      valueKey: primary.key,
      dataType: primary.dataType,
      unit: primary.unit,
      direction: primary.direction,
      range: primary.range,
      name: primary.name === title ? title : `${primary.name} (${title})`,
      description: primary.method || `${primary.name}, from the set “${set.title}”.`,
      source: `Set “${set.title}” (set:${set.slug})`,
      year: covers,
    },
    ...(ordered.length > 1
      ? {
          measures: ordered.slice(1).map(column => ({
            valueKey: column.key,
            name: column.name,
            unit: column.unit,
            direction: column.direction,
            dataType: column.dataType,
            // Stated, not inherited: `parseMeasures` falls back to the PRIMARY
            // block's range when a measure omits it, which would put an
            // index's 0-100 on a column of dollars.
            range: column.range,
            ...(column.method ? { description: column.method } : {}),
          })),
        }
      : {}),
  }

  const prefix = `library/datasets/${slug}/`
  const json = JSON.stringify(meta, null, 2)
  await putFile(`${prefix}${file}`, csv, 'text/csv')
  await putFile(`${prefix}meta.json`, json, 'application/json')
  await indexFileBackedEntry('dataset', slug, meta, [
    { key: `${prefix}${file}`, size: Buffer.byteLength(csv) },
    { key: `${prefix}meta.json`, size: Buffer.byteLength(json) },
  ])

  return {
    dataset: slug,
    href: `/library/${slug}`,
    rows: rows.length,
    columns: ordered.length,
    title,
    category,
    layerId: `${INTERNAL_LAYER_ID_PREFIX}${slug}`,
    primary: primary.key,
  }
}
