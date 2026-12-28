<script setup lang="ts">
/**
 * The datasets browser (P6-3).
 *
 * One list of every dataset-shaped thing the library knows about, whether we
 * hold it, only index it, or draw it on the map:
 *
 *  - **held datasets** (`kind: dataset`) — a table in the bucket;
 *  - **indexed sources** (`kind: source`) — a dataset we point at, fetched on
 *    demand for a place;
 *  - **public map layers** — the registry the map draws from, which had no
 *    home in the knowledge base outside `/layers`;
 *  - **internal map layers** — a held dataset's own layer.
 *
 * The last of those is deliberately NOT a fourth row. An internal layer is a
 * held dataset with a `layer` block: listing both would put the same thing on
 * the page twice under two names, and pressing either opens the same entry.
 * So a held dataset that is also drawn carries a second **Map** badge and
 * needs no request of its own — `layerIdForEntry` reads the block's presence
 * off the list row the page already has. It is NOT also counted under the
 * "Public map" chip (UX audit 2026-11-27, rule B): the "Where it lives" row is
 * three buckets no row is in twice, so its counts sum to the list.
 *
 * Grouped by **Organization** (the default), **Topic**, **Type** or
 * **Geography**, because those are the four questions a researcher actually
 * arrives with: who publishes it, what is it about, what shape is it in, and
 * where does it apply. The choice is remembered per browser and can be
 * overridden by a link.
 *
 * P6-19 added the fourth. "What do we hold for Georgia?" is the most natural
 * question a place-based organization asks of its own library and the page
 * could not answer it — so a dataset covering several states is found under
 * each of their chips, while a NATIONWIDE one is under National and under no
 * single state's, which is what keeps the answer about Georgia.
 *
 * P7-1 added a fifth filter, and it is the only one that is not a property of
 * the row: **which working set a dataset is in**. A set is "these datasets,
 * together, for this purpose", so narrowing to one turns this page into that
 * project's sourcing checklist — *9 of 11 held, 2 could not be reached* — and
 * the progress line counts exactly the rows the chip opens, which is P6-23's
 * rule. The existing attention queues scoped to a set ARE the progress: there
 * is deliberately no second vocabulary for "this member needs work".
 *
 * DW-8/DW-9 added WHEN: a row's `when` text ("Data from 2019–2023" / "As of
 * October 2026") on the meta line, a Covers chip row bucketed on its END year
 * (this year and the two before it, five-year bands down to 2020, Older,
 * Unknown), and an "Ordered by" control beside Grouped by that sorts the same
 * rows newest-first instead of regrouping them — the one control on this page
 * that is a sort rather than a filter, and so is not a chip and leaves no pill.
 *
 * Every filter and the grouping ride in the URL, so any view of this page is
 * a link somebody can be sent. `group` is written even when it is the default:
 * without it, a colleague whose browser remembers "Topic" would open the link
 * grouped differently from the person who sent it.
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import GroupBy from '@/components/browse/GroupBy.vue'
import GroupedList from '@/components/browse/GroupedList.vue'
import FilterChips from '@/components/browse/FilterChips.vue'
import { organizationLabel, organizationParent } from '@/config/organizations'
import {
  browseQuery,
  facetsFor,
  groupRows,
  matchedFields,
  matchesAnyFilter,
  matchesFilter,
  matchesQuery,
  queryNames,
  queryValue,
  readBrowseReturn,
  readStoredChoice,
  relevanceRank,
  rememberBrowseReturn,
  resolveChoice,
  writeStoredChoice,
  NONE_VALUE,
  type Facet,
  type GroupKey,
} from '@/lib/browse'
import ArchiveSpread from '@/components/ArchiveSpread.vue'
import { SPREAD_GEOMETRIES, type SpreadGeometry, type SpreadRow } from '@/lib/archiveSpread'
import {
  coverageChipsOf,
  coverageGroupOf,
  coverageKeysOf,
  coverageOf,
  fetchCatalog,
  layerIdForEntry,
  organizationLabelOf,
  organizationOf,
  readinessLine,
  shapeLabelOf,
  shapeOf,
  sourceOf,
  topicLabelOf,
  topicOf,
  SOURCE_BADGE,
  type CatalogEntry,
  type Coverage,
} from '@/lib/libraryCatalog'
import { attentionKeysFor, attentionLabel, entryLandingHref, isNeedsALookKey, needsALookNote } from '@/lib/kb'
import { useAuth } from '@/composables/useAuth'
import {
  fetchWorkingSets,
  progressLine,
  workingSetIdsOf,
  workingSetKeysOf,
  workingSetPlaceHref,
  workingSetProgress,
  type WorkingSetSummary,
} from '@/lib/workingSets'
import NeedsALookNote from '@/components/browse/NeedsALookNote.vue'
import CurrentSetBar, { type StartFromThisPage } from '@/components/CurrentSetBar.vue'
import AddToSetControl from '@/components/AddToSetControl.vue'
import { useCurrentSet } from '@/composables/useCurrentSet'
import {
  layerAboutHref,
  layerOrganization,
  layerOrganizationLabel,
  publicLayerShapeLabel,
  publicLayers,
  PUBLIC_LAYER_COVERAGE,
  PUBLIC_LAYER_SHAPE,
} from '@/lib/publicLayers'
import { topicForLayerCategory, topicLabel, TOPIC_IDS } from '@/config/taxonomy'
import { MAP_BADGE, OUR_ARCHIVE_LABEL, PUBLIC_MAP_LABEL, ROW_LABELS, WHERE_CHOICES, whereLabel, type WhereId } from '@/config/browseLabels'
import { friendlyError } from '@/lib/errors'
import { coversBucketId, coversBuckets, coversEndYear, coversLabel, layerDatesOf, publishedLabel, resolveDates } from '@/lib/dataDates'

/** How this browser remembers the grouping you last chose. */
const GROUP_KEY = 'blo:datasets-group'
// The group buttons use the filter rows' own words (one axis, one name).
const GROUPS = [
  { id: 'organization', label: ROW_LABELS.publisher },
  { id: 'topic', label: ROW_LABELS.topic },
  { id: 'type', label: ROW_LABELS.type },
  { id: 'geography', label: ROW_LABELS.geography },
]
const GROUP_IDS = GROUPS.map(g => g.id)
const DEFAULT_GROUP = 'organization'

/**
 * DW-9/DP-C7: the result order, beside the grouping.
 *
 * `catalog` is today's behaviour and, like every value equal to the current
 * DEFAULT, is never written to the URL (`defaultOrderFor`, below) — a plain
 * visit to the page with no search has no `order=` in it. `relevance` is
 * DP-C7's addition and IS the default the moment a search is active: an
 * 18-hit search was scattering across eleven publisher headings with no way
 * to tell which hit was the good one, and ordering title-matches first (then
 * description, then everything else) is the fix that does not also force a
 * regrouping — "Grouped by: Publisher" stays exactly the choice it always
 * was.
 *
 * `catalog` keeps a real id (not `''`) so an explicit pick of it can be told
 * apart from "nothing chosen yet" even while a search makes `relevance` the
 * default — see `defaultOrderFor`.
 */
const ORDER_OPTIONS = [
  { id: 'catalog', label: 'Catalog order' },
  { id: 'relevance', label: 'Relevance' },
  { id: 'newest', label: 'Newest data first' },
]
const ORDER_IDS = ORDER_OPTIONS.map(o => o.id)

/** DP-C7: which order applies when nobody has chosen one — `relevance`
 *  while a search is active, `catalog` otherwise. The one function both
 *  `applyRoute` (reading a link) and the write-back watcher (deciding what
 *  counts as "nothing to write") call, so they cannot drift apart. */
function defaultOrderFor(hasQuery: boolean): string {
  return hasQuery ? 'relevance' : 'catalog'
}

/** DP-C7: the taxonomy's topics, as the one vocabulary `queryNames` checks a
 *  plain-word search against — built once, not per keystroke. */
const TOPIC_VOCAB: GroupKey[] = TOPIC_IDS.map(id => ({ id, label: topicLabel(id) }))

