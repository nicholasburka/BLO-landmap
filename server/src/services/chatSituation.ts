import { renderInternalLayersContext } from '../prompt/internalLayersContext.js'
import { listInternalLayers, type InternalLayerManifestEntry } from './internalLayers.js'
import { isLibraryEnabled } from './libraryDb.js'
import { countyLabel, countyNearPoint } from './placeFetch.js'
import { renderPaneContext, validViewport, type PaneContext } from './viewContext.js'

/**
 * The asynchronous half of "what they are looking at" (P14-3, MW-6).
 *
 * `viewContext.ts` is the type, the caps and the pure renderer; this file is
 * the one place that turns the POINTERS a client sends into the prose the
 * renderer needs — a GEOID into a county name, a camera into the county it
 * is pointed at. That split is rule 1 of `viewContext.ts` made structural:
 * the renderer cannot take a name from a request because it has no way to
 * look one up, and this file cannot invent one because every lookup it makes
 * is against a registry the server owns.
 *
 * It lives beside the renderer rather than in a route because the eval
 * harness builds the same block for a case's `situation`, and because three
 * surfaces now share it (`routes/libraryChat.ts`, `services/haiku.ts` for
 * `POST /api/chat`, `services/askKb.ts` for `POST /api/library/ask`).
 */

// The type and the renderer are re-exported so a caller needs one import for
// the whole feature, and so the half-dozen call sites that predate MW-6 did
// not have to move when the renderer did. `viewContext.ts` is where they are
// defined and where their rules are written down.
export { renderPaneContext, validViewport, MAX_ENTITY_LABEL } from './viewContext.js'
export type { PaneContext, RenderViewOptions, ViewportPoint } from './viewContext.js'

export interface SituationOptions {
  /**
   * Whether this request carries an internal user — the LIBRARY chat and
   * `/ask` are internal-only and pass `true`; the public map passes
   * `!!res.locals.internalUser`, because the same route serves logged-out
   * readers. Required rather than defaulted so that every surface answers
   * the question out loud (MW-6).
   */
  internal: boolean
  /**
   * The internal layer manifest, when the caller has already read it. The
   * public map's route reads it for its own prompt, and one request should
   * not read it twice.
   */
  layers?: InternalLayerManifestEntry[]
}

/**
 * The block for one request's view, with every name looked up here.
 *
 * The caller hands over pointers (layer ids, a GEOID, a label's layer, a
 * centre and a zoom) and this supplies the prose, so nothing a client sends
 * can arrive in the prompt as text of its own choosing.
 */
export async function renderSituation(
  pane: PaneContext | undefined,
  options: SituationOptions,
): Promise<string> {
  if (!pane) return ''
  // Not merely dropped at render time: without the permission there is no
  // reason to read the internal manifest at all, and an anonymous turn on the
  // public map should not touch the library to answer a question about the
  // public map.
  const layers = options.internal
    ? (options.layers ?? (isLibraryEnabled() ? await listInternalLayers().catch(() => []) : []))
    : []

  const geoId = typeof pane.county?.geoId === 'string' ? pane.county.geoId : ''
  const countyName = /^\d{5}$/.test(geoId) ? await countyLabel(geoId).catch(() => '') : ''

  // The same verdict the renderer will reach, so a camera that does not
  // validate costs no lookup.
  const viewport = validViewport(pane.viewport)
  const viewportCounty = viewport ? await countyNearPoint(viewport.lng, viewport.lat).catch(() => '') : ''

  return renderPaneContext(pane, layers, { internal: options.internal, countyName, viewportCounty })
}

/**
 * RF-4: the held layers as the library chat's prompt carries them — one line
 * per dataset, read once per turn. '' when the library is off or holds none.
 * The route and the eval harness both call this, so the eval reads what
 * production reads.
 */
export async function chatLayersContext(): Promise<string> {
  if (!isLibraryEnabled()) return ''
  return renderInternalLayersContext(await listInternalLayers().catch(() => []))
}
