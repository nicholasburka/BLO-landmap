import { describe, it, expect } from 'vitest'
import {
  allInCountyLabel,
  countMeasureId,
  countPhrase,
  countyFilterChipLabel,
  defaultRollupOf,
  drawnViewLabel,
  isCountMeasure,
  isRollupMeasure,
  parentIdOf,
  rollupNoun,
  rollupTooltipLine,
  rollupsOf,
  type RollupLike,
} from '@/lib/rollupMeasures'

/**
 * RU-3's reading of RU-2's measures.
 *
 * The server publishes a point layer's per-county numbers as measures of the
 * same dataset; everything the UI then does with them is here, and all of it
 * is pure — which is why the row, the tooltip, the popup and the chip cannot
 * drift apart about what a roll-up is or what it is called.
 */

const POINTS: RollupLike = { id: 'internal-hospitals', name: 'Hospitals' }
const COUNT: RollupLike = {
  id: 'internal-hospitals~count',
  name: 'Hospitals per county',
  unit: 'hospitals',
  parent: 'internal-hospitals',
  origin: 'rollup',
}
const PER_10K: RollupLike = {
  id: 'internal-hospitals~per_10k',
  name: 'Hospitals per 10,000 residents',
  unit: 'per 10,000 residents',
  parent: 'internal-hospitals',
  origin: 'rollup',
}
const SUM_BEDS: RollupLike = {
  id: 'internal-hospitals~sum_beds',
  name: 'Hospital beds per county',
  unit: 'beds',
  parent: 'internal-hospitals',
  origin: 'rollup',
}
/** DW-1's kind of measure: a column of a county TABLE, not a roll-up. */
const MEASURE: RollupLike = {
  id: 'internal-cejst~pct_pop_climate',
  name: 'Climate change burden',
  parent: 'internal-cejst',
  origin: 'dataset',
}

const DEFS = [POINTS, SUM_BEDS, COUNT, PER_10K, MEASURE]

describe('telling a roll-up from everything else', () => {
  it('is a roll-up only when it has a parent AND says so', () => {
    expect(isRollupMeasure(COUNT)).toBe(true)
    expect(isRollupMeasure(PER_10K)).toBe(true)
    // A county table's own measure is a measure, not a roll-up: nothing was
    // counted into a county to make it.
    expect(isRollupMeasure(MEASURE)).toBe(false)
    expect(isRollupMeasure(POINTS)).toBe(false)
    expect(isRollupMeasure(null)).toBe(false)
  })

  /** The contract calls `origin` an open string: this bundle can meet a newer
   *  server, and a word it has not heard of must not read as "a roll-up". */
  it('treats an unknown origin as not a roll-up rather than throwing', () => {
    expect(isRollupMeasure({ ...COUNT, origin: 'something-new' })).toBe(false)
  })

  it('names the count measure, and recognises it among the others', () => {
    expect(countMeasureId('internal-hospitals')).toBe('internal-hospitals~count')
    expect(isCountMeasure(COUNT)).toBe(true)
    expect(isCountMeasure(PER_10K)).toBe(false)
    expect(isCountMeasure(SUM_BEDS)).toBe(false)
  })

  it('reads the parent off an id for a caller that holds no definition', () => {
    expect(parentIdOf('internal-hospitals~per_10k')).toBe('internal-hospitals')
    expect(parentIdOf('internal-hospitals')).toBe('internal-hospitals')
  })
})

