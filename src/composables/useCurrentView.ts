/**
 * One current-view context for Ask and chat (MW-6).
 *
 * Three surfaces answer questions beside a map — the public map's Ask bar, the
 * dataset/layer Ask box, and the library chat's pane — and before this each
 * knew a different amount about what was on screen. The public map's Ask bar
 * sent threshold filters and nothing else; the Ask box sent nothing at all;
 * only the chat page sent a pane context, and only while its own pane was
 * open. So "what am I looking at?" had three different answers depending on
 * which box the question went into, and `this` had no referent in two of them.
 *
 * This is the client half of `server/src/services/viewContext.ts`: one shape,
 * built once, from whatever `MapState` the host already owns.
 *
 * **Everything here is a pointer.** Layer ids, a GEOID, two-letter state
 * codes — the server resolves each against its own registry and drops what it
 * cannot name, which is why no host sends names. The one exception is a
 * record's `label`, which has no registry behind it; the server cleans, clips
 * and quotes it, and renders it only when its layer id resolves.
 *
 * **It reads the host's state; it never makes its own.** A second
 * `useMapState()` would be a second map's worth of selections, and `MapCanvas`
 * watches its `layers`/`query` objects by identity for its whole lifetime.
 * Hosts pass the instance they already have:
 *
 *   const currentView = useCurrentView(map.state, { focus: map.focus })
 *   // <AskBox :view="currentView.view.value"
 *   //         :context-summary="currentView.summary.value" />
 *
 * `buildPaneContext` and `describeCurrentView` are the pure halves, exported
 * so a host that is already computing this in a function of its own can adopt
 * them without a composable — `ChatView.paneContext()` is the one that should
 * (see its note in the MW-6 report).
 */
import { computed, type ComputedRef, type Ref } from 'vue'
import type { MapState } from '@/composables/useMapState'
import type { MapFocus, MapOrigin } from '@/lib/mapDeepLinks'
import type { PaneContext } from '@/lib/libraryChat'
import { LAYER_REGISTRY } from '@/config/layerRegistry'

/**
 * What this needs from a map: which layers are on, and what is ranked and
 * filtered. A `MapState` satisfies it; declaring the two halves rather than
 * the whole composable's return keeps a test (and a future caller holding
 * only the two prop objects `MapPane` takes) from having to build the rest.
 */
export type CurrentViewState = Pick<MapState, 'layers' | 'query'>

/** The three things a host knows that its `MapState` does not. */
export interface CurrentViewExtras {
  /**
   * MW-2's focused record, when the host opened its pane on one
   * (`useShowOnMap().focus`). It wins over `activeEntity`: it is what the
   * reader asked for, and it is set before the canvas has the features to
   * resolve a click against.
   */
  focus?: Ref<MapFocus | null>
  /** The GEOID of the county the reader has open, which is a host's own
   *  business — `Map.vue`'s inspect rail, a pane's county click. */
  county?: Ref<string | null>
  /** MW-3's origin: the library page this map was opened from. A getter, so a
   *  host can compute it from its own route without a ref. */
  origin?: () => MapOrigin | null
}

export interface CurrentView {
  /** What to send. Null when there is nothing on screen to say. */
  view: ComputedRef<PaneContext | null>
  /** The same thing as a short human line, for a placeholder. Empty when
   *  `view` has nothing in it worth naming. */
  summary: ComputedRef<string>
}

/** The geometries whose features are RECORDS a reader can have open. A state
 *  polygon is a region, not a record, and its popup is a region's detail. */
const RECORD_GEOMETRIES = new Set(['point', 'line'])

/**
 * The focused record, or null.
 *
 * `activeEntity` is `{ layerId, index }` — an index into a collection that
 * arrives over the network — so resolving it to a label means asking the
 * collection that is loaded right now. Nothing loaded, index past the end, a
 * feature with no `_label`: all of them are "no record open", which is the
 * honest answer and not an error.
 */
function focusedEntity(state: CurrentViewState, extras: CurrentViewExtras): MapFocus | null {
  const focus = extras.focus?.value
  if (focus?.layerId && focus.label) return { layerId: focus.layerId, label: focus.label }

  const active = state.layers.activeEntity.value
  if (!active) return null
  const collection = state.layers.pointData.value[active.layerId]
  if (!collection || !RECORD_GEOMETRIES.has(collection.geometry)) return null
  const label = String(collection.features[active.index]?.properties?._label ?? '').trim()
  return label ? { layerId: active.layerId, label } : null
}

