import { describe, it, expect } from 'vitest'
import {
  parseMapDeepLink,
  mapUrlForLayers,
  mapUrlForLayerBounds,
  parseFitBounds,
  internalLayerId,
  recordUrl,
  MAX_DEEP_LINK_LAYERS,
  MAX_DEEP_LINK_FIT,
  MAX_ORIGIN_PATH_LENGTH,
  MAX_ORIGIN_TITLE_LENGTH,
} from '../mapDeepLinks'

describe('parseMapDeepLink', () => {
  it('reads comma-separated and repeated layer ids, de-duplicated, dropping junk', () => {
    expect(parseMapDeepLink({ layers: 'pct_Black,internal-orgs, pct_Black ,../x,<b>' })).toEqual({ layers: ['pct_Black', 'internal-orgs'], focus: null, fit: [], bounds: null, origin: null })
    expect(parseMapDeepLink({ layers: ['a', 'b,c'] })).toEqual({ layers: ['a', 'b', 'c'], focus: null, fit: [], bounds: null, origin: null })
    expect(parseMapDeepLink({})).toEqual({ layers: [], focus: null, fit: [], bounds: null, origin: null })
  })

  it('caps the layer list (P5-19 audit: a crafted URL must not pin the main thread)', () => {
    const ids = Array.from({ length: 5000 }, (_, i) => `layer_${i}`)
    const parsed = parseMapDeepLink({ layers: ids.join(',') })
    expect(parsed.layers).toEqual(ids.slice(0, MAX_DEEP_LINK_LAYERS))
    expect(MAX_DEEP_LINK_LAYERS).toBe(24)
  })

  it('reads focus as <internal layer id>:<label> (labels may contain colons) and adds the layer', () => {
    expect(parseMapDeepLink({ focus: 'internal-organizations:Black Farmer Fund' })).toMatchObject({
      layers: ['internal-organizations'],
      focus: { layerId: 'internal-organizations', label: 'Black Farmer Fund' },
    })
    expect(parseMapDeepLink({ layers: 'internal-a', focus: 'internal-a:Org: with colon' }).focus).toEqual({ layerId: 'internal-a', label: 'Org: with colon' })
    expect(parseMapDeepLink({ focus: 'pct_Black:x' }).focus).toBeNull() // only internal point layers can be focused
    expect(parseMapDeepLink({ focus: 'internal-a' }).focus).toBeNull() // no label
  })
})

describe('mapUrlForLayers / helpers', () => {
  it('round-trips through the parser and encodes labels', () => {
    const url = mapUrlForLayers(['pct_Black', 'internal-organizations'], { layerId: 'internal-organizations', label: 'Fund, Inc. & Co' })
    expect(url).toBe('/?layers=pct_Black%2Cinternal-organizations&focus=internal-organizations%3AFund%2C+Inc.+%26+Co')
    const q = Object.fromEntries(new URLSearchParams(url.slice(2)).entries())
    expect(parseMapDeepLink(q)).toEqual({ layers: ['pct_Black', 'internal-organizations'], focus: { layerId: 'internal-organizations', label: 'Fund, Inc. & Co' }, fit: [], bounds: null, origin: null })
    expect(mapUrlForLayers([])).toBe('/')
    expect(mapUrlForLayers(['bad id'])).toBe('/')
  })

  it('builds internal ids and record links', () => {
    expect(internalLayerId('organizations')).toBe('internal-organizations')
    expect(recordUrl('organizations', 'Black Farmer Fund')).toBe('/library/organizations?tab=data&q=Black%20Farmer%20Fund')
  })
})

