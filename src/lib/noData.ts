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

export const NO_DATA_SENTENCE = 'No data for this area in this layer'

/** Files that write 0 for "not reported": nobody's median income is $0. */
const ZERO_IS_NOT_REPORTED: ReadonlySet<string> = new Set([
  'avg_weekly_wage',
  'median_income_by_race',
  'median_home_value',
  'homeownership_by_race',
  'poverty_by_race',
])

/** The site counts list only the counties that have a site in them. */
const ABSENT_IS_ZERO: ReadonlySet<string> = new Set(['contamination'])

/** Does this layer say anything about this area? */
export function hasCountyValue(layerId: string, raw: unknown): boolean {
  if (ABSENT_IS_ZERO.has(layerId)) return true
  if (raw == null || raw === '' || (typeof raw === 'number' && Number.isNaN(raw))) return false
  return !(ZERO_IS_NOT_REPORTED.has(layerId) && Number(raw) === 0)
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
