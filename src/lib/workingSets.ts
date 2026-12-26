/**
 * Working sets (P7-1) — client half.
 *
 * A **working set** is the compound data object an analysis runs against: the
 * datasets in it, the sites that anchor it, and (P7-5) the derived columns
 * written onto it. A **saved view presents** one — `SavedView.workingSet` in
 * `lib/views.ts`, absent when the view is ad-hoc.
 *
 * Two objects, not one, because **a set may carry several views**: one set
 * about Memphis redevelopment can hold a map framed on the cluster, a table
 * sorted by distance to transmission, and a third framing written for a story —
 * all reading the same rows, none able to disagree about a number because none
 * of them owns one.
 *
 * This file is the API client and the arithmetic the browsers do over a set:
 * which sets a dataset is in (the chip row), and how far its sourcing has got
 * (*9 of 11 held, 2 could not be reached*). Types mirror
 * `server/src/routes/workingSets.ts`.
 *
 * P7-2 adds the half that makes a set usable: its **derived columns** — ONE
 * read, shared by the map and the table, because a derived column belongs to
 * the set and never to a view, and that only means something if there is one
 * place to read it from.
 *
 * P7-6 adds the half that makes a stored column **safe to trust**: each one
 * now says whether the datasets it was measured from have moved since, and
 * carries what a re-run would ask for. A stale column still arrives with all
 * its values — labelling it is the honest move and hiding it is not — so
 * everything here is about making the label reach a reader, in both
 * interfaces, rather than about withholding a number.
 *
 * P7-8 adds the second analysis type: a **weighted index** over several of the
 * set's county layers — the Lens, generalised and savable. Its output is a
 * derived column like any other, so everything above applies to it unchanged;
 * what it adds here is the formula (`CompositeTerm`), the run
 * (`runComposite`), and the one new fact about a column — `layerId`, which a
 * composite has and a measurement does not, because an index declares which
 * end of its scale is good and "miles away" does not.
 *
 * Which INTERFACE is being looked at is not here, and that is the §F.1 line
 * again: an interface is framing, so `SetInterface` and `workingSetViewHref`
 * live in `lib/views.ts` with the rest of the view-URL grammar. It also keeps
 * the public map's entry chunk out of this file, which `views.ts` is in.
 */

import { internalFetch } from './apiBase'
import { invalidateCatalogCache, type CatalogEntry } from './libraryCatalog'
// DP-D1: the filing rule mirrors the server's, so it reads the same
// vocabulary — a word that is not a topic is not a vote.
import { isTopic } from '@/config/taxonomy'
// DP-A4: the same cell quoting the explorer's own CSV uses, formula guard
// included — a county called `=SUM(A1)` is not a thing, but a method sentence
// starting with a minus sign is, and one escaping rule is better than two.
import { csvCell } from './libraryData'
import { attentionKeysFor, relativeTime } from './kb'
import type { GroupKey } from './browse'
// Type only — a derived column lands in the shape P5-48's county join already
// consumes, which is what lets the explorer's table sort one for free. Erased
// at build time, so nothing of the map's data loaders comes with it.
import type { CountyValueRow } from './publicLayers'
// Type only — MW-5's gap: a framing had no field for the record a pane's view
// started on. `MapFocus` is the deep link's own shape, so a set remembers the
// same thing a `?focus=` link does.
import type { MapFocus } from './mapDeepLinks'
// Type only — PP-A1's places. `selections.ts` ships in the public map's
// bundle and this file does not, so the arrow only ever points this way.
import type { Selection } from './selections'

/** One saved view of a set, as the set's own row lists it. */
export interface WorkingSetView {
  slug: string
  name: string
  type: string
}

export interface WorkingSetSummary {
  slug: string
  name: string
  /** What the set is for, in one line. '' when nobody said. */
  purpose: string
  /** The server's one-line description — the same sentence ⌘K shows. */
  description: string
  /** Catalog slugs: held datasets and indexed sources, the anchor first. */
  datasets: string[]
  /** Map layer ids. */
  layers: string[]
  /** The held dataset the set is about, or null. */
  sites: string | null
  /**
   * P7-5's columns, COUNTED rather than sent. A list row has no use for the
   * values and a proximity column over 190,000 rows must never ride in one.
   */
  derivedCount: number
  savedBy: string
  savedAt: string
  updatedAt: string
  /** The view this set was promoted from, when it came into being that way. */
  fromView?: string
  /** The saved views presenting it. Several is the normal case, not an edge. */
  views: WorkingSetView[]
}

/** One member of a set, as the detail route resolves it. */
export interface WorkingSetMember {
  slug: string
  kind: string
  title: string
  status: string
  readiness?: { as: string; placeReport: string; notes: string[] }
}

/**
 * What a set opens on (P11-1) — a map state, minus the `prompt` a saved view
 * carries. Absent means none was stored: every set made before P11-1, and
 * every set whose framing has been cleared. The reader derives a default from
 * the set's own county layers rather than showing an empty map.
 */
export interface SetFraming {
  layers: { layerId: string; weight: number; direction?: string }[]
  filters: unknown[]
  limit: number | null
  regionStates: string[]
  viewport: { center: [number, number]; zoom: number } | null
  pointLayers?: { id: string; name: string }[]
  siteLayers?: string[]
  /**
   * MW-5: the record this view started on — a pane opened on one row of a
   * point layer, same shape as the `?focus=` deep link. `null` (or absent)
   * on a set with no such record, which is every set made before this and
   * every one saved from a view that was not about one row. Validated
   * server-side the same way the rest of a framing is: see
   * `server/src/services/mapState.ts`.
   */
  focus?: MapFocus | null
}

export interface WorkingSetDetail extends WorkingSetSummary {
  members: WorkingSetMember[]
  /** P11-1. Absent on a set that has never been framed. */
  framing?: SetFraming
  /** PP-A1: the set's named lists of places. Absent when it has none. */
  selections?: Selection[]
  /**
   * Slugs the set names that the library no longer has.
   *
   * Never folded into a shorter member list: P6-23's rule is that a count may
   * not disagree with the list it opens, and "this set names something we lost"
   * is a thing to go and fix rather than a row to quietly drop.
   */
  missing: string[]
}

async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = await res.json()
    if (typeof body?.error === 'string' && body.error) return body.error
  } catch {
    // non-JSON body — fall through
  }
  return fallback
}

export async function fetchWorkingSets(): Promise<WorkingSetSummary[]> {
  const res = await internalFetch('/api/working-sets')
  if (!res.ok) throw new Error(await errorMessage(res, `The sets could not be loaded (${res.status})`))
  const body = (await res.json()) as { sets?: WorkingSetSummary[] }
  return Array.isArray(body.sets) ? body.sets : []
}

/** One set with its members resolved. Null on 404. */
export async function fetchWorkingSet(slug: string): Promise<WorkingSetDetail | null> {
  const res = await internalFetch(`/api/working-sets/${encodeURIComponent(slug)}`)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(await errorMessage(res, `That set could not be loaded (${res.status})`))
  return (await res.json()) as WorkingSetDetail
}

export interface WorkingSetFields {
  purpose?: string
  datasets?: string[]
  layers?: string[]
  sites?: string | null
  /**
   * P11-1: the map state this set opens on.
   *
   * `null` clears it and puts the set back on a default derived from its own
   * county layers. Validated server-side by the same parser a saved view's
   * state goes through, so a layer id refused there is refused here.
   */
  framing?: SetFraming | null
}

/**
 * What a creation answers with (DP-B1).
 *
 * `status` is `'draft'`: a set made from the browser is private until
 * somebody publishes it. The share key rides along when the server minted
 * one, so a reader can hand the draft to a colleague without publishing it.
 */
export interface CreatedWorkingSet {
  slug: string
  name: string
  status?: WorkingSetStatus
  shareKey?: string
  shareHref?: string
}

