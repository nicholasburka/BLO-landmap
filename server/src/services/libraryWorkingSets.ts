/**
 * Working sets (P7-1) — the store.
 *
 * The shape lives in `workingSetMeta.ts` (pure, so `libraryCatalog` can
 * normalise a row without importing this back). This file is the bucket-first
 * write, the catalog-row read, and the one question the whole ticket exists to
 * answer:
 *
 * `/place` runs **every applicable source** — 40 of them — because
 * `applicableSources` filters with `fitsPlace` and nothing else, which is a
 * question about *where* and never about *what was asked*.
 * `workingSetMemberSlugs` is the answer: run the report inside a set and it
 * asks that set's sources, 11 instead of 40.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { putFile, deleteFile, getFile, isBucketEnabled, listFiles } from './libraryBucket.js'
import { contentTypeFor } from './contentTypes.js'
import { libraryQuery } from './libraryDb.js'
import {
  getCatalogEntry,
  indexFileBackedEntry,
  searchCatalog,
  slugify,
  type CatalogEntryRow,
} from './libraryCatalog.js'
import { INTERNAL_LAYER_ID_PREFIX, isDerivedLayerSlug, listInternalLayers } from './internalLayers.js'
import { derivedColumnKey } from './workingSetColumns.js'
import {
  DRAFTS_PREFIX,
  DRAFT_TRASH_DAYS,
  MEMBER_KINDS,
  WORKING_SET_DATASETS_MAX,
  WORKING_SET_KIND,
  WORKING_SET_LAYERS_MAX,
  WORKING_SET_PURPOSE_MAX,
  draftKey,
  draftOwnerPrefix,
  draftPrefix,
  draftTrashPrefix,
  parseDraftKey,
  readWorkingSet,
  workingSetKey,
  workingSetManifest,
  workingSetPrefix,
  type Selection,
  type SelectionEdit,
  type WorkingSetDoc,
  type WorkingSetStatus,
} from './workingSetMeta.js'

export interface WorkingSet extends WorkingSetDoc {
  slug: string
  /** When the manifest was last written — the catalog row's own stamp, or
   *  for a draft the bucket object's. */
  updatedAt?: string
}

/**
 * Who is asking, when that changes what comes back (DP-B1).
 *
 * Only the DRAFTS are scoped. A published or archived set is the team's and
 * every internal reader sees it, exactly as before this ticket.
 */
export interface WorkingSetViewer {
  id: number | null
  role?: string
}

/**
 * The bucket key one of a set's own files sits at — a derived column's
 * `derived/<id>.json`, or anything else written beside the manifest.
 *
 * DP-B1: a set's directory moves when it is published, so the prefix follows
 * its standing. `derivedColumnKey` stays the one VALIDATOR — hand-pushed
 * manifests, `../`, absolute keys — and this swaps the prefix after it has
 * passed, so a draft cannot grow a second, laxer path-safety rule.
 */
export function workingSetFileKey(
  set: Pick<WorkingSet, 'slug' | 'status' | 'savedById'>,
  file: string,
): string | null {
  const published = derivedColumnKey(set.slug, file)
  if (!published) return null
  if (set.status !== 'draft') return published
  if (set.savedById === null) return null
  return `${draftPrefix(set.savedById, set.slug)}${published.slice(workingSetPrefix(set.slug).length)}`
}

/** A draft's share secret. 32 hex characters from `crypto` — the key IS the
 *  permission, so it is generated the way a session token is and never from
 *  the slug, the clock or anything else a reader could guess. */
function mintShareKey(): string {
  return randomBytes(16).toString('hex')
}

/** Constant-time, because a share key is a secret compared against a value
 *  the caller controls. Length is compared first: `timingSafeEqual` throws on
 *  a mismatch, and the length of a secret is not the part worth hiding. */
