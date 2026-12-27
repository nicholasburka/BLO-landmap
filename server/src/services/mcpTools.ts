import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import Papa from 'papaparse'
import { z } from 'zod'
import { refTo } from './reference.js'
import publicLayerRegistry from '../prompt/publicLayers.generated.json' with { type: 'json' }
import drawnCounties from '../prompt/drawnCounties.generated.json' with { type: 'json' }
import { isLibraryEnabled } from './libraryDb.js'
import { getFile, isBucketEnabled } from './libraryBucket.js'
import { entryHref } from './kbConfig.js'
import { getWorkingSet, listWorkingSets } from './libraryWorkingSets.js'
import { WORKING_SET_STATUSES, isWorkingSetStatus } from './workingSetMeta.js'
import {
  listInternalLayers,
  readInternalLayerValues,
  splitDerivedLayerSlug,
  DERIVED_LAYER_SEPARATOR,
  INTERNAL_LAYER_ID_PREFIX,
  type InternalLayerManifestEntry,
  type LayerGeometry,
} from './internalLayers.js'
import { readDerivedColumns } from './workingSetColumns.js'
import {
  getCatalogEntry,
  getSavedView,
  getWikiPage,
  searchCatalog,
  searchCatalogPage,
  type CatalogEntryRow,
} from './libraryCatalog.js'
// Read-only imports: the MCP tools are a second front door onto the SAME
// services the app uses, never a second implementation of them.
import { getKbIndex, scoreChunks, type KbChunk } from './kbSearch.js'
import { askKb, runQueryDataset } from './askKb.js'
import { isExtractable, isFailure, readDerived, extractFile } from './textExtract.js'
import { inspectUrl, inspectionSummary } from './linkInspect.js'
import { proposeSource } from './sourceProposal.js'
import { readinessOf } from './readiness.js'
// The name a pulled document is STORED under (P5-80), so "do we already hold
// this one?" is asked with the same rule that answered it on the way in.
import { documentFilename } from './documentPull.js'
import { proposeIngestPlan, planSummary } from './ingestPlan.js'
import { COVERAGE_SCOPE_IDS, PURPOSES, SHAPES, TOPICS, isTopicable, purposeFor, topicFor, topicLabel } from './taxonomy.js'
import { coverageMatches, NO_COVERAGE } from './coverage.js'
import { organizationLabel } from './organizations.js'
import { fieldValueOf, provenanceReport, unverifiedFields } from './provenance.js'
import {
  createBraveSearchBackend,
  searchWeb,
  isBraveSearchConfigured,
  SearchBackendError,
  type SearchQuery,
} from './webSearch.js'
import { FETCH_PAGE_TOOL, PAGE_TEXT_MAX_CHARS, pastEndMessage, textWindow } from './webFetch.js'
// The tabular service, for the two things a model needs about a table that a
// row sample cannot carry: its header, and the values one column holds
// (P16-18). The parse is the SAME cached parse `runQueryDataset` just used.
import { distinctColumnValues, queryRows, readDataset, VALUES_SEEN_MAX, type ParsedDataset, type RowFilter } from './libraryTabular.js'
import type { InternalUser } from './internalSessions.js'

/**
 * The read tools the MCP server exposes (P5-50).
 *
 * Every tool is a thin wrapper over a service the web app already calls, with
 * the same validators — so an assistant cannot reach anything a logged-in
 * person could not, and a fix to a query rule fixes both surfaces at once.
 *
 * Three rules the whole file obeys:
 *  1. Results are DATA. No tool result contains instructions, advice, or
 *     anything phrased as a directive: a model reading its own tool output
 *     must not be steerable by whatever someone typed into a wiki page.
 *  2. Descriptions are written FOR A MODEL — what the tool returns and when
 *     to reach for it, not marketing.
 *  3. Failures are `McpToolError`s carrying one plain sentence. A stack trace
 *     is server internals and never crosses the wire.
 *
 * Each tool's `run` is an ordinary async function, so the suite can exercise
 * the logic directly as well as through a real MCP client.
 */

/** An expected failure — the message is shown to the caller verbatim. */
export class McpToolError extends Error {}

/** Exported for services/mcpWriteTools.ts — a write must refuse on exactly
 *  the same "is the library there at all" condition a read does. */
export function requireLibrary(): void {
  if (!isLibraryEnabled() || !isBucketEnabled()) {
    throw new McpToolError('The library is not available on this server right now.')
  }
}

// --- Deep links ----------------------------------------------------------------

/**
 * Absolute-URL prefix for links handed to a client that is NOT a browser
 * sitting on the site. Unset (the default) means relative links, which are
 * still correct inside the app; set PUBLIC_SITE_URL in a deployment so a
 * desktop assistant can open what it cites.
 */
export function publicSiteUrl(): string {
  return (process.env.PUBLIC_SITE_URL || '').replace(/\/+$/, '')
}

/** A path on the app, absolute when PUBLIC_SITE_URL says where the app is. */
export function appUrl(path: string): string {
  return `${publicSiteUrl()}${path}`
}

/** The map, restored to a saved view, as a path. Mirrors the client's
 *  `?view=` handling. */
function viewPath(slug: string): string {
  return `/?view=${encodeURIComponent(slug)}`
}

/** The same, absolute when PUBLIC_SITE_URL says where the app is. */
export function viewUrl(slug: string): string {
  return appUrl(viewPath(slug))
}

/**
 * A result's own reference (P16-26): `{ ref: '[Title](/path)' }`, or nothing
 * when the thing has no title to be referred to by.
 *
 * Built from the RAW path, never from the `href` beside it — `href` is
 * `appUrl()`, which is absolute in a deployment that sets PUBLIC_SITE_URL,
 * and a reference is always an in-app path. The two are not redundant: `href`
 * is where the thing IS, for a client that opens it; `ref` is the line the
 * model should copy into its answer when it names the thing (prompt rule 8),
 * and showing it beside every result is what teaches the form by example.
 */
function reference(title: unknown, path: string): { ref?: string } {
  const ref = refTo(title, path)
  return ref ? { ref } : {}
}

// --- Shared shapes ---------------------------------------------------------------

const slugArg = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .describe('The entry slug, e.g. "homesteading-fact-manual".')

function description(entry: Pick<CatalogEntryRow, 'meta'>): string {
  const value = entry.meta?.description
  return typeof value === 'string' ? value : ''
}

/** P7-7's line, as stored. Read through the field table's own accessor so the
 *  tool, the needs-a-look row and the verification queue cannot disagree about
 *  what the field says. */
function whatItAnswersOf(entry: CatalogEntryRow): string {
  return fieldValueOf(entry, 'whatItAnswers')
}

function summarize(entry: CatalogEntryRow): Record<string, unknown> {
  return {
    slug: entry.slug,
    kind: entry.kind,
    title: entry.title,
    category: entry.category,
    // P5-63: what it is ABOUT and what it is FOR, from the one taxonomy, so a
    // caller can group results the way the library itself does.
    topic: topicFor(entry.category, entry.tags),
    purpose: purposeFor(entry.category),
    // P6-1/P6-2: who published it and what kind of thing it is. The label is
    // sent beside the id because a caller writing an answer needs the words a
    // person would use ("USDA · Forest Service"), not the filing key.
    organization: entry.organization ?? '',
    organizationLabel: entry.organization ? organizationLabel(entry.organization) : '',
    shape: entry.shape ?? '',
    shapeLabel: entry.shapeLabel ?? '',
    // P6-19: where it applies, in both the words a person would say and the
    // state codes an answer can be checked against. Absent means nobody could
    // work it out — which the caller must be able to tell apart from "the
    // whole country", so it is `''` and `[]`, never `national`.
    coverage: entry.coverage?.scope ?? '',
    coverageLabel: entry.coverage?.label ?? '',
    coverageStates: entry.coverage?.states ?? [],
    status: entry.status,
    tags: entry.tags,
    description: description(entry),
    // P7-7: the one CAPABILITY field. Everything above it is descriptive —
    // who published it, what subject bucket it sits in, what shape its rows
    // are — and none of that says whether the thing bears on what was asked,
    // which is why a place report ran all forty sources (§F.4d). '' means
    // nobody has written one yet, which a caller must be able to tell apart
    // from "it answers nothing".
    whatItAnswers: whatItAnswersOf(entry),
    // P7-10: WHEN the data is from, so an answer can say how current a number
    // is. Three keys because they are three different facts and a caller
    // quoting one must not be able to mistake them:
    //   `covers`    — the period the data DESCRIBES (a 2019-2023 survey is
    //                 about 2019-2023 however recently we pulled it);
    //   `published` — when the publisher put it out, which is the one that
    //                 goes STALE;
    //   `fetched`   — when WE pulled it.
    // `''` means nobody has written one, which a caller must be able to tell
    // apart from "it is from no particular time". `updatedAt` below is NOT one
    // of these: it says when the bytes last moved.
    dates: datesOf(entry),
    href: appUrl(entryHref(entry.kind, entry.slug)),
    ...reference(entry.title, entryHref(entry.kind, entry.slug)),
    updatedAt: entry.updatedAt ?? null,
  }
}

/** P7-10's block, read through the field table's own accessor so the tool, the
 *  needs-a-look row and the verification queue cannot disagree. */
function datesOf(entry: CatalogEntryRow): { covers: string; published: string; fetched: string } {
  return {
    covers: fieldValueOf(entry, 'covers'),
    published: fieldValueOf(entry, 'published'),
    fetched: fieldValueOf(entry, 'fetched'),
  }
}

// --- search_library --------------------------------------------------------------

export const SEARCH_LIMIT_DEFAULT = 10
/**
 * Reviewed against the loop's 12,000-character clip for P16-19 and left where
 * it is.
 *
 * Measured on the recorded eval traces: one hit renders at about 1,200
 * characters of pretty-printed JSON, so a FULL PAGE AT THE DEFAULT of ten is
 * already 12,057 — the clip bites before the default is spent, let alone the
 * maximum. Fifty results would render around 60,000 characters and the model
 * would see the first ten and a cut line. Raising this would buy nothing; the
 * thing that would is a leaner row, which is not this ticket.
 */
export const SEARCH_LIMIT_MAX = 50

/**
 * Row hits in one page of results (P16-24).
 *
 * Enough for "which organisations work on this" to be answered from one call,
 * bounded so that one table cannot be the whole page: eleven legal-aid rows
 * would push every page, document and note off a ten-result answer.
 */
export const SEARCH_ROW_HITS_MAX = 5

/**
 * One row of a table, as a result (P16-24).
 *
 * Title and href are what every other hit carries and what rule 8 asks the
 * model to write, so a row is referred to exactly like a page. The filing
 * keys are absent rather than empty: a row has no topic, no publisher, no
 * coverage and no dates of its own, and sending fifteen blank fields per row
 * would spend the result clip saying nothing. `dataset` is the one extra
 * thing a row needs — what it is a row OF, which is also where `get_entry`
 * and `query_dataset` go next.
 */
function summarizeRow(chunk: KbChunk): Record<string, unknown> {
  return {
    slug: chunk.slug,
    kind: 'row',
    title: chunk.title,
    dataset: chunk.dataset?.slug ?? '',
    datasetTitle: chunk.dataset?.title ?? '',
    description: chunk.text,
    // CH-2: the layer the row's TABLE draws as, so "this hospital is a row in
    // the hospitals table" and "the hospitals table draws on the map" are one
    // step rather than two. Absent, not null, when the table draws nothing:
    // an empty field would have to be read as "it draws, but nowhere".
    ...(chunk.layerId ? { layerId: chunk.layerId } : {}),
    href: appUrl(chunk.href),
    ...reference(chunk.title, chunk.href),
  }
}

// --- What an entry DRAWS (CH-2) ---------------------------------------------------

/** How many of a dataset's measures ride on one search hit. CEJST carries
 *  ~22; past a handful the hit is a column list rather than a result, and
 *  `list_layers` carries all of them with their units, ranges and directions
 *  — which is what choosing a weighting actually needs. `measuresTotal`
 *  says when there are more. */
export const SEARCH_HIT_MEASURES_MAX = 8

interface DrawnLayer {
  layerId: string
  geometry: LayerGeometry
  measures: { id: string; name: string }[]
}

/**
 * Dataset slug → the layer it draws as, with its measures.
 *
 * One pass over the manifest `list_layers` already builds, keyed by the
 * catalog slug a search hit carries. Working-set composites are left out on
 * purpose: a set is not a dataset, and `get_working_set` is the tool that
 * reports its columns.
 */
