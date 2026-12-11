/**
 * Map deep links (P5-36): `/?layers=<id,id>[&focus=<layerId>:<label>]`
 * opens the map with those layers on — public registry ids and internal
 * `internal-<slug>` ids alike — and optionally flies to one point of an
 * internal point layer by its label. Parsed defensively: unknown or
 * malformed ids are dropped, never thrown; internal ids are applied only
 * after login (the map simply ignores them logged out).
 *
 * P5-55 adds `&fit=<geoid,…>`: frame the map on these counties. The map
 * already holds every county polygon (it draws them), so this costs a bounds
 * union and nothing else — which is what lets "Show on map" from a
 * comparison land on the counties instead of on the whole country.
 *
 * P5-74 lets `&fit=` carry a bounding box instead — `bbox:<minLng>,<minLat>,
 * <maxLng>,<maxLat>` — for a layer whose extent is not a set of counties.
 * That is how "Show on map" opens an internal point layer on its own points:
 * a Memphis layer lands on Memphis rather than on the whole country. The
 * `bbox:` prefix keeps the two forms apart, so neither can be read as the
 * other.
 *
 * MW-3 adds `&from=<path>&fromTitle=<title>`: the library page a phone (or
 * an old link) opened the map FROM, so the public map can offer a way back.
 * `from` is read only when it is a same-origin relative path — a single
 * leading `/`, never `//`, no embedded scheme, no whitespace, under the
 * length cap — because this value becomes a `RouterLink` target: anything
 * else is a malformed or hostile URL and the whole origin is dropped, not
 * patched up. `fromTitle` is internal-page prose (the host page's own
 * title), so it travels only alongside a path that passed, and is itself
 * trimmed and length-capped rather than rejected outright.
 *
 * DP-A6 finishes the job. `?layers=` was the whole of what a map could say
 * about itself, so a reader who weighted five measures, filtered two of
 * them, kept the top ten and zoomed into the Delta could copy a URL that
 * restored *which layers were on* and nothing else — the answer they were
 * looking at was not in the link. `mapQueryParams` writes the rest
 * (`weights`, `dirs`, `filters`, `limit`, `states`, `at`) and
 * `parseMapQueryState` reads it back; `?layers=` keeps its exact old
 * meaning, so every link already sitting in a wiki page still opens.
 *
 * DP-A7: `~` is now a legal character in a layer id. A roll-up measure is
 * `internal-hospitals~per_10k` (`lib/rollupMeasures`) and the pattern below
 * predated them — so a link to one matched nothing and was dropped in
 * silence. Not a registry timing problem: the id never reached the registry.
 */

// Types only, so nothing is added to the public bundle this module ships in.
import type { FilterOperator, ScoringFilter } from '@/types/mapTypes'

export const INTERNAL_PREFIX = 'internal-'
/**
 * `~` is deliberate (DP-A7): it joins a dataset to one of its measures
 * (`MEASURE_SEPARATOR` in `lib/rollupMeasures`), and a pattern that excluded
 * it dropped every roll-up a reader tried to share.
 */
const LAYER_ID = /^[A-Za-z0-9_][A-Za-z0-9_~-]{0,99}$/
/** Every county GEOID is five digits (state FIPS + county FIPS). */
const GEOID = /^\d{5}$/
/** More layers than anyone toggles by hand; also the bound that keeps a
 *  crafted multi-megabyte `?layers=` from pinning the main thread (P5-19). */
export const MAX_DEEP_LINK_LAYERS = 24
/** The same cap a comparison has (P5-55): more counties than that and the
 *  fitted view is just the country again. */
export const MAX_DEEP_LINK_FIT = 12
/** Marks the bounding-box form of `?fit=` (P5-74). */
export const FIT_BBOX_PREFIX = 'bbox:'
/** MW-3: `?from=` longer than this cannot be a real page path and is
 *  dropped rather than trusted. */
export const MAX_ORIGIN_PATH_LENGTH = 512
/** MW-3: `?fromTitle=` is truncated to this, not rejected — it is prose,
 *  not a path, so there is nothing to validate beyond a sane length. */
export const MAX_ORIGIN_TITLE_LENGTH = 120

/** `[minLng, minLat, maxLng, maxLat]` — the order mapbox-gl's `fitBounds`
 *  reads, and the order the URL writes. */
export type MapBounds = [number, number, number, number]

