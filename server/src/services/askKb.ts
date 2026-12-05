import { buildAskSystemPrompt, buildAskUserMessage } from '../prompt/askPrompt.js'
import { parseModelId, resolveRoute, trackProvenance, type ModelProvenance } from './modelConfig.js'
import type {
  ModelClient,
  ModelMessage,
  ModelResponse,
  ModelToolResult,
  ModelUsage,
  ToolDefinition,
} from './modelClient.js'
import { getKbIndex, selectContext, type KbChunk, type KbIndex } from './kbSearch.js'
import {
  readDataset,
  queryRows,
  parseRowsQuery,
  TabularError,
  type RowFilter,
  type ServedRow,
} from './libraryTabular.js'
import { fetchForPlace } from './placeFetch.js'
import { renderSituation } from './chatSituation.js'
import type { PaneContext } from './viewContext.js'
import { failureText, PlaceFetchError } from './placeHttp.js'
import { inspectUrl, inspectionSummary } from './linkInspect.js'
import { proposeIngestPlan, planSummary } from './ingestPlan.js'
import {
  createBraveSearchBackend,
  isBraveSearchConfigured,
  searchWeb,
  SearchBackendError,
  type SearchBackend,
  type SearchQuery,
} from './webSearch.js'
import { fetchPage, wrapPageForModel, type FetchPageOptions } from './webFetch.js'

/**
 * "Ask the knowledge base" (P5-41): retrieve, ask the model, let it run real
 * dataset queries, and hand back an answer whose every claim points at
 * something the reader can open.
 *
 * The model never touches the bucket or the database. Its one tool takes a
 * slug and filters, both validated against the REAL column list by the same
 * parser the table explorer uses (`parseRowsQuery`), and every executed query
 * comes back as a deep link into the explorer so a number in the answer is
 * one click from the rows behind it.
 */

// --- Configuration -------------------------------------------------------------

/** Model turns that may call a tool before we force a final answer. */
export const MAX_TOOL_ROUNDS = 3
/** Rows scanned for a group-by. Counting is cheap; a whole 200k-row file in
 *  one prompt is not, and nobody reads 200k groups. */
export const GROUP_BY_MAX_ROWS = 5_000
/** Groups returned to the model (and shown on the query card). */
export const GROUP_BY_MAX_GROUPS = 25
/** Sample rows handed back for a non-grouped query. */
const SAMPLE_ROWS = 8
const SAMPLE_COLUMNS = 8
const SAMPLE_CELL_CHARS = 80
/** Characters of a chunk shown under a source in the UI. */
const SNIPPET_CHARS = 240

// --- Client --------------------------------------------------------------------

/**
 * The model call itself failed — no key, a refused key, a rate limit, an
 * outage (P5-75).
 *
 * Its own class because the route has to tell this apart from a bug in our own
 * retrieval: one is "the model is unavailable, here is why", the other is a
 * 502 nobody but us can fix. The original error travels with it so the one
 * place that classifies SDK errors (`assistantCall.failureOf`) still does.
 */
export class AskModelError extends Error {
  constructor(readonly modelError: unknown) {
    super(String((modelError as { message?: unknown } | null)?.message ?? modelError ?? 'the model call failed'))
    this.name = 'AskModelError'
  }
}

// --- Deep links ----------------------------------------------------------------

/** Table deep link, matching the client's URL conventions exactly: the entry
 *  hub's Data tab (`?tab=data`, src/lib/libraryCatalog.ts `entryUrl`) plus the
 *  rows state as `buildRowsQuery` writes it (filters are a JSON array). */
export function tableHref(slug: string, filters: RowFilter[]): string {
  const params = new URLSearchParams()
  params.set('tab', 'data')
  if (filters.length) params.set('filter', JSON.stringify(filters))
  return `/library/${encodeURIComponent(slug)}?${params.toString()}`
}

/** Map deep link for an entry that powers an internal layer (P5-36). */
export function mapHref(layerId: string): string {
  return `/?layers=${encodeURIComponent(layerId)}`
}

// --- Group-by ------------------------------------------------------------------

export interface GroupCount {
  value: string
  count: number
}

export interface GroupByResult {
  groups: GroupCount[]
  /** Rows actually counted (≤ GROUP_BY_MAX_ROWS). */
  counted: number
  /** Distinct values found in those rows. */
  distinct: number
  /** True when more rows matched than were counted. */
  truncated: boolean
}

/** Count rows by a column's value. Counts only — no sums, no averages: the
 *  model must not be handed derived numbers it cannot verify against the
 *  table, and "how many X by Y" is the question researchers actually ask. */
export function groupByColumn(rows: ServedRow[], column: string, maxGroups = GROUP_BY_MAX_GROUPS): GroupByResult {
  const counts = new Map<string, number>()
  const scanned = rows.slice(0, GROUP_BY_MAX_ROWS)
  for (const row of scanned) {
    const raw = row[column]
    const value = (typeof raw === 'string' ? raw : '').trim() || '(blank)'
    counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  const groups = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxGroups)
    .map(([value, count]) => ({ value, count }))
  return { groups, counted: scanned.length, distinct: counts.size, truncated: rows.length > scanned.length }
}

// --- The tool ------------------------------------------------------------------

export const QUERY_DATASET_TOOL: ToolDefinition = {
  name: 'query_dataset',
  description:
    'Count or list rows in one of the library data tables. Use it whenever the question asks how many, which ones, or for a breakdown by category — never estimate those from an excerpt. ' +
    'Filter operators: eq (exact match), contains (text contains), gte / lte (at least / at most, for numbers and dates), empty, notEmpty. ' +
    'Set groupBy to a column name to get counts per value of that column.',
  inputSchema: {
    type: 'object',
    properties: {
      slug: { type: 'string', description: 'The dataset slug, exactly as it appears in the excerpts.' },
      filters: {
        type: 'array',
        description: 'Conditions rows must meet. Omit for the whole table.',
        items: {
          type: 'object',
          properties: {
            column: { type: 'string', description: 'A column name from the table, spelled exactly.' },
            op: { type: 'string', enum: ['eq', 'contains', 'gte', 'lte', 'empty', 'notEmpty'] },
            value: { type: 'string', description: 'The value to compare against (not needed for empty / notEmpty).' },
          },
          required: ['column', 'op'],
        },
      },
      groupBy: { type: 'string', description: 'A column name to count rows by.' },
      limit: { type: 'number', description: 'How many example rows to return (1-20, default 8).' },
    },
    required: ['slug'],
  },
}

