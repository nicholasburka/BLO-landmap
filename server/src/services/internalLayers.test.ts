import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * P5-18: internal layer manifest — pure validation + projection. The
 * catalog-backed listing and values endpoints are covered by
 * routes/layers.test.ts against the real app.
 */
const {
  boundsOf,
  parseLayerBlock,
  parseMeasures,
  parseRowSearch,
  projectCountyValues,
  projectPointFeatures,
  pointLayerBounds,
  projectLineFeatures,
  lineLayerBounds,
  parseLinePath,
  projectStateRows,
  projectStateValues,
  stateValuesPayload,
  LAYER_MAX_VALUES,
  LAYER_MAX_FEATURES,
  LAYER_MAX_VERTICES,
  LAYER_MAX_POPUP_CHARS,
} = await import('./internalLayers.js')
const { parseTabular, TabularError } = await import('./libraryTabular.js')

const valid = {
  geometry: 'county',
  geoKey: 'GEOID',
  valueKey: 'score',
  name: 'Target index',
  dataType: 'index',
  unit: '',
  direction: 'higher_better',
  range: { min: 0, max: 100 },
  description: 'Where the plan should look first.',
  source: 'BLO internal',
  year: 2026,
}

describe('parseLayerBlock', () => {
  it('accepts a full block and normalises optional fields', () => {
    const r = parseLayerBlock({ layer: valid })
    expect('block' in r).toBe(true)
    if ('block' in r) {
      expect(r.block).toMatchObject({ geometry: 'county', geoKey: 'GEOID', valueKey: 'score', name: 'Target index', direction: 'higher_better' })
      expect(r.block.range).toEqual({ min: 0, max: 100 })
    }
  })

  it('applies defaults: dataType index, direction higher_better, empty unit/description/source', () => {
    const r = parseLayerBlock({ layer: { geoKey: 'fips', valueKey: 'v', name: 'X' } })
    expect(r).toEqual({
      block: {
        geometry: 'county',
        file: undefined,
        geoKey: 'fips',
        valueKey: 'v',
        name: 'X',
        dataType: 'index',
        unit: '',
        direction: 'higher_better',
        range: null,
        description: '',
        source: '',
        year: '',
      },
    })
  })

  it.each([
    [{}, /no layer block/],
    [{ layer: 'nope' }, /layer block must be an object/],
    [{ layer: { ...valid, geometry: 'point' } }, /latKey/], // a county block re-labelled as point lacks point keys
    [{ layer: { ...valid, geometry: 'line' } }, /pathKey/], // P7-3: a county block re-labelled as line lacks a path column
    [{ layer: { ...valid, geometry: 'polygon' } }, /geometry/],
    [{ layer: { ...valid, geoKey: '' } }, /geoKey/],
    [{ layer: { ...valid, valueKey: 3 } }, /valueKey/],
    [{ layer: { ...valid, name: '   ' } }, /name/],
    [{ layer: { ...valid, dataType: 'money' } }, /dataType/],
    [{ layer: { ...valid, direction: 'up' } }, /direction/],
    [{ layer: { ...valid, range: { min: 5, max: 1 } } }, /range/],
    [{ layer: { ...valid, range: { min: 'a', max: 1 } } }, /range/],
    [{ layer: { ...valid, file: 42 } }, /file/],
  ])('rejects %j naming the field', (meta, re) => {
    const r = parseLayerBlock(meta as Record<string, unknown>)
    expect('error' in r).toBe(true)
    if ('error' in r) expect(r.error).toMatch(re)
  })
})

describe('parseMeasures (P9-0) — one file, many measures', () => {
  /**
   * A dataset is a FILE; a measure is one number per geography. CEJST is one
   * file with ~22 measures — the eight burden categories, the redlining
   * share, twelve percentiles — and a manifest that declares one `layer`
   * exposes exactly one of them. The other 21 are readable as a table and
   * invisible to the map and to any index.
   *
   * A measure inherits WHERE the data is (file, geoKey, geometry, source,
   * year) from the primary block, and declares only what differs: its column
   * and what that column means.
   */
  it('inherits the primary block\'s file and key, and overrides the column', () => {
    const r = parseMeasures({
      layer: { ...valid, file: 'cejst.csv' },
      measures: [
        { valueKey: 'pct_pop_energy', name: 'Energy burden', unit: '%', direction: 'lower_better', dataType: 'percentage' },
      ],
    })
    expect('error' in r).toBe(false)
    if ('error' in r) return
    expect(r.measures).toHaveLength(1)
    expect(r.measures[0].valueKey).toBe('pct_pop_energy')
    expect(r.measures[0].file).toBe('cejst.csv')
    expect(r.measures[0].geoKey).toBe('GEOID')
    expect(r.measures[0].geometry).toBe('county')
    expect(r.measures[0].name).toBe('Energy burden')
    expect(r.measures[0].direction).toBe('lower_better')
  })

  it('is empty when a manifest declares none, which is every manifest today', () => {
    const r = parseMeasures({ layer: valid })
    expect('error' in r).toBe(false)
    if ('error' in r) return
    expect(r.measures).toEqual([])
  })

  /** A measure is a column of numbers per county. A point or line layer's
   *  extra columns are popup fields, not measures, and saying so here stops
   *  a confusing half-working state later. */
  it('refuses measures on a layer that is not county-shaped', () => {
    const r = parseMeasures({
      layer: { ...valid, geometry: 'point', latKey: 'lat', lngKey: 'lng', labelKey: 'name' },
      measures: [{ valueKey: 'x', name: 'X', unit: '', direction: 'higher_better', dataType: 'index' }],
    })
    expect('error' in r).toBe(true)
  })

  it('refuses a measure that names no column, and says which one', () => {
    const r = parseMeasures({
      layer: valid,
      measures: [{ name: 'Nameless', unit: '', direction: 'higher_better', dataType: 'index' }],
    })
    expect('error' in r).toBe(true)
    if (!('error' in r)) return
    expect(r.error).toMatch(/valueKey/i)
  })

  it('refuses a measure that repeats the primary column — it would shadow it', () => {
    const r = parseMeasures({
      layer: valid,
      measures: [{ valueKey: 'score', name: 'Again', unit: '', direction: 'higher_better', dataType: 'index' }],
    })
    expect('error' in r).toBe(true)
    if (!('error' in r)) return
    expect(r.error).toMatch(/score/)
  })

  it('refuses two measures on the same column', () => {
    const r = parseMeasures({
      layer: valid,
      measures: [
        { valueKey: 'a', name: 'A', unit: '', direction: 'higher_better', dataType: 'index' },
        { valueKey: 'a', name: 'B', unit: '', direction: 'higher_better', dataType: 'index' },
      ],
    })
    expect('error' in r).toBe(true)
  })
})

describe('parseRowSearch (P16-24) — a dataset whose rows are things', () => {
  /**
   * The declaration that makes a table's rows findable. It sits beside
   * `measures` in the manifest because it is the same kind of statement: what
   * this file carries, said once, where everything else reads it.
   */
  it('reads the title column, the search columns and the key column', () => {
    const r = parseRowSearch({
      rows: {
        titleColumn: 'Organization',
        searchColumns: ['Organization', 'HQ State', 'Tier'],
        keyColumn: '#',
      },
    })
    expect('error' in r).toBe(false)
    if ('error' in r) return
    expect(r.rows).toEqual({
      titleColumn: 'Organization',
      searchColumns: ['Organization', 'HQ State', 'Tier'],
      keyColumn: '#',
    })
  })

  it('is null when a manifest declares nothing, which is every manifest but one', () => {
    const r = parseRowSearch({ layer: valid })
    expect('error' in r).toBe(false)
    if ('error' in r) return
    expect(r.rows).toBeNull()
  })

  /** No key column means the row's position in the file, which is what the
   *  indexer falls back to — so the manifest may simply leave it out. */
  it('leaves the key column null when none is named', () => {
    const r = parseRowSearch({ rows: { titleColumn: 'Organization', searchColumns: [] } })
    expect('error' in r).toBe(false)
    if ('error' in r) return
    expect(r.rows).toEqual({ titleColumn: 'Organization', searchColumns: [], keyColumn: null })
  })

  it('refuses a declaration with no title column — a row with no name is not findable', () => {
    const r = parseRowSearch({ rows: { searchColumns: ['HQ State'] } })
    expect('error' in r).toBe(true)
    if (!('error' in r)) return
    expect(r.error).toMatch(/titleColumn/)
  })

  it('refuses a declaration that is not an object, or search columns that are not a list', () => {
    expect('error' in parseRowSearch({ rows: 'Organization' })).toBe(true)
    expect('error' in parseRowSearch({ rows: { titleColumn: 'Organization', searchColumns: 'HQ State' } })).toBe(true)
  })

  it('drops blank and repeated search columns rather than indexing a column twice', () => {
    const r = parseRowSearch({
      rows: { titleColumn: 'Organization', searchColumns: ['Tier', '  ', 'Tier', ' HQ State '] },
    })
    expect('error' in r).toBe(false)
    if ('error' in r) return
    expect(r.rows?.searchColumns).toEqual(['Tier', 'HQ State'])
  })
})

