import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'

vi.mock('@/lib/apiBase', () => ({
  internalFetch: vi.fn(),
  setInternalCsrfToken: vi.fn(),
  API_URL: '',
}))

import { useCurrentView, buildPaneContext, describeCurrentView } from '../useCurrentView'
import { useMapState, type MapState } from '../useMapState'
import {
  featureLayersFrom,
  registerInternalLayers,
  unregisterInternalLayers,
  type FeatureGeometry,
  type InternalFeature,
  type InternalFeatureCollection,
  type InternalLayerManifestEntry,
} from '@/lib/internalLayers'
import type { MapFocus } from '@/lib/mapDeepLinks'

/**
 * MW-6. One shape for "what am I looking at", built from whatever `MapState`
 * the host already owns — because before this the public map's Ask bar sent
 * threshold filters, the Ask box sent nothing, and only the chat page sent a
 * pane context. Three answers to one question is two answers too many.
 *
 * Every id in here is a POINTER. The assertions are about which pointers go
 * out and which are dropped; what they resolve to is the server's half
 * (`server/src/services/viewContext.ts`).
 */

const MANIFEST: InternalLayerManifestEntry = {
  id: 'internal-manufacturing',
  slug: 'manufacturing',
  name: 'Manufacturing concentration',
  geometry: 'county',
  dataType: 'index',
  unit: '',
  direction: 'higher_better',
  range: { min: 0, max: 1 },
  description: 'Where the plants are.',
  source: '',
  year: 2026,
  file: null,
  color: null,
  popupFields: [],
  bbox: null,
  updatedAt: '2026-12-05T10:00:00.000Z',
}

const POINTS: InternalLayerManifestEntry = {
  ...MANIFEST,
  id: 'internal-data-centers',
  slug: 'data-centers',
  name: 'Data Centers (FracTracker)',
  geometry: 'point',
  file: 'data-centers.csv',
}

const LINES: InternalLayerManifestEntry = {
  ...POINTS,
  id: 'internal-transmission',
  slug: 'transmission',
  name: 'Transmission lines',
  geometry: 'line',
}

const STATES: InternalLayerManifestEntry = {
  ...POINTS,
  id: 'internal-permits',
  slug: 'permits',
  name: 'Permit authorities',
  geometry: 'state',
}

function point(label: string): InternalFeature {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [-84.4, 33.7] },
    properties: label ? { _label: label } : {},
  } as InternalFeature
}

function collection(
  entry: InternalLayerManifestEntry,
  features: InternalFeature[],
): InternalFeatureCollection {
  return {
    id: entry.id,
    slug: entry.slug,
    geometry: entry.geometry as FeatureGeometry,
    type: 'FeatureCollection',
    features,
    count: features.length,
    skipped: 0,
    bbox: null,
  }
}

/** A map whose manifest knows the three drawn layers and the county one, so
 *  any of them can be selected. Starts bare: nothing on, nothing scored. */
function bareMap(): MapState {
  const state = useMapState()
  state.layers.pointDefinitions.value = featureLayersFrom([POINTS, LINES, STATES])
  state.layers.internalDefinitions.value = registerInternalLayers([MANIFEST], state.instanceId)
  state.query.applyBare({ points: [] })
  return state
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  unregisterInternalLayers()
})

describe('useCurrentView — nothing on screen', () => {
  it('is null for a bare map with no record, camera or county', () => {
    const current = useCurrentView(bareMap())
    expect(current.view.value).toBeNull()
  })

  it('summarises a bare map as the empty string, so a sender keeps its own placeholder', () => {
    const current = useCurrentView(bareMap())
    expect(current.summary.value).toBe('')
  })

  it('is NOT null for the public map as it loads, which has the index on', () => {
    // The default selection is `combined_scores_v2`, and a reader asking "why
    // is Shelby green?" is asking about it.
    const current = useCurrentView(useMapState())
    expect(current.view.value?.layers).toEqual([{ id: 'combined_scores_v2', weight: undefined }])
  })
})

