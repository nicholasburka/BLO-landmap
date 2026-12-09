/**
 * Which county is this point in? (P9-7, narrowed by RU-4.)
 *
 * This module used to COUNT points into counties in the browser, for a
 * working set's county table. RU-1/RU-2 moved that number to the server,
 * where it is computed at reindex, cached by file hash, published as a
 * measure of the same dataset (`internal-<slug>~count`) and therefore visible
 * to the Layers list, to `build_index` and to the assistant. RU-4 deleted the
 * client count: one number, in one place, that everything reads.
 *
 * What stays is the point-in-polygon test itself, for the two jobs that are
 * genuinely the browser's:
 *
 *  - **An address search** (P9-11) — a geocoded address gives coordinates, and
 *    what makes it "in the context of the data" is the county GEOID, because
 *    every layer in a set is keyed on one. Asking a server for that would be a
 *    round trip for an answer the map's own polygons already contain.
 *  - **Tagging a point layer's features with `_geoid` as they load** (RU-3) —
 *    so narrowing an overlay to one county is a property lookup rather than a
 *    second geometric pass at click time.
 *
 * Nothing here is fetched and nothing here is written: the county geometry
 * comes from the caller (the map has already downloaded it), and the answer
 * goes back to the caller.
 */
import type { CountyFeature } from '@/types/mapTypes'
import { GEOID_PROPERTY } from '@/lib/rollupMeasures'

type Ring = number[][]

/** A county, reduced to what the test needs: its rings and a bounding box. */
interface Shape {
  geoId: string
  rings: Ring[]
  minX: number
  minY: number
  maxX: number
  maxY: number
}

function ringsOf(feature: CountyFeature): Ring[] {
  const geometry = feature.geometry
  if (!geometry) return []
  if (geometry.type === 'Polygon') return geometry.coordinates as Ring[]
  if (geometry.type === 'MultiPolygon') return (geometry.coordinates as Ring[][]).flat()
  return []
}

/**
 * Is the point inside the ring? Ray casting, counting crossings of a
 * half-open edge so a point exactly on a shared boundary lands in exactly one
 * of the two counties rather than both or neither.
 */
function inRing(x: number, y: number, ring: Ring): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/**
 * Inside the county, holes excluded.
 *
 * A polygon's first ring is its outline and the rest are holes, but a
 * MultiPolygon flattened here loses which is which — so the parity rule is
 * used instead: an odd number of containing rings is inside, an even number
 * (outline plus hole) is out. That is the same answer for both shapes.
 */
function inShape(x: number, y: number, shape: Shape): boolean {
  if (x < shape.minX || x > shape.maxX || y < shape.minY || y > shape.maxY) return false
  let crossings = 0
  for (const ring of shape.rings) if (inRing(x, y, ring)) crossings++
  return crossings % 2 === 1
}

/**
 * Counties bucketed by whole degree, so a point tests against the handful
 * near it instead of all 3,144.
 *
 * Worth the twenty lines: a point layer is capped at 20,000 features, and
 * 20,000 × 3,144 bounding-box tests is tens of millions of comparisons for a
 * tagging pass that happens while the layer is being drawn.
 */
function indexCounties(counties: readonly CountyFeature[]): Map<string, Shape[]> {
  const grid = new Map<string, Shape[]>()
  for (const county of counties) {
    const geoId = String(county.properties?.GEOID ?? '')
    if (!geoId) continue
    const rings = ringsOf(county)
    if (!rings.length) continue
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const ring of rings) {
      for (const [x, y] of ring) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
    const shape: Shape = { geoId, rings, minX, minY, maxX, maxY }
    for (let cx = Math.floor(minX); cx <= Math.floor(maxX); cx++) {
      for (let cy = Math.floor(minY); cy <= Math.floor(maxY); cy++) {
        const key = `${cx}:${cy}`
        const cell = grid.get(key)
        if (cell) cell.push(shape)
        else grid.set(key, [shape])
      }
    }
  }
  return grid
}

/**
 * Which county contains this point (P9-11).
 *
 * The index is cached against the county array it was built from: 3,144
 * shapes is real work, and both callers ask many times against the same
 * geometry — a reader typing an address, and a point layer tagging every one
 * of its features as it lands.
 */
const indexCache = new WeakMap<object, Map<string, Shape[]>>()

export function countyAt(lng: number, lat: number, counties: readonly CountyFeature[]): string | null {
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || !counties.length) return null
  let grid = indexCache.get(counties as object)
  if (!grid) {
    grid = indexCounties(counties)
    indexCache.set(counties as object, grid)
  }
  const candidates = grid.get(`${Math.floor(lng)}:${Math.floor(lat)}`) ?? []
  return candidates.find(shape => inShape(lng, lat, shape))?.geoId ?? null
}

/**
 * Write `_geoid` onto every point feature that is in a county (RU-3).
 *
 * In place, and idempotent: the collection comes out of a session-long
 * promise cache, so tagging it once is tagging it for every map in the page,
 * and a feature that already carries the property is left alone. A feature in
 * no county — offshore, a bad coordinate, a territory the geometry does not
 * carry — is simply left untagged, which is what makes it drop out of a
 * county filter rather than join an arbitrary one.
 *
 * Returns how many were tagged, for the caller that wants to say so.
 */
export function tagCountyGeoids(
  features: readonly GeoJSON.Feature[],
  counties: readonly CountyFeature[],
): number {
  if (!counties.length) return 0
  let tagged = 0
  for (const feature of features) {
    const properties = (feature.properties ?? {}) as Record<string, string>
    if (properties[GEOID_PROPERTY]) {
      tagged++
      continue
    }
    const geometry = feature.geometry
    if (!geometry || geometry.type !== 'Point') continue
    const [x, y] = (geometry.coordinates ?? []) as number[]
    const geoId = countyAt(x, y, counties)
    if (!geoId) continue
    properties[GEOID_PROPERTY] = geoId
    ;(feature as { properties: Record<string, string> }).properties = properties
    tagged++
  }
  return tagged
}
