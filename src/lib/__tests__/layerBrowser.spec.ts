import { describe, it, expect } from 'vitest'
import {
  INDEX_LAYER_IDS,
  NO_FILTERS,
  PUBLIC_MAP_ROWS,
  UNFILED_LABEL,
  UNFILED_TOPIC,
  emptyStateFor,
  geometryChipsFor,
  groupLayers,
  mapBrowserLayers,
  openDatasetsFor,
  openGroupsFor,
  searchHint,
  searchTextOf,
  indexById,
  topicForDefinition,
  topicOf,
  vintageChipsFor,
  withoutSavedViews,
  type BrowserFilters,
  type BrowserLayer,
} from '@/lib/layerBrowser'
import { LAYER_REGISTRY, type LayerDefinition } from '@/config/layerRegistry'
import type { InternalFeatureLayer } from '@/lib/internalLayers'

/** The year every vintage assertion is measured from, so nothing here is
 *  tied to the day it runs — `coversBuckets`' own rule. */
const NOW = 2026

function layer(partial: Partial<BrowserLayer> & { id: string; name: string }): BrowserLayer {
  const { id, name, ...rest } = partial
  return {
    row: { id, name, kind: 'scored', ...(rest.row ?? {}) },
    topic: rest.topic ?? null,
    parent: rest.parent,
    origin: rest.origin,
    isPublic: rest.isPublic,
    channel: rest.channel,
    unit: rest.unit,
  }
}

function filters(partial: Partial<BrowserFilters> = {}): BrowserFilters {
  return { ...NO_FILTERS, ...partial }
}

describe('topicForDefinition (DP-C4)', () => {
  /**
   * The drift the ticket names: `life_expectancy` is filed `health` in the
   * registry and was hard-coded into the Lens's "Demographics" block, so the
   * one public layer the registry disagreed with sat under the wrong heading.
   * Reading the layer's OWN category is the whole fix.
   */
  it('reads each public layer\'s own category, drift included', () => {
    expect(topicForDefinition(LAYER_REGISTRY.life_expectancy)).toBe('health')
    expect(topicForDefinition(LAYER_REGISTRY.homeownership_by_race)).toBe('equity')
    expect(topicForDefinition(LAYER_REGISTRY.commute_time)).toBe('transportation')
    expect(topicForDefinition(LAYER_REGISTRY.contamination)).toBe('environment')
    expect(topicForDefinition(LAYER_REGISTRY.combined_scores_v2)).toBe('composite')
  })

  it('takes the manifest\'s topic for an internal layer, which has no subject category', () => {
    expect(topicForDefinition({ category: 'internal', topic: 'water' })).toBe('water')
    expect(topicForDefinition({ category: 'internal' })).toBeNull()
    // A word this bundle has never heard of is not a topic, and must not be
    // treated as one — a newer server can send anything.
    expect(topicForDefinition({ category: 'internal', topic: 'not-a-topic' })).toBeNull()
  })
})

describe('what a layer is about (DP-C1)', () => {
  it('falls back to the dataset a measure belongs to', () => {
    const dataset = layer({ id: 'd', name: 'Drinking water', topic: 'water' })
    const measure = layer({ id: 'd~rate', name: 'Rate', parent: 'd' })
    const byId = indexById([dataset, measure])
    expect(topicOf(measure, byId)).toBe('water')
    // Its own topic still wins when the server sent one.
    expect(topicOf({ ...measure, topic: 'health' }, byId)).toBe('health')
  })

  it('is null when neither the layer nor its dataset says', () => {
    const measure = layer({ id: 'd~rate', name: 'Rate', parent: 'd' })
    expect(topicOf(measure, indexById([measure]))).toBeNull()
  })
})

describe('saved views leave the layer list (DP-C5)', () => {
  const rows = [
    layer({ id: 'a', name: 'A dataset', topic: 'land' }),
    layer({ id: 'set~score', name: 'Target index', origin: 'working-set' }),
    layer({ id: 'b~count', name: 'Count', parent: 'b', origin: 'rollup' }),
  ]

  it('drops a working set\'s saved composite and keeps roll-ups, which are measures', () => {
    expect(withoutSavedViews(rows).map(r => r.row.id)).toEqual(['a', 'b~count'])
  })

  it('leaves it out of the groups, the counts and the chips', () => {
    const groups = groupLayers(rows, filters(), NOW)
    expect(groups.flatMap(g => g.datasets.map(d => d.layer.row.id))).not.toContain('set~score')
    expect(groups.reduce((n, g) => n + g.count, 0)).toBe(2)
  })
})

