import { libraryQuery } from './libraryDb.js'
import { datesFromManifest, normalizeDataDate, type DataDates } from './dataDates.js'
import { getCatalogEntry } from './libraryCatalog.js'
import { getFile, isBucketEnabled } from './libraryBucket.js'
import { organizationForMeta, organizationLabel } from './organizations.js'
import {
  parseTabular,
  pickTabularFile,
  readDataset,
  toNumber,
  TabularError,
  TABULAR_MAX_BYTES,
  type ParsedDataset,
} from './libraryTabular.js'
import { asCoverage, hasStatedCoverage, statedGround, type Coverage } from './coverage.js'
import { rangeOfValues, readCountyValues, readMissingBlock, type MissingValues } from './missingValues.js'
import {
  countyIndex,
  countyPopulations,
  countyUniverse,
  coveredCounties,
  normalizeGeoId,
  parseRollupMeasure,
  POLYGON_KEY,
  readRollupDoc,
  refreshRollup,
  releaseCountyIndex,
  rollupMeasureDescription,
  rollupMeasureKey,
  rollupMeasureName,
  rollupMeasureUnit,
  rollupNoun,
  rollupValues,
  type RollupDoc,
  type RollupFeature,
  type RollupMeasure,
} from './pointRollup.js'
import { stateCodeForFips, stateFipsFor, stateNameForCode, topicFor } from './taxonomy.js'
import { WORKING_SET_KIND, readWorkingSet } from './workingSetMeta.js'
import { derivedColumnKey, readDerivedColumns, readDerivedValues } from './workingSetColumns.js'

/**
 * Internal map layers (P5-18): a `published` library dataset whose
 * meta.json carries a `layer` block becomes a county choropleth for
 * logged-in users. The block is the layer's definition (the same fields the
 * client registry needs); the file is parsed by the shared tabular service
 * and projected to `{ GEOID → number }`. Nothing here is reachable without
 * an internal session, and nothing about a layer ships in the client bundle.
 *
 * Geometries: `county` (choropleth values, P5-18), `point` (clustered
 * markers with a strict property allowlist, P5-24), `line` (paths drawn
 * from a geometry column, same allowlist, P7-3) and `state` (one row per
 * state, drawn on the state outline, with a popup that is the point of it —
 * P7-9).
 *
 * A state layer is the one geometry whose shapes this server never sees. A
 * county layer sends values and the client joins them to the county polygons
 * it already holds; a state layer sends ROWS the same way, and the client
 * joins them to state outlines it dissolves from those same counties. So the
 * payload here is unlocated features — `geometry: null`, which GeoJSON allows
 * — and the four numbers of a bbox are the client's to compute.
 */