/** What a row is, whatever it came from. */
interface DatasetRow {
  key: string
  title: string
  href: string
  /** The badge that says where it lives: held, indexed, or drawn. */
  badge: string
  /** The readiness chip this row answers to. */
  readiness: 'held' | 'indexed' | 'layers'
  /** A held dataset that is also drawn on the map. */
  hasLayer: boolean
  /**
   * DP-C6/DP-C7: which of the four geometries this row draws as — `''` for
   * a row that does not draw at all. Read off the manifest's own layer block
   * (`county` when it does not say, `LibraryEntryView`'s own default) for a
   * held dataset, always `county` for a public map layer (every one of them
   * is a value per county — `PUBLIC_LAYER_SHAPE`'s own comment). The archive
   * spread's cells and its geometry facet both read this one field, so a
   * cell's count and the list it opens cannot disagree.
   */
  geometry: SpreadGeometry | ''
  organization: string
  organizationLabel: string
  topic: string
  topicLabel: string
  shape: string
  shapeLabel: string
  /** DW-1: how many other county measures this row's layer draws — the
   *  "+N measures" on the meta line, after the Type segment. 0 for a row
   *  with no layer block, no county geometry, or no extra measures — the
   *  pane's nested disclosure reads the same number off the same field. */
  measureCount: number
  /**
   * P6-19: where it applies, and the values its filter compares.
   *
   * The `coverage` object is the single field all three readers read — the
   * chips, the Geography heading and the filter. `coverageKeys` is the only
   * thing precomputed, because `passes` runs it for every row on every
   * keystroke, the same reason `attention` is carried rather than derived.
   */
  coverage: Coverage | null
  /** Where it applies, for the meta line: "National", "Georgia", "Several states". */
  coverageLabel: string
  coverageKeys: string[]
  /**
   * DW-8: when the data is from — `coversLabel`'s "Data from 2019–2023" /
   * "As of October 2026", falling back to `publishedLabel` for a row whose
   * only date is a release date. '' when the row says nothing at all, which
   * stays common: dates are still filling in across the catalog (DW-7).
   */
  when: string
  /**
   * DW-9: the END year of the `when` period — null for an unknown row. The
   * Covers facet buckets on this and "Newest data first" sorts on it; the
   * text in `when` is for a reader, this is for the filter and the sort.
   */
  coversYear: number | null
  /**
   * P7-1: the working sets this row is in, and the ids its filter compares.
   *
   * MULTI-VALUED like coverage — a dataset eleven projects depend on belongs
   * under all eleven chips — and carried on the row rather than recomputed,
   * for the same reason `attention` is: `passes` runs it for every row on
   * every keystroke.
   */
  workingSets: GroupKey[]
  workingSetIds: string[]
  /** The one line under the title — the readiness verdict, or what a layer
   *  measures. '' when there is nothing honest to say. */
  line: string
  /** Everything the text box searches. */
  search: string
  /**
   * DP-A9: the same text, field by field, so a hit can say where it matched.
   *
   * `search` is the join and stays the thing `matchesQuery` reads — one
   * lowercase pass per row per keystroke. These are for the ONE line under a
   * matching row, in the order a reader would want them read, and are only
   * walked while there is a query.
   */
  searchFields: { label: string; text: string }[]
  /**
   * P6-5: the admin queues this row is on (see `lib/kb`). Carried on the row
   * rather than recomputed, so `?attention=…` is one array lookup per row and
   * the list a queue opens is exactly the set its count came from. A registry
   * layer is on no queue — it has no manifest to be missing anything.
   */
  attention: string[]
  /** P6-33: which fields this row needs a look at — "no topic · no coverage".
   *  The per-row line that makes the collapse lossless. */
  needsALook: string
  /** P6-34: the row's own entry, for the Keep / Edit / Clear actions. Null for
   *  a public map layer, which has no manifest. */
  entry: CatalogEntry | null
}

/** The "Where it lives" row. The URL key stays `readiness` and the ids stay
 *  `held | indexed | layers`, because links to them exist; only the words
 *  changed (UX audit 2026-11-27). */
const READINESS_CHOICES = WHERE_CHOICES

const route = useRoute()
const router = useRouter()

/**
 * UX audit 2026-11-27, structural change 1. Two filter rows are on the page;
 * four are behind one control. Per visit, not in the URL — but a link that
 * arrives with a hidden row's filter set opens the fold (see `applyRoute`),
 * so what narrowed the list is never out of sight.
 */
const moreOpen = ref(false)
/** A phone shows one "Filters" button in place of all of them. */
const phoneFilters = ref(false)
/** Readiness and gap lines are inspectable, never on page load (Nick,
 *  2026-11-27). A queue (`?attention=`) is the one place they are the point. */
const detailsOn = ref(false)

const entries = ref<CatalogEntry[]>([])
/** P7-1. Loaded beside the catalog and allowed to fail on its own: a bucket
 *  that is briefly unhappy about working sets must not cost the datasets
 *  list, which is what this page is for. */
const workingSets = ref<WorkingSetSummary[]>([])
const loading = ref(true)
const error = ref('')

const q = ref('')
const readiness = ref('')
const organization = ref('')
const topic = ref('')
const type = ref('')
/** P6-19: one key for one chip row. It takes a state (`GA`), `national`, a
 *  scope word the chat may send (`multi-state`), or `none` — all answers to
 *  the one question "where does this apply?". */
const coverage = ref('')
/** P7-1: one working set's members, or `none` for the datasets no set names. */
const workingSet = ref('')
/** DW-9: one Covers bucket id (`coversBuckets`'/`coversBucketId`'s ids), or
 *  `none` for a row with no covers date at all. */
const covers = ref('')
/** DP-C6: one of the archive spread's four geometries, or `''` for no
 *  narrowing. Not its own chip row — the spread's cells are the one way to
 *  it today — but still a filter, so it still rides in the URL and shows as
 *  a removable pill like every other one. */
const geometry = ref('')
const group = ref(DEFAULT_GROUP)
/**
 * DW-9/DP-C7: the EXPLICIT order choice — from a link, or a press of the
 * control. `''` means "nothing chosen", which is what lets `order` below
 * fall through to whatever `defaultOrderFor` says for the search that is
 * active RIGHT NOW. A real id here (including `catalog`, which keeps its own
 * id rather than reusing `''`) is what lets picking "Catalog order" survive
 * even while a search would otherwise default to Relevance — `''` can only
 * ever mean "unset", never "the reader chose this".
 */
const explicitOrder = ref('')
/**
 * DW-9/DP-C7: `catalog` is today's behaviour; `newest` sorts by
 * `coversYear` descending before grouping; `relevance` (DP-C7) sorts by
 * which field a search hit answered in, title first — and is the DEFAULT
 * the instant a search is active, so an 18-hit search is no longer read in
 * whatever order the catalog happens to list it.
 *
 * A COMPUTED, not a plain ref: typing into the search box must flip the
 * default to `relevance` on the spot, not wait for a route round-trip.
 */
const order = computed(() => (ORDER_IDS.includes(explicitOrder.value) ? explicitOrder.value : defaultOrderFor(!!q.value)))
/** P6-5: not a chip — a link. The attention panel's rows open this page
 *  narrowed to one queue, and the only way out of it is Clear. */
const attention = ref('')

// --- The rows ----------------------------------------------------------------

/**
 * DP-C6: which of the four geometries a held dataset's layer block draws as.
 * `county` is the fallback when the block does not say, the same default
 * `LibraryEntryView`'s own layer summary already uses — so a reading here
 * and the one on the entry's own Map tab cannot disagree.
 */
function layerGeometryOf(entry: Pick<CatalogEntry, 'meta'>): SpreadGeometry {
  const raw = entry.meta?.layer
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const geometry = (raw as Record<string, unknown>).geometry
    if (geometry === 'point' || geometry === 'line' || geometry === 'state') return geometry
  }
  return 'county'
}

/** A held dataset or an indexed source, as a row. */
function rowForEntry(entry: CatalogEntry): DatasetRow {
  const held = entry.kind === 'dataset'
  const hasLayer = !!layerIdForEntry(entry)
  const source = sourceOf(entry)
  const organizationLabel = organizationLabelOf(entry)
  const topicId = topicOf(entry) ?? ''
  const shape = shapeOf(entry)
  // DW-8/DW-9: `covers` first — "Data from …" / "As of …" is the period the
  // data describes — and `published` only when there is no covers date at
  // all, so a row with just a release date still says something about when
  // it is from.
  const dates = resolveDates(entry.dates)
  const when = coversLabel(dates.covers) || publishedLabel(dates.published)
  // DP-A9: named, so a search hit can say which of them answered. The same
  // strings `search` is joined from, in a reader's order.
  const searchFields = [
    { label: 'name', text: `${entry.title} ${entry.slug}` },
    { label: 'description', text: typeof entry.meta.description === 'string' ? entry.meta.description : '' },
    { label: 'publisher', text: `${organizationLabel} ${source?.provider ?? ''}` },
    { label: 'topic', text: `${entry.category} ${topicLabelOf(entry)}` },
    { label: 'type', text: shapeLabelOf(entry) },
    {
      label: 'where it applies',
      text: [coverageChipsOf(entry).map(chip => chip.label).join(' '), entry.coverage?.label ?? ''].join(' '),
    },
    { label: 'tags', text: entry.tags.join(' ') },
  ]
  return {
    key: `${entry.kind}:${entry.slug}`,
    title: entry.title,
    // DP-A9: a held table lands on its rows, not on a paragraph nobody asked
    // for. Everything else still opens on its Overview.
    href: entryLandingHref(entry),
    badge: held ? OUR_ARCHIVE_LABEL : SOURCE_BADGE,
    readiness: held ? 'held' : 'indexed',
    hasLayer,
    geometry: hasLayer ? layerGeometryOf(entry) : '',
    organization: organizationOf(entry),
    organizationLabel,
    topic: topicId,
    topicLabel: topicLabelOf(entry),
    shape,
    shapeLabel: shapeLabelOf(entry),
    measureCount: entry.measureCount ?? 0,
    coverage: coverageOf(entry),
    coverageLabel: coverageGroupOf(entry).id ? coverageGroupOf(entry).label : '',
    coverageKeys: coverageKeysOf(entry),
    when,
    coversYear: coversEndYear(dates.covers),
    workingSets: workingSetKeysOf(entry.slug, workingSets.value),
    workingSetIds: workingSetIdsOf(entry.slug, workingSets.value),
    line: entry.readiness ? readinessLine(entry.readiness) : '',
    search: [
      entry.title,
      entry.slug,
      entry.category,
      entry.tags.join(' '),
      typeof entry.meta.description === 'string' ? entry.meta.description : '',
      source?.provider ?? '',
      organizationLabel,
      topicLabelOf(entry),
      shapeLabelOf(entry),
      // P6-19: so typing "georgia" finds the Georgia datasets, and typing a
      // state we only hold through a multi-state table finds that table.
      coverageChipsOf(entry)
        .map(chip => chip.label)
        .join(' '),
      entry.coverage?.label ?? '',
    ].join(' '),
    searchFields,
    attention: attentionKeysFor(entry),
    needsALook: needsALookNote(entry),
    entry,
  }
}

