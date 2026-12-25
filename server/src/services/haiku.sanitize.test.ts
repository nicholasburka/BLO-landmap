import { describe, it, expect } from 'vitest'
// No ANTHROPIC_API_KEY needed to import haiku.js any more (P16-3): the
// model client is built lazily on first call, not at module load.
const { validLayerIdsFor } = await import('./haiku.js')
const { VALID_LAYER_IDS } = await import('../prompt/systemPrompt.js')

const county = { id: 'internal-target-index', slug: 'target-index', geometry: 'county' as const, name: 'Target', dataType: 'index' as const, unit: '', direction: 'higher_better' as const, range: null, description: '', source: '', year: '', file: null, color: null, popupFields: [], updatedAt: null }
const point = { ...county, id: 'internal-orgs', slug: 'orgs', geometry: 'point' as const }

describe('validLayerIdsFor (P5-26)', () => {
  it('validLayerIdsFor never adds point layers and never mutates the public set', () => {
    const ids = validLayerIdsFor([point])
    expect(ids.has('internal-orgs')).toBe(false)
    expect(ids.size).toBe(VALID_LAYER_IDS.size)
    expect(VALID_LAYER_IDS.has('internal-target-index')).toBe(false)
  })
})