/** Read `bbox:<minLng>,<minLat>,<maxLng>,<maxLat>`. Anything that is not four
 *  finite, correctly ordered, on-Earth numbers is dropped, never thrown — a
 *  hand-edited URL must degrade to "leave the viewport alone". */
export function parseFitBounds(raw: string): MapBounds | null {
  if (!raw.startsWith(FIT_BBOX_PREFIX)) return null
  const parts = raw.slice(FIT_BBOX_PREFIX.length).split(',').map(Number)
  if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) return null
  const [minLng, minLat, maxLng, maxLat] = parts
  if (minLng < -180 || maxLng > 180 || minLat < -90 || maxLat > 90) return null
  if (minLng > maxLng || minLat > maxLat) return null
  return [minLng, minLat, maxLng, maxLat]
}

export interface MapFocus {
  layerId: string
  label: string
}

/** MW-3: the library page a "Show on map" link opened the map from, so the
 *  public map can offer a way back to it. */
export interface MapOrigin {
  path: string
  title: string
}

export interface MapDeepLink {
  layers: string[]
  focus: MapFocus | null
  /** County GEOIDs to frame the map on (P5-55); empty means "leave the
   *  viewport alone". */
  fit: string[]
  /** The bounding box `?fit=bbox:…` named (P5-74), or null. A link carries
   *  one form or the other; when it somehow carries both, the box wins. */
  bounds: MapBounds | null
  /** MW-3: where to offer a way back to, or null when the link carries
   *  nothing safe to link to. */
  origin: MapOrigin | null
}

/**
 * MW-3. `from` becomes a `RouterLink` target, so this is the one gate that
 * keeps a crafted query string from turning the Back strip into an open
 * redirect: a single leading `/` (never `//`, which a browser reads as
 * "same scheme, different host"), no embedded scheme, no whitespace, and
 * under the length cap. Reject rather than sanitize — a path this cannot
 * vouch for gets no origin at all, same as every other field in this file.
 */
function isSafeOriginPath(path: string): boolean {
  if (!path || path.length > MAX_ORIGIN_PATH_LENGTH) return false
  if (!path.startsWith('/') || path.startsWith('//')) return false
  if (/\s/.test(path)) return false
  // Defensive against a path-looking string that still smuggles a scheme or
  // a backslash a browser might normalize into a second slash.
  if (path.includes('\\') || path.includes('://')) return false
  return true
}

type QueryValue = string | string[] | null | undefined

function values(v: QueryValue): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string')
  return typeof v === 'string' ? [v] : []
}

export function parseMapDeepLink(query: Record<string, QueryValue>): MapDeepLink {
  const seen = new Set<string>()
  for (const chunk of values(query.layers)) {
    for (const id of chunk.split(',')) {
      if (seen.size >= MAX_DEEP_LINK_LAYERS) break
      const trimmed = id.trim()
      if (LAYER_ID.test(trimmed)) seen.add(trimmed)
    }
  }
  const layers = [...seen]
  let focus: MapFocus | null = null
  const raw = values(query.focus)[0]
  if (raw) {
    const colon = raw.indexOf(':')
    const layerId = colon === -1 ? raw : raw.slice(0, colon)
    const label = colon === -1 ? '' : raw.slice(colon + 1).trim()
    if (LAYER_ID.test(layerId) && layerId.startsWith(INTERNAL_PREFIX) && label) {
      focus = { layerId, label }
      if (!layers.includes(layerId)) layers.push(layerId)
    }
  }
  const fit = new Set<string>()
  let bounds: MapBounds | null = null
  for (const chunk of values(query.fit)) {
    const box = parseFitBounds(chunk.trim())
    if (box) {
      bounds ??= box
      continue
    }
    for (const id of chunk.split(',')) {
      if (fit.size >= MAX_DEEP_LINK_FIT) break
      const trimmed = id.trim()
      if (GEOID.test(trimmed)) fit.add(trimmed)
    }
  }
  let origin: MapOrigin | null = null
  const fromRaw = values(query.from)[0]
  if (fromRaw && isSafeOriginPath(fromRaw)) {
    const title = (values(query.fromTitle)[0] ?? '').trim().slice(0, MAX_ORIGIN_TITLE_LENGTH)
    // A path with nothing to call it is not enough to render "Back to " —
    // same reasoning as `focus` above needing a label.
    if (title) origin = { path: fromRaw, title }
  }
  return { layers, focus, fit: [...fit], bounds, origin }
}