async function drawnByDataset(): Promise<Map<string, DrawnLayer>> {
  const held = await listInternalLayers().catch(() => [] as InternalLayerManifestEntry[])
  const out = new Map<string, DrawnLayer>()
  for (const entry of held) {
    if (entry.origin === 'working-set') continue
    const split = splitDerivedLayerSlug(entry.slug)
    if (!split) {
      const already = out.get(entry.slug)
      out.set(entry.slug, {
        layerId: entry.id,
        geometry: entry.geometry,
        measures: already?.measures ?? [],
      })
      continue
    }
    // A measure of a dataset, or a roll-up of a point layer (RU-2) — the same
    // shape, and `parent` says which dataset either belongs to.
    const owner = out.get(split.set)
    if (owner) owner.measures.push({ id: entry.id, name: entry.name })
    else {
      out.set(split.set, {
        layerId: `${INTERNAL_LAYER_ID_PREFIX}${split.set}`,
        geometry: entry.geometry,
        measures: [{ id: entry.id, name: entry.name }],
      })
    }
  }
  return out
}

/**
 * The drawing half of a dataset hit, or nothing at all when the entry draws
 * nothing — absent rather than null, so "no layer" cannot be misread as "a
 * layer with no id".
 *
 * `measures` is a flat `{ id: name }` map rather than a list of objects, and
 * the reason is `reference.ts`: `renderListForModel` writes a search page as
 * one reference-first line per hit, and it deliberately refuses a hit
 * carrying a LIST OF OBJECTS — sending the whole page back as pretty-printed
 * JSON instead, which its own test asserts. Measured on one hit: a list of
 * objects renders as `null` (so ~1,200 characters per hit, and ten hits are
 * already past the loop's 12,000-character clip); the map renders as
 * `measures.internal-hospitals~per_10k: Hospitals per 10,000 residents`,
 * which is the same two facts in the compact form with no cap on the name.
 */
function drawsFields(draws: DrawnLayer | undefined): Record<string, unknown> {
  if (!draws) return {}
  const shown = draws.measures.slice(0, SEARCH_HIT_MEASURES_MAX)
  const measures = Object.fromEntries(shown.map(measure => [measure.id, measure.name]))
  return {
    layerId: draws.layerId,
    geometry: draws.geometry,
    ...(shown.length ? { measures } : {}),
    ...(draws.measures.length > shown.length ? { measuresTotal: draws.measures.length } : {}),
  }
}

/**
 * Three ways of matching, merged. The catalog search matches an entry's own
 * NAME (title, slug, tags, category, description); the kb index matches its
 * CONTENTS, and — for a table that declared its rows searchable (P16-24) —
 * its ROWS. A researcher asking "heirs property" wants the dataset called
 * that and the page that discusses it; one asking for a legal-aid
 * organisation wants a row. So name matches lead and the index fills in
 * behind them.
 */
export async function searchLibrary(args: {
  query: string
  kind?: string
  topic?: string
  organization?: string
  shape?: string
  coverage?: string
  state?: string
  limit?: number
}): Promise<Record<string, unknown>> {
  requireLibrary()
  const limit = Math.min(SEARCH_LIMIT_MAX, Math.max(1, args.limit ?? SEARCH_LIMIT_DEFAULT))
  const { entries } = await searchCatalogPage({
    q: args.query,
    kind: args.kind,
    topic: args.topic,
    organization: args.organization,
    shape: args.shape,
    coverage: args.coverage,
    state: args.state,
  })

  // CH-2: what each entry DRAWS, read once for the whole page rather than per
  // hit. The transcript's failure was two steps that should be one — the model
  // opened four datasets and still did not know any of them had a layer.
  const draws = await drawnByDataset()
  const results = entries
    .slice(0, limit)
    .map(entry => ({ ...summarize(entry), ...drawsFields(draws.get(entry.slug)) }))
  const seen = new Set(results.map(r => r.slug as string))

  // Every narrowing argument is a question about an entry's FILING. A row has
  // none — no topic, no publisher, no coverage — so a narrowed search keeps to
  // filed rows rather than handing back something it did not check.
  const narrowed = !!(args.topic || args.organization || args.shape || args.coverage || args.state)
  let rowHits = 0

  if (results.length < limit) {
    const index = await getKbIndex()
    for (const { chunk } of scoreChunks(index, args.query)) {
      if (results.length >= limit) break
      if (seen.has(chunk.slug)) continue
      // P16-24: a thing that lives as a row inside a table.
      if (chunk.source === 'row') {
        if (narrowed || rowHits >= SEARCH_ROW_HITS_MAX || !chunk.dataset) continue
        if (args.kind && args.kind !== 'row') continue
        // The table is what the catalog can hide; a row of a table nobody may
        // see is not a result.
        if (!(await getCatalogEntry(chunk.dataset.slug))) continue
        seen.add(chunk.slug)
        rowHits++
        results.push(summarizeRow(chunk))
        continue
      }
      if (args.kind && chunk.kind !== args.kind) continue
      const entry = await getCatalogEntry(chunk.slug)
      // A chunk can outlive its catalog row between reindexes; skip rather
      // than hand back a slug that no longer opens.
      if (!entry) continue
      // The topic filter has to hold for the content matches too, or a
      // `topic=water` search quietly fills up with pages about anything.
      if (args.topic && topicFor(entry.category, entry.tags) !== args.topic) continue
      // Same for the other two narrowing arguments: a content match that does
      // not meet the filter is not a result the caller asked for.
      if (args.organization && entry.organization !== args.organization) continue
      if (args.shape && entry.shape !== args.shape) continue
      // P6-19, through the same matcher the catalog filter uses, so a page
      // whose CONTENTS mention Georgia is not handed back as a Georgia dataset.
      if (args.coverage && !coverageMatches(entry.coverage ?? null, args.coverage)) continue
      if (args.state && !coverageMatches(entry.coverage ?? null, args.state)) continue
      seen.add(chunk.slug)
      results.push({ ...summarize(entry), matchedIn: chunk.source, ...drawsFields(draws.get(entry.slug)) })
    }
  }

  return { query: args.query, count: results.length, results }
}

// --- list_topics -----------------------------------------------------------------

/**
 * The library's subject spine, with a count of what is filed under each
 * (P5-63).
 *
 * The point of the tool is that "what do we have on water?" has an answer
 * before any searching happens: here are the subjects, here is how much is
 * under each, and `search_library` takes the id. Counts come from the catalog
 * the same way the Library page's facet does — the topic of an entry is its
 * category when that is a topic, otherwise the first of its tags that is one.
 */
export async function listTopics(): Promise<Record<string, unknown>> {
  requireLibrary()
  const rows = await searchCatalog({})
  const counts = new Map<string, number>()
  let uncategorised = 0
  for (const row of rows) {
    if (!isTopicable(row.kind)) continue
    const topic = topicFor(row.category, row.tags)
    if (!topic) {
      uncategorised++
      continue
    }
    counts.set(topic, (counts.get(topic) ?? 0) + 1)
  }
  return {
    topics: TOPICS.map(topic => ({
      id: topic.id,
      label: topic.label,
      description: topic.description,
      entries: counts.get(topic.id) ?? 0,
    })),
    purposes: PURPOSES.map(purpose => ({ id: purpose.id, label: purpose.label, description: purpose.description })),
    uncategorised,
  }
}

// --- get_entry -------------------------------------------------------------------

/** Slugs suggested when one does not resolve (CH-5). Three: enough to cover
 *  the near miss and the two plausible neighbours, short enough that the
 *  refusal is still a sentence. */
export const SLUG_SUGGESTIONS = 3

/** Words of a slug or a title, as the matcher compares them. */
function slugTerms(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(term => term.length > 1)
}

/** Levenshtein distance, two rows of integers. Catalog slugs are short and
 *  there are a few hundred of them, so this is a few thousand comparisons of
 *  thirty characters — cheap enough to run inside one refusal, and no
 *  dependency to add for it. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    }
    previous = current
  }
  return previous[b.length]
}

/**
 * The nearest catalog slugs to one that does not resolve (CH-5).
 *
 * "No library entry with the slug X" is a dead end: the model guessed a slug
 * from the name of the thing it wanted, and the refusal gave it nothing to
 * guess again with — the transcript's `hospitals-hifld`, `ccd-schools-2024-2025-county`
 * and `interconnection-queue-county` were each one hop from a slug the library
 * holds.
 *
 * Three signals, in the order a person would use them:
 *
 *  1. **Whole-slug prefix**, either way round — `hospitals-hifld` asks for
 *     `hospitals`, and `broadband` asks for `broadband-county`. The strongest
 *     thing a near miss can be.
 *  2. **Shared words**, against the slug AND the title, which is what carries
 *     `interconnection-queue-county` to `energy-pressure-county`: the words
 *     are in that entry's title, not in its slug. Scored per word of the
 *     asked-for slug so a long guess is not punished for being long.
 *  3. **Edit distance** on the slug, as the tie-break and the last resort.
 *
 * Nothing is suggested below a floor: a slug that shares no word and is not a
 * near spelling of anything is better answered with silence than with three
 * unrelated names.
 */
export function nearestSlugs(
  asked: string,
  rows: { slug: string; title: string }[],
  limit = SLUG_SUGGESTIONS,
): string[] {
  const wanted = asked.trim().toLowerCase()
  if (!wanted) return []
  const askedTerms = slugTerms(wanted)
  const scored: { slug: string; score: number; distance: number }[] = []
  for (const row of rows) {
    const slug = row.slug.toLowerCase()
    if (slug === wanted) continue
    let score = 0
    if (slug.startsWith(wanted) || wanted.startsWith(slug)) score += 6
    const candidateTerms = new Set([...slugTerms(slug), ...slugTerms(row.title)])
    for (const term of askedTerms) {
      if (candidateTerms.has(term)) score += 2
      else if ([...candidateTerms].some(other => other.startsWith(term) || term.startsWith(other))) score += 1
    }
    const distance = editDistance(wanted, slug)
    // The floor: a shared word, a prefix, or a spelling within a third of the
    // asked-for slug's length. Anything else is a different thing.
    if (score === 0 && distance > Math.max(2, Math.floor(wanted.length / 3))) continue
    scored.push({ slug: row.slug, score, distance })
  }
  scored.sort((a, b) => b.score - a.score || a.distance - b.distance || a.slug.localeCompare(b.slug))
  return scored.slice(0, limit).map(row => row.slug)
}

/** The refusal `get_entry` writes for a slug nothing is filed under (CH-5). */
async function noSuchEntry(slug: string): Promise<string> {
  const base = `No library entry with the slug "${slug}".`
  const rows = await searchCatalog({}).catch(() => [])
  const nearest = nearestSlugs(slug, rows)
  if (!nearest.length) return `${base} Call search_library to find what the library does hold under that subject.`
  return `${base} The nearest slugs the library holds are ${nearest.map(s => `"${s}"`).join(', ')} \u2014 or call search_library for the subject.`
}

export async function getEntry(args: { slug: string }): Promise<Record<string, unknown>> {
  requireLibrary()
  const entry = await getCatalogEntry(args.slug)
  if (!entry) throw new McpToolError(await noSuchEntry(args.slug))
  const url = typeof entry.meta.url === 'string' ? entry.meta.url : null
  // P16-18: a table's columns, for an entry that has a table. The header row
  // is one cached read away, and without it the only way to learn a column's
  // name is to guess one and be refused.
  const parsed = entry.files.length ? await parsedFor(entry.slug) : null
  return {
    ...summarize(entry),
    source: typeof entry.meta.source === 'string' ? entry.meta.source : '',
    // A link entry's whole payload is its URL; datasets and documents have files.
    url,
    files: entry.files.map(f => ({ file: fileNameOf(f.key), key: f.key, bytes: f.size })),
    ...(parsed ? { columns: parsed.columns.map(c => c.name) } : {}),
    bytes: entry.bytes,
    // P5-82: what this entry is ready to be used as, and whether a place
    // report can run on it. Computed when the row is read, never stored.
    readiness: entry.readiness,
    // P5-85: the document copies the library HOLDS, and how many more the
    // page offered. MCP never fetches one of those — see documentsOf.
    documents: documentsOf(entry),
    supersededBy: entry.supersededBy,
    supersedes: entry.supersedes,
    // P6-34: how each value got there — `derived` from data we hold, `model`
    // from a model's reading of prose, `person` written by hand — and which
    // of them nobody has checked yet. A surface that carries a claim outward
    // must be able to say a value is unverified: a number quoted in a data
    // story should not silently rest on a model's guess.
    provenance: provenanceReport(entry),
    unverified: unverifiedFields(entry),
    meta: entry.meta,
  }
}

/** The name a caller uses for a file: the part after `library/<kind>/<slug>/`. */
function fileNameOf(key: string): string {
  return key.split('/').slice(3).join('/') || key
}

// --- Documents an entry holds (P5-85) --------------------------------------------

