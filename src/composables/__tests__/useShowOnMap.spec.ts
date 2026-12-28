import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'

// `sharedManifest` is the seam `loadInternalLayers` calls, and the only thing
// here that reaches the network. Everything else — the registry routing, the
// scoring query, the subset, the frame — is the real code running over the
// fake, because that is what this ticket is about getting right.
vi.mock('@/lib/internalLayers', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/internalLayers')>()
  return { ...actual, sharedManifest: vi.fn() }
})

import {
  sharedManifest,
  clearInternalLayerCache,
  type InternalLayerManifestEntry,
} from '@/lib/internalLayers'
import {
  carriedScore,
  useShowOnMap,
  type MapSelection,
  type ShowOnMap,
  type ShowOnMapOptions,
} from '../useShowOnMap'
import { stubViewportWidth, restoreViewport } from '@/testing/viewport'

/**
 * P6-14. The substance of the ticket: a page hands the map what it is
 * showing, and `query.only` carries the one thing a `?layers=…&fit=…` link
 * never could — *this subset is the answer*.
 */

const mockedManifest = vi.mocked(sharedManifest)

const COUNTY_LAYER: InternalLayerManifestEntry = {
  id: 'internal-flood',
  slug: 'flood',
  name: 'Flood risk',
  geometry: 'county',
  dataType: 'index',
  unit: '',
  direction: 'higher_better',
  range: { min: 0, max: 1 },
  description: 'Where the water goes.',
  source: '',
  year: 2026,
  file: null,
  color: null,
  popupFields: [],
  bbox: null,
  updatedAt: '2026-10-03T10:00:00.000Z',
}

const LINE_LAYER: InternalLayerManifestEntry = {
  ...COUNTY_LAYER,
  id: 'internal-transmission',
  slug: 'transmission',
  name: 'Transmission lines (345 kV+)',
  geometry: 'line',
}

const POINT_LAYER: InternalLayerManifestEntry = {
  ...COUNTY_LAYER,
  id: 'internal-orgs',
  slug: 'orgs',
  name: 'Organizations (HQ)',
  geometry: 'point',
}

beforeEach(() => {
  mockedManifest.mockReset()
  mockedManifest.mockResolvedValue([])
  clearInternalLayerCache()
  stubViewportWidth(1280)
})

afterEach(() => {
  restoreViewport()
  clearInternalLayerCache()
})

/** Mount a host holding one of these and hand it back, settled. */
async function host(selection: MapSelection, options?: ShowOnMapOptions): Promise<ShowOnMap> {
  let map!: ShowOnMap
  mount(
    defineComponent({
      setup() {
        map = useShowOnMap(selection, options)
        return () => h('span', String(map.isOpen.value))
      },
    }),
  )
  await nextTick()
  return map
}