/** A public map layer, as a row. The registry has no readiness verdict — it
 *  is drawn, which is the whole answer — so the line is what it measures. */
function rowForLayer(layer: ReturnType<typeof publicLayers>[number]): DatasetRow {
  const organizationLabel = layerOrganizationLabel(layer)
  const topicId = topicForLayerCategory(layer.category) ?? ''
  const shapeLabel = publicLayerShapeLabel()
  // DW-8: a registry layer's `year` IS the period it describes (`layerDatesOf`'s
  // fallback), so every public layer gets a "Data from …" with no data entry.
  const dates = layerDatesOf(layer)
  const when = coversLabel(dates.covers) || publishedLabel(dates.published)
  return {
    key: `layer:${layer.id}`,
    title: layer.name,
    href: layerAboutHref(layer.id),
    badge: PUBLIC_MAP_LABEL,
    readiness: 'layers',
    hasLayer: true,
    // DP-C6: every public layer is a value per county (`PUBLIC_LAYER_SHAPE`'s
    // own comment) — never point, line or state.
    geometry: 'county',
    organization: layerOrganization(layer),
    organizationLabel,
    topic: topicId,
    topicLabel: topicId ? topicLabel(topicId) : '',
    shape: PUBLIC_LAYER_SHAPE,
    shapeLabel,
    // A registry layer has no `measures` of its own — the public map scores
    // it as one layer, with nothing nested under it.
    measureCount: 0,
    // P6-19 rule 5: a county value for every county in the country.
    coverage: PUBLIC_LAYER_COVERAGE,
    coverageLabel: PUBLIC_LAYER_COVERAGE.label,
    coverageKeys: coverageKeysOf({ coverage: PUBLIC_LAYER_COVERAGE }),
    when,
    coversYear: coversEndYear(dates.covers),
    // A registry layer has no catalog slug, so it is in no set — and it is
    // found by the "In no working set" chip, like any uncurated dataset.
    workingSets: workingSetKeysOf('', workingSets.value),
    workingSetIds: workingSetIdsOf('', workingSets.value),
    line: layer.description,
    search: [
      layer.name,
      layer.description,
      organizationLabel,
      topicId ? topicLabel(topicId) : '',
      shapeLabel,
      PUBLIC_LAYER_COVERAGE.label,
    ].join(' '),
    searchFields: [
      { label: 'name', text: layer.name },
      { label: 'description', text: layer.description },
      { label: 'publisher', text: organizationLabel },
      { label: 'topic', text: topicId ? topicLabel(topicId) : '' },
      { label: 'type', text: shapeLabel },
      { label: 'where it applies', text: PUBLIC_LAYER_COVERAGE.label },
    ],
    attention: [],
    needsALook: '',
    entry: null,
  }
}

const allRows = computed<DatasetRow[]>(() => [
  ...entries.value
    .filter(
      e =>
        (e.kind === 'dataset' || e.kind === 'source') &&
        e.status !== 'archived' &&
        // A replicated source's held copy IS the row to browse — showing the
        // source too would put the same data on the page twice, unlinked, so
        // a source with `replicatedTo` is dropped rather than badged.
        !(e.kind === 'source' && e.replicatedTo),
    )
    .map(rowForEntry),
  ...publicLayers().map(rowForLayer),
])

/**
 * DP-C6: every row this page knows about, reduced to the three
 * facts the archive spread reads — off `allRows`, not `visibleRows`: the
 * grid only shows while nothing is filtered (`hasFilters` is false below),
 * at which point the two sets are the same rows anyway, and reading the
 * wider one keeps the grid honest the instant a filter is cleared.
 *
 * A row's `geometry` — `''` unless `hasLayer`, whatever its `readiness` — is
 * deliberately what puts it in a cell: a public map layer draws too, and its topic and geometry are the
 * same two things the cells and the geometry filter compare a row against.
 * Counting only the archive's own datasets here would make a cell's number
 * disagree with what clicking it turns up the moment a topic the map itself
 * covers (People, Jobs and income, Housing, …) also has a public layer —
 * which is exactly the thing DP-C7 says a count must never do.
 *
 * RF-2: rows that do not draw are passed too. They are in no cell, but they
 * are in the data-years bar, because topic + Covers — what a segment
 * applies — finds them.
 */
const spreadRows = computed<SpreadRow[]>(() =>
  allRows.value.map(row => ({ topic: row.topic, geometry: row.geometry, coversYear: row.coversYear })),
)

/** DP-C6: a cell applies both facets at once; a topic label applies only
 *  the topic, leaving whatever geometry (if any) was already chosen. */
function onSpreadCell(topicId: string, geometryId: SpreadGeometry): void {
  topic.value = topicId
  geometry.value = geometryId
}
function onSpreadTopic(topicId: string): void {
  topic.value = topicId
}
/** RF-2: a bar segment applies its row's topic and its period — the Covers
 *  facet's own value, "Not stated" included. */
function onSpreadVintage(topicId: string, coversId: string): void {
  topic.value = topicId
  covers.value = coversId
}

// --- Filtering ---------------------------------------------------------------

/** Where a row lives is one thing. "Public map" is the registry's own layers;
 *  an archive dataset the map can also draw stays under "Our archive" and
 *  says "Map" on its row (rule B: a bucket is exclusive, or it is a badge). */
function matchesReadiness(row: DatasetRow, filter: string): boolean {
  if (!filter) return true
  return row.readiness === filter
}

/** Every filter but one. Counting a chip's rows with that chip's own filter
 *  applied would make every count either the whole list or zero. */
function passes(row: DatasetRow, skip: string): boolean {
  if (attention.value && !row.attention.includes(attention.value)) return false
  if (skip !== 'q' && !matchesQuery(row.search, q.value)) return false
  if (skip !== 'readiness' && !matchesReadiness(row, readiness.value)) return false
  if (skip !== 'organization' && !matchesFilter(publisherOf(row).id, organization.value)) return false
  if (skip !== 'topic' && !matchesFilter(row.topic, topic.value)) return false
  if (skip !== 'type' && !matchesFilter(row.shape, type.value)) return false
  // P6-19: ANY of the row's coverage values, because a row can be under
  // several state chips at once. The same values the chips are counted from.
  if (skip !== 'coverage' && !matchesAnyFilter(row.coverageKeys, coverage.value)) return false
  // P7-1: ANY of the sets the row is in, counted off the same values.
  if (skip !== 'workingSet' && !matchesAnyFilter(row.workingSetIds, workingSet.value)) return false
  // DW-9: one bucket, the same convention as every other single-valued row.
  if (skip !== 'covers' && !matchesFilter(byCovers(row).id, covers.value)) return false
  // DP-C6: the archive spread's own filter — a row that does not draw at
  // all never matches a chosen geometry, the same "''" convention.
  if (skip !== 'geometry' && !matchesFilter(row.geometry, geometry.value)) return false
  return true
}

const visibleRows = computed(() => allRows.value.filter(row => passes(row, '')))

/**
 * DW-9/DP-C7: "Newest data first" and "Relevance" — both a stable sort
 * applied BEFORE grouping so a group's own rows read in that order too.
 * `Array.prototype.sort` has been a stable sort since ES2019, which is what
 * "ties keep catalog order" relies on for both: two rows with the same year
 * (or both unknown), or two rows that matched in the same field (or neither
 * matched at all), come back in the order `visibleRows` already had them.
 */
const orderedRows = computed(() => {
  if (order.value === 'newest') {
    return [...visibleRows.value].sort((a, b) => {
      if (a.coversYear === b.coversYear) return 0
      if (a.coversYear === null) return 1
      if (b.coversYear === null) return -1
      return b.coversYear - a.coversYear
    })
  }
  if (order.value === 'relevance') {
    return [...visibleRows.value].sort(
      (a, b) => relevanceRank(a.searchFields, q.value) - relevanceRank(b.searchFields, q.value),
    )
  }
  return visibleRows.value
})

