import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

vi.mock('@/lib/apiBase', () => ({
  internalFetch: vi.fn(),
  setInternalCsrfToken: vi.fn(),
  API_URL: '',
}))

// MW-1 resizes a real map after the toggle, so the canvas has to be able to
// resolve. Every other test here leaves it unresolved, which is the point of
// the last case in the first block.
import { mapboxStubModule, lastStubMap, resetMapboxStub, StubMap } from '@/testing/mapboxStub'

vi.mock('mapbox-gl', () => mapboxStubModule())

import MapPane from '../MapPane.vue'
import MapCanvas from '@/components/MapCanvas.vue'
import MapAddressSearch from '@/components/MapAddressSearch.vue'
import { useMapState, type MapState } from '@/composables/useMapState'
import { resetCountyDataCache } from '@/composables/useMapData'
import { stubCountyDataFetch, COUNTY_GEOMETRY } from '@/testing/countyData'
import { mediaBlock, readStyles, ruleFor } from '@/testing/sfcStyles'

/**
 * P6-14. The chrome around the canvas — the header, the X, the box that gives
 * mapbox-gl a height — lifted out of `ChatView` so four pages can mount a
 * pane without copying the chat page's markup.
 *
 * `MapCanvas` is an async component inside this one, so an un-awaited mount
 * renders the chrome and a placeholder: every test here is about the chrome,
 * and none of them needs a WebGL context.
 */

let state: MapState