describe('useShowOnMap (P6-14)', () => {
  it('puts the page\'s layer on and draws the page\'s own rows as the answer', async () => {
    const shown = ref(['01001', '13121', '28033'])
    const map = await host({ layers: () => ['pct_Black'], only: () => shown.value })

    // Nothing is applied before anyone asks: a page that never opens a pane
    // pays for none of this.
    expect(map.state.query.only.value).toBeNull()

    map.open()
    expect(map.state.layers.demographic.value).toEqual(['pct_Black'])
    expect(map.state.query.only.value).toEqual(['01001', '13121', '28033'])
    // `only` IS the answer: these are the saturated counties, everything else
    // dims behind them — with no limit and no scoring query needed.
    expect([...map.state.query.topNGeoIds.value]).toEqual(['01001', '13121', '28033'])
  })

  /**
   * P9-1. The bug this ticket exists for: `apply()` split ids into "is it a
   * known point layer" and "everything else gets scored at weight 5". A line
   * layer is not a point, so it was scored as though it were a column of
   * county numbers — and a working set's map drew a choropleth with no legend
   * instead of the set's own layers.
   */
  it('draws a line layer instead of scoring it', async () => {
    mockedManifest.mockResolvedValue([LINE_LAYER])
    const map = await host({ layers: () => ['internal-transmission'] })
    map.open()
    await flushPromises()
    await nextTick()

    expect(map.state.layers.points.value).toContain('internal-transmission')
    // and emphatically NOT a scoring term
    expect(map.state.query.scoring.value.map(l => l.layerId)).not.toContain('internal-transmission')
  })

  it('still scores an internal COUNTY layer — that one really is a column of numbers', async () => {
    mockedManifest.mockResolvedValue([COUNTY_LAYER])
    const map = await host({ layers: () => ['internal-flood'] })
    map.open()
    await flushPromises()
    await nextTick()

    expect(map.state.query.scoring.value.map(l => l.layerId)).toContain('internal-flood')
    expect(map.state.layers.points.value).not.toContain('internal-flood')
  })

  /**
   * The failure was a race, not only a mis-split: `apply()` ran once before
   * the manifest landed, when every internal id is unclassifiable, and the
   * old code's default for "unknown" was *score it*. Holding an unclassified
   * id back means the wrong thing is never drawn, even for a moment.
   */
  it('holds an unclassified internal id back rather than guessing it is scorable', async () => {
    let resolve!: (v: InternalLayerManifestEntry[]) => void
    mockedManifest.mockReturnValue(new Promise(r => { resolve = r }))
    const map = await host({ layers: () => ['internal-transmission'] })
    map.open()
    await nextTick()

    // manifest still in flight — nothing is scored on a guess
    expect(map.state.query.scoring.value.map(l => l.layerId)).not.toContain('internal-transmission')

    resolve([LINE_LAYER])
    await flushPromises()
    await nextTick()

    expect(map.state.layers.points.value).toContain('internal-transmission')
  })

  it('re-applies when the manifest lands, without depending on sync() ordering', async () => {
    mockedManifest.mockResolvedValue([LINE_LAYER, POINT_LAYER, COUNTY_LAYER])
    const map = await host({ layers: () => ['internal-transmission', 'internal-orgs', 'internal-flood'] })
    map.open()
    await flushPromises()
    await nextTick()

    expect([...map.state.layers.points.value].sort()).toEqual(['internal-orgs', 'internal-transmission'])
    expect(map.state.query.scoring.value.map(l => l.layerId)).toEqual(['internal-flood'])
  })

  it('a public registry layer is scored, manifest or no manifest', async () => {
    const map = await host({ layers: () => ['pct_Black'] })
    map.open()
    await nextTick()
    expect(map.state.layers.demographic.value).toEqual(['pct_Black'])
  })

  it('frames the subset, which is what the deep link could only approximate', async () => {
    const map = await host({ layers: () => ['pct_Black'], only: () => ['13121', '13089'] })
    map.open()
    expect(map.fit.value).toEqual({ geoIds: ['13121', '13089'] })
  })

  it('follows the page while it is open — filter the table and the map narrows', async () => {
    const shown = ref(['01001', '13121', '28033'])
    const map = await host({ layers: () => ['pct_Black'], only: () => shown.value })
    map.open()
    expect(map.state.query.only.value).toHaveLength(3)

    shown.value = ['13121']
    await nextTick()
    await flushPromises()

    expect(map.state.query.only.value).toEqual(['13121'])
    expect(map.fit.value).toEqual({ geoIds: ['13121'] })
  })

  it('follows a layer the page toggles, too', async () => {
    const layers = ref(['pct_Black'])
    const map = await host({ layers: () => layers.value })
    map.open()
    expect(map.state.layers.demographic.value).toEqual(['pct_Black'])

    layers.value = ['median_home_value']
    await nextTick()
    await flushPromises()

    expect(map.state.layers.demographic.value).toEqual([])
    expect(map.state.layers.housing.value).toEqual(['median_home_value'])
  })

  it('leaves the map alone while it is shut — a closed pane is not a live view', async () => {
    const shown = ref(['01001'])
    const map = await host({ layers: () => ['pct_Black'], only: () => shown.value })
    shown.value = ['13121', '28033']
    await nextTick()
    await flushPromises()
    expect(map.state.query.only.value).toBeNull()
  })

  it('treats an empty subset as "the whole layer", not "nothing"', async () => {
    // A page with no county key column, or a table whose rows are not
    // counties at all: the layer is still worth drawing.
    const map = await host({ layers: () => ['pct_Black'], only: () => [] })
    map.open()
    expect(map.state.query.only.value).toBeNull()
    expect(map.fit.value).toBeNull()
    expect(map.state.layers.demographic.value).toEqual(['pct_Black'])
  })

  it('waits for the manifest before an internal county layer can resolve', async () => {
    mockedManifest.mockResolvedValue([COUNTY_LAYER])
    const map = await host({ layers: () => ['internal-flood'], only: () => ['13121'] })

    map.open()
    // The registry is empty at this instant, so the id is dropped — the
    // synchronous pass is only there to get the obvious part right at once.
    expect(map.state.layers.internal.value).toEqual([])

    await flushPromises()
    expect(mockedManifest).toHaveBeenCalled()
    expect(map.state.layers.internal.value).toEqual(['internal-flood'])
    expect(map.state.query.only.value).toEqual(['13121'])
  })

  it('routes a point layer to the overlay list, never into the scoring query', async () => {
    mockedManifest.mockResolvedValue([POINT_LAYER])
    const map = await host({ layers: () => ['internal-orgs'] })

    map.open()
    await flushPromises()

    expect(map.state.layers.points.value).toEqual(['internal-orgs'])
    // A point overlay has its own source and its own markers; scoring it
    // would be a category error.
    expect(map.state.layers.internal.value).toEqual([])
    expect(map.state.query.scoring.value).toEqual([])
  })

  it('fetches no manifest for a page showing only public layers', async () => {
    const map = await host({ layers: () => ['pct_Black'] })
    map.open()
    await flushPromises()
    expect(mockedManifest).not.toHaveBeenCalled()
  })

  it('lets the page override the frame — a point layer has no county polygons', async () => {
    const map = await host({
      layers: () => ['pct_Black'],
      only: () => ['13121'],
      fit: () => ({ bbox: [-85, 30, -80, 35] }),
    })
    map.open()
    expect(map.fit.value).toEqual({ bbox: [-85, 30, -80, 35] })
  })

  it('does not open below the breakpoint, and applies nothing when it cannot', async () => {
    restoreViewport()
    stubViewportWidth(390)
    const map = await host({ layers: () => ['pct_Black'], only: () => ['13121'] })
    map.open()
    expect(map.isOpen.value).toBe(false)
    expect(map.state.query.only.value).toBeNull()
    expect(map.state.layers.demographic.value).toEqual(['combined_scores_v2'])
  })

  it('is this page\'s map and nobody else\'s', async () => {
    const one = await host({ layers: () => ['pct_Black'], only: () => ['13121'] })
    const two = await host({ layers: () => ['median_home_value'], only: () => ['28033'] })
    one.open()
    two.open()
    expect(one.state.query.only.value).toEqual(['13121'])
    expect(two.state.query.only.value).toEqual(['28033'])
    expect(one.state.instanceId).not.toBe(two.state.instanceId)
  })

  it('stops following the page once it is closed', async () => {
    const shown = ref(['13121'])
    const map = await host({ layers: () => ['pct_Black'], only: () => shown.value })
    map.open()
    expect(map.state.query.only.value).toEqual(['13121'])

    map.close()
    shown.value = ['01001']
    await nextTick()
    await flushPromises()
    // Whatever it last drew is still in the state; the point is that a shut
    // pane does no work, and re-opening re-reads the page.
    expect(map.state.query.only.value).toEqual(['13121'])

    map.open()
    expect(map.state.query.only.value).toEqual(['01001'])
  })
})

