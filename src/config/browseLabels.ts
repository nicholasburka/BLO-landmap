/**
 * The words on the browsers' controls (UX audit 2026-11-27, rules A and B).
 *
 * One concept, one word. Both browsers, the row badges, the search groups, the
 * help recipes and the landing tiles read from here, and
 * `browseLabels.spec.ts` pins the words — so a second name for the same thing
 * cannot creep in on one page the way "Held / Source / Indexed / Data sources"
 * did.
 *
 * The ids are the URL's and do not change: `?readiness=held` is a link people
 * hold. Only the words a reader sees live here.
 */

/** The axis at the head of each filter row. Nick's words, 2026-11-27. */
export const ROW_LABELS = {
  where: 'Where it lives',
  publisher: 'Publisher',
  topic: 'Topic',
  type: 'Type',
  geography: 'Geography',
  workingSet: 'Working set',
  purpose: 'Purpose',
  kind: 'Kind',
  /** DW-9: the Covers row, behind "More filters" — when the data is FROM,
   *  not when it was fetched. */
  covers: 'Data from',
} as const

/** The reset chip on every row. One word, because the heading does the naming. */
export const ALL_LABEL = 'All'

/** A table whose bytes are in our bucket (catalog kind `dataset`). */
export const OUR_ARCHIVE_LABEL = 'Our archive'
/** A card that points at a dataset somebody else holds (catalog kind `source`). */
export const EXTERNAL_SOURCE_LABEL = 'External source'
/** One of the public map's own layers — not a catalog entry at all. */
export const PUBLIC_MAP_LABEL = 'Public map'
/** The second badge on an archive dataset the map can also draw. An
 *  attribute, not a bucket: it never counts a row twice. */
export const MAP_BADGE = 'Map'

export type WhereId = 'held' | 'indexed' | 'layers'

/** The "Where it lives" row: three buckets no row is in twice, so the counts
 *  sum to the list — 14 + 40 + 15 = 69, where the old chips summed to 81. */
export const WHERE_CHOICES: { id: WhereId; label: string }[] = [
  { id: 'held', label: OUR_ARCHIVE_LABEL },
  { id: 'indexed', label: EXTERNAL_SOURCE_LABEL },
  { id: 'layers', label: PUBLIC_MAP_LABEL },
]

export function whereLabel(id: WhereId): string {
  return WHERE_CHOICES.find(choice => choice.id === id)?.label ?? id
}