export interface AskQueryCard {
  slug: string
  title: string
  filters: RowFilter[]
  groupBy?: string
  groups?: GroupCount[]
  /** Rows matching the filters (the full match count, not the sample size). */
  rowCount: number
  /** P14-5: the sample itself, so a reader can see rows and not only a count.
   *  Same rows the model is shown — one query, one answer, two renderings. */
  columns?: string[]
  rows?: Record<string, unknown>[]
  href: string
  mapHref?: string
}

type ToolOutcome = { text: string; card: AskQueryCard } | { error: string }

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function truncate(value: string, max: number): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function renderSample(rows: ServedRow[], columns: string[]): string {
  const shown = columns.slice(0, SAMPLE_COLUMNS)
  return rows
    .slice(0, SAMPLE_ROWS)
    .map(row => shown.map(c => `${c}: ${truncate(typeof row[c] === 'string' ? (row[c] as string) : '', SAMPLE_CELL_CHARS)}`).join(' | '))
    .join('\n')
}

/**
 * Execute one `query_dataset` call. Every rejection is returned as an error
 * STRING for the model to read and retry — an unknown slug or a misspelled
 * column is a normal thing for a model to do and must never crash the ask.
 */
export async function runQueryDataset(rawInput: unknown, index: KbIndex): Promise<ToolOutcome> {
  const input = isPlainObject(rawInput) ? rawInput : {}
  const slug = typeof input.slug === 'string' ? input.slug.trim() : ''
  if (!slug) return { error: 'query_dataset needs a "slug". Use one of the dataset slugs from the excerpts.' }

  let read: Awaited<ReturnType<typeof readDataset>>
  try {
    read = await readDataset(slug)
  } catch (err) {
    if (err instanceof TabularError) {
      const known = [...index.schemaBySlug.keys()]
      const hint = known.length ? ` Known data tables: ${known.slice(0, 12).join(', ')}.` : ''
      return { error: `Cannot query "${slug}": ${err.message}.${hint}` }
    }
    console.error('[ask] dataset read failed:', (err as Error)?.message || err)
    return { error: `Cannot query "${slug}" right now.` }
  }

  const { entry, parsed } = read
  const columns = parsed.columns.map(c => c.name)

  // Validate the model's filters with the SAME parser the table explorer
  // uses, against the real column list — one definition of a legal query.
  const filtersRaw = Array.isArray(input.filters) ? input.filters : []
  const validated = parseRowsQuery({ filter: JSON.stringify(filtersRaw) }, columns)
  if ('error' in validated) {
    return { error: `${validated.error}. Columns in "${slug}": ${columns.join(', ')}.` }
  }
  const filters = validated.filter ?? []

  const groupBy = typeof input.groupBy === 'string' && input.groupBy.trim() ? input.groupBy.trim() : undefined
  if (groupBy && !columns.includes(groupBy)) {
    return { error: `unknown column: ${groupBy}. Columns in "${slug}": ${columns.join(', ')}.` }
  }

  const limitRaw = Number(input.limit)
  const sampleLimit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(20, Math.floor(limitRaw))) : SAMPLE_ROWS
  const page = queryRows(parsed, {
    filter: filters,
    page: 1,
    limit: groupBy ? GROUP_BY_MAX_ROWS : sampleLimit,
  })

  const layerId = index.entryBySlug.get(slug)?.layerId ?? null
  const card: AskQueryCard = {
    slug,
    title: entry.title,
    filters,
    ...(groupBy ? { groupBy } : {}),
    rowCount: page.total,
    href: tableHref(slug, filters),
    ...(layerId ? { mapHref: mapHref(layerId) } : {}),
  }

  const where = filters.length
    ? filters.map(f => `${f.column} ${f.op}${f.value === undefined ? '' : ` "${f.value}"`}`).join(' and ')
    : 'no filters'

  if (groupBy) {
    const grouped = groupByColumn(page.rows, groupBy)
    card.groups = grouped.groups
    const lines = grouped.groups.map(g => `${g.value}: ${g.count}`).join('\n')
    const note = grouped.truncated ? `\n(counted the first ${grouped.counted.toLocaleString()} matching rows)` : ''
    const more = grouped.distinct > grouped.groups.length ? `\n(+${grouped.distinct - grouped.groups.length} more values)` : ''
    return {
      text: `${entry.title} — ${page.total.toLocaleString()} rows match (${where}), counted by ${groupBy}:\n${lines}${more}${note}`,
      card,
    }
  }

  // P14-5: the same rows the prose sample is built from, structured, so the
  // page can render them as a table instead of the reader seeing only "412
  // rows match".
  card.columns = columns.slice(0, SAMPLE_COLUMNS)
  card.rows = page.rows.slice(0, SAMPLE_ROWS).map(row => {
    const out: Record<string, unknown> = {}
    for (const column of card.columns!) out[column] = (row as Record<string, unknown>)[column] ?? ''
    return out
  })

  const sample = renderSample(page.rows, columns)
  return {
    text: `${entry.title} — ${page.total.toLocaleString()} rows match (${where}).${sample ? `\nExamples:\n${sample}` : ''}`,
    card,
  }
}

// --- Looking at a link (P5-59) -------------------------------------------------

/** One link per question. Inspecting reaches somebody else's server, and a
 *  question is about one link; a model that wants five is browsing. */