/** The `fit` query value for either form, or '' when there is nothing to
 *  frame. Coordinates are rounded to five decimals — ~1 m, far finer than a
 *  map frame needs, and it keeps the link readable. */
function fitParam(fit: string[] | MapBounds | null | undefined): string {
  if (!fit || fit.length === 0) return ''
  if (typeof fit[0] === 'number') {
    const box = (fit as MapBounds).map(n => Number(n.toFixed(5)))
    const value = `${FIT_BBOX_PREFIX}${box.join(',')}`
    return parseFitBounds(value) ? value : ''
  }
  return (fit as string[]).filter(id => GEOID.test(id)).slice(0, MAX_DEEP_LINK_FIT).join(',')
}

/** Build the map URL for a set of layers (optionally a point to focus,
 *  optionally the frame to open on — county GEOIDs, or a bounding box —
 *  and optionally the page to offer a way back to, MW-3). */
export function mapUrlForLayers(
  layerIds: string[],
  focus?: MapFocus | null,
  fit?: string[] | MapBounds | null,
  origin?: MapOrigin | null,
): string {
  const ids = layerIds.filter(id => LAYER_ID.test(id))
  if (focus && !ids.includes(focus.layerId)) ids.push(focus.layerId)
  const params = new URLSearchParams()
  if (ids.length) params.set('layers', ids.join(','))
  if (focus && focus.label) params.set('focus', `${focus.layerId}:${focus.label}`)
  const frame = fitParam(fit)
  if (frame) params.set('fit', frame)
  if (origin && isSafeOriginPath(origin.path)) {
    params.set('from', origin.path)
    const title = origin.title.trim().slice(0, MAX_ORIGIN_TITLE_LENGTH)
    if (title) params.set('fromTitle', title)
  }
  const qs = params.toString()
  return qs ? `/?${qs}` : '/'
}

/** The "Show on map" link for a layer that has an extent of its own — an
 *  internal point layer, framed on its points (P5-74). `bounds` comes from
 *  `boundsForFeatures` in lib/internalFeatureLayers, computed on the
 *  client from the GeoJSON the caller already loaded; pass null for a county
 *  layer and the map keeps the national view. `origin` is MW-3's way back. */
export function mapUrlForLayerBounds(layerId: string, bounds: MapBounds | null, origin?: MapOrigin | null): string {
  return mapUrlForLayers([layerId], null, bounds, origin)
}

export function internalLayerId(slug: string): string {
  return `${INTERNAL_PREFIX}${slug}`
}

/** The record link from a point (popup / rail) into the dataset explorer, by
 *  TEXT SEARCH. The fallback for a dataset that declares no row key — prefer
 *  `rowUrl` whenever the feature carries `_key` (DP-A9.10). */
export function recordUrl(slug: string, label: string): string {
  return `/library/${encodeURIComponent(slug)}?tab=data&q=${encodeURIComponent(label)}`
}

/**
 * DP-A9.10: the link to ONE row, by its id.
 *
 * `?row=<key>` is read by `DatasetView`, which highlights the row when it is
 * on the current page and fetches it into a drawer when it is not — an exact
 * match on the dataset's declared row-key column. `recordUrl` above searched
 * for the row's LABEL instead, which lands on a filtered table and opens the
 * wrong record whenever two share a name ("Baptist Memorial Hospital", of
 * which there are nine).
 */
export function rowUrl(slug: string, rowKey: string): string {
  return `/library/${encodeURIComponent(slug)}?tab=data&row=${encodeURIComponent(rowKey)}`
}

// ---- DP-A6: the rest of what a map is showing ------------------------------
//
// One schema, read and written in one place, so a link cannot be written in
// a shape the parser does not accept. Every value is bounded and every
// malformed entry is DROPPED rather than thrown on — a hand-edited URL has
// to degrade to a map, never to a blank page.

/** The query keys this module owns, for a caller that has to clear them. */
export const MAP_QUERY_KEYS = ['layers', 'weights', 'dirs', 'filters', 'limit', 'states', 'at'] as const

/** More scored measures than any reader weighs by hand, matching the cap on
 *  `?layers=` itself. */
const MAX_WEIGHTS = MAX_DEEP_LINK_LAYERS
/** A filter per layer is already more than a reader can hold in their head. */
const MAX_FILTERS = 12
/** The chat's region axis is a handful of states, not a list of all of them. */
const MAX_STATES = 56
/** The ranking panel caps its own display at 50; this is the outer bound on
 *  what a URL may ask for before it is ignored. */