export async function createWorkingSet(
  input: { name: string; whatItAnswers?: string; selectionsFrom?: string } & WorkingSetFields,
): Promise<CreatedWorkingSet> {
  const res = await internalFetch('/api/working-sets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!res.ok) throw new Error(await errorMessage(res, `That set could not be made (${res.status})`))
  // A set is a catalog row: the landing, the browsers and ⌘K are stale until
  // they refetch (P5-89).
  invalidateCatalogCache()
  return (await res.json()) as CreatedWorkingSet
}

/**
 * DP-A1: what the server did to the set's LAYERS on the way through.
 *
 * Adoption is the server's job — `updateWorkingSet` adopts `internal-<slug>`
 * for every dataset that draws and drops it when the dataset leaves, so the
 * page's Add/Remove and the chat agree about one rule rather than each
 * implementing its own. This is the half the page needs back: which layer ids
 * the change brought in or took out, so the feedback line can say *"its layer
 * is on the map"* instead of leaving a reader to notice.
 *
 * **Both fields are optional**, and that is load-bearing: a server that has
 * not grown them yet (or a set whose change touched no layer) simply reports
 * nothing, and the caller falls back to a sentence that claims only what it
 * knows. A missing field must never read as "no layers were adopted".
 */
export interface WorkingSetUpdate extends WorkingSetSummary {
  adoptedLayers?: string[]
  removedLayers?: string[]
}

export async function updateWorkingSet(
  slug: string,
  fields: { name?: string } & WorkingSetFields,
): Promise<WorkingSetUpdate> {
  const res = await internalFetch(`/api/working-sets/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  })
  if (!res.ok) throw new Error(await errorMessage(res, `That set could not be saved (${res.status})`))
  invalidateCatalogCache()
  return (await res.json()) as WorkingSetUpdate
}

/** DP-A1: the ids a change reported, read tolerantly — a server that answers
 *  with no body, or with a summary that predates adoption, reports nothing
 *  rather than an empty list that would read as "it adopted none". */
export function reportedLayers(result: WorkingSetUpdate | undefined, field: 'adoptedLayers' | 'removedLayers'): string[] | null {
  const value = result?.[field]
  if (!Array.isArray(value)) return null
  return value.filter((id): id is string => typeof id === 'string' && !!id)
}

/** What a promotion took from the view, so the page can say it rather than
 *  implying the new set is finished. */
export interface PromotedWorkingSet {
  slug: string
  name: string
  fromView: string
  took: { datasets: string[]; layers: string[] }
}

/**
 * "Make a working set from this view" (spec §F.1).
 *
 * The deliberate action that is the ONLY way an existing view comes to present
 * a curated set. There is no backfill and there will not be one: a set
 * auto-built from a view's layer list is one to three registry layers with no
 * sites and no sources — it satisfies the schema and means nothing.
 */
export async function promoteViewToWorkingSet(
  viewSlug: string,
  input: { name?: string; purpose?: string } = {},
): Promise<PromotedWorkingSet> {
  const res = await internalFetch(`/api/working-sets/from-view/${encodeURIComponent(viewSlug)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!res.ok) throw new Error(await errorMessage(res, `A set could not be made from that view (${res.status})`))
  invalidateCatalogCache()
  return (await res.json()) as PromotedWorkingSet
}

/** Point a saved view at a set, or clear the pointer (null). */
export async function setViewWorkingSet(viewSlug: string, workingSet: string | null): Promise<void> {
  const res = await internalFetch(`/api/views/${encodeURIComponent(viewSlug)}/working-set`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workingSet }),
  })
  if (!res.ok) throw new Error(await errorMessage(res, `Could not change what that view presents (${res.status})`))
  invalidateCatalogCache()
}

// --- The browser's arithmetic ------------------------------------------------

/** The chip for "in no working set at all". '' is the id the browse kit's
 *  `NONE_VALUE` stands in for in a URL. */
export const NO_WORKING_SET_LABEL = 'In no set'

/**
 * Which sets a dataset row is in, as chips.
 *
 * MULTI-VALUED, like P6-19's coverage: a dataset that eleven projects depend on
 * belongs under all eleven of their chips, because "what is the Memphis set
 * missing?" has to find it. A row in no set answers with the one empty-id chip
 * so that "in no working set" is a chip somebody can press, rather than a
 * silence.
 */
export function workingSetKeysOf(slug: string, sets: readonly WorkingSetSummary[]): GroupKey[] {
  const naming = sets.filter(set => set.datasets.includes(slug))
  if (naming.length === 0) return [{ id: '', label: NO_WORKING_SET_LABEL }]
  return naming.map(set => ({ id: set.slug, label: set.name }))
}

/** The ids `matchesAnyFilter` compares — the same values the chips are counted
 *  from, which is what keeps a chip's count and the list it opens one set. */
export function workingSetIdsOf(slug: string, sets: readonly WorkingSetSummary[]): string[] {
  return workingSetKeysOf(slug, sets).map(key => key.id)
}

/** The attention queues that mean "we tried and could not get at it" — a
 *  dropped link whose last look failed, and a source whose adapter errored.
 *  These are the "2 could not be reached" half of a set's progress. */
const UNREACHED_KEYS = ['unreachable', 'source-failing'] as const

export interface WorkingSetProgress {
  /** Members the set NAMES — the denominator, always. */
  total: number
  /** Tables we hold. */
  held: number
  /** Sources we index and fetch on demand. */
  indexed: number
  /** Named, but the library no longer has it. */
  missing: number
  /** Named and catalogued, but the last attempt to reach it failed. */
  unreached: number
}

/**
 * How far a set's sourcing has got (spec §D.1: *9 of 11 ingested, 2 could not
 * be reached*).
 *
 * The existing attention predicates, scoped to a set, **are** the project's
 * progress tracker — there is no second vocabulary for it, which is the point:
 * a member that needs work shows up in the same queue whether you came at it
 * from the landing page or from the set.
 *
 * The denominator is what the set NAMES, never what resolved. A set naming
 * eleven things of which one has been archived is 11 with a missing one, not a
 * tidy 10.
 */
export function workingSetProgress(
  set: Pick<WorkingSetSummary, 'datasets'>,
  entries: readonly CatalogEntry[],
): WorkingSetProgress {
  const bySlug = new Map(entries.map(entry => [entry.slug, entry]))
  const progress: WorkingSetProgress = { total: set.datasets.length, held: 0, indexed: 0, missing: 0, unreached: 0 }
  for (const slug of set.datasets) {
    const entry = bySlug.get(slug)
    if (!entry || (entry.kind !== 'dataset' && entry.kind !== 'source')) {
      progress.missing += 1
      continue
    }
    if (entry.kind === 'dataset') progress.held += 1
    else progress.indexed += 1
    const queues = attentionKeysFor(entry)
    if (UNREACHED_KEYS.some(key => queues.includes(key))) progress.unreached += 1
  }
  return progress
}

/**
 * That progress, in words.
 *
 * **The COUNT leads, not the ratio.** This used to open with "9 of 11 held",
 * and on a set where everything is sourced that reads "4 of 4 held" — a ratio
 * whose two halves are always the same number, over an assumption nobody
 * questions. If a set names four datasets we have four datasets; that is what
 * naming them means. The information is *four*.
 *
 * The exceptions still earn their place, because they are the cases the
 * reader can act on: something named that the library has lost, something we
 * hold but could not reach. Those are said only when true — a set with
 * nothing missing should not carry a "0 missing" clause to read past.
 *
 * `indexed` is no longer broken out here. A source we point at rather than
 * hold is a real distinction, and the Datasets tab makes it per row (P11-6),
 * which is where somebody deciding about one of them is looking.
 */
export function progressLine(progress: WorkingSetProgress): string {
  if (progress.total === 0) return 'Nothing in this set yet'
  return [`${progress.total} ${progress.total === 1 ? 'dataset' : 'datasets'}`, ...exceptionParts(progress)].join(' · ')
}

/** The clauses a reader can act on — said only when true. */
export function exceptionParts(progress: WorkingSetProgress): string[] {
  const parts: string[] = []
  if (progress.unreached) parts.push(`${progress.unreached} could not be reached`)
  if (progress.missing) parts.push(`${progress.missing} no longer in the library`)
  return parts
}

/**
 * What a set holds, short enough for a one-line row (UX audit 2026-11-27):
 * "4 datasets · 2 layers", "11 layers", or "Empty". `progressLine` said
 * "Nothing in this set yet" over a set drawing eleven layers, because it
 * counted datasets alone.
 */
export function holdsLine(set: Pick<WorkingSetSummary, 'datasets' | 'layers'>): string {
  const parts: string[] = []
  if (set.datasets.length) parts.push(`${set.datasets.length} ${set.datasets.length === 1 ? 'dataset' : 'datasets'}`)
  if (set.layers.length) parts.push(`${set.layers.length} ${set.layers.length === 1 ? 'layer' : 'layers'}`)
  return parts.length ? parts.join(' · ') : 'Empty'
}

/**
 * Where a working set opens: its catalog entry, like anything else in the
 * library.
 *
 * The set's WORKING surface is `setWorkspaceHref` (P11-2); this is its entry
 * in the library — what the thing is, who saved it, what it holds.
 *
 * P7-2 put the interfaces on `/views/:slug`, because a set held no framing and
 * so had nothing to be shown with until a view supplied one. P11-1 gave the set
 * a framing of its own and P11-2 gave it an address, which is what fixed the
 * case that reasoning could not reach: a set with no view at all.
 */
export function workingSetHref(slug: string): string {
  return `/library/${encodeURIComponent(slug)}`
}

/**
 * Where a working set is WORKED ON (P11-2) — its map, its counties, its
 * datasets, its analyses.
 *
 * Distinct from `workingSetHref`, which is the set's catalog entry: the
 * library's record of what this thing is, who saved it and what it holds.
 * The entry is the provenance; this is the surface. Before P11-2 there was
 * no address for the surface at all — you reached it through a saved view,
 * and a set without one could not be opened.
 */
export function setWorkspaceHref(slug: string): string {
  return `/sets/${encodeURIComponent(slug)}`
}

/** The datasets browser, narrowed to one set — the list its progress line
 *  counts, so the count and the list it opens can never disagree. */
export function workingSetDatasetsHref(slug: string): string {
  return `/datasets?workingSet=${encodeURIComponent(slug)}`
}

/** A place report run INSIDE a set: that set's sources, 11 instead of 40. */
export function workingSetPlaceHref(slug: string): string {
  return `/place?set=${encodeURIComponent(slug)}`
}

// --- The derived columns, which both interfaces read once -------------------

/**
 * One derived column of a set, with its values (P7-2; P7-5 computes them).
 *
 * **Keyed on the county GEOID.** That is the only key the map and the table can
 * both join on, because county polygons are what the canvas draws — see
 * `server/src/services/workingSetColumns.ts`, which is the one place these are
 * read from. The table sorts by it and the map reports it over the subset it
 * draws, from this one object.
 */