function shareKeyMatches(stored: string | undefined, offered: string | null | undefined): boolean {
  if (!stored || !offered) return false
  const a = Buffer.from(stored)
  const b = Buffer.from(offered)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** De-duplicated, trimmed, capped. The route has already refused anything
 *  that is not a slug; this is the belt. */
function members(value: string[] | undefined, max: number): string[] {
  const out: string[] = []
  for (const item of value ?? []) {
    const trimmed = item.trim()
    if (trimmed && !out.includes(trimmed)) out.push(trimmed)
    if (out.length >= max) break
  }
  return out
}

function withAnchor(datasets: string[], sites: string | null): string[] {
  if (!sites || datasets.includes(sites)) return datasets
  return [sites, ...datasets].slice(0, WORKING_SET_DATASETS_MAX)
}

/**
 * Every file the set's directory holds, as the row has to list them.
 *
 * Reindex groups **all** files under `library/working-sets/<slug>/` onto the
 * entry and sums their bytes, so a row that listed only `meta.json` would
 * differ from the one the next reindex rebuilds — which is the single
 * invariant P7-1's design note stands on. P7-5 is the first writer to put a
 * second file in there (`derived/<id>.json`), so the list is read from the
 * same place reindex reads it rather than being kept in step by hand.
 *
 * The manifest is forced into the list because it was written a moment ago and
 * a listing is the one call here that could lag behind its own write.
 */
async function workingSetFiles(slug: string, manifestKey: string, manifestSize: number) {
  const files = [{ key: manifestKey, size: manifestSize }]
  try {
    for (const file of await listFiles(workingSetPrefix(slug))) {
      if (file.key === manifestKey) continue
      files.push({ key: file.key, size: file.size })
    }
  } catch {
    // A listing that fails must not fail the write: the manifest is the row's
    // truth and a reindex repairs the file list. Losing the set would be worse.
  }
  return files
}

/** Bucket-first, then the row — the library's one write order, so a reindex
 *  rebuilds an identical row from the bucket alone. Delete + insert rather
 *  than UPDATE, like `patchEntryManifest` and every other row rewrite here:
 *  it mirrors what a reindex does and stays pg-mem-portable. */
async function writeWorkingSet(slug: string, doc: WorkingSetDoc): Promise<void> {
  const manifest = workingSetManifest(doc)
  const json = JSON.stringify(manifest, null, 2)

  // DP-B1: a DRAFT is a bucket document and nothing else. No row, because a
  // row is what makes a thing part of the library — it is what a search
  // matches, a facet counts and a list shows — and a draft is not part of the
  // library yet. The reindex walks past `library/drafts/` for the same
  // reason, so the next rebuild cannot put one in either.
  if (doc.status === 'draft') {
    await putFile(draftKey(doc.savedById!, slug), json, 'application/json')
    return
  }

  const key = workingSetKey(slug)
  await putFile(key, json, 'application/json')
  await libraryQuery(`DELETE FROM library_catalog WHERE slug = $1`, [slug])
  await indexFileBackedEntry(
    WORKING_SET_KIND,
    slug,
    manifest,
    await workingSetFiles(slug, key, Buffer.byteLength(json)),
  )
}

/**
 * Move a set's whole directory from one prefix to the other (DP-B1).
 *
 * Publishing and unpublishing are MOVES, not rewrites: a set's derived
 * columns can be files beside its manifest (`derived/<id>.json`, P7-1's
 * reason for the directory), and a publish that copied only the manifest
 * would publish a set whose columns cannot be opened. Copy-then-delete
 * because the bucket has no rename; the copy is first, so a failure halfway
 * leaves the set readable where it was rather than nowhere.
 */
async function moveDirectory(from: string, to: string): Promise<void> {
  const files = await listFiles(from)
  for (const file of files) {
    const rest = file.key.slice(from.length)
    if (!rest) continue
    await putFile(`${to}${rest}`, await getFile(file.key, { fresh: true }), contentTypeFor(rest))
  }
  for (const file of files) {
    await deleteFile(file.key).catch(() => {})
  }
}

/**
 * How big a column's values may be before they go in a file of their own.
 *
 * A county-keyed column tops out at 3,142 entries — about 50 kB of JSON — so
 * in practice a proximity column fits on the manifest, and inline is the
 * better place for it: one read, and the manifest stays the whole truth about
 * the set. The threshold exists because P7-1 made the set a directory
 * precisely so a column that does NOT fit has somewhere to land, and a path
 * nothing ever takes is a path nobody can trust. P7-2 resolves both shapes
 * through one route, so neither tier needs to know which was used.
 */
export const DERIVED_INLINE_MAX_BYTES = 64 * 1024

/**
 * A column as P7-5 writes it.
 *
 * `analysis` is the record of what produced it — the type, the inputs, the
 * parameters. It rides on the manifest verbatim (`readWorkingSet` carries
 * `derived` through untouched) and is what lets a re-run recognise that it has
 * already been asked this exact question. It is **not** a cache key: no hash,
 * no clock, just the parameters written down where a person can read them.
 * P7-6 adds the input *versions* to the same record and the staleness that
 * follows from them.
 */
export interface DerivedColumnWrite {
  id: string
  label: string
  unit: string
  method: string
  values: Record<string, number>
  /** Carried verbatim: the store does not inspect what produced a column, it
   *  only promises not to lose it. */
  analysis?: unknown
}

/**
 * Write derived columns onto a set, replacing any with the same id.
 *
 * **The only writer of `derived`, and it touches neither source dataset** —
 * which is the provenance rule the whole ticket turns on (spec §F.2): the
 * analysis output is a column on the set, so each source stays exactly as
 * fetched and stays re-fetchable. Everything else about the set is carried
 * through verbatim, the mirror image of `updateWorkingSet` leaving `derived`
 * alone.
 */
export async function putDerivedColumns(
  slug: string,
  columns: readonly DerivedColumnWrite[],
  extraFiles: readonly { key: string; body: string }[] = [],
): Promise<WorkingSet | null> {
  const existing = await getWorkingSet(slug)
  if (!existing) return null
  const computedAt = new Date().toISOString()

  const docs: Record<string, unknown>[] = []
  for (const column of columns) {
    const inline = JSON.stringify(column.values)
    const base = {
      id: column.id,
      label: column.label,
      unit: column.unit,
      method: column.method,
      computedAt,
      ...(column.analysis ? { analysis: column.analysis } : {}),
    }
    if (Buffer.byteLength(inline) <= DERIVED_INLINE_MAX_BYTES) {
      docs.push({ ...base, values: column.values })
      continue
    }
    const file = `derived/${column.id}.json`
    // DP-B1: the set's OWN prefix, which is the drafts tree while it is a
    // draft. A column written into `library/working-sets/<slug>/` for a set
    // with no manifest there would be indexed as a set with no manifest.
    const key = workingSetFileKey(existing, file)
    if (!key) throw new Error(`a derived column cannot be filed as ${JSON.stringify(file)}`)
    await putFile(key, inline, 'application/json')
    docs.push({ ...base, file })
  }

  for (const file of extraFiles) {
    const key = workingSetFileKey(existing, file.key)
    if (!key) throw new Error(`a set file cannot be filed as ${JSON.stringify(file.key)}`)
    await putFile(key, file.body, 'application/json')
  }

  // Replace by id, in place, so a re-run does not shuffle the column order a
  // table's headers are drawn in.
  const kept = Array.isArray(existing.derived) ? [...existing.derived] : []
  const idOf = (item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item) ? (item as { id?: unknown }).id : undefined
  for (const doc of docs) {
    const at = kept.findIndex(item => idOf(item) === doc.id)
    if (at >= 0) kept[at] = doc
    else kept.push(doc)
  }

  const doc: WorkingSetDoc = { ...existing, derived: kept }
  await writeWorkingSet(slug, doc)
  return { ...doc, slug }
}

/**
 * Rename a derived column (P10-5).
 *
 * The LABEL only, never the id: the id is what the layer
 * `internal-<set>~<id>` is built from and what a saved framing names, so
 * changing it would break a map somebody has open. A header is what a reader
 * sees; an id is what the system joins on, and they are allowed to differ.
 *
 * Nothing is recomputed. The numbers did not change — only what they are
 * called — and recomputing to rename would make a cheap edit expensive and
 * would restamp `computedAt` with a lie.
 */
export async function renameDerivedColumn(
  slug: string,
  id: string,
  label: string,
): Promise<WorkingSet | null | { error: 'no-column' }> {
  const existing = await getWorkingSet(slug)
  if (!existing) return null
  const kept = Array.isArray(existing.derived) ? [...existing.derived] : []
  const at = kept.findIndex(
    item => item && typeof item === 'object' && (item as { id?: unknown }).id === id,
  )
  if (at < 0) return { error: 'no-column' }
  kept[at] = { ...(kept[at] as Record<string, unknown>), label }
  const doc: WorkingSetDoc = { ...existing, derived: kept }
  await writeWorkingSet(slug, doc)
  return { ...doc, slug }
}

/**
 * Remove a derived column (P10-5).
 *
 * There was no way to do this at all, so a conversation that iterated on a
 * formula left a trail of dead columns behind it against a cap of 24 — dev
 * carries two from exactly that.
 *
 * The column's FILE goes with it when it had one. A derived column over the
 * inline cap lives at `derived/<id>.json`, and leaving that behind would mean
 * a reindex could resurrect a column somebody deleted.
 *
 * The set's FRAMING is left alone deliberately. A framing naming a layer that
 * no longer exists already degrades — `readMapState` drops what it cannot
 * resolve — and silently rewriting somebody's saved framing as a side effect
 * of a delete is a bigger surprise than a layer that stops drawing.
 */
export async function removeDerivedColumn(
  slug: string,
  id: string,
): Promise<WorkingSet | null | { error: 'no-column' }> {
  const existing = await getWorkingSet(slug)
  if (!existing) return null
  const kept = Array.isArray(existing.derived) ? [...existing.derived] : []
  const at = kept.findIndex(
    item => item && typeof item === 'object' && (item as { id?: unknown }).id === id,
  )
  if (at < 0) return { error: 'no-column' }
  const file = (kept[at] as { file?: unknown }).file
  kept.splice(at, 1)
  const doc: WorkingSetDoc = { ...existing, derived: kept }
  await writeWorkingSet(slug, doc)
  if (typeof file === 'string' && file) {
    // After the manifest, never before: a delete that failed here would
    // otherwise leave a column pointing at a file that is gone.
    const key = workingSetFileKey(existing, file)
    if (key) await deleteFile(key).catch(() => {})
  }
  return { ...doc, slug }
}

/** The last selection edit queued per set — see `editSelections`. */
const selectionEdits = new Map<string, Promise<unknown>>()

/**
 * Apply one edit to a set's selections (PP-A1). Null when `scope` cannot see
 * the set; otherwise the edit's own answer, written if it changed anything.
 *
 * **One at a time per set, read included.** Adding counties is a burst of
 * small requests, and each is a read-modify-write of the whole document: run
 * together, the later write drops the earlier one's county. A published set's
 * row is also deleted and re-inserted on every write, so a read that landed
 * between the two would answer that the set does not exist. This process
 * only, and only against other selection edits — the store has no wider lock.
 */
export async function editSelections(
  slug: string,
  scope: { actor: WorkingSetViewer; share: string | null },
  edit: (selections: readonly Selection[]) => SelectionEdit,
): Promise<{ slug: string; edit: SelectionEdit } | null> {
  const run = async () => {
    const existing = await getWorkingSet(slug, scope)
    if (!existing) return null
    const result = edit(existing.selections ?? [])
    if (result.error === undefined && result.changed) {
      await writeWorkingSet(slug, { ...existing, selections: result.selections })
    }
    return { slug, edit: result }
  }
  const turn = (selectionEdits.get(slug) ?? Promise.resolve()).then(run, run)
  selectionEdits.set(slug, turn)
  try {
    return await turn
  } finally {
    if (selectionEdits.get(slug) === turn) selectionEdits.delete(slug)
  }
}

export interface WorkingSetInput {
  name: string
  purpose?: string
  /** DP-B1: required to publish, optional to save. */
  whatItAnswers?: string
  datasets?: string[]
  layers?: string[]
  sites?: string | null
  /** P11-1: the map state this set opens on. Validated by the route. */
  framing?: Record<string, unknown> | null
  /** PP-A1: the places a fork starts with, carried over from its parent. */
  selections?: Selection[]
  fromView?: string
  savedBy: string
  savedById: number | null
  /**
   * DP-B1: `draft` unless the caller says otherwise, which only the publish
   * route and the migration CLI do.
   *
   * Private by default is the whole of phase B: before it, every save landed
   * in the team's library under `library/working-sets/` with a catalog row,
   * so a half-built set made while poking at the map was indistinguishable
   * from a curated one somebody stands behind.
   */
  status?: WorkingSetStatus
}

export type WorkingSetCreateResult =
  | { error: 'bad-name' }
  | { error: 'no-owner' }
  | {
      error?: undefined
      slug: string
      name: string
      status: WorkingSetStatus
      shareKey?: string
      /** DP-A1: the layers taken on from the datasets named, because the
       *  caller named none of its own. Empty when `layers` was passed. */
      adoptedLayers: string[]
    }

/** Is this slug already taken — by a published set, by any other catalog
 *  entry, or by somebody's draft? Drafts have no row, so the catalog alone
 *  cannot answer it, and a draft that reused a published set's slug would
 *  publish into that set's directory. */
async function slugTaken(slug: string): Promise<boolean> {
  if (await getCatalogEntry(slug)) return true
  return (await findDraftKey(slug)) !== null
}

/**
 * Create a set. The server owns the slug (slugify + collision suffix), exactly
 * as it does for a note and for a view, so two people naming a set the same
 * thing get two sets rather than one overwriting the other.
 *
 * DP-B1: a DRAFT by default. `status: 'published'` is reachable only from the
 * publish route, which is the only caller that has asked for a purpose and a
 * `whatItAnswers`.
 */
export async function createWorkingSet(input: WorkingSetInput): Promise<WorkingSetCreateResult> {
  const name = input.name.trim()
  const base = slugify(name)
  if (!base) return { error: 'bad-name' }
  const status = input.status ?? 'draft'
  // A draft is filed under its owner's id, so a caller with no id has nowhere
  // to put one. Every route is behind `requireInternalUser` and every chat
  // tool carries a user, so this is a programming error rather than a thing a
  // person can do — said out loud instead of filed under id "null".
  if (status === 'draft' && input.savedById === null) return { error: 'no-owner' }
  let slug = base
  for (let n = 2; await slugTaken(slug); n++) slug = `${base}-${n}`

  const sites = input.sites ? input.sites.trim() : null
  const whatItAnswers = (input.whatItAnswers ?? '').trim().slice(0, WORKING_SET_PURPOSE_MAX)
  const shareKey = status === 'draft' ? mintShareKey() : undefined
  const datasets = withAnchor(members(input.datasets, WORKING_SET_DATASETS_MAX), sites)
  // DP-A1: the caller's own layer list wins whenever there IS one. Passing
  // `layers` is a decision about what the set draws, and a server that added
  // to it would be overruling the person who made it; passing none is not a
  // decision, and reading it as "a set with no layers" is what left the
  // walkthrough's four county tables invisible to every analysis tool.
  const adoptedLayers = input.layers === undefined ? await adoptableLayers(datasets) : []
  const doc: WorkingSetDoc = {
    title: name,
    purpose: (input.purpose ?? '').trim().slice(0, WORKING_SET_PURPOSE_MAX),
    status,
    ...(whatItAnswers ? { whatItAnswers } : {}),
    ...(shareKey ? { shareKey } : {}),
    datasets,
    layers: input.layers === undefined ? adoptedLayers : members(input.layers, WORKING_SET_LAYERS_MAX),
    sites,
    ...(input.framing ? { framing: input.framing } : {}),
    ...(input.selections?.length ? { selections: input.selections } : {}),
    savedBy: input.savedBy,
    savedById: input.savedById,
    savedAt: new Date().toISOString(),
    ...(input.fromView ? { fromView: input.fromView } : {}),
  }
  await writeWorkingSet(slug, doc)
  return { slug, name, status, adoptedLayers, ...(shareKey ? { shareKey } : {}) }
}

export interface WorkingSetUpdates {
  name?: string
  purpose?: string
  whatItAnswers?: string
  datasets?: string[]
  layers?: string[]
  sites?: string | null
  /** P11-1. `null` clears it; omitted leaves it exactly as it was. */
  framing?: Record<string, unknown> | null
}

/** An edit, plus what the layer list did about it (DP-A1). Both lists are
 *  empty when nothing was adopted or let go, so a caller can report them
 *  unconditionally. */
export interface WorkingSetUpdateResult extends WorkingSet {
  adoptedLayers: string[]
  removedLayers: string[]
}

/**
 * Which of these dataset slugs DRAW, as their layer ids (DP-A1, was CH-3).
 *
 * A dataset that draws has exactly one primary layer id — `internal-<slug>`
 * — and it is the same string on every surface, so adopting it is a lookup
 * rather than a decision.
 *
 * Only the PRIMARY layer: a dataset's measures (`internal-<slug>~<column>`)
 * are reachable from it through the layer list, and adding twenty-two CEJST
 * measures to a set because somebody named CEJST would be a layer list
 * nobody chose.
 *
 * Returned in the datasets' own order, so a set's layer list reads in the
 * order its member list does.
 */
async function adoptableLayers(datasets: readonly string[]): Promise<string[]> {
  if (!datasets.length) return []
  const held = await listInternalLayers().catch(err => {
    // A manifest that cannot be read must not lose the edit: the datasets are
    // what the caller asked for, and the layers are a convenience on top.
    console.error(
      '[working-sets] the held layers could not be listed, so none were adopted:',
      (err as Error)?.message || err,
    )
    return []
  })
  // Primary layers only: a slug with a `~` in it is a measure or a composite,
  // which belongs to something else already in the list.
  const drawn = new Set(held.filter(layer => !isDerivedLayerSlug(layer.slug)).map(layer => layer.id))
  const out: string[] = []
  for (const slug of datasets) {
    const id = `${INTERNAL_LAYER_ID_PREFIX}${slug}`
    if (drawn.has(id) && !out.includes(id)) out.push(id)
  }
  return out
}

/**
 * The layer list a change of members implies (DP-A1).
 *
 * **This lives in the service because the page and the chat have to agree.**
 * The chat tool carried its own copy of this rule and the set page's
 * Add/Remove carried none, so adding a dataset from the page left a set
 * holding a table nothing drew — the header's layer count and the map
 * disagreed with the member list in the same view.
 *
 * The honest rule, and the simplest one that is honest: `internal-<slug>`
 * (and its `~` measures) go only when `<slug>` has just left the datasets. A
 * layer somebody added by hand is kept — it is not traceable to a dataset
 * that left, so there is no evidence it was ever adopted, and guessing would
 * silently delete somebody's choice.
 */
async function layersFor(
  before: Pick<WorkingSetDoc, 'datasets' | 'layers'>,
  datasets: readonly string[],
): Promise<{ layers: string[]; adoptedLayers: string[]; removedLayers: string[] }> {
  const added = datasets.filter(slug => !before.datasets.includes(slug))
  const dropped = before.datasets.filter(slug => !datasets.includes(slug))

  const adoptedLayers = (await adoptableLayers(added)).filter(id => !before.layers.includes(id))
  // A dropped dataset takes its own layer AND its measures: `internal-ce~x`
  // is a column of `internal-ce`, so leaving it behind would leave a layer
  // list naming a table the set no longer holds.
  const goes = (id: string) =>
    dropped.some(slug => {
      const base = `${INTERNAL_LAYER_ID_PREFIX}${slug}`
      return id === base || id.startsWith(`${base}~`)
    })
  const removedLayers = before.layers.filter(goes)
  const layers = [...before.layers.filter(id => !removedLayers.includes(id)), ...adoptedLayers]
  return { layers: members(layers, WORKING_SET_LAYERS_MAX), adoptedLayers, removedLayers }
}

/**
 * Replace the named fields of a set; leave the rest exactly as they were.
 *
 * `derived`, `savedBy`, `savedById`, `savedAt`, `status` and `fromView` are
 * never touched here. **A derived column surviving an edit is the point** —
 * P7-6 keys a stored result on its inputs, and adding a twelfth dataset to a
 * set must not silently throw away the proximity column somebody is already
 * quoting.
 *
 * DP-A1: when `datasets` changes, the LAYERS follow — see `layersFor`. An
 * explicit `layers` in the same call is authoritative: passing it is a
 * decision about what the set draws, and a server that added to it would be
 * overruling the person who made it.
 */
export async function updateWorkingSet(
  slug: string,
  updates: WorkingSetUpdates,
): Promise<WorkingSetUpdateResult | null> {
  const existing = await getWorkingSet(slug)
  if (!existing) return null
  const name = updates.name?.trim()
  const sites = updates.sites === undefined ? existing.sites : updates.sites ? updates.sites.trim() : null
  const datasets = withAnchor(
    updates.datasets === undefined ? existing.datasets : members(updates.datasets, WORKING_SET_DATASETS_MAX),
    sites,
  )

  let layers = existing.layers
  let adoptedLayers: string[] = []
  let removedLayers: string[] = []
  if (updates.layers !== undefined) {
    layers = members(updates.layers, WORKING_SET_LAYERS_MAX)
  } else if (updates.datasets !== undefined) {
    const followed = await layersFor(existing, datasets)
    layers = followed.layers
    adoptedLayers = followed.adoptedLayers
    removedLayers = followed.removedLayers
  }

  const doc: WorkingSetDoc = {
    ...existing,
    ...(name ? { title: name } : {}),
    ...(updates.purpose === undefined ? {} : { purpose: updates.purpose.trim().slice(0, WORKING_SET_PURPOSE_MAX) }),
    ...(updates.whatItAnswers === undefined
      ? {}
      : { whatItAnswers: updates.whatItAnswers.trim().slice(0, WORKING_SET_PURPOSE_MAX) }),
    datasets,
    layers,
    sites,
  }
  if (updates.whatItAnswers !== undefined && !doc.whatItAnswers) delete doc.whatItAnswers
  // P11-1: omitted leaves the framing alone (it rode in on `...existing`);
  // null clears it, which puts the set back on a derived default.
  if (updates.framing === null) delete doc.framing
  else if (updates.framing !== undefined) doc.framing = updates.framing
  await writeWorkingSet(slug, doc)
  return { ...doc, slug, adoptedLayers, removedLayers }
}

/**
 * Read one set — published, archived, or a draft (DP-B1).
 *
 * A published or archived set is a catalog row and its meta IS the manifest,
 * so a slug naming something else reads as missing. An ARCHIVED set still
 * reads here by slug on purpose: archiving puts a set away, it does not break
 * the links to it (the catalog's archived filter is what keeps it out of
 * lists).
 *
 * `actor` is what scopes the DRAFTS, and only the drafts:
 *
 * - no `actor` key at all — the server reading its own library (the place
 *   report, proximity, composite, the framing CLI). Every draft resolves,
 *   because those readers already hold a slug somebody's request handed them
 *   and the route is where the refusal belongs.
 * - `actor` given — the actor's OWN draft resolves, an admin's reach extends
 *   to anyone's, and otherwise a draft resolves only against its `share` key.
 *   Anything else is `null`, which the routes turn into a 404 rather than a
 *   403: whether a draft exists is itself the owner's business.
 */
export async function getWorkingSet(
  slug: string,
  opts?: { actor?: WorkingSetViewer | null; share?: string | null },
): Promise<WorkingSet | null> {
  const entry = await getCatalogEntry(slug)
  if (entry) {
    if (entry.kind !== WORKING_SET_KIND) return null
    return { ...readWorkingSet(entry.meta, slug), slug, updatedAt: entry.updatedAt }
  }

  // The actor's OWN draft is a direct read — one key, no listing.
  const actorId = opts?.actor?.id ?? null
  if (actorId !== null) {
    const mine = await readDraft(actorId, slug)
    if (mine) return mine
  }

  // Anybody else's draft needs a reason: the server reading its own library
  // (no `actor` key at all), an admin, or the draft's share key. Without one,
  // no listing is even done.
  const unscoped = !opts
  const admin = opts?.actor?.role === 'admin'
  const share = opts?.share ?? null
  if (!unscoped && !admin && !share) return null

  const found = await findDraftKey(slug)
  const draft = found ? await readDraft(found.ownerId, slug) : null
  if (!draft) return null
  if (unscoped || admin) return draft
  return shareKeyMatches(draft.shareKey, share) ? draft : null
}

/** One draft by its owner and slug, read fresh — a CLI push or another
 *  process can change it behind this one's back and the mirror would
 *  otherwise serve the stale copy. */
async function readDraft(ownerId: number, slug: string, stamp?: string): Promise<WorkingSet | null> {
  const key = draftKey(ownerId, slug)
  let body: Buffer
  try {
    body = await getFile(key, { fresh: true })
  } catch {
    return null
  }
  let meta: Record<string, unknown>
  try {
    const parsed = JSON.parse(body.toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    meta = parsed as Record<string, unknown>
  } catch {
    console.warn(`[working-sets] malformed draft manifest for "${slug}" — ignoring it.`)
    return null
  }
  const doc = readWorkingSet(meta, slug)
  // The PREFIX is the truth about a draft's standing and its owner: a
  // hand-edited manifest claiming `published` under `library/drafts/` must
  // not read as a published set the catalog has never heard of.
  return { ...doc, status: 'draft', savedById: ownerId, slug, updatedAt: stamp ?? (await draftStamp(key)) }
}

/** When a draft was last written. A draft has no catalog row to carry the
 *  stamp, so it comes off the bucket object — `listDrafts` already has it
 *  from its own listing and hands it in rather than asking again per draft. */
async function draftStamp(key: string): Promise<string | undefined> {
  const [file] = await listFiles(key).catch(() => [])
  return file?.lastModified
}

/** Which owner holds a draft with this slug. A listing rather than an index:
 *  drafts are a handful per person and this runs only when the catalog has
 *  already said there is no published set by that name. */
async function findDraftKey(slug: string): Promise<{ ownerId: number; slug: string } | null> {
  const files = await listFiles(DRAFTS_PREFIX).catch(() => [])
  for (const file of files) {
    if (!file.key.endsWith('/meta.json')) continue
    const parsed = parseDraftKey(file.key)
    if (parsed?.slug === slug) return parsed
  }
  return null
}

/** The drafts one person owns, newest edit first. Deleted ones are under
 *  `.trash/` and `parseDraftKey` refuses them, so they are not in here. */
export async function listDrafts(ownerId: number): Promise<WorkingSet[]> {
  const files = await listFiles(draftOwnerPrefix(ownerId)).catch(() => [])
  const out: WorkingSet[] = []
  for (const file of files) {
    if (!file.key.endsWith('/meta.json')) continue
    const parsed = parseDraftKey(file.key)
    if (!parsed || parsed.ownerId !== ownerId) continue
    const draft = await readDraft(ownerId, parsed.slug, file.lastModified)
    if (draft) out.push(draft)
  }
  return out.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
}

/**
 * The sets a reader may see: every PUBLISHED set, plus the caller's own
 * drafts (DP-B1).
 *
 * Archived sets are out, by the catalog's own archived filter — the same one
 * that has hidden superseded datasets since P5-35, now that a set's manifest
 * can actually say it is archived. `status: 'archived'` asks for them
 * explicitly.
 *
 * Called with no arguments it is what it always was: the published sets, in
 * catalog order.
 */
export async function listWorkingSets(opts?: {
  actor?: WorkingSetViewer | null
  status?: WorkingSetStatus
}): Promise<WorkingSet[]> {
  const want = opts?.status
  const published =
    want === 'draft'
      ? []
      : (
          await searchCatalog({
            kind: WORKING_SET_KIND,
            ...(want === 'archived' ? { status: 'archived' } : {}),
          })
        ).map(row => ({ ...readWorkingSet(row.meta, row.slug), slug: row.slug, updatedAt: row.updatedAt }))

  const ownerId = opts?.actor?.id ?? null
  const drafts = ownerId !== null && want !== 'published' && want !== 'archived' ? await listDrafts(ownerId) : []
  return [...drafts, ...published]
}

/**
 * The catalog slugs a set names, or null when there is no such set.
 *
 * This is what scopes an analysis. `applicableSources` already takes a
 * shortlist and already filters to `kind: 'source'`, so handing it a set's
 * members asks exactly the set's sources and nothing else — a set that also
 * names five held tables does not make the report ask five more agencies.
 *
 * **Null and empty are different answers and both matter:** "there is no such
 * set" is a typo to report back, and "this set names nothing yet" is a
 * half-built set to report back. Neither may quietly become "run all forty".
 */
export async function workingSetMemberSlugs(slug: string): Promise<string[] | null> {
  // `actor: null` is "a reader with no reach into anybody's drafts": a place
  // report scoped by a name somebody typed asks the LIBRARY's sets, and an
  // unpublished set is not one of them yet.
  const set = await getWorkingSet(slug, { actor: null })
  return set ? set.datasets : null
}

// --- The lifecycle (DP-B1) -----------------------------------------------------

export type LifecycleError =
  | { error: 'not-found' }
  | { error: 'forbidden' }
  | { error: 'not-draft' }
  | { error: 'not-published' }
  | { error: 'not-archived' }
  | { error: 'no-purpose' }
  | { error: 'no-what-it-answers' }
  | { error: 'duplicate'; slug: string; title: string }
  | { error: 'expired' }

export type LifecycleResult = LifecycleError | { error?: undefined; set: WorkingSet }

/** Owner or admin. The rule for every lifecycle move except delete, which is
 *  the owner's alone. */
function mayManage(set: WorkingSet, actor: WorkingSetViewer): boolean {
  return actor.role === 'admin' || (set.savedById !== null && set.savedById === actor.id)
}

/**
 * Is some published set already exactly this one (DP-B1)?
 *
 * Datasets AND layers, compared as SETS rather than as lists: the same
 * eleven tables in a different order is the same set, and the thing the check
 * exists to stop is six copies of "Infrastructure access" accumulating
 * because six people each built one from the finder. Order-insensitive and
 * membership-only — a different purpose over identical members is still the
 * same data, which is why the refusal names the match and `force` exists.
 */
function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const left = [...a].sort()
  const right = [...b].sort()
  return left.every((slug, i) => slug === right[i])
}

async function publishedTwin(slug: string, doc: WorkingSetDoc): Promise<{ slug: string; title: string } | null> {
  for (const other of await listWorkingSets()) {
    if (other.slug === slug) continue
    if (sameMembers(other.datasets, doc.datasets) && sameMembers(other.layers, doc.layers)) {
      return { slug: other.slug, title: other.title }
    }
  }
  return null
}

/**
 * Publish a draft (DP-B1).
 *
 * Two things are required that a save never asks for — what the set is FOR
 * and what it ANSWERS — because that is the difference between somebody's
 * working copy and something the team is told to use. Both are refused by
 * name rather than by a code, at the moment the person can still type them.
 *
 * The duplicate check is a 409 naming the match, not a block: identical
 * members usually means somebody rebuilt a set that already exists, and
 * occasionally means they meant to. `force: true` is the second answer.
 */
export async function publishWorkingSet(
  slug: string,
  input: { purpose?: string; whatItAnswers?: string; force?: boolean; actor: WorkingSetViewer },
): Promise<LifecycleResult> {
  const set = await getWorkingSet(slug, { actor: input.actor })
  if (!set) return { error: 'not-found' }
  if (set.status !== 'draft') return { error: 'not-draft' }
  if (!mayManage(set, input.actor)) return { error: 'forbidden' }

  const purpose = (input.purpose ?? set.purpose ?? '').trim().slice(0, WORKING_SET_PURPOSE_MAX)
  const whatItAnswers = (input.whatItAnswers ?? set.whatItAnswers ?? '').trim().slice(0, WORKING_SET_PURPOSE_MAX)
  if (!purpose) return { error: 'no-purpose' }
  if (!whatItAnswers) return { error: 'no-what-it-answers' }

  const doc: WorkingSetDoc = { ...set, purpose, whatItAnswers, status: 'published' }
  // The share key goes with publication: a published set needs no secret, and
  // a link handed out while it was a draft must not keep working as one.
  delete doc.shareKey
  delete doc.deletedAt

  if (!input.force) {
    const twin = await publishedTwin(slug, doc)
    if (twin) return { error: 'duplicate', ...twin }
  }

  // Files first, then the row — the library's one write order, so the row a
  // reindex rebuilds from the bucket is the row written here.
  await moveDirectory(draftPrefix(set.savedById!, slug), workingSetPrefix(slug))
  await writeWorkingSet(slug, doc)
  return { set: { ...doc, slug } }
}

/**
 * Take a published set back to a draft (DP-B1).
 *
 * The files move back under the owner, the catalog row goes, and a NEW share
 * key is minted — the old one was dropped at publication and reusing it would
 * resurrect a link somebody was handed months ago.
 */
export async function unpublishWorkingSet(slug: string, actor: WorkingSetViewer): Promise<LifecycleResult> {
  const set = await getWorkingSet(slug, { actor })
  if (!set) return { error: 'not-found' }
  if (set.status === 'draft') return { error: 'not-published' }
  if (!mayManage(set, actor)) return { error: 'forbidden' }
  const ownerId = set.savedById ?? actor.id
  if (ownerId === null) return { error: 'forbidden' }

  const doc: WorkingSetDoc = { ...set, status: 'draft', savedById: ownerId, shareKey: mintShareKey() }
  await moveDirectory(workingSetPrefix(slug), draftPrefix(ownerId, slug))
  await libraryQuery(`DELETE FROM library_catalog WHERE slug = $1`, [slug])
  await writeWorkingSet(slug, doc)
  return { set: { ...doc, slug } }
}

/**
 * Archive and restore (DP-B1) — a flip of `status` in place.
 *
 * No move: an archived set keeps its address, its catalog row and every link
 * to it. The catalog's archived filter is what takes it out of lists, which
 * is the same mechanism a superseded dataset has used since P5-35 — and the
 * reason `workingSetManifest` had to stop writing `status: 'published'`
 * literally, which it did until this ticket.
 */
export async function archiveWorkingSet(slug: string, actor: WorkingSetViewer): Promise<LifecycleResult> {
  const set = await getWorkingSet(slug, { actor })
  if (!set) return { error: 'not-found' }
  if (set.status === 'draft') return { error: 'not-published' }
  if (!mayManage(set, actor)) return { error: 'forbidden' }
  // Already archived is the answer, not an error — pressing Archive twice is
  // the same request twice. Checked AFTER the permission, so it is not a way
  // to find out what somebody else's set is doing.
  if (set.status === 'archived') return { set }
  const doc: WorkingSetDoc = { ...set, status: 'archived' }
  await writeWorkingSet(slug, doc)
  return { set: { ...doc, slug } }
}

export async function restoreWorkingSet(slug: string, actor: WorkingSetViewer): Promise<LifecycleResult> {
  const set = await getWorkingSet(slug, { actor })
  if (!set) return { error: 'not-found' }
  if (set.status !== 'archived') return { error: 'not-archived' }
  if (!mayManage(set, actor)) return { error: 'forbidden' }
  const doc: WorkingSetDoc = { ...set, status: 'published' }
  await writeWorkingSet(slug, doc)
  return { set: { ...doc, slug } }
}

/**
 * Delete a DRAFT (DP-B1). A published set is never deleted — archive it.
 *
 * The owner's own, and only the owner's: an admin can unpublish or archive
 * somebody's set, because those are decisions about the team's library, and
 * cannot throw away their unfinished work.
 *
 * Nothing is actually destroyed for a day. The document moves to the owner's
 * `.trash/`, stamped with the moment, and `undeleteDraft` moves it back — so
 * the one destructive act on this object is a misclick somebody can take
 * back, which is DP-A2's rule applied to the set itself.
 */
export async function deleteDraft(slug: string, actor: WorkingSetViewer): Promise<LifecycleResult> {
  const set = await getWorkingSet(slug, { actor })
  if (!set) return { error: 'not-found' }
  if (set.status !== 'draft') return { error: 'not-draft' }
  if (set.savedById === null || set.savedById !== actor.id) return { error: 'forbidden' }

  const doc: WorkingSetDoc = { ...set, deletedAt: new Date().toISOString() }
  const trash = draftTrashPrefix(set.savedById, slug)
  await moveDirectory(draftPrefix(set.savedById, slug), trash)
  await putFile(`${trash}meta.json`, JSON.stringify(workingSetManifest(doc), null, 2), 'application/json')
  return { set: { ...doc, slug } }
}

/** Put a deleted draft back, inside its window (DP-B1). */
export async function undeleteDraft(slug: string, actor: WorkingSetViewer): Promise<LifecycleResult> {
  if (actor.id === null) return { error: 'forbidden' }
  const trash = draftTrashPrefix(actor.id, slug)
  let body: Buffer
  try {
    body = await getFile(`${trash}meta.json`, { fresh: true })
  } catch {
    return { error: 'not-found' }
  }
  let doc: WorkingSetDoc
  try {
    doc = readWorkingSet(JSON.parse(body.toString('utf8')) as Record<string, unknown>, slug)
  } catch {
    return { error: 'not-found' }
  }
  const deletedAt = doc.deletedAt ? Date.parse(doc.deletedAt) : NaN
  if (Number.isFinite(deletedAt) && Date.now() - deletedAt > DRAFT_TRASH_DAYS * 86_400_000) {
    return { error: 'expired' }
  }
  // A slug reused while the draft sat in the trash wins: the live thing is the
  // one people are using, and silently overwriting it would be worse than
  // refusing the undo.
  if (await slugTaken(slug)) return { error: 'duplicate', slug, title: doc.title }

  const restored: WorkingSetDoc = { ...doc, status: 'draft', savedById: actor.id }
  delete restored.deletedAt
  await moveDirectory(trash, draftPrefix(actor.id, slug))
  await writeWorkingSet(slug, restored)
  return { set: { ...restored, slug } }
}

/**
 * The entries a set names, in the set's own order, with the slugs that no
 * longer resolve named separately.
 *
 * A member can go missing — an entry archived, a slug renamed — and the honest
 * reading of that is "this set names something the library no longer has",
 * never a silently shorter set. P6-23's rule: a count must not disagree with
 * the list it opens.
 */
export async function workingSetMembers(
  set: Pick<WorkingSet, 'datasets'>,
): Promise<{ entries: CatalogEntryRow[]; missing: string[] }> {
  const entries: CatalogEntryRow[] = []
  const missing: string[] = []
  for (const slug of set.datasets) {
    const entry = await getCatalogEntry(slug)
    if (entry && (MEMBER_KINDS as readonly string[]).includes(entry.kind)) entries.push(entry)
    else missing.push(slug)
  }
  return { entries, missing }
}

/** Is the bucket there? A set is a bucket document first, so every writer has
 *  to be able to say no. */
export function workingSetsAvailable(): boolean {
  return isBucketEnabled()
}
