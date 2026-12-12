/**
 * One layer browser's arithmetic (DP-C2).
 *
 * Before this module there were four layer lists and none of them was
 * browsable. The public map's Lens listed 220 internal toggles in manifest
 * order — a dataset's headline, its measures and its roll-ups as siblings
 * with near-identical names — and then seven hand-coded category blocks whose
 * headings disagreed with the taxonomy ("Demographics" for People, "Economic
 * Indicators" for Jobs and income). The pane listed "The library" and
 * "Public layers". The set page's Add was a bare `<select>`. The New working
 * set picker was a flat list of 234.
 *
 * So the lists stop being lists. There is ONE browser, and this is everything
 * it decides that does not need a DOM: which topic a layer files under, which
 * measures nest under which dataset, what a search matches, which chips are
 * worth offering, and what to say when nothing matches.
 *
 * ## Why the topic is asked for, not computed
 *
 * A held layer's topic is a server fact (DP-C1): the manifest carries
 * `topic` on every entry — datasets by the finder's rule, measures and
 * roll-ups inheriting their parent, composites `composite`. A public layer
 * has carried one since P5-63, spelled `category`, and `LayerCategory`'s
 * members ARE topic ids. Nothing in here guesses: `null` means nobody has
 * said, and a measure with nothing of its own falls back to the dataset it
 * belongs to before it falls back to "Not filed".
 *
 * ## This module ships in the PUBLIC bundle
 *
 * `LayerBrowser` is mounted by `LayerControls`, which is mounted by the
 * public map. So this imports the taxonomy and `dataDates` and nothing that
 * fetches, and no dataset name, slug or initiative name belongs in here —
 * the bundle-leak gate's rule (P5-5), which is wider than the gate.
 */
import { TOPICS, isTopic, topicForLayerCategory, topicLabel } from '@/config/taxonomy'
import { LAYER_REGISTRY, type LayerDefinition } from '@/config/layerRegistry'
import {
  DEMOGRAPHIC_LAYERS,
  ECONOMIC_LAYERS,
  HOUSING_LAYERS,
  EQUITY_LAYERS,
  TRANSPORTATION_LAYERS,
} from '@/config/layerConfig'
import { coversBucketId, coversBuckets } from '@/lib/dataDates'
import { toFeatureRowLayer, toRowLayer, type RowLayer } from '@/lib/layerRow'
import type { InternalFeatureLayer } from '@/lib/internalLayers'
import type { ScoringFilter } from '@/types/mapTypes'

/**
 * The group a layer lands in when neither it nor its dataset says what it is
 * about. Named rather than hidden: an untagged layer is not a defect (P6-19),
 * and dropping it would make the browser's counts disagree with the library's.
 */
export const UNFILED_TOPIC = 'unfiled'
export const UNFILED_LABEL = 'Not filed'

/** The vintage chip for a layer whose manifest says nothing about its dates —
 *  the same convention the finder's Covers row uses for its empty bucket. */
export const UNKNOWN_VINTAGE = 'unknown'

/**
 * A layer as the browser needs it: the row, plus the four facts the row
 * itself has no business carrying.
 *
 * `row` is `src/lib/layerRow.ts`'s flattening — the same object `LayerRow`
 * draws everywhere else, so a row gains a field in one place still. What is
 * added here is only what GROUPING needs.
 */
export interface BrowserLayer {
  /** The row as `LayerRow` draws it. Its `id` is this layer's identity. */
  row: RowLayer
  /** The taxonomy topic id, or null when nobody has said (DP-C1). */
  topic: string | null
  /** DW-1: the id of the DATASET row this is a measure or a roll-up of. */
  parent?: string
  /** DW-1/RU-2: `'dataset'`, `'rollup'`, `'working-set'`, or absent. An open
   *  string: this bundle can meet a newer server. */
  origin?: string
  /** One of the public map's own layers — what the "Public map" toggle keeps. */
  isPublic?: boolean
  /** Which of the host's lists this layer is toggled through. Opaque here;
   *  the host reads it back off the row it was handed. */
  channel?: string
  /** The layer's unit, for the search box. Not on the row: a row prints a
   *  value's unit beside the value, never beside the name. */
  unit?: string
}

/**
 * A registry definition's topic (DP-C4).
 *
 * Its own `topic` when something set one — which is every internal layer,
 * off the manifest — otherwise its `category` read through the taxonomy,
 * which is where the drift this ticket closes lived: `life_expectancy` is
 * filed `health` in the registry and was hard-coded into the Lens's
 * "Demographics" block, so the one layer whose subject the registry
 * disagreed with sat under the wrong heading on the public map. Reading each
 * layer's OWN category is the fix, and it needs no table.
 *
 * Null for `category: 'internal'` with no manifest topic yet: runtime-
 * registered layers are not a subject, they are a source (`publicLayers`'
 * own note), so there is nothing to claim.
 */