beforeEach(() => {
  resetMapboxStub()
  resetCountyDataCache()
  stubCountyDataFetch()
  state = useMapState()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The canvas routes a popup's "Open record" through the SPA, so it wants a
 *  router to exist. One route is enough — nothing here navigates. */
function testRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
}

function paneWith(props: Record<string, unknown> = {}) {
  return mount(MapPane, {
    props: { layers: state.layers, query: state.query, data: state.data, ...props },
    global: { plugins: [testRouter()] },
  })
}

/**
 * Resolve the pane's deferred canvas and run its map through `load`.
 *
 * Awaiting the import by the same specifier the component defers on, then
 * settling on microtasks only — docs/TESTING.md's second flake mechanism: a
 * sleep here would be asserting how fast Vite transforms a module.
 */
async function settleCanvas(): Promise<void> {
  await import('@/components/MapCanvas.vue')
  for (let i = 0; i < 20 && StubMap.instances.length === 0; i++) await flushPromises()
  await lastStubMap().fire('load')
  await flushPromises()
}

describe('MapPane (P6-14)', () => {
  it('names the layer it is drawing', () => {
    const w = paneWith()
    expect(w.get('[data-testid="map-pane-layer"]').text()).toBe('BLO Livability Index')
  })

  it('takes a title when the layer name is not what the page means', () => {
    const w = paneWith({ title: 'Median Home Value · Life Expectancy' })
    expect(w.get('[data-testid="map-pane-layer"]').text()).toBe('Median Home Value · Life Expectancy')
  })

  it('says what it is framed on when the page gives it a note', () => {
    const w = paneWith({ note: '18 of 3,142 counties' })
    expect(w.get('[data-testid="map-pane-note"]').text()).toBe('18 of 3,142 counties')
  })

  it('leaves the note out rather than printing an empty line', () => {
    expect(paneWith().find('[data-testid="map-pane-note"]').exists()).toBe(false)
  })

  it('puts a host’s county line and its own note in the header, and outlines what it is told', async () => {
    const w = mount(MapPane, {
      props: { layers: state.layers, query: state.query, data: state.data, note: 'unused', outlined: ['13121'] },
      slots: { county: '<b data-testid="county">Fulton County, GA</b>', note: '<button data-testid="own-note" />' },
      global: { plugins: [testRouter()] },
    })
    expect(w.find('.pane-head [data-testid="county"]').exists()).toBe(true)
    expect(w.find('.pane-head [data-testid="own-note"]').exists()).toBe(true)
    expect(w.find('[data-testid="map-pane-note"]').exists()).toBe(false)
    await settleCanvas()
    expect(lastStubMap().getLayer('marked-places-outline')!.visibility).toBe('visible')
  })

  it('highlights the county its host has selected, and opens on the whole country', async () => {
    const w = paneWith({ selectedGeoId: '13121' })
    await settleCanvas()
    const map = lastStubMap()
    expect(map.getLayer('inspect-outline')!.filter).toEqual(['==', ['get', 'GEOID'], '13121'])
    expect(map.options.bounds).toBeTruthy()
    await w.setProps({ selectedGeoId: null })
    expect(map.getLayer('inspect-outline')!.visibility).toBe('none')
  })

  it('has no county line without one', () => {
    expect(paneWith().find('.pane-county').exists()).toBe(false)
  })

  it('asks to be closed and does not close itself — the host owns whether it exists', async () => {
    const w = paneWith()
    await w.get('[data-testid="map-pane-close"]').trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
    // Still mounted: a component that removed itself would leave the host
    // thinking a pane was open.
    expect(w.find('[data-testid="map-pane"]').exists()).toBe(true)
  })

  it('derives every test id from one, so a host can name its own pane', () => {
    const w = paneWith({ testid: 'dataset-map-pane', note: '50 of 3,142 rows' })
    expect(w.find('[data-testid="dataset-map-pane"]').exists()).toBe(true)
    expect(w.find('[data-testid="dataset-map-pane-layer"]').exists()).toBe(true)
    expect(w.find('[data-testid="dataset-map-pane-close"]').exists()).toBe(true)
    expect(w.find('[data-testid="dataset-map-pane-note"]').exists()).toBe(true)
  })

  it('is a landmark with a name, and its X says what it closes', () => {
    const w = paneWith({ label: 'These rows on the map' })
    const pane = w.get('[data-testid="map-pane"]')
    expect(pane.element.tagName).toBe('ASIDE')
    expect(pane.attributes('aria-label')).toBe('These rows on the map')
    expect(w.get('[data-testid="map-pane-close"]').attributes('aria-label')).toBe('Close the map')
  })

  it('loads the canvas on demand, so mounting the chrome costs no mapbox-gl', () => {
    const w = paneWith()
    // The async component has not resolved, so there is no canvas yet — which
    // is the same reason no county file has been asked for.
    expect(w.find('[data-testid="map-canvas"]').exists()).toBe(false)
    expect(w.find('.pane-map').exists()).toBe(true)
  })
})

/**
 * MW-1. Expanding is the map getting room to be worked in, and it is a CLASS
 * on a pane that stays exactly where it was: the host page is untouched
 * beneath, which is what makes Minimize a way back rather than a re-render.
 *
 * Everything in here is about this component's half of that — the control,
 * the class, the header, Escape, and telling mapbox-gl its box moved. Whether
 * the state survives a reload is `useMapPane`'s and the hosts'.
 */
describe('MapPane — expanding in place (MW-1)', () => {
  it('offers Expand while it is beside the page, and Minimize while it is not', async () => {
    const w = paneWith()
    expect(w.get('[data-testid="map-pane-expand"]').text()).toBe('Expand')
    expect(w.find('[data-testid="map-pane-minimize"]').exists()).toBe(false)

    await w.setProps({ expanded: true })
    expect(w.get('[data-testid="map-pane-minimize"]').text()).toBe('Minimize')
    expect(w.find('[data-testid="map-pane-expand"]').exists()).toBe(false)
  })

  it('asks the host to expand and to minimize, and decides neither itself', async () => {
    const w = paneWith()
    await w.get('[data-testid="map-pane-expand"]').trigger('click')
    expect(w.emitted('expand')).toHaveLength(1)
    // It did not expand itself: the host owns the state (and the URL it is
    // mirrored in), exactly as the host owns whether this is mounted at all.
    expect(w.get('[data-testid="map-pane"]').classes()).not.toContain('map-pane--expanded')

    await w.setProps({ expanded: true })
    await w.get('[data-testid="map-pane-minimize"]').trigger('click')
    expect(w.emitted('minimize')).toHaveLength(1)
    expect(w.get('[data-testid="map-pane"]').classes()).toContain('map-pane--expanded')
  })

  it('is a Show, in the vocabulary — a reversible change to this screen', () => {
    const w = paneWith()
    const classes = w.get('[data-testid="map-pane-expand"]').classes()
    expect(classes).toContain('blo-act')
    // Nothing is written and nobody else sees it, so emphatically not the
    // filled vocabulary (P9-13: fill means consequence).
    expect(classes).not.toContain('blo-act--write')
  })

  it('carries the expanded state as a class on the pane it already had', async () => {
    const w = paneWith()
    const pane = w.get('[data-testid="map-pane"]')
    expect(pane.classes()).not.toContain('map-pane--expanded')

    await w.setProps({ expanded: true })
    expect(w.get('[data-testid="map-pane"]').classes()).toContain('map-pane--expanded')
    // The same element, not a new one — a remount would be a second WebGL
    // context and a second county download.
    expect(w.get('[data-testid="map-pane"]').element).toBe(pane.element)
  })

  it('says it is a map once it fills the page', async () => {
    const w = paneWith({ title: 'Sites' })
    expect(w.get('[data-testid="map-pane-layer"]').text()).toBe('Sites')
    await w.setProps({ expanded: true })
    // Beside a table, "Sites" is read against the table; filling the content
    // area it is all there is, and has to say what it is.
    expect(w.get('[data-testid="map-pane-layer"]').text()).toBe('Sites · map')
  })

  it('reads the layer name through the same rule when the host names nothing', async () => {
    const w = paneWith({ expanded: true })
    expect(w.get('[data-testid="map-pane-layer"]').text()).toBe('BLO Livability Index · map')
  })

  it('minimizes on Escape — and only while it is expanded', async () => {
    const w = paneWith()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    // A pane beside a page must not swallow the Escape that closes the row
    // drawer in front of it.
    expect(w.emitted('minimize')).toBeUndefined()

    await w.setProps({ expanded: true })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(w.emitted('minimize')).toHaveLength(1)

    // Another key is not an exit.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    expect(w.emitted('minimize')).toHaveLength(1)
  })

  it('stops listening for Escape when it is minimized again, and when it goes', async () => {
    const w = paneWith({ expanded: true })
    await w.setProps({ expanded: false })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(w.emitted('minimize')).toBeUndefined()

    await w.setProps({ expanded: true })
    w.unmount()
    // Nothing is left on `window` to fire into a component that is gone.
    expect(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))).not.toThrow()
  })

  /**
   * jsdom resolves no cascade, so the rule itself is the assertion — the same
   * way the phone layouts are pinned (see `DatasetView.spec`).
   */
  it('fills the content area UNDER the site chrome, not the window', () => {
    const rule = ruleFor(readStyles('src/components/MapPane.vue'), '.map-pane.map-pane--expanded')
    expect(rule).toMatch(/position:\s*fixed/)
    // The header and the library strip stay visible and stay working: an
    // expanded map is still the library page it was opened from.
    expect(rule).toMatch(/top:\s*var\(--blo-chrome-height/)
    expect(rule).toMatch(/left:\s*0/)
    expect(rule).toMatch(/right:\s*0/)
    expect(rule).toMatch(/bottom:\s*0/)
    // Over page content (30 is the highest in a view), under the header's own
    // overlays (the search palette at 60, the help drawer at 61) — so a
    // reader can still search and navigate with the map open.
    const z = Number(/z-index:\s*(\d+)/.exec(rule!)![1])
    expect(z).toBeGreaterThan(30)
    expect(z).toBeLessThan(60)
    // A host sizes its own column; a fixed element with a height AND a bottom
    // is over-constrained, and the height would win.
    expect(rule).toMatch(/height:\s*auto/)
  })

  it('tells mapbox-gl its box moved, instead of building a second map', async () => {
    const w = paneWith()
    await settleCanvas()
    const map = lastStubMap()
    expect(StubMap.instances).toHaveLength(1)
    const before = map.resizes

    await w.setProps({ expanded: true })
    await flushPromises()

    // mapbox-gl reads its container once and keeps the drawing buffer until
    // it is told again: without this the expanded map paints the old box,
    // stretched, with a dead strip down one side.
    expect(map.resizes).toBe(before + 1)
    // And it is the SAME map. The county files are downloaded by a canvas on
    // mount, so a remount here would cost 1.07 MB and the reader's viewport.
    expect(StubMap.instances).toHaveLength(1)
    expect(map.removed).toBe(false)

    await w.setProps({ expanded: false })
    await flushPromises()
    expect(map.resizes).toBe(before + 2)
    expect(StubMap.instances).toHaveLength(1)
  })
})

