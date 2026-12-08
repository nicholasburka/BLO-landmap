import { describe, it, expect } from 'vitest'
import {
  rowDatesOf,
  toFeatureRowLayer,
  toRegistryRowLayer,
  toRowLayer,
  toSiteRowLayer,
} from '../layerRow'
import type { LayerDefinition } from '@/config/layerRegistry'
import type { InternalFeatureLayer } from '../internalLayers'

/**
 * DW-5: four shapes, one row.
 *
 * `LayerControls` and `SetLayerList` each switched on which KIND of object a
 * layer arrived as — a registry definition, a drawn-feature layer, a public
 * config entry, an EPA site layer — and had drifted into different rows for
 * the same layer, with neither showing the year. These are the four doors
 * into one `RowLayer`, and the date fallbacks are most of what they do.
 */

const COUNTY: LayerDefinition = {
  id: 'internal-cejst',
  name: 'Disadvantaged share (CEJST)',
  category: 'internal',
  dataType: 'percentage',
  direction: 'lower_better',
  unit: '%',
  range: { min: 0, max: 100 },
  description: 'Share of a county living in a disadvantaged tract.',
  source: 'CEQ',
  year: 2022,
  dataPath: '',
  dataKey: 'cejst-county-burden',
  gradient: { css: '', lowLabel: 'Lower', highLabel: 'Higher' },
  formatValue: v => String(v),
}

const POINTS: InternalFeatureLayer = {
  id: 'internal-plants',
  slug: 'power-plants',
  geometry: 'point',
  name: 'Power plants',
  description: 'Operating generators.',
  source: 'EIA',
  color: '#dc2626',
  popupFields: [],
  detailFields: [],
  width: null,
  year: 2024,
}

describe('rowDatesOf — the three date fields (DW-8)', () => {
  it('reads a declared year as the period the data describes', () => {
    expect(rowDatesOf({ year: 2022 })).toEqual({
      year: 2022,
      when: 'Data from 2022',
      whenShort: '2022',
    })
  })

  /** A month is a SNAPSHOT, not a period: a living inventory was true at a
   *  moment, and `coversLabel` is the one place that split becomes words. */
  it('calls a month-precision date "As of", and shortens it for a dense row', () => {
    expect(rowDatesOf({ dates: { covers: '2026-11' } })).toEqual({
      year: 2026,
      when: 'As of November 2026',
      whenShort: 'November 2026',
    })
  })

  /** A period sorts by its END year — DW-9's own reading, so a row and the
   *  Datasets browser's Covers facet cannot disagree about 2019-2023. */
  it('sorts an interval by the year it ends in', () => {
    expect(rowDatesOf({ dates: { covers: '2019/2023' } })).toEqual({
      year: 2023,
      when: 'Data from 2019–2023',
      whenShort: '2019–2023',
    })
  })

  /** A layer that states only a release date falls back to it: for a list
   *  nobody has refreshed since 2019, that is exactly the fact worth
   *  showing. */
  it('falls back to the published date when nothing says what is covered', () => {
    expect(rowDatesOf({ dates: { published: '2019-04' } })).toEqual({
      year: 2019,
      when: 'Published April 2019',
      whenShort: 'April 2019',
    })
  })

  /** A `dates` block that is silent about its period does NOT fall back to
   *  `year` — `layerDatesOf`'s rule, and a composite index relies on it. */
  it('says nothing rather than guessing, for a layer with no readable date', () => {
    expect(rowDatesOf({})).toEqual({ year: null, when: '', whenShort: '' })
    expect(rowDatesOf({ year: 'every five years' })).toEqual({ year: null, when: '', whenShort: '' })
    expect(rowDatesOf({ year: 2024, dates: { published: '' } })).toEqual({
      year: 2024,
      when: 'Data from 2024',
      whenShort: '2024',
    })
  })

  /** The `fetched` stamp is about US, not about the data, and must never
   *  reach a row: a re-push would make a 2019 file read as this year. */
  it('never reads the fetched stamp', () => {
    expect(rowDatesOf({ dates: { fetched: '2026-12-08' } })).toEqual({
      year: null,
      when: '',
      whenShort: '',
    })
  })
})

