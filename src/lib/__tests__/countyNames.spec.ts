import { describe, it, expect } from 'vitest'
import {
  COUNTY_SUFFIX_BY_LSAD,
  PLACES_WITHOUT_GEOMETRY,
  countyLabelFor,
  countyNameFor,
  countySuffixForLsad,
  normalizeGeoId,
  stateAbbrForGeoId,
  withCountySuffix,
} from '../countyNames'

/**
 * DP-A9.1, from the live walkthrough. Each case below is something that was
 * on Nick's screen: a FIPS code where a place name belonged, and a Louisiana
 * parish wearing Alaska's word for one.
 */
describe('the suffix a county takes', () => {
  it('reads Louisiana as Parish, not Borough (the "Acadia Borough, LA" bug)', () => {
    // Every LA county polygon in the shipped geometry carries LSAD 15.
    expect(countySuffixForLsad('15')).toBe('Parish')
    expect(withCountySuffix('Acadia', '15')).toBe('Acadia Parish')
    expect(countyLabelFor('22001', withCountySuffix('Acadia', '15'))).toBe('Acadia Parish, LA')
  })

  it('reads Puerto Rico as Municipio and Virginia\'s cities in lower case', () => {
    expect(withCountySuffix('Aguada', '13')).toBe('Aguada Municipio')
    expect(countyLabelFor('72003', withCountySuffix('Aguada', '13'))).toBe('Aguada Municipio, PR')
    expect(withCountySuffix('Lynchburg', '25')).toBe('Lynchburg city')
  })

  it('keeps Alaska\'s four words apart', () => {
    expect(withCountySuffix('Juneau', '03')).toBe('Juneau City and Borough')
    expect(withCountySuffix('Denali', '04')).toBe('Denali Borough')
    expect(withCountySuffix('Nome', '05')).toBe('Nome Census Area')
    expect(withCountySuffix('Anchorage', '12')).toBe('Anchorage Municipality')
  })

  it('adds nothing where Census adds nothing', () => {
    expect(withCountySuffix('District of Columbia', '00')).toBe('District of Columbia')
    expect(withCountySuffix('Carson City', '00')).toBe('Carson City')
  })

  it('guesses County for a code it has never seen, and never doubles a suffix', () => {
    expect(countySuffixForLsad('99')).toBe('County')
    expect(countySuffixForLsad(undefined)).toBe('County')
    // The county datasets ship full names; the geometry ships bare ones, and
    // both reach this function.
    expect(withCountySuffix('Livingston Parish', '15')).toBe('Livingston Parish')
    expect(withCountySuffix('Fulton County', '06')).toBe('Fulton County')
    expect(withCountySuffix('', '06')).toBe('')
  })

  it('covers every LSAD code the shipped geometry uses', () => {
    for (const code of ['00', '03', '04', '05', '06', '12', '13', '15', '25']) {
      expect(COUNTY_SUFFIX_BY_LSAD, code).toHaveProperty(code)
    }
  })
})

describe('the places with no polygon', () => {
  it('names American Samoa, Guam, the Marianas and the Virgin Islands', () => {
    expect(countyNameFor('60010')).toBe('Eastern District')
    expect(countyLabelFor('60010', countyNameFor('60010'))).toBe('Eastern District, AS')
    expect(countyLabelFor('60050', countyNameFor('60050'))).toBe('Western District, AS')
    expect(countyLabelFor('66010', countyNameFor('66010'))).toBe('Guam, GU')
    expect(countyLabelFor('69100', countyNameFor('69100'))).toBe('Rota, MP')
    expect(countyLabelFor('69110', countyNameFor('69110'))).toBe('Saipan, MP')
    expect(countyLabelFor('78030', countyNameFor('78030'))).toBe('St. Thomas, VI')
  })

  it('names the two Alaska census areas and the nine Connecticut planning regions', () => {
    expect(countyNameFor('02063')).toBe('Chugach Census Area')
    expect(countyNameFor('09110')).toBe('Capitol Planning Region')
    const connecticut = Object.keys(PLACES_WITHOUT_GEOMETRY).filter(id => id.startsWith('09'))
    expect(connecticut).toHaveLength(9)
  })
})

describe('countyNameFor — which source wins', () => {
  const feature = { NAME: 'Acadia', LSAD: '15' }

  it('prefers what a dataset called it', () => {
    expect(countyNameFor('22001', 'Acadia Parish', feature)).toBe('Acadia Parish')
    // Blank and whitespace are not an answer.
    expect(countyNameFor('22001', '   ', feature)).toBe('Acadia Parish')
    expect(countyNameFor('22001', null, feature)).toBe('Acadia Parish')
  })

  it('falls through polygon, then table, then the GEOID itself', () => {
    expect(countyNameFor('22001', null, feature)).toBe('Acadia Parish')
    expect(countyNameFor('69100', null, null)).toBe('Rota')
    // In no dataset, no geometry and no table: printing the code is then the
    // honest answer rather than a bug.
    expect(countyNameFor('99999', null, null)).toBe('99999')
  })

  it('pads a GEOID a CSV dropped the leading zero from', () => {
    expect(normalizeGeoId(2063)).toBe('02063')
    expect(countyNameFor(2063)).toBe('Chugach Census Area')
  })
})

describe('countyLabelFor', () => {
  it('appends the state only when the name is a name', () => {
    expect(countyLabelFor('13121', 'Fulton County')).toBe('Fulton County, GA')
    // An unresolved GEOID must not be dressed up as a place.
    expect(countyLabelFor('60020', '60020')).toBe('60020')
    expect(countyLabelFor('99999', '99999')).toBe('99999')
    expect(countyLabelFor('99999', '')).toBe('99999')
  })

  it('knows the territories\' state codes', () => {
    expect(stateAbbrForGeoId('60010')).toBe('AS')
    expect(stateAbbrForGeoId('66010')).toBe('GU')
    expect(stateAbbrForGeoId('69100')).toBe('MP')
    expect(stateAbbrForGeoId('72003')).toBe('PR')
    expect(stateAbbrForGeoId('78030')).toBe('VI')
    expect(stateAbbrForGeoId('statistics')).toBe('')
  })
})
