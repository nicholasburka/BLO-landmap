/**
 * DP-C6: the spread of the archive by topic, geometry and vintage.
 *
 * Nick parked "a visual of the spread of held datasets by theme, geometry
 * and vintage" on the finder. This module is the arithmetic behind it —
 * pure, Vue-free, like the rest of `lib/` — so the grid `ArchiveSpread.vue`
 * draws and the facets a click on it applies can never disagree on a count
 * (DP-C7's rule, which this visual has to honour too).
 *
 * A row counts here exactly when it DRAWS — the finder's own test for that is
 * `hasLayer` (an archive dataset with a layer block, or a public map layer,
 * which is always a value per county). That is deliberately wider than the
 * word "held" in Nick's own sentence: a public layer's topic and geometry are
 * also things the geometry filter (`DatasetsView`'s `geometry` ref) matches
 * against, over the WHOLE row set — so if this grid counted only the datasets
 * kind, a cell's number could read 3 while clicking it turned up 4, the one
 * thing DP-C7 forbids. See `DatasetsView.vue`'s `spreadRows`.
 */
import { TOPICS } from '@/config/taxonomy'
import { coversBucketId, coversBuckets } from './dataDates'

/** The four geometries a held dataset's layer block can draw as — the same
 *  vocabulary `src/lib/libraryData.ts`'s `DatasetSchema.layer.geometry` and
 *  `LibraryEntryView`'s layer summary already use, so a cell's filter and an
 *  entry's own "Map" tab agree on what a geometry is called. */
export type SpreadGeometry = 'county' | 'point' | 'line' | 'state'

export const SPREAD_GEOMETRIES: { id: SpreadGeometry; label: string }[] = [
  { id: 'county', label: 'County' },
  { id: 'point', label: 'Points' },
  { id: 'line', label: 'Lines' },
  { id: 'state', label: 'State' },
]

/** The one line a reader sees while the grid is collapsed behind a search or
 *  a filter. */
export const SPREAD_COLLAPSED_LABEL = 'The archive at a glance'

/** Not stated — the same word, and the same meaning, as the Covers facet's
 *  own "no covers date at all" bucket (`DatasetsView`'s `NOT_STATED_LABEL`). */
export const SPREAD_VINTAGE_NONE_LABEL = 'Not stated'

/**
 * The one fact this grid needs from a browse row: what it is about, what it
 * draws as (`''` for a row that does not draw at all — excluded from every
 * cell), and the END year of what it covers (`null` for a row with no covers
 * date, folded into the "Not stated" bar exactly as the Covers facet folds
 * it).
 */
export interface SpreadRow {
  topic: string
  geometry: SpreadGeometry | ''
  coversYear: number | null
}

export interface SpreadVintageBar {
  id: string
  label: string
  count: number
}

export interface SpreadTopicRow {
  topicId: string
  label: string
  total: number
  cells: Record<SpreadGeometry, number>
  vintage: SpreadVintageBar[]
}

/**
 * One row per topic, ALWAYS the full fourteen and always in taxonomy order —
 * "the 14 topics" is the spec's own count, not "the topics with something
 * under them" (`topicFacets`' rule, deliberately not reused here): a topic
 * with nothing drawn is a true zero, worth seeing as one, not worth hiding.
 *
 * `now` is a parameter for the same reason `DatasetsView`'s own Covers facet
 * takes one: a test must not be tied to the day it runs, and the one caller
 * is the only place that reads the clock.
 */
export function buildArchiveSpread(rows: readonly SpreadRow[], now: number): SpreadTopicRow[] {
  const drawn = rows.filter((row): row is SpreadRow & { geometry: SpreadGeometry } => !!row.geometry && !!row.topic)
  const buckets = coversBuckets(now)

  return TOPICS.map(topic => {
    const ofTopic = drawn.filter(row => row.topic === topic.id)

    const cells: Record<SpreadGeometry, number> = { county: 0, point: 0, line: 0, state: 0 }
    for (const row of ofTopic) cells[row.geometry] += 1

    const counts = new Map<string, number>()
    for (const row of ofTopic) {
      const id = coversBucketId(row.coversYear, now)
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    const vintage: SpreadVintageBar[] = [
      ...buckets.map(bucket => ({ id: bucket.id, label: bucket.label, count: counts.get(bucket.id) ?? 0 })),
      // DP-A9's convention: "not stated" is a value of its own, not a hidden
      // gap bucket — counted off '', the shared "no value" id.
      { id: 'none', label: SPREAD_VINTAGE_NONE_LABEL, count: counts.get('') ?? 0 },
    ]

    return { topicId: topic.id, label: topic.label, total: ofTopic.length, cells, vintage }
  })
}