function envInt(name: string, fallback: number): number {
  const raw = process.env[name]
  const n = raw ? Number(raw) : NaN
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** Values cap per layer — county layers have ~3,200 rows; this is a sanity ceiling. */
export const LAYER_MAX_VALUES = envInt('LAYER_MAX_VALUES', 10_000)
/** Feature cap per point or line layer (P5-24, P7-3). */
export const LAYER_MAX_FEATURES = envInt('LAYER_MAX_FEATURES', 20_000)
/** Vertex cap per line layer (P7-3). A few hundred transmission lines is a
 *  few hundred features and can be millions of coordinates, so the feature
 *  cap cannot see the payload a line layer would actually ship. */
export const LAYER_MAX_VERTICES = envInt('LAYER_MAX_VERTICES', 500_000)
/**
 * Character cap on everything a state layer's popups carry (P7-9), for the
 * same reason `LAYER_MAX_VERTICES` exists: the feature cap cannot see the
 * payload. A state layer is at most 56 rows, so `LAYER_MAX_FEATURES` can
 * never refuse one — and its whole content is prose, which is exactly the
 * axis that can run to megabytes. 400,000 characters is a 7,000-word essay
 * per state.
 */
export const LAYER_MAX_POPUP_CHARS = envInt('LAYER_MAX_POPUP_CHARS', 400_000)
export const INTERNAL_LAYER_ID_PREFIX = 'internal-'

export const LAYER_DATA_TYPES = ['percentage', 'currency', 'count', 'index', 'years', 'ordinal'] as const
export type LayerDataType = (typeof LAYER_DATA_TYPES)[number]
export type LayerDirection = 'higher_better' | 'lower_better'

export interface LayerBlockCommon {
  /** Basename of the file inside the entry; defaults to the first tabular file. */
  file?: string
  name: string
  description: string
  source: string
  year: number | string
}

/**
 * The four fields that describe a layer's NUMBERS: what a value means, what
 * to call it, which end of the scale is good, and the scale to draw it on.
 *
 * Shared by `county` and — since "we should also definitely be able to do
 * shaded state maps" (Nick, 2026-12-08) — by a `state` layer that declares a
 * `valueKey`. One interface and one parser, so the two geometries cannot
 * drift into two spellings of the same idea.
 */
export interface LayerValueFields {
  dataType: LayerDataType
  unit: string
  direction: LayerDirection
  range: { min: number; max: number } | null
}

export interface CountyLayerBlock extends LayerBlockCommon, LayerValueFields {
  geometry: 'county'
  geoKey: string
  valueKey: string
  /**
   * What a stored 0 and an absent county mean in this column. Absent is the
   * plain reading: 0 is a value, a county not in the file has no data.
   *
   * On a county block alone. The rule is about counties, and nothing would
   * apply it to a state's number or to a drawn point; a block that says it
   * anyway is warned about rather than believed (`missingWarningOf`).
   */
  missing?: MissingValues
}

export interface PointLayerBlock extends LayerBlockCommon {
  geometry: 'point'
  latKey: string
  lngKey: string
  labelKey: string
  /** Row columns carried in the LAYER payload, besides the label. This
   *  bounds what the map draws, not what the viewer may see: the same
   *  internal user can read every column via /api/library/data/:slug/rows
   *  or download the file. The auth guard is the confidentiality boundary. */
  popupFields: string[]
  color: string | null
}

/**
 * A line layer (P7-3). Deliberately the point block with its coordinate pair
 * replaced by one path column: same label, same popup allowlist, same colour,
 * plus a stroke width because a line has one and a circle does not.
 *
 * `pathKey` names the column holding the path — `_path` for a GeoJSON file
 * (what `parseJson` writes), or whatever column a CSV carries WKT in. Named
 * explicitly, like `latKey`/`lngKey`, so the manifest says what it reads.
 */
export interface LineLayerBlock extends LayerBlockCommon {
  geometry: 'line'
  pathKey: string
  labelKey: string
  /** Same bound as the point block's: what the map draws, not what the
   *  viewer may see. The auth guard is the confidentiality boundary. */
  popupFields: string[]
  color: string | null
  /** Stroke width in px, 0.5–10. Null takes the client default. */
  width: number | null
}

/**
 * A state layer (P7-9). The criterion it exists for — spec §B, *"Permit +
 * Laws state by state — pop-up about the specific state requirements +
 * permitting processes"* — is about READING, so the popup is the feature and
 * the block is shaped around it.
 *
 * `stateKey` names the column holding the state, in any of the three
 * spellings P6-19 consolidated (`GA`, `Georgia`, `13`). Named explicitly,
 * like `pathKey` and `latKey`/`lngKey`, so the manifest says what it reads.
 *
 * `labelKey` is the one field a state layer may omit, and the only optional
 * geometry field in this file: the title of a state's popup is the state's
 * name, which the canonical table already knows. Requiring the column would
 * be requiring a dataset to restate `Georgia` in a row keyed `GA`.
 *
 * `detailFields` is what makes the popup worth opening. `popupFields` are
 * short facts in a two-column list — the permitting authority, a statute
 * number, a day count. `detailFields` are paragraphs, rendered as prose under
 * them, which is what a permitting process actually is. One list would have
 * had to guess which a column was from its length.
 *
 * ## `valueKey`: the state layer that SHADES (Nick, 2026-12-08)
 *
 * *"We should also definitely be able to do shaded state maps."* A state
 * layer that names a `valueKey` carries one number per state and is drawn the
 * way a county layer is drawn — a choropleth over the same `LayerValueFields`
 * and the same colour ramp — rather than as a flat wash. The field is
 * **optional**, and that is the whole switch: a block without it is the
 * popup-only layer P7-9 shipped, unchanged down to the payload.
 *
 * What it does NOT switch off is the popup. `popupFields` and `detailFields`
 * mean the same thing on both, and a shaded block serves them (2026-12-08):
 * the shade answers "how much", the popup answers "what are the rules here",
 * and a state map wants both. See `stateValuesPayload`.
 *
 * It is the same word the county block uses, deliberately. A state layer's
 * numbers are keyed by 2-digit FIPS rather than by GEOID, which is a fact
 * about the key column (`stateKey`) and not about the value column — so there
 * is nothing for a second spelling to say.
 */
export interface StateLayerBlock extends LayerBlockCommon, LayerValueFields {
  geometry: 'state'
  stateKey: string
  /** Null takes the state's own name from the canonical table. */
  labelKey: string | null
  /** Same bound as the point and line blocks': what the map draws, not what
   *  the viewer may see. The auth guard is the confidentiality boundary. */
  popupFields: string[]
  /** Columns rendered as prose rather than as a list row. */
  detailFields: string[]
  color: string | null
  /** The numeric column that shades the states, or null for a popup-only
   *  state layer. See the docblock above. */
  valueKey: string | null
}

/** A state layer that shades — the one shape `projectStateValues` reads and
 *  the manifest publishes real `LayerValueFields` for. */
export type ValuedStateLayerBlock = StateLayerBlock & { valueKey: string }

/** A state layer that shades, as a type guard, so no caller re-states the
 *  `geometry === 'state' && !!valueKey` pair. */
export function isValuedStateBlock(block: LayerBlock): block is ValuedStateLayerBlock {
  return block.geometry === 'state' && !!block.valueKey
}

export type LayerBlock = CountyLayerBlock | PointLayerBlock | LineLayerBlock | StateLayerBlock

export const LAYER_GEOMETRIES = ['county', 'point', 'line', 'state'] as const
export type LayerGeometry = (typeof LAYER_GEOMETRIES)[number]

/** `[minLng, minLat, maxLng, maxLat]` — the order mapbox-gl's `fitBounds`
 *  reads, and the order `?fit=bbox:` writes (P5-74). */
export type LayerBounds = [number, number, number, number]

export interface InternalLayerManifestEntry {
  id: string
  slug: string
  geometry: LayerGeometry
  name: string
  /**
   * The column this layer's numbers come from, or null when it has none.
   *
   * The ONE field that says whether a `state` entry SHADES — it pops up
   * either way — and the reason it is on the wire at all: the client cannot
   * read the block, and every other field a shaded state layer carries
   * (`dataType`, `direction`, a `range`) is a field a popup-only one carries
   * too, at its default. Set on a county entry as well, where it has always
   * been true and simply had nowhere to be said.
   *
   * A column NAME, like `popupFields` and `detailFields` — never a value.
   */
  valueKey: string | null
  dataType: LayerDataType
  unit: string
  direction: LayerDirection
  range: { min: number; max: number } | null
  description: string
  source: string
  /** P6-1: who published the dataset behind this layer, from its manifest —
   *  the id, and the plain words to head a group with. Empty when the
   *  manifest names no publisher. The datasets browser (P6-3) groups the
   *  layers in with everything else by this. */
  organization: string
  organizationLabel: string
  year: number | string
  /**
   * P7-10: WHEN this layer's data is from — the period it covers, when the
   * publisher put it out, and when we pulled it. The LEGEND reads this: a
   * choropleth that gives no indication of its vintage is a correctness
   * problem for a dashboard that argues from a map, and two layers drawn
   * together can be a decade apart with nothing to say so.
   *
   * Folded off the entry's own manifest, not off the layer block, because the
   * dates belong to the DATASET and the layer is a view of it. `year` above is
   * the author's declared vintage and stays what it was — it is the fallback
   * the client reads when a layer carries no block at all, which is every
   * public registry layer.
   */
  dates: DataDates
  file: string | null
  /** Point, line and state layers: swatch color + the popup field names
   *  (names only, no data). */
  color: string | null
  popupFields: string[]
  /** State layers (P7-9): the columns whose values are prose. Names only. */
  detailFields: string[]
  /** Line layers (P7-3): stroke width in px, null for the client default. */
  width: number | null
  /** Point and line layers (P5-77, P7-3): the extent of the layer's own
   *  features, so "Show on map" opens on them instead of on the national
   *  view. Null for a county layer, and for a feature layer whose rows carry
   *  no drawable geometry.
   *
   *  Null for a state layer too, and not for want of trying: the outlines are
   *  the client's, dissolved from the county polygons, so this server has
   *  nothing to measure. A state layer is also the one geometry for which the
   *  national view is right — "permit + laws state by state" covers the
   *  country — so the frame it would carry is the frame it already opens on. */
  bbox: LayerBounds | null
  updatedAt: string | null
  /**
   * DW-1: the primary layer id of the dataset a MEASURE belongs to.
   *
   * Absent on a dataset's own primary entry (it belongs to no dataset but
   * itself) and on a working-set composite (it answers to the set, which
   * `origin` already says) — set only on one of `parseMeasures`' extra
   * columns, to the primary entry's `id`. Lets the pane group its library
   * list — one row per dataset, its measures nested underneath — without
   * guessing a relationship from the `~` in an id.
   */
  parent?: string
  /**
   * DW-1: what kind of thing published this entry — a dataset (its primary
   * layer or one of its measures) or a working-set composite. Optional so a
   * manifest a client fetched before this field existed still reads as a
   * dataset, which is what every entry was until composites got their own
   * "Working sets" heading.
   *
   * RU-2 adds `rollup`: a county measure COUNTED from a point or line layer's
   * own features rather than read out of a column. It nests under its
   * `parent` exactly as a measure does — the difference the word carries is
   * that the number was computed by us, at reindex, and the row can say so.
   */
  origin?: 'dataset' | 'working-set' | 'rollup'
  /**
   * DP-C1: what this layer is ABOUT, so the layer browser has something to
   * group every held layer by — before this field, every held entry read
   * `category: 'internal'` on the client (`toLayerDefinition`) and the
   * datasets/finder's own topic was nowhere on the wire.
   *
   * A dataset's own primary entry gets it from the catalog row behind it, by
   * the SAME rule the finder already applies to every other entry
   * (`topicFor`, `src/lib/libraryCatalog.ts`'s `topicOf` on the client): the
   * row's `category` when that is a topic, otherwise the first of its `tags`
   * that is one. Null means nobody has filed it under a subject yet — the
   * same meaning `topicFor` gives everywhere else.
   *
   * A measure and a roll-up are views of the SAME file as their parent, so
   * they inherit it rather than ask the question again — both are built by
   * spreading the primary entry (`...entry`) and neither overrides this
   * field. A working-set composite answers to no dataset's subject; it is
   * always `'composite'`, set in `derivedLayersOf`.
   */
  topic: string | null
  /**
   * What a stored 0 and an absent county mean in THIS layer, when its manifest
   * says. The client registers it as `LayerDefinition.missing`.
   *
   * Nothing inherits it, unlike every other field a measure takes from its
   * dataset: a file whose deaths column suppresses small counts can carry a
   * population column that does not. A roll-up never has one, because it needs
   * none: `rollupValues` writes an explicit 0 for every covered county with no
   * feature, and the counties it leaves out are the ones it cannot speak for
   * (outside the coverage, no population, every value blank).
   */
  missing?: MissingValues
}

// --- Derived layers: a composite index IS a layer (P7-8) ---------------------

/**
 * The one character that separates a working set from one of its columns in a
 * layer slug.
 *
 * `~` because it is URL-unreserved (so `encodeURIComponent` leaves it alone
 * and nothing in the client's generic loader needs to learn a new rule) and
 * because `SLUG_RE` forbids it in a dataset slug, so `<set>~<column>` can
 * never collide with a dataset's own layer id.
 */
export const DERIVED_LAYER_SEPARATOR = '~'

/**
 * P9-0: the other measures a dataset's file carries.
 *
 * A dataset is a FILE; a measure is one number per geography. CEJST is one
 * county table with ~22 of them — eight burden categories, a redlining share,
 * twelve indicator percentiles — and a manifest that declares a single
 * `layer` exposes exactly one. The rest are readable as a table and invisible
 * to the map and to any index, which is what made "build your own index from
 * the datasets available" a thin offer: roughly fifteen ingredients across the
 * whole library instead of hundreds.
 *
 * A measure says only what DIFFERS from the primary block — its column, and
 * what that column means. Where the data is (file, geoKey, geometry, source,
 * year) is inherited, because it is the same file: repeating it would be two
 * places to be wrong.
 *
 * **Shaped like the primary block, and only shapes that shade.** A county
 * layer's measures are county values; a shaded state layer's are state values
 * (Nick, 2026-12-08), because one file with one number per state has the same
 * other-columns problem CEJST has and the same answer. A point or line layer's
 * extra columns are popup fields, and a POPUP-ONLY state layer's are too:
 * calling either a measure would promise a choropleth we cannot draw from
 * them. The gate is therefore "can this block shade", not "is it a county".
 */
export type MeasureBlock = CountyLayerBlock | ValuedStateLayerBlock

export function parseMeasures(
  meta: Record<string, unknown>,
): { measures: MeasureBlock[] } | { error: string } {
  const raw = meta.measures
  if (raw === undefined || raw === null) return { measures: [] }
  if (!Array.isArray(raw)) return { error: 'layer.measures must be a list' }
  if (!raw.length) return { measures: [] }

  const primary = parseLayerBlock(meta)
  if ('error' in primary) return { error: `measures need a valid layer block first: ${primary.error}` }
  if (primary.block.geometry === 'state' && !primary.block.valueKey) {
    return {
      error:
        'measures are the other columns a SHADED layer could be drawn from, and this state layer ' +
        'declares no valueKey — a popup-only state layer\'s extra columns are popupFields',
    }
  }
  if (primary.block.geometry !== 'county' && !isValuedStateBlock(primary.block)) {
    return {
      error:
        `measures are county or state values, but this layer is "${primary.block.geometry}" — ` +
        'extra columns on a point or line layer are popupFields',
    }
  }
  const base = primary.block

  const measures: MeasureBlock[] = []
  const seen = new Set<string>([base.valueKey])
  for (const [i, item] of raw.entries()) {
    if (!isPlainObject(item)) return { error: `measures[${i}] must be an object` }
    const valueKey = typeof item.valueKey === 'string' ? item.valueKey.trim() : ''
    if (!valueKey) return { error: `measures[${i}].valueKey is required (the column it reads)` }
    if (seen.has(valueKey)) {
      return { error: `measures[${i}] reads "${valueKey}", which another measure already reads` }
    }
    seen.add(valueKey)
    // Everything a measure does not say, it inherits — same file, same key.
    const merged = parseLayerBlock({
      layer: {
        ...base,
        valueKey,
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : valueKey,
        description: typeof item.description === 'string' ? item.description : '',
        unit: typeof item.unit === 'string' ? item.unit : base.unit,
        direction: typeof item.direction === 'string' ? item.direction : base.direction,
        dataType: typeof item.dataType === 'string' ? item.dataType : base.dataType,
        range: item.range === undefined ? base.range : item.range,
        // The one thing a measure does NOT inherit: what a blank or a 0 means
        // is a fact about a column, so each says its own or reads plainly.
        missing: item.missing,
      },
    })
    if ('error' in merged) return { error: `measures[${i}]: ${merged.error}` }
    measures.push(merged.block as MeasureBlock)
  }
  return { measures }
}

// --- Roll-ups: a point layer's counties (RU-1/RU-2) --------------------------

/**
 * What a manifest may say about rolling its features up into counties.
 *
 * Every field is optional, and that is the ticket's point: `~count` and
 * `~per_10k` exist for every point layer with nothing declared at all. The
 * block is for the four things we cannot work out —
 *
 *  - `countyKey`: the column that already holds a 5-digit FIPS (or an
 *    `AFFGEOID`), which is cheaper and more accurate than any point-in-polygon
 *    pass and is how a row placed by the geocoder stays placed;
 *  - `sum`: the numeric columns worth adding up per county — beds, megawatts,
 *    acres. Opt-in, because summing an id column is nonsense and only the
 *    author knows which is which;
 *  - `noun`: what the features ARE, for "Hospitals per county". Defaults to
 *    the title's leading noun phrase;
 *  - `direction`: whether more of them is better. Defaults to
 *    `higher_better`, which is true of hospitals and false of Superfund
 *    sites — so this is the field a manifest should set, and not one we may
 *    guess from a category.
 */
export interface RollupConfig {
  countyKey: string | null
  sum: string[]
  noun: string | null
  direction: LayerDirection | null
}

const NO_ROLLUP: RollupConfig = { countyKey: null, sum: [], noun: null, direction: null }

export function parseRollupBlock(meta: Record<string, unknown>): { config: RollupConfig } | { error: string } {
  const layer = isPlainObject(meta.layer) ? meta.layer : null
  const raw = layer?.rollup
  if (raw === undefined || raw === null) return { config: { ...NO_ROLLUP } }
  if (!isPlainObject(raw)) return { error: 'layer.rollup must be an object' }
  if (raw.countyKey !== undefined && raw.countyKey !== null && !nonEmptyString(raw.countyKey)) {
    return { error: 'layer.rollup.countyKey must be the name of a column holding a 5-digit county FIPS' }
  }
  const sum = raw.sum ?? []
  if (!Array.isArray(sum) || !sum.every(c => typeof c === 'string' && c.trim())) {
    return { error: 'layer.rollup.sum must be an array of numeric column names' }
  }
  if (raw.noun !== undefined && raw.noun !== null && !nonEmptyString(raw.noun)) {
    return { error: 'layer.rollup.noun must be a word for what the features are ("hospitals")' }
  }
  if (raw.direction !== undefined && raw.direction !== null && raw.direction !== 'higher_better' && raw.direction !== 'lower_better') {
    return { error: 'layer.rollup.direction must be higher_better or lower_better' }
  }
  return {
    config: {
      countyKey: nonEmptyString(raw.countyKey) ? raw.countyKey.trim() : null,
      sum: [...new Set((sum as string[]).map(c => c.trim()))],
      noun: nonEmptyString(raw.noun) ? raw.noun.trim() : null,
      direction: raw.direction === 'lower_better' || raw.direction === 'higher_better' ? raw.direction : null,
    },
  }
}

/** The config, or the default with one warning per entry — a typo in the
 *  roll-up block must not cost the layer itself. */
function rollupConfigOf(meta: Record<string, unknown>, slug: string): RollupConfig {
  const parsed = parseRollupBlock(meta)
  if ('config' in parsed) return parsed.config
  const key = `rollup:${slug}`
  if (!warned.has(key)) {
    warned.add(key)
    console.warn(`[rollups] "${slug}" has an invalid layer.rollup block and is rolled up with the defaults: ${parsed.error}`)
  }
  return { ...NO_ROLLUP }
}

/**
 * P16-24: a dataset whose ROWS are things people ask for by name.
 *
 * `search_library` searches the catalog — pages, datasets, documents, notes,
 * sources. An organisation that lives as a row inside the organizations table
 * was invisible to it, which is how "the library has no legal-aid
 * organisation" was said over eleven matching rows. A manifest that declares
 * `rows` makes every row of its file a hit of its own.
 *
 * It is declared beside `measures` because it is the same kind of statement —
 * the manifest saying what its file carries beyond one column of numbers.
 * A measure says "this column is a county value"; `rows` says "each row is a
 * thing, and this column is its name".
 *
 *  - `titleColumn`   the row's name. The hit's title, and the only part of a
 *                    row that gets the index's title boost.
 *  - `searchColumns` what else to match on, joined as the hit's snippet. The
 *                    title column belongs in it when the name should also be
 *                    matched as body text.
 *  - `keyColumn`     a stable id for the row's link. Left out means the row's
 *                    position in the file, which moves if the file is
 *                    re-sorted — so a column the data itself carries is
 *                    better whenever there is one.
 *
 * No column is checked against the file here: this reads a manifest, and the
 * file is not in hand. The indexer holds the parse and warns about a column
 * the header does not have.
 */
export interface RowSearchBlock {
  titleColumn: string
  searchColumns: string[]
  keyColumn: string | null
}

export function parseRowSearch(
  meta: Record<string, unknown>,
): { rows: RowSearchBlock | null } | { error: string } {
  const raw = meta.rows
  if (raw === undefined || raw === null) return { rows: null }
  if (!isPlainObject(raw)) return { error: 'rows must be an object' }
  const titleColumn = typeof raw.titleColumn === 'string' ? raw.titleColumn.trim() : ''
  if (!titleColumn) return { error: "rows.titleColumn is required (the column holding each row's name)" }
  if (raw.searchColumns !== undefined && !Array.isArray(raw.searchColumns)) {
    return { error: 'rows.searchColumns must be a list of column names' }
  }
  const searchColumns: string[] = []
  for (const item of Array.isArray(raw.searchColumns) ? raw.searchColumns : []) {
    const name = typeof item === 'string' ? item.trim() : ''
    // A column named twice would be matched twice and read twice in the
    // snippet; a blank one names nothing.
    if (!name || searchColumns.includes(name)) continue
    searchColumns.push(name)
  }
  const keyColumn = typeof raw.keyColumn === 'string' && raw.keyColumn.trim() ? raw.keyColumn.trim() : null
  return { rows: { titleColumn, searchColumns, keyColumn } }
}

export function derivedLayerSlug(set: string, column: string): string {
  return `${set}${DERIVED_LAYER_SEPARATOR}${column}`
}

export function isDerivedLayerSlug(slug: string): boolean {
  return slug.includes(DERIVED_LAYER_SEPARATOR)
}

/** `<set>~<column>` → its two halves, or null. Split on the FIRST separator:
 *  a set slug cannot contain one, a column id cannot either, and splitting
 *  from the left means a hand-typed extra one fails to resolve rather than
 *  resolving to something else. */
export function splitDerivedLayerSlug(slug: string): { set: string; column: string } | null {
  const at = slug.indexOf(DERIVED_LAYER_SEPARATOR)
  if (at <= 0) return null
  const set = slug.slice(0, at)
  const column = slug.slice(at + 1)
  if (!set || !column || column.includes(DERIVED_LAYER_SEPARATOR)) return null
  return { set, column }
}

/**
 * The derived columns that are layers, and why not all of them are.
 *
 * P7-8's acceptance criterion is that a composite index *"produces a layer
 * that draws and can be cited"*, and the cheapest honest way to do that is to
 * stop treating it as a special case: a composite is a county layer, so it
 * goes in the manifest beside every other county layer and the client draws it
 * with **no client change at all**. That matters more than it sounds — the
 * Lens is on the public map, so the safest way to generalise it is to add
 * nothing to the bundle that draws it.
 *
 * A **proximity** column is deliberately NOT listed, and the reason is not
 * laziness. A layer needs a `direction` — which end of the scale is good — and
 * nothing in a proximity record says whether being close to a transmission
 * line is an asset or a hazard; it depends entirely on the story. P6-19's rule
 * applies: inventing a direction is worse than declining to name one. A
 * composite has no such problem, because every term's direction is already in
 * the formula and has already been applied, so more of the index is by
 * construction more of what the index measures.
 */
function derivedLayersOf(
  slug: string,
  meta: Record<string, unknown>,
  updatedAt: string | null,
): InternalLayerManifestEntry[] {
  const set = readWorkingSet(meta, slug)
  const out: InternalLayerManifestEntry[] = []
  for (const column of readDerivedColumns(set.derived)) {
    if (column.analysis?.type !== 'composite') continue
    const id = derivedLayerSlug(slug, column.id)
    out.push({
      id: `${INTERNAL_LAYER_ID_PREFIX}${id}`,
      slug: id,
      geometry: 'county',
      name: column.label ?? column.id,
      // The derived column the values were written into — the composite's
      // own "value column", stored rather than read out of a file.
      valueKey: column.id,
      // A 0-100 index prints as a bare number to one decimal, which is what
      // `index` means to the client's formatter.
      dataType: 'index',
      unit: '',
      direction: 'higher_better',
      // Declared, and exactly right rather than merely plausible: the index
      // is a weighted mean of values normalised onto 0-1, times 100.
      range: { min: 0, max: 100 },
      description: column.method ?? '',
      source: `Derived from ${set.title}`,
      organization: '',
      organizationLabel: '',
      year: (column.computedAt ?? '').slice(0, 4) || '',
      // P7-10: a composite was PUBLISHED by us on the day it was computed,
      // and what it COVERS is its inputs' business — deliberately left empty
      // rather than filled with the compute date, which would have a derived
      // index claiming to describe the year somebody pressed the button.
      dates: normalizeDataDate(column.computedAt) ? { published: normalizeDataDate(column.computedAt) } : {},
      file: null,
      color: null,
      popupFields: [],
      detailFields: [],
      width: null,
      bbox: null,
      updatedAt,
      // DW-1: a composite answers to the working set, not to any dataset —
      // the pane's "Working sets" heading groups on exactly this, instead of
      // nesting it under a `parent` it does not have.
      origin: 'working-set',
      // DP-C1: a composite is never about one subject — its terms can span
      // several — so it gets the taxonomy's own bucket for that rather than
      // the set's `category` (which is `working-sets`, a kind, not a topic).
      topic: 'composite',
    })
  }
  return out
}

/**
 * A derived column's stored values, as a county layer payload.
 *
 * **Computes nothing**, which is P7-6's rule for every reader of a derived
 * number: the values were written when the analysis ran and this hands them
 * back, inline from the manifest or from the file beside it — the two storage
 * shapes P7-1 made the set a directory for. The range is the index's declared
 * 0-100 rather than the observed spread, so two sets' indices are drawn on the
 * same scale and a choropleth can be compared across them.
 */
async function derivedLayerValues(slug: string): Promise<InternalLayerValues> {
  const split = splitDerivedLayerSlug(slug)
  if (!split) throw new TabularError(404, 'not found')
  const entry = await getCatalogEntry(split.set)
  if (!entry || entry.kind !== WORKING_SET_KIND) throw new TabularError(404, 'not found')
  const set = readWorkingSet(isPlainObject(entry.meta) ? entry.meta : {}, split.set)
  const column = readDerivedColumns(set.derived).find(c => c.id === split.column)
  // A column that is not a composite is not a layer — same door, same answer
  // as an unknown slug, because the manifest is the only discovery surface.
  if (!column || column.analysis?.type !== 'composite') throw new TabularError(404, 'not found')
  let values: Record<string, number> = {}
  if (column.file) {
    const key = derivedColumnKey(split.set, column.file)
    if (!key) throw new TabularError(404, 'not found')
    try {
      values = readDerivedValues(JSON.parse((await getFile(key)).toString('utf8')))
    } catch {
      // Reported as an empty layer rather than a 500: the manifest says this
      // layer exists, and "this column has no values we can read" is a thing
      // to go and fix (P6-23).
      values = {}
    }
  } else {
    values = readDerivedValues(column.values)
  }
  return {
    id: `${INTERNAL_LAYER_ID_PREFIX}${slug}`,
    slug,
    geometry: 'county',
    values,
    count: Object.keys(values).length,
    range: { min: 0, max: 100 },
  }
}

export type PointFeature = {
  type: 'Feature'
  geometry: { type: 'Point'; coordinates: [number, number] }
  properties: Record<string, string>
}

/** One path, as the parts a MultiLineString has and a LineString has one of. */
export type LinePath = [number, number][][]

export type LineFeature = {
  type: 'Feature'
  geometry:
    | { type: 'LineString'; coordinates: [number, number][] }
    | { type: 'MultiLineString'; coordinates: [number, number][][] }
  properties: Record<string, string>
}

export interface InternalLayerPoints {
  id: string
  slug: string
  geometry: 'point'
  type: 'FeatureCollection'
  features: PointFeature[]
  count: number
  skipped: number
  bbox: LayerBounds | null
}

export interface InternalLayerLines {
  id: string
  slug: string
  geometry: 'line'
  type: 'FeatureCollection'
  features: LineFeature[]
  count: number
  skipped: number
  bbox: LayerBounds | null
}

/**
 * One state's row (P7-9), as an **unlocated** GeoJSON feature — `geometry:
 * null`, which the format allows for exactly this: a feature whose position
 * is not in the file. The client locates it against the state outlines it
 * dissolves from the county polygons it already holds.
 *
 * `_state` is the 2-digit FIPS, because that is what the county GEOIDs the
 * outlines come from are keyed by. `_label` is the state's name unless the
 * block named a column.
 */
export type StateFeature = {
  type: 'Feature'
  geometry: null
  properties: Record<string, string>
}

export interface InternalLayerStates {
  id: string
  slug: string
  geometry: 'state'
  type: 'FeatureCollection'
  features: StateFeature[]
  count: number
  skipped: number
  /** Always null — see `InternalLayerManifestEntry.bbox`. */
  bbox: null
}

export interface InternalLayerValues {
  id: string
  slug: string
  geometry: 'county'
  /** As the file holds them. Read them through `missing`. */
  values: Record<string, number>
  count: number
  range: { min: number; max: number } | null
  /** The layer's own rule, so a server-side reader of the numbers has what
   *  they mean in the same hand (`readCountyValues`). */
  missing?: MissingValues
}

/**
 * A shaded state layer's payload (Nick, 2026-12-08).
 *
 * Deliberately the county payload with a different key and one extra number,
 * because that is all it is: `values` is keyed by **2-digit state FIPS** —
 * what a county GEOID begins with, and therefore what the outlines the client
 * dissolves are keyed by — where a county layer's is keyed by the 5-digit
 * GEOID. `geometry` says which, so one client loader reads both.
 *
 * `skipped` is here and not on the county payload for the same reason
 * `projectStateRows` reports it: a state is a quarter of a continent, and a
 * row that named no state (or named one twice) is a hole in the map worth
 * counting rather than a row quietly dropped.
 *
 * **Numbers AND rows, not a feature collection** (2026-12-08). The shade is
 * the numbers; the popup is the rows — a shaded state layer gets both, which
 * is what it had been missing: `popupFields`/`detailFields` were declared,
 * validated and published in the manifest, and then nothing on the wire could
 * fill them. `features` is therefore `projectStateRows`' output verbatim,
 * **unlocated** (`geometry: null`), the same rows a popup-only state layer
 * ships. What is still not here is a SHAPE: the outlines were never this
 * server's to send, so this is not a `FeatureCollection` and carries no
 * `type` or `bbox` — the client joins the rows to the fill it already drew.
 *
 * `count` and `skipped` are about the NUMBERS, unchanged: how many states got
 * a figure, and how many rows had no state, named one twice, or left the
 * figure blank. A row with a blank figure is counted in `skipped` and is
 * still in `features`, because the two halves answer different questions —
 * the popup is the row's business, the shade is the value's.
 */
export interface InternalLayerStateValues {
  id: string
  slug: string
  geometry: 'state'
  values: Record<string, number>
  count: number
  skipped: number
  range: { min: number; max: number } | null
  /** The popup rows, or `[]` when the block names no popup columns — see
   *  `stateValuesPayload`. Never a `FeatureCollection`. */
  features: StateFeature[]
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function nonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== ''
}

/** The three fields every drawn-feature layer carries — the popup title
 *  column, the popup allowlist and the swatch colour. Shared by `point`,
 *  `line` and `state` so the three blocks cannot drift apart.
 *
 *  `labelRequired` is false for exactly one geometry: a state already has a
 *  name, so `labelKey` there is an override rather than a requirement. */
type FeatureFields<Label> = { labelKey: Label; popupFields: string[]; color: string | null }
function parseFeatureFields(raw: Record<string, unknown>): FeatureFields<string> | { error: string }
function parseFeatureFields(raw: Record<string, unknown>, opts: { labelRequired: false }): FeatureFields<string | null> | { error: string }
function parseFeatureFields(
  raw: Record<string, unknown>,
  { labelRequired = true }: { labelRequired?: boolean } = {},
): FeatureFields<string | null> | { error: string } {
  // `null` is read as "not named", exactly as absent is. It is what the state
  // block's own type means by `labelKey: string | null` ("take the state's own
  // name"), and `parseMeasures` re-parses a base block it has already parsed —
  // so a `null` that came back out of this function has to go back in.
  const named = raw.labelKey !== undefined && raw.labelKey !== null
  if (!nonEmptyString(raw.labelKey) && (labelRequired || named)) {
    return { error: 'layer.labelKey is required (the column shown as the feature title)' }
  }
  const popupFields = raw.popupFields ?? []
  if (!Array.isArray(popupFields) || !popupFields.every(f => typeof f === 'string' && f.trim())) {
    return { error: 'layer.popupFields must be an array of column names' }
  }
  if (raw.color !== undefined && raw.color !== null && !(typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color))) {
    return { error: 'layer.color must be a #rrggbb hex color' }
  }
  return {
    labelKey: nonEmptyString(raw.labelKey) ? raw.labelKey.trim() : null,
    popupFields: [...new Set((popupFields as string[]).map(f => f.trim()))],
    color: typeof raw.color === 'string' ? raw.color.toLowerCase() : null,
  }
}

