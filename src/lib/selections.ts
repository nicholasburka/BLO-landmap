/**
 * Selections (PP-A1) — client half: the places a set holds, and the places
 * the reader is collecting right now.
 *
 * A **selection** is a named, ordered list of counties on a working set. The
 * first half of this file is its API client. The second is the one store that
 * every "Mark" control writes to, and it has two homes:
 *
 *  - **a set** — the reader's current one (`useCurrentSet`, DP-B5). Places go
 *    to its default selection, `places`, on the server.
 *  - **the scratch** — `compare.ts`'s device-local shortlist, when there is no
 *    current set or nobody is logged in.
 *
 * A caller never asks which: `addPlace`, `removePlace`, `isPlaced` and
 * `places` answer for whichever it is. A set's OWN page is the exception: its
 * controls write to the set on screen, which it says by providing `PLACE_HOME`.
 *
 * To a reader these are the set's **marked places**, and adding one is
 * **marking** it. `places` and `selection` are this code's words for them.
 *
 * **This module ships in the public map's bundle** (the county modal, rail and
 * table import it), so it reaches the library's code by DYNAMIC import only,
 * and only once somebody is logged in. Keep `@/lib/workingSets` and
 * `@/composables/useCurrentSet` out of its static imports.
 */

import { computed, effectScope, ref, shallowRef, watch, type InjectionKey } from 'vue'
import { registerLogoutHook, useAuth } from '@/composables/useAuth'
import { internalFetch } from '@/lib/apiBase'
import {
  MAX_COMPARE_COUNTIES,
  addToShortlist,
  isGeoId,
  reloadShortlist,
  removeFromShortlist,
  setShortlist,
  shortlist,
} from '@/lib/compare'
import { friendlyError } from '@/lib/errors'

// --- The shape, mirroring server/src/services/workingSetMeta.ts --------------

export interface Selection {
  id: string
  name: string
  /** 5-digit county GEOIDs, in rank order, each once. */
  places: string[]
  /** Does it follow its rule? Always false until Phase B. */
  live: boolean
  /** When it last changed. */
  savedAt: string
  /** Phase B's: the map state the places came from. */
  rule?: Record<string, unknown>
}

/** The server's caps, for a control that wants to say so before asking. */
export const SELECTIONS_MAX = 20
export const SELECTION_PLACES_MAX = 1000
export const SELECTION_NAME_MAX = 80
/** The selection the store writes to, which the server makes on first use. */
export const DEFAULT_SELECTION_ID = 'places'
export const DEFAULT_SELECTION_NAME = 'Marked places'
/** What the server called it before 2026-12-26. Nobody typed it. */
const OLD_DEFAULT_NAME = 'Places'

/** The name to show: a reader's own, or the default. */
export function selectionName(selection: { name: string } | null | undefined): string {
  return !selection || selection.name === OLD_DEFAULT_NAME ? DEFAULT_SELECTION_NAME : selection.name
}

/** One of a fetched set's selections, or null: the default one unless named. */
export function selectionOf(
  set: { selections?: Selection[] } | null | undefined,
  id: string = DEFAULT_SELECTION_ID,
): Selection | null {
  return set?.selections?.find(s => s.id === id) ?? null
}

// --- The API ------------------------------------------------------------------

export interface SelectionChange {
  /** Appended in this order; one already there stays where it is. */
  add?: string[]
  remove?: string[]
  /** These first, in this order; places it does not name follow, unlost. */
  order?: string[]
}

/** One change, as the server applies it: remove, then add, then reorder, and
 *  an order never drops a place it does not name. */
export function applyChange(places: readonly string[], change: SelectionChange): string[] {
  const kept = new Set(places.filter(p => !change.remove?.includes(p)))
  for (const place of change.add ?? []) kept.add(place)
  const first = (change.order ?? []).filter(p => kept.has(p))
  return [...new Set([...first, ...kept])]
}

async function selectionCall(
  slug: string,
  id: string,
  method: 'PUT' | 'PATCH' | 'DELETE',
  body: object | undefined,
  failed: string,
): Promise<{ selection?: Selection }> {
  const res = await internalFetch(
    `/api/working-sets/${encodeURIComponent(slug)}/selections/${encodeURIComponent(id)}`,
    {
      method,
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    },
  )
  const answer = await res.json().catch(() => null)
  if (!res.ok) {
    throw new Error(typeof answer?.error === 'string' && answer.error ? answer.error : `${failed} (${res.status})`)
  }
  return answer ?? {}
}

