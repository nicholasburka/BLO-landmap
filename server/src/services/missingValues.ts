import drawnCounties from '../prompt/drawnCounties.generated.json' with { type: 'json' }

/**
 * What a blank and a zero mean in one layer, on the server.
 *
 * The counterpart of the client's `src/lib/noData.ts` and
 * `src/lib/missingValues.ts`: a layer declares its reading once (a public one
 * on its registry entry, a held one in its manifest) and everything that turns
 * a stored cell into a county's number asks here. The saved index is computed
 * on this side and the live map is scored on the other, so the two readings
 * must be the same rule: `src/lib/__tests__/missingValuesParity.spec.ts` runs
 * both over one fixture.
 *
 * Pure except for the one generated list, so the suite can read it from
 * either package.
 */
export interface MissingValues {
  /** What a stored 0 means. Default `'value'`. */
  zero?: 'value' | 'not_reported'
  /** What it means for a county not to be in the file. Default `'no_data'`. */
  absent?: 'no_data' | 'zero'
  /** One sentence for a reader. */
  note?: string
  /**
   * How far `absent: 'zero'` reaches, as GEOID prefixes: a 2-digit state or a
   * 5-digit county. Left out means every county the map draws.
   *
   * Never written in a rule by hand: it is the dataset's own stated
   * `coverage`, resolved onto the rule (`statedGround` in `coverage.ts`) so
   * that a reader of the rule needs nothing else.
   */
  within?: string[]
}

/** A note is one sentence under a layer's name, not a methodology. */
export const MISSING_NOTE_MAX = 300

/** The counties the map draws (`npm run export:layers`). */
export const DRAWN_COUNTIES: ReadonlySet<string> = new Set(drawnCounties as string[])

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/**
 * A manifest's `missing` block, validated. No block is no rule; a malformed
 * one is one sentence, and the caller reads the layer plainly and says so.
 * All or nothing: half a rule is a reading nobody wrote.
 */
export function readMissingBlock(raw: unknown): { missing?: MissingValues } | { error: string } {
  if (raw === undefined || raw === null) return {}
  if (!isPlainObject(raw)) return { error: 'missing must be an object' }
  const { zero, absent, note } = raw
  if (zero !== undefined && zero !== null && zero !== 'value' && zero !== 'not_reported') {
    return { error: 'missing.zero must be value or not_reported' }
  }
  if (absent !== undefined && absent !== null && absent !== 'no_data' && absent !== 'zero') {
    return { error: 'missing.absent must be no_data or zero' }
  }
  if (note !== undefined && note !== null && typeof note !== 'string') {
    return { error: 'missing.note must be a sentence' }
  }
  const text = typeof note === 'string' ? note.replace(/\s+/g, ' ').trim().slice(0, MISSING_NOTE_MAX).trim() : ''
  const missing: MissingValues = {
    ...(zero ? { zero: zero as MissingValues['zero'] } : {}),
    ...(absent ? { absent: absent as MissingValues['absent'] } : {}),
    ...(text ? { note: text } : {}),
  }
  return Object.keys(missing).length ? { missing } : {}
}

/** Does the rule's "absent means 0" reach this county? */
function reaches(rule: MissingValues, geoId: string | undefined): boolean {
  if (!rule.within) return true
  return !!geoId && rule.within.some(prefix => geoId.startsWith(prefix))
}

/**
 * A county's value as the layer means it, or `undefined` when the layer says
 * nothing about the county. The client's `readCountyValue`, line for line.
 */
export function countyValueOf(
  rule: MissingValues | null | undefined,
  raw: unknown,
  geoId?: string,
  inCoverage = true,
): number | string | undefined {
  if (raw == null || raw === '' || (typeof raw === 'number' && Number.isNaN(raw))) {
    return rule?.absent === 'zero' && inCoverage && reaches(rule, geoId) ? 0 : undefined
  }
  if (rule?.zero === 'not_reported' && Number(raw) === 0) return undefined
  return raw as number | string
}