/**
 * The four fields that describe a layer's numbers, validated once.
 *
 * Called by the `county` branch and by the `state` branch, so a shaded state
 * layer is validated by exactly the rules a county layer is — including the
 * two defaults (`index`, `higher_better`) that have been the county block's
 * since P5-18, and `min < max`, which is what stops a range from dividing by
 * zero in the colour ramp.
 */
function parseValueFields(raw: Record<string, unknown>): LayerValueFields | { error: string } {
  const dataType = raw.dataType ?? 'index'
  if (!(LAYER_DATA_TYPES as readonly unknown[]).includes(dataType)) {
    return { error: `layer.dataType must be one of ${LAYER_DATA_TYPES.join(', ')}` }
  }
  const direction = raw.direction ?? 'higher_better'
  if (direction !== 'higher_better' && direction !== 'lower_better') {
    return { error: 'layer.direction must be higher_better or lower_better' }
  }
  let range: LayerValueFields['range'] = null
  if (raw.range !== undefined && raw.range !== null) {
    if (!isPlainObject(raw.range)) return { error: 'layer.range must be { min, max }' }
    const { min, max } = raw.range
    if (typeof min !== 'number' || typeof max !== 'number' || !Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
      return { error: 'layer.range must be { min, max } numbers with min < max' }
    }
    range = { min, max }
  }
  return {
    dataType: dataType as LayerDataType,
    unit: typeof raw.unit === 'string' ? raw.unit : '',
    direction,
    range,
  }
}