describe('toRowLayer — a registry definition (DW-5)', () => {
  it('flattens an internal county layer, with its dataset page and its year', () => {
    expect(toRowLayer(COUNTY)).toEqual({
      id: 'internal-cejst',
      name: 'Disadvantaged share (CEJST)',
      geometry: 'county',
      year: 2022,
      when: 'Data from 2022',
      whenShort: '2022',
      description: 'Share of a county living in a disadvantaged tract.',
      source: 'CEQ',
      aboutHref: '/library/cejst-county-burden',
      dataHref: '/library/cejst-county-burden?tab=data',
      kind: 'scored',
    })
  })

  /** Shaded state maps (Nick, 2026-12-08). A choropleth either way — so the
   *  kind stays `scored` and the row carries no swatch — but the geography
   *  word is the one thing in the row that says which polygon it draws on. */
  it('prints `state` for a shaded state layer, and `county` when nothing says otherwise', () => {
    expect(toRowLayer({ ...COUNTY, geometry: 'state' })).toMatchObject({ geometry: 'state', kind: 'scored' })
    expect(toRowLayer({ ...COUNTY, geometry: 'state' }).color).toBeUndefined()
    const { geometry: _dropped, ...noGeometry } = COUNTY
    expect(toRowLayer(noGeometry).geometry).toBe('county')
  })

  /** A measure is a COLUMN of a dataset and has no entry of its own, so its
   *  About link is its dataset's — read off DW-1's `parent` rather than
   *  guessed out of the id. */
  it('points a measure at its dataset\'s page', () => {
    // The manifest's own shapes: a layer id is `internal-` + its slug, and a
    // measure names its dataset's LAYER ID in `parent`.
    const measure = {
      ...COUNTY,
      id: 'internal-cejst-county-burden~pct_pop_climate',
      name: 'Climate change burden',
      dataKey: 'cejst-county-burden~pct_pop_climate',
      parent: 'internal-cejst-county-burden',
    }
    const row = toRowLayer(measure)
    expect(row.aboutHref).toBe('/library/cejst-county-burden')
    expect(row.dataHref).toBe('/library/cejst-county-burden?tab=data')
  })

  /**
   * A composite is a column of a WORKING SET: `/library/<set>~<column>` is no
   * library entry, so a row that linked there would 404. Its source names the
   * set in words instead, and nothing guesses a slug out of an id.
   */
  it('offers no library pages for a working-set composite, which has none', () => {
    const composite = {
      ...COUNTY,
      id: 'internal-efficacy~efficacy',
      name: 'Political efficacy',
      dataKey: 'efficacy~efficacy',
      source: 'Derived from Political efficacy, 2026',
      origin: 'working-set' as const,
    }
    const row = toRowLayer(composite)
    expect(row.aboutHref).toBeUndefined()
    expect(row.dataHref).toBeUndefined()
    expect(row.source).toBe('Derived from Political efficacy, 2026')
  })

  /** A choropleth is a GRADIENT. `toLayerDefinition` gives every internal
   *  definition the same green, so a swatch here would be one colour saying
   *  nothing about four layers — and the list draws none without one. */
  it('gives a scored layer no swatch colour', () => {
    expect(toRowLayer(COUNTY).color).toBeUndefined()
  })

  it('offers no About page for a public layer, which has none', () => {
    const row = toRegistryRowLayer('pct_Black')
    expect(row?.kind).toBe('scored')
    expect(row?.dataHref).toBeUndefined()
    expect(row?.aboutHref).toBeUndefined()
    // The year is the registry's own declared vintage, free of any data entry.
    expect(row?.when).toMatch(/^Data from \d{4}$/)
  })

  /**
   * The one exception, and the reason it exists: `layerConfig.tip()` appended
   * "See methodology, weights, and disclaimer" to this layer's tooltip — the
   * path a navigation audit flagged as hidden — and the tooltip is the row's
   * Details disclosure now.
   */
  it('keeps the composite index\'s methodology link, as the row\'s About link', () => {
    expect(toRegistryRowLayer('combined_scores_v2')?.aboutHref).toBe('/about')
  })

  it('takes the list\'s own label over the registry\'s, and answers null for an unknown id', () => {
    expect(toRegistryRowLayer('contamination', 'County-Level Polluted Site Comparison')?.name).toBe(
      'County-Level Polluted Site Comparison',
    )
    expect(toRegistryRowLayer('not-a-layer')).toBeNull()
  })
})

describe('toFeatureRowLayer — a drawn geometry (DW-5)', () => {
  it('carries the layer\'s own colour, shape, page and year', () => {
    expect(toFeatureRowLayer(POINTS)).toEqual({
      id: 'internal-plants',
      name: 'Power plants',
      geometry: 'point',
      year: 2024,
      when: 'Data from 2024',
      whenShort: '2024',
      description: 'Operating generators.',
      source: 'EIA',
      color: '#dc2626',
      aboutHref: '/library/power-plants',
      dataHref: '/library/power-plants?tab=data',
      kind: 'point',
    })
  })

  /** The kind IS the geometry for an overlay, which is what decides whether
   *  the swatch is a dot, a stroke or an area (P5-24, P7-3, P7-9). */
  it('keeps a line a line and a state a state', () => {
    expect(toFeatureRowLayer({ ...POINTS, geometry: 'line' }).kind).toBe('line')
    expect(toFeatureRowLayer({ ...POINTS, geometry: 'state' }).kind).toBe('state')
  })

  /** A manifest from before DW-8 carries no dates at all, and still reads. */
  it('says nothing about dates for a layer whose manifest predates them', () => {
    const row = toFeatureRowLayer({ ...POINTS, year: undefined })
    expect(row.when).toBe('')
    expect(row.year).toBeNull()
    expect(row.name).toBe('Power plants')
  })

  it('leaves the colour out when the manifest declares none', () => {
    expect(toFeatureRowLayer({ ...POINTS, color: null }).color).toBeUndefined()
  })
})

describe('toSiteRowLayer — an EPA site overlay (DW-5)', () => {
  /** Its `tooltip` is already a sentence with its publisher in it, so it
   *  becomes the description whole: splitting it would print "(EPA) EPA". */
  it('takes the tooltip as the description and keeps the dot\'s colour', () => {
    expect(
      toSiteRowLayer({
        id: 'superfund_sites',
        name: 'Superfund Sites',
        color: '#FFFF00',
        tooltip: 'National Priorities List sites requiring long-term hazardous cleanup. (EPA)',
      }),
    ).toEqual({
      id: 'superfund_sites',
      name: 'Superfund Sites',
      description: 'National Priorities List sites requiring long-term hazardous cleanup. (EPA)',
      color: '#FFFF00',
      kind: 'site',
    })
  })

  /** No geometry word: five layers that all draw as dots gain nothing from
   *  reading "point" five times, and the swatch says it. */
  it('prints no shape word', () => {
    expect(toSiteRowLayer({ id: 'x', name: 'X' }).geometry).toBeUndefined()
  })
})