describe('projectCountyValues', () => {
  const block = (parseLayerBlock({ layer: { ...valid, range: undefined } }) as any).block
  const ds = parseTabular(
    Buffer.from(
      'GEOID,score,name\n' +
        '1001,12.5,Autauga\n' + // needs zero-padding
        '01003,"1,200",Baldwin\n' + // thousands comma
        '0500000US01005,7,Barbour\n' + // census affgeoid form
        'bad,9,Nope\n' + // unparseable geoid → skipped
        '01007,,Bibb\n' + // blank value → skipped
        '01009,n/a,Blount\n' + // non-numeric → skipped
        '01011,3,Bullock\n' +
        '01011,4,Bullock again\n', // duplicate → last wins
    ),
    'data.csv',
  )

  it('normalises GEOIDs, parses numbers loosely, skips bad rows, last duplicate wins, computes range', () => {
    const out = projectCountyValues(ds, block)
    expect(out.values).toEqual({ '01001': 12.5, '01003': 1200, '01005': 7, '01011': 4 })
    expect(out.count).toBe(4)
    expect(out.skipped).toBe(3)
    expect(out.range).toEqual({ min: 4, max: 1200 })
  })

  it('prefers the declared range over the computed one', () => {
    const declared = (parseLayerBlock({ layer: valid }) as any).block
    expect(projectCountyValues(ds, declared).range).toEqual({ min: 0, max: 100 })
  })

  it('415s when geoKey or valueKey is not a column', () => {
    const wrong = (parseLayerBlock({ layer: { ...valid, valueKey: 'missing' } }) as any).block
    try {
      projectCountyValues(ds, wrong)
      throw new Error('expected throw')
    } catch (err) {
      expect(err).toBeInstanceOf(TabularError)
      expect((err as any).status).toBe(415)
      expect((err as Error).message).toMatch(/missing/)
    }
  })

  it('413s over the values cap', () => {
    const rows = Array.from({ length: LAYER_MAX_VALUES + 1 }, (_, i) => `${String(i).padStart(5, '0')},1`).join('\n')
    const big = parseTabular(Buffer.from('GEOID,score\n' + rows + '\n'), 'big.csv')
    try {
      projectCountyValues(big, block)
      throw new Error('expected throw')
    } catch (err) {
      expect((err as any).status).toBe(413)
    }
  })

  it('returns an empty projection (null range) when nothing parses', () => {
    const empty = parseTabular(Buffer.from('GEOID,score\nx,y\n'), 'e.csv')
    expect(projectCountyValues(empty, block)).toEqual({ values: {}, count: 0, skipped: 1, range: null })
  })
})

describe('point layers (P5-24)', () => {
  const pointBlock = {
    geometry: 'point',
    latKey: 'lat',
    lngKey: 'lng',
    labelKey: 'Organization',
    popupFields: ['Tier', 'HQ City', ' Tier '],
    color: '#FF6B1C',
    name: 'Organizations (HQ)',
    description: 'Headquarters',
    source: 'BLO research',
    year: 2026,
  }

  it('parseLayerBlock accepts a point block, dedupes popupFields, lowercases color', () => {
    const r = parseLayerBlock({ layer: pointBlock })
    expect(r).toEqual({
      block: {
        geometry: 'point',
        file: undefined,
        name: 'Organizations (HQ)',
        description: 'Headquarters',
        source: 'BLO research',
        year: 2026,
        latKey: 'lat',
        lngKey: 'lng',
        labelKey: 'Organization',
        popupFields: ['Tier', 'HQ City'],
        color: '#ff6b1c',
      },
    })
    expect((parseLayerBlock({ layer: { ...pointBlock, popupFields: undefined, color: undefined } }) as any).block).toMatchObject({ popupFields: [], color: null })
  })

  it.each([
    [{ ...pointBlock, latKey: '' }, /latKey/],
    [{ ...pointBlock, lngKey: 3 }, /lngKey/],
    [{ ...pointBlock, labelKey: undefined }, /labelKey/],
    [{ ...pointBlock, popupFields: 'Tier' }, /popupFields/],
    [{ ...pointBlock, popupFields: ['Tier', 7] }, /popupFields/],
    [{ ...pointBlock, color: 'orange' }, /color/],
    [{ ...pointBlock, geometry: 'line' }, /pathKey/],
    [{ ...pointBlock, geometry: 'polygon' }, /geometry/],
  ])('rejects %j naming the field', (layer, re) => {
    const r = parseLayerBlock({ layer } as any)
    expect('error' in r).toBe(true)
    if ('error' in r) expect(r.error).toMatch(re)
  })

  const block = (parseLayerBlock({ layer: pointBlock }) as any).block
  const ds = parseTabular(
    Buffer.from(
      'Organization,Tier,HQ City,secret,lat,lng\n' +
        'Black Farmer Fund,Tier 1,New York,hidden-1,40.73,-73.99\n' +
        'Bad coords,Tier 2,Nowhere,hidden-2,95,-73\n' +
        'Missing,Tier 2,Nowhere,hidden-3,,\n' +
        'Truly Living Well,Tier 2,Atlanta,hidden-4,"33.75","-84.42"\n',
    ),
    'orgs.csv',
  )

  it('projects rows to Point features with ONLY the label + popupFields, skipping bad coordinates, with a bbox', () => {
    const out = projectPointFeatures(ds, block)
    expect(out.count).toBe(2)
    expect(out.skipped).toBe(2)
    expect(out.features[0]).toEqual({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-73.99, 40.73] },
      properties: { _label: 'Black Farmer Fund', Tier: 'Tier 1', 'HQ City': 'New York' },
    })
    expect(JSON.stringify(out)).not.toContain('hidden')
    expect(out.bbox).toEqual([-84.42, 33.75, -73.99, 40.73])
  })

  // DW-2 follow-up: the dataset's declared `rows.keyColumn` rides along as
  // `_key`, outside `popupFields`, so the client's row-matching rule (rule 1)
  // applies without the manifest having to list that column as a popup.
  describe('_key (DW-2 follow-up — rows.keyColumn)', () => {
    const withKey = parseTabular(
      Buffer.from(
        'facility_id,Organization,Tier,HQ City,lat,lng\n' +
          'FAC-1,Black Farmer Fund,Tier 1,New York,40.73,-73.99\n' +
          ',No id,Tier 2,Atlanta,33.75,-84.42\n',
      ),
      'orgs-with-key.csv',
    )

    it('carries the key column as `_key` when the dataset declares rows.keyColumn', () => {
      const out = projectPointFeatures(withKey, block, 'facility_id')
      expect(out.features[0].properties).toEqual({ _label: 'Black Farmer Fund', _key: 'FAC-1', Tier: 'Tier 1', 'HQ City': 'New York' })
    })

    it('leaves `_key` off a row whose key cell is blank', () => {
      const out = projectPointFeatures(withKey, block, 'facility_id')
      expect(out.features[1].properties).not.toHaveProperty('_key')
    })

    it('leaves `_key` off every feature when no keyColumn is declared', () => {
      const out = projectPointFeatures(withKey, block)
      for (const f of out.features) expect(f.properties).not.toHaveProperty('_key')
    })

    it('leaves `_key` off when the declared column is not in this file (fail-open, not a throw)', () => {
      const out = projectPointFeatures(withKey, block, 'nope')
      for (const f of out.features) expect(f.properties).not.toHaveProperty('_key')
    })

    it('never adds the key to popupFields — it stays off the popup allowlist', () => {
      const out = projectPointFeatures(withKey, block, 'facility_id')
      expect(block.popupFields).not.toContain('facility_id')
      expect(block.popupFields).not.toContain('_key')
    })
  })

  it('415s when a popup field or coordinate column is missing', () => {
    const wrong = (parseLayerBlock({ layer: { ...pointBlock, popupFields: ['Nope'] } }) as any).block
    expect(() => projectPointFeatures(ds, wrong)).toThrow(/Nope/)
  })

  it('413s over the feature cap', () => {
    const rows = Array.from({ length: LAYER_MAX_FEATURES + 1 }, (_, i) => `p${i},T,C,x,${(i % 80) - 40},${(i % 300) - 150}`).join('\n')
    const big = parseTabular(Buffer.from('Organization,Tier,HQ City,secret,lat,lng\n' + rows + '\n'), 'big.csv')
    expect(() => projectPointFeatures(big, block)).toThrow(/cap/)
  })

  // P5-77: the manifest carries the same frame the payload does, so "Show on
  // map" opens on the layer's own points — without building the features.
  describe('pointLayerBounds', () => {
    it('reads the same box the payload reports, from the rows alone', () => {
      expect(pointLayerBounds(ds, block)).toEqual([-84.42, 33.75, -73.99, 40.73])
      expect(pointLayerBounds(ds, block)).toEqual(projectPointFeatures(ds, block).bbox)
    })

    it('is null when no row has a usable coordinate', () => {
      const none = parseTabular(
        Buffer.from('Organization,Tier,HQ City,secret,lat,lng\nNo coords,Tier 2,Nowhere,hidden,,\nOff Earth,Tier 2,Nowhere,hidden,95,-73\n'),
        'orgs.csv',
      )
      expect(pointLayerBounds(none, block)).toBeNull()
      expect(projectPointFeatures(none, block).bbox).toBeNull()
    })

    it('is null, not a throw, when the block names a column the file lacks', () => {
      const wrong = (parseLayerBlock({ layer: { ...pointBlock, latKey: 'nope' } }) as any).block
      expect(pointLayerBounds(ds, wrong)).toBeNull()
    })
  })
})

