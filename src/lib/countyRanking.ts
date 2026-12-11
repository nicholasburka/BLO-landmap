/**
 * Which ranked counties are on screen (DP-A9.2).
 *
 * The walkthrough said "1 of 3233" while the panel it was launched from
 * said "Showing 20 of 82 matching counties" — two readings of one answer,
 * because the panel filtered and sliced the ranking inside its own
 * `computed`s and `Map.vue` walked `limitedRanked`, which knows about
 * neither the state dropdown nor the panel's default of twenty.
 *
 * So the rule moved here, and both call it. Pure over rows: no refs, no
 * registry, no component — which is also what lets a test state that the
 * two agree rather than inspecting them separately and hoping.
 */
import { stateCodeFor } from '@/config/stateFips'
import { stateAbbrForGeoId } from '@/lib/countyNames'

/** The panel's own default when no query named a limit. Twenty is a
 *  leaderboard; the full 3,000 is a file. */
export const RANKING_DEFAULT_LIMIT = 20

/** And the cap, so `limit: 500` from a prompt cannot turn the panel into a
 *  scroll of the whole country. */
export const RANKING_MAX_LIMIT = 50

/** As much of a ranked row as this module reads. */
export interface RankableCounty {
  geoId: string
  score: number | null
}

/** How many rows the panel shows, and therefore how many the walkthrough
 *  tours. */
export function effectiveRankingLimit(limit: number | null | undefined): number {
  if (typeof limit === 'number' && limit > 0) return Math.min(RANKING_MAX_LIMIT, Math.trunc(limit))
  return RANKING_DEFAULT_LIMIT
}

export interface RankingFilter {
  /** The panel's dropdown: one state, as a name or a postal code. '' is all. */
  stateFilter?: string
  /** The chat's region axis: postal codes. Non-empty takes precedence over
   *  the dropdown, exactly as the panel has always had it — the two would
   *  otherwise AND together and a reader could not tell why their counties
   *  vanished. */
  regionStates?: string[]
}

/**
 * The scored rows that pass the state filter, in ranked order and NOT yet
 * limited — the denominator in "20 of 82".
 */
export function rankingMatches<T extends RankableCounty>(
  rows: readonly T[],
  filter: RankingFilter = {},
): T[] {
  const scored = rows.filter(row => row.score !== null)
  const region = (filter.regionStates ?? []).map(code => code.trim().toUpperCase()).filter(Boolean)
  if (region.length > 0) {
    const wanted = new Set(region)
    return scored.filter(row => wanted.has(stateAbbrForGeoId(row.geoId)))
  }
  const one = (filter.stateFilter ?? '').trim()
  if (!one) return scored
  // A name ("Georgia"), a code ("GA") or a FIPS prefix ("13") all resolve to
  // the same postal code; anything that resolves to nothing matches nothing,
  // which is the direction a typo should fail in.
  const code = stateCodeFor(one)
  if (!code) return []
  return scored.filter(row => stateAbbrForGeoId(row.geoId) === code)
}

/**
 * The rows actually rendered: the matches, sliced to the effective limit,
 * from the top or (the panel's Bottom N toggle) from the bottom.
 *
 * `bottom` reverses by score rather than by position so the bottom N of a
 * descending ranking is the N worst in ascending order — which is what the
 * panel has always drawn and what the walkthrough must now step through.
 */
export function rankingRows<T extends RankableCounty>(
  rows: readonly T[],
  options: RankingFilter & { limit?: number | null; bottom?: boolean } = {},
): T[] {
  const matches = rankingMatches(rows, options)
  const ordered = options.bottom
    ? [...matches].sort((a, b) => (a.score as number) - (b.score as number))
    : matches
  return ordered.slice(0, effectiveRankingLimit(options.limit))
}
