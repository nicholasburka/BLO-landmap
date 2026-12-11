#!/usr/bin/env node
/**
 * Build a lightweight county lookup index from the counties GeoJSON.
 *
 * Output: public/datasets/geographic/county-lookup.json
 * Shape: [{ geoId, name, baseName, stateName, stateAbbr }]
 *
 * DP-A9.1. The `name` this writes is what the chat tool, the address search,
 * the public layer tables, the comparison and the set page's county table
 * all print — so the two mistakes in the LSAD table below were a geography
 * error with six surfaces. It had Louisiana's code (15) as *Borough* and
 * Puerto Rico's (13) as *Parish*, which is how "Acadia Borough, LA" got on
 * screen. The runtime owner of this rule is `src/lib/countyNames.ts`
 * (`withCountySuffix`); this table mirrors it because a build script cannot
 * import TypeScript. If one moves, move both — `countyNames.spec.ts` pins
 * the codes.
 */

const fs = require('fs')
const path = require('path')

const FIPS_TO_STATE = {
  '01': { name: 'Alabama', abbr: 'AL' },
  '02': { name: 'Alaska', abbr: 'AK' },
  '04': { name: 'Arizona', abbr: 'AZ' },
  '05': { name: 'Arkansas', abbr: 'AR' },
  '06': { name: 'California', abbr: 'CA' },
  '08': { name: 'Colorado', abbr: 'CO' },
  '09': { name: 'Connecticut', abbr: 'CT' },
  '10': { name: 'Delaware', abbr: 'DE' },
  '11': { name: 'District of Columbia', abbr: 'DC' },
  '12': { name: 'Florida', abbr: 'FL' },
  '13': { name: 'Georgia', abbr: 'GA' },
  '15': { name: 'Hawaii', abbr: 'HI' },
  '16': { name: 'Idaho', abbr: 'ID' },
  '17': { name: 'Illinois', abbr: 'IL' },
  '18': { name: 'Indiana', abbr: 'IN' },
  '19': { name: 'Iowa', abbr: 'IA' },
  '20': { name: 'Kansas', abbr: 'KS' },
  '21': { name: 'Kentucky', abbr: 'KY' },
  '22': { name: 'Louisiana', abbr: 'LA' },
  '23': { name: 'Maine', abbr: 'ME' },
  '24': { name: 'Maryland', abbr: 'MD' },
  '25': { name: 'Massachusetts', abbr: 'MA' },
  '26': { name: 'Michigan', abbr: 'MI' },
  '27': { name: 'Minnesota', abbr: 'MN' },
  '28': { name: 'Mississippi', abbr: 'MS' },
  '29': { name: 'Missouri', abbr: 'MO' },
  '30': { name: 'Montana', abbr: 'MT' },
  '31': { name: 'Nebraska', abbr: 'NE' },
  '32': { name: 'Nevada', abbr: 'NV' },
  '33': { name: 'New Hampshire', abbr: 'NH' },
  '34': { name: 'New Jersey', abbr: 'NJ' },
  '35': { name: 'New Mexico', abbr: 'NM' },
  '36': { name: 'New York', abbr: 'NY' },
  '37': { name: 'North Carolina', abbr: 'NC' },
  '38': { name: 'North Dakota', abbr: 'ND' },
  '39': { name: 'Ohio', abbr: 'OH' },
  '40': { name: 'Oklahoma', abbr: 'OK' },
  '41': { name: 'Oregon', abbr: 'OR' },
  '42': { name: 'Pennsylvania', abbr: 'PA' },
  '44': { name: 'Rhode Island', abbr: 'RI' },
  '45': { name: 'South Carolina', abbr: 'SC' },
  '46': { name: 'South Dakota', abbr: 'SD' },
  '47': { name: 'Tennessee', abbr: 'TN' },
  '48': { name: 'Texas', abbr: 'TX' },
  '49': { name: 'Utah', abbr: 'UT' },
  '50': { name: 'Vermont', abbr: 'VT' },
  '51': { name: 'Virginia', abbr: 'VA' },
  '53': { name: 'Washington', abbr: 'WA' },
  '54': { name: 'West Virginia', abbr: 'WV' },
  '55': { name: 'Wisconsin', abbr: 'WI' },
  '56': { name: 'Wyoming', abbr: 'WY' },
  // DP-A9.1: the territories the shipped geometry actually carries. Puerto
  // Rico's 78 municipios have polygons and were being dropped here, so
  // every surface reading this file printed their FIPS codes. The others
  // are listed for the day their geometry arrives; a state with no features
  // simply contributes no rows.
  '60': { name: 'American Samoa', abbr: 'AS' },
  '66': { name: 'Guam', abbr: 'GU' },
  '69': { name: 'Northern Mariana Islands', abbr: 'MP' },
  '72': { name: 'Puerto Rico', abbr: 'PR' },
  '78': { name: 'U.S. Virgin Islands', abbr: 'VI' },
}

// Census LSAD (legal/statistical area description) -> the suffix the name
// takes. Mirrors COUNTY_SUFFIX_BY_LSAD in src/lib/countyNames.ts.
const LSAD_SUFFIX = {
  '00': '', // District of Columbia, Carson City — no suffix at all
  '03': 'City and Borough', // Alaska
  '04': 'Borough', // Alaska
  '05': 'Census Area', // Alaska
  '06': 'County',
  '10': 'Island',
  '12': 'Municipality', // Alaska
  '13': 'Municipio', // Puerto Rico
  '15': 'Parish', // Louisiana
  '20': 'city',
  '25': 'city', // Virginia's independent cities, lower case per Census
}

const GEOJSON_PATH = path.join(__dirname, '..', 'public', 'datasets', 'geographic', 'counties.geojson')
const OUTPUT_PATH = path.join(__dirname, '..', 'public', 'datasets', 'geographic', 'county-lookup.json')

console.log('Reading counties GeoJSON...')
const raw = fs.readFileSync(GEOJSON_PATH, 'utf8')
const data = JSON.parse(raw)

console.log(`Processing ${data.features.length} features...`)
const lookup = []
let skipped = 0

for (const feature of data.features) {
  const props = feature.properties
  const stateFips = props.STATEFP
  const stateInfo = FIPS_TO_STATE[stateFips]

  // A FIPS prefix this table has never heard of is not a place we can name.
  if (!stateInfo) {
    skipped++
    continue
  }

  const lsad = props.LSAD || '06'
  const suffix = LSAD_SUFFIX[lsad] !== undefined ? LSAD_SUFFIX[lsad] : 'County'
  const baseName = props.NAME
  // Some names already carry their suffix. Match the whole trailing WORD,
  // not a substring: `includes('city')` would read "Cityton" as already
  // suffixed (same rule as withCountySuffix in src/lib/countyNames.ts).
  const already = suffix && new RegExp(`(^|\\s)${suffix}$`, 'i').test(baseName)
  const fullName = suffix && !already ? `${baseName} ${suffix}` : baseName

  lookup.push({
    geoId: props.GEOID,
    name: fullName.trim(),
    baseName: baseName,
    stateName: stateInfo.name,
    stateAbbr: stateInfo.abbr,
  })
}

console.log(`Built lookup with ${lookup.length} counties (skipped ${skipped} features with an unknown state FIPS)`)

fs.writeFileSync(OUTPUT_PATH, JSON.stringify(lookup))
const sizeKb = (fs.statSync(OUTPUT_PATH).size / 1024).toFixed(1)
console.log(`Wrote ${OUTPUT_PATH} (${sizeKb} KB)`)
