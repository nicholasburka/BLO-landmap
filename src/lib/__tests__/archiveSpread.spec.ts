import { describe, it, expect } from 'vitest'
import { buildArchiveSpread, spreadVintageBuckets, SPREAD_GEOMETRIES, SPREAD_VINTAGE_NONE_LABEL, type SpreadRow } from '../archiveSpread'
import { TOPICS } from '@/config/taxonomy'

/**
 * DP-C6: the arithmetic behind the archive spread — a row per topic, in
 * taxonomy order, a count per geometry, and a vintage bar bucketed the same
 * way the Covers facet already is. Pinned to a fixed `now` (2026-12-08's own
 * clock, matching `DatasetsView`'s Covers-facet tests) so a date-bucketed
 * test is never tied to the day it runs.
 */
const NOW = 2026

describe('buildArchiveSpread (DP-C6)', () => {
  it('returns one row per topic, always every one of them, in taxonomy order', () => {
    const spread = buildArchiveSpread([], NOW)
    expect(spread.map(row => row.topicId)).toEqual(TOPICS.map(t => t.id))
    expect(spread).toHaveLength(TOPICS.length)
    // Nothing drawn: every row is a true zero, not hidden.
    expect(spread.every(row => row.total === 0)).toBe(true)
  })

  it('counts a cell by topic AND geometry', () => {
    const rows: SpreadRow[] = [
      { topic: 'water', geometry: 'county', coversYear: 2024 },
      { topic: 'water', geometry: 'county', coversYear: 2023 },
      { topic: 'water', geometry: 'point', coversYear: 2024 },
      { topic: 'land', geometry: 'point', coversYear: 2024 },
    ]
    const spread = buildArchiveSpread(rows, NOW)
    const water = spread.find(row => row.topicId === 'water')!
    const land = spread.find(row => row.topicId === 'land')!
    expect(water.cells).toEqual({ county: 2, point: 1, line: 0, state: 0 })
    expect(water.total).toBe(3)
    expect(land.cells).toEqual({ county: 0, point: 1, line: 0, state: 0 })
    expect(land.total).toBe(1)
    // Every topic shown, including the ones nothing drew under.
    const economic = spread.find(row => row.topicId === 'economic')!
    expect(economic.total).toBe(0)
  })

  it('leaves a row that does not draw out of every cell, and one with no topic out of everything', () => {
    const rows: SpreadRow[] = [
      { topic: 'water', geometry: '', coversYear: 2024 },
      { topic: '', geometry: 'county', coversYear: 2024 },
    ]
    const spread = buildArchiveSpread(rows, NOW)
    expect(spread.every(row => row.total === 0)).toBe(true)
    // RF-2: the undrawn row is still in its topic's bar, because topic +
    // Covers — what pressing the segment applies — finds it.
    const inBars = spread.flatMap(row => row.vintage.filter(bar => bar.count > 0).map(bar => [row.topicId, bar.id, bar.count]))
    expect(inBars).toEqual([['water', '2024', 1]])
  })

  it('draws the bar oldest to newest with Not stated last (RF-2)', () => {
    expect(spreadVintageBuckets(NOW).map(b => b.id)).toEqual(['older', '2020-2023', '2024', '2025', '2026', 'none'])
    const water = buildArchiveSpread([], NOW).find(row => row.topicId === 'water')!
    expect(water.vintage.map(bar => bar.id)).toEqual(spreadVintageBuckets(NOW).map(b => b.id))
  })

  it('says what each dataset type is (RF-2)', () => {
    expect(SPREAD_GEOMETRIES.map(g => [g.label, g.meaning])).toEqual([
      ['County', 'one number per county'],
      ['Points', 'individual sites'],
      ['Lines', 'pipelines and transmission'],
      ['State', 'one number per state'],
    ])
  })

  it('every geometry id SPREAD_GEOMETRIES names is a key of every cell map', () => {
    const spread = buildArchiveSpread([{ topic: 'water', geometry: 'state', coversYear: null }], NOW)
    const water = spread.find(row => row.topicId === 'water')!
    expect(Object.keys(water.cells).sort()).toEqual(SPREAD_GEOMETRIES.map(g => g.id).sort())
  })

  it('buckets the vintage bar the same way the Covers facet does, end year, Not stated included', () => {
    const rows: SpreadRow[] = [
      { topic: 'water', geometry: 'county', coversYear: 2026 },
      { topic: 'water', geometry: 'county', coversYear: 2025 },
      { topic: 'water', geometry: 'county', coversYear: 2021 }, // 2020-2023 band
      { topic: 'water', geometry: 'county', coversYear: 2015 }, // Older
      { topic: 'water', geometry: 'county', coversYear: null }, // Not stated
    ]
    const water = buildArchiveSpread(rows, NOW).find(row => row.topicId === 'water')!
    const byLabel = Object.fromEntries(water.vintage.map(bar => [bar.label, bar.count]))
    expect(byLabel['2026']).toBe(1)
    expect(byLabel['2025']).toBe(1)
    expect(byLabel['2020–2023']).toBe(1)
    expect(byLabel['Older']).toBe(1)
    expect(byLabel[SPREAD_VINTAGE_NONE_LABEL]).toBe(1)
    // A complete partition: every bar sums to the topic's total.
    expect(water.vintage.reduce((sum, bar) => sum + bar.count, 0)).toBe(water.total)
  })

  it('for a topic whose rows all draw, the cells and the bar both sum to the total', () => {
    const rows: SpreadRow[] = [
      { topic: 'health', geometry: 'county', coversYear: 2024 },
      { topic: 'health', geometry: 'line', coversYear: null },
      { topic: 'health', geometry: 'state', coversYear: 2020 },
    ]
    const health = buildArchiveSpread(rows, NOW).find(row => row.topicId === 'health')!
    const cellSum = Object.values(health.cells).reduce((sum, n) => sum + n, 0)
    const vintageSum = health.vintage.reduce((sum, bar) => sum + bar.count, 0)
    expect(cellSum).toBe(health.total)
    expect(vintageSum).toBe(health.total)
  })
})
