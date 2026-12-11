import { Router } from 'express'
import { requireInternalUser } from '../middleware/requireInternalUser.js'
import { isLibraryEnabled } from '../services/libraryDb.js'
import { isBucketEnabled } from '../services/libraryBucket.js'
import { getWorkingSet } from '../services/libraryWorkingSets.js'
import {
  SCRATCH_SURFACES,
  clearScratch,
  isScratchSurface,
  isSetSlug,
  readProfilePrefs,
  readScratch,
  writeProfilePrefs,
  writeScratch,
} from '../services/profilePrefs.js'

/**
 * A reader's own two documents (DP-B4, DP-B5).
 *
 * `GET/PUT /api/profile/prefs` — the choices that belong to a person rather
 * than to a URL. Today: `currentSet`, which set "Add to set" adds to.
 *
 * `GET/PUT/DELETE /api/profile/scratch/:surface` — ONE rolling map per
 * surface, overwritten in place. The store's own docblock
 * (`services/profilePrefs.ts`) carries the argument for both shapes; this
 * file is the edge.
 *
 * Everything here is **per user and only per user**. There is no admin path
 * to somebody else's prefs and no slug in any path that names a person: the
 * id comes off the session, so the only profile a request can reach is its
 * own. That is why the whole router sits behind one `requireInternalUser`
 * (which also carries the CSRF check on the mutating methods) and why
 * nothing in here takes a user id from the caller.
 */

const router = Router()
router.use('/api/profile', requireInternalUser)

/** The same 503 the library's own routes answer with when the store is not
 *  configured — a profile document lives in the bucket. */
function unavailable(res: any): boolean {
  if (isLibraryEnabled() && isBucketEnabled()) return false
  res.status(503).json({ error: 'library unavailable' })
  return true
}

/**
 * Whose profile this is.
 *
 * Null for a session with no account id behind it, which cannot happen
 * through `/api/login` — but a profile document is keyed by that id, so a
 * missing one is refused out loud rather than writing everybody's prefs to
 * `profile/null/`.
 */
function userIdOf(res: any): number | null {
  const id = res.locals.internalUser?.id
  return typeof id === 'number' ? id : null
}

function noAccount(res: any): void {
  res.status(400).json({ error: 'Your settings are saved under your account, and this request has none.' })
}

router.get('/api/profile/prefs', async (_req, res) => {
  if (unavailable(res)) return
  const userId = userIdOf(res)
  if (userId === null) return noAccount(res)
  try {
    res.json({ prefs: await readProfilePrefs(userId) })
  } catch (err: any) {
    console.error('[profile] read prefs failed:', err?.message || err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/**
 * Change a preference.
 *
 * A `currentSet` is checked against what this reader may actually READ —
 * published sets, their own drafts — through the same `getWorkingSet` scope
 * the set routes use. Two reasons it is not just a slug check: a pref
 * pointing at somebody else's draft would be a pointer to a thing the UI
 * can never load (so the bar would say "Working in …" about nothing), and
 * "is there a draft by this name" is not a question this route should
 * answer for a stranger. A set that is not readable reads as missing, the
 * same 404 `scopedSet` gives.
 */
router.put('/api/profile/prefs', async (req, res) => {
  if (unavailable(res)) return
  const userId = userIdOf(res)
  if (userId === null) return noAccount(res)
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    if (!('currentSet' in body)) {
      res.status(400).json({ error: 'Nothing to change — send currentSet.' })
      return
    }
    const raw = typeof body.currentSet === 'string' ? body.currentSet.trim() : body.currentSet
    let currentSet: string | null = null
    if (raw !== null) {
      // The SHAPE before the lookup: a malformed value is a 400 about the
      // shape and a well-formed one nobody has is a 404 about the set, and
      // the two are only distinguishable in this order.
      if (!isSetSlug(raw)) {
        res.status(400).json({ error: 'currentSet is a working set’s slug, or null.' })
        return
      }
      const set = await getWorkingSet(raw, {
        actor: { id: userId, role: res.locals.internalUser?.role },
      })
      if (!set) {
        res.status(409).json({ error: `There is no working set called “${raw}”.` })
        return
      }
      currentSet = raw
    }
    const result = await writeProfilePrefs(userId, { currentSet })
    if ('error' in result) {
      res.status(400).json({ error: result.error })
      return
    }
    res.json({ prefs: result.prefs })
  } catch (err: any) {
    console.error('[profile] write prefs failed:', err?.message || err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** `map` or `pane`, or a sentence naming the two. */
function surfaceOf(req: any, res: any): string | null {
  const raw = req.params.surface
  if (isScratchSurface(raw)) return raw
  res.status(400).json({ error: `A scratch surface is one of ${SCRATCH_SURFACES.join(', ')}.` })
  return null
}

/** This reader's scratch for one surface. `null` — not a 404 — when they
 *  have none: "you have never worked on this surface" is an answer, and the
 *  caller's next move is the same either way (draw nothing extra). */
router.get('/api/profile/scratch/:surface', async (req, res) => {
  if (unavailable(res)) return
  const userId = userIdOf(res)
  if (userId === null) return noAccount(res)
  const surface = surfaceOf(req, res)
  if (!surface) return
  try {
    res.json({ scratch: await readScratch(userId, surface as 'map' | 'pane') })
  } catch (err: any) {
    console.error('[profile] read scratch failed:', err?.message || err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/**
 * Overwrite this reader's scratch for one surface.
 *
 * `{ state: <map state> }` rather than the state at the top level, so the
 * document can grow a sibling field without a second route — and so a body
 * that is a bare array or a string is refused by the shape rather than by
 * the validator's first field check.
 */
router.put('/api/profile/scratch/:surface', async (req, res) => {
  if (unavailable(res)) return
  const userId = userIdOf(res)
  if (userId === null) return noAccount(res)
  const surface = surfaceOf(req, res)
  if (!surface) return
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const result = await writeScratch(userId, surface as 'map' | 'pane', body.state)
    if ('error' in result) {
      res.status(400).json({ error: result.error })
      return
    }
    res.json({ scratch: result.scratch })
  } catch (err: any) {
    console.error('[profile] write scratch failed:', err?.message || err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** Forget it — what "Save as draft" does once the draft exists. */
router.delete('/api/profile/scratch/:surface', async (req, res) => {
  if (unavailable(res)) return
  const userId = userIdOf(res)
  if (userId === null) return noAccount(res)
  const surface = surfaceOf(req, res)
  if (!surface) return
  try {
    await clearScratch(userId, surface as 'map' | 'pane')
    res.json({ cleared: surface })
  } catch (err: any) {
    console.error('[profile] clear scratch failed:', err?.message || err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