describe('the topic groups (DP-C2)', () => {
  const rows = [
    layer({ id: 'w', name: 'Drinking water', topic: 'water', row: { geometry: 'county' } as never }),
    layer({ id: 'w~rate', name: 'Violation rate', parent: 'w', topic: 'water' }),
    layer({ id: 'p', name: 'Percent Black', topic: 'demographic', isPublic: true }),
    layer({ id: 'h', name: 'Life expectancy', topic: 'health', isPublic: true }),
    layer({ id: 'u', name: 'A table nobody filed' }),
  ]

  it('reads in taxonomy order, People before Water, with the unfiled group last', () => {
    const groups = groupLayers(rows, filters(), NOW)
    expect(groups.map(g => g.id)).toEqual(['demographic', 'health', 'water', UNFILED_TOPIC])
    expect(groups.map(g => g.label)).toEqual(['People', 'Health', 'Water', UNFILED_LABEL])
  })

  it('counts the nested measures in the group\'s own count ("Water · 2")', () => {
    const groups = groupLayers(rows, filters(), NOW)
    const water = groups.find(g => g.id === 'water')
    expect(water?.count).toBe(2)
    expect(water?.datasets).toHaveLength(1)
    expect(water?.datasets[0].children.map(c => c.row.id)).toEqual(['w~rate'])
  })

  it('carries the taxonomy\'s one line for a topic, and none for the unfiled group', () => {
    const groups = groupLayers(rows, filters(), NOW)
    expect(groups.find(g => g.id === 'water')?.description).toContain('drinking water')
    expect(groups.find(g => g.id === UNFILED_TOPIC)?.description).toBe('')
  })

  it('offers no empty groups — fourteen headings over four layers is not a browser', () => {
    const groups = groupLayers([rows[2]], filters(), NOW)
    expect(groups.map(g => g.id)).toEqual(['demographic'])
  })

  it('nests a measure under its dataset through the dataset\'s topic alone', () => {
    const groups = groupLayers(
      [layer({ id: 'w', name: 'Drinking water', topic: 'water' }), layer({ id: 'w~rate', name: 'Rate', parent: 'w' })],
      filters(),
      NOW,
    )
    expect(groups).toHaveLength(1)
    expect(groups[0].datasets[0].children).toHaveLength(1)
  })

  it('files a measure whose dataset is not on this surface as a row of its own', () => {
    const groups = groupLayers([layer({ id: 'w~rate', name: 'Rate', parent: 'gone', topic: 'water' })], filters(), NOW)
    expect(groups[0].datasets.map(d => d.layer.row.id)).toEqual(['w~rate'])
  })
})

describe('search (DP-C2)', () => {
  const dataset = layer({
    id: 'w',
    name: 'Drinking water systems',
    topic: 'water',
    row: { id: 'w', name: 'Drinking water systems', kind: 'scored', source: 'US EPA' } as never,
  })
  const measure = layer({ id: 'w~rate', name: 'Per 10k', parent: 'w', topic: 'water', unit: 'violations' })
  const other = layer({ id: 'p', name: 'Percent Black', topic: 'demographic', isPublic: true })
  const rows = [dataset, measure, other]

  it('matches the name, the dataset\'s name, the unit, the topic label and the publisher', () => {
    const byId = indexById(rows)
    const text = searchTextOf(measure, byId)
    expect(text).toContain('per 10k')
    expect(text).toContain('drinking water systems')
    expect(text).toContain('violations')
    expect(text).toContain('water')
    expect(searchTextOf(dataset, byId)).toContain('us epa')
  })

  it('finds a topic\'s layers by the topic\'s own plain words', () => {
    const groups = groupLayers(rows, filters({ query: 'People' }), NOW)
    expect(groups.map(g => g.id)).toEqual(['demographic'])
  })

  it('keeps every measure of a dataset that matched', () => {
    const groups = groupLayers(rows, filters({ query: 'drinking' }), NOW)
    expect(groups[0].datasets[0].children.map(c => c.row.id)).toEqual(['w~rate'])
    expect(groups[0].datasets[0].contextOnly).toBe(false)
  })

  it('pulls a matching measure\'s dataset in as context, marked as such', () => {
    const groups = groupLayers(rows, filters({ query: 'violations' }), NOW)
    expect(groups).toHaveLength(1)
    const node = groups[0].datasets[0]
    expect(node.layer.row.id).toBe('w')
    expect(node.contextOnly).toBe(true)
    expect(node.children.map(c => c.row.id)).toEqual(['w~rate'])
  })

  it('finds nothing when nothing matches, rather than everything', () => {
    expect(groupLayers(rows, filters({ query: 'wetland' }), NOW)).toEqual([])
  })
})