export const MAX_LINK_INSPECTIONS = 1

export const INSPECT_LINK_TOOL: ToolDefinition = {
  name: 'inspect_link',
  description:
    'Look at a public URL and say what is there: an ArcGIS layer or service, a Socrata dataset, a direct file (CSV, GeoJSON, zip, spreadsheet), a data-portal page listing downloads, or an ordinary web page with nothing to ingest. ' +
    'Use it when the question is about a link the reader has given or that appears in the excerpts, and answering needs to know what kind of thing it is or whether we could use it. ' +
    'It creates nothing — a person still has to drop the link.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'A public http(s) URL.' },
    },
    required: ['url'],
  },
}

/** Runs the inspector for the Ask loop. Returns errors as text the model can
 *  read, never throws — the same contract the other two runners keep. */
export async function runInspectLink(rawInput: unknown): Promise<{ text: string } | { error: string }> {
  const input = (rawInput ?? {}) as { url?: unknown }
  const url = typeof input.url === 'string' ? input.url.trim() : ''
  if (!url) return { error: 'Give a public http(s) URL to look at.' }
  try {
    const inspection = await inspectUrl(url)
    const lines = [inspectionSummary(inspection), `Address looked at: ${inspection.finalUrl ?? inspection.url}`]
    if (inspection.title) lines.push(`Name: ${inspection.title}`)
    if (inspection.provider) lines.push(`Published by: ${inspection.provider}`)
    if (inspection.license) lines.push(`Terms: ${inspection.license}`)
    if (inspection.fields?.length) lines.push(`Columns: ${inspection.fields.map(f => f.name).join(', ')}`)
    if (inspection.layers?.length) lines.push(`Layers: ${inspection.layers.map(l => `${l.id} ${l.name}`).join('; ')}`)
    // P5-61: with the role and the reason each link was kept for, so an
    // answer can say WHICH of them is the data rather than listing addresses.
    if (inspection.links?.length) {
      const described = inspection.links.map(l => (l.role ? `${l.url} (${l.role}${l.reason ? ` - ${l.reason}` : ''})` : l.url))
      lines.push(`Data links on it: ${described.join('; ')}`)
      const dropped = (inspection.candidates ?? 0) - inspection.links.length
      if (dropped > 0) lines.push(`Other links on the page, left out: ${dropped}`)
    }
    if (inspection.prose?.updateCadence) lines.push(`Updated (from the page): ${inspection.prose.updateCadence}`)
    for (const note of inspection.prose?.accessNotes ?? []) {
      lines.push(`How to get it (${note.kind}): ${note.text}${note.url ? ` - ${note.url}` : ''}`)
    }
    const plan = proposeIngestPlan(inspection)
    if (plan) lines.push(`How it would come in: ${plan.plan} - ${planSummary(plan.plan, plan.mode)}`)
    if (inspection.notes?.length) lines.push(`Notes: ${inspection.notes.join(' ')}`)
    return { text: lines.join('\n') }
  } catch (err: any) {
    return { error: `That link could not be looked at: ${err?.message || 'we could not reach it'}.` }
  }
}

// --- Fetching a source for a place (P5-57) -------------------------------------

/** One fetch per question. A fetch reaches a public agency's server and costs a
 *  reader real seconds; "any Superfund sites near here?" needs one, and a model
 *  that wants five is looping. */
export const MAX_PLACE_FETCHES = 1

/** Rows shown back to the model. Enough to name every site within five miles,
 *  short enough that the answer is written from the rows and not the other way
 *  round. */
export const PLACE_SAMPLE_ROWS = 20

export const FETCH_FOR_PLACE_TOOL: ToolDefinition = {
  name: 'fetch_for_place',
  description:
    'Fetch the rows of an outside data source for one place — the facilities within a few miles of an address, the flood zones at a point, a county\'s row. ' +
    'Use it when the question is about a specific address, point or county AND the excerpts name a data source (kind "source") that covers it: those datasets are indexed here but not held, so the numbers do not exist until this runs. ' +
    'Give an address, a point, or a 5-digit county FIPS — one of the three. The result is cached, so asking again about the same place is free.',
  inputSchema: {
    type: 'object',
    properties: {
      source: { type: 'string', description: 'The source entry\'s slug, exactly as it appears in the excerpts.' },
      address: { type: 'string', description: 'A street address or place name, geocoded before anything is fetched.' },
      point: {
        type: 'object',
        description: 'Coordinates, when the question already gave them.',
        properties: { lat: { type: 'number' }, lng: { type: 'number' } },
        required: ['lat', 'lng'],
      },
      geoid: { type: 'string', description: 'A 5-digit county FIPS code.' },
      radiusMiles: { type: 'number', description: 'How far around the point to look. Defaults to what the source recommends.' },
    },
    required: ['source'],
  },
}

export interface AskPlaceCard {
  slug: string
  title: string
  /** What a person would call the place. */
  place: string
  cacheKey: string
  count: number
  adapter: string
  /** Deep link to the slice on the source entry. */
  href: string
  truncated: boolean
}

type PlaceOutcome = { text: string; card?: AskPlaceCard } | { error: string }

export function placeHref(slug: string, cacheKey: string): string {
  return `/library/${encodeURIComponent(slug)}?place=${encodeURIComponent(cacheKey)}`
}

function renderPlaceRows(rows: Record<string, string>[], columns: string[]): string {
  const shown = columns.slice(0, SAMPLE_COLUMNS)
  return rows
    .slice(0, PLACE_SAMPLE_ROWS)
    .map(row => shown.map(c => `${c}: ${truncate(row[c] ?? '', SAMPLE_CELL_CHARS)}`).join(' | '))
    .join('\n')
}

/**
 * Execute one `fetch_for_place` call.
 *
 * The same validation the route does, plus the model-specific part: every
 * refusal comes back as text the model can act on. A source nobody can fetch
 * automatically is not an error — it is the answer ("open it by hand"), so it
 * comes back as a normal result and the model relays it.
 */