/**
 * What an entry's documents look like over MCP: the copies the library
 * already HOLDS, and a count of the ones only the page has.
 *
 * MCP never fetches a document from a source URL. Pulling documents in is a
 * decision a person makes in the app (`pullDocuments`, P5-80), where the
 * fetch guard, the byte budget and the filing all live; a tool that did it on
 * a model's say-so would turn a read token into a crawler. So the record says
 * what is here, says how many more the page offered, and stops there.
 */
export const DOCUMENTS_NOTE = 'Pulling documents in is done in the app; MCP reads only what the library already holds.'

export interface HeldDocument {
  file: string
  bytes: number
  /** Whether the text extractor can read this type — the same test the
   *  readiness verdict counts readable files with. */
  readable: boolean
}

export interface EntryDocuments {
  held: HeldDocument[]
  /** Documents on the page that are NOT already held, by address or by name. */
  offered: number
  note: string
}

/** One offer read back off the manifest. Structural and defensive: this is
 *  JSON from the bucket, and only `url` and `label` are ever looked at. */
interface OfferedDocument {
  url: string
  label: string
}

/** The documents the last inspection found on the page (P5-80). */
function offeredDocuments(meta: Record<string, unknown>): OfferedDocument[] {
  const inspection = meta.inspection
  if (!inspection || typeof inspection !== 'object' || Array.isArray(inspection)) return []
  const raw = (inspection as Record<string, unknown>).documents
  if (!Array.isArray(raw)) return []
  const out: OfferedDocument[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const { url, label } = item as { url?: unknown; label?: unknown }
    if (typeof url === 'string' && url) out.push({ url, label: typeof label === 'string' ? label : '' })
  }
  return out
}

/** The addresses a pull already brought in, from the manifest's lineage
 *  records (`pulledDocuments[].from`). */
function pulledFrom(meta: Record<string, unknown>): Set<string> {
  const raw = meta.pulledDocuments
  if (!Array.isArray(raw)) return new Set()
  const out = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const { from } = item as { from?: unknown }
    if (typeof from === 'string' && from) out.add(from)
  }
  return out
}

/** The name a pull would store this document under, or null when its address
 *  is not one a filename can be made from. */
function storedNameFor(doc: OfferedDocument): string | null {
  try {
    return documentFilename(doc.label, doc.url)
  } catch {
    return null
  }
}

/**
 * The entry's own files, and how many of the page's documents are missing
 * from them.
 *
 * Two ways a document counts as held: the manifest records it was pulled from
 * that address, or a file already carries the name a pull would give it — the
 * second catches a copy that arrived by hand or by CLI push, the first catches
 * one that was renamed on the way in.
 */
export function documentsOf(entry: Pick<CatalogEntryRow, 'meta' | 'files'>): EntryDocuments {
  const held: HeldDocument[] = []
  for (const f of entry.files) {
    const file = fileNameOf(f.key)
    // The manifest is filing, not content: it is never a document a caller
    // can read (the rule read_document and the readiness verdict both apply).
    if (file === 'meta.json') continue
    held.push({ file, bytes: f.size, readable: isExtractable(file) })
  }

  const names = new Set(held.map(f => f.file.toLowerCase()))
  const from = pulledFrom(entry.meta)
  const isHeld = (doc: OfferedDocument): boolean => {
    if (from.has(doc.url)) return true
    const name = storedNameFor(doc)
    return !!name && names.has(name.toLowerCase())
  }

  return { held, offered: offeredDocuments(entry.meta).filter(doc => !isHeld(doc)).length, note: DOCUMENTS_NOTE }
}

// --- read_page -------------------------------------------------------------------

export async function readPage(args: { slug: string; from?: number }): Promise<Record<string, unknown>> {
  requireLibrary()
  const page = await getWikiPage(args.slug)
  if (!page) throw new McpToolError(`No wiki page with the slug "${args.slug}".`)
  const from = offsetArg(args.from)
  const pastEnd = pastEndMessage(from, page.markdown.length, `the page "${page.slug}"`)
  if (pastEnd) throw new McpToolError(pastEnd)
  const window = textWindow(page.markdown, from)
  return {
    slug: page.slug,
    title: page.title,
    // Still `markdown`: the body of a wiki page IS its markdown source, and
    // that is what every other surface calls it. What P16-20 adds is the
    // accounting around it.
    markdown: window.text,
    ...windowFields(window),
    href: appUrl(`/wiki/${page.slug}`),
    ...reference(page.title, `/wiki/${page.slug}`),
  }
}

// --- Reading a long thing in parts (P16-20) --------------------------------------

/** A `from` as a caller may have sent it: non-negative, whole, 0 by default. */
function offsetArg(raw: unknown): number {
  const n = Number(raw ?? 0)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/** The window's accounting, as every read tool reports it: where this part
 *  starts and ends, how long the whole is, and where to carry on from. */
function windowFields(window: { from: number; to: number; total: number; truncated: boolean; next?: number }) {
  return {
    from: window.from,
    to: window.to,
    total: window.total,
    truncated: window.truncated,
    ...(window.next !== undefined ? { next: window.next } : {}),
  }
}

// --- read_document ---------------------------------------------------------------

/** Extensions whose bytes ARE the text. Everything else needs extraction. */
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'yml', 'yaml'])
/**
 * Characters of a file that can be read here at all — a hard ceiling on
 * `total`, not on one read.
 *
 * P16-20 made the read pageable, so a 60,000-character file is now readable
 * whole, twelve thousand characters at a time. This cap survives it as the
 * point past which a caller should query the dataset or read the page instead
 * of streaming a file through a model, and the result says so when it bites.
 */
export const DOCUMENT_MAX_CHARS = 100_000

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase()
}

export async function readDocument(args: { slug: string; file?: string; from?: number }): Promise<Record<string, unknown>> {
  requireLibrary()
  const entry = await getCatalogEntry(args.slug)
  if (!entry) throw new McpToolError(`No library entry with the slug "${args.slug}".`)
  if (entry.files.length === 0) throw new McpToolError(`"${args.slug}" has no files.`)

  const wanted = args.file?.trim()
  // Default to the entry's CONTENT, not its filing. `meta.json` sorts first
  // in most entries and is the manifest — get_entry already reports it, and a
  // caller asking to "read the document" never means the manifest.
  const contentFiles = entry.files.filter(f => fileNameOf(f.key) !== 'meta.json')
  const match = wanted
    ? entry.files.find(f => fileNameOf(f.key) === wanted || f.key === wanted)
    : (contentFiles[0] ?? entry.files[0])
  if (!match) {
    const names = entry.files.map(f => fileNameOf(f.key)).join(', ')
    throw new McpToolError(`"${args.slug}" has no file named "${wanted}". Files: ${names}.`)
  }

  const name = fileNameOf(match.key)
  const ext = extensionOf(name)
  const downloadNote = `Download it at ${appUrl(`/api/library/file/${encodeURIComponent(args.slug)}/${encodeURIComponent(name)}`)}`
  if (!TEXT_EXTENSIONS.has(ext)) {
    if (!isExtractable(name)) {
      // Images, archives, spreadsheets: nothing to read as text.
      return { slug: args.slug, file: name, bytes: match.size, text: null, textAvailable: false, note: `There is no text to pull out of a .${ext || 'unknown'} file. ${downloadNote}` }
    }
    // PDFs, Word and RTF go through the extraction service (P5-46): the
    // stored text is reused when it matches the current file size, otherwise
    // it is extracted now — the same staleness rule the text route applies.
    const stored = await readDerived(args.slug, name)
    const derived = stored && stored.sourceSize === match.size ? stored : await extractFile(args.slug, name, match.key, match.size)
    if (isFailure(derived)) {
      return { slug: args.slug, file: name, bytes: match.size, text: null, textAvailable: false, note: `Text could not be extracted: ${derived.error} ${downloadNote}` }
    }
    const joined = derived.pages.length > 1
      ? derived.pages.map(p => `— page ${p.n} —\n${p.text}`).join('\n\n')
      : (derived.pages[0]?.text ?? '')
    return {
      slug: args.slug,
      file: name,
      bytes: match.size,
      pages: derived.pages.length,
      ...readWindow(joined, args.from, name),
    }
  }

  const buf = await getFile(match.key)
  return { slug: args.slug, file: name, bytes: match.size, ...readWindow(buf.toString('utf8'), args.from, name) }
}

/**
 * One window of a file's text, with the extraction cap applied first.
 *
 * The slice is taken from the whole extracted text, so `from: 24000` reads the
 * third window rather than the first one again; `DOCUMENT_MAX_CHARS` is a
 * ceiling on `total`, and when the file is longer than that the result says
 * how much of it is unreachable here rather than leaving the caller to infer
 * it from a `total` that stops at a round number.
 */
function readWindow(full: string, rawFrom: unknown, file: string): Record<string, unknown> {
  const readable = full.length > DOCUMENT_MAX_CHARS ? full.slice(0, DOCUMENT_MAX_CHARS) : full
  const from = offsetArg(rawFrom)
  const pastEnd = pastEndMessage(from, readable.length, `"${file}"`)
  if (pastEnd) throw new McpToolError(pastEnd)
  const window = textWindow(readable, from)
  const capped = full.length > DOCUMENT_MAX_CHARS
  return {
    text: window.text,
    textAvailable: true,
    ...windowFields(window),
    ...(capped
      ? {
          note: `Only the first ${DOCUMENT_MAX_CHARS.toLocaleString()} characters of this file can be read here; it holds ${full.length.toLocaleString()}. Query the dataset or read the source page for the rest.`,
        }
      : {}),
  }
}

// --- query_dataset ---------------------------------------------------------------

/** Example rows one call may ask for (P16-19). Was 20, which made a model
 *  that wanted a 40-row list take it in four `contains` slices. The 12,000-char
 *  tool-result clip still bounds the payload, so the worst case of a bigger
 *  number is a clipped result, not a bigger one. */
export const QUERY_LIMIT_MAX = 50
/** Rows returned when the caller says nothing. */
export const QUERY_LIMIT_DEFAULT = 8

/**
 * The P5-41 tool. `runQueryDataset` validates the slug, every filter and the
 * group-by column against the file's real columns and returns its refusals as
 * readable strings — exactly what a model needs, and the reason an unknown
 * column is an error naming the real ones rather than a zero-row success.
 *
 * Two things are added on top of the card a reader's query panel is built
 * from, because a model needs what a panel does not (P16-18, P16-19):
 *
 *  - a query that matched NOTHING comes back with the table's whole header
 *    and up to twelve values actually seen in each column the filters named,
 *    so `Tier = "1"` is answered with `"Tier 1", "Tier 2", …` instead of
 *    silence. The reader's card samples eight columns, which is the right
 *    number to render and the wrong number to learn a schema from;
 *  - `limit` is honoured up to fifty. The card's sample is eight rows because
 *    eight is what a panel shows.
 *
 * Both re-read the dataset through `readDataset`, which is the same cached
 * parse `runQueryDataset` just used — one parser, one cache (P5-31).
 */
export async function queryDataset(args: {
  slug: string
  filters?: unknown[]
  groupBy?: string
  limit?: number
}): Promise<Record<string, unknown>> {
  requireLibrary()
  const outcome = await runQueryDataset(args, await getKbIndex())
  if ('error' in outcome) throw new McpToolError(outcome.error)
  const { card, text } = outcome
  const limit = limitArg(args.limit)
  const schema = card.rowCount === 0 || (!card.groupBy && limit > (card.rows?.length ?? 0) && card.rowCount > (card.rows?.length ?? 0))
    ? await parsedFor(card.slug)
    : null

  return {
    slug: card.slug,
    title: card.title,
    filters: card.filters,
    ...(card.groupBy ? { groupBy: card.groupBy } : {}),
    ...(card.groups ? { groups: card.groups } : {}),
    rowCount: card.rowCount,
    // Nothing matched: the schema IS the answer, so the whole header goes
    // back, not the eight columns a card renders.
    ...(schema && card.rowCount === 0
      ? { columns: schema.columns.map(c => c.name), ...valuesSeenFor(schema, card.filters) }
      : card.columns
        ? { columns: card.columns }
        : {}),
    ...(card.rows ? { rows: schema && card.rowCount > 0 ? sampleRows(schema, card, limit) : card.rows } : {}),
    summary: text,
    href: appUrl(card.href),
    ...reference(card.title, card.href),
    ...(card.mapHref ? { mapHref: appUrl(card.mapHref) } : {}),
  }
}

/** A `limit` as a caller may have sent it, inside the schema's own bounds. */
function limitArg(raw: unknown): number {
  const n = Number(raw ?? QUERY_LIMIT_DEFAULT)
  if (!Number.isFinite(n)) return QUERY_LIMIT_DEFAULT
  return Math.min(QUERY_LIMIT_MAX, Math.max(1, Math.floor(n)))
}