describe('useCurrentView — the layers', () => {
  it('sends every selected layer, drawn geometries first, with its weight', () => {
    const state = bareMap()
    state.applyQueryState({
      layers: [
        { layerId: 'pct_Black', weight: 7 },
        { layerId: 'internal-manufacturing', weight: 3 },
      ],
      filters: [],
      regionStates: [],
      limit: null,
    })
    state.setInternalFeatureLayers(['internal-data-centers'])

    const current = useCurrentView(state)
    expect(current.view.value?.layers).toEqual([
      { id: 'internal-data-centers', weight: undefined },
      { id: 'pct_Black', weight: 7 },
      { id: 'internal-manufacturing', weight: 3 },
    ])
  })

  it('carries the filters as a floor, a ceiling or both — one shape for the model', () => {
    const state = bareMap()
    state.applyQueryState({
      layers: [{ layerId: 'pct_Black', weight: 5 }],
      filters: [
        { layerId: 'pct_Black', operator: 'greater_than', value: 20 },
        { layerId: 'median_home_value', operator: 'less_than', value: 300000 },
        { layerId: 'avg_weekly_wage', operator: 'between', value: 800, max: 1200 },
      ],
      regionStates: [],
      limit: null,
    })

    expect(useCurrentView(state).view.value?.filters).toEqual([
      { layerId: 'pct_Black', min: 20 },
      { layerId: 'median_home_value', max: 300000 },
      { layerId: 'avg_weekly_wage', min: 800, max: 1200 },
    ])
  })

  it('carries the region, the limit and the host’s county as pointers', () => {
    const state = bareMap()
    state.applyQueryState({
      layers: [{ layerId: 'pct_Black', weight: 5 }],
      filters: [],
      regionStates: ['GA', 'TN'],
      limit: 10,
    })

    const county = ref<string | null>('47157')
    const view = useCurrentView(state, { county }).view.value
    expect(view?.states).toEqual(['GA', 'TN'])
    expect(view?.limit).toBe(10)
    expect(view?.county).toEqual({ geoId: '47157' })
  })

  it('has a county of its own even with nothing drawn — an open county is a subject', () => {
    const county = ref<string | null>('47157')
    const current = useCurrentView(bareMap(), { county })
    expect(current.view.value).toEqual(
      expect.objectContaining({ layers: [], county: { geoId: '47157' } }),
    )
  })

  it('drops a county the host has closed', () => {
    const county = ref<string | null>('47157')
    const current = useCurrentView(bareMap(), { county })
    county.value = null
    expect(current.view.value).toBeNull()
  })
})

describe('useCurrentView — the focused record', () => {
  it('takes the pane’s own focus when the host opened on a record (MW-2)', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-data-centers'])
    const focus = ref<MapFocus | null>({ layerId: 'internal-data-centers', label: 'Memphis Depot' })

    expect(useCurrentView(state, { focus }).view.value?.entity).toEqual({
      layerId: 'internal-data-centers',
      label: 'Memphis Depot',
    })
  })

  it('resolves activeEntity to the label its own layer gives it', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-data-centers'])
    state.layers.pointData.value['internal-data-centers'] = collection(POINTS, [
      point('TVA Allen'),
      point('Memphis Depot'),
    ])
    state.layers.activeEntity.value = { layerId: 'internal-data-centers', index: 1 }

    expect(useCurrentView(state).view.value?.entity).toEqual({
      layerId: 'internal-data-centers',
      label: 'Memphis Depot',
    })
  })

  it('resolves a line layer’s record too', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-transmission'])
    state.layers.pointData.value['internal-transmission'] = collection(LINES, [point('Allen tie')])
    state.layers.activeEntity.value = { layerId: 'internal-transmission', index: 0 }

    expect(useCurrentView(state).view.value?.entity).toEqual({
      layerId: 'internal-transmission',
      label: 'Allen tie',
    })
  })

  it('does not call a state polygon a record', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-permits'])
    state.layers.pointData.value['internal-permits'] = collection(STATES, [point('Georgia')])
    state.layers.activeEntity.value = { layerId: 'internal-permits', index: 0 }

    expect(useCurrentView(state).view.value?.entity).toBeNull()
  })

  it('sends no entity for a feature with no label, or an index past the end', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-data-centers'])
    state.layers.pointData.value['internal-data-centers'] = collection(POINTS, [point('')])

    state.layers.activeEntity.value = { layerId: 'internal-data-centers', index: 0 }
    expect(useCurrentView(state).view.value?.entity).toBeNull()

    state.layers.activeEntity.value = { layerId: 'internal-data-centers', index: 9 }
    expect(useCurrentView(state).view.value?.entity).toBeNull()
  })

  it('sends no entity while the features are still in flight', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-data-centers'])
    state.layers.activeEntity.value = { layerId: 'internal-data-centers', index: 0 }
    expect(useCurrentView(state).view.value?.entity).toBeNull()
  })

  it('prefers the host’s focus over a click, because it is what the reader asked for', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-data-centers'])
    state.layers.pointData.value['internal-data-centers'] = collection(POINTS, [point('TVA Allen')])
    state.layers.activeEntity.value = { layerId: 'internal-data-centers', index: 0 }
    const focus = ref<MapFocus | null>({ layerId: 'internal-data-centers', label: 'Memphis Depot' })

    expect(useCurrentView(state, { focus }).view.value?.entity?.label).toBe('Memphis Depot')
  })

  it('is a context in its own right: a record open on an otherwise bare map', () => {
    const focus = ref<MapFocus | null>({ layerId: 'internal-data-centers', label: 'Memphis Depot' })
    expect(useCurrentView(bareMap(), { focus }).view.value?.entity?.label).toBe('Memphis Depot')
  })
})