/**
 * The publisher a row is filed under (P6-25).
 *
 * A sub-unit is filed under its parent agency: the spec's own example groups
 * `USDA · 6`, not four shards of two. `organizationParent` was modelled in
 * P6-1 and then called from nowhere, so USDA arrived as four groups that each
 * sank down the count-sorted order. Unknown free text has no parent and is
 * left exactly as it was written. The ROW still names its sub-unit — only the
 * heading and the chip roll up — and the sub-unit label stays in the row's
 * search text, so "NASS" still finds it.
 */
function publisherOf(row: DatasetRow): GroupKey {
  const parent = row.organization ? organizationParent(row.organization) : null
  if (parent) return { id: parent, label: organizationLabel(parent) }
  return { id: row.organization, label: row.organizationLabel || 'No publisher' }
}

const byOrganization = (row: DatasetRow): GroupKey => publisherOf(row)
const byTopic = (row: DatasetRow): GroupKey => ({ id: row.topic, label: row.topicLabel || 'No topic' })
const byType = (row: DatasetRow): GroupKey => ({ id: row.shape, label: row.shapeLabel || 'No type' })
/**
 * P6-19. The CHIPS are multi-valued (a four-state table is under four of
 * them); the HEADING cannot be, or a row would be counted four times in a
 * list of twelve — so `coverageGroupOf` picks the one that reads best: the
 * state's own name when one state names it, "Several states" when more do.
 * Both read the row's single `coverage` field, which is what keeps the
 * Georgia heading and the Georgia chip the same thing.
 */
const byCoverage = (row: DatasetRow): GroupKey[] => coverageChipsOf(row)
const byWorkingSet = (row: DatasetRow): GroupKey[] => row.workingSets
const byGeography = (row: DatasetRow): GroupKey => coverageGroupOf(row)

/**
 * DW-9: the current year, read once per load — not per row, and not read
 * directly in `coversBuckets`/`coversBucketId`, so a test can pin it. The
 * Covers row's buckets are fixed for the life of the page: a visit spanning
 * midnight on New Year's Eve is not a case worth chasing.
 */
const now = new Date().getFullYear()
const coversBucketList = coversBuckets(now)

/**
 * DP-A9: the bucket for a row that says nothing about when its data is from.
 *
 * It carries `NONE_VALUE` as its ID, not `''`, and that is the whole fix.
 * `FilterChips` hides an empty-id facet until it is the chosen value — right
 * for "No topic", which is a gap in the catalogue — but two thirds of the
 * library has no covers date, so the Covers row offered 2026 · 5 and 2025 · 2
 * over a list of eighteen and eleven rows were in no bucket a reader could
 * see (live walkthrough, 2026-12-11). Giving it a real id makes it a value
 * like any other, so the counts across the row sum to the result count.
 *
 * The URL value does not change (`covers=none`, which is what `FilterChips`
 * already wrote for the hidden chip) and `matchesFilter` still reads it as
 * "the rows with no value at all" — the row's own bucket id stays `''`.
 */
const NOT_STATED_LABEL = 'Not stated'

/** DW-9: which Covers bucket a row is under — `''`, the shared "no value"
 *  convention, for a row with no covers date at all. */
function byCovers(row: DatasetRow): GroupKey {
  const id = coversBucketId(row.coversYear, now)
  if (!id) return { id: '', label: NOT_STATED_LABEL }
  return { id, label: coversBucketList.find(b => b.id === id)?.label ?? id }
}

const groupKeyOf = computed(() =>
  group.value === 'topic' ? byTopic : group.value === 'type' ? byType : group.value === 'geography' ? byGeography : byOrganization,
)

const groups = computed(() => groupRows(orderedRows.value, groupKeyOf.value))

const readinessFacets = computed(() => {
  const rows = allRows.value.filter(row => passes(row, 'readiness'))
  return READINESS_CHOICES.map(choice => ({
    ...choice,
    count: rows.filter(row => matchesReadiness(row, choice.id)).length,
  })).filter(facet => facet.count > 0 || facet.id === readiness.value)
})
const organizationFacets = computed(() =>
  facetsFor(allRows.value, allRows.value.filter(row => passes(row, 'organization')), byOrganization, organization.value),
)
const topicFacets = computed(() => facetsFor(allRows.value, allRows.value.filter(row => passes(row, 'topic')), byTopic, topic.value))
const typeFacets = computed(() => facetsFor(allRows.value, allRows.value.filter(row => passes(row, 'type')), byType, type.value))
const coverageFacets = computed(() =>
  facetsFor(allRows.value, allRows.value.filter(row => passes(row, 'coverage')), byCoverage, coverage.value),
)
/**
 * DW-9. NOT `facetsFor` — the Covers row is an ORDINAL axis (newest to
 * oldest), not a nominal one, so it does not take `facetsFor`'s
 * count-then-name order. Every year bucket shows regardless of its count,
 * same as a date-range picker would — and so does "Not stated" (DP-A9): the
 * buckets are a complete partition of the result, so the counts across the
 * row sum to the result count.
 */