/**
 * MW-2. "Show on map" on a ROW means this record — the one thing neither a
 * layer id nor a subset of counties can say. The pane carries it to the
 * canvas, which waits for the layer's features before flying to it; what this
 * composable owns is the label, and when it is forgotten.
 */
describe('useShowOnMap — the record a pane was opened on (MW-2)', () => {
  const FOCUS = { layerId: 'internal-orgs', label: 'Black Farmer Fund' }

  it('opens on nothing in particular by default', async () => {
    const map = await host({ layers: () => ['pct_Black'] })
    expect(map.focus.value).toBeNull()
    map.open()
    expect(map.focus.value).toBeNull()
  })

  it('carries the record the caller named', async () => {
    mockedManifest.mockResolvedValue([POINT_LAYER])
    const map = await host({ layers: () => ['internal-orgs'] })
    map.open({ focus: FOCUS })
    // Set before the pane opens, so the canvas mounts already knowing where
    // it is going rather than opening on the layer and jumping a tick later.
    expect(map.focus.value).toEqual(FOCUS)
    expect(map.isOpen.value).toBe(true)
    await flushPromises()
    expect(map.state.layers.points.value).toEqual(['internal-orgs'])
  })

  it('forgets it when the pane closes — re-opening means "show me the layer"', async () => {
    mockedManifest.mockResolvedValue([POINT_LAYER])
    const map = await host({ layers: () => ['internal-orgs'] })
    map.open({ focus: FOCUS })
    map.close()
    expect(map.focus.value).toBeNull()

    map.open()
    expect(map.focus.value).toBeNull()
  })

  it('replaces one record with the next, rather than keeping the first', async () => {
    mockedManifest.mockResolvedValue([POINT_LAYER])
    const map = await host({ layers: () => ['internal-orgs'] })
    map.open({ focus: FOCUS })
    map.open({ focus: { layerId: 'internal-orgs', label: 'Truly Living Well' } })
    expect(map.focus.value).toEqual({ layerId: 'internal-orgs', label: 'Truly Living Well' })
  })

  it('keeps the record out of a pane a phone cannot open', async () => {
    restoreViewport()
    stubViewportWidth(390)
    const map = await host({ layers: () => ['internal-orgs'] })
    map.open({ focus: FOCUS })
    expect(map.isOpen.value).toBe(false)
    // The deep link is still the phone's answer, and it carries the focus
    // itself — nothing here has to.
    expect(map.state.layers.points.value).toEqual([])
  })
})