// ---------------------------------------------------------------------------
// P7-3: line layers. Deliberately the same shape as the point block above —
// a path column instead of a lat/lng pair, and the same label + popupFields
// allowlist. If these two describe blocks ever stop looking alike, something
// has grown a second pipeline.
// ---------------------------------------------------------------------------
describe('line layers (P7-3)', () => {
  const lineBlock = {
    geometry: 'line',
    pathKey: '_path',
    labelKey: 'NAME',
    popupFields: ['OWNER', 'VOLTAGE', ' OWNER '],
    color: '#2B6CB0',
    width: 3,
    name: 'Transmission lines',
    description: 'Lines carrying load to the site.',
    source: 'HIFLD',
    year: 2026,
  }

  it('parseLayerBlock accepts a line block, dedupes popupFields, lowercases color', () => {
    const r = parseLayerBlock({ layer: lineBlock })
    expect(r).toEqual({
      block: {
        geometry: 'line',
        file: undefined,
        name: 'Transmission lines',
        description: 'Lines carrying load to the site.',
        source: 'HIFLD',
        year: 2026,
        pathKey: '_path',
        labelKey: 'NAME',
        popupFields: ['OWNER', 'VOLTAGE'],
        color: '#2b6cb0',
        width: 3,
      },
    })
    expect((parseLayerBlock({ layer: { ...lineBlock, popupFields: undefined, color: undefined, width: undefined } }) as any).block)
      .toMatchObject({ popupFields: [], color: null, width: null })
  })

  it.each([
    [{ ...lineBlock, pathKey: '' }, /pathKey/],
    [{ ...lineBlock, pathKey: 3 }, /pathKey/],
    [{ ...lineBlock, labelKey: undefined }, /labelKey/],
    [{ ...lineBlock, popupFields: 'OWNER' }, /popupFields/],
    [{ ...lineBlock, color: 'blue' }, /color/],
    [{ ...lineBlock, width: 0 }, /width/],
    [{ ...lineBlock, width: 99 }, /width/],
    [{ ...lineBlock, width: 'thick' }, /width/],
  ])('rejects %j naming the field', (layer, re) => {
    const r = parseLayerBlock({ layer } as any)
    expect('error' in r).toBe(true)
    if ('error' in r) expect(r.error).toMatch(re)
  })

  // The two spellings a path can arrive in: the compact JSON `parseJson`
  // writes into `_path` from a GeoJSON file, and the WKT an ArcGIS/Socrata
  // CSV export carries. Both become the same array of parts.
  describe('parseLinePath', () => {
    it('reads a JSON LineString, a JSON MultiLineString, and WKT of each', () => {
      expect(parseLinePath('[[-90,35],[-89,36]]')).toEqual([[[-90, 35], [-89, 36]]])
      expect(parseLinePath('[[[-90,35],[-89,36]],[[-88,34],[-87,33]]]')).toEqual([
        [[-90, 35], [-89, 36]],
        [[-88, 34], [-87, 33]],
      ])
      expect(parseLinePath('LINESTRING (-90 35, -89 36)')).toEqual([[[-90, 35], [-89, 36]]])
      expect(parseLinePath('MULTILINESTRING ((-90 35, -89 36), (-88 34, -87 33))')).toEqual([
        [[-90, 35], [-89, 36]],
        [[-88, 34], [-87, 33]],
      ])
    })

    it('is null for anything that is not a drawable path', () => {
      for (const cell of [
        '',
        '   ',
        'nonsense',
        '[]',
        '[[-90,35]]', // a single vertex is a point, not a line
        '[[-900,35],[-89,36]]', // off the earth
        'POINT (-90 35)',
        'LINESTRING (-90 35)',
        '{"type":"LineString"}',
      ]) {
        expect(parseLinePath(cell)).toBeNull()
      }
    })

    it('drops unusable vertices but keeps a part that still has two', () => {
      expect(parseLinePath('[[-90,35],[null,2],[-89,36]]')).toEqual([[[-90, 35], [-89, 36]]])
    })
  })

  const block = (parseLayerBlock({ layer: lineBlock }) as any).block
  const ds = parseTabular(
    Buffer.from(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: [[-90.05, 35.15], [-89.9, 35.2]] },
            properties: { NAME: 'Allen tie', OWNER: 'TVA', VOLTAGE: '500', secret: 'hidden-1' },
          },
          {
            type: 'Feature',
            geometry: { type: 'MultiLineString', coordinates: [[[-91, 34], [-90.5, 34.5]], [[-88, 36.4], [-87.6, 36.2]]] },
            properties: { NAME: 'Nucor spur', OWNER: 'MLGW', VOLTAGE: '161', secret: 'hidden-2' },
          },
          { type: 'Feature', geometry: null, properties: { NAME: 'No shape', OWNER: '', VOLTAGE: '', secret: 'hidden-3' } },
        ],
      }),
    ),
    'lines.geojson',
  )

  it('projects rows to LineString/MultiLineString with ONLY the label + popupFields, and a bbox over every vertex', () => {
    const out = projectLineFeatures(ds, block)
    expect(out.count).toBe(2)
    expect(out.skipped).toBe(1)
    // One part stays a LineString; several become a MultiLineString. Both are
    // what a Mapbox `line` layer draws, and what the payload claims it is.
    expect(out.features[0]).toEqual({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[-90.05, 35.15], [-89.9, 35.2]] },
      properties: { _label: 'Allen tie', OWNER: 'TVA', VOLTAGE: '500' },
    })
    expect(out.features[1].geometry).toEqual({
      type: 'MultiLineString',
      coordinates: [[[-91, 34], [-90.5, 34.5]], [[-88, 36.4], [-87.6, 36.2]]],
    })
    // The same canary the point projection carries: a column the block does
    // not name never leaves the server.
    expect(JSON.stringify(out)).not.toContain('hidden')
    expect(out.bbox).toEqual([-91, 34, -87.6, 36.4])
  })

  // DW-2 follow-up: same `_key` rule as the point projection above.
  describe('_key (DW-2 follow-up — rows.keyColumn)', () => {
    const withKey = parseTabular(
      Buffer.from(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: { type: 'LineString', coordinates: [[-90.05, 35.15], [-89.9, 35.2]] },
              properties: { NAME: 'Allen tie', OWNER: 'TVA', VOLTAGE: '500', line_id: 'LN-1' },
            },
            {
              type: 'Feature',
              geometry: { type: 'LineString', coordinates: [[-91, 34], [-90.5, 34.5]] },
              properties: { NAME: 'No id', OWNER: 'MLGW', VOLTAGE: '161', line_id: '' },
            },
          ],
        }),
      ),
      'lines-with-key.geojson',
    )

    it('carries the key column as `_key` when declared, and leaves it off a blank cell or an undeclared column', () => {
      const withKeyOut = projectLineFeatures(withKey, block, 'line_id')
      expect(withKeyOut.features[0].properties).toEqual({ _label: 'Allen tie', _key: 'LN-1', OWNER: 'TVA', VOLTAGE: '500' })
      expect(withKeyOut.features[1].properties).not.toHaveProperty('_key')

      const noKeyOut = projectLineFeatures(withKey, block)
      for (const f of noKeyOut.features) expect(f.properties).not.toHaveProperty('_key')
    })
  })

  it('415s when a popup field or the path column is missing', () => {
    const wrongField = (parseLayerBlock({ layer: { ...lineBlock, popupFields: ['Nope'] } }) as any).block
    expect(() => projectLineFeatures(ds, wrongField)).toThrow(/Nope/)
    const wrongPath = (parseLayerBlock({ layer: { ...lineBlock, pathKey: 'geom' } }) as any).block
    expect(() => projectLineFeatures(ds, wrongPath)).toThrow(/geom/)
  })

  it('413s over the feature cap', () => {
    const features = Array.from({ length: LAYER_MAX_FEATURES + 1 }, (_, i) => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[-90, 35], [-89 + (i % 10) * 0.01, 36]] },
      properties: { NAME: `l${i}`, OWNER: 'x', VOLTAGE: '1' },
    }))
    const big = parseTabular(Buffer.from(JSON.stringify({ type: 'FeatureCollection', features })), 'big.geojson')
    expect(() => projectLineFeatures(big, block)).toThrow(/cap/)
  })

  // A line file can be small in rows and enormous in vertices — a few hundred
  // transmission lines is a few hundred rows and can be millions of points.
  // The row cap cannot see that, so the vertex cap is its own ceiling.
  it('413s over the vertex cap, which the feature cap cannot see', () => {
    const long = Array.from({ length: Math.ceil(LAYER_MAX_VERTICES / 2) + 2 }, (_, i) => [-90 + i * 1e-5, 35])
    const features = [
      { type: 'Feature', geometry: { type: 'LineString', coordinates: long }, properties: { NAME: 'a', OWNER: 'x', VOLTAGE: '1' } },
      { type: 'Feature', geometry: { type: 'LineString', coordinates: long }, properties: { NAME: 'b', OWNER: 'x', VOLTAGE: '1' } },
    ]
    const dense = parseTabular(Buffer.from(JSON.stringify({ type: 'FeatureCollection', features })), 'dense.geojson')
    expect(dense.rows.length).toBeLessThan(LAYER_MAX_FEATURES)
    expect(() => projectLineFeatures(dense, block)).toThrow(/vert/)
  })

  // The manifest frame, from the rows alone — the point layer's P5-77 rule,
  // applied to lines so "Show on map" opens on the corridor.
  describe('lineLayerBounds', () => {
    it('reads the same box the payload reports, from the rows alone', () => {
      expect(lineLayerBounds(ds, block)).toEqual([-91, 34, -87.6, 36.4])
      expect(lineLayerBounds(ds, block)).toEqual(projectLineFeatures(ds, block).bbox)
    })

    it('is null when no row has a drawable path', () => {
      const none = parseTabular(
        Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[-90, 35]] }, properties: { NAME: 'stub' } }] })),
        'none.geojson',
      )
      // A one-vertex "line" has a path cell but nothing drawable in it.
      expect(none.columns.map(c => c.name)).toContain('_path')
      expect(lineLayerBounds(none, block)).toBeNull()
    })

    it('is null, not a throw, when the block names a column the file lacks', () => {
      const wrong = (parseLayerBlock({ layer: { ...lineBlock, pathKey: 'nope' } }) as any).block
      expect(lineLayerBounds(ds, wrong)).toBeNull()
    })
  })

  // A CSV that carries WKT in a column of its own, which is how an ArcGIS or
  // Socrata export spells a path. Same block, different file.
  it('draws a CSV whose path column holds WKT', () => {
    const csv = parseTabular(
      Buffer.from('NAME,OWNER,VOLTAGE,geom\nAllen tie,TVA,500,"LINESTRING (-90.05 35.15, -89.9 35.2)"\n'),
      'lines.csv',
    )
    const wkt = (parseLayerBlock({ layer: { ...lineBlock, pathKey: 'geom' } }) as any).block
    const out = projectLineFeatures(csv, wkt)
    expect(out.count).toBe(1)
    expect(out.features[0].geometry).toEqual({ type: 'LineString', coordinates: [[-90.05, 35.15], [-89.9, 35.2]] })
    expect(out.bbox).toEqual([-90.05, 35.15, -89.9, 35.2])
  })
})