const coversFacets = computed<Facet[]>(() => {
  const rows = allRows.value.filter(row => passes(row, 'covers'))
  const counts = new Map<string, number>()
  for (const row of rows) {
    const id = byCovers(row).id
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return [
    ...coversBucketList.map(bucket => ({ id: bucket.id, label: bucket.label, count: counts.get(bucket.id) ?? 0 })),
    { id: NONE_VALUE, label: NOT_STATED_LABEL, count: counts.get('') ?? 0 },
  ]
})
/** P7-1. `facetsFor` keeps the chosen chip visible at its true count of 0,
 *  which matters more here than anywhere: a set whose last member was just
 *  filed out from under the other filters must still be un-narrowable. */
const workingSetFacets = computed(() =>
  facetsFor(allRows.value, allRows.value.filter(row => passes(row, 'workingSet')), byWorkingSet, workingSet.value),
)

/**
 * P7-1: the set this page is narrowed to, and how its sourcing is going.
 *
 * Counted off the SET's own member list rather than off the visible rows, so
 * the denominator is what the set NAMES — a set of eleven whose twelfth member
 * was archived reads "9 of 11 held · 1 no longer in the library", not a tidy
 * ten. That is the honest number and the one worth acting on.
 */
const narrowedSet = computed<WorkingSetSummary | null>(
  () => workingSets.value.find(set => set.slug === workingSet.value) ?? null,
)
const setProgress = computed(() =>
  narrowedSet.value ? progressLine(workingSetProgress(narrowedSet.value, entries.value)) : '',
)

/** The banner's words while the page is narrowed to one queue. */
const queueLabel = computed(() => attentionLabel(attention.value))

/**
 * How many of this queue's rows are in the OTHER browser.
 *
 * P6-23's invariant is that a count never disagrees with the list it opens,
 * and `attentionHref` can only send a queue to ONE browser — it picks by
 * majority. P6-33's roll-up mixes datasets and documents, so the list has to
 * account for the difference and offer the way to it rather than silently
 * showing fewer rows than the panel counted.
 */
const elsewhere = computed(() => {
  if (!attention.value) return 0
  return entries.value.filter(
    entry =>
      entry.status !== 'archived' &&
      entry.kind !== 'dataset' &&
      entry.kind !== 'source' &&
      attentionKeysFor(entry).includes(attention.value),
  ).length
})

/**
 * DP-A9: who the editorial backlog is FOR.
 *
 * "no answers line · no period covered · answers unverified" is a worklist,
 * and printing it to a reader who cannot act on it teaches them the library
 * is broken (DP-C7's rule, found again on the live walkthrough). An admin is
 * the editor here — the role the server sends on `/api/me` — so the gap line
 * and the Keep / Edit / Clear actions are theirs. The readiness line stays
 * for everyone: "Ready as: dataset · Place report: runs" is what the row can
 * DO, which is a reader's question.
 */
const { internalUser } = useAuth()
const isAdmin = computed(() => internalUser.value?.role === 'admin')

// --- DP-B5 / DP-B6: into the set you are working in ------------------------

const { current, refresh: refreshSets } = useCurrentSet()

/**
 * What one card would put into a set.
 *
 * Two shapes, because this list has two kinds of row: a held dataset or an
 * indexed source is a CATALOG SLUG, and a public map layer has no manifest
 * at all (`row.entry` is null) and is a LAYER ID — carried in the row key as
 * `layer:<id>`, which is the only place this page has it. Both are things a
 * set can hold, so both are offered rather than the second being quietly
 * unaddable.
 */
function setTargetOf(row: DatasetRow): { datasets: string[]; layers: string[]; names: string[] } {
  if (row.entry) return { datasets: [row.entry.slug], layers: [], names: [row.title] }
  if (row.key.startsWith('layer:')) {
    return { datasets: [], layers: [row.key.slice('layer:'.length)], names: [row.title] }
  }
  return { datasets: [], layers: [], names: [] }
}

/** Ticked cards, by row key. A `Set` of keys rather than of rows: a filter
 *  keystroke rebuilds every row object, and a selection that was holding the
 *  old ones would quietly empty. */
const picked = ref(new Set<string>())

function togglePick(row: DatasetRow): void {
  const next = new Set(picked.value)
  if (next.has(row.key)) next.delete(row.key)
  else next.add(row.key)
  picked.value = next
}

/** The ticked rows, resolved against the rows that are actually on the page.
 *  A card that has been filtered away is not added: the count the bar shows
 *  and the things it adds have to be the same set (P6-23's rule). */
const pickedRows = computed(() => {
  const want = picked.value
  return groups.value.flatMap(group => group.rows.filter((row: DatasetRow) => want.has(row.key)))
})

const pickedTargets = computed(() => {
  const datasets: string[] = []
  const datasetNames: string[] = []
  const layers: string[] = []
  const layerNames: string[] = []
  for (const row of pickedRows.value) {
    const target = setTargetOf(row)
    datasets.push(...target.datasets)
    layers.push(...target.layers)
    if (target.datasets.length) datasetNames.push(...target.names)
    if (target.layers.length) layerNames.push(...target.names)
  }
  return { datasets, datasetNames, layers, layerNames }
})

/** The ticked cards have gone in, so the ticks have done their job. The
 *  picker's own list is refreshed (its counts just changed); the catalog is
 *  NOT reloaded, for the reason the per-card control's comment gives. */
function onPickedAdded(): void {
  picked.value = new Set()
  void refreshSets()
}

/**
 * "Start a set from this page", from the finder.
 *
 * Only when something is TICKED: a set started from an unfiltered list of
 * everything would be a set of everything, and a set started from nothing
 * would be empty. What is ticked is the one thing on this page a reader has
 * actually chosen.
 */
const startSetFromPicks = computed<StartFromThisPage | null>(() => {
  const rows = pickedRows.value
  if (rows.length === 0) return null
  const names = rows.map(row => row.title)
  return {
    name: names.length <= 2 ? names.join(' · ') : `${names[0]} and ${names.length - 1} more`,
    datasets: pickedTargets.value.datasets,
    layers: pickedTargets.value.layers,
  }
})

/** P6-33/P6-34: the field detail and its actions belong on the list that
 *  queue opens, and nowhere else — a browse list is not a place to be asked
 *  to decide things. */
const showNeedsALook = computed(() => isNeedsALookKey(attention.value) && isAdmin.value)

const showDetails = computed(() => detailsOn.value || !!attention.value)

/**
 * DP-C7: why the topic chip is smaller than the search.
 *
 * Searching "water" returned eighteen rows while the Topic row offered
 * `Water · 6`, and nothing on the page said why — the search reads every
 * field a row has, the topic is one curated value. So whenever a search is
 * active the result line names how many rows it found; when the plain-word
 * query itself IS a topic's id or label ("water" names the Water topic;
 * "water rights" names none), it also says how many of those are actually
 * filed under it, and offers that topic as a chip right beside the sentence.
 *
 * `mention` is `passes(row, 'topic')` — the rows the search (and every OTHER
 * filter) leaves with the topic chip itself lifted, the same function the
 * Topic facet is counted from, so this can never disagree with it. `about`
 * is counted off that same set, which is deliberate: the sentence explains
 * what the SEARCH WORD means, not whatever topic chip the reader happens to
 * have chosen separately.
 */
const searchTopicMatch = computed(() => (q.value ? queryNames(q.value, TOPIC_VOCAB) : ''))

interface SearchExplain {
  text: string
  topicId: string
  topicLabel: string
}

const searchExplain = computed<SearchExplain | null>(() => {
  if (!q.value) return null
  const mentionRows = allRows.value.filter(row => passes(row, 'topic'))
  const mention = mentionRows.length
  const topicId = searchTopicMatch.value
  if (!topicId) return { text: `${mention} mention “${q.value}”`, topicId: '', topicLabel: '' }
  const about = mentionRows.filter(row => row.topic === topicId).length
  return {
    text: `${mention} mention “${q.value}” · ${about} ${about === 1 ? 'is' : 'are'} about it`,
    topicId,
    topicLabel: topicLabel(topicId),
  }
})

/** The spread's own chip beside the explain sentence: apply the topic it
 *  names, or lift it again on a second press. */
function toggleSearchTopic(): void {
  const id = searchExplain.value?.topicId
  if (!id) return
  topic.value = topic.value === id ? '' : id
}

/** DP-A9: which of a matching row's fields the search found its words in —
 *  "matched in: description". Only while there is a search: with no query
 *  there is no hit to explain. */
function matchedIn(row: DatasetRow): string {
  if (!q.value) return ''
  const fields = matchedFields(row.searchFields, q.value)
  return fields.length ? `matched in: ${fields.join(', ')}` : ''
}

/** How many rows the fold hides — the working-set row only exists with a set. */
const hiddenRowCount = computed(() => 4 + (workingSets.value.length ? 1 : 0))

/** The chosen value's own words, for the summary pill. */
function labelFor(facets: Facet[], value: string): string {
  return facets.find(facet => (facet.id || NONE_VALUE) === value)?.label ?? value
}

/** Every chip filter in force, as a removable pill on the result line — so a
 *  filter behind the fold is never invisible. */
const activePills = computed(() => {
  const pills: { key: string; label: string; clear: () => void }[] = []
  if (readiness.value) pills.push({ key: 'readiness', label: whereLabel(readiness.value as WhereId), clear: () => (readiness.value = '') })
  if (organization.value) {
    pills.push({ key: 'organization', label: labelFor(organizationFacets.value, organization.value), clear: () => (organization.value = '') })
  }
  if (topic.value) pills.push({ key: 'topic', label: labelFor(topicFacets.value, topic.value), clear: () => (topic.value = '') })
  if (type.value) pills.push({ key: 'type', label: labelFor(typeFacets.value, type.value), clear: () => (type.value = '') })
  if (coverage.value) pills.push({ key: 'coverage', label: labelFor(coverageFacets.value, coverage.value), clear: () => (coverage.value = '') })
  if (covers.value) pills.push({ key: 'covers', label: labelFor(coversFacets.value, covers.value), clear: () => (covers.value = '') })
  if (workingSet.value) {
    pills.push({ key: 'workingSet', label: labelFor(workingSetFacets.value, workingSet.value), clear: () => (workingSet.value = '') })
  }
  // DP-C6: the archive spread's own filter has no chip row of its own, so
  // this pill is the only place its words and its way out live.
  if (geometry.value) {
    pills.push({
      key: 'geometry',
      label: SPREAD_GEOMETRIES.find(g => g.id === geometry.value)?.label ?? geometry.value,
      clear: () => (geometry.value = ''),
    })
  }
  return pills
})

const hasFilters = computed(
  () =>
    !!(
      q.value ||
      readiness.value ||
      organization.value ||
      topic.value ||
      type.value ||
      coverage.value ||
      covers.value ||
      workingSet.value ||
      geometry.value ||
      attention.value
    ),
)

function clearFilters(): void {
  q.value = ''
  readiness.value = ''
  organization.value = ''
  topic.value = ''
  type.value = ''
  geometry.value = ''
  coverage.value = ''
  covers.value = ''
  workingSet.value = ''
  attention.value = ''
}

// --- The URL -----------------------------------------------------------------

/** The URL is the truth on arrival, and on every later navigation (the back
 *  button, a link pressed inside the page). The remembered grouping only
 *  answers when the URL says nothing. */
function applyRoute(): void {
  q.value = queryValue(route.query, 'q')
  readiness.value = queryValue(route.query, 'readiness')
  organization.value = queryValue(route.query, 'organization')
  topic.value = queryValue(route.query, 'topic')
  type.value = queryValue(route.query, 'type')
  // P6-19: `state=GA` is the server's and MCP's spelling of the same filter,
  // honoured here so a link from the chat opens the page it describes.
  coverage.value = queryValue(route.query, 'coverage') || queryValue(route.query, 'state')
  // DW-9: the Covers row lives in the fold too, so a link naming it has to
  // open the fold the same way a publisher or a type chip already does.
  covers.value = queryValue(route.query, 'covers')
  workingSet.value = queryValue(route.query, 'workingSet')
  // DP-C6: the spread's cells write this one, same as any other filter.
  geometry.value = queryValue(route.query, 'geometry')
  attention.value = queryValue(route.query, 'attention')
  if (organization.value || type.value || coverage.value || covers.value || workingSet.value) moreOpen.value = true
  group.value = resolveChoice(
    queryValue(route.query, 'group'),
    readStoredChoice(GROUP_KEY, GROUP_IDS, DEFAULT_GROUP),
    GROUP_IDS,
    DEFAULT_GROUP,
  )
  // DW-9/DP-C7: a link wins, like every other filter — but only a recognised
  // value; anything else is "nothing explicit", which is what lets `order`
  // fall through to the DEFAULT for whatever `q` this same route named above
  // (`relevance` while it searches, `catalog` otherwise) rather than a
  // silent 404.
  const fromUrl = queryValue(route.query, 'order')
  explicitOrder.value = ORDER_IDS.includes(fromUrl) ? fromUrl : ''
}

applyRoute()
watch(() => route.query, applyRoute)

// Writing back is `replace`, not `push`: narrowing a list is not a place in
// history, and a Back press should leave the page rather than undo a chip.
watch([q, readiness, organization, topic, type, coverage, covers, workingSet, geometry, attention, group, explicitOrder], () => {
  void router.replace({
    query: browseQuery({
      q: q.value,
      readiness: readiness.value,
      organization: organization.value,
      topic: topic.value,
      type: type.value,
      coverage: coverage.value,
      covers: covers.value,
      workingSet: workingSet.value,
      geometry: geometry.value,
      attention: attention.value,
      group: group.value,
      // DP-C7: ONLY an explicit pick is written — a plain visit, and a
      // search that is happy with the relevance default, both keep a bare
      // `order=`-less URL. An explicit pick (including explicitly picking
      // "Catalog order" WHILE a search is active) still survives a reload,
      // because `catalog` keeps its own id rather than reusing `''`.
      order: explicitOrder.value,
    }),
  })
})

/** Only a press remembers. Opening somebody else's link is a visit, not a
 *  change of mind about how you like to read this page. */
function pickGroup(next: string): void {
  group.value = next
  writeStoredChoice(GROUP_KEY, next)
}

/** DW-9: not remembered — only the grouping is. A link that names an order
 *  is a visit to read it that way, same as every other filter. */
function pickOrder(next: string): void {
  explicitOrder.value = ORDER_IDS.includes(next) ? next : ''
}

// --- Loading -----------------------------------------------------------------

/** The whole catalog, archived rows included — the one query every internal
 *  page shares (P5-89), so this page usually costs no request at all. */
async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  // P7-1: the sets are ONE FILTER ROW; the catalog IS the page. So the list
  // never waits on them and never fails with them — a bucket that is briefly
  // unhappy about working sets costs the chip row and nothing else. (Awaiting
  // both together held the whole list behind the slower of the two, which is
  // the wrong trade for a filter.)
  void fetchWorkingSets()
    .then(sets => {
      workingSets.value = sets
    })
    .catch(() => {
      workingSets.value = []
    })
  try {
    entries.value = await fetchCatalog({ archived: true }, fresh => {
      entries.value = fresh
    })
  } catch (err: unknown) {
    error.value = friendlyError(err, 'The datasets did not load. Try again in a moment.')
  } finally {
    loading.value = false
  }
}