describe('MapPane — where the overlay sits (MW-4)', () => {
  it('anchors it bottom-left, where the public map keeps its Lens', () => {
    const rule = ruleFor(readStyles('src/components/MapPane.vue'), '.pane-overlay')
    expect(rule).toMatch(/position:\s*absolute/)
    expect(rule).toMatch(/left:\s*10px/)
    // The column spans the canvas so its END can be anchored to the bottom;
    // the zoom controls and the attribution are bottom-RIGHT.
    expect(rule).toMatch(/bottom:\s*10px/)
    expect(rule).toMatch(/justify-content:\s*flex-end/)
    // The spacer column must not eat the map's drag, and the panel inside it
    // must put the pointer back.
    expect(rule).toMatch(/pointer-events:\s*none/)
    expect(ruleFor(readStyles('src/components/MapPane.vue'), '.pane-overlay > *'))
      .toMatch(/pointer-events:\s*auto/)
  })
})

/**
 * MW-2. "Show on map" from a row means *this record*, and the canvas is what
 * flies to it — so the pane's job is to carry the label through without
 * interpreting it.
 */
describe('MapPane — the record it was opened on (MW-2)', () => {
  it('hands the focused record to the canvas', async () => {
    const focus = { layerId: 'internal-orgs', label: 'Black Farmer Fund' }
    const w = paneWith({ focus })
    await settleCanvas()
    expect(w.findComponent(MapCanvas).props('focus')).toEqual(focus)
  })

  it('passes nothing when the pane was opened on a layer rather than a row', async () => {
    const w = paneWith()
    await settleCanvas()
    expect(w.findComponent(MapCanvas).props('focus')).toBeNull()
  })
})