export function topicForDefinition(layer: { category: string; topic?: string | null }): string | null {
  if (layer.topic && isTopic(layer.topic)) return layer.topic
  return topicForLayerCategory(layer.category)
}

export interface BrowserChip {
  id: string
  label: string
  count: number
}

/**
 * What a row needs to draw the weight slider and the direction toggle —
 * `LayerScoringControls`' own five inputs, forwarded unchanged, because the
 * browser owns the control and never its policy.
 *
 * Declared here rather than in the component because `<script setup>` cannot
 * export a type, and both hosts that answer the question need to name it.
 */
export interface RowScoring {
  weight: number
  direction: string
  filter: ScoringFilter | null
  range: { min: number; max: number }
  unit: string
}

/** A row's on-demand load state (P5-74), for the hosts that have one. */
export type RowNote = 'loading' | 'error' | null

/**
 * The geometry chips, in the order a reader meets the geography: the
 * choropleth first because most of the library is one, then the three drawn
 * shapes. Only the ones actually present are offered (`geometryChipsFor`) —
 * a chip that filters to nothing is a dead control.
 */
const GEOMETRY_LABELS: { id: string; label: string }[] = [
  { id: 'county', label: 'County' },
  { id: 'point', label: 'Points' },
  { id: 'line', label: 'Lines' },
  { id: 'state', label: 'State' },
]

/** What the reader has narrowed to. Everything empty is "show me everything",
 *  which is the state the browser opens in. */
export interface BrowserFilters {
  query: string
  geometries: string[]
  vintages: string[]
  /** DP-C2: keep only the public map's own layers. They stay rows inside
   *  their topic groups — a separate list is what this browser replaces. */
  publicOnly: boolean
}

export const NO_FILTERS: BrowserFilters = {
  query: '',
  geometries: [],
  vintages: [],
  publicOnly: false,
}

/**
 * DP-C5: a saved view is not a layer.
 *
 * A working set's composite column reaches the manifest as a county layer so
 * that it draws with no client change at all (P7-8) — which is right for the
 * canvas and wrong for the library's subject spine: it is a thing somebody
 * SAVED, filed under no subject, and it sat in the Internal block between two
 * datasets with no way for a reader to tell the difference. It belongs to the
 * set that owns it, where `SetLayerList` still groups it under "Working
 * sets", and to the Lens's view controls — not to the browser of what the
 * library holds.
 */
export function withoutSavedViews(layers: readonly BrowserLayer[]): BrowserLayer[] {
  return layers.filter(layer => layer.origin !== 'working-set')
}

/** By id, for the two questions that need a second row: a measure's dataset
 *  title (search) and a measure's topic (grouping). */
export function indexById(layers: readonly BrowserLayer[]): Map<string, BrowserLayer> {
  return new Map(layers.map(layer => [layer.row.id, layer]))
}

/**
 * What a layer is ABOUT: its own topic, else its DATASET's, else nothing.
 *
 * The fallback is the whole reason `parent` travels. The server gives a
 * measure its parent's topic (DP-C1), but a manifest a browser is holding
 * from before that field existed carries none — and a measure of a Water
 * dataset filed under "Not filed" while its own dataset sits in Water is the
 * kind of split a reader cannot explain. One hop, deliberately: a roll-up's
 * parent is a dataset, never another measure.
 */
export function topicOf(layer: BrowserLayer, byId: Map<string, BrowserLayer>): string | null {
  if (layer.topic) return layer.topic
  const parent = layer.parent ? byId.get(layer.parent) : undefined
  return parent?.topic ?? null
}

/** The group id a layer renders under — its topic, or the unfiled group. */
function groupIdOf(layer: BrowserLayer, byId: Map<string, BrowserLayer>): string {
  return topicOf(layer, byId) ?? UNFILED_TOPIC
}

/** The geometry chips present in this library, with their counts. */
export function geometryChipsFor(layers: readonly BrowserLayer[]): BrowserChip[] {
  const counts = new Map<string, number>()
  for (const layer of layers) {
    const geometry = layer.row.geometry ?? ''
    if (!geometry) continue
    counts.set(geometry, (counts.get(geometry) ?? 0) + 1)
  }
  return GEOMETRY_LABELS.filter(chip => counts.has(chip.id)).map(chip => ({
    ...chip,
    count: counts.get(chip.id) as number,
  }))
}

