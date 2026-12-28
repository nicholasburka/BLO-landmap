/**
 * Working-set manifests (P7-1) — the shape, and nothing that touches storage.
 *
 * Spec §F.1, as amended by P11-1. A **working set** is the compound data
 * object an analysis runs against: the datasets in it, the sites that anchor
 * it, the derived columns P7-5 writes onto it, and the default `framing` it
 * opens on.
 *
 * It held NO framing until P11-1 — no viewport, no sort, no palette — on the
 * reasoning that those belong to a saved view. That reasoning had a gap it
 * could not reach: with no framing of its own a set could only be shown
 * through a view, so a set with NO view could not be opened at all, and
 * `createWorkingSet` makes sets with no view.
 *
 * A set may still carry several views, and the guarantee that made the two
 * objects two objects is untouched: every framing reads the same rows and the
 * same derived columns, so none of them can disagree about a number. The
 * set's own framing is one more framing over those rows, not a second copy of
 * them. What changed is that a view is no longer the way in.
 *
 * Pure — no imports — for the same reason `sourceMeta.ts` is: `libraryCatalog`
 * has to normalise a row at reindex time without this module importing it back.
 */

export const WORKING_SET_KIND = 'working-set'

/** Where a working set lives. One DIRECTORY per set, manifest inside it.
 *
 * A saved view is a flat document; a set is not, deliberately. A view is
 * written once and read; a set is EDITED — members added as sourcing
 * progresses, derived columns written onto it by P7-5 — so it takes the nested
 * manifest layout the rest of the library uses, which `patchEntryManifest` and
 * `indexFileBackedEntry` already serve, and which leaves room for a large
 * derived column to land as a file beside the manifest instead of inside a
 * catalog row. */
export const WORKING_SETS_PREFIX = 'library/working-sets/'

/**
 * DP-B1: where a DRAFT set lives — `library/drafts/<savedById>/<slug>/`.
 *
 * Outside the catalog's walk on purpose. A draft is one person's unfinished
 * work, and the whole point of the lifecycle is that it is not part of the
 * team's library until somebody publishes it. Keeping it under a prefix the
 * reindex does not visit means that is true by construction rather than by a
 * filter somebody has to remember: there is no row to hide, no facet to
 * exclude, no search to scope. `library/derived/` has been that shape since
 * P5-46 and this copies it.
 *
 * The owner's id is a path SEGMENT, which is what makes "the actor's own
 * drafts" one listing rather than a scan with a predicate.
 */
export const DRAFTS_PREFIX = 'library/drafts/'

/** How long a deleted draft stays recoverable (DP-B1). Deleting is the
 *  owner's own deliberate act, so the undo window is short — long enough to
 *  take back a misclick, not an archive. */
export const DRAFT_TRASH_DAYS = 1

/** The category every set is filed under. */
export const WORKING_SET_CATEGORY = 'working-sets'

/**
 * DP-B1: a set's standing.
 *
 * `draft` is one person's, under `DRAFTS_PREFIX`, with no catalog row.
 * `published` is the team's, under `WORKING_SETS_PREFIX`, with a row.
 * `archived` is a published set put away: the row stays (so every link to it
 * keeps working) and the catalog's archived filter keeps it out of lists,
 * exactly as it does for a dataset.
 *
 * Every set written before this ticket reads as `published` — see
 * `readWorkingSet`. That is not a migration default, it is the truth about
 * them: they were written into `library/working-sets/` with a catalog row.
 */
export const WORKING_SET_STATUSES = ['draft', 'published', 'archived'] as const
export type WorkingSetStatus = (typeof WORKING_SET_STATUSES)[number]

export function isWorkingSetStatus(value: unknown): value is WorkingSetStatus {
  return typeof value === 'string' && (WORKING_SET_STATUSES as readonly string[]).includes(value)
}

/**
 * How many datasets a set may name.
 *
 * The workbook's set is 11. A hundred is far past any curated set and well
 * past the place report's own 50-source ceiling, so this guards a runaway
 * write rather than limiting anything anybody will build. A set that wanted a
 * thousand datasets would not be a working set.
 */
export const WORKING_SET_DATASETS_MAX = 100
export const WORKING_SET_LAYERS_MAX = 50
export const WORKING_SET_PURPOSE_MAX = 500