/**
 * P7-9. The geometry this server never sees: a state layer ships ROWS and the
 * client joins them to outlines it dissolves from the county polygons it
 * already holds. So the assertions here are about the rows — the key read in
 * every spelling, the title that needs no column, and the prose.
 */
describe('state layers (P7-9)', () => {
  const stateBlock = {
    geometry: 'state',
    stateKey: 'State',
    popupFields: ['Authority', 'Timeline', ' Authority '],
    detailFields: ['Process', 'Authority'],
    color: '#2F855A',
    name: 'Permitting by state',
    description: 'Who issues the permit and how long it takes.',
    source: 'BLO research',
    year: 2026,
  }

  it('parseLayerBlock accepts a state block, dedupes, and keeps a column out of both lists', () => {
    const r = parseLayerBlock({ layer: stateBlock })
    expect(r).toEqual({
      block: {
        geometry: 'state',
        file: undefined,
        name: 'Permitting by state',
        description: 'Who issues the permit and how long it takes.',
        source: 'BLO research',
        year: 2026,
        stateKey: 'State',
        // No labelKey column: a state's title is its own name.
        labelKey: null,
        popupFields: ['Authority', 'Timeline'],
        // 'Authority' is a popup field, so it is not also prose.
        detailFields: ['Process'],
        color: '#2f855a',
        // No valueKey: this is a popup-only state layer, and the four value
        // fields sit at the same defaults a county block gets.
        valueKey: null,
        dataType: 'index',
        unit: '',
        direction: 'higher_better',
        range: null,
      },
    })
  })

  it('takes a labelKey when one is given, and rejects an empty one', () => {
    expect((parseLayerBlock({ layer: { ...stateBlock, labelKey: 'Jurisdiction' } }) as any).block.labelKey).toBe('Jurisdiction')
    const r = parseLayerBlock({ layer: { ...stateBlock, labelKey: '' } })
    expect('error' in r && r.error).toMatch(/labelKey/)
  })

  it.each([
    [{ ...stateBlock, stateKey: '' }, /stateKey/],
    [{ ...stateBlock, stateKey: undefined }, /stateKey/],
    [{ ...stateBlock, detailFields: 'Process' }, /detailFields/],
    [{ ...stateBlock, detailFields: ['Process', 7] }, /detailFields/],
    [{ ...stateBlock, popupFields: 'Authority' }, /popupFields/],
    [{ ...stateBlock, color: 'green' }, /color/],
  ])('rejects %j naming the field', (layer, re) => {
    const r = parseLayerBlock({ layer } as any)
    expect('error' in r).toBe(true)
    if ('error' in r) expect(r.error).toMatch(re)
  })

  // The geometry's own column is named FIRST, so a block relabelled from one
  // geometry to another is told what THIS geometry needs (P7-3's rule).
  it('names stateKey, not labelKey, when a point block is relabelled state', () => {
    const r = parseLayerBlock({ layer: { geometry: 'state', labelKey: 'Organization', name: 'X' } })
    expect('error' in r && r.error).toMatch(/stateKey/)
  })

  const block = (parseLayerBlock({ layer: stateBlock }) as any).block
  const ds = parseTabular(
    Buffer.from(
      'State,Authority,Timeline,Process,secret\n' +
        'GA,Georgia EPD,120 days,"Apply to EPD.\n\nThen a hearing.",hidden-1\n' +
        'Tennessee,TDEC,90 days,Apply to TDEC.,hidden-2\n' +
        '28,MDEQ,60 days,Apply to MDEQ.,hidden-3\n' +
        '1.0,ADEM,45 days,Apply to ADEM.,hidden-4\n' +
        'Georgia,A second Georgia,0 days,Never drawn.,hidden-5\n' +
        'Freedonia,Nobody,never,Not a state.,hidden-6\n' +
        'CO,,,,hidden-7\n',
    ),
    'permits.csv',
  )

  it('reads the key in every spelling, titles each state from the canonical table, and ships only the allowlist', () => {
    const out = projectStateRows(ds, block)
    // AL (1.0), GA, MS (28), TN — in state-name order, not file order.
    expect(out.features.map(f => f.properties._label)).toEqual(['Alabama', 'Georgia', 'Mississippi', 'Tennessee'])
    expect(out.features.map(f => f.properties._state)).toEqual(['01', '13', '28', '47'])
    expect(out.count).toBe(4)
    // A duplicate Georgia, a non-state, and a row with nothing to say.
    expect(out.skipped).toBe(3)
    expect(out.features[1].properties).toEqual({
      _state: '13',
      _label: 'Georgia',
      Authority: 'Georgia EPD',
      Timeline: '120 days',
      Process: 'Apply to EPD.\n\nThen a hearing.',
    })
    expect(JSON.stringify(out)).not.toContain('hidden')
    expect(JSON.stringify(out)).not.toContain('A second Georgia')
  })

  it('ships unlocated features and no bbox — the outlines are the client\'s', () => {
    const out = projectStateRows(ds, block)
    expect(out.type).toBe('FeatureCollection')
    for (const f of out.features) expect(f.geometry).toBeNull()
    expect(out.bbox).toBeNull()
  })

  // DW-2 follow-up: same `_key` rule as the point/line projections above.
  describe('_key (DW-2 follow-up — rows.keyColumn)', () => {
    it('carries the key column as `_key`, and leaves it off when no keyColumn is declared', () => {
      const withKey = projectStateRows(ds, block, 'secret')
      expect(withKey.features.find(f => f.properties._state === '13')?.properties).toEqual({
        _state: '13',
        _label: 'Georgia',
        _key: 'hidden-1',
        Authority: 'Georgia EPD',
        Timeline: '120 days',
        Process: 'Apply to EPD.\n\nThen a hearing.',
      })

      const noKey = projectStateRows(ds, block)
      for (const f of noKey.features) expect(f.properties).not.toHaveProperty('_key')
    })

    it('leaves `_key` off when the declared column is not in this file (fail-open, not a throw)', () => {
      const out = projectStateRows(ds, block, 'nope')
      for (const f of out.features) expect(f.properties).not.toHaveProperty('_key')
    })
  })

  it('415s when the state column or a declared field is not in the file', () => {
    const wrongState = (parseLayerBlock({ layer: { ...stateBlock, stateKey: 'Nope' } }) as any).block
    expect(() => projectStateRows(ds, wrongState)).toThrow(/Nope/)
    const wrongDetail = (parseLayerBlock({ layer: { ...stateBlock, detailFields: ['Missing'] } }) as any).block
    expect(() => projectStateRows(ds, wrongDetail)).toThrow(/Missing/)
    expect(() => projectStateRows(ds, wrongState)).toThrow(TabularError)
  })

  // The row cap cannot see a state layer: 51 rows is always under
  // LAYER_MAX_FEATURES, and its whole payload is prose.
  it('413s over the popup-character cap, which the feature cap cannot reach', () => {
    const essay = 'x'.repeat(Math.ceil(LAYER_MAX_POPUP_CHARS / 4) + 10)
    const rows = ['AL', 'AK', 'AZ', 'AR', 'CA'].map(code => `${code},A,T,${essay},s`).join('\n')
    const big = parseTabular(Buffer.from('State,Authority,Timeline,Process,secret\n' + rows + '\n'), 'big.csv')
    expect(big.rows.length).toBeLessThan(LAYER_MAX_FEATURES)
    expect(() => projectStateRows(big, block)).toThrow(/characters/)
  })

  // A state layer pointed at a county column draws nothing rather than
  // reinterpreting 01001 as Alabama — the block is what needs fixing.
  it('skips a 5-digit county GEOID instead of taking its prefix', () => {
    const counties = parseTabular(
      Buffer.from('State,Authority,Timeline,Process,secret\n01001,A,T,P,s\n01003,A,T,P,s\n'),
      'counties.csv',
    )
    const out = projectStateRows(counties, block)
    expect(out.count).toBe(0)
    expect(out.skipped).toBe(2)
  })
})