const MAX_LIMIT = 1000
/** Weights are the editor's own 1–10 scale. */
const MIN_WEIGHT = 0
const MAX_WEIGHT = 10

/** `higher_better` / `lower_better`, as one character in a URL. */
const DIRECTION_CODES: Record<string, 'higher_better' | 'lower_better'> = {
  h: 'higher_better',
  l: 'lower_better',
}

/** `greater_than` / `less_than` / `between`, as two characters in a URL. */
const OPERATOR_CODES: Record<string, FilterOperator> = {
  gt: 'greater_than',
  lt: 'less_than',
  bt: 'between',
}

const OPERATOR_PARAMS: Record<FilterOperator, string> = {
  greater_than: 'gt',
  less_than: 'lt',
  between: 'bt',
}

/** Where the map is looking: `?at=<lng>,<lat>,<zoom>`. */
export interface MapViewport {
  center: [number, number]
  zoom: number
}

/**
 * Everything `/` can restore from its own query, beyond the layer list.
 *
 * Each field is `null`/empty when the link said nothing about it, which is
 * NOT the same as saying "clear it" — `Map.vue` only applies what a link
 * actually carries, so an old `?layers=` link keeps the weights the reader
 * had rather than resetting them.
 */
export interface MapQueryState {
  layers: string[]
  weights: Record<string, number>
  directions: Record<string, 'higher_better' | 'lower_better'>
  filters: ScoringFilter[]
  limit: number | null
  regionStates: string[]
  viewport: MapViewport | null
}

/** A number that is finite and inside a range, or null. */
function boundedNumber(raw: string, min: number, max: number): number | null {
  const n = Number(raw)
  if (!Number.isFinite(n) || n < min || n > max) return null
  return n
}

/** Round to five decimals — about a metre, far finer than a map frame needs,
 *  and it keeps a copied link readable. Shared with `fitParam` above. */
function round5(n: number): number {
  return Number(n.toFixed(5))
}

/** `id:value` pairs from one comma-separated parameter, in order, capped. */
function pairs(raw: QueryValue, max: number): [string, string][] {
  const out: [string, string][] = []
  const seen = new Set<string>()
  for (const chunk of values(raw)) {
    for (const entry of chunk.split(',')) {
      if (out.length >= max) return out
      const cut = entry.indexOf(':')
      if (cut <= 0) continue
      const id = entry.slice(0, cut).trim()
      if (!LAYER_ID.test(id) || seen.has(id)) continue
      seen.add(id)
      out.push([id, entry.slice(cut + 1).trim()])
    }
  }
  return out
}

/**
 * Read the whole of a map link's query state (DP-A6/A7).
 *
 * Defensive throughout, for the same reason `parseMapDeepLink` is: this
 * input is a string a stranger can edit. A weight of `"abc"`, a filter on a
 * layer id with a slash in it, a zoom of 400 — each is skipped and the rest
 * of the link still opens.
 */
export function parseMapQueryState(query: Record<string, QueryValue>): MapQueryState {
  const { layers } = parseMapDeepLink(query)

  const weights: Record<string, number> = {}
  for (const [id, raw] of pairs(query.weights, MAX_WEIGHTS)) {
    const weight = boundedNumber(raw, MIN_WEIGHT, MAX_WEIGHT)
    if (weight != null) weights[id] = weight
  }

  const directions: Record<string, 'higher_better' | 'lower_better'> = {}
  for (const [id, raw] of pairs(query.dirs, MAX_WEIGHTS)) {
    const direction = DIRECTION_CODES[raw.toLowerCase()]
    if (direction) directions[id] = direction
  }

  // `id:op:value[:max]` — the operator before the numbers so a reader can
  // see what the clause says without counting colons.
  const filters: ScoringFilter[] = []
  for (const [id, rest] of pairs(query.filters, MAX_FILTERS)) {
    const parts = rest.split(':')
    const operator = OPERATOR_CODES[(parts[0] ?? '').toLowerCase()]
    if (!operator) continue
    const value = Number(parts[1])
    if (!Number.isFinite(value)) continue
    if (operator === 'between') {
      const max = Number(parts[2])
      if (!Number.isFinite(max) || max < value) continue
      filters.push({ layerId: id, operator, value, max })
      continue
    }
    filters.push({ layerId: id, operator, value })
  }

  const limitRaw = values(query.limit)[0]
  const limitNumber = limitRaw ? boundedNumber(limitRaw, 1, MAX_LIMIT) : null
  const limit = limitNumber == null ? null : Math.trunc(limitNumber)

  const regionStates: string[] = []
  for (const chunk of values(query.states)) {
    for (const entry of chunk.split(',')) {
      if (regionStates.length >= MAX_STATES) break
      const code = entry.trim().toUpperCase()
      if (/^[A-Z]{2}$/.test(code) && !regionStates.includes(code)) regionStates.push(code)
    }
  }

  let viewport: MapViewport | null = null
  const atRaw = values(query.at)[0]
  if (atRaw) {
    const parts = atRaw.split(',').map(Number)
    const [lng, lat, zoom] = parts
    if (
      parts.length === 3 &&
      parts.every(n => Number.isFinite(n)) &&
      lng >= -180 && lng <= 180 &&
      lat >= -90 && lat <= 90 &&
      zoom >= 0 && zoom <= 24
    ) {
      viewport = { center: [lng, lat], zoom }
    }
  }

  return { layers, weights, directions, filters, limit, regionStates, viewport }
}