/**
 * A set's own words, inside the cap, ending at a word.
 *
 * It was a bare `slice`, so a description over the cap was stored, and shown,
 * stopping in the middle of a word with nothing to say it went on. Read back
 * through the same rule: a stored text that is exactly the cap long and does
 * not end a sentence is one of those.
 */
export function clipPurpose(value: string): string {
  const text = value.trim()
  const cut = text.length > WORKING_SET_PURPOSE_MAX || (text.length === WORKING_SET_PURPOSE_MAX && !/[.!?…"”’')\]]$/.test(text))
  if (!cut) return text
  return `${text.slice(0, WORKING_SET_PURPOSE_MAX - 1).replace(/[\s,;:]*\s\S*$/, '')}…`
}

// --- Selections (PP-A1): the shape and its caps --------------------------------

/** How many selections a set may hold. The first interface makes one; the
 *  stored shape is a list so a second is never a migration. */
export const SELECTIONS_MAX = 20
/** How many places one selection may hold. A third of the country's counties
 *  is a filter, not a selection — and a list this long still fits in a row. */
export const SELECTION_PLACES_MAX = 1000
export const SELECTION_NAME_MAX = 80
/** The largest `rule` read back, as JSON. Phase B writes them; a map state is
 *  a few hundred bytes, so this only ever stops a runaway document. */
export const SELECTION_RULE_MAX_BYTES = 16 * 1024
/** The selection every "Mark" control writes to, made on first use. */
export const DEFAULT_SELECTION_ID = 'places'
export const DEFAULT_SELECTION_NAME = 'Marked places'

const SELECTION_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/
const GEOID_RE = /^\d{5}$/

/**
 * A named, ordered list of places on a set (PP-A1).
 *
 * As private as its set and no more: it has no owner and no standing of its
 * own. It carries no prose either — words about a place live on a page.
 */
export interface Selection {
  id: string
  name: string
  /** 5-digit county GEOIDs, in rank order, each once. */
  places: string[]
  /** Does it follow its rule, or keep the places it was saved with? Always
   *  false until Phase B writes rules. */
  live: boolean
  /** When the selection last changed. '' when a stored one does not say. */
  savedAt: string
  /** Phase B's: the map state the places came from. Preserved, never read. */
  rule?: Record<string, unknown>
}

/** The kinds that can be a member: the two things with rows in them. A
 *  document, a note or a page is not a dataset and must not be filed as one. */
export const MEMBER_KINDS = ['dataset', 'source'] as const

/**
 * A working set, as stored.
 *
 * `derived` is P7-5/P7-6's and is **preserved verbatim** by every writer: the
 * set is where a derived column belongs (never a view), so the field exists
 * before the analysis that fills it, and nothing in P7-1 stands on its shape.
 * Absent means none have been computed — the stated-absence rule `siteLayers`
 * follows in `src/lib/views.ts`.
 */
export interface WorkingSetDoc {
  title: string
  /** What this set is for, in one line. '' when nobody said. */
  purpose: string
  /**
   * DP-B1: `draft` | `published` | `archived`. A document without one reads
   * as `published` — see `WORKING_SET_STATUSES`.
   */
  status: WorkingSetStatus
  /**
   * DP-B1: the one line saying what questions this set can answer, required
   * to PUBLISH and never to save.
   *
   * The same field a dataset carries (`whatItAnswers`, P7-7) and searched by
   * the same catalog predicate, so a published set is findable by what it is
   * for rather than only by its name. A draft may have none — that is the
   * difference between working and publishing.
   */
  whatItAnswers?: string
  /**
   * DP-B1: the draft's share-link secret, and the ONLY way somebody who does
   * not own a draft can read it.
   *
   * Random, stored on the draft, sent as `?share=<key>` or `X-Share-Key`.
   * Deliberately not a grant table: a draft is pre-publication work, the
   * thing a person wants is "let me show this to one colleague", and a
   * capability URL is the whole of that. It is dropped on publish — a
   * published set needs no secret — and a new one is minted if the set is
   * unpublished again, so a link handed out before publication does not come
   * back to life.
   */
  shareKey?: string
  /** DP-B1: when the owner deleted this draft. Only ever set on a document
   *  under the owner's `.trash/`, which is what `undelete` reads back. */
  deletedAt?: string
  /** Catalog slugs — held datasets and indexed sources, in the order given. */
  datasets: string[]
  /** Map layer ids: the public registry's, and `internal-<slug>` for a held
   *  dataset's own layer. */
  layers: string[]
  /** The held dataset whose rows the set is about, or null. Always also one of
   *  `datasets` — an anchor is a member by definition. */
  sites: string | null
  /** P7-5's columns. Written by analysis, never by a person, never by a view. */
  derived?: unknown[]
  /**
   * P11-1: the map state this set opens on — layers, filters, limit, region,
   * viewport, overlays. A map state, validated by `parseFraming`.
   *
   * This is the field that gives a set an address of its own. Before it, the
   * workspace could only render from a saved VIEW, so a set without one was
   * unreachable — and the Explore flow made sets without one. Views still
   * exist and still read the same rows, so the §F guarantee that matters (no
   * two framings can disagree about a number) is untouched; what changed is
   * that a view is no longer the way IN.
   *
   * Absent means "no framing was stored" — every set written before P11-1 —
   * and the reader derives a default from the set's county layers. Preserved
   * verbatim here, exactly like `derived`: this module stores, the route
   * validates.
   */
  framing?: Record<string, unknown>
  /**
   * PP-A1: WHERE the set is about, beside `datasets` and `layers` saying what.
   * Absent when there are none, which is every set written before this.
   */
  selections?: Selection[]
  savedBy: string
  savedById: number | null
  savedAt: string
  /** The saved view this set was promoted from, when it came into being that
   *  way (P7-1's promote action). */
  fromView?: string
}

/** A framing is an object or it is nothing. An array passes `typeof` and must
 *  not: a list where a map state belongs is a hand-edit, not a framing. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function strings(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed && !out.includes(trimmed)) out.push(trimmed)
    if (out.length >= max) break
  }
  return out
}

/** Distinct GEOIDs in the order given; anything else is dropped. */
function geoIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((v): v is string => typeof v === 'string' && GEOID_RE.test(v)))]
}

