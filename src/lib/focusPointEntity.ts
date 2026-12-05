/**
 * Go to one RECORD of a point layer, by its label (MW-2).
 *
 * This is the half of "Show on map" that a layer id cannot express: not
 * *draw the data centers*, but *draw them and put me on this one*. It was
 * written once, inside `Map.vue`'s `applyMapDeepLink`, for the `?focus=` form
 * of the public map's deep links — so a library pane that wanted the same
 * thing had no way to ask for it, and MW-2's whole point is that the pane
 * replaces that navigation.
 *
 * The wait is the substance. A point layer's features arrive over the network
 * *after* the layer is switched on, and a label can only be matched against
 * features that have landed, so "focus this record" is always a request about
 * data that does not exist yet. `waitForPointData` is the one place that
 * waits; both callers hand it in, and neither duplicates the polling.
 *
 * A label that matches nothing is not an error: a deep link may be older than
 * the data, and the honest answer is the layer drawn without a popup. The
 * boolean says which happened, so a caller can decide whether to try again
 * when more features land.
 */
import type { MapFocus } from '@/lib/mapDeepLinks'
import type { InternalFeatureCollection } from '@/lib/internalLayers'
import type { EntityRef } from '@/lib/entityRail'

/** What this needs from a canvas — both of them already exposed. */
export interface PointFocusHost {
  /** Resolve once this layer's features have landed (or time out to null). */
  waitForPointData: (layerId: string) => Promise<InternalFeatureCollection | null>
  /** Fly to / frame one feature and open its popup. */
  focusEntity: (target: EntityRef) => void
}

/** True when the record was found and focused. */
export async function focusPointByLabel(host: PointFocusHost, focus: MapFocus): Promise<boolean> {
  if (!focus.layerId || !focus.label) return false
  const collection = await host.waitForPointData(focus.layerId)
  const features = collection?.features ?? []
  const index = features.findIndex(feature => feature.properties?._label === focus.label)
  if (index < 0) return false
  host.focusEntity({ layerId: focus.layerId, index })
  return true
}
