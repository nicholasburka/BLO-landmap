/**
 * One person's own settings, and their scratch map (DP-B4, DP-B5).
 *
 * Two documents, both PER PROFILE and both overwritten in place:
 *
 *  - **prefs** (`profile/<userId>/prefs.json`) — the small bag of choices
 *    that belong to a reader rather than to a URL. Today that is
 *    `currentSet`: which working set "Add to set" adds to. It is a
 *    preference and not URL state because the answer has to survive the hop
 *    from the finder to a dataset page to the map, and because two people
 *    looking at the same link are not working in the same set.
 *  - **scratch** (`profile/<userId>/scratch/<surface>.json`) — ONE rolling
 *    map per surface (`map` for the public map, `pane` for a library pane),
 *    so a reader who turned on three layers and came back tomorrow finds
 *    them. One document per surface, overwritten, is the whole of the
 *    storage story: nothing accumulates, so nothing has to be combed or
 *    expired (Nick, 2026-12-11 — the same decision that let drafts live
 *    forever).
 *
 * **Nothing here auto-creates anything.** A scratch is written when a
 * logged-in reader changes a map and read back when they return to that
 * surface with no map state in the URL. It is not a draft, it has no name,
 * it is in no list, and turning it into a draft is a press somebody makes.
 *
 * ## Why the bucket, and why under `profile/`
 *
 * The same reason a draft working set is a bucket document (DP-B1): it is
 * one person's unfinished work and it is not part of the library. The
 * `profile/` prefix matches no entry kind in `FILE_BACKED_KINDS`, so the
 * reindex walks past it exactly as it walks past `drafts/` — a profile
 * document has no catalog row, so there is nothing for a search, a facet or
 * a list to have to exclude. `profilePrefs.test.ts` pins that.
 *
 * ## Why the scratch state is a FRAMING
 *
 * `parseFraming` (services/mapState) already validates the shape a map
 * saves: scored layers with their weights and directions, the filters, the
 * limit, the region axis, the drawn overlays, the viewport and the record
 * the view started on. A working set's framing is that shape, and "Save as
 * draft" turns a scratch into a draft — so storing the scratch in the same
 * shape makes that conversion a pass-through and keeps ONE validator for
 * the one thing a map can say about itself. A second parser over a slightly
 * different spelling of the same state is the drift this avoids.
 */

import { putFile, getFile, deleteFile, isBucketEnabled } from './libraryBucket.js'
import { parseFraming } from './mapState.js'

/** Where a profile's own documents live. Matches no catalog kind. */
export const PROFILE_PREFIX = 'library/profile/'

/** The surfaces that keep a scratch (DP-B4): the public map, and a library
 *  pane. Two, because they are two different maps a reader works in — a
 *  pane's map is about the page it sits beside, and the front page's is
 *  about the country. */
export const SCRATCH_SURFACES = ['map', 'pane'] as const
export type ScratchSurface = (typeof SCRATCH_SURFACES)[number]

export function isScratchSurface(value: unknown): value is ScratchSurface {
  return typeof value === 'string' && (SCRATCH_SURFACES as readonly string[]).includes(value)
}

/**
 * How big one stored profile document may be.
 *
 * A framing with the 20 layers `VIEW_LAYERS_MAX` allows, a filter each and a
 * viewport is about 2 kB. 32 kB is room for every real one and a refusal for
 * anything that is not a map state — the cap exists so an auto-saving write
 * path cannot be turned into storage by a hand-built request.
 */
export const PROFILE_DOC_MAX_BYTES = 32 * 1024

/** A set slug, the same shape `routes/workingSets` accepts. */
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/

/**
 * Is this the shape of a working set's slug?
 *
 * Exported because the ROUTE has to ask before it looks a set up: a
 * malformed value is a 400 about the shape, and a well-formed one that
 * nobody has is a 404 about the set — two different answers, and they are
 * only distinguishable if the shape is checked first. It also keeps anything
 * with a `/` or a `..` in it out of a store lookup, which is the belt to
 * `isSafeKey`'s braces.
 */
export function isSetSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG_RE.test(value)
}

/** The settings a profile holds. One field today; the point of the shape is
 *  that the next one is a field rather than a second route. */
export interface ProfilePrefs {
  /** The set "Add to set" adds to, or null for "not working in a set". */
  currentSet: string | null
}

export const NO_PREFS: ProfilePrefs = { currentSet: null }