/**
 * The vintage chips present, by the finder's own buckets (DW-9).
 *
 * `coversBuckets`/`coversBucketId` rather than a second reading of a year, so
 * the browser and the Datasets browser's Covers facet can never disagree
 * about which band 2019-2023 falls in. `now` is a parameter for the same
 * reason it is one there: a test must not be tied to the day it runs.
 */
export function vintageChipsFor(layers: readonly BrowserLayer[], now: number): BrowserChip[] {
  const counts = new Map<string, number>()
  for (const layer of layers) {
    const id = coversBucketId(layer.row.year ?? null, now) || UNKNOWN_VINTAGE
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  const chips: BrowserChip[] = coversBuckets(now)
    .filter(bucket => counts.has(bucket.id))
    .map(bucket => ({ id: bucket.id, label: bucket.label, count: counts.get(bucket.id) as number }))
  if (counts.has(UNKNOWN_VINTAGE)) {
    chips.push({ id: UNKNOWN_VINTAGE, label: 'Unknown', count: counts.get(UNKNOWN_VINTAGE) as number })
  }
  return chips
}

/**
 * Everything a search can match on one layer: its name, its DATASET's name,
 * its unit, its topic's plain-word label and its publisher.
 *
 * The topic label is in there for the same reason `searchLayers` has had it
 * since P5-64 — a researcher typing "housing" means the subject, and no layer
 * is named for it. The dataset's name is in there because a measure called
 * "Per 10k" is unsearchable on its own and its reader is looking for the
 * dataset it belongs to.
 */
export function searchTextOf(layer: BrowserLayer, byId: Map<string, BrowserLayer>): string {
  const topic = topicOf(layer, byId)
  const dataset = layer.parent ? byId.get(layer.parent)?.row.name : ''
  return [layer.row.name, dataset, layer.unit, topic ? topicLabel(topic) : '', layer.row.source]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

/** Does this layer match everything the reader has narrowed to — the search
 *  box aside, which is handled by the grouping so a matching MEASURE can
 *  bring its dataset's row along as context. */
function matchesFacets(layer: BrowserLayer, filters: BrowserFilters, now: number): boolean {
  if (filters.publicOnly && !layer.isPublic) return false
  if (filters.geometries.length && !filters.geometries.includes(layer.row.geometry ?? '')) return false
  if (filters.vintages.length) {
    const bucket = coversBucketId(layer.row.year ?? null, now) || UNKNOWN_VINTAGE
    if (!filters.vintages.includes(bucket)) return false
  }
  return true
}

/** One dataset row and the measures and roll-ups nested under it (DW-1). */
export interface DatasetNode {
  layer: BrowserLayer
  children: BrowserLayer[]
  /**
   * The dataset row is here only to say which dataset the matching measures
   * belong to — it did not match the search itself, and nothing about it is
   * what the reader asked for. The component renders it, un-highlighted, and
   * opens the group.
   */
  contextOnly: boolean
}

/** One topic's section: its words, its count and its dataset rows. */
export interface TopicGroup {
  id: string
  label: string
  /** The taxonomy's one line about what belongs here. '' for the unfiled
   *  group, which is a statement about our filing and not about a subject. */
  description: string
  /** Every layer under this heading, nested ones included — the number in
   *  "Water · 7". */
  count: number
  datasets: DatasetNode[]
}

/** The reading order: the taxonomy's own, then the unfiled group last. */
const TOPIC_ORDER: string[] = [...TOPICS.map(topic => topic.id), UNFILED_TOPIC]
const TOPIC_BY_ID = new Map(TOPICS.map(topic => [topic.id, topic]))

/**
 * The browser's whole shape, in one pass (DP-C2).
 *
 * Order of operations matters and is the ticket:
 *  1. saved views leave (DP-C5);
 *  2. the facets narrow — chips are a statement about the layer itself;
 *  3. the search narrows, and a matching MEASURE pulls its dataset's row in
 *     as context rather than floating free of it;
 *  4. what is left nests DW-1's way and groups by topic in taxonomy order.
 *
 * A dataset that matches keeps all its (facet-passing) measures nested, so
 * searching a dataset's name gives its whole shape. A dataset that does not
 * match keeps only the measures that do.
 *
 * One pass over ~250 rows, called from one computed. No per-row watcher: at
 * 250 rows that would be 250 reactive effects re-running on every keystroke.
 */
export function groupLayers(
  layers: readonly BrowserLayer[],
  filters: BrowserFilters,
  now: number,
): TopicGroup[] {
  const all = withoutSavedViews(layers)
  const byId = indexById(all)
  const needle = filters.query.trim().toLowerCase()
  const passes = all.filter(layer => matchesFacets(layer, filters, now))
  const hit = needle
    ? new Set(passes.filter(layer => searchTextOf(layer, byId).includes(needle)).map(l => l.row.id))
    : null

  // A measure is shown when it matched, or when its dataset did.
  const shown = passes.filter(layer => {
    if (!hit) return true
    if (hit.has(layer.row.id)) return true
    return !!layer.parent && hit.has(layer.parent)
  })

  /** A dataset row that did not match but has a matching measure: rendered as
   *  the heading its children need, nothing more. */
  const contextIds = new Set<string>()
  if (hit) {
    for (const layer of shown) {
      if (!layer.parent) continue
      if (!hit.has(layer.parent) && byId.has(layer.parent)) contextIds.add(layer.parent)
    }
  }

  const childrenOf = new Map<string, BrowserLayer[]>()
  const roots: BrowserLayer[] = []
  for (const layer of shown) {
    if (layer.parent && byId.has(layer.parent)) {
      const siblings = childrenOf.get(layer.parent) ?? []
      siblings.push(layer)
      childrenOf.set(layer.parent, siblings)
      continue
    }
    roots.push(layer)
  }
  // The context rows, which are not in `shown` by definition.
  const rootIds = new Set(roots.map(layer => layer.row.id))
  for (const id of contextIds) {
    if (rootIds.has(id)) continue
    const dataset = byId.get(id)
    if (dataset) roots.push(dataset)
  }

  const nodes = new Map<string, DatasetNode[]>()
  for (const layer of roots) {
    const group = groupIdOf(layer, byId)
    const list = nodes.get(group) ?? []
    list.push({
      layer,
      children: childrenOf.get(layer.row.id) ?? [],
      contextOnly: contextIds.has(layer.row.id) && !(hit?.has(layer.row.id) ?? false),
    })
    nodes.set(group, list)
  }

  return TOPIC_ORDER.filter(id => (nodes.get(id)?.length ?? 0) > 0).map(id => {
    const datasets = nodes.get(id) as DatasetNode[]
    const topic = TOPIC_BY_ID.get(id)
    return {
      id,
      label: topic?.label ?? UNFILED_LABEL,
      description: topic?.description ?? '',
      count: datasets.reduce((total, node) => total + 1 + node.children.length, 0),
      datasets,
    }
  })
}

/** Which groups a fresh browser opens with, in order: the ones holding
 *  something already selected, and — while a search is running — every group
 *  with a hit, because a result behind a collapsed heading is not a result. */
export function openGroupsFor(groups: readonly TopicGroup[], selected: readonly string[], searching: boolean): string[] {
  if (searching) return groups.map(group => group.id)
  const on = new Set(selected)
  return groups
    .filter(group =>
      group.datasets.some(node => on.has(node.layer.row.id) || node.children.some(child => on.has(child.row.id))),
    )
    .map(group => group.id)
}

/** Which dataset rows start open inside a group: the one whose measure is
 *  selected (`SetLayerList`'s own rule) or whose measure matched a search. */
export function openDatasetsFor(groups: readonly TopicGroup[], selected: readonly string[], searching: boolean): string[] {
  const on = new Set(selected)
  const out: string[] = []
  for (const group of groups) {
    for (const node of group.datasets) {
      if (!node.children.length) continue
      if (searching || node.contextOnly || node.children.some(child => on.has(child.row.id))) {
        out.push(node.layer.row.id)
      }
    }
  }
  return out
}

/**
 * "Try the Water group" — the half of an empty state that is worth reading.
 *
 * The taxonomy already says, in plain words, what belongs under each topic,
 * including the suggested tags: `wetlands` is one of Water's. So a search
 * that found no layer can still name the group most likely to hold what the
 * reader is after, from the vocabulary rather than from a guess. Null when
 * nothing in the taxonomy knows the word either, and then the empty state
 * says only what it can.
 */
export function searchHint(query: string): string | null {
  const needle = query.trim().toLowerCase()
  if (needle.length < 3) return null
  for (const topic of TOPICS) {
    const words = [topic.label, topic.description, ...topic.suggestedTags].join(' ').toLowerCase()
    if (words.includes(needle)) return topic.label
  }
  // A plural the reader typed and the taxonomy spells singular, or the other
  // way round — one character is worth trying before giving up on the word.
  const stem = needle.endsWith('s') ? needle.slice(0, -1) : `${needle}s`
  if (stem.length < 3) return null
  for (const topic of TOPICS) {
    const words = [topic.label, topic.description, ...topic.suggestedTags].join(' ').toLowerCase()
    if (words.includes(stem)) return topic.label
  }
  return null
}

// --- The map's own rows ----------------------------------------------------

/**
 * Which selection array a public layer is toggled through.
 *
 * Not the same question as which TOPIC it files under, and the two disagree:
 * `applyQueryState` routes a layer by searching the config arrays, and
 * `life_expectancy` is filed `health` in the registry while living in
 * `DEMOGRAPHIC_LAYERS`. DP-C4's drift was one answer being used for both
 * questions — the Lens hard-coded that layer into a "Demographics" block.
 * The registry's category decides the group; this decides the toggle.
 */
export type PublicChannel = 'demographic' | 'economic' | 'housing' | 'equity' | 'transportation'

/** The precomputed index, and its predecessor, which a saved view can still
 *  select. Both are the map's own default rather than one subject among
 *  fourteen, so both get their own switch above the browser and neither is a
 *  row inside it — two controls for one choropleth is the older defect. */
export const INDEX_LAYER_IDS: readonly string[] = ['combined_scores_v2', 'combined_scores']

/** The public map's layers with the channel each is toggled down, minus the
 *  index. One list, read by every surface that lists them. */
export const PUBLIC_MAP_ROWS: { id: string; channel: PublicChannel }[] = (
  [
    ['demographic', DEMOGRAPHIC_LAYERS],
    ['economic', ECONOMIC_LAYERS],
    ['housing', HOUSING_LAYERS],
    ['equity', EQUITY_LAYERS],
    ['transportation', TRANSPORTATION_LAYERS],
  ] as [PublicChannel, { id: string }[]][]
).flatMap(([channel, layers]) =>
  layers
    .filter(layer => !!LAYER_REGISTRY[layer.id] && !INDEX_LAYER_IDS.includes(layer.id))
    .map(layer => ({ id: layer.id, channel })),
)

/**
 * Everything a map can draw, as the browser lists it — the library's own
 * layers from the manifest the map already fetched, then the public ones.
 *
 * One builder for the pane's Lens and the New working set picker, which had
 * written the same two lists out separately and were already one dataset
 * apart. Nothing internal is written down in here: the names arrive on the
 * definitions, which arrive on the manifest (P5-5).
 *
 * `channel` is this module's word for "which of the host's toggles" —
 * `'internal'` for a shaded county or state layer, `'drawn'` for an overlay,
 * and the public layer's own array for the rest. The host reads it back off
 * the row it was handed.
 */
export function mapBrowserLayers(
  internal: readonly LayerDefinition[],
  drawn: readonly InternalFeatureLayer[],
  /** The swatch for a layer whose manifest declares no colour — the pane's
   *  own fallback, so a row lines up whatever the manifest says. */
  fallbackColor?: string,
): BrowserLayer[] {
  const out: BrowserLayer[] = []
  const paint = (row: RowLayer): RowLayer =>
    fallbackColor ? { ...row, color: row.color ?? fallbackColor } : row

  for (const def of internal) {
    out.push({
      row: paint(toRowLayer(def)),
      topic: topicForDefinition(def),
      parent: def.parent,
      origin: def.origin,
      channel: 'internal',
      unit: def.unit,
    })
  }
  for (const layer of drawn) {
    out.push({
      row: paint(toFeatureRowLayer(layer)),
      topic: layer.topic ?? null,
      channel: 'drawn',
    })
  }
  for (const { id, channel } of PUBLIC_MAP_ROWS) {
    const def = LAYER_REGISTRY[id]
    if (!def) continue
    out.push({
      row: paint(toRowLayer(def)),
      topic: topicForDefinition(def),
      isPublic: true,
      channel,
      unit: def.unit,
    })
  }
  return out
}

/** What an empty browser says. Never "No results": a reader who typed a word
 *  needs to know whether the word or the filters emptied the list. */
export function emptyStateFor(filters: BrowserFilters): string {
  const query = filters.query.trim()
  const narrowed = filters.geometries.length > 0 || filters.vintages.length > 0 || filters.publicOnly
  if (query) {
    const hint = searchHint(query)
    const lead = `No layers mention “${query}”`
    if (hint) return `${lead}. Try the ${hint} group.`
    return narrowed ? `${lead} under these filters. Try clearing them.` : `${lead}.`
  }
  if (narrowed) return 'No layers match these filters. Try clearing one.'
  return 'No layers to show.'
}