/** What `Map.vue` hands over to be written. Every field optional: a caller
 *  that has nothing to say about weights writes no `weights` key. */
export interface MapQueryInputState {
  layers?: string[]
  weights?: Record<string, number>
  directions?: Record<string, string>
  filters?: ScoringFilter[]
  limit?: number | null
  regionStates?: string[]
  viewport?: MapViewport | null
}

/**
 * The query a map writes about itself (DP-A6), as a plain object ready for
 * `router.replace({ query })`.
 *
 * A key is present only when it carries information: an empty selection, a
 * default weight, an absent limit all write nothing, so the resting public
 * map's URL stays `/` and a link stays as short as what it actually says.
 * Weights are only written for ids that are in the selection, which keeps a
 * cleared layer's old weight out of the link.
 */
export function mapQueryParams(state: MapQueryInputState): Record<string, string> {
  const query: Record<string, string> = {}

  const ids = (state.layers ?? []).filter(id => LAYER_ID.test(id)).slice(0, MAX_DEEP_LINK_LAYERS)
  if (ids.length) query.layers = ids.join(',')
  const inSelection = new Set(ids)

  const weights = Object.entries(state.weights ?? {})
    .filter(([id, weight]) =>
      inSelection.has(id) && typeof weight === 'number' && Number.isFinite(weight) &&
      weight >= MIN_WEIGHT && weight <= MAX_WEIGHT)
    .map(([id, weight]) => `${id}:${round5(weight)}`)
  if (weights.length) query.weights = weights.join(',')

  const dirs = Object.entries(state.directions ?? {})
    .filter(([id, direction]) => inSelection.has(id) && (direction === 'higher_better' || direction === 'lower_better'))
    .map(([id, direction]) => `${id}:${direction === 'lower_better' ? 'l' : 'h'}`)
  if (dirs.length) query.dirs = dirs.join(',')

  const filters = (state.filters ?? [])
    .filter(f => LAYER_ID.test(f.layerId) && Number.isFinite(f.value) && OPERATOR_PARAMS[f.operator])
    .slice(0, MAX_FILTERS)
    .map(f =>
      f.operator === 'between' && Number.isFinite(f.max as number)
        ? `${f.layerId}:bt:${round5(f.value)}:${round5(f.max as number)}`
        : `${f.layerId}:${OPERATOR_PARAMS[f.operator]}:${round5(f.value)}`)
  if (filters.length) query.filters = filters.join(',')

  if (typeof state.limit === 'number' && state.limit > 0 && state.limit <= MAX_LIMIT) {
    query.limit = String(Math.trunc(state.limit))
  }

  const states = (state.regionStates ?? [])
    .map(code => code.trim().toUpperCase())
    .filter(code => /^[A-Z]{2}$/.test(code))
    .slice(0, MAX_STATES)
  if (states.length) query.states = [...new Set(states)].join(',')

  const viewport = state.viewport
  if (viewport && Number.isFinite(viewport.zoom) && Array.isArray(viewport.center)) {
    const [lng, lat] = viewport.center
    if (Number.isFinite(lng) && Number.isFinite(lat)) {
      // Two decimals on the zoom: the difference between 6.37 and 6.374 is
      // not a different map, and a link that changes on the fourth decimal
      // of a pinch would write history nobody asked for.
      query.at = `${round5(lng)},${round5(lat)},${Number(viewport.zoom.toFixed(2))}`
    }
  }

  return query
}