/**
 * DW-3. The pane had one slot, bottom-left, for what is DRAWN (the Lens).
 * A record navigator answers a different question — which of the records on
 * screen — and belongs in the corner the public map puts its Points panel in,
 * so it is a second slot rather than a second thing in the first one.
 */
describe('MapPane — the record navigator slot (DW-3)', () => {
  it('renders nothing when a host wants no navigator', () => {
    const w = paneWith()
    expect(w.find('[data-testid="pane-navigator"]').exists()).toBe(false)
  })

  it('puts a host’s navigator over the canvas, independently of the overlay', () => {
    const w = mount(MapPane, {
      props: { layers: state.layers, query: state.query, data: state.data },
      slots: {
        navigator: '<div data-testid="host-rail">rows</div>',
        overlay: '<div data-testid="host-lens">drawn</div>',
      },
      global: { plugins: [testRouter()] },
    })
    const navigator = w.get('[data-testid="pane-navigator"]')
    expect(navigator.find('[data-testid="host-rail"]').exists()).toBe(true)
    expect(navigator.find('[data-testid="host-lens"]').exists()).toBe(false)
    expect(w.get('[data-testid="pane-overlay"]').find('[data-testid="host-lens"]').exists()).toBe(true)
    // Both live inside the canvas's box, not under it.
    expect(navigator.element.parentElement?.className).toContain('pane-map')
  })

  it('mounts one without the other — the Data tab’s pane has a Lens and no navigator', () => {
    const w = mount(MapPane, {
      props: { layers: state.layers, query: state.query, data: state.data },
      slots: { overlay: '<div data-testid="host-lens">drawn</div>' },
      global: { plugins: [testRouter()] },
    })
    expect(w.find('[data-testid="pane-overlay"]').exists()).toBe(true)
    expect(w.find('[data-testid="pane-navigator"]').exists()).toBe(false)
  })

  it('anchors it top-right, clear of the zoom controls, and scrolls inside itself', () => {
    const rule = ruleFor(readStyles('src/components/MapPane.vue'), '.pane-navigator')
    expect(rule).toMatch(/position:\s*absolute/)
    expect(rule).toMatch(/top:\s*10px/)
    // mapbox-gl's zoom controls are top-right too.
    expect(rule).toMatch(/right:\s*46px/)
    expect(rule).toMatch(/bottom:\s*10px/)
    // A five-hundred-row list is capped by the map, not by its own content.
    expect(rule).toMatch(/overflow-y:\s*auto/)
  })

  it('is gone below the pane’s own breakpoint, where a list would be the map', () => {
    const css = readStyles('src/components/MapPane.vue')
    const narrow = mediaBlock(css, 1023)
    expect(narrow).toBeTruthy()
    expect(ruleFor(narrow, '.pane-navigator')).toMatch(/display:\s*none/)
  })
})