/**
 * MW-4. The defect Nick saw: a pane opened on a point layer drew the BLO
 * Livability Index under it, nationally, with the Lens announcing the index
 * over a view whose subject was the points.
 *
 * The cause was one line — `query.apply({ layers: [] })`, which is the
 * `set_query_state` tool's "clear the scoring query" and therefore means
 * *back to the default index*. A point-only view has to ask for a bare start
 * explicitly, and `resetQueryScoring` has to go on meaning what the tool and
 * saved-view replay need it to mean.
 */
describe('useShowOnMap — a bare start for a point-only view (MW-4)', () => {
  it('draws a point layer on the bare basemap, with no index under it', async () => {
    mockedManifest.mockResolvedValue([POINT_LAYER])
    const map = await host({ layers: () => ['internal-orgs'] })
    map.open()
    await flushPromises()
    await nextTick()

    expect(map.state.layers.points.value).toEqual(['internal-orgs'])
    // The index is not selected, and the choropleth flag is down — both,
    // because the canvas needs both to be sure there is nothing to draw.
    expect(map.state.layers.demographic.value).toEqual([])
    expect(map.state.layers.diversityChoropleth.value).toBe(false)
    expect(map.state.query.scoring.value).toEqual([])
  })

  it('does the same for a line-only and a state-only view', async () => {
    mockedManifest.mockResolvedValue([LINE_LAYER])
    const map = await host({ layers: () => ['internal-transmission'] })
    map.open()
    await flushPromises()
    await nextTick()
    expect(map.state.layers.points.value).toEqual(['internal-transmission'])
    expect(map.state.layers.diversityChoropleth.value).toBe(false)
  })

  it('leaves a scored view exactly as it was — the index is the right answer there', async () => {
    const map = await host({ layers: () => ['pct_Black'] })
    map.open()
    await flushPromises()

    expect(map.state.layers.demographic.value).toEqual(['pct_Black'])
    expect(map.state.layers.diversityChoropleth.value).toBe(true)
  })

  it('goes bare when the last scored layer leaves, and back when one returns', async () => {
    mockedManifest.mockResolvedValue([POINT_LAYER])
    const layers = ref(['pct_Black', 'internal-orgs'])
    const map = await host({ layers: () => layers.value })
    map.open()
    await flushPromises()
    await nextTick()
    expect(map.state.layers.diversityChoropleth.value).toBe(true)

    layers.value = ['internal-orgs']
    await nextTick()
    await flushPromises()
    expect(map.state.layers.demographic.value).toEqual([])
    expect(map.state.layers.diversityChoropleth.value).toBe(false)

    layers.value = ['pct_Black', 'internal-orgs']
    await nextTick()
    await flushPromises()
    expect(map.state.layers.demographic.value).toEqual(['pct_Black'])
    expect(map.state.layers.diversityChoropleth.value).toBe(true)
  })

  it('still draws a page\'s own subset, bare or not', async () => {
    mockedManifest.mockResolvedValue([POINT_LAYER])
    const map = await host({ layers: () => ['internal-orgs'], only: () => ['13121'] })
    map.open()
    await flushPromises()
    await nextTick()
    expect(map.state.query.only.value).toEqual(['13121'])
  })
})

/**
 * MW-1. The pane's size is the host's URL, and `useShowOnMap` is how four of
 * the five hosts reach it — so the hook has to pass through, and expanding a
 * shut pane has to apply the page's selection on the way.
 */
