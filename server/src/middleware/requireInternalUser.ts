import { timingSafeEqual } from 'node:crypto'
import type { Request, Response, NextFunction } from 'express'
import { isLibraryEnabled } from '../services/libraryDb.js'
import { SESSION_COOKIE, csrfHeaderMatches, getSessionUser } from '../services/internalSessions.js'

/**
 * Guards for internal (per-user) routes. Requires cookie-parser to be
 * mounted upstream (index.ts does this app-wide).
 *
 * Rejections are deliberately bare — a probing client learns nothing about
 * whether a session existed, expired, was revoked, or the user was disabled
 * (spec Example 3). CSRF failures return 403 so a logged-in client can tell
 * "re-fetch your CSRF token" apart from "you are logged out".
 */

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function deny(res: Response): void {
  res.status(401).json({ error: 'unauthorized' })
}

/** Attach the internal user when a valid session cookie is present, but
 *  never deny (P5-26): public routes such as chat/query use this to decide
 *  whether internal layers may appear in the prompt. */
export function attachInternalUser(req: Request, _res: Response, next: NextFunction): void {
  const token = (req as Request & { cookies?: Record<string, string> }).cookies?.[SESSION_COOKIE]
  if (!isLibraryEnabled() || typeof token !== 'string' || token.length === 0) {
    next()
    return
  }
  getSessionUser(token)
    .then(user => {
      if (user) _res.locals.internalUser = user
      next()
    })
    .catch(() => next())
}

/** Require a valid internal session. On success, res.locals.internalUser
 *  holds { id, username, role }. Mutating methods must also carry a
 *  matching X-CSRF-Token header. */
export function requireInternalUser(req: Request, res: Response, next: NextFunction): void {
  const token = (req as Request & { cookies?: Record<string, string> }).cookies?.[SESSION_COOKIE]
  if (!isLibraryEnabled() || typeof token !== 'string' || token.length === 0) {
    deny(res)
    return
  }
  getSessionUser(token)
    .then(user => {
      if (!user) {
        deny(res)
        return
      }
      if (MUTATING_METHODS.has(req.method) && !csrfHeaderMatches(token, req.headers['x-csrf-token'])) {
        res.status(403).json({ error: 'forbidden' })
        return
      }
      res.locals.internalUser = user
      next()
    })
    .catch(next)
}

/** What `res.locals.reindexActor` is set to, and what the audit log records,
 *  when a caller arrives with the shared machine token instead of a session. */
export const REINDEX_TOKEN_ACTOR = 'reindex-token'

/** `Authorization: Bearer <t>` → t. Null for an absent header or any other
 *  scheme, so Basic credentials never reach the compare below. */
function bearerToken(header: string | undefined): string | null {
  if (typeof header !== 'string') return null
  const match = /^Bearer +(.+)$/.exec(header.trim())
  return match ? match[1] : null
}

/** Constant-time compare. Unequal lengths are a mismatch rather than a throw:
 *  timingSafeEqual refuses buffers of different sizes, and a probe must not
 *  be able to find the secret's length by watching which calls error. */
function tokenMatches(presented: string, configured: string): boolean {
  const a = Buffer.from(presented, 'utf8')
  const b = Buffer.from(configured, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * The reindex routes' guard (RI-1): one shared secret for machines, or an
 * internal session like every other /api/library route.
 *
 * The token is for callers with no browser and no cookie — the push CLI now,
 * CI later — so CSRF does not apply to that path: there is no ambient
 * credential a third-party page could ride. Unset or empty
 * LIBRARY_REINDEX_TOKEN disables the path entirely rather than opening it.
 *
 * A Bearer header that does not match falls through to the session guard and
 * so ends as the same bare 401 an anonymous request gets. That is deliberate:
 * the answer must not tell a probing client that a token path exists at all.
 */
export function requireInternalUserOrReindexToken(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const presented = bearerToken(req.headers.authorization)
  const configured = process.env.LIBRARY_REINDEX_TOKEN
  if (
    presented !== null &&
    typeof configured === 'string' &&
    configured.length > 0 &&
    tokenMatches(presented, configured)
  ) {
    res.locals.reindexActor = REINDEX_TOKEN_ACTOR
    next()
    return
  }
  requireInternalUser(req, res, next)
}

/** Like requireInternalUser, but only for role 'admin'. Non-admins get the
 *  same bare 401 as the unauthenticated — admin routes shouldn't even
 *  confirm they exist to non-admin sessions. */
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  requireInternalUser(req, res, (err?: unknown) => {
    if (err) {
      next(err)
      return
    }
    if (res.locals.internalUser?.role !== 'admin') {
      deny(res)
      return
    }
    next()
  })
}