/** An index: one score per county. The other thing a set calculates is a
 *  distance, which nobody would call an index. */
export function isIndexColumn(column: Pick<DerivedColumn, 'rerun' | 'unit'>): boolean {
  return column.rerun?.type === 'composite' || column.unit === 'index'
}

/** "2 indexes", "1 calculated column", "2 indexes and 1 calculated column". */
export function calculatedPhrase(columns: readonly Pick<DerivedColumn, 'rerun' | 'unit'>[]): string {
  const indexes = columns.filter(isIndexColumn).length
  const others = columns.length - indexes
  return [
    indexes ? `${indexes} ${indexes === 1 ? 'index' : 'indexes'}` : '',
    others ? `${others} calculated ${others === 1 ? 'column' : 'columns'}` : '',
  ].filter(Boolean).join(' and ')
}

/** What to head a list of them with. */
export function columnsHeading(columns: readonly Pick<DerivedColumn, 'rerun' | 'unit'>[]): string {
  if (columns.every(isIndexColumn)) return 'Indexes'
  return columns.some(isIndexColumn) ? 'Indexes and calculated columns' : 'Calculated columns'
}

export type DerivedFreshness = 'fresh' | 'stale' | 'unknown'

/** One line of a weighted index: a layer, how much it counts, and which end
 *  is good (P7-8). This IS the saved formula — nothing about it is read off a
 *  layer manifest, so a saved index cannot change meaning when somebody edits
 *  a legend. */
export interface CompositeTerm {
  layer: string
  weight: number
  direction: 'higher_better' | 'lower_better'
}

/**
 * One term as a person edits it (P9-6a): the formula's own three fields plus
 * the layer's NAME, because `internal-cejst~pct_pop_energy` is not a thing to
 * put beside a slider.
 *
 * The name is display only and is never sent back — `runComposite` takes
 * `CompositeTerm`s. It lives here rather than in the editor component because
 * both halves speak it: the editor renders these, and whatever hosts it builds
 * them from a saved formula.
 */
export interface WeightTerm extends CompositeTerm {
  name: string
}

/**
 * What a re-run of a column would ask for, as the server read it off the
 * stored analysis. Null when the column records nothing to re-run — and a
 * button that cannot say what it would re-run is worse than no button.
 *
 * A **discriminated union**, not a widened record: P7-6 shipped the proximity
 * shape alone and a weighted index came back `rerun: null`. Switching on
 * `type` means a composite can never look like a proximity run with two empty
 * strings.
 */
export type DerivedRerun =
  | { type: 'proximity'; from: string; to: string; within: number | null }
  | { type: 'composite'; terms: CompositeTerm[] }

export interface DerivedColumn {
  id: string
  label: string
  /** How to PRINT the number ('miles', 'count', 'percent', 'dollars', ''). */
  unit: string
  /** One line saying how it was made. '' until P7-5 says. */
  method: string
  computedAt: string
  /** GEOID → number. */
  values: Record<string, number>
  /** How many counties carry a number. */
  rows: number
  /** 'manifest', or the bucket key of the file it was read from. */
  storedAt: string
  /** P7-6: the analysis type that produced it ('proximity'). '' when none. */
  type: string
  /** P7-6: who or what produced it — a username, or the batch pass's own
   *  name. '' when nobody was recorded, which prints as nothing rather than
   *  as "someone" (P6-27). */
  by: string
  /**
   * P7-6: whether the inputs this was computed from still hold.
   *
   * The values come back whatever this says — a stale column renders, with a
   * label — because a story quoting the number needs both halves.
   */
  freshness: DerivedFreshness
  /** Why it is not fresh, in the server's own sentence. '' when it is. */
  staleNote: string
  /** P7-6: which input moved, rather than only that one did. */
  inputs: { slug: string; role: string; verdict: DerivedFreshness; reason: string }[]
  /** P7-6: the arguments a re-run takes, or null. */
  rerun: DerivedRerun | null
  /**
   * P7-8: the layer id this column draws as, or `''` when it is not a layer.
   *
   * A composite index IS a county layer — it is listed in the internal layer
   * manifest and painted by the same pipeline as every other one, which is why
   * drawing it needed no new client code. A proximity column is not: nothing
   * in its record says whether being close to a transmission line is an asset
   * or a hazard, and inventing a direction is worse than declining to name one.
   */
  layerId: string
}

export interface WorkingSetColumns {
  slug: string
  name: string
  columns: DerivedColumn[]
  /**
   * Columns the set names that could not be opened. Reported rather than
   * dropped: "this set has a column we cannot read" is a thing to go and fix,
   * never a row to quietly lose (P6-23).
   */
  unreadable: string[]
}

const NO_COLUMNS: WorkingSetColumns = { slug: '', name: '', columns: [], unreadable: [] }

/**
 * A set's derived columns — THE one read, shared by both interfaces.
 *
 * A derived column belongs to the set and never to a view (spec §F.1), which
 * only means anything if there is one place to read it from. `/views/:slug`
 * calls this once and hands the result to both interfaces: the map narrows to
 * the counties it covers, the table sorts by it, and neither computes
 * anything. A 404 answers as "no columns" rather than throwing — a set can be
 * renamed out from under an open page, and the view is still worth drawing.
 */
/**
 * Rename a derived column (P10-5).
 *
 * The LABEL only. The id stays, because the layer `internal-<set>~<id>` is
 * built from it and a saved framing names that — renaming the id would stop
 * a map somebody has open from drawing.
 */
export async function renameWorkingSetColumn(slug: string, id: string, label: string): Promise<void> {
  const res = await internalFetch(
    `/api/working-sets/${encodeURIComponent(slug)}/columns/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label }),
    },
  )
  if (!res.ok) throw new Error(await errorMessage(res, `That column could not be renamed (${res.status})`))
}

/** Remove a derived column and its stored values (P10-5). Unrecoverable. */
export async function removeWorkingSetColumn(slug: string, id: string): Promise<void> {
  const res = await internalFetch(
    `/api/working-sets/${encodeURIComponent(slug)}/columns/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )
  if (!res.ok) throw new Error(await errorMessage(res, `That column could not be removed (${res.status})`))
}

export async function fetchWorkingSetColumns(slug: string): Promise<WorkingSetColumns> {
  const res = await internalFetch(`/api/working-sets/${encodeURIComponent(slug)}/columns`)
  if (res.status === 404) return { ...NO_COLUMNS, slug }
  if (!res.ok) throw new Error(await errorMessage(res, `Failed to load the set's columns (${res.status})`))
  const body = (await res.json()) as Partial<WorkingSetColumns>
  return {
    slug: typeof body.slug === 'string' ? body.slug : slug,
    name: typeof body.name === 'string' ? body.name : '',
    columns: Array.isArray(body.columns) ? body.columns.map(readColumn) : [],
    unreadable: Array.isArray(body.unreadable) ? body.unreadable : [],
  }
}

const FRESHNESS: readonly DerivedFreshness[] = ['fresh', 'stale', 'unknown']

/**
 * One column, with every field the templates read guaranteed present.
 *
 * Tolerant in one direction only, and deliberately: a missing verdict reads as
 * **`'unknown'`**, never as `'fresh'`. A column drawn as current because a
 * field was absent is the exact failure this ticket exists to prevent, and it
 * is the kind of failure that looks like nothing at all.
 */
function readColumn(raw: unknown): DerivedColumn {
  const row = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const text = (value: unknown): string => (typeof value === 'string' ? value : '')
  const verdict = FRESHNESS.includes(row.freshness as DerivedFreshness)
    ? (row.freshness as DerivedFreshness)
    : 'unknown'
  return {
    id: text(row.id),
    label: text(row.label) || text(row.id),
    unit: text(row.unit),
    method: text(row.method),
    computedAt: text(row.computedAt),
    values: row.values && typeof row.values === 'object' ? (row.values as Record<string, number>) : {},
    rows: typeof row.rows === 'number' ? row.rows : 0,
    storedAt: text(row.storedAt),
    type: text(row.type),
    by: text(row.by),
    freshness: verdict,
    staleNote: text(row.staleNote),
    inputs: Array.isArray(row.inputs) ? (row.inputs as DerivedColumn['inputs']) : [],
    rerun: readRerun(row.rerun),
    layerId: text(row.layerId),
  }
}

/**
 * The re-run arguments, per type, or null.
 *
 * Tolerant in exactly one direction, like `readColumn` itself: anything that
 * does not carry every argument its own type takes reads as **null**, which
 * offers no button, rather than as a half-filled record that would make the
 * button guess.
 */
function readRerun(raw: unknown): DerivedRerun | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  if (text(row.type) === 'composite') {
    if (!Array.isArray(row.terms) || row.terms.length < 2) return null
    const terms: CompositeTerm[] = []
    for (const item of row.terms) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const term = item as Record<string, unknown>
      const layer = text(term.layer)
      const direction = text(term.direction)
      const weight = typeof term.weight === 'number' && Number.isFinite(term.weight) ? term.weight : 0
      if (!layer || weight <= 0 || (direction !== 'higher_better' && direction !== 'lower_better')) return null
      terms.push({ layer, weight, direction })
    }
    return { type: 'composite', terms }
  }
  if (text(row.type) && text(row.from) && text(row.to)) {
    return {
      type: 'proximity',
      from: text(row.from),
      to: text(row.to),
      within: typeof row.within === 'number' ? row.within : null,
    }
  }
  return null
}