export async function runFetchForPlace(rawInput: unknown, index: KbIndex): Promise<PlaceOutcome> {
  const input = isPlainObject(rawInput) ? rawInput : {}
  const slug = typeof input.source === 'string' ? input.source.trim() : ''
  if (!slug) return { error: 'fetch_for_place needs a "source" — the slug of a data source from the excerpts.' }

  const chunk = index.entryBySlug.get(slug)
  if (!chunk) {
    const known = [...index.entryBySlug.values()].filter(c => c.kind === 'source').map(c => c.slug).slice(0, 12)
    return {
      error: known.length
        ? `No source "${slug}". Data sources in the excerpts: ${known.join(', ')}.`
        : `No source "${slug}", and none of the excerpts are data sources.`,
    }
  }
  if (chunk.kind !== 'source') {
    return { error: `"${slug}" is a ${chunk.kind}, not a data source. Use query_dataset for a table we hold.` }
  }

  const point = isPlainObject(input.point) ? { lat: input.point.lat, lng: input.point.lng } : null
  if (!point && !input.geoid && typeof input.address !== 'string') {
    return { error: 'fetch_for_place needs an address, a point, or a 5-digit county geoid.' }
  }

  try {
    const result = await fetchForPlace({
      slug,
      point,
      geoid: input.geoid,
      address: input.address,
      radiusMiles: input.radiusMiles,
      actor: { id: null, username: 'ask' },
    })
    const href = placeHref(slug, result.cacheKey)
    const card: AskPlaceCard = {
      slug,
      title: chunk.title,
      place: result.place.label,
      cacheKey: result.cacheKey,
      count: result.count,
      adapter: result.adapter,
      href,
      truncated: result.truncated,
    }
    if (result.count === 0) {
      return { text: `${chunk.title} — nothing within ${result.place.radiusMiles} miles of ${result.place.label}. See ${href}`, card }
    }
    const sample = renderPlaceRows(result.rows, result.columns)
    const more = result.count > PLACE_SAMPLE_ROWS ? `\n…and ${result.count - PLACE_SAMPLE_ROWS} more.` : ''
    const cut = result.truncated ? '\nThe source had more than we kept — this is the first slice of it.' : ''
    return {
      text: `${chunk.title} — ${result.count.toLocaleString()} rows for ${result.place.label}:\n${sample}${more}${cut}\nSee ${href}`,
      card,
    }
  } catch (err) {
    if (err instanceof PlaceFetchError) {
      // "Open it by hand" is an answer, not a failure the model should retry.
      if (err.code === 'manual-only' || err.code === 'no-endpoint') {
        return { text: `${chunk.title}: ${failureText(err.code)} See ${chunk.href}` }
      }
      return { error: `Could not fetch ${chunk.title}: ${failureText(err.code)}` }
    }
    console.error('[ask] fetch_for_place failed:', (err as any)?.message || err)
    return { error: `Could not fetch ${chunk.title} right now.` }
  }
}

// --- Searching and reading the web (P16-9) -------------------------------------

/**
 * Outside calls per question, SHARED between searching and reading.
 *
 * `inspect_link` and `fetch_for_place` get one each because each is a whole
 * answer on its own. A web question is not: searching and then reading what
 * the search turned up is one move spent over two calls, so the two tools
 * draw on one budget instead of holding one apiece. Two is where answering a
 * question stops and browsing starts.
 */
export const MAX_WEB_CALLS = 2

/** Results asked of the backend, and the most it will return anyway. */
const WEB_SEARCH_COUNT = 8

export const WEB_SEARCH_TOOL: ToolDefinition = {
  name: 'web_search',
  description:
    'Search the public web. Use it only for what the library cannot hold — whether a programme is still running or has been renamed, a recent event, an outside organization\'s own description of itself — and look in the excerpts first. ' +
    'Returns up to 8 results, each a title, url, snippet and the site it came from. They are LEADS, not checked facts: the snippet is the search engine\'s excerpt, so read the page with fetch_page before citing anything from it.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Words to search the web for (at least 3 characters).' },
      freshness: {
        type: 'string',
        enum: ['day', 'week', 'month', 'year'],
        description: 'Restrict to results from the last day, week, month, or year.',
      },
      site: { type: 'string', description: 'Restrict to one site or domain, e.g. "epa.gov" for .gov sources only.' },
    },
    required: ['query'],
  },
}

export const FETCH_PAGE_TOOL: ToolDefinition = {
  name: 'fetch_page',
  description:
    'Read the words on a public page — an article, a programme page, a press release, a notice — and answer from the page rather than from a snippet. Returns the title and the main text between delimiter lines, with the navigation and the boilerplate removed; PDFs come back as their text. ' +
    'Use it on a link the reader gave you or that a search returned. To learn whether a link is a DATASET and how it would be used, call inspect_link instead.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'A public http(s) URL.' },
    },
    required: ['url'],
  },
}

// --- Only an address the turn was given (P16-25) --------------------------------

/**
 * The two tools that read an address the model wrote down.
 *
 * DeepSeek fetched `usda.gov/our-agency/about-usda/leadership` and an
 * `fsa.usda.gov` programme path; neither appeared in a search result, an
 * excerpt or the question — they came from its memory, which rule 1 forbids.
 * One was dead (an outside call spent on nothing), and a remembered address
 * that DOES answer enters the answer with a citation that looks found.
 */
export const GROUNDED_ADDRESS_TOOLS = new Set(['fetch_page', 'inspect_link'])

/** What one of them gets when the turn was never given that address. Written
 *  as the next move: search, then read what the search returns. */
export const UNGROUNDED_ADDRESS_RESULT =
  'That address did not come from a search result, an excerpt, or the question, so it was not read. ' +
  'Search for it first, then read what the search returns.'