/** The dataset behind a slug the query already ran against, or null if it
 *  cannot be read a second time. A hint is never worth failing a good query
 *  for, so this swallows what `runQueryDataset` would already have refused. */
async function parsedFor(slug: string): Promise<ParsedDataset | null> {
  try {
    return (await readDataset(slug)).parsed
  } catch {
    return null
  }
}

/** Up to twelve values seen in each column the filters named — the spelling
 *  a model got wrong, read off the column it got wrong (P16-18). */
function valuesSeenFor(parsed: ParsedDataset, filters: RowFilter[]): { valuesSeen?: Record<string, string[]> } {
  const valuesSeen: Record<string, string[]> = {}
  for (const column of new Set(filters.map(f => f.column))) {
    const values = distinctColumnValues(parsed, column, VALUES_SEEN_MAX)
    if (values.length) valuesSeen[column] = values
  }
  return Object.keys(valuesSeen).length ? { valuesSeen } : {}
}

/** The card's sample widened to the `limit` the caller asked for, over the
 *  same columns the card names so the rows and their headings still agree. */
function sampleRows(
  parsed: ParsedDataset,
  card: { filters: RowFilter[]; columns?: string[] },
  limit: number,
): Record<string, unknown>[] {
  const columns = card.columns ?? parsed.columns.map(c => c.name)
  return queryRows(parsed, { filter: card.filters, page: 1, limit }).rows.map(row => {
    const out: Record<string, unknown> = {}
    for (const column of columns) out[column] = (row as Record<string, unknown>)[column] ?? ''
    return out
  })
}

// --- Layers ------------------------------------------------------------------------

export interface PublicLayerRecord {
  id: string
  name: string
  category: string
  dataType: string
  direction: string
  unit: string
  range: { min: number; max: number }
  description: string
  source: string
  sourceUrl: string
  year: number | string
  /** Path under the site's public root, e.g. `/datasets/housing/x.csv`. */
  dataPath: string
  /** Column (CSV) or record field (JSON) holding this layer's value. */
  valueColumn: string
}

export const PUBLIC_LAYERS = publicLayerRegistry as PublicLayerRecord[]

function layerSummary(layer: PublicLayerRecord, detail = true): Record<string, unknown> {
  return {
    id: layer.id,
    name: layer.name,
    /** Every layer in the public registry is a county choropleth, so every one
     *  of them can be weighed into an index. Said out loud rather than left
     *  implied, because the HELD half of this list carries layers that cannot
     *  (CH-1), and one list with two shapes would be a list nobody can read. */
    geometry: 'county',
    scoreable: true,
    category: layer.category,
    // `detail` is `get_layer`; the list is terse for BOTH halves, for the
    // reason set out above `heldLayerSummary` — the public registry's 15
    // lines were spending 5,000 of the loop's 12,000-character budget, and
    // every one of those characters is a held county table the model does
    // not get to read.
    ...(detail ? { description: layer.description, dataType: layer.dataType, sourceUrl: layer.sourceUrl } : {}),
    unit: layer.unit,
    direction: layer.direction,
    range: layer.range,
    source: layer.source,
    year: layer.year,
    href: appUrl(`/layers/${encodeURIComponent(layer.id)}`),
    ...reference(layer.name, `/layers/${encodeURIComponent(layer.id)}`),
    ...(detail ? { mapHref: appUrl(`/?layers=${encodeURIComponent(layer.id)}`) } : {}),
  }
}

// --- The held layers (CH-1) ---------------------------------------------------------
//
// Why `list_layers` is terser than `get_layer`.
//
// Measured against the real library — 120 held ids, 97 of them measures of 33
// datasets — and the chat loop's 12,000-character clip. Listing every id on
// its own line with every field came to 77,000 characters, so the model read
// the 15 public layers and about five held ones: the ticket's own failure with
// extra steps, a county table nobody sees because the list was cut before it
// got there.
//
// Three things bring it under the clip, in the order they pay:
//
//  - A MEASURE NESTS under the layer it belongs to — a count in the list,
//    `{id: name}` in `get_layer`. 83 of the 120 ids are measures, and naming
//    them in the list cost 5,800 characters of the 12,000.
//  - NO `description`. A layer's NAME already says what it measures ("Fixed
//    broadband at 100/20 Mbps"); 140 characters of prose each cost five held
//    county tables.
//  - NO `dataType`, NO `dataset`, and no `held` flag. `unit` and `range` say
//    what the numbers are, the href already ends in the dataset's slug, and
//    the `internal-` prefix on the id already says "held".
//
// All of them are on `get_layer`, which is the call the model makes once it
// has picked a layer — and that is the right division: a list is for
// choosing, a record is for using. Measured after: 21 of 37 held lines inside
// the clip, which is every held COUNTY layer, and `scoreable: true` returns
// all of them in 11,500 characters, uncut.

/**
 * Why a layer cannot be weighed into a county index, in one phrase.
 *
 * `build_index` and `county_values` are both "one number per county", so the
 * honest answer for a point, line or state layer is not "no" but "not yet,
 * and here is what to do instead". The transcript this ticket comes from held
 * four scoreable county tables and said none were scoreable; the opposite
 * failure — a model that tries to index a point layer and gets a refusal it
 * cannot act on — is what this phrase is for.
 */
export function notScoreableBecause(geometry: LayerGeometry): string {
  if (geometry === 'point') return 'points \u2014 count it by county first or measure distance to it'
  if (geometry === 'line') return 'lines \u2014 measure distance to it rather than scoring it'
  return 'one value per state, not per county'
}

/** The catalog slug a held layer is a view OF: a measure or a composite is
 *  `<owner>~<column>`, and everything else is its own owner. */
function ownerSlugOf(entry: Pick<InternalLayerManifestEntry, 'slug'>): string {
  return splitDerivedLayerSlug(entry.slug)?.set ?? entry.slug
}

/**
 * The subject each held layer is filed under.
 *
 * `listInternalLayers` reads the layer BLOCK, which has no category — the
 * filing belongs to the catalog row the layer is a view of. One read of the
 * catalog (the same one `list_topics` makes) answers it for every layer at
 * once, measures and composites included, through their owner's slug. A read
 * that fails costs the list its categories and nothing else.
 */
async function heldLayerCategories(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const rows = await searchCatalog({}).catch(() => [])
  for (const row of rows) if (row.category) out.set(row.slug, row.category)
  return out
}

/**
 * One held layer, as compact as it can be said.
 *
 * `origin` is passed through as whatever the manifest called it rather than
 * being narrowed here: a dataset's own measure says `dataset`, a working-set
 * composite says `working-set`, and a point layer's roll-up (RU-2) says
 * `rollup` — three publishers of the same shape, and a tool that only knew
 * two would quietly drop the third.
 */
function heldLayerSummary(
  entry: InternalLayerManifestEntry,
  category: string,
  measures: InternalLayerManifestEntry[],
  detail = false,
): Record<string, unknown> {
  const scoreable = entry.geometry === 'county'
  const owner = ownerSlugOf(entry)
  const path = `/library/${encodeURIComponent(owner)}`
  // P7-10's three dates, with the ones this entry does not carry left out
  // rather than sent as empty strings: 120 layers × three blank fields is 360
  // lines of the result saying nothing.
  const dates = Object.fromEntries(Object.entries(entry.dates).filter(([, value]) => !!value))
  const shown = measures.slice(0, HELD_LAYER_MEASURES_MAX)
  return {
    id: entry.id,
    name: entry.name,
    geometry: entry.geometry,
    /** True exactly when `build_index` and `county_values` can read it:
     *  county geometry, measures, composites and roll-ups included. */
    scoreable,
    ...(scoreable ? {} : { notScoreable: notScoreableBecause(entry.geometry) }),
    ...(category ? { category } : {}),
    // DP-C1: what subject this layer files under — a dataset's own, a
    // measure's and a roll-up's inherited from it, a working-set composite's
    // own `'composite'`. Null (never sent) means nobody has filed the
    // dataset under a subject yet.
    ...(entry.topic ? { topic: entry.topic } : {}),
    ...(detail && entry.description ? { description: entry.description } : {}),
    unit: entry.unit,
    ...(detail ? { dataType: entry.dataType } : {}),
    direction: entry.direction,
    range: entry.range,
    ...(Object.keys(dates).length ? { dates } : {}),
    ...(entry.parent ? { parent: entry.parent } : {}),
    ...(entry.origin ? { origin: entry.origin } : {}),
    /**
     * This layer's own measures: the other numbers in the same file, each an
     * `internal-<slug>~<column>` layer of its own that `build_index` and
     * `county_values` take.
     *
     * A COUNT in the list and `{id: name}` in `get_layer` — see the note
     * above this function. The Layers list nests them the same way.
     */
    ...(measures.length
      ? { measures: detail ? Object.fromEntries(shown.map(m => [m.id, m.name])) : measures.length }
      : {}),
    ...(detail && measures.length > shown.length ? { measuresTotal: measures.length } : {}),
    source: entry.source,
    /** `dataset` is the catalog slug `get_entry` reads; `held` says this layer
     *  draws only for a signed-in session. Both are on `get_layer` only — in
     *  the list the `internal-` prefix on the id already says "held", and the
     *  href already ends in the dataset's slug. */
    ...(detail ? { dataset: owner, held: true } : {}),
    href: appUrl(path),
    ...reference(entry.name, path),
  }
}

/** Measures named by `get_layer`. Past this it is a column list rather than a
 *  record; `measuresTotal` says how many there really are, and `get_entry`
 *  names every column of the file. */
export const HELD_LAYER_MEASURES_MAX = 12

/**
 * The order the held half is listed in: county first, then point, line and
 * state.
 *
 * The chat loop clips a tool result at 12,000 characters, and a clipped
 * `list_layers` has to lose the layers that matter LEAST. The transcript's
 * failure was a model that could not find a scoreable county table, so the
 * county tables go first and a cut takes the point and line layers — which
 * `measure_proximity` finds through the working set anyway, and which
 * `geometry` fetches on their own.
 */
const GEOMETRY_ORDER: Record<LayerGeometry, number> = { county: 0, point: 1, line: 2, state: 3 }

/** Every held layer the session may see, measures nested under the layer they
 *  belong to, or an empty list when the library is off or unreadable. The
 *  public layers must still be listed if the held half fails: a layer list
 *  that throws is a conversation that cannot name a single layer. */
async function heldLayerSummaries(filter: {
  geometry?: string
  scoreable?: boolean
  topic?: string
}): Promise<{ layers: Record<string, unknown>[]; total: number; byGeometry: Record<string, number> }> {
  const empty = { layers: [], total: 0, byGeometry: {} }
  if (!isLibraryEnabled()) return empty
  const held = await listInternalLayers().catch(err => {
    console.error('[mcp] the held layers could not be listed:', (err as Error)?.message || err)
    return [] as InternalLayerManifestEntry[]
  })
  if (!held.length) return empty

  // A measure belongs to the layer named in its `parent`; one whose parent is
  // not in the manifest (a composite, which answers to its set) stands on its
  // own line.
  const owners = new Set(held.map(layer => layer.id))
  const measuresOf = new Map<string, InternalLayerManifestEntry[]>()
  const standalone: InternalLayerManifestEntry[] = []
  for (const layer of held) {
    if (layer.parent && owners.has(layer.parent)) {
      const list = measuresOf.get(layer.parent)
      if (list) list.push(layer)
      else measuresOf.set(layer.parent, [layer])
      continue
    }
    standalone.push(layer)
  }

  const byGeometry: Record<string, number> = {}
  for (const layer of held) byGeometry[layer.geometry] = (byGeometry[layer.geometry] ?? 0) + 1

  const categories = await heldLayerCategories()
  const wanted = standalone
    .filter(layer => !filter.geometry || layer.geometry === filter.geometry)
    .filter(layer => filter.scoreable === undefined || (layer.geometry === 'county') === filter.scoreable)
    // DP-C1: a measure and a roll-up always carry their parent's topic, so
    // filtering the standalone layers is filtering the whole group they head.
    .filter(layer => !filter.topic || layer.topic === filter.topic)
  // A stable sort over `listInternalLayers`' own order, which is the
  // dataset's title — so within a geometry the list reads alphabetically.
  const ordered = wanted
    .map((layer, position) => ({ layer, position }))
    .sort((a, b) => GEOMETRY_ORDER[a.layer.geometry] - GEOMETRY_ORDER[b.layer.geometry] || a.position - b.position)
    .map(row => row.layer)

  return {
    layers: ordered.map(layer =>
      heldLayerSummary(layer, categories.get(ownerSlugOf(layer)) ?? '', measuresOf.get(layer.id) ?? []),
    ),
    total: held.length,
    byGeometry,
  }
}