describe('useShowOnMap — open() does its own sync (2026-12-08)', () => {
  it('fetches the manifest when the pane opens after the selection changed silently', async () => {
    // A phone-width mount: open() can only record the wish. Widening opens the
    // pane and the watcher syncs an EMPTY selection; the entry then arrives
    // through a plain closure nothing reactive tracks. Before the fix the
    // second open() only applied an unclassifiable id — the Map tab stayed
    // bare with no manifest request at all.
    const viewport = stubViewportWidth(800)
    mockedManifest.mockResolvedValue([COUNTY_LAYER])
    let ids: string[] = []
    const map = await host({ layers: () => ids })
    map.open()
    expect(map.isOpen.value).toBe(false)

    viewport.resize(1280)
    await flushPromises()
    expect(map.isOpen.value).toBe(true)
    expect(map.state.layers.internal.value).toEqual([])

    ids = ['internal-flood']
    map.open()
    await flushPromises()
    expect(mockedManifest).toHaveBeenCalled()
    expect(map.state.layers.internal.value).toEqual(['internal-flood'])
  })
})

describe('useShowOnMap — expanding (MW-1)', () => {
  it('passes the route hook through to the pane', async () => {
    const writes: boolean[] = []
    const map = await host(
      { layers: () => ['pct_Black'] },
      { route: { isFull: () => false, setFull: full => void writes.push(full) } },
    )
    map.open()
    map.expand()
    expect(map.expanded.value).toBe(true)
    expect(writes).toEqual([true])
    map.minimize()
    expect(writes).toEqual([true, false])
  })

  it('applies the page\'s selection when expanding opened the pane', async () => {
    const map = await host({ layers: () => ['pct_Black'], only: () => ['13121'] })
    map.expand()
    // Not one tick later: `expand` opens a shut pane, and a pane that is open
    // without the page's selection in it paints the default index first.
    expect(map.isOpen.value).toBe(true)
    expect(map.state.layers.demographic.value).toEqual(['pct_Black'])
    expect(map.state.query.only.value).toEqual(['13121'])
  })
})

/**
 * DP-A9. "Show on map" from a row drawer highlighted the row in the entity
 * list and left the viewport where it was.
 *
 * Two causes, both here. The canvas's `focusEntity` DOES ease to the point at
 * a county-ish zoom — and then `fit` handed it a frame, which `applyFit`
 * obediently fitBounds'd a few hundred milliseconds later, undoing the ease.
 * And `pointFit` was a fresh object on every `sync()`, so the canvas's `fit`
 * watcher re-framed the whole layer on every row click, filter keystroke and
 * weight drag.
 */
describe('useShowOnMap — a focused record is the frame (DP-A9)', () => {
  const FOCUS = { layerId: 'internal-orgs', label: 'Black Farmer Fund' }

  const points = (coords: [number, number][]) => ({
    id: 'internal-orgs',
    slug: 'orgs',
    geometry: 'point' as const,
    type: 'FeatureCollection' as const,
    features: coords.map(c => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: c },
      properties: {},
    })),
    count: coords.length,
    skipped: 0,
    bbox: null,
  })

  it('yields the page’s own frame while a record is focused, and takes it back on close', async () => {
    const map = await host({ layers: () => ['pct_Black'], fit: () => ({ bbox: [-85, 30, -80, 35] }) })
    map.open()
    expect(map.fit.value).toEqual({ bbox: [-85, 30, -80, 35] })

    // A request for ONE record is a request to be taken to it: the canvas's
    // ease must not be fought by a frame in the same breath.
    map.open({ focus: FOCUS })
    expect(map.fit.value).toBeNull()

    map.close()
    expect(map.fit.value).toEqual({ bbox: [-85, 30, -80, 35] })
  })

  it('yields the subset frame too — the counties are not what was asked for', async () => {
    const map = await host({ layers: () => ['pct_Black'], only: () => ['13121', '13089'] })
    map.open()
    expect(map.fit.value).toEqual({ geoIds: ['13121', '13089'] })
    map.open({ focus: FOCUS })
    expect(map.fit.value).toBeNull()
  })

  it('leaves a map with county fills on the whole country, whatever points are drawn over them', async () => {
    // A set with a hospitals layer opened on the hospitals' own box, which
    // threw away the pane's opening view (`home`) and the room it leaves for
    // the layer list. No fit is what leaves that view alone.
    mockedManifest.mockResolvedValue([POINT_LAYER])
    const map = await host({ layers: () => ['pct_Black', 'internal-orgs'] })
    map.state.layers.pointData.value = { 'internal-orgs': points([[-165, 64], [-66, 18]]) }
    map.open()
    await flushPromises()
    expect(map.state.layers.points.value).toEqual(['internal-orgs'])
    expect(map.fit.value).toBeNull()
  })

  it('keeps an unchanged point extent the SAME object, so the canvas does not re-frame', async () => {
    mockedManifest.mockResolvedValue([POINT_LAYER])
    const shown = ref(['13121'])
    const map = await host({ layers: () => ['internal-orgs'], only: () => shown.value })
    map.state.layers.pointData.value = { 'internal-orgs': points([[-84, 33], [-81, 35]]) }

    map.open()
    await flushPromises()
    const first = map.fit.value
    expect(first).toEqual({ bbox: [-84, 33, -81, 35] })

    // Another sync — a row click, a filter keystroke, a weight drag all cause
    // one. The extent has not moved, so neither has the frame.
    await map.sync()
    expect(map.fit.value).toBe(first)

    // And a layer whose features really did change still re-frames.
    map.state.layers.pointData.value = { 'internal-orgs': points([[-90, 29], [-88, 31]]) }
    await map.sync()
    expect(map.fit.value).toEqual({ bbox: [-90, 29, -88, 31] })
  })
})