/**
 * What a reader is told about a column's standing, in one line (P7-6).
 *
 * Shaped like the explorer's own `staleNote` and `freshnessPhrase`: the
 * relative time to scan, then what changed, in a sentence rather than a bare
 * adjective. A fresh column says when it was measured and by whom and nothing
 * more — a caveat on every column makes the caveat invisible on the one that
 * has one.
 */
export function derivedFreshnessLine(column: DerivedColumn, now = Date.now()): string {
  const when = relativeTime(column.computedAt, now)
  const measured = ['Measured', when, column.by ? `by ${column.by}` : ''].filter(Boolean).join(' ')
  if (column.freshness === 'fresh') return measured
  return column.staleNote ? `${measured} · ${column.staleNote}` : measured
}

/** The short word a chip beside the label carries, or '' when there is
 *  nothing to flag. Separate from the sentence because a reader scans the chip
 *  and reads the sentence. */
export function derivedFreshnessBadge(column: DerivedColumn): string {
  if (column.freshness === 'stale') return 'Out of date'
  if (column.freshness === 'unknown') return 'Unchecked'
  return ''
}

/**
 * Measure a stale column again — the "offers a re-run" half of P7-6.
 *
 * The arguments come from the column's own stored record, so this never
 * guesses what to re-run: `recompute` is passed because the caller is looking
 * at a result it has already been told is out of date, and the point is to
 * replace it.
 */
export async function rerunDerivedColumn(slug: string, column: DerivedColumn): Promise<void> {
  const rerun = column.rerun
  if (!rerun) throw new Error('This column does not record what produced it, so its numbers cannot be updated.')
  if (rerun.type === 'composite') {
    await runComposite(slug, {
      label: column.label,
      id: column.id,
      terms: rerun.terms,
      recompute: true,
    })
    return
  }
  await runProximity(slug, {
    from: rerun.from,
    to: rerun.to,
    within: rerun.within,
    id: column.id,
    recompute: true,
  })
}

/**
 * The number as this column prints it.
 *
 * The unit says how to PRINT, never what the number means — the same division
 * a layer's `formatValue` makes. A unit nobody taught this function is
 * appended verbatim rather than swallowed: a column must not become unreadable
 * because P7-5 invented a word after this was written.
 */
export function formatDerivedValue(value: number, unit: string): string {
  if (!Number.isFinite(value)) return MISSING_DERIVED
  switch (unit) {
    case 'miles':
      return `${value.toFixed(1)} mi`
    case 'count':
      return Math.round(value).toLocaleString()
    case 'percent':
      return `${value.toFixed(1)}%`
    case 'dollars':
      return `$${Math.round(value).toLocaleString()}`
    // P7-8: a weighted index is 0-100 by construction, and one decimal is what
    // separates two counties without implying a precision the formula has not
    // got. `toFixed` rather than `toLocaleString` so 71 prints as 71.0 beside
    // 71.4 and a column of them lines up.
    case 'index':
      return value.toFixed(1)
    case '':
      return value.toLocaleString(undefined, { maximumFractionDigits: 2 })
    default:
      return `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${unit}`
  }
}

/** What a county with no number in this column shows. The same em dash the
 *  county-context join uses, and for the same reason: a blank cell reads as
 *  zero, an em dash reads as "we have no number for this one". */
export const MISSING_DERIVED = '—'

/**
 * A derived column as the explorer's table already knows how to join.
 *
 * This is the whole seam of P7-2. P5-48 built a client-side join of county
 * numbers into any table that carries a GEOID — a `Map<GEOID, …>`, a cell
 * formatter, a client-side sort, a CSV that includes the joined columns — and a
 * derived column is that shape exactly. So the table gains a sortable derived
 * column through code that already exists and is already tested, and the
 * values it sorts are the same object the map is drawing.
 */
export function derivedColumnValues(column: DerivedColumn): Map<string, CountyValueRow> {
  const values = new Map<string, CountyValueRow>()
  for (const [geoId, value] of Object.entries(column.values)) {
    values.set(geoId, {
      geoId,
      county: geoId,
      state: '',
      value,
      display: formatDerivedValue(value, column.unit),
    })
  }
  return values
}

/** The set's columns as joined table columns, in the set's own order. */
export function derivedTableColumns(
  columns: readonly DerivedColumn[],
): { id: string; name: string; values: Map<string, CountyValueRow> }[] {
  return columns.map(column => ({
    id: `derived:${column.id}`,
    name: column.label,
    values: derivedColumnValues(column),
  }))
}

export interface DerivedRange {
  /** How many of the counties asked about carry a number. */
  count: number
  min: number
  max: number
}

/**
 * A column's spread across the counties the map is drawing.
 *
 * This is how the MAP shows a derived column without the layer pipeline: it is
 * drawing a subset, and the honest thing it can say about a column over that
 * subset is its range and how much of it is covered. Read off the same values
 * the table is sorting — one computation, two interfaces.
 *
 * Null when none of those counties has a number, which the caller says out
 * loud rather than printing a range of nothing.
 */
export function derivedRange(column: DerivedColumn, geoIds: readonly string[]): DerivedRange | null {
  let count = 0
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  // An empty subset means "the whole layer", the same as `query.only` — so the
  // range is over the whole column rather than over nothing.
  const keys = geoIds.length ? geoIds : Object.keys(column.values)
  for (const geoId of keys) {
    const value = column.values[geoId]
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    count += 1
    if (value < min) min = value
    if (value > max) max = value
  }
  return count ? { count, min, max } : null
}

/** "1.4 mi to 6.2 mi across 18 counties", or the one value when they agree. */
export function derivedRangeLine(column: DerivedColumn, range: DerivedRange): string {
  const counties = `${range.count.toLocaleString()} ${range.count === 1 ? 'county' : 'counties'}`
  if (range.min === range.max) return `${formatDerivedValue(range.min, column.unit)} across ${counties}`
  const low = formatDerivedValue(range.min, column.unit)
  const high = formatDerivedValue(range.max, column.unit)
  return `${low} to ${high} across ${counties}`
}

// --- DP-A4: the county table as a file --------------------------------------

/** One column of the county table, as the file names it. `method` is the
 *  derived column's own method sentence; a raw layer column has none. */
export interface SetCountyCsvColumn {
  id: string
  name: string
  unit: string
  method?: string
}

/** One row of the county table, with its raw numbers. `null` is a county the
 *  column does not cover — an EMPTY cell in the file, never a zero. */
export interface SetCountyCsvRow {
  geoId: string
  name: string
  cells: Record<string, number | null>
}

/**
 * The county table as a file (DP-A4).
 *
 * Three decisions, and they are the whole of it:
 *
 *  - **Raw numbers, and blank is blank.** A spreadsheet has to be able to add
 *    the column up, so no `%`, no thousands separators, and no `—`: the em
 *    dash is a thing a SCREEN says so a reader can tell "nobody measured
 *    this" from "none of it, counted" (RU-2). In a file an empty cell already
 *    says the first, and a `—` would make the column text.
 *  - **The set and the method travel with the numbers.** A derived column is
 *    stored, not recomputed, and the number is only citable if the file can
 *    say which set it came off and how it was made. Those go in title lines
 *    above the header row — one cell each, so the file still opens cleanly —
 *    rather than in a filename nobody keeps.
 *  - **Every row, not the page.** The table renders 250 of 3,233 because
 *    thirty thousand cells is not a page; a FILE has no such problem, and a
 *    download that silently held the screen's cap would be the worst kind of
 *    wrong — plausible, and short.
 */
export function setCountyCsv(input: {
  setName: string
  columns: readonly SetCountyCsvColumn[]
  rows: readonly SetCountyCsvRow[]
  /** How the rows are ordered, in the table's own words. */
  sortLabel: string
}): string {
  const lines: string[] = [
    csvCell(`${input.setName} — what this set says per county`),
    csvCell(
      `${input.rows.length.toLocaleString()} ${input.rows.length === 1 ? 'county' : 'counties'}, by ${input.sortLabel}`,
    ),
  ]
  for (const column of input.columns) {
    if (column.method) lines.push(csvCell(`${column.name}: ${column.method}`))
  }
  lines.push(
    csvCell('An empty cell is a county nobody recorded a number for. A 0 is a number — none of the thing, counted.'),
  )
  // One blank line, so a reader (and a spreadsheet's import preview) can see
  // where the title block stops and the table starts.
  lines.push('')
  lines.push(['GEOID', 'County', ...input.columns.map(c => c.name)].map(csvCell).join(','))
  for (const row of input.rows) {
    const cells = input.columns.map(column => {
      const value = row.cells[column.id]
      return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
    })
    lines.push([row.geoId, row.name, ...cells].map(csvCell).join(','))
  }
  return `${lines.join('\r\n')}\r\n`
}

/** What the saved file is called. The set's own name, because a reader who
 *  downloads two of these needs to tell them apart. */
export function setCountyCsvFilename(setName: string): string {
  const stem = setName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `${stem || 'set'}-counties.csv`
}

// --- P7-5: proximity between two of a set's layers --------------------------

/** One row of A, measured. `miles` is null when the row has no coordinates —
 *  which is a shortfall to report, never a zero to draw. */
export interface ProximityRowResult {
  index: number
  label: string
  geoid: string | null
  miles: number | null
  /** The nearest feature's own label. '' when the row could not be measured. */
  nearest: string
  /** Features within the radius, or null when none was asked for. */
  within: number | null
}