/**
 * Shaded state maps (Nick, 2026-12-08): *"we should also definitely be able to
 * do shaded state maps."*
 *
 * One optional field — `valueKey` — turns the popup-only state layer above
 * into a choropleth, and nothing else about the block changes. So these
 * assertions are about the fork: that the value fields are validated by the
 * county rules, that the projection keys by 2-digit FIPS, and that a block
 * WITHOUT the field is still exactly the layer P7-9 shipped.
 */
describe('shaded state layers — layer.valueKey', () => {
  const shaded = {
    geometry: 'state',
    stateKey: 'state',
    valueKey: 'homes',
    dataType: 'count',
    unit: 'homes per year',
    direction: 'higher_better',
    popupFields: ['homes', 'enacted'],
    name: 'Projected homes from enacted supply laws',
    description: 'Extra homes per year from state supply laws.',
    source: 'A tracker',
    year: 2026,
  }

  it('keeps the four value fields off the block when no valueKey is declared', () => {
    const { block: popupOnly } = parseLayerBlock({ layer: { ...shaded, valueKey: undefined, dataType: undefined } }) as any
    expect(popupOnly.valueKey).toBeNull()
    // The county block's own defaults, because it is the county block's parser.
    expect(popupOnly).toMatchObject({ dataType: 'index', direction: 'higher_better', range: null })
  })

  it('reads valueKey, dataType, unit, direction and range off a state block', () => {
    const r = parseLayerBlock({ layer: { ...shaded, range: { min: 0, max: 5000 } } })
    expect('error' in r).toBe(false)
    if ('error' in r) return
    expect(r.block).toMatchObject({
      geometry: 'state',
      stateKey: 'state',
      valueKey: 'homes',
      dataType: 'count',
      unit: 'homes per year',
      direction: 'higher_better',
      range: { min: 0, max: 5000 },
      // A shaded state layer keeps its popup allowlist: the block says what
      // it reads, and the shade is one of the columns it reads.
      popupFields: ['homes', 'enacted'],
    })
  })

  // The same four messages a county block gets, from the same parser — a
  // manifest author must not have to learn two sets of rules.
  it.each([
    [{ ...shaded, valueKey: '   ' }, /valueKey/],
    [{ ...shaded, valueKey: 7 }, /valueKey/],
    [{ ...shaded, dataType: 'money' }, /dataType/],
    [{ ...shaded, direction: 'up' }, /direction/],
    [{ ...shaded, range: { min: 5, max: 1 } }, /range/],
    [{ ...shaded, range: 'wide' }, /range/],
  ])('rejects %j naming the field', (layer, re) => {
    const r = parseLayerBlock({ layer } as any)
    expect('error' in r).toBe(true)
    if ('error' in r) expect(r.error).toMatch(re)
  })

  const block = (parseLayerBlock({ layer: shaded }) as any).block
  // The first state dataset's own shape: a USPS code, a figure that is BLANK
  // (never zero) where the publisher has none, and two spellings besides.
  const ds = parseTabular(
    Buffer.from(
      'state,homes,enacted\n' +
        'GA,1200,3\n' +
        'Tennessee,400,1\n' +
        '28,50,2\n' +
        '1.0,25,1\n' +
        'Georgia,99,9\n' +
        'Freedonia,500,1\n' +
        'CO,,0\n',
    ),
    'homes.csv',
  )

  it('keys by 2-digit FIPS from every spelling of a state', () => {
    const out = projectStateValues(ds, block)
    expect(out.values).toEqual({ '01': 25, '13': 1200, '28': 50, '47': 400 })
    expect(out.count).toBe(4)
  })

  /**
   * §5 of DATA-AND-DEPLOY: blank is not zero. Colorado's figure is empty, so
   * Colorado is UNSHADED — it is not shaded as the bottom of the scale, which
   * would read as "no homes projected" rather than "no projection".
   */
  it('skips a blank figure rather than shading the state zero', () => {
    const out = projectStateValues(ds, block)
    expect(out.values).not.toHaveProperty('08')
    // Blank Colorado, a second Georgia, and a row that names no state.
    expect(out.skipped).toBe(3)
  })

  it('keeps the first row for a state, so file order cannot decide the number', () => {
    const out = projectStateValues(ds, block)
    expect(out.values['13']).toBe(1200)
  })

  it('computes the range from the data, and yields to a declared one', () => {
    expect(projectStateValues(ds, block).range).toEqual({ min: 25, max: 1200 })
    const declared = (parseLayerBlock({ layer: { ...shaded, range: { min: 0, max: 5000 } } }) as any).block
    expect(projectStateValues(ds, declared).range).toEqual({ min: 0, max: 5000 })
  })

  it('widens a single state to one unit, so the ramp never divides by zero', () => {
    const one = parseTabular(Buffer.from('state,homes,enacted\nGA,1200,3\n'), 'one.csv')
    expect(projectStateValues(one, block).range).toEqual({ min: 1200, max: 1201 })
    const none = parseTabular(Buffer.from('state,homes,enacted\nFreedonia,1,0\n'), 'none.csv')
    expect(projectStateValues(none, block)).toEqual({ values: {}, count: 0, skipped: 1, range: null })
  })

  it('415s when the state column or the value column is not in the file', () => {
    const wrongState = (parseLayerBlock({ layer: { ...shaded, stateKey: 'Nope', popupFields: [] } }) as any).block
    expect(() => projectStateValues(ds, wrongState)).toThrow(/Nope/)
    expect(() => projectStateValues(ds, wrongState)).toThrow(TabularError)
    const wrongValue = (parseLayerBlock({ layer: { ...shaded, valueKey: 'Missing', popupFields: [] } }) as any).block
    expect(() => projectStateValues(ds, wrongValue)).toThrow(/Missing/)
  })

  // Same refusal as the popup projection's, and the same reason: a state
  // layer pointed at a county column is a block to fix, not a file to
  // reinterpret.
  it('skips a 5-digit county GEOID instead of taking its prefix', () => {
    const counties = parseTabular(Buffer.from('state,homes,enacted\n01001,5,1\n01003,7,1\n'), 'counties.csv')
    const out = projectStateValues(counties, block)
    expect(out.count).toBe(0)
    expect(out.skipped).toBe(2)
  })

  /**
   * The payload a shaded state layer actually serves (2026-12-08): the shade
   * AND the popup. The fork fa50739 shipped gave a shaded layer a choropleth
   * and took its popup away, while the block went on declaring the popup
   * columns and the manifest went on publishing them.
   */
  describe('stateValuesPayload — numbers and rows in one envelope', () => {
    it('ships the popup rows beside the values, unlocated', () => {
      const out = stateValuesPayload(ds, block)
      expect(out.values).toEqual({ '01': 25, '13': 1200, '28': 50, '47': 400 })
      // `projectStateRows`' order — by state name, not the file's.
      expect(out.features.map(f => f.properties._state)).toEqual(['01', '08', '13', '28', '47'])
      // `projectStateRows`' own rows, geometry and all: the outlines are the
      // client's, so a row says which state it is and nothing about where.
      expect(out.features.every(f => f.geometry === null)).toBe(true)
      expect(out.features.find(f => f.properties._state === '13')).toEqual({
        type: 'Feature',
        geometry: null,
        properties: { _state: '13', _label: 'Georgia', homes: '1200', enacted: '3' },
      })
      // Not a FeatureCollection: there is no shape here to collect.
      expect(out).not.toHaveProperty('type')
      expect(out).not.toHaveProperty('bbox')
    })

    /** The two halves answer different questions, so the counts stay the
     *  numbers'. Colorado's figure is blank: unshaded, still clickable. */
    it('counts the NUMBERS, and gives a blank-figure state its row anyway', () => {
      const out = stateValuesPayload(ds, block)
      expect({ count: out.count, skipped: out.skipped }).toEqual({ count: 4, skipped: 3 })
      expect(out.values).not.toHaveProperty('08')
      expect(out.features.find(f => f.properties._state === '08')?.properties).toEqual({
        _state: '08', _label: 'Colorado', homes: '', enacted: '0',
      })
    })

    it('carries the dataset\'s declared row key onto each row', () => {
      const keyed = parseTabular(Buffer.from('state,homes,enacted,slug\nGA,1200,3,georgia\n'), 'keyed.csv')
      const withKey = (parseLayerBlock({ layer: { ...shaded, popupFields: ['homes'] } }) as any).block
      expect(stateValuesPayload(keyed, withKey, 'slug').features[0].properties._key).toBe('georgia')
      expect(stateValuesPayload(keyed, withKey).features[0].properties._key).toBeUndefined()
    })

    /** The choice: rows only when the block names a popup. An empty pair of
     *  field lists is a layer with no popup to open, and `projectStateRows`
     *  would skip every row of it anyway — so the payload says so with `[]`
     *  rather than with fifty copies of the canonical state table. */
    it('ships no rows when the block names no popup columns', () => {
      const bare = (parseLayerBlock({ layer: { ...shaded, popupFields: [] } }) as any).block
      const out = stateValuesPayload(ds, bare)
      expect(out.features).toEqual([])
      expect(out.count).toBe(4)
    })

    it('ships rows for a prose-only block', () => {
      const prose = (parseLayerBlock({ layer: { ...shaded, popupFields: [], detailFields: ['enacted'] } }) as any).block
      const out = stateValuesPayload(ds, prose)
      expect(out.features.map(f => f.properties._state).sort()).toEqual(['01', '08', '13', '28', '47'])
      expect(out.features[0].properties).toHaveProperty('enacted')
    })

    /** Loud, exactly as it is for a popup-only layer: the manifest published
     *  the column's name, so the layer has to be able to serve it. */
    it('415s when a popup column is not in the file, numbers or no numbers', () => {
      const wrongPopup = (parseLayerBlock({ layer: { ...shaded, popupFields: ['Nope'] } }) as any).block
      expect(() => stateValuesPayload(ds, wrongPopup)).toThrow(/Nope/)
      expect(() => stateValuesPayload(ds, wrongPopup)).toThrow(TabularError)
    })
  })

  describe('measures', () => {
    it('accepts a shaded state base and inherits its geometry and key column', () => {
      const r = parseMeasures({
        layer: { ...shaded, file: 'homes.csv' },
        measures: [{ valueKey: 'enacted', name: 'Supply laws enacted', dataType: 'count' }],
      })
      expect('error' in r).toBe(false)
      if ('error' in r) return
      expect(r.measures).toHaveLength(1)
      expect(r.measures[0]).toMatchObject({
        geometry: 'state',
        valueKey: 'enacted',
        name: 'Supply laws enacted',
        dataType: 'count',
        file: 'homes.csv',
      })
      // The base's own key column, inherited — same file, same key.
      expect((r.measures[0] as any).stateKey).toBe('state')
      // `labelKey: null` comes back out of the base block and has to go back
      // in: a popup title a state layer never needed is not an error.
      expect((r.measures[0] as any).labelKey).toBeNull()
    })

    it('projects a state measure through the same FIPS keying', () => {
      const r = parseMeasures({
        layer: shaded,
        measures: [{ valueKey: 'enacted', name: 'Supply laws enacted', dataType: 'count' }],
      })
      if ('error' in r) throw new Error(r.error)
      const out = projectStateValues(ds, r.measures[0] as any)
      expect(out.values).toEqual({ '01': 1, '13': 3, '28': 2, '47': 1, '08': 0 })
    })

    it('refuses measures on a POPUP-ONLY state layer, and says why', () => {
      const r = parseMeasures({
        layer: { ...shaded, valueKey: undefined },
        measures: [{ valueKey: 'enacted', name: 'Supply laws enacted', dataType: 'count' }],
      })
      expect('error' in r).toBe(true)
      if (!('error' in r)) return
      expect(r.error).toMatch(/valueKey/)
      expect(r.error).toMatch(/popupFields/)
    })
  })
})