/**
 * DW-4. `MapAddressSearch` through `useAddressSearch`, mounted in the header
 * instead of a host's own overlay — `WorkingSetWorkspace` is the only page
 * that ever had this, and now every pane can offer it with one prop.
 */
describe('MapPane — the address search (DW-4)', () => {
  beforeEach(() => {
    // Fulton County, GA — the shared fixture's own polygon.
    state.data.countiesData.value = COUNTY_GEOMETRY as never
  })

  it('renders only with the prop', () => {
    expect(paneWith().find('[data-testid="map-address-search"]').exists()).toBe(false)
    expect(paneWith({ addressSearch: true }).find('[data-testid="map-address-search"]').exists()).toBe(true)
  })

  it('is the compact box, with its own placeholder — not the full reference panel', () => {
    const w = paneWith({ addressSearch: true })
    expect(w.get('[data-testid="map-address-search"]').classes()).toContain('addr--compact')
    expect(w.get('[data-testid="address-input"]').attributes('placeholder')).toBe('Find a place')
  })

  it('a found hit moves the fit, winning over the host’s own', async () => {
    const w = paneWith({ addressSearch: true, fit: { geoIds: ['13121'] } })
    await settleCanvas()

    const search = w.findComponent(MapAddressSearch)
    // The same call MapAddressSearch itself makes before it emits `found`.
    search.props('resolve')([-84.1, 34.1])
    await search.vm.$emit('found', { center: [-84.1, 34.1], geoId: '13121' })
    await flushPromises()

    expect(w.findComponent(MapCanvas).props('fit')).toEqual({ center: [-84.1, 34.1], zoom: 9, duration: 800 })
    expect(w.emitted('address-found')?.[0]).toEqual([
      { geoId: '13121', countyLabel: 'Fulton', center: [-84.1, 34.1] },
    ])
  })

  it('clearing the search returns the fit to the host’s own', async () => {
    const w = paneWith({ addressSearch: true, fit: { geoIds: ['13121'] } })
    await settleCanvas()

    const search = w.findComponent(MapAddressSearch)
    search.props('resolve')([-84.1, 34.1])
    await search.vm.$emit('found', { center: [-84.1, 34.1], geoId: '13121' })
    await flushPromises()
    expect(w.findComponent(MapCanvas).props('fit')).toEqual({ center: [-84.1, 34.1], zoom: 9, duration: 800 })

    await search.vm.$emit('cleared')
    await flushPromises()
    expect(w.findComponent(MapCanvas).props('fit')).toEqual({ geoIds: ['13121'] })
  })

  it('never builds a second map, or touches window.__bloMap', async () => {
    const w = paneWith({ addressSearch: true })
    await settleCanvas()
    expect(StubMap.instances).toHaveLength(1)
    expect((window as unknown as { __bloMap?: unknown }).__bloMap).toBeUndefined()
  })
})

/**
 * DP-D3 (DW-6) — the county rail, in the pane.
 *
 * The rail is a panel with no opinions: it is handed a county's name, its
 * score and a formatted row per measure, and the public map built all three
 * inline. That is why the set page could not mount the component and grew a
 * drawer of its own. Here the pane builds them from its OWN state, so the
 * rail answers for the map it is standing on and not for the public map.
 */
