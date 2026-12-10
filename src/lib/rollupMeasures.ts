/**
 * A point layer's roll-ups, as the UI reads them (RU-3).
 *
 * RU-1/RU-2 made the count the server already knows into a MEASURE of the
 * same dataset: for every point (and line) layer `internal-<slug>` the
 * manifest also carries `internal-<slug>~count` ("Hospitals per county"),
 * `~per_10k`, and `~sum_<col>` where the manifest declares one — each an
 * ordinary county-geometry entry with `parent: 'internal-<slug>'` and
 * `origin: 'rollup'`. So the client has nothing to compute and nothing to
 * name: the roll-ups arrive as layers, enter the registry as definitions
 * (they are county choropleths), and nest under their parent exactly as
 * DW-1's measures nest under a county table.
 *
 * What is left is the four questions a row and a tooltip ask about them, and
 * they are all pure: which definitions are a drawn layer's roll-ups, which of
 * them is the default, what the thing being counted is CALLED, and what the
 * county tooltip says. Nothing here fetches, and nothing here knows about a
 * map — which is why it can be tested on its own and read the same in a row,
 * in a tooltip and in a popup.
 *
 * `origin` is treated as an OPEN string on purpose: this bundle can meet a
 * newer server, and "a word I have not heard of" must not read as "not a
 * roll-up at all" for every other field's sake. The test is `origin ===
 * 'rollup'` and nothing stronger.
 */
import type { LayerDefinition } from '@/config/layerRegistry'

/** The character the server joins a dataset to one of its measures with. */
export const MEASURE_SEPARATOR = '~'

/** The measure every drawn layer gets: how many of the thing per county. */
export const COUNT_MEASURE = 'count'

/** What a roll-up definition looks like, which is all of a definition this
 *  module reads. `LayerDefinition` and `InternalLayerManifestEntry` both
 *  satisfy it, so a caller holding either can ask. */
export interface RollupLike {
  id: string
  name?: string
  unit?: string
  parent?: string
  /** `'rollup'` for one of these. Open: see the module docblock. */
  origin?: string
}

/** Is this definition a ROLL-UP of another layer, rather than a layer in its
 *  own right or one of a county table's ordinary measures? */
export function isRollupMeasure(def: RollupLike | null | undefined): boolean {
  return !!def && !!def.parent && def.origin === 'rollup'
}

/** The id of the layer a roll-up belongs to, from the roll-up's id alone —
 *  for the one caller that has an id and no definition (a deep link's
 *  `?layers=` list, before the manifest has landed). */
export function parentIdOf(rollupId: string): string {
  const cut = rollupId.indexOf(MEASURE_SEPARATOR)
  return cut === -1 ? rollupId : rollupId.slice(0, cut)
}

/** The roll-up measures of one drawn layer, in the manifest's own order. */
export function rollupsOf<T extends RollupLike>(defs: readonly T[], parentId: string): T[] {
  return defs.filter(def => def.parent === parentId && isRollupMeasure(def))
}

/**
 * The roll-up a row opens on: the count, because "how many are here" is the
 * question a reader looking at a field of dots is asking. Falls back to the
 * first roll-up the layer has, so a layer that somehow ships only sums is
 * still switchable, and to null when it has none — which is a layer with no
 * county view at all, and gets no switch.
 */
export function defaultRollupOf<T extends RollupLike>(defs: readonly T[], parentId: string): T | null {
  const rollups = rollupsOf(defs, parentId)
  const countId = countMeasureId(parentId)
  return rollups.find(def => def.id === countId) ?? rollups[0] ?? null
}

/** `internal-hospitals` → `internal-hospitals~count`. */
export function countMeasureId(parentId: string): string {
  return `${parentId}${MEASURE_SEPARATOR}${COUNT_MEASURE}`
}

/** Is this the COUNT roll-up, as opposed to a rate or a sum? The one
 *  distinction the tooltip draws: a count IS the number of things, so it
 *  needs no second clause. */
export function isCountMeasure(def: RollupLike | null | undefined): boolean {
  return !!def && isRollupMeasure(def) && def.id === countMeasureId(def.parent as string)
}

/**
 * What is being counted, as a word: the count measure's `unit`, which RU-2
 * sets from the manifest's noun ("hospitals", "mines", "sites").
 *
 * Empty when nothing says — and a caller with no noun says "14" rather than
 * inventing one, because "14 points" is a sentence about our rendering and
 * not about the county.
 */