// --- Roll-ups: a point layer's county measures (RU-1/RU-2) -------------------

/**
 * The one catalog-backed block in this file, and it has to be: a roll-up is
 * computed by the reindex and read from the bucket, so the thing worth testing
 * is the whole path — seed a point dataset, reindex it, and ask the manifest
 * and the values route what they now say.
 *
 * The county geometry and the populations are a three-county fixture
 * (`useCountyDataForTests`), so "blank is not zero" can be asserted exactly:
 * two counties in Tennessee, one in Oregon, and a population for only two of
 * the three.
 */
const { reindexCatalog } = await import('./libraryCatalog.js')
const { initLibraryDb, closeLibraryDb } = await import('./libraryDb.js')
const { initLibraryBucket, closeLibraryBucket } = await import('./libraryBucket.js')
const { listInternalLayers, readInternalLayerValues, clearInternalLayerBounds } = await import('./internalLayers.js')
const { buildCountyIndex, clearRollupCache, useCountyDataForTests } = await import('./pointRollup.js')
const { clearTabularCache } = await import('./libraryTabular.js')
const { FakeS3 } = await import('../testutils/fakeS3.js')
const { newDb } = await import('pg-mem')
const { mkdtempSync, rmSync } = await import('node:fs')
const { join } = await import('node:path')
const { tmpdir } = await import('node:os')