/** Validate meta.json's `layer` block. Every rejection names the field so a
 *  dev pushing a manifest can fix it from the server log alone. */
export function parseLayerBlock(meta: Record<string, unknown>): { block: LayerBlock } | { error: string } {
  const raw = meta.layer
  if (raw === undefined || raw === null) return { error: 'no layer block' }
  if (!isPlainObject(raw)) return { error: 'layer block must be an object' }

  const geometry = raw.geometry ?? 'county'
  if (!(LAYER_GEOMETRIES as readonly unknown[]).includes(geometry)) {
    return { error: `layer.geometry "${String(geometry)}" is not supported (${LAYER_GEOMETRIES.join(', ')})` }
  }
  if (raw.file !== undefined && !nonEmptyString(raw.file)) return { error: 'layer.file must be a file name' }
  if (!nonEmptyString(raw.name)) return { error: 'layer.name is required' }
  const common: LayerBlockCommon = {
    file: typeof raw.file === 'string' ? raw.file : undefined,
    name: raw.name.trim(),
    description: typeof raw.description === 'string' ? raw.description : '',
    source: typeof raw.source === 'string' ? raw.source : '',
    year: typeof raw.year === 'number' || typeof raw.year === 'string' ? raw.year : '',
  }

  // Everything a drawn-feature layer shares, whatever its geometry: the title
  // column, the popup allowlist and the swatch. One place, so a point and a
  // line cannot drift into two spellings of the same three fields.
  // The geometry's own columns are named first, so a block re-labelled from
  // one geometry to another is told what that geometry needs rather than
  // being sent off after a field both of them share.
  if (geometry === 'line') {
    if (!nonEmptyString(raw.pathKey)) {
      return { error: 'layer.pathKey is required (the column holding the path — "_path" for a GeoJSON file)' }
    }
    let width: number | null = null
    if (raw.width !== undefined && raw.width !== null) {
      if (typeof raw.width !== 'number' || !Number.isFinite(raw.width) || raw.width < 0.5 || raw.width > 10) {
        return { error: 'layer.width must be a number between 0.5 and 10 (px)' }
      }
      width = raw.width
    }
    const shared = parseFeatureFields(raw)
    if ('error' in shared) return shared
    return { block: { ...common, geometry: 'line', pathKey: raw.pathKey.trim(), ...shared, width } }
  }

  if (geometry === 'state') {
    if (!nonEmptyString(raw.stateKey)) {
      return { error: 'layer.stateKey is required (the column holding the state — a postal code, a name, or a 2-digit FIPS)' }
    }
    const shared = parseFeatureFields(raw, { labelRequired: false })
    if ('error' in shared) return shared
    const detail = raw.detailFields ?? []
    if (!Array.isArray(detail) || !detail.every(f => typeof f === 'string' && f.trim())) {
      return { error: 'layer.detailFields must be an array of column names' }
    }
    // A column in both lists would render twice — once as a list row and
    // once as prose. `popupFields` wins, because it is the one both the point
    // and line blocks also have.
    const popup = new Set(shared.popupFields)
    const detailFields = [...new Set((detail as string[]).map(f => f.trim()))].filter(f => !popup.has(f))
    // The one field that makes a state layer a choropleth. Absent is the
    // popup-only layer P7-9 shipped; present must still be a column name,
    // rather than `true` or a number, because the projection reads it.
    if (raw.valueKey !== undefined && raw.valueKey !== null && !nonEmptyString(raw.valueKey)) {
      return { error: 'layer.valueKey must be the name of the numeric column to shade the states by' }
    }
    const values = parseValueFields(raw)
    if ('error' in values) return values
    return {
      block: {
        ...common,
        geometry: 'state',
        stateKey: raw.stateKey.trim(),
        ...shared,
        detailFields,
        valueKey: nonEmptyString(raw.valueKey) ? raw.valueKey.trim() : null,
        ...values,
      },
    }
  }

  if (geometry === 'point') {
    if (!nonEmptyString(raw.latKey)) return { error: 'layer.latKey is required (the latitude column)' }
    if (!nonEmptyString(raw.lngKey)) return { error: 'layer.lngKey is required (the longitude column)' }
    const shared = parseFeatureFields(raw)
    if ('error' in shared) return shared
    return { block: { ...common, geometry: 'point', latKey: raw.latKey.trim(), lngKey: raw.lngKey.trim(), ...shared } }
  }

  if (!nonEmptyString(raw.geoKey)) return { error: 'layer.geoKey is required (the GEOID column)' }
  if (!nonEmptyString(raw.valueKey)) return { error: 'layer.valueKey is required (the numeric column to map)' }

  const values = parseValueFields(raw)
  if ('error' in values) return values

  // A rule that does not parse costs the rule, never the layer: see
  // `missingWarningOf`, which says so once per entry.
  const read = readMissingBlock(raw.missing)
  const missing = 'error' in read ? undefined : read.missing

  return {
    block: {
      ...common,
      geometry: 'county',
      geoKey: raw.geoKey.trim(),
      valueKey: raw.valueKey.trim(),
      ...values,
      ...(missing ? { missing } : {}),
    },
  }
}

/** What is wrong with an entry's `missing` rules, or ''. Each is dropped on
 *  its own and the layer reads plainly. */
function missingWarningOf(meta: Record<string, unknown>, geometry: LayerGeometry): string {
  const layer = isPlainObject(meta.layer) ? meta.layer : {}
  const measures = Array.isArray(meta.measures) ? meta.measures.filter(isPlainObject) : []
  const said = [layer, ...measures].filter(block => block.missing !== undefined && block.missing !== null)
  if (!said.length) return ''
  if (geometry !== 'county') return `a ${geometry} layer has no counties to read, so its missing block is ignored`
  for (const block of said) {
    const read = readMissingBlock(block.missing)
    if ('error' in read) return `${read.error} (on ${String(block.valueKey ?? 'the layer')}), so that rule is ignored`
  }
  const absentIsZero = said.some(block => (block.missing as { absent?: unknown }).absent === 'zero')
  if (absentIsZero && !hasStatedCoverage(meta)) {
    return 'an absent county counts as 0 but the manifest states no coverage, so that means every county the map draws'
  }
  return ''
}

/** A block's rule with the dataset's stated coverage resolved onto it: how far
 *  "a county not in the file is 0" reaches. */
function resolvedMissing(rule: MissingValues | undefined, meta: Record<string, unknown>): MissingValues | undefined {
  if (rule?.absent !== 'zero') return rule
  const within = statedGround(meta)
  return within ? { ...rule, within } : rule
}

/**
 * The rule for one layer slug of an entry: its primary layer (`<slug>`) or one
 * of its measures (`<slug>~<column>`). Undefined for a layer that declares
 * none, and for a roll-up or a set's index, which never do.
 */
export function missingRuleOf(meta: unknown, slug: string): MissingValues | undefined {
  if (!isPlainObject(meta)) return undefined
  const split = splitDerivedLayerSlug(slug)
  if (split) {
    const found = parseMeasures(meta)
    if ('error' in found) return undefined
    const block = found.measures.find(m => m.valueKey === split.column)
    return block?.geometry === 'county' ? resolvedMissing(block.missing, meta) : undefined
  }
  const parsed = parseLayerBlock(meta)
  if ('error' in parsed || parsed.block.geometry !== 'county') return undefined
  return resolvedMissing(parsed.block.missing, meta)
}

/**
 * 5-digit county FIPS from the common spellings: 1001 → 01001,
 * 0500000US01001 → 01001, 47157.0 → 47157.
 *
 * The function now lives in `pointRollup.ts`, which is the module that may not
 * import this one and needs the same forgiveness for a declared FIPS column
 * (RU-1). Re-exported here because every caller has always imported it from
 * this file, and where a shared geo primitive is declared is not news to them.
 */
export { normalizeGeoId }

/** Project a parsed table to `{ GEOID → number }` for the choropleth.
 *
 *  The values are the file's own; `missing` moves only the observed range,
 *  which has to be the span of what a reader will see: a 0 that is no figure
 *  is not the bottom of the scale, and a county that counts as 0 is. */
export function projectCountyValues(
  ds: ParsedDataset,
  block: CountyLayerBlock,
  missing: MissingValues | undefined = block.missing,
): { values: Record<string, number>; count: number; skipped: number; range: { min: number; max: number } | null } {
  const names = new Set(ds.columns.map(c => c.name))
  for (const key of [block.geoKey, block.valueKey]) {
    if (!names.has(key)) throw new TabularError(415, `layer column "${key}" is not in the file (columns: ${[...names].join(', ')})`)
  }
  const values: Record<string, number> = {}
  let skipped = 0
  for (const row of ds.rows) {
    const geoId = normalizeGeoId(row[block.geoKey] ?? '')
    const value = toNumber(row[block.valueKey] ?? '')
    if (geoId === null || value === null) {
      skipped++
      continue
    }
    values[geoId] = value
  }
  const count = Object.keys(values).length
  if (count > LAYER_MAX_VALUES) {
    throw new TabularError(413, `layer has ${count.toLocaleString()} values — over the ${LAYER_MAX_VALUES.toLocaleString()} cap for a county layer`)
  }
  return { values, count, skipped, range: block.range ?? rangeOfValues(readCountyValues(values, missing)) }
}