describe('the chips (DP-C2)', () => {
  const rows = [
    layer({ id: 'a', name: 'A', row: { id: 'a', name: 'A', kind: 'scored', geometry: 'county', year: 2026 } as never }),
    layer({ id: 'b', name: 'B', row: { id: 'b', name: 'B', kind: 'point', geometry: 'point', year: 2019 } as never }),
    layer({ id: 'c', name: 'C', row: { id: 'c', name: 'C', kind: 'line', geometry: 'line', year: 2022 } as never }),
    layer({ id: 'd', name: 'D', row: { id: 'd', name: 'D', kind: 'scored', geometry: 'county' } as never }),
  ]

  it('offers only the geometries present, in the map\'s own reading order, with counts', () => {
    expect(geometryChipsFor(rows)).toEqual([
      { id: 'county', label: 'County', count: 2 },
      { id: 'point', label: 'Points', count: 1 },
      { id: 'line', label: 'Lines', count: 1 },
    ])
  })

  it('buckets vintages the way the finder\'s Covers facet does, Unknown last', () => {
    expect(vintageChipsFor(rows, NOW)).toEqual([
      { id: '2026', label: '2026', count: 1 },
      { id: '2020-2023', label: '2020–2023', count: 1 },
      { id: 'older', label: 'Older', count: 1 },
      { id: 'unknown', label: 'Unknown', count: 1 },
    ])
  })

  it('narrows by geometry', () => {
    const groups = groupLayers(rows, filters({ geometries: ['point', 'line'] }), NOW)
    expect(groups.flatMap(g => g.datasets.map(d => d.layer.row.id))).toEqual(['b', 'c'])
  })

  it('narrows by vintage, the unknown bucket included', () => {
    const groups = groupLayers(rows, filters({ vintages: ['unknown'] }), NOW)
    expect(groups.flatMap(g => g.datasets.map(d => d.layer.row.id))).toEqual(['d'])
  })

  it('narrows to the public map\'s own layers, which stay inside their topic groups', () => {
    const mixed = [
      layer({ id: 'p', name: 'Percent Black', topic: 'demographic', isPublic: true }),
      layer({ id: 'i', name: 'A held dataset', topic: 'demographic' }),
    ]
    const groups = groupLayers(mixed, filters({ publicOnly: true }), NOW)
    expect(groups.map(g => g.id)).toEqual(['demographic'])
    expect(groups[0].datasets.map(d => d.layer.row.id)).toEqual(['p'])
  })
})

describe('what starts open', () => {
  const rows = [
    layer({ id: 'w', name: 'Drinking water', topic: 'water' }),
    layer({ id: 'w~rate', name: 'Rate', parent: 'w', topic: 'water' }),
    layer({ id: 'p', name: 'Percent Black', topic: 'demographic' }),
  ]
  const groups = groupLayers(rows, filters(), NOW)

  it('opens the group holding a selected layer, and no others', () => {
    expect(openGroupsFor(groups, ['p'], false)).toEqual(['demographic'])
    expect(openGroupsFor(groups, [], false)).toEqual([])
  })

  it('opens the group holding a selected MEASURE, so it is not hidden under its dataset', () => {
    expect(openGroupsFor(groups, ['w~rate'], false)).toEqual(['water'])
    expect(openDatasetsFor(groups, ['w~rate'], false)).toEqual(['w'])
  })

  it('opens everything while a search is running — a hit behind a heading is not a hit', () => {
    expect(openGroupsFor(groups, [], true)).toEqual(['demographic', 'water'])
    expect(openDatasetsFor(groups, [], true)).toEqual(['w'])
  })
})

