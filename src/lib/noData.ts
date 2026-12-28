/**
 * An area the map draws and a layer says nothing about.
 *
 * Connecticut is the loud case: the county outlines carry its eight counties
 * and most of the county data is published for the nine planning regions that
 * replaced them in 2022, so there is nothing true to colour them with. But
 * every layer has some, and all of them get the same treatment: a hatch on the
 * map, the same hatch in the legend, and one sentence on hover.
 *
 * Which areas those are is `MapLayerState.noData`; this is the rule it applies
 * to one value, and what "no data" looks and reads like.
 */

import { LAYER_REGISTRY } from '@/config/layerRegistry'
import { readCountyValue } from '@/lib/missingValues'

export const NO_DATA_SENTENCE = 'No data for this area in this layer'

/**
 * A county's value in a layer as the layer means it: the number (or the
 * category), or `undefined` when the layer says nothing about the county.
 *
 * This is the ONE reading. The map's "No data" state, the county's numbers
 * and the scoring all go through it, so a county cannot be hatched on the map
 * and scored as the worst in the ranking, or the other way round. The rule
 * lives on the layer (`LayerDefinition.missing`), public or held; a layer that
 * declares none reads plainly: 0 is a value, absent is no data.
 *
 * `inCoverage` is whether the map draws the county, which the map's own
 * counties are by construction. `geoId` is what a dataset that covers part of
 * the country is checked against; without it such a layer's absent county
 * stays no data.
 */
export function countyValueOf(
  layerId: string,
  raw: unknown,
  inCoverage = true,
  geoId?: string,
): number | string | undefined {
  return readCountyValue(LAYER_REGISTRY[layerId]?.missing, raw, geoId, inCoverage)
}

/** Does this layer say anything about this area? */
export function hasCountyValue(layerId: string, raw: unknown, geoId?: string): boolean {
  return countyValueOf(layerId, raw, true, geoId) !== undefined
}

/** The county fill under the hatch, faint enough that a layer covering a third
 *  of the country does not turn the rest of it into the picture. */
export const NO_DATA_FILL: [number, number, number, number] = [190, 190, 190, 0.45]
const STROKE = [150, 150, 150] as const

/** The hatch as the legend draws it. */
export const NO_DATA_SWATCH =
  `repeating-linear-gradient(135deg, rgb(${STROKE.join(', ')}) 0 1px, rgb(226, 226, 226) 1px 5px)`

/** The hatch as a tile for the map, clear between the strokes. One diagonal,
 *  so it joins up with itself. */
export function noDataPattern(size = 14, stroke = 2): { width: number; height: number; data: Uint8ClampedArray } {
  const data = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if ((x + y) % size < stroke) data.set([...STROKE, 200], (y * size + x) * 4)
    }
  }
  return { width: size, height: size, data }
}