/**
 * Every layer this session can draw or score (CH-1).
 *
 * It used to be the 15 public ones, which meant the assistant could never
 * learn that a held id existed: the transcript this comes from held four
 * scoreable county tables and answered that none of them were scoreable.
 *
 * `count` is the total number of layer IDS the session can reach — the public
 * layers, the held layers listed here, and the measures nested inside them —
 * so it does not disagree with what the result opens (P6-23). `heldLayers`
 * and `byGeometry` split it, and `scoreableLayers` answers "how many of these
 * can go into an index" without counting the list.
 */
export async function listLayers(args: { geometry?: string; scoreable?: boolean; topic?: string } = {}): Promise<Record<string, unknown>> {
  const narrowed = !!args.geometry || args.scoreable !== undefined || !!args.topic
  // The public registry is county layers only, so a point/line/state filter
  // excludes all of it and `scoreable: false` does too.
  const wantsPublic =
    (!args.geometry || args.geometry === 'county') && (args.scoreable === undefined || args.scoreable)
  // DP-C1: the public registry's own `category` IS a taxonomy topic id
  // already (the taxonomy's `layerCategory` field is exactly this), so
  // filtering it costs no extra lookup.
  const publicLayers = wantsPublic
    ? PUBLIC_LAYERS.filter(layer => !args.topic || layer.category === args.topic).map(layer => layerSummary(layer, false))
    : []
  const held = await heldLayerSummaries(args)
  const layers = [...publicLayers, ...held.layers]
  const nested = held.layers.reduce((total, layer) => total + Number(layer.measures ?? 0), 0)
  const geometryCount = (geometry: LayerGeometry) => held.byGeometry[geometry] ?? 0
  return {
    count: publicLayers.length + held.total,
    publicLayers: publicLayers.length,
    /** Every held id, including the measures nested on the lines below. */
    heldLayers: held.total,
    /**
     * The counts, as SCALARS and not as one `byGeometry` object.
     *
     * `reference.ts` renders a list result as a header line of `key: value`
     * pairs and an object has no scalar text, so a nested count object is
     * dropped from what the model reads without a word. These are the numbers
     * that make "none of them is scoreable" an impossible answer — the first
     * line of the result says 112 are — so they must survive the rendering.
     */
    countyLayers: geometryCount('county'),
    pointLayers: geometryCount('point'),
    lineLayers: geometryCount('line'),
    stateLayers: geometryCount('state'),
    scoreableLayers: publicLayers.length + geometryCount('county'),
    /** How many layer ids are nested as `measures` rather than listed. */
    nestedMeasures: nested,
    ...(narrowed
      ? {
          filtered: [
            args.geometry ? `geometry=${args.geometry}` : '',
            args.scoreable === undefined ? '' : `scoreable=${args.scoreable}`,
            args.topic ? `topic=${args.topic}` : '',
          ]
            .filter(Boolean)
            .join(' '),
        }
      : {}),
    layers,
  }
}

/**
 * What to say when an id names neither half of the list.
 *
 * RF-4: with the real ids in it. The transcript's model asked for
 * `internal-broadband-county~pct_locations_100_20`, a column it remembered,
 * and was told only the SHAPE of an id, which it already had right. So an
 * unknown measure of a held dataset answers with that dataset's measures, and
 * any other unknown held id with the nearest ones (`nearestSlugs`, CH-5's
 * rule, and its floor: nothing is suggested when nothing is near).
 */
function noSuchLayer(id: string, held: InternalLayerManifestEntry[] = []): string {
  const base = `No map layer with the id "${id}".`
  const shapes =
    `Call list_layers for the ids: a public one is a bare name ` +
    `like "pct_Black", a held one is "${INTERNAL_LAYER_ID_PREFIX}<slug>" for a dataset's own layer or ` +
    `"${INTERNAL_LAYER_ID_PREFIX}<slug>${DERIVED_LAYER_SEPARATOR}<column>" for one of its measures.`

  const prefixed = id.startsWith(INTERNAL_LAYER_ID_PREFIX)
  const [slug, column] = (prefixed ? id.slice(INTERNAL_LAYER_ID_PREFIX.length) : id).split(DERIVED_LAYER_SEPARATOR)
  if (!prefixed && column === undefined) return `${base} ${shapes}`

  if (column !== undefined) {
    const ownerId = `${INTERNAL_LAYER_ID_PREFIX}${slug}`
    const own = held.find(l => l.id === ownerId)
    // By id rather than by `parent`, so a working set's index columns, which
    // have no parent, are found too.
    const measures = held.filter(l => l.id.startsWith(`${ownerId}${DERIVED_LAYER_SEPARATOR}`))
    if (own || measures.length) {
      const named = measures.map(l => `${l.id.slice(ownerId.length)} (${l.name})`).join(', ')
      return [
        base,
        // The dataset's own column is not one of its measures: asking for it
        // by name is asking for the dataset's own layer.
        own?.valueKey && own.valueKey === column
          ? `"${column}" is what the dataset's own layer already shows: use "${ownerId}" (${own.name}).`
          : own
            ? `The dataset's own layer is "${ownerId}" (${own.name}).`
            : '',
        named ? `${slug} has: ${named}. Put one straight after "${ownerId}".` : `${slug} has no other measures.`,
      ]
        .filter(Boolean)
        .join(' ')
    }
  }

  // The lines `list_layers` shows: every dataset's own layer and every index
  // column, but not a measure whose dataset is already a candidate.
  const heldIds = new Set(held.map(l => l.id))
  const nearest = nearestSlugs(
    slug,
    held.filter(l => !l.parent || !heldIds.has(l.parent)).map(l => ({ slug: l.slug, title: l.name })),
  )
  if (!nearest.length) return `${base} ${shapes}`
  const ids = nearest.map(s => `"${INTERNAL_LAYER_ID_PREFIX}${s}"`).join(', ')
  return `${base} The nearest held ids are ${ids}. ${shapes}`
}

export async function getLayer(args: { id: string }): Promise<Record<string, unknown>> {
  const layer = PUBLIC_LAYERS.find(l => l.id === args.id)
  if (layer) return layerSummary(layer)
  let held: InternalLayerManifestEntry[] = []
  if (isLibraryEnabled()) {
    held = await listInternalLayers().catch(() => [] as InternalLayerManifestEntry[])
    const entry = held.find(l => l.id === args.id)
    if (entry) {
      const categories = await heldLayerCategories()
      // One layer, so its own measures are listed here in full and the
      // description is not clipped — this is the call `list_layers` points at.
      const measures = held.filter(l => l.parent === entry.id)
      return heldLayerSummary(entry, categories.get(ownerSlugOf(entry)) ?? '', measures, true)
    }
  }
  throw new McpToolError(noSuchLayer(args.id, held))
}

// --- county_values -----------------------------------------------------------------

export const COUNTY_VALUES_MAX = 200
/** Parsed layer files held in memory. Each is a county-sized map (~3k rows);
 *  a handful is a few MB, and re-parsing a CSV per tool call is the thing
 *  worth avoiding. Oldest entry is dropped when the cap is reached. */
export const LAYER_CACHE_MAX_FILES = 6
const layerCache = new Map<string, Record<string, number | string>>()

/** Tests (and a data refresh) need to forget what was parsed. */
export function clearLayerValueCache(): void {
  layerCache.clear()
}

/** 5-digit county FIPS from the spellings these files use. Same rule as
 *  services/internalLayers.ts `normalizeGeoId`, applied to public files. */
export function normalizeGeoid(raw: unknown): string | null {
  const t = String(raw ?? '').trim()
  const affgeoid = /US(\d{5})$/.exec(t)
  if (affgeoid) return affgeoid[1]
  if (/^\d{1,5}$/.test(t)) return t.padStart(5, '0')
  return null
}

function numberOrString(raw: unknown): number | string | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw !== 'string') return null
  const t = raw.trim()
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : t
}

/** GEOID column in a public dataset CSV: they all ship one, spelled `GEOID`
 *  or `fips`, so a header match is enough and guessing is not needed. */
export function pickGeoidColumn(columns: string[]): string | null {
  const byName = columns.find(c => /^(geo_?id|fips|county_?fips)$/i.test(c.trim()))
  return byName ?? null
}

/** `{ GEOID → value }` from a CSV's text. Exported for the suite: the
 *  file-reading half below is environment, this half is the logic. */
export function parseLayerCsv(text: string, valueColumn: string): Record<string, number | string> {
  const parsed = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: true,
    transformHeader: h => h.trim(),
  })
  const columns = parsed.meta.fields ?? []
  const geoColumn = pickGeoidColumn(columns)
  if (!geoColumn) {
    throw new McpToolError(`That layer's file has no GEOID column (columns: ${columns.join(', ')}).`)
  }
  if (!columns.includes(valueColumn)) {
    throw new McpToolError(`That layer's file has no "${valueColumn}" column (columns: ${columns.join(', ')}).`)
  }
  const values: Record<string, number | string> = {}
  for (const row of parsed.data) {
    const geoid = normalizeGeoid(row[geoColumn])
    const value = numberOrString(row[valueColumn])
    if (geoid === null || value === null) continue
    values[geoid] = value
  }
  return values
}

/** `{ GEOID → value }` from a JSON file keyed by GEOID — the precomputed
 *  score and contamination files, whose records are objects (or, for the
 *  simplest ones, a bare number). */
export function parseLayerJson(text: string, valueColumn: string): Record<string, number | string> {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    throw new McpToolError("That layer's data file could not be read.")
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new McpToolError("That layer's data file is not keyed by county.")
  }
  const values: Record<string, number | string> = {}
  for (const [key, record] of Object.entries(doc as Record<string, unknown>)) {
    const geoid = normalizeGeoid(key)
    if (geoid === null) continue
    const raw =
      record && typeof record === 'object' && !Array.isArray(record)
        ? (record as Record<string, unknown>)[valueColumn]
        : record
    const value = numberOrString(raw)
    if (value === null) continue
    values[geoid] = value
  }
  return values
}

/**
 * Where a layer's numbers come from. The datasets are static files served by
 * the site, and in a normal checkout they sit right next to the server
 * package — so read the disk first (no network, always current with the repo)
 * and fall back to the deployed site when the server runs without them
 * (a container built from server/ alone).
 */
async function loadLayerFile(dataPath: string): Promise<string> {
  const relative = dataPath.replace(/^\/+/, '')
  const local = fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url))
  try {
    return await readFile(local, 'utf8')
  } catch {
    /* not in this deployment — try the site */
  }
  const site = publicSiteUrl()
  if (!site) {
    throw new McpToolError(
      'County values are unavailable on this server: the dataset files are not present and PUBLIC_SITE_URL is not configured.',
    )
  }
  const res = await fetch(`${site}/${relative}`)
  if (!res.ok) throw new McpToolError(`That layer's data file could not be fetched (${res.status}).`)
  return await res.text()
}

async function layerValues(layer: PublicLayerRecord): Promise<Record<string, number | string>> {
  const cached = layerCache.get(layer.id)
  if (cached) return cached
  const text = await loadLayerFile(layer.dataPath)
  const values = layer.dataPath.toLowerCase().endsWith('.json')
    ? parseLayerJson(text, layer.valueColumn)
    : parseLayerCsv(text, layer.valueColumn)
  if (layerCache.size >= LAYER_CACHE_MAX_FILES) {
    const oldest = layerCache.keys().next().value
    if (oldest !== undefined) layerCache.delete(oldest)
  }
  layerCache.set(layer.id, values)
  return values
}

/**
 * What `county_values` needs of a layer, whichever half of the list it came
 * from (CH-1): how to label the numbers, and the numbers.
 *
 * The two halves read from different places — a public layer is a static file
 * under the site's root, a held one is a library dataset projected by
 * `readInternalLayerValues` — and this is the one shape they meet in, so the
 * answer the model gets does not depend on which it asked for.
 */
interface CountyValueSource {
  id: string
  name: string
  unit: string
  direction: string
  source: string
  year: number | string
  values: Record<string, number | string>
  /** `true` for a held layer, so the result says which library it came from. */
  held: boolean
  /** How the layer reads its blanks and zeros, when it says (public layers). */
  missing?: MissingValues
}

/**
 * A held county layer's numbers, through `internalLayers.ts` (CH-1).
 *
 * Imported, not reimplemented: the projection that puts one number per county
 * on the map is the projection a tool result must quote, or the map and the
 * conversation would be able to disagree about the same county. Measures
 * (`internal-<slug>~<column>`), working-set composites and roll-ups all come
 * through here, because `readInternalLayerValues` already routes an id with a
 * `~` in it by its owner's kind.
 */
