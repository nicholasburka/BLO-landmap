import { describe, it, expect } from 'vitest'
import { countyValueOf, hasCountyValue, noDataPattern } from '../noData'
import { LAYER_REGISTRY } from '@/config/layerRegistry'

describe('hasCountyValue', () => {
  it('is a value, zero included', () => {
    expect(hasCountyValue('pct_Black', 12.4)).toBe(true)
    expect(hasCountyValue('pct_Black', 0)).toBe(true)
    expect(hasCountyValue('internal-hospitals~count', 0)).toBe(true)
    expect(hasCountyValue('commute_time', '30 to 34 minutes')).toBe(true)
  })

  it('is not a blank', () => {
    for (const raw of [undefined, null, '', NaN]) expect(hasCountyValue('pct_Black', raw)).toBe(false)
  })

  it('reads 0 as not reported in the files that write it that way', () => {
    expect(hasCountyValue('avg_weekly_wage', 0)).toBe(false)
    expect(hasCountyValue('median_income_by_race', 0)).toBe(false)
  })

  it('reads a county missing from the site counts as none, not as unknown', () => {
    expect(hasCountyValue('contamination', undefined)).toBe(true)
  })
})

describe('the rule is the layer’s own (LayerDefinition.missing)', () => {
  it('is declared on the layer, not kept in a list here', () => {
    expect(LAYER_REGISTRY.contamination.missing).toMatchObject({ absent: 'zero' })
    expect(LAYER_REGISTRY.avg_weekly_wage.missing).toMatchObject({ zero: 'not_reported' })
    expect(LAYER_REGISTRY.median_income_by_race.missing).toMatchObject({ zero: 'not_reported' })
    expect(LAYER_REGISTRY.median_home_value.missing).toMatchObject({ zero: 'not_reported' })
  })

  it('leaves a rate of 0% a real value: no household in poverty is something a county can report', () => {
    expect(LAYER_REGISTRY.poverty_by_race.missing).toBeUndefined()
    expect(LAYER_REGISTRY.homeownership_by_race.missing).toBeUndefined()
    expect(countyValueOf('poverty_by_race', 0)).toBe(0)
    expect(countyValueOf('homeownership_by_race', 0)).toBe(0)
  })

  it('gives the value the layer means: 0 for a county the site counts leave out, nothing for a $0 wage', () => {
    expect(countyValueOf('contamination', undefined)).toBe(0)
    expect(countyValueOf('contamination', 12)).toBe(12)
    expect(countyValueOf('avg_weekly_wage', 0)).toBeUndefined()
    expect(countyValueOf('avg_weekly_wage', 950)).toBe(950)
  })

  it('reads "absent means 0" only for a county the file could have listed', () => {
    expect(countyValueOf('contamination', undefined, false)).toBeUndefined()
    expect(hasCountyValue('contamination', undefined)).toBe(true)
  })

  it('reads a layer the registry does not know plainly', () => {
    expect(countyValueOf('internal-anything', 0)).toBe(0)
    expect(countyValueOf('internal-anything', undefined)).toBeUndefined()
  })
})

it('draws a hatch that joins up with itself', () => {
  const { width, height, data } = noDataPattern(8, 2)
  const inked = (x: number, y: number) => data[((y % height) * width + (x % width)) * 4 + 3] > 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) expect(inked(x + 1, y)).toBe(inked(x, y + 1))
  }
  expect(inked(0, 0)).toBe(true)
  expect(inked(4, 0)).toBe(false)
})
