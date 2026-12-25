import { Router } from 'express'
import { authMiddleware } from '../middleware/auth.js'
import { listingsRateLimit } from '../middleware/rateLimit.js'

/**
 * GET /api/listings — land for sale near a point or in a city.
 *
 * The public map used to call RentCast from the browser, which put the key in
 * the bundle for any visitor to copy and spend. The key lives here now
 * (`RENTCAST_API_KEY`), the browser asks this route, and what a caller may
 * ask for is fixed on this side: land, active, sixty rows, a hundred miles.
 * A caller chooses the place and nothing else.
 *
 * Bearer-gated like the chat (the anonymous session token), rate-limited per
 * address, and answers are held for ten minutes so a reader panning back to
 * the same search does not spend the quota twice.
 */

const RENTCAST_URL = 'https://api.rentcast.io/v1/listings/sale'
const FIXED = { propertyType: 'Land', status: 'Active', limit: '60' }
const RADIUS_MILES = '100'
const CACHE_MS = 10 * 60 * 1000
const CACHE_MAX = 200
const UPSTREAM_TIMEOUT_MS = 15_000

const cache = new Map<string, { at: number; body: unknown[] }>()

/** Test seam: a fresh cache per test. */
export function _resetListingsCache(): void {
  cache.clear()
}

/** The place asked for, as RentCast's own parameters — or null when the
 *  query names no valid place. */
export function listingsQuery(query: Record<string, unknown>): URLSearchParams | null {
  const city = typeof query.city === 'string' ? query.city.trim() : ''
  const state = typeof query.state === 'string' ? query.state.trim().toUpperCase() : ''
  if (city || state) {
    if (!/^[\p{L}][\p{L} .'-]{0,59}$/u.test(city) || !/^[A-Z]{2}$/.test(state)) return null
    return new URLSearchParams({ city, state, ...FIXED })
  }
  const lat = typeof query.lat === 'string' ? Number(query.lat) : NaN
  const lng = typeof query.lng === 'string' ? Number(query.lng) : NaN
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
  // Three decimals is about a hundred metres: plenty for a hundred-mile
  // search, and it lets near-identical pans share one cached answer.
  return new URLSearchParams({
    latitude: lat.toFixed(3),
    longitude: lng.toFixed(3),
    radius: RADIUS_MILES,
    ...FIXED,
  })
}

const router = Router()

router.get('/api/listings', authMiddleware, listingsRateLimit, async (req, res) => {
  const params = listingsQuery(req.query as Record<string, unknown>)
  if (!params) {
    res.status(400).json({ error: 'Give a city and two-letter state, or a lat and lng.' })
    return
  }
  const key = process.env.RENTCAST_API_KEY
  if (!key) {
    res.status(503).json({ error: 'Listings are not configured on this server.' })
    return
  }

  const cacheKey = params.toString()
  const held = cache.get(cacheKey)
  if (held && Date.now() - held.at < CACHE_MS) {
    res.json(held.body)
    return
  }

  try {
    const upstream = await fetch(`${RENTCAST_URL}?${cacheKey}`, {
      headers: { accept: 'application/json', 'X-Api-Key': key },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
    if (!upstream.ok) {
      console.warn(`[listings] RentCast answered ${upstream.status}`)
      res.status(502).json({ error: 'The listings service is unavailable.' })
      return
    }
    const data: unknown = await upstream.json()
    const body = Array.isArray(data) ? data : []
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string)
    cache.set(cacheKey, { at: Date.now(), body })
    res.json(body)
  } catch (err: any) {
    console.warn('[listings] RentCast could not be reached —', err?.message || err)
    res.status(502).json({ error: 'The listings service is unavailable.' })
  }
})

export default router
