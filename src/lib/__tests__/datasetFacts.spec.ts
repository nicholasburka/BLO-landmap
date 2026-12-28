import { describe, it, expect } from 'vitest'
import { datasetFacts, datasetMeasures, sourceLinkOf } from '../datasetFacts'
import type { CatalogEntry } from '../libraryCatalog'
import type { InternalLayerManifestEntry } from '../internalLayers'

const entry = (over: Partial<CatalogEntry> = {}): CatalogEntry =>
  ({ slug: 'broadband', kind: 'dataset', title: 'Broadband', category: '', status: 'published', tags: [], meta: {}, files: [], bytes: 0, ...over })

const layer = (over: Partial<InternalLayerManifestEntry>): InternalLayerManifestEntry =>
  ({
    id: 'internal-broadband', slug: 'broadband', geometry: 'county', name: 'Broadband', valueKey: 'pct', dataType: 'percentage', unit: '%',
    direction: 'higher_better', range: { min: 0, max: 99.5 }, description: 'Share of homes.', source: '', year: 2026, ...over,
  }) as InternalLayerManifestEntry

describe('datasetFacts', () => {
  it('lists only what was recorded', () => {
    expect(datasetFacts(entry())).toEqual([])
    const facts = datasetFacts(
      entry({ organizationLabel: 'FCC', organization: 'fcc', coverage: { scope: 'national', states: [], label: 'National' }, dates: { covers: '2026-06' } }),
    )
    expect(facts.map(f => [f.label, f.value])).toEqual([
      ['Period covered', 'June 2026'],
      ['Area covered', 'National'],
      ['Publisher', 'FCC'],
    ])
  })

  it('finds the source address wherever the manifest wrote it', () => {
    expect(sourceLinkOf({ meta: { source: 'FCC, https://broadbandmap.fcc.gov/data.' } })).toBe('https://broadbandmap.fcc.gov/data')
    expect(sourceLinkOf({ meta: { lineage: { from: 'https://example.gov/x', cleaning: 'none' } } })).toBe('https://example.gov/x')
    expect(sourceLinkOf({ meta: { lineage: { from: 'source:epa' } } })).toBe('')
  })
})

describe('datasetMeasures', () => {
  it('names each measure with its unit, range and direction, and leaves other datasets out', () => {
    const measures = datasetMeasures(entry(), [
      layer({}),
      layer({ id: 'internal-broadband~unserved', valueKey: 'unserved', name: 'Unserved homes', parent: 'internal-broadband', direction: 'lower_better', range: null }),
      layer({ id: 'internal-other', slug: 'other' }),
    ])
    expect(measures.map(m => [m.name, m.unit, m.range, m.direction])).toEqual([
      ['Broadband', 'percent', '0.0% to 99.5%', 'higher is better'],
      ['Unserved homes', 'percent', '', 'lower is better'],
    ])
  })

  it('carries what a blank or a 0 means, when the layer block says', () => {
    const withNotes = entry({
      meta: {
        layer: { missing: { note: 'A blank county did not report.' } },
        measures: [{ valueKey: 'unserved', missing: { note: 'A 0 is a real 0.' } }],
      },
    })
    const measures = datasetMeasures(withNotes, [
      layer({}),
      layer({ id: 'internal-broadband~unserved', valueKey: 'unserved', parent: 'internal-broadband' }),
    ])
    expect(measures.map(m => m.note)).toEqual(['A blank county did not report.', 'A 0 is a real 0.'])
  })

  it('lists the counts of a layer drawn as points, and not the points', () => {
    const measures = datasetMeasures(entry({ slug: 'hospitals' }), [
      layer({ id: 'internal-hospitals', slug: 'hospitals', geometry: 'point', valueKey: null, name: 'Hospitals' }),
      layer({ id: 'internal-hospitals~count', valueKey: 'count', name: 'Number of hospitals', parent: 'internal-hospitals', origin: 'rollup' }),
    ])
    expect(measures.map(m => m.name)).toEqual(['Number of hospitals'])
  })
})