export function rollupNoun<T extends RollupLike>(defs: readonly T[], parentId: string): string {
  const count = defs.find(def => def.id === countMeasureId(parentId))
  return (count?.unit ?? '').trim()
}

/** "14 hospitals", "1 hospital" — the noun arrives plural, and one of
 *  something is not plural. Crude on purpose: it drops a trailing `s` and
 *  nothing more, because the alternative is a table of English in a module
 *  about map layers. */
export function countPhrase(count: number, noun: string): string {
  const n = count.toLocaleString()
  if (!noun) return n
  if (count === 1 && noun.endsWith('s')) return `${n} ${noun.slice(0, -1)}`
  return `${n} ${noun}`
}

/** The words the county tooltip's drill-through link reads. One constant so
 *  the tooltip and the specs cannot disagree about it. */
export const SHOW_THEM = 'show them'

/** What a county with no entry in the roll-up's values reads as. RU-2: a
 *  county outside the layer's coverage is BLANK, and a blank is not a zero. */
export const NO_DATA = 'no data'

export interface RollupTooltipInput {
  /** The drawn measure's value for this county, or null/undefined when the
   *  county is not in `values` at all — which is blank, never zero. */
  value: number | null | undefined
  /** That value as the measure's own formatter prints it ("3.2 per 10,000"),
   *  used for every measure but the count. */
  formatted: string
  /** Is the measure being drawn the count? */
  isCount: boolean
  /** The count for this county, when the count measure's values happen to be
   *  loaded. Absent is normal and is simply left out of the sentence. */
  count?: number | null
  /** The noun, from `rollupNoun`. */
  noun: string
}

/**
 * The county hover tooltip's line for a drawn roll-up (RU-3).
 *
 *   count:      "14 hospitals · show them"
 *   per 10,000: "3.2 per 10,000 · 14 hospitals · show them"
 *   per 10,000, count not loaded: "3.2 per 10,000 · show them"
 *   outside the layer's coverage: "no data"
 *
 * The second clause is there and not computed because it is the number the
 * reader is actually deciding on: a rate of 3.2 means one thing in a county
 * of four hospitals and another in a county of four hundred. It appears only
 * when the count measure is already loaded — RU-3 asks for no second request
 * to fill in a tooltip.
 */
export function rollupTooltipLine(input: RollupTooltipInput): string {
  if (input.value == null || !Number.isFinite(input.value)) return NO_DATA
  const parts: string[] = []
  if (input.isCount) {
    parts.push(countPhrase(input.value, input.noun))
  } else {
    parts.push(input.formatted)
    if (input.count != null && Number.isFinite(input.count)) {
      parts.push(countPhrase(input.count, input.noun))
    }
  }
  parts.push(SHOW_THEM)
  return parts.join(' · ')
}

/** The point popup's reverse link (RU-3): "all 14 in Shelby County, TN".
 *  Without a count — the count measure is not loaded — it is still the way
 *  to the county view, so it says so without a number it does not have. */
export function allInCountyLabel(count: number | null | undefined, countyLabel: string): string {
  const where = countyLabel || 'this county'
  return count != null && Number.isFinite(count)
    ? `all ${count.toLocaleString()} in ${where}`
    : `all in ${where}`
}

/** The filter chip beside the legend (RU-3): "Hospitals in Shelby County, TN".
 *  The layer's name without a trailing publisher parenthetical — "Hospitals
 *  (HIFLD) in Shelby County" is the catalog talking, not the reader (seen in
 *  the browser, 2026-12-09). The roll-up noun is not used here: a manifest's
 *  unit can be a bare "sites", and "Sites in Shelby County" says less than
 *  the layer's own name does. */
export function countyFilterChipLabel(layerName: string, countyLabel: string): string {
  const what = layerName.replace(/\s*\([^)]*\)\s*$/, '').trim() || layerName
  return `${what} in ${countyLabel || 'this county'}`
}

/** The property every point carries once the client has placed it (RU-3), so
 *  narrowing an overlay to one county is a lookup rather than a second
 *  point-in-polygon pass. */
export const GEOID_PROPERTY = '_geoid'

/** A `RollupLike`'s view word, for the segmented control: a layer of dots
 *  says "Points" and a layer of corridors says "Lines". */
export function drawnViewLabel(geometry: string | undefined): string {
  return geometry === 'line' ? 'Lines' : 'Points'
}