describe('the empty state', () => {
  it('says what was searched for and names the group worth trying', () => {
    expect(emptyStateFor(filters({ query: 'wetland' }))).toBe(
      'No layers mention “wetland”. Try the Water group.',
    )
    expect(emptyStateFor(filters({ query: 'commute' }))).toBe(
      'No layers mention “commute”. Try the Getting to work group.',
    )
  })

  it('blames the filters when the filters are what emptied the list', () => {
    expect(emptyStateFor(filters({ geometries: ['line'] }))).toBe(
      'No layers match these filters. Try clearing one.',
    )
    expect(emptyStateFor(filters({ query: 'zzz', publicOnly: true }))).toContain('Try clearing them')
  })

  it('offers no hint the taxonomy cannot back', () => {
    expect(searchHint('zzzz')).toBeNull()
    expect(searchHint('wetlands')).toBe('Water')
    // A plural the reader typed and the taxonomy spells singular.
    expect(searchHint('parcel')).toBe('Land')
  })
})

describe('the map\'s own rows (DP-C3)', () => {
  const internalDef: LayerDefinition = {
    ...LAYER_REGISTRY.pct_Black,
    id: 'internal-wells',
    name: 'Wells',
    category: 'internal',
    topic: 'water',
    dataKey: 'wells',
  }
  const drawn: InternalFeatureLayer = {
    id: 'internal-orgs',
    slug: 'orgs',
    geometry: 'point',
    name: 'Organizations',
    description: '',
    source: '',
    color: '#123456',
    popupFields: [],
    detailFields: [],
    width: null,
    topic: 'network',
  }

  it('lists the library first, then every public layer but the index', () => {
    const rows = mapBrowserLayers([internalDef], [drawn])
    expect(rows.slice(0, 2).map(r => r.row.id)).toEqual(['internal-wells', 'internal-orgs'])
    const ids = rows.map(r => r.row.id)
    for (const index of INDEX_LAYER_IDS) expect(ids).not.toContain(index)
    expect(ids).toContain('life_expectancy')
    expect(rows).toHaveLength(2 + PUBLIC_MAP_ROWS.length)
  })

  it('tags each row with its topic and the channel it is toggled down', () => {
    const rows = mapBrowserLayers([internalDef], [drawn])
    const byId = new Map(rows.map(r => [r.row.id, r]))
    expect(byId.get('internal-wells')).toMatchObject({ topic: 'water', channel: 'internal' })
    expect(byId.get('internal-orgs')).toMatchObject({ topic: 'network', channel: 'drawn' })
    // The drift again, from the other side: filed under Health, toggled
    // through the demographic array.
    expect(byId.get('life_expectancy')).toMatchObject({
      topic: 'health',
      channel: 'demographic',
      isPublic: true,
    })
    expect(byId.get('homeownership_by_race')).toMatchObject({ topic: 'equity', channel: 'housing' })
  })

  it('paints a fallback swatch only when the host asks for one', () => {
    expect(mapBrowserLayers([], [{ ...drawn, color: null }])[0].row.color).toBeUndefined()
    expect(mapBrowserLayers([], [{ ...drawn, color: null }], '#6b7280')[0].row.color).toBe('#6b7280')
  })

  it('groups a real map\'s public layers under the taxonomy\'s words, not the Lens\'s old headings', () => {
    const groups = groupLayers(mapBrowserLayers([], []), filters(), NOW)
    expect(groups.map(g => g.label)).toEqual([
      'People',
      'Jobs and income',
      'Housing',
      'Equity',
      'Getting to work',
      'Health',
    ])
    expect(groups.map(g => g.label)).not.toContain('Demographics')
    expect(groups.map(g => g.label)).not.toContain('Economic Indicators')
    expect(groups.map(g => g.label)).not.toContain('Racial Equity')
  })
})