export interface ProximityStats {
  rows: number
  measured: number
  withoutPoint: number
  withoutCounty: number
  counties: number
  targets: number
  vertices: number
}

export interface ProximityRun {
  set: string
  from: string
  to: string
  within: number | null
  /** True when this exact question had been asked and the stored answer came
   *  back. Said out loud, because "nothing recomputed" is the feature. */
  reused: boolean
  /** P7-6: `'stored'` when nothing was computed, `'computed'` when it ran.
   *  The feature stated rather than implied. */
  served: 'stored' | 'computed'
  /** P7-6: whether the inputs behind the number still hold. */
  freshness: DerivedFreshness
  /** P7-6: the server's sentence — a caveat on a served result, or the reason
   *  a computed one replaced an out-of-date number. '' when neither. */
  staleNote: string
  columns: { id: string; label: string; unit: string; counties: number }[]
  perRow: ProximityRowResult[]
  stats: ProximityStats
  method: string
  computedAt: string
}

/**
 * Measure each row of a set's site table against one of its layers (P7-5).
 *
 * Server-side for the three reasons §F.2 gives: the number has to be stable
 * and citable because a story quotes it, it joins datasets the browser does
 * not hold, and chat/MCP has to be able to ask for the same thing. The result
 * is a derived column on the SET, so `fetchWorkingSetColumns` serves it to
 * both interfaces afterwards with no second computation.
 *
 * A **413** is the on-demand ceiling and its message names the local batch
 * pass — show it, do not retry smaller.
 */
export async function runProximity(
  slug: string,
  input: { to: string; from?: string; within?: number | null; id?: string; recompute?: boolean },
): Promise<ProximityRun> {
  const res = await internalFetch(`/api/working-sets/${encodeURIComponent(slug)}/proximity`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!res.ok) throw new Error(await errorMessage(res, `The measurement could not be run (${res.status})`))
  // The set's row now carries one more derived column, and ⌘K and the
  // browsers are stale until they refetch (P5-89).
  invalidateCatalogCache()
  const body = (await res.json()) as ProximityRun
  // Same rule as `readColumn`: an answer that does not say what it did is
  // read as having computed and as uncheckable, never as a free serve.
  return {
    ...body,
    served: body.served === 'stored' ? 'stored' : 'computed',
    freshness: FRESHNESS.includes(body.freshness) ? body.freshness : 'unknown',
    staleNote: typeof body.staleNote === 'string' ? body.staleNote : '',
  }
}

/**
 * What to tell a reader who just pressed Measure (P7-6).
 *
 * Three outcomes, and they are genuinely different things to say:
 * nothing ran; it ran for the first time; it ran again *because* an input had
 * moved — and the third is the one a reader must not mistake for the second,
 * since the number in front of them just changed.
 */
export function proximityServedLine(run: ProximityRun): string {
  if (run.served === 'stored') {
    return run.freshness === 'fresh'
      ? 'Already measured — the stored result, unchanged. Nothing was recomputed.'
      : `Already measured — the stored result. ${run.staleNote}`
  }
  return run.staleNote ? `Measured again — ${run.staleNote}` : 'Measured.'
}

/**
 * The set's layers that proximity can actually measure to.
 *
 * Read off the catalog the page already loaded rather than asking for the
 * layer manifest: a dataset's `meta.layer` IS its layer declaration, so the
 * geometry and the layer's own name are both already here, and this costs no
 * request.
 *
 * **County layers are left out.** They hold values, not features, so there is
 * nothing to measure a distance to — and the server refuses one by name. An
 * option that can only ever be refused is not an option.
 */
export function measurableLayersOf(
  set: Pick<WorkingSetSummary, 'layers'>,
  entries: readonly CatalogEntry[],
): { id: string; name: string; geometry: string }[] {
  const bySlug = new Map(entries.map(entry => [entry.slug, entry]))
  const out: { id: string; name: string; geometry: string }[] = []
  for (const id of set.layers) {
    if (!id.startsWith('internal-')) continue
    const entry = bySlug.get(id.slice('internal-'.length))
    const layer = entry?.meta?.layer as { geometry?: string; name?: string } | undefined
    const geometry = layer?.geometry ?? ''
    if (geometry !== 'point' && geometry !== 'line') continue
    out.push({ id, name: (layer?.name || entry?.title || id).trim(), geometry })
  }
  return out
}

/** "9 of 11 sites measured · 6 counties", or just the first clause when
 *  nothing fell short. The shortfall is never folded into a tidier number
 *  (P6-23) — two unlocated sites is a thing to go and fix. */
export function proximityLine(run: ProximityRun): string {
  const parts = [
    `${run.stats.measured.toLocaleString()} of ${run.stats.rows.toLocaleString()} ${
      run.stats.rows === 1 ? 'row' : 'rows'
    } measured`,
    `${run.stats.counties.toLocaleString()} ${run.stats.counties === 1 ? 'county' : 'counties'}`,
  ]
  if (run.stats.withoutPoint) parts.push(`${run.stats.withoutPoint.toLocaleString()} with no coordinates`)
  if (run.stats.withoutCounty) parts.push(`${run.stats.withoutCounty.toLocaleString()} not in a county`)
  return parts.join(' · ')
}

// --- P7-8: a weighted index over the set's layers ----------------------------

/** What each term's normalisation actually used — the answer to "what does
 *  100 mean", recorded per run rather than taken on faith. */
export interface CompositeScale extends CompositeTerm {
  min: number
  max: number
  counties: number
}

export interface CompositeRun {
  set: string
  column: string
  label: string
  /** The saved formula, canonically ordered (sorted by layer id). */
  terms: CompositeTerm[]
  scales: CompositeScale[]
  reused: boolean
  /** `'stored'` when nothing was computed, `'computed'` when it ran. */
  served: 'stored' | 'computed'
  freshness: DerivedFreshness
  staleNote: string
  counties: number
  complete: number
  partial: number
  /** The layer id the index now draws as. */
  layerId: string
  method: string
  computedAt: string
}

/**
 * Build a weighted index over several of a set's county layers (P7-8).
 *
 * Server-side for the same three reasons proximity is (§F.2), plus one of its
 * own: the formula has to be *saved*, and a formula that lives in client
 * memory is a number a story cannot cite. The result is a derived column on
 * the SET, so `fetchWorkingSetColumns` serves it to both interfaces
 * afterwards with no second computation — and because a composite declares
 * which end of its scale is good, it also arrives as a county layer the map
 * can paint.
 *
 * A **413** is the on-demand ceiling and its message names the local batch
 * pass — show it, do not retry with fewer layers.
 */
export async function runComposite(
  slug: string,
  input: { label: string; terms: readonly CompositeTerm[]; id?: string; recompute?: boolean },
): Promise<CompositeRun> {
  const res = await internalFetch(`/api/working-sets/${encodeURIComponent(slug)}/composite`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!res.ok) throw new Error(await errorMessage(res, `The index could not be built (${res.status})`))
  // The set's row now carries one more derived column, and ⌘K and the
  // browsers are stale until they refetch (P5-89).
  invalidateCatalogCache()
  const body = (await res.json()) as CompositeRun
  // Same rule as `readColumn`: an answer that does not say what it did is read
  // as having computed and as uncheckable, never as a free serve.
  return {
    ...body,
    served: body.served === 'stored' ? 'stored' : 'computed',
    freshness: FRESHNESS.includes(body.freshness) ? body.freshness : 'unknown',
    staleNote: typeof body.staleNote === 'string' ? body.staleNote : '',
    terms: Array.isArray(body.terms) ? body.terms : [],
    scales: Array.isArray(body.scales) ? body.scales : [],
  }
}

/**
 * The set's layers an index can actually weigh.
 *
 * County layers only: a point or line layer has features, not values, so there
 * is nothing to normalise — and the server refuses one by name. An option that
 * can only ever be refused is not an option, which is the rule
 * `measurableLayersOf` follows in the other direction.
 *
 * Two kinds, because the registry is no longer the boundary (§F.3's "arbitrary
 * layers rather than the registry"):
 *
 * - **internal** layers come off the catalog the page already loaded — a
 *   dataset's `meta.layer` IS its layer declaration, so this costs no request.
 * - **public** layers come off `LAYER_REGISTRY`, which is static and always
 *   present. Their declared direction pre-fills the picker, which is a very
 *   different thing from the server defaulting it: a person sees the word and
 *   can change it, and whatever they leave is what gets saved.
 *
 * A **derived** layer is left out. A composite is itself a county layer, so an
 * index over an index is expressible — and would need a chain of staleness
 * P7-6's one-level input fingerprint does not keep, so the server refuses it.
 */
export function indexableLayersOf(
  set: Pick<WorkingSetSummary, 'layers'>,
  entries: readonly CatalogEntry[],
  registry: Record<string, { name?: string; direction?: string; unit?: string }> = {},
): { id: string; name: string; direction: 'higher_better' | 'lower_better'; kind: 'internal' | 'public' }[] {
  const bySlug = new Map(entries.map(entry => [entry.slug, entry]))
  const out: { id: string; name: string; direction: 'higher_better' | 'lower_better'; kind: 'internal' | 'public' }[] = []
  for (const id of set.layers) {
    if (id.startsWith('internal-')) {
      const slug = id.slice('internal-'.length)
      // A derived index's own layer id carries the separator the server uses;
      // it is not offered as a term.
      if (slug.includes('~')) continue
      const entry = bySlug.get(slug)
      const layer = entry?.meta?.layer as { geometry?: string; name?: string; direction?: string } | undefined
      if (layer?.geometry !== 'county') continue
      out.push({
        id,
        name: (layer.name || entry?.title || id).trim(),
        direction: layer.direction === 'lower_better' ? 'lower_better' : 'higher_better',
        kind: 'internal',
      })
      continue
    }
    const def = registry[id]
    if (!def) continue
    out.push({
      id,
      name: (def.name || id).trim(),
      direction: def.direction === 'lower_better' ? 'lower_better' : 'higher_better',
      kind: 'public',
    })
  }
  return out
}