/** Project a parsed table to a GeoJSON FeatureCollection. Properties are the
 *  label + popupFields: a payload limit (a 50-column table would bloat every
 *  feature), not a redaction — the internal rows and download routes serve
 *  the full file to the same user.
 *
 *  `keyColumn` is the dataset's declared `rows.keyColumn` (P16-24), carried
 *  onto each feature as `_key` so the client's row-matching rule (DW-2) does
 *  not depend on that column also being listed in `popupFields`. Same
 *  fail-open rule as `kbSearch`'s row key: a column the file does not have,
 *  or a blank cell, means no `_key` rather than a thrown error. */
export function projectPointFeatures(
  ds: ParsedDataset,
  block: PointLayerBlock,
  keyColumn?: string | null,
): Omit<InternalLayerPoints, 'id' | 'slug' | 'geometry'> {
  const names = new Set(ds.columns.map(c => c.name))
  for (const key of [block.latKey, block.lngKey, block.labelKey, ...block.popupFields]) {
    if (!names.has(key)) throw new TabularError(415, `layer column "${key}" is not in the file (columns: ${[...names].join(', ')})`)
  }
  const key = keyColumn && names.has(keyColumn) ? keyColumn : null
  const features: PointFeature[] = []
  let skipped = 0
  for (const row of ds.rows) {
    const coordinates = toCoordinate(row, block)
    if (coordinates === null) {
      skipped++
      continue
    }
    const properties: Record<string, string> = { _label: (row[block.labelKey] ?? '').trim() }
    for (const f of block.popupFields) properties[f] = row[f] ?? ''
    if (key) {
      const value = (row[key] ?? '').trim()
      if (value) properties._key = value
    }
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates }, properties })
    if (features.length > LAYER_MAX_FEATURES) {
      throw new TabularError(413, `layer has more than ${LAYER_MAX_FEATURES.toLocaleString()} points — over the cap for a point layer`)
    }
  }
  return {
    type: 'FeatureCollection',
    features,
    count: features.length,
    skipped,
    bbox: boundsOf(features.map(f => f.geometry.coordinates)),
  }
}

/** The `[lng, lat]` a row maps to, or null when it has none the map can draw —
 *  the one place a row becomes a point, for the payload and for the frame. */
function toCoordinate(row: Record<string, string>, block: PointLayerBlock): [number, number] | null {
  const lat = toNumber(row[block.latKey] ?? '')
  const lng = toNumber(row[block.lngKey] ?? '')
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
  return [lng, lat]
}

// --- lines (P7-3) -------------------------------------------------------------

const WKT_LINE_RE = /^\s*(MULTI)?LINESTRING\s*(?:Z|M|ZM)?\s*\((.*)\)\s*$/is

/** One `[lng, lat]` that is actually on the earth, or null. */
function toVertex(lng: unknown, lat: unknown): [number, number] | null {
  if (typeof lng !== 'number' || typeof lat !== 'number') return null
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
  return [lng, lat]
}

/** A part is drawable once two of its vertices survive. */
function toPart(coords: unknown): [number, number][] | null {
  if (!Array.isArray(coords)) return null
  const part: [number, number][] = []
  for (const vertex of coords) {
    if (!Array.isArray(vertex)) continue
    const v = toVertex(vertex[0], vertex[1])
    if (v) part.push(v)
  }
  return part.length >= 2 ? part : null
}

/**
 * The path a cell holds, as an array of parts — the one place a cell becomes
 * a line, for the payload and for the frame. Two spellings, because a path
 * reaches the library in two:
 *
 *   - compact JSON, which `parseJson` writes into `_path` from a GeoJSON file
 *     (`[[lng,lat],…]` for a LineString, nested once more for a Multi);
 *   - WKT, which is how an ArcGIS or Socrata CSV export carries geometry.
 *
 * Null for anything that is not a drawable path: a blank cell, a single
 * vertex, a point, coordinates off the earth. Callers count those as skipped
 * rather than failing the layer — one bad row must not cost the other 400.
 */
export function parseLinePath(cell: string): LinePath | null {
  const text = (cell ?? '').trim()
  if (!text) return null

  const wkt = WKT_LINE_RE.exec(text)
  if (wkt) {
    const multi = !!wkt[1]
    const body = wkt[2]
    const chunks = multi ? [...body.matchAll(/\(([^()]*)\)/g)].map(m => m[1]) : [body]
    const parts: LinePath = []
    for (const chunk of chunks) {
      const vertices = chunk
        .split(',')
        .map(pair => pair.trim().split(/\s+/).map(Number))
        .map(nums => toVertex(nums[0], nums[1]))
        .filter((v): v is [number, number] => v !== null)
      if (vertices.length >= 2) parts.push(vertices)
    }
    return parts.length > 0 ? parts : null
  }

  if (!text.startsWith('[')) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null
  // `[[lng,lat],…]` is one part; `[[[lng,lat],…],…]` is several. The nesting
  // of the first element says which, the same way GeoJSON's own types do.
  const nested = Array.isArray(parsed[0]) && Array.isArray((parsed[0] as unknown[])[0])
  const parts = (nested ? (parsed as unknown[]) : [parsed]).map(toPart).filter((p): p is [number, number][] => p !== null)
  return parts.length > 0 ? parts : null
}

/**
 * Every feature of a point or line layer as a label plus bare geometry, with
 * **no payload cap** (P7-5).
 *
 * `projectPointFeatures` and `projectLineFeatures` build what the API SHIPS,
 * so they wrap each feature in GeoJSON, apply the popup allowlist, and refuse
 * past `LAYER_MAX_FEATURES` / `LAYER_MAX_VERTICES`. Those caps are about the
 * size of a response. The local proximity pass sends no response — it reads a
 * pulled tree and writes a manifest — so it reads the geometry through this
 * instead, and a two-million-vertex layer is a long afternoon rather than a
 * refusal. That is the whole reason tier 1 exists (spec §F.4b).
 *
 * The ON-DEMAND tier deliberately does NOT use this: it goes through the
 * capped projection, so a layer too big to ship is refused there by name
 * rather than quietly measured. The two tiers can therefore never disagree
 * about a number — one of them declines instead.
 */
export function featureGeometryOf(
  ds: ParsedDataset,
  block: PointLayerBlock | LineLayerBlock,
): { label: string; lat?: number; lng?: number; path?: LinePath }[] {
  const names = new Set(ds.columns.map(c => c.name))
  const needed = block.geometry === 'line' ? [block.pathKey, block.labelKey] : [block.latKey, block.lngKey, block.labelKey]
  for (const key of needed) {
    if (!names.has(key)) {
      throw new TabularError(415, `layer column "${key}" is not in the file (columns: ${[...names].join(', ')})`)
    }
  }
  const out: { label: string; lat?: number; lng?: number; path?: LinePath }[] = []
  ds.rows.forEach((row, i) => {
    const label = (row[block.labelKey] ?? '').trim() || `Feature ${i + 1}`
    if (block.geometry === 'line') {
      const path = parseLinePath(row[block.pathKey] ?? '')
      if (path) out.push({ label, path })
      return
    }
    const coordinate = toCoordinate(row, block)
    if (coordinate) out.push({ label, lng: coordinate[0], lat: coordinate[1] })
  })
  return out
}

/** Project a parsed table to a GeoJSON FeatureCollection of lines. The same
 *  property allowlist the point projection applies — label + popupFields and
 *  nothing else — plus the same `_key` from `rows.keyColumn` (see
 *  `projectPointFeatures`), and the same reason for all of it. */
export function projectLineFeatures(
  ds: ParsedDataset,
  block: LineLayerBlock,
  keyColumn?: string | null,
): Omit<InternalLayerLines, 'id' | 'slug' | 'geometry'> {
  const names = new Set(ds.columns.map(c => c.name))
  for (const key of [block.pathKey, block.labelKey, ...block.popupFields]) {
    if (!names.has(key)) throw new TabularError(415, `layer column "${key}" is not in the file (columns: ${[...names].join(', ')})`)
  }
  const key = keyColumn && names.has(keyColumn) ? keyColumn : null
  const features: LineFeature[] = []
  const vertices: [number, number][] = []
  let skipped = 0
  for (const row of ds.rows) {
    const parts = parseLinePath(row[block.pathKey] ?? '')
    if (parts === null) {
      skipped++
      continue
    }
    // Pushed one at a time, never spread: a single dense transmission line
    // is hundreds of thousands of vertices, and `push(...part)` passes every
    // one as an argument — which overflows the call stack long before the cap
    // below could refuse the layer.
    for (const part of parts) for (const vertex of part) vertices.push(vertex)
    if (vertices.length > LAYER_MAX_VERTICES) {
      throw new TabularError(
        413,
        `layer has more than ${LAYER_MAX_VERTICES.toLocaleString()} vertices — over the cap for a line layer`,
      )
    }
    const properties: Record<string, string> = { _label: (row[block.labelKey] ?? '').trim() }
    for (const f of block.popupFields) properties[f] = row[f] ?? ''
    if (key) {
      const value = (row[key] ?? '').trim()
      if (value) properties._key = value
    }
    // One part is a LineString and several are a MultiLineString, so the
    // payload says what it is rather than wrapping every line in a Multi.
    const geometry: LineFeature['geometry'] =
      parts.length === 1 ? { type: 'LineString', coordinates: parts[0] } : { type: 'MultiLineString', coordinates: parts }
    features.push({ type: 'Feature', geometry, properties })
    if (features.length > LAYER_MAX_FEATURES) {
      throw new TabularError(413, `layer has more than ${LAYER_MAX_FEATURES.toLocaleString()} lines — over the cap for a line layer`)
    }
  }
  return { type: 'FeatureCollection', features, count: features.length, skipped, bbox: boundsOf(vertices) }
}

// --- states (P7-9) ------------------------------------------------------------

/**
 * Project a parsed table to one unlocated feature per state.
 *
 * Three ways a row does not become a state, all counted as `skipped` rather
 * than failing the layer — one bad row must not cost the other fifty:
 *
 * - **the cell names no state.** `stateFipsFor` reads a postal code, a name
 *   or a FIPS and returns '' for anything else; it never guesses, because a
 *   wrong state's permitting rules are worse than no state's. A 5-digit county
 *   GEOID lands here, deliberately: a state layer pointed at a county column
 *   is a block to fix, not a file to reinterpret.
 * - **the state already has a row.** One state, one polygon — a second row
 *   has nowhere to draw, and silently overwriting the first would make which
 *   row you read depend on file order.
 * - **nothing to say.** A row with no label, no popup value and no prose is a
 *   blank wash over a state with an empty popup under it.
 *
 * The features come out ordered by state name, which is how the entity rail
 * lists them. File order is the point and line rule because their order is
 * the author's; fifty states have one obvious order and it is not the CSV's.
 */