describe('roll-ups, end to end through a reindex', () => {
  function square(geoId: string, [x0, y0]: [number, number], [x1, y1]: [number, number]) {
    return {
      properties: { GEOID: geoId },
      geometry: {
        type: 'Polygon',
        coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]],
      },
    }
  }
  const INDEX = buildCountyIndex([
    square('47157', [0, 0], [1, 1]),
    square('47167', [1, 0], [2, 1]),
    square('41005', [10, 10], [11, 11]),
  ])
  const POPULATIONS = new Map([
    ['47157', 100_000],
    ['41005', 50_000],
  ])

  // Three in Shelby (two with a bed count), one in Tipton with none, one in
  // the ocean.
  const CLINICS = 'name,lat,lng,BEDS\nA,0.5,0.5,10\nB,0.25,0.25,\nC,0.75,0.75,5\nD,0.5,1.5,\nE,50,50,3\n'
  const GARDENS = 'name,lat,lng\nG1,0.5,0.5\nG2,0.6,0.6\n'
  const WIRES = 'name,path\nW1,"LINESTRING(0.5 0.5, 1.5 0.5)"\n'
  const ORGS = 'name,GEOID\nO1,47157\nO2,0500000US47157\nO3,\n'

  function pointLayer(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      geometry: 'point',
      latKey: 'lat',
      lngKey: 'lng',
      labelKey: 'name',
      popupFields: [],
      name: 'Clinics',
      description: 'Where the clinics are.',
      source: 'Fixture',
      year: 2026,
      ...extra,
    }
  }

  let fake: InstanceType<typeof FakeS3>
  let dataDir: string

  function seed(slug: string, file: string, body: string, meta: Record<string, unknown>): void {
    fake.seed(`library/datasets/${slug}/${file}`, body)
    fake.seed(`library/datasets/${slug}/meta.json`, JSON.stringify({ status: 'published', category: 'health', tags: [], ...meta }))
  }

  beforeEach(async () => {
    clearTabularCache()
    clearRollupCache()
    clearInternalLayerBounds()
    useCountyDataForTests({ index: INDEX, populations: POPULATIONS })
    const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
    expect(await initLibraryDb(new Pool() as never)).toBe(true)
    fake = new FakeS3()
    dataDir = mkdtempSync(join(tmpdir(), 'blo-rollup-layers-'))
    await initLibraryBucket({ client: fake as never, bucket: 'test-bucket', dataDir })

    seed('clinics-national', 'clinics.csv', CLINICS, {
      title: 'Clinics (fixture)',
      coverage: { scope: 'national' },
      dates: { covers: '2026' },
      layer: pointLayer({ file: 'clinics.csv', rollup: { sum: ['BEDS'] } }),
    })
    seed('clinics-tn', 'clinics.csv', CLINICS, {
      title: 'Clinics (fixture)',
      coverage: { scope: 'state', states: ['TN'] },
      layer: pointLayer({ file: 'clinics.csv' }),
    })
    seed('gardens-local', 'gardens.csv', GARDENS, {
      title: 'Community gardens',
      layer: pointLayer({ file: 'gardens.csv', name: 'Gardens' }),
    })
    seed('wires', 'wires.csv', WIRES, {
      title: 'Transmission lines',
      coverage: { scope: 'national' },
      layer: { geometry: 'line', file: 'wires.csv', pathKey: 'path', labelKey: 'name', popupFields: [], name: 'Wires', description: '', source: 'Fixture', year: 2026 },
    })
    seed('orgs', 'orgs.csv', ORGS, {
      title: 'Organizations',
      coverage: { scope: 'state', states: ['TN'] },
      layer: pointLayer({ file: 'orgs.csv', name: 'Organizations', latKey: 'lat', lngKey: 'lng', rollup: { countyKey: 'GEOID' } }),
    })
    await reindexCatalog()
  })

  afterEach(async () => {
    await closeLibraryBucket()
    await closeLibraryDb()
    rmSync(dataDir, { recursive: true, force: true })
    useCountyDataForTests(null)
    clearRollupCache()
  })

  it('caches one document per point layer under library/derived/rollups/', () => {
    expect(fake.objects.has('library/derived/rollups/clinics-national.json')).toBe(true)
    const doc = JSON.parse(fake.objects.get('library/derived/rollups/clinics-national.json')!.toString('utf8'))
    expect(doc).toMatchObject({
      countyKey: 'polygon',
      counts: { '47157': 3, '47167': 1 },
      sums: { BEDS: { '47157': 15 } },
      unplaced: 1,
    })
    expect(doc.fileHash).toMatch(/^[0-9a-f]{64}$/)
    expect(doc.computedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('publishes count, per_10k and the declared sum as ordinary county measures of the point layer', async () => {
    const layers = await listInternalLayers()
    const ids = layers.map(l => l.id)
    expect(ids).toContain('internal-clinics-national~count')
    expect(ids).toContain('internal-clinics-national~per_10k')
    expect(ids).toContain('internal-clinics-national~sum_BEDS')
    // Nested directly behind their parent, in that order.
    const at = ids.indexOf('internal-clinics-national')
    expect(ids.slice(at, at + 4)).toEqual([
      'internal-clinics-national',
      'internal-clinics-national~count',
      'internal-clinics-national~per_10k',
      'internal-clinics-national~sum_BEDS',
    ])

    const count = layers.find(l => l.id === 'internal-clinics-national~count')!
    expect(count).toMatchObject({
      slug: 'clinics-national~count',
      geometry: 'county',
      name: 'Clinics per county',
      valueKey: 'count',
      dataType: 'count',
      unit: 'clinics',
      direction: 'higher_better',
      range: { min: 0, max: 3 },
      parent: 'internal-clinics-national',
      origin: 'rollup',
      color: null,
      popupFields: [],
      bbox: null,
    })
    // Inherited from the dataset, not restated by the roll-up.
    expect(count.dates).toMatchObject({ covers: '2026' })
    expect(count.source).toBe('Fixture')
    expect(count.description).toMatch(/point-in-polygon/)
    expect(count.description).toMatch(/1 feature fell in no county/)

    expect(layers.find(l => l.id === 'internal-clinics-national~per_10k')).toMatchObject({
      name: 'Clinics per 10,000 residents',
      dataType: 'index',
      unit: 'per 10,000 residents',
      valueKey: 'per_10k',
    })
    expect(layers.find(l => l.id === 'internal-clinics-national~per_10k')!.description).toMatch(/US Census Bureau/)
    expect(layers.find(l => l.id === 'internal-clinics-national~sum_BEDS')).toMatchObject({
      name: 'Clinic beds per county',
      unit: 'beds',
      dataType: 'count',
      valueKey: 'sum_BEDS',
    })
  })

  it('declares no rule on a roll-up: its zeros are written out, and a county it leaves out is unknown', async () => {
    const rollups = (await listInternalLayers()).filter(l => l.origin === 'rollup')
    expect(rollups.length).toBeGreaterThan(0)
    for (const rollup of rollups) expect(rollup.missing).toBeUndefined()
    // Every kind: an explicit 0 where the coverage is national and nothing is there.
    for (const kind of ['count', 'per_10k', 'sum_BEDS']) {
      const read = (await readInternalLayerValues(`clinics-national~${kind}`)) as any
      expect(read.values['41005'], kind).toBe(0)
      expect(read.missing, kind).toBeUndefined()
    }
    // And why "absent means 0" would be false: Tipton has a clinic, and is
    // left out of the rate (no population) and of the beds (none recorded).
    for (const kind of ['per_10k', 'sum_BEDS']) {
      expect(((await readInternalLayerValues(`clinics-national~${kind}`)) as any).values, kind).not.toHaveProperty('47167')
    }
  })

  it('reads ~count off the cache, 0 inside the coverage and blank outside it', async () => {
    const national = await readInternalLayerValues('clinics-national~count')
    expect(national).toMatchObject({
      id: 'internal-clinics-national~count',
      slug: 'clinics-national~count',
      geometry: 'county',
      count: 3,
      range: { min: 0, max: 3 },
    })
    // Oregon is inside a NATIONAL coverage and has no clinic: a real 0.
    expect((national as any).values).toEqual({ '41005': 0, '47157': 3, '47167': 1 })

    // The same file declared as Tennessee only: Oregon is not ours to answer
    // for, so it is absent rather than 0.
    const tn = await readInternalLayerValues('clinics-tn~count')
    expect((tn as any).values).toEqual({ '47157': 3, '47167': 1 })
  })

  it('names only the counties that got a feature when no coverage is declared', async () => {
    const local = await readInternalLayerValues('gardens-local~count')
    expect((local as any).values).toEqual({ '47157': 2 })
    const layers = await listInternalLayers()
    const entry = layers.find(l => l.id === 'internal-gardens-local~count')!
    expect(entry.name).toBe('Community gardens per county')
    expect(entry.description).toMatch(/Coverage undeclared; absent counties are unknown, not zero/)
  })

  it('leaves per_10k blank where the population is unknown', async () => {
    const per10k = await readInternalLayerValues('clinics-national~per_10k')
    const values = (per10k as any).values as Record<string, number>
    expect(values['47157']).toBeCloseTo(0.3, 10)
    expect(values['41005']).toBe(0)
    expect('47167' in values).toBe(false)
  })

  it('suppresses a sum where every feature left the column blank', async () => {
    const beds = await readInternalLayerValues('clinics-national~sum_BEDS')
    const values = (beds as any).values as Record<string, number>
    expect(values['47157']).toBe(15)
    // Nothing there at all, inside the coverage: 0 beds.
    expect(values['41005']).toBe(0)
    // A clinic with no bed count recorded: unknown, not 0.
    expect('47167' in values).toBe(false)
  })

  it('counts a line layer, and publishes no rate for it', async () => {
    const layers = await listInternalLayers()
    const ids = layers.map(l => l.id)
    expect(ids).toContain('internal-wires~count')
    expect(ids).not.toContain('internal-wires~per_10k')
    const count = layers.find(l => l.id === 'internal-wires~count')!
    expect(count.name).toBe('Transmission lines per county')
    expect(count.description).toMatch(/touch each county/)
    // One line, through both Tennessee counties.
    const values = (await readInternalLayerValues('wires~count')) as any
    expect(values.values['47157']).toBe(1)
    expect(values.values['47167']).toBe(1)
  })

  it('takes the county from a declared rollup.countyKey instead of the geometry', async () => {
    const doc = JSON.parse(fake.objects.get('library/derived/rollups/orgs.json')!.toString('utf8'))
    expect(doc.countyKey).toBe('GEOID')
    // Both spellings of Shelby, and a blank row that is placed nowhere.
    expect(doc.counts).toEqual({ '47157': 2 })
    expect(doc.unplaced).toBe(1)
  })

  it('recomputes nothing when nothing changed, and recomputes the file that did', async () => {
    clearRollupCache()
    const before = JSON.parse(fake.objects.get('library/derived/rollups/clinics-national.json')!.toString('utf8'))
    await reindexCatalog()
    const after = JSON.parse(fake.objects.get('library/derived/rollups/clinics-national.json')!.toString('utf8'))
    expect(after.computedAt).toBe(before.computedAt)

    fake.seed('library/datasets/clinics-national/clinics.csv', 'name,lat,lng,BEDS\nA,0.5,0.5,2\n')
    clearTabularCache()
    clearRollupCache()
    await reindexCatalog()
    const recomputed = JSON.parse(fake.objects.get('library/derived/rollups/clinics-national.json')!.toString('utf8'))
    expect(recomputed.counts).toEqual({ '47157': 1 })
    expect(recomputed.sums).toEqual({ BEDS: { '47157': 2 } })
    expect(recomputed.fileHash).not.toBe(before.fileHash)
  })

  it('404s a roll-up measure the cache cannot answer, and leaves declared measures alone', async () => {
    await expect(readInternalLayerValues('clinics-national~sum_NOPE')).rejects.toMatchObject({ status: 404 })
    await expect(readInternalLayerValues('no-such-layer~count')).rejects.toMatchObject({ status: 404 })
  })
})

// --- Topic on every held layer (DP-C1) ----------------------------------------

/**
 * Same end-to-end shape as the roll-up block above, and for the same reason:
 * the topic is read off the CATALOG row (`category`/`tags`), which only a real
 * reindex puts on the row `listInternalLayers` reads — so the thing worth
 * testing is the whole path, not a hand-built manifest entry.
 */
describe('topic on every held layer (DP-C1)', () => {
  const INDEX = buildCountyIndex([
    { properties: { GEOID: '47157' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] } },
    { properties: { GEOID: '47167' }, geometry: { type: 'Polygon', coordinates: [[[1, 0], [2, 0], [2, 1], [1, 1], [1, 0]]] } },
  ])

  const COUNTY_CSV = 'GEOID,pct_a,pct_b\n47157,10,20\n47167,30,40\n'
  const POINT_CSV = 'name,lat,lng\nP1,0.5,0.5\nP2,1.5,0.5\n'

  let fake: InstanceType<typeof FakeS3>
  let dataDir: string

  function seed(slug: string, file: string, body: string, meta: Record<string, unknown>): void {
    fake.seed(`library/datasets/${slug}/${file}`, body)
    fake.seed(`library/datasets/${slug}/meta.json`, JSON.stringify({ status: 'published', tags: [], ...meta }))
  }

  beforeEach(async () => {
    clearTabularCache()
    clearRollupCache()
    clearInternalLayerBounds()
    useCountyDataForTests({ index: INDEX, populations: new Map() })
    const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
    expect(await initLibraryDb(new Pool() as never)).toBe(true)
    fake = new FakeS3()
    dataDir = mkdtempSync(join(tmpdir(), 'blo-topic-layers-'))
    await initLibraryBucket({ client: fake as never, bucket: 'test-bucket', dataDir })

    // A plain category that is itself a topic — the dataset's own entry and
    // its DECLARED measure (parseMeasures, not a roll-up) both have to carry it.
    seed('health-county', 'health.csv', COUNTY_CSV, {
      title: 'Health county fixture',
      category: 'health',
      layer: {
        geometry: 'county',
        file: 'health.csv',
        geoKey: 'GEOID',
        valueKey: 'pct_a',
        name: 'Health share A',
        description: '',
        source: 'Fixture',
        year: 2026,
      },
      // P9-0: measures sit beside `layer`, not inside it — `parseMeasures`
      // reads `meta.measures`.
      measures: [{ valueKey: 'pct_b', name: 'Health share B' }],
    })
    // A category that is a PURPOSE, not a topic ("research") — the topic has
    // to come from the first tag that is one, and the point layer's own
    // roll-up measure (RU-2) has to inherit that, not the bare category.
    seed('land-points', 'land.csv', POINT_CSV, {
      title: 'Land points fixture',
      category: 'research',
      tags: ['land'],
      layer: {
        geometry: 'point',
        file: 'land.csv',
        latKey: 'lat',
        lngKey: 'lng',
        labelKey: 'name',
        popupFields: [],
        name: 'Land points',
        description: '',
        source: 'Fixture',
        year: 2026,
      },
    })
    // No category, no tags — nobody has filed it, so the topic has to come
    // back null rather than a guess.
    seed('unfiled-county', 'unfiled.csv', COUNTY_CSV, {
      title: 'Unfiled county fixture',
      layer: {
        geometry: 'county',
        file: 'unfiled.csv',
        geoKey: 'GEOID',
        valueKey: 'pct_a',
        name: 'Unfiled share',
        description: '',
        source: 'Fixture',
        year: 2026,
      },
    })
    // A working set with one composite derived column — its topic is always
    // "composite", whatever the set itself is about.
    fake.seed(
      'library/working-sets/demo-set/meta.json',
      JSON.stringify({
        title: 'Demo set',
        status: 'published',
        datasets: [],
        layers: [],
        sites: null,
        savedBy: 'Fixture',
        savedById: 1,
        savedAt: '2026-01-01T00:00:00.000Z',
        derived: [
          {
            id: 'livability',
            label: 'Livability index',
            method: 'weighted mean',
            computedAt: '2026-01-01T00:00:00.000Z',
            analysis: { type: 'composite' },
          },
        ],
      }),
    )
    await reindexCatalog()
  })

  afterEach(async () => {
    await closeLibraryBucket()
    await closeLibraryDb()
    rmSync(dataDir, { recursive: true, force: true })
    useCountyDataForTests(null)
    clearRollupCache()
  })

  it('derives the topic from the category when the category is itself a topic', async () => {
    const layers = await listInternalLayers()
    expect(layers.find(l => l.id === 'internal-health-county')).toMatchObject({ topic: 'health' })
  })

  it('a declared measure inherits its dataset’s topic', async () => {
    const layers = await listInternalLayers()
    expect(layers.find(l => l.id === 'internal-health-county~pct_b')).toMatchObject({
      topic: 'health',
      parent: 'internal-health-county',
      origin: 'dataset',
    })
  })

  it('falls back to the first tag that is a topic when the category is a purpose', async () => {
    const layers = await listInternalLayers()
    expect(layers.find(l => l.id === 'internal-land-points')).toMatchObject({ topic: 'land' })
  })

  it('a roll-up measure (RU-2) inherits its point layer’s topic, not its bare category', async () => {
    const layers = await listInternalLayers()
    expect(layers.find(l => l.id === 'internal-land-points~count')).toMatchObject({
      topic: 'land',
      parent: 'internal-land-points',
      origin: 'rollup',
    })
  })

  it('is null when nobody has filed the dataset under a category or a tag', async () => {
    const layers = await listInternalLayers()
    expect(layers.find(l => l.id === 'internal-unfiled-county')).toMatchObject({ topic: null })
  })

  it('a working-set composite is always "composite"', async () => {
    const layers = await listInternalLayers()
    expect(layers.find(l => l.id === 'internal-demo-set~livability')).toMatchObject({
      topic: 'composite',
      origin: 'working-set',
    })
  })
})