/** The stored selections, tolerantly: an entry with no usable id, or one that
 *  repeats an id, is dropped; everything else degrades field by field. */
function readSelections(value: unknown): Selection[] {
  if (!Array.isArray(value)) return []
  const out: Selection[] = []
  for (const item of value) {
    if (out.length >= SELECTIONS_MAX) break
    if (!isPlainObject(item)) continue
    const { id, name, rule } = item
    if (!isSelectionId(id) || out.some(s => s.id === id)) continue
    const keepsRule = isPlainObject(rule) && Buffer.byteLength(JSON.stringify(rule)) <= SELECTION_RULE_MAX_BYTES
    out.push({
      id,
      name: (typeof name === 'string' ? name.trim().slice(0, SELECTION_NAME_MAX) : '') || DEFAULT_SELECTION_NAME,
      places: geoIds(item.places).slice(0, SELECTION_PLACES_MAX),
      live: item.live === true,
      savedAt: typeof item.savedAt === 'string' ? item.savedAt : '',
      ...(keepsRule ? { rule } : {}),
    })
  }
  return out
}

/** The anchor is a member by definition: a manifest that dropped it out of the
 *  list (hand-edited, hand-pushed) gets it put back rather than anchoring a set
 *  on something it does not contain. */
function withAnchor(datasets: string[], sites: string | null): string[] {
  if (!sites || datasets.includes(sites)) return datasets
  return [sites, ...datasets].slice(0, WORKING_SET_DATASETS_MAX)
}

/**
 * Read a manifest as a working set, dropping what cannot be understood.
 *
 * Tolerant on purpose — the rule `readSiteLayers` and `tableStateOf` already
 * follow. A manifest can be hand-edited or hand-pushed, and a set that names
 * one impossible thing has to keep opening rather than break the catalog. The
 * ROUTE validates on the way in, which is where a refusal can say something
 * a person can act on.
 */