describe('fitting the map to counties (P5-55)', () => {
  it('reads five-digit GEOIDs out of ?fit=, dropping anything else', () => {
    expect(parseMapDeepLink({ fit: '47157, 28033 ,4715,../x,47157' }).fit).toEqual(['47157', '28033'])
    expect(parseMapDeepLink({ fit: '' }).fit).toEqual([])
  })

  it('caps the list at what a comparison can hold', () => {
    const many = Array.from({ length: 20 }, (_, i) => String(47000 + i)).join(',')
    expect(parseMapDeepLink({ fit: many }).fit).toHaveLength(MAX_DEEP_LINK_FIT)
  })

  it('round-trips through mapUrlForLayers', () => {
    const url = mapUrlForLayers(['pct_Black'], null, ['47157', '28033', 'nope'])
    expect(url).toBe('/?layers=pct_Black&fit=47157%2C28033')
    const params = Object.fromEntries(new URL(url, 'http://x').searchParams)
    expect(parseMapDeepLink(params)).toEqual({ layers: ['pct_Black'], focus: null, fit: ['47157', '28033'], bounds: null, origin: null })
  })

  it('leaves the map URL untouched when nothing is being fitted', () => {
    expect(mapUrlForLayers(['pct_Black'])).toBe('/?layers=pct_Black')
    expect(mapUrlForLayers(['pct_Black'], null, [])).toBe('/?layers=pct_Black')
  })
})

/**
 * P5-74. "Show on map" for an internal point layer carries the layer's own
 * extent, so a Memphis layer opens on Memphis instead of on the country. The
 * `bbox:` prefix keeps that form apart from the county-GEOID form above —
 * neither can be read as the other.
 */
describe('fitting the map to a bounding box (P5-74)', () => {
  const memphis: [number, number, number, number] = [-90.31, 34.99, -89.6, 35.35]

  it('reads a well-formed box and refuses everything else', () => {
    expect(parseFitBounds('bbox:-90.31,34.99,-89.6,35.35')).toEqual(memphis)
    expect(parseFitBounds('-90.31,34.99,-89.6,35.35')).toBeNull() // no prefix
    expect(parseFitBounds('bbox:-90.31,34.99,-89.6')).toBeNull() // three numbers
    expect(parseFitBounds('bbox:-90.31,34.99,-89.6,35.35,1')).toBeNull() // five
    expect(parseFitBounds('bbox:a,b,c,d')).toBeNull()
    expect(parseFitBounds('bbox:-200,34.99,-89.6,35.35')).toBeNull() // off Earth
    expect(parseFitBounds('bbox:-89.6,34.99,-90.31,35.35')).toBeNull() // inside out
  })

  it('parses out of ?fit= alongside the county form, and wins when both appear', () => {
    expect(parseMapDeepLink({ fit: 'bbox:-90.31,34.99,-89.6,35.35' })).toMatchObject({ fit: [], bounds: memphis })
    expect(parseMapDeepLink({ fit: ['47157', 'bbox:-90.31,34.99,-89.6,35.35'] })).toMatchObject({
      fit: ['47157'],
      bounds: memphis,
    })
    expect(parseMapDeepLink({ fit: 'bbox:nonsense' })).toMatchObject({ fit: [], bounds: null })
  })

  it('round-trips a point layer\'s "Show on map" link', () => {
    const url = mapUrlForLayerBounds('internal-orgs-hq', memphis)
    expect(url).toBe('/?layers=internal-orgs-hq&fit=bbox%3A-90.31%2C34.99%2C-89.6%2C35.35')
    const params = Object.fromEntries(new URL(url, 'http://x').searchParams)
    expect(parseMapDeepLink(params)).toEqual({
      layers: ['internal-orgs-hq'],
      focus: null,
      fit: [],
      bounds: memphis,
      origin: null,
    })
  })

  it('leaves a county layer on the national view', () => {
    // null bounds is how a caller says "this layer has no extent of its own".
    expect(mapUrlForLayerBounds('pct_Black', null)).toBe('/?layers=pct_Black')
  })

  it('rounds coordinates to five decimals so the link stays readable', () => {
    expect(mapUrlForLayerBounds('internal-a', [-90.3123456789, 34.9987654321, -89.6, 35.35])).toContain(
      'bbox%3A-90.31235%2C34.99877%2C-89.6%2C35.35',
    )
  })
})

/**
 * MW-3. `from`/`fromTitle` are the way back from the public map to the
 * library page a "Show on map" link opened it from. `from` becomes a
 * `RouterLink` target, so a malformed or hostile value must drop the whole
 * origin rather than be sanitized into something that still resolves.
 */