export function projectStateRows(
  ds: ParsedDataset,
  block: StateLayerBlock,
  keyColumn?: string | null,
): Omit<InternalLayerStates, 'id' | 'slug' | 'geometry'> {
  const names = new Set(ds.columns.map(c => c.name))
  const needed = [block.stateKey, ...(block.labelKey ? [block.labelKey] : []), ...block.popupFields, ...block.detailFields]
  for (const key of needed) {
    if (!names.has(key)) throw new TabularError(415, `layer column "${key}" is not in the file (columns: ${[...names].join(', ')})`)
  }
  // Same `_key` from `rows.keyColumn` as the point/line projections — see
  // `projectPointFeatures` — fail-open when the column is not in this file.
  const rowKey = keyColumn && names.has(keyColumn) ? keyColumn : null
  const byFips = new Map<string, StateFeature>()
  let skipped = 0
  let chars = 0
  for (const row of ds.rows) {
    const fips = stateFipsFor(row[block.stateKey] ?? '')
    if (!fips || byFips.has(fips)) {
      skipped++
      continue
    }
    const properties: Record<string, string> = {
      _state: fips,
      _label: (block.labelKey ? row[block.labelKey] ?? '' : '').trim() || stateNameForCode(stateCodeForFips(fips)),
    }
    if (rowKey) {
      const value = (row[rowKey] ?? '').trim()
      if (value) properties._key = value
    }
    let said = false
    for (const field of [...block.popupFields, ...block.detailFields]) {
      const value = (row[field] ?? '').trim()
      properties[field] = value
      if (value) said = true
      chars += value.length
    }
    if (!said && !block.labelKey) {
      // Nothing but the state's own name, which the map already knows.
      skipped++
      continue
    }
    if (chars > LAYER_MAX_POPUP_CHARS) {
      throw new TabularError(
        413,
        `layer has more than ${LAYER_MAX_POPUP_CHARS.toLocaleString()} characters of popup text — over the cap for a state layer`,
      )
    }
    byFips.set(fips, { type: 'Feature', geometry: null, properties })
  }
  const features = [...byFips.values()].sort((a, b) => a.properties._label.localeCompare(b.properties._label))
  return { type: 'FeatureCollection', features, count: features.length, skipped, bbox: null }
}

/**
 * Project a parsed table to `{ state FIPS → number }` for a shaded state map
 * (Nick, 2026-12-08).
 *
 * `projectCountyValues`' rules, over `stateFipsFor` instead of
 * `normalizeGeoId`, plus the one rule only a state layer has:
 *
 * - **the cell must name a state.** Postal code, name or FIPS, never a guess
 *   — `projectStateRows`' reason verbatim, and a 5-digit county GEOID lands
 *   here as "no state" on purpose.
 * - **one state, one number.** A second row for a state is skipped rather
 *   than overwriting the first, so which row you read cannot depend on file
 *   order. The popup projection makes exactly the same promise.
 * - **blank is not zero.** `toNumber` returns null for an empty cell and the
 *   row is skipped, so a state with no figure is unshaded rather than shaded
 *   as the bottom of the scale. §5 of DATA-AND-DEPLOY is explicit about this,
 *   and the first state dataset leans on it: AEI leaves
 *   `projected_extra_homes_per_year` blank, never 0, where a state's enacted
 *   bills carry no projection.
 *
 * The range is the declared one when the block pins one, and otherwise the
 * observed spread — the county rule, so the two cannot disagree.
 */
export function projectStateValues(
  ds: ParsedDataset,
  block: ValuedStateLayerBlock,
): { values: Record<string, number>; count: number; skipped: number; range: { min: number; max: number } | null } {
  const names = new Set(ds.columns.map(c => c.name))
  for (const key of [block.stateKey, block.valueKey]) {
    if (!names.has(key)) throw new TabularError(415, `layer column "${key}" is not in the file (columns: ${[...names].join(', ')})`)
  }
  const values: Record<string, number> = {}
  let skipped = 0
  for (const row of ds.rows) {
    const fips = stateFipsFor(row[block.stateKey] ?? '')
    const value = toNumber(row[block.valueKey] ?? '')
    if (!fips || value === null || Object.prototype.hasOwnProperty.call(values, fips)) {
      skipped++
      continue
    }
    values[fips] = value
  }
  const count = Object.keys(values).length
  let min = Infinity
  let max = -Infinity
  for (const v of Object.values(values)) {
    if (v < min) min = v
    if (v > max) max = v
  }
  // A single state, or fifty identical ones, is a span of zero — which would
  // divide by zero in the ramp. One unit wide instead, as the county
  // projection has always done.
  const computed = count > 0 && min < max ? { min, max } : count > 0 ? { min, max: min + 1 } : null
  return { values, count, skipped, range: block.range ?? computed }
}

/**
 * A shaded state layer's whole payload: the numbers that shade it, and the
 * rows its popup is built from (2026-12-08).
 *
 * Nick asked for both — *"we should also definitely be able to do shaded state
 * maps"* did not ask to give up the popup, and a shaded block went on
 * declaring `popupFields`/`detailFields`, having them validated, and
 * publishing them in the manifest while the route served nothing that could
 * fill them. Two projections over one parsed file, neither changed: the shade
 * is `projectStateValues`' business and the popup is `projectStateRows`'.
 *
 * **`count` and `skipped` stay about the NUMBERS.** They are the only things
 * a reader of a choropleth counts, and a second pair of row counts in the same
 * envelope would be two numbers called the same word. A state whose figure is
 * blank is therefore in `skipped` AND in `features`: it is unshaded, and it
 * still has a popup to open.
 *
 * **Rows only when the block names popup columns**, rather than always. The
 * two field lists ARE the popup, so an empty pair means there is nothing to
 * open: `projectStateRows` already skips every row of such a block (a feature
 * whose only property is the state's own name, which the map knows), so
 * "always" would ship fifty `{_state,_label}` stubs for a layer with no popup
 * — a second copy of the canonical state table, on every county-equivalent
 * payload. Name either list and every row ships, blank figures included.
 *
 * A popup column the file lacks therefore 415s a shaded layer exactly as it
 * 415s a popup-only one. That is deliberate: the manifest published the
 * column's name, so the layer has to be able to serve it, and a shade that
 * quietly came back with no popup would hide the one thing to fix.
 */
export function stateValuesPayload(
  ds: ParsedDataset,
  block: ValuedStateLayerBlock,
  keyColumn?: string | null,
): Omit<InternalLayerStateValues, 'id' | 'slug' | 'geometry'> {
  const { values, count, skipped, range } = projectStateValues(ds, block)
  const popups = block.popupFields.length > 0 || block.detailFields.length > 0
  const features = popups ? projectStateRows(ds, block, keyColumn).features : []
  return { values, count, skipped, range, features }
}

/** The extent of a line layer's rows, without building the payload — the
 *  point layer's P5-77 rule, so "Show on map" opens on the corridor. */
export function lineLayerBounds(ds: ParsedDataset, block: LineLayerBlock): LayerBounds | null {
  const vertices: [number, number][] = []
  for (const row of ds.rows) {
    const parts = parseLinePath(row[block.pathKey] ?? '')
    if (!parts) continue
    for (const part of parts) for (const vertex of part) vertices.push(vertex)
  }
  return boundsOf(vertices)
}

/** Bounding box over `[lng, lat]` pairs, or null when there are none. The one
 *  place the extent arithmetic lives. */
/** The lower 48, with a little sea room: what a layer is framed on when it
 *  has anything there. West of -125 is open Pacific, east of -66.9 is open
 *  Atlantic, south of 24.3 is the Florida Keys' sea, north of 49.5 is Canada. */
export const CONUS: readonly [number, number, number, number] = [-125, 24.3, -66.9, 49.5]

export function boundsOf(coordinates: readonly [number, number][]): LayerBounds | null {
  if (coordinates.length === 0) return null
  // A frame is for FINDING the layer, and the map is a map of the
  // continental United States (Nick, 2026-12-09: "we only want to display
  // continental usa, really, maybe plus alaska and hawaii, but mostly
  // continental"). So a layer with anything in the lower 48 is framed on
  // that part alone: Alaska, Hawaii, Puerto Rico, Guam and American Samoa
  // are still drawn, just not in the frame — a box from -177° to +152°
  // handed to fitBounds is the whole planet centred on the Atlantic, and one
  // from Hawaii to Maine is most of the Pacific. A layer with nothing in the
  // lower 48 (a Hawaii study, say) keeps its own extent. Same rule as the
  // client, so a manifest bbox and a computed one agree.
  const inConus = coordinates.filter(([lng, lat]) => lng >= CONUS[0] && lng <= CONUS[2] && lat >= CONUS[1] && lat <= CONUS[3])
  const pts = inConus.length > 0 ? inConus : coordinates
  let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity
  for (const [lng, lat] of pts) {
    minLng = Math.min(minLng, lng); maxLng = Math.max(maxLng, lng)
    minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat)
  }
  return [minLng, minLat, maxLng, maxLat]
}

/** The extent of a point layer's rows, without building the payload (P5-77):
 *  the manifest needs the frame, not the features. A block that names columns
 *  the file lacks yields null — a layer with no frame, not an error. */
export function pointLayerBounds(ds: ParsedDataset, block: PointLayerBlock): LayerBounds | null {
  const coordinates: [number, number][] = []
  for (const row of ds.rows) {
    const coordinate = toCoordinate(row, block)
    if (coordinate) coordinates.push(coordinate)
  }
  return boundsOf(coordinates)
}

const warned = new Set<string>()

/** Remembered point-layer frames, keyed by slug. The version is everything
 *  the extent depends on — the entry's revision and the block's coordinate
 *  columns — so a re-pushed file or an edited block recomputes it. */
const boundsCache = new Map<string, { version: string; bounds: LayerBounds | null }>()
const boundsWarned = new Set<string>()

/** Drop every remembered frame. Tests use it; so would an operator who wants
 *  the next manifest to re-read the files. */
export function clearInternalLayerBounds(): void {
  boundsCache.clear()
  boundsWarned.clear()
}

/**
 * A county layer's values with **no cap** — the local pass's reader (P7-8).
 *
 * The county counterpart of `featureGeometryOf`, and there for the same
 * reason: `LAYER_MAX_VALUES` bounds what the API *ships* over a wire, and the
 * batch tier ships nothing. So a county layer too big to send is still one the
 * local index pass can read, and the two tiers can never disagree about a
 * number — one of them declines instead (§F.4b).
 *
 * The range is deliberately not returned. An index normalises against the
 * values' own min and max, which `composite.ts` computes, and a second answer
 * to the same question is a second answer that can drift.
 */
export function countyValuesOf(ds: ParsedDataset, block: CountyLayerBlock): Record<string, number> {
  const names = new Set(ds.columns.map(c => c.name))
  for (const key of [block.geoKey, block.valueKey]) {
    if (!names.has(key)) {
      throw new TabularError(415, `layer column "${key}" is not in the file (columns: ${[...names].join(', ')})`)
    }
  }
  const values: Record<string, number> = {}
  for (const row of ds.rows) {
    const geoId = normalizeGeoId(row[block.geoKey] ?? '')
    const value = toNumber(row[block.valueKey] ?? '')
    if (geoId === null || value === null) continue
    values[geoId] = value
  }
  return values
}

/**
 * The frame a feature layer opens on (P5-77, and lines in P7-3). The manifest
 * is otherwise built from the catalog index alone, but a layer's extent lives
 * in its rows, so the file is read once per revision and only the four
 * numbers are kept here (the parse itself belongs to the tabular cache). A
 * layer whose file will not read still belongs on the map — it just opens on
 * the national view.
 */
async function boundsForFeatureLayer(
  slug: string,
  version: string,
  block: PointLayerBlock | LineLayerBlock,
): Promise<LayerBounds | null> {
  const hit = boundsCache.get(slug)
  if (hit && hit.version === version) return hit.bounds
  try {
    const { parsed } = await readDataset(slug, block.file)
    const bounds = block.geometry === 'line' ? lineLayerBounds(parsed, block) : pointLayerBounds(parsed, block)
    boundsCache.set(slug, { version, bounds })
    boundsWarned.delete(slug)
    return bounds
  } catch (err) {
    if (!boundsWarned.has(slug)) {
      boundsWarned.add(slug)
      console.warn(`[layers] "${slug}" opens on the national view — its file did not read: ${(err as any)?.message || err}`)
    }
    return null
  }
}

/**
 * What a manifest entry publishes about a layer's NUMBERS.
 *
 * The block's own four fields plus its value column when the layer shades —
 * a county layer, or a state layer that named a `valueKey` (Nick,
 * 2026-12-08) — and otherwise the defaults every geometry without numbers has
 * carried since P5-24: a point, a line and the popup-only state layer P7-9
 * shipped all published `count` / `higher_better` / no range before this and
 * still do.
 */