/** Every layer id on the map, drawn geometries first — the order the summary
 *  reads them in, and the order `PaneLens` names them in. */
function layerIds(state: CurrentViewState): string[] {
  const { layers } = state
  return [
    ...layers.points.value,
    ...layers.demographic.value,
    ...layers.economic.value,
    ...layers.housing.value,
    ...layers.equity.value,
    ...layers.transportation.value,
    ...layers.internal.value,
  ]
}

/**
 * What the map is showing, as the server's `PaneContext`, or null.
 *
 * Pure: a host can call this directly from a function it already has. The
 * fields and their shapes are `ChatView.paneContext()`'s, which this replaces
 * — including the one-shape-for-the-model rule for filters, where a threshold
 * is a floor, a ceiling, or both whatever operator produced it.
 */
export function buildPaneContext(
  state: CurrentViewState,
  extras: CurrentViewExtras = {},
): PaneContext | null {
  const { layers, query } = state
  const ids = layerIds(state)
  const entity = focusedEntity(state, extras)
  const camera = layers.viewport.value
  const geoId = extras.county?.value ?? null
  const county = geoId ? { geoId } : null

  // Nothing on the map, no record open, no camera and no county is a screen
  // with nothing to say — and the turn then carries no situational block at
  // all, rather than an empty one.
  if (!ids.length && !entity && !camera && !county) return null

  const weights = query.weights.value
  const origin = extras.origin?.() ?? null
  return {
    layers: ids.map(id => ({ id, weight: weights[id] })),
    filters: query.filters.value.map(filter => ({
      layerId: filter.layerId,
      ...(filter.operator === 'less_than' ? { max: filter.value } : { min: filter.value }),
      ...(filter.operator === 'between' && filter.max !== undefined ? { max: filter.max } : {}),
    })),
    states: [...query.regionStates.value],
    limit: query.limit.value,
    county,
    entity,
    // Copied rather than handed over: the canvas rewrites this on every
    // `moveend`, and a context already sent should not change afterwards.
    viewport: camera ? { center: [camera.center[0], camera.center[1]], zoom: camera.zoom } : null,
    ...(origin ? { origin } : {}),
  }
}

/**
 * A layer's own name, or '' when nothing on this map knows it yet.
 *
 * Dropped rather than guessed at: an internal id resolves only once the
 * manifest has landed, and `internal-data-centers` is not a thing to write in
 * a sentence a reader is about to read. One tick of a shorter line beats a
 * placeholder with a layer id in it.
 */
function layerName(state: CurrentViewState, id: string): string {
  const { layers } = state
  return (
    layers.pointDefinitions.value.find(l => l.id === id)?.name ??
    layers.internalDefinitions.value.find(l => l.id === id)?.name ??
    LAYER_REGISTRY[id]?.name ??
    ''
  )
}

/**
 * A layer's name as it reads mid-sentence.
 *
 * Layer names are Title Case ("Median Home Value"), and a placeholder is
 * prose. Lower-casing word by word, and leaving alone any word that carries
 * capitals of its own, is what keeps "FracTracker" and "BLO" themselves while
 * "Median Home Value" becomes "median home value".
 */
function speakable(name: string): string {
  return name
    .split(/\s+/)
    .map(word => (/[A-Z]/.test(word.slice(1)) ? word : word.toLowerCase()))
    .join(' ')
}

/** "a", "a and b", "a, b and c" — the same list voice `describeRead` uses. */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * One short line naming what is on the map, for a placeholder.
 *
 * Pure, and empty when there is nothing to name — which is what puts a
 * sender's generic placeholder back rather than inviting a question about a
 * blank map.
 */
export function describeCurrentView(
  state: CurrentViewState,
  extras: CurrentViewExtras = {},
): string {
  const names = layerIds(state)
    .map(id => layerName(state, id))
    .filter(Boolean)
    .map(speakable)
  const line = joinNames(names)
  const entity = focusedEntity(state, extras)
  if (!entity) return line
  return line ? `${line}, or ${entity.label}` : entity.label
}

export function useCurrentView(state: MapState, extras: CurrentViewExtras = {}): CurrentView {
  return {
    view: computed(() => buildPaneContext(state, extras)),
    summary: computed(() => describeCurrentView(state, extras)),
  }
}