describe('map origin (MW-3)', () => {
  it('builds and round-trips an origin through the URL, title URL-encoded', () => {
    const url = mapUrlForLayers(['pct_Black'], null, null, { path: '/datasets', title: 'Datasets' })
    expect(url).toBe('/?layers=pct_Black&from=%2Fdatasets&fromTitle=Datasets')
    const params = Object.fromEntries(new URL(url, 'http://x').searchParams)
    expect(parseMapDeepLink(params)).toEqual({
      layers: ['pct_Black'],
      focus: null,
      fit: [],
      bounds: null,
      origin: { path: '/datasets', title: 'Datasets' },
    })
  })

  it('URL-encodes a title with reserved characters and reads it back', () => {
    const url = mapUrlForLayers([], null, null, { path: '/library/data-centers-fractracker', title: 'Data Centers & Co, Inc.' })
    expect(url).toBe('/?from=%2Flibrary%2Fdata-centers-fractracker&fromTitle=Data+Centers+%26+Co%2C+Inc.')
    const params = Object.fromEntries(new URL(url, 'http://x').searchParams)
    expect(parseMapDeepLink(params).origin).toEqual({ path: '/library/data-centers-fractracker', title: 'Data Centers & Co, Inc.' })
  })

  it('drops the origin entirely when the path is protocol-relative ("//evil")', () => {
    expect(parseMapDeepLink({ from: '//evil.com/x', fromTitle: 'Evil' }).origin).toBeNull()
  })

  it('drops the origin when the path carries a scheme ("https://")', () => {
    expect(parseMapDeepLink({ from: 'https://evil.com', fromTitle: 'Evil' }).origin).toBeNull()
    // Not just the obvious case: a value that starts with '/' but still
    // embeds a scheme is refused too, defensively.
    expect(parseMapDeepLink({ from: '/https://evil.com', fromTitle: 'Evil' }).origin).toBeNull()
  })

  it('drops the origin when the path contains whitespace', () => {
    expect(parseMapDeepLink({ from: '/data sets', fromTitle: 'Datasets' }).origin).toBeNull()
    expect(parseMapDeepLink({ from: '/datasets\t', fromTitle: 'Datasets' }).origin).toBeNull()
  })

  it('drops an over-long path, and refuses one lacking the leading slash', () => {
    expect(parseMapDeepLink({ from: '/' + 'a'.repeat(MAX_ORIGIN_PATH_LENGTH), fromTitle: 'x' }).origin).toBeNull()
    expect(parseMapDeepLink({ from: 'datasets', fromTitle: 'Datasets' }).origin).toBeNull()
    // Right at the cap still passes.
    const atCap = '/' + 'a'.repeat(MAX_ORIGIN_PATH_LENGTH - 1)
    expect(parseMapDeepLink({ from: atCap, fromTitle: 'x' }).origin).toEqual({ path: atCap, title: 'x' })
  })

  it('has no origin without a path, and no origin from a path with no title', () => {
    expect(parseMapDeepLink({ fromTitle: 'Datasets' }).origin).toBeNull()
    expect(parseMapDeepLink({ from: '/datasets' }).origin).toBeNull()
    expect(parseMapDeepLink({ from: '/datasets', fromTitle: '   ' }).origin).toBeNull()
  })

  it('caps the title length rather than rejecting the origin', () => {
    const longTitle = 'x'.repeat(MAX_ORIGIN_TITLE_LENGTH + 50)
    const url = mapUrlForLayers(['pct_Black'], null, null, { path: '/datasets', title: longTitle })
    const params = Object.fromEntries(new URL(url, 'http://x').searchParams)
    const parsed = parseMapDeepLink(params)
    expect(parsed.origin?.title).toHaveLength(MAX_ORIGIN_TITLE_LENGTH)
    expect(MAX_ORIGIN_TITLE_LENGTH).toBe(120)
  })

  it('leaves the URL untouched when there is no origin, and every existing call signature keeps working', () => {
    expect(mapUrlForLayers(['pct_Black'])).toBe('/?layers=pct_Black')
    expect(mapUrlForLayers(['pct_Black'], null, null, null)).toBe('/?layers=pct_Black')
    expect(mapUrlForLayerBounds('internal-orgs-hq', [-90.31, 34.99, -89.6, 35.35])).not.toContain('from=')
  })

  it('carries the origin through mapUrlForLayerBounds too', () => {
    const url = mapUrlForLayerBounds('internal-orgs-hq', [-90.31, 34.99, -89.6, 35.35], { path: '/place', title: 'Place' })
    expect(url).toContain('from=%2Fplace&fromTitle=Place')
  })
})
