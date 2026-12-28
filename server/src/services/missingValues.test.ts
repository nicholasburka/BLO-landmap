import { describe, it, expect } from 'vitest'
import {
  DRAWN_COUNTIES,
  MISSING_NOTE_MAX,
  countyValueOf,
  explainCountyValue,
  missingKey,
  missingText,
  rangeOfValues,
  readCountyValues,
  readMissingBlock,
} from './missingValues.js'

const SHELBY = '47157'
const KIDDER = '38043' // drawn
const CT_REGION = '09110' // a 2022 planning region: not drawn

describe('readMissingBlock', () => {
  it('reads the three fields, and cleans and clips the note', () => {
    expect(readMissingBlock({ zero: 'not_reported', absent: 'zero', note: '  One\n  sentence. ' })).toEqual({
      missing: { zero: 'not_reported', absent: 'zero', note: 'One sentence.' },
    })
    const long = readMissingBlock({ note: 'x'.repeat(1000) }) as { missing: { note: string } }
    expect(long.missing.note).toHaveLength(MISSING_NOTE_MAX)
  })

  it('is no rule when there is nothing in it', () => {
    for (const raw of [undefined, null, {}, { zero: null, note: '  ' }]) expect(readMissingBlock(raw)).toEqual({})
  })

  it('names what is wrong, and takes nothing from a half-right block', () => {
    expect(readMissingBlock('zero')).toEqual({ error: 'missing must be an object' })
    expect(readMissingBlock({ zero: 'blank', absent: 'zero' })).toEqual({ error: expect.stringContaining('missing.zero') })
    expect(readMissingBlock({ absent: 0 })).toEqual({ error: expect.stringContaining('missing.absent') })
    expect(readMissingBlock({ note: 7 })).toEqual({ error: expect.stringContaining('missing.note') })
  })

  it('does not take a reach from the manifest: that is the coverage’s to say', () => {
    expect(readMissingBlock({ absent: 'zero', within: ['47'] })).toEqual({ missing: { absent: 'zero' } })
  })
})

describe('the reading', () => {
  it('is plain with no rule', () => {
    expect(countyValueOf(undefined, 0, SHELBY)).toBe(0)
    expect(countyValueOf(undefined, undefined, SHELBY)).toBeUndefined()
    expect(readCountyValues({ [SHELBY]: 0 }, undefined)).toEqual({ [SHELBY]: 0 })
  })

  it('fills a 0 for every drawn county when absence means that, and for no other code', () => {
    const read = readCountyValues({ [SHELBY]: 3 }, { absent: 'zero' })
    expect(read[SHELBY]).toBe(3)
    expect(read[KIDDER]).toBe(0)
    expect(CT_REGION in read).toBe(false)
    expect(Object.keys(read)).toHaveLength(DRAWN_COUNTIES.size)
  })

  it('stops at the places the dataset covers, by state or by county', () => {
    const state = readCountyValues({ [SHELBY]: 3 }, { absent: 'zero', within: ['47'] })
    expect(state['47001']).toBe(0)
    expect(KIDDER in state).toBe(false)
    const county = readCountyValues({ [SHELBY]: 3 }, { absent: 'zero', within: ['47157', '47167'] })
    expect(county).toEqual({ [SHELBY]: 3, '47167': 0 })
    // Narrower than the country with no place named: no county can be shown to be inside.
    expect(readCountyValues({ [SHELBY]: 3 }, { absent: 'zero', within: [] })).toEqual({ [SHELBY]: 3 })
  })

  it('takes a 0 that is no figure out of the column and out of its range', () => {
    const read = readCountyValues({ [SHELBY]: 900, [KIDDER]: 0, '01001': 700 }, { zero: 'not_reported' })
    expect(read).toEqual({ [SHELBY]: 900, '01001': 700 })
    expect(rangeOfValues(read)).toEqual({ min: 700, max: 900 })
  })
})

describe('explainCountyValue', () => {
  it('gives the number 0 with the reason beside it, not a null with an explanation', () => {
    expect(explainCountyValue({ absent: 'zero', note: 'No row means none.' }, undefined, KIDDER)).toEqual({
      value: 0,
      note: 'No row means none.',
    })
  })

  it('says why there is no number: too new a code, or outside what the dataset covers', () => {
    expect(explainCountyValue({ absent: 'zero' }, undefined, CT_REGION)).toMatchObject({
      value: null,
      note: expect.stringContaining('newer than the data'),
    })
    expect(explainCountyValue({ absent: 'zero', within: ['47'] }, undefined, KIDDER)).toMatchObject({
      value: null,
      note: expect.stringContaining('does not cover'),
    })
  })

  it('gives a stored 0 that is no figure as null, and every real number bare', () => {
    expect(explainCountyValue({ zero: 'not_reported' }, 0, SHELBY)).toMatchObject({ value: null, note: expect.any(String) })
    expect(explainCountyValue({ zero: 'not_reported' }, 12, SHELBY)).toEqual({ value: 12 })
    expect(explainCountyValue(undefined, 0, SHELBY)).toEqual({ value: 0 })
  })

  it('uses a layer’s own words for a gap when it has some, and invents none', () => {
    expect(explainCountyValue({ absent: 'no_data', note: 'No air monitor.' }, null, KIDDER)).toEqual({
      value: null,
      note: 'No air monitor.',
    })
    expect(explainCountyValue(undefined, null, KIDDER)).toEqual({ value: null })
  })
})

describe('the rule as text and as part of a version', () => {
  it('says it in words', () => {
    expect(missingText({ absent: 'zero', zero: 'not_reported', note: 'Why.' })).toBe(
      'A county not in the file counts as 0. A stored 0 is no data. Why.',
    )
    expect(missingText({ absent: 'zero', within: ['47'] })).toContain('inside the area this dataset covers')
    expect(missingText(undefined)).toBe('')
  })

  it('versions what can move a number and nothing else', () => {
    expect(missingKey({ absent: 'no_data', zero: 'value', note: 'a' })).toBe('')
    expect(missingKey({ absent: 'zero', note: 'a' })).toBe(missingKey({ absent: 'zero', note: 'b' }))
    expect(missingKey({ absent: 'zero', within: ['47'] })).not.toBe(missingKey({ absent: 'zero' }))
  })
})