// --- DP-A5: leaving this list, and coming back to it -------------------------
//
// "← Datasets" on an entry page was a hard link to `/datasets`, so one press
// threw away the search, every chip, the grouping, the order and the scroll.
// The set page's open-in-place is the model: leaving and coming back should
// cost nothing. The mechanism is `lib/browse`'s per-tab note of where this
// list was — see there for why it is not in the URL.

/** This browser's own route: the key the remembered place is filed under, and
 *  the path an entry page's back link falls back to. */
const LIST_PATH = '/datasets'

/** The list's own box — the cards are looked for inside it rather than in the
 *  document, so this page can only ever scroll a card of its own. */
const panelEl = ref<HTMLElement | null>(null)

/**
 * Where this list is right now, written down on the way out.
 *
 * A row's own press is the only exit that can say WHICH row, which is the
 * half a scroll offset cannot survive: the list may have reloaded, regrouped
 * or re-filtered by the time the reader comes back, and "put that card under
 * my eye" is what they actually want.
 */
function rememberPlace(row: DatasetRow): void {
  rememberBrowseReturn(LIST_PATH, { path: route.fullPath, scrollY: window.scrollY, rowKey: row.key })
}

/**
 * …and read back on the way in.
 *
 * Only when the URL IS the remembered one. `LibraryEntryView`'s back link is
 * the one thing that produces that URL (`browseReturnHref`), so arriving at
 * exactly it is the signal that this is a return rather than a visit — a
 * fresh press of Datasets in the nav, or a colleague's link, opens at the top
 * of its own list. (The one overlap is a reader who left the BARE list and
 * then comes back to the bare list from the nav: they get their card put back
 * under their eye, which is the page they left either way.)
 *
 * The card wins over the offset when it is still on the page; the offset is
 * the fallback for a row that has since filtered out.
 */
async function restorePlace(): Promise<void> {
  const place = readBrowseReturn(LIST_PATH)
  if (!place || place.path !== route.fullPath) return
  await nextTick()
  const cards = panelEl.value?.querySelectorAll<HTMLElement>('[data-row-key]') ?? []
  const card = place.rowKey ? [...cards].find(el => el.dataset.rowKey === place.rowKey) : null
  if (card) card.scrollIntoView({ block: 'center' })
  else if (place.scrollY) window.scrollTo(0, place.scrollY)
}

onMounted(async () => {
  await load()
  await restorePlace()
})
</script>

