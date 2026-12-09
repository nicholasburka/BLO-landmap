import { describe, it, expect } from 'vitest'
import { countyAt, tagCountyGeoids } from '@/lib/pointRollup'
import type { CountyFeature } from '@/types/mapTypes'

/**
 * Which county is this point in? (P9-7's machinery, P9-11's and RU-3's uses.)
 *
 * RU-4 deleted `countPointsByCounty` and `rollupLine`: the count is the
 * server's measure now (`internal-<slug>~count`), computed at reindex and
 * read by the table, the Layers list, `build_index` and the assistant alike.
 * The geometry is still the browser's, for the two jobs that are genuinely
 * local — placing a geocoded address, and tagging a point layer's features
 * with `_geoid` as they load.
 *
 * So the edges this pins are the edges of the TEST, which have not moved: a
 * point on a shared border belongs to one county, a point in a hole belongs to
 * none, a point in the sea belongs to none and says so by having no tag.
 *
 * The 20,000-point timing case that used to close this file is deliberately
 * gone with the function it timed. It had been flaky under a loaded machine
 * for months — it measured a wall clock, not a behaviour — and `countyAt`'s
 * own grid is exercised by every case below.
 */

/** An axis-aligned box as a county, which is all the geometry a test needs. */
function box(geoId: string, x0: number, y0: number, x1: number, y1: number): CountyFeature {
  return {
    type: 'Feature',
    properties: { GEOID: geoId, NAME: geoId },
    geometry: {
      type: 'Polygon',
      coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]],
    },
  } as CountyFeature
}

function at(x: number, y: number, properties: Record<string, string> = {}): GeoJSON.Feature {
  return { type: 'Feature', properties, geometry: { type: 'Point', coordinates: [x, y] } }
}

/** Two counties side by side, sharing the edge at x = 1. */
const WEST = box('west', 0, 0, 1, 1)
const EAST = box('east', 1, 0, 2, 1)

describe('countyAt — the county a point is in (P9-11)', () => {
  it('finds the county that contains the point', () => {
    expect(countyAt(0.5, 0.5, [WEST, EAST])).toBe('west')
    expect(countyAt(1.5, 0.5, [WEST, EAST])).toBe('east')
  })

  it('puts a point on a shared border in exactly one county, not both', () => {
    // Which side is arbitrary; belonging to both would make a filter show the
    // same point in two counties.
    expect([WEST.properties.GEOID, EAST.properties.GEOID]).toContain(countyAt(1, 0.5, [WEST, EAST]))
  })

  it('answers null for a point in no county, and for a bad coordinate', () => {
    expect(countyAt(80, 80, [WEST, EAST])).toBeNull()
    expect(countyAt(NaN, 0.5, [WEST, EAST])).toBeNull()
    expect(countyAt(0.5, 0.5, [])).toBeNull()
  })

  it('excludes a hole in a county', () => {
    const donut = {
      type: 'Feature',
      properties: { GEOID: 'donut', NAME: 'donut' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
          [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]],
        ],
      },
    } as unknown as CountyFeature
    expect(countyAt(1, 1, [donut])).toBe('donut')
    expect(countyAt(5, 5, [donut])).toBeNull()
  })

  it('handles a county made of several pieces', () => {
    const islands = {
      type: 'Feature',
      properties: { GEOID: 'islands', NAME: 'islands' },
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
          [[[5, 5], [6, 5], [6, 6], [5, 6], [5, 5]]],
        ],
      },
    } as unknown as CountyFeature
    expect(countyAt(0.5, 0.5, [islands])).toBe('islands')
    expect(countyAt(5.5, 5.5, [islands])).toBe('islands')
  })
})

/**
 * RU-3: the tag that makes narrowing an overlay to one county free. It is
 * written once as the layer lands, so a click does a string comparison rather
 * than a second geometric pass.
 */
describe('tagCountyGeoids — _geoid on every point that is in a county', () => {
  it('writes the county onto each point, in place', () => {
    const points = [at(0.5, 0.5), at(1.5, 0.5)]
    expect(tagCountyGeoids(points, [WEST, EAST])).toBe(2)
    expect(points.map(p => p.properties?._geoid)).toEqual(['west', 'east'])
  })

  it('leaves a point in no county UNTAGGED rather than guessing one', () => {
    // An offshore point, a bad coordinate, a territory the geometry does not
    // carry: it drops out of a county filter, which is the honest answer.
    const points = [at(0.5, 0.5), at(50, 50)]
    expect(tagCountyGeoids(points, [WEST, EAST])).toBe(1)
    expect(points[1].properties?._geoid).toBeUndefined()
  })

  it('is idempotent, because the collection is cached for the session', () => {
    // A second map in the page tags the same objects; re-running must not
    // change an answer or cost a second pass.
    const points = [at(0.5, 0.5)]
    expect(tagCountyGeoids(points, [WEST, EAST])).toBe(1)
    expect(tagCountyGeoids(points, [WEST, EAST])).toBe(1)
    expect(points[0].properties?._geoid).toBe('west')
  })

  it('keeps the properties a feature already carried', () => {
    const points = [at(0.5, 0.5, { _label: 'Baptist Memorial' })]
    tagCountyGeoids(points, [WEST, EAST])
    expect(points[0].properties).toEqual({ _label: 'Baptist Memorial', _geoid: 'west' })
  })

  it('skips anything that is not a point instead of throwing', () => {
    const line = {
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
    } as GeoJSON.Feature
    expect(tagCountyGeoids([line, at(0.5, 0.5)], [WEST])).toBe(1)
    expect(line.properties?._geoid).toBeUndefined()
  })

  it('does nothing at all before the county geometry has landed', () => {
    const points = [at(0.5, 0.5)]
    expect(tagCountyGeoids(points, [])).toBe(0)
    expect(points[0].properties?._geoid).toBeUndefined()
  })
})

/**
 * RU-4: the client count path is GONE, not merely unused.
 *
 * A dead export is an invitation to read a number out of one browser again,
 * and the whole point of RU-1/RU-2 is that the count is the server's — one
 * number the table, the Layers list, `build_index` and the assistant all
 * read. So this pins the module's surface rather than trusting a grep.
 */
describe('the module surface after RU-4', () => {
  it('exports the geometry, and nothing that counts', async () => {
    const module = await import('@/lib/pointRollup')
    expect(Object.keys(module).sort()).toEqual(['countyAt', 'tagCountyGeoids'])
  })
})