/**
 * A whole column under its rule: stored zeros that are no figure taken out,
 * and a 0 for every county in `universe` the file leaves out, when absence
 * means that.
 */
export function readCountyValues(
  values: Readonly<Record<string, number>>,
  rule: MissingValues | null | undefined,
  universe: Iterable<string> = DRAWN_COUNTIES,
): Record<string, number> {
  if (!rule || (rule.absent !== 'zero' && rule.zero !== 'not_reported')) return { ...values }
  const known = new Set(universe)
  const out: Record<string, number> = {}
  for (const geoId of new Set([...Object.keys(values), ...(rule.absent === 'zero' ? known : [])])) {
    const value = countyValueOf(rule, values[geoId], geoId, known.has(geoId))
    if (typeof value === 'number') out[geoId] = value
  }
  return out
}

/** The observed span of a column, one unit wide when every county agrees and
 *  null when there is nothing. Of the READING: a 0 that is no figure must not
 *  be the bottom of the scale, and a 0 that is a real count must be. */
export function rangeOfValues(values: Readonly<Record<string, number>>): { min: number; max: number } | null {
  let min = Infinity
  let max = -Infinity
  for (const v of Object.values(values)) {
    if (v < min) min = v
    if (v > max) max = v
  }
  if (min > max) return null
  return min < max ? { min, max } : { min, max: min + 1 }
}

/**
 * One county's answer for a tool result: the number, and the reason beside it
 * when the reading is not the plain one.
 *
 * A number whenever there is one: handed a null and a sentence about nulls,
 * the assistant called a county with no listed site "a data gap".
 */
export function explainCountyValue(
  rule: MissingValues | null | undefined,
  raw: number | string | null | undefined,
  geoId: string,
): { value: number | string | null; note?: string } {
  const drawn = DRAWN_COUNTIES.has(geoId)
  const value = countyValueOf(rule, raw, geoId, drawn) ?? null
  const absent = raw === null || raw === undefined || raw === ''
  if (!absent) {
    return value === null
      ? { value, note: rule?.note ?? 'The source has 0 here, which means no figure was published.' }
      : { value }
  }
  if (rule?.absent === 'zero') {
    if (value !== null) {
      return { value, note: rule.note ?? 'Not in the file, which lists only counties with something to count: 0.' }
    }
    return {
      value,
      note: drawn
        ? 'This dataset does not cover this county, so the layer says nothing about it.'
        : 'This county code is newer than the data, so the layer says nothing about it.',
    }
  }
  // A layer that says what its gaps mean has its own words for one, whether
  // the source wrote the gap as a blank or as a 0.
  const speaks = rule?.absent === 'no_data' || rule?.zero === 'not_reported'
  return { value, ...(speaks && rule?.note ? { note: rule.note } : {}) }
}

/** Does the rule change any number, or only say what the plain reading means? */
export function changesReading(rule: MissingValues | null | undefined): rule is MissingValues {
  return rule?.absent === 'zero' || rule?.zero === 'not_reported'
}

/** The rule in words. A flat string because a tool result drops a nested
 *  object from a list without saying so (`reference.ts`). */
export function missingText(rule: MissingValues | null | undefined): string {
  if (!rule) return ''
  return [
    rule.absent === 'zero'
      ? `A county not in the file counts as 0${rule.within ? ', inside the area this dataset covers' : ''}.`
      : rule.absent === 'no_data'
        ? 'A county not in the file has no data.'
        : '',
    rule.zero === 'not_reported' ? 'A stored 0 is no data.' : '',
    rule.note ?? '',
  ]
    .filter(Boolean)
    .join(' ')
}

/** The rule as part of an input's version: everything in it that can move a
 *  number, and nothing that cannot (a reworded note is not a changed input). */
export function missingKey(rule: MissingValues | null | undefined): string {
  if (!changesReading(rule)) return ''
  return [
    rule.zero === 'not_reported' ? 'zero=not_reported' : '',
    rule.absent === 'zero' ? `absent=zero${rule.within ? `:${[...rule.within].sort().join(',')}` : ''}` : '',
  ]
    .filter(Boolean)
    .join(';')
}