export function readWorkingSet(meta: Record<string, unknown>, slug: string): WorkingSetDoc {
  const sites = typeof meta.sites === 'string' && meta.sites.trim() ? meta.sites.trim() : null
  const selections = readSelections(meta.selections)
  return {
    title: typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : slug,
    purpose: typeof meta.purpose === 'string' ? clipPurpose(meta.purpose) : '',
    // DP-B1: absent reads as `published`, which is what every set written
    // before the lifecycle existed actually is — it has a row in the catalog
    // and lives under `library/working-sets/`. An unknown word reads the same
    // way, by the tolerance rule this whole function follows.
    status: isWorkingSetStatus(meta.status) ? meta.status : 'published',
    ...(typeof meta.whatItAnswers === 'string' && meta.whatItAnswers.trim()
      ? { whatItAnswers: clipPurpose(meta.whatItAnswers) }
      : {}),
    ...(typeof meta.shareKey === 'string' && meta.shareKey.trim() ? { shareKey: meta.shareKey.trim() } : {}),
    ...(typeof meta.deletedAt === 'string' && meta.deletedAt ? { deletedAt: meta.deletedAt } : {}),
    datasets: withAnchor(strings(meta.datasets, WORKING_SET_DATASETS_MAX), sites),
    layers: strings(meta.layers, WORKING_SET_LAYERS_MAX),
    sites,
    ...(Array.isArray(meta.derived) ? { derived: meta.derived } : {}),
    ...(isPlainObject(meta.framing) ? { framing: meta.framing } : {}),
    ...(selections.length ? { selections } : {}),
    savedBy: typeof meta.savedBy === 'string' ? meta.savedBy : '',
    savedById: typeof meta.savedById === 'number' ? meta.savedById : null,
    savedAt: typeof meta.savedAt === 'string' ? meta.savedAt : '',
    ...(typeof meta.fromView === 'string' && meta.fromView ? { fromView: meta.fromView } : {}),
  }
}

/**
 * The one line a card, ⌘K row or `search_library` result reads.
 *
 * Counts, not names: a set of eleven cannot list them in a sentence, and the
 * count is the thing that says whether sourcing is done. The purpose leads when
 * there is one, because that is what the set IS.
 */
export function describeWorkingSet(doc: WorkingSetDoc): string {
  const parts: string[] = ['Set']
  if (doc.purpose) parts.push(doc.purpose)
  parts.push(`${doc.datasets.length} ${doc.datasets.length === 1 ? 'dataset' : 'datasets'}`)
  if (doc.layers.length) parts.push(`${doc.layers.length} ${doc.layers.length === 1 ? 'layer' : 'layers'}`)
  if (doc.sites) parts.push(`anchored on ${doc.sites}`)
  // An index is one score per county; the other thing a set calculates is a
  // distance, which nobody would call an index.
  const derived: unknown[] = Array.isArray(doc.derived) ? doc.derived : []
  const indexes = derived.filter(column => isPlainObject(column) && column.unit === 'index').length
  const others = derived.length - indexes
  if (indexes) parts.push(`${indexes} ${indexes === 1 ? 'index' : 'indexes'}`)
  if (others) parts.push(`${others} calculated ${others === 1 ? 'column' : 'columns'}`)
  return parts.join(' · ')
}

/**
 * The manifest a set is stored as — and, being a nested-manifest kind, the
 * row's meta too.
 *
 * `description` is recomputed here on every write, so it can never disagree
 * with the members it is counting; `applyWorkingSet` in `libraryCatalog` runs
 * the same function at reindex, which is what keeps a hand-pushed manifest's
 * row identical to a route-written one.
 */
export function workingSetManifest(doc: WorkingSetDoc): Record<string, unknown> {
  return {
    title: doc.title,
    category: WORKING_SET_CATEGORY,
    // DP-B1: the set's own standing, not a constant. It was `'published'`
    // literal before the lifecycle existed, which is why the catalog's
    // archived filter — in place for datasets since P5-35 — could never hide
    // a set: no set could ever say it was archived.
    status: doc.status,
    tags: [],
    description: describeWorkingSet(doc),
    purpose: doc.purpose,
    ...(doc.whatItAnswers ? { whatItAnswers: doc.whatItAnswers } : {}),
    ...(doc.shareKey ? { shareKey: doc.shareKey } : {}),
    ...(doc.deletedAt ? { deletedAt: doc.deletedAt } : {}),
    datasets: doc.datasets,
    layers: doc.layers,
    sites: doc.sites,
    ...(doc.derived !== undefined ? { derived: doc.derived } : {}),
    ...(doc.framing !== undefined ? { framing: doc.framing } : {}),
    // PP-A1: an empty list is written as no key at all, so a set whose last
    // selection was removed is the document it was before it had one.
    ...(doc.selections?.length ? { selections: doc.selections } : {}),
    savedBy: doc.savedBy,
    savedById: doc.savedById,
    savedAt: doc.savedAt,
    ...(doc.fromView ? { fromView: doc.fromView } : {}),
  }
}

