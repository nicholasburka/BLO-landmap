/**
 * What a blank and a zero mean in one layer: the reading, with no registry and
 * no map behind it.
 *
 * `noData.ts` asks it by layer id for anything registered. A page that holds a
 * layer's definition without registering it (Compare) asks here directly. The
 * server's copy is `server/src/services/missingValues.ts`, which reads the same
 * layers for a saved index; `__tests__/missingValuesParity.spec.ts` holds the
 * two together.
 */
import type { MissingValues } from '@/config/layerRegistry'

function isBlank(raw: unknown): boolean {
  return raw == null || raw === '' || (typeof raw === 'number' && Number.isNaN(raw))
}

/** Does the rule's "absent means 0" reach this county? A dataset that covers
 *  two states says nothing about the other forty-eight. */
function reaches(rule: MissingValues, geoId: string | undefined): boolean {
  if (!rule.within) return true
  return !!geoId && rule.within.some(prefix => geoId.startsWith(prefix))
}

/**
 * A county's value as the layer means it: the number (or the category), or
 * `undefined` when the layer says nothing about the county.
 *
 * "Absent means 0" is a statement about the counties the file's maker looked
 * at. `inCoverage` is the caller's word that the map draws this county: a code
 * the file never had (Connecticut's 2022 planning regions, in a file drawn up
 * on the old counties) is absent because it was not asked about.
 */
export function readCountyValue(
  rule: MissingValues | undefined,
  raw: unknown,
  geoId?: string,
  inCoverage = true,
): number | string | undefined {
  if (isBlank(raw)) return rule?.absent === 'zero' && inCoverage && reaches(rule, geoId) ? 0 : undefined
  if (rule?.zero === 'not_reported' && Number(raw) === 0) return undefined
  return raw as number | string
}