/**
 * What to tell a reader who just pressed Build (P7-8).
 *
 * The same three outcomes `proximityServedLine` distinguishes, and the third
 * is the one that must not be mistaken for the second: the number in front of
 * them just changed.
 */
export function compositeServedLine(run: CompositeRun): string {
  if (run.served === 'stored') {
    return run.freshness === 'fresh'
      ? 'Already built — the stored index, unchanged. Nothing was recomputed.'
      : `Already built — the stored index. ${run.staleNote}`
  }
  return run.staleNote ? `Built again — ${run.staleNote}` : 'Built.'
}

/** "318 counties · 290 with every layer · 28 missing at least one". The
 *  shortfall is never folded into a tidier number (P6-23): a county scored on
 *  half the formula is scored lower, and a reader should know how many. */
export function compositeLine(run: Pick<CompositeRun, 'counties' | 'complete' | 'partial'>): string {
  const parts = [
    `${run.counties.toLocaleString()} ${run.counties === 1 ? 'county' : 'counties'}`,
    `${run.complete.toLocaleString()} with every layer`,
  ]
  if (run.partial) parts.push(`${run.partial.toLocaleString()} missing at least one`)
  return parts.join(' · ')
}

/** One term as a reader reads it back: "Black poverty rate ×4, lower is
 *  better, over 3.1 to 44.2". The scale is half the sentence — an index whose
 *  0 and 100 are unstated is a number nobody can check. */
export function compositeTermLine(scale: CompositeScale, name = ''): string {
  const which = scale.direction === 'lower_better' ? 'lower is better' : 'higher is better'
  const span = `${Number(scale.min.toFixed(3)).toLocaleString()} to ${Number(scale.max.toFixed(3)).toLocaleString()}`
  return `${name || scale.layer} ×${scale.weight}, ${which}, over ${span}`
}

// ===========================================================================
// DP-B2 / DP-B3 — the lifecycle, client half
//
// One block, at the end of the file on purpose: the routes below went in with
// DP-B1 and this is everything the UI needs to drive them, so it can be read
// (and merged) as one thing.
//
// Two rules hold across all of it:
//
//  - **Every lifecycle field is optional.** A server that has not grown them
//    answers with the rows it always did, and a missing `status` must read as
//    "published" rather than as "draft" — the list has returned published sets
//    since P7-1, and guessing "draft" would hide the team's work behind a
//    privacy label it never asked for.
//  - **A refusal is a sentence.** The routes answer with one (`sendLifecycleError`
//    in `server/src/routes/workingSets.ts`); these calls pass it through
//    untouched rather than replacing it with "something went wrong". The one
//    refusal that is NOT an error is the duplicate: it is an answer with a
//    link in it, so `publishWorkingSet` returns it instead of throwing.
// ===========================================================================

/** Where a set stands (DP-B1). A draft is one person's; the other two are
 *  the team's. */
export type WorkingSetStatus = 'draft' | 'published' | 'archived'

export const WORKING_SET_STATUSES: readonly WorkingSetStatus[] = ['draft', 'published', 'archived']

/**
 * The lifecycle half of a set's row, as DP-B1's routes send it.
 *
 * Kept apart from `WorkingSetSummary` so that everything which only ever
 * reads a name and a member list — the finder's chips, the progress line, the
 * CSV — needs to know none of it, and so this whole concern is one hunk in
 * one place.
 *
 * **Every field is optional, and that is load-bearing.** A cached answer from
 * before the lifecycle shipped carries no `status`, and a reader that took a
 * missing field for `'draft'` would put a draft pill on every set the team
 * has published. `statusOf` is the one reader of it.
 *
 * `shareKey` reaches a draft's owner and nobody else: a reader who arrived ON
 * the link already has it, so echoing it to everybody would buy nothing and
 * widen where it is written down. It is dropped on publish and a new one
 * minted on unpublish, so a link handed out before publication does not come
 * back to life.
 */
export interface WorkingSetStanding {
  status?: WorkingSetStatus
  /** Who it belongs to, by name — the same string as `savedBy`. */
  owner?: string
  /** …and by id, which is what the server decides "yours" on. */
  ownerId?: number | null
  /** The second line publishing requires. Absent until somebody has said it,
   *  which is every draft. */
  whatItAnswers?: string
  datasetCount?: number
  layerCount?: number
  shareKey?: string
  shareHref?: string
}

/** A list row with its standing. */
export type WorkingSetRow = WorkingSetSummary & WorkingSetStanding
/** The detail route's answer with its standing, and a draft's share link. */
export type WorkingSetDetailRow = WorkingSetDetail & WorkingSetStanding

/**
 * Where a set stands, read TOLERANTLY.
 *
 * `'published'` for a row that does not say, because that is what every set
 * was before the lifecycle shipped. ONE rule, spelled out once: every reader
 * in the codebase comes through here.
 */
export function statusOf(row: WorkingSetStanding): WorkingSetStatus {
  return row.status && WORKING_SET_STATUSES.includes(row.status) ? row.status : 'published'
}

/**
 * Every set the caller may see, with its standing: the published ones, plus
 * their own drafts.
 *
 * `status` asks for one kind. **Archived is the only one that has to be asked
 * for** — the default list leaves it out by the catalog's own archived
 * filter, the same one that has hidden superseded datasets since P5-35 —
 * which is why Your work fetches it behind its toggle rather than filtering a
 * list it already has.
 */
export async function fetchWorkingSetRows(status?: WorkingSetStatus): Promise<WorkingSetRow[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : ''
  const res = await internalFetch(`/api/working-sets${query}`)
  if (!res.ok) throw new Error(await errorMessage(res, `The sets could not be loaded (${res.status})`))
  const body = (await res.json()) as { sets?: WorkingSetRow[] }
  return Array.isArray(body.sets) ? body.sets : []
}

/**
 * Make this the set you are working in (DP-B5).
 *
 * `'unavailable'` rather than a throw when this build's server has no prefs
 * route: nothing the reader did failed and nothing is broken, so the caller
 * says so in one quiet line instead of raising an error about a preference.
 * `clearCurrentSet` is the other half, with the same contract.
 */
export async function setCurrentSet(slug: string): Promise<'saved' | 'unavailable'> {
  const res = await internalFetch('/api/profile/prefs', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentSet: slug }),
  })
  if (res.ok) return 'saved'
  if (res.status === 404 || res.status === 405 || res.status === 501) return 'unavailable'
  throw new Error(await errorMessage(res, `Could not make this your current set (${res.status})`))
}

/**
 * The pill beside a set's NAME. '' for a published set.
 *
 * Distinct from `statusLabel` below on purpose: this one labels a name
 * wherever one appears — the current-set bar, a finder card, a layer row —
 * and a pill on everything says nothing, because published is the resting
 * state of the library. `statusLabel` fills a column under that heading,
 * where a blank would read as "we do not know".
 */
export function statusPill(row: WorkingSetStanding): string {
  const status = statusOf(row)
  return status === 'published' ? '' : status === 'draft' ? 'Draft' : 'Archived'
}

/**
 * The word on the pill: `Draft` · `Published` · `Archived`.
 *
 * All three are named, including the resting one. A pill that went blank for
 * a published set would read as "we do not know" in a column headed Status
 * and in the standing line of a set's own page, which are the two places
 * this is used.
 */
export function statusLabel(row: WorkingSetStanding): string {
  const status = statusOf(row)
  return status === 'draft' ? 'Draft' : status === 'archived' ? 'Archived' : 'Published'
}

/**
 * Who it belongs to and when it last moved: "maria · edited 3d ago".
 *
 * Each half is dropped when it is not known, rather than printed as a
 * placeholder — a set whose owner was never recorded says "edited 3d ago" and
 * not "unknown · edited 3d ago".
 */
export function ownerLine(row: WorkingSetRow | WorkingSetDetailRow, now = Date.now()): string {
  const who = row.owner || row.savedBy || ''
  const when = relativeTime(row.updatedAt || row.savedAt, now)
  return [who, when ? `edited ${when}` : ''].filter(Boolean).join(' · ')
}

/**
 * What a set holds, indexes included: "6 datasets · 7 layers · 1 index".
 *
 * `holdsLine` counts the two member lists and is what a one-line row wanted
 * before P7-5; a derived column is a thing the set holds too, and on Your work
 * it is the difference between a set somebody has worked in and one they
 * started. Reads the server's counts when they are there and the arrays when
 * they are not, so both shapes of row say the same thing.
 */