/** Create a selection, or replace the fields named: an omitted `places` or
 *  `name` keeps what it had. */
export async function saveSelection(
  slug: string,
  id: string,
  fields: { name?: string; places?: string[] },
): Promise<Selection> {
  const { selection } = await selectionCall(slug, id, 'PUT', fields, 'That selection could not be saved')
  if (!selection) throw new Error('That selection could not be saved.')
  noteWrite(slug, id, selection)
  return selection
}

/** Change a selection's places by difference, so that two tabs adding
 *  different counties both land. Makes the default selection if need be;
 *  any other has to exist. */
export async function patchSelection(slug: string, id: string, change: SelectionChange): Promise<Selection> {
  const { selection } = await selectionCall(slug, id, 'PATCH', change, 'Those places could not be saved')
  if (!selection) throw new Error('Those places could not be saved.')
  noteWrite(slug, id, selection)
  return selection
}

export async function deleteSelection(slug: string, id: string): Promise<void> {
  await selectionCall(slug, id, 'DELETE', undefined, 'That selection could not be removed')
  noteWrite(slug, id, null)
}

// --- The places being collected -----------------------------------------------

type CurrentSet = ReturnType<(typeof import('@/composables/useCurrentSet'))['useCurrentSet']>

/** Null until somebody logged in has asked: loading it is loading the library. */
const currentSet = shallowRef<CurrentSet | null>(null)
let currentSetLoad: Promise<void> | null = null

/** The current set's default selection as the server last gave it. */
const saved = shallowRef<{ slug: string; places: string[] } | null>(null)
/** The set whose places have been asked for and answered, even if with a
 *  failure — so a set that cannot be read is not asked for on a loop. */
const askedFor = ref<string | null>(null)
/** Changes sent or waiting to be. `places` is `saved` with these applied, so
 *  rolling one back is forgetting it, and cannot undo its neighbours. */
const pending = shallowRef<(SelectionChange & { slug: string })[]>([])
/** Bumped by every write, so a read that started before one is not believed. */
let writes = 0
/** Bumped at logout: anything still queued belonged to whoever left. */
let session = 0

/** The set that places go to, or null when they go to the shortlist. Every
 *  set in this list may be edited by this reader — the server lists the
 *  team's published sets and their own drafts, and refuses neither. */
export const placesSet = computed<{ slug: string; name: string; draft: boolean } | null>(() => {
  if (!useAuth().internalUser.value) return null
  const row = currentSet.value?.current.value
  return row && row.status !== 'archived' ? { slug: row.slug, name: row.name, draft: row.status === 'draft' } : null
})

/** The places being collected, in order. */
export const places = computed<string[]>(() => {
  const set = placesSet.value
  if (!set) return shortlist.value
  return pending.value
    .filter(change => change.slug === set.slug)
    .reduce(applyChange, saved.value?.slug === set.slug ? saved.value.places : [])
})

/** For a badge. */
export const placesCount = computed(() => places.value.length)

// A county table asks once per row, so this is a lookup and not a scan.
const placed = computed(() => new Set(places.value))

export function isPlaced(geoId: string): boolean {
  return placed.value.has(geoId)
}

/** Is it known where places go, and which are there? Until then `places` may
 *  still change on its own. `addPlace` waits for itself, so this is for not
 *  drawing a wrong label, never for disabling a control. */
export const placesReady = computed(() => {
  const { internalUser, internalAuthSettled } = useAuth()
  if (!internalUser.value) return internalAuthSettled.value
  if (!currentSet.value) return false
  return !placesSet.value || askedFor.value === placesSet.value.slug
})

const SHORTLIST_FULL = `The shortlist holds ${MAX_COMPARE_COUNTIES} counties. Remove one to add another.`

/** The last add or remove that failed, as a sentence. Cleared by the next. */
export const placesError = ref<string | null>(null)