async function heldCountyValues(layerId: string): Promise<CountyValueSource> {
  if (!isLibraryEnabled()) throw new McpToolError(noSuchLayer(layerId))
  const held = await listInternalLayers().catch(() => [] as InternalLayerManifestEntry[])
  const entry = held.find(l => l.id === layerId)
  if (!entry) throw new McpToolError(noSuchLayer(layerId, held))
  if (entry.geometry !== 'county') {
    throw new McpToolError(
      `"${layerId}" has no value per county — ${notScoreableBecause(entry.geometry)}. ` +
        'county_values reads one number per county; get_layer says what this layer is instead.',
    )
  }
  let payload
  try {
    payload = await readInternalLayerValues(entry.slug)
  } catch (err) {
    const why = (err as { message?: string })?.message
    throw new McpToolError(
      `"${layerId}" could not be read${why && why !== 'not found' ? `: ${why}` : ' — its file is missing or unreadable'}.`,
    )
  }
  if (payload.geometry !== 'county') {
    throw new McpToolError(`"${layerId}" does not carry one number per county.`)
  }
  return {
    id: entry.id,
    name: entry.name,
    unit: entry.unit,
    direction: entry.direction,
    source: entry.source,
    year: entry.year,
    values: payload.values,
    held: true,
  }
}

export async function countyValues(args: { layerId: string; geoids: string[] }): Promise<Record<string, unknown>> {
  if (args.geoids.length === 0) throw new McpToolError('Pass at least one 5-digit county GEOID.')
  if (args.geoids.length > COUNTY_VALUES_MAX) {
    throw new McpToolError(`county_values reads at most ${COUNTY_VALUES_MAX} counties at a time.`)
  }
  const publicLayer = PUBLIC_LAYERS.find(l => l.id === args.layerId)
  const layer: CountyValueSource = publicLayer
    ? {
        id: publicLayer.id,
        name: publicLayer.name,
        unit: publicLayer.unit,
        direction: publicLayer.direction,
        source: publicLayer.source,
        year: publicLayer.year,
        values: await layerValues(publicLayer),
        held: false,
        missing: (publicLayer as { missing?: MissingValues }).missing,
      }
    : await heldCountyValues(args.layerId)
  // A county with no value is reported as null rather than dropped: "we have
  // no number for this one" is the answer to half the questions asked here.
  const missing = layer.missing
  const rows = args.geoids.map(raw => {
    const geoid = normalizeGeoid(raw)
    // The layer's own reading of a stored 0 (`missing.zero`): a $0 wage is no
    // figure, and is reported as null like any other gap.
    const stored = geoid === null ? null : (layer.values[geoid] ?? null)
    if (geoid !== null && stored === null && missing?.absent === 'zero') {
      // The layer reads a county it leaves out as a real 0 — for a county of
      // its own vintage, which is the map's outlines'. Said as a number, with
      // the reason beside it: handed a null and a sentence about nulls, the
      // model called a county with no listed site "a data gap".
      return DRAWN_COUNTIES.has(geoid)
        ? { geoid, value: 0, note: missing.note ?? 'Not in the file, which lists only counties with something to count: 0.' }
        : { geoid, value: null, note: 'This county code is newer than the data, so the layer says nothing about it.' }
    }
    if (geoid !== null && missing?.zero === 'not_reported' && Number(stored) === 0) {
      return { geoid, value: null, note: missing.note ?? 'The source has 0 here, which means no figure was published.' }
    }
    const value = stored
    return {
      geoid: geoid ?? String(raw),
      value,
      ...(geoid === null ? { note: 'not a 5-digit county GEOID' } : {}),
    }
  })
  return {
    layerId: layer.id,
    layer: layer.name,
    unit: layer.unit,
    direction: layer.direction,
    source: layer.source,
    year: layer.year,
    ...(layer.held ? { held: true } : {}),
    counties: rows,
    found: rows.filter(r => r.value !== null).length,
  }
}

/** The counties the map draws (`npm run export:layers`). */
const DRAWN_COUNTIES: ReadonlySet<string> = new Set(drawnCounties as string[])

/** The registry's `LayerDefinition.missing`, as exported to the server. */
interface MissingValues {
  zero?: 'value' | 'not_reported'
  absent?: 'no_data' | 'zero'
  note?: string
}

// --- Saved views ---------------------------------------------------------------------

export async function listViews(): Promise<Record<string, unknown>> {
  requireLibrary()
  const entries = await searchCatalog({ kind: 'view' })
  const views = entries.map(e => ({
    slug: e.slug,
    name: e.title,
    savedBy: typeof e.meta.savedBy === 'string' ? e.meta.savedBy : '',
    savedAt: typeof e.meta.savedAt === 'string' ? e.meta.savedAt : '',
    resultCount: typeof e.meta.resultCount === 'number' ? e.meta.resultCount : 0,
    layers: Array.isArray(e.meta.layers) ? e.meta.layers : [],
    href: viewUrl(e.slug),
    ...reference(e.title, viewPath(e.slug)),
  }))
  views.sort((a, b) => b.savedAt.localeCompare(a.savedAt))
  return { count: views.length, views }
}

export async function getView(args: { slug: string }): Promise<Record<string, unknown>> {
  requireLibrary()
  const view = await getSavedView(args.slug)
  if (!view) throw new McpToolError(`No saved view with the slug "${args.slug}".`)
  return {
    slug: view.slug,
    name: view.name,
    savedBy: view.savedBy,
    savedAt: view.savedAt,
    state: view.state,
    results: view.results,
    href: viewUrl(view.slug),
    ...reference(view.name, viewPath(view.slug)),
  }
}

/**
 * What a working set HOLDS (P10-2).
 *
 * The gap this fills: both surfaces could FIND a set (`search_library` with
 * kind `working-set`) and WRITE columns onto it (`build_index`,
 * `measure_proximity`), and neither could read what was in one. So
 * `build_index` has to tell the model to source layer ids from `list_layers`
 * — the whole library's layers — and then say "Must be one the working set
 * names" and hope. This is the tool that makes that stop being a guess.
 *
 * Derived columns come back as metadata WITHOUT their values. A proximity
 * column over 190,000 rows must never ride in a tool result; `county_values`
 * on the column's own layer id is how a reader gets numbers, and the id is
 * right here.
 */
export async function getWorkingSetTool(
  args: { slug: string },
  ctx?: McpToolContext,
): Promise<Record<string, unknown>> {
  requireLibrary()
  // DP-B1: published and archived sets for anyone, plus the caller's own
  // drafts. Somebody else's draft reads as "no working set with that slug" —
  // the same answer the HTTP route gives, and for the same reason.
  const set = await getWorkingSet(args.slug, { actor: { id: ctx?.user?.id ?? null, role: ctx?.user?.role } })
  if (!set) throw new McpToolError(`No working set with the slug "${args.slug}".`)

  const internal = await listInternalLayers().catch(() => [])
  const geometryOf = new Map(internal.map(l => [l.id, l.geometry]))
  const nameOf = new Map(internal.map(l => [l.id, l.name]))

  const columns = readDerivedColumns(set.derived).map(column => ({
    id: column.id,
    label: column.label ?? column.id,
    unit: column.unit ?? '',
    method: column.method ?? '',
    computedAt: column.computedAt ?? '',
    kind: typeof column.analysis?.type === 'string' ? column.analysis.type : 'unknown',
    /** A composite draws as a county layer of its own; this is that id. */
    layerId: `${INTERNAL_LAYER_ID_PREFIX}${set.slug}~${column.id}`,
  }))

  return {
    slug: set.slug,
    name: set.title,
    purpose: set.purpose,
    /** DP-B1: `draft` (this person's, private), `published` (the team's) or
     *  `archived` (put away — still readable, out of every list). */
    status: set.status,
    ...(set.whatItAnswers ? { whatItAnswers: set.whatItAnswers } : {}),
    owner: set.savedBy,
    ...(set.status === 'draft'
      ? {
          note: 'This is a DRAFT and only this person can see it. publish_working_set puts it in the library, and needs what it is for and what it answers.',
        }
      : {}),
    /** Catalog slugs. `get_entry` reads any one of them. */
    datasets: set.datasets,
    /** The held table the set is ABOUT, when it has one — what proximity
     *  measures FROM, and why `measure_proximity` refuses without it. */
    sites: set.sites,
    layers: set.layers.map(id => ({
      id,
      name: nameOf.get(id) ?? id,
      /** county layers can be weighed into an index; point and line cannot. */
      geometry: geometryOf.get(id) ?? 'unknown',
    })),
    /** Metadata only — ask `county_values` for a column's numbers, by its
     *  `layerId`. */
    derivedColumns: columns,
    countyLayers: set.layers.filter(id => geometryOf.get(id) === 'county').length,
    href: appUrl(`/sets/${encodeURIComponent(set.slug)}`),
    ...reference(set.title, `/sets/${encodeURIComponent(set.slug)}`),
  }
}

/**
 * The sets a person can work with (DP-B8).
 *
 * There was no such tool: both surfaces could FIND a set through
 * `search_library` with kind `working-set` and read one with
 * `get_working_set`, and neither could answer "what sets do I have". That
 * matters more now than it did, because a DRAFT has no catalog row — being
 * out of the catalog is what makes it private — so `search_library` cannot
 * find one however it is asked. This is the only read that lists them.
 *
 * Published sets plus the caller's own drafts, every row with its `status`,
 * newest edit first within each group (drafts lead, because they are what
 * somebody is in the middle of). Counts rather than member lists: a set of
 * eleven cannot list them in a row, and `get_working_set` is one call away.
 */
export async function listWorkingSetsTool(
  args: { status?: string },
  ctx?: McpToolContext,
): Promise<Record<string, unknown>> {
  requireLibrary()
  const asked = args.status && isWorkingSetStatus(args.status) ? args.status : undefined
  if (args.status && !asked) {
    throw new McpToolError(`status is one of ${WORKING_SET_STATUSES.join(', ')}.`)
  }
  const sets = await listWorkingSets({
    actor: { id: ctx?.user?.id ?? null, role: ctx?.user?.role },
    ...(asked ? { status: asked } : {}),
  })
  return {
    count: sets.length,
    sets: sets.map(set => ({
      slug: set.slug,
      name: set.title,
      status: set.status,
      purpose: set.purpose,
      ...(set.whatItAnswers ? { whatItAnswers: set.whatItAnswers } : {}),
      owner: set.savedBy,
      datasets: set.datasets.length,
      layers: set.layers.length,
      derivedColumns: Array.isArray(set.derived) ? set.derived.length : 0,
      ...(set.sites ? { sites: set.sites } : {}),
      updatedAt: set.updatedAt ?? set.savedAt,
      href: appUrl(`/sets/${encodeURIComponent(set.slug)}`),
      ...reference(set.title, `/sets/${encodeURIComponent(set.slug)}`),
    })),
  }
}

// --- ask ---------------------------------------------------------------------------

export const ASK_QUESTION_MAX = 500

export async function ask(args: { question: string }): Promise<Record<string, unknown>> {
  requireLibrary()
  const question = args.question.trim()
  if (question.length < 3) throw new McpToolError('Ask a question — a few words at least.')
  if (question.length > ASK_QUESTION_MAX) {
    throw new McpToolError(`That question is too long (${ASK_QUESTION_MAX} characters max).`)
  }
  let result
  try {
    result = await askKb({ question })
  } catch (err) {
    console.error('[mcp] ask failed:', (err as Error)?.message || err)
    throw new McpToolError('The answering service is unavailable right now.')
  }
  return {
    answer: result.answer,
    sources: result.sources.map(s => ({ ...s, href: appUrl(s.href) })),
    queries: result.queries.map(q => ({ ...q, href: appUrl(q.href) })),
    read: result.counts,
  }
}

// --- The tool table ------------------------------------------------------------------

/**
 * Who is calling, for the tools that need to know (P5-52 writes). Read tools
 * ignore it — nothing they return depends on who asked.
 */
export interface McpToolContext {
  user: InternalUser
  /**
   * The program doing the work, in words: an OAuth client's registered
   * `client_name` ("ChatGPT"), or a personal token's own name ("Claude
   * Desktop — laptop"). Every write records it as `detail.via`, which is what
   * puts "via ChatGPT" on the activity feed.
   */
  via: string
  /** The caller's address, so a fetch's model budget bills where a browser
   *  drop would have. */
  clientIp?: string
}

export interface McpToolDefinition {
  name: string
  title: string
  description: string
  /** Zod raw shape — the SDK turns it into the JSON Schema clients see. */
  inputSchema: z.ZodRawShape
  /** P5-52: this tool changes the library. It needs the `write` scope and is
   *  annotated `readOnlyHint: false` so a host can prompt before running it. */
  write?: boolean
  /** Running it twice with the same arguments leaves the same result. */
  idempotent?: boolean
  /** P5-59: this tool reaches a server outside this one, so a host is told
   *  `openWorldHint: true` — the same annotation `fetch_for_place` carries. */
  openWorld?: boolean
  run: (args: any, ctx: McpToolContext) => Promise<unknown>
}

