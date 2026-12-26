import { describe, it, expect } from 'vitest'
import { hasCountyValue, noDataPattern } from '../noData'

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

it('draws a hatch that joins up with itself', () => {
  const { width, height, data } = noDataPattern(8, 2)
  const inked = (x: number, y: number) => data[((y % height) * width + (x % width)) * 4 + 3] > 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) expect(inked(x + 1, y)).toBe(inked(x, y + 1))
  }
  expect(inked(0, 0)).toBe(true)
  expect(inked(4, 0)).toBe(false)
})