/** Every successful write lands here, whoever made it, so a set page that
 *  reorders its own places and the map's badge cannot disagree. */
function noteWrite(slug: string, id: string, selection: Selection | null): void {
  if (id !== DEFAULT_SELECTION_ID) return
  writes++
  if (placesSet.value?.slug !== slug) return
  saved.value = { slug, places: selection?.places ?? [] }
  askedFor.value = slug
}

/** One request at a time: a quick add and remove of the same county must
 *  arrive in the order they were pressed. */
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const turn = queue.then(run)
  queue = turn.catch(() => {})
  return turn
}

/** Find out where places go. Costs a logged-out reader no request and no code. */
async function findTarget(): Promise<void> {
  const { internalUser, internalAuthReady } = useAuth()
  await internalAuthReady
  followChanges()
  if (!internalUser.value || currentSet.value) return
  if (!currentSetLoad) {
    const mine = session
    const load = (async () => {
      const { useCurrentSet } = await import('@/composables/useCurrentSet')
      const set = useCurrentSet()
      // `ready` alone also means "asked while logged out", which knows nothing.
      const known = set.ready.value && (set.currentSlug.value !== null || set.sets.value.length > 0)
      if (!known) await set.load()
      if (mine === session) currentSet.value = set
    })()
    currentSetLoad = load
    // A failed chunk or request is asked for again by the next caller.
    load.catch(() => {
      if (currentSetLoad === load) currentSetLoad = null
    })
  }
  await currentSetLoad
}

/** Read the current set's places, once per change of set. */
async function readPlaces(): Promise<void> {
  const slug = placesSet.value?.slug
  if (!slug || askedFor.value === slug) return
  const mine = session
  await inTurn(async () => {
    if (mine !== session || askedFor.value === slug || placesSet.value?.slug !== slug) return
    const before = writes
    const { fetchWorkingSet } = await import('@/lib/workingSets')
    const set = await fetchWorkingSet(slug).catch(() => undefined)
    if (mine !== session || placesSet.value?.slug !== slug) return
    if (set !== undefined && before === writes) {
      saved.value = { slug, places: selectionOf(set)?.places ?? [] }
    }
    askedFor.value = slug
  })
}

/** Follow a login and a change of current set. Detached, because the first
 *  caller is usually a component and this has to outlive it. */
let following = false
function followChanges(): void {
  if (following) return
  following = true
  effectScope(true).run(() => {
    watch(
      [() => useAuth().internalUser.value?.username, () => placesSet.value?.slug],
      () => void loadPlaces(),
    )
  })
}

/**
 * Load what is being collected. Call it on mount wherever `places`,
 * `isPlaced` or `placesCount` is drawn: it is idempotent,
 * shared, never rejects, and does nothing at all for a logged-out reader.
 * After the first call the store follows logins and changes of set itself.
 */
export async function loadPlaces(): Promise<void> {
  try {
    await findTarget()
    await readPlaces()
  } catch {
    // Not a failed page: the next caller asks again, and an add that cannot
    // find its target says so itself.
  }
}

async function send(slug: string, change: SelectionChange): Promise<void> {
  const mine = session
  const mark = { slug, ...change }
  pending.value = [...pending.value, mark]
  try {
    await inTurn(() => {
      if (mine !== session) throw new Error('You were logged out before that could be saved.')
      return patchSelection(slug, DEFAULT_SELECTION_ID, change)
    })
  } finally {
    pending.value = pending.value.filter(p => p !== mark)
  }
}

export interface PlaceResult {
  ok: boolean
  /** Why not, as a sentence. The same one `placesError` holds. */
  error?: string
}