function valueFieldsOf(block: LayerBlock): LayerValueFields & { valueKey: string | null } {
  if (block.geometry === 'county' || isValuedStateBlock(block)) {
    const { valueKey, dataType, unit, direction, range } = block
    return { valueKey, dataType, unit, direction, range }
  }
  return { valueKey: null, dataType: 'count', unit: '', direction: 'higher_better', range: null }
}

/**
 * Does the map SHADE this entry, or draw it?
 *
 * The one place the question is answered server-side, so a saved view, the
 * chat prompt and the manifest cannot disagree about which list a layer
 * belongs in. `county` has always been the shaded half; a state layer joined
 * it the day it declared a `valueKey` (Nick, 2026-12-08).
 */
export function isShadedLayerEntry(entry: Pick<InternalLayerManifestEntry, 'geometry' | 'valueKey'>): boolean {
  return entry.geometry === 'county' || (entry.geometry === 'state' && !!entry.valueKey)
}

// --- Roll-up measures, published (RU-2) --------------------------------------

/**
 * What a roll-up's numbers are read against: which counties may read 0, and
 * the denominators.
 *
 * The coverage is the DATASET's (`meta.coverage`, written at reindex by
 * `deriveCoverage`), not the layer block's, because coverage is a fact about
 * the data and the layer is a view of it. `asCoverage` re-reads it the way
 * every other consumer does, so a hand-edited manifest is normalised here too.
 */
interface RollupContext {
  covered: string[] | null
  populations: Map<string, number> | null
}

async function rollupContextOf(meta: Record<string, unknown>): Promise<RollupContext> {
  const coverage: Coverage | null = isPlainObject(meta.coverage) ? asCoverage(meta.coverage) : null
  const covered = coveredCounties(coverage, await countyUniverse())
  return { covered, populations: await countyPopulations() }
}

/**
 * The measures a point or line layer publishes from its cached roll-up.
 *
 * An ordinary county entry each — same `geometry`, same four value fields,
 * same payload on `/api/layers/internal/<slug>~count` — so the Layers list
 * nests them under the point layer exactly as a county table's measures nest
 * under it, and `county_values`, `build_index` and the chat prompt need no new
 * vocabulary to use one. The only two fields that say what they are:
 * `parent`, which is the point layer's own id, and `origin: 'rollup'`.
 *
 * **Published only when the numbers exist.** A measure whose values come back
 * empty — no cache written yet, a `sum` column the file does not carry, a
 * per_10k with no population for any county in range — is left off the
 * manifest rather than listed as a layer that draws nothing. P6-23's rule:
 * the manifest is the discovery surface, so what is on it has to be real.
 */
function rollupEntriesOf(
  entry: InternalLayerManifestEntry,
  geometry: 'point' | 'line',
  title: string,
  doc: RollupDoc,
  config: RollupConfig,
  context: RollupContext,
): InternalLayerManifestEntry[] {
  const noun = rollupNoun(title || entry.name, config.noun)
  const measures: RollupMeasure[] = [{ kind: 'count' }]
  // A line's "count" is how many pass through; a rate per resident of
  // something measured in miles is not a number anybody wants (RU-8 has the
  // miles), so per_10k is the point layers' alone.
  if (geometry === 'point') measures.push({ kind: 'per_10k' })
  for (const column of Object.keys(doc.sums ?? {})) measures.push({ kind: 'sum', column })

  const out: InternalLayerManifestEntry[] = []
  for (const measure of measures) {
    const { values, range } = rollupValues(doc, measure, context)
    if (!Object.keys(values).length) continue
    const slug = derivedLayerSlug(entry.slug, rollupMeasureKey(measure))
    out.push({
      ...entry,
      id: `${INTERNAL_LAYER_ID_PREFIX}${slug}`,
      slug,
      geometry: 'county',
      name: rollupMeasureName(measure, noun),
      // The measure's own id, so `<slug>~<valueKey>` holds for a roll-up the
      // way it holds for a declared measure and a composite column.
      valueKey: rollupMeasureKey(measure),
      // A rate prints as a bare number to one decimal (`index`); a count and
      // a sum are quantities, which is the ramp the client draws on a log
      // scale for `count`.
      dataType: measure.kind === 'per_10k' ? 'index' : 'count',
      unit: rollupMeasureUnit(measure, noun),
      direction: config.direction ?? 'higher_better',
      range,
      description: rollupMeasureDescription(measure, noun, {
        geometry,
        countyKey: doc.countyKey || POLYGON_KEY,
        coverageDeclared: context.covered !== null,
        unplaced: measure.kind === 'count' ? doc.unplaced : 0,
      }),
      color: null,
      popupFields: [],
      detailFields: [],
      width: null,
      // A county entry carries no frame: the client joins these numbers to
      // the polygons it already holds.
      bbox: null,
      parent: entry.id,
      origin: 'rollup',
      // Explicitly none (see `InternalLayerManifestEntry.missing`).
      missing: undefined,
    })
  }
  return out
}

/** Published datasets with a valid layer block, from the catalog index (plus
 *  one cached file read per point or line layer, for its frame). */
export async function listInternalLayers(): Promise<InternalLayerManifestEntry[]> {
  const result = await libraryQuery(
    `SELECT slug, title, kind, status, category, tags, meta, bytes, updated_at FROM library_catalog WHERE status = 'published' ORDER BY title ASC`,
  )
  const layers: InternalLayerManifestEntry[] = []
  const framing: Promise<void>[] = []
  /** RU-2's county measures, collected while the cache reads land and folded
   *  in behind their parents once they all have. */
  const rollups: InternalLayerManifestEntry[] = []
  for (const row of result.rows as {
    slug: string
    title: string
    kind: string
    category: string
    tags: string[]
    meta: Record<string, unknown>
    bytes: unknown
    updated_at: unknown
  }[]) {
    const meta = isPlainObject(row.meta) ? row.meta : {}
    const stamp =
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : typeof row.updated_at === 'string'
          ? row.updated_at
          : null
    // P7-8: a working set's composite columns are layers too, out of the same
    // one query — a set IS a catalog row, so this costs no extra round trip.
    if (row.kind === WORKING_SET_KIND) {
      layers.push(...derivedLayersOf(row.slug, meta, stamp))
      continue
    }
    if (meta.layer === undefined) continue
    const parsed = parseLayerBlock(meta)
    if ('error' in parsed) {
      if (!warned.has(row.slug)) {
        warned.add(row.slug)
        console.warn(`[layers] "${row.slug}" has an invalid layer block and is skipped: ${parsed.error}`)
      }
      continue
    }
    warned.delete(row.slug)
    const b = parsed.block
    const missingWarning = missingWarningOf(meta, b.geometry)
    if (missingWarning && !warned.has(`missing:${row.slug}`)) {
      warned.add(`missing:${row.slug}`)
      console.warn(`[layers] "${row.slug}": ${missingWarning}`)
    }
    const missing = missingRuleOf(meta, row.slug)
    // P6-1: from the DATASET's manifest, not from the layer block's `source`
    // line — the block says where the numbers came from in prose, the
    // manifest says who published them in a word.
    const organization = organizationForMeta(meta)
    const entry: InternalLayerManifestEntry = {
      id: `${INTERNAL_LAYER_ID_PREFIX}${row.slug}`,
      slug: row.slug,
      geometry: b.geometry,
      name: b.name,
      ...valueFieldsOf(b),
      description: b.description,
      source: b.source,
      organization,
      organizationLabel: organization ? organizationLabel(organization) : '',
      year: b.year,
      dates: datesFromManifest({ kind: row.kind, meta, slug: row.slug }),
      file: b.file ?? null,
      color: b.geometry === 'county' ? null : b.color,
      popupFields: b.geometry === 'county' ? [] : b.popupFields,
      detailFields: b.geometry === 'state' ? b.detailFields : [],
      width: b.geometry === 'line' ? b.width : null,
      bbox: null,
      updatedAt: stamp,
      // DP-C1: the finder's own rule (`topicFor`) over the SAME catalog row —
      // the dataset's `category` when that is a topic, else the first of its
      // `tags` that is one. A measure and a roll-up of this entry inherit it
      // below by spreading `...entry` and never overriding this field.
      topic: topicFor(row.category, row.tags),
      ...(missing ? { missing } : {}),
    }
    layers.push(entry)

    // P9-0: the file's other measures, each its own layer of the primary
    // block's geometry — county, or a shaded state (Nick, 2026-12-08). Same
    // id shape as a set's derived column (`<slug>~<column>`) because it is
    // the same idea — a value that lives inside something else — and the
    // client needs no new code to draw one.
    const extra = parseMeasures(meta)
    if ('error' in extra) {
      if (!warned.has(row.slug)) {
        warned.add(row.slug)
        console.warn(`[layers] "${row.slug}" has invalid measures and they are skipped: ${extra.error}`)
      }
    } else {
      for (const m of extra.measures) {
        const id = derivedLayerSlug(row.slug, m.valueKey)
        const own = m.geometry === 'county' ? resolvedMissing(m.missing, meta) : undefined
        layers.push({
          ...entry,
          id: `${INTERNAL_LAYER_ID_PREFIX}${id}`,
          slug: id,
          name: m.name,
          description: m.description,
          valueKey: m.valueKey,
          dataType: m.dataType,
          unit: m.unit,
          direction: m.direction,
          range: m.range,
          color: null,
          // A measure is a number, never a popup: a shaded state layer's own
          // entry keeps its `popupFields`, and its measures carry none.
          popupFields: [],
          detailFields: [],
          width: null,
          // DW-1: this measure's dataset, by the primary entry's own id — the
          // pane groups its library list on exactly this, rather than
          // parsing `~` out of the id a second time on the client.
          parent: entry.id,
          origin: 'dataset',
          // Its own or none: `...entry` above would hand it the dataset's.
          missing: own,
        })
      }
    }
    if (b.geometry === 'point' || b.geometry === 'line') {
      // The version is everything the extent depends on — the entry's
      // revision and the block's geometry columns — so a re-pushed file or an
      // edited block recomputes it.
      const geometryKeys = b.geometry === 'line' ? b.pathKey : `${b.latKey}|${b.lngKey}`
      const version = `${entry.updatedAt ?? ''}|${String(row.bytes ?? '')}|${b.file ?? ''}|${geometryKeys}`
      framing.push(boundsForFeatureLayer(row.slug, version, b).then(bounds => {
        entry.bbox = bounds
      }))
      // RU-2: and its county measures, off the cache computed at reindex.
      // Pushed in the same pass as the frame, and read the same way: a small
      // object per feature layer, from the mirror, in parallel with the rest.
      const geometry = b.geometry
      framing.push(
        (async () => {
          const doc = await readRollupDoc(row.slug)
          if (!doc) return
          const context = await rollupContextOf(meta)
          rollups.push(...rollupEntriesOf(entry, geometry, row.title, doc, rollupConfigOf(meta, row.slug), context))
        })().catch(err => {
          console.warn(`[rollups] "${row.slug}" publishes no county measures: ${(err as Error)?.message || err}`)
        }),
      )
    }
  }
  // The frames in parallel: a manifest with three feature layers is one round
  // of (usually cached) reads, not three.
  await Promise.all(framing)
  if (!rollups.length) return layers
  // Each roll-up back behind the layer it belongs to, rather than in whichever
  // order the cache reads finished: a measure sits directly under its parent
  // in this list, and sorting by slug inside a group puts them in the one
  // order they have anywhere (count, per_10k, then the sums).
  const byParent = new Map<string, InternalLayerManifestEntry[]>()
  for (const rollup of rollups.sort((a, b) => a.slug.localeCompare(b.slug))) {
    const group = byParent.get(rollup.parent ?? '')
    if (group) group.push(rollup)
    else byParent.set(rollup.parent ?? '', [rollup])
  }
  return layers.flatMap(layer => {
    const group = byParent.get(layer.id)
    return group ? [layer, ...group] : [layer]
  })
}

// --- Roll-ups: the pass, at reindex (RU-1) -----------------------------------