/** Addresses as they appear in prose, markdown and JSON alike. The closing
 *  bracket and paren are excluded so a markdown link gives up its href. */
const ADDRESS_IN_TEXT = /https?:\/\/[^\s<>"'`\\)\]},]+/gi

/** Sentence punctuation that ends up glued to an address in prose. */
const TRAILING_PUNCTUATION = /[.,;:!?'"]+$/

/**
 * One key per address, so two spellings of the same page are one page:
 * scheme-insensitive, fragment dropped, trailing slash ignored, host
 * lower-cased. The query string is kept — `?id=2` is a different page.
 *
 * Null for anything that is not an http(s) address, which is what makes a
 * `file://` or a bare word fail the check rather than pass it.
 */
export function addressKey(raw: unknown): string | null {
  const text = typeof raw === 'string' ? raw.trim().replace(TRAILING_PUNCTUATION, '') : ''
  if (!text) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  return `${url.hostname.toLowerCase()}${url.pathname.replace(/\/+$/, '')}${url.search}`
}

/**
 * The addresses a turn has been GIVEN (P16-25).
 *
 * Filled from the question, the excerpts and every tool result the model has
 * been shown — a search's hits, an entry's sources, a page's own links — and
 * asked before `fetch_page` or `inspect_link` reaches anybody's server. An
 * address the model remembered is not in it; an address the person pasted
 * into their question is, so "read this" always works.
 */
export class GivenAddresses {
  private readonly keys = new Set<string>()

  /** Every address in a piece of text the turn was shown. */
  remember(text: unknown): void {
    if (typeof text !== 'string' || !text) return
    for (const found of text.match(ADDRESS_IN_TEXT) ?? []) {
      const key = addressKey(found)
      if (key) this.keys.add(key)
    }
  }

  has(url: unknown): boolean {
    const key = addressKey(url)
    return key !== null && this.keys.has(key)
  }

  get size(): number {
    return this.keys.size
  }
}

/** The `url` a tool call carried, whatever else it carried. */
export function urlArgument(input: unknown): unknown {
  return isPlainObject(input) ? input.url : undefined
}

/**
 * Ask's whole table (P16-9), built per question.
 *
 * Five: the dataset query, a place fetch, a link inspection, a web search and
 * a page read. Built once per call so the array the model is shown and the
 * set the loop dispatches on cannot disagree about what Ask can do.
 *
 * `web_search` is in it only when `BRAVE_SEARCH_API_KEY` is set (P16-6) —
 * the same table-build-time conditional `MCP_TOOLS` uses, and for the same
 * reason: a capability the server cannot provide should be absent from the
 * table rather than described and then refused at the last moment. The model
 * spends a round and the reader spends seconds on "not configured" otherwise.
 * `fetch_page` needs no key and stays.
 */
export function askTools(): ToolDefinition[] {
  return [
    QUERY_DATASET_TOOL,
    FETCH_FOR_PLACE_TOOL,
    INSPECT_LINK_TOOL,
    ...(isBraveSearchConfigured() ? [WEB_SEARCH_TOOL] : []),
    FETCH_PAGE_TOOL,
  ]
}

/**
 * Where the two web tools get their network from.
 *
 * The same kind of seam `client` and `index` are: production passes nothing
 * and the real Brave backend and the real guarded fetch are used, while a
 * suite injects both and nothing leaves the machine.
 */
export interface WebToolDeps {
  backend?: SearchBackend
  /** Passed straight to `fetchPage` — its fetcher and DNS seams. */
  page?: FetchPageOptions
}

/** A page Ask read while answering, as a source the answer can cite. */
export interface AskWebPage {
  /** The address that served it, after redirects. */
  url: string
  title: string
  text: string
}

/**
 * Run one `web_search` call. Every refusal comes back as text the model can
 * read and act on — the contract the other runners keep.
 */
export async function runWebSearch(
  rawInput: unknown,
  deps: WebToolDeps = {},
): Promise<{ text: string } | { error: string }> {
  const input = isPlainObject(rawInput) ? rawInput : {}
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  if (query.length < 3) return { error: 'Give a search query of at least 3 characters.' }
  const site = typeof input.site === 'string' && input.site.trim() ? input.site.trim() : undefined
  const freshness = (['day', 'week', 'month', 'year'] as const).find(f => f === input.freshness)

  // Ask's table is a static array, built once and sent every round, so the
  // key cannot gate the tool's PRESENCE the way it gates `MCP_TOOLS`. The
  // gate lives here instead — the same place `webSearchTool` keeps its own.
  let backend = deps.backend
  if (!backend) {
    if (!isBraveSearchConfigured()) return { error: 'Web search is not configured on this server.' }
    backend = createBraveSearchBackend({ apiKey: process.env.BRAVE_SEARCH_API_KEY as string })
  }

  const request: SearchQuery = { query, count: WEB_SEARCH_COUNT, freshness, site }
  let results: Awaited<ReturnType<SearchBackend['search']>>
  try {
    results = await searchWeb(backend, request)
  } catch (err) {
    // The backend's own message is already reader-safe (no key, no URL).
    if (err instanceof SearchBackendError) return { error: `That search could not be run: ${err.message}` }
    console.error('[ask] web_search failed:', (err as Error)?.message || err)
    return { error: 'That search could not be run just now.' }
  }

  if (results.length === 0) return { text: `Nothing came back for "${query}".` }
  const lines = results.map(
    (result, i) => `${i + 1}. ${result.title} — ${result.source}\n${result.url}\n${truncate(result.snippet, SNIPPET_CHARS)}`,
  )
  return {
    text: [
      `${results.length} results for "${query}". These are leads, not checked facts — open one with fetch_page before citing it.`,
      '',
      ...lines,
    ].join('\n'),
  }
}

/**
 * Run one `fetch_page` call. The page comes back wrapped in the delimiters
 * `askPrompt` rule 1 names, so the boundary between our words and somebody
 * else's is a thing the model can see.
 */
export async function runFetchPage(
  rawInput: unknown,
  deps: WebToolDeps = {},
): Promise<{ text: string; page: AskWebPage } | { error: string }> {
  const input = isPlainObject(rawInput) ? rawInput : {}
  const url = typeof input.url === 'string' ? input.url.trim() : ''
  if (!url) return { error: 'Give a public http(s) URL to read.' }

  const outcome = await fetchPage(url, deps.page ?? {})
  if (!outcome.ok) return { error: `Could not read that page — ${outcome.failure.text}` }
  const { finalUrl, title, text } = outcome.page
  return { text: wrapPageForModel(outcome.page), page: { url: finalUrl, title, text } }
}

// --- The ask -------------------------------------------------------------------

export interface AskSource {
  n: number
  slug: string
  kind: string
  title: string
  href: string
  snippet: string
  /** Whether the answer actually cited this number (see below). */
  cited: boolean
  /**
   * P16-9: `kind: 'web'` — a page the assistant fetched from the open web.
   * The address, repeated beside `href`, because this is the one kind of
   * source whose link leaves the app: a client renders it as an external
   * link rather than as a route, and nothing turns it into "Open".
   */
  url?: string
}

export interface AskResult {
  answer: string
  sources: AskSource[]
  queries: AskQueryCard[]
  /** P5-57: places fetched while answering, each a deep link to the slice. */
  places: AskPlaceCard[]
  /** What retrieval read, for the client's "read 7 pages and 2 datasets" line. */
  counts: { pages: number; datasets: number; documents: number; notes: number }
  /** Tool calls executed (audited, and the budget's honest cost signal). */
  toolCalls: number
  usedTokens: number
  inputTokens: number
  outputTokens: number
  /** The same totals as `inputTokens`/`outputTokens`, plus the cache-read
   *  and reasoning breakdown `usageStore.ts` records (P16-4). Additive:
   *  `usedTokens` is unchanged because other code reads it. `cacheRead` and
   *  `reasoning` are summed across rounds when ANY round reported them, and
   *  left `undefined` when none did. */
  usage: ModelUsage
  /** Who was asked and who answered (P16-6). */
  served: ModelProvenance
}

/**
 * P5-58: one finding from a place report, handed to the model as an excerpt.
 *
 * The place report has already run every applicable source for one address —
 * so the numbers it needs are facts by the time the model sees them, not
 * something to go and fetch. Each item becomes a numbered excerpt AHEAD of
 * retrieval, which is what lets the summary's `[1]` point at the section on
 * the page rather than at a wiki page that happens to mention Superfund.
 */
export interface PlaceExcerpt {
  /** Identifies the finding (a source slug, `county:<geoid>`, `organizations`). */
  slug: string
  title: string
  /** Where the reader goes when they click the citation. */
  href: string
  text: string
}

export interface AskOptions {
  question: string
  dataset?: string
  /** Tests pass a fake; the route passes nothing and Ask asks the configured
   *  model (P16-2). */
  client?: ModelClient
  /** The model id to ask for, overriding `LIBRARY_ASK_MODEL` (P16-6). Only
   *  the eval harness passes it; provider-prefixed, bare means Anthropic. */
  model?: string
  index?: KbIndex
  /**
   * P5-58: findings to put in front of the retrieved excerpts. Passing any
   * TURNS THE TOOL LOOP OFF — the report already ran the fetches, and a model
   * running them again would spend the reader's seconds to maybe disagree
   * with the cards beside the prose.
   */
  placeContext?: PlaceExcerpt[]
  /** P16-9: where `web_search` and `fetch_page` get their network. Tests
   *  inject both; the route passes nothing and the real ones are used. */
  web?: WebToolDeps
  /**
   * MW-6: what the map beside the Ask box is showing — layers, the focused
   * record, the county open, the camera. The same `PaneContext` the library
   * chat and the public map post, rendered by the same renderer and resolved
   * against the server's own registries. `/ask` is internal-tier, so the
   * block may name internal layers.
   */
  view?: PaneContext
}

/** A place finding in the shape retrieval produces, so one numbering, one
 *  citation sweep and one source list cover both kinds of excerpt. `kind` is
 *  `place`, which is what the excerpt header prints. */
export function placeChunk(item: PlaceExcerpt, index: number): KbChunk {
  return {
    id: `place:${index}`,
    slug: item.slug,
    kind: 'place',
    title: item.title,
    source: 'entry',
    text: item.text,
    href: item.href,
    layerId: null,
    // Scoring never touches these: they are given, not retrieved.
    tf: new Map(),
    titleTerms: new Set(),
    length: item.text.length,
  }
}

function citedNumbers(answer: string): Set<number> {
  const out = new Set<number>()
  for (const match of answer.matchAll(/\[(\d{1,2})\]/g)) out.add(Number(match[1]))
  return out
}

/** Sources the reader gets: the excerpts the answer cited, keeping their
 *  numbers so every `[n]` in the text resolves. When the answer cites nothing
 *  (usually "the library doesn't cover that"), the top few excerpts ride along
 *  as leads so the reader is pointed somewhere rather than nowhere. */
export function sourcesFor(chunks: KbChunk[], answer: string): AskSource[] {
  const cited = citedNumbers(answer)
  const toSource = (chunk: KbChunk, n: number): AskSource => ({
    n,
    slug: chunk.slug,
    kind: chunk.kind,
    title: chunk.heading ? `${chunk.title} › ${chunk.heading}` : chunk.title,
    href: chunk.href,
    snippet: truncate(chunk.text, SNIPPET_CHARS),
    cited: cited.has(n),
  })
  const all = chunks.map((chunk, i) => toSource(chunk, i + 1))
  const hits = all.filter(s => s.cited)
  return hits.length > 0 ? hits : all.slice(0, 3)
}

/**
 * The web pages an answer cited (P16-9), as sources.
 *
 * Each page was numbered when it was read and the model was TOLD the number,
 * so this is the same sweep `sourcesFor` runs over the excerpts: a `[n]` in
 * the prose, resolved to the thing that `n` was. A page read and never cited
 * is not a source of the answer — the line saying it was read is already in
 * the transcript.
 *
 * `kind: 'web'` is what tells a client the href leaves the app, and it is
 * deliberately not one of the kinds anything turns into an in-app "Open".
 * Shared with the conversation's loop (`chatLoop.ts`), which numbers its
 * pages the same way — one sweep, two surfaces.
 */
export function webSources(pages: (AskWebPage & { n: number })[], answer: string): AskSource[] {
  const cited = citedNumbers(answer)
  return pages
    .filter(page => cited.has(page.n))
    .map(page => ({
      n: page.n,
      slug: hostOf(page.url),
      kind: 'web',
      title: page.title || hostOf(page.url),
      href: page.url,
      url: page.url,
      snippet: truncate(page.text, SNIPPET_CHARS),
      cited: true,
    }))
}

/** The host a reader would name, `www.` dropped. */
export function hostOf(url: unknown): string {
  const raw = typeof url === 'string' ? url.trim() : ''
  if (!raw) return 'that page'
  try {
    return new URL(raw).hostname.replace(/^www\./, '')
  } catch {
    return raw
  }
}

/** Append the entries a fetch read, numbered after the excerpts so every
 *  existing `[n]` still resolves. */
export function withPlaceSources(sources: AskSource[], places: AskPlaceCard[], chunkCount: number): AskSource[] {
  const already = new Set(sources.map(s => s.slug))
  const extra = places
    .filter(p => !already.has(p.slug))
    .map((p, i) => ({
      n: chunkCount + i + 1,
      slug: p.slug,
      kind: 'source',
      title: p.title,
      href: p.href,
      snippet: `${p.count.toLocaleString()} rows fetched for ${p.place}.`,
      cited: true,
    }))
  return [...sources, ...extra]
}

/**
 * Retrieve → ask → (tool rounds) → answer. Deterministic parts (retrieval,
 * validation, links) are ours; only the prose is the model's.
 */
export async function askKb(options: AskOptions): Promise<AskResult> {
  const index = options.index ?? (await getKbIndex())
  const route = resolveRoute('library_ask')
  const model = options.model ? parseModelId(options.model) : { model: route.model, provider: route.provider }
  const client = options.client ?? route.client
  const provenance = trackProvenance(model, 'ask')
  const tools = askTools()
  const toolNames = new Set(tools.map(tool => tool.name))

  // A client-supplied slug reaches the prompt, so it is only honoured when the
  // catalog actually has it (haiku.ts's rule for client-supplied layer ids).
  const hintChunk = options.dataset ? index.entryBySlug.get(options.dataset) : undefined
  const dataset = hintChunk ? { slug: hintChunk.slug, title: hintChunk.title } : undefined

  const selection = selectContext(index, options.question, { dataset: dataset?.slug })

  // P5-58: a place report's findings lead, retrieval follows. One array from
  // here on, so `[n]` means the same thing whichever half it landed in.
  const given = (options.placeContext ?? []).map(placeChunk)
  const chunks = given.length ? [...given, ...selection.chunks] : selection.chunks
  const toolsOff = given.length > 0

  // MW-6: resolved here, not in the route, so the block the Ask box gets is
  // byte-for-byte the block the chat gets. `internal: true` — this service
  // is only reachable behind `requireInternalUser`.
  const view = await renderSituation(options.view, { internal: true })

  const messages: ModelMessage[] = [
    { role: 'user', text: buildAskUserMessage(options.question, chunks, dataset, view) },
  ]

  /**
   * P16-25: the addresses this question has been given — the question itself
   * and the excerpts to start with, then every tool result as the model is
   * shown it. `fetch_page` and `inspect_link` may read nothing else.
   */
  const givenAddresses = new GivenAddresses()
  for (const message of messages) if (message.role === 'user') givenAddresses.remember(message.text)

  const queries: AskQueryCard[] = []
  const places: AskPlaceCard[] = []
  /** P16-9: pages read this question, each with the number the model was given. */
  const webPages: (AskWebPage & { n: number })[] = []
  let placeFetches = 0
  let linkInspections = 0
  /** P16-9: searches and reads together — see MAX_WEB_CALLS. */
  let webCalls = 0
  let inputTokens = 0
  let outputTokens = 0
  /** P16-4: summed only across rounds that actually reported them. */
  let cacheReadTokens = 0
  let reasoningTokens = 0
  let sawCacheRead = false
  let sawReasoning = false
  let answer = ''
  let toolCalls = 0

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const lastRound = round === MAX_TOOL_ROUNDS
    let response: ModelResponse
    try {
      response = await client.complete({
        model: model.model,
        maxTokens: route.maxTokens,
        system: buildAskSystemPrompt(),
        // On the final round the tools are withdrawn so the turn must end in
        // prose — otherwise a model that keeps querying returns no answer at
        // all. A place report withdraws them from the start: the fetches
        // already ran.
        ...(lastRound || toolsOff ? {} : { tools }),
        messages,
      })
    } catch (err: unknown) {
      // Marked, not swallowed: retrieval already ran and there is no answer
      // without the model, so this still ends the request — but the caller can
      // now say WHY rather than "the answering service is having trouble".
      throw new AskModelError(err)
    }
    inputTokens += response.usage.input
    outputTokens += response.usage.output
    if (response.usage.cacheRead !== undefined) {
      cacheReadTokens += response.usage.cacheRead
      sawCacheRead = true
    }
    if (response.usage.reasoning !== undefined) {
      reasoningTokens += response.usage.reasoning
      sawReasoning = true
    }
    provenance.record(response)
    answer = response.text.trim()

    const toolUses = response.toolCalls
    // With no tools offered there is nothing to answer, so one turn is the
    // whole conversation — stated rather than relied on from the stop reason.
    if (toolsOff || response.stopReason !== 'tool_use' || toolUses.length === 0) break

    // Echo the assistant turn back — a round can both say something and call
    // a tool — and answer EVERY call in one message: splitting them teaches
    // the model to stop calling tools in parallel.
    messages.push({ role: 'assistant', ...(answer ? { text: answer } : {}), toolCalls: toolUses })
    const results: ModelToolResult[] = []
    for (const use of toolUses) {
      // A name Ask does not have. Checked before anything else about the
      // call, so a model reaching for a tool that is not there is told that
      // and not something about its arguments.
      if (!toolNames.has(use.name)) {
        results.push({ toolCallId: use.id, content: `Unknown tool "${use.name}".`, isError: true })
        continue
      }
      // P16-9: the arguments never parsed, so `input` is empty and each
      // runner's own shape check is the wrong judge — a tool whose fields are
      // all optional would pass it and run on defaults the model never asked
      // for. Refused on the marker, with the parse problem quoted so it can
      // write them again.
      if (use.argumentError) {
        results.push({
          toolCallId: use.id,
          content: `Those arguments could not be read — ${use.argumentError}. Call ${use.name} again and write them out in full.`,
          isError: true,
        })
        continue
      }
      // P16-25: an address the question never carried, before any network
      // call and before any budget is spent on it. The model can act on the
      // refusal — search, then read what the search returns.
      if (GROUNDED_ADDRESS_TOOLS.has(use.name) && !givenAddresses.has(urlArgument(use.input))) {
        results.push({ toolCallId: use.id, content: UNGROUNDED_ADDRESS_RESULT, isError: true })
        continue
      }
      if (use.name === WEB_SEARCH_TOOL.name || use.name === FETCH_PAGE_TOOL.name) {
        toolCalls++
        if (webCalls >= MAX_WEB_CALLS) {
          results.push({
            toolCallId: use.id,
            content: `Only ${MAX_WEB_CALLS} calls to the web per question. Answer from what you already have.`,
            isError: true,
          })
          continue
        }
        webCalls++
        if (use.name === WEB_SEARCH_TOOL.name) {
          const outcome = await runWebSearch(use.input, options.web ?? {})
          results.push(
            'error' in outcome
              ? { toolCallId: use.id, content: outcome.error, isError: true }
              : { toolCallId: use.id, content: outcome.text },
          )
          continue
        }
        const outcome = await runFetchPage(use.input, options.web ?? {})
        if ('error' in outcome) {
          results.push({ toolCallId: use.id, content: outcome.error, isError: true })
          continue
        }
        // A page the answer can cite is a page the model has to be told the
        // number of — numbered after the excerpts, so every existing `[n]`
        // still resolves.
        const n = chunks.length + webPages.length + 1
        webPages.push({ ...outcome.page, n })
        results.push({
          toolCallId: use.id,
          content: `${outcome.text}\nThat page is source [${n}]. Cite it as [${n}] for anything you take from it.`,
        })
        continue
      }
      if (use.name === INSPECT_LINK_TOOL.name) {
        toolCalls++
        if (linkInspections >= MAX_LINK_INSPECTIONS) {
          results.push({
            toolCallId: use.id,
            content: 'Only one link may be looked at per question. Answer from what you already have.',
            isError: true,
          })
          continue
        }
        linkInspections++
        const outcome = await runInspectLink(use.input)
        if ('error' in outcome) {
          results.push({ toolCallId: use.id, content: outcome.error, isError: true })
          continue
        }
        results.push({ toolCallId: use.id, content: outcome.text })
        continue
      }
      if (use.name === FETCH_FOR_PLACE_TOOL.name) {
        toolCalls++
        if (placeFetches >= MAX_PLACE_FETCHES) {
          results.push({
            toolCallId: use.id,
            content: 'Only one fetch for a place per question. Answer from what you already have.',
            isError: true,
          })
          continue
        }
        placeFetches++
        const outcome = await runFetchForPlace(use.input, index)
        if ('error' in outcome) {
          results.push({ toolCallId: use.id, content: outcome.error, isError: true })
          continue
        }
        if (outcome.card) places.push(outcome.card)
        results.push({ toolCallId: use.id, content: outcome.text })
        continue
      }
      // Whatever is left is the dataset query: the guard above let nothing
      // else through.
      toolCalls++
      const outcome = await runQueryDataset(use.input, index)
      if ('error' in outcome) {
        results.push({ toolCallId: use.id, content: outcome.error, isError: true })
        continue
      }
      queries.push(outcome.card)
      results.push({ toolCallId: use.id, content: outcome.text })
    }
    // P16-25: what this round handed back is now something the turn was
    // given. Harvested after the round, not during it: a result the model has
    // not been shown yet cannot be where an address came from.
    for (const result of results) givenAddresses.remember(result.content)
    messages.push({ role: 'tool_results', results })
  }

  if (!answer) {
    answer =
      chunks.length === 0
        ? 'The library does not have anything on that yet. Try different words, or drop the source in so it gets filed.'
        : 'I could not put an answer together for that one. Try asking it a shorter way.'
  }

  return {
    answer,
    // A source we actually fetched from is a source of the answer whether or
    // not the model wrote a [n] next to it, so it is appended rather than left
    // to the citation sweep.
    sources: [
      ...withPlaceSources(sourcesFor(chunks, answer), places, chunks.length + webPages.length),
      ...webSources(webPages, answer),
    ],
    queries,
    places,
    counts: selection.counts,
    toolCalls,
    usedTokens: inputTokens + outputTokens,
    inputTokens,
    outputTokens,
    usage: {
      input: inputTokens,
      output: outputTokens,
      ...(sawCacheRead ? { cacheRead: cacheReadTokens } : {}),
      ...(sawReasoning ? { reasoning: reasoningTokens } : {}),
    },
    served: provenance.served(),
  }
}