async function changePlace(geoId: string, field: 'add' | 'remove', name = ''): Promise<PlaceResult> {
  const refuse = (error: string): PlaceResult => {
    placesError.value = error
    return { ok: false, error }
  }
  placesError.value = null
  if (!isGeoId(geoId)) return refuse('That is not a county.')

  const { internalUser, internalAuthSettled } = useAuth()
  const known = internalUser.value ? currentSet.value !== null : internalAuthSettled.value
  // Waited for only when it has to be, so a control already on screen
  // changes on the press and not a tick after it.
  if (!known) {
    try {
      await findTarget()
    } catch (err) {
      return refuse(friendlyError(err, 'Your current set could not be loaded, so nothing was changed.'))
    }
  }

  const set = placesSet.value
  if (!set) {
    const before = shortlist.value
    if (field === 'remove') {
      removeFromShortlist(geoId)
      if (before.includes(geoId)) noteRemoval(null, geoId, name, before)
    } else if (!addToShortlist(geoId)) return refuse(SHORTLIST_FULL)
    else forgetRemoval(null, geoId)
    return { ok: true }
  }

  if (saved.value?.slug === set.slug && isPlaced(geoId) === (field === 'add')) return { ok: true }
  const before = places.value
  try {
    await send(set.slug, { [field]: [geoId] })
    if (field === 'remove') noteRemoval(set.slug, geoId, name, before)
    else forgetRemoval(set.slug, geoId)
    return { ok: true }
  } catch (err) {
    return refuse(
      friendlyError(
        err,
        field === 'add' ? `That could not be marked in ${set.name}.` : `That could not be unmarked in ${set.name}.`,
      ),
    )
  }
}

/** Collect a county. Shown at once, and taken back if the server refuses —
 *  never rejects, the result and `placesError` say why. */
export function addPlace(geoId: string): Promise<PlaceResult> {
  return changePlace(geoId, 'add')
}

/** Take one out. `name` is what its Undo calls it. */
export function removePlace(geoId: string, name = ''): Promise<PlaceResult> {
  return changePlace(geoId, 'remove', name)
}

// --- Undo -----------------------------------------------------------------------
//
// No control asks before removing a place, because every one of them can be
// taken back for a minute. One list for all of them, so that a county unmarked
// on a set's page can still be put back from the map.

/** As long as the Datasets tab's Undo stands (DP-A2). */
export const UNDO_MS = 60_000

export interface Removal {
  /** The set it was taken out of, or null for the shortlist. */
  slug: string | null
  geoId: string
  /** What the reader was calling it. */
  name: string
  /** The places as they were, which is where it goes back to. */
  before: string[]
}

/** Oldest first. */
const removals = shallowRef<Removal[]>([])
const removalTimers = new Map<Removal, ReturnType<typeof setTimeout>>()

function dropRemovals(gone: (removal: Removal) => boolean): void {
  for (const removal of removals.value.filter(gone)) {
    clearTimeout(removalTimers.get(removal))
    removalTimers.delete(removal)
  }
  removals.value = removals.value.filter(r => !gone(r))
}

export function forgetRemoval(slug: string | null, geoId: string): void {
  dropRemovals(r => r.slug === slug && r.geoId === geoId)
}

export function noteRemoval(slug: string | null, geoId: string, name: string, before: readonly string[]): void {
  forgetRemoval(slug, geoId)
  const removal: Removal = { slug, geoId, name: name || geoId, before: [...before] }
  removals.value = [...removals.value, removal]
  removalTimers.set(removal, setTimeout(() => dropRemovals(r => r === removal), UNDO_MS))
}

/** The one to offer an Undo for: this county's, or the set's latest. */
export function removalFrom(slug: string | null, geoId?: string): Removal | null {
  return removals.value.filter(r => r.slug === slug && (geoId === undefined || r.geoId === geoId)).at(-1) ?? null
}

/** The order that puts one back between the neighbours it had, wherever
 *  they have been moved to since. */
export function putBack(places: readonly string[], { geoId, before }: Removal): string[] {
  const rest = places.filter(p => p !== geoId)
  const was = before.indexOf(geoId)
  const above = before.slice(0, was).reverse().find(p => rest.includes(p))
  const below = before.slice(was + 1).find(p => rest.includes(p))
  const at = above ? rest.indexOf(above) + 1 : below ? rest.indexOf(below) : rest.length
  return [...rest.slice(0, at), geoId, ...rest.slice(at)]
}