/**
 * DP-D4 — the score a reader arrived with.
 *
 * A place report opened from the map reopened its own pane on the default
 * index, so a reader who had spent ten minutes weighting broadband against
 * hospitals clicked one county and lost the weighting (walkthrough B, step
 * 11). Nothing had to be invented: the map writes its layers, weights and
 * directions into its own URL (DP-A6), and MW-3's `from=` already carries
 * that URL — the way back IS the score. These pin that reading, and pin that
 * a reader with no score to lose gets today's behaviour.
 */
describe('carriedScore — the custom score behind a ?from= link (DP-D4)', () => {
  it('reads the layers, the weights and the directions out of the way back', () => {
    const from = '/?layers=internal-flood,pct_Black&weights=internal-flood:8,pct_Black:3&dirs=internal-flood:l'
    expect(carriedScore(from)).toEqual({
      layers: ['internal-flood', 'pct_Black'],
      weights: [
        { layerId: 'internal-flood', weight: 8, direction: 'lower_better' },
        { layerId: 'pct_Black', weight: 3 },
      ],
    })
  })

  it('gives an unweighed layer the same default the scoring engine does', () => {
    expect(carriedScore('/?layers=pct_Black,life_expectancy')?.weights).toEqual([
      { layerId: 'pct_Black', weight: 5 },
      { layerId: 'life_expectancy', weight: 5 },
    ])
  })

  it('answers null when there is no score to restore', () => {
    // No `from` at all: a report reached from the nav, a search or a bare link.
    expect(carriedScore('')).toBeNull()
    expect(carriedScore(undefined)).toBeNull()
    // A way back with no query, or a query that names no layers — a reader
    // who came from a library page has a page to return to and no weighting.
    expect(carriedScore('/library/flood')).toBeNull()
    expect(carriedScore('/?fit=13121')).toBeNull()
  })

  it('refuses a `from` that is not a same-origin path', () => {
    // The same shape `isSafeOriginPath` vouches for. A page that read a query
    // off an absolute URL would be taking its state from another origin.
    expect(carriedScore('https://example.com/?layers=pct_Black')).toBeNull()
    expect(carriedScore('//example.com/?layers=pct_Black')).toBeNull()
    expect(carriedScore('javascript:alert(1)?layers=pct_Black')).toBeNull()
  })

  it('is what a pane opens on: the carried layers, under the carried weights', async () => {
    mockedManifest.mockResolvedValue([COUNTY_LAYER])
    const score = carriedScore('/?layers=internal-flood,pct_Black&weights=internal-flood:9,pct_Black:1')
    const map = await host({
      layers: () => score?.layers ?? ['combined_scores_v2'],
      weights: () => score?.weights ?? null,
      only: () => ['13121'],
    })
    map.open()
    await flushPromises()
    await nextTick()

    expect(map.state.query.scoring.value).toEqual([
      { layerId: 'pct_Black', weight: 1, direction: 'higher_better' },
      { layerId: 'internal-flood', weight: 9, direction: 'higher_better' },
    ])
    // Framed on the county the report is about, not on the nation.
    expect(map.state.query.only.value).toEqual(['13121'])
  })
})