<template>
  <div class="datasets-view blo-page">
    <div ref="panelEl" class="datasets-panel blo-page-reading">
      <header class="datasets-header">
        <h1>Datasets</h1>
        <!-- DP-B5: which set this reader is working in, so every "Add to …"
             below names it and the picker that any of them can open has one
             home on this page. Renders nothing at all when logged out. -->
        <CurrentSetBar slim testid="datasets-current-set" :start-from="startSetFromPicks" />
      </header>
      <p class="lede">Tables in our archive, external sources we look up when asked, and the public map’s layers.</p>

      <input
        v-model="q"
        type="search"
        class="search-input"
        placeholder="Search datasets by name, publisher or subject…"
        aria-label="Search the datasets"
        data-testid="datasets-search"
      />

      <button
        type="button"
        class="blo-act blo-filters-toggle"
        :aria-expanded="phoneFilters"
        aria-controls="datasets-filters"
        data-testid="phone-filters"
        @click="phoneFilters = !phoneFilters"
      >{{ phoneFilters ? 'Hide filters' : activePills.length ? `Filters (${activePills.length} on)` : 'Filters' }}</button>

      <!-- Every row says what it filters and resets with one word (UX audit
           2026-11-27, rule A). Two rows are on the page — the two with the
           most discriminating power — and the rest are behind one control
           (structural change 1), so the first dataset is on the first screen. -->
      <div id="datasets-filters" class="filters" :class="{ 'blo-filters--closed': !phoneFilters }">
        <FilterChips
          v-model="readiness"
          :facets="readinessFacets"
          :heading="ROW_LABELS.where"
          label="Filter by where it lives"
          data-testid="readiness-chips"
        />
        <FilterChips v-model="topic" :limit="5" :facets="topicFacets" :heading="ROW_LABELS.topic" label="Filter by topic" data-testid="topic-chips" />
        <div class="filter-tools">
          <!-- DP-C6: the subjects as a grid, one press away. -->
          <ArchiveSpread
            v-if="!loading && !error"
            :rows="spreadRows"
            :now="now"
            :collapsed="hasFilters"
            @select-cell="onSpreadCell"
            @select-topic="onSpreadTopic"
            @select-vintage="onSpreadVintage"
          />
          <button
            type="button"
            class="blo-act more-filters"
            :aria-expanded="moreOpen"
            aria-controls="datasets-more-filters"
            data-testid="more-filters"
            @click="moreOpen = !moreOpen"
          >
            {{ moreOpen ? 'Fewer filters' : `More filters (${hiddenRowCount})` }}
          </button>
          <div v-if="moreOpen" id="datasets-more-filters" class="more-filters-rows" data-testid="more-filters-rows">
            <FilterChips
              v-model="organization"
              :facets="organizationFacets"
              :heading="ROW_LABELS.publisher"
              label="Filter by publisher"
              data-testid="organization-chips"
            />
            <FilterChips v-model="type" :facets="typeFacets" :heading="ROW_LABELS.type" label="Filter by type" data-testid="type-chips" />
            <FilterChips
              v-model="coverage"
              :facets="coverageFacets"
              :heading="ROW_LABELS.geography"
              label="Filter by geography"
              data-testid="coverage-chips"
            />
            <!-- DW-9: when the data is FROM, not when it was fetched — newest
                 three years, then five-year bands down to 2020, then Older. -->
            <FilterChips
              v-model="covers"
              :facets="coversFacets"
              :heading="ROW_LABELS.covers"
              label="Filter by when the data is from"
              data-testid="covers-chips"
            />
            <!-- P7-1. Only drawn once there is a set to press: a chip row offering
                 nothing but "All" is a control that does nothing. -->
            <FilterChips
              v-if="workingSets.length"
              v-model="workingSet"
              :facets="workingSetFacets"
              :heading="ROW_LABELS.workingSet"
              label="Filter by set"
              data-testid="working-set-chips"
            />
          </div>
        </div>
      </div>

      <!-- P7-1: narrowed to one set, so this page is that project's sourcing
           checklist. The counts come off the set's own member list, which is
           what the chip opened — so the line and the list agree. -->
      <p v-if="narrowedSet" class="set-note" data-testid="working-set-note">
        <strong>{{ narrowedSet.name }}</strong>
        <span class="set-progress" data-testid="working-set-progress">{{ setProgress }}</span>
        <span v-if="narrowedSet.purpose" class="set-purpose">{{ narrowedSet.purpose }}</span>
        <RouterLink :to="workingSetPlaceHref(narrowedSet.slug)" data-testid="working-set-place">
          Place report in this set
        </RouterLink>
      </p>

      <!-- P6-5: arrived from the attention panel. Say which queue this is, and
           offer the way out — the chips above cannot express it. -->
      <p v-if="queueLabel" class="queue-note" data-testid="datasets-queue-note">
        Showing one queue: <strong>{{ queueLabel }}</strong>.
        <!-- P6-23's invariant: the count on the landing has to be accounted
             for, and a queue that spans both browsers can only link to one. -->
        <RouterLink v-if="elsewhere" :to="`/docs?attention=${attention}`" data-testid="datasets-queue-elsewhere">
          {{ elsewhere }} more {{ elsewhere === 1 ? 'is' : 'are' }} in the docs browser
        </RouterLink>
        <button type="button" class="link-btn" @click="attention = ''">Show everything</button>
      </p>

      <!-- The result line: how many, how they are arranged, whether the
           housekeeping shows, and every filter in force as something you can
           take off (UX audit 2026-11-27). -->
      <div v-if="!loading && !error" class="result-line" data-testid="result-line">
        <span class="result-count blo-type-meta" data-testid="result-count">
          {{ visibleRows.length }} {{ visibleRows.length === 1 ? 'dataset' : 'datasets' }}
        </span>
        <!-- DP-C7: a search reads every field a row has; a topic is one
             curated value. Whenever a search is active this says how many
             hits it found, and — only when the plain word IS a topic's own
             name — how many of them are actually filed under it, with that
             topic offered right here as a chip. -->
        <span v-if="searchExplain" class="result-explain blo-type-meta" data-testid="result-explain">
          {{ searchExplain.text }}
        </span>
        <button
          v-if="searchExplain?.topicId"
          type="button"
          class="pill search-topic-chip"
          :aria-pressed="topic === searchExplain?.topicId"
          data-testid="search-topic-chip"
          @click="toggleSearchTopic"
        >
          {{ searchExplain?.topicLabel }}
        </button>
        <span class="result-arrange" :class="{ 'blo-filters--closed': !phoneFilters }">
          <GroupBy
            :model-value="group"
            :options="GROUPS"
            label="Group the datasets by"
            :order="order"
            :order-options="ORDER_OPTIONS"
            order-label="Order the datasets by"
            @update:model-value="pickGroup"
            @update:order="pickOrder"
          />
          <button type="button" class="blo-act details-toggle" :aria-pressed="showDetails" data-testid="details-toggle" @click="detailsOn = !detailsOn">
            {{ showDetails ? 'Hide details' : 'Show details' }}
          </button>
        </span>
        <template v-if="activePills.length">
          <button
            v-for="pill in activePills"
            :key="pill.key"
            type="button"
            class="pill"
            :aria-label="`Remove the ${pill.label} filter`"
            :data-testid="`active-filter-${pill.key}`"
            @click="pill.clear()"
          >
            {{ pill.label }} <span aria-hidden="true">✕</span>
          </button>
          <button type="button" class="link-btn" data-testid="clear-filters" @click="clearFilters">Clear</button>
        </template>
      </div>

      <ul v-if="loading" class="row-list skeleton" aria-busy="true" aria-label="Loading datasets" data-testid="datasets-loading">
        <li v-for="n in 4" :key="n" class="dataset-row dataset-row--skeleton">
          <span class="sk sk-title"></span><span class="sk sk-meta"></span>
        </li>
      </ul>
      <p v-else-if="error" class="state-note error" data-testid="datasets-error">{{ error }}</p>
      <p v-else-if="visibleRows.length === 0" class="state-note empty" data-testid="datasets-empty">
        <template v-if="hasFilters">
          Nothing matches these filters.
          <button type="button" class="link-btn" @click="clearFilters">Clear filters</button>
        </template>
        <template v-else>No datasets yet. Add one from New.</template>
      </p>

      <GroupedList
        v-else
        :groups="groups"
        noun="dataset"
        noun-plural="datasets"
        :row-key="(row: DatasetRow) => row.key"
      >
        <template #row="{ row }">
          <!-- The whole card is the link, and has been since P6-3 (`display:
               block`, so the padding, the badges and the meta line all
               navigate). DP-A5 adds the press that writes down where this
               list was, and the key the card is found by on the way back. -->
          <RouterLink
            :to="row.href"
            class="dataset-row"
            data-testid="dataset-row"
            :data-row-key="row.key"
            @click="rememberPlace(row)"
          >
            <div class="row-title-line">
              <span class="row-title blo-type-item">{{ row.title }}</span>
              <span class="badge readiness" :class="`readiness-${row.readiness}`" data-testid="row-badge">{{ row.badge }}</span>
              <!-- A held dataset that is also drawn. The row stays one row:
                   both names open the same entry. -->
              <span v-if="row.hasLayer && row.readiness !== 'layers'" class="badge readiness readiness-layers" data-testid="row-layer-badge">
                {{ MAP_BADGE }}
              </span>
            </div>
            <!-- One line, each fact once (UX audit 2026-11-27, finding 5):
                 who, what shape, what it is about, where it applies. -->
            <p class="row-meta-line blo-type-meta">
              <span v-if="row.organizationLabel" data-testid="row-organization">{{ row.organizationLabel }}</span>
              <span v-if="row.shapeLabel" data-testid="row-type">{{ row.shapeLabel }}</span>
              <!-- DW-1: the pane's library list nests these as measures; the
                   same count, read here as "+N measures". -->
              <span v-if="row.measureCount > 0" data-testid="row-measures">+{{ row.measureCount }} measures</span>
              <span v-if="row.topicLabel" data-testid="row-topic">{{ row.topicLabel }}</span>
              <span v-if="row.coverageLabel" data-testid="row-coverage">{{ row.coverageLabel }}</span>
              <!-- DW-8: "Data from 2019–2023" / "As of October 2026" — nothing
                   when the row has no date signal at all. -->
              <span v-if="row.when" data-testid="row-when">{{ row.when }}</span>
            </p>
            <!-- DP-A9: why this row is a hit. A search that reads seven
                 fields has to be able to say which one answered — six of
                 eighteen "water" rows had the word nowhere on the card. -->
            <p v-if="matchedIn(row)" class="row-matched blo-type-meta" data-testid="row-matched">{{ matchedIn(row) }}</p>
            <!-- The housekeeping: what the library can do with it, and which
                 fields nobody has filled. Behind "Show details", or on in a
                 queue, where it is the point (P6-33). DP-A9: the GAP line is
                 a worklist, so it is the editor's — a reader who cannot act
                 on it only learns that the library looks broken. -->
            <template v-if="showDetails">
              <p v-if="row.line" class="row-line" data-testid="row-line">{{ row.line }}</p>
              <p v-if="row.needsALook && isAdmin" class="row-gap-line" data-testid="row-needs-a-look">{{ row.needsALook }}</p>
            </template>
          </RouterLink>
          <!-- Outside the link, deliberately: these are buttons, and a button
               inside a link navigates instead of acting. `showNeedsALook` is
               admin-only (DP-A9), so "not set — Add" never reaches a member. -->
          <NeedsALookNote v-if="showNeedsALook && row.entry" :entry="row.entry" :queue-key="attention" @changed="load" />

          <!-- DP-B5 / DP-B6: one card's own two controls, outside the link
               for the same reason `NeedsALookNote` is.

               The CHECKBOX is the multi-select half: ticking several and
               pressing one "Add 5 to Infrastructure access" is the gesture a
               reader building a set actually makes, and doing it a card at a
               time was the thing DP-B6 names. It only appears for a reader
               who is working in a set — a tick box that leads nowhere is a
               question with no answer.

               The ADD names the set, because "Add" alone on a page of forty
               cards does not say where anything is going. -->
          <span v-if="internalUser" class="row-set-actions" data-testid="row-set-actions">
            <label v-if="current" class="row-pick">
              <input
                type="checkbox"
                data-testid="row-pick"
                :checked="picked.has(row.key)"
                :aria-label="`Select ${row.title}`"
                @change="togglePick(row)"
              />
            </label>
            <!-- No `@added` handler on purpose. Reloading the catalog here
                 would rebuild the list through its skeleton state, which
                 REMOUNTS this card and throws away the one line that just
                 said "Added Drinking water · its layer is on the map".
                 Nothing needs reloading for the control to be right either:
                 `useCurrentSet` has already replaced the set's row with the
                 server's answer, which is what "In this set ✓" reads. The
                 working-set FACET chips are a filter over the catalog read
                 and are right again on the next load — a stale filter chip
                 is a far better trade than a vanished confirmation. -->
            <AddToSetControl
              require-set
              density="compact"
              :datasets="setTargetOf(row).datasets"
              :dataset-names="setTargetOf(row).names"
              :layers="setTargetOf(row).layers"
              :layer-names="setTargetOf(row).names"
              :testid="`row-add-to-set-${row.key}`"
            />
          </span>
        </template>
      </GroupedList>

      <!-- DP-B6: one press for everything ticked. Sticky to the bottom of
           the viewport because the ticking happens while scrolling a long
           list, and a control at the end of forty cards is a control nobody
           finds. `role="status"` on the count: the number is the whole of
           what the bar says, and it changes under the reader's hands. -->
      <div
        v-if="picked.size > 0 && current"
        class="picked-bar"
        data-testid="picked-bar"
      >
        <span role="status" data-testid="picked-count">
          {{ picked.size }} selected
        </span>
        <AddToSetControl
          require-set
          primary
          :datasets="pickedTargets.datasets"
          :dataset-names="pickedTargets.datasetNames"
          :layers="pickedTargets.layers"
          :layer-names="pickedTargets.layerNames"
          :label="`Add ${picked.size} to ${current.name}`"
          :in-label="`All ${picked.size} are in ${current.name} ✓`"
          testid="picked-add"
          @added="onPickedAdded"
        />
        <button
          type="button"
          class="blo-act"
          data-testid="picked-clear"
          @click="picked.clear()"
        >Clear</button>
      </div>
    </div>
  </div>