/** Put a county `removePlace` took out back where it was. */
export async function undoRemovePlace(geoId: string): Promise<PlaceResult> {
  const set = placesSet.value
  const removal = removalFrom(set?.slug ?? null, geoId)
  if (!removal) return { ok: true }
  const order = putBack(places.value, removal)
  if (!set) {
    if (order.length > MAX_COMPARE_COUNTIES) return { ok: false, error: SHORTLIST_FULL }
    setShortlist(order)
  } else {
    try {
      await send(set.slug, { add: [geoId], order })
    } catch (err) {
      return { ok: false, error: friendlyError(err, `That could not be marked in ${set.name}.`) }
    }
  }
  forgetRemoval(removal.slug, geoId)
  return { ok: true }
}

// --- A set's own page -------------------------------------------------------------

/**
 * What a county control inside a set's own page writes to: that set, whichever
 * one the reader is working in. The page provides it, and says what happened
 * itself, so a control that finds one draws neither Undo nor error.
 */
export interface PlaceHome {
  /** Read inside a render, so a getter over a ref. */
  readonly canEdit: boolean
  has: (geoId: string) => boolean
  mark: (geoId: string) => Promise<unknown>
  unmark: (geoId: string, name: string) => Promise<unknown>
}
export const PLACE_HOME: InjectionKey<PlaceHome> = Symbol('place-home')

// --- The shortlist, once there is a set -------------------------------------------

export interface AdoptResult {
  /** How many places were handed to the set. 0 when there was nothing to do. */
  moved: number
  setName?: string
  /** Set when the move failed. The shortlist is untouched. */
  error?: string
}

let adopting: Promise<AdoptResult> | null = null

/**
 * Move the shortlist into the current set, if there are both (PP-A3). Whether
 * to ask first is `scratchToMove`'s business, not this one's.
 *
 * Safe on every page load: with no set or no shortlist it does nothing, two
 * callers share one move, and the shortlist is emptied only after the set has
 * the places — and only of those, in case another tab added one meanwhile.
 */
export function adoptScratch(): Promise<AdoptResult> {
  adopting ??= adopt().finally(() => {
    adopting = null
  })
  return adopting
}

async function adopt(): Promise<AdoptResult> {
  if (shortlist.value.length === 0) return { moved: 0 }
  try {
    await findTarget()
  } catch {
    return { moved: 0 }
  }
  const set = placesSet.value
  const moving = [...shortlist.value]
  if (!set || moving.length === 0) return { moved: 0 }
  try {
    await send(set.slug, { add: moving })
  } catch (err) {
    return { moved: 0, setName: set.name, error: friendlyError(err, `Your shortlist could not be moved to ${set.name}.`) }
  }
  const inMemory = shortlist.value
  reloadShortlist()
  // Nothing stored may only mean nothing CAN be stored (private mode), where
  // the list in memory is the list.
  if (shortlist.value.length === 0) shortlist.value = inMemory
  for (const geoId of moving) removeFromShortlist(geoId)
  return { moved: moving.length, setName: set.name }
}

/** The shortlist a reader chose to keep out of a published set, as its ids.
 *  Under the prefix a logout wipes, like the list itself. */
const KEPT_KEY = 'blo:shortlist-kept'

function readKept(): string {
  try {
    return localStorage.getItem(KEPT_KEY) ?? ''
  } catch {
    return ''
  }
}
const kept = ref(readKept())

/**
 * A shortlist that could move into the current set, and that the reader has to
 * be asked about: a published set is the team's, so what was private to this
 * browser does not go into it unasked. A draft needs no question.
 */
export const scratchToMove = computed<{ count: number; setName: string } | null>(() => {
  const set = placesSet.value
  if (!set || set.draft || shortlist.value.length === 0 || kept.value === shortlist.value.join()) return null
  return { count: shortlist.value.length, setName: set.name }
})

/** "Keep on this device": not asked again until the shortlist changes. */
export function keepScratch(): void {
  kept.value = shortlist.value.join()
  try {
    localStorage.setItem(KEPT_KEY, kept.value)
  } catch {
    // storage unavailable (private mode): the answer holds for this session
  }
}

function forget(): void {
  session++
  dropRemovals(() => true)
  kept.value = ''
  currentSet.value = null
  currentSetLoad = null
  saved.value = null
  askedFor.value = null
  pending.value = []
  placesError.value = null
}

// Which counties somebody is weighing is research, like the shortlist itself.
registerLogoutHook(forget)

/** Test seam: forget the session's loaded state. */
export const resetPlacesForTests = forget