export function holdsWithIndexes(row: Pick<WorkingSetSummary, 'datasets' | 'layers' | 'derivedCount'>): string {
  const datasets = row.datasets.length
  const layers = row.layers.length
  const parts: string[] = []
  if (datasets) parts.push(`${datasets} ${datasets === 1 ? 'dataset' : 'datasets'}`)
  if (layers) parts.push(`${layers} ${layers === 1 ? 'layer' : 'layers'}`)
  if (row.derivedCount) parts.push(`${row.derivedCount} ${row.derivedCount === 1 ? 'index' : 'indexes'}`)
  return parts.length ? parts.join(' · ') : 'Empty'
}

/** Whether this person may publish, unpublish, archive or restore this set.
 *  The server decides for real; this is what decides whether a control that
 *  would be refused is drawn at all. */
export function mayManageSet(
  row: WorkingSetRow | WorkingSetDetailRow,
  user: { username: string; role: string } | null | undefined,
): boolean {
  if (!user) return false
  if (user.role === 'admin') return true
  return (row.owner || row.savedBy) === user.username
}

/** Deleting a draft is the owner's alone — an admin may unpublish or archive
 *  somebody's set, and may not throw away their unfinished work. */
export function mayDeleteDraft(
  row: WorkingSetRow | WorkingSetDetailRow,
  user: { username: string; role: string } | null | undefined,
): boolean {
  return !!user && statusOf(row) === 'draft' && (row.owner || row.savedBy) === user.username
}

/** The two lines publishing requires, and the one answer that is not an error. */
export interface PublishLines {
  purpose: string
  whatItAnswers: string
  force?: boolean
}

/** A published set, or the set that already holds exactly these members. */
export type PublishOutcome =
  | { published: WorkingSetRow; twin?: undefined }
  | { published?: undefined; twin: { slug: string; title: string } }

/**
 * Publish a draft to the library.
 *
 * The duplicate is **returned, not thrown**: it is the one refusal that comes
 * with a link in it, and a reader's two answers are "open that one" and
 * "publish anyway" — neither of which an error string can offer. Everything
 * else (a missing line, somebody else's set, a set that is not a draft) throws
 * the server's own sentence.
 */