describe('a drawn layer’s roll-ups', () => {
  it('gathers them in the manifest’s own order', () => {
    expect(rollupsOf(DEFS, 'internal-hospitals').map(d => d.id)).toEqual([
      'internal-hospitals~sum_beds',
      'internal-hospitals~count',
      'internal-hospitals~per_10k',
    ])
  })

  it('opens on the COUNT, whatever order the manifest lists them in', () => {
    // "How many are here" is the question a reader looking at a field of dots
    // is asking, so it is the one the switch answers first.
    expect(defaultRollupOf(DEFS, 'internal-hospitals')?.id).toBe('internal-hospitals~count')
  })

  it('falls back to the first roll-up when there is no count', () => {
    expect(defaultRollupOf([POINTS, SUM_BEDS], 'internal-hospitals')?.id).toBe(
      'internal-hospitals~sum_beds',
    )
  })

  it('is null for a layer with no roll-ups — which gets no switch at all', () => {
    expect(defaultRollupOf(DEFS, 'internal-transmission')).toBeNull()
    expect(rollupsOf(DEFS, 'internal-transmission')).toEqual([])
  })

  it('takes the noun from the count measure’s unit', () => {
    expect(rollupNoun(DEFS, 'internal-hospitals')).toBe('hospitals')
    expect(rollupNoun(DEFS, 'internal-transmission')).toBe('')
  })
})

describe('the county tooltip’s line', () => {
  const noun = 'hospitals'

  it('reads "14 hospitals · show them" for the count', () => {
    expect(rollupTooltipLine({ value: 14, formatted: '14', isCount: true, count: 14, noun })).toBe(
      '14 hospitals · show them',
    )
  })

  it('adds the count to a rate, when the count is already loaded', () => {
    expect(
      rollupTooltipLine({ value: 3.2, formatted: '3.2 per 10,000', isCount: false, count: 14, noun }),
    ).toBe('3.2 per 10,000 · 14 hospitals · show them')
  })

  it('says just the value when the count measure is not loaded', () => {
    // A tooltip may not issue a request, and "3.2 per 10,000" is true on its
    // own.
    expect(
      rollupTooltipLine({ value: 3.2, formatted: '3.2 per 10,000', isCount: false, count: null, noun }),
    ).toBe('3.2 per 10,000 · show them')
  })

  /** Nick, 2026-12-09: *"important that blank is not zero"*. */
  it('says "no data" for a county the roll-up does not cover', () => {
    expect(rollupTooltipLine({ value: undefined, formatted: '?', isCount: true, noun })).toBe('no data')
    expect(rollupTooltipLine({ value: null, formatted: '?', isCount: false, count: 3, noun })).toBe(
      'no data',
    )
  })

  it('reads a true zero as a number, not as no data', () => {
    expect(rollupTooltipLine({ value: 0, formatted: '0', isCount: true, count: 0, noun })).toBe(
      '0 hospitals · show them',
    )
  })

  it('does not write "1 hospitals"', () => {
    expect(countPhrase(1, 'hospitals')).toBe('1 hospital')
    expect(countPhrase(2, 'hospitals')).toBe('2 hospitals')
    expect(countPhrase(1400, 'hospitals')).toBe('1,400 hospitals')
    // Nothing says what is being counted: the number alone, rather than a
    // sentence about our rendering ("1,400 points").
    expect(countPhrase(1400, '')).toBe('1,400')
  })
})

describe('the words on the popup link and the chip', () => {
  it('names the count and the county on the reverse link', () => {
    expect(allInCountyLabel(14, 'Shelby County, TN')).toBe('all 14 in Shelby County, TN')
  })

  it('still offers the way to the county view with no count in hand', () => {
    expect(allInCountyLabel(null, 'Shelby County, TN')).toBe('all in Shelby County, TN')
  })

  it('names the layer and the county on the chip', () => {
    expect(countyFilterChipLabel('Hospitals', 'Shelby County, TN')).toBe('Hospitals in Shelby County, TN')
    // A trailing publisher parenthetical is the catalog's, not the reader's.
    expect(countyFilterChipLabel('Hospitals (HIFLD)', 'Shelby County, TN')).toBe('Hospitals in Shelby County, TN')
    expect(countyFilterChipLabel('Data centers (FracTracker)', 'Loudoun County, VA')).toBe('Data centers in Loudoun County, VA')
  })
})

describe('the switch’s first label', () => {
  it('says what the layer actually draws', () => {
    expect(drawnViewLabel('point')).toBe('Points')
    expect(drawnViewLabel('line')).toBe('Lines')
    expect(drawnViewLabel(undefined)).toBe('Points')
  })
})