/** One surface's scratch, as it is stored and read back. */
export interface ScratchDoc {
  surface: ScratchSurface
  /** A map state in `SetFraming`'s shape — see the module docblock. */
  state: Record<string, unknown>
  updatedAt: string
}

function prefsKey(userId: number): string {
  return `${PROFILE_PREFIX}${userId}/prefs.json`
}

function scratchKey(userId: number, surface: ScratchSurface): string {
  return `${PROFILE_PREFIX}${userId}/scratch/${surface}.json`
}

/** True when the profile documents can be read or written at all. */
export function profilePrefsAvailable(): boolean {
  return isBucketEnabled()
}

/**
 * A JSON object from the bucket, or null when there is none.
 *
 * A missing object and an unreadable one are the same answer on purpose: a
 * preference nobody has set and a preference whose file somebody broke both
 * mean "this reader has no preference", and neither is worth failing a page
 * load over. Nothing here is the source of truth for anything.
 */
async function readDoc(key: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse((await getFile(key, { fresh: true })).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

/** Read one profile's prefs. Never throws: an absent document is `NO_PREFS`. */
export async function readProfilePrefs(userId: number): Promise<ProfilePrefs> {
  const doc = await readDoc(prefsKey(userId))
  if (!doc) return { ...NO_PREFS }
  const currentSet = doc.currentSet
  return {
    currentSet: typeof currentSet === 'string' && SLUG_RE.test(currentSet) ? currentSet : null,
  }
}

export type PrefsPatch = { currentSet?: string | null }

export type PrefsResult = { error: string } | { prefs: ProfilePrefs }

/**
 * Change the fields the patch names, leave the rest — the same read-modify
 * -write `PUT /api/working-sets/:slug` does, and for the same reason: a
 * client that only knows about `currentSet` must not erase a field a later
 * one added by sending its whole idea of the document.
 */
export async function writeProfilePrefs(userId: number, patch: PrefsPatch): Promise<PrefsResult> {
  const next = await readProfilePrefs(userId)
  if (patch.currentSet !== undefined) {
    if (patch.currentSet === null) {
      next.currentSet = null
    } else if (typeof patch.currentSet === 'string' && SLUG_RE.test(patch.currentSet)) {
      next.currentSet = patch.currentSet
    } else {
      return { error: 'currentSet is a working set’s slug, or null.' }
    }
  }
  const json = JSON.stringify(next, null, 2)
  if (Buffer.byteLength(json) > PROFILE_DOC_MAX_BYTES) {
    return { error: `Your settings are at most ${PROFILE_DOC_MAX_BYTES} bytes.` }
  }
  await putFile(prefsKey(userId), json, 'application/json')
  return { prefs: next }
}

/** One surface's scratch, or null when this reader has none there. */
export async function readScratch(userId: number, surface: ScratchSurface): Promise<ScratchDoc | null> {
  const doc = await readDoc(scratchKey(userId, surface))
  if (!doc) return null
  const state = doc.state
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null
  return {
    surface,
    state: state as Record<string, unknown>,
    updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : '',
  }
}

export type ScratchResult = { error: string } | { scratch: ScratchDoc }

/**
 * Overwrite one surface's scratch IN PLACE.
 *
 * The size check comes before the validator so a megabyte of nonsense is
 * refused without a catalog read, and the validator comes before the write
 * so a stored scratch is always a map state something can actually draw.
 */
export async function writeScratch(
  userId: number,
  surface: ScratchSurface,
  raw: unknown,
): Promise<ScratchResult> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'A scratch is a map state — {layers, filters, viewport}.' }
  }
  if (Buffer.byteLength(JSON.stringify(raw)) > PROFILE_DOC_MAX_BYTES) {
    return { error: `A scratch map is at most ${PROFILE_DOC_MAX_BYTES} bytes.` }
  }
  const parsed = await parseFraming(raw as Record<string, unknown>)
  if ('error' in parsed) return { error: parsed.error }
  const scratch: ScratchDoc = {
    surface,
    state: parsed.state,
    updatedAt: new Date().toISOString(),
  }
  await putFile(scratchKey(userId, surface), JSON.stringify(scratch, null, 2), 'application/json')
  return { scratch }
}

/** Forget one surface's scratch — what "Save as draft" does once the draft
 *  exists, and what Clear does. A scratch that is already gone is not an
 *  error: the answer the caller wanted is true either way. */
export async function clearScratch(userId: number, surface: ScratchSurface): Promise<void> {
  await deleteFile(scratchKey(userId, surface)).catch(() => {})
}
