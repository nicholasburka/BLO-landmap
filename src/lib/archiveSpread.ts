/**
 * DP-C6: the spread of the archive by topic, geometry and vintage.
 *
 * Nick parked "a visual of the spread of held datasets by theme, geometry
 * and vintage" on the finder. This module is the arithmetic behind it —
 * pure, Vue-free, like the rest of `lib/` — so the grid `ArchiveSpread.vue`
 * draws and the facets a click on it applies can never disagree on a count
 * (DP-C7's rule, which this visual has to honour too).
 *
 * A row counts in a CELL exactly when it DRAWS — the finder's own test for that is
 * `hasLayer` (an archive dataset with a layer block, or a public map layer,
 * which is always a value per county). That is deliberately wider than the
 * word "held" in Nick's own sentence: a public layer's topic and geometry are
 * also things the geometry filter (`DatasetsView`'s `geometry` ref) matches
 * against, over the WHOLE row set — so if this grid counted only the datasets
 * kind, a cell's number could read 3 while clicking it turned up 4, the one
 * thing DP-C7 forbids. See `DatasetsView.vue`'s `spreadRows`.
 *
 * RF-2: the data-years BAR counts every row on the topic, drawn or not, for
 * the same reason. A segment opens topic + Covers, and neither of those
 * facets asks whether a row draws — so a bar of only the drawn rows would
 * promise 2 and open 5.
 */
import { TOPICS } from '@/config/taxonomy'
import { NONE_VALUE } from './browse'
import { coversBucketId, coversBuckets } from './dataDates'

/** The four geometries a held dataset's layer block can draw as — the same
 *  vocabulary `src/lib/libraryData.ts`'s `DatasetSchema.layer.geometry` and
 *  `LibraryEntryView`'s layer summary already use, so a cell's filter and an
 *  entry's own "Map" tab agree on what a geometry is called. */
export type SpreadGeometry = 'county' | 'point' | 'line' | 'state'

export const SPREAD_GEOMETRIES: { id: SpreadGeometry; label: string; meaning: string }[] = [
  { id: 'county', label: 'County', meaning: 'one number per county' },
  { id: 'point', label: 'Points', meaning: 'individual sites' },
  { id: 'line', label: 'Lines', meaning: 'pipelines and transmission' },
  { id: 'state', label: 'State', meaning: 'one number per state' },
]

/** RF-2: the words that let the grid explain itself. "Datasets", not "Held
 *  datasets": on this page "held" means our own archive, and the grid also
 *  counts the public map's layers and the sources we only point at. */
export const SPREAD_CAPTION =
  'Datasets by subject. Columns are dataset types; the bar is the years covered. Press a count or a bar to see them.'
export const SPREAD_TYPES_LABEL = 'Dataset types:'
export const SPREAD_YEARS_LABEL = 'Data years'
export const SPREAD_YEARS_MEANING =
  'How many of the subject’s datasets cover each period, oldest to newest; grey is not stated. Includes datasets that are not on the map.'

/** The one line a reader sees while the grid is collapsed behind a search or
 *  a filter. */
export const SPREAD_COLLAPSED_LABEL = 'The archive at a glance'

/** Not stated — the same word, and the same meaning, as the Covers facet's
 *  own "no covers date at all" bucket (`DatasetsView`'s `NOT_STATED_LABEL`). */
export const SPREAD_VINTAGE_NONE_LABEL = 'Not stated'

/**
 * The one fact this grid needs from a browse row: what it is about, what it
 * draws as (`''` for a row that does not draw at all — excluded from every
 * cell, still in the data-years bar), and the END year of what it covers (`null` for a row with no covers
 * date, folded into the "Not stated" bar exactly as the Covers facet folds
 * it).
 */
export interface SpreadRow {
  topic: string
  geometry: SpreadGeometry | ''
  coversYear: number | null
}

/** One period of the bar. `id` is the Covers facet's own URL value, so a
 *  press can be applied as it stands. */
export interface SpreadVintageBar {
  id: string
  label: string
  count: number
}

/**
 * RF-2: the bar's periods, left to right — the Covers facet's own buckets,
 * turned oldest first because a bar reads as a timeline, with "Not stated"
 * last. The legend and every row's bar are both drawn from this one list.
 */
export function spreadVintageBuckets(now: number): { id: string; label: string }[] {
  return [
    ...coversBuckets(now).reverse(),
    // DP-A9's convention: "not stated" is a value of its own, not a hidden
    // gap bucket.
    { id: NONE_VALUE, label: SPREAD_VINTAGE_NONE_LABEL },
  ]
}

export interface SpreadTopicRow {
  topicId: string
  label: string
  /** Rows that draw — what the cells sum to. */
  total: number
  cells: Record<SpreadGeometry, number>
  /** Every row on the topic, drawn or not, by period. */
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
  const buckets = spreadVintageBuckets(now)

  return TOPICS.map(topic => {
    const ofTopic = rows.filter(row => row.topic === topic.id)

    const cells: Record<SpreadGeometry, number> = { county: 0, point: 0, line: 0, state: 0 }
    let total = 0
    for (const row of ofTopic) {
      if (!row.geometry) continue
      cells[row.geometry] += 1
      total += 1
    }

    const counts = new Map<string, number>()
    for (const row of ofTopic) {
      const id = coversBucketId(row.coversYear, now) || NONE_VALUE
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    const vintage = buckets.map(bucket => ({ ...bucket, count: counts.get(bucket.id) ?? 0 }))

    return { topicId: topic.id, label: topic.label, total, cells, vintage }
  })
}