describe('useCurrentView — the camera', () => {
  it('sends the viewport the canvas wrote, lng first', () => {
    const state = bareMap()
    state.layers.viewport.value = { center: [-90.049, 35.1495], zoom: 11 }

    expect(useCurrentView(state).view.value?.viewport).toEqual({
      center: [-90.049, 35.1495],
      zoom: 11,
    })
  })

  it('copies the centre, so a context already built cannot move under a moveend', () => {
    const state = bareMap()
    const live: { center: [number, number]; zoom: number } = { center: [-90, 35], zoom: 9 }
    state.layers.viewport.value = live
    const sent = useCurrentView(state).view.value?.viewport

    live.center[0] = 0
    expect(sent?.center).toEqual([-90, 35])
  })

  it('sends null when the canvas has not mounted yet', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-data-centers'])
    expect(useCurrentView(state).view.value?.viewport).toBeNull()
  })
})

describe('useCurrentView — the origin', () => {
  it('carries the host’s origin when it supplies one', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-data-centers'])
    const origin = () => ({ path: '/library/data-centers', title: 'Data centers' })

    expect(useCurrentView(state, { origin }).view.value?.origin).toEqual({
      path: '/library/data-centers',
      title: 'Data centers',
    })
  })

  it('leaves the field off entirely when the host has no origin', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-data-centers'])
    expect(useCurrentView(state).view.value).not.toHaveProperty('origin')
  })
})

describe('useCurrentView — the summary', () => {
  it('names one drawn layer in the middle of a sentence', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-data-centers'])
    // Lower-cased word by word, so a word carrying its own capitals keeps
    // them: nobody writes "fractracker".
    expect(useCurrentView(state).summary.value).toBe('data centers (FracTracker)')
  })

  it('joins the drawn layers and the scored ones with an "and"', () => {
    const state = bareMap()
    state.applyQueryState({
      layers: [{ layerId: 'internal-manufacturing', weight: 5 }],
      filters: [],
      regionStates: [],
      limit: null,
    })
    state.setInternalFeatureLayers(['internal-data-centers'])

    expect(useCurrentView(state).summary.value).toBe(
      'data centers (FracTracker) and manufacturing concentration',
    )
  })

  it('reads three as a list', () => {
    const state = bareMap()
    state.applyQueryState({
      layers: [
        { layerId: 'median_home_value', weight: 5 },
        { layerId: 'internal-manufacturing', weight: 5 },
      ],
      filters: [],
      regionStates: [],
      limit: null,
    })
    state.setInternalFeatureLayers(['internal-data-centers'])

    expect(useCurrentView(state).summary.value).toBe(
      'data centers (FracTracker), median home value and manufacturing concentration',
    )
  })

  it('adds the focused record after an "or"', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-data-centers'])
    const focus = ref<MapFocus | null>({ layerId: 'internal-data-centers', label: 'Memphis Depot' })

    expect(useCurrentView(state, { focus }).summary.value).toBe(
      'data centers (FracTracker), or Memphis Depot',
    )
  })

  it('is just the record when the record is all there is', () => {
    const focus = ref<MapFocus | null>({ layerId: 'internal-data-centers', label: 'Memphis Depot' })
    expect(useCurrentView(bareMap(), { focus }).summary.value).toBe('Memphis Depot')
  })

  it('names the index only while the index is on', () => {
    const state = useMapState()
    expect(useCurrentView(state).summary.value).toBe('BLO livability index')
    state.query.applyBare({ points: [] })
    expect(useCurrentView(state).summary.value).toBe('')
  })

  it('leaves out an internal id the manifest has not described yet', () => {
    // A layer selected before its manifest lands has no name to give, and a
    // placeholder with a layer id in it is worse than a shorter line.
    const state = bareMap()
    state.layers.internal.value = ['internal-not-yet']
    expect(useCurrentView(state).summary.value).toBe('')
    expect(useCurrentView(state).view.value?.layers).toEqual([
      { id: 'internal-not-yet', weight: undefined },
    ])
  })
})

describe('the pure halves', () => {
  it('buildPaneContext and describeCurrentView need no composable, so a host can adopt them', () => {
    const state = bareMap()
    state.setInternalFeatureLayers(['internal-data-centers'])

    expect(buildPaneContext(state)?.layers).toEqual([
      { id: 'internal-data-centers', weight: undefined },
    ])
    expect(describeCurrentView(state)).toBe('data centers (FracTracker)')
  })

  it('recomputes as the map changes, because the composable is computed over live refs', () => {
    const state = bareMap()
    const current = useCurrentView(state)
    expect(current.view.value).toBeNull()

    state.setInternalFeatureLayers(['internal-data-centers'])
    expect(current.view.value?.layers).toEqual([{ id: 'internal-data-centers', weight: undefined }])
    expect(current.summary.value).toBe('data centers (FracTracker)')
  })
})