</template>

<style scoped>

.datasets-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 16px;
  margin-bottom: 4px;
}

.datasets-header h1 {
  margin: 0;
  font-family: var(--blo-font-display);
  font-size: 1.7rem;
  font-weight: 500;
  color: var(--blo-ink);
}

.lede {
  margin: 0 0 12px;
  font-size: 14px;
  color: var(--blo-stone);
}

.search-input {
  width: 100%;
  box-sizing: border-box;
  margin-bottom: 12px;
  padding: 7px 10px;
  font-size: 14px;
  color: var(--blo-ink);
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider);
  border-radius: 6px;
}

.set-note {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
  margin: 0 0 12px;
  padding: 8px 10px;
  font-size: 13px;
  color: var(--blo-ink);
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider);
  border-radius: 6px;
}

.set-progress {
  font-variant-numeric: tabular-nums;
  color: var(--blo-stone);
}

.set-purpose {
  flex-basis: 100%;
  color: var(--blo-stone);
}

.set-note a {
  color: inherit;
}

.state-note {
  font-size: 14px;
  color: var(--blo-stone);
}

/* P9-8: quiet, not orange. Two thirds of the library carries one of these,
   and a queue holding 68% of everything is not a queue — it is the
   background. Warning colour is for a value that is WRONG; these say a value
   is merely unconfirmed, and rendering the two the same trains people to read
   past both. */
.row-gap-line {
  margin: 4px 0 0;
  font-size: 12px;
  font-style: italic;
  color: var(--blo-stone);
  min-width: 0;
  overflow-wrap: anywhere;
}

.queue-note {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--blo-stone);
}

.state-note.error {
  color: #b3261e;
}

.link-btn {
  border: none;
  background: none;
  color: var(--blo-green-deep);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}

.row-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dataset-row {
  display: block;
  padding: 10px 14px;
  background: #ffffff;
  border: 1px solid var(--blo-cream-divider);
  border-radius: var(--blo-radius-panel);
  text-decoration: none;
  color: inherit;
  transition: box-shadow 120ms ease;
}

.dataset-row:hover {
  box-shadow: var(--blo-shadow-panel);
}

.dataset-row--skeleton {
  pointer-events: none;
  min-height: 62px;
}

.sk {
  display: block;
  border-radius: 4px;
  background: linear-gradient(90deg, var(--blo-cream-deep) 25%, #fff 50%, var(--blo-cream-deep) 75%);
  background-size: 200% 100%;
  animation: sk-shimmer 1.2s infinite;
}

.sk-title {
  width: 55%;
  height: 14px;
  margin-bottom: 8px;
}

.sk-meta {
  width: 35%;
  height: 10px;
}

@keyframes sk-shimmer {
  from {
    background-position: 200% 0;
  }
  to {
    background-position: -200% 0;
  }
}

.row-title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

/* `.blo-type-item` owns size, weight and colour (phase 12): the thing a row
   is about, at the item size. */
.row-title {
  color: var(--blo-ink);
}

.row-meta-line {
  margin: 3px 0 0;
}

/* DP-A9: why this row is a hit. Quieter than the meta line it sits under —
   it is about the SEARCH rather than about the dataset, so it must not read
   as one more fact about the thing. */
.row-matched {
  margin: 3px 0 0;
  font-style: italic;
  color: var(--blo-stone-soft, #9a948e);
}

/* DP-A9: the two counts, beside the result count they explain. */
.result-explain {
  color: var(--blo-stone);
  font-variant-numeric: tabular-nums;
}

.row-meta-line > span + span::before {
  content: '·';
  margin: 0 6px;
  color: var(--blo-stone-soft, #9a948e);
}

/* The fold and the result line (UX audit 2026-11-27). */
.filter-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px 118px;
}

/* What the two buttons open goes under both of them, across the page. */
.filter-tools > .more-filters-rows,
.filter-tools :deep(.spread-body) {
  order: 2;
  flex: 1 1 100%;
  margin-left: -118px;
}

.result-arrange {
  display: contents;
}

.result-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin: 4px 0 12px;
}

.result-count {
  font-variant-numeric: tabular-nums;
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 10px;
  font: inherit;
  font-size: 12px;
  color: #ffffff;
  background: var(--blo-ink);
  border: 1px solid var(--blo-ink);
  border-radius: 999px;
  cursor: pointer;
}

/* DP-C7: an OFFER, not yet an active filter — outline until pressed, then
   reads exactly like every other active pill above. */
.search-topic-chip {
  color: var(--blo-green-deep, #1f7a2e);
  background: #ffffff;
  border-color: var(--blo-green-deep, #1f7a2e);
}

.search-topic-chip[aria-pressed='true'] {
  color: #ffffff;
  background: var(--blo-green-deep, #1f7a2e);
  border-color: var(--blo-green-deep, #1f7a2e);
}

.badge {
  padding: 1px 8px;
  font-size: 12px;
  border-radius: 999px;
  border: 1px solid var(--blo-cream-divider);
  color: var(--blo-stone);
  background: rgba(17, 17, 17, 0.03);
}

/* Held, indexed, drawn — three states in the same voice as the status badges
   on the library list, so the words mean one thing across the site. */
.badge.readiness-held {
  color: #1b5e20;
  border-color: #a5d6a7;
  background: #e8f5e9;
  font-weight: 600;
}

.badge.readiness-indexed {
  color: #4a3b76;
  border-color: #c5b8e6;
  background: #f1edfb;
  font-weight: 600;
}

.badge.readiness-layers {
  color: #0d47a1;
  border-color: #90caf9;
  background: #e3f2fd;
  font-weight: 600;
}

.row-line {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--blo-stone);
}

/* --- Phone (P5-60) ---------------------------------------------------------
   The page must not set its own width from a long dataset title, the search
   box must not zoom iOS on focus, and card meta stays at 14 px with the
   badges alone at 13 px. */
/* DP-B5/B6: a card's own controls, on the line under it. `baseline` so the
   checkbox and the Add read as one row rather than as two heights. */
.row-set-actions {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 2px 0 6px;
}

.row-pick {
  display: inline-flex;
  align-items: center;
  /* A tick box in a list of forty wants a target bigger than the box. */
  padding: 4px;
  margin: -4px;
  cursor: pointer;
}

/* DP-B6: sticky to the bottom of the viewport, because the ticking happens
   while scrolling and a control at the end of forty cards is one nobody
   finds. z-index 20: over the list, under the header's own overlays. */
.picked-bar {
  position: sticky;
  bottom: 0;
  z-index: 20;
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.6rem;
  margin-top: 10px;
  padding: 8px 10px;
  font-size: var(--blo-text-meta);
  background: var(--blo-cream, #f7f4ee);
  border-top: 1px solid var(--blo-cream-divider, #e0d9ca);
}

@media (max-width: 640px) {
  .filter-tools {
    margin-left: 0;
  }

  .filter-tools > .more-filters-rows,
  .filter-tools :deep(.spread-body) {
    margin-left: 0;
  }

  .datasets-header {
    min-width: 0;
    max-width: 100%;
  }

  .datasets-header h1 {
    font-size: clamp(20px, 6.5vw, 1.7rem);
  }

  .search-input {
    min-height: 44px;
    /* 16 px is the size below which iOS Safari zooms the page on focus. */
    font-size: 16px;
  }

  .lede,
  .state-note,
  .row-meta-line,
  .row-matched,
  .row-line {
    font-size: 14px;
  }

  .badge,
  .pill {
    font-size: 13px;
  }
}
</style>