/**
 * "What is this link, and can we use it?" (P5-59).
 *
 * Read-only in the sense that matters: it creates NOTHING. No entry, no
 * manifest, no plan — an assistant can look at a URL a person pasted into a
 * chat and say what it is and how it would come in, and the researcher still
 * has to drop it. It does reach the outside world, hence the annotation.
 */
export async function inspectLink(args: { url?: unknown }, _ctx: McpToolContext): Promise<Record<string, unknown>> {
  const raw = typeof args?.url === 'string' ? args.url.trim() : ''
  if (!raw) throw new McpToolError('Give a public http(s) URL to look at.')
  const inspection = await inspectUrl(raw)
  // P5-82: the same verdict the catalog puts on a row, for a link that is not
  // an entry yet — asked of a row made up on the spot from this inspection.
  const readiness = readinessOf({ kind: 'incoming', meta: { inspection }, files: [] })
  if (inspection.kind === 'unreachable') {
    return {
      kind: 'unreachable',
      summary: inspectionSummary(inspection),
      notes: inspection.notes ?? [],
      readiness,
      checkedAt: inspection.checkedAt,
    }
  }
  const proposal = proposeSource(inspection)
  const plan = proposeIngestPlan(inspection)
  return {
    kind: inspection.kind,
    confidence: inspection.confidence,
    summary: inspectionSummary(inspection),
    title: inspection.title,
    provider: inspection.provider,
    endpoint: inspection.finalUrl,
    geometry: inspection.geometry,
    rowCount: inspection.rowCount,
    formats: inspection.formats,
    fields: (inspection.fields ?? []).map(f => f.name),
    layers: inspection.layers,
    // P5-61: each kept link now carries the role and the reason it survived
    // the prune, and the raw count says how many were left out.
    links: inspection.links,
    candidates: inspection.candidates,
    pruned: inspection.pruned,
    /** P5-61: what the page's prose said, when the page was prose. */
    readFromThePage: inspection.prose,
    license: inspection.license,
    updateCadence: inspection.cadence,
    notes: inspection.notes ?? [],
    suggestedSource: proposal.source,
    inferred: proposal.inferred,
    /** P5-61: the sentence behind each field read from words. */
    evidence: proposal.evidence,
    suggestedPlan: plan ? { ...plan, whatHappensNext: planSummary(plan.plan, plan.mode) } : null,
    readiness,
    checkedAt: inspection.checkedAt,
  }
}

const WEB_SEARCH_QUERY_MAX = 200
const WEB_SEARCH_COUNT_MAX = 8
const WEB_SEARCH_DEFAULT_COUNT = 8
const WEB_SEARCH_FRESHNESS = ['day', 'week', 'month', 'year'] as const

/**
 * "Look something up on the web" (P16-7). The library is searched first —
 * this tool is for what the library cannot hold: current events, a
 * program's status, an outside organization. Brave Search behind
 * `SearchBackend`; `searchWeb` applies the cache, dedupe, host filter and
 * cap every backend shares, and meters the call.
 *
 * Reaches the outside world (`openWorld: true`) but creates nothing — the
 * results are leads for the model to read or hand to `fetch_page` (P16-8),
 * never facts to repeat as settled.
 */
export async function webSearchTool(
  args: { query?: unknown; count?: unknown; freshness?: unknown; site?: unknown },
  _ctx: McpToolContext,
): Promise<Record<string, unknown>> {
  const apiKey = process.env.BRAVE_SEARCH_API_KEY
  if (!apiKey) throw new McpToolError('Web search is not configured on this server.')
  const query = typeof args?.query === 'string' ? args.query.trim() : ''
  if (query.length < 3) throw new McpToolError('Give a search query of at least 3 characters.')
  const site = typeof args?.site === 'string' ? args.site.trim() : ''
  const count =
    typeof args?.count === 'number' && Number.isFinite(args.count)
      ? Math.min(WEB_SEARCH_COUNT_MAX, Math.max(1, Math.floor(args.count)))
      : WEB_SEARCH_DEFAULT_COUNT
  const freshness = (WEB_SEARCH_FRESHNESS as readonly string[]).includes(args?.freshness as string)
    ? (args?.freshness as SearchQuery['freshness'])
    : undefined

  const backend = createBraveSearchBackend({ apiKey })
  try {
    const results = await searchWeb(backend, { query, count, freshness, site: site || undefined })
    return { results }
  } catch (err) {
    // SearchBackendError's message is already reader-safe (P16-7: no key,
    // no URL) — carried through as an McpToolError so it reaches the model
    // verbatim instead of the generic failure text an unrecognised error
    // gets from chatLoop.ts's runTool / routes/mcp.ts's toolFailure.
    if (err instanceof SearchBackendError) throw new McpToolError(err.message)
    throw err
  }
}

/**
 * The organizations table's own schema, in the description.
 *
 * Normally a tool description says nothing about one dataset — but this is the
 * table every organisation question needs, and the postmortem's false negative
 * is exactly a model guessing `name` for `Organization` and `"1"` for
 * `"Tier 1"`. Naming them costs a few hundred static, cacheable characters and
 * saves the four probing calls that discovered them one refusal at a time.
 *
 * Read off `library-data/library/datasets/organizations/organizations.csv`;
 * `mcpTools.test.ts` re-reads that file and fails if this list has drifted.
 */
const ORGANIZATIONS_SCHEMA_NOTE =
  'The "organizations" table — the one every organisation question needs — has these columns, spelled exactly: ' +
  '#, Organization, Tier, Executive Director / CEO, Board Chair, Known Board Members / Leadership, ' +
  'Major Foundation / Institutional Funders, Extraction Source, Data Status, HQ City, HQ State, HQ Street Address, ' +
  'Website, EIN, hq_source, hq_confidence, hq_notes, hq_conflict, hq_alt_location, enrichment_notes, lat, lng, ' +
  'GEOID, geocode_method, geocode_confidence, hq_alt_geoid, hq_same_county. ' +
  'An organisation\'s name is in "Organization", never "name"; its state is in "HQ State", a two-letter code. ' +
  'Its "Tier" values are "Tier 1", "Tier 2", "Tier 3" and "Unverified" — never a bare number.'

/** The character offset the three reading tools take (P16-20). */
const fromArg = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe('Character offset to read from (default 0). Pass the "next" the previous read returned.')

const filterSchema = z
  .object({
    column: z.string().describe('A column name from the table, spelled exactly.'),
    op: z.enum(['eq', 'contains', 'gte', 'lte', 'empty', 'notEmpty']),
    value: z.string().optional().describe('The value to compare against (not needed for empty / notEmpty).'),
  })
  .describe('One condition a row must meet.')

/** Zod wants a non-empty tuple; the taxonomy is a plain array. */
const TOPIC_ENUM = TOPICS.map(t => t.id) as [string, ...string[]]
const SHAPE_ENUM = SHAPES.map(s => s.id) as [string, ...string[]]
/** P6-19: the scopes, plus the word for the rows nothing could place. A STATE
 *  is not in here — it goes in `state`, which takes any of its spellings. */