export async function publishWorkingSet(slug: string, lines: PublishLines): Promise<PublishOutcome> {
  const res = await internalFetch(`/api/working-sets/${encodeURIComponent(slug)}/publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      purpose: lines.purpose,
      whatItAnswers: lines.whatItAnswers,
      ...(lines.force ? { force: true } : {}),
    }),
  })
  if (res.status === 409) {
    const body = (await res.json().catch(() => ({}))) as { workingSet?: string; title?: string; error?: string }
    if (typeof body.workingSet === 'string' && body.workingSet) {
      return { twin: { slug: body.workingSet, title: body.title || body.workingSet } }
    }
    throw new Error(body.error || `That set could not be published (${res.status})`)
  }
  if (!res.ok) throw new Error(await errorMessage(res, `That set could not be published (${res.status})`))
  invalidateCatalogCache()
  return { published: (await res.json()) as WorkingSetRow }
}

/** The one shape the four flip-a-status routes share. */
async function lifecycleCall(slug: string, verb: string, fallback: string): Promise<WorkingSetRow> {
  const res = await internalFetch(`/api/working-sets/${encodeURIComponent(slug)}/${verb}`, { method: 'POST' })
  if (!res.ok) throw new Error(await errorMessage(res, `${fallback} (${res.status})`))
  invalidateCatalogCache()
  return (await res.json()) as WorkingSetRow
}

/** Back to a draft. A NEW share key comes with it — the old one went when the
 *  set was published, and reviving it would revive a link handed out before. */
export function unpublishWorkingSet(slug: string): Promise<WorkingSetRow> {
  return lifecycleCall(slug, 'unpublish', 'That set could not be unpublished')
}

/** Out of the lists, in place. Every link to it keeps working. */
export function archiveWorkingSet(slug: string): Promise<WorkingSetRow> {
  return lifecycleCall(slug, 'archive', 'That set could not be archived')
}

export function restoreWorkingSet(slug: string): Promise<WorkingSetRow> {
  return lifecycleCall(slug, 'restore', 'That set could not be restored')
}

/** What a delete leaves behind: the way back, and how long it is there for. */
export interface DeletedDraft {
  slug: string
  name: string
  undo: string
  undoDays: number
}

/** Delete a DRAFT. A published set answers 409 saying to archive it instead,
 *  which is why no published row offers this. */
export async function deleteWorkingSetDraft(slug: string): Promise<DeletedDraft> {
  const res = await internalFetch(`/api/working-sets/${encodeURIComponent(slug)}`, { method: 'DELETE' })
  if (!res.ok) throw new Error(await errorMessage(res, `That draft could not be deleted (${res.status})`))
  invalidateCatalogCache()
  const body = (await res.json()) as Partial<DeletedDraft>
  return {
    slug: body.slug || slug,
    name: body.name || slug,
    undo: body.undo || `/api/working-sets/${encodeURIComponent(slug)}/undelete`,
    undoDays: typeof body.undoDays === 'number' ? body.undoDays : 1,
  }
}

/** Put a deleted draft back, inside its window. */
export function undeleteWorkingSetDraft(slug: string): Promise<WorkingSetRow> {
  return lifecycleCall(slug, 'undelete', 'That draft could not be brought back')
}

/** What a copy says it is. The parent is recorded by NAME, in the purpose: the
 *  create route reads a fixed set of fields and silently ignores the rest, so a
 *  `parent` key would be a field nobody stores and nobody could read back. */
export function forkPurpose(name: string): string {
  return `Copied from ${name}`
}

/**
 * Copy a published set as a new draft of your own.
 *
 * The same datasets, the same layers, the same anchor and the same places —
 * not the derived columns, which are measurements of a moment and would arrive
 * stale and unexplained. The places are named by parent rather than sent: a
 * list row does not carry them, and the server copies them in the one write
 * (PP-A1). It is a draft because everything made here is (DP-B1).
 */
export async function forkWorkingSet(row: WorkingSetRow): Promise<{ slug: string; name: string }> {
  return createWorkingSet({
    selectionsFrom: row.slug,
    name: `${row.name} (my copy)`,
    purpose: forkPurpose(row.name),
    datasets: [...row.datasets],
    layers: [...row.layers],
    sites: row.sites,
  })
}

/** What Copy link puts on the clipboard, and the sentence that says who can use it.
 *  A draft with no share key in hand offers nothing rather than a link that
 *  would not open — the key reaches its owner on the detail route alone. */
export function shareTargetOf(row: WorkingSetRow | WorkingSetDetailRow): { path: string; note: string } | null {
  if (statusOf(row) === 'draft') {
    // Only the DETAIL route carries one, and only for its owner: a list row
    // has no share link and must offer no Share, rather than a link that
    // would not open.
    const shareHref = row.shareHref
    if (!shareHref) return null
    return { path: shareHref, note: 'Anyone on the team with this link can open it; it is not in the library yet.' }
  }
  return { path: setWorkspaceHref(row.slug), note: 'Anyone on the team can open it.' }
}

/** An absolute link for the clipboard: a path alone is no use in a message. */
export function absoluteLink(path: string): string {
  try {
    return new URL(path, window.location.origin).toString()
  } catch {
    return path
  }
}

// --- DP-D1: the county table, held as a dataset ----------------------------

/** What the form sends. `columns: 'all'` is the default the checkboxes start
 *  on; `primary` is the one the map will draw. */
export interface HoldAsDatasetInput {
  name: string
  whatItAnswers: string
  columns: 'all' | string[]
  primary: string
}

/** What came back: the new entry, and the two places to go from it. */
export interface HeldDataset {
  dataset: string
  href: string
  rows: number
  columns: number
  title: string
  /** The topic it was filed under — the server's answer, which is what the
   *  success line reports rather than the form's prediction. */
  category: string
  /** The layer id it draws as, for "Show on map". */
  layerId: string
  /** The column the layer draws, by its name in the file. */
  primary: string
}

/**
 * The filing rule, mirrored from the server (`dominantTopic` in
 * `server/src/services/holdDataset.ts`).
 *
 * Here so the form can say what will happen — *"filed under Infrastructure"* —
 * before it happens. The server is still the authority: the success line
 * reports the `category` that came back, so a prediction that was wrong is
 * corrected by the thing it was predicting rather than left standing.
 *
 * A strict majority of the columns that have a topic at all, because that is
 * what "obvious" can mean without picking a side: six water layers and one
 * housing layer is a water dataset; three and three is a composite.
 */
export function dominantTopic(topics: readonly (string | null | undefined)[]): string {
  const counts = new Map<string, number>()
  let total = 0
  for (const topic of topics) {
    if (!topic || !isTopic(topic)) continue
    counts.set(topic, (counts.get(topic) ?? 0) + 1)
    total++
  }
  if (!total) return 'composite'
  let best = ''
  let most = 0
  for (const [topic, n] of counts) {
    if (n > most) {
      best = topic
      most = n
    }
  }
  return most * 2 > total ? best : 'composite'
}

/**
 * What holding will write, in one sentence, before the press.
 *
 * Every consequence a Write owes a reader: that it goes in the LIBRARY (not
 * into this set), how big it will be, where it will be filed, what it will
 * say it came from — and the one thing about the numbers that a derived table
 * must never get wrong, which is that an absence stays an absence.
 */
export function holdSummaryLine(input: { rows: number; columns: number; topicLabel: string }): string {
  const rows = `${input.rows.toLocaleString()} ${input.rows === 1 ? 'row' : 'rows'}`
  const columns = `${input.columns.toLocaleString()} ${input.columns === 1 ? 'column' : 'columns'}`
  return (
    `A new dataset in the library, ${rows}, ${columns}, filed under ${input.topicLabel}, ` +
    'with this set as its source. Blank stays blank.'
  )
}

/**
 * Hold the set's county table as a dataset (DP-D1).
 *
 * A **published** set only — a draft answers 409 saying to publish it first,
 * and the control says so rather than offering a press that can only refuse.
 * A name already in the library answers 409 naming what holds it; both arrive
 * as the server's own sentence, because both are things the person can fix in
 * the form they are still looking at.
 *
 * The catalog cache is dropped afterwards: the library has a new entry, and
 * the finder, ⌘K and the set's own layer list all read that cache.
 */
export async function holdSetAsDataset(slug: string, input: HoldAsDatasetInput): Promise<HeldDataset> {
  const res = await internalFetch(`/api/working-sets/${encodeURIComponent(slug)}/hold`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: input.name,
      whatItAnswers: input.whatItAnswers,
      columns: input.columns,
      primary: input.primary,
    }),
  })
  if (!res.ok) throw new Error(await errorMessage(res, `That table could not be saved as a dataset (${res.status})`))
  invalidateCatalogCache()
  return (await res.json()) as HeldDataset
}

// --- DP-B5: the current set, and what goes into it --------------------------

/**
 * The sets a picker offers: published, plus the caller's own drafts — which
 * is exactly what `GET /api/working-sets` returns, so this is only the ORDER.
 *
 * Own drafts first, newest edit first inside each half. A reader choosing
 * "the set I am working in" is nine times in ten reaching for the thing they
 * were last in, and that is a draft.
 *
 * `statusOf` is the lifecycle block's, deliberately: "a row that does not say
 * is published" is one rule and it is spelled out once.
 */
export function pickableSets(sets: readonly WorkingSetRow[]): WorkingSetRow[] {
  const byRecency = (a: WorkingSetRow, b: WorkingSetRow) =>
    (b.updatedAt || b.savedAt || '').localeCompare(a.updatedAt || a.savedAt || '')
  const isDraft = (row: WorkingSetRow) => statusOf(row) === 'draft'
  const drafts = sets.filter(isDraft).sort(byRecency)
  const rest = sets.filter(row => !isDraft(row)).sort(byRecency)
  return [...drafts, ...rest]
}

/**
 * The dataset a layer id belongs to, or null.
 *
 * Three cases in one function because the Add control meets all three and
 * must not guess:
 *
 *  - `internal-drinking-water` → `drinking-water`, the held dataset itself.
 *  - `internal-hospitals~count` → `hospitals`. A `~measure` (a roll-up, or
 *    one column of a county table) is not a dataset: it is a reading OF one,
 *    so adding it adds the measure id as a layer AND its parent dataset if
 *    the set lacks it — "the set holds the dataset, the view draws some of
 *    its measures" is the §F line this keeps true.
 *  - `pct_Black` → null. A public registry layer belongs to no library
 *    dataset, so there is nothing to add beside the layer.
 *
 * `MEASURE_SEPARATOR` and the `internal-` prefix are both duplicated from
 * their own modules on purpose: importing `rollupMeasures` and
 * `internalLayers` here would pull the authenticated layer loader into every
 * chunk that asks this question, and `indexableLayersOf` above already
 * spells both out for the same reason.
 */
export function datasetSlugForLayer(layerId: string): string | null {
  if (!layerId.startsWith('internal-')) return null
  const cut = layerId.indexOf('~')
  const parent = cut === -1 ? layerId : layerId.slice(0, cut)
  const slug = parent.slice('internal-'.length)
  return slug || null
}

/**
 * Add to a list of members without reordering or duplicating it.
 *
 * The order a set names its datasets in is meaningful — the anchor is first
 * (`withAnchor`, server side) — so an addition goes on the END and a thing
 * already there is left exactly where it is. Returns null when the list
 * would not change, which is what lets a caller say "Already in Memphis
 * redevelopment" instead of sending a PUT that does nothing.
 */
export function mergeMembers(existing: readonly string[], adding: readonly string[]): string[] | null {
  const have = new Set(existing)
  const next = [...existing]
  for (const id of adding) {
    const trimmed = id.trim()
    if (!trimmed || have.has(trimmed)) continue
    have.add(trimmed)
    next.push(trimmed)
  }
  return next.length === existing.length ? null : next
}

/**
 * The one line an Add says back, in the place the control was (DP-B5).
 *
 * Two facts and no more: what went in, and — when the server reported it —
 * that a layer came with it. The second half is why the line exists at all:
 * adoption (DP-A1) means adding a dataset can put something on the map, and
 * a reader who is not told that concludes the map is drawing something they
 * did not ask for.
 */
export function addToSetLine(input: {
  /** Names of what went in. */
  added: readonly string[]
  /** Names that were already there. */
  already?: readonly string[]
  setName: string
  /** DP-A1's `adoptedLayers`. Null when the server said nothing, which is
   *  NOT the same as "it adopted none" — see `reportedLayers`. */
  adopted?: readonly string[] | null
}): string {
  const { added, setName } = input
  if (added.length === 0) {
    return input.already?.length ? `Already in ${setName}` : `Nothing to add to ${setName}`
  }
  const what =
    added.length === 1
      ? added[0]
      : added.length === 2
        ? `${added[0]} and ${added[1]}`
        : `${added.length} to ${setName}`
  const adopted = input.adopted?.length ?? 0
  if (adopted === 0) return `Added ${what}`
  return `Added ${what} · ${adopted === 1 ? 'its layer is' : 'their layers are'} on the map`
}

// --- DP-B4/DP-B5: the profile's own two documents ---------------------------

/** The settings that belong to a reader rather than to a URL. */
export interface ProfilePrefs {
  /** The set "Add to set" adds to, or null for "not working in a set". */
  currentSet: string | null
}

export const NO_PREFS: ProfilePrefs = { currentSet: null }

/**
 * This reader's prefs.
 *
 * **Never throws.** A logged-out reader 401s here and a browser with no API
 * configured cannot ask at all, and in both cases the honest answer is "no
 * preference" — the bar renders its no-set state and the page is otherwise
 * untouched. A failed preference read must never be a failed page.
 */
export async function fetchProfilePrefs(): Promise<ProfilePrefs> {
  try {
    const res = await internalFetch('/api/profile/prefs')
    if (!res.ok) return { ...NO_PREFS }
    const body = (await res.json()) as { prefs?: ProfilePrefs }
    const slug = body.prefs?.currentSet
    return { currentSet: typeof slug === 'string' && slug ? slug : null }
  } catch {
    return { ...NO_PREFS }
  }
}

/**
 * Stop working in a set — the other half of `setCurrentSet`, with the same
 * contract: `'unavailable'` rather than a throw when this build's server has
 * no prefs route, because nothing the reader did failed.
 *
 * Choosing one is `setCurrentSet` above; there is deliberately no second
 * writer here. The ROUTE takes `currentSet: null` for this, and never a 404
 * for a set it cannot find — see `server/src/routes/profile.ts` on why that
 * one refusal is a 409.
 */
export async function clearCurrentSet(): Promise<'saved' | 'unavailable'> {
  const res = await internalFetch('/api/profile/prefs', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentSet: null }),
  })
  if (res.ok) return 'saved'
  if (res.status === 404 || res.status === 405 || res.status === 501) return 'unavailable'
  throw new Error(await errorMessage(res, `Could not clear your current set (${res.status})`))
}

/** The two surfaces that keep a scratch (DP-B4). */
export type ScratchSurface = 'map' | 'pane'

/** One surface's scratch map. The state is a `SetFraming` — the same shape a
 *  set's framing is, which is what makes "Save as draft" a pass-through. */
export interface ScratchDoc {
  surface: ScratchSurface
  state: SetFraming
  updatedAt: string
}

/** This reader's scratch for one surface, or null. Never throws, for the
 *  same reason `fetchProfilePrefs` does not: a map that cannot restore a
 *  scratch is a map, and that is a perfectly good outcome. */
export async function fetchScratch(surface: ScratchSurface): Promise<ScratchDoc | null> {
  try {
    const res = await internalFetch(`/api/profile/scratch/${surface}`)
    if (!res.ok) return null
    const body = (await res.json()) as { scratch?: ScratchDoc | null }
    const scratch = body.scratch
    if (!scratch || !scratch.state || !Array.isArray(scratch.state.layers)) return null
    return { surface, state: scratch.state, updatedAt: scratch.updatedAt ?? '' }
  } catch {
    return null
  }
}

/**
 * Overwrite this reader's scratch for one surface.
 *
 * Returns whether it landed rather than throwing: this is called from a
 * debounce behind every change to a map, and a reader panning a map must
 * never see an error about an autosave. The one caller that needs to know is
 * the one clearing it after a draft was made, and `false` tells it.
 */
export async function saveScratch(surface: ScratchSurface, state: SetFraming): Promise<boolean> {
  try {
    const res = await internalFetch(`/api/profile/scratch/${surface}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state }),
    })
    return res.ok
  } catch {
    return false
  }
}

/** Forget one surface's scratch — what "Save as draft" does once the draft
 *  exists. Silent for the same reason the write is. */
export async function clearScratch(surface: ScratchSurface): Promise<boolean> {
  try {
    const res = await internalFetch(`/api/profile/scratch/${surface}`, { method: 'DELETE' })
    return res.ok
  } catch {
    return false
  }
}