/**
 * Every feature of a point or line layer, as the roll-up sees it.
 *
 * A generator, so the pass holds one feature at a time rather than a second
 * copy of a 15 MB pipeline file; and the one place a ROW becomes a thing with
 * a county, which is why it lives here (it reads the layer block) rather than
 * in `pointRollup.ts` (which reads nothing).
 *
 * `sumColumns` is the manifest's list verbatim, including a column the file
 * does not carry: the cache is keyed on what was ASKED for, so dropping one
 * here would make every later reindex think the config had changed and
 * recompute. A column that is not there simply contributes no numbers, and
 * the measure is then left off the manifest for having none.
 */
function* rollupFeaturesOf(
  ds: ParsedDataset,
  block: PointLayerBlock | LineLayerBlock,
  config: RollupConfig,
): Generator<RollupFeature> {
  const names = new Set(ds.columns.map(c => c.name))
  if (config.countyKey && !names.has(config.countyKey)) {
    throw new TabularError(
      415,
      `layer.rollup.countyKey "${config.countyKey}" is not in the file (columns: ${[...names].join(', ')})`,
    )
  }
  const sumColumns = config.sum
  const missing = sumColumns.filter(c => !names.has(c))
  if (missing.length) {
    console.warn(`[rollups] ${ds.file}: layer.rollup.sum names ${missing.join(', ')}, which the file does not have`)
  }
  for (const row of ds.rows) {
    const values = sumColumns.map(column => (names.has(column) ? toNumber(row[column] ?? '') : null))
    const geoid = config.countyKey ? normalizeGeoId(row[config.countyKey] ?? '') : null
    if (config.countyKey) {
      yield { geoid, coordinates: [], values }
      continue
    }
    if (block.geometry === 'line') {
      const path = parseLinePath(row[block.pathKey] ?? '')
      yield { geoid: null, coordinates: path ? path.flat() : [], values }
      continue
    }
    const coordinate = toCoordinate(row, block)
    yield { geoid: null, coordinates: coordinate ? [coordinate] : [], values }
  }
}

export interface RollupRefreshResult {
  /** Point and line layers considered. */
  layers: number
  /** How many had to be counted again — the rest matched their cached hash. */
  recomputed: number
  /** How many could not be rolled up at all, each with a logged reason. */
  failed: number
}

/**
 * Recompute every point and line layer's county roll-up whose file has
 * changed (RU-1).
 *
 * Called by the reindex, which is the one moment the files are the truth, and
 * awaited there rather than detached: a roll-up that is still being written
 * when the CLI closes the bucket is a roll-up nobody has. It is also the only
 * expensive thing in this module, and the hash is what keeps it from being
 * expensive twice — an unchanged file costs one read and one sha256, and the
 * rows are never even parsed (see `refreshRollup`'s thunk).
 *
 * The file is read `fresh`, like every manifest read in the walk: a reindex
 * exists to rebuild from the files as they NOW are, and the mirror is a cache
 * of whole objects by key that has no idea a push replaced one. That is a
 * download per feature layer per reindex (tens of megabytes across the
 * pipelines), which is the price of the hash being an honest answer — and it
 * is the hash, not the read, that saves the expensive half.
 */
export async function refreshInternalRollups(): Promise<RollupRefreshResult> {
  const result: RollupRefreshResult = { layers: 0, recomputed: 0, failed: 0 }
  if (!isBucketEnabled()) return result
  const rows = await libraryQuery(
    `SELECT slug, meta, files FROM library_catalog
     WHERE status = 'published' AND kind <> $1 ORDER BY slug ASC`,
    [WORKING_SET_KIND],
  )
  for (const row of rows.rows as { slug: string; meta: Record<string, unknown>; files: { key: string; size: number }[] }[]) {
    const meta = isPlainObject(row.meta) ? row.meta : {}
    if (meta.layer === undefined) continue
    const parsed = parseLayerBlock(meta)
    if ('error' in parsed) continue
    const block = parsed.block
    if (block.geometry !== 'point' && block.geometry !== 'line') continue
    result.layers++
    const config = rollupConfigOf(meta, row.slug)
    try {
      const { chosen } = pickTabularFile(row.files ?? [], block.file)
      if (!chosen) throw new Error('the entry has no tabular file to count')
      if (chosen.size > TABULAR_MAX_BYTES) {
        throw new Error(`${chosen.name} is over the ${TABULAR_MAX_BYTES} byte read limit`)
      }
      const bytes = await getFile(chosen.key, { fresh: true })
      const { recomputed } = await refreshRollup(row.slug, {
        bytes,
        countyKey: config.countyKey,
        sumColumns: config.sum,
        features: () => rollupFeaturesOf(parseTabular(bytes, chosen.key), block, config),
      })
      if (recomputed) result.recomputed++
    } catch (err) {
      result.failed++
      console.warn(`[rollups] "${row.slug}" was not rolled up into counties: ${(err as Error)?.message || err}`)
    }
  }
  // The rings are tens of megabytes and the API process only ever wants the
  // list of GEOIDs after this; `countyUniverse` keeps that.
  releaseCountyIndex()
  return result
}

/**
 * RU-2: a point or line layer's county measure, straight out of the cache.
 *
 * Returns null when the slug's `~<column>` is not one of the roll-up measures,
 * or when the owner is not a feature layer — in which case the caller falls
 * through to `measureValues` and the manifest's own declared measures, so the
 * two kinds of `<slug>~<column>` cannot shadow each other.
 *
 * **Computes nothing**, which is RU-1's rule: a request reads the object the
 * reindex wrote. A measure the manifest lists but whose cache has since gone
 * 404s rather than counting 8,000 points inside a request.
 */
async function rollupLayerValues(
  entry: { slug: string; status: string; meta: unknown },
  column: string,
): Promise<InternalLayerValues | null> {
  const measure = parseRollupMeasure(column)
  if (!measure) return null
  const meta = isPlainObject(entry.meta) ? entry.meta : {}
  const parsed = parseLayerBlock(meta)
  if ('error' in parsed) return null
  if (parsed.block.geometry !== 'point' && parsed.block.geometry !== 'line') return null
  if (entry.status !== 'published') throw new TabularError(404, 'not found')
  const doc = await readRollupDoc(entry.slug)
  if (!doc) throw new TabularError(404, 'not found')
  // A sum the cache was never asked to compute is not a measure that exists:
  // without this it would read as 0 in every county of the coverage, which is
  // the one thing RU-2 is about not doing.
  if (measure.kind === 'sum' && !(measure.column in (doc.sums ?? {}))) {
    throw new TabularError(404, 'not found')
  }
  const { values, range } = rollupValues(doc, measure, await rollupContextOf(meta))
  const slug = derivedLayerSlug(entry.slug, column)
  return {
    id: `${INTERNAL_LAYER_ID_PREFIX}${slug}`,
    slug,
    geometry: 'county',
    values,
    count: Object.keys(values).length,
    range,
  }
}

/** Values for one layer. Unknown, unpublished, and blockless slugs all 404
 *  identically — the manifest is the only discovery surface. */
/**
 * P9-0: one of a dataset file's other measures, read as its primary block's
 * geometry — a county layer, or a shaded state one (Nick, 2026-12-08).
 *
 * The same file and the same key column as the primary block — only the value
 * column differs — so this is the primary block's own projection over a block
 * the manifest already described. Nothing here parses a second file or
 * invents a shape.
 */
async function measureValues(
  entry: { slug: string; status: string; meta: unknown },
  column: string,
): Promise<InternalLayerValues | InternalLayerStateValues> {
  if (entry.status !== 'published') throw new TabularError(404, 'not found')
  const meta = isPlainObject(entry.meta) ? entry.meta : {}
  const found = parseMeasures(meta)
  if ('error' in found) throw new TabularError(404, 'not found')
  const block = found.measures.find(m => m.valueKey === column)
  if (!block) throw new TabularError(404, 'not found')
  const { parsed: ds } = await readDataset(entry.slug, block.file)
  // The same declared row key the primary path reads (P16-24), so a measure's
  // popup rows carry `_key` exactly as its owner's do.
  const declaredRows = parseRowSearch(meta)
  const keyColumn = 'rows' in declaredRows ? declaredRows.rows?.keyColumn ?? null : null
  const id = derivedLayerSlug(entry.slug, column)
  const ids = { id: `${INTERNAL_LAYER_ID_PREFIX}${id}`, slug: id }
  if (block.geometry === 'state') {
    // A measure inherits the primary block's `popupFields`/`detailFields`
    // along with its file and key column, so it serves the same popup over
    // the same rows — one shaded state layer's popup cannot depend on which
    // of the file's columns is being shaded.
    return { ...ids, geometry: 'state', ...stateValuesPayload(ds, block, keyColumn) }
  }
  const missing = resolvedMissing(block.missing, meta)
  const { values, count, range } = projectCountyValues(ds, block, missing)
  return { ...ids, geometry: 'county', values, count, range, ...(missing ? { missing } : {}) }
}

export async function readInternalLayerValues(
  slug: string,
): Promise<InternalLayerValues | InternalLayerStateValues | InternalLayerPoints | InternalLayerLines | InternalLayerStates> {
  // `<owner>~<column>` is a value that lives inside something else. Two kinds
  // share the shape, and the OWNER says which: a working set's derived index
  // (P7-8), or one of a dataset file's other measures (P9-0). Routing on the
  // owner's kind rather than on the separator is what lets them coexist.
  if (isDerivedLayerSlug(slug)) {
    const split = splitDerivedLayerSlug(slug)
    const owner = split ? await getCatalogEntry(split.set) : null
    if (owner && owner.kind !== WORKING_SET_KIND) {
      // RU-2: a point layer's `~count` / `~per_10k` / `~sum_<col>` is counted
      // from its features, not read from a column, so it is answered from the
      // cache before the manifest's own measures are consulted.
      const rolled = await rollupLayerValues(owner, split!.column)
      return rolled ?? measureValues(owner, split!.column)
    }
    return derivedLayerValues(slug)
  }
  const entry = await getCatalogEntry(slug)
  if (!entry || entry.status !== 'published') throw new TabularError(404, 'not found')
  const meta = isPlainObject(entry.meta) ? entry.meta : {}
  const parsed = parseLayerBlock(meta)
  if ('error' in parsed) throw new TabularError(404, 'not found')
  const { parsed: ds } = await readDataset(slug, parsed.block.file)
  const id = `${INTERNAL_LAYER_ID_PREFIX}${slug}`
  // DW-2 follow-up: the dataset's declared row key (P16-24), carried onto
  // every feature as `_key` so the client's row-matching rule does not
  // depend on that column also being listed in `popupFields`.
  const declaredRows = parseRowSearch(meta)
  const keyColumn = 'rows' in declaredRows ? declaredRows.rows?.keyColumn ?? null : null
  if (parsed.block.geometry === 'point') {
    return { id, slug, geometry: 'point', ...projectPointFeatures(ds, parsed.block, keyColumn) }
  }
  if (parsed.block.geometry === 'line') {
    return { id, slug, geometry: 'line', ...projectLineFeatures(ds, parsed.block, keyColumn) }
  }
  if (parsed.block.geometry === 'state') {
    // The one fork a state layer has, and the only thing that decides it: a
    // block with a `valueKey` is a choropleth and ships numbers AND its popup
    // rows (2026-12-08); one without is the popup-only layer P7-9 shipped and
    // ships rows as a FeatureCollection. Neither ships a shape — the outlines
    // are the client's, dissolved from the county polygons it already holds
    // (see `InternalLayerStateValues`).
    if (isValuedStateBlock(parsed.block)) {
      return { id, slug, geometry: 'state', ...stateValuesPayload(ds, parsed.block, keyColumn) }
    }
    return { id, slug, geometry: 'state', ...projectStateRows(ds, parsed.block, keyColumn) }
  }
  const missing = resolvedMissing(parsed.block.missing, meta)
  const { values, count, range } = projectCountyValues(ds, parsed.block, missing)
  return { id, slug, geometry: 'county', values, count, range, ...(missing ? { missing } : {}) }
}