// --- Selections (PP-A1): the edits ---------------------------------------------
//
// Pure, and the one place an edit to a selection is validated. Each takes the
// set's current list and answers with the next one, or with a sentence. The
// request body is taken as `unknown` so no caller can skip a check.

export function isSelectionId(value: unknown): value is string {
  return typeof value === 'string' && SELECTION_ID_RE.test(value)
}

export type SelectionEdit =
  /** `missing` is the 404 among the refusals; every other one is a 400. */
  | { error: string; missing?: true }
  | {
      error?: undefined
      selections: Selection[]
      selection: Selection
      created: boolean
      /** False when the edit asked for what is already so: nothing to write. */
      changed: boolean
    }

function noSelection(id: string): { error: string; missing: true } {
  return { error: `This set has no selection called “${id}”.`, missing: true }
}

/** A list of places as a request sends it: refused, where a stored one is
 *  trimmed, because here somebody can still act on the sentence. */
function askedPlaces(value: unknown, field: string): { error: string } | { places: string[] } {
  if (!Array.isArray(value)) return { error: `${field} must be a list of 5-digit county GEOIDs.` }
  const bad = value.find(v => typeof v !== 'string' || !GEOID_RE.test(v))
  if (bad !== undefined) {
    return { error: `${field}: that is not a 5-digit county GEOID: ${String(JSON.stringify(bad)).slice(0, 40)}` }
  }
  const places = [...new Set(value as string[])]
  return places.length > SELECTION_PLACES_MAX ? { error: TOO_MANY_PLACES } : { places }
}

const TOO_MANY_PLACES = `A selection holds at most ${SELECTION_PLACES_MAX} places.`

/** Put an edited selection back in its own position, or on the end. */
function withSelection(existing: readonly Selection[], next: Selection): SelectionEdit {
  const at = existing.findIndex(s => s.id === next.id)
  if (at < 0) {
    if (existing.length >= SELECTIONS_MAX) return { error: `A set holds at most ${SELECTIONS_MAX} selections.` }
    return { selections: [...existing, next], selection: next, created: true, changed: true }
  }
  const before = existing[at]!
  const samePlaces = before.places.length === next.places.length && before.places.every((p, i) => p === next.places[i])
  if (samePlaces && before.name === next.name) {
    return { selections: [...existing], selection: before, created: false, changed: false }
  }
  // Places chosen by hand are no longer the ones a rule gives, so the
  // selection stops following it. The rule stays: it is how the list began.
  const selection = samePlaces ? { ...next, live: before.live } : { ...next, live: false }
  return {
    selections: existing.map((s, i) => (i === at ? selection : s)),
    selection,
    created: false,
    changed: true,
  }
}

/** Create a selection, or replace the fields the body names. */
export function putSelection(
  existing: readonly Selection[],
  id: string,
  body: { name?: unknown; places?: unknown },
  now: string,
): SelectionEdit {
  if (!isSelectionId(id)) return { error: `That is not a selection id: ${id}` }
  const before = existing.find(s => s.id === id)
  let name = before?.name ?? DEFAULT_SELECTION_NAME
  if (body.name !== undefined && body.name !== null) {
    name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) return { error: 'A selection needs a name.' }
    if (name.length > SELECTION_NAME_MAX) return { error: `A name is at most ${SELECTION_NAME_MAX} characters.` }
  }
  let places = before?.places ?? []
  if (body.places !== undefined && body.places !== null) {
    const asked = askedPlaces(body.places, 'places')
    if ('error' in asked) return asked
    places = asked.places
  }
  return withSelection(existing, { live: false, ...before, id, name, places, savedAt: now })
}