describe('boundsOf', () => {
  /** A frame is for finding the layer on a map of the continental US (Nick,
   *  2026-12-09): a layer with anything in the lower 48 is framed on that
   *  part; Alaska, Hawaii, the territories are drawn but not framed. A layer
   *  with nothing there keeps its own extent. */
  it('frames the lower 48 when a layer has anything there, and the layer itself otherwise', () => {
    const conus: [number, number][] = [[-90.3, 35.4], [-84.4, 33.7], [-118.2, 34.1], [-73.9, 40.7]]
    const outside: [number, number][] = [[-149.9, 61.2], [-157.8, 21.3], [-66.1, 18.4], [144.8, 13.5], [-170.7, -14.3]]
    expect(boundsOf([...conus, ...outside])).toEqual([-118.2, 33.7, -73.9, 40.7])
    expect(boundsOf([[-90.31, 35.35], [-89.6, 34.99]])).toEqual([-90.31, 34.99, -89.6, 35.35])
    expect(boundsOf([[-157.8, 21.3], [-155.5, 19.6]])).toEqual([-157.8, 19.6, -155.5, 21.3])
    expect(boundsOf([])).toBeNull()
  })
})

describe('a layer says what its blanks and zeros mean (`missing`)', () => {
  let fake: InstanceType<typeof FakeS3>
  let dataDir: string
  const layer = (extra: Record<string, unknown> = {}) => ({
    geometry: 'county', name: 'Sites', description: '', source: 'Fixture', year: 2026,
    file: 'd.csv', geoKey: 'GEOID', valueKey: 'sites', dataType: 'count', ...extra,
  })
  const CSV = 'GEOID,sites,wage\n47157,3,900\n47167,1,0\n28033,2,700\n'

  async function publish(meta: Record<string, unknown>, csv = CSV): Promise<void> {
    fake.seed('library/datasets/d/d.csv', csv)
    fake.seed('library/datasets/d/meta.json', JSON.stringify({ title: 'D', status: 'published', category: 'health', tags: [], ...meta }))
    await reindexCatalog()
  }
  const entryOf = async (id: string) => (await listInternalLayers()).find(l => l.id === id)!

  beforeEach(async () => {
    clearTabularCache()
    const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
    expect(await initLibraryDb(new Pool() as never)).toBe(true)
    fake = new FakeS3()
    dataDir = mkdtempSync(join(tmpdir(), 'blo-missing-'))
    await initLibraryBucket({ client: fake as never, bucket: 'test-bucket', dataDir })
  })
  afterEach(async () => {
    await closeLibraryBucket()
    await closeLibraryDb()
    rmSync(dataDir, { recursive: true, force: true })
  })

  it('carries the rule on the entry and on the payload', async () => {
    const rule = { absent: 'zero', note: 'No row means no site.' }
    await publish({ coverage: { scope: 'national' }, layer: layer({ missing: rule }) })
    expect((await entryOf('internal-d')).missing).toEqual(rule)
    const read = (await readInternalLayerValues('d')) as any
    expect(read.missing).toEqual(rule)
    // The values stay the file's own; the scale is the reading's.
    expect(read.values).toEqual({ '47157': 3, '47167': 1, '28033': 2 })
    expect(read.range).toEqual({ min: 0, max: 3 })
  })

  it('never hands a measure its dataset’s rule: each says its own, or reads plainly', async () => {
    await publish({
      coverage: { scope: 'national' },
      layer: layer({ missing: { absent: 'zero' } }),
      measures: [{ valueKey: 'wage', missing: { zero: 'not_reported' } }],
    })
    expect((await entryOf('internal-d~wage')).missing).toEqual({ zero: 'not_reported' })
    const wage = (await readInternalLayerValues('d~wage')) as any
    expect(wage.missing).toEqual({ zero: 'not_reported' })
    expect(wage.range).toEqual({ min: 700, max: 900 })

    await publish({ coverage: { scope: 'national' }, layer: layer({ missing: { absent: 'zero' } }), measures: [{ valueKey: 'wage' }] })
    expect((await entryOf('internal-d~wage')).missing).toBeUndefined()
    expect(((await readInternalLayerValues('d~wage')) as any).range).toEqual({ min: 0, max: 900 })
  })

  it('resolves how far "absent means 0" reaches from the coverage the manifest states', async () => {
    await publish({ coverage: { states: ['TN', 'MS'] }, layer: layer({ missing: { absent: 'zero' } }) })
    expect((await entryOf('internal-d')).missing).toEqual({ absent: 'zero', within: ['28', '47'] })
  })

  it('does not guess that reach from the rows, and says the coverage is unstated', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await publish({ layer: layer({ missing: { absent: 'zero' } }) })
    expect((await entryOf('internal-d')).missing).toEqual({ absent: 'zero' })
    expect(warn.mock.calls.flat().join('\n')).toContain('states no coverage')
    warn.mockRestore()
  })

  it('drops a malformed rule with a warning and keeps the layer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const slug = 'bad-rule'
    fake.seed(`library/datasets/${slug}/d.csv`, CSV)
    fake.seed(`library/datasets/${slug}/meta.json`, JSON.stringify({
      title: 'Bad', status: 'published', layer: layer({ missing: { absent: 'nothing' } }), measures: [{ valueKey: 'wage', missing: { zero: 'not_reported' } }],
    }))
    await reindexCatalog()
    expect(await entryOf('internal-bad-rule')).toMatchObject({ name: 'Sites' })
    expect((await entryOf('internal-bad-rule')).missing).toBeUndefined()
    // The measure's own rule is a separate statement and survives.
    expect((await entryOf('internal-bad-rule~wage')).missing).toEqual({ zero: 'not_reported' })
    expect(warn.mock.calls.flat().join('\n')).toContain('missing.absent must be no_data or zero')
    warn.mockRestore()
  })
})