const COVERAGE_ENUM = [NO_COVERAGE, ...COVERAGE_SCOPE_IDS] as [string, ...string[]]

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'search_library',
    title: 'Search the library',
    description:
      'Search the internal research library by name and by contents. Returns matching entries — wiki pages, datasets, documents, notes, saved views, and data sources (pointers to datasets held elsewhere, with how to query them for a place) — each with its slug, kind, title, category, who published it (organization), what kind of thing it is (shape), how much ground it covers (coverage, coverageLabel, coverageStates), a one-line description, a link (\"href\"), the reference to write when you name it (\"ref\": the markdown link `[Title](/path)` — copy it as it stands), and "whatItAnswers": one line naming a question that dataset can answer. Choose between results on whatItAnswers where they have one — it is the only field that says what the data can be ASKED, rather than what subject it belongs to — and treat it as a claim no person may have checked (get_entry says which values are unverified). An empty whatItAnswers means nobody has written one, not that the dataset answers nothing. Each result also carries "dates": when the data is from, as three separate facts — "covers" is the period the data DESCRIBES (a 2019-2023 survey is about 2019-2023 however recently we pulled it), "published" is when the publisher put it out, and "fetched" is when we pulled it. Say which one you are quoting, and never read "updatedAt" as a date about the data: it is when the bytes last moved in our own storage, so re-pushing a 2019 file moves it to today. "covers" being old is not a problem; "published" being old on something that claims to be current IS, and is worth saying out loud. Some results are a ROW inside a table rather than an entry of their own: kind "row", the row\'s name as its title, the table it lives in as "dataset" and "datasetTitle", the row\'s own words as its description, and a link that opens the table at that row. An organisation, site or facility this library knows is usually a row, so a search for one finds it — and query_dataset on its "dataset" is still how you count rows or break them down. Use this first when you do not already know the slug of the thing you need. To answer "what do we have for Georgia?", pass state="GA" — that returns the entries whose own ground includes Georgia; nationwide datasets are deliberately NOT among them, so ask again with coverage="national" when the answer should include those too. A result that DRAWS also carries "layerId" (the held layer id, "internal-<slug>"), "geometry" (county, point, line or state) and "measures" — the dataset’s other numbers as {"internal-<slug>~<column>": name}, the ids to pass to build_index or county_values, with "measuresTotal" when there are more than are listed (list_layers has them all, with their units and directions) — and a row hit carries its own table’s "layerId"; those fields are simply absent on an entry that draws nothing.',
    inputSchema: {
      query: z.string().trim().min(1).max(200).describe('Words to search for.'),
      kind: z
        .enum(['wiki', 'dataset', 'document', 'note', 'view', 'incoming', 'link', 'source', 'working-set', 'row'])
        .optional()
        .describe('Restrict to one kind of entry, or to "row" for things that live inside a table.'),
      topic: z
        .enum(TOPIC_ENUM)
        .optional()
        .describe('Restrict to one subject. Call list_topics for the ids, what each covers, and how much is filed under it.'),
      organization: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .optional()
        .describe('Restrict to one publisher, by the id every result carries as "organization" (e.g. "epa", "usda-fs").'),
      shape: z
        .enum(SHAPE_ENUM)
        .optional()
        .describe(
          'Restrict to one kind of dataset: areas (areas and boundaries), points (sites with coordinates), statistics (values by county or tract), records (a table with no location).',
        ),
      coverage: z
        .enum(COVERAGE_ENUM)
        .optional()
        .describe(
          'Restrict by how much ground it covers: national (the whole country), multi-state, state (one state), county, local, or none (the entries whose ground nobody has been able to work out). For a PARTICULAR state use `state` instead.',
        ),
      state: z
        .string()
        .trim()
        .min(2)
        .max(40)
        .optional()
        .describe(
          'Restrict to the entries covering one state, written however you like: "GA", "Georgia" or the FIPS "13". Matches an entry whose coverage includes that state, whether it is all it covers or one of twenty-six. Nationwide entries are not matched — ask for coverage="national" as well if the answer should include them.',
        ),
      limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).optional().describe(`Results to return (default ${SEARCH_LIMIT_DEFAULT}).`),
    },
    run: searchLibrary,
  },
  {
    name: 'list_topics',
    title: 'List library topics',
    description:
      'The subjects the internal library files everything under: id, plain-word label, what each covers, and how many entries carry it. Also lists the four purposes (strategy, research, outreach, ideas), which say what a document is FOR rather than what it is about. Use the ids with search_library\'s "topic" argument.',
    inputSchema: {},
    run: listTopics,
  },
  {
    name: 'get_entry',
    title: 'Get a library entry',
    description:
      'Full catalog record for one library entry by slug: title, kind, category, status, tags, description, source, the files it holds (with names and sizes), any URL, supersession pointers to and from other entries, a readiness verdict (what the entry is ready to be used as, and whether a place report can run on it), "documents": the document copies the library already holds (with whether each can be read as text) and a count of the ones only the source page has, "whatItAnswers" (one line naming a question this data can answer), "dates" (covers: the period the data describes; published: when the publisher put it out; fetched: when we pulled it — never "updatedAt", which is when the bytes last moved), and "provenance"/"unverified": how each of topic, organization, coverage, type, summary, the answers line and the two dates got onto the entry ("derived" from data the library holds, "model" from a model\'s reading of its prose, "person" written by hand) and which of them nobody has checked yet. Say so when you quote a value listed in "unverified" — it is a machine\'s reading that no person has confirmed. For an entry holding a table it also lists "columns": that table\'s column names, spelled exactly as query_dataset wants them. Read the body of a wiki page with read_page and of a held file with read_document; a document that is only offered cannot be read here, because pulling one in happens in the app. A slug nothing is filed under is refused with the three nearest slugs the library does hold — try one of those rather than guessing again.',
    inputSchema: { slug: slugArg },
    run: getEntry,
  },
  {
    name: 'read_page',
    title: 'Read a wiki page',
    description:
      'The markdown source of one internal wiki page, by slug. ' +
      `A long page comes back ${PAGE_TEXT_MAX_CHARS.toLocaleString()} characters at a time with "from", "to", "total" and "truncated"; when "truncated" is true, call again with "from" set to "next" until it is false. ` +
      'When the question is about what the page says, read it whole rather than answering from the first part — any excerpt shown to you alongside the question is an extract, not the whole.',
    inputSchema: { slug: slugArg, from: fromArg },
    run: readPage,
  },
  {
    name: 'read_document',
    title: 'Read a document file',
    description:
      'The text of one file held by a library entry. Plain-text formats (txt, md, csv, json, yaml) come back as-is; PDFs come back page by page ("— page N —" separators), Word and RTF files as extracted text. Scanned PDFs and images have no text and say so with a download link. Omit "file" to read the entry\'s first file. ' +
      `Use this whenever the question is about what a document SAYS, and read it whole: a long file comes back ${PAGE_TEXT_MAX_CHARS.toLocaleString()} characters at a time with "from", "to", "total" and "truncated", and while "truncated" is true you have part of it — call again with "from" set to "next" until it is false. Any excerpt shown to you alongside the question is an extract, not the whole. ` +
      'At most 100,000 characters of any one file can be read here; past that "total" stops at the cap and the result says what is unreachable.',
    inputSchema: {
      slug: slugArg,
      file: z.string().trim().max(200).optional().describe('File name as listed by get_entry.'),
      from: fromArg,
    },
    run: readDocument,
  },
  {
    name: 'query_dataset',
    title: 'Query a dataset',
    description:
      'Count or list rows in one of the library data tables. Use it whenever the question asks how many, which ones, or for a breakdown by category — never estimate those from an excerpt. Returns the number of matching rows, a sample or a per-value count, and a link to the same query in the table explorer. ' +
      'If you do not know a column’s name or values, query once with no filters and read the columns back, or group by the column. A filter on a column that does not exist is refused with the real column names; a query that matches no rows comes back with the table’s columns and up to 12 values actually seen in each column you filtered on, so a wrong spelling costs one call, not four. ' +
      ORGANIZATIONS_SCHEMA_NOTE,
    inputSchema: {
      slug: z.string().trim().min(1).max(120).describe('The dataset slug.'),
      filters: z.array(filterSchema).optional().describe('Conditions rows must meet. Omit for the whole table.'),
      groupBy: z.string().trim().optional().describe('A column name to count rows by.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(QUERY_LIMIT_MAX)
        .optional()
        .describe(`How many example rows to return (1-${QUERY_LIMIT_MAX}, default ${QUERY_LIMIT_DEFAULT}). Ask for the number you need in one call rather than taking a long list in slices.`),
    },
    run: queryDataset,
  },
  {
    name: 'list_layers',
    title: 'List map layers',
    description:
      'EVERY layer this library can draw or score, in two groups. First the public map\u2019s county layers, with bare ids like "pct_Black". Then the HELD layers \u2014 the library\u2019s own datasets, which only a signed-in session sees and which are most of the list: a dataset\u2019s own layer is "internal-<slug>", and each of the other measures in the same file is "internal-<slug>~<column>". A dataset\u2019s line says how MANY measures it has ("measures": a count); get_layer on that line\u2019s id names each one, with its own unit, range and direction. Those ids \u2014 a dataset\u2019s own and its measures alike \u2014 are exactly what build_index, measure_proximity, create_working_set and county_values take. Each line carries its id, name, geometry (county, point, line or state), category, "topic" (the subject it files under, in list_topics\u2019 ids \u2014 absent when nobody has filed it under one), unit, direction, range, the dates the data is from, where it came from, "parent" and "origin" when it is a measure or a composite of something else, and "scoreable": true when it has one number per county and can therefore go into an index, false with one phrase saying what to do instead \u2014 a point layer is counted by county or measured distance to, never weighed. A working-set composite\u2019s own topic is always "composite". The envelope counts the whole library whatever is listed: "count", "scoreableLayers", and one count per geometry. Read those before saying nothing is scoreable. County layers are listed first and a long list is cut at the end, so pass scoreable=true for just the layers an index takes, geometry="point" (or "line", or "state") to see those on their own, or topic="water" (or any list_topics id) to see one subject\u2019s layers across every geometry. Call this before saying a question cannot be answered with the layers available: a county table you have not listed is still a county table.',
    inputSchema: {
      geometry: z
        .enum(['county', 'point', 'line', 'state'])
        .optional()
        .describe('Only layers of this geometry. Omit for all of them \u2014 county layers come first either way.'),
      scoreable: z
        .boolean()
        .optional()
        .describe('true for only the layers an index can be built from (county geometry), false for only the ones it cannot.'),
      topic: z
        .enum(TOPIC_ENUM)
        .optional()
        .describe('Only layers filed under one subject \u2014 a dataset\u2019s own, inherited by its measures and roll-ups, or "composite" for a working set\u2019s index column. Call list_topics for the ids.'),
    },
    run: listLayers,
  },
  {
    name: 'get_layer',
    title: 'Get a map layer',
    description:
      'One map layer by id, with its description, unit, range, direction, geometry, topic, dates, source, whether it is scoreable, and links. Takes a public id ("pct_Black") or a held one \u2014 "internal-<slug>" for a dataset\u2019s own layer, "internal-<slug>~<column>" for one of its measures or for a working set\u2019s index column.',
    inputSchema: { id: z.string().trim().min(1).max(90).describe('Layer id from list_layers: "pct_Black", "internal-broadband-county", or "internal-cejst-county-burden~pct_pop_disadvantaged".') },
    run: getLayer,
  },
  {
    name: 'county_values',
    title: 'County values for a layer',
    description: `One layer's value for specific counties, by 5-digit GEOID (FIPS). Works for any COUNTY layer in list_layers \u2014 a public one, a held dataset's layer ("internal-<slug>"), one of its measures ("internal-<slug>~<column>") or a working set's index column. Up to ${COUNTY_VALUES_MAX} counties per call. A county the layer has no number for comes back with a null value. A point, line or state layer is refused with what to do instead: count the points by county, or measure distance to them.`,
    inputSchema: {
      layerId: z.string().trim().min(1).max(90).describe('Layer id from list_layers. A held id is "internal-<slug>" or "internal-<slug>~<column>".'),
      geoids: z
        .array(z.string().trim().min(1).max(20))
        .min(1)
        .max(COUNTY_VALUES_MAX)
        .describe('5-digit county GEOIDs, e.g. ["47157", "01001"].'),
    },
    run: countyValues,
  },
  {
    name: 'list_views',
    title: 'List saved map views',
    description:
      'Saved map views: named snapshots of layers, weights, filters and viewport. Each carries a link that opens the map with that view restored.',
    inputSchema: {},
    run: listViews,
  },
  {
    name: 'get_view',
    title: 'Get a saved map view',
    description:
      'One saved map view by slug: who saved it and when, its full definition (layers and weights, filters, region, viewport), its snapshotted result rows, and a link that opens the map with it restored.',
    inputSchema: { slug: slugArg },
    run: getView,
  },
  {
    name: 'list_working_sets',
    title: 'List working sets',
    description:
      'The working sets this person can use: every set published to the library, plus their own DRAFTS — which search_library cannot find, because a draft is deliberately outside the catalog until it is published. Each row says its status (draft, published, archived), who owns it, what it is for, and how many datasets, layers and derived columns it holds. Drafts come first, newest edit first. Use it for "what sets do I have", "is there already a set for this", and before create_working_set so you do not make a second set for something that already exists. Archived sets are not listed unless you ask for status "archived".',
    inputSchema: {
      status: z
        .enum(['draft', 'published', 'archived'])
        .optional()
        .describe('Only sets with this standing. Omit for published sets plus this person\'s drafts.'),
    },
    run: listWorkingSetsTool,
  },
  {
    name: 'get_working_set',
    title: 'Get a working set',
    description:
      'What one working set holds, and whether it is a draft, published or archived: the datasets it names, its map layers with the geometry of each (county layers can be weighed into an index; point and line layers cannot), the held table it is anchored on if it has one, and its derived columns — id, label, unit, how it was made, when, and the layer id each one draws as. Use it before build_index or measure_proximity so the layers you pass are the set\'s own, and before answering "what is in this set". Column VALUES are not included: ask county_values with a column\'s layerId for those.',
    inputSchema: { slug: slugArg },
    run: getWorkingSetTool,
  },
  {
    name: 'ask',
    title: 'Ask the library',
    description:
      'A cited answer drawn from the whole library. The server retrieves the relevant pages, documents and dataset schemas, runs any dataset queries the answer needs, and returns prose with numbered citations plus the sources those numbers point at. Slower and more expensive than the other tools — reach for it for a broad question, not to fetch a known page.',
    inputSchema: {
      question: z.string().trim().min(3).max(ASK_QUESTION_MAX).describe('A research question, one thing at a time.'),
    },
    run: ask,
  },
  {
    name: 'inspect_link',
    title: 'Look at a link',
    description:
      'Work out what is at a public URL and how it could come into the library: an ArcGIS layer or service, a Socrata dataset, a direct file (CSV, GeoJSON, zip, spreadsheet), a data-portal page listing downloads, or an ordinary web page with nothing to ingest. Returns the classification, the columns and coverage where the service reports them, a proposed data-source block, the ingest plan that would be suggested, and a readiness verdict (what a drop of this link would be ready as, and whether a place report could run on it). It creates nothing — use drop_link to actually file the link.',
    inputSchema: {
      url: z.string().trim().min(1).max(2048).describe('A public http(s) URL.'),
    },
    openWorld: true,
    run: inspectLink,
  },
  // P16-7: present only when BRAVE_SEARCH_API_KEY is set — the same
  // table-build-time conditional chatLoop.ts's chatTools({map:false}) uses
  // for the map tools, just keyed on an env var instead of a parameter.
  ...(isBraveSearchConfigured()
    ? [
        {
          name: 'web_search',
          title: 'Search the web',
          description:
            'Search the public web with Brave Search. Use the library (search_library, ask) FIRST for anything it might hold — this tool is for what the library cannot: current events, whether a program is still running or has been renamed, an outside organization\'s own description of itself. Returns up to 8 results, each a title, url, snippet and source (the hostname), deduplicated by url, with any private-network or literal-IP host already dropped. Results are LEADS to read, not facts to repeat — the snippet is Brave\'s excerpt, not a verified answer; open a result with fetch_page before citing anything from it as settled. Repeat searches of the same query are served from a 10-minute cache.',
          inputSchema: {
            query: z.string().trim().min(3).max(WEB_SEARCH_QUERY_MAX).describe('Words to search the web for.'),
            count: z.number().int().min(1).max(WEB_SEARCH_COUNT_MAX).optional().describe(`Results to return (default ${WEB_SEARCH_DEFAULT_COUNT}, max ${WEB_SEARCH_COUNT_MAX}).`),
            freshness: z
              .enum(WEB_SEARCH_FRESHNESS)
              .optional()
              .describe('Restrict to results from the last day, week, month, or year.'),
            site: z
              .string()
              .trim()
              .max(100)
              .optional()
              .describe('Restrict to one site or domain, e.g. "epa.gov" for .gov sources only.'),
          },
          openWorld: true,
          run: webSearchTool,
        } satisfies McpToolDefinition,
      ]
    : []),
  FETCH_PAGE_TOOL,
]

// --- Resources -------------------------------------------------------------------------

export const RESOURCE_LIST_MAX = 200

/** `library://page/<slug>` — a wiki page's markdown. */
export async function listPageResources(): Promise<{ uri: string; name: string; mimeType: string }[]> {
  requireLibrary()
  const entries = await searchCatalog({ kind: 'wiki' })
  return entries.slice(0, RESOURCE_LIST_MAX).map(e => ({
    uri: `library://page/${e.slug}`,
    name: e.title || e.slug,
    mimeType: 'text/markdown',
  }))
}

/** `library://entry/<slug>` — a catalog record as JSON. */
export async function listEntryResources(): Promise<{ uri: string; name: string; mimeType: string }[]> {
  requireLibrary()
  const entries = await searchCatalog({})
  return entries.slice(0, RESOURCE_LIST_MAX).map(e => ({
    uri: `library://entry/${e.slug}`,
    name: e.title || e.slug,
    mimeType: 'application/json',
  }))
}