describe('MapPane — the county rail inside it (DP-D3)', () => {
  /** Click a county on the pane's canvas, the way the canvas does. */
  async function clickCounty(w: ReturnType<typeof paneWith>, geoId: string): Promise<void> {
    await w.findComponent(MapCanvas).vm.$emit('county-click', geoId)
    // The rail is deferred (nine views mount this component; one has asked
    // for the rail), so await the same specifier it defers on and then settle
    // on microtasks — a sleep here would be timing Vite's transform.
    await import('@/components/CountyRail.vue')
    for (let i = 0; i < 20 && !w.find('[data-testid="county-rail"]').exists(); i++) {
      await flushPromises()
    }
  }

  it('opens no rail at all unless the host asked for one', async () => {
    const w = paneWith()
    await settleCanvas()
    await clickCounty(w, '13121')
    expect(w.find('[data-testid="map-pane-rail"]').exists()).toBe(false)
    // The host still hears the press — that is not the rail's to take away.
    expect(w.emitted('county-click')?.[0]).toEqual(['13121'])
  })

  it('opens on a clicked county, with this pane’s own layers as its stats', async () => {
    state.layers.demographic.value = ['pct_Black']
    const w = paneWith({ countyRail: true })
    await settleCanvas()
    await clickCounty(w, '13121')

    const rail = w.get('[data-testid="map-pane-rail"]')
    // Inline, never the public map's fixed overlay.
    expect(rail.get('[data-testid="county-rail"]').classes()).toContain('county-rail--inline')
    // The county is named from this map's own county file…
    expect(rail.text()).toContain('Fulton County')
    // …and the stat is the layer THIS pane has on, formatted and valued from
    // the pane's own state rather than handed in by the page.
    expect(rail.text()).toContain('Percent Black')
    expect(rail.text()).toContain('44.50%')
    // The host hears the same press.
    expect(w.emitted('county-click')?.[0]).toEqual(['13121'])
  })

  it('offers the place report, and takes the host’s own link when it has one', async () => {
    const w = paneWith({ countyRail: true })
    await settleCanvas()
    await clickCounty(w, '13121')
    expect(w.get('[data-testid="county-rail-place"]').attributes('href')).toBe('/place?geoid=13121')

    const carried = paneWith({
      countyRail: true,
      placeHref: (geoId: string) => `/place?geoid=${geoId}&from=%2F%3Flayers%3Dpct_Black`,
    })
    await settleCanvas()
    await clickCounty(carried, '13121')
    expect(carried.get('[data-testid="county-rail-place"]').attributes('href')).toBe(
      '/place?geoid=13121&from=%2F%3Flayers%3Dpct_Black',
    )
  })

  it('asks first, naming the county, and stays put until it is answered (RF-3)', async () => {
    const w = paneWith({ countyRail: true, expanded: true })
    await settleCanvas()
    await clickCounty(w, '13121')
    const router = w.vm.$router
    const before = router.currentRoute.value.fullPath
    await w.get('[data-testid="county-rail-place"]').trigger('click')
    await flushPromises()
    expect(document.querySelector('[data-testid="leave-place"]')?.textContent).toContain('Fulton County, GA')
    expect(router.currentRoute.value.fullPath).toBe(before)

    // Escape answers the question; the expanded pane underneath keeps its size.
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(document.querySelector('[data-testid="leave-place"]')).toBeNull()
    expect(w.emitted('minimize')).toBeUndefined()
  })

  it('closes on the rail’s own ×, leaving the pane open', async () => {
    const w = paneWith({ countyRail: true })
    await settleCanvas()
    await clickCounty(w, '13121')

    await w.get('.rail-exit').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="map-pane-rail"]').exists()).toBe(false)
    expect(w.find('[data-testid="map-pane"]').exists()).toBe(true)
  })

  it('positions the rail inside the pane’s box, not over the viewport', () => {
    const css = readStyles('src/components/MapPane.vue')
    const rule = ruleFor(css, '.pane-rail')
    expect(rule).toContain('position: absolute')
    // Below this width `useMapPane` closes the pane; an expanded one would
    // still have a rail, and a 320 px panel over a 360 px canvas is the map
    // replaced by a list.
    const narrow = mediaBlock(css, 1023)
    expect(narrow).toContain('.pane-rail')
    expect(narrow).toContain('display: none')
  })
})