/**
 * Change a selection's places by difference: remove, then add, then reorder.
 *
 * By difference so that two tabs adding different counties both land. For the
 * same reason `order` never drops anything: a place it does not name keeps
 * its place after the ones it does, and one the selection does not hold is
 * ignored — either is somebody else's edit the caller had not seen.
 */
export function patchSelection(
  existing: readonly Selection[],
  id: string,
  body: { add?: unknown; remove?: unknown; order?: unknown },
  now: string,
): SelectionEdit {
  if (!isSelectionId(id)) return { error: `That is not a selection id: ${id}` }
  const before = existing.find(s => s.id === id)
  if (!before && id !== DEFAULT_SELECTION_ID) return noSelection(id)

  const asked: Partial<Record<'add' | 'remove' | 'order', string[]>> = {}
  for (const field of ['add', 'remove', 'order'] as const) {
    if (body[field] === undefined || body[field] === null) continue
    const list = askedPlaces(body[field], field)
    if ('error' in list) return list
    asked[field] = list.places
  }
  if (!asked.add && !asked.remove && !asked.order) {
    return { error: 'Say which places to add, remove or reorder.' }
  }

  const removed = new Set(asked.remove)
  const held = new Set((before?.places ?? []).filter(p => !removed.has(p)))
  for (const place of asked.add ?? []) held.add(place)
  const first = (asked.order ?? []).filter(p => held.has(p))
  const places = [...new Set([...first, ...held])]
  if (places.length > SELECTION_PLACES_MAX) return { error: TOO_MANY_PLACES }
  return withSelection(existing, {
    live: false,
    name: DEFAULT_SELECTION_NAME,
    ...before,
    id,
    places,
    savedAt: now,
  })
}

export function removeSelection(existing: readonly Selection[], id: string): SelectionEdit {
  const selection = existing.find(s => s.id === id)
  if (!selection) return noSelection(id)
  return { selections: existing.filter(s => s.id !== id), selection, created: false, changed: true }
}

/** The set's own directory in the bucket. P7-5's derived columns land under
 *  it (`derived/<id>.json`), which is what the directory layout is for. */
export function workingSetPrefix(slug: string): string {
  return `${WORKING_SETS_PREFIX}${slug}/`
}

/** Where a set's manifest lives in the bucket. */
export function workingSetKey(slug: string): string {
  return `${workingSetPrefix(slug)}meta.json`
}

// --- Drafts (DP-B1) -----------------------------------------------------------

/** Every draft one person owns. The listing behind "your drafts". */
export function draftOwnerPrefix(ownerId: number): string {
  return `${DRAFTS_PREFIX}${ownerId}/`
}

/** One draft's directory — the same layout a published set has, so publishing
 *  is a move and not a rewrite. */
export function draftPrefix(ownerId: number, slug: string): string {
  return `${draftOwnerPrefix(ownerId)}${slug}/`
}

export function draftKey(ownerId: number, slug: string): string {
  return `${draftPrefix(ownerId, slug)}meta.json`
}

/** Where a deleted draft waits out its undo window. Under the owner's own
 *  subtree, so it is still only ever one person's. */
export function draftTrashPrefix(ownerId: number, slug: string): string {
  return `${draftOwnerPrefix(ownerId)}.trash/${slug}/`
}

export function isDraftKey(key: string): boolean {
  return key.startsWith(DRAFTS_PREFIX)
}

/**
 * `library/drafts/<owner>/<slug>/…` → the pair, or null for anything else.
 *
 * The owner must be digits and the slug must be a slug, which is what makes
 * a deleted draft — `library/drafts/<owner>/.trash/<slug>/…` — read as null
 * rather than as a draft called `.trash`. A deleted draft is not a draft, and
 * `undeleteDraft` is the one thing that reaches into that subtree.
 */
export function parseDraftKey(key: string): { ownerId: number; slug: string } | null {
  if (!isDraftKey(key)) return null
  const [owner, slug] = key.slice(DRAFTS_PREFIX.length).split('/')
  if (!owner || !slug || !/^[0-9]+$/.test(owner)) return null
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug)) return null
  return { ownerId: Number(owner), slug }
}
